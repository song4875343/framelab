#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab 阶段 2：OpenSees (xara / openseespy) 稀疏求解执行器（独立子进程）。

核心升级（彻底解决旧版 xara.js 的 5 道崩溃墙）：
  1. 不再由前端拼接几十 MB 的 .py 文本脚本：直接读 model.db 并在后端用 backend/mesher.py 统一细分；
  2. 默认首选 Mumps + AMD（支持下拉切换 UmfPack + AMD），避开 SuperLU 模态漏基频与 BandGeneral 内存墙；
  3. 不再通过 stdout 打印整包 JSON：直接按基本工况写入 BLOB 至 result.db.tmp 并原子切换为 result.db。
"""
import argparse
import json
import math
import os
import sys
import time
from typing import Any, Dict, List, Optional

import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from backend.db_schema import ModelDB, ResultDBWriter, pack_f32, pack_i32, pack_u32
from backend.mesher import build_backend_mesh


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


def bootstrap_opensees_dll_paths() -> None:
    """Windows 下补充 .venv/Library/bin 与 .venv/bin 至 DLL 搜索路径，避免 OpenSeesRT.dll 加载失败。"""
    if sys.platform != "win32":
        return
    bases = [sys.prefix, os.path.dirname(os.path.abspath(sys.prefix))]
    try:
        import site
        for sp in list(site.getsitepackages()) + [site.getusersitepackages()]:
            if sp:
                bases.append(os.path.dirname(os.path.dirname(os.path.abspath(sp))))
    except Exception:
        pass
    # 兜底包含仓库内 .venv
    bases.append(os.path.join(REPO_ROOT, ".venv"))
    seen = set()
    cur_path = os.environ.get("PATH", "")
    path_parts = [p for p in cur_path.split(os.pathsep) if p]
    prepend = []
    for base in bases:
        for sub in (os.path.join(base, "Library", "bin"), os.path.join(base, "bin")):
            norm = os.path.normcase(os.path.abspath(sub))
            if norm in seen or not os.path.isdir(sub):
                continue
            seen.add(norm)
            if sub not in path_parts:
                prepend.append(sub)
            try:
                os.add_dll_directory(sub)
            except Exception:
                pass
    if prepend:
        os.environ["PATH"] = os.pathsep.join(prepend + path_parts)


def _import_opensees():
    bootstrap_opensees_dll_paths()
    try:
        import xara
        return "xara", xara
    except Exception:
        pass
    try:
        import openseespy.opensees as ops
        return "openseespy", ops
    except Exception:
        pass
    return None, None


def probe_available_solvers() -> Dict[str, Any]:
    """探测本机 OpenSees 实际编译内置的稀疏求解器列表（供 /api/health 与前端提示）。"""
    lib_kind, mod = _import_opensees()
    if not mod:
        return {"ok": False, "lib": None, "solvers": {}, "mumps_ready": False}
    candidates = ["Mumps", "UmfPack", "SuperLU", "SparseSYM", "ProfileSPD", "BandGeneral"]
    solvers: Dict[str, bool] = {}
    for name in candidates:
        try:
            if lib_kind == "xara":
                ops = mod.Model(ndm=3, ndf=6)
            else:
                mod.wipe()
                mod.model("basic", "-ndm", 3, "-ndf", 6)
                ops = mod
            ops.node(1, 0.0, 0.0, 0.0)
            ops.node(2, 1.0, 0.0, 0.0)
            ops.fix(1, 1, 1, 1, 1, 1, 1)
            ops.geomTransf("Linear", 1, 0.0, 0.0, 1.0)
            ops.element("elasticBeamColumn", 1, 1, 2, 0.1, 3.0e7, 1.2e7, 1e-3, 1e-3, 1e-3, 1)
            ops.timeSeries("Linear", 1)
            ops.pattern("Plain", 1, 1)
            ops.load(2, 0.0, 0.0, -1.0, 0.0, 0.0, 0.0)
            ops.constraints("Plain")
            ops.numberer("AMD")
            ops.system(name)
            ops.test("NormDispIncr", 1e-8, 10)
            ops.algorithm("Linear")
            ops.integrator("LoadControl", 1.0)
            ops.analysis("Static")
            solvers[name] = (ops.analyze(1) == 0)
        except Exception:
            solvers[name] = False
    return {
        "ok": True,
        "lib": lib_kind,
        "solvers": solvers,
        "mumps_ready": bool(solvers.get("Mumps")),
    }


def _select_sparse_system(ops, ndof: int, preferred: str = "") -> tuple:
    """默认首选 Mumps，其次 UmfPack（避开 SuperLU 模态漏基频与 BandGeneral 内存墙）。

    返回 (chosen_system, fallback_from_or_empty)。
    """
    pref = (preferred or "Mumps").strip()
    if pref.lower() == "umfpack":
        order = ["UmfPack", "Mumps", "ProfileSPD"]
    elif pref:
        order = [pref, "Mumps", "UmfPack", "ProfileSPD"]
    else:
        order = ["Mumps", "UmfPack", "ProfileSPD"]
    seen = set()
    uniq_order = []
    for name in order:
        k = name.lower()
        if k not in seen:
            seen.add(k)
            uniq_order.append(name)
    for name in uniq_order:
        try:
            ops.system(name)
            fallback_from = pref if (name.lower() != pref.lower()) else ""
            if fallback_from:
                sys.stderr.write(f"[OpenSees] 请求的稀疏求解器 '{fallback_from}' 当前环境不可用，已自动回退为 '{name}'。\n")
            return name, fallback_from
        except Exception:
            continue
    ops.system("BandGeneral")
    fallback_from = pref if pref.lower() != "bandgeneral" else ""
    if fallback_from:
        sys.stderr.write(f"[OpenSees] 请求的稀疏求解器 '{fallback_from}' 当前环境不可用，已自动回退为 'BandGeneral'。\n")
    return "BandGeneral", fallback_from


def _select_numberer(ops, preferred: str = "AMD") -> str:
    """默认使用 AMD 编号，不可用时回退 RCM。"""
    pref = (preferred or "AMD").strip()
    for name in (pref, "AMD", "RCM"):
        try:
            ops.numberer(name)
            return name
        except Exception:
            continue
    ops.numberer("Plain")
    return "Plain"


def run_opensees_job(model_db_path: str, result_db_path: str, status_file: str, opts: Dict[str, Any]) -> None:
    t0 = time.perf_counter()
    lib_kind, mod = _import_opensees()
    if not mod:
        raise RuntimeError("本机未安装 xara 或 openseespy（请运行 pip install xara 或 pip install openseespy）")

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

    _write_status(status_file, "building_opensees", 30, f"在内存中构建 OpenSees 模型 ({ndof:,} DOF)…")
    if lib_kind == "xara":
        ops = mod.Model(ndm=3, ndf=6)
    else:
        mod.wipe()
        mod.model("basic", "-ndm", 3, "-ndf", 6)
        ops = mod

    for ni in range(n_nodes):
        x, y, z = float(nodes_xyz[ni, 0]), float(nodes_xyz[ni, 1]), float(nodes_xyz[ni, 2])
        ops.node(ni + 1, x, y, z)
        bcs = mesh["fixed_dofs_map"].get(ni)
        if bcs:
            ops.fix(ni + 1, *[1 if f else 0 for f in bcs])

    # 刚性隔板
    for d in mesh["diaphragms"]:
        m_tag = d["master"] + 1
        s_tags = [s + 1 for s in d["slaves"]]
        if s_tags:
            ops.rigidDiaphragm(3, m_tag, *s_tags)

    ops.geomTransf("Linear", 1, 1.0, 0.0, 0.0)
    ops.geomTransf("Linear", 2, 0.0, 0.0, 1.0)

    el_tag = 1
    beam_el_tags = []
    for bm in mesh["beams"]:
        pa, pb = nodes_xyz[bm["a"]], nodes_xyz[bm["b"]]
        v = pb - pa
        L = float(np.linalg.norm(v))
        transf = 1 if (L > 1e-12 and abs(v[2] / L) > 0.999) else 2
        ops.element("elasticBeamColumn", el_tag, bm["a"] + 1, bm["b"] + 1,
                    bm["A"], bm["E"], bm["G"], bm["J"], bm["Iy"], bm["Iz"], transf)
        beam_el_tags.append((el_tag, bm))
        el_tag += 1

    # 壳元截面缓存
    shell_sec_cache = {}
    sec_tag = 1
    for sh in mesh["shells"]:
        key = (round(sh["E"], 2), round(sh["nu"], 4), round(sh["t"], 5))
        st = shell_sec_cache.get(key)
        if st is None:
            st = sec_tag
            # 壳元截面质量密度置 0.0：模态分析时已在节点集中质量 ops.mass(|Fd_z|/g) 中统一计入
            # 全部梁/墙自重与恒载附加质量，避免 ShellMITC4 与节点质量重复计入导致周期偏长。
            ops.section("ElasticMembranePlateSection", st, sh["E"], sh["nu"], sh["t"], 0.0)
            shell_sec_cache[key] = st
            sec_tag += 1
        n0, n1, n2, n3 = sh["nodes"]
        ops.element("ShellMITC4", el_tag, n0 + 1, n1 + 1, n2 + 1, n3 + 1, st)
        el_tag += 1

    # 准备全部基本工况
    from backend.faer_native_runner import _assemble_loads
    F_cases = _assemble_loads(mesh, snapshot, auto_sw=opts.get("autoSelfWeight", opts.get("autoSw", True)))
    case_ids = list(F_cases.keys())

    req_sys = str(opts.get("sparseSolver") or "Mumps")
    req_shell = str(opts.get("shellFormulation") or (snapshot.get("D") or {}).get("shellFormulation") or "allman_qm6").strip().lower()
    if req_shell != "mitc4":
        sys.stderr.write("[OpenSees] 提示：OpenSees 原生采用 ShellMITC4（用于基准对账与后续非线性/弹塑性分析），本次按原生 ShellMITC4 求解。\n")
        shell_note = "mitc4 (OpenSees 原生 ShellMITC4)"
    else:
        shell_note = "mitc4"
    ops.constraints("Transformation")
    chosen_num = _select_numberer(ops, str(opts.get("numberer") or "AMD"))
    chosen_sys, fallback_from = _select_sparse_system(ops, ndof, req_sys)
    sys_note = f"{chosen_sys} (由 {fallback_from} 回退)" if fallback_from else chosen_sys
    ops.test("NormDispIncr", 1e-8, 10)
    ops.algorithm("Linear")
    ops.integrator("LoadControl", 1.0)
    ops.analysis("Static")

    writer = ResultDBWriter(result_db_path)
    try:
        writer.set_meta("model_version", model_ver)
        writer.set_meta("engine", "opensees")
        writer.set_meta("shell_formulation", shell_note)
        writer.set_meta("solver_requested", req_sys)
        writer.set_meta("solver_fallback_from", fallback_from)
        writer.set_meta("solver_detail", f"{lib_kind} / system={sys_note} / numberer={chosen_num}")
        writer.set_meta("ndof", ndof)
        writer.set_meta("n_nodes", n_nodes)
        writer.set_meta("n_members", len(mesh["beams"]))
        writer.set_meta("n_shells", len(mesh["shells"]))

        writer.write_mesh_blob("nodes_xyz", "f32", n_nodes, 3, pack_f32(nodes_xyz.ravel()))
        writer.write_mesh_blob("node_ids", "i32", n_nodes, 1, pack_i32(mesh["node_ids"]))
        if len(mesh["beam_conn"]):
            writer.write_mesh_blob("beam_conn", "u32", len(mesh["beam_conn"]), 3, pack_u32(mesh["beam_conn"].ravel()))
        if len(mesh["shell_conn"]):
            writer.write_mesh_blob("shell_conn", "u32", len(mesh["shell_conn"]), 5, pack_u32(mesh["shell_conn"].ravel()))

        macro_member_ids = sorted({bm["member_id"] for bm in mesh["beams"]})
        mid_to_pos = {mid: idx for idx, mid in enumerate(macro_member_ids)}
        n_macro_m = len(macro_member_ids)
        case_summaries = {}

        for ci, cid in enumerate(case_ids):
            pct = 40 + int(35 * (ci + 1) / max(1, len(case_ids)))
            _write_status(status_file, "solving_static", pct, f"OpenSees ({chosen_sys}) 求解基本工况 {cid} ({ci+1}/{len(case_ids)})…")
            ops.reset()
            ops.remove("loadPattern", 1) if ci > 0 else None
            if ci == 0:
                ops.timeSeries("Linear", 1)
            ops.pattern("Plain", 1, 1)
            F = F_cases[cid]
            for ni in range(n_nodes):
                f6 = F[6 * ni:6 * ni + 6]
                if np.any(np.abs(f6) > 1e-12):
                    ops.load(ni + 1, *[float(v) for v in f6])
            rc = ops.analyze(1)
            if rc != 0:
                raise RuntimeError(f"OpenSees 工况 {cid} 求解失败 (rc={rc})")
            ops.reactions()
            u_full = np.zeros(ndof, dtype=np.float64)
            rx = ry = rz = 0.0
            for ni in range(n_nodes):
                u6 = ops.nodeDisp(ni + 1)
                u_full[6 * ni:6 * ni + 6] = u6[:6]
                if ni in mesh["fixed_dofs_map"]:
                    r6 = ops.nodeReaction(ni + 1)
                    rx += float(r6[0])
                    ry += float(r6[1])
                    rz += float(r6[2])
            disp_3 = u_full.reshape(n_nodes, 6)
            max_disp = float(np.max(np.linalg.norm(disp_3[:, :3], axis=1))) if n_nodes > 0 else 0.0
            writer.write_case_disp(cid, n_nodes, pack_f32(u_full), max_disp, rx, ry, rz)

            m_forces = np.zeros((n_macro_m, 12), dtype=np.float32)
            for et, bm in beam_el_tags:
                fl = ops.eleResponse(et, "localForce")
                if fl and len(fl) >= 12:
                    pos = mid_to_pos[bm["member_id"]]
                    if bm["sub_idx"] == 0:
                        m_forces[pos, :6] = fl[:6]
                    if bm["sub_idx"] == bm["n_subs"] - 1:
                        m_forces[pos, 6:12] = fl[6:12]
            writer.write_case_member_forces(cid, macro_member_ids, pack_f32(m_forces.ravel()))
            case_summaries[cid] = {"maxDispMm": round(max_disp * 1000.0, 3), "rx": round(rx, 2), "ry": round(ry, 2), "rz": round(rz, 2)}

        # 模态求解：大模型严禁走 -fullGenLapack
        n_modes = int(opts.get("numModes") or opts.get("nEigen") or 0)
        modes_summary = []
        if n_modes > 0:
            _write_status(status_file, "solving_modes", 85, f"OpenSees 稀疏模态求解前 {n_modes} 阶…")
            if "D" in F_cases:
                Fd = F_cases["D"]
                for ni in range(n_nodes):
                    m_val = abs(float(Fd[6 * ni + 2])) / 9.80665
                    if m_val > 1e-9:
                        ops.mass(ni + 1, m_val, m_val, m_val, 1e-6, 1e-6, 1e-6)
            if ndof < 3000:
                try:
                    raw_eigs = ops.eigen("-fullGenLapack", n_modes)
                except Exception:
                    raw_eigs = ops.eigen(n_modes)
            else:
                raw_eigs = ops.eigen(n_modes)
            if isinstance(raw_eigs, (int, float)):
                raw_eigs = [float(raw_eigs)]
            for mi, lam in enumerate(raw_eigs, start=1):
                if lam <= 1e-6:
                    continue
                freq = math.sqrt(lam) / (2.0 * math.pi)
                period = 1.0 / freq
                phi = np.zeros(ndof, dtype=np.float64)
                for ni in range(n_nodes):
                    ev = ops.nodeEigenvector(ni + 1, mi)
                    if ev:
                        phi[6 * ni:6 * ni + min(6, len(ev))] = ev[:6]
                writer.write_mode(mi, period, freq, 0.0, 0.0, 0.0, n_nodes, pack_f32(phi))
                modes_summary.append({"mode": mi, "T": round(period, 4), "freq": round(freq, 4)})

        elapsed = time.perf_counter() - t0
        writer.set_meta("elapsed_sec", round(elapsed, 3))
        writer.set_summary("overall", {
            "engine": "opensees",
            "solverRequested": req_sys,
            "solverFallbackFrom": fallback_from,
            "solverDetail": sys_note,
            "ndof": ndof, "elapsedSec": round(elapsed, 3),
            "cases": case_summaries, "modes": modes_summary,
        })
        writer.commit_and_publish()
        _write_status(status_file, "done", 100, f"OpenSees ({sys_note}) 求解完成 ({elapsed:.2f}s)")
    except Exception:
        writer.abort()
        raise


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-db", required=True)
    ap.add_argument("--result-db", required=True)
    ap.add_argument("--status-file", default="")
    ap.add_argument("--opts-json", default="{}")
    args = ap.parse_args()
    opts = json.loads(args.opts_json or "{}")
    try:
        run_opensees_job(args.model_db, args.result_db, args.status_file, opts)
    except Exception as ex:
        _write_status(args.status_file, "error", 0, f"OpenSees 求解失败: {ex}", error=str(ex))
        sys.stderr.write(f"ERROR: {ex}\n")
        sys.exit(1)


if __name__ == "__main__":
    main()
