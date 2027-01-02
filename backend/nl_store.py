#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab OpenSees 非线性多步数据存储模块（零侵入扩展）。

直接附着在现有 model.db / result.db 上创建独立新表，不改动原有表结构：
  - model.db 新增：nl_element_overrides, nl_analysis_cases
  - result.db 新增：nl_cases, nl_step_scalars, nl_step_frames (zlib压缩), nl_envelopes
  - NLResultReader.export_v2_dataset(case_id) 可直接将 result.db 导出为前端通用工作台
    framelab.nl_results.v2 协议（同时覆盖 3D 壳体压屈/屈服与 2D 裂缝损伤演化）。
"""
import json
import math
import os
import sqlite3
import struct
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


def _unpack_f32_list(raw: bytes) -> List[float]:
    if not raw:
        return []
    n = len(raw) // 4
    if n <= 0:
        return []
    return list(struct.unpack(f"<{n}f", raw[: n * 4]))


class NLResultReader:
    """只读读取 result.db 中的多步非线性结果，并支持直接导出 framelab.nl_results.v2。"""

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

    def export_v2_dataset(self, case_id: str) -> Optional[Dict[str, Any]]:
        """将 result.db 中的指定非线性工况直接转换为前端通用的 framelab.nl_results.v2 JSON 契约。"""
        if not os.path.isfile(self.path):
            return None
        conn = _connect_ro(self.path)
        try:
            if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nl_cases'").fetchone():
                return None
            crow = conn.execute(
                "SELECT case_id, name, analysis_type, total_steps, frame_count, converged_all, meta_json "
                "FROM nl_cases WHERE case_id=?",
                (str(case_id),),
            ).fetchone()
            if not crow:
                return None

            cid, cname, atype, total_steps, frame_count, converged_all, meta_raw = crow
            cmeta = json.loads(meta_raw or "{}")
            atype_l = str(atype or "pushover").lower()

            srows = conn.execute(
                "SELECT step_no, time_val, load_factor, base_shear_x, base_shear_y, "
                "roof_disp_x, roof_disp_y, max_drift_x, max_drift_y, converged, substeps, extra_json "
                "FROM nl_step_scalars WHERE case_id=? ORDER BY step_no",
                (str(case_id),),
            ).fetchall()

            frows = conn.execute(
                "SELECT step_no, time_val, n_nodes, disp_stride, disp_zblob, elem_zblob, crack_zblob, meta_json "
                "FROM nl_step_frames WHERE case_id=? ORDER BY step_no",
                (str(case_id),),
            ).fetchall()
            frame_by_step: Dict[int, Dict[str, Any]] = {}
            has_elem_field = False
            for fr in frows:
                ebytes = decompress_blob(bytes(fr[5] or b""))
                if ebytes:
                    has_elem_field = True
                frame_by_step[int(fr[0])] = {
                    "n_nodes": int(fr[2]),
                    "disp_stride": int(fr[3] or 3),
                    "disp": _unpack_f32_list(decompress_blob(bytes(fr[4] or b""))),
                    "elem": _unpack_f32_list(ebytes),
                    "cracks": _unpack_f32_list(decompress_blob(bytes(fr[6] or b""))),
                    "meta": json.loads(fr[7] or "{}"),
                }

            # 读取 mesh_blobs 中的节点坐标（若存在）
            raw_nodes: List[List[float]] = []
            if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mesh_blobs'").fetchone():
                mrow = conn.execute(
                    "SELECT count, stride, data FROM mesh_blobs WHERE kind='nodes_xyz'"
                ).fetchone()
                if mrow and mrow[2]:
                    n_cnt, n_str = int(mrow[0]), int(mrow[1] or 3)
                    vals = _unpack_f32_list(bytes(mrow[2]))
                    if len(vals) >= n_cnt * n_str and n_str >= 3:
                        raw_nodes = [
                            [vals[i * n_str], vals[i * n_str + 1], vals[i * n_str + 2]]
                            for i in range(n_cnt)
                        ]
            if not raw_nodes and isinstance(cmeta.get("mesh_nodes"), list):
                raw_nodes = [[float(p[0]), float(p[1]), float(p[2])] for p in cmeta["mesh_nodes"]]

            mesh_shells = cmeta.get("mesh_shells") if isinstance(cmeta.get("mesh_shells"), list) else []
            unit_scale = 1.0 if str(cmeta.get("units", "m")).lower() == "mm" else 1000.0

            want_3d = (
                cmeta.get("view_mode") == "3d_shell"
                or (bool(raw_nodes) and bool(mesh_shells) and (atype_l in ("axial_buckling", "buckling", "shell_nl") or has_elem_field))
            )

            if want_3d:
                return self._build_v2_shell_3d(
                    cid, cname, atype_l, cmeta, raw_nodes, mesh_shells, unit_scale, srows, frame_by_step
                )
            return self._build_v2_crack_2d(
                cid, cname, atype_l, cmeta, unit_scale, srows, frame_by_step
            )
        finally:
            conn.close()

    def _build_v2_shell_3d(
        self,
        cid: str,
        cname: str,
        atype_l: str,
        cmeta: Dict[str, Any],
        raw_nodes: List[List[float]],
        mesh_shells: List[List[Any]],
        unit_scale: float,
        srows: List[Any],
        frame_by_step: Dict[int, Dict[str, Any]],
    ) -> Dict[str, Any]:
        xs = [p[0] * unit_scale for p in raw_nodes]
        ys = [p[1] * unit_scale for p in raw_nodes]
        zs = [p[2] * unit_scale for p in raw_nodes]
        cx = 0.5 * (min(xs) + max(xs)) if xs else 0.0
        cy = 0.5 * (min(ys) + max(ys)) if ys else 0.0
        zmin = min(zs) if zs else 0.0
        zmax = max(zs) if zs else 3600.0
        L_mm = max(100.0, round(zmax - zmin, 1))

        nodes_mm = [
            [round(p[0] * unit_scale - cx, 2), round(p[1] * unit_scale - cy, 2), round(p[2] * unit_scale - zmin, 2)]
            for p in raw_nodes
        ]

        fmeta = cmeta.get("field_meta") or {}
        f_yield = float(fmeta.get("yield", 355.0))
        f_min = float(fmeta.get("min", 0.0))
        f_max = float(fmeta.get("max", max(f_yield * 1.2, 420.0)))
        f_label = str(fmeta.get("label", "σ_eq (MPa)"))

        is_axial = atype_l in ("axial_buckling", "buckling")

        # 预扫描荷载峰值以自动标注屈曲/屈服阶段
        loads: List[float] = []
        for r in srows:
            ex = json.loads(r[11] or "{}")
            ld = abs(float(ex.get("axialLoad_kN", math.hypot(r[3], r[4]))))
            loads.append(ld)
        peak_load = max(loads) if loads else 1.0
        peak_idx = loads.index(peak_load) if loads else 0

        frames_out: List[Dict[str, Any]] = []
        for idx, r in enumerate(srows):
            step_no = int(r[0])
            ex = json.loads(r[11] or "{}")
            vb = math.hypot(float(r[3]), float(r[4]))
            ld = abs(float(ex.get("axialLoad_kN", vb)))
            uz = abs(float(ex.get("axialDisp_mm", abs(float(r[5])) * unit_scale)))
            dy = abs(float(ex.get("midLatDisp_mm", abs(float(r[6])) * unit_scale)))
            dx_f = abs(float(ex.get("flangeBuckle_mm", 0.0)))
            vm = float(ex.get("vm_max_MPa", 0.0))
            yr = float(ex.get("yield_ratio_pct", 0.0))

            fr_blob = frame_by_step.get(step_no)
            disp10 = None
            field_vals = None
            if fr_blob:
                d_raw = fr_blob["disp"]
                if d_raw:
                    disp10 = [int(round(v * unit_scale * 10.0)) for v in d_raw]
                e_raw = fr_blob["elem"]
                if e_raw:
                    field_vals = [round(v, 1) for v in e_raw]
                    if vm <= 0.0:
                        vm = max(field_vals)
                    if yr <= 0.0 and len(field_vals) > 0:
                        yr = round(100.0 * sum(1 for v in field_vals if v >= f_yield) / len(field_vals), 1)

            if step_no == 0 or ld <= 1e-3:
                stg, scls = "0 初始未加载", ""
            elif idx > peak_idx and ld < peak_load * 0.96:
                stg, scls = "IV 屈曲后软化 / 塑性铰发展", "st-danger"
            elif idx == peak_idx and peak_load > 0:
                stg, scls = "III 达极限承载力峰值", "st-warn"
            elif vm >= f_yield * 0.98 or yr >= 2.0:
                stg, scls = "II 局部屈服与刚度退化", "st-warn"
            else:
                stg, scls = "I 弹性受压 / 初始缺陷放大", "st-accent"

            fobj: Dict[str, Any] = {
                "s": step_no,
                "stage": stg,
                "stage_cls": scls,
                "values": {
                    "N": round(ld, 2),
                    "uz": round(uz, 2),
                    "dy": round(dy, 2),
                    "dx_f": round(dx_f, 2),
                    "vm": round(vm, 1),
                    "yr": round(yr, 1),
                },
            }
            if disp10 is not None:
                fobj["disp10"] = disp10
            if field_vals is not None:
                fobj["field"] = field_vals
            frames_out.append(fobj)

        if not frames_out:
            frames_out = [{
                "s": 0, "stage": "0 无步数据", "stage_cls": "",
                "values": {"N": 0.0, "uz": 0.0, "dy": 0.0, "dx_f": 0.0, "vm": 0.0, "yr": 0.0},
            }]

        load_lbl = "轴压力 N" if is_axial else "基底剪力 Vb"
        disp_lbl = "轴向压缩 uz" if is_axial else "顶层位移 Δ"
        lat_lbl = "柱中侧移 δy" if is_axial else "正交侧移 Δy"

        return {
            "schema": "framelab.nl_results.v2",
            "id": cid,
            "name": cname,
            "subtitle": str(cmeta.get("subtitle") or "OpenSees 实时 result.db 3D 壳体非线性求解结果"),
            "view_mode": "3d_shell",
            "canvas_title": str(cmeta.get("canvas_title") or "3D 壳单元弹塑性变形与 von Mises 等效应力云图（WebGL 硬件加速）"),
            "default_def_scale": float(cmeta.get("default_def_scale", 3.5)),
            "def_scale_range": [0.5, 15, 0.5],
            "default_step_idx": min(peak_idx, len(frames_out) - 1),
            "mesh": {
                "L_mm": L_mm,
                "section_desc": str(cmeta.get("section_desc") or f"3D Shell ({len(mesh_shells)} 单元)"),
                "field_label": f_label,
                "field_min": f_min,
                "field_max": f_max,
                "field_yield": f_yield,
                "nodes": nodes_mm,
                "elements": mesh_shells,
            },
            "kpis": [
                {"key": "N",    "label": load_lbl,          "unit": "kN",  "digits": 1, "tone": "accent"},
                {"key": "uz",   "label": disp_lbl,          "unit": "mm",  "digits": 2},
                {"key": "dy",   "label": lat_lbl,           "unit": "mm",  "digits": 2, "warn_at": L_mm / 250.0, "danger_at": L_mm / 100.0},
                {"key": "dx_f", "label": "局部鼓曲幅值 Δx", "unit": "mm",  "digits": 2, "warn_at": 3.0, "danger_at": 8.0},
                {"key": "vm",   "label": "最大等效应力 σ_eq", "unit": "MPa", "digits": 1, "warn_at": f_yield * 0.9, "danger_at": f_yield},
                {"key": "yr",   "label": "壳体屈服比例",    "unit": "%",   "digits": 1, "warn_at": 15.0, "danger_at": 40.0},
            ],
            "header_metrics": [
                {"key": "N",  "prefix": "N=" if is_axial else "Vb=", "unit": "kN",  "digits": 1},
                {"key": "uz", "prefix": "uz=" if is_axial else "Δ=", "unit": "mm",  "digits": 2},
                {"key": "dy", "prefix": "δy=",                       "unit": "mm",  "digits": 1},
                {"key": "vm", "prefix": "σ_eq=",                     "unit": "MPa", "digits": 0},
                {"key": "yr", "prefix": "屈服=",                     "unit": "%",   "digits": 1},
            ],
            "code_summary": cmeta.get("code_summary"),
            "charts": [
                {
                    "title": f"{load_lbl} - {disp_lbl}",
                    "x_key": "uz", "x_label": f"{disp_lbl} (mm)", "x_digits": 2,
                    "y_key": "N",  "y_label": f"{load_lbl} (kN)", "y_digits": 1,
                    "color": "curvePD",
                    "ref_lines": cmeta.get("chart0_refs") or [],
                },
                {
                    "title": f"{load_lbl} - {lat_lbl}",
                    "x_key": "dy", "x_label": f"{lat_lbl} (mm)", "x_digits": 2,
                    "y_key": "N",  "y_label": f"{load_lbl} (kN)", "y_digits": 1,
                    "color": "curvePW",
                    "ref_lines": cmeta.get("chart1_refs") or [],
                },
                {
                    "title": "最大等效应力 σ_eq & 壳体屈服比例",
                    "x_key": "uz", "x_label": f"{disp_lbl} (mm)", "x_digits": 2,
                    "y_key": "vm", "y_label": "σ_eq (MPa)", "y_digits": 0, "y_max": f_max,
                    "y2_key": "yr", "y2_label": "屈服比例 (%)", "y2_digits": 1, "y2_max": 100.0, "y2_unit": "%",
                    "color": "curveFs", "color2": "curveEc",
                    "ref_lines": [
                        {"v": f_yield, "axis": 1, "color": "refDanger", "label": f"fy={int(f_yield)}MPa", "align": "left"}
                    ],
                },
            ],
            "frames": frames_out,
        }

    def _build_v2_crack_2d(
        self,
        cid: str,
        cname: str,
        atype_l: str,
        cmeta: Dict[str, Any],
        unit_scale: float,
        srows: List[Any],
        frame_by_step: Dict[int, Dict[str, Any]],
    ) -> Dict[str, Any]:
        frames_out: List[Dict[str, Any]] = []
        # 保持已开裂点持久性（只增不减，防止卸载/重分布时裂缝消失）
        cum_cracks: Dict[tuple, List[float]] = {}
        for r in srows:
            step_no = int(r[0])
            ex = json.loads(r[11] or "{}")
            P = abs(float(ex.get("load_kN", math.hypot(float(r[3]), float(r[4])))))
            u = abs(float(ex.get("disp_mm", math.hypot(float(r[5]), float(r[6])) * unit_scale)))
            fs = abs(float(ex.get("max_rebar_MPa", 0.0)))
            ec = abs(float(ex.get("min_conc_eps", 0.0))) * 1000.0
            w_max = float(ex.get("max_crack_w_mm", 0.0))
            n_cr = int(ex.get("num_cracks", 0))

            fr_blob = frame_by_step.get(step_no)
            if fr_blob and fr_blob["cracks"]:
                cvals = fr_blob["cracks"]
                n_rec = len(cvals) // 8
                for i in range(n_rec):
                    x0, y0, z0, x1, y1, z1, w_mm, _eps1 = cvals[i * 8 : (i + 1) * 8]
                    cx_mm = 0.5 * (x0 + x1) * unit_scale
                    cy_mm = 0.5 * (z0 + z1) * unit_scale if abs(z0) + abs(z1) > abs(y0) + abs(y1) else 0.5 * (y0 + y1) * unit_scale
                    ang = math.degrees(math.atan2((z1 - z0) if abs(z1 - z0) > abs(y1 - y0) else (y1 - y0), (x1 - x0) or 1e-6))
                    key = (round(cx_mm, 0), round(cy_mm, 0))
                    prev = cum_cracks.get(key)
                    w_um = max(int(round(w_mm * 1000.0)), int(prev[2]) if prev else 0)
                    cum_cracks[key] = [round(cx_mm, 1), round(cy_mm, 1), w_um, int(round(ang))]
                    if w_mm > w_max:
                        w_max = w_mm

            cr_list = list(cum_cracks.values())
            if cr_list:
                n_cr = max(n_cr, len(cr_list))
                w_max = max(w_max, max(c[2] for c in cr_list) / 1000.0)

            stg, scls = ("0 初始未加载", "") if step_no == 0 else (
                ("III 显著开裂 / 塑性发展", "st-danger") if w_max >= 0.30 else
                ("II 带裂缝工作阶段", "st-warn") if n_cr > 0 else
                ("I 弹性未裂阶段", "st-accent")
            )
            frames_out.append({
                "s": step_no,
                "stage": stg,
                "stage_cls": scls,
                "values": {
                    "P": round(P, 2),
                    "u": round(u, 2),
                    "w": round(w_max, 3),
                    "nc": n_cr,
                    "fs": round(fs, 1),
                    "ec": round(ec, 2),
                },
                "cr": cr_list,
                "cu": [],
            })

        if not frames_out:
            frames_out = [{
                "s": 0, "stage": "0 无步数据", "stage_cls": "",
                "values": {"P": 0.0, "u": 0.0, "w": 0.0, "nc": 0, "fs": 0.0, "ec": 0.0},
                "cr": [], "cu": [],
            }]

        return {
            "schema": "framelab.nl_results.v2",
            "id": cid,
            "name": cname,
            "subtitle": f"OpenSees 实时 result.db ({atype_l}) 多步非线性结果",
            "view_mode": "2d_crack",
            "canvas_title": "裂缝开展与非线性变形演化视图（高斯点主应变法 · 累积不消失）",
            "default_def_scale": float(cmeta.get("default_def_scale", 10.0)),
            "def_scale_range": [1, 30, 1],
            "default_step_idx": len(frames_out) - 1,
            "meta": cmeta.get("beam_meta") or {
                "L_tot": 3900, "L_clear": 3600, "L_over": 150, "h": 500, "b": 250,
                "x_sup_L": 150, "x_sup_R": 3750, "x_load_L": 1350, "x_load_R": 2550,
            },
            "kpis": [
                {"key": "P",  "label": "基底剪力 / 荷载", "unit": "kN",  "digits": 1, "tone": "accent"},
                {"key": "u",  "label": "控制点位移 Δ",    "unit": "mm",  "digits": 2},
                {"key": "w",  "label": "最大裂缝宽 w_max", "unit": "mm", "digits": 3, "warn_at": 0.20, "danger_at": 0.30},
                {"key": "nc", "label": "累计开裂点数",    "unit": "",    "digits": 0},
                {"key": "fs", "label": "纵筋最大应力 σs", "unit": "MPa", "digits": 1, "warn_at": 395},
                {"key": "ec", "label": "受压最大应变 |εc|", "unit": "‰", "digits": 2, "warn_at": 2.0, "danger_at": 3.3},
            ],
            "header_metrics": [
                {"key": "P",  "prefix": "Vb=",  "unit": "kN",  "digits": 1},
                {"key": "u",  "prefix": "Δ=",   "unit": "mm",  "digits": 2},
                {"key": "w",  "prefix": "w=",   "unit": "mm",  "digits": 3},
                {"key": "nc", "prefix": "裂缝=", "unit": "处",  "digits": 0},
            ],
            "code_summary": cmeta.get("code_summary"),
            "charts": [
                {
                    "title": "荷载-位移曲线 (Vb - Δ)",
                    "x_key": "u", "x_label": "位移 Δ (mm)", "x_digits": 2,
                    "y_key": "P", "y_label": "荷载 (kN)",   "y_digits": 1,
                    "color": "curvePD",
                    "ref_lines": [],
                },
                {
                    "title": "荷载-裂缝宽度曲线 (Vb - w_max)",
                    "x_key": "P", "x_label": "荷载 (kN)",     "x_digits": 1,
                    "y_key": "w", "y_label": "裂缝宽 w (mm)", "y_digits": 3, "y_is_dec": True,
                    "color": "curvePW",
                    "ref_lines": [
                        {"v": 0.20, "color": "refPrimary", "label": "限值 0.20mm", "align": "right"},
                        {"v": 0.30, "color": "refDanger",  "label": "限值 0.30mm", "align": "right"},
                    ],
                },
                {
                    "title": "纵筋应力 σs & 受压应变 |εc|",
                    "x_key": "u",   "x_label": "位移 Δ (mm)", "x_digits": 2,
                    "y_key": "fs",  "y_label": "σs (MPa)",    "y_digits": 0, "y_max": 460,
                    "y2_key": "ec", "y2_label": "|εc| (‰)",   "y2_digits": 2, "y2_max": 12.0, "y2_unit": "‰",
                    "color": "curveFs", "color2": "curveEc",
                    "ref_lines": [
                        {"v": 400, "axis": 1, "color": "curveFs", "label": "fy=400MPa", "align": "left"},
                        {"v": 3.3, "axis": 2, "color": "curveEc", "label": "εcu=3.3‰",  "align": "right"},
                    ],
                },
            ],
            "frames": frames_out,
        }
