#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FrameLab 阶段 2：后端统一有限元网格剖分与单元刚度装配模块。

供 OpenSees 后端 (opensees_runner.py) 与原生 64 位 Rust faer 后端 (faer_native_runner.py) 共同调用：
  1. 严格以宏观模型 (model.db) 为输入，在后端完成梁柱细分 (NSUB) 与墙板壳元剖分 (HMAX/AMESH)；
  2. 产出唯一权威的细分网格拓扑 (nodes_xyz, beam_conn, shell_conn) 写入 result.db，前端直接渲染不再二次剖分；
  3. 生成 3D 梁柱 12x12 与 4 节点壳元 24x24 精确局部/全局刚度矩阵、刚性隔板主从映射与基本工况荷载向量。
"""
import math
from typing import Any, Dict, List, Tuple
import numpy as np


def section_props_3d(sec: Dict[str, Any]) -> Dict[str, float]:
    """按 FrameLab 惯例计算 3D 杆件截面几何特性 (m^2, m^4)。"""
    sec = sec or {}
    if sec.get("A") and sec.get("Ix") and sec.get("Iy"):
        A = float(sec["A"])
        Iy = float(sec.get("Iy", sec.get("I", 1e-3)))
        Iz = float(sec.get("Iz", sec.get("Ix", Iy)))
        J = float(sec.get("J", (Iy + Iz) * 0.5))
        return {"A": A, "Iy": Iy, "Iz": Iz, "J": max(J, 1e-8)}

    shape = str(sec.get("shape") or sec.get("type") or "rect").lower()
    b = float(sec.get("b") or sec.get("bf") or 0.4)
    h = float(sec.get("h") or sec.get("d") or 0.5)
    if shape in ("circle", "circ", "round"):
        d = float(sec.get("d") or h)
        r = d * 0.5
        A = math.pi * r * r
        I = math.pi * (r ** 4) * 0.25
        return {"A": A, "Iy": I, "Iz": I, "J": 2.0 * I}
    if shape in ("h", "i", "ibeam", "hbeam"):
        tw = float(sec.get("tw") or 0.01)
        tf = float(sec.get("tf") or 0.016)
        hw = max(h - 2.0 * tf, 1e-3)
        A = 2.0 * b * tf + hw * tw
        Iy = (b * (h ** 3) - (b - tw) * (hw ** 3)) / 12.0
        Iz = (2.0 * tf * (b ** 3) + hw * (tw ** 3)) / 12.0
        J = (2.0 * b * (tf ** 3) + hw * (tw ** 3)) / 3.0
        return {"A": A, "Iy": max(Iy, 1e-8), "Iz": max(Iz, 1e-8), "J": max(J, 1e-8)}
    # 默认矩形截面 b x h
    A = b * h
    Iy = b * (h ** 3) / 12.0
    Iz = h * (b ** 3) / 12.0
    a_max, b_min = max(b, h), min(b, h)
    beta = max(0.141, 1.0 / 3.0 - 0.21 * (b_min / a_max) * (1.0 - (b_min / a_max) ** 4 / 12.0))
    J = beta * a_max * (b_min ** 3)
    return {"A": A, "Iy": max(Iy, 1e-8), "Iz": max(Iz, 1e-8), "J": max(J, 1e-8)}


def beam_local_ke_3d(E: float, G: float, A: float, Iy: float, Iz: float, J: float, L: float) -> np.ndarray:
    """12x12 3D Euler-Bernoulli 梁柱局部刚度矩阵 [ux, uy, uz, rx, ry, rz] x 2。"""
    ke = np.zeros((12, 12), dtype=np.float64)
    L2 = L * L
    L3 = L2 * L
    ea = E * A / L
    gj = G * J / L
    # 轴向 (0, 6)
    ke[0, 0] = ke[6, 6] = ea
    ke[0, 6] = ke[6, 0] = -ea
    # 扭转 (3, 9)
    ke[3, 3] = ke[9, 9] = gj
    ke[3, 9] = ke[9, 3] = -gj
    # 绕局部 z 轴弯曲 (uy: 1,7; rz: 5,11)
    c1 = 12.0 * E * Iz / L3
    c2 = 6.0 * E * Iz / L2
    c3 = 4.0 * E * Iz / L
    c4 = 2.0 * E * Iz / L
    ke[1, 1] = ke[7, 7] = c1
    ke[1, 7] = ke[7, 1] = -c1
    ke[1, 5] = ke[5, 1] = ke[1, 11] = ke[11, 1] = c2
    ke[7, 5] = ke[5, 7] = ke[7, 11] = ke[11, 7] = -c2
    ke[5, 5] = ke[11, 11] = c3
    ke[5, 11] = ke[11, 5] = c4
    # 绕局部 y 轴弯曲 (uz: 2,8; ry: 4,10)
    d1 = 12.0 * E * Iy / L3
    d2 = 6.0 * E * Iy / L2
    d3 = 4.0 * E * Iy / L
    d4 = 2.0 * E * Iy / L
    ke[2, 2] = ke[8, 8] = d1
    ke[2, 8] = ke[8, 2] = -d1
    ke[2, 4] = ke[4, 2] = ke[2, 10] = ke[10, 2] = -d2
    ke[8, 4] = ke[4, 8] = ke[8, 10] = ke[10, 8] = d2
    ke[4, 4] = ke[10, 10] = d3
    ke[4, 10] = ke[10, 4] = d4
    return ke


def beam_transform_3d(p1: np.ndarray, p2: np.ndarray) -> Tuple[np.ndarray, float]:
    """构造 12x12 全局->局部坐标变换矩阵 R 及杆长 L。"""
    v = p2 - p1
    L = float(np.linalg.norm(v))
    if L < 1e-12:
        return np.eye(12, dtype=np.float64), 1e-12
    ex = v / L
    # 竖向柱参考向量取全局 X，其余构件参考向量取全局 Z
    if abs(ex[2]) > 0.999:
        ref = np.array([1.0, 0.0, 0.0], dtype=np.float64)
    else:
        ref = np.array([0.0, 0.0, 1.0], dtype=np.float64)
    ey = np.cross(ref, ex)
    ey /= np.linalg.norm(ey)
    ez = np.cross(ex, ey)
    R3 = np.vstack([ex, ey, ez])
    R = np.zeros((12, 12), dtype=np.float64)
    for blk in range(4):
        R[blk * 3:(blk + 1) * 3, blk * 3:(blk + 1) * 3] = R3
    return R, L


def quad_shell_ke_3d(coords: np.ndarray, E: float, nu: float, t: float, formulation: str = "allman_qm6") -> Tuple[np.ndarray, float]:
    """4 节点 3D 壳元全局 24x24 刚度矩阵。

    仅保留两种口径：
      - "allman_qm6"（默认，近 YJK NQ6* 技术路线）：Allman 二次边转角 + Taylor QM6 非协调膜（3x3 积分）+ MITC4 板 + Hughes-Brezzi 钻孔。
      - "mitc4"（精确对齐 OpenSees ShellMITC4，用于比对与后续非线性/弹塑性衔接）：Q4 膜 + MITC4 板 + Hughes-Brezzi 钻孔（2x2 积分）。
    """
    form = "mitc4" if str(formulation or "allman_qm6").strip().lower() == "mitc4" else "allman_qm6"
    use_allman = (form == "allman_qm6")
    use_qm6 = (form == "allman_qm6")
    p0, p1, p2, p3 = coords[0], coords[1], coords[2], coords[3]
    e1 = p1 - p0
    L1 = np.linalg.norm(e1)
    if L1 < 1e-12:
        return np.zeros((24, 24), dtype=np.float64), 0.0
    e1 /= L1
    e3 = np.cross(p2 - p0, p3 - p1)
    area2 = np.linalg.norm(e3)
    if area2 < 1e-12:
        return np.zeros((24, 24), dtype=np.float64), 0.0
    area = 0.5 * area2
    e3 /= area2
    e2 = np.cross(e3, e1)
    R3 = np.vstack([e1, e2, e3])

    # 局部 2D 节点坐标
    center = coords.mean(axis=0)
    loc = (coords - center) @ R3.T  # (4, 3), z ~ 0
    xy = loc[:, :2]

    # 膜本构 Dm (plane stress) 与弯曲本构 Db
    c_m = E * t / (1.0 - nu * nu)
    Dm = c_m * np.array([[1.0, nu, 0.0], [nu, 1.0, 0.0], [0.0, 0.0, 0.5 * (1.0 - nu)]], dtype=np.float64)
    Db = (t * t / 12.0) * Dm
    kappa = 5.0 / 6.0
    G = E / (2.0 * (1.0 + nu))
    Ds = kappa * G * t * np.eye(2, dtype=np.float64)
    k_drill_mat = G * t

    def _build_bs_mitc4(xi: float, eta: float, invJ: np.ndarray) -> np.ndarray:
        x0, y0 = xy[0]
        x1, y1 = xy[1]
        x2, y2 = xy[2]
        x3, y3 = xy[3]
        gXi = np.zeros(12, dtype=np.float64)
        gEt = np.zeros(12, dtype=np.float64)
        wA = 0.5 * (1.0 - eta)
        wC = 0.5 * (1.0 + eta)
        wD = 0.5 * (1.0 - xi)
        wB = 0.5 * (1.0 + xi)
        dxA, dyA = x1 - x0, y1 - y0
        gXi[0] += -0.5 * wA; gXi[1] += -0.25 * dyA * wA; gXi[2] += 0.25 * dxA * wA
        gXi[3] +=  0.5 * wA; gXi[4] += -0.25 * dyA * wA; gXi[5] += 0.25 * dxA * wA
        dxC, dyC = x2 - x3, y2 - y3
        gXi[9] += -0.5 * wC; gXi[10] += -0.25 * dyC * wC; gXi[11] += 0.25 * dxC * wC
        gXi[6] +=  0.5 * wC; gXi[7]  += -0.25 * dyC * wC; gXi[8]  += 0.25 * dxC * wC
        dxD, dyD = x3 - x0, y3 - y0
        gEt[0] += -0.5 * wD; gEt[1] += -0.25 * dyD * wD; gEt[2] += 0.25 * dxD * wD
        gEt[9] +=  0.5 * wD; gEt[10] += -0.25 * dyD * wD; gEt[11] += 0.25 * dxD * wD
        dxB, dyB = x2 - x1, y2 - y1
        gEt[3] += -0.5 * wB; gEt[4] += -0.25 * dyB * wB; gEt[5] += 0.25 * dxB * wB
        gEt[6] +=  0.5 * wB; gEt[7] += -0.25 * dyB * wB; gEt[8] += 0.25 * dxB * wB
        Bs = np.zeros((2, 24), dtype=np.float64)
        for a in range(4):
            for c in range(3):
                col_12 = 3 * a + c
                col_24 = 6 * a + 2 + c
                Bs[0, col_24] = invJ[0, 0] * gXi[col_12] + invJ[0, 1] * gEt[col_12]
                Bs[1, col_24] = invJ[1, 0] * gXi[col_12] + invJ[1, 1] * gEt[col_12]
        return Bs

    # Taylor QM6 中心点雅可比（保证任意畸变凸四边形严格通过常数应力分片检验）
    detJ0 = 0.0
    invJ0 = None
    if use_qm6:
        dN_dxi0 = np.array([-0.25, 0.25, 0.25, -0.25])
        dN_deta0 = np.array([-0.25, -0.25, 0.25, 0.25])
        J0 = np.array([
            [np.dot(dN_dxi0, xy[:, 0]), np.dot(dN_dxi0, xy[:, 1])],
            [np.dot(dN_deta0, xy[:, 0]), np.dot(dN_deta0, xy[:, 1])],
        ])
        detJ0 = float(np.linalg.det(J0))
        if detJ0 > 1e-14:
            invJ0 = np.linalg.inv(J0)
        else:
            use_qm6 = False

    Ke_loc = np.zeros((24, 24), dtype=np.float64)
    K_ma = np.zeros((12, 4), dtype=np.float64) if use_qm6 else None
    K_aa = np.zeros((4, 4), dtype=np.float64) if use_qm6 else None
    K_mem = np.zeros((12, 12), dtype=np.float64)
    mdofs = [0, 1, 5, 6, 7, 11, 12, 13, 17, 18, 19, 23]
    edges = [(0, 1), (1, 2), (2, 3), (3, 0)]
    dx_e = [xy[j, 0] - xy[i, 0] for i, j in edges]
    dy_e = [xy[j, 1] - xy[i, 1] for i, j in edges]
    gp2 = [-1.0 / math.sqrt(3.0), 1.0 / math.sqrt(3.0)]

    # 1) 板弯曲 + MITC4 假定自然剪切应变（2x2 满积分）
    for xi in gp2:
        for eta in gp2:
            dN_dxi = 0.25 * np.array([-(1 - eta), (1 - eta), (1 + eta), -(1 + eta)])
            dN_deta = 0.25 * np.array([-(1 - xi), -(1 + xi), (1 + xi), (1 - xi)])
            J = np.array([
                [np.dot(dN_dxi, xy[:, 0]), np.dot(dN_dxi, xy[:, 1])],
                [np.dot(dN_deta, xy[:, 0]), np.dot(dN_deta, xy[:, 1])],
            ])
            detJ = np.linalg.det(J)
            if detJ <= 1e-14:
                continue
            invJ = np.linalg.inv(J)
            dN = invJ @ np.vstack([dN_dxi, dN_deta])
            Bb = np.zeros((3, 24), dtype=np.float64)
            for a in range(4):
                nx, ny = dN[0, a], dN[1, a]
                b = 6 * a
                Bb[0, b + 4] = nx
                Bb[1, b + 3] = -ny
                Bb[2, b + 4] = ny
                Bb[2, b + 3] = -nx
            Bs = _build_bs_mitc4(xi, eta, invJ)
            Ke_loc += (Bb.T @ Db @ Bb + Bs.T @ Ds @ Bs) * detJ

    # 2) 膜刚度 + Hughes-Brezzi 耦合钻孔刚度（Allman 模式用 3x3 积分，Q4/QM6 用 2x2 积分）
    if use_allman:
        m_pts = [-math.sqrt(0.6), 0.0, math.sqrt(0.6)]
        m_wts = [5.0 / 9.0, 8.0 / 9.0, 5.0 / 9.0]
    else:
        m_pts = gp2
        m_wts = [1.0, 1.0]

    for xi, wx in zip(m_pts, m_wts):
        for eta, wy in zip(m_pts, m_wts):
            w = wx * wy
            N = 0.25 * np.array([(1 - xi) * (1 - eta), (1 + xi) * (1 - eta), (1 + xi) * (1 + eta), (1 - xi) * (1 + eta)])
            dN_dxi = 0.25 * np.array([-(1 - eta), (1 - eta), (1 + eta), -(1 + eta)])
            dN_deta = 0.25 * np.array([-(1 - xi), -(1 + xi), (1 + xi), (1 - xi)])
            J = np.array([
                [np.dot(dN_dxi, xy[:, 0]), np.dot(dN_dxi, xy[:, 1])],
                [np.dot(dN_deta, xy[:, 0]), np.dot(dN_deta, xy[:, 1])],
            ])
            detJ = np.linalg.det(J)
            if detJ <= 1e-14:
                continue
            invJ = np.linalg.inv(J)
            dN = invJ @ np.vstack([dN_dxi, dN_deta])
            Bm12 = np.zeros((3, 12), dtype=np.float64)
            Bdr12 = np.zeros(12, dtype=np.float64)
            for a in range(4):
                nx, ny = dN[0, a], dN[1, a]
                Bm12[0, 3 * a] = nx
                Bm12[1, 3 * a + 1] = ny
                Bm12[2, 3 * a] = ny
                Bm12[2, 3 * a + 1] = nx
                Bdr12[3 * a] = 0.5 * ny
                Bdr12[3 * a + 1] = -0.5 * nx
                Bdr12[3 * a + 2] = N[a]
            if use_allman:
                dNb_xi = np.array([-xi * (1.0 - eta), 0.5 * (1.0 - eta * eta), -xi * (1.0 + eta), -0.5 * (1.0 - eta * eta)])
                dNb_et = np.array([-0.5 * (1.0 - xi * xi), -eta * (1.0 + xi), 0.5 * (1.0 - xi * xi), -eta * (1.0 - xi)])
                dNb = invJ @ np.vstack([dNb_xi, dNb_et])
                for k_e, (ni, nj) in enumerate(edges):
                    bx, by = dNb[0, k_e], dNb[1, k_e]
                    du_x = 0.125 * dy_e[k_e] * bx
                    du_y = 0.125 * dy_e[k_e] * by
                    dv_x = -0.125 * dx_e[k_e] * bx
                    dv_y = -0.125 * dx_e[k_e] * by
                    for n_idx, sgn in ((nj, 1.0), (ni, -1.0)):
                        col = 3 * n_idx + 2
                        Bm12[0, col] += sgn * du_x
                        Bm12[1, col] += sgn * dv_y
                        Bm12[2, col] += sgn * (du_y + dv_x)
                        Bdr12[col] += sgn * (-0.5 * (dv_x - du_y))
            K_mem += (Bm12.T @ Dm @ Bm12 + k_drill_mat * np.outer(Bdr12, Bdr12)) * (detJ * w)
            if use_qm6 and invJ0 is not None:
                sc = detJ0 / detJ
                n5x, n5y = sc * (invJ0[0, 0] * (-2.0 * xi)), sc * (invJ0[1, 0] * (-2.0 * xi))
                n6x, n6y = sc * (invJ0[0, 1] * (-2.0 * eta)), sc * (invJ0[1, 1] * (-2.0 * eta))
                Gm = np.array([
                    [n5x, 0.0, n6x, 0.0],
                    [0.0, n5y, 0.0, n6y],
                    [n5y, n5x, n6y, n6x],
                ], dtype=np.float64)
                DmGm = Dm @ Gm
                K_ma += (Bm12.T @ DmGm) * (detJ * w)
                K_aa += (Gm.T @ DmGm) * (detJ * w)

    if use_qm6 and K_ma is not None and K_aa is not None:
        try:
            K_mem -= K_ma @ np.linalg.solve(K_aa, K_ma.T)
        except np.linalg.LinAlgError:
            pass

    for i12 in range(12):
        gi = mdofs[i12]
        for j12 in range(12):
            Ke_loc[gi, mdofs[j12]] += K_mem[i12, j12]

    # 24x24 变换至全局坐标
    T = np.zeros((24, 24), dtype=np.float64)
    for blk in range(8):
        T[blk * 3:(blk + 1) * 3, blk * 3:(blk + 1) * 3] = R3
    Ke_glob = T.T @ Ke_loc @ T
    return Ke_glob, area


def build_backend_mesh(snapshot: Dict[str, Any]) -> Dict[str, Any]:
    """根据 model.db 宏观模型快照执行后端统一网格剖分。"""
    D = snapshot.get("D") or {}
    model = snapshot.get("model") or {}
    is_3d = str(D.get("dim") or "3d").lower() != "2d"
    nsub_default = max(1, int(D.get("NSUB") or 1))
    amesh_default = max(1, int(D.get("AMESH") or 1))
    hmax = float(D.get("HMAX") if D.get("HMAX") is not None else 1.0)

    macro_nodes = model.get("nodes") or []
    macro_members = model.get("members") or []
    macro_areas = model.get("areas") or []
    mem_mat = snapshot.get("memMat") or {}
    mem_sec = snapshot.get("memSec") or {}
    area_mat = snapshot.get("areaMat") or {}
    area_sec = snapshot.get("areaSec") or {}

    # 空间哈希共节点器（容差 1e-4 m）
    nodes_xyz: List[Tuple[float, float, float]] = []
    node_bucket: Dict[Tuple[int, int, int], int] = {}
    macro_id_to_idx: Dict[int, int] = {}
    node_ids_arr: List[int] = []
    fixed_dofs_map: Dict[int, List[bool]] = {}

    def get_or_add_node(x: float, y: float, z: float, macro_id: int = -1) -> int:
        key = (int(round(x * 1e4)), int(round(y * 1e4)), int(round(z * 1e4)))
        idx = node_bucket.get(key)
        if idx is not None:
            if macro_id >= 0:
                macro_id_to_idx[macro_id] = idx
            return idx
        idx = len(nodes_xyz)
        nodes_xyz.append((float(x), float(y), float(z)))
        node_bucket[key] = idx
        node_ids_arr.append(int(macro_id))
        if macro_id >= 0:
            macro_id_to_idx[macro_id] = idx
        return idx

    for n in macro_nodes:
        nid = int(n["id"])
        x = float(n.get("x", 0.0))
        y = float(n.get("y", 0.0)) if is_3d else 0.0
        z = float(n.get("z", n.get("y", 0.0))) if is_3d else float(n.get("z", n.get("y", 0.0)))
        idx = get_or_add_node(x, y, z, macro_id=nid)
        bc = n.get("bc") or {}
        if any(bc.values()):
            fixed_dofs_map[idx] = [
                bool(bc.get("ux")),
                bool(bc.get("uy")),
                bool(bc.get("uz")),
                bool(bc.get("rx")),
                bool(bc.get("ry")),
                bool(bc.get("rz")),
            ]

    # 1. 墙/板面单元剖分（规则四边形网格按 HMAX/AMESH 剖分）
    shells: List[Dict[str, Any]] = []
    shell_conn_rows: List[Tuple[int, int, int, int, int]] = []
    for a_idx, a in enumerate(macro_areas):
        aid = str(a.get("id", a_idx + 1))
        nids = a.get("nodes") or []
        if len(nids) != 4:
            continue
        pts = [np.array(nodes_xyz[macro_id_to_idx[int(nid)]], dtype=np.float64) for nid in nids if int(nid) in macro_id_to_idx]
        if len(pts) != 4:
            continue
        L_u = 0.5 * (float(np.linalg.norm(pts[1] - pts[0])) + float(np.linalg.norm(pts[2] - pts[3])))
        L_v = 0.5 * (float(np.linalg.norm(pts[3] - pts[0])) + float(np.linalg.norm(pts[2] - pts[1])))
        if hmax > 1e-6:
            nu_div = max(amesh_default, int(math.ceil(L_u / hmax)))
            nv_div = max(amesh_default, int(math.ceil(L_v / hmax)))
        else:
            nu_div, nv_div = amesh_default, amesh_default

        # 构造 (nu_div+1) x (nv_div+1) 双线性插值节点网格
        grid = []
        for iv in range(nv_div + 1):
            v = iv / nv_div
            row = []
            for iu in range(nu_div + 1):
                u = iu / nu_div
                p = ((1 - u) * (1 - v) * pts[0] + u * (1 - v) * pts[1]
                     + u * v * pts[2] + (1 - u) * v * pts[3])
                row.append(get_or_add_node(p[0], p[1], p[2]))
            grid.append(row)

        # 若剪力墙/板某边界两端宏观角点均存在支座约束，则该边细分中间节点自动继承公共支座约束
        def _inherit_edge_bc(edge_nodes, c0, c1):
            bc0 = fixed_dofs_map.get(c0)
            bc1 = fixed_dofs_map.get(c1)
            if not bc0 or not bc1:
                return
            common = [bool(bc0[k] and bc1[k]) for k in range(6)]
            if not any(common):
                return
            for en in edge_nodes:
                cur = fixed_dofs_map.get(en)
                if cur:
                    fixed_dofs_map[en] = [bool(cur[k] or common[k]) for k in range(6)]
                else:
                    fixed_dofs_map[en] = list(common)

        _inherit_edge_bc(grid[0][1:-1], grid[0][0], grid[0][-1])
        _inherit_edge_bc(grid[-1][1:-1], grid[-1][0], grid[-1][-1])
        _inherit_edge_bc([grid[r][0] for r in range(1, nv_div)], grid[0][0], grid[-1][0])
        _inherit_edge_bc([grid[r][-1] for r in range(1, nv_div)], grid[0][-1], grid[-1][-1])

        mat = area_mat.get(aid) or a.get("mat") or {}
        sec = area_sec.get(aid) or a.get("sec") or {}
        E = float(mat.get("E") or 3.25e7)
        nu = float(mat.get("nu") if mat.get("nu") is not None else 0.2)
        gamma = float(mat.get("gamma") if mat.get("gamma") is not None else 25.0)
        t = float(sec.get("t") or a.get("t") or 0.25)
        story_id = str(a.get("storyId") or a.get("storyNo") or "0")

        for iv in range(nv_div):
            for iu in range(nu_div):
                n0 = grid[iv][iu]
                n1 = grid[iv][iu + 1]
                n2 = grid[iv + 1][iu + 1]
                n3 = grid[iv + 1][iu]
                shells.append({
                    "area_id": int(a.get("id", a_idx + 1)),
                    "nodes": (n0, n1, n2, n3),
                    "E": E, "nu": nu, "t": t, "gamma": gamma, "story_id": story_id,
                })
                shell_conn_rows.append((int(a.get("id", a_idx + 1)), n0, n1, n2, n3))

    # 2. 梁柱杆件细分
    beams: List[Dict[str, Any]] = []
    beam_conn_rows: List[Tuple[int, int, int]] = []
    for m_idx, m in enumerate(macro_members):
        mid = str(m.get("id", m_idx + 1))
        ia = macro_id_to_idx.get(int(m["a"]))
        ib = macro_id_to_idx.get(int(m["b"]))
        if ia is None or ib is None or ia == ib:
            continue
        pa = np.array(nodes_xyz[ia], dtype=np.float64)
        pb = np.array(nodes_xyz[ib], dtype=np.float64)
        mat = mem_mat.get(mid) or {}
        sec = mem_sec.get(mid) or {}
        E = float(mat.get("E") or 3.0e7)
        nu = float(mat.get("nu") if mat.get("nu") is not None else 0.2)
        G = float(mat.get("G") or (E / (2.0 * (1.0 + nu))))
        gamma = float(mat.get("gamma") if mat.get("gamma") is not None else 25.0)
        props = section_props_3d(sec)

        sub_nodes = [ia]
        for k in range(1, nsub_default):
            t_frac = k / nsub_default
            p = (1.0 - t_frac) * pa + t_frac * pb
            sub_nodes.append(get_or_add_node(p[0], p[1], p[2]))
        sub_nodes.append(ib)

        for k in range(len(sub_nodes) - 1):
            na, nb = sub_nodes[k], sub_nodes[k + 1]
            beams.append({
                "member_id": int(m.get("id", m_idx + 1)),
                "sub_idx": k,
                "n_subs": len(sub_nodes) - 1,
                "a": na, "b": nb,
                "E": E, "G": G, "gamma": gamma,
                "A": props["A"], "Iy": props["Iy"], "Iz": props["Iz"], "J": props["J"],
            })
            beam_conn_rows.append((int(m.get("id", m_idx + 1)), na, nb))

    # 3. 刚性隔板主从关系提取
    diaph_raw = (model.get("storyMeta") or {}).get("diaphragms") or model.get("diaphragms") or []
    diaphragms = []
    for d in diaph_raw:
        if d.get("mode", "rigid") != "rigid":
            continue
        idxs = [macro_id_to_idx[int(nid)] for nid in (d.get("nodeIds") or []) if int(nid) in macro_id_to_idx]
        idxs = sorted(set(idxs))
        if len(idxs) >= 2:
            diaphragms.append({
                "name": str(d.get("name") or ""),
                "z": float(d.get("z") or 0.0),
                "master": idxs[0],
                "slaves": idxs[1:],
            })

    nodes_np = np.array(nodes_xyz, dtype=np.float64)
    return {
        "is_3d": is_3d,
        "nodes_xyz": nodes_np,
        "node_ids": np.array(node_ids_arr, dtype=np.int32),
        "macro_id_to_idx": macro_id_to_idx,
        "fixed_dofs_map": fixed_dofs_map,
        "beams": beams,
        "shells": shells,
        "beam_conn": np.array(beam_conn_rows, dtype=np.uint32) if beam_conn_rows else np.zeros((0, 3), dtype=np.uint32),
        "shell_conn": np.array(shell_conn_rows, dtype=np.uint32) if shell_conn_rows else np.zeros((0, 5), dtype=np.uint32),
        "diaphragms": diaphragms,
        "ndof": len(nodes_xyz) * 6,
    }
