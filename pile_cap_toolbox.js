/* FrameLab 桩基承台（含单桩承载力分层土表估算） 工具箱模块
 * 严格依据 JGJ 94-2008《建筑桩基技术规范》 & GB 50010-2010
 * 支持：单桩(1) / 双桩(2) / 三桩等边(3) / 四桩矩形(4) 独立承台
 * 覆盖：单桩竖向反力分布、可选分层土表估算单桩抗压/抗拔特征值 Ra/Rta、
 *       柱冲切（§5.9.7）、角桩冲切（§5.9.8）、斜截面受剪（§5.9.10）、正截面抗弯配筋与最小配筋率 0.15%（§4.2.3）
 */
(function (global) {
  "use strict";

  var CONC = {
    C25: { fcu: 25, fc: 11.9, ft: 1.27, a1: 1.00 },
    C30: { fcu: 30, fc: 14.3, ft: 1.43, a1: 1.00 },
    C35: { fcu: 35, fc: 16.7, ft: 1.57, a1: 1.00 },
    C40: { fcu: 40, fc: 19.1, ft: 1.71, a1: 1.00 },
    C45: { fcu: 45, fc: 21.1, ft: 1.80, a1: 1.00 }
  };
  var REBAR = {
    HRB400: { name: "HRB400", fy: 360, sym: "Φ" },
    HRB500: { name: "HRB500", fy: 435, sym: "Φ" }
  };
  var PILE_DIAS = [12, 14, 16, 18, 20, 22, 25];
  var PILE_SPS = [200, 180, 150, 140, 120, 100];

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
  function barAreaPerM(d, s) { return (Math.PI * d * d / 4) * (1000 / s); }

  function defaultPileSoilLayers() {
    return [
      { name: "1层 杂填土",       h: 1.5, qsik: 18, qpk: 0,    lamU: 0.65 },
      { name: "2层 粉质粘土",     h: 5.5, qsik: 38, qpk: 0,    lamU: 0.70 },
      { name: "3层 粉砂(中密)",   h: 6.0, qsik: 55, qpk: 0,    lamU: 0.65 },
      { name: "4层 强风化/砾卵石", h: 3.0, qsik: 75, qpk: 2200, lamU: 0.75 }
    ];
  }

  function defaultPileCapParams(codeConc) {
    return {
      codeConc: codeConc || "GB50010-2010",
      pileCount: 4,            // 1 | 2 | 3 | 4
      conc: "C35",
      rebar: "HRB400",
      // 桩与承台几何（mm / m）
      dp: 500,                 // 桩径 mm
      spX: 1500,               // X向桩中心距 mm（通常 ≥3d）
      spY: 1500,               // Y向桩中心距 mm（四桩用）
      edgeP: 450,              // 桩中心至承台边缘距离 mm（≥d）
      Hcap: 1000,              // 承台总高度 mm
      cBot: 100,               // 桩顶嵌入承台底保护层厚度(含嵌入50+筋距) mm
      // 柱截面 mm
      bc: 500, hc: 500,
      // 柱底内力（标准值用于单桩反力校验，基本组合设计值用于冲切/剪切/配筋）
      Nk: 2200, Mxk: 100, Myk: 70,
      gammaComb: 1.35,         // 组合放大系数（直接输入设计值时可关闭）
      autoDesignForce: true,
      Nd: 2970, Mxd: 135, Myd: 95,
      // 单桩承载力
      useSoilEst: true,        // 使用分层土表估算 Ra/Rta
      RaManual: 950,           // 手动输入单桩抗压特征值 kN
      RtaManual: 350,          // 手动输入单桩抗拔特征值 kN
      pileL: 14.0,             // 有效桩长 m（从承台底算起）
      soilLayers: defaultPileSoilLayers(),
      autoBar: true,
      barDia: 18, barSp: 150
    };
  }

  // JGJ 94-2008 §5.3.5 分层土表估算单桩竖向抗压/抗拔特征值 Ra / Rta（经验参数法）
  function estimateSinglePile(p) {
    var d = Math.max(0.25, num(p.dp, 500) / 1000);
    var u = Math.PI * d;
    var Ap = Math.PI * d * d / 4;
    var Ltot = Math.max(3.0, num(p.pileL, 14.0));
    var layers = Array.isArray(p.soilLayers) && p.soilLayers.length ? p.soilLayers : defaultPileSoilLayers();
    var zRem = Ltot, Qsk = 0, Qtk = 0, qpkEnd = 0, rows = [];
    for (var i = 0; i < layers.length && zRem > 1e-4; i++) {
      var ly = layers[i];
      var hUse = Math.min(Math.max(0, num(ly.h, 2)), zRem);
      var qs = Math.max(0, num(ly.qsik, 30));
      var lam = clamp(num(ly.lamU, 0.70), 0.4, 0.85);
      var dQs = u * qs * hUse;
      var dQt = u * lam * qs * hUse;
      Qsk += dQs;
      Qtk += dQt;
      if (zRem - hUse <= 1e-4 || i === layers.length - 1) { qpkEnd = Math.max(0, num(ly.qpk, 0)); }
      rows.push({ name: ly.name || ((i + 1) + "层"), hUse: hUse, qsik: qs, lamU: lam, qpk: num(ly.qpk, 0), dQs: dQs, dQt: dQt });
      zRem -= hUse;
    }
    if (zRem > 1e-4 && layers.length) {
      var last = layers[layers.length - 1];
      var qsL = Math.max(0, num(last.qsik, 40)), lamL = clamp(num(last.lamU, 0.70), 0.4, 0.85);
      Qsk += u * qsL * zRem;
      Qtk += u * lamL * qsL * zRem;
      qpkEnd = Math.max(0, num(last.qpk, 0));
      rows.push({ name: (last.name || "持力层") + "(延伸)", hUse: zRem, qsik: qsL, lamU: lamL, qpk: qpkEnd, dQs: u * qsL * zRem, dQt: u * lamL * qsL * zRem });
    }
    var Qpk = qpkEnd * Ap;
    var Quk = Qsk + Qpk;
    var Ra = Quk / 2.0;  // JGJ 94-2008 §5.2.2 安全系数 K = 2
    var Rta = Qtk / 2.0;
    return { d: d, u: u, Ap: Ap, Ltot: Ltot, rows: rows, Qsk: Qsk, Qpk: Qpk, Quk: Quk, qpkEnd: qpkEnd, Ra: Ra, Rta: Rta };
  }

  function calcPileCap(raw) {
    var p = Object.assign(defaultPileCapParams(raw && raw.codeConc), raw || {});
    var cc = CONC[p.conc] || CONC.C30;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var nP = [1, 2, 3, 4].indexOf(Number(p.pileCount)) >= 0 ? Number(p.pileCount) : 4;
    var dp = clamp(num(p.dp, 500), 250, 1600);
    var bPile = 0.8 * dp; // JGJ 94 圆桩换算方桩边长 bc = 0.8d
    var spX = Math.max(2.2 * dp, num(p.spX, 1500));
    var spY = Math.max(2.2 * dp, num(p.spY, 1500));
    var edgeP = Math.max(0.6 * dp, num(p.edgeP, Math.max(400, dp * 0.9)));
    var Hcap = clamp(num(p.Hcap, 1000), 400, 3000);
    var cBot = clamp(num(p.cBot, 100), 70, 200);
    var h0 = Math.max(250, Hcap - cBot);
    var bc = Math.max(250, num(p.bc, 500)), hc = Math.max(250, num(p.hc, 500));

    // 生成各桩坐标（相对于承台中心，mm）
    var coords = [];
    var Lx = 2 * edgeP, Ly = 2 * edgeP;
    if (nP === 1) {
      coords = [{ x: 0, y: 0 }];
    } else if (nP === 2) {
      Lx = spX + 2 * edgeP;
      Ly = 2 * edgeP;
      coords = [{ x: -spX / 2, y: 0 }, { x: spX / 2, y: 0 }];
    } else if (nP === 3) {
      // 等边三角形（边长 spX），重心位于原点
      var hTri = spX * Math.sqrt(3) / 2;
      Lx = spX + 2 * edgeP;
      Ly = hTri + 2 * edgeP;
      coords = [
        { x: 0, y: -2 * hTri / 3 },
        { x: -spX / 2, y: hTri / 3 },
        { x: spX / 2, y: hTri / 3 }
      ];
    } else {
      Lx = spX + 2 * edgeP;
      Ly = spY + 2 * edgeP;
      coords = [
        { x: -spX / 2, y: -spY / 2 }, { x: spX / 2, y: -spY / 2 },
        { x: -spX / 2, y: spY / 2 },  { x: spX / 2, y: spY / 2 }
      ];
    }

    // 单桩承载力特征值（估算 / 手动）
    var pileEst = p.useSoilEst ? estimateSinglePile(p) : null;
    var Ra = p.useSoilEst ? pileEst.Ra : Math.max(50, num(p.RaManual, 950));
    var Rta = p.useSoilEst ? pileEst.Rta : Math.max(0, num(p.RtaManual, 350));

    // 承台自重（按标准值估算，仅用于单桩反力校验）
    var A_cap_m2 = (nP === 3) ? ((Lx * Ly * 0.72) / 1e6) : ((Lx * Ly) / 1e6);
    var GkCap = 20 * A_cap_m2 * (Hcap / 1000); // 折减浮重度约 20 kN/m³（承台与覆土）
    var Nk = num(p.Nk, 2800), Mxk = num(p.Mxk, 120), Myk = num(p.Myk, 80);
    var gC = num(p.gammaComb, 1.35);
    var Nd = p.autoDesignForce ? (Nk * gC) : num(p.Nd, Nk * gC);
    var Mxd = p.autoDesignForce ? (Mxk * gC) : num(p.Mxd, Mxk * gC);
    var Myd = p.autoDesignForce ? (Myk * gC) : num(p.Myd, Myk * gC);

    // 桩顶反力（JGJ 94 §5.1.1：Qk = (Fk+Gk)/n ± My·xi/Σxi² ± Mx·yi/Σyi²）
    var sumX2 = coords.reduce(function (s, q) { return s + q.x * q.x; }, 0);
    var sumY2 = coords.reduce(function (s, q) { return s + q.y * q.y; }, 0);
    var pilesK = coords.map(function (q, i) {
      var Qk = (Nk + GkCap) / nP + (sumX2 > 1 ? (Myk * 1e3 * q.x / sumX2) : 0) + (sumY2 > 1 ? (Mxk * 1e3 * q.y / sumY2) : 0);
      var Qd = Nd / nP + (sumX2 > 1 ? (Myd * 1e3 * q.x / sumX2) : 0) + (sumY2 > 1 ? (Mxd * 1e3 * q.y / sumY2) : 0);
      return { id: i + 1, x: q.x, y: q.y, Qk: Qk, Qd: Qd };
    });
    var QkMax = Math.max.apply(null, pilesK.map(function (q) { return q.Qk; }));
    var QkMin = Math.min.apply(null, pilesK.map(function (q) { return q.Qk; }));
    var QkAvg = (Nk + GkCap) / nP;
    var QdMax = Math.max.apply(null, pilesK.map(function (q) { return q.Qd; }));
    var RaLim = (Math.abs(Mxk) > 1e-3 || Math.abs(Myk) > 1e-3) ? (1.2 * Ra) : Ra;
    var pileAvgOk = QkAvg <= Ra + 1e-3;
    var pileMaxOk = QkMax <= RaLim + 1e-3;
    var pileUpliftOk = QkMin >= -Rta - 1e-3;

    // 高度影响系数 βhp（JGJ 94 §5.9.7：βhp = (800/h0)^(1/4)，h0∈[800, 2000]）
    var betaHp = Math.pow(800 / clamp(h0, 800, 2000), 0.25);

    // 1. 柱对承台的冲切（JGJ 94 §5.9.7）
    var FlCol = nP === 1 ? 0 : Math.max(0, Nd - (nP >= 3 ? 0 : 0)); // 所有桩均在冲切锥体外
    var a0x = Math.max(0.2 * h0, Math.min(h0, (nP === 3 ? (spX * 0.5) : (spX * 0.5 - bPile * 0.5)) - bc * 0.5));
    var a0y = Math.max(0.2 * h0, Math.min(h0, (nP === 4 ? (spY * 0.5 - bPile * 0.5) : h0) - hc * 0.5));
    var lamX = clamp(a0x / h0, 0.2, 1.0);
    var lamY = clamp(a0y / h0, 0.2, 1.0);
    var b0x = 0.84 / (lamX + 0.2);
    var b0y = 0.84 / (lamY + 0.2);
    var FcapCol = nP === 1 ? 1e9 : (2 * (b0x * (bc + a0y) + b0y * (hc + a0x)) * betaHp * cc.ft * h0 / 1000);
    var colPunchOk = (nP === 1) || (FlCol <= FcapCol + 1e-3);

    // 2. 角桩对承台的冲切（JGJ 94 §5.9.8：三桩/四桩适用）
    var FcapCorner = 1e9, FlCorner = 0, cornerOk = true;
    if (nP >= 3) {
      FlCorner = Math.max(0, QdMax);
      var a1x = Math.max(0.2 * h0, Math.min(h0, spX * 0.5 - bc * 0.5 - bPile * 0.5));
      var a1y = Math.max(0.2 * h0, Math.min(h0, (nP === 4 ? spY * 0.5 : spX * 0.433) - hc * 0.5 - bPile * 0.5));
      var b1x = 0.56 / (clamp(a1x / h0, 0.2, 1.0) + 0.2);
      var b1y = 0.56 / (clamp(a1y / h0, 0.2, 1.0) + 0.2);
      var cEff1 = bPile + a1y * 0.5 + edgeP * 0.5;
      var cEff2 = bPile + a1x * 0.5 + edgeP * 0.5;
      FcapCorner = (b1x * cEff1 + b1y * cEff2) * betaHp * cc.ft * h0 / 1000;
      cornerOk = FlCorner <= FcapCorner + 1e-3;
    }

    // 3. 斜截面受剪（JGJ 94 §5.9.10：柱边至桩边连线）
    var nSidePiles = nP === 4 ? 2 : (nP === 3 ? 2 : (nP === 2 ? 1 : 0));
    var Vd = nP === 1 ? 0 : (nSidePiles * Math.max(0, QdMax));
    var aShear = Math.max(0.25 * h0, spX * 0.5 - bc * 0.5 - bPile * 0.5);
    var lamS = clamp(aShear / h0, 0.25, 3.0);
    var betaHs = Math.pow(800 / clamp(h0, 800, 2000), 0.25);
    var alphaV = 1.75 / (lamS + 1.0);
    var Vcap = nP === 1 ? 1e9 : (alphaV * betaHs * cc.ft * Ly * h0 / 1000);
    var shearOk = (nP === 1) || (Vd <= Vcap + 1e-3);

    // 4. 正截面抗弯配筋（JGJ 94 §5.9.2：柱边计算截面）
    var armM = Math.max(0, spX * 0.5 - bc * 0.5); // mm
    var MdX = nP === 1 ? 0 : (nSidePiles * Math.max(0, QdMax) * armM / 1000); // kN·m
    var AsCalcX = MdX > 1e-4 ? ((MdX * 1e6) / (0.9 * rb.fy * h0)) : 0; // JGJ 94 近似或精确式
    var AsMinX = 0.0015 * Ly * h0; // JGJ 94 §4.2.3 最小配筋率 0.15%
    var AsNeedX = Math.max(AsCalcX, AsMinX);
    var AsNeedPerM = AsNeedX / Math.max(Ly / 1000, 0.5);

    var barD = clamp(num(p.barDia, 18), 12, 28), barS = clamp(num(p.barSp, 150), 100, 200);
    if (p.autoBar !== false) {
      var best = null;
      for (var i = 0; i < PILE_DIAS.length; i++) {
        for (var j = 0; j < PILE_SPS.length; j++) {
          var ar = barAreaPerM(PILE_DIAS[i], PILE_SPS[j]);
          if (ar + 1e-4 >= AsNeedPerM) {
            if (!best || ar < best.area) { best = { d: PILE_DIAS[i], s: PILE_SPS[j], area: ar }; }
          }
        }
      }
      if (best) { barD = best.d; barS = best.s; }
    }
    var AsProvPerM = barAreaPerM(barD, barS);
    var AsProvTot = AsProvPerM * (Ly / 1000);
    var rebarOk = AsProvTot + 1e-2 >= AsNeedX;

    var checks = [
      { id: "pile-avg", name: "单桩平均反力 Qk,avg ≤ Ra", val: fx(QkAvg, 1) + " kN", lim: "≤" + fx(Ra, 1) + " kN", ratio: QkAvg / Math.max(Ra, 1), ok: pileAvgOk },
      { id: "pile-max", name: "单桩最大反力 Qk,max ≤ " + (RaLim > Ra ? "1.2Ra" : "Ra"), val: fx(QkMax, 1) + " kN", lim: "≤" + fx(RaLim, 1) + " kN", ratio: QkMax / Math.max(RaLim, 1), ok: pileMaxOk },
      { id: "col-p",    name: "柱对承台冲切 Fl ≤ Fcap", val: nP === 1 ? "单桩免验" : (fx(FlCol, 0) + " kN"), lim: nP === 1 ? "—" : ("≤" + fx(FcapCol, 0) + " kN"), ratio: nP === 1 ? 0 : (FlCol / Math.max(FcapCol, 1)), ok: colPunchOk },
      { id: "cor-p",    name: "角桩冲切 Fl,角 ≤ Fcap,角", val: nP < 3 ? "免验" : (fx(FlCorner, 0) + " kN"), lim: nP < 3 ? "—" : ("≤" + fx(FcapCorner, 0) + " kN"), ratio: nP < 3 ? 0 : (FlCorner / Math.max(FcapCorner, 1)), ok: cornerOk },
      { id: "shear",    name: "斜截面受剪 Vd ≤ Vc", val: nP === 1 ? "单桩免验" : (fx(Vd, 0) + " kN"), lim: nP === 1 ? "—" : ("≤" + fx(Vcap, 0) + " kN"), ratio: nP === 1 ? 0 : (Vd / Math.max(Vcap, 1)), ok: shearOk },
      { id: "rebar",    name: "底部受弯配筋 (ρ≥0.15%)", val: rb.sym + barD + "@" + barS + " (" + fx(AsProvTot, 0) + ")", lim: "≥" + fx(AsNeedX, 0) + " mm²", ratio: AsNeedX / Math.max(AsProvTot, 1), ok: rebarOk }
    ];
    if (QkMin < 0) {
      checks.push({ id: "uplift", name: "单桩抗拔反力 |Qk,min| ≤ Rta", val: fx(-QkMin, 1) + " kN", lim: "≤" + fx(Rta, 1) + " kN", ratio: -QkMin / Math.max(Rta, 1), ok: pileUpliftOk });
    }

    var failCount = checks.filter(function (ck) { return !ck.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!pileAvgOk || !pileMaxOk) { advices.push("单桩抗压反力超限，请增加桩数、加深桩长或增大桩径。"); }
    if (!colPunchOk || !cornerOk) { advices.push("冲切承载力不足，请加高承台 H 或提高混凝土等级。"); }
    if (!shearOk) { advices.push("斜截面受剪不足，请加高承台 H 或减小桩距。"); }
    if (!rebarOk) { advices.push("底部主筋不足，请增大钢筋直径或减小间距。"); }
    if (ok) { advices.push(nP + "桩承台（" + fx(Lx / 1000, 2) + "×" + fx(Ly / 1000, 2) + "×" + fx(Hcap / 1000, 2) + "m，实配 " + rb.sym + barD + "@" + barS + "）满足 JGJ 94-2008 要求。"); }

    return {
      memberType: "pile_cap", params: p, cc: cc, rb: rb,
      geom: { nP: nP, dp: dp, bPile: bPile, spX: spX, spY: spY, edgeP: edgeP, Lx: Lx, Ly: Ly, Hcap: Hcap, cBot: cBot, h0: h0, bc: bc, hc: hc, coords: coords },
      pileEst: pileEst,
      pilesK: pilesK,
      forces: { GkCap: GkCap, Nk: Nk, Mxk: Mxk, Myk: Myk, Nd: Nd, Mxd: Mxd, Myd: Myd, QkMax: QkMax, QkMin: QkMin, QkAvg: QkAvg, QdMax: QdMax, Ra: Ra, Rta: Rta, RaLim: RaLim },
      checksCap: { betaHp: betaHp, FlCol: FlCol, FcapCol: FcapCol, FlCorner: FlCorner, FcapCorner: FcapCorner, Vd: Vd, Vcap: Vcap, lamS: lamS, alphaV: alphaV, MdX: MdX, armM: armM, AsCalcX: AsCalcX, AsMinX: AsMinX, AsNeedX: AsNeedX, AsProvPerM: AsProvPerM, AsProvTot: AsProvTot, barD: barD, barS: barS },
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  function renderPileCapSVG(res, pal, viewMode) {
    var g = res.geom, f = res.forces, cc = res.checksCap;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399";
    var W1 = 360, H1 = 250, W2 = 340, H2 = 250;

    // 左图：平面布置
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">' + g.nP + '桩承台平面 (' + fx(g.Lx / 1000, 2) + '×' + fx(g.Ly / 1000, 2) + 'm)</text>';
    var sc = Math.min(200 / Math.max(g.Lx, 600), 150 / Math.max(g.Ly, 600));
    var cx = W1 * 0.5, cy = 126;
    if (g.nP === 3) {
      var pts = g.coords.map(function (q) { return (cx + q.x * 1.45 * sc).toFixed(1) + "," + (cy + q.y * 1.45 * sc).toFixed(1); });
      left += '<polygon points="' + pts.join(" ") + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
    } else {
      left += '<rect x="' + (cx - g.Lx * sc / 2).toFixed(1) + '" y="' + (cy - g.Ly * sc / 2).toFixed(1) + '" width="' + (g.Lx * sc).toFixed(1) + '" height="' + (g.Ly * sc).toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
    }
    var rP = Math.max(10, g.dp * sc * 0.5);
    res.pilesK.forEach(function (pk) {
      var px = cx + pk.x * sc, py = cy + pk.y * sc;
      left += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="' + rP.toFixed(1) + '" fill="' + pal.bg + '" stroke="' + pal.accent + '" stroke-width="2"/>';
      left += '<text x="' + px.toFixed(1) + '" y="' + (py + 3.5).toFixed(1) + '" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="700">' + fx(pk.Qk, 0) + '</text>';
    });
    left += '<rect x="' + (cx - g.bc * sc / 2).toFixed(1) + '" y="' + (cy - g.hc * sc / 2).toFixed(1) + '" width="' + (g.bc * sc).toFixed(1) + '" height="' + (g.hc * sc).toFixed(1) + '" fill="' + compC + '" fill-opacity="0.35" stroke="' + compC + '" stroke-width="1.5"/>';
    left += '<text x="' + cx + '" y="232" text-anchor="middle" fill="' + pal.dim + '" font-size="10">单桩反力 Qk(kN) · Ra=' + fx(f.Ra, 0) + 'kN · d=' + g.dp + 'mm</text></svg>';

    // 右图：剖面配筋图
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">承台剖面 (H=' + g.Hcap + ' · h₀=' + g.h0 + 'mm)</text>';
    right += '<rect x="142" y="38" width="56" height="54" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
    right += '<rect x="52" y="92" width="236" height="72" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
    if (g.nP === 1) {
      right += '<rect x="148" y="158" width="44" height="58" fill="' + concF + '" stroke="' + pal.accent + '" stroke-width="1.4"/>';
    } else {
      right += '<rect x="86" y="158" width="38" height="58" fill="' + concF + '" stroke="' + pal.accent + '" stroke-width="1.4"/>';
      right += '<rect x="216" y="158" width="38" height="58" fill="' + concF + '" stroke="' + pal.accent + '" stroke-width="1.4"/>';
    }
    right += '<line x1="62" y1="150" x2="278" y2="150" stroke="' + rebarC + '" stroke-width="3"/>';
    right += '<text x="170" y="232" text-anchor="middle" fill="' + rebarC + '" font-size="10" font-weight="700">底筋: ' + res.rb.sym + cc.barD + '@' + cc.barS + ' (双向' + (g.nP === 3 ? '/三向' : '') + ')</text></svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderPileCapKpi(r) {
    return [
      { sec: "sec-pile",  label: "单桩最大反力", val: fx(r.forces.QkMax, 0) + " kN", sub: "限值 " + fx(r.forces.RaLim, 0) + " kN", ok: r.checks[1].ok },
      { sec: "sec-punch", label: "柱冲切验算",   val: r.geom.nP === 1 ? "免验" : (fx(r.checksCap.FlCol, 0) + " kN"), sub: r.geom.nP === 1 ? "单桩承台" : ("限值 " + fx(r.checksCap.FcapCol, 0) + "kN"), ok: r.checks[2].ok },
      { sec: "sec-punch", label: "角桩冲切",     val: r.geom.nP < 3 ? "免验" : (fx(r.checksCap.FlCorner, 0) + " kN"), sub: r.geom.nP < 3 ? "—" : ("限值 " + fx(r.checksCap.FcapCorner, 0) + "kN"), ok: r.checks[3].ok },
      { sec: "sec-shear", label: "斜截面受剪",   val: r.geom.nP === 1 ? "免验" : (fx(r.checksCap.Vd, 0) + " kN"), sub: r.geom.nP === 1 ? "—" : ("Vc=" + fx(r.checksCap.Vcap, 0) + "kN"), ok: r.checks[4].ok },
      { sec: "sec-rebar", label: "承台底筋",     val: r.rb.sym + r.checksCap.barD + "@" + r.checksCap.barS, sub: "Md=" + fx(r.checksCap.MdX, 1) + "kN·m", ok: r.checks[5].ok }
    ];
  }

  function renderPileCapCalcHtml(r, mode) {
    var isDetail = mode === "detail", g = r.geom, f = r.forces, cc = r.checksCap;
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>' + g.nP + '桩承台设计' + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>JGJ 94-2008《建筑桩基技术规范》 · ' + esc(r.params.codeConc) + '</span><span><b>尺寸：</b>' + fx(g.Lx / 1000, 2) + '×' + fx(g.Ly / 1000, 2) + '×' + fx(g.Hcap / 1000, 2) + 'm · d=' + g.dp + 'mm</span></div>');
    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 桩基承台验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    if (r.pileEst) {
      var pe = r.pileEst;
      var sRows = pe.rows.map(function (rw) {
        return '<tr><td>' + esc(rw.name) + '</td><td>' + fx(rw.hUse, 2) + '</td><td>' + fx(rw.qsik, 0) + '</td><td>' + fx(rw.qpk, 0) + '</td><td>' + fx(rw.dQs, 1) + '</td><td>' + fx(rw.dQt, 1) + '</td></tr>';
      }).join("");
      h.push('<div class="tbx-sec" id="sec-pile"><h3>一、单桩竖向抗压/抗拔承载力特征值估算</h3>' +
        '<div style="overflow-x:auto"><table class="tbx-tbl"><thead><tr><th>土层</th><th>有效厚(m)</th><th>qsik(kPa)</th><th>qpk(kPa)</th><th>侧阻 Qsk(kN)</th><th>抗拔 Qtk(kN)</th></tr></thead><tbody>' + sRows + '</tbody></table></div>' +
        '<div class="tbx-formula-box" style="margin-top:6px">' + eqStep("单桩特征值汇总（K=2.0）", "JGJ 94-2008 §5.2.2 / §5.3.5", [
          '桩周长 <code>u=πd=' + fx(pe.u, 3) + ' m</code>，桩端面积 <code>Ap=' + fx(pe.Ap, 3) + ' m²</code>，有效桩长 <code>L=' + fx(pe.Ltot, 2) + ' m</code>',
          '<code>Quk = Qsk + Qpk = ' + fx(pe.Qsk, 1) + ' + ' + fx(pe.Qpk, 1) + ' = ' + fx(pe.Quk, 1) + ' kN</code> → <b><code>Ra = Quk/2 = ' + fx(pe.Ra, 1) + ' kN</code></b>；<b><code>Rta = ' + fx(pe.Rta, 1) + ' kN</code></b>'
        ]) + '</div></div>');
    }

    h.push('<div class="tbx-sec" id="sec-punch"><h3>二、柱冲切、角桩冲切与斜截面受剪</h3><div class="tbx-formula-box" id="sec-shear">' +
      eqStep("1. 单桩顶反力", "JGJ 94-2008 §5.1.1", [
        '<code>Gk,cap = ' + fx(f.GkCap, 1) + ' kN</code>；<code>Qk,avg = ' + fx(f.QkAvg, 1) + ' kN</code>，<code>Qk,max = ' + fx(f.QkMax, 1) + ' kN</code>，<code>Qk,min = ' + fx(f.QkMin, 1) + ' kN</code>'
      ]) +
      eqStep("2. 冲切与受剪承载力", "JGJ 94-2008 §5.9.7 / §5.9.8 / §5.9.10", [
        '高度影响系数：<code>βhp = (800/h₀)^0.25 = ' + fx(cc.betaHp, 3) + '</code>（h₀=' + g.h0 + 'mm）',
        '柱冲切：<code>Fl=' + fx(cc.FlCol, 0) + ' kN</code> vs <code>Fcap=' + fx(cc.FcapCol, 0) + ' kN</code> ' + badge(r.checks[2].ok),
        g.nP >= 3 ? ('角桩冲切：<code>Fl,角=' + fx(cc.FlCorner, 0) + ' kN</code> vs <code>Fcap,角=' + fx(cc.FcapCorner, 0) + ' kN</code> ' + badge(r.checks[3].ok)) : '',
        '斜截面受剪：<code>αv=1.75/(λ+1)=' + fx(cc.alphaV, 3) + '</code> → <code>Vd=' + fx(cc.Vd, 0) + ' kN</code> vs <code>Vc=' + fx(cc.Vcap, 0) + ' kN</code> ' + badge(r.checks[4].ok)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-rebar"><h3>三、正截面受弯配筋计算</h3><div class="tbx-formula-box">' +
      eqStep("柱边弯矩与底筋", "JGJ 94-2008 §5.9.2 / §4.2.3", [
        '弯矩计算值：<code>Md = ' + fx(cc.MdX, 2) + ' kN·m</code>（臂长 ' + fx(cc.armM, 0) + 'mm）',
        '<code>As,calc = Md·10⁶/(0.9·fy·h₀) = ' + fx(cc.AsCalcX, 0) + ' mm²</code>；<code>As,min = 0.0015·B·h₀ = ' + fx(cc.AsMinX, 0) + ' mm²</code>',
        '实配：<b>' + r.rb.sym + cc.barD + '@' + cc.barS + '</b>（总面积 <b>' + fx(cc.AsProvTot, 0) + ' mm²</b>） ' + badge(r.checks[5].ok)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-sum"><h3>验算结论汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 桩基承台验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  var api = {
    CONC: CONC, REBAR: REBAR,
    defaultPileSoilLayers: defaultPileSoilLayers,
    defaultPileCapParams: defaultPileCapParams,
    estimateSinglePile: estimateSinglePile,
    calcPileCap: calcPileCap,
    renderPileCapSVG: renderPileCapSVG,
    renderPileCapKpi: renderPileCapKpi,
    renderPileCapCalcHtml: renderPileCapCalcHtml
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FramePileCapToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
