use std::collections::HashMap;

#[cfg(not(target_arch = "wasm32"))]
use std::time::Instant;

#[inline]
fn now_opt() -> Option<u8> {
    None
}

struct Timer {
    #[cfg(not(target_arch = "wasm32"))]
    start: Instant,
}

impl Timer {
    #[inline]
    fn start() -> Self {
        let _ = now_opt();
        Self {
            #[cfg(not(target_arch = "wasm32"))]
            start: Instant::now(),
        }
    }
    #[inline]
    fn elapsed_sec(&self) -> f64 {
        #[cfg(not(target_arch = "wasm32"))]
        {
            self.start.elapsed().as_secs_f64()
        }
        #[cfg(target_arch = "wasm32")]
        {
            0.0
        }
    }
}

use faer::linalg::solvers::Solve;
use faer::sparse::linalg::solvers::{Llt, SymbolicLlt};
use faer::sparse::{SparseColMat, SymbolicSparseColMat};
use faer::Side;

#[inline]
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[inline]
fn norm3(a: [f64; 3]) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}

/// Beam element formulation & local-axis convention.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum BeamMode {
    /// Backend Python (`mesher.py`) / OpenSees-aligned Euler-Bernoulli beam.
    /// `beam_props` stride = 7: `[E, G, A, Iy, Iz, J, gamma]`.
    BackendEuler,
    /// Frontend (`solver.js`) Timoshenko beam (`beamAxes3D` + `beamKe3D`).
    /// `beam_props` stride = 6: `[EA, EIz, EIy, GJ, GAy, GAz]`.
    FrontendTimo,
}

impl BeamMode {
    #[inline]
    pub fn props_stride(self) -> usize {
        match self {
            BeamMode::BackendEuler => 7,
            BeamMode::FrontendTimo => 6,
        }
    }
}

/// 3D Euler-Bernoulli 12x12 local stiffness + 3x3 direction cosine R3 + length L (backend/mesher.py convention).
pub fn beam_local_ke_and_r3_backend(
    p1: [f64; 3],
    p2: [f64; 3],
    e_mod: f64,
    g_mod: f64,
    area: f64,
    iy: f64,
    iz: f64,
    j_tors: f64,
) -> ([[f64; 12]; 12], [[f64; 3]; 3], f64) {
    let v = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]];
    let l = norm3(v);
    let mut ke = [[0.0f64; 12]; 12];
    if l < 1e-12 {
        return (ke, [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], 1e-12);
    }
    let ex = [v[0] / l, v[1] / l, v[2] / l];
    let ref_v = if ex[2].abs() > 0.999 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 0.0, 1.0]
    };
    let mut ey = cross(ref_v, ex);
    let ey_n = norm3(ey);
    ey = [ey[0] / ey_n, ey[1] / ey_n, ey[2] / ey_n];
    let ez = cross(ex, ey);
    let r3 = [ex, ey, ez];

    let l2 = l * l;
    let l3 = l2 * l;
    let ea = e_mod * area / l;
    let gj = g_mod * j_tors / l;
    ke[0][0] = ea;
    ke[6][6] = ea;
    ke[0][6] = -ea;
    ke[6][0] = -ea;
    ke[3][3] = gj;
    ke[9][9] = gj;
    ke[3][9] = -gj;
    ke[9][3] = -gj;

    let c1 = 12.0 * e_mod * iz / l3;
    let c2 = 6.0 * e_mod * iz / l2;
    let c3 = 4.0 * e_mod * iz / l;
    let c4 = 2.0 * e_mod * iz / l;
    ke[1][1] = c1;
    ke[7][7] = c1;
    ke[1][7] = -c1;
    ke[7][1] = -c1;
    ke[1][5] = c2;
    ke[5][1] = c2;
    ke[1][11] = c2;
    ke[11][1] = c2;
    ke[7][5] = -c2;
    ke[5][7] = -c2;
    ke[7][11] = -c2;
    ke[11][7] = -c2;
    ke[5][5] = c3;
    ke[11][11] = c3;
    ke[5][11] = c4;
    ke[11][5] = c4;

    let d1 = 12.0 * e_mod * iy / l3;
    let d2 = 6.0 * e_mod * iy / l2;
    let d3 = 4.0 * e_mod * iy / l;
    let d4 = 2.0 * e_mod * iy / l;
    ke[2][2] = d1;
    ke[8][8] = d1;
    ke[2][8] = -d1;
    ke[8][2] = -d1;
    ke[2][4] = -d2;
    ke[4][2] = -d2;
    ke[2][10] = -d2;
    ke[10][2] = -d2;
    ke[8][4] = d2;
    ke[4][8] = d2;
    ke[8][10] = d2;
    ke[10][8] = d2;
    ke[4][4] = d3;
    ke[10][10] = d3;
    ke[4][10] = d4;
    ke[10][4] = d4;

    (ke, r3, l)
}

/// 3D Timoshenko 12x12 local stiffness + 3x3 direction cosine R3 + length L (exact match to `solver.js`).
pub fn beam_local_ke_and_r3_frontend(
    p1: [f64; 3],
    p2: [f64; 3],
    ea_val: f64,
    eiz: f64,
    eiy: f64,
    gj_val: f64,
    gay: f64,
    gaz: f64,
) -> ([[f64; 12]; 12], [[f64; 3]; 3], f64) {
    let mut ex = p2[0] - p1[0];
    let mut ey = p2[1] - p1[1];
    let mut ez = p2[2] - p1[2];
    let l = (ex * ex + ey * ey + ez * ez).sqrt();
    let mut ke = [[0.0f64; 12]; 12];
    if l < 1e-12 {
        return (ke, [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], 1e-12);
    }
    ex /= l;
    ey /= l;
    ez /= l;
    let (mut yx, mut yy, mut yz) = if ez.abs() <= 0.99 {
        let s = ez;
        (-s * ex, -s * ey, 1.0 - s * ez)
    } else {
        let up = if ey.abs() > 0.99 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let mut tx = up[1] * ez - up[2] * ey;
        let mut ty = up[2] * ex - up[0] * ez;
        let mut tz = up[0] * ey - up[1] * ex;
        if ez < 0.0 {
            tx = -tx;
            ty = -ty;
            tz = -tz;
        }
        (tx, ty, tz)
    };
    let yl = (yx * yx + yy * yy + yz * yz).sqrt();
    let inv_yl = if yl > 0.0 { 1.0 / yl } else { 1.0 };
    yx *= inv_yl;
    yy *= inv_yl;
    yz *= inv_yl;
    let zx = ey * yz - ez * yy;
    let zy = ez * yx - ex * yz;
    let zz = ex * yy - ey * yx;
    let r3 = [[ex, ey, ez], [yx, yy, yz], [zx, zy, zz]];

    let l2 = l * l;
    let l3 = l2 * l;
    let ea = ea_val / l;
    let gj = gj_val / l;
    ke[0][0] = ea;
    ke[6][6] = ea;
    ke[0][6] = -ea;
    ke[6][0] = -ea;
    ke[3][3] = gj;
    ke[9][9] = gj;
    ke[3][9] = -gj;
    ke[9][3] = -gj;

    let phi_y = if gay > 1e-12 && eiz > 1e-12 {
        12.0 * eiz / (gay * l2)
    } else {
        0.0
    };
    let dy = 1.0 + phi_y;
    let a = 12.0 * eiz / (l3 * dy);
    let b = 6.0 * eiz / (l2 * dy);
    let c = (4.0 + phi_y) * eiz / (l * dy);
    let d = (2.0 - phi_y) * eiz / (l * dy);
    ke[1][1] = a;
    ke[1][5] = b;
    ke[1][7] = -a;
    ke[1][11] = b;
    ke[5][1] = b;
    ke[5][5] = c;
    ke[5][7] = -b;
    ke[5][11] = d;
    ke[7][1] = -a;
    ke[7][5] = -b;
    ke[7][7] = a;
    ke[7][11] = -b;
    ke[11][1] = b;
    ke[11][5] = d;
    ke[11][7] = -b;
    ke[11][11] = c;

    let phi_z = if gaz > 1e-12 && eiy > 1e-12 {
        12.0 * eiy / (gaz * l2)
    } else {
        0.0
    };
    let dz = 1.0 + phi_z;
    let a2 = 12.0 * eiy / (l3 * dz);
    let b2 = 6.0 * eiy / (l2 * dz);
    let c2 = (4.0 + phi_z) * eiy / (l * dz);
    let d2 = (2.0 - phi_z) * eiy / (l * dz);
    ke[2][2] = a2;
    ke[2][4] = -b2;
    ke[2][8] = -a2;
    ke[2][10] = -b2;
    ke[4][2] = -b2;
    ke[4][4] = c2;
    ke[4][8] = b2;
    ke[4][10] = d2;
    ke[8][2] = -a2;
    ke[8][4] = b2;
    ke[8][8] = a2;
    ke[8][10] = b2;
    ke[10][2] = -b2;
    ke[10][4] = d2;
    ke[10][8] = b2;
    ke[10][10] = c2;

    (ke, r3, l)
}

#[inline]
pub fn beam_ke_and_r3(
    mode: BeamMode,
    p1: [f64; 3],
    p2: [f64; 3],
    bp: &[f64],
) -> ([[f64; 12]; 12], [[f64; 3]; 3], f64) {
    match mode {
        BeamMode::BackendEuler => {
            beam_local_ke_and_r3_backend(p1, p2, bp[0], bp[1], bp[2], bp[3], bp[4], bp[5])
        }
        BeamMode::FrontendTimo => {
            beam_local_ke_and_r3_frontend(p1, p2, bp[0], bp[1], bp[2], bp[3], bp[4], bp[5])
        }
    }
}

/// Block-diagonal 3x3 orthogonal transform T^T * A * T for N 3-DOF blocks.
#[inline]
pub fn rot_block_sym<const N: usize>(a: &[[f64; N]; N], r3: &[[f64; 3]; 3]) -> [[f64; N]; N] {
    let mut tmp = [[0.0f64; N]; N];
    let nblk = N / 3;
    for i in 0..N {
        for b in 0..nblk {
            let c0 = b * 3;
            let a0 = a[i][c0];
            let a1 = a[i][c0 + 1];
            let a2 = a[i][c0 + 2];
            tmp[i][c0] = a0 * r3[0][0] + a1 * r3[1][0] + a2 * r3[2][0];
            tmp[i][c0 + 1] = a0 * r3[0][1] + a1 * r3[1][1] + a2 * r3[2][1];
            tmp[i][c0 + 2] = a0 * r3[0][2] + a1 * r3[1][2] + a2 * r3[2][2];
        }
    }
    let mut out = [[0.0f64; N]; N];
    for b in 0..nblk {
        let r0 = b * 3;
        for j in 0..N {
            let t0 = tmp[r0][j];
            let t1 = tmp[r0 + 1][j];
            let t2 = tmp[r0 + 2][j];
            out[r0][j] = r3[0][0] * t0 + r3[1][0] * t1 + r3[2][0] * t2;
            out[r0 + 1][j] = r3[0][1] * t0 + r3[1][1] * t1 + r3[2][1] * t2;
            out[r0 + 2][j] = r3[0][2] * t0 + r3[1][2] * t1 + r3[2][2] * t2;
        }
    }
    out
}

/// Solve 4x4 linear system A * X = B in-place (Gauss-Jordan with partial pivoting). Returns None if singular.
#[inline]
fn solve_4x4_mat<const M: usize>(mut a: [[f64; 4]; 4], b: &[[f64; M]; 4]) -> Option<[[f64; M]; 4]> {
    let mut rhs = *b;
    for col in 0..4 {
        let mut piv = col;
        let mut best = a[col][col].abs();
        for r in (col + 1)..4 {
            let v = a[r][col].abs();
            if v > best {
                best = v;
                piv = r;
            }
        }
        if best <= 1e-18 {
            return None;
        }
        if piv != col {
            a.swap(piv, col);
            rhs.swap(piv, col);
        }
        let inv = 1.0 / a[col][col];
        for j in col..4 {
            a[col][j] *= inv;
        }
        for j in 0..M {
            rhs[col][j] *= inv;
        }
        for r in 0..4 {
            if r == col {
                continue;
            }
            let f = a[r][col];
            if f == 0.0 {
                continue;
            }
            for j in col..4 {
                a[r][j] -= f * a[col][j];
            }
            for j in 0..M {
                rhs[r][j] -= f * rhs[col][j];
            }
        }
    }
    Some(rhs)
}

