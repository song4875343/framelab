#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab 阶段 4：原生 64 位 Rust faer 后端求解执行器（独立子进程）。

流程：
  model.db (只读) -> backend/mesher.py 统一细分 -> SciPy 稀疏组刚 & 刚性隔板凝聚 T^T K T
  -> ctypes 调用原生 64 位 libframelab_faer_native (.so/.dll) 超节点 Cholesky 分解与多右端批量回代
  -> 提取全基本工况原始位移、支座反力、宏观杆件 12 分量端内力与前 N 阶模态
  -> 原子落盘 result.db.tmp -> result.db
"""
import argparse
import ctypes
import json
import math
import os
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import scipy.sparse as sp

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from backend.db_schema import ModelDB, ResultDBWriter, pack_f32, pack_i32, pack_u32
from backend.mesher import (
    beam_local_ke_3d,
    beam_transform_3d,
    build_backend_mesh,
    quad_shell_ke_3d,
)


def _write_status(status_file: str, stage: str, progress: int, message: str, error: Optional[str] = None) -> None:
    if not status_file:
        return
    tmp = status_file + ".tmp"
    payload = {"stage": stage, "progress": progress, "message": message, "ts": time.time()}
    if error:
        payload["error"] = error
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        os.replace(tmp, status_file)
    except OSError:
        pass


class NativeFaerLib:
    """封装原生 64 位 Rust faer 动态库 ctypes 调用。"""

    def __init__(self, repo_root: str):
        bin_dir = os.path.join(repo_root, "backend", "bin")
        cands = []
        if sys.platform == "win32":
            cands.append(os.path.join(bin_dir, "framelab_faer_native.dll"))
        elif sys.platform == "darwin":
            cands.append(os.path.join(bin_dir, "libframelab_faer_native.dylib"))
        else:
            cands.append(os.path.join(bin_dir, "libframelab_faer_native.so"))
        self.lib_path = next((p for p in cands if os.path.isfile(p)), None)
        if not self.lib_path:
            raise FileNotFoundError(f"未找到原生 64 位 faer 动态库，请先执行 native_solver 编译脚本: {cands}")
        self.lib = ctypes.CDLL(self.lib_path)
        self.lib.faer_native_ptr_bits.restype = ctypes.c_int32
        self.lib.faer_native_last_error.restype = ctypes.c_int32
        self.lib.faer_native_factor_create.argtypes = [
            ctypes.c_size_t,
            ctypes.c_size_t,
            ctypes.POINTER(ctypes.c_uint32),
            ctypes.POINTER(ctypes.c_uint32),
            ctypes.POINTER(ctypes.c_double),
        ]
        self.lib.faer_native_factor_create.restype = ctypes.c_uint32
        self.lib.faer_native_factor_solve.argtypes = [
            ctypes.c_uint32,
            ctypes.POINTER(ctypes.c_double),
            ctypes.c_size_t,
            ctypes.c_size_t,
        ]
        self.lib.faer_native_factor_solve.restype = ctypes.c_int32
        self.lib.faer_native_factor_free.argtypes = [ctypes.c_uint32]
        self.lib.faer_native_factor_free.restype = None

    def ptr_bits(self) -> int:
        return int(self.lib.faer_native_ptr_bits())

    def factorize_lower_coo(self, n: int, rows: np.ndarray, cols: np.ndarray, vals: np.ndarray) -> int:
        r_u32 = np.ascontiguousarray(rows, dtype=np.uint32)
        c_u32 = np.ascontiguousarray(cols, dtype=np.uint32)
        v_f64 = np.ascontiguousarray(vals, dtype=np.float64)
        handle = int(self.lib.faer_native_factor_create(
            n,
            len(r_u32),
            r_u32.ctypes.data_as(ctypes.POINTER(ctypes.c_uint32)),
            c_u32.ctypes.data_as(ctypes.POINTER(ctypes.c_uint32)),
            v_f64.ctypes.data_as(ctypes.POINTER(ctypes.c_double)),
        ))
        if handle == 0:
            code = int(self.lib.faer_native_last_error())
            raise RuntimeError(f"faer_native_factor_create failed (code={code})")
        return handle

    def solve_batch(self, handle: int, rhs_mat_f: np.ndarray) -> np.ndarray:
        """rhs_mat_f: shape (n, nrhs), column-major float64."""
        buf = np.asfortranarray(rhs_mat_f, dtype=np.float64).copy(order="F")
        n, nrhs = buf.shape
        rc = int(self.lib.faer_native_factor_solve(
            handle,
            buf.ctypes.data_as(ctypes.POINTER(ctypes.c_double)),
            n,
            nrhs,
        ))
        if rc != 0:
            raise RuntimeError(f"faer_native_factor_solve failed (rc={rc})")
        return buf

    def free(self, handle: int) -> None:
        if handle:
            self.lib.faer_native_factor_free(handle)


def _assemble_loads(mesh: Dict[str, Any], snapshot: Dict[str, Any], auto_sw: bool = True) -> Dict[str, np.ndarray]:
    """为所有基本工况生成全自由度荷载向量（完整保留每个基本工况，不做包络截断）。"""
    ndof = mesh["ndof"]
    nodes_xyz = mesh["nodes_xyz"]
    macro_to_idx = mesh["macro_id_to_idx"]
    lc_store = snapshot.get("loadCaseStore") or {}
    cases_dict = lc_store.get("cases") if isinstance(lc_store, dict) else {}
    if not isinstance(cases_dict, dict) or not cases_dict:
        cases_dict = {"D": {"name": "恒载", "nodeLoads": snapshot.get("nodeLoads") or {}, "memLoads": snapshot.get("memLoads") or {}}}

    F_cases: Dict[str, np.ndarray] = {}
    for cid, cobj in cases_dict.items():
        F = np.zeros(ndof, dtype=np.float64)
        cobj = cobj or {}
        nloads = cobj.get("nodeLoads") or {}
        for nid_s, nl in nloads.items():
            try:
                ni = macro_to_idx.get(int(nid_s))
            except ValueError:
                ni = None
            if ni is None or not isinstance(nl, dict):
                continue
            b = 6 * ni
            F[b + 0] += float(nl.get("fx") or 0.0)
            F[b + 1] += float(nl.get("fy") or 0.0)
            F[b + 2] += float(nl.get("fz") or 0.0)
            F[b + 3] += float(nl.get("mx") or 0.0)
            F[b + 4] += float(nl.get("my") or 0.0)
            F[b + 5] += float(nl.get("mz") or 0.0)

        mloads = cobj.get("memLoads") or {}
        for bm in mesh["beams"]:
            mid_s = str(bm["member_id"])
            ml = mloads.get(mid_s)
            if not ml:
                continue
            pa, pb = nodes_xyz[bm["a"]], nodes_xyz[bm["b"]]
            L = float(np.linalg.norm(pb - pa))
            if L < 1e-12:
                continue
            # 兼容单条对象或数组形式均布荷载
            items = ml if isinstance(ml, list) else [ml]
            for ld in items:
                if not isinstance(ld, dict):
                    continue
                qz = float(ld.get("qz") or ld.get("qy") or ld.get("q") or 0.0)
                if abs(qz) > 1e-12:
                    F[6 * bm["a"] + 2] += 0.5 * qz * L
                    F[6 * bm["b"] + 2] += 0.5 * qz * L
        F_cases[str(cid)] = F

    # 自动自重计入恒载工况 D
    if auto_sw and "D" in F_cases:
        Fd = F_cases["D"]
        for bm in mesh["beams"]:
            pa, pb = nodes_xyz[bm["a"]], nodes_xyz[bm["b"]]
            L = float(np.linalg.norm(pb - pa))
            w_tot = bm["gamma"] * bm["A"] * L
            Fd[6 * bm["a"] + 2] -= 0.5 * w_tot
            Fd[6 * bm["b"] + 2] -= 0.5 * w_tot
        for sh in mesh["shells"]:
            n0, n1, n2, n3 = sh["nodes"]
            coords = nodes_xyz[[n0, n1, n2, n3]]
            area = 0.5 * float(np.linalg.norm(np.cross(coords[2] - coords[0], coords[3] - coords[1])))
            w_node = sh["gamma"] * sh["t"] * area * 0.25
            for ni in (n0, n1, n2, n3):
                Fd[6 * ni + 2] -= w_node

    return F_cases


def _build_diaphragm_matrix(mesh: Dict[str, Any], fixed_mask: np.ndarray) -> Tuple[sp.csc_matrix, np.ndarray]:
    """构造刚性隔板凝聚变换矩阵 T (ndof x nf)，使得 u_full = T @ u_free。"""
    ndof = mesh["ndof"]
    nodes_xyz = mesh["nodes_xyz"]
    slave_map: Dict[int, List[Tuple[int, float]]] = {}
    slave_dofs = set()

    for d in mesh["diaphragms"]:
        m = d["master"]
        mx, my = nodes_xyz[m, 0], nodes_xyz[m, 1]
        for s in d["slaves"]:
            if fixed_mask[6 * s + 0] or fixed_mask[6 * s + 1] or fixed_mask[6 * s + 5]:
                continue
            dx = nodes_xyz[s, 0] - mx
            dy = nodes_xyz[s, 1] - my
            # ux_s = ux_m - dy * rz_m; uy_s = uy_m + dx * rz_m; rz_s = rz_m
            slave_map[6 * s + 0] = [(6 * m + 0, 1.0), (6 * m + 5, -dy)]
            slave_map[6 * s + 1] = [(6 * m + 1, 1.0), (6 * m + 5, dx)]
            slave_map[6 * s + 5] = [(6 * m + 5, 1.0)]
            slave_dofs.update((6 * s + 0, 6 * s + 1, 6 * s + 5))

    free_dofs = np.array([d for d in range(ndof) if (not fixed_mask[d]) and (d not in slave_dofs)], dtype=np.int32)
    dof2red = np.full(ndof, -1, dtype=np.int32)
    dof2red[free_dofs] = np.arange(len(free_dofs), dtype=np.int32)

    rows, cols, vals = [], [], []
    for d in range(ndof):
        if fixed_mask[d]:
            continue
        if d in slave_map:
            for m_dof, coef in slave_map[d]:
                c_idx = int(dof2red[m_dof])
                if c_idx >= 0 and coef != 0.0:
                    rows.append(d)
                    cols.append(c_idx)
                    vals.append(coef)
        else:
            c_idx = int(dof2red[d])
            if c_idx >= 0:
                rows.append(d)
                cols.append(c_idx)
                vals.append(1.0)

    T = sp.coo_matrix((vals, (rows, cols)), shape=(ndof, len(free_dofs)), dtype=np.float64).tocsc()
    return T, free_dofs


def run_faer_native(model_db_path: str, result_db_path: str, status_file: str, opts: Dict[str, Any]) -> None:
    t0 = time.perf_counter()
    _write_status(status_file, "loading_model", 5, "读取 model.db 宏观模型…")
    mdb = ModelDB(model_db_path)
    loaded = mdb.load_project()
    if not loaded:
        raise RuntimeError(f"无法读取 model.db: {model_db_path}")
    model_ver = loaded["model_version"]
    snapshot = loaded["snapshot"]

    _write_status(status_file, "meshing", 15, "后端执行统一网格剖分…")
    mesh = build_backend_mesh(snapshot)
    ndof = mesh["ndof"]
    n_nodes = len(mesh["nodes_xyz"])
    nodes_xyz = mesh["nodes_xyz"]

    _write_status(status_file, "assembling", 30, f"装配稀疏总刚 ({ndof:,} DOF)…")
    # 批量收集稀疏三元组 (COO)
    r_chunks: List[np.ndarray] = []
    c_chunks: List[np.ndarray] = []
    v_chunks: List[np.ndarray] = []

    beam_cache = []
    for bm in mesh["beams"]:
        pa, pb = nodes_xyz[bm["a"]], nodes_xyz[bm["b"]]
        R, L = beam_transform_3d(pa, pb)
        ke_loc = beam_local_ke_3d(bm["E"], bm["G"], bm["A"], bm["Iy"], bm["Iz"], bm["J"], L)
        ke_glob = R.T @ ke_loc @ R
        dofs = np.array([6 * bm["a"] + k for k in range(6)] + [6 * bm["b"] + k for k in range(6)], dtype=np.int32)
        rr, cc = np.meshgrid(dofs, dofs, indexing="ij")
        r_chunks.append(rr.ravel())
        c_chunks.append(cc.ravel())
        v_chunks.append(ke_glob.ravel())
        beam_cache.append((bm, R, ke_loc, dofs))

    for sh in mesh["shells"]:
        n0, n1, n2, n3 = sh["nodes"]
        coords = nodes_xyz[[n0, n1, n2, n3]]
        ke_glob, _ = quad_shell_ke_3d(coords, sh["E"], sh["nu"], sh["t"])
        dofs = np.array([6 * ni + k for ni in (n0, n1, n2, n3) for k in range(6)], dtype=np.int32)
        rr, cc = np.meshgrid(dofs, dofs, indexing="ij")
        r_chunks.append(rr.ravel())
        c_chunks.append(cc.ravel())
        v_chunks.append(ke_glob.ravel())

    if r_chunks:
        all_r = np.concatenate(r_chunks)
        all_c = np.concatenate(c_chunks)
        all_v = np.concatenate(v_chunks)
        K_full = sp.coo_matrix((all_v, (all_r, all_c)), shape=(ndof, ndof), dtype=np.float64).tocsc()
    else:
        K_full = sp.csc_matrix((ndof, ndof), dtype=np.float64)

    fixed_mask = np.zeros(ndof, dtype=bool)
    for ni, bcs in mesh["fixed_dofs_map"].items():
        for k in range(6):
            if bcs[k]:
                fixed_mask[6 * ni + k] = True
    # 屏蔽零刚度自由度
    diag_full = K_full.diagonal()
    max_diag = float(np.max(np.abs(diag_full))) if ndof > 0 else 0.0
    if max_diag > 0:
        fixed_mask |= (np.abs(diag_full) <= max_diag * 1e-12)

    T, free_dofs = _build_diaphragm_matrix(mesh, fixed_mask)
    nf = len(free_dofs)
    K_red = (T.T @ K_full @ T).tocsc()
    K_lower = sp.tril(K_red, format="coo")
    nnz = int(K_lower.nnz)

    _write_status(status_file, "factorizing", 50, f"原生 64 位 Rust faer 超节点分解 (nf={nf:,}, nnz={nnz:,})…")
    faer_lib = NativeFaerLib(REPO_ROOT)
    t_f0 = time.perf_counter()
    handle = faer_lib.factorize_lower_coo(nf, K_lower.row, K_lower.col, K_lower.data)
    t_fac = time.perf_counter() - t_f0

    try:
        _write_status(status_file, "solving_static", 70, f"批量回代全部基本工况 (分解耗时 {t_fac:.2f}s)…")
        F_cases = _assemble_loads(mesh, snapshot, auto_sw=opts.get("autoSelfWeight", opts.get("autoSw", True)))
        case_ids = list(F_cases.keys())
        rhs_mat = np.column_stack([T.T @ F_cases[cid] for cid in case_ids])
        u_red_mat = faer_lib.solve_batch(handle, rhs_mat)

        # 组装结果库（原子写入 result.db.tmp -> result.db）
        _write_status(status_file, "writing_db", 85, "写入全基本工况位移与原始杆件内力 BLOB 至 result.db…")
        writer = ResultDBWriter(result_db_path)
        try:
            writer.set_meta("model_version", model_ver)
            writer.set_meta("engine", "faer_native")
            writer.set_meta("solver_detail", f"Rust faer 0.24 native {faer_lib.ptr_bits()}-bit Cholesky")
            writer.set_meta("ndof", ndof)
            writer.set_meta("nf", nf)
            writer.set_meta("nnz", nnz)
            writer.set_meta("n_nodes", n_nodes)
            writer.set_meta("n_members", len(mesh["beams"]))
            writer.set_meta("n_shells", len(mesh["shells"]))
            writer.set_meta("factor_sec", round(t_fac, 4))

            # 写入唯一权威细分网格拓扑 BLOB
            writer.write_mesh_blob("nodes_xyz", "f32", n_nodes, 3, pack_f32(nodes_xyz.ravel()))
            writer.write_mesh_blob("node_ids", "i32", n_nodes, 1, pack_i32(mesh["node_ids"]))
            if len(mesh["beam_conn"]):
                writer.write_mesh_blob("beam_conn", "u32", len(mesh["beam_conn"]), 3, pack_u32(mesh["beam_conn"].ravel()))
            if len(mesh["shell_conn"]):
                writer.write_mesh_blob("shell_conn", "u32", len(mesh["shell_conn"]), 5, pack_u32(mesh["shell_conn"].ravel()))

            # 宏观杆件 ID 列表（首段子单元的 i 端与末段子单元的 j 端组成宏观杆件 12 分量端内力）
            macro_member_ids = sorted({bm["member_id"] for bm in mesh["beams"]})
            mid_to_pos = {mid: idx for idx, mid in enumerate(macro_member_ids)}
            n_macro_m = len(macro_member_ids)

            case_summaries = {}
            for ci, cid in enumerate(case_ids):
                u_full = T @ u_red_mat[:, ci]
                R_full = K_full @ u_full - F_cases[cid]
                rx = float(np.sum(R_full[0::6][fixed_mask[0::6]]))
                ry = float(np.sum(R_full[1::6][fixed_mask[1::6]]))
                rz = float(np.sum(R_full[2::6][fixed_mask[2::6]]))
                disp_3 = u_full.reshape(n_nodes, 6)
                max_disp = float(np.max(np.linalg.norm(disp_3[:, :3], axis=1))) if n_nodes > 0 else 0.0

                writer.write_case_disp(cid, n_nodes, pack_f32(u_full), max_disp, rx, ry, rz)

                # 计算并写入完整基本工况的宏观杆件 12 分量原始端内力
                m_forces = np.zeros((n_macro_m, 12), dtype=np.float32)
                for bm, R, ke_loc, dofs in beam_cache:
                    fe_loc = ke_loc @ (R @ u_full[dofs])
                    pos = mid_to_pos[bm["member_id"]]
                    if bm["sub_idx"] == 0:
                        m_forces[pos, :6] = fe_loc[:6]
                    if bm["sub_idx"] == bm["n_subs"] - 1:
                        m_forces[pos, 6:12] = fe_loc[6:12]
                writer.write_case_member_forces(cid, macro_member_ids, pack_f32(m_forces.ravel()))

                case_summaries[cid] = {
                    "maxDispMm": round(max_disp * 1000.0, 3),
                    "rx": round(rx, 2), "ry": round(ry, 2), "rz": round(rz, 2),
                }

            # 可选：子空间迭代求前 N 阶模态（复用原生 faer 因子批量回代）
            n_modes = int(opts.get("numModes") or opts.get("nEigen") or 0)
            modes_summary = []
            if n_modes > 0 and nf >= n_modes + 2:
                _write_status(status_file, "solving_modes", 92, f"子空间迭代求解前 {n_modes} 阶模态…")
                # 节点集中质量对角阵 M = |Fd_z| / g
                M_full = np.zeros(ndof, dtype=np.float64)
                if "D" in F_cases:
                    w_z = np.abs(F_cases["D"][2::6])
                    m_nodal = w_z / 9.80665
                    M_full[0::6] = m_nodal
                    M_full[1::6] = m_nodal
                    M_full[2::6] = m_nodal
                M_red = (T.T @ sp.diags(M_full) @ T).tocsc()
                p_sub = min(nf, max(n_modes + 6, int(n_modes * 1.5)))
                rng = np.random.default_rng(42)
                V = rng.standard_normal((nf, p_sub))
                for _it in range(18):
                    MV = M_red @ V
                    Y = faer_lib.solve_batch(handle, MV)
                    Q, _ = np.linalg.qr(Y, mode="reduced")
                    K_sub = Q.T @ (K_red @ Q)
                    M_sub = Q.T @ (M_red @ Q)
                    K_sub = 0.5 * (K_sub + K_sub.T)
                    M_sub = 0.5 * (M_sub + M_sub.T) + np.eye(p_sub) * 1e-18
                    # 广义特征值 K_sub z = w^2 M_sub z
                    import scipy.linalg as la
                    evals, evecs = la.eigh(K_sub, M_sub)
                    V = Q @ evecs
                order = np.argsort(evals)
                cnt = 0
                for idx_m in order:
                    lam = float(evals[idx_m])
                    if lam <= 1e-6:
                        continue
                    cnt += 1
                    omega = math.sqrt(lam)
                    freq = omega / (2.0 * math.pi)
                    period = 1.0 / freq
                    phi_full = T @ V[:, idx_m]
                    nrm = float(np.max(np.abs(phi_full))) or 1.0
                    phi_full = phi_full / nrm
                    writer.write_mode(cnt, period, freq, 0.0, 0.0, 0.0, n_nodes, pack_f32(phi_full))
                    modes_summary.append({"mode": cnt, "T": round(period, 4), "freq": round(freq, 4)})
                    if cnt >= n_modes:
                        break

            elapsed = time.perf_counter() - t0
            writer.set_meta("elapsed_sec", round(elapsed, 3))
            writer.set_summary("overall", {
                "engine": "faer_native",
                "ndof": ndof, "nf": nf, "nnz": nnz,
                "factorSec": round(t_fac, 3), "elapsedSec": round(elapsed, 3),
                "cases": case_summaries, "modes": modes_summary,
            })
            writer.commit_and_publish()
            _write_status(status_file, "done", 100, f"原生 64 位 faer 求解完成 ({elapsed:.2f}s, {nf:,} DOF)")
        except Exception:
            writer.abort()
            raise
    finally:
        faer_lib.free(handle)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-db", required=True)
    ap.add_argument("--result-db", required=True)
    ap.add_argument("--status-file", default="")
    ap.add_argument("--opts-json", default="{}")
    args = ap.parse_args()
    opts = json.loads(args.opts_json or "{}")
    try:
        run_faer_native(args.model_db, args.result_db, args.status_file, opts)
    except Exception as ex:
        _write_status(args.status_file, "error", 0, f"原生 faer 求解失败: {ex}", error=str(ex))
        sys.stderr.write(f"ERROR: {ex}\n")
        sys.exit(1)


if __name__ == "__main__":
    main()
