#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab 阶段 1：双库 SQLite (model.db + result.db) WAL + BLOB 存储规范与跨引擎对账工具。

设计要点（求解器无关契约）：
  1. 读写物理双库：model.db 存宏观工程模型，result.db 存计算结果，开启 WAL 模式与 busy_timeout，避免写锁冲突；
  2. 原子切换：后端写入 result.db.tmp，全部算完校验通过后 os.replace 覆盖 result.db，防中断脏库；
  3. 完整保留各基本工况原始内力与位移：所有海量数组按 Little-Endian Float32/Uint32/Int32 打包为 BLOB，
     HTTP 接口可直接透传给前端 TypedArray，零 JSON 膨胀且完全兼容现有荷载组合、PMM 与配筋模块。
"""
import hashlib
import json
import math
import os
import sqlite3
import struct
import time
from typing import Any, Dict, List, Optional, Tuple

SCHEMA_VERSION = 1


def _connect_rw(path: str) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    conn = sqlite3.connect(path, timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA busy_timeout=5000;")
    conn.execute("PRAGMA temp_store=MEMORY;")
    return conn


def _connect_ro(path: str) -> sqlite3.Connection:
    uri = "file:%s?mode=ro" % os.path.abspath(path).replace("\\", "/")
    conn = sqlite3.connect(uri, uri=True, timeout=30.0)
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


def compute_model_version(snapshot: Dict[str, Any]) -> str:
    """对影响刚度与荷载的核心宏观数据计算确定性 SHA-256 版本号（忽略视图/保存时间等易变 UI 字段）。"""
    d_raw = snapshot.get("D") or {}
    d_core = {
        k: d_raw.get(k)
        for k in ("dim", "NSUB", "AMESH", "HMAX", "modelMode", "overallCfg")
        if k in d_raw
    }
    payload = {
        "D": d_core,
        "model": snapshot.get("model") or {},
        "memMat": snapshot.get("memMat") or {},
        "memSec": snapshot.get("memSec") or {},
        "memStiff": snapshot.get("memStiff") or {},
        "memReleases": snapshot.get("memReleases") or {},
        "memEcc": snapshot.get("memEcc") or {},
        "memDiv": snapshot.get("memDiv") or {},
        "areaMat": snapshot.get("areaMat") or {},
        "areaSec": snapshot.get("areaSec") or {},
        "areaDiv": snapshot.get("areaDiv") or {},
        "loadCaseStore": snapshot.get("loadCaseStore") or {},
        "memLoads": snapshot.get("memLoads") or {},
        "nodeLoads": snapshot.get("nodeLoads") or {},
        "areaLoads": snapshot.get("areaLoads") or {},
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:24]


def pack_f32(values) -> bytes:
    if isinstance(values, (bytes, bytearray, memoryview)):
        return bytes(values)
    try:
        import numpy as np
        arr = np.asarray(values, dtype="<f4")
        return arr.tobytes()
    except Exception:
        return struct.pack("<%df" % len(values), *values)


def unpack_f32(blob: bytes) -> List[float]:
    n = len(blob) // 4
    if n == 0:
        return []
    return list(struct.unpack("<%df" % n, blob))


def pack_u32(values) -> bytes:
    if isinstance(values, (bytes, bytearray, memoryview)):
        return bytes(values)
    try:
        import numpy as np
        arr = np.asarray(values, dtype="<u4")
        return arr.tobytes()
    except Exception:
        return struct.pack("<%dI" % len(values), *values)


def pack_i32(values) -> bytes:
    if isinstance(values, (bytes, bytearray, memoryview)):
        return bytes(values)
    try:
        import numpy as np
        arr = np.asarray(values, dtype="<i4")
        return arr.tobytes()
    except Exception:
        return struct.pack("<%di" % len(values), *values)


class ModelDB:
    """宏观工程模型数据库（model.db，前端保存/求解提交写入，后端只读消费）。"""

    def __init__(self, path: str):
        self.path = os.path.abspath(path)

    def _init_schema(self, conn: sqlite3.Connection) -> None:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS project_snapshot (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                model_version TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                json_text TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS nodes (
                id INTEGER PRIMARY KEY,
                x REAL NOT NULL,
                y REAL NOT NULL,
                z REAL NOT NULL,
                bc_json TEXT
            );
            CREATE TABLE IF NOT EXISTS members (
                id INTEGER PRIMARY KEY,
                a INTEGER NOT NULL,
                b INTEGER NOT NULL,
                kind TEXT,
                sec_json TEXT,
                mat_json TEXT
            );
            CREATE TABLE IF NOT EXISTS areas (
                id INTEGER PRIMARY KEY,
                nodes_json TEXT NOT NULL,
                kind TEXT,
                sec_json TEXT,
                mat_json TEXT
            );
            CREATE TABLE IF NOT EXISTS load_cases (
                case_id TEXT PRIMARY KEY,
                name TEXT,
                kind TEXT,
                data_json TEXT NOT NULL
            );
            """
        )

    def save_project(self, snapshot: Dict[str, Any]) -> Dict[str, Any]:
        model_ver = compute_model_version(snapshot)
        now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        snap_text = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
        model = snapshot.get("model") or {}
        nodes = model.get("nodes") or []
        members = model.get("members") or []
        areas = model.get("areas") or []
        mem_mat = snapshot.get("memMat") or {}
        mem_sec = snapshot.get("memSec") or {}
        mem_kind = snapshot.get("memDesignKind") or {}
        area_mat = snapshot.get("areaMat") or {}
        area_sec = snapshot.get("areaSec") or {}
        lc_store = snapshot.get("loadCaseStore") or {}
        cases_dict = lc_store.get("cases") if isinstance(lc_store, dict) else {}
        if not isinstance(cases_dict, dict):
            cases_dict = {}

        conn = _connect_rw(self.path)
        try:
            self._init_schema(conn)
            with conn:
                conn.execute("REPLACE INTO meta(key, value) VALUES('schema_version', ?)", (str(SCHEMA_VERSION),))
                conn.execute("REPLACE INTO meta(key, value) VALUES('model_version', ?)", (model_ver,))
                conn.execute("REPLACE INTO meta(key, value) VALUES('updated_at', ?)", (now_iso,))
                conn.execute("REPLACE INTO meta(key, value) VALUES('node_count', ?)", (str(len(nodes)),))
                conn.execute("REPLACE INTO meta(key, value) VALUES('member_count', ?)", (str(len(members)),))
                conn.execute("REPLACE INTO meta(key, value) VALUES('area_count', ?)", (str(len(areas)),))
                conn.execute(
                    "REPLACE INTO project_snapshot(id, model_version, updated_at, json_text) VALUES(1, ?, ?, ?)",
                    (model_ver, now_iso, snap_text),
                )
                conn.execute("DELETE FROM nodes")
                conn.executemany(
                    "INSERT INTO nodes(id, x, y, z, bc_json) VALUES(?, ?, ?, ?, ?)",
                    [
                        (
                            int(n.get("id", i + 1)),
                            float(n.get("x", 0.0)),
                            float(n.get("y", 0.0)),
                            float(n.get("z", 0.0)),
                            json.dumps(n.get("bc") or {}, separators=(",", ":")),
                        )
                        for i, n in enumerate(nodes)
                    ],
                )
                conn.execute("DELETE FROM members")
                conn.executemany(
                    "INSERT INTO members(id, a, b, kind, sec_json, mat_json) VALUES(?, ?, ?, ?, ?, ?)",
                    [
                        (
                            int(m.get("id", i + 1)),
                            int(m.get("a", 0)),
                            int(m.get("b", 0)),
                            str(mem_kind.get(str(m.get("id", "")), m.get("kind") or "")),
                            json.dumps(mem_sec.get(str(m.get("id", ""))) or {}, separators=(",", ":")),
                            json.dumps(mem_mat.get(str(m.get("id", ""))) or {}, separators=(",", ":")),
                        )
                        for i, m in enumerate(members)
                    ],
                )
                conn.execute("DELETE FROM areas")
                conn.executemany(
                    "INSERT INTO areas(id, nodes_json, kind, sec_json, mat_json) VALUES(?, ?, ?, ?, ?)",
                    [
                        (
                            int(a.get("id", i + 1)),
                            json.dumps(a.get("nodes") or [], separators=(",", ":")),
                            str(a.get("kind") or "wall"),
                            json.dumps(area_sec.get(str(a.get("id", ""))) or {}, separators=(",", ":")),
                            json.dumps(area_mat.get(str(a.get("id", ""))) or {}, separators=(",", ":")),
                        )
                        for i, a in enumerate(areas)
                    ],
                )
                conn.execute("DELETE FROM load_cases")
                conn.executemany(
                    "INSERT INTO load_cases(case_id, name, kind, data_json) VALUES(?, ?, ?, ?)",
                    [
                        (
                            str(cid),
                            str((cobj or {}).get("name") or cid),
                            str((cobj or {}).get("kind") or ""),
                            json.dumps(cobj or {}, separators=(",", ":")),
                        )
                        for cid, cobj in cases_dict.items()
                    ],
                )
            return {
                "ok": True,
                "model_version": model_ver,
                "updated_at": now_iso,
                "nodes": len(nodes),
                "members": len(members),
                "areas": len(areas),
                "db_path": self.path,
            }
        finally:
            conn.close()

    def load_project(self) -> Optional[Dict[str, Any]]:
        if not os.path.isfile(self.path):
            return None
        conn = _connect_ro(self.path)
        try:
            row = conn.execute(
                "SELECT model_version, updated_at, json_text FROM project_snapshot WHERE id = 1"
            ).fetchone()
            if not row:
                return None
            return {
                "model_version": row[0],
                "updated_at": row[1],
                "snapshot": json.loads(row[2]),
            }
        finally:
            conn.close()