#[inline]
fn shell_frame_and_xy(coords: [[f64; 3]; 4]) -> Option<([[f64; 3]; 3], [[f64; 2]; 4])> {
    let p0 = coords[0];
    let p1 = coords[1];
    let p2 = coords[2];
    let p3 = coords[3];
    let mut e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    let l1 = norm3(e1);
    if l1 < 1e-12 {
        return None;
    }
    e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
    let d02 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    let d13 = [p3[0] - p1[0], p3[1] - p1[1], p3[2] - p1[2]];
    let mut e3 = cross(d02, d13);
    let area2 = norm3(e3);
    if area2 < 1e-12 {
        return None;
    }
    e3 = [e3[0] / area2, e3[1] / area2, e3[2] / area2];
    let e2 = cross(e3, e1);
    let r3 = [e1, e2, e3];

    let cx = 0.25 * (p0[0] + p1[0] + p2[0] + p3[0]);
    let cy = 0.25 * (p0[1] + p1[1] + p2[1] + p3[1]);
    let cz = 0.25 * (p0[2] + p1[2] + p2[2] + p3[2]);
    let mut xy = [[0.0f64; 2]; 4];
    for a in 0..4 {
        let dx = coords[a][0] - cx;
        let dy = coords[a][1] - cy;
        let dz = coords[a][2] - cz;
        xy[a][0] = dx * e1[0] + dy * e1[1] + dz * e1[2];
        xy[a][1] = dx * e2[0] + dy * e2[1] + dz * e2[2];
    }
    Some((r3, xy))
}

/// 4-node 3D shell (shared MITC4 plate + Hughes-Brezzi drill):
/// - `use_allman_qm6 == true`: default Allman + Taylor QM6 + HB 3x3 (near YJK NQ6* class)
/// - `use_allman_qm6 == false`: exact OpenSees ShellMITC4 (Q4 + HB 2x2)
pub fn quad_shell_ke_glob_3d(
    coords: [[f64; 3]; 4],
    e_mod: f64,
    nu: f64,
    t: f64,
    use_allman_qm6: bool,
) -> [[f64; 24]; 24] {
    let use_allman = use_allman_qm6;
    let use_qm6 = use_allman_qm6;
    let (r3, xy) = match shell_frame_and_xy(coords) {
        Some(v) => v,
        None => return [[0.0; 24]; 24],
    };

    let c_m = e_mod * t / (1.0 - nu * nu);
    let dm = [
        [c_m, c_m * nu, 0.0],
        [c_m * nu, c_m, 0.0],
        [0.0, 0.0, c_m * 0.5 * (1.0 - nu)],
    ];
    let db_fac = t * t / 12.0;
    let db = [
        [dm[0][0] * db_fac, dm[0][1] * db_fac, 0.0],
        [dm[1][0] * db_fac, dm[1][1] * db_fac, 0.0],
        [0.0, 0.0, dm[2][2] * db_fac],
    ];
    let kappa = 5.0 / 6.0;
    let g_mod = e_mod / (2.0 * (1.0 + nu));
    let ds = kappa * g_mod * t;
    let k_drill_mat = g_mod * t;

    let mut ke_loc = [[0.0f64; 24]; 24];
    let gp = 1.0 / 3.0_f64.sqrt();
    let gps = [-gp, gp];

    let dx_a = xy[1][0] - xy[0][0];
    let dy_a = xy[1][1] - xy[0][1];
    let dx_c = xy[2][0] - xy[3][0];
    let dy_c = xy[2][1] - xy[3][1];
    let dx_d = xy[3][0] - xy[0][0];
    let dy_d = xy[3][1] - xy[0][1];
    let dx_b = xy[2][0] - xy[1][0];
    let dy_b = xy[2][1] - xy[1][1];

    // Taylor QM6 center Jacobian (patch-test exact on arbitrary convex quads)
    let mut qm6_on = use_qm6;
    let mut det_j0 = 0.0f64;
    let mut inv_j0 = [[0.0f64; 2]; 2];
    if qm6_on {
        let d0x = [-0.25, 0.25, 0.25, -0.25];
        let d0y = [-0.25, -0.25, 0.25, 0.25];
        let j00: f64 = (0..4).map(|a| d0x[a] * xy[a][0]).sum();
        let j01: f64 = (0..4).map(|a| d0x[a] * xy[a][1]).sum();
        let j10: f64 = (0..4).map(|a| d0y[a] * xy[a][0]).sum();
        let j11: f64 = (0..4).map(|a| d0y[a] * xy[a][1]).sum();
        det_j0 = j00 * j11 - j01 * j10;
        if det_j0 > 1e-14 {
            inv_j0 = [[j11 / det_j0, -j01 / det_j0], [-j10 / det_j0, j00 / det_j0]];
        } else {
            qm6_on = false;
        }
    }
    let mut k_ma = [[0.0f64; 4]; 12];
    let mut k_aa = [[0.0f64; 4]; 4];
    let mut k_mem = [[0.0f64; 12]; 12];
    let edges = [(0usize, 1usize), (1, 2), (2, 3), (3, 0)];
    let dx_e = [
        xy[1][0] - xy[0][0],
        xy[2][0] - xy[1][0],
        xy[3][0] - xy[2][0],
        xy[0][0] - xy[3][0],
    ];
    let dy_e = [
        xy[1][1] - xy[0][1],
        xy[2][1] - xy[1][1],
        xy[3][1] - xy[2][1],
        xy[0][1] - xy[3][1],
    ];

    // 1) Plate bending + MITC4 assumed shear (2x2 Gauss)
    for &xi in &gps {
        for &eta in &gps {
            let dn_dxi = [
                -0.25 * (1.0 - eta),
                0.25 * (1.0 - eta),
                0.25 * (1.0 + eta),
                -0.25 * (1.0 + eta),
            ];
            let dn_deta = [
                -0.25 * (1.0 - xi),
                -0.25 * (1.0 + xi),
                0.25 * (1.0 + xi),
                0.25 * (1.0 - xi),
            ];
            let j00: f64 = (0..4).map(|a| dn_dxi[a] * xy[a][0]).sum();
            let j01: f64 = (0..4).map(|a| dn_dxi[a] * xy[a][1]).sum();
            let j10: f64 = (0..4).map(|a| dn_deta[a] * xy[a][0]).sum();
            let j11: f64 = (0..4).map(|a| dn_deta[a] * xy[a][1]).sum();
            let det_j = j00 * j11 - j01 * j10;
            if det_j <= 1e-14 {
                continue;
            }
            let inv00 = j11 / det_j;
            let inv01 = -j01 / det_j;
            let inv10 = -j10 / det_j;
            let inv11 = j00 / det_j;
            let mut dnx = [0.0f64; 4];
            let mut dny = [0.0f64; 4];
            for a in 0..4 {
                dnx[a] = inv00 * dn_dxi[a] + inv01 * dn_deta[a];
                dny[a] = inv10 * dn_dxi[a] + inv11 * dn_deta[a];
            }

            let w_a = 0.5 * (1.0 - eta);
            let w_c = 0.5 * (1.0 + eta);
            let w_d = 0.5 * (1.0 - xi);
            let w_b = 0.5 * (1.0 + xi);
            let mut g_xi = [0.0f64; 12];
            let mut g_et = [0.0f64; 12];
            g_xi[0] += -0.5 * w_a;
            g_xi[1] += -0.25 * dy_a * w_a;
            g_xi[2] += 0.25 * dx_a * w_a;
            g_xi[3] += 0.5 * w_a;
            g_xi[4] += -0.25 * dy_a * w_a;
            g_xi[5] += 0.25 * dx_a * w_a;
            g_xi[9] += -0.5 * w_c;
            g_xi[10] += -0.25 * dy_c * w_c;
            g_xi[11] += 0.25 * dx_c * w_c;
            g_xi[6] += 0.5 * w_c;
            g_xi[7] += -0.25 * dy_c * w_c;
            g_xi[8] += 0.25 * dx_c * w_c;
            g_et[0] += -0.5 * w_d;
            g_et[1] += -0.25 * dy_d * w_d;
            g_et[2] += 0.25 * dx_d * w_d;
            g_et[9] += 0.5 * w_d;
            g_et[10] += -0.25 * dy_d * w_d;
            g_et[11] += 0.25 * dx_d * w_d;
            g_et[3] += -0.5 * w_b;
            g_et[4] += -0.25 * dy_b * w_b;
            g_et[5] += 0.25 * dx_b * w_b;
            g_et[6] += 0.5 * w_b;
            g_et[7] += -0.25 * dy_b * w_b;
            g_et[8] += 0.25 * dx_b * w_b;

            let mut bs0 = [0.0f64; 12];
            let mut bs1 = [0.0f64; 12];
            for m in 0..12 {
                bs0[m] = inv00 * g_xi[m] + inv01 * g_et[m];
                bs1[m] = inv10 * g_xi[m] + inv11 * g_et[m];
            }
            let w_s = ds * det_j;
            for i in 0..12 {
                let gi = 6 * (i / 3) + 2 + (i % 3);
                for j in 0..12 {
                    let gj = 6 * (j / 3) + 2 + (j % 3);
                    ke_loc[gi][gj] += (bs0[i] * bs0[j] + bs1[i] * bs1[j]) * w_s;
                }
            }
            for a in 0..4 {
                let ba = 6 * a;
                let nxa = dnx[a];
                let nya = dny[a];
                let bb_rx = [-nya * db[1][0], -nya * db[1][1], -nxa * db[2][2]];
                let bb_ry = [nxa * db[0][0], nxa * db[0][1], nya * db[2][2]];
                for b in 0..4 {
                    let bb = 6 * b;
                    let nxb = dnx[b];
                    let nyb = dny[b];
                    ke_loc[ba + 3][bb + 3] += (bb_rx[1] * (-nyb) + bb_rx[2] * (-nxb)) * det_j;
                    ke_loc[ba + 3][bb + 4] += (bb_rx[0] * nxb + bb_rx[2] * nyb) * det_j;
                    ke_loc[ba + 4][bb + 3] += (bb_ry[1] * (-nyb) + bb_ry[2] * (-nxb)) * det_j;
                    ke_loc[ba + 4][bb + 4] += (bb_ry[0] * nxb + bb_ry[2] * nyb) * det_j;
                }
            }
        }
    }

    // 2) Membrane + Hughes-Brezzi coupled drill (3x3 Gauss for Allman, 2x2 Gauss for Q4)
    let gp3 = [-(0.6f64).sqrt(), 0.0f64, (0.6f64).sqrt()];
    let wt3 = [5.0 / 9.0, 8.0 / 9.0, 5.0 / 9.0];
    let gp2_arr = [-gp, gp];
    let wt2_arr = [1.0f64, 1.0f64];
    let (m_pts, m_wts): (&[f64], &[f64]) = if use_allman {
        (&gp3, &wt3)
    } else {
        (&gp2_arr, &wt2_arr)
    };

    for (&xi, &wx) in m_pts.iter().zip(m_wts.iter()) {
        for (&eta, &wy) in m_pts.iter().zip(m_wts.iter()) {
            let n_sh = [
                0.25 * (1.0 - xi) * (1.0 - eta),
                0.25 * (1.0 + xi) * (1.0 - eta),
                0.25 * (1.0 + xi) * (1.0 + eta),
                0.25 * (1.0 - xi) * (1.0 + eta),
            ];
            let dn_dxi = [
                -0.25 * (1.0 - eta),
                0.25 * (1.0 - eta),
                0.25 * (1.0 + eta),
                -0.25 * (1.0 + eta),
            ];
            let dn_deta = [
                -0.25 * (1.0 - xi),
                -0.25 * (1.0 + xi),
                0.25 * (1.0 + xi),
                0.25 * (1.0 - xi),
            ];
            let j00: f64 = (0..4).map(|a| dn_dxi[a] * xy[a][0]).sum();
            let j01: f64 = (0..4).map(|a| dn_dxi[a] * xy[a][1]).sum();
            let j10: f64 = (0..4).map(|a| dn_deta[a] * xy[a][0]).sum();
            let j11: f64 = (0..4).map(|a| dn_deta[a] * xy[a][1]).sum();
            let det_j = j00 * j11 - j01 * j10;
            if det_j <= 1e-14 {
                continue;
            }
            let inv00 = j11 / det_j;
            let inv01 = -j01 / det_j;
            let inv10 = -j10 / det_j;
            let inv11 = j00 / det_j;
            let mut bm12 = [[0.0f64; 12]; 3];
            let mut bdr12 = [0.0f64; 12];
            for a in 0..4 {
                let nx = inv00 * dn_dxi[a] + inv01 * dn_deta[a];
                let ny = inv10 * dn_dxi[a] + inv11 * dn_deta[a];
                bm12[0][3 * a] = nx;
                bm12[1][3 * a + 1] = ny;
                bm12[2][3 * a] = ny;
                bm12[2][3 * a + 1] = nx;
                bdr12[3 * a] = 0.5 * ny;
                bdr12[3 * a + 1] = -0.5 * nx;
                bdr12[3 * a + 2] = n_sh[a];
            }
            if use_allman {
                let dnb_xi = [
                    -xi * (1.0 - eta),
                    0.5 * (1.0 - eta * eta),
                    -xi * (1.0 + eta),
                    -0.5 * (1.0 - eta * eta),
                ];
                let dnb_et = [
                    -0.5 * (1.0 - xi * xi),
                    -eta * (1.0 + xi),
                    0.5 * (1.0 - xi * xi),
                    -eta * (1.0 - xi),
                ];
                for ke_idx in 0..4 {
                    let bx = inv00 * dnb_xi[ke_idx] + inv01 * dnb_et[ke_idx];
                    let by = inv10 * dnb_xi[ke_idx] + inv11 * dnb_et[ke_idx];
                    let du_x = 0.125 * dy_e[ke_idx] * bx;
                    let du_y = 0.125 * dy_e[ke_idx] * by;
                    let dv_x = -0.125 * dx_e[ke_idx] * bx;
                    let dv_y = -0.125 * dx_e[ke_idx] * by;
                    let (ni, nj) = edges[ke_idx];
                    let col_j = 3 * nj + 2;
                    let col_i = 3 * ni + 2;
                    bm12[0][col_j] += du_x;
                    bm12[1][col_j] += dv_y;
                    bm12[2][col_j] += du_y + dv_x;
                    bdr12[col_j] += -0.5 * (dv_x - du_y);
                    bm12[0][col_i] -= du_x;
                    bm12[1][col_i] -= dv_y;
                    bm12[2][col_i] -= du_y + dv_x;
                    bdr12[col_i] -= -0.5 * (dv_x - du_y);
                }
            }
            let wdet = det_j * wx * wy;
            let wdr = k_drill_mat * wdet;
            for i in 0..12 {
                let d0 = dm[0][0] * bm12[0][i] + dm[0][1] * bm12[1][i];
                let d1 = dm[1][0] * bm12[0][i] + dm[1][1] * bm12[1][i];
                let d2 = dm[2][2] * bm12[2][i];
                for j in 0..12 {
                    k_mem[i][j] += (d0 * bm12[0][j] + d1 * bm12[1][j] + d2 * bm12[2][j]) * wdet
                        + bdr12[i] * bdr12[j] * wdr;
                }
            }
            if qm6_on {
                let sc = det_j0 / det_j;
                let n5x = sc * (inv_j0[0][0] * (-2.0 * xi));
                let n5y = sc * (inv_j0[1][0] * (-2.0 * xi));
                let n6x = sc * (inv_j0[0][1] * (-2.0 * eta));
                let n6y = sc * (inv_j0[1][1] * (-2.0 * eta));
                let gm = [
                    [n5x, 0.0, n6x, 0.0],
                    [0.0, n5y, 0.0, n6y],
                    [n5y, n5x, n6y, n6x],
                ];
                let mut dmgm = [[0.0f64; 4]; 3];
                for r in 0..3 {
                    for c in 0..4 {
                        dmgm[r][c] = dm[r][0] * gm[0][c] + dm[r][1] * gm[1][c] + dm[r][2] * gm[2][c];
                    }
                }
                for r in 0..4 {
                    for c in 0..4 {
                        k_aa[r][c] +=
                            (gm[0][r] * dmgm[0][c] + gm[1][r] * dmgm[1][c] + gm[2][r] * dmgm[2][c])
                                * wdet;
                    }
                }
                for i in 0..12 {
                    for c in 0..4 {
                        k_ma[i][c] += (bm12[0][i] * dmgm[0][c]
                            + bm12[1][i] * dmgm[1][c]
                            + bm12[2][i] * dmgm[2][c])
                            * wdet;
                    }
                }
            }
        }
    }

    if qm6_on {
        let mut k_am = [[0.0f64; 12]; 4];
        for i in 0..12 {
            for j in 0..4 {
                k_am[j][i] = k_ma[i][j];
            }
        }
        if let Some(sol) = solve_4x4_mat(k_aa, &k_am) {
            for i in 0..12 {
                for j in 0..12 {
                    k_mem[i][j] -= k_ma[i][0] * sol[0][j]
                        + k_ma[i][1] * sol[1][j]
                        + k_ma[i][2] * sol[2][j]
                        + k_ma[i][3] * sol[3][j];
                }
            }
        }
    }

    let mdofs = [0usize, 1, 5, 6, 7, 11, 12, 13, 17, 18, 19, 23];
    for i in 0..12 {
        let gi = mdofs[i];
        for j in 0..12 {
            ke_loc[gi][mdofs[j]] += k_mem[i][j];
        }
    }

    rot_block_sym::<24>(&ke_loc, &r3)
}

