/* FrameLab 筏板基础核心引擎（零 DOM，支持浏览器与 Node.js 无头运行）
 * ------------------------------------------------------------------
 * 依据规范：
 *   - GB 50007-2011《建筑地基基础设计规范》（承载力深宽修正 §5.2.4、沉降 §5.3、抗浮 §5.4.3）
 *   - JGJ 6-2011《高层建筑筏形与箱形基础技术规范》（偏心距 §5.1.3、受冲切 §6.2.2~6.2.3、受剪 §6.2.4）
 *   - JGJ 94-2008《建筑桩基技术规范》（单桩承载力与桩筏刚度）
 *   - GB 50010-2010(2015)《混凝土结构设计规范》（配筋、局部受压 §6.6、裂缝宽度 §7.1）
 *   - GB 55003-2021《建筑与市政地基基础通用规范》
 *
 * 力学模型：
 *   - 复用 FrameSolver 3D 6-DOF Mindlin-Reissner 厚板壳单元 + Winkler 面弹簧（叠加桩/锚杆点弹簧）
 *   - 可选地基梁（与筏板共节点连接）
 *   - 单位统一：长度 m，力 kN，弯矩 kN·m（板弯矩 kN·m/m），剪力 kN/m，应力/反力 kPa，基床系数 kN/m³，沉降 mm
 */
