#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab xara/OpenSees 本地桥接服务（仅标准库，无第三方依赖）。

启动：
    python xara_server.py [--port 8007] [--dir .]

作用：
  1. 提供 HTTP 桥：接收浏览器（xara.js）POST 来的 xara 脚本，调用本机
     Python + xara 执行 OpenSees 运算，把结果 JSON 回传给页面做后处理；
  2. 顺带静态托管本目录（用 http://127.0.0.1:8007/index.html 打开页面，
     可避免 file:// 页面的 fetch 限制）；
  3. 示例文件中转（GET /api/file?path=example/xxx）：file:// 方式打开页面时
     fetch 不可用，前端自动经本接口读取 example/ 下的示例文件。

前置：pip install xara   （https://github.com/peer-open-source/xara）

接口：
  GET  /api/health    -> {"ok": true, "xara": "<版本或null>", ...}
  GET  /api/file?path=example/foo.json -> {"ok": true, "path": ..., "text": "..."}
       （仅允许 example/ 目录下的文本文件，防目录穿越，单文件上限 2MB）
  POST /api/analyze   {"script": "<xara.py文本>"} ->
       {"ok": true, "results": {...}, "stdout": "...", "stderr": "..."}
       {"ok": false, "error": "...", "stdout": "...", "stderr": "..."}
