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
 *   NSUB      杆件全局默认细分数（默认 5）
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
    Q235: { E: 2.06e8, nu: 0.30 }, Q345: { E: 2.06e8, nu: 0.30 },
    C30: { E: 3.00e7, nu: 0.20 }, C40: { E: 3.25e7, nu: 0.20 },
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
  function factorizeSparseSym(Ksp, free, stride, ndof) {
    var nf = free.length;
    if (nf === 0) {
      return {
        ndof: ndof, nf: 0, nCore: 0, nElim: 0, bandwidth: 0,
        solve: function () { return new Array(ndof).fill(0); },
        solveFree: function () { return new Float64Array(0); }
      };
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

    // 就地 Skyline LDL^T（对角存入 D，严格下三角存入 sky；v[k] = L[i,k]*D[k] 缓冲避免重复乘法）
    var D = new Float64Array(nc);
    var vScratch = new Float64Array(nc);
    var tinyGlobal = Math.max(1e-16, maxDiagAll * 1e-16);
    for (var iSky = 0; iSky < nc; iSky++) {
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

    return {
      ndof: ndof, nf: nf, nCore: nc, nElim: nf - nc, bandwidth: maxBw,
      free: free, dof2f: dof2f,
      solve: solveFull,
      solveFree: solveFree
    };
  }

  /* ---------------- 截面几何 ---------------- */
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
    return null;
  }
  /* 3D 截面特性：双向抗弯 Iy/Iz + 抗扭 J（内置 3D 杆系用；Iz 为 2D 面内弯曲惯性矩，保持与 2D 一致） */
  function sectionProps3D(sec) {
    if (!sec) { return null; }
    if (sec.type === "rect") {
      var b = sec.b, h = sec.h, A = b * h;
      var Iz = b * Math.pow(h, 3) / 12, Iy = h * Math.pow(b, 3) / 12;
      var mx = Math.max(b, h), mn = Math.min(b, h);
      var J = mx * Math.pow(mn, 3) * (1 / 3 - 0.21 * mn / mx);
      return { A: A, Iy: Iy, Iz: Iz, J: J, As: 5 / 6 * A };
    }
    if (sec.type === "circle") {
      var d = sec.d, A2 = Math.PI * d * d / 4, I2 = Math.PI * Math.pow(d, 4) / 64;
      return { A: A2, Iy: I2, Iz: I2, J: 2 * I2, As: 0.9 * A2 };
    }
    if (sec.type === "I") {
      var h2 = sec.h, b2 = sec.b, tw = sec.tw, tf = sec.tf;
      var A3 = 2 * b2 * tf + (h2 - 2 * tf) * tw;
      var Iz3 = (b2 * Math.pow(h2, 3) - (b2 - tw) * Math.pow(h2 - 2 * tf, 3)) / 12;
      var Iy3 = (2 * tf * Math.pow(b2, 3) + (h2 - 2 * tf) * Math.pow(tw, 3)) / 12;
      var J3 = (2 * b2 * Math.pow(tf, 3) + (h2 - 2 * tf) * Math.pow(tw, 3)) / 3;
      return { A: A3, Iy: Iy3, Iz: Iz3, J: J3, As: h2 * tw };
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
    return { kl: klOut, pl: plOut };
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
      var sz = sec.type === "circle" ? (sec.d || 0.4) : Math.max(sec.b || 0.4, sec.h || 0.4);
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
      out[m.id] = { eiFactor: eiF, gjFactor: gjF, rigidA: rA, rigidB: rB };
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
  function shell6LocalQ4(coords, E, nu, t, Dmat) {
    var kl = zeros(24, 24);
    // 1) 面内 Q4 膜刚度 (u, v)
    var qm = q4Stiffness(coords, Dmat, t);
    var a, b, r, c;
    for (a = 0; a < 4; a++) {
      for (b = 0; b < 4; b++) {
        for (r = 0; r < 2; r++) {
          for (c = 0; c < 2; c++) {
            kl[6 * a + r][6 * b + c] += qm.ke[2 * a + r][2 * b + c];
          }
        }
      }
    }
    // 2) Mindlin-Reissner 弯曲刚度 (2x2 Gauss) + 剪切刚度 (1x1 SRI 消除剪切自锁)
    var cDb = E * t * t * t / (12 * (1 - nu * nu));
    var Db = [[cDb, cDb * nu, 0], [cDb * nu, cDb, 0], [0, 0, cDb * (1 - nu) / 2]];
    var Gs = (5 / 6) * E * t / (2 * (1 + nu));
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
      var inv = [[J[1][1] / det, -J[0][1] / det], [-J[1][0] / det, J[0][0] / det]];
      var Nx = new Array(4), Ny = new Array(4);
      for (i = 0; i < 4; i++) {
        Nx[i] = inv[0][0] * dNxi[i] + inv[0][1] * dNet[i];
        Ny[i] = inv[1][0] * dNxi[i] + inv[1][1] * dNet[i];
      }
      return { N: N, Nx: Nx, Ny: Ny, det: Math.abs(det) };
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
    var g = 1 / Math.sqrt(3), areaTot = 0;
    [[-g, -g], [g, -g], [g, g], [-g, g]].forEach(function (gp) {
      var gr = q4Grad(gp[0], gp[1]);
      areaTot += gr.det;
      addPlateMat(buildBb(gr.Nx, gr.Ny), Db, gr.det);
    });
    // 1x1 缩减积分剪切（消除薄板剪切自锁）
    var gr0 = q4Grad(0, 0);
    var Bb0 = buildBb(gr0.Nx, gr0.Ny);
    var Bs0 = buildBs(gr0.N, gr0.Nx, gr0.Ny);
    addPlateMat(Bs0, Ds, gr0.det * 4);

    // 3) 钻孔自由度 rz 微弱刚度稳定（避免共面壳法向转角奇异，不引入显著人工刚度）
    var kDrill = 1e-4 * E * t * Math.max(areaTot, 1e-6);
    for (a = 0; a < 4; a++) {
      kl[6 * a + 5][6 * a + 5] += kDrill;
    }
    return { kl: kl, Bm0: qm.B0, Bb0: Bb0, Bs0: Bs0, Db: Db, Ds: Ds, area: areaTot };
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
    var kDrill = 1e-4 * E * t * A;
    for (a = 0; a < 3; a++) { kl[6 * a + 5][6 * a + 5] += kDrill; }
    return { kl: kl, Bm0: cm.B, Bb0: Bb0, Bs0: Bs0, Db: Db, Ds: Ds, area: A };
  }
  /* 3D 欧拉梁局部刚度 12x12（轴向 + 扭转 + 双向弯曲；自由度序 ux,uy,uz,rx,ry,rz × 两端） */
  function beamKe3D(EA, EIz, EIy, GJ, L) {
    var k = zeros(12, 12);
    function add(i, j, v) { k[i][j] += v; }
    var ea = EA / L, gj = GJ / L;
    add(0, 0, ea); add(0, 6, -ea); add(6, 0, -ea); add(6, 6, ea);
    add(3, 3, gj); add(3, 9, -gj); add(9, 3, -gj); add(9, 9, gj);
    var a = 12 * EIz / (L * L * L), b = 6 * EIz / (L * L), c = 4 * EIz / L, d = 2 * EIz / L;
    add(1, 1, a); add(1, 5, b); add(1, 7, -a); add(1, 11, b);
    add(5, 1, b); add(5, 5, c); add(5, 7, -b); add(5, 11, d);
    add(7, 1, -a); add(7, 5, -b); add(7, 7, a); add(7, 11, -b);
    add(11, 1, b); add(11, 5, d); add(11, 7, -b); add(11, 11, c);
    var a2 = 12 * EIy / (L * L * L), b2 = 6 * EIy / (L * L), c2 = 4 * EIy / L, d2 = 2 * EIy / L;
    add(2, 2, a2); add(2, 4, -b2); add(2, 8, -a2); add(2, 10, -b2);
    add(4, 2, -b2); add(4, 4, c2); add(4, 8, b2); add(4, 10, d2);
    add(8, 2, -a2); add(8, 4, b2); add(8, 8, a2); add(8, 10, b2);
    add(10, 2, -b2); add(10, 4, d2); add(10, 8, b2); add(10, 10, c2);
    return k;
  }  /* ---------------- 网格剖分 ---------------- */
  function quadSubCells(corners, nx, ny) {
    var P = corners, cells = [], r, c;
    var grid = [];
    for (r = 0; r <= ny; r++) {
      grid[r] = [];
      for (c = 0; c <= nx; c++) {
        var s = c / nx, t = r / ny;
        var x = (1 - s) * (1 - t) * P[0][0] + s * (1 - t) * P[1][0] + s * t * P[2][0] + (1 - s) * t * P[3][0];
        var y = (1 - s) * (1 - t) * P[0][1] + s * (1 - t) * P[1][1] + s * t * P[2][1] + (1 - s) * t * P[3][1];
        grid[r][c] = [x, y];
      }
    }
    for (r = 0; r < ny; r++) {
      for (c = 0; c < nx; c++) {
        cells.push([r * (nx + 1) + c, r * (nx + 1) + c + 1, (r + 1) * (nx + 1) + c + 1, (r + 1) * (nx + 1) + c]);
      }
    }
    return { grid: grid, cells: cells };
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
        [(1 + xi) / 4, (1 + et) / 4], [-(1 + xi) / 4, (1 - et) / 4]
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
      var DB = zeros(3, 8), r2, c2;
      for (r2 = 0; r2 < 3; r2++) { for (c2 = 0; c2 < 8; c2++) { DB[r2][c2] = Dmat[r2][0] * B[0][c2] + Dmat[r2][1] * B[1][c2] + Dmat[r2][2] * B[2][c2]; } }
      for (r2 = 0; r2 < 8; r2++) {
        for (c2 = 0; c2 < 8; c2++) {
          var s = B[0][r2] * DB[0][c2] + B[1][r2] * DB[1][c2] + B[2][r2] * DB[2][c2];
          ke[r2][c2] += s * t * Math.abs(det) * w;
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
  function elemLoadVector(el, memLoads) {
    var p = [0, 0, 0, 0, 0, 0], loads = (memLoads || {})[el.key] || [], xa = el.xa, Ls = el.Lsub;
    loads.forEach(function (ld) {
      if (ld.type === "point") {
        if ((ld.a >= xa - 1e-9) && (ld.a < xa + Ls - 1e-9 || xa + Ls >= el.member.L - 1e-9)) {
          var hp = hermiteTrans(clamp(ld.a - xa, 0, Ls), Ls, ld.P);
          for (var i = 0; i < 6; i++) { p[i] += hp[i]; }
        }
      } else {
        var s0 = xa, s1 = xa + Ls;
        if (ld.type === "trap") { s0 = Math.max(ld.c, xa); s1 = Math.min(ld.d, xa + Ls); }
        if (s1 <= s0) { return; }
        for (var k = 0; k < 4; k++) {
          var x = 0.5 * (s1 - s0) * GP[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = intensity(ld, x);
          if (q === 0) { continue; }
          var N = hermiteShapes(x - xa, Ls), wj = q * jac * GW[k];
          p[1] += N[0] * wj; p[2] += N[1] * wj; p[4] += N[2] * wj; p[5] += N[3] * wj;
        }
      }
    });
    return p;
  }
  function loadResultants(mem, x0, x1, memLoads) {
    var A = 0, Bb = 0, loads = (memLoads || {})[mem.id] || [];
    loads.forEach(function (ld) {
      if (ld.type === "point") { if (ld.a > x0 && ld.a <= x1) { A += ld.P; Bb += ld.P * ld.a; } return; }
      var s0, s1;
      if (ld.type === "udl") { s0 = Math.max(0, x0); s1 = Math.min(mem.L, x1); } else { s0 = Math.max(ld.c, x0); s1 = Math.min(ld.d, x1); }
      if (s1 <= s0) { return; }
      for (var k = 0; k < 4; k++) {
        var x = 0.5 * (s1 - s0) * GP[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = intensity(ld, x);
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
      var du = Lu / nx, dv = Lv / ny, r, c;
      function cs(r2, c2) { var e = list[r2 * nx + c2]; return e ? e.s : null; }
      var bu = [], bN = [], bV = [], bM = [];
      for (c = 0; c < nx; c++) {
        var N = 0, V = 0, M = 0;
        for (r = 0; r < ny; r++) {
          var s = cs(r, c);
          if (!s) { continue; }
          N += s.sx * t * dv; V += ((s.txz != null) ? s.txz : s.txy) * t * dv;
          M += -s.sx * t * ((r + 0.5) * dv - Lv / 2) * dv;
        }
        bu.push((c + 0.5) * du); bN.push(N); bV.push(V); bM.push(M);
      }
      var cv = [], cN = [], cV = [], cM = [];
      for (r = 0; r < ny; r++) {
        var N2 = 0, V2 = 0, M2 = 0;
        for (c = 0; c < nx; c++) {
          var s2 = cs(r, c);
          if (!s2) { continue; }
          var _sy2 = (s2.sz != null) ? s2.sz : s2.sy, _tx2 = (s2.txz != null) ? s2.txz : s2.txy;
          N2 += _sy2 * t * du; V2 += -_tx2 * t * du;
          M2 += _sy2 * t * ((c + 0.5) * du - Lu / 2) * du;
        }
        cv.push((r + 0.5) * dv); cN.push(N2); cV.push(V2); cM.push(M2);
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
  function solve(ctx) {
    ctx = ctx || {};
    var model = ctx.model || { nodes: [], members: [], areas: [], cuts: [] };
    var C = {
      NSUB: ctx.NSUB != null ? ctx.NSUB : 5,
      AMESH: ctx.AMESH != null ? ctx.AMESH : 2,
      memStiff: ctx.memStiff || {}, memMat: ctx.memMat || {}, memSec: ctx.memSec || {},
      memReleases: ctx.memReleases || {}, memEcc: ctx.memEcc || {},
      stiffMods: ctx.stiffMods || null, memMods: ctx.memMods || {},
      pDelta: !!ctx.pDelta, soilM: Number(ctx.soilM) || 0,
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
      return n;
    }
    function nzS(n) { return yo(n); }
    function d3(a, b) { return Math.hypot(a.x - b.x, nv(a) - nv(b), yo(a) - yo(b)); }
    function effAreaDiv(a) {
      var nx = clampInt(C.AMESH, 1, 50), ny = nx, o = C.areaDiv[a.id];
      if (o) { nx = clampInt(o.nx || nx, 1, 50); ny = clampInt(o.ny || ny, 1, 50); }
      if (o && o.hmax > 0) {
        var pts = a.nodes.map(nodeById).filter(Boolean), Lmax = 0, i;
        for (i = 0; i < pts.length; i++) {
          var p = pts[i], q = pts[(i + 1) % pts.length];
          Lmax = Math.max(Lmax, d3(p, q));
        }
        if (Lmax > 0) { var k = Math.min(50, Math.ceil(Lmax / o.hmax)); nx = Math.max(nx, k); ny = Math.max(ny, k); }
      }
      return { nx: nx, ny: ny };
    }
    function stiffOf(m) {
      if (C.memStiff[m.id]) { return C.memStiff[m.id]; }
      var mat = C.memMat[m.id], sec = C.memSec[m.id];
      if (mat && sec) {
        var p = sectionProps(sec);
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

    var areaDivUse = {}, memTarget = {};
    (model.areas || []).forEach(function (a) { var d = effAreaDiv(a); areaDivUse[a.id] = { nx: d.nx, ny: d.ny }; });
    (model.members || []).forEach(function (m) { memTarget[m.id] = effFrameDiv(m); });
    function edgeSameMember(p, q, m) {
      var mp = nodeById(m.a), mq = nodeById(m.b);
      if (!mp || !mq) { return false; }
      return (d3(mp, p) < 1e-6 && d3(mq, q) < 1e-6) ||
             (d3(mp, q) < 1e-6 && d3(mq, p) < 1e-6);
    }
    (model.areas || []).forEach(function (a) {
      var ids = a.nodes, cn = ids.length;
      for (var e = 0; e < cn; e++) {
        var p = nodeById(ids[e]), q = nodeById(ids[(e + 1) % cn]);
        if (!p || !q) { continue; }
        var isU = cn < 4 || e === 0 || e === 2;
        (model.members || []).forEach(function (m) {
          if (!edgeSameMember(p, q, m)) { return; }
          var n = Math.max(isU ? areaDivUse[a.id].nx : areaDivUse[a.id].ny, memTarget[m.id] || effFrameDiv(m));
          if (isU) { areaDivUse[a.id].nx = n; } else { areaDivUse[a.id].ny = n; }
          memTarget[m.id] = n;
        });
      }
    });

    (model.areas || []).forEach(function (a) {
      var corners = a.nodes.map(nodeById).filter(Boolean);
      if (corners.length < 3) { return; }
      var mat = areaMatOf(a.id), sec = areaSecOf(a.id);
      var Dmat = planeD(mat.E, mat.nu, sec.kind === "strain" || sec.kind === "shell-thick" ? "strain" : "stress");
      var t = Math.max(1e-6, sec.t || 0.2);
      var dv = areaDivUse[a.id] || effAreaDiv(a), nx = dv.nx, ny = dv.ny;
      if (corners.length >= 4) {
        var P = [corners[0], corners[1], corners[2], corners[3]].map(function (n) { return [n.x, nv(n)]; });
        var za = yo(corners[0]);
        areaGrid[a.id] = { nx: nx, ny: ny, P: P, t: t };
        var sub = quadSubCells(P, nx, ny), gid = [], r, c;
        for (r = 0; r <= ny; r++) {
          gid[r] = [];
          for (c = 0; c <= nx; c++) {
            var onCorner = (r === 0 && c === 0) ? 0 : (r === 0 && c === nx) ? 1 : (r === ny && c === nx) ? 2 : (r === ny && c === 0) ? 3 : -1;
            if (onCorner >= 0) { gid[r][c] = idx[a.nodes[onCorner]]; }
            else { gid[r][c] = ensureNode(sub.grid[r][c][0], sub.grid[r][c][1], za); }
          }
        }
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
      var Lm = Math.hypot(Bp[0] - A[0], Bp[1] - A[1]);
      if (Lm < 1e-9) { return; }   // 面外（Y向）杆件不参与 2D 内置求解（走 OpenSees 3D 路径），m.L 保留 3D 真长
      var na0 = nodeById(m.a), zm = na0 ? nzS(na0) : 0;
      m.L = Lm; m.ux = (Bp[0] - A[0]) / Lm; m.uz = (Bp[1] - A[1]) / Lm; m.uy = m.uz; m.x1 = A[0]; m.z1 = A[1]; m.y1 = A[1];
      var n = clampInt(memTarget[m.id] || effFrameDiv(m), 1, 60);
      var mod = mMods2[m.id] || { eiFactor: 1, gjFactor: 1, rigidA: 0, rigidB: 0 };
      var rA = Math.min(mod.rigidA || 0, 0.25 * Lm), rB = Math.min(mod.rigidB || 0, 0.25 * Lm);
      var ts = [], s;
      for (s = 0; s <= n; s++) { ts.push(s / n); }
      if (rA > 1e-4) { ts.push(rA / Lm); }
      if (rB > 1e-4) { ts.push(1 - rB / Lm); }
      var minX2 = Math.min(A[0], Bp[0]) - 1e-5, maxX2 = Math.max(A[0], Bp[0]) + 1e-5;
      var minY2 = Math.min(A[1], Bp[1]) - 1e-5, maxY2 = Math.max(A[1], Bp[1]) + 1e-5;
      for (var gi = 0; gi < all.length; gi++) {
        var gx2 = all[gi][0], gy2 = all[gi][1];
        if (gx2 < minX2 || gx2 > maxX2 || gy2 < minY2 || gy2 > maxY2) { continue; }
        var px = gx2 - A[0], py = gy2 - A[1];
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
      var ids2 = tsU.map(function (tt) { return ensureNode(A[0] + (Bp[0] - A[0]) * tt, A[1] + (Bp[1] - A[1]) * tt, zm); });
      for (var k = 0; k + 1 < ids2.length; k++) {
        if (ids2[k] === ids2[k + 1]) { continue; }
        var xm = 0.5 * (tsU[k] + tsU[k + 1]) * Lm;
        var isRz = (rA > 1e-4 && xm < rA - 1e-6) || (rB > 1e-4 && xm > Lm - rB + 1e-6);
        elems.push({
          key: m.id, member: m, a: ids2[k], b: ids2[k + 1],
          xa: tsU[k] * Lm, Lsub: (tsU[k + 1] - tsU[k]) * Lm,
          isFirst: k === 0, isLast: (k + 1 === ids2.length - 1),
          isRigidZone: isRz, eiFactor: mod.eiFactor || 1
        });
      }
    });

    var ndof = all.length * 3;
    var K = new SparseSym(ndof);
    var zeroP6 = [0, 0, 0, 0, 0, 0];
    elems.forEach(function (el) {
      var p1 = all[el.a], p2 = all[el.b];
      var st = stiffOf(el.member);
      var rzMul = el.isRigidZone ? 100 : 1;
      var eiUse = st.EI * (el.eiFactor || 1) * rzMul;
      var eaUse = st.EA * rzMul, gaUse = st.GA * rzMul;
      var mm = elemMatrices(p1[0], p1[1], p2[0], p2[1], eaUse, eiUse, gaUse);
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
      var ecc = C.memEcc[el.key] || el.member.ecc || null;
      if (ecc && (el.isFirst || el.isLast)) {
        var exA = el.isFirst ? (ecc.dxA || 0) : 0, ezA = el.isFirst ? (ecc.dzA || 0) : 0;
        var exB = el.isLast ? (ecc.dxB || 0) : 0, ezB = el.isLast ? (ecc.dzB || 0) : 0;
        if (exA || ezA || exB || ezB) { Tuse = matMul(Tuse, eccMat2D(exA, ezA, exB, ezB)); }
      }
      var Tt = transpose(Tuse);
      var kgUse = matMul(matMul(Tt, klUse), Tuse);
      el.kl = klUse; el.klRaw = klRaw; el.relDofs = relDofs; el.T = Tuse; el.Tt = Tt;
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

    var factor2 = factorizeSparseSym(K, free, 3, ndof);

    function evalLoadCase2D(loadCtx) {
      var mLoads = (loadCtx && loadCtx.memLoads) || {};
      var nLoads = (loadCtx && loadCtx.nodeLoads) || {};
      var aLoads = (loadCtx && loadCtx.areaLoads) || {};
      var F = new Float64Array(ndof);
      nodes.forEach(function (n) {
        var nl = nLoads[n.id], ni = idx[n.id];
        if (nl) { F[3 * ni] += nl.fx || 0; F[3 * ni + 1] += nlFZ(nl); F[3 * ni + 2] += nlMY(nl); }
      });
      var caseElems = elems.map(function (el0) {
        var el = Object.assign({}, el0);
        var pUse = elemLoadVector(el, mLoads);
        if (el.relDofs && el.relDofs.length) {
          pUse = condenseLocalSystem(el.klRaw, pUse, el.relDofs).pl;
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
      var pDeltaInfo = { enabled: false, iterations: 0, ampRatio: 1.0 };
      if (C.pDelta && ok && free.length > 0) {
        var maxU0 = 0;
        for (var ii0 = 0; ii0 < all.length; ii0++) { maxU0 = Math.max(maxU0, Math.hypot(u[3 * ii0], u[3 * ii0 + 1])); }
        var iters = 0;
        for (var it = 0; it < 3; it++) {
          var Ktot = K.clone();
          caseElems.forEach(function (el) {
            var ue = [u[3 * el.a], u[3 * el.a + 1], u[3 * el.a + 2], u[3 * el.b], u[3 * el.b + 1], u[3 * el.b + 2]];
            var fl = matVec(el.kl, matVec(el.T, ue));
            var Ncurr = -(fl[0] - el.p[0]);
            if (Math.abs(Ncurr) < 1e-9) { return; }
            var kgLoc = beamKg2D(Ncurr, el.Lsub);
            var kgGlob = matMul(matMul(el.Tt, kgLoc), el.T);
            var map = [3 * el.a, 3 * el.a + 1, 3 * el.a + 2, 3 * el.b, 3 * el.b + 1, 3 * el.b + 2];
            Ktot.addBlock(map, kgGlob);
          });
          var uNext = factorizeSparseSym(Ktot, free, 3, ndof).solve(F);
          if (!uNext.every(isFinite)) { break; }
          var diff = 0, norm = 1e-12;
          for (var dd2 = 0; dd2 < ndof; dd2++) { diff = Math.max(diff, Math.abs(uNext[dd2] - u[dd2])); norm = Math.max(norm, Math.abs(uNext[dd2])); }
          u = uNext; iters = it + 1;
          if (diff / norm < 1e-4) { break; }
        }
        var maxU1 = 0;
        for (var ii1 = 0; ii1 < all.length; ii1++) { maxU1 = Math.max(maxU1, Math.hypot(u[3 * ii1], u[3 * ii1 + 1])); }
        pDeltaInfo = { enabled: true, iterations: iters, ampRatio: maxU0 > 1e-12 ? (maxU1 / maxU0) : 1.0 };
      }

      var maxM = 0, maxV = 0, maxN = 0, byMember = {};
      caseElems.forEach(function (el) {
        var ue = [u[3 * el.a], u[3 * el.a + 1], u[3 * el.a + 2], u[3 * el.b], u[3 * el.b + 1], u[3 * el.b + 2]];
        var f = matVec(el.kl, matVec(el.T, ue));
        var fe = [f[0] - el.p[0], f[1] - el.p[1], f[2] - el.p[2], f[3] - el.p[3], f[4] - el.p[4], f[5] - el.p[5]];
        el.axial = -fe[0];
        maxN = Math.max(maxN, Math.abs(el.axial));
        var N = 12, pts = [];
        for (var k = 0; k <= N; k++) {
          var t = el.Lsub * k / N;
          var R2 = loadResultants(el.member, el.xa, el.xa + t, mLoads);
          var J = (el.xa + t) * R2.A - R2.Bb;
          var S = fe[1] + R2.A;
          var Mo = -(fe[2] - fe[1] * t - J);
          pts.push({ t: t, S: S, M: Mo });
          maxM = Math.max(maxM, Math.abs(Mo)); maxV = Math.max(maxV, Math.abs(S));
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
          var rmy = supportFixed[d0 + 2] ? (K.rowDot(d0 + 2, u) - (F[d0 + 2] || 0)) : 0;
          rxSum += rfx; rzSum += rfz; rmySum += rmy;
          reactByNode[n.id] = { rx: rfx, ry: 0, rz: rfz, rmx: 0, rmy: rmy, rmz: 0 };
        });
      }
      var reactions = {
        extFx: extFx, extFy: 0, extFz: extFz,
        rx: rxSum, ry: 0, rz: rzSum, rmx: 0, rmy: rmySum, rmz: 0,
        errFx: extFx + rxSum, errFy: 0, errFz: extFz + rzSum,
        byNode: reactByNode
      };

      return {
        nodes: nodes, all: all, elems: caseElems, u: u, ok: ok, idx: idx, byMember: byMember,
        areaElems: caseAreas, areaNodal: caseAreaNodal, areaGrid: areaGrid, shellCuts: shellCuts,
        cutResults: cutResults, reactions: reactions, pDelta: pDeltaInfo,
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
   * 触发条件见 solve() 内 is3DModel()。杆件为 3D 欧拉梁（轴向+扭转+双向弯曲），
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
      return n;
    }
    function effAreaDiv(a) {
      var nx = clampInt(C.AMESH, 1, 50), ny = nx, o = C.areaDiv[a.id];
      if (o) { nx = clampInt(o.nx || nx, 1, 50); ny = clampInt(o.ny || ny, 1, 50); }
      if (o && o.hmax > 0) {
        var pts = a.nodes.map(nodeById).filter(Boolean), Lmax = 0, i;
        for (i = 0; i < pts.length; i++) {
          var p = pts[i], q = pts[(i + 1) % pts.length];
          Lmax = Math.max(Lmax, d3(p, q));
        }
        if (Lmax > 0) { var k = Math.min(50, Math.ceil(Lmax / o.hmax)); nx = Math.max(nx, k); ny = Math.max(ny, k); }
      }
      return { nx: nx, ny: ny };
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
    function stiff3Of(m) {
      var ov = C.memStiff[m.id];
      if (ov) { return { EA: ov.EA, EIz: ov.EI, EIy: ov.EI, GJ: 0.77 * ov.EI }; }
      var mat = C.memMat[m.id], sec = C.memSec[m.id];
      if (mat && sec) {
        var p = sectionProps3D(sec);
        if (p && p.A > 0) {
          var G = mat.E / (2 * (1 + (mat.nu || 0.3)));
          return { EA: mat.E * p.A, EIz: mat.E * p.Iz, EIy: mat.E * p.Iy, GJ: G * p.J };
        }
      }
      var d = C.DEF_STIFF[m.type] || C.DEF_STIFF.user;
      return { EA: d.EA, EIz: d.EI, EIy: d.EI, GJ: 0.77 * d.EI };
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
      var L3 = d3(A, B);
      if (!(L3 > 1e-9)) { return; }
      m.L = L3;
      var Lm = Math.hypot(B.x - A.x, B.y - A.y);
      if (Lm > 1e-9) { m.ux = (B.x - A.x) / Lm; m.uy = (B.y - A.y) / Lm; m.x1 = A.x; m.y1 = A.y; }
    });
    /* 杆—面共边细分协调（对照 2D solve：共边杆件与面单元取最大细分，保证节点共享、计算一致） */
    var areaDivUse3 = {}, memTarget3 = {};
    (model.areas || []).forEach(function (a) { var d = effAreaDiv(a); areaDivUse3[a.id] = { nx: d.nx, ny: d.ny }; });
    (model.members || []).forEach(function (m) { memTarget3[m.id] = effFrameDiv(m); });
    function edgeSameMember3(p, q, m) {
      var mp = nodeById(m.a), mq = nodeById(m.b);
      if (!mp || !mq) { return false; }
      return (d3(mp, p) < 1e-6 && d3(mq, q) < 1e-6) ||
             (d3(mp, q) < 1e-6 && d3(mq, p) < 1e-6);
    }
    (model.areas || []).forEach(function (a) {
      var ids = a.nodes, cn = ids.length;
      for (var e = 0; e < cn; e++) {
        var p = nodeById(ids[e]), q = nodeById(ids[(e + 1) % cn]);
        if (!p || !q) { continue; }
        var isU = cn < 4 || e === 0 || e === 2;
        (model.members || []).forEach(function (m) {
          if (!edgeSameMember3(p, q, m)) { return; }
          var n = Math.max(isU ? areaDivUse3[a.id].nx : areaDivUse3[a.id].ny, memTarget3[m.id] || effFrameDiv(m));
          if (isU) { areaDivUse3[a.id].nx = n; } else { areaDivUse3[a.id].ny = n; }
          memTarget3[m.id] = n;
        });
      }
    });
    var mMods3 = computeMemberModifiers(model, C);
    (model.members || []).forEach(function (m) {
      var A = nodeById(m.a), B = nodeById(m.b);
      if (!A || !B) { return; }
      var L3 = d3(A, B);
      if (!(L3 > 1e-9)) { return; }
      var ex = (B.x - A.x) / L3, ey = (B.y - A.y) / L3, ez = (nzS(B) - nzS(A)) / L3;
      var n = clampInt(memTarget3[m.id] || effFrameDiv(m), 1, 60), ts = [], s;
      var mod = mMods3[m.id] || { eiFactor: 1, gjFactor: 1, rigidA: 0, rigidB: 0 };
      var rA = Math.min(mod.rigidA || 0, 0.25 * L3), rB = Math.min(mod.rigidB || 0, 0.25 * L3);
      for (s = 0; s <= n; s++) { ts.push(s / n); }
      if (rA > 1e-4) { ts.push(rA / L3); }
      if (rB > 1e-4) { ts.push(1 - rB / L3); }
      var minX3b = Math.min(A.x, B.x) - 1e-5, maxX3b = Math.max(A.x, B.x) + 1e-5;
      var minY3b = Math.min(A.y, B.y) - 1e-5, maxY3b = Math.max(A.y, B.y) + 1e-5;
      var minZ3b = Math.min(nzS(A), nzS(B)) - 1e-5, maxZ3b = Math.max(nzS(A), nzS(B)) + 1e-5;
      var gi;
      for (gi = 0; gi < all.length; gi++) {
        var gx3 = all[gi][0], gy3 = all[gi][1], gz3 = all[gi][2];
        if (gx3 < minX3b || gx3 > maxX3b || gy3 < minY3b || gy3 > maxY3b || gz3 < minZ3b || gz3 > maxZ3b) { continue; }
        var px = gx3 - A.x, py = gy3 - A.y, pz = gz3 - nzS(A);
        var proj = px * ex + py * ey + pz * ez;
        if (proj <= 1e-7 || proj >= L3 - 1e-7) { continue; }
        var qx = px - proj * ex, qy = py - proj * ey, qz = pz - proj * ez;
        if (Math.hypot(qx, qy, qz) < 1e-6) { ts.push(proj / L3); }
      }
      ts.sort(function (x, y) { return x - y; });
      var tu = [];
      for (s = 0; s < ts.length; s++) { if (!tu.length || ts[s] - tu[tu.length - 1] > 1e-7) { tu.push(ts[s]); } }
      tu[0] = 0; tu[tu.length - 1] = 1;
      var zm = nzS(A);
      var ids2 = tu.map(function (tt) { return ensureNode(A.x + (B.x - A.x) * tt, A.y + (B.y - A.y) * tt, zm + (nzS(B) - zm) * tt); });
      for (var k = 0; k + 1 < ids2.length; k++) {
        if (ids2[k] === ids2[k + 1]) { continue; }
        var xm = 0.5 * (tu[k] + tu[k + 1]) * L3;
        var isRz = (rA > 1e-4 && xm < rA - 1e-6) || (rB > 1e-4 && xm > L3 - rB + 1e-6);
        elems.push({
          key: m.id, member: m, a: ids2[k], b: ids2[k + 1],
          xa: tu[k] * L3, Lsub: (tu[k + 1] - tu[k]) * L3,
          isFirst: k === 0, isLast: (k + 1 === ids2.length - 1),
          isRigidZone: isRz, eiFactor: mod.eiFactor || 1, gjFactor: mod.gjFactor || 1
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
    (model.areas || []).forEach(function (a) {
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
        areaGrid[a.id] = { nx: nx, ny: ny, P: P, t: t, plane: plane || "3d" };
        var gid = [], r, c;
        for (r = 0; r <= ny; r++) {
          gid[r] = [];
          for (c = 0; c <= nx; c++) {
            var onC = (r === 0 && c === 0) ? 0 : (r === 0 && c === nx) ? 1 : (r === ny && c === nx) ? 2 : (r === ny && c === 0) ? 3 : -1;
            if (onC >= 0) {
              gid[r][c] = idx[a.nodes[onC]];
            } else {
              var s = c / nx, tt = r / ny;
              var wx = (1 - s) * (1 - tt) * P3d[0][0] + s * (1 - tt) * P3d[1][0] + s * tt * P3d[2][0] + (1 - s) * tt * P3d[3][0];
              var wy = (1 - s) * (1 - tt) * P3d[0][1] + s * (1 - tt) * P3d[1][1] + s * tt * P3d[2][1] + (1 - s) * tt * P3d[3][1];
              var wz = (1 - s) * (1 - tt) * P3d[0][2] + s * (1 - tt) * P3d[1][2] + s * tt * P3d[2][2] + (1 - s) * tt * P3d[3][2];
              gid[r][c] = ensureNode(wx, wy, wz);
            }
          }
        }
        for (r = 0; r < ny; r++) {
          for (c = 0; c < nx; c++) {
            var g = [gid[r][c], gid[r][c + 1], gid[r + 1][c + 1], gid[r + 1][c]];
            if (isShell6) {
              var coordsS = g.map(function (gi2) { return projToShell2D(frA, all[gi2]); });
              var sh = shell6LocalQ4(coordsS, mat.E, mat.nu, t, Dmat);
              var Ts = shellRotMatrix(frA, 4);
              areaElems.push({
                aid: a.id, etype: a.etype, kind: "q4", shell6: true, g: g,
                B: sh.Bm0, Bb0: sh.Bb0, Bs0: sh.Bs0, Db: sh.Db, Ds: sh.Ds,
                kl: sh.kl, T: Ts, fr: frA, coords2: coordsS, area: sh.area,
                Dmat: Dmat, t: t, plane: plane || "3d", dofs: dofs
              });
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
      loads.forEach(function (ld) {
        if (ld.type === "point") {
          if ((ld.a >= xa - 1e-9) && (ld.a < xa + Ls - 1e-9 || xa + Ls >= Lm - 1e-9)) {
            var xx = clamp(ld.a - xa, 0, Ls), N = hShapes(xx, Ls);
            p[1] += N[0] * ld.P; p[5] += N[1] * ld.P; p[7] += N[2] * ld.P; p[11] += N[3] * ld.P;
          }
        } else {
          var s0 = xa, s1 = xa + Ls;
          if (ld.type === "trap") { s0 = Math.max(ld.c, xa); s1 = Math.min(ld.d, xa + Ls); }
          if (s1 <= s0) { return; }
          for (var k = 0; k < 4; k++) {
            var x = 0.5 * (s1 - s0) * GP3[k] + 0.5 * (s0 + s1), jac = 0.5 * (s1 - s0), q = inten(ld, x);
            if (q === 0) { continue; }
            var Nh = hShapes(x - xa, Ls), wj = q * jac * GW3[k];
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

    /* 组装（6 自由度/节点：ux,uy,uz,rx,ry,rz；稀疏对称矩阵） */
    var ndof = all.length * 6;
    var K = new SparseSym(ndof);
    var zeroP12 = new Array(12).fill(0);
    elems.forEach(function (el) {
      var p1 = all[el.a], p2 = all[el.b];
      var st = stiff3Of(el.member);
      var ax3 = beamAxes3D(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
      var Lsub = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]) || el.Lsub;
      var rzMul = el.isRigidZone ? 100 : 1;
      var klRaw = beamKe3D(
        st.EA * rzMul,
        st.EIz * (el.eiFactor || 1) * rzMul,
        st.EIy * (el.member.isCouplingBeam ? (el.eiFactor || 1) : 1) * rzMul,
        st.GJ * (el.gjFactor || 1) * rzMul,
        Lsub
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
      var ecc = C.memEcc[el.key] || el.member.ecc || null;
      if (ecc && (el.isFirst || el.isLast)) {
        var eA = el.isFirst ? [ecc.dxA || 0, ecc.dyA || 0, ecc.dzA || 0] : [0, 0, 0];
        var eB = el.isLast ? [ecc.dxB || 0, ecc.dyB || 0, ecc.dzB || 0] : [0, 0, 0];
        if (eA[0] || eA[1] || eA[2] || eB[0] || eB[1] || eB[2]) {
          R = matMul(R, eccMat3D(eA, eB));
        }
      }
      var Rt = transpose(R);
      var kg = matMul(matMul(Rt, kl), R);
      el.R = R; el.Rt = Rt; el.kl = kl; el.klRaw = klRaw; el.relDofs = relDofs;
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

    var activeDiaphragms = 0;
    if (model.storyMeta && Array.isArray(model.storyMeta.diaphragms) && model.storyMeta.diaphragms.length) {
      var maxDiagU = 0, maxDiagR = 0;
      for (var dDiag = 0; dDiag < all.length; dDiag++) {
        if (rzNodeSet[dDiag]) { continue; }
        maxDiagU = Math.max(maxDiagU, Math.abs(K.diag[6 * dDiag]), Math.abs(K.diag[6 * dDiag + 1]));
        maxDiagR = Math.max(maxDiagR, Math.abs(K.diag[6 * dDiag + 5]));
      }
      if (maxDiagU <= 0) {
        for (var dDiag2 = 0; dDiag2 < all.length; dDiag2++) {
          maxDiagU = Math.max(maxDiagU, Math.abs(K.diag[6 * dDiag2]), Math.abs(K.diag[6 * dDiag2 + 1]));
          maxDiagR = Math.max(maxDiagR, Math.abs(K.diag[6 * dDiag2 + 5]));
        }
      }
      var penU = (maxDiagU > 0 ? maxDiagU : 1e7) * 1e4;
      var penR = (maxDiagR > 0 ? maxDiagR : 1e6) * 1e4;
      function addQuadConstraint(terms, alpha) {
        for (var p = 0; p < terms.length; p++) {
          var dp = terms[p][0], cp = terms[p][1];
          for (var q = 0; q < terms.length; q++) {
            K.add(dp, terms[q][0], alpha * cp * terms[q][1]);
          }
        }
      }
      model.storyMeta.diaphragms.forEach(function (diaph) {
        if (!diaph || diaph.mode !== "rigid" || !Array.isArray(diaph.nodeIds) || diaph.nodeIds.length < 2) { return; }
        var gSet = {};
        diaph.nodeIds.forEach(function (nid) {
          var gi = idx[nid];
          if (gi !== undefined && !supportFixed[6 * gi] && !supportFixed[6 * gi + 1]) { gSet[gi] = true; }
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
        gList.forEach(function (gi) {
          if (gi === masterG) { return; }
          var dx = all[gi][0] - xm, dy = all[gi][1] - ym;
          addQuadConstraint([[6 * gi, 1], [dMx, -1], [dMrz, dy]], penU);
          addQuadConstraint([[6 * gi + 1, 1], [dMy, -1], [dMrz, -dx]], penU);
          addQuadConstraint([[6 * gi + 5, 1], [dMrz, -1]], penR);
        });
        activeDiaphragms++;
      });
    }

    (function () {
      var eps = mdNormal * 1e-12;
      for (var d = 0; d < ndof; d++) { if (!fixed[d] && Math.abs(K.diag[d]) <= eps) { fixed[d] = true; } }
    })();
    for (var dd = 0; dd < ndof; dd++) { if (!fixed[dd]) { free.push(dd); } }

    var factor3 = factorizeSparseSym(K, free, 6, ndof);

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
        var pLocal = elemLoadLocal(el, mLoads);
        if (el.relDofs && el.relDofs.length) {
          pLocal = condenseLocalSystem(el.klRaw, pLocal, el.relDofs).pl;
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
      var pDeltaInfo3 = { enabled: false, iterations: 0, ampRatio: 1.0 };
      if (C.pDelta && ok && free.length > 0) {
        var maxU03 = 0;
        for (var ii03 = 0; ii03 < all.length; ii03++) { maxU03 = Math.max(maxU03, Math.hypot(u[6 * ii03], u[6 * ii03 + 1], u[6 * ii03 + 2])); }
        var iters3 = 0;
        for (var it3 = 0; it3 < 3; it3++) {
          var Ktot3 = K.clone();
          caseElems.forEach(function (el) {
            var ue = [u[6 * el.a], u[6 * el.a + 1], u[6 * el.a + 2], u[6 * el.a + 3], u[6 * el.a + 4], u[6 * el.a + 5],
                      u[6 * el.b], u[6 * el.b + 1], u[6 * el.b + 2], u[6 * el.b + 3], u[6 * el.b + 4], u[6 * el.b + 5]];
            var fl = matVec(el.kl, matVec(el.R, ue));
            var Ncurr = -(fl[0] - el.pLocal[0]);
            if (Math.abs(Ncurr) < 1e-9) { return; }
            var kgLoc = beamKg3D(Ncurr, el.Lsub);
            var kgGlob = matMul(matMul(el.Rt, kgLoc), el.R);
            var map = [6 * el.a, 6 * el.a + 1, 6 * el.a + 2, 6 * el.a + 3, 6 * el.a + 4, 6 * el.a + 5,
                       6 * el.b, 6 * el.b + 1, 6 * el.b + 2, 6 * el.b + 3, 6 * el.b + 4, 6 * el.b + 5];
            Ktot3.addBlock(map, kgGlob);
          });
          var uNext3 = factorizeSparseSym(Ktot3, free, 6, ndof).solve(F);
          if (!uNext3.every(isFinite)) { break; }
          var diff3 = 0, norm3 = 1e-12;
          for (var dd3 = 0; dd3 < ndof; dd3++) { diff3 = Math.max(diff3, Math.abs(uNext3[dd3] - u[dd3])); norm3 = Math.max(norm3, Math.abs(uNext3[dd3])); }
          u = uNext3; iters3 = it3 + 1;
          if (diff3 / norm3 < 1e-4) { break; }
        }
        var maxU13 = 0;
        for (var ii13 = 0; ii13 < all.length; ii13++) { maxU13 = Math.max(maxU13, Math.hypot(u[6 * ii13], u[6 * ii13 + 1], u[6 * ii13 + 2])); }
        pDeltaInfo3 = { enabled: true, iterations: iters3, ampRatio: maxU03 > 1e-12 ? (maxU13 / maxU03) : 1.0 };
      }

      var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
      caseElems.forEach(function (el) {
        var ue = [u[6 * el.a], u[6 * el.a + 1], u[6 * el.a + 2], u[6 * el.a + 3], u[6 * el.a + 4], u[6 * el.a + 5],
                  u[6 * el.b], u[6 * el.b + 1], u[6 * el.b + 2], u[6 * el.b + 3], u[6 * el.b + 4], u[6 * el.b + 5]];
        var ul = matVec(el.R, ue);
        var fl = matVec(el.kl, ul);
        for (var i = 0; i < 12; i++) { fl[i] -= el.pLocal[i]; }
        var N1 = -fl[0], Vy1 = fl[1], Vz1 = fl[2], T1 = fl[3], My1 = fl[4], Mz1 = fl[5];
        el.axial = N1; el.torsion = T1;
        maxN = Math.max(maxN, Math.abs(N1)); maxT = Math.max(maxT, Math.abs(T1));
        var N = 12, pts = [];
        for (var k = 0; k <= N; k++) {
          var t = el.Lsub * k / N;
          var R2 = loadRes(el.member, el.xa, el.xa + t, mLoads);
          var J = (el.xa + t) * R2.A - R2.Bb;
          var Vy = Vy1 + R2.A;
          var Mz = -(Mz1 - Vy1 * t - J);
          var Vz = Vz1;
          var My = -(My1 + Vz1 * t);
          pts.push({ t: t, S: Vy, M: Mz, Vy: Vy, Vz: Vz, My: My, Mz: Mz, T: T1, V2: Vy, V3: Vz, M2: My, M3: Mz });
          maxM = Math.max(maxM, Math.abs(Mz), Math.abs(My)); maxV = Math.max(maxV, Math.abs(Vy), Math.abs(Vz));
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
        extFx: extFx3, extFy: extFy3, extFz: extFz3,
        rx: rxSum3, ry: rySum3, rz: rzSum3, rmx: rmxSum3, rmy: rmySum3, rmz: rmzSum3,
        errFx: extFx3 + rxSum3, errFy: extFy3 + rySum3, errFz: extFz3 + rzSum3,
        byNode: reactByNode3
      };

      return {
        nodes: nodes, all: all.map(function (p) { return [p[0], p[2]]; }), all3: all, elems: caseElems, u: u, ok: ok, idx: idx, byMember: byMember,
        areaElems: caseAreas, areaNodal: caseAreaNodal, areaGrid: areaGrid, shellCuts: shellCuts,
        cutResults: cutResults, reactions: reactions3, dof: 6, is3D: true, skippedArea3D: skippedArea3D,
        pDelta: pDeltaInfo3, soilSpringsApplied: soilSpringsApplied,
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
  function prepare(ctx) {
    var c2 = Object.assign({}, ctx || {}, { _returnPrepared: true, memLoads: {}, areaLoads: {} });
    return solve(c2);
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
        var fe = matVec(el.kl, matVec(el.T, ue));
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
        var fl = matVec(el.kl, matVec(el.R, ue3));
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

  function info() {
    return {
      name: "FrameLab built-in solver", version: VERSION,
      method: "direct stiffness, linear elastic",
      frame: "2D X-Z: Timoshenko beam-column (ux,uz,ry) + end releases/ecc; 3D(auto): Euler beam 12x12 (ux,uy,uz,rx,ry,rz) + torsion + biaxial bending + end releases/ecc + rigid diaphragms",
      plane: "Q4 (2x2 Gauss, center stress) / CST, plane stress or plane strain; stress sx,sz,txz",
      shell: "3D 6DOF flat shell (membrane + Mindlin-Reissner SRI bending/shear + drilling) supporting arbitrary 3D orientation, plate moments mx/my/mxy & shears vx/vy",
      units: "m, kN, kN*m, kPa; roof/maxDisp in mm",
      limits: ["linear elastic", "no material nonlinearity"]
    };
  }

  var api = {
    version: VERSION, solve: solve, prepare: prepare, solvePrepared: solvePrepared,
    assemble: assemble, recover: recover, info: info,
    utils: {
      sectionProps: sectionProps, sectionProps3D: sectionProps3D, planeD: planeD,
      solveLin: solveLin, SparseSym: SparseSym, factorizeSparseSym: factorizeSparseSym
    }
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameSolver = api;
})(typeof window !== "undefined" ? window : globalThis);