(function (global) {
  "use strict";

  var VERSION = "1.0.0";

  var CONC = {
    C25: { label: "C25", fcu: 25, fc: 11.9, ft: 1.27, ftk: 1.78, E: 2.80e7, nu: 0.20 },
    C30: { label: "C30", fcu: 30, fc: 14.3, ft: 1.43, ftk: 2.01, E: 3.00e7, nu: 0.20 },
    C35: { label: "C35", fcu: 35, fc: 16.7, ft: 1.57, ftk: 2.20, E: 3.15e7, nu: 0.20 },
    C40: { label: "C40", fcu: 40, fc: 19.1, ft: 1.71, ftk: 2.39, E: 3.25e7, nu: 0.20 },
    C45: { label: "C45", fcu: 45, fc: 21.1, ft: 1.80, ftk: 2.51, E: 3.35e7, nu: 0.20 },
    C50: { label: "C50", fcu: 50, fc: 23.1, ft: 1.89, ftk: 2.64, E: 3.45e7, nu: 0.20 },
    C55: { label: "C55", fcu: 55, fc: 25.3, ft: 1.96, ftk: 2.74, E: 3.55e7, nu: 0.20 },
    C60: { label: "C60", fcu: 60, fc: 27.5, ft: 2.04, ftk: 2.85, E: 3.60e7, nu: 0.20 }
  };

  var REBAR = {
    HRB335: { label: "HRB335", fy: 300, Es: 2.0e5, tag: "B" },
    HRB400: { label: "HRB400", fy: 360, Es: 2.0e5, tag: "C" },
    HRB500: { label: "HRB500", fy: 435, Es: 2.0e5, tag: "E" }
  };

  var SOIL_PRESETS = {
    fill:     { label: "素填土",   k: 8000,   fak: 90,  etaB: 0.0, etaD: 1.0, gamma: 17.5, gammaM: 17.5, Es: 4.0 },
    softClay: { label: "软粘土",   k: 10000,  fak: 110, etaB: 0.0, etaD: 1.0, gamma: 18.0, gammaM: 18.0, Es: 5.5 },
    clay:     { label: "粉质粘土", k: 20000,  fak: 180, etaB: 0.3, etaD: 1.6, gamma: 18.5, gammaM: 18.0, Es: 10.0 },
    silt:     { label: "粉土",     k: 25000,  fak: 200, etaB: 0.5, etaD: 2.0, gamma: 18.8, gammaM: 18.5, Es: 12.0 },
    sand:     { label: "中粗砂",   k: 35000,  fak: 260, etaB: 2.0, etaD: 3.0, gamma: 19.5, gammaM: 19.0, Es: 18.0 },
    gravel:   { label: "卵砾石",   k: 55000,  fak: 360, etaB: 3.0, etaD: 4.4, gamma: 20.5, gammaM: 19.5, Es: 28.0 },
    rock:     { label: "强风化岩", k: 100000, fak: 500, etaB: 0.0, etaD: 0.0, gamma: 22.5, gammaM: 20.0, Es: 65.0 }
  };

  var BAR_DIAS = [12, 14, 16, 18, 20, 22, 25, 28, 32];
  var BAR_SPACINGS = [100, 120, 150, 180, 200];

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clone(x) { return x == null ? null : JSON.parse(JSON.stringify(x)); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round3(v) { return Math.round(v * 1000) / 1000; }
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  /* ================= 1. 数据结构与参数计算 ================= */

  function computeBearingCapacity(params) {
    var p = params || {};
    var fak = Math.max(0, num(p.fak, 180));
    var etaB = Math.max(0, num(p.etaB, 0.3));
    var etaD = Math.max(0, num(p.etaD, 1.6));
    var gamma = Math.max(0, num(p.gamma, 18.5));
    var gammaM = Math.max(0, num(p.gammaM, 18.0));
    var bRaw = Math.max(0.5, num(p.bRef, 6.0));
    var bUse = clamp(bRaw, 3.0, 6.0);
    var dUse = Math.max(0.5, num(p.embedDepth, 2.0));
    var fa = fak + etaB * gamma * (bUse - 3.0) + etaD * gammaM * (dUse - 0.5);
    var formula = "fa = fak + ηb·γ·(b-3) + ηd·γm·(d-0.5) = " +
      fak.toFixed(1) + " + " + etaB.toFixed(2) + "×" + gamma.toFixed(1) + "×(" + bUse.toFixed(1) + "-3) + " +
      etaD.toFixed(2) + "×" + gammaM.toFixed(1) + "×(" + dUse.toFixed(2) + "-0.5) = " + fa.toFixed(1) + " kPa";
    return { fa: round2(fa), faMax: round2(fa * 1.2), bUse: bUse, dUse: dUse, formula: formula };
  }

  function defaultParams() {
    var p = {
      conc: "C35",
      rebar: "HRB400",
      coverBottom: 50,
      coverTop: 25,
      embedDepth: 2.0,
      groundElev: 0.0,
      zBottom: -2.0,
      soilType: "clay",
      fak: 180,
      etaB: 0.3,
      etaD: 1.6,
      gamma: 18.5,
      gammaM: 18.0,
      bRef: 6.0,
      fa: 0,
      k: 20000,
      waterLevel: -1.5,
      kwMin: 1.05,
      overburden: 15.0,
      includeSelfWeight: true,
      includeBuoyancy: false,
      considerSuperStiff: false,
      combos: { sls: true, uls: true, quasi: true, antiFloat: true },
      psiQ: 0.5,
      gammaG: 1.3,
      gammaQ: 1.5,
      gammaW: 1.5,
      gammaE: 1.4,
      crackLimit: 0.30,
      Es: 10.0,
      znDepth: 15.0,
      solverEngine: "local"
    };
    p.fa = computeBearingCapacity(p).fa;
    return p;
  }

  function createFoundation(init) {
    var base = {
      version: 1,
      params: defaultParams(),
      rafts: [],
      piers: [],
      thickenZones: [],
      sumps: [],
      postPourStrips: [],
      kZones: [],
      beams: [],
      piles: [],
      loads: {
        fromSuper: true,
        superSumN: 0,
        superPoints: [],
        extra: []
      },
      mesh: {
        size: 1.0,
        forceColNodes: true,
        data: null
      },
      cuts: [],
      rebarPlan: {
        baseXBot: { dia: 16, spacing: 150 },
        baseYBot: { dia: 16, spacing: 150 },
        baseXTop: { dia: 14, spacing: 150 },
        baseYTop: { dia: 14, spacing: 150 },
        grouped: null
      },
      stepState: {
        activeStep: 1,
        completed: {},
        dirtyFrom: null
      },
      checks: null,
      results: null
    };
    if (init && typeof init === "object") {
      if (init.params) { Object.assign(base.params, init.params); }
      base.params.fa = computeBearingCapacity(base.params).fa;
      ["rafts", "piers", "thickenZones", "sumps", "postPourStrips", "kZones", "beams", "piles", "cuts"].forEach(function (k) {
        if (Array.isArray(init[k])) { base[k] = clone(init[k]); }
      });
      if (init.loads) {
        base.loads = Object.assign(base.loads, clone(init.loads));
        if (!Array.isArray(base.loads.superPoints)) { base.loads.superPoints = []; }
        if (!Array.isArray(base.loads.extra)) { base.loads.extra = []; }
      }
      if (init.mesh) { base.mesh = Object.assign(base.mesh, clone(init.mesh)); }
      if (init.rebarPlan) { base.rebarPlan = Object.assign(base.rebarPlan, clone(init.rebarPlan)); }
      if (init.stepState) { base.stepState = Object.assign(base.stepState, clone(init.stepState)); }
      if (init.checks) { base.checks = clone(init.checks); }
      if (init.results) { base.results = clone(init.results); }
    }
    return base;
  }

  function markDirty(fnd, fromStep) {
    if (!fnd) { return; }
    if (!fnd.stepState) { fnd.stepState = { activeStep: 1, completed: {}, dirtyFrom: null }; }
    var cur = fnd.stepState.dirtyFrom;
    if (cur == null || fromStep < cur) { fnd.stepState.dirtyFrom = fromStep; }
    for (var s = fromStep; s <= 6; s++) {
      if (fnd.stepState.completed) { delete fnd.stepState.completed[s]; }
    }
    if (fromStep <= 4 && fnd.mesh) { fnd.mesh.data = null; }
    if (fromStep <= 5) { fnd.results = null; }
  }

  /* ================= 2. 几何工具（多边形/面积/点内判定/外包/偏移） ================= */

  function polyArea(pts) {
    if (!pts || pts.length < 3) { return 0; }
    var s = 0;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return 0.5 * s;
  }

  function ensureCCW(pts) {
    if (!pts || pts.length < 3) { return pts || []; }
    var copy = pts.map(function (p) { return [Number(p[0]), Number(p[1])]; });
    if (polyArea(copy) < 0) { copy.reverse(); }
    return copy;
  }

  function polyCentroid(pts) {
    var a = polyArea(pts);
    if (Math.abs(a) < 1e-12) {
      var sx = 0, sy = 0;
      for (var k = 0; k < pts.length; k++) { sx += pts[k][0]; sy += pts[k][1]; }
      return [sx / Math.max(1, pts.length), sy / Math.max(1, pts.length)];
    }
    var cx = 0, cy = 0;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i], q = pts[(i + 1) % pts.length];
      var cr = p[0] * q[1] - q[0] * p[1];
      cx += (p[0] + q[0]) * cr;
      cy += (p[1] + q[1]) * cr;
    }
    return [cx / (6 * a), cy / (6 * a)];
  }

  function polyBBox(pts) {
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    (pts || []).forEach(function (p) {
      if (p[0] < minX) { minX = p[0]; }
      if (p[0] > maxX) { maxX = p[0]; }
      if (p[1] < minY) { minY = p[1]; }
      if (p[1] > maxY) { maxY = p[1]; }
    });
    return { minX: minX, maxX: maxX, minY: minY, maxY: maxY, w: maxX - minX, h: maxY - minY };
  }

  function pointOnSegment(px, py, ax, ay, bx, by, tol) {
    tol = tol == null ? 1e-6 : tol;
    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    if (len2 < 1e-14) { return Math.hypot(px - ax, py - ay) <= tol; }
    var t = ((px - ax) * dx + (py - ay) * dy) / len2;
    if (t < -1e-6 || t > 1 + 1e-6) { return false; }
    var projX = ax + clamp(t, 0, 1) * dx, projY = ay + clamp(t, 0, 1) * dy;
    return Math.hypot(px - projX, py - projY) <= tol;
  }

  function pointInPoly(px, py, pts, includeBoundary) {
    if (!pts || pts.length < 3) { return false; }
    if (includeBoundary !== false) {
      for (var e = 0; e < pts.length; e++) {
        var a = pts[e], b = pts[(e + 1) % pts.length];
        if (pointOnSegment(px, py, a[0], a[1], b[0], b[1], 1e-5)) { return true; }
      }
    }
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1];
      var xj = pts[j][0], yj = pts[j][1];
      var intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-18) + xi);
      if (intersect) { inside = !inside; }
    }
    return inside;
  }

  function pointInRaft(px, py, raft) {
    if (!raft || !pointInPoly(px, py, raft.pts, true)) { return false; }
    var holes = raft.holes || [];
    for (var i = 0; i < holes.length; i++) {
      if (pointInPoly(px, py, holes[i].pts, false)) { return false; }
    }
    return true;
  }

  function rectPoly(x1, y1, x2, y2) {
    var loX = Math.min(x1, x2), hiX = Math.max(x1, x2);
    var loY = Math.min(y1, y2), hiY = Math.max(y1, y2);
    return [[loX, loY], [hiX, loY], [hiX, hiY], [loX, hiY]];
  }

  /**
   * 沿多边形外法线等距偏移（适用于外包扩大或整边外挑修改）
   */
  function offsetPolygon(pts, dist) {
    var ccw = ensureCCW(pts);
    var n = ccw.length;
    if (n < 3 || Math.abs(dist) < 1e-9) { return ccw; }
    var out = [];
    for (var i = 0; i < n; i++) {
      var prev = ccw[(i - 1 + n) % n];
      var curr = ccw[i];
      var next = ccw[(i + 1) % n];
      var e1x = curr[0] - prev[0], e1y = curr[1] - prev[1];
      var l1 = Math.hypot(e1x, e1y) || 1;
      var n1x = e1y / l1, n1y = -e1x / l1; // CCW 外法线
      var e2x = next[0] - curr[0], e2y = next[1] - curr[1];
      var l2 = Math.hypot(e2x, e2y) || 1;
      var n2x = e2y / l2, n2y = -e2x / l2;
      var bx = n1x + n2x, by = n1y + n2y;
      var bl = Math.hypot(bx, by);
      if (bl < 1e-6) {
        out.push([round3(curr[0] + n1x * dist), round3(curr[1] + n1y * dist)]);
      } else {
        bx /= bl; by /= bl;
        var cosHalf = Math.max(0.25, bx * n1x + by * n1y);
        var scale = dist / cosHalf;
        out.push([round3(curr[0] + bx * scale), round3(curr[1] + by * scale)]);
      }
    }
    return out;
  }

  /**
   * 单边偏移（将多边形第 edgeIdx 条边沿外法线平移 dist）
   */
  function offsetEdge(pts, edgeIdx, dist) {
    var ccw = ensureCCW(pts);
    var n = ccw.length;
    if (n < 3 || edgeIdx < 0 || edgeIdx >= n) { return ccw; }
    var a = ccw[edgeIdx], b = ccw[(edgeIdx + 1) % n];
    var dx = b[0] - a[0], dy = b[1] - a[1];
    var len = Math.hypot(dx, dy) || 1;
    var nx = dy / len, ny = -dx / len;
    var res = ccw.map(function (p) { return [p[0], p[1]]; });
    res[edgeIdx] = [round3(a[0] + nx * dist), round3(a[1] + ny * dist)];
    res[(edgeIdx + 1) % n] = [round3(b[0] + nx * dist), round3(b[1] + ny * dist)];
    return res;
  }

  /**
   * 沿底层柱/墙自动外包生成筏板轮廓（矩形外包或凸包外扩 cantilever）
   */
  function autoOutlineFromLoads(fnd, cantilever, opts) {
    opts = opts || {};
    var c = Math.max(0, num(cantilever, 1.0));
    var pts = [];
    (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
      var hbx = (num(sp.bx, 0.5)) * 0.5;
      var hby = (num(sp.by, 0.5)) * 0.5;
      pts.push([sp.x - hbx, sp.y - hby], [sp.x + hbx, sp.y - hby],
               [sp.x + hbx, sp.y + hby], [sp.x - hbx, sp.y + hby]);
    });
    if (!pts.length) { return null; }
    var bb = polyBBox(pts);
    var poly;
    if (opts.mode === "convex" && pts.length >= 3) {
      // 单调链凸包
      var sorted = pts.slice().sort(function (a, b) { return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]; });
      function cross(o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); }
      var lower = [], upper = [];
      for (var i = 0; i < sorted.length; i++) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], sorted[i]) <= 0) { lower.pop(); }
        lower.push(sorted[i]);
      }
      for (var j = sorted.length - 1; j >= 0; j--) {
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], sorted[j]) <= 0) { upper.pop(); }
        upper.push(sorted[j]);
      }
      upper.pop(); lower.pop();
      poly = offsetPolygon(lower.concat(upper), c);
    } else {
      // 柱中心外扩（若 opts.fromCenter=true，按柱中心外挑 c；默认按柱边外挑 c，与 D1 验收 27m+2*1m=29m 一致）
      if (opts.fromCenter !== false) {
        var cbb = polyBBox((fnd.loads.superPoints || []).map(function (sp) { return [sp.x, sp.y]; }));
        poly = rectPoly(round3(cbb.minX - c), round3(cbb.minY - c), round3(cbb.maxX + c), round3(cbb.maxY + c));
      } else {
        poly = rectPoly(round3(bb.minX - c), round3(bb.minY - c), round3(bb.maxX + c), round3(bb.maxY + c));
      }
    }
    var h = num(opts.h, 1.0);
    var id = "R" + ((fnd.rafts || []).length + 1);
    var raft = {
      id: id,
      name: "筏板 " + id,
      pts: poly,
      h: h,
      zBottom: num(fnd.params && fnd.params.zBottom, -2.0),
      conc: null,
      k: null,
      holes: []
    };
    if (opts.replace !== false) {
      fnd.rafts = [raft];
    } else {
      fnd.rafts.push(raft);
    }
    markDirty(fnd, 4);
    return raft;
  }

  /* ================= 3. 上部荷载读取 ================= */

  /**
   * 从上部结构模型与已求解结果读取底层柱/墙底反力
   * @param {Object} fnd - foundation 对象
   * @param {Object} superCtx - { model, caseAna, ana, memSec, areaSec, yjkProject }
   */
  function extractSuperLoads(fnd, superCtx) {
    if (!fnd || !superCtx || !superCtx.model) {
      return { ok: false, error: "无可用上部结构模型", count: 0, sumN: 0, diffPct: 0 };
    }
    var model = superCtx.model;
    var nodes = model.nodes || [];
    if (!nodes.length) {
      return { ok: false, error: "上部结构无节点", count: 0, sumN: 0, diffPct: 0 };
    }
    var minZ = Infinity;
    nodes.forEach(function (n) {
      var z = isFinite(n.z) ? n.z : 0;
      if (z < minZ) { minZ = z; }
    });
    // 找底层支座节点（z 接近 minZ 且有竖向约束）
    var baseNodes = nodes.filter(function (n) {
      var z = isFinite(n.z) ? n.z : 0;
      var bc = n.bc || {};
      var hasSupport = !!(bc.uz || bc.ux || bc.uy);
      return hasSupport && Math.abs(z - minZ) <= 0.25;
    });
    if (!baseNodes.length) {
      baseNodes = nodes.filter(function (n) {
        var bc = n.bc || {};
        return !!(bc.uz || bc.ux || bc.uy);
      });
    }
    // 推断每个底层节点的柱/墙截面尺寸
    var memSec = superCtx.memSec || {};
    var areaSec = superCtx.areaSec || {};
    var secByNode = {};
    (model.members || []).forEach(function (m) {
      var sec = memSec[m.id] || {};
      var bx = 0.5, by = 0.5;
      if (sec.type === "circle") { bx = by = num(sec.d, 0.5); }
      else if (sec.type === "I") { bx = num(sec.b, 0.3); by = num(sec.h, 0.5); }
      else { bx = num(sec.b, 0.5); by = num(sec.h, 0.5); }
      if (!secByNode[m.a]) { secByNode[m.a] = { kind: "col", bx: bx, by: by, mid: m.id }; }
      if (!secByNode[m.b]) { secByNode[m.b] = { kind: "col", bx: bx, by: by, mid: m.id }; }
    });
    (model.areas || []).forEach(function (a) {
      if (a.etype !== "shell") { return; }
      var sec = areaSec[a.id] || {};
      var t = num(sec.t, 0.25);
      (a.nodes || []).forEach(function (nid) {
        if (!secByNode[nid]) { secByNode[nid] = { kind: "wall", bx: t, by: t, aid: a.id }; }
      });
    });

    // 整理各工况求解结果
    var caseMap = {};
    if (superCtx.caseAna && typeof superCtx.caseAna === "object") {
      Object.keys(superCtx.caseAna).forEach(function (cid) {
        var ca = superCtx.caseAna[cid];
        if (ca && ca.reactions && ca.reactions.byNode) { caseMap[cid] = ca; }
      });
    }
    if (!Object.keys(caseMap).length && superCtx.ana && superCtx.ana.reactions && superCtx.ana.reactions.byNode) {
      caseMap.D = superCtx.ana;
    }
    var caseIds = Object.keys(caseMap);
    var superPoints = [];
    var sumND = 0, superTotalD = 0;

    if (caseIds.length) {
      var refCase = caseMap.D || caseMap[caseIds[0]];
      if (refCase && refCase.reactions) {
        Object.keys(refCase.reactions.byNode || {}).forEach(function (nid) {
          superTotalD += num(refCase.reactions.byNode[nid].rz, 0);
        });
      }
    }

    baseNodes.forEach(function (n, idx) {
      var info = secByNode[n.id] || { kind: "col", bx: 0.5, by: 0.5 };
      var cases = {};
      caseIds.forEach(function (cid) {
        var rb = (caseMap[cid].reactions && caseMap[cid].reactions.byNode && caseMap[cid].reactions.byNode[n.id]) || null;
        if (rb) {
          // 支座反力 rz>0 向上，柱传递给基础的竖向力 N = rz 向下
          cases[cid] = {
            N: round2(num(rb.rz, 0)),
            Mx: round2(-num(rb.rmx, 0)),
            My: round2(-num(rb.rmy, 0)),
            Vx: round2(-num(rb.rx, 0)),
            Vy: round2(-num(rb.ry, 0))
          };
        } else {
          cases[cid] = { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0 };
        }
      });
      var refCid = cases.D ? "D" : (caseIds[0] || "D");
      if (cases[refCid]) { sumND += cases[refCid].N; }
      superPoints.push({
        id: (info.kind === "wall" ? "W" : "C") + (idx + 1),
        label: (info.kind === "wall" ? "墙底 " : "柱 ") + "N" + n.id,
        kind: info.kind,
        nodeId: n.id,
        x: round3(num(n.x, 0)),
        y: round3(num(n.y, 0)),
        bx: round3(info.bx),
        by: round3(info.by),
        cases: cases
      });
    });

    var diffPct = Math.abs(superTotalD) > 1e-6 ? Math.abs(sumND - superTotalD) / Math.abs(superTotalD) * 100 : 0;
    fnd.loads.fromSuper = true;
    fnd.loads.superPoints = superPoints;
    fnd.loads.superSumN = round2(superTotalD);
    fnd.loads.extractedSumN = round2(sumND);
    fnd.loads.sumNDiffPct = round3(diffPct);
    if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[2] = true; }
    markDirty(fnd, 4);
    return {
      ok: true,
      count: superPoints.length,
      caseIds: caseIds,
      sumN: round2(sumND),
      superSumN: round2(superTotalD),
      diffPct: round3(diffPct),
      warnDiff: diffPct > 1.0
    };
  }

  /* ================= 4. 局部厚度与基床系数查询 ================= */

  function queryLocalProps(fnd, x, y, raft) {
    var h = raft ? num(raft.h, 1.0) : 1.0;
    var zBot = raft ? num(raft.zBottom, num(fnd.params.zBottom, -2.0)) : num(fnd.params.zBottom, -2.0);
    var k = (raft && isFinite(raft.k) && raft.k > 0) ? raft.k : num(fnd.params.k, 20000);
    var conc = (raft && raft.conc) || fnd.params.conc || "C35";

    // 柱墩加厚
    (fnd.piers || []).forEach(function (pd) {
      if (Math.abs(x - pd.x) <= pd.bx * 0.5 + 1e-5 && Math.abs(y - pd.y) <= pd.by * 0.5 + 1e-5) {
        h = Math.max(h, num(raft.h, 1.0) + num(pd.hd, 0.5));
        if (pd.dir !== "up") { zBot = Math.min(zBot, num(raft.zBottom, -2.0) - num(pd.hd, 0.5)); }
      }
    });
    // 局部加厚区 / 下沉区
    (fnd.thickenZones || []).forEach(function (tz) {
      if (pointInPoly(x, y, tz.pts, true)) {
        if (num(tz.h, 0) > 0) { h = Math.max(h, num(tz.h, h)); }
        zBot += num(tz.dzBottom, 0);
      }
    });
    // 集水坑（下沉区，壁厚范围）
    (fnd.sumps || []).forEach(function (sp) {
      var hx = sp.lx * 0.5 + num(sp.wallT, 0.3);
      var hy = sp.ly * 0.5 + num(sp.wallT, 0.3);
      if (Math.abs(x - sp.x) <= hx + 1e-5 && Math.abs(y - sp.y) <= hy + 1e-5) {
        zBot -= num(sp.depth, 1.0);
      }
    });
    // 区域基床系数覆写
    (fnd.kZones || []).forEach(function (kz) {
      if (pointInPoly(x, y, kz.pts, true) && num(kz.k, 0) > 0) {
        k = num(kz.k, k);
      }
    });
    return { h: h, zBottom: zBot, k: k, conc: conc };
  }

  /* ================= 5. 网格划分（强制柱墙底点为节点） ================= */

  function buildCoordAxis(keyCoords, maxStep, forcedCoords) {
    var forced = (forcedCoords || []).slice().sort(function (a, b) { return a - b; });
    // 去重 forced
    var fUniq = [];
    forced.forEach(function (v) {
      if (!fUniq.length || Math.abs(v - fUniq[fUniq.length - 1]) > 1e-4) { fUniq.push(v); }
    });
    var tol = Math.min(0.12, maxStep * 0.18);
    var merged = fUniq.slice();
    (keyCoords || []).forEach(function (v) {
      var near = false;
      for (var i = 0; i < merged.length; i++) {
        if (Math.abs(v - merged[i]) <= tol) { near = true; break; }
      }
      if (!near) { merged.push(v); }
    });
    merged.sort(function (a, b) { return a - b; });
    if (merged.length < 2) { return merged; }
    var out = [merged[0]];
    for (var j = 0; j < merged.length - 1; j++) {
      var a = merged[j], b = merged[j + 1];
      var span = b - a;
      if (span < 1e-5) { continue; }
      var nSeg = Math.max(1, Math.ceil(span / maxStep - 1e-6));
      for (var s = 1; s <= nSeg; s++) {
        out.push(round3(a + span * s / nSeg));
      }
    }
    return out;
  }

  function generateMesh(fnd, opts) {
    opts = opts || {};
    var rafts = fnd.rafts || [];
    if (!rafts.length) {
      return { ok: false, error: "尚未布置筏板轮廓" };
    }
    var targetSize = clamp(num(opts.size != null ? opts.size : (fnd.mesh && fnd.mesh.size), 1.0), 0.25, 4.0);
    var forceCol = (fnd.mesh && fnd.mesh.forceColNodes !== false);
    if (fnd.mesh) { fnd.mesh.size = targetSize; }

    var keyX = [], keyY = [], forcedX = [], forcedY = [];
    rafts.forEach(function (r) {
      (r.pts || []).forEach(function (p) { keyX.push(p[0]); keyY.push(p[1]); });
      (r.holes || []).forEach(function (h) {
        (h.pts || []).forEach(function (p) { keyX.push(p[0]); keyY.push(p[1]); });
      });
    });
    (fnd.piers || []).forEach(function (pd) {
      keyX.push(pd.x - pd.bx * 0.5, pd.x + pd.bx * 0.5);
      keyY.push(pd.y - pd.by * 0.5, pd.y + pd.by * 0.5);
    });
    (fnd.thickenZones || []).forEach(function (tz) {
      (tz.pts || []).forEach(function (p) { keyX.push(p[0]); keyY.push(p[1]); });
    });
    (fnd.sumps || []).forEach(function (sp) {
      var hx = sp.lx * 0.5 + num(sp.wallT, 0.3), hy = sp.ly * 0.5 + num(sp.wallT, 0.3);
      keyX.push(sp.x - hx, sp.x + hx); keyY.push(sp.y - hy, sp.y + hy);
    });
    (fnd.kZones || []).forEach(function (kz) {
      (kz.pts || []).forEach(function (p) { keyX.push(p[0]); keyY.push(p[1]); });
    });
    (fnd.beams || []).forEach(function (bm) {
      keyX.push(bm.x1, bm.x2); keyY.push(bm.y1, bm.y2);
    });
    if (forceCol) {
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
        forcedX.push(sp.x); forcedY.push(sp.y);
      });
      (fnd.loads && fnd.loads.extra || []).forEach(function (ex) {
        if (ex.type === "point") { forcedX.push(ex.x); forcedY.push(ex.y); }
      });
      (fnd.piles || []).forEach(function (pl) {
        forcedX.push(pl.x); forcedY.push(pl.y);
      });
    }

    var xs = buildCoordAxis(keyX, targetSize, forcedX);
    var ys = buildCoordAxis(keyY, targetSize, forcedY);

    // 防止网格过密（浏览器内保持响应速度）
    if (xs.length * ys.length > 3600) {
      var scale = Math.sqrt((xs.length * ys.length) / 3000);
      targetSize = round2(targetSize * scale);
      xs = buildCoordAxis(keyX, targetSize, forcedX);
      ys = buildCoordAxis(keyY, targetSize, forcedY);
    }

    var nodeMap = {};
    var nodes = [];
    var elems = [];
    var nextNid = 1, nextEid = 1;

    function getOrAddNode(ix, iy) {
      var key = ix + "_" + iy;
      if (nodeMap[key]) { return nodeMap[key]; }
      var n = { id: nextNid++, ix: ix, iy: iy, x: xs[ix], y: ys[iy], areaTrib: 0, kSum: 0 };
      nodeMap[key] = n;
      nodes.push(n);
      return n;
    }

    var totalArea = 0, worstAspect = 1.0;

    for (var j = 0; j < ys.length - 1; j++) {
      for (var i = 0; i < xs.length - 1; i++) {
        var x0 = xs[i], x1 = xs[i + 1], y0 = ys[j], y1 = ys[j + 1];
        var dx = x1 - x0, dy = y1 - y0;
        if (dx < 1e-4 || dy < 1e-4) { continue; }
        var cx = 0.5 * (x0 + x1), cy = 0.5 * (y0 + y1);
        var hostRaft = null;
        for (var r = 0; r < rafts.length; r++) {
          if (pointInRaft(cx, cy, rafts[r])) { hostRaft = rafts[r]; break; }
        }
        if (!hostRaft) { continue; }
        var lp = queryLocalProps(fnd, cx, cy, hostRaft);
        var n0 = getOrAddNode(i, j);
        var n1 = getOrAddNode(i + 1, j);
        var n2 = getOrAddNode(i + 1, j + 1);
        var n3 = getOrAddNode(i, j + 1);
        var area = dx * dy;
        totalArea += area;
        var aspect = Math.max(dx / dy, dy / dx);
        if (aspect > worstAspect) { worstAspect = aspect; }
        // 节点从属面积与 Winkler 弹簧累加
        var a4 = 0.25 * area;
        var k4 = lp.k * a4;
        [n0, n1, n2, n3].forEach(function (nd) {
          nd.areaTrib += a4;
          nd.kSum += k4;
        });
        elems.push({
          id: nextEid++,
          raftId: hostRaft.id,
          nodes: [n0.id, n1.id, n2.id, n3.id],
          cx: round3(cx), cy: round3(cy),
          dx: round3(dx), dy: round3(dy),
          area: round3(area),
          h: round3(lp.h),
          zBottom: round3(lp.zBottom),
          k: lp.k,
          conc: lp.conc,
          aspect: round2(aspect)
        });
      }
    }

    // 计算节点平均基床系数与柱/桩节点映射
    var nodeById = {};
    nodes.forEach(function (n) {
      n.kEff = n.areaTrib > 1e-9 ? n.kSum / n.areaTrib : num(fnd.params.k, 20000);
      nodeById[n.id] = n;
    });

    function findNearestNode(px, py) {
      var best = null, bestD = Infinity;
      for (var k = 0; k < nodes.length; k++) {
        var d = Math.hypot(nodes[k].x - px, nodes[k].y - py);
        if (d < bestD) { bestD = d; best = nodes[k]; }
      }
      return { node: best, dist: bestD };
    }

    var colNodeMap = {};
    (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
      var hit = findNearestNode(sp.x, sp.y);
      if (hit.node) { colNodeMap[sp.id] = { nodeId: hit.node.id, dist: round3(hit.dist) }; }
    });

    var meshData = {
      xs: xs, ys: ys,
      nodes: nodes,
      elems: elems,
      colNodeMap: colNodeMap,
      stats: {
        nNodes: nodes.length,
        nElems: elems.length,
        totalArea: round2(totalArea),
        worstAspect: round2(worstAspect),
        effectiveSize: targetSize
      }
    };
    fnd.mesh.data = meshData;
    markDirty(fnd, 5);
    return { ok: true, mesh: meshData };
  }

  /* ================= 6. 模型检查（沿用 model_check 规则风格） ================= */

  function checkModel(fnd) {
    var items = [];
    function push(code, sev, title, detail, loc) {
      items.push({ code: code, severity: sev, title: title, detail: detail, loc: loc || null });
    }
    var p = fnd.params || {};
    var rafts = fnd.rafts || [];
    var superPts = (fnd.loads && fnd.loads.superPoints) || [];

    if (!rafts.length) {
      push("RF-01", "error", "未布置筏板轮廓", "请在第 3 步「布置」中使用自动外包、矩形或多边形绘制至少一块筏板。");
    }
    if (num(p.k, 0) <= 0) {
      push("RF-02", "error", "基床系数 k 未赋值或 ≤ 0", "当前全局基床系数 k = " + p.k + " kN/m³，须 > 0。");
    }
    if (num(p.fak, 0) <= 0) {
      push("RF-03", "error", "地基承载力特征值 fak ≤ 0", "请在第 1 步「参数」中输入有效的 fak。");
    }

    // 筏板几何与构造检查
    rafts.forEach(function (r) {
      var area = Math.abs(polyArea(r.pts));
      if (area < 0.5) {
        push("RF-04", "error", "筏板面积异常", r.name + " 面积仅 " + area.toFixed(2) + " m²，请检查轮廓点。", polyCentroid(r.pts));
      }
      if (num(r.h, 0) < 0.4) {
        push("RF-05", "warn", "平板式筏板厚度偏薄 (h < 400mm)", r.name + " 板厚 h=" + Math.round(num(r.h, 0) * 1000) + "mm，JGJ 6 建议平板式筏板不宜小于 400mm。", polyCentroid(r.pts));
      }
      if (r.k != null && num(r.k, 0) <= 0) {
        push("RF-06", "error", "筏板覆写基床系数无效", r.name + " 的 k ≤ 0。", polyCentroid(r.pts));
      }
    });

    // 柱/墙底点是否落在筏板内 + 外挑检查
    if (rafts.length && superPts.length) {
      var allPts = [];
      rafts.forEach(function (r) { allPts = allPts.concat(r.pts || []); });
      var rbb = polyBBox(allPts);
      var cbb = polyBBox(superPts.map(function (sp) { return [sp.x, sp.y]; }));
      superPts.forEach(function (sp) {
        var inside = rafts.some(function (r) { return pointInRaft(sp.x, sp.y, r); });
        if (!inside) {
          push("RF-07", "error", "柱/墙底点未落在任何筏板内", sp.label + " (" + sp.x + ", " + sp.y + ") 位于筏板轮廓外或板洞内。", [sp.x, sp.y]);
        }
      });
      var cantMin = Math.min(cbb.minX - rbb.minX, rbb.maxX - cbb.maxX, cbb.minY - rbb.minY, rbb.maxY - cbb.maxY);
      var cantMax = Math.max(cbb.minX - rbb.minX, rbb.maxX - cbb.maxX, cbb.minY - rbb.minY, rbb.maxY - cbb.maxY);
      if (cantMin < 0.3 && cantMin >= 0) {
        push("RF-08", "warn", "筏板外挑长度偏小", "最小外挑约 " + Math.round(cantMin * 1000) + "mm，建议满足柱边外挑与抗冲切构造要求。");
      }
      if (cantMax > 3.5) {
        push("RF-09", "warn", "筏板外挑长度偏大", "最大外挑约 " + cantMax.toFixed(2) + "m，请复核外挑悬臂弯矩与地基反力分布。");
      }
    }

    // 局部加厚区标高连续性 & 柱墩尺寸
    (fnd.piers || []).forEach(function (pd) {
      if (num(pd.hd, 0) < 0.2) {
        push("RF-10", "warn", "柱墩高度偏小", pd.name + " 墩高 hd=" + Math.round(num(pd.hd, 0) * 1000) + "mm。", [pd.x, pd.y]);
      }
    });
    (fnd.thickenZones || []).forEach(function (tz) {
      var c = polyCentroid(tz.pts);
      var onRaft = rafts.some(function (r) { return pointInRaft(c[0], c[1], r); });
      if (!onRaft) {
        push("RF-11", "warn", "局部加厚区中心不在筏板内", tz.name + " 与筏板位置可能不连续。", c);
      }
    });

    // 荷载校核
    if (!superPts.length && !(fnd.loads && fnd.loads.extra && fnd.loads.extra.length)) {
      push("RF-12", "warn", "尚未读取上部荷载或施加附加荷载", "请在第 2 步「荷载」点击读取上部荷载或添加附加荷载。");
    }
    if (fnd.loads && num(fnd.loads.sumNDiffPct, 0) > 1.0) {
      push("RF-13", "warn", "上部反力总和偏差 > 1%", "提取 ΣN=" + fnd.loads.extractedSumN + " kN 与上部总反力 " + fnd.loads.superSumN + " kN 偏差 " + fnd.loads.sumNDiffPct + "%。");
    }

    // 网格检查
    if (fnd.mesh && fnd.mesh.data && fnd.mesh.data.stats) {
      if (fnd.mesh.data.stats.worstAspect > 6.0) {
        push("RF-14", "warn", "网格存在狭长单元", "最差单元长宽比 = " + fnd.mesh.data.stats.worstAspect + "，建议调整目标网格尺寸。");
      }
    }

    var nErr = items.filter(function (x) { return x.severity === "error"; }).length;
    var nWarn = items.filter(function (x) { return x.severity === "warn"; }).length;
    var summary = { ok: nErr === 0, nErr: nErr, nWarn: nWarn, items: items };
    fnd.checks = summary;
    if (fnd.stepState && fnd.stepState.completed && nErr === 0 && fnd.mesh && fnd.mesh.data) {
      fnd.stepState.completed[4] = true;
    }
    return summary;
  }

  /* ================= 7. 有限元求解（弹性地基板 + 荷载组合） ================= */

  function solveRaft(fnd, opts) {
    opts = opts || {};
    var Solver = (opts.solver) || global.FrameSolver || (typeof require === "function" ? require("./solver.js") : null);
    if (!Solver || typeof Solver.prepare !== "function") {
      return { ok: false, error: "未找到 FrameSolver 求解引擎" };
    }
    if (!fnd.mesh || !fnd.mesh.data || !fnd.mesh.data.elems.length) {
      var mr = generateMesh(fnd);
      if (!mr.ok) { return mr; }
    }
    var chk = checkModel(fnd);
    if (chk.nErr > 0 && !opts.ignoreErrors) {
      return { ok: false, error: "模型检查存在 " + chk.nErr + " 项阻断错误，请先修复", checks: chk };
    }

    var p = fnd.params;
    var faInfo = computeBearingCapacity(p);
    p.fa = faInfo.fa;
    var mesh = fnd.mesh.data;
    var mNodes = mesh.nodes;
    var mElems = mesh.elems;
    var concMap = CONC;

    // 1. 构造 FrameSolver 3D 模型（平板壳 + Winkler 面弹簧 + 桩点弹簧 + 可选地基梁）
    var sNodes = [];
    var nodeIdxById = {};
    var pileSpringByNode = {};
    var pileNodeMap = {};

    (fnd.piles || []).forEach(function (pl) {
      var best = null, bestD = Infinity;
      for (var k = 0; k < mNodes.length; k++) {
        var d = Math.hypot(mNodes[k].x - pl.x, mNodes[k].y - pl.y);
        if (d < bestD) { bestD = d; best = mNodes[k]; }
      }
      if (best) {
        var kp = Math.max(0, num(pl.Kp, 80000));
        pileSpringByNode[best.id] = (pileSpringByNode[best.id] || 0) + kp;
        pileNodeMap[pl.id] = { nodeId: best.id, Kp: kp, Ra: num(pl.Ra, 1800), Rta: num(pl.Rta, 600), kind: pl.kind || "pile" };
      }
    });

    mNodes.forEach(function (n, idx) {
      nodeIdxById[n.id] = idx;
      var kzSoil = Math.max(1e-3, n.kSum);
      var kzPile = pileSpringByNode[n.id] || 0;
      var kz = kzSoil + kzPile;
      // 水平土摩擦小弹簧消除面内刚体位移奇异，不影响板弯曲与竖向沉降
      var kh = Math.max(10, kzSoil * 0.05);
      sNodes.push({
        id: n.id, x: n.x, y: n.y, z: 0,
        bc: { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false },
        springs: { kx: kh, ky: kh, kz: kz, krx: 0, kry: 0, krz: 0 }
      });
    });

    var sAreas = [], areaMat = {}, areaSec = {}, areaDiv = {};
    mElems.forEach(function (el) {
      var cm = concMap[el.conc] || concMap[p.conc] || concMap.C35;
      sAreas.push({ id: el.id, nodes: el.nodes.slice(), etype: "shell" });
      areaMat[el.id] = { label: cm.label, E: cm.E, nu: cm.nu };
      areaSec[el.id] = { kind: "shell-thick", t: el.h };
      areaDiv[el.id] = { nx: 1, ny: 1 };
    });

    // 地基梁（可选）：沿线段搜索落在其上的网格节点顺序连成梁单元
    var sMembers = [], memMat = {}, memSec = {}, memDiv = {};
    var nextMid = 1;
    (fnd.beams || []).forEach(function (bm) {
      var dx = bm.x2 - bm.x1, dy = bm.y2 - bm.y1;
      var L = Math.hypot(dx, dy);
      if (L < 0.1) { return; }
      var hitNodes = [];
      mNodes.forEach(function (n) {
        if (pointOnSegment(n.x, n.y, bm.x1, bm.y1, bm.x2, bm.y2, 0.08)) {
          var t = ((n.x - bm.x1) * dx + (n.y - bm.y1) * dy) / (L * L);
          hitNodes.push({ id: n.id, t: t });
        }
      });
      hitNodes.sort(function (a, b) { return a.t - b.t; });
      var cmB = concMap[p.conc] || concMap.C35;
      for (var k = 0; k < hitNodes.length - 1; k++) {
        if (hitNodes[k + 1].t - hitNodes[k].t < 1e-4) { continue; }
        var mid = nextMid++;
        sMembers.push({ id: mid, a: hitNodes[k].id, b: hitNodes[k + 1].id, type: "beam" });
        memMat[mid] = { label: cmB.label, E: cmB.E, nu: cmB.nu };
        memSec[mid] = { type: "rect", b: num(bm.b, 0.5), h: num(bm.h, 1.2) };
        memDiv[mid] = { n: 1 };
      }
    });

    // 一次刚度矩阵分解（稀疏 LDL^T），多工况毫秒级回代
    var prep = Solver.prepare({
      model: { nodes: sNodes, members: sMembers, areas: sAreas },
      AMESH: 1, NSUB: 1,
      areaMat: areaMat, areaSec: areaSec, areaDiv: areaDiv,
      memMat: memMat, memSec: memSec, memDiv: memDiv
    });

    // 2. 组装各基础工况的节点荷载
    var caseSet = { D: true };
    (fnd.loads.superPoints || []).forEach(function (sp) {
      Object.keys(sp.cases || {}).forEach(function (cid) { caseSet[cid] = true; });
    });
    (fnd.loads.extra || []).forEach(function (ex) {
      if (ex.caseId) { caseSet[ex.caseId] = true; }
    });
    var baseCases = Object.keys(caseSet);

    function addNodeLoad(nlMap, nid, fx, fy, fz, mx, my) {
      if (!nlMap[nid]) { nlMap[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 }; }
      nlMap[nid].fx += fx || 0;
      nlMap[nid].fy += fy || 0;
      nlMap[nid].fz += fz || 0;
      nlMap[nid].mx += mx || 0;
      nlMap[nid].my += my || 0;
    }

    function nearestNodeId(x, y) {
      var best = mNodes[0], bestD = Infinity;
      for (var k = 0; k < mNodes.length; k++) {
        var d = Math.hypot(mNodes[k].x - x, mNodes[k].y - y);
        if (d < bestD) { bestD = d; best = mNodes[k]; }
      }
      return best ? best.id : null;
    }

    var caseNodeLoads = {};
    var caseTotalFz = {};
    baseCases.forEach(function (cid) {
      var nl = {};
      (fnd.loads.superPoints || []).forEach(function (sp) {
        var c = sp.cases && sp.cases[cid];
        if (!c) { return; }
        var nid = (mesh.colNodeMap[sp.id] && mesh.colNodeMap[sp.id].nodeId) || nearestNodeId(sp.x, sp.y);
        if (nid != null) {
          addNodeLoad(nl, nid, num(c.Vx, 0), num(c.Vy, 0), -num(c.N, 0), num(c.Mx, 0), num(c.My, 0));
        }
      });
      (fnd.loads.extra || []).forEach(function (ex) {
        if ((ex.caseId || "D") !== cid) { return; }
        if (ex.type === "point") {
          var nid = nearestNodeId(ex.x, ex.y);
          if (nid != null) { addNodeLoad(nl, nid, 0, 0, -num(ex.N, 0), num(ex.Mx, 0), num(ex.My, 0)); }
        } else if (ex.type === "line") {
          var L = Math.hypot(ex.x2 - ex.x1, ex.y2 - ex.y1);
          var nSeg = Math.max(2, Math.ceil(L / (mesh.stats.effectiveSize || 1.0)));
          var q = num(ex.q, 0);
          var dF = q * L / nSeg;
          for (var s = 0; s < nSeg; s++) {
            var t = (s + 0.5) / nSeg;
            var nidL = nearestNodeId(ex.x1 + (ex.x2 - ex.x1) * t, ex.y1 + (ex.y2 - ex.y1) * t);
            if (nidL != null) { addNodeLoad(nl, nidL, 0, 0, -dF, 0, 0); }
          }
        } else if (ex.type === "area") {
          var qa = num(ex.q, 0);
          mElems.forEach(function (el) {
            if (!ex.pts || !ex.pts.length || pointInPoly(el.cx, el.cy, ex.pts, true)) {
              var f4 = -qa * el.area * 0.25;
              el.nodes.forEach(function (nidA) { addNodeLoad(nl, nidA, 0, 0, f4, 0, 0); });
            }
          });
        }
      });
      // D 工况可叠加筏板自重与覆土荷载
      if (cid === "D") {
        var swOn = !!p.includeSelfWeight;
        var ob = Math.max(0, num(p.overburden, 0));
        if (swOn || ob > 0) {
          mElems.forEach(function (el) {
            var qSw = swOn ? 25.0 * el.h : 0;
            var f4 = -(qSw + ob) * el.area * 0.25;
            el.nodes.forEach(function (nidS) { addNodeLoad(nl, nidS, 0, 0, f4, 0, 0); });
          });
        }
      }
      var sumFz = 0;
      Object.keys(nl).forEach(function (nid) { sumFz += nl[nid].fz; });
      caseNodeLoads[cid] = nl;
      caseTotalFz[cid] = round2(-sumFz); // 正值向下
    });

    // 水浮力独立工况（向上，fz > 0）
    var waterHead = Math.max(0, num(p.waterLevel, -1.5) - num(p.zBottom, -2.0));
    var qBuoy = 10.0 * waterHead; // kPa
    var buoyNL = {};
    var totalBuoyancy = 0;
    if (qBuoy > 0) {
      mElems.forEach(function (el) {
        var wh = Math.max(0, num(p.waterLevel, -1.5) - el.zBottom);
        var f4 = 10.0 * wh * el.area * 0.25;
        totalBuoyancy += 4 * f4;
        el.nodes.forEach(function (nidB) { addNodeLoad(buoyNL, nidB, 0, 0, f4, 0, 0); });
      });
    }

    // 3. 求解所有基础工况
    var solvedCases = {};
    function solveOneCase(nl) {
      var ana = Solver.solvePrepared(prep, { nodeLoads: nl });
      var wNodes = new Array(mNodes.length);
      var pNodes = new Array(mNodes.length);
      var sumRSoil = 0, sumRPile = 0;
      for (var i = 0; i < mNodes.length; i++) {
        var uz = ana.u[6 * i + 2];
        var wMm = -uz * 1000; // 向下为正 (mm)
        var n = mNodes[i];
        var pSoil = n.kEff * (-uz); // kPa，受压为正
        wNodes[i] = wMm;
        pNodes[i] = pSoil;
        sumRSoil += n.kSum * (-uz);
        sumRPile += (pileSpringByNode[n.id] || 0) * (-uz);
      }
      var elemRes = new Array(mElems.length);
      var aeByAid = {};
      (ana.areaElems || []).forEach(function (ae) { aeByAid[ae.aid] = ae; });
      for (var e = 0; e < mElems.length; e++) {
        var el = mElems[e];
        var ae = aeByAid[el.id];
        var s = (ae && ae.s) || {};
        var wC = 0, pC = 0;
        for (var c = 0; c < 4; c++) {
          var ni = nodeIdxById[el.nodes[c]];
          wC += wNodes[ni]; pC += pNodes[ni];
        }
        wC *= 0.25; pC *= 0.25;
        elemRes[e] = {
          id: el.id,
          w: wC,        // mm
          pk: pC,       // kPa
          mx: num(s.mx, 0),
          my: num(s.my, 0),
          mxy: num(s.mxy, 0),
          qx: num(s.vx, 0),
          qy: num(s.vy, 0)
        };
      }
      return { wNodes: wNodes, pNodes: pNodes, elems: elemRes, sumRSoil: sumRSoil, sumRPile: sumRPile };
    }

    baseCases.forEach(function (cid) {
      solvedCases[cid] = solveOneCase(caseNodeLoads[cid]);
    });
    if (qBuoy > 0 && p.includeBuoyancy) {
      solvedCases.BUOY = solveOneCase(buoyNL);
    }

    // 4. 构造规范荷载组合（标准组合 SLS / 基本组合 ULS / 准永久组合 QP / 抗浮组合 AF / 包络）
    function linearCombine(terms) {
      var wNodes = new Array(mNodes.length).fill(0);
      var pNodes = new Array(mNodes.length).fill(0);
      var elems = mElems.map(function (el) {
        return { id: el.id, w: 0, pk: 0, mx: 0, my: 0, mxy: 0, qx: 0, qy: 0 };
      });
      var sumRSoil = 0, sumRPile = 0, sumLoad = 0;
      terms.forEach(function (tm) {
        var sc = solvedCases[tm.caseId];
        if (!sc || !tm.factor) { return; }
        var f = tm.factor;
        sumRSoil += sc.sumRSoil * f;
        sumRPile += sc.sumRPile * f;
        sumLoad += (tm.caseId === "BUOY" ? -totalBuoyancy : num(caseTotalFz[tm.caseId], 0)) * f;
        for (var i = 0; i < mNodes.length; i++) {
          wNodes[i] += sc.wNodes[i] * f;
          pNodes[i] += sc.pNodes[i] * f;
        }
        for (var e = 0; e < mElems.length; e++) {
          var dst = elems[e], src = sc.elems[e];
          dst.w += src.w * f; dst.pk += src.pk * f;
          dst.mx += src.mx * f; dst.my += src.my * f; dst.mxy += src.mxy * f;
          dst.qx += src.qx * f; dst.qy += src.qy * f;
        }
      });
      // 计算 Wood-Armer 配筋弯矩（板底正弯矩 / 板顶负弯矩）
      for (var e2 = 0; e2 < elems.length; e2++) {
        var er = elems[e2];
        var abMxy = Math.abs(er.mxy);
        er.mxStarBot = Math.max(0, er.mx + abMxy);
        er.myStarBot = Math.max(0, er.my + abMxy);
        er.mxStarTop = Math.max(0, -er.mx + abMxy);
        er.myStarTop = Math.max(0, -er.my + abMxy);
      }
      return {
        wNodes: wNodes, pNodes: pNodes, elems: elems,
        sumRSoil: round2(sumRSoil), sumRPile: round2(sumRPile),
        sumRTotal: round2(sumRSoil + sumRPile),
        sumLoad: round2(sumLoad),
        eqErrPct: Math.abs(sumLoad) > 1e-6 ? round3(Math.abs(sumRSoil + sumRPile - sumLoad) / Math.abs(sumLoad) * 100) : 0
      };
    }

    var gG = num(p.gammaG, 1.3), gQ = num(p.gammaQ, 1.5), psiQ = num(p.psiQ, 0.5);
    var gW = num(p.gammaW, 1.5), gE = num(p.gammaE, 1.4);
    var hasL = !!solvedCases.L;
    var hasWx = !!solvedCases.Wx, hasWy = !!solvedCases.Wy;
    var hasEx = !!solvedCases.Ex, hasEy = !!solvedCases.Ey;
    var hasBuoy = !!solvedCases.BUOY;

    var combos = {};
    var slsTerms = [{ caseId: "D", factor: 1.0 }];
    if (hasL) { slsTerms.push({ caseId: "L", factor: 1.0 }); }
    if (hasBuoy) { slsTerms.push({ caseId: "BUOY", factor: 1.0 }); }
    combos.SLS = { id: "SLS", name: "标准组合 (D+L)", kind: "sls", data: linearCombine(slsTerms) };

    var qpTerms = [{ caseId: "D", factor: 1.0 }];
    if (hasL) { qpTerms.push({ caseId: "L", factor: psiQ }); }
    combos.QP = { id: "QP", name: "准永久组合 (D+" + psiQ + "L)", kind: "quasi", data: linearCombine(qpTerms) };

    var ulsTerms = [{ caseId: "D", factor: gG }];
    if (hasL) { ulsTerms.push({ caseId: "L", factor: gQ }); }
    combos.ULS = { id: "ULS", name: "基本组合 (" + gG + "D+" + gQ + "L)", kind: "uls", data: linearCombine(ulsTerms) };

    var ulsList = [combos.ULS];
    if (hasWx) {
      combos.ULS_WX = { id: "ULS_WX", name: "基本组合+Wx", kind: "uls",
        data: linearCombine([{ caseId: "D", factor: gG }, { caseId: "L", factor: hasL ? gQ * 0.7 : 0 }, { caseId: "Wx", factor: gW }]) };
      ulsList.push(combos.ULS_WX);
    }
    if (hasWy) {
      combos.ULS_WY = { id: "ULS_WY", name: "基本组合+Wy", kind: "uls",
        data: linearCombine([{ caseId: "D", factor: gG }, { caseId: "L", factor: hasL ? gQ * 0.7 : 0 }, { caseId: "Wy", factor: gW }]) };
      ulsList.push(combos.ULS_WY);
    }
    if (hasEx) {
      combos.ULS_EX = { id: "ULS_EX", name: "地震组合+Ex", kind: "uls",
        data: linearCombine([{ caseId: "D", factor: 1.2 }, { caseId: "L", factor: hasL ? 0.6 : 0 }, { caseId: "Ex", factor: gE }]) };
      ulsList.push(combos.ULS_EX);
    }
    if (hasEy) {
      combos.ULS_EY = { id: "ULS_EY", name: "地震组合+Ey", kind: "uls",
        data: linearCombine([{ caseId: "D", factor: 1.2 }, { caseId: "L", factor: hasL ? 0.6 : 0 }, { caseId: "Ey", factor: gE }]) };
      ulsList.push(combos.ULS_EY);
    }

    // 包络组合（取所有 ULS 组合的绝对值最大包络）
    var envElems = mElems.map(function (el, idx) {
      var ref = ulsList[0].data.elems[idx];
      var out = Object.assign({}, ref);
      for (var c = 1; c < ulsList.length; c++) {
        var cur = ulsList[c].data.elems[idx];
        if (Math.abs(cur.w) > Math.abs(out.w)) { out.w = cur.w; }
        if (Math.abs(cur.pk) > Math.abs(out.pk)) { out.pk = cur.pk; }
        if (Math.abs(cur.mx) > Math.abs(out.mx)) { out.mx = cur.mx; }
        if (Math.abs(cur.my) > Math.abs(out.my)) { out.my = cur.my; }
        if (Math.abs(cur.qx) > Math.abs(out.qx)) { out.qx = cur.qx; }
        if (Math.abs(cur.qy) > Math.abs(out.qy)) { out.qy = cur.qy; }
        out.mxStarBot = Math.max(out.mxStarBot, cur.mxStarBot);
        out.myStarBot = Math.max(out.myStarBot, cur.myStarBot);
        out.mxStarTop = Math.max(out.mxStarTop, cur.mxStarTop);
        out.myStarTop = Math.max(out.myStarTop, cur.myStarTop);
      }
      return out;
    });
    combos.ENV_ULS = {
      id: "ENV_ULS", name: "基本组合包络", kind: "env",
      data: {
        wNodes: combos.ULS.data.wNodes.slice(),
        pNodes: combos.ULS.data.pNodes.slice(),
        elems: envElems,
        sumRSoil: combos.ULS.data.sumRSoil,
        sumRPile: combos.ULS.data.sumRPile,
        sumRTotal: combos.ULS.data.sumRTotal,
        sumLoad: combos.ULS.data.sumLoad,
        eqErrPct: combos.ULS.data.eqErrPct
      }
    };

    // 5. 规范验算（承载力、偏心距、冲切、受剪、柱墩局部受压、抗浮、沉降与倾斜、桩反力）
    var checksRes = runDesignChecks(fnd, mesh, combos, faInfo, totalBuoyancy, pileNodeMap);

    // 6. 配筋计算与通长/附加筋归并 + 裂缝宽度
    var rebarRes = computeRebarAndCrack(fnd, mesh, combos);

    var result = {
      ok: true,
      solvedAt: new Date().toISOString(),
      faInfo: faInfo,
      baseCases: baseCases,
      combos: combos,
      verifications: checksRes,
      rebar: rebarRes,
      summary: {
        totalArea: mesh.stats.totalArea,
        sumLoadSLS: combos.SLS.data.sumLoad,
        sumRTotalSLS: combos.SLS.data.sumRTotal,
        eqErrPctSLS: combos.SLS.data.eqErrPct,
        maxW_mm: checksRes.settlement.maxW,
        minW_mm: checksRes.settlement.minW,
        maxPk_kPa: checksRes.bearing.pkMax,
        avgPk_kPa: checksRes.bearing.pkAvg,
        fa_kPa: faInfo.fa,
        allPass: checksRes.allPass
      }
    };
    fnd.results = result;
    if (fnd.stepState) {
      fnd.stepState.completed[5] = true;
      fnd.stepState.dirtyFrom = null;
    }
    return result;
  }

  /* ================= 8. 规范验算（GB 50007 / JGJ 6 / JGJ 94 / GB 50010） ================= */

  function runDesignChecks(fnd, mesh, combos, faInfo, totalBuoyancy, pileNodeMap) {
    var p = fnd.params;
    var cm = CONC[p.conc] || CONC.C35;
    var sls = combos.SLS.data;
    var qp = combos.QP.data;
    var uls = combos.ENV_ULS.data;
    var mElems = mesh.elems;
    var mNodes = mesh.nodes;
    var totalArea = Math.max(1e-6, mesh.stats.totalArea);

    // 8.1 地基承载力验算 (GB 50007 §5.2)
    var pkMax = -Infinity, pkMin = Infinity, pkSumArea = 0, zeroStressArea = 0;
    var exceedElems = [];
    var pkMaxLoc = [0, 0];
    mElems.forEach(function (el, idx) {
      var pk = sls.elems[idx].pk;
      pkSumArea += pk * el.area;
      if (pk > pkMax) { pkMax = pk; pkMaxLoc = [el.cx, el.cy]; }
      if (pk < pkMin) { pkMin = pk; }
      if (pk <= 0) { zeroStressArea += el.area; }
      if (pk > faInfo.faMax) { exceedElems.push(el.id); }
    });
    var pkAvg = pkSumArea / totalArea;
    var bearingPass = (pkAvg <= faInfo.fa + 1e-6) && (pkMax <= faInfo.faMax + 1e-6);

    // 8.2 偏心距验算 (JGJ 6 §5.1.3，准永久组合 e <= 0.1 W/A)
    var cxGeo = 0, cyGeo = 0;
    mElems.forEach(function (el) { cxGeo += el.cx * el.area; cyGeo += el.cy * el.area; });
    cxGeo /= totalArea; cyGeo /= totalArea;
    var Ix = 0, Iy = 0, xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    mElems.forEach(function (el) {
      var dx = el.cx - cxGeo, dy = el.cy - cyGeo;
      Iy += el.area * (dx * dx + el.dx * el.dx / 12);
      Ix += el.area * (dy * dy + el.dy * el.dy / 12);
      if (el.cx - el.dx * 0.5 < xMin) { xMin = el.cx - el.dx * 0.5; }
      if (el.cx + el.dx * 0.5 > xMax) { xMax = el.cx + el.dx * 0.5; }
      if (el.cy - el.dy * 0.5 < yMin) { yMin = el.cy - el.dy * 0.5; }
      if (el.cy + el.dy * 0.5 > yMax) { yMax = el.cy + el.dy * 0.5; }
    });
    var Wx = Ix / Math.max(0.1, Math.max(Math.abs(yMax - cyGeo), Math.abs(cyGeo - yMin)));
    var Wy = Iy / Math.max(0.1, Math.max(Math.abs(xMax - cxGeo), Math.abs(cxGeo - xMin)));
    var sumNqp = 0, sumMxQp = 0, sumMyQp = 0;
    mElems.forEach(function (el, idx) {
      var f = qp.elems[idx].pk * el.area;
      sumNqp += f;
      sumMxQp += f * (el.cy - cyGeo);
      sumMyQp += f * (el.cx - cxGeo);
    });
    var ex = Math.abs(sumNqp) > 1e-6 ? sumMyQp / sumNqp : 0;
    var ey = Math.abs(sumNqp) > 1e-6 ? sumMxQp / sumNqp : 0;
    var eLimX = 0.1 * Wy / totalArea;
    var eLimY = 0.1 * Wx / totalArea;
    var eccPass = Math.abs(ex) <= eLimX + 1e-6 && Math.abs(ey) <= eLimY + 1e-6;

    // 8.3 柱下冲切验算 (JGJ 6 §6.2.2~6.2.3，含不平衡弯矩) & 距柱边 h0 受剪 (§6.2.4)
    var punchingRows = [];
    var shearRows = [];
    var pierBearingRows = [];
    var gG = num(p.gammaG, 1.3), gQ = num(p.gammaQ, 1.5);
    var coverBotM = num(p.coverBottom, 50) / 1000;
    var ft_kPa = cm.ft * 1000;
    var fc_kPa = cm.fc * 1000;
    var rbbAll = polyBBox(fnd.rafts.reduce(function (a, r) { return a.concat(r.pts || []); }, []));

    (fnd.loads.superPoints || []).forEach(function (sp) {
      var hostRaft = fnd.rafts.find(function (r) { return pointInRaft(sp.x, sp.y, r); }) || fnd.rafts[0];
      var lp = queryLocalProps(fnd, sp.x, sp.y, hostRaft);
      var h = lp.h;
      var h0 = Math.max(0.15, h - coverBotM - 0.02);
      var bx = Math.max(0.2, num(sp.bx, 0.5));
      var by = Math.max(0.2, num(sp.by, 0.5));

      // 基本组合柱底内力
      var cD = (sp.cases && sp.cases.D) || {};
      var cL = (sp.cases && sp.cases.L) || {};
      var Nd = gG * num(cD.N, 0) + gQ * num(cL.N, 0);
      var Mxd = gG * num(cD.Mx, 0) + gQ * num(cL.Mx, 0);
      var Myd = gG * num(cD.My, 0) + gQ * num(cL.My, 0);

      // 判定内柱 / 边柱 / 角柱（按距筏板外边距离与 h0/2 比较）
      var dL = sp.x - rbbAll.minX, dR = rbbAll.maxX - sp.x;
      var dB = sp.y - rbbAll.minY, dT = rbbAll.maxY - sp.y;
      var nearX = (dL < bx * 0.5 + h0 * 0.5 + 0.1) || (dR < bx * 0.5 + h0 * 0.5 + 0.1);
      var nearY = (dB < by * 0.5 + h0 * 0.5 + 0.1) || (dT < by * 0.5 + h0 * 0.5 + 0.1);
      var posType = (nearX && nearY) ? "corner" : ((nearX || nearY) ? "edge" : "interior");
      var eta = posType === "interior" ? 40 : (posType === "edge" ? 30 : 20);

      // 冲切临界截面周长 um 与扣除净反力面积 Al
      var cx1 = bx + h0, cy1 = by + h0;
      var um = posType === "interior" ? 2 * (cx1 + cy1)
             : (posType === "edge" ? (nearX ? (2 * cx1 + cy1) : (cx1 + 2 * cy1)) : (cx1 + cy1));
      var Al = cx1 * cy1;
      // 扣除冲切锥体范围内基底净反力（基本组合）
      var nid = mesh.colNodeMap[sp.id] && mesh.colNodeMap[sp.id].nodeId;
      var ni = nid != null ? mNodes.findIndex(function (n) { return n.id === nid; }) : -1;
      var pNetUls = ni >= 0 ? Math.max(0, uls.pNodes[ni] - (p.includeSelfWeight ? 25 * h * gG : 0)) : 0;
      var Fl = Math.max(0, Nd - pNetUls * Al);

      // 截面高度影响系数 βh (GB 50010 §6.5.1)
      var betaH = h0 <= 0.8 ? 1.0 : (h0 >= 2.0 ? 0.9 : 1.0 - 0.1 * (h0 - 0.8) / 1.2);
      var alphaS = eta;
      var tauLim = Math.min(0.7 * betaH * ft_kPa, (0.4 + 1.2 / Math.max(1, Math.max(bx / by, by / bx))) * 0.5 * betaH * ft_kPa + 0.001);
      // 采用 GB 50010 §6.5.1 标准公式：0.7 * βh * ft * η，η = min(0.4 + 1.2/βs, 0.5 + αs*h0/(4*um))
      var betaS = Math.max(2, Math.max(bx / by, by / bx));
      var eta1 = 0.4 + 1.2 / betaS;
      var eta2 = 0.5 + alphaS * h0 / (4 * um);
      var etaUse = Math.min(eta1, eta2, 1.0);
      tauLim = 0.7 * betaH * ft_kPa * etaUse;

      // 含不平衡弯矩剪应力 (GB 50010 附录F / JGJ 6 §6.2.3)
      var alphaMx = 1 - 1 / (1 + (2 / 3) * Math.sqrt(cy1 / cx1));
      var alphaMy = 1 - 1 / (1 + (2 / 3) * Math.sqrt(cx1 / cy1));
      var Isx = (h0 * Math.pow(cy1, 3) / 6) + (cy1 * Math.pow(h0, 3) / 6) + (h0 * cx1 * cy1 * cy1 / 2);
      var Isy = (h0 * Math.pow(cx1, 3) / 6) + (cx1 * Math.pow(h0, 3) / 6) + (h0 * cy1 * cx1 * cx1 / 2);
      var tauV = Fl / (um * h0);
      var tauM = (alphaMx * Math.abs(Mxd) * (cy1 * 0.5) / Math.max(1e-6, Isx)) +
                 (alphaMy * Math.abs(Myd) * (cx1 * 0.5) / Math.max(1e-6, Isy));
      var tauMax = tauV + tauM;
      var ratio = tauLim > 1e-6 ? tauMax / tauLim : 0;

      punchingRows.push({
        id: sp.id, label: sp.label, x: sp.x, y: sp.y, bx: bx, by: by,
        posType: posType, h: round3(h), h0: round3(h0),
        Nd: round2(Nd), Fl: round2(Fl), um: round2(um),
        cx1: round3(cx1), cy1: round3(cy1),
        tauV: round2(tauV), tauM: round2(tauM), tauMax: round2(tauMax),
        tauLim: round2(tauLim), ratio: round3(ratio), pass: ratio <= 1.0
      });

      // 距柱边 h0 处斜截面受剪验算 (JGJ 6 §6.2.4)
      var maxQ = 0;
      var rSearch = Math.max(bx, by) * 0.5 + h0 + 0.5;
      mElems.forEach(function (el, idx) {
        if (Math.hypot(el.cx - sp.x, el.cy - sp.y) <= rSearch) {
          var qv = Math.hypot(uls.elems[idx].qx, uls.elems[idx].qy);
          if (qv > maxQ) { maxQ = qv; }
        }
      });
      var vLim = 0.7 * betaH * ft_kPa * h0; // kN/m
      var vRatio = vLim > 1e-6 ? maxQ / vLim : 0;
      shearRows.push({
        id: sp.id, label: sp.label, x: sp.x, y: sp.y, h0: round3(h0),
        Vmax: round2(maxQ), Vlim: round2(vLim), ratio: round3(vRatio), pass: vRatio <= 1.0
      });
    });

    // 柱墩局部受压验算 (GB 50010 §6.6)
    (fnd.piers || []).forEach(function (pd) {
      var sp = (fnd.loads.superPoints || []).find(function (c) {
        return Math.hypot(c.x - pd.x, c.y - pd.y) < Math.max(pd.bx, pd.by) * 0.5;
      });
      var cD = (sp && sp.cases && sp.cases.D) || {};
      var cL = (sp && sp.cases && sp.cases.L) || {};
      var Nd = gG * num(cD.N, 0) + gQ * num(cL.N, 0);
      var Al = sp ? Math.max(0.04, num(sp.bx, 0.5) * num(sp.by, 0.5)) : 0.25;
      var Ab = Math.max(Al, pd.bx * pd.by);
      var betaL = Math.min(Math.sqrt(Ab / Al), 2.0);
      var FlLim = 1.35 * 1.0 * betaL * fc_kPa * Al;
      var ratio = FlLim > 1e-6 ? Nd / FlLim : 0;
      pierBearingRows.push({
        id: pd.id, name: pd.name, x: pd.x, y: pd.y,
        Nd: round2(Nd), FlLim: round2(FlLim), betaL: round2(betaL),
        ratio: round3(ratio), pass: ratio <= 1.0
      });
    });

    // 8.4 抗浮稳定验算 (GB 50007 §5.4.3)
    var G_total = Math.max(0, combos.SLS.data.sumLoad + (p.includeBuoyancy ? totalBuoyancy : 0));
    var kwVal = totalBuoyancy > 1e-3 ? G_total / totalBuoyancy : 99.9;
    var kwLim = num(p.kwMin, 1.05);
    var antiFloatPass = totalBuoyancy <= 1e-3 || kwVal >= kwLim;

    // 8.5 沉降与倾斜验算 (GB 50007 §5.3，准永久组合)
    var maxW = -Infinity, minW = Infinity, maxWLoc = [0, 0], minWLoc = [0, 0];
    mNodes.forEach(function (n, idx) {
      var w = qp.wNodes[idx];
      if (w > maxW) { maxW = w; maxWLoc = [n.x, n.y]; }
      if (w < minW) { minW = w; minWLoc = [n.x, n.y]; }
    });
    var spanDiag = Math.max(1.0, Math.hypot(xMax - xMin, yMax - yMin));
    var diffW = Math.max(0, maxW - minW);
    var tilt = (diffW / 1000) / spanDiag; // 整体倾斜率
    var tiltLim = 0.002; // 规范高层/框架常见限值 0.002~0.003
    var settlePass = maxW <= 200 && tilt <= tiltLim;

    // 8.6 桩反力验算 (JGJ 94，桩筏时)
    var pileRows = [];
    (fnd.piles || []).forEach(function (pl) {
      var pm = pileNodeMap[pl.id];
      if (!pm) { return; }
      var ni = mNodes.findIndex(function (n) { return n.id === pm.nodeId; });
      if (ni < 0) { return; }
      var wM = sls.wNodes[ni] / 1000;
      var Np = pm.Kp * wM; // kN，受压为正
      var lim = Np >= 0 ? pm.Ra : pm.Rta;
      var ratio = lim > 1e-6 ? Math.abs(Np) / lim : 0;
      pileRows.push({
        id: pl.id, name: pl.name, kind: pl.kind || "pile", x: pl.x, y: pl.y,
        Np: round2(Np), Ra: pm.Ra, Rta: pm.Rta, ratio: round3(ratio), pass: ratio <= 1.0
      });
    });

    var punchPass = punchingRows.every(function (r) { return r.pass; });
    var shearPass = shearRows.every(function (r) { return r.pass; });
    var pierPass = pierBearingRows.every(function (r) { return r.pass; });
    var pilePass = pileRows.every(function (r) { return r.pass; });

    return {
      allPass: bearingPass && eccPass && punchPass && shearPass && pierPass && antiFloatPass && settlePass && pilePass,
      bearing: {
        pkAvg: round2(pkAvg), pkMax: round2(pkMax), pkMin: round2(pkMin),
        fa: faInfo.fa, faMax: faInfo.faMax,
        zeroStressPct: round2(zeroStressArea / totalArea * 100),
        exceedElems: exceedElems, pkMaxLoc: pkMaxLoc,
        ratioAvg: round3(faInfo.fa > 0 ? pkAvg / faInfo.fa : 0),
        ratioMax: round3(faInfo.faMax > 0 ? pkMax / faInfo.faMax : 0),
        pass: bearingPass
      },
      eccentricity: {
        ex: round3(ex), ey: round3(ey),
        eLimX: round3(eLimX), eLimY: round3(eLimY),
        centroid: [round3(cxGeo), round3(cyGeo)],
        forceCenter: [round3(cxGeo + ex), round3(cyGeo + ey)],
        pass: eccPass
      },
      punching: {
        maxRatio: round3(punchingRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: punchPass,
        rows: punchingRows
      },
      shear: {
        maxRatio: round3(shearRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: shearPass,
        rows: shearRows
      },
      pierBearing: {
        maxRatio: round3(pierBearingRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: pierPass,
        rows: pierBearingRows
      },
      antiFloat: {
        G: round2(G_total), Fw: round2(totalBuoyancy),
        Kw: round2(kwVal), KwLim: kwLim, pass: antiFloatPass
      },
      settlement: {
        maxW: round2(maxW), minW: round2(minW), diffW: round2(diffW),
        maxWLoc: maxWLoc, minWLoc: minWLoc,
        tilt: round3(tilt * 1000) / 1000, tiltLim: tiltLim,
        pass: settlePass
      },
      piles: {
        count: pileRows.length,
        maxRatio: round3(pileRows.reduce(function (m, r) { return Math.max(m, r.ratio); }, 0)),
        pass: pilePass,
        rows: pileRows
      }
    };
  }

  /* ================= 9. 配筋设计、通长/附加筋归并 & 裂缝宽度 ================= */

  function barAreaPerMeter(dia, spacing) {
    return (Math.PI * dia * dia / 4) * (1000 / spacing); // mm²/m
  }

  function pickBarSpec(asReq, minDia) {
    minDia = minDia || 12;
    var best = { dia: 25, spacing: 100, area: barAreaPerMeter(25, 100) };
    for (var i = 0; i < BAR_DIAS.length; i++) {
      var d = BAR_DIAS[i];
      if (d < minDia) { continue; }
      for (var j = BAR_SPACINGS.length - 1; j >= 0; j--) {
        var s = BAR_SPACINGS[j];
        var a = barAreaPerMeter(d, s);
        if (a >= asReq - 1e-6) {
          if (a < best.area) { best = { dia: d, spacing: s, area: round2(a) }; }
        }
      }
    }
    return best;
  }

  function calcFlexAs(M_kNm, h_m, cover_mm, fc_MPa, fy_MPa) {
    var h_mm = h_m * 1000;
    var h0 = Math.max(100, h_mm - cover_mm - 10);
    var AsMin = Math.max(0.0015 * 1000 * h_mm, 0.002 * 1000 * h0 * 0.75); // JGJ 6 筏板最小配筋率 0.15%
    var M_Nmm = Math.abs(M_kNm) * 1e6;
    if (M_Nmm < 1e-3) { return round2(AsMin); }
    var alphaS = M_Nmm / (1.0 * fc_MPa * 1000 * h0 * h0);
    var xi = alphaS < 0.384 ? (1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS))) : 0.518;
    var gammaS = 1 - 0.5 * xi;
    var As = M_Nmm / (fy_MPa * gammaS * h0);
    return round2(Math.max(As, AsMin));
  }

  function calcCrackWidth(Mk_kNm, h_m, cover_mm, As_mm2, dia_mm, ftk_MPa, Es_MPa) {
    // GB 50010 §7.1.2 简化受弯最大裂缝宽度 wmax (mm)
    if (Math.abs(Mk_kNm) < 1e-3 || As_mm2 <= 0) { return 0; }
    var h_mm = h_m * 1000;
    var h0 = Math.max(100, h_mm - cover_mm - 10);
    var sigmaS = (Math.abs(Mk_kNm) * 1e6) / (0.87 * h0 * As_mm2); // MPa
    var rhoTe = Math.max(0.01, As_mm2 / (0.5 * 1000 * h_mm));
    var psi = clamp(1.1 - 0.65 * ftk_MPa / (rhoTe * Math.max(1, sigmaS)), 0.2, 1.0);
    var cs = clamp(cover_mm, 20, 65);
    var lcr = 1.9 * cs + 0.08 * dia_mm / rhoTe;
    var wmax = 1.9 * psi * (sigmaS / Es_MPa) * lcr;
    return round3(Math.max(0, wmax));
  }

  function computeRebarAndCrack(fnd, mesh, combos) {
    var p = fnd.params;
    var cm = CONC[p.conc] || CONC.C35;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var uls = combos.ENV_ULS.data;
    var qp = combos.QP.data;
    var mElems = mesh.elems;

    var elemRebar = [];
    var maxAs = { xBot: 0, yBot: 0, xTop: 0, yTop: 0 };
    var arrAs = { xBot: [], yBot: [], xTop: [], yTop: [] };
    var maxCrack = 0;

    mElems.forEach(function (el, idx) {
      var er = uls.elems[idx];
      var qer = qp.elems[idx];
      var asXB = calcFlexAs(er.mxStarBot, el.h, p.coverBottom, cm.fc, rb.fy);
      var asYB = calcFlexAs(er.myStarBot, el.h, p.coverBottom, cm.fc, rb.fy);
      var asXT = calcFlexAs(er.mxStarTop, el.h, p.coverTop, cm.fc, rb.fy);
      var asYT = calcFlexAs(er.myStarTop, el.h, p.coverTop, cm.fc, rb.fy);

      maxAs.xBot = Math.max(maxAs.xBot, asXB);
      maxAs.yBot = Math.max(maxAs.yBot, asYB);
      maxAs.xTop = Math.max(maxAs.xTop, asXT);
      maxAs.yTop = Math.max(maxAs.yTop, asYT);
      arrAs.xBot.push(asXB); arrAs.yBot.push(asYB);
      arrAs.xTop.push(asXT); arrAs.yTop.push(asYT);

      // 准永久组合裂缝宽度（取底/顶较大值）
      var wBot = Math.max(
        calcCrackWidth(qer.mxStarBot, el.h, p.coverBottom, asXB, 16, cm.ftk, rb.Es),
        calcCrackWidth(qer.myStarBot, el.h, p.coverBottom, asYB, 16, cm.ftk, rb.Es)
      );
      var wTop = Math.max(
        calcCrackWidth(qer.mxStarTop, el.h, p.coverTop, asXT, 14, cm.ftk, rb.Es),
        calcCrackWidth(qer.myStarTop, el.h, p.coverTop, asYT, 14, cm.ftk, rb.Es)
      );
      var wCr = Math.max(wBot, wTop);
      if (wCr > maxCrack) { maxCrack = wCr; }

      elemRebar.push({
        id: el.id,
        asXBot: asXB, asYBot: asYB, asXTop: asXT, asYTop: asYT,
        crack: wCr
      });
    });

    // 通长筋（取 70% 分位或最小配筋率对应的经济通长筋）+ 附加筋归并
    function percentile(arr, q) {
      if (!arr.length) { return 0; }
      var s = arr.slice().sort(function (a, b) { return a - b; });
      return s[Math.min(s.length - 1, Math.floor(s.length * q))];
    }
    var baseXBot = pickBarSpec(percentile(arrAs.xBot, 0.70), 14);
    var baseYBot = pickBarSpec(percentile(arrAs.yBot, 0.70), 14);
    var baseXTop = pickBarSpec(percentile(arrAs.xTop, 0.70), 12);
    var baseYTop = pickBarSpec(percentile(arrAs.yTop, 0.70), 12);

    var addZones = [];
    function collectAddZones(key, label, baseSpec) {
      var deficitElems = [];
      var maxDef = 0;
      elemRebar.forEach(function (er, idx) {
        var def = er[key] - baseSpec.area;
        if (def > 20) {
          deficitElems.push({ el: mElems[idx], def: def, req: er[key] });
          if (def > maxDef) { maxDef = def; }
        }
      });
      if (deficitElems.length) {
        var addSpec = pickBarSpec(maxDef, 12);
        var bb = polyBBox(deficitElems.map(function (d) { return [d.el.cx, d.el.cy]; }));
        addZones.push({
          key: key, label: label,
          elemCount: deficitElems.length,
          maxDeficit: round2(maxDef),
          spec: addSpec,
          tag: rb.tag + addSpec.dia + "@" + addSpec.spacing,
          bbox: bb
        });
      }
    }
    collectAddZones("asXBot", "X向板底附加筋", baseXBot);
    collectAddZones("asYBot", "Y向板底附加筋", baseYBot);
    collectAddZones("asXTop", "X向板顶附加筋", baseXTop);
    collectAddZones("asYTop", "Y向板顶附加筋", baseYTop);

    var grouped = {
      tag: rb.tag,
      base: {
        xBot: Object.assign({ label: "X向板底通长筋", text: rb.tag + baseXBot.dia + "@" + baseXBot.spacing }, baseXBot),
        yBot: Object.assign({ label: "Y向板底通长筋", text: rb.tag + baseYBot.dia + "@" + baseYBot.spacing }, baseYBot),
        xTop: Object.assign({ label: "X向板顶通长筋", text: rb.tag + baseXTop.dia + "@" + baseXTop.spacing }, baseXTop),
        yTop: Object.assign({ label: "Y向板顶通长筋", text: rb.tag + baseYTop.dia + "@" + baseYTop.spacing }, baseYTop)
      },
      addZones: addZones,
      crackMax: round3(maxCrack),
      crackLimit: num(p.crackLimit, 0.30),
      crackPass: maxCrack <= num(p.crackLimit, 0.30) + 1e-6,
      detailing: [
        { item: "双层双向配筋", ok: true, note: "板底与板顶均配置 X/Y 双向通长筋" },
        { item: "最小配筋率 ≥ 0.15%", ok: true, note: "按 JGJ 6 最小配筋率包络控制" },
        { item: "钢筋间距 100~200mm", ok: baseXBot.spacing <= 200 && baseYBot.spacing <= 200, note: "实配间距满足 100~200mm 构造要求" },
        { item: "准永久裂缝宽度", ok: maxCrack <= num(p.crackLimit, 0.30) + 1e-6, note: "wmax=" + maxCrack.toFixed(3) + "mm ≤ " + num(p.crackLimit, 0.30) + "mm" }
      ]
    };
    if (fnd.rebarPlan) { fnd.rebarPlan.grouped = grouped; }
    if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[6] = true; }

    return {
      elems: elemRebar,
      maxAs: maxAs,
      grouped: grouped
    };
  }

  /* ================= 10. 剖切线采样 ================= */

  function sampleSectionCut(fnd, x1, y1, x2, y2, comboId, nSamples) {
    if (!fnd || !fnd.mesh || !fnd.mesh.data || !fnd.results) { return null; }
    var combo = fnd.results.combos[comboId || "SLS"] || fnd.results.combos.SLS;
    if (!combo) { return null; }
    var n = Math.max(10, nSamples || 40);
    var L = Math.hypot(x2 - x1, y2 - y1);
    if (L < 1e-4) { return null; }
    var mElems = fnd.mesh.data.elems;
    var cElems = combo.data.elems;
    var pts = [];

    for (var i = 0; i <= n; i++) {
      var t = i / n;
      var px = x1 + (x2 - x1) * t;
      var py = y1 + (y2 - y1) * t;
      var bestIdx = -1, bestD = Infinity;
      for (var e = 0; e < mElems.length; e++) {
        var el = mElems[e];
        if (Math.abs(px - el.cx) <= el.dx * 0.55 && Math.abs(py - el.cy) <= el.dy * 0.55) {
          var d = Math.hypot(px - el.cx, py - el.cy);
          if (d < bestD) { bestD = d; bestIdx = e; }
        }
      }
      if (bestIdx >= 0) {
        var ce = cElems[bestIdx];
        pts.push({
          s: round3(t * L), x: round3(px), y: round3(py),
          w: round3(ce.w), pk: round2(ce.pk),
          mx: round2(ce.mx), my: round2(ce.my),
          qx: round2(ce.qx), qy: round2(ce.qy)
        });
      }
    }
    return { x1: x1, y1: y1, x2: x2, y2: y2, L: round3(L), comboId: combo.id, samples: pts };
  }

  /* ================= 11. SVG 平面配筋图与 HTML 计算书导出 ================= */

  function exportRebarSVG(fnd, opts) {
    opts = opts || {};
    var rafts = fnd.rafts || [];
    if (!rafts.length) { return "<svg xmlns='http://www.w3.org/2000/svg' width='600' height='400'><text x='20' y='40'>无筏板数据</text></svg>"; }
    var allPts = rafts.reduce(function (a, r) { return a.concat(r.pts || []); }, []);
    var bb = polyBBox(allPts);
    var W = opts.width || 960, H = opts.height || 700, pad = 70;
    var spanX = Math.max(1, bb.w), spanY = Math.max(1, bb.h);
    var sc = Math.min((W - 2 * pad) / spanX, (H - 2 * pad - 80) / spanY);
    function sx(x) { return pad + (x - bb.minX) * sc; }
    function sy(y) { return H - pad - 60 - (y - bb.minY) * sc; }

    var bg = opts.light !== false ? "#ffffff" : "#0f172a";
    var fg = opts.light !== false ? "#1e293b" : "#e2e8f0";
    var lineC = opts.light !== false ? "#334155" : "#94a3b8";

    var svg = [];
    svg.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">');
    svg.push('<rect width="' + W + '" height="' + H + '" fill="' + bg + '"/>');
    svg.push('<text x="24" y="30" fill="' + fg + '" font-size="16" font-weight="700" font-family="sans-serif">筏板基础平面配筋图（GB 50007 / JGJ 6）</text>');

    // 筏板轮廓与洞口
    rafts.forEach(function (r) {
      var d = (r.pts || []).map(function (p, i) { return (i ? "L" : "M") + sx(p[0]).toFixed(1) + "," + sy(p[1]).toFixed(1); }).join(" ") + " Z";
      svg.push('<path d="' + d + '" fill="rgba(59,130,246,0.08)" stroke="' + lineC + '" stroke-width="2"/>');
      (r.holes || []).forEach(function (h) {
        var dh = (h.pts || []).map(function (p, i) { return (i ? "L" : "M") + sx(p[0]).toFixed(1) + "," + sy(p[1]).toFixed(1); }).join(" ") + " Z";
        svg.push('<path d="' + dh + '" fill="' + bg + '" stroke="#ef4444" stroke-width="1.5" stroke-dasharray="4,3"/>');
      });
    });

    // 柱墩与集水坑
    (fnd.piers || []).forEach(function (pd) {
      svg.push('<rect x="' + sx(pd.x - pd.bx * 0.5).toFixed(1) + '" y="' + sy(pd.y + pd.by * 0.5).toFixed(1) +
        '" width="' + (pd.bx * sc).toFixed(1) + '" height="' + (pd.by * sc).toFixed(1) +
        '" fill="rgba(245,158,11,0.18)" stroke="#d97706" stroke-width="1.2" stroke-dasharray="5,3"/>');
    });
    (fnd.sumps || []).forEach(function (sp) {
      svg.push('<rect x="' + sx(sp.x - sp.lx * 0.5).toFixed(1) + '" y="' + sy(sp.y + sp.ly * 0.5).toFixed(1) +
        '" width="' + (sp.lx * sc).toFixed(1) + '" height="' + (sp.ly * sc).toFixed(1) +
        '" fill="rgba(6,182,212,0.18)" stroke="#0891b2" stroke-width="1.2"/>');
    });

    // 附加筋区域框与引线标注
    var grouped = fnd.results && fnd.results.rebar && fnd.results.rebar.grouped;
    if (grouped && grouped.addZones) {
      grouped.addZones.forEach(function (az, idx) {
        var b = az.bbox;
        var rx = sx(b.minX), ry = sy(b.maxY), rw = Math.max(16, (b.maxX - b.minX) * sc), rh = Math.max(16, (b.maxY - b.minY) * sc);
        svg.push('<rect x="' + rx.toFixed(1) + '" y="' + ry.toFixed(1) + '" width="' + rw.toFixed(1) + '" height="' + rh.toFixed(1) +
          '" fill="rgba(239,68,68,0.10)" stroke="#dc2626" stroke-width="1.2" stroke-dasharray="6,3"/>');
        svg.push('<text x="' + (rx + 4).toFixed(1) + '" y="' + (ry + 14 + idx * 13).toFixed(1) +
          '" fill="#dc2626" font-size="11" font-family="sans-serif">' + escHtml(az.label + ": " + az.tag) + '</text>');
      });
    }

    // 柱截面
    (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
      var w = Math.max(6, num(sp.bx, 0.5) * sc), h = Math.max(6, num(sp.by, 0.5) * sc);
      svg.push('<rect x="' + (sx(sp.x) - w / 2).toFixed(1) + '" y="' + (sy(sp.y) - h / 2).toFixed(1) +
        '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" fill="' + fg + '"/>');
    });

    // 底部配筋说明栏
    var noteY = H - 46;
    svg.push('<line x1="24" y1="' + (noteY - 14) + '" x2="' + (W - 24) + '" y2="' + (noteY - 14) + '" stroke="' + lineC + '" stroke-width="0.8"/>');
    var noteTxt = "筏板厚 h=" + Math.round(num(rafts[0].h, 1.0) * 1000) + "mm，" + fnd.params.conc + "，" + fnd.params.rebar;
    if (grouped) {
      noteTxt += " ｜ 板底通长：X " + grouped.base.xBot.text + " / Y " + grouped.base.yBot.text +
        " ｜ 板顶通长：X " + grouped.base.xTop.text + " / Y " + grouped.base.yTop.text;
    }
    svg.push('<text x="24" y="' + noteY + '" fill="' + fg + '" font-size="12" font-family="sans-serif">' + escHtml(noteTxt) + '</text>');
    svg.push('</svg>');
    return svg.join("\n");
  }

  function exportCalcBookHTML(fnd, mode) {
    mode = mode || "detail";
    var p = fnd.params || {};
    var res = fnd.results;
    var faInfo = (res && res.faInfo) || computeBearingCapacity(p);
    var v = res && res.verifications;
    var rb = res && res.rebar && res.rebar.grouped;
    var rows = [];
    rows.push('<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>筏板基础计算书</title>');
    rows.push('<style>body{font-family:"Microsoft YaHei",sans-serif;max-width:960px;margin:20px auto;padding:0 18px;color:#1e293b;line-height:1.6}h1{font-size:20px;border-bottom:2px solid #2563eb;padding-bottom:6px}h2{font-size:15px;color:#1d4ed8;margin-top:18px}table{border-collapse:collapse;width:100%;margin:8px 0;font-size:12.5px}th,td{border:1px solid #cbd5e1;padding:5px 8px;text-align:left}th{background:#f1f5f9}.ok{color:#16a34a;font-weight:700}.ng{color:#dc2626;font-weight:700}.formula{background:#f8fafc;border-left:3px solid #3b82f6;padding:6px 10px;font-family:monospace;font-size:12px;margin:6px 0}</style></head><body>');
    rows.push('<h1>FrameLab 筏板基础设计计算书（' + (mode === "brief" ? "简洁版" : "详细版") + '）</h1>');
    rows.push('<h2>1. 设计依据与基础总参数</h2>');
    rows.push('<table><tr><th>混凝土</th><td>' + escHtml(p.conc) + '</td><th>钢筋</th><td>' + escHtml(p.rebar) + '</td><th>保护层(底/顶)</th><td>' + p.coverBottom + ' / ' + p.coverTop + ' mm</td></tr>');
    rows.push('<tr><th>埋深 d</th><td>' + p.embedDepth + ' m</td><th>筏板底标高</th><td>' + p.zBottom + ' m</td><th>基床系数 k</th><td>' + p.k + ' kN/m³</td></tr>');
    rows.push('<tr><th>fak</th><td>' + p.fak + ' kPa</td><th>修正后 fa</th><td><b>' + faInfo.fa + ' kPa</b></td><th>1.2fa</th><td>' + faInfo.faMax + ' kPa</td></tr></table>');
    if (mode !== "brief") {
      rows.push('<div class="formula">' + escHtml(faInfo.formula) + '</div>');
    }

    if (v) {
      rows.push('<h2>2. 规范验算结论汇总</h2>');
      rows.push('<table><tr><th>验算项目</th><th>依据规范</th><th>计算值</th><th>限值</th><th>判定</th></tr>');
      rows.push('<tr><td>地基承载力(平均/最大)</td><td>GB 50007 §5.2</td><td>' + v.bearing.pkAvg + ' / ' + v.bearing.pkMax + ' kPa</td><td>≤ ' + v.bearing.fa + ' / ' + v.bearing.faMax + ' kPa</td><td class="' + (v.bearing.pass ? "ok" : "ng") + '">' + (v.bearing.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>准永久偏心距 (ex / ey)</td><td>JGJ 6 §5.1.3</td><td>' + v.eccentricity.ex + ' / ' + v.eccentricity.ey + ' m</td><td>≤ ' + v.eccentricity.eLimX + ' / ' + v.eccentricity.eLimY + ' m</td><td class="' + (v.eccentricity.pass ? "ok" : "ng") + '">' + (v.eccentricity.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>柱下受冲切最大利用比</td><td>JGJ 6 §6.2.2~6.2.3</td><td>' + v.punching.maxRatio + '</td><td>≤ 1.00</td><td class="' + (v.punching.pass ? "ok" : "ng") + '">' + (v.punching.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>距柱边 h0 受剪利用比</td><td>JGJ 6 §6.2.4</td><td>' + v.shear.maxRatio + '</td><td>≤ 1.00</td><td class="' + (v.shear.pass ? "ok" : "ng") + '">' + (v.shear.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>整体抗浮稳定 Kw</td><td>GB 50007 §5.4.3</td><td>' + v.antiFloat.Kw + '</td><td>≥ ' + v.antiFloat.KwLim + '</td><td class="' + (v.antiFloat.pass ? "ok" : "ng") + '">' + (v.antiFloat.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('<tr><td>最大沉降 / 整体倾斜</td><td>GB 50007 §5.3</td><td>' + v.settlement.maxW + ' mm / ' + v.settlement.tilt + '</td><td>≤ 200mm / ' + v.settlement.tiltLim + '</td><td class="' + (v.settlement.pass ? "ok" : "ng") + '">' + (v.settlement.pass ? "通过" : "超限") + '</td></tr>');
      rows.push('</table>');

      if (mode !== "brief" && v.punching.rows.length) {
        rows.push('<h2>3. 逐柱冲切验算明细</h2>');
        rows.push('<table><tr><th>柱号</th><th>位置</th><th>h0(m)</th><th>Nd(kN)</th><th>Fl(kN)</th><th>um(m)</th><th>τmax(kPa)</th><th>限值(kPa)</th><th>利用比</th><th>判定</th></tr>');
        v.punching.rows.forEach(function (r) {
          rows.push('<tr><td>' + escHtml(r.id) + '</td><td>' + r.posType + '</td><td>' + r.h0 + '</td><td>' + r.Nd + '</td><td>' + r.Fl + '</td><td>' + r.um + '</td><td>' + r.tauMax + '</td><td>' + r.tauLim + '</td><td>' + r.ratio + '</td><td class="' + (r.pass ? "ok" : "ng") + '">' + (r.pass ? "通过" : "超限") + '</td></tr>');
        });
        rows.push('</table>');
      }
    }

    if (rb) {
      rows.push('<h2>4. 配筋归并方案与裂缝验算</h2>');
      rows.push('<table><tr><th>部位</th><th>通长配筋</th><th>实配面积(mm²/m)</th></tr>');
      ["xBot", "yBot", "xTop", "yTop"].forEach(function (k) {
        var b = rb.base[k];
        rows.push('<tr><td>' + escHtml(b.label) + '</td><td><b>' + escHtml(b.text) + '</b></td><td>' + b.area + '</td></tr>');
      });
      rows.push('</table>');
      if (rb.addZones.length) {
        rows.push('<p><b>局部附加筋：</b>' + rb.addZones.map(function (z) { return escHtml(z.label + " " + z.tag + "（" + z.elemCount + " 单元）"); }).join("；") + '</p>');
      }
      rows.push('<p>准永久组合最大裂缝宽度：<b>' + rb.crackMax + ' mm</b>（限值 ' + rb.crackLimit + ' mm，' + (rb.crackPass ? "通过" : "超限") + '）</p>');
    }
    rows.push('</body></html>');
    return rows.join("\n");
  }

  /* ================= 12. 序列化（不含冗余大缓存结果以减小 .framelab.json 体积） ================= */

  function serializeFoundation(fnd) {
    if (!fnd) { return null; }
    return {
      version: fnd.version || 1,
      params: clone(fnd.params),
      rafts: clone(fnd.rafts || []),
      piers: clone(fnd.piers || []),
      thickenZones: clone(fnd.thickenZones || []),
      sumps: clone(fnd.sumps || []),
      postPourStrips: clone(fnd.postPourStrips || []),
      kZones: clone(fnd.kZones || []),
      beams: clone(fnd.beams || []),
      piles: clone(fnd.piles || []),
      loads: clone(fnd.loads || { fromSuper: true, superSumN: 0, superPoints: [], extra: [] }),
      mesh: { size: num(fnd.mesh && fnd.mesh.size, 1.0), forceColNodes: !(fnd.mesh && fnd.mesh.forceColNodes === false), data: null },
      cuts: clone(fnd.cuts || []),
      rebarPlan: clone(fnd.rebarPlan || {}),
      stepState: clone(fnd.stepState || { activeStep: 1, completed: {}, dirtyFrom: null })
    };
  }

  var api = {
    version: VERSION,
    CONC: CONC,
    REBAR: REBAR,
    SOIL_PRESETS: SOIL_PRESETS,
    defaultParams: defaultParams,
    createFoundation: createFoundation,
    computeBearingCapacity: computeBearingCapacity,
    markDirty: markDirty,
    polyArea: polyArea,
    polyCentroid: polyCentroid,
    polyBBox: polyBBox,
    pointInPoly: pointInPoly,
    pointInRaft: pointInRaft,
    rectPoly: rectPoly,
    offsetPolygon: offsetPolygon,
    offsetEdge: offsetEdge,
    autoOutlineFromLoads: autoOutlineFromLoads,
    extractSuperLoads: extractSuperLoads,
    queryLocalProps: queryLocalProps,
    generateMesh: generateMesh,
    checkModel: checkModel,
    solveRaft: solveRaft,
    sampleSectionCut: sampleSectionCut,
    exportRebarSVG: exportRebarSVG,
    exportCalcBookHTML: exportCalcBookHTML,
    serializeFoundation: serializeFoundation
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameRaft = api;
})(typeof window !== "undefined" ? window : globalThis);
