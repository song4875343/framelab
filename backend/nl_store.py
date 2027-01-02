#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab OpenSees 非线性多步数据存储模块（零侵入扩展）。

直接附着在现有 model.db / result.db 上创建独立新表，不改动原有表结构：
  - model.db 新增：nl_element_overrides, nl_analysis_cases
  - result.db 新增：nl_cases, nl_step_scalars, nl_step_frames (zlib压缩), nl_envelopes
"""
import json
import os
import sqlite3
import zlib
from typing import Any, Dict, List, Optional


def compress_blob(raw: bytes, level: int = 3) -> bytes:
    return zlib.compress(raw, level) if raw else b""


def decompress_blob(data: bytes) -> bytes:
    if not data:
        return b""
    try:
        return zlib.decompress(data)
    except zlib.error:
        return data


def _connect_rw(path: str) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    conn = sqlite3.connect(path, timeout=30.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


def _connect_ro(path: str) -> sqlite3.Connection:
    return sqlite3.connect(f"file:{os.path.abspath(path)}?mode=ro", uri=True, timeout=15.0)


def ensure_model_nl_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS nl_element_overrides (
            target_type TEXT NOT NULL,
            target_id TEXT NOT NULL,
            elem_type TEXT NOT NULL,
            geom_transf TEXT NOT NULL DEFAULT 'PDelta',
            section_mode TEXT NOT NULL DEFAULT 'auto_from_design',
            params_json TEXT NOT NULL DEFAULT '{}',
            PRIMARY KEY (target_type, target_id)
        );
        CREATE TABLE IF NOT EXISTS nl_analysis_cases (
            case_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            analysis_type TEXT NOT NULL,
            config_json TEXT NOT NULL
        );
        """
    )