/// Center stress/moment/shear of a 4-node 3D shell matching `solver.js` (`evalLoadCase3D` / `recover`):
/// returns `[sx, sy, txy, mx, my, mxy, vx, vy]` (membrane stresses `sx, sy, txy` in force/area, moments per unit length, shears per unit length).
pub fn quad_shell_center_stress(
    coords: [[f64; 3]; 4],
    e_mod: f64,
    nu: f64,
    t: f64,
    ug: &[f64; 24],
) -> [f64; 8] {
    let (r3, xy) = match shell_frame_and_xy(coords) {
        Some(v) => v,
        None => return [0.0; 8],
    };
    let mut ul = [0.0f64; 24];
    for a in 0..4 {
        let o = a * 6;
        for blk in 0..2 {
            let b = o + blk * 3;
            ul[b] = r3[0][0] * ug[b] + r3[0][1] * ug[b + 1] + r3[0][2] * ug[b + 2];
            ul[b + 1] = r3[1][0] * ug[b] + r3[1][1] * ug[b + 1] + r3[1][2] * ug[b + 2];
            ul[b + 2] = r3[2][0] * ug[b] + r3[2][1] * ug[b + 1] + r3[2][2] * ug[b + 2];
        }
    }

    // Plane stress D (unit thickness for membrane stresses sx, sy, txy)
    let c0 = e_mod / (1.0 - nu * nu);
    let d00 = c0;
    let d01 = c0 * nu;
    let d22 = c0 * 0.5 * (1.0 - nu);
    let db_fac = t * t * t / 12.0;
    let kappa = 5.0 / 6.0;
    let g_mod = e_mod / (2.0 * (1.0 + nu));
    let ds = kappa * g_mod * t;

    // Shape derivatives at (xi=0, eta=0)
    let dn_dxi = [-0.25, 0.25, 0.25, -0.25];
    let dn_deta = [-0.25, -0.25, 0.25, 0.25];
    let j00: f64 = (0..4).map(|a| dn_dxi[a] * xy[a][0]).sum();
    let j01: f64 = (0..4).map(|a| dn_dxi[a] * xy[a][1]).sum();
    let j10: f64 = (0..4).map(|a| dn_deta[a] * xy[a][0]).sum();
    let j11: f64 = (0..4).map(|a| dn_deta[a] * xy[a][1]).sum();
    let det_j = j00 * j11 - j01 * j10;
    if det_j <= 1e-14 {
        return [0.0; 8];
    }
    let inv00 = j11 / det_j;
    let inv01 = -j01 / det_j;
    let inv10 = -j10 / det_j;
    let inv11 = j00 / det_j;

    let mut exx = 0.0f64;
    let mut eyy = 0.0f64;
    let mut gxy = 0.0f64;
    let mut kxx = 0.0f64;
    let mut kyy = 0.0f64;
    let mut kxy = 0.0f64;
    for a in 0..4 {
        let nx = inv00 * dn_dxi[a] + inv01 * dn_deta[a];
        let ny = inv10 * dn_dxi[a] + inv11 * dn_deta[a];
        let o = a * 6;
        let u = ul[o];
        let v = ul[o + 1];
        let rx = ul[o + 3];
        let ry = ul[o + 4];
        exx += nx * u;
        eyy += ny * v;
        gxy += ny * u + nx * v;
        kxx += nx * ry;
        kyy += -ny * rx;
        kxy += ny * ry - nx * rx;
    }
    let sx = d00 * exx + d01 * eyy;
    let sy = d01 * exx + d00 * eyy;
    let txy = d22 * gxy;
    let mx = db_fac * (d00 * kxx + d01 * kyy);
    let my = db_fac * (d01 * kxx + d00 * kyy);
    let mxy = db_fac * (d22 * kxy);

    // MITC4 transverse shear at (0, 0)
    let dx_a = xy[1][0] - xy[0][0];
    let dy_a = xy[1][1] - xy[0][1];
    let dx_c = xy[2][0] - xy[3][0];
    let dy_c = xy[2][1] - xy[3][1];
    let dx_d = xy[3][0] - xy[0][0];
    let dy_d = xy[3][1] - xy[0][1];
    let dx_b = xy[2][0] - xy[1][0];
    let dy_b = xy[2][1] - xy[1][1];
    let w = [ul[2], ul[8], ul[14], ul[20]];
    let rx = [ul[3], ul[9], ul[15], ul[21]];
    let ry = [ul[4], ul[10], ul[16], ul[22]];
    let g_xi_0 = 0.25 * (w[1] - w[0] + w[2] - w[3])
        + 0.125 * (-dy_a * (rx[0] + rx[1]) + dx_a * (ry[0] + ry[1]))
        + 0.125 * (-dy_c * (rx[2] + rx[3]) + dx_c * (ry[2] + ry[3]));
    let g_et_0 = 0.25 * (w[3] - w[0] + w[2] - w[1])
        + 0.125 * (-dy_d * (rx[0] + rx[3]) + dx_d * (ry[0] + ry[3]))
        + 0.125 * (-dy_b * (rx[1] + rx[2]) + dx_b * (ry[1] + ry[2]));
    let vx = ds * (inv00 * g_xi_0 + inv01 * g_et_0);
    let vy = ds * (inv10 * g_xi_0 + inv11 * g_et_0);

    [sx, sy, txy, mx, my, mxy, vx, vy]
}

#[derive(Clone, Copy)]
pub enum DofMap {
    Fixed,
    Single(u32),
    /// `(master_t_red, master_rz_red, coef_rz)`: val = 1.0 * u_t + coef_rz * u_rz
    Pair(u32, u32, f64),
}

impl DofMap {
    #[inline]
    pub fn for_each_term<F: FnMut(u32, f64)>(self, mut f: F) {
        match self {
            DofMap::Fixed => {}
            DofMap::Single(r) => f(r, 1.0),
            DofMap::Pair(r1, r2, c2) => {
                f(r1, 1.0);
                if c2 != 0.0 {
                    f(r2, c2);
                }
            }
        }
    }
}

/// Low-peak-memory symmetric lower-triangle CSC accumulator.
/// Deduplicates on the fly per column:
/// - small columns (avg ~22 nnz): flat `Vec<(u32, f64)>` with linear scan (zero hash overhead)
/// - large columns (>64 nnz, e.g., rigid diaphragm masters): `HashMap<u32, f64>` (O(1) insert)
/// Avoids pushing ~35M raw duplicate `Triplet` structs (~0.8–1.1 GB peak on 454k DOF!).
struct SymLowerCscBuilder {
    nf: usize,
    small: Vec<Vec<(u32, f64)>>,
    large: HashMap<usize, HashMap<u32, f64>>,
    is_large: Vec<bool>,
}

const PROMOTE_THRESHOLD: usize = 64;

impl SymLowerCscBuilder {
    fn new(nf: usize) -> Self {
        Self {
            nf,
            small: (0..nf).map(|_| Vec::new()).collect(),
            large: HashMap::new(),
            is_large: vec![false; nf],
        }
    }

