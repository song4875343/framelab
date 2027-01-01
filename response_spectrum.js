/* FrameLab 振型分解反应谱分析独立模块（全面对齐 YJK：CQC 法 + SRSS 法）
 * ----------------------------------------------------------------------------
 * 零外部依赖，可同时在浏览器 (window.FrameResponseSpectrum) 与 Node (module.exports) 中运行。
 * 复用 FrameSolver.assemble / recover 共享 2D/3D 精确刚度矩阵与单元内力恢复，
 * 与整体指标模块 overall_report.js 的 modalSpectrum 接口原生对接。
 *
 * 核心算法与规范依据（GB 50011-2010 / JGJ 3-2010）：
 *   1. 质量矩阵装配：结构自重 + 恒载 D × cD + 活载 L × ψq（GB 50011 §5.1.3 重力荷载代表值）；
 *   2. Guyan 静力凝聚 + 对称矩阵循环 Jacobi 特征值求解（精确消除无质量转动/中间细分自由度）；
 *   3. 振型动力学参数：原始/折减周期 T = ψT·T_raw、平动/扭转方向因子 (Ux/Uy/Rz)、
 *      主方向角、扭转周期比 Tt/T1（JGJ 3 §3.4.5）、有效质量参与系数 ΣM* ≥ 90%（JGJ 3 §5.1.13）；
 *   4. GB 50011 §5.1.5 地震影响系数曲线 α(T)（支持多遇/设防/罕遇地震水准及阻尼比自动调整）；
 *   5. 振型组合法：
 *      - CQC 法（完全二次型组合，GB 50011 §5.2.3 / Der Kiureghian 耦联相关系数 ρ_jk）；
 *      - SRSS 法（平方和开平方法，GB 50011 §5.2.2）；
 *      所有位移、层间位移、楼层剪力、倾覆力矩、杆件内力与面应力均在单阶振型内精确求得后再行组合；
 *   6. YJK 工程功能对齐：主轴斜交角、±5% 偶然偏心（Ex+/Ex-/Ey+/Ey-）、双向地震（Ex+0.85Ey / Ey+0.85Ex）、
 *      竖向地震（Ez，0.65αmax）、最小剪重比自动放大（GB 50011 §5.2.5）及单阶振型形态可视化 ana 对象。
 */
