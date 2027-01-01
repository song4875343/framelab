use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;
use std::collections::HashMap;
use std::slice;

use faer::linalg::solvers::Solve;
use faer::sparse::linalg::solvers::{Llt, SymbolicLlt};
use faer::sparse::{SparseColMat, Triplet};
use faer::Side;
use fe_core::{BeamMode, FeInput, FeSystem};

struct StoredFactor {
    n: usize,
    llt: Llt<usize, f64>,
}

thread_local! {
    static FACTORS: RefCell<HashMap<u32, StoredFactor>> = RefCell::new(HashMap::new());
    static FE_SYSTEMS: RefCell<HashMap<u32, FeSystem>> = RefCell::new(HashMap::new());
    static NEXT_HANDLE: RefCell<u32> = RefCell::new(1);
    static LAST_ERR: RefCell<i32> = RefCell::new(0);
    static LAST_ERR_MSG: RefCell<String> = RefCell::new(String::new());
}

fn next_handle() -> u32 {
    NEXT_HANDLE.with(|h| {
        let mut cur = h.borrow_mut();
        let id = *cur;
        *cur = cur.wrapping_add(1);
        if *cur == 0 {
            *cur = 1;
        }
        id
    })
}

fn set_err(code: i32) {
    LAST_ERR.with(|e| *e.borrow_mut() = code);
}

fn set_err_msg(code: i32, msg: String) {
    LAST_ERR.with(|e| *e.borrow_mut() = code);
    LAST_ERR_MSG.with(|m| *m.borrow_mut() = msg);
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

#[no_mangle]
pub extern "C" fn fe_last_error_len() -> usize {
    LAST_ERR_MSG.with(|m| m.borrow().len())
}

#[no_mangle]
pub extern "C" fn fe_last_error_ptr() -> *const u8 {
    LAST_ERR_MSG.with(|m| m.borrow().as_ptr())
}

// =========================================================================
// Legacy triplet Cholesky solver API (retained for 2D / fallback paths)
// =========================================================================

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

    let handle = next_handle();
    FACTORS.with(|map| {
        map.borrow_mut().insert(handle, StoredFactor { n, llt });
    });
    handle
}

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

// =========================================================================
// Full Rust FE assembly + rigid diaphragm condensation + faer Cholesky API
// (Frontend Timoshenko beam mode: beam_props stride 6 = [EA, EIz, EIy, GJ, GAy, GAz])
// =========================================================================

#[no_mangle]
pub extern "C" fn fe_create(
    n_nodes: usize,
    nodes_xyz_ptr: *const f64,
    n_beams: usize,
    beam_conn_ptr: *const i32,
    beam_props_ptr: *const f64,
    n_shells: usize,
    shell_conn_ptr: *const i32,
    shell_props_ptr: *const f64,
    fixed_mask_ptr: *const u8,
    n_diaph: usize,
    diaph_offsets_ptr: *const i32,
    diaph_masters_ptr: *const i32,
    diaph_slaves_len: usize,
    diaph_slaves_ptr: *const i32,
    use_allman_qm6: u32,
) -> u32 {
    set_err_msg(0, String::new());
    if n_nodes == 0 || nodes_xyz_ptr.is_null() || fixed_mask_ptr.is_null() {
        set_err_msg(-1, "null nodes_xyz or fixed_mask".to_string());
        return 0;
    }
    let ndof = n_nodes * 6;
    let nodes_xyz = unsafe { slice::from_raw_parts(nodes_xyz_ptr, n_nodes * 3) };
    let fixed_mask = unsafe { slice::from_raw_parts(fixed_mask_ptr, ndof) };

    let empty_i32: &[i32] = &[];
    let empty_f64: &[f64] = &[];
    let beam_conn = if n_beams > 0 && !beam_conn_ptr.is_null() {
        unsafe { slice::from_raw_parts(beam_conn_ptr, n_beams * 2) }
    } else {
        empty_i32
    };
    let beam_props = if n_beams > 0 && !beam_props_ptr.is_null() {
        unsafe { slice::from_raw_parts(beam_props_ptr, n_beams * 6) }
    } else {
        empty_f64
    };
    let shell_conn = if n_shells > 0 && !shell_conn_ptr.is_null() {
        unsafe { slice::from_raw_parts(shell_conn_ptr, n_shells * 4) }
    } else {
        empty_i32
    };
    let shell_props = if n_shells > 0 && !shell_props_ptr.is_null() {
        unsafe { slice::from_raw_parts(shell_props_ptr, n_shells * 4) }
    } else {
        empty_f64
    };
    let zero_off = [0i32];
    let diaph_offsets = if n_diaph > 0 && !diaph_offsets_ptr.is_null() {
        unsafe { slice::from_raw_parts(diaph_offsets_ptr, n_diaph + 1) }
    } else {
        &zero_off
    };
    let diaph_masters = if n_diaph > 0 && !diaph_masters_ptr.is_null() {
        unsafe { slice::from_raw_parts(diaph_masters_ptr, n_diaph) }
    } else {
        empty_i32
    };
    let diaph_slaves = if n_diaph > 0 && diaph_slaves_len > 0 && !diaph_slaves_ptr.is_null() {
        unsafe { slice::from_raw_parts(diaph_slaves_ptr, diaph_slaves_len) }
    } else {
        empty_i32
    };

    let res = FeSystem::assemble_condense_factor(FeInput {
        nodes_xyz,
        beam_conn,
        beam_props,
        shell_conn,
        shell_props,
        fixed_mask,
        diaph_offsets,
        diaph_masters,
        diaph_slaves,
        beam_mode: BeamMode::FrontendTimo,
        use_allman_qm6: use_allman_qm6 != 0,
        keep_k_red: false, // save ~100 MB on WASM32; solveModes uses Kbar = X^T * Y (zero K*X!)
    });

    match res {
        Ok(sys) => {
            let handle = next_handle();
            FE_SYSTEMS.with(|map| {
                map.borrow_mut().insert(handle, sys);
            });
            handle
        }
        Err(msg) => {
            set_err_msg(-10, msg);
            0
        }
    }
}