    #[inline]
    fn add(&mut self, row: usize, col: usize, val: f64) {
        debug_assert!(row >= col);
        if val == 0.0 {
            return;
        }
        let r32 = row as u32;
        if self.is_large[col] {
            let map = self.large.get_mut(&col).unwrap();
            *map.entry(r32).or_insert(0.0) += val;
            return;
        }
        let v = &mut self.small[col];
        for entry in v.iter_mut() {
            if entry.0 == r32 {
                entry.1 += val;
                return;
            }
        }
        if v.len() >= PROMOTE_THRESHOLD {
            let mut map = HashMap::with_capacity(v.len() * 2 + 16);
            for (k, fv) in v.drain(..) {
                map.insert(k, fv);
            }
            v.shrink_to_fit();
            *map.entry(r32).or_insert(0.0) += val;
            self.large.insert(col, map);
            self.is_large[col] = true;
        } else {
            v.push((r32, val));
        }
    }

    /// Consume builder and construct a strictly sorted lower-triangle `SparseColMat<usize, f64>`.
    fn into_sparse_col_mat(mut self) -> Result<SparseColMat<usize, f64>, String> {
        let nf = self.nf;
        let mut col_ptr = Vec::with_capacity(nf + 1);
        let mut nnz = 0usize;
        col_ptr.push(0);
        for col in 0..nf {
            let cnt = if self.is_large[col] {
                self.large.get(&col).map_or(0, |m| m.len())
            } else {
                self.small[col].len()
            };
            nnz = nnz
                .checked_add(cnt)
                .ok_or_else(|| "CSC nnz overflow".to_string())?;
            col_ptr.push(nnz);
        }

        let mut row_idx = Vec::with_capacity(nnz);
        let mut vals = Vec::with_capacity(nnz);
        let mut scratch: Vec<(u32, f64)> = Vec::new();
        for col in 0..nf {
            if self.is_large[col] {
                if let Some(map) = self.large.remove(&col) {
                    scratch.clear();
                    scratch.reserve(map.len());
                    for (r, v) in map {
                        scratch.push((r, v));
                    }
                    scratch.sort_unstable_by_key(|e| e.0);
                    for &(r, v) in &scratch {
                        row_idx.push(r as usize);
                        vals.push(v);
                    }
                }
            } else {
                let mut v = std::mem::take(&mut self.small[col]);
                v.sort_unstable_by_key(|e| e.0);
                for (r, fv) in v {
                    row_idx.push(r as usize);
                    vals.push(fv);
                }
            }
        }
        drop(scratch);
        drop(self.small);
        drop(self.large);
        drop(self.is_large);

        let sym = SymbolicSparseColMat::new_checked(nf, nf, col_ptr, None, row_idx);
        Ok(SparseColMat::new(sym, vals))
    }
}

/// Input specification for `FeSystem::assemble_condense_factor`.
pub struct FeInput<'a> {
    pub nodes_xyz: &'a [f64],
    pub beam_conn: &'a [i32],
    pub beam_props: &'a [f64],
    pub shell_conn: &'a [i32],
    pub shell_props: &'a [f64],
    pub fixed_mask: &'a [u8],
    pub diaph_offsets: &'a [i32],
    pub diaph_masters: &'a [i32],
    pub diaph_slaves: &'a [i32],
    pub beam_mode: BeamMode,
    pub use_allman_qm6: bool,
    pub keep_k_red: bool,
}

pub struct FeSystem {
    pub ndof: usize,
    pub nf: usize,
    pub nnz_lower: usize,
    pub assemble_sec: f64,
    pub factor_sec: f64,
    beam_mode: BeamMode,
    use_allman_qm6: bool,
    dof_map: Vec<DofMap>,
    free_red_dofs: Vec<i32>,
    zero_red_dofs: Vec<usize>,
    k_red: Option<SparseColMat<usize, f64>>,
    llt: Llt<usize, f64>,
    // Compact geometry/props (~6 MB for 454k DOF) for on-demand forces, stresses & reactions
    nodes_xyz: Vec<f64>,
    beam_conn: Vec<i32>,
    beam_props: Vec<f64>,
    shell_conn: Vec<i32>,
    shell_props: Vec<f64>,
    fixed_mask: Vec<u8>,
    fixed_beam_idxs: Vec<u32>,
    fixed_shell_idxs: Vec<u32>,
}

#[inline]
fn scatter_sym<const N: usize>(
    ke: &[[f64; N]; N],
    dofs: &[usize; N],
    dof_map: &[DofMap],
    builder: &mut SymLowerCscBuilder,
    diag_red: &mut [f64],
) {
    for i in 0..N {
        let di = dof_map[dofs[i]];
        if matches!(di, DofMap::Fixed) {
            continue;
        }
        for j in 0..N {
            let v = ke[i][j];
            if v == 0.0 {
                continue;
            }
            let dj = dof_map[dofs[j]];
            if matches!(dj, DofMap::Fixed) {
                continue;
            }
            di.for_each_term(|ri, ci| {
                dj.for_each_term(|rj, cj| {
                    if ri >= rj {
                        let val = v * ci * cj;
                        builder.add(ri as usize, rj as usize, val);
                        if ri == rj {
                            diag_red[ri as usize] += val;
                        }
                    }
                });
            });
        }
    }
}

impl FeSystem {
    pub fn assemble_condense_factor(input: FeInput<'_>) -> Result<Self, String> {
        let t_all = Timer::start();
        let nodes = input.nodes_xyz;
        let b_conn = input.beam_conn;
        let b_props = input.beam_props;
        let s_conn = input.shell_conn;
        let s_props = input.shell_props;
        let fixed_in = input.fixed_mask;
        let d_off = input.diaph_offsets;
        let d_mas = input.diaph_masters;
        let d_slv = input.diaph_slaves;
        let bstride = input.beam_mode.props_stride();

        let n_nodes = nodes.len() / 3;
        let ndof = n_nodes * 6;
        let n_beams = b_conn.len() / 2;
        let n_shells = s_conn.len() / 4;
        if fixed_in.len() != ndof {
            return Err(format!(
                "fixed_mask length mismatch: got {}, expected {}",
                fixed_in.len(),
                ndof
            ));
        }
        if b_props.len() != n_beams * bstride {
            return Err(format!(
                "beam_props length mismatch: got {}, expected {}",
                b_props.len(),
                n_beams * bstride
            ));
        }
        if s_props.len() != n_shells * 4 {
            return Err(format!(
                "shell_props length mismatch: got {}, expected {}",
                s_props.len(),
                n_shells * 4
            ));
        }

        // Build rigid diaphragm slave map BEFORE assigning reduced DOF indices
        let mut is_slave = vec![false; ndof];
        let mut slave_target = vec![(0u32, 0u32, 0.0f64, false); ndof];
        for di in 0..d_mas.len() {
            let m = d_mas[di] as usize;
            let mx = nodes[m * 3];
            let my = nodes[m * 3 + 1];
            let st = d_off[di] as usize;
            let en = d_off[di + 1] as usize;
            for &s_i32 in &d_slv[st..en] {
                let s = s_i32 as usize;
                if fixed_in[6 * s] != 0 || fixed_in[6 * s + 1] != 0 || fixed_in[6 * s + 5] != 0 {
                    continue;
                }
                let dx = nodes[s * 3] - mx;
                let dy = nodes[s * 3 + 1] - my;
                is_slave[6 * s] = true;
                slave_target[6 * s] = ((6 * m) as u32, (6 * m + 5) as u32, -dy, false);
                is_slave[6 * s + 1] = true;
                slave_target[6 * s + 1] = ((6 * m + 1) as u32, (6 * m + 5) as u32, dx, false);
                is_slave[6 * s + 5] = true;
                slave_target[6 * s + 5] = ((6 * m + 5) as u32, 0, 0.0, true);
            }
        }

        let mut dof2red = vec![u32::MAX; ndof];
        let mut free_red_dofs = Vec::new();
        let mut nf = 0u32;
        for d in 0..ndof {
            if fixed_in[d] == 0 && !is_slave[d] {
                dof2red[d] = nf;
                free_red_dofs.push(d as i32);
                nf += 1;
            }
        }
        let nf_usize = nf as usize;

        let mut dof_map = vec![DofMap::Fixed; ndof];
        for d in 0..ndof {
            if fixed_in[d] != 0 {
                continue;
            }
            if is_slave[d] {
                let (mt, mrz, coef, rz_only) = slave_target[d];
                let rt = dof2red[mt as usize];
                if rz_only {
                    dof_map[d] = if rt != u32::MAX {
                        DofMap::Single(rt)
                    } else {
                        DofMap::Fixed
                    };
                } else {
                    let rrz = dof2red[mrz as usize];
                    if rt != u32::MAX && rrz != u32::MAX {
                        dof_map[d] = DofMap::Pair(rt, rrz, coef);
                    } else if rt != u32::MAX {
                        dof_map[d] = DofMap::Single(rt);
                    } else if rrz != u32::MAX {
                        dof_map[d] = DofMap::Pair(rrz, 0, 0.0);
                    }
                }
            } else {
                dof_map[d] = DofMap::Single(dof2red[d]);
            }
        }
        drop(is_slave);
        drop(slave_target);
        drop(dof2red);

        let mut builder = SymLowerCscBuilder::new(nf_usize);
        let mut diag_red = vec![0.0f64; nf_usize];
        let mut fixed_beam_idxs = Vec::new();
        let mut fixed_shell_idxs = Vec::new();

        // 1. Beams
        for bi in 0..n_beams {
            let a = b_conn[bi * 2] as usize;
            let b = b_conn[bi * 2 + 1] as usize;
            let p1 = [nodes[a * 3], nodes[a * 3 + 1], nodes[a * 3 + 2]];
            let p2 = [nodes[b * 3], nodes[b * 3 + 1], nodes[b * 3 + 2]];
            let bp = &b_props[bi * bstride..bi * bstride + bstride];
            let (ke_loc, r3, _l) = beam_ke_and_r3(input.beam_mode, p1, p2, bp);
            let ke_glob = rot_block_sym::<12>(&ke_loc, &r3);
            let dofs = [
                6 * a, 6 * a + 1, 6 * a + 2, 6 * a + 3, 6 * a + 4, 6 * a + 5,
                6 * b, 6 * b + 1, 6 * b + 2, 6 * b + 3, 6 * b + 4, 6 * b + 5,
            ];
            scatter_sym::<12>(&ke_glob, &dofs, &dof_map, &mut builder, &mut diag_red);
            if dofs.iter().any(|&d| fixed_in[d] != 0) {
                fixed_beam_idxs.push(bi as u32);
            }
        }

        // 2. Shells
        for si in 0..n_shells {
            let n0 = s_conn[si * 4] as usize;
            let n1 = s_conn[si * 4 + 1] as usize;
            let n2 = s_conn[si * 4 + 2] as usize;
            let n3 = s_conn[si * 4 + 3] as usize;
            let coords = [
                [nodes[n0 * 3], nodes[n0 * 3 + 1], nodes[n0 * 3 + 2]],
                [nodes[n1 * 3], nodes[n1 * 3 + 1], nodes[n1 * 3 + 2]],
                [nodes[n2 * 3], nodes[n2 * 3 + 1], nodes[n2 * 3 + 2]],
                [nodes[n3 * 3], nodes[n3 * 3 + 1], nodes[n3 * 3 + 2]],
            ];
            let sp = &s_props[si * 4..si * 4 + 4];
            let ke_glob = quad_shell_ke_glob_3d(coords, sp[0], sp[1], sp[2], input.use_allman_qm6);
            let dofs = [
                6 * n0, 6 * n0 + 1, 6 * n0 + 2, 6 * n0 + 3, 6 * n0 + 4, 6 * n0 + 5,
                6 * n1, 6 * n1 + 1, 6 * n1 + 2, 6 * n1 + 3, 6 * n1 + 4, 6 * n1 + 5,
                6 * n2, 6 * n2 + 1, 6 * n2 + 2, 6 * n2 + 3, 6 * n2 + 4, 6 * n2 + 5,
                6 * n3, 6 * n3 + 1, 6 * n3 + 2, 6 * n3 + 3, 6 * n3 + 4, 6 * n3 + 5,
            ];
            scatter_sym::<24>(&ke_glob, &dofs, &dof_map, &mut builder, &mut diag_red);
            if dofs.iter().any(|&d| fixed_in[d] != 0) {
                fixed_shell_idxs.push(si as u32);
            }
        }

        // Guard any zero-stiffness reduced DOFs
        let mut max_diag = 0.0f64;
        for &d in &diag_red {
            let ad = d.abs();
            if ad > max_diag {
                max_diag = ad;
            }
        }
        let mut zero_red_dofs = Vec::new();
        if max_diag > 0.0 {
            let tol = max_diag * 1e-12;
            for (ri, &d) in diag_red.iter().enumerate() {
                if d.abs() <= tol {
                    builder.add(ri, ri, 1.0);
                    zero_red_dofs.push(ri);
                }
            }
        }
        drop(diag_red);

        let k_red_mat = builder.into_sparse_col_mat()?;
        let nnz_lower = k_red_mat.compute_nnz();
        let assemble_sec = t_all.elapsed_sec();

        let t_fac = Timer::start();
        let symbolic = SymbolicLlt::try_new(k_red_mat.symbolic(), Side::Lower)
            .map_err(|e| format!("SymbolicLlt failed: {e:?}"))?;
        let llt = Llt::try_new_with_symbolic(symbolic, k_red_mat.as_ref(), Side::Lower)
            .map_err(|e| format!("Llt factor failed: {e:?}"))?;
        let factor_sec = t_fac.elapsed_sec();

        let k_red = if input.keep_k_red {
            Some(k_red_mat)
        } else {
            drop(k_red_mat);
            None
        };

        Ok(Self {
            ndof,
            nf: nf_usize,
            nnz_lower,
            assemble_sec,
            factor_sec,
            beam_mode: input.beam_mode,
            use_allman_qm6: input.use_allman_qm6,
            dof_map,
            free_red_dofs,
            zero_red_dofs,
            k_red,
            llt,
            nodes_xyz: nodes.to_vec(),
            beam_conn: b_conn.to_vec(),
            beam_props: b_props.to_vec(),
            shell_conn: s_conn.to_vec(),
            shell_props: s_props.to_vec(),
            fixed_mask: fixed_in.to_vec(),
            fixed_beam_idxs,
            fixed_shell_idxs,
        })
    }

