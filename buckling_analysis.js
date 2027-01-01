/* FrameLab 2D/3D 线性特征值屈曲分析模块 (buckling_analysis.js)
 * ----------------------------------------------------------------------------
 * 与 response_spectrum.js 平齐的一级分析模块：
 *   1. 复用 FrameSolver.assemble / prepare / solvePrepared / recover 与 beamKg2D / beamKg3D / condenseKgWithElastic
 *   2. 组装 2D/3D 稀疏对称几何刚度阵 G = -Kg（原生支持变截面分段、杆端释放、偏心刚臂、刚域与支座弹簧）
 *   3. 采用 Ke-内积子空间迭代 + 正向谱移位滤波求解前 k 阶最小正屈曲系数 λ_cr 及归一化屈曲模态 φ
 *   4. 自动计算单杆应变能集中度 η_E 与主导方向，识别局部细杆伪模态并默认跳过
 *   5. 支持单参考组合/工况与多 ULS 组合批量扫描，提供视口 BUCKLE:1..N 变形与独立屈曲报告 HTML
 */
(function (global) {
  "use strict";

  var DEFAULT_CFG = {
    numModes: 6,
    refMode: "single",           // "single" | "all_uls"
    refCaseKey: "AUTO_GRAVITY",  // "AUTO_GRAVITY" | "CASE:<id>" | "COMBO:<id>"
    localEnergyThresh: 0.65,     // 单杆应变能占比阈值，超过且参与杆数 <= 2 判定为局部模态
    selectedModes: [],           // 用户手动指定的控制模态阶号（1-based），空则自动取前 1~3 阶整体模态
    imperfectionMode: "auto",    // "auto" | "notional" | "buckling_mode"
    imperfectionBase: "auto",    // "auto" | "H_250" | "L_300" | "custom"
    imperfectionDenom: 300,      // 分母（如 250 / 300）
    imperfectionBidirectional: true
  };

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function fx(v, d) {
    if (v == null || !isFinite(v)) { return "—"; }
    return Number(v).toFixed(d != null ? d : 3);
  }

  function normalizeCfg(raw) {
    var c = Object.assign({}, DEFAULT_CFG, raw || {});
    c.numModes = Math.round(clamp(Number(c.numModes) || 6, 1, 30));
    c.refMode = (c.refMode === "all_uls") ? "all_uls" : "single";
    c.refCaseKey = String(c.refCaseKey || "AUTO_GRAVITY");
    c.localEnergyThresh = clamp(Number(c.localEnergyThresh) || 0.65, 0.3, 0.98);
    c.selectedModes = Array.isArray(c.selectedModes)
      ? c.selectedModes.map(function (x) { return Math.round(Number(x)); }).filter(function (x) { return x >= 1 && isFinite(x); })
      : [];
    if (c.imperfectionMode !== "notional" && c.imperfectionMode !== "buckling_mode") { c.imperfectionMode = "auto"; }
    if (c.imperfectionBase !== "H_250" && c.imperfectionBase !== "L_300" && c.imperfectionBase !== "custom") { c.imperfectionBase = "auto"; }
    c.imperfectionDenom = clamp(Number(c.imperfectionDenom) || 300, 50, 2000);
    c.imperfectionBidirectional = (c.imperfectionBidirectional !== false);
    return c;
  }

  /* ================= 对称矩阵 Jacobi 特征值求解（降序排列） ================= */
  function jacobiEigenSymmetric(Ain) {
    var n = Ain.length;
    var A = new Array(n);
    var V = new Array(n);
    for (var i = 0; i < n; i++) {
      A[i] = new Float64Array(n);
      V[i] = new Float64Array(n);
      for (var j = 0; j < n; j++) { A[i][j] = Ain[i][j]; }
      V[i][i] = 1.0;
    }
    var maxSweeps = Math.max(40, n * n * 6);
    for (var sw = 0; sw < maxSweeps; sw++) {
      var p = 0, q = 1, maxOff = 0;
      for (var r = 0; r < n; r++) {
        for (var c = r + 1; c < n; c++) {
          var v = Math.abs(A[r][c]);
          if (v > maxOff) { maxOff = v; p = r; q = c; }
        }
      }
      if (maxOff < 1e-13) { break; }
      var app = A[p][p], aqq = A[q][q], apq = A[p][q];
      var tau = (aqq - app) / (2.0 * apq);
      var t = (tau >= 0 ? 1.0 : -1.0) / (Math.abs(tau) + Math.sqrt(1.0 + tau * tau));
      var cs = 1.0 / Math.sqrt(1.0 + t * t);
      var sn = t * cs;

      A[p][p] = app - t * apq;
      A[q][q] = aqq + t * apq;
      A[p][q] = 0; A[q][p] = 0;
      for (var k = 0; k < n; k++) {
        if (k === p || k === q) { continue; }
        var akp = A[k][p], akq = A[k][q];
        A[k][p] = cs * akp - sn * akq; A[p][k] = A[k][p];
        A[k][q] = sn * akp + cs * akq; A[q][k] = A[k][q];
      }
      for (var k2 = 0; k2 < n; k2++) {
        var vkp = V[k2][p], vkq = V[k2][q];
        V[k2][p] = cs * vkp - sn * vkq;
        V[k2][q] = sn * vkp + cs * vkq;
      }
    }
    var pairs = [];
    for (var ii = 0; ii < n; ii++) { pairs.push({ val: A[ii][ii], idx: ii }); }
    pairs.sort(function (a, b) { return b.val - a.val; }); // 降序：最大正特征值 μ = 1/λ 在前
    var vals = new Float64Array(n);
    var vecs = new Array(n);
    for (var jj = 0; jj < n; jj++) {
      vals[jj] = pairs[jj].val;
      var col = new Float64Array(n);
      var srcCol = pairs[jj].idx;
      for (var rr = 0; rr < n; rr++) { col[rr] = V[rr][srcCol]; }
      vecs[jj] = col;
    }
    return { values: vals, vectors: vecs };
  }

  /* ================= 荷载合并与参考工况/组合解析 ================= */
  function mergeLoadsFromFactors(loadCaseStore, factors) {
    var nodeLoads = {}, memLoads = {}, areaLoads = {};
    if (!loadCaseStore || !factors) { return { nodeLoads: nodeLoads, memLoads: memLoads, areaLoads: areaLoads }; }
    Object.keys(factors).forEach(function (cid) {
      var fac = Number(factors[cid]);
      if (!isFinite(fac) || Math.abs(fac) < 1e-12) { return; }
      var b = loadCaseStore[cid];
      if (!b) { return; }
      if (b.nodeLoads) {
        Object.keys(b.nodeLoads).forEach(function (nid) {
          var nl = b.nodeLoads[nid];
          if (!nl) { return; }
          if (!nodeLoads[nid]) { nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0, m: 0 }; }
          nodeLoads[nid].fx += (nl.fx || 0) * fac;
          nodeLoads[nid].fy += (nl.fy || 0) * fac;
          nodeLoads[nid].fz += (nl.fz || 0) * fac;
          nodeLoads[nid].mx += (nl.mx || 0) * fac;
          nodeLoads[nid].my += (nl.my || 0) * fac;
          nodeLoads[nid].mz += (nl.mz || 0) * fac;
          nodeLoads[nid].m += (nl.m || 0) * fac;
        });
      }
      if (b.memLoads) {
        Object.keys(b.memLoads).forEach(function (mid) {
          var arr = b.memLoads[mid];
          if (!Array.isArray(arr) || !arr.length) { return; }
          if (!memLoads[mid]) { memLoads[mid] = []; }
          arr.forEach(function (ld) {
            var copy = Object.assign({}, ld);
            if (copy.w != null) { copy.w = Number(copy.w) * fac; }
            if (copy.w1 != null) { copy.w1 = Number(copy.w1) * fac; }
            if (copy.w2 != null) { copy.w2 = Number(copy.w2) * fac; }
            if (copy.P != null) { copy.P = Number(copy.P) * fac; }
            if (copy.p != null) { copy.p = Number(copy.p) * fac; }
            if (copy.M != null) { copy.M = Number(copy.M) * fac; }
            if (copy.q != null) { copy.q = Number(copy.q) * fac; }
            memLoads[mid].push(copy);
          });
        });
      }
      if (b.areaLoads) {
        Object.keys(b.areaLoads).forEach(function (aid) {
          var al = b.areaLoads[aid];
          if (!al) { return; }
          if (Array.isArray(al)) {
            if (!areaLoads[aid]) { areaLoads[aid] = []; }
            al.forEach(function (item) {
              var c2 = Object.assign({}, item);
              if (c2.q != null) { c2.q = Number(c2.q) * fac; }
              if (c2.qz != null) { c2.qz = Number(c2.qz) * fac; }
              if (c2.qx != null) { c2.qx = Number(c2.qx) * fac; }
              if (c2.qy != null) { c2.qy = Number(c2.qy) * fac; }
              areaLoads[aid].push(c2);
            });
          } else if (typeof al === "object") {
            if (!areaLoads[aid]) { areaLoads[aid] = { q: 0, qx: 0, qy: 0, qz: 0 }; }
            areaLoads[aid].q = (areaLoads[aid].q || 0) + (al.q || 0) * fac;
            areaLoads[aid].qx = (areaLoads[aid].qx || 0) + (al.qx || 0) * fac;
            areaLoads[aid].qy = (areaLoads[aid].qy || 0) + (al.qy || 0) * fac;
            areaLoads[aid].qz = (areaLoads[aid].qz || 0) + (al.qz || 0) * fac;
          }
        });
      }
    });
    return { nodeLoads: nodeLoads, memLoads: memLoads, areaLoads: areaLoads };
  }

  function hasAnyLoads(ld) {
    if (!ld) { return false; }
    return Object.keys(ld.nodeLoads || {}).length > 0 ||
           Object.keys(ld.memLoads || {}).length > 0 ||
           Object.keys(ld.areaLoads || {}).length > 0;
  }

  function pickAutoGravityCombo(combos, loadCaseStore) {
    var uls = (combos || []).filter(function (c) {
      return c && c.enabled !== false && (!c.category || c.category === "ULS" || c.category === "uls");
    });
    // 优先选纯竖向恒+活重力组合（无风无地震、恒载系数 >= 1.2）
    var best = null, bestScore = -1e9;
    uls.forEach(function (c) {
      var f = c.factors || {};
      var dF = Number(f.D || 0), lF = Number(f.L || 0);
      var hasLat = Math.abs(f.W || 0) > 1e-6 || Math.abs(f.WL || 0) > 1e-6 || Math.abs(f.WR || 0) > 1e-6 ||
                   Math.abs(f.EX || 0) > 1e-6 || Math.abs(f.EY || 0) > 1e-6 || Math.abs(f.Ex || 0) > 1e-6 || Math.abs(f.Ey || 0) > 1e-6;
      var score = dF * 2.0 + lF * 1.5 - (hasLat ? 3.0 : 0);
      if (score > bestScore) { bestScore = score; best = c; }
    });
    if (best) {
      return {
        key: "COMBO:" + best.id,
        label: best.name || best.id,
        factors: best.factors || {}
      };
    }
    var keys = Object.keys(loadCaseStore || {});
    if (keys.indexOf("D") >= 0) {
      var fac = { D: 1.3 };
      if (keys.indexOf("L") >= 0) { fac.L = 1.5; }
      return {
        key: keys.indexOf("L") >= 0 ? "AUTO_1.3D+1.5L" : "CASE:D",
        label: keys.indexOf("L") >= 0 ? "1.3D + 1.5L (自动)" : "恒载 D",
        factors: fac
      };
    }
    if (keys.length) {
      var f0 = {}; f0[keys[0]] = 1.0;
      return { key: "CASE:" + keys[0], label: keys[0], factors: f0 };
    }
    return null;
  }

  function resolveRefLoadSpecs(args, cfg) {
    // 1) 直接传入了显式参考荷载（headless / 单元测试）
    if (args.refLoads && hasAnyLoads(args.refLoads)) {
      return [{
        key: args.refCaseKey || "DIRECT",
        label: args.refCaseLabel || "指定参考荷载",
        loads: args.refLoads
      }];
    }
    if (hasAnyLoads({ nodeLoads: args.nodeLoads, memLoads: args.memLoads, areaLoads: args.areaLoads }) && !args.loadCaseStore) {
      return [{
        key: args.refCaseKey || "DIRECT",
        label: args.refCaseLabel || "当前模型荷载",
        loads: { nodeLoads: args.nodeLoads || {}, memLoads: args.memLoads || {}, areaLoads: args.areaLoads || {} }
      }];
    }

    var rawStore = args.loadCaseStore || {};
    var store = {};
    var lcMod = global.FrameLoadCases;
    var swOpts = {
      autoSelfWeight: !!args.autoSelfWeight,
      autoSlabSelfWeight: !!args.autoSlabSelfWeight,
      dim: args.dim
    };
    var caseKeys = Object.keys(rawStore);
    if ((swOpts.autoSelfWeight || swOpts.autoSlabSelfWeight) && caseKeys.indexOf("D") < 0) {
      caseKeys.push("D");
    }
    caseKeys.forEach(function (cid) {
      var bucket = rawStore[cid] || { nodeLoads: {}, memLoads: {}, areaLoads: {} };
      if (lcMod && typeof lcMod.distributeFreeSlabsToBucket === "function" && args.model) {
        bucket = lcMod.distributeFreeSlabsToBucket(bucket, cid, args.model, args.areaMat, args.areaSec, swOpts);
      }
      if (cid === "D" && (swOpts.autoSelfWeight || swOpts.autoSlabSelfWeight) && lcMod && typeof lcMod.applySelfWeightToBucket === "function" && args.model) {
        bucket = lcMod.applySelfWeightToBucket(bucket, args.model, args.memMat, args.memSec, args.areaMat, args.areaSec, swOpts);
      }
      store[cid] = bucket;
    });
    var combos = Array.isArray(args.combos) ? args.combos : [];

    // 2) 多 ULS 组合批量扫描模式
    if (cfg.refMode === "all_uls" && combos.length > 0) {
      var ulsList = combos.filter(function (c) {
        return c && c.enabled !== false && (!c.category || c.category === "ULS" || c.category === "uls");
      });
      if (ulsList.length > 0) {
        return ulsList.map(function (c) {
          return {
            key: "COMBO:" + c.id,
            label: c.name || c.id,
            loads: mergeLoadsFromFactors(store, c.factors || {})
          };
        });
      }
    }

    // 3) 单参考组合 / 单工况模式
    var rk = cfg.refCaseKey || "AUTO_GRAVITY";
    if (rk.indexOf("COMBO:") === 0) {
      var cid = rk.slice(6);
      var found = combos.filter(function (c) { return c && c.id === cid; })[0];
      if (found) {
        return [{
          key: rk,
          label: found.name || found.id,
          loads: mergeLoadsFromFactors(store, found.factors || {})
        }];
      }
    } else if (rk.indexOf("CASE:") === 0) {
      var lcid = rk.slice(5);
      if (store[lcid]) {
        var f1 = {}; f1[lcid] = 1.0;
        return [{
          key: rk,
          label: "工况 " + lcid,
          loads: mergeLoadsFromFactors(store, f1)
        }];
      }
    }

    // 4) 自动选取重力控制组合
    var autoPick = pickAutoGravityCombo(combos, store);
    if (autoPick) {
      return [{
        key: autoPick.key,
        label: autoPick.label,
        loads: mergeLoadsFromFactors(store, autoPick.factors)
      }];
    }

    // 5) 兜底使用顶层 nodeLoads/memLoads/areaLoads
    return [{
      key: "DIRECT",
      label: "当前荷载",
      loads: { nodeLoads: args.nodeLoads || {}, memLoads: args.memLoads || {}, areaLoads: args.areaLoads || {} }
    }];
  }

  /* ================= 几何刚度阵 G = -Kg 组装 ================= */
  function assembleGeometricMatrix(sys, refAna, solverMod) {
    var utils = solverMod.utils || {};
    var SparseSym = utils.SparseSym;
    var beamKg2D = utils.beamKg2D;
    var beamKg3D = utils.beamKg3D;
    var condenseKgWithElastic = utils.condenseKgWithElastic;
    var matMul = utils.matMul;

    var is3D = !!sys.is3D;
    var ndof = sys.ndof;
    var G = new SparseSym(ndof);
    var refElems = (refAna && refAna.elems) || [];
    var sysElems = sys.elems || [];
    var anyComp = false, anyTens = false, maxCompN = 0;

    for (var i = 0; i < sysElems.length; i++) {
      var el = sysElems[i];
      var refEl = refElems[i];
      if (!refEl) { continue; }
      var N = Number(refEl.axial || 0);
      if (!isFinite(N) || Math.abs(N) < 1e-9) { continue; }
      if (N < 0) { anyComp = true; if (-N > maxCompN) { maxCompN = -N; } }
      else { anyTens = true; }

      // 注意符号：solver 中受压 N < 0，K_tot = K_e + K_g(N)，屈曲方程 K_e φ = λ (-K_g(N)) φ
      // 故 G = -K_g(N) = K_g(-N)，使受压杆在 G 中贡献正定弯曲刚度
      var gLoc = is3D ? beamKg3D(-N, el.Lsub) : beamKg2D(-N, el.Lsub);
      if (el.relDofs && el.relDofs.length && el.klRaw) {
        gLoc = condenseKgWithElastic(el.klRaw, gLoc, el.relDofs);
      }
      var gGlob, map;
      if (is3D) {
        gGlob = matMul(matMul(el.Rt, gLoc), el.R);
        map = [
          6 * el.a, 6 * el.a + 1, 6 * el.a + 2, 6 * el.a + 3, 6 * el.a + 4, 6 * el.a + 5,
          6 * el.b, 6 * el.b + 1, 6 * el.b + 2, 6 * el.b + 3, 6 * el.b + 4, 6 * el.b + 5
        ];
      } else {
        gGlob = matMul(matMul(el.Tt, gLoc), el.T);
        map = [
          3 * el.a, 3 * el.a + 1, 3 * el.a + 2,
          3 * el.b, 3 * el.b + 1, 3 * el.b + 2
        ];
      }
      G.addBlock(map, gGlob);
    }

    return { G: G, anyComp: anyComp, anyTens: anyTens, maxCompN: maxCompN };
  }

  /* ================= Ke-内积子空间迭代 + 正向谱移位滤波 ================= */
  function solveBucklingSubspace(sys, fac, Gsp, nModesReq, onProgress) {
    var free = sys.free || [];
    var nf = free.length;
    var ndof = sys.ndof;
    var Ksp = sys.Ksp;
    if (nf <= 0) { return { ok: false, error: "无自由度可进行屈曲分析" }; }
    var kTarget = Math.min(nModesReq, nf);
    var q = Math.min(Math.max(2 * kTarget + 6, 14), nf);

    var bufFull = new Float64Array(ndof);
    function mulSparseFree(Msp, xFree) {
      bufFull.fill(0);
      for (var i = 0; i < nf; i++) { bufFull[free[i]] = xFree[i]; }
      var yFull = Msp.matVec(bufFull);
      var out = new Float64Array(nf);
      for (var j = 0; j < nf; j++) { out[j] = yFull[free[j]]; }
      return out;
    }
    function dot(a, b) {
      var s = 0;
      for (var i = 0; i < nf; i++) { s += a[i] * b[i]; }
      return s;
    }
    function seedVector(idx) {
      var v = new Float64Array(nf);
      for (var i = 0; i < nf; i++) {
        // 确定性伪随机分布，保证多次求解完全可复现
        v[i] = Math.sin((i + 1) * (idx + 1.37) * 1.13 + idx * 0.71) + 0.35 * Math.cos((i + 2) * (idx + 0.53) * 0.67);
      }
      return v;
    }
    function orthoKe(vecs) {
      var basis = [];
      var kBasis = [];
      for (var j = 0; j < vecs.length; j++) {
        var v = new Float64Array(vecs[j]);
        // 两遍改良 Gram-Schmidt（Ke 内积）保证数值正交性
        for (var pass = 0; pass < 2; pass++) {
          for (var i = 0; i < basis.length; i++) {
            var proj = dot(v, kBasis[i]);
            var bi = basis[i];
            for (var r = 0; r < nf; r++) { v[r] -= proj * bi[r]; }
          }
        }
        var Kv = mulSparseFree(Ksp, v);
        var n2 = dot(v, Kv);
        if (!(n2 > 1e-24)) {
          // 向量退化时补入新随机种子
          v = seedVector(j + 131 + basis.length * 17);
          for (var i2 = 0; i2 < basis.length; i2++) {
            var p2 = dot(v, kBasis[i2]);
            var b2 = basis[i2];
            for (var r2 = 0; r2 < nf; r2++) { v[r2] -= p2 * b2[r2]; }
          }
          Kv = mulSparseFree(Ksp, v);
          n2 = dot(v, Kv);
        }
        if (n2 > 1e-24) {
          var invN = 1.0 / Math.sqrt(n2);
          for (var r3 = 0; r3 < nf; r3++) { v[r3] *= invN; Kv[r3] *= invN; }
          basis.push(v);
          kBasis.push(Kv);
        }
      }
      return { basis: basis, kBasis: kBasis };
    }

    // 初始化子空间：若 q === nf（中小模型），用标准基直接覆盖全空间，1 步即得精确全谱！
    var X = [];
    if (q === nf) {
      for (var c0 = 0; c0 < q; c0++) {
        var e = new Float64Array(nf);
        e[c0] = 1.0;
        X.push(e);
      }
    } else {
      for (var c1 = 0; c1 < q; c1++) { X.push(seedVector(c1)); }
    }
    X = orthoKe(X).basis;
    q = X.length;

    var maxIter = (q === nf) ? 1 : 80;
    var shift = 0;
    var prevPos = null;
    var bestPosModes = [];

    for (var it = 0; it < maxIter; it++) {
      if (onProgress && (it % 4 === 0)) {
        onProgress(25 + Math.round(50 * it / maxIter), "子空间迭代求解屈曲特征值 (" + (it + 1) + "/" + maxIter + ")...");
      }
      var Phi;
      if (q === nf) {
        Phi = X;
      } else {
        var Y = new Array(q);
        for (var j = 0; j < q; j++) {
          var gx = mulSparseFree(Gsp, X[j]);
          var ay = fac.solveFree(gx);
          if (shift > 0) {
            var shifted = new Float64Array(nf);
            for (var r = 0; r < nf; r++) { shifted[r] = ay[r] + shift * X[j][r]; }
            Y[j] = shifted;
          } else {
            Y[j] = ay;
          }
        }
        Phi = orthoKe(Y).basis;
      }

      var m = Phi.length;
      var GPhi = new Array(m);
      for (var j2 = 0; j2 < m; j2++) { GPhi[j2] = mulSparseFree(Gsp, Phi[j2]); }
      var Gbar = new Array(m);
      for (var r2 = 0; r2 < m; r2++) {
        Gbar[r2] = new Float64Array(m);
        for (var c2 = 0; c2 <= r2; c2++) {
          var val = dot(Phi[r2], GPhi[c2]);
          Gbar[r2][c2] = val;
          Gbar[c2][r2] = val;
        }
      }

      var eig = jacobiEigenSymmetric(Gbar); // 降序：μ_0 >= μ_1 >= ...
      var nextX = new Array(m);
      var posModes = [];
      var minEig = eig.values[m - 1];

      for (var j3 = 0; j3 < m; j3++) {
        var z = eig.vectors[j3];
        var vec = new Float64Array(nf);
        for (var p2 = 0; p2 < m; p2++) {
          var zp = z[p2];
          if (Math.abs(zp) < 1e-16) { continue; }
          var pp = Phi[p2];
          for (var rr = 0; rr < nf; rr++) { vec[rr] += zp * pp[rr]; }
        }
        nextX[j3] = vec;
        var mu = eig.values[j3];
        if (mu > 1e-10 && isFinite(mu)) {
          posModes.push({ mu: mu, lambdaCr: 1.0 / mu, vecFree: vec });
        }
      }

      X = nextX;
      bestPosModes = posModes;

      // 若 q === nf，1 步已精确收敛
      if (q === nf) { break; }

      // 若存在显著负特征值压制正特征值，自动启用正向谱移位重启
      if (shift === 0 && it >= 6 && minEig < -1e-9) {
        var lastNeededMu = posModes.length >= kTarget ? posModes[kTarget - 1].mu : 0;
        if (posModes.length < kTarget || Math.abs(minEig) > 0.85 * Math.max(lastNeededMu, 1e-12)) {
          shift = 1.05 * Math.abs(minEig);
          prevPos = null;
          continue;
        }
      }

      // 收敛判定
      var nCheck = Math.min(kTarget, posModes.length);
      if (nCheck > 0 && prevPos && prevPos.length >= nCheck) {
        var maxRel = 0;
        for (var k3 = 0; k3 < nCheck; k3++) {
          var curL = posModes[k3].lambdaCr;
          var oldL = prevPos[k3];
          var rel = Math.abs(curL - oldL) / Math.max(1e-9, Math.abs(curL));
          if (rel > maxRel) { maxRel = rel; }
        }
        if (maxRel < 1e-5 && (posModes.length >= kTarget || it >= 25)) {
          break;
        }
      }
      prevPos = posModes.slice(0, nCheck).map(function (pm) { return pm.lambdaCr; });
    }

    if (!bestPosModes.length) {
      return { ok: false, error: "未找到正特征值屈曲模态（模型可能全员受拉或无有效轴压）" };
    }
    return {
      ok: true,
      modesRaw: bestPosModes.slice(0, kTarget),
      shiftUsed: shift
    };
  }

  /* ================= 局部伪模态识别与主导方向诊断 ================= */
  function analyzeModeDiagnostics(sys, phiFull, modeNumber, lambdaCr, localEnergyThresh, solverMod) {
    var is3D = !!sys.is3D;
    var st = sys.stride || (is3D ? 6 : 3);
    var allPts = is3D ? (sys.all3 || sys.all || []) : (sys.all || []);
    var nPts = allPts.length;
    var matVec = (solverMod && solverMod.utils && solverMod.utils.matVec) || function (M, v) {
      var o = new Array(M.length);
      for (var i = 0; i < M.length; i++) {
        var s = 0, row = M[i];
        for (var j = 0; j < v.length; j++) { s += row[j] * v[j]; }
        o[i] = s;
      }
      return o;
    };

    // 1. 归一化：按最大节点平动位移 = 1.0（纯转动模态时按最大转角 = 1.0）
    var maxTrans = 0, maxRot = 0, maxDispPtIdx = 0;
    for (var i = 0; i < nPts; i++) {
      var magT = is3D
        ? Math.hypot(phiFull[6 * i] || 0, phiFull[6 * i + 1] || 0, phiFull[6 * i + 2] || 0)
        : Math.hypot(phiFull[3 * i] || 0, phiFull[3 * i + 1] || 0);
      var magR = is3D
        ? Math.hypot(phiFull[6 * i + 3] || 0, phiFull[6 * i + 4] || 0, phiFull[6 * i + 5] || 0)
        : Math.abs(phiFull[3 * i + 2] || 0);
      if (magT > maxTrans) { maxTrans = magT; maxDispPtIdx = i; }
      if (magR > maxRot) { maxRot = magR; }
    }
    var normScale = maxTrans > 1e-12 ? (1.0 / maxTrans) : (maxRot > 1e-12 ? (1.0 / maxRot) : 1.0);
    var phiNorm = new Float64Array(phiFull.length);
    for (var d = 0; d < phiFull.length; d++) { phiNorm[d] = phiFull[d] * normScale; }

    // 映射最大位移对应原始节点 ID
    var maxDispNodeId = null;
    var idxMap = sys.idx || {};
    var nodeIds = Object.keys(idxMap);
    for (var ni = 0; ni < nodeIds.length; ni++) {
      if (idxMap[nodeIds[ni]] === maxDispPtIdx) { maxDispNodeId = Number(nodeIds[ni]); break; }
    }

    // 2. 按母杆件汇总模态应变能 E_m = 0.5 * u_loc^T * kl * u_loc
    var memEnergy = {};
    var totalEnergy = 0;
    (sys.elems || []).forEach(function (el) {
      var ue, ul;
      if (is3D) {
        ue = [
          phiNorm[6 * el.a], phiNorm[6 * el.a + 1], phiNorm[6 * el.a + 2],
          phiNorm[6 * el.a + 3], phiNorm[6 * el.a + 4], phiNorm[6 * el.a + 5],
          phiNorm[6 * el.b], phiNorm[6 * el.b + 1], phiNorm[6 * el.b + 2],
          phiNorm[6 * el.b + 3], phiNorm[6 * el.b + 4], phiNorm[6 * el.b + 5]
        ];
        ul = matVec(el.R, ue);
      } else {
        ue = [
          phiNorm[3 * el.a], phiNorm[3 * el.a + 1], phiNorm[3 * el.a + 2],
          phiNorm[3 * el.b], phiNorm[3 * el.b + 1], phiNorm[3 * el.b + 2]
        ];
        ul = matVec(el.T, ue);
      }
      var fl = matVec(el.kl, ul);
      var eSub = 0;
      for (var k = 0; k < ul.length; k++) { eSub += 0.5 * ul[k] * fl[k]; }
      eSub = Math.max(0, eSub);
      var mk = String(el.key != null ? el.key : (el.member && el.member.id != null ? el.member.id : "m"));
      memEnergy[mk] = (memEnergy[mk] || 0) + eSub;
      totalEnergy += eSub;
    });

    var memKeys = Object.keys(memEnergy);
    var nMembers = memKeys.length;
    var maxMemE = 0, domMemberKey = null;
    memKeys.forEach(function (mk) {
      if (memEnergy[mk] > maxMemE) { maxMemE = memEnergy[mk]; domMemberKey = mk; }
    });
    var energyConc = totalEnergy > 1e-18 ? (maxMemE / totalEnergy) : 1.0;
    var participating = 0;
    var memberEnergyRatio = {};
    memKeys.forEach(function (mk) {
      var r = totalEnergy > 1e-18 ? (memEnergy[mk] / totalEnergy) : 0;
      memberEnergyRatio[mk] = r;
      if (maxMemE > 1e-18 && memEnergy[mk] >= 0.10 * maxMemE) { participating++; }
    });

    // 多杆件结构（nMembers >= 4）时，若单杆应变能集中度超过阈值且有效参与杆数 <= 2，判定为局部模态
    var isLocal = (nMembers >= 4) && (energyConc > localEnergyThresh) && (participating <= 2);

    // 3. 主导变形方向（平动 X/Y/Z 与绕形心扭转）
    var sumUx2 = 0, sumUy2 = 0, sumUz2 = 0, sumTor2 = 0;
    var cx = 0, cy = 0;
    if (nPts > 0) {
      for (var i2 = 0; i2 < nPts; i2++) {
        cx += allPts[i2][0] || 0;
        cy += is3D ? (allPts[i2][1] || 0) : 0;
      }
      cx /= nPts; cy /= nPts;
    }
    var avgUx = 0, avgUy = 0;
    for (var i3 = 0; i3 < nPts; i3++) {
      var ux = phiNorm[st * i3] || 0;
      var uy = is3D ? (phiNorm[st * i3 + 1] || 0) : 0;
      var uz = is3D ? (phiNorm[st * i3 + 2] || 0) : (phiNorm[st * i3 + 1] || 0);
      sumUx2 += ux * ux;
      sumUy2 += uy * uy;
      sumUz2 += uz * uz;
      avgUx += ux;
      avgUy += uy;
    }
    if (nPts > 0) { avgUx /= nPts; avgUy /= nPts; }
    if (is3D && nPts > 2) {
      for (var i4 = 0; i4 < nPts; i4++) {
        var dx = (allPts[i4][0] || 0) - cx;
        var dy = (allPts[i4][1] || 0) - cy;
        var rad = Math.hypot(dx, dy);
        if (rad < 1e-6) { continue; }
        var dux = (phiNorm[6 * i4] || 0) - avgUx;
        var duy = (phiNorm[6 * i4 + 1] || 0) - avgUy;
        var tang = (-dy * dux + dx * duy) / rad;
        sumTor2 += tang * tang;
      }
    }

    var sumAll = sumUx2 + sumUy2 + sumUz2 + 1e-18;
    var rx = sumUx2 / sumAll, ry = sumUy2 / sumAll, rz = sumUz2 / sumAll;
    var rTor = is3D ? (sumTor2 / (sumUx2 + sumUy2 + 1e-18)) : 0;

    var domDir = "X平动";
    var dirAxis = "X";
    if (isLocal) {
      domDir = "局部";
      dirAxis = "LOCAL";
    } else if (is3D && rTor > 0.55 && (rx + ry) > 0.5 && Math.hypot(avgUx, avgUy) < 0.25) {
      domDir = "扭转";
      dirAxis = "T";
    } else if (is3D && ry >= rx && ry >= rz) {
      domDir = "Y平动";
      dirAxis = "Y";
    } else if (rz > rx && rz > ry && rz > 0.45) {
      domDir = "Z竖向";
      dirAxis = "Z";
    } else {
      domDir = "X平动";
      dirAxis = "X";
    }

    return {
      mode: modeNumber,
      lambdaCr: lambdaCr,
      isLocal: isLocal,
      energyConcentration: energyConc,
      participatingMembers: participating,
      totalMembers: nMembers,
      domDir: domDir,
      dirAxis: dirAxis,
      domMemberId: isLocal ? domMemberKey : null,
      maxDispNodeId: maxDispNodeId,
      dirRatios: { x: rx, y: ry, z: rz, torsion: rTor },
      memberEnergyMap: memberEnergyRatio,
      phiFull: phiNorm
    };
  }

  /* ================= 构造视口可读的屈曲模态 ana ================= */
  function buildBuckleModeAna(sys, modeObj, solverMod) {
    if (!sys || !modeObj || !modeObj.phiFull || !solverMod || typeof solverMod.recover !== "function") { return null; }
    // 计算结构特征尺寸，缩放到约 3% 特征尺寸（最小 0.04m，最大 0.5m）便于 2D/3D 视口清晰显示
    var pts = sys.is3D ? (sys.all3 || sys.all || []) : (sys.all || []);
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (sys.is3D) {
        if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
        if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
      } else {
        if (p[1] < minZ) minZ = p[1]; if (p[1] > maxZ) maxZ = p[1];
      }
    }
    var span = Math.max(maxX - minX, sys.is3D ? (maxY - minY) : 0, maxZ - minZ, 1.0);
    var visualAmp = clamp(span * 0.035, 0.04, 0.45);
    var uScaled = new Array(modeObj.phiFull.length);
    for (var d = 0; d < modeObj.phiFull.length; d++) { uScaled[d] = modeObj.phiFull[d] * visualAmp; }

    var ana = solverMod.recover(sys, uScaled);
    if (!ana) { return null; }
    ana.isModeShape = true;
    ana.isBucklingMode = true;
    ana.isSpectrum = false;
    ana.modeIndex = modeObj.mode;
    ana.bucklingLambda = modeObj.lambdaCr;
    ana.bucklingIsLocal = modeObj.isLocal;
    ana.bucklingDomDir = modeObj.domDir;
    ana.visualAmp = visualAmp;
    ana.memberEnergyMap = modeObj.memberEnergyMap;
    return ana;
  }

  function getModeAna(buckleRes, modeIdx) {
    if (!buckleRes || !buckleRes.ok || !Array.isArray(buckleRes.modes)) { return null; }
    var idx = Math.floor(Number(modeIdx));
    if (idx < 0 || idx >= buckleRes.modes.length) { return null; }
    if (Array.isArray(buckleRes.modeAnas) && buckleRes.modeAnas[idx]) {
      return buckleRes.modeAnas[idx];
    }
    return null;
  }

  /**
   * 构造按真实物理初始缺陷幅值 (±Δ0，如 H/250 或 L/300) 缩放的视口可读 ana，
   * 用于在 2D/3D 主视口直观查看「一致缺陷模态法」施加的整体初始几何缺陷（含真实 mm 位移标注）
   */
  function getImperfectionAna(buckleRes, modeIdx, ampMeters, sign) {
    var baseAna = getModeAna(buckleRes, modeIdx);
    if (!baseAna || !baseAna.u) { return null; }
    var sgn = (sign < 0) ? -1 : 1;
    var amp = (isFinite(ampMeters) && ampMeters > 0) ? Number(ampMeters) : 0.04;
    var baseAmp = (isFinite(baseAna.visualAmp) && baseAna.visualAmp > 1e-9) ? Number(baseAna.visualAmp) : null;
    if (!baseAmp) {
      var st = baseAna.is3D ? 6 : 3;
      var nPts = Math.floor(baseAna.u.length / st);
      var maxT = 0;
      for (var i = 0; i < nPts; i++) {
        var mag = baseAna.is3D
          ? Math.hypot(baseAna.u[6 * i] || 0, baseAna.u[6 * i + 1] || 0, baseAna.u[6 * i + 2] || 0)
          : Math.hypot(baseAna.u[3 * i] || 0, baseAna.u[3 * i + 1] || 0);
        if (mag > maxT) { maxT = mag; }
      }
      baseAmp = maxT > 1e-9 ? maxT : 0.1;
    }
    var ratio = (sgn * amp) / baseAmp;
    var uScaled = new Array(baseAna.u.length);
    for (var d = 0; d < baseAna.u.length; d++) {
      uScaled[d] = (baseAna.u[d] || 0) * ratio;
    }
    var scaledRes = baseAna.res ? Object.assign({}, baseAna.res, {
      maxDisp: amp * 1000,
      maxDispMm: amp * 1000,
      roof: isFinite(baseAna.res.roof) ? (baseAna.res.roof * ratio) : 0
    }) : undefined;
    var cloneAna = Object.assign({}, baseAna, {
      u: uScaled,
      maxDisp: amp,
      roof: isFinite(baseAna.roof) ? (baseAna.roof * ratio) : 0,
      res: scaledRes,
      isModeShape: false,
      isBucklingMode: true,
      isImperfectionShape: true,
      imperfectionAmp: amp,
      imperfectionSign: sgn
    });
    return cloneAna;
  }

  /* ================= 规范稳定区段判别 ================= */
  function classifyStabilityByLambda(lambdaCr) {
    if (!isFinite(lambdaCr) || lambdaCr <= 0) {
      return { zone: "invalid", label: "无效", advice: "无有效正向屈曲系数", color: "#ef4444" };
    }
    if (lambdaCr >= 10.0) {
      return {
        zone: "first_order",
        label: "λcr ≥ 10（一阶分析可行）",
        advice: "GB 50017 §5.1.6：二阶效应较小（θ_II ≈ " + (1 / lambdaCr).toFixed(3) + " ≤ 0.10），可采用一阶弹性分析或屈曲反算法；网壳亦满足 JGJ 7 弹性稳定 K ≥ 4.2。",
        color: "#16a34a"
      };
    }
    if (lambdaCr >= 4.0) {
      return {
        zone: "second_order",
        label: "4 ≤ λcr < 10（宜采用二阶弹性/直接法）",
        advice: "GB 50017 §5.1.6：二阶效应显著（θ_II ≈ " + (1 / lambdaCr).toFixed(3) + "），宜采用二阶弹性分析法或直接分析法（DAM-E）；若为空间网壳，需核对 JGJ 7 弹性稳定系数 K ≥ 4.2。",
        color: "#d97706"
      };
    }
    return {
      zone: "direct_or_stiffen",
      label: "λcr < 4（须直接分析法或加大抗侧刚度）",
      advice: "GB 50017 §5.1.6：结构偏柔（θ_II ≈ " + (1 / lambdaCr).toFixed(3) + " > 0.25），按规范须采用直接分析法或加强抗侧刚度；网壳不满足 JGJ 7 弹性稳定 K ≥ 4.2。",
      color: "#dc2626"
    };
  }

  /* ================= 单参考荷载求解封装 ================= */
  function solveSingleRefSpec(sys, fac, prep, refSpec, cfg, solverMod, onProgress, args) {
    args = args || {};
    var refAna = solverMod.solvePrepared(prep, refSpec.loads || {});
    if (!refAna || !refAna.ok) {
      return { ok: false, error: "参考荷载工况「" + refSpec.label + "」静力求解失败" };
    }
    var gPack = assembleGeometricMatrix(sys, refAna, solverMod);
    if (!gPack.anyComp) {
      return { ok: false, error: "参考工况「" + refSpec.label + "」下无受压杆件，不存在受压弹性屈曲模态" };
    }
    var nFreeAll = (sys.free || []).length;
    var is3DRun = !!sys.is3D;
    var numModesTarget = cfg.numModes;
    var autoExpanded = false;
    var min3DModes = (args.min3DModes != null) ? Number(args.min3DModes) : 12;
    if (is3DRun && args.autoExpand3D !== false && !args.strictNumModes && numModesTarget < min3DModes && nFreeAll > 2) {
      numModesTarget = Math.min(Math.max(numModesTarget, min3DModes), Math.min(24, nFreeAll - 1));
      autoExpanded = (numModesTarget > cfg.numModes);
    }
    var subRes = solveBucklingSubspace(sys, fac, gPack.G, numModesTarget, onProgress);
    if (!subRes.ok) { return subRes; }

    var free = sys.free || [];
    var ndof = sys.ndof;
    var modes = subRes.modesRaw.map(function (mr, idx) {
      var phiFull = new Float64Array(ndof);
      for (var i = 0; i < free.length; i++) { phiFull[free[i]] = mr.vecFree[i]; }
      return analyzeModeDiagnostics(sys, phiFull, idx + 1, mr.lambdaCr, cfg.localEnergyThresh, solverMod);
    });

    // 3D 下若前排全被局部伪模态占满，自动扩算至最多 24 阶以定位有效整体屈曲模态
    var globalModes = modes.filter(function (m) { return !m.isLocal; });
    if (is3DRun && args.autoExpand3D !== false && !args.strictNumModes &&
        globalModes.length === 0 && numModesTarget < 24 && nFreeAll > numModesTarget + 1) {
      var expandedTarget = Math.min(24, nFreeAll - 1);
      var subExp = solveBucklingSubspace(sys, fac, gPack.G, expandedTarget, onProgress);
      if (subExp && subExp.ok && subExp.modesRaw && subExp.modesRaw.length > modes.length) {
        numModesTarget = expandedTarget;
        autoExpanded = true;
        modes = subExp.modesRaw.map(function (mr, idx) {
          var phiFull2 = new Float64Array(ndof);
          for (var j = 0; j < free.length; j++) { phiFull2[free[j]] = mr.vecFree[j]; }
          return analyzeModeDiagnostics(sys, phiFull2, idx + 1, mr.lambdaCr, cfg.localEnergyThresh, solverMod);
        });
        globalModes = modes.filter(function (m) { return !m.isLocal; });
        subRes = subExp;
      }
    }
    var govMode = globalModes.length ? globalModes[0] : modes[0];
    var govByDir = { X: null, Y: null, Z: null, T: null };
    globalModes.forEach(function (gm) {
      if (gm.dirAxis === "X" && !govByDir.X) { govByDir.X = gm; }
      if (gm.dirAxis === "Y" && !govByDir.Y) { govByDir.Y = gm; }
      if (gm.dirAxis === "Z" && !govByDir.Z) { govByDir.Z = gm; }
      if (gm.dirAxis === "T" && !govByDir.T) { govByDir.T = gm; }
    });

    // 解析生效的控制模态列表：优先按主导方向覆盖（首个 X平动 / Y平动 / 扭转 / Z竖向），再按 λcr 升序补足
    var validSelected = (cfg.selectedModes || []).filter(function (mNo) {
      return mNo >= 1 && mNo <= modes.length;
    });
    if (!validSelected.length) {
      var picked = [];
      var pickSet = {};
      function addPick(mObj) {
        if (mObj && !pickSet[mObj.mode]) {
          pickSet[mObj.mode] = true;
          picked.push(mObj.mode);
        }
      }
      if (govMode) { addPick(govMode); }
      if (sys.is3D) {
        addPick(govByDir.X);
        addPick(govByDir.Y);
        addPick(govByDir.T);
        addPick(govByDir.Z);
      }
      var pool = globalModes.length ? globalModes : modes;
      for (var pi = 0; pi < pool.length && picked.length < (sys.is3D ? 4 : 3); pi++) {
        addPick(pool[pi]);
      }
      picked.sort(function (a, b) { return a - b; });
      validSelected = picked.slice(0, sys.is3D ? 4 : 3);
    }

    // 提取参考轴力映射（按母杆件取最大压力绝对值，供 effective_length.js 直接复用）
    var refAxialByMember = {};
    (refAna.elems || []).forEach(function (el) {
      var mk = String(el.key != null ? el.key : (el.member && el.member.id != null ? el.member.id : ""));
      if (!mk) { return; }
      var comp = -(el.axial || 0); // 正值表示受压
      if (refAxialByMember[mk] == null || comp > refAxialByMember[mk]) {
        refAxialByMember[mk] = comp;
      }
    });

    return {
      ok: true,
      refCaseKey: refSpec.key,
      refCaseLabel: refSpec.label,
      modes: modes,
      globalCount: globalModes.length,
      localCount: modes.length - globalModes.length,
      governingGlobalMode: govMode ? govMode.mode : 1,
      governingLambdaCr: govMode ? govMode.lambdaCr : null,
      governingByDir: {
        X: govByDir.X ? { mode: govByDir.X.mode, lambdaCr: govByDir.X.lambdaCr } : null,
        Y: govByDir.Y ? { mode: govByDir.Y.mode, lambdaCr: govByDir.Y.lambdaCr } : null,
        Z: govByDir.Z ? { mode: govByDir.Z.mode, lambdaCr: govByDir.Z.lambdaCr } : null,
        T: govByDir.T ? { mode: govByDir.T.mode, lambdaCr: govByDir.T.lambdaCr } : null
      },
      selectedModes: validSelected,
      refAxialByMember: refAxialByMember,
      shiftUsed: subRes.shiftUsed,
      numModesRequested: cfg.numModes,
      numModesSolved: modes.length,
      autoExpandedModes: autoExpanded
    };
  }

  /* ================= 主入口 FrameBuckling.run(args) ================= */
  function run(args) {
    args = args || {};
    var t0 = Date.now();
    var solverMod = args.solver || global.FrameSolver;
    if (!solverMod || typeof solverMod.assemble !== "function" || typeof solverMod.prepare !== "function") {
      return { ok: false, error: "缺少支持 assemble/prepare/recover 的 FrameSolver (solver.js)" };
    }
    var model = args.model;
    if (!model || !(model.members || []).length) {
      return { ok: false, error: "模型无杆件，无法执行特征值屈曲分析" };
    }

    var cfg = normalizeCfg(args.bucklingCfg || args.cfg);
    var onProgress = (typeof args.onProgress === "function") ? args.onProgress : null;
    if (onProgress) { onProgress(5, "准备弹性刚度矩阵与参考荷载..."); }

    // 屈曲精度保障：单根压杆若 NSUB=1 欧拉解会偏刚 ~21%，自动提升至 >=4（大模型 >=2）
    var nMembers = (model.members || []).length;
    var baseNSUB = args.NSUB != null ? Number(args.NSUB) : 1;
    var effNSUB = Math.max(baseNSUB, nMembers <= 300 ? 4 : 2);

    var baseAssembleCtx = {
      model: model,
      dim: args.dim,
      memMat: args.memMat,
      memSec: args.memSec,
      memStiff: args.memStiff,
      memReleases: args.memReleases,
      memEcc: args.memEcc,
      stiffMods: args.stiffMods,
      memMods: args.memMods,
      soilM: args.soilM,
      areaMat: args.areaMat,
      areaSec: args.areaSec,
      memDiv: args.memDiv,
      areaDiv: args.areaDiv,
      rigidDiaphragm: args.rigidDiaphragm,
      NSUB: effNSUB,
      AMESH: args.AMESH != null ? args.AMESH : 2,
      HMAX: args.HMAX != null ? Number(args.HMAX) : (args.AMESH != null ? 0 : 1.0),
      _needKsp: true
    };

    var sys = solverMod.assemble(baseAssembleCtx);
    if (!sys || !sys.Ksp) { return { ok: false, error: "弹性刚度矩阵组装失败" }; }
    if (onProgress) { onProgress(15, "分解稀疏弹性刚度矩阵 (Skyline LDL^T)..."); }
    var prep = solverMod.prepare(baseAssembleCtx);
    if (!prep || !prep.factor) { return { ok: false, error: "弹性刚度矩阵分解失败" }; }
    var fac = prep.factor;

    var refSpecs = resolveRefLoadSpecs(args, cfg);
    if (!refSpecs.length) { return { ok: false, error: "未找到有效的参考荷载工况或组合" }; }

    var bestRun = null;
    var comboScanSummary = null;

    if (refSpecs.length === 1) {
      bestRun = solveSingleRefSpec(sys, fac, prep, refSpecs[0], cfg, solverMod, onProgress, args);
      if (!bestRun.ok) { return bestRun; }
    } else {
      // 多 ULS 组合批量扫描：定位最小整体 λ_cr 控制组合
      comboScanSummary = [];
      for (var ci = 0; ci < refSpecs.length; ci++) {
        if (onProgress) {
          onProgress(20 + Math.round(60 * ci / refSpecs.length), "多组合屈曲扫描 (" + (ci + 1) + "/" + refSpecs.length + "): " + refSpecs[ci].label);
        }
        var cur = solveSingleRefSpec(sys, fac, prep, refSpecs[ci], cfg, solverMod, null, args);
        if (cur && cur.ok) {
          comboScanSummary.push({
            refCaseKey: cur.refCaseKey,
            refCaseLabel: cur.refCaseLabel,
            governingLambdaCr: cur.governingLambdaCr,
            governingGlobalMode: cur.governingGlobalMode,
            firstLambdaCr: cur.modes[0] ? cur.modes[0].lambdaCr : null,
            localCount: cur.localCount
          });
          if (!bestRun || (cur.governingLambdaCr < bestRun.governingLambdaCr)) {
            bestRun = cur;
          }
        }
      }
      if (!bestRun) {
        return { ok: false, error: "所有 ULS 组合均未能求得正向屈曲模态" };
      }
      comboScanSummary.sort(function (a, b) { return a.governingLambdaCr - b.governingLambdaCr; });
    }

    if (onProgress) { onProgress(85, "构建屈曲模态视口变形数据..."); }
    var modeAnas = bestRun.modes.map(function (mObj) {
      return buildBuckleModeAna(sys, mObj, solverMod);
    });

    // 提取节点原始坐标与自由度映射（供 second_order.js 一致缺陷模态法直接使用）
    var nodePhiMapByMode = bestRun.modes.map(function (mObj) {
      var map = {};
      var st = sys.stride || (sys.is3D ? 6 : 3);
      var idxM = sys.idx || {};
      Object.keys(idxM).forEach(function (nid) {
        var gi = idxM[nid];
        map[nid] = sys.is3D
          ? [mObj.phiFull[6 * gi] || 0, mObj.phiFull[6 * gi + 1] || 0, mObj.phiFull[6 * gi + 2] || 0]
          : [mObj.phiFull[3 * gi] || 0, 0, mObj.phiFull[3 * gi + 1] || 0];
      });
      return map;
    });

    var verdict = classifyStabilityByLambda(bestRun.governingLambdaCr);
    var hasShells = !!(sys.areaElems && sys.areaElems.length > 0);
    var elapsedMs = Date.now() - t0;
    if (onProgress) { onProgress(100, "屈曲模态分析完成"); }

    return {
      ok: true,
      is3D: !!sys.is3D,
      cfg: cfg,
      effNSUB: effNSUB,
      refCaseKey: bestRun.refCaseKey,
      refCaseLabel: bestRun.refCaseLabel,
      nDofFree: (sys.free || []).length,
      nModes: bestRun.modes.length,
      numModesRequested: bestRun.numModesRequested || cfg.numModes,
      numModesSolved: bestRun.numModesSolved || bestRun.modes.length,
      autoExpandedModes: !!bestRun.autoExpandedModes,
      globalCount: bestRun.globalCount,
      localCount: bestRun.localCount,
      governingGlobalMode: bestRun.governingGlobalMode,
      governingLambdaCr: bestRun.governingLambdaCr,
      governingByDir: bestRun.governingByDir,
      selectedModes: bestRun.selectedModes,
      refAxialByMember: bestRun.refAxialByMember,
      verdict: verdict,
      hasShells: hasShells,
      shiftUsed: bestRun.shiftUsed,
      elapsedMs: elapsedMs,
      modes: bestRun.modes,
      modeAnas: modeAnas,
      nodePhiMapByMode: nodePhiMapByMode,
      comboScanSummary: comboScanSummary
    };
  }

  /* ================= 独立屈曲分析报告 HTML 渲染 ================= */
  function renderReportHtml(buckleRes, opts) {
    opts = opts || {};
    if (!buckleRes || !buckleRes.ok) {
      return '<div style="padding:18px;color:#dc2626">屈曲分析未完成：' + escHtml((buckleRes && buckleRes.error) || "无结果") + '</div>';
    }
    var vd = buckleRes.verdict || classifyStabilityByLambda(buckleRes.governingLambdaCr);
    var selSet = {};
    (buckleRes.selectedModes || []).forEach(function (m) { selSet[m] = true; });
    var interactive = !!opts.interactive;
    var h = [];

    h.push('<div class="bk-rep" style="font-family:system-ui,-apple-system,sans-serif;font-size:12.5px;line-height:1.55;color:#1e293b">');
    h.push('<div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:12px">');
    h.push('<div style="flex:1;min-width:140px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px">' +
      '<div style="font-size:11px;color:#64748b">最小整体屈曲系数 λcr</div>' +
      '<div style="font-size:20px;font-weight:700;color:' + vd.color + '">' + fx(buckleRes.governingLambdaCr, 3) + '</div>' +
      '<div style="font-size:11px;color:#475569">控制阶次：B' + buckleRes.governingGlobalMode + '（' + (buckleRes.is3D ? "3D 空间" : "2D 平面") + '）</div></div>');
    h.push('<div style="flex:1;min-width:140px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px">' +
      '<div style="font-size:11px;color:#64748b">参考荷载与规模</div>' +
      '<div style="font-size:14px;font-weight:600;margin-top:3px">' + escHtml(buckleRes.refCaseLabel) + '</div>' +
      '<div style="font-size:11px;color:#475569">自由度 ' + buckleRes.nDofFree + ' · ' + buckleRes.nModes + ' 阶 · ' + buckleRes.elapsedMs + ' ms</div></div>');
    h.push('<div style="flex:1;min-width:160px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px">' +
      '<div style="font-size:11px;color:#64748b">模态筛分统计</div>' +
      '<div style="font-size:14px;font-weight:600;margin-top:3px">整体 ' + buckleRes.globalCount + ' 阶 / 局部 ' + buckleRes.localCount + ' 阶</div>' +
      '<div style="font-size:11px;color:#475569">已选控制阶：' + (buckleRes.selectedModes || []).map(function (m) { return "B" + m; }).join(", ") + '</div></div>');
    h.push('</div>');

    h.push('<div style="padding:9px 12px;border-radius:6px;background:#f8fafc;border-left:4px solid ' + vd.color + ';margin-bottom:12px">' +
      '<b>规范稳定判别：</b><span style="color:' + vd.color + ';font-weight:600">' + escHtml(vd.label) + '</span><br>' +
      '<span style="color:#475569">' + escHtml(vd.advice) + '</span>' +
      (buckleRes.hasShells ? '<div style="margin-top:4px;font-size:11.5px;color:#b45309">注：模型含面/壳单元，当前屈曲计算计入壳体弹性面内约束刚度 Ke，未计入板壳自身面内应力局部屈曲 Kg,shell。</div>' : '') +
      '</div>');

    h.push('<h4 style="margin:10px 0 6px;font-size:13.5px">一、前 ' + buckleRes.nModes + ' 阶弹性屈曲模态汇总</h4>');
    h.push('<table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:12px">');
    h.push('<thead><tr style="background:#f1f5f9;border-bottom:1px solid #cbd5e1">' +
      (interactive ? '<th style="padding:6px;text-align:center">用于设计</th>' : '') +
      '<th style="padding:6px;text-align:center">阶号</th>' +
      '<th style="padding:6px;text-align:right">临界系数 λcr</th>' +
      '<th style="padding:6px;text-align:right">等效 θ_II (1/λcr)</th>' +
      '<th style="padding:6px;text-align:center">模态类型</th>' +
      '<th style="padding:6px;text-align:center">主导方向</th>' +
      '<th style="padding:6px;text-align:right">单杆能量占比</th>' +
      '<th style="padding:6px;text-align:center">参与杆数</th>' +
      (interactive ? '<th style="padding:6px;text-align:center">视口预览</th>' : '') +
      '</tr></thead><tbody>');

    buckleRes.modes.forEach(function (m) {
      var isSel = !!selSet[m.mode];
      var typeBadge = m.isLocal
        ? '<span style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;font-size:11px">⚠ 局部' + (m.domMemberId ? ('(#' + escHtml(m.domMemberId) + ')') : '') + '</span>'
        : '<span style="background:#dcfce7;color:#166534;padding:2px 6px;border-radius:4px;font-size:11px">整体</span>';
      h.push('<tr style="border-bottom:1px solid #e2e8f0' + (m.isLocal ? ';background:#fffbeb' : '') + '">');
      if (interactive) {
        h.push('<td style="padding:5px 6px;text-align:center"><input type="checkbox" class="bk-mode-sel" data-bk-mode="' + m.mode + '"' + (isSel ? ' checked' : '') + ' /></td>');
      }
      h.push('<td style="padding:5px 6px;text-align:center;font-weight:600">B' + m.mode + '</td>');
      h.push('<td style="padding:5px 6px;text-align:right;font-weight:600">' + fx(m.lambdaCr, 3) + '</td>');
      h.push('<td style="padding:5px 6px;text-align:right">' + fx(1 / Math.max(m.lambdaCr, 1e-9), 4) + '</td>');
      h.push('<td style="padding:5px 6px;text-align:center">' + typeBadge + '</td>');
      h.push('<td style="padding:5px 6px;text-align:center">' + escHtml(m.domDir) + '</td>');
      h.push('<td style="padding:5px 6px;text-align:right">' + fx(m.energyConcentration * 100, 1) + '%</td>');
      h.push('<td style="padding:5px 6px;text-align:center">' + m.participatingMembers + ' / ' + m.totalMembers + '</td>');
      if (interactive) {
        h.push('<td style="padding:5px 6px;text-align:center"><button type="button" class="ibtn bk-preview-btn" data-bk-preview="' + m.mode + '">👁 预览</button></td>');
      }
      h.push('</tr>');
    });
    h.push('</tbody></table>');

    if (Array.isArray(buckleRes.comboScanSummary) && buckleRes.comboScanSummary.length > 1) {
      h.push('<h4 style="margin:10px 0 6px;font-size:13.5px">二、多 ULS 组合屈曲扫描对比（按最小整体 λcr 升序）</h4>');
      h.push('<table style="width:100%;border-collapse:collapse;font-size:12px;margin-bottom:12px"><thead><tr style="background:#f1f5f9;border-bottom:1px solid #cbd5e1">' +
        '<th style="padding:6px;text-align:left">荷载组合</th><th style="padding:6px;text-align:right">最小整体 λcr</th><th style="padding:6px;text-align:center">控制阶</th><th style="padding:6px;text-align:right">第1阶 λcr</th><th style="padding:6px;text-align:center">跳过局部阶数</th></tr></thead><tbody>');
      buckleRes.comboScanSummary.forEach(function (cs, idx) {
        h.push('<tr style="border-bottom:1px solid #e2e8f0' + (idx === 0 ? ';background:#fef2f2;font-weight:600' : '') + '">' +
          '<td style="padding:5px 6px">' + escHtml(cs.refCaseLabel) + (idx === 0 ? ' (控制)' : '') + '</td>' +
          '<td style="padding:5px 6px;text-align:right">' + fx(cs.governingLambdaCr, 3) + '</td>' +
          '<td style="padding:5px 6px;text-align:center">B' + cs.governingGlobalMode + '</td>' +
          '<td style="padding:5px 6px;text-align:right">' + fx(cs.firstLambdaCr, 3) + '</td>' +
          '<td style="padding:5px 6px;text-align:center">' + cs.localCount + '</td></tr>');
      });
      h.push('</tbody></table>');
    }

    if (opts.osCompareHtml) {
      h.push(opts.osCompareHtml);
    }
    h.push('</div>');
    return h.join("");
  }

  var api = {
    DEFAULT_CFG: DEFAULT_CFG,
    normalizeCfg: normalizeCfg,
    run: run,
    getModeAna: getModeAna,
    getImperfectionAna: getImperfectionAna,
    classifyStabilityByLambda: classifyStabilityByLambda,
    renderReportHtml: renderReportHtml
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameBuckling = api;
})(typeof window !== "undefined" ? window : globalThis);
