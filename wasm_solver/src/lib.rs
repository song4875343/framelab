use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;
use std::collections::HashMap;
use std::slice;

use faer::linalg::solvers::Solve;
use faer::sparse::linalg::solvers::{Llt, SymbolicLlt};
use faer::sparse::{SparseColMat, Triplet};
use faer::Side;

struct StoredFactor {
    n: usize,
    llt: Llt<usize, f64>,
}

thread_local! {
    static FACTORS: RefCell<HashMap<u32, StoredFactor>> = RefCell::new(HashMap::new());
    static NEXT_HANDLE: RefCell<u32> = RefCell::new(1);
    static LAST_ERR: RefCell<i32> = RefCell::new(0);
}

fn set_err(code: i32) {
    LAST_ERR.with(|e| *e.borrow_mut() = code);
}

#[no_mangle]
pub extern "C" fn wasm_alloc(bytes: usize) -> *mut u8 {
    if bytes == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(bytes, 8) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_free(ptr: *mut u8, bytes: usize) {
    if ptr.is_null() || bytes == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(bytes, 8) {
        unsafe { dealloc(ptr, layout) }
    }
}

#[no_mangle]
pub extern "C" fn faer_last_error() -> i32 {
    LAST_ERR.with(|e| *e.borrow())
}

/// Build symmetric SPD sparse matrix from triplets (lower triangle or full) and compute
/// supernodal AMD sparse Cholesky (LL^T) factorization via Rust faer.
/// Returns handle > 0 on success, 0 on failure (JS falls back to Skyline LDL^T).
#[no_mangle]
pub extern "C" fn faer_factor_create(
    n: usize,
    nnz: usize,
    rows_ptr: *const u32,
    cols_ptr: *const u32,
    vals_ptr: *const f64,
) -> u32 {
    set_err(0);
    if n == 0 || nnz == 0 || rows_ptr.is_null() || cols_ptr.is_null() || vals_ptr.is_null() {
        set_err(-1);
        return 0;
    }
    let rows = unsafe { slice::from_raw_parts(rows_ptr, nnz) };
    let cols = unsafe { slice::from_raw_parts(cols_ptr, nnz) };
    let vals = unsafe { slice::from_raw_parts(vals_ptr, nnz) };

    let mut triplets = Vec::with_capacity(nnz);
    for i in 0..nnz {
        let r = rows[i] as usize;
        let c = cols[i] as usize;
        if r >= n || c >= n {
            set_err(-2);
            return 0;
        }
        let (rr, cc) = if r >= c { (r, c) } else { (c, r) };
        triplets.push(Triplet::new(rr, cc, vals[i]));
    }

    let mat = match SparseColMat::<usize, f64>::try_new_from_triplets(n, n, &triplets) {
        Ok(m) => m,
        Err(_) => {
            set_err(-3);
            return 0;
        }
    };
    drop(triplets);

    let symbolic = match SymbolicLlt::try_new(mat.symbolic(), Side::Lower) {
        Ok(s) => s,
        Err(_) => {
            set_err(-4);
            return 0;
        }
    };

    let llt = match Llt::try_new_with_symbolic(symbolic, mat.as_ref(), Side::Lower) {
        Ok(f) => f,
        Err(_) => {
            set_err(-5);
            return 0;
        }
    };

    let handle = NEXT_HANDLE.with(|h| {
        let mut cur = h.borrow_mut();
        let id = *cur;
        *cur = cur.wrapping_add(1);
        if *cur == 0 {
            *cur = 1;
        }
        id
    });

    FACTORS.with(|map| {
        map.borrow_mut().insert(handle, StoredFactor { n, llt });
    });

    handle
}

/// Solve A * x = b in-place (rhs_ptr has length n; overwritten with solution x).
/// Returns 0 on success, negative on error.
#[no_mangle]
pub extern "C" fn faer_factor_solve(handle: u32, rhs_ptr: *mut f64, n: usize) -> i32 {
    if rhs_ptr.is_null() {
        return -1;
    }
    FACTORS.with(|map| {
        let borrow = map.borrow();
        let stored = match borrow.get(&handle) {
            Some(f) => f,
            None => return -2,
        };
        if stored.n != n {
            return -3;
        }
        let rhs_slice = unsafe { slice::from_raw_parts_mut(rhs_ptr, n) };
        let mut rhs_mat = faer::Mat::<f64>::from_fn(n, 1, |i, _| rhs_slice[i]);
        stored.llt.solve_in_place(rhs_mat.as_mut());
        for i in 0..n {
            rhs_slice[i] = rhs_mat[(i, 0)];
        }
        0
    })
}

#[no_mangle]
pub extern "C" fn faer_factor_free(handle: u32) {
    FACTORS.with(|map| {
        map.borrow_mut().remove(&handle);
    });
}