"""
import argparse
import base64
import functools
import http.server
import json
import os
import socketserver
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit, parse_qs
import sqlite3
import time as _time

try:
    from backend.db_schema import ModelDB, ResultDBReader, compare_result_dbs
    from backend.job_manager import JobManager, get_host_memory_mb
    from backend.nl_store import NLResultReader, seed_precomputed_demos
    _BACKEND_V2_OK = True
except Exception:
    _BACKEND_V2_OK = False

_JOB_MGR = None


def _get_job_mgr():
    global _JOB_MGR
    if _JOB_MGR is None and _BACKEND_V2_OK:
        _JOB_MGR = JobManager(os.getcwd())
    return _JOB_MGR


def _native_faer_ready():
    bin_dir = os.path.join(os.getcwd(), "backend", "bin")
    for fn in ("framelab_faer_native.dll", "libframelab_faer_native.so", "libframelab_faer_native.dylib"):
        if os.path.isfile(os.path.join(bin_dir, fn)):
            return True
    return False

BEGIN = "FRAMELAB_JSON_BEGIN"
END = "FRAMELAB_JSON_END"
MAX_BODY = 20 * 1024 * 1024
MAX_PROJECT_BODY = 200 * 1024 * 1024


def _projects_root():
    return os.path.realpath(os.path.join(os.getcwd(), "projects"))


def _sanitize_project_name(raw):
    if not isinstance(raw, str):
        return ""
    s = raw.strip()
    if s.lower().endswith(".json"):
        s = s[:-5]
    # 拒绝路径分隔与控制字符
    bad = '<>:"/\\|?*'
    s = "".join("_" if (ch in bad or ord(ch) < 32) else ch for ch in s).strip(" .")
    if not s or s in (".", "..") or len(s) > 100:
        return ""
    return s


def _safe_rel_result_path(rel):
    if not isinstance(rel, str) or not rel or len(rel) > 200:
        return None
    norm = rel.replace("\\", "/").lstrip("/")
    if norm != rel.replace("\\", "/") or norm.startswith("/"):
        return None
    parts = norm.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return None
    if not norm.lower().endswith(".json"):
        return None
    return norm


def run_script(script_text, timeout=300):
    """执行 xara 脚本， 추출 FRAMELAB_JSON 结果块。"""
    with tempfile.TemporaryDirectory(prefix="framelab_xara_") as td:
        fp = os.path.join(td, "model.py")
        with open(fp, "w", encoding="utf-8") as f:
            f.write(script_text)
        try:
            p = subprocess.run(
                [sys.executable, fp],
                cwd=td, capture_output=True, text=True, timeout=timeout,
            )
        except subprocess.TimeoutExpired:
            return {"ok": False, "error": "xara 执行超时（>%ss）" % timeout,
                    "stdout": "", "stderr": ""}
        out, err = p.stdout or "", p.stderr or ""
        i, j = out.find(BEGIN), out.find(END)
        if i < 0 or j < 0 or j < i:
            return {"ok": False, "error": "脚本未输出结果块（returncode=%s）" % p.returncode,
                    "stdout": out[-4000:], "stderr": err[-4000:]}
        try:
            results = json.loads(out[i + len(BEGIN):j].strip())
        except Exception as ex:
            return {"ok": False, "error": "结果 JSON 解析失败：%s" % ex,
                    "stdout": out[-4000:], "stderr": err[-4000:]}
        if not isinstance(results, dict) or not results.get("ok"):
            return {"ok": False,
                    "error": "xara 求解失败：%s" % ((results or {}).get("error") or "analyze != 0"),
                    "results": results, "stdout": out[-4000:], "stderr": err[-4000:]}
        return {"ok": True, "results": results,
                "stdout": out[-4000:], "stderr": err[-4000:]}


_OPENSEES_PROBE_CACHE = None


def _probe_opensees_info():
    """在独立子进程中探测一次 OpenSees 可用稀疏求解器并缓存结果（避免主进程加载 Tcl DLL）。"""
    global _OPENSEES_PROBE_CACHE
    if _OPENSEES_PROBE_CACHE is not None:
        return _OPENSEES_PROBE_CACHE
    if not _BACKEND_V2_OK:
        _OPENSEES_PROBE_CACHE = {"ok": False, "lib": None, "solvers": {}, "mumps_ready": False}
        return _OPENSEES_PROBE_CACHE
    try:
        p = subprocess.run(
            [sys.executable, "-c", "import json; from backend.opensees_runner import probe_available_solvers; print(json.dumps(probe_available_solvers()))"],
            cwd=os.getcwd(), capture_output=True, text=True, timeout=15,
        )
        lines = (p.stdout or "").strip().splitlines()
        if p.returncode == 0 and lines:
            _OPENSEES_PROBE_CACHE = json.loads(lines[-1])
        else:
            _OPENSEES_PROBE_CACHE = {"ok": False, "lib": None, "solvers": {}, "mumps_ready": False}
    except Exception:
        _OPENSEES_PROBE_CACHE = {"ok": False, "lib": None, "solvers": {}, "mumps_ready": False}
    return _OPENSEES_PROBE_CACHE


def xara_version():
    try:
        import importlib.metadata as md
        return md.version("xara")
    except Exception:
        return None


class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = "FrameLabXaraBridge/1.0"

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def end_headers(self):
        # 避免浏览器强缓存本地静态 JS / Worker 脚本导致更新后仍运行旧算法
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        parts = urlsplit(self.path)
        if parts.path == "/api/health":
            xv = xara_version()
            ops_info = _probe_opensees_info() if xv is not None else {"ok": False, "solvers": {}, "mumps_ready": False}
            tot_mb, avail_mb = get_host_memory_mb() if _BACKEND_V2_OK else (0.0, 0.0)
            return self._json({"ok": True, "xara": xv,
                               "xara_ready": xv is not None,
                               "opensees_mumps_ready": bool(ops_info.get("mumps_ready")),
                               "opensees_solvers": ops_info.get("solvers") or {},
                               "native_faer_ready": _native_faer_ready(),
                               "db_api": _BACKEND_V2_OK,
                               "jobs_api": _BACKEND_V2_OK,
                               "sqlite_version": sqlite3.sqlite_version,
                               "host_ram_mb": round(tot_mb, 1),
                               "host_ram_avail_mb": round(avail_mb, 1),
                               "python": sys.version.split()[0],
                               "projects_api": True,
                               "projects_dir": _projects_root()})
        if parts.path == "/api/file":
            return self._serve_example_file(parse_qs(parts.query).get("path", [""])[0])
        if parts.path == "/api/projects":
            return self._list_projects()
        if parts.path == "/api/project/load":
            return self._load_project(parse_qs(parts.query).get("name", [""])[0])
        if _BACKEND_V2_OK and parts.path == "/api/db/model/load":
            return self._db_load_model(parse_qs(parts.query).get("name", [""])[0])
        if _BACKEND_V2_OK and parts.path == "/api/db/result/summary":
            return self._db_result_summary(parse_qs(parts.query).get("name", [""])[0])
        if _BACKEND_V2_OK and parts.path == "/api/db/result/blob":
            q = parse_qs(parts.query)
            return self._db_result_blob(
                q.get("name", [""])[0],
                q.get("kind", [""])[0],
                q.get("case", [""])[0],
                q.get("story", [""])[0],
                int(q.get("mode", ["0"])[0] or 0),
            )
        if _BACKEND_V2_OK and parts.path == "/api/db/result/compare":
            q = parse_qs(parts.query)
            return self._db_result_compare(q.get("name", [""])[0], q.get("other", [""])[0])
        if _BACKEND_V2_OK and parts.path == "/api/db/result/nl/cases":
            q = parse_qs(parts.query)
            return self._db_result_nl_cases(q.get("name", [""])[0])
        if _BACKEND_V2_OK and parts.path == "/api/db/result/nl/scalars":
            q = parse_qs(parts.query)
            return self._db_result_nl_scalars(q.get("name", [""])[0], q.get("case", [""])[0])
        if _BACKEND_V2_OK and parts.path == "/api/db/result/nl/frame":
            q = parse_qs(parts.query)
            return self._db_result_nl_frame(
                q.get("name", [""])[0], q.get("case", [""])[0], int(q.get("step", ["0"])[0] or 0)
            )
        if _BACKEND_V2_OK and parts.path == "/api/db/result/nl/envelope":
            q = parse_qs(parts.query)
            return self._db_result_nl_envelope(q.get("name", [""])[0], q.get("case", [""])[0])
        if _BACKEND_V2_OK and parts.path == "/api/db/result/nl/v2":
            q = parse_qs(parts.query)
            return self._db_result_nl_v2(q.get("name", [""])[0], q.get("case", [""])[0])
        if _BACKEND_V2_OK and parts.path.startswith("/api/jobs/"):
            sub = parts.path[len("/api/jobs/"):].strip("/")
            if sub.endswith("/events"):
                return self._job_events_sse(sub[:-len("/events")].strip("/"))
            return self._job_status(sub)
        return super().do_GET()

    def _db_result_nl_cases(self, raw_name):
        name, _, result_db = self._project_db_paths(raw_name)
        if not name or not result_db:
            return self._json({"ok": True, "cases": []})
        data_dir = os.path.join(os.getcwd(), "data")
        if not os.path.isfile(result_db):
            try:
                seed_precomputed_demos(result_db, data_dir)
            except Exception:
                pass
        if not os.path.isfile(result_db):
            return self._json({"ok": True, "cases": []})
        cases = NLResultReader(result_db).list_cases()
        if not cases:
            try:
                if seed_precomputed_demos(result_db, data_dir):
                    cases = NLResultReader(result_db).list_cases()
            except Exception:
                pass
        return self._json({"ok": True, "project": name, "cases": cases})

    def _db_result_nl_scalars(self, raw_name, case_id):
        name, _, result_db = self._project_db_paths(raw_name)
        if not name or not result_db or not os.path.isfile(result_db):
            return self._json({"ok": False, "error": "result.db 不存在"}, 404)
        rows = NLResultReader(result_db).get_scalars(case_id)
        return self._json({"ok": True, "project": name, "caseId": case_id, "steps": rows})

    def _db_result_nl_frame(self, raw_name, case_id, step_no):
        name, _, result_db = self._project_db_paths(raw_name)
        if not name or not result_db or not os.path.isfile(result_db):
            return self._json({"ok": False, "error": "result.db 不存在"}, 404)
        fr = NLResultReader(result_db).get_frame(case_id, step_no)
        if not fr:
            return self._json({"ok": False, "error": f"未找到步号 {step_no}"}, 404)
        return self._json({
            "ok": True,
            "caseId": fr["caseId"],
            "step": fr["step"],
            "time": fr["time"],
            "nNodes": fr["nNodes"],
            "dispStride": fr["dispStride"],
            "dispB64": base64.b64encode(fr["disp"]).decode("ascii") if fr["disp"] else "",
            "elemB64": base64.b64encode(fr["elem"]).decode("ascii") if fr["elem"] else "",
            "cracksB64": base64.b64encode(fr["cracks"]).decode("ascii") if fr["cracks"] else "",
            "meta": fr["meta"],
        })

    def _db_result_nl_envelope(self, raw_name, case_id):
        name, _, result_db = self._project_db_paths(raw_name)
        if not name or not result_db or not os.path.isfile(result_db):
            return self._json({"ok": False, "error": "result.db 不存在"}, 404)
        env = NLResultReader(result_db).get_envelope(case_id)
        if not env:
            return self._json({"ok": False, "error": "未找到包络结果"}, 404)
        return self._json({"ok": True, "caseId": env["caseId"], "summary": env["summary"]})

    def _db_result_nl_v2(self, raw_name, case_id):
        name, _, result_db = self._project_db_paths(raw_name)
        if not name or not result_db or not os.path.isfile(result_db):
            return self._json({"ok": False, "error": "result.db 不存在"}, 404)
        ds = NLResultReader(result_db).export_v2_dataset(case_id)
        if not ds:
            return self._json({"ok": False, "error": f"未找到非线性工况 {case_id}"}, 404)
        return self._json({"ok": True, "project": name, "dataset": ds})

    def _project_db_paths(self, raw_name):
        name = _sanitize_project_name(raw_name)
        if not name:
            return None, None, None
        proj_dir = os.path.realpath(os.path.join(_projects_root(), name))
        if not proj_dir.startswith(_projects_root() + os.sep):
            return None, None, None
        return name, os.path.join(proj_dir, "model.db"), os.path.join(proj_dir, "result.db")

    def _db_load_model(self, raw_name):
        name, mdb_path, _ = self._project_db_paths(raw_name)
        if not name:
            return self._json({"ok": False, "error": "非法工程名"}, 400)
        loaded = ModelDB(mdb_path).load_project()
        if not loaded:
            return self._json({"ok": False, "error": "model.db 不存在"}, 404)
        return self._json({"ok": True, "name": name, **loaded})

    def _db_result_summary(self, raw_name):
        name, _, rdb_path = self._project_db_paths(raw_name)
        if not name:
            return self._json({"ok": False, "error": "非法工程名"}, 400)
        bundle = ResultDBReader(rdb_path).get_summary_bundle()
        if not bundle:
            return self._json({"ok": False, "error": "result.db 不存在"}, 404)
        return self._json(bundle)

    def _db_result_blob(self, raw_name, kind, case_id, story_id, mode_no):
        name, _, rdb_path = self._project_db_paths(raw_name)
        if not name:
            return self._json({"ok": False, "error": "非法工程名"}, 400)
        res = ResultDBReader(rdb_path).get_blob(kind, case_id=case_id, story_id=story_id, mode_no=mode_no)
        if not res:
            return self._json({"ok": False, "error": "切片不存在"}, 404)
        blob, hdrs = res
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(blob)))
        for hk, hv in hdrs.items():
            self.send_header(hk, hv)
        self.send_header("Access-Control-Expose-Headers", ", ".join(hdrs.keys()))
        self.end_headers()
        self.wfile.write(blob)

    def _db_result_compare(self, name_a, name_b):
        na, _, ra = self._project_db_paths(name_a)
        nb, _, rb = self._project_db_paths(name_b)
        if not na or not nb:
            return self._json({"ok": False, "error": "非法工程名"}, 400)
        return self._json(compare_result_dbs(ra, rb))

    def _job_status(self, job_id):
        mgr = _get_job_mgr()
        rec = mgr.get_job(job_id) if mgr else None
        if not rec:
            return self._json({"ok": False, "error": "job not found"}, 404)
        return self._json({"ok": True, **rec})

    def _job_events_sse(self, job_id):
        mgr = _get_job_mgr()
        if not mgr or not mgr.get_job(job_id):
            return self._json({"ok": False, "error": "job not found"}, 404)
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            while True:
                rec = mgr.get_job(job_id)
                if not rec:
                    break
                msg = ("data: " + json.dumps(rec, ensure_ascii=False) + "\n\n").encode("utf-8")
                self.wfile.write(msg)
                self.wfile.flush()
                if rec.get("state") in ("completed", "failed", "cancelled"):
                    break
                _time.sleep(1.0)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def _list_projects(self):
        root = _projects_root()
        items = []
        if os.path.isdir(root):
            try:
                entries = sorted(os.listdir(root))
            except OSError as ex:
                return self._json({"ok": False, "error": "读取目录失败：%s" % ex}, 500)
            for fn in entries:
                if not fn.lower().endswith(".json") or fn.lower() == "manifest.json":
                    continue
                fp = os.path.join(root, fn)
                if not os.path.isfile(fp):
                    continue
                name = fn[:-5]
                res_dir = os.path.join(root, name)
                mf_path = os.path.join(res_dir, "manifest.json")
                has_results = False
                saved_at = None
                modules = []
                if os.path.isfile(mf_path):
                    try:
                        with open(mf_path, "r", encoding="utf-8") as mf:
                            mobj = json.load(mf)
                        if isinstance(mobj, dict) and mobj.get("app") == "FrameLabResults":
                            has_results = True
                            saved_at = mobj.get("savedAt")
                            mods = mobj.get("modules") or {}
                            st = mods.get("static") or {}
                            if st.get("cases") or st.get("hasXara"):
                                modules.append("static")
                            if mods.get("spectrum"):
                                modules.append("spectrum")
                            if mods.get("design"):
                                modules.append("design")
                            if mods.get("overall"):
                                modules.append("overall")
                    except Exception:
                        pass
                try:
                    st_info = os.stat(fp)
                    size = st_info.st_size
                    if not saved_at:
                        import datetime
                        saved_at = datetime.datetime.fromtimestamp(
                            st_info.st_mtime, datetime.timezone.utc
                        ).isoformat()
                except OSError:
                    size = 0
                items.append({
                    "name": name,
                    "jsonFileName": fn,
                    "jsonPath": fp,
                    "resultsDir": res_dir if has_results else None,
                    "hasResults": has_results,
                    "savedAt": saved_at,
                    "size": size,
                    "modules": modules,
                })
        items.sort(key=lambda x: (0 if x["hasResults"] else 1, x.get("savedAt") or ""), reverse=False)
        items.sort(key=lambda x: x.get("savedAt") or "", reverse=True)
        return self._json({"ok": True, "projectsDir": root, "projects": items})

    def _load_project(self, raw_name):
        name = _sanitize_project_name(raw_name)
        if not name:
            return self._json({"ok": False, "error": "非法的工程名称"}, 400)
        root = _projects_root()
        fp = os.path.realpath(os.path.join(root, name + ".json"))
        if not fp.startswith(root + os.sep) or not os.path.isfile(fp):
            return self._json({"ok": False, "error": "工程文件不存在：%s.json" % name}, 404)
        try:
            with open(fp, "r", encoding="utf-8") as f:
                main_text = f.read()
        except (OSError, UnicodeDecodeError) as ex:
            return self._json({"ok": False, "error": "读取主模型失败：%s" % ex}, 500)
        res_files = {}
        res_dir = os.path.realpath(os.path.join(root, name))
        if res_dir.startswith(root + os.sep) and os.path.isdir(res_dir):
            for dirpath, _dirnames, filenames in os.walk(res_dir):
                for fn in filenames:
                    if not fn.lower().endswith(".json"):
                        continue
                    full = os.path.join(dirpath, fn)
                    rel = os.path.relpath(full, res_dir).replace("\\", "/")
                    try:
                        with open(full, "r", encoding="utf-8") as rf:
                            res_files[rel] = rf.read()
                    except (OSError, UnicodeDecodeError):
                        pass
        return self._json({
            "ok": True,
            "name": name,
            "jsonPath": fp,
            "resultsDir": res_dir if res_files else None,
            "mainText": main_text,
            "resultFiles": res_files if res_files else None,
        })

    def _save_project(self, data):
        name = _sanitize_project_name(data.get("name"))
        if not name:
            return self._json({"ok": False, "error": "工程名称为空或包含非法字符"}, 400)
        main_text = data.get("mainText")
        if not isinstance(main_text, str) or not main_text.strip():
            return self._json({"ok": False, "error": "缺少 mainText 内容"}, 400)
        result_files = data.get("resultFiles") or {}
        if not isinstance(result_files, dict):
            return self._json({"ok": False, "error": "resultFiles 必须为对象"}, 400)
        root = _projects_root()
        os.makedirs(root, exist_ok=True)
        fp = os.path.realpath(os.path.join(root, name + ".json"))
        if not fp.startswith(root + os.sep):
            return self._json({"ok": False, "error": "非法工程路径"}, 403)
        try:
            with open(fp, "w", encoding="utf-8") as f:
                f.write(main_text)
        except OSError as ex:
            return self._json({"ok": False, "error": "写入主模型失败：%s" % ex}, 500)

        res_dir = os.path.realpath(os.path.join(root, name))
        if not res_dir.startswith(root + os.sep):
            return self._json({"ok": False, "error": "非法结果目录"}, 403)
        written = 0
        expected = set()
        if result_files:
            os.makedirs(res_dir, exist_ok=True)
            for rel_raw, content in result_files.items():
                rel = _safe_rel_result_path(rel_raw)
                if not rel or not isinstance(content, str):
                    continue
                dst = os.path.realpath(os.path.join(res_dir, rel))
                if not dst.startswith(res_dir + os.sep):
                    continue
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                try:
                    with open(dst, "w", encoding="utf-8") as rf:
                        rf.write(content)
                    expected.add(rel)
                    written += 1
                except OSError as ex:
                    return self._json({"ok": False, "error": "写入结果文件失败(%s)：%s" % (rel, ex)}, 500)
            # 清理同名结果目录中已过期的旧 JSON
            for dirpath, _dirnames, filenames in os.walk(res_dir):
                for fn in filenames:
                    if not fn.lower().endswith(".json"):
                        continue
                    full = os.path.join(dirpath, fn)
                    rel = os.path.relpath(full, res_dir).replace("\\", "/")
                    if rel not in expected:
                        try:
                            os.remove(full)
                        except OSError:
                            pass
        return self._json({
            "ok": True,
            "name": name,
            "jsonPath": fp,
            "resultsDir": res_dir if written else None,
            "fileCount": written,
        })

    def _serve_example_file(self, rel):
        """示例文件中转：仅允许 <dir>/example/ 下的文本文件（防目录穿越）。"""
        base = os.path.realpath(os.path.join(os.getcwd(), "example"))
        if not isinstance(rel, str) or not rel:
            return self._json({"ok": False, "error": "缺少 path 参数"}, 400)
        # 仅接受 example/ 开头的相对路径，拒绝绝对路径与 ..
        norm = rel.replace("\\", "/").lstrip("/")
        if norm != rel.replace("\\", "/") or norm.startswith("/") or ".." in norm.split("/"):
            return self._json({"ok": False, "error": "非法路径"}, 403)
        if not norm.startswith("example/"):
            return self._json({"ok": False, "error": "仅允许读取 example/ 目录下的文件"}, 403)
        if len(norm) > 200:
            return self._json({"ok": False, "error": "路径过长"}, 400)
        fp = os.path.realpath(os.path.join(os.getcwd(), norm))
        if not (fp == base or fp.startswith(base + os.sep)) or not os.path.isfile(fp):
            return self._json({"ok": False, "error": "文件不存在"}, 404)
        if os.path.getsize(fp) > 2 * 1024 * 1024:
            return self._json({"ok": False, "error": "文件过大（>2MB）"}, 413)
        try:
            with open(fp, "r", encoding="utf-8") as f:
                text = f.read()
        except (OSError, UnicodeDecodeError) as ex:
            return self._json({"ok": False, "error": "读取失败：%s" % ex}, 500)
        return self._json({"ok": True, "path": norm, "text": text})

    def do_POST(self):
        path = self.path.split("?")[0]
        if _BACKEND_V2_OK and path.startswith("/api/jobs/") and path.endswith("/cancel"):
            jid = path[len("/api/jobs/"):-len("/cancel")].strip("/")
            return self._json(_get_job_mgr().cancel_job(jid))
        allowed = ("/api/analyze", "/api/project/save", "/api/db/model/save", "/api/jobs")
        if path not in allowed:
            return self._json({"ok": False, "error": "unknown endpoint"}, 404)
        max_len = MAX_PROJECT_BODY if path in ("/api/project/save", "/api/db/model/save", "/api/jobs") else MAX_BODY
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0 or n > max_len:
            return self._json({"ok": False, "error": "请求体长度非法"}, 400)
        try:
            data = json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception as ex:
            return self._json({"ok": False, "error": "JSON 解析失败：%s" % ex}, 400)
        if path == "/api/project/save":
            return self._save_project(data)
        if _BACKEND_V2_OK and path == "/api/db/model/save":
            name, mdb_path, _ = self._project_db_paths(data.get("name"))
            if not name or not isinstance(data.get("snapshot"), dict):
                return self._json({"ok": False, "error": "缺少工程名或 snapshot"}, 400)
            return self._json(ModelDB(mdb_path).save_project(data["snapshot"]))
        if _BACKEND_V2_OK and path == "/api/jobs":
            name, mdb_path, rdb_path = self._project_db_paths(data.get("project") or data.get("name") or "default_job")
            if not name:
                return self._json({"ok": False, "error": "非法工程名"}, 400)
            mver = None
            if isinstance(data.get("snapshot"), dict):
                sv = ModelDB(mdb_path).save_project(data["snapshot"])
                mver = sv.get("model_version")
            if not os.path.isfile(mdb_path):
                return self._json({"ok": False, "error": "model.db 不存在，请先保存或附带 snapshot"}, 400)
            eng = str(data.get("engine") or "opensees")
            started = _get_job_mgr().start_job(name, mdb_path, rdb_path, engine=eng, opts=data.get("opts") or {})
            if mver:
                started["model_version"] = mver
            return self._json(started)
        script = data.get("script") or ""
        timeout = data.get("timeout") or 300
        if not isinstance(script, str) or "xara" not in script:
            return self._json({"ok": False, "error": "缺少 script 字段"}, 400)
        try:
            timeout = max(5, min(1800, int(timeout)))
        except (TypeError, ValueError):
            timeout = 300
        self._json(run_script(script, timeout=timeout))


def main(argv=None):
    ap = argparse.ArgumentParser(description="FrameLab xara bridge server")
    ap.add_argument("--port", type=int, default=8007)
    ap.add_argument("--dir", default=os.path.dirname(os.path.abspath(__file__)))
    args = ap.parse_args(argv)
    os.chdir(args.dir)
    socketserver.TCPServer.allow_reuse_address = True
    handler = functools.partial(Handler, directory=args.dir)
    with socketserver.ThreadingTCPServer(("127.0.0.1", args.port), handler) as httpd:
        print("FrameLab xara bridge on http://127.0.0.1:%d/" % args.port)
        print("  page  : http://127.0.0.1:%d/index.html" % args.port)
        print("  health: http://127.0.0.1:%d/api/health" % args.port)
        print("  xara  : %s" % (xara_version() or "NOT INSTALLED (pip install xara)"))
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
