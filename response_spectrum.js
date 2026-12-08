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
    return 0.12;
  }
  function matUnitWeight(mat) {
    var lb = String((mat && mat.label) || "").toUpperCase();
    if (/^Q\d/.test(lb) || lb.indexOf("STEEL") >= 0) { return 78.5; }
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

  /* ==================== 4. 模态特征值求解（Guyan 静力凝聚 + 循环 Jacobi） ==================== */

  function solveModes(sys, massInfo, storyInfo, sp, maxModes) {
    var K = sys.K, ndof = sys.ndof, is3D = !!sys.is3D, st = sys.stride, all3 = sys.all3;
    var master = [], slave = [];
    for (var d = 0; d < ndof; d++) {
      if (sys.fixed[d]) { continue; }
      if (massInfo.Mdiag[d] > 1e-12) { master.push(d); }
      else { slave.push(d); }
    }
    var nm = master.length, ns = slave.length;
    if (nm === 0) {
      return { ok: false, error: "无自由质量自由度（请检查支座约束与模型几何）", modes: [] };
    }

    // Guyan 静力凝聚：K_red = K_mm - K_ms * K_ss^-1 * K_sm（对集中质量模型完全精确！）
    var Kmm = zeros(nm, nm);
    for (var i = 0; i < nm; i++) {
      var di = master[i];
      for (var j = 0; j < nm; j++) { Kmm[i][j] = K[di][master[j]]; }
    }
    var Tsm = null; // ns × nm: phi_s = -Tsm * phi_m
    var Kred = Kmm;
    if (ns > 0) {
      var Kss = zeros(ns, ns), Ksm = zeros(ns, nm);
      for (var is = 0; is < ns; is++) {
        var ds = slave[is];
        for (var js = 0; js < ns; js++) { Kss[is][js] = K[ds][slave[js]]; }
        for (var jm = 0; jm < nm; jm++) { Ksm[is][jm] = K[ds][master[jm]]; }
      }
      Tsm = solveMultiRHS(Kss, Ksm); // Kss^-1 * Ksm
      Kred = zeros(nm, nm);
      for (var r = 0; r < nm; r++) {
        for (var c = r; c < nm; c++) {
          var s = Kmm[r][c];
          for (var ks = 0; ks < ns; ks++) { s -= Ksm[ks][r] * Tsm[ks][c]; }
          Kred[r][c] = s; Kred[c][r] = s;
        }
      }
    }

    // 标准化对称特征值问题：A = M^-1/2 * K_red * M^-1/2
    var invSqrtM = new Array(nm);
    for (var im = 0; im < nm; im++) { invSqrtM[im] = 1 / Math.sqrt(massInfo.Mdiag[master[im]]); }
    var Astd = zeros(nm, nm);
    for (var a = 0; a < nm; a++) {
      for (var b = a; b < nm; b++) {
        var v = Kred[a][b] * invSqrtM[a] * invSqrtM[b];
        Astd[a][b] = v; Astd[b][a] = v;
      }
    }

    var eig = jacobiEigenSymmetric(Astd);

    // 构建刚体影响向量 r_x, r_y, r_z, r_theta（绕楼层质心）
    var rx = new Array(ndof).fill(0), ry = new Array(ndof).fill(0), rz = new Array(ndof).fill(0), rth = new Array(ndof).fill(0);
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
    var modes = [];
    for (var mIdx = 0; mIdx < nm && modes.length < nWant; mIdx++) {
      var lam = eig.values[mIdx];
      if (!isFinite(lam) || lam <= 1e-10) { continue; } // 跳过刚体零频模态
      var omegaRaw = Math.sqrt(lam);
      var Traw = 2 * Math.PI / omegaRaw;
      var Tred = Traw * (sp.periodFactor || 1.0);
      var freq = 1 / Math.max(1e-9, Tred);

      // 恢复完整振型向量 phi（质量归一化 phi^T * M * phi = 1）
      var phiM = new Array(nm);
      for (var pm = 0; pm < nm; pm++) { phiM[pm] = eig.vectors[pm][mIdx] * invSqrtM[pm]; }
      var phi = new Array(ndof).fill(0);
      for (var pm2 = 0; pm2 < nm; pm2++) { phi[master[pm2]] = phiM[pm2]; }
      if (ns > 0 && Tsm) {
        for (var ps = 0; ps < ns; ps++) {
          var sVal = 0, rowT = Tsm[ps];
          for (var pm3 = 0; pm3 < nm; pm3++) { sVal -= rowT[pm3] * phiM[pm3]; }
          phi[slave[ps]] = sVal;
        }
      }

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

    return { ok: modes.length > 0, modes: modes, masterCount: nm, slaveCount: ns };
  }

  /* ==================== 5. 单方向反应谱响应计算（同时支持 CQC 与 SRSS） ==================== */

  function computeDirectionResponse(sys, solverMod, massInfo, storyInfo, modes, rhoMat, sp, dirDef, method, applyMinShearAdj) {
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

    // 各阶振型广义参与系数与单阶峰值位移向量 u_j、单阶单元恢复 ana_j
    var modeAnas = [];
    var modeUs = [];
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
          // 质心偏移 ea 产生附加扭转激励 γ_ecc = γ_dir + ea * γ_theta / r_eff
          // 物理量纲严格检查：phi_i^T M r_theta 的量纲为 m·t，r_dir 量纲为 1，故附加激励向量为 r_add = r_theta * (ea / R_g^2)?
          // 更直接准确：原质心刚体加速度 a_g 作用在偏心质量上产生扭矩 T_i = m_i a_g ea，
          // 对应等效水平力系绕质心施加：在扭转角加速度上等价于把影响向量改为 r = r_dir + (ea / I_norm) * r_theta，
          // 等价地：每个节点质量按偏心距产生广义力 Q_j = phi_j^T * M * r_dir * a_g + (sum_k F_jk * ea) * (theta_j)
          // 采用标准抗规等效偏心法：ea 乘以该阶等效水平力对应扭转角位移（量纲 1）：
          var I_r = 0, M_tot = Math.max(1e-9, massInfo.totalActiveMassX + massInfo.totalActiveMassY) * 0.5;
          for (var gi0 = 0; gi0 < all3.length; gi0++) {
            var m0 = (massInfo.nodeW[gi0] || 0) / G_ACC;
            if (m0 <= 0) { continue; }
            var lv0 = levels.length ? storyInfo.nearestLevel(all3[gi0][2]) : 0;
            var dx0 = all3[gi0][0] - (levels.length ? storyInfo.levelXm[lv0] : storyInfo.centerX);
            var dy0 = all3[gi0][1] - (levels.length ? storyInfo.levelYm[lv0] : storyInfo.centerY);
            I_r += m0 * (dx0 * dx0 + dy0 * dy0);
          }
          var rGy2 = I_r > 1e-9 ? (I_r / M_tot) : Math.max(1, Lperp * Lperp / 12);
          gam += (ea / Math.max(1e-6, rGy2)) * md.gammaTh;
        }
      }
      var scale = gam * alphaUse * G_ACC / (md.omegaRaw * md.omegaRaw); // m
      var uJ = new Array(ndof);
      for (var d = 0; d < ndof; d++) { uJ[d] = scale * md.phi[d]; }
      modeUs.push(uJ);
      var anaJ = solverMod.recover(sys, uJ);
      modeAnas.push(anaJ);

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
        theta: driftMax / dh, dispRatio: dispRatio, driftRatio: driftRatio
      });
    }

    // 合成完整可可视化/可设计的组合 ana 对象（Signed CQC / Signed SRSS，保留主导振型符号，支持 ±Ex 设计组合）
    // 按 YJK / GB 50011 §5.2.5：位移保持弹性反应谱原值，构件内力与面应力按所在楼层最小剪重比放大系数逐层调整
    var globalAdj = (applyMinShearAdj && storyAdjFactors.length > 1) ? storyAdjFactors[1] : 1.0;
    function storyAdjForZ(zMid) {
      if (!applyMinShearAdj || nStories <= 0) { return 1.0; }
      var sIdx = Math.max(1, Math.min(nStories, storyInfo.nearestLevel(zMid)));
      return storyAdjFactors[sIdx] || globalAdj;
    }
    var domAna = modeAnas[domIdx];
    var domU = modeUs[domIdx];
    var uComb = new Array(ndof).fill(0);
    for (var d = 0; d < ndof; d++) {
      var valsU = modeUs.map(function (uJ) { return uJ[d] || 0; });
      var magU = combineScalar(valsU, method, rhoMat);
      var sgnU = (domU && domU[d] < 0) ? -1 : 1;
      uComb[d] = sgnU * magU;
    }

    var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
    var elemsComb = (domAna ? domAna.elems : []).map(function (de, ei) {
      var zMidEl = (all3[de.a] && all3[de.b]) ? ((all3[de.a][2] + all3[de.b][2]) * 0.5) : 0;
      var elAdj = storyAdjForZ(zMidEl);
      var axVals = modeAnas.map(function (a) { return (a.elems[ei] && a.elems[ei].axial) || 0; });
      var axMag = combineScalar(axVals, method, rhoMat) * elAdj;
      var axial = ((de.axial || 0) < 0 ? -1 : 1) * axMag;
      maxN = Math.max(maxN, Math.abs(axial));
      var torsion = 0;
      if (is3D) {
        var tVals = modeAnas.map(function (a) { return (a.elems[ei] && a.elems[ei].torsion) || 0; });
        torsion = ((de.torsion || 0) < 0 ? -1 : 1) * combineScalar(tVals, method, rhoMat) * elAdj;
        maxT = Math.max(maxT, Math.abs(torsion));
      }
      var forces = (de.forces || []).map(function (df, fi) {
        function combField(key) {
          var arr = modeAnas.map(function (a) {
            var f = a.elems[ei] && a.elems[ei].forces && a.elems[ei].forces[fi];
            return (f && f[key]) || 0;
          });
          var mag = combineScalar(arr, method, rhoMat) * elAdj;
          return ((df[key] || 0) < 0 ? -1 : 1) * mag;
        }
        var nf = { t: df.t, S: combField("S"), M: combField("M") };
        if (is3D) {
          nf.Vy = combField("Vy"); nf.Vz = combField("Vz");
          nf.My = combField("My"); nf.Mz = combField("Mz");
          nf.T = torsion; nf.V2 = nf.Vy; nf.V3 = nf.Vz; nf.M2 = nf.My; nf.M3 = nf.Mz;
          maxM = Math.max(maxM, Math.abs(nf.My), Math.abs(nf.Mz));
          maxV = Math.max(maxV, Math.abs(nf.Vy), Math.abs(nf.Vz));
        } else {
          maxM = Math.max(maxM, Math.abs(nf.M));
          maxV = Math.max(maxV, Math.abs(nf.S));
        }
        return nf;
      });
      var outEl = Object.assign({}, de, { axial: axial, torsion: is3D ? torsion : undefined, forces: forces });
      if (!byMember[outEl.key]) { byMember[outEl.key] = []; }
      byMember[outEl.key].push(outEl);
      return outEl;
    });

    var maxVM = 0, maxSX = 0, areaNodal = [];
    function nodalAcc(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sy: 0, sz: 0, txy: 0, txz: 0, vm: 0, s1: 0, nx: 0, ny: 0, nz: 0, nxy: 0, nxz: 0, n: 0 }; }
      return areaNodal[i];
    }
    var areaElemsComb = (domAna ? domAna.areaElems : []).map(function (da, ai) {
      var zArea = isFinite(da.cz) ? da.cz : 0;
      var aAdj = storyAdjForZ(zArea);
      function combS(key) {
        var arr = modeAnas.map(function (a) { return (a.areaElems[ai] && a.areaElems[ai].s && a.areaElems[ai].s[key]) || 0; });
        var mag = combineScalar(arr, method, rhoMat) * aAdj;
        return (((da.s && da.s[key]) || 0) < 0 ? -1 : 1) * mag;
      }
      var sx = combS("sx"), sz = combS("sz"), txz = combS("txz");
      var vm = Math.sqrt(Math.max(0, sx * sx - sx * sz + sz * sz + 3 * txz * txz));
      var avg = 0.5 * (sx + sz), rad2 = Math.hypot(0.5 * (sx - sz), txz);
      var sObj = { sx: sx, sy: sz, sz: sz, txy: txz, txz: txz, s1: avg + rad2, s2: avg - rad2, vm: vm, nx: sx * da.t, ny: sz * da.t, nz: sz * da.t, nxy: txz * da.t, nxz: txz * da.t };
      maxVM = Math.max(maxVM, vm); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sz));
      for (var k = 0; k < da.g.length; k++) {
        var acc = nodalAcc(da.g[k]);
        acc.sx += sx; acc.sy += sz; acc.sz += sz; acc.txy += txz; acc.txz += txz;
        acc.vm += vm; acc.s1 += sObj.s1; acc.nx += sObj.nx; acc.ny += sObj.ny; acc.nz += sObj.nz; acc.nxy += sObj.nxy; acc.nxz += sObj.nxz; acc.n++;
      }
      return Object.assign({}, da, { s: sObj });
    });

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

    var anaOut = {
      nodes: sys.nodes, all: sys.all, all3: is3D ? sys.all3 : undefined,
      elems: elemsComb, u: uComb, ok: true, idx: sys.idx, byMember: byMember,
      areaElems: areaElemsComb, areaNodal: areaNodal, areaGrid: sys.areaGrid || {},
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

    // 1. 装配精确全局刚度矩阵（2D / 3D 自动与 solver.js 一致）
    var sys = solverMod.assemble(args.solverCtx || {
      model: args.model, memMat: args.memMat, memSec: args.memSec, memStiff: args.memStiff,
      memReleases: args.memReleases, memEcc: args.memEcc,
      stiffMods: args.stiffMods, memMods: args.memMods, soilM: args.soilM,
      areaMat: args.areaMat, areaSec: args.areaSec, memDiv: args.memDiv, areaDiv: args.areaDiv,
      NSUB: args.NSUB || 5, AMESH: args.AMESH || 2
    });
    if (!sys || !sys.K) { return { ok: false, error: "刚度矩阵装配失败" }; }

    // 2. 装配质量与楼层信息
    var massInfo = assembleMass(sys, args, cfg);
    var storyInfo = buildStories(sys, massInfo);

    // 3. 模态特征值求解
    var eigRes = solveModes(sys, massInfo, storyInfo, sp, nModesReq);
    if (!eigRes.ok) { return { ok: false, error: eigRes.error || "特征值求解失败" }; }
    var modes = eigRes.modes;
    var rhoMat = buildCorrelationMatrix(modes, sp.zeta);

    // 4. 构造每阶振型的归一化可视化 ana 对象（供主画布直接预览振型形态与振型动画）
    var modeAnas = modes.map(function (md) {
      var maxAbs = 0;
      for (var d = 0; d < md.phi.length; d++) { if (Math.abs(md.phi[d]) > maxAbs) { maxAbs = Math.abs(md.phi[d]); } }
      var visScale = maxAbs > 1e-12 ? (0.05 / maxAbs) : 1.0; // 归一化最大振型位移为 50mm 便于清晰显示
      var uVis = md.phi.map(function (v) { return v * visScale; });
      var a = solverMod.recover(sys, uVis);
      if (a) { a.isModeShape = true; a.modeIndex = md.mode; a.modePeriod = md.T; }
      return a;
    });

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
    if (cfg.vertSeismic || args.includeVertical) {
      dirDefs.push({ key: "Ez", label: "Ez (竖向地震 0.65α)", angleDeg: 0, eccSign: 0, isVertical: true });
    }

    var directions = {};
    dirDefs.forEach(function (dd) {
      directions[dd.key] = computeDirectionResponse(sys, solverMod, massInfo, storyInfo, modes, rhoMat, sp, dd, method, applyMinShearAdj);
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
      method: method, spectrum: sp,
      massInfo: { totalWeight: massInfo.totalWeight, selfWt: massInfo.selfWt, deadExtWt: massInfo.deadExtWt, liveWt: massInfo.liveWt, totalActiveMassX: massInfo.totalActiveMassX, totalActiveMassY: massInfo.totalActiveMassY },
      dofInfo: { ndof: sys.ndof, master: eigRes.masterCount, slave: eigRes.slaveCount },
      modes: modes, modeAnas: modeAnas, rhoMat: rhoMat,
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
    var isLight = !!opts.isLight, s = rsRes.summary, sp = rsRes.spectrum;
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
    var storyDirs = ["Ex", "Ey"].filter(function (dk) { return rsRes.directions && rsRes.directions[dk] && rsRes.directions[dk].stories && rsRes.directions[dk].stories.length; });
    if (storyDirs.length) {
      h.push('<div class="cb-sec"><h3>五、逐层地震剪力、剪重比与弹性位移明细（CQC vs SRSS · 对齐 YJK WZQ/WDISP）</h3>');
      storyDirs.forEach(function (dk) {
        var dirObj = rsRes.directions[dk];
        h.push('<details class="cb-details" open><summary><b>' + esc(dirObj.label) + '</b>（基底剪力 ' + fx(dirObj.baseShear, 1) + ' kN · 基底剪重比 ' + fx(dirObj.baseShearWeightPct, 2) + '% · 主导振型 M' + (dirObj.domMode || 1) + '）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>层号</th><th>层高(m)</th><th>累计ΣG(kN)</th><th>CQC剪力(kN)</th><th>SRSS剪力(kN)</th><th>差异(%)</th><th>采用剪力(含调)</th><th>剪重比(%)</th><th>调整系数</th><th>最大位移(mm)</th><th>位移比</th><th>层间位移(mm)</th><th>层间位移角</th>');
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
    spectrumParams: spectrumParams,
    spectrumAlpha: spectrumAlpha,
    cqcRho: cqcRho,
    buildCorrelationMatrix: buildCorrelationMatrix,
    combineScalar: combineScalar,
    run: run,
    renderReportHtml: renderReportHtml,
    toYjkPlainText: toYjkPlainText,
    buildExportHtml: buildExportHtml,
    bindReportInteractions: bindReportInteractions
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameResponseSpectrum = api;
})(typeof window !== "undefined" ? window : globalThis);
