/* FrameLab 钢筋混凝土双向偏压柱 PMM 纤维截面引擎与承载力包络图渲染器
 * 依据：GB 50010-2010 / 2020《混凝土结构设计规范》§6.2.1, §6.2.15, §6.2.18, §9.3.1
 * 功能：
 *   1. 四边离散纵筋布置（角筋 + B边中部筋 + H边中部筋，支持自动生成与手动精细调整）
 *   2. 混凝土抛物线-矩形本构 + 钢筋弹塑性本构 24×24 纤维截面法精确积分
 *   3. N-Mx / N-My / N-Mα 三维承载力包络曲线与 N=Nd 等轴力 Mx-My 360° 封闭包络面
 *   4. 荷载点在包络面中的精确径向利用比 ηPMM + Bresler 规范折算核对
 *   5. 专业工程级 SVG 矢量图表（N-M 包络图、Mx-My 等轴力包络面、双向配筋与斜中和轴截面图）
 */
(function (global) {
  "use strict";

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // GB 50010-2010 表6.2.15 轴心受压构件稳定系数 φ（按 l0/b 线性插值）
  var PHI_COL_TBL = [
    [8, 1.00], [10, 0.98], [12, 0.95], [14, 0.92], [16, 0.87], [18, 0.81],
    [20, 0.75], [22, 0.70], [24, 0.65], [26, 0.60], [28, 0.56], [30, 0.52],
    [32, 0.48], [34, 0.44], [36, 0.40], [40, 0.34]
  ];
  function colAxialPhi(slenderMax) {
    var l = Math.max(0, slenderMax || 0);
    if (l <= PHI_COL_TBL[0][0]) { return 1.0; }
    for (var i = 1; i < PHI_COL_TBL.length; i++) {
      if (l <= PHI_COL_TBL[i][0]) {
        var x0 = PHI_COL_TBL[i - 1][0], y0 = PHI_COL_TBL[i - 1][1];
        var x1 = PHI_COL_TBL[i][0], y1 = PHI_COL_TBL[i][1];
        return y0 + (y1 - y0) * (l - x0) / (x1 - x0);
      }
    }
    return 0.30;
  }

  /* ==================== 1. 四边纵筋笼生成器 ==================== */

  function buildColRebarCage(cfg) {
    var b = cfg.b, h = cfg.h, c = cfg.c, dStir = cfg.dStir || 10;
    var cornerDia = clamp(cfg.cornerDia || cfg.barDia || 20, 12, 36);
    var sideDia = clamp(cfg.sideDia || cornerDia, 12, 36);
    var nx = clamp(Math.round(cfg.nx || 3), 2, 12); // B边(上下排)每侧总根数（含角筋）
    var ny = clamp(Math.round(cfg.ny || 3), 2, 12); // H边(左右排)每侧总根数（含角筋）
    var rb = cfg.rb || { tag: "C", fy: 360, fyp: 360, Es: 200000 };

    var aCorner = Math.PI * cornerDia * cornerDia / 4;
    var aSide = Math.PI * sideDia * sideDia / 4;
    var xeC = Math.max(10, b / 2 - c - dStir - cornerDia / 2);
    var yeC = Math.max(10, h / 2 - c - dStir - cornerDia / 2);
    var xeS = Math.max(10, b / 2 - c - dStir - sideDia / 2);
    var yeS = Math.max(10, h / 2 - c - dStir - sideDia / 2);

    var bars = [];
    // 4 根角筋
    bars.push({ x: -xeC, y:  yeC, d: cornerDia, area: aCorner, role: "corner" });
    bars.push({ x:  xeC, y:  yeC, d: cornerDia, area: aCorner, role: "corner" });
    bars.push({ x:  xeC, y: -yeC, d: cornerDia, area: aCorner, role: "corner" });
    bars.push({ x: -xeC, y: -yeC, d: cornerDia, area: aCorner, role: "corner" });

    // 上下边（B边，抗 Mx）中部纵筋
    for (var ix = 1; ix <= nx - 2; ix++) {
      var bx = -xeC + (2 * xeC) * ix / (nx - 1);
      bars.push({ x: bx, y:  yeS, d: sideDia, area: aSide, role: "xside" });
      bars.push({ x: bx, y: -yeS, d: sideDia, area: aSide, role: "xside" });
    }
    // 左右边（H边，抗 My）中部纵筋
    for (var iy = 1; iy <= ny - 2; iy++) {
      var by = -yeC + (2 * yeC) * iy / (ny - 1);
      bars.push({ x: -xeS, y: by, d: sideDia, area: aSide, role: "yside" });
      bars.push({ x:  xeS, y: by, d: sideDia, area: aSide, role: "yside" });
    }

    var nTotal = bars.length; // 2*(nx + ny - 2)
    var asSideX = 2 * aCorner + (nx - 2) * aSide;
    var asSideY = 2 * aCorner + (ny - 2) * aSide;
    var asTotal = 4 * aCorner + 2 * (nx - 2) * aSide + 2 * (ny - 2) * aSide;

    // 间距核对（GB 50010 §9.3.1：净距 >= max(50, d)，中距 <= 300mm）
    var ccx = (2 * xeC) / (nx - 1);
    var ccy = (2 * yeC) / (ny - 1);
    var dEffPair = Math.max(sideDia, 0.5 * (cornerDia + sideDia));
    var clearX = ccx - (nx === 2 ? cornerDia : dEffPair);
    var clearY = ccy - (ny === 2 ? cornerDia : dEffPair);
    var dMax = Math.max(cornerDia, sideDia);
    var snMin = Math.max(50, dMax);
    var clearOkX = clearX >= snMin - 1e-6;
    var clearOkY = clearY >= snMin - 1e-6;
    var maxSpOkX = ccx <= 300 + 1e-6;
    var maxSpOkY = ccy <= 300 + 1e-6;
    var layoutOk = clearOkX && clearOkY;

    var asDistX = c + dStir + 0.5 * (2 * aCorner * cornerDia + (nx - 2) * aSide * sideDia) / Math.max(asSideX, 1);
    var asDistY = c + dStir + 0.5 * (2 * aCorner * cornerDia + (ny - 2) * aSide * sideDia) / Math.max(asSideY, 1);

    var tag = rb.tag || "C";
    var midX = nx - 2, midY = ny - 2;
    var text, shortText;
    if (cornerDia === sideDia) {
      text = nTotal + tag + cornerDia + "（B边" + nx + "根 · H边" + ny + "根）";
      shortText = nTotal + tag + cornerDia + " (" + nx + "×" + ny + ")";
    } else {
      var parts = ["角4" + tag + cornerDia];
      if (midX > 0) { parts.push("B边" + midX + tag + sideDia); }
      if (midY > 0) { parts.push("H边" + midY + tag + sideDia); }
      text = parts.join(" + ");
      shortText = "4" + tag + cornerDia + (midX + midY > 0 ? ("+" + (2 * (midX + midY)) + tag + sideDia) : "");
    }

    return {
      bars: bars, nTotal: nTotal, nx: nx, ny: ny, midX: midX, midY: midY,
      cornerDia: cornerDia, sideDia: sideDia, dMax: dMax,
      asSideX: asSideX, asSideY: asSideY, asTotal: asTotal,
      asDistX: asDistX, asDistY: asDistY,
      ccx: ccx, ccy: ccy, clearX: clearX, clearY: clearY, snMin: snMin,
      clearOkX: clearOkX, clearOkY: clearOkY, maxSpOkX: maxSpOkX, maxSpOkY: maxSpOkY,
      layoutOk: layoutOk, maxSpOk: maxSpOkX && maxSpOkY,
      text: text, shortText: shortText
    };
  }

  /* ==================== 1B. 圆形柱环向纵筋笼生成器（1.7） ==================== */

  function buildCircularColRebarCage(cfg) {
    var dSec = Math.max(200, Number(cfg.d || cfg.b || cfg.h || 500));
    var c = (cfg.c != null && cfg.c >= 15) ? Number(cfg.c) : 25;
    var dStir = Number(cfg.dStir || 10);
    var barDia = clamp(cfg.barDia || cfg.cornerDia || 20, 12, 36);
    var nBars = clamp(Math.round(cfg.nBars || 8), 6, 36);
    var rb = cfg.rb || { tag: "C", fy: 360, fyp: 360, Es: 200000 };

    var aBar = Math.PI * barDia * barDia / 4;
    var rBar = Math.max(10, dSec / 2 - c - dStir - barDia / 2);
    var bars = [];
    for (var i = 0; i < nBars; i++) {
      var ang = (2 * Math.PI * i) / nBars;
      bars.push({ x: rBar * Math.cos(ang), y: rBar * Math.sin(ang), d: barDia, area: aBar, role: "ring" });
    }
    var asTotal = nBars * aBar;
    var chordCc = 2 * rBar * Math.sin(Math.PI / nBars);
    var clear = chordCc - barDia;
    var snMin = Math.max(50, barDia);
    var clearOk = clear >= snMin - 1e-6;
    var maxSpOk = chordCc <= 300 + 1e-6;
    var asDist = c + dStir + barDia / 2;
    var tag = rb.tag || "C";
    return {
      shape: "circle", d: dSec, b: dSec, h: dSec, rBar: rBar,
      bars: bars, nTotal: nBars, nBars: nBars, nx: nBars, ny: 0, midX: 0, midY: 0,
      cornerDia: barDia, sideDia: barDia, barDia: barDia, dMax: barDia,
      asSideX: asTotal * 0.5, asSideY: asTotal * 0.5, asTotal: asTotal,
      asDistX: asDist, asDistY: asDist,
      ccx: chordCc, ccy: chordCc, clearX: clear, clearY: clear, snMin: snMin,
      clearOkX: clearOk, clearOkY: clearOk, maxSpOkX: maxSpOk, maxSpOkY: maxSpOk,
      layoutOk: clearOk, maxSpOk: maxSpOk,
      text: nBars + tag + barDia + "（环向均布 Ø" + Math.round(dSec) + "）",
      shortText: nBars + tag + barDia + " (环)"
    };
  }

  /* ==================== 2. GB 50010 纤维截面核心求解器 ==================== */

  // 缓存混凝土纤维坐标网格（同尺寸截面反复选筋时零重复分配）
  var _fiberGridCache = Object.create(null);
  var _fiberGridCacheCount = 0;
  function getCachedFiberGrid(b, h, N, shape) {
    var isCirc = (shape === "circle");
    var key = (isCirc ? "C|" : "R|") + Math.round(b * 10) + "|" + Math.round(h * 10) + "|" + N;
    var hit = _fiberGridCache[key];
    if (hit) { return hit; }
    var fibers, dA, nFib;
    if (isCirc) {
      var dSec = Math.max(b, h);
      var r = dSec / 2;
      var Nc = Math.max(N, 18);
      var step = dSec / Nc;
      var pts = [];
      var r2 = r * r;
      for (var ci = 0; ci < Nc; ci++) {
        var cx = -r + (ci + 0.5) * step;
        for (var cj = 0; cj < Nc; cj++) {
          var cy = -r + (cj + 0.5) * step;
          if (cx * cx + cy * cy <= r2 + 1e-9) { pts.push(cx, cy); }
        }
      }
      nFib = pts.length / 2;
      fibers = new Float64Array(pts);
      // 精确归一化纤维微元面积，确保 ΣdA === π·d²/4
      dA = (Math.PI * r2) / Math.max(nFib, 1);
    } else {
      var dx = b / N, dy = h / N;
      dA = dx * dy;
      fibers = new Float64Array(N * N * 2);
      var ptr = 0;
      for (var i = 0; i < N; i++) {
        var x = -b / 2 + (i + 0.5) * dx;
        for (var j = 0; j < N; j++) {
          var y = -h / 2 + (j + 0.5) * dy;
          fibers[ptr++] = x;
          fibers[ptr++] = y;
        }
      }
      nFib = N * N;
    }
    var entry = { fibers: fibers, dA: dA, nFib: nFib };
    if (_fiberGridCacheCount >= 64) { _fiberGridCache = Object.create(null); _fiberGridCacheCount = 0; }
    _fiberGridCache[key] = entry;
    _fiberGridCacheCount++;
    return entry;
  }

  function makeFiberSection(b, h, cc, rb, cage, gridN) {
    var isCirc = !!(cage && cage.shape === "circle");
    var dSec = isCirc ? (cage.d || Math.max(b, h)) : 0;
    var N = gridN || 22;
    var fg = getCachedFiberGrid(isCirc ? dSec : b, isCirc ? dSec : h, N, isCirc ? "circle" : "rect");
    var fcu = cc.fcu || 35;
    var eps0 = Math.max(0.002, 0.002 + 0.5 * (fcu - 50) * 1e-5);
    var epsCu = Math.min(0.0033, 0.0033 - (fcu - 50) * 1e-5);
    var nExp = Math.min(2.0, 2.0 - (fcu - 50) / 60);
    return {
      shape: isCirc ? "circle" : "rect",
      d: isCirc ? dSec : 0,
      b: isCirc ? dSec : b,
      h: isCirc ? dSec : h,
      A: isCirc ? (Math.PI * dSec * dSec / 4) : (b * h),
      fc: cc.fc, fcu: fcu,
      eps0: eps0, epsCu: epsCu, nExp: nExp, isQuad: Math.abs(nExp - 2.0) < 1e-12,
      fy: rb.fy, fyp: rb.fyp, Es: rb.Es,
      dA: fg.dA, nFib: fg.nFib, fibers: fg.fibers,
      bars: cage.bars, asTotal: cage.asTotal
    };
  }

  function concStress(eps, sec) {
    if (eps <= 0) { return 0; }
    if (eps >= sec.eps0) { return sec.fc; }
    var r = 1 - eps / sec.eps0;
    return sec.fc * (1 - (sec.isQuad ? (r * r) : Math.pow(r, sec.nExp)));
  }

  // 在给定中性轴法向角 theta（0=纯Mx受弯，PI/2=纯My受弯）与单调参数 u∈[0,1] 下积分 (N, Mx, My)
  // u=0: 全截面均匀受压 ε=ε0；u=0.20: 中性轴恰在最远受拉边缘；u=0.20..0.88: 常规压弯 εtop=εcu；u=0.88..1.0: 全受拉至纯拉
  function evalFiberState(sec, theta, u) {
    var st = Math.sin(theta), ct = Math.cos(theta);
    var sMax = (sec.shape === "circle") ? (0.5 * sec.d) : (0.5 * sec.b * Math.abs(st) + 0.5 * sec.h * Math.abs(ct));
    var D = 2 * sMax;
    var epsTop, epsBot;

    if (u <= 0.20) {
      var t1 = u / 0.20; // 0 -> 1
      epsBot = sec.eps0 * (1 - t1);
      epsTop = sec.eps0 + (sec.epsCu - sec.eps0) * t1;
    } else if (u <= 0.88) {
      var t2 = (u - 0.20) / 0.68; // 0 -> 1
      // 非线性映射使大偏压与界限破坏区采样更密
      var cRatio = Math.pow(0.015, t2); // 1.0 -> 0.015
      var cNa = cRatio * D;
      epsTop = sec.epsCu;
      epsBot = sec.epsCu * (1 - D / cNa);
    } else {
      var t3 = (u - 0.88) / 0.12; // 0 -> 1
      var cNaMin = 0.015 * D;
      var epsBot0 = Math.max(-0.015, sec.epsCu * (1 - D / cNaMin));
      epsTop = sec.epsCu * (1 - t3) + (-0.010) * t3;
      epsBot = epsBot0 * (1 - t3) + (-0.010) * t3;
    }

    var slope = (epsTop - epsBot) / Math.max(D, 1e-6);
    var epsMid = 0.5 * (epsTop + epsBot);

    var N_N = 0, Mx_Nmm = 0, My_Nmm = 0;
    var fib = sec.fibers, nF = sec.nFib, dA = sec.dA;
    for (var i = 0; i < nF; i++) {
      var x = fib[2 * i], y = fib[2 * i + 1];
      var s = x * st + y * ct;
      var eps = epsMid + slope * s;
      if (eps > 0) {
        var sigC = concStress(eps, sec);
        var fC = sigC * dA;
        N_N += fC;
        Mx_Nmm += fC * y;
        My_Nmm += fC * x;
      }
    }

    var bars = sec.bars, Es = sec.Es, fy = sec.fy, fyp = sec.fyp;
    for (var k = 0; k < bars.length; k++) {
      var bar = bars[k];
      var sb = bar.x * st + bar.y * ct;
      var eb = epsMid + slope * sb;
      var sigS = clamp(Es * eb, -fy, fyp);
      var sigCsub = eb > 0 ? concStress(eb, sec) : 0;
      var fS = (sigS - sigCsub) * bar.area;
      N_N += fS;
      Mx_Nmm += fS * bar.y;
      My_Nmm += fS * bar.x;
    }

    // 中性轴偏移量 sNa（满足 epsMid + slope*sNa = 0）
    var sNa = Math.abs(slope) > 1e-12 ? (-epsMid / slope) : -1e9;
    var cNaEff = sMax - sNa;
    return {
      N: N_N / 1000,          // kN
      Mx: Mx_Nmm / 1e6,       // kN·m
      My: My_Nmm / 1e6,       // kN·m
      M: Math.hypot(Mx_Nmm, My_Nmm) / 1e6,
      sNa: sNa, cNa: cNaEff, sMax: sMax, D: D,
      epsTop: epsTop, epsBot: epsBot, theta: theta, u: u
    };
  }

  // 在给定角度 theta 下，通过严格单调二分求 N(u) = Ntarget 的极限状态
  function solveAtAxial(sec, theta, Ntarget) {
    var s0 = evalFiberState(sec, theta, 0);
    if (Ntarget >= s0.N) { return s0; }
    var s1 = evalFiberState(sec, theta, 1);
    if (Ntarget <= s1.N) { return s1; }
    var lo = 0, hi = 1, mid = 0.5, sm = null;
    for (var it = 0; it < 28; it++) {
      mid = 0.5 * (lo + hi);
      sm = evalFiberState(sec, theta, mid);
      if (Math.abs(sm.N - Ntarget) < 0.05) { break; }
      if (sm.N > Ntarget) { lo = mid; }
      else { hi = mid; }
    }
    return sm;
  }

  // 生成给定角度 theta 下的完整 N-M 承载力包络曲线（含规范轴压上限 NuCap 裁剪）
  function buildNMCurve(sec, theta, NuCap, alphaProj, nPts) {
    var steps = nPts || 44;
    var pts = [];
    var balPt = null;
    var maxM = -1;
    for (var i = 0; i <= steps; i++) {
      var u = i / steps;
      var st = evalFiberState(sec, theta, u);
      var mVal = alphaProj != null
        ? Math.max(0, st.Mx * Math.cos(alphaProj) + st.My * Math.sin(alphaProj))
        : st.M;
      var nVal = st.N;
      if (mVal > maxM) { maxM = mVal; balPt = { N: nVal, M: mVal, cNa: st.cNa, u: u }; }
      pts.push({ N: nVal, M: mVal, Mx: st.Mx, My: st.My, rawN: nVal, u: u });
    }
    // 规范轴压承载力上限平台裁剪（GB 50010 §6.2.15：N <= 0.9*φ*(fc*A + fy'*As)）
    var capped = [];
    if (NuCap != null && NuCap < pts[0].N) {
      var capSt = solveAtAxial(sec, theta, NuCap);
      var mCap = alphaProj != null
        ? Math.max(0, capSt.Mx * Math.cos(alphaProj) + capSt.My * Math.sin(alphaProj))
        : capSt.M;
      capped.push({ N: NuCap, M: 0, Mx: 0, My: 0 });
      capped.push({ N: NuCap, M: mCap, Mx: capSt.Mx, My: capSt.My });
      for (var j = 0; j < pts.length; j++) {
        if (pts[j].N < NuCap - 1e-3) { capped.push(pts[j]); }
      }
    } else {
      capped = pts;
    }
    return {
      pts: capped, rawPts: pts,
      NuRaw: pts[0].N, NuCap: NuCap != null ? Math.min(NuCap, pts[0].N) : pts[0].N,
      NtMax: pts[pts.length - 1].N,
      balanced: balPt,
      Mu0: solveAtAxial(sec, theta, 0).M
    };
  }

  /* ==================== 3. 完整三维 PMM 包络与荷载点评估 ==================== */

  function analyzeColumnPMM(opts) {
    var b = opts.b, h = opts.h, cc = opts.cc, rb = opts.rb, cage = opts.cage;
    var Nd = opts.Nd || 0;
    var Mxd = Math.abs(opts.Mxd || 0);
    var Myd = Math.abs(opts.Myd || 0);
    var phiStab = opts.phiStab != null ? opts.phiStab : 1.0;

    var sec = makeFiberSection(b, h, cc, rb, cage, opts.gridN || 22);
    // GB 50010 §6.2.15 轴压承载力上限
    var NuRaw = (cc.fc * (b * h - cage.asTotal) + rb.fyp * cage.asTotal) / 1000;
    var NuMax = 0.9 * phiStab * NuRaw;
    var NtMax = -(rb.fy * cage.asTotal) / 1000;

    var Mres = Math.hypot(Mxd, Myd);
    var alphaLoad = Mres > 1e-6 ? Math.atan2(Myd, Mxd) : 0; // 荷载弯矩方位角（0=纯Mx，PI/2=纯My）
    var skipContour = !!(opts.skipContour || (opts.fastOnly && !opts.needContour));
    var etaOnly = !!opts.etaOnly;

    var nQ1 = 12; // 每象限 12 段 => 全周 48 段
    var q1 = null;
    var nTargetContour = clamp(Nd, NtMax + 1, NuRaw - 1);
    var axialOutOfRange = (Nd > NuMax + 1e-3) || (Nd < NtMax - 1e-3);

    var st0 = null, st90 = null, MuxAtNd = 0, MuyAtNd = 0;
    if (!skipContour) {
      // 1) 在给定轴力 Nd 下求解第一象限 Mx-My 轮廓并对称展开为 360° 封闭包络面
      q1 = [];
      for (var k = 0; k <= nQ1; k++) {
        var th = (Math.PI / 2) * (k / nQ1);
        var stK = solveAtAxial(sec, th, nTargetContour);
        q1.push({ theta: th, Mx: Math.max(0, stK.Mx), My: Math.max(0, stK.My), state: stK });
      }
      st0 = q1[0].state;
      st90 = q1[nQ1].state;
      MuxAtNd = q1[0].Mx;
      MuyAtNd = q1[nQ1].My;
    } else {
      // 极速路径：跳过 13 点象限轮廓，仅求所需主轴极限承载力
      if (!etaOnly || Mxd > 1e-6 || Mres <= 1e-6) {
        st0 = solveAtAxial(sec, 0, nTargetContour);
        MuxAtNd = Math.max(0, st0.Mx);
      }
      if (!etaOnly || Myd > 1e-6) {
        st90 = solveAtAxial(sec, Math.PI / 2, nTargetContour);
        MuyAtNd = Math.max(0, st90.My);
      }
    }

    // 2) 精确反演荷载方位角 alphaLoad 对应的中性轴角 thetaLoad（使 atan2(My, Mx) == alphaLoad）
    var thetaLoad = alphaLoad;
    var capAtLoad = null;
    if (Mres <= 1e-6 || Myd <= 1e-6) {
      thetaLoad = 0;
      capAtLoad = st0 || solveAtAxial(sec, 0, nTargetContour);
    } else if (Mxd <= 1e-6) {
      thetaLoad = Math.PI / 2;
      capAtLoad = st90 || solveAtAxial(sec, Math.PI / 2, nTargetContour);
    } else {
      var tLo = 0, tHi = Math.PI / 2;
      var maxAngIt = etaOnly ? 14 : 20;
      var angTol = etaOnly ? 3e-3 : 1e-3;
      for (var itA = 0; itA < maxAngIt; itA++) {
        var tMid = 0.5 * (tLo + tHi);
        var stA = solveAtAxial(sec, tMid, nTargetContour);
        var aMid = Math.atan2(Math.max(0, stA.My), Math.max(0, stA.Mx));
        capAtLoad = stA;
        thetaLoad = tMid;
        if (Math.abs(aMid - alphaLoad) < angTol) { break; }
        if (aMid < alphaLoad) { tLo = tMid; }
        else { tHi = tMid; }
      }
    }

    var McapX = capAtLoad ? Math.max(0, capAtLoad.Mx) : MuxAtNd;
    var McapY = capAtLoad ? Math.max(0, capAtLoad.My) : MuyAtNd;
    var McapRes = Math.hypot(McapX, McapY);

    // 若 Nd 超出轴压上限 NuMax，则包络面截断收缩，利用比由轴力比与弯矩比共同控制
    var etaAxial = Nd >= 0 ? (Nd / Math.max(NuMax, 1)) : (Nd / Math.min(NtMax, -1));
    var etaMoment = Mres > 1e-6 ? (McapRes > 1e-4 ? (Mres / McapRes) : 9.99) : 0;
    var etaPMM = axialOutOfRange ? Math.max(etaAxial, etaMoment, 1.01) : Math.max(etaAxial > 1 ? etaAxial : 0, etaMoment);
    if (Mres <= 1e-6) { etaPMM = etaAxial; }
    var pmmOk = !axialOutOfRange && (etaPMM <= 1.0 + 1e-4);

    // 3) 展开完整 360° Mx-My 封闭轮廓点（仅非 skipContour 时生成，展示图表时按需懒计算）
    var contour = null;
    if (q1) {
      contour = [];
      for (var c1 = 0; c1 <= nQ1; c1++) { contour.push({ Mx:  q1[c1].Mx, My:  q1[c1].My }); }
      for (var c2 = nQ1 - 1; c2 >= 0; c2--) { contour.push({ Mx: -q1[c2].Mx, My:  q1[c2].My }); }
      for (var c3 = 1; c3 <= nQ1; c3++) { contour.push({ Mx: -q1[c3].Mx, My: -q1[c3].My }); }
      for (var c4 = nQ1 - 1; c4 >= 0; c4--) { contour.push({ Mx:  q1[c4].Mx, My: -q1[c4].My }); }
    }

    // 4) Bresler 规范近似折算对比（GB 50010 §6.2.18 / 承载力相关指数 α ≈ 1.15~1.5）
    var alphaBres = clamp(1.0 + 0.5 * clamp(Nd / Math.max(NuMax, 1), 0, 1), 1.15, 1.50);
    var breslerRatio = (MuxAtNd > 1e-3 && MuyAtNd > 1e-3)
      ? Math.pow(Math.pow(Mxd / MuxAtNd, alphaBres) + Math.pow(Myd / MuyAtNd, alphaBres), 1 / alphaBres)
      : etaMoment;

    // 5) 三条主 N-M 承载力包络曲线（仅在需要展示图表或完整分析时构建）
    var nmX = null, nmY = null, nmAlpha = null;
    if (!opts.fastOnly) {
      nmX = buildNMCurve(sec, 0, NuMax, 0, 44);
      nmY = buildNMCurve(sec, Math.PI / 2, NuMax, Math.PI / 2, 44);
      nmAlpha = (Mxd > 1e-3 && Myd > 1e-3)
        ? buildNMCurve(sec, thetaLoad, NuMax, alphaLoad, 44)
        : (Myd > Mxd ? nmY : nmX);
    }

    return {
      NuRaw: NuRaw, NuMax: NuMax, NtMax: NtMax, phiStab: phiStab,
      Nd: Nd, Mxd: Mxd, Myd: Myd, Mres: Mres,
      alphaDeg: alphaLoad * 180 / Math.PI,
      thetaDeg: thetaLoad * 180 / Math.PI,
      MuxAtNd: MuxAtNd, MuyAtNd: MuyAtNd,
      McapX: McapX, McapY: McapY, McapRes: McapRes,
      etaAxial: etaAxial, etaMoment: etaMoment, etaPMM: etaPMM,
      safetyFactor: etaPMM > 1e-4 ? (1 / etaPMM) : 99.9,
      breslerAlpha: alphaBres, breslerRatio: breslerRatio,
      axialOutOfRange: axialOutOfRange, ok: pmmOk,
      loadState: capAtLoad,
      contour: contour, nmX: nmX, nmY: nmY, nmAlpha: nmAlpha
    };
  }

  /* ==================== 4. 专业 SVG 矢量包络图与双向截面图 ==================== */

  function niceStep(maxVal, ticks) {
    if (!isFinite(maxVal) || maxVal <= 0) { return 10; }
    var raw = maxVal / Math.max(ticks || 4, 1);
    var p = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var f = raw / p;
    var nf = f <= 1.2 ? 1 : (f <= 2.2 ? 2 : (f <= 5.5 ? 5 : 10));
    return nf * p;
  }

  // 懒加载补全 360° 轮廓与 3 条 N-M 曲线（全楼批量设计跳过曲线，仅在打开某柱计算书/图表时即时补全）
  function ensureCurves(res) {
    if (!res || !res.pmm) { return res && res.pmm; }
    var p = res.pmm;
    if (p.nmX && p.nmY && p.nmAlpha && p.contour) { return p; }
    if (!res.geom || !res.cc || !res.rb || !res.rebar || !res.rebar.cage) { return p; }
    var full = analyzeColumnPMM({
      b: res.geom.b, h: res.geom.h, cc: res.cc, rb: res.rb, cage: res.rebar.cage,
      Nd: p.Nd, Mxd: p.Mxd, Myd: p.Myd, phiStab: p.phiStab != null ? p.phiStab : 1.0,
      fastOnly: false, skipContour: false, gridN: 22
    });
    p.contour = full.contour;
    p.nmX = full.nmX;
    p.nmY = full.nmY;
    p.nmAlpha = full.nmAlpha;
    if (full.loadState) { p.loadState = full.loadState; }
    return p;
  }

  // 图 A：压力-弯矩 N-M 承载力包络图（展示 N-Mx, N-My, N-Mα，轴压比限值线，界限点与荷载点）
  function drawColPMCurveSVG(res, pal, opts) {
    ensureCurves(res);
    var pmm = res.pmm, ax = res.axial;
    var compact = opts && opts.compact;
    var W = compact ? 320 : 350, H = compact ? 205 : 230;
    var pL = 44, pR = 14, pT = 26, pB = 30;
    var pw = W - pL - pR, ph = H - pT - pB;

    var cX = pmm.nmX, cY = pmm.nmY, cA = pmm.nmAlpha;
    var mMaxData = Math.max(
      pmm.Mres * 1.15,
      cX.balanced ? cX.balanced.M : 10,
      cY.balanced ? cY.balanced.M : 10,
      cA.balanced ? cA.balanced.M : 10,
      10
    );
    var nTopData = Math.max(pmm.NuRaw * 1.06, pmm.Nd * 1.12, 100);
    var nBotData = Math.min(pmm.NtMax * 1.15, pmm.Nd * 1.12, -50);

    var mStep = niceStep(mMaxData, 4);
    var mAxisMax = Math.ceil(mMaxData / mStep) * mStep;
    var nSpan = nTopData - nBotData;
    var nStep = niceStep(nSpan, 5);
    var nAxisTop = Math.ceil(nTopData / nStep) * nStep;
    var nAxisBot = Math.floor(nBotData / nStep) * nStep;

    function sx(m) { return pL + clamp(m / mAxisMax, 0, 1.05) * pw; }
    function sy(n) { return pT + (nAxisTop - n) / Math.max(nAxisTop - nAxisBot, 1) * ph; }

    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect width="100%" height="100%" fill="' + pal.bg + '"/>';

    // 标题
    s += '<text x="10" y="15" fill="' + pal.text + '" font-size="9.8" font-weight="700">压力-弯矩承载力包络图 (N-M)</text>';
    var isBiax = (pmm.Mxd > 1e-3 && pmm.Myd > 1e-3);
    s += '<text x="' + (W - 8) + '" y="15" text-anchor="end" fill="' + (pmm.ok ? pal.ok : pal.fail) + '" font-size="9.5" font-weight="700">ηPMM=' + fx(pmm.etaPMM, 3) + (pmm.ok ? " ✔" : " ✘") + '</text>';

    // 网格与坐标轴刻度
    for (var mv = 0; mv <= mAxisMax + 1e-6; mv += mStep) {
      var gx = sx(mv);
      s += '<line x1="' + gx.toFixed(1) + '" y1="' + pT + '" x2="' + gx.toFixed(1) + '" y2="' + (pT + ph) + '" stroke="' + pal.grid + '" stroke-width="0.9"/>';
      s += '<text x="' + gx.toFixed(1) + '" y="' + (pT + ph + 11) + '" text-anchor="middle" fill="' + pal.muted + '" font-size="8.2">' + Math.round(mv) + '</text>';
    }
    for (var nv = nAxisBot; nv <= nAxisTop + 1e-6; nv += nStep) {
      var gy = sy(nv);
      if (gy < pT - 1 || gy > pT + ph + 1) { continue; }
      var isZero = Math.abs(nv) < 1e-6;
      s += '<line x1="' + pL + '" y1="' + gy.toFixed(1) + '" x2="' + (pL + pw) + '" y2="' + gy.toFixed(1) + '" stroke="' + (isZero ? pal.dim : pal.grid) + '" stroke-width="' + (isZero ? 1.1 : 0.9) + '"/>';
      s += '<text x="' + (pL - 5) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" fill="' + pal.muted + '" font-size="8.2">' + Math.round(nv) + '</text>';
    }
    // 坐标框
    s += '<line x1="' + pL + '" y1="' + pT + '" x2="' + pL + '" y2="' + (pT + ph) + '" stroke="' + pal.dim + '" stroke-width="1.2"/>';
    s += '<line x1="' + pL + '" y1="' + (pT + ph) + '" x2="' + (pL + pw) + '" y2="' + (pT + ph) + '" stroke="' + pal.dim + '" stroke-width="1.2"/>';
    s += '<text x="' + (pL + pw) + '" y="' + (H - 5) + '" text-anchor="end" fill="' + pal.muted + '" font-size="8.5">弯矩 M (kN·m)</text>';
    s += '<text x="' + (pL + 4) + '" y="' + (pT + 9) + '" fill="' + pal.muted + '" font-size="8.3">N (kN)</text>';

    function polyStr(pts) {
      return pts.map(function (pt) { return sx(pt.M).toFixed(1) + "," + sy(pt.N).toFixed(1); }).join(" ");
    }

    // 1) 主作用包络面淡色填充（斜向 Mα 或主轴）
    var fillPts = polyStr(cA.pts) + " " + sx(0).toFixed(1) + "," + sy(cA.NtMax).toFixed(1) + " " + sx(0).toFixed(1) + "," + sy(cA.NuCap).toFixed(1);
    s += '<polygon points="' + fillPts + '" fill="' + pal.momentFill + '"/>';

    // 2) N-Mx 曲线（蓝）与 N-My 曲线（绿虚线）
    s += '<polyline points="' + polyStr(cX.pts) + '" fill="none" stroke="' + pal.momentStroke + '" stroke-width="' + (isBiax ? "1.3" : "2.0") + '" stroke-dasharray="' + (isBiax ? "4,2" : "none") + '"/>';
    s += '<polyline points="' + polyStr(cY.pts) + '" fill="none" stroke="' + pal.rebarComp + '" stroke-width="1.3" stroke-dasharray="3,2"/>';

    // 3) 当前荷载方位角 α 的 N-Mα 实际包络曲线（琥珀高亮实线）
    if (isBiax) {
      s += '<polyline points="' + polyStr(cA.pts) + '" fill="none" stroke="' + pal.accent + '" stroke-width="2.1"/>';
    }

    // 4) 规范轴压比限值线 Nlim = μlim * fc * A
    var nLimVal = ax.muLim * res.cc.fc * res.geom.A / 1000;
    if (nLimVal < nAxisTop && nLimVal > nAxisBot) {
      var yLim = sy(nLimVal);
      s += '<line x1="' + pL + '" y1="' + yLim.toFixed(1) + '" x2="' + (pL + pw) + '" y2="' + yLim.toFixed(1) + '" stroke="' + pal.neutral + '" stroke-width="1" stroke-dasharray="5,3"/>';
      s += '<text x="' + (pL + pw - 2) + '" y="' + (yLim - 3).toFixed(1) + '" text-anchor="end" fill="' + pal.neutral + '" font-size="8.0">轴压比限值 ' + Math.round(nLimVal) + 'kN</text>';
    }

    // 5) 界限破坏点标注
    if (cA.balanced) {
      var bx = sx(cA.balanced.M), by = sy(cA.balanced.N);
      s += '<circle cx="' + bx.toFixed(1) + '" cy="' + by.toFixed(1) + '" r="2.6" fill="' + pal.accent + '"/>';
    }

    // 6) 当前荷载水平线（从 N 轴连到包络交点 Mcap）与荷载点 (M*, N)
    var lx = sx(pmm.Mres), ly = sy(pmm.Nd);
    var cxCap = sx(pmm.McapRes);
    if (!pmm.axialOutOfRange) {
      s += '<line x1="' + pL + '" y1="' + ly.toFixed(1) + '" x2="' + cxCap.toFixed(1) + '" y2="' + ly.toFixed(1) + '" stroke="' + (pmm.ok ? pal.ok : pal.fail) + '" stroke-width="1" stroke-dasharray="2,2" opacity="0.75"/>';
      s += '<circle cx="' + cxCap.toFixed(1) + '" cy="' + ly.toFixed(1) + '" r="2.8" fill="none" stroke="' + pal.accent + '" stroke-width="1.3"/>';
    }
    var ptCol = pmm.ok ? pal.ok : pal.fail;
    s += '<circle cx="' + lx.toFixed(1) + '" cy="' + ly.toFixed(1) + '" r="6.5" fill="' + ptCol + '" fill-opacity="0.22"/>';
    s += '<circle cx="' + lx.toFixed(1) + '" cy="' + ly.toFixed(1) + '" r="3.6" fill="' + ptCol + '" stroke="#fff" stroke-width="1.2"/>';

    var labX = lx > pL + pw * 0.56 ? (lx - 8) : (lx + 8);
    var labAnchor = lx > pL + pw * 0.56 ? "end" : "start";
    var labY = ly < pT + 26 ? (ly + 14) : (ly - 7);
    s += '<text x="' + labX.toFixed(1) + '" y="' + labY.toFixed(1) + '" text-anchor="' + labAnchor + '" fill="' + ptCol + '" font-size="8.8" font-weight="700">荷载(' + fx(pmm.Mres, 0) + ', ' + fx(pmm.Nd, 0) + ')</text>';

    // 底部图例
    var legY = H - 5;
    s += '<line x1="10" y1="' + (legY - 3) + '" x2="22" y2="' + (legY - 3) + '" stroke="' + pal.momentStroke + '" stroke-width="1.7"/>';
    s += '<text x="25" y="' + legY + '" fill="' + pal.muted + '" font-size="8.2">N-Mx</text>';
    s += '<line x1="56" y1="' + (legY - 3) + '" x2="68" y2="' + (legY - 3) + '" stroke="' + pal.rebarComp + '" stroke-width="1.5" stroke-dasharray="3,2"/>';
    s += '<text x="71" y="' + legY + '" fill="' + pal.muted + '" font-size="8.2">N-My</text>';
    if (isBiax) {
      s += '<line x1="102" y1="' + (legY - 3) + '" x2="114" y2="' + (legY - 3) + '" stroke="' + pal.accent + '" stroke-width="2"/>';
      s += '<text x="117" y="' + legY + '" fill="' + pal.accent + '" font-size="8.2" font-weight="600">N-Mα(' + fx(pmm.alphaDeg, 0) + '°)</text>';
    }
    s += '</svg>';
    return s;
  }

  // 图 B：N = Nd 等轴力水平切片上的 Mx-My 360° 双向弯矩包络面
  function drawColMxMyContourSVG(res, pal, opts) {
    ensureCurves(res);
    var pmm = res.pmm;
    var compact = opts && opts.compact;
    var W = compact ? 320 : 350, H = compact ? 205 : 230;
    var cx = W * 0.5, cy = H * 0.52;
    var radPx = Math.min(W * 0.36, H * 0.36);

    var mLim = Math.max(pmm.MuxAtNd, pmm.MuyAtNd, pmm.Mxd * 1.15, pmm.Myd * 1.15, 20);
    var mStep = niceStep(mLim, 2);
    var axisMax = Math.ceil(mLim / mStep) * mStep;
    var sc = radPx / axisMax;

    function sx(mx) { return cx + mx * sc; }
    function sy(my) { return cy - my * sc; }

    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect width="100%" height="100%" fill="' + pal.bg + '"/>';

    s += '<text x="10" y="15" fill="' + pal.text + '" font-size="9.8" font-weight="700">双向弯矩包络面 (N=' + fx(pmm.Nd, 0) + ' kN 切片)</text>';
    s += '<text x="' + (W - 8) + '" y="15" text-anchor="end" fill="' + (pmm.ok ? pal.ok : pal.fail) + '" font-size="9.3" font-weight="700">' + (pmm.ok ? "荷载位于包络内 ✔" : "荷载超出包络 ✘") + '</text>';

    // 同心刻度参考框/网格
    for (var rv = mStep; rv <= axisMax + 1e-6; rv += mStep) {
      var rP = rv * sc;
      s += '<circle cx="' + cx + '" cy="' + cy + '" r="' + rP.toFixed(1) + '" fill="none" stroke="' + pal.grid + '" stroke-width="0.9"/>';
      s += '<text x="' + (cx + rP + 2).toFixed(1) + '" y="' + (cy + 10) + '" fill="' + pal.muted + '" font-size="7.8">' + Math.round(rv) + '</text>';
    }
    // 十字主轴
    s += '<line x1="' + (cx - radPx - 14) + '" y1="' + cy + '" x2="' + (cx + radPx + 14) + '" y2="' + cy + '" stroke="' + pal.dim + '" stroke-width="1.1"/>';
    s += '<line x1="' + cx + '" y1="' + (cy - radPx - 10) + '" x2="' + cx + '" y2="' + (cy + radPx + 10) + '" stroke="' + pal.dim + '" stroke-width="1.1"/>';
    s += '<text x="' + (cx + radPx + 16) + '" y="' + (cy + 3) + '" fill="' + pal.momentStroke + '" font-size="8.8" font-weight="700">Mx</text>';
    s += '<text x="' + (cx + 5) + '" y="' + (cy - radPx - 5) + '" fill="' + pal.rebarComp + '" font-size="8.8" font-weight="700">My</text>';

    // 360° 封闭包络面多边形
    var pts = pmm.contour.map(function (pt) { return sx(pt.Mx).toFixed(1) + "," + sy(pt.My).toFixed(1); }).join(" ");
    var envCol = pmm.axialOutOfRange ? pal.fail : pal.accent;
    s += '<polygon points="' + pts + '" fill="' + (pmm.axialOutOfRange ? "rgba(248,113,113,0.12)" : pal.momentFill) + '" stroke="' + envCol + '" stroke-width="2" ' + (pmm.axialOutOfRange ? 'stroke-dasharray="5,3"' : '') + '/>';

    // 主轴承载力特征点 (Mux, 0) & (0, Muy)
    s += '<circle cx="' + sx(pmm.MuxAtNd).toFixed(1) + '" cy="' + cy + '" r="2.7" fill="' + pal.momentStroke + '"/>';
    s += '<circle cx="' + cx + '" cy="' + sy(pmm.MuyAtNd).toFixed(1) + '" r="2.7" fill="' + pal.rebarComp + '"/>';
    s += '<text x="' + (sx(pmm.MuxAtNd) + 4).toFixed(1) + '" y="' + (cy - 5) + '" fill="' + pal.momentStroke + '" font-size="8.2">Mux=' + fx(pmm.MuxAtNd, 0) + '</text>';
    s += '<text x="' + (cx - 5) + '" y="' + (sy(pmm.MuyAtNd) - 4).toFixed(1) + '" text-anchor="end" fill="' + pal.rebarComp + '" font-size="8.2">Muy=' + fx(pmm.MuyAtNd, 0) + '</text>';

    // 荷载向量射线至包络边界交点 (McapX, McapY)
    var lx = sx(pmm.Mxd), ly = sy(pmm.Myd);
    var capX = sx(pmm.McapX), capY = sy(pmm.McapY);
    var ptCol = pmm.ok ? pal.ok : pal.fail;
    s += '<line x1="' + cx + '" y1="' + cy + '" x2="' + capX.toFixed(1) + '" y2="' + capY.toFixed(1) + '" stroke="' + pal.dim + '" stroke-width="1" stroke-dasharray="3,2"/>';
    s += '<line x1="' + cx + '" y1="' + cy + '" x2="' + lx.toFixed(1) + '" y2="' + ly.toFixed(1) + '" stroke="' + ptCol + '" stroke-width="2"/>';
    s += '<circle cx="' + capX.toFixed(1) + '" cy="' + capY.toFixed(1) + '" r="3.0" fill="none" stroke="' + envCol + '" stroke-width="1.4"/>';

    // 荷载点 (Mx*, My*) 靶心高亮
    s += '<circle cx="' + lx.toFixed(1) + '" cy="' + ly.toFixed(1) + '" r="6.5" fill="' + ptCol + '" fill-opacity="0.24"/>';
    s += '<circle cx="' + lx.toFixed(1) + '" cy="' + ly.toFixed(1) + '" r="3.6" fill="' + ptCol + '" stroke="#fff" stroke-width="1.2"/>';

    var tagX = lx + 7, tagY = ly - 6;
    if (tagX > W - 82) { tagX = lx - 7; }
    s += '<text x="' + tagX.toFixed(1) + '" y="' + tagY.toFixed(1) + '" text-anchor="' + (lx + 7 > W - 82 ? "end" : "start") + '" fill="' + ptCol + '" font-size="8.6" font-weight="700">(' + fx(pmm.Mxd, 0) + ', ' + fx(pmm.Myd, 0) + ')</text>';

    s += '<text x="10" y="' + (H - 6) + '" fill="' + pal.muted + '" font-size="8.4">M控制=' + fx(pmm.Mres, 1) + ' / Muα=' + fx(pmm.McapRes, 1) + ' kN·m · 安全系数 K=' + fx(pmm.safetyFactor, 2) + '</text>';
    s += '</svg>';
    return s;
  }

  // 图 C：四边真实纵筋 + 复合箍筋 + 斜向中和轴与受压区柱截面 CAD 详图
  function drawColBiaxialSectionSVG(res, pal) {
    var g = res.geom, cage = res.rebar.cage, pmm = res.pmm, st = res.shear.stirrup;
    var W = 250, H = 205;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<defs><pattern id="grd-cbx" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M 16 0 L 0 0 0 16" fill="none" stroke="' + pal.grid + '" stroke-width="0.8"/></pattern>';
    s += '<clipPath id="clip-csec"><rect id="cr"/></clipPath></defs>';
    s += '<rect width="100%" height="100%" fill="' + pal.bg + '"/><rect width="100%" height="100%" fill="url(#grd-cbx)"/>';

    var isCirc = !!(cage && cage.shape === "circle");
    s += '<text x="10" y="15" fill="' + pal.muted + '" font-size="9.6" font-weight="600">' + (isCirc ? ('圆形柱配筋 (Ø' + (cage.d || g.h) + ' · ' + cage.nTotal + '根)') : ('双向配筋截面 (' + g.b + '×' + g.h + ' · ' + cage.nTotal + '根)')) + '</text>';

    var dMaxG = isCirc ? (cage.d || g.h) : Math.max(g.h, g.b);
    var sc = 110 / Math.max(dMaxG, 1);
    var bw = isCirc ? dMaxG * sc : Math.max(66, g.b * sc);
    var bh = isCirc ? dMaxG * sc : Math.max(66, g.h * sc);
    var cx = 114, cy = 96;
    var bx = cx - bw / 2, by = cy - bh / 2;

    // 真实斜向受压区多边形裁剪（依据纤维法中性轴角 theta 与 sNa）
    if (isCirc) {
      var rPx = bw / 2;
      s += '<defs><clipPath id="clip-col-box"><circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + rPx.toFixed(1) + '"/></clipPath></defs>';
      s += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + rPx.toFixed(1) + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.6"/>';
    } else {
      s += '<defs><clipPath id="clip-col-box"><rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '"/></clipPath></defs>';
      s += '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.6"/>';
    }

    if (pmm.loadState) {
      var stL = pmm.loadState;
      var th = stL.theta;
      var uX = Math.sin(th), uY = Math.cos(th); // 指向受压区法向（截面坐标 y 向上，SVG y 向下！）
      var sNa = stL.sNa; // mm
      // 沿法向 u 的投影 >= sNa 的半平面，在 SVG 坐标系中 (px = cx + x*sc, py = cy - y*sc)
      var big = Math.max(g.b, g.h) * 2.2;
      var nx = uX, ny = uY;
      var tx = -uY, ty = uX;
      var p1x = nx * sNa + tx * big, p1y = ny * sNa + ty * big;
      var p2x = nx * sNa - tx * big, p2y = ny * sNa - ty * big;
      var p3x = p2x + nx * big,      p3y = p2y + ny * big;
      var p4x = p1x + nx * big,      p4y = p1y + ny * big;
      var polyComp = [[p1x, p1y], [p2x, p2y], [p3x, p3y], [p4x, p4y]].map(function (q) {
        return (cx + q[0] * sc).toFixed(1) + "," + (cy - q[1] * sc).toFixed(1);
      }).join(" ");
      s += '<polygon points="' + polyComp + '" fill="' + pal.compFill + '" clip-path="url(#clip-col-box)"/>';
      // 中性轴虚线
      if (stL.cNa > 2 && stL.cNa < stL.D - 2) {
        s += '<line x1="' + (cx + p1x * sc).toFixed(1) + '" y1="' + (cy - p1y * sc).toFixed(1) + '" x2="' + (cx + p2x * sc).toFixed(1) + '" y2="' + (cy - p2y * sc).toFixed(1) + '" stroke="' + pal.compStroke + '" stroke-width="1.2" stroke-dasharray="4,2" clip-path="url(#clip-col-box)"/>';
      }
    }

    // 复合箍筋（圆形柱：闭口圆箍包住环向纵筋外缘；矩形柱：外围闭口箍 + 内部拉筋示意）
    var padX = Math.max(6, (g.c + 5) * sc);
    var padY = Math.max(6, (g.c + 5) * sc);
    if (isCirc) {
      var rSt = Math.max(8, (cage.rBar || (dMaxG / 2 - g.c - 15)) * sc + Math.max(2.7, cage.barDia * sc * 0.55) + 0.9);
      s += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + rSt.toFixed(1) + '" fill="none" stroke="' + pal.stirrup + '" stroke-width="1.3"/>';
    } else {
      s += '<rect x="' + (bx + padX).toFixed(1) + '" y="' + (by + padY).toFixed(1) + '" width="' + (bw - 2 * padX).toFixed(1) + '" height="' + (bh - 2 * padY).toFixed(1) + '" rx="3" fill="none" stroke="' + pal.stirrup + '" stroke-width="1.3"/>';
      if (cage.nx >= 4) {
        var ix1 = bx + padX + (bw - 2 * padX) / (cage.nx - 1);
        var ix2 = bx + bw - padX - (bw - 2 * padX) / (cage.nx - 1);
        s += '<line x1="' + ix1.toFixed(1) + '" y1="' + (by + padY).toFixed(1) + '" x2="' + ix1.toFixed(1) + '" y2="' + (by + bh - padY).toFixed(1) + '" stroke="' + pal.stirrup + '" stroke-width="0.9" stroke-dasharray="2,2" opacity="0.75"/>';
        s += '<line x1="' + ix2.toFixed(1) + '" y1="' + (by + padY).toFixed(1) + '" x2="' + ix2.toFixed(1) + '" y2="' + (by + bh - padY).toFixed(1) + '" stroke="' + pal.stirrup + '" stroke-width="0.9" stroke-dasharray="2,2" opacity="0.75"/>';
      }
      if (cage.ny >= 4) {
        var iy1 = by + padY + (bh - 2 * padY) / (cage.ny - 1);
        var iy2 = by + bh - padY - (bh - 2 * padY) / (cage.ny - 1);
        s += '<line x1="' + (bx + padX).toFixed(1) + '" y1="' + iy1.toFixed(1) + '" x2="' + (bx + bw - padX).toFixed(1) + '" y2="' + iy1.toFixed(1) + '" stroke="' + pal.stirrup + '" stroke-width="0.9" stroke-dasharray="2,2" opacity="0.75"/>';
        s += '<line x1="' + (bx + padX).toFixed(1) + '" y1="' + iy2.toFixed(1) + '" x2="' + (bx + bw - padX).toFixed(1) + '" y2="' + iy2.toFixed(1) + '" stroke="' + pal.stirrup + '" stroke-width="0.9" stroke-dasharray="2,2" opacity="0.75"/>';
      }
    }

    // 真实四边纵筋圆点（角筋橙红高亮，边筋蓝绿区分）
    for (var k = 0; k < cage.bars.length; k++) {
      var bar = cage.bars[k];
      var px = cx + bar.x * sc;
      var py = cy - bar.y * sc;
      var rBar = clamp(bar.d * sc * 0.55, 2.7, 4.4);
      var bCol = bar.role === "corner" ? pal.rebarMain : (bar.role === "xside" ? pal.accent : pal.rebarComp);
      s += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="' + rBar.toFixed(1) + '" fill="' + bCol + '" stroke="' + pal.bg + '" stroke-width="0.6"/>';
    }

    // 双向弯矩矢量标注
    if (isCirc) {
      s += '<text x="' + cx + '" y="' + (by + bh + 13) + '" text-anchor="middle" fill="' + pal.text + '" font-size="9.5" font-weight="600">Ø' + (cage.d || g.h) + '</text>';
      var rxC = bx + bw + 8;
      s += '<text x="' + rxC + '" y="' + (by + 16) + '" fill="' + pal.rebarMain + '" font-size="8.8" font-weight="700">环向 ' + cage.nTotal + esc(res.rb.tag) + cage.barDia + '</text>';
      s += '<text x="' + rxC + '" y="' + (by + 32) + '" fill="' + pal.accent + '" font-size="8.5">均布 θ=' + fx(360 / cage.nTotal, 1) + '°</text>';
      s += '<text x="' + rxC + '" y="' + (by + 50) + '" fill="' + pal.muted + '" font-size="8.2">ρ总=' + fx(res.rebar.rhoAllActual * 100, 2) + '%</text>';
      s += '<text x="' + rxC + '" y="' + (by + 64) + '" fill="' + (cage.layoutOk ? pal.ok : pal.fail) + '" font-size="8.2">sn=' + fx(cage.clearX, 0) + 'mm</text>';
    } else {
      s += '<text x="' + (bx - 6) + '" y="' + (cy + 3) + '" text-anchor="end" fill="' + pal.text + '" font-size="9.5" font-weight="600">h=' + g.h + '</text>';
      s += '<text x="' + cx + '" y="' + (by + bh + 13) + '" text-anchor="middle" fill="' + pal.text + '" font-size="9.5" font-weight="600">b=' + g.b + '</text>';

      // 右侧配筋摘要
      var rx = bx + bw + 8;
      s += '<text x="' + rx + '" y="' + (by + 14) + '" fill="' + pal.rebarMain + '" font-size="8.8" font-weight="700">角 4' + esc(res.rb.tag) + cage.cornerDia + '</text>';
      s += '<text x="' + rx + '" y="' + (by + 28) + '" fill="' + pal.accent + '" font-size="8.6" font-weight="600">B边 ' + cage.nx + '根(' + esc(res.rb.tag) + cage.sideDia + ')</text>';
      s += '<text x="' + rx + '" y="' + (by + 42) + '" fill="' + pal.rebarComp + '" font-size="8.6" font-weight="600">H边 ' + cage.ny + '根(' + esc(res.rb.tag) + cage.sideDia + ')</text>';
      s += '<text x="' + rx + '" y="' + (by + 58) + '" fill="' + pal.muted + '" font-size="8.2">ρ总=' + fx(res.rebar.rhoAllActual * 100, 2) + '%</text>';
      s += '<text x="' + rx + '" y="' + (by + 71) + '" fill="' + (cage.layoutOk ? pal.ok : pal.fail) + '" font-size="8.2">sn=' + fx(Math.min(cage.clearX, cage.clearY), 0) + 'mm</text>';
    }

    s += '<text x="10" y="196" fill="' + pal.stirrup + '" font-size="9" font-weight="600">箍筋 ' + esc(st.text) + ' | 角θ=' + fx(pmm.thetaDeg, 0) + '° | ηV=' + fx(res.shear.etaBiShear, 2) + '</text>';
    s += '</svg>';
    return s;
  }

  var api = {
    colAxialPhi: colAxialPhi,
    buildColRebarCage: buildColRebarCage,
    buildCircularColRebarCage: buildCircularColRebarCage,
    makeFiberSection: makeFiberSection,
    evalFiberState: evalFiberState,
    solveAtAxial: solveAtAxial,
    buildNMCurve: buildNMCurve,
    analyzeColumnPMM: analyzeColumnPMM,
    ensureCurves: ensureCurves,
    drawColPMCurveSVG: drawColPMCurveSVG,
    drawColMxMyContourSVG: drawColMxMyContourSVG,
    drawColBiaxialSectionSVG: drawColBiaxialSectionSVG
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameColumnPMM = api;
})(typeof window !== "undefined" ? window : globalThis);