(function (global) {
  "use strict";

  var VERSION = "1.0.0";
  var G_ACC = 9.80665; // m/s²

  // GB 50011-2010 表 5.1.4-1 水平地震影响系数最大值 α_max（多遇 / 设防 / 罕遇）
  var ALPHA_MAX_TABLE = {
    "0":   { frequent: 0,    moderate: 0,    rare: 0 },
    "6":   { frequent: 0.04, moderate: 0.12, rare: 0.28 },
    "7":   { frequent: 0.08, moderate: 0.23, rare: 0.50 },
    "7.5": { frequent: 0.12, moderate: 0.34, rare: 0.72 },
    "8":   { frequent: 0.16, moderate: 0.45, rare: 0.90 },
    "8.5": { frequent: 0.24, moderate: 0.68, rare: 1.20 },
    "9":   { frequent: 0.32, moderate: 0.90, rare: 1.40 }
  };

  var LEVEL_LABELS = {
    frequent: "多遇地震（小震）",
    moderate: "设防地震（中震）",
    rare: "罕遇地震（大震）"
  };

  var SHEAR_WT_MIN = { "0": 0, "6": 0.8, "7": 1.6, "7.5": 2.4, "8": 3.2, "8.5": 4.8, "9": 6.4 };

  function fx(v, d) { return (v != null && isFinite(v)) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function zeros(n, m) {
    var a = new Array(n);
    for (var i = 0; i < n; i++) { a[i] = new Array(m).fill(0); }
    return a;
  }

  /* ==================== 1. GB 50011 §5.1.5 设计反应谱与 CQC 相关系数 ==================== */

  function spectrumParams(cfg, opts) {
    cfg = cfg || {};
    opts = opts || {};
    var inten = String(cfg.seismicIntensity != null ? cfg.seismicIntensity : "7");
    var level = opts.seismicLevel || "frequent";
    var row = ALPHA_MAX_TABLE[inten] || ALPHA_MAX_TABLE["7"];
    var alphaMax = isFinite(opts.alphaMax) ? Number(opts.alphaMax) : (row[level] != null ? row[level] : row.frequent);
    var zeta = isFinite(opts.dampingRatio) ? Number(opts.dampingRatio) : (isFinite(cfg.dampingRatio) ? Number(cfg.dampingRatio) : 0.05);
    zeta = Math.max(0.005, Math.min(0.30, zeta));
    var tgBase = isFinite(opts.tg) ? Number(opts.tg) : (isFinite(cfg.tg) ? Number(cfg.tg) : 0.40);
    // GB 50011 §5.1.4：罕遇地震特征周期增加 0.05s
    var tg = tgBase + (level === "rare" && !isFinite(opts.tg) ? 0.05 : 0);
    var gamma = 0.9 + (0.05 - zeta) / (0.3 + 6 * zeta);
    var eta1 = Math.max(0, 0.02 + (0.05 - zeta) / (4 + 32 * zeta));
    var eta2 = Math.max(0.55, 1 + (0.05 - zeta) / (0.08 + 1.6 * zeta));
    var swLim = (cfg.shearWeightLim != null && isFinite(cfg.shearWeightLim)) ? Number(cfg.shearWeightLim) : (SHEAR_WT_MIN[inten] || 0);
    return {
      intensity: inten, level: level, levelLabel: LEVEL_LABELS[level] || LEVEL_LABELS.frequent,
      alphaMax: alphaMax, zeta: zeta, tg: tg, gamma: gamma, eta1: eta1, eta2: eta2,
      periodFactor: isFinite(cfg.periodFactor) ? Number(cfg.periodFactor) : 1.0,
      shearWeightLim: swLim
    };
  }

  function spectrumAlpha(T, sp) {
    if (!sp || sp.alphaMax <= 0) { return 0; }
    var t = Math.max(0, Number(T) || 0);
    if (t < 0.1) { return (0.45 + (sp.eta2 - 0.45) * (t / 0.1)) * sp.alphaMax; }
    if (t <= sp.tg) { return sp.eta2 * sp.alphaMax; }
    if (t <= 5 * sp.tg) { return Math.pow(sp.tg / t, sp.gamma) * sp.eta2 * sp.alphaMax; }
    var a5 = Math.pow(0.2, sp.gamma) * sp.eta2;
    return Math.max(0, (a5 - sp.eta1 * (t - 5 * sp.tg)) * sp.alphaMax);
  }

  // GB 50011 §5.2.3 / Der Kiureghian (1981) CQC 振型耦联相关系数 ρ_jk
  function cqcRho(Ti, Tj, zi, zj) {
    if (!(Ti > 1e-12) || !(Tj > 1e-12)) { return 0; }
    var d1 = Math.max(1e-4, Number(zi) || 0.05);
    var d2 = Math.max(1e-4, Number(zj != null ? zj : d1));
    // 保证对称性 ρ(i,j) = ρ(j,i)
    var r = (Tj <= Ti) ? (Tj / Ti) : (Ti / Tj);
    var zA = (Tj <= Ti) ? d1 : d2;
    var zB = (Tj <= Ti) ? d2 : d1;
    var num = 8 * Math.sqrt(zA * zB) * (zA + r * zB) * Math.pow(r, 1.5);
    var oneMr2 = 1 - r * r;
    var den = oneMr2 * oneMr2 + 4 * zA * zB * r * (1 + r * r) + 4 * (zA * zA + zB * zB) * r * r;
    if (den < 1e-18) { return 1.0; }
    var rho = num / den;
    return Math.max(0, Math.min(1, rho));
  }

  function buildCorrelationMatrix(modes, zeta) {
    var m = modes.length, R = zeros(m, m);
    for (var i = 0; i < m; i++) {
      R[i][i] = 1.0;
      for (var j = i + 1; j < m; j++) {
        var r = cqcRho(modes[i].T, modes[j].T, zeta, zeta);
        R[i][j] = r; R[j][i] = r;
      }
    }
    return R;
  }

  function combineScalar(vals, method, rhoMat) {
    var m = vals.length;
    if (!m) { return 0; }
    if (method === "SRSS") {
      var s2 = 0;
      for (var i = 0; i < m; i++) { s2 += vals[i] * vals[i]; }
      return Math.sqrt(Math.max(0, s2));
    }
    var sum = 0;
    for (var a = 0; a < m; a++) {
      var va = vals[a];
      if (!va) { continue; }
      sum += va * va;
      var row = rhoMat[a];
      for (var b = a + 1; b < m; b++) {
        var vb = vals[b];
        if (vb && row[b]) { sum += 2 * row[b] * va * vb; }
      }
    }
    return Math.sqrt(Math.max(0, sum));
  }

  // 线性分布弯矩（无跨内分布荷载）二次型精确 CQC/SRSS 系数 [A, B, C]：
  // M(ξ)^2 = (1-ξ)^2 * A + 2ξ(1-ξ) * B + ξ^2 * C（比逐站 13 次 O(M²) 循环快 17× 且机器精度等价）
  function combineLinearPair(v0, v1, method, rhoMat, out3) {
    var m = v0.length, A = 0, B = 0, C = 0;
    if (method === "SRSS") {
      for (var i = 0; i < m; i++) {
        var a = v0[i], b = v1[i];
        A += a * a; B += a * b; C += b * b;
      }
    } else {
      for (var i2 = 0; i2 < m; i2++) {
        var ai = v0[i2], bi = v1[i2];
        if (!ai && !bi) { continue; }
        A += ai * ai; B += ai * bi; C += bi * bi;
        var row = rhoMat[i2];
        for (var j = i2 + 1; j < m; j++) {
          var r = row[j];
          if (!r) { continue; }
          var aj = v0[j], bj = v1[j];
          if (!aj && !bj) { continue; }
          A += 2 * r * ai * aj;
          B += r * (ai * bj + bi * aj);
          C += 2 * r * bi * bj;
        }
      }
    }
    out3[0] = A; out3[1] = B; out3[2] = C;
  }

  /* ==================== 2. 数值线性代数：多右端项求解 + 对称循环 Jacobi 特征值 ==================== */

  // 求解 A * X = B，其中 A 为 n×n，B 为 n×k；含微小主元保护防止机构自由度奇异
  function solveMultiRHS(A, B) {
    var n = A.length, k = B.length ? B[0].length : 0;
    if (n === 0 || k === 0) { return zeros(n, k); }
    var M = new Array(n), R = new Array(n);
    var maxDiag = 0;
    for (var i = 0; i < n; i++) {
      M[i] = A[i].slice();
      R[i] = B[i].slice();
      if (Math.abs(M[i][i]) > maxDiag) { maxDiag = Math.abs(M[i][i]); }
    }
    var tiny = Math.max(1e-14, maxDiag * 1e-14);
    for (var col = 0; col < n; col++) {
      var piv = col, best = Math.abs(M[col][col]);
      for (var r = col + 1; r < n; r++) {
        var v = Math.abs(M[r][col]);
        if (v > best) { best = v; piv = r; }
      }
      if (piv !== col) {
        var tmpM = M[col]; M[col] = M[piv]; M[piv] = tmpM;
        var tmpR = R[col]; R[col] = R[piv]; R[piv] = tmpR;
      }
      var diag = M[col][col];
      if (Math.abs(diag) < tiny) { diag = diag >= 0 ? tiny : -tiny; M[col][col] = diag; }
      var rowC = M[col], rhsC = R[col];
      for (var r2 = col + 1; r2 < n; r2++) {
        var f = M[r2][col] / diag;
        if (f === 0) { continue; }
        var rowR = M[r2], rhsR = R[r2];
        for (var c = col + 1; c < n; c++) { rowR[c] -= f * rowC[c]; }
        for (var j = 0; j < k; j++) { rhsR[j] -= f * rhsC[j]; }
      }
    }
    var X = zeros(n, k);
    for (var i2 = n - 1; i2 >= 0; i2--) {
      var rowI = M[i2], diagI = rowI[i2], rhsI = R[i2], xI = X[i2];
      for (var j2 = 0; j2 < k; j2++) {
        var s = rhsI[j2];
        for (var c2 = i2 + 1; c2 < n; c2++) { s -= rowI[c2] * X[c2][j2]; }
        xI[j2] = s / diagI;
      }
    }
    return X;
  }

  // 经典实对称矩阵循环 Jacobi 特征值求解器（返回升序特征值与列特征向量矩阵）
  function jacobiEigenSymmetric(Ain) {
    var n = Ain.length;
    var A = new Array(n), V = zeros(n, n);
    var diagMax = 0;
    for (var i = 0; i < n; i++) {
      A[i] = Ain[i].slice();
      V[i][i] = 1.0;
      if (Math.abs(A[i][i]) > diagMax) { diagMax = Math.abs(A[i][i]); }
    }
    var tol = Math.max(1e-12, diagMax * 1e-12);
    var maxSweeps = 60;
    for (var sweep = 0; sweep < maxSweeps; sweep++) {
      var offMax = 0;
      for (var p = 0; p < n - 1; p++) {
        for (var q = p + 1; q < n; q++) {
          var apq = A[p][q];
          var absApq = Math.abs(apq);
          if (absApq > offMax) { offMax = absApq; }
          if (absApq <= tol) { continue; }
          var app = A[p][p], aqq = A[q][q];
          var tau = (aqq - app) / (2 * apq);
          var t = (tau >= 0) ? (1 / (tau + Math.sqrt(1 + tau * tau))) : (-1 / (-tau + Math.sqrt(1 + tau * tau)));
          var c = 1 / Math.sqrt(1 + t * t);
          var s = t * c;
          A[p][p] = app - t * apq;
          A[q][q] = aqq + t * apq;
          A[p][q] = 0; A[q][p] = 0;
          for (var r = 0; r < n; r++) {
            if (r === p || r === q) { continue; }
            var arp = A[r][p], arq = A[r][q];
            var nrp = c * arp - s * arq, nrq = s * arp + c * arq;
            A[r][p] = nrp; A[p][r] = nrp;
            A[r][q] = nrq; A[q][r] = nrq;
          }
          for (var rv = 0; rv < n; rv++) {
            var vrp = V[rv][p], vrq = V[rv][q];
            V[rv][p] = c * vrp - s * vrq;
            V[rv][q] = s * vrp + c * vrq;
          }
        }
      }
      if (offMax <= tol) { break; }
    }
    var pairs = [];
    for (var k = 0; k < n; k++) { pairs.push({ val: A[k][k], idx: k }); }
    pairs.sort(function (a, b) { return a.val - b.val; });
    var vals = new Array(n), vecs = zeros(n, n);
    for (var col = 0; col < n; col++) {
      vals[col] = pairs[col].val;
      var src = pairs[col].idx;
      for (var row = 0; row < n; row++) { vecs[row][col] = V[row][src]; }
    }
    return { values: vals, vectors: vecs };
  }

  /* ==================== 3. 质量矩阵与楼层聚类（对齐 YJK WMASS） ==================== */

  function sectionArea(sec) {
    if (!sec) { return 0.12; }
    if (sec.type === "rect") { return Math.max(0, (sec.b || 0.3) * (sec.h || 0.5)); }
    if (sec.type === "circle") { var d = sec.d || 0.4; return Math.PI * d * d / 4; }
    if (sec.type === "I") {
      var h = sec.h || 0.4, b = sec.b || 0.2, tw = sec.tw || 0.008, tf = sec.tf || 0.012;
      return Math.max(0, 2 * b * tf + Math.max(0, h - 2 * tf) * tw);
    }
    if (sec.type === "box") {
      var hb = sec.h || 0.3, bb = sec.b || 0.3, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      return Math.max(0, bb * hb - bi * hi);
    }
    if (sec.type === "pipe") {
      var dp = sec.d || 0.3, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      return Math.max(0, Math.PI * (dp * dp - di * di) / 4);
    }
    return 0.12;
  }
  function matUnitWeight(mat) {
    var lb = String((mat && mat.label) || "").toUpperCase();
    if (/(?:^|[^A-Z0-9])Q\d{3}|STEEL|钢/.test(lb)) { return 78.5; }
    if (lb.indexOf("AL") >= 0) { return 27.0; }
    return 25.0;
  }
  function polyArea3D(pts) {
    if (!pts || pts.length < 3) { return 0; }
    var area = 0;
    for (var j = 1; j < pts.length - 1; j++) {
      var u0 = pts[j][0] - pts[0][0], u1 = pts[j][1] - pts[0][1], u2 = pts[j][2] - pts[0][2];
      var v0 = pts[j + 1][0] - pts[0][0], v1 = pts[j + 1][1] - pts[0][1], v2 = pts[j + 1][2] - pts[0][2];
      area += Math.hypot(u1 * v2 - u2 * v1, u2 * v0 - u0 * v2, u0 * v1 - u1 * v0) * 0.5;
    }
    return area;
  }

  // 装配节点集中重力 W_i (kN) 与质量 M_i = W_i / g (t)，返回全自由度质量对角阵 Mdiag
  function assembleMass(sys, args, cfg) {
    var model = sys.model || { nodes: [], members: [], areas: [] };
    var nodes = model.nodes || [], members = model.members || [], areas = model.areas || [];
    var memMat = (args && args.memMat) || {}, memSec = (args && args.memSec) || {};
    var areaMat = (args && args.areaMat) || {}, areaSec = (args && args.areaSec) || {};
    var loadCaseStore = (args && args.loadCaseStore) || {};
    var idx = sys.idx || {}, all3 = sys.all3 || [], is3D = !!sys.is3D, st = sys.stride;
    var nAll = all3.length;
    var nodeW = new Array(nAll).fill(0); // kN（重力荷载代表值）
    var nodesMap = {};
    nodes.forEach(function (n) { nodesMap[n.id] = n; });

    var dCoef = isFinite(cfg.gravityDeadCoef) ? Number(cfg.gravityDeadCoef) : 1.0;
    var qCoef = isFinite(cfg.liveCombPsiQ) ? Number(cfg.liveCombPsiQ) : 0.5;

    // 1) 结构自重（按杆件两端节点均分，保证质量落在模型结构节点上，内部细分节点通过 Guyan 凝聚精确保留弯曲形态）
    var selfWt = 0, deadExtWt = 0, liveWt = 0;
    members.forEach(function (m) {
      var ia = idx[m.a], ib = idx[m.b];
      if (ia === undefined || ib === undefined) { return; }
      var pA = all3[ia], pB = all3[ib];
      var L = m.L || Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
      var w = sectionArea(memSec[m.id]) * matUnitWeight(memMat[m.id]) * L * dCoef;
      selfWt += w;
      nodeW[ia] += w * 0.5;
      nodeW[ib] += w * 0.5;
    });
    areas.forEach(function (a) {
      var gids = (a.nodes || []).map(function (id) { return idx[id]; }).filter(function (g) { return g !== undefined; });
      if (gids.length < 3) { return; }
      var pts = gids.map(function (g) { return all3[g]; });
      var A = polyArea3D(pts);
      var secA = areaSec[a.id] || { t: 0.2 };
      var w = A * (secA.t || 0.2) * matUnitWeight(areaMat[a.id]) * dCoef;
      selfWt += w;
      for (var k = 0; k < gids.length; k++) { nodeW[gids[k]] += w / gids.length; }
    });

    // 2) 外加恒载 D 与活载 L 竖向荷载转为质量（GB 50011 §5.1.3: G = cD·D + ψq·L）
    function addVerticalLoadMass(caseId, factor) {
      var b = loadCaseStore[caseId], added = 0;
      if (!b || factor <= 0) { return 0; }
      Object.keys(b.nodeLoads || {}).forEach(function (nid) {
        var nl = b.nodeLoads[nid], gi = idx[+nid];
        if (!nl || gi === undefined) { return; }
        var fz = (nl.fz != null ? nl.fz : nl.fy) || 0;
        if (Math.abs(fz) > 1e-12) {
          var w = Math.abs(fz) * factor;
          nodeW[gi] += w; added += w;
        }
      });
      Object.keys(b.memLoads || {}).forEach(function (mid) {
        var arr = b.memLoads[mid], m = null;
        for (var j = 0; j < members.length; j++) { if (String(members[j].id) === String(mid)) { m = members[j]; break; } }
        if (!m || !Array.isArray(arr)) { return; }
        var ia = idx[m.a], ib = idx[m.b];
        if (ia === undefined || ib === undefined) { return; }
        var pA = all3[ia], pB = all3[ib];
        var L = m.L || Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
        var dZ = Math.abs(pB[2] - pA[2]);
        var cosSlope = L > 1e-9 ? Math.sqrt(Math.max(0, 1 - (dZ / L) * (dZ / L))) : 1;
        var sumW = 0;
        arr.forEach(function (ld) {
          if (!ld) { return; }
          if (ld.type === "udl") { sumW += Math.abs(ld.q || 0) * L * cosSlope; }
          else if (ld.type === "point") { sumW += Math.abs(ld.P || 0) * cosSlope; }
          else if (ld.type === "trap") {
            var span = Math.max(0, (ld.d == null ? L : ld.d) - (ld.c || 0));
            sumW += Math.abs(((ld.q1 || 0) + (ld.q2 || 0)) * 0.5) * span * cosSlope;
          }
        });
        if (sumW > 0) {
          var w = sumW * factor;
          nodeW[ia] += w * 0.5; nodeW[ib] += w * 0.5; added += w;
        }
      });
      Object.keys(b.areaLoads || {}).forEach(function (aid) {
        var al = b.areaLoads[aid], a = null;
        for (var j = 0; j < areas.length; j++) { if (String(areas[j].id) === String(aid)) { a = areas[j]; break; } }
        if (!a || !al) { return; }
        var qz = (al.qz != null ? al.qz : al.qy) || 0;
        if (Math.abs(qz) <= 1e-12) { return; }
        var gids = (a.nodes || []).map(function (id) { return idx[id]; }).filter(function (g) { return g !== undefined; });
        if (gids.length < 3) { return; }
        var A = polyArea3D(gids.map(function (g) { return all3[g]; }));
        var w = Math.abs(qz) * A * factor;
        for (var k = 0; k < gids.length; k++) { nodeW[gids[k]] += w / gids.length; }
        added += w;
      });
      return added;
    }
    deadExtWt = addVerticalLoadMass("D", dCoef);
    liveWt = addVerticalLoadMass("L", qCoef);

    // 兼容单跨简支梁（所有模型节点均被支座约束）：若无任何自由平动质量节点，自动把质量均分到杆件子单元自由节点
    function countFreeMassDofs(wArr) {
      var cnt = 0;
      for (var i = 0; i < nAll; i++) {
        if (wArr[i] <= 1e-12) { continue; }
        if (!sys.fixed[st * i]) { cnt++; }
        if (!sys.fixed[st * i + 1]) { cnt++; }
        if (is3D && !sys.fixed[st * i + 2]) { cnt++; }
      }
      return cnt;
    }
    if (countFreeMassDofs(nodeW) === 0 && (sys.elems || []).length > 0) {
      nodeW.fill(0);
      sys.elems.forEach(function (el) {
        var m = el.member;
        var wSub = sectionArea(memSec[m.id]) * matUnitWeight(memMat[m.id]) * el.Lsub * dCoef;
        if (wSub <= 0) { wSub = 1.0 * el.Lsub; }
        nodeW[el.a] += wSub * 0.5;
        nodeW[el.b] += wSub * 0.5;
      });
    }

    var Mdiag = new Array(sys.ndof).fill(0);
    var totalActiveMassX = 0, totalActiveMassY = 0, totalActiveMassZ = 0, totalWeight = 0;
    for (var i = 0; i < nAll; i++) {
      var wi = nodeW[i];
      if (wi <= 0) { continue; }
      totalWeight += wi;
      var mi = wi / G_ACC; // tonnes
      if (!is3D) {
        Mdiag[3 * i] = mi;     // ux
        Mdiag[3 * i + 1] = mi; // uz
        if (!sys.fixed[3 * i]) { totalActiveMassX += mi; }
        if (!sys.fixed[3 * i + 1]) { totalActiveMassZ += mi; }
      } else {
        Mdiag[6 * i] = mi;     // ux
        Mdiag[6 * i + 1] = mi; // uy
        Mdiag[6 * i + 2] = mi; // uz
        if (!sys.fixed[6 * i]) { totalActiveMassX += mi; }
        if (!sys.fixed[6 * i + 1]) { totalActiveMassY += mi; }
        if (!sys.fixed[6 * i + 2]) { totalActiveMassZ += mi; }
      }
    }

    return {
      nodeW: nodeW, Mdiag: Mdiag,
      totalWeight: totalWeight, selfWt: selfWt, deadExtWt: deadExtWt, liveWt: liveWt,
      totalActiveMassX: totalActiveMassX, totalActiveMassY: totalActiveMassY, totalActiveMassZ: totalActiveMassZ
    };
  }

  // 楼层聚类（与 overall_report.js 保持一致，供逐层剪力/位移/质心计算）
  function buildStories(sys, massInfo) {
    var nodes = sys.nodes || [], idx = sys.idx || {}, all3 = sys.all3 || [];
    var zRaw = nodes.map(function (n) {
      var gi = idx[n.id];
      return { id: n.id, gi: gi, z: gi !== undefined ? all3[gi][2] : (isFinite(n.z) ? n.z : (n.y || 0)) };
    }).sort(function (a, b) { return a.z - b.z; });
    var levels = [];
    zRaw.forEach(function (item) {
      if (!levels.length || Math.abs(item.z - levels[levels.length - 1].z) > 0.05) {
        levels.push({ z: item.z, nodeIds: [item.id], gids: item.gi !== undefined ? [item.gi] : [] });
      } else {
        levels[levels.length - 1].nodeIds.push(item.id);
        if (item.gi !== undefined) { levels[levels.length - 1].gids.push(item.gi); }
      }
    });
    function nearestLevel(z) {
      var bi = 0, bd = Infinity;
      for (var i = 0; i < levels.length; i++) {
        var d = Math.abs(z - levels[i].z);
        if (d < bd) { bd = d; bi = i; }
      }
      return bi;
    }
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    all3.forEach(function (p) {
      if (p[0] < minX) { minX = p[0]; } if (p[0] > maxX) { maxX = p[0]; }
      if (p[1] < minY) { minY = p[1]; } if (p[1] > maxY) { maxY = p[1]; }
    });
    if (!all3.length) { minX = maxX = minY = maxY = 0; }

    var levelG = levels.map(function () { return 0; });
    var levelXm = levels.map(function () { return 0; });
    var levelYm = levels.map(function () { return 0; });
    for (var gi = 0; gi < all3.length; gi++) {
      var w = massInfo.nodeW[gi] || 0;
      if (w <= 0) { continue; }
      var lv = nearestLevel(all3[gi][2]);
      levelG[lv] += w;
      levelXm[lv] += w * all3[gi][0];
      levelYm[lv] += w * all3[gi][1];
    }
    var gX = 0, gY = 0, gW = 0;
    for (var l = 0; l < levels.length; l++) {
      if (levelG[l] > 1e-9) {
        levelXm[l] /= levelG[l]; levelYm[l] /= levelG[l];
      } else {
        levelXm[l] = (minX + maxX) * 0.5; levelYm[l] = (minY + maxY) * 0.5;
      }
      if (l > 0) { gX += levelG[l] * levelXm[l]; gY += levelG[l] * levelYm[l]; gW += levelG[l]; }
    }
    var centerX = gW > 1e-9 ? (gX / gW) : ((minX + maxX) * 0.5);
    var centerY = gW > 1e-9 ? (gY / gW) : ((minY + maxY) * 0.5);

    return {
      levels: levels, nStories: Math.max(0, levels.length - 1), nearestLevel: nearestLevel,
      levelG: levelG, levelXm: levelXm, levelYm: levelYm,
      Bx: Math.max(0, maxX - minX), By: Math.max(0, maxY - minY),
      centerX: centerX, centerY: centerY
    };
  }

  var _modalMethod = "ritz"; // "ritz" (默认，YJK/ETABS 同款 Block LDR) | "subspace" (Bathe 子空间迭代)
  function normalizeModalMethod(m) {
    return String(m || "ritz").trim().toLowerCase() === "subspace" ? "subspace" : "ritz";
  }
  function setModalMethod(m) {
    _modalMethod = normalizeModalMethod(m);
    return _modalMethod;
  }
  function getModalMethod() { return _modalMethod; }

  /* ==================== 4. 模态特征值求解（默认 Block Ritz / LDR，保留子空间迭代） ==================== */

  function solveModes(sys, massInfo, storyInfo, sp, maxModes, onProgress, includeVertical, modalMethod) {
    var effMethod = normalizeModalMethod(modalMethod || _modalMethod);
    var ndof = sys.ndof, is3D = !!sys.is3D, all3 = sys.all3;
    var master = [], slave = [];
    for (var d = 0; d < ndof; d++) {
      if (sys.fixed[d]) { continue; }
      // 3D 未启用竖向地震时滤除 uz 质量自由度，避免局部竖向振型挤占前序抗震模态并提速子空间迭代
      if (is3D && !includeVertical && (d % 6 === 2)) {
        slave.push(d);
        continue;
      }
      if (massInfo.Mdiag[d] > 1e-12) { master.push(d); }
      else { slave.push(d); }
    }
    // 兜底：若水平自由度全被约束（如纯竖向简支梁），自动回退包含全部质量自由度
    if (master.length === 0) {
      slave = [];
      for (var dFb = 0; dFb < ndof; dFb++) {
        if (sys.fixed[dFb]) { continue; }
        if (massInfo.Mdiag[dFb] > 1e-12) { master.push(dFb); }
        else { slave.push(dFb); }
      }
    }
    var nm = master.length, ns = slave.length;
    if (nm === 0) {
      return { ok: false, error: "无自由质量自由度（请检查支座约束与模型几何）", modes: [] };
    }

    // 优先使用 solver.js 已分解的稀疏 Skyline LDL^T（零稠密 Kss，百万级提速）
    var fac = sys.factor || null;
    if (!fac && sys.Ksp && global.FrameSolver && global.FrameSolver.utils && global.FrameSolver.utils.factorizeSparseSym) {
      fac = global.FrameSolver.utils.factorizeSparseSym(sys.Ksp, sys.free, sys.stride || (is3D ? 6 : 3), ndof);
    }
    if (!fac) {
      return { ok: false, error: "缺少稀疏刚度分解器（请确认 solver.js 版本）", modes: [] };
    }

    // 构建刚体影响向量 r_x, r_y, r_z, r_theta（绕楼层质心）
    var rx = new Float64Array(ndof), ry = new Float64Array(ndof), rz = new Float64Array(ndof), rth = new Float64Array(ndof);
    var totalITheta = 0;
    for (var gi = 0; gi < all3.length; gi++) {
      var w = massInfo.nodeW[gi] || 0;
      var mi = w / G_ACC;
      var lv = storyInfo.levels.length ? storyInfo.nearestLevel(all3[gi][2]) : 0;
      var cx = storyInfo.levels.length ? storyInfo.levelXm[lv] : storyInfo.centerX;
      var cy = storyInfo.levels.length ? storyInfo.levelYm[lv] : storyInfo.centerY;
      var dx = all3[gi][0] - cx, dy = all3[gi][1] - cy;
      if (!is3D) {
        rx[3 * gi] = 1;
        rz[3 * gi + 1] = 1;
      } else {
        rx[6 * gi] = 1;
        ry[6 * gi + 1] = 1;
        rz[6 * gi + 2] = 1;
        rth[6 * gi] = -dy;
        rth[6 * gi + 1] = dx;
        if (!sys.fixed[6 * gi] && !sys.fixed[6 * gi + 1] && mi > 0) {
          totalITheta += mi * (dx * dx + dy * dy);
        }
      }
    }

    var nWant = Math.min(nm, Math.max(1, Number(maxModes) || 15));
    var nf = fac.nf;
    var dof2f = fac.dof2f;
    var masterFreeIdx = new Int32Array(nm);
    var mVals = new Float64Array(nm);
    for (var im = 0; im < nm; im++) {
      masterFreeIdx[im] = dof2f[master[im]];
      mVals[im] = massInfo.Mdiag[master[im]];
    }

    // M-内积正交化工具（仅在 nm 质量自由度上操作）
    function mOrthonormalize(vecs) {
      var out = [];
      for (var k = 0; k < vecs.length; k++) {
        var v = new Float64Array(vecs[k]);
        for (var pass = 0; pass < 2; pass++) {
          for (var j = 0; j < out.length; j++) {
            var u = out[j], dot = 0;
            for (var i = 0; i < nm; i++) { dot += mVals[i] * u[i] * v[i]; }
            for (var i2 = 0; i2 < nm; i2++) { v[i2] -= dot * u[i2]; }
          }
        }
        var nrm2 = 0;
        for (var i3 = 0; i3 < nm; i3++) { nrm2 += mVals[i3] * v[i3] * v[i3]; }
        if (nrm2 > 1e-24) {
          var invN = 1 / Math.sqrt(nrm2);
          for (var i4 = 0; i4 < nm; i4++) { v[i4] *= invN; }
          out.push(v);
        }
      }
      return out;
    }

    // 确定性伪随机数（确保多对称模态不漏检且结果完全可复现）
    var rngState = 1357924681;
    function nextRand() {
      rngState = (rngState * 1664525 + 1013904223) >>> 0;
      return (rngState / 4294967296) * 2 - 1;
    }

    var exactSmall = (nm <= 48);
    var qTarget = exactSmall ? nm : Math.min(nm, Math.max(nWant + 8, Math.min(nWant * 2, nWant + 16)));
    var Vm = []; // 长度为 q，每个元素为 Float64Array(nm)
    var finalLams = [];
    var finalPhis = []; // 每个元素为完整 ndof Array / TypedArray
    var freeMap = fac.free;
    var usedRitz = false;

    // 路径 A：WASM FE Rust 原生 Block Ritz（最快、最低内存，仅 2 块 nf×p 缓冲 + 3 列回代）
    if (effMethod === "ritz" && is3D && !includeVertical && fac._fe && typeof fac._fe.solveModesRitz === "function") {
      if (onProgress) { onProgress(25, "Rust WASM Block Ritz (LDR) 求解前 " + nWant + " 阶振型..."); }
      var mNodalW = new Float64Array(all3.length);
      for (var giW = 0; giW < all3.length; giW++) {
        mNodalW[giW] = (massInfo.nodeW[giW] || 0) / G_ACC;
      }
      var ritzW = fac._fe.solveModesRitz(mNodalW, nWant);
      if (ritzW && ritzW.count > 0) {
        usedRitz = true;
        var twoPiW = 2 * Math.PI;
        for (var kW = 0; kW < ritzW.count; kW++) {
          var omW = twoPiW / Math.max(1e-12, ritzW.periods[kW]);
          finalLams.push(omW * omW);
          // 独立 Float32Array 拷贝（允许后续统一符号翻转，且内存仅 Float64Array 一半）
          finalPhis.push(new Float32Array(ritzW.modesF32.subarray(kW * ndof, (kW + 1) * ndof)));
        }
        if (onProgress) { onProgress(48, "Block Ritz 振型求解完成（" + finalLams.length + " 阶）"); }
      }
    }

    // 路径 B：纯 JS Block Load-Dependent Ritz（支持 JS Skyline / 2D / 含竖向地震）
    if (!usedRitz && effMethod === "ritz" && !exactSmall) {
      usedRitz = true;
      var rSeeds = is3D ? (includeVertical ? [rx, ry, rth, rz] : [rx, ry, rth]) : [rx, rz];
      var bLen0 = rSeeds.length;
      var pMaxR = Math.min(nm, nWant);
      var QfreeR = []; // 每列为 Float64Array(nf)（M-正交 Ritz 基）
      var QmR = [];    // 对应质量自由度视图 Float64Array(nm)
      var KQmR = [];   // 对应 f_cand = K * q 的质量自由度视图（精确线性维护，零 K 乘！）
      var prevStartR = 0, prevEndR = 0, stepR = 0;
      var rhsR = new Float64Array(nf);

      while (QfreeR.length < pMaxR) {
        stepR++;
        var fBlockM = [];
        if (stepR === 1) {
          for (var s0 = 0; s0 < bLen0; s0++) {
            var fm0 = new Float64Array(nm);
            var hasNz0 = false;
            for (var i0r = 0; i0r < nm; i0r++) {
              var fv0 = mVals[i0r] * rSeeds[s0][master[i0r]];
              fm0[i0r] = fv0;
              if (Math.abs(fv0) > 1e-18) { hasNz0 = true; }
            }
            if (hasNz0) { fBlockM.push(fm0); }
          }
        } else {
          for (var cPrev = prevStartR; cPrev < prevEndR; cPrev++) {
            var fmN = new Float64Array(nm);
            var qPrev = QmR[cPrev];
            for (var iNr = 0; iNr < nm; iNr++) { fmN[iNr] = mVals[iNr] * qPrev[iNr]; }
            fBlockM.push(fmN);
          }
        }
        if (!fBlockM.length) { break; }

        var stStartR = QfreeR.length;
        for (var bc = 0; bc < fBlockM.length && QfreeR.length < pMaxR; bc++) {
          var fCandM = fBlockM[bc];
          rhsR.fill(0);
          for (var ir = 0; ir < nm; ir++) { rhsR[masterFreeIdx[ir]] = fCandM[ir]; }
          var xCandF = fac.solveFree(rhsR);
          var xCandM = new Float64Array(nm);
          var rawN2 = 0;
          for (var imR = 0; imR < nm; imR++) {
            var xvR = xCandF[masterFreeIdx[imR]];
            xCandM[imR] = xvR;
            rawN2 += xvR * fCandM[imR];
          }
          if (!isFinite(rawN2) || rawN2 <= 1e-30) { continue; }
          var fWorkM = new Float64Array(fCandM);

          // 双遍 Modified M-Gram-Schmidt 正交化（同步线性更新 fWorkM = K * xCand）
          for (var passR = 0; passR < 2; passR++) {
            for (var jq = 0; jq < QfreeR.length; jq++) {
              var qjm = QmR[jq], qjf = QfreeR[jq], kqjm = KQmR[jq];
              var dotR = 0;
              for (var idR = 0; idR < nm; idR++) { dotR += mVals[idR] * qjm[idR] * xCandM[idR]; }
              if (Math.abs(dotR) > 0) {
                for (var idF = 0; idF < nf; idF++) { xCandF[idF] -= dotR * qjf[idF]; }
                for (var idM = 0; idM < nm; idM++) {
                  xCandM[idM] -= dotR * qjm[idM];
                  fWorkM[idM] -= dotR * kqjm[idM];
                }
              }
            }
          }
          var nrm2R = 0;
          for (var inR = 0; inR < nm; inR++) { nrm2R += mVals[inR] * xCandM[inR] * xCandM[inR]; }
          if (!isFinite(nrm2R) || nrm2R <= rawN2 * 1e-18) { continue; }
          var invR = 1 / Math.sqrt(nrm2R);
          for (var sF = 0; sF < nf; sF++) { xCandF[sF] *= invR; }
          for (var sM = 0; sM < nm; sM++) { xCandM[sM] *= invR; fWorkM[sM] *= invR; }
          QfreeR.push(xCandF);
          QmR.push(xCandM);
          KQmR.push(fWorkM);
        }
        if (QfreeR.length === stStartR) { break; }
        prevStartR = stStartR;
        prevEndR = QfreeR.length;
        if (onProgress) {
          onProgress(15 + Math.min(35, Math.round((QfreeR.length / Math.max(1, pMaxR)) * 35)),
            "Block Ritz 生成振型基（" + QfreeR.length + "/" + pMaxR + "）");
        }
      }

      var qCntR = QfreeR.length;
      if (qCntR > 0) {
        var KsubR = zeros(qCntR, qCntR);
        for (var aR = 0; aR < qCntR; aR++) {
          var qaM = QmR[aR], kqaM = KQmR[aR];
          for (var bR = aR; bR < qCntR; bR++) {
            var qbM = QmR[bR], kqbM = KQmR[bR];
            var skR = 0;
            for (var iKR = 0; iKR < nm; iKR++) { skR += qaM[iKR] * kqbM[iKR] + qbM[iKR] * kqaM[iKR]; }
            skR *= 0.5;
            KsubR[aR][bR] = skR; KsubR[bR][aR] = skR;
          }
        }
        var eigR = jacobiEigenSymmetric(KsubR); // 升序 λ
        for (var mR = 0; mR < qCntR && finalLams.length < nWant; mR++) {
          var lamR = eigR.values[mR];
          if (!isFinite(lamR) || lamR <= 1e-10) { continue; }
          var phiR = new Array(ndof).fill(0);
          for (var kR = 0; kR < qCntR; kR++) {
            var zk = eigR.vectors[kR][mR];
            if (Math.abs(zk) < 1e-30) { continue; }
            var qkF = QfreeR[kR];
            for (var fiR = 0; fiR < nf; fiR++) { phiR[freeMap[fiR]] += zk * qkF[fiR]; }
          }
          var gmR = 0;
          for (var iMR = 0; iMR < nm; iMR++) { var pMR = phiR[master[iMR]]; gmR += mVals[iMR] * pMR * pMR; }
          if (gmR <= 1e-18) { continue; }
          var invGmR = 1 / Math.sqrt(gmR);
          for (var dR = 0; dR < ndof; dR++) { phiR[dR] *= invGmR; }
          finalLams.push(lamR);
          finalPhis.push(phiR);
        }
      }
      if (onProgress) { onProgress(48, "Block Ritz 振型求解完成（" + finalLams.length + " 阶）"); }
    }

    if (usedRitz) {
      // 直接跳至统一模态后处理（periodFactor / 有效质量 / 扭转系数）
      exactSmall = true;
    } else if (exactSmall) {
      // 小规模精确快径：直接构造柔度对称阵 D = M^{1/2} K^{-1} M^{1/2}（特征值 μ = 1/ω²，不平方条件数，竖向高频振型亦达机器精度）
      var rhsBuf0 = new Float64Array(nf);
      var Xcols = new Array(nm);
      var Dmat = zeros(nm, nm);
      var sqrtM = new Float64Array(nm);
      for (var i0 = 0; i0 < nm; i0++) { sqrtM[i0] = Math.sqrt(mVals[i0]); }
      for (var k0 = 0; k0 < nm; k0++) {
        rhsBuf0.fill(0);
        rhsBuf0[masterFreeIdx[k0]] = sqrtM[k0];
        Xcols[k0] = fac.solveFree(rhsBuf0);
      }
      for (var a0 = 0; a0 < nm; a0++) {
        var xa0 = Xcols[a0];
        for (var b0 = a0; b0 < nm; b0++) {
          var vab = 0.5 * (sqrtM[a0] * Xcols[b0][masterFreeIdx[a0]] + sqrtM[b0] * xa0[masterFreeIdx[b0]]);
          Dmat[a0][b0] = vab; Dmat[b0][a0] = vab;
        }
      }
      var eigD = jacobiEigenSymmetric(Dmat); // 升序 μ，故最大 μ（最小 ω²）在末尾
      for (var idxD = nm - 1; idxD >= 0 && finalLams.length < nWant; idxD--) {
        var mu = eigD.values[idxD];
        if (!isFinite(mu) || mu <= 1e-18) { continue; }
        var lam0 = 1 / mu;
        // 完整自由度振型：φ = ω² K^{-1} M^{1/2} u = (1/μ) * Σ_k u_k Xcols[k]（精确回代全部从属与内部细分自由度）
        var phiFull0 = new Array(ndof).fill(0);
        for (var k1 = 0; k1 < nm; k1++) {
          var uk = eigD.vectors[k1][idxD];
          if (Math.abs(uk) < 1e-30) { continue; }
          var xk1 = Xcols[k1];
          var coeff = lam0 * uk;
          for (var fi0 = 0; fi0 < nf; fi0++) {
            phiFull0[freeMap[fi0]] += coeff * xk1[fi0];
          }
        }
        var gm0 = 0;
        for (var im0 = 0; im0 < nm; im0++) {
          var pv0 = phiFull0[master[im0]];
          gm0 += mVals[im0] * pv0 * pv0;
        }
        if (gm0 <= 1e-18) { continue; }
        var inv0 = 1 / Math.sqrt(gm0);
        for (var d0 = 0; d0 < ndof; d0++) { phiFull0[d0] *= inv0; }
        finalLams.push(lam0);
        finalPhis.push(phiFull0);
      }
      if (onProgress) { onProgress(48, "模态特征值求解完成（精确柔度分解）"); }
    } else {
      var rawInit = [];
      // 1) 优先注入刚体平动/扭转影响向量（主抗震振型 3~6 步极速收敛）
      var seedVecs = is3D ? [rx, ry, rth, rz] : [rx, rz];
      seedVecs.forEach(function (sv) {
        var vm = new Float64Array(nm), hasNz = false;
        for (var i = 0; i < nm; i++) {
          var val = sv[master[i]];
          vm[i] = val;
          if (Math.abs(val) > 1e-12) { hasNz = true; }
        }
        if (hasNz) { rawInit.push(vm); }
      });
      // 2) Bathe 准则：按 M_ii / K_ii 降序挑选柔度最大的局部质量自由度
      var diagRatios = [];
      var kDiag = sys.Ksp ? sys.Ksp.diag : null;
      for (var iR = 0; iR < nm; iR++) {
        var kd = kDiag ? Math.abs(kDiag[master[iR]]) : 1.0;
        diagRatios.push({ idx: iR, ratio: mVals[iR] / Math.max(kd, 1e-12) });
      }
      diagRatios.sort(function (a, b) { return b.ratio - a.ratio; });
      for (var rIdx = 0; rIdx < diagRatios.length && rawInit.length < qTarget - 2; rIdx++) {
        var vr = new Float64Array(nm);
        vr[diagRatios[rIdx].idx] = 1.0;
        rawInit.push(vr);
      }
      // 3) 补齐确定性随机扰动基
      while (rawInit.length < qTarget + 4) {
        var vRnd = new Float64Array(nm);
        for (var iN = 0; iN < nm; iN++) { vRnd[iN] = nextRand(); }
        rawInit.push(vRnd);
      }
      Vm = mOrthonormalize(rawInit).slice(0, qTarget);
    }

    var q = Vm.length;
    var maxIter = exactSmall ? 0 : 28;
    var prevLams = null;

    var rhsBuf = new Float64Array(nf);
    for (var iter = 0; iter < maxIter; iter++) {
      q = Vm.length;
      if (q === 0) { break; }
      var XbarFree = new Array(q); // 每列为 Float64Array(nf)
      var Ym = new Array(q);       // 每列为 M_m * Vm[k] (Float64Array(nm))

      // 1) 反迭代求解：K * Xbar = M * V（复用稀疏 Skyline LDL^T，每列做 M-单位化避免 Mbar 条件数平方劣化）
      for (var k = 0; k < q; k++) {
        rhsBuf.fill(0);
        var vk = Vm[k];
        var yk = new Float64Array(nm);
        for (var i = 0; i < nm; i++) {
          var mv = mVals[i] * vk[i];
          yk[i] = mv;
          rhsBuf[masterFreeIdx[i]] = mv;
        }
        var xkSol = fac.solveFree(rhsBuf);
        var xNrm2 = 0;
        for (var in1 = 0; in1 < nm; in1++) {
          var xv = xkSol[masterFreeIdx[in1]];
          xNrm2 += mVals[in1] * xv * xv;
        }
        if (xNrm2 > 1e-30) {
          var invXN = 1 / Math.sqrt(xNrm2);
          for (var fi1 = 0; fi1 < nf; fi1++) { xkSol[fi1] *= invXN; }
          for (var im1 = 0; im1 < nm; im1++) { yk[im1] *= invXN; }
        }
        Ym[k] = yk;
        XbarFree[k] = xkSol;
      }

      // 2) Rayleigh-Ritz 投影至 q×q 极小广义特征值问题：Kbar * Q = Mbar * Q * Lambda
      //    因 K * Xbar = Y，故 Kbar = Xbar^T * K * Xbar = Xbar_m^T * Ym（零 K 乘法！）
      var Kbar = zeros(q, q);
      var Mbar = zeros(q, q);
      for (var a = 0; a < q; a++) {
        var xa = XbarFree[a], ya = Ym[a];
        for (var b = a; b < q; b++) {
          var xb = XbarFree[b], yb = Ym[b];
          var sk = 0, sm = 0;
          for (var i = 0; i < nm; i++) {
            var fi = masterFreeIdx[i];
            var xai = xa[fi], xbi = xb[fi];
            sk += xai * yb[i] + xbi * ya[i];
            sm += mVals[i] * xai * xbi;
          }
          sk *= 0.5;
          Kbar[a][b] = sk; Kbar[b][a] = sk;
          Mbar[a][b] = sm; Mbar[b][a] = sm;
        }
      }

      // 3) 稳健广义对称特征值求解（先对 Mbar 做特征分解并滤除刚性楼板/线性相关零空间）
      var eigM = jacobiEigenSymmetric(Mbar);
      var maxDm = 0;
      for (var km = 0; km < q; km++) { if (eigM.values[km] > maxDm) { maxDm = eigM.values[km]; } }
      var keepIdx = [];
      for (var km2 = 0; km2 < q; km2++) {
        if (eigM.values[km2] > maxDm * 1e-12) { keepIdx.push(km2); }
      }
      var rDim = keepIdx.length;
      if (rDim === 0) { break; }

      // S = W_keep * diag(dM^-1/2) (q × rDim)
      var S = zeros(q, rDim);
      for (var cS = 0; cS < rDim; cS++) {
        var srcM = keepIdx[cS];
        var invS = 1 / Math.sqrt(eigM.values[srcM]);
        for (var rS = 0; rS < q; rS++) { S[rS][cS] = eigM.vectors[rS][srcM] * invS; }
      }
      // B = S^T * Kbar * S (rDim × rDim 对称)
      var KS = zeros(q, rDim);
      for (var r1 = 0; r1 < q; r1++) {
        for (var c1 = 0; c1 < rDim; c1++) {
          var s1 = 0;
          for (var t1 = 0; t1 < q; t1++) { s1 += Kbar[r1][t1] * S[t1][c1]; }
          KS[r1][c1] = s1;
        }
      }
      var Bmat = zeros(rDim, rDim);
      for (var r2 = 0; r2 < rDim; r2++) {
        for (var c2 = r2; c2 < rDim; c2++) {
          var s2 = 0;
          for (var t2 = 0; t2 < q; t2++) { s2 += S[t2][r2] * KS[t2][c2]; }
          Bmat[r2][c2] = s2; Bmat[c2][r2] = s2;
        }
      }
      var eigB = jacobiEigenSymmetric(Bmat); // 升序排列

      // Q = S * U (q × rDim)
      var Q = zeros(q, rDim);
      for (var rq = 0; rq < q; rq++) {
        for (var cq = 0; cq < rDim; cq++) {
          var sq = 0;
          for (var tq = 0; tq < rDim; tq++) { sq += S[rq][tq] * eigB.vectors[tq][cq]; }
          Q[rq][cq] = sq;
        }
      }

      // 更新质量自由度子空间 VmNew = Xbar_m * Q
      var VmNew = new Array(rDim);
      for (var cNew = 0; cNew < rDim; cNew++) {
        var vn = new Float64Array(nm);
        for (var k2 = 0; k2 < q; k2++) {
          var qk = Q[k2][cNew];
          if (Math.abs(qk) < 1e-30) { continue; }
          var xk = XbarFree[k2];
          for (var i = 0; i < nm; i++) { vn[i] += qk * xk[masterFreeIdx[i]]; }
        }
        VmNew[cNew] = vn;
      }

      // 检查前 nWant 个正特征值收敛性
      var curPos = [];
      for (var ci = 0; ci < rDim && curPos.length < nWant; ci++) {
        if (isFinite(eigB.values[ci]) && eigB.values[ci] > 1e-10) { curPos.push(eigB.values[ci]); }
      }
      var converged = exactSmall;
      if (!converged && iter >= 2 && prevLams && curPos.length > 0 && prevLams.length === curPos.length) {
        var maxRel = 0;
        for (var cj = 0; cj < curPos.length; cj++) {
          var rel = Math.abs(curPos[cj] - prevLams[cj]) / Math.max(Math.abs(curPos[cj]), 1e-12);
          if (rel > maxRel) { maxRel = rel; }
        }
        if (maxRel < 1e-7) { converged = true; }
      }
      prevLams = curPos;

      if (onProgress && !exactSmall) {
        onProgress(15 + Math.min(35, Math.round(((iter + 1) / maxIter) * 35)),
          "子空间迭代求解模态（第 " + (iter + 1) + " 步）");
      }

      if (converged || iter === maxIter - 1) {
        // 直接由最后一步完整的 XbarFree * Q 恢复全 ndof 质量归一化振型（含全部转动与内部细分自由度！）
        finalLams = [];
        finalPhis = [];
        var freeMap = fac.free;
        for (var mCol = 0; mCol < rDim && finalLams.length < nWant; mCol++) {
          var lamC = eigB.values[mCol];
          if (!isFinite(lamC) || lamC <= 1e-10) { continue; }
          var phiFull = new Array(ndof).fill(0);
          for (var k3 = 0; k3 < q; k3++) {
            var qk3 = Q[k3][mCol];
            if (Math.abs(qk3) < 1e-30) { continue; }
            var xk3 = XbarFree[k3];
            for (var fi2 = 0; fi2 < nf; fi2++) {
              phiFull[freeMap[fi2]] += qk3 * xk3[fi2];
            }
          }
          // 精确保证质量归一化 phi^T * M * phi = 1
          var gmChk = 0;
          for (var iM = 0; iM < nm; iM++) {
            var pv = phiFull[master[iM]];
            gmChk += mVals[iM] * pv * pv;
          }
          if (gmChk <= 1e-18) { continue; }
          var invGm = 1 / Math.sqrt(gmChk);
          for (var dFull = 0; dFull < ndof; dFull++) { phiFull[dFull] *= invGm; }
          finalLams.push(lamC);
          finalPhis.push(phiFull);
        }
        break;
      }

      // 若因刚性楼板使有效维数 rDim < qTarget，补充随机基保持子空间饱满
      if (rDim < qTarget) {
        while (VmNew.length < qTarget) {
          var vPad = new Float64Array(nm);
          for (var ip = 0; ip < nm; ip++) { vPad[ip] = nextRand(); }
          VmNew.push(vPad);
        }
        Vm = mOrthonormalize(VmNew).slice(0, qTarget);
      } else {
        Vm = VmNew;
      }
    }

    var modes = [];
    for (var mIdx = 0; mIdx < finalLams.length; mIdx++) {
      var lam = finalLams[mIdx];
      var phi = finalPhis[mIdx];
      var omegaRaw = Math.sqrt(lam);
      var Traw = 2 * Math.PI / omegaRaw;
      var Tred = Traw * (sp.periodFactor || 1.0);
      var freq = 1 / Math.max(1e-9, Tred);

      // 统一振型主分量符号（便于观感一致）
      var maxAbsPhi = 0, signRef = 1;
      for (var d2 = 0; d2 < nm; d2++) {
        var pv = phi[master[d2]];
        if (Math.abs(pv) > maxAbsPhi) { maxAbsPhi = Math.abs(pv); signRef = pv >= 0 ? 1 : -1; }
      }
      if (signRef < 0) { for (var d3 = 0; d3 < ndof; d3++) { phi[d3] = -phi[d3]; } }

      // 振型广义质量、参与系数、有效质量参与系数
      var gm = 0, Lx = 0, Ly = 0, Lz = 0, Lth = 0;
      for (var md = 0; md < nm; md++) {
        var dof = master[md], mval = massInfo.Mdiag[dof], pval = phi[dof];
        gm += mval * pval * pval;
        Lx += mval * pval * rx[dof];
        Ly += mval * pval * ry[dof];
        Lz += mval * pval * rz[dof];
        Lth += mval * pval * rth[dof];
      }
      if (gm <= 1e-18) { continue; }
      var gamX = Lx / gm, gamY = Ly / gm, gamZ = Lz / gm, gamTh = Lth / gm;
      var mPartX = massInfo.totalActiveMassX > 1e-12 ? ((Lx * Lx / gm) / massInfo.totalActiveMassX * 100) : 0;
      var mPartY = (is3D && massInfo.totalActiveMassY > 1e-12) ? ((Ly * Ly / gm) / massInfo.totalActiveMassY * 100) : 0;
      var mPartZ = massInfo.totalActiveMassZ > 1e-12 ? ((Lz * Lz / gm) / massInfo.totalActiveMassZ * 100) : 0;
      var mPartRz = (is3D && totalITheta > 1e-12) ? ((Lth * Lth / gm) / totalITheta * 100) : 0;

      // 振型平动/扭转方向因子分解（YJK 核心指标：Ux + Uy + Rz = 1）
      var ex = 0, ey = 0, ez = 0, erot = 0;
      if (!is3D) {
        for (var g2 = 0; g2 < all3.length; g2++) {
          var m2 = (massInfo.nodeW[g2] || 0) / G_ACC;
          if (m2 <= 0) { continue; }
          ex += m2 * phi[3 * g2] * phi[3 * g2];
          ez += m2 * phi[3 * g2 + 1] * phi[3 * g2 + 1];
        }
      } else {
        // 按楼层分解平动动能与扭转动能（刚体平动分量 vs 相对质心转动分量）
        var lvCount = Math.max(1, storyInfo.levels.length);
        var sumMx = new Array(lvCount).fill(0), sumMy = new Array(lvCount).fill(0), sumM = new Array(lvCount).fill(0);
        for (var g3 = 0; g3 < all3.length; g3++) {
          var m3 = (massInfo.nodeW[g3] || 0) / G_ACC;
          if (m3 <= 0) { continue; }
          var l3 = storyInfo.levels.length ? storyInfo.nearestLevel(all3[g3][2]) : 0;
          sumM[l3] += m3;
          sumMx[l3] += m3 * phi[6 * g3];
          sumMy[l3] += m3 * phi[6 * g3 + 1];
        }
        for (var g4 = 0; g4 < all3.length; g4++) {
          var m4 = (massInfo.nodeW[g4] || 0) / G_ACC;
          if (m4 <= 0) { continue; }
          var l4 = storyInfo.levels.length ? storyInfo.nearestLevel(all3[g4][2]) : 0;
          var avgUx = sumM[l4] > 1e-12 ? (sumMx[l4] / sumM[l4]) : 0;
          var avgUy = sumM[l4] > 1e-12 ? (sumMy[l4] / sumM[l4]) : 0;
          var duX = phi[6 * g4] - avgUx, duY = phi[6 * g4 + 1] - avgUy;
          ex += m4 * avgUx * avgUx;
          ey += m4 * avgUy * avgUy;
          erot += m4 * (duX * duX + duY * duY);
          ez += m4 * phi[6 * g4 + 2] * phi[6 * g4 + 2];
        }
      }
      var eHoriz = ex + ey + erot;
      var uxF = 0, uyF = 0, rzF = 0;
      if (eHoriz > 1e-14) {
        uxF = ex / eHoriz; uyF = ey / eHoriz; rzF = erot / eHoriz;
      } else if (ez > 1e-14) {
        uxF = 0; uyF = 0; rzF = 0;
      }
      var angleDeg = (ex + ey > 1e-14) ? (Math.atan2(Math.sqrt(ey), Math.sqrt(ex)) * 180 / Math.PI) : 0;
      if (is3D && (Math.abs(Lx) + Math.abs(Ly) > 1e-9)) {
        var rawDeg = Math.atan2(Ly, Lx) * 180 / Math.PI;
        angleDeg = ((rawDeg % 180) + 180) % 180;
      }
      var alpha = spectrumAlpha(Tred, sp);
      var baseShearX = Math.abs(gamX * alpha * G_ACC * Lx); // kN
      var baseShearY = Math.abs(gamY * alpha * G_ACC * Ly); // kN
      var isVertOnly = (ez > 4 * eHoriz && mPartX < 1 && mPartY < 1);
      var isLocal = (!isVertOnly && (mPartX + mPartY + mPartRz) < 1.0 && mPartZ < 1.0);

      modes.push({
        mode: modes.length + 1,
        Traw: Traw, T: Tred, omegaRaw: omegaRaw, freq: freq,
        angleDeg: angleDeg,
        uxFactor: uxF, uyFactor: uyF, rzFactor: rzF,
        massPartX: mPartX, massPartY: mPartY, massPartRz: mPartRz, massPartZ: mPartZ,
        gammaX: gamX, gammaY: gamY, gammaZ: gamZ, gammaTh: gamTh,
        alpha: alpha, baseShearX: baseShearX, baseShearY: baseShearY,
        isTorsion: rzF >= 0.50, isVertOnly: isVertOnly, isLocal: isLocal,
        phi: phi
      });
    }

    return { ok: modes.length > 0, modes: modes, masterCount: nm, slaveCount: ns, fac: fac };
  }

  /* ==================== 5. 单方向反应谱响应计算（同时支持 CQC 与 SRSS，复用单位振型内力零重复 recover） ==================== */

  function scaleRecoveredAna(baseAna, factor) {
    if (!baseAna) { return null; }
    var is3D = !!baseAna.is3D;
    var u = baseAna.u.map(function (v) { return v * factor; });
    var absF = Math.abs(factor);
    var byMember = {};
    var elems = (baseAna.elems || []).map(function (el) {
      var forces = (el.forces || []).map(function (f) {
        var nf = { t: f.t, S: (f.S || 0) * factor, M: (f.M || 0) * factor };
        if (is3D) {
          nf.Vy = (f.Vy || 0) * factor; nf.Vz = (f.Vz || 0) * factor;
          nf.My = (f.My || 0) * factor; nf.Mz = (f.Mz || 0) * factor;
          nf.T = (f.T || 0) * factor;
          nf.V2 = nf.Vy; nf.V3 = nf.Vz; nf.M2 = nf.My; nf.M3 = nf.Mz;
        }
        return nf;
      });
      var outEl = Object.assign({}, el, {
        axial: (el.axial || 0) * factor,
        torsion: is3D ? ((el.torsion || 0) * factor) : undefined,
        forces: forces
      });
      if (!byMember[outEl.key]) { byMember[outEl.key] = []; }
      byMember[outEl.key].push(outEl);
      return outEl;
    });
    var areaElems = (baseAna.areaElems || []).map(function (ae) {
      var s0 = ae.s;
      if (!s0) { return Object.assign({}, ae); }
      var s = {
        sx: s0.sx * factor, sy: s0.sy * factor, sz: s0.sz * factor,
        txy: s0.txy * factor, txz: s0.txz * factor,
        s1: s0.s1 * factor, s2: s0.s2 * factor, vm: s0.vm * absF,
        nx: s0.nx * factor, ny: s0.ny * factor, nz: s0.nz * factor,
        nxy: s0.nxy * factor, nxz: s0.nxz * factor,
        mx: (s0.mx || 0) * factor, my: (s0.my || 0) * factor, mxy: (s0.mxy || 0) * factor,
        vx: (s0.vx || 0) * factor, vy: (s0.vy || 0) * factor
      };
      return Object.assign({}, ae, { s: s });
    });
    var areaNodal = (baseAna.areaNodal || []).map(function (an) {
      if (!an) { return an; }
      return {
        sx: an.sx * factor, sy: an.sy * factor, sz: an.sz * factor,
        txy: an.txy * factor, txz: an.txz * factor, vm: an.vm * absF, s1: an.s1 * factor,
        nx: an.nx * factor, ny: an.ny * factor, nz: an.nz * factor,
        nxy: an.nxy * factor, nxz: an.nxz * factor, n: an.n
      };
    });
    var r0 = baseAna.res || {};
    return Object.assign({}, baseAna, {
      u: u, elems: elems, byMember: byMember, areaElems: areaElems, areaNodal: areaNodal,
      res: Object.assign({}, r0, {
        roof: (r0.roof || 0) * factor, maxDisp: (r0.maxDisp || 0) * absF,
        maxM: (r0.maxM || 0) * absF, maxV: (r0.maxV || 0) * absF,
        maxN: (r0.maxN || 0) * absF, maxT: (r0.maxT || 0) * absF,
        maxVM: (r0.maxVM || 0) * absF, maxSX: (r0.maxSX || 0) * absF
      })
    });
  }

  function buildModeAnaFromFast(baseAna, md, fastData) {
    if (!baseAna || !md) { return null; }
    var is3D = !!baseAna.is3D;
    var phi = md.phi || [];
    var maxAbs = 0;
    for (var d = 0; d < phi.length; d++) { if (Math.abs(phi[d]) > maxAbs) { maxAbs = Math.abs(phi[d]); } }
    var factor = maxAbs > 1e-12 ? (0.05 / maxAbs) : 1.0; // 归一化最大振型位移为 50mm
    var u = new Array(phi.length);
    for (var d2 = 0; d2 < phi.length; d2++) { u[d2] = phi[d2] * factor; }

    var memF = fastData && fastData.memF;
    var areaS = fastData && fastData.areaS;
    var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
    var elems = (baseAna.elems || []).map(function (el, ei) {
      var off = ei * 8;
      var ax = memF ? memF[off] * factor : 0;
      var tor = memF ? memF[off + 1] * factor : 0;
      var vy = memF ? memF[off + 2] * factor : 0;
      var vz = memF ? memF[off + 3] * factor : 0;
      var my0 = memF ? memF[off + 4] * factor : 0, my1 = memF ? memF[off + 5] * factor : 0;
      var mz0 = memF ? memF[off + 6] * factor : 0, mz1 = memF ? memF[off + 7] * factor : 0;
      maxN = Math.max(maxN, Math.abs(ax));
      if (is3D) { maxT = Math.max(maxT, Math.abs(tor)); }
      maxV = Math.max(maxV, Math.abs(vy), is3D ? Math.abs(vz) : 0);
      var N = 12, forces = new Array(N + 1);
      for (var k = 0; k <= N; k++) {
        var xi = k / N, t = el.Lsub * xi;
        var mz = mz0 + (mz1 - mz0) * xi;
        if (is3D) {
          var my = my0 + (my1 - my0) * xi;
          maxM = Math.max(maxM, Math.abs(mz), Math.abs(my));
          forces[k] = { t: t, S: vy, M: mz, Vy: vy, Vz: vz, My: my, Mz: mz, T: tor, V2: vy, V3: vz, M2: my, M3: mz };
        } else {
          maxM = Math.max(maxM, Math.abs(mz));
          forces[k] = { t: t, S: vy, M: mz };
        }
      }
      var outEl = Object.assign({}, el, { axial: ax, torsion: is3D ? tor : undefined, forces: forces });
      if (!byMember[outEl.key]) { byMember[outEl.key] = []; }
      byMember[outEl.key].push(outEl);
      return outEl;
    });

    var maxVM = 0, maxSX = 0, areaNodal = [];
    function nodalAccM(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sy: 0, sz: 0, txy: 0, txz: 0, vm: 0, s1: 0, nx: 0, ny: 0, nz: 0, nxy: 0, nxz: 0, n: 0 }; }
      return areaNodal[i];
    }
    var areaElems = (baseAna.areaElems || []).map(function (ae, ai) {
      var aoff = ai * 8;
      var sx = areaS ? areaS[aoff] * factor : 0;
      var sz = areaS ? areaS[aoff + 1] * factor : 0;
      var txz = areaS ? areaS[aoff + 2] * factor : 0;
      var mx = areaS ? areaS[aoff + 3] * factor : 0;
      var my = areaS ? areaS[aoff + 4] * factor : 0;
      var mxy = areaS ? areaS[aoff + 5] * factor : 0;
      var vx = areaS ? areaS[aoff + 6] * factor : 0;
      var vy = areaS ? areaS[aoff + 7] * factor : 0;
      var vm = Math.sqrt(Math.max(0, sx * sx - sx * sz + sz * sz + 3 * txz * txz));
      var avg = 0.5 * (sx + sz), rad2 = Math.hypot(0.5 * (sx - sz), txz);
      var sObj = {
        sx: sx, sy: sz, sz: sz, txy: txz, txz: txz, s1: avg + rad2, s2: avg - rad2, vm: vm,
        nx: sx * ae.t, ny: sz * ae.t, nz: sz * ae.t, nxy: txz * ae.t, nxz: txz * ae.t,
        mx: mx, my: my, mxy: mxy, vx: vx, vy: vy
      };
      maxVM = Math.max(maxVM, vm); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sz));
      for (var k = 0; k < ae.g.length; k++) {
        var acc = nodalAccM(ae.g[k]);
        acc.sx += sx; acc.sy += sz; acc.sz += sz; acc.txy += txz; acc.txz += txz;
        acc.vm += vm; acc.s1 += sObj.s1; acc.nx += sObj.nx; acc.ny += sObj.ny; acc.nz += sObj.nz; acc.nxy += sObj.nxy; acc.nxz += sObj.nxz; acc.n++;
      }
      return Object.assign({}, ae, { s: sObj });
    });

    var maxDisp = 0, st = baseAna.dof || (is3D ? 6 : 3);
    var nPts = (is3D && baseAna.all3) ? baseAna.all3.length : (baseAna.all ? baseAna.all.length : 0);
    for (var i2 = 0; i2 < nPts; i2++) {
      maxDisp = Math.max(maxDisp, is3D ? Math.hypot(u[6 * i2] || 0, u[6 * i2 + 1] || 0, u[6 * i2 + 2] || 0) : Math.hypot(u[3 * i2] || 0, u[3 * i2 + 1] || 0));
    }
    var r0 = baseAna.res || {};
    return Object.assign({}, baseAna, {
      u: u, elems: elems, byMember: byMember, areaElems: areaElems, areaNodal: areaNodal,
      isModeShape: true, isSpectrum: false, modeIndex: md.mode, modePeriod: md.T,
      res: Object.assign({}, r0, {
        roof: maxDisp * 1000, maxDisp: maxDisp * 1000,
        maxM: maxM, maxV: maxV, maxN: maxN, maxT: maxT, maxVM: maxVM, maxSX: maxSX
      })
    });
  }

  // 按需懒加载第 modeIdx (0-based) 阶振型可视化 ana（零预拷贝，毫秒级构建并缓存）
  function getModeAna(rsRes, modeIdx) {
    if (!rsRes || !rsRes.ok || !Array.isArray(rsRes.modes)) { return null; }
    var idx = Math.floor(Number(modeIdx));
    if (idx < 0 || idx >= rsRes.modes.length) { return null; }
    if (!Array.isArray(rsRes.modeAnas)) { rsRes.modeAnas = new Array(rsRes.modes.length).fill(null); }
    if (rsRes.modeAnas[idx]) { return rsRes.modeAnas[idx]; }
    var dirs = rsRes.directions || {};
    var firstDirKey = dirs.Ex ? "Ex" : Object.keys(dirs)[0];
    var baseAna = firstDirKey && dirs[firstDirKey] ? dirs[firstDirKey].ana : null;
    if (!baseAna) { return null; }
    var fastData = (rsRes._unitModeFast && rsRes._unitModeFast[idx]) || null;
    var built = buildModeAnaFromFast(baseAna, rsRes.modes[idx], fastData);
    rsRes.modeAnas[idx] = built;
    return built;
  }

  /**
   * 规范规定水平力法（楼层剪力差静力法 · JGJ 3 §3.4.5 & 条文说明 / YJK / PKPM 默认）
   * 由振型组合后的各层弹性地震剪力反算各楼层规定水平力 Fi = Vi - Vi+1（顶层 Fn = Vn），
   * 按质量分布精确施加于各楼层质心，并叠加 ±5% 垂直边长偶然偏心扭矩 Te,i = ±0.05·L⊥,i·Fi，
   * 复用已分解稀疏刚度矩阵 K = LDL^T 静力回代求解位移比 δmax/δavg 与层间位移比 Δmax/Δavg。
   */
  function computePrescribedHorizontalDisp(sys, fac, massInfo, storyInfo, baseStories, dirDef) {
    if (!sys || !sys.is3D || !fac || typeof fac.solveFree !== "function" || !dirDef || dirDef.isVertical) { return null; }
    var nStories = storyInfo.nStories, levels = storyInfo.levels;
    if (nStories <= 0 || !levels || levels.length <= nStories || !baseStories || baseStories.length < nStories) { return null; }
    var ndof = sys.ndof, st = sys.stride, all3 = sys.all3;
    var rad = (dirDef.angleDeg || 0) * Math.PI / 180;
    var cosA = Math.cos(rad), sinA = Math.sin(rad);
    var eccSign = dirDef.eccSign || 0;
    var dof2f = fac.dof2f, freeMap = fac.free, nf = fac.nf;
    var rhsFree = new Float64Array(nf);

    // 1. 提取各楼层基底方向弹性剪力（不放大原值）并反算楼层剪力差 Fi = Vi - Vi+1
    var VbyS = new Array(nStories + 2).fill(0);
    for (var s0 = 1; s0 <= nStories; s0++) {
      var bs = baseStories[s0 - 1];
      VbyS[s0] = bs ? Math.abs(bs.shearRaw != null ? bs.shearRaw : (bs.shear || 0)) : 0;
    }
    var storyF = new Array(nStories + 1).fill(0);
    var storyTe = new Array(nStories + 1).fill(0);
    var globalLperp = Math.abs(cosA) * storyInfo.By + Math.abs(sinA) * storyInfo.Bx;

    for (var s = 1; s <= nStories; s++) {
      var Fs = VbyS[s] - VbyS[s + 1];
      storyF[s] = Fs;
      var ids = levels[s].nodeIds || [];
      if (!ids.length || Math.abs(Fs) < 1e-12) { continue; }

      // 本层垂直于地震方向的楼层边长 L⊥,s（JGJ 3 §4.3.3）
      var pMin = Infinity, pMax = -Infinity;
      var wSum = 0, xm = 0, ym = 0;
      var nodeList = [];
      for (var k = 0; k < ids.length; k++) {
        var gi = sys.idx[ids[k]];
        if (gi === undefined) { continue; }
        var x = all3[gi][0], y = all3[gi][1];
        var perp = -sinA * x + cosA * y;
        if (perp < pMin) { pMin = perp; }
        if (perp > pMax) { pMax = perp; }
        var wi = massInfo.nodeW[gi] || 0;
        wSum += wi;
        xm += wi * x; ym += wi * y;
        nodeList.push({ gi: gi, x: x, y: y, w: wi });
      }
      if (!nodeList.length) { continue; }
      if (wSum <= 1e-12) {
        wSum = nodeList.length; xm = 0; ym = 0;
        for (var k0 = 0; k0 < nodeList.length; k0++) {
          nodeList[k0].w = 1;
          xm += nodeList[k0].x; ym += nodeList[k0].y;
        }
      }
      xm /= wSum; ym /= wSum;

      var LperpS = (isFinite(pMin) && isFinite(pMax) && (pMax - pMin) > 1e-3) ? (pMax - pMin) : globalLperp;
      var Te = (eccSign !== 0 && LperpS > 1e-6) ? (eccSign * 0.05 * LperpS * Fs) : 0;
      storyTe[s] = Te;

      var Js = 0;
      for (var k1 = 0; k1 < nodeList.length; k1++) {
        var dx1 = nodeList[k1].x - xm, dy1 = nodeList[k1].y - ym;
        Js += nodeList[k1].w * (dx1 * dx1 + dy1 * dy1);
      }

      var Fx = Fs * cosA, Fy = Fs * sinA;
      for (var k2 = 0; k2 < nodeList.length; k2++) {
        var nd = nodeList[k2];
        var frac = nd.w / wSum;
        var fxNode = Fx * frac;
        var fyNode = Fy * frac;
        if (Math.abs(Te) > 1e-12 && Js > 1e-9) {
          fxNode += -Te * nd.w * (nd.y - ym) / Js;
          fyNode += Te * nd.w * (nd.x - xm) / Js;
        }
        var fIdxX = dof2f[st * nd.gi], fIdxY = dof2f[st * nd.gi + 1];
        if (fIdxX >= 0) { rhsFree[fIdxX] += fxNode; }
        if (fIdxY >= 0) { rhsFree[fIdxY] += fyNode; }
      }
    }

    // 2. 静力回代求解全楼节点位移 uFull
    var uFree = fac.solveFree(rhsFree);
    if (!uFree) { return null; }
    var uFull = new Float64Array(ndof);
    for (var fi = 0; fi < nf; fi++) { uFull[freeMap[fi]] = uFree[fi]; }

    // 3. 逐层统计规定水平力位移比 δmax/δavg 与层间位移比 Δmax/Δavg（JGJ 3 §3.4.5：平均位移取两端极值均值 (max+min)/2）
    var modelMembers = (sys.model && sys.model.members) || [];
    var nodesMap = {};
    (sys.nodes || []).forEach(function (n) { nodesMap[n.id] = n; });
    var outByStory = new Array(nStories + 1).fill(null);

    for (var si = 1; si <= nStories; si++) {
      var lvIds = levels[si].nodeIds || [];
      var dMaxAbs = 0, dSignedMax = -Infinity, dSignedMin = Infinity, dAbsSum = 0, dCnt = 0, dNid = null;
      for (var ni = 0; ni < lvIds.length; ni++) {
        var gid = sys.idx[lvIds[ni]];
        if (gid === undefined) { continue; }
        var uProj = cosA * (uFull[st * gid] || 0) + sinA * (uFull[st * gid + 1] || 0);
        var uAbs = Math.abs(uProj);
        if (uProj > dSignedMax) { dSignedMax = uProj; }
        if (uProj < dSignedMin) { dSignedMin = uProj; }
        dAbsSum += uAbs; dCnt++;
        if (uAbs > dMaxAbs) { dMaxAbs = uAbs; dNid = lvIds[ni]; }
      }
      var dMid = (dCnt >= 2 && isFinite(dSignedMax) && isFinite(dSignedMin)) ? Math.abs(0.5 * (dSignedMax + dSignedMin)) : 0;
      var dMean = dCnt > 0 ? (dAbsSum / dCnt) : 0;
      var dAvg = dMid > 1e-6 ? dMid : dMean;
      var dRatio = (dCnt >= 2 && dAvg > 1e-5) ? (dMaxAbs / dAvg) : 1.0;

      // 逐柱统计层间位移（优先竖向柱，避免斜撑跨平面节点干扰）
      var storyCols = [];
      var hasVertCol = false;
      for (var mi = 0; mi < modelMembers.length; mi++) {
        var mm = modelMembers[mi];
        var nA = nodesMap[mm.a], nB = nodesMap[mm.b];
        if (!nA || !nB) { continue; }
        var gA = sys.idx[mm.a], gB = sys.idx[mm.b];
        if (gA === undefined || gB === undefined) { continue; }
        var lA = storyInfo.nearestLevel(all3[gA][2]), lB = storyInfo.nearestLevel(all3[gB][2]);
        if (!((lA === si && lB === si - 1) || (lB === si && lA === si - 1))) { continue; }
        var gTop = (lA === si) ? gA : gB, gBot = (lA === si) ? gB : gA;
        var topNid = (lA === si) ? mm.a : mm.b;
        var dxy = Math.hypot(all3[gTop][0] - all3[gBot][0], all3[gTop][1] - all3[gBot][1]);
        var dz = Math.abs(all3[gTop][2] - all3[gBot][2]);
        var isBr = (mm.type === "brace") || (dz > 1e-6 && dxy > 0.25 * dz);
        if (!isBr) { hasVertCol = true; }
        storyCols.push({ gTop: gTop, gBot: gBot, topNid: topNid, isBr: isBr });
      }
      var drMaxAbs = 0, drSignedMax = -Infinity, drSignedMin = Infinity, drAbsSum = 0, drCnt = 0, drNid = dNid;
      for (var ci = 0; ci < storyCols.length; ci++) {
        var sc = storyCols[ci];
        if (hasVertCol && sc.isBr) { continue; }
        var uTop = cosA * (uFull[st * sc.gTop] || 0) + sinA * (uFull[st * sc.gTop + 1] || 0);
        var uBot = cosA * (uFull[st * sc.gBot] || 0) + sinA * (uFull[st * sc.gBot + 1] || 0);
        var du = uTop - uBot, duAbs = Math.abs(du);
        if (du > drSignedMax) { drSignedMax = du; }
        if (du < drSignedMin) { drSignedMin = du; }
        drAbsSum += duAbs; drCnt++;
        if (duAbs > drMaxAbs) { drMaxAbs = duAbs; drNid = sc.topNid; }
      }
      var drMid = (drCnt >= 2 && isFinite(drSignedMax) && isFinite(drSignedMin)) ? Math.abs(0.5 * (drSignedMax + drSignedMin)) : 0;
      var drMean = drCnt > 0 ? (drAbsSum / drCnt) : 0;
      var drAvg = drMid > 1e-6 ? drMid : drMean;
      var drRatio = (drCnt >= 2 && drAvg > 1e-5) ? (drMaxAbs / drAvg) : dRatio;

      outByStory[si] = {
        story: si,
        forceF: storyF[si],
        torqueTe: storyTe[si],
        maxDispMm: dMaxAbs * 1000,
        avgDispMm: dAvg * 1000,
        dispNodeId: dNid,
        dispRatio: dRatio,
        driftMm: drMaxAbs * 1000,
        avgDriftMm: drAvg * 1000,
        driftNodeId: drNid,
        driftRatio: drRatio
      };
    }
    return outByStory;
  }

  function computeDirectionResponse(sys, unitModePack, massInfo, storyInfo, modes, rhoMat, sp, dirDef, method, applyMinShearAdj, fac, baseStoriesForPrescribed, dispRatioMethod) {
    var ndof = sys.ndof, is3D = !!sys.is3D, st = sys.stride, all3 = sys.all3;
    var rad = (dirDef.angleDeg || 0) * Math.PI / 180;
    var cosA = Math.cos(rad), sinA = Math.sin(rad);
    var isVert = !!dirDef.isVertical;
    var eccSign = dirDef.eccSign || 0;
    var nModes = modes.length;
    var nStories = storyInfo.nStories;
    var levels = storyInfo.levels;

    // 偶然偏心距 ea = ±0.05 * L_perp（垂直于地震作用方向的建筑总宽）
    var Lperp = Math.abs(cosA) * storyInfo.By + Math.abs(sinA) * storyInfo.Bx;
    var ea = (is3D && eccSign !== 0 && Lperp > 1e-6) ? (eccSign * 0.05 * Lperp) : 0;

    // 预计算惯性半径 rGy2（若存在偶然偏心，仅算一次，不在模态循环内重复遍历节点）
    var rGy2 = 1.0;
    if (ea !== 0) {
      var I_r = 0, M_tot = Math.max(1e-9, massInfo.totalActiveMassX + massInfo.totalActiveMassY) * 0.5;
      for (var gi0 = 0; gi0 < all3.length; gi0++) {
        var m0 = (massInfo.nodeW[gi0] || 0) / G_ACC;
        if (m0 <= 0) { continue; }
        var lv0 = levels.length ? storyInfo.nearestLevel(all3[gi0][2]) : 0;
        var dx0 = all3[gi0][0] - (levels.length ? storyInfo.levelXm[lv0] : storyInfo.centerX);
        var dy0 = all3[gi0][1] - (levels.length ? storyInfo.levelYm[lv0] : storyInfo.centerY);
        I_r += m0 * (dx0 * dx0 + dy0 * dy0);
      }
      rGy2 = I_r > 1e-9 ? (I_r / M_tot) : Math.max(1, Lperp * Lperp / 12);
    }

    // 各阶振型标量比例因子 scale_j（直接缩放 unitModeAnas，消除 7× 重复 recover！）
    var modeScales = new Float64Array(nModes);
    var modeUs = new Array(nModes);
    var modeContribs = [];
    var modeStoryShear = []; // [m][story 1..nStories]
    var modeStoryMo = [];    // [m][story 1..nStories]
    var modeStoryF = [];     // [m][story 1..nStories]
    var domIdx = 0, domWeight = -1;

    for (var mi = 0; mi < nModes; mi++) {
      var md = modes[mi];
      var alphaUse = isVert ? (md.alpha * 0.65) : md.alpha;
      var gam = 0;
      if (isVert) {
        gam = md.gammaZ;
      } else {
        gam = cosA * md.gammaX + sinA * md.gammaY;
        if (ea !== 0) {
          gam += (ea / Math.max(1e-6, rGy2)) * md.gammaTh;
        }
      }
      var scale = gam * alphaUse * G_ACC / (md.omegaRaw * md.omegaRaw); // m
      modeScales[mi] = scale;
      var uJ = new Float64Array(ndof);
      for (var d = 0; d < ndof; d++) { uJ[d] = scale * md.phi[d]; }
      modeUs[mi] = uJ;

      // 计算本阶振型各层地震力 F_k^(j) = α_j * γ_j * φ_ji * G_i（沿主激励方向投影），并积分层剪力与层倾覆力矩
      var fSt = new Array(nStories + 1).fill(0);
      var vSt = new Array(nStories + 1).fill(0);
      var mSt = new Array(nStories + 1).fill(0);
      if (nStories > 0) {
        for (var gi = 0; gi < all3.length; gi++) {
          var wi = massInfo.nodeW[gi] || 0;
          if (wi <= 0) { continue; }
          var lv = storyInfo.nearestLevel(all3[gi][2]);
          if (lv < 1 || lv > nStories) { continue; }
          var phiProj = isVert ? md.phi[st * gi + (is3D ? 2 : 1)]
            : (cosA * md.phi[st * gi] + (is3D ? sinA * md.phi[st * gi + 1] : 0));
          fSt[lv] += gam * alphaUse * phiProj * wi; // kN
        }
        var cumV = 0, cumM = 0;
        for (var k = nStories; k >= 1; k--) {
          cumV += fSt[k];
          vSt[k] = cumV;
          var dh = Math.max(0, levels[k].z - levels[k - 1].z);
          cumM += cumV * dh;
          mSt[k] = cumM;
        }
      }
      modeStoryF.push(fSt);
      modeStoryShear.push(vSt);
      modeStoryMo.push(mSt);

      var wgt = Math.abs(nStories > 0 ? vSt[1] : (gam * alphaUse));
      modeContribs.push(wgt);
      if (wgt > domWeight) { domWeight = wgt; domIdx = mi; }
    }

    // 逐层统计：同时计算当前方法（CQC/SRSS）及对比方法（SRSS vs CQC）的层剪力、倾覆力矩、节点位移、层间位移与位移比
    var storiesOut = [];
    var baseShearCQC = 0, baseShearSRSS = 0, baseMoCQC = 0, baseMoSRSS = 0;
    var storyAdjFactors = new Array(nStories + 1).fill(1.0);
    var totalAboveG = 0;
    for (var g1 = 1; g1 <= nStories; g1++) { totalAboveG += storyInfo.levelG[g1] || 0; }

    var modelMembers = (sys.model && sys.model.members) || [];
    var nodesMap = {};
    (sys.nodes || []).forEach(function (n) { nodesMap[n.id] = n; });

    for (var s = 1; s <= nStories; s++) {
      var dh = Math.max(1e-6, levels[s].z - levels[s - 1].z);
      var cumG = 0;
      for (var cg = s; cg <= nStories; cg++) { cumG += storyInfo.levelG[cg] || 0; }

      var vVals = modeStoryShear.map(function (a) { return a[s] || 0; });
      var mVals = modeStoryMo.map(function (a) { return a[s] || 0; });
      var vCQC = combineScalar(vVals, "CQC", rhoMat);
      var vSRSS = combineScalar(vVals, "SRSS", rhoMat);
      var mCQC = combineScalar(mVals, "CQC", rhoMat);
      var mSRSS = combineScalar(mVals, "SRSS", rhoMat);
      var vRaw = (method === "SRSS") ? vSRSS : vCQC;
      var mRaw = (method === "SRSS") ? mSRSS : mCQC;

      if (s === 1) { baseShearCQC = vCQC; baseShearSRSS = vSRSS; baseMoCQC = mCQC; baseMoSRSS = mSRSS; }

      // GB 50011 §5.2.5 最小剪重比检查与放大系数
      var swPct = (cumG > 1e-6 && vRaw > 0) ? (vRaw / cumG * 100) : 0;
      var adjF = (!isVert && sp.shearWeightLim > 0 && swPct > 1e-6 && swPct < sp.shearWeightLim) ? (sp.shearWeightLim / swPct) : 1.0;
      var effAdj = applyMinShearAdj ? adjF : 1.0;
      storyAdjFactors[s] = effAdj;

      // 逐节点组合本层水平位移（沿主方向投影；按 GB 50011 §5.5.1 / YJK，位移验算采用未放大弹性地震位移）
      var dispSum = 0, dispMax = 0, dispNodeId = null, dispCnt = 0;
      levels[s].nodeIds.forEach(function (nid) {
        var gi = sys.idx[nid];
        if (gi === undefined) { return; }
        var valsD = modeUs.map(function (uJ) {
          return isVert ? (uJ[st * gi + (is3D ? 2 : 1)] || 0)
            : (cosA * (uJ[st * gi] || 0) + (is3D ? sinA * (uJ[st * gi + 1] || 0) : 0));
        });
        var dComb = combineScalar(valsD, method, rhoMat);
        dispSum += dComb; dispCnt++;
        if (dComb > dispMax) { dispMax = dComb; dispNodeId = nid; }
      });
      var avgDispM = dispCnt > 0 ? (dispSum / dispCnt) : 0;
      var dispRatio = (is3D && dispCnt >= 2 && avgDispM > 1e-9) ? (dispMax / avgDispM) : 1.0;

      // 逐柱组合本层层间位移（先在单阶振型内求 Δu^(j) = u_top^(j) - u_bot^(j)，再用 CQC/SRSS 组合！）
      var driftMax = 0, driftSum = 0, driftCnt = 0, driftNodeId = dispNodeId;
      modelMembers.forEach(function (m) {
        var nA = nodesMap[m.a], nB = nodesMap[m.b];
        if (!nA || !nB) { return; }
        var gA = sys.idx[m.a], gB = sys.idx[m.b];
        if (gA === undefined || gB === undefined) { return; }
        var lA = storyInfo.nearestLevel(all3[gA][2]), lB = storyInfo.nearestLevel(all3[gB][2]);
        if (!((lA === s && lB === s - 1) || (lB === s && lA === s - 1))) { return; }
        var gTop = (lA === s) ? gA : gB, gBot = (lA === s) ? gB : gA;
        var topNid = (lA === s) ? m.a : m.b;
        var valsDr = modeUs.map(function (uJ) {
          var uTop = isVert ? (uJ[st * gTop + (is3D ? 2 : 1)] || 0) : (cosA * (uJ[st * gTop] || 0) + (is3D ? sinA * (uJ[st * gTop + 1] || 0) : 0));
          var uBot = isVert ? (uJ[st * gBot + (is3D ? 2 : 1)] || 0) : (cosA * (uJ[st * gBot] || 0) + (is3D ? sinA * (uJ[st * gBot + 1] || 0) : 0));
          return uTop - uBot;
        });
        var drComb = combineScalar(valsDr, method, rhoMat);
        driftSum += drComb; driftCnt++;
        if (drComb > driftMax) { driftMax = drComb; driftNodeId = topNid; }
      });
      var avgDriftM = driftCnt > 0 ? (driftSum / driftCnt) : 0;
      if (driftCnt === 0) {
        // 无竖向直连柱时退化为层平均位移差的单阶组合
        var valsAvgDr = modeUs.map(function (uJ) {
          function lvAvg(lvIdx) {
            var ids = levels[lvIdx].nodeIds, acc = 0, cn = 0;
            ids.forEach(function (nid) {
              var g = sys.idx[nid]; if (g === undefined) { return; }
              acc += isVert ? (uJ[st * g + (is3D ? 2 : 1)] || 0) : (cosA * (uJ[st * g] || 0) + (is3D ? sinA * (uJ[st * g + 1] || 0) : 0));
              cn++;
            });
            return cn ? acc / cn : 0;
          }
          return lvAvg(s) - lvAvg(s - 1);
        });
        avgDriftM = combineScalar(valsAvgDr, method, rhoMat);
        driftMax = avgDriftM;
      }
      var driftRatio = (is3D && driftCnt >= 2 && avgDriftM > 1e-9) ? (driftMax / avgDriftM) : dispRatio;

      storiesOut.push({
        story: s, h: dh, z0: levels[s - 1].z, z1: levels[s].z, cumG: cumG,
        shearRaw: vRaw, shearCQC: vCQC, shearSRSS: vSRSS,
        shear: vRaw * effAdj, overturnM: mRaw * effAdj,
        shearWeightPct: swPct, adjFactor: adjF, effAdjFactor: effAdj,
        maxDispMm: dispMax * 1000, avgDispMm: avgDispM * 1000, dispNodeId: dispNodeId,
        driftMm: driftMax * 1000, avgDriftMm: avgDriftM * 1000, driftNodeId: driftNodeId,
        theta: driftMax / dh,
        dispRatio: dispRatio, driftRatio: driftRatio,
        dispRatioCQC: dispRatio, driftRatioCQC: driftRatio
      });
    }

    // 规范规定水平力法（楼层剪力差静力法 · JGJ 3 §3.4.5）：同步计算并保留规定水平力与 CQC 两套位移比，按总信息设置切换生效值
    var drMode = (String(dispRatioMethod || "prescribed").toLowerCase() === "cqc") ? "cqc" : "prescribed";
    var presByStory = (!isVert && is3D && nStories > 0 && fac)
      ? computePrescribedHorizontalDisp(sys, fac, massInfo, storyInfo, baseStoriesForPrescribed || storiesOut, dirDef)
      : null;
    if (presByStory) {
      for (var ps = 0; ps < storiesOut.length; ps++) {
        var stItem = storiesOut[ps];
        var pr = presByStory[stItem.story];
        if (!pr) { continue; }
        stItem.prescribedForce = pr.forceF;
        stItem.prescribedTorque = pr.torqueTe;
        stItem.maxDispMmPrescribed = pr.maxDispMm;
        stItem.avgDispMmPrescribed = pr.avgDispMm;
        stItem.driftMmPrescribed = pr.driftMm;
        stItem.avgDriftMmPrescribed = pr.avgDriftMm;
        stItem.dispRatioPrescribed = pr.dispRatio;
        stItem.driftRatioPrescribed = pr.driftRatio;
        if (drMode === "prescribed") {
          stItem.dispRatio = pr.dispRatio;
          stItem.driftRatio = pr.driftRatio;
        }
      }
    }

    // 合成完整可可视化/可设计的组合 ana 对象（Signed CQC / Signed SRSS，保留主导振型符号，支持 ±Ex 设计组合）
    // 按 YJK / GB 50011 §5.2.5：位移保持弹性反应谱原值，构件内力与面应力按所在楼层最小剪重比放大系数逐层调整
    var globalAdj = (applyMinShearAdj && storyAdjFactors.length > 1) ? storyAdjFactors[1] : 1.0;
    function storyAdjForZ(zMid) {
      if (!applyMinShearAdj || nStories <= 0) { return 1.0; }
      var sIdx = Math.max(1, Math.min(nStories, storyInfo.nearestLevel(zMid)));
      return storyAdjFactors[sIdx] || globalAdj;
    }
    var isFastPack = !!(unitModePack && unitModePack.isFast);
    var unitModeFast = isFastPack ? unitModePack.fast : null;
    var unitModeAnas = isFastPack ? null : unitModePack;
    var domUnitAna = unitModeAnas ? unitModeAnas[domIdx] : null;
    var domFast = unitModeFast ? unitModeFast[domIdx] : null;
    var domScale = modeScales[domIdx] || 1;
    var domU = modeUs[domIdx];
    var uComb = new Array(ndof).fill(0);
    var valBuf = new Float64Array(nModes);
    var valBuf2 = new Float64Array(nModes);
    var quad3 = new Float64Array(3);
    for (var d = 0; d < ndof; d++) {
      for (var m0 = 0; m0 < nModes; m0++) { valBuf[m0] = modeUs[m0][d] || 0; }
      var magU = combineScalar(valBuf, method, rhoMat);
      var sgnU = (domU && domU[d] < 0) ? -1 : 1;
      uComb[d] = sgnU * magU;
    }

    var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
    var elemsComb;
    if (isFastPack) {
      var sysElems = sys.elems || [];
      var domMemF = domFast ? domFast.memF : null;
      var NST = 12;
      elemsComb = new Array(sysElems.length);
      for (var ei = 0; ei < sysElems.length; ei++) {
        var de = sysElems[ei], off = ei * 8;
        var zMidEl = (all3[de.a] && all3[de.b]) ? ((all3[de.a][2] + all3[de.b][2]) * 0.5) : 0;
        var elAdj = storyAdjForZ(zMidEl);
        for (var m1 = 0; m1 < nModes; m1++) { valBuf[m1] = unitModeFast[m1].memF[off] * modeScales[m1]; }
        var axial = (((domMemF ? domMemF[off] : 0) * domScale) < 0 ? -1 : 1) * combineScalar(valBuf, method, rhoMat) * elAdj;
        maxN = Math.max(maxN, Math.abs(axial));

        var torsion = 0, constVy = 0, constVz = 0;
        if (is3D) {
          for (var m2 = 0; m2 < nModes; m2++) { valBuf[m2] = unitModeFast[m2].memF[off + 1] * modeScales[m2]; }
          torsion = (((domMemF ? domMemF[off + 1] : 0) * domScale) < 0 ? -1 : 1) * combineScalar(valBuf, method, rhoMat) * elAdj;
          maxT = Math.max(maxT, Math.abs(torsion));
        }
        for (var mv1 = 0; mv1 < nModes; mv1++) { valBuf[mv1] = unitModeFast[mv1].memF[off + 2] * modeScales[mv1]; }
        constVy = (((domMemF ? domMemF[off + 2] : 0) * domScale) < 0 ? -1 : 1) * combineScalar(valBuf, method, rhoMat) * elAdj;
        if (is3D) {
          for (var mv2 = 0; mv2 < nModes; mv2++) { valBuf[mv2] = unitModeFast[mv2].memF[off + 3] * modeScales[mv2]; }
          constVz = (((domMemF ? domMemF[off + 3] : 0) * domScale) < 0 ? -1 : 1) * combineScalar(valBuf, method, rhoMat) * elAdj;
          maxV = Math.max(maxV, Math.abs(constVy), Math.abs(constVz));
        } else {
          maxV = Math.max(maxV, Math.abs(constVy));
        }

        // 线性分布弯矩 Mz / My 一次二次型求值即可精确展开全部站位（提速 17×，机器精度等价）
        for (var mmz = 0; mmz < nModes; mmz++) {
          var mfz = unitModeFast[mmz].memF, scz = modeScales[mmz];
          valBuf[mmz] = mfz[off + 6] * scz;
          valBuf2[mmz] = mfz[off + 7] * scz;
        }
        combineLinearPair(valBuf, valBuf2, method, rhoMat, quad3);
        var az = quad3[0], bz = quad3[1], cz = quad3[2];
        var domMz0 = (domMemF ? domMemF[off + 6] : 0) * domScale;
        var domMz1 = (domMemF ? domMemF[off + 7] : 0) * domScale;

        var ay = 0, by = 0, cy = 0, domMy0 = 0, domMy1 = 0;
        if (is3D) {
          for (var mmy = 0; mmy < nModes; mmy++) {
            var mfy = unitModeFast[mmy].memF, scy = modeScales[mmy];
            valBuf[mmy] = mfy[off + 4] * scy;
            valBuf2[mmy] = mfy[off + 5] * scy;
          }
          combineLinearPair(valBuf, valBuf2, method, rhoMat, quad3);
          ay = quad3[0]; by = quad3[1]; cy = quad3[2];
          domMy0 = (domMemF ? domMemF[off + 4] : 0) * domScale;
          domMy1 = (domMemF ? domMemF[off + 5] : 0) * domScale;
        }

        var forces = new Array(NST + 1);
        for (var fk = 0; fk <= NST; fk++) {
          var xi = fk / NST, om = 1 - xi, tf = de.Lsub * xi;
          var mzMag = Math.sqrt(Math.max(0, om * om * az + 2 * om * xi * bz + xi * xi * cz)) * elAdj;
          var mzVal = ((om * domMz0 + xi * domMz1) < 0 ? -1 : 1) * mzMag;
          if (is3D) {
            var myMag = Math.sqrt(Math.max(0, om * om * ay + 2 * om * xi * by + xi * xi * cy)) * elAdj;
            var myVal = ((om * domMy0 + xi * domMy1) < 0 ? -1 : 1) * myMag;
            maxM = Math.max(maxM, Math.abs(myVal), Math.abs(mzVal));
            forces[fk] = { t: tf, S: constVy, M: mzVal, Vy: constVy, Vz: constVz, My: myVal, Mz: mzVal, T: torsion, V2: constVy, V3: constVz, M2: myVal, M3: mzVal };
          } else {
            maxM = Math.max(maxM, Math.abs(mzVal));
            forces[fk] = { t: tf, S: constVy, M: mzVal };
          }
        }
        var outEl = {
          key: de.key, member: de.member, a: de.a, b: de.b, xa: de.xa, Lsub: de.Lsub,
          isFirst: de.isFirst, isLast: de.isLast, isRigidZone: de.isRigidZone,
          ax3: de.ax3, T: de.T, R: de.R, eiUse: de.eiUse, gaUse: de.gaUse, eizUse: de.eizUse, eiyUse: de.eiyUse,
          axial: axial, torsion: is3D ? torsion : undefined, forces: forces
        };
        if (!byMember[outEl.key]) { byMember[outEl.key] = []; }
        byMember[outEl.key].push(outEl);
        elemsComb[ei] = outEl;
      }
    } else {
      elemsComb = (domUnitAna ? domUnitAna.elems : []).map(function (de, ei) {
        var zMidEl = (all3[de.a] && all3[de.b]) ? ((all3[de.a][2] + all3[de.b][2]) * 0.5) : 0;
        var elAdj = storyAdjForZ(zMidEl);
        for (var m1 = 0; m1 < nModes; m1++) {
          var ue1 = unitModeAnas[m1] && unitModeAnas[m1].elems[ei];
          valBuf[m1] = (ue1 ? (ue1.axial || 0) : 0) * modeScales[m1];
        }
        var axMag = combineScalar(valBuf, method, rhoMat) * elAdj;
        var axial = (((de.axial || 0) * domScale) < 0 ? -1 : 1) * axMag;
        maxN = Math.max(maxN, Math.abs(axial));
        var torsion = 0;
        if (is3D) {
          for (var m2 = 0; m2 < nModes; m2++) {
            var ue2 = unitModeAnas[m2] && unitModeAnas[m2].elems[ei];
            valBuf[m2] = (ue2 ? (ue2.torsion || 0) : 0) * modeScales[m2];
          }
          torsion = (((de.torsion || 0) * domScale) < 0 ? -1 : 1) * combineScalar(valBuf, method, rhoMat) * elAdj;
          maxT = Math.max(maxT, Math.abs(torsion));
        }
        var df0 = (de.forces && de.forces[0]) || {};
        var constS = 0, constVy = 0, constVz = 0;
        if (is3D) {
          for (var mv1 = 0; mv1 < nModes; mv1++) {
            var fv1 = unitModeAnas[mv1] && unitModeAnas[mv1].elems[ei] && unitModeAnas[mv1].elems[ei].forces && unitModeAnas[mv1].elems[ei].forces[0];
            valBuf[mv1] = ((fv1 && fv1.Vy) || 0) * modeScales[mv1];
          }
          constVy = (((df0.Vy || 0) * domScale) < 0 ? -1 : 1) * combineScalar(valBuf, method, rhoMat) * elAdj;
          constS = constVy;
          for (var mv2 = 0; mv2 < nModes; mv2++) {
            var fv2 = unitModeAnas[mv2] && unitModeAnas[mv2].elems[ei] && unitModeAnas[mv2].elems[ei].forces && unitModeAnas[mv2].elems[ei].forces[0];
            valBuf[mv2] = ((fv2 && fv2.Vz) || 0) * modeScales[mv2];
          }
          constVz = (((df0.Vz || 0) * domScale) < 0 ? -1 : 1) * combineScalar(valBuf, method, rhoMat) * elAdj;
          maxV = Math.max(maxV, Math.abs(constVy), Math.abs(constVz));
        } else {
          for (var mv0 = 0; mv0 < nModes; mv0++) {
            var fv0 = unitModeAnas[mv0] && unitModeAnas[mv0].elems[ei] && unitModeAnas[mv0].elems[ei].forces && unitModeAnas[mv0].elems[ei].forces[0];
            valBuf[mv0] = ((fv0 && fv0.S) || 0) * modeScales[mv0];
          }
          constS = (((df0.S || 0) * domScale) < 0 ? -1 : 1) * combineScalar(valBuf, method, rhoMat) * elAdj;
          maxV = Math.max(maxV, Math.abs(constS));
        }
        var forces = (de.forces || []).map(function (df, fi) {
          function combField(key) {
            for (var m3 = 0; m3 < nModes; m3++) {
              var f3 = unitModeAnas[m3] && unitModeAnas[m3].elems[ei] && unitModeAnas[m3].elems[ei].forces && unitModeAnas[m3].elems[ei].forces[fi];
              valBuf[m3] = ((f3 && f3[key]) || 0) * modeScales[m3];
            }
            var mag = combineScalar(valBuf, method, rhoMat) * elAdj;
            return (((df[key] || 0) * domScale) < 0 ? -1 : 1) * mag;
          }
          if (is3D) {
            var myVal = combField("My"), mzVal = combField("Mz");
            maxM = Math.max(maxM, Math.abs(myVal), Math.abs(mzVal));
            return { t: df.t, S: constVy, M: mzVal, Vy: constVy, Vz: constVz, My: myVal, Mz: mzVal, T: torsion, V2: constVy, V3: constVz, M2: myVal, M3: mzVal };
          }
          var mVal = combField("M");
          maxM = Math.max(maxM, Math.abs(mVal));
          return { t: df.t, S: constS, M: mVal };
        });
        var outEl = Object.assign({}, de, { axial: axial, torsion: is3D ? torsion : undefined, forces: forces });
        if (!byMember[outEl.key]) { byMember[outEl.key] = []; }
        byMember[outEl.key].push(outEl);
        return outEl;
      });
    }

    var maxVM = 0, maxSX = 0, areaNodal = [];
    function nodalAcc(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sy: 0, sz: 0, txy: 0, txz: 0, vm: 0, s1: 0, nx: 0, ny: 0, nz: 0, nxy: 0, nxz: 0, n: 0 }; }
      return areaNodal[i];
    }
    var areaElemsComb;
    if (isFastPack) {
      var sysAreas = sys.areaElems || [];
      var domAreaS = domFast ? domFast.areaS : null;
      areaElemsComb = new Array(sysAreas.length);
      for (var ai = 0; ai < sysAreas.length; ai++) {
        var da = sysAreas[ai], aoff = ai * 8, nn = da.g.length;
        var cx = 0, cy = 0, cz = 0;
        if (!is3D) {
          for (var g1 = 0; g1 < nn; g1++) { cx += sys.all[da.g[g1]][0]; cy += sys.all[da.g[g1]][1]; }
          cx /= nn; cy /= nn; cz = cy;
        } else {
          var pl3 = da.plane || "xy";
          for (var g2 = 0; g2 < nn; g2++) {
            var p3 = all3[da.g[g2]];
            cx += (pl3 === "yz" ? p3[1] : p3[0]);
            cy += (pl3 === "xy" ? p3[1] : p3[2]);
            cz += p3[2];
          }
          cx /= nn; cy /= nn; cz /= nn;
        }
        var aAdj = storyAdjForZ(cz);
        function combFastS(slot) {
          for (var m4 = 0; m4 < nModes; m4++) { valBuf[m4] = unitModeFast[m4].areaS[aoff + slot] * modeScales[m4]; }
          var mag = combineScalar(valBuf, method, rhoMat) * aAdj;
          return ((((domAreaS ? domAreaS[aoff + slot] : 0) * domScale) < 0) ? -1 : 1) * mag;
        }
        var sx = combFastS(0), sz = combFastS(1), txz = combFastS(2);
        var mx = da.shell6 ? combFastS(3) : 0, my = da.shell6 ? combFastS(4) : 0, mxy = da.shell6 ? combFastS(5) : 0;
        var vx = da.shell6 ? combFastS(6) : 0, vy = da.shell6 ? combFastS(7) : 0;
        var vm = Math.sqrt(Math.max(0, sx * sx - sx * sz + sz * sz + 3 * txz * txz));
        var avg = 0.5 * (sx + sz), rad2 = Math.hypot(0.5 * (sx - sz), txz);
        var sObj = {
          sx: sx, sy: sz, sz: sz, txy: txz, txz: txz, s1: avg + rad2, s2: avg - rad2, vm: vm,
          nx: sx * da.t, ny: sz * da.t, nz: sz * da.t, nxy: txz * da.t, nxz: txz * da.t,
          mx: mx, my: my, mxy: mxy, vx: vx, vy: vy
        };
        maxVM = Math.max(maxVM, vm); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sz));
        for (var k = 0; k < nn; k++) {
          var acc = nodalAcc(da.g[k]);
          acc.sx += sx; acc.sy += sz; acc.sz += sz; acc.txy += txz; acc.txz += txz;
          acc.vm += vm; acc.s1 += sObj.s1; acc.nx += sObj.nx; acc.ny += sObj.ny; acc.nz += sObj.nz; acc.nxy += sObj.nxy; acc.nxz += sObj.nxz; acc.n++;
        }
        areaElemsComb[ai] = {
          aid: da.aid, etype: da.etype, kind: da.kind, shell6: da.shell6, g: da.g, t: da.t,
          plane: da.plane, fr: da.fr || null, area: da.area, cx: cx, cy: cy, cz: cz, s: sObj
        };
      }
    } else {
      areaElemsComb = (domUnitAna ? domUnitAna.areaElems : []).map(function (da, ai) {
        var zArea = isFinite(da.cz) ? da.cz : 0;
        var aAdj = storyAdjForZ(zArea);
        function combS(key) {
          for (var m4 = 0; m4 < nModes; m4++) {
            var as4 = unitModeAnas[m4] && unitModeAnas[m4].areaElems[ai] && unitModeAnas[m4].areaElems[ai].s;
            valBuf[m4] = ((as4 && as4[key]) || 0) * modeScales[m4];
          }
          var mag = combineScalar(valBuf, method, rhoMat) * aAdj;
          return ((((da.s && da.s[key]) || 0) * domScale) < 0 ? -1 : 1) * mag;
        }
        var sx = combS("sx"), sz = combS("sz"), txz = combS("txz");
        var mx = da.shell6 ? combS("mx") : 0, my = da.shell6 ? combS("my") : 0, mxy = da.shell6 ? combS("mxy") : 0;
        var vx = da.shell6 ? combS("vx") : 0, vy = da.shell6 ? combS("vy") : 0;
        var vm = Math.sqrt(Math.max(0, sx * sx - sx * sz + sz * sz + 3 * txz * txz));
        var avg = 0.5 * (sx + sz), rad2 = Math.hypot(0.5 * (sx - sz), txz);
        var sObj = {
          sx: sx, sy: sz, sz: sz, txy: txz, txz: txz, s1: avg + rad2, s2: avg - rad2, vm: vm,
          nx: sx * da.t, ny: sz * da.t, nz: sz * da.t, nxy: txz * da.t, nxz: txz * da.t,
          mx: mx, my: my, mxy: mxy, vx: vx, vy: vy
        };
        maxVM = Math.max(maxVM, vm); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sz));
        for (var k = 0; k < da.g.length; k++) {
          var acc = nodalAcc(da.g[k]);
          acc.sx += sx; acc.sy += sz; acc.sz += sz; acc.txy += txz; acc.txz += txz;
          acc.vm += vm; acc.s1 += sObj.s1; acc.nx += sObj.nx; acc.ny += sObj.ny; acc.nz += sObj.nz; acc.nxy += sObj.nxy; acc.nxz += sObj.nxz; acc.n++;
        }
        return Object.assign({}, da, { s: sObj });
      });
    }

    var maxDisp = 0;
    for (var i2 = 0; i2 < all3.length; i2++) {
      maxDisp = Math.max(maxDisp, is3D ? Math.hypot(uComb[6 * i2], uComb[6 * i2 + 1], uComb[6 * i2 + 2]) : Math.hypot(uComb[3 * i2], uComb[3 * i2 + 1]));
    }
    var topStory = storiesOut.length ? storiesOut[storiesOut.length - 1] : null;
    var baseStory = storiesOut.length ? storiesOut[0] : null;

    var effMassDir = 0;
    modes.forEach(function (md) {
      effMassDir += isVert ? md.massPartZ : (cosA * cosA * md.massPartX + sinA * sinA * md.massPartY);
    });

    // 逐振型积分墙肢截面内力后再做 CQC/SRSS 组合（保留反号相关性，避免先应力 CQC 失真）
    var pierForcesComb = null;
    var wallEngRS = global.FrameWallDesign || (typeof require === "function" ? (function () { try { return require("./wall_design.js"); } catch (e) { return null; } })() : null);
    if (wallEngRS && typeof wallEngRS.computeModalPierForces === "function" && sys.areaElems && sys.areaElems.length) {
      try {
        pierForcesComb = wallEngRS.computeModalPierForces(sys, unitModePack, modeScales, rhoMat, method, storyAdjForZ);
      } catch (ePF) {
        pierForcesComb = null;
      }
    }

    var anaOut = {
      nodes: sys.nodes, all: sys.all, all3: is3D ? sys.all3 : undefined,
      elems: elemsComb, u: uComb, ok: true, idx: sys.idx, byMember: byMember,
      areaElems: areaElemsComb, areaNodal: areaNodal, areaGrid: sys.areaGrid || {},
      pierForces: pierForcesComb || undefined,
      shellCuts: {}, cutResults: {}, dof: st, is3D: is3D,
      isSpectrum: true, spectrumMethod: method, spectrumDir: dirDef.key,
      res: {
        roof: topStory ? topStory.maxDispMm : (maxDisp * 1000),
        maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxT: maxT, maxVM: maxVM, maxSX: maxSX,
        nNode: (sys.nodes || []).length, nMember: modelMembers.length, nArea: ((sys.model && sys.model.areas) || []).length
      }
    };

    return {
      key: dirDef.key, label: dirDef.label, angleDeg: dirDef.angleDeg || 0, eccSign: eccSign, isVertical: isVert,
      method: method,
      baseShear: baseStory ? baseStory.shear : 0,
      baseShearRaw: baseStory ? baseStory.shearRaw : 0,
      baseShearCQC: baseShearCQC,
      baseShearSRSS: baseShearSRSS,
      overturnM: baseStory ? baseStory.overturnM : 0,
      overturnMCQC: baseMoCQC,
      overturnMSRSS: baseMoSRSS,
      baseShearWeightPct: (totalAboveG > 1e-6 && baseStory) ? (baseStory.shear / totalAboveG * 100) : 0,
      effMassRatio: effMassDir,
      domMode: modes[domIdx] ? modes[domIdx].mode : 1,
      stories: storiesOut,
      ana: anaOut
    };
  }

  // 双向地震作用组合（GB 50011 §5.1.1：sqrt(Sx^2 + (0.85*Sy)^2)）
  function combineBidirectional(dirA, dirB, key, label) {
    if (!dirA || !dirB || !dirA.ana || !dirB.ana) { return null; }
    var a1 = dirA.ana, a2 = dirB.ana;
    function rss(x, y) { return Math.hypot(x || 0, 0.85 * (y || 0)); }
    var u = a1.u.map(function (v, i) { return (v < 0 ? -1 : 1) * rss(v, a2.u[i]); });
    var elems = a1.elems.map(function (e1, ei) {
      var e2 = a2.elems[ei] || e1;
      var ax = ((e1.axial || 0) < 0 ? -1 : 1) * rss(e1.axial, e2.axial);
      var forces = (e1.forces || []).map(function (f1, fi) {
        var f2 = (e2.forces && e2.forces[fi]) || f1;
        var out = { t: f1.t, S: ((f1.S || 0) < 0 ? -1 : 1) * rss(f1.S, f2.S), M: ((f1.M || 0) < 0 ? -1 : 1) * rss(f1.M, f2.M) };
        if (a1.is3D) {
          out.Vy = ((f1.Vy || 0) < 0 ? -1 : 1) * rss(f1.Vy, f2.Vy);
          out.Vz = ((f1.Vz || 0) < 0 ? -1 : 1) * rss(f1.Vz, f2.Vz);
          out.My = ((f1.My || 0) < 0 ? -1 : 1) * rss(f1.My, f2.My);
          out.Mz = ((f1.Mz || 0) < 0 ? -1 : 1) * rss(f1.Mz, f2.Mz);
          out.T = ((f1.T || 0) < 0 ? -1 : 1) * rss(f1.T, f2.T);
          out.V2 = out.Vy; out.V3 = out.Vz; out.M2 = out.My; out.M3 = out.Mz;
        }
        return out;
      });
      return Object.assign({}, e1, { axial: ax, forces: forces });
    });
    var byMember = {};
    elems.forEach(function (el) { if (!byMember[el.key]) { byMember[el.key] = []; } byMember[el.key].push(el); });
    var stories = (dirA.stories || []).map(function (s1, i) {
      var s2 = (dirB.stories && dirB.stories[i]) || s1;
      return Object.assign({}, s1, {
        shear: rss(s1.shear, s2.shear), overturnM: rss(s1.overturnM, s2.overturnM),
        maxDispMm: rss(s1.maxDispMm, s2.maxDispMm), avgDispMm: rss(s1.avgDispMm, s2.avgDispMm),
        driftMm: rss(s1.driftMm, s2.driftMm), avgDriftMm: rss(s1.avgDriftMm, s2.avgDriftMm),
        theta: rss(s1.theta, s2.theta)
      });
    });
    return {
      key: key, label: label, angleDeg: dirA.angleDeg, eccSign: 0, isBidirectional: true, method: dirA.method,
      baseShear: rss(dirA.baseShear, dirB.baseShear),
      baseShearRaw: rss(dirA.baseShearRaw, dirB.baseShearRaw),
      baseShearCQC: rss(dirA.baseShearCQC, dirB.baseShearCQC),
      baseShearSRSS: rss(dirA.baseShearSRSS, dirB.baseShearSRSS),
      overturnM: rss(dirA.overturnM, dirB.overturnM),
      baseShearWeightPct: rss(dirA.baseShearWeightPct, dirB.baseShearWeightPct),
      effMassRatio: Math.min(dirA.effMassRatio || 0, dirB.effMassRatio || 0),
      stories: stories,
      ana: Object.assign({}, a1, { u: u, elems: elems, byMember: byMember, spectrumDir: key })
    };
  }

  /* ==================== 6. 主入口：run(args) ==================== */

  function run(args) {
    args = args || {};
    var solverMod = args.solver || global.FrameSolver || (typeof require === "function" ? (function () { try { return require("./solver.js"); } catch (e) { return null; } })() : null);
    if (!solverMod || typeof solverMod.assemble !== "function" || typeof solverMod.recover !== "function") {
      return { ok: false, error: "缺少支持 assemble/recover 的 FrameSolver (solver.js)" };
    }
    var cfg = Object.assign({}, args.overallCfg || {});
    var method = (String(args.method || "CQC").toUpperCase() === "SRSS") ? "SRSS" : "CQC";
    var sp = spectrumParams(cfg, {
      seismicLevel: args.seismicLevel || "frequent",
      alphaMax: args.alphaMax, tg: args.tg, dampingRatio: args.dampingRatio
    });
    var nModesReq = Math.max(1, Math.min(60, Number(args.numModes || cfg.eigenCount || 15)));

    var onProgress = typeof args.onProgress === "function" ? args.onProgress : null;
    if (onProgress) { onProgress(5, "装配全局稀疏刚度阵与质量阵..."); }

    // 1. 装配精确全局刚度矩阵（2D / 3D 自动与 solver.js 一致，稀疏 Skyline LDL^T）
    var baseAssembleCtx = args.solverCtx || {
      model: args.model, memMat: args.memMat, memSec: args.memSec, memStiff: args.memStiff,
      memReleases: args.memReleases, memEcc: args.memEcc,
      stiffMods: args.stiffMods, memMods: args.memMods, soilM: args.soilM,
      areaMat: args.areaMat, areaSec: args.areaSec, memDiv: args.memDiv, areaDiv: args.areaDiv,
      NSUB: args.NSUB != null ? args.NSUB : 1,
      AMESH: args.AMESH != null ? args.AMESH : 2,
      HMAX: args.HMAX != null ? Number(args.HMAX) : (args.AMESH != null ? 0 : 1.0)
    };
    var sys = solverMod.assemble(baseAssembleCtx);
    if (!sys || (!sys.Ksp && !sys.K && !sys.factor)) { return { ok: false, error: "刚度矩阵装配失败" }; }

    // 2. 装配质量与楼层信息（若为两端全约束单跨简支梁且 NSUB=1 无内部自由质量节点，自动按 NSUB=4 重装）
    var massInfo = assembleMass(sys, args, cfg);
    if (massInfo.totalActiveMassX <= 1e-12 && massInfo.totalActiveMassY <= 1e-12 && massInfo.totalActiveMassZ <= 1e-12 &&
        baseAssembleCtx.model && (baseAssembleCtx.model.members || []).length > 0 && (baseAssembleCtx.NSUB || 1) < 4) {
      sys = solverMod.assemble(Object.assign({}, baseAssembleCtx, { NSUB: 4 }));
      if (sys && (sys.Ksp || sys.K || sys.factor)) { massInfo = assembleMass(sys, args, cfg); }
    }
    var storyInfo = buildStories(sys, massInfo);

    // 3. 模态特征值求解（全系统默认 Block Ritz / LDR，保留子空间迭代）
    var includeVertical = !!(cfg.vertSeismic || args.includeVertical);
    var modalMethod = normalizeModalMethod(args.modalMethod || cfg.modalMethod || _modalMethod);
    if (onProgress) {
      onProgress(15, (modalMethod === "ritz" ? "Block Ritz (LDR) 求解前 " : "子空间迭代求解前 ") + nModesReq + " 阶模态...");
    }
    var eigRes = solveModes(sys, massInfo, storyInfo, sp, nModesReq, onProgress, includeVertical, modalMethod);
    if (!eigRes.ok) { return { ok: false, error: eigRes.error || "特征值求解失败" }; }
    var modes = eigRes.modes;
    var rhoMat = buildCorrelationMatrix(modes, sp.zeta);

    // 4. 紧凑 Float64Array 单位振型内力恢复（零 JS 对象膨胀，振型可视化按需懒构建）
    if (onProgress) { onProgress(55, "预计算 " + modes.length + " 阶单位振型内力..."); }
    var useFast = (typeof solverMod.recoverFast === "function");
    var unitModeFast = useFast ? modes.map(function (md) { return solverMod.recoverFast(sys, md.phi); }) : null;
    var unitModePack = useFast
      ? { isFast: true, fast: unitModeFast }
      : modes.map(function (md) { return solverMod.recover(sys, md.phi); });
    var modeAnas = new Array(modes.length).fill(null);

    // 5. 确定待计算的地震作用方向（全面对齐 YJK 总信息参数）
    var baseAngle = isFinite(cfg.horizAngle) ? Number(cfg.horizAngle) : 0;
    var applyMinShearAdj = (args.applyMinShearAdj !== undefined) ? !!args.applyMinShearAdj : !!cfg.shearWeightAdj;
    var dirDefs = [
      { key: "Ex", label: "Ex (" + method + " " + fx(baseAngle, 0) + "°)", angleDeg: baseAngle, eccSign: 0 }
    ];
    if (sys.is3D) {
      dirDefs.push({ key: "Ey", label: "Ey (" + method + " " + fx(baseAngle + 90, 0) + "°)", angleDeg: baseAngle + 90, eccSign: 0 });
      if (cfg.eccentricity !== false) {
        dirDefs.push({ key: "Ex+", label: "Ex+ (偶然偏心+5%)", angleDeg: baseAngle, eccSign: 1 });
        dirDefs.push({ key: "Ex-", label: "Ex- (偶然偏心-5%)", angleDeg: baseAngle, eccSign: -1 });
        dirDefs.push({ key: "Ey+", label: "Ey+ (偶然偏心+5%)", angleDeg: baseAngle + 90, eccSign: 1 });
        dirDefs.push({ key: "Ey-", label: "Ey- (偶然偏心-5%)", angleDeg: baseAngle + 90, eccSign: -1 });
      }
    }
    if (includeVertical) {
      dirDefs.push({ key: "Ez", label: "Ez (竖向地震 0.65α)", angleDeg: 0, eccSign: 0, isVertical: true });
    }

    var dispRatioMethod = (String(args.dispRatioMethod || cfg.dispRatioMethod || "prescribed").toLowerCase() === "cqc") ? "cqc" : "prescribed";
    var directions = {};
    dirDefs.forEach(function (dd, di) {
      if (onProgress) {
        onProgress(62 + Math.round(((di + 1) / Math.max(1, dirDefs.length)) * 32),
          "组合地震方向 " + dd.key + " (" + method + ")...");
      }
      var baseStoriesForPres = null;
      if (dd.eccSign !== 0) {
        if (dd.key.indexOf("Ey") === 0 && directions.Ey) { baseStoriesForPres = directions.Ey.stories; }
        else if (dd.key.indexOf("Ex") === 0 && directions.Ex) { baseStoriesForPres = directions.Ex.stories; }
      }
      directions[dd.key] = computeDirectionResponse(sys, unitModePack, massInfo, storyInfo, modes, rhoMat, sp, dd, method, applyMinShearAdj, eigRes.fac, baseStoriesForPres, dispRatioMethod);
    });
    if (sys.is3D && cfg.biSeismic && directions.Ex && directions.Ey) {
      directions.BiXY = combineBidirectional(directions.Ex, directions.Ey, "BiXY", "双向地震 Ex+0.85Ey");
      directions.BiYX = combineBidirectional(directions.Ey, directions.Ex, "BiYX", "双向地震 Ey+0.85Ex");
    }

    // 6. 汇总关键动力学指标（直接适配 overall_report.js 的 modalSpectrum 标准格式）
    var cumX = 0, cumY = 0, cumRz = 0, T1 = 0, T1Mode = 0, Tt = 0, TtMode = 0;
    modes.forEach(function (md) {
      cumX += md.massPartX; cumY += md.massPartY; cumRz += md.massPartRz;
      if (!T1 && !md.isTorsion && !md.isVertOnly && !md.isLocal) { T1 = md.T; T1Mode = md.mode; }
      if (!Tt && md.isTorsion && !md.isLocal) { Tt = md.T; TtMode = md.mode; }
    });
    if (!T1 && modes.length) { T1 = modes[0].T; T1Mode = modes[0].mode; }
    var periodRatio = (T1 > 1e-9 && Tt > 1e-9) ? (Tt / T1) : null;

    var modalSpectrum = {
      source: "FrameResponseSpectrum (" + method + " · " + sp.levelLabel + ")",
      method: method,
      dispRatioMethod: dispRatioMethod,
      modes: modes.map(function (md) {
        return {
          mode: md.mode, T: md.T, Traw: md.Traw, freq: md.freq, angleDeg: md.angleDeg,
          uxFactor: md.uxFactor, uyFactor: md.uyFactor, rzFactor: md.rzFactor,
          massPartX: md.massPartX, massPartY: md.massPartY, massPartRz: md.massPartRz,
          alpha: md.alpha, baseShearX: md.baseShearX, baseShearY: md.baseShearY, isLocal: md.isLocal
        };
      }),
      spectrumCurve: { alphaMax: sp.alphaMax, tg: sp.tg, zeta: sp.zeta, gamma: sp.gamma, eta1: sp.eta1, eta2: sp.eta2 },
      directions: (function () {
        var out = {};
        Object.keys(directions).forEach(function (k) {
          var d = directions[k];
          out[k] = {
            label: d.label, angleDeg: d.angleDeg, eccSign: d.eccSign, method: d.method,
            baseShear: d.baseShear, baseShearRaw: d.baseShearRaw,
            baseShearCQC: d.baseShearCQC, baseShearSRSS: d.baseShearSRSS,
            overturnM: d.overturnM, effMassRatio: d.effMassRatio,
            stories: d.stories
          };
        });
        return out;
      })()
    };

    return {
      ok: true, version: VERSION, is3D: sys.is3D,
      method: method, dispRatioMethod: dispRatioMethod, spectrum: sp,
      massInfo: { totalWeight: massInfo.totalWeight, selfWt: massInfo.selfWt, deadExtWt: massInfo.deadExtWt, liveWt: massInfo.liveWt, totalActiveMassX: massInfo.totalActiveMassX, totalActiveMassY: massInfo.totalActiveMassY },
      dofInfo: { ndof: sys.ndof, master: eigRes.masterCount, slave: eigRes.slaveCount },
      modes: modes, modeAnas: modeAnas, _unitModeFast: unitModeFast, rhoMat: rhoMat,
      summary: {
        nModes: modes.length, T1: T1, T1Mode: T1Mode, Tt: Tt, TtMode: TtMode, periodRatio: periodRatio,
        cumMassX: cumX, cumMassY: cumY, cumMassRz: cumRz,
        effMassLim: Number(cfg.effMassLim || 90),
        effMassOk: cumX >= (cfg.effMassLim || 90) - 1e-6 && (!sys.is3D || cumY >= (cfg.effMassLim || 90) - 1e-6),
        baseShearEx: directions.Ex ? directions.Ex.baseShear : 0,
        baseShearEy: directions.Ey ? directions.Ey.baseShear : 0,
        baseShearWeightEx: directions.Ex ? directions.Ex.baseShearWeightPct : 0,
        baseShearWeightEy: directions.Ey ? directions.Ey.baseShearWeightPct : 0
      },
      directions: directions,
      modalSpectrum: modalSpectrum
    };
  }

  /* ==================== 7. 反应谱专题报表渲染器（含 CQC vs SRSS 对照与相关系数矩阵） ==================== */

  function drawSpectrumSVG(rsRes, isLight) {
    var sp = rsRes.spectrum;
    var pal = isLight
      ? { card: "#f6f8fc", border: "#cbd5e6", text: "#1e293b", muted: "#5a6b88", grid: "#dbe3f0", primary: "#0b7fa8", ok: "#15803d", fail: "#dc2626" }
      : { card: "#2f364c", border: "#485270", text: "#edf0f7", muted: "#9aa5c2", grid: "#3d4662", primary: "#e5b567", ok: "#4ade80", fail: "#ff6b6b" };
    var W = 420, H = 200, padL = 44, padR = 20, padT = 26, padB = 28;
    var pw = W - padL - padR, ph = H - padT - padB;
    var Tmax = Math.max(3.0, Math.min(6.0, Math.ceil((sp.tg * 5 + 0.4) * 2) / 2));
    var aPeak = Math.max(0.04, sp.alphaMax * sp.eta2 * 1.15);
    function mT(t) { return padL + Math.min(1, Math.max(0, t / Tmax)) * pw; }
    function mA(a) { return padT + ph - Math.min(1, Math.max(0, a / aPeak)) * ph; }
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">设计反应谱曲线 α(T)（' + esc(sp.levelLabel) + ' · Tg=' + fx(sp.tg, 2) + 's · ζ=' + fx(sp.zeta, 2) + '）</text>');
    for (var g = 0; g <= 4; g++) {
      var gy = padT + ph * g / 4;
      svg.push('<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (padL + pw) + '" y2="' + gy.toFixed(1) + '" stroke="' + pal.grid + '" stroke-dasharray="2,2"/>');
      svg.push('<text x="' + (padL - 5) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" font-size="8.5" fill="' + pal.muted + '">' + ((1 - g / 4) * aPeak).toFixed(3) + '</text>');
    }
    for (var ti = 0; ti <= 5; ti++) {
      var tv = Tmax * ti / 5, tx = mT(tv);
      svg.push('<line x1="' + tx.toFixed(1) + '" y1="' + padT + '" x2="' + tx.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="' + pal.grid + '" stroke-dasharray="2,2"/>');
      svg.push('<text x="' + tx.toFixed(1) + '" y="' + (H - 10) + '" text-anchor="middle" font-size="8.5" fill="' + pal.muted + '">' + tv.toFixed(1) + 's</text>');
    }
    var pts = [];
    for (var i = 0; i <= 80; i++) {
      var t = Tmax * i / 80;
      pts.push(mT(t).toFixed(1) + "," + mA(spectrumAlpha(t, sp)).toFixed(1));
    }
    svg.push('<polyline fill="none" stroke="' + pal.primary + '" stroke-width="2.2" points="' + pts.join(" ") + '"/>');
    (rsRes.modes || []).slice(0, 4).forEach(function (md, idx) {
      var mx = mT(md.T), my = mA(md.alpha), col = md.isTorsion ? pal.fail : pal.ok;
      svg.push('<line x1="' + mx.toFixed(1) + '" y1="' + my.toFixed(1) + '" x2="' + mx.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="' + col + '" stroke-width="1.2" stroke-dasharray="3,2"/>');
      svg.push('<circle cx="' + mx.toFixed(1) + '" cy="' + my.toFixed(1) + '" r="3.5" fill="' + col + '"/>');
      svg.push('<text x="' + Math.min(W - 52, mx + 4).toFixed(1) + '" y="' + (padT + 14 + idx * 12) + '" font-size="8.5" font-weight="700" fill="' + col + '">T' + md.mode + '=' + fx(md.T, 3) + 's</text>');
    });
    svg.push('</svg>');
    return svg.join("");
  }

  function renderReportHtml(rsRes, opts) {
    opts = opts || {};
    if (!rsRes || !rsRes.ok) {
      return '<div class="cb-doc"><div class="cb-conclusion fail"><div class="cb-con-t">✘ 反应谱分析未完成：' + esc((rsRes && rsRes.error) || "请先运行反应谱分析") + '</div></div></div>';
    }
    var isLight = !!opts.isLight, forPrint = !!opts.forPrint, s = rsRes.summary, sp = rsRes.spectrum;
    var h = ['<div class="cb-doc or-doc">'];
    if (!opts.forPrint) {
      h.push('<div class="cb-toolbar">');
      h.push('<div class="cb-seg">');
      h.push('<button type="button" data-rs-method="CQC" class="' + (rsRes.method === "CQC" ? "active" : "") + '">CQC 法（YJK推荐）</button>');
      h.push('<button type="button" data-rs-method="SRSS" class="' + (rsRes.method === "SRSS" ? "active" : "") + '">SRSS 法（平方和开方）</button>');
      h.push('</div>');
      h.push('<div class="cb-seg">');
      h.push('<button type="button" data-rs-level="frequent" class="' + (sp.level === "frequent" ? "active" : "") + '">多遇</button>');
      h.push('<button type="button" data-rs-level="moderate" class="' + (sp.level === "moderate" ? "active" : "") + '">设防</button>');
      h.push('<button type="button" data-rs-level="rare" class="' + (sp.level === "rare" ? "active" : "") + '">罕遇</button>');
      h.push('</div>');
      h.push('<button type="button" class="cb-btn-reset" data-rs-act="exportHtml">导出 HTML</button>');
      h.push('<button type="button" class="cb-btn-reset" data-rs-act="exportWord">导出 Word</button>');
      h.push('<button type="button" class="cb-btn-reset" data-rs-act="copyText">复制 WZQ</button>');
      h.push('<button type="button" class="cb-btn-reset" data-rs-act="crossCheck">⚖ OpenSees 对标</button>');
      h.push('<button type="button" class="cb-btn-reset" data-rs-act="openOverall">📊 转到 10 章综合指标</button>');
      h.push('</div>');
    }

    h.push('<div class="cb-header-card ' + (s.effMassOk ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-hc-top"><div><div class="cb-hc-title">振型分解反应谱分析计算报告（' + esc(rsRes.method) + ' 法 · 对齐 YJK）</div>');
    h.push('<div class="cb-hc-sub">' + esc(sp.levelLabel) + ' · ' + esc(sp.intensity) + '度 · αmax=' + fx(sp.alphaMax, 3) + ' · Tg=' + fx(sp.tg, 2) + 's · ζ=' + fx(sp.zeta, 2) + ' · 周期折减 ψT=' + fx(sp.periodFactor, 2) + ' · 凝聚主自由度 ' + rsRes.dofInfo.master + '</div></div>');
    h.push(s.effMassOk ? '<span class="cb-badge ok">✔ 有效质量 ≥ ' + fx(s.effMassLim, 0) + '%</span>' : '<span class="cb-badge fail">✘ 有效质量不足</span>');
    h.push('</div><div class="cb-kv-grid">');
    h.push('<div><span>基本周期 T1（折减后）</span><b>' + fx(s.T1, 4) + ' s（振型 ' + s.T1Mode + '）</b></div>');
    h.push('<div><span>扭转周期比 Tt / T1</span><b>' + (s.periodRatio != null ? (fx(s.periodRatio, 3) + ' (M' + s.TtMode + '/M' + s.T1Mode + ')') : '2D/无主扭转模态') + '</b></div>');
    h.push('<div><span>累计有效质量参与系数</span><b>X: ' + fx(s.cumMassX, 1) + '%' + (rsRes.is3D ? (' / Y: ' + fx(s.cumMassY, 1) + '%') : '') + '</b></div>');
    h.push('<div><span>Ex 基底剪力 / 剪重比</span><b>' + fx(s.baseShearEx, 1) + ' kN（' + fx(s.baseShearWeightEx, 2) + '%）</b></div>');
    h.push('<div><span>Ey 基底剪力 / 剪重比</span><b>' + (rsRes.is3D ? (fx(s.baseShearEy, 1) + ' kN（' + fx(s.baseShearWeightEy, 2) + '%）') : '2D 平面模型') + '</b></div>');
    h.push('<div><span>总重力代表值 ΣG</span><b>' + fx(rsRes.massInfo.totalWeight, 1) + ' kN（' + s.nModes + ' 阶振型）</b></div>');
    h.push('</div></div>');

    // 1. 反应谱曲线 SVG + 谱参数
    h.push('<div class="cb-sec"><h3>一、GB 50011 §5.1.5 地震影响系数曲线与振型周期对照</h3>');
    h.push('<div class="cb-pmm-grid"><div>' + drawSpectrumSVG(rsRes, isLight) + '</div><div>');
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><tbody>');
    h.push('<tr><th>组合方法</th><td><b>' + esc(rsRes.method) + (rsRes.method === "CQC" ? '（完全二次型）' : '（平方和开平方）') + '</b></td></tr>');
    h.push('<tr><th>曲线衰减指数 γ</th><td>' + fx(sp.gamma, 4) + '</td></tr>');
    h.push('<tr><th>直线下降斜率 η1</th><td>' + fx(sp.eta1, 4) + '</td></tr>');
    h.push('<tr><th>阻尼调整系数 η2</th><td>' + fx(sp.eta2, 4) + '</td></tr>');
    h.push('<tr><th>重力质量构成</th><td>自重 ' + fx(rsRes.massInfo.selfWt, 1) + ' + 外恒 ' + fx(rsRes.massInfo.deadExtWt, 1) + ' + ψq活 ' + fx(rsRes.massInfo.liveWt, 1) + ' kN</td></tr>');
    h.push('<tr><th>Guyan 凝聚规模</th><td>总自由度 ' + rsRes.dofInfo.ndof + ' → 主 ' + rsRes.dofInfo.master + ' / 凝聚从 ' + rsRes.dofInfo.slave + '</td></tr>');
    h.push('</tbody></table></div></div></div></div>');

    // 2. 自振周期、振型方向因子与有效质量表（点击任意行预览振型形态）
    h.push('<div class="cb-sec"><h3>二、结构自振周期、平动/扭转方向因子与有效质量参与系数（点击振型可实时预览变形）</h3>');
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
    h.push('<th>振型</th><th>原始T0(s)</th><th>折减T(s)</th><th>频率f(Hz)</th><th>方向角(°)</th><th>平动X</th><th>平动Y</th><th>扭转Rz</th><th>有效质量X%</th><th>有效质量Y%</th><th>地震影响α</th>' + (opts.forPrint ? '' : '<th>振型图</th>'));
    h.push('</tr></thead><tbody>');
    rsRes.modes.forEach(function (md) {
      h.push('<tr' + (md.isLocal ? ' class="or-row-fail"' : '') + '>');
      h.push('<td style="text-align:center"><b>' + md.mode + '</b></td><td>' + fx(md.Traw, 4) + '</td><td><b>' + fx(md.T, 4) + '</b></td><td>' + fx(md.freq, 3) + '</td><td>' + fx(md.angleDeg, 1) + '</td>');
      h.push('<td>' + fx(md.uxFactor, 2) + '</td><td>' + fx(md.uyFactor, 2) + '</td><td>' + fx(md.rzFactor, 2) + (md.isTorsion ? ' (扭)' : '') + '</td>');
      h.push('<td>' + fx(md.massPartX, 2) + '</td><td>' + fx(md.massPartY, 2) + '</td><td>' + fx(md.alpha, 4) + '</td>');
      if (!opts.forPrint) { h.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-rs-mode="' + md.mode + '">预览</button></td>'); }
      h.push('</tr>');
    });
    h.push('<tr class="cb-row-total"><td colspan="8" style="text-align:right"><b>累计有效质量参与系数（规范要求 ≥ ' + fx(s.effMassLim, 0) + '%）</b></td><td><b>' + fx(s.cumMassX, 2) + '%</b></td><td><b>' + fx(s.cumMassY, 2) + '%</b></td><td colspan="' + (opts.forPrint ? 1 : 2) + '" style="text-align:center">' + (s.effMassOk ? '<span class="cb-badge ok">✔ 满足</span>' : '<span class="cb-badge fail">✘ 不足</span>') + '</td></tr>');
    h.push('</tbody></table></div></div>');

    // 3. CQC 与 SRSS 组合结果对比表（全部地震方向）
    var dKeys = Object.keys(rsRes.directions || {});
    h.push('<div class="cb-sec"><h3>三、各方向地震基底剪力：CQC 法 vs SRSS 法对比汇总</h3>');
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
    h.push('<th>地震方向</th><th>角度(°)</th><th>偶然偏心</th><th>CQC 基底剪力(kN)</th><th>SRSS 基底剪力(kN)</th><th>CQC/SRSS 差异</th><th>当前采用剪力(含调整)</th><th>基底剪重比</th><th>基底倾覆力矩(kN·m)</th>' + (opts.forPrint ? '' : '<th>查看</th>'));
    h.push('</tr></thead><tbody>');
    dKeys.forEach(function (dk) {
      var d = rsRes.directions[dk];
      var diffPct = d.baseShearSRSS > 1e-6 ? ((d.baseShearCQC - d.baseShearSRSS) / d.baseShearSRSS * 100) : 0;
      h.push('<tr><td style="text-align:left"><b>' + esc(d.label) + '</b></td><td>' + fx(d.angleDeg, 0) + '</td><td>' + (d.eccSign ? (d.eccSign > 0 ? '+5%' : '-5%') : '无') + '</td>');
      h.push('<td>' + fx(d.baseShearCQC, 2) + '</td><td>' + fx(d.baseShearSRSS, 2) + '</td><td>' + (diffPct >= 0 ? '+' : '') + fx(diffPct, 2) + '%</td>');
      h.push('<td><b>' + fx(d.baseShear, 2) + '</b></td><td>' + fx(d.baseShearWeightPct, 2) + '%</td><td>' + fx(d.overturnM, 1) + '</td>');
      if (!opts.forPrint) { h.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-rs-dir="' + esc(dk) + '">云图</button></td>'); }
      h.push('</tr>');
    });
    h.push('</tbody></table></div></div>');

    // 4. CQC 振型耦联相关系数矩阵 ρ_jk（前 8 阶）
    var mShow = Math.min(8, rsRes.modes.length);
    if (mShow >= 2) {
      h.push('<div class="cb-sec"><h3>四、CQC 振型耦联相关系数矩阵 ρjk（GB 50011 §5.2.3，前 ' + mShow + ' 阶）</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>振型 i \\ j</th>');
      for (var c1 = 0; c1 < mShow; c1++) { h.push('<th>M' + (c1 + 1) + '</th>'); }
      h.push('</tr></thead><tbody>');
      for (var r1 = 0; r1 < mShow; r1++) {
        h.push('<tr><th>M' + (r1 + 1) + ' (' + fx(rsRes.modes[r1].T, 3) + 's)</th>');
        for (var c2 = 0; c2 < mShow; c2++) {
          var rv = rsRes.rhoMat[r1][c2];
          var hi = (r1 !== c2 && rv >= 0.10) ? ' style="font-weight:700;color:var(--accent-tx,#d97706)"' : '';
          h.push('<td' + hi + '>' + fx(rv, 3) + '</td>');
        }
        h.push('</tr>');
      }
      h.push('</tbody></table></div></div>');
    }

    // 5. 逐层反应谱地震剪力、剪重比与位移明细表（对齐 YJK WZQ.OUT / WDISP.OUT）
    var drMethodTag = (rsRes.dispRatioMethod === "cqc") ? "CQC/SRSS直接位移法" : "规定水平力法·楼层剪力差";
    var storyDirs = ["Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-"].filter(function (dk) { return rsRes.directions && rsRes.directions[dk] && rsRes.directions[dk].stories && rsRes.directions[dk].stories.length; });
    if (storyDirs.length) {
      h.push('<div class="cb-sec"><h3>五、逐层地震剪力、剪重比与弹性位移明细（CQC vs SRSS · 位移比算法：' + drMethodTag + ' · 对齐 YJK WZQ/WDISP）</h3>');
      storyDirs.forEach(function (dk, dIdx) {
        var dirObj = rsRes.directions[dk];
        var openDir = forPrint || dIdx < 2;
        h.push('<details class="cb-details"' + (openDir ? ' open' : '') + '><summary><b>' + esc(dirObj.label) + '</b>（基底剪力 ' + fx(dirObj.baseShear, 1) + ' kN · 基底剪重比 ' + fx(dirObj.baseShearWeightPct, 2) + '% · 主导振型 M' + (dirObj.domMode || 1) + '）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>层号</th><th>层高(m)</th><th>累计ΣG(kN)</th><th>CQC剪力(kN)</th><th>SRSS剪力(kN)</th><th>差异(%)</th><th>采用剪力(含调)</th><th>剪重比(%)</th><th>调整系数</th><th>最大位移(mm)</th><th>位移比(' + (rsRes.dispRatioMethod === "cqc" ? 'CQC' : '规定力') + ')</th><th>层间位移(mm)</th><th>层间位移角</th>');
        h.push('</tr></thead><tbody>');
        for (var si = dirObj.stories.length - 1; si >= 0; si--) {
          var stR = dirObj.stories[si];
          var dPct = stR.shearSRSS > 1e-6 ? ((stR.shearCQC - stR.shearSRSS) / stR.shearSRSS * 100) : 0;
          var thDen = stR.theta > 1e-9 ? Math.round(1 / stR.theta) : 0;
          var swWarn = sp.shearWeightLim > 0 && stR.shearWeightPct > 0 && stR.shearWeightPct < sp.shearWeightLim - 1e-6;
          h.push('<tr' + (swWarn ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + stR.story + 'F</b></td><td>' + fx(stR.h, 2) + '</td><td>' + fx(stR.cumG, 1) + '</td>');
          h.push('<td>' + fx(stR.shearCQC, 2) + '</td><td>' + fx(stR.shearSRSS, 2) + '</td><td>' + (dPct >= 0 ? '+' : '') + fx(dPct, 2) + '%</td>');
          h.push('<td><b>' + fx(stR.shear, 2) + '</b></td><td>' + fx(stR.shearWeightPct, 2) + '%</td><td>' + fx(stR.effAdjFactor, 2) + '</td>');
          h.push('<td>' + fx(stR.maxDispMm, 2) + '</td><td>' + fx(stR.dispRatio, 3) + '</td><td>' + fx(stR.driftMm, 2) + '</td>');
          h.push('<td><b>' + (thDen ? ('1/' + thDen) : '≈0') + '</b></td></tr>');
        }
        h.push('</tbody></table></div></details>');
      });
      h.push('</div>');
    }

    if (opts.crossCheckHtml) {
      h.push(opts.crossCheckHtml);
    }

    h.push('</div>');
    return h.join("");
  }

  function toYjkPlainText(rsRes) {
    if (!rsRes || !rsRes.ok) { return "反应谱分析未完成：" + ((rsRes && rsRes.error) || ""); }
    var sp = rsRes.spectrum, s = rsRes.summary;
    var L = [];
    L.push("================================================================================");
    L.push("  FrameLab 振型分解反应谱分析结果（WZQ.OUT / WDISP.OUT 对标格式）");
    L.push("================================================================================");
    L.push("  振型组合方法    : " + rsRes.method + (rsRes.method === "CQC" ? "（完全二次型，考虑扭转耦联）" : "（平方和开平方 SRSS）"));
    L.push("  扭转位移比算法  : " + (rsRes.dispRatioMethod === "cqc" ? "振型组合直接位移法 (CQC/SRSS)" : "规定水平力法（楼层剪力差静力法 · JGJ 3 §3.4.5 默认）"));
    L.push("  地震水准与烈度  : " + sp.levelLabel + " / " + sp.intensity + "度  αmax=" + fx(sp.alphaMax, 3) + "  Tg=" + fx(sp.tg, 2) + "s  ζ=" + fx(sp.zeta, 2) + "  ψT=" + fx(sp.periodFactor, 2));
    L.push("  谱曲线参数      : γ=" + fx(sp.gamma, 4) + "  η1=" + fx(sp.eta1, 4) + "  η2=" + fx(sp.eta2, 4));
    L.push("  重力荷载代表值  : ΣG=" + fx(rsRes.massInfo.totalWeight, 1) + " kN (自重 " + fx(rsRes.massInfo.selfWt, 1) + " + 外恒 " + fx(rsRes.massInfo.deadExtWt, 1) + " + ψq活 " + fx(rsRes.massInfo.liveWt, 1) + ")");
    L.push("  基本周期 / 周期比: T1=" + fx(s.T1, 4) + "s (M" + s.T1Mode + ")   Tt/T1=" + (s.periodRatio != null ? fx(s.periodRatio, 3) : "—"));
    L.push("  累计有效质量系数: X=" + fx(s.cumMassX, 2) + "%" + (rsRes.is3D ? ("   Y=" + fx(s.cumMassY, 2) + "%   Rz=" + fx(s.cumMassRz, 2) + "%") : "") + "   (规范限值 ≥" + fx(s.effMassLim, 0) + "% -> " + (s.effMassOk ? "满足" : "不足") + ")");
    L.push("");
    L.push("一、自振周期、振型方向因子与有效质量参与系数");
    L.push("振型  原始T0(s)  折减T(s)   频率(Hz)  方向角(°)  平动X   平动Y   扭转Rz  质量X%   质量Y%   影响系数α");
    (rsRes.modes || []).forEach(function (md) {
      L.push(
        String(md.mode).padStart(3) + "   " +
        fx(md.Traw, 4).padStart(8) + "   " + fx(md.T, 4).padStart(8) + "   " + fx(md.freq, 3).padStart(7) + "   " +
        fx(md.angleDeg, 1).padStart(7) + "   " + fx(md.uxFactor, 2).padStart(5) + "   " + fx(md.uyFactor, 2).padStart(5) + "   " +
        fx(md.rzFactor, 2).padStart(6) + "  " + fx(md.massPartX, 2).padStart(6) + "   " + fx(md.massPartY, 2).padStart(6) + "   " + fx(md.alpha, 4).padStart(8)
      );
    });
    L.push("");
    L.push("二、各地震方向基底剪力（CQC vs SRSS 对照）");
    L.push("方向                  CQC剪力(kN)  SRSS剪力(kN)   差异(%)  采用剪力(kN)  剪重比(%)  倾覆力矩(kN·m)");
    Object.keys(rsRes.directions || {}).forEach(function (dk) {
      var d = rsRes.directions[dk];
      var dp = d.baseShearSRSS > 1e-6 ? ((d.baseShearCQC - d.baseShearSRSS) / d.baseShearSRSS * 100) : 0;
      L.push(
        String(d.label).padEnd(20) + "  " + fx(d.baseShearCQC, 2).padStart(10) + "   " + fx(d.baseShearSRSS, 2).padStart(10) + "   " +
        ((dp >= 0 ? "+" : "") + fx(dp, 2) + "%").padStart(7) + "  " + fx(d.baseShear, 2).padStart(11) + "   " +
        fx(d.baseShearWeightPct, 2).padStart(7) + "%  " + fx(d.overturnM, 1).padStart(12)
      );
    });
    return L.join("\n");
  }

  function buildExportHtml(rsRes, opts) {
    opts = opts || {};
    var bodyHtml = renderReportHtml(rsRes, { isLight: true, forPrint: true });
    var title = "FrameLab 反应谱分析计算报告（" + (rsRes && rsRes.method ? rsRes.method : "CQC") + "法）";
    var ns = opts.asWord ? ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"' : "";
    return '<!DOCTYPE html><html lang="zh-CN"' + ns + '><head><meta charset="utf-8"/><title>' + esc(title) + '</title>' +
      '<style>' +
      'body{font-family:"Microsoft YaHei","PingFang SC",sans-serif;font-size:12px;color:#1e293b;background:#fff;margin:20px auto;max-width:980px;line-height:1.55}' +
      '.cb-header-card{border:1px solid #cbd5e1;border-left:4px solid #0b7fa8;border-radius:6px;padding:12px 14px;margin-bottom:12px;background:#f8fafc}' +
      '.cb-header-card.fail{border-left-color:#dc2626}.cb-hc-top{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}' +
      '.cb-hc-title{font-size:16px;font-weight:700;color:#0f172a}.cb-hc-sub{font-size:11.5px;color:#475569;margin-top:3px}' +
      '.cb-kv-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid #e2e8f0}' +
      '.cb-kv-grid span{display:block;font-size:11px;color:#64748b}.cb-kv-grid b{font-size:12.5px;color:#0f172a}' +
      '.cb-badge{display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:700}' +
      '.cb-badge.ok{background:#dcfce7;color:#15803d}.cb-badge.fail{background:#fee2e2;color:#b91c1c}' +
      '.cb-sec{margin:14px 0;page-break-inside:avoid}.cb-sec h3{font-size:13.5px;margin:0 0 8px;padding-bottom:4px;border-bottom:1.5px solid #cbd5e1;color:#0f172a}' +
      '.cb-pmm-grid{display:grid;grid-template-columns:1.1fr 1fr;gap:12px;align-items:start}' +
      '.cb-tbl{width:100%;border-collapse:collapse;font-size:11.5px}.cb-tbl th,.cb-tbl td{border:1px solid #cbd5e1;padding:4px 6px;text-align:right}' +
      '.cb-tbl th{background:#f1f5f9;text-align:center;font-weight:700;color:#1e293b}.cb-row-total td{background:#f8fafc;font-weight:700}' +
      '.or-row-fail td{background:#fef2f2}.cb-svg{width:100%;height:auto;display:block}' +
      'details{margin:6px 0}summary{cursor:pointer;font-weight:600;padding:4px 0}' +
      '</style></head><body>' + bodyHtml + '</body></html>';
  }

  function bindReportInteractions(root, cb) {
    if (!root || !cb) { return; }
    var mBtns = root.querySelectorAll("[data-rs-method]");
    for (var i = 0; i < mBtns.length; i++) {
      (function (b) {
        b.addEventListener("click", function () {
          if (typeof cb.onMethodChange === "function") { cb.onMethodChange(b.getAttribute("data-rs-method")); }
        });
      })(mBtns[i]);
    }
    var lBtns = root.querySelectorAll("[data-rs-level]");
    for (var l = 0; l < lBtns.length; l++) {
      (function (b) {
        b.addEventListener("click", function () {
          if (typeof cb.onLevelChange === "function") { cb.onLevelChange(b.getAttribute("data-rs-level")); }
        });
      })(lBtns[l]);
    }
    var pBtns = root.querySelectorAll("[data-rs-mode]");
    for (var j = 0; j < pBtns.length; j++) {
      (function (b) {
        b.addEventListener("click", function () {
          var mIdx = parseInt(b.getAttribute("data-rs-mode"), 10);
          if (isFinite(mIdx) && typeof cb.onPreviewMode === "function") { cb.onPreviewMode(mIdx); }
        });
      })(pBtns[j]);
    }
    var dBtns = root.querySelectorAll("[data-rs-dir]");
    for (var k = 0; k < dBtns.length; k++) {
      (function (b) {
        b.addEventListener("click", function () {
          if (typeof cb.onPreviewDir === "function") { cb.onPreviewDir(b.getAttribute("data-rs-dir")); }
        });
      })(dBtns[k]);
    }
    var aBtns = root.querySelectorAll("[data-rs-act]");
    for (var q = 0; q < aBtns.length; q++) {
      (function (b) {
        b.addEventListener("click", function () {
          var act = b.getAttribute("data-rs-act");
          if (act === "openOverall" && typeof cb.onOpenOverall === "function") { cb.onOpenOverall(); }
          else if (act === "crossCheck" && typeof cb.onCrossCheck === "function") { cb.onCrossCheck(); }
          else if (act === "exportHtml" && typeof cb.onExportHtml === "function") { cb.onExportHtml(); }
          else if (act === "exportWord" && typeof cb.onExportWord === "function") { cb.onExportWord(); }
          else if (act === "copyText" && typeof cb.onCopyText === "function") { cb.onCopyText(); }
        });
      })(aBtns[q]);
    }
  }

    var api = {
    version: VERSION,
    ALPHA_MAX_TABLE: ALPHA_MAX_TABLE,
    LEVEL_LABELS: LEVEL_LABELS,
    setModalMethod: setModalMethod,
    getModalMethod: getModalMethod,
    spectrumParams: spectrumParams,
    spectrumAlpha: spectrumAlpha,
    cqcRho: cqcRho,
    buildCorrelationMatrix: buildCorrelationMatrix,
    combineScalar: combineScalar,
    getModeAna: getModeAna,
    run: run,
    renderReportHtml: renderReportHtml,
    toYjkPlainText: toYjkPlainText,
    buildExportHtml: buildExportHtml,
    bindReportInteractions: bindReportInteractions
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameResponseSpectrum = api;
})(typeof window !== "undefined" ? window : globalThis);
