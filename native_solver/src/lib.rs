use std::collections::HashMap;
use std::slice;
use std::sync::Mutex;

use faer::linalg::solvers::Solve;
use faer::sparse::linalg::solvers::{Llt, SymbolicLlt};
use faer::sparse::{SparseColMat, Triplet};
use faer::Side;

struct StoredFactor {
    n: usize,
    llt: Llt<usize, f64>,
}

static STATE: Mutex<Option<SolverState>> = Mutex::new(None);

struct SolverState {
    next_handle: u32,
    last_err: i32,
    factors: HashMap<u32, StoredFactor>,
}

impl SolverState {
    fn new() -> Self {
        Self {
            next_handle: 1,
            last_err: 0,
            factors: HashMap::new(),
        }
    }
}

fn with_state<F, R>(f: F) -> R
where
    F: FnOnce(&mut SolverState) -> R,
{
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Some(SolverState::new());
    }
    f(guard.as_mut().unwrap())
}

#[no_mangle]
pub extern "C" fn faer_native_last_error() -> i32 {
    with_state(|s| s.last_err)
}

#[no_mangle]
pub extern "C" fn faer_native_ptr_bits() -> i32 {
    (std::mem::size_of::<usize>() * 8) as i32
}

/// Build symmetric SPD sparse matrix from triplets (lower triangle or full) and compute
/// supernodal AMD sparse Cholesky (LL^T) factorization in native 64-bit address space.
/// Returns handle > 0 on success, 0 on failure.
#[no_mangle]
pub extern "C" fn faer_native_factor_create(
    n: usize,
    nnz: usize,
    rows_ptr: *const u32,
    cols_ptr: *const u32,
    vals_ptr: *const f64,
) -> u32 {
    with_state(|s| s.last_err = 0);
    if n == 0 || nnz == 0 || rows_ptr.is_null() || cols_ptr.is_null() || vals_ptr.is_null() {
        with_state(|s| s.last_err = -1);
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
            with_state(|s| s.last_err = -2);
            return 0;
        }
        let (rr, cc) = if r >= c { (r, c) } else { (c, r) };
        triplets.push(Triplet::new(rr, cc, vals[i]));
    }

    let mat = match SparseColMat::<usize, f64>::try_new_from_triplets(n, n, &triplets) {
        Ok(m) => m,
        Err(_) => {
            with_state(|s| s.last_err = -3);
            return 0;
        }
    };
    drop(triplets);

    let symbolic = match SymbolicLlt::try_new(mat.symbolic(), Side::Lower) {
        Ok(s) => s,
        Err(_) => {
            with_state(|s| s.last_err = -4);
            return 0;
        }
    };

    let llt = match Llt::try_new_with_symbolic(symbolic, mat.as_ref(), Side::Lower) {
        Ok(f) => f,
        Err(_) => {
            with_state(|s| s.last_err = -5);
            return 0;
        }
    };

    with_state(|s| {
        let id = s.next_handle;
        s.next_handle = s.next_handle.wrapping_add(1);
        if s.next_handle == 0 {
            s.next_handle = 1;
        }
        s.factors.insert(id, StoredFactor { n, llt });
        id
    })
}

/// Solve A * X = B in-place for `nrhs` column-major right-hand sides (`rhs_ptr` length = n * nrhs).
/// Returns 0 on success, negative on error.
#[no_mangle]
pub extern "C" fn faer_native_factor_solve(
    handle: u32,
    rhs_ptr: *mut f64,
    n: usize,
    nrhs: usize,
) -> i32 {
    if rhs_ptr.is_null() || n == 0 || nrhs == 0 {
        return -1;
    }
    with_state(|s| {
        let stored = match s.factors.get(&handle) {
            Some(f) => f,
            None => return -2,
        };
        if stored.n != n {
            return -3;
        }
        let total = match n.checked_mul(nrhs) {
            Some(t) => t,
            None => return -4,
        };
        let rhs_slice = unsafe { slice::from_raw_parts_mut(rhs_ptr, total) };
        let mut rhs_mat = faer::Mat::<f64>::from_fn(n, nrhs, |r, c| rhs_slice[c * n + r]);
        stored.llt.solve_in_place(rhs_mat.as_mut());
        for c in 0..nrhs {
            for r in 0..n {
                rhs_slice[c * n + r] = rhs_mat[(r, c)];
            }
        }
        0
    })
}

#[no_mangle]
pub extern "C" fn faer_native_factor_free(handle: u32) {
    with_state(|s| {
        s.factors.remove(&handle);
    });
}
