/* FrameLab 结构加固工具箱模块 A：粘贴纤维复合材 (retro_cfrp) & 粘贴钢板 (retro_steelplate)
 * 严格依据：GB 50367-2013《混凝土结构加固设计规范》第 9、10 章 & GB 55021-2021
 * 贴合 PKPM-JG / YJK-JG 加固模块：二次受力滞后应变 εf0/εsp0、强度利用系数 ψf/ψsp、多层折减 km、
 * 0.85ξb 防超筋、40% 增幅预警、剥离与端部锚固、碳布 vs 粘钢一键等效方案对比、精细双联 SVG 与可人工校核详算书。
 */
(function (global) {
  "use strict";

  var CONC = {
    C15: { fc: 7.2,  ft: 0.91, Ec: 22000, a1: 1.0, b1: 0.80, fvBond: 0.60 },
    C20: { fc: 9.6,  ft: 1.10, Ec: 25500, a1: 1.0, b1: 0.80, fvBond: 0.70 },
    C25: { fc: 11.9, ft: 1.27, Ec: 28000, a1: 1.0, b1: 0.80, fvBond: 0.80 },
    C30: { fc: 14.3, ft: 1.43, Ec: 30000, a1: 1.0, b1: 0.80, fvBond: 0.90 },
    C35: { fc: 16.7, ft: 1.57, Ec: 31500, a1: 1.0, b1: 0.80, fvBond: 0.98 },
    C40: { fc: 19.1, ft: 1.71, Ec: 32500, a1: 1.0, b1: 0.80, fvBond: 1.05 },
    C45: { fc: 21.1, ft: 1.80, Ec: 33500, a1: 1.0, b1: 0.80, fvBond: 1.12 },
    C50: { fc: 23.1, ft: 1.89, Ec: 34500, a1: 1.0, b1: 0.80, fvBond: 1.18 }
  };
  var REBAR = {
    HPB300: { fy: 270, Es: 210000, xib: 0.576, sym: "Φ" },
    HRB335: { fy: 300, Es: 200000, xib: 0.550, sym: "Φ" },
    HRB400: { fy: 360, Es: 200000, xib: 0.518, sym: "Φ" },
    HRB500: { fy: 435, Es: 200000, xib: 0.482, sym: "Φ" }
  };
  var STEEL_PLATE = {
    Q235: { fy: 235, fsp: 215, Es: 206000 },
    Q355: { fy: 355, fsp: 305, Es: 206000 }
  };
  // GB 50367-2013 表4.3.4-1/2 常用碳纤维复合材设计指标（重要构件 A 级胶）
  var CFRP_MAT = {
    cloth_300: { label: "高强I级碳布 300g/m²", isPlate: false, ff: 1600, Ef: 230000, tf: 0.167, efu: 0.015 },
    cloth_200: { label: "高强I级碳布 200g/m²", isPlate: false, ff: 1600, Ef: 230000, tf: 0.111, efu: 0.015 },
    cloth_II:  { label: "高强II级碳布 300g/m²", isPlate: false, ff: 1400, Ef: 210000, tf: 0.167, efu: 0.014 },
    plate_12:  { label: "I级碳纤维板 1.2mm",   isPlate: true,  ff: 1600, Ef: 160000, tf: 1.200, efu: 0.012 },
    plate_14:  { label: "I级碳纤维板 1.4mm",   isPlate: true,  ff: 1600, Ef: 160000, tf: 1.400, efu: 0.012 }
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

  // 辅助：计算原矩形双筋梁抗弯承载力 Mu0（kN·m）与开裂截面中性轴 x0
  function calcOrigFlex(b, h, as, asp, cc, rb, As0, As0p) {
    var h0 = h - as;
    var x0_u = (rb.fy * As0 - rb.fy * As0p) / Math.max(cc.a1 * cc.fc * b, 1);
    var xLim0 = rb.xib * h0;
    var xEff = clamp(x0_u, 2 * asp, xLim0);
    var Mu0;
    if (x0_u < 2 * asp) {
      Mu0 = (rb.fy * As0 * (h0 - asp)) / 1e6;
    } else if (x0_u > xLim0) {
      Mu0 = (cc.a1 * cc.fc * b * xLim0 * (h0 - 0.5 * xLim0) + rb.fy * As0p * (h0 - asp)) / 1e6;
    } else {
      Mu0 = (cc.a1 * cc.fc * b * x0_u * (h0 - 0.5 * x0_u) + rb.fy * As0p * (h0 - asp)) / 1e6;
    }
    // 弹性开裂截面中性轴 x_cr（用于二次受力滞后应变）
    var alphaE = rb.Es / cc.Ec;
    var rho = As0 / Math.max(b * h0, 1);
    var xCr = h0 * (Math.sqrt(Math.pow(alphaE * rho, 2) + 2 * alphaE * rho) - alphaE * rho);
    return { h0: h0, x0_u: xEff, Mu0: Math.max(0, Mu0), xCr: clamp(xCr, 0.12 * h0, 0.55 * h0) };
  }

  // 辅助：原梁斜截面抗剪承载力 Vb0（kN）
  function calcOrigShear(b, h0, cc, rbStir, stirDia, stirLegs, stirSp, lam, isConcLoad) {
    var Asv = stirLegs * Math.PI * stirDia * stirDia * 0.25;
    var coefC = isConcLoad ? (1.75 / (clamp(lam, 1.5, 3.0) + 1.0)) : 0.70;
    var Vc = (coefC * cc.ft * b * h0) / 1000;
    var Vsv = (rbStir.fy * (Asv / Math.max(stirSp, 50)) * h0) / 1000;
    return { Asv: Asv, coefC: coefC, Vc: Vc, Vsv: Vsv, Vb0: Vc + Vsv };
  }

  /* ==================== 1. 粘贴碳纤维复合材加固 (retro_cfrp · GB 50367 §10) ==================== */

  function defaultRetroCfrpParams() {
    return {
      cfrpMode: "beam_flex",   // 'beam_flex' (梁板受弯) | 'beam_shear' (梁受剪) | 'col_confine' (柱环向约束抗剪)
      conc: "C25",             // 原构件实测混凝土强度等级（强条 ≥ C15）
      rebar: "HRB400",         // 原纵筋牌号
      stirGrade: "HPB300",     // 原箍筋牌号
      // 原截面与实配钢筋
      b: 250, h: 550, as: 40, asp: 35,
      As0: 942,                // 原受拉纵筋面积 mm²（如 3Φ20=942）
      As0p: 402,               // 原受压纵筋面积 mm²（如 2Φ16=402）
      stirDia: 8, stirLegs: 2, stirSp: 200,
      // 荷载（双阶段二次受力）
      M0k: 65,                 // 加固前初始弯矩标准值 kN·m（=0 为完全卸载）
      M: 200,                  // 加固后弯矩设计值 kN·m
      V: 220,                  // 加固后剪力设计值 kN
      N: 1650,                 // 柱轴力设计值 kN（col_confine 用）
      isConcLoad: false,       // 集中荷载主导（影响斜截面剪跨比 λ）
      lambda: 2.0,             // 剪跨比 λ
      // 碳纤维复合材参数
      cfrpType: "cloth_300",   // 'cloth_300' | 'cloth_200' | 'cloth_II' | 'plate_12' | 'plate_14'
      nf: 2,                   // 粘贴层数（布 1~4 层，板 1~2 层）
      bf: 200,                 // 受弯底面粘贴宽度 mm
      glueGrade: "A",          // 结构胶等级 'A' | 'B'
      tempC: 45,               // 长期使用环境温度 ℃（≤60℃）
      // 受剪条带参数
      wrapType: "u_anchor",    // 'closed' (封闭包裹) | 'u_anchor' (U形箍+压条) | 'u_plain' (普通U形箍)
      wf: 100,                 // 条带宽度 mm
      sf: 200,                 // 条带中心距 mm
      // 柱环向约束参数
      colB: 450, colH: 450, rc: 25, nfCol: 2, wfCol: 200, sfCol: 200
    };
  }

  function calcRetroCfrp(raw) {
    var p = Object.assign(defaultRetroCfrpParams(), raw || {});
    var mode = p.cfrpMode || "beam_flex";
    var cc = CONC[p.conc] || CONC.C25;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var rbS = REBAR[p.stirGrade] || REBAR.HPB300;
    var cf = CFRP_MAT[p.cfrpType] || CFRP_MAT.cloth_300;
    var epsCu = 0.0033;
    var tempC = num(p.tempC, 45);
    var concOkMin = cc.fc >= 7.19; // GB 50367 §10.1.3 >= C15
    var tempOk = tempC <= 60;
    var glueOk = p.glueGrade === "A";

    /* ---------- A. 梁/板正截面受弯加固（GB 50367 §10.2） ---------- */
    if (mode === "beam_flex") {
      var b = Math.max(120, num(p.b, 250)), h = Math.max(100, num(p.h, 550));
      var as = clamp(num(p.as, 40), 20, 120), asp = clamp(num(p.asp, 35), 20, 100);
      var As0 = Math.max(50, num(p.As0, 942)), As0p = Math.max(0, num(p.As0p, 402));
      var M0k = Math.max(0, num(p.M0k, 65)), M = Math.max(1, num(p.M, 215));
      var nf = clamp(Math.round(num(p.nf, 2)), 1, cf.isPlate ? 2 : 4);
      var bf = clamp(num(p.bf, Math.min(b, 200)), 40, b);
      var orig = calcOrigFlex(b, h, as, asp, cc, rb, As0, As0p);
      var h0 = orig.h0;

      // 多层/厚度折减系数 km（GB 50367 §10.2.4）
      var km = cf.isPlate ? 1.0 : clamp(1.16 - (nf * cf.Ef * cf.tf) / 308000, 0.55, 0.90);
      var Af = nf * cf.tf * bf;           // 实际总截面积 mm²
      var Afe = Af * km;                  // 有效截面积 mm²
      var epsF_des = Math.min(cf.ff / cf.Ef, 0.010); // 碳纤维拉应变设计值 [εf] ≤ 0.010

      // 二次受力滞后应变 εf0（GB 50367 §10.2.3 / PKPM 开裂截面换算）
      var z0 = h0 - orig.xCr / 3;
      var sigS0 = M0k > 1e-3 ? (M0k * 1e6) / Math.max(As0 * z0, 1) : 0;
      var epsS0 = sigS0 / rb.Es;
      var epsF0 = epsS0 * ((h - orig.xCr) / Math.max(h0 - orig.xCr, 20));

      // 联立求解受压区高度 x 与强度利用系数 ψf（牛顿/二分迭代，保证轴力与平截面完全自洽）
      var xLimF = 0.85 * rb.xib * h0; // GB 50367 §10.2.2：0.85ξb·h0
      var solvePsi = function (xVal) {
        var epsF_lim = 0.8 * epsCu * (h / Math.max(xVal, 10)) - epsCu - epsF0;
        return clamp(epsF_lim / Math.max(epsF_des, 1e-6), 0, 1.0);
      };
      var lo = 5, hi = h * 0.85;
      for (var it = 0; it < 36; it++) {
        var xm = 0.5 * (lo + hi);
        var psiM = solvePsi(xm);
        var Fcomp = cc.a1 * cc.fc * b * xm + rb.fy * As0p;
        var Ftens = rb.fy * As0 + psiM * cf.ff * Afe;
        if (Fcomp < Ftens) { lo = xm; } else { hi = xm; }
      }
      var x = 0.5 * (lo + hi);
      var psiF = solvePsi(x);
      var xOk = x <= xLimF + 1e-3;
      var xUse = Math.min(x, xLimF);
      var psiUse = solvePsi(xUse);
      var Mu;
      if (xUse < 2 * asp) {
        Mu = (rb.fy * As0 * (h0 - asp) + psiUse * cf.ff * Afe * (h - asp)) / 1e6;
      } else {
        Mu = (cc.a1 * cc.fc * b * xUse * (h - 0.5 * xUse) + rb.fy * As0p * (h - asp) - rb.fy * As0 * (h - h0)) / 1e6;
      }
      var capOk = Mu + 1e-3 >= M;
      var gainPct = orig.Mu0 > 1e-3 ? ((Mu - orig.Mu0) / orig.Mu0) * 100 : 0;
      var gainWarn = gainPct > 40.0; // GB 50367 §10.2.5 不宜超过 40%
      var flexMinOk = psiUse >= 0.35; // 利用率过低提示需先卸载或换方案

      // 同截面粘钢等效对比（Q235 4mm 钢板等效拉力对比）
      var Fcf = psiUse * cf.ff * Afe; // N
      var eqPlateW = Math.min(b, Math.ceil((Fcf / (0.85 * 215 * 4)) / 10) * 10);
      var eqPlateT = eqPlateW >= b ? Math.ceil(Fcf / (0.85 * 215 * b)) : 4;
      var eqCompare = "等效粘钢参考：Q235 " + eqPlateW + "×" + Math.min(eqPlateT, 10) + "mm 钢板（约 " + fx(eqPlateW * Math.min(eqPlateT, 10) * 0.00785, 1) + " kg/m）vs 碳纤 " + nf + "层×" + bf + "mm（" + fx(Af, 1) + " mm²）";

      var checks = [
        { id: "cap",   name: "加固后正截面抗弯 Mu ≥ M", val: fx(Mu, 1) + " kN·m", lim: "≥" + fx(M, 1) + " kN·m", ratio: M / Math.max(Mu, 1e-3), ok: capOk },
        { id: "xib",   name: "防超筋 x ≤ 0.85ξb·h₀",    val: fx(x, 1) + " mm",    lim: "≤" + fx(xLimF, 1) + " mm", ratio: x / Math.max(xLimF, 1), ok: xOk },
        { id: "gain",  name: "承载力增幅控制 (≤40%建议)", val: "+" + fx(gainPct, 1) + "%", lim: "原Mu₀=" + fx(orig.Mu0, 1) + "kN·m", ratio: clamp(gainPct / 40, 0, 1.2), ok: !gainWarn },
        { id: "const", name: "基面/胶级/耐温构造",        val: p.conc + "·" + p.glueGrade + "胶·" + tempC + "℃", lim: "≥C15·A级·≤60℃", ratio: Math.max(tempC / 60, glueOk ? 0.5 : 1.2), ok: concOkMin && glueOk && tempOk }
      ];
      var fCnt = checks.filter(function (c) { return !c.ok; }).length;
      var adv = [];
      if (!capOk) { adv.push("受弯承载力不足（Mu=" + fx(Mu, 1) + " < M=" + fx(M, 1) + " kN·m），建议增加粘贴层数/宽度或先卸除部分活载降低 εf0。"); }
      if (!xOk) { adv.push("受压区高度超 0.85ξb·h₀ 限值（超筋风险），请改用增大截面法或在受压区补强。"); }
      if (gainWarn) { adv.push("GB 50367 §10.2.5：碳纤维受弯提高幅度已达 +" + fx(gainPct, 1) + "%（>40%），务必同步复核斜截面受剪并增设端部U形箍压条！"); }
      if (!flexMinOk) { adv.push("二次受力导致碳纤维强度利用系数偏低（ψf=" + fx(psiUse, 2) + "），建议施工前尽量卸载支撑以减小滞后应变 εf0。"); }
      if (!glueOk || !tempOk) { adv.push("重要承重结构必须采用安全性鉴定合格的 A 级结构胶，且长期使用环境温度不应超过 60℃（高温区须做防火隔热层）。"); }
      adv.push(eqCompare);
      if (fCnt === 0) { adv.unshift("粘贴碳纤维受弯加固（" + cf.label + " " + nf + "层×" + bf + "mm，ψf=" + fx(psiUse, 2) + "，承载力提升 +" + fx(gainPct, 1) + "%）全部验算通过。"); }

      return {
        memberType: "retro_cfrp", cfrpMode: "beam_flex", params: p, cc: cc, rb: rb, cf: cf,
        geom: { b: b, h: h, h0: h0, as: as, asp: asp, As0: As0, As0p: As0p, nf: nf, bf: bf, Af: Af, Afe: Afe, km: km },
        forces: { M0k: M0k, M: M },
        calc: { orig: orig, epsCu: epsCu, epsF_des: epsF_des, sigS0: sigS0, epsS0: epsS0, epsF0: epsF0, x: x, xLimF: xLimF, psiF: psiUse, Mu0: orig.Mu0, Mu: Mu, gainPct: gainPct, eqCompare: eqCompare },
        checks: checks, failCount: fCnt, ok: fCnt === 0, advices: adv
      };
    }

    /* ---------- B. 梁斜截面受剪加固（GB 50367 §10.3） ---------- */
    if (mode === "beam_shear") {
      var bS = Math.max(120, num(p.b, 250)), hS = Math.max(180, num(p.h, 550));
      var asS = clamp(num(p.as, 40), 20, 120), h0S = hS - asS;
      var V = Math.max(1, num(p.V, 220));
      var sDia = Number(p.stirDia) || 8, sLegs = clamp(Math.round(num(p.stirLegs, 2)), 2, 6), sSp = clamp(num(p.stirSp, 200), 60, 400);
      var origV = calcOrigShear(bS, h0S, cc, rbS, sDia, sLegs, sSp, num(p.lambda, 2.0), !!p.isConcLoad);
      var nfS = clamp(Math.round(num(p.nf, 2)), 1, cf.isPlate ? 2 : 4);
      var wf = clamp(num(p.wf, 100), 40, 300), sf = clamp(num(p.sf, 200), wf, 400);
      var wType = p.wrapType || "u_anchor";
      var psiVb = wType === "closed" ? 0.85 : (wType === "u_anchor" ? 0.70 : 0.55);
      var ffv = Math.min(0.56 * cf.ff, 900); // GB 50367 §10.3.3 碳纤维抗剪设计强度上限
      var hfEff = wType === "closed" ? h0S : (h0S - 40);
      var Afv = 2 * nfS * cf.tf * wf; // 双肢条带截面积 mm²
      var Vf = (psiVb * ffv * (Afv / sf) * hfEff) / 1000; // kN
      var Vu = origV.Vb0 + Vf;
      var Vlim = (0.25 * 1.0 * cc.fc * bS * h0S) / 1000; // GB 50367 §10.3.2 截面限制条件
      var spLim = Math.min(250, 2 * wf, h0S * 0.5);
      var capOkS = Vu + 1e-3 >= V;
      var secOkS = V <= Vlim + 1e-3;
      var spOkS = sf <= spLim + 1e-3;
      var gainV = origV.Vb0 > 1e-3 ? ((Vu - origV.Vb0) / origV.Vb0) * 100 : 0;

      var checksS = [
        { id: "vcap",  name: "斜截面受剪承载力 Vu ≥ V",   val: fx(Vu, 1) + " kN",    lim: "≥" + fx(V, 1) + " kN", ratio: V / Math.max(Vu, 1), ok: capOkS },
        { id: "vsec",  name: "防斜压截面限制 V ≤ 0.25fcbh₀", val: fx(V, 1) + " kN",   lim: "≤" + fx(Vlim, 1) + " kN", ratio: V / Math.max(Vlim, 1), ok: secOkS },
        { id: "vsp",   name: "条带间距构造 sf ≤ min(2wf,250)", val: sf + " mm",       lim: "≤" + fx(spLim, 0) + " mm", ratio: sf / Math.max(spLim, 1), ok: spOkS },
        { id: "const", name: "基面/胶级/耐温构造",          val: p.conc + "·" + p.glueGrade + "胶·" + tempC + "℃", lim: "≥C15·A级·≤60℃", ratio: Math.max(tempC / 60, glueOk ? 0.5 : 1.2), ok: concOkMin && glueOk && tempOk }
      ];
      var fS = checksS.filter(function (c) { return !c.ok; }).length;
      var advS = [];
      if (!secOkS) { advS.push("剪力超过 0.25·fc·b·h₀ 截面防斜压上限，粘贴纤维无法解决斜压破坏，必须改用增大截面法！"); }
      if (!capOkS) { advS.push("抗剪承载力不足，请增加条带宽度 wf、加密间距 sf、增加层数或采用封闭/加压条锚固提高 ψvb。"); }
      if (!spOkS) { advS.push("纤维条带间距 sf 超过构造限值 " + fx(spLim, 0) + "mm，请加密条带。"); }
      if (fS === 0) { advS.push("碳纤维斜截面受剪加固（" + (wType === "closed" ? "封闭箍" : (wType === "u_anchor" ? "U形箍+上端压条" : "普通U形箍")) + " wf=" + wf + "@sf=" + sf + "，抗剪提升 +" + fx(gainV, 1) + "%）全部验算通过。"); }

      return {
        memberType: "retro_cfrp", cfrpMode: "beam_shear", params: p, cc: cc, rb: rb, rbS: rbS, cf: cf,
        geom: { b: bS, h: hS, h0: h0S, as: asS, nf: nfS, wf: wf, sf: sf, wType: wType, hfEff: hfEff, Afv: Afv, spLim: spLim, stirDia: sDia, stirLegs: sLegs, stirSp: sSp },
        forces: { V: V },
        calc: { origV: origV, psiVb: psiVb, ffv: ffv, Vf: Vf, Vb0: origV.Vb0, Vu: Vu, Vlim: Vlim, gainV: gainV },
        checks: checksS, failCount: fS, ok: fS === 0, advices: advS
      };
    }

    /* ---------- C. 柱环向包裹约束延性与受剪加固（GB 50367 §10.8） ---------- */
    var bC = Math.max(250, num(p.colB, 450)), hC = Math.max(250, num(p.colH, 450));
    var rc = clamp(num(p.rc, 25), 10, 80);
    var nfC = clamp(Math.round(num(p.nfCol, 2)), 1, 6);
    var wfC = clamp(num(p.wfCol, 200), 80, 400), sfC = clamp(num(p.sfCol, 200), wfC, 400);
    var NC = Math.max(10, num(p.N, 1650)), VC = Math.max(0, num(p.V, 220));
    var sDiaC = Number(p.stirDia) || 8, sLegsC = clamp(Math.round(num(p.stirLegs, 2)), 2, 6), sSpC = clamp(num(p.stirSp, 200), 60, 400);
    var h0C = hC - 40;
    var origVC = calcOrigShear(bC, h0C, cc, rbS, sDiaC, sLegsC, sSpC, 2.0, false);

    // GB 50367 §10.8.2 矩形柱有效约束系数 kc 与约束混凝土强度 fcc
    var kc = clamp(1 - (Math.pow(bC - 2 * rc, 2) + Math.pow(hC - 2 * rc, 2)) / (3 * bC * hC), 0.15, 0.90);
    var epsFe = Math.min(0.004, 0.5 * cf.efu);
    var tEffCol = nfC * cf.tf * (wfC / sfC);
    var fl = (2 * tEffCol * cf.Ef * epsFe) / Math.sqrt(bC * bC + hC * hC); // MPa 横向约束应力
    var fcc = cc.fc * (1 + 2.0 * kc * fl / cc.fc);
    var muN0 = (NC * 1000) / (cc.fc * bC * hC);
    var muN1 = (NC * 1000) / (fcc * bC * hC);
    var axialOk = muN1 <= 0.85 + 1e-4; // 常规二级抗震框架柱轴压比限值参考 0.85

    var ffvC = Math.min(0.56 * cf.ff, 900);
    var VfC = (0.85 * ffvC * (2 * nfC * cf.tf * wfC / sfC) * h0C) / 1000;
    var VuC = origVC.Vb0 + VfC;
    var VlimC = (0.20 * cc.fc * bC * h0C) / 1000; // 柱抗震截面限制
    var rcOk = rc >= 20; // GB 50367 §10.8.4 柱角倒角半径 ≥ 20mm
    var checksC = [
      { id: "axial", name: "环向约束后等效轴压比 μN1", val: fx(muN1, 3) + " (原" + fx(muN0, 3) + ")", lim: "fcc=" + fx(fcc, 1) + " MPa", ratio: muN1 / 0.85, ok: axialOk },
      { id: "vcol",  name: "柱封闭环向抗剪 Vu ≥ V",    val: fx(VuC, 1) + " kN", lim: "≥" + fx(VC, 1) + " kN", ratio: VC / Math.max(VuC, 1), ok: VuC + 1e-3 >= VC },
      { id: "rc",    name: "柱角倒角半径 rc ≥ 20mm",   val: rc + " mm",         lim: "≥20 mm (防纤维折断)", ratio: 20 / Math.max(rc, 1), ok: rcOk },
      { id: "const", name: "基面/胶级/耐温构造",        val: p.conc + "·" + p.glueGrade + "胶·" + tempC + "℃", lim: "≥C15·A级·≤60℃", ratio: Math.max(tempC / 60, glueOk ? 0.5 : 1.2), ok: concOkMin && glueOk && tempOk }
    ];
    var fC = checksC.filter(function (c) { return !c.ok; }).length;
    var advC = [];
    if (!rcOk) { advC.push("柱角打磨倒角半径 rc=" + rc + "mm < 20mm，易引起碳纤维应力集中折断，GB 50367 §10.8.4 规定必须 ≥ 20mm！"); }
    if (!axialOk) { advC.push("约束后轴压比仍偏高（μN1=" + fx(muN1, 2) + "），碳布仅提升延性与抗剪，建议改用增大截面或湿式外包型钢。"); }
    if (VuC < VC) { advC.push("柱抗剪不足，请增加环向包裹层数或改全高连续粘贴（wf = sf）。"); }
    if (fC === 0) { advC.push("柱环向包裹碳纤维（" + nfC + "层，kc=" + fx(kc, 2) + "，等效 fcc 提升至 " + fx(fcc, 1) + "MPa，轴压比由 " + fx(muN0, 2) + " 降至 " + fx(muN1, 2) + "）全部验算通过。"); }

    return {
      memberType: "retro_cfrp", cfrpMode: "col_confine", params: p, cc: cc, rb: rb, rbS: rbS, cf: cf,
      geom: { b: bC, h: hC, h0: h0C, rc: rc, nf: nfC, wf: wfC, sf: sfC, stirDia: sDiaC, stirLegs: sLegsC, stirSp: sSpC },
      forces: { N: NC, V: VC },
      calc: { kc: kc, epsFe: epsFe, fl: fl, fcc: fcc, muN0: muN0, muN1: muN1, origV: origVC, Vf: VfC, Vb0: origVC.Vb0, Vu: VuC, Vlim: VlimC },
      checks: checksC, failCount: fC, ok: fC === 0, advices: advC
    };
  }

  /* ==================== 2. 粘贴钢板加固 (retro_steelplate · GB 50367 §9) ==================== */

  function defaultRetroSteelPlateParams() {
    return {
      spMode: "beam_flex",     // 'beam_flex' (梁板粘钢受弯) | 'beam_shear' (梁粘钢U形箍受剪)
      conc: "C25",             // 原混凝土（≥ C15）
      rebar: "HRB400",
      stirGrade: "HPB300",
      b: 250, h: 550, as: 40, asp: 35,
      As0: 942, As0p: 402,
      stirDia: 8, stirLegs: 2, stirSp: 200,
      M0k: 65,                 // 初始弯矩标准值 kN·m
      M: 210,                  // 目标设计弯矩 kN·m
      V: 240,                  // 目标设计剪力 kN
      isConcLoad: false, lambda: 2.0,
      // 粘贴钢板参数
      plateGrade: "Q235",      // 'Q235' | 'Q355'
      bondMethod: "manual",    // 'manual' (人工涂胶 t≤5mm) | 'inject' (压力注胶 t≤10mm)
      bsp: 150,                // 受弯钢板宽度 mm
      tsp: 4,                  // 钢板厚度 mm
      anchorEnd: "u_hoop",     // 'u_hoop' (端部U形箍板+锚栓) | 'bolt_only' (端锚栓压条)
      glueGrade: "A",
      tempC: 45,
      // 受剪箍板参数
      wrapType: "u_anchor",    // 'u_anchor' (U形钢箍+顶压条锚栓) | 'closed' (封闭钢箍)
      wsp: 80,                 // 箍板宽度 mm
      tspV: 4,                 // 箍板厚度 mm
      ssp: 160                 // 箍板中心间距 mm
    };
  }

  function calcRetroSteelPlate(raw) {
    var p = Object.assign(defaultRetroSteelPlateParams(), raw || {});
    var mode = p.spMode || "beam_flex";
    var cc = CONC[p.conc] || CONC.C25;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var rbS = REBAR[p.stirGrade] || REBAR.HPB300;
    var sp = STEEL_PLATE[p.plateGrade] || STEEL_PLATE.Q235;
    var epsCu = 0.0033;
    var tempC = num(p.tempC, 45);
    var concOkMin = cc.fc >= 7.19;
    var tempOk = tempC <= 60;
    var glueOk = p.glueGrade === "A";

    if (mode === "beam_flex") {
      var b = Math.max(120, num(p.b, 250)), h = Math.max(100, num(p.h, 550));
      var as = clamp(num(p.as, 40), 20, 120), asp = clamp(num(p.asp, 35), 20, 100);
      var As0 = Math.max(50, num(p.As0, 942)), As0p = Math.max(0, num(p.As0p, 402));
      var M0k = Math.max(0, num(p.M0k, 65)), M = Math.max(1, num(p.M, 225));
      var bsp = clamp(num(p.bsp, Math.min(b, 200)), 50, b);
      var tsp = clamp(num(p.tsp, 4), 2, 12);
      var tLim = p.bondMethod === "inject" ? 10 : 5; // GB 50367 §9.4.2 人工涂胶≤5mm / 压力注胶≤10mm
      var Asp = bsp * tsp;
      var orig = calcOrigFlex(b, h, as, asp, cc, rb, As0, As0p);
      var h0 = orig.h0;

      // 二次受力钢板滞后应变 εsp0（GB 50367 §9.2.9）
      var z0 = h0 - orig.xCr / 3;
      var sigS0 = M0k > 1e-3 ? (M0k * 1e6) / Math.max(As0 * z0, 1) : 0;
      var epsSp0 = (sigS0 / rb.Es) * ((h - orig.xCr) / Math.max(h0 - orig.xCr, 20));
      var epsYsp = sp.fsp / sp.Es;

      // 联立求解受压区高度 x 与钢板强度折减系数 ψsp（GB 50367 §9.2.3）
      var xLimSp = 0.85 * rb.xib * h0;
      var solvePsiSp = function (xVal) {
        var epsSp = 0.8 * epsCu * (h / Math.max(xVal, 10)) - epsCu - epsSp0;
        return clamp(epsSp / Math.max(epsYsp, 1e-6), 0, 1.0);
      };
      var lo = 5, hi = h * 0.85;
      for (var it = 0; it < 36; it++) {
        var xm = 0.5 * (lo + hi);
        var psiM = solvePsiSp(xm);
        var Fc = cc.a1 * cc.fc * b * xm + rb.fy * As0p;
        var Ft = rb.fy * As0 + psiM * sp.fsp * Asp;
        if (Fc < Ft) { lo = xm; } else { hi = xm; }
      }
      var x = 0.5 * (lo + hi);
      var xOk = x <= xLimSp + 1e-3;
      var xUse = Math.min(x, xLimSp);
      var psiSp = solvePsiSp(xUse);
      var Mu;
      if (xUse < 2 * asp) {
        Mu = (rb.fy * As0 * (h0 - asp) + psiSp * sp.fsp * Asp * (h - asp)) / 1e6;
      } else {
        Mu = (cc.a1 * cc.fc * b * xUse * (h - 0.5 * xUse) + rb.fy * As0p * (h - asp) - rb.fy * As0 * (h - h0)) / 1e6;
      }
      var capOk = Mu + 1e-3 >= M;
      var gainPct = orig.Mu0 > 1e-3 ? ((Mu - orig.Mu0) / orig.Mu0) * 100 : 0;
      var gainWarn = gainPct > 40.0;
      var tOk = (tsp >= 2) && (tsp <= tLim);
      // 端部粘结锚固长度需求 la,sp（GB 50367 §9.2.7）
      var laSp = Math.max(Math.ceil((2 * psiSp * sp.fsp * tsp) / Math.max(cc.fvBond, 0.5)), 200 * tsp, 500);

      // 同截面碳纤维等效方案横向对比
      var Fsp = psiSp * sp.fsp * Asp;
      var eqLayers = clamp(Math.ceil(Fsp / (0.85 * 0.85 * 1600 * 0.167 * Math.min(b, bsp))), 1, 5);
      var eqCompare = "等效碳布参考：高强I级300g碳布 " + eqLayers + "层×" + bsp + "mm vs 粘钢 " + p.plateGrade + " " + bsp + "×" + tsp + "mm（" + fx(Asp * 0.00785, 1) + " kg/m）";

      var checks = [
        { id: "cap",   name: "加固后正截面抗弯 Mu ≥ M",   val: fx(Mu, 1) + " kN·m", lim: "≥" + fx(M, 1) + " kN·m", ratio: M / Math.max(Mu, 1e-3), ok: capOk },
        { id: "xib",   name: "防超筋 x ≤ 0.85ξb·h₀",      val: fx(x, 1) + " mm",    lim: "≤" + fx(xLimSp, 1) + " mm", ratio: x / Math.max(xLimSp, 1), ok: xOk },
        { id: "tsp",   name: "钢板厚度限制 (" + (p.bondMethod === "inject" ? "注胶≤10" : "涂胶≤5") + ")", val: tsp + " mm", lim: "2~" + tLim + " mm", ratio: tsp / tLim, ok: tOk },
        { id: "gain",  name: "承载力增幅控制 (≤40%建议)",  val: "+" + fx(gainPct, 1) + "%", lim: "原Mu₀=" + fx(orig.Mu0, 1) + "kN·m", ratio: clamp(gainPct / 40, 0, 1.2), ok: !gainWarn },
        { id: "const", name: "基面/胶级/耐温构造",          val: p.conc + "·" + p.glueGrade + "胶·" + tempC + "℃", lim: "≥C15·A级·≤60℃", ratio: Math.max(tempC / 60, glueOk ? 0.5 : 1.2), ok: concOkMin && glueOk && tempOk }
      ];
      var fCnt = checks.filter(function (c) { return !c.ok; }).length;
      var adv = [];
      if (!capOk) { adv.push("粘钢受弯承载力不足，请加宽/加厚钢板或升级至 Q355 钢板（注意涂胶厚度限制）。"); }
      if (!xOk) { adv.push("受压区高度超 0.85ξb·h₀，禁止继续单纯加厚底板，请改用增大截面或受压区补强。"); }
      if (!tOk) { adv.push("GB 50367 §9.4.2：人工涂胶钢板厚不应大于 5mm；超过 5mm 必须改用压力注胶工艺（≤10mm）！"); }
      if (gainWarn) { adv.push("受弯增幅 +" + fx(gainPct, 1) + "% 超过 40%，请同步验算斜截面受剪并在端锚区加设不少于 2 道 U 形箍板与锚栓。"); }
      adv.push("钢板端部需设延伸锚固长度 la≥" + laSp + "mm，并配 U 形钢箍板 + 锚栓压条防止端部剥离。");
      adv.push(eqCompare);
      if (fCnt === 0) { adv.unshift("粘贴钢板受弯加固（" + p.plateGrade + " " + bsp + "×" + tsp + "mm，ψsp=" + fx(psiSp, 2) + "，承载力提升 +" + fx(gainPct, 1) + "%）全部验算通过。"); }

      return {
        memberType: "retro_steelplate", spMode: "beam_flex", params: p, cc: cc, rb: rb, sp: sp,
        geom: { b: b, h: h, h0: h0, as: as, asp: asp, As0: As0, As0p: As0p, bsp: bsp, tsp: tsp, Asp: Asp, tLim: tLim, laSp: laSp },
        forces: { M0k: M0k, M: M },
        calc: { orig: orig, epsCu: epsCu, epsYsp: epsYsp, epsSp0: epsSp0, x: x, xLimSp: xLimSp, psiSp: psiSp, Mu0: orig.Mu0, Mu: Mu, gainPct: gainPct, eqCompare: eqCompare },
        checks: checks, failCount: fCnt, ok: fCnt === 0, advices: adv
      };
    }

    // 梁斜截面粘钢 U 形箍/封闭箍抗剪（GB 50367 §9.3）
    var bV = Math.max(120, num(p.b, 250)), hV = Math.max(180, num(p.h, 550));
    var asV = clamp(num(p.as, 40), 20, 120), h0V = hV - asV;
    var Vv = Math.max(1, num(p.V, 240));
    var sDiaV = Number(p.stirDia) || 8, sLegsV = clamp(Math.round(num(p.stirLegs, 2)), 2, 6), sSpV = clamp(num(p.stirSp, 200), 60, 400);
    var origVV = calcOrigShear(bV, h0V, cc, rbS, sDiaV, sLegsV, sSpV, num(p.lambda, 2.0), !!p.isConcLoad);
    var wsp = clamp(num(p.wsp, 80), 40, 200), tspV = clamp(num(p.tspV, 4), 2, 8), ssp = clamp(num(p.ssp, 160), wsp, 350);
    var wTypeV = p.wrapType || "u_anchor";
    var psiVbV = wTypeV === "closed" ? 0.85 : 0.70; // GB 50367 §9.3.1 禁止仅两侧粘贴竖条，必须封闭或U形加压条锚栓
    var hsp = wTypeV === "closed" ? h0V : (h0V - 40);
    var AspV = 2 * wsp * tspV;
    var Vsp = (psiVbV * sp.fsp * (AspV / ssp) * hsp) / 1000;
    var VuV = origVV.Vb0 + Vsp;
    var VlimV = (0.25 * cc.fc * bV * h0V) / 1000;
    var spLimV = Math.min(250, 2 * wsp, h0V * 0.5);
    var gainVV = origVV.Vb0 > 1e-3 ? ((VuV - origVV.Vb0) / origVV.Vb0) * 100 : 0;

    var checksV = [
      { id: "vcap",  name: "粘钢斜截面抗剪 Vu ≥ V",       val: fx(VuV, 1) + " kN",    lim: "≥" + fx(Vv, 1) + " kN", ratio: Vv / Math.max(VuV, 1), ok: VuV + 1e-3 >= Vv },
      { id: "vsec",  name: "防斜压截面限制 V ≤ 0.25fcbh₀", val: fx(Vv, 1) + " kN",     lim: "≤" + fx(VlimV, 1) + " kN", ratio: Vv / Math.max(VlimV, 1), ok: Vv <= VlimV + 1e-3 },
      { id: "vsp",   name: "箍板间距构造 s ≤ min(2w,250)", val: ssp + " mm",           lim: "≤" + fx(spLimV, 0) + " mm", ratio: ssp / Math.max(spLimV, 1), ok: ssp <= spLimV + 1e-3 },
      { id: "tsp",   name: "箍板厚 3~6mm 构造",           val: tspV + " mm",           lim: "3~6 mm", ratio: tspV < 3 ? 3 / tspV : tspV / 6, ok: tspV >= 3 && tspV <= 6 },
      { id: "const", name: "基面/胶级/耐温构造",           val: p.conc + "·" + p.glueGrade + "胶·" + tempC + "℃", lim: "≥C15·A级·≤60℃", ratio: Math.max(tempC / 60, glueOk ? 0.5 : 1.2), ok: concOkMin && glueOk && tempOk }
    ];
    var fV = checksV.filter(function (c) { return !c.ok; }).length;
    var advV = [];
    if (Vv > VlimV) { advV.push("设计剪力超过 0.25·fc·b·h₀ 斜压上限，必须增大截面！"); }
    if (VuV < Vv) { advV.push("抗剪不足，请加宽箍板 wsp、加密间距 ssp 或改用封闭钢箍/Q355 钢板。"); }
    if (ssp > spLimV) { advV.push("箍板中心距超过构造限值 " + fx(spLimV, 0) + "mm，请加密。"); }
    advV.push("GB 50367 §9.3.1：严禁仅在梁两侧粘贴竖向钢条受剪，U 形箍板顶端必须设通长钢压条并用锚栓可靠锚固于梁顶受压区。");
    if (fV === 0) { advV.unshift("粘钢 U 形/封闭箍抗剪加固（" + p.plateGrade + " " + wsp + "×" + tspV + "@" + ssp + "mm，抗剪提升 +" + fx(gainVV, 1) + "%）全部验算通过。"); }

    return {
      memberType: "retro_steelplate", spMode: "beam_shear", params: p, cc: cc, rb: rb, rbS: rbS, sp: sp,
      geom: { b: bV, h: hV, h0: h0V, as: asV, wsp: wsp, tspV: tspV, ssp: ssp, wType: wTypeV, hsp: hsp, AspV: AspV, spLim: spLimV, stirDia: sDiaV, stirLegs: sLegsV, stirSp: sSpV },
      forces: { V: Vv },
      calc: { origV: origVV, psiVb: psiVbV, Vsp: Vsp, Vb0: origVV.Vb0, Vu: VuV, Vlim: VlimV, gainV: gainVV },
      checks: checksV, failCount: fV, ok: fV === 0, advices: advV
    };
  }

  /* ==================== 3. 精细双联 SVG 工程详图 ==================== */

  function renderFlexRetroSVG(res, pal, viewMode, isSteelPlate) {
    var g = res.geom, c = res.calc, f = res.forces;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var accent = pal.accent || "#60a5fa", dimC = pal.dim || "#94a3b8", txtC = pal.text || "#e2e8f0";
    var matColor = isSteelPlate ? accent : "#a855f7";
    var W1 = 480, H1 = 316, W2 = 340, H2 = 316;

    // 左图：加固截面详图（原梁 + 原纵筋/箍筋 + 底部碳布/粘钢 + 端部U形箍压条 + 尺寸）
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">' + (isSteelPlate ? ("粘贴钢板受弯加固详图 (" + res.params.plateGrade + " " + g.bsp + "×" + g.tsp + ")") : ("粘贴碳纤维受弯加固详图 (" + g.nf + "层×" + g.bf + "mm)")) + '</text>';

    var sc = Math.min(130 / g.b, 178 / g.h);
    var bw = clamp(g.b * sc, 78, 138), bh = clamp(g.h * sc, 118, 182);
    var cx = 192, yTop = 58, x0 = cx - bw * 0.5, yBot = yTop + bh;

    // 原梁混凝土截面 + 原箍筋 + 纵筋
    left += '<rect x="' + x0.toFixed(1) + '" y="' + yTop + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
    left += '<rect x="' + (x0 + 10).toFixed(1) + '" y="' + (yTop + 10) + '" width="' + (bw - 20).toFixed(1) + '" height="' + (bh - 20).toFixed(1) + '" rx="4" fill="none" stroke="' + compC + '" stroke-width="1.4"/>';
    // 受压与受拉原纵筋
    [x0 + 16, x0 + bw - 16].forEach(function (rx) {
      left += '<circle cx="' + rx.toFixed(1) + '" cy="' + (yTop + 16) + '" r="3.6" fill="' + compC + '"/>';
    });
    [x0 + 16, cx, x0 + bw - 16].forEach(function (rx) {
      left += '<circle cx="' + rx.toFixed(1) + '" cy="' + (yBot - 16).toFixed(1) + '" r="4.2" fill="' + rebarC + '"/>';
    });

    // 梁底碳布/粘钢 + 端部U形箍压条（包裹两侧下 2/3）
    var pw = clamp((isSteelPlate ? g.bsp : g.bf) / g.b * bw, bw * 0.55, bw);
    var pt = isSteelPlate ? 8 : 5.5;
    // U形锚固箍虚线示意
    var yUtop = yTop + bh * 0.48;
    left += '<path d="M ' + (x0 - 4).toFixed(1) + ' ' + yUtop.toFixed(1) + ' L ' + (x0 - 4).toFixed(1) + ' ' + (yBot + pt + 3).toFixed(1) + ' L ' + (x0 + bw + 4).toFixed(1) + ' ' + (yBot + pt + 3).toFixed(1) + ' L ' + (x0 + bw + 4).toFixed(1) + ' ' + yUtop.toFixed(1) + '" fill="none" stroke="' + loadC + '" stroke-width="2" stroke-dasharray="5,2.5"/>';
    // 顶部压条锚栓块
    left += '<rect x="' + (x0 - 9).toFixed(1) + '" y="' + (yUtop - 5).toFixed(1) + '" width="8" height="10" fill="' + loadC + '"/>';
    left += '<rect x="' + (x0 + bw + 1).toFixed(1) + '" y="' + (yUtop - 5).toFixed(1) + '" width="8" height="10" fill="' + loadC + '"/>';
    // 底部粘贴材料
    left += '<rect x="' + (cx - pw * 0.5).toFixed(1) + '" y="' + (yBot + 1).toFixed(1) + '" width="' + pw.toFixed(1) + '" height="' + pt + '" fill="' + matColor + '" stroke="' + txtC + '" stroke-width="0.9"/>';

    // 右侧引线文字说明（避免与图形重叠）
    var txR = x0 + bw + 28;
    left += '<line x1="' + (x0 + bw + 9).toFixed(1) + '" y1="' + yUtop.toFixed(1) + '" x2="' + (txR - 4).toFixed(1) + '" y2="' + yUtop.toFixed(1) + '" stroke="' + loadC + '" stroke-width="0.9"/>';
    left += '<text x="' + txR.toFixed(1) + '" y="' + (yUtop + 3.5).toFixed(1) + '" fill="' + loadC + '" font-size="10" font-weight="600">端部U形箍+压条锚固</text>';
    left += '<line x1="' + (cx + pw * 0.5).toFixed(1) + '" y1="' + (yBot + pt * 0.5 + 1).toFixed(1) + '" x2="' + (txR - 4).toFixed(1) + '" y2="' + (yBot + 5).toFixed(1) + '" stroke="' + matColor + '" stroke-width="0.9"/>';
    left += '<text x="' + txR.toFixed(1) + '" y="' + (yBot + 8).toFixed(1) + '" fill="' + matColor + '" font-size="10" font-weight="700">' + (isSteelPlate ? ('粘钢 ' + g.bsp + '×' + g.tsp + 'mm') : ('碳纤 ' + g.nf + '层×' + g.bf + 'mm')) + '</text>';
    left += '<text x="' + txR.toFixed(1) + '" y="' + (yTop + 16) + '" fill="' + txtC + '" font-size="10" font-weight="600">原受拉筋 As₀=' + g.As0 + 'mm²</text>';
    left += '<text x="' + txR.toFixed(1) + '" y="' + (yTop + 34) + '" fill="' + dimC + '" font-size="10">初始 M₀k=' + fx(f.M0k, 0) + 'kN·m</text>';
    left += '<text x="' + txR.toFixed(1) + '" y="' + (yTop + 52) + '" fill="' + rebarC + '" font-size="10" font-weight="700">目标 M=' + fx(f.M, 0) + 'kN·m</text>';

    // 尺寸标注
    left += svgDimH(x0, x0 + bw, yTop - 16, "b=" + g.b, dimC, yTop, false);
    left += svgDimV(yTop, yBot, x0 - 24, "h=" + g.h, dimC, x0, "left");
    left += '<text x="12" y="' + (H1 - 8) + '" fill="' + compC + '" font-size="10" font-weight="700">原Mu₀=' + fx(c.Mu0, 1) + ' → 加固后Mu=' + fx(c.Mu, 1) + 'kN·m (+' + fx(c.gainPct, 1) + '%)</text></svg>';

    // 右图：二次受力应变滞后分布图（εcu, x, εs, 滞后应变 ε0, 有效应变）
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">二次受力应变滞后分布 (平截面假定)</text>';

    var xAxis = 152, yS0 = 56, yS1 = 232, hS = yS1 - yS0;
    var xRatio = clamp(c.x / g.h, 0.14, 0.65);
    var yNA = yS0 + xRatio * hS;
    var yReb = yS1 - (g.as / g.h) * hS;
    var eps0Val = isSteelPlate ? c.epsSp0 : c.epsF0;
    var psiVal = isSteelPlate ? c.psiSp : c.psiF;
    var epsLim = isSteelPlate ? c.epsYsp : c.epsF_des;
    var epsEff = psiVal * epsLim;

    // 基准竖轴与中性轴
    right += '<line x1="' + xAxis + '" y1="' + (yS0 - 8) + '" x2="' + xAxis + '" y2="' + (yS1 + 10) + '" stroke="' + concS + '" stroke-width="1.2"/>';
    right += '<line x1="36" y1="' + yNA.toFixed(1) + '" x2="314" y2="' + yNA.toFixed(1) + '" stroke="' + dimC + '" stroke-width="1" stroke-dasharray="4,3"/>';
    right += '<text x="40" y="' + (yNA - 4).toFixed(1) + '" fill="' + dimC + '" font-size="10">x=' + fx(c.x, 0) + 'mm</text>';

    // 受压区三角形（左侧为压应变 εcu）
    var wComp = 54;
    right += '<polygon points="' + xAxis + ',' + yS0 + ' ' + (xAxis - wComp) + ',' + yS0 + ' ' + xAxis + ',' + yNA.toFixed(1) + '" fill="' + compC + '" fill-opacity="0.28" stroke="' + compC + '" stroke-width="1.4"/>';
    right += '<text x="' + (xAxis - wComp - 4) + '" y="' + (yS0 + 4) + '" text-anchor="end" fill="' + compC + '" font-size="10" font-weight="700">εcu=0.0033</text>';

    // 受拉区总应变与滞后应变分界（右侧为拉应变）
    var wTensTot = 112;
    var fracLag = clamp(eps0Val / Math.max(eps0Val + epsEff, 1e-6), 0, 0.65);
    var wLag = wTensTot * fracLag;
    // 总应变线
    right += '<polygon points="' + xAxis + ',' + yNA.toFixed(1) + ' ' + xAxis + ',' + yS1 + ' ' + (xAxis + wTensTot) + ',' + yS1 + '" fill="' + matColor + '" fill-opacity="0.16" stroke="' + matColor + '" stroke-width="1.5"/>';
    // 滞后应变阴影（靠近零轴部分，代表初始荷载已消耗应变）
    if (wLag > 2) {
      right += '<polygon points="' + xAxis + ',' + yNA.toFixed(1) + ' ' + xAxis + ',' + yS1 + ' ' + (xAxis + wLag).toFixed(1) + ',' + yS1 + '" fill="' + loadC + '" fill-opacity="0.34" stroke="' + loadC + '" stroke-width="1.1" stroke-dasharray="3,2"/>';
    }
    // 底部应变标注
    right += '<line x1="' + xAxis + '" y1="' + yReb.toFixed(1) + '" x2="' + (xAxis + wTensTot * (yReb - yNA) / (yS1 - yNA)).toFixed(1) + '" y2="' + yReb.toFixed(1) + '" stroke="' + rebarC + '" stroke-width="1.4"/>';
    right += '<text x="' + (xAxis + wTensTot * (yReb - yNA) / (yS1 - yNA) + 4).toFixed(1) + '" y="' + (yReb + 3).toFixed(1) + '" fill="' + rebarC + '" font-size="10">原筋εs</text>';

    right += '<text x="170" y="256" text-anchor="middle" fill="' + loadC + '" font-size="10" font-weight="600">滞后应变 ' + (isSteelPlate ? 'εsp0=' : 'εf0=') + fx(eps0Val * 1e3, 2) + '‰</text>';
    right += '<text x="170" y="276" text-anchor="middle" fill="' + matColor + '" font-size="10" font-weight="700">强度利用系数 ' + (isSteelPlate ? 'ψsp=' : 'ψf=') + fx(psiVal, 3) + ' · 有效应变 ' + fx(epsEff * 1e3, 2) + '‰</text>';
    right += '<text x="170" y="296" text-anchor="middle" fill="' + dimC + '" font-size="10">界限受压区 0.85ξbh₀=' + fx(isSteelPlate ? c.xLimSp : c.xLimF, 0) + 'mm</text></svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderShearRetroSVG(res, pal, viewMode, isSteelPlate) {
    var g = res.geom, c = res.calc, f = res.forces;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var accent = pal.accent || "#60a5fa", dimC = pal.dim || "#94a3b8", txtC = pal.text || "#e2e8f0";
    var matColor = isSteelPlate ? accent : "#a855f7";
    var W1 = 480, H1 = 316, W2 = 340, H2 = 316;
    var wBand = isSteelPlate ? g.wsp : g.wf, sBand = isSteelPlate ? g.ssp : g.sf;

    // 左图：梁侧抗剪加固立面（U形/封闭条带 + 顶部通长压条 + 45°斜裂缝 + V）
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">' + (isSteelPlate ? "粘钢U形/封闭箍抗剪立面" : "碳纤维条带抗剪立面") + ' (w=' + wBand + ' @ s=' + sBand + 'mm)</text>';

    var x0 = 56, yTop = 76, bmW = 368, bmH = 148, yBot = yTop + bmH;
    left += '<rect x="' + x0 + '" y="' + yTop + '" width="' + bmW + '" height="' + bmH + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
    // 顶部通长压条（U形箍加压条时绘制）
    if (g.wType === "u_anchor") {
      left += '<rect x="' + (x0 + 16) + '" y="' + (yTop + 14) + '" width="' + (bmW - 32) + '" height="11" fill="' + loadC + '" fill-opacity="0.72" stroke="' + loadC + '" stroke-width="1"/>';
    }
    // 条带阵列
    var nBands = 6, pitchPx = (bmW - 44) / nBands, bandPx = clamp((wBand / sBand) * pitchPx, 16, pitchPx - 6);
    var yBandTop = g.wType === "closed" ? yTop : (yTop + 18);
    for (var i = 0; i < nBands; i++) {
      var bx = x0 + 26 + i * pitchPx;
      left += '<rect x="' + bx.toFixed(1) + '" y="' + yBandTop + '" width="' + bandPx.toFixed(1) + '" height="' + (yBot - yBandTop) + '" fill="' + matColor + '" fill-opacity="0.52" stroke="' + matColor + '" stroke-width="1.2"/>';
      if (g.wType === "u_anchor") {
        left += '<circle cx="' + (bx + bandPx * 0.5).toFixed(1) + '" cy="' + (yTop + 19.5) + '" r="2.6" fill="' + txtC + '"/>';
      }
    }
    // 45° 斜裂缝虚线
    left += '<line x1="' + (x0 + 78) + '" y1="' + yBot + '" x2="' + (x0 + 216) + '" y2="' + (yTop + 12) + '" stroke="' + rebarC + '" stroke-width="1.8" stroke-dasharray="6,3"/>';
    left += '<text x="' + (x0 + 222) + '" y="' + (yTop + 38) + '" fill="' + rebarC + '" font-size="10" font-weight="700">45°斜裂缝</text>';

    // 剪力箭头
    left += svgArrow(x0 + 18, 36, x0 + 18, yTop - 4, loadC, 2.2);
    left += '<text x="' + (x0 + 28) + '" y="52" fill="' + loadC + '" font-size="10" font-weight="700">V=' + fx(f.V, 0) + 'kN (限值' + fx(c.Vlim, 0) + ')</text>';

    // 标注
    left += svgDimH(x0 + 26, x0 + 26 + pitchPx, yBot + 24, "s=" + sBand + "mm (w=" + wBand + ")", matColor, yBot, true);
    left += svgDimV(yTop, yBot, x0 - 16, "h=" + g.h, dimC, x0, "left");
    left += '<text x="12" y="' + (H1 - 8) + '" fill="' + compC + '" font-size="10" font-weight="700">原Vb₀=' + fx(c.Vb0, 1) + ' + 新增' + fx(isSteelPlate ? c.Vsp : c.Vf, 1) + ' = Vu=' + fx(c.Vu, 1) + 'kN (+' + fx(c.gainV, 1) + '%)</text></svg>';

    // 右图：梁横断面（封闭/U形箍 + 原箍筋）
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">抗剪横断面 (' + (g.wType === "closed" ? "封闭全包" : (g.wType === "u_anchor" ? "U形箍+压条" : "普通U形箍")) + ')</text>';
    var sc = Math.min(130 / g.b, 174 / g.h);
    var bw = clamp(g.b * sc, 78, 134), bh = clamp(g.h * sc, 118, 178);
    var rcx = 172, ry0 = 56, rx0 = rcx - bw * 0.5, ry1 = ry0 + bh;
    right += '<rect x="' + rx0.toFixed(1) + '" y="' + ry0 + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
    right += '<rect x="' + (rx0 + 12).toFixed(1) + '" y="' + (ry0 + 12) + '" width="' + (bw - 24).toFixed(1) + '" height="' + (bh - 24).toFixed(1) + '" rx="4" fill="none" stroke="' + compC + '" stroke-width="1.4"/>';
    if (g.wType === "closed") {
      right += '<rect x="' + (rx0 - 5).toFixed(1) + '" y="' + (ry0 - 5) + '" width="' + (bw + 10).toFixed(1) + '" height="' + (bh + 10).toFixed(1) + '" rx="5" fill="none" stroke="' + matColor + '" stroke-width="3.6"/>';
    } else {
      var yU = ry0 + 22;
      right += '<path d="M ' + (rx0 - 4).toFixed(1) + ' ' + yU + ' L ' + (rx0 - 4).toFixed(1) + ' ' + (ry1 + 4).toFixed(1) + ' L ' + (rx0 + bw + 4).toFixed(1) + ' ' + (ry1 + 4).toFixed(1) + ' L ' + (rx0 + bw + 4).toFixed(1) + ' ' + yU + '" fill="none" stroke="' + matColor + '" stroke-width="3.6"/>';
      if (g.wType === "u_anchor") {
        right += '<rect x="' + (rx0 - 11).toFixed(1) + '" y="' + (yU - 6) + '" width="10" height="12" fill="' + loadC + '"/>';
        right += '<rect x="' + (rx0 + bw + 1).toFixed(1) + '" y="' + (yU - 6) + '" width="10" height="12" fill="' + loadC + '"/>';
      }
    }
    right += svgDimH(rx0, rx0 + bw, ry0 - 16, "b=" + g.b, dimC, ry0, false);
    right += svgDimV(ry0, ry1, rx0 - 22, "h=" + g.h, dimC, rx0, "left");
    right += '<text x="170" y="268" text-anchor="middle" fill="' + matColor + '" font-size="10" font-weight="700">抗剪折减系数 ψvb=' + fx(c.psiVb, 2) + ' · 原箍 ' + g.stirLegs + '×φ' + g.stirDia + '@' + g.stirSp + '</text>';
    right += '<text x="170" y="290" text-anchor="middle" fill="' + dimC + '" font-size="10">有效高度 ' + fx(isSteelPlate ? g.hsp : g.hfEff, 0) + 'mm · 构造间距≤' + fx(g.spLim, 0) + 'mm</text></svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderColConfineSVG(res, pal, viewMode) {
    var g = res.geom, c = res.calc, f = res.forces;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var dimC = pal.dim || "#94a3b8", txtC = pal.text || "#e2e8f0", matColor = "#a855f7";
    var W1 = 480, H1 = 316, W2 = 340, H2 = 316;

    // 左图：矩形柱环向包裹横断面 + 倒角 rc + 有效约束核抛物线区
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">柱环向包裹约束横断面 (' + g.b + '×' + g.h + ' · ' + g.nf + '层碳布)</text>';

    var sc = Math.min(176 / g.b, 176 / g.h);
    var bw = clamp(g.b * sc, 110, 176), bh = clamp(g.h * sc, 110, 176);
    var cx = 212, cy = 152, x0 = cx - bw * 0.5, y0 = cy - bh * 0.5;
    var rPx = clamp(g.rc * sc, 8, 22);

    // 环向碳布外包壳（带圆弧倒角）
    left += '<rect x="' + (x0 - 5).toFixed(1) + '" y="' + (y0 - 5).toFixed(1) + '" width="' + (bw + 10).toFixed(1) + '" height="' + (bh + 10).toFixed(1) + '" rx="' + (rPx + 4).toFixed(1) + '" fill="none" stroke="' + matColor + '" stroke-width="4"/>';
    // 原混凝土柱体（带倒角）
    left += '<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="' + rPx.toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
    // 有效约束核心区（四边内凹抛物线示意，GB 50367 §10.8.2）
    var dipX = bw * 0.14, dipY = bh * 0.14;
    left += '<path d="M ' + (x0 + rPx).toFixed(1) + ' ' + (y0 + 4).toFixed(1) +
      ' Q ' + cx.toFixed(1) + ' ' + (y0 + dipY + 10).toFixed(1) + ' ' + (x0 + bw - rPx).toFixed(1) + ' ' + (y0 + 4).toFixed(1) +
      ' Q ' + (x0 + bw - dipX - 10).toFixed(1) + ' ' + cy.toFixed(1) + ' ' + (x0 + bw - rPx).toFixed(1) + ' ' + (y0 + bh - 4).toFixed(1) +
      ' Q ' + cx.toFixed(1) + ' ' + (y0 + bh - dipY - 10).toFixed(1) + ' ' + (x0 + rPx).toFixed(1) + ' ' + (y0 + bh - 4).toFixed(1) +
      ' Q ' + (x0 + dipX + 10).toFixed(1) + ' ' + cy.toFixed(1) + ' ' + (x0 + rPx).toFixed(1) + ' ' + (y0 + 4).toFixed(1) + ' Z" fill="' + compC + '" fill-opacity="0.24" stroke="' + compC + '" stroke-width="1.1" stroke-dasharray="3,2"/>';
    left += '<text x="' + cx + '" y="' + (cy + 4) + '" text-anchor="middle" fill="' + compC + '" font-size="10" font-weight="700">有效约束核 kc=' + fx(c.kc, 2) + '</text>';

    // 纵筋与倒角引线
    [[x0 + 16, y0 + 16], [x0 + bw - 16, y0 + 16], [x0 + 16, y0 + bh - 16], [x0 + bw - 16, y0 + bh - 16]].forEach(function (pt) {
      left += '<circle cx="' + pt[0].toFixed(1) + '" cy="' + pt[1].toFixed(1) + '" r="4" fill="' + rebarC + '"/>';
    });
    var txR = x0 + bw + 20;
    left += '<text x="' + txR.toFixed(1) + '" y="' + (y0 + 26).toFixed(1) + '" fill="' + loadC + '" font-size="10" font-weight="700">倒角 rc=' + g.rc + 'mm</text>';
    left += '<text x="' + txR.toFixed(1) + '" y="' + (y0 + 48).toFixed(1) + '" fill="' + matColor + '" font-size="10">环向应力 fl=' + fx(c.fl, 2) + 'MPa</text>';
    left += '<text x="' + txR.toFixed(1) + '" y="' + (y0 + 70).toFixed(1) + '" fill="' + compC + '" font-size="10" font-weight="700">fcc=' + fx(c.fcc, 1) + 'MPa</text>';
    left += svgDimH(x0, x0 + bw, y0 - 18, "b=" + g.b, dimC, y0, false);
    left += svgDimV(y0, y0 + bh, x0 - 20, "h=" + g.h, dimC, x0, "left");
    left += '<text x="12" y="' + (H1 - 8) + '" fill="' + dimC + '" font-size="10">条带 w=' + g.wf + '@s=' + g.sf + 'mm · 有效拉应变 εfe=' + fx(c.epsFe * 1e3, 1) + '‰</text></svg>';

    // 右图：柱立面包裹 + 轴压比/抗剪前后对比
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">柱立面环向包裹与性能提升</text>';
    var colX = 76, colW = 72, colY0 = 62, colH = 186;
    right += '<rect x="' + colX + '" y="' + colY0 + '" width="' + colW + '" height="' + colH + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
    for (var k = 0; k < 6; k++) {
      var by = colY0 + 10 + k * 29;
      right += '<rect x="' + (colX - 3) + '" y="' + by + '" width="' + (colW + 6) + '" height="18" fill="' + matColor + '" fill-opacity="0.52" stroke="' + matColor + '" stroke-width="1"/>';
    }
    right += svgArrow(colX + colW * 0.5, 32, colX + colW * 0.5, colY0 - 2, loadC, 2.2);
    right += '<text x="' + (colX + colW * 0.5 + 8) + '" y="46" fill="' + loadC + '" font-size="10" font-weight="700">N=' + fx(f.N, 0) + 'kN</text>';
    right += svgArrow(colX - 38, colY0 + 36, colX - 4, colY0 + 36, rebarC, 2);
    right += '<text x="' + (colX - 42) + '" y="' + (colY0 + 39) + '" text-anchor="end" fill="' + rebarC + '" font-size="10" font-weight="700">V=' + fx(f.V, 0) + '</text>';

    // 右侧对比条（轴压比前后对比）
    var bx0 = 178, maxW = 132;
    right += '<text x="' + bx0 + '" y="96" fill="' + txtC + '" font-size="10" font-weight="700">等效轴压比改善对比</text>';
    right += '<rect x="' + bx0 + '" y="106" width="' + clamp(c.muN0 * maxW, 20, maxW).toFixed(1) + '" height="16" fill="' + rebarC + '" fill-opacity="0.7"/>';
    right += '<text x="' + bx0 + '" y="136" fill="' + rebarC + '" font-size="10">原柱 μN0=' + fx(c.muN0, 3) + '</text>';
    right += '<rect x="' + bx0 + '" y="148" width="' + clamp(c.muN1 * maxW, 20, maxW).toFixed(1) + '" height="16" fill="' + compC + '" fill-opacity="0.8"/>';
    right += '<text x="' + bx0 + '" y="178" fill="' + compC + '" font-size="10" font-weight="700">约束后 μN1=' + fx(c.muN1, 3) + '</text>';
    right += '<text x="' + bx0 + '" y="210" fill="' + txtC + '" font-size="10" font-weight="600">抗剪: ' + fx(c.Vb0, 0) + '→' + fx(c.Vu, 0) + 'kN</text>';
    right += '<text x="170" y="' + (H2 - 8) + '" text-anchor="middle" fill="' + dimC + '" font-size="10">注：碳布包裹主要提升延性与抗剪</text></svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderRetroCfrpSVG(res, pal, viewMode) {
    if (res.cfrpMode === "beam_shear") { return renderShearRetroSVG(res, pal, viewMode, false); }
    if (res.cfrpMode === "col_confine") { return renderColConfineSVG(res, pal, viewMode); }
    return renderFlexRetroSVG(res, pal, viewMode, false);
  }

  function renderRetroSteelPlateSVG(res, pal, viewMode) {
    if (res.spMode === "beam_shear") { return renderShearRetroSVG(res, pal, viewMode, true); }
    return renderFlexRetroSVG(res, pal, viewMode, true);
  }

  /* ==================== 4. KPI 与详细计算书 ==================== */

  function renderRetroCfrpKpi(r) {
    var c = r.calc;
    if (r.cfrpMode === "beam_flex") {
      return [
        { sec: "sec-main", label: "加固后抗弯", val: fx(c.Mu, 1) + " kN·m", sub: "原 " + fx(c.Mu0, 1) + " (+" + fx(c.gainPct, 1) + "%)", ok: r.checks[0].ok },
        { sec: "sec-main", label: "滞后应变",   val: fx(c.epsF0 * 1e3, 2) + " ‰", sub: "强度利用 ψf=" + fx(c.psiF, 2), ok: true },
        { sec: "sec-main", label: "受压区高度", val: fx(c.x, 1) + " mm", sub: "限值 0.85ξbh₀=" + fx(c.xLimF, 0), ok: r.checks[1].ok },
        { sec: "sec-main", label: "多层折减km", val: fx(r.geom.km, 2), sub: "Afe=" + fx(r.geom.Afe, 1) + "mm²", ok: r.checks[3].ok },
        { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §10.2", ok: r.ok }
      ];
    }
    if (r.cfrpMode === "beam_shear") {
      return [
        { sec: "sec-main", label: "加固后抗剪", val: fx(c.Vu, 1) + " kN", sub: "原 " + fx(c.Vb0, 1) + " (+" + fx(c.gainV, 1) + "%)", ok: r.checks[0].ok },
        { sec: "sec-main", label: "纤维贡献Vf", val: fx(c.Vf, 1) + " kN", sub: "ψvb=" + fx(c.psiVb, 2), ok: true },
        { sec: "sec-main", label: "防斜压上限", val: fx(c.Vlim, 0) + " kN", sub: "设计 V=" + fx(r.forces.V, 0) + "kN", ok: r.checks[1].ok },
        { sec: "sec-main", label: "条带间距",   val: r.geom.sf + " mm", sub: "限值 ≤" + fx(r.geom.spLim, 0) + "mm", ok: r.checks[2].ok },
        { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §10.3", ok: r.ok }
      ];
    }
    return [
      { sec: "sec-main", label: "约束混凝土", val: fx(c.fcc, 1) + " MPa", sub: "原 fc=" + fx(r.cc.fc, 1) + " (kc=" + fx(c.kc, 2) + ")", ok: true },
      { sec: "sec-main", label: "等效轴压比", val: fx(c.muN1, 3), sub: "原 μN0=" + fx(c.muN0, 3), ok: r.checks[0].ok },
      { sec: "sec-main", label: "环向抗剪",   val: fx(c.Vu, 1) + " kN", sub: "目标 V=" + fx(r.forces.V, 0) + "kN", ok: r.checks[1].ok },
      { sec: "sec-main", label: "柱角倒角",   val: r.geom.rc + " mm", sub: "强条 ≥20mm", ok: r.checks[2].ok },
      { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §10.8", ok: r.ok }
    ];
  }

  function renderRetroSteelPlateKpi(r) {
    var c = r.calc;
    if (r.spMode === "beam_flex") {
      return [
        { sec: "sec-main", label: "加固后抗弯", val: fx(c.Mu, 1) + " kN·m", sub: "原 " + fx(c.Mu0, 1) + " (+" + fx(c.gainPct, 1) + "%)", ok: r.checks[0].ok },
        { sec: "sec-main", label: "滞后/折减",  val: "ψsp=" + fx(c.psiSp, 2), sub: "εsp0=" + fx(c.epsSp0 * 1e3, 2) + "‰", ok: true },
        { sec: "sec-main", label: "受压区高度", val: fx(c.x, 1) + " mm", sub: "限值 " + fx(c.xLimSp, 0) + "mm", ok: r.checks[1].ok },
        { sec: "sec-main", label: "钢板厚/锚固", val: r.geom.tsp + " mm", sub: "la≥" + r.geom.laSp + "mm", ok: r.checks[2].ok },
        { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §9.2", ok: r.ok }
      ];
    }
    return [
      { sec: "sec-main", label: "加固后抗剪", val: fx(c.Vu, 1) + " kN", sub: "原 " + fx(c.Vb0, 1) + " (+" + fx(c.gainV, 1) + "%)", ok: r.checks[0].ok },
      { sec: "sec-main", label: "箍板贡献Vsp", val: fx(c.Vsp, 1) + " kN", sub: "ψvb=" + fx(c.psiVb, 2), ok: true },
      { sec: "sec-main", label: "防斜压上限", val: fx(c.Vlim, 0) + " kN", sub: "设计 V=" + fx(r.forces.V, 0) + "kN", ok: r.checks[1].ok },
      { sec: "sec-main", label: "箍板间距",   val: r.geom.ssp + " mm", sub: "限值 ≤" + fx(r.geom.spLim, 0) + "mm", ok: r.checks[2].ok },
      { sec: "sec-sum",  label: "综合结论",   val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "GB 50367 §9.3", ok: r.ok }
    ];
  }

  function renderRetroCfrpCalcHtml(r, mode) {
    var isDetail = mode === "detail", g = r.geom, c = r.calc;
    var titleMap = { beam_flex: "梁/板粘贴碳纤维受弯加固", beam_shear: "梁粘贴碳纤维斜截面受剪加固", col_confine: "柱环向包裹碳纤维约束抗剪加固" };
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>' + titleMap[r.cfrpMode] + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部 " + r.checks.length + " 项满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>GB 50367-2013 第10章 · GB 55021-2021</span><span><b>材料：</b>原' + esc(r.params.conc) + '/' + esc(r.params.rebar) + ' · ' + esc(r.cf.label) + ' (ff=' + r.cf.ff + ', Ef=' + (r.cf.Ef / 1e3) + 'GPa)</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 碳纤维加固验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    if (r.cfrpMode === "beam_flex") {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、二次受力滞后应变与正截面受弯加固计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 原构件承载力基准与二次受力滞后应变 εf0", "GB 50367-2013 §10.2.3", [
          '原截面 <code>' + g.b + '×' + g.h + 'mm</code>（<code>h₀=' + g.h0 + 'mm</code>，<code>As₀=' + g.As0 + 'mm²</code>，<code>As₀\'=' + g.As0p + 'mm²</code>）→ 原抗弯承载力 <b><code>Mu₀=' + fx(c.Mu0, 1) + ' kN·m</code></b>',
          '开裂截面中性轴 <code>xcr=' + fx(c.orig.xCr, 1) + ' mm</code>，初始弯矩 <code>M₀k=' + fx(r.forces.M0k, 1) + ' kN·m</code> → 原纵筋初始应力 <code>σs0=' + fx(c.sigS0, 1) + ' MPa</code>',
          '梁底碳纤维滞后应变：<code>εf0 = (σs0/Es)·(h-xcr)/(h₀-xcr) = <b>' + fx(c.epsF0 * 1e3, 3) + '‰</b></code>'
        ]) +
        eqStep("2. 多层折减 km、强度利用系数 ψf 与承载力 Mu", "GB 50367 §10.2.2~10.2.5", [
          '多层折减系数：<code>km = ' + (r.cf.isPlate ? '1.00 (预成型板)' : ('min(0.90, 1.16 - ' + g.nf + '×' + r.cf.Ef + '×' + r.cf.tf + '/308000) = <b>' + fx(g.km, 3) + '</b>')) + '</code>；有效面积 <code>Afe = km·nf·tf·bf = <b>' + fx(g.Afe, 1) + ' mm²</b></code>',
          '联立平截面求得：受压区高度 <code>x=' + fx(c.x, 1) + ' mm</code> ≤ <code>0.85ξbh₀=' + fx(c.xLimF, 1) + ' mm</code> ' + badge(r.checks[1].ok) + '；强度利用系数 <b><code>ψf=' + fx(c.psiF, 3) + '</code></b>',
          '加固后受弯承载力：<b><code>Mu = ' + fx(c.Mu, 1) + ' kN·m</code></b> ≥ <code>M=' + fx(r.forces.M, 1) + ' kN·m</code>（较原截面提升 <b>+' + fx(c.gainPct, 1) + '%</b>） ' + badge(r.checks[0].ok),
          '方案横向对比：' + esc(c.eqCompare)
        ]) + '</div></div>');
    } else if (r.cfrpMode === "beam_shear") {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、斜截面受剪加固计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 截面限制条件与原梁抗剪基准", "GB 50367-2013 §10.3.2", [
          '截面防斜压限值：<code>0.25·fc·b·h₀ = 0.25×' + fx(r.cc.fc, 1) + '×' + g.b + '×' + g.h0 + '×10⁻³ = <b>' + fx(c.Vlim, 1) + ' kN</b></code> ≥ <code>V=' + fx(r.forces.V, 1) + ' kN</code> ' + badge(r.checks[1].ok),
          '原梁混凝土与箍筋抗剪：<code>Vb₀ = Vc + Vsv = ' + fx(c.origV.Vc, 1) + ' + ' + fx(c.origV.Vsv, 1) + ' = <b>' + fx(c.Vb0, 1) + ' kN</b></code>'
        ]) +
        eqStep("2. 碳纤维条带抗剪贡献 Vf", "GB 50367 §10.3.3~10.3.4", [
          '抗剪折减系数 <code>ψvb=' + fx(c.psiVb, 2) + '</code>，抗剪设计强度 <code>ffv=min(0.56ff, 900)=' + fx(c.ffv, 0) + ' MPa</code>，双肢条带面积 <code>Afv=' + fx(g.Afv, 1) + ' mm²</code>',
          '<code>Vf = ψvb·ffv·(Afv/sf)·hf = ' + fx(c.psiVb, 2) + '×' + fx(c.ffv, 0) + '×(' + fx(g.Afv, 1) + '/' + g.sf + ')×' + fx(g.hfEff, 0) + '×10⁻³ = <b>' + fx(c.Vf, 1) + ' kN</b></code>',
          '总抗剪承载力：<b><code>Vu = ' + fx(c.Vb0, 1) + ' + ' + fx(c.Vf, 1) + ' = ' + fx(c.Vu, 1) + ' kN</code></b> ≥ <code>' + fx(r.forces.V, 1) + ' kN</code>（+' + fx(c.gainV, 1) + '%） ' + badge(r.checks[0].ok)
        ]) + '</div></div>');
    } else {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、矩形柱环向包裹约束与抗剪计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 环向约束有效系数 kc 与等效强度 fcc", "GB 50367-2013 §10.8.2~10.8.4", [
          '柱截面 <code>' + g.b + '×' + g.h + 'mm</code>，倒角 <code>rc=' + g.rc + 'mm ≥ 20mm</code> ' + badge(r.checks[2].ok) + '；有效约束系数 <code>kc = 1 - [(b-2rc)²+(h-2rc)²]/(3bh) = <b>' + fx(c.kc, 3) + '</b></code>',
          '有效环向拉应变 <code>εfe=' + fx(c.epsFe * 1e3, 2) + '‰</code> → 环向约束压应力 <code>fl=' + fx(c.fl, 2) + ' MPa</code> → 约束后混凝土强度 <b><code>fcc=' + fx(c.fcc, 2) + ' MPa</code></b>',
          '轴压比改善：原柱 <code>μN0=' + fx(c.muN0, 3) + '</code> → 约束后等效 <b><code>μN1=' + fx(c.muN1, 3) + '</code></b> ' + badge(r.checks[0].ok)
        ]) +
        eqStep("2. 封闭环向抗剪承载力", "GB 50367 §10.3.3", [
          '<code>Vu = Vb₀ + Vf = ' + fx(c.Vb0, 1) + ' + ' + fx(c.Vf, 1) + ' = <b>' + fx(c.Vu, 1) + ' kN</b></code> ≥ <code>V=' + fx(r.forces.V, 1) + ' kN</code> ' + badge(r.checks[1].ok)
        ]) + '</div></div>');
    }

    h.push('<div class="tbx-sec" id="sec-sum"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 碳纤维加固验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  function renderRetroSteelPlateCalcHtml(r, mode) {
    var isDetail = mode === "detail", g = r.geom, c = r.calc;
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>' + (r.spMode === "beam_flex" ? "梁/板粘贴钢板受弯加固" : "梁粘贴钢板U形箍抗剪加固") + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部 " + r.checks.length + " 项满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>GB 50367-2013 第9章 · GB 55021-2021</span><span><b>材料：</b>原' + esc(r.params.conc) + '/' + esc(r.params.rebar) + ' · 粘钢' + esc(r.params.plateGrade) + ' (fsp=' + r.sp.fsp + 'MPa)</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 粘贴钢板验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    if (r.spMode === "beam_flex") {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、二次受力滞后应变与粘钢受弯计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 原梁基准与钢板滞后应变 εsp0", "GB 50367-2013 §9.2.3 & §9.2.9", [
          '原梁抗弯承载力 <b><code>Mu₀=' + fx(c.Mu0, 1) + ' kN·m</code></b>；初始弯矩 <code>M₀k=' + fx(r.forces.M0k, 1) + ' kN·m</code> → 滞后应变 <b><code>εsp0=' + fx(c.epsSp0 * 1e3, 3) + '‰</code></b>',
          '粘贴钢板 <code>' + g.bsp + '×' + g.tsp + 'mm</code>（<code>Asp=' + g.Asp + ' mm²</code>），工艺限厚 <code>t≤' + g.tLim + 'mm</code> ' + badge(r.checks[2].ok)
        ]) +
        eqStep("2. 钢板折减系数 ψsp、受压区高度与端部锚固", "GB 50367 §9.2.2~9.2.7", [
          '平截面联立迭代：<code>x=' + fx(c.x, 1) + ' ≤ 0.85ξbh₀=' + fx(c.xLimSp, 1) + ' mm</code> ' + badge(r.checks[1].ok) + '；钢板强度折减系数 <b><code>ψsp=' + fx(c.psiSp, 3) + '</code></b>',
          '加固后受弯承载力：<b><code>Mu=' + fx(c.Mu, 1) + ' kN·m</code></b> ≥ <code>M=' + fx(r.forces.M, 1) + ' kN·m</code>（较原梁提升 <b>+' + fx(c.gainPct, 1) + '%</b>） ' + badge(r.checks[0].ok),
          '端部粘结锚固长度需求：<code>la,sp ≥ max(2·ψsp·fsp·tsp/fv, 200t, 500) = <b>' + g.laSp + ' mm</b></code>，端部须设 U 形箍板与锚栓压条',
          '方案横向对比：' + esc(c.eqCompare)
        ]) + '</div></div>');
    } else {
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、粘钢 U 形/封闭箍斜截面受剪计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 截面限制与粘钢箍板抗剪贡献", "GB 50367-2013 §9.3.1~9.3.2", [
          '防斜压截面上限：<code>0.25·fc·b·h₀ = <b>' + fx(c.Vlim, 1) + ' kN</b></code> ≥ <code>V=' + fx(r.forces.V, 1) + ' kN</code> ' + badge(r.checks[1].ok),
          '原梁抗剪 <code>Vb₀=' + fx(c.Vb0, 1) + ' kN</code>；箍板 <code>' + g.wsp + '×' + g.tspV + '@' + g.ssp + 'mm</code>（<code>ψvb=' + fx(c.psiVb, 2) + ', hsp=' + fx(g.hsp, 0) + 'mm</code>）→ <code>Vsp=' + fx(c.Vsp, 1) + ' kN</code>',
          '总抗剪承载力：<b><code>Vu = ' + fx(c.Vb0, 1) + ' + ' + fx(c.Vsp, 1) + ' = ' + fx(c.Vu, 1) + ' kN</code></b> ≥ <code>' + fx(r.forces.V, 1) + ' kN</code>（+' + fx(c.gainV, 1) + '%） ' + badge(r.checks[0].ok)
        ]) + '</div></div>');
    }

    h.push('<div class="tbx-sec" id="sec-sum"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 粘贴钢板验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  var api = {
    defaultRetroCfrpParams: defaultRetroCfrpParams,
    calcRetroCfrp: calcRetroCfrp,
    renderRetroCfrpSVG: renderRetroCfrpSVG,
    renderRetroCfrpKpi: renderRetroCfrpKpi,
    renderRetroCfrpCalcHtml: renderRetroCfrpCalcHtml,
    defaultRetroSteelPlateParams: defaultRetroSteelPlateParams,
    calcRetroSteelPlate: calcRetroSteelPlate,
    renderRetroSteelPlateSVG: renderRetroSteelPlateSVG,
    renderRetroSteelPlateKpi: renderRetroSteelPlateKpi,
    renderRetroSteelPlateCalcHtml: renderRetroSteelPlateCalcHtml
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameRetroBondToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
