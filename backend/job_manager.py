#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab 阶段 2：异步子进程求解调度器 + 每秒动态监控（RSS/CPU/阶段心跳/内存熔断/一键强杀）。"""
import json
import os
import subprocess
import sys
import threading
import time
import uuid
from typing import Any, Dict, List, Optional, Tuple


def get_host_memory_mb() -> Tuple[float, float]:
    """返回 (总物理内存 MB, 当前可用内存 MB)。"""
    try:
        if sys.platform.startswith("linux"):
            meminfo = {}
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for ln in f:
                    parts = ln.split(":")
                    if len(parts) == 2:
                        meminfo[parts[0].strip()] = int(parts[1].strip().split()[0]) / 1024.0
            return meminfo.get("MemTotal", 0.0), meminfo.get("MemAvailable", 0.0)
        elif sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", wintypes.DWORD),
                    ("dwMemoryLoad", wintypes.DWORD),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            ms = MEMORYSTATUSEX()
            ms.dwLength = ctypes.sizeof(ms)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(ms)):
                return ms.ullTotalPhys / 1048576.0, ms.ullAvailPhys / 1048576.0
    except Exception:
        pass
    return 0.0, 0.0


def get_pid_rss_mb(pid: int) -> float:
    """读取指定子进程的实时常驻内存 RSS (MB)。"""
    try:
        if sys.platform.startswith("linux"):
            with open(f"/proc/{pid}/status", "r", encoding="utf-8") as f:
                for ln in f:
                    if ln.startswith("VmRSS:"):
                        return int(ln.split()[1]) / 1024.0
        elif sys.platform == "win32":
            import ctypes
            from ctypes import wintypes

            PROCESS_QUERY_INFORMATION = 0x0400
            PROCESS_VM_READ = 0x0010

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

            h = ctypes.windll.kernel32.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, False, pid)
            if h:
                try:
                    pmc = PROCESS_MEMORY_COUNTERS()
                    pmc.cb = ctypes.sizeof(pmc)
                    if ctypes.windll.psapi.GetProcessMemoryInfo(h, ctypes.byref(pmc), pmc.cb):
                        return pmc.WorkingSetSize / 1048576.0
                finally:
                    ctypes.windll.kernel32.CloseHandle(h)
    except Exception:
        pass
    return 0.0


class JobManager:
    """管理后端异步求解子进程，提供 1 秒心跳采集、内存熔断告警与随时强杀。"""

    def __init__(self, repo_root: str):
        self.repo_root = os.path.abspath(repo_root)
        self._lock = threading.Lock()
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._procs: Dict[str, subprocess.Popen] = {}

    def start_job(
        self,
        project_name: str,
        model_db_path: str,
        result_db_path: str,
        engine: str = "opensees",
        opts: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        job_id = uuid.uuid4().hex[:12]
        job_dir = os.path.dirname(os.path.abspath(result_db_path))
        os.makedirs(job_dir, exist_ok=True)
        status_file = os.path.join(job_dir, f".job_{job_id}_status.json")
        opts = opts or {}

        if engine == "faer_native":
            runner_script = os.path.join(self.repo_root, "backend", "faer_native_runner.py")
        elif engine == "opensees_nl":
            runner_script = os.path.join(self.repo_root, "backend", "opensees_nl_runner.py")
        else:
            runner_script = os.path.join(self.repo_root, "backend", "opensees_runner.py")

        cmd = [
            sys.executable,
            runner_script,
            "--model-db", os.path.abspath(model_db_path),
            "--result-db", os.path.abspath(result_db_path),
            "--status-file", status_file,
            "--opts-json", json.dumps(opts, ensure_ascii=False),
        ]

        now = time.time()
        job_rec = {
            "jobId": job_id,
            "project": project_name,
            "engine": engine,
            "state": "running",
            "stage": "starting",
            "progress": 0,
            "message": f"正在启动 {engine} 求解子进程…",
            "startedAt": now,
            "elapsedSec": 0.0,
            "rssMb": 0.0,
            "peakRssMb": 0.0,
            "hostRamTotalMb": 0.0,
            "hostRamUsedPct": 0.0,
            "memWarning": False,
            "error": None,
            "resultDb": os.path.abspath(result_db_path),
            "statusFile": status_file,
            "cancelled": False,
        }

        proc = subprocess.Popen(
            cmd,
            cwd=self.repo_root,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        with self._lock:
            self._jobs[job_id] = job_rec
            self._procs[job_id] = proc

        t = threading.Thread(target=self._monitor_loop, args=(job_id,), daemon=True)
        t.start()
        return {"ok": True, "jobId": job_id, "engine": engine}

    def _monitor_loop(self, job_id: str) -> None:
        while True:
            with self._lock:
                rec = self._jobs.get(job_id)
                proc = self._procs.get(job_id)
            if not rec or not proc:
                return

            elapsed = round(time.time() - rec["startedAt"], 1)
            rss = round(get_pid_rss_mb(proc.pid), 1)
            tot_mb, avail_mb = get_host_memory_mb()
            used_pct = round(((tot_mb - avail_mb) / tot_mb * 100.0), 1) if tot_mb > 0 else 0.0

            # 读取子进程写入的阶段进度文件（无数据库写锁竞争）
            st_data = None
            sf = rec["statusFile"]
            if os.path.isfile(sf):
                try:
                    with open(sf, "r", encoding="utf-8") as f:
                        st_data = json.load(f)
                except Exception:
                    pass

            rc = proc.poll()
            with self._lock:
                rec["elapsedSec"] = elapsed
                rec["rssMb"] = rss
                if rss > rec["peakRssMb"]:
                    rec["peakRssMb"] = rss
                rec["hostRamTotalMb"] = round(tot_mb, 1)
                rec["hostRamUsedPct"] = used_pct
                rec["memWarning"] = used_pct >= 85.0
                if isinstance(st_data, dict):
                    if st_data.get("stage"):
                        rec["stage"] = st_data["stage"]
                    if st_data.get("progress") is not None:
                        rec["progress"] = int(st_data["progress"])
                    if st_data.get("message"):
                        rec["message"] = str(st_data["message"])

                if rc is not None:
                    out_txt, err_txt = proc.communicate()
                    if rec["cancelled"]:
                        rec["state"] = "cancelled"
                        rec["message"] = "用户已中止求解"
                    elif rc == 0:
                        rec["state"] = "completed"
                        rec["progress"] = 100
                        rec["stage"] = "done"
                        rec["message"] = (st_data or {}).get("message") or f"求解完成 ({elapsed:.1f}s)"
                    else:
                        rec["state"] = "failed"
                        err_msg = (st_data or {}).get("error") or (err_txt or out_txt or f"exit code {rc}")[-600:]
                        rec["error"] = err_msg
                        rec["message"] = f"求解失败：{err_msg[:180]}"
                    self._procs.pop(job_id, None)
                    try:
                        if os.path.exists(sf):
                            os.remove(sf)
                    except OSError:
                        pass
                    return

            time.sleep(1.0)

    def get_job(self, job_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec:
                return None
            return {k: v for k, v in rec.items() if k != "statusFile"}

    def cancel_job(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            rec = self._jobs.get(job_id)
            proc = self._procs.get(job_id)
            if not rec:
                return {"ok": False, "error": "job not found"}
            rec["cancelled"] = True
        if proc and proc.poll() is None:
            try:
                proc.terminate()
                try:
                    proc.wait(timeout=3.0)
                except subprocess.TimeoutExpired:
                    proc.kill()
            except Exception:
                pass
        return {"ok": True, "jobId": job_id, "state": "cancelled"}
