/* FrameLab 板式楼梯设计工具箱模块（参考理正结构设计工具箱）
 * 严格依据：
 *   - GB 50010-2010(2015) / GB 50010-2020 (GB 55002)《混凝土结构设计规范》
 *   - 16G101-2《混凝土结构施工图平面整体表示方法制图规则和构造详图（现浇混凝土楼梯）》
 *   - GB 50009-2012《建筑结构荷载规范》
 * 支持型式：AT型（无平台板）、BT型（带低端平板）、CT型（带高端平板）、DT型（带低/高端平板）
 * 覆盖：折算厚度与非均布荷载精确内力求解、正截面配筋（含抗裂/挠度优选）、斜截面受剪、
 *       短期/长期刚度与挠度验算、最大裂缝宽度验算、配筋详图 SVG 与双模式计算书。
 */
(function (global) {
  "use strict";

  var CONC = {
    C25: { fcu: 25, fc: 11.9, ftk: 1.78, ft: 1.27, Ec: 28000, a1: 1.00 },
    C30: { fcu: 30, fc: 14.3, ftk: 2.01, ft: 1.43, Ec: 30000, a1: 1.00 },
    C35: { fcu: 35, fc: 16.7, ftk: 2.20, ft: 1.57, Ec: 31500, a1: 1.00 },
    C40: { fcu: 40, fc: 19.1, ftk: 2.39, ft: 1.71, Ec: 32500, a1: 1.00 },
    C45: { fcu: 45, fc: 21.1, ftk: 2.51, ft: 1.80, Ec: 33500, a1: 1.00 }
  };

  var REBAR = {
    HPB300: { name: "HPB300", fyk: 300, fy: 270, Es: 210000, nu: 0.7 },
    HRB400: { name: "HRB400", fyk: 400, fy: 360, Es: 200000, nu: 1.0 },
    HRB500: { name: "HRB500", fyk: 500, fy: 435, Es: 200000, nu: 1.0 }
  };

  var STAIR_TYPES = {
    AT: { label: "AT型 (纯踏步段)",         hasLow: false, hasHigh: false },
    BT: { label: "BT型 (低端平板+踏步段)",   hasLow: true,  hasHigh: false },
    CT: { label: "CT型 (踏步段+高端平板)",   hasLow: false, hasHigh: true  },
    DT: { label: "DT型 (双端平板+踏步段)",   hasLow: true,  hasHigh: true  }
  };

  var SUPPORT_MODES = {
    pin_pin: { label: "两端简支 (1/8)",        cMid: 1.0,  cSup: 0.0,  cDefl: 1.0  },
    elastic: { label: "弹性支座 (1/10,1/12)",  cMid: 0.80, cSup: 0.67, cDefl: 0.72 },
    fix_fix: { label: "两端嵌固 (1/24,1/12)",  cMid: 0.50, cSup: 0.80, cDefl: 0.45 }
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
    var pct = Math.max(0, Math.min(100, (ratio || 0) * 100));
    var cls = !ok ? "fail" : (ratio > 0.88 ? "warn" : "ok");
    return '<div class="tbx-meter"><span class="tbx-meter-fill ' + cls + '" style="width:' + pct.toFixed(0) + '%"></span><em>' + fx(ratio, 2) + '</em></div>';
  }
  function auditSignHtml() {
    return '<div class="tbx-sign-bar"><span>计算：__________</span><span>校核：__________</span><span>审核：__________</span><span>日期：____年__月__日</span></div>';
  }
  function eqStep(title, clause, lines) {
    return '<div class="tbx-eq-step"><div class="tbx-eq-head"><span>' + title + '</span>' +
      (clause ? '<span class="tbx-clause">' + esc(clause) + '</span>' : '') + '</div>' +
      lines.filter(Boolean).map(function (ln) { return '<div class="tbx-eq-sub">' + ln + '</div>'; }).join("") + '</div>';
  }

  function defaultStairParams(codeConc) {
    var is2020 = codeConc === "GB50010-2020";
    return {
      codeConc: codeConc || "GB50010-2010",
      stairType: "AT",        // 'AT' | 'BT' | 'CT' | 'DT'
      supportMode: "elastic", // 'pin_pin' | 'elastic' | 'fix_fix'
      // 几何参数（mm / m，对齐理正工具箱）
      nStep: 10,              // 踏步级数（梯段踏面数 = nStep - 1 或 nStep，此处取水平投影 nStep * bs）
      bs: 260,                // 踏步宽 mm
      hs: 150,                // 踏步高 mm
      h: 120,                 // 梯段斜板厚 mm
      Llow: 1.0,              // 低端平板净长 m（BT / DT）
      Lhigh: 1.0,             // 高端平板净长 m（CT / DT）
      hPlat: 120,             // 平台板厚 mm
      stairW: 1.2,            // 梯段宽度 m（用于栏杆线荷载折算）
      aL: 200, aR: 200,       // 左/右支座梁宽 mm
      // 荷载参数
      gFinish: 1.50,          // 面层+底面抹灰标准值 kN/m²（水平投影）
      gRail: 0.40,            // 栏杆扶手线荷载 kN/m
      qk: 3.50,               // 活荷载标准值 kN/m²
      psiQ: 0.50,             // 活载准永久值系数
      gammaG: is2020 ? 1.3 : 1.2,
      gammaQ: is2020 ? 1.5 : 1.4,
      // 材料与构造
      conc: "C30",
      rebar: "HRB400",
      distRebar: "HPB300",
      c: 20,
      autoBar: true,
      satisfyCrack: true,
      satisfyDefl: true,
      barD: 12, barS: 150,
      deflDenom: 200,         // l0 / 200 (GB 50010 表3.4.3 l0<7m)
      wLim: 0.30              // mm
    };
  }

  // 非均布荷载简支梁静力精确求解（支持低端平板 + 梯段斜板 + 高端平板三段不同均布荷载）
  function solveStairBeam(segs, lTot) {
    var totalW = 0, mAboutL = 0;
    segs.forEach(function (sg) {
      var len = sg.x1 - sg.x0;
      if (len <= 1e-6) { return; }
      var w = sg.q * len;
      totalW += w;
      mAboutL += w * (lTot - 0.5 * (sg.x0 + sg.x1));
    });
    var RA = totalW > 0 ? mAboutL / lTot : 0;
    var RB = totalW - RA;
    var N = 80, dx = lTot / N;
    var Mmax = 0, xMmax = lTot * 0.5, pts = [];
    var mCur = 0, vCur = RA;
    for (var i = 0; i <= N; i++) {
      var x = i * dx;
      var qAt = 0;
      for (var k = 0; k < segs.length; k++) {
        if (x >= segs[k].x0 - 1e-6 && x <= segs[k].x1 + 1e-6) { qAt = segs[k].q; break; }
      }
      pts.push({ x: x, M: mCur, V: vCur });
      if (mCur > Mmax) { Mmax = mCur; xMmax = x; }
      var mNext = mCur + vCur * dx - 0.5 * qAt * dx * dx;
      var vNext = vCur - qAt * dx;
      mCur = mNext; vCur = vNext;
    }
    var Vmax = Math.max(Math.abs(RA), Math.abs(RB));
    return { RA: RA, RB: RB, Mmax: Math.max(0, Mmax), xMmax: xMmax, Vmax: Vmax, pts: pts };
  }

  function calcBarArea(d, s) { return (Math.PI * d * d / 4) * (1000 / s); }

  function calcCrackAndDefl(M_k, M_q, l0Mm, hMm, h0Mm, As, dBar, cc, rb) {
    var b = 1000;
    var rho = As / (b * h0Mm);
    var rhoTE = Math.max(0.01, As / (0.5 * b * hMm));
    var alphaE = rb.Es / cc.Ec;
    // GB 50010 §7.1.2 裂缝宽度
    var wMax = 0, sigS = 0, psi = 0;
    if (M_k > 1e-6) {
      sigS = (M_k * 1e6) / (0.87 * h0Mm * As);
      psi = clamp(1.1 - 0.65 * cc.ftk / Math.max(rhoTE * sigS, 1e-3), 0.2, 1.0);
      var dEq = dBar / Math.max(rb.nu, 0.7);
      var cs = clamp(hMm - h0Mm - dBar * 0.5, 20, 65);
      wMax = 1.9 * psi * (sigS / rb.Es) * (1.9 * cs + 0.08 * dEq / rhoTE);
    }
    // GB 50010 §7.2.2 短期/长期刚度与跨中挠度
    var Bs = (rb.Es * As * h0Mm * h0Mm) / (1.15 * psi + 0.2 + 6 * alphaE * rho / 1.0);
    var theta = M_k > 1e-6 ? clamp((2.0 * M_q + 1.0 * (M_k - M_q)) / M_k, 1.0, 2.0) : 1.6;
    var Bl = Bs / Math.max(theta, 1.0);
    var fMm = (M_k > 1e-6) ? ((5 / 48) * (M_k * 1e6) * l0Mm * l0Mm / Math.max(Bl, 1e6)) : 0;
    return { sigS: sigS, psi: psi, rhoTE: rhoTE, wMax: wMax, Bs: Bs, Bl: Bl, theta: theta, fMm: fMm };
  }

  function calcStair(raw) {
    var p = Object.assign(defaultStairParams(raw && raw.codeConc), raw || {});
    var stMeta = STAIR_TYPES[p.stairType] || STAIR_TYPES.AT;
    var sup = SUPPORT_MODES[p.supportMode] || SUPPORT_MODES.elastic;
    var cc = CONC[p.conc] || CONC.C30;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var rbD = REBAR[p.distRebar] || REBAR.HPB300;

    var nStep = clamp(Math.round(num(p.nStep, 10)), 3, 30);
    var bs = clamp(num(p.bs, 260), 200, 380);
    var hs = clamp(num(p.hs, 150), 120, 210);
    var h = clamp(num(p.h, 110), 80, 300);
    var hPlat = clamp(num(p.hPlat, h), 80, 300);
    var Llow = stMeta.hasLow ? Math.max(0.4, num(p.Llow, 1.0)) : 0;
    var Lhigh = stMeta.hasHigh ? Math.max(0.4, num(p.Lhigh, 1.0)) : 0;
    var aL = clamp(num(p.aL, 200), 100, 600);
    var aR = clamp(num(p.aR, 200), 100, 600);
    var c = clamp(num(p.c, 20), 15, 50);
    var stairW = Math.max(0.6, num(p.stairW, 1.2));

    var Lflight = nStep * bs / 1000;
    var Htot = nStep * hs / 1000;
    var slopeRad = Math.atan(hs / bs);
    var slopeDeg = slopeRad * 180 / Math.PI;
    var cosA = Math.cos(slopeRad);
    var Lnet = Llow + Lflight + Lhigh;
    var l0 = Math.min(Lnet + 0.5 * (aL + aR) / 1000, Lnet + h / 1000); // 计算跨度（m，GB 50010 §5.2.3）
    var hEq = h / cosA + hs * 0.5; // 理正口径水平投影折算厚度 (mm)

    // 单位水平投影荷载 (kN/m²)
    var swStep = 25 * hEq / 1000;
    var swPlat = 25 * hPlat / 1000;
    var gRailArea = num(p.gRail, 0.40) / stairW;
    var gFinish = Math.max(0, num(p.gFinish, 1.50));
    var qk = Math.max(0, num(p.qk, 3.50));
    var psiQ = clamp(num(p.psiQ, 0.50), 0.2, 1.0);
    var gG = num(p.gammaG, p.codeConc === "GB50010-2020" ? 1.3 : 1.2);
    var gQ = num(p.gammaQ, p.codeConc === "GB50010-2020" ? 1.5 : 1.4);

    var gStepK = swStep + gFinish + gRailArea;
    var gPlatK = swPlat + gFinish * 0.75 + gRailArea;
    var qStepD = gG * gStepK + gQ * qk;
    var qPlatD = gG * gPlatK + gQ * qk;
    var qStepK = gStepK + qk;
    var qPlatK = gPlatK + qk;
    var qStepQ = gStepK + psiQ * qk;
    var qPlatQ = gPlatK + psiQ * qk;

    function buildSegs(qP, qS) {
      var segs = [], x = 0;
      if (Llow > 0) { segs.push({ x0: x, x1: x + Llow, q: qP }); x += Llow; }
      segs.push({ x0: x, x1: x + Lflight, q: qS }); x += Lflight;
      if (Lhigh > 0) { segs.push({ x0: x, x1: x + Lhigh, q: qP }); }
      return segs;
    }

    var scaleL = l0 / Math.max(Lnet, 0.5);
    var solD = solveStairBeam(buildSegs(qPlatD * scaleL, qStepD * scaleL), l0);
    var solK = solveStairBeam(buildSegs(qPlatK * scaleL, qStepK * scaleL), l0);
    var solQ = solveStairBeam(buildSegs(qPlatQ * scaleL, qStepQ * scaleL), l0);

    var MdMid = solD.Mmax * sup.cMid;
    var MdSup = solD.Mmax * sup.cSup;
    var MkMid = solK.Mmax * sup.cMid;
    var MqMid = solQ.Mmax * sup.cMid;
    var Vd = solD.Vmax;

    // 正截面配筋（1m 板带）
    var h0 = Math.max(50, h - c - 6);
    function calcAs(M) {
      if (M <= 1e-6) { return 0; }
      var am = (M * 1e6) / (cc.a1 * cc.fc * 1000 * h0 * h0);
      if (am >= 0.38) { return (M * 1e6) / (0.78 * rb.fy * h0); }
      var xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * am));
      return (cc.a1 * cc.fc * 1000 * xi * h0) / rb.fy;
    }
    var asMin = Math.max(0.002, 0.45 * cc.ft / rb.fy) * 1000 * h;
    var asBotCalc = calcAs(MdMid);
    var asBotNeed = Math.max(asBotCalc, asMin);
    var asSupCalc = Math.max(calcAs(MdSup), MdSup > 0 ? asMin : 0, asBotNeed * 0.5);
    var asDistNeed = Math.max(0.15 * asBotNeed, 0.0015 * 1000 * h);

    var wLim = Math.max(0.15, num(p.wLim, 0.30));
    var deflDenom = Math.max(150, num(p.deflDenom, 200));
    var fAllow = l0 * 1000 / deflDenom;

    var barBot = null, servBot = null;
    if (p.autoBar) {
      var dias = [8, 10, 12, 14, 16, 18];
      var gaps = [200, 180, 150, 140, 120, 100, 90, 80];
      var cands = [];
      for (var i = 0; i < dias.length; i++) {
        for (var j = 0; j < gaps.length; j++) {
          var a = calcBarArea(dias[i], gaps[j]);
          if (a >= asBotNeed) {
            var sv = calcCrackAndDefl(MkMid, MqMid, l0 * 1000, h, h - c - dias[i] * 0.5, a, dias[i], cc, rb);
            sv.fMm *= sup.cDefl;
            cands.push({ d: dias[i], s: gaps[j], area: a, sv: sv, okCr: sv.wMax <= wLim + 1e-6, okDf: sv.fMm <= fAllow + 1e-6 });
          }
        }
      }
      cands.sort(function (a, b) { return a.area - b.area; });
      var picked = cands.find(function (cd) {
        return (!p.satisfyCrack || cd.okCr) && (!p.satisfyDefl || cd.okDf);
      }) || cands[0] || { d: 18, s: 80, area: calcBarArea(18, 80), sv: calcCrackAndDefl(MkMid, MqMid, l0 * 1000, h, h0, calcBarArea(18, 80), 18, cc, rb) };
      barBot = { d: picked.d, s: picked.s, area: picked.area, text: "Φ" + picked.d + "@" + picked.s };
      servBot = picked.sv;
    } else {
      var dM = clamp(num(p.barD, 12), 8, 22), sM = clamp(num(p.barS, 150), 70, 250);
      var aM = calcBarArea(dM, sM);
      barBot = { d: dM, s: sM, area: aM, text: "Φ" + dM + "@" + sM };
      servBot = calcCrackAndDefl(MkMid, MqMid, l0 * 1000, h, h - c - dM * 0.5, aM, dM, cc, rb);
      servBot.fMm *= sup.cDefl;
    }

    // 支座负筋（取满足 asSupCalc 的经济规格，默认不小于跨中主筋一半）
    var barTop = { d: 10, s: 150, area: calcBarArea(10, 150), text: "Φ10@150" };
    [8, 10, 12, 14, 16].some(function (d) {
      return [200, 180, 150, 120, 100].some(function (sp) {
        var ar = calcBarArea(d, sp);
        if (ar >= asSupCalc) { barTop = { d: d, s: sp, area: ar, text: "Φ" + d + "@" + sp }; return true; }
        return false;
      });
    });
    // 分布筋
    var barDist = { d: 8, s: 200, area: calcBarArea(8, 200), text: "Φ8@200" };
    if (barDist.area < asDistNeed) { barDist = { d: 8, s: 150, area: calcBarArea(8, 150), text: "Φ8@150" }; }

    // 斜截面受剪（无箍筋板）
    var betaH = Math.pow(800 / Math.max(h0, 150), 0.25);
    var Vcap = 0.7 * Math.min(betaH, 1.0) * cc.ft * 1000 * h0 / 1000; // kN/m
    var shearOk = Vd <= Vcap + 1e-6;
    var rebarOk = barBot.area >= asBotNeed - 1e-3;
    var deflOk = servBot.fMm <= fAllow + 1e-6;
    var crackOk = servBot.wMax <= wLim + 1e-6;
    var thickOk = h >= Math.round(l0 * 1000 / 35);

    var checks = [
      { id: "rebar", name: "跨中底筋配筋",       val: barBot.text + " (" + fx(barBot.area, 0) + ")", lim: "≥" + fx(asBotNeed, 0) + " mm²/m", ratio: asBotNeed / Math.max(barBot.area, 1), ok: rebarOk },
      { id: "shear", name: "斜截面受剪 V ≤ Vc",  val: fx(Vd, 1) + " kN/m", lim: fx(Vcap, 1) + " kN/m", ratio: Vd / Math.max(Vcap, 1e-6), ok: shearOk },
      { id: "thick", name: "梯段板厚构造 h≥l₀/35", val: fx(h, 0) + " mm", lim: "≥" + fx(l0 * 1000 / 35, 0) + " mm", ratio: (l0 * 1000 / 35) / Math.max(h, 1), ok: thickOk },
      { id: "defl",  name: "挠度验算 (长期刚度)", val: fx(servBot.fMm, 2) + " mm", lim: fx(fAllow, 1) + " mm (l₀/" + deflDenom + ")", ratio: servBot.fMm / Math.max(fAllow, 1e-6), ok: deflOk },
      { id: "crack", name: "最大裂缝宽度 wmax",   val: fx(servBot.wMax, 3) + " mm", lim: fx(wLim, 2) + " mm", ratio: servBot.wMax / Math.max(wLim, 1e-6), ok: crackOk }
    ];
    var failCount = checks.filter(function (ch) { return !ch.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!rebarOk) { advices.push("手动底筋配筋不足，请增大直径或减小间距。"); }
    if (!shearOk) { advices.push("梯段板抗剪不足，请增大梯段板厚 h 或提高混凝土等级。"); }
    if (!thickOk) { advices.push("板厚 h=" + h + "mm 偏薄（建议 ≥ l₀/35 ≈ " + Math.ceil(l0 * 1000 / 35) + "mm），易引起挠度/裂缝超限。"); }
    if (!deflOk) { advices.push("挠度 f=" + fx(servBot.fMm, 1) + "mm > " + fx(fAllow, 1) + "mm，建议加厚梯段板（最有效）或增配受拉筋。"); }
    if (!crackOk) { advices.push("裂缝 wmax=" + fx(servBot.wMax, 3) + "mm > " + fx(wLim, 2) + "mm，建议优选小直径密排筋或加厚梯段板。"); }
    if (advices.length === 0) { advices.push("板式楼梯正/斜截面配筋、构造板厚、挠度与裂缝均满足 " + p.codeConc + " 要求。"); }

    return {
      memberType: "stair",
      params: p, stMeta: stMeta, sup: sup, cc: cc, rb: rb, rbD: rbD,
      geom: { nStep: nStep, bs: bs, hs: hs, h: h, hPlat: hPlat, h0: h0, hEq: hEq, cosA: cosA, slopeDeg: slopeDeg, Llow: Llow, Lflight: Lflight, Lhigh: Lhigh, Lnet: Lnet, l0: l0, Htot: Htot, aL: aL, aR: aR, c: c, stairW: stairW },
      loads: { swStep: swStep, swPlat: swPlat, gFinish: gFinish, gRail: num(p.gRail, 0.40), gRailArea: gRailArea, gStepK: gStepK, gPlatK: gPlatK, qStepD: qStepD, qPlatD: qPlatD, qStepK: qStepK, qPlatK: qPlatK, qStepQ: qStepQ, qPlatQ: qPlatQ, qk: qk, psiQ: psiQ, gG: gG, gQ: gQ },
      forces: { MdMid: MdMid, MdSup: MdSup, MkMid: MkMid, MqMid: MqMid, Vd: Vd, solD: solD, solK: solK, solQ: solQ },
      rebar: { asMin: asMin, asBotCalc: asBotCalc, asBotNeed: asBotNeed, asSupCalc: asSupCalc, asDistNeed: asDistNeed, barBot: barBot, barTop: barTop, barDist: barDist, ok: rebarOk },
      shear: { Vd: Vd, Vcap: Vcap, betaH: Math.min(betaH, 1.0), ok: shearOk },
      defl: { val: servBot.fMm, allow: fAllow, denom: deflDenom, Bs: servBot.Bs, Bl: servBot.Bl, theta: servBot.theta, alphaE: rb.Es / cc.Ec, ok: deflOk },
      crack: { val: servBot.wMax, allow: wLim, sigS: servBot.sigS, psi: servBot.psi, rhoTE: servBot.rhoTE, ok: crackOk },
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  function renderStairSVG(res, pal, viewMode) {
    var g = res.geom, rb = res.rebar;
    var isLight = pal.bg === "#f7f9fe";
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399";
    var dimC = pal.ok || "#34d399";
    var pillBg = isLight ? "rgba(255,255,255,0.9)" : "rgba(24,29,44,0.88)";

    // 小工具：绘制 CAD 标高符号（倒三角 + 水平短线 + 文字）
    function elevMark(x, y, label, alignRight) {
      var s = '<polygon points="' + x.toFixed(1) + ',' + y.toFixed(1) + ' ' + (x - 4.5).toFixed(1) + ',' + (y - 7).toFixed(1) + ' ' + (x + 4.5).toFixed(1) + ',' + (y - 7).toFixed(1) + '" fill="none" stroke="' + pal.text + '" stroke-width="1"/>';
      if (alignRight) {
        s += '<line x1="' + (x - 4.5).toFixed(1) + '" y1="' + (y - 7).toFixed(1) + '" x2="' + (x + 28).toFixed(1) + '" y2="' + (y - 7).toFixed(1) + '" stroke="' + pal.text + '" stroke-width="1"/>';
        s += '<text x="' + (x + 26).toFixed(1) + '" y="' + (y - 10.5).toFixed(1) + '" text-anchor="end" fill="' + pal.text + '" font-size="10" font-weight="600">' + esc(label) + '</text>';
      } else {
        s += '<line x1="' + (x - 28).toFixed(1) + '" y1="' + (y - 7).toFixed(1) + '" x2="' + (x + 4.5).toFixed(1) + '" y2="' + (y - 7).toFixed(1) + '" stroke="' + pal.text + '" stroke-width="1"/>';
        s += '<text x="' + (x - 26).toFixed(1) + '" y="' + (y - 10.5).toFixed(1) + '" text-anchor="start" fill="' + pal.text + '" font-size="10" font-weight="600">' + esc(label) + '</text>';
      }
      return s;
    }

    // 小工具：绘制断切锯齿线（表示平台板向右/左延续）
    function breakLine(x, yTop, yBot) {
      var ym = 0.5 * (yTop + yBot);
      var ext = 4;
      return '<path d="M' + x.toFixed(1) + ',' + (yTop - ext).toFixed(1) +
        ' L' + x.toFixed(1) + ',' + (ym - 3).toFixed(1) +
        ' L' + (x + 3.2).toFixed(1) + ',' + (ym - 1.2).toFixed(1) +
        ' L' + (x - 3.2).toFixed(1) + ',' + (ym + 1.2).toFixed(1) +
        ' L' + x.toFixed(1) + ',' + (ym + 3).toFixed(1) +
        ' L' + x.toFixed(1) + ',' + (yBot + ext).toFixed(1) +
        '" fill="none" stroke="' + concS + '" stroke-width="1.1"/>';
    }

    // 左图：参考理正工具箱 / 16G101-2 板式楼梯整浇剖面详图
    var W1 = 440, H1 = 276;
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg">';
    left += '<rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="12" y="18" fill="' + pal.dim + '" font-size="11" font-weight="700">' + esc(res.stMeta.label) + ' 剖面简图（l₀=' + fx(g.l0, 2) + 'm · ' + fx(g.slopeDeg, 1) + '°）</text>';

    var aLm = g.aL / 1000, aRm = g.aR / 1000;
    var stubM = 0.32;
    var totalM = stubM + aLm + g.Lnet + aRm + stubM;
    var sc = Math.min(342 / Math.max(totalM, 2.2), 116 / Math.max(g.Htot + 0.15, 1.0));
    var drawnW = totalM * sc;
    var xOrig = 52 + (366 - drawnW) * 0.5;
    var yBase = 166;
    var yTop = yBase - g.Htot * sc;

    var stubPx = stubM * sc;
    var aLPx = Math.max(12, aLm * sc);
    var aRPx = Math.max(12, aRm * sc);
    var xBL0 = xOrig + stubPx;
    var xBL1 = xBL0 + aLPx;
    var xStep0 = xBL1 + g.Llow * sc;
    var xStep1 = xStep0 + g.Lflight * sc;
    var xBR0 = xStep1 + g.Lhigh * sc;
    var xBR1 = xBR0 + aRPx;
    var xEnd = xBR1 + stubPx;

    // 真实板厚与梯梁高度（以垂直投影表示斜板法向厚度 h / cosα）
    var tPlatPx = Math.max(6, (g.hPlat / 1000) * sc);
    var hVertPx = Math.max(tPlatPx, (g.h / 1000 / Math.max(g.cosA, 0.5)) * sc);
    var hbPx = Math.max(hVertPx + 8, Math.min(28, ((Math.max(g.hPlat, g.h) + 260) / 1000) * sc));
    var mSlope = g.Htot / Math.max(g.Lflight, 0.1);
    var stepW = (g.Lflight * sc) / g.nStep;
    var stepH = (g.Htot * sc) / g.nStep;

    // 拼装整浇梯板 + 左梯梁 TL1 + 右梯梁 TL2 连续外轮廓（与理正/16G101-2一致）
    var pts = [];
    // 上轮廓（左 → 右）
    pts.push([xOrig, yBase]);
    pts.push([xStep0, yBase]);
    var curX = xStep0, curY = yBase;
    for (var s = 0; s < g.nStep; s++) {
      curY -= stepH;
      pts.push([curX, curY]);
      curX += stepW;
      pts.push([curX, curY]);
    }
    pts.push([xEnd, yTop]);

    // 下轮廓（右 → 左）
    pts.push([xEnd, yTop + tPlatPx]);
    pts.push([xBR1, yTop + tPlatPx]);
    pts.push([xBR1, yTop + hbPx]);
    pts.push([xBR0, yTop + hbPx]);
    if (g.Lhigh > 1e-4) {
      var xJoinR = xStep1 + Math.max(0, hVertPx - tPlatPx) / Math.max(mSlope, 0.1);
      xJoinR = Math.min(xBR0, Math.max(xStep0, xJoinR));
      pts.push([xBR0, yTop + tPlatPx]);
      pts.push([xJoinR, yTop + tPlatPx]);
    } else {
      pts.push([xBR0, yTop + hVertPx]);
    }
    if (g.Llow > 1e-4) {
      var xJoinL = xStep0 + Math.max(0, hVertPx - tPlatPx) / Math.max(mSlope, 0.1);
      xJoinL = Math.min(xStep1, Math.max(xStep0, xJoinL));
      pts.push([xJoinL, yBase + tPlatPx]);
      pts.push([xBL1, yBase + tPlatPx]);
    } else {
      pts.push([xBL1, yBase + hVertPx]);
    }
    pts.push([xBL1, yBase + hbPx]);
    pts.push([xBL0, yBase + hbPx]);
    pts.push([xBL0, yBase + tPlatPx]);
    pts.push([xOrig, yBase + tPlatPx]);

    var poly = pts.map(function (pt) { return pt[0].toFixed(1) + "," + pt[1].toFixed(1); }).join(" ");
    left += '<polygon points="' + poly + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.4" stroke-linejoin="miter"/>';
    // 两侧平台板截断锯齿线
    left += breakLine(xOrig, yBase, yBase + tPlatPx);
    left += breakLine(xEnd, yTop, yTop + tPlatPx);

    // 标高符号（±0.000 与 +H）
    left += elevMark(xOrig + 6, yBase, "±0.000", false);
    left += elevMark(xEnd - 6, yTop, "+" + fx(g.Htot, 3), true);

    // 梯梁编号标注（TL1 / TL2）
    left += '<text x="' + (0.5 * (xBL0 + xBL1)).toFixed(1) + '" y="' + (yBase + hbPx + 11).toFixed(1) + '" text-anchor="middle" fill="' + pal.dim + '" font-size="10" font-weight="600">TL1</text>';
    var tl2LblY = yTop + hbPx + 11;
    left += '<text x="' + (0.5 * (xBR0 + xBR1)).toFixed(1) + '" y="' + tl2LblY.toFixed(1) + '" text-anchor="middle" fill="' + pal.dim + '" font-size="10" font-weight="600">TL2</text>';

    // 左侧总高度尺寸线（H = n × hs），与 ±0.000 标记错开避免重叠
    var xDimV = Math.max(18, xOrig - 24);
    var yDimVBot = yBase;
    left += '<line x1="' + xDimV.toFixed(1) + '" y1="' + yTop.toFixed(1) + '" x2="' + xDimV.toFixed(1) + '" y2="' + yDimVBot.toFixed(1) + '" stroke="' + dimC + '" stroke-width="1"/>';
    left += '<line x1="' + (xDimV - 4).toFixed(1) + '" y1="' + yTop.toFixed(1) + '" x2="' + (xOrig - 2).toFixed(1) + '" y2="' + yTop.toFixed(1) + '" stroke="' + dimC + '" stroke-width="0.7" stroke-opacity="0.65"/>';
    left += '<line x1="' + (xDimV - 4).toFixed(1) + '" y1="' + yDimVBot.toFixed(1) + '" x2="' + (xOrig - 2).toFixed(1) + '" y2="' + yDimVBot.toFixed(1) + '" stroke="' + dimC + '" stroke-width="0.7" stroke-opacity="0.65"/>';
    left += '<line x1="' + (xDimV - 3).toFixed(1) + '" y1="' + (yTop + 3).toFixed(1) + '" x2="' + (xDimV + 3).toFixed(1) + '" y2="' + (yTop - 3).toFixed(1) + '" stroke="' + dimC + '" stroke-width="1.3"/>';
    left += '<line x1="' + (xDimV - 3).toFixed(1) + '" y1="' + (yDimVBot + 3).toFixed(1) + '" x2="' + (xDimV + 3).toFixed(1) + '" y2="' + (yDimVBot - 3).toFixed(1) + '" stroke="' + dimC + '" stroke-width="1.3"/>';
    left += '<text x="' + (xDimV - 5).toFixed(1) + '" y="' + (0.5 * (yTop + yDimVBot) - 6).toFixed(1) + '" text-anchor="middle" transform="rotate(-90 ' + (xDimV - 5).toFixed(1) + ' ' + (0.5 * (yTop + yDimVBot) - 6).toFixed(1) + ')" fill="' + dimC + '" font-size="10" font-weight="600">' + g.nStep + '×' + g.hs + '=' + fx(g.Htot * 1000, 0) + '</text>';

    // 斜板中段标注板厚 h
    var midIdx = Math.floor(g.nStep * 0.5);
    var xMid = xStep0 + (midIdx + 0.35) * stepW;
    var yMidSoff = yBase - (midIdx + 0.35) * stepH + hVertPx;
    left += '<line x1="' + xMid.toFixed(1) + '" y1="' + (yMidSoff + 2).toFixed(1) + '" x2="' + (xMid + 14).toFixed(1) + '" y2="' + (yMidSoff + 18).toFixed(1) + '" stroke="' + dimC + '" stroke-width="0.9"/>';
    left += '<rect x="' + (xMid + 11).toFixed(1) + '" y="' + (yMidSoff + 11).toFixed(1) + '" width="44" height="14" rx="2" fill="' + pillBg + '"/>';
    left += '<text x="' + (xMid + 13).toFixed(1) + '" y="' + (yMidSoff + 22).toFixed(1) + '" fill="' + dimC + '" font-size="10" font-weight="600">h=' + g.h + '</text>';

    // 底部水平尺寸线（分段：低端平板 | 踏步投影 n×bs | 高端平板），位于 TL1 标注下方留出充裕间距
    var yDimH = 228;
    var hSegs = [];
    if (g.Llow > 1e-4) { hSegs.push([xBL1, xStep0, fx(g.Llow * 1000, 0)]); }
    hSegs.push([xStep0, xStep1, g.nStep + "×" + g.bs + "=" + fx(g.Lflight * 1000, 0)]);
    if (g.Lhigh > 1e-4) { hSegs.push([xStep1, xBR0, fx(g.Lhigh * 1000, 0)]); }
    left += '<line x1="' + xBL1.toFixed(1) + '" y1="' + yDimH + '" x2="' + xBR0.toFixed(1) + '" y2="' + yDimH + '" stroke="' + dimC + '" stroke-width="1"/>';
    [xBL1, xStep0, xStep1, xBR0].forEach(function (xt, idx) {
      if ((idx === 1 && g.Llow <= 1e-4) || (idx === 2 && g.Lhigh <= 1e-4)) { return; }
      var yExtTop = (idx >= 2) ? (yTop + hbPx + 14) : (yBase + tPlatPx + 2);
      if (idx === 0) { yExtTop = yBase + hbPx + 14; }
      left += '<line x1="' + xt.toFixed(1) + '" y1="' + yExtTop.toFixed(1) + '" x2="' + xt.toFixed(1) + '" y2="' + (yDimH + 5) + '" stroke="' + dimC + '" stroke-width="0.7" stroke-opacity="0.7"/>';
      left += '<line x1="' + (xt - 3).toFixed(1) + '" y1="' + (yDimH + 3) + '" x2="' + (xt + 3).toFixed(1) + '" y2="' + (yDimH - 3) + '" stroke="' + dimC + '" stroke-width="1.3"/>';
    });
    hSegs.forEach(function (sg) {
      left += '<text x="' + (0.5 * (sg[0] + sg[1])).toFixed(1) + '" y="' + (yDimH - 4) + '" text-anchor="middle" fill="' + dimC + '" font-size="10" font-weight="600">' + sg[2] + '</text>';
    });

    // 底部结论信息条（与尺寸线充分留白，绝不重叠）
    left += '<text x="' + (W1 * 0.5) + '" y="249" text-anchor="middle" fill="' + pal.accent + '" font-size="10.4" font-weight="700">Md跨=' + fx(res.forces.MdMid, 2) + ' · Md支=' + fx(res.forces.MdSup, 2) + ' kN·m/m · V=' + fx(res.forces.Vd, 1) + ' kN/m</text>';
    left += '<text x="' + (W1 * 0.5) + '" y="266" text-anchor="middle" fill="' + pal.dim + '" font-size="10">heq=' + fx(g.hEq, 0) + 'mm · f=' + fx(res.defl.val, 2) + 'mm · w=' + fx(res.crack.val, 3) + 'mm · 支座宽 ' + g.aL + '/' + g.aR + 'mm</text>';
    left += '</svg>';

    // 右图：现浇板式楼梯配筋大样图（完全参照用户CAD大样图：分离展开②⑤、40d弯锚带180°弯钩、三处④分布筋、①底筋贯通锚入支座）
    var W2 = 340, H2 = 276;
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg">';
    right += '<rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="12" y="18" fill="' + pal.dim + '" font-size="11" font-weight="700">现浇板式楼梯配筋大样图 (1m板宽)</text>';

    // 5级等踏步 (sw=34, sh=20, 斜率=20/34=0.5882) + TL1(B1: x=36..62) + TL2(B2: x=232..258) + 两侧延续板
    // 内阴角：(62,178)..(232,78)；垂直板厚 hv=22 -> 板底：(62,200)..(232,100)
    right += '<polygon points="18,178 62,178 62,158 96,158 96,138 130,138 130,118 164,118 164,98 198,98 198,78 276,78 276,92 258,92 258,116 232,116 232,100 62,200 62,216 36,216 36,192 18,192" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.3" stroke-linejoin="miter"/>';
    right += breakLine(18, 178, 192);
    right += breakLine(276, 78, 92);

    // ① 底筋（红线，全长严格直线平行板底，直接伸入 TL1/TL2 内，两端带紧贴主筋的小 180° 弯钩）
    right += '<path d="M49.5,199.4 L45.8,201.6 A2.1,2.1 0 0,0 47.9,205.2 L246.2,88.6 A2.1,2.1 0 0,0 244.1,85.0 L240.4,87.2" fill="none" stroke="' + rebarC + '" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>';
    // ② 低端支座负筋（绿线，伸入L2/4带小弯折，斜直入TL1外侧下折40d带180°弯钩）
    right += '<path d="M44,207 L41,210 L41,194 L62,182 L105,157 L107,160" fill="none" stroke="' + compC + '" stroke-width="1.9" stroke-linejoin="round"/>';
    // ⑤ 高端支座负筋（绿线，伸入L2/4带小弯折，斜直入TL2外侧下折40d带180°弯钩）
    right += '<path d="M187,111 L189,107 L232,82 L252,82 L252,109 L249,106" fill="none" stroke="' + compC + '" stroke-width="1.9" stroke-linejoin="round"/>';

    // ④ 分布筋圆点（低端负筋下方、跨中底筋上方、高端负筋下方共三处）
    [[75,178],[85,172],[95,166],
     [134,149],[144,143],[154,137],
     [199,105],[209,99],[219,93]].forEach(function (d) {
      right += '<circle cx="' + d[0] + '" cy="' + d[1] + '" r="2.2" fill="' + pal.accent + '"/>';
    });

    // 分离展开大样 ②（左上方空白区）
    right += '<path d="M46,109 L42,112 L42,84 L96,52 L98,56" fill="none" stroke="' + compC + '" stroke-width="1.8" stroke-linejoin="round"/>';
    right += '<line x1="33" y1="84" x2="33" y2="112" stroke="' + dimC + '" stroke-width="0.9"/>';
    right += '<line x1="30" y1="84" x2="40" y2="84" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<line x1="30" y1="112" x2="40" y2="112" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<text x="29" y="101" text-anchor="end" fill="' + dimC + '" font-size="10" font-weight="600">40d</text>';
    right += '<line x1="56" y1="90" x2="96" y2="90" stroke="' + dimC + '" stroke-width="0.9"/>';
    right += '<line x1="56" y1="78" x2="56" y2="94" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<line x1="96" y1="58" x2="96" y2="94" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<text x="76" y="103" text-anchor="middle" fill="' + dimC + '" font-size="10" font-weight="600">L2/4</text>';
    right += '<circle cx="67" cy="54" r="7.5" fill="none" stroke="' + pal.text + '" stroke-width="0.9"/>';
    right += '<text x="67" y="57.5" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="700">2</text>';

    // 分离展开大样 ⑤（右下方空白区）
    right += '<path d="M206,192 L204,188 L262,154 L262,184 L258,181" fill="none" stroke="' + compC + '" stroke-width="1.8" stroke-linejoin="round"/>';
    right += '<line x1="272" y1="154" x2="272" y2="184" stroke="' + dimC + '" stroke-width="0.9"/>';
    right += '<line x1="264" y1="154" x2="275" y2="154" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<line x1="264" y1="184" x2="275" y2="184" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<text x="276" y="173" text-anchor="start" fill="' + dimC + '" font-size="10" font-weight="600">40d</text>';
    right += '<circle cx="228" cy="156" r="7.5" fill="none" stroke="' + pal.text + '" stroke-width="0.9"/>';
    right += '<text x="228" y="159.5" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="700">5</text>';

    // 剖面内钢筋编号引出 ① 与 ④
    right += '<line x1="152" y1="144" x2="162" y2="174" stroke="' + pal.text + '" stroke-width="0.8"/>';
    right += '<circle cx="165" cy="181" r="7.5" fill="none" stroke="' + pal.text + '" stroke-width="0.9"/>';
    right += '<text x="165" y="184.5" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="700">1</text>';
    right += '<line x1="134" y1="144" x2="122" y2="122" stroke="' + pal.text + '" stroke-width="0.8"/>';
    right += '<circle cx="118" cy="115" r="7.5" fill="none" stroke="' + pal.text + '" stroke-width="0.9"/>';
    right += '<text x="118" y="118.5" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="700">4</text>';

    // 支座宽 B1 / B2 与 L2/4 标注
    right += '<line x1="36" y1="227" x2="62" y2="227" stroke="' + dimC + '" stroke-width="0.9"/>';
    right += '<line x1="36" y1="218" x2="36" y2="230" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<line x1="62" y1="218" x2="62" y2="230" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<text x="49" y="238" text-anchor="middle" fill="' + dimC + '" font-size="10" font-weight="600">B1</text>';

    right += '<line x1="189" y1="54" x2="258" y2="54" stroke="' + dimC + '" stroke-width="0.9"/>';
    right += '<line x1="189" y1="50" x2="189" y2="70" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<line x1="232" y1="50" x2="232" y2="74" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<line x1="258" y1="50" x2="258" y2="74" stroke="' + dimC + '" stroke-width="0.7"/>';
    right += '<text x="210" y="50" text-anchor="middle" fill="' + dimC + '" font-size="10" font-weight="600">L2/4</text>';
    right += '<text x="245" y="50" text-anchor="middle" fill="' + dimC + '" font-size="10" font-weight="600">B2</text>';

    // 底部配筋汇总
    right += '<text x="170" y="253" text-anchor="middle" fill="' + rebarC + '" font-size="10.4" font-weight="700">①底筋: ' + esc(rb.barBot.text) + ' · ②⑤面筋: ' + esc(rb.barTop.text) + '</text>';
    right += '<text x="170" y="269" text-anchor="middle" fill="' + pal.dim + '" font-size="10">④分布筋: ' + esc(rb.barDist.text) + ' · h=' + g.h + 'mm · c=' + res.params.c + 'mm</text>';
    right += '</svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderStairKpi(r) {
    return [
      { sec: "sec-rebar", label: "跨中弯矩 / 底筋", val: r.rebar.barBot.text, sub: "Md=" + fx(r.forces.MdMid, 2) + "kN·m · 实" + fx(r.rebar.barBot.area, 0) + "mm²", ok: r.rebar.ok },
      { sec: "sec-rebar", label: "支座负筋 / 分布筋", val: r.rebar.barTop.text, sub: "分布 " + r.rebar.barDist.text + " · h=" + r.geom.h + "mm", ok: r.shear.ok },
      { sec: "sec-shear", label: "斜截面受剪 V",     val: fx(r.shear.Vd, 1) + " kN/m", sub: "限值 Vc=" + fx(r.shear.Vcap, 1) + " kN/m", ok: r.shear.ok },
      { sec: "sec-defl",  label: "挠度验算",         val: fx(r.defl.val, 2) + " mm", sub: "限值 " + fx(r.defl.allow, 1) + "mm (l₀/" + r.defl.denom + ")", ok: r.defl.ok },
      { sec: "sec-crack", label: "最大裂缝宽度",     val: fx(r.crack.val, 3) + " mm", sub: "限值 " + fx(r.crack.allow, 2) + " mm", ok: r.crack.ok }
    ];
  }

  function renderStairCalcHtml(r, mode) {
    var p = r.params, g = r.geom, ld = r.loads, f = r.forces, rb = r.rebar, sh = r.shear, df = r.defl, cr = r.crack;
    var isDetail = (mode === "detail");
    var maxEta = Math.max.apply(null, r.checks.map(function (ck) { return ck.ratio || 0; }));
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>板式楼梯设计' + (isDetail ? "详细" : "简明") + '计算书</h2>' +
      '<span class="tbx-badge ' + (r.ok ? "ok" : "fail") + '">' + (r.ok ? ("✔ 全部 " + r.checks.length + " 项满足") : ("✘ " + r.failCount + " 项不满足")) + '</span></div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>' + esc(p.codeConc) + ' · 16G101-2 · GB 50009-2012</span><span><b>型式：</b>' + esc(r.stMeta.label) + ' · ' + esc(r.sup.label) + ' · ηmax=' + fx(maxEta, 3) + '</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计概况</h3><table class="tbx-tbl"><tbody>' +
        '<tr><th>踏步与梯段</th><td>' + g.nStep + '步 × ' + g.bs + '×' + g.hs + 'mm (H=' + fx(g.Htot, 2) + 'm, ' + fx(g.slopeDeg, 1) + '°)</td><th>跨度 / 折算厚</th><td><b>l₀=' + fx(g.l0, 2) + 'm</b> · h=' + g.h + 'mm · heq=' + fx(g.hEq, 0) + 'mm</td></tr>' +
        '<tr><th>材料 / 保护层</th><td>' + esc(p.conc) + ' / ' + esc(p.rebar) + ' · c=' + g.c + 'mm</td><th>荷载(梯段)</th><td>gk=' + fx(ld.gStepK, 2) + ' · qk=' + fx(ld.qk, 2) + ' · qd=' + fx(ld.qStepD, 2) + ' kN/m²</td></tr>' +
        '<tr><th>控制内力(1m宽)</th><td>Md跨=' + fx(f.MdMid, 2) + ' · Md支=' + fx(f.MdSup, 2) + ' kN·m · V=' + fx(f.Vd, 1) + ' kN</td><th>实配钢筋</th><td>底 <b>' + esc(rb.barBot.text) + '</b> · 面 <b>' + esc(rb.barTop.text) + '</b> · 分 ' + esc(rb.barDist.text) + '</td></tr>' +
        '</tbody></table></div>');
      h.push('<div class="tbx-sec" id="sec-rebar"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' +
        (r.ok ? ("✔ 板式楼梯全部 " + r.checks.length + " 项验算通过") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div>' +
        '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    // ===== 详细审核级计算书（8章，可逐项手工复核） =====
    var amMid = (f.MdMid * 1e6) / (r.cc.a1 * r.cc.fc * 1000 * g.h0 * g.h0);
    var xiMid = amMid >= 0.38 ? 0 : (1 - Math.sqrt(Math.max(0, 1 - 2 * amMid)));
    var h0Bot = g.h - g.c - rb.barBot.d * 0.5;
    var rhoBot = rb.barBot.area / (1000 * h0Bot);
    var csEff = clamp(g.h - h0Bot - rb.barBot.d * 0.5, 20, 65);
    var dEq = rb.barBot.d / Math.max(r.rb.nu, 0.7);
    var scaleL = g.l0 / Math.max(g.Lnet, 0.5);

    h.push('<div class="tbx-sec" id="sec-mat"><h3>一、材料强度、几何尺寸与折算厚度</h3><div class="tbx-formula-box">' +
      eqStep("1. 材料力学参数", esc(p.codeConc) + " 表4.1.3~4.2.3", [
        '混凝土 <b>' + esc(p.conc) + '</b>：<code>fc=' + r.cc.fc + '</code>，<code>ft=' + r.cc.ft + '</code>，<code>ftk=' + r.cc.ftk + ' MPa</code>，<code>Ec=' + r.cc.Ec + ' MPa</code>，<code>α₁=' + fx(r.cc.a1, 2) + '</code>',
        '受力筋 <b>' + esc(p.rebar) + '</b>：<code>fy=' + r.rb.fy + ' MPa</code>，<code>Es=' + r.rb.Es + ' MPa</code>，<code>ν=' + fx(r.rb.nu, 1) + '</code>，弹性模量比 <code>αE = Es/Ec = ' + fx(df.alphaE, 2) + '</code>',
        '分布筋 <b>' + esc(p.distRebar) + '</b>：<code>fy=' + r.rbD.fy + ' MPa</code>；混凝土保护层 <code>c=' + g.c + ' mm</code>'
      ]) +
      eqStep("2. 梯段几何、计算跨度与水平投影折算厚度", "16G101-2 / GB 50010 §5.2.3", [
        '型式：<b>' + esc(r.stMeta.label) + '</b>；踏步 <code>' + g.nStep + '×(' + g.bs + '×' + g.hs + ' mm)</code> → 水平投影 <code>L_flight=' + fx(g.Lflight, 2) + ' m</code>，总高 <code>H=' + fx(g.Htot, 2) + ' m</code>',
        '坡度角：<code>α = atan(' + g.hs + '/' + g.bs + ') = <b>' + fx(g.slopeDeg, 2) + '°</b></code>，<code>cosα = <b>' + fx(g.cosA, 4) + '</b></code>',
        '净跨 <code>Lnet = ' + fx(g.Llow, 2) + '+' + fx(g.Lflight, 2) + '+' + fx(g.Lhigh, 2) + ' = ' + fx(g.Lnet, 2) + ' m</code>；左/右支座宽 <code>' + g.aL + '/' + g.aR + ' mm</code> → 计算跨度 <code>l₀ = min(Lnet+(aL+aR)/2, Lnet+h) = <b>' + fx(g.l0, 3) + ' m</b></code>',
        '水平投影折算厚度（理正口径）：<code>heq = h/cosα + hs/2 = ' + g.h + '/' + fx(g.cosA, 4) + ' + ' + fx(g.hs * 0.5, 1) + ' = <b>' + fx(g.hEq, 1) + ' mm</b></code>'
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-load"><h3>二、非均布三段荷载与组合推导（1m 板宽）</h3><div class="tbx-formula-box">' +
      eqStep("标准值、设计值与准永久值分解", "GB 50009-2012", [
        '梯段自重：<code>sw = 25×heq/1000 = 25×' + fx(g.hEq / 1000, 3) + ' = ' + fx(ld.swStep, 2) + ' kN/m²</code>；平台自重：<code>25×' + g.hPlat + '/1000 = ' + fx(ld.swPlat, 2) + ' kN/m²</code>',
        '栏杆折算面荷载：<code>gRail/W = ' + fx(ld.gRail, 2) + '/' + fx(g.stairW, 2) + ' = ' + fx(ld.gRailArea, 2) + ' kN/m²</code>；面层抹灰 <code>' + fx(ld.gFinish, 2) + ' kN/m²</code>',
        '梯段恒载标准值 <code>gk = ' + fx(ld.gStepK, 2) + ' kN/m²</code>；活荷载 <code>qk = ' + fx(ld.qk, 2) + ' kN/m²</code>（<code>ψq=' + fx(ld.psiQ, 2) + '</code>，<code>γG=' + fx(ld.gG, 2) + '</code>，<code>γQ=' + fx(ld.gQ, 2) + '</code>）',
        '梯段组合：基本 <code>qd = γG·gk+γQ·qk = <b>' + fx(ld.qStepD, 2) + ' kN/m²</b></code>，标准 <code>qs = <b>' + fx(ld.qStepK, 2) + ' kN/m²</b></code>，准永 <code>qq = <b>' + fx(ld.qStepQ, 2) + ' kN/m²</b></code>',
        (g.Llow > 0 || g.Lhigh > 0) ? ('平板组合：基本 <code>qd,p = <b>' + fx(ld.qPlatD, 2) + '</b></code>，标准 <code>' + fx(ld.qPlatK, 2) + '</code>，准永 <code>' + fx(ld.qPlatQ, 2) + ' kN/m²</code>') : ''
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-force"><h3>三、静力内力分析与支座弯矩分配</h3><div class="tbx-formula-box">' +
      eqStep("三段均布荷载简支梁精确解（×支座分配系数）", "结构力学静力平衡", [
        '按计算跨度等效缩放系数 <code>l₀/Lnet = ' + fx(scaleL, 3) + '</code>，80 步积分求得简支包络：',
        '设计支座反力：<code>RA=' + fx(f.solD.RA, 2) + ' kN/m</code>，<code>RB=' + fx(f.solD.RB, 2) + ' kN/m</code> → 控制剪力 <code>Vd = <b>' + fx(f.Vd, 2) + ' kN/m</b></code>',
        '简支最大弯矩：基本 <code>M0,d=' + fx(f.solD.Mmax, 2) + '</code>（<code>x=' + fx(f.solD.xMmax, 2) + ' m</code>），标准 <code>M0,k=' + fx(f.solK.Mmax, 2) + '</code>，准永 <code>M0,q=' + fx(f.solQ.Mmax, 2) + ' kN·m/m</code>',
        '支座模式 <b>' + esc(r.sup.label) + '</b>（<code>cMid=' + fx(r.sup.cMid, 2) + '</code>，<code>cSup=' + fx(r.sup.cSup, 2) + '</code>，<code>cDefl=' + fx(r.sup.cDefl, 2) + '</code>）：<br>' +
        '跨中 <code>Md,mid = <b>' + fx(f.MdMid, 2) + '</b></code> / <code>Mk,mid = ' + fx(f.MkMid, 2) + '</code> / <code>Mq,mid = ' + fx(f.MqMid, 2) + ' kN·m/m</code>；支座负弯矩 <code>Md,sup = <b>' + fx(f.MdSup, 2) + ' kN·m/m</b></code>'
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-rebar"><h3>四、正截面受弯配筋计算（1m 板带）</h3><div class="tbx-formula-box">' +
      eqStep("跨中底筋、支座负筋与分布钢筋", esc(p.codeConc) + " §6.2.10 / §8.5.1", [
        '有效高度（估算）<code>h₀ = h - c - 6 = ' + g.h + ' - ' + g.c + ' - 6 = ' + fx(g.h0, 0) + ' mm</code>；最小配筋 <code>As,min = max(0.20%, 0.45·ft/fy)·b·h = <b>' + fx(rb.asMin, 0) + ' mm²/m</b></code>',
        '跨中弯矩系数：<code>αs = Md,mid×10⁶/(α₁·fc·b·h₀²) = <b>' + fx(amMid, 4) + '</b></code>，相对受压区高度 <code>ξ = ' + (amMid >= 0.38 ? '≥0.38(近似)' : fx(xiMid, 4)) + '</code>',
        '跨中底筋计算 <code>As = <b>' + fx(rb.asBotCalc, 0) + '</b> mm²/m</code>（控制需求 <code>' + fx(rb.asBotNeed, 0) + '</code>）→ 实配 <b>' + esc(rb.barBot.text) + '</b>（<code>' + fx(rb.barBot.area, 0) + ' mm²/m</code>） ' + badge(rb.ok),
        '支座负筋需求 <code>max(As,sup, As,min, 0.5As,bot) = <b>' + fx(rb.asSupCalc, 0) + '</b> mm²/m</code> → 实配 <b>' + esc(rb.barTop.text) + '</b>（<code>' + fx(rb.barTop.area, 0) + ' mm²/m</code>）',
        '分布钢筋需求 <code>max(0.15As,bot, 0.15%bh) = ' + fx(rb.asDistNeed, 0) + ' mm²/m</code> → 实配 <b>' + esc(rb.barDist.text) + '</b>（<code>' + fx(rb.barDist.area, 0) + ' mm²/m</code>）'
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-shear"><h3>五、斜截面受剪验算</h3><div class="tbx-formula-box">' +
      eqStep("无箍筋板斜截面抗剪承载力", esc(p.codeConc) + " §6.3.4", [
        '截面高度影响系数 <code>βh = min((800/max(h₀,150))^0.25, 1.0) = ' + fx(sh.betaH, 3) + '</code>',
        '<code>Vd = <b>' + fx(sh.Vd, 2) + ' kN/m</b> ≤ Vc = 0.7·βh·ft·b·h₀ = 0.7×' + fx(sh.betaH, 3) + '×' + r.cc.ft + '×1000×' + fx(g.h0, 0) + '/1000 = <b>' + fx(sh.Vcap, 2) + ' kN/m</b></code> ' + badge(sh.ok)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-defl"><h3>六、短期/长期刚度与挠度验算</h3><div class="tbx-formula-box">' +
      eqStep("刚度与跨中挠度（含支座刚度修正系数）", esc(p.codeConc) + " §7.2.2 / 表3.4.3", [
        '实配底筋 <code>' + esc(rb.barBot.text) + '</code>：<code>h₀=' + fx(h0Bot, 1) + ' mm</code>，<code>ρ = As/(b·h₀) = ' + fx(rhoBot * 100, 3) + '%</code>，<code>θ = ' + fx(df.theta, 3) + '</code>',
        '短期刚度 <code>Bs = Es·As·h₀²/(1.15ψ+0.2+6αE·ρ) = <b>' + fx(df.Bs / 1e12, 3) + '×10¹² N·mm²</b></code>；长期刚度 <code>Bl = Bs/θ = <b>' + fx(df.Bl / 1e12, 3) + '×10¹² N·mm²</b></code>',
        '跨中挠度：<code>f = cDefl(' + fx(r.sup.cDefl, 2) + ') × (5/48)·Mk·l₀²/Bl = <b>' + fx(df.val, 2) + ' mm</b> ≤ l₀/' + df.denom + ' = ' + fx(df.allow, 1) + ' mm</code> ' + badge(df.ok)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-crack"><h3>七、最大裂缝宽度验算</h3><div class="tbx-formula-box">' +
      eqStep("按荷载标准组合计算最大裂缝宽度", esc(p.codeConc) + " §7.1.2", [
        '有效配筋率 <code>ρte = max(0.01, As/(0.5bh)) = ' + fx(cr.rhoTE, 4) + '</code>；等效直径 <code>deq = d/ν = ' + fx(dEq, 1) + ' mm</code>；净距 <code>cs=' + fx(csEff, 1) + ' mm</code>',
        '钢筋应力：<code>σs = Mk×10⁶/(0.87·h₀·As) = <b>' + fx(cr.sigS, 1) + ' MPa</b></code>',
        '不均匀系数：<code>ψ = 1.1 - 0.65·ftk/(ρte·σs) = <b>' + fx(cr.psi, 3) + '</b></code>',
        '最大裂缝：<code>wmax = 1.9·ψ·(σs/Es)·(1.9cs + 0.08deq/ρte) = <b>' + fx(cr.val, 3) + ' mm</b> ≤ ' + fx(cr.allow, 2) + ' mm</code> ' + badge(cr.ok)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-sum"><h3>八、全部验算结论汇总</h3>' +
      '<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' +
      (r.ok ? ("✔ 板式楼梯全部 " + r.checks.length + " 项验算通过（最大利用率 η=" + fx(maxEta, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  var api = {
    CONC: CONC, REBAR: REBAR, STAIR_TYPES: STAIR_TYPES, SUPPORT_MODES: SUPPORT_MODES,
    defaultStairParams: defaultStairParams,
    calcStair: calcStair,
    renderStairSVG: renderStairSVG,
    renderStairKpi: renderStairKpi,
    renderStairCalcHtml: renderStairCalcHtml
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameStairToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