    pub fn solve_full_cases_into(
        &self,
        f_cases: &[f64],
        nrhs: usize,
        u_out: &mut [f64],
    ) -> Result<(), String> {
        if f_cases.len() != self.ndof * nrhs || u_out.len() != self.ndof * nrhs {
            return Err("f_cases/u_out length mismatch".to_string());
        }
        let mut rhs_mat = faer::Mat::<f64>::zeros(self.nf, nrhs);
        for c in 0..nrhs {
            let base = c * self.ndof;
            for d in 0..self.ndof {
                let fv = f_cases[base + d];
                if fv != 0.0 {
                    self.dof_map[d].for_each_term(|r, coef| {
                        rhs_mat[(r as usize, c)] += coef * fv;
                    });
                }
            }
            for &zr in &self.zero_red_dofs {
                rhs_mat[(zr, c)] = 0.0;
            }
        }
        self.llt.solve_in_place(rhs_mat.as_mut());
        for c in 0..nrhs {
            for &zr in &self.zero_red_dofs {
                rhs_mat[(zr, c)] = 0.0;
            }
        }
        for c in 0..nrhs {
            let base = c * self.ndof;
            for d in 0..self.ndof {
                let mut val = 0.0f64;
                self.dof_map[d].for_each_term(|r, coef| {
                    val += coef * rhs_mat[(r as usize, c)];
                });
                u_out[base + d] = val;
            }
        }
        Ok(())
    }

    pub fn solve_red_batch_inplace(&self, buf: &mut [f64], nrhs: usize) -> Result<(), String> {
        if buf.len() != self.nf * nrhs {
            return Err("rhs length mismatch".to_string());
        }
        let mut mat = faer::Mat::<f64>::from_fn(self.nf, nrhs, |r, c| buf[c * self.nf + r]);
        for c in 0..nrhs {
            for &zr in &self.zero_red_dofs {
                mat[(zr, c)] = 0.0;
            }
        }
        self.llt.solve_in_place(mat.as_mut());
        for c in 0..nrhs {
            for &zr in &self.zero_red_dofs {
                mat[(zr, c)] = 0.0;
            }
        }
        for c in 0..nrhs {
            for r in 0..self.nf {
                buf[c * self.nf + r] = mat[(r, c)];
            }
        }
        Ok(())
    }

    pub fn matmul_kred(&self, x: &[f64], nrhs: usize, y: &mut [f64]) -> Result<(), String> {
        let k_red = self
            .k_red
            .as_ref()
            .ok_or_else(|| "k_red was not retained for this FeSystem".to_string())?;
        if x.len() != self.nf * nrhs || y.len() != self.nf * nrhs {
            return Err("x/y length mismatch".to_string());
        }
        y.fill(0.0);
        let sym = k_red.symbolic();
        let vals = k_red.val();
        for col in 0..self.nf {
            let row_indices = sym.row_idx_of_col_raw(col);
            let col_start = sym.col_ptr()[col];
            for (k, &row) in row_indices.iter().enumerate() {
                let a = vals[col_start + k];
                if row == col {
                    for j in 0..nrhs {
                        let off = j * self.nf;
                        y[off + row] += a * x[off + col];
                    }
                } else {
                    for j in 0..nrhs {
                        let off = j * self.nf;
                        y[off + row] += a * x[off + col];
                        y[off + col] += a * x[off + row];
                    }
                }
            }
        }
        Ok(())
    }

    pub fn matmul_mred(&self, m_nodal: &[f64], v: &[f64], nrhs: usize, out: &mut [f64]) -> Result<(), String> {
        let n_nodes = self.ndof / 6;
        if m_nodal.len() != n_nodes || v.len() != self.nf * nrhs || out.len() != self.nf * nrhs {
            return Err("m_nodal/v/out length mismatch".to_string());
        }
        out.fill(0.0);
        for j in 0..nrhs {
            let off = j * self.nf;
            for ni in 0..n_nodes {
                let m = m_nodal[ni];
                if m == 0.0 {
                    continue;
                }
                for comp in 0..3 {
                    let d = 6 * ni + comp;
                    let dm = self.dof_map[d];
                    if matches!(dm, DofMap::Fixed) {
                        continue;
                    }
                    let mut uv = 0.0f64;
                    dm.for_each_term(|r, c| {
                        uv += c * v[off + r as usize];
                    });
                    let muv = m * uv;
                    dm.for_each_term(|r, c| {
                        out[off + r as usize] += c * muv;
                    });
                }
            }
        }
        Ok(())
    }

    pub fn expand_u(&self, u_red: &[f64], u_full_out: &mut [f64]) -> Result<(), String> {
        if u_red.len() != self.nf || u_full_out.len() != self.ndof {
            return Err("u_red/u_full length mismatch".to_string());
        }
        for d in 0..self.ndof {
            let mut val = 0.0f64;
            self.dof_map[d].for_each_term(|r, c| {
                val += c * u_red[r as usize];
            });
            u_full_out[d] = val;
        }
        Ok(())
    }

    pub fn beam_local_forces_f32(&self, u_full: &[f64], out: &mut [f32]) -> Result<(), String> {
        let n_beams = self.beam_conn.len() / 2;
        if u_full.len() != self.ndof || out.len() != n_beams * 12 {
            return Err("u_full/out length mismatch".to_string());
        }
        let bstride = self.beam_mode.props_stride();
        for bi in 0..n_beams {
            let a = self.beam_conn[bi * 2] as usize;
            let b = self.beam_conn[bi * 2 + 1] as usize;
            let p1 = [
                self.nodes_xyz[a * 3],
                self.nodes_xyz[a * 3 + 1],
                self.nodes_xyz[a * 3 + 2],
            ];
            let p2 = [
                self.nodes_xyz[b * 3],
                self.nodes_xyz[b * 3 + 1],
                self.nodes_xyz[b * 3 + 2],
            ];
            let bp = &self.beam_props[bi * bstride..bi * bstride + bstride];
            let (ke, r3, _l) = beam_ke_and_r3(self.beam_mode, p1, p2, bp);
            let mut ug = [0.0f64; 12];
            ug[0..6].copy_from_slice(&u_full[6 * a..6 * a + 6]);
            ug[6..12].copy_from_slice(&u_full[6 * b..6 * b + 6]);
            let mut ul = [0.0f64; 12];
            for blk in 0..4 {
                let o = blk * 3;
                ul[o] = r3[0][0] * ug[o] + r3[0][1] * ug[o + 1] + r3[0][2] * ug[o + 2];
                ul[o + 1] = r3[1][0] * ug[o] + r3[1][1] * ug[o + 1] + r3[1][2] * ug[o + 2];
                ul[o + 2] = r3[2][0] * ug[o] + r3[2][1] * ug[o + 1] + r3[2][2] * ug[o + 2];
            }
            let ob = bi * 12;
            for i in 0..12 {
                let mut s = 0.0f64;
                for j in 0..12 {
                    s += ke[i][j] * ul[j];
                }
                out[ob + i] = s as f32;
            }
        }
        Ok(())
    }

    pub fn beam_local_forces_f64(&self, u_full: &[f64], out: &mut [f64]) -> Result<(), String> {
        let n_beams = self.beam_conn.len() / 2;
        if u_full.len() != self.ndof || out.len() != n_beams * 12 {
            return Err("u_full/out length mismatch".to_string());
        }
        let bstride = self.beam_mode.props_stride();
        for bi in 0..n_beams {
            let a = self.beam_conn[bi * 2] as usize;
            let b = self.beam_conn[bi * 2 + 1] as usize;
            let p1 = [
                self.nodes_xyz[a * 3],
                self.nodes_xyz[a * 3 + 1],
                self.nodes_xyz[a * 3 + 2],
            ];
            let p2 = [
                self.nodes_xyz[b * 3],
                self.nodes_xyz[b * 3 + 1],
                self.nodes_xyz[b * 3 + 2],
            ];
            let bp = &self.beam_props[bi * bstride..bi * bstride + bstride];
            let (ke, r3, _l) = beam_ke_and_r3(self.beam_mode, p1, p2, bp);
            let mut ug = [0.0f64; 12];
            ug[0..6].copy_from_slice(&u_full[6 * a..6 * a + 6]);
            ug[6..12].copy_from_slice(&u_full[6 * b..6 * b + 6]);
            let mut ul = [0.0f64; 12];
            for blk in 0..4 {
                let o = blk * 3;
                ul[o] = r3[0][0] * ug[o] + r3[0][1] * ug[o + 1] + r3[0][2] * ug[o + 2];
                ul[o + 1] = r3[1][0] * ug[o] + r3[1][1] * ug[o + 1] + r3[1][2] * ug[o + 2];
                ul[o + 2] = r3[2][0] * ug[o] + r3[2][1] * ug[o + 1] + r3[2][2] * ug[o + 2];
            }
            let ob = bi * 12;
            for i in 0..12 {
                let mut s = 0.0f64;
                for j in 0..12 {
                    s += ke[i][j] * ul[j];
                }
                out[ob + i] = s;
            }
        }
        Ok(())
    }

    /// Compute center stress/moment/shear `[sx, sy, txy, mx, my, mxy, vx, vy]` for all shells (stride 8).
    pub fn shell_center_stresses_f64(&self, u_full: &[f64], out: &mut [f64]) -> Result<(), String> {
        let n_shells = self.shell_conn.len() / 4;
        if u_full.len() != self.ndof || out.len() != n_shells * 8 {
            return Err("u_full/out length mismatch".to_string());
        }
        for si in 0..n_shells {
            let n0 = self.shell_conn[si * 4] as usize;
            let n1 = self.shell_conn[si * 4 + 1] as usize;
            let n2 = self.shell_conn[si * 4 + 2] as usize;
            let n3 = self.shell_conn[si * 4 + 3] as usize;
            let coords = [
                [self.nodes_xyz[n0 * 3], self.nodes_xyz[n0 * 3 + 1], self.nodes_xyz[n0 * 3 + 2]],
                [self.nodes_xyz[n1 * 3], self.nodes_xyz[n1 * 3 + 1], self.nodes_xyz[n1 * 3 + 2]],
                [self.nodes_xyz[n2 * 3], self.nodes_xyz[n2 * 3 + 1], self.nodes_xyz[n2 * 3 + 2]],
                [self.nodes_xyz[n3 * 3], self.nodes_xyz[n3 * 3 + 1], self.nodes_xyz[n3 * 3 + 2]],
            ];
            let mut ug = [0.0f64; 24];
            ug[0..6].copy_from_slice(&u_full[6 * n0..6 * n0 + 6]);
            ug[6..12].copy_from_slice(&u_full[6 * n1..6 * n1 + 6]);
            ug[12..18].copy_from_slice(&u_full[6 * n2..6 * n2 + 6]);
            ug[18..24].copy_from_slice(&u_full[6 * n3..6 * n3 + 6]);
            let sp = &self.shell_props[si * 4..si * 4 + 4];
            let st = quad_shell_center_stress(coords, sp[0], sp[1], sp[2], &ug);
            out[si * 8..si * 8 + 8].copy_from_slice(&st);
        }
        Ok(())
    }

