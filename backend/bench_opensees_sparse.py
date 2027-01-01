#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab 阶段 0：Windows / Linux OpenSees (xara / openseespy) 稀疏求解器横向实测工具。

用途：
  在目标机器上实测本机 OpenSees 实际编译内置的稀疏求解器（Mumps / UmfPack / SuperLU / ProfileSPD / BandGeneral）
  与重排器（RCM / AMD）及稀疏特征值 eigen(N_EIG) 的真实耗时、峰值内存与可用性，
  避免纸面猜测，直接锁定大模型默认求解器组合。

用法：
  python backend/bench_opensees_sparse.py --stories 10 --towers 1
  python backend/bench_opensees_sparse.py --stories 33 --towers 5   # 46万自由度大底盘5塔实测
"""
import argparse
import json
import os
import platform
import subprocess
import sys
import time


def _get_rss_mb() -> float:
    try:
        if sys.platform.startswith("linux"):
            with open("/proc/self/status", "r", encoding="utf-8") as f:
                for ln in f:
                    if ln.startswith("VmHWM:"):
                        return int(ln.split()[1]) / 1024.0
        elif sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", wintypes.DWORD),
                    ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            pmc = PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(pmc)
            h = ctypes.windll.kernel32.GetCurrentProcess()
            if ctypes.windll.psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
                return pmc.PeakWorkingSetSize / 1048576.0
    except Exception:
        pass
    return 0.0


def _import_opensees():
    if sys.platform == "win32":
        repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        for base in (sys.prefix, os.path.dirname(os.path.abspath(sys.prefix)), os.path.join(repo_root, ".venv")):
            for sub in (os.path.join(base, "Library", "bin"), os.path.join(base, "bin")):
                if os.path.isdir(sub):
                    if sub not in os.environ.get("PATH", ""):
                        os.environ["PATH"] = sub + os.pathsep + os.environ.get("PATH", "")
                    try:
                        os.add_dll_directory(sub)
                    except Exception:
                        pass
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


def run_single_solver_bench(solver_name: str, numberer: str, stories: int, towers: int, n_modes: int) -> dict:
    """在独立子进程中测试单一 (system, numberer) 组合，确保内存峰值和崩溃隔离。"""
    lib_kind, mod = _import_opensees()
    if not mod:
        return {"solver": solver_name, "numberer": numberer, "ok": False, "error": "未安装 xara 或 openseespy"}

    t0 = time.perf_counter()
    try:
        if lib_kind == "xara":
            m = mod.Model(ndm=3, ndf=6)
            ops = m
        else:
            mod.wipe()
            mod.model("basic", "-ndm", 3, "-ndf", 6)
            ops = mod

        # 构建简化多塔 3D 框剪网格（每塔 4x3 跨，首层大底盘连通）
        nx, ny = 4, 3
        dx, dy, dz = 4.0, 4.0, 3.0
        gap_x = 12.0
        node_tag = 1
        tag_map = {}

        # 0 层支座 + 1..stories 层
        for iz in range(stories + 1):
            z = 0.0 if iz == 0 else (4.2 + (iz - 1) * dz)
            for it in range(towers):
                x0 = it * (nx * dx + gap_x)
                for ix in range(nx + 1):
                    for iy in range(ny + 1):
                        ops.node(node_tag, x0 + ix * dx, iy * dy, z)
                        if iz == 0:
                            ops.fix(node_tag, 1, 1, 1, 1, 1, 1)
                        else:
                            ops.mass(node_tag, 15.0, 15.0, 15.0, 1e-6, 1e-6, 1e-6)
                        tag_map[(it, iz, ix, iy)] = node_tag
                        node_tag += 1

        ops.geomTransf("Linear", 1, 1.0, 0.0, 0.0)
        ops.geomTransf("Linear", 2, 0.0, 0.0, 1.0)
        E, G = 3.25e7, 1.35e7
        el_tag = 1
        for iz in range(1, stories + 1):
            for it in range(towers):
                for ix in range(nx + 1):
                    for iy in range(ny + 1):
                        n_bot = tag_map[(it, iz - 1, ix, iy)]
                        n_top = tag_map[(it, iz, ix, iy)]
                        ops.element("elasticBeamColumn", el_tag, n_bot, n_top, 0.36, E, G, 0.02, 0.0108, 0.0108, 1)
                        el_tag += 1
                        if ix < nx:
                            n_r = tag_map[(it, iz, ix + 1, iy)]
                            ops.element("elasticBeamColumn", el_tag, n_top, n_r, 0.18, E, G, 0.005, 0.0054, 0.00135, 2)
                            el_tag += 1
                        if iy < ny:
                            n_u = tag_map[(it, iz, ix, iy + 1)]
                            ops.element("elasticBeamColumn", el_tag, n_top, n_u, 0.18, E, G, 0.005, 0.0054, 0.00135, 2)
                            el_tag += 1
                # 首层大底盘塔间连梁
                if iz == 1 and it < towers - 1:
                    for iy in range(ny + 1):
                        n_l = tag_map[(it, 1, nx, iy)]
                        n_r = tag_map[(it + 1, 1, 0, iy)]
                        ops.element("elasticBeamColumn", el_tag, n_l, n_r, 0.25, E, G, 0.008, 0.012, 0.003, 2)
                        el_tag += 1

        ops.timeSeries("Linear", 1)
        ops.pattern("Plain", 1, 1)
        for (it, iz, ix, iy), nt in tag_map.items():
            if iz > 0:
                ops.load(nt, 5.0, 0.0, -150.0, 0.0, 0.0, 0.0)

        t_build = time.perf_counter() - t0
        t_s0 = time.perf_counter()
        ops.constraints("Plain")
        ops.numberer(numberer)
        ops.system(solver_name)
        ops.test("NormDispIncr", 1e-8, 10)
        ops.algorithm("Linear")
        ops.integrator("LoadControl", 1.0)
        ops.analysis("Static")
        rc = ops.analyze(1)
        t_static = time.perf_counter() - t_s0
        if rc != 0:
            return {"solver": solver_name, "numberer": numberer, "ok": False, "error": f"analyze rc={rc}"}

        t_e0 = time.perf_counter()
        eigs = ops.eigen(n_modes) if n_modes > 0 else []
        t_eigen = time.perf_counter() - t_e0
        if isinstance(eigs, (int, float)):
            eigs = [eigs]
        t1 = (2.0 * 3.141592653589793 / (eigs[0] ** 0.5)) if eigs and eigs[0] > 0 else 0.0

        return {
            "solver": solver_name,
            "numberer": numberer,
            "ok": True,
            "lib": lib_kind,
            "ndof": (node_tag - 1) * 6,
            "build_sec": round(t_build, 3),
            "static_sec": round(t_static, 3),
            "eigen_sec": round(t_eigen, 3),
            "T1": round(t1, 4),
            "peak_rss_mb": round(_get_rss_mb(), 1),
        }
    except Exception as ex:
        return {"solver": solver_name, "numberer": numberer, "ok": False, "error": str(ex)}


def main():
    ap = argparse.ArgumentParser(description="Benchmark OpenSees sparse solvers on current OS")
    ap.add_argument("--stories", type=int, default=15)
    ap.add_argument("--towers", type=int, default=2)
    ap.add_argument("--modes", type=int, default=6)
    ap.add_argument("--single-solver", default="")
    ap.add_argument("--single-numberer", default="RCM")
    args = ap.parse_args()

    if args.single_solver:
        res = run_single_solver_bench(args.single_solver, args.single_numberer, args.stories, args.towers, args.modes)
        print(json.dumps(res, ensure_ascii=False))
        return

    print(f"OS={platform.system()} {platform.release()} | Python={sys.version.split()[0]} | stories={args.stories}, towers={args.towers}")
    candidates = [
        ("Mumps", "AMD"),
        ("Mumps", "RCM"),
        ("UmfPack", "AMD"),
        ("UmfPack", "RCM"),
        ("SuperLU", "RCM"),
        ("ProfileSPD", "RCM"),
        ("BandGeneral", "RCM"),
    ]
    results = []
    for solver_name, num_name in candidates:
        p = subprocess.run(
            [sys.executable, __file__, "--stories", str(args.stories), "--towers", str(args.towers),
             "--modes", str(args.modes), "--single-solver", solver_name, "--single-numberer", num_name],
            capture_output=True, text=True, timeout=300,
        )
        out = (p.stdout or "").strip().splitlines()
        if p.returncode == 0 and out:
            try:
                r = json.loads(out[-1])
            except Exception:
                r = {"solver": solver_name, "numberer": num_name, "ok": False, "error": out[-1]}
        else:
            r = {"solver": solver_name, "numberer": num_name, "ok": False, "error": (p.stderr or f"rc={p.returncode}")[-200:]}
        results.append(r)
        print(json.dumps(r, ensure_ascii=False))


if __name__ == "__main__":
    main()
