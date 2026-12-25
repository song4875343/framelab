/* FrameLab 独立基础设计工具箱模块（门刚独立基础 + 理正土层沉降计算）
 * 严格依据：
 *   - GB 50007-2011《建筑地基基础设计规范》（承载力深宽修正 §5.2.4、地基变形与分层总和法 §5.3.5~5.3.8、
 *     受冲切 §8.2.8、受弯配筋 §8.2.11）
 *   - GB 50011-2010(2016)《建筑抗震设计规范》（地震承载力调整系数 ζa §4.2.3）
 *   - GB 50010-2010(2015) / GB 55002 混凝土构件构造要求
 * 参数体系：
 *   - 荷载/几何/短柱/深宽修正/零应力区/长宽比/附加荷载完全对齐 FrameLab 门刚独立基础 (pro_tools.js)
 *   - 土层输入表格（层厚/层底深度切换、地下水位、浮重度、压缩模量 Es、当量模量 Ēs、自动查表 ψs、
 *     变形计算深度 zn 迭代/简化控制、布辛奈斯克角点法平均附加应力系数 ᾱ）参考理正结构工具箱
 */
(function (global) {
  "use strict";

  var CONC = {
    C25: { fcu: 25, fc: 11.9, ft: 1.27 },
    C30: { fcu: 30, fc: 14.3, ft: 1.43 },
    C35: { fcu: 35, fc: 16.7, ft: 1.57 },
    C40: { fcu: 40, fc: 19.1, ft: 1.71 },
    C45: { fcu: 45, fc: 21.1, ft: 1.80 }
  };

  var REBAR = {
    HRB335: { fy: 300, tag: "B" },
    HRB400: { fy: 360, tag: "C" },
    HRB500: { fy: 435, tag: "E" }
  };

  var SOIL_TYPES = {
    fill:   { label: "填土",   colorDark: "#4b5563", colorLight: "#d6d3d1", gamma: 17.0, gammaSat: 19.0, Es: 3.5 },
    clay:   { label: "粘性土", colorDark: "#7c5c3e", colorLight: "#e7d3be", gamma: 18.8, gammaSat: 19.6, Es: 6.5 },
    silt:   { label: "粉土",   colorDark: "#8a7349", colorLight: "#ebe0c0", gamma: 18.5, gammaSat: 19.5, Es: 8.5 },
    sand:   { label: "砂土",   colorDark: "#9c8248", colorLight: "#f0e2b6", gamma: 19.2, gammaSat: 20.2, Es: 14.0 },
    gravel: { label: "卵砾石", colorDark: "#5b6472", colorLight: "#cfd8dc", gamma: 20.5, gammaSat: 21.5, Es: 26.0 },
    rock:   { label: "基岩",   colorDark: "#475569", colorLight: "#cbd5e1", gamma: 23.0, gammaSat: 23.5, Es: 80.0 }
  };

  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function ceilMod(v, mod) {
    var m = Math.max(0.05, mod || 0.1);
    return Number((Math.ceil(Math.max(m, v) / m - 1e-9) * m).toFixed(2));
  }

  function defaultSoilLayers() {
    return [
      { name: "① 素填土",   type: "fill",   h: 1.2, gamma: 17.2, gammaSat: 19.0, Es: 3.5,  fak: 90,  e0: 0.90 },
      { name: "② 粉质粘土", type: "clay",   h: 3.5, gamma: 19.0, gammaSat: 19.8, Es: 6.5,  fak: 160, e0: 0.78 },
      { name: "③ 粉土夹砂", type: "silt",   h: 4.5, gamma: 18.8, gammaSat: 19.8, Es: 9.5,  fak: 190, e0: 0.70 },
      { name: "④ 中砂",     type: "sand",   h: 6.0, gamma: 19.5, gammaSat: 20.5, Es: 16.0, fak: 260, e0: 0.62 },
      { name: "⑤ 强风化岩", type: "rock",   h: 8.0, gamma: 22.5, gammaSat: 23.0, Es: 65.0, fak: 500, e0: 0.45 }
    ];
  }

  function defaultFootingParams(codeConc) {
    var is2020 = (codeConc === "GB50010-2020");
    return {
      codeConc: codeConc || "GB50010-2010",
      // 荷载（对齐门刚独立基础 pro_tools.js）
      loadInputMode: "sls", // 'sls' 标准值自动放大 | 'both' 分别输入SLS与ULS
      Nk: 420, Mxk: 55, Myk: 12, Vxk: 8, Vyk: -22,
      loadFactor: is2020 ? 1.35 : 1.35,
      Nd: 570, Mxd: 74, Myd: 16, Vxd: 11, Vyd: -30,
      psiQ: 0.80,         // 准永久荷载系数（用于沉降计算 Fq = psiQ*Nk 或独立输入）
      Nq: 0,              // 若 >0 则直接使用该准永久轴力 (kN)
      isSeismic: false,
      zetaA: 1.0,
      // 附加荷载（门刚窗下坎墙、地梁、设备等）
      extraNk: 0, extraMxk: 0, extraMyk: 0, extraVxk: 0, extraVyk: 0,
      // 几何与埋深（门刚口径）
      footingType: "stepped", // 'stepped' | 'sloped'
      autoSize: true,
      B: 2.2, L: 2.6, H: 0.55, hEdge: 0.25, stepH: 0.30,
      minH: 0.40, stepSize: 0.10,
      depth: 1.5, groundElev: 0.0, pedTopElev: 0.30, cushionT: 100,
      pedB: 0.60, pedH: 0.80,
      allowZeroStress: "none", // 'none' | '25pct'
      limitAspect: true, maxAspect: 2.0,
      maxUtil: 0.95,          // 自动优选目标最大利用率（默认0.95，与独基设计一致；验算限值仍为1.0）
      // 材料与地基承载力
      conc: "C30", rebar: "HRB400", cover: 40, gammaG: 20.0,
      fak: 160,
      useBearingCorr: true,
      gammaM: 18.2, gammaW: 19.0, etaB: 0.3, etaD: 1.6,
      // 手动配筋选项
      autoBar: true, barDX: 14, barSX: 150, barDY: 14, barSY: 150,
      // 理正工具箱沉降计算与土层参数
      enableSettlement: true,
      soilInputMode: "thickness", // 'thickness' | 'bottomDepth'
      waterDepth: 2.5,            // 地下水位埋深 m（自室外地坪算起）
      psiSMode: "auto",           // 'auto' | 'manual'
      psiSManual: 1.0,
      znMode: "norm",             // 'norm' §5.3.7 0.025控制 | 'simple' §5.3.8 简化公式 | 'manual'
      znManual: 6.0,
      sAllow: 200,                // mm，GB 50007 表5.3.4 工业与民用一般排架/门刚/框架
      adjFactor: 1.0,             // 相邻荷载影响放大系数（1.0=孤立基础）
      soilLayers: defaultSoilLayers()
    };
  }

  /* ==================== 1. 基底压力无拉力接触求解（复用门刚口径） ==================== */
  function solveBasePressure(Ftot, Mxk, Myk, B, L) {
    var A = B * L;
    var Wx = B * L * L / 6;
    var Wy = L * B * B / 6;
    var absMx = Math.abs(Mxk), absMy = Math.abs(Myk);
    if (Ftot <= 1e-6) {
      return {
        method: "uplift", pk: Ftot / A, Wx: Wx, Wy: Wy, ex: 99, ey: 99,
        pmax: 0, pmin: 0, zeroStressPct: 100, lComp: 0, bComp: 0,
        fullContact: false, converged: false, plane: { p0: 0, gx: 0, gy: 0 }
      };
    }
    var pk = Ftot / A;
    var ex = absMy / Ftot;
    var ey = absMx / Ftot;
    var pmaxLin = pk + absMx / Wx + absMy / Wy;
    var pminLin = pk - absMx / Wx - absMy / Wy;
    if (pminLin >= -1e-6) {
      return {
        method: "linear", pk: pk, Wx: Wx, Wy: Wy, ex: ex, ey: ey,
        pmax: pmaxLin, pmin: Math.max(0, pminLin),
        zeroStressPct: 0, lComp: L, bComp: B,
        fullContact: true, converged: true,
        plane: { p0: pk, gx: absMy / (L * B * B * B / 12), gy: absMx / (B * L * L * L / 12) }
      };
    }
    if (ex < 1e-4 || ey < 1e-4) {
      var isAlongL = ey >= ex;
      var dimMain = isAlongL ? L : B;
      var dimPerp = isAlongL ? B : L;
      var eMain = isAlongL ? ey : ex;
      var a = dimMain * 0.5 - eMain;
      if (a <= 1e-4) {
        return {
          method: "uniaxial_uplift", pk: pk, Wx: Wx, Wy: Wy, ex: ex, ey: ey,
          pmax: 99999, pmin: 0, zeroStressPct: 100, lComp: 0, bComp: 0,
          fullContact: false, converged: false, axis: isAlongL ? "L" : "B",
          plane: { p0: 0, gx: 0, gy: 0 }
        };
      }
      var lComp = Math.min(dimMain, 3 * a);
      var z0Pct = Math.max(0, (dimMain - 3 * a) / dimMain * 100);
      var pmaxTri = (2 * Ftot) / (3 * dimPerp * a);
      var gSlope = pmaxTri / lComp;
      var p0Tri = pmaxTri - gSlope * (dimMain * 0.5);
      return {
        method: "uniaxial_uplift", pk: pk, Wx: Wx, Wy: Wy, ex: ex, ey: ey,
        pmax: pmaxTri, pmin: 0, zeroStressPct: z0Pct,
        lComp: isAlongL ? lComp : L, bComp: isAlongL ? B : lComp,
        fullContact: false, converged: true, axis: isAlongL ? "L" : "B",
        plane: { p0: p0Tri, gx: isAlongL ? 0 : gSlope, gy: isAlongL ? gSlope : 0 }
      };
    }
    // 双向偏心无拉力接触平面求解
    var NX = 24, NY = 24, dx = B / NX, dy = L / NY, dA = dx * dy;
    var p0 = pk, gx = absMy / (L * B * B * B / 12), gy = absMx / (B * L * L * L / 12);
    var converged = false, pMaxOut = pmaxLin, zPct = 0;
    function solve3x3(J, rhs) {
      var M = [
        [J[0][0], J[0][1], J[0][2], rhs[0]],
        [J[1][0], J[1][1], J[1][2], rhs[1]],
        [J[2][0], J[2][1], J[2][2], rhs[2]]
      ];
      for (var k = 0; k < 3; k++) {
        var piv = k;
        for (var r = k + 1; r < 3; r++) { if (Math.abs(M[r][k]) > Math.abs(M[piv][k])) { piv = r; } }
        if (Math.abs(M[piv][k]) < 1e-12) { return null; }
        var tmp = M[k]; M[k] = M[piv]; M[piv] = tmp;
        for (var r2 = k + 1; r2 < 3; r2++) {
          var f = M[r2][k] / M[k][k];
          for (var c2 = k; c2 < 4; c2++) { M[r2][c2] -= f * M[k][c2]; }
        }
      }
      var sol = [0, 0, 0];
      for (var i = 2; i >= 0; i--) {
        var s = M[i][3];
        for (var j = i + 1; j < 3; j++) { s -= M[i][j] * sol[j]; }
        sol[i] = s / M[i][i];
      }
      return sol;
    }
    for (var it = 0; it < 40; it++) {
      var sF = 0, sMx = 0, sMy = 0, zeroCnt = 0, pm = 0;
      var j00 = 0, j01 = 0, j02 = 0, j11 = 0, j12 = 0, j22 = 0;
      for (var ix = 0; ix < NX; ix++) {
        var x = -B * 0.5 + (ix + 0.5) * dx;
        for (var iy = 0; iy < NY; iy++) {
          var y = -L * 0.5 + (iy + 0.5) * dy;
          var p = p0 + gx * x + gy * y;
          if (p > 0) {
            if (p > pm) { pm = p; }
            sF += p * dA; sMx += p * x * dA; sMy += p * y * dA;
            j00 += dA; j01 += x * dA; j02 += y * dA;
            j11 += x * x * dA; j12 += x * y * dA; j22 += y * y * dA;
          } else { zeroCnt++; }
        }
      }
      pMaxOut = pm;
      zPct = zeroCnt / (NX * NY) * 100;
      var r0 = Ftot - sF, r1 = absMy - sMx, r2 = absMx - sMy;
      var relErr = Math.max(Math.abs(r0) / Math.max(Ftot, 1), Math.abs(r1) / Math.max(absMy, Ftot * 0.05), Math.abs(r2) / Math.max(absMx, Ftot * 0.05));
      if (relErr < 0.005) { converged = true; break; }
      var sol = solve3x3([[j00, j01, j02], [j01, j11, j12], [j02, j12, j22]], [r0, r1, r2]);
      if (!sol) { break; }
      p0 += 0.85 * sol[0]; gx += 0.85 * sol[1]; gy += 0.85 * sol[2];
    }
    return {
      method: "biaxial_uplift", pk: pk, Wx: Wx, Wy: Wy, ex: ex, ey: ey,
      pmax: pMaxOut, pmin: 0, zeroStressPct: zPct, lComp: null, bComp: null,
      fullContact: false, converged: converged, plane: { p0: p0, gx: gx, gy: gy }
    };
  }

  function integrateFootingEffects(press, B, L, effColB, effColH, h0, offsetStress) {
    var pl = (press && press.plane) ? press.plane : { p0: 0, gx: 0, gy: 0 };
    var off = offsetStress > 0 ? offsetStress : 0;
    function pAt(x, y) { var v = pl.p0 + pl.gx * x + pl.gy * y; if (v <= 0) { return 0; } return Math.max(0, v - off); }
    var N = 16;
    var xStart = effColB * 0.5 + h0, FlX = 0, AlX = 0;
    var atX = Math.min(L, effColH + 2 * h0), abX = effColH, amX = 0.5 * (atX + abX);
    if (xStart < B * 0.5 - 1e-6) {
      var dxP = (B * 0.5 - xStart) / N;
      for (var i = 0; i < N; i++) {
        var xi = xStart + (i + 0.5) * dxP;
        var halfW = Math.min(L * 0.5, effColH * 0.5 + (xi - effColB * 0.5));
        var dyP = (2 * halfW) / N;
        for (var j = 0; j < N; j++) { FlX += pAt(xi, -halfW + (j + 0.5) * dyP) * dxP * dyP; AlX += dxP * dyP; }
      }
    }
    var yStart = effColH * 0.5 + h0, FlY = 0, AlY = 0;
    var atY = Math.min(B, effColB + 2 * h0), abY = effColB, amY = 0.5 * (atY + abY);
    if (yStart < L * 0.5 - 1e-6) {
      var dyQ = (L * 0.5 - yStart) / N;
      for (var j2 = 0; j2 < N; j2++) {
        var yj2 = yStart + (j2 + 0.5) * dyQ;
        var halfWX = Math.min(B * 0.5, effColB * 0.5 + (yj2 - effColH * 0.5));
        var dxQ = (2 * halfWX) / N;
        for (var i2 = 0; i2 < N; i2++) { FlY += pAt(-halfWX + (i2 + 0.5) * dxQ, yj2) * dxQ * dyQ; AlY += dxQ * dyQ; }
      }
    }
    var cantX = Math.max(0.05, (L - effColH) * 0.5);
    var cantY = Math.max(0.05, (B - effColB) * 0.5);
    var Mx1Sum = 0, My1Sum = 0;
    if (L > effColH + 1e-6) {
      var dyM = cantX / N, dxM = B / N;
      for (var jm = 0; jm < N; jm++) {
        var ym = effColH * 0.5 + (jm + 0.5) * dyM, armY = ym - effColH * 0.5;
        for (var im = 0; im < N; im++) { Mx1Sum += pAt(-B * 0.5 + (im + 0.5) * dxM, ym) * armY * dxM * dyM; }
      }
    }
    if (B > effColB + 1e-6) {
      var dxN = cantY / N, dyN = L / N;
      for (var in2 = 0; in2 < N; in2++) {
        var xn = effColB * 0.5 + (in2 + 0.5) * dxN, armX = xn - effColB * 0.5;
        for (var jn = 0; jn < N; jn++) { My1Sum += pAt(xn, -L * 0.5 + (jn + 0.5) * dyN) * armX * dxN * dyN; }
      }
    }
    return {
      FlX: FlX, AlX: AlX, amX: amX, atX: atX, abX: abX, pnAvgX: AlX > 1e-6 ? FlX / AlX : 0,
      FlY: FlY, AlY: AlY, amY: amY, atY: atY, abY: abY, pnAvgY: AlY > 1e-6 ? FlY / AlY : 0,
      cantX: cantX, cantY: cantY,
      Mx1: B > 1e-6 ? Mx1Sum / B : 0,
      My1: L > 1e-6 ? My1Sum / L : 0
    };
  }

  function pickFootingBar(asNeed, manualD, manualS, auto) {
    var dias = [10, 12, 14, 16, 18, 20, 22, 25];
    var gaps = [200, 180, 150, 140, 120, 100];
    if (!auto && manualD > 0 && manualS > 0) {
      var a = (Math.PI * manualD * manualD / 4) * (1000 / manualS);
      return { d: manualD, s: manualS, area: a, text: "Φ" + manualD + "@" + manualS };
    }
    var need = Math.max(asNeed || 0, 300);
    for (var i = 1; i < dias.length; i++) {
      for (var j = 0; j < gaps.length; j++) {
        var area = (Math.PI * dias[i] * dias[i] / 4) * (1000 / gaps[j]);
        if (area >= need) { return { d: dias[i], s: gaps[j], area: area, text: "Φ" + dias[i] + "@" + gaps[j] }; }
      }
    }
    return { d: 25, s: 100, area: (Math.PI * 625 / 4) * 10, text: "Φ25@100" };
  }

  /* ==================== 2. 理正口径：GB 50007 附录K 附加应力系数与分层总和法沉降 ==================== */

  // 矩形面积角点下竖向附加应力系数 α(l, b, z)（布辛奈斯克解，GB 50007 附录 K）
  function boussinesqCornerAlpha(l, b, z) {
    if (z <= 1e-6) { return 0.25; }
    var a = Math.max(1e-6, l), w = Math.max(1e-6, b);
    var m = a / w, n = z / w;
    var r = Math.sqrt(m * m + n * n + 1);
    var term1 = Math.atan(m / (n * r));
    var term2 = (m * n / r) * (m * m + 2 * n * n + 1) / ((m * m + n * n) * (n * n + 1));
    return (term1 + term2) / (2 * Math.PI);
  }

  // 8 点 Gauss-Legendre 数值积分计算 z * ᾱ(z) = ∫_0^z α(ζ) dζ（角点值，中心点乘 4）
  var GL_X = [-0.96028986, -0.79666648, -0.52553241, -0.18343464, 0.18343464, 0.52553241, 0.79666648, 0.96028986];
  var GL_W = [0.10122854, 0.22238103, 0.31370665, 0.36268378, 0.36268378, 0.31370665, 0.22238103, 0.10122854];

  function integrateCornerAlpha(l, b, z) {
    if (z <= 1e-9) { return 0; }
    // 分段 Gauss-Legendre（尤其在 z 较小处精度高，确保 ᾱ 与 GB 50007 附录 K 表 K.0.1-2 误差 < 1e-6）
    var nSeg = z > b ? 4 : 2;
    var sum = 0, dz = z / nSeg;
    for (var s = 0; s < nSeg; s++) {
      var lo = s * dz, hi = lo + dz;
      var mid = 0.5 * (lo + hi), half = 0.5 * (hi - lo);
      var seg = 0;
      for (var i = 0; i < GL_X.length; i++) {
        seg += GL_W[i] * boussinesqCornerAlpha(l, b, mid + half * GL_X[i]);
      }
      sum += half * seg;
    }
    return sum;
  }

  // GB 50007-2011 中心点平均附加应力系数 ᾱ_c = 4 * ᾱ(L/2, B/2, z)
  function avgAlphaCenter(B, L, z) {
    if (z <= 1e-6) { return 1.0; }
    var l = Math.max(B, L) * 0.5, b = Math.min(B, L) * 0.5;
    return clamp(4 * integrateCornerAlpha(l, b, z) / z, 0, 1.0);
  }

  // GB 50007-2011 表 5.3.5 沉降计算经验系数 ψs 双线性插值
  function lookupPsiS(EsEq, p0, fak) {
    var xs = [2.5, 4.0, 7.0, 15.0, 20.0];
    var rowHi = [1.4, 1.3, 1.0, 0.4, 0.2]; // p0 >= fak
    var rowLo = [1.1, 1.0, 0.7, 0.4, 0.2]; // p0 <= 0.75 * fak
    function interp(row, x) {
      if (x <= xs[0]) { return row[0]; }
      if (x >= xs[xs.length - 1]) { return row[row.length - 1]; }
      for (var i = 0; i < xs.length - 1; i++) {
        if (x >= xs[i] && x <= xs[i + 1]) {
          var t = (x - xs[i]) / (xs[i + 1] - xs[i]);
          return row[i] + t * (row[i + 1] - row[i]);
        }
      }
      return row[row.length - 1];
    }
    var hi = interp(rowHi, EsEq);
    var lo = interp(rowLo, EsEq);
    var ratio = fak > 1e-6 ? (p0 / fak) : 1.0;
    if (ratio >= 1.0) { return hi; }
    if (ratio <= 0.75) { return lo; }
    return lo + (ratio - 0.75) / 0.25 * (hi - lo);
  }

  // GB 50007-2011 表 5.3.7 变形计算深度步长 Δz
  function deltaZForWidth(b) {
    if (b <= 2) { return 0.4; }
    if (b <= 4) { return 0.6; }
    if (b <= 8) { return 0.8; }
    if (b <= 15) { return 1.0; }
    if (b <= 30) { return 1.5; }
    return 2.0;
  }

  // 标准化土层列表（支持层厚 / 层底深度两种输入方式，对齐理正工具箱）
  function normalizeSoilLayers(rawLayers, mode) {
    var list = (Array.isArray(rawLayers) && rawLayers.length) ? rawLayers : defaultSoilLayers();
    var out = [];
    var curTop = 0;
    for (var i = 0; i < list.length; i++) {
      var L = list[i] || {};
      var st = SOIL_TYPES[L.type] || SOIL_TYPES.clay;
      var h, bot;
      if (mode === "bottomDepth") {
        bot = Math.max(curTop + 0.05, num(L.bot != null ? L.bot : (curTop + num(L.h, 2.0)), curTop + 2.0));
        h = bot - curTop;
      } else {
        h = Math.max(0.05, num(L.h, 2.0));
        bot = curTop + h;
      }
      var gamma = clamp(num(L.gamma, st.gamma), 10, 30);
      var gammaSat = clamp(num(L.gammaSat, Math.max(gamma + 0.5, st.gammaSat)), gamma, 32);
      var Es = Math.max(0.5, num(L.Es, st.Es));
      out.push({
        idx: i + 1,
        name: String(L.name || ((i + 1) + "层 " + st.label)),
        type: SOIL_TYPES[L.type] ? L.type : "clay",
        typeLabel: st.label,
        top: curTop,
        bot: bot,
        h: h,
        gamma: gamma,
        gammaSat: gammaSat,
        Es: Es,
        fak: Math.max(20, num(L.fak, 150)),
        e0: clamp(num(L.e0, 0.75), 0.1, 3.0)
      });
      curTop = bot;
    }
    return out;
  }

  // 计算地表以下深度 d 处土的竖向自重应力 σc（考虑地下水位浮重度 γ' = γsat - 10）
  function calcOverburdenStress(layers, targetDepth, waterDepth) {
    var sig = 0;
    for (var i = 0; i < layers.length; i++) {
      var lay = layers[i];
      var z0 = lay.top, z1 = Math.min(lay.bot, targetDepth);
      if (z1 <= z0 + 1e-9) { continue; }
      if (waterDepth >= z1) {
        sig += (z1 - z0) * lay.gamma;
      } else if (waterDepth <= z0) {
        sig += (z1 - z0) * Math.max(1, lay.gammaSat - 10);
      } else {
        sig += (waterDepth - z0) * lay.gamma + (z1 - waterDepth) * Math.max(1, lay.gammaSat - 10);
      }
    }
    return sig;
  }

  function calcSoilLayerAtDepth(layers, d) {
    for (var i = 0; i < layers.length; i++) {
      if (d <= layers[i].bot + 1e-9) { return layers[i]; }
    }
    return layers[layers.length - 1];
  }

  function calcSettlement(p, B, L, depth, p0, fakRef) {
    var layers = normalizeSoilLayers(p.soilLayers, p.soilInputMode);
    var waterDepth = Math.max(0, num(p.waterDepth, 2.5));
    var adjFac = clamp(num(p.adjFactor, 1.0), 0.5, 3.0);
    var p0Eff = Math.max(0, p0) * adjFac;
    var sigmaC0 = calcOverburdenStress(layers, depth, waterDepth);
    var bShort = Math.min(B, L);
    var lLong = Math.max(B, L);
    var totalAvailDepth = Math.max(0.5, layers[layers.length - 1].bot - depth);
    var znSimple = bShort * (2.5 - 0.4 * Math.log(clamp(bShort, 1.0, 30.0)));
    var dZStep = deltaZForWidth(bShort);

    // 若遇到基岩/极硬层 (Es >= 50 MPa) 且位于基底以下，截断深度取至其顶面
    var rockDepthRel = totalAvailDepth;
    var hitRock = false;
    for (var ri = 0; ri < layers.length; ri++) {
      if (layers[ri].bot <= depth + 1e-6) { continue; }
      if (layers[ri].type === "rock" || layers[ri].Es >= 50) {
        if (layers[ri].top > depth + 0.05) {
          rockDepthRel = layers[ri].top - depth;
          hitRock = true;
        } else {
          rockDepthRel = 0.05;
          hitRock = true;
        }
        break;
      }
    }

    // 确定压缩层计算深度 zn
    var znCap = Math.min(totalAvailDepth, hitRock ? rockDepthRel : totalAvailDepth);
    var zn = znCap;
    var znMethodNote = "";
    if (p.znMode === "manual") {
      zn = clamp(num(p.znManual, 6.0), 0.2, totalAvailDepth);
      znMethodNote = "手动指定 zn = " + fx(zn, 2) + " m";
    } else if (p.znMode === "simple") {
      zn = Math.min(znSimple, znCap);
      znMethodNote = "GB 50007 §5.3.8 简化式 zn = b(2.5-0.4ln b) = " + fx(znSimple, 2) + " m" + (hitRock && rockDepthRel < znSimple ? "（遇硬层截断）" : "");
    } else {
      // GB 50007 §5.3.7 规范迭代：Δs'_n ≤ 0.025 ΣΔs'_i
      var cumS = 0;
      var zTest = 0;
      var maxSearch = Math.min(znCap, Math.max(znSimple * 1.8, 12));
      var found = false;
      while (zTest + dZStep <= maxSearch + 1e-6) {
        var zNext = Math.min(zTest + dZStep, znCap);
        var zMid = 0.5 * (zTest + zNext);
        var layM = calcSoilLayerAtDepth(layers, depth + zMid);
        var iA1 = 4 * integrateCornerAlpha(lLong * 0.5, bShort * 0.5, zNext);
        var iA0 = 4 * integrateCornerAlpha(lLong * 0.5, bShort * 0.5, zTest);
        var dA = Math.max(0, iA1 - iA0);
        var dS = p0Eff * dA / layM.Es; // mm（kPa * m / MPa = mm）
        cumS += dS;
        zTest = zNext;
        if (cumS > 1e-6 && dS <= 0.025 * cumS && zTest >= Math.max(1.0, bShort * 0.8)) {
          zn = zTest;
          found = true;
          break;
        }
      }
      if (!found) { zn = Math.min(maxSearch, znCap); }
      znMethodNote = "GB 50007 §5.3.7 控制 Δs'n ≤ 0.025ΣΔs'i（Δz=" + fx(dZStep, 1) + "m）" + (hitRock && zn >= rockDepthRel - 0.02 ? " · 至硬层顶" : "");
    }

    // 按土层分界 + 深度切分进行分层总和计算（每个计算分层单层均质，表格清晰可手算复核）
    var subRows = [];
    var zCur = 0;
    var sumSPrime = 0; // mm（未乘经验系数 ψs）
    var sumAi = 0;     // Σ A_i = Σ(zi*ᾱi - z(i-1)*ᾱ(i-1))
    var sumAiOverEs = 0;

    // 收集断点：土层界线（相对基底）+ 每 <=1.5m 细分便于曲线绘制
    var breaks = [0];
    for (var li = 0; li < layers.length; li++) {
      var relBot = layers[li].bot - depth;
      if (relBot > 1e-4 && relBot < zn - 1e-4) { breaks.push(relBot); }
    }
    breaks.push(zn);
    breaks.sort(function (a, b) { return a - b; });
    var uniq = [breaks[0]];
    for (var bi = 1; bi < breaks.length; bi++) {
      if (breaks[bi] - uniq[uniq.length - 1] > 1e-3) { uniq.push(breaks[bi]); }
    }

    var finalBreaks = [0];
    for (var ui = 0; ui < uniq.length - 1; ui++) {
      var a0 = uniq[ui], a1 = uniq[ui + 1];
      var span = a1 - a0;
      var nSub = Math.max(1, Math.ceil(span / 1.5));
      for (var k = 1; k <= nSub; k++) {
        finalBreaks.push(a0 + span * k / nSub);
      }
    }

    for (var si = 0; si < finalBreaks.length - 1; si++) {
      var z0 = finalBreaks[si];
      var z1 = finalBreaks[si + 1];
      var hi = z1 - z0;
      var zMid2 = 0.5 * (z0 + z1);
      var lay = calcSoilLayerAtDepth(layers, depth + zMid2);
      var aBar0 = avgAlphaCenter(B, L, z0);
      var aBar1 = avgAlphaCenter(B, L, z1);
      var zA0 = z0 * aBar0;
      var zA1 = z1 * aBar1;
      var areaI = Math.max(0, zA1 - zA0);
      var dSi = p0Eff * areaI / lay.Es; // mm（kPa·m / MPa = mm）
      var sigZ = p0Eff * 4 * boussinesqCornerAlpha(lLong * 0.5, bShort * 0.5, z1);
      var sigC = calcOverburdenStress(layers, depth + z1, waterDepth);
      sumSPrime += dSi;
      sumAi += areaI;
      sumAiOverEs += areaI / lay.Es;
      subRows.push({
        no: si + 1,
        layerName: lay.name,
        layerType: lay.type,
        z0: z0, z1: z1, hi: hi,
        Es: lay.Es,
        aBar0: aBar0, aBar1: aBar1,
        zA0: zA0, zA1: zA1,
        areaI: areaI,
        dSi: dSi,
        sigZ: sigZ,
        sigC: sigC,
        ratioZC: sigC > 1e-3 ? sigZ / sigC : 99
      });
    }

    // 压缩模量当量值 Ēs = ΣA_i / Σ(A_i / E_si)（GB 50007 §5.3.5-2）
    var EsEq = sumAiOverEs > 1e-9 ? (sumAi / sumAiOverEs) : (layers[0] ? layers[0].Es : 6.5);
    var psiSAuto = lookupPsiS(EsEq, p0Eff, fakRef);
    var psiS = p.psiSMode === "manual" ? clamp(num(p.psiSManual, 1.0), 0.1, 3.0) : psiSAuto;
    var sFinal = psiS * sumSPrime; // mm
    var sAllow = Math.max(10, num(p.sAllow, 200));

    // 生成连续深度应力分布曲线点（供左侧 SVG 绘图）
    var curve = [];
    var nC = 20;
    for (var ci = 0; ci <= nC; ci++) {
      var zc = zn * ci / nC;
      curve.push({
        z: zc,
        sigZ: p0Eff * 4 * boussinesqCornerAlpha(lLong * 0.5, bShort * 0.5, zc),
        sigC: calcOverburdenStress(layers, depth + zc, waterDepth)
      });
    }

    return {
      enabled: p.enableSettlement !== false,
      layers: layers,
      waterDepth: waterDepth,
      adjFac: adjFac,
      p0: p0,
      p0Eff: p0Eff,
      sigmaC0: sigmaC0,
      zn: zn,
      znSimple: znSimple,
      znMethodNote: znMethodNote,
      hitRock: hitRock,
      rows: subRows,
      sumAi: sumAi,
      sumSPrime: sumSPrime,
      EsEq: EsEq,
      psiSAuto: psiSAuto,
      psiS: psiS,
      sFinal: sFinal,
      sAllow: sAllow,
      ok: (p.enableSettlement === false) || (sFinal <= sAllow + 1e-6),
      curve: curve
    };
  }

  /* ==================== 3. 独立基础完整设计主函数 ==================== */
  function calcFooting(raw) {
    var p = Object.assign(defaultFootingParams(raw && raw.codeConc), raw || {});
    p.soilLayers = Array.isArray(p.soilLayers) && p.soilLayers.length ? p.soilLayers : defaultSoilLayers();

    var cc = CONC[p.conc] || CONC.C30;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var depth = Math.max(0.4, num(p.depth, 1.5));
    var groundElev = num(p.groundElev, 0.0);
    var baseElev = groundElev - depth;
    var pedTopElev = num(p.pedTopElev, 0.30);
    var hArm = Math.max(0, pedTopElev - baseElev);
    var gammaG = Math.max(15, num(p.gammaG, 20.0));
    var cover = Math.max(35, num(p.cover, 40));
    var cushionT = Math.max(0, num(p.cushionT, 100));
    var pedB = Math.max(0.25, num(p.pedB, 0.60));
    var pedH = Math.max(0.25, num(p.pedH, 0.80));
    var fak = Math.max(40, num(p.fak, 160));
    var zetaA = Math.max(1.0, num(p.zetaA, 1.0));
    var mod = Math.max(0.05, num(p.stepSize, 0.10));
    var maxAspect = clamp(num(p.maxAspect, 2.0), 1.0, 5.0);
    var maxUtil = clamp(num(p.maxUtil, 0.95), 0.5, 1.0);
    var loadFactor = Math.max(1.0, num(p.loadFactor, 1.35));

    // 荷载换算到基底（包含门刚附加荷载 + 剪力力臂弯矩 r × F）
    var exN = num(p.extraNk, 0), exMx = num(p.extraMxk, 0), exMy = num(p.extraMyk, 0);
    var exVx = num(p.extraVxk, 0), exVy = num(p.extraVyk, 0);

    var NkCol = num(p.Nk, 420), MxkCol = num(p.Mxk, 65), MykCol = num(p.Myk, 18);
    var VxkCol = num(p.Vxk, 12), VykCol = num(p.Vyk, 36);
    var Nk = NkCol + exN;
    var VxK = VxkCol + exVx, VyK = VykCol + exVy;
    var MxBaseK = MxkCol + exMx - VyK * hArm;
    var MyBaseK = MykCol + exMy + VxK * hArm;

    var useBoth = p.loadInputMode === "both";
    var Nd = useBoth ? (num(p.Nd, NkCol * loadFactor) + exN * loadFactor) : (Nk * loadFactor);
    var VxD = useBoth ? (num(p.Vxd, VxkCol * loadFactor) + exVx * loadFactor) : (VxK * loadFactor);
    var VyD = useBoth ? (num(p.Vyd, VykCol * loadFactor) + exVy * loadFactor) : (VyK * loadFactor);
    var MxBaseD = useBoth ? (num(p.Mxd, MxkCol * loadFactor) + exMx * loadFactor - VyD * hArm) : (MxBaseK * loadFactor);
    var MyBaseD = useBoth ? (num(p.Myd, MykCol * loadFactor) + exMy * loadFactor + VxD * hArm) : (MyBaseK * loadFactor);

    function effFaFor(curB, curL) {
      var fUse = fak;
      if (p.useBearingCorr) {
        var bCorr = clamp(Math.min(curB, curL), 3.0, 6.0);
        var dCorr = Math.max(0.0, depth - 0.5);
        fUse = fak + num(p.etaB, 0.3) * num(p.gammaW, 19.0) * (bCorr - 3.0)
                   + num(p.etaD, 1.6) * num(p.gammaM, 18.2) * dCorr;
      }
      return p.isSeismic ? fUse * zetaA : fUse;
    }

    var allowZero = p.allowZeroStress === "25pct" ? 25.0 : 0.0;
    function checkBL(curB, curL) {
      var Gk = gammaG * depth * curB * curL;
      var fa = effFaFor(curB, curL);
      var Ftot = Nk + Gk;
      var pr = solveBasePressure(Ftot, MxBaseK, MyBaseK, curB, curL);
      var okAvg = Ftot > 0 && pr.pk <= fa + 1e-6;
      var okMax = Ftot > 0 && pr.converged && pr.pmax <= 1.2 * fa + 1e-6;
      var okZero = Ftot > 0 && (allowZero > 0 ? pr.zeroStressPct <= allowZero + 1e-6 : (pr.fullContact || pr.zeroStressPct <= 1e-6));
      var okAspect = !p.limitAspect || (Math.max(curB / curL, curL / curB) <= maxAspect + 1e-6);
      return { Gk: Gk, fa: fa, Ftot: Ftot, pr: pr, okAvg: okAvg, okMax: okMax, okZero: okZero, okAspect: okAspect, ok: okAvg && okMax && okZero && okAspect };
    }

    // 基础底面 B × L 自动优选或手动取值
    var B = Math.max(0.6, num(p.B, 2.2));
    var L = Math.max(0.6, num(p.L, 2.6));
    if (p.autoSize) {
      // 与 pro_tools.js 独基设计完全一致：按 sqrt(Mx/My) 分配初始长宽比 + 单边 +mod 步进 + 按 maxUtil 控制目标余量
      var fa0 = effFaFor(2.0, 2.0);
      var Aneed = Math.max(0.64, Nk / Math.max(fa0 * maxUtil - gammaG * depth, 20));
      var arLim = p.limitAspect ? maxAspect : 5.0;
      var aspectInit = clamp(Math.sqrt(Math.max(Math.abs(MxBaseK), 5) / Math.max(Math.abs(MyBaseK), 5)), 1 / arLim, arLim);
      B = ceilMod(Math.max(pedB + 0.4, Math.sqrt(Aneed / aspectInit)), mod);
      L = ceilMod(Math.max(pedH + 0.4, B * aspectInit), mod);
      for (var iter = 0; iter < 120; iter++) {
        var st = checkBL(B, L);
        var okAvgT = st.Ftot > 0 && st.pr.pk <= st.fa * maxUtil + 1e-6;
        var okMaxT = st.Ftot > 0 && st.pr.converged && st.pr.pmax <= 1.2 * st.fa * maxUtil + 1e-6;
        if (okAvgT && okMaxT && st.okZero) {
          if (p.limitAspect && Math.max(B / L, L / B) > maxAspect + 1e-6) {
            if (B < L) { B = ceilMod(B + mod, mod); } else { L = ceilMod(L + mod, mod); }
            continue;
          }
          break;
        }
        var ratioL = Math.abs(MxBaseK) / Math.max(L, 0.2);
        var ratioB = Math.abs(MyBaseK) / Math.max(B, 0.2);
        var growL = Math.abs(ratioL - ratioB) <= 1e-4 ? (L < B) : (ratioL > ratioB);
        if (p.limitAspect) {
          if (growL && L / B >= maxAspect - 1e-4) { growL = false; }
          else if (!growL && B / L >= maxAspect - 1e-4) { growL = true; }
        }
        if (growL) { L = ceilMod(L + mod, mod); } else { B = ceilMod(B + mod, mod); }
      }
    }

    var sls = checkBL(B, L);
    var fa = sls.fa;
    var Gk = sls.Gk;
    var soilP = gammaG * depth;

    // ULS 冲切与受弯高度优选 / 验算（GB 50007 §8.2.8 & §8.2.11）
    var ft = cc.ft, fy = rb.fy;
    var minH = Math.max(0.30, num(p.minH, 0.40));
    var footingType = p.footingType === "sloped" ? "sloped" : "stepped";
    var hEdge = clamp(num(p.hEdge, 0.25), 0.20, 1.5);
    var FtotU = Nd + 1.0 * Gk; // 基础及回填土自重取 1.0（不利验算偏心/抗倾覆）
    var prU = solveBasePressure(FtotU, MxBaseD, MyBaseD, B, L);

    function evalPunchAt(curH) {
      var h0 = Math.max(0.20, curH - (cover + 10) / 1000);
      var betaHp = clamp(0.9 + (h0 - 0.8) / 1.2 * (-0.1), 0.9, 1.0); // ≤0.8取1.0，≥2.0取0.9
      if (h0 <= 0.8) { betaHp = 1.0; } else if (h0 >= 2.0) { betaHp = 0.9; }
      else { betaHp = 1.0 - 0.1 * (h0 - 0.8) / 1.2; }
      var eff = integrateFootingEffects(prU, B, L, pedB, pedH, h0, soilP);
      var capX = 0.7 * betaHp * ft * 1000 * eff.amX * h0; // kN
      var capY = 0.7 * betaHp * ft * 1000 * eff.amY * h0; // kN
      var rX = eff.FlX > 1e-6 ? eff.FlX / Math.max(capX, 1) : 0;
      var rY = eff.FlY > 1e-6 ? eff.FlY / Math.max(capY, 1) : 0;
      var rMax = Math.max(rX, rY);
      return { H: curH, h0: h0, betaHp: betaHp, eff: eff, capX: capX, capY: capY, rX: rX, rY: rY, rMax: rMax, ok: rMax <= 1.0 + 1e-6 };
    }

    var H = Math.max(minH, num(p.H, 0.55));
    var punch = evalPunchAt(H);
    if (p.autoSize) {
      H = minH;
      for (var hi = 0; hi < 50; hi++) {
        punch = evalPunchAt(H);
        if (punch.rMax <= maxUtil + 1e-6) { break; }
        H = Number((H + 0.05).toFixed(2));
      }
    }
    var h0 = punch.h0;
    var stepH = clamp(num(p.stepH, Math.min(0.30, H * 0.55)), 0.20, Math.max(0.20, H - 0.15));
    if (footingType === "sloped") { hEdge = clamp(hEdge, 0.20, H); }

    // 抗倾覆检查（偏心距 e ≤ B/2 或 L/2，满足零应力区限值）
    var okZeroU = FtotU > 0 && prU.converged && (allowZero > 0 ? prU.zeroStressPct <= allowZero + 1e-6 : prU.zeroStressPct <= 1e-6);

    // 底板受弯配筋（GB 50007 §8.2.11：沿 L 向受弯 Mx1 → 配沿 L 筋；沿 B 向受弯 My1 → 配沿 B 筋）
    var Mx1 = punch.eff.Mx1; // kN·m/m（沿 L 方向）
    var My1 = punch.eff.My1; // kN·m/m（沿 B 方向）
    var asNeedL = Mx1 * 1e6 / (0.9 * fy * h0 * 1000); // mm²/m
    var asNeedB = My1 * 1e6 / (0.9 * fy * h0 * 1000); // mm²/m
    var asMin = Math.max(0.0015 * 1000 * H * 1000, 300); // 基础底板构造最小配筋率 ≥0.15% 或 300 mm²/m
    var barL = pickFootingBar(Math.max(asNeedL, asMin), num(p.barDY, 14), num(p.barSY, 150), p.autoBar);
    var barB = pickFootingBar(Math.max(asNeedB, asMin), num(p.barDX, 14), num(p.barSX, 150), p.autoBar);
    var barOk = barL.area >= Math.max(asNeedL, asMin) - 1e-3 && barB.area >= Math.max(asNeedB, asMin) - 1e-3;

    // 混凝土工程量与钢筋用量估算
    var volBase = footingType === "sloped"
      ? (B * L * hEdge + (H - hEdge) / 3 * (B * L + pedB * pedH + Math.sqrt(B * L * pedB * pedH)))
      : (B * L * stepH + (pedB + 0.6) * (pedH + 0.6) * Math.max(0, H - stepH));
    var volBaseClamped = Math.min(B * L * H, Math.max(B * L * (footingType === "sloped" ? hEdge : stepH), volBase));
    var volPed = pedB * pedH * Math.max(0, (pedTopElev - (baseElev + H)));
    var volTot = volBaseClamped + volPed;
    var nBarL = Math.max(2, Math.floor((B * 1000 - 2 * cover) / barL.s) + 1);
    var nBarB = Math.max(2, Math.floor((L * 1000 - 2 * cover) / barB.s) + 1);
    var kgPerM = function (d) { return 0.006165 * d * d; };
    var rebarKg = nBarL * (L - 2 * cover / 1000) * kgPerM(barL.d) + nBarB * (B - 2 * cover / 1000) * kgPerM(barB.d);

    // 沉降计算（GB 50007 §5.3.5 分层总和法，理正土层口径）
    var NqUse = num(p.Nq, 0) > 0 ? num(p.Nq, 0) : (num(p.psiQ, 0.80) * NkCol + exN);
    var pkQuasi = (NqUse + Gk) / (B * L);
    var sigC0 = calcOverburdenStress(normalizeSoilLayers(p.soilLayers, p.soilInputMode), depth, Math.max(0, num(p.waterDepth, 2.5)));
    var p0Net = Math.max(0, pkQuasi - sigC0);
    var settlement = calcSettlement(p, B, L, depth, p0Net, fak);

    var checks = [
      { id: "avg",    name: "平均基底压应力 pk ≤ fa",      val: fx(sls.pr.pk, 1) + " kPa", lim: fx(fa, 1) + " kPa", ratio: fa > 1e-6 ? Math.max(0, sls.pr.pk) / fa : 0, ok: sls.okAvg },
      { id: "max",    name: "边缘最大压应力 pkmax ≤ 1.2fa", val: fx(sls.pr.pmax, 1) + " kPa", lim: fx(1.2 * fa, 1) + " kPa", ratio: fa > 1e-6 ? Math.max(0, sls.pr.pmax) / (1.2 * fa) : 0, ok: sls.okMax },
      { id: "zero",   name: "零应力区面积比",               val: fx(sls.pr.zeroStressPct, 1) + "%", lim: allowZero > 0 ? "≤25.0%" : "0.0%", ratio: allowZero > 0 ? sls.pr.zeroStressPct / allowZero : (sls.pr.zeroStressPct > 1e-6 ? 1.5 : 0), ok: sls.okZero },
      { id: "aspect", name: "基础平面长宽比",               val: fx(Math.max(B / L, L / B), 2), lim: p.limitAspect ? ("≤" + fx(maxAspect, 2)) : "不限", ratio: p.limitAspect ? Math.max(B / L, L / B) / maxAspect : 0, ok: sls.okAspect },
      { id: "punch",  name: "底板受冲切承载力",             val: "η=" + fx(punch.rMax, 3), lim: "≤1.000", ratio: punch.rMax, ok: punch.ok },
      { id: "rebar",  name: "底板受弯与构造配筋",           val: barB.text + " / " + barL.text, lim: "≥" + fx(Math.max(asNeedB, asNeedL, asMin), 0) + "mm²/m", ratio: Math.max(Math.max(asNeedB, asMin) / Math.max(barB.area, 1), Math.max(asNeedL, asMin) / Math.max(barL.area, 1)), ok: barOk },
      { id: "settle", name: "地基最终沉降量 s ≤ [s]",       val: settlement.enabled ? (fx(settlement.sFinal, 1) + " mm") : "未启用", lim: fx(settlement.sAllow, 0) + " mm", ratio: settlement.enabled ? (settlement.sFinal / Math.max(settlement.sAllow, 1)) : 0, ok: settlement.ok }
    ];
    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    var ok = failCount === 0;

    var advices = [];
    if (!sls.okAvg) { advices.push("基底平均压应力超限（pk > fa），请增大基础底面积 B×L 或提高持力层承载力。"); }
    if (!sls.okMax) { advices.push("边缘最大压应力超限（pkmax > 1.2fa），建议沿弯矩较大方向加长基础尺寸。"); }
    if (!sls.okZero) { advices.push("基底零应力区超出允许值（" + fx(sls.pr.zeroStressPct, 1) + "%），可增大埋深/基础尺寸或检查风荷载倾覆组合。"); }
    if (!punch.ok) { advices.push("冲切承载力不足（η=" + fx(punch.rMax, 2) + "），建议增大基础高度 H 或提高混凝土等级。"); }
    if (!barOk) { advices.push("手动配筋面积不足，请加大钢筋直径或减小间距。"); }
    if (settlement.enabled && !settlement.ok) { advices.push("地基最终沉降量 s=" + fx(settlement.sFinal, 1) + "mm 超出限值 " + fx(settlement.sAllow, 0) + "mm，建议增大底面积、加深埋深至硬层或采用地基处理。"); }
    if (advices.length === 0) { advices.push("各项承载力、冲切、受弯配筋及地基沉降验算均满足 GB 50007-2011 规范要求。"); }

    return {
      memberType: "footing",
      params: p,
      cc: cc, rb: rb,
      geom: {
        B: B, L: L, H: H, h0: h0, hEdge: hEdge, stepH: stepH,
        footingType: footingType, depth: depth, groundElev: groundElev,
        baseElev: baseElev, pedTopElev: pedTopElev, hArm: hArm,
        cushionT: cushionT, pedB: pedB, pedH: pedH, cover: cover,
        aspect: Math.max(B / L, L / B), volTot: volTot, rebarKg: rebarKg
      },
      loads: {
        Nk: Nk, MxBaseK: MxBaseK, MyBaseK: MyBaseK, VxK: VxK, VyK: VyK,
        Nd: Nd, MxBaseD: MxBaseD, MyBaseD: MyBaseD, VxD: VxD, VyD: VyD,
        NqUse: NqUse, pkQuasi: pkQuasi, p0Net: p0Net, sigC0: sigC0,
        Gk: Gk, soilP: soilP, fak: fak, fa: fa, loadFactor: loadFactor
      },
      sls: sls,
      ulsPress: prU,
      okZeroU: okZeroU,
      punch: punch,
      flex: { Mx1: Mx1, My1: My1, asNeedL: asNeedL, asNeedB: asNeedB, asMin: asMin, barL: barL, barB: barB, nBarL: nBarL, nBarB: nBarB, ok: barOk },
      settlement: settlement,
      checks: checks,
      failCount: failCount,
      ok: ok,
      advices: advices
    };
  }

  /* ==================== 4. 矢量示意图（左：剖面+土层+附加应力曲线；右：平面+配筋） ==================== */
  function drawFootingElevAndSoilSVG(r, pal) {
    var g = r.geom, st = r.settlement, layers = st.layers;
    var isLight = pal.bg === "#f7f9fe";
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", warnC = pal.load || "#fb923c";
    var pillBg = isLight ? "rgba(255,255,255,0.92)" : "rgba(24,29,44,0.90)";
    var W = 420, H = 262;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<defs><clipPath id="ft-soil-lbl-clip"><rect x="8" y="44" width="128" height="180"/></clipPath></defs>';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="' + pal.bg + '"/>';

    // 顶部标题栏
    var znCol = st.ok ? pal.ok : pal.fail;
    s += '<text x="10" y="18" fill="' + pal.dim + '" font-size="13" font-weight="700">剖面 / 土层柱状与应力曲线</text>';
    s += '<text x="' + (W - 10) + '" y="18" text-anchor="end" fill="' + znCol + '" font-size="12" font-weight="700">s=' + fx(st.sFinal, 1) + 'mm ' + (st.ok ? '✔' : '✘') + '</text>';

    // 三区紧凑布局（左: 土层文字柱 x=8..138；中: 独立基础剖面 x=138..282；右: σz/σc曲线 x=290..412）
    var soilTopY = 44, soilBotY = 224, soilH = soilBotY - soilTopY;
    var maxPlotD = Math.max(g.depth + st.zn + 1.0, g.depth + 4.0);
    var mapY = function (d) { return soilTopY + clamp(d / maxPlotD, 0, 1) * soilH; };
    var colX0 = 8, lblEndX = 138, secEndX = 282, colW = secEndX - colX0;

    // 土层背景（贯通左/中两区，文字仅绘制在左侧专属列，彻底杜绝与基础重叠）
    layers.forEach(function (lay) {
      var y0 = mapY(lay.top), y1 = mapY(lay.bot);
      if (y1 <= soilTopY || y0 >= soilBotY) { return; }
      var c0 = Math.max(soilTopY, y0), c1 = Math.min(soilBotY, y1);
      var hBand = Math.max(1, c1 - c0);
      var meta = SOIL_TYPES[lay.type] || SOIL_TYPES.clay;
      var fillC = isLight ? meta.colorLight : meta.colorDark;
      s += '<rect x="' + colX0 + '" y="' + c0.toFixed(1) + '" width="' + colW + '" height="' + hBand.toFixed(1) + '" fill="' + fillC + '" fill-opacity="' + (isLight ? '0.68' : '0.52') + '" stroke="' + pal.grid + '" stroke-width="0.7"/>';
      if (hBand >= 29) {
        var cyBand = (c0 + c1) * 0.5;
        s += '<text x="' + (colX0 + 6) + '" y="' + (cyBand - 2).toFixed(1) + '" fill="' + pal.text + '" font-size="11.2" font-weight="600" clip-path="url(#ft-soil-lbl-clip)">' + esc(lay.name) + '</text>';
        s += '<text x="' + (colX0 + 6) + '" y="' + (cyBand + 12).toFixed(1) + '" fill="' + pal.muted + '" font-size="10.2" clip-path="url(#ft-soil-lbl-clip)">Es=' + fx(lay.Es, 1) + ' MPa · -' + fx(lay.bot, 1) + 'm</text>';
      } else if (hBand >= 16) {
        var shortNm = String(lay.name || "").replace(/\s+/g, "");
        if (shortNm.length > 6) { shortNm = shortNm.slice(0, 6); }
        s += '<text x="' + (colX0 + 5) + '" y="' + ((c0 + c1) * 0.5 + 4).toFixed(1) + '" fill="' + pal.text + '" font-size="10.4" font-weight="600" clip-path="url(#ft-soil-lbl-clip)">' + esc(shortNm) + ' Es=' + fx(lay.Es, 1) + '</text>';
      }
    });

    // 左/中分区细虚线
    s += '<line x1="' + lblEndX + '" y1="' + soilTopY + '" x2="' + lblEndX + '" y2="' + soilBotY + '" stroke="' + pal.grid + '" stroke-width="0.9" stroke-dasharray="3,2"/>';

    // 地表线
    s += '<line x1="' + colX0 + '" y1="' + soilTopY + '" x2="' + secEndX + '" y2="' + soilTopY + '" stroke="' + pal.accent + '" stroke-width="1.8"/>';
    s += '<text x="' + (colX0 + 5) + '" y="' + (soilTopY - 5) + '" fill="' + pal.accent + '" font-size="10.5" font-weight="700">±0.00m</text>';

    // 独立基础剖面（居中于中区，放大轮廓更清晰）
    var cx = (lblEndX + secEndX) * 0.5;
    var fBaseY = mapY(g.depth);
    var fHpx = clamp(g.H / maxPlotD * soilH * 1.55, 28, 48);
    var fWpx = clamp(g.B * 34, 78, 114);
    var pWpx = clamp(g.pedB * 34, 22, fWpx * 0.44);
    var fTopY = fBaseY - fHpx;

    if (g.footingType === "sloped") {
      var eHpx = Math.max(10, fHpx * (g.hEdge / Math.max(g.H, 0.1)));
      s += '<polygon points="' + (cx - fWpx / 2).toFixed(1) + ',' + fBaseY.toFixed(1) + ' ' + (cx + fWpx / 2).toFixed(1) + ',' + fBaseY.toFixed(1) + ' ' +
           (cx + fWpx / 2).toFixed(1) + ',' + (fBaseY - eHpx).toFixed(1) + ' ' + (cx + pWpx / 2 + 6).toFixed(1) + ',' + fTopY.toFixed(1) + ' ' +
           (cx - pWpx / 2 - 6).toFixed(1) + ',' + fTopY.toFixed(1) + ' ' + (cx - fWpx / 2).toFixed(1) + ',' + (fBaseY - eHpx).toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
    } else {
      var sHpx = Math.max(12, fHpx * (g.stepH / Math.max(g.H, 0.1)));
      var mWpx = Math.min(fWpx - 14, Math.max(pWpx + 18, fWpx * 0.66));
      s += '<polygon points="' + (cx - fWpx / 2).toFixed(1) + ',' + fBaseY.toFixed(1) + ' ' + (cx + fWpx / 2).toFixed(1) + ',' + fBaseY.toFixed(1) + ' ' +
           (cx + fWpx / 2).toFixed(1) + ',' + (fBaseY - sHpx).toFixed(1) + ' ' + (cx + mWpx / 2).toFixed(1) + ',' + (fBaseY - sHpx).toFixed(1) + ' ' +
           (cx + mWpx / 2).toFixed(1) + ',' + fTopY.toFixed(1) + ' ' + (cx - mWpx / 2).toFixed(1) + ',' + fTopY.toFixed(1) + ' ' +
           (cx - mWpx / 2).toFixed(1) + ',' + (fBaseY - sHpx).toFixed(1) + ' ' + (cx - fWpx / 2).toFixed(1) + ',' + (fBaseY - sHpx).toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
    }
    // 底板受力筋示意线
    s += '<line x1="' + (cx - fWpx / 2 + 5).toFixed(1) + '" y1="' + (fBaseY - 4).toFixed(1) + '" x2="' + (cx + fWpx / 2 - 5).toFixed(1) + '" y2="' + (fBaseY - 4).toFixed(1) + '" stroke="' + rebarC + '" stroke-width="2.1"/>';
    // 短柱
    var pedTopY = Math.max(25, soilTopY - 12);
    var pedH = Math.max(6, fTopY - pedTopY);
    s += '<rect x="' + (cx - pWpx / 2).toFixed(1) + '" y="' + pedTopY.toFixed(1) + '" width="' + pWpx.toFixed(1) + '" height="' + pedH.toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.4"/>';

    // 地下水位线（始终贯通左/中区；标签若靠近基础底板则自动移至底部状态栏，杜绝重叠）
    var hasWater = (st.waterDepth >= 0 && st.waterDepth <= maxPlotD);
    var waterNearBase = false;
    if (hasWater) {
      var wy = mapY(st.waterDepth);
      waterNearBase = Math.abs(wy - (fBaseY + 12)) < 26 || (wy >= fTopY - 6 && wy <= fBaseY + 28);
      s += '<line x1="' + colX0 + '" y1="' + wy.toFixed(1) + '" x2="' + secEndX + '" y2="' + wy.toFixed(1) + '" stroke="#38bdf8" stroke-width="1.4" stroke-dasharray="5,3"/>';
      s += '<polygon points="' + (lblEndX - 18) + ',' + (wy - 6).toFixed(1) + ' ' + (lblEndX - 8) + ',' + (wy - 6).toFixed(1) + ' ' + (lblEndX - 13) + ',' + wy.toFixed(1) + '" fill="#38bdf8"/>';
      if (!waterNearBase) {
        var wyTagY = (wy - 17 < soilTopY + 2) ? (wy + 3) : (wy - 17);
        s += '<rect x="' + (secEndX - 70) + '" y="' + wyTagY.toFixed(1) + '" width="66" height="15" rx="3" fill="' + pillBg + '"/>';
        s += '<text x="' + (secEndX - 37) + '" y="' + (wyTagY + 11).toFixed(1) + '" text-anchor="middle" fill="#38bdf8" font-size="10.2" font-weight="700">水位-' + fx(st.waterDepth, 1) + 'm</text>';
      }
    }

    // 基底尺寸标注胶囊（仅放在中区基础正下方，包含 B / H / d 三要素）
    var dimBoxY = clamp(fBaseY + 4, soilTopY + 42, soilBotY - 21);
    s += '<rect x="' + (cx - 67).toFixed(1) + '" y="' + dimBoxY.toFixed(1) + '" width="134" height="18" rx="4" fill="' + pillBg + '" stroke="' + warnC + '" stroke-opacity="0.45" stroke-width="0.9"/>';
    s += '<text x="' + cx.toFixed(1) + '" y="' + (dimBoxY + 13).toFixed(1) + '" text-anchor="middle" fill="' + warnC + '" font-size="10.8" font-weight="700">B=' + fx(g.B, 2) + ' H=' + fx(g.H * 1000, 0) + ' d=' + fx(g.depth, 1) + '</text>';

    // 右侧附加应力 σz 与自重应力 σc 曲线（完整拉宽到右边距）
    var px0 = 290, pw = 122;
    var maxSig = 100;
    st.curve.forEach(function (pt) { if (pt.sigZ > maxSig) { maxSig = pt.sigZ; } if (pt.sigC > maxSig) { maxSig = pt.sigC; } });
    s += '<rect x="' + px0 + '" y="' + soilTopY + '" width="' + pw + '" height="' + soilH + '" fill="' + (isLight ? 'rgba(255,255,255,0.45)' : 'rgba(18,22,36,0.35)') + '" stroke="' + pal.grid + '" stroke-width="1"/>';
    // 纵向参考网格线
    s += '<line x1="' + (px0 + pw * 0.5).toFixed(1) + '" y1="' + soilTopY + '" x2="' + (px0 + pw * 0.5).toFixed(1) + '" y2="' + soilBotY + '" stroke="' + pal.grid + '" stroke-width="0.7" stroke-dasharray="3,3"/>';
    s += '<text x="' + (px0 + 2) + '" y="' + (soilTopY - 5) + '" fill="' + pal.muted + '" font-size="10">0</text>';
    s += '<text x="' + (px0 + pw * 0.5).toFixed(1) + '" y="' + (soilTopY - 5) + '" text-anchor="middle" fill="' + pal.dim + '" font-size="10.4" font-weight="600">应力 kPa</text>';
    s += '<text x="' + (px0 + pw - 2) + '" y="' + (soilTopY - 5) + '" text-anchor="end" fill="' + pal.muted + '" font-size="10">' + fx(maxSig, 0) + '</text>';

    var pathZ = [], areaZ = [], pathC = [];
    st.curve.forEach(function (pt, idx) {
      var yy = mapY(g.depth + pt.z).toFixed(1);
      var xz = (px0 + clamp(pt.sigZ / maxSig, 0, 1) * (pw - 6)).toFixed(1);
      var xc = (px0 + clamp(pt.sigC / maxSig, 0, 1) * (pw - 6)).toFixed(1);
      pathZ.push((idx === 0 ? "M" : "L") + xz + "," + yy);
      areaZ.push((idx === 0 ? ("M" + px0 + "," + yy + " L") : "L") + xz + "," + yy);
      pathC.push((idx === 0 ? "M" : "L") + xc + "," + yy);
    });
    if (pathZ.length > 1) {
      var lastY = mapY(g.depth + st.curve[st.curve.length - 1].z).toFixed(1);
      areaZ.push("L" + px0 + "," + lastY + " Z");
      s += '<path d="' + areaZ.join(" ") + '" fill="' + pal.accent + '" fill-opacity="0.16"/>';
      s += '<path d="' + pathZ.join(" ") + '" fill="none" stroke="' + pal.accent + '" stroke-width="2.2"/>';
      s += '<path d="' + pathC.join(" ") + '" fill="none" stroke="' + rebarC + '" stroke-width="1.8" stroke-dasharray="4,2"/>';
    }

    // 变形计算深度 zn 水平线（贯通三区）
    var znY = mapY(g.depth + st.zn);
    s += '<line x1="' + colX0 + '" y1="' + znY.toFixed(1) + '" x2="' + (px0 + pw) + '" y2="' + znY.toFixed(1) + '" stroke="' + znCol + '" stroke-width="1.4" stroke-dasharray="6,3"/>';
    var znTagY = znY > soilTopY + 18 ? (znY - 4) : (znY + 12);
    s += '<rect x="' + (px0 + pw - 58) + '" y="' + (znTagY - 11).toFixed(1) + '" width="56" height="14" rx="2.5" fill="' + pillBg + '"/>';
    s += '<text x="' + (px0 + pw - 30) + '" y="' + (znTagY - 0.5).toFixed(1) + '" text-anchor="middle" fill="' + znCol + '" font-size="10.2" font-weight="700">zn=' + fx(st.zn, 1) + 'm</text>';

    // 独立底部状态与图例栏（完全独立于图表区，绝不重叠）
    s += '<rect x="' + colX0 + '" y="232" width="' + (W - 16) + '" height="24" rx="5" fill="' + pillBg + '" stroke="' + pal.grid + '" stroke-width="0.8"/>';
    s += '<text x="16" y="248" fill="' + znCol + '" font-size="11.2" font-weight="700">zn=' + fx(st.zn, 2) + 'm · s=' + fx(st.sFinal, 1) + 'mm</text>';
    if (hasWater) {
      s += '<text x="160" y="248" fill="#38bdf8" font-size="10.8" font-weight="600">水位-' + fx(st.waterDepth, 1) + 'm</text>';
    }
    s += '<line x1="276" y1="244" x2="294" y2="244" stroke="' + pal.accent + '" stroke-width="2.4"/><text x="299" y="248" fill="' + pal.text + '" font-size="11" font-weight="600">附加 σz</text>';
    s += '<line x1="348" y1="244" x2="366" y2="244" stroke="' + rebarC + '" stroke-width="1.9" stroke-dasharray="4,2"/><text x="371" y="248" fill="' + pal.text + '" font-size="11" font-weight="600">自重 σc</text>';
    s += '</svg>';
    return s;
  }

  function drawFootingPlanSVG(r, pal) {
    var g = r.geom, fl = r.flex, pr = r.sls.pr;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171";
    var W = 330, H = 262;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="' + pal.bg + '"/>';
    s += '<text x="12" y="18" fill="' + pal.dim + '" font-size="13" font-weight="700">平面尺寸与底板配筋图</text>';

    var cyP = 108;
    var sc = Math.min(190 / g.B, 144 / g.L);
    var bw = g.B * sc, lh = g.L * sc;
    var ox = W * 0.52 - bw * 0.5, oy = cyP - lh * 0.5;
    s += '<rect x="' + ox.toFixed(1) + '" y="' + oy.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + lh.toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.8"/>';
    // 配筋示意网格
    var nGrid = 5;
    for (var i = 1; i < nGrid; i++) {
      var gx = ox + bw * i / nGrid, gy = oy + lh * i / nGrid;
      s += '<line x1="' + gx.toFixed(1) + '" y1="' + (oy + 5).toFixed(1) + '" x2="' + gx.toFixed(1) + '" y2="' + (oy + lh - 5).toFixed(1) + '" stroke="' + rebarC + '" stroke-width="1.2" stroke-opacity="0.78"/>';
      s += '<line x1="' + (ox + 5).toFixed(1) + '" y1="' + gy.toFixed(1) + '" x2="' + (ox + bw - 5).toFixed(1) + '" y2="' + gy.toFixed(1) + '" stroke="' + pal.accent + '" stroke-width="1.2" stroke-opacity="0.78"/>';
    }
    // 台阶/坡面内框
    if (g.footingType === "stepped") {
      var mB = Math.min(g.B - 0.1, g.pedB + 0.6) * sc, mL = Math.min(g.L - 0.1, g.pedH + 0.6) * sc;
      s += '<rect x="' + (W * 0.52 - mB / 2).toFixed(1) + '" y="' + (cyP - mL / 2).toFixed(1) + '" width="' + mB.toFixed(1) + '" height="' + mL.toFixed(1) + '" fill="none" stroke="' + pal.dim + '" stroke-width="1.2" stroke-dasharray="4,2"/>';
    }
    // 短柱
    var pb = g.pedB * sc, pl = g.pedH * sc;
    s += '<rect x="' + (W * 0.52 - pb / 2).toFixed(1) + '" y="' + (cyP - pl / 2).toFixed(1) + '" width="' + pb.toFixed(1) + '" height="' + pl.toFixed(1) + '" fill="' + concS + '" fill-opacity="0.35" stroke="' + pal.text + '" stroke-width="1.5"/>';
    if (g.footingType === "sloped") {
      var x0 = ox, y0 = oy, x1 = ox + bw, y1 = oy + lh;
      var px0 = W * 0.52 - pb / 2, py0 = cyP - pl / 2, px1 = W * 0.52 + pb / 2, py1 = cyP + pl / 2;
      s += '<line x1="' + x0 + '" y1="' + y0 + '" x2="' + px0 + '" y2="' + py0 + '" stroke="' + pal.dim + '" stroke-width="0.9"/>';
      s += '<line x1="' + x1 + '" y1="' + y0 + '" x2="' + px1 + '" y2="' + py0 + '" stroke="' + pal.dim + '" stroke-width="0.9"/>';
      s += '<line x1="' + x0 + '" y1="' + y1 + '" x2="' + px0 + '" y2="' + py1 + '" stroke="' + pal.dim + '" stroke-width="0.9"/>';
      s += '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + px1 + '" y2="' + py1 + '" stroke="' + pal.dim + '" stroke-width="0.9"/>';
    }
    // 标注
    s += '<text x="' + (W * 0.52) + '" y="' + (oy + lh + 17).toFixed(1) + '" text-anchor="middle" fill="' + pal.text + '" font-size="12" font-weight="700">B = ' + fx(g.B, 2) + ' m</text>';
    s += '<text x="' + Math.max(14, ox - 14).toFixed(1) + '" y="' + cyP + '" text-anchor="middle" transform="rotate(-90 ' + Math.max(14, ox - 14).toFixed(1) + ' ' + cyP + ')" fill="' + pal.text + '" font-size="12" font-weight="700">L = ' + fx(g.L, 2) + ' m</text>';

    // 底部信息条
    s += '<text x="12" y="218" fill="' + pal.accent + '" font-size="11.6" font-weight="700">沿B向: ' + esc(fl.barB.text) + '  ·  沿L向: ' + esc(fl.barL.text) + '</text>';
    s += '<text x="12" y="236" fill="' + pal.text + '" font-size="11">pk=' + fx(pr.pk, 1) + ' / pmax=' + fx(pr.pmax, 1) + ' / fa=' + fx(r.loads.fa, 1) + ' kPa</text>';
    s += '<text x="12" y="253" fill="' + pal.dim + '" font-size="10.8">混凝土 ' + fx(g.volTot, 2) + ' m³ · 钢筋≈' + fx(g.rebarKg, 1) + ' kg · 零区 ' + fx(pr.zeroStressPct, 1) + '%</text>';
    s += '</svg>';
    return s;
  }

  function renderFootingSVG(res, pal, viewMode) {
    var leftSvg = drawFootingElevAndSoilSVG(res, pal);
    var rightSvg = drawFootingPlanSVG(res, pal);
    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + leftSvg + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + rightSvg + '</div>'; }
    return '<div class="tbx-svg-grid">' + leftSvg + rightSvg + '</div>';
  }

  /* ==================== 5. 计算书渲染（简化版 / 详细版） ==================== */
  function badge(ok, o, f) { return ok ? '<span class="tbx-badge ok">✔ ' + esc(o || "满足") + '</span>' : '<span class="tbx-badge fail">✘ ' + esc(f || "不满足") + '</span>'; }
  function barMeter(ratio, ok) {
    var pct = Math.max(0, Math.min(100, (ratio || 0) * 100));
    var cls = !ok ? "fail" : (ratio > 0.88 ? "warn" : "ok");
    return '<div class="tbx-meter"><span class="tbx-meter-fill ' + cls + '" style="width:' + pct.toFixed(0) + '%"></span><em>' + fx(ratio, 2) + '</em></div>';
  }
  function auditSignHtml() {
    return '<div class="tbx-sign-bar"><span>计算：__________</span><span>校核：__________</span><span>审核：__________</span><span>日期：____年__月__日</span></div>';
  }
  function eqStep(title, clause, lines) {
    return '<div class="tbx-eq-step"><div class="tbx-eq-head"><span>' + title + '</span>' + (clause ? '<span class="tbx-clause">' + esc(clause) + '</span>' : '') + '</div>' +
      lines.filter(Boolean).map(function (ln) { return '<div class="tbx-eq-sub">' + ln + '</div>'; }).join("") + '</div>';
  }

  function renderFootingCalcHtml(r, mode) {
    var p = r.params, g = r.geom, ld = r.loads, sls = r.sls, pu = r.punch, fl = r.flex, st = r.settlement;
    var isDetail = mode === "detail";
    var maxEta = Math.max.apply(null, r.checks.map(function (ck) { return ck.ratio || 0; }));
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>独立基础设计及沉降' + (isDetail ? "详细" : "简明") + '计算书</h2>' +
      '<span class="tbx-badge ' + (r.ok ? "ok" : "fail") + '">' + (r.ok ? ("✔ 全部 " + r.checks.length + " 项满足") : ("✘ " + r.failCount + " 项不满足")) + '</span></div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>GB 50007-2011 · GB 50011 · ' + esc(p.codeConc) + '</span><span><b>基础：</b>' + (g.footingType === "sloped" ? "锥型" : "阶梯型") + ' ' + fx(g.B, 2) + '×' + fx(g.L, 2) + '×' + fx(g.H * 1000, 0) + 'mm · ηmax=' + fx(maxEta, 3) + '</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计概况</h3><table class="tbx-tbl"><tbody>' +
        '<tr><th>底面尺寸 B×L</th><td><b>' + fx(g.B, 2) + ' × ' + fx(g.L, 2) + ' m</b> (长宽比 ' + fx(g.aspect, 2) + ')</td><th>高度 / 埋深</th><td>H=' + fx(g.H * 1000, 0) + 'mm · d=' + fx(g.depth, 2) + 'm</td></tr>' +
        '<tr><th>材料 / 承载力</th><td>' + esc(p.conc) + ' / ' + esc(p.rebar) + ' · fak=' + fx(ld.fak, 0) + ' → fa=' + fx(ld.fa, 1) + ' kPa</td><th>基底标准荷载</th><td>F=' + fx(sls.Ftot, 1) + 'kN · Mx=' + fx(ld.MxBaseK, 1) + ' · My=' + fx(ld.MyBaseK, 1) + '</td></tr>' +
        '<tr><th>底板配筋</th><td>B向 <b>' + esc(fl.barB.text) + '</b> · L向 <b>' + esc(fl.barL.text) + '</b></td><th>沉降控制</th><td>' + (st.enabled ? ('zn=' + fx(st.zn, 2) + 'm · ψs=' + fx(st.psiS, 2) + ' · s=<b>' + fx(st.sFinal, 1) + 'mm</b>') : '未启用沉降计算') + '</td></tr>' +
        '</tbody></table></div>');
      h.push('<div class="tbx-sec" id="sec-bearing"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' +
        (r.ok ? ("✔ 独立基础及地基沉降全部 " + r.checks.length + " 项验算通过") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div>' +
        '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    // ===== 详细审核级计算书（6章，可逐项手工复核） =====
    var pr = sls.pr;
    var bCorr = clamp(Math.min(g.B, g.L), 3.0, 6.0);
    var dCorr = Math.max(0.0, g.depth - 0.5);
    var ulsNetNote = '基础自重及回填土平均压应力 <code>p_soil = γG·d = ' + fx(p.gammaG, 1) + '×' + fx(g.depth, 2) + ' = ' + fx(ld.soilP, 1) + ' kPa</code>';

    h.push('<div class="tbx-sec" id="sec-geom"><h3>一、材料强度、几何尺寸与基底荷载换算</h3><div class="tbx-formula-box">' +
      eqStep("1. 材料参数与几何尺寸", esc(p.codeConc) + " / GB 50007-2011", [
        '混凝土 <b>' + esc(p.conc) + '</b>：<code>fc=' + r.cc.fc + ' MPa</code>，<code>ft=' + r.cc.ft + ' MPa</code>；受力筋 <b>' + esc(p.rebar) + '</b>：<code>fy=' + r.rb.fy + ' MPa</code>；保护层 <code>c=' + g.cover + ' mm</code>',
        '基础底面 <code>B×L = ' + fx(g.B, 2) + '×' + fx(g.L, 2) + ' m</code>（<code>A=' + fx(g.B * g.L, 2) + ' m²</code>，长宽比 <code>' + fx(g.aspect, 2) + '</code>）；总高 <code>H=' + fx(g.H * 1000, 0) + ' mm</code>，有效高度 <code>h₀=' + fx(g.h0 * 1000, 0) + ' mm</code>；短柱 <code>' + fx(g.pedB * 1000, 0) + '×' + fx(g.pedH * 1000, 0) + ' mm</code>',
        '地坪标高 <code>' + fx(g.groundElev, 2) + ' m</code>，埋深 <code>d=' + fx(g.depth, 2) + ' m</code> → 基底标高 <code>' + fx(g.baseElev, 2) + ' m</code>，短柱顶标高 <code>' + fx(g.pedTopElev, 2) + ' m</code> → 剪力力臂 <code>hArm = ' + fx(g.hArm, 2) + ' m</code>'
      ]) +
      eqStep("2. 柱脚内力向基底换算（含附加荷载与剪力力臂）", "门刚独立基础口径", [
        '基础及覆土自重：<code>Gk = γG·d·B·L = ' + fx(p.gammaG, 1) + '×' + fx(g.depth, 2) + '×' + fx(g.B, 2) + '×' + fx(g.L, 2) + ' = <b>' + fx(ld.Gk, 1) + ' kN</b></code>',
        '标准组合基底内力（<code>F=Nk+Gk</code>，<code>Mx,base=Mxk-Vy·hArm</code>，<code>My,base=Myk+Vx·hArm</code>）：<code>Fk=' + fx(sls.Ftot, 1) + ' kN</code>，<code>Mxk=' + fx(ld.MxBaseK, 1) + ' kN·m</code>，<code>Myk=' + fx(ld.MyBaseK, 1) + ' kN·m</code>',
        '基本组合基底内力（系数 <code>γ=' + fx(ld.loadFactor, 2) + '</code>' + (p.loadInputMode === "both" ? '，独立输入ULS' : '，标准值放大') + '）：<code>Nd=' + fx(ld.Nd, 1) + ' kN</code>，<code>Mxd=' + fx(ld.MxBaseD, 1) + ' kN·m</code>，<code>Myd=' + fx(ld.MyBaseD, 1) + ' kN·m</code>'
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-bearing"><h3>二、地基承载力深宽修正与基底压应力验算</h3><div class="tbx-formula-box">' +
      eqStep("1. 修正后的地基承载力特征值 fa", "GB 50007-2011 §5.2.4 / GB 50011 §4.2.3", [
        p.useBearingCorr
          ? ('<code>fa = fak + ηb·γ·(b-3) + ηd·γm·(d-0.5)</code> = ' + fx(ld.fak, 1) + ' + ' + p.etaB + '×' + p.gammaW + '×(' + fx(bCorr, 2) + '-3) + ' + p.etaD + '×' + p.gammaM + '×' + fx(dCorr, 2) + (p.isSeismic ? (' × ζa(' + p.zetaA + ')') : '') + ' = <b>' + fx(ld.fa, 1) + ' kPa</b>')
          : ('未启用深宽修正：<code>fa = fak' + (p.isSeismic ? (' × ζa(' + p.zetaA + ')') : '') + ' = <b>' + fx(ld.fa, 1) + ' kPa</b></code>')
      ]) +
      eqStep("2. 基底反力分布与偏心无拉力求解", "GB 50007-2011 §5.2.2", [
        '截面抵抗矩：<code>Wx = B·L²/6 = ' + fx(pr.Wx, 3) + ' m³</code>，<code>Wy = L·B²/6 = ' + fx(pr.Wy, 3) + ' m³</code>；偏心距 <code>ex=' + fx(pr.ex, 3) + ' m</code>，<code>ey=' + fx(pr.ey, 3) + ' m</code>',
        '接触求解法：<b>' + (pr.method === "linear" ? "全截面受压线性分布" : (pr.method === "uniaxial_uplift" ? "单向偏心无拉力三角形重分布" : "双向偏心无拉力 24×24 网格数值迭代")) + '</b>',
        '平均基底压力：<code>pk = Fk/(B·L) = ' + fx(sls.Ftot, 1) + '/' + fx(g.B * g.L, 2) + ' = <b>' + fx(pr.pk, 1) + ' kPa</b> ≤ fa=' + fx(ld.fa, 1) + ' kPa</code> ' + badge(sls.okAvg),
        '边缘最大压应力：<code>pkmax = <b>' + fx(pr.pmax, 1) + ' kPa</b> ≤ 1.2fa=' + fx(1.2 * ld.fa, 1) + ' kPa</code> ' + badge(sls.okMax) + '；零应力区：<b>' + fx(pr.zeroStressPct, 1) + '%</b> ' + badge(sls.okZero)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-punch"><h3>三、底板受冲切承载力验算</h3><div class="tbx-formula-box">' +
      eqStep("柱边 45° 展开梯形净反力受冲切", "GB 50007-2011 §8.2.8", [
        ulsNetNote + '；冲切截面高度影响系数 <code>βhp = ' + fx(pu.betaHp, 3) + '</code>（h₀≤0.8m取1.0，≥2.0m取0.9）',
        'X向冲切锥：<code>at=' + fx(pu.eff.atX, 2) + ' m</code>，<code>ab=' + fx(pu.eff.abX, 2) + ' m</code>，<code>am=' + fx(pu.eff.amX, 2) + ' m</code>；<code>FlX = <b>' + fx(pu.eff.FlX, 1) + ' kN</b> ≤ 0.7·βhp·ft·am·h₀ = <b>' + fx(pu.capX, 1) + ' kN</b></code> (η=' + fx(pu.rX, 3) + ')',
        'Y向冲切锥：<code>at=' + fx(pu.eff.atY, 2) + ' m</code>，<code>ab=' + fx(pu.eff.abY, 2) + ' m</code>，<code>am=' + fx(pu.eff.amY, 2) + ' m</code>；<code>FlY = <b>' + fx(pu.eff.FlY, 1) + ' kN</b> ≤ 0.7·βhp·ft·am·h₀ = <b>' + fx(pu.capY, 1) + ' kN</b></code> (η=' + fx(pu.rY, 3) + ') ' + badge(pu.ok)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-flex"><h3>四、柱边受弯与底板配筋计算</h3><div class="tbx-formula-box">' +
      eqStep("1m 宽板带净反力积分弯矩与最小配筋率", "GB 50007-2011 §8.2.11", [
        '构造最小配筋面积：<code>As,min = max(0.15%×1000×H, 300) = <b>' + fx(fl.asMin, 0) + ' mm²/m</b></code>',
        '沿 B 向（悬臂长 <code>' + fx(pu.eff.cantY, 2) + ' m</code>）：<code>My1=' + fx(fl.My1, 2) + ' kN·m/m</code> → <code>As = My1×10⁶/(0.9·fy·h₀) = <b>' + fx(fl.asNeedB, 0) + ' mm²/m</b></code>，实配 <b>' + esc(fl.barB.text) + '</b> (' + fx(fl.barB.area, 0) + ' mm²/m, ' + fl.nBarB + '根)',
        '沿 L 向（悬臂长 <code>' + fx(pu.eff.cantX, 2) + ' m</code>）：<code>Mx1=' + fx(fl.Mx1, 2) + ' kN·m/m</code> → <code>As = Mx1×10⁶/(0.9·fy·h₀) = <b>' + fx(fl.asNeedL, 0) + ' mm²/m</b></code>，实配 <b>' + esc(fl.barL.text) + '</b> (' + fx(fl.barL.area, 0) + ' mm²/m, ' + fl.nBarL + '根) ' + badge(fl.ok),
        '工程量估算：混凝土 <code>' + fx(g.volTot, 2) + ' m³</code>，底板钢筋 <code>≈ ' + fx(g.rebarKg, 1) + ' kg</code>'
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-settle"><h3>五、地基沉降计算（分层总和法 · 理正土层口径）</h3>');
    if (!st.enabled) {
      h.push('<div class="tbx-note-bar">当前已关闭沉降计算，可在左侧勾选「启用沉降计算」。</div>');
    } else {
      h.push('<div class="tbx-formula-box">' +
        eqStep("1. 基底附加压力 p₀ 与压缩层深度 zn", "GB 50007-2011 §5.3.5 ~ §5.3.8", [
          '准永久荷载：<code>Nq=' + fx(ld.NqUse, 1) + ' kN</code> → <code>pk,准永 = (Nq+Gk)/(B·L) = ' + fx(ld.pkQuasi, 1) + ' kPa</code>；自重应力（水位 -' + fx(st.waterDepth, 2) + 'm 以下按浮重度 <code>γ\'=γsat-10</code>）：<code>σc0=' + fx(ld.sigC0, 1) + ' kPa</code>',
          '净附加压力：<code>p₀ = max(0, pk,准永-σc0)×邻基(' + fx(st.adjFac, 2) + ') = <b>' + fx(st.p0Eff, 1) + ' kPa</b></code>',
          '计算深度控制：' + esc(st.znMethodNote) + ' → <b><code>zn = ' + fx(st.zn, 2) + ' m</code></b>'
        ]) +
        eqStep("2. 当量压缩模量、经验系数 ψs 与最终沉降量", "GB 50007-2011 表5.3.5 / §5.3.5-1", [
          '<code>ΣAᵢ = ' + fx(st.sumAi, 3) + ' m</code>，<code>Ēs = ΣAᵢ / Σ(Aᵢ/Eₛᵢ) = <b>' + fx(st.EsEq, 2) + ' MPa</b></code>，<code>p₀/fak = ' + fx(st.p0Eff / Math.max(ld.fak, 1), 3) + '</code>',
          '沉降经验系数：<code>ψs = <b>' + fx(st.psiS, 3) + '</b></code>（' + (p.psiSMode === "manual" ? "手动指定" : ("GB 50007 表5.3.5 双线性插值 = " + fx(st.psiSAuto, 3))) + '）',
          '最终沉降：<code>s = ψs · ΣΔs\'ᵢ = ' + fx(st.psiS, 3) + ' × ' + fx(st.sumSPrime, 2) + ' = <b>' + fx(st.sFinal, 2) + ' mm</b> ≤ [s]=' + fx(st.sAllow, 0) + ' mm</code> ' + badge(st.ok)
        ]) + '</div>');

      h.push('<div style="overflow-x:auto;margin-top:6px"><table class="tbx-tbl"><thead><tr>' +
        '<th>#</th><th>土层名称</th><th>类别</th><th>层顶~层底 (m)</th><th>h (m)</th><th>γ</th><th>γsat</th><th>Es (MPa)</th></tr></thead><tbody>' +
        st.layers.map(function (lay) {
          return '<tr><td>' + lay.idx + '</td><td>' + esc(lay.name) + '</td><td>' + esc(lay.typeLabel) + '</td><td>' + fx(lay.top, 2) + '~' + fx(lay.bot, 2) + '</td><td>' + fx(lay.h, 2) + '</td><td>' + fx(lay.gamma, 1) + '</td><td>' + fx(lay.gammaSat, 1) + '</td><td>' + fx(lay.Es, 1) + '</td></tr>';
        }).join("") + '</tbody></table></div>');

      h.push('<div style="overflow-x:auto;margin-top:6px"><table class="tbx-tbl"><thead><tr>' +
        '<th>分层</th><th>土层</th><th>zᵢ₋₁~zᵢ (m)</th><th>hᵢ (m)</th><th>Es</th><th>ᾱᵢ₋₁</th><th>ᾱᵢ</th><th>Aᵢ (m)</th><th>Δs\'ᵢ (mm)</th><th>σz/σc</th></tr></thead><tbody>' +
        st.rows.map(function (rw) {
          return '<tr><td>' + rw.no + '</td><td>' + esc(rw.layerName) + '</td><td>' + fx(rw.z0, 2) + '~' + fx(rw.z1, 2) + '</td><td>' + fx(rw.hi, 2) + '</td><td>' + fx(rw.Es, 1) + '</td>' +
            '<td>' + fx(rw.aBar0, 3) + '</td><td>' + fx(rw.aBar1, 3) + '</td><td>' + fx(rw.areaI, 3) + '</td><td>' + fx(rw.dSi, 2) + '</td><td>' + fx(rw.ratioZC, 2) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
    }
    h.push('</div>');

    h.push('<div class="tbx-sec" id="sec-sum"><h3>六、全部验算结论汇总</h3>' +
      '<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '">' +
      '<div class="tbx-con-head">' + (r.ok ? ("✔ 独立基础及地基沉降全部 " + r.checks.length + " 项验算通过（最大利用率 η=" + fx(maxEta, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div>' +
      '<div class="tbx-con-rebar">尺寸：<b>' + fx(g.B, 2) + '×' + fx(g.L, 2) + '×' + fx(g.H * 1000, 0) + 'mm</b> · 底筋 B向 <b>' + esc(fl.barB.text) + '</b> / L向 <b>' + esc(fl.barL.text) + '</b> · 沉降 s=<b>' + fx(st.sFinal, 1) + 'mm</b></div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  function renderFootingKpi(res) {
    var s = res.settlement, pr = res.sls.pr;
    return [
      { sec: "sec-bearing", label: "基底应力 pk/pmax", val: fx(pr.pk, 0) + " / " + fx(pr.pmax, 0), sub: "fa=" + fx(res.loads.fa, 0) + " kPa · 零区" + fx(pr.zeroStressPct, 1) + "%", ok: res.sls.okAvg && res.sls.okMax && res.sls.okZero },
      { sec: "sec-geom",    label: "基础尺寸 B×L×H", val: fx(res.geom.B, 1) + "×" + fx(res.geom.L, 1) + "×" + fx(res.geom.H, 2), sub: "长宽比 " + fx(res.geom.aspect, 2) + " · " + fx(res.geom.volTot, 2) + "m³", ok: res.sls.okAspect },
      { sec: "sec-punch",   label: "受冲切承载力", val: "η=" + fx(res.punch.rMax, 3), sub: "FlX=" + fx(res.punch.eff.FlX, 0) + " / FlY=" + fx(res.punch.eff.FlY, 0) + " kN", ok: res.punch.ok },
      { sec: "sec-punch",   label: "底板配筋 B / L", val: res.flex.barB.text, sub: "L向 " + res.flex.barL.text + " · ≈" + fx(res.geom.rebarKg, 0) + "kg", ok: res.flex.ok },
      { sec: "sec-settle",  label: "最终沉降量 s", val: s.enabled ? (fx(s.sFinal, 1) + " mm") : "关闭", sub: "限值 " + fx(s.sAllow, 0) + "mm · ψs=" + fx(s.psiS, 2) + " zn=" + fx(s.zn, 1) + "m", ok: s.ok }
    ];
  }

  var api = {
    CONC: CONC, REBAR: REBAR, SOIL_TYPES: SOIL_TYPES,
    defaultSoilLayers: defaultSoilLayers,
    defaultFootingParams: defaultFootingParams,
    solveBasePressure: solveBasePressure,
    boussinesqCornerAlpha: boussinesqCornerAlpha,
    avgAlphaCenter: avgAlphaCenter,
    lookupPsiS: lookupPsiS,
    normalizeSoilLayers: normalizeSoilLayers,
    calcSettlement: calcSettlement,
    calcFooting: calcFooting,
    renderFootingSVG: renderFootingSVG,
    renderFootingCalcHtml: renderFootingCalcHtml,
    renderFootingKpi: renderFootingKpi
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameFootingToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