    /// Compute exact support reaction sums `[rx, ry, rz]` from `R = K_full * u - F` on fixed DOFs.
    pub fn fixed_reaction_sums(&self, u_full: &[f64], f_full: &[f64]) -> Result<[f64; 3], String> {
        if u_full.len() != self.ndof || f_full.len() != self.ndof {
            return Err("u_full or f_full length mismatch".to_string());
        }
        let mut r_sum = [0.0f64; 3];
        let n_nodes = self.ndof / 6;
        for ni in 0..n_nodes {
            for k in 0..3 {
                let d = 6 * ni + k;
                if self.fixed_mask[d] != 0 {
                    r_sum[k] -= f_full[d];
                }
            }
        }
        let bstride = self.beam_mode.props_stride();
        for &bi_u in &self.fixed_beam_idxs {
            let bi = bi_u as usize;
            let a = self.beam_conn[bi * 2] as usize;
            let b = self.beam_conn[bi * 2 + 1] as usize;
            let p1 = [
                self.nodes_xyz[a * 3],
                self.nodes_xyz[a * 3 + 1],
                self.nodes_xyz[a * 3 + 2],
            ];
            let p2 = [
                self.nodes_xyz[b * 3],
                self.nodes_xyz[b * 3 + 1],
                self.nodes_xyz[b * 3 + 2],
            ];
            let bp = &self.beam_props[bi * bstride..bi * bstride + bstride];
            let (ke_loc, r3, _l) = beam_ke_and_r3(self.beam_mode, p1, p2, bp);
            let ke = rot_block_sym::<12>(&ke_loc, &r3);
            let dofs = [
                6 * a, 6 * a + 1, 6 * a + 2, 6 * a + 3, 6 * a + 4, 6 * a + 5,
                6 * b, 6 * b + 1, 6 * b + 2, 6 * b + 3, 6 * b + 4, 6 * b + 5,
            ];
            for i in 0..12 {
                let di = dofs[i];
                let comp = i % 6;
                if comp < 3 && self.fixed_mask[di] != 0 {
                    let mut s = 0.0f64;
                    for j in 0..12 {
                        s += ke[i][j] * u_full[dofs[j]];
                    }
                    r_sum[comp] += s;
                }
            }
        }
        for &si_u in &self.fixed_shell_idxs {
            let si = si_u as usize;
            let n0 = self.shell_conn[si * 4] as usize;
            let n1 = self.shell_conn[si * 4 + 1] as usize;
            let n2 = self.shell_conn[si * 4 + 2] as usize;
            let n3 = self.shell_conn[si * 4 + 3] as usize;
            let coords = [
                [self.nodes_xyz[n0 * 3], self.nodes_xyz[n0 * 3 + 1], self.nodes_xyz[n0 * 3 + 2]],
                [self.nodes_xyz[n1 * 3], self.nodes_xyz[n1 * 3 + 1], self.nodes_xyz[n1 * 3 + 2]],
                [self.nodes_xyz[n2 * 3], self.nodes_xyz[n2 * 3 + 1], self.nodes_xyz[n2 * 3 + 2]],
                [self.nodes_xyz[n3 * 3], self.nodes_xyz[n3 * 3 + 1], self.nodes_xyz[n3 * 3 + 2]],
            ];
            let sp = &self.shell_props[si * 4..si * 4 + 4];
            let ke = quad_shell_ke_glob_3d(coords, sp[0], sp[1], sp[2], self.use_allman_qm6);
            let dofs = [
                6 * n0, 6 * n0 + 1, 6 * n0 + 2, 6 * n0 + 3, 6 * n0 + 4, 6 * n0 + 5,
                6 * n1, 6 * n1 + 1, 6 * n1 + 2, 6 * n1 + 3, 6 * n1 + 4, 6 * n1 + 5,
                6 * n2, 6 * n2 + 1, 6 * n2 + 2, 6 * n2 + 3, 6 * n2 + 4, 6 * n2 + 5,
                6 * n3, 6 * n3 + 1, 6 * n3 + 2, 6 * n3 + 3, 6 * n3 + 4, 6 * n3 + 5,
            ];
            for i in 0..24 {
                let di = dofs[i];
                let comp = i % 6;
                if comp < 3 && self.fixed_mask[di] != 0 {
                    let mut s = 0.0f64;
                    for j in 0..24 {
                        s += ke[i][j] * u_full[dofs[j]];
                    }
                    r_sum[comp] += s;
                }
            }
        }
        Ok(r_sum)
    }

    /// Compute full nodal reaction vector `R_full[d] = (K_full * u - F)[d]` on fixed DOFs (0 elsewhere).
    pub fn fixed_reaction_vec(
        &self,
        u_full: &[f64],
        f_full: &[f64],
        r_out: &mut [f64],
    ) -> Result<(), String> {
        if u_full.len() != self.ndof || f_full.len() != self.ndof || r_out.len() != self.ndof {
            return Err("length mismatch".to_string());
        }
        r_out.fill(0.0);
        for d in 0..self.ndof {
            if self.fixed_mask[d] != 0 {
                r_out[d] = -f_full[d];
            }
        }
        let bstride = self.beam_mode.props_stride();
        for &bi_u in &self.fixed_beam_idxs {
            let bi = bi_u as usize;
            let a = self.beam_conn[bi * 2] as usize;
            let b = self.beam_conn[bi * 2 + 1] as usize;
            let p1 = [
                self.nodes_xyz[a * 3],
                self.nodes_xyz[a * 3 + 1],
                self.nodes_xyz[a * 3 + 2],
            ];
            let p2 = [
                self.nodes_xyz[b * 3],
                self.nodes_xyz[b * 3 + 1],
                self.nodes_xyz[b * 3 + 2],
            ];
            let bp = &self.beam_props[bi * bstride..bi * bstride + bstride];
            let (ke_loc, r3, _l) = beam_ke_and_r3(self.beam_mode, p1, p2, bp);
            let ke = rot_block_sym::<12>(&ke_loc, &r3);
            let dofs = [
                6 * a, 6 * a + 1, 6 * a + 2, 6 * a + 3, 6 * a + 4, 6 * a + 5,
                6 * b, 6 * b + 1, 6 * b + 2, 6 * b + 3, 6 * b + 4, 6 * b + 5,
            ];
            for i in 0..12 {
                let di = dofs[i];
                if self.fixed_mask[di] != 0 {
                    let mut s = 0.0f64;
                    for j in 0..12 {
                        s += ke[i][j] * u_full[dofs[j]];
                    }
                    r_out[di] += s;
                }
            }
        }
        for &si_u in &self.fixed_shell_idxs {
            let si = si_u as usize;
            let n0 = self.shell_conn[si * 4] as usize;
            let n1 = self.shell_conn[si * 4 + 1] as usize;
            let n2 = self.shell_conn[si * 4 + 2] as usize;
            let n3 = self.shell_conn[si * 4 + 3] as usize;
            let coords = [
                [self.nodes_xyz[n0 * 3], self.nodes_xyz[n0 * 3 + 1], self.nodes_xyz[n0 * 3 + 2]],
                [self.nodes_xyz[n1 * 3], self.nodes_xyz[n1 * 3 + 1], self.nodes_xyz[n1 * 3 + 2]],
                [self.nodes_xyz[n2 * 3], self.nodes_xyz[n2 * 3 + 1], self.nodes_xyz[n2 * 3 + 2]],
                [self.nodes_xyz[n3 * 3], self.nodes_xyz[n3 * 3 + 1], self.nodes_xyz[n3 * 3 + 2]],
            ];
            let sp = &self.shell_props[si * 4..si * 4 + 4];
            let ke = quad_shell_ke_glob_3d(coords, sp[0], sp[1], sp[2], self.use_allman_qm6);
            let dofs = [
                6 * n0, 6 * n0 + 1, 6 * n0 + 2, 6 * n0 + 3, 6 * n0 + 4, 6 * n0 + 5,
                6 * n1, 6 * n1 + 1, 6 * n1 + 2, 6 * n1 + 3, 6 * n1 + 4, 6 * n1 + 5,
                6 * n2, 6 * n2 + 1, 6 * n2 + 2, 6 * n2 + 3, 6 * n2 + 4, 6 * n2 + 5,
                6 * n3, 6 * n3 + 1, 6 * n3 + 2, 6 * n3 + 3, 6 * n3 + 4, 6 * n3 + 5,
            ];
            for i in 0..24 {
                let di = dofs[i];
                if self.fixed_mask[di] != 0 {
                    let mut s = 0.0f64;
                    for j in 0..24 {
                        s += ke[i][j] * u_full[dofs[j]];
                    }
                    r_out[di] += s;
                }
            }
        }
        Ok(())
    }

    /// Write reduced DOF index of each original DOF (-1 if fixed or diaphragm slave).
    pub fn write_single_dof2red(&self, out: &mut [i32]) -> Result<(), String> {
        if out.len() != self.ndof {
            return Err("dof2red length mismatch".to_string());
        }
        for d in 0..self.ndof {
            out[d] = match self.dof_map[d] {
                DofMap::Single(r) => r as i32,
                _ => -1,
            };
        }
        Ok(())
    }

    /// Write reduced index list `free_red[0..nf]` mapping each reduced DOF back to original DOF.
    pub fn write_free_red(&self, out: &mut [i32]) -> Result<(), String> {
        if out.len() != self.nf {
            return Err("free_red length mismatch".to_string());
        }
        out.copy_from_slice(&self.free_red_dofs);
        Ok(())
    }

    /// Condense a single full RHS vector `f_full` -> `f_red` (for `solveFree` compatibility).
    pub fn condense_f(&self, f_full: &[f64], f_red_out: &mut [f64]) -> Result<(), String> {
        if f_full.len() != self.ndof || f_red_out.len() != self.nf {
            return Err("f_full/f_red length mismatch".to_string());
        }
        f_red_out.fill(0.0);
        for d in 0..self.ndof {
            let fv = f_full[d];
            if fv != 0.0 {
                self.dof_map[d].for_each_term(|r, coef| {
                    f_red_out[r as usize] += coef * fv;
                });
            }
        }
        for &zr in &self.zero_red_dofs {
            f_red_out[zr] = 0.0;
        }
        Ok(())
    }