#[no_mangle]
pub extern "C" fn fe_free(handle: u32) {
    FE_SYSTEMS.with(|map| {
        map.borrow_mut().remove(&handle);
    });
}

#[no_mangle]
pub extern "C" fn fe_ndof(handle: u32) -> usize {
    FE_SYSTEMS.with(|map| map.borrow().get(&handle).map_or(0, |s| s.ndof))
}

#[no_mangle]
pub extern "C" fn fe_nf(handle: u32) -> usize {
    FE_SYSTEMS.with(|map| map.borrow().get(&handle).map_or(0, |s| s.nf))
}

#[no_mangle]
pub extern "C" fn fe_nnz(handle: u32) -> usize {
    FE_SYSTEMS.with(|map| map.borrow().get(&handle).map_or(0, |s| s.nnz_lower))
}

#[no_mangle]
pub extern "C" fn fe_solve_full_cases(
    handle: u32,
    f_ptr: *const f64,
    nrhs: usize,
    u_out_ptr: *mut f64,
) -> i32 {
    if f_ptr.is_null() || u_out_ptr.is_null() || nrhs == 0 {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let len = sys.ndof * nrhs;
        let f_sl = unsafe { slice::from_raw_parts(f_ptr, len) };
        let u_sl = unsafe { slice::from_raw_parts_mut(u_out_ptr, len) };
        match sys.solve_full_cases_into(f_sl, nrhs, u_sl) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-11, m);
                -11
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_solve_red_batch(handle: u32, buf_ptr: *mut f64, nrhs: usize) -> i32 {
    if buf_ptr.is_null() || nrhs == 0 {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let buf = unsafe { slice::from_raw_parts_mut(buf_ptr, sys.nf * nrhs) };
        match sys.solve_red_batch_inplace(buf, nrhs) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-12, m);
                -12
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_condense_f(handle: u32, f_full_ptr: *const f64, f_red_ptr: *mut f64) -> i32 {
    if f_full_ptr.is_null() || f_red_ptr.is_null() {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let f_full = unsafe { slice::from_raw_parts(f_full_ptr, sys.ndof) };
        let f_red = unsafe { slice::from_raw_parts_mut(f_red_ptr, sys.nf) };
        match sys.condense_f(f_full, f_red) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-13, m);
                -13
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_expand_u(handle: u32, u_red_ptr: *const f64, u_full_ptr: *mut f64) -> i32 {
    if u_red_ptr.is_null() || u_full_ptr.is_null() {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let u_red = unsafe { slice::from_raw_parts(u_red_ptr, sys.nf) };
        let u_full = unsafe { slice::from_raw_parts_mut(u_full_ptr, sys.ndof) };
        match sys.expand_u(u_red, u_full) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-14, m);
                -14
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_beam_local_forces_f64(
    handle: u32,
    u_full_ptr: *const f64,
    out_ptr: *mut f64,
    n_beams: usize,
) -> i32 {
    if u_full_ptr.is_null() || out_ptr.is_null() {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let u_full = unsafe { slice::from_raw_parts(u_full_ptr, sys.ndof) };
        let out = unsafe { slice::from_raw_parts_mut(out_ptr, n_beams * 12) };
        match sys.beam_local_forces_f64(u_full, out) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-15, m);
                -15
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_shell_center_stresses_f64(
    handle: u32,
    u_full_ptr: *const f64,
    out_ptr: *mut f64,
    n_shells: usize,
) -> i32 {
    if u_full_ptr.is_null() || out_ptr.is_null() {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let u_full = unsafe { slice::from_raw_parts(u_full_ptr, sys.ndof) };
        let out = unsafe { slice::from_raw_parts_mut(out_ptr, n_shells * 8) };
        match sys.shell_center_stresses_f64(u_full, out) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-16, m);
                -16
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_fixed_reaction_sums(
    handle: u32,
    u_full_ptr: *const f64,
    f_full_ptr: *const f64,
    out3_ptr: *mut f64,
) -> i32 {
    if u_full_ptr.is_null() || f_full_ptr.is_null() || out3_ptr.is_null() {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let u_full = unsafe { slice::from_raw_parts(u_full_ptr, sys.ndof) };
        let f_full = unsafe { slice::from_raw_parts(f_full_ptr, sys.ndof) };
        let out = unsafe { slice::from_raw_parts_mut(out3_ptr, 3) };
        match sys.fixed_reaction_sums(u_full, f_full) {
            Ok(s) => {
                out.copy_from_slice(&s);
                0
            }
            Err(m) => {
                set_err_msg(-17, m);
                -17
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_fixed_reaction_vec(
    handle: u32,
    u_full_ptr: *const f64,
    f_full_ptr: *const f64,
    r_out_ptr: *mut f64,
) -> i32 {
    if u_full_ptr.is_null() || f_full_ptr.is_null() || r_out_ptr.is_null() {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let u_full = unsafe { slice::from_raw_parts(u_full_ptr, sys.ndof) };
        let f_full = unsafe { slice::from_raw_parts(f_full_ptr, sys.ndof) };
        let r_out = unsafe { slice::from_raw_parts_mut(r_out_ptr, sys.ndof) };
        match sys.fixed_reaction_vec(u_full, f_full, r_out) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-18, m);
                -18
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_write_free_red(handle: u32, out_ptr: *mut i32) -> i32 {
    if out_ptr.is_null() {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let out = unsafe { slice::from_raw_parts_mut(out_ptr, sys.nf) };
        match sys.write_free_red(out) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-19, m);
                -19
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn fe_matmul_mred(
    handle: u32,
    m_nodal_ptr: *const f64,
    v_ptr: *const f64,
    nrhs: usize,
    out_ptr: *mut f64,
) -> i32 {
    if m_nodal_ptr.is_null() || v_ptr.is_null() || out_ptr.is_null() || nrhs == 0 {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let n_nodes = sys.ndof / 6;
        let m_nodal = unsafe { slice::from_raw_parts(m_nodal_ptr, n_nodes) };
        let v = unsafe { slice::from_raw_parts(v_ptr, sys.nf * nrhs) };
        let out = unsafe { slice::from_raw_parts_mut(out_ptr, sys.nf * nrhs) };
        match sys.matmul_mred(m_nodal, v, nrhs, out) {
            Ok(()) => 0,
            Err(m) => {
                set_err_msg(-20, m);
                -20
            }
        }
    })
}

/// YJK-style Block Load-Dependent Ritz Vectors (LDR / Ritz) in WASM.
/// Returns actual number of modes written (>= 0) on success, negative on error.
#[no_mangle]
pub extern "C" fn fe_solve_modes_ritz(
    handle: u32,
    m_nodal_ptr: *const f64,
    n_modes: usize,
    periods_out_ptr: *mut f64,
    freqs_out_ptr: *mut f64,
    emx_out_ptr: *mut f64,
    emy_out_ptr: *mut f64,
    emrz_out_ptr: *mut f64,
    modes_f32_out_ptr: *mut f32,
) -> i32 {
    if m_nodal_ptr.is_null()
        || periods_out_ptr.is_null()
        || freqs_out_ptr.is_null()
        || emx_out_ptr.is_null()
        || emy_out_ptr.is_null()
        || emrz_out_ptr.is_null()
        || modes_f32_out_ptr.is_null()
        || n_modes == 0
    {
        return -1;
    }
    FE_SYSTEMS.with(|map| {
        let borrow = map.borrow();
        let sys = match borrow.get(&handle) {
            Some(s) => s,
            None => return -2,
        };
        let n_nodes = sys.ndof / 6;
        let m_nodal = unsafe { slice::from_raw_parts(m_nodal_ptr, n_nodes) };
        match sys.solve_modes_ritz_ex(m_nodal, n_modes, false) {
            Ok((periods, freqs, modes_f32, em_x, em_y, em_rz, _steps, _sec)) => {
                let cnt = periods.len().min(n_modes);
                unsafe {
                    slice::from_raw_parts_mut(periods_out_ptr, cnt).copy_from_slice(&periods[..cnt]);
                    slice::from_raw_parts_mut(freqs_out_ptr, cnt).copy_from_slice(&freqs[..cnt]);
                    slice::from_raw_parts_mut(emx_out_ptr, cnt).copy_from_slice(&em_x[..cnt]);
                    slice::from_raw_parts_mut(emy_out_ptr, cnt).copy_from_slice(&em_y[..cnt]);
                    slice::from_raw_parts_mut(emrz_out_ptr, cnt).copy_from_slice(&em_rz[..cnt]);
                    let m_len = cnt * sys.ndof;
                    slice::from_raw_parts_mut(modes_f32_out_ptr, m_len)
                        .copy_from_slice(&modes_f32[..m_len]);
                }
                cnt as i32
            }
            Err(m) => {
                set_err_msg(-21, m);
                -21
            }
        }
    })
}
