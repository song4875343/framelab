/* FrameLab 内置求解器（独立模块）
 * ------------------------------------------------------------------
 * 本文件是从 index.html 拆出的自编求解器：二维平面框架 / 平面 / 壳
 * （膜）线弹性直接刚度法，Timoshenko 梁 + Q4/CST 面单元，零 DOM 依赖，
 * 可被 index.html、Node 脚本或其他页面复用。
 *
 * 接口
 *   FrameSolver.version            字符串版本号
 *   FrameSolver.solve(ctx)         执行一次线弹性分析，返回 ana 结果对象
 *   FrameSolver.info()             返回模块能力说明（含单位约定与局限）
 *
 * ctx（分析上下文，纯数据对象）字段【2D 平面统一为 X-Z，Y 为面外方向】：
 *   model     { nodes:[{id,x,z,y?,bc:{ux,uz,ry}}], members:[{id,a,b,type}],
 *               areas:[{id,nodes:[ids],etype:"plane"|"shell"}], cuts:[...] }
 *   兼容旧数据：n.y（无 z 时）视为竖向；bc.uy→uz、bc.rz→ry；
 *   y（有 z 时）为面外坐标（2D 求解忽略，3D 判定用）。
 *   NSUB      杆件全局默认细分数（默认 1，解析计算跨内挠度与内力；可调 1~50 供非线性/细长柱二阶细化）
 *   AMESH     面全局默认细分 nx=ny（默认 2）
 *   memStiff  {mid:{EA,EI,GA}}        杆件刚度手动覆盖（优先）
 *   memMat    {mid:{label,E,nu}}      杆件材料（E 单位 kN/m^2）
 *   memSec    {mid:{type:"rect"|"circle"|"I",...}}  杆件截面（m）
 *   memLoads  {mid:[{type:"udl",q}|{type:"point",P,a}|{type:"trap",q1,q2,c,d}]}
 *             杆件荷载：局部 +z 为正（水平杆向上），a/c/d 为沿杆米数
 *   nodeLoads {nid:{fx,fz,my}}        节点荷载（整体坐标，kN / kN*m；兼容 fy→fz、mz→my）
 *   areaMat   {aid:{label,E,nu}}      面材料
 *   areaSec   {aid:{kind:"stress"|"strain"|"shell-thin"|"shell-thick",t}}
 *   areaLoads {aid:{qx,qz}}           面荷载（整体坐标，kN/m^2；兼容 qy→qz）
 *   memDiv    {mid:{n,lmax}}          杆件细分覆盖
 *   areaDiv   {aid:{nx,ny,hmax}}      面细分覆盖
 *   MATERIALS {label:{E,nu}}          材料库（可省略，用内置默认）
 *   DEF_STIFF {col|beam|user:{EA,EI,GA}}  缺省杆件刚度（可省略）
 *
 * 返回 ana（与原 index.html analyze() 完全同形）：
 *   { nodes, all, elems, u, ok, idx, byMember, areaElems, areaNodal,
 *     areaGrid, shellCuts, cutResults,
 *     res:{roof,maxDisp,maxM,maxV,maxN,maxVM,maxSX,nNode,nMember,nArea} }
 *   长度 m、力 kN、弯矩 kN*m、应力 kPa；位移 res.roof/maxDisp 单位 mm。
 * 注意：solve() 会像原实现一样回写 member.L/ux/uz/x1/z1（另附 uy/y1 别名兼容）。
 * 2D 自由度为 ux、uz、ry（ry 为面外 Y 轴弯曲，正向为 X-Z 视图逆时针，与旧 rz 同值改名）。
 * 面应力为 sx、sz、txz（兼容别名 sy、txy），膜内力 nx、nz、nxz（兼容 ny、nxy）。
 */
(function (global) {
  "use strict";

  var VERSION = "1.0.0";

  var BUILTIN_MATERIALS = {
    Q235: { E: 2.06e8, nu: 0.30 }, Q345: { E: 2.06e8, nu: 0.30 }, Q355: { E: 2.06e8, nu: 0.30 },
    C25: { E: 2.80e7, nu: 0.20 }, C30: { E: 3.00e7, nu: 0.20 }, C35: { E: 3.15e7, nu: 0.20 },
    C40: { E: 3.25e7, nu: 0.20 }, C45: { E: 3.35e7, nu: 0.20 }, C50: { E: 3.45e7, nu: 0.20 },
    AL6061: { E: 6.90e7, nu: 0.33 }, CUSTOM: { E: 2.06e8, nu: 0.30 }
  };
  var BUILTIN_DEF_STIFF = {
    col: { EA: 4.5e6, EI: 93750, GA: 1.0e9 },
    beam: { EA: 4.5e6, EI: 150000, GA: 1.0e9 },
    user: { EA: 4.5e6, EI: 150000, GA: 1.0e9 }
  };

  /* ---------------- 通用数学 ---------------- */
  function zeros(n, m) { var a = []; for (var i = 0; i < n; i++) { a.push(new Array(m).fill(0)); } return a; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function clampInt(v, lo, hi) { return Math.round(clamp(v, lo, hi)); }
  function matVec(M, v) { var o = []; for (var i = 0; i < M.length; i++) { var s = 0; for (var j = 0; j < v.length; j++) { s += M[i][j] * v[j]; } o.push(s); } return o; }
  function transpose(M) { var r = M.length, c = M[0].length, T = zeros(c, r); for (var i = 0; i < r; i++) { for (var j = 0; j < c; j++) { T[j][i] = M[i][j]; } } return T; }
  /* 列主元高斯消元（小规模/局部静态凝聚用） */
  function solveLin(A, b) {
    var n = b.length;
    if (n === 0) { return []; }
    var M = A.map(function (row, i) { return row.concat([b[i]]); });
    for (var col = 0; col < n; col++) {
      var piv = col;
      for (var r = col + 1; r < n; r++) { if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) { piv = r; } }
      var t = M[col]; M[col] = M[piv]; M[piv] = t;
      var d = M[col][col] || 1e-12;
      for (var r2 = col + 1; r2 < n; r2++) { var f = M[r2][col] / d; if (f === 0) { continue; } for (var c = col; c <= n; c++) { M[r2][c] -= f * M[col][c]; } }
    }
    var x = new Array(n).fill(0);
    for (var i = n - 1; i >= 0; i--) { var s = M[i][n]; for (var j = i + 1; j < n; j++) { s -= M[i][j] * x[j]; } x[i] = s / (M[i][i] || 1e-12); }
    return x;
  }

  /* ---------------- 稀疏对称矩阵 + 内部链静态凝聚 + RCM 带状 Skyline LDL^T ---------------- */

  function SparseSym(n) {
    this.n = n;
    this.diag = new Float64Array(n);
    this.rows = new Array(n);
    for (var i = 0; i < n; i++) { this.rows[i] = new Map(); }
  }
  SparseSym.prototype.add = function (i, j, v) {
    if (!v || Math.abs(v) < 1e-30) { return; }
    if (i === j) { this.diag[i] += v; return; }
    var row = this.rows[i];
    var prev = row.get(j);
    row.set(j, prev === undefined ? v : (prev + v));
  };
  SparseSym.prototype.addBlock = function (map, mat) {
    var m = map.length, r, c, ri, cj, v;
    for (r = 0; r < m; r++) {
      ri = map[r];
      var mRow = mat[r];
      var sRow = this.rows[ri];
      for (c = 0; c < m; c++) {
        v = mRow[c];
        if (!v || Math.abs(v) < 1e-30) { continue; }
        cj = map[c];
        if (ri === cj) { this.diag[ri] += v; }
        else {
          var prev = sRow.get(cj);
          sRow.set(cj, prev === undefined ? v : (prev + v));
        }
      }
    }
  };
  SparseSym.prototype.get = function (i, j) {
    if (i === j) { return this.diag[i]; }
    var v = this.rows[i].get(j);
    return v === undefined ? 0 : v;
  };
  SparseSym.prototype.rowDot = function (i, u) {
    var s = this.diag[i] * (u[i] || 0);
    this.rows[i].forEach(function (v, c) {
      var uc = u[c];
      if (uc) { s += v * uc; }
    });
    return s;
  };
  SparseSym.prototype.matVec = function (x) {
    var n = this.n, y = new Float64Array(n);
    for (var i = 0; i < n; i++) { y[i] = this.rowDot(i, x); }
    return y;
  };
  SparseSym.prototype.clone = function () {
    var cp = new SparseSym(this.n);
    cp.diag.set(this.diag);
    for (var i = 0; i < this.n; i++) {
      cp.rows[i] = new Map(this.rows[i]);
    }
    return cp;
  };

  // 小块 (m <= 6) 列主元 LU 分解，返回 null 表示近奇异（跳过凝聚，交由核心 Skyline 处理）
  function factorSmallLU(A, m, tiny) {
    var LU = new Float64Array(m * m);
    var piv = new Int32Array(m);
    for (var i = 0; i < m; i++) {
      piv[i] = i;
      for (var j = 0; j < m; j++) { LU[i * m + j] = A[i * m + j]; }
    }
    for (var k = 0; k < m; k++) {
      var p = k, best = Math.abs(LU[k * m + k]);
      for (var r = k + 1; r < m; r++) {
        var av = Math.abs(LU[r * m + k]);
        if (av > best) { best = av; p = r; }
      }
      if (best <= tiny || !isFinite(best)) { return null; }
      if (p !== k) {
        var tp = piv[k]; piv[k] = piv[p]; piv[p] = tp;
        for (var c = 0; c < m; c++) {
          var tmp = LU[k * m + c]; LU[k * m + c] = LU[p * m + c]; LU[p * m + c] = tmp;
        }
      }
      var diag = LU[k * m + k];
      for (var r2 = k + 1; r2 < m; r2++) {
        var f = LU[r2 * m + k] / diag;
        LU[r2 * m + k] = f;
        for (var c2 = k + 1; c2 < m; c2++) { LU[r2 * m + c2] -= f * LU[k * m + c2]; }
      }
    }
    return { m: m, LU: LU, piv: piv };
  }
  function solveSmallLU(fac, b, out) {
    var m = fac.m, LU = fac.LU, piv = fac.piv;
    var x = out || new Float64Array(m);
    for (var i = 0; i < m; i++) { x[i] = b[piv[i]]; }
    for (var i2 = 1; i2 < m; i2++) {
      var s = x[i2], row = i2 * m;
      for (var j = 0; j < i2; j++) { s -= LU[row + j] * x[j]; }
      x[i2] = s;
    }
    for (var i3 = m - 1; i3 >= 0; i3--) {
      var s2 = x[i3], row2 = i3 * m;
      for (var j2 = i3 + 1; j2 < m; j2++) { s2 -= LU[row2 + j2] * x[j2]; }
      x[i3] = s2 / LU[row2 + i3];
    }
    return x;
  }

  /* 精确稀疏对称分解：
   *   1) 自动静态凝聚所有度 <= 2 的自由节点（精确消除所有 NSUB 梁内部细分自由度，100% 代数等价）；
   *   2) 对剩余核心结构节点执行 RCM (Reverse Cuthill-McKee) 带宽优化重排；
   *   3) 对核心系统执行一维 Float64Array 对称 Skyline LDL^T 分解；
   * 返回对象支持 .solve(F_full) 与 .solveFree(rhs_free)，可被多静力工况与子空间迭代模态无限复用！ */
  var _solverEngine = "faer_wasm"; // "faer_wasm" (默认) | "js_skyline"
  var _shellFormulation = "allman_qm6"; // "allman_qm6" (默认，近 YJK NQ6*) | "mitc4" (对齐 OpenSees ShellMITC4)
  var _lastUsedEngine = null;
  var _factorCache = { key: null, fac: null };

  function setSolverEngine(eng) {
    if (eng === "faer_wasm" || eng === "js_skyline") {
      _solverEngine = eng;
    }
    return _solverEngine;
  }
  function getSolverEngine() { return _solverEngine; }
  function setShellFormulation(form) {
    var s = String(form || "allman_qm6").trim().toLowerCase();
    var next = (s === "mitc4") ? "mitc4" : "allman_qm6";
    if (next !== _shellFormulation) {
      _shellFormulation = next;
      clearFactorCache();
    }
    return _shellFormulation;
  }
  function getShellFormulation() { return _shellFormulation; }
  function setLastUsedEngine(eng) {
    if (eng === null || eng === "faer_wasm" || eng === "js_skyline" || eng === "js_skyline_fallback") {
      _lastUsedEngine = eng;
    }
    return _lastUsedEngine;
  }
  function getLastUsedEngine() { return _lastUsedEngine; }
  function clearFactorCache() {
    if (_factorCache.fac && typeof _factorCache.fac.dispose === "function") {
      try { _factorCache.fac.dispose(); } catch (_) {}
    }
    _factorCache.key = null;
    _factorCache.fac = null;
  }

  function computeStiffnessFingerprint(Ksp, free, stride, ndof, engKey) {
    var nf = free.length;
    var h1 = 2166136261 >>> 0;
    var h2 = 0x9e3779b9 >>> 0;
    var diagSum = 0, offSum = 0, nnzCount = 0;
    var step = nf > 4096 ? Math.floor(nf / 2048) : 1;
    for (var i = 0; i < nf; i++) {
      var dOrig = free[i];
      var dv = Ksp.diag[dOrig] || 0;
      diagSum += dv * ((i % 7) + 1);
      if (i % step === 0) {
        h1 = Math.imul(h1 ^ dOrig, 16777619) >>> 0;
        var rowM = Ksp.rows[dOrig];
        if (rowM) {
          nnzCount += rowM.size;
          rowM.forEach(function (v, c) {
            offSum += v * ((c % 11) + 1);
            h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
          });
        }
      }
    }
    return engKey + "|" + ndof + "|" + nf + "|" + stride + "|" + h1 + "|" + h2 + "|" + nnzCount + "|" + diagSum.toPrecision(12) + "|" + offSum.toPrecision(12);
  }

  function factorizeSparseSym(Ksp, free, stride, ndof, onProgress, _asyncOpts, _engineOverride, _noCache) {
    var nf = free.length;
    var reqEng = _engineOverride || _solverEngine;
    var wasmMod = global.FrameSolverWasm;
    var wantWasm = (reqEng === "faer_wasm") && wasmMod && typeof wasmMod.isReady === "function" && wasmMod.isReady() && nf > 60;
    var cacheEng = wantWasm ? "faer_wasm" : "js_skyline";

    // 步骤 2 优化：刚度指纹命中则直接复用已分解 factor（消除静力/反应谱重复分解与双份内存尖峰）
    var fpKey = (!_noCache && nf > 0) ? computeStiffnessFingerprint(Ksp, free, stride, ndof, cacheEng) : null;
    if (fpKey && _factorCache.key === fpKey && _factorCache.fac && !_factorCache.fac._disposed) {
      _lastUsedEngine = _factorCache.fac.engine || cacheEng;
      if (typeof onProgress === "function") { try { onProgress(1, nf, nf); } catch (_) {} }
      return _asyncOpts ? Promise.resolve(_factorCache.fac) : _factorCache.fac;
    }

    // 优先走 Rust faer WASM（AMD + 超节点稀疏 Cholesky）
    if (wantWasm) {
      if (typeof onProgress === "function") { try { onProgress(0.1, 0, nf); } catch (_) {} }
      var wFac = wasmMod.factorizeSparseSym(Ksp, free, stride, ndof);
      if (wFac) {
        if (typeof onProgress === "function") { try { onProgress(1, nf, nf); } catch (_) {} }
        if (!_noCache) {
          clearFactorCache();
          _factorCache.key = fpKey;
          _factorCache.fac = wFac;
        }
        _lastUsedEngine = "faer_wasm";
        return _asyncOpts ? Promise.resolve(wFac) : wFac;
      }
      // 若矩阵非正定/奇异或 WASM 分配失败，无缝回退到纯 JS Skyline LDL^T
    }
    if (nf === 0) {
      var emptyFac = {
        ndof: ndof, nf: 0, nCore: 0, nElim: 0, bandwidth: 0,
        solve: function () { return new Array(ndof).fill(0); },
        solveFree: function () { return new Float64Array(0); }
      };
      return _asyncOpts ? Promise.resolve(emptyFac) : emptyFac;
    }

    var dof2f = new Int32Array(ndof);
    dof2f.fill(-1);
    for (var fi = 0; fi < nf; fi++) { dof2f[free[fi]] = fi; }

    // 提取自由自由度子矩阵 A（对称稀疏 Map）并建立节点级邻接图
    var diagA = new Float64Array(nf);
    var rowsA = new Array(nf);
    var nodeDofsMap = new Map(); // geomNodeId -> [fi, ...]
    var maxDiagAll = 0;
    for (var fi2 = 0; fi2 < nf; fi2++) {
      var dOrig = free[fi2];
      var dVal = Ksp.diag[dOrig];
      diagA[fi2] = dVal;
      if (Math.abs(dVal) > maxDiagAll) { maxDiagAll = Math.abs(dVal); }
      rowsA[fi2] = new Map();
      var nid = Math.floor(dOrig / stride);
      var list = nodeDofsMap.get(nid);
      if (!list) { list = []; nodeDofsMap.set(nid, list); }
      list.push(fi2);
    }

    var nodeAdj = new Map();
    nodeDofsMap.forEach(function (_, nid) { nodeAdj.set(nid, new Set()); });
    for (var fi3 = 0; fi3 < nf; fi3++) {
      var dOrig3 = free[fi3];
      var n1 = Math.floor(dOrig3 / stride);
      var adj1 = nodeAdj.get(n1);
      var dstRow = rowsA[fi3];
      Ksp.rows[dOrig3].forEach(function (v, colOrig) {
        var fj = dof2f[colOrig];
        if (fj < 0 || fj === fi3) { return; }
        dstRow.set(fj, v);
        var n2 = Math.floor(colOrig / stride);
        if (n2 !== n1) { adj1.add(n2); }
      });
    }

    function getA(r, c) {
      if (r === c) { return diagA[r]; }
      var v = rowsA[r].get(c);
      return v === undefined ? 0 : v;
    }
    function addA(r, c, delta) {
      if (!delta || Math.abs(delta) < 1e-30) { return; }
      if (r === c) { diagA[r] += delta; return; }
      var rr = rowsA[r];
      var pv = rr.get(c);
      rr.set(c, pv === undefined ? delta : (pv + delta));
    }

    // 阶段 1：精确静态凝聚度 <= 2 的节点（消除全部 NSUB 杆件内部细分链节点）
    var elimStack = [];
    var eliminatedNodes = new Set();
    var eliminatedDofs = new Uint8Array(nf);
    var queue = [];
    var inQueue = new Set();
    nodeAdj.forEach(function (adj, nid) {
      if (adj.size <= 2) { queue.push(nid); inQueue.add(nid); }
    });
    var qHead = 0;
    while (qHead < queue.length) {
      var vNode = queue[qHead++];
      inQueue.delete(vNode);
      if (eliminatedNodes.has(vNode)) { continue; }
      var vAdj = nodeAdj.get(vNode);
      if (!vAdj || vAdj.size > 2) { continue; }
      var Dv = nodeDofsMap.get(vNode);
      var mv = Dv.length;
      if (mv === 0 || mv > 6) { continue; }

      var nbrs = Array.from(vAdj);
      var Dn = [];
      for (var ni = 0; ni < nbrs.length; ni++) {
        var nds = nodeDofsMap.get(nbrs[ni]);
        if (nds) { for (var k = 0; k < nds.length; k++) { Dn.push(nds[k]); } }
      }
      var mn = Dn.length;

      // 提取对称块 Avv (mv×mv) 与 Avn (mv×mn)
      var Avv = new Float64Array(mv * mv);
      var blockMax = 0;
      for (var p = 0; p < mv; p++) {
        var dp = Dv[p];
        var dDiag = Math.abs(diagA[dp]);
        if (dDiag > blockMax) { blockMax = dDiag; }
        Avv[p * mv + p] = diagA[dp];
        for (var q = p + 1; q < mv; q++) {
          var vpq = 0.5 * (getA(dp, Dv[q]) + getA(Dv[q], dp));
          Avv[p * mv + q] = vpq;
          Avv[q * mv + p] = vpq;
        }
      }
      var tinyBlock = Math.max(1e-18, blockMax * 1e-13);
      var luV = factorSmallLU(Avv, mv, tinyBlock);
      if (!luV) { continue; } // 近奇异块跳过凝聚，留给核心 Skyline 处理

      var W = mn > 0 ? new Float64Array(mv * mn) : null;
      if (mn > 0) {
        var Avn = new Float64Array(mv * mn);
        var colBuf = new Float64Array(mv);
        var solBuf = new Float64Array(mv);
        for (var q2 = 0; q2 < mn; q2++) {
          var dq = Dn[q2];
          for (var p2 = 0; p2 < mv; p2++) {
            var val = 0.5 * (getA(Dv[p2], dq) + getA(dq, Dv[p2]));
            Avn[p2 * mn + q2] = val;
            colBuf[p2] = val;
          }
          solveSmallLU(luV, colBuf, solBuf);
          for (var p3 = 0; p3 < mv; p3++) { W[p3 * mn + q2] = solBuf[p3]; }
        }
        // 更新邻居的 Schur 补：Ann -= Avn^T * W（严格对称）
        for (var r1 = 0; r1 < mn; r1++) {
          var dr1 = Dn[r1];
          for (var c1 = r1; c1 < mn; c1++) {
            var s = 0;
            for (var p4 = 0; p4 < mv; p4++) { s += Avn[p4 * mn + r1] * W[p4 * mn + c1]; }
            if (Math.abs(s) > 1e-30) {
              var dc1 = Dn[c1];
              addA(dr1, dc1, -s);
              if (dr1 !== dc1) { addA(dc1, dr1, -s); }
            }
          }
        }
      }

      // 从活动图与矩阵中移除 vNode
      for (var p5 = 0; p5 < mv; p5++) {
        var dp5 = Dv[p5];
        eliminatedDofs[dp5] = 1;
        rowsA[dp5].forEach(function (_, colF) { rowsA[colF].delete(dp5); });
        rowsA[dp5].clear();
      }
      eliminatedNodes.add(vNode);
      for (var ni2 = 0; ni2 < nbrs.length; ni2++) {
        var nb = nbrs[ni2];
        var nbAdj = nodeAdj.get(nb);
        if (nbAdj) { nbAdj.delete(vNode); }
      }
      if (nbrs.length === 2) {
        var aN = nbrs[0], bN = nbrs[1];
        if (aN !== bN) {
          nodeAdj.get(aN).add(bN);
          nodeAdj.get(bN).add(aN);
        }
      }
      for (var ni3 = 0; ni3 < nbrs.length; ni3++) {
        var nb2 = nbrs[ni3];
        var nbAdj2 = nodeAdj.get(nb2);
        if (nbAdj2 && nbAdj2.size <= 2 && !eliminatedNodes.has(nb2) && !inQueue.has(nb2)) {
          queue.push(nb2); inQueue.add(nb2);
        }
      }

      elimStack.push({ Dv: Dv, Dn: Dn, luV: luV, W: W });
    }

    // 阶段 2：对剩余核心结构节点执行 RCM 带宽重排
    var coreNodes = [];
    nodeDofsMap.forEach(function (_, nid) {
      if (!eliminatedNodes.has(nid)) { coreNodes.push(nid); }
    });
    var coreOrderNodes = [];
    if (coreNodes.length > 0) {
      var visited = new Set();
      function bfsLevels(startNode) {
        var seen = new Set([startNode]);
        var level = [startNode], lastLevel = level;
        while (level.length) {
          lastLevel = level;
          var next = [];
          for (var i = 0; i < level.length; i++) {
            var ad = nodeAdj.get(level[i]);
            if (!ad) { continue; }
            ad.forEach(function (nb) {
              if (!eliminatedNodes.has(nb) && !visited.has(nb) && !seen.has(nb)) {
                seen.add(nb); next.push(nb);
              }
            });
          }
          level = next;
        }
        return lastLevel;
      }
      for (var ci = 0; ci < coreNodes.length; ci++) {
        var seed = coreNodes[ci];
        if (visited.has(seed)) { continue; }
        // 2 步伪外围节点探测，获得极窄带宽
        var far1 = bfsLevels(seed);
        var start = far1[0], minDeg = Infinity;
        for (var f1 = 0; f1 < far1.length; f1++) {
          var dg = nodeAdj.get(far1[f1]).size;
          if (dg < minDeg) { minDeg = dg; start = far1[f1]; }
        }
        var far2 = bfsLevels(start);
        var start2 = far2[0], minDeg2 = Infinity;
        for (var f2 = 0; f2 < far2.length; f2++) {
          var dg2 = nodeAdj.get(far2[f2]).size;
          if (dg2 < minDeg2) { minDeg2 = dg2; start2 = far2[f2]; }
        }
        var compOrder = [];
        var qRcm = [start2];
        visited.add(start2);
        var qh = 0;
        while (qh < qRcm.length) {
          var cur = qRcm[qh++];
          compOrder.push(cur);
          var cands = [];
          nodeAdj.get(cur).forEach(function (nb) {
            if (!eliminatedNodes.has(nb) && !visited.has(nb)) { cands.push(nb); }
          });
          cands.sort(function (u, v) { return nodeAdj.get(u).size - nodeAdj.get(v).size; });
          for (var k2 = 0; k2 < cands.length; k2++) {
            visited.add(cands[k2]); qRcm.push(cands[k2]);
          }
        }
        for (var rv = compOrder.length - 1; rv >= 0; rv--) { coreOrderNodes.push(compOrder[rv]); }
      }
    }

    var coreDofs = [];
    for (var cn = 0; cn < coreOrderNodes.length; cn++) {
      var dList = nodeDofsMap.get(coreOrderNodes[cn]);
      for (var k3 = 0; k3 < dList.length; k3++) { coreDofs.push(dList[k3]); }
    }
    var nc = coreDofs.length;
    var f2core = new Int32Array(nf);
    f2core.fill(-1);
    for (var cIdx = 0; cIdx < nc; cIdx++) { f2core[coreDofs[cIdx]] = cIdx; }

    // 阶段 3：构建对称 Skyline (Profile) 一维 Float64Array 并执行就地 LDL^T 分解
    var firstCol = new Int32Array(nc);
    var rowPtr = new Int32Array(nc + 1);
    var maxBw = 0;
    for (var rS = 0; rS < nc; rS++) {
      var fRow = coreDofs[rS];
      var minC = rS;
      rowsA[fRow].forEach(function (_, fCol) {
        var cS = f2core[fCol];
        if (cS >= 0 && cS < minC) { minC = cS; }
      });
      firstCol[rS] = minC;
      var bw = rS - minC;
      if (bw > maxBw) { maxBw = bw; }
      rowPtr[rS + 1] = rowPtr[rS] + bw + 1;
    }
    var sky = new Float64Array(rowPtr[nc]);
    for (var rFill = 0; rFill < nc; rFill++) {
      var fRow2 = coreDofs[rFill];
      var base = rowPtr[rFill] - firstCol[rFill];
      sky[base + rFill] = diagA[fRow2];
      rowsA[fRow2].forEach(function (val, fCol2) {
        var cFill = f2core[fCol2];
        if (cFill >= 0 && cFill < rFill) { sky[base + cFill] = val; }
      });
    }
    // 步骤 1 优化：填充完 Skyline 后立刻释放中间 Map/Set，削减 V8 堆峰值内存
    rowsA = null;
    nodeAdj = null;
    nodeDofsMap = null;
    diagA = null;
    eliminatedNodes = null;
    eliminatedDofs = null;

    // 就地 Skyline LDL^T（对角存入 D，严格下三角存入 sky；v[k] = L[i,k]*D[k] 缓冲避免重复乘法）
    var D = new Float64Array(nc);
    var vScratch = new Float64Array(nc);
    var tinyGlobal = Math.max(1e-16, maxDiagAll * 1e-16);
    var lastProgMs = 0;
    function factorRow(iSky) {
      var fcI = firstCol[iSky];
      var baseI = rowPtr[iSky] - fcI;
      var aii = sky[baseI + iSky];
      var tinyRow = Math.max(tinyGlobal, Math.abs(aii) * 1e-14);
      var diagSum = aii;
      for (var jSky = fcI; jSky < iSky; jSky++) {
        var fcJ = firstCol[jSky];
        var baseJ = rowPtr[jSky] - fcJ;
        var kStart = fcI > fcJ ? fcI : fcJ;
        var sum = sky[baseI + jSky];
        for (var kSky = kStart; kSky < jSky; kSky++) {
          sum -= sky[baseJ + kSky] * vScratch[kSky];
        }
        vScratch[jSky] = sum; // = L[i, j] * D[j]
        var lij = sum / D[jSky];
        sky[baseI + jSky] = lij;
        diagSum -= lij * sum;
      }
      if (!isFinite(diagSum) || Math.abs(diagSum) < tinyRow) {
        diagSum = (diagSum >= 0 || !isFinite(diagSum)) ? tinyRow : -tinyRow;
      }
      D[iSky] = diagSum;
    }

    function reportFactorProgress(done) {
      if (typeof onProgress === "function" && nc > 0) {
        try { onProgress(done / nc, done, nc); } catch (eP) {}
      }
    }

    function buildFactorResult() {
      var engTag = (reqEng === "faer_wasm" && wantWasm) ? "js_skyline_fallback" : "js_skyline";
      var resObj = {
        ndof: ndof, nf: nf, nCore: nc, nElim: nf - nc, bandwidth: maxBw,
        engine: engTag,
        free: free, dof2f: dof2f,
        solve: solveFull,
        solveFree: solveFree,
        _disposed: false,
        dispose: function () {
          resObj._disposed = true;
          sky = null; D = null; firstCol = null; rowPtr = null;
        }
      };
      if (fpKey && !_noCache) {
        clearFactorCache();
        _factorCache.key = fpKey;
        _factorCache.fac = resObj;
      }
      _lastUsedEngine = engTag;
      return resObj;
    }

    if (_asyncOpts) {
      var chunkMs = Math.max(16, _asyncOpts.chunkMs || 45);
      var isCancelled = typeof _asyncOpts.isCancelled === "function" ? _asyncOpts.isCancelled : null;
      return new Promise(function (resolve, reject) {
        var iCur = 0;
        reportFactorProgress(0);
        function stepChunk() {
          if (isCancelled && isCancelled()) {
            var ce = new Error("已取消计算");
            ce.cancelled = true;
            reject(ce);
            return;
          }
          var tStart = Date.now();
          while (iCur < nc) {
            factorRow(iCur++);
            if ((iCur & 15) === 0 && (Date.now() - tStart) >= chunkMs) {
              break;
            }
          }
          reportFactorProgress(iCur);
          if (iCur < nc) {
            setTimeout(stepChunk, 0);
          } else {
            resolve(buildFactorResult());
          }
        }
        setTimeout(stepChunk, 0);
      });
    }

    if (typeof onProgress === "function" && nc > 0) {
      lastProgMs = Date.now();
      reportFactorProgress(0);
      for (var iSky = 0; iSky < nc; iSky++) {
        factorRow(iSky);
        if ((iSky & 31) === 31) {
          var nowP = Date.now();
          if (nowP - lastProgMs >= 100) {
            lastProgMs = nowP;
            reportFactorProgress(iSky + 1);
          }
        }
      }
      reportFactorProgress(nc);
    } else {
      for (var iSky0 = 0; iSky0 < nc; iSky0++) { factorRow(iSky0); }
    }

    // 复用求解器：给定自由自由度右端项 rhsFree (Float64Array[nf]) -> 返回解 Float64Array[nf]
    function solveFree(rhsIn) {
      var rhs = new Float64Array(nf);
      for (var i = 0; i < nf; i++) { rhs[i] = rhsIn[i] || 0; }

      // 1) 正向凝聚缩减：f_n' = f_n - W^T * f_v
      for (var e = 0; e < elimStack.length; e++) {
        var st = elimStack[e];
        var mnE = st.Dn.length;
        if (mnE === 0) { continue; }
        var mvE = st.Dv.length, WE = st.W;
        for (var q = 0; q < mnE; q++) {
          var acc = 0;
          for (var p = 0; p < mvE; p++) { acc += WE[p * mnE + q] * rhs[st.Dv[p]]; }
          rhs[st.Dn[q]] -= acc;
        }
      }

      // 2) 核心 Skyline LDL^T 前代 + 对角除 + 回代
      var sol = new Float64Array(nf);
      if (nc > 0) {
        var y = new Float64Array(nc);
        for (var i0 = 0; i0 < nc; i0++) { y[i0] = rhs[coreDofs[i0]]; }
        for (var i1 = 0; i1 < nc; i1++) {
          var fc1 = firstCol[i1], base1 = rowPtr[i1] - fc1, yi = y[i1];
          for (var k1 = fc1; k1 < i1; k1++) { yi -= sky[base1 + k1] * y[k1]; }
          y[i1] = yi;
        }
        for (var i2 = 0; i2 < nc; i2++) { y[i2] /= D[i2]; }
        for (var i3 = nc - 1; i3 >= 0; i3--) {
          var fc3 = firstCol[i3], base3 = rowPtr[i3] - fc3, xi = y[i3];
          for (var k3 = fc3; k3 < i3; k3++) { y[k3] -= sky[base3 + k3] * xi; }
        }
        for (var i4 = 0; i4 < nc; i4++) { sol[coreDofs[i4]] = y[i4]; }
      }

      // 3) 反向精确恢复被凝聚的内部节点：u_v = Avv^-1 * f_v - W * u_n
      var bBuf = new Float64Array(6);
      var uBuf = new Float64Array(6);
      for (var e2 = elimStack.length - 1; e2 >= 0; e2--) {
        var st2 = elimStack[e2];
        var mv2 = st2.Dv.length, mn2 = st2.Dn.length, W2 = st2.W;
        for (var p2 = 0; p2 < mv2; p2++) { bBuf[p2] = rhs[st2.Dv[p2]]; }
        solveSmallLU(st2.luV, bBuf, uBuf);
        for (var p3 = 0; p3 < mv2; p3++) {
          var uv = uBuf[p3];
          if (mn2 > 0) {
            var rowW = p3 * mn2;
            for (var q2 = 0; q2 < mn2; q2++) { uv -= W2[rowW + q2] * sol[st2.Dn[q2]]; }
          }
          sol[st2.Dv[p3]] = uv;
        }
      }
      return sol;
    }

    function solveFull(F_full) {
      var rhsFree = new Float64Array(nf);
      for (var i = 0; i < nf; i++) { rhsFree[i] = F_full[free[i]] || 0; }
      var solFree = solveFree(rhsFree);
      var uOut = new Array(ndof).fill(0);
      for (var i2 = 0; i2 < nf; i2++) { uOut[free[i2]] = solFree[i2]; }
      return uOut;
    }

    return buildFactorResult();
  }

  /* ---------------- 截面几何 ---------------- */
  var TAPER_MIN_SEG = 12;
  var TAPER_MIN_SUB_LEN = 0.25; // 极短变截面杆自动细分最小子段长度下限 (m)
  function isTaperedSec(sec) {
    if (!sec) { return false; }
    if (sec.type !== "I" && sec.type !== "rect" && sec.type !== "box") { return false; }
    var h0 = Number(sec.h), h1 = Number(sec.hEnd);
    if (isFinite(h0) && isFinite(h1) && h1 > 1e-6 && Math.abs(h1 - h0) > 1e-4) { return true; }
    var b0 = Number(sec.b), b1 = Number(sec.bEnd);
    if (isFinite(b0) && isFinite(b1) && b1 > 1e-6 && Math.abs(b1 - b0) > 1e-4) { return true; }
    return false;
  }
  function sectionAtT(sec, t) {
    if (!sec || !isTaperedSec(sec)) { return sec; }
    var tt = Math.max(0, Math.min(1, Number(t) || 0));
    var out = Object.assign({}, sec);
    if (isFinite(Number(sec.hEnd)) && Number(sec.hEnd) > 1e-6) {
      out.h = Number(sec.h) + (Number(sec.hEnd) - Number(sec.h)) * tt;
    }
    if (isFinite(Number(sec.bEnd)) && Number(sec.bEnd) > 1e-6) {
      out.b = Number(sec.b) + (Number(sec.bEnd) - Number(sec.b)) * tt;
    }
    delete out.hEnd;
    delete out.bEnd;
    delete out.I;
    delete out.Iz;
    delete out.Iy;
    delete out.A;
    delete out.As;
    delete out.J;
    return out;
  }
  function sectionProps(sec) {
    if (!sec) { return null; }
    if (sec.type === "rect") {
      var A = sec.b * sec.h;
      return { A: A, I: sec.b * Math.pow(sec.h, 3) / 12, As: 5 / 6 * A };
    }
    if (sec.type === "circle") {
      var d = sec.d, A2 = Math.PI * d * d / 4;
      return { A: A2, I: Math.PI * Math.pow(d, 4) / 64, As: 0.9 * A2 };
    }
    if (sec.type === "I") {
      var h = sec.h, b = sec.b, tw = sec.tw, tf = sec.tf;
      var A3 = 2 * b * tf + (h - 2 * tf) * tw;
      var I3 = (b * Math.pow(h, 3) - (b - tw) * Math.pow(h - 2 * tf, 3)) / 12;
      return { A: A3, I: I3, As: h * tw };
    }
    if (sec.type === "box") {
      var hb = sec.h, bb = sec.b, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      var Ab = bb * hb - bi * hi;
      var Ib = (bb * Math.pow(hb, 3) - bi * Math.pow(hi, 3)) / 12;
      return { A: Ab, I: Ib, As: 2 * hb * twb };
    }
    if (sec.type === "pipe") {
      var dp = sec.d, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      var Ap = Math.PI * (dp * dp - di * di) / 4;
      var Ip = Math.PI * (Math.pow(dp, 4) - Math.pow(di, 4)) / 64;
      return { A: Ap, I: Ip, As: 0.5 * Ap };
    }
    return null;
  }
  /* 3D 截面特性：双向抗弯 Iy/Iz + 抗扭 J + 双向有效抗剪面积 Asy/Asz（内置 3D Timoshenko 杆系用；Iz/Asy 与 2D 保持一致） */
  function sectionProps3D(sec) {
    if (!sec) { return null; }
    if (sec.type === "rect") {
      var b = sec.b, h = sec.h, A = b * h;
      var Iz = b * Math.pow(h, 3) / 12, Iy = h * Math.pow(b, 3) / 12;
      var mx = Math.max(b, h), mn = Math.min(b, h);
      var J = mx * Math.pow(mn, 3) * (1 / 3 - 0.21 * mn / mx);
      var AsR = 5 / 6 * A;
      return { A: A, Iy: Iy, Iz: Iz, J: J, As: AsR, Asy: AsR, Asz: AsR };
    }
    if (sec.type === "circle") {
      var d = sec.d, A2 = Math.PI * d * d / 4, I2 = Math.PI * Math.pow(d, 4) / 64;
      var AsC = 0.9 * A2;
      return { A: A2, Iy: I2, Iz: I2, J: 2 * I2, As: AsC, Asy: AsC, Asz: AsC };
    }
    if (sec.type === "I") {
      var h2 = sec.h, b2 = sec.b, tw = sec.tw, tf = sec.tf;
      var A3 = 2 * b2 * tf + (h2 - 2 * tf) * tw;
      var Iz3 = (b2 * Math.pow(h2, 3) - (b2 - tw) * Math.pow(h2 - 2 * tf, 3)) / 12;
      var Iy3 = (2 * tf * Math.pow(b2, 3) + (h2 - 2 * tf) * Math.pow(tw, 3)) / 12;
      var J3 = (2 * b2 * Math.pow(tf, 3) + (h2 - 2 * tf) * Math.pow(tw, 3)) / 3;
      var Asy3 = h2 * tw, Asz3 = (5 / 6) * (2 * b2 * tf);
      return { A: A3, Iy: Iy3, Iz: Iz3, J: J3, As: Asy3, Asy: Asy3, Asz: Asz3 };
    }
    if (sec.type === "box") {
      var hb2 = sec.h, bb2 = sec.b, twb2 = sec.tw || sec.t || 0.01, tfb2 = sec.tf || sec.t || twb2;
      var bi2 = Math.max(0, bb2 - 2 * twb2), hi2 = Math.max(0, hb2 - 2 * tfb2);
      var Ab2 = bb2 * hb2 - bi2 * hi2;
      var Izb = (bb2 * Math.pow(hb2, 3) - bi2 * Math.pow(hi2, 3)) / 12;
      var Iyb = (hb2 * Math.pow(bb2, 3) - hi2 * Math.pow(bi2, 3)) / 12;
      var bm2 = Math.max(1e-6, bb2 - twb2), hm2 = Math.max(1e-6, hb2 - tfb2);
      var Jb = (2 * twb2 * tfb2 * bm2 * bm2 * hm2 * hm2) / Math.max(bb2 * twb2 + hb2 * tfb2 - twb2 * twb2 - tfb2 * tfb2, 1e-12);
      var AsyB = 2 * hb2 * twb2, AszB = 2 * bb2 * tfb2;
      return { A: Ab2, Iy: Iyb, Iz: Izb, J: Jb, As: AsyB, Asy: AsyB, Asz: AszB };
    }
    if (sec.type === "pipe") {
      var dp2 = sec.d, tp2 = Math.min(sec.t || 0.008, dp2 * 0.49), di2 = Math.max(0, dp2 - 2 * tp2);
      var Ap2 = Math.PI * (dp2 * dp2 - di2 * di2) / 4;
      var Ip2 = Math.PI * (Math.pow(dp2, 4) - Math.pow(di2, 4)) / 64;
      var AsP = 0.5 * Ap2;
      return { A: Ap2, Iy: Ip2, Iz: Ip2, J: 2 * Ip2, As: AsP, Asy: AsP, Asz: AsP };
    }
    return null;
  }
  /* 3D 梁局部坐标架：非竖向杆 y 取“竖向平面内横向”（含整体 +Z 分量，向上为正，梁均布重力向下取负；
   * 竖向杆 y 取水平横向（风荷载方向）。注意：与 2D 局部 +y（面内）不同，3D 路径下
   * 杆件横向荷载一律按此局部 y 施加，xara 真 3D 导出采用同一坐标架以保证一致。 */
  function beamAxes3D(ax, ay, az, bx, by, bz) {
    var ex = bx - ax, ey = by - ay, ez = bz - az;
    var L = Math.hypot(ex, ey, ez) || 1;
    ex /= L; ey /= L; ez /= L;
    var yx, yy, yz;
    if (Math.abs(ez) <= 0.99) {
      var s = ex * 0 + ey * 0 + ez * 1;
      yx = 0 - s * ex; yy = 0 - s * ey; yz = 1 - s * ez;
    } else {
      var up = [0, 1, 0];
      if (Math.abs(ex * up[0] + ey * up[1] + ez * up[2]) > 0.99) { up = [1, 0, 0]; }
      yx = up[1] * ez - up[2] * ey; yy = up[2] * ex - up[0] * ez; yz = up[0] * ey - up[1] * ex;
      // 行业习惯统一：无论竖柱从下向上还是从上向下建模，局部 +y 始终指向整体 +X
      if (ez < 0) { yx = -yx; yy = -yy; yz = -yz; }
    }
    var yl = Math.hypot(yx, yy, yz) || 1;
    yx /= yl; yy /= yl; yz /= yl;
    var zx = ey * yz - ez * yy, zy = ez * yx - ex * yz, zz = ex * yy - ey * yx;
    return { x: [ex, ey, ez], y: [yx, yy, yz], z: [zx, zy, zz], L: L };
  }
  function rot12(ax3) {
    var R = zeros(12, 12), B = [ax3.x, ax3.y, ax3.z], r, c, k;
    for (k = 0; k < 4; k++) {
      for (r = 0; r < 3; r++) { for (c = 0; c < 3; c++) { R[3 * k + r][3 * k + c] = B[r][c]; } }
    }
    return R;
  }

  /* 杆端铰接释放静态凝聚（支持 2D 6x6 与 3D 12x12；精确保证释放端弯矩为 0 且无奇异） */
  function condenseLocalSystem(kl, pl, relDofs) {
    if (!relDofs || !relDofs.length) { return { kl: kl, pl: pl }; }
    var N = kl.length, isRel = {}, Kidx = [], Ridx = [], i, j, a, b;
    for (i = 0; i < relDofs.length; i++) {
      var d = relDofs[i];
      if (d >= 0 && d < N && !isRel[d]) { isRel[d] = true; Ridx.push(d); }
    }
    if (!Ridx.length) { return { kl: kl, pl: pl }; }
    for (i = 0; i < N; i++) { if (!isRel[i]) { Kidx.push(i); } }
    var nK = Kidx.length, nR = Ridx.length;
    var Krr = zeros(nR, nR);
    for (i = 0; i < nR; i++) { for (j = 0; j < nR; j++) { Krr[i][j] = kl[Ridx[i]][Ridx[j]]; } }
    // 检查 Krr 对角非奇异
    for (i = 0; i < nR; i++) { if (Math.abs(Krr[i][i]) < 1e-18) { return { kl: kl, pl: pl }; } }
    // 求解 Krr * X = Krk 与 Krr * y = pR
    var X = zeros(nR, nK);
    for (b = 0; b < nK; b++) {
      var rhs = new Array(nR);
      for (i = 0; i < nR; i++) { rhs[i] = kl[Ridx[i]][Kidx[b]]; }
      var col = solveLin(Krr, rhs);
      if (!col.every(isFinite)) { return { kl: kl, pl: pl }; }
      for (i = 0; i < nR; i++) { X[i][b] = col[i]; }
    }
    var pR = new Array(nR);
    for (i = 0; i < nR; i++) { pR[i] = pl ? (pl[Ridx[i]] || 0) : 0; }
    var y = pl ? solveLin(Krr, pR) : new Array(nR).fill(0);
    if (!y.every(isFinite)) { return { kl: kl, pl: pl }; }

    var klOut = zeros(N, N);
    var plOut = new Array(N).fill(0);
    for (a = 0; a < nK; a++) {
      var ka = Kidx[a];
      var ps = pl ? (pl[ka] || 0) : 0;
      for (i = 0; i < nR; i++) { ps -= kl[ka][Ridx[i]] * y[i]; }
      plOut[ka] = ps;
      for (b = 0; b < nK; b++) {
        var kb = Kidx[b], s = kl[ka][kb];
        for (i = 0; i < nR; i++) { s -= kl[ka][Ridx[i]] * X[i][b]; }
        klOut[ka][kb] = s;
      }
    }
    return { kl: klOut, pl: plOut, Ridx: Ridx, Kidx: Kidx, X: X, y: y };
  }

  /* 基于弹性刚度阵构造静态凝聚变换矩阵 Tc，对几何刚度阵做一致凝聚 Tc^T * Kg * Tc */
  function condenseKgWithElastic(klRaw, kgLoc, relDofs) {
    if (!relDofs || !relDofs.length || !klRaw || !kgLoc) { return kgLoc; }
    var cond = condenseLocalSystem(klRaw, null, relDofs);
    if (!cond || !cond.Ridx || !cond.Ridx.length || !cond.X) { return kgLoc; }
    var N = kgLoc.length, Ridx = cond.Ridx, Kidx = cond.Kidx, X = cond.X;
    var nR = Ridx.length, nK = Kidx.length;
    var Tc = zeros(N, N);
    var i, j, k;
    for (i = 0; i < nK; i++) { Tc[Kidx[i]][Kidx[i]] = 1; }
    for (i = 0; i < nR; i++) {
      for (j = 0; j < nK; j++) {
        Tc[Ridx[i]][Kidx[j]] = -X[i][j];
      }
    }
    var tmp = zeros(N, N);
    for (i = 0; i < N; i++) {
      for (j = 0; j < N; j++) {
        var s1 = 0;
        for (k = 0; k < N; k++) {
          if (Tc[k][j]) { s1 += kgLoc[i][k] * Tc[k][j]; }
        }
        tmp[i][j] = s1;
      }
    }
    var out = zeros(N, N);
    for (i = 0; i < N; i++) {
      for (j = 0; j < N; j++) {
        var s2 = 0;
        for (k = 0; k < N; k++) {
          if (Tc[k][i]) { s2 += Tc[k][i] * tmp[k][j]; }
        }
        out[i][j] = s2;
      }
    }
    return out;
  }

  /* 恢复杆端铰接释放后的真实单元局部端位移（供解析挠度曲线计算） */
  function recoverReleasedLocalDisp(ulNode, klRaw, plRaw, relDofs) {
    if (!relDofs || !relDofs.length || !klRaw) { return ulNode; }
    var cond = condenseLocalSystem(klRaw, plRaw || null, relDofs);
    if (!cond.Ridx || !cond.Ridx.length || !cond.X) { return ulNode; }
    var out = ulNode.slice();
    var nR = cond.Ridx.length, nK = cond.Kidx.length;
    for (var i = 0; i < nR; i++) {
      var val = cond.y ? (cond.y[i] || 0) : 0;
      for (var j = 0; j < nK; j++) {
        val -= cond.X[i][j] * (ulNode[cond.Kidx[j]] || 0);
      }
      out[cond.Ridx[i]] = val;
    }
    return out;
  }

  /* 固端梁精确格林函数（弯曲 + Timoshenko 剪切）：3点高斯积分对线分布/梯形/集中力达机器精度 */
  var GP3_G = [-0.7745966692414834, 0, 0.7745966692414834];
  var GW3_G = [0.5555555555555556, 0.8888888888888888, 0.5555555555555556];

  function clampedGreenDisp(x, s, L, EI, GA) {
    var v = 0;
    if (EI > 1e-12) {
      var L3 = L * L * L;
      if (x <= s) {
        var b = L - s;
        v += (x * x * b * b * (3 * s * L - (2 * s + L) * x)) / (6 * EI * L3);
      } else {
        var bx = L - x;
        v += (s * s * bx * bx * (3 * x * L - (2 * x + L) * s)) / (6 * EI * L3);
      }
    }
    if (GA > 1e-12) {
      v += (x <= s ? (x * (L - s)) : (s * (L - x))) / (GA * L);
      if (EI > 1e-12) {
        // 精确 Timoshenko 固端梁反对称弯矩重分布修正项（严格对称，满足 Maxwell 互等定理）
        var phi = 12 * EI / (GA * L * L);
        var xi = s / L, eta = x / L;
        v += (phi / (1 + phi)) * (L * L * L / (12 * EI)) * xi * (1 - xi) * (2 * xi - 1) * eta * (1 - eta) * (2 * eta - 1);
      }
    }
    return v;
  }

  function clampedParticularDisp(x, L, EI, GA, loads, xa) {
    if (!loads || !loads.length || !(L > 1e-12) || x <= 1e-12 || x >= L - 1e-12) { return 0; }
    var sum = 0, i, k;
    for (i = 0; i < loads.length; i++) {
      var ld = loads[i];
      if (!ld) { continue; }
      if (ld.type === "point") {
        var sP = (ld.a || 0) - xa;
        if (sP > 1e-9 && sP < L - 1e-9 && ld.P) {
          sum += ld.P * clampedGreenDisp(x, sP, L, EI, GA);
        }
      } else if (ld.type === "udl") {
        var q = ld.q || 0;
        if (!q) { continue; }
        if (EI > 1e-12) {
          var xm = L - x;
          sum += (q * x * x * xm * xm) / (24 * EI);
        }
        if (GA > 1e-12) {
          sum += (q * x * (L - x)) / (2 * GA);
        }
      } else if (ld.type === "trap") {
        var c0 = Math.max(ld.c || 0, xa), d0 = Math.min(ld.d || 0, xa + L);
        if (d0 <= c0 + 1e-12) { continue; }
        var s0 = c0 - xa, s1 = d0 - xa;
        var span = (ld.d - ld.c) || 1;
        var q1 = ld.q1 || 0, q2 = ld.q2 || 0;
        var segs = [];
        if (x <= s0) { segs.push([s0, s1]); }
        else if (x >= s1) { segs.push([s0, s1]); }
        else { segs.push([s0, x], [x, s1]); }
        for (var si = 0; si < segs.length; si++) {
          var aS = segs[si][0], bS = segs[si][1];
          if (bS <= aS + 1e-12) { continue; }
          var mid = 0.5 * (aS + bS), half = 0.5 * (bS - aS);
          for (k = 0; k < 3; k++) {
            var s = mid + half * GP3_G[k];
            var qVal = q1 + (q2 - q1) * ((xa + s) - ld.c) / span;
            if (qVal) { sum += qVal * clampedGreenDisp(x, s, L, EI, GA) * half * GW3_G[k]; }
          }
        }
      }
    }
    return sum;
  }

  /* 构造单杆内力采样站位（保留 N=12 均布基线，并自动注入集中力左右极限与梯形端点防削平尖峰） */
  function buildElemStations(el, memLoadsMap, baseN) {
    var N = baseN || 12, Ls = el.Lsub || 0, xa = el.xa || 0;
    var loads = (memLoadsMap && memLoadsMap[el.key]) || null;
    var hasExtra = false;
    var extra = [];
    if (loads && loads.length && Ls > 1e-9) {
      for (var i = 0; i < loads.length; i++) {
        var ld = loads[i];
        if (!ld) { continue; }
        if (ld.type === "point") {
          var tP = (ld.a || 0) - xa;
          if (tP > 1e-6 && tP < Ls - 1e-6) {
            extra.push(Math.max(0, tP - 1e-6), tP, Math.min(Ls, tP + 1e-6));
            hasExtra = true;
          }
        } else if (ld.type === "trap") {
          var tC = (ld.c || 0) - xa, tD = (ld.d || 0) - xa;
          if (tC > 1e-6 && tC < Ls - 1e-6) { extra.push(tC); hasExtra = true; }
          if (tD > 1e-6 && tD < Ls - 1e-6) { extra.push(tD); hasExtra = true; }
        }
      }
    }
    var ts = [];
    for (var k = 0; k <= N; k++) { ts.push(Ls * k / N); }
    if (!hasExtra) { return ts; }
    for (var j = 0; j < extra.length; j++) { ts.push(extra[j]); }
    ts.sort(function (a, b) { return a - b; });
    var out = [ts[0]];
    for (var m = 1; m < ts.length; m++) {
      if (ts[m] - out[out.length - 1] > 5e-7) { out.push(ts[m]); }
    }
    out[0] = 0;
    out[out.length - 1] = Ls;
    return out;
  }

  /* 精确解析求值单杆内任意局部位置 t (0..Lsub) 的整体位移 [dx, dy, dz]（2D 与 3D 统一） */
  function evalElemDisp(ana, el, t, overrideLoads) {
    if (!ana || !ana.u || !el) { return [0, 0, 0]; }
    var u = ana.u;
    var is3D = !!ana.is3D || (ana.all && ana.all.length && u.length >= ana.all.length * 6 - 1e-9);
    var L = el.Lsub || 0;
    if (!(L > 1e-12)) {
      if (is3D) { return [u[6 * el.a] || 0, u[6 * el.a + 1] || 0, u[6 * el.a + 2] || 0]; }
      return [u[3 * el.a] || 0, 0, u[3 * el.a + 1] || 0];
    }
    var x = Math.max(0, Math.min(L, t));
    var xi = x / L, xi2 = xi * xi, xi3 = xi2 * xi;
    var mLoadsMap = overrideLoads !== undefined ? overrideLoads : ana.memLoads;
    var loads = (mLoadsMap && mLoadsMap[el.key]) || null;

    if (!is3D) {
      var c, s, ul;
      if (el.T) {
        c = el.T[0][0]; s = el.T[0][1];
      } else {
        var pA2 = ana.all[el.a], pB2 = ana.all[el.b];
        var l2 = (pA2 && pB2) ? Math.hypot(pB2[0] - pA2[0], pB2[1] - pA2[1]) : L;
        c = (pA2 && pB2 && l2 > 1e-12) ? ((pB2[0] - pA2[0]) / l2) : 1;
        s = (pA2 && pB2 && l2 > 1e-12) ? ((pB2[1] - pA2[1]) / l2) : 0;
      }
      if (el.ulTrue && el.ulTrue.length >= 6) {
        ul = el.ulTrue;
      } else {
        var ue2 = [u[3 * el.a] || 0, u[3 * el.a + 1] || 0, u[3 * el.a + 2] || 0,
                   u[3 * el.b] || 0, u[3 * el.b + 1] || 0, u[3 * el.b + 2] || 0];
        if (el.T) {
          ul = matVec(el.T, ue2);
        } else {
          ul = [c * ue2[0] + s * ue2[1], -s * ue2[0] + c * ue2[1], ue2[2],
                c * ue2[3] + s * ue2[4], -s * ue2[3] + c * ue2[4], ue2[5]];
        }
      }
      var EI2 = el.eiUse || 0, GA2 = el.gaUse || 0;
      var phi = (GA2 > 1e-12 && EI2 > 1e-12) ? (12 * EI2 / (GA2 * L * L)) : 0;
      var d1 = 1 + phi;
      var N1 = (1 - 3 * xi2 + 2 * xi3 + (1 - xi) * phi) / d1;
      var N2 = L * (xi - 2 * xi2 + xi3 + 0.5 * (xi - xi2) * phi) / d1;
      var N3 = (3 * xi2 - 2 * xi3 + xi * phi) / d1;
      var N4 = L * (-xi2 + xi3 - 0.5 * (xi - xi2) * phi) / d1;
      var ux2 = (1 - xi) * ul[0] + xi * ul[3];
      var vy2 = N1 * ul[1] + N2 * ul[2] + N3 * ul[4] + N4 * ul[5];
      if (loads && loads.length && EI2 > 1e-12) {
        var sgn2 = (el.loadSign != null) ? el.loadSign : loadSign2D(c, s);
        vy2 += sgn2 * clampedParticularDisp(x, L, EI2, GA2, loads, el.xa || 0);
      }
      return [ux2 * c - vy2 * s, 0, ux2 * s + vy2 * c];
    }

    // 3D Timoshenko 双向形函数 + 跨内荷载固端解析特解（含弯剪变形）
    var ax = el.ax3;
    if (!ax) {
      var pA3 = (ana.all3 && ana.all3[el.a]) || (ana.all && ana.all[el.a] ? [ana.all[el.a][0], 0, ana.all[el.a][1]] : [0, 0, 0]);
      var pB3 = (ana.all3 && ana.all3[el.b]) || (ana.all && ana.all[el.b] ? [ana.all[el.b][0], 0, ana.all[el.b][1]] : [L, 0, 0]);
      ax = beamAxes3D(pA3[0], pA3[1], pA3[2], pB3[0], pB3[1], pB3[2]);
    }
    var ul3;
    if (el.ulTrue && el.ulTrue.length >= 12) {
      ul3 = el.ulTrue;
    } else {
      var ue3 = [
        u[6 * el.a] || 0, u[6 * el.a + 1] || 0, u[6 * el.a + 2] || 0,
        u[6 * el.a + 3] || 0, u[6 * el.a + 4] || 0, u[6 * el.a + 5] || 0,
        u[6 * el.b] || 0, u[6 * el.b + 1] || 0, u[6 * el.b + 2] || 0,
        u[6 * el.b + 3] || 0, u[6 * el.b + 4] || 0, u[6 * el.b + 5] || 0
      ];
      ul3 = el.R ? matVec(el.R, ue3) : matVec(rot12(ax), ue3);
    }
    var EIz = el.eizUse || 0, GAy = el.gayUse || 0;
    var EIy = el.eiyUse || 0, GAz = el.gazUse || 0;
    var phiY = (GAy > 1e-12 && EIz > 1e-12) ? (12 * EIz / (GAy * L * L)) : 0;
    var phiZ = (GAz > 1e-12 && EIy > 1e-12) ? (12 * EIy / (GAz * L * L)) : 0;
    var Ny = timoShapes(x, L, phiY);
    var Nz = timoShapes(x, L, phiZ);
    var ux3 = (1 - xi) * ul3[0] + xi * ul3[6];
    var vy3 = Ny[0] * ul3[1] + Ny[1] * ul3[5] + Ny[2] * ul3[7] + Ny[3] * ul3[11];
    var wz3 = Nz[0] * ul3[2] - Nz[1] * ul3[4] + Nz[2] * ul3[8] - Nz[3] * ul3[10];
    if (loads && loads.length && EIz > 1e-12) {
      vy3 += clampedParticularDisp(x, L, EIz, GAy, loads, el.xa || 0);
    }
    return [
      ux3 * ax.x[0] + vy3 * ax.y[0] + wz3 * ax.z[0],
      ux3 * ax.x[1] + vy3 * ax.y[1] + wz3 * ax.z[1],
      ux3 * ax.x[2] + vy3 * ax.y[2] + wz3 * ax.z[2]
    ];
  }

  /* 刚性偏心变换矩阵（2D 6x6 与 3D 12x12；端偏心 e = (ex,ey,ez) 满足 u' = u + theta × e） */
  function eccMat2D(exA, ezA, exB, ezB) {
    var Te = zeros(6, 6);
    for (var i = 0; i < 6; i++) { Te[i][i] = 1; }
    if (exA || ezA) { Te[0][2] = -ezA; Te[1][2] = exA; }
    if (exB || ezB) { Te[3][5] = -ezB; Te[4][5] = exB; }
    return Te;
  }
  function eccMat3D(eA, eB) {
    var Te = zeros(12, 12);
    for (var i = 0; i < 12; i++) { Te[i][i] = 1; }
    if (eA && (eA[0] || eA[1] || eA[2])) {
      Te[0][4] = eA[2];  Te[0][5] = -eA[1];
      Te[1][3] = -eA[2]; Te[1][5] = eA[0];
      Te[2][3] = eA[1];  Te[2][4] = -eA[0];
    }
    if (eB && (eB[0] || eB[1] || eB[2])) {
      Te[6][10] = eB[2];  Te[6][11] = -eB[1];
      Te[7][9]  = -eB[2]; Te[7][11] = eB[0];
      Te[8][9]  = eB[1];  Te[8][10] = -eB[0];
    }
    return Te;
  }
  function memberEccVec(C, m) {
    var ecc = (C && C.memEcc && m && C.memEcc[m.id]) || (m && m.ecc) || null;
    if (!ecc) { return { eA: [0, 0, 0], eB: [0, 0, 0], hasA: false, hasB: false, hasAny: false }; }
    var dxA = Number(ecc.dxA != null ? ecc.dxA : ecc.ax) || 0;
    var dyA = Number(ecc.dyA != null ? ecc.dyA : ecc.ay) || 0;
    var dzA = Number(ecc.dzA != null ? ecc.dzA : ecc.az) || 0;
    var dxB = Number(ecc.dxB != null ? ecc.dxB : ecc.bx) || 0;
    var dyB = Number(ecc.dyB != null ? ecc.dyB : ecc.by) || 0;
    var dzB = Number(ecc.dzB != null ? ecc.dzB : ecc.bz) || 0;
    var hasA = (Math.abs(dxA) + Math.abs(dyA) + Math.abs(dzA)) > 1e-9;
    var hasB = (Math.abs(dxB) + Math.abs(dyB) + Math.abs(dzB)) > 1e-9;
    return { eA: [dxA, dyA, dzA], eB: [dxB, dyB, dzB], hasA: hasA, hasB: hasB, hasAny: hasA || hasB };
  }
  function matMul(A, B) {
    var m = A.length, n = B[0].length, p = B.length, out = zeros(m, n), i, j, k;
    for (i = 0; i < m; i++) {
      for (k = 0; k < p; k++) {
        var aik = A[i][k];
        if (!aik) { continue; }
        for (j = 0; j < n; j++) { out[i][j] += aik * B[k][j]; }
      }
    }
    return out;
  }

  /* 一致几何刚度矩阵（P-Δ 二阶效应：受压 N<0 降低侧向刚度，受拉 N>0 提高侧向刚度） */
  function beamKg2D(N, L) {
    var k = zeros(6, 6);
    if (!N || L < 1e-9) { return k; }
    var c = N / (30 * L), L2 = L * L;
    // 局部自由度 [u1, v1, rz1, u2, v2, rz2]，作用于弯曲自由度 (1,2,4,5)
    var idx = [1, 2, 4, 5];
    var m = [
      [36, 3 * L, -36, 3 * L],
      [3 * L, 4 * L2, -3 * L, -L2],
      [-36, -3 * L, 36, -3 * L],
      [3 * L, -L2, -3 * L, 4 * L2]
    ];
    for (var i = 0; i < 4; i++) {
      for (var j = 0; j < 4; j++) { k[idx[i]][idx[j]] = c * m[i][j]; }
    }
    return k;
  }
  function beamKg3D(N, L) {
    var k = zeros(12, 12);
    if (!N || L < 1e-9) { return k; }
    var c = N / (30 * L), L2 = L * L;
    // 局部 y 弯曲自由度 [v1=1, rz1=5, v2=7, rz2=11]（同 2D 符号）
    var iy = [1, 5, 7, 11];
    var my = [
      [36, 3 * L, -36, 3 * L],
      [3 * L, 4 * L2, -3 * L, -L2],
      [-36, -3 * L, 36, -3 * L],
      [3 * L, -L2, -3 * L, 4 * L2]
    ];
    // 局部 z 弯曲自由度 [w1=2, ry1=4, w2=8, ry2=10]（右手系下 θy = -w'，交叉项反号）
    var iz = [2, 4, 8, 10];
    var mz = [
      [36, -3 * L, -36, -3 * L],
      [-3 * L, 4 * L2, 3 * L, -L2],
      [-36, 3 * L, 36, 3 * L],
      [-3 * L, -L2, 3 * L, 4 * L2]
    ];
    for (var i = 0; i < 4; i++) {
      for (var j = 0; j < 4; j++) {
        k[iy[i]][iy[j]] += c * my[i][j];
        k[iz[i]][iz[j]] += c * mz[i][j];
      }
    }
    return k;
  }

  /* 梁刚度放大（中梁/边梁 T 形翼缘）、抗扭刚度折减、连梁折减及梁柱节点刚域长度计算 */
  function computeMemberModifiers(model, C) {
    var sm = C.stiffMods || {};
    var memMods = C.memMods || {};
    var out = {};
    var nodes = model.nodes || [], members = model.members || [];
    var nMap = {};
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    nodes.forEach(function (n) {
      nMap[n.id] = n;
      if (n.x < minX) { minX = n.x; } if (n.x > maxX) { maxX = n.x; }
      var y = isFinite(n.z) ? (n.y || 0) : 0;
      if (y < minY) { minY = y; } if (y > maxY) { maxY = y; }
    });
    var is3DPlan = (maxY - minY) > 1e-6;
    // 统计每个节点相连柱的最大截面尺寸（用于自动计算梁端节点刚域）
    var colSizeAtNode = {};
    members.forEach(function (m) {
      if (m.type !== "col") { return; }
      var sec = C.memSec[m.id] || { type: "rect", b: 0.4, h: 0.4 };
      var sz = (sec.type === "circle" || sec.type === "pipe") ? (sec.d || 0.4) : Math.max(sec.b || 0.4, sec.h || 0.4);
      colSizeAtNode[m.a] = Math.max(colSizeAtNode[m.a] || 0, sz);
      colSizeAtNode[m.b] = Math.max(colSizeAtNode[m.b] || 0, sz);
    });

    var rzOn = !!sm.rigidEndZone;
    var rzFac = sm.rigidZoneFactor != null ? Math.max(0, Math.min(1, Number(sm.rigidZoneFactor))) : 0.5;
    var beamAmp = sm.beamStiffAmp != null ? Math.max(1.0, Number(sm.beamStiffAmp)) : 1.0;
    var edgeAmp = sm.edgeBeamStiffAmp != null ? Math.max(1.0, Number(sm.edgeBeamStiffAmp)) : (1.0 + 0.5 * (beamAmp - 1.0));
    var torFac = sm.beamTorsionFactor != null ? Math.max(0.05, Math.min(1.0, Number(sm.beamTorsionFactor))) : 1.0;
    var cplFac = sm.couplingBeamFactor != null ? Math.max(0.1, Math.min(1.0, Number(sm.couplingBeamFactor))) : 0.6;

    members.forEach(function (m) {
      var A = nMap[m.a], B = nMap[m.b];
      var mat = C.memMat[m.id];
      var isConc = !mat || /^C\d/i.test(String(mat.label || "C30"));
      var ov = memMods[m.id] || {};
      var eiF = ov.eiFactor != null ? Number(ov.eiFactor) : 1.0;
      var eiyF = ov.eiyFactor != null ? Number(ov.eiyFactor) : null;
      var eaF = ov.eaFactor != null ? Number(ov.eaFactor) : 1.0;
      var gjF = ov.gjFactor != null ? Number(ov.gjFactor) : 1.0;
      var rA = ov.rigidA != null ? Number(ov.rigidA) : 0;
      var rB = ov.rigidB != null ? Number(ov.rigidB) : 0;

      if (m.isCouplingBeam || m.kind === "coupling") {
        if (ov.eiFactor == null) { eiF = (m.couplingFactor != null ? Number(m.couplingFactor) : cplFac); }
        if (ov.gjFactor == null) { gjF = Math.min(gjF, torFac); }
      } else if (m.type === "beam" && isConc && A && B) {
        var yA = isFinite(A.z) ? (A.y || 0) : 0, yB = isFinite(B.z) ? (B.y || 0) : 0;
        var isEdge = is3DPlan && (
          (Math.abs(A.x - minX) < 0.1 && Math.abs(B.x - minX) < 0.1) ||
          (Math.abs(A.x - maxX) < 0.1 && Math.abs(B.x - maxX) < 0.1) ||
          (Math.abs(yA - minY) < 0.1 && Math.abs(yB - minY) < 0.1) ||
          (Math.abs(yA - maxY) < 0.1 && Math.abs(yB - maxY) < 0.1)
        );
        if (ov.eiFactor == null && beamAmp > 1.0 + 1e-6) {
          eiF = isEdge ? edgeAmp : beamAmp;
        }
        if (ov.gjFactor == null && torFac < 1.0 - 1e-6) {
          gjF = torFac;
        }
        if (rzOn && ov.rigidA == null && colSizeAtNode[m.a]) { rA = 0.5 * colSizeAtNode[m.a] * rzFac; }
        if (rzOn && ov.rigidB == null && colSizeAtNode[m.b]) { rB = 0.5 * colSizeAtNode[m.b] * rzFac; }
      }
      out[m.id] = { eiFactor: eiF, eiyFactor: eiyF, eaFactor: eaF, gjFactor: gjF, rigidA: rA, rigidB: rB };
    });
    return out;
  }

  /* 真 3D 6 自由度平板壳单元（膜 + Mindlin-Reissner SRI 弯曲/剪切 + 钻孔稳定，支持任意 3D 空间姿态）
   * 局部自由度顺序：[u, v, w, rx, ry, rz] × nn (3 或 4 节点)
   */
  function shellFrame3D(p0, p1, p2, planeHint) {
    if (planeHint === "xy") { return { o: p0, e1: [1, 0, 0], e2: [0, 1, 0], e3: [0, 0, 1] }; }
    if (planeHint === "xz") { return { o: p0, e1: [1, 0, 0], e2: [0, 0, 1], e3: [0, -1, 0] }; }
    if (planeHint === "yz") { return { o: p0, e1: [0, 1, 0], e2: [0, 0, 1], e3: [1, 0, 0] }; }
    var v1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    var L1 = Math.hypot(v1[0], v1[1], v1[2]) || 1;
    var e1 = [v1[0] / L1, v1[1] / L1, v1[2] / L1];
    var v2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    var e3 = [e1[1] * v2[2] - e1[2] * v2[1], e1[2] * v2[0] - e1[0] * v2[2], e1[0] * v2[1] - e1[1] * v2[0]];
    var L3 = Math.hypot(e3[0], e3[1], e3[2]) || 1;
    e3 = [e3[0] / L3, e3[1] / L3, e3[2] / L3];
    var e2 = [e3[1] * e1[2] - e3[2] * e1[1], e3[2] * e1[0] - e3[0] * e1[2], e3[0] * e1[1] - e3[1] * e1[0]];
    return { o: p0, e1: e1, e2: e2, e3: e3 };
  }
  function projToShell2D(fr, p) {
    var dx = p[0] - fr.o[0], dy = p[1] - fr.o[1], dz = p[2] - fr.o[2];
    return [dx * fr.e1[0] + dy * fr.e1[1] + dz * fr.e1[2], dx * fr.e2[0] + dy * fr.e2[1] + dz * fr.e2[2]];
  }
  function shellRotMatrix(fr, nn) {
    var nd = nn * 6, T = zeros(nd, nd), B = [fr.e1, fr.e2, fr.e3], k, r, c;
    for (k = 0; k < nn * 2; k++) {
      for (r = 0; r < 3; r++) { for (c = 0; c < 3; c++) { T[3 * k + r][3 * k + c] = B[r][c]; } }
    }
    return T;
  }
  function shell6LocalQ4(coords, E, nu, t, Dmat, formulation, opts) {
    var kl = zeros(24, 24);
    var isMembrane = !!(opts && opts.elasticMembrane);
    var fm = String(formulation || _shellFormulation || "allman_qm6").trim().toLowerCase();
    var useAllman = (fm !== "mitc4");
    var useQm6 = useAllman;
    // 1) 面内膜刚度 (u, v)：allman_qm6（默认，3x3 Allman+QM6）/ mitc4（对齐 OpenSees ShellMITC4）
    var qm = q4Stiffness(coords, Dmat, t);
    var a, b, r, c;
    if (!useAllman) {
      for (a = 0; a < 4; a++) {
        for (b = 0; b < 4; b++) {
          for (r = 0; r < 2; r++) {
            for (c = 0; c < 2; c++) {
              kl[6 * a + r][6 * b + c] += qm.ke[2 * a + r][2 * b + c];
            }
          }
        }
      }
    }
    // 2) Mindlin-Reissner 弯曲刚度 (2x2 Gauss) + 剪切刚度 (1x1 SRI 消除剪切自锁)
    //    若为 1.6 弹性膜假定（elasticMembrane），面外弯曲/剪切刚度置零，仅保留极小稳定项防止奇异矩阵
    var cDb = isMembrane ? 0 : (E * t * t * t / (12 * (1 - nu * nu)));
    var Db = [[cDb, cDb * nu, 0], [cDb * nu, cDb, 0], [0, 0, cDb * (1 - nu) / 2]];
    var Gs = isMembrane ? 0 : ((5 / 6) * E * t / (2 * (1 + nu)));
    var Ds = [[Gs, 0], [0, Gs]];

    function q4Grad(xi, et) {
      var N = q4N(xi, et);
      var dNxi = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4];
      var dNet = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4];
      var J = [[0, 0], [0, 0]], i;
      for (i = 0; i < 4; i++) {
        J[0][0] += dNxi[i] * coords[i][0]; J[0][1] += dNxi[i] * coords[i][1];
        J[1][0] += dNet[i] * coords[i][0]; J[1][1] += dNet[i] * coords[i][1];
      }
      var det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      if (Math.abs(det) < 1e-12) { return { N: N, Nx: [0, 0, 0, 0], Ny: [0, 0, 0, 0], det: 0, inv: [[0, 0], [0, 0]] }; }
      var inv = [[J[1][1] / det, -J[0][1] / det], [-J[1][0] / det, J[0][0] / det]];
      var Nx = new Array(4), Ny = new Array(4);
      for (i = 0; i < 4; i++) {
        Nx[i] = inv[0][0] * dNxi[i] + inv[0][1] * dNet[i];
        Ny[i] = inv[1][0] * dNxi[i] + inv[1][1] * dNet[i];
      }
      return { N: N, Nx: Nx, Ny: Ny, det: Math.abs(det), inv: inv };
    }
    function buildBb(Nx, Ny) {
      var B = zeros(3, 12);
      for (var i = 0; i < 4; i++) {
        B[0][3 * i + 2] = Nx[i];
        B[1][3 * i + 1] = -Ny[i];
        B[2][3 * i + 1] = -Nx[i];
        B[2][3 * i + 2] = Ny[i];
      }
      return B;
    }
    function buildBs(N, Nx, Ny) {
      var B = zeros(2, 12);
      for (var i = 0; i < 4; i++) {
        B[0][3 * i] = Nx[i]; B[0][3 * i + 2] = N[i];
        B[1][3 * i] = Ny[i]; B[1][3 * i + 1] = -N[i];
      }
      return B;
    }
    function addPlateMat(B, D, wDet) {
      var m = D.length, n = B[0].length, DB = zeros(m, n), i, j, k;
      for (i = 0; i < m; i++) { for (j = 0; j < n; j++) { var s = 0; for (k = 0; k < m; k++) { s += D[i][k] * B[k][j]; } DB[i][j] = s; } }
      for (i = 0; i < n; i++) {
        var gi = 6 * Math.floor(i / 3) + 2 + (i % 3);
        for (j = 0; j < n; j++) {
          var gj = 6 * Math.floor(j / 3) + 2 + (j % 3), s2 = 0;
          for (k = 0; k < m; k++) { s2 += B[k][i] * DB[k][j]; }
          kl[gi][gj] += s2 * wDet;
        }
      }
    }
    function buildBsMITC4(xi, et, invJ) {
      // Bathe-Dvorkin MITC4 假定自然剪切应变（2x2 满积分：零剪切自锁 + 零沙漏棋盘格模式，适配任意凸四边形）
      var x0 = coords[0][0], y0 = coords[0][1], x1 = coords[1][0], y1 = coords[1][1];
      var x2 = coords[2][0], y2 = coords[2][1], x3 = coords[3][0], y3 = coords[3][1];
      var gXi = new Array(12).fill(0), gEt = new Array(12).fill(0);
      var wA = 0.5 * (1 - et), wC = 0.5 * (1 + et);
      var wD = 0.5 * (1 - xi), wB = 0.5 * (1 + xi);
      // Edge A (0->1) & Edge C (3->2) for gamma_xi
      var dxA = x1 - x0, dyA = y1 - y0;
      gXi[0] += -0.5 * wA; gXi[1] += -0.25 * dyA * wA; gXi[2] += 0.25 * dxA * wA;
      gXi[3] +=  0.5 * wA; gXi[4] += -0.25 * dyA * wA; gXi[5] += 0.25 * dxA * wA;
      var dxC = x2 - x3, dyC = y2 - y3;
      gXi[9] += -0.5 * wC; gXi[10] += -0.25 * dyC * wC; gXi[11] += 0.25 * dxC * wC;
      gXi[6] +=  0.5 * wC; gXi[7]  += -0.25 * dyC * wC; gXi[8]  += 0.25 * dxC * wC;
      // Edge D (0->3) & Edge B (1->2) for gamma_eta
      var dxD = x3 - x0, dyD = y3 - y0;
      gEt[0] += -0.5 * wD; gEt[1] += -0.25 * dyD * wD; gEt[2] += 0.25 * dxD * wD;
      gEt[9] +=  0.5 * wD; gEt[10] += -0.25 * dyD * wD; gEt[11] += 0.25 * dxD * wD;
      var dxB = x2 - x1, dyB = y2 - y1;
      gEt[3] += -0.5 * wB; gEt[4] += -0.25 * dyB * wB; gEt[5] += 0.25 * dxB * wB;
      gEt[6] +=  0.5 * wB; gEt[7] += -0.25 * dyB * wB; gEt[8] += 0.25 * dxB * wB;
      var B = zeros(2, 12);
      for (var m = 0; m < 12; m++) {
        B[0][m] = invJ[0][0] * gXi[m] + invJ[0][1] * gEt[m];
        B[1][m] = invJ[1][0] * gXi[m] + invJ[1][1] * gEt[m];
      }
      return B;
    }
    var g = 1 / Math.sqrt(3), areaTot = 0;
    var kDrillMat = (E / (2 * (1 + nu))) * t; // Hughes-Brezzi (1989) 耦合钻孔刚度模量
    [[-g, -g], [g, -g], [g, g], [-g, g]].forEach(function (gp) {
      var gr = q4Grad(gp[0], gp[1]);
      if (gr.det <= 0) { return; }
      areaTot += gr.det;
      if (!isMembrane) {
        addPlateMat(buildBb(gr.Nx, gr.Ny), Db, gr.det);
        addPlateMat(buildBsMITC4(gp[0], gp[1], gr.inv), Ds, gr.det);
      }
      if (!useAllman) {
        // 标准 Q4 / QM6：2x2 积分耦合钻孔转动自由度 B_drill = [0.5*dN/dy, -0.5*dN/dx, N]
        var wDr = kDrillMat * gr.det;
        for (a = 0; a < 4; a++) {
          var ba = 6 * a;
          var bax = 0.5 * gr.Ny[a], bay = -0.5 * gr.Nx[a], baz = gr.N[a];
          for (b = 0; b < 4; b++) {
            var bb = 6 * b;
            var bbx = 0.5 * gr.Ny[b], bby = -0.5 * gr.Nx[b], bbz = gr.N[b];
            kl[ba][bb] += bax * bbx * wDr;
            kl[ba][bb + 1] += bax * bby * wDr;
            kl[ba][bb + 5] += bax * bbz * wDr;
            kl[ba + 1][bb] += bay * bbx * wDr;
            kl[ba + 1][bb + 1] += bay * bby * wDr;
            kl[ba + 1][bb + 5] += bay * bbz * wDr;
            kl[ba + 5][bb] += baz * bbx * wDr;
            kl[ba + 5][bb + 1] += baz * bby * wDr;
            kl[ba + 5][bb + 5] += baz * bbz * wDr;
          }
        }
      }
    });
    if (useAllman) {
      // Allman 二次边转角插值 (+ 可选 Taylor QM6 非协调膜，3x3 高斯积分)
      var edgesA = [[0, 1], [1, 2], [2, 3], [3, 0]];
      var dxE = edgesA.map(function (e) { return coords[e[1]][0] - coords[e[0]][0]; });
      var dyE = edgesA.map(function (e) { return coords[e[1]][1] - coords[e[0]][1]; });
      var gp3 = [-Math.sqrt(0.6), 0, Math.sqrt(0.6)];
      var wt3 = [5 / 9, 8 / 9, 5 / 9];
      var Kmem = zeros(12, 12);
      var mdofs = [0, 1, 5, 6, 7, 11, 12, 13, 17, 18, 19, 23];
      var d0A = q4Grad(0, 0), detJ0A = d0A.det, invJ0A = d0A.inv;
      var qm6A = useQm6 && detJ0A > 1e-12;
      var KmaA = qm6A ? zeros(12, 4) : null;
      var KaaA = qm6A ? zeros(4, 4) : null;
      // 注意 Dm 需用面内应力本构 Dmat*t
      var DmT = [[Dmat[0][0] * t, Dmat[0][1] * t, Dmat[0][2] * t],
                 [Dmat[1][0] * t, Dmat[1][1] * t, Dmat[1][2] * t],
                 [Dmat[2][0] * t, Dmat[2][1] * t, Dmat[2][2] * t]];
      for (var ix = 0; ix < 3; ix++) {
        for (var iy = 0; iy < 3; iy++) {
          var xi = gp3[ix], et = gp3[iy], wA3 = wt3[ix] * wt3[iy];
          var gr3 = q4Grad(xi, et);
          if (gr3.det <= 0) { continue; }
          var Bm12 = zeros(3, 12), Bdr12 = new Array(12).fill(0);
          for (a = 0; a < 4; a++) {
            Bm12[0][3 * a] = gr3.Nx[a];
            Bm12[1][3 * a + 1] = gr3.Ny[a];
            Bm12[2][3 * a] = gr3.Ny[a];
            Bm12[2][3 * a + 1] = gr3.Nx[a];
            Bdr12[3 * a] = 0.5 * gr3.Ny[a];
            Bdr12[3 * a + 1] = -0.5 * gr3.Nx[a];
            Bdr12[3 * a + 2] = gr3.N[a];
          }
          var dNbXi = [-xi * (1 - et), 0.5 * (1 - et * et), -xi * (1 + et), -0.5 * (1 - et * et)];
          var dNbEt = [-0.5 * (1 - xi * xi), -et * (1 + xi), 0.5 * (1 - xi * xi), -et * (1 - xi)];
          for (var keI = 0; keI < 4; keI++) {
            var bx = gr3.inv[0][0] * dNbXi[keI] + gr3.inv[0][1] * dNbEt[keI];
            var by = gr3.inv[1][0] * dNbXi[keI] + gr3.inv[1][1] * dNbEt[keI];
            var duX = 0.125 * dyE[keI] * bx, duY = 0.125 * dyE[keI] * by;
            var dvX = -0.125 * dxE[keI] * bx, dvY = -0.125 * dxE[keI] * by;
            var colJ = 3 * edgesA[keI][1] + 2, colI = 3 * edgesA[keI][0] + 2;
            Bm12[0][colJ] += duX; Bm12[1][colJ] += dvY; Bm12[2][colJ] += duY + dvX;
            Bdr12[colJ] += -0.5 * (dvX - duY);
            Bm12[0][colI] -= duX; Bm12[1][colI] -= dvY; Bm12[2][colI] -= duY + dvX;
            Bdr12[colI] -= -0.5 * (dvX - duY);
          }
          var wdet3 = gr3.det * wA3, wdr3 = kDrillMat * wdet3;
          for (var iA = 0; iA < 12; iA++) {
            var dm0 = DmT[0][0] * Bm12[0][iA] + DmT[0][1] * Bm12[1][iA];
            var dm1 = DmT[1][0] * Bm12[0][iA] + DmT[1][1] * Bm12[1][iA];
            var dm2 = DmT[2][2] * Bm12[2][iA];
            for (var jA = 0; jA < 12; jA++) {
              Kmem[iA][jA] += (dm0 * Bm12[0][jA] + dm1 * Bm12[1][jA] + dm2 * Bm12[2][jA]) * wdet3 + Bdr12[iA] * Bdr12[jA] * wdr3;
            }
          }
          if (qm6A) {
            var scA = detJ0A / gr3.det;
            var n5xA = scA * (invJ0A[0][0] * (-2 * xi)), n5yA = scA * (invJ0A[1][0] * (-2 * xi));
            var n6xA = scA * (invJ0A[0][1] * (-2 * et)), n6yA = scA * (invJ0A[1][1] * (-2 * et));
            var GmA = [[n5xA, 0, n6xA, 0], [0, n5yA, 0, n6yA], [n5yA, n5xA, n6yA, n6xA]];
            var DGA = zeros(3, 4);
            for (var rA = 0; rA < 3; rA++) {
              for (var cA = 0; cA < 4; cA++) {
                DGA[rA][cA] = DmT[rA][0] * GmA[0][cA] + DmT[rA][1] * GmA[1][cA] + DmT[rA][2] * GmA[2][cA];
              }
            }
            for (var rB = 0; rB < 4; rB++) {
              for (var cB = 0; cB < 4; cB++) {
                KaaA[rB][cB] += (GmA[0][rB] * DGA[0][cB] + GmA[1][rB] * DGA[1][cB] + GmA[2][rB] * DGA[2][cB]) * wdet3;
              }
            }
            for (var rC = 0; rC < 12; rC++) {
              for (var cC = 0; cC < 4; cC++) {
                KmaA[rC][cC] += (Bm12[0][rC] * DGA[0][cC] + Bm12[1][rC] * DGA[1][cC] + Bm12[2][rC] * DGA[2][cC]) * wdet3;
              }
            }
          }
        }
      }
      if (qm6A) {
        var augA = [];
        for (var riA = 0; riA < 4; riA++) {
          var rowA = [KaaA[riA][0], KaaA[riA][1], KaaA[riA][2], KaaA[riA][3]];
          for (var ciA = 0; ciA < 12; ciA++) { rowA.push(KmaA[ciA][riA]); }
          augA.push(rowA);
        }
        var okA = true;
        for (var colA = 0; colA < 4; colA++) {
          var pivA = colA, bestA = Math.abs(augA[colA][colA]);
          for (var rrA = colA + 1; rrA < 4; rrA++) {
            if (Math.abs(augA[rrA][colA]) > bestA) { bestA = Math.abs(augA[rrA][colA]); pivA = rrA; }
          }
          if (bestA <= 1e-18) { okA = false; break; }
          if (pivA !== colA) { var tA = augA[colA]; augA[colA] = augA[pivA]; augA[pivA] = tA; }
          var invPA = 1 / augA[colA][colA];
          for (var jjA = colA; jjA < 16; jjA++) { augA[colA][jjA] *= invPA; }
          for (var r3A = 0; r3A < 4; r3A++) {
            if (r3A === colA) { continue; }
            var fA = augA[r3A][colA];
            if (!fA) { continue; }
            for (var j2A = colA; j2A < 16; j2A++) { augA[r3A][j2A] -= fA * augA[colA][j2A]; }
          }
        }
        if (okA) {
          for (var i1A = 0; i1A < 12; i1A++) {
            for (var j1A = 0; j1A < 12; j1A++) {
              Kmem[i1A][j1A] -= KmaA[i1A][0] * augA[0][4 + j1A] + KmaA[i1A][1] * augA[1][4 + j1A] +
                                KmaA[i1A][2] * augA[2][4 + j1A] + KmaA[i1A][3] * augA[3][4 + j1A];
            }
          }
        }
      }
      for (var ii = 0; ii < 12; ii++) {
        for (var jj = 0; jj < 12; jj++) { kl[mdofs[ii]][mdofs[jj]] += Kmem[ii][jj]; }
      }
    }
    if (isMembrane) {
      // 极小面外自由度稳定刚度（不改变面内受力与零弯矩特性，防止孤立网格点奇异）
      var epsW = Math.max(1e-6 * E * t, 1.0);
      var epsR = Math.max(1e-6 * E * t * t * t, 1.0);
      for (var mi = 0; mi < 4; mi++) {
        kl[6 * mi + 2][6 * mi + 2] += epsW;
        kl[6 * mi + 3][6 * mi + 3] += epsR;
        kl[6 * mi + 4][6 * mi + 4] += epsR;
      }
    }
    var gr0 = q4Grad(0, 0);
    var Bb0 = buildBb(gr0.Nx, gr0.Ny);
    var Bs0 = gr0.det > 0 ? buildBsMITC4(0, 0, gr0.inv) : buildBs(gr0.N, gr0.Nx, gr0.Ny);
    return { kl: kl, Bm0: qm.B0, Bb0: Bb0, Bs0: Bs0, Db: Db, Ds: Ds, area: areaTot, elasticMembrane: isMembrane };
  }
  function shell6LocalTri(coords, E, nu, t, Dmat) {
    var kl = zeros(18, 18);
    var cm = cstStiffness(coords, Dmat, t);
    var a, b, r, c;
    for (a = 0; a < 3; a++) {
      for (b = 0; b < 3; b++) {
        for (r = 0; r < 2; r++) {
          for (c = 0; c < 2; c++) { kl[6 * a + r][6 * b + c] += cm.ke[2 * a + r][2 * b + c]; }
        }
      }
    }
    var x1 = coords[0][0], y1 = coords[0][1], x2 = coords[1][0], y2 = coords[1][1], x3 = coords[2][0], y3 = coords[2][1];
    var A2 = (x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1);
    var A = Math.abs(A2) / 2 || 1e-9;
    var Nx = [(y2 - y3) / A2, (y3 - y1) / A2, (y1 - y2) / A2];
    var Ny = [(x3 - x2) / A2, (x1 - x3) / A2, (x2 - x1) / A2];
    var N0 = [1 / 3, 1 / 3, 1 / 3];
    var cDb = E * t * t * t / (12 * (1 - nu * nu));
    var Db = [[cDb, cDb * nu, 0], [cDb * nu, cDb, 0], [0, 0, cDb * (1 - nu) / 2]];
    var Gs = (5 / 6) * E * t / (2 * (1 + nu));
    var Ds = [[Gs, 0], [0, Gs]];
    var Bb0 = zeros(3, 9), Bs0 = zeros(2, 9);
    for (a = 0; a < 3; a++) {
      Bb0[0][3 * a + 2] = Nx[a]; Bb0[1][3 * a + 1] = -Ny[a]; Bb0[2][3 * a + 1] = -Nx[a]; Bb0[2][3 * a + 2] = Ny[a];
      Bs0[0][3 * a] = Nx[a]; Bs0[0][3 * a + 2] = N0[a]; Bs0[1][3 * a] = Ny[a]; Bs0[1][3 * a + 1] = -N0[a];
    }
    function addTriP(B, D) {
      var m = D.length, n = 9, DB = zeros(m, n), i, j, k;
      for (i = 0; i < m; i++) { for (j = 0; j < n; j++) { var s = 0; for (k = 0; k < m; k++) { s += D[i][k] * B[k][j]; } DB[i][j] = s; } }
      for (i = 0; i < n; i++) {
        var gi = 6 * Math.floor(i / 3) + 2 + (i % 3);
        for (j = 0; j < n; j++) {
          var gj = 6 * Math.floor(j / 3) + 2 + (j % 3), s2 = 0;
          for (k = 0; k < m; k++) { s2 += B[k][i] * DB[k][j]; }
          kl[gi][gj] += s2 * A;
        }
      }
    }
    addTriP(Bb0, Db);
    addTriP(Bs0, Ds);
    // 3 节点三角形 Hughes-Brezzi 耦合钻孔刚度（3 点 Hammer 积分精确积出 N_a*N_b）
    var kDrillMatT = (E / (2 * (1 + nu))) * t;
    var triGps = [[2 / 3, 1 / 6, 1 / 6], [1 / 6, 2 / 3, 1 / 6], [1 / 6, 1 / 6, 2 / 3]];
    var wDrT = kDrillMatT * (A / 3);
    triGps.forEach(function (Nt) {
      for (a = 0; a < 3; a++) {
        var ba = 6 * a;
        var bax = 0.5 * Ny[a], bay = -0.5 * Nx[a], baz = Nt[a];
        for (b = 0; b < 3; b++) {
          var bb = 6 * b;
          var bbx = 0.5 * Ny[b], bby = -0.5 * Nx[b], bbz = Nt[b];
          kl[ba][bb] += bax * bbx * wDrT;
          kl[ba][bb + 1] += bax * bby * wDrT;
          kl[ba][bb + 5] += bax * bbz * wDrT;
          kl[ba + 1][bb] += bay * bbx * wDrT;
          kl[ba + 1][bb + 1] += bay * bby * wDrT;
          kl[ba + 1][bb + 5] += bay * bbz * wDrT;
          kl[ba + 5][bb] += baz * bbx * wDrT;
          kl[ba + 5][bb + 1] += baz * bby * wDrT;
          kl[ba + 5][bb + 5] += baz * bbz * wDrT;
        }
      }
    });
    return { kl: kl, Bm0: cm.B, Bb0: Bb0, Bs0: Bs0, Db: Db, Ds: Ds, area: A };
  }
  /* 3D Timoshenko 梁局部刚度 12x12（轴向 + 扭转 + 双向弯剪变形；GAy/GAz 省略或 ≤0 时退化为欧拉梁；自由度序 ux,uy,uz,rx,ry,rz × 两端） */
  function timoShapes(x, L, phi) {
    var xi = x / L, xi2 = xi * xi, xi3 = xi2 * xi;
    if (!phi || !(phi > 0)) {
      return [1 - 3 * xi2 + 2 * xi3, L * (xi - 2 * xi2 + xi3), 3 * xi2 - 2 * xi3, L * (-xi2 + xi3)];
    }
    var d1 = 1 + phi;
    return [
      (1 - 3 * xi2 + 2 * xi3 + (1 - xi) * phi) / d1,
      L * (xi - 2 * xi2 + xi3 + 0.5 * (xi - xi2) * phi) / d1,
      (3 * xi2 - 2 * xi3 + xi * phi) / d1,
      L * (-xi2 + xi3 - 0.5 * (xi - xi2) * phi) / d1
    ];
  }
  function beamKe3D(EA, EIz, EIy, GJ, L, GAy, GAz) {
    var k = zeros(12, 12);
    function add(i, j, v) { k[i][j] += v; }
    var ea = EA / L, gj = GJ / L;
    add(0, 0, ea); add(0, 6, -ea); add(6, 0, -ea); add(6, 6, ea);
    add(3, 3, gj); add(3, 9, -gj); add(9, 3, -gj); add(9, 9, gj);
    var phiY = (GAy > 1e-12 && EIz > 1e-12) ? (12 * EIz / (GAy * L * L)) : 0, dy = 1 + phiY;
    var a = 12 * EIz / (L * L * L * dy), b = 6 * EIz / (L * L * dy), c = (4 + phiY) * EIz / (L * dy), d = (2 - phiY) * EIz / (L * dy);
    add(1, 1, a); add(1, 5, b); add(1, 7, -a); add(1, 11, b);
    add(5, 1, b); add(5, 5, c); add(5, 7, -b); add(5, 11, d);
    add(7, 1, -a); add(7, 5, -b); add(7, 7, a); add(7, 11, -b);
    add(11, 1, b); add(11, 5, d); add(11, 7, -b); add(11, 11, c);
    var phiZ = (GAz > 1e-12 && EIy > 1e-12) ? (12 * EIy / (GAz * L * L)) : 0, dz = 1 + phiZ;
    var a2 = 12 * EIy / (L * L * L * dz), b2 = 6 * EIy / (L * L * dz), c2 = (4 + phiZ) * EIy / (L * dz), d2 = (2 - phiZ) * EIy / (L * dz);
    add(2, 2, a2); add(2, 4, -b2); add(2, 8, -a2); add(2, 10, -b2);
    add(4, 2, -b2); add(4, 4, c2); add(4, 8, b2); add(4, 10, d2);
    add(8, 2, -a2); add(8, 4, b2); add(8, 8, a2); add(8, 10, b2);
    add(10, 2, -b2); add(10, 4, d2); add(10, 8, b2); add(10, 10, c2);
    return k;
  }
  /* ---------------- 网格剖分（支持双向 hmax 近似 1:1、面-面/杆-面共边协调与边上节点插线） ---------------- */
  function quadSubCellsUV(corners, us, vs) {
    var P = corners, cells = [], r, c;
    var nx = us.length - 1, ny = vs.length - 1;
    var is3 = P[0].length >= 3;
    var grid = [];
    for (r = 0; r <= ny; r++) {
      grid[r] = [];
      var t = vs[r];
      for (c = 0; c <= nx; c++) {
        var s = us[c];
        var w0 = (1 - s) * (1 - t), w1 = s * (1 - t), w2 = s * t, w3 = (1 - s) * t;
        var x = w0 * P[0][0] + w1 * P[1][0] + w2 * P[2][0] + w3 * P[3][0];
        var y = w0 * P[0][1] + w1 * P[1][1] + w2 * P[2][1] + w3 * P[3][1];
        if (is3) {
          var z = w0 * P[0][2] + w1 * P[1][2] + w2 * P[2][2] + w3 * P[3][2];
          grid[r][c] = [x, y, z];
        } else {
          grid[r][c] = [x, y];
        }
      }
    }
    for (r = 0; r < ny; r++) {
      for (c = 0; c < nx; c++) {
        cells.push([r * (nx + 1) + c, r * (nx + 1) + c + 1, (r + 1) * (nx + 1) + c + 1, (r + 1) * (nx + 1) + c]);
      }
    }
    return { grid: grid, cells: cells, nx: nx, ny: ny };
  }
  function quadSubCells(corners, nx, ny) {
    var us = [], vs = [], i;
    for (i = 0; i <= nx; i++) { us.push(i / nx); }
    for (i = 0; i <= ny; i++) { vs.push(i / ny); }
    return quadSubCellsUV(corners, us, vs);
  }

  function _dist3Arr(a, b) {
    return Math.hypot((b[0] || 0) - (a[0] || 0), (b[1] || 0) - (a[1] || 0), (b[2] || 0) - (a[2] || 0));
  }

  /**
   * 双向 hmax 近似 1:1 面细分计算：
   *   优先级：1) 单面 areaDiv[aid]（若 hmax>0 按双向≤hmax 近似 1:1 并与手动 nx/ny 取大；若 hmax=0 且给了 nx/ny 则按手动 nx×ny）
   *          2) 全局 HMAX > 0（默认 1.0 m，双向≤HMAX 且长宽比尽量接近 1:1）
   *          3) 回退全局 AMESH（固定 AMESH×AMESH，兼容旧模型/旧测试）
   */
  function computeAreaDivSpec(corners3D, overrideDiv, globalHmax, globalAmesh) {
    var am = clampInt(globalAmesh != null ? globalAmesh : 2, 1, 50);
    var gH = (globalHmax != null && isFinite(Number(globalHmax))) ? Math.max(0, Number(globalHmax)) : 0;
    var o = overrideDiv || null;

    function dirFromHmax(Lu, Lv, hmax, minNx, minNy) {
      var nx0 = Math.max(minNx || 1, Lu > 1e-9 ? Math.ceil(Lu / hmax - 1e-9) : 1);
      var ny0 = Math.max(minNy || 1, Lv > 1e-9 ? Math.ceil(Lv / hmax - 1e-9) : 1);
      nx0 = clampInt(nx0, 1, 50);
      ny0 = clampInt(ny0, 1, 50);
      if (Lu > 1e-6 && Lv > 1e-6) {
        var dx = Lu / nx0, dy = Lv / ny0;
        if (dx > dy * 1.5) {
          var nxAsp = Math.ceil(Lu / (dy * 1.45) - 1e-9);
          nx0 = clampInt(Math.max(nx0, Math.min(nx0 * 3, nxAsp)), 1, 50);
        } else if (dy > dx * 1.5) {
          var nyAsp = Math.ceil(Lv / (dx * 1.45) - 1e-9);
          ny0 = clampInt(Math.max(ny0, Math.min(ny0 * 3, nyAsp)), 1, 50);
        }
      }
      return { nx: nx0, ny: ny0, hmaxUsed: hmax };
    }

    if (corners3D && corners3D.length >= 4) {
      var Lu = Math.max(_dist3Arr(corners3D[0], corners3D[1]), _dist3Arr(corners3D[3], corners3D[2]));
      var Lv = Math.max(_dist3Arr(corners3D[1], corners3D[2]), _dist3Arr(corners3D[0], corners3D[3]));
      if (o) {
        if (o.hmax > 0) {
          var minNx = (o.nx != null && o.nx > 0) ? clampInt(o.nx, 1, 50) : 1;
          var minNy = (o.ny != null && o.ny > 0) ? clampInt(o.ny, 1, 50) : 1;
          return dirFromHmax(Lu, Lv, Number(o.hmax), minNx, minNy);
        }
        if ((o.nx != null && o.nx > 0) || (o.ny != null && o.ny > 0)) {
          return {
            nx: clampInt(o.nx > 0 ? o.nx : am, 1, 50),
            ny: clampInt(o.ny > 0 ? o.ny : am, 1, 50),
            hmaxUsed: 0
          };
        }
      }
      if (gH > 0) {
        return dirFromHmax(Lu, Lv, gH, 1, 1);
      }
      return { nx: am, ny: am, hmaxUsed: 0 };
    }

    // 三角形面单元
    var Lmax = 0;
    if (corners3D && corners3D.length >= 3) {
      Lmax = Math.max(
        _dist3Arr(corners3D[0], corners3D[1]),
        _dist3Arr(corners3D[1], corners3D[2]),
        _dist3Arr(corners3D[2], corners3D[0])
      );
    }
    var nTri = am;
    if (o && o.hmax > 0) {
      var minNT = (o.nx > 0 || o.ny > 0) ? clampInt(Math.max(o.nx || 1, o.ny || 1), 1, 50) : 1;
      nTri = clampInt(Math.max(minNT, Lmax > 1e-9 ? Math.ceil(Lmax / Number(o.hmax) - 1e-9) : 1), 1, 50);
      return { nx: nTri, ny: nTri, hmaxUsed: Number(o.hmax) };
    }
    if (o && (o.nx > 0 || o.ny > 0)) {
      nTri = clampInt(o.nx > 0 ? o.nx : o.ny, 1, 50);
      return { nx: nTri, ny: nTri, hmaxUsed: 0 };
    }
    if (gH > 0) {
      nTri = clampInt(Lmax > 1e-9 ? Math.ceil(Lmax / gH - 1e-9) : 1, 1, 50);
      return { nx: nTri, ny: nTri, hmaxUsed: gH };
    }
    return { nx: am, ny: am, hmaxUsed: 0 };
  }

  /**
   * 全局共节点剖分规划器（2D / 3D / Xara 通用）：
   *   1) 收集落在各四边形面四条边上的所有模型中间节点（如错位墙角点、墙中落梁节点），在对应 u/v 轴插入硬断点；
   *   2) 各断点子段按 hmax（或目标 nx/ny）均匀细分，同时保持双向 ≤ hmax 且长宽比近似 1:1；
   *   3) 面-面共边（含完整共边与 T 型部分重叠共边）+ 杆-面共边迭代传播边界网格点，保证所有共边严格共节点、无悬空节点。
   */
  function buildConformingMeshPlan(model, nodeById, coord3Fn, areaDivSpecFn, memDivFn) {
    var areas = ((model && model.areas) || []).filter(function (a) { return a && a.etype !== "slab"; });
    var members = (model && model.members) || [];
    var nodes = (model && model.nodes) || [];

    function bboxOf(pts) {
      var mnX = Infinity, mxX = -Infinity, mnY = Infinity, mxY = -Infinity, mnZ = Infinity, mxZ = -Infinity;
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        if (p[0] < mnX) { mnX = p[0]; } if (p[0] > mxX) { mxX = p[0]; }
        if (p[1] < mnY) { mnY = p[1]; } if (p[1] > mxY) { mxY = p[1]; }
        if (p[2] < mnZ) { mnZ = p[2]; } if (p[2] > mxZ) { mxZ = p[2]; }
      }
      return [mnX - 1e-3, mxX + 1e-3, mnY - 1e-3, mxY + 1e-3, mnZ - 1e-3, mxZ + 1e-3];
    }
    function boxHit(a, b) {
      return a[0] <= b[1] && a[1] >= b[0] && a[2] <= b[3] && a[3] >= b[2] && a[4] <= b[5] && a[5] >= b[4];
    }
    function ptInBox(p, b) {
      return p[0] >= b[0] && p[0] <= b[1] && p[1] >= b[2] && p[1] <= b[3] && p[2] >= b[4] && p[2] <= b[5];
    }
    function projOnSeg(P, A, B) {
      var dx = B[0] - A[0], dy = B[1] - A[1], dz = B[2] - A[2];
      var L2 = dx * dx + dy * dy + dz * dz;
      if (L2 < 1e-12) { return null; }
      var t = ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy + (P[2] - A[2]) * dz) / L2;
      if (t < -1e-4 || t > 1 + 1e-4) { return null; }
      var qx = A[0] + dx * t - P[0], qy = A[1] + dy * t - P[1], qz = A[2] + dz * t - P[2];
      if (qx * qx + qy * qy + qz * qz > 1e-8) { return null; }
      return Math.max(0, Math.min(1, t));
    }
    function edgesOverlap(e1, e2) {
      if (!boxHit(e1.box, e2.box)) { return false; }
      if (e1.L < 1e-9 || e2.L < 1e-9) { return false; }
      var dot = Math.abs(e1.ux * e2.ux + e1.uy * e2.uy + e1.uz * e2.uz);
      if (dot < 1 - 1e-5) { return false; }
      // 检查 e2.A 到 e1 所在直线的垂直距离
      var rx = e2.A[0] - e1.A[0], ry = e2.A[1] - e1.A[1], rz = e2.A[2] - e1.A[2];
      var pr = rx * e1.ux + ry * e1.uy + rz * e1.uz;
      var px = rx - pr * e1.ux, py = ry - pr * e1.uy, pz = rz - pr * e1.uz;
      if (px * px + py * py + pz * pz > 1e-8) { return false; }
      var tA = pr / e1.L;
      var r2x = e2.B[0] - e1.A[0], r2y = e2.B[1] - e1.A[1], r2z = e2.B[2] - e1.A[2];
      var tB = (r2x * e1.ux + r2y * e1.uy + r2z * e1.uz) / e1.L;
      var lo = Math.max(0, Math.min(tA, tB)), hi = Math.min(1, Math.max(tA, tB));
      return (hi - lo) > 1e-4;
    }
    function makeEdge(A, B, axis, flip) {
      var dx = B[0] - A[0], dy = B[1] - A[1], dz = B[2] - A[2];
      var L = Math.hypot(dx, dy, dz);
      return {
        A: A, B: B, L: L,
        ux: L > 1e-12 ? dx / L : 0, uy: L > 1e-12 ? dy / L : 0, uz: L > 1e-12 ? dz / L : 0,
        axis: axis, flip: flip,
        box: bboxOf([A, B])
      };
    }
    function insertParam(arr, val) {
      if (val <= 1e-4 || val >= 1 - 1e-4) { return false; }
      if (arr.length >= 51) { return false; }
      var lo = 0, hi = arr.length - 1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        if (Math.abs(arr[mid] - val) <= 1e-4) { return false; }
        if (arr[mid] < val) { lo = mid + 1; } else { hi = mid - 1; }
      }
      arr.splice(lo, 0, val);
      return true;
    }
    // 预构建节点 3D 坐标表
    var nodeCoords = new Array(nodes.length);
    for (var ni = 0; ni < nodes.length; ni++) {
      nodeCoords[ni] = { id: nodes[ni].id, p: coord3Fn(nodes[ni]) };
    }

    function projectPointInQuad(pt, P3, planeTol) {
      var p0 = P3[0], p1 = P3[1], p2 = P3[2], p3 = P3[3];
      var u = 0.5, v = 0.5;
      var tolP = planeTol || 1e-4;
      for (var iter = 0; iter < 8; iter++) {
        var omU = 1 - u, omV = 1 - v;
        var sx = omU * omV * p0[0] + u * omV * p1[0] + u * v * p2[0] + omU * v * p3[0];
        var sy = omU * omV * p0[1] + u * omV * p1[1] + u * v * p2[1] + omU * v * p3[1];
        var sz = omU * omV * p0[2] + u * omV * p1[2] + u * v * p2[2] + omU * v * p3[2];
        var rx = sx - pt[0], ry = sy - pt[1], rz = sz - pt[2];
        var dux = omV * (p1[0] - p0[0]) + v * (p2[0] - p3[0]);
        var duy = omV * (p1[1] - p0[1]) + v * (p2[1] - p3[1]);
        var duz = omV * (p1[2] - p0[2]) + v * (p2[2] - p3[2]);
        var dvx = omU * (p3[0] - p0[0]) + u * (p2[0] - p1[0]);
        var dvy = omU * (p3[1] - p0[1]) + u * (p2[1] - p1[1]);
        var dvz = omU * (p3[2] - p0[2]) + u * (p2[2] - p1[2]);
        var a11 = dux * dux + duy * duy + duz * duz;
        var a12 = dux * dvx + duy * dvy + duz * dvz;
        var a22 = dvx * dvx + dvy * dvy + dvz * dvz;
        var det = a11 * a22 - a12 * a12;
        if (det <= 1e-18) { return null; }
        var b1 = -(dux * rx + duy * ry + duz * rz);
        var b2 = -(dvx * rx + dvy * ry + dvz * rz);
        var du = (a22 * b1 - a12 * b2) / det;
        var dv = (a11 * b2 - a12 * b1) / det;
        u += du; v += dv;
        if (Math.abs(du) < 1e-10 && Math.abs(dv) < 1e-10) { break; }
      }
      if (u <= 1e-4 || u >= 1 - 1e-4 || v <= 1e-4 || v >= 1 - 1e-4) { return null; }
      var omU2 = 1 - u, omV2 = 1 - v;
      var fx = omU2 * omV2 * p0[0] + u * omV2 * p1[0] + u * v * p2[0] + omU2 * v * p3[0];
      var fy = omU2 * omV2 * p0[1] + u * omV2 * p1[1] + u * v * p2[1] + omU2 * v * p3[1];
      var fz = omU2 * omV2 * p0[2] + u * omV2 * p1[2] + u * v * p2[2] + omU2 * v * p3[2];
      var dist = Math.hypot(fx - pt[0], fy - pt[1], fz - pt[2]);
      if (dist > tolP) { return null; }
      return { u: u, v: v, dist: dist };
    }

    var interiorNodeConforms = [];
    function initAxisCounts(breaks, Laxis, nTarget, hmaxUsed) {
      var nInt = Math.max(1, breaks.length - 1);
      var cnts = new Array(nInt), tot = 0, k;
      if (breaks.length <= 2) {
        return [clampInt(nTarget, 1, 50)];
      }
      for (k = 0; k < nInt; k++) {
        var frac = breaks[k + 1] - breaks[k];
        var dL = frac * Laxis;
        var c = (hmaxUsed > 0 && dL > 1e-9)
          ? Math.max(1, Math.ceil(dL / hmaxUsed - 1e-9))
          : Math.max(1, Math.round(frac * nTarget));
        cnts[k] = c;
        tot += c;
      }
      while (tot < nTarget && tot < 50) {
        var bestK = 0, bestCell = -1;
        for (k = 0; k < nInt; k++) {
          var cellLen = (breaks[k + 1] - breaks[k]) * Laxis / cnts[k];
          if (cellLen > bestCell) { bestCell = cellLen; bestK = k; }
        }
        cnts[bestK]++;
        tot++;
      }
      // 防止硬断点过多导致总段数超过 50
      while (tot > 50) {
        var maxK = -1, maxC = 1;
        for (k = 0; k < nInt; k++) {
          if (cnts[k] > maxC) { maxC = cnts[k]; maxK = k; }
        }
        if (maxK < 0) { break; }
        cnts[maxK]--;
        tot--;
      }
      return cnts;
    }

    function expandAxisParams(breaks, cnts) {
      var nInt = Math.max(1, breaks.length - 1);
      var out = [0];
      for (var k = 0; k < nInt; k++) {
        var b0 = breaks[k], b1 = breaks[k + 1], ck = Math.max(1, cnts[k] || 1);
        for (var j = 1; j <= ck; j++) {
          var p = (k === nInt - 1 && j === ck) ? 1 : (b0 + (b1 - b0) * (j / ck));
          if (out.length < 51 || p === 1) { out.push(p); }
        }
      }
      if (out[out.length - 1] !== 1) { out[out.length - 1] = 1; }
      return out;
    }

    // 1) 构建各面与各杆的初始几何与「硬断点」（仅收集模型节点/内落点，先不离散化均匀网格）
    var quadRecs = [], quadById = {}, triRecs = {}, memRecs = [], memById = {};
    for (var ai = 0; ai < areas.length; ai++) {
      var a = areas[ai];
      var cNodes = (a.nodes || []).map(nodeById).filter(Boolean);
      if (cNodes.length < 3) { continue; }
      var P3 = cNodes.map(coord3Fn);
      var spec = areaDivSpecFn(a, P3);
      if (cNodes.length >= 4) {
        var Lu = Math.max(_dist3Arr(P3[0], P3[1]), _dist3Arr(P3[3], P3[2]));
        var Lv = Math.max(_dist3Arr(P3[1], P3[2]), _dist3Arr(P3[0], P3[3]));
        var edges = [
          makeEdge(P3[0], P3[1], "u", false),
          makeEdge(P3[1], P3[2], "v", false),
          makeEdge(P3[2], P3[3], "u", true),
          makeEdge(P3[3], P3[0], "v", true)
        ];
        var boxA = bboxOf(P3);
        var ownSet = {};
        for (var oi = 0; oi < 4; oi++) { ownSet[a.nodes[oi]] = true; }
        var uBrk = [0, 1], vBrk = [0, 1];
        for (var nj = 0; nj < nodeCoords.length; nj++) {
          var nc = nodeCoords[nj];
          if (ownSet[nc.id] || !ptInBox(nc.p, boxA)) { continue; }
          var hitEdge = false;
          for (var ei = 0; ei < 4; ei++) {
            var ed = edges[ei];
            if (!ptInBox(nc.p, ed.box)) { continue; }
            var tProj = projOnSeg(nc.p, ed.A, ed.B);
            if (tProj !== null && tProj > 1e-4 && tProj < 1 - 1e-4) {
              var param = ed.flip ? (1 - tProj) : tProj;
              if (ed.axis === "u") { insertParam(uBrk, param); }
              else { insertParam(vBrk, param); }
              hitEdge = true;
            }
          }
          if (!hitEdge) {
            // 高级次级影响①：空间节点/斜撑/柱落入四边形壳面内部时，按双线性逆映射插入 (u, v) 共节点硬断点
            var inQ = projectPointInQuad(nc.p, P3, 1e-4);
            if (inQ) {
              insertParam(uBrk, inQ.u);
              insertParam(vBrk, inQ.v);
              interiorNodeConforms.push({ areaId: a.id, nodeId: nc.id, u: inQ.u, v: inQ.v, dist: inQ.dist });
            }
          }
        }
        var rec = {
          id: a.id, a: a, P3: P3, edges: edges, box: boxA,
          Lu: Lu, Lv: Lv, spec: spec,
          uBrk: uBrk, vBrk: vBrk,
          uCnts: null, vCnts: null,
          us: null, vs: null
        };
        quadRecs.push(rec);
        quadById[a.id] = rec;
      } else {
        triRecs[a.id] = { id: a.id, n: spec.nx, edges: [
          makeEdge(P3[0], P3[1], "t", false),
          makeEdge(P3[1], P3[2], "t", false),
          makeEdge(P3[2], P3[0], "t", false)
        ], box: bboxOf(P3) };
      }
    }

    for (var mi = 0; mi < members.length; mi++) {
      var m = members[mi];
      var nA = nodeById(m.a), nB = nodeById(m.b);
      if (!nA || !nB) { continue; }
      var pA = coord3Fn(nA), pB = coord3Fn(nB);
      var edgeM = makeEdge(pA, pB, "m", false);
      if (edgeM.L < 1e-9) { continue; }
      var nM = clampInt(memDivFn(m), 1, 50);
      var tsM = new Array(nM + 1);
      for (var sm = 0; sm <= nM; sm++) { tsM[sm] = sm / nM; }
      var mRec = { id: m.id, edge: edgeM, nTarget: nM, ts: tsM };
      memRecs.push(mRec);
      memById[m.id] = mRec;
    }

    // 2) 建立共线重叠边邻接表（含外边共边 + 3D T型正交墙交于另一面内部硬断点，先 AABB 快速过滤）
    var aaPairs = [];
    function tryAddInteriorTLine(qHost, qEdgeOwner, ed) {
      var t0a = projOnSeg(ed.A, qHost.edges[0].A, qHost.edges[0].B);
      var t2b = projOnSeg(ed.B, qHost.edges[2].A, qHost.edges[2].B);
      var t0b = projOnSeg(ed.B, qHost.edges[0].A, qHost.edges[0].B);
      var t2a = projOnSeg(ed.A, qHost.edges[2].A, qHost.edges[2].B);
      if (t0a !== null && t2b !== null && t0a > 1e-4 && t0a < 1 - 1e-4 && Math.abs(t0a - (1 - t2b)) < 1e-3) {
        insertParam(qHost.uBrk, t0a);
        aaPairs.push({ q1: qHost, e1: makeEdge(ed.A, ed.B, "v", false), q2: qEdgeOwner, e2: ed });
        return;
      }
      if (t0b !== null && t2a !== null && t0b > 1e-4 && t0b < 1 - 1e-4 && Math.abs(t0b - (1 - t2a)) < 1e-3) {
        insertParam(qHost.uBrk, t0b);
        aaPairs.push({ q1: qHost, e1: makeEdge(ed.B, ed.A, "v", false), q2: qEdgeOwner, e2: ed });
        return;
      }
      var t3a = projOnSeg(ed.A, qHost.edges[3].A, qHost.edges[3].B);
      var t1b = projOnSeg(ed.B, qHost.edges[1].A, qHost.edges[1].B);
      var t3b = projOnSeg(ed.B, qHost.edges[3].A, qHost.edges[3].B);
      var t1a = projOnSeg(ed.A, qHost.edges[1].A, qHost.edges[1].B);
      if (t3a !== null && t1b !== null && t1b > 1e-4 && t1b < 1 - 1e-4 && Math.abs((1 - t3a) - t1b) < 1e-3) {
        insertParam(qHost.vBrk, t1b);
        aaPairs.push({ q1: qHost, e1: makeEdge(ed.A, ed.B, "u", false), q2: qEdgeOwner, e2: ed });
        return;
      }
      if (t3b !== null && t1a !== null && t1a > 1e-4 && t1a < 1 - 1e-4 && Math.abs((1 - t3b) - t1a) < 1e-3) {
        insertParam(qHost.vBrk, t1a);
        aaPairs.push({ q1: qHost, e1: makeEdge(ed.B, ed.A, "u", false), q2: qEdgeOwner, e2: ed });
      }
    }
    for (var i1 = 0; i1 < quadRecs.length; i1++) {
      var q1 = quadRecs[i1];
      for (var i2 = i1 + 1; i2 < quadRecs.length; i2++) {
        var q2 = quadRecs[i2];
        if (!boxHit(q1.box, q2.box)) { continue; }
        var matchedOuter = false;
        for (var e1 = 0; e1 < 4; e1++) {
          for (var e2 = 0; e2 < 4; e2++) {
            if (edgesOverlap(q1.edges[e1], q2.edges[e2])) {
              aaPairs.push({ q1: q1, e1: q1.edges[e1], q2: q2, e2: q2.edges[e2] });
              matchedOuter = true;
            }
          }
        }
        if (!matchedOuter) {
          for (var e2t = 0; e2t < 4; e2t++) {
            if (boxHit(q1.box, q2.edges[e2t].box)) { tryAddInteriorTLine(q1, q2, q2.edges[e2t]); }
          }
          for (var e1t = 0; e1t < 4; e1t++) {
            if (boxHit(q2.box, q1.edges[e1t].box)) { tryAddInteriorTLine(q2, q1, q1.edges[e1t]); }
          }
        }
      }
    }

    var amPairs = [];
    for (var qi = 0; qi < quadRecs.length; qi++) {
      var qr = quadRecs[qi];
      for (var mj = 0; mj < memRecs.length; mj++) {
        var mr = memRecs[mj];
        if (!boxHit(qr.box, mr.edge.box)) { continue; }
        for (var eq = 0; eq < 4; eq++) {
          if (edgesOverlap(qr.edges[eq], mr.edge)) {
            amPairs.push({ q: qr, e: qr.edges[eq], m: mr });
          }
        }
      }
    }

    function syncEdgeParams(srcArr, srcEdge, dstArr, dstEdge) {
      var changed = false;
      for (var k = 0; k < srcArr.length; k++) {
        var s = srcEdge.flip ? (1 - srcArr[k]) : srcArr[k];
        var pt = [
          srcEdge.A[0] + (srcEdge.B[0] - srcEdge.A[0]) * s,
          srcEdge.A[1] + (srcEdge.B[1] - srcEdge.A[1]) * s,
          srcEdge.A[2] + (srcEdge.B[2] - srcEdge.A[2]) * s
        ];
        var tDst = projOnSeg(pt, dstEdge.A, dstEdge.B);
        if (tDst !== null && tDst > 1e-4 && tDst < 1 - 1e-4) {
          var pDst = dstEdge.flip ? (1 - tDst) : tDst;
          if (insertParam(dstArr, pDst)) { changed = true; }
        }
      }
      return changed;
    }

    // 3A) 阶段一：仅在共边面之间传播「拓扑硬断点」（含部分重叠边端点与共边杆端点），不传播等分网格点
    for (var pj0 = 0; pj0 < amPairs.length; pj0++) {
      var mp0 = amPairs[pj0];
      var brkQ0 = mp0.e.axis === "u" ? mp0.q.uBrk : mp0.q.vBrk;
      syncEdgeParams([0, 1], mp0.m.edge, brkQ0, mp0.e);
    }
    for (var bPass = 0; bPass < 6; bPass++) {
      var bChg = false;
      for (var pi0 = 0; pi0 < aaPairs.length; pi0++) {
        var ap0 = aaPairs[pi0];
        var b1 = ap0.e1.axis === "u" ? ap0.q1.uBrk : ap0.q1.vBrk;
        var b2 = ap0.e2.axis === "u" ? ap0.q2.uBrk : ap0.q2.vBrk;
        if (syncEdgeParams(b1, ap0.e1, b2, ap0.e2)) { bChg = true; }
        if (syncEdgeParams(b2, ap0.e2, b1, ap0.e1)) { bChg = true; }
      }
      if (!bChg) { break; }
    }

    // 3B) 阶段二：按收敛后的硬断点区间初始化每段等分数，并通过区间取大 (max) 协调共边密度，彻底消除异分母并集产生的狭长碎条单元
    for (var qk = 0; qk < quadRecs.length; qk++) {
      var qRec = quadRecs[qk];
      qRec.uCnts = initAxisCounts(qRec.uBrk, qRec.Lu, qRec.spec.nx, qRec.spec.hmaxUsed);
      qRec.vCnts = initAxisCounts(qRec.vBrk, qRec.Lv, qRec.spec.ny, qRec.spec.hmaxUsed);
    }

    // 共边杆件的最小等分数约束（只提升对应区间等分数，绝不向壳面注入不兼容分数点）
    for (var pjm = 0; pjm < amPairs.length; pjm++) {
      var mpm = amPairs[pjm];
      if (!(mpm.m.nTarget > 1)) { continue; }
      var qm = mpm.q, em = mpm.e;
      var brkM = em.axis === "u" ? qm.uBrk : qm.vBrk;
      var cntM = em.axis === "u" ? qm.uCnts : qm.vCnts;
      var Lm = em.axis === "u" ? qm.Lu : qm.Lv;
      var covIdx = [], covSum = 0, totM = 0;
      for (var km = 0; km < cntM.length; km++) {
        totM += cntM[km];
        var pmMid = 0.5 * (brkM[km] + brkM[km + 1]);
        var smMid = em.flip ? (1 - pmMid) : pmMid;
        var ptMid = [
          em.A[0] + (em.B[0] - em.A[0]) * smMid,
          em.A[1] + (em.B[1] - em.A[1]) * smMid,
          em.A[2] + (em.B[2] - em.A[2]) * smMid
        ];
        var tOnM = projOnSeg(ptMid, mpm.m.edge.A, mpm.m.edge.B);
        if (tOnM !== null && tOnM > 1e-4 && tOnM < 1 - 1e-4) {
          covIdx.push(km);
          covSum += cntM[km];
        }
      }
      while (covIdx.length && covSum < mpm.m.nTarget && totM < 50) {
        var bestCi = covIdx[0], bestCL = -1;
        for (var ci2 = 0; ci2 < covIdx.length; ci2++) {
          var idxK = covIdx[ci2];
          var cLen = (brkM[idxK + 1] - brkM[idxK]) * Lm / cntM[idxK];
          if (cLen > bestCL) { bestCL = cLen; bestCi = idxK; }
        }
        cntM[bestCi]++;
        covSum++;
        totM++;
      }
    }

    function findIntervalIdx(brk, pVal) {
      for (var k = 0; k < brk.length - 1; k++) {
        if (pVal >= brk[k] - 1e-5 && pVal <= brk[k + 1] + 1e-5) { return k; }
      }
      return -1;
    }
    function syncEdgeCounts(brk1, cnt1, e1, brk2, cnt2, e2) {
      var changed = false;
      var tot1 = 0, tot2 = 0, ti0;
      for (ti0 = 0; ti0 < cnt1.length; ti0++) { tot1 += cnt1[ti0]; }
      for (ti0 = 0; ti0 < cnt2.length; ti0++) { tot2 += cnt2[ti0]; }
      for (var k1 = 0; k1 < cnt1.length; k1++) {
        var pMid1 = 0.5 * (brk1[k1] + brk1[k1 + 1]);
        var s1 = e1.flip ? (1 - pMid1) : pMid1;
        var pt1 = [
          e1.A[0] + (e1.B[0] - e1.A[0]) * s1,
          e1.A[1] + (e1.B[1] - e1.A[1]) * s1,
          e1.A[2] + (e1.B[2] - e1.A[2]) * s1
        ];
        var t2 = projOnSeg(pt1, e2.A, e2.B);
        if (t2 === null || t2 <= 1e-4 || t2 >= 1 - 1e-4) { continue; }
        var p2 = e2.flip ? (1 - t2) : t2;
        var k2 = findIntervalIdx(brk2, p2);
        if (k2 < 0) { continue; }
        var targetC = Math.max(cnt1[k1], cnt2[k2]);
        if (cnt1[k1] < targetC && tot1 + (targetC - cnt1[k1]) <= 50) {
          tot1 += (targetC - cnt1[k1]);
          cnt1[k1] = targetC;
          changed = true;
        }
        if (cnt2[k2] < targetC && tot2 + (targetC - cnt2[k2]) <= 50) {
          tot2 += (targetC - cnt2[k2]);
          cnt2[k2] = targetC;
          changed = true;
        }
      }
      return changed;
    }

    for (var cPass = 0; cPass < 6; cPass++) {
      var cChg = false;
      for (var pi1 = 0; pi1 < aaPairs.length; pi1++) {
        var ap1 = aaPairs[pi1];
        var br1 = ap1.e1.axis === "u" ? ap1.q1.uBrk : ap1.q1.vBrk;
        var cn1 = ap1.e1.axis === "u" ? ap1.q1.uCnts : ap1.q1.vCnts;
        var br2 = ap1.e2.axis === "u" ? ap1.q2.uBrk : ap1.q2.vBrk;
        var cn2 = ap1.e2.axis === "u" ? ap1.q2.uCnts : ap1.q2.vCnts;
        if (syncEdgeCounts(br1, cn1, ap1.e1, br2, cn2, ap1.e2)) { cChg = true; }
        if (syncEdgeCounts(br2, cn2, ap1.e2, br1, cn1, ap1.e1)) { cChg = true; }
      }
      if (!cChg) { break; }
    }

    // 3C) 阶段三：在每个硬断点区间内均匀展开最终参数网格
    for (var qg = 0; qg < quadRecs.length; qg++) {
      quadRecs[qg].us = expandAxisParams(quadRecs[qg].uBrk, quadRecs[qg].uCnts);
      quadRecs[qg].vs = expandAxisParams(quadRecs[qg].vBrk, quadRecs[qg].vCnts);
    }

    // 3D) 阶段四：共边杆件直接采用相邻壳边的干净均匀节点（非重叠自由段仍保留自身均匀细分）
    var memAttached = {};
    for (var pj2 = 0; pj2 < amPairs.length; pj2++) {
      var mp2 = amPairs[pj2];
      var mid2 = mp2.m.id;
      if (!memAttached[mid2]) { memAttached[mid2] = { m: mp2.m, pts: [0, 1], covs: [] }; }
      var arrQ2 = mp2.e.axis === "u" ? mp2.q.us : mp2.q.vs;
      syncEdgeParams(arrQ2, mp2.e, memAttached[mid2].pts, mp2.m.edge);
      var mEd = mp2.m.edge;
      var tQA = ((mp2.e.A[0] - mEd.A[0]) * mEd.ux + (mp2.e.A[1] - mEd.A[1]) * mEd.uy + (mp2.e.A[2] - mEd.A[2]) * mEd.uz) / mEd.L;
      var tQB = ((mp2.e.B[0] - mEd.A[0]) * mEd.ux + (mp2.e.B[1] - mEd.A[1]) * mEd.uy + (mp2.e.B[2] - mEd.A[2]) * mEd.uz) / mEd.L;
      var loC = Math.max(0, Math.min(tQA, tQB));
      var hiC = Math.min(1, Math.max(tQA, tQB));
      if (hiC - loC > 1e-4) { memAttached[mid2].covs.push([loC, hiC]); }
    }
    Object.keys(memAttached).forEach(function (midK) {
      var infoM = memAttached[midK];
      var ptsM = infoM.pts;
      // 对未被任何壳边覆盖的自由段补齐均匀杆件细分
      if (infoM.m.nTarget > 1) {
        var basePts = ptsM.slice();
        for (var bi = 0; bi < basePts.length - 1; bi++) {
          var a0 = basePts[bi], b0 = basePts[bi + 1], mid0 = 0.5 * (a0 + b0);
          var isCovered = infoM.covs.some(function (iv) { return mid0 >= iv[0] - 1e-4 && mid0 <= iv[1] + 1e-4; });
          if (!isCovered) {
            var nSeg = Math.max(1, Math.round((b0 - a0) * infoM.m.nTarget));
            for (var sj = 1; sj < nSeg; sj++) {
              insertParam(ptsM, a0 + (b0 - a0) * (sj / nSeg));
            }
          }
        }
      }
      infoM.m.ts = ptsM;
    });

    // 三角形面与共边杆件协调（取最大等分数）
    var triKeys = Object.keys(triRecs);
    for (var ti = 0; ti < triKeys.length; ti++) {
      var tr = triRecs[triKeys[ti]];
      for (var mtk = 0; mtk < memRecs.length; mtk++) {
        var mt = memRecs[mtk];
        if (!boxHit(tr.box, mt.edge.box)) { continue; }
        for (var te = 0; te < 3; te++) {
          var ted = tr.edges[te];
          if ((_dist3Arr(ted.A, mt.edge.A) < 1e-5 && _dist3Arr(ted.B, mt.edge.B) < 1e-5) ||
              (_dist3Arr(ted.A, mt.edge.B) < 1e-5 && _dist3Arr(ted.B, mt.edge.A) < 1e-5)) {
            var nT = Math.max(tr.n, mt.ts.length - 1);
            tr.n = nT;
            if (!memAttached[mt.id] && mt.ts.length - 1 < nT) {
              var uniTs = new Array(nT + 1);
              for (var st2 = 0; st2 <= nT; st2++) { uniTs[st2] = st2 / nT; }
              mt.ts = uniTs;
            }
          }
        }
      }
    }

    var areaPlan = {};
    for (var qa = 0; qa < quadRecs.length; qa++) {
      var qf = quadRecs[qa];
      areaPlan[qf.id] = { us: qf.us, vs: qf.vs, nx: qf.us.length - 1, ny: qf.vs.length - 1 };
    }
    for (var tk = 0; tk < triKeys.length; tk++) {
      var tf = triRecs[triKeys[tk]];
      areaPlan[tf.id] = { nx: tf.n, ny: tf.n };
    }
    var memPlan = {};
    for (var mk = 0; mk < memRecs.length; mk++) {
      memPlan[memRecs[mk].id] = memRecs[mk].ts;
    }
    return { areaPlan: areaPlan, memPlan: memPlan, interiorNodeConforms: interiorNodeConforms };
  }
  function triSubCells(corners, n) {
    n = Math.max(1, Math.min(50, n));
    var A = corners[0], B = corners[1], C = corners[2], map = {}, pts = [], tris = [];
    function key(i, j, k) { return i + "," + j + "," + k; }
    function idx(i, j, k) {
      var kk = key(i, j, k);
      if (map[kk] === undefined) {
        map[kk] = pts.length;
        pts.push([(A[0] * i + B[0] * j + C[0] * k) / n, (A[1] * i + B[1] * j + C[1] * k) / n]);
      }
      return map[kk];
    }
    var i, j, k;
    for (k = 0; k <= n; k++) {
      for (j = 0; j <= n - k; j++) {
        i = n - j - k; idx(i, j, k);
      }
    }
    for (k = 0; k < n; k++) {
      for (j = 0; j < n - k; j++) {
        i = n - j - k;
        tris.push([idx(i, j, k), idx(i - 1, j + 1, k), idx(i - 1, j, k + 1)]);
        if (j + k < n - 1) { tris.push([idx(i - 1, j + 1, k), idx(i - 2, j + 1, k + 1), idx(i - 1, j, k + 1)]); }
      }
    }
    var clean = [];
    tris.forEach(function (t) {
      if (t[0] !== undefined && t[1] !== undefined && t[2] !== undefined && t[0] !== t[1] && t[1] !== t[2] && t[0] !== t[2]) { clean.push(t); }
    });
    return { pts: pts, tris: clean.length ? clean : [[idx(n, 0, 0), idx(0, n, 0), idx(0, 0, n)]] };
  }
  function planeD(E, nu, kind) {
    if (kind === "strain") {
      var f = E * (1 - nu) / ((1 + nu) * (1 - 2 * nu));
      return [[f, f * nu / (1 - nu), 0], [f * nu / (1 - nu), f, 0], [0, 0, f * (1 - 2 * nu) / (2 * (1 - nu))]];
    }
    var f2 = E / (1 - nu * nu);
    return [[f2, f2 * nu, 0], [f2 * nu, f2, 0], [0, 0, f2 * (1 - nu) / 2]];
  }
  function q4Stiffness(coords, Dmat, t) {
    var g = 1 / Math.sqrt(3), ke = zeros(8, 8), B0 = null;
    [[-g, -g, 1], [g, -g, 1], [g, g, 1], [-g, g, 1]].forEach(function (gp) {
      var xi = gp[0], et = gp[1], w = gp[2];
      var dN = [
        [-(1 - et) / 4, -(1 - xi) / 4], [(1 - et) / 4, -(1 + xi) / 4],
        [(1 + et) / 4, (1 + xi) / 4], [-(1 + et) / 4, (1 - xi) / 4]
      ];
      var J = [[0, 0], [0, 0]], a;
      for (a = 0; a < 4; a++) {
        J[0][0] += dN[a][0] * coords[a][0]; J[0][1] += dN[a][0] * coords[a][1];
        J[1][0] += dN[a][1] * coords[a][0]; J[1][1] += dN[a][1] * coords[a][1];
      }
      var det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      if (Math.abs(det) < 1e-12) { return; }
      var inv = [[J[1][1] / det, -J[0][1] / det], [-J[1][0] / det, J[0][0] / det]];
      var B = zeros(3, 8);
      for (a = 0; a < 4; a++) {
        var dx = inv[0][0] * dN[a][0] + inv[0][1] * dN[a][1];
        var dy = inv[1][0] * dN[a][0] + inv[1][1] * dN[a][1];
        B[0][2 * a] = dx; B[1][2 * a + 1] = dy; B[2][2 * a] = dy; B[2][2 * a + 1] = dx;
      }
      var wt = t * Math.abs(det) * w;
      var DB = zeros(3, 8), r2, c2;
      for (r2 = 0; r2 < 3; r2++) { for (c2 = 0; c2 < 8; c2++) { DB[r2][c2] = Dmat[r2][0] * B[0][c2] + Dmat[r2][1] * B[1][c2] + Dmat[r2][2] * B[2][c2]; } }
      for (r2 = 0; r2 < 8; r2++) {
        for (c2 = 0; c2 < 8; c2++) {
          var s = B[0][r2] * DB[0][c2] + B[1][r2] * DB[1][c2] + B[2][r2] * DB[2][c2];
          ke[r2][c2] += s * wt;
        }
      }
    });
    (function () {
      var dN = [[-0.25, -0.25], [0.25, -0.25], [0.25, 0.25], [-0.25, 0.25]];
      var J = [[0, 0], [0, 0]], a;
      for (a = 0; a < 4; a++) {
        J[0][0] += dN[a][0] * coords[a][0]; J[0][1] += dN[a][0] * coords[a][1];
        J[1][0] += dN[a][1] * coords[a][0]; J[1][1] += dN[a][1] * coords[a][1];
      }
      var det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      if (Math.abs(det) < 1e-12) { B0 = zeros(3, 8); return; }
      var inv = [[J[1][1] / det, -J[0][1] / det], [-J[1][0] / det, J[0][0] / det]];
      B0 = zeros(3, 8);
      for (a = 0; a < 4; a++) {
        var dx = inv[0][0] * dN[a][0] + inv[0][1] * dN[a][1];
        var dy = inv[1][0] * dN[a][0] + inv[1][1] * dN[a][1];
        B0[0][2 * a] = dx; B0[1][2 * a + 1] = dy; B0[2][2 * a] = dy; B0[2][2 * a + 1] = dx;
      }
    })();
    return { ke: ke, B0: B0 };
  }
  function cstStiffness(coords, Dmat, t) {
    var x1 = coords[0][0], y1 = coords[0][1], x2 = coords[1][0], y2 = coords[1][1], x3 = coords[2][0], y3 = coords[2][1];
    var det = (x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1), A = Math.abs(det) / 2;
    if (A < 1e-12) { return { ke: zeros(6, 6), B: zeros(3, 6), area: 0 }; }
    var b1 = y2 - y3, b2 = y3 - y1, b3 = y1 - y2, c1 = x3 - x2, c2 = x1 - x3, c3 = x2 - x1;
    var B = [[b1, 0, b2, 0, b3, 0], [0, c1, 0, c2, 0, c3], [c1, b1, c2, b2, c3, b3]].map(function (row) { return row.map(function (v) { return v / det; }); });
    var DB = zeros(3, 6), r, c;
    for (r = 0; r < 3; r++) { for (c = 0; c < 6; c++) { DB[r][c] = Dmat[r][0] * B[0][c] + Dmat[r][1] * B[1][c] + Dmat[r][2] * B[2][c]; } }
    var ke = zeros(6, 6);
    for (r = 0; r < 6; r++) { for (c = 0; c < 6; c++) { ke[r][c] = (B[0][r] * DB[0][c] + B[1][r] * DB[1][c] + B[2][r] * DB[2][c]) * t * A; } }
    return { ke: ke, B: B, area: A };
  }
  function q4N(xi, et) {
    return [(1 - xi) * (1 - et) / 4, (1 + xi) * (1 - et) / 4, (1 + xi) * (1 + et) / 4, (1 - xi) * (1 + et) / 4];
  }  /* ---------------- 杆单元矩阵 / 荷载 ---------------- */
  var GP = [-0.8611363116, -0.3399810436, 0.3399810436, 0.8611363116];
  var GW = [0.3478548451, 0.6521451549, 0.6521451549, 0.3478548451];
  function elemMatrices(x1, y1, x2, y2, EA, EI, GA) {
    var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy), c = dx / L, s = dy / L;
    var ea = EA / L;
    var phi = (GA > 0) ? 12 * EI / (GA * L * L) : 0, d1 = 1 + phi;
    var a = 12 * EI / (L * L * L * d1), b = 6 * EI / (L * L * d1), c1 = (4 + phi) * EI / (L * d1), c2 = (2 - phi) * EI / (L * d1);
    var kl = [
      [ea, 0, 0, -ea, 0, 0], [0, a, b, 0, -a, b], [0, b, c1, 0, -b, c2],
      [-ea, 0, 0, ea, 0, 0], [0, -a, -b, 0, a, -b], [0, b, c2, 0, -b, c1]
    ];
    var T = [
      [c, s, 0, 0, 0, 0], [-s, c, 0, 0, 0, 0], [0, 0, 1, 0, 0, 0],
      [0, 0, 0, c, s, 0], [0, 0, 0, -s, c, 0], [0, 0, 0, 0, 0, 1]
    ];
    var kg = zeros(6, 6);
    for (var i = 0; i < 6; i++) { for (var j = 0; j < 6; j++) { var sum = 0; for (var p = 0; p < 6; p++) { for (var q = 0; q < 6; q++) { sum += T[p][i] * kl[p][q] * T[q][j]; } } kg[i][j] = sum; } }
    return { kg: kg, kl: kl, T: T, L: L };
  }
  function hermiteShapes(x, L) { var t = x / L, t2 = t * t, t3 = t2 * t; return [1 - 3 * t2 + 2 * t3, L * (t - 2 * t2 + t3), 3 * t2 - 2 * t3, L * (-t2 + t3)]; }
  function hermiteTrans(x, L, p) { var N = hermiteShapes(x, L); return [0, N[0] * p, N[1] * p, 0, N[2] * p, N[3] * p]; }
  function intensity(ld, x) {
    if (ld.type === "udl") { return ld.q; }
    if (ld.type === "trap") { if (x < ld.c || x > ld.d) { return 0; } return (ld.q1 + (ld.q2 - ld.q1) * (x - ld.c) / ((ld.d - ld.c) || 1)); }
    return 0;
  }
  // 2D 杆件局部横向荷载与弯矩方向统一系数（与 3D beamAxes3D 及行业习惯严格对齐）：
  //   非竖杆(|ez|≤0.99)：正值始终指向 +Z 上侧（负值为重力向下，无论左→右或右→左建模）；
  //   竖杆(|ez|>0.99)：正值始终指向 +X 右侧（负值向左，无论下→上或上→下建模）。
  function loadSign2D(dx, dz) {
    var L = Math.hypot(dx, dz) || 1, ex = dx / L, ez = dz / L;
    return Math.abs(ez) <= 0.99 ? (ex >= 0 ? 1 : -1) : (ez >= 0 ? -1 : 1);
  }
  function elemLoadVector(el, memLoads) {
    var p = [0, 0, 0, 0, 0, 0], loads = (memLoads || {})[el.key] || [], xa = el.xa, Ls = el.Lsub;
    var phi = (el.gaUse > 1e-12 && el.eiUse > 1e-12 && Ls > 1e-12) ? (12 * el.eiUse / (el.gaUse * Ls * Ls)) : 0;
    var sgn = (el.loadSign != null) ? el.loadSign : loadSign2D(el.member ? el.member.ux : 1, el.member ? (el.member.uz != null ? el.member.uz : el.member.uy) : 0);
    loads.forEach(function (ld) {
      if (ld.type === "point") {
        if ((ld.a >= xa - 1e-9) && (ld.a < xa + Ls - 1e-9 || xa + Ls >= el.member.L - 1e-9)) {
          var Np = timoShapes(clamp(ld.a - xa, 0, Ls), Ls, phi), pv = ld.P * sgn;
          p[1] += Np[0] * pv; p[2] += Np[1] * pv; p[4] += Np[2] * pv; p[5] += Np[3] * pv;
        }
      } else {
        var s0 = xa, s1 = xa + Ls;
        if (ld.type === "trap") { s0 = Math.max(ld.c, xa); s1 = Math.min(ld.d, xa + Ls); }
        if (s1 <= s0) { return; }
        for (var k = 0; k < 4; k++) {
          var x = 0.5 * (s1 - s0) * GP[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = intensity(ld, x) * sgn;
          if (q === 0) { continue; }
          var N = timoShapes(x - xa, Ls, phi), wj = q * jac * GW[k];
          p[1] += N[0] * wj; p[2] += N[1] * wj; p[4] += N[2] * wj; p[5] += N[3] * wj;
        }
      }
    });
    return p;
  }
  function loadResultants(mem, x0, x1, memLoads, loadSign) {
    var A = 0, Bb = 0, loads = (memLoads || {})[mem.id] || [];
    var sgn = (loadSign != null) ? loadSign : loadSign2D(mem ? mem.ux : 1, mem ? (mem.uz != null ? mem.uz : mem.uy) : 0);
    loads.forEach(function (ld) {
      if (ld.type === "point") { if (ld.a > x0 && ld.a <= x1) { A += ld.P * sgn; Bb += ld.P * sgn * ld.a; } return; }
      var s0, s1;
      if (ld.type === "udl") { s0 = Math.max(0, x0); s1 = Math.min(mem.L, x1); } else { s0 = Math.max(ld.c, x0); s1 = Math.min(ld.d, x1); }
      if (s1 <= s0) { return; }
      for (var k = 0; k < 4; k++) {
        var x = 0.5 * (s1 - s0) * GP[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = intensity(ld, x) * sgn;
        A += q * jac * GW[k]; Bb += q * x * jac * GW[k];
      }
    });
    return { A: A, Bb: Bb };
  }

  /* ---------------- 壳剖面切割 / 壳梁壳柱（分析侧） ---------------- */
  function clipSegPoly(ax, ay, bx, by, poly) {
    var t0 = 0, t1 = 1, dx = bx - ax, dy = by - ay, i;
    var cx = 0, cy = 0;
    for (i = 0; i < poly.length; i++) { cx += poly[i][0]; cy += poly[i][1]; }
    cx /= poly.length; cy /= poly.length;
    for (i = 0; i < poly.length; i++) {
      var p = poly[i], q = poly[(i + 1) % poly.length];
      var ex = q[0] - p[0], ey = q[1] - p[1];
      var nx = -ey, ny = ex;
      if (nx * (cx - p[0]) + ny * (cy - p[1]) < 0) { nx = -nx; ny = -ny; }
      var denom = nx * dx + ny * dy, dist = nx * (ax - p[0]) + ny * (ay - p[1]);
      if (Math.abs(denom) < 1e-12) { if (dist < 0) { return null; } continue; }
      var t = -dist / denom;
      if (denom > 0) { if (t > t0) { t0 = t; } }
      else { if (t < t1) { t1 = t; } }
      if (t0 > t1) { return null; }
    }
    if (t1 < 0 || t0 > 1) { return null; }
    return [clamp(t0, 0, 1), clamp(t1, 0, 1)];
  }
  function cutY0(cut) { return (cut.z0 != null) ? cut.z0 : ((cut.y0 != null) ? cut.y0 : 0); }
  function cutY1(cut) { return (cut.z1 != null) ? cut.z1 : ((cut.y1 != null) ? cut.y1 : 0); }
  function cutCY(cut) { return (cut.cz != null) ? cut.cz : ((cut.cy != null) ? cut.cy : 0); }
  function cutGeom(cut) {
    var dx = cut.x1 - cut.x0, dy = cutY1(cut) - cutY0(cut), L = Math.hypot(dx, dy);
    if (!(L > 1e-12)) { return null; }
    var sx = dx / L, sy = dy / L;
    return { L: L, sx: sx, sy: sy, nx: -sy, ny: sx };
  }
  function integrateCuts(cuts, elems, all) {
    var out = {};
    (cuts || []).forEach(function (cut) {
      var g = cutGeom(cut);
      var res = { L: 0, Fn: 0, Fs: 0, M: 0, segs: [], hit: false, cax: cut.cx, cay: cutCY(cut) };
      if (!g || !elems || !all) { out[cut.id] = res; return; }
      res.L = g.L;
      elems.forEach(function (ae) {
        if (!ae.s) { return; }
        var poly = ae.g.map(function (gi) { return all[gi]; });
        var tt = clipSegPoly(cut.x0, cutY0(cut), cut.x1, cutY1(cut), poly);
        if (!tt) { return; }
        var a = tt[0] * g.L, b = tt[1] * g.L;
        if (!(b - a > 1e-12)) { return; }
        res.segs.push({ a: a, b: b, s: ae.s, t: ae.t || 0.2 });
        res.hit = true;
      });
      res.segs.sort(function (p, q) { return p.a - q.a; });
      if (res.hit && cut.cAuto !== false) {
        var mid = (res.segs[0].a + res.segs[res.segs.length - 1].b) / 2;
        cut.cx = cut.x0 + g.sx * mid; var _cy = cutY0(cut) + g.sy * mid; cut.cy = _cy; cut.cz = _cy;
      }
      res.cax = cut.cx; res.cay = cutCY(cut);
      res.segs.forEach(function (sg) {
        var len = sg.b - sg.a, s = sg.s, t = sg.t;
        var _sz = (s.sz != null) ? s.sz : s.sy, _txz = (s.txz != null) ? s.txz : s.txy;
        var tx = s.sx * g.nx + _txz * g.ny;
        var ty = _txz * g.nx + _sz * g.ny;
        res.Fn += (tx * g.nx + ty * g.ny) * t * len;
        res.Fs += (tx * g.sx + ty * g.sy) * t * len;
        var mx = cut.x0 + g.sx * (sg.a + sg.b) / 2, my = cutY0(cut) + g.sy * (sg.a + sg.b) / 2;
        res.M += ((mx - cut.cx) * ty - (my - cutCY(cut)) * tx) * t * len;
      });
      out[cut.id] = res;
    });
    return out;
  }
  function rectInfo(P) {
    if (!P || P.length < 4) { return null; }
    function dd(i, j) { return Math.hypot(P[j][0] - P[i][0], P[j][1] - P[i][1]); }
    var L01 = dd(0, 1), L12 = dd(1, 2), L23 = dd(2, 3), L30 = dd(3, 0);
    if (L01 < 1e-9 || L12 < 1e-9) { return null; }
    var tol = 0.02 * Math.max(L01, L12);
    if (Math.abs(L01 - L23) > tol || Math.abs(L12 - L30) > tol) { return null; }
    var D02 = Math.hypot(P[2][0] - P[0][0], P[2][1] - P[0][1]);
    var D13 = Math.hypot(P[3][0] - P[1][0], P[3][1] - P[1][1]);
    if (Math.abs(D02 - D13) > 0.02 * Math.max(D02, D13)) { return null; }
    var ux = (P[1][0] - P[0][0]) / L01, uy = (P[1][1] - P[0][1]) / L01;
    var vx = (P[3][0] - P[0][0]) / L30, vy = (P[3][1] - P[0][1]) / L30;
    if (Math.abs(ux * vx + uy * vy) > 0.05) { return null; }
    return { Lu: L01, Lv: L30, ux: ux, uy: uy, vx: vx, vy: vy };
  }
  function linInterp(xs, ys, x) {
    var n = xs.length, i, t;
    if (n === 0) { return 0; }
    if (n === 1) { return ys[0]; }
    if (x <= xs[0]) { i = 0; t = (x - xs[0]) / ((xs[1] - xs[0]) || 1e-12); return ys[0] + (ys[1] - ys[0]) * t; }
    if (x >= xs[n - 1]) { i = n - 2; t = (x - xs[n - 2]) / ((xs[n - 1] - xs[n - 2]) || 1e-12); return ys[n - 2] + (ys[n - 1] - ys[n - 2]) * t; }
    for (i = 0; i + 1 < n; i++) {
      if (x >= xs[i] && x <= xs[i + 1]) {
        t = (x - xs[i]) / ((xs[i + 1] - xs[i]) || 1e-12);
        return ys[i] + (ys[i + 1] - ys[i]) * t;
      }
    }
    return ys[n - 1];
  }
  function buildShellCuts(areas, grid, elems) {
    var cuts = [];
    areas.forEach(function (a) {
      if (!a || a.etype !== "shell" || !a.nodes || a.nodes.length !== 4) { return; }
      var g = grid[a.id];
      if (!g || !g.nx || !g.ny) { return; }
      var ri = rectInfo(g.P);
      if (!ri) { return; }
      var list = elems.filter(function (e) { return e.aid === a.id && e.s; });
      if (list.length !== g.nx * g.ny) { return; }
      var nx = g.nx, ny = g.ny, t = g.t || 0.2, Lu = ri.Lu, Lv = ri.Lv;
      var usG = (Array.isArray(g.us) && g.us.length === nx + 1) ? g.us : null;
      var vsG = (Array.isArray(g.vs) && g.vs.length === ny + 1) ? g.vs : null;
      var r, c;
      function duAt(c2) { return usG ? (usG[c2 + 1] - usG[c2]) * Lu : (Lu / nx); }
      function dvAt(r2) { return vsG ? (vsG[r2 + 1] - vsG[r2]) * Lv : (Lv / ny); }
      function uMidAt(c2) { return usG ? (usG[c2] + usG[c2 + 1]) * 0.5 * Lu : ((c2 + 0.5) * Lu / nx); }
      function vMidAt(r2) { return vsG ? (vsG[r2] + vsG[r2 + 1]) * 0.5 * Lv : ((r2 + 0.5) * Lv / ny); }
      function cs(r2, c2) { var e = list[r2 * nx + c2]; return e ? e.s : null; }
      var bu = [], bN = [], bV = [], bM = [];
      for (c = 0; c < nx; c++) {
        var N = 0, V = 0, M = 0;
        for (r = 0; r < ny; r++) {
          var s = cs(r, c);
          if (!s) { continue; }
          var dvr = dvAt(r), vmr = vMidAt(r);
          N += s.sx * t * dvr; V += ((s.txz != null) ? s.txz : s.txy) * t * dvr;
          M += -s.sx * t * (vmr - Lv / 2) * dvr;
        }
        bu.push(uMidAt(c)); bN.push(N); bV.push(V); bM.push(M);
      }
      var cv = [], cN = [], cV = [], cM = [];
      for (r = 0; r < ny; r++) {
        var N2 = 0, V2 = 0, M2 = 0;
        for (c = 0; c < nx; c++) {
          var s2 = cs(r, c);
          if (!s2) { continue; }
          var duc = duAt(c), umc = uMidAt(c);
          var _sy2 = (s2.sz != null) ? s2.sz : s2.sy, _tx2 = (s2.txz != null) ? s2.txz : s2.txy;
          N2 += _sy2 * t * duc; V2 += -_tx2 * t * duc;
          M2 += _sy2 * t * (umc - Lu / 2) * duc;
        }
        cv.push(vMidAt(r)); cN.push(N2); cV.push(V2); cM.push(M2);
      }
      var P = g.P;
      var b0 = [P[0][0] + ri.vx * Lv / 2, P[0][1] + ri.vy * Lv / 2];
      var b1 = [P[1][0] + ri.vx * Lv / 2, P[1][1] + ri.vy * Lv / 2];
      var c0 = [P[0][0] + ri.ux * Lu / 2, P[0][1] + ri.uy * Lu / 2];
      var c1 = [P[3][0] + ri.ux * Lu / 2, P[3][1] + ri.uy * Lu / 2];
      function series(xs, Ns, Vs, Ms, L) {
        var nS = Math.max(49, xs.length * 4), pts = [], i;
        var mN = 0, mV = 0, mM = 0;
        for (i = 0; i < nS; i++) {
          var x = L * i / (nS - 1);
          var qN = xs.length > 1 ? linInterp(xs, Ns, x) : (Ns[0] || 0);
          var qV = xs.length > 1 ? linInterp(xs, Vs, x) : (Vs[0] || 0);
          var qM = xs.length > 1 ? linInterp(xs, Ms, x) : (Ms[0] || 0);
          pts.push({ x: x, N: qN, V: qV, M: qM });
          mN = Math.max(mN, Math.abs(qN)); mV = Math.max(mV, Math.abs(qV)); mM = Math.max(mM, Math.abs(qM));
        }
        return { pts: pts, maxN: mN, maxV: mV, maxM: mM };
      }
      var bs = series(bu, bN, bV, bM, Lu), cs2 = series(cv, cN, cV, cM, Lv);
      function ends(pts) {
        if (!pts.length) { return { a: { N: 0, V: 0, M: 0 }, m: { N: 0, V: 0, M: 0 }, b: { N: 0, V: 0, M: 0 } }; }
        return { a: pts[0], m: pts[Math.floor(pts.length / 2)], b: pts[pts.length - 1] };
      }
      cuts.push({ aid: a.id, kind: "beam", L: Lu, t: t, p0: b0, p1: b1, pts: bs.pts, maxN: bs.maxN, maxV: bs.maxV, maxM: bs.maxM, ends: ends(bs.pts) });
      cuts.push({ aid: a.id, kind: "col", L: Lv, t: t, p0: c0, p1: c1, pts: cs2.pts, maxN: cs2.maxN, maxV: cs2.maxV, maxM: cs2.maxM, ends: ends(cs2.pts) });
    });
    return cuts;
  }  /* ---------------- 主入口：线弹性分析 ---------------- */
  function solveCore(ctx) {
    ctx = ctx || {};
    var model = ctx.model || { nodes: [], members: [], areas: [], cuts: [] };
    var C = {
      NSUB: ctx.NSUB != null ? ctx.NSUB : ((ctx.D && ctx.D.NSUB != null) ? ctx.D.NSUB : 1),
      AMESH: ctx.AMESH != null ? ctx.AMESH : ((ctx.D && ctx.D.AMESH != null) ? ctx.D.AMESH : 2),
      HMAX: ctx.HMAX != null ? Number(ctx.HMAX)
        : ((ctx.D && ctx.D.HMAX != null) ? Number(ctx.D.HMAX)
        : ((ctx.AMESH != null || (ctx.D && ctx.D.AMESH != null)) ? 0 : 1.0)),
      memStiff: ctx.memStiff || {}, memMat: ctx.memMat || {}, memSec: ctx.memSec || {},
      memReleases: ctx.memReleases || {}, memEcc: ctx.memEcc || {},
      stiffMods: ctx.stiffMods || null, memMods: ctx.memMods || {},
      pDelta: !!ctx.pDelta,
      pDeltaMaxIter: Math.max(1, clampInt(ctx.pDeltaMaxIter != null ? ctx.pDeltaMaxIter : 15, 1, 50)),
      pDeltaTol: (Number(ctx.pDeltaTol) > 0) ? Number(ctx.pDeltaTol) : 1e-4,
      soilM: Number(ctx.soilM) || 0,
      memLoads: ctx.memLoads || {}, nodeLoads: ctx.nodeLoads || {},
      areaMat: ctx.areaMat || {}, areaSec: ctx.areaSec || {}, areaLoads: ctx.areaLoads || {},
      memDiv: ctx.memDiv || {}, areaDiv: ctx.areaDiv || {},
      MATERIALS: ctx.MATERIALS || BUILTIN_MATERIALS,
      DEF_STIFF: ctx.DEF_STIFF || BUILTIN_DEF_STIFF
    };
    var _nodeMap2 = {};
    (model.nodes || []).forEach(function (n) { _nodeMap2[n.id] = n; });
    var _areaMap2 = {};
    (model.areas || []).forEach(function (a) { _areaMap2[a.id] = a; });
    function nodeById(id) { return _nodeMap2[id]; }
    function areaById(id) { return _areaMap2[id]; }
    /* 2D X-Z 统一适配：竖向 nv()（z 优先，兼容旧 y）；面外 yo()（有 z 时 y 为面外，否则 0） */
    function nv(n) { return (n && isFinite(n.z)) ? n.z : ((n && isFinite(n.y)) ? n.y : 0); }
    function yo(n) { return (n && isFinite(n.z)) ? ((isFinite(n.y)) ? n.y : 0) : 0; }
    function bcUZ(bc) { bc = bc || {}; return (bc.uz != null) ? bc.uz : ((bc.uy != null) ? bc.uy : false); }
    function bcRY(bc) { bc = bc || {}; return (bc.ry != null) ? bc.ry : ((bc.rz != null) ? bc.rz : false); }
    function nlFZ(nl) { nl = nl || {}; return (nl.fz != null) ? nl.fz : (nl.fy || 0); }
    function nlMY(nl) { nl = nl || {}; return (nl.my != null) ? nl.my : (nl.mz || 0); }
    function alQZ(ld) { ld = ld || {}; return (ld.qz != null) ? ld.qz : (ld.qy || 0); }
    function areaMatOf(aid) {
      return C.areaMat[aid] || { label: "C30", E: (C.MATERIALS.C30 || BUILTIN_MATERIALS.C30).E, nu: (C.MATERIALS.C30 || BUILTIN_MATERIALS.C30).nu };
    }
    function areaSecOf(aid) {
      var s = C.areaSec[aid];
      if (s) { return s; }
      var a = areaById(aid);
      return { kind: (a && a.etype === "shell") ? "shell-thin" : "stress", t: 0.2 };
    }
    function effFrameDiv(m) {
      var n = clampInt(C.NSUB, 1, 50), o = C.memDiv[m.id];
      if (o) {
        n = clampInt(o.n || n, 1, 50);
        if (o.lmax > 0 && m.L > 0) { n = Math.max(n, Math.ceil(m.L / o.lmax)); }
        n = clampInt(n, 1, 50);
      }
      if (isTaperedSec(C.memSec[m.id])) {
        var tapAuto = TAPER_MIN_SEG;
        if (m.L > 0 && TAPER_MIN_SUB_LEN > 0) {
          tapAuto = Math.max(1, Math.min(TAPER_MIN_SEG, Math.floor(m.L / TAPER_MIN_SUB_LEN + 1e-9)));
        }
        n = Math.max(n, tapAuto);
      }
      return n;
    }
    function nzS(n) { return yo(n); }
    function d3(a, b) { return Math.hypot(a.x - b.x, nv(a) - nv(b), yo(a) - yo(b)); }
    function effAreaDiv(a) {
      var pts = (a.nodes || []).map(nodeById).filter(Boolean).map(function (n) { return [n.x, yo(n), nv(n)]; });
      return computeAreaDivSpec(pts, C.areaDiv[a.id], C.HMAX, C.AMESH);
    }
    function stiffOf(m, tMid) {
      if (C.memStiff[m.id]) { return C.memStiff[m.id]; }
      var mat = C.memMat[m.id], sec = C.memSec[m.id];
      if (mat && sec) {
        var useSec = (tMid != null && isTaperedSec(sec)) ? sectionAtT(sec, tMid) : sec;
        var p = sectionProps(useSec);
        if (p && p.A > 0) {
          var G = mat.E / (2 * (1 + (mat.nu || 0.3)));
          return { EA: mat.E * p.A, EI: mat.E * p.I, GA: G * p.As };
        }
      }
      return C.DEF_STIFF[m.type] || C.DEF_STIFF.user;
    }
    /* 3D 判定（2D 平面为 X-Z，Y 为面外）：面外坐标/约束/荷载任一非零即走 solve3D；
     * 新方案（节点含 z）：面外 y≠0、bc.uy/rx/rz、荷载 fy/mx/mz、杆件跨越 y、面单元不等 y；
     * 旧方案（节点无 z，y 为竖向）：沿用旧判据（z≠0、bc.uz/rx/ry、荷载 fz/mx/my）。 */
    function is3DModel() {
      var ms = model.nodes || [], i;
      var schemeNew = ms.some(function (n) { return n && isFinite(n.z); });
      function yOut(t) { return schemeNew ? (((t) && isFinite(t.y)) ? t.y : 0) : (((t) && isFinite(t.z)) ? t.z : 0); }
      for (i = 0; i < ms.length; i++) {
        var n = ms[i];
        if (Math.abs(yOut(n)) > 1e-9) { return true; }
        var bc = n.bc || {};
        if (schemeNew) { if (bc.uy || bc.rx || bc.rz) { return true; } }
        else { if (bc.uz || bc.rx || bc.ry) { return true; } }
      }
      var nl;
      for (var k in C.nodeLoads) {
        nl = C.nodeLoads[k] || {};
        if (schemeNew) { if ((nl.fy || 0) || (nl.mx || 0) || (nl.mz || 0)) { return true; } }
        else { if ((nl.fz || 0) || (nl.mx || 0) || (nl.my || 0)) { return true; } }
      }
      function nb(id) { return (model.nodes || []).find(function (x) { return x.id === id; }); }
      for (i = 0; i < (model.members || []).length; i++) {
        var m = model.members[i], A = nb(m.a), B = nb(m.b);
        if (A && B && Math.abs(yOut(A) - yOut(B)) > 1e-9) { return true; }
      }
      for (i = 0; i < (model.areas || []).length; i++) {
        var a = model.areas[i], ys = (a.nodes || []).map(function (id) { var t = nb(id); return t ? yOut(t) : 0; });
        var y00 = ys.length ? ys[0] : 0;
        for (var j = 1; j < ys.length; j++) { if (Math.abs(ys[j] - y00) > 1e-9) { return true; } }
      }
      return false;
    }
    if (is3DModel()) { return solve3D(ctx, C, model); }

    var nodes = model.nodes || [];
    var all = [];
    var reg = {};
    // 分析节点合并：x,y,z 三向（兼容 2D 老数据 z 缺省 0）；精度 1e-6 与内置一致
    function ensureNode(x, y, z) {
      var zz = isFinite(z) ? z : 0;
      var k = (Math.round(x * 1e6) / 1e6) + "," + (Math.round(y * 1e6) / 1e6) + "," + (Math.round(zz * 1e6) / 1e6);
      if (reg[k] !== undefined) { return reg[k]; }
      reg[k] = all.length; all.push([x, y]); return reg[k];
    }
    var idx = {};
    nodes.forEach(function (n) { idx[n.id] = ensureNode(n.x, nv(n), yo(n)); });
    var elems = [];
    var areaElems = [];
    var areaGrid = {};
    var areaNodal = [];
    function nodalAcc(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sz: 0, txz: 0, vm: 0, s1: 0, nx: 0, n: 0, sy: 0, txy: 0, nz: 0, nxz: 0, ny: 0, nxy: 0 }; }
      return areaNodal[i];
    }

    (model.members || []).forEach(function (m) {
      var ia = idx[m.a], ib = idx[m.b];
      if (ia === undefined || ib === undefined) { return; }
      var A = all[ia], Bp = all[ib];
      var na = nodeById(m.a), nb = nodeById(m.b);
      var L3 = (na && nb) ? d3(na, nb) : Math.hypot(Bp[0] - A[0], Bp[1] - A[1]);
      var Lm = Math.hypot(Bp[0] - A[0], Bp[1] - A[1]);
      if (L3 > 1e-9) { m.L = L3; }
      if (Lm > 1e-9) { m.ux = (Bp[0] - A[0]) / Lm; m.uz = (Bp[1] - A[1]) / Lm; m.uy = m.uz; m.x1 = A[0]; m.z1 = A[1]; m.y1 = A[1]; }
    });

    var meshPlan2 = buildConformingMeshPlan(
      model, nodeById,
      function (n) { return [n.x, yo(n), nv(n)]; },
      function (a, P3) { return computeAreaDivSpec(P3, C.areaDiv[a.id], C.HMAX, C.AMESH); },
      effFrameDiv
    );
    var areaDivUse = meshPlan2.areaPlan, memPlan2 = meshPlan2.memPlan;

    (model.areas || []).forEach(function (a) {
      if (!a || a.etype === "slab") { return; }
      var corners = a.nodes.map(nodeById).filter(Boolean);
      if (corners.length < 3) { return; }
      var mat = areaMatOf(a.id), sec = areaSecOf(a.id);
      var Dmat = planeD(mat.E, mat.nu, sec.kind === "strain" || sec.kind === "shell-thick" ? "strain" : "stress");
      var t = Math.max(1e-6, sec.t || 0.2);
      var dv = areaDivUse[a.id] || effAreaDiv(a), nx = dv.nx, ny = dv.ny;
      if (corners.length >= 4) {
        var P = [corners[0], corners[1], corners[2], corners[3]].map(function (n) { return [n.x, nv(n)]; });
        var za = yo(corners[0]);
        var us = dv.us, vs = dv.vs;
        if (!us || us.length < 2) { us = []; for (var ui = 0; ui <= nx; ui++) { us.push(ui / nx); } }
        if (!vs || vs.length < 2) { vs = []; for (var vi = 0; vi <= ny; vi++) { vs.push(vi / ny); } }
        nx = us.length - 1; ny = vs.length - 1;
        var sub = quadSubCellsUV(P, us, vs), gid = [], r, c;
        for (r = 0; r <= ny; r++) {
          gid[r] = [];
          for (c = 0; c <= nx; c++) {
            var onCorner = (r === 0 && c === 0) ? 0 : (r === 0 && c === nx) ? 1 : (r === ny && c === nx) ? 2 : (r === ny && c === 0) ? 3 : -1;
            if (onCorner >= 0) { gid[r][c] = idx[a.nodes[onCorner]]; }
            else { gid[r][c] = ensureNode(sub.grid[r][c][0], sub.grid[r][c][1], za); }
          }
        }
        var outerG = [];
        for (c = 0; c <= nx; c++) { outerG.push(gid[0][c]); }
        for (r = 1; r <= ny; r++) { outerG.push(gid[r][nx]); }
        for (c = nx - 1; c >= 0; c--) { outerG.push(gid[ny][c]); }
        for (r = ny - 1; r >= 1; r--) { outerG.push(gid[r][0]); }
        areaGrid[a.id] = { nx: nx, ny: ny, us: us, vs: vs, outerG: outerG, P: P, t: t };
        sub.cells.forEach(function (cell) {
          var g = [gid[Math.floor(cell[0] / (nx + 1))][cell[0] % (nx + 1)], gid[Math.floor(cell[1] / (nx + 1))][cell[1] % (nx + 1)], gid[Math.floor(cell[2] / (nx + 1))][cell[2] % (nx + 1)], gid[Math.floor(cell[3] / (nx + 1))][cell[3] % (nx + 1)]];
          var coords = g.map(function (gi) { return all[gi]; });
          var q = q4Stiffness(coords, Dmat, t);
          areaElems.push({ aid: a.id, etype: a.etype, kind: "q4", g: g, B: q.B0, Dmat: Dmat, t: t });
        });
      } else {
        var P3 = [corners[0], corners[1], corners[2]].map(function (n) { return [n.x, nv(n)]; });
        var za3 = yo(corners[0]);
        var sub3 = triSubCells(P3, nx), gmap = [];
        sub3.pts.forEach(function (p) {
          var gi = -1, k;
          for (k = 0; k < 3; k++) {
            if (Math.hypot(p[0] - P3[k][0], p[1] - P3[k][1]) < 1e-9) { gi = idx[a.nodes[k]]; break; }
          }
          gmap.push(gi >= 0 ? gi : ensureNode(p[0], p[1], za3));
        });
        sub3.tris.forEach(function (tr) {
          var g = [gmap[tr[0]], gmap[tr[1]], gmap[tr[2]]];
          var coords = g.map(function (gi) { return all[gi]; });
          var cs = cstStiffness(coords, Dmat, t);
          areaElems.push({ aid: a.id, etype: a.etype, kind: "cst", g: g, B: cs.B, Dmat: Dmat, t: t });
        });
      }
    });

    var mMods2 = computeMemberModifiers(model, C);
    (model.members || []).forEach(function (m) {
      var ia = idx[m.a], ib = idx[m.b];
      if (ia === undefined || ib === undefined) { return; }
      var A = all[ia], Bp = all[ib];
      var mEcc2 = memberEccVec(C, m);
      var Aeff2 = [A[0] + mEcc2.eA[0], A[1] + mEcc2.eA[2]];
      var Beff2 = [Bp[0] + mEcc2.eB[0], Bp[1] + mEcc2.eB[2]];
      var Lm = Math.hypot(Beff2[0] - Aeff2[0], Beff2[1] - Aeff2[1]);
      if (Lm < 1e-9) { return; }   // 面外（Y向）杆件不参与 2D 内置求解（走 OpenSees 3D 路径），m.L 保留 3D 真长
      var na0 = nodeById(m.a), zm = na0 ? nzS(na0) : 0;
      m.L = Lm; m.ux = (Beff2[0] - Aeff2[0]) / Lm; m.uz = (Beff2[1] - Aeff2[1]) / Lm; m.uy = m.uz; m.x1 = Aeff2[0]; m.z1 = Aeff2[1]; m.y1 = Aeff2[1];
      var mod = mMods2[m.id] || { eiFactor: 1, gjFactor: 1, rigidA: 0, rigidB: 0 };
      var rA = Math.min(mod.rigidA || 0, 0.25 * Lm), rB = Math.min(mod.rigidB || 0, 0.25 * Lm);
      var ts = [], s;
      var plannedTs2 = memPlan2[m.id];
      if (plannedTs2 && plannedTs2.length >= 2) {
        for (s = 0; s < plannedTs2.length; s++) { ts.push(plannedTs2[s]); }
      } else {
        var n = clampInt(effFrameDiv(m), 1, 60);
        for (s = 0; s <= n; s++) { ts.push(s / n); }
      }
      if (rA > 1e-4) { ts.push(rA / Lm); }
      if (rB > 1e-4) { ts.push(1 - rB / Lm); }
      var minX2 = Math.min(Aeff2[0], Beff2[0]) - 1e-5, maxX2 = Math.max(Aeff2[0], Beff2[0]) + 1e-5;
      var minY2 = Math.min(Aeff2[1], Beff2[1]) - 1e-5, maxY2 = Math.max(Aeff2[1], Beff2[1]) + 1e-5;
      for (var gi = 0; gi < all.length; gi++) {
        if (gi === ia || gi === ib) { continue; }
        var gx2 = all[gi][0], gy2 = all[gi][1];
        if (gx2 < minX2 || gx2 > maxX2 || gy2 < minY2 || gy2 > maxY2) { continue; }
        var px = gx2 - Aeff2[0], py = gy2 - Aeff2[1];
        var proj = px * m.ux + py * m.uy;
        if (proj <= 1e-7 || proj >= Lm - 1e-7) { continue; }
        if (Math.abs(px * (-m.uy) + py * m.ux) < 1e-6) { ts.push(proj / Lm); }
      }
      ts.sort(function (x, y) { return x - y; });
      var tsU = [];
      for (s = 0; s < ts.length; s++) { if (!tsU.length || ts[s] - tsU[tsU.length - 1] > 1e-7) { tsU.push(ts[s]); } }
      if (tsU[0] > 1e-9) { tsU.unshift(0); }
      tsU[0] = 0;
      if (tsU[tsU.length - 1] < 1 - 1e-9) { tsU.push(1); }
      tsU[tsU.length - 1] = 1;
      var ids2 = tsU.map(function (tt) {
        if (tt <= 1e-9) { return ia; }
        if (tt >= 1 - 1e-9) { return ib; }
        return ensureNode(Aeff2[0] + (Beff2[0] - Aeff2[0]) * tt, Aeff2[1] + (Beff2[1] - Aeff2[1]) * tt, zm);
      });
      for (var k = 0; k + 1 < ids2.length; k++) {
        if (ids2[k] === ids2[k + 1]) { continue; }
        var xm = 0.5 * (tsU[k] + tsU[k + 1]) * Lm;
        var isRz = (rA > 1e-4 && xm < rA - 1e-6) || (rB > 1e-4 && xm > Lm - rB + 1e-6);
        elems.push({
          key: m.id, member: m, a: ids2[k], b: ids2[k + 1],
          xa: tsU[k] * Lm, Lsub: (tsU[k + 1] - tsU[k]) * Lm,
          tMid: 0.5 * (tsU[k] + tsU[k + 1]),
          isFirst: k === 0, isLast: (k + 1 === ids2.length - 1),
          isRigidZone: isRz, eiFactor: mod.eiFactor || 1, eaFactor: mod.eaFactor || 1
        });
      }
    });

    var ndof = all.length * 3;
    var K = new SparseSym(ndof);
    var zeroP6 = [0, 0, 0, 0, 0, 0];
    elems.forEach(function (el) {
      var p1 = all[el.a], p2 = all[el.b];
      var mEcc2a = memberEccVec(C, el.member);
      var exA = el.isFirst ? mEcc2a.eA[0] : 0, ezA = el.isFirst ? mEcc2a.eA[2] : 0;
      var exB = el.isLast ? mEcc2a.eB[0] : 0, ezB = el.isLast ? mEcc2a.eB[2] : 0;
      var p1Eff = [p1[0] + exA, p1[1] + ezA];
      var p2Eff = [p2[0] + exB, p2[1] + ezB];
      var st = stiffOf(el.member, el.tMid);
      var rzMul = el.isRigidZone ? 100 : 1;
      var eiUse = st.EI * (el.eiFactor || 1) * rzMul;
      var eaUse = st.EA * (el.eaFactor || 1) * rzMul, gaUse = st.GA * rzMul;
      var mm = elemMatrices(p1Eff[0], p1Eff[1], p2Eff[0], p2Eff[1], eaUse, eiUse, gaUse);
      var klRaw = mm.kl;
      var klUse = klRaw;
      var relDofs = null;
      var rel = C.memReleases[el.key] || el.member.releases || null;
      if (rel || el.member.releaseA || el.member.releaseB) {
        var rDofs = [];
        if (el.isFirst && ((rel && (rel.startM || rel.startMz || rel.releaseA)) || el.member.releaseA)) { rDofs.push(2); }
        if (el.isLast && ((rel && (rel.endM || rel.endMz || rel.releaseB)) || el.member.releaseB)) { rDofs.push(5); }
        if (rDofs.length) {
          relDofs = rDofs;
          var cond = condenseLocalSystem(klRaw, zeroP6, rDofs);
          klUse = cond.kl;
        }
      }
      var Tuse = mm.T;
      if (exA || ezA || exB || ezB) { Tuse = matMul(Tuse, eccMat2D(exA, ezA, exB, ezB)); }
      el.eccA = (exA || ezA) ? [exA, 0, ezA] : null;
      el.eccB = (exB || ezB) ? [exB, 0, ezB] : null;
      var Tt = transpose(Tuse);
      var kgUse = matMul(matMul(Tt, klUse), Tuse);
      el.kl = klUse; el.klRaw = klRaw; el.relDofs = relDofs; el.T = Tuse; el.Tt = Tt;
      el.loadSign = loadSign2D(p2Eff[0] - p1Eff[0], p2Eff[1] - p1Eff[1]);
      el.eiUse = eiUse; el.gaUse = gaUse;
      var map = [3 * el.a, 3 * el.a + 1, 3 * el.a + 2, 3 * el.b, 3 * el.b + 1, 3 * el.b + 2];
      K.addBlock(map, kgUse);
    });

    areaElems.forEach(function (ae) {
      var coords = ae.g.map(function (gi) { return all[gi]; });
      var ke;
      if (ae.kind === "q4") { ke = q4Stiffness(coords, ae.Dmat, ae.t).ke; }
      else { ke = cstStiffness(coords, ae.Dmat, ae.t).ke; }
      ae.ke = ke;
      var nn = ae.g.length, map2 = [];
      for (var a2 = 0; a2 < nn; a2++) { map2.push(3 * ae.g[a2], 3 * ae.g[a2] + 1); }
      K.addBlock(map2, ke);
    });

    var fixed = {}, supportFixed = {}, free = [];
    nodes.forEach(function (n) {
      var ni = idx[n.id];
      var bc = n.bc || {};
      if (bc.ux) { fixed[3 * ni] = true; supportFixed[3 * ni] = true; }
      if (bcUZ(bc)) { fixed[3 * ni + 1] = true; supportFixed[3 * ni + 1] = true; }
      if (bcRY(bc)) { fixed[3 * ni + 2] = true; supportFixed[3 * ni + 2] = true; }
      // 节点弹性弹簧（kx, kz, kry）
      var sp = n.springs;
      if (sp) {
        if (sp.kx > 0) { K.add(3 * ni, 3 * ni, sp.kx); }
        if (sp.kz > 0) { K.add(3 * ni + 1, 3 * ni + 1, sp.kz); }
        if (sp.kry > 0) { K.add(3 * ni + 2, 3 * ni + 2, sp.kry); }
      }
    });
    (function () {
      var rz2 = {}, md2 = 0, d2;
      elems.forEach(function (el) { if (el.isRigidZone) { rz2[el.a] = true; rz2[el.b] = true; } });
      for (d2 = 0; d2 < ndof; d2++) { if (!rz2[Math.floor(d2 / 3)]) { md2 = Math.max(md2, Math.abs(K.diag[d2])); } }
      if (md2 <= 0) { for (d2 = 0; d2 < ndof; d2++) { md2 = Math.max(md2, Math.abs(K.diag[d2])); } }
      var eps = md2 * 1e-12;
      for (var d = 0; d < ndof; d++) { if (!fixed[d] && Math.abs(K.diag[d]) <= eps) { fixed[d] = true; } }
    })();
    for (var d = 0; d < ndof; d++) { if (!fixed[d]) { free.push(d); } }

    if (ctx && ctx._returnBeforeFactor) {
      return {
        is3D: false, K: K, free: free, stride: 3, ndof: ndof,
        finalize: function (fac) {
          factor2 = fac;
          return { is3D: false, ndof: ndof, factor: factor2, solveCase: evalLoadCase2D };
        }
      };
    }
    var factor2 = (ctx && ctx._preFactor) || factorizeSparseSym(K, free, 3, ndof, ctx && ctx._onProgress);

    function evalLoadCase2D(loadCtx) {
      var mLoads = (loadCtx && loadCtx.memLoads) || {};
      var nLoads = (loadCtx && loadCtx.nodeLoads) || {};
      var aLoads = (loadCtx && loadCtx.areaLoads) || {};
      var F = new Float64Array(ndof);
      nodes.forEach(function (n) {
        var nl = nLoads[n.id], ni = idx[n.id];
        if (nl) { F[3 * ni] += nl.fx || 0; F[3 * ni + 1] += nlFZ(nl); F[3 * ni + 2] -= nlMY(nl); }
      });
      var caseElems = elems.map(function (el0) {
        var el = Object.assign({}, el0);
        var pRaw = elemLoadVector(el, mLoads);
        var pUse = pRaw;
        if (el.relDofs && el.relDofs.length) {
          el.pRaw = pRaw;
          pUse = condenseLocalSystem(el.klRaw, pRaw, el.relDofs).pl;
        }
        el.p = pUse;
        var pg = matVec(el.Tt, pUse);
        var map = [3 * el.a, 3 * el.a + 1, 3 * el.a + 2, 3 * el.b, 3 * el.b + 1, 3 * el.b + 2];
        for (var i = 0; i < 6; i++) { F[map[i]] += pg[i]; }
        return el;
      });
      var caseAreas = areaElems.map(function (ae0) { return Object.assign({}, ae0); });
      caseAreas.forEach(function (ae) {
        var ld = aLoads[ae.aid];
        if (!ld || (!ld.qx && !ld.qy && !ld.qz)) { return; }
        var qx = ld.qx || 0, qy = alQZ(ld);
        if (ae.kind === "q4") {
          var coords = ae.g.map(function (gi) { return all[gi]; });
          var g = 1 / Math.sqrt(3);
          [[-g, -g, 1], [g, -g, 1], [g, g, 1], [-g, g, 1]].forEach(function (gp) {
            var xi = gp[0], et = gp[1], w = gp[2], N = q4N(xi, et);
            var J = [[0, 0], [0, 0]], a;
            for (a = 0; a < 4; a++) {
              var dNx = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4][a];
              var dNe = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4][a];
              J[0][0] += dNx * coords[a][0]; J[0][1] += dNx * coords[a][1];
              J[1][0] += dNe * coords[a][0]; J[1][1] += dNe * coords[a][1];
            }
            var det = Math.abs(J[0][0] * J[1][1] - J[0][1] * J[1][0]);
            for (a = 0; a < 4; a++) {
              F[3 * ae.g[a]] += N[a] * qx * ae.t * det * w;
              F[3 * ae.g[a] + 1] += N[a] * qy * ae.t * det * w;
            }
          });
        } else {
          var p1 = all[ae.g[0]], p2 = all[ae.g[1]], p3 = all[ae.g[2]];
          var A3 = Math.abs((p2[0] - p1[0]) * (p3[1] - p1[1]) - (p3[0] - p1[0]) * (p2[1] - p1[1])) / 2;
          for (var a3 = 0; a3 < 3; a3++) {
            F[3 * ae.g[a3]] += qx * ae.t * A3 / 3;
            F[3 * ae.g[a3] + 1] += qy * ae.t * A3 / 3;
          }
        }
      });

      var u = factor2.solve(F);
      var ok = u.every(function (v) { return isFinite(v); });
      var pDeltaInfo = { enabled: false, iterations: 0, converged: true, failed: false, relErr: 0, ampRatio: 1.0, latAmpRatio: 1.0 };
      if (C.pDelta && ok && free.length > 0) {
        var maxU0 = 0, maxLat0 = 0;
        for (var ii0 = 0; ii0 < all.length; ii0++) {
          maxU0 = Math.max(maxU0, Math.hypot(u[3 * ii0], u[3 * ii0 + 1]));
          maxLat0 = Math.max(maxLat0, Math.abs(u[3 * ii0]));
        }
        var iters = 0, pMaxIt = C.pDeltaMaxIter || 15, pTol = C.pDeltaTol || 1e-4;
        var pConv = false, pFail = false, pRelErr = Infinity;
        var iterHist2 = [{ iter: 0, maxDispMm: maxU0 * 1000, maxLatMm: maxLat0 * 1000, relErr: null, ampRatio: 1.0, latAmpRatio: 1.0 }];
        for (var it = 0; it < pMaxIt; it++) {
          var Ktot = K.clone();
          caseElems.forEach(function (el) {
            var ue = [u[3 * el.a], u[3 * el.a + 1], u[3 * el.a + 2], u[3 * el.b], u[3 * el.b + 1], u[3 * el.b + 2]];
            var fl = matVec(el.kl, matVec(el.T, ue));
            var Ncurr = -(fl[0] - el.p[0]);
            if (Math.abs(Ncurr) < 1e-9) { return; }
            var kgLoc = beamKg2D(Ncurr, el.Lsub);
            if (el.relDofs && el.relDofs.length) {
              kgLoc = condenseKgWithElastic(el.klRaw, kgLoc, el.relDofs);
            }
            var kgGlob = matMul(matMul(el.Tt, kgLoc), el.T);
            var map = [3 * el.a, 3 * el.a + 1, 3 * el.a + 2, 3 * el.b, 3 * el.b + 1, 3 * el.b + 2];
            Ktot.addBlock(map, kgGlob);
          });
          var tmpFac2 = factorizeSparseSym(Ktot, free, 3, ndof, null, null, ctx && ctx.solverEngine, true);
          var uNext = tmpFac2.solve(F);
          if (tmpFac2 && typeof tmpFac2.dispose === "function") { tmpFac2.dispose(); }
          if (!uNext || !uNext.every(isFinite)) { pFail = true; break; }
          var diff = 0, norm = 1e-12;
          for (var dd2 = 0; dd2 < ndof; dd2++) { diff = Math.max(diff, Math.abs(uNext[dd2] - u[dd2])); norm = Math.max(norm, Math.abs(uNext[dd2])); }
          pRelErr = diff / norm;
          u = uNext; iters = it + 1;
          var curU2 = 0, curLat2 = 0;
          for (var iiStep2 = 0; iiStep2 < all.length; iiStep2++) {
            curU2 = Math.max(curU2, Math.hypot(u[3 * iiStep2], u[3 * iiStep2 + 1]));
            curLat2 = Math.max(curLat2, Math.abs(u[3 * iiStep2]));
          }
          iterHist2.push({
            iter: iters,
            maxDispMm: curU2 * 1000,
            maxLatMm: curLat2 * 1000,
            relErr: pRelErr,
            ampRatio: maxU0 > 1e-12 ? (curU2 / maxU0) : 1.0,
            latAmpRatio: maxLat0 > 1e-12 ? (curLat2 / maxLat0) : 1.0
          });
          if (pRelErr < pTol) { pConv = true; break; }
        }
        var maxU1 = 0, maxLat1 = 0;
        for (var ii1 = 0; ii1 < all.length; ii1++) {
          maxU1 = Math.max(maxU1, Math.hypot(u[3 * ii1], u[3 * ii1 + 1]));
          maxLat1 = Math.max(maxLat1, Math.abs(u[3 * ii1]));
        }
        pDeltaInfo = {
          enabled: true,
          iterations: iters,
          converged: pConv,
          failed: pFail,
          relErr: pRelErr,
          maxDisp0Mm: maxU0 * 1000,
          maxDisp1Mm: maxU1 * 1000,
          maxLat0Mm: maxLat0 * 1000,
          maxLat1Mm: maxLat1 * 1000,
          ampRatio: maxU0 > 1e-12 ? (maxU1 / maxU0) : 1.0,
          latAmpRatio: maxLat0 > 1e-12 ? (maxLat1 / maxLat0) : 1.0,
          iterHistory: iterHist2
        };
      }

      var maxM = 0, maxV = 0, maxN = 0, byMember = {};
      caseElems.forEach(function (el) {
        var ue = [u[3 * el.a], u[3 * el.a + 1], u[3 * el.a + 2], u[3 * el.b], u[3 * el.b + 1], u[3 * el.b + 2]];
        var ulNode = matVec(el.T, ue);
        if (el.relDofs && el.relDofs.length) {
          el.ulTrue = recoverReleasedLocalDisp(ulNode, el.klRaw, el.pRaw || el.p, el.relDofs);
        }
        var f = matVec(el.kl, ulNode);
        var fe = [f[0] - el.p[0], f[1] - el.p[1], f[2] - el.p[2], f[3] - el.p[3], f[4] - el.p[4], f[5] - el.p[5]];
        el.axial = -fe[0];
        maxN = Math.max(maxN, Math.abs(el.axial));
        var stTs = buildElemStations(el, mLoads, 12);
        var pts = [];
        var sgnM = (el.loadSign != null) ? el.loadSign : 1;
        for (var k = 0; k < stTs.length; k++) {
          var t = stTs[k];
          var R2 = loadResultants(el.member, el.xa, el.xa + t, mLoads, sgnM);
          var J = (el.xa + t) * R2.A - R2.Bb;
          var S = (fe[1] + R2.A) * sgnM;
          var Mo = -(fe[2] - fe[1] * t - J) * sgnM;
          pts.push({ t: t, S: S, M: Mo });
          maxM = Math.max(maxM, Math.abs(Mo)); maxV = Math.max(maxV, Math.abs(S));
        }
        // 精确捕捉跨内零剪力弯矩极值点（不改变常规站数，仅检查跨中极值）
        for (var kz = 0; kz + 1 < pts.length; kz++) {
          var sA = pts[kz].S, sB = pts[kz + 1].S;
          if (sA * sB < 0 && (pts[kz + 1].t - pts[kz].t) > 1e-5) {
            var tz = pts[kz].t + (pts[kz + 1].t - pts[kz].t) * (Math.abs(sA) / (Math.abs(sA) + Math.abs(sB)));
            var Rz = loadResultants(el.member, el.xa, el.xa + tz, mLoads, sgnM);
            var MzPeak = -(fe[2] - fe[1] * tz - ((el.xa + tz) * Rz.A - Rz.Bb)) * sgnM;
            maxM = Math.max(maxM, Math.abs(MzPeak));
          }
        }
        el.forces = pts;
        if (!byMember[el.key]) { byMember[el.key] = []; }
        byMember[el.key].push(el);
      });

      var maxVM = 0, maxSX = 0, caseAreaNodal = [];
      function nodalAccC(i) {
        if (!caseAreaNodal[i]) { caseAreaNodal[i] = { sx: 0, sz: 0, txz: 0, vm: 0, s1: 0, nx: 0, n: 0, sy: 0, txy: 0, nz: 0, nxz: 0, ny: 0, nxy: 0 }; }
        return caseAreaNodal[i];
      }
      caseAreas.forEach(function (ae) {
        var nn = ae.g.length, ue = [];
        for (var a4 = 0; a4 < nn; a4++) { ue.push(u[3 * ae.g[a4]], u[3 * ae.g[a4] + 1]); }
        var eps = [0, 0, 0], r3, c3;
        for (r3 = 0; r3 < 3; r3++) { var s3 = 0; for (c3 = 0; c3 < 2 * nn; c3++) { s3 += ae.B[r3][c3] * ue[c3]; } eps[r3] = s3; }
        var st = [0, 0, 0];
        for (r3 = 0; r3 < 3; r3++) { st[r3] = ae.Dmat[r3][0] * eps[0] + ae.Dmat[r3][1] * eps[1] + ae.Dmat[r3][2] * eps[2]; }
        var sx = st[0], sy = st[1], txy = st[2];
        var avg = (sx + sy) / 2, R = Math.hypot((sx - sy) / 2, txy);
        var s1 = avg + R, s2 = avg - R;
        var vm = Math.sqrt(Math.max(0, sx * sx - sx * sy + sy * sy + 3 * txy * txy));
        ae.s = { sx: sx, sz: sy, txz: txy, s1: s1, s2: s2, vm: vm, nx: sx * ae.t, nz: sy * ae.t, nxz: txy * ae.t,
                 sy: sy, txy: txy, ny: sy * ae.t, nxy: txy * ae.t };
        ae.cx = 0; ae.cy = 0; ae.cz = 0;
        for (var a5 = 0; a5 < nn; a5++) { ae.cx += all[ae.g[a5]][0]; ae.cy += all[ae.g[a5]][1]; }
        ae.cx /= nn; ae.cy /= nn; ae.cz = ae.cy;
        maxVM = Math.max(maxVM, Math.abs(vm)); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sy));
        for (var a6 = 0; a6 < nn; a6++) {
          var acc = nodalAccC(ae.g[a6]);
          acc.sx += sx; acc.sz += sy; acc.txz += txy; acc.vm += vm; acc.s1 += s1; acc.nx += sx * ae.t;
          acc.sy += sy; acc.txy += txy; acc.nz += sy * ae.t; acc.nxz += txy * ae.t; acc.ny += sy * ae.t; acc.nxy += txy * ae.t; acc.n++;
        }
      });

      var shellCuts = buildShellCuts(model.areas || [], areaGrid, caseAreas);
      var cutResults = integrateCuts(model.cuts || [], caseAreas, all);

      var maxDisp = 0;
      for (var i2 = 0; i2 < all.length; i2++) { maxDisp = Math.max(maxDisp, Math.hypot(u[3 * i2], u[3 * i2 + 1])); }
      if (ok && caseElems.length) {
        var tmpAna2 = { is3D: false, all: all, u: u, memLoads: mLoads };
        for (var e2 = 0; e2 < caseElems.length; e2++) {
          var ce2 = caseElems[e2];
          for (var s2 = 1; s2 <= 3; s2++) {
            var d2 = evalElemDisp(tmpAna2, ce2, ce2.Lsub * (s2 * 0.25), mLoads);
            maxDisp = Math.max(maxDisp, Math.hypot(d2[0], d2[2]));
          }
        }
      }
      var ys = nodes.map(function (n) { return nv(n); });
      var ymax = ys.length ? Math.max.apply(null, ys) : 0;
      var roof = 0, nr = 0;
      nodes.forEach(function (n) { if (Math.abs(nv(n) - ymax) < 1e-6) { roof += u[3 * idx[n.id]]; nr++; } });
      roof = nr ? roof / nr : 0;

      // 精确支座反力与外荷载静力平衡统计（R = K*u - F，稀疏点积 O(nnz)）
      var extFx = 0, extFz = 0, rxSum = 0, rzSum = 0, rmySum = 0, reactByNode = {};
      for (var iEq = 0; iEq < all.length; iEq++) {
        extFx += F[3 * iEq] || 0;
        extFz += F[3 * iEq + 1] || 0;
      }
      if (ok) {
        nodes.forEach(function (n) {
          var ni = idx[n.id], d0 = 3 * ni;
          if (!supportFixed[d0] && !supportFixed[d0 + 1] && !supportFixed[d0 + 2]) { return; }
          var rfx = supportFixed[d0] ? (K.rowDot(d0, u) - (F[d0] || 0)) : 0;
          var rfz = supportFixed[d0 + 1] ? (K.rowDot(d0 + 1, u) - (F[d0 + 1] || 0)) : 0;
          var rmy = supportFixed[d0 + 2] ? -(K.rowDot(d0 + 2, u) - (F[d0 + 2] || 0)) : 0;
          rxSum += rfx; rzSum += rfz; rmySum += rmy;
          reactByNode[n.id] = { rx: rfx, ry: 0, rz: rfz, rmx: 0, rmy: rmy, rmz: 0 };
        });
      }
      var reactions = {
        coordSys: "RHS-XYZ",
        extFx: extFx, extFy: 0, extFz: extFz,
        rx: rxSum, ry: 0, rz: rzSum, rmx: 0, rmy: rmySum, rmz: 0,
        errFx: extFx + rxSum, errFy: 0, errFz: extFz + rzSum,
        byNode: reactByNode
      };

      return {
        nodes: nodes, all: all, elems: caseElems, u: u, ok: ok, idx: idx, byMember: byMember,
        areaElems: caseAreas, areaNodal: caseAreaNodal, areaGrid: areaGrid, shellCuts: shellCuts,
        cutResults: cutResults, reactions: reactions, pDelta: pDeltaInfo, memLoads: mLoads,
        res: { roof: roof * 1000, maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxVM: maxVM, maxSX: maxSX, nNode: nodes.length, nMember: (model.members || []).length, nArea: (model.areas || []).length }
      };
    }

    if (ctx && ctx._returnSystem) {
      return {
        is3D: false, stride: 3, ndof: ndof, model: model, nodes: nodes, all: all, all3: all.map(function (p) { return [p[0], 0, p[1]]; }),
        idx: idx, elems: elems, areaElems: areaElems, areaGrid: areaGrid, Ksp: K, factor: factor2,
        fixed: fixed, supportFixed: supportFixed, free: free
      };
    }
    if (ctx && ctx._returnPrepared) {
      return { is3D: false, ndof: ndof, factor: factor2, solveCase: evalLoadCase2D };
    }
    return evalLoadCase2D(C);
  }

  /* ---------------- 3D 杆系求解（6 自由度/节点：ux,uy,uz,rx,ry,rz） ----------------
   * 触发条件见 solve() 内 is3DModel()。杆件为 3D Timoshenko 梁（轴向+扭转+双向弯剪变形），
   * 非竖向杆局部 y 取竖向平面内横向（梁均布即重力），竖向杆 y 取水平横向；
   * 杆件横向荷载（udl/point/trap）一律沿局部 y 施加（与 xara 真 3D 同坐标架）；
   * 面单元仅支承共 XY 平面（等 z）者（膜行为耦合 ux/uy），空间斜面跳过并计数
   * （精确解走 OpenSees 真 3D 路径）。位移 u stride=6，内力站含 N/Vy/Vz/T/My/Mz，
   * 其中 S=Vy、M=Mz 保持与 2D 同名字段兼容。
   */
  function solve3D(ctx, C, model) {
    var _nodeMap2 = {};
    (model.nodes || []).forEach(function (n) { _nodeMap2[n.id] = n; });
    var _areaMap2 = {};
    (model.areas || []).forEach(function (a) { _areaMap2[a.id] = a; });
    function nodeById(id) { return _nodeMap2[id]; }
    function areaById(id) { return _areaMap2[id]; }
    function nzS(n) { return (n && isFinite(n.z)) ? n.z : 0; }
    function d3(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, nzS(a) - nzS(b)); }
    function effFrameDiv(m) {
      var n = clampInt(C.NSUB, 1, 50), o = C.memDiv[m.id];
      if (o) {
        n = clampInt(o.n || n, 1, 50);
        if (o.lmax > 0 && m.L > 0) { n = Math.max(n, Math.ceil(m.L / o.lmax)); }
        n = clampInt(n, 1, 50);
      }
      if (isTaperedSec(C.memSec[m.id])) {
        var tapAuto = TAPER_MIN_SEG;
        if (m.L > 0 && TAPER_MIN_SUB_LEN > 0) {
          tapAuto = Math.max(1, Math.min(TAPER_MIN_SEG, Math.floor(m.L / TAPER_MIN_SUB_LEN + 1e-9)));
        }
        n = Math.max(n, tapAuto);
      }
      return n;
    }
    function effAreaDiv(a) {
      var pts = (a.nodes || []).map(nodeById).filter(Boolean).map(function (n) { return [n.x, n.y, nzS(n)]; });
      return computeAreaDivSpec(pts, C.areaDiv[a.id], C.HMAX, C.AMESH);
    }
    function areaMatOf(aid) {
      return C.areaMat[aid] || { label: "C30", E: (C.MATERIALS.C30 || BUILTIN_MATERIALS.C30).E, nu: (C.MATERIALS.C30 || BUILTIN_MATERIALS.C30).nu };
    }
    function areaSecOf(aid) {
      var s = C.areaSec[aid];
      if (s) { return s; }
      var a = areaById(aid);
      return { kind: (a && a.etype === "shell") ? "shell-thin" : "stress", t: 0.2 };
    }
    function stiff3Of(m, tMid) {
      var ov = C.memStiff[m.id];
      if (ov) { return { EA: ov.EA, EIz: ov.EI, EIy: ov.EI, GJ: 0.77 * ov.EI, GAy: ov.GA || 0, GAz: ov.GA || 0 }; }
      var mat = C.memMat[m.id], sec = C.memSec[m.id];
      if (mat && sec) {
        var useSec = (tMid != null && isTaperedSec(sec)) ? sectionAtT(sec, tMid) : sec;
        var p = sectionProps3D(useSec);
        if (p && p.A > 0) {
          var G = mat.E / (2 * (1 + (mat.nu || 0.3)));
          return { EA: mat.E * p.A, EIz: mat.E * p.Iz, EIy: mat.E * p.Iy, GJ: G * p.J, GAy: G * (p.Asy || p.As || 0), GAz: G * (p.Asz || p.As || 0) };
        }
      }
      var d = C.DEF_STIFF[m.type] || C.DEF_STIFF.user;
      return { EA: d.EA, EIz: d.EI, EIy: d.EI, GJ: 0.77 * d.EI, GAy: d.GA || 0, GAz: d.GA || 0 };
    }

    var nodes = model.nodes || [];
    var all = [], reg = {};
    function ensureNode(x, y, z) {
      var zz = isFinite(z) ? z : 0;
      var k = (Math.round(x * 1e6) / 1e6) + "," + (Math.round(y * 1e6) / 1e6) + "," + (Math.round(zz * 1e6) / 1e6);
      if (reg[k] !== undefined) { return reg[k]; }
      reg[k] = all.length; all.push([x, y, zz]); return reg[k];
    }
    var idx = {};
    nodes.forEach(function (n) { idx[n.id] = ensureNode(n.x, n.y, nzS(n)); });
    var elems = [], areaElems = [], areaGrid = {}, areaNodal = [], skippedArea3D = 0;
    function nodalAcc(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sy: 0, sz: 0, txy: 0, txz: 0, vm: 0, s1: 0, nx: 0, ny: 0, nz: 0, nxy: 0, nxz: 0, n: 0 }; }
      return areaNodal[i];
    }

    /* 杆件几何（3D 真长）+ 切分（NSUB/memDiv 等分 + 落杆分析节点投影） */
    (model.members || []).forEach(function (m) {
      var A = nodeById(m.a), B = nodeById(m.b);
      if (!A || !B) { return; }
      var mEcc3L = memberEccVec(C, m);
      var ax0 = A.x + mEcc3L.eA[0], ay0 = A.y + mEcc3L.eA[1], az0 = nzS(A) + mEcc3L.eA[2];
      var bx0 = B.x + mEcc3L.eB[0], by0 = B.y + mEcc3L.eB[1], bz0 = nzS(B) + mEcc3L.eB[2];
      var L3 = Math.hypot(bx0 - ax0, by0 - ay0, bz0 - az0);
      if (!(L3 > 1e-9)) { return; }
      m.L = L3;
      var Lm = Math.hypot(bx0 - ax0, by0 - ay0);
      if (Lm > 1e-9) { m.ux = (bx0 - ax0) / Lm; m.uy = (by0 - ay0) / Lm; m.x1 = ax0; m.y1 = ay0; }
    });
    /* 全楼共节点剖分规划（面-面 + 杆-面共边迭代协调 + 边上中间节点自动插线，彻底消除悬空节点） */
    var meshPlan3 = buildConformingMeshPlan(
      model, nodeById,
      function (n) { return [n.x, n.y, nzS(n)]; },
      function (a, P3) { return computeAreaDivSpec(P3, C.areaDiv[a.id], C.HMAX, C.AMESH); },
      effFrameDiv
    );
    var areaDivUse3 = meshPlan3.areaPlan, memPlan3 = meshPlan3.memPlan;
    var mMods3 = computeMemberModifiers(model, C);
    (model.members || []).forEach(function (m) {
      var A = nodeById(m.a), B = nodeById(m.b);
      if (!A || !B) { return; }
      var ia3 = idx[m.a], ib3 = idx[m.b];
      var mEcc3 = memberEccVec(C, m);
      var Aeff3 = [A.x + mEcc3.eA[0], A.y + mEcc3.eA[1], nzS(A) + mEcc3.eA[2]];
      var Beff3 = [B.x + mEcc3.eB[0], B.y + mEcc3.eB[1], nzS(B) + mEcc3.eB[2]];
      var L3 = Math.hypot(Beff3[0] - Aeff3[0], Beff3[1] - Aeff3[1], Beff3[2] - Aeff3[2]);
      if (!(L3 > 1e-9)) { return; }
      var ex = (Beff3[0] - Aeff3[0]) / L3, ey = (Beff3[1] - Aeff3[1]) / L3, ez = (Beff3[2] - Aeff3[2]) / L3;
      var ts = [], s;
      var mod = mMods3[m.id] || { eiFactor: 1, gjFactor: 1, rigidA: 0, rigidB: 0 };
      var rA = Math.min(mod.rigidA || 0, 0.25 * L3), rB = Math.min(mod.rigidB || 0, 0.25 * L3);
      var plannedTs3 = memPlan3[m.id];
      if (plannedTs3 && plannedTs3.length >= 2) {
        for (s = 0; s < plannedTs3.length; s++) { ts.push(plannedTs3[s]); }
      } else {
        var n = clampInt(effFrameDiv(m), 1, 60);
        for (s = 0; s <= n; s++) { ts.push(s / n); }
      }
      if (rA > 1e-4) { ts.push(rA / L3); }
      if (rB > 1e-4) { ts.push(1 - rB / L3); }
      var minX3b = Math.min(Aeff3[0], Beff3[0]) - 1e-5, maxX3b = Math.max(Aeff3[0], Beff3[0]) + 1e-5;
      var minY3b = Math.min(Aeff3[1], Beff3[1]) - 1e-5, maxY3b = Math.max(Aeff3[1], Beff3[1]) + 1e-5;
      var minZ3b = Math.min(Aeff3[2], Beff3[2]) - 1e-5, maxZ3b = Math.max(Aeff3[2], Beff3[2]) + 1e-5;
      var gi;
      for (gi = 0; gi < all.length; gi++) {
        if (gi === ia3 || gi === ib3) { continue; }
        var gx3 = all[gi][0], gy3 = all[gi][1], gz3 = all[gi][2];
        if (gx3 < minX3b || gx3 > maxX3b || gy3 < minY3b || gy3 > maxY3b || gz3 < minZ3b || gz3 > maxZ3b) { continue; }
        var px = gx3 - Aeff3[0], py = gy3 - Aeff3[1], pz = gz3 - Aeff3[2];
        var proj = px * ex + py * ey + pz * ez;
        if (proj <= 1e-7 || proj >= L3 - 1e-7) { continue; }
        var qx = px - proj * ex, qy = py - proj * ey, qz = pz - proj * ez;
        if (Math.hypot(qx, qy, qz) < 1e-6) { ts.push(proj / L3); }
      }
      ts.sort(function (x, y) { return x - y; });
      var tu = [];
      for (s = 0; s < ts.length; s++) { if (!tu.length || ts[s] - tu[tu.length - 1] > 1e-7) { tu.push(ts[s]); } }
      tu[0] = 0; tu[tu.length - 1] = 1;
      var ids2 = tu.map(function (tt) {
        if (tt <= 1e-9 && ia3 !== undefined) { return ia3; }
        if (tt >= 1 - 1e-9 && ib3 !== undefined) { return ib3; }
        return ensureNode(Aeff3[0] + (Beff3[0] - Aeff3[0]) * tt, Aeff3[1] + (Beff3[1] - Aeff3[1]) * tt, Aeff3[2] + (Beff3[2] - Aeff3[2]) * tt);
      });
      for (var k = 0; k + 1 < ids2.length; k++) {
        if (ids2[k] === ids2[k + 1]) { continue; }
        var xm = 0.5 * (tu[k] + tu[k + 1]) * L3;
        var isRz = (rA > 1e-4 && xm < rA - 1e-6) || (rB > 1e-4 && xm > L3 - rB + 1e-6);
        elems.push({
          key: m.id, member: m, a: ids2[k], b: ids2[k + 1],
          xa: tu[k] * L3, Lsub: (tu[k + 1] - tu[k]) * L3,
          tMid: 0.5 * (tu[k] + tu[k + 1]),
          isFirst: k === 0, isLast: (k + 1 === ids2.length - 1),
          isRigidZone: isRz, eiFactor: mod.eiFactor || 1, eiyFactor: mod.eiyFactor, eaFactor: mod.eaFactor || 1, gjFactor: mod.gjFactor || 1
        });
      }
    });

    /* 面单元：
     * - etype === "shell"：启用真 3D 6 自由度平板壳（膜 + Mindlin-Reissner SRI 弯曲/剪切 + 钻孔稳定），
     *   支持任意 3D 空间姿态（水平楼板、竖向剪力墙、倾斜屋面壳体均原生求解，无跳过）；
     * - etype === "plane"：保持共面平面应力/应变膜刚度。 */
    function wallPlane3(corners) {
      var xs = corners.map(function (c) { return c.x; });
      var ys = corners.map(function (c) { return c.y; });
      var zs = corners.map(function (c) { return nzS(c); });
      function same(v) { var v0 = v[0]; return v.every(function (x) { return Math.abs(x - v0) < 1e-9; }); }
      var sx = same(xs), sy = same(ys), sz = same(zs);
      if (sz && !sx && !sy) { return "xy"; }
      if (sy && !sx && !sz) { return "xz"; }
      if (sx && !sy && !sz) { return "yz"; }
      if (sz) { return "xy"; }
      if (sy) { return "xz"; }
      if (sx) { return "yz"; }
      return null;
    }
    function locOf3(plane, x, y, z) {
      if (plane === "xz") { return [x, z]; }
      if (plane === "yz") { return [y, z]; }
      return [x, y];
    }
    function nodeOf3(plane, u, v, fx) {
      if (plane === "xz") { return ensureNode(u, fx, v); }
      if (plane === "yz") { return ensureNode(fx, u, v); }
      return ensureNode(u, v, fx);
    }
    function dofsOf3(plane) {
      if (plane === "xz") { return [0, 2]; }
      if (plane === "yz") { return [1, 2]; }
      return [0, 1];
    }
    /* 检查是否可走全 Rust WASM 有限元装配快路径（零 JS kl/T/R/SparseSym 堆分配） */
    var _sf3Eff = (ctx.shellFormulation || C.shellFormulation || (ctx.D && ctx.D.shellFormulation) || (C.D && C.D.shellFormulation) || _shellFormulation);
    var _reqEng3 = (ctx && ctx.solverEngine) || _solverEngine;
    var _wasmMod3 = global.FrameSolverWasm;
    var _hasSoil3 = !!(C.soilM > 0 && model.storyMeta && Array.isArray(model.storyMeta.stories) &&
      model.storyMeta.stories.some(function (s) { return s.isBasement; }));
    var _hasSpecial3 = !!(C.pDelta || (ctx && ctx._preFactor) || _hasSoil3);
    if (!_hasSpecial3) {
      for (var _nsi3 = 0; _nsi3 < nodes.length; _nsi3++) {
        var _sp3 = nodes[_nsi3].springs;
        if (_sp3 && ((_sp3.kx > 0) || (_sp3.ky > 0) || (_sp3.kz > 0) || (_sp3.krx > 0) || (_sp3.kry > 0) || (_sp3.krz > 0))) {
          _hasSpecial3 = true; break;
        }
      }
    }
    if (!_hasSpecial3) {
      for (var _mei3 = 0; _mei3 < elems.length; _mei3++) {
        var _em3 = elems[_mei3].member;
        var _rel3 = C.memReleases[_em3.id] || _em3.releases;
        if (_rel3 || _em3.releaseA || _em3.releaseB) { _hasSpecial3 = true; break; }
        var _ec3 = memberEccVec(C, _em3);
        if ((Math.abs(_ec3.eA[0]) + Math.abs(_ec3.eA[1]) + Math.abs(_ec3.eA[2]) + Math.abs(_ec3.eB[0]) + Math.abs(_ec3.eB[1]) + Math.abs(_ec3.eB[2])) > 1e-9) {
          _hasSpecial3 = true; break;
        }
      }
    }
    if (!_hasSpecial3) {
      var _areas3Chk = model.areas || [];
      for (var _ai3 = 0; _ai3 < _areas3Chk.length; _ai3++) {
        var _aa3 = _areas3Chk[_ai3];
        if (!_aa3 || _aa3.etype === "slab") { continue; }
        var _cs3 = _aa3.nodes.map(nodeById).filter(Boolean);
        if (_cs3.length < 3) { continue; }
        var _sc3 = areaSecOf(_aa3.id);
        if (_aa3.etype !== "shell" || _cs3.length < 4 || _sc3.kind === "strain" || _sc3.kind === "shell-thick" ||
            _aa3.elasticMembrane || _aa3.shellMode === "membrane" || _aa3.etype === "membrane" || (_sc3 && _sc3.kind === "membrane")) {
          _hasSpecial3 = true; break;
        }
      }
    }
    var wantWasmFe = (_reqEng3 === "faer_wasm") && !_hasSpecial3 && !(ctx && ctx._needKsp) &&
      _wasmMod3 && typeof _wasmMod3.hasFeAssembly === "function" && _wasmMod3.hasFeAssembly() &&
      all.length > 10;

    (model.areas || []).forEach(function (a) {
      if (!a || a.etype === "slab") { return; }
      var corners = a.nodes.map(nodeById).filter(Boolean);
      if (corners.length < 3) { return; }
      var plane = wallPlane3(corners);
      var isShell6 = (a.etype === "shell");
      if (!plane && !isShell6) { skippedArea3D++; return; }
      var dofs = plane ? dofsOf3(plane) : [0, 1];
      var fix = plane === "xy" ? nzS(corners[0]) : plane === "xz" ? corners[0].y : plane === "yz" ? corners[0].x : 0;
      var mat = areaMatOf(a.id), sec = areaSecOf(a.id);
      var Dmat = planeD(mat.E, mat.nu, sec.kind === "strain" || sec.kind === "shell-thick" ? "strain" : "stress");
      var t = Math.max(1e-6, sec.t || 0.2);
      var dv = areaDivUse3[a.id] || effAreaDiv(a), nx = dv.nx, ny = dv.ny;
      var frA = isShell6 ? shellFrame3D(
        [corners[0].x, corners[0].y, nzS(corners[0])],
        [corners[1].x, corners[1].y, nzS(corners[1])],
        [corners[2].x, corners[2].y, nzS(corners[2])],
        plane
      ) : null;

      if (corners.length >= 4) {
        var P3d = [0, 1, 2, 3].map(function (ci) { return [corners[ci].x, corners[ci].y, nzS(corners[ci])]; });
        var P = plane ? P3d.map(function (p) { return locOf3(plane, p[0], p[1], p[2]); }) : P3d.map(function (p) { return projToShell2D(frA, p); });
        var us = dv.us, vs = dv.vs;
        if (!us || us.length < 2) { us = []; for (var ui3 = 0; ui3 <= nx; ui3++) { us.push(ui3 / nx); } }
        if (!vs || vs.length < 2) { vs = []; for (var vi3 = 0; vi3 <= ny; vi3++) { vs.push(vi3 / ny); } }
        nx = us.length - 1; ny = vs.length - 1;
        var gid = [], r, c;
        for (r = 0; r <= ny; r++) {
          gid[r] = [];
          var tt = vs[r];
          for (c = 0; c <= nx; c++) {
            var onC = (r === 0 && c === 0) ? 0 : (r === 0 && c === nx) ? 1 : (r === ny && c === nx) ? 2 : (r === ny && c === 0) ? 3 : -1;
            if (onC >= 0) {
              gid[r][c] = idx[a.nodes[onC]];
            } else {
              var s = us[c];
              var wx = (1 - s) * (1 - tt) * P3d[0][0] + s * (1 - tt) * P3d[1][0] + s * tt * P3d[2][0] + (1 - s) * tt * P3d[3][0];
              var wy = (1 - s) * (1 - tt) * P3d[0][1] + s * (1 - tt) * P3d[1][1] + s * tt * P3d[2][1] + (1 - s) * tt * P3d[3][1];
              var wz = (1 - s) * (1 - tt) * P3d[0][2] + s * (1 - tt) * P3d[1][2] + s * tt * P3d[2][2] + (1 - s) * tt * P3d[3][2];
              gid[r][c] = ensureNode(wx, wy, wz);
            }
          }
        }
        var outerG3 = [];
        for (c = 0; c <= nx; c++) { outerG3.push(gid[0][c]); }
        for (r = 1; r <= ny; r++) { outerG3.push(gid[r][nx]); }
        for (c = nx - 1; c >= 0; c--) { outerG3.push(gid[ny][c]); }
        for (r = ny - 1; r >= 1; r--) { outerG3.push(gid[r][0]); }
        areaGrid[a.id] = { nx: nx, ny: ny, us: us, vs: vs, outerG: outerG3, P: P, t: t, plane: plane || "3d" };
        for (r = 0; r < ny; r++) {
          for (c = 0; c < nx; c++) {
            var g = [gid[r][c], gid[r][c + 1], gid[r + 1][c + 1], gid[r + 1][c]];
            if (isShell6) {
              if (wantWasmFe) {
                areaElems.push({
                  aid: a.id, etype: a.etype, kind: "q4", shell6: true, g: g,
                  E: mat.E, nu: mat.nu, t: t, fr: frA, plane: plane || "3d", dofs: dofs
                });
              } else {
                var isMemA = !!(a.elasticMembrane || a.shellMode === "membrane" || a.etype === "membrane" || (areaSecOf(a.id) && areaSecOf(a.id).kind === "membrane"));
                var coordsS = g.map(function (gi2) { return projToShell2D(frA, all[gi2]); });
                var sh = shell6LocalQ4(coordsS, mat.E, mat.nu, t, Dmat, _sf3Eff, { elasticMembrane: isMemA });
                var Ts = shellRotMatrix(frA, 4);
                areaElems.push({
                  aid: a.id, etype: a.etype, kind: "q4", shell6: true, elasticMembrane: isMemA, g: g,
                  B: sh.Bm0, Bb0: sh.Bb0, Bs0: sh.Bs0, Db: sh.Db, Ds: sh.Ds,
                  kl: sh.kl, T: Ts, fr: frA, coords2: coordsS, area: sh.area,
                  Dmat: Dmat, t: t, plane: plane || "3d", dofs: dofs
                });
              }
            } else {
              var coords = g.map(function (gi2) { return locOf3(plane, all[gi2][0], all[gi2][1], all[gi2][2]); });
              var q = q4Stiffness(coords, Dmat, t);
              areaElems.push({ aid: a.id, etype: a.etype, kind: "q4", g: g, B: q.B0, Dmat: Dmat, t: t, plane: plane, dofs: dofs });
            }
          }
        }
      } else {
        var P3t = [0, 1, 2].map(function (ci) { return [corners[ci].x, corners[ci].y, nzS(corners[ci])]; });
        var P3 = plane ? P3t.map(function (p) { return locOf3(plane, p[0], p[1], p[2]); }) : P3t.map(function (p) { return projToShell2D(frA, p); });
        var sub3 = triSubCells(P3, nx), gmap = [];
        // 对 3D 三角形利用重心坐标还原 3D 顶点，保证任意斜平面精准插值
        var x1t = P3[0][0], y1t = P3[0][1], x2t = P3[1][0], y2t = P3[1][1], x3t = P3[2][0], y3t = P3[2][1];
        var detT = (y2t - y3t) * (x1t - x3t) + (x3t - x2t) * (y1t - y3t) || 1;
        sub3.pts.forEach(function (p) {
          var gi3 = -1, k2;
          for (k2 = 0; k2 < 3; k2++) {
            if (Math.hypot(p[0] - P3[k2][0], p[1] - P3[k2][1]) < 1e-9) { gi3 = idx[a.nodes[k2]]; break; }
          }
          if (gi3 >= 0) { gmap.push(gi3); }
          else if (plane) { gmap.push(nodeOf3(plane, p[0], p[1], fix)); }
          else {
            var l1 = ((y2t - y3t) * (p[0] - x3t) + (x3t - x2t) * (p[1] - y3t)) / detT;
            var l2 = ((y3t - y1t) * (p[0] - x3t) + (x1t - x3t) * (p[1] - y3t)) / detT;
            var l3 = 1 - l1 - l2;
            gmap.push(ensureNode(
              l1 * P3t[0][0] + l2 * P3t[1][0] + l3 * P3t[2][0],
              l1 * P3t[0][1] + l2 * P3t[1][1] + l3 * P3t[2][1],
              l1 * P3t[0][2] + l2 * P3t[1][2] + l3 * P3t[2][2]
            ));
          }
        });
        sub3.tris.forEach(function (tr) {
          var g = [gmap[tr[0]], gmap[tr[1]], gmap[tr[2]]];
          if (isShell6) {
            var coordsT = g.map(function (gi2) { return projToShell2D(frA, all[gi2]); });
            var shT = shell6LocalTri(coordsT, mat.E, mat.nu, t, Dmat);
            var TsT = shellRotMatrix(frA, 3);
            areaElems.push({
              aid: a.id, etype: a.etype, kind: "cst", shell6: true, g: g,
              B: shT.Bm0, Bb0: shT.Bb0, Bs0: shT.Bs0, Db: shT.Db, Ds: shT.Ds,
              kl: shT.kl, T: TsT, fr: frA, coords2: coordsT, area: shT.area,
              Dmat: Dmat, t: t, plane: plane || "3d", dofs: dofs
            });
          } else {
            var coords = g.map(function (gi2) { return locOf3(plane, all[gi2][0], all[gi2][1], all[gi2][2]); });
            var cs = cstStiffness(coords, Dmat, t);
            areaElems.push({ aid: a.id, etype: a.etype, kind: "cst", g: g, B: cs.B, Dmat: Dmat, t: t, plane: plane, dofs: dofs });
          }
        });
      }
    });

    /* 杆件局部荷载向量（局部 +y 横向，与 2D 同语义） */
    var GP3 = [-0.8611363116, -0.3399810436, 0.3399810436, 0.8611363116];
    var GW3 = [0.3478548451, 0.6521451549, 0.6521451549, 0.3478548451];
    function hShapes(x, L) { var t = x / L, t2 = t * t, t3 = t2 * t; return [1 - 3 * t2 + 2 * t3, L * (t - 2 * t2 + t3), 3 * t2 - 2 * t3, L * (-t2 + t3)]; }
    function inten(ld, x) {
      if (ld.type === "udl") { return ld.q; }
      if (ld.type === "trap") { if (x < ld.c || x > ld.d) { return 0; } return (ld.q1 + (ld.q2 - ld.q1) * (x - ld.c) / ((ld.d - ld.c) || 1)); }
      return 0;
    }
    function elemLoadLocal(el, memLoadsMap) {
      var p = new Array(12).fill(0), loads = (memLoadsMap || C.memLoads || {})[el.key] || [], xa = el.xa, Ls = el.Lsub, Lm = el.member.L;
      var phiY = (el.gayUse > 1e-12 && el.eizUse > 1e-12 && Ls > 1e-12) ? (12 * el.eizUse / (el.gayUse * Ls * Ls)) : 0;
      loads.forEach(function (ld) {
        if (ld.type === "point") {
          if ((ld.a >= xa - 1e-9) && (ld.a < xa + Ls - 1e-9 || xa + Ls >= Lm - 1e-9)) {
            var xx = clamp(ld.a - xa, 0, Ls), N = timoShapes(xx, Ls, phiY);
            p[1] += N[0] * ld.P; p[5] += N[1] * ld.P; p[7] += N[2] * ld.P; p[11] += N[3] * ld.P;
          }
        } else {
          var s0 = xa, s1 = xa + Ls;
          if (ld.type === "trap") { s0 = Math.max(ld.c, xa); s1 = Math.min(ld.d, xa + Ls); }
          if (s1 <= s0) { return; }
          for (var k = 0; k < 4; k++) {
            var x = 0.5 * (s1 - s0) * GP3[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = inten(ld, x);
            if (q === 0) { continue; }
            var Nh = timoShapes(x - xa, Ls, phiY), wj = q * jac * GW3[k];
            p[1] += Nh[0] * wj; p[5] += Nh[1] * wj; p[7] += Nh[2] * wj; p[11] += Nh[3] * wj;
          }
        }
      });
      return p;
    }
    function loadRes(mem, x0, x1, memLoadsMap) {
      var A = 0, Bb = 0, loads = (memLoadsMap || C.memLoads || {})[mem.id] || [];
      loads.forEach(function (ld) {
        if (ld.type === "point") { if (ld.a > x0 && ld.a <= x1) { A += ld.P; Bb += ld.P * ld.a; } return; }
        var s0, s1;
        if (ld.type === "udl") { s0 = Math.max(0, x0); s1 = Math.min(mem.L, x1); } else { s0 = Math.max(ld.c, x0); s1 = Math.min(ld.d, x1); }
        if (s1 <= s0) { return; }
        for (var k = 0; k < 4; k++) {
          var x = 0.5 * (s1 - s0) * GP3[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = inten(ld, x);
          A += q * jac * GW3[k]; Bb += q * x * jac * GW3[k];
        }
      });
      return { A: A, Bb: Bb };
    }

    /* 组装（6 自由度/节点：ux,uy,uz,rx,ry,rz；优先全 Rust WASM 装配+凝聚+分解快路径） */
    var ndof = all.length * 6;
    if (wantWasmFe) {
      var nNodesW = all.length, nBeamsW = elems.length, nShellsW = areaElems.length;
      var nodesXyzW = new Float64Array(nNodesW * 3);
      for (var _nw = 0; _nw < nNodesW; _nw++) {
        nodesXyzW[_nw * 3] = all[_nw][0];
        nodesXyzW[_nw * 3 + 1] = all[_nw][1];
        nodesXyzW[_nw * 3 + 2] = all[_nw][2];
      }
      var beamConnW = new Int32Array(nBeamsW * 2);
      var beamPropsW = new Float64Array(nBeamsW * 6);
      for (var _bw = 0; _bw < nBeamsW; _bw++) {
        var _elb = elems[_bw];
        var _p1b = all[_elb.a], _p2b = all[_elb.b];
        var _stb = stiff3Of(_elb.member, _elb.tMid);
        var _LsubB = Math.hypot(_p2b[0] - _p1b[0], _p2b[1] - _p1b[1], _p2b[2] - _p1b[2]) || _elb.Lsub;
        var _rzMulB = _elb.isRigidZone ? 100 : 1;
        var _eizB = _stb.EIz * (_elb.eiFactor || 1) * _rzMulB;
        var _eiyMulB = (_elb.eiyFactor != null) ? _elb.eiyFactor : (_elb.member.isCouplingBeam ? (_elb.eiFactor || 1) : 1);
        var _eiyB = _stb.EIy * _eiyMulB * _rzMulB;
        var _gayB = (_stb.GAy || 0) * _rzMulB;
        var _gazB = (_stb.GAz || 0) * _rzMulB;
        var _eaB = _stb.EA * (_elb.eaFactor || 1) * _rzMulB;
        var _gjB = _stb.GJ * (_elb.gjFactor || 1) * _rzMulB;
        _elb.ax3 = beamAxes3D(_p1b[0], _p1b[1], _p1b[2], _p2b[0], _p2b[1], _p2b[2]);
        _elb.eizUse = _eizB; _elb.eiyUse = _eiyB; _elb.gayUse = _gayB; _elb.gazUse = _gazB; _elb.Lsub = _LsubB;
        beamConnW[_bw * 2] = _elb.a;
        beamConnW[_bw * 2 + 1] = _elb.b;
        beamPropsW[_bw * 6] = _eaB;
        beamPropsW[_bw * 6 + 1] = _eizB;
        beamPropsW[_bw * 6 + 2] = _eiyB;
        beamPropsW[_bw * 6 + 3] = _gjB;
        beamPropsW[_bw * 6 + 4] = _gayB;
        beamPropsW[_bw * 6 + 5] = _gazB;
      }
      var shellConnW = new Int32Array(nShellsW * 4);
      var shellPropsW = new Float64Array(nShellsW * 4);
      for (var _sw = 0; _sw < nShellsW; _sw++) {
        var _aew = areaElems[_sw];
        shellConnW[_sw * 4] = _aew.g[0];
        shellConnW[_sw * 4 + 1] = _aew.g[1];
        shellConnW[_sw * 4 + 2] = _aew.g[2];
        shellConnW[_sw * 4 + 3] = _aew.g[3];
        shellPropsW[_sw * 4] = _aew.E;
        shellPropsW[_sw * 4 + 1] = _aew.nu;
        shellPropsW[_sw * 4 + 2] = _aew.t;
        shellPropsW[_sw * 4 + 3] = 0;
      }
      var fixedMaskW = new Uint8Array(ndof);
      var fixedObjW = {}, supFixedW = {};
      var BCKEY_W = ["ux", "uy", "uz", "rx", "ry", "rz"];
      var fixedCountW = 0;
      nodes.forEach(function (n) {
        var ni = idx[n.id], bc = n.bc || {};
        for (var d = 0; d < 6; d++) {
          if (bc[BCKEY_W[d]]) {
            fixedMaskW[6 * ni + d] = 1;
            fixedObjW[6 * ni + d] = true;
            supFixedW[6 * ni + d] = true;
            fixedCountW++;
          }
        }
      });
      var dOffArrW = [0], dMasArrW = [], dSlvArrW = [];
      var dClaimedW = new Uint8Array(ndof);
      var activeDiaphW = 0;
      if (model.storyMeta && Array.isArray(model.storyMeta.diaphragms) && model.storyMeta.diaphragms.length) {
        model.storyMeta.diaphragms.forEach(function (diaph) {
          if (!diaph || diaph.mode !== "rigid" || !Array.isArray(diaph.nodeIds) || diaph.nodeIds.length < 2) { return; }
          var gSet = {};
          diaph.nodeIds.forEach(function (nid) {
            var gi = idx[nid];
            if (gi !== undefined && !fixedMaskW[6 * gi] && !fixedMaskW[6 * gi + 1] && !fixedMaskW[6 * gi + 5]) {
              gSet[gi] = true;
            }
          });
          var gList = Object.keys(gSet).map(Number);
          if (gList.length < 2) { return; }
          var cx = 0, cy = 0;
          gList.forEach(function (gi) { cx += all[gi][0]; cy += all[gi][1]; });
          cx /= gList.length; cy /= gList.length;
          var masterG = gList[0], bestDist = Infinity;
          gList.forEach(function (gi) {
            var dd2 = Math.hypot(all[gi][0] - cx, all[gi][1] - cy);
            if (dd2 < bestDist) { bestDist = dd2; masterG = gi; }
          });
          var slvThis = [];
          gList.forEach(function (gi) {
            if (gi === masterG) { return; }
            var dSx = 6 * gi, dSy = 6 * gi + 1, dSrz = 6 * gi + 5;
            if (dClaimedW[dSx] || dClaimedW[dSy] || dClaimedW[dSrz]) { return; }
            dClaimedW[dSx] = 1; dClaimedW[dSy] = 1; dClaimedW[dSrz] = 1;
            slvThis.push(gi);
          });
          if (slvThis.length > 0) {
            dMasArrW.push(masterG);
            for (var _siw = 0; _siw < slvThis.length; _siw++) { dSlvArrW.push(slvThis[_siw]); }
            dOffArrW.push(dSlvArrW.length);
            activeDiaphW++;
          }
        });
      }
      var useAllmanQm6W = String(_sf3Eff || "allman_qm6").trim().toLowerCase() !== "mitc4";
      // 快速指纹复用已分解的 WASM FeSystem（静力 -> 反应谱零重复装配与零双份内存）
      var _h1 = 2166136261 >>> 0, _h2 = 0x9e3779b9 >>> 0;
      var _stepN = nNodesW > 2048 ? Math.floor(nNodesW / 1024) : 1;
      for (var _hi = 0; _hi < nNodesW; _hi += _stepN) {
        _h1 = Math.imul(_h1 ^ (Math.round(nodesXyzW[_hi * 3] * 1000) | 0), 16777619) >>> 0;
        _h2 = Math.imul(_h2 ^ (Math.round(nodesXyzW[_hi * 3 + 2] * 1000) | 0), 2246822519) >>> 0;
      }
      var _stepB = nBeamsW > 2048 ? Math.floor(nBeamsW / 1024) : 1;
      for (var _hb = 0; _hb < nBeamsW; _hb += _stepB) {
        _h1 = Math.imul(_h1 ^ (beamConnW[_hb * 2] | 0), 16777619) >>> 0;
        _h2 = Math.imul(_h2 ^ (Math.round(beamPropsW[_hb * 6 + 1]) | 0), 2246822519) >>> 0;
      }
      var _stepS = nShellsW > 2048 ? Math.floor(nShellsW / 1024) : 1;
      for (var _hs = 0; _hs < nShellsW; _hs += _stepS) {
        _h1 = Math.imul(_h1 ^ (shellConnW[_hs * 4] | 0), 16777619) >>> 0;
        _h2 = Math.imul(_h2 ^ (Math.round(shellPropsW[_hs * 4] + shellPropsW[_hs * 4 + 2] * 1e6) | 0), 2246822519) >>> 0;
      }
      var _feFpKey = "wasm_fe|" + (useAllmanQm6W ? "allman_qm6" : "mitc4") + "|" + nNodesW + "|" + nBeamsW + "|" + nShellsW + "|" + fixedCountW + "|" + activeDiaphW + "|" + dSlvArrW.length + "|" + _h1 + "|" + _h2;

      var _feSys = null;
      var _origFreeW = null;
      var _origDof2FreeW = null;
      var _facW = null;
      if (_factorCache.key === _feFpKey && _factorCache.fac && _factorCache.fac._fe && !_factorCache.fac._fe._disposed) {
        _facW = _factorCache.fac;
        _feSys = _facW._fe;
        _origFreeW = _facW.free;
        _origDof2FreeW = _facW.dof2f;
        _lastUsedEngine = "faer_wasm";
        if (ctx && typeof ctx._onProgress === "function") { try { ctx._onProgress(1, _feSys.nf, _feSys.nf); } catch (_) {} }
      } else {
        if (ctx && typeof ctx._onProgress === "function") { try { ctx._onProgress(0.1, 0, ndof); } catch (_) {} }
        clearFactorCache();
        _feSys = _wasmMod3.createFeSystem({
          nodesXyz: nodesXyzW,
          beamConn: beamConnW,
          beamProps: beamPropsW,
          shellConn: shellConnW,
          shellProps: shellPropsW,
          fixedMask: fixedMaskW,
          diaphOffsets: new Int32Array(dOffArrW),
          diaphMasters: new Int32Array(dMasArrW),
          diaphSlaves: new Int32Array(dSlvArrW),
          useAllmanQm6: useAllmanQm6W
        });
        if (_feSys) {
          var _freeArrW = [];
          for (var _dfw = 0; _dfw < ndof; _dfw++) { if (!fixedMaskW[_dfw]) { _freeArrW.push(_dfw); } }
          _origFreeW = new Int32Array(_freeArrW);
          _origDof2FreeW = new Int32Array(ndof);
          _origDof2FreeW.fill(-1);
          for (var _fiw = 0; _fiw < _origFreeW.length; _fiw++) { _origDof2FreeW[_origFreeW[_fiw]] = _fiw; }
          var _nOrigFreeW = _origFreeW.length;
          var _tmpFullW = null;
          _facW = {
            ndof: ndof,
            nf: _nOrigFreeW,
            nCore: _feSys.nf,
            nElim: _nOrigFreeW - _feSys.nf,
            nDiaphElim: _nOrigFreeW - _feSys.nf,
            nnzLower: _feSys.nnzLower,
            bandwidth: 0,
            engine: "faer_wasm",
            _fe: _feSys,
            _disposed: false,
            free: _origFreeW,
            dof2f: _origDof2FreeW,
            solve: function (Ffull) { return _feSys.solveFull(Ffull); },
            solveFree: function (rhsFree) {
              if (!_tmpFullW) { _tmpFullW = new Float64Array(ndof); }
              else { _tmpFullW.fill(0); }
              for (var k = 0; k < _nOrigFreeW; k++) { _tmpFullW[_origFreeW[k]] = rhsFree[k] || 0; }
              var uFull = _feSys.solveFull(_tmpFullW);
              var uFree = new Float64Array(_nOrigFreeW);
              for (var k2 = 0; k2 < _nOrigFreeW; k2++) { uFree[k2] = uFull[_origFreeW[k2]]; }
              return uFree;
            },
            dispose: function () {
              if (!_facW._disposed) {
                _facW._disposed = true;
                _tmpFullW = null;
                _feSys.dispose();
              }
            }
          };
          _factorCache.key = _feFpKey;
          _factorCache.fac = _facW;
          _lastUsedEngine = "faer_wasm";
          if (ctx && typeof ctx._onProgress === "function") { try { ctx._onProgress(1, _feSys.nf, _feSys.nf); } catch (_) {} }
        }
      }
      // 释放输入 TypedArray，减少 JS 峰值内存
      nodesXyzW = beamConnW = beamPropsW = shellConnW = shellPropsW = fixedMaskW = null;

      if (_feSys) {
        var evalLoadCase3DFast = function (loadCtx) {
          var mLoads = (loadCtx && loadCtx.memLoads) || {};
          var nLoads = (loadCtx && loadCtx.nodeLoads) || {};
          var aLoads = (loadCtx && loadCtx.areaLoads) || {};
          var F = new Float64Array(ndof);
          nodes.forEach(function (n) {
            var nl = nLoads[n.id], ni = idx[n.id];
            if (nl) {
              F[6 * ni] += nl.fx || 0; F[6 * ni + 1] += nl.fy || 0; F[6 * ni + 2] += nl.fz || 0;
              F[6 * ni + 3] += nl.mx || 0; F[6 * ni + 4] += nl.my || 0; F[6 * ni + 5] += nl.mz || 0;
            }
          });
          var caseElems = new Array(nBeamsW);
          for (var ei = 0; ei < nBeamsW; ei++) {
            var el0 = elems[ei];
            var pLocal = elemLoadLocal(el0, mLoads);
            var ax = el0.ax3;
            var mapB = [6 * el0.a, 6 * el0.a + 1, 6 * el0.a + 2, 6 * el0.a + 3, 6 * el0.a + 4, 6 * el0.a + 5,
                        6 * el0.b, 6 * el0.b + 1, 6 * el0.b + 2, 6 * el0.b + 3, 6 * el0.b + 4, 6 * el0.b + 5];
            var pGlob = new Float64Array(12);
            for (var blk = 0; blk < 4; blk++) {
              var o = blk * 3;
              var px = pLocal[o], py = pLocal[o + 1], pz = pLocal[o + 2];
              var gx = ax.x[0] * px + ax.y[0] * py + ax.z[0] * pz;
              var gy = ax.x[1] * px + ax.y[1] * py + ax.z[1] * pz;
              var gz = ax.x[2] * px + ax.y[2] * py + ax.z[2] * pz;
              pGlob[o] = gx; pGlob[o + 1] = gy; pGlob[o + 2] = gz;
              F[mapB[o]] += gx; F[mapB[o + 1]] += gy; F[mapB[o + 2]] += gz;
            }
            caseElems[ei] = {
              key: el0.key, member: el0.member, a: el0.a, b: el0.b,
              xa: el0.xa, Lsub: el0.Lsub, tMid: el0.tMid,
              isFirst: el0.isFirst, isLast: el0.isLast, isRigidZone: el0.isRigidZone,
              ax3: ax, eizUse: el0.eizUse, eiyUse: el0.eiyUse, gayUse: el0.gayUse, gazUse: el0.gazUse,
              pLocal: pLocal, p: pGlob
            };
          }
          // 壳单元面荷载（仅在有非零 areaLoads 时按需计算坐标）
          var hasAnyAL = false;
          for (var _ak in aLoads) {
            var _alv = aLoads[_ak];
            if (_alv && (_alv.qx || _alv.qy || _alv.qz || _alv.pNormal)) { hasAnyAL = true; break; }
          }
          if (hasAnyAL) {
            var gS = 1 / Math.sqrt(3);
            var gpsA = [[-gS, -gS], [gS, -gS], [gS, gS], [-gS, gS]];
            for (var _sa = 0; _sa < nShellsW; _sa++) {
              var _aes = areaElems[_sa];
              var ld = aLoads[_aes.aid];
              if (!ld || (!ld.qx && !ld.qy && !ld.qz && !ld.pNormal)) { continue; }
              var qxG = (ld.qx || 0) * (ld.isSurface ? 1.0 : _aes.t);
              var qyG = (ld.qy || 0) * (ld.isSurface ? 1.0 : _aes.t);
              var qzG = (ld.qz || 0) * ((ld.isSurface || _aes.plane === "xy" || _aes.plane === "3d") ? 1.0 : _aes.t);
              if (ld.pNormal && _aes.fr) {
                qxG += ld.pNormal * _aes.fr.e3[0];
                qyG += ld.pNormal * _aes.fr.e3[1];
                qzG += ld.pNormal * _aes.fr.e3[2];
              }
              var coordsS = _aes.g.map(function (gi2) { return projToShell2D(_aes.fr, all[gi2]); });
              for (var _gpi = 0; _gpi < 4; _gpi++) {
                var xi = gpsA[_gpi][0], et = gpsA[_gpi][1], N = q4N(xi, et), J00 = 0, J01 = 0, J10 = 0, J11 = 0;
                for (var a = 0; a < 4; a++) {
                  var dNx = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4][a];
                  var dNe = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4][a];
                  J00 += dNx * coordsS[a][0]; J01 += dNx * coordsS[a][1];
                  J10 += dNe * coordsS[a][0]; J11 += dNe * coordsS[a][1];
                }
                var det = Math.abs(J00 * J11 - J01 * J10);
                for (var a2 = 0; a2 < 4; a2++) {
                  F[6 * _aes.g[a2]]     += N[a2] * qxG * det;
                  F[6 * _aes.g[a2] + 1] += N[a2] * qyG * det;
                  F[6 * _aes.g[a2] + 2] += N[a2] * qzG * det;
                }
              }
            }
          }

          var u = _feSys.solveFull(F);
          var ok = true;
          for (var _uk = 0; _uk < u.length; _uk++) { if (!isFinite(u[_uk])) { ok = false; break; } }

          var bfFlat = (ok && nBeamsW > 0) ? _feSys.beamLocalForces(u, nBeamsW) : new Float64Array(nBeamsW * 12);
          var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
          for (var ei2 = 0; ei2 < nBeamsW; ei2++) {
            var el = caseElems[ei2];
            var bo = ei2 * 12;
            var N1 = -(bfFlat[bo] - el.pLocal[0]);
            var Vy1 = bfFlat[bo + 1] - el.pLocal[1];
            var Vz1 = bfFlat[bo + 2] - el.pLocal[2];
            var T1 = bfFlat[bo + 3] - el.pLocal[3];
            var My1 = bfFlat[bo + 4] - el.pLocal[4];
            var Mz1 = bfFlat[bo + 5] - el.pLocal[5];
            el.axial = N1; el.torsion = T1;
            maxN = Math.max(maxN, Math.abs(N1)); maxT = Math.max(maxT, Math.abs(T1));
            var stTs3 = buildElemStations(el, mLoads, 12);
            var pts = new Array(stTs3.length);
            for (var k = 0; k < stTs3.length; k++) {
              var t = stTs3[k];
              var R2 = loadRes(el.member, el.xa, el.xa + t, mLoads);
              var J = (el.xa + t) * R2.A - R2.Bb;
              var Vy = Vy1 + R2.A;
              var Mz = -(Mz1 - Vy1 * t - J);
              var Vz = Vz1;
              var My = -(My1 + Vz1 * t);
              pts[k] = { t: t, S: Vy, M: Mz, Vy: Vy, Vz: Vz, My: My, Mz: Mz, T: T1, V2: Vy, V3: Vz, M2: My, M3: Mz };
              maxM = Math.max(maxM, Math.abs(Mz), Math.abs(My)); maxV = Math.max(maxV, Math.abs(Vy), Math.abs(Vz));
            }
            for (var kz3 = 0; kz3 + 1 < pts.length; kz3++) {
              var vA3 = pts[kz3].Vy, vB3 = pts[kz3 + 1].Vy;
              if (vA3 * vB3 < 0 && (pts[kz3 + 1].t - pts[kz3].t) > 1e-5) {
                var tz3 = pts[kz3].t + (pts[kz3 + 1].t - pts[kz3].t) * (Math.abs(vA3) / (Math.abs(vA3) + Math.abs(vB3)));
                var Rz3 = loadRes(el.member, el.xa, el.xa + tz3, mLoads);
                var MzPeak3 = -(Mz1 - Vy1 * tz3 - ((el.xa + tz3) * Rz3.A - Rz3.Bb));
                maxM = Math.max(maxM, Math.abs(MzPeak3));
              }
            }
            el.forces = pts;
            if (!byMember[el.key]) { byMember[el.key] = []; }
            byMember[el.key].push(el);
          }

          var ssFlat = (ok && nShellsW > 0) ? _feSys.shellCenterStresses(u, nShellsW) : new Float64Array(nShellsW * 8);
          var maxVM = 0, maxSX = 0, caseAreaNodal = [], caseAreas = new Array(nShellsW);
          function nodalAccW(i) {
            if (!caseAreaNodal[i]) { caseAreaNodal[i] = { sx: 0, sy: 0, sz: 0, txy: 0, txz: 0, vm: 0, s1: 0, nx: 0, ny: 0, nz: 0, nxy: 0, nxz: 0, n: 0 }; }
            return caseAreaNodal[i];
          }
          var skipNodalSmooth = nShellsW > 40000;
          for (var si = 0; si < nShellsW; si++) {
            var ae0 = areaElems[si], so = si * 8;
            var sx = ssFlat[so], sy = ssFlat[so + 1], txy = ssFlat[so + 2];
            var mx = ssFlat[so + 3], my = ssFlat[so + 4], mxy = ssFlat[so + 5];
            var vx = ssFlat[so + 6], vy = ssFlat[so + 7];
            var avg = (sx + sy) * 0.5, R = Math.hypot((sx - sy) * 0.5, txy);
            var s1 = avg + R, s2 = avg - R;
            var vm = Math.sqrt(Math.max(0, sx * sx - sx * sy + sy * sy + 3 * txy * txy));
            var pl = ae0.plane || "3d", cx = 0, cy = 0;
            for (var a5 = 0; a5 < 4; a5++) {
              var _lp = (pl === "3d" && ae0.fr) ? projToShell2D(ae0.fr, all[ae0.g[a5]]) : locOf3(pl, all[ae0.g[a5]][0], all[ae0.g[a5]][1], all[ae0.g[a5]][2]);
              cx += _lp[0]; cy += _lp[1];
            }
            cx *= 0.25; cy *= 0.25;
            caseAreas[si] = {
              aid: ae0.aid, etype: ae0.etype, kind: ae0.kind, shell6: true, g: ae0.g, t: ae0.t, plane: pl, dofs: ae0.dofs,
              fr: ae0.fr || null,
              cx: cx, cy: cy,
              s: {
                sx: sx, sy: sy, sz: sy, txy: txy, txz: txy, s1: s1, s2: s2, vm: vm,
                nx: sx * ae0.t, ny: sy * ae0.t, nz: sy * ae0.t, nxy: txy * ae0.t, nxz: txy * ae0.t,
                mx: mx, my: my, mxy: mxy, vx: vx, vy: vy
              }
            };
            if (vm > maxVM) { maxVM = vm; }
            var axS = Math.abs(sx), ayS = Math.abs(sy);
            if (axS > maxSX) { maxSX = axS; }
            if (ayS > maxSX) { maxSX = ayS; }
            if (!skipNodalSmooth) {
              for (var a6 = 0; a6 < 4; a6++) {
                var acc = nodalAccW(ae0.g[a6]);
                acc.sx += sx; acc.sy += sy; acc.sz += sy; acc.txy += txy; acc.txz += txy;
                acc.vm += vm; acc.s1 += s1; acc.nx += sx * ae0.t; acc.ny += sy * ae0.t; acc.nz += sy * ae0.t;
                acc.nxy += txy * ae0.t; acc.nxz += txy * ae0.t; acc.n++;
              }
            }
          }

          var cutResults = {}, shellCuts = [];
          if (model.cuts && model.cuts.length) {
            var xyE = caseAreas.filter(function (e) { return !e.plane || e.plane === "xy"; });
            var xzE = caseAreas.filter(function (e) { return e.plane === "xz"; });
            var yzE = caseAreas.filter(function (e) { return e.plane === "yz"; });
            var allXY3 = all.map(function (p) { return [p[0], p[1]]; });
            var allXZ3 = all.map(function (p) { return [p[0], p[2]]; });
            var allYZ3 = all.map(function (p) { return [p[1], p[2]]; });
            model.cuts.forEach(function (cut) {
              var plc = cut.plane || (xzE.length ? "xz" : (xyE.length ? "xy" : "yz"));
              var subE = plc === "xz" ? xzE : (plc === "yz" ? yzE : xyE);
              var subA = plc === "xz" ? allXZ3 : (plc === "yz" ? allYZ3 : allXY3);
              cutResults[cut.id] = integrateCuts([cut], subE, subA)[cut.id];
            });
          }
          if (!skipNodalSmooth && nShellsW > 0) {
            var shellAreas3 = (model.areas || []).filter(function (a) { var g = areaGrid[a.id]; return g && g.plane; });
            var shellElems3 = caseAreas.filter(function (e) { return e.plane; });
            shellCuts = buildShellCuts(shellAreas3, areaGrid, shellElems3);
          }

          var maxDisp = 0;
          for (var i2 = 0; i2 < nNodesW; i2++) {
            var dMag = Math.hypot(u[6 * i2], u[6 * i2 + 1], u[6 * i2 + 2]);
            if (dMag > maxDisp) { maxDisp = dMag; }
          }
          if (ok && nBeamsW > 0 && nNodesW <= 5000) {
            var tmpAna3 = { is3D: true, all3: all, u: u, memLoads: mLoads };
            for (var e3 = 0; e3 < nBeamsW; e3++) {
              var ce3 = caseElems[e3];
              for (var s3 = 1; s3 <= 3; s3++) {
                var d3v = evalElemDisp(tmpAna3, ce3, ce3.Lsub * (s3 * 0.25), mLoads);
                var dm3 = Math.hypot(d3v[0], d3v[1], d3v[2]);
                if (dm3 > maxDisp) { maxDisp = dm3; }
              }
            }
          }
          var hasZ = nodes.some(function (n) { return Math.abs(nzS(n)) > 1e-9; });
          var hmax = -Infinity;
          for (var _hi2 = 0; _hi2 < nodes.length; _hi2++) {
            var _hz = hasZ ? nzS(nodes[_hi2]) : nodes[_hi2].y;
            if (_hz > hmax) { hmax = _hz; }
          }
          if (!isFinite(hmax)) { hmax = 0; }
          var roof = 0, nr = 0;
          nodes.forEach(function (n) {
            var h = hasZ ? nzS(n) : n.y;
            if (Math.abs(h - hmax) < 1e-6) { roof += u[6 * idx[n.id]]; nr++; }
          });
          roof = nr ? roof / nr : 0;

          var extFx3 = 0, extFy3 = 0, extFz3 = 0, rxSum3 = 0, rySum3 = 0, rzSum3 = 0, rmxSum3 = 0, rmySum3 = 0, rmzSum3 = 0, reactByNode3 = {};
          for (var iEq3 = 0; iEq3 < nNodesW; iEq3++) {
            extFx3 += F[6 * iEq3] || 0;
            extFy3 += F[6 * iEq3 + 1] || 0;
            extFz3 += F[6 * iEq3 + 2] || 0;
          }
          if (ok) {
            var rVecW = _feSys.fixedReactionVec(u, F);
            nodes.forEach(function (n) {
              var ni = idx[n.id], d0 = 6 * ni, hasSup = false;
              for (var k = 0; k < 6; k++) { if (supFixedW[d0 + k]) { hasSup = true; break; } }
              if (!hasSup) { return; }
              var rfx = supFixedW[d0] ? rVecW[d0] : 0;
              var rfy = supFixedW[d0 + 1] ? rVecW[d0 + 1] : 0;
              var rfz = supFixedW[d0 + 2] ? rVecW[d0 + 2] : 0;
              var rmx = supFixedW[d0 + 3] ? rVecW[d0 + 3] : 0;
              var rmy = supFixedW[d0 + 4] ? rVecW[d0 + 4] : 0;
              var rmz = supFixedW[d0 + 5] ? rVecW[d0 + 5] : 0;
              rxSum3 += rfx; rySum3 += rfy; rzSum3 += rfz; rmxSum3 += rmx; rmySum3 += rmy; rmzSum3 += rmz;
              reactByNode3[n.id] = { rx: rfx, ry: rfy, rz: rfz, rmx: rmx, rmy: rmy, rmz: rmz };
            });
          }
          var reactions3 = {
            coordSys: "RHS-XYZ",
            extFx: extFx3, extFy: extFy3, extFz: extFz3,
            rx: rxSum3, ry: rySum3, rz: rzSum3, rmx: rmxSum3, rmy: rmySum3, rmz: rmzSum3,
            errFx: extFx3 + rxSum3, errFy: extFy3 + rySum3, errFz: extFz3 + rzSum3,
            byNode: reactByNode3
          };

          return {
            nodes: nodes, all: all.map(function (p) { return [p[0], p[2]]; }), all3: all, elems: caseElems, u: u, ok: ok, idx: idx, byMember: byMember,
            areaElems: caseAreas, areaNodal: caseAreaNodal, areaGrid: areaGrid, shellCuts: shellCuts,
            cutResults: cutResults, reactions: reactions3, dof: 6, is3D: true, skippedArea3D: skippedArea3D,
            pDelta: { enabled: false, iterations: 0, converged: true, failed: false, relErr: 0, ampRatio: 1.0, latAmpRatio: 1.0 },
            soilSpringsApplied: 0, memLoads: mLoads, warn3D: null,
            res: { roof: roof * 1000, maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxT: maxT, maxVM: maxVM, maxSX: maxSX, nNode: nodes.length, nMember: (model.members || []).length, nArea: (model.areas || []).length }
          };
        };

        if (ctx && ctx._returnBeforeFactor) {
          var _prepW = { is3D: true, ndof: ndof, factor: _facW, solveCase: evalLoadCase3DFast };
          return { _wasmFePrepared: true, prep: _prepW };
        }
        if (ctx && ctx._returnSystem) {
          return {
            is3D: true, stride: 6, ndof: ndof, model: model, nodes: nodes, all: all.map(function (p) { return [p[0], p[2]]; }), all3: all,
            idx: idx, elems: elems, areaElems: areaElems, areaGrid: areaGrid, Ksp: null, factor: _facW,
            fixed: fixedObjW, supportFixed: supFixedW, free: _origFreeW,
            skippedArea3D: skippedArea3D, activeDiaphragms: activeDiaphW
          };
        }
        if (ctx && ctx._returnPrepared) {
          return { is3D: true, ndof: ndof, factor: _facW, solveCase: evalLoadCase3DFast };
        }
        return evalLoadCase3DFast(C);
      } else if (nNodesW > 20000) {
        // 大规模模型 WASM 失败时避免退回 JS SparseSym 直接炸爆标签页内存
        var _wErr = (_wasmMod3.getStatus && _wasmMod3.getStatus().error) || "WASM FE assembly OOM";
        throw new Error("Rust WASM 有限元装配失败（" + ndof + " DOF）: " + _wErr);
      }
      // 小模型失败时回退 JS 路径，补齐壳元局部刚度
      wantWasmFe = false;
      for (var _rf = 0; _rf < areaElems.length; _rf++) {
        var _aer = areaElems[_rf];
        if (_aer.shell6 && !_aer.kl) {
          var _coordsR = _aer.g.map(function (gi2) { return projToShell2D(_aer.fr, all[gi2]); });
          var _DmR = planeD(_aer.E, _aer.nu, "stress");
          var _shR = shell6LocalQ4(_coordsR, _aer.E, _aer.nu, _aer.t, _DmR, _sf3Eff, { elasticMembrane: !!_aer.elasticMembrane });
          _aer.B = _shR.Bm0; _aer.Bb0 = _shR.Bb0; _aer.Bs0 = _shR.Bs0;
          _aer.Db = _shR.Db; _aer.Ds = _shR.Ds; _aer.kl = _shR.kl;
          _aer.T = shellRotMatrix(_aer.fr, 4); _aer.coords2 = _coordsR;
          _aer.area = _shR.area; _aer.Dmat = _DmR;
        }
      }
    }

    var K = new SparseSym(ndof);
    var zeroP12 = new Array(12).fill(0);
    elems.forEach(function (el) {
      var p1 = all[el.a], p2 = all[el.b];
      var mEcc3a = memberEccVec(C, el.member);
      var eA3 = el.isFirst ? mEcc3a.eA : [0, 0, 0];
      var eB3 = el.isLast ? mEcc3a.eB : [0, 0, 0];
      var p1Eff3 = [p1[0] + eA3[0], p1[1] + eA3[1], p1[2] + eA3[2]];
      var p2Eff3 = [p2[0] + eB3[0], p2[1] + eB3[1], p2[2] + eB3[2]];
      var st = stiff3Of(el.member, el.tMid);
      var ax3 = beamAxes3D(p1Eff3[0], p1Eff3[1], p1Eff3[2], p2Eff3[0], p2Eff3[1], p2Eff3[2]);
      var Lsub = Math.hypot(p2Eff3[0] - p1Eff3[0], p2Eff3[1] - p1Eff3[1], p2Eff3[2] - p1Eff3[2]) || el.Lsub;
      var rzMul = el.isRigidZone ? 100 : 1;
      var eizUse = st.EIz * (el.eiFactor || 1) * rzMul;
      var eiyMul = (el.eiyFactor != null) ? el.eiyFactor : (el.member.isCouplingBeam ? (el.eiFactor || 1) : 1);
      var eiyUse = st.EIy * eiyMul * rzMul;
      var gayUse = (st.GAy || 0) * rzMul;
      var gazUse = (st.GAz || 0) * rzMul;
      var klRaw = beamKe3D(
        st.EA * (el.eaFactor || 1) * rzMul,
        eizUse,
        eiyUse,
        st.GJ * (el.gjFactor || 1) * rzMul,
        Lsub,
        gayUse,
        gazUse
      );
      var kl = klRaw;
      var relDofs = null;
      var rel = C.memReleases[el.key] || el.member.releases || null;
      if (rel || el.member.releaseA || el.member.releaseB) {
        var rDofs = [];
        if (el.isFirst) {
          if ((rel && (rel.startM || rel.releaseA)) || el.member.releaseA) { rDofs.push(4, 5); }
          else {
            if (rel && rel.startMy) { rDofs.push(4); }
            if (rel && rel.startMz) { rDofs.push(5); }
          }
        }
        if (el.isLast) {
          if ((rel && (rel.endM || rel.releaseB)) || el.member.releaseB) { rDofs.push(10, 11); }
          else {
            if (rel && rel.endMy) { rDofs.push(10); }
            if (rel && rel.endMz) { rDofs.push(11); }
          }
        }
        if (rDofs.length) {
          relDofs = rDofs;
          var cond = condenseLocalSystem(klRaw, zeroP12, rDofs);
          kl = cond.kl;
        }
      }
      var R = rot12(ax3);
      var hasEA3 = (Math.abs(eA3[0]) + Math.abs(eA3[1]) + Math.abs(eA3[2])) > 1e-9;
      var hasEB3 = (Math.abs(eB3[0]) + Math.abs(eB3[1]) + Math.abs(eB3[2])) > 1e-9;
      if (hasEA3 || hasEB3) {
        R = matMul(R, eccMat3D(eA3, eB3));
      }
      el.eccA = hasEA3 ? eA3 : null;
      el.eccB = hasEB3 ? eB3 : null;
      var Rt = transpose(R);
      var kg = matMul(matMul(Rt, kl), R);
      el.R = R; el.Rt = Rt; el.kl = kl; el.klRaw = klRaw; el.relDofs = relDofs;
      el.ax3 = ax3; el.eizUse = eizUse; el.eiyUse = eiyUse; el.gayUse = gayUse; el.gazUse = gazUse;
      var map = [6 * el.a, 6 * el.a + 1, 6 * el.a + 2, 6 * el.a + 3, 6 * el.a + 4, 6 * el.a + 5,
                 6 * el.b, 6 * el.b + 1, 6 * el.b + 2, 6 * el.b + 3, 6 * el.b + 4, 6 * el.b + 5];
      K.addBlock(map, kg);
    });
    areaElems.forEach(function (ae) {
      var nn = ae.g.length, a2;
      if (ae.shell6 && ae.kl && ae.T) {
        var kgS = matMul(matMul(transpose(ae.T), ae.kl), ae.T);
        var map6 = [];
        for (a2 = 0; a2 < nn; a2++) {
          var b0 = 6 * ae.g[a2];
          map6.push(b0, b0 + 1, b0 + 2, b0 + 3, b0 + 4, b0 + 5);
        }
        K.addBlock(map6, kgS);
        return;
      }
      var pl = ae.plane || "xy", df = ae.dofs || [0, 1];
      var coords = ae.g.map(function (gi) { return locOf3(pl, all[gi][0], all[gi][1], all[gi][2]); });
      var ke = ae.kind === "q4" ? q4Stiffness(coords, ae.Dmat, ae.t).ke : cstStiffness(coords, ae.Dmat, ae.t).ke;
      var map2 = [];
      for (a2 = 0; a2 < nn; a2++) { map2.push(6 * ae.g[a2] + df[0], 6 * ae.g[a2] + df[1]); }
      K.addBlock(map2, ke);
    });

    var fixed = {}, supportFixed = {}, free = [];
    var BCKEY = ["ux", "uy", "uz", "rx", "ry", "rz"];
    var SPKEY = ["kx", "ky", "kz", "krx", "kry", "krz"];
    nodes.forEach(function (n) {
      var ni = idx[n.id], bc = n.bc || {};
      for (var d = 0; d < 6; d++) { if (bc[BCKEY[d]]) { fixed[6 * ni + d] = true; supportFixed[6 * ni + d] = true; } }
      var sp = n.springs;
      if (sp) {
        for (var ds = 0; ds < 6; ds++) {
          var kv = sp[SPKEY[ds]];
          if (kv > 0) { K.add(6 * ni + ds, 6 * ni + ds, kv); }
        }
      }
    });

    /* 地下室侧向土弹簧（m 法：k_s = m * z_depth * A_trib，施加于地下室外围节点 ux/uy） */
    var soilSpringsApplied = 0;
    if (C.soilM > 0 && model.storyMeta && Array.isArray(model.storyMeta.stories)) {
      var bsmtStories = model.storyMeta.stories.filter(function (s) { return s.isBasement; });
      if (bsmtStories.length) {
        var groundZ = bsmtStories[bsmtStories.length - 1].topElev;
        var minX3 = Infinity, maxX3 = -Infinity, minY3 = Infinity, maxY3 = -Infinity;
        nodes.forEach(function (n) {
          if (n.x < minX3) { minX3 = n.x; } if (n.x > maxX3) { maxX3 = n.x; }
          if (n.y < minY3) { minY3 = n.y; } if (n.y > maxY3) { maxY3 = n.y; }
        });
        var BxS = Math.max(1, maxX3 - minX3), ByS = Math.max(1, maxY3 - minY3);
        bsmtStories.forEach(function (bst) {
          var zDepth = Math.max(0.5, groundZ - (bst.baseElev + 0.5 * bst.h));
          var nList = (bst.nodeIds || []).map(nodeById).filter(Boolean);
          var perimX = nList.filter(function (n) { return Math.abs(n.x - minX3) < 0.1 || Math.abs(n.x - maxX3) < 0.1; });
          var perimY = nList.filter(function (n) { return Math.abs(n.y - minY3) < 0.1 || Math.abs(n.y - maxY3) < 0.1; });
          if (perimX.length) {
            var kxEach = C.soilM * zDepth * (2 * ByS * bst.h) / perimX.length;
            perimX.forEach(function (n) { var gi = idx[n.id]; if (gi !== undefined) { K.add(6 * gi, 6 * gi, kxEach); soilSpringsApplied++; } });
          }
          if (perimY.length) {
            var kyEach = C.soilM * zDepth * (2 * BxS * bst.h) / perimY.length;
            perimY.forEach(function (n) { var gi = idx[n.id]; if (gi !== undefined) { K.add(6 * gi + 1, 6 * gi + 1, kyEach); soilSpringsApplied++; } });
          }
        });
      }
    }

    var rzNodeSet = {};
    elems.forEach(function (el) {
      if (el.isRigidZone) { rzNodeSet[el.a] = true; rzNodeSet[el.b] = true; }
    });
    var mdNormal = 0;
    for (var dNorm = 0; dNorm < ndof; dNorm++) {
      var niNorm = Math.floor(dNorm / 6);
      if (!rzNodeSet[niNorm]) { mdNormal = Math.max(mdNormal, Math.abs(K.diag[dNorm])); }
    }
    if (mdNormal <= 0) {
      for (var dAll0 = 0; dAll0 < ndof; dAll0++) { mdNormal = Math.max(mdNormal, Math.abs(K.diag[dAll0])); }
    }

    // 步骤 3 优化：刚性楼板精确主从自由度消元（替代 1e4 罚函数，压缩自由度并改善条件数）
    var activeDiaphragms = 0;
    var diaphSlaveMap = null; // origDof -> [[masterDof, coeff], ...]
    var diaphSlaveSet = null;
    if (model.storyMeta && Array.isArray(model.storyMeta.diaphragms) && model.storyMeta.diaphragms.length) {
      diaphSlaveMap = {};
      diaphSlaveSet = new Uint8Array(ndof);
      model.storyMeta.diaphragms.forEach(function (diaph) {
        if (!diaph || diaph.mode !== "rigid" || !Array.isArray(diaph.nodeIds) || diaph.nodeIds.length < 2) { return; }
        var gSet = {};
        diaph.nodeIds.forEach(function (nid) {
          var gi = idx[nid];
          if (gi !== undefined && !supportFixed[6 * gi] && !supportFixed[6 * gi + 1] && !fixed[6 * gi] && !fixed[6 * gi + 1] && !fixed[6 * gi + 5]) {
            gSet[gi] = true;
          }
        });
        var gList = Object.keys(gSet).map(Number);
        if (gList.length < 2) { return; }
        var cx = 0, cy = 0;
        gList.forEach(function (gi) { cx += all[gi][0]; cy += all[gi][1]; });
        cx /= gList.length; cy /= gList.length;
        var masterG = gList[0], bestDist = Infinity;
        gList.forEach(function (gi) {
          var dd2 = Math.hypot(all[gi][0] - cx, all[gi][1] - cy);
          if (dd2 < bestDist) { bestDist = dd2; masterG = gi; }
        });
        var xm = all[masterG][0], ym = all[masterG][1];
        var dMx = 6 * masterG, dMy = 6 * masterG + 1, dMrz = 6 * masterG + 5;
        var slaveCount = 0;
        gList.forEach(function (gi) {
          if (gi === masterG) { return; }
          var dSx = 6 * gi, dSy = 6 * gi + 1, dSrz = 6 * gi + 5;
          if (diaphSlaveSet[dSx] || diaphSlaveSet[dSy] || diaphSlaveSet[dSrz]) { return; }
          var dx = all[gi][0] - xm, dy = all[gi][1] - ym;
          diaphSlaveMap[dSx] = [[dMx, 1], [dMrz, -dy]];
          diaphSlaveMap[dSy] = [[dMy, 1], [dMrz, dx]];
          diaphSlaveMap[dSrz] = [[dMrz, 1]];
          diaphSlaveSet[dSx] = 1;
          diaphSlaveSet[dSy] = 1;
          diaphSlaveSet[dSrz] = 1;
          slaveCount++;
        });
        if (slaveCount > 0) { activeDiaphragms++; }
      });
      if (activeDiaphragms === 0) { diaphSlaveMap = null; diaphSlaveSet = null; }
    }

    (function () {
      var eps = mdNormal * 1e-12;
      for (var d = 0; d < ndof; d++) {
        if (!fixed[d] && !(diaphSlaveSet && diaphSlaveSet[d]) && Math.abs(K.diag[d]) <= eps) {
          fixed[d] = true;
        }
      }
    })();
    for (var dd = 0; dd < ndof; dd++) { if (!fixed[dd]) { free.push(dd); } }

    // 若存在刚性楼板主从约束，将 K 经精确凝聚 K_red = T^T K T 缩减后送入求解器，并包装为兼容原 free 长度的 factor
    var Ksolve = K;
    var freeSolve = free;
    var wrapDiaphFactor = null;
    var condenseDiaphragmK = null;
    if (diaphSlaveMap && activeDiaphragms > 0) {
      var slaveKeys = Object.keys(diaphSlaveMap).map(Number);
      condenseDiaphragmK = function (Kraw) {
        var Kred = new SparseSym(ndof);
        for (var rD = 0; rD < ndof; rD++) {
          if (fixed[rD]) { continue; }
          var rTerms = diaphSlaveMap[rD] || [[rD, 1]];
          var dv0 = Kraw.diag[rD];
          if (dv0 !== 0) {
            for (var rt1 = 0; rt1 < rTerms.length; rt1++) {
              for (var rt2 = 0; rt2 < rTerms.length; rt2++) {
                Kred.add(rTerms[rt1][0], rTerms[rt2][0], dv0 * rTerms[rt1][1] * rTerms[rt2][1]);
              }
            }
          }
          var rowM = Kraw.rows[rD];
          if (rowM) {
            rowM.forEach(function (val, cD) {
              if (cD <= rD || fixed[cD] || val === 0) { return; }
              var cTerms = diaphSlaveMap[cD] || [[cD, 1]];
              for (var a1 = 0; a1 < rTerms.length; a1++) {
                var ra = rTerms[a1][0], ca = rTerms[a1][1];
                for (var b1 = 0; b1 < cTerms.length; b1++) {
                  var rb = cTerms[b1][0], cb = cTerms[b1][1];
                  var contrib = val * ca * cb;
                  Kred.add(ra, rb, contrib);
                  Kred.add(rb, ra, contrib);
                }
              }
            });
          }
        }
        return Kred;
      };
      freeSolve = [];
      for (var fd = 0; fd < free.length; fd++) {
        if (!diaphSlaveSet[free[fd]]) { freeSolve.push(free[fd]); }
      }
      Ksolve = condenseDiaphragmK(K);

      var origDof2Free = new Int32Array(ndof);
      origDof2Free.fill(-1);
      for (var fi0 = 0; fi0 < free.length; fi0++) { origDof2Free[free[fi0]] = fi0; }
      var origDof2Red = new Int32Array(ndof);
      origDof2Red.fill(-1);
      for (var ri0 = 0; ri0 < freeSolve.length; ri0++) { origDof2Red[freeSolve[ri0]] = ri0; }

      wrapDiaphFactor = function (innerFac) {
        if (!innerFac) { return null; }
        var nOrigFree = free.length;
        var nRedFree = freeSolve.length;
        return {
          ndof: ndof,
          nf: nOrigFree,
          nCore: innerFac.nCore,
          nElim: (innerFac.nElim || 0) + (nOrigFree - nRedFree),
          nDiaphElim: nOrigFree - nRedFree,
          bandwidth: innerFac.bandwidth,
          engine: innerFac.engine,
          free: free,
          dof2f: origDof2Free,
          solve: function (Ffull) {
            var Fred = new Float64Array(ndof);
            for (var d0 = 0; d0 < ndof; d0++) {
              var fv = Ffull[d0] || 0;
              if (fv === 0) { continue; }
              var tm = diaphSlaveMap[d0];
              if (tm) {
                for (var t = 0; t < tm.length; t++) { Fred[tm[t][0]] += fv * tm[t][1]; }
              } else {
                Fred[d0] += fv;
              }
            }
            var uOut = innerFac.solve(Fred);
            for (var s = 0; s < slaveKeys.length; s++) {
              var sd = slaveKeys[s];
              var tm2 = diaphSlaveMap[sd];
              var val = 0;
              for (var t2 = 0; t2 < tm2.length; t2++) { val += tm2[t2][1] * (uOut[tm2[t2][0]] || 0); }
              uOut[sd] = val;
            }
            return uOut;
          },
          solveFree: function (rhsFree) {
            var rhsRed = new Float64Array(nRedFree);
            for (var k = 0; k < nOrigFree; k++) {
              var fv = rhsFree[k] || 0;
              if (fv === 0) { continue; }
              var origD = free[k];
              var tm = diaphSlaveMap[origD];
              if (tm) {
                for (var t = 0; t < tm.length; t++) {
                  var rIdx = origDof2Red[tm[t][0]];
                  if (rIdx >= 0) { rhsRed[rIdx] += fv * tm[t][1]; }
                }
              } else {
                var rIdx2 = origDof2Red[origD];
                if (rIdx2 >= 0) { rhsRed[rIdx2] += fv; }
              }
            }
            var uRed = innerFac.solveFree(rhsRed);
            var uFree = new Float64Array(nOrigFree);
            for (var k2 = 0; k2 < nRedFree; k2++) {
              var oIdx = origDof2Free[freeSolve[k2]];
              if (oIdx >= 0) { uFree[oIdx] = uRed[k2]; }
            }
            for (var s = 0; s < slaveKeys.length; s++) {
              var sd = slaveKeys[s];
              var oIdx2 = origDof2Free[sd];
              if (oIdx2 < 0) { continue; }
              var tm2 = diaphSlaveMap[sd];
              var val = 0;
              for (var t2 = 0; t2 < tm2.length; t2++) {
                var rIdx3 = origDof2Red[tm2[t2][0]];
                if (rIdx3 >= 0) { val += tm2[t2][1] * uRed[rIdx3]; }
              }
              uFree[oIdx2] = val;
            }
            return uFree;
          },
          dispose: function () {
            if (typeof innerFac.dispose === "function") { innerFac.dispose(); }
          }
        };
      };
    }

    if (ctx && ctx._returnBeforeFactor) {
      return {
        is3D: true, K: Ksolve, free: freeSolve, stride: 6, ndof: ndof,
        finalize: function (fac) {
          factor3 = wrapDiaphFactor ? wrapDiaphFactor(fac) : fac;
          return { is3D: true, ndof: ndof, factor: factor3, solveCase: evalLoadCase3D };
        }
      };
    }
    var rawFactor3 = (ctx && ctx._preFactor) || factorizeSparseSym(Ksolve, freeSolve, 6, ndof, ctx && ctx._onProgress, null, ctx && ctx.solverEngine);
    var factor3 = (ctx && ctx._preFactor) ? rawFactor3 : (wrapDiaphFactor ? wrapDiaphFactor(rawFactor3) : rawFactor3);

    function evalLoadCase3D(loadCtx) {
      var mLoads = (loadCtx && loadCtx.memLoads) || {};
      var nLoads = (loadCtx && loadCtx.nodeLoads) || {};
      var aLoads = (loadCtx && loadCtx.areaLoads) || {};
      var F = new Float64Array(ndof);
      nodes.forEach(function (n) {
        var nl = nLoads[n.id], ni = idx[n.id];
        if (nl) {
          F[6 * ni] += nl.fx || 0; F[6 * ni + 1] += nl.fy || 0; F[6 * ni + 2] += nl.fz || 0;
          F[6 * ni + 3] += nl.mx || 0; F[6 * ni + 4] += nl.my || 0; F[6 * ni + 5] += nl.mz || 0;
        }
      });
      var caseElems = elems.map(function (el0) {
        var el = Object.assign({}, el0);
        var pLocalRaw = elemLoadLocal(el, mLoads);
        var pLocal = pLocalRaw;
        if (el.relDofs && el.relDofs.length) {
          el.pLocalRaw = pLocalRaw;
          pLocal = condenseLocalSystem(el.klRaw, pLocalRaw, el.relDofs).pl;
        }
        el.pLocal = pLocal;
        el.p = matVec(el.Rt, pLocal);
        var map = [6 * el.a, 6 * el.a + 1, 6 * el.a + 2, 6 * el.a + 3, 6 * el.a + 4, 6 * el.a + 5,
                   6 * el.b, 6 * el.b + 1, 6 * el.b + 2, 6 * el.b + 3, 6 * el.b + 4, 6 * el.b + 5];
        for (var i = 0; i < 12; i++) { F[map[i]] += el.p[i]; }
        return el;
      });
      var caseAreas = areaElems.map(function (ae0) { return Object.assign({}, ae0); });
      caseAreas.forEach(function (ae) {
        var ld = aLoads[ae.aid];
        if (!ld || (!ld.qx && !ld.qy && !ld.qz && !ld.pNormal)) { return; }
        if (ae.shell6 && ae.coords2) {
          var qxG = (ld.qx || 0) * (ld.isSurface ? 1.0 : ae.t);
          var qyG = (ld.qy || 0) * (ld.isSurface ? 1.0 : ae.t);
          var qzG = (ld.qz || 0) * ((ld.isSurface || ae.plane === "xy" || ae.plane === "3d") ? 1.0 : ae.t);
          if (ld.pNormal && ae.fr) {
            qxG += ld.pNormal * ae.fr.e3[0];
            qyG += ld.pNormal * ae.fr.e3[1];
            qzG += ld.pNormal * ae.fr.e3[2];
          }
          if (ae.kind === "q4") {
            var coordsS = ae.coords2, gS = 1 / Math.sqrt(3);
            [[-gS, -gS, 1], [gS, -gS, 1], [gS, gS, 1], [-gS, gS, 1]].forEach(function (gp) {
              var xi = gp[0], et = gp[1], w = gp[2], N = q4N(xi, et), J = [[0, 0], [0, 0]], a;
              for (a = 0; a < 4; a++) {
                var dNx = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4][a];
                var dNe = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4][a];
                J[0][0] += dNx * coordsS[a][0]; J[0][1] += dNx * coordsS[a][1];
                J[1][0] += dNe * coordsS[a][0]; J[1][1] += dNe * coordsS[a][1];
              }
              var det = Math.abs(J[0][0] * J[1][1] - J[0][1] * J[1][0]);
              for (a = 0; a < 4; a++) {
                F[6 * ae.g[a]]     += N[a] * qxG * det * w;
                F[6 * ae.g[a] + 1] += N[a] * qyG * det * w;
                F[6 * ae.g[a] + 2] += N[a] * qzG * det * w;
              }
            });
          } else {
            var As = ae.area || 0;
            for (var a3s = 0; a3s < 3; a3s++) {
              F[6 * ae.g[a3s]]     += qxG * As / 3;
              F[6 * ae.g[a3s] + 1] += qyG * As / 3;
              F[6 * ae.g[a3s] + 2] += qzG * As / 3;
            }
          }
          return;
        }
        var pl = ae.plane || "xy", df = ae.dofs || [0, 1];
        var qu = pl === "yz" ? (ld.qy || 0) : (ld.qx || 0);
        var qv = pl === "xy" ? (ld.qy || 0) : (ld.qz || 0);
        if (!qu && !qv) { return; }
        var qN = ae.g.map(function (gi) { return locOf3(pl, all[gi][0], all[gi][1], all[gi][2]); });
        if (ae.kind === "q4") {
          var coords = qN;
          var g = 1 / Math.sqrt(3);
          [[-g, -g, 1], [g, -g, 1], [g, g, 1], [-g, g, 1]].forEach(function (gp) {
            var xi = gp[0], et = gp[1], w = gp[2], N = q4N(xi, et);
            var J = [[0, 0], [0, 0]], a;
            for (a = 0; a < 4; a++) {
              var dNx = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4][a];
              var dNe = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4][a];
              J[0][0] += dNx * coords[a][0]; J[0][1] += dNx * coords[a][1];
              J[1][0] += dNe * coords[a][0]; J[1][1] += dNe * coords[a][1];
            }
            var det = Math.abs(J[0][0] * J[1][1] - J[0][1] * J[1][0]);
            for (a = 0; a < 4; a++) {
              F[6 * ae.g[a] + df[0]] += N[a] * qu * ae.t * det * w;
              F[6 * ae.g[a] + df[1]] += N[a] * qv * ae.t * det * w;
            }
          });
        } else {
          var p1 = qN[0], p2 = qN[1], p3 = qN[2];
          var A3 = Math.abs((p2[0] - p1[0]) * (p3[1] - p1[1]) - (p3[0] - p1[0]) * (p2[1] - p1[1])) / 2;
          for (var a3 = 0; a3 < 3; a3++) {
            F[6 * ae.g[a3] + df[0]] += qu * ae.t * A3 / 3;
            F[6 * ae.g[a3] + df[1]] += qv * ae.t * A3 / 3;
          }
        }
      });

      var u = factor3.solve(F);
      var ok = u.every(function (v) { return isFinite(v); });
      var pDeltaInfo3 = { enabled: false, iterations: 0, converged: true, failed: false, relErr: 0, ampRatio: 1.0, latAmpRatio: 1.0 };
      if (C.pDelta && ok && free.length > 0) {
        var maxU03 = 0, maxLat03 = 0;
        for (var ii03 = 0; ii03 < all.length; ii03++) {
          maxU03 = Math.max(maxU03, Math.hypot(u[6 * ii03], u[6 * ii03 + 1], u[6 * ii03 + 2]));
          maxLat03 = Math.max(maxLat03, Math.hypot(u[6 * ii03], u[6 * ii03 + 1]));
        }
        var iters3 = 0, pMaxIt3 = C.pDeltaMaxIter || 15, pTol3 = C.pDeltaTol || 1e-4;
        var pConv3 = false, pFail3 = false, pRelErr3 = Infinity;
        var iterHist3 = [{ iter: 0, maxDispMm: maxU03 * 1000, maxLatMm: maxLat03 * 1000, relErr: null, ampRatio: 1.0, latAmpRatio: 1.0 }];
        for (var it3 = 0; it3 < pMaxIt3; it3++) {
          var Ktot3 = K.clone();
          caseElems.forEach(function (el) {
            var ue = [u[6 * el.a], u[6 * el.a + 1], u[6 * el.a + 2], u[6 * el.a + 3], u[6 * el.a + 4], u[6 * el.a + 5],
                      u[6 * el.b], u[6 * el.b + 1], u[6 * el.b + 2], u[6 * el.b + 3], u[6 * el.b + 4], u[6 * el.b + 5]];
            var fl = matVec(el.kl, matVec(el.R, ue));
            var Ncurr = -(fl[0] - el.pLocal[0]);
            if (Math.abs(Ncurr) < 1e-9) { return; }
            var kgLoc = beamKg3D(Ncurr, el.Lsub);
            if (el.relDofs && el.relDofs.length) {
              kgLoc = condenseKgWithElastic(el.klRaw, kgLoc, el.relDofs);
            }
            var kgGlob = matMul(matMul(el.Rt, kgLoc), el.R);
            var map = [6 * el.a, 6 * el.a + 1, 6 * el.a + 2, 6 * el.a + 3, 6 * el.a + 4, 6 * el.a + 5,
                       6 * el.b, 6 * el.b + 1, 6 * el.b + 2, 6 * el.b + 3, 6 * el.b + 4, 6 * el.b + 5];
            Ktot3.addBlock(map, kgGlob);
          });
          var KtotSolve = condenseDiaphragmK ? condenseDiaphragmK(Ktot3) : Ktot3;
          var rawTmpFac3 = factorizeSparseSym(KtotSolve, freeSolve, 6, ndof, null, null, ctx && ctx.solverEngine, true);
          var tmpFac3 = wrapDiaphFactor ? wrapDiaphFactor(rawTmpFac3) : rawTmpFac3;
          var uNext3 = tmpFac3.solve(F);
          if (rawTmpFac3 && typeof rawTmpFac3.dispose === "function") { rawTmpFac3.dispose(); }
          if (!uNext3 || !uNext3.every(isFinite)) { pFail3 = true; break; }
          var diff3 = 0, norm3 = 1e-12;
          for (var dd3 = 0; dd3 < ndof; dd3++) { diff3 = Math.max(diff3, Math.abs(uNext3[dd3] - u[dd3])); norm3 = Math.max(norm3, Math.abs(uNext3[dd3])); }
          pRelErr3 = diff3 / norm3;
          u = uNext3; iters3 = it3 + 1;
          var curU3 = 0, curLat3 = 0;
          for (var iiStep3 = 0; iiStep3 < all.length; iiStep3++) {
            curU3 = Math.max(curU3, Math.hypot(u[6 * iiStep3], u[6 * iiStep3 + 1], u[6 * iiStep3 + 2]));
            curLat3 = Math.max(curLat3, Math.hypot(u[6 * iiStep3], u[6 * iiStep3 + 1]));
          }
          iterHist3.push({
            iter: iters3,
            maxDispMm: curU3 * 1000,
            maxLatMm: curLat3 * 1000,
            relErr: pRelErr3,
            ampRatio: maxU03 > 1e-12 ? (curU3 / maxU03) : 1.0,
            latAmpRatio: maxLat03 > 1e-12 ? (curLat3 / maxLat03) : 1.0
          });
          if (pRelErr3 < pTol3) { pConv3 = true; break; }
        }
        var maxU13 = 0, maxLat13 = 0;
        for (var ii13 = 0; ii13 < all.length; ii13++) {
          maxU13 = Math.max(maxU13, Math.hypot(u[6 * ii13], u[6 * ii13 + 1], u[6 * ii13 + 2]));
          maxLat13 = Math.max(maxLat13, Math.hypot(u[6 * ii13], u[6 * ii13 + 1]));
        }
        pDeltaInfo3 = {
          enabled: true,
          iterations: iters3,
          converged: pConv3,
          failed: pFail3,
          relErr: pRelErr3,
          maxDisp0Mm: maxU03 * 1000,
          maxDisp1Mm: maxU13 * 1000,
          maxLat0Mm: maxLat03 * 1000,
          maxLat1Mm: maxLat13 * 1000,
          ampRatio: maxU03 > 1e-12 ? (maxU13 / maxU03) : 1.0,
          latAmpRatio: maxLat03 > 1e-12 ? (maxLat13 / maxLat03) : 1.0,
          iterHistory: iterHist3
        };
      }

      var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
      caseElems.forEach(function (el) {
        var ue = [u[6 * el.a], u[6 * el.a + 1], u[6 * el.a + 2], u[6 * el.a + 3], u[6 * el.a + 4], u[6 * el.a + 5],
                  u[6 * el.b], u[6 * el.b + 1], u[6 * el.b + 2], u[6 * el.b + 3], u[6 * el.b + 4], u[6 * el.b + 5]];
        var ul = matVec(el.R, ue);
        if (el.relDofs && el.relDofs.length) {
          el.ulTrue = recoverReleasedLocalDisp(ul, el.klRaw, el.pLocalRaw || el.pLocal, el.relDofs);
        }
        var fl = matVec(el.kl, ul);
        for (var i = 0; i < 12; i++) { fl[i] -= el.pLocal[i]; }
        var N1 = -fl[0], Vy1 = fl[1], Vz1 = fl[2], T1 = fl[3], My1 = fl[4], Mz1 = fl[5];
        el.axial = N1; el.torsion = T1;
        maxN = Math.max(maxN, Math.abs(N1)); maxT = Math.max(maxT, Math.abs(T1));
        var stTs3 = buildElemStations(el, mLoads, 12);
        var pts = [];
        for (var k = 0; k < stTs3.length; k++) {
          var t = stTs3[k];
          var R2 = loadRes(el.member, el.xa, el.xa + t, mLoads);
          var J = (el.xa + t) * R2.A - R2.Bb;
          var Vy = Vy1 + R2.A;
          var Mz = -(Mz1 - Vy1 * t - J);
          var Vz = Vz1;
          var My = -(My1 + Vz1 * t);
          pts.push({ t: t, S: Vy, M: Mz, Vy: Vy, Vz: Vz, My: My, Mz: Mz, T: T1, V2: Vy, V3: Vz, M2: My, M3: Mz });
          maxM = Math.max(maxM, Math.abs(Mz), Math.abs(My)); maxV = Math.max(maxV, Math.abs(Vy), Math.abs(Vz));
        }
        // 精确捕捉跨内零剪力弯矩极值点
        for (var kz3 = 0; kz3 + 1 < pts.length; kz3++) {
          var vA3 = pts[kz3].Vy, vB3 = pts[kz3 + 1].Vy;
          if (vA3 * vB3 < 0 && (pts[kz3 + 1].t - pts[kz3].t) > 1e-5) {
            var tz3 = pts[kz3].t + (pts[kz3 + 1].t - pts[kz3].t) * (Math.abs(vA3) / (Math.abs(vA3) + Math.abs(vB3)));
            var Rz3 = loadRes(el.member, el.xa, el.xa + tz3, mLoads);
            var MzPeak3 = -(Mz1 - Vy1 * tz3 - ((el.xa + tz3) * Rz3.A - Rz3.Bb));
            maxM = Math.max(maxM, Math.abs(MzPeak3));
          }
        }
        el.forces = pts;
        if (!byMember[el.key]) { byMember[el.key] = []; }
        byMember[el.key].push(el);
      });

      var maxVM = 0, maxSX = 0, caseAreaNodal = [];
      function nodalAccC3(i) {
        if (!caseAreaNodal[i]) { caseAreaNodal[i] = { sx: 0, sy: 0, sz: 0, txy: 0, txz: 0, vm: 0, s1: 0, nx: 0, ny: 0, nz: 0, nxy: 0, nxz: 0, n: 0 }; }
        return caseAreaNodal[i];
      }
      caseAreas.forEach(function (ae) {
        var nn = ae.g.length, ue = [], a4, df = ae.dofs || [0, 1], pl = ae.plane || "xy";
        var mx = 0, my = 0, mxy = 0, vx = 0, vy = 0;
        if (ae.shell6 && ae.T && ae.Bb0 && ae.Db) {
          var ug = [];
          for (a4 = 0; a4 < nn; a4++) {
            var g0 = 6 * ae.g[a4];
            ug.push(u[g0], u[g0 + 1], u[g0 + 2], u[g0 + 3], u[g0 + 4], u[g0 + 5]);
          }
          var ul = matVec(ae.T, ug);
          for (a4 = 0; a4 < nn; a4++) { ue.push(ul[6 * a4], ul[6 * a4 + 1]); }
          var ub = [];
          for (a4 = 0; a4 < nn; a4++) { ub.push(ul[6 * a4 + 2], ul[6 * a4 + 3], ul[6 * a4 + 4]); }
          var kap = matVec(ae.Bb0, ub);
          var mb = matVec(ae.Db, kap);
          mx = mb[0]; my = mb[1]; mxy = mb[2];
          if (ae.Bs0 && ae.Ds) {
            var gam = matVec(ae.Bs0, ub);
            var vb = matVec(ae.Ds, gam);
            vx = vb[0]; vy = vb[1];
          }
        } else {
          for (a4 = 0; a4 < nn; a4++) { ue.push(u[6 * ae.g[a4] + df[0]], u[6 * ae.g[a4] + df[1]]); }
        }
        var eps = [0, 0, 0], r3, c3;
        for (r3 = 0; r3 < 3; r3++) { var s3 = 0; for (c3 = 0; c3 < 2 * nn; c3++) { s3 += ae.B[r3][c3] * ue[c3]; } eps[r3] = s3; }
        var stt = [0, 0, 0];
        for (r3 = 0; r3 < 3; r3++) { stt[r3] = ae.Dmat[r3][0] * eps[0] + ae.Dmat[r3][1] * eps[1] + ae.Dmat[r3][2] * eps[2]; }
        var sx = stt[0], sy = stt[1], txy = stt[2];
        var avg = (sx + sy) / 2, R = Math.hypot((sx - sy) / 2, txy);
        var s1 = avg + R, s2 = avg - R;
        var vm = Math.sqrt(Math.max(0, sx * sx - sx * sy + sy * sy + 3 * txy * txy));
        ae.s = {
          sx: sx, sy: sy, sz: sy, txy: txy, txz: txy, s1: s1, s2: s2, vm: vm,
          nx: sx * ae.t, ny: sy * ae.t, nz: sy * ae.t, nxy: txy * ae.t, nxz: txy * ae.t,
          mx: mx, my: my, mxy: mxy, vx: vx, vy: vy
        };
        ae.cx = 0; ae.cy = 0;
        for (var a5 = 0; a5 < nn; a5++) {
          var _lp = (pl === "3d" && ae.fr) ? projToShell2D(ae.fr, all[ae.g[a5]]) : locOf3(pl, all[ae.g[a5]][0], all[ae.g[a5]][1], all[ae.g[a5]][2]);
          ae.cx += _lp[0]; ae.cy += _lp[1];
        }
        ae.cx /= nn; ae.cy /= nn;
        maxVM = Math.max(maxVM, Math.abs(vm)); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sy));
        for (var a6 = 0; a6 < nn; a6++) {
          var acc = nodalAccC3(ae.g[a6]);
          acc.sx += sx; acc.sy += sy; acc.sz += sy; acc.txy += txy; acc.txz += txy;
          acc.vm += vm; acc.s1 += s1; acc.nx += sx * ae.t; acc.ny += sy * ae.t; acc.nz += sy * ae.t;
          acc.nxy += txy * ae.t; acc.nxz += txy * ae.t; acc.n++;
        }
      });

      var xyElems3 = caseAreas.filter(function (e) { return !e.plane || e.plane === "xy"; });
      var xzElems3 = caseAreas.filter(function (e) { return e.plane === "xz"; });
      var yzElems3 = caseAreas.filter(function (e) { return e.plane === "yz"; });
      var shellAreas3 = (model.areas || []).filter(function (a) { var g = areaGrid[a.id]; return g && g.plane; });
      var shellElems3 = caseAreas.filter(function (e) { return e.plane; });
      var shellCuts = buildShellCuts(shellAreas3, areaGrid, shellElems3);
      var allXY3 = all.map(function (p) { return [p[0], p[1]]; });
      var allXZ3 = all.map(function (p) { return [p[0], p[2]]; });
      var allYZ3 = all.map(function (p) { return [p[1], p[2]]; });
      var cutResults = {};
      (model.cuts || []).forEach(function (cut) {
        var pl = cut.plane || (xzElems3.length ? "xz" : (xyElems3.length ? "xy" : "yz"));
        var subE = pl === "xz" ? xzElems3 : (pl === "yz" ? yzElems3 : xyElems3);
        var subA = pl === "xz" ? allXZ3 : (pl === "yz" ? allYZ3 : allXY3);
        var rOne = integrateCuts([cut], subE, subA);
        cutResults[cut.id] = rOne[cut.id];
      });

      var maxDisp = 0;
      for (var i2 = 0; i2 < all.length; i2++) { maxDisp = Math.max(maxDisp, Math.hypot(u[6 * i2], u[6 * i2 + 1], u[6 * i2 + 2])); }
      if (ok && caseElems.length) {
        var tmpAna3 = { is3D: true, all3: all, u: u, memLoads: mLoads };
        for (var e3 = 0; e3 < caseElems.length; e3++) {
          var ce3 = caseElems[e3];
          for (var s3 = 1; s3 <= 3; s3++) {
            var d3v = evalElemDisp(tmpAna3, ce3, ce3.Lsub * (s3 * 0.25), mLoads);
            maxDisp = Math.max(maxDisp, Math.hypot(d3v[0], d3v[1], d3v[2]));
          }
        }
      }
      var hasZ = nodes.some(function (n) { return Math.abs(nzS(n)) > 1e-9; });
      var hl = nodes.map(function (n) { return hasZ ? nzS(n) : n.y; });
      var hmax = hl.length ? Math.max.apply(null, hl) : 0;
      var roof = 0, nr = 0;
      nodes.forEach(function (n) {
        var h = hasZ ? nzS(n) : n.y;
        if (Math.abs(h - hmax) < 1e-6) { roof += u[6 * idx[n.id]]; nr++; }
      });
      roof = nr ? roof / nr : 0;

      // 3D 精确支座反力与外荷载静力平衡统计（R = K*u - F，稀疏点积 O(nnz)）
      var extFx3 = 0, extFy3 = 0, extFz3 = 0, rxSum3 = 0, rySum3 = 0, rzSum3 = 0, rmxSum3 = 0, rmySum3 = 0, rmzSum3 = 0, reactByNode3 = {};
      for (var iEq3 = 0; iEq3 < all.length; iEq3++) {
        extFx3 += F[6 * iEq3] || 0;
        extFy3 += F[6 * iEq3 + 1] || 0;
        extFz3 += F[6 * iEq3 + 2] || 0;
      }
      if (ok) {
        nodes.forEach(function (n) {
          var ni = idx[n.id], d0 = 6 * ni, hasSup = false;
          for (var k = 0; k < 6; k++) { if (supportFixed[d0 + k]) { hasSup = true; break; } }
          if (!hasSup) { return; }
          var rfx = supportFixed[d0] ? (K.rowDot(d0, u) - (F[d0] || 0)) : 0;
          var rfy = supportFixed[d0 + 1] ? (K.rowDot(d0 + 1, u) - (F[d0 + 1] || 0)) : 0;
          var rfz = supportFixed[d0 + 2] ? (K.rowDot(d0 + 2, u) - (F[d0 + 2] || 0)) : 0;
          var rmx = supportFixed[d0 + 3] ? (K.rowDot(d0 + 3, u) - (F[d0 + 3] || 0)) : 0;
          var rmy = supportFixed[d0 + 4] ? (K.rowDot(d0 + 4, u) - (F[d0 + 4] || 0)) : 0;
          var rmz = supportFixed[d0 + 5] ? (K.rowDot(d0 + 5, u) - (F[d0 + 5] || 0)) : 0;
          rxSum3 += rfx; rySum3 += rfy; rzSum3 += rfz; rmxSum3 += rmx; rmySum3 += rmy; rmzSum3 += rmz;
          reactByNode3[n.id] = { rx: rfx, ry: rfy, rz: rfz, rmx: rmx, rmy: rmy, rmz: rmz };
        });
      }
      var reactions3 = {
        coordSys: "RHS-XYZ",
        extFx: extFx3, extFy: extFy3, extFz: extFz3,
        rx: rxSum3, ry: rySum3, rz: rzSum3, rmx: rmxSum3, rmy: rmySum3, rmz: rmzSum3,
        errFx: extFx3 + rxSum3, errFy: extFy3 + rySum3, errFz: extFz3 + rzSum3,
        byNode: reactByNode3
      };

      return {
        nodes: nodes, all: all.map(function (p) { return [p[0], p[2]]; }), all3: all, elems: caseElems, u: u, ok: ok, idx: idx, byMember: byMember,
        areaElems: caseAreas, areaNodal: caseAreaNodal, areaGrid: areaGrid, shellCuts: shellCuts,
        cutResults: cutResults, reactions: reactions3, dof: 6, is3D: true, skippedArea3D: skippedArea3D,
        pDelta: pDeltaInfo3, soilSpringsApplied: soilSpringsApplied, memLoads: mLoads,
        warn3D: skippedArea3D ? ("3D 内置求解跳过 " + skippedArea3D + " 个真斜面单元（仅共面 XY/XZ/YZ 者以膜刚度参与；精确解请用 OpenSees 真 3D 路径）") : null,
        res: { roof: roof * 1000, maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxT: maxT, maxVM: maxVM, maxSX: maxSX, nNode: nodes.length, nMember: (model.members || []).length, nArea: (model.areas || []).length }
      };
    }

    if (ctx && ctx._returnSystem) {
      return {
        is3D: true, stride: 6, ndof: ndof, model: model, nodes: nodes, all: all.map(function (p) { return [p[0], p[2]]; }), all3: all,
        idx: idx, elems: elems, areaElems: areaElems, areaGrid: areaGrid, Ksp: K, factor: factor3,
        fixed: fixed, supportFixed: supportFixed, free: free,
        skippedArea3D: skippedArea3D, activeDiaphragms: activeDiaphragms
      };
    }
    if (ctx && ctx._returnPrepared) {
      return { is3D: true, ndof: ndof, factor: factor3, solveCase: evalLoadCase3D };
    }
    return evalLoadCase3D(C);
  }

  /* ---------------- 动力 / 反应谱与多工况复用：一次装配+分解，无限次求解 ---------------- */
  function assemble(ctx) {
    var c2 = Object.assign({}, ctx || {}, { _returnSystem: true, nodeLoads: {}, memLoads: {}, areaLoads: {} });
    return solve(c2);
  }
  function prepare(ctx, opts) {
    var c2 = Object.assign({}, ctx || {}, {
      _returnPrepared: true, memLoads: {}, areaLoads: {},
      _onProgress: (opts && typeof opts.onProgress === "function") ? opts.onProgress : (ctx && ctx._onProgress)
    });
    return solve(c2);
  }
  function prepareAsync(ctx, opts) {
    opts = opts || {};
    var onProg = typeof opts.onProgress === "function" ? opts.onProgress : null;
    var stage = solve(Object.assign({}, ctx || {}, { _returnBeforeFactor: true, memLoads: {}, areaLoads: {} }));
    if (stage && stage._wasmFePrepared) {
      return Promise.resolve(stage.prep);
    }
    if (!stage || typeof stage.finalize !== "function") {
      return Promise.resolve(stage);
    }
    return factorizeSparseSym(stage.K, stage.free, stage.stride, stage.ndof, onProg, {
      chunkMs: opts.chunkMs || 45,
      isCancelled: opts.isCancelled
    }).then(function (fac) {
      return stage.finalize(fac);
    });
  }
  function solvePrepared(prep, loadCtx) {
    if (!prep || typeof prep.solveCase !== "function") { return null; }
    return prep.solveCase(loadCtx || {});
  }

  function recover(sys, uIn) {
    if (!sys || !uIn) { return null; }
    var is3D = !!sys.is3D, st = sys.stride || (is3D ? 6 : 3), ndof = sys.ndof;
    var u = uIn.slice(0, ndof);
    while (u.length < ndof) { u.push(0); }
    var ok = u.every(function (v) { return isFinite(v); });
    var nodes = sys.nodes || [], all = sys.all || [], all3 = sys.all3 || [], idx = sys.idx || {};
    var model = sys.model || { nodes: nodes, members: [], areas: [] };

    var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
    var elems = (sys.elems || []).map(function (el0) {
      var el = Object.assign({}, el0);
      var N = 12, pts = [], k, t;
      if (!is3D) {
        var ue = [u[3 * el.a], u[3 * el.a + 1], u[3 * el.a + 2], u[3 * el.b], u[3 * el.b + 1], u[3 * el.b + 2]];
        var ul2r = matVec(el.T, ue);
        if (el.relDofs && el.relDofs.length) {
          el.ulTrue = recoverReleasedLocalDisp(ul2r, el.klRaw, null, el.relDofs);
        }
        var fe = matVec(el.kl, ul2r);
        el.axial = -fe[0];
        maxN = Math.max(maxN, Math.abs(el.axial));
        for (k = 0; k <= N; k++) {
          t = el.Lsub * k / N;
          var S = fe[1], Mo = -(fe[2] - fe[1] * t);
          pts.push({ t: t, S: S, M: Mo });
          maxM = Math.max(maxM, Math.abs(Mo)); maxV = Math.max(maxV, Math.abs(S));
        }
      } else {
        var ue3 = [u[6 * el.a], u[6 * el.a + 1], u[6 * el.a + 2], u[6 * el.a + 3], u[6 * el.a + 4], u[6 * el.a + 5],
                   u[6 * el.b], u[6 * el.b + 1], u[6 * el.b + 2], u[6 * el.b + 3], u[6 * el.b + 4], u[6 * el.b + 5]];
        var ul3r = matVec(el.R, ue3);
        if (el.relDofs && el.relDofs.length) {
          el.ulTrue = recoverReleasedLocalDisp(ul3r, el.klRaw, null, el.relDofs);
        }
        var fl = matVec(el.kl, ul3r);
        var N1 = -fl[0], Vy1 = fl[1], Vz1 = fl[2], T1 = fl[3], My1 = fl[4], Mz1 = fl[5];
        el.axial = N1; el.torsion = T1;
        maxN = Math.max(maxN, Math.abs(N1)); maxT = Math.max(maxT, Math.abs(T1));
        for (k = 0; k <= N; k++) {
          t = el.Lsub * k / N;
          var Vy = Vy1, Mz = -(Mz1 - Vy1 * t), Vz = Vz1, My = -(My1 + Vz1 * t);
          pts.push({ t: t, S: Vy, M: Mz, Vy: Vy, Vz: Vz, My: My, Mz: Mz, T: T1, V2: Vy, V3: Vz, M2: My, M3: Mz });
          maxM = Math.max(maxM, Math.abs(Mz), Math.abs(My)); maxV = Math.max(maxV, Math.abs(Vy), Math.abs(Vz));
        }
      }
      el.forces = pts;
      if (!byMember[el.key]) { byMember[el.key] = []; }
      byMember[el.key].push(el);
      return el;
    });

    var maxVM = 0, maxSX = 0, areaNodal = [];
    function nodalAcc(i) {
      if (!areaNodal[i]) { areaNodal[i] = { sx: 0, sy: 0, sz: 0, txy: 0, txz: 0, vm: 0, s1: 0, nx: 0, ny: 0, nz: 0, nxy: 0, nxz: 0, n: 0 }; }
      return areaNodal[i];
    }
    var areaElems = (sys.areaElems || []).map(function (ae0) {
      var ae = Object.assign({}, ae0);
      var nn = ae.g.length, ue = [], df = is3D ? (ae.dofs || [0, 1]) : [0, 1];
      var mx = 0, my = 0, mxy = 0, vx = 0, vy = 0;
      if (is3D && ae.shell6 && ae.T && ae.Bb0 && ae.Db) {
        var ug = [];
        for (var a4s = 0; a4s < nn; a4s++) {
          var g0s = 6 * ae.g[a4s];
          ug.push(u[g0s] || 0, u[g0s + 1] || 0, u[g0s + 2] || 0, u[g0s + 3] || 0, u[g0s + 4] || 0, u[g0s + 5] || 0);
        }
        var uls = matVec(ae.T, ug);
        for (var a4m = 0; a4m < nn; a4m++) { ue.push(uls[6 * a4m], uls[6 * a4m + 1]); }
        var ubs = [];
        for (var a4b = 0; a4b < nn; a4b++) { ubs.push(uls[6 * a4b + 2], uls[6 * a4b + 3], uls[6 * a4b + 4]); }
        var mb = matVec(ae.Db, matVec(ae.Bb0, ubs));
        mx = mb[0]; my = mb[1]; mxy = mb[2];
        if (ae.Bs0 && ae.Ds) {
          var vb = matVec(ae.Ds, matVec(ae.Bs0, ubs));
          vx = vb[0]; vy = vb[1];
        }
      } else {
        for (var a4 = 0; a4 < nn; a4++) { ue.push(u[st * ae.g[a4] + df[0]] || 0, u[st * ae.g[a4] + df[1]] || 0); }
      }
      var eps = [0, 0, 0], r3, c3;
      for (r3 = 0; r3 < 3; r3++) { var s3 = 0; for (c3 = 0; c3 < 2 * nn; c3++) { s3 += ae.B[r3][c3] * ue[c3]; } eps[r3] = s3; }
      var stt = [0, 0, 0];
      for (r3 = 0; r3 < 3; r3++) { stt[r3] = ae.Dmat[r3][0] * eps[0] + ae.Dmat[r3][1] * eps[1] + ae.Dmat[r3][2] * eps[2]; }
      var sx = stt[0], sy = stt[1], txy = stt[2];
      var avg = (sx + sy) / 2, R = Math.hypot((sx - sy) / 2, txy);
      var s1 = avg + R, s2 = avg - R;
      var vm = Math.sqrt(Math.max(0, sx * sx - sx * sy + sy * sy + 3 * txy * txy));
      ae.s = { sx: sx, sy: sy, sz: sy, txy: txy, txz: txy, s1: s1, s2: s2, vm: vm, nx: sx * ae.t, ny: sy * ae.t, nz: sy * ae.t, nxy: txy * ae.t, nxz: txy * ae.t, mx: mx, my: my, mxy: mxy, vx: vx, vy: vy };
      ae.cx = 0; ae.cy = 0; ae.cz = 0;
      if (!is3D) {
        for (var a5 = 0; a5 < nn; a5++) { ae.cx += all[ae.g[a5]][0]; ae.cy += all[ae.g[a5]][1]; }
        ae.cx /= nn; ae.cy /= nn; ae.cz = ae.cy;
      } else {
        var pl3 = ae.plane || "xy";
        for (var a5b = 0; a5b < nn; a5b++) {
          var p3 = all3[ae.g[a5b]];
          ae.cx += (pl3 === "yz" ? p3[1] : p3[0]);
          ae.cy += (pl3 === "xy" ? p3[1] : p3[2]);
          ae.cz += p3[2];
        }
        ae.cx /= nn; ae.cy /= nn; ae.cz /= nn;
      }
      maxVM = Math.max(maxVM, Math.abs(vm)); maxSX = Math.max(maxSX, Math.abs(sx), Math.abs(sy));
      for (var a6 = 0; a6 < nn; a6++) {
        var acc = nodalAcc(ae.g[a6]);
        acc.sx += sx; acc.sy += sy; acc.sz += sy; acc.txy += txy; acc.txz += txy;
        acc.vm += vm; acc.s1 += s1; acc.nx += sx * ae.t; acc.ny += sy * ae.t; acc.nz += sy * ae.t; acc.nxy += txy * ae.t; acc.nxz += txy * ae.t; acc.n++;
      }
      return ae;
    });

    var maxDisp = 0, nPts = is3D ? all3.length : all.length;
    for (var i2 = 0; i2 < nPts; i2++) {
      maxDisp = Math.max(maxDisp, is3D ? Math.hypot(u[6 * i2], u[6 * i2 + 1], u[6 * i2 + 2]) : Math.hypot(u[3 * i2], u[3 * i2 + 1]));
    }
    var hs = nodes.map(function (n) { return isFinite(n.z) ? n.z : (n.y || 0); });
    var hmax = hs.length ? Math.max.apply(null, hs) : 0;
    var roof = 0, nr = 0;
    nodes.forEach(function (n) {
      var h = isFinite(n.z) ? n.z : (n.y || 0);
      if (Math.abs(h - hmax) < 1e-6 && idx[n.id] !== undefined) { roof += u[st * idx[n.id]]; nr++; }
    });
    roof = nr ? roof / nr : 0;

    return {
      nodes: nodes, all: all, all3: is3D ? all3 : undefined, elems: elems, u: u, ok: ok, idx: idx, byMember: byMember,
      areaElems: areaElems, areaNodal: areaNodal, areaGrid: sys.areaGrid || {}, shellCuts: {}, cutResults: {},
      dof: st, is3D: is3D,
      res: { roof: roof * 1000, maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxT: maxT, maxVM: maxVM, maxSX: maxSX, nNode: nodes.length, nMember: (model.members || []).length, nArea: (model.areas || []).length }
    };
  }

  /* 零对象分配紧凑型振型内力恢复（供 response_spectrum.js 高性能低内存 CQC/SRSS 组合）
   * memF  : Float64Array(nElems * 8)  -> [axial, torsion, Vy, Vz, My_start, My_end, Mz_start, Mz_end]
   * areaS : Float64Array(nAreas * 8)  -> [sx, sz, txz, mx, my, mxy, vx, vy]
   */
  function recoverFast(sys, uIn) {
    if (!sys || !uIn) { return null; }
    var is3D = !!sys.is3D, st = sys.stride || (is3D ? 6 : 3);
    var sElems = sys.elems || [], sAreas = sys.areaElems || [];
    var nE = sElems.length, nA = sAreas.length;
    if (is3D && sys.factor && sys.factor._fe && !sys.factor._fe._disposed) {
      var _feR = sys.factor._fe;
      var uF64 = (uIn instanceof Float64Array && uIn.length === sys.ndof) ? uIn : new Float64Array(sys.ndof);
      if (uF64 !== uIn) {
        for (var _ui = 0; _ui < Math.min(uIn.length, sys.ndof); _ui++) { uF64[_ui] = uIn[_ui] || 0; }
      }
      var bfR = nE > 0 ? _feR.beamLocalForces(uF64, nE) : new Float64Array(0);
      var memFR = new Float64Array(nE * 8);
      for (var eiR = 0; eiR < nE; eiR++) {
        var elR = sElems[eiR], boR = eiR * 12, offR = eiR * 8;
        memFR[offR]     = -bfR[boR];
        memFR[offR + 1] = bfR[boR + 3];
        memFR[offR + 2] = bfR[boR + 1];
        memFR[offR + 3] = bfR[boR + 2];
        memFR[offR + 4] = -bfR[boR + 4];
        memFR[offR + 5] = -(bfR[boR + 4] + bfR[boR + 2] * elR.Lsub);
        memFR[offR + 6] = -bfR[boR + 5];
        memFR[offR + 7] = -(bfR[boR + 5] - bfR[boR + 1] * elR.Lsub);
      }
      var areaSR = nA > 0 ? _feR.shellCenterStresses(uF64, nA) : new Float64Array(0);
      return { memF: memFR, areaS: areaSR };
    }
    var memF = new Float64Array(nE * 8);
    var areaS = new Float64Array(nA * 8);
    var ue2 = new Float64Array(6), ue3 = new Float64Array(12);
    for (var ei = 0; ei < nE; ei++) {
      var el = sElems[ei], off = ei * 8;
      if (!is3D) {
        var ia = 3 * el.a, ib = 3 * el.b;
        ue2[0] = uIn[ia] || 0; ue2[1] = uIn[ia + 1] || 0; ue2[2] = uIn[ia + 2] || 0;
        ue2[3] = uIn[ib] || 0; ue2[4] = uIn[ib + 1] || 0; ue2[5] = uIn[ib + 2] || 0;
        var fe = matVec(el.kl, matVec(el.T, ue2));
        memF[off]     = -fe[0];
        memF[off + 1] = 0;
        memF[off + 2] = fe[1];
        memF[off + 3] = 0;
        memF[off + 4] = 0;
        memF[off + 5] = 0;
        memF[off + 6] = -fe[2];
        memF[off + 7] = -(fe[2] - fe[1] * el.Lsub);
      } else {
        var ia3 = 6 * el.a, ib3 = 6 * el.b;
        for (var d = 0; d < 6; d++) { ue3[d] = uIn[ia3 + d] || 0; ue3[6 + d] = uIn[ib3 + d] || 0; }
        var fl = matVec(el.kl, matVec(el.R, ue3));
        memF[off]     = -fl[0];
        memF[off + 1] = fl[3];
        memF[off + 2] = fl[1];
        memF[off + 3] = fl[2];
        memF[off + 4] = -fl[4];
        memF[off + 5] = -(fl[4] + fl[2] * el.Lsub);
        memF[off + 6] = -fl[5];
        memF[off + 7] = -(fl[5] - fl[1] * el.Lsub);
      }
    }
    for (var ai = 0; ai < nA; ai++) {
      var ae = sAreas[ai], aoff = ai * 8, nn = ae.g.length;
      var ue = new Float64Array(2 * nn);
      var mx = 0, my = 0, mxy = 0, vx = 0, vy = 0;
      if (is3D && ae.shell6 && ae.T && ae.Bb0 && ae.Db) {
        var ug = new Float64Array(6 * nn);
        for (var a4s = 0; a4s < nn; a4s++) {
          var g0s = 6 * ae.g[a4s];
          for (var c0 = 0; c0 < 6; c0++) { ug[6 * a4s + c0] = uIn[g0s + c0] || 0; }
        }
        var uls = matVec(ae.T, ug);
        var ubs = new Float64Array(3 * nn);
        for (var a4m = 0; a4m < nn; a4m++) {
          ue[2 * a4m] = uls[6 * a4m]; ue[2 * a4m + 1] = uls[6 * a4m + 1];
          ubs[3 * a4m] = uls[6 * a4m + 2]; ubs[3 * a4m + 1] = uls[6 * a4m + 3]; ubs[3 * a4m + 2] = uls[6 * a4m + 4];
        }
        var mb = matVec(ae.Db, matVec(ae.Bb0, ubs));
        mx = mb[0]; my = mb[1]; mxy = mb[2];
        if (ae.Bs0 && ae.Ds) {
          var vb = matVec(ae.Ds, matVec(ae.Bs0, ubs));
          vx = vb[0]; vy = vb[1];
        }
      } else {
        var df = is3D ? (ae.dofs || [0, 1]) : [0, 1];
        for (var a4 = 0; a4 < nn; a4++) {
          ue[2 * a4] = uIn[st * ae.g[a4] + df[0]] || 0;
          ue[2 * a4 + 1] = uIn[st * ae.g[a4] + df[1]] || 0;
        }
      }
      var e0 = 0, e1 = 0, e2 = 0;
      var B0 = ae.B[0], B1 = ae.B[1], B2 = ae.B[2];
      for (var c3 = 0; c3 < 2 * nn; c3++) {
        var uv = ue[c3];
        e0 += B0[c3] * uv; e1 += B1[c3] * uv; e2 += B2[c3] * uv;
      }
      var D0 = ae.Dmat[0], D1 = ae.Dmat[1], D2 = ae.Dmat[2];
      areaS[aoff]     = D0[0] * e0 + D0[1] * e1 + D0[2] * e2;
      areaS[aoff + 1] = D1[0] * e0 + D1[1] * e1 + D1[2] * e2;
      areaS[aoff + 2] = D2[0] * e0 + D2[1] * e1 + D2[2] * e2;
      areaS[aoff + 3] = mx;
      areaS[aoff + 4] = my;
      areaS[aoff + 5] = mxy;
      areaS[aoff + 6] = vx;
      areaS[aoff + 7] = vy;
    }
    return { memF: memF, areaS: areaS };
  }

  function info() {
    return {
      name: "FrameLab built-in solver", version: VERSION,
      method: "direct stiffness, linear elastic",
      frame: "2D X-Z: Timoshenko beam-column (ux,uz,ry) + end releases/ecc; 3D(auto): Timoshenko beam 12x12 (ux,uy,uz,rx,ry,rz) + torsion + biaxial bending/shear + end releases/ecc + rigid diaphragms",
      plane: "Q4 (2x2 Gauss, center stress) / CST, plane stress or plane strain; stress sx,sz,txz",
      shell: "3D 6DOF flat shell (membrane + Mindlin-Reissner SRI bending/shear + drilling) supporting arbitrary 3D orientation, plate moments mx/my/mxy & shears vx/vy",
      units: "m, kN, kN*m, kPa; roof/maxDisp in mm",
      limits: ["linear elastic", "no material nonlinearity"]
    };
  }


  function solve(ctx) {
    if (!ctx || !ctx.model || !ctx.model.members) { return solveCore(ctx); }
    var dT = Number((ctx.D && ctx.D.tempDeltaT) || ctx.tempDeltaT || 0);
    var hasTemp = isFinite(dT) && Math.abs(dT) > 1e-6;
    var toMems = ctx.model.members.filter(function (m) { return m && m.tensionOnly; });
    if (!hasTemp && !toMems.length) {
      return solveCore(ctx);
    }

    // 浅拷贝 ctx 避免污染调用方
    var workCtx = Object.assign({}, ctx);
    var nodesMap = {};
    (ctx.model.nodes || []).forEach(function (n) { nodesMap[n.id] = n; });
    var is3D = (ctx.model.nodes || []).some(function (n) { return n && n.z != null && Math.abs(n.z) > 1e-6; });
    var tempPtByMid = {};

    if (hasTemp) {
      var nlCopy = (ctx.nodalLoads || []).map(function (l) { return Object.assign({}, l); });
      ctx.model.members.forEach(function (m) {
        var ni = nodesMap[m.i], nj = nodesMap[m.j];
        if (!ni || !nj) { return; }
        var dx = (nj.x || 0) - (ni.x || 0);
        var dy = (nj.y || 0) - (ni.y || 0);
        var dz = is3D ? ((nj.z || 0) - (ni.z || 0)) : 0;
        var L = Math.hypot(dx, dy, dz);
        if (L < 1e-6) { return; }
        var sec = (ctx.memSec && ctx.memSec[m.id]) || { b: 0.3, h: 0.5 };
        var mat = (ctx.memMat && ctx.memMat[m.id]) || { E: 3.0e7, label: "C30" };
        var A = sec.A || ((sec.b || 0.3) * (sec.h || 0.5));
        var E = mat.E || 3.0e7; // kPa
        var isSteel = /Q\d|S\d|A36|A992/i.test(mat.label || "");
        var alpha = isSteel ? 1.2e-5 : 1.0e-5;
        var Pt = alpha * E * A * dT; // kN (受热膨胀产生压应力，等价节点外推力)
        tempPtByMid[m.id] = Pt;
        var ux = dx / L, uy = dy / L, uz = dz / L;
        if (is3D) {
          nlCopy.push({ node: m.i, fx: -Pt * ux, fy: -Pt * uy, fz: -Pt * uz });
          nlCopy.push({ node: m.j, fx: Pt * ux, fy: Pt * uy, fz: Pt * uz });
        } else {
          nlCopy.push({ node: m.i, fx: -Pt * ux, fz: -Pt * uy });
          nlCopy.push({ node: m.j, fx: Pt * ux, fz: Pt * uy });
        }
      });
      workCtx.nodalLoads = nlCopy;
    }

    if (!toMems.length) {
      var resT = solveCore(workCtx);
      if (resT && resT.ok && hasTemp && resT.elems) {
        resT.elems.forEach(function (el) {
          var Pt = tempPtByMid[el.mid];
          if (Pt && el.N != null) { el.N -= Pt; }
        });
        resT.tempDeltaT = dT;
      }
      return resT;
    }

    // 只拉杆迭代：将受压只拉杆刚度折减至 1e-5 直到拉压状态收敛
    var deact = {};
    var res = null;
    var maxIter = 6;
    for (var it = 0; it < maxIter; it++) {
      var matCopy = Object.assign({}, ctx.memMat || {});
      Object.keys(deact).forEach(function (mid) {
        if (deact[mid]) {
          var baseM = matCopy[mid] || { E: 2.06e8, G: 7.9e7, label: "Q355" };
          matCopy[mid] = Object.assign({}, baseM, { E: (baseM.E || 2.06e8) * 1e-5, G: (baseM.G || 7.9e7) * 1e-5 });
        }
      });
      workCtx.memMat = matCopy;
      res = solveCore(workCtx);
      if (!res || !res.ok) { break; }
      var changed = false;
      toMems.forEach(function (m) {
        var el = (res.elems || []).filter(function (e) { return e && e.mid === m.id; })[0];
        var Nval = el ? Number(el.N || 0) : 0;
        if (hasTemp && tempPtByMid[m.id]) { Nval -= tempPtByMid[m.id]; }
        var shouldDeact = (Nval < -1e-4);
        if (!!deact[m.id] !== shouldDeact) {
          deact[m.id] = shouldDeact;
          changed = true;
        }
      });
      if (!changed) { break; }
    }
    if (res && res.ok) {
      if (hasTemp && res.elems) {
        res.elems.forEach(function (el) {
          var Pt = tempPtByMid[el.mid];
          if (Pt && el.N != null) { el.N -= Pt; }
        });
        res.tempDeltaT = dT;
      }
      res.deactivatedTensionIds = Object.keys(deact).filter(function (k) { return deact[k]; }).map(Number);
    }
    return res;
  }


  /**
   * 纯几何壳/面单元共节点网格预览（与 solve2D/solve3D 共用同一 buildConformingMeshPlan，
   * 不做刚度组装与求解，毫秒级完成；用于建模/延迟求解状态下实时显示真实细分网格）。
   */
  function buildAreaMeshPreview(ctx) {
    ctx = ctx || {};
    var C = {
      model: ctx.model || { nodes: [], members: [], areas: [] },
      NSUB: ctx.NSUB != null ? ctx.NSUB : ((ctx.D && ctx.D.NSUB != null) ? ctx.D.NSUB : 1),
      AMESH: ctx.AMESH != null ? ctx.AMESH : ((ctx.D && ctx.D.AMESH != null) ? ctx.D.AMESH : 2),
      HMAX: ctx.HMAX != null ? Number(ctx.HMAX)
        : ((ctx.D && ctx.D.HMAX != null) ? Number(ctx.D.HMAX)
        : ((ctx.AMESH != null || (ctx.D && ctx.D.AMESH != null)) ? 0 : 1.0)),
      memDiv: ctx.memDiv || {},
      areaDiv: ctx.areaDiv || {},
      areaSec: ctx.areaSec || {}
    };
    var model = C.model;
    var nodes = model.nodes || [];
    var areas = (model.areas || []).filter(function (a) { return a && a.etype !== "slab"; });
    var is3D = (ctx.dim === "3d") || (ctx.D && ctx.D.dim === "3d") ||
      nodes.some(function (n) { return Math.abs(n.y || 0) > 1e-9; }) ||
      areas.some(function (a) { return a.etype === "shell"; });
    var nodeById = {};
    nodes.forEach(function (n) { nodeById[n.id] = n; });
    function getNode(id) { return nodeById[id] || null; }
    function nzP(n) { return (n && isFinite(n.z)) ? n.z : ((n && isFinite(n.y)) ? n.y : 0); }
    function nyP(n) { return (n && isFinite(n.z)) ? (n.y || 0) : 0; }

    var all = [], all3 = [], idx = {}, keyMap = {};
    var tol = 1e-4;
    function nKey3(x, y, z) {
      return Math.round(x / tol) + "," + Math.round(y / tol) + "," + Math.round(z / tol);
    }
    function ensureNode3(x, y, z) {
      var k = nKey3(x, y, z);
      if (keyMap[k] !== undefined) { return keyMap[k]; }
      var gi = all3.length;
      keyMap[k] = gi;
      all3.push([x, y, z]);
      all.push(is3D ? [x, y, z] : [x, z]);
      return gi;
    }
    nodes.forEach(function (n) {
      var x = n.x || 0, y = is3D ? nyP(n) : 0, z = nzP(n);
      var gi = all3.length;
      idx[n.id] = gi;
      keyMap[nKey3(x, y, z)] = gi;
      all3.push([x, y, z]);
      all.push(is3D ? [x, y, z] : [x, z]);
    });

    if (!areas.length) {
      return { all: all, all3: all3, idx: idx, areaElems: [], areaGrid: {}, is3D: is3D };
    }

    function coord3(n) { return [n.x || 0, is3D ? nyP(n) : 0, nzP(n)]; }
    function effFrameDivP(m) {
      var n = clampInt(C.NSUB, 1, 50), o = C.memDiv[m.id];
      if (o) {
        n = clampInt(o.n || n, 1, 50);
        if (o.lmax > 0) {
          var nA = getNode(m.a), nB = getNode(m.b);
          var L = (nA && nB) ? _dist3Arr(coord3(nA), coord3(nB)) : (m.L || 0);
          if (L > 0) { n = Math.max(n, Math.ceil(L / o.lmax)); }
        }
        n = clampInt(n, 1, 50);
      }
      return n;
    }

    var meshPlan = buildConformingMeshPlan(
      model, getNode, coord3,
      function (a, P3) { return computeAreaDivSpec(P3, C.areaDiv[a.id], C.HMAX, C.AMESH); },
      effFrameDivP
    );
    var areaDivUse = meshPlan.areaPlan || {};
    var areaElems = [], areaGrid = {};

    areas.forEach(function (a) {
      var corners = (a.nodes || []).map(getNode).filter(Boolean);
      if (corners.length < 3) { return; }
      var P3d = corners.map(coord3);
      var dv = areaDivUse[a.id] || computeAreaDivSpec(P3d, C.areaDiv[a.id], C.HMAX, C.AMESH);
      var nx = dv.nx, ny = dv.ny;
      var sec = (C.areaSec && C.areaSec[a.id]) || {};
      var t = Math.max(1e-6, sec.t || 0.2);

      if (corners.length >= 4) {
        var us = dv.us, vs = dv.vs;
        if (!us || us.length < 2) { us = []; for (var ui = 0; ui <= nx; ui++) { us.push(ui / nx); } }
        if (!vs || vs.length < 2) { vs = []; for (var vi = 0; vi <= ny; vi++) { vs.push(vi / ny); } }
        nx = us.length - 1; ny = vs.length - 1;
        var gid = [], r, c;
        for (r = 0; r <= ny; r++) {
          gid[r] = [];
          var tt = vs[r];
          for (c = 0; c <= nx; c++) {
            var onC = (r === 0 && c === 0) ? 0 : (r === 0 && c === nx) ? 1 : (r === ny && c === nx) ? 2 : (r === ny && c === 0) ? 3 : -1;
            if (onC >= 0) {
              gid[r][c] = idx[a.nodes[onC]];
            } else {
              var sv = us[c];
              var wx = (1 - sv) * (1 - tt) * P3d[0][0] + sv * (1 - tt) * P3d[1][0] + sv * tt * P3d[2][0] + (1 - sv) * tt * P3d[3][0];
              var wy = (1 - sv) * (1 - tt) * P3d[0][1] + sv * (1 - tt) * P3d[1][1] + sv * tt * P3d[2][1] + (1 - sv) * tt * P3d[3][1];
              var wz = (1 - sv) * (1 - tt) * P3d[0][2] + sv * (1 - tt) * P3d[1][2] + sv * tt * P3d[2][2] + (1 - sv) * tt * P3d[3][2];
              gid[r][c] = ensureNode3(wx, wy, wz);
            }
          }
        }
        var outerG = [];
        for (c = 0; c <= nx; c++) { outerG.push(gid[0][c]); }
        for (r = 1; r <= ny; r++) { outerG.push(gid[r][nx]); }
        for (c = nx - 1; c >= 0; c--) { outerG.push(gid[ny][c]); }
        for (r = ny - 1; r >= 1; r--) { outerG.push(gid[r][0]); }
        areaGrid[a.id] = { nx: nx, ny: ny, us: us, vs: vs, outerG: outerG, t: t, preview: true };
        for (r = 0; r < ny; r++) {
          for (c = 0; c < nx; c++) {
            areaElems.push({
              aid: a.id, etype: a.etype, kind: "q4",
              g: [gid[r][c], gid[r][c + 1], gid[r + 1][c + 1], gid[r + 1][c]],
              t: t, preview: true
            });
          }
        }
      } else {
        var ntri = clampInt(nx, 1, 50);
        var topo = triSubCells([[0, 0], [1, 0], [0, 1]], ntri).tris;
        var gmap = [], kk, jj, ii;
        for (kk = 0; kk <= ntri; kk++) {
          for (jj = 0; jj <= ntri - kk; jj++) {
            ii = ntri - jj - kk;
            if (ii === ntri) { gmap.push(idx[a.nodes[0]]); }
            else if (jj === ntri) { gmap.push(idx[a.nodes[1]]); }
            else if (kk === ntri) { gmap.push(idx[a.nodes[2]]); }
            else {
              gmap.push(ensureNode3(
                (P3d[0][0] * ii + P3d[1][0] * jj + P3d[2][0] * kk) / ntri,
                (P3d[0][1] * ii + P3d[1][1] * jj + P3d[2][1] * kk) / ntri,
                (P3d[0][2] * ii + P3d[1][2] * jj + P3d[2][2] * kk) / ntri
              ));
            }
          }
        }
        areaGrid[a.id] = { nx: ntri, ny: ntri, t: t, preview: true };
        topo.forEach(function (tr) {
          areaElems.push({
            aid: a.id, etype: a.etype, kind: "cst",
            g: [gmap[tr[0]], gmap[tr[1]], gmap[tr[2]]],
            t: t, preview: true
          });
        });
      }
    });

    return { all: all, all3: all3, idx: idx, areaElems: areaElems, areaGrid: areaGrid, is3D: is3D };
  }

  var api = {
    version: VERSION, solve: solve, prepare: prepare, prepareAsync: prepareAsync, solvePrepared: solvePrepared,
    setSolverEngine: setSolverEngine, getSolverEngine: getSolverEngine,
    setShellFormulation: setShellFormulation, getShellFormulation: getShellFormulation,
    setLastUsedEngine: setLastUsedEngine, getLastUsedEngine: getLastUsedEngine, clearFactorCache: clearFactorCache,
    assemble: assemble, recover: recover, recoverFast: recoverFast,
    evalElemDisp: evalElemDisp, buildElemStations: buildElemStations,
    clampedParticularDisp: clampedParticularDisp,
    quadSubCellsUV: quadSubCellsUV,
    computeAreaDivSpec: computeAreaDivSpec,
    buildConformingMeshPlan: buildConformingMeshPlan,
    buildAreaMeshPreview: buildAreaMeshPreview,
    info: info,
    utils: {
      sectionProps: sectionProps, sectionProps3D: sectionProps3D,
      isTaperedSec: isTaperedSec, sectionAtT: sectionAtT, TAPER_MIN_SEG: TAPER_MIN_SEG, TAPER_MIN_SUB_LEN: TAPER_MIN_SUB_LEN,
      planeD: planeD, solveLin: solveLin, SparseSym: SparseSym, factorizeSparseSym: factorizeSparseSym, beamKg2D: beamKg2D, beamKg3D: beamKg3D, condenseKgWithElastic: condenseKgWithElastic, matMul: matMul, matVec: matVec
    }
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameSolver = api;
})(typeof window !== "undefined" ? window : globalThis);