class ResultDBWriter:
    """原子写入结果库：先写入 result.db.tmp，全部算完后原子切换为 result.db。"""

    def __init__(self, final_path: str):
        self.final_path = os.path.abspath(final_path)
        self.tmp_path = self.final_path + ".tmp.%d" % os.getpid()
        if os.path.exists(self.tmp_path):
            try:
                os.remove(self.tmp_path)
            except OSError:
                pass
        self.conn = _connect_rw(self.tmp_path)
        self._init_schema()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS summary (
                key TEXT PRIMARY KEY,
                json_text TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS mesh_blobs (
                kind TEXT PRIMARY KEY,
                dtype TEXT NOT NULL,
                count INTEGER NOT NULL,
                stride INTEGER NOT NULL,
                data BLOB NOT NULL
            );
            CREATE TABLE IF NOT EXISTS case_disp_blobs (
                case_id TEXT PRIMARY KEY,
                n_nodes INTEGER NOT NULL,
                stride INTEGER NOT NULL,
                dtype TEXT NOT NULL,
                max_disp REAL NOT NULL,
                rx REAL NOT NULL,
                ry REAL NOT NULL,
                rz REAL NOT NULL,
                data BLOB NOT NULL
            );
            CREATE TABLE IF NOT EXISTS case_member_force_blobs (
                case_id TEXT PRIMARY KEY,
                n_members INTEGER NOT NULL,
                stride INTEGER NOT NULL,
                dtype TEXT NOT NULL,
                member_ids_json TEXT NOT NULL,
                data BLOB NOT NULL
            );
            CREATE TABLE IF NOT EXISTS case_shell_stress_blobs (
                case_id TEXT NOT NULL,
                story_id TEXT NOT NULL,
                n_shells INTEGER NOT NULL,
                stride INTEGER NOT NULL,
                dtype TEXT NOT NULL,
                data BLOB NOT NULL,
                PRIMARY KEY (case_id, story_id)
            );
            CREATE TABLE IF NOT EXISTS mode_blobs (
                mode_no INTEGER PRIMARY KEY,
                period REAL NOT NULL,
                freq REAL NOT NULL,
                ux_ratio REAL NOT NULL,
                uy_ratio REAL NOT NULL,
                rz_ratio REAL NOT NULL,
                n_nodes INTEGER NOT NULL,
                stride INTEGER NOT NULL,
                dtype TEXT NOT NULL,
                data BLOB NOT NULL
            );
            """
        )
        self.set_meta("schema_version", str(SCHEMA_VERSION))
        self.set_meta("created_at", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))

    def set_meta(self, key: str, value: Any) -> None:
        self.conn.execute("REPLACE INTO meta(key, value) VALUES(?, ?)", (str(key), str(value)))

    def set_summary(self, key: str, obj: Any) -> None:
        self.conn.execute(
            "REPLACE INTO summary(key, json_text) VALUES(?, ?)",
            (str(key), json.dumps(obj, ensure_ascii=False, separators=(",", ":"))),
        )

    def write_mesh_blob(self, kind: str, dtype: str, count: int, stride: int, data: bytes) -> None:
        self.conn.execute(
            "REPLACE INTO mesh_blobs(kind, dtype, count, stride, data) VALUES(?, ?, ?, ?, ?)",
            (kind, dtype, int(count), int(stride), sqlite3.Binary(data)),
        )

    def write_case_disp(
        self, case_id: str, n_nodes: int, disp_f32_bytes: bytes,
        max_disp: float, rx: float, ry: float, rz: float, stride: int = 6, dtype: str = "f32"
    ) -> None:
        self.conn.execute(
            """REPLACE INTO case_disp_blobs
               (case_id, n_nodes, stride, dtype, max_disp, rx, ry, rz, data)
               VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (case_id, int(n_nodes), int(stride), dtype, float(max_disp), float(rx), float(ry), float(rz), sqlite3.Binary(disp_f32_bytes)),
        )

    def write_case_member_forces(
        self, case_id: str, member_ids: List[int], force_f32_bytes: bytes, stride: int = 12, dtype: str = "f32"
    ) -> None:
        self.conn.execute(
            """REPLACE INTO case_member_force_blobs
               (case_id, n_members, stride, dtype, member_ids_json, data)
               VALUES(?, ?, ?, ?, ?, ?)""",
            (case_id, len(member_ids), int(stride), dtype, json.dumps(member_ids, separators=(",", ":")), sqlite3.Binary(force_f32_bytes)),
        )

    def write_case_shell_stress(
        self, case_id: str, story_id: str, n_shells: int, stress_f32_bytes: bytes, stride: int = 8, dtype: str = "f32"
    ) -> None:
        self.conn.execute(
            """REPLACE INTO case_shell_stress_blobs
               (case_id, story_id, n_shells, stride, dtype, data)
               VALUES(?, ?, ?, ?, ?, ?)""",
            (case_id, str(story_id), int(n_shells), int(stride), dtype, sqlite3.Binary(stress_f32_bytes)),
        )

    def write_mode(
        self, mode_no: int, period: float, freq: float, ux_ratio: float, uy_ratio: float, rz_ratio: float,
        n_nodes: int, phi_f32_bytes: bytes, stride: int = 6, dtype: str = "f32"
    ) -> None:
        self.conn.execute(
            """REPLACE INTO mode_blobs
               (mode_no, period, freq, ux_ratio, uy_ratio, rz_ratio, n_nodes, stride, dtype, data)
               VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (int(mode_no), float(period), float(freq), float(ux_ratio), float(uy_ratio), float(rz_ratio),
             int(n_nodes), int(stride), dtype, sqlite3.Binary(phi_f32_bytes)),
        )

    def commit_and_publish(self) -> str:
        """提交事务、合并 WAL 并原子替换目标 result.db。"""
        self.conn.commit()
        try:
            self.conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")
            self.conn.execute("PRAGMA journal_mode=DELETE;")
        except sqlite3.Error:
            pass
        self.conn.close()
        self.conn = None
        for suffix in ("-wal", "-shm"):
            p = self.tmp_path + suffix
            if os.path.exists(p):
                try:
                    os.remove(p)
                except OSError:
                    pass
        os.replace(self.tmp_path, self.final_path)
        return self.final_path

    def abort(self) -> None:
        if self.conn is not None:
            try:
                self.conn.close()
            except Exception:
                pass
            self.conn = None
        for suffix in ("", "-wal", "-shm"):
            p = self.tmp_path + suffix
            if os.path.exists(p):
                try:
                    os.remove(p)
                except OSError:
                    pass


class ResultDBReader:
    """只读结果库读取器（面向 HTTP 切片接口与跨引擎对账）。"""

    def __init__(self, path: str):
        self.path = os.path.abspath(path)

    def get_summary_bundle(self) -> Optional[Dict[str, Any]]:
        if not os.path.isfile(self.path):
            return None
        conn = _connect_ro(self.path)
        try:
            meta = dict(conn.execute("SELECT key, value FROM meta").fetchall())
            summaries = {
                k: json.loads(v)
                for k, v in conn.execute("SELECT key, json_text FROM summary").fetchall()
            }
            cases = [
                {
                    "caseId": r[0], "nNodes": r[1], "stride": r[2], "dtype": r[3],
                    "maxDisp": r[4], "rx": r[5], "ry": r[6], "rz": r[7],
                }
                for r in conn.execute(
                    "SELECT case_id, n_nodes, stride, dtype, max_disp, rx, ry, rz FROM case_disp_blobs ORDER BY case_id"
                ).fetchall()
            ]
            member_cases = [
                {"caseId": r[0], "nMembers": r[1], "stride": r[2], "dtype": r[3]}
                for r in conn.execute(
                    "SELECT case_id, n_members, stride, dtype FROM case_member_force_blobs ORDER BY case_id"
                ).fetchall()
            ]
            modes = [
                {
                    "mode": r[0], "T": r[1], "freq": r[2],
                    "uxRatio": r[3], "uyRatio": r[4], "rzRatio": r[5],
                }
                for r in conn.execute(
                    "SELECT mode_no, period, freq, ux_ratio, uy_ratio, rz_ratio FROM mode_blobs ORDER BY mode_no"
                ).fetchall()
            ]
            mesh_kinds = [
                {"kind": r[0], "dtype": r[1], "count": r[2], "stride": r[3]}
                for r in conn.execute("SELECT kind, dtype, count, stride FROM mesh_blobs").fetchall()
            ]
            return {
                "ok": True,
                "meta": meta,
                "summaries": summaries,
                "cases": cases,
                "memberCases": member_cases,
                "modes": modes,
                "meshKinds": mesh_kinds,
            }
        finally:
            conn.close()

    def get_blob(self, kind: str, case_id: str = "", story_id: str = "", mode_no: int = 0) -> Optional[Tuple[bytes, Dict[str, str]]]:
        if not os.path.isfile(self.path):
            return None
        conn = _connect_ro(self.path)
        try:
            ver_row = conn.execute("SELECT value FROM meta WHERE key='model_version'").fetchone()
            mver = ver_row[0] if ver_row else ""
            if kind in ("nodes_xyz", "beam_conn", "shell_conn", "node_ids"):
                row = conn.execute(
                    "SELECT dtype, count, stride, data FROM mesh_blobs WHERE kind = ?", (kind,)
                ).fetchone()
                if not row:
                    return None
                return bytes(row[3]), {"X-Dtype": row[0], "X-Count": str(row[1]), "X-Stride": str(row[2]), "X-Model-Version": mver}
            if kind == "disp":
                row = conn.execute(
                    "SELECT dtype, n_nodes, stride, data, max_disp, rx, ry, rz FROM case_disp_blobs WHERE case_id = ?",
                    (case_id,),
                ).fetchone()
                if not row:
                    return None
                return bytes(row[3]), {
                    "X-Dtype": row[0], "X-Count": str(row[1]), "X-Stride": str(row[2]),
                    "X-Max-Disp": str(row[4]), "X-Rz": str(row[7]), "X-Model-Version": mver,
                }
            if kind == "member_force":
                row = conn.execute(
                    "SELECT dtype, n_members, stride, member_ids_json, data FROM case_member_force_blobs WHERE case_id = ?",
                    (case_id,),
                ).fetchone()
                if not row:
                    return None
                return bytes(row[4]), {
                    "X-Dtype": row[0], "X-Count": str(row[1]), "X-Stride": str(row[2]),
                    "X-Model-Version": mver,
                }
            if kind == "shell_stress":
                row = conn.execute(
                    "SELECT dtype, n_shells, stride, data FROM case_shell_stress_blobs WHERE case_id = ? AND story_id = ?",
                    (case_id, story_id),
                ).fetchone()
                if not row:
                    return None
                return bytes(row[3]), {
                    "X-Dtype": row[0], "X-Count": str(row[1]), "X-Stride": str(row[2]), "X-Model-Version": mver,
                }
            if kind == "mode":
                row = conn.execute(
                    "SELECT dtype, n_nodes, stride, period, data FROM mode_blobs WHERE mode_no = ?",
                    (int(mode_no),),
                ).fetchone()
                if not row:
                    return None
                return bytes(row[4]), {
                    "X-Dtype": row[0], "X-Count": str(row[1]), "X-Stride": str(row[2]),
                    "X-Period": str(row[3]), "X-Model-Version": mver,
                }
            return None
        finally:
            conn.close()


def compare_result_dbs(path_a: str, path_b: str) -> Dict[str, Any]:
    """跨引擎结果库自动对账（OpenSees vs faer_native vs faer_wasm）。"""
    ra, rb = ResultDBReader(path_a), ResultDBReader(path_b)
    sa, sb = ra.get_summary_bundle(), rb.get_summary_bundle()
    if not sa or not sb:
        return {"ok": False, "error": "缺少待对账的结果库文件"}
    case_diffs = {}
    cases_b = {c["caseId"]: c for c in sb["cases"]}
    for ca in sa["cases"]:
        cid = ca["caseId"]
        if cid not in cases_b:
            continue
        ba = ra.get_blob("disp", case_id=cid)
        bb = rb.get_blob("disp", case_id=cid)
        if not ba or not bb or len(ba[0]) != len(bb[0]):
            case_diffs[cid] = {"ok": False, "reason": "length_mismatch"}
            continue
        ua = unpack_f32(ba[0])
        ub = unpack_f32(bb[0])
        max_u = max((abs(x) for x in ua), default=0.0)
        max_diff = max((abs(x - y) for x, y in zip(ua, ub)), default=0.0)
        rel_err = max_diff / max(max_u, 1e-12)
        rz_a, rz_b = ca["rz"], cases_b[cid]["rz"]
        rz_rel = abs(rz_a - rz_b) / max(abs(rz_a), 1.0)
        case_diffs[cid] = {"ok": True, "dispRelErr": rel_err, "rzRelErr": rz_rel}

    mode_diffs = []
    modes_b = {m["mode"]: m for m in sb["modes"]}
    for ma in sa["modes"]:
        mno = ma["mode"]
        if mno in modes_b and ma["T"] > 0:
            mb = modes_b[mno]
            mode_diffs.append({
                "mode": mno,
                "Ta": ma["T"],
                "Tb": mb["T"],
                "relErrPct": abs(ma["T"] - mb["T"]) / ma["T"] * 100.0,
            })

    return {
        "ok": True,
        "engineA": sa["meta"].get("engine"),
        "engineB": sb["meta"].get("engine"),
        "cases": case_diffs,
        "modes": mode_diffs,
    }
