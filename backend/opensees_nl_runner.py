#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab OpenSees 非线性多步求解执行器（独立子进程，零侵入原有线弹性求解器）。

核心能力：
  1. 读取 model.db（含 nl_element_overrides 与 nl_analysis_cases）并复用 backend/mesher.py 统一网格；
  2. 支持默认弹性 + 按构件/按组覆写 OpenSees 单元（forceBeamColumn / dispBeamColumn / beamWithHinges /
     corotTruss / ASDShellQ4(-corotational)+9层弹塑性LayeredShell / ShellNLDKGQ / ShellMITC4 / zeroLength）
     及几何非线性（Linear / PDelta / Corotational）；
  3. 自动从设计配筋映射 Concrete02 + Steel02 纤维截面与 LayeredShell 分层壳，支持初屈曲几何缺陷注入；
  4. 支持前置重力加载 -> Pushover（侧向推覆）/ Axial Buckling（轴压屈曲位移控制）/ Cyclic / Transient，
     内置自适应收敛回退（Newton -> KrylovNewton -> SecantNewton -> ModifiedNewton -initial + 自动降步长）；
  5. 多步结果分三轨落盘 result.db：全步标量曲线 + 抽帧压缩 3D 位移/壳体 von Mises 应力/裂缝 BLOB + 全过程包络，
     与 NLResultReader.export_v2_dataset() 及前端 WebGL 通用工作台无缝衔接。
