/* FrameLab 结构加固工具箱模块 B：增大截面加固 (retro_enlarge) & 外包型钢加固 (retro_encase)
 * 严格依据：GB 50367-2013《混凝土结构加固设计规范》第 5 章、第 8 章 & GB 55021-2021
 * 贴合 PKPM-JG / YJK-JG 加固模块：
 *   - 增大截面（柱四面/两面/单侧外包、梁底加高/顶叠合/三面外包、板叠合层）：αcs=0.80、αs=0.90、界面抗剪与植筋销键、轴压比改善对比
 *   - 湿式外包型钢（柱四角角钢+缀板、梁外包角钢+U形缀板）：αa=0.90、标准等边角钢库(含r_min)、缀板间距≤min(20r,500)与抗剪验算
 */
(function (global) {
  "use strict";

  var CONC = {
    C15: { rank: 1, fc: 7.2,  ft: 0.91, Ec: 22000, a1: 1.0, b1: 0.80 },
    C20: { rank: 2, fc: 9.6,  ft: 1.10, Ec: 25500, a1: 1.0, b1: 0.80 },
    C25: { rank: 3, fc: 11.9, ft: 1.27, Ec: 28000, a1: 1.0, b1: 0.80 },
    C30: { rank: 4, fc: 14.3, ft: 1.43, Ec: 30000, a1: 1.0, b1: 0.80 },
    C35: { rank: 5, fc: 16.7, ft: 1.57, Ec: 31500, a1: 1.0, b1: 0.80 },
    C40: { rank: 6, fc: 19.1, ft: 1.71, Ec: 32500, a1: 1.0, b1: 0.80 },
    C45: { rank: 7, fc: 21.1, ft: 1.80, Ec: 33500, a1: 1.0, b1: 0.80 },
    C50: { rank: 8, fc: 23.1, ft: 1.89, Ec: 34500, a1: 1.0, b1: 0.80 }
  };
  var REBAR = {
    HPB300: { fy: 270, Es: 210000, xib: 0.576, sym: "Φ" },
    HRB335: { fy: 300, Es: 200000, xib: 0.550, sym: "Φ" },
    HRB400: { fy: 360, Es: 200000, xib: 0.518, sym: "Φ" },
    HRB500: { fy: 435, Es: 200000, xib: 0.482, sym: "Φ" }
  };
  var STEEL_ANG = {
    Q235: { fy: 235, fa: 215, fv: 125, Es: 206000 },
    Q355: { fy: 355, fa: 305, fv: 175, Es: 206000 }
  };
  // 标准热轧等边角钢截面库（单肢面积 A1 mm²、最小回转半径 rMin mm、重心距 z0 mm、肢宽 B、肢厚 t）
  var ANGLE_LIB = {
    "L63x6":   { label: "L63×6",   B: 63,  t: 6,  A1: 729,  rMin: 12.4, z0: 17.8 },
    "L75x5":   { label: "L75×5",   B: 75,  t: 5,  A1: 741,  rMin: 14.9, z0: 20.5 },
    "L75x6":   { label: "L75×6",   B: 75,  t: 6,  A1: 880,  rMin: 14.9, z0: 20.9 },
    "L75x8":   { label: "L75×8",   B: 75,  t: 8,  A1: 1150, rMin: 14.8, z0: 21.7 },
    "L80x6":   { label: "L80×6",   B: 80,  t: 6,  A1: 940,  rMin: 15.9, z0: 22.1 },
    "L80x8":   { label: "L80×8",   B: 80,  t: 8,  A1: 1230, rMin: 15.8, z0: 22.9 },
    "L90x7":   { label: "L90×7",   B: 90,  t: 7,  A1: 1230, rMin: 17.9, z0: 25.1 },
    "L90x8":   { label: "L90×8",   B: 90,  t: 8,  A1: 1394, rMin: 17.8, z0: 25.5 },
    "L100x8":  { label: "L100×8",  B: 100, t: 8,  A1: 1560, rMin: 19.8, z0: 27.9 },
    "L100x10": { label: "L100×10", B: 100, t: 10, A1: 1926, rMin: 19.7, z0: 28.7 },
    "L110x8":  { label: "L110×8",  B: 110, t: 8,  A1: 1720, rMin: 21.8, z0: 30.4 },
    "L125x10": { label: "L125×10", B: 125, t: 10, A1: 2433, rMin: 24.8, z0: 35.0 },
    "L140x10": { label: "L140×10", B: 140, t: 10, A1: 2736, rMin: 27.8, z0: 38.7 }
  };

  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function badge(ok, o, f) {
    return ok ? '<span class="tbx-badge ok">✔ ' + esc(o || "满足") + '</span>'
              : '<span class="tbx-badge fail">✘ ' + esc(f || "不满足") + '</span>';
  }
  function barMeter(ratio, ok) {
    var pct = clamp((isFinite(ratio) ? ratio : 0) * 100, 0, 100);
    var cls = !ok ? "fail" : (ratio > 0.85 ? "warn" : "ok");
    return '<div class="tbx-meter"><span class="tbx-meter-fill ' + cls + '" style="width:' + fx(pct, 1) + '%"></span></div>';
  }
  function eqStep(title, clause, lines) {
    return '<div class="tbx-eq-step"><div class="tbx-eq-head"><span>' + title + '</span>' +
      (clause ? '<span class="tbx-clause">' + esc(clause) + '</span>' : '') + '</div>' +
      lines.filter(Boolean).map(function (ln) { return '<div class="tbx-eq-sub">' + ln + '</div>'; }).join("") + '</div>';
  }
  function auditSignHtml() {
    return '<div class="tbx-sign-bar"><span>计算：______________</span><span>校对：______________</span><span>审核：______________</span><span>日期：______________</span></div>';
  }

  function svgDimH(x1, x2, y, txt, color, extY, textBelow) {
    var s = '<line x1="' + x1.toFixed(1) + '" y1="' + y.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="' + color + '" stroke-width="0.95"/>';
    if (extY != null) {
      var sg = y >= extY ? 4 : -4;
      s += '<line x1="' + x1.toFixed(1) + '" y1="' + extY.toFixed(1) + '" x2="' + x1.toFixed(1) + '" y2="' + (y + sg).toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
      s += '<line x1="' + x2.toFixed(1) + '" y1="' + extY.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + (y + sg).toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
    }
    s += '<line x1="' + (x1 - 2.5).toFixed(1) + '" y1="' + (y + 2.5).toFixed(1) + '" x2="' + (x1 + 2.5).toFixed(1) + '" y2="' + (y - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    s += '<line x1="' + (x2 - 2.5).toFixed(1) + '" y1="' + (y + 2.5).toFixed(1) + '" x2="' + (x2 + 2.5).toFixed(1) + '" y2="' + (y - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    var ty = textBelow ? (y + 11.5) : (y - 3.5);
    s += '<text x="' + ((x1 + x2) * 0.5).toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="middle" fill="' + color + '" font-size="10" font-weight="600">' + esc(txt) + '</text>';
    return s;
  }
  function svgDimV(y1, y2, x, txt, color, extX, side) {
    var s = '<line x1="' + x.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + color + '" stroke-width="0.95"/>';
    if (extX != null) {
      var sg = x >= extX ? 4 : -4;
      s += '<line x1="' + extX.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + (x + sg).toFixed(1) + '" y2="' + y1.toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
      s += '<line x1="' + extX.toFixed(1) + '" y1="' + y2.toFixed(1) + '" x2="' + (x + sg).toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
    }
    s += '<line x1="' + (x - 2.5).toFixed(1) + '" y1="' + (y1 + 2.5).toFixed(1) + '" x2="' + (x + 2.5).toFixed(1) + '" y2="' + (y1 - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    s += '<line x1="' + (x - 2.5).toFixed(1) + '" y1="' + (y2 + 2.5).toFixed(1) + '" x2="' + (x + 2.5).toFixed(1) + '" y2="' + (y2 - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    var anchor = side === "left" ? "end" : "start";
    var tx = side === "left" ? (x - 4.5) : (x + 4.5);
    s += '<text x="' + tx.toFixed(1) + '" y="' + ((y1 + y2) * 0.5 + 3.5).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + color + '" font-size="10" font-weight="600">' + esc(txt) + '</text>';
    return s;
  }
  function svgArrow(x1, y1, x2, y2, color, sw) {
    var dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) { return ""; }
    var ux = dx / len, uy = dy / len, px = -uy, py = ux, hl = 7.5, hw = 3.2;
    var bx = x2 - ux * hl, by = y2 - uy * hl;
    return '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + bx.toFixed(1) + '" y2="' + by.toFixed(1) + '" stroke="' + color + '" stroke-width="' + (sw || 2) + '"/>' +
      '<polygon points="' + x2.toFixed(1) + ',' + y2.toFixed(1) + ' ' + (bx + px * hw).toFixed(1) + ',' + (by + py * hw).toFixed(1) + ' ' + (bx - px * hw).toFixed(1) + ',' + (by - py * hw).toFixed(1) + '" fill="' + color + '"/>';
  }
  function svgMomentArc(cx, cy, r, color, label, lblX, lblY, anchor) {
    var a1 = -140 * Math.PI / 180, a2 = -30 * Math.PI / 180;
    var x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
    var x2 = cx + r * Math.cos(a2), y2 = cy + r * Math.sin(a2);
    var tx = -Math.sin(a2), ty = Math.cos(a2), px = -ty, py = tx, hl = 7, hw = 3;
    var bx = x2 - tx * hl, by = y2 - ty * hl;
    var s = '<path d="M ' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' A ' + r.toFixed(1) + ' ' + r.toFixed(1) + ' 0 0 1 ' + x2.toFixed(1) + ' ' + y2.toFixed(1) + '" fill="none" stroke="' + color + '" stroke-width="1.9"/>';
    s += '<polygon points="' + x2.toFixed(1) + ',' + y2.toFixed(1) + ' ' + (bx + px * hw).toFixed(1) + ',' + (by + py * hw).toFixed(1) + ' ' + (bx - px * hw).toFixed(1) + ',' + (by - py * hw).toFixed(1) + '" fill="' + color + '"/>';
    if (label) {
      s += '<text x="' + lblX.toFixed(1) + '" y="' + lblY.toFixed(1) + '" text-anchor="' + (anchor || "start") + '" fill="' + color + '" font-size="10" font-weight="700">' + esc(label) + '</text>';
    }
    return s;
  }

  // 通用矩形柱偏心受压弯矩承载力求解器（在给定设计轴力 N 下，精确求复合截面极限抗弯承载力 Mu）
  // 支持原混凝土 + 新增混凝土（带 αcs 折减）+ 原纵筋 + 新增纵筋/角钢（带 αs / αa 折减）
  function solveColEccMoment(cfg) {
    var N = cfg.N * 1000; // N
    var h = cfg.h, yCent = h * 0.5;
    var epsCu = 0.0033;
    // 离散纤维条带（40 条，兼顾原/新混凝土不同宽度、不同强度与折减系数，与 PKPM/YJK 数值积分一致）
    var nStrip = 40, dy = h / nStrip;
    // 在给定的中性轴深度 xc（从受压边缘 y=0 量起）下计算截面合力 N(xc) 与对形心弯矩 M(xc)
    function evalAt(xc) {
      var Ntot = 0, Mtot = 0;
      var xBlock = 0.80 * xc;
      // 1. 混凝土受压条带（简化等效矩形应力块）
      for (var i = 0; i < nStrip; i++) {
        var yc = (i + 0.5) * dy;
        if (yc <= xBlock) {
          var fcEff = cfg.concForcePerMm(yc); // N/mm（已含宽度 b_old*fc0 + αcs*b_new*fc1）
          var dF = fcEff * dy;
          Ntot += dF;
          Mtot += dF * (yCent - yc);
        }
      }
      // 2. 离散钢筋 / 角钢层：每层 { y, A, fyComp, fyTens, Es }
      for (var k = 0; k < cfg.steels.length; k++) {
        var st = cfg.steels[k];
        var eps = epsCu * (1 - st.y / Math.max(xc, 1e-3)); // 压正拉负
        var sig = clamp(eps * st.Es, -st.fyTens, st.fyComp);
        var Fs = sig * st.A;
        Ntot += Fs;
        Mtot += Fs * (yCent - st.y);
      }
      return { N: Ntot, M: Mtot };
    }
    // 检查最大轴心受压承载力（xc -> ∞）
    var maxCap = evalAt(h * 10);
    if (N >= maxCap.N) {
      return { okAxial: false, Nmax: maxCap.N / 1000, Mu: 0, xc: h, x: 0.8 * h, isLargeEcc: false };
    }
    // 二分查找使 N(xc) == N 的中性轴 xc
    var lo = 5, hi = h * 6;
    for (var it = 0; it < 42; it++) {
      var mid = 0.5 * (lo + hi);
      if (evalAt(mid).N < N) { lo = mid; } else { hi = mid; }
    }
    var xcSol = 0.5 * (lo + hi);
    var sol = evalAt(xcSol);
    var xSol = Math.min(0.80 * xcSol, h);
    return {
      okAxial: true, Nmax: maxCap.N / 1000, Mu: Math.max(0, sol.M / 1e6),
      xc: xcSol, x: xSol, isLargeEcc: xSol <= cfg.xib * (h - cfg.asEff)
    };
  }

  /* ==================== 3. 增大截面加固 (retro_enlarge · GB 50367 §5) ==================== */

  function defaultRetroEnlargeParams() {
    return {
      enlMode: "col",          // 'col' (柱增大截面) | 'beam' (梁增大截面) | 'slab' (板叠合层)
      // 通用材料
      conc0: "C25",            // 原构件实测混凝土
      conc1: "C35",            // 新增混凝土（强条：比原混凝土高一级且 ≥ C25）
      rebar0: "HRB335",        // 原纵筋牌号
      rebar1: "HRB400",        // 新增纵筋牌号
      stirGrade: "HRB400",
      // 1) 柱增大截面参数
      colWrap: "four_side",    // 'four_side' (四面外包) | 'two_side' (受弯两侧加大) | 'one_side' (单侧加大)
      b0: 450, h0: 450,        // 原柱截面积 mm
      tAddH: 80, tAddB: 80,    // 新增混凝土单侧厚度 mm（强条 ≥ 60mm）
      l0: 4.2,                 // 柱计算长度 m
      As0Side: 942,            // 原柱单侧纵筋面积 mm²（如 3Φ20）
      As1Side: 982,            // 新增单侧纵筋面积 mm²（如 5Φ16）
      colN: 2800, colM: 260, colV: 220,
      stirDia1: 10, stirSp1: 150,
      // 2) 梁增大截面参数
      beamWrap: "bottom",      // 'bottom' (梁底加高) | 'top' (梁顶叠合) | 'three_side' (三面外包)
      bmB0: 250, bmH0: 500,    // 原梁尺寸 mm
      bmDh: 120, bmDb: 60,     // 梁底/顶新增高度 dh、三面外包单侧宽 db mm
      bmAs0: 942, bmAs0p: 402, // 原梁底/顶纵筋 mm²
      bmAs1: 942,              // 新增受拉/受压纵筋 mm²
      bmM: 250, bmV: 180,
      bmStirDia0: 8, bmStirSp0: 200,
      bmStirDia1: 10, bmStirSp1: 150,
      // 3) 板叠合层参数（按 b=1000mm 单位板带）
      slabSide: "top",         // 'top' (板顶叠合) | 'bottom' (板底喷射加厚)
      slabH0: 120, slabDh: 50, // 原板厚 / 新增叠合厚 mm（≥ 40mm）
      slabAs0: 452, slabAs1: 393, // mm²/m
      slabM: 18, slabV: 45     // kN·m/m, kN/m
    };
  }

  function calcRetroEnlarge(raw) {
    var p = Object.assign(defaultRetroEnlargeParams(), raw || {});
    var mode = p.enlMode || "col";
    var c0 = CONC[p.conc0] || CONC.C25;
    var c1 = CONC[p.conc1] || CONC.C35;
    var r0 = REBAR[p.rebar0] || REBAR.HRB335;
    var r1 = REBAR[p.rebar1] || REBAR.HRB400;
    var rS = REBAR[p.stirGrade] || REBAR.HRB400;
    // GB 50367 §5.6.1：新增混凝土强度等级须比原混凝土提高一级且 ≥ C25
    var concGradeOk = (c1.rank >= c0.rank + 1) && (c1.rank >= CONC.C25.rank);
    var alphaCs = 0.80; // GB 50367 §5.4.1/5.4.2 新增混凝土及新增受压钢筋强度利用系数
    var alphaS = 0.90;  // GB 50367 §5.2.2/5.4.2 新增受拉钢筋强度利用系数

    /* ---------- A. 混凝土柱增大截面（GB 50367 §5.4） ---------- */
    if (mode === "col") {
      var wrap = p.colWrap || "four_side";
      var b0 = Math.max(250, num(p.b0, 450)), h0 = Math.max(250, num(p.h0, 450));
      var tH = clamp(num(p.tAddH, 80), 40, 250);
      var tB = wrap === "four_side" ? clamp(num(p.tAddB, 80), 40, 250) : 0;
      var dhTop = wrap === "one_side" ? 0 : tH;
      var dhBot = tH;
      var b = b0 + 2 * tB;
      var h = h0 + dhTop + dhBot;
      var l0 = clamp(num(p.l0, 4.2), 2.0, 12.0) * 1000;
      var As0 = Math.max(100, num(p.As0Side, 942));
      var As1 = Math.max(100, num(p.As1Side, 982));
      var N = Math.max(10, num(p.colN, 2800)), M = Math.max(0, num(p.colM, 260)), V = Math.max(0, num(p.colV, 220));
      var sDia = Number(p.stirDia1) || 10, sSp = clamp(num(p.stirSp1, 150), 80, 300);

      // 附加偏心距 ea 与二阶偏心距增大系数 ηns（GB 50010 §6.2.4）
      var ea = Math.max(20, h / 30);
      var e0 = M * 1000 / N;
      var ei = e0 + ea;
      var hEff = h - 40;
      var zetaC = clamp((0.5 * c1.fc * b * h) / (N * 1000), 0.2, 1.0);
      var lamRatio = l0 / h;
      var etaNs = lamRatio <= 5 ? 1.0 : (1 + (1 / (1300 * (ei / hEff))) * Math.pow(lamRatio, 2) * zetaC);
      etaNs = clamp(etaNs, 1.0, 1.8);
      var Mdes = (N * (etaNs * ei - ea) / 1000); // 折算设计弯矩（含 ea 与 ηns）
      var MdesTot = (N * etaNs * ei) / 1000;     // 计入初始偏心与二阶效应总设计弯矩 kN·m

      // 原柱承载力基准
      var origCol = solveColEccMoment({
        N: N, h: h0, asEff: 40, xib: r0.xib,
        concForcePerMm: function () { return c0.a1 * c0.fc * b0; },
        steels: [
          { y: 40,      A: As0, fyComp: r0.fy, fyTens: r0.fy, Es: r0.Es },
          { y: h0 - 40, A: As0, fyComp: r0.fy, fyTens: r0.fy, Es: r0.Es }
        ]
      });

      // 加固后组合柱承载力（GB 50367 §5.4：新增混凝土与受压新增筋乘 αcs=0.80，受拉新增筋乘 αs=0.90）
      var steelsNew = [
        { y: dhTop + 40,      A: As0, fyComp: r0.fy,           fyTens: r0.fy,          Es: r0.Es },
        { y: dhTop + h0 - 40, A: As0, fyComp: r0.fy,           fyTens: r0.fy,          Es: r0.Es }
      ];
      if (wrap !== "one_side") {
        steelsNew.push({ y: 40,     A: As1, fyComp: alphaCs * r1.fy, fyTens: alphaS * r1.fy, Es: r1.Es });
        steelsNew.push({ y: h - 40, A: As1, fyComp: alphaCs * r1.fy, fyTens: alphaS * r1.fy, Es: r1.Es });
      } else {
        steelsNew.push({ y: h - 40, A: As1, fyComp: alphaCs * r1.fy, fyTens: alphaS * r1.fy, Es: r1.Es });
      }
      var newCol = solveColEccMoment({
        N: N, h: h, asEff: 40, xib: r1.xib,
        concForcePerMm: function (yc) {
          var inOldH = (yc >= dhTop) && (yc <= dhTop + h0);
          if (inOldH) {
            return c0.a1 * c0.fc * b0 + alphaCs * c1.a1 * c1.fc * (2 * tB);
          }
          return alphaCs * c1.a1 * c1.fc * b;
        },
        steels: steelsNew
      });

      // 轴压比对比（原柱 vs 加固后）
      var muN0 = (N * 1000) / (c0.fc * b0 * h0);
      var AcEff = b0 * h0 * c0.fc + alphaCs * (b * h - b0 * h0) * c1.fc;
      var muN1 = (N * 1000) / AcEff;
      var axialOk = newCol.okAxial && (muN1 <= 0.85 + 1e-4);
      var eccOk = newCol.okAxial && (newCol.Mu + 1e-3 >= MdesTot);

      // 柱斜截面受剪（原混凝土 + 0.7新增混凝土 + 新增封闭箍）
      var Asv1 = 2 * Math.PI * sDia * sDia * 0.25;
      var VcCol = (0.7 * c0.ft * b0 * (h0 - 40) + 0.7 * 0.7 * c1.ft * (b * hEff - b0 * (h0 - 40))) / 1000;
      var VsvCol = (0.9 * rS.fy * (Asv1 / sSp) * hEff) / 1000;
      var VuCol = VcCol + VsvCol;
      var vOk = VuCol + 1e-3 >= V;
      var tMinOk = (tH >= 60) && (wrap !== "four_side" || tB >= 60); // GB 50367 §5.6.2 ≥ 60mm
      var nGainPct = origCol.Nmax > 1 ? ((newCol.Nmax - origCol.Nmax) / origCol.Nmax) * 100 : 0;

      var checks = [
        { id: "ecc",   name: "组合截面偏心受压 Mu ≥ Mdes", val: fx(newCol.Mu, 1) + " kN·m", lim: "≥" + fx(MdesTot, 1) + " kN·m", ratio: MdesTot / Math.max(newCol.Mu, 1), ok: eccOk },
        { id: "axial", name: "轴压比改善 μN1 (原" + fx(muN0, 2) + ")", val: fx(muN1, 3), lim: "≤0.850 (Nmax=" + fx(newCol.Nmax, 0) + ")", ratio: muN1 / 0.85, ok: axialOk },
        { id: "shear", name: "柱斜截面受剪 Vu ≥ V", val: fx(VuCol, 1) + " kN", lim: "≥" + fx(V, 1) + " kN", ratio: V / Math.max(VuCol, 1), ok: vOk },
        { id: "thick", name: "新增厚度 t ≥ 60mm 构造", val: tH + (wrap === "four_side" ? ("/" + tB) : "") + " mm", lim: "≥60 mm", ratio: 60 / Math.min(tH, wrap === "four_side" ? tB : tH), ok: tMinOk },
        { id: "cgrad", name: "新混凝土高一级且 ≥ C25", val: p.conc1 + " (原" + p.conc0 + ")", lim: "高≥1级且≥C25", ratio: concGradeOk ? 0.5 : 1.2, ok: concGradeOk }
      ];
      var fCnt = checks.filter(function (ck) { return !ck.ok; }).length;
      var adv = [];
      if (!eccOk) { adv.push("增大截面偏压承载力不足，请加大新增厚度、提高新增纵筋面积 As1 或采用四面外包。"); }
      if (!axialOk) { adv.push("轴压比偏高（μN1=" + fx(muN1, 2) + "），请加大新增混凝土截面或提高新增混凝土等级。"); }
      if (!tMinOk) { adv.push("GB 50367 §5.6.2：人工浇筑增大截面厚度不应小于 60mm（喷射混凝土不应小于 50mm）。"); }
      if (!concGradeOk) { adv.push("GB 50367 §5.6.1：新增混凝土强度等级必须比原柱提高一级且不低于 C25！"); }
      adv.push("施工构造：原柱表面凿毛冲洗刷界面剂，界面梅花形植入 φ10@250~300 拉结短筋（兼作 U 形箍拉结），新增纵筋直径 ≥14mm。");
      if (fCnt === 0) { adv.unshift("柱增大截面加固（" + b0 + "×" + h0 + " → " + b + "×" + h + "，轴压比 " + fx(muN0, 2) + "→" + fx(muN1, 2) + "，Nmax 提升 +" + fx(nGainPct, 1) + "%）全部验算通过。"); }

      return {
        memberType: "retro_enlarge", enlMode: "col", params: p, c0: c0, c1: c1, r0: r0, r1: r1, rS: rS,
        geom: { wrap: wrap, b0: b0, h0: h0, tH: tH, tB: tB, dhTop: dhTop, dhBot: dhBot, b: b, h: h, l0: l0, As0: As0, As1: As1, sDia: sDia, sSp: sSp },
        forces: { N: N, M: M, V: V, e0: e0, ea: ea, etaNs: etaNs, Mdes: Mdes, MdesTot: MdesTot },
        calc: { alphaCs: alphaCs, alphaS: alphaS, origCol: origCol, newCol: newCol, muN0: muN0, muN1: muN1, nGainPct: nGainPct, VuCol: VuCol, VcCol: VcCol, VsvCol: VsvCol },
        checks: checks, failCount: fCnt, ok: fCnt === 0, advices: adv
      };
    }

    /* ---------- B. 混凝土梁增大截面（底加高 / 顶叠合 / 三面外包 · GB 50367 §5.2/5.3/5.5） ---------- */
    if (mode === "beam") {
      var bWrap = p.beamWrap || "bottom";
      var b0B = Math.max(150, num(p.bmB0, 250)), h0B = Math.max(250, num(p.bmH0, 500));
      var dh = clamp(num(p.bmDh, 120), 40, 350);
      var db = bWrap === "three_side" ? clamp(num(p.bmDb, 60), 40, 200) : 0;
      var bB = b0B + 2 * db, hB = h0B + dh;
      var As0B = Math.max(100, num(p.bmAs0, 942)), As0pB = Math.max(0, num(p.bmAs0p, 402)), As1B = Math.max(100, num(p.bmAs1, 942));
      var MB = Math.max(1, num(p.bmM, 320)), VB = Math.max(1, num(p.bmV, 260));
      var h0Old = h0B - 40;

      // 原梁抗弯基准 Mu0
      var xOld = clamp((r0.fy * As0B - r0.fy * As0pB) / Math.max(c0.a1 * c0.fc * b0B, 1), 70, r0.xib * h0Old);
      var Mu0B = (c0.a1 * c0.fc * b0B * xOld * (h0Old - 0.5 * xOld) + r0.fy * As0pB * (h0Old - 35)) / 1e6;

      // 加固后组合正截面抗弯（GB 50367 §5.2.1 / §5.2.2）
      var h0New = hB - 40;
      var xNew, MuB, xLimB = r1.xib * h0New;
      if (bWrap === "top") {
        // 顶面受压叠合层：新增受压混凝土取 αc=0.80，原纵筋力臂增大至 h0Old + dh
        var FcTopMax = alphaCs * c1.a1 * c1.fc * b0B * dh + alphaCs * r1.fy * As1B;
        var FtOld = r0.fy * As0B;
        if (FtOld <= FcTopMax) {
          xNew = Math.max(35, (FtOld - alphaCs * r1.fy * As1B) / Math.max(alphaCs * c1.a1 * c1.fc * b0B, 1));
          MuB = (alphaCs * c1.a1 * c1.fc * b0B * xNew * (h0New - 0.5 * xNew) + alphaCs * r1.fy * As1B * (h0New - 35)) / 1e6;
        } else {
          var xInOld = (FtOld - FcTopMax) / Math.max(c0.a1 * c0.fc * b0B, 1);
          xNew = dh + xInOld;
          MuB = (alphaCs * c1.a1 * c1.fc * b0B * dh * (h0New - 0.5 * dh) + c0.a1 * c0.fc * b0B * xInOld * (h0New - dh - 0.5 * xInOld) + alphaCs * r1.fy * As1B * (h0New - 35)) / 1e6;
        }
      } else {
        // 梁底加高 / 三面外包：受拉区新增纵筋取 αs=0.90（GB 50367 §5.2.2）
        var FtTot = r0.fy * As0B + alphaS * r1.fy * As1B;
        var compB = c0.a1 * c0.fc * b0B + (bWrap === "three_side" ? (alphaCs * c1.a1 * c1.fc * 2 * db) : 0);
        xNew = (FtTot - r0.fy * As0pB) / Math.max(compB, 1);
        var xEffB = Math.min(xNew, xLimB);
        var h0OldNew = h0Old; // 距受压边缘距离不变
        var dArmOld = h0New - h0OldNew; // 原受拉筋与新受拉筋中心距
        MuB = (compB * xEffB * (h0New - 0.5 * xEffB) + r0.fy * As0pB * (h0New - 35) - r0.fy * As0B * dArmOld) / 1e6;
      }
      var flexOkB = MuB + 1e-3 >= MB;
      var xOkB = xNew <= xLimB + 1e-3;

      // 斜截面抗剪（GB 50367 §5.3.2）
      var Asv0B = 2 * Math.PI * Math.pow(Number(p.bmStirDia0) || 8, 2) * 0.25;
      var Asv1B = 2 * Math.PI * Math.pow(Number(p.bmStirDia1) || 8, 2) * 0.25;
      var Vb0B = (0.7 * c0.ft * b0B * h0Old + r0.fy * (Asv0B / Math.max(num(p.bmStirSp0, 200), 60)) * h0Old) / 1000;
      var VaddB = (0.7 * 0.7 * c1.ft * (bB * h0New - b0B * h0Old) + 0.85 * rS.fy * (Asv1B / Math.max(num(p.bmStirSp1, 150), 60)) * h0New) / 1000;
      var VuB = Vb0B + VaddB;
      var vOkB = VuB + 1e-3 >= VB;

      // 新旧结合面受剪与抗剪植筋（GB 50367 §5.5）
      var zArm = 0.87 * h0New;
      var tauJ = (VB * 1000) / Math.max(b0B * zArm, 1); // MPa 结合面水平剪应力
      var tauJConc = 0.5 * c0.ft; // 人工凿毛结合面混凝土抗剪设计值
      var AsdReqPerM = tauJ > tauJConc ? ((tauJ - tauJConc) * b0B * 1000) / (0.65 * rS.fy) : 0; // mm²/m 界面抗剪植筋
      var AsdProvPerM = (Asv1B / Math.max(num(p.bmStirSp1, 150), 60)) * 1000; // 贯穿界面的新增U形箍/植筋
      var ifaceOk = (tauJ <= 1.8 * c0.ft) && (AsdProvPerM >= AsdReqPerM - 1e-2);
      var tOkB = (dh >= 60) && (bWrap !== "three_side" || db >= 60);
      var gainMB = Mu0B > 1 ? ((MuB - Mu0B) / Mu0B) * 100 : 0;

      var checksB = [
        { id: "flex",  name: "组合截面受弯 Mu ≥ M",    val: fx(MuB, 1) + " kN·m", lim: "≥" + fx(MB, 1) + " kN·m", ratio: MB / Math.max(MuB, 1), ok: flexOkB },
        { id: "xib",   name: "受压区高度 x ≤ ξb·h₀",   val: fx(xNew, 1) + " mm",   lim: "≤" + fx(xLimB, 1) + " mm", ratio: xNew / Math.max(xLimB, 1), ok: xOkB },
        { id: "shear", name: "斜截面受剪 Vu ≥ V",      val: fx(VuB, 1) + " kN",    lim: "≥" + fx(VB, 1) + " kN", ratio: VB / Math.max(VuB, 1), ok: vOkB },
        { id: "iface", name: "结合面抗剪 τj 与界面植筋", val: fx(tauJ, 2) + " MPa", lim: "需筋" + fx(AsdReqPerM, 0) + "≤配" + fx(AsdProvPerM, 0), ratio: Math.max(tauJ / (1.8 * c0.ft), AsdReqPerM / Math.max(AsdProvPerM, 1)), ok: ifaceOk },
        { id: "const", name: "新厚≥60 & 新砼高一级≥C25", val: dh + "mm·" + p.conc1, lim: "≥60mm·>" + p.conc0, ratio: (tOkB && concGradeOk) ? 0.5 : 1.2, ok: tOkB && concGradeOk }
      ];
      var fB = checksB.filter(function (ck) { return !ck.ok; }).length;
      var advB = [];
      if (!flexOkB) { advB.push("组合抗弯不足，请加大新增高度 dh 或增加新增纵筋 As1。"); }
      if (!xOkB) { advB.push("受压区高度超 ξb·h₀，建议改用顶面叠合或三面外包增大受压区。"); }
      if (!ifaceOk) { advB.push("新旧混凝土结合面剪力偏大，请加密界面 U 形箍/抗剪植筋（需 ≥" + fx(AsdReqPerM, 0) + " mm²/m）并严格凿毛露出粗骨料！"); }
      if (!tOkB || !concGradeOk) { advB.push("请确保梁新增层厚度 ≥ 60mm 且新增混凝土强度等级比原梁高一级（≥C25）。"); }
      if (fB === 0) { advB.push("梁增大截面加固（" + b0B + "×" + h0B + " → " + bB + "×" + hB + "，抗弯提升 +" + fx(gainMB, 1) + "%）全部验算通过。"); }

      return {
        memberType: "retro_enlarge", enlMode: "beam", params: p, c0: c0, c1: c1, r0: r0, r1: r1, rS: rS,
        geom: { bWrap: bWrap, b0: b0B, h0: h0B, dh: dh, db: db, b: bB, h: hB, h0Old: h0Old, h0New: h0New, As0: As0B, As0p: As0pB, As1: As1B },
        forces: { M: MB, V: VB },
        calc: { alphaCs: alphaCs, alphaS: alphaS, Mu0: Mu0B, Mu: MuB, gainM: gainMB, xNew: xNew, xLim: xLimB, Vb0: Vb0B, Vadd: VaddB, Vu: VuB, tauJ: tauJ, tauJConc: tauJConc, AsdReqPerM: AsdReqPerM, AsdProvPerM: AsdProvPerM },
        checks: checksB, failCount: fB, ok: fB === 0, advices: advB
      };
    }

    /* ---------- C. 楼板叠合层增大截面（单位板带 b = 1000mm · GB 50367 §5.2/5.5） ---------- */
    var sSide = p.slabSide || "top";
    var sh0 = Math.max(80, num(p.slabH0, 120)), sdh = clamp(num(p.slabDh, 50), 30, 150);
    var sh = sh0 + sdh, sb = 1000;
    var sAs0 = Math.max(100, num(p.slabAs0, 452)), sAs1 = Math.max(80, num(p.slabAs1, 393));
    var sM = Math.max(1, num(p.slabM, 28)), sV = Math.max(1, num(p.slabV, 45));
    var sh0Old = sh0 - 20, sh0New = sh - 20;
    var xS0 = (r0.fy * sAs0) / (c0.a1 * c0.fc * sb);
    var Mu0S = (c0.a1 * c0.fc * sb * xS0 * (sh0Old - 0.5 * xS0)) / 1e6;
    var MuS, xSNew;
    if (sSide === "top") {
      // 板顶叠合受压层：受压区 αc=0.80，原板底筋力臂增至 sh0New
      xSNew = (r0.fy * sAs0) / (alphaCs * c1.a1 * c1.fc * sb);
      MuS = (alphaCs * c1.a1 * c1.fc * sb * xSNew * (sh0New - 0.5 * xSNew)) / 1e6;
    } else {
      // 板底喷射加厚受拉层：新增受拉筋 αs=0.90
      xSNew = (r0.fy * sAs0 + alphaS * r1.fy * sAs1) / (c0.a1 * c0.fc * sb);
      MuS = (c0.a1 * c0.fc * sb * xSNew * (sh0New - 0.5 * xSNew) - r0.fy * sAs0 * sdh) / 1e6;
    }
    var tauJS = (sV * 1000) / (sb * 0.87 * sh0New);
    var tauJLimS = 0.5 * c0.ft;
    var sDhOk = sdh >= 40; // GB 50367 §5.6.2 板叠合层 ≥ 40mm
    var sGainM = Mu0S > 0.1 ? ((MuS - Mu0S) / Mu0S) * 100 : 0;
    var checksS = [
      { id: "flex",  name: "叠合板正截面抗弯 Mu ≥ M", val: fx(MuS, 2) + " kN·m/m", lim: "≥" + fx(sM, 2) + " kN·m/m", ratio: sM / Math.max(MuS, 0.1), ok: MuS + 1e-3 >= sM },
      { id: "iface", name: "叠合结合面水平抗剪 τj",   val: fx(tauJS, 2) + " MPa",    lim: "≤" + fx(tauJLimS, 2) + " MPa", ratio: tauJS / Math.max(tauJLimS, 0.1), ok: tauJS <= tauJLimS + 1e-3 },
      { id: "thick", name: "叠合层最小厚度 ≥ 40mm",  val: sdh + " mm",              lim: "≥40 mm", ratio: 40 / Math.max(sdh, 1), ok: sDhOk },
      { id: "cgrad", name: "新混凝土高一级且 ≥ C25",  val: p.conc1 + " (原" + p.conc0 + ")", lim: "高≥1级且≥C25", ratio: concGradeOk ? 0.5 : 1.2, ok: concGradeOk }
    ];
    var fS = checksS.filter(function (ck) { return !ck.ok; }).length;
    var advS = [];
    if (MuS < sM) { advS.push("叠合板抗弯不足，请加厚叠合层或增配底面拉筋。"); }
    if (tauJS > tauJLimS) { advS.push("结合面剪应力超纯粘结限值，应按梅花形增设 φ8@400 界面抗剪植筋！"); }
    if (!sDhOk) { advS.push("GB 50367 §5.6.2：板叠合加固层厚度不应小于 40mm。"); }
    advS.push("构造：原板面凿毛冲洗涂刷界面剂，叠合层配双向构造抗裂网 φ8@150~200 并梅花植入 φ8@500 拉结筋。");
    if (fS === 0) { advS.unshift("楼板叠合增大截面（" + sh0 + "→" + sh + "mm，抗弯提升 +" + fx(sGainM, 1) + "%）全部验算通过。"); }

    return {
      memberType: "retro_enlarge", enlMode: "slab", params: p, c0: c0, c1: c1, r0: r0, r1: r1,
      geom: { sSide: sSide, b: sb, h0: sh0, dh: sdh, h: sh, h0Old: sh0Old, h0New: sh0New, As0: sAs0, As1: sAs1 },
      forces: { M: sM, V: sV },
      calc: { alphaCs: alphaCs, alphaS: alphaS, Mu0: Mu0S, Mu: MuS, gainM: sGainM, xNew: xSNew, tauJ: tauJS, tauJLim: tauJLimS },
      checks: checksS, failCount: fS, ok: fS === 0, advices: advS
    };
  }

  /* ==================== 4. 外包型钢 / 湿式外包钢加固 (retro_encase · GB 50367 §8) ==================== */

  function defaultRetroEncaseParams() {
    return {
      encMode: "col",          // 'col' (柱外包角钢+缀板) | 'beam' (梁外包角钢+U形缀板)
      bondType: "wet",         // 'wet' (湿式灌注结构胶 αa=0.90) | 'dry' (干式无胶折减 αa=0.75)
      conc: "C25",
      rebar: "HRB335",
      stirGrade: "HPB300",
      steelGrade: "Q235",      // 外包角钢与缀板牌号（常规 Q235 / Q355）
      // 柱参数
      b: 450, h: 450, l0: 4.2,
      As0Side: 942,            // 原柱单侧纵筋 mm²
      stirDia: 8, stirSp: 200,
      N: 2800, M: 180, V: 280,
      // 外包角钢与缀板
      angleSpec: "L100x8",     // 查 ANGLE_LIB
      bBatten: 60,             // 缀板宽度 mm（≥ 40mm）
      tBatten: 6,              // 缀板厚度 mm（≥ 4mm）
      sBatten: 300,            // 缀板中心距 mm（强条 ≤ min(20r, 500)）
      // 梁外包型钢参数
      bmB: 250, bmH: 550, bmAs0: 942, bmAs0p: 402,
      bmM0k: 70, bmM: 265, bmV: 280,
      bmAngleSpec: "L75x6"
    };
  }

  function calcRetroEncase(raw) {
    var p = Object.assign(defaultRetroEncaseParams(), raw || {});
    var mode = p.encMode || "col";
    var cc = CONC[p.conc] || CONC.C25;
    var rb = REBAR[p.rebar] || REBAR.HRB335;
    var rbS = REBAR[p.stirGrade] || REBAR.HPB300;
    var st = STEEL_ANG[p.steelGrade] || STEEL_ANG.Q235;
    var isWet = p.bondType !== "dry";
    var alphaA = isWet ? 0.90 : 0.75; // GB 50367 §8.2.2 湿式外粘型钢利用系数 αa = 0.90

    if (mode === "col") {
      var b = Math.max(250, num(p.b, 450)), h = Math.max(250, num(p.h, 450));
      var l0 = clamp(num(p.l0, 4.2), 2.0, 12.0) * 1000;
      var As0 = Math.max(100, num(p.As0Side, 942));
      var sDia = Number(p.stirDia) || 8, sSp = clamp(num(p.stirSp, 200), 60, 400);
      var N = Math.max(10, num(p.N, 3100)), M = Math.max(0, num(p.M, 260)), V = Math.max(0, num(p.V, 280));
      var ang = ANGLE_LIB[p.angleSpec] || ANGLE_LIB.L90x8;
      var bBat = clamp(num(p.bBatten, 60), 25, 160);
      var tBat = clamp(num(p.tBatten, 6), 3, 20);
      var sBat = clamp(num(p.sBatten, 300), 100, 700);
      var AaSide = 2 * ang.A1; // 每侧 2 根角钢截面积 mm²

      // 偏心距增大系数 ηns
      var ea = Math.max(20, h / 30);
      var e0 = M * 1000 / N, ei = e0 + ea;
      var hEff = h - 40;
      var zetaC = clamp((0.5 * cc.fc * b * h) / (N * 1000), 0.2, 1.0);
      var etaNs = (l0 / h) <= 5 ? 1.0 : clamp(1 + (1 / (1300 * (ei / hEff))) * Math.pow(l0 / h, 2) * zetaC, 1.0, 1.8);
      var MdesTot = (N * etaNs * ei) / 1000;

      // 原柱承载力基准
      var origCol = solveColEccMoment({
        N: N, h: h, asEff: 40, xib: rb.xib,
        concForcePerMm: function () { return cc.a1 * cc.fc * b; },
        steels: [
          { y: 40,     A: As0, fyComp: rb.fy, fyTens: rb.fy, Es: rb.Es },
          { y: h - 40, A: As0, fyComp: rb.fy, fyTens: rb.fy, Es: rb.Es }
        ]
      });

      // 外包型钢套箍对核心混凝土等效提升（GB 50367 §8.2.1 湿式+卡紧缀板，保守计 1.08~1.12 约束系数）
      var rhoBat = (2 * bBat * tBat) / Math.max(sBat * Math.min(b, h), 1);
      var psiSc = isWet ? clamp(1.0 + 1.8 * rhoBat * (st.fa / cc.fc), 1.0, 1.15) : 1.0;

      // 组合柱偏压（GB 50367 §8.2.2：受压/受拉角钢计入 αa=0.90，位于角钢形心 y=z0 与 y=h-z0）
      var newCol = solveColEccMoment({
        N: N, h: h, asEff: ang.z0, xib: rb.xib,
        concForcePerMm: function () { return cc.a1 * (cc.fc * psiSc) * b; },
        steels: [
          { y: 40,           A: As0,    fyComp: rb.fy,          fyTens: rb.fy,          Es: rb.Es },
          { y: h - 40,       A: As0,    fyComp: rb.fy,          fyTens: rb.fy,          Es: rb.Es },
          { y: ang.z0,       A: AaSide, fyComp: alphaA * st.fa, fyTens: alphaA * st.fa, Es: st.Es },
          { y: h - ang.z0,   A: AaSide, fyComp: alphaA * st.fa, fyTens: alphaA * st.fa, Es: st.Es }
        ]
      });

      // 柱斜截面受剪（GB 50367 §8.2.5：原柱抗剪 + 缀板抗剪 0.9·(2*bBat*tBat/sBat)*fa*h0）
      var Asv0 = 2 * Math.PI * sDia * sDia * 0.25;
      var Vc0 = (0.7 * cc.ft * b * hEff + rbS.fy * (Asv0 / sSp) * hEff) / 1000;
      var Vbat = (0.9 * st.fa * ((2 * bBat * tBat) / sBat) * hEff) / 1000;
      var Vu = Vc0 + Vbat;
      var Vlim = (0.25 * cc.fc * b * hEff) / 1000;

      // GB 50367 §8.3.1 & §8.3.5 构造强条
      var sBatLim = Math.min(Math.floor(20 * ang.rMin), 500);
      var sBatOk = sBat <= sBatLim + 1e-3;
      var angGeomOk = (ang.B >= 75) && (ang.t >= 5) && (bBat >= 40) && (tBat >= 4);
      var muN0 = (N * 1000) / (cc.fc * b * h);
      var muN1 = (N * 1000) / (cc.fc * psiSc * b * h + alphaA * st.fa * (4 * ang.A1));
      var nGainPct = origCol.Nmax > 1 ? ((newCol.Nmax - origCol.Nmax) / origCol.Nmax) * 100 : 0;

      var checks = [
        { id: "ecc",   name: "外包钢组合偏压 Mu ≥ Mdes", val: fx(newCol.Mu, 1) + " kN·m", lim: "≥" + fx(MdesTot, 1) + " kN·m", ratio: MdesTot / Math.max(newCol.Mu, 1), ok: newCol.okAxial && newCol.Mu + 1e-3 >= MdesTot },
        { id: "axial", name: "等效轴压比 μN1 (原" + fx(muN0, 2) + ")", val: fx(muN1, 3), lim: "Nmax=" + fx(newCol.Nmax, 0) + "kN", ratio: muN1 / 0.85, ok: newCol.okAxial && muN1 <= 0.85 + 1e-4 },
        { id: "shear", name: "缀板联合抗剪 Vu ≥ V", val: fx(Vu, 1) + " kN", lim: "≥" + fx(V, 1) + " kN (≤" + fx(Vlim, 0) + ")", ratio: Math.max(V / Math.max(Vu, 1), V / Math.max(Vlim, 1)), ok: (Vu + 1e-3 >= V) && (V <= Vlim + 1e-3) },
        { id: "sbat",  name: "缀板间距 s ≤ min(20r,500)", val: sBat + " mm", lim: "≤" + sBatLim + " mm (r=" + fx(ang.rMin, 1) + ")", ratio: sBat / Math.max(sBatLim, 1), ok: sBatOk },
        { id: "const", name: "角钢≥L75×5 & 缀板≥40×4", val: ang.label + "·" + bBat + "×" + tBat, lim: "GB 50367 §8.3.1", ratio: angGeomOk ? 0.5 : 1.2, ok: angGeomOk }
      ];
      var fCnt = checks.filter(function (ck) { return !ck.ok; }).length;
      var adv = [];
      if (!checks[0].ok) { adv.push("外包型钢柱偏压承载力不足，请升级角钢规格（如 L100×8 / L125×10）或采用 Q355 角钢。"); }
      if (!sBatOk) { adv.push("GB 50367 §8.3.5 强条：缀板间距 s=" + sBat + "mm 超过 min(20r=" + Math.floor(20 * ang.rMin) + ", 500) = " + sBatLim + "mm，请加密缀板！"); }
      if (!angGeomOk) { adv.push("GB 50367 §8.3.1：柱外包角钢边宽不应小于 75mm、厚度不应小于 5mm，缀板截面不应小于 40×4mm！"); }
      adv.push("柱端构造：角钢上下端须可靠传力（穿楼板通长焊接或顶紧钢靴/柱帽），柱端节点加密区缀板间距按 0.5s 加密，外露钢材须做防腐及防火涂装。");
      if (fCnt === 0) { adv.unshift("湿式外包型钢柱（4×" + ang.label + " " + p.steelGrade + " + 缀板" + bBat + "×" + tBat + "@" + sBat + "，αa=" + fx(alphaA, 2) + "，Nmax 提升 +" + fx(nGainPct, 1) + "%）全部验算通过。"); }

      return {
        memberType: "retro_encase", encMode: "col", params: p, cc: cc, rb: rb, rbS: rbS, st: st, ang: ang, isWet: isWet,
        geom: { b: b, h: h, l0: l0, As0: As0, AaSide: AaSide, bBat: bBat, tBat: tBat, sBat: sBat, sBatLim: sBatLim, sDia: sDia, sSp: sSp },
        forces: { N: N, M: M, V: V, e0: e0, ea: ea, etaNs: etaNs, MdesTot: MdesTot },
        calc: { alphaA: alphaA, psiSc: psiSc, origCol: origCol, newCol: newCol, muN0: muN0, muN1: muN1, nGainPct: nGainPct, Vc0: Vc0, Vbat: Vbat, Vu: Vu, Vlim: Vlim },
        checks: checks, failCount: fCnt, ok: fCnt === 0, advices: adv
      };
    }

    /* ---------- B. 梁湿式外包角钢 + U 形缀板加固（GB 50367 §8.2.3） ---------- */
    var bB = Math.max(150, num(p.bmB, 250)), hB = Math.max(250, num(p.bmH, 550));
    var As0B = Math.max(100, num(p.bmAs0, 942)), As0pB = Math.max(0, num(p.bmAs0p, 402));
    var M0kB = Math.max(0, num(p.bmM0k, 70)), MB = Math.max(1, num(p.bmM, 290)), VB = Math.max(1, num(p.bmV, 280));
    var angB = ANGLE_LIB[p.bmAngleSpec] || ANGLE_LIB.L75x6;
    var AaB = 2 * angB.A1;
    var bBatB = clamp(num(p.bBatten, 60), 30, 140), tBatB = clamp(num(p.tBatten, 6), 4, 16), sBatB = clamp(num(p.sBatten, 250), 100, 400);
    var h0B = hB - 40, h0Ang = hB - angB.z0 * 0.5;
    var xOldB = clamp((rb.fy * As0B - rb.fy * As0pB) / Math.max(cc.a1 * cc.fc * bB, 1), 70, rb.xib * h0B);
    var Mu0B = (cc.a1 * cc.fc * bB * xOldB * (h0B - 0.5 * xOldB) + rb.fy * As0pB * (h0B - 35)) / 1e6;

    // 二次受力滞后应变与角钢折减系数 ψa ≤ αa
    var alphaE = rb.Es / cc.Ec, rho0 = As0B / (bB * h0B);
    var xCrB = h0B * (Math.sqrt(Math.pow(alphaE * rho0, 2) + 2 * alphaE * rho0) - alphaE * rho0);
    var epsA0 = M0kB > 1e-3 ? ((M0kB * 1e6) / (As0B * (h0B - xCrB / 3) * rb.Es)) * ((hB - xCrB) / Math.max(h0B - xCrB, 20)) : 0;
    var epsYa = st.fa / st.Es;
    var xLimB = 0.85 * rb.xib * h0B;
    var solvePsiA = function (xv) {
      return clamp((0.8 * 0.0033 * (hB / Math.max(xv, 10)) - 0.0033 - epsA0) / Math.max(epsYa, 1e-6), 0, alphaA);
    };
    var loB = 5, hiB = hB * 0.85;
    for (var itB = 0; itB < 36; itB++) {
      var xmB = 0.5 * (loB + hiB);
      if (cc.a1 * cc.fc * bB * xmB + rb.fy * As0pB < rb.fy * As0B + solvePsiA(xmB) * st.fa * AaB) { loB = xmB; } else { hiB = xmB; }
    }
    var xB = 0.5 * (loB + hiB);
    var xUseB = Math.min(xB, xLimB);
    var psiA = solvePsiA(xUseB);
    var MuB = (cc.a1 * cc.fc * bB * xUseB * (h0Ang - 0.5 * xUseB) + rb.fy * As0pB * (h0Ang - 35) - rb.fy * As0B * (h0Ang - h0B)) / 1e6;
    var gainMB = Mu0B > 1 ? ((MuB - Mu0B) / Mu0B) * 100 : 0;

    // 梁 U 形缀板抗剪
    var Asv0Bm = 2 * Math.PI * Math.pow(Number(p.stirDia) || 8, 2) * 0.25;
    var Vc0Bm = (0.7 * cc.ft * bB * h0B + rbS.fy * (Asv0Bm / Math.max(num(p.stirSp, 200), 60)) * h0B) / 1000;
    var VbatBm = (0.70 * st.fa * ((2 * bBatB * tBatB) / sBatB) * (h0B - 40)) / 1000;
    var VuBm = Vc0Bm + VbatBm;
    var VlimBm = (0.25 * cc.fc * bB * h0B) / 1000;

    var checksBm = [
      { id: "flex",  name: "外包钢梁抗弯 Mu ≥ M",    val: fx(MuB, 1) + " kN·m", lim: "≥" + fx(MB, 1) + " kN·m", ratio: MB / Math.max(MuB, 1), ok: MuB + 1e-3 >= MB },
      { id: "xib",   name: "防超筋 x ≤ 0.85ξb·h₀",   val: fx(xB, 1) + " mm",    lim: "≤" + fx(xLimB, 1) + " mm", ratio: xB / Math.max(xLimB, 1), ok: xB <= xLimB + 1e-3 },
      { id: "shear", name: "U形缀板联合抗剪 Vu ≥ V", val: fx(VuBm, 1) + " kN",  lim: "≥" + fx(VB, 1) + " kN (≤" + fx(VlimBm, 0) + ")", ratio: Math.max(VB / Math.max(VuBm, 1), VB / Math.max(VlimBm, 1)), ok: (VuBm + 1e-3 >= VB) && (VB <= VlimBm + 1e-3) },
      { id: "const", name: "缀板截面 ≥ 40×4 & 间距≤300", val: bBatB + "×" + tBatB + "@" + sBatB, lim: "≥40×4 & ≤300", ratio: Math.max(40 / bBatB, 4 / tBatB, sBatB / 300), ok: (bBatB >= 40) && (tBatB >= 4) && (sBatB <= 300) }
    ];
    var fBm = checksBm.filter(function (ck) { return !ck.ok; }).length;
    var advBm = [];
    if (!checksBm[0].ok) { advBm.push("梁外包角钢抗弯不足，请加大角钢规格或升级 Q355 型钢。"); }
    if (!checksBm[1].ok) { advBm.push("受压区高度超 0.85ξb·h₀，请同步在梁顶受压区补强。"); }
    if (!checksBm[2].ok) { advBm.push("抗剪不足，请加密 U 形缀板间距或加宽缀板。"); }
    advBm.push("构造：U 形缀板顶须焊通长钢压条并用锚栓锚固于梁顶，角钢与梁底间灌注结构胶饱满。");
    if (fBm === 0) { advBm.unshift("梁湿式外包角钢（2×" + angB.label + " + U形缀板" + bBatB + "×" + tBatB + "@" + sBatB + "，抗弯提升 +" + fx(gainMB, 1) + "%）全部验算通过。"); }

    return {
      memberType: "retro_encase", encMode: "beam", params: p, cc: cc, rb: rb, rbS: rbS, st: st, ang: angB, isWet: isWet,
      geom: { b: bB, h: hB, h0: h0B, As0: As0B, As0p: As0pB, AaB: AaB, bBat: bBatB, tBat: tBatB, sBat: sBatB },
      forces: { M0k: M0kB, M: MB, V: VB },
      calc: { alphaA: alphaA, epsA0: epsA0, psiA: psiA, xB: xB, xLim: xLimB, Mu0: Mu0B, Mu: MuB, gainM: gainMB, Vc0: Vc0Bm, Vbat: VbatBm, Vu: VuBm, Vlim: VlimBm },
      checks: checksBm, failCount: fBm, ok: fBm === 0, advices: advBm
    };
  }

  /* ==================== 5. 精细双联 SVG 工程详图 ==================== */

  function renderRetroEnlargeSVG(res, pal, viewMode) {
    var g = res.geom, c = res.calc, f = res.forces;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var accent = pal.accent || "#60a5fa", dimC = pal.dim || "#94a3b8", txtC = pal.text || "#e2e8f0";
    var newConcF = pal.isLight ? "rgba(59,130,246,0.18)" : "rgba(96,165,250,0.22)";
    var W1 = 480, H1 = 316, W2 = 340, H2 = 316;

    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';

    if (res.enlMode === "col") {
      var wrapNm = g.wrap === "four_side" ? "四面外包" : (g.wrap === "two_side" ? "两面加大" : "单侧加大");
      left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">柱增大截面详图 (' + wrapNm + ' · ' + g.b0 + '×' + g.h0 + ' → ' + g.b + '×' + g.h + ')</text>';
      var sc = Math.min(180 / g.b, 174 / g.h);
      var wN = g.b * sc, hN = g.h * sc, wO = g.b0 * sc, hO = g.h0 * sc;
      var cx = 212, cy = 152, xN = cx - wN * 0.5, yN = cy - hN * 0.5;
      var xO = xN + g.tB * sc, yO = yN + g.dhTop * sc;

      // 新增混凝土外包层
      left += '<rect x="' + xN.toFixed(1) + '" y="' + yN.toFixed(1) + '" width="' + wN.toFixed(1) + '" height="' + hN.toFixed(1) + '" fill="' + newConcF + '" stroke="' + accent + '" stroke-width="1.8"/>';
      // 新增封闭箍筋
      left += '<rect x="' + (xN + 8).toFixed(1) + '" y="' + (yN + 8).toFixed(1) + '" width="' + (wN - 16).toFixed(1) + '" height="' + (hN - 16).toFixed(1) + '" rx="4" fill="none" stroke="' + accent + '" stroke-width="1.3" stroke-dasharray="5,2"/>';
      // 原柱核心混凝土（结合面凿毛线）
      left += '<rect x="' + xO.toFixed(1) + '" y="' + yO.toFixed(1) + '" width="' + wO.toFixed(1) + '" height="' + hO.toFixed(1) + '" fill="' + concF + '" stroke="' + loadC + '" stroke-width="1.5" stroke-dasharray="4,2"/>';
      // 原柱纵筋（绿色）
      [[xO + 12, yO + 12], [cx, yO + 12], [xO + wO - 12, yO + 12], [xO + 12, yO + hO - 12], [cx, yO + hO - 12], [xO + wO - 12, yO + hO - 12]].forEach(function (pt) {
        left += '<circle cx="' + pt[0].toFixed(1) + '" cy="' + pt[1].toFixed(1) + '" r="3.4" fill="' + compC + '"/>';
      });
      // 新增纵筋（红色）
      var newPts = [[xN + 12, yN + hN - 12], [cx - wN * 0.2, yN + hN - 12], [cx + wN * 0.2, yN + hN - 12], [xN + wN - 12, yN + hN - 12]];
      if (g.wrap !== "one_side") {
        newPts.push([xN + 12, yN + 12], [cx - wN * 0.2, yN + 12], [cx + wN * 0.2, yN + 12], [xN + wN - 12, yN + 12]);
      }
      newPts.forEach(function (pt) {
        left += '<circle cx="' + pt[0].toFixed(1) + '" cy="' + pt[1].toFixed(1) + '" r="3.8" fill="' + rebarC + '"/>';
      });
      // 图例与标注
      var txR = xN + wN + 16;
      left += '<text x="' + txR.toFixed(1) + '" y="' + (yN + 22).toFixed(1) + '" fill="' + accent + '" font-size="10" font-weight="700">新增' + res.params.conc1 + ' t=' + g.tH + '</text>';
      left += '<text x="' + txR.toFixed(1) + '" y="' + (yN + 42).toFixed(1) + '" fill="' + dimC + '" font-size="10">原柱' + res.params.conc0 + ' ' + g.b0 + '×' + g.h0 + '</text>';
      left += '<text x="' + txR.toFixed(1) + '" y="' + (yN + 62).toFixed(1) + '" fill="' + loadC + '" font-size="10">虚线:凿毛结合面</text>';
      left += '<text x="' + txR.toFixed(1) + '" y="' + (yN + 82).toFixed(1) + '" fill="' + rebarC + '" font-size="10">红点:新增纵筋As1</text>';
      left += '<text x="' + txR.toFixed(1) + '" y="' + (yN + 102).toFixed(1) + '" fill="' + compC + '" font-size="10">绿点:原柱纵筋As0</text>';
      left += svgDimH(xN, xN + wN, yN - 16, "b=" + g.b, dimC, yN, false);
      left += svgDimV(yN, yN + hN, xN - 18, "h=" + g.h, dimC, xN, "left");
      left += '<text x="12" y="' + (H1 - 8) + '" fill="' + compC + '" font-size="10" font-weight="700">αcs=0.80 · αs=0.90 · 轴压比 ' + fx(c.muN0, 2) + ' → ' + fx(c.muN1, 2) + '</text>';

      // 右图：加固前后承载力与轴压比对比柱状图
      right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">加固前后性能对比 (PKPM/YJK)</text>';
      var bx = 32, maxBar = 250;
      var maxN = Math.max(c.newCol.Nmax, f.N, 1);
      right += '<text x="' + bx + '" y="56" fill="' + txtC + '" font-size="10" font-weight="700">1. 轴心极限承载力 Nmax (kN)</text>';
      right += '<rect x="' + bx + '" y="64" width="' + clamp(c.origCol.Nmax / maxN * maxBar, 24, maxBar).toFixed(1) + '" height="16" fill="' + concS + '" fill-opacity="0.7"/>';
      right += '<text x="' + bx + '" y="94" fill="' + dimC + '" font-size="10">原柱 Nmax0=' + fx(c.origCol.Nmax, 0) + 'kN</text>';
      right += '<rect x="' + bx + '" y="102" width="' + clamp(c.newCol.Nmax / maxN * maxBar, 24, maxBar).toFixed(1) + '" height="16" fill="' + compC + '" fill-opacity="0.82"/>';
      right += '<text x="' + bx + '" y="132" fill="' + compC + '" font-size="10" font-weight="700">加固后 Nmax=' + fx(c.newCol.Nmax, 0) + 'kN (+' + fx(c.nGainPct, 1) + '%)</text>';

      var maxM = Math.max(c.newCol.Mu, f.MdesTot, c.origCol.Mu, 1);
      right += '<text x="' + bx + '" y="164" fill="' + txtC + '" font-size="10" font-weight="700">2. 给定 N=' + fx(f.N, 0) + 'kN 下偏压抗弯 Mu (kN·m)</text>';
      right += '<rect x="' + bx + '" y="172" width="' + clamp(c.origCol.Mu / maxM * maxBar, 16, maxBar).toFixed(1) + '" height="14" fill="' + concS + '" fill-opacity="0.7"/>';
      right += '<text x="' + bx + '" y="198" fill="' + dimC + '" font-size="10">原柱 Mu0=' + fx(c.origCol.Mu, 1) + 'kN·m</text>';
      right += '<rect x="' + bx + '" y="206" width="' + clamp(c.newCol.Mu / maxM * maxBar, 16, maxBar).toFixed(1) + '" height="14" fill="' + accent + '" fill-opacity="0.85"/>';
      right += '<text x="' + bx + '" y="232" fill="' + accent + '" font-size="10" font-weight="700">加固后 Mu=' + fx(c.newCol.Mu, 1) + ' ≥ Mdes=' + fx(f.MdesTot, 1) + '</text>';
      right += '<text x="' + bx + '" y="264" fill="' + loadC + '" font-size="10">ηns=' + fx(f.etaNs, 2) + ' · 抗剪 Vu=' + fx(c.VuCol, 0) + 'kN</text>';
      right += '<text x="170" y="' + (H2 - 8) + '" text-anchor="middle" fill="' + dimC + '" font-size="10">梅花界面植筋 φ10@250 · 新箍 φ' + g.sDia + '@' + g.sSp + '</text>';
    } else if (res.enlMode === "beam") {
      var bmNm = g.bWrap === "top" ? "梁顶叠合" : (g.bWrap === "three_side" ? "三面外包" : "梁底加高");
      left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">梁增大截面详图 (' + bmNm + ' · ' + g.b0 + '×' + g.h0 + ' → ' + g.b + '×' + g.h + ')</text>';
      var scB = Math.min(138 / g.b, 178 / g.h);
      var wNB = g.b * scB, hNB = g.h * scB, wOB = g.b0 * scB, hOB = g.h0 * scB;
      var cxB = 196, yNB = 56, xNB = cxB - wNB * 0.5;
      var xOB = xNB + g.db * scB, yOB = g.bWrap === "top" ? (yNB + g.dh * scB) : yNB;

      left += '<rect x="' + xNB.toFixed(1) + '" y="' + yNB + '" width="' + wNB.toFixed(1) + '" height="' + hNB.toFixed(1) + '" fill="' + newConcF + '" stroke="' + accent + '" stroke-width="1.8"/>';
      left += '<rect x="' + xOB.toFixed(1) + '" y="' + yOB.toFixed(1) + '" width="' + wOB.toFixed(1) + '" height="' + hOB.toFixed(1) + '" fill="' + concF + '" stroke="' + loadC + '" stroke-width="1.5" stroke-dasharray="4,2"/>';
      // 界面抗剪植筋（U形竖向短线）
      var yIf = g.bWrap === "top" ? yOB : (yOB + hOB);
      [xOB + 16, xOB + wOB - 16].forEach(function (rx) {
        left += '<line x1="' + rx.toFixed(1) + '" y1="' + (yIf - 18).toFixed(1) + '" x2="' + rx.toFixed(1) + '" y2="' + (yIf + 18).toFixed(1) + '" stroke="' + loadC + '" stroke-width="2.2"/>';
      });
      // 原纵筋（绿）与新增纵筋（红）
      [xOB + 14, cxB, xOB + wOB - 14].forEach(function (rx) {
        left += '<circle cx="' + rx.toFixed(1) + '" cy="' + (yOB + hOB - 14).toFixed(1) + '" r="3.6" fill="' + compC + '"/>';
      });
      var yNewBar = g.bWrap === "top" ? (yNB + 14) : (yNB + hNB - 14);
      [xNB + 14, cxB, xNB + wNB - 14].forEach(function (rx) {
        left += '<circle cx="' + rx.toFixed(1) + '" cy="' + yNewBar.toFixed(1) + '" r="4.0" fill="' + rebarC + '"/>';
      });
      var txB = xNB + wNB + 20;
      left += '<text x="' + txB.toFixed(1) + '" y="' + (yNB + 28) + '" fill="' + accent + '" font-size="10" font-weight="700">新增' + res.params.conc1 + ' dh=' + g.dh + '</text>';
      left += '<text x="' + txB.toFixed(1) + '" y="' + (yNB + 50) + '" fill="' + loadC + '" font-size="10">凿毛界面+抗剪植筋</text>';
      left += '<text x="' + txB.toFixed(1) + '" y="' + (yNB + 72) + '" fill="' + rebarC + '" font-size="10">新增筋 As1=' + g.As1 + 'mm²</text>';
      left += '<text x="' + txB.toFixed(1) + '" y="' + (yNB + 94) + '" fill="' + compC + '" font-size="10">原纵筋 As0=' + g.As0 + 'mm²</text>';
      left += svgDimH(xNB, xNB + wNB, yNB - 16, "b=" + g.b, dimC, yNB, false);
      left += svgDimV(yNB, yNB + hNB, xNB - 20, "h=" + g.h, dimC, xNB, "left");
      left += '<text x="12" y="' + (H1 - 8) + '" fill="' + compC + '" font-size="10" font-weight="700">原Mu₀=' + fx(c.Mu0, 1) + ' → 加固后Mu=' + fx(c.Mu, 1) + 'kN·m (+' + fx(c.gainM, 1) + '%)</text>';

      // 右图：抗弯/抗剪/结合面水平剪力对照
      right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">梁加固前后承载力与结合面</text>';
      var bx2 = 30, mw2 = 250;
      var mMaxB = Math.max(c.Mu, f.M, 1);
      right += '<text x="' + bx2 + '" y="56" fill="' + txtC + '" font-size="10" font-weight="700">正截面抗弯 Mu (kN·m)</text>';
      right += '<rect x="' + bx2 + '" y="64" width="' + clamp(c.Mu0 / mMaxB * mw2, 20, mw2).toFixed(1) + '" height="15" fill="' + concS + '" fill-opacity="0.72"/>';
      right += '<text x="' + bx2 + '" y="93" fill="' + dimC + '" font-size="10">原梁 Mu0=' + fx(c.Mu0, 1) + '</text>';
      right += '<rect x="' + bx2 + '" y="101" width="' + clamp(c.Mu / mMaxB * mw2, 20, mw2).toFixed(1) + '" height="15" fill="' + accent + '" fill-opacity="0.85"/>';
      right += '<text x="' + bx2 + '" y="130" fill="' + accent + '" font-size="10" font-weight="700">加固后 Mu=' + fx(c.Mu, 1) + ' ≥ M=' + fx(f.M, 0) + '</text>';

      var vMaxB = Math.max(c.Vu, f.V, 1);
      right += '<text x="' + bx2 + '" y="164" fill="' + txtC + '" font-size="10" font-weight="700">斜截面抗剪 Vu (kN)</text>';
      right += '<rect x="' + bx2 + '" y="172" width="' + clamp(c.Vb0 / vMaxB * mw2, 20, mw2).toFixed(1) + '" height="14" fill="' + concS + '" fill-opacity="0.72"/>';
      right += '<text x="' + bx2 + '" y="198" fill="' + dimC + '" font-size="10">原梁 Vb0=' + fx(c.Vb0, 1) + '</text>';
      right += '<rect x="' + bx2 + '" y="206" width="' + clamp(c.Vu / vMaxB * mw2, 20, mw2).toFixed(1) + '" height="14" fill="' + compC + '" fill-opacity="0.85"/>';
      right += '<text x="' + bx2 + '" y="232" fill="' + compC + '" font-size="10" font-weight="700">加固后 Vu=' + fx(c.Vu, 1) + ' ≥ V=' + fx(f.V, 0) + '</text>';
      right += '<text x="' + bx2 + '" y="266" fill="' + loadC + '" font-size="10" font-weight="600">结合面 τj=' + fx(c.tauJ, 2) + 'MPa · 需界面筋 ' + fx(c.AsdReqPerM, 0) + 'mm²/m</text>';
      right += '<text x="170" y="' + (H2 - 8) + '" text-anchor="middle" fill="' + dimC + '" font-size="10">新增受拉筋 αs=0.90 · 新增受压砼 αc=0.80</text>';
    } else {
      // 楼板叠合层
      left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">楼板叠合层详图 (' + (g.sSide === "top" ? "板顶叠合" : "板底喷射") + ' · ' + g.h0 + '→' + g.h + 'mm)</text>';
      var x0S = 68, swS = 340, y0S = 96;
      var hNewPx = clamp(g.dh * 0.9, 32, 62), hOldPx = clamp(g.h0 * 0.9, 68, 108);
      var yOld = g.sSide === "top" ? (y0S + hNewPx) : y0S;
      var yNew = g.sSide === "top" ? y0S : (y0S + hOldPx);
      left += '<rect x="' + x0S + '" y="' + yOld + '" width="' + swS + '" height="' + hOldPx + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      left += '<rect x="' + x0S + '" y="' + yNew + '" width="' + swS + '" height="' + hNewPx + '" fill="' + newConcF + '" stroke="' + accent + '" stroke-width="1.6"/>';
      var yIfS = g.sSide === "top" ? yOld : yNew;
      left += '<line x1="' + x0S + '" y1="' + yIfS + '" x2="' + (x0S + swS) + '" y2="' + yIfS + '" stroke="' + loadC + '" stroke-width="1.8" stroke-dasharray="5,3"/>';
      // 梅花拉结植筋示意
      [x0S + 56, x0S + 170, x0S + 284].forEach(function (dx) {
        left += '<line x1="' + dx + '" y1="' + (yIfS - 20) + '" x2="' + dx + '" y2="' + (yIfS + 20) + '" stroke="' + loadC + '" stroke-width="2.2"/>';
      });
      // 原底筋与新配网筋
      for (var bi = 0; bi < 6; bi++) {
        var bxS = x0S + 34 + bi * 54;
        left += '<circle cx="' + bxS + '" cy="' + (yOld + hOldPx - 14) + '" r="3.6" fill="' + compC + '"/>';
        left += '<circle cx="' + bxS + '" cy="' + (yNew + hNewPx * 0.5) + '" r="3.4" fill="' + rebarC + '"/>';
      }
      left += svgDimV(yOld, yOld + hOldPx, x0S - 18, "h0=" + g.h0, dimC, x0S, "left");
      left += svgDimV(yNew, yNew + hNewPx, x0S + swS + 16, "dh=" + g.dh, accent, x0S + swS, "right");
      left += '<text x="12" y="' + (H1 - 8) + '" fill="' + compC + '" font-size="10" font-weight="700">原Mu₀=' + fx(c.Mu0, 1) + ' → 叠合后Mu=' + fx(c.Mu, 1) + 'kN·m/m (+' + fx(c.gainM, 1) + '%)</text>';

      right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">楼板叠合性能与构造要点</text>';
      right += '<text x="28" y="72" fill="' + txtC + '" font-size="11" font-weight="700">叠合后总板厚 h = ' + g.h + ' mm</text>';
      right += '<text x="28" y="102" fill="' + accent + '" font-size="10" font-weight="700">正截面抗弯：Mu=' + fx(c.Mu, 2) + ' ≥ M=' + fx(f.M, 2) + ' kN·m/m</text>';
      right += '<text x="28" y="132" fill="' + compC + '" font-size="10">原板抗弯基准：Mu₀=' + fx(c.Mu0, 2) + ' kN·m/m</text>';
      right += '<text x="28" y="162" fill="' + loadC + '" font-size="10">结合面水平剪应力：τj=' + fx(c.tauJ, 2) + ' ≤ ' + fx(c.tauJLim, 2) + ' MPa</text>';
      right += '<text x="28" y="198" fill="' + dimC + '" font-size="10">构造要求：原板面人工凿毛+界面剂</text>';
      right += '<text x="28" y="222" fill="' + dimC + '" font-size="10">叠合层配双向 φ8@150~200 抗裂网</text>';
      right += '<text x="28" y="246" fill="' + dimC + '" font-size="10">梅花形植入 φ8@500 界面拉结短筋</text>';
    }

    left += '</svg>'; right += '</svg>';
    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderRetroEncaseSVG(res, pal, viewMode) {
    var g = res.geom, c = res.calc, f = res.forces, ang = res.ang;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var accent = pal.accent || "#60a5fa", dimC = pal.dim || "#94a3b8", txtC = pal.text || "#e2e8f0";
    var W1 = 480, H1 = 316, W2 = 340, H2 = 316;

    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';

    if (res.encMode === "col") {
      // 左图：外包型钢柱横断面（原柱 + 原筋 + 四角L角钢 + 胶缝 + 四周外焊缀板）
      left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">湿式外包型钢柱横断面 (4×' + ang.label + ' + 缀板' + g.bBat + '×' + g.tBat + ')</text>';
      var sc = Math.min(168 / g.b, 168 / g.h);
      var bw = clamp(g.b * sc, 112, 168), bh = clamp(g.h * sc, 112, 168);
      var cx = 204, cy = 152, x0 = cx - bw * 0.5, y0 = cy - bh * 0.5;
      var leg = clamp(ang.B * sc, 24, 42), thk = 6.5;

      // 外围缀板箍圈
      left += '<rect x="' + (x0 - 8).toFixed(1) + '" y="' + (y0 - 8).toFixed(1) + '" width="' + (bw + 16).toFixed(1) + '" height="' + (bh + 16).toFixed(1) + '" fill="none" stroke="' + accent + '" stroke-width="3.2"/>';
      // 原混凝土柱
      left += '<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      // 原箍筋与纵筋
      left += '<rect x="' + (x0 + 12).toFixed(1) + '" y="' + (y0 + 12).toFixed(1) + '" width="' + (bw - 24).toFixed(1) + '" height="' + (bh - 24).toFixed(1) + '" rx="3" fill="none" stroke="' + compC + '" stroke-width="1.2"/>';
      [[x0 + 16, y0 + 16], [cx, y0 + 16], [x0 + bw - 16, y0 + 16], [x0 + 16, y0 + bh - 16], [cx, y0 + bh - 16], [x0 + bw - 16, y0 + bh - 16]].forEach(function (pt) {
        left += '<circle cx="' + pt[0].toFixed(1) + '" cy="' + pt[1].toFixed(1) + '" r="3.4" fill="' + compC + '"/>';
      });
      // 四角 L 形等边角钢（高亮红橙色实体 L 形）
      var drawCornerAngle = function (ax, ay, sx, sy) {
        var pts = [
          [ax, ay], [ax + sx * leg, ay], [ax + sx * leg, ay + sy * thk],
          [ax + sx * thk, ay + sy * thk], [ax + sx * thk, ay + sy * leg], [ax, ay + sy * leg]
        ].map(function (pt) { return pt[0].toFixed(1) + ',' + pt[1].toFixed(1); }).join(" ");
        return '<polygon points="' + pts + '" fill="' + rebarC + '" stroke="' + txtC + '" stroke-width="0.9"/>';
      };
      left += drawCornerAngle(x0 - 5, y0 - 5, 1, 1);
      left += drawCornerAngle(x0 + bw + 5, y0 - 5, -1, 1);
      left += drawCornerAngle(x0 - 5, y0 + bh + 5, 1, -1);
      left += drawCornerAngle(x0 + bw + 5, y0 + bh + 5, -1, -1);

      var txR = x0 + bw + 22;
      left += '<text x="' + txR.toFixed(1) + '" y="' + (y0 + 22).toFixed(1) + '" fill="' + rebarC + '" font-size="10" font-weight="700">四角 ' + ang.label + '</text>';
      left += '<text x="' + txR.toFixed(1) + '" y="' + (y0 + 44).toFixed(1) + '" fill="' + accent + '" font-size="10" font-weight="700">缀板 ' + g.bBat + '×' + g.tBat + '</text>';
      left += '<text x="' + txR.toFixed(1) + '" y="' + (y0 + 66).toFixed(1) + '" fill="' + loadC + '" font-size="10">' + (res.isWet ? '灌注A级结构胶' : '干式无胶外包') + '</text>';
      left += '<text x="' + txR.toFixed(1) + '" y="' + (y0 + 88).toFixed(1) + '" fill="' + compC + '" font-size="10">αa=' + fx(c.alphaA, 2) + ' · ψsc=' + fx(c.psiSc, 2) + '</text>';
      left += svgDimH(x0, x0 + bw, y0 - 20, "b=" + g.b, dimC, y0, false);
      left += svgDimV(y0, y0 + bh, x0 - 22, "h=" + g.h, dimC, x0, "left");
      left += '<text x="12" y="' + (H1 - 8) + '" fill="' + compC + '" font-size="10" font-weight="700">原Mu₀=' + fx(c.origCol.Mu, 0) + ' → 外包后Mu=' + fx(c.newCol.Mu, 0) + 'kN·m · μN=' + fx(c.muN0, 2) + '→' + fx(c.muN1, 2) + '</text>';

      // 右图：柱立面骨架详图（通长角钢 + 加密区/非加密区缀板 + N/M/V + s ≤ min(20r,500)）
      right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">柱立面角钢与缀板骨架 (s=' + g.sBat + 'mm)</text>';
      var rx = 122, rw = 96, ry0 = 64, rh = 198, ry1 = ry0 + rh;
      right += '<rect x="' + rx + '" y="' + ry0 + '" width="' + rw + '" height="' + rh + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.3"/>';
      // 左右通长角钢立面
      right += '<rect x="' + (rx - 4) + '" y="' + ry0 + '" width="11" height="' + rh + '" fill="' + rebarC + '" fill-opacity="0.82" stroke="' + txtC + '" stroke-width="0.8"/>';
      right += '<rect x="' + (rx + rw - 7) + '" y="' + ry0 + '" width="11" height="' + rh + '" fill="' + rebarC + '" fill-opacity="0.82" stroke="' + txtC + '" stroke-width="0.8"/>';
      // 沿柱高缀板（两端加密 + 中部 sBat）
      [ry0 + 10, ry0 + 28, ry0 + 62, ry0 + 98, ry0 + 134, ry0 + 168, ry0 + 186].forEach(function (by) {
        right += '<rect x="' + (rx - 6) + '" y="' + by + '" width="' + (rw + 12) + '" height="9" fill="' + accent + '" stroke="' + txtC + '" stroke-width="0.8"/>';
      });
      // N, M, V 箭头
      right += svgArrow(rx + rw * 0.5, 30, rx + rw * 0.5, ry0 - 2, loadC, 2.2);
      right += '<text x="' + (rx + rw * 0.5 + 8) + '" y="44" fill="' + loadC + '" font-size="10" font-weight="700">N=' + fx(f.N, 0) + 'kN</text>';
      if (f.M > 0.1) {
        right += svgMomentArc(rx + rw * 0.5, ry0 - 2, 20, rebarC, "M=" + fx(f.M, 0), rx + rw * 0.5 - 26, 44, "end");
      }
      if (f.V > 0.1) {
        right += svgArrow(rx - 42, ry0 + 40, rx - 8, ry0 + 40, loadC, 2);
        right += '<text x="' + (rx - 46) + '" y="' + (ry0 + 43) + '" text-anchor="end" fill="' + loadC + '" font-size="10" font-weight="700">V=' + fx(f.V, 0) + '</text>';
      }
      right += svgDimV(ry0 + 66, ry0 + 102, rx + rw + 20, "s=" + g.sBat, accent, rx + rw + 6, "right");
      right += '<text x="170" y="' + (H2 - 22) + '" text-anchor="middle" fill="' + accent + '" font-size="10" font-weight="600">缀板间距上限 min(20r,500)=' + g.sBatLim + 'mm</text>';
      right += '<text x="170" y="' + (H2 - 7) + '" text-anchor="middle" fill="' + dimC + '" font-size="10">柱端节点区缀板按 0.5s 加密焊接</text>';
    } else {
      // 梁湿式外包角钢 + U形缀板
      left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">梁湿式外包角钢横断面 (2×' + ang.label + ')</text>';
      var scBm = Math.min(132 / g.b, 174 / g.h);
      var bwB = clamp(g.b * scBm, 82, 134), bhB = clamp(g.h * scBm, 122, 178);
      var cxBm = 194, y0Bm = 58, x0Bm = cxBm - bwB * 0.5, y1Bm = y0Bm + bhB;
      var legB = clamp(ang.B * scBm, 22, 36), thkB = 6;
      left += '<rect x="' + x0Bm.toFixed(1) + '" y="' + y0Bm + '" width="' + bwB.toFixed(1) + '" height="' + bhB.toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      // 底部双角钢
      var dAng = function (ax, ay, sx) {
        var pts = [[ax, ay], [ax + sx * legB, ay], [ax + sx * legB, ay - thkB], [ax + sx * thkB, ay - thkB], [ax + sx * thkB, ay - legB], [ax, ay - legB]]
          .map(function (pt) { return pt[0].toFixed(1) + ',' + pt[1].toFixed(1); }).join(" ");
        return '<polygon points="' + pts + '" fill="' + rebarC + '" stroke="' + txtC + '" stroke-width="0.9"/>';
      };
      left += dAng(x0Bm - 4, y1Bm + 4, 1);
      left += dAng(x0Bm + bwB + 4, y1Bm + 4, -1);
      // U形缀板 + 顶部压条锚栓
      var yUB = y0Bm + 22;
      left += '<path d="M ' + (x0Bm - 6).toFixed(1) + ' ' + yUB + ' L ' + (x0Bm - 6).toFixed(1) + ' ' + (y1Bm + 6).toFixed(1) + ' L ' + (x0Bm + bwB + 6).toFixed(1) + ' ' + (y1Bm + 6).toFixed(1) + ' L ' + (x0Bm + bwB + 6).toFixed(1) + ' ' + yUB + '" fill="none" stroke="' + accent + '" stroke-width="2.6"/>';
      left += '<rect x="' + (x0Bm - 12).toFixed(1) + '" y="' + (yUB - 6) + '" width="10" height="12" fill="' + loadC + '"/>';
      left += '<rect x="' + (x0Bm + bwB + 2).toFixed(1) + '" y="' + (yUB - 6) + '" width="10" height="12" fill="' + loadC + '"/>';
      var txR2 = x0Bm + bwB + 24;
      left += '<text x="' + txR2.toFixed(1) + '" y="' + (yUB + 3) + '" fill="' + loadC + '" font-size="10" font-weight="600">顶部压条+锚栓</text>';
      left += '<text x="' + txR2.toFixed(1) + '" y="' + (y1Bm - 18) + '" fill="' + accent + '" font-size="10">U形缀板 ' + g.bBat + '×' + g.tBat + '</text>';
      left += '<text x="' + txR2.toFixed(1) + '" y="' + (y1Bm + 4) + '" fill="' + rebarC + '" font-size="10" font-weight="700">底双角钢 ' + ang.label + '</text>';
      left += svgDimH(x0Bm, x0Bm + bwB, y0Bm - 16, "b=" + g.b, dimC, y0Bm, false);
      left += svgDimV(y0Bm, y1Bm, x0Bm - 22, "h=" + g.h, dimC, x0Bm, "left");
      left += '<text x="12" y="' + (H1 - 8) + '" fill="' + compC + '" font-size="10" font-weight="700">原Mu₀=' + fx(c.Mu0, 1) + ' → 加固后Mu=' + fx(c.Mu, 1) + 'kN·m (+' + fx(c.gainM, 1) + '%)</text>';

      // 右图：梁立面外包角钢与U形缀板
      right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">梁立面外包骨架 (s=' + g.sBat + 'mm)</text>';
      var rxB = 34, rwB = 272, ry0B = 82, rhB = 128, ry1B = ry0B + rhB;
      right += '<rect x="' + rxB + '" y="' + ry0B + '" width="' + rwB + '" height="' + rhB + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      right += '<rect x="' + rxB + '" y="' + (ry1B - 12) + '" width="' + rwB + '" height="14" fill="' + rebarC + '" fill-opacity="0.82" stroke="' + txtC + '" stroke-width="0.8"/>';
      right += '<rect x="' + (rxB + 10) + '" y="' + (ry0B + 14) + '" width="' + (rwB - 20) + '" height="9" fill="' + loadC + '" fill-opacity="0.78"/>';
      for (var j = 0; j < 5; j++) {
        var bxJ = rxB + 24 + j * 54;
        right += '<rect x="' + bxJ + '" y="' + (ry0B + 16) + '" width="14" height="' + (rhB - 14) + '" fill="' + accent + '" fill-opacity="0.62" stroke="' + accent + '" stroke-width="1"/>';
      }
      right += svgDimH(rxB + 31, rxB + 85, ry1B + 22, "s=" + g.sBat + "mm", accent, ry1B, true);
      right += '<text x="170" y="274" text-anchor="middle" fill="' + txtC + '" font-size="10" font-weight="600">滞后 εa0=' + fx(c.epsA0 * 1e3, 2) + '‰ · ψa=' + fx(c.psiA, 2) + '</text>';
      right += '<text x="170" y="' + (H2 - 8) + '" text-anchor="middle" fill="' + compC + '" font-size="10">抗剪 Vu=' + fx(c.Vu, 1) + ' ≥ V=' + fx(f.V, 0) + 'kN</text>';
    }

    left += '</svg>'; right += '</svg>';
    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  /* ==================== 6. KPI 与详细计算书 ==================== */

  function renderRetroEnlargeKpi(r) {
    var c = r.calc;
    if (r.enlMode === "col") {
      return [
        { sec: "sec-main", label: "组合偏压Mu", val: fx(c.newCol.Mu, 1) + " kN·m", sub: "需 ≥" + fx(r.forces.MdesTot, 1) + "kN·m", ok: r.checks[0].ok },
        { sec: "sec-main", label: "轴压比改善", val: fx(c.muN1, 3), sub: "原 μN0=" + fx(c.muN0, 3), ok: r.checks[1].ok },
        { sec: "sec-main", label: "斜截面抗剪", val: fx(c.VuCol, 1) + " kN", sub: "目标 V=" + fx(r.forces.V, 0) + "kN", ok: r.checks[2].ok },
        { sec: "sec-main", label: "截面尺寸",   val: r.geom.b + "×" + r.geom.h, sub: "原 " + r.geom.b0 + "×" + r.geom.h0, ok: r.checks[3].ok && r.checks[4].ok },
        { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §5.4", ok: r.ok }
      ];
    }
    if (r.enlMode === "beam") {
      return [
        { sec: "sec-main", label: "组合抗弯Mu", val: fx(c.Mu, 1) + " kN·m", sub: "原 " + fx(c.Mu0, 1) + " (+" + fx(c.gainM, 1) + "%)", ok: r.checks[0].ok },
        { sec: "sec-main", label: "斜截面抗剪", val: fx(c.Vu, 1) + " kN", sub: "原 " + fx(c.Vb0, 1) + "kN", ok: r.checks[2].ok },
        { sec: "sec-main", label: "结合面抗剪", val: fx(c.tauJ, 2) + " MPa", sub: "需筋" + fx(c.AsdReqPerM, 0) + "mm²/m", ok: r.checks[3].ok },
        { sec: "sec-main", label: "受压区高度", val: fx(c.xNew, 1) + " mm", sub: "限值 " + fx(c.xLim, 0) + "mm", ok: r.checks[1].ok },
        { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §5.2~5", ok: r.ok }
      ];
    }
    return [
      { sec: "sec-main", label: "叠合抗弯Mu", val: fx(c.Mu, 2) + " kN·m/m", sub: "原 " + fx(c.Mu0, 2) + " (+" + fx(c.gainM, 1) + "%)", ok: r.checks[0].ok },
      { sec: "sec-main", label: "结合面剪力", val: fx(c.tauJ, 2) + " MPa", sub: "限值 " + fx(c.tauJLim, 2) + "MPa", ok: r.checks[1].ok },
      { sec: "sec-main", label: "叠合层厚",   val: r.geom.dh + " mm", sub: "总厚 " + r.geom.h + "mm", ok: r.checks[2].ok },
      { sec: "sec-main", label: "新混凝土",   val: r.params.conc1, sub: "原 " + r.params.conc0, ok: r.checks[3].ok },
      { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §5", ok: r.ok }
    ];
  }

  function renderRetroEncaseKpi(r) {
    var c = r.calc;
    if (r.encMode === "col") {
      return [
        { sec: "sec-main", label: "外包偏压Mu", val: fx(c.newCol.Mu, 1) + " kN·m", sub: "需 ≥" + fx(r.forces.MdesTot, 1), ok: r.checks[0].ok },
        { sec: "sec-main", label: "轴压比改善", val: fx(c.muN1, 3), sub: "原 μN0=" + fx(c.muN0, 3), ok: r.checks[1].ok },
        { sec: "sec-main", label: "缀板抗剪Vu", val: fx(c.Vu, 1) + " kN", sub: "缀板贡献 " + fx(c.Vbat, 0) + "kN", ok: r.checks[2].ok },
        { sec: "sec-main", label: "缀板间距s",  val: r.geom.sBat + " mm", sub: "上限 " + r.geom.sBatLim + "mm", ok: r.checks[3].ok },
        { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §8", ok: r.ok }
      ];
    }
    return [
      { sec: "sec-main", label: "外包抗弯Mu", val: fx(c.Mu, 1) + " kN·m", sub: "原 " + fx(c.Mu0, 1) + " (+" + fx(c.gainM, 1) + "%)", ok: r.checks[0].ok },
      { sec: "sec-main", label: "角钢折减ψa", val: fx(c.psiA, 2), sub: "εa0=" + fx(c.epsA0 * 1e3, 2) + "‰", ok: true },
      { sec: "sec-main", label: "防超筋x",    val: fx(c.xB, 1) + " mm", sub: "限值 " + fx(c.xLim, 0) + "mm", ok: r.checks[1].ok },
      { sec: "sec-main", label: "U缀板抗剪",  val: fx(c.Vu, 1) + " kN", sub: "目标 V=" + fx(r.forces.V, 0) + "kN", ok: r.checks[2].ok },
      { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §8.2", ok: r.ok }
    ];
  }

  function renderRetroEnlargeCalcHtml(r, mode) {
    var isDetail = mode === "detail", g = r.geom, c = r.calc;
    var titleMap = { col: "混凝土柱增大截面加固", beam: "混凝土梁增大截面加固", slab: "楼板叠合层增大截面加固" };
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>' + titleMap[r.enlMode] + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部 " + r.checks.length + " 项满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>GB 50367-2013 第5章 · GB 55021-2021</span><span><b>混凝土：</b>原' + esc(r.params.conc0) + ' → 新增' + esc(r.params.conc1) + '</span><span><b>利用系数：</b>αcs=0.80 · αs=0.90</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 增大截面加固验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    if (r.enlMode === "col") {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、组合柱正截面偏压与斜截面受剪计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 截面几何、二阶效应与原柱基准", "GB 50367-2013 §5.4.2 / GB 50010 §6.2.4", [
          '原柱 <code>' + g.b0 + '×' + g.h0 + 'mm</code> → 加固后 <b><code>' + g.b + '×' + g.h + 'mm</code></b>（<code>l₀=' + fx(g.l0 / 1000, 2) + 'm</code>）；附加偏心距 <code>ea=' + fx(r.forces.ea, 1) + 'mm</code>，<code>ηns=' + fx(r.forces.etaNs, 3) + '</code>，计算控制弯矩 <b><code>Mdes=' + fx(r.forces.MdesTot, 1) + ' kN·m</code></b>',
          '原柱基准：<code>Nmax0=' + fx(c.origCol.Nmax, 0) + ' kN</code>，给定轴力下 <code>Mu0=' + fx(c.origCol.Mu, 1) + ' kN·m</code>，原轴压比 <code>μN0=' + fx(c.muN0, 3) + '</code>'
        ]) +
        eqStep("2. 组合截面偏压（αcs=0.80, αs=0.90）与抗剪", "GB 50367 §5.4.1~5.4.4", [
          '新增混凝土及受压新增筋乘 <code>αcs=0.80</code>，受拉新增筋乘 <code>αs=0.90</code>，数值积分求得 <code>x=' + fx(c.newCol.x, 1) + 'mm</code>（' + (c.newCol.isLargeEcc ? '大偏压' : '小偏压') + '）',
          '组合柱承载力：<b><code>Mu=' + fx(c.newCol.Mu, 1) + ' kN·m</code></b> ≥ <code>Mdes=' + fx(r.forces.MdesTot, 1) + ' kN·m</code> ' + badge(r.checks[0].ok) + '；<code>Nmax=' + fx(c.newCol.Nmax, 0) + ' kN</code>（+' + fx(c.nGainPct, 1) + '%），轴压比降至 <b><code>μN1=' + fx(c.muN1, 3) + '</code></b> ' + badge(r.checks[1].ok),
          '柱斜截面受剪：<code>Vu = Vc + Vsv = ' + fx(c.VcCol, 1) + ' + ' + fx(c.VsvCol, 1) + ' = <b>' + fx(c.VuCol, 1) + ' kN</b></code> ≥ <code>V=' + fx(r.forces.V, 1) + ' kN</code> ' + badge(r.checks[2].ok)
        ]) + '</div></div>');
    } else if (r.enlMode === "beam") {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、组合梁抗弯、抗剪与新旧结合面验算</h3><div class="tbx-formula-box">' +
        eqStep("1. 正截面组合受弯（αs=0.90 / αc=0.80）", "GB 50367-2013 §5.2.1~5.2.2", [
          '原梁 <code>' + g.b0 + '×' + g.h0 + 'mm</code> 抗弯基准 <code>Mu₀=' + fx(c.Mu0, 1) + ' kN·m</code>；加固后 <code>' + g.b + '×' + g.h + 'mm</code>（<code>h₀=' + g.h0New + 'mm</code>）',
          '受压区高度 <code>x=' + fx(c.xNew, 1) + ' ≤ ξbh₀=' + fx(c.xLim, 1) + ' mm</code> ' + badge(r.checks[1].ok) + '；组合抗弯 <b><code>Mu=' + fx(c.Mu, 1) + ' kN·m</code></b> ≥ <code>M=' + fx(r.forces.M, 1) + ' kN·m</code>（+' + fx(c.gainM, 1) + '%） ' + badge(r.checks[0].ok)
        ]) +
        eqStep("2. 斜截面受剪与新旧结合面抗剪植筋", "GB 50367 §5.3.2 & §5.5", [
          '抗剪：<code>Vu = Vb₀ + Vadd = ' + fx(c.Vb0, 1) + ' + ' + fx(c.Vadd, 1) + ' = <b>' + fx(c.Vu, 1) + ' kN</b></code> ≥ <code>V=' + fx(r.forces.V, 1) + ' kN</code> ' + badge(r.checks[2].ok),
          '新旧结合面水平剪应力：<code>τj = V / (b₀·0.87h₀) = <b>' + fx(c.tauJ, 2) + ' MPa</b></code>（纯凿毛限值 <code>0.5ft0=' + fx(c.tauJConc, 2) + ' MPa</code>）',
          '界面抗剪植筋需求 <code>Asd=' + fx(c.AsdReqPerM, 0) + ' mm²/m</code> ≤ 实配贯穿新增箍/植筋 <code>' + fx(c.AsdProvPerM, 0) + ' mm²/m</code> ' + badge(r.checks[3].ok)
        ]) + '</div></div>');
    } else {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、楼板叠合层正截面与结合面计算</h3><div class="tbx-formula-box">' +
        eqStep("叠合板抗弯与结合面受剪", "GB 50367-2013 §5.2 & §5.5", [
          '原板 <code>h₀=' + g.h0 + 'mm</code> 抗弯基准 <code>Mu₀=' + fx(c.Mu0, 2) + ' kN·m/m</code> → 叠合后 <code>h=' + g.h + 'mm</code>，<b><code>Mu=' + fx(c.Mu, 2) + ' kN·m/m</code></b> ≥ <code>' + fx(r.forces.M, 2) + ' kN·m/m</code> ' + badge(r.checks[0].ok),
          '结合面水平剪应力 <code>τj=' + fx(c.tauJ, 2) + ' ≤ 0.5ft0=' + fx(c.tauJLim, 2) + ' MPa</code> ' + badge(r.checks[1].ok)
        ]) + '</div></div>');
    }

    h.push('<div class="tbx-sec" id="sec-sum"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 增大截面加固验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  function renderRetroEncaseCalcHtml(r, mode) {
    var isDetail = mode === "detail", g = r.geom, c = r.calc, ang = r.ang;
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>' + (r.encMode === "col" ? "混凝土柱外粘型钢（湿式外包钢）加固" : "混凝土梁湿式外包角钢加固") + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部 " + r.checks.length + " 项满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>GB 50367-2013 第8章 · GB 55021-2021</span><span><b>型钢：</b>' + esc(ang.label) + ' ' + esc(r.params.steelGrade) + ' (A₁=' + ang.A1 + 'mm², r=' + ang.rMin + 'mm)</span><span><b>利用系数：</b>αa=' + fx(c.alphaA, 2) + '</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 外包型钢加固验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    if (r.encMode === "col") {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、外包型钢柱组合偏压、缀板抗剪与局部稳定</h3><div class="tbx-formula-box">' +
        eqStep("1. 组合偏心受压承载力（αa=" + fx(c.alphaA, 2) + "）", "GB 50367-2013 §8.2.1~8.2.2", [
          '四角等边角钢 <code>4×' + ang.label + '</code>（单侧 <code>Aa=' + g.AaSide + ' mm²</code>，<code>fa=' + r.st.fa + ' MPa</code>），套箍约束提高系数 <code>ψsc=' + fx(c.psiSc, 3) + '</code>',
          '偏心距增大系数 <code>ηns=' + fx(r.forces.etaNs, 3) + '</code>，控制设计弯矩 <code>Mdes=' + fx(r.forces.MdesTot, 1) + ' kN·m</code>',
          '原柱承载力 <code>Mu₀=' + fx(c.origCol.Mu, 1) + ' kN·m</code>（<code>Nmax0=' + fx(c.origCol.Nmax, 0) + ' kN</code>）→ 外包钢后 <b><code>Mu=' + fx(c.newCol.Mu, 1) + ' kN·m</code></b>（<code>Nmax=' + fx(c.newCol.Nmax, 0) + ' kN</code>，+' + fx(c.nGainPct, 1) + '%） ' + badge(r.checks[0].ok),
          '等效轴压比由 <code>μN0=' + fx(c.muN0, 3) + '</code> 改善至 <b><code>μN1=' + fx(c.muN1, 3) + '</code></b> ' + badge(r.checks[1].ok)
        ]) +
        eqStep("2. 缀板抗剪与角钢单肢局部稳定构造", "GB 50367 §8.2.5 & §8.3.1/8.3.5", [
          '原柱抗剪 <code>Vc₀=' + fx(c.Vc0, 1) + ' kN</code>，缀板（<code>' + g.bBat + '×' + g.tBat + '@' + g.sBat + 'mm</code>）抗剪贡献 <code>Vbat = 0.9·fa·(2·b·t/s)·h₀ = <b>' + fx(c.Vbat, 1) + ' kN</b></code>',
          '总抗剪 <b><code>Vu=' + fx(c.Vu, 1) + ' kN</code></b> ≥ <code>V=' + fx(r.forces.V, 1) + ' kN</code>（截面上限 <code>' + fx(c.Vlim, 0) + ' kN</code>） ' + badge(r.checks[2].ok),
          '缀板间距强条：<code>s=' + g.sBat + ' mm</code> ≤ <code>min(20r, 500) = min(20×' + ang.rMin + ', 500) = <b>' + g.sBatLim + ' mm</b></code> ' + badge(r.checks[3].ok)
        ]) + '</div></div>');
    } else {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、梁湿式外包角钢抗弯与 U 形缀板抗剪</h3><div class="tbx-formula-box">' +
        eqStep("1. 二次受力抗弯计算", "GB 50367-2013 §8.2.3 & §9.2", [
          '原梁基准 <code>Mu₀=' + fx(c.Mu0, 1) + ' kN·m</code>；初始弯矩 <code>M₀k=' + fx(r.forces.M0k, 1) + ' kN·m</code> → 滞后应变 <code>εa0=' + fx(c.epsA0 * 1e3, 3) + '‰</code>，利用系数 <b><code>ψa=' + fx(c.psiA, 3) + '</code></b>',
          '受压区高度 <code>x=' + fx(c.xB, 1) + ' ≤ 0.85ξbh₀=' + fx(c.xLim, 1) + ' mm</code> ' + badge(r.checks[1].ok) + '；外包后抗弯 <b><code>Mu=' + fx(c.Mu, 1) + ' kN·m</code></b> ≥ <code>M=' + fx(r.forces.M, 1) + ' kN·m</code>（+' + fx(c.gainM, 1) + '%） ' + badge(r.checks[0].ok)
        ]) +
        eqStep("2. U 形缀板抗剪计算", "GB 50367 §8.2.5 & §9.3", [
          '<code>Vu = Vc₀ + Vbat = ' + fx(c.Vc0, 1) + ' + ' + fx(c.Vbat, 1) + ' = <b>' + fx(c.Vu, 1) + ' kN</b></code> ≥ <code>V=' + fx(r.forces.V, 1) + ' kN</code> ' + badge(r.checks[2].ok)
        ]) + '</div></div>');
    }

    h.push('<div class="tbx-sec" id="sec-sum"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 外包型钢加固验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  var api = {
    ANGLE_LIB: ANGLE_LIB,
    defaultRetroEnlargeParams: defaultRetroEnlargeParams,
    calcRetroEnlarge: calcRetroEnlarge,
    renderRetroEnlargeSVG: renderRetroEnlargeSVG,
    renderRetroEnlargeKpi: renderRetroEnlargeKpi,
    renderRetroEnlargeCalcHtml: renderRetroEnlargeCalcHtml,
    defaultRetroEncaseParams: defaultRetroEncaseParams,
    calcRetroEncase: calcRetroEncase,
    renderRetroEncaseSVG: renderRetroEncaseSVG,
    renderRetroEncaseKpi: renderRetroEncaseKpi,
    renderRetroEncaseCalcHtml: renderRetroEncaseCalcHtml
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameRetroSectionToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
