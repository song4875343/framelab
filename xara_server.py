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
import functools
import http.server
import json
import os
import socketserver
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit, parse_qs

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
            return self._json({"ok": True, "xara": xv,
                               "xara_ready": xv is not None,
                               "python": sys.version.split()[0],
                               "projects_api": True,
                               "projects_dir": _projects_root()})
        if parts.path == "/api/file":
            return self._serve_example_file(parse_qs(parts.query).get("path", [""])[0])
        if parts.path == "/api/projects":
            return self._list_projects()
        if parts.path == "/api/project/load":
            return self._load_project(parse_qs(parts.query).get("name", [""])[0])
        return super().do_GET()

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
        if path not in ("/api/analyze", "/api/project/save"):
            return self._json({"ok": False, "error": "unknown endpoint"}, 404)
        max_len = MAX_PROJECT_BODY if path == "/api/project/save" else MAX_BODY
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