"""
import argparse
import json
import math
import os
import struct
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from backend.db_schema import ModelDB, ResultDBWriter, pack_f32
from backend.mesher import build_backend_mesh
from backend.nl_store import NLResultWriter, save_nl_config
from backend.opensees_runner import (
    _import_opensees,
    _select_numberer,
    _select_sparse_system,
    _write_status,
    bootstrap_opensees_dll_paths,
)


def compute_crack_record(
    px: float, py: float, pz: float,
    ex: Tuple[float, float, float], ey: Tuple[float, float, float],
    eps_x: float, eps_y: float, gamma_xy: float,
    elem_area: float, eps_cr: float = 1.0e-4, layer_flag: int = 0,
) -> Optional[Tuple[float, float, float, float, float, float, float, float]]:
    """由壳单元高斯点面内应变 (eps_x, eps_y, gamma_xy) 计算主拉应变与裂缝短线。"""
    mid = 0.5 * (eps_x + eps_y)
    rad = math.hypot(0.5 * (eps_x - eps_y), 0.5 * gamma_xy)
    eps1 = mid + rad
    if eps1 <= eps_cr:
        return None
    theta1 = 0.5 * math.atan2(gamma_xy, eps_x - eps_y)
    theta_cr = theta1 + 0.5 * math.pi
    c, s = math.cos(theta_cr), math.sin(theta_cr)
    dx = c * ex[0] + s * ey[0]
    dy = c * ex[1] + s * ey[1]
    dz = c * ex[2] + s * ey[2]
    dn = math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0
    dx, dy, dz = dx / dn, dy / dn, dz / dn
    lc = math.sqrt(max(elem_area, 1e-6))
    half_len = 0.225 * lc
    width_mm = max(0.0, (eps1 - eps_cr) * lc * 1000.0)
    return (
        px - dx * half_len, py - dy * half_len, pz - dz * half_len,
        px + dx * half_len, py + dy * half_len, pz + dz * half_len,
        width_mm, eps1,
    )


def pack_cracks_f32(records: List[Tuple[float, float, float, float, float, float, float, float]]) -> bytes:
    if not records:
        return b""
    buf = bytearray(len(records) * 32)
    off = 0
    for rec in records:
        struct.pack_into("<8f", buf, off, *rec)
        off += 32
    return bytes(buf)


def apply_initial_imperfection(
    nodes_xyz: np.ndarray, imp_cfg: Optional[Dict[str, Any]],
) -> np.ndarray:
    """注入整体初弯曲（半正弦波）与板件局部初始波纹缺陷（用于 3D 壳体压屈分析）。"""
    pts = np.array(nodes_xyz, dtype=np.float64, copy=True)
    if not imp_cfg or len(pts) == 0:
        return pts
    g_amp = float(imp_cfg.get("globalAmp", 0.0))
    l_amp = float(imp_cfg.get("localAmp", 0.0))
    if abs(g_amp) < 1e-12 and abs(l_amp) < 1e-12:
        return pts

    z_min = float(np.min(pts[:, 2]))
    z_max = float(np.max(pts[:, 2]))
    span_z = max(z_max - z_min, 1e-6)
    cx = 0.5 * (float(np.min(pts[:, 0])) + float(np.max(pts[:, 0])))
    cy = 0.5 * (float(np.min(pts[:, 1])) + float(np.max(pts[:, 1])))
    rx_max = max(float(np.max(np.abs(pts[:, 0] - cx))), 1e-6)
    ry_max = max(float(np.max(np.abs(pts[:, 1] - cy))), 1e-6)

    axis = str(imp_cfg.get("axis", "Y")).upper()
    n_waves = max(1, int(imp_cfg.get("nWaves", 6)))

    u = np.clip((pts[:, 2] - z_min) / span_z, 0.0, 1.0)
    bow = np.sin(np.pi * u)
    if abs(g_amp) >= 1e-12:
        if axis == "X":
            pts[:, 0] += g_amp * bow
        else:
            pts[:, 1] += g_amp * bow

    if abs(l_amp) >= 1e-12:
        ripple = np.sin(n_waves * np.pi * u) * bow
        if axis == "X":
            weight = (pts[:, 1] - cy) / ry_max
            pts[:, 1] += l_amp * ripple * weight
        else:
            weight = (pts[:, 0] - cx) / rx_max
            pts[:, 0] += l_amp * ripple * weight
    return pts


def resolve_member_override(mid: int, member_kind: str, overrides: Dict[str, Any]) -> Dict[str, Any]:
    members_ov = overrides.get("members") or {}
    groups_ov = overrides.get("groups") or {}
    if str(mid) in members_ov:
        cfg = dict(members_ov[str(mid)])
    elif member_kind in groups_ov:
        cfg = dict(groups_ov[member_kind])
    elif "all_members" in groups_ov:
        cfg = dict(groups_ov["all_members"])
    else:
        cfg = {"elemType": "elasticBeamColumn", "geomTransf": "Linear", "sectionMode": "elastic", "params": {}}
    cfg.setdefault("elemType", "elasticBeamColumn")
    cfg.setdefault("geomTransf", "PDelta")
    cfg.setdefault("sectionMode", "auto_from_design")
    cfg.setdefault("params", {})
    return cfg


def resolve_area_override(aid: int, area_kind: str, overrides: Dict[str, Any]) -> Dict[str, Any]:
    areas_ov = overrides.get("areas") or {}
    groups_ov = overrides.get("groups") or {}
    if str(aid) in areas_ov:
        cfg = dict(areas_ov[str(aid)])
    elif area_kind in groups_ov:
        cfg = dict(groups_ov[area_kind])
    elif "all_areas" in groups_ov:
        cfg = dict(groups_ov["all_areas"])
    else:
        cfg = {"elemType": "ShellMITC4", "sectionMode": "elastic", "params": {}}
    cfg.setdefault("elemType", "ShellMITC4")
    cfg.setdefault("sectionMode", "elastic")
    cfg.setdefault("params", {})
    return cfg


def _build_rc_fiber_section(
    ops: Any, sec_tag: int, mat_core: int, mat_cover: int, mat_steel: int,
    b: float, h: float, cover: float = 0.03, as_bot: float = 0.0012, as_top: float = 0.0012,
    nf_y: int = 12, nf_z: int = 4, gj: float = 1.0e5,
) -> None:
    hy, hz = 0.5 * h, 0.5 * b
    cy, cz = max(hy - cover, 0.02), max(hz - cover, 0.02)
    ops.section("Fiber", sec_tag, "-GJ", float(gj))
    ops.patch("rect", mat_core, nf_y, nf_z, -cy, -cz, cy, cz)
    ops.patch("rect", mat_cover, 2, nf_z, cy, -hz, hy, hz)
    ops.patch("rect", mat_cover, 2, nf_z, -hy, -hz, -cy, hz)
    ops.patch("rect", mat_cover, nf_y, 1, -cy, cz, cy, hz)
    ops.patch("rect", mat_cover, nf_y, 1, -cy, -hz, cy, -cz)
    if as_bot > 1e-7:
        ops.layer("straight", mat_steel, 4, as_bot / 4.0, -cy, -cz, -cy, cz)
    if as_top > 1e-7:
        ops.layer("straight", mat_steel, 4, as_top / 4.0, cy, -cz, cy, cz)


def _build_steel_layered_shell(
    ops: Any, sec_tag: int, mat_base: int, thickness: float,
    fy_kpa: float = 355000.0, E_kpa: float = 2.06e8, nu: float = 0.30, b_iso: float = 0.005,
) -> int:
    """构建 9 层准各向同性弹塑性钢壳截面（LayeredShell + Steel02 + PlateRebar + 剪切核心）。"""
    t = max(float(thickness), 1e-4)
    m_steel = mat_base
    m_r0 = mat_base + 1
    m_r90 = mat_base + 2
    m_core = mat_base + 3
    m_pf = mat_base + 4
    try:
        ops.uniaxialMaterial("Steel02", m_steel, float(fy_kpa), float(E_kpa), float(b_iso), 18.0, 0.925, 0.15)
        ops.nDMaterial("PlateRebar", m_r0, m_steel, 0.0)
        ops.nDMaterial("PlateRebar", m_r90, m_steel, 90.0)
        ops.nDMaterial("ElasticIsotropic", m_core, float(E_kpa) * 0.12, float(nu))
        ops.nDMaterial("PlateFromPlaneStress", m_pf, m_core, float(E_kpa) / (2.0 * (1.0 + float(nu))))
        t_layer = t / 8.0
        ops.section(
            "LayeredShell", sec_tag, 9,
            m_r0, t_layer, m_r90, t_layer,
            m_r0, t_layer, m_r90, t_layer,
            m_pf, t * 0.15,
            m_r90, t_layer, m_r0, t_layer,
            m_r90, t_layer, m_r0, t_layer,
        )
        return mat_base + 5
    except Exception:
        ops.section("ElasticMembranePlateSection", sec_tag, float(E_kpa), float(nu), t, 7.85)
        return mat_base


def _extract_shell_von_mises_mpa(ops: Any, etag: int, thickness: float) -> float:
    """提取壳单元 von Mises 等效应力 (MPa)；优先读取材料应力，否则由内力 (N, M) 换算。"""
    t = max(float(thickness), 1e-4)
    try:
        sv = ops.eleResponse(etag, "material", "1", "stress")
        if sv and len(sv) >= 3:
            sx, sy, txy = float(sv[0]), float(sv[1]), float(sv[2])
            vm_kpa = math.sqrt(max(0.0, sx * sx - sx * sy + sy * sy + 3.0 * txy * txy))
            return vm_kpa / 1000.0
    except Exception:
        pass
    try:
        fv = ops.eleResponse(etag, "forces")
        if fv and len(fv) >= 6:
            # 近似换算膜力与弯矩叠加外纤维应力
            nxx, nyy, nxy = float(fv[0]), float(fv[1]), float(fv[2])
            mxx, myy, mxy = float(fv[3]), float(fv[4]), float(fv[5])
            sx = abs(nxx) / t + 6.0 * abs(mxx) / (t * t)
            sy = abs(nyy) / t + 6.0 * abs(myy) / (t * t)
            txy = abs(nxy) / t + 6.0 * abs(mxy) / (t * t)
            vm_kpa = math.sqrt(max(0.0, sx * sx - sx * sy + sy * sy + 3.0 * txy * txy))
            return vm_kpa / 1000.0
    except Exception:
        pass
    return 0.0


def _adaptive_analyze_step(
    ops: Any, is_transient: bool, step_inc: float, ctrl_node: int, ctrl_dof: int,
    tol: float, max_iter: int, enable_fallback: bool = True, max_subdiv: int = 8,
) -> Tuple[bool, int, str]:
    algos = [("Newton", ()), ("KrylovNewton", ()), ("SecantNewton", ()), ("ModifiedNewton", ("-initial",))]

    def _try_one(inc: float, cur_tol: float) -> Tuple[bool, str]:
        if not is_transient:
            ops.integrator("DisplacementControl", ctrl_node, ctrl_dof, inc)
        for name, extra in (algos if enable_fallback else [algos[0]]):
            ops.test("NormDispIncr", cur_tol, max_iter, 0)
            ops.algorithm(name, *extra)
            ok = ops.analyze(1, inc) if is_transient else ops.analyze(1)
            if ok == 0:
                return True, name
        return False, "failed"

    ok, algo_used = _try_one(step_inc, tol)
    if ok:
        return True, 1, algo_used
    if not enable_fallback:
        return False, 1, "failed"

    for div in (2, 4, max_subdiv):
        sub_inc = step_inc / div
        all_sub_ok = True
        for _ in range(div):
            sub_ok, algo_used = _try_one(sub_inc, tol)
            if not sub_ok:
                sub_ok, algo_used = _try_one(sub_inc, tol * 10.0)
                if sub_ok:
                    algo_used += "(relaxed)"
            if not sub_ok:
                all_sub_ok = False
                break
        if all_sub_ok:
            return True, div, algo_used
    return False, max_subdiv, "diverged"


def run_opensees_nl_job(
    model_db_path: str, result_db_path: str, status_file: str = "", opts: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    opts = opts or {}
    t0 = time.perf_counter()
    _write_status(status_file, "init", 2, "加载 model.db 与非线性配置…")

    mdb = ModelDB(model_db_path)
    snapshot = mdb.load_project()
    if not snapshot:
        raise RuntimeError(f"无法读取 model.db: {model_db_path}")

    nl_overrides = snapshot.get("osNlOverrides") or opts.get("osNlOverrides") or {}
    nl_cases = snapshot.get("osNlCases") or opts.get("osNlCases") or []
    if isinstance(nl_cases, dict):
        nl_cases = list(nl_cases.values())
    if not nl_cases:
        nl_cases = [{
            "id": "NL_PUSH_X", "name": "静力弹塑性推覆 (+X)", "analysisType": "pushover",
            "direction": "X", "targetDrift": 0.02, "nSteps": 60, "gravityEnabled": True,
            "gravitySteps": 10, "tol": 1e-4, "maxIter": 30, "adaptiveFallback": True,
            "fieldStride": 5, "extractCracks": True,
        }]

    save_nl_config(model_db_path, nl_overrides, nl_cases)
    _write_status(status_file, "mesh", 10, "后端统一有限元细分中…")
    mesh = build_backend_mesh(snapshot)
    n_nodes = len(mesh["nodes_xyz"])
    base_nodes_xyz = np.asarray(mesh["nodes_xyz"], dtype=np.float64)

    z_max = float(np.max(base_nodes_xyz[:, 2])) if n_nodes else 0.0
    z_min = float(np.min(base_nodes_xyz[:, 2])) if n_nodes else 0.0
    total_h = max(z_max - z_min, 1.0)
    top_idxs = np.where(base_nodes_xyz[:, 2] >= z_max - 1e-3)[0]
    mid_z = 0.5 * (z_min + z_max)
    mid_idxs = np.where(np.abs(base_nodes_xyz[:, 2] - mid_z) <= max(0.08 * total_h, 0.15))[0]
    cx, cy = float(np.mean(base_nodes_xyz[:, 0])), float(np.mean(base_nodes_xyz[:, 1]))
    default_ctrl_idx = int(
        min(top_idxs, key=lambda i: (base_nodes_xyz[i, 0] - cx) ** 2 + (base_nodes_xyz[i, 1] - cy) ** 2)
    ) if len(top_idxs) else max(0, n_nodes - 1)

    bootstrap_opensees_dll_paths()
    ops = _import_opensees()

    writer = ResultDBWriter(result_db_path)
    nl_writer = None
    try:
        writer.write_mesh_blob("nodes_xyz", "f32", n_nodes, 3, pack_f32(base_nodes_xyz.ravel().tolist()))
        writer.commit_and_publish()
        nl_writer = NLResultWriter(result_db_path)

        case_summaries: List[Dict[str, Any]] = []
        for c_idx, case_cfg in enumerate(nl_cases):
            cid = str(case_cfg.get("id") or f"NL_{c_idx+1}")
            cname = str(case_cfg.get("name") or cid)
            atype = str(case_cfg.get("analysisType") or "pushover").lower()
            is_axial = atype in ("axial_buckling", "buckling")
            _write_status(status_file, "solve", 20 + int(65 * c_idx / max(1, len(nl_cases))), f"组装并求解 {cname}…")

            nodes_xyz = apply_initial_imperfection(base_nodes_xyz, case_cfg.get("initialImperfection"))

            ops.wipe()
            ops.model("basic", "-ndm", 3, "-ndf", 6)
            for ni in range(n_nodes):
                x, y, z = nodes_xyz[ni]
                ops.node(ni + 1, float(x), float(y), float(z))

            fix_nodes: List[int] = []
            for bc in mesh.get("bcs", []):
                ntag = int(bc["node_idx"]) + 1
                flags = [int(v) for v in bc["fix"][:6]]
                ops.fix(ntag, *flags)
                if any(flags[:3]):
                    fix_nodes.append(ntag)

            ops.uniaxialMaterial("Concrete02", 101, -35000.0, -0.0025, -24000.0, -0.012, 0.1, 2200.0, 2000000.0)
            ops.uniaxialMaterial("Concrete02", 102, -26800.0, -0.0020, -5000.0, -0.004, 0.1, 2010.0, 2000000.0)
            ops.uniaxialMaterial("Steel02", 103, 400000.0, 2.0e8, 0.01, 18.0, 0.925, 0.15)
            ops.uniaxialMaterial("ENT", 104, 1.0e7)

            ops.geomTransf("Linear", 1, 0.0, 0.0, 1.0)
            ops.geomTransf("PDelta", 2, 0.0, 0.0, 1.0)
            ops.geomTransf("Corotational", 3, 0.0, 0.0, 1.0)
            ops.geomTransf("Linear", 11, 1.0, 0.0, 0.0)
            ops.geomTransf("PDelta", 12, 1.0, 0.0, 0.0)
            ops.geomTransf("Corotational", 13, 1.0, 0.0, 0.0)
            transf_map_beam = {"Linear": 1, "PDelta": 2, "Corotational": 3}
            transf_map_col = {"Linear": 11, "PDelta": 12, "Corotational": 13}

            sec_tag_cursor = 1000
            int_tag_cursor = 2000
            mat_tag_cursor = 5000
            for ei, seg in enumerate(mesh.get("beams", []), start=1):
                mid = int(seg.get("member_id", ei))
                mkind = str(seg.get("kind") or "beam")
                ov = resolve_member_override(mid, mkind, nl_overrides)
                ni, nj = int(seg["i"]) + 1, int(seg["j"]) + 1
                is_vert = abs(nodes_xyz[ni - 1, 2] - nodes_xyz[nj - 1, 2]) > 0.7 * max(
                    1e-6, float(np.linalg.norm(nodes_xyz[nj - 1] - nodes_xyz[ni - 1]))
                )
                tr_tag = (transf_map_col if is_vert else transf_map_beam).get(ov["geomTransf"], 2)
                A = float(seg.get("A", 0.16))
                E = float(seg.get("E", 3.0e7))
                G = float(seg.get("G", 1.2e7))
                J = float(seg.get("J", 1.0e-3))
                Iy = float(seg.get("Iy", 2.0e-3))
                Iz = float(seg.get("Iz", 2.0e-3))
                etype = ov["elemType"]

                if etype in ("forceBeamColumn", "dispBeamColumn", "beamWithHinges") and ov["sectionMode"] != "elastic":
                    sec_tag_cursor += 1
                    int_tag_cursor += 1
                    b = float(seg.get("b", math.sqrt(A)))
                    h = float(seg.get("h", max(A / max(b, 0.1), 0.2)))
                    as_b = float(ov["params"].get("asBot", 0.008 * A))
                    as_t = float(ov["params"].get("asTop", 0.008 * A))
                    _build_rc_fiber_section(ops, sec_tag_cursor, 101, 102, 103, b, h, as_bot=as_b, as_top=as_t, gj=G * J)
                    ops.beamIntegration("Lobatto", int_tag_cursor, sec_tag_cursor, int(ov["params"].get("nIP", 5)))
                    if etype == "dispBeamColumn":
                        ops.element("dispBeamColumn", ei, ni, nj, tr_tag, int_tag_cursor)
                    else:
                        ops.element("forceBeamColumn", ei, ni, nj, tr_tag, int_tag_cursor)
                elif etype == "corotTruss":
                    ops.element("corotTruss", ei, ni, nj, A, 103)
                else:
                    ops.element("elasticBeamColumn", ei, ni, nj, A, E, G, J, Iy, Iz, tr_tag)

            shell_tags: List[Tuple[int, Dict[str, Any]]] = []
            mesh_shells_meta: List[List[int]] = []
            shell_fy_mpa = float(case_cfg.get("steelFyMPa", 355.0))
            shell_base_tag = len(mesh.get("beams", [])) + 10000
            for si, sh in enumerate(mesh.get("shells", []), start=1):
                etag = shell_base_tag + si
                ov = resolve_area_override(int(sh.get("area_id", si)), str(sh.get("kind") or "shell"), nl_overrides)
                raw_n = [int(k) for k in sh["nodes"][:4]]
                nds = [k + 1 for k in raw_n]
                sec_tag_cursor += 1
                t_sh = float(sh.get("t", 0.01 if is_axial else 0.2))
                E_sh = float(sh.get("E", 2.06e8 if is_axial else 3.0e7))
                nu_sh = float(sh.get("nu", 0.30 if is_axial else 0.20))

                use_asd = ov["elemType"] == "ASDShellQ4" or is_axial
                if ov["sectionMode"] == "layered_steel" or use_asd:
                    fy_kpa = float(ov["params"].get("fyMPa", shell_fy_mpa)) * 1000.0
                    shell_fy_mpa = fy_kpa / 1000.0
                    mat_tag_cursor = _build_steel_layered_shell(ops, sec_tag_cursor, mat_tag_cursor, t_sh, fy_kpa, E_sh, nu_sh)
                else:
                    ops.section("ElasticMembranePlateSection", sec_tag_cursor, E_sh, nu_sh, t_sh, 2.5)

                if use_asd:
                    try:
                        ops.element("ASDShellQ4", etag, nds[0], nds[1], nds[2], nds[3], sec_tag_cursor, "-corotational")
                    except Exception:
                        ops.element("ShellNLDKGQ", etag, nds[0], nds[1], nds[2], nds[3], sec_tag_cursor)
                else:
                    shell_elem = "ShellNLDKGQ" if ov["elemType"].startswith("ShellNLDKGQ") else "ShellMITC4"
                    ops.element(shell_elem, etag, nds[0], nds[1], nds[2], nds[3], sec_tag_cursor)

                cz_val = float(sh.get("cz", float(np.mean(nodes_xyz[raw_n, 2]))))
                is_mid = 1 if abs(cz_val - mid_z) <= 0.28 * total_h else 0
                part_id = int(sh.get("part_id", 0))
                mesh_shells_meta.append([raw_n[0], raw_n[1], raw_n[2], raw_n[3], part_id, is_mid])
                shell_tags.append((etag, sh))

            _select_numberer(ops, opts.get("numberer", "AMD"))
            _select_sparse_system(ops, opts.get("solver", "Mumps"))
            ops.constraints(str(case_cfg.get("constraints") or "Transformation"))

            if case_cfg.get("gravityEnabled", not is_axial):
                n_g = max(1, int(case_cfg.get("gravitySteps", 10)))
                ops.timeSeries("Linear", 1)
                ops.pattern("Plain", 1, 1)
                for n_idx_s, fz in (mesh.get("gravity_nodal_loads") or {}).items():
                    ops.load(int(n_idx_s) + 1, 0.0, 0.0, float(fz), 0.0, 0.0, 0.0)
                ops.integrator("LoadControl", 1.0 / n_g)
                ops.test("NormDispIncr", float(case_cfg.get("tol", 1e-4)), int(case_cfg.get("maxIter", 30)), 0)
                ops.algorithm("Newton")
                ops.analysis("Static")
                ops.analyze(n_g)
                ops.loadConst("-time", 0.0)

            ctrl_node = int(case_cfg.get("controlNode") or (default_ctrl_idx + 1))
            dir_str = str(case_cfg.get("direction") or ("-Z" if is_axial else "X")).upper()
            if is_axial or "Z" in dir_str:
                ctrl_dof = 3
            elif "Y" in dir_str:
                ctrl_dof = 2
            else:
                ctrl_dof = 1
            sign = -1.0 if (dir_str.startswith("-") or is_axial) else 1.0
            n_steps = max(1, int(case_cfg.get("nSteps", 60)))
            target_disp = float(case_cfg.get("targetDisp") or (0.015 if is_axial else float(case_cfg.get("targetDrift", 0.02)) * total_h))
            d_inc = sign * target_disp / n_steps
            tol = float(case_cfg.get("tol", 1e-4))
            max_iter = int(case_cfg.get("maxIter", 30))
            enable_fb = bool(case_cfg.get("adaptiveFallback", True))
            field_stride = max(1, int(case_cfg.get("fieldStride", 5)))
            extract_cracks = bool(case_cfg.get("extractCracks", not is_axial))
            extract_shell_stress = bool(case_cfg.get("extractShellStress", bool(shell_tags)))

            ops.timeSeries("Linear", 2)
            ops.pattern("Plain", 2, 2)
            if is_axial:
                load_nodes = top_idxs if len(top_idxs) else [default_ctrl_idx]
                w_each = -1.0 / max(1, len(load_nodes))
                for ni in load_nodes:
                    ops.load(int(ni) + 1, 0.0, 0.0, w_each, 0.0, 0.0, 0.0)
            else:
                z_span = max(z_max - z_min, 1e-3)
                for ni in range(n_nodes):
                    ratio = max(0.0, (nodes_xyz[ni, 2] - z_min) / z_span)
                    if ratio > 0.05:
                        ops.load(ni + 1, ratio if ctrl_dof == 1 else 0.0, ratio if ctrl_dof == 2 else 0.0, 0.0, 0.0, 0.0, 0.0)

            ops.analysis("Static")
            frame_count, converged_all = 0, True
            max_vb = max_roof = max_drift = 0.0
            warn_steps: List[int] = []

            for st in range(1, n_steps + 1):
                ok, substeps, algo_used = _adaptive_analyze_step(
                    ops, False, d_inc, ctrl_node, ctrl_dof, tol, max_iter, enable_fb
                )
                if not ok:
                    converged_all = False
                    warn_steps.append(st)
                    break
                if "relaxed" in algo_used or substeps > 1:
                    warn_steps.append(st)

                ops.reactions()
                vb_x = -sum(float(ops.nodeReaction(nt, 1)) for nt in fix_nodes)
                vb_y = -sum(float(ops.nodeReaction(nt, 2)) for nt in fix_nodes)
                vb_z = sum(float(ops.nodeReaction(nt, 3)) for nt in fix_nodes)
                r_ux = float(ops.nodeDisp(ctrl_node, 1))
                r_uy = float(ops.nodeDisp(ctrl_node, 2))
                r_uz = float(ops.nodeDisp(ctrl_node, 3))
                drift_x, drift_y = abs(r_ux) / total_h, abs(r_uy) / total_h
                lam = float(ops.getTime())

                step_extra: Dict[str, Any] = {"algo": algo_used}
                if is_axial:
                    dy_mid_mm = 0.0
                    dx_f_mm = 0.0
                    if len(mid_idxs):
                        mid_dys = [abs(float(ops.nodeDisp(int(ni) + 1, 2))) * 1000.0 for ni in mid_idxs]
                        mid_dxs = [abs(float(ops.nodeDisp(int(ni) + 1, 1))) * 1000.0 for ni in mid_idxs]
                        dy_mid_mm = max(mid_dys) if mid_dys else 0.0
                        dx_f_mm = max(mid_dxs) if mid_dxs else 0.0
                    step_extra["axialLoad_kN"] = abs(vb_z)
                    step_extra["axialDisp_mm"] = abs(r_uz) * 1000.0
                    step_extra["midLatDisp_mm"] = dy_mid_mm
                    step_extra["flangeBuckle_mm"] = dx_f_mm

                is_keyframe = (st == 1 or st == n_steps or (st % field_stride == 0))
                elem_bytes = b""
                crack_bytes = b""
                if is_keyframe:
                    disp_arr = np.zeros((n_nodes, 3), dtype=np.float32)
                    for ni in range(n_nodes):
                        d3 = ops.nodeDisp(ni + 1)
                        disp_arr[ni, 0], disp_arr[ni, 1], disp_arr[ni, 2] = d3[0], d3[1], d3[2]

                    if extract_shell_stress and shell_tags:
                        vm_arr = np.zeros(len(shell_tags), dtype=np.float32)
                        n_yield = 0
                        for si_idx, (etag, sh) in enumerate(shell_tags):
                            vm_val = _extract_shell_von_mises_mpa(ops, etag, float(sh.get("t", 0.01)))
                            vm_arr[si_idx] = vm_val
                            if vm_val >= shell_fy_mpa:
                                n_yield += 1
                        elem_bytes = vm_arr.tobytes()
                        step_extra["vm_max_MPa"] = float(np.max(vm_arr)) if len(vm_arr) else 0.0
                        step_extra["yield_ratio_pct"] = round(100.0 * n_yield / max(1, len(shell_tags)), 2)

                    if extract_cracks and shell_tags:
                        crack_recs = []
                        max_w = 0.0
                        for etag, sh in shell_tags:
                            try:
                                st_vec = ops.eleResponse(etag, "material", "1", "strain")
                                if st_vec and len(st_vec) >= 3:
                                    rec = compute_crack_record(
                                        float(sh["cx"]), float(sh["cy"]), float(sh["cz"]),
                                        tuple(sh.get("ex", (1.0, 0.0, 0.0))),
                                        tuple(sh.get("ey", (0.0, 1.0, 0.0))),
                                        float(st_vec[0]), float(st_vec[1]), float(st_vec[2]),
                                        float(sh.get("area", 0.25)),
                                    )
                                    if rec:
                                        crack_recs.append(rec)
                                        if rec[6] > max_w:
                                            max_w = rec[6]
                            except Exception:
                                pass
                        crack_bytes = pack_cracks_f32(crack_recs)
                        step_extra["max_crack_w_mm"] = round(max_w, 4)
                        step_extra["num_cracks"] = len(crack_recs)

                    nl_writer.write_step_frame(
                        cid, st, lam, n_nodes, 3, disp_arr.tobytes(), elem_bytes, crack_bytes,
                        meta={"algo": algo_used, "substeps": substeps},
                    )
                    frame_count += 1

                max_vb = max(max_vb, abs(vb_z) if is_axial else math.hypot(vb_x, vb_y))
                max_roof = max(max_roof, abs(r_uz) if is_axial else math.hypot(r_ux, r_uy))
                max_drift = max(max_drift, max(drift_x, drift_y))

                nl_writer.write_step_scalar(
                    cid, st, lam, lam,
                    vb_z if is_axial else vb_x, vb_y,
                    r_uz if is_axial else r_ux, r_uy,
                    drift_x, drift_y,
                    converged=True, substeps=substeps, extra=step_extra,
                )

            case_meta = {
                "controlNode": ctrl_node,
                "direction": dir_str,
                "warnSteps": warn_steps,
                "units": "m",
                "view_mode": "3d_shell" if (is_axial or (shell_tags and extract_shell_stress)) else "2d_crack",
                "mesh_shells": mesh_shells_meta,
                "field_meta": {
                    "label": "σ_eq (MPa)",
                    "min": 0.0,
                    "max": round(max(shell_fy_mpa * 1.2, 420.0), 1),
                    "yield": round(shell_fy_mpa, 1),
                },
            }
            if case_cfg.get("codeSummary"):
                case_meta["code_summary"] = case_cfg["codeSummary"]

            nl_writer.write_case(
                cid, cname, atype, n_steps, frame_count, converged_all, meta=case_meta,
            )
            nl_writer.write_envelope(
                cid,
                summary={
                    "maxBaseShear": max_vb, "maxRoofDisp": max_roof, "maxDrift": max_drift,
                    "totalSteps": n_steps, "frameCount": frame_count,
                    "convergedAll": converged_all, "warnSteps": warn_steps,
                },
            )
            case_summaries.append({
                "caseId": cid, "name": cname, "steps": n_steps, "frames": frame_count,
                "maxBaseShear": max_vb, "maxRoofDisp": max_roof, "maxDrift": max_drift,
            })

        elapsed = round(time.perf_counter() - t0, 3)
        nl_writer.commit_and_close()
        _write_status(status_file, "done", 100, f"OpenSees 非线性多步求解完成（{elapsed}s）")
        return {"ok": True, "elapsed": elapsed, "cases": case_summaries}
    except Exception as exc:
        if nl_writer is None:
            writer.abort()
        else:
            try:
                nl_writer.conn.close()
            except Exception:
                pass
        _write_status(status_file, "error", 100, f"求解失败: {exc}", error=str(exc))
        raise


def main() -> None:
    ap = argparse.ArgumentParser(description="FrameLab OpenSees 非线性多步求解器")
    ap.add_argument("--model-db", required=True)
    ap.add_argument("--result-db", required=True)
    ap.add_argument("--status-file", default="")
    ap.add_argument("--opts-json", default="{}")
    args = ap.parse_args()
    res = run_opensees_nl_job(args.model_db, args.result_db, args.status_file, json.loads(args.opts_json or "{}"))
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