    /// Ultra-low-memory in-place subspace iteration using ONLY 2 `(nf, p_sub)` matrices (`v`, `w`)
    /// and mini-batched `Llt::solve_in_place` (chunk=8 columns), requiring NO `k_red` matrix at all!
    /// Returns `(periods, freqs, modes_f32_flat, n_iters, modes_sec)`.
    pub fn solve_modes_subspace(
        &self,
        m_nodal: &[f64],
        n_modes: usize,
        max_iter: usize,
        tol: f64,
    ) -> Result<(Vec<f64>, Vec<f64>, Vec<f32>, usize, f64), String> {
        use faer::linalg::matmul::matmul;
        use faer::Accum;
        use faer::Par;

        let t0 = Timer::start();
        let n_nodes = self.ndof / 6;
        if m_nodal.len() != n_nodes {
            return Err("m_nodal length mismatch".to_string());
        }
        if n_modes == 0 || self.nf < n_modes + 2 {
            return Ok((Vec::new(), Vec::new(), Vec::new(), 0, 0.0));
        }
        let nf = self.nf;
        // Bathe's rule: p_sub = min(2 * n_modes, n_modes + 8), clamped to nf
        let p_sub = nf.min((n_modes * 2).min(n_modes + 8));

        // Pre-filter active mass nodes (only ~11% of nodes on meshed shear-wall buildings!)
        let mut active_mass: Vec<(usize, f64)> = Vec::new();
        for ni in 0..n_nodes {
            let m = m_nodal[ni];
            if m > 0.0 {
                active_mass.push((ni, m));
            }
        }
        if active_mass.is_empty() {
            return Err("m_nodal has no positive entries".to_string());
        }

        // Deterministic splitmix64 PRNG
        let mut rng_state: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next_rand = || -> f64 {
            rng_state = rng_state.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = rng_state;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z = z ^ (z >> 31);
            // Map to [-1.0, 1.0]
            ((z >> 11) as f64) * (1.0 / ((1u64 << 52) as f64)) - 1.0
        };

        // ONLY two (nf x p_sub) working matrices for the entire subspace iteration!
        let mut v = faer::Mat::<f64>::zeros(nf, p_sub);
        let mut w = faer::Mat::<f64>::zeros(nf, p_sub);
        for j in 0..p_sub {
            for i in 0..nf {
                v[(i, j)] = next_rand();
            }
        }
        for &zr in &self.zero_red_dofs {
            for j in 0..p_sub {
                v[(zr, j)] = 0.0;
            }
        }

        let matmul_mred_into =
            |src: &faer::Mat<f64>, dst: &mut faer::Mat<f64>| {
                dst.fill(0.0);
                for j in 0..p_sub {
                    for &(ni, m) in &active_mass {
                        for comp in 0..3 {
                            match self.dof_map[6 * ni + comp] {
                                DofMap::Fixed => {}
                                DofMap::Single(r) => {
                                    let ri = r as usize;
                                    dst[(ri, j)] += m * src[(ri, j)];
                                }
                                DofMap::Pair(r1, r2, c2) => {
                                    let i1 = r1 as usize;
                                    let i2 = r2 as usize;
                                    let uv = src[(i1, j)] + c2 * src[(i2, j)];
                                    let muv = m * uv;
                                    dst[(i1, j)] += muv;
                                    if c2 != 0.0 {
                                        dst[(i2, j)] += c2 * muv;
                                    }
                                }
                            }
                        }
                    }
                }
                for &zr in &self.zero_red_dofs {
                    for j in 0..p_sub {
                        dst[(zr, j)] = 0.0;
                    }
                }
            };

        const SOLVE_CHUNK: usize = 8;
        let mut prev_lams: Vec<f64> = Vec::new();
        let mut final_lams: Vec<f64> = Vec::new();
        let mut n_iters = 0usize;
        let max_it = max_iter.max(1);

        let mut k_sub = faer::Mat::<f64>::zeros(p_sub, p_sub);
        let mut m_sub = faer::Mat::<f64>::zeros(p_sub, p_sub);

        for it in 0..max_it {
            n_iters = it + 1;
            // 1) w = M_red * v
            matmul_mred_into(&v, &mut w);

            // 2) Copy w -> v and solve K_red * v = w in-place in mini-batches (8 cols)
            //    so faer's internal permutation scratch stays tiny!
            let mut c0 = 0usize;
            while c0 < p_sub {
                let c1 = (c0 + SOLVE_CHUNK).min(p_sub);
                for j in c0..c1 {
                    for i in 0..nf {
                        v[(i, j)] = w[(i, j)];
                    }
                }
                let mut vc = v.subcols_mut(c0, c1 - c0);
                self.llt.solve_in_place(vc.as_mut());
                for j in c0..c1 {
                    for &zr in &self.zero_red_dofs {
                        v[(zr, j)] = 0.0;
                    }
                }
                c0 = c1;
            }
            // Now: v = X = K^{-1} M V_old, w = M V_old

            // 3) K_sub = X^T * K * X = v^T * w (ZERO K_red multiplication!)
            matmul(k_sub.as_mut(), Accum::Replace, v.transpose(), w.as_ref(), 1.0, Par::Seq);
            for i in 0..p_sub {
                for j in (i + 1)..p_sub {
                    let sym_v = 0.5 * (k_sub[(i, j)] + k_sub[(j, i)]);
                    k_sub[(i, j)] = sym_v;
                    k_sub[(j, i)] = sym_v;
                }
            }

            // 4) w = M_red * v (overwrites w in-place)
            matmul_mred_into(&v, &mut w);

            // 5) M_sub = v^T * w
            matmul(m_sub.as_mut(), Accum::Replace, v.transpose(), w.as_ref(), 1.0, Par::Seq);
            for i in 0..p_sub {
                for j in (i + 1)..p_sub {
                    let sym_v = 0.5 * (m_sub[(i, j)] + m_sub[(j, i)]);
                    m_sub[(i, j)] = sym_v;
                    m_sub[(j, i)] = sym_v;
                }
            }

            // 6) Tiny p_sub x p_sub generalized symmetric eigenproblem: K_sub z = lambda M_sub z
            let eig_m = m_sub
                .self_adjoint_eigen(Side::Lower)
                .map_err(|e| format!("M_sub eigen failed: {e:?}"))?;
            let d_m = eig_m.S().column_vector();
            let u_m = eig_m.U();
            let mut max_dm = 0.0f64;
            for i in 0..p_sub {
                if d_m[i] > max_dm {
                    max_dm = d_m[i];
                }
            }
            if max_dm <= 1e-30 {
                return Err("M_sub is singular".to_string());
            }
            let keep: Vec<usize> = (0..p_sub)
                .filter(|&i| d_m[i] > max_dm * 1e-12)
                .collect();
            let r_dim = keep.len();
            if r_dim == 0 {
                return Err("M_sub has zero numerical rank".to_string());
            }
            let mut s_mat = faer::Mat::<f64>::zeros(p_sub, r_dim);
            for (cj, &src_col) in keep.iter().enumerate() {
                let inv_s = 1.0 / d_m[src_col].sqrt();
                for ri in 0..p_sub {
                    s_mat[(ri, cj)] = u_m[(ri, src_col)] * inv_s;
                }
            }
            let ks = &k_sub * &s_mat;
            let mut b_mat = s_mat.transpose() * &ks;
            for i in 0..r_dim {
                for j in (i + 1)..r_dim {
                    let sym_v = 0.5 * (b_mat[(i, j)] + b_mat[(j, i)]);
                    b_mat[(i, j)] = sym_v;
                    b_mat[(j, i)] = sym_v;
                }
            }
            let eig_b = b_mat
                .self_adjoint_eigen(Side::Lower)
                .map_err(|e| format!("B eigen failed: {e:?}"))?;
            let evals = eig_b.S().column_vector();
            let z_r = &s_mat * eig_b.U(); // p_sub x r_dim (ascending eigenvalues!)

            // 7) Update w = v * z (row-chunked or direct matmul into w) and swap v <-> w
            let mut w_sub = w.subcols_mut(0, r_dim);
            matmul(w_sub.as_mut(), Accum::Replace, v.as_ref(), z_r.as_ref(), 1.0, Par::Seq);
            for j in r_dim..p_sub {
                for i in 0..nf {
                    w[(i, j)] = next_rand();
                }
            }
            std::mem::swap(&mut v, &mut w);

            // 8) Check convergence on first n_modes positive eigenvalues
            let mut cur_pos: Vec<f64> = Vec::with_capacity(n_modes);
            for i in 0..r_dim {
                let lam = evals[i];
                if lam.is_finite() && lam > 1e-6 {
                    cur_pos.push(lam);
                    if cur_pos.len() >= n_modes {
                        break;
                    }
                }
            }
            let converged = if it >= 2 && cur_pos.len() == n_modes && prev_lams.len() == n_modes {
                let mut max_rel = 0.0f64;
                for i in 0..n_modes {
                    let rel = (cur_pos[i] - prev_lams[i]).abs() / cur_pos[i].abs().max(1e-12);
                    if rel > max_rel {
                        max_rel = rel;
                    }
                }
                max_rel < tol
            } else {
                false
            };
            prev_lams = cur_pos.clone();
            final_lams = (0..r_dim).map(|i| evals[i]).collect();
            if converged {
                break;
            }
        }

        // Drop workspace w BEFORE allocating output mode buffer!
        drop(w);

        let mut periods = Vec::with_capacity(n_modes);
        let mut freqs = Vec::with_capacity(n_modes);
        let mut modes_f32 = Vec::with_capacity(n_modes * self.ndof);
        let mut phi_tmp = vec![0.0f64; self.ndof];
        let two_pi = 2.0 * std::f64::consts::PI;

        for (col_idx, &lam) in final_lams.iter().enumerate() {
            if !lam.is_finite() || lam <= 1e-6 {
                continue;
            }
            let omega = lam.sqrt();
            let freq = omega / two_pi;
            let period = 1.0 / freq;

            let mut max_abs = 0.0f64;
            for d in 0..self.ndof {
                let mut val = 0.0f64;
                self.dof_map[d].for_each_term(|r, c| {
                    val += c * v[(r as usize, col_idx)];
                });
                phi_tmp[d] = val;
                let av = val.abs();
                if av > max_abs {
                    max_abs = av;
                }
            }
            let inv = if max_abs > 0.0 { 1.0 / max_abs } else { 1.0 };
            for &val in &phi_tmp {
                modes_f32.push((val * inv) as f32);
            }
            periods.push(period);
            freqs.push(freq);
            if periods.len() >= n_modes {
                break;
            }
        }

        Ok((periods, freqs, modes_f32, n_iters, t0.elapsed_sec()))
    }

    /// Build reduced rigid-body excitation vectors (M * r_x, M * r_y, M * r_rz) and total active masses
    /// (around global mass centroid `(cx, cy)`). Only active mass nodes (m > 0) contribute.
    fn build_mass_excitation(&self, m_nodal: &[f64]) -> (Vec<f64>, Vec<f64>, Vec<f64>, [f64; 3], Vec<(usize, f64)>) {
        let n_nodes = self.ndof / 6;
        let nf = self.nf;
        let mut active_mass: Vec<(usize, f64)> = Vec::new();
        let mut sum_m = 0.0f64;
        let mut cx = 0.0f64;
        let mut cy = 0.0f64;
        for ni in 0..n_nodes {
            let m = m_nodal[ni];
            if m > 0.0 {
                active_mass.push((ni, m));
                sum_m += m;
                cx += m * self.nodes_xyz[ni * 3];
                cy += m * self.nodes_xyz[ni * 3 + 1];
            }
        }
        if sum_m > 0.0 {
            cx /= sum_m;
            cy /= sum_m;
        }
        let mut m_rx = vec![0.0f64; nf];
        let mut m_ry = vec![0.0f64; nf];
        let mut m_rz = vec![0.0f64; nf];
        let mut m_tot = [0.0f64; 3];

        for &(ni, m) in &active_mass {
            let dx = self.nodes_xyz[ni * 3] - cx;
            let dy = self.nodes_xyz[ni * 3 + 1] - cy;
            let dmx = self.dof_map[6 * ni];
            let dmy = self.dof_map[6 * ni + 1];
            if !matches!(dmx, DofMap::Fixed) {
                dmx.for_each_term(|r, c| m_rx[r as usize] += c * m);
                m_tot[0] += m;
            }
            if !matches!(dmy, DofMap::Fixed) {
                dmy.for_each_term(|r, c| m_ry[r as usize] += c * m);
                m_tot[1] += m;
            }
            if !matches!(dmx, DofMap::Fixed) || !matches!(dmy, DofMap::Fixed) {
                let fx = -m * dy;
                let fy = m * dx;
                if !matches!(dmx, DofMap::Fixed) {
                    dmx.for_each_term(|r, c| m_rz[r as usize] += c * fx);
                    m_tot[2] += m * dy * dy;
                }
                if !matches!(dmy, DofMap::Fixed) {
                    dmy.for_each_term(|r, c| m_rz[r as usize] += c * fy);
                    m_tot[2] += m * dx * dx;
                }
            }
        }
        for &zr in &self.zero_red_dofs {
            m_rx[zr] = 0.0;
            m_ry[zr] = 0.0;
            m_rz[zr] = 0.0;
        }
        (m_rx, m_ry, m_rz, m_tot, active_mass)
    }