def ensure_result_nl_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS nl_cases (
            case_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            analysis_type TEXT NOT NULL,
            total_steps INTEGER NOT NULL DEFAULT 0,
            frame_count INTEGER NOT NULL DEFAULT 0,
            converged_all INTEGER NOT NULL DEFAULT 1,
            meta_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS nl_step_scalars (
            case_id TEXT NOT NULL,
            step_no INTEGER NOT NULL,
            time_val REAL NOT NULL,
            load_factor REAL NOT NULL,
            base_shear_x REAL NOT NULL,
            base_shear_y REAL NOT NULL,
            roof_disp_x REAL NOT NULL,
            roof_disp_y REAL NOT NULL,
            max_drift_x REAL NOT NULL,
            max_drift_y REAL NOT NULL,
            converged INTEGER NOT NULL DEFAULT 1,
            substeps INTEGER NOT NULL DEFAULT 1,
            extra_json TEXT NOT NULL DEFAULT '{}',
            PRIMARY KEY (case_id, step_no)
        );
        CREATE TABLE IF NOT EXISTS nl_step_frames (
            case_id TEXT NOT NULL,
            step_no INTEGER NOT NULL,
            time_val REAL NOT NULL,
            n_nodes INTEGER NOT NULL,
            disp_stride INTEGER NOT NULL,
            disp_zblob BLOB NOT NULL,
            elem_zblob BLOB NOT NULL DEFAULT X'',
            crack_zblob BLOB NOT NULL DEFAULT X'',
            meta_json TEXT NOT NULL DEFAULT '{}',
            PRIMARY KEY (case_id, step_no)
        );
        CREATE TABLE IF NOT EXISTS nl_envelopes (
            case_id TEXT PRIMARY KEY,
            summary_json TEXT NOT NULL,
            node_max_disp_zblob BLOB NOT NULL DEFAULT X'',
            elem_damage_zblob BLOB NOT NULL DEFAULT X'',
            crack_env_zblob BLOB NOT NULL DEFAULT X''
        );
        """
    )


def save_nl_config(model_db_path: str, overrides: Dict[str, Any], cases: List[Dict[str, Any]]) -> None:
    conn = _connect_rw(model_db_path)
    try:
        ensure_model_nl_tables(conn)
        with conn:
            conn.execute("DELETE FROM nl_element_overrides;")
            ov_rows = []
            for scope_key, ttype in (("members", "member"), ("areas", "area"), ("groups", "group")):
                bucket = (overrides or {}).get(scope_key) or {}
                if isinstance(bucket, dict):
                    for tid, cfg in bucket.items():
                        if not isinstance(cfg, dict) or not cfg.get("elemType"):
                            continue
                        ov_rows.append((
                            ttype, str(tid), str(cfg.get("elemType", "elastic")),
                            str(cfg.get("geomTransf", "PDelta")),
                            str(cfg.get("sectionMode", "auto_from_design")),
                            json.dumps(cfg.get("params") or {}, ensure_ascii=False, separators=(",", ":")),
                        ))
            if ov_rows:
                conn.executemany(
                    "INSERT INTO nl_element_overrides(target_type, target_id, elem_type, geom_transf, section_mode, params_json) VALUES(?, ?, ?, ?, ?, ?);",
                    ov_rows,
                )
            conn.execute("DELETE FROM nl_analysis_cases;")
            case_rows = []
            for idx, c in enumerate(cases or []):
                if not isinstance(c, dict):
                    continue
                cid = str(c.get("id") or c.get("caseId") or f"NL_{idx+1}")
                case_rows.append((
                    cid, str(c.get("name") or cid), str(c.get("analysisType") or "pushover"),
                    json.dumps(c, ensure_ascii=False, separators=(",", ":")),
                ))
            if case_rows:
                conn.executemany(
                    "INSERT INTO nl_analysis_cases(case_id, name, analysis_type, config_json) VALUES(?, ?, ?, ?);",
                    case_rows,
                )
    finally:
        conn.close()


class NLResultWriter:
    """向 result.db（可与原有 ResultDBWriter 共用同一文件）写入多步非线性结果。"""

    def __init__(self, result_db_path: str):
        self.path = os.path.abspath(result_db_path)
        self.conn = _connect_rw(self.path)
        ensure_result_nl_tables(self.conn)

    def write_case(
        self, case_id: str, name: str, analysis_type: str,
        total_steps: int, frame_count: int, converged_all: bool,
        meta: Optional[Dict[str, Any]] = None,
    ) -> None:
        self.conn.execute(
            "REPLACE INTO nl_cases(case_id, name, analysis_type, total_steps, frame_count, converged_all, meta_json) "
            "VALUES(?, ?, ?, ?, ?, ?, ?)",
            (str(case_id), str(name), str(analysis_type), int(total_steps), int(frame_count),
             1 if converged_all else 0, json.dumps(meta or {}, ensure_ascii=False, separators=(",", ":"))),
        )

    def write_step_scalar(
        self, case_id: str, step_no: int, time_val: float, load_factor: float,
        base_shear_x: float, base_shear_y: float, roof_disp_x: float, roof_disp_y: float,
        max_drift_x: float, max_drift_y: float, converged: bool = True, substeps: int = 1,
        extra: Optional[Dict[str, Any]] = None,
    ) -> None:
        self.conn.execute(
            "REPLACE INTO nl_step_scalars("
            "case_id, step_no, time_val, load_factor, base_shear_x, base_shear_y, "
            "roof_disp_x, roof_disp_y, max_drift_x, max_drift_y, converged, substeps, extra_json"
            ") VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (str(case_id), int(step_no), float(time_val), float(load_factor),
             float(base_shear_x), float(base_shear_y), float(roof_disp_x), float(roof_disp_y),
             float(max_drift_x), float(max_drift_y), 1 if converged else 0, int(substeps),
             json.dumps(extra or {}, ensure_ascii=False, separators=(",", ":"))),
        )

    def write_step_frame(
        self, case_id: str, step_no: int, time_val: float, n_nodes: int, disp_stride: int,
        disp_f32_bytes: bytes, elem_bytes: bytes = b"", crack_bytes: bytes = b"",
        meta: Optional[Dict[str, Any]] = None,
    ) -> None:
        self.conn.execute(
            "REPLACE INTO nl_step_frames("
            "case_id, step_no, time_val, n_nodes, disp_stride, disp_zblob, elem_zblob, crack_zblob, meta_json"
            ") VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (str(case_id), int(step_no), float(time_val), int(n_nodes), int(disp_stride),
             sqlite3.Binary(compress_blob(disp_f32_bytes)),
             sqlite3.Binary(compress_blob(elem_bytes)),
             sqlite3.Binary(compress_blob(crack_bytes)),
             json.dumps(meta or {}, ensure_ascii=False, separators=(",", ":"))),
        )

    def write_envelope(
        self, case_id: str, summary: Dict[str, Any],
        node_max_disp_bytes: bytes = b"", elem_damage_bytes: bytes = b"", crack_env_bytes: bytes = b"",
    ) -> None:
        self.conn.execute(
            "REPLACE INTO nl_envelopes(case_id, summary_json, node_max_disp_zblob, elem_damage_zblob, crack_env_zblob) "
            "VALUES(?, ?, ?, ?, ?)",
            (str(case_id), json.dumps(summary or {}, ensure_ascii=False, separators=(",", ":")),
             sqlite3.Binary(compress_blob(node_max_disp_bytes)),
             sqlite3.Binary(compress_blob(elem_damage_bytes)),
             sqlite3.Binary(compress_blob(crack_env_bytes))),
        )

    def commit_and_close(self) -> None:
        self.conn.commit()
        self.conn.close()


class NLResultReader:
    """只读读取 result.db 中的多步非线性结果。"""

    def __init__(self, result_db_path: str):
        self.path = os.path.abspath(result_db_path)

    def list_cases(self) -> List[Dict[str, Any]]:
        if not os.path.isfile(self.path):
            return []
        conn = _connect_ro(self.path)
        try:
            if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nl_cases'").fetchone():
                return []
            rows = conn.execute(
                "SELECT case_id, name, analysis_type, total_steps, frame_count, converged_all, meta_json FROM nl_cases ORDER BY case_id"
            ).fetchall()
            out = []
            for r in rows:
                steps = [int(x[0]) for x in conn.execute(
                    "SELECT step_no FROM nl_step_frames WHERE case_id=? ORDER BY step_no", (r[0],)
                ).fetchall()]
                out.append({
                    "caseId": r[0], "name": r[1], "analysisType": r[2],
                    "totalSteps": r[3], "frameCount": r[4], "convergedAll": bool(r[5]),
                    "frameSteps": steps, "meta": json.loads(r[6] or "{}"),
                })
            return out
        finally:
            conn.close()

    def get_scalars(self, case_id: str) -> List[Dict[str, Any]]:
        if not os.path.isfile(self.path):
            return []
        conn = _connect_ro(self.path)
        try:
            if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nl_step_scalars'").fetchone():
                return []
            rows = conn.execute(
                "SELECT step_no, time_val, load_factor, base_shear_x, base_shear_y, "
                "roof_disp_x, roof_disp_y, max_drift_x, max_drift_y, converged, substeps, extra_json "
                "FROM nl_step_scalars WHERE case_id=? ORDER BY step_no", (str(case_id),),
            ).fetchall()
            return [{
                "step": r[0], "time": r[1], "loadFactor": r[2],
                "baseShearX": r[3], "baseShearY": r[4], "roofDispX": r[5], "roofDispY": r[6],
                "maxDriftX": r[7], "maxDriftY": r[8], "converged": bool(r[9]), "substeps": r[10],
                "extra": json.loads(r[11] or "{}"),
            } for r in rows]
        finally:
            conn.close()

    def get_frame(self, case_id: str, step_no: int) -> Optional[Dict[str, Any]]:
        if not os.path.isfile(self.path):
            return None
        conn = _connect_ro(self.path)
        try:
            if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nl_step_frames'").fetchone():
                return None
            row = conn.execute(
                "SELECT step_no, time_val, n_nodes, disp_stride, disp_zblob, elem_zblob, crack_zblob, meta_json "
                "FROM nl_step_frames WHERE case_id=? AND step_no=?", (str(case_id), int(step_no)),
            ).fetchone()
            if not row:
                return None
            return {
                "caseId": str(case_id), "step": row[0], "time": row[1],
                "nNodes": row[2], "dispStride": row[3],
                "disp": decompress_blob(bytes(row[4] or b"")),
                "elem": decompress_blob(bytes(row[5] or b"")),
                "cracks": decompress_blob(bytes(row[6] or b"")),
                "meta": json.loads(row[7] or "{}"),
            }
        finally:
            conn.close()

    def get_envelope(self, case_id: str) -> Optional[Dict[str, Any]]:
        if not os.path.isfile(self.path):
            return None
        conn = _connect_ro(self.path)
        try:
            if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nl_envelopes'").fetchone():
                return None
            row = conn.execute(
                "SELECT summary_json, node_max_disp_zblob, elem_damage_zblob, crack_env_zblob "
                "FROM nl_envelopes WHERE case_id=?", (str(case_id),),
            ).fetchone()
            if not row:
                return None
            return {
                "caseId": str(case_id), "summary": json.loads(row[0] or "{}"),
                "nodeMaxDisp": decompress_blob(bytes(row[1] or b"")),
                "elemDamage": decompress_blob(bytes(row[2] or b"")),
                "crackEnv": decompress_blob(bytes(row[3] or b"")),
            }
        finally:
            conn.close()