    /// Compute effective mass participation ratios (%) for a pre-expanded `modes_f32` buffer (n_modes * ndof).
    pub fn effective_mass_ratios_f32(
        &self,
        m_nodal: &[f64],
        modes_f32: &[f32],
        n_modes: usize,
    ) -> Result<(Vec<f64>, Vec<f64>, Vec<f64>), String> {
        let n_nodes = self.ndof / 6;
        if m_nodal.len() != n_nodes || modes_f32.len() != n_modes * self.ndof {
            return Err("m_nodal or modes_f32 length mismatch".to_string());
        }
        let (_m_rx, _m_ry, _m_rz, m_tot, active_mass) = self.build_mass_excitation(m_nodal);
        let mut sum_m = 0.0f64;
        let mut cx = 0.0f64;
        let mut cy = 0.0f64;
        for &(ni, m) in &active_mass {
            sum_m += m;
            cx += m * self.nodes_xyz[ni * 3];
            cy += m * self.nodes_xyz[ni * 3 + 1];
        }
        if sum_m > 0.0 {
            cx /= sum_m;
            cy /= sum_m;
        }
        let mut em_x = Vec::with_capacity(n_modes);
        let mut em_y = Vec::with_capacity(n_modes);
        let mut em_rz = Vec::with_capacity(n_modes);
        for k in 0..n_modes {
            let off = k * self.ndof;
            let mut gm = 0.0f64;
            let mut lx = 0.0f64;
            let mut ly = 0.0f64;
            let mut lz = 0.0f64;
            for &(ni, m) in &active_mass {
                let ux = modes_f32[off + 6 * ni] as f64;
                let uy = modes_f32[off + 6 * ni + 1] as f64;
                let uz = modes_f32[off + 6 * ni + 2] as f64;
                let dx = self.nodes_xyz[ni * 3] - cx;
                let dy = self.nodes_xyz[ni * 3 + 1] - cy;
                gm += m * (ux * ux + uy * uy + uz * uz);
                lx += m * ux;
                ly += m * uy;
                lz += m * (-dy * ux + dx * uy);
            }
            if gm > 1e-30 {
                em_x.push(if m_tot[0] > 1e-18 { (lx * lx / (gm * m_tot[0])) * 100.0 } else { 0.0 });
                em_y.push(if m_tot[1] > 1e-18 { (ly * ly / (gm * m_tot[1])) * 100.0 } else { 0.0 });
                em_rz.push(if m_tot[2] > 1e-18 { (lz * lz / (gm * m_tot[2])) * 100.0 } else { 0.0 });
            } else {
                em_x.push(0.0);
                em_y.push(0.0);
                em_rz.push(0.0);
            }
        }
        Ok((em_x, em_y, em_rz))
    }

    /// YJK/ETABS-style Block Load-Dependent Ritz Vectors (LDR / Ritz).
    /// - Starting load block: `[M * r_x, M * r_y, M * r_rz]` (3D global X, Y, torsion around mass centroid)
    /// - Single Block Krylov sweep with exact `K_red * Q = KQ` tracked by linearity (ZERO `K_red` matmul!)
    /// - Uses ONLY 2 `(nf, p)` matrices (`q`, `kq`) and solves only 3 columns at a time (tiny scratch!)
    /// Returns `(periods, freqs, modes_f32_flat, em_x, em_y, em_rz, n_steps, modes_sec)`.
    pub fn solve_modes_ritz(
        &self,
        m_nodal: &[f64],
        n_modes: usize,
    ) -> Result<(Vec<f64>, Vec<f64>, Vec<f32>, Vec<f64>, Vec<f64>, Vec<f64>, usize, f64), String> {
        self.solve_modes_ritz_ex(m_nodal, n_modes, true)
    }

    /// Block Load-Dependent Ritz Vectors with configurable vertical translational mass (`comp = 2`).
    pub fn solve_modes_ritz_ex(
        &self,
        m_nodal: &[f64],
        n_modes: usize,
        include_vertical: bool,
    ) -> Result<(Vec<f64>, Vec<f64>, Vec<f32>, Vec<f64>, Vec<f64>, Vec<f64>, usize, f64), String> {
        use faer::linalg::matmul::matmul;
        use faer::Accum;
        use faer::Par;

        let t0 = Timer::start();
        let n_nodes = self.ndof / 6;
        if m_nodal.len() != n_nodes {
            return Err("m_nodal length mismatch".to_string());
        }
        if n_modes == 0 || self.nf == 0 {
            return Ok((Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), 0, 0.0));
        }

        let nf = self.nf;
        let p_max = nf.min(n_modes);
        let (m_rx, m_ry, m_rz, m_tot, active_mass) = self.build_mass_excitation(m_nodal);
        if active_mass.is_empty() {
            return Err("m_nodal has no positive entries".to_string());
        }

        let n_comp = if include_vertical { 3usize } else { 2usize };
        let matmul_mred_vec = |src: &[f64], dst: &mut [f64]| {
            dst.fill(0.0);
            for &(ni, m) in &active_mass {
                for comp in 0..n_comp {
                    match self.dof_map[6 * ni + comp] {
                        DofMap::Fixed => {}
                        DofMap::Single(r) => {
                            let ri = r as usize;
                            dst[ri] += m * src[ri];
                        }
                        DofMap::Pair(r1, r2, c2) => {
                            let i1 = r1 as usize;
                            let i2 = r2 as usize;
                            let uv = src[i1] + c2 * src[i2];
                            let muv = m * uv;
                            dst[i1] += muv;
                            if c2 != 0.0 {
                                dst[i2] += c2 * muv;
                            }
                        }
                    }
                }
            }
            for &zr in &self.zero_red_dofs {
                dst[zr] = 0.0;
            }
        };

        // ONLY two (nf x p_max) matrices: q (M-orthonormal Ritz basis) & kq (= K_red * q exactly!)
        let mut q = faer::Mat::<f64>::zeros(nf, p_max);
        let mut kq = faer::Mat::<f64>::zeros(nf, p_max);

        // Build initial 3-column excitation block [m_rx, m_ry, m_rz]
        let mut f_blk = faer::Mat::<f64>::zeros(nf, 3);
        let mut x_blk = faer::Mat::<f64>::zeros(nf, 3);
        for i in 0..nf {
            f_blk[(i, 0)] = m_rx[i];
            f_blk[(i, 1)] = m_ry[i];
            f_blk[(i, 2)] = m_rz[i];
        }
        let mut x_tmp = vec![0.0f64; nf];
        let mut f_tmp = vec![0.0f64; nf];
        let mut mx_tmp = vec![0.0f64; nf];

        let mut q_cnt = 0usize;
        let mut prev_start = 0usize;
        let mut prev_end = 0usize;
        let mut n_steps = 0usize;
        let mut ref_norms = [0.0f64; 3];

        while q_cnt < p_max {
            n_steps += 1;
            let b_len = if n_steps == 1 {
                3usize
            } else {
                prev_end - prev_start
            };
            if b_len == 0 {
                break;
            }

            if n_steps > 1 {
                for c in 0..b_len {
                    let src_col = prev_start + c;
                    for i in 0..nf {
                        x_tmp[i] = q[(i, src_col)];
                    }
                    matmul_mred_vec(&x_tmp, &mut f_tmp);
                    for i in 0..nf {
                        f_blk[(i, c)] = f_tmp[i];
                    }
                }
            }

            // Solve K_red * x_blk = f_blk on at most 3 columns (ultra-tiny faer scratch!)
            for c in 0..b_len {
                for i in 0..nf {
                    x_blk[(i, c)] = f_blk[(i, c)];
                }
            }
            {
                let mut xc = x_blk.subcols_mut(0, b_len);
                self.llt.solve_in_place(xc.as_mut());
            }
            for c in 0..b_len {
                for &zr in &self.zero_red_dofs {
                    x_blk[(zr, c)] = 0.0;
                }
            }

            let step_start = q_cnt;
            for c in 0..b_len {
                if q_cnt >= p_max {
                    break;
                }
                for i in 0..nf {
                    x_tmp[i] = x_blk[(i, c)];
                    f_tmp[i] = f_blk[(i, c)];
                }
                // Check raw M-norm before orthogonalization
                matmul_mred_vec(&x_tmp, &mut mx_tmp);
                let mut raw_nrm2 = 0.0f64;
                for i in 0..nf {
                    raw_nrm2 += x_tmp[i] * mx_tmp[i];
                }
                if n_steps == 1 && raw_nrm2 > 0.0 {
                    ref_norms[c] = raw_nrm2;
                }
                if raw_nrm2 <= 1e-30 {
                    continue;
                }

                // Double-pass Modified M-Gram-Schmidt (simultaneously updates f_tmp = K_red * x_tmp!)
                for _pass in 0..2 {
                    for j in 0..q_cnt {
                        let mut dot = 0.0f64;
                        for i in 0..nf {
                            dot += q[(i, j)] * mx_tmp[i];
                        }
                        if dot != 0.0 {
                            for i in 0..nf {
                                x_tmp[i] -= dot * q[(i, j)];
                                f_tmp[i] -= dot * kq[(i, j)];
                            }
                        }
                    }
                    matmul_mred_vec(&x_tmp, &mut mx_tmp);
                }

                let mut nrm2 = 0.0f64;
                for i in 0..nf {
                    nrm2 += x_tmp[i] * mx_tmp[i];
                }
                let tol_nrm2 = raw_nrm2 * 1e-18;
                if nrm2 <= tol_nrm2 || !nrm2.is_finite() {
                    continue;
                }
                let inv = 1.0 / nrm2.sqrt();
                for i in 0..nf {
                    q[(i, q_cnt)] = x_tmp[i] * inv;
                    kq[(i, q_cnt)] = f_tmp[i] * inv;
                }
                q_cnt += 1;
            }
            if q_cnt == step_start {
                break;
            }
            prev_start = step_start;
            prev_end = q_cnt;
        }
        drop(f_blk);
        drop(x_blk);
        drop(x_tmp);
        drop(f_tmp);
        drop(mx_tmp);
        let _ = ref_norms;

        if q_cnt == 0 {
            return Err("Ritz generated zero basis vectors".to_string());
        }

        // Single tiny q_cnt x q_cnt symmetric eigenproblem: K_sub = Q^T * KQ (M_sub = I!)
        let q_sub = q.subcols(0, q_cnt);
        let kq_sub = kq.subcols(0, q_cnt);
        let mut k_sub = faer::Mat::<f64>::zeros(q_cnt, q_cnt);
        matmul(k_sub.as_mut(), Accum::Replace, q_sub.transpose(), kq_sub, 1.0, Par::Seq);
        for i in 0..q_cnt {
            for j in (i + 1)..q_cnt {
                let sym_v = 0.5 * (k_sub[(i, j)] + k_sub[(j, i)]);
                k_sub[(i, j)] = sym_v;
                k_sub[(j, i)] = sym_v;
            }
        }
        let eig = k_sub
            .self_adjoint_eigen(Side::Lower)
            .map_err(|e| format!("Ritz K_sub eigen failed: {e:?}"))?;
        let evals = eig.S().column_vector();
        let z_mat = eig.U();

        // Reuse kq buffer to hold final M-orthonormal Ritz modes: V = Q * Z (NO 3rd matrix!)
        {
            let mut v_out = kq.subcols_mut(0, q_cnt);
            matmul(v_out.as_mut(), Accum::Replace, q_sub, z_mat, 1.0, Par::Seq);
        }
        drop(q);

        let mut periods = Vec::with_capacity(q_cnt);
        let mut freqs = Vec::with_capacity(q_cnt);
        let mut em_x = Vec::with_capacity(q_cnt);
        let mut em_y = Vec::with_capacity(q_cnt);
        let mut em_rz = Vec::with_capacity(q_cnt);
        let mut modes_f32 = Vec::with_capacity(q_cnt * self.ndof);
        let mut phi_tmp = vec![0.0f64; self.ndof];
        let two_pi = 2.0 * std::f64::consts::PI;

        for j in 0..q_cnt {
            let lam = evals[j];
            if !lam.is_finite() || lam <= 1e-6 {
                continue;
            }
            let omega = lam.sqrt();
            let freq = omega / two_pi;
            let period = 1.0 / freq;

            let mut lx = 0.0f64;
            let mut ly = 0.0f64;
            let mut lz = 0.0f64;
            for i in 0..nf {
                let vi = kq[(i, j)];
                lx += vi * m_rx[i];
                ly += vi * m_ry[i];
                lz += vi * m_rz[i];
            }
            em_x.push(if m_tot[0] > 1e-18 { (lx * lx / m_tot[0]) * 100.0 } else { 0.0 });
            em_y.push(if m_tot[1] > 1e-18 { (ly * ly / m_tot[1]) * 100.0 } else { 0.0 });
            em_rz.push(if m_tot[2] > 1e-18 { (lz * lz / m_tot[2]) * 100.0 } else { 0.0 });

            let mut max_abs = 0.0f64;
            for d in 0..self.ndof {
                let mut val = 0.0f64;
                self.dof_map[d].for_each_term(|r, c| {
                    val += c * kq[(r as usize, j)];
                });
                phi_tmp[d] = val;
                let av = val.abs();
                if av > max_abs {
                    max_abs = av;
                }
            }
            let inv = if max_abs > 0.0 { 1.0 / max_abs } else { 1.0 };
            for &val in &phi_tmp {
                modes_f32.push((val * inv) as f32);
            }
            periods.push(period);
            freqs.push(freq);
        }

        Ok((periods, freqs, modes_f32, em_x, em_y, em_rz, n_steps, t0.elapsed_sec()))
    }
}
