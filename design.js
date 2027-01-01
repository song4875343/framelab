/* FrameLab 设计分析引擎（YJK / PKPM 风格专业后处理，GB 50010-2010/2020 & GB 50017-2003/2017）
 *
 * 升级特性：
 *   1. 自动识别杆件类型（梁 / 柱 / 斜撑，基于 2D/3D 空间倾角），支持单根杆件手动覆盖；
 *   2. 三区段加密采样包络（方案 A：左/底 [0, 0.25L]，中 [0.25L, 0.75L]，右/顶 [0.75L, L]），
 *      支持多工况荷载组合（基本组合 ULS / 标准组合 SLS-k / 准永久组合 SLS-q）全站位遍历，
 *      精确记录每项控制内力的组合号与作用位置 x；
 *   3. 混凝土梁：左/中/右三截面各自独立进行上部受弯（单/双筋）、下部受弯（单/双筋）、斜截面受剪、
 *      最小配筋率、净距与多排布筋、最大裂缝宽度（GB 50010 §7.1）及实配承载力 Mu/Vu 反算，
 *      以及整梁短期/长期刚度与挠度验算（GB 50010 §7.2）；
 *   4. 混凝土柱/斜撑：柱底/柱中/柱顶三截面轴压比、计算长度与二阶效应、对称/四边纵筋笼自动选筋、
 *      接入 FrameColumnPMM 纤维截面双向偏压 PMM 精确核对与斜截面受剪验算；
 *   5. 钢构件：三区段压弯/剪力强度与整体稳定验算（自动联动 FrameSteelToolbox）；
 *   6. 支持单构件微调实配钢筋/箍筋/环境/抗震等级后的毫秒级实时反算（redesignMember）。
 *
 * 单位约定：长度 m（截面内部换算 mm）、力 kN、弯矩 kN·m、应力 MPa（材料表）。
 * 兼容旧版 FrameDesign API（runDesign / designMember / mdCalcBook / mdSummary / ctrlForces / storyDrift）。
 */
(function (global) {
  "use strict";

  /* ---------------- 1. 规范参数表 ---------------- */

  var CONC = {
    C20: { fcu: 20, fck: 13.4, fc: 9.6,  ftk: 1.54, ft: 1.10, Ec: 25500, a1: 1.00, b1: 0.80, bc: 1.00 },
    C25: { fcu: 25, fck: 16.7, fc: 11.9, ftk: 1.78, ft: 1.27, Ec: 28000, a1: 1.00, b1: 0.80, bc: 1.00 },
    C30: { fcu: 30, fck: 20.1, fc: 14.3, ftk: 2.01, ft: 1.43, Ec: 30000, a1: 1.00, b1: 0.80, bc: 1.00 },
    C35: { fcu: 35, fck: 23.4, fc: 16.7, ftk: 2.20, ft: 1.57, Ec: 31500, a1: 1.00, b1: 0.80, bc: 1.00 },
    C40: { fcu: 40, fck: 26.8, fc: 19.1, ftk: 2.39, ft: 1.71, Ec: 32500, a1: 1.00, b1: 0.80, bc: 1.00 },
    C45: { fcu: 45, fck: 29.6, fc: 21.1, ftk: 2.51, ft: 1.80, Ec: 33500, a1: 1.00, b1: 0.80, bc: 1.00 },
    C50: { fcu: 50, fck: 32.4, fc: 23.1, ftk: 2.64, ft: 1.89, Ec: 34500, a1: 1.00, b1: 0.80, bc: 1.00 },
    C55: { fcu: 55, fck: 35.5, fc: 25.3, ftk: 2.74, ft: 1.96, Ec: 35500, a1: 0.99, b1: 0.79, bc: 0.97 },
    C60: { fcu: 60, fck: 38.5, fc: 27.5, ftk: 2.85, ft: 2.04, Ec: 36000, a1: 0.98, b1: 0.78, bc: 0.93 },
    C65: { fcu: 65, fck: 41.5, fc: 29.7, ftk: 2.93, ft: 2.09, Ec: 36500, a1: 0.97, b1: 0.77, bc: 0.90 },
    C70: { fcu: 70, fck: 44.5, fc: 31.8, ftk: 2.99, ft: 2.14, Ec: 37000, a1: 0.96, b1: 0.76, bc: 0.87 },
    C75: { fcu: 75, fck: 47.4, fc: 33.8, ftk: 3.05, ft: 2.18, Ec: 37500, a1: 0.95, b1: 0.75, bc: 0.83 },
    C80: { fcu: 80, fck: 50.2, fc: 35.9, ftk: 3.11, ft: 2.22, Ec: 38000, a1: 0.94, b1: 0.74, bc: 0.80 }
  };
  var CONC_GRADES_SORTED = [20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80];

  var REBAR = {
    HPB300: { name: "HPB300", fyk: 300, fy: 270, fyp: 270, Es: 210000, tag: "A", nu: 0.7 },
    HRB400: { name: "HRB400", fyk: 400, fy: 360, fyp: 360, Es: 200000, tag: "C", nu: 1.0 },
    HRB500: { name: "HRB500", fyk: 500, fy: 435, fyp: 410, Es: 200000, tag: "B", nu: 1.0 }
  };

  var ENV_INFO = {
    "1":  { id: "1",  label: "一类（室内正常）", cBeam: 20, cCol: 20, cSlab: 15, wLim: 0.30 },
    "2a": { id: "2a", label: "二a类（潮湿/露天）", cBeam: 25, cCol: 25, cSlab: 20, wLim: 0.20 },
    "2b": { id: "2b", label: "二b类（干湿交替）", cBeam: 35, cCol: 35, cSlab: 25, wLim: 0.20 },
    "3a": { id: "3a", label: "三a类（氯盐/近海）", cBeam: 40, cCol: 40, cSlab: 30, wLim: 0.20 }
  };

  var SEISMIC_COL = {
    none: { id: "none", label: "非抗震",   muLim: 1.00, rhoAllMin: 0.006, rhoSideMin: 0.002, beamXiLim: null, beamRhoMax: 0.025, beamBotTopMin: 0 },
    g4:   { id: "g4",   label: "四级抗震", muLim: 0.90, rhoAllMin: 0.006, rhoSideMin: 0.002, beamXiLim: null, beamRhoMax: 0.025, beamBotTopMin: 0 },
    g3:   { id: "g3",   label: "三级抗震", muLim: 0.85, rhoAllMin: 0.007, rhoSideMin: 0.002, beamXiLim: 0.35, beamRhoMax: 0.025, beamBotTopMin: 0.30 },
    g2:   { id: "g2",   label: "二级抗震", muLim: 0.75, rhoAllMin: 0.008, rhoSideMin: 0.002, beamXiLim: 0.35, beamRhoMax: 0.025, beamBotTopMin: 0.30 },
    g1:   { id: "g1",   label: "一级抗震", muLim: 0.65, rhoAllMin: 0.009, rhoSideMin: 0.002, beamXiLim: 0.25, beamRhoMax: 0.025, beamBotTopMin: 0.50 }
  };

  var STEEL_F = {
    "GB50017-2003": { Q235: 215, Q345: 315, Q355: 315, Q390: 350, Q420: 380, Q460: 410 },
    "GB50017-2017": { Q235: 215, Q345: 310, Q355: 305, Q390: 350, Q420: 375, Q460: 405 },
    "GB51022-2015": { Q235: 215, Q345: 310, Q355: 305, Q390: 345, Q420: 375, Q460: 405 }
  };

  var BEAM_DIAS = [12, 14, 16, 18, 20, 22, 25, 28, 32];
  var COL_DIAS  = [14, 16, 18, 20, 22, 25, 28, 32];
  var STIR_DIAS = [6, 8, 10, 12];
  var STIR_GAPS = [100, 120, 150, 200];

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isSteel(matLabel, matObj) {
    if (matObj && matObj.isConc === true) { return false; }
    var s = String((matObj && (matObj.label || matObj.name)) || matLabel || "").trim();
    return !!s && (/(?:^|[^A-Z0-9])Q\d{3}/i.test(s) || /钢|STEEL/i.test(s));
  }
  function isConcrete(matLabel, matObj) {
    if (matObj && matObj.isConc === true) { return true; }
    if (matObj && matObj.isConc === false) { return false; }
    var s = String((matObj && (matObj.label || matObj.name)) || matLabel || "").trim();
    return !!s && !isSteel(s) && (/(?:^|[^A-Z0-9])C\d{2}/i.test(s) || /混凝土|CONC/i.test(s));
  }
  function interpConcByFcu(fcuVal) {
    var v = clamp(Number(fcuVal) || 30, 20, 80);
    var loG = 20, hiG = 80;
    for (var i = 0; i < CONC_GRADES_SORTED.length - 1; i++) {
      var a = CONC_GRADES_SORTED[i], b = CONC_GRADES_SORTED[i + 1];
      if (v >= a && v <= b) { loG = a; hiG = b; break; }
    }
    var cA = CONC["C" + loG], cB = CONC["C" + hiG];
    if (loG === hiG || Math.abs(v - loG) < 1e-6) { return Object.assign({}, cA); }
    var t = (v - loG) / (hiG - loG);
    function lerpf(x, y, d) { var p = Math.pow(10, d); return Math.round((x + (y - x) * t) * p) / p; }
    return {
      fcu: Math.round(v * 10) / 10,
      fck: lerpf(cA.fck, cB.fck, 2),
      fc:  lerpf(cA.fc,  cB.fc,  2),
      ftk: lerpf(cA.ftk, cB.ftk, 2),
      ft:  lerpf(cA.ft,  cB.ft,  2),
      Ec:  Math.round(cA.Ec + (cB.Ec - cA.Ec) * t),
      a1:  lerpf(cA.a1,  cB.a1,  3),
      b1:  lerpf(cA.b1,  cB.b1,  3),
      bc:  lerpf(cA.bc,  cB.bc,  3)
    };
  }
  function concOf(labelOrObj, matObj) {
    var obj = (labelOrObj && typeof labelOrObj === "object") ? labelOrObj : matObj;
    var label = (labelOrObj && typeof labelOrObj === "object")
      ? (labelOrObj.label || labelOrObj.name || "C30")
      : (labelOrObj || (obj && (obj.label || obj.name)) || "C30");
    var k = String(label).toUpperCase().replace(/[^A-Z0-9]/g, "");
    var m = k.match(/C(\d+)/);
    var base;
    if (m && CONC["C" + m[1]]) {
      base = CONC["C" + m[1]];
    } else if (m && Number(m[1]) >= 15 && Number(m[1]) <= 100) {
      base = interpConcByFcu(Number(m[1]));
    } else if (CONC[k]) {
      base = CONC[k];
    } else {
      base = CONC.C30;
    }
    if (!obj) { return base; }
    var hasCust = (Number(obj.fc) > 0) || (Number(obj.ft) > 0) || (Number(obj.ftk) > 0) || (Number(obj.fck) > 0);
    if (!hasCust) { return base; }
    var cc = Object.assign({}, base);
    if (Number(obj.fc) > 0) {
      cc.fc = Number(obj.fc);
      cc.fck = Number(obj.fck) > 0 ? Number(obj.fck) : Math.round(cc.fc * 1.40 * 100) / 100;
    } else if (Number(obj.fck) > 0) {
      cc.fck = Number(obj.fck);
      cc.fc = Math.round((cc.fck / 1.40) * 100) / 100;
    }
    if (Number(obj.ft) > 0) {
      cc.ft = Number(obj.ft);
      cc.ftk = Number(obj.ftk) > 0 ? Number(obj.ftk) : Math.round(cc.ft * 1.40 * 100) / 100;
    } else if (Number(obj.ftk) > 0) {
      cc.ftk = Number(obj.ftk);
      cc.ft = Math.round((cc.ftk / 1.40) * 100) / 100;
    }
    if (Number(obj.E) > 0) {
      cc.Ec = Math.round(Number(obj.E) / 1000);
    }
    return cc;
  }
  function rebarOf(grade) { return REBAR[grade] || REBAR.HRB400; }
  function envOf(envId) { return ENV_INFO[envId] || ENV_INFO["1"]; }
  function normSeismicId(sid) {
    if (!sid || sid === "none") { return "none"; }
    var s = String(sid).toLowerCase().trim();
    if (s === "g1" || s === "1" || s === "grade1") { return "g1"; }
    if (s === "g2" || s === "2" || s === "grade2") { return "g2"; }
    if (s === "g3" || s === "3" || s === "grade3") { return "g3"; }
    if (s === "g4" || s === "4" || s === "grade4") { return "g4"; }
    return SEISMIC_COL[s] ? s : "none";
  }
  function seismicOf(sid) { return SEISMIC_COL[normSeismicId(sid)] || SEISMIC_COL.none; }
  function steelF(matLabel, codeSteel, matObj) {
    if (matObj && Number(matObj.f) > 0) { return Number(matObj.f); }
    var tab = STEEL_F[codeSteel] || STEEL_F["GB50017-2017"];
    var k = String((matObj && (matObj.label || matObj.name)) || matLabel || "Q235").toUpperCase();
    if (k.indexOf("460") >= 0) { return tab.Q460; }
    if (k.indexOf("420") >= 0) { return tab.Q420; }
    if (k.indexOf("390") >= 0) { return tab.Q390; }
    if (k.indexOf("355") >= 0) { return tab.Q355; }
    if (k.indexOf("345") >= 0) { return tab.Q345; }
    return tab.Q235;
  }
  function cm2(mm2) { return mm2 / 100; }
  function f1(v) { return (Math.round(v * 10) / 10).toFixed(1); }
  function yjk3(arr) { return arr.map(function (v) { return f1(cm2(v)); }).join("-"); }
  // YJK 标准箍筋简图：单位 cm²/100mm（即 Asv/s × 100mm / 100 = Asv/s，如 G0.8-0.5）
  function yjkG(enc, non) { return "G" + f1(enc) + "-" + f1(non); }
  function yjkEta(arr) { return arr.map(function (v) { return v.toFixed(2); }).join("-"); }

  function getPMMEngine() {
    if (global.FrameColumnPMM) { return global.FrameColumnPMM; }
    if (typeof require === "function") {
      try { return require("./column_pmm.js"); } catch (e) {}
    }
    return null;
  }
  function getSteelEngine() {
    if (global.FrameSteelToolbox) { return global.FrameSteelToolbox; }
    if (typeof require === "function") {
      try { return require("./steel_toolbox.js"); } catch (e) {}
    }
    return null;
  }
  function getEffLenEngine() {
    if (global.FrameEffectiveLength) { return global.FrameEffectiveLength; }
    if (typeof require === "function") {
      try { return require("./effective_length.js"); } catch (e) {}
    }
    return null;
  }
  function getSecondOrderEngine() {
    if (global.FrameSecondOrder) { return global.FrameSecondOrder; }
    if (typeof require === "function") {
      try { return require("./second_order.js"); } catch (e) {}
    }
    return null;
  }

  /* ---------------- 2. 构件自动识别（梁 / 柱 / 斜撑）+ 手动覆盖 ---------------- */

  function classifyMember(m, nodesMap, manualKind) {
    var autoKind = "beam", angleDeg = 0;
    var A = m && nodesMap ? nodesMap[m.a] : null;
    var B = m && nodesMap ? nodesMap[m.b] : null;
    if (A && B) {
      var az = isFinite(A.z) ? A.z : (A.y || 0);
      var bz = isFinite(B.z) ? B.z : (B.y || 0);
      var ay = isFinite(A.z) ? (A.y || 0) : 0;
      var by = isFinite(B.z) ? (B.y || 0) : 0;
      var dx = B.x - A.x, dy = by - ay, dz = bz - az;
      var horiz = Math.hypot(dx, dy);
      angleDeg = Math.atan2(Math.abs(dz), horiz) * 180 / Math.PI;
      if (angleDeg <= 20) { autoKind = "beam"; }
      else if (angleDeg >= 70) { autoKind = "col"; }
      else { autoKind = "brace"; }
    } else if (m && (m.type === "col" || m.type === "beam" || m.type === "brace")) {
      autoKind = m.type;
      angleDeg = autoKind === "col" ? 90 : (autoKind === "brace" ? 45 : 0);
    }
    var validManual = (manualKind === "beam" || manualKind === "col" || manualKind === "brace");
    var kind = validManual ? manualKind : autoKind;
    var labelMap = { beam: "梁", col: "柱", brace: "斜撑" };
    return {
      autoKind: autoKind,
      kind: kind,
      manual: validManual,
      angleDeg: angleDeg,
      label: labelMap[kind] || "杆",
      autoLabel: labelMap[autoKind] || "杆"
    };
  }

  /* ---------------- 3. 截面几何与多排配筋工具 ---------------- */

  function rectWH(sec) {
    if (!sec) { return null; }
    if (sec.type === "rect") { return { b: sec.b, h: sec.h }; }
    if (sec.type === "circle") { return { b: sec.d, h: sec.d, circle: true }; }
    if (sec.type === "I") {
      var h = sec.h, b = sec.b, tw = sec.tw, tf = sec.tf;
      var I = (b * Math.pow(h, 3) - (b - tw) * Math.pow(h - 2 * tf, 3)) / 12;
      var A = 2 * b * tf + (h - 2 * tf) * tw;
      return { b: b, h: h, Ishape: true, A: A, I: I, W: I / (h / 2) };
    }
    if (sec.type === "box") {
      var hb = sec.h, bb = sec.b, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      var Ab = bb * hb - bi * hi;
      var Ib = (bb * Math.pow(hb, 3) - bi * Math.pow(hi, 3)) / 12;
      return { b: bb, h: hb, box: true, A: Ab, I: Ib, W: Ib / Math.max(hb / 2, 1e-6) };
    }
    if (sec.type === "pipe") {
      var dp = sec.d, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      var Ap = Math.PI * (dp * dp - di * di) / 4;
      var Ip = Math.PI * (Math.pow(dp, 4) - Math.pow(di, 4)) / 64;
      return { b: dp, h: dp, circle: true, pipe: true, A: Ap, I: Ip, W: Ip / Math.max(dp / 2, 1e-6) };
    }
    return null;
  }
  function isTaperedSec(sec) {
    if (!sec || (sec.type !== "I" && sec.type !== "rect" && sec.type !== "box")) { return false; }
    var h0 = Number(sec.h), h1 = Number(sec.hEnd);
    if (isFinite(h0) && isFinite(h1) && h1 > 1e-6 && Math.abs(h1 - h0) > 1e-4) { return true; }
    var b0 = Number(sec.b), b1 = Number(sec.bEnd);
    if (isFinite(b0) && isFinite(b1) && b1 > 1e-6 && Math.abs(b1 - b0) > 1e-4) { return true; }
    return false;
  }
  function sectionAtT(sec, t) {
    if (!sec || !isTaperedSec(sec)) { return sec; }
    var tt = clamp(Number(t) || 0, 0, 1);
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
    delete out.W;
    return out;
  }
  function sectionA(sec) {
    if (!sec) { return 0; }
    if (isTaperedSec(sec)) {
      return 0.5 * (sectionA(sectionAtT(sec, 0)) + sectionA(sectionAtT(sec, 1)));
    }
    if (sec.type === "rect") { return sec.b * sec.h; }
    if (sec.type === "circle") { return Math.PI * sec.d * sec.d / 4; }
    if (sec.type === "I") { return 2 * sec.b * sec.tf + (sec.h - 2 * sec.tf) * sec.tw; }
    if (sec.type === "box") {
      var twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      return Math.max(0, sec.b * sec.h - Math.max(0, sec.b - 2 * twb) * Math.max(0, sec.h - 2 * tfb));
    }
    if (sec.type === "pipe") {
      var tp = Math.min(sec.t || 0.008, sec.d * 0.49), di = Math.max(0, sec.d - 2 * tp);
      return Math.max(0, Math.PI * (sec.d * sec.d - di * di) / 4);
    }
    return 0;
  }
  function sectionInertia3D(sec) {
    if (!sec) { return { A: 0.01, Iy: 1e-4, Iz: 1e-4 }; }
    if (sec.type === "rect") {
      return { A: sec.b * sec.h, Iy: sec.h * Math.pow(sec.b, 3) / 12, Iz: sec.b * Math.pow(sec.h, 3) / 12 };
    }
    if (sec.type === "circle") {
      var d = sec.d, I2 = Math.PI * Math.pow(d, 4) / 64;
      return { A: Math.PI * d * d / 4, Iy: I2, Iz: I2 };
    }
    if (sec.type === "I") {
      var h = sec.h, b = sec.b, tw = sec.tw, tf = sec.tf;
      return {
        A: 2 * b * tf + (h - 2 * tf) * tw,
        Iy: (2 * tf * Math.pow(b, 3) + (h - 2 * tf) * Math.pow(tw, 3)) / 12,
        Iz: (b * Math.pow(h, 3) - (b - tw) * Math.pow(h - 2 * tf, 3)) / 12
      };
    }
    if (sec.type === "box") {
      var hb = sec.h, bb = sec.b, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      return {
        A: bb * hb - bi * hi,
        Iy: (hb * Math.pow(bb, 3) - hi * Math.pow(bi, 3)) / 12,
        Iz: (bb * Math.pow(hb, 3) - bi * Math.pow(hi, 3)) / 12
      };
    }
    if (sec.type === "pipe") {
      var dp = sec.d, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      var Ip = Math.PI * (Math.pow(dp, 4) - Math.pow(di, 4)) / 64;
      return { A: Math.PI * (dp * dp - di * di) / 4, Iy: Ip, Iz: Ip };
    }
    return { A: 0.01, Iy: 1e-4, Iz: 1e-4 };
  }
  function steelSecToToolbox(sec) {
    if (!sec) { return null; }
    if (sec.type === "I") {
      return { secType: "H", H: sec.h * 1000, B: sec.b * 1000, tw: sec.tw * 1000, tf: sec.tf * 1000 };
    }
    if (sec.type === "box") {
      var twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      return { secType: "box", H: sec.h * 1000, B: sec.b * 1000, tw: twb * 1000, tf: tfb * 1000 };
    }
    if (sec.type === "pipe") {
      return { secType: "pipe", D: sec.d * 1000, t: (sec.t || 0.008) * 1000 };
    }
    return null;
  }
  function steelW(sec) {
    var wh = rectWH(sec) || { b: 0.2, h: 0.4 };
    if (wh.W) { return wh.W; }
    if (sec && sec.type === "circle") { return Math.PI * Math.pow(sec.d, 3) / 32; }
    return (wh.b || 0.2) * Math.pow(wh.h || 0.4, 2) / 6;
  }
  function steelGradeFromLabel(matLabel) {
    var s = String(matLabel || "Q355").toUpperCase();
    if (s.indexOf("460") >= 0) { return "Q460"; }
    if (s.indexOf("420") >= 0) { return "Q420"; }
    if (s.indexOf("390") >= 0) { return "Q390"; }
    if (s.indexOf("355") >= 0) { return "Q355"; }
    if (s.indexOf("345") >= 0) { return "Q345"; }
    return "Q235";
  }
  function steelFyFromGrade(grade) {
    var mp = { Q235: 235, Q345: 345, Q355: 355, Q390: 390, Q420: 420, Q460: 460 };
    return mp[grade] || 235;
  }
  function steelColSlenderLim(seismicId, grade) {
    var fy = steelFyFromGrade(grade);
    var epsK = Math.sqrt(235 / fy);
    if (seismicId === "g1") { return Math.round(60 * epsK); }
    if (seismicId === "g2") { return Math.round(80 * epsK); }
    if (seismicId === "g3") { return Math.round(100 * epsK); }
    if (seismicId === "g4") { return Math.round(120 * epsK); }
    return 150;
  }

  /* ---------------- 3b. 钢框架柱计算长度（GB 50017-2017 §8.3.1 & 附录E） ---------------- */
  function solveMuNonSway(K1, K2) {
    K1 = Math.max(0, Math.min(isFinite(K1) ? K1 : 0, 1e4));
    K2 = Math.max(0, Math.min(isFinite(K2) ? K2 : 0, 1e4));
    if (K1 < 1e-6 && K2 < 1e-6) { return 1.0; }
    var lo = Math.PI + 1e-7, hi = 2 * Math.PI - 1e-7;
    for (var it = 0; it < 60; it++) {
      var mid = 0.5 * (lo + hi);
      var sn = Math.sin(mid), cs = Math.cos(mid);
      var f = 4 * K1 * K2 * (2 * (1 - cs) - mid * sn) + 2 * (K1 + K2) * mid * (sn - mid * cs) + mid * mid * mid * sn;
      if (f > 0) { lo = mid; } else { hi = mid; }
    }
    return Math.PI / (0.5 * (lo + hi));
  }
  function solveMuSway(K1, K2) {
    K1 = Math.max(0, Math.min(isFinite(K1) ? K1 : 0, 1e4));
    K2 = Math.max(0, Math.min(isFinite(K2) ? K2 : 0, 1e4));
    if (K1 < 1e-6 && K2 < 1e-6) { return 99.0; }
    var lo = 1e-7, hi = Math.PI - 1e-7;
    for (var it = 0; it < 60; it++) {
      var mid = 0.5 * (lo + hi);
      var f = (36 * K1 * K2 - mid * mid) * Math.sin(mid) + 6 * (K1 + K2) * mid * Math.cos(mid);
      if (f > 0) { lo = mid; } else { hi = mid; }
    }
    return Math.PI / (0.5 * (lo + hi));
  }
  function computeConcreteColumnEffectiveLength(m, model, nodesMap, memMat, memSec, opts, overrides, effLenCtx) {
    overrides = overrides || {};
    var L = Math.max(0.1, (m && m.L) || 4.0);
    var effEng = getEffLenEngine();
    if (effEng && m && (effLenCtx || (model && nodesMap))) {
      var ctxC = effLenCtx || effEng.buildTopologyContext(model, nodesMap, memMat, memSec, opts && opts.memReleases, opts && opts.memEcc);
      return effEng.computeConcreteEffectiveLength(m, ctxC, opts || {}, overrides);
    }
    var fac = (overrides.l0Factor != null && overrides.l0Factor > 0) ? overrides.l0Factor : 1.0;
    return {
      material: "conc",
      codeRef: "GB 50010 §6.2.20",
      manual: !!(overrides.l0Factor != null && overrides.l0Factor > 0),
      mechanism: false,
      segL: L, LuX: L, LuY: L,
      chainX: m ? [m.id] : [], chainY: m ? [m.id] : [],
      mergedX: false, mergedY: false,
      muX: fac, muY: fac,
      l0x: fac * L, l0y: fac * L, l0Max: fac * L,
      effFactorX: fac, effFactorY: fac,
      note: "回退按单段几何长度计算 l0=" + (fac * L).toFixed(2) + "m"
    };
  }
  function computeSteelFrameEffectiveLength(m, model, nodesMap, memMat, memSec, swayModeOrOpts, overrides, effLenCtx) {
    var effEng = getEffLenEngine();
    if (effEng && m && (effLenCtx || (model && nodesMap))) {
      var ctxS = effLenCtx || effEng.buildTopologyContext(model, nodesMap, memMat, memSec, swayModeOrOpts && swayModeOrOpts.memReleases, swayModeOrOpts && swayModeOrOpts.memEcc);
      return effEng.computeSteelEffectiveLength(m, ctxS, swayModeOrOpts, overrides);
    }
    var optsObj = (swayModeOrOpts && typeof swayModeOrOpts === "object") ? swayModeOrOpts : { swayMode: swayModeOrOpts };
    var swayMode = optsObj.swayMode || "sway";
    overrides = overrides || {};
    var L = Math.max(0.1, (m && m.L) || 4.0);
    var mode = overrides.swayMode || swayMode || "sway";
    var isSway = (mode !== "nonsway");
    var hasMan = (overrides.l0Factor != null && overrides.l0Factor > 0) ||
                 (overrides.l0FactorX != null && overrides.l0FactorX > 0) ||
                 (overrides.l0FactorY != null && overrides.l0FactorY > 0);
    if (hasMan) {
      var muXM = overrides.l0FactorX || overrides.l0Factor || 1.0;
      var muYM = overrides.l0FactorY || overrides.l0Factor || 1.0;
      return {
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: isSway ? "有侧移框架（手动覆盖）" : "无侧移框架（手动覆盖）",
        manual: true, mechanism: false,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: muXM, muY: muYM, l0x: muXM * L, l0y: muYM * L,
        note: "采用用户手动覆写计算长度系数 μx=" + muXM.toFixed(2) + "、μy=" + muYM.toFixed(2)
      };
    }
    if (!m || !model || !Array.isArray(model.members) || !nodesMap) {
      var defMu = isSway ? 1.25 : 0.80;
      return {
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: isSway ? "有侧移框架（GB50017 表E.0.2）" : "无侧移框架（GB50017 表E.0.1）",
        manual: false, mechanism: false,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: defMu, muY: defMu, l0x: defMu * L, l0y: defMu * L,
        note: "缺少拓扑上下文，按常规钢框架柱估算 μ=" + defMu.toFixed(2)
      };
    }
    var nA = nodesMap[m.a], nB = nodesMap[m.b];
    if (!nA || !nB) {
      return { swayMode: isSway ? "sway" : "nonsway", swayLabel: isSway ? "有侧移框架" : "无侧移框架", manual: false, mechanism: false, K1x: 0, K2x: 0, K1y: 0, K2y: 0, muX: 1.0, muY: 1.0, l0x: L, l0y: L, note: "节点缺失，回退 μ=1.00" };
    }
    var is3D = isFinite(nA.z) && isFinite(nB.z);
    var zA = is3D ? nA.z : (nA.y || 0), zB = is3D ? nB.z : (nB.y || 0);
    // 确定柱底节点 nBot 与柱顶节点 nTop，以及两端是否铰接释放
    var botId = (zA <= zB) ? m.a : m.b;
    var topId = (zA <= zB) ? m.b : m.a;
    var colRelBot = (zA <= zB) ? !!m.relStart : !!m.relEnd;
    var colRelTop = (zA <= zB) ? !!m.relEnd : !!m.relStart;

    function getE(mid) {
      var mt = memMat && memMat[mid];
      return (mt && mt.E > 0) ? mt.E : 2.06e8;
    }
    function getSecInert(mid) {
      var sc = memSec && memSec[mid];
      return sectionInertia3D(sc);
    }
    function nodeMembers(nid) {
      var arr = [];
      for (var i = 0; i < model.members.length; i++) {
        var om = model.members[i];
        if (om.a === nid || om.b === nid) { arr.push(om); }
      }
      return arr;
    }

    // 某节点处沿强轴弯曲平面 (x: 局部 y 方向，即整体 X) 和弱轴弯曲平面 (y: 局部 z 方向，即整体 Y) 的 K 值
    function calcNodeK(nid, isColRelHere, isBottom) {
      if (isColRelHere) { return { Kx: 0, Ky: 0, fixNote: "柱端铰接 (K=0)" }; }
      var nd = nodesMap[nid];
      var bc = (nd && nd.bc) || {};
      var adj = nodeMembers(nid);
      var sumColX = 0, sumColY = 0;
      var sumBeamX = 0, sumBeamY = 0;
      var otherColCnt = 0;
      for (var i = 0; i < adj.length; i++) {
        var om = adj[i];
        var clsO = classifyMember(om, nodesMap);
        var oL = Math.max(0.1, om.L || 1);
        var oE = getE(om.id);
        var oI = getSecInert(om.id);
        var nearRel = (om.a === nid) ? !!om.relStart : !!om.relEnd;
        var farRel  = (om.a === nid) ? !!om.relEnd   : !!om.relStart;
        var farNid  = (om.a === nid) ? om.b : om.a;
        var farNd   = nodesMap[farNid];
        var farBc   = (farNd && farNd.bc) || {};

        if (clsO.kind === "col") {
          if (om.id !== m.id) { otherColCnt++; }
          // 若另一根柱在本端铰接，不计入刚度分配（本柱始终计入）
          if (om.id === m.id || !nearRel) {
            sumColX += oE * oI.Iz / oL;
            sumColY += oE * oI.Iy / oL;
          }
        } else if (clsO.kind === "beam") {
          if (nearRel) { continue; } // 梁近端铰接，对节点无约束
          // GB 50017 表 8.3.1 注：梁远端铰接/固接修正系数
          var etaB = 1.0;
          var farAdj = nodeMembers(farNid);
          var farRotFix = is3D ? !!(farBc.rx || farBc.ry) : !!farBc.rz;
          var farPinSup = !farRotFix && !!(farBc.ux || farBc.uy || farBc.uz) && farAdj.length === 1;
          if (farRel || farPinSup) {
            etaB = isSway ? 0.5 : 1.5;
          } else if (farRotFix && farAdj.length === 1) {
            etaB = isSway ? (2 / 3) : 2.0;
          }
          var kb = etaB * oE * oI.Iz / oL; // 梁在竖向弯曲平面内的线刚度
          var fA = nodesMap[om.a], fB = nodesMap[om.b];
          if (is3D && fA && fB) {
            var bdx = fB.x - fA.x, bdy = (fB.y || 0) - (fA.y || 0);
            var bh = Math.hypot(bdx, bdy) || 1;
            var cx = bdx / bh, cy = bdy / bh;
            // 柱强轴弯曲平面 (局部 y = 整体 X) 对应梁沿 X 方向投影 cos^2；弱轴平面对应 Y 方向投影 sin^2
            sumBeamX += kb * cx * cx;
            sumBeamY += kb * cy * cy;
          } else {
            sumBeamX += kb;
          }
        }
      }
      var Kx = sumColX > 1e-12 ? (sumBeamX / sumColX) : 0;
      var Ky = sumColY > 1e-12 ? (sumBeamY / sumColY) : 0;
      var fixNote = "";
      // 检查支座转动约束（底层柱脚等）
      var hasTransSup = !!(bc.ux || bc.uy || bc.uz);
      var rotFixX = is3D ? !!bc.ry : !!(bc.rz || bc.ry);
      var rotFixY = is3D ? !!bc.rx : !!(bc.rx || bc.rz);
      if (rotFixX) {
        Kx = Math.max(Kx, 10.0);
        fixNote = isBottom ? "刚接柱脚 (K2=10)" : "刚接支座 (K1=10)";
      } else if (hasTransSup && otherColCnt === 0 && sumBeamX < 1e-9) {
        Kx = 0;
        fixNote = isBottom ? "铰接柱脚 (K2=0)" : "铰接支座 (K1=0)";
      }
      if (is3D) {
        if (rotFixY) { Ky = Math.max(Ky, 10.0); }
        else if (hasTransSup && otherColCnt === 0 && sumBeamY < 1e-9) { Ky = 0; }
      }
      return { Kx: Kx, Ky: Ky, fixNote: fixNote, sumBeamY: sumBeamY };
    }

    var topK = calcNodeK(topId, colRelTop, false);
    var botK = calcNodeK(botId, colRelBot, true);
    var K1x = topK.Kx, K2x = botK.Kx;
    var K1y = is3D ? topK.Ky : null, K2y = is3D ? botK.Ky : null;

    var muX = isSway ? solveMuSway(K1x, K2x) : solveMuNonSway(K1x, K2x);
    var muY;
    var noteY = "";
    if (!is3D) {
      // 2D 平面模型不含面外梁，面外默认按层高（有侧向系杆/楼板拉结）取 μy = 1.0
      muY = 1.0;
      noteY = "2D 模型面外默认按楼层侧向支承取 μy=1.00";
    } else if (K1y < 1e-6 && K2y < 1e-6 && isSway) {
      // 3D 模型中若该柱面外方向无框架梁连接但并非无支承机构（例如纯平面框架放在3D中），给出提示并按 1.0 或实算提示
      muY = solveMuSway(K1y, K2y);
      noteY = "面外方向上下端均无抗弯约束（K1y=K2y=0）";
    } else {
      muY = isSway ? solveMuSway(K1y, K2y) : solveMuNonSway(K1y, K2y);
    }

    var mechX = isSway && K1x < 1e-6 && K2x < 1e-6;
    var mechY = is3D && isSway && K1y < 1e-6 && K2y < 1e-6;
    if (mechX) { muX = 2.0; } // 保守兜底避免无穷大 NaN，同时打上 mechanism 标记
    if (mechY) { muY = 2.0; }

    var notes = [];
    if (botK.fixNote) { notes.push("下端：" + botK.fixNote); }
    if (topK.fixNote) { notes.push("上端：" + topK.fixNote); }
    if (noteY) { notes.push(noteY); }
    if (mechX || mechY) { notes.push("⚠ 检测到有侧移状态下某主轴两端 K1=K2=0（几何可变），请增设框架梁或支撑！"); }

    return {
      swayMode: isSway ? "sway" : "nonsway",
      swayLabel: isSway ? "有侧移框架（GB 50017 表E.0.2）" : "无侧移 / 强支撑框架（GB 50017 表E.0.1）",
      manual: false,
      mechanism: mechX || mechY,
      K1x: K1x, K2x: K2x, K1y: K1y, K2y: K2y,
      muX: muX, muY: muY,
      l0x: muX * L, l0y: muY * L,
      note: notes.join("；") || "按节点上下端梁柱线刚度比 K1/K2 精确求解附录E超越方程"
    };
  }

  // 按总信息最小/最大纵筋直径过滤可用钢筋直径表（兜底保证至少 1 个合法直径）
  function filterBarDias(baseDias, diaOpts) {
    if (!diaOpts) { return baseDias; }
    var dMin = Number(diaOpts.minBarDia);
    var dMax = Number(diaOpts.maxBarDia);
    var hasMin = isFinite(dMin) && dMin > 0;
    var hasMax = isFinite(dMax) && dMax > 0;
    if (!hasMin && !hasMax) { return baseDias; }
    if (hasMin && hasMax && dMin > dMax) { var tmp = dMin; dMin = dMax; dMax = tmp; }
    var out = baseDias.filter(function (d) {
      if (hasMin && d < dMin) { return false; }
      if (hasMax && d > dMax) { return false; }
      return true;
    });
    if (out.length) { return out; }
    var target = hasMin && hasMax ? (0.5 * (dMin + dMax)) : (hasMin ? dMin : dMax);
    var nearest = baseDias[0], bestDist = Infinity;
    for (var i = 0; i < baseDias.length; i++) {
      var dist = Math.abs(baseDias[i] - target);
      if (dist < bestDist) { bestDist = dist; nearest = baseDias[i]; }
    }
    return [nearest];
  }

  // 计算梁钢筋排布（最多 3 排、最多 50 根，严格遵循 22G101-1 / GB 50010 §9.2.1：
  // 外排优先排满 r0>=r1>=r2，且每排至少 2 根、绝不出现 4/1 或 3/1 单根内排！）
  function layoutBeamBars(n, d, b, c, dStir, isTop) {
    n = clamp(Math.round(n || 2), 2, 50);
    d = Math.max(8, Math.round(d || 16));
    var snMin = isTop ? Math.max(30, 1.5 * d) : Math.max(25, d);
    var avail = Math.max(40, b - 2 * c - 2 * dStir);
    var maxPerRow = Math.max(2, Math.floor((avail + snMin) / (d + snMin)));
    var rows, rowRuleOk = true;
    if (n <= maxPerRow) {
      rows = [n];
    } else if (n <= 2 * maxPerRow) {
      if (n >= 4) {
        var r0_2 = Math.min(maxPerRow, n - 2);
        var r1_2 = n - r0_2;
        if (r1_2 > r0_2) { r0_2 = Math.ceil(n / 2); r1_2 = n - r0_2; }
        rows = [r0_2, r1_2];
      } else {
        // n=3 且 maxPerRow=2 时无法满足每排≥2根，标记 rowRuleOk=false 让选筋跳过
        rows = [2, 1];
        rowRuleOk = false;
      }
    } else if (n <= 3 * maxPerRow) {
      if (n >= 6) {
        var r0_3 = Math.min(maxPerRow, n - 4);
        var rem3 = n - r0_3;
        var r1_3 = Math.min(r0_3, rem3 - 2);
        var r2_3 = rem3 - r1_3;
        if (r2_3 > r1_3) { r1_3 = Math.ceil(rem3 / 2); r2_3 = rem3 - r1_3; }
        rows = [r0_3, r1_3, r2_3];
      } else {
        rows = [maxPerRow, n - maxPerRow];
        rowRuleOk = rows[1] >= 2;
      }
    } else {
      // 超 3 排上限时仍按外排优先排满（r0 >= r1 >= r2 >= 2）
      var base3 = Math.floor(n / 3), remX = n % 3;
      rows = [base3 + (remX > 0 ? 1 : 0), base3 + (remX > 1 ? 1 : 0), base3];
      if (rows[2] < 2) { rowRuleOk = false; }
    }
    var n1 = rows[0], n2 = rows[1] || 0, n3 = rows[2] || 0;
    var maxInRow = Math.max(n1, n2, n3);
    var snActual = maxInRow > 1 ? (avail - maxInRow * d) / (maxInRow - 1) : avail;
    var rowGap = Math.max(25, d);
    var y1 = c + dStir + d / 2;
    var y2 = y1 + d + rowGap;
    var y3 = y2 + d + rowGap;
    var asDist = (n1 * y1 + n2 * y2 + n3 * y3) / Math.max(1, n1 + n2 + n3);
    var spacingOk = rowRuleOk && (snActual >= snMin - 1e-6) && (maxInRow <= maxPerRow);
    var pingfaRows = isTop ? rows.join("/") : rows.slice().reverse().join("/");
    return {
      n: n, d: d, dMax: d, dMin: d, deq: d,
      rows: rows, rowCount: rows.length, maxPerRow: maxPerRow,
      sn: snActual, snMin: snMin, asDist: asDist,
      rowRuleOk: rowRuleOk, spacingOk: spacingOk,
      rowText: pingfaRows, pingfaRows: pingfaRows
    };
  }

  function makeBeamBarSpec(n, d, tag, b, c, dStir, isTop) {
    var lay = layoutBeamBars(n, d, b, c, dStir, isTop);
    var area = Math.PI * lay.d * lay.d / 4 * lay.n;
    var text = lay.n + tag + lay.d + (lay.rowCount > 1 ? (" " + lay.pingfaRows) : "");
    var rowItems = lay.rows.map(function (cnt) { return [{ n: cnt, d: lay.d, role: "main" }]; });
    return Object.assign(lay, {
      area: area, tag: tag, text: text,
      shortText: lay.rowCount > 1 ? text : (lay.n + tag + lay.d),
      isMixed: false,
      rowItems: rowItems,
      contMatch: null
    });
  }

  // 22G101-1 同排/多排大小直径搭配纵筋构造与精确截面参数（支持 2C20+2C22、2C20+2C22/2C22、2C18/4C20 等）
  // rowSpecList：按 外排(贴近受拉边缘) → 内排 顺序排列；每排为 [{ n, d, role: "cont"|"add" }]
  function makeMixedBeamBarSpec(rowSpecList, tag, b, c, dStir, isTop, meta) {
    tag = tag || "C";
    var avail = Math.max(40, b - 2 * c - 2 * dStir);
    var cleanRows = [];
    for (var ri = 0; ri < (rowSpecList || []).length; ri++) {
      var segs = (rowSpecList[ri] || []).filter(function (sg) { return sg && sg.n > 0 && sg.d > 0; });
      if (segs.length) { cleanRows.push(segs); }
    }
    if (!cleanRows.length) {
      return makeBeamBarSpec(2, 16, tag, b, c, dStir, isTop);
    }

    var rows = [], rowDMax = [], rowSn = [], rowSnMin = [];
    var totalN = 0, totalArea = 0, sumND2 = 0, sumND = 0;
    var dMaxAll = 0, dMinAll = 999;
    var allSpacingOk = true, rowRuleOk = true;

    for (var rIdx = 0; rIdx < cleanRows.length; rIdx++) {
      var rSegs = cleanRows[rIdx];
      var rk = 0, rSumD = 0, rDMax = 0;
      for (var si = 0; si < rSegs.length; si++) {
        var sg = rSegs[si];
        var sn_ = Math.round(sg.n), sd_ = Math.round(sg.d);
        rk += sn_;
        rSumD += sn_ * sd_;
        if (sd_ > rDMax) { rDMax = sd_; }
        if (sd_ > dMaxAll) { dMaxAll = sd_; }
        if (sd_ < dMinAll) { dMinAll = sd_; }
        totalN += sn_;
        totalArea += sn_ * Math.PI * sd_ * sd_ * 0.25;
        sumND2 += sn_ * sd_ * sd_;
        sumND += sn_ * sd_;
      }
      rows.push(rk);
      rowDMax.push(rDMax);
      if (rk < 2) { rowRuleOk = false; }
      if (rIdx > 0 && rk > rows[rIdx - 1]) { rowRuleOk = false; }
      var snMinR = isTop ? Math.max(30, 1.5 * rDMax) : Math.max(25, rDMax);
      var snActR = rk > 1 ? (avail - rSumD) / (rk - 1) : avail;
      rowSn.push(snActR);
      rowSnMin.push(snMinR);
      if (snActR < snMinR - 1e-6) { allSpacingOk = false; }
    }
    if (cleanRows.length > 3) { rowRuleOk = false; }

    // 精确按各排面积加权重心计算 asDist（第 1 排各筋外缘紧贴箍筋内皮）
    var yRowBottom = []; // 各排底边（距受拉边缘）
    var yCurEdge = c + dStir;
    var areaYSum = 0;
    for (var rj = 0; rj < cleanRows.length; rj++) {
      if (rj > 0) {
        var vGap = Math.max(25, Math.max(rowDMax[rj - 1], rowDMax[rj]));
        yCurEdge += rowDMax[rj - 1] + vGap;
      }
      yRowBottom.push(yCurEdge);
      var rSegsJ = cleanRows[rj];
      for (var sj = 0; sj < rSegsJ.length; sj++) {
        var sgj = rSegsJ[sj];
        var aSeg = sgj.n * Math.PI * sgj.d * sgj.d * 0.25;
        var yBar = (rj === 0) ? (c + dStir + sgj.d * 0.5) : (yCurEdge + sgj.d * 0.5);
        areaYSum += aSeg * yBar;
      }
    }
    var asDist = totalArea > 1e-9 ? (areaYSum / totalArea) : (c + dStir + 10);
    var deq = sumND > 1e-9 ? (sumND2 / sumND) : dMaxAll;
    var snMinAll = Math.max.apply(null, rowSnMin);
    var snActualAll = Math.min.apply(null, rowSn);
    var isMixed = (dMaxAll !== dMinAll);

    // 严格 22G101-1 §4.2.4 文本格式化：
    // - 同直径：单排 4C20；多排 6C20 4/2（上铁 外/内）或 6C20 2/4（下铁 内/外）
    // - 异直径：每排角部通长筋在前用 "+" 联结（如 2C20+2C22），多排按自上而下用 "/" 分隔（上铁 2C20+2C22/2C22，下铁 2C22/2C20+2C22）
    var pingfaRows = isTop ? rows.join("/") : rows.slice().reverse().join("/");
    var text;
    if (!isMixed) {
      text = totalN + tag + dMaxAll + (rows.length > 1 ? (" " + pingfaRows) : "");
    } else {
      var fmtRowSegs = cleanRows.map(function (rSegs) {
        // 合并同排内相同直径（保持角部通长筋在首项）
        var merged = [];
        for (var k = 0; k < rSegs.length; k++) {
          var it = rSegs[k];
          if (merged.length && merged[merged.length - 1].d === it.d) {
            merged[merged.length - 1].n += it.n;
          } else {
            merged.push({ n: it.n, d: it.d });
          }
        }
        return merged.map(function (m) { return m.n + tag + m.d; }).join("+");
      });
      var orderedRowStrs = isTop ? fmtRowSegs : fmtRowSegs.slice().reverse();
      text = orderedRowStrs.join("/");
    }

    var primaryDia = (cleanRows[0] && cleanRows[0][0] && cleanRows[0][0].d) || dMaxAll;
    var maxPerRowEst = Math.max(2, Math.floor((avail + snMinAll) / (dMaxAll + snMinAll)));
    return {
      n: totalN,
      d: primaryDia,
      dMax: dMaxAll,
      dMin: dMinAll,
      deq: deq,
      area: totalArea,
      tag: tag,
      rows: rows,
      rowCount: rows.length,
      maxPerRow: maxPerRowEst,
      sn: snActualAll,
      snMin: snMinAll,
      asDist: asDist,
      rowRuleOk: rowRuleOk,
      spacingOk: rowRuleOk && allSpacingOk,
      rowText: pingfaRows,
      pingfaRows: pingfaRows,
      text: text,
      shortText: text,
      isMixed: isMixed,
      rowItems: cleanRows,
      contMatch: meta || null
    };
  }

  // 解析任意 22G101-1 梁纵筋平法表达式（支持 6C22 4/2、2C20+2C22、2C20+2C22/2C22、2C20+(2C12)、6C25 2(-2)/4）
  function parsePingfaBarExpr(txt) {
    var empty = { totalArea: 0, mainArea: 0, erectArea: 0, totalN: 0, mainN: 0, erectN: 0, firstBar: null, dMax: 0, dMin: 0, hasErect: false, rowsCount: 0, bars: [] };
    if (!txt) { return empty; }
    var s = String(txt).trim();
    if (!s || s === "—") { return empty; }
    var erectArea = 0, erectN = 0, hasErect = false;
    // 提取括号内架立筋如 +(2C12)，区分于 (-2) 不伸入支座负号标记
    var mainPart = s.replace(/\(\s*(\d+)\s*[ΦφCcAaBbDd]\s*(\d+)\s*\)/g, function (_, ns, ds) {
      var nn = Number(ns), dd = Number(ds);
      if (isFinite(nn) && isFinite(dd) && nn > 0 && dd > 0) {
        erectN += nn;
        erectArea += nn * Math.PI * dd * dd * 0.25;
        hasErect = true;
      }
      return "";
    });
    // 去掉 (-2) 这类不伸入支座标记，以及末尾纯排布后缀如 " 4/2" / " 2/4" / " 4/3/2"
    mainPart = mainPart.replace(/\(\s*-\s*\d+\s*\)/g, "");
    var rowSuffixMatch = mainPart.match(/\s+(\d+(?:\/\d+)+)\s*$/);
    var rowsFromSuffix = rowSuffixMatch ? rowSuffixMatch[1].split("/").length : 0;
    mainPart = mainPart.replace(/\s+\d+(?:\/\d+)+\s*$/, "");

    var bars = [], mainArea = 0, mainN = 0, dMax = 0, dMin = 999;
    var re = /(\d+)\s*[ΦφCcAaBbDd]\s*(\d+)/g, m;
    while ((m = re.exec(mainPart)) !== null) {
      var n = Number(m[1]), d = Number(m[2]);
      if (isFinite(n) && isFinite(d) && n > 0 && d > 0) {
        bars.push({ n: n, d: d });
        mainN += n;
        mainArea += n * Math.PI * d * d * 0.25;
        if (d > dMax) { dMax = d; }
        if (d < dMin) { dMin = d; }
      }
    }
    var slashRows = mainPart.indexOf("/") >= 0 ? mainPart.split("/").length : 1;
    return {
      totalArea: mainArea + erectArea,
      mainArea: mainArea,
      erectArea: erectArea,
      totalN: mainN + erectN,
      mainN: mainN,
      erectN: erectN,
      firstBar: bars.length ? bars[0] : null,
      dMax: dMax,
      dMin: dMin < 999 ? dMin : 0,
      hasErect: hasErect,
      rowsCount: Math.max(rowsFromSuffix, slashRows, bars.length ? 1 : 0),
      bars: bars
    };
  }

  // 自动梁选筋：优先单排 → 双排 → 三排满足净距（最多 50 根），且面积最经济（受总信息 minBarDia/maxBarDia 约束）
  function pickBeamBars(asNeedMm2, tag, b, c, dStir, isTop, diaOpts) {
    var dias = filterBarDias(BEAM_DIAS, diaOpts);
    var bestRow1 = null, bestRow2 = null, bestRow3 = null;
    function better(cand, cur) {
      return !cur || cand.area < cur.area - 1e-6 || (Math.abs(cand.area - cur.area) < 1e-6 && cand.n < cur.n);
    }
    for (var di = 0; di < dias.length; di++) {
      var d = dias[di];
      var a1 = Math.PI * d * d / 4;
      for (var n = 2; n <= 50; n++) {
        var a = a1 * n;
        if (a + 1e-6 >= asNeedMm2) {
          var spec = makeBeamBarSpec(n, d, tag, b, c, dStir, isTop);
          if (spec.spacingOk) {
            if (spec.rowCount === 1 && better(spec, bestRow1)) { bestRow1 = spec; }
            else if (spec.rowCount === 2 && better(spec, bestRow2)) { bestRow2 = spec; }
            else if (spec.rowCount === 3 && better(spec, bestRow3)) { bestRow3 = spec; }
            break;
          }
          // 若因 n=3 且 maxPerRow=2 导致单根内排违规，继续试 n=4
          if (!spec.rowRuleOk && n < 6) { continue; }
          break;
        }
      }
    }
    if (bestRow1) { return bestRow1; }
    if (bestRow2) { return bestRow2; }
    if (bestRow3) { return bestRow3; }
    var dMaxUse = dias[dias.length - 1] || 28;
    var nFb = clamp(Math.ceil(asNeedMm2 / (Math.PI * dMaxUse * dMaxUse / 4)), 2, 50);
    return makeBeamBarSpec(nFb, dMaxUse, tag, b, c, dStir, isTop);
  }

  // YJK / GB 50010 §9.2.9-4 单排纵筋工程合理根数上限（防 2 肢箍单排超 4 根或 400 宽梁单排塞 8 根细筋）
  function practicalMaxBarsPerRow(b, legs, isTop) {
    var l = legs || 2;
    if (l <= 2 && b <= 400) { return 4; }
    if (b <= 300) { return 4; }
    if (b <= 350) { return 5; }
    if (b <= 450) { return 6; }
    if (b <= 600) { return 7; }
    return Math.max(8, Math.floor(b / 75));
  }

  // YJK 平法通长筋匹配选筋器：
  // 严格保证选出的原位纵筋包含集中标注通长筋（角部 nCont 根 dCont），
  // 遵循同直径优先、允许大小直径搭配（级差≤maxDiaStep 且 ≤6mm）、每排≥2根且外排≥内排、
  // 精确净距与多排重心、受弯/抗震受压区/最大配筋率/裂缝/挠度全项校核！
  function pickMatchedBeamBars(asNeedMm2, contSpec, opts) {
    opts = opts || {};
    var nCont = Math.max(2, Math.round((contSpec && contSpec.n) || 2));
    var dCont = Math.round((contSpec && contSpec.d) || 16);
    var tag = opts.tag || "C";
    var b = opts.b || 300, h = opts.h || 500, c = opts.c || 25, dStir = opts.dStir || 8;
    var isTop = !!opts.isTop;
    var allowMixed = opts.allowMixedDia !== false;
    var maxDiaStep = Math.max(1, Math.min(3, Number(opts.maxDiaStep) || 2));
    var stirLegs = Math.max(2, Math.round(opts.stirLegs || 2));
    var rowCap = practicalMaxBarsPerRow(b, stirLegs, isTop);
    var minOuterBars = Math.max(nCont, Math.round(opts.minOuterBars || nCont));
    var rhoLim = Math.min((opts.maxRho && opts.maxRho > 0.005) ? opts.maxRho : 0.025, 0.025);
    var dias = filterBarDias(BEAM_DIAS, opts.diaOpts);
    var stdIdx = {};
    BEAM_DIAS.forEach(function (dv, i) { stdIdx[dv] = i; });
    var idxCont = stdIdx[dCont] != null ? stdIdx[dCont] : 3;

    // 校验候选方案是否满足承载力、最大配筋率、抗震受压区、裂缝、挠度
    var cc = opts.cc || null, rb = opts.rb || null, env = opts.env || null;
    var Md = Math.abs(opts.Md || 0), Mq = Math.abs(opts.Mq || 0);
    var xiLim = opts.xiLim || 0;
    var asCompReal = opts.asCompReal || 0, aspComp = opts.aspComp || Math.max(25, c + dStir + 10);
    var slsControl = opts.slsControl !== false;
    var deflCtx = opts.deflCtx || null;

    function evalCandidate(spec, nAdd, dAdd, diaStepDiff, preferOuterOk) {
      if (!spec || !spec.spacingOk) { return null; }
      if (spec.area + 1e-6 < asNeedMm2) { return null; }
      // GB 50010 §9.2.9-4 & YJK 工程单排根数上限校验（防止 2 肢箍单排>4根或 400宽梁单排8根细筋）
      var maxRowCnt = Math.max.apply(null, spec.rows || [spec.n]);
      var rowCapOk = (maxRowCnt <= rowCap);
      var h0c = Math.max(50, h - spec.asDist);
      var rhoEff = spec.area / Math.max(b * h0c, 1);
      var rhoOk = (rhoEff <= rhoLim + 1e-6);
      var capOk = true, xiOk = true, crackOk = true, deflOk = true;
      if (cc && rb && Md > 1e-4) {
        var xRawC = (rb.fy * spec.area - rb.fyp * asCompReal) / Math.max(cc.a1 * cc.fc * b, 1e-9);
        var xLimC = (xiLim > 0 ? xiLim : xiBOf(cc, rb.fy, rb.Es)) * h0c;
        xiOk = (xRawC <= xLimC + 0.5);
        var MuC;
        if (xRawC >= 2 * aspComp) {
          var xUseC = Math.min(xRawC, xLimC);
          MuC = (cc.a1 * cc.fc * b * xUseC * (h0c - 0.5 * xUseC) + rb.fyp * asCompReal * (h0c - aspComp)) * 1e-6;
        } else {
          var xS = Math.min(xLimC, (rb.fy * spec.area) / Math.max(cc.a1 * cc.fc * b, 1e-9));
          var MuS = cc.a1 * cc.fc * b * xS * (h0c - 0.5 * xS) * 1e-6;
          var MuA = asCompReal > 1e-6 ? (rb.fy * spec.area * Math.max(h0c - aspComp, 0) * 1e-6) : 0;
          MuC = Math.max(MuS, MuA);
        }
        capOk = (MuC + 1e-6 >= Md);
      }
      if (slsControl && cc && rb && env && Mq > 1e-4) {
        var cr = calcCrackWidth(Mq, b, h, h0c, c, spec, cc, rb, env.wLim);
        crackOk = !!cr.ok;
      }
      if (slsControl && deflCtx && cc && rb && !isTop) {
        var mockMid = {
          bot: { h0: h0c, bar: spec },
          top: deflCtx.topSide,
          forces: deflCtx.forces
        };
        var df = calcBeamDeflection(deflCtx.L_m, deflCtx.geom, mockMid, cc, rb,
          deflCtx.forces.bot.Mk, deflCtx.forces.bot.Mq, deflCtx.elasticDeflK_mm);
        deflOk = !!df.ok;
      }
      var allOk = rhoOk && capOk && xiOk && crackOk && deflOk && rowCapOk && preferOuterOk;
      var dColLim = (opts.dMaxCol && opts.dMaxCol > 0) ? opts.dMaxCol : 999;
      var colDiaOk = (spec.dMax <= dColLim);
      // YJK 上下排纵筋对齐原则：二排根数 r1=2（贴角）或 r1=r0 或奇偶相同（如 4/2、3/2、4/4、5/3、6/4）便于振捣；4/3 错位给予惩罚
      var rowAlignOk = true;
      if (spec.rows && spec.rows.length >= 2) {
        var r0_al = spec.rows[0], r1_al = spec.rows[1];
        rowAlignOk = (r1_al === 2) || (r1_al === r0_al) || ((r0_al % 2) === (r1_al % 2));
      }
      var allOkFull = allOk && colDiaOk;
      var rowPen = spec.rowCount === 1 ? 0 : (spec.rowCount === 2 ? 0.18 : 0.45);
      // YJK 习惯：优先同直径整洁配筋；仅当大小直径搭配能显著省钢（>10%）或减少排数时才混配
      var mixedPen = spec.isMixed ? (nAdd === 1 ? 0.12 : 0.085) : 0;
      var stepPen = diaStepDiff > 1 ? (0.025 * (diaStepDiff - 1)) : 0;
      var upDiaPen = (spec.isMixed && dAdd > dCont) ? 0.020 : 0;
      var densePen = spec.n > 6 ? (0.018 * (spec.n - 6)) : 0;
      var alignPen = rowAlignOk ? 0 : 0.06;
      var colDiaPen = colDiaOk ? 0 : 0.45;
      var outerPen = preferOuterOk ? 0 : 0.25;
      var capPen = rowCapOk ? 0 : 0.35;
      var score = spec.area * (1 + rowPen + mixedPen + stepPen + upDiaPen + densePen + alignPen + colDiaPen + outerPen + capPen) + spec.n * 1.2;
      return {
        spec: spec,
        allOk: allOkFull,
        colDiaOk: colDiaOk,
        rowAlignOk: rowAlignOk,
        rhoOk: rhoOk,
        capOk: capOk,
        xiOk: xiOk,
        crackOk: crackOk,
        deflOk: deflOk,
        score: score
      };
    }

    var bestStrict = null, bestRelax = null;
    function consider(cand) {
      if (!cand) { return; }
      if (cand.allOk) {
        if (!bestStrict || cand.score < bestStrict.score - 1e-6) { bestStrict = cand; }
      }
      if (!bestRelax ||
          (cand.capOk && !bestRelax.capOk) ||
          (cand.capOk === bestRelax.capOk && cand.rhoOk && !bestRelax.rhoOk) ||
          (cand.capOk === bestRelax.capOk && cand.rhoOk === bestRelax.rhoOk && cand.score < bestRelax.score - 1e-6)) {
        bestRelax = cand;
      }
    }

    // 1. 纯同直径方案：n = nCont .. maxN（严格包含 nCont 根 dCont 角筋，并同时支持受 rowCap 约束的合理多排）
    var layProbe = layoutBeamBars(nCont, dCont, b, c, dStir, isTop);
    var effMaxPerRowSame = Math.min(layProbe.maxPerRow, rowCap);
    var maxSameN = Math.min(36, Math.max(nCont, effMaxPerRowSame * 3));
    for (var nSame = nCont; nSame <= maxSameN; nSame++) {
      var spSame;
      if (nSame <= effMaxPerRowSame) {
        spSame = makeBeamBarSpec(nSame, dCont, tag, b, c, dStir, isTop);
      } else if (nSame <= 2 * effMaxPerRowSame && nSame >= 4) {
        var r0S = Math.min(effMaxPerRowSame, nSame - 2), r1S = nSame - r0S;
        if (r1S > r0S) { r0S = Math.ceil(nSame / 2); r1S = nSame - r0S; }
        spSame = makeMixedBeamBarSpec([[{ n: r0S, d: dCont, role: "cont" }], [{ n: r1S, d: dCont, role: "add" }]], tag, b, c, dStir, isTop, null);
      } else if (nSame <= 3 * effMaxPerRowSame && nSame >= 6) {
        var r0S3 = Math.min(effMaxPerRowSame, nSame - 4), remS3 = nSame - r0S3;
        var r1S3 = Math.min(r0S3, remS3 - 2), r2S3 = remS3 - r1S3;
        if (r2S3 > r1S3) { r1S3 = Math.ceil(remS3 / 2); r2S3 = remS3 - r1S3; }
        spSame = makeMixedBeamBarSpec([[{ n: r0S3, d: dCont, role: "cont" }], [{ n: r1S3, d: dCont, role: "add" }], [{ n: r2S3, d: dCont, role: "add" }]], tag, b, c, dStir, isTop, null);
      } else {
        continue;
      }
      if (!spSame.spacingOk) { continue; }
      spSame.contMatch = {
        nCont: nCont, dCont: dCont,
        nAdd: nSame - nCont, dAdd: dCont,
        isMixed: false, diaStepDiff: 0, matched: true,
        isContOnly: (nSame === nCont)
      };
      // 若为纯通长筋（无额外增配）且在上部，架立筋可补齐箍筋肢数；若有增配或在下部，外排应满足 minOuterBars
      var outerOkSame = (isTop && nSame === nCont) || (spSame.rows[0] >= minOuterBars) || (minOuterBars > effMaxPerRowSame);
      consider(evalCandidate(spSame, nSame - nCont, dCont, 0, outerOkSame));
    }

    // 2. 大小直径搭配方案（22G101-1 §4.2.4 & YJK 构造规定：
    //    - 角部通长筋在前，级差 ≤ maxDiaStep 且 ≤ 6mm；
    //    - 中部筋至多比角筋大 1 级（绝不出现细角筋配粗中部筋跨 2 级）；
    //    - 内排钢筋直径不得大于外排钢筋直径（d_row2 <= d_row1_min，发挥外排更大力臂 h0）！）
    if (allowMixed) {
      var avail = Math.max(40, b - 2 * c - 2 * dStir);
      for (var di = 0; di < dias.length; di++) {
        var dAdd = dias[di];
        if (dAdd === dCont) { continue; }
        var idxAdd = stdIdx[dAdd] != null ? stdIdx[dAdd] : idxCont;
        var stepDiff = Math.abs(idxAdd - idxCont);
        if (stepDiff > maxDiaStep || Math.abs(dAdd - dCont) > 6) { continue; }
        // 中部筋比角筋粗时最多大 1 级（例如 2C20+2C22 合法，2C18+2C25 禁止）
        if (dAdd > dCont && (idxAdd - idxCont) > 1) { continue; }

        var dMaxPair = Math.max(dCont, dAdd);
        var snMinPair = isTop ? Math.max(30, 1.5 * dMaxPair) : Math.max(25, dMaxPair);
        var snMinAdd = isTop ? Math.max(30, 1.5 * dAdd) : Math.max(25, dAdd);
        var maxRowAdd = Math.min(rowCap, Math.max(2, Math.floor((avail + snMinAdd) / (dAdd + snMinAdd))));
        var maxAddInRow1 = Math.min(rowCap - nCont, Math.max(0, Math.floor((avail - nCont * dCont - (nCont - 1) * snMinPair) / (dAdd + snMinPair))));

        // 2a. 单排搭配：nCont C dCont + nAdd1 C dAdd
        for (var nAdd1 = 1; nAdd1 <= maxAddInRow1; nAdd1++) {
          var meta1 = { nCont: nCont, dCont: dCont, nAdd: nAdd1, dAdd: dAdd, isMixed: true, diaStepDiff: stepDiff, matched: true, isContOnly: false };
          var spM1 = makeMixedBeamBarSpec([[{ n: nCont, d: dCont, role: "cont" }, { n: nAdd1, d: dAdd, role: "add" }]], tag, b, c, dStir, isTop, meta1);
          if (!spM1.spacingOk) { break; }
          var outerOk1 = (spM1.rows[0] >= minOuterBars) || (minOuterBars > nCont + maxAddInRow1);
          consider(evalCandidate(spM1, nAdd1, dAdd, stepDiff, outerOk1));
        }

        // 2b. 双排 Type A：外排同径 r0 C dCont（r0 >= nCont），内排 r1 C dAdd（要求 dAdd <= dCont，严禁内排粗于外排！）
        if (dAdd <= dCont) {
          for (var r0A = nCont; r0A <= effMaxPerRowSame; r0A++) {
            var r1MaxA = Math.min(r0A, maxRowAdd);
            for (var r1A = 2; r1A <= r1MaxA; r1A++) {
              var meta2A = { nCont: nCont, dCont: dCont, nAdd: (r0A - nCont) + r1A, dAdd: dAdd, isMixed: true, diaStepDiff: stepDiff, matched: true, isContOnly: false };
              var spM2A = makeMixedBeamBarSpec([[{ n: r0A, d: dCont, role: "cont" }], [{ n: r1A, d: dAdd, role: "add" }]], tag, b, c, dStir, isTop, meta2A);
              if (!spM2A.spacingOk) { continue; }
              var outerOk2A = (r0A >= minOuterBars) || (minOuterBars > effMaxPerRowSame);
              consider(evalCandidate(spM2A, (r0A - nCont) + r1A, dAdd, stepDiff, outerOk2A));
            }
          }
        }

        // 2c. 双排 Type B：外排搭配 nCont C dCont + nAdd1 C dAdd，内排 r1 C dAdd（当 dAdd <= dCont 时内排≤外排；若 dAdd > dCont 仅允许内排用 dCont 或不粗于外排最大径）
        for (var nAdd1B = 1; nAdd1B <= maxAddInRow1; nAdd1B++) {
          var r0B = nCont + nAdd1B;
          var dRow2B = (dAdd <= dCont) ? dAdd : dCont;
          var snMinR2B = isTop ? Math.max(30, 1.5 * dRow2B) : Math.max(25, dRow2B);
          var maxRowR2B = Math.min(rowCap, Math.max(2, Math.floor((avail + snMinR2B) / (dRow2B + snMinR2B))));
          var r1MaxB = Math.min(r0B, maxRowR2B);
          for (var r1B = 2; r1B <= r1MaxB; r1B++) {
            var meta2B = { nCont: nCont, dCont: dCont, nAdd: nAdd1B + r1B, dAdd: dAdd, isMixed: true, diaStepDiff: stepDiff, matched: true, isContOnly: false };
            var spM2B = makeMixedBeamBarSpec(
              [[{ n: nCont, d: dCont, role: "cont" }, { n: nAdd1B, d: dAdd, role: "add" }], [{ n: r1B, d: dRow2B, role: "add" }]],
              tag, b, c, dStir, isTop, meta2B
            );
            if (!spM2B.spacingOk) { continue; }
            var outerOk2B = (r0B >= minOuterBars) || (minOuterBars > nCont + maxAddInRow1);
            consider(evalCandidate(spM2B, nAdd1B + r1B, dAdd, stepDiff, outerOk2B));
          }
        }

        // 2d. 三排兜底（仅在 1~2 排无法满足面积时尝试，保持 d_row2/d_row3 <= d_row1）
        if (!bestStrict && maxAddInRow1 >= 1 && dAdd <= dCont) {
          var r0C = nCont + maxAddInRow1;
          var r1C = Math.min(r0C, maxRowAdd);
          if (r1C >= 2) {
            for (var r2C = 2; r2C <= r1C; r2C++) {
              var meta3 = { nCont: nCont, dCont: dCont, nAdd: maxAddInRow1 + r1C + r2C, dAdd: dAdd, isMixed: true, diaStepDiff: stepDiff, matched: true, isContOnly: false };
              var spM3 = makeMixedBeamBarSpec(
                [[{ n: nCont, d: dCont, role: "cont" }, { n: maxAddInRow1, d: dAdd, role: "add" }], [{ n: r1C, d: dAdd, role: "add" }], [{ n: r2C, d: dAdd, role: "add" }]],
                tag, b, c, dStir, isTop, meta3
              );
              if (!spM3.spacingOk) { continue; }
              consider(evalCandidate(spM3, maxAddInRow1 + r1C + r2C, dAdd, stepDiff, r0C >= minOuterBars));
            }
          }
        }
      }
    }

    if (bestStrict) { return bestStrict.spec; }
    if (bestRelax) { return bestRelax.spec; }
    // 兜底返回同直径通长筋扩展
    var nFbM = clamp(Math.max(nCont, Math.ceil(asNeedMm2 / (Math.PI * dCont * dCont / 4))), nCont, 50);
    var spFb = makeBeamBarSpec(nFbM, dCont, tag, b, c, dStir, isTop);
    spFb.contMatch = { nCont: nCont, dCont: dCont, nAdd: nFbM - nCont, dAdd: dCont, isMixed: false, diaStepDiff: 0, matched: true, isContOnly: (nFbM === nCont) };
    return spFb;
  }

  function makeStirrupSpec(legs, d, s, tag) {
    legs = Math.max(2, Math.round(legs || 2));
    d = Math.max(6, Math.round(d || 8));
    s = Math.max(50, Math.round(s || 150));
    var a1 = Math.PI * d * d / 4;
    var asv = legs * a1;
    var asv_s = asv / s; // mm²/mm
    var sTag = (d >= 10 && tag === "C") ? "C" : (tag === "C" && d >= 8 ? "C" : "A");
    return {
      legs: legs, d: d, s: s, g: s, a1: a1, asv: asv, v: asv_s, asv_s: asv_s,
      tag: sTag, text: sTag + d + "@" + s + "(" + legs + ")"
    };
  }

  // GB 50010 §8.3.1 & 22G101-1 基本锚固长度 lab、抗震锚固长度 laE 与柱宽直/弯锚及贯通中柱直径限值
  function calcAnchorageLengths(cc, rb, seismic, d) {
    if (typeof cc === "string") { cc = CONC[cc] || CONC.C30; }
    if (typeof rb === "string") { rb = REBAR[rb] || REBAR.HRB400; }
    if (typeof seismic === "string") { seismic = seismicOf(seismic); }
    d = Math.max(8, Number(d) || 16);
    var alpha = (rb && rb.tag === "A") ? 0.16 : 0.14;
    var fy = (rb && rb.fy) || 360;
    var ft = (cc && cc.ft) || 1.43;
    var lab = Math.max(200, Math.ceil((alpha * (fy / Math.max(ft, 0.5)) * d) / 5) * 5);
    var sid = (seismic && seismic.id) || "none";
    var zetaE = (sid === "g1" || sid === "g2") ? 1.15 : (sid === "g3" ? 1.05 : 1.00);
    var zetaA = d > 25 ? 1.10 : 1.00;
    var labE = Math.ceil((lab * zetaE) / 5) * 5;
    var laE = Math.max(200, Math.ceil((lab * zetaE * zetaA) / 5) * 5);
    var bendStraight = Math.ceil((0.4 * labE) / 5) * 5;
    return { d: d, lab: lab, labE: labE, laE: laE, bendStraight: bendStraight, zetaE: zetaE, zetaA: zetaA };
  }

  function calcMaxBarDiaForColumn(hcIntMm, hcEndMm, cCol, cc, rb, seismic, isNonFrame) {
    if (typeof cc === "string") { cc = CONC[cc] || CONC.C30; }
    if (typeof rb === "string") { rb = REBAR[rb] || REBAR.HRB400; }
    if (typeof seismic === "string") { seismic = seismicOf(seismic); }
    var sid = (seismic && seismic.id) || "none";
    var isSeis12 = !isNonFrame && (sid === "g1" || sid === "g2");
    var dMax = 32;
    var reason = "";
    // 1) GB 50011 §6.3.4-3：一、二级抗震框架梁贯通中柱纵筋直径不应大于柱该方向截面尺寸的 1/20
    if (isSeis12 && hcIntMm > 0) {
      var limInt = hcIntMm / 20;
      var bestInt = 12;
      for (var i = 0; i < BEAM_DIAS.length; i++) {
        if (BEAM_DIAS[i] <= limInt + 1e-6) { bestInt = BEAM_DIAS[i]; }
      }
      if (bestInt < dMax) { dMax = bestInt; reason = "贯通中柱 hc=" + Math.round(hcIntMm) + "mm → d≤hc/20=" + Math.round(limInt) + "mm"; }
    }
    // 2) 22G101-1 端支座弯锚平直段要求：hc - c_col >= 0.4 * labE
    if (!isNonFrame && hcEndMm > 0) {
      var availEnd = Math.max(120, hcEndMm - (cCol || 25));
      var bestEnd = 12;
      for (var j = 0; j < BEAM_DIAS.length; j++) {
        var an = calcAnchorageLengths(cc, rb, seismic, BEAM_DIAS[j]);
        if (an.bendStraight <= availEnd + 1e-6) { bestEnd = BEAM_DIAS[j]; }
      }
      if (bestEnd < dMax) { dMax = bestEnd; reason = "端支座 hc=" + Math.round(hcEndMm) + "mm 弯锚 0.4labE → d≤" + bestEnd + "mm"; }
    }
    return { dMax: dMax, hcInt: hcIntMm || 0, hcEnd: hcEndMm || 0, reason: reason };
  }

  // GB 50011 §6.3.3 抗震最小配箍率系数（一级 0.30、二级 0.28、三四级 0.26、非抗震 0.24；非框架梁按非抗震 0.24）
  function beamRhoSvMinCoef(seismic, isNonFrame) {
    if (isNonFrame) { return 0.24; }
    var sid = (seismic && seismic.id) || "none";
    if (sid === "g1") { return 0.30; }
    if (sid === "g2") { return 0.28; }
    if (sid === "g3" || sid === "g4") { return 0.26; }
    return 0.24;
  }

  // 按梁宽与抗震等级自适应多肢箍选筋（GB 50010 §9.2.9 & GB 50011 表6.3.3：
  // 一级 d>=10, s_enc<=min(h/4,6d,100)；二级 d>=8, s_enc<=min(h/4,8d,100)；三四级 s_enc<=min(h/4,8d,150)；非加密区<=2*s_enc）
  function pickStirrupSmart(asvNeed, b, isEndZone, tag, stirCtx) {
    stirCtx = stirCtx || {};
    var seismic = stirCtx.seismic || SEISMIC_COL.none;
    var sid = seismic.id || "none";
    var isSeis = (sid !== "none") && !stirCtx.isNonFrame;
    var h = stirCtx.h || 500;
    var dLongMin = stirCtx.dLongMin || 14;
    var legOpts = b >= 650 ? [6, 8, 4, 2]
      : (b >= 450 ? [4, 6, 2]
      : (b >= 350 ? (isSeis ? [4, 6, 2] : [4, 2, 6]) : [2, 4]));
    var minDia = (isSeis && sid === "g1") ? 10 : 8;
    var maxGap = isEndZone ? 200 : 200;
    if (isSeis) {
      var dLongEff = Math.max(dLongMin, (sid === "g1" || sid === "g2") ? 14 : 12);
      var sEncLim = sid === "g1" ? Math.min(Math.floor(h / 4), 6 * dLongEff, 100)
        : (sid === "g2" ? Math.min(Math.floor(h / 4), 8 * dLongEff, 100)
        : Math.min(Math.floor(h / 4), 8 * dLongEff, 150));
      // 归整到常用工程模数间距（80 / 100 / 120 / 150 / 200），绝不出现 @90/180
      sEncLim = sEncLim >= 150 ? 150 : (sEncLim >= 120 ? 120 : (sEncLim >= 100 ? 100 : 80));
      maxGap = isEndZone ? sEncLim : Math.min(200, Math.max(150, sEncLim * 2));
    } else if (stirCtx.isCantilever || stirCtx.isCoupling) {
      maxGap = 100;
    } else if (h <= 300) {
      maxGap = 150;
    }
    var baseGaps = isEndZone ? [100, 120, 150, 200] : [200, 150, 120, 100];
    var stdGaps = baseGaps.filter(function (g) { return g <= maxGap; });
    if (!stdGaps.length) { stdGaps = [80]; }
    var dTier1 = [8, 10, 12].filter(function (d) { return d >= minDia; });
    if (!dTier1.length) { dTier1 = [10, 12]; }
    var dTier3 = [10, 12, 14].filter(function (d) { return d >= minDia; });
    var tiers = [
      { dias: dTier1, gaps: stdGaps },
      { dias: [14], gaps: stdGaps },
      { dias: dTier3, gaps: [80] }
    ];
    for (var ti = 0; ti < tiers.length; ti++) {
      var dias = tiers[ti].dias, gaps = tiers[ti].gaps;
      var best = null;
      for (var li = 0; li < legOpts.length; li++) {
        var legs = legOpts[li];
        for (var di = 0; di < dias.length; di++) {
          var d = dias[di];
          for (var gi = 0; gi < gaps.length; gi++) {
            var s = gaps[gi];
            var sp = makeStirrupSpec(legs, d, s, tag);
            if (sp.asv_s + 1e-9 >= asvNeed) {
              if (!best || sp.asv_s < best.asv_s - 1e-9) { best = sp; }
            }
          }
        }
        if (best) { return best; }
      }
    }
    var maxLegs = Math.max.apply(null, legOpts);
    return makeStirrupSpec(maxLegs, 14, 80, tag);
  }

  /* ---------------- 4. 梁单截面规范设计引擎（正截面 + 斜截面 + 裂缝 + 反算） ---------------- */

  function xiBOf(cc, fy, Es) {
    var ecu = Math.min(0.0033, 0.0033 - (cc.fcu - 50) * 1e-5);
    return cc.b1 / (1 + fy / (Es * ecu));
  }

  // GB 50011 §6.3.3：梁端抗震受压区相对高度限值（一级 0.25，二/三级 0.35，四级/非抗震及跨中取 ξb）
  function beamXiLimitOf(seismic, isEndZone, xib) {
    if (isEndZone && seismic && seismic.beamXiLim && seismic.beamXiLim > 0) {
      return Math.min(xib, seismic.beamXiLim);
    }
    return xib;
  }

  /**
   * 梁单侧受弯配筋与反算（GB 50010 §6.2.10 / GB 50011 §6.3.3）
   * side: "top" (上部受拉，抵抗负弯矩) | "bot" (下部受拉，抵抗正弯矩)
   */
  function calcBeamFlexSide(Md_kNm, b, h, c, dStir, cc, rb, codeConc, asCompOtherNeed, overrideSide, isTop, diaOpts, flexCtx) {
    flexCtx = flexCtx || {};
    var strict = (codeConc === "GB50010-2020");
    var a1 = cc.a1, fc = cc.fc, ft = cc.ft, fy = rb.fy, fyp = rb.fyp, Es = rb.Es;
    var xib = xiBOf(cc, fy, Es);
    var seismic = flexCtx.seismic || SEISMIC_COL.none;
    var isEndZone = !!flexCtx.isEndZone;
    var xiLim = beamXiLimitOf(seismic, isEndZone, xib);
    var xiLimSeismic = !!(isEndZone && seismic && seismic.beamXiLim && xiLim < xib - 1e-6);
    var alphaSmax = xiLim * (1 - 0.5 * xiLim);
    var rhoMin = strict ? Math.max(0.0025, 0.50 * ft / fy) : Math.max(0.0020, 0.45 * ft / fy);
    var asMin = rhoMin * b * h;
    var rhoMaxLim = (flexCtx.beamMaxRho && flexCtx.beamMaxRho > 0.005) ? flexCtx.beamMaxRho : 0.025;
    var rhoMaxSeisSingle = (a1 * fc * xiLim) / Math.max(fy, 1e-9);
    // 1.3 跨中正弯矩 T 形截面有效翼缘（GB 50010 §6.2.10；仅下部受拉且 bf' > b 时启用；最小配筋率仍按腹板 b*h）
    var bf = (!isTop && flexCtx.bf > b + 1 && flexCtx.hf > 0) ? Number(flexCtx.bf) : b;
    var hf = (bf > b + 1) ? Number(flexCtx.hf) : 0;
    var isTSec = (bf > b + 1 && hf > 0);

    var asp = (flexCtx.aspOverride && flexCtx.aspOverride > 15) ? flexCtx.aspOverride : Math.max(25, c + dStir + 10);
    var M_Nmm = Math.max(0, Md_kNm) * 1e6;

    function solveFlexAt(h0Val) {
      var aS = M_Nmm / Math.max(a1 * fc * b * h0Val * h0Val, 1e-9);
      var dbl = false, xiV = 0, xV = 0, asC = 0, asCompR = 0, m1k = 0, m2k = 0;
      var tSecType = isTSec ? "I" : null;
      if (M_Nmm <= 1e-3) {
        xiV = 0; xV = 0; asC = 0;
      } else if (isTSec) {
        var hfEff = Math.min(hf, h0Val);
        var Mf1 = a1 * fc * bf * hfEff * (h0Val - 0.5 * hfEff);
        if (M_Nmm <= Mf1 + 1e-6) {
          // 第一类 T 形截面（中和轴在翼缘内，按宽 bf 矩形截面计算）
          tSecType = "I";
          aS = M_Nmm / Math.max(a1 * fc * bf * h0Val * h0Val, 1e-9);
          xiV = 1 - Math.sqrt(Math.max(0, 1 - 2 * aS));
          xV = xiV * h0Val;
          asC = a1 * fc * bf * xV / fy;
        } else {
          // 第二类 T 形截面（中和轴进入腹板）
          tSecType = "II";
          var MfOv = a1 * fc * (bf - b) * hfEff * (h0Val - 0.5 * hfEff);
          var Mweb = Math.max(0, M_Nmm - MfOv);
          var AsFlange = a1 * fc * (bf - b) * hfEff / fy;
          aS = Mweb / Math.max(a1 * fc * b * h0Val * h0Val, 1e-9);
          if (aS <= alphaSmax) {
            xiV = 1 - Math.sqrt(Math.max(0, 1 - 2 * aS));
            xV = xiV * h0Val;
            asC = a1 * fc * b * xV / fy + AsFlange;
          } else {
            dbl = true;
            xiV = xiLim;
            xV = xiLim * h0Val;
            var m1N_T = alphaSmax * a1 * fc * b * h0Val * h0Val;
            var m2N_T = Math.max(0, Mweb - m1N_T);
            m1k = (m1N_T + MfOv) / 1e6;
            m2k = m2N_T / 1e6;
            asCompR = m2N_T / Math.max(fyp * Math.max(h0Val - asp, 20), 1e-9);
            asC = a1 * fc * b * xV / fy + AsFlange + (fyp / fy) * asCompR;
          }
        }
      } else if (aS <= alphaSmax) {
        xiV = 1 - Math.sqrt(Math.max(0, 1 - 2 * aS));
        xV = xiV * h0Val;
        asC = a1 * fc * b * xV / fy;
      } else {
        // 超出单筋/抗震受压区限值，按规范自动转双筋矩形截面（GB 50010 §6.2.10 / GB 50011 §6.3.3）
        dbl = true;
        xiV = xiLim;
        xV = xiLim * h0Val;
        var m1N = alphaSmax * a1 * fc * b * h0Val * h0Val;
        var m2N = Math.max(0, M_Nmm - m1N);
        m1k = m1N / 1e6;
        m2k = m2N / 1e6;
        asCompR = m2N / Math.max(fyp * Math.max(h0Val - asp, 20), 1e-9);
        asC = a1 * fc * b * xV / fy + (fyp / fy) * asCompR;
      }
      var need = Math.max(asC, asMin, asCompOtherNeed || 0);
      var minCtrl = (need <= asMin + 1e-6 && asC < asMin);
      return {
        h0: h0Val, alphaS: aS, isDouble: dbl, xi: xiV, x: xV,
        M1: m1k, M2: m2k, asCompReq: asCompR, asCalc: asC,
        asNeed: need, minControlled: minCtrl, tSecType: tSecType
      };
    }

    var bar, st;
    if (overrideSide && overrideSide.n > 0 && overrideSide.d > 0) {
      bar = makeBeamBarSpec(overrideSide.n, overrideSide.d, rb.tag, b, c, dStir, isTop);
      st = solveFlexAt(Math.max(50, h - bar.asDist));
    } else {
      // 多排纵筋形心 asDist 与有效高度 h0 自洽迭代至完全收敛（确保计算书 h0/αs/x/As/As' 与实配一致）
      var estAs = c + dStir + 10;
      for (var iter = 0; iter < 6; iter++) {
        var h0Try = Math.max(50, h - estAs);
        st = solveFlexAt(h0Try);
        bar = pickBeamBars(st.asNeed, rb.tag, b, c, dStir, isTop, diaOpts);
        if (Math.abs(bar.asDist - estAs) < 0.5) {
          estAs = bar.asDist;
          break;
        }
        estAs = bar.asDist;
      }
      // 按最终实配重心精算一次，若因重心下移导致面积仍不足则再补选并重算
      st = solveFlexAt(Math.max(50, h - bar.asDist));
      if (bar.area + 1e-6 < st.asNeed) {
        bar = pickBeamBars(st.asNeed, rb.tag, b, c, dStir, isTop, diaOpts);
        st = solveFlexAt(Math.max(50, h - bar.asDist));
      }
    }

    var h0 = st.h0;
    var rhoReal = bar.area / (b * h);
    var rhoEffReal = bar.area / (b * h0);
    var rhoMaxOk = (rhoEffReal <= rhoMaxLim + 1e-6);
    var rhoMax25Ok = (rhoEffReal <= 0.025 + 1e-6);
    return {
      Md: Md_kNm, h0: h0, asDist: bar.asDist, asp: asp,
      a1: a1, b1: cc.b1, xib: xib, xiLim: xiLim, xiLimSeismic: xiLimSeismic,
      seismicId: seismic.id || "none", seismicLabel: seismic.label || "非抗震", isEndZone: isEndZone,
      alphaSmax: alphaSmax,
      alphaS: st.alphaS, xi: st.xi, x: st.x,
      isDouble: st.isDouble, overLimit: !(rhoMaxOk && rhoMax25Ok),
      M1: st.M1, M2: st.M2,
      asCalc: st.asCalc, asCompReq: st.asCompReq,
      rhoMin: rhoMin, asMin: asMin, asNeed: st.asNeed,
      rhoMaxLim: rhoMaxLim, rhoMaxCode25: 0.025,
      rhoMaxSeisSingle: rhoMaxSeisSingle, rhoMaxSeis: rhoMaxSeisSingle,
      minControlled: st.minControlled,
      bar: bar,
      rhoReal: rhoReal,
      rhoEffReal: rhoEffReal,
      rhoMaxOk: rhoMaxOk, rhoMax25Ok: rhoMax25Ok, xiLimOk: true,
      bf: bf, hf: hf, isTSec: isTSec, tSecType: st.tSecType || null,
      // 反算 Mu 将在上下两面都选好筋后进行（这样双筋时能准确计入另一侧实配受压筋与真实重心 as'！）
      Mu: 0, xReal: 0, xRaw: 0, xLim: xiLim * h0, etaM: 0, ok: true
    };
  }

  // 反算实配受弯承载力 Mu（计入实际受压筋面积 asCompReal 与真实受压筋重心 aspReal，支持跨中 T 形截面与抗震受压区高度及 2.5% 最大配筋率）
  function evalBeamCapacity(sideRes, asCompReal, aspReal, b, cc, rb) {
    if (typeof b === "object" && b && b.fc != null) {
      // 兼容旧 5 参数签名 evalBeamCapacity(sideRes, asCompReal, b, cc, rb)
      rb = cc; cc = b; b = aspReal; aspReal = sideRes.asp;
    }
    var a1fc = cc.a1 * cc.fc, fy = rb.fy, fyp = rb.fyp;
    var h0 = sideRes.h0;
    var asp = (aspReal && aspReal > 15) ? aspReal : sideRes.asp;
    sideRes.asp = asp;
    var As = sideRes.bar.area;
    var xiLim = sideRes.xiLim || sideRes.xib;
    var xLim = xiLim * h0;
    var isT = !!(sideRes.isTSec && sideRes.bf > b + 1 && sideRes.hf > 0);
    var bfT = isT ? sideRes.bf : b;
    var hfT = isT ? Math.min(sideRes.hf, h0) : 0;
    var xReal, Mu_Nmm, shallowCompMode = false, xRaw;
    if (isT) {
      var Cf = a1fc * bfT * hfT;
      if (fy * As <= Cf + 1e-6) {
        // 第一类 T 形截面
        xRaw = (fy * As - fyp * asCompReal) / Math.max(a1fc * bfT, 1e-9);
        var xS1 = Math.min(xLim, fy * As / Math.max(a1fc * bfT, 1e-9));
        xReal = Math.max(0, xS1);
        Mu_Nmm = a1fc * bfT * xReal * (h0 - 0.5 * xReal);
        if (xRaw >= 2 * asp && xRaw <= xLim) {
          var MuD1 = a1fc * bfT * xRaw * (h0 - 0.5 * xRaw) + fyp * asCompReal * (h0 - asp);
          if (MuD1 > Mu_Nmm) { xReal = xRaw; Mu_Nmm = MuD1; }
        }
      } else {
        // 第二类 T 形截面
        var MfOv = a1fc * (bfT - b) * hfT * (h0 - 0.5 * hfT);
        var AsWebForce = fy * As - a1fc * (bfT - b) * hfT;
        xRaw = (AsWebForce - fyp * asCompReal) / Math.max(a1fc * b, 1e-9);
        if (xRaw >= 2 * asp && xRaw <= xLim) {
          xReal = xRaw;
          Mu_Nmm = a1fc * b * xReal * (h0 - 0.5 * xReal) + MfOv + fyp * asCompReal * (h0 - asp);
        } else if (xRaw < 2 * asp) {
          var xSW = Math.min(xLim, Math.max(0, AsWebForce) / Math.max(a1fc * b, 1e-9));
          xReal = xSW;
          Mu_Nmm = a1fc * b * xSW * (h0 - 0.5 * xSW) + MfOv;
          var MuArmT = asCompReal > 1e-6 ? (fy * As * Math.max(h0 - asp, 0)) : 0;
          if (MuArmT > Mu_Nmm) { shallowCompMode = true; xReal = Math.max(0, xRaw); Mu_Nmm = MuArmT; }
        } else {
          xReal = xLim;
          Mu_Nmm = a1fc * b * xLim * (h0 - 0.5 * xLim) + MfOv + fyp * asCompReal * (h0 - asp);
        }
      }
    } else {
      // 尝试计入受压筋
      xRaw = (fy * As - fyp * asCompReal) / Math.max(a1fc * b, 1e-9);
      if (xRaw >= 2 * asp && xRaw <= xLim) {
        xReal = xRaw;
        Mu_Nmm = a1fc * b * xReal * (h0 - 0.5 * xReal) + fyp * asCompReal * (h0 - asp);
      } else if (xRaw < 2 * asp) {
        // 受压区浅（x < 2as'）：按 GB 50010 §6.2.10-4 对受压筋合力点取矩 Mu = fy·As·(h0 - as')，并与不计受压筋的单筋承载力取大
        var xSingle = Math.min(xLim, fy * As / Math.max(a1fc * b, 1e-9));
        var MuSingle = a1fc * b * xSingle * (h0 - 0.5 * xSingle);
        var MuArm = asCompReal > 1e-6 ? (fy * As * Math.max(h0 - asp, 0)) : 0;
        if (MuArm >= MuSingle) {
          shallowCompMode = true;
          xReal = Math.max(0, xRaw);
          Mu_Nmm = MuArm;
        } else {
          xReal = xSingle;
          Mu_Nmm = MuSingle;
        }
      } else {
        // 超界限/抗震受压区限值，按 xLim 截断保守评定承载力
        xReal = xLim;
        Mu_Nmm = a1fc * b * xLim * (h0 - 0.5 * xLim) + fyp * asCompReal * (h0 - asp);
      }
    }
    var Mu = Mu_Nmm / 1e6;
    var etaM = sideRes.Md > 1e-6 ? sideRes.Md / Math.max(Mu, 1e-9) : 0;
    var rhoEffReal = As / Math.max(b * h0, 1e-9);
    var rhoCompEffReal = asCompReal / Math.max(b * h0, 1e-9);
    var rhoMaxSeisSingle = (a1fc * xiLim) / Math.max(fy, 1e-9);
    var rhoMaxSeis = rhoMaxSeisSingle + (fyp / Math.max(fy, 1e-9)) * rhoCompEffReal;
    var rhoMaxLim = sideRes.rhoMaxLim || 0.025;
    var rhoMaxCtrl = Math.min(rhoMaxSeis, 0.025, rhoMaxLim);
    var rhoMaxOk = (rhoEffReal <= rhoMaxLim + 1e-6);
    var rhoMax25Ok = (rhoEffReal <= 0.025 + 1e-6);
    var xiLimOk = (sideRes.Md <= 1e-4) || (xRaw <= xLim + 0.5);
    var rhoMaxSeisOk = xiLimOk;
    var areaOk = As + 1e-6 >= sideRes.asMin;
    var capOk = Mu + 1e-6 >= sideRes.Md;
    var overLimit = !rhoMaxOk || !rhoMax25Ok || !xiLimOk;
    var ok = capOk && areaOk && !overLimit;
    sideRes.xReal = xReal;
    sideRes.xRaw = xRaw;
    sideRes.xLim = xLim;
    sideRes.shallowCompMode = shallowCompMode;
    sideRes.xiReal = xReal / Math.max(h0, 1e-9);
    sideRes.Mu = Mu;
    sideRes.etaM = etaM;
    sideRes.asCompReal = asCompReal;
    sideRes.rhoEffReal = rhoEffReal;
    sideRes.rhoCompEffReal = rhoCompEffReal;
    sideRes.rhoMaxSeisSingle = rhoMaxSeisSingle;
    sideRes.rhoMaxSeis = rhoMaxSeis;
    sideRes.rhoMaxCtrl = rhoMaxCtrl;
    sideRes.rhoMaxOk = rhoMaxOk;
    sideRes.rhoMax25Ok = rhoMax25Ok;
    sideRes.rhoMaxSeisOk = rhoMaxSeisOk;
    sideRes.xiLimOk = xiLimOk;
    sideRes.overLimit = overLimit;
    sideRes.margin = sideRes.Md > 1e-6 ? (Mu / sideRes.Md - 1) : (As / Math.max(sideRes.asMin, 1e-9) - 1);
    sideRes.capOk = capOk;
    sideRes.areaOk = areaOk;
    sideRes.ok = ok;
    return sideRes;
  }

  // GB 50010 §7.1.2 最大裂缝宽度（单侧）
  function calcCrackWidth(Mq_kNm, b, h, h0, c, bar, cc, rb, wLim) {
    var Mq = Math.abs(Mq_kNm || 0);
    if (Mq <= 1e-6 || !bar || bar.area <= 0) {
      return { Mq: Mq, rhoTe: 0.01, sigmaSq: 0, psi: 0.2, deq: bar ? bar.d : 16, wmax: 0, wLim: wLim, ok: true, noCrack: true };
    }
    var Ate = 0.5 * b * h;
    var rhoTeRaw = bar.area / Math.max(Ate, 1e-9);
    var rhoTe = Math.max(0.01, rhoTeRaw);
    var sigmaSq = (Mq * 1e6) / Math.max(0.87 * h0 * bar.area, 1e-9);
    var psiRaw = 1.1 - 0.65 * cc.ftk / Math.max(rhoTe * sigmaSq, 1e-9);
    var psi = clamp(psiRaw, 0.2, 1.0);
    var cs = clamp(c, 20, 65);
    var dBase = (bar.deq && bar.deq > 0) ? bar.deq : bar.d;
    var deq = dBase / Math.max(rb.nu || 1.0, 0.7);
    var alphaCr = 1.9; // 受弯构件
    var wmax = alphaCr * psi * (sigmaSq / rb.Es) * (1.9 * cs + 0.08 * deq / rhoTe);
    return {
      Mq: Mq, Ate: Ate, rhoTeRaw: rhoTeRaw, rhoTe: rhoTe,
      sigmaSq: sigmaSq, psiRaw: psiRaw, psi: psi, cs: cs, deq: deq,
      alphaCr: alphaCr, wmax: wmax, wLim: wLim, ok: wmax <= wLim + 1e-9, noCrack: false
    };
  }

  // 按裂缝宽度限值优选最经济纵筋（满足 ULS 承载力、GB50010 净距、抗震受压区延性界限与 2.5% 最大配筋率）
  function pickBeamBarsForCrack(asNeed, Md_kNm, Mq_kNm, b, h, c, dStir, cc, rb, wLim, isTop, diaOpts, maxRho, flexOpts) {
    var dias = filterBarDias(BEAM_DIAS, diaOpts);
    var xib = xiBOf(cc, rb.fy, rb.Es);
    var xiLim = (flexOpts && flexOpts.xiLim > 0) ? Math.min(xib, flexOpts.xiLim) : xib;
    var asComp = (flexOpts && flexOpts.asCompReal > 0) ? flexOpts.asCompReal : 0;
    var aspC = (flexOpts && flexOpts.aspComp > 15) ? flexOpts.aspComp : Math.max(25, c + dStir + 10);
    var rhoLim = Math.min((maxRho && maxRho > 0.005) ? maxRho : 0.025, 0.025);
    var best = null;
    for (var di = 0; di < dias.length; di++) {
      var d = dias[di];
      var a1 = Math.PI * d * d / 4;
      for (var n = 2; n <= 50; n++) {
        var area = a1 * n;
        if (area + 1e-6 < asNeed) { continue; }
        var spec = makeBeamBarSpec(n, d, rb.tag, b, c, dStir, isTop);
        if (!spec.spacingOk) { break; }
        var h0c = Math.max(50, h - spec.asDist);
        if (area / Math.max(b * h0c, 1) > rhoLim + 1e-6) { break; }
        var xRawC = (rb.fy * spec.area - rb.fyp * asComp) / Math.max(cc.a1 * cc.fc * b, 1e-9);
        if (Math.abs(Md_kNm || 0) > 1e-4 && xRawC > xiLim * h0c + 0.5) { break; }
        var Mu;
        if (xRawC >= 2 * aspC) {
          var xUse = Math.min(xRawC, xiLim * h0c);
          Mu = (cc.a1 * cc.fc * b * xUse * (h0c - 0.5 * xUse) + rb.fyp * asComp * (h0c - aspC)) * 1e-6;
        } else {
          var xS = Math.min(xiLim * h0c, (rb.fy * spec.area) / Math.max(cc.a1 * cc.fc * b, 1e-9));
          Mu = cc.a1 * cc.fc * b * xS * (h0c - 0.5 * xS) * 1e-6;
        }
        if (Mu + 1e-6 < Math.abs(Md_kNm || 0)) { continue; }
        var cr = calcCrackWidth(Mq_kNm, b, h, h0c, c, spec, cc, rb, wLim);
        if (cr.ok) {
          if (!best || spec.area < best.area - 1e-6 ||
              (Math.abs(spec.area - best.area) < 1e-6 && (spec.rowCount < best.rowCount || (spec.rowCount === best.rowCount && spec.n < best.n)))) {
            best = spec;
          }
          break;
        }
      }
    }
    return best;
  }

  // 按梁跨中挠度限值优选最经济底筋（同步保证裂缝、延性与 2.5% 最大配筋率满足要求）
  function pickBeamBarsForDefl(L_m, geom, midZone, cc, rb, env, elasticDeflK_mm, diaOpts, maxRho) {
    var b = geom.b, h = geom.h, c = geom.c;
    var dStir = (midZone.shear && midZone.shear.stir && midZone.shear.stir.d) || 8;
    var dias = filterBarDias(BEAM_DIAS, diaOpts);
    var xib = xiBOf(cc, rb.fy, rb.Es);
    var xiLim = (midZone.bot && midZone.bot.xiLim) || xib;
    var asComp = (midZone.top && midZone.top.bar) ? midZone.top.bar.area : 0;
    var aspC = (midZone.top && midZone.top.bar) ? midZone.top.bar.asDist : Math.max(25, c + dStir + 10);
    var rhoLim = Math.min((maxRho && maxRho > 0.005) ? maxRho : 0.025, 0.025);
    var asMinReq = Math.max(midZone.bot.asNeed || 0, midZone.bot.bar ? midZone.bot.bar.area : 0);
    var MdBot = Math.abs(midZone.forces.bot.Md || 0);
    var MqBot = Math.abs(midZone.forces.bot.Mq || 0);
    var best = null;
    for (var di = 0; di < dias.length; di++) {
      var d = dias[di];
      var a1 = Math.PI * d * d / 4;
      for (var n = 2; n <= 50; n++) {
        var area = a1 * n;
        if (area + 1e-6 < asMinReq) { continue; }
        var spec = makeBeamBarSpec(n, d, rb.tag, b, c, dStir, false);
        if (!spec.spacingOk) { break; }
        var h0c = Math.max(50, h - spec.asDist);
        if (area / Math.max(b * h0c, 1) > rhoLim + 1e-6) { break; }
        var xRawC = (rb.fy * spec.area - rb.fyp * asComp) / Math.max(cc.a1 * cc.fc * b, 1e-9);
        if (MdBot > 1e-4 && xRawC > xiLim * h0c + 0.5) { break; }
        var Mu;
        if (xRawC >= 2 * aspC) {
          var xUse = Math.min(xRawC, xiLim * h0c);
          Mu = (cc.a1 * cc.fc * b * xUse * (h0c - 0.5 * xUse) + rb.fyp * asComp * (h0c - aspC)) * 1e-6;
        } else {
          var xS = Math.min(xiLim * h0c, (rb.fy * spec.area) / Math.max(cc.a1 * cc.fc * b, 1e-9));
          Mu = cc.a1 * cc.fc * b * xS * (h0c - 0.5 * xS) * 1e-6;
        }
        if (Mu + 1e-6 < MdBot) { continue; }
        var cr = calcCrackWidth(MqBot, b, h, h0c, c, spec, cc, rb, env.wLim);
        if (!cr.ok) { continue; }
        var mockMid = {
          bot: { h0: h0c, bar: spec },
          top: midZone.top,
          forces: midZone.forces
        };
        var df = calcBeamDeflection(L_m, geom, mockMid, cc, rb,
          midZone.forces.bot.Mk, midZone.forces.bot.Mq, elasticDeflK_mm);
        if (df.ok) {
          if (!best || spec.area < best.area - 1e-6 ||
              (Math.abs(spec.area - best.area) < 1e-6 && (spec.rowCount < best.rowCount || (spec.rowCount === best.rowCount && spec.n < best.n)))) {
            best = spec;
          }
          break;
        }
      }
    }
    return best;
  }

  // 梁单区段完整计算（左 / 中 / 右之一）
  function designBeamZone(zInput, geom, cc, rb, codeConc, env, isEndZone, overrideZone) {
    var b = geom.b, h = geom.h, c = geom.c, dStir = (overrideZone && overrideZone.stirD) || 8;
    var ovTop = overrideZone && overrideZone.topN > 0 ? { n: overrideZone.topN, d: overrideZone.topD } : null;
    var ovBot = overrideZone && overrideZone.botN > 0 ? { n: overrideZone.botN, d: overrideZone.botD } : null;
    var seismic = geom.isNonFrame ? SEISMIC_COL.none : (geom.seismic || SEISMIC_COL.none);
    var diaOpts = { minBarDia: geom.minBarDia, maxBarDia: geom.maxBarDia };
    var flexBase = {
      seismic: seismic, isEndZone: !!isEndZone, beamMaxRho: geom.beamMaxRho,
      bf: (!isEndZone && geom.tFlangeBf > b + 1) ? geom.tFlangeBf : b,
      hf: (!isEndZone && geom.tFlangeHf > 0) ? geom.tFlangeHf : 0
    };

    // 上下纵筋双筋耦合 + 真实重心 as' + 抗震梁端受压区限值与底顶筋比自洽迭代
    var top, bot, topOtherNeed = 0, botOtherNeed = 0;
    function solveFlexPair(dStirUse) {
      var topAsp = Math.max(25, c + dStirUse + 10);
      var botAsp = Math.max(25, c + dStirUse + 10);
      topOtherNeed = 0; botOtherNeed = 0;
      for (var cIter = 0; cIter < 4; cIter++) {
        top = calcBeamFlexSide(zInput.top.Md, b, h, c, dStirUse, cc, rb, codeConc, topOtherNeed, ovTop, true, diaOpts,
          Object.assign({}, flexBase, { aspOverride: topAsp }));
        bot = calcBeamFlexSide(zInput.bot.Md, b, h, c, dStirUse, cc, rb, codeConc, botOtherNeed, ovBot, false, diaOpts,
          Object.assign({}, flexBase, { aspOverride: botAsp }));
        var nextTopAsp = bot.bar.asDist;
        var nextBotAsp = top.bar.asDist;
        var topCompForXi = (zInput.top.Md > 1e-4)
          ? Math.max(0, (rb.fy * top.bar.area - cc.a1 * cc.fc * b * top.xiLim * top.h0) / Math.max(rb.fyp, 1e-9))
          : 0;
        var botCompForXi = (zInput.bot.Md > 1e-4)
          ? Math.max(0, (rb.fy * bot.bar.area - cc.a1 * cc.fc * b * bot.xiLim * bot.h0) / Math.max(rb.fyp, 1e-9))
          : 0;
        var botSeisMin = (isEndZone && seismic && seismic.beamBotTopMin > 0 && zInput.top.Md > 1e-4)
          ? (seismic.beamBotTopMin * top.bar.area) : 0;
        var nextBotOther = Math.max(top.asCompReq || 0, topCompForXi, botSeisMin);
        var nextTopOther = Math.max(bot.asCompReq || 0, botCompForXi);
        var needTopUp = !ovTop && (nextTopOther > top.bar.area + 1e-6);
        var needBotUp = !ovBot && (nextBotOther > bot.bar.area + 1e-6);
        var aspChanged = (top.isDouble && Math.abs(nextTopAsp - topAsp) >= 0.5) || (bot.isDouble && Math.abs(nextBotAsp - botAsp) >= 0.5);
        topAsp = nextTopAsp;
        botAsp = nextBotAsp;
        topOtherNeed = Math.max(topOtherNeed, nextTopOther);
        botOtherNeed = Math.max(botOtherNeed, nextBotOther);
        if (!needTopUp && !needBotUp && !aspChanged) { break; }
      }
      // 反算两侧真实承载力（计入对侧实配受压筋面积与真实重心 as'）
      evalBeamCapacity(top, bot.bar.area, bot.bar.asDist, b, cc, rb);
      evalBeamCapacity(bot, top.bar.area, top.bar.asDist, b, cc, rb);
    }

    solveFlexPair(dStir);

    // 斜截面受剪（GB 50010 §6.3.1 & §6.3.4 & GB 50011 表6.3.3）
    var h0v, Vd, hwRatio, secCoef, Vlim, secShearOk, Vc, fyv, asvTor, asvCalc, rhoSvMin, asvMin, asvNeed, stir;
    var rhoSvCoef = beamRhoSvMinCoef(seismic, !!geom.isNonFrame);
    function solveShear() {
      h0v = Math.min(top.h0, bot.h0);
      Vd = Math.abs(zInput.shear.Vd || 0);
      hwRatio = h0v / Math.max(b, 1);
      secCoef = hwRatio <= 4 ? 0.25 : (hwRatio >= 6 ? 0.20 : (0.25 - 0.05 * (hwRatio - 4) / 2));
      Vlim = secCoef * cc.bc * cc.fc * b * h0v / 1000; // kN
      secShearOk = Vd <= Vlim + 1e-6;
      Vc = 0.7 * cc.ft * b * h0v / 1000; // kN
      fyv = Math.min(rb.fy, 360); // 箍筋设计强度（HRB400 取 360，HPB300 取 270）
      if (dStir <= 8 && rb.tag !== "C" && !overrideZone) { fyv = 270; }
      asvTor = (geom.torsionAst1_s && geom.torsionAst1_s > 0) ? (2 * geom.torsionAst1_s) : 0; // GB 50010 §6.4.4 受扭外圈双肢箍需求
      asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0; // mm²/mm
      rhoSvMin = rhoSvCoef * cc.ft / fyv;
      asvMin = rhoSvMin * b; // mm²/mm
      asvNeed = Math.max(asvCalc + asvTor, asvMin);
      var dLongMinZ = Math.min((top && top.bar && top.bar.dMin) || 14, (bot && bot.bar && bot.bar.dMin) || 14);
      var stirCtxZ = { seismic: seismic, h: h, dLongMin: dLongMinZ, isNonFrame: !!geom.isNonFrame, isCantilever: !!geom.isCantilever, isCoupling: !!geom.isCoupling };

      if (overrideZone && overrideZone.stirD > 0 && overrideZone.stirS > 0) {
        stir = makeStirrupSpec(overrideZone.stirLegs || 2, overrideZone.stirD, overrideZone.stirS, rb.tag);
        fyv = (stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
        asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0;
        rhoSvMin = rhoSvCoef * cc.ft / fyv;
        asvMin = rhoSvMin * b;
        asvNeed = Math.max(asvCalc + asvTor, asvMin);
      } else {
        stir = pickStirrupSmart(asvNeed, b, isEndZone, rb.tag, stirCtxZ);
        fyv = (stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
        // 同步按实选箍筋强度重核 asvCalc/asvMin
        asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0;
        rhoSvMin = rhoSvCoef * cc.ft / fyv;
        asvMin = rhoSvMin * b;
        asvNeed = Math.max(asvCalc + asvTor, asvMin);
        if (stir.asv_s + 1e-9 < asvNeed) {
          stir = pickStirrupSmart(asvNeed, b, isEndZone, rb.tag, stirCtxZ);
          fyv = (stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
          asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0;
          rhoSvMin = rhoSvCoef * cc.ft / fyv;
          asvMin = rhoSvMin * b;
          asvNeed = Math.max(asvCalc + asvTor, asvMin);
        }
      }
    }
    solveShear();
    // 若自动选出的实配箍筋直径（如 C10/C12）与初始估取（8mm）不同，迭代同步真实箍筋直径重算纵筋排布与 h0（至多 2 轮，确保 dStir === stir.d）
    if (!(overrideZone && overrideZone.stirD > 0)) {
      for (var sSync = 0; sSync < 2; sSync++) {
        if (!stir || !stir.d || stir.d === dStir) { break; }
        dStir = stir.d;
        solveFlexPair(dStir);
        solveShear();
      }
    }
    var Vs = fyv * stir.asv_s * h0v / 1000; // kN
    var Vu = Vc + Vs;
    var rhoSvReal = stir.asv_s / b;
    var etaV = Vd > 1e-6 ? Vd / Math.max(Vu, 1e-9) : 0;
    var shearOk = secShearOk && (Vu + 1e-6 >= Vd) && (rhoSvReal + 1e-9 >= rhoSvMin);

    // 裂缝宽度（上部与下部各自验算；若开启按裂缝/挠度控制选筋，未通过时自动优选满足裂缝限值的最经济配筋）
    var crackTop = calcCrackWidth(zInput.top.Mq, b, h, top.h0, c, top.bar, cc, rb, env.wLim);
    var crackBot = calcCrackWidth(zInput.bot.Mq, b, h, bot.h0, c, bot.bar, cc, rb, env.wLim);
    if (geom.slsControlRebar !== false) {
      var changedCrack = false;
      if (!crackTop.ok && !ovTop) {
        var cTopBar = pickBeamBarsForCrack(top.asNeed, zInput.top.Md, zInput.top.Mq, b, h, c, dStir, cc, rb, env.wLim, true, diaOpts, geom.beamMaxRho,
          { xiLim: top.xiLim, asCompReal: bot.bar.area, aspComp: bot.bar.asDist });
        if (cTopBar) {
          top = calcBeamFlexSide(zInput.top.Md, b, h, c, dStir, cc, rb, codeConc, topOtherNeed, { n: cTopBar.n, d: cTopBar.d }, true, diaOpts,
            Object.assign({}, flexBase, { aspOverride: bot.bar.asDist }));
          top.slsControlled = "crack";
          changedCrack = true;
        }
      }
      if (!crackBot.ok && !ovBot) {
        var cBotBar = pickBeamBarsForCrack(bot.asNeed, zInput.bot.Md, zInput.bot.Mq, b, h, c, dStir, cc, rb, env.wLim, false, diaOpts, geom.beamMaxRho,
          { xiLim: bot.xiLim, asCompReal: top.bar.area, aspComp: top.bar.asDist });
        if (cBotBar) {
          bot = calcBeamFlexSide(zInput.bot.Md, b, h, c, dStir, cc, rb, codeConc, botOtherNeed, { n: cBotBar.n, d: cBotBar.d }, false, diaOpts,
            Object.assign({}, flexBase, { aspOverride: top.bar.asDist }));
          bot.slsControlled = "crack";
          changedCrack = true;
        }
      }
      if (changedCrack) {
        // 若因裂缝增配上部筋导致梁端底顶筋比或受压区高度超限，同步补齐对侧底筋
        var topCompCr = (zInput.top.Md > 1e-4)
          ? Math.max(0, (rb.fy * top.bar.area - cc.a1 * cc.fc * b * top.xiLim * top.h0) / Math.max(rb.fyp, 1e-9))
          : 0;
        var botSeisCr = (isEndZone && seismic && seismic.beamBotTopMin > 0 && zInput.top.Md > 1e-4)
          ? (seismic.beamBotTopMin * top.bar.area) : 0;
        var botNeedCr = Math.max(botOtherNeed, top.asCompReq || 0, topCompCr, botSeisCr);
        if (!ovBot && botNeedCr > bot.bar.area + 1e-6) {
          bot = calcBeamFlexSide(zInput.bot.Md, b, h, c, dStir, cc, rb, codeConc, botNeedCr, null, false, diaOpts,
            Object.assign({}, flexBase, { aspOverride: top.bar.asDist }));
        }
        evalBeamCapacity(top, bot.bar.area, bot.bar.asDist, b, cc, rb);
        evalBeamCapacity(bot, top.bar.area, top.bar.asDist, b, cc, rb);
        crackTop = calcCrackWidth(zInput.top.Mq, b, h, top.h0, c, top.bar, cc, rb, env.wLim);
        crackBot = calcCrackWidth(zInput.bot.Mq, b, h, bot.h0, c, bot.bar, cc, rb, env.wLim);
      }
    }
    var crackCtrl = crackTop.wmax >= crackBot.wmax ? Object.assign({ side: "top" }, crackTop) : Object.assign({ side: "bot" }, crackBot);

    var botTopMin = (isEndZone && seismic && seismic.beamBotTopMin > 0 && zInput.top.Md > 1e-4) ? seismic.beamBotTopMin : 0;
    var botTopRatio = bot.bar.area / Math.max(top.bar.area, 1e-9);
    var botTopOk = !(botTopMin > 0) || (botTopRatio + 1e-6 >= botTopMin);
    var ok = top.ok && bot.ok && botTopOk && shearOk && crackTop.ok && crackBot.ok;

    return {
      key: zInput.key, name: zInput.name, rangeText: zInput.rangeText,
      xRange: zInput.xRange, sampleCount: zInput.sampleCount,
      isEndZone: !!isEndZone,
      forces: zInput,
      top: top, bot: bot,
      botTopMin: botTopMin, botTopRatio: botTopRatio, botTopOk: botTopOk,
      shear: {
        Vd: Vd, h0: h0v, hwRatio: hwRatio, secCoef: secCoef,
        Vlim: Vlim, secOk: secShearOk, Vc: Vc, Vs: Vs, Vu: Vu,
        fyv: fyv, asvCalc: asvCalc, rhoSvMin: rhoSvMin, asvMin: asvMin,
        asvNeed: asvNeed, stir: stir, rhoSvReal: rhoSvReal,
        etaV: etaV, ok: shearOk, minControlled: asvCalc < asvMin
      },
      crackTop: crackTop, crackBot: crackBot, crack: crackCtrl,
      ok: ok
    };
  }

  // 梁整体挠度验算（GB 50010 §7.2）
  function calcBeamDeflection(L_m, geom, midZone, cc, rb, maxMkMid, maxMqMid, elasticDeflK_mm) {
    var Lmm = L_m * 1000;
    var b = geom.b, h = geom.h;
    var h0 = midZone.bot.h0;
    var As = midZone.bot.bar.area;
    var Asp = midZone.top.bar.area;
    var rho = As / Math.max(b * h0, 1e-9);
    var rhop = Asp / Math.max(b * h0, 1e-9);
    var alphaE = rb.Es / cc.Ec;

    // 跨中标准组合/准永久组合弯矩
    var Mk = Math.max(Math.abs(maxMkMid || 0), Math.abs(midZone.forces.bot.Mk || 0), Math.abs(midZone.forces.top.Mk || 0));
    var Mq = Math.max(Math.abs(maxMqMid || 0), Math.abs(midZone.forces.bot.Mq || 0), Math.abs(midZone.forces.top.Mq || 0));
    if (Mk <= 1e-6 && midZone.forces.bot.Md > 1e-6) { Mk = midZone.forces.bot.Md / 1.35; }
    if (Mq <= 1e-6 && Mk > 1e-6) { Mq = Mk * 0.85; }

    var Ate = 0.5 * b * h;
    var rhoTe = Math.max(0.01, As / Math.max(Ate, 1e-9));
    var sigmaSk = Mk > 1e-6 ? (Mk * 1e6) / Math.max(0.87 * h0 * As, 1e-9) : 0;
    var psiRaw = sigmaSk > 1e-6 ? (1.1 - 0.65 * cc.ftk / Math.max(rhoTe * sigmaSk, 1e-9)) : 0.2;
    var psi = clamp(psiRaw, 0.2, 1.0);

    var Bs = (rb.Es * As * h0 * h0) / Math.max(1.15 * psi + 0.2 + 6 * alphaE * rho, 1e-9); // N·mm²
    var theta = rhop > 1e-9 ? clamp(2.0 - 0.4 * Math.min(1.0, rhop / Math.max(rho, 1e-9)), 1.6, 2.0) : 2.0;
    var B = (Mk > 1e-6) ? (Mk / Math.max(Mq * (theta - 1) + Mk, 1e-9)) * Bs : Bs;
    var EcI0 = cc.Ec * (b * Math.pow(h, 3) / 12);
    var B_eff = Math.min(B, EcI0); // 开裂后刚度不大于未开裂毛截面刚度

    var fVal, method;
    if (elasticDeflK_mm && elasticDeflK_mm > 1e-6) {
      fVal = elasticDeflK_mm * (EcI0 / Math.max(B_eff, 1e-9));
      method = "弹性挠度×刚度折减比 (EcI0/B)";
    } else if (Mk > 1e-6) {
      fVal = (5 / 48) * (Mk * 1e6) * Lmm * Lmm / Math.max(B_eff, 1e-9);
      method = "等效受弯刚度法 (5/48·Mk·L²/B)";
    } else {
      fVal = 0;
      method = "零弯矩无挠度";
    }
    var limDen = Lmm < 7000 ? 200 : (Lmm <= 9000 ? 250 : 300);
    var fLim = Lmm / limDen;
    return {
      Lmm: Lmm, Mk: Mk, Mq: Mq, rho: rho, rhop: rhop, alphaE: alphaE,
      sigmaSk: sigmaSk, psi: psi, Bs: Bs, theta: theta, B: B_eff, EcI0: EcI0,
      elasticDeflK: elasticDeflK_mm || 0, method: method,
      val: fVal, lim: fLim, limDen: limDen, ok: fVal <= fLim + 1e-6
    };
  }

  /* ---------------- 5. 柱三区段规范设计引擎（接入 FrameColumnPMM 纤维截面） ---------------- */

  function calcColumnZone(zInput, geom, L_m, cc, rb, cage, stir, codeConc, seismicInfo, l0Factor, pmmMode) {
    var b = geom.b, h = geom.h;
    var pmmEng = getPMMEngine();
    var hasObjL0 = (l0Factor && typeof l0Factor === "object");
    var l0x = (hasObjL0 && l0Factor.l0x > 0) ? (l0Factor.l0x * 1000) : ((Number(l0Factor) || 1.0) * L_m * 1000);
    var l0y = (hasObjL0 && l0Factor.l0y > 0) ? (l0Factor.l0y * 1000) : l0x;
    var l0 = Math.max(l0x, l0y); // mm
    var slendX = l0x / h, slendY = l0y / b;
    var slendMax = Math.max(slendX, slendY);
    var phi = pmmEng ? pmmEng.colAxialPhi(slendMax) : 1.0;

    // 压力约定：solver 中 N<0 为压、N>0 为拉；柱规范中 Nd>0 为轴压力
    var Nd = zInput.ctrl.Nd; // kN，受压为正
    var Mx = Math.abs(zInput.ctrl.Mx || 0);
    var My = Math.abs(zInput.ctrl.My || 0);
    var Vx = Math.abs(zInput.shear.Vx || 0);
    var Vy = Math.abs(zInput.shear.Vy || 0);
    var NmaxComp = Math.max(0, zInput.axialMax.Nd || 0);

    // 轴压比（取最大轴压组合；圆形柱按精确圆面积 πd²/4 计算）
    var secAreaMm2 = (geom.circle && geom.d > 0) ? (Math.PI * geom.d * geom.d / 4) : (b * h);
    var muN = NmaxComp * 1000 / Math.max(cc.fc * secAreaMm2, 1e-9);
    var axialOk = muN <= seismicInfo.muLim + 1e-6;

    // 附加偏心距 ea 与二阶效应放大系数 ηns（GB 50010 §6.2.4 / §6.2.5）
    var eaX = Math.max(20, h / 30);
    var eaY = Math.max(20, b / 30);
    var e0x = Math.abs(Nd) > 1e-3 ? (Mx * 1e6 / (Math.abs(Nd) * 1000)) : 0;
    var e0y = Math.abs(Nd) > 1e-3 ? (My * 1e6 / (Math.abs(Nd) * 1000)) : 0;
    // 二阶弯矩增大系数 ηns（仅受压且长细比大时 >1，按 X/Y 各自真实计算长度分别计算）
    function calcEtaNs(l0_mm, dim_mm, e0_mm, ea_mm, N_kN) {
      if (N_kN <= 1e-3 || l0_mm / dim_mm <= 5) { return 1.0; }
      var h0d = Math.max(50, dim_mm - 40);
      var zetaC = clamp(0.5 * cc.fc * b * h / Math.max(N_kN * 1000, 1e-9), 0, 1.0);
      var denom = Math.max(1300 * (e0_mm + ea_mm) / h0d, 1e-6);
      var raw = 1 + (1 / denom) * Math.pow(l0_mm / dim_mm, 2) * zetaC;
      return clamp(raw, 1.0, 2.5);
    }
    var etaNsX = calcEtaNs(l0x, h, e0x, eaX, Nd);
    var etaNsY = calcEtaNs(l0y, b, e0y, eaY, Nd);
    var MxAmp = Math.max(Mx * etaNsX, Math.abs(Nd) * eaX / 1000);
    var MyAmp = My > 1e-6 ? Math.max(My * etaNsY, Math.abs(Nd) * eaY / 1000) : 0;

    // 调用 FrameColumnPMM 纤维截面精确计算（全楼设计跳过轮廓/曲线构建，打开计算书时按需懒计算）
    var pmm = null, etaPMM = 0, eccType = "large", pmmOk = true;
    if (pmmEng) {
      var isTrial = (pmmMode === "trial");
      var isFull = (pmmMode === "full");
      pmm = pmmEng.analyzeColumnPMM({
        b: b, h: h, cc: cc, rb: rb, cage: cage,
        Nd: Nd, Mxd: MxAmp, Myd: MyAmp, phiStab: phi,
        fastOnly: !isFull,
        skipContour: !isFull,
        etaOnly: isTrial,
        gridN: isTrial ? 12 : 20
      });
      etaPMM = pmm.etaPMM;
      pmmOk = !!pmm.ok;
      var cNa = (pmm.loadState && isFinite(pmm.loadState.cNa)) ? pmm.loadState.cNa : 0;
      eccType = (Nd <= 0) ? "tension" : ((cNa / Math.max(h - cage.asDistX, 50)) <= 0.55 ? "large" : "small");
    }

    // 斜截面受剪（GB 50010 §6.3.12）
    var h0x = Math.max(50, h - cage.asDistX);
    var h0y = Math.max(50, b - cage.asDistY);
    var lam = clamp(l0 / (2 * h0x), 1.0, 3.0);
    var Np = Nd > 0 ? Math.min(Nd * 1000, 0.3 * cc.fc * b * h) : 0; // N
    var VlimX = 0.25 * cc.bc * cc.fc * b * h0x / 1000;
    var Vcx = ((1.75 / (lam + 1)) * cc.ft * b * h0x + 0.07 * Np) / 1000;
    var fyv = (stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
    var Vsx = fyv * stir.asv_s * h0x / 1000;
    var Vux = Math.max(0, Vcx + Vsx);
    var Vcy = ((1.75 / (lam + 1)) * cc.ft * h * h0y + 0.07 * Np) / 1000;
    var Vsy = fyv * stir.asv_s * h0y / 1000;
    var Vuy = Math.max(0, Vcy + Vsy);
    var etaVx = Vx > 1e-6 ? Vx / Math.max(Vux, 1e-9) : 0;
    var etaVy = Vy > 1e-6 ? Vy / Math.max(Vuy, 1e-9) : 0;
    var etaBiShear = Math.hypot(etaVx, etaVy);
    var shearOk = (Vx <= VlimX + 1e-6) && (etaBiShear <= 1.0 + 1e-6);

    var ok = axialOk && pmmOk && shearOk;
    return {
      key: zInput.key, name: zInput.name, rangeText: zInput.rangeText,
      xRange: zInput.xRange, sampleCount: zInput.sampleCount,
      forces: zInput,
      Nd: Nd, NmaxComp: NmaxComp, Mx: Mx, My: My, MxAmp: MxAmp, MyAmp: MyAmp,
      l0: l0, l0x: l0x, l0y: l0y, slendX: slendX, slendY: slendY, slendMax: slendMax, phi: phi,
      eaX: eaX, eaY: eaY, e0x: e0x, e0y: e0y, etaNsX: etaNsX, etaNsY: etaNsY,
      muN: muN, muLim: seismicInfo.muLim, axialOk: axialOk,
      eccType: eccType, pmm: pmm, etaPMM: etaPMM, pmmOk: pmmOk,
      shear: {
        Vx: Vx, Vy: Vy, lam: lam, Np: Np / 1000, Vlim: VlimX,
        Vc: Vcx, Vs: Vsx, Vu: Vux, Vuy: Vuy, fyv: fyv,
        etaVx: etaVx, etaVy: etaVy, etaBiShear: etaBiShear, ok: shearOk
      },
      ok: ok
    };
  }

  // 自动选择柱纵筋笼：矩形四边纵筋 / 圆形环向均布纵筋（1.7），满足最小配筋率、净距要求，且三区段 PMM 全部通过
  function autoPickColCage(zonesInput, geom, L_m, cc, rb, codeConc, seismicInfo, l0Factor) {
    var pmmEng = getPMMEngine();
    var strict = (codeConc === "GB50010-2020");
    var rhoAllMin = seismicInfo.rhoAllMin * (strict ? 1.05 : 1.0);
    if (geom.circle && pmmEng && typeof pmmEng.buildCircularColRebarCage === "function") {
      var dCirc = geom.d || geom.h;
      var asMinCirc = rhoAllMin * (Math.PI * dCirc * dCirc / 4);
      var stirTmpC = makeStirrupSpec(2, 8, 100, rb.tag);
      var colDiasC = filterBarDias(COL_DIAS, { minBarDia: geom.minBarDia, maxBarDia: geom.maxBarDia });
      var circCands = [];
      for (var cdI = 0; cdI < colDiasC.length; cdI++) {
        var dc = colDiasC[cdI];
        for (var nb = 6; nb <= 24; nb += 2) {
          var cgC = pmmEng.buildCircularColRebarCage({ d: dCirc, c: geom.c, dStir: 8, nBars: nb, barDia: dc, rb: rb });
          if (cgC.asTotal + 1e-6 >= asMinCirc && cgC.layoutOk) { circCands.push(cgC); }
        }
      }
      circCands.sort(function (a, b2) { return a.asTotal - b2.asTotal; });
      if (!circCands.length) {
        return pmmEng.buildCircularColRebarCage({ d: dCirc, c: geom.c, dStir: 8, nBars: 8, barDia: 20, rb: rb });
      }
      var bestC = circCands[0];
      for (var ciC = 0; ciC < Math.min(circCands.length, 30); ciC++) {
        var candC = circCands[ciC];
        var okAllC = zonesInput.every(function (zi) {
          return calcColumnZone(zi, geom, L_m, cc, rb, candC, stirTmpC, codeConc, seismicInfo, l0Factor, "trial").pmmOk;
        });
        bestC = candC;
        if (okAllC) { break; }
      }
      return bestC;
    }
    var asMinAll = rhoAllMin * geom.b * geom.h;
    var asMinSide = seismicInfo.rhoSideMin * geom.b * geom.h;
    var nxOpts = geom.b >= 550 ? [3, 4, 5] : [2, 3, 4];
    var nyOpts = geom.h >= 550 ? [3, 4, 5] : [2, 3, 4];
    var best = null;
    if (!pmmEng) {
      return { cornerDia: 18, sideDia: 16, nx: 3, ny: 3, area: 8 * Math.PI * 18 * 18 / 4 };
    }
    var stirTmp = makeStirrupSpec(2, 8, 100, rb.tag);
    // 候选配置按总配筋面积从小到大排序，找到首个满足 PMM <= 1.0 且间距规范的方案
    var cands = [];
    var colDiasUse = filterBarDias(COL_DIAS, { minBarDia: geom.minBarDia, maxBarDia: geom.maxBarDia });
    for (var di = 0; di < colDiasUse.length; di++) {
      var d = colDiasUse[di];
      for (var nxi = 0; nxi < nxOpts.length; nxi++) {
        for (var nyi = 0; nyi < nyOpts.length; nyi++) {
          var cage = pmmEng.buildColRebarCage({
            b: geom.b, h: geom.h, c: geom.c, dStir: 10,
            cornerDia: d, sideDia: d, nx: nxOpts[nxi], ny: nyOpts[nyi], rb: rb
          });
          if (!cage.layoutOk) { continue; }
          if (cage.asTotal + 1e-6 < asMinAll) { continue; }
          if (cage.asSideX + 1e-6 < asMinSide || cage.asSideY + 1e-6 < asMinSide) { continue; }
          cands.push(cage);
        }
      }
    }
    cands.sort(function (a, b2) { return a.asTotal - b2.asTotal; });
    function cageAllOk(cg, mode) {
      for (var zi = 0; zi < zonesInput.length; zi++) {
        var zr = calcColumnZone(zonesInput[zi], geom, L_m, cc, rb, cg, stirTmp, codeConc, seismicInfo, l0Factor, mode);
        if (!zr.pmmOk) { return false; }
      }
      return true;
    }
    if (cands.length) {
      // 1) 绝大多数常规柱首次最小配筋即通过，优先 O(1) 检查首项
      if (cageAllOk(cands[0], "trial") && cageAllOk(cands[0], "final")) {
        best = cands[0];
      } else {
        // 2) 二分查找首个通过的候选配筋（将 O(K) 降至 O(log K)），并回看前 3 个相邻纵横比组合确保最优
        var lo = 1, hi = cands.length - 1, foundIdx = -1;
        while (lo <= hi) {
          var mid = (lo + hi) >> 1;
          if (cageAllOk(cands[mid], "trial")) { foundIdx = mid; hi = mid - 1; }
          else { lo = mid + 1; }
        }
        if (foundIdx >= 0) {
          var backMin = Math.max(1, foundIdx - 3);
          for (var bi = backMin; bi < foundIdx; bi++) {
            if (cageAllOk(cands[bi], "trial")) { foundIdx = bi; break; }
          }
          // 用精细网格 (gridN=20) 复核临界方案；若恰处边界则向后微步推进
          while (foundIdx < cands.length && !cageAllOk(cands[foundIdx], "final")) {
            foundIdx++;
          }
          if (foundIdx < cands.length) { best = cands[foundIdx]; }
        }
      }
    }
    if (!best) {
      var dColFb = colDiasUse[colDiasUse.length - 1] || 25;
      best = cands.length ? cands[cands.length - 1] : pmmEng.buildColRebarCage({
        b: geom.b, h: geom.h, c: geom.c, dStir: 10, cornerDia: dColFb, sideDia: dColFb, nx: 4, ny: 4, rb: rb
      });
    }
    return best;
  }

  /* ---------------- 6. 三区段加密采样包络提取（方案 A：[0,0.25L] / [0.25L,0.75L] / [0.75L,L]） ---------------- */

  function compactComboRef(c) {
    if (!c) { return null; }
    return { comboId: c.comboId || "U" };
  }

  /**
   * 压缩杆件包络 profile：移除每站位冗余的 byCase / uls / slsk / slsq 全组合数组及重复长字符串，
   * 仅保留计算书包络图、站点明细表所需的紧凑包络 env（以及三区段控制力缓存 _beamZones / _colZones）。
   * 单根杆件驻留内存从 ~500 KB 降至 ~3 KB（降低两个数量级），彻底消除大规模模型 OOM 风险。
   */
  function compactProfile(profile, kind, extractedZones) {
    if (!profile || !Array.isArray(profile.stations)) { return profile; }
    var isCol = (kind === "col" || kind === "brace");
    if (profile._compact) {
      if (isCol && Array.isArray(extractedZones) && extractedZones.length === 3 && !profile._colZones) {
        return { _compact: true, xs: profile.xs, stations: profile.stations, _colZones: extractedZones };
      }
      if (!isCol && Array.isArray(extractedZones) && extractedZones.length === 3 && !profile._beamZones) {
        return { _compact: true, xs: profile.xs, stations: profile.stations, _beamZones: extractedZones };
      }
      return profile;
    }
    var src = profile.stations;
    var n = src.length;
    var stations = new Array(n);
    for (var i = 0; i < n; i++) {
      var st = src[i];
      var e = st.env || {};
      var tMax = e.Tmax;
      if (tMax == null) {
        tMax = 0;
        var uArr = st.uls;
        if (uArr && uArr.length) {
          for (var ui = 0; ui < uArr.length; ui++) {
            var aT = Math.abs((uArr[ui] && uArr[ui].T) || 0);
            if (aT > tMax) { tMax = aT; }
          }
        }
      }
      stations[i] = {
        x: st.x, ratio: st.ratio, zone: st.zone,
        env: {
          Mmax: e.Mmax || 0, Mmin: e.Mmin || 0,
          MmaxCombo: compactComboRef(e.MmaxCombo),
          MminCombo: compactComboRef(e.MminCombo),
          Vmax: e.Vmax || 0, Vpos: e.Vpos || 0, Vneg: e.Vneg || 0,
          VmaxCombo: compactComboRef(e.VmaxCombo),
          Nmax: e.Nmax || 0, Nmin: e.Nmin || 0,
          Tmax: tMax,
          MkMax: e.MkMax || 0, MkMin: e.MkMin || 0,
          MqMax: e.MqMax || 0, MqMin: e.MqMin || 0
        }
      };
    }
    var out = { _compact: true, xs: profile.xs, stations: stations };
    if (Array.isArray(extractedZones) && extractedZones.length === 3) {
      if (isCol) { out._colZones = extractedZones; }
      else { out._beamZones = extractedZones; }
    }
    return out;
  }

  function extractBeamZones(profile, L_m, fallbackS3) {
    if (profile && Array.isArray(profile._beamZones) && profile._beamZones.length === 3) {
      return profile._beamZones;
    }
    var defs = [
      { key: "L", name: "左支座截面", rangeText: "[0, 0.25L]",    r0: 0,    r1: 0.25 },
      { key: "M", name: "跨中截面",   rangeText: "[0.25L, 0.75L]", r0: 0.25, r1: 0.75 },
      { key: "R", name: "右支座截面", rangeText: "[0.75L, L]",    r0: 0.75, r1: 1.0  }
    ];
    if (!profile || !profile.stations || !profile.stations.length) {
      var S3 = fallbackS3 || [{ N: 0, V: 0, M: 0 }, { N: 0, V: 0, M: 0 }, { N: 0, V: 0, M: 0 }];
      var xsDef = [0, L_m * 0.5, L_m];
      return defs.map(function (df, idx) {
        var s = S3[idx] || { N: 0, V: 0, M: 0 };
        var Mv = s.M || 0;
        var topMd = Mv < 0 ? -Mv : 0;
        var botMd = Mv > 0 ? Mv : 0;
        return {
          key: df.key, name: df.name, rangeText: df.rangeText,
          xRange: [df.r0 * L_m, df.r1 * L_m], sampleCount: 1,
          top:   { Md: topMd, x: xsDef[idx], comboId: "U1", comboName: "当前内力", formula: "当前分析", Mk: topMd / 1.35, Mq: topMd / 1.45, N: s.N || 0 },
          bot:   { Md: botMd, x: xsDef[idx], comboId: "U1", comboName: "当前内力", formula: "当前分析", Mk: botMd / 1.35, Mq: botMd / 1.45, N: s.N || 0 },
          shear: { Vd: Math.abs(s.V || 0), Vsign: s.V || 0, x: xsDef[idx], comboId: "U1", comboName: "当前内力", formula: "当前分析", N: s.N || 0 }
        };
      });
    }

    var allSt = profile.stations;
    var nAll = allSt.length;
    var outZones = new Array(3);
    for (var di = 0; di < 3; di++) {
      var df = defs[di];
      var bestTop = { Md: 0, x: df.r0 * L_m, comboId: "—", comboName: "无负弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 };
      var bestBot = { Md: 0, x: (df.r0 + df.r1) * 0.5 * L_m, comboId: "—", comboName: "无正弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 };
      var bestV   = { Vd: 0, Vsign: 0, x: df.r0 * L_m, comboId: "—", comboName: "零剪力", formula: "—", N: 0 };
      var cnt = 0;
      for (var si = 0; si < nAll; si++) {
        var st = allSt[si];
        if (st.ratio < df.r0 - 1e-6 || st.ratio > df.r1 + 1e-6) { continue; }
        cnt++;
        var e = st.env;
        if (e.Mmin < -bestTop.Md) {
          var cMin = e.MminCombo || {};
          bestTop = {
            Md: -e.Mmin, x: st.x,
            comboId: cMin.comboId || "U", comboName: cMin.comboName || "基本组合", formula: cMin.formula || "",
            Mk: Math.max(0, -e.MkMin), Mq: Math.max(0, -e.MqMin), N: cMin.N || 0
          };
        }
        if (e.Mmax > bestBot.Md) {
          var cMax = e.MmaxCombo || {};
          bestBot = {
            Md: e.Mmax, x: st.x,
            comboId: cMax.comboId || "U", comboName: cMax.comboName || "基本组合", formula: cMax.formula || "",
            Mk: Math.max(0, e.MkMax), Mq: Math.max(0, e.MqMax), N: cMax.N || 0
          };
        }
        if (e.Vmax > bestV.Vd) {
          var cV = e.VmaxCombo || {};
          bestV = {
            Vd: e.Vmax, Vsign: cV.V || 0, x: st.x,
            comboId: cV.comboId || "U", comboName: cV.comboName || "基本组合", formula: cV.formula || "",
            N: cV.N || 0
          };
        }
      }
      if (cnt === 0) {
        var st0 = allSt[0];
        var e0 = st0.env;
        cnt = 1;
        if (e0.Mmin < -bestTop.Md) {
          var cMin0 = e0.MminCombo || {};
          bestTop = { Md: -e0.Mmin, x: st0.x, comboId: cMin0.comboId || "U", comboName: cMin0.comboName || "基本组合", formula: cMin0.formula || "", Mk: Math.max(0, -e0.MkMin), Mq: Math.max(0, -e0.MqMin), N: cMin0.N || 0 };
        }
        if (e0.Mmax > bestBot.Md) {
          var cMax0 = e0.MmaxCombo || {};
          bestBot = { Md: e0.Mmax, x: st0.x, comboId: cMax0.comboId || "U", comboName: cMax0.comboName || "基本组合", formula: cMax0.formula || "", Mk: Math.max(0, e0.MkMax), Mq: Math.max(0, e0.MqMax), N: cMax0.N || 0 };
        }
        if (e0.Vmax > bestV.Vd) {
          var cV0 = e0.VmaxCombo || {};
          bestV = { Vd: e0.Vmax, Vsign: cV0.V || 0, x: st0.x, comboId: cV0.comboId || "U", comboName: cV0.comboName || "基本组合", formula: cV0.formula || "", N: cV0.N || 0 };
        }
      }
      outZones[di] = {
        key: df.key, name: df.name, rangeText: df.rangeText,
        xRange: [df.r0 * L_m, df.r1 * L_m], sampleCount: cnt,
        top: bestTop, bot: bestBot, shear: bestV
      };
    }
    return outZones;
  }

  function extractColZones(profile, L_m, b_mm, h_mm, fallbackS3) {
    if (profile && Array.isArray(profile._colZones) && profile._colZones.length === 3) {
      return profile._colZones;
    }
    var defs = [
      { key: "L", name: "柱底截面", rangeText: "[0, 0.25L]",    r0: 0,    r1: 0.25 },
      { key: "M", name: "柱中截面", rangeText: "[0.25L, 0.75L]", r0: 0.25, r1: 0.75 },
      { key: "R", name: "柱顶截面", rangeText: "[0.75L, L]",    r0: 0.75, r1: 1.0  }
    ];
    if (!profile || !profile.stations || !profile.stations.length) {
      var S3 = fallbackS3 || [{ N: 0, V: 0, M: 0 }, { N: 0, V: 0, M: 0 }, { N: 0, V: 0, M: 0 }];
      var xsDef = [0, L_m * 0.5, L_m];
      return defs.map(function (df, idx) {
        var s = S3[idx] || { N: 0, V: 0, M: 0 };
        var Nd = -(s.N || 0); // solver 受压为负 → 柱受压为正
        var Mx = Math.abs(s.Mz != null ? s.Mz : (s.M || 0));
        var My = Math.abs(s.My || 0);
        var Vx = Math.abs(s.Vy != null ? s.Vy : (s.V || 0));
        var Vy = Math.abs(s.Vz || 0);
        return {
          key: df.key, name: df.name, rangeText: df.rangeText,
          xRange: [df.r0 * L_m, df.r1 * L_m], sampleCount: 1,
          ctrl: { Nd: Nd, Mx: Mx, My: My, x: xsDef[idx], comboId: "U1", comboName: "当前内力", formula: "当前分析" },
          axialMax: { Nd: Math.max(0, Nd), Mx: Mx, My: My, x: xsDef[idx], comboId: "U1", comboName: "当前内力", formula: "当前分析" },
          shear: { Vx: Vx, Vy: Vy, V: Math.hypot(Vx, Vy), x: xsDef[idx], comboId: "U1", comboName: "当前内力", formula: "当前分析" }
        };
      });
    }

    var hm = Math.max(h_mm / 1000, 0.2), bm = Math.max(b_mm / 1000, 0.2);
    var allSt = profile.stations;
    var nAll = allSt.length;
    var outZones = new Array(3);
    for (var di = 0; di < 3; di++) {
      var df = defs[di];
      var bestCtrl = null, bestScore = -1;
      var bestAx = null, maxComp = -1e18;
      var bestV = null, maxV = -1;
      var cnt = 0;

      function considerStation(st) {
        var uArr = st.uls;
        if (!uArr && st.env) {
          // 兜底：若收到由梁压缩后的紧凑 profile（无 st.uls），回退到包络代表组合
          uArr = [];
          if (st.env.MmaxCombo) { uArr.push(st.env.MmaxCombo); }
          if (st.env.MminCombo) { uArr.push(st.env.MminCombo); }
          if (st.env.VmaxCombo) { uArr.push(st.env.VmaxCombo); }
        }
        if (!uArr || !uArr.length) { return; }
        for (var ui = 0; ui < uArr.length; ui++) {
          var v = uArr[ui];
          var Nd = -(v.N || 0); // 压为正
          var Mx = Math.abs(v.Mz != null ? v.Mz : (v.M || 0));
          var My = Math.abs(v.My || 0);
          var Vx = Math.abs(v.Vy != null ? v.Vy : (v.V || 0));
          var Vy = Math.abs(v.Vz || 0);
          var Vtot = Math.hypot(Vx, Vy);
          // 偏压综合最不利评分：等效弯矩 + 小轴压/受拉惩罚 + 大轴压贡献
          var score = Mx / hm + My / bm + (Nd < 0 ? Math.abs(Nd) * 1.2 : Nd * 0.12);
          if (score > bestScore) {
            bestScore = score;
            bestCtrl = { Nd: Nd, Mx: Mx, My: My, x: st.x, comboId: v.comboId, comboName: v.comboName, formula: v.formula };
          }
          if (Nd > maxComp) {
            maxComp = Nd;
            bestAx = { Nd: Nd, Mx: Mx, My: My, x: st.x, comboId: v.comboId, comboName: v.comboName, formula: v.formula };
          }
          if (Vtot > maxV) {
            maxV = Vtot;
            bestV = { Vx: Vx, Vy: Vy, V: Vtot, x: st.x, comboId: v.comboId, comboName: v.comboName, formula: v.formula };
          }
        }
      }

      for (var si = 0; si < nAll; si++) {
        var st = allSt[si];
        if (st.ratio < df.r0 - 1e-6 || st.ratio > df.r1 + 1e-6) { continue; }
        cnt++;
        considerStation(st);
      }
      if (cnt === 0) {
        cnt = 1;
        considerStation(allSt[0]);
      }

      if (!bestCtrl) { bestCtrl = { Nd: 0, Mx: 0, My: 0, x: df.r0 * L_m, comboId: "—", comboName: "无荷载", formula: "—" }; }
      if (!bestAx) { bestAx = bestCtrl; }
      if (!bestV) { bestV = { Vx: 0, Vy: 0, V: 0, x: df.r0 * L_m, comboId: "—", comboName: "无荷载", formula: "—" }; }

      var ulsCands = [];
      var seenU = {};
      function pushUC(tag, obj) {
        if (!obj) { return; }
        var k = (obj.comboId || "") + "@" + (obj.x != null ? obj.x.toFixed(3) : "0");
        if (seenU[k]) { seenU[k].tags.push(tag); return; }
        var cp = Object.assign({ Vx: 0, Vy: 0, V: 0, T: 0, tags: [tag] }, obj);
        seenU[k] = cp;
        ulsCands.push(cp);
      }
      pushUC("压弯最不利", bestCtrl);
      pushUC("最大轴压", bestAx);
      // 补充遍历 st.uls 捕获最小轴压、最大 Mx/My 与最大剪力同期完整内力
      if (allSt && allSt.length) {
        var stBot = allSt[0], stTop = allSt[allSt.length - 1];
        var bMinAx = null, bMaxMx = null, bMaxMy = null, bMaxVFull = null;
        for (var si2 = 0; si2 < nAll; si2++) {
          var st2 = allSt[si2];
          if (st2.ratio < df.r0 - 1e-6 || st2.ratio > df.r1 + 1e-6) { continue; }
          var ua2 = st2.uls;
          if (!ua2 || !ua2.length) { continue; }
          for (var ui2 = 0; ui2 < ua2.length; ui2++) {
            var v2 = ua2[ui2];
            var Nd2 = -(v2.N || 0), Mx2 = Math.abs(v2.Mz != null ? v2.Mz : (v2.M || 0)), My2 = Math.abs(v2.My || 0);
            var Vw2 = Math.abs(v2.Vy != null ? v2.Vy : (v2.V || 0)), Vf2 = Math.abs(v2.Vz || 0), Vt2 = Math.hypot(Vw2, Vf2);
            var T2 = Math.abs(v2.T || 0);
            var uBot = stBot.uls && stBot.uls[ui2], uTop = stTop.uls && stTop.uls[ui2];
            var candObj = {
              Nd: Nd2, Mx: Mx2, My: My2, Vx: Vf2, Vy: Vw2, V: Vt2, T: T2,
              M1x: uBot ? (uBot.Mz != null ? uBot.Mz : (uBot.M || 0)) : 0,
              M2x: uTop ? (uTop.Mz != null ? uTop.Mz : (uTop.M || 0)) : 0,
              M1y: uBot ? (uBot.My || 0) : 0,
              M2y: uTop ? (uTop.My || 0) : 0,
              x: st2.x, comboId: v2.comboId, comboName: v2.comboName, formula: v2.formula
            };
            if (!bMinAx || Nd2 < bMinAx.Nd) { bMinAx = candObj; }
            if (!bMaxMx || Mx2 > bMaxMx.Mx) { bMaxMx = candObj; }
            if (!bMaxMy || My2 > bMaxMy.My) { bMaxMy = candObj; }
            if (!bMaxVFull || Vt2 > bMaxVFull.V) { bMaxVFull = candObj; }
          }
        }
        pushUC("最小轴压/轴拉", bMinAx);
        pushUC("最大强轴弯矩", bMaxMx);
        pushUC("最大弱轴弯矩", bMaxMy);
        pushUC("最大剪力", bMaxVFull);
      }
      outZones[di] = {
        key: df.key, name: df.name, rangeText: df.rangeText,
        xRange: [df.r0 * L_m, df.r1 * L_m], sampleCount: cnt,
        ctrl: bestCtrl, axialMax: bestAx, shear: bestV,
        steelCandidates: ulsCands
      };
    }
    return outZones;
  }

  /* ---------------- 6B. YJK 对齐梁辅助：柱边削峰、T 形翼缘、一级强剪弱弯 ---------------- */

  /**
   * 计算梁端节点处相连竖向柱沿梁轴向的截面宽度 hc (mm)
   */
  function getSupportingColumnDepthMm(model, nodesMap, memSec, beamMem, nid) {
    if (!model || !model.members || !nodesMap || nid == null || !beamMem) { return 0; }
    var nA = nodesMap[beamMem.a], nB = nodesMap[beamMem.b];
    if (!nA || !nB) { return 0; }
    var hasZ = (model.nodes || []).some(function (nn) { return nn && nn.z != null && Math.abs(nn.z) > 1e-9; }) || (nA.z != null && Math.abs(nA.z) > 1e-9) || (nB.z != null && Math.abs(nB.z) > 1e-9);
    var bx = (nB.x || 0) - (nA.x || 0);
    var by = hasZ ? ((nB.y || 0) - (nA.y || 0)) : 0;
    var bl = Math.hypot(bx, by);
    if (bl < 1e-6) { return 0; }
    var ux = bx / bl, uy = by / bl;
    var maxHc = 0;
    var allM = model.members;
    for (var i = 0; i < allM.length; i++) {
      var cm = allM[i];
      if (!cm || cm.id === beamMem.id || cm.isWallEmbed) { continue; }
      if (cm.a !== nid && cm.b !== nid) { continue; }
      var cA = nodesMap[cm.a], cB = nodesMap[cm.b];
      if (!cA || !cB) { continue; }
      var czA = hasZ ? (cA.z || 0) : (cA.y || 0);
      var czB = hasZ ? (cB.z || 0) : (cB.y || 0);
      var cHor = Math.hypot((cB.x || 0) - (cA.x || 0), hasZ ? ((cB.y || 0) - (cA.y || 0)) : 0);
      var cVer = Math.abs(czB - czA);
      if (cVer < cHor * 1.2 || cVer < 0.5) { continue; }
      var cSec = (memSec && memSec[cm.id]) || null;
      if (!cSec) { continue; }
      var hc = 0;
      if (cSec.type === "circle" && cSec.d > 0) {
        hc = cSec.d * 1000;
      } else {
        var cw = (cSec.b || cSec.w || 0.4) * 1000;
        var ch = (cSec.h || cSec.d || 0.4) * 1000;
        // 矩形柱局部 h 沿 X 还是 Y：默认按投影近似（正方形无差异；矩形取 |ux|*ch + |uy|*cw 轴向保守下限）
        hc = Math.abs(ux) * ch + Math.abs(uy) * cw;
        if (Math.abs(ch - cw) > 1 && Math.abs(ux) > 0.7) { hc = ch; }
        else if (Math.abs(ch - cw) > 1 && Math.abs(uy) > 0.7) { hc = cw; }
      }
      if (hc > maxHc) { maxHc = hc; }
    }
    return maxHc;
  }

  /**
   * GB 50010 §6.2.10：计算现浇楼盖跨中 T 形截面梁有效翼缘宽度 bf' (mm)
   */
  function calcBeamEffectiveFlange(L_m, b_mm, h_mm, hf_mm, isEdgeBeam) {
    if (!(hf_mm > 0) || !(L_m > 0.2)) { return { bf: b_mm, hf: 0, active: false, isEdgeBeam: !!isEdgeBeam }; }
    var lmm = L_m * 1000;
    var cap = isEdgeBeam ? Math.min(lmm / 6, b_mm + 6 * hf_mm) : Math.min(lmm / 3, b_mm + 12 * hf_mm);
    var bf = Math.max(b_mm, cap);
    return { bf: Math.round(bf), hf: Number(hf_mm), active: bf > b_mm + 1, isEdgeBeam: !!isEdgeBeam };
  }

  /**
   * 根据模型水平楼板自动探测梁翼缘板厚 hf 与是否边梁（单侧有板=边梁，双侧有板=中梁）
   */
  function detectBeamFlangeFromModel(model, nodesMap, areaSec, beamMem, L_m, b_mm, h_mm, opts) {
    if (opts && opts.enableTBeam === false) { return { bf: b_mm, hf: 0, active: false, isEdgeBeam: false }; }
    if (opts && opts.tBeamFlangeThick > 0) {
      return calcBeamEffectiveFlange(L_m, b_mm, h_mm, Number(opts.tBeamFlangeThick), !!opts.tBeamIsEdge);
    }
    if (model && Array.isArray(model.areas) && model.areas.length && beamMem && nodesMap) {
      var nA = nodesMap[beamMem.a], nB = nodesMap[beamMem.b];
      if (nA && nB) {
        var hasZ = (nA.z != null || nB.z != null);
        var zBeam = hasZ ? 0.5 * ((nA.z || 0) + (nB.z || 0)) : 0.5 * ((nA.y || 0) + (nB.y || 0));
        var mx = 0.5 * ((nA.x || 0) + (nB.x || 0));
        var my = hasZ ? 0.5 * ((nA.y || 0) + (nB.y || 0)) : 0;
        var dx = (nB.x || 0) - (nA.x || 0), dy = hasZ ? ((nB.y || 0) - (nA.y || 0)) : 0;
        var bl = Math.hypot(dx, dy);
        if (bl > 0.2) {
          var nx = -dy / bl, ny = dx / bl;
          var posSide = false, negSide = false, hfFound = 0;
          for (var ai = 0; ai < model.areas.length; ai++) {
            var a = model.areas[ai];
            if (!a || !a.nodes || a.nodes.length < 3) { continue; }
            var pts = a.nodes.map(function (id) { return nodesMap[id]; }).filter(Boolean);
            if (pts.length < 3) { continue; }
            var zs = pts.map(function (p) { return hasZ ? (p.z || 0) : (p.y || 0); });
            var dz = Math.max.apply(null, zs) - Math.min.apply(null, zs);
            if (dz > 0.15) { continue; }
            var zS = zs.reduce(function (s, v) { return s + v; }, 0) / zs.length;
            if (Math.abs(zS - zBeam) > 0.35) { continue; }
            var xs = pts.map(function (p) { return p.x || 0; });
            var ys = pts.map(function (p) { return hasZ ? (p.y || 0) : 0; });
            var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
            var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
            var cxS = 0.5 * (minX + maxX), cyS = 0.5 * (minY + maxY);
            // 判别楼板包围盒是否贴近梁中点且在法向两侧
            var tolB = 0.5;
            if (mx >= minX - tolB && mx <= maxX + tolB && my >= minY - tolB && my <= maxY + tolB) {
              var sDot = (cxS - mx) * nx + (cyS - my) * ny;
              if (sDot > 0.2) { posSide = true; }
              else if (sDot < -0.2) { negSide = true; }
              else { posSide = true; }
              var tM = ((areaSec && areaSec[a.id] && areaSec[a.id].t) || a.t || 0.12);
              hfFound = Math.max(hfFound, Number(tM) * 1000);
            }
          }
          if (hfFound > 0 && (posSide || negSide)) {
            return calcBeamEffectiveFlange(L_m, b_mm, h_mm, hfFound, !(posSide && negSide));
          }
        }
      }
    }
    return { bf: b_mm, hf: 0, active: false, isEdgeBeam: false };
  }

  /* ---------------- 7. 单根杆件总设计入口 ---------------- */

  /**
   * 完整单杆件设计（兼容旧参数签名 + 新版 opts）
   * opts 可选：{
   *   nodesMap, manualKind, profile, elasticDeflK_mm,
   *   envId, seismicId, l0Factor, overrides (梁三截面/柱纵筋微调)
   * }
   */
  function designMember(mid, kindOrRaw, L, sec, matLabel, rebar, f, codeConc, codeSteel, secs, opts) {
    opts = opts || {};
    var mObj = opts.member || { id: mid, type: kindOrRaw };
    var cls = classifyMember(mObj, opts.nodesMap, opts.manualKind);
    var kind = cls.kind;
    var matObj = opts.matObj || (opts.memMat && opts.memMat[mid]) || null;
    var isC = isConcrete(matLabel, matObj), isS = isSteel(matLabel, matObj);
    var grade = (rebar && rebar.grade) || "HRB400";
    var rbBase = rebarOf(grade);
    var rb = {
      name: rbBase.name, tag: rbBase.tag, Es: rbBase.Es, nu: rbBase.nu,
      fyk: (rebar && rebar.fyk > 0) ? rebar.fyk : rbBase.fyk,
      fy:  (rebar && rebar.fd > 0) ? rebar.fd : rbBase.fy,
      fyp: (rebar && rebar.fd > 0) ? Math.min(rebar.fd, rbBase.fyp) : rbBase.fyp
    };
    var envBase = envOf(opts.envId || "1");
    var env = {
      id: envBase.id, label: envBase.label,
      cBeam: (opts.beamCover != null && opts.beamCover >= 15) ? Number(opts.beamCover) : envBase.cBeam,
      cCol: (opts.colCover != null && opts.colCover >= 15) ? Number(opts.colCover) : envBase.cCol,
      cSlab: envBase.cSlab,
      wLim: (opts.crackLim != null && opts.crackLim > 0) ? Number(opts.crackLim) : envBase.wLim
    };
    var seismic = seismicOf(opts.seismicId || "none");
    var profile = opts.profile || null;
    var ov = opts.overrides || {};

    // 旧 S3 兜底
    function effM(s) { return Math.max(Math.abs(s.M || 0), Math.abs(s.My || 0), Math.abs(s.Mz || 0)); }
    var S3raw = (secs && secs.length === 3) ? secs : [f || { N: 0, V: 0, M: 0 }, f || { N: 0, V: 0, M: 0 }, f || { N: 0, V: 0, M: 0 }];

    /* ========== A. 钢构件三区段设计（区分钢柱双向压弯与钢梁受弯，支持 H / box / pipe） ========== */
    var isSteelSec = !!(sec && (sec.type === "I" || sec.type === "box" || sec.type === "pipe"));
    if (isS || isSteelSec) {
      var effSteelMat = isS ? matLabel : "Q355";
      var matAutoSteelNote = (!isS && isSteelSec) ? ("（原材料 " + matLabel + " 为非钢材，已按 Q355 钢构件验算，建议将材料改为 Q355/Q345）") : "";
      var A = sectionA(sec), W = steelW(sec);
      var fdes = steelF(effSteelMat, codeSteel, matObj);
      var gradeS = steelGradeFromLabel(effSteelMat);
      var tbSec = steelSecToToolbox(sec);
      var steelEng = getSteelEngine();
      var isSteelCol = (kind === "col" || kind === "brace");

      if (isSteelCol) {
        var whSC = rectWH(sec) || { b: 0.3, h: 0.3 };
        var bSC = (whSC.b || 0.3) * 1000, hSC = (whSC.h || 0.3) * 1000;
        var colZonesSC = extractColZones(profile, L, bSC, hSC, S3raw);
        var useFullEffLen = (kind === "col") ||
          (opts.inPlaneMethod === "buckling" || opts.inPlaneMethod === "second_order_elastic" || opts.inPlaneMethod === "direct_elastic" || opts.outPlaneMethod === "buckling_3d");
        var effLen = useFullEffLen
          ? computeSteelFrameEffectiveLength(mObj, opts.model, opts.nodesMap, opts.memMat, opts.memSec, {
              swayMode: opts.steelSwayMode || "sway",
              inPlaneMethod: opts.inPlaneMethod || "gb51022_a08",
              outPlaneMethod: opts.outPlaneMethod || "brace_spacing",
              a08Res: opts.a08Res || null,
              bucklingRes: opts.bucklingRes || null,
              axialMap: opts.axialMap || null,
              memReleases: opts.memReleases || null,
              secondOrderMeta: opts.secondOrderMeta || null
            }, ov, opts.effLenCtx)
          : {
              swayMode: "nonsway", swayLabel: "斜撑/拉压杆（取 μ=1.00）", manual: false, mechanism: false,
              K1x: null, K2x: null, K1y: null, K2y: null, muX: 1.0, muY: 1.0, l0x: L, l0y: L,
              note: "斜撑构件按两端铰接取 l0x=l0y=L"
            };
        var damE0OvSC = (opts.secondOrderMeta && opts.secondOrderMeta.e0RatioOverride > 0) ? Number(opts.secondOrderMeta.e0RatioOverride) : undefined;
        var lamLimSC = steelColSlenderLim(opts.seismicId || "none", gradeS);
        if (codeSteel === "GB51022-2015" && (!opts.seismicId || opts.seismicId === "none")) {
          lamLimSC = Math.max(lamLimSC, 180);
        }
        var isSwayCol = (effLen.swayMode === "sway");
        var isTapSC = isTaperedSec(sec);
        var tanAlphaSC = isTapSC ? (Math.abs((Number(sec.hEnd) || sec.h) - sec.h) / Math.max(0.1, L)) : 0;
        // PKPM / GB 51022-2015 §7.1.5：楔形变截面柱长细比与整体稳定按大端截面整柱唯一验算；强度按三区段各自截面取最大
        var secMaxSC = isTapSC ? ((Number(sec.hEnd) > Number(sec.h)) ? sectionAtT(sec, 1) : sectionAtT(sec, 0)) : sec;
        var tbSecMaxSC = isTapSC ? (steelSecToToolbox(secMaxSC) || tbSec) : tbSec;
        var tMaxSC = isTapSC ? ((Number(sec.hEnd) > Number(sec.h)) ? 1 : 0) : 0.5;
        var useDirectSC = !!effLen.skipInPlanePhi;
        var allCandsSC = [];

        function calcBetaM(M1, M2, isSwayFlag) {
          if (isSwayFlag) { return 1.0; }
          var a1 = Math.abs(M1 || 0), a2 = Math.abs(M2 || 0);
          var maxM = Math.max(a1, a2);
          if (maxM < 1e-6) { return 1.0; }
          // 单曲率同号为正，双曲率反弯为负；|M2| <= |M1|
          var ratioM = (a1 >= a2) ? ((M2 || 0) / (M1 || 1)) : ((M1 || 0) / (M2 || 1));
          return Math.max(0.4, Math.min(1.0, 0.65 + 0.35 * ratioM));
        }

        // 先计算整柱唯一长细比（大端截面 secMaxSC + effLen.l0x / l0y）
        var memberSlendResSC = null;
        if (steelEng && tbSecMaxSC) {
          try {
            memberSlendResSC = steelEng.calcSteel(Object.assign({
              code: codeSteel, grade: gradeS,
              L: L, l0x: effLen.l0x, l0y: effLen.l0y,
              N: 0, Mx: 0, My: 0, Vy: 0, Vx: 0, T: 0,
              lamLim: lamLimSC,
              directAnalysis: useDirectSC,
              hasLateralSupport: (ov.hasLateralSupport === true || (mObj && mObj.hasLateralSupport === true))
            }, tbSecMaxSC));
          } catch (e) {}
        }
        var memberSlendSC = (memberSlendResSC && memberSlendResSC.slender) || null;

        var zonesSC = colZonesSC.map(function (zi) {
          var cands = (zi.steelCandidates && zi.steelCandidates.length) ? zi.steelCandidates : [
            Object.assign({ Vx: 0, Vy: 0, V: 0, T: 0, tags: ["压弯最不利"] }, zi.ctrl || { Nd: 0, Mx: 0, My: 0, x: 0, comboId: "U1", comboName: "当前内力", formula: "—" }),
            Object.assign({ Vx: 0, Vy: 0, V: 0, T: 0, tags: ["最大轴压"] }, zi.axialMax || zi.ctrl || { Nd: 0, Mx: 0, My: 0, x: 0, comboId: "U1", comboName: "当前内力", formula: "—" })
          ];
          var bestRes = null, bestCand = null, bestEta = -1;
          var bestBetaMx = 1.0, bestBetaMy = 1.0;
          var bestSecSC = sec;
          var candSummary = [];

          for (var ci = 0; ci < cands.length; ci++) {
            var cd = cands[ci];
            allCandsSC.push({ zi: zi, cd: cd });
            var NdC = cd.Nd || 0; // 压+ 拉-
            var MxC = Math.abs(cd.Mx || 0), MyC = Math.abs(cd.My || 0);
            var tCand = (isTapSC && L > 1e-6) ? clamp((cd.x != null ? cd.x : 0.5 * (zi.xRange[0] + zi.xRange[1])) / L, 0, 1) : 0.5;
            var secUseSC = isTapSC ? sectionAtT(sec, tCand) : sec;
            var tbSecSC = isTapSC ? (steelSecToToolbox(secUseSC) || tbSec) : tbSec;
            var VyRawC = Math.abs(cd.Vy != null ? cd.Vy : (zi.shear ? (zi.shear.Vweb != null ? zi.shear.Vweb : zi.shear.Vx || 0) : 0));
            // 变截面腹板抗剪修正（GB 51022 §7.1.2 楔形构件翼缘倾角剪力修正近似）
            var VyC = isTapSC ? Math.abs(VyRawC + (MxC / Math.max(secUseSC.h || 0.4, 0.05)) * tanAlphaSC * 0.5) : VyRawC;
            var VxC = Math.abs(cd.Vx != null ? cd.Vx : (zi.shear ? (zi.shear.Vflg != null ? zi.shear.Vflg : zi.shear.Vy || 0) : 0));
            var TC  = Math.abs(cd.T || 0);
            var bMx = calcBetaM(cd.M1x, cd.M2x, isSwayCol);
            var bMy = calcBetaM(cd.M1y, cd.M2y, isSwayCol);
            var tbC = null, etaC = 0;

            if (steelEng && tbSecSC) {
              try {
                // 区段按当前站位截面 h(x) 验算强度与局稳；整体稳定与长细比在循环外按大端截面整柱唯一验算（directAnalysis 保留 §5.5.7 逐截面承载力）
                tbC = steelEng.calcSteel(Object.assign({
                  code: codeSteel, grade: gradeS,
                  L: L, l0x: effLen.l0x, l0y: effLen.l0y,
                  N: NdC, Mx: MxC, My: MyC, Vy: VyC, Vx: VxC, T: TC,
                  betaMx: bMx, betaMy: bMy, lamLim: lamLimSC,
                  directAnalysis: useDirectSC,
                  e0RatioX: damE0OvSC, e0RatioY: damE0OvSC,
                  hasLateralSupport: (ov.hasLateralSupport === true || (mObj && mObj.hasLateralSupport === true))
                }, tbSecSC));
                if (tbC && tbC.strength && isFinite(tbC.strength.etaMax)) {
                  etaC = useDirectSC ? tbC.etaMax : tbC.strength.etaMax;
                }
              } catch (e) {}
            } else {
              var sN = Math.abs(NdC) * 1000 / Math.max(A, 1e-9) / 1e6;
              var sM = Math.hypot(MxC, MyC) * 1000 / Math.max(W, 1e-9) / 1e6;
              var tV = Math.hypot(VxC, VyC) * 1000 / Math.max(A * 0.6, 1e-9) / 1e6;
              etaC = Math.max((sN + sM) / fdes, tV / (fdes * 0.58));
            }
            candSummary.push({
              tags: (cd.tags || []).join("/"),
              comboId: cd.comboId || "U", comboName: cd.comboName || "基本组合", formula: cd.formula || "",
              N: NdC, Mx: MxC, My: MyC, Vx: VxC, Vy: VyC, T: TC, betaMx: bMx, betaMy: bMy, eta: etaC
            });
            if (etaC > bestEta || !bestCand) {
              bestEta = etaC; bestCand = cd; bestRes = tbC; bestBetaMx = bMx; bestBetaMy = bMy; bestSecSC = secUseSC;
            }
          }

          var Nctrl = bestCand.Nd || 0; // 压+ 拉-
          var MxCtrl = Math.abs(bestCand.Mx || 0), MyCtrl = Math.abs(bestCand.My || 0);
          var VyCtrl = Math.abs(bestCand.Vy != null ? bestCand.Vy : (zi.shear ? (zi.shear.Vweb != null ? zi.shear.Vweb : zi.shear.Vx || 0) : 0));
          var VxCtrl = Math.abs(bestCand.Vx != null ? bestCand.Vx : (zi.shear ? (zi.shear.Vflg != null ? zi.shear.Vflg : zi.shear.Vy || 0) : 0));
          var Vctrl = Math.hypot(VxCtrl, VyCtrl);
          var Tctrl = Math.abs(bestCand.T || 0);
          var sigmaN = bestRes ? bestRes.strength.sigN : (Math.abs(Nctrl) * 1000 / Math.max(A, 1e-9) / 1e6);
          var sigmaM = bestRes ? (bestRes.strength.sigMx + bestRes.strength.sigMy) : (Math.hypot(MxCtrl, MyCtrl) * 1000 / Math.max(W, 1e-9) / 1e6);
          var sigma  = bestRes ? bestRes.strength.sigTotal : (sigmaN + sigmaM);
          var tau    = bestRes ? bestRes.strength.tauMax : (Vctrl * 1000 / Math.max(A * 0.6, 1e-9) / 1e6);
          var fvUse  = bestRes ? bestRes.strength.fvEff : (fdes * 0.58);
          var etaNrm = bestRes ? bestRes.strength.etaNormal : (sigma / fdes);
          var etaShr = bestRes ? bestRes.strength.etaShear : (tau / fvUse);
          var etaStrZ = (bestRes && bestRes.strength && isFinite(bestRes.strength.etaMax)) ? bestRes.strength.etaMax : Math.max(etaNrm, etaShr);
          var locOkZ = !(bestRes && bestRes.local && bestRes.local.localOk === false);
          var zoneStrOk = (etaStrZ <= 1.0 + 1e-6) && locOkZ;
          var zoneOk = useDirectSC ? (bestRes ? (!!bestRes.ok && !(memberSlendSC && !memberSlendSC.ok) && !effLen.mechanism) : zoneStrOk) : zoneStrOk;

          return {
            key: zi.key, name: zi.name, rangeText: zi.rangeText,
            xRange: zi.xRange, sampleCount: zi.sampleCount,
            secH: bestSecSC ? Number(bestSecSC.h) : Number(sec.h),
            secB: bestSecSC ? Number(bestSecSC.b) : Number(sec.b),
            isTap: isTapSC, tanAlpha: tanAlphaSC,
            VyRaw: Math.abs(bestCand.Vy != null ? bestCand.Vy : (zi.shear ? (zi.shear.Vweb != null ? zi.shear.Vweb : zi.shear.Vx || 0) : 0)),
            M1x: bestCand.M1x, M2x: bestCand.M2x, M1y: bestCand.M1y, M2y: bestCand.M2y,
            N: Nctrl, M: Math.max(MxCtrl, MyCtrl), Mx: MxCtrl, My: MyCtrl,
            V: Vctrl, Vx: VxCtrl, Vy: VyCtrl, T: Tctrl,
            betaMx: bestBetaMx, betaMy: bestBetaMy,
            xM: bestCand.x, comboId: bestCand.comboId || "U", comboM: bestCand.comboName || "基本组合", formulaM: bestCand.formula || "",
            xV: zi.shear ? zi.shear.x : bestCand.x, comboV: zi.shear ? zi.shear.comboName : (bestCand.comboName || "基本组合"),
            sigmaN: sigmaN, sigmaM: sigmaM, sigma: sigma, tau: tau, fv: fvUse,
            etaNormal: etaNrm, etaShear: etaShr, etaStrength: etaStrZ, ratio: bestEta,
            localOk: locOkZ,
            candidates: candSummary,
            tbRes: bestRes, ok: zoneOk
          };
        });

        // 整柱唯一整体稳定验算（PKPM / GB 51022-2015 §7.1.5：按大端截面 secMaxSC 统一计算 φx/φy/φb，对全柱候选组合包络取控制）
        var memberStabSC = null, memberStabMetaSC = null, memberStabCandSummary = [];
        if (steelEng && tbSecMaxSC && !useDirectSC) {
          var bestStabVal = -1;
          for (var aiS = 0; aiS < allCandsSC.length; aiS++) {
            var acS = allCandsSC[aiS], cdS = acS.cd, ziS = acS.zi;
            var NdS = cdS.Nd || 0, MxS = Math.abs(cdS.Mx || 0), MyS = Math.abs(cdS.My || 0);
            var VyRawS = Math.abs(cdS.Vy != null ? cdS.Vy : (ziS.shear ? (ziS.shear.Vweb != null ? ziS.shear.Vweb : ziS.shear.Vx || 0) : 0));
            var VyS = isTapSC ? Math.abs(VyRawS + (MxS / Math.max(secMaxSC.h || 0.4, 0.05)) * tanAlphaSC * 0.5) : VyRawS;
            var VxS = Math.abs(cdS.Vx != null ? cdS.Vx : (ziS.shear ? (ziS.shear.Vflg != null ? ziS.shear.Vflg : ziS.shear.Vy || 0) : 0));
            var TS = Math.abs(cdS.T || 0);
            var bMxS = calcBetaM(cdS.M1x, cdS.M2x, isSwayCol);
            var bMyS = calcBetaM(cdS.M1y, cdS.M2y, isSwayCol);
            try {
              var tbS = steelEng.calcSteel(Object.assign({
                code: codeSteel, grade: gradeS,
                L: L, l0x: effLen.l0x, l0y: effLen.l0y,
                N: NdS, Mx: MxS, My: MyS, Vy: VyS, Vx: VxS, T: TS,
                betaMx: bMxS, betaMy: bMyS, lamLim: lamLimSC,
                directAnalysis: false,
                hasLateralSupport: (ov.hasLateralSupport === true || (mObj && mObj.hasLateralSupport === true))
              }, tbSecMaxSC));
              if (tbS && tbS.stability) {
                var eSt = tbS.stability.etaMax;
                memberStabCandSummary.push({
                  zoneName: ziS.name, tags: (cdS.tags || []).join("/"),
                  comboId: cdS.comboId || "U", comboName: cdS.comboName || "基本组合",
                  N: NdS, Mx: MxS, My: MyS, betaMx: bMxS, betaMy: bMyS,
                  etaIn: tbS.stability.etaIn, etaOut: tbS.stability.etaOut, eta: eSt
                });
                if (eSt > bestStabVal || !memberStabSC) {
                  bestStabVal = eSt;
                  memberStabSC = tbS;
                  memberStabMetaSC = {
                    zoneName: ziS.name, x: cdS.x,
                    comboId: cdS.comboId || "U", comboName: cdS.comboName || "基本组合",
                    N: NdS, Mx: MxS, My: MyS, betaMx: bMxS, betaMy: bMyS,
                    M1x: cdS.M1x, M2x: cdS.M2x, M1y: cdS.M1y, M2y: cdS.M2y, isSway: isSwayCol,
                    secH: Number(secMaxSC.h), secB: Number(secMaxSC.b), isLargeEnd: isTapSC, tRef: tMaxSC
                  };
                }
              }
            } catch (e) {}
          }
          // 同步更新各区段 tbRes.slender 与非直接分析法的稳定引用，避免外部旧代码读到小端误判
          if (memberStabSC) {
            zonesSC.forEach(function (z) {
              if (z.tbRes) {
                z.tbRes.slender = memberStabSC.slender;
                z.tbRes.stability = memberStabSC.stability;
                z.tbRes.lengths = memberStabSC.lengths;
              }
            });
          }
        } else if (useDirectSC) {
          var worstDirectSC = zonesSC.reduce(function (a, b2) { return b2.ratio > a.ratio ? b2 : a; }, zonesSC[0]);
          memberStabSC = worstDirectSC ? worstDirectSC.tbRes : null;
          if (worstDirectSC) {
            memberStabMetaSC = {
              zoneName: worstDirectSC.name, x: worstDirectSC.xM,
              comboId: worstDirectSC.comboId || "U", comboName: worstDirectSC.comboM || "基本组合",
              N: worstDirectSC.N, Mx: worstDirectSC.Mx, My: worstDirectSC.My,
              betaMx: worstDirectSC.betaMx, betaMy: worstDirectSC.betaMy,
              secH: worstDirectSC.secH, secB: worstDirectSC.secB, isLargeEnd: false
            };
          }
          if (memberSlendSC) {
            zonesSC.forEach(function (z) {
              if (z.tbRes) { z.tbRes.slender = memberSlendSC; }
            });
          }
        }

        var ratios3SC = zonesSC.map(function (z) { return z.etaStrength != null ? z.etaStrength : z.ratio; });
        var etaStrSC = ratios3SC.reduce(function (mx, v) { return Math.max(mx, v || 0); }, 0);
        var etaStabInSC = (memberStabSC && memberStabSC.stability && isFinite(memberStabSC.stability.etaIn))
          ? memberStabSC.stability.etaIn
          : zonesSC.reduce(function (mx, z) { return Math.max(mx, (z.tbRes && z.tbRes.stability && isFinite(z.tbRes.stability.etaIn)) ? z.tbRes.stability.etaIn : z.ratio); }, 0);
        var etaStabOutSC = (memberStabSC && memberStabSC.stability && isFinite(memberStabSC.stability.etaOut))
          ? memberStabSC.stability.etaOut
          : zonesSC.reduce(function (mx, z) { return Math.max(mx, (z.tbRes && z.tbRes.stability && isFinite(z.tbRes.stability.etaOut)) ? z.tbRes.stability.etaOut : z.ratio); }, 0);
        var etaStabSC = Math.max(etaStabInSC, etaStabOutSC);
        var stabRatios3SC = [etaStabSC, etaStabSC, etaStabSC];
        var worstSC = zonesSC.reduce(function (a, b2) { return b2.ratio > a.ratio ? b2 : a; }, zonesSC[0]);
        var slSC = memberSlendSC || (memberStabSC && memberStabSC.slender) || (worstSC.tbRes && worstSC.tbRes.slender) || null;
        var locOkSC = zonesSC.every(function (z) { return z.localOk !== false; });
        var lamOkSC = slSC ? (slSC.ok !== false) : true;
        var stabOkSC = (etaStabInSC <= 1.0 + 1e-6) && (etaStabOutSC <= 1.0 + 1e-6);
        var strOkSC = etaStrSC <= 1.0 + 1e-6;
        var overallRatioSC = Math.max(etaStrSC, etaStabSC);
        var okSC = strOkSC && stabOkSC && lamOkSC && locOkSC && !effLen.mechanism;
        return {
          mid: mid, type: "steel", mat: effSteelMat, rawMat: matLabel, kind: kind, cls: cls, L: L,
          sec: sec, secMax: secMaxSC, codeConc: codeConc, codeSteel: codeSteel, seismic: seismic,
          effLen: effLen, lamLim: lamLimSC,
          ctrl: { N: worstSC.N, V: worstSC.V, M: worstSC.M, Mx: worstSC.Mx, My: worstSC.My, Vx: worstSC.Vx, Vy: worstSC.Vy, T: worstSC.T },
          zones: zonesSC, profile: compactProfile(profile, "col", colZonesSC),
          secs: zonesSC.map(function (z) { return { x: z.name, N: z.N, V: z.V, M: z.M, Mx: z.Mx, My: z.My, sigma: z.sigma, ratio: z.ratio }; }),
          ratios3: ratios3SC, yjkEta: yjkEta(ratios3SC),
          stabRatios3: stabRatios3SC, yjkStabEta: etaStabSC.toFixed(2),
          memberStabRes: memberStabSC, memberStabMeta: memberStabMetaSC, memberStabCands: memberStabCandSummary,
          memberSlendRes: memberSlendResSC,
          etaStab: etaStabSC, etaStabIn: etaStabInSC, etaStabOut: etaStabOutSC, etaStrength: etaStrSC,
          slender: slSC ? { lamX: slSC.lamX, lamY: slSC.lamY, lamYZ: slSC.lamYZ != null ? slSC.lamYZ : slSC.lamY, lamMax: slSC.lamMax, lamLim: slSC.lamLim, ok: slSC.ok } : null,
          strengthOk: strOkSC, stabOk: stabOkSC, localOk: locOkSC,
          stress: worstSC.sigma, allow: (worstSC.tbRes && worstSC.tbRes.mat) ? worstSC.tbRes.mat.f : fdes,
          ratio: overallRatioSC,
          asCalc: 0, asMin: 0, asTheory: 0, asReal: null,
          defl: 0, deflAllow: L / 250 * 1000, crack: 0, crackAllow: 0.3,
          ok: okSC, margin: 1 - overallRatioSC,
          note: (effLen.skipInPlanePhi
            ? ("钢柱直接分析法（PKPM 不细分）强=" + etaStrSC.toFixed(2) + " 稳=" + etaStabInSC.toFixed(2) + "/" + etaStabOutSC.toFixed(2) + "（表5.2.2缺陷+P-δ，§5.5.7 免μ/φx/φy，l0y=" + effLen.l0y.toFixed(2) + "m）")
            : ("钢柱（GB 51022 大端整柱稳定与长细比 + 三区段强度包络）强=" + etaStrSC.toFixed(2) + " 稳=" + etaStabInSC.toFixed(2) + "/" + etaStabOutSC.toFixed(2) + (slSC ? (" λ=" + Math.round(slSC.lamX) + "/" + Math.round(slSC.lamYZ != null ? slSC.lamYZ : slSC.lamY)) : "") + "（μx=" + effLen.muX.toFixed(2) + ", μy=" + effLen.muY.toFixed(2) + "）")) + matAutoSteelNote
        };
      }

      // 钢梁/门刚斜梁三区段设计（同步支持 H / 变截面 H / box / pipe + 隅撑间距 l1Top/l1Bot）
      var isTapSB = isTaperedSec(sec);
      var tanAlphaSB = isTapSB ? (Math.abs((Number(sec.hEnd) || sec.h) - sec.h) / Math.max(0.1, L)) : 0;
      var l1TopSB = (ov.l1Top > 0 ? Number(ov.l1Top) : (mObj && mObj.l1Top > 0 ? Number(mObj.l1Top) : (ov.outPlaneLen > 0 ? Number(ov.outPlaneLen) : (mObj && mObj.outPlaneLen > 0 ? Number(mObj.outPlaneLen) : L))));
      var l1BotSB = (ov.l1Bot > 0 ? Number(ov.l1Bot) : (mObj && mObj.l1Bot > 0 ? Number(mObj.l1Bot) : (ov.outPlaneLen > 0 ? Number(ov.outPlaneLen) : (mObj && mObj.outPlaneLen > 0 ? Number(mObj.outPlaneLen) : L))));
      var lamLimSB = codeSteel === "GB51022-2015" ? 180 : 150;
      var steelZonesIn = extractBeamZones(profile, L, S3raw);
      var zonesS = steelZonesIn.map(function (zi) {
        var isNegGov = zi.top.Md >= zi.bot.Md; // top 受拉(负弯矩) => 下翼缘受压(风吸/支座) -> 用 l1Bot；否则上翼缘受压 -> 用 l1Top
        var Mabs = Math.max(zi.top.Md, zi.bot.Md);
        var Msrc = isNegGov ? zi.top : zi.bot;
        var l0yBeam = Math.min(L, isNegGov ? l1BotSB : l1TopSB);
        var tZ = (isTapSB && L > 1e-6) ? clamp((Msrc.x != null ? Msrc.x : 0.5 * (zi.xRange[0] + zi.xRange[1])) / L, 0, 1) : 0.5;
        var secUseSB = isTapSB ? sectionAtT(sec, tZ) : sec;
        var tbSecSB = isTapSB ? (steelSecToToolbox(secUseSB) || tbSec) : tbSec;
        var AuseSB = isTapSB ? sectionA(secUseSB) : A;
        var WuseSB = isTapSB ? steelW(secUseSB) : W;
        var NdBeam = -(Msrc.N || 0); // solver 拉+压- → steel_toolbox 压+拉-
        var Nabs = Math.abs(NdBeam);
        var VrawB = Math.abs(zi.shear.Vd || 0);
        var Vabs = isTapSB ? Math.abs(VrawB + (Mabs / Math.max(secUseSB.h || 0.4, 0.05)) * tanAlphaSB * 0.5) : VrawB;
        var sigmaN = Nabs * 1000 / Math.max(AuseSB, 1e-9) / 1e6;
        var sigmaM = Mabs * 1000 / Math.max(WuseSB, 1e-9) / 1e6;
        var sigma = sigmaN + sigmaM;
        var tau = Vabs * 1000 / Math.max(AuseSB * 0.6, 1e-9) / 1e6;
        var fv = fdes * 0.58;
        var etaNormal = sigma / fdes;
        var etaShear = tau / fv;
        var eta = Math.max(etaNormal, etaShear);
        var tbRes = null;
        if (steelEng && tbSecSB) {
          try {
            var damE0OvB = (opts.secondOrderMeta && opts.secondOrderMeta.e0RatioOverride > 0) ? Number(opts.secondOrderMeta.e0RatioOverride) : undefined;
            tbRes = steelEng.calcSteel(Object.assign({
              code: codeSteel, grade: gradeS,
              L: L, l0x: L, l0y: l0yBeam, lamLim: lamLimSB,
              N: NdBeam, Mx: Mabs, My: 0, Vy: Vabs, Vx: 0,
              T: Math.abs((zi && zi.ctrl && zi.ctrl.T) || 0),
              isBeam: true,
              directAnalysis: (opts.inPlaneMethod === "direct_elastic"),
              e0RatioX: damE0OvB, e0RatioY: damE0OvB,
              hasLateralSupport: (ov.hasLateralSupport === true || (mObj && mObj.hasLateralSupport === true) || !!(opts.overallCfg && opts.overallCfg.beamSlabRestraint === true))
            }, tbSecSB));
            if (tbRes && isFinite(tbRes.etaMax)) {
              eta = tbRes.etaMax;
              sigmaN = tbRes.strength.sigN;
              sigmaM = tbRes.strength.sigMx + tbRes.strength.sigMy;
              sigma = tbRes.strength.sigTotal;
              tau = tbRes.strength.tauMax;
              fv = tbRes.strength.fvEff;
              etaNormal = tbRes.strength.etaNormal;
              etaShear = tbRes.strength.etaShear;
            }
          } catch (e) {}
        }
        return {
          key: zi.key, name: zi.name, rangeText: zi.rangeText,
          xRange: zi.xRange, sampleCount: zi.sampleCount,
          secH: Number(secUseSB.h), secB: Number(secUseSB.b),
          isTap: isTapSB, tanAlpha: tanAlphaSB, VyRaw: VrawB,
          N: NdBeam, M: Mabs, Mx: Mabs, My: 0, V: Vabs, Vy: Vabs, Vx: 0,
          xM: Msrc.x, comboM: Msrc.comboName, formulaM: Msrc.formula,
          xV: zi.shear.x, comboV: zi.shear.comboName,
          l0y: l0yBeam,
          sigmaN: sigmaN, sigmaM: sigmaM, sigma: sigma, tau: tau, fv: fv,
          etaNormal: etaNormal, etaShear: etaShear,
          etaStrength: (tbRes && tbRes.strength && isFinite(tbRes.strength.etaMax)) ? tbRes.strength.etaMax : Math.max(etaNormal, etaShear),
          ratio: eta,
          tbRes: tbRes, ok: tbRes ? !!tbRes.ok : (eta <= 1.0 + 1e-6)
        };
      });
      var ratios3 = zonesS.map(function (z) { return z.ratio; });
      var stabRatios3 = zonesS.map(function (z) {
        return (z.tbRes && z.tbRes.stability && isFinite(z.tbRes.stability.etaMax)) ? z.tbRes.stability.etaMax : z.ratio;
      });
      var etaStabInB = zonesS.reduce(function (mx, z) {
        var v = (z.tbRes && z.tbRes.stability && isFinite(z.tbRes.stability.etaIn)) ? z.tbRes.stability.etaIn : z.ratio;
        return Math.max(mx, v);
      }, 0);
      var etaStabOutB = zonesS.reduce(function (mx, z) {
        var v = (z.tbRes && z.tbRes.stability && isFinite(z.tbRes.stability.etaOut)) ? z.tbRes.stability.etaOut : z.ratio;
        return Math.max(mx, v);
      }, 0);
      var etaStabB = Math.max(etaStabInB, etaStabOutB);
      var etaStrB = zonesS.reduce(function (mx, z) {
        var v = (z.tbRes && z.tbRes.strength && isFinite(z.tbRes.strength.etaMax)) ? z.tbRes.strength.etaMax : Math.max(z.etaNormal || 0, z.etaShear || 0);
        return Math.max(mx, v);
      }, 0);
      var worst = zonesS.reduce(function (a, b2) { return b2.ratio > a.ratio ? b2 : a; }, zonesS[0]);
      var worstStabB = zonesS.reduce(function (a, b2) {
        var va = (a.tbRes && a.tbRes.stability) ? a.tbRes.stability.etaMax : a.ratio;
        var vb = (b2.tbRes && b2.tbRes.stability) ? b2.tbRes.stability.etaMax : b2.ratio;
        return vb > va ? b2 : a;
      }, zonesS[0]);
      var slB = (worst.tbRes && worst.tbRes.slender) || null;
      var locOkB = zonesS.every(function (z) { return !(z.tbRes && z.tbRes.local && z.tbRes.local.localOk === false); });
      var strOkB = etaStrB <= 1.0 + 1e-6;
      var stabOkB = etaStabB <= 1.0 + 1e-6;
      var okS = zonesS.every(function (z) { return z.ok; });
      var slabRestrainedB = (ov.hasLateralSupport === true || (mObj && mObj.hasLateralSupport === true) || !!(opts.overallCfg && opts.overallCfg.beamSlabRestraint === true));
      // 钢梁计算长度：面内按跨长 l0x=L（μx=1）；若楼板连续约束钢梁上翼缘则免算面外计算长度与整体稳定
      var l0yEffB = zonesS.reduce(function (mx, z) { return Math.max(mx, isFinite(z.l0y) ? z.l0y : 0); }, 0);
      if (!(l0yEffB > 0)) { l0yEffB = L; }
      l0yEffB = Math.min(L, Math.max(0.1, l0yEffB));
      var effLenB = slabRestrainedB
        ? {
            material: "steel", memberKind: kind, swayMode: "beam",
            slabRestrained: true,
            muX: 1.0, l0x: L, muY: null, l0y: null,
            note: "楼板连续侧向约束钢梁上翼缘（免算梁面外计算长度与整体稳定 φb/λy）"
          }
        : {
            material: "steel", memberKind: kind, swayMode: "beam",
            muX: 1.0, l0x: L, muY: l0yEffB / Math.max(L, 1e-6), l0y: l0yEffB,
            note: "钢梁面内计算长度取跨长 l0x=L（μx=1.00）；面外取受压翼缘侧撑间距包络 l0y"
          };
      var failReasonsB = [];
      if (!strOkB) { failReasonsB.push("强度超限 η=" + etaStrB.toFixed(2)); }
      if (!stabOkB) { failReasonsB.push("稳定超限 η=" + etaStabB.toFixed(2)); }
      if (!locOkB) { failReasonsB.push("局部稳定宽厚比超限"); }
      if (slB && !slB.ok) { failReasonsB.push("长细比超限 λ=" + Number(slB.lamMax || 0).toFixed(1) + ">" + Number(slB.lamLim || 150).toFixed(0)); }
      return {
        mid: mid, type: "steel", mat: effSteelMat, rawMat: matLabel, kind: kind, cls: cls, L: L,
        sec: sec, codeConc: codeConc, codeSteel: codeSteel, effLen: effLenB,
        ctrl: { N: worst.N, V: worst.V, M: worst.M },
        zones: zonesS, profile: compactProfile(profile, "steel", steelZonesIn),
        secs: zonesS.map(function (z) { return { x: z.name, N: z.N, V: z.V, M: z.M, sigma: z.sigma, ratio: z.ratio }; }),
        ratios3: ratios3, yjkEta: yjkEta(ratios3),
        stabRatios3: stabRatios3, yjkStabEta: yjkEta(stabRatios3),
        memberStabRes: worstStabB ? worstStabB.tbRes : null,
        etaStab: etaStabB, etaStabIn: etaStabInB, etaStabOut: etaStabOutB, etaStrength: etaStrB,
        slender: slB ? { lamX: slB.lamX, lamY: slB.lamY, lamYZ: slB.lamYZ != null ? slB.lamYZ : slB.lamY, lamMax: slB.lamMax, lamLim: slB.lamLim, ok: slB.ok } : null,
        strengthOk: strOkB, stabOk: stabOkB, localOk: locOkB,
        stress: worst.sigma, allow: (worst.tbRes && worst.tbRes.mat) ? worst.tbRes.mat.f : fdes, ratio: worst.ratio,
        maxEta: worst.ratio, failReasons: failReasonsB,
        asCalc: 0, asMin: 0, asTheory: 0, asReal: null,
        defl: 0, deflAllow: L / 250 * 1000, crack: 0, crackAllow: 0.3,
        ok: okS, margin: 1 - worst.ratio,
        note: (slabRestrainedB ? "钢梁[板约束]强=" + etaStrB.toFixed(2) + " 免算稳定/l0y" : ("钢梁强=" + etaStrB.toFixed(2) + " 稳=" + etaStabInB.toFixed(2) + "/" + etaStabOutB.toFixed(2))) + "（三区段包络 " + yjkEta(ratios3) + "）" + matAutoSteelNote
      };
    }

    /* ========== B. 混凝土几何准备 ========== */
    var cc = concOf(matLabel, matObj);
    var wh2 = rectWH(sec) || { b: 0.3, h: 0.5 };
    var b = (wh2.b || 0.3) * 1000;
    var h = (wh2.h || 0.5) * 1000;
    // 圆形柱保留真实直径 d（不再用 0.8*d 等效矩形近似！）
    var isCircleCol = !!(wh2.circle && (kind === "col" || kind === "brace"));
    var dCircleMm = isCircleCol ? ((sec.d || 0.4) * 1000) : 0;
    if (wh2.circle) {
      b = isCircleCol ? dCircleMm : ((sec.d || 0.4) * 1000 * 0.8);
      h = (sec.d || 0.4) * 1000;
    }
    var cCov = (ov.cover != null && ov.cover >= 15) ? ov.cover : (kind === "beam" ? env.cBeam : env.cCol);
    var geom = {
      b: b, h: h, d: dCircleMm, c: cCov, circle: !!wh2.circle, shape: isCircleCol ? "circle" : "rect",
      minBarDia: opts.minBarDia, maxBarDia: opts.maxBarDia,
      slsControlRebar: opts.slsControlRebar !== false,
      beamMaxRho: (opts.beamMaxRho > 0 ? Number(opts.beamMaxRho) / 100 : 0.025),
      seismic: seismic,
      isNonFrame: !!opts.isNonFrame,
      isCantilever: !!opts.isCantilever,
      isCoupling: !!(opts.isCoupling || (mObj && (mObj.isCouplingBeam || mObj.kind === "coupling")) || opts.manualKind === "coupling")
    };
    var A_m2 = sectionA(sec) || (b * h / 1e6);

    /* ========== C. 混凝土柱 / 斜撑 三区段设计 ========== */
    if (kind === "col" || kind === "brace") {
      var effLenConc = (kind === "col")
        ? computeConcreteColumnEffectiveLength(mObj, opts.model, opts.nodesMap, opts.memMat, opts.memSec, { swayMode: opts.steelSwayMode || "sway" }, ov, opts.effLenCtx)
        : {
            material: "conc", codeRef: "GB 50010（斜撑按两端铰接）", manual: false, mechanism: false,
            segL: L, LuX: L, LuY: L, chainX: mObj ? [mObj.id] : [], chainY: mObj ? [mObj.id] : [],
            mergedX: false, mergedY: false, muX: 1.0, muY: 1.0, l0x: L, l0y: L, l0Max: L,
            effFactorX: 1.0, effFactorY: 1.0, note: "斜撑构件按两端铰接取 l0x=l0y=L"
          };
      var l0Factor = ov.l0Factor || (effLenConc ? Math.max(effLenConc.effFactorX || 1.0, effLenConc.effFactorY || 1.0) : 1.0);
      var colZonesIn = extractColZones(profile, L, b, h, S3raw);
      var pmmEng = getPMMEngine();
      var cage;
      if (pmmEng && geom.circle && typeof pmmEng.buildCircularColRebarCage === "function" && ov.colCage && (ov.colCage.barDia > 0 || ov.colCage.cornerDia > 0)) {
        cage = pmmEng.buildCircularColRebarCage({
          d: geom.d || geom.h, c: cCov, dStir: (ov.colStir && ov.colStir.d) || 10,
          nBars: ov.colCage.nBars || ov.colCage.nx || 8,
          barDia: ov.colCage.barDia || ov.colCage.cornerDia, rb: rb
        });
      } else if (pmmEng && ov.colCage && ov.colCage.cornerDia > 0) {
        cage = pmmEng.buildColRebarCage({
          b: b, h: h, c: cCov, dStir: (ov.colStir && ov.colStir.d) || 10,
          cornerDia: ov.colCage.cornerDia,
          sideDia: ov.colCage.sideDia || ov.colCage.cornerDia,
          nx: ov.colCage.nx || 3, ny: ov.colCage.ny || 3, rb: rb
        });
      } else {
        cage = autoPickColCage(colZonesIn, geom, L, cc, rb, codeConc, seismic, effLenConc);
      }

      // 箍筋选配（满足三区段最大剪力与最小配箍率）
      var maxVcol = Math.max.apply(null, colZonesIn.map(function (z) { return z.shear.V; }).concat([0]));
      var rhoSvMinCol = 0.24 * cc.ft / 270;
      var asvNeedCol = Math.max(rhoSvMinCol * b, maxVcol > 0 ? (maxVcol * 1000 / Math.max(270 * (h - 40), 1e-9) * 0.4) : 0);
      var stirCol = (ov.colStir && ov.colStir.d > 0 && ov.colStir.s > 0)
        ? makeStirrupSpec(ov.colStir.legs || 2, ov.colStir.d, ov.colStir.s, rb.tag)
        : pickStirrupSmart(asvNeedCol, b, true, rb.tag);

      var zonesC = colZonesIn.map(function (zi) {
        return calcColumnZone(zi, geom, L, cc, rb, cage, stirCol, codeConc, seismic, effLenConc);
      });
      // 若自动箍筋仍未通过某区段抗剪，升级箍筋重算一次
      if (!(ov.colStir && ov.colStir.d > 0) && zonesC.some(function (z) { return !z.shear.ok; })) {
        stirCol = makeStirrupSpec(b >= 350 ? 4 : 2, 10, 100, rb.tag);
        zonesC = colZonesIn.map(function (zi) {
          return calcColumnZone(zi, geom, L, cc, rb, cage, stirCol, codeConc, seismic, effLenConc);
        });
      }

      var worstZoneC = zonesC.reduce(function (a, b2) { return (b2.etaPMM > a.etaPMM) ? b2 : a; }, zonesC[0]);
      var strictC = (codeConc === "GB50010-2020");
      var rhoAllMin = seismic.rhoAllMin * (strictC ? 1.05 : 1.0);
      var colAreaMm2 = (geom.circle && geom.d > 0) ? (Math.PI * geom.d * geom.d / 4) : (b * h);
      var asMinAll = rhoAllMin * colAreaMm2;
      var rhoAllActual = cage.asTotal / Math.max(colAreaMm2, 1e-9);
      var minRebarOk = cage.asTotal + 1e-6 >= asMinAll;
      var okC = zonesC.every(function (z) { return z.ok; }) && minRebarOk && cage.layoutOk;

      // 兼容主画布 YJK 显示字段
      var sideA3 = zonesC.map(function () { return cage.asSideX; });
      var colBarsCompat = {
        corner: { n: 4, d: cage.cornerDia, area: 4 * Math.PI * cage.cornerDia * cage.cornerDia / 4, text: "4" + rb.tag + cage.cornerDia },
        side: {
          n: Math.max(0, cage.nTotal - 4), d: cage.sideDia,
          area: Math.max(0, cage.asTotal - 4 * Math.PI * cage.cornerDia * cage.cornerDia / 4),
          text: Math.max(0, cage.nTotal - 4) + rb.tag + cage.sideDia
        }
      };
      var realCompat = { text: cage.shortText || cage.text, area: cage.asTotal, n: cage.nTotal, d: cage.cornerDia };
      var realSide = { text: cage.nx + rb.tag + cage.cornerDia, area: cage.asSideX, n: cage.nx, d: cage.cornerDia };

      return {
        mid: mid, type: "conc", mat: matLabel, kind: kind, cls: cls, L: L,
        sec: sec, geom: geom, cc: cc, rb: rb, env: env, seismic: seismic,
        codeConc: codeConc, codeSteel: codeSteel, l0Factor: l0Factor, effLen: effLenConc,
        profile: compactProfile(profile, kind, colZonesIn), zones: zonesC, worstZone: worstZoneC,
        cage: cage, colBars: colBarsCompat,
        ctrl: { N: -worstZoneC.Nd, V: worstZoneC.shear.Vx, M: worstZoneC.Mx },
        secs: zonesC.map(function (z) {
          return { x: z.name, N: -z.Nd, V: z.shear.Vx, M: z.Mx, top: cage.asSideX, bot: cage.asSideX, asv_s: stirCol.asv_s };
        }),
        top3: sideA3, bot3: sideA3, asv3: [stirCol.asv_s, stirCol.asv_s, stirCol.asv_s],
        yjkTop: yjk3(sideA3), yjkBot: yjk3(sideA3), yjkG: yjkG(stirCol.asv_s, stirCol.asv_s),
        stirrup: stirCol, stirEnc: stirCol.asv_s, stirNon: stirCol.asv_s,
        fc: cc.fc, ft: cc.ft, fy: rb.fy, fyk: rb.fyk, grade: grade,
        h0: h - cage.asDistX, x: (worstZoneC.pmm && worstZoneC.pmm.loadState) ? worstZoneC.pmm.loadState.cNa : 0, over: !worstZoneC.pmmOk,
        asCalc: cage.asTotal * Math.min(1, worstZoneC.etaPMM), asMin: asMinAll, asTheory: Math.max(asMinAll, cage.asTotal * worstZoneC.etaPMM),
        asReal: realCompat, asRealTop: realSide, asRealBot: realSide, asv_s: stirCol.asv_s,
        topBars3: [realSide, realSide, realSide], botBars3: [realSide, realSide, realSide],
        rhoAllMin: rhoAllMin, rhoAllActual: rhoAllActual, minRebarOk: minRebarOk,
        defl: 0, deflAllow: L * 1000 / 250, crack: 0, crackAllow: env.wLim,
        shearOk: zonesC.every(function (z) { return z.shear.ok; }),
        bendOk: zonesC.every(function (z) { return z.pmmOk; }),
        axialOk: zonesC.every(function (z) { return z.axialOk; }),
        ok: okC, margin: 1 - worstZoneC.etaPMM,
        concVol: A_m2 * L,
        overrides: ov
      };
    }

    /* ========== D. 混凝土梁 三区段详细设计 ========== */
    // 先按同组合同步提取最不利弯剪扭控制内力（避免不同工况极值机械叠加导致虚高剪扭超限）
    var torCtrlT = Math.abs((f && f.T) || 0), torCtrlV = Math.abs((f && f.V) || 0);
    var pStsB = (profile && profile.stations) || null;
    if (pStsB && pStsB.length) {
      var bT0 = Math.max(150, b), hT0 = Math.max(200, h);
      var bMinT0 = Math.min(bT0, hT0), hMaxT0 = Math.max(bT0, hT0);
      var Wt0 = bMinT0 * bMinT0 * (3 * hMaxT0 - bMinT0) / 6;
      var h0T0 = Math.max(100, hT0 - (cCov + 18));
      var bestTauSum = -1;
      for (var sti = 0; sti < pStsB.length; sti++) {
        var stB = pStsB[sti];
        if (stB.uls && stB.uls.length) {
          for (var ui2 = 0; ui2 < stB.uls.length; ui2++) {
            var u2 = stB.uls[ui2];
            var v2 = Math.abs(u2.V || 0), t2 = Math.abs(u2.T || 0);
            var tauSum = (v2 * 1000) / (bT0 * h0T0) + (t2 * 1e6) / (0.8 * Wt0);
            if (tauSum > bestTauSum) { bestTauSum = tauSum; torCtrlT = t2; torCtrlV = v2; }
          }
        } else if (stB.env) {
          var vE = Math.abs(stB.env.Vmax || 0), tE = Math.abs(stB.env.Tmax || 0);
          var tauSumE = (vE * 1000) / (bT0 * h0T0) + (tE * 1e6) / (0.8 * Wt0);
          if (tauSumE > bestTauSum) { bestTauSum = tauSumE; torCtrlT = tE; torCtrlV = vE; }
        }
      }
    }
    var torsionRes = designBeamTorsion(sec, matLabel, grade, torCtrlT, torCtrlV, seismic.id);
    geom.torsionAst1_s = (torsionRes && !torsionRes.isMinor) ? (torsionRes.ast1_s || 0) : 0;

    // 1.3 跨中 T 形截面有效翼缘（GB 50010 §6.2.10）
    var tFlangeInfo = detectBeamFlangeFromModel(opts.model, opts.nodesMap, opts.areaSec, mObj, L, b, h, opts);
    geom.tFlangeBf = tFlangeInfo.active ? tFlangeInfo.bf : b;
    geom.tFlangeHf = tFlangeInfo.active ? tFlangeInfo.hf : 0;
    geom.tFlangeEdge = !!tFlangeInfo.isEdgeBeam;

    var beamZonesIn = extractBeamZones(profile, L, S3raw);
    // 1.1 未开刚域时按柱边截面削峰支座负弯矩：M_face = max(0, M_center - |V| * (hc/2 - x_station))
    var hcL_mm = 0, hcR_mm = 0, faceRedL = null, faceRedR = null;
    if (opts.model && opts.nodesMap && mObj && mObj.a != null && mObj.b != null) {
      hcL_mm = getSupportingColumnDepthMm(opts.model, opts.nodesMap, opts.memSec, mObj, mObj.a);
      hcR_mm = getSupportingColumnDepthMm(opts.model, opts.nodesMap, opts.memSec, mObj, mObj.b);
    }
    var useFaceReduce = !opts.rigidZone && (opts.beamFaceMoment !== false) && (hcL_mm > 0 || hcR_mm > 0);
    if (useFaceReduce && beamZonesIn.length === 3) {
      function applyFaceCut(zi, hcMm, isLeft) {
        if (!(hcMm > 0) || !zi || !zi.top || !(zi.top.Md > 1e-6)) { return null; }
        var xSt = isFinite(zi.top.x) ? Number(zi.top.x) : (isLeft ? 0 : L);
        var distFromEnd = isLeft ? xSt : Math.max(0, L - xSt);
        var armM = Math.max(0, 0.5 * (hcMm / 1000) - distFromEnd);
        if (armM <= 1e-6) { return null; }
        var vAtEnd = Math.abs((zi.shear && zi.shear.Vd) || 0);
        if (vAtEnd <= 1e-6) { return null; }
        var mOrig = zi.top.Md;
        var mFace = Math.max(0, mOrig - vAtEnd * armM);
        var ratioCut = mOrig > 1e-9 ? (mFace / mOrig) : 1.0;
        zi.top = Object.assign({}, zi.top, {
          Mcenter: mOrig, Md: mFace, hcMm: hcMm, armM: armM, faceReduced: true,
          Mk: (zi.top.Mk || 0) * ratioCut, Mq: (zi.top.Mq || 0) * ratioCut
        });
        return { Mcenter: mOrig, Mface: mFace, hcMm: hcMm, Vd: vAtEnd, armM: armM };
      }
      faceRedL = applyFaceCut(beamZonesIn[0], hcL_mm, true);
      faceRedR = applyFaceCut(beamZonesIn[2], hcR_mm, false);
    }

    var zonesB = beamZonesIn.map(function (zi, idx) {
      var ovZ = (ov.zones && ov.zones[zi.key]) ? ov.zones[zi.key] : null;
      return designBeamZone(zi, geom, cc, rb, codeConc, env, idx !== 1, ovZ);
    });

    // 1.5 一级框架梁强剪弱弯实配平衡公式（GB 50011 §6.2.4：V = 1.1*(M_bua^l + M_bua^r)/l_n + V_Gb）
    var strongShearWB = null;
    var isGrade1Beam = !!(seismic && (seismic.id === "g1" || seismic.id === "1" || opts.seismicId === "1" || opts.seismicId === "g1"));
    if (!geom.isNonFrame && isGrade1Beam && L > 0.3 && zonesB.length === 3) {
      var lnM = Math.max(0.2, L - 0.5 * (hcL_mm + hcR_mm) / 1000);
      var muTopL = (zonesB[0].top && zonesB[0].top.Mu) || 0;
      var muBotL = (zonesB[0].bot && zonesB[0].bot.Mu) || 0;
      var muTopR = (zonesB[2].top && zonesB[2].top.Mu) || 0;
      var muBotR = (zonesB[2].bot && zonesB[2].bot.Mu) || 0;
      var pairMu = Math.max(muTopL + muBotR, muBotL + muTopR);
      var vGbL = (opts.vGbL != null && isFinite(opts.vGbL)) ? Math.abs(Number(opts.vGbL)) : 0.35 * ((zonesB[0].shear && zonesB[0].shear.Vd) || 0);
      var vGbR = (opts.vGbR != null && isFinite(opts.vGbR)) ? Math.abs(Number(opts.vGbR)) : 0.35 * ((zonesB[2].shear && zonesB[2].shear.Vd) || 0);
      var vEqL = 1.1 * pairMu / lnM + vGbL;
      var vEqR = 1.1 * pairMu / lnM + vGbR;
      var vOldL = (zonesB[0].shear && zonesB[0].shear.Vd) || 0;
      var vOldR = (zonesB[2].shear && zonesB[2].shear.Vd) || 0;
      var appliedL = vEqL > vOldL + 1e-3;
      var appliedR = vEqR > vOldR + 1e-3;
      if (appliedL) {
        var ziL2 = Object.assign({}, beamZonesIn[0], { shear: Object.assign({}, beamZonesIn[0].shear, { Vd: vEqL }) });
        var ovZL2 = (ov.zones && ov.zones[ziL2.key]) ? ov.zones[ziL2.key] : null;
        zonesB[0] = designBeamZone(ziL2, geom, cc, rb, codeConc, env, true, ovZL2);
        zonesB[0].shear.strongShearWB = true;
      }
      if (appliedR) {
        var ziR2 = Object.assign({}, beamZonesIn[2], { shear: Object.assign({}, beamZonesIn[2].shear, { Vd: vEqR }) });
        var ovZR2 = (ov.zones && ov.zones[ziR2.key]) ? ov.zones[ziR2.key] : null;
        zonesB[2] = designBeamZone(ziR2, geom, cc, rb, codeConc, env, true, ovZR2);
        zonesB[2].shear.strongShearWB = true;
      }
      strongShearWB = {
        enabled: true, lnM: lnM, pairMu: pairMu,
        vGbL: vGbL, vGbR: vGbR, vEqL: vEqL, vEqR: vEqR,
        vOldL: vOldL, vOldR: vOldR, applied: appliedL || appliedR
      };
    }

    // 整体挠度（按跨中区段实配与标准/准永久组合弯矩计算；若开启按裂缝/挠度控制选筋且挠度超限，自动增配跨中底筋）
    var deflRes = calcBeamDeflection(L, geom, zonesB[1], cc, rb,
      zonesB[1].forces.bot.Mk, zonesB[1].forces.bot.Mq, opts.elasticDeflK_mm);
    var ovMidZ = (ov.zones && ov.zones.mid) ? ov.zones.mid : null;
    if (geom.slsControlRebar !== false && !deflRes.ok && !(ovMidZ && ovMidZ.botN > 0)) {
      var diaOptsB = { minBarDia: geom.minBarDia, maxBarDia: geom.maxBarDia };
      var deflBar = pickBeamBarsForDefl(L, geom, zonesB[1], cc, rb, env, opts.elasticDeflK_mm, diaOptsB, geom.beamMaxRho);
      if (deflBar) {
        var prevCtrl = zonesB[1].bot.slsControlled;
        var mergedOvMid = Object.assign({}, ovMidZ || {}, { botN: deflBar.n, botD: deflBar.d });
        zonesB[1] = designBeamZone(beamZonesIn[1], geom, cc, rb, codeConc, env, false, mergedOvMid);
        zonesB[1].bot.slsControlled = prevCtrl ? "crack+defl" : "defl";
        deflRes = calcBeamDeflection(L, geom, zonesB[1], cc, rb,
          zonesB[1].forces.bot.Mk, zonesB[1].forces.bot.Mq, opts.elasticDeflK_mm);
      }
    }

    var top3 = zonesB.map(function (z) { return z.top.asNeed; });
    var bot3 = zonesB.map(function (z) { return z.bot.asNeed; });
    var asv3 = zonesB.map(function (z) { return z.shear.asvNeed; });
    var enc = Math.max(asv3[0] || 0, asv3[2] || 0), non = asv3[1] || 0;
    var topBars3 = zonesB.map(function (z) { return z.top.bar; });
    var botBars3 = zonesB.map(function (z) { return z.bot.bar; });
    var realTop = topBars3.reduce(function (a, b2) { return b2.area > a.area ? b2 : a; }, topBars3[0]);
    var realBot = botBars3.reduce(function (a, b2) { return b2.area > a.area ? b2 : a; }, botBars3[0]);
    var worstStir = zonesB.map(function (z) { return z.shear.stir; }).reduce(function (a, b2) { return b2.asv_s > a.asv_s ? b2 : a; }, zonesB[0].shear.stir);
    var worstCrack = zonesB.map(function (z) { return z.crack; }).reduce(function (a, b2) { return b2.wmax > a.wmax ? b2 : a; }, zonesB[0].crack);

    var maxMZone = zonesB.reduce(function (a, b2) {
      var ma = Math.max(a.top.Md, a.bot.Md), mb = Math.max(b2.top.Md, b2.bot.Md);
      return mb > ma ? b2 : a;
    }, zonesB[0]);
    var maxVVal = Math.max.apply(null, zonesB.map(function (z) { return z.shear.Vd; }));
    var maxMVal = Math.max(maxMZone.top.Md, maxMZone.bot.Md);
    var worstEtaM = Math.max.apply(null, zonesB.map(function (z) { return Math.max(z.top.etaM, z.bot.etaM); }));
    var worstEtaV = Math.max.apply(null, zonesB.map(function (z) { return z.shear.etaV; }));

    var bendCapOk = zonesB.every(function (z) { return z.top.capOk && z.bot.capOk; });
    var bendOk = zonesB.every(function (z) { return z.top.ok && z.bot.ok && z.botTopOk !== false; });
    var shearOk = zonesB.every(function (z) { return z.shear.ok; });
    var crackOk = zonesB.every(function (z) { return z.crackTop.ok && z.crackBot.ok; });
    var torsionOk = !torsionRes || !!torsionRes.ok;
    var okB = bendOk && shearOk && crackOk && deflRes.ok && torsionOk;

    var asTheory = Math.max.apply(null, top3) + Math.max.apply(null, bot3);
    var asMinTotal = zonesB[0].top.asMin + zonesB[0].bot.asMin;
    var marginB = Math.min(1 - Math.max(worstEtaM, worstEtaV), deflRes.ok ? (deflRes.lim / Math.max(deflRes.val, 1e-9) - 1) : -1);
    if (!isFinite(marginB)) { marginB = 1; }

    var resBeam = {
      mid: mid, type: "conc", mat: matLabel, kind: kind, cls: cls, L: L,
      sec: sec, geom: geom, cc: cc, rb: rb, env: env, seismic: seismic,
      codeConc: codeConc, codeSteel: codeSteel,
      profile: compactProfile(profile, "beam", beamZonesIn), zones: zonesB, deflDetail: deflRes,
      ctrl: { N: maxMZone.forces.top.N || maxMZone.forces.bot.N || 0, V: maxVVal, M: maxMVal },
      secs: zonesB.map(function (z) {
        return {
          x: z.name, N: z.forces.shear.N || 0, V: z.shear.Vd,
          M: z.top.Md >= z.bot.Md ? -z.top.Md : z.bot.Md,
          top: z.top.asNeed, bot: z.bot.asNeed, asv_s: z.shear.asvNeed
        };
      }),
      top3: top3, bot3: bot3, asv3: asv3,
      yjkTop: yjk3(top3), yjkBot: yjk3(bot3), yjkG: yjkG(enc, non),
      stirrup: worstStir, stirEnc: enc, stirNon: non,
      fc: cc.fc, ft: cc.ft, fy: rb.fy, fyk: rb.fyk, grade: grade,
      h0: zonesB[1].bot.h0, x: Math.max(maxMZone.top.x, maxMZone.bot.x),
      over: zonesB.some(function (z) { return z.top.overLimit || z.bot.overLimit; }),
      asCalc: Math.max.apply(null, zonesB.map(function (z) { return z.top.asCalc + z.bot.asCalc; })),
      asMin: asMinTotal, asTheory: asTheory,
      asReal: { text: realBot.text, area: realTop.area + realBot.area, n: realBot.n, d: realBot.d },
      asRealTop: realTop, asRealBot: realBot, asv_s: Math.max.apply(null, asv3.concat([0])),
      topBars3: topBars3, botBars3: botBars3, colBars: null,
      defl: deflRes.val, deflAllow: deflRes.lim,
      crack: worstCrack.wmax, crackAllow: env.wLim,
      torsion: torsionRes, torsionOk: torsionOk,
      shearOk: shearOk, bendOk: bendOk, bendCapOk: bendCapOk, crackOk: crackOk, deflOk: deflRes.ok,
      ok: okB, margin: marginB,
      concVol: A_m2 * L,
      overrides: ov,
      _elasticDeflK_mm: opts.elasticDeflK_mm || 0,
      _pingfaOpts: extractPingfaOpts(opts),
      tFlange: tFlangeInfo,
      faceReducedL: faceRedL,
      faceReducedR: faceRedR,
      strongShearWeakBend: strongShearWB,
      isNonFrame: !!opts.isNonFrame,
      isCantilever: !!opts.isCantilever
    };
    if (!opts._deferChainPingfa) {
      coordinateBeamChainPingfa([{
        mid: mid, r: resBeam, rev: false, lenM: L,
        isCantilever: !!opts.isCantilever,
        isCoupling: !!resBeam.isCouplingBeam,
        isNonFrame: !!opts.isNonFrame,
        hSlab: inferBeamSlabThick(mObj, opts.model, opts.nodesMap, opts.areaSec, opts)
      }], {
        prefix: resBeam.isCouplingBeam ? "LL" : (opts.isNonFrame ? "L" : "KL"),
        code: (resBeam.isCouplingBeam ? "LL" : (opts.isNonFrame ? "L" : "KL")) + (mid != null ? mid : ""),
        spanTag: "",
        isNonFrame: !!opts.isNonFrame,
        pingfaOpts: resBeam._pingfaOpts
      });
    } else {
      resBeam.pingfa = buildBeamPingfa(resBeam);
    }
    return resBeam;
  }

  /* ---------- 22G101-1 & YJK 梁平法集中标注 + 原位标注协调选筋引擎 ---------- */

  function extractPingfaOpts(opts) {
    opts = opts || {};
    var mfRaw = (opts.pingfaMergeFactor != null && isFinite(Number(opts.pingfaMergeFactor))) ? Number(opts.pingfaMergeFactor) : 0.15;
    var stRaw = (opts.pingfaMergeSpanTol != null && isFinite(Number(opts.pingfaMergeSpanTol))) ? Number(opts.pingfaMergeSpanTol) : 0.20;
    return {
      topContCount: opts.pingfaTopContCount === "auto" ? "auto" : 2,
      botContMode: opts.pingfaBotContMode === "inSitu" ? "inSitu" : "both",
      allowMixedDia: opts.pingfaAllowMixedDia !== false,
      maxDiaStep: Math.max(1, Math.min(3, Number(opts.pingfaMaxDiaStep) || 2)),
      mergeSupport: opts.pingfaMergeSupport !== false,
      erectDia: Math.max(10, Math.min(16, Number(opts.pingfaErectDia) || 12)),
      waistAuto: opts.pingfaWaistAuto !== false,
      colDiaLimit: opts.pingfaColDiaLimit !== false,
      botCutoff: !!opts.pingfaBotCutoff,
      mergeEnable: opts.pingfaMergeEnable !== false,
      mergeFactor: clamp(mfRaw, 0, 0.50),
      mergeSpanTol: clamp(stRaw, 0, 0.50),
      mergeCompactDup: opts.pingfaMergeCompactDup !== false,
      slabThick: (opts.pingfaSlabThick != null && isFinite(Number(opts.pingfaSlabThick))) ? Math.max(0, Number(opts.pingfaSlabThick)) : null
    };
  }

  // 自动识别梁侧相连楼板厚度（mm）：优先读相连水平面单元厚；YJK楼层模型默认 120mm；纯单根/2D框架无楼板时按 0（矩形梁全高）
  function inferBeamSlabThick(mObj, model, nodesMap, areaSec, opts) {
    if (opts && opts.pingfaSlabThick != null && isFinite(Number(opts.pingfaSlabThick))) {
      return Math.max(0, Number(opts.pingfaSlabThick));
    }
    if (model && Array.isArray(model.areas) && model.areas.length && nodesMap && mObj) {
      var na = nodesMap[mObj.a], nb = nodesMap[mObj.b];
      if (na && nb) {
        var zb = 0.5 * ((isFinite(na.z) ? na.z : (na.y || 0)) + (isFinite(nb.z) ? nb.z : (nb.y || 0)));
        var bestT = 0;
        for (var ai = 0; ai < model.areas.length; ai++) {
          var ar = model.areas[ai];
          if (!ar || ar.role === "wall" || ar.isWall || !Array.isArray(ar.nodes) || ar.nodes.length < 3) { continue; }
          var zSum = 0, zCnt = 0;
          for (var ni = 0; ni < ar.nodes.length; ni++) {
            var nd = nodesMap[ar.nodes[ni]];
            if (nd) { zSum += (isFinite(nd.z) ? nd.z : (nd.y || 0)); zCnt++; }
          }
          if (!zCnt) { continue; }
          if (Math.abs(zSum / zCnt - zb) < 0.25) {
            var aSec = (areaSec && areaSec[ar.id]) || null;
            var tMm = Math.round(((aSec && aSec.t) || ar.t || 0.12) * 1000);
            if (tMm > bestT) { bestT = tMm; }
          }
        }
        if (bestT > 0) { return bestT; }
      }
    }
    if (model && model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length) {
      return 120;
    }
    return 0;
  }

  // GB 50010 §9.2.13 构造腰筋 G 与 §6.4 抗扭腰筋 N 统一计算（含 22G101-1 拉筋间距 = 2×非加密区箍筋间距）
  function calcBeamWaistRebar(b, h, hSlab, torsionRes, rb, pfOpts, sMidStir) {
    pfOpts = pfOpts || {};
    var tag = (rb && rb.tag) || "C";
    var hw = Math.max(0, h - (hSlab || 0));
    var needConstr = (pfOpts.waistAuto !== false) && (hw >= 450 - 1e-6);
    var minPerSideBySpace = needConstr ? Math.max(1, Math.ceil(hw / 200) - 1) : 1;
    var minAreaPerSideConstr = needConstr ? (0.001 * b * hw) : 0;
    var tieGap = Math.max(200, Math.min(400, (sMidStir || 200) * 2));
    var tieTextStr = (b > 350 ? "A8" : "A6") + "@" + tieGap;

    if (torsionRes && !torsionRes.isMinor && torsionRes.Astl > 0) {
      var astlNeed = torsionRes.Astl;
      var bestN = null;
      var diasN = [12, 14, 16, 18, 20];
      for (var di = 0; di < diasN.length; di++) {
        var d = diasN[di];
        if (d < 14 && astlNeed > 450) { continue; }
        var a1 = Math.PI * d * d / 4;
        var nPerSide = Math.max(minPerSideBySpace, Math.ceil(astlNeed / (2 * a1)), Math.ceil(minAreaPerSideConstr / a1));
        var sp = hw > 0 ? (hw / (nPerSide + 1)) : 180;
        if (hw >= 450 && sp > 200 + 1e-6) { continue; }
        var totArea = 2 * nPerSide * a1;
        if (!bestN || totArea < bestN.area - 1e-6) {
          bestN = {
            kind: "N", n: 2 * nPerSide, nPerSide: nPerSide, d: d, tag: tag,
            hw: Math.round(hw), spacing: Math.round(sp), area: totArea,
            text: "N" + (2 * nPerSide) + tag + d,
            tieText: tieTextStr
          };
        }
      }
      if (bestN) { return bestN; }
    }

    if (needConstr) {
      var diasG = [12, 14, 16];
      var bestG = null;
      for (var gi = 0; gi < diasG.length; gi++) {
        var dg = diasG[gi];
        var a1g = Math.PI * dg * dg / 4;
        var nSideG = Math.max(minPerSideBySpace, Math.ceil(minAreaPerSideConstr / a1g));
        var spG = hw / (nSideG + 1);
        var totAreaG = 2 * nSideG * a1g;
        if (!bestG || totAreaG < bestG.area - 1e-6) {
          bestG = {
            kind: "G", n: 2 * nSideG, nPerSide: nSideG, d: dg, tag: tag,
            hw: Math.round(hw), spacing: Math.round(spG), area: totAreaG,
            text: "G" + (2 * nSideG) + tag + dg,
            tieText: tieTextStr
          };
        }
      }
      return bestG;
    }
    return null;
  }

  function fmtPingfaBar(bar, isTop) {
    if (!bar) { return ""; }
    if (bar.isMixed && bar.text) { return bar.text; }
    if (bar.text && bar.rowCount > 1 && bar.pingfaRows) {
      return bar.text;
    }
    var base = bar.shortText || ((bar.n || "") + (bar.tag || "C") + (bar.d || ""));
    if (!base) { return bar.text || ""; }
    if (bar.rows && bar.rows.length > 1 && base.indexOf("/") < 0) {
      // 22G101-1 排布书写规则：上部纵筋 外排/内排；下部纵筋 内排/外排（如 6C25 2/4）
      var rArr = isTop ? bar.rows : bar.rows.slice().reverse();
      return base + " " + rArr.join("/");
    }
    return base;
  }

  // 辅助：格式化单跨箍筋平法字符串（C8@100/200(2) 或全长加密 C8@100(2)）
  function formatSpanStirrupPingfa(r, isCantilever, isNonFrame) {
    var zs = (r && r.zones) || [];
    var isCoupling = !!r.isCouplingBeam;
    var hMm = (r.geom && r.geom.h) || 500;
    var shortBeam = (r.L && hMm > 0) ? ((r.L * 1000) / hMm <= 4.0) : false;
    var fullEnc = isCoupling || !!isCantilever || shortBeam;
    if (zs.length >= 3 && zs[0].shear && zs[1].shear && zs[2].shear) {
      var st0 = zs[0].shear.stir, st1 = zs[1].shear.stir, st2 = zs[2].shear.stir;
      if (st0 && st1 && st2) {
        var stEnd = (st2.asv_s > st0.asv_s) ? st2 : st0;
        var sEnd = Math.min(st0.s, st2.s);
        var sMid = st1.s;
        var legs = Math.max(stEnd.legs || 2, st1.legs || 2);
        var dSt = Math.max(stEnd.d || 8, st1.d || 8);
        var stTag = (stEnd.tag === "C" || st1.tag === "C") ? "C" : (stEnd.tag || "A");
        // GB 50011 §6.3.3：抗震框架梁非加密区最大间距不应大于加密区间距的 2 倍
        var isSeisFrame = !isNonFrame && r.seismic && r.seismic.id && r.seismic.id !== "none";
        if (isSeisFrame && sMid > sEnd * 2) { sMid = sEnd * 2; }
        var text = (!fullEnc && sEnd < sMid)
          ? (stTag + dSt + "@" + sEnd + "/" + sMid + "(" + legs + ")")
          : (stTag + dSt + "@" + Math.min(sEnd, sMid) + "(" + legs + ")");
        return { text: text, legs: legs, d: dSt, sEnd: sEnd, sMid: fullEnc ? Math.min(sEnd, sMid) : sMid, tag: stTag, fullEnc: fullEnc };
      }
    }
    var stFb = r.stirrup || { legs: 2, d: 8, s: 150, tag: "C", text: "C8@150(2)" };
    return { text: stFb.text || "", legs: stFb.legs || 2, d: stFb.d || 8, sEnd: stFb.s || 150, sMid: stFb.s || 150, tag: stFb.tag || "C", fullEnc: fullEnc };
  }

  // 反算写回后重新同步单根梁全部校核指标（承载力、裂缝、挠度、底顶比、ok）
  function refreshBeamAfterPingfa(r) {
    if (!r || !r.zones || r.zones.length < 3) { return; }
    var geom = r.geom, cc = r.cc, rb = r.rb, env = r.env, seismic = r.seismic || SEISMIC_COL.none;
    var b = geom.b, h = geom.h, c = geom.c;
    r.zones.forEach(function (z) {
      z.top.asDist = z.top.bar.asDist;
      z.top.h0 = Math.max(50, h - z.top.bar.asDist);
      z.top.rhoReal = z.top.bar.area / Math.max(b * h, 1e-9);
      z.bot.asDist = z.bot.bar.asDist;
      z.bot.h0 = Math.max(50, h - z.bot.bar.asDist);
      z.bot.rhoReal = z.bot.bar.area / Math.max(b * h, 1e-9);
      evalBeamCapacity(z.top, z.bot.bar.area, z.bot.bar.asDist, b, cc, rb);
      evalBeamCapacity(z.bot, z.top.bar.area, z.top.bar.asDist, b, cc, rb);
      z.crackTop = calcCrackWidth(z.forces.top.Mq, b, h, z.top.h0, c, z.top.bar, cc, rb, env.wLim);
      z.crackBot = calcCrackWidth(z.forces.bot.Mq, b, h, z.bot.h0, c, z.bot.bar, cc, rb, env.wLim);
      z.crack = z.crackTop.wmax >= z.crackBot.wmax ? Object.assign({ side: "top" }, z.crackTop) : Object.assign({ side: "bot" }, z.crackBot);
      var botTopMin = (z.isEndZone && seismic && seismic.beamBotTopMin > 0 && z.forces.top.Md > 1e-4) ? seismic.beamBotTopMin : 0;
      z.botTopMin = botTopMin;
      z.botTopRatio = z.bot.bar.area / Math.max(z.top.bar.area, 1e-9);
      z.botTopOk = !(botTopMin > 0) || (z.botTopRatio + 1e-6 >= botTopMin);
      z.ok = z.top.ok && z.bot.ok && z.botTopOk && z.shear.ok && z.crackTop.ok && z.crackBot.ok;
    });
    var deflRes = calcBeamDeflection(r.L, geom, r.zones[1], cc, rb,
      r.zones[1].forces.bot.Mk, r.zones[1].forces.bot.Mq, r._elasticDeflK_mm || (r.deflDetail && r.deflDetail.elasticDeflK) || 0);
    r.deflDetail = deflRes;
    r.defl = deflRes.val;
    r.deflAllow = deflRes.lim;
    r.deflOk = deflRes.ok;

    var topBars3 = r.zones.map(function (z) { return z.top.bar; });
    var botBars3 = r.zones.map(function (z) { return z.bot.bar; });
    var realTop = topBars3.reduce(function (a, b2) { return b2.area > a.area ? b2 : a; }, topBars3[0]);
    var realBot = botBars3.reduce(function (a, b2) { return b2.area > a.area ? b2 : a; }, botBars3[0]);
    var worstCrack = r.zones.map(function (z) { return z.crack; }).reduce(function (a, b2) { return b2.wmax > a.wmax ? b2 : a; }, r.zones[0].crack);
    var worstEtaM = Math.max.apply(null, r.zones.map(function (z) { return Math.max(z.top.etaM, z.bot.etaM); }));
    var worstEtaV = Math.max.apply(null, r.zones.map(function (z) { return z.shear.etaV; }));

    r.topBars3 = topBars3;
    r.botBars3 = botBars3;
    r.asRealTop = realTop;
    r.asRealBot = realBot;
    r.asReal = { text: realBot.text, area: realTop.area + realBot.area, n: realBot.n, d: realBot.d };
    r.h0 = r.zones[1].bot.h0;
    r.over = r.zones.some(function (z) { return z.top.overLimit || z.bot.overLimit; });
    r.crack = worstCrack.wmax;
    r.bendCapOk = r.zones.every(function (z) { return z.top.capOk && z.bot.capOk; });
    r.bendOk = r.zones.every(function (z) { return z.top.ok && z.bot.ok && z.botTopOk !== false; });
    r.shearOk = r.zones.every(function (z) { return z.shear.ok; });
    r.crackOk = r.zones.every(function (z) { return z.crackTop.ok && z.crackBot.ok; });
    r.torsionOk = !r.torsion || !!r.torsion.ok;
    var cplOk = !(r.couplingInfo && r.couplingInfo.overShear);
    r.ok = r.bendOk && r.shearOk && r.crackOk && r.deflOk && r.torsionOk && cplOk;
    var marginB = Math.min(1 - Math.max(worstEtaM, worstEtaV), deflRes.ok ? (deflRes.lim / Math.max(deflRes.val, 1e-9) - 1) : -1);
    r.margin = isFinite(marginB) ? marginB : 1;
  }

  /**
   * YJK 级连续梁（含单跨梁）22G101-1 平法全链协调选筋算法
   * 核心保证：
   *  1. 集中标注上部通长筋（默认 2 根角筋 + 多肢箍自动配架立筋 +(nCd)）与全部原位支座/跨中上部纵筋严格匹配；
   *  2. 集中标注下部通长筋（默认 2 根角筋；或切换逐跨原位模式）与全部跨下部纵筋严格匹配，并满足箍筋肢数与梁端底顶比；
   *  3. 抗震一、二级框架梁严格满足 GB 50011 §6.3.4 通长筋 ≥ 2C14 且 ≥ 1/4 两端最大配筋面积；
   *  4. 同排大小直径搭配级差 ≤ maxDiaStep（默认 2 级且 ≤ 6mm），角筋在前用 "+" 联结，多排每排 ≥ 2 根且外排 ≥ 内排；
   *  5. 中间支座默认取大拉通归并（可配置非对称分标）；腹板高度 hw ≥ 450mm 自动配置构造腰筋 G，受扭配置 N；
   *  6. 协调选筋结果写回全部跨截面，实时反算 Mu / 裂缝(deq) / 挠度 / 受压区高度 / 底顶比，图算 100% 一致！
   */
  function coordinateBeamChainPingfa(chainItems, chainMeta) {
    if (!chainItems || !chainItems.length) { return null; }
    chainMeta = chainMeta || {};
    var pfOpts = Object.assign(extractPingfaOpts({}), chainMeta.pingfaOpts || {});
    var nSpans = chainItems.length;
    var firstR = chainItems[0].r;
    var rb = firstR.rb || REBAR.HRB400;
    var tag = rb.tag || "C";
    var seismic = firstR.seismic || SEISMIC_COL.none;
    var isCoupling = !!chainItems[0].isCoupling || !!firstR.isCouplingBeam;
    var isPureCant = (chainMeta.prefix === "XL");
    var isNonFrame = !!chainMeta.isNonFrame || chainMeta.prefix === "L" || isPureCant;
    var isSeis12 = !isNonFrame && (seismic.id === "g1" || seismic.id === "g2");
    var isSeisAny = !isNonFrame && seismic.id && seismic.id !== "none";
    var colAncInfo = calcMaxBarDiaForColumn(
      chainMeta.hcIntMm || 0, chainMeta.hcEndMm || 0,
      (firstR.env && firstR.env.cCol) || 25,
      firstR.cc, rb, seismic, isNonFrame
    );
    var dMaxColUse = (pfOpts.colDiaLimit !== false && colAncInfo.dMax > 0) ? colAncInfo.dMax : 32;
    var userMaxDia = (firstR.geom && firstR.geom.maxBarDia > 0) ? Number(firstR.geom.maxBarDia) : 32;
    var diaOpts = {
      minBarDia: Math.max(Number((firstR.geom && firstR.geom.minBarDia) || 12), isSeis12 ? 14 : 12),
      maxBarDia: userMaxDia
    };
    var allowedDias = filterBarDias(BEAM_DIAS, diaOpts);
    var colLimitedDias = allowedDias.filter(function (d) { return d <= dMaxColUse; });
    if (!colLimitedDias.length) { colLimitedDias = allowedDias; }

    // 1. 各跨箍筋规格与整梁集中标注箍筋（众数，同频取更密/更大肢数）
    var spanStirs = chainItems.map(function (it) {
      return formatSpanStirrupPingfa(it.r, it.isCantilever, isNonFrame);
    });
    var stirFreq = {}, cenStirObj = spanStirs[0], bestStirF = 0;
    spanStirs.forEach(function (st) {
      stirFreq[st.text] = (stirFreq[st.text] || 0) + 1;
      if (stirFreq[st.text] > bestStirF || (stirFreq[st.text] === bestStirF && st.legs > cenStirObj.legs)) {
        bestStirF = stirFreq[st.text];
        cenStirObj = st;
      }
    });
    var cenStir = cenStirObj.text;

    // 辅助：按链方向取跨首/跨中/跨尾的原始 zone 引用（处理 rev 翻转）
    function getSpanZone(si, pos) {
      var it = chainItems[si];
      var zs = it.r.zones;
      if (pos === "mid") { return zs[1]; }
      if (pos === "start") { return it.rev ? zs[2] : zs[0]; }
      return it.rev ? zs[0] : zs[2];
    }
    function hasManualZone(si, pos, sideKey) {
      var it = chainItems[si];
      var ov = it.r.overrides || {};
      var z = getSpanZone(si, pos);
      var ovZ = ov.zones && z && ov.zones[z.key];
      if (!ovZ) { return false; }
      return sideKey === "top" ? (ovZ.topN > 0 && ovZ.topD > 0) : (ovZ.botN > 0 && ovZ.botD > 0);
    }

    // 1B. 专项分支：剪力墙连梁 LL（22G101-1 & JGJ 3 §7.2.26：全长贯通纵筋、无支座截断原位标注、全长加密箍筋、腰筋与交叉斜筋）
    if (isCoupling && nSpans === 1) {
      var itLL = chainItems[0], rLL = itLL.r, zsLL = rLL.zones;
      var maxTopLL = Math.max(zsLL[0].top.asNeed || 0, zsLL[1].top.asNeed || 0, zsLL[2].top.asNeed || 0);
      var maxBotLL = Math.max(zsLL[0].bot.asNeed || 0, zsLL[1].bot.asNeed || 0, zsLL[2].bot.asNeed || 0);
      // 抗震连梁上下受力往复对称，若差值在 25% 内按对称纵筋统一选配
      if (Math.max(maxTopLL, maxBotLL) <= Math.max(1, Math.min(maxTopLL, maxBotLL)) * 1.25) {
        maxTopLL = maxBotLL = Math.max(maxTopLL, maxBotLL);
      }
      var dStirLL = (zsLL[0].shear && zsLL[0].shear.stir && zsLL[0].shear.stir.d) || 8;
      var legsLL = Math.max(cenStirObj.legs || 2, 2);
      function pickFullSpanBar(asNeedF, isTopF) {
        var bestF = null;
        for (var diF = 0; diF < allowedDias.length; diF++) {
          var candF = pickMatchedBeamBars(asNeedF, { n: 2, d: allowedDias[diF] }, {
            tag: tag, b: rLL.geom.b, h: rLL.geom.h, c: rLL.geom.c, dStir: dStirLL, isTop: isTopF,
            stirLegs: legsLL, minOuterBars: legsLL >= 4 ? legsLL : 2,
            allowMixedDia: pfOpts.allowMixedDia, maxDiaStep: pfOpts.maxDiaStep,
            diaOpts: diaOpts, maxRho: rLL.geom.beamMaxRho,
            cc: rLL.cc, rb: rLL.rb, env: rLL.env,
            Md: Math.max.apply(null, zsLL.map(function (z) { return (isTopF ? z.forces.top.Md : z.forces.bot.Md) || 0; })),
            Mq: Math.max.apply(null, zsLL.map(function (z) { return (isTopF ? z.forces.top.Mq : z.forces.bot.Mq) || 0; })),
            xiLim: zsLL[0][isTopF ? "top" : "bot"].xiLim,
            slsControl: rLL.geom.slsControlRebar !== false
          });
          if (!bestF || (candF.spacingOk && !bestF.spacingOk) ||
              (candF.spacingOk === bestF.spacingOk && candF.area * (1 + (candF.rowCount - 1) * 0.18 + (candF.isMixed ? 0.08 : 0)) < bestF.area * (1 + (bestF.rowCount - 1) * 0.18 + (bestF.isMixed ? 0.08 : 0)))) {
            bestF = candF;
          }
        }
        return bestF || pickBeamBars(asNeedF, tag, rLL.geom.b, rLL.geom.c, dStirLL, isTopF, diaOpts);
      }
      var topBarLL = hasManualZone(0, "mid", "top") ? zsLL[1].top.bar : pickFullSpanBar(maxTopLL, true);
      var botBarLL = hasManualZone(0, "mid", "bot") ? zsLL[1].bot.bar : pickFullSpanBar(maxBotLL, false);
      zsLL.forEach(function (z) {
        var ovZ = (rLL.overrides && rLL.overrides.zones && rLL.overrides.zones[z.key]) || null;
        if (!(ovZ && ovZ.topN > 0)) { z.top.bar = topBarLL; }
        if (!(ovZ && ovZ.botN > 0)) { z.bot.bar = botBarLL; }
      });
      refreshBeamAfterPingfa(rLL);
      var wLL = calcBeamWaistRebar(rLL.geom.b, rLL.geom.h, itLL.hSlab || 0, rLL.torsion, rLL.rb, pfOpts, cenStirObj.sMid);
      rLL.waist = wLL;
      var dimLL = Math.round(rLL.geom.b) + "×" + Math.round(rLL.geom.h);
      var codeLL = chainMeta.code || ("LL" + (rLL.mid != null ? rLL.mid : "") + "(1)");
      var topTxtLL = fmtPingfaBar(topBarLL, true), botTxtLL = fmtPingfaBar(botBarLL, false);
      var contLL = topTxtLL + "; " + botTxtLL;
      var diagLL = (rLL.couplingInfo && rLL.couplingInfo.needDiagRebar && rLL.couplingInfo.diagText) ? rLL.couplingInfo.diagText : "";
      var waistLL = wLL ? wLL.text : "";
      var extraLL = [waistLL, diagLL].filter(Boolean).join(" ");
      var cenLinesLL = [{ text: codeLL + " " + dimLL, role: "head" }];
      if (cenStir) { cenLinesLL.push({ text: cenStir, role: "stir" }); }
      cenLinesLL.push({ text: contLL, role: "cont" });
      if (extraLL) { cenLinesLL.push({ text: extraLL, role: "extra" }); }
      var ancLL = calcAnchorageLengths(rLL.cc, rb, seismic, Math.max(topBarLL.dMax || 16, botBarLL.dMax || 16));
      var detLL = {
        lne: "全长加密（连梁）", lab: ancLL.lab, laE: Math.max(600, ancLL.laE),
        bendStraight: ancLL.bendStraight, negLen1: "全长贯通伸入墙肢≥max(laE,600)", negLen2: "—",
        erectLap: "—", waistTie: wLL ? wLL.tieText : "—", colAnchorage: { ok: true, note: "连梁纵筋直锚入剪力墙肢 ≥ max(laE, 600mm)" }
      };
      var chLL = {
        chainId: chainMeta.chainId || ("CH_" + codeLL), code: codeLL, prefix: "LL", spanTag: chainMeta.spanTag || "(1)",
        dim: dimLL, cenStirrup: cenStir, topCont: topTxtLL, topContMain: topTxtLL,
        topContSpec: { n: topBarLL.n, d: topBarLL.d, area: topBarLL.area }, topErect: "",
        botCont: botTxtLL, botContSpec: { n: botBarLL.n, d: botBarLL.d, area: botBarLL.area },
        contLine: contLL, cenWaist: waistLL, cenDiag: diagLL, cenExtra: extraLL,
        centralLines: cenLinesLL, supportTops: ["", ""],
        supportDetails: [{ merged: true, text: "", left: "", right: "" }, { merged: true, text: "", left: "", right: "" }],
        spanInSitu: [{ midTop: "", midBot: "", stirrup: "", waist: "", dim: "", extra: "" }],
        intersections: [], detailing: detLL, memberIds: [itLL.mid],
        checks: { topContMatched: true, botContMatched: true, topQuarterRuleOk: true, botQuarterRuleOk: true, erectBarsAdded: false, colAnchorageOk: true, rowRuleOk: topBarLL.rowRuleOk !== false && botBarLL.rowRuleOk !== false }
      };
      rLL.pingfa = {
        chainId: chLL.chainId, chainSpanIndex: 0, chainSpanCount: 1, chainRev: false,
        code: codeLL, prefix: "LL", spanTag: chLL.spanTag, dim: dimLL, head: codeLL + " " + dimLL,
        stirrup: cenStir, cenStirrup: cenStir, topCont: topTxtLL, topContMain: topTxtLL, topContSpec: chLL.topContSpec, topErect: "",
        botCont: botTxtLL, botContSpec: chLL.botContSpec, contLine: contLL,
        leftTop: "", midTop: "", rightTop: "", midBot: "", leftBot: "", rightBot: "",
        waist: waistLL, waistDetail: wLL, diag: diagLL, extraLine: extraLL,
        centerLine: [codeLL + " " + dimLL, cenStir, contLL, extraLL].filter(Boolean).join("  "),
        inSituText: "", summary: [codeLL + " " + dimLL, cenStir, contLL, extraLL].filter(Boolean).join("  "),
        intersections: [], detailing: detLL, checks: chLL.checks, chain: chLL
      };
      return chLL;
    }

    // 2. 构建支座上部需求站位（vi = 0 .. nSpans）与各跨跨中上部需求站位
    //    注意：悬挑跨自由端（leftCant 的 vi=0 或 rightCant 的 vi=nSpans）绝不标注支座负筋！
    var isLeftFreeTip = !!(chainMeta.leftCant || (isPureCant && chainMeta.freeTipSide === "left"));
    var isRightFreeTip = !!(chainMeta.rightCant || (isPureCant && chainMeta.freeTipSide === "right"));
    var supportStations = [];
    for (var vi = 0; vi <= nSpans; vi++) {
      var lSpan = vi > 0 ? (vi - 1) : -1;
      var rSpan = vi < nSpans ? vi : -1;
      var isFreeTip = (vi === 0 && isLeftFreeTip) || (vi === nSpans && isRightFreeTip);
      var lZ = lSpan >= 0 ? getSpanZone(lSpan, "end") : null;
      var rZ = rSpan >= 0 ? getSpanZone(rSpan, "start") : null;
      var lMan = lSpan >= 0 ? hasManualZone(lSpan, "end", "top") : false;
      var rMan = rSpan >= 0 ? hasManualZone(rSpan, "start", "top") : false;
      var lNeed = lZ ? Math.max(lZ.top.asNeed || 0, lMan ? lZ.top.bar.area : 0) : 0;
      var rNeed = rZ ? Math.max(rZ.top.asNeed || 0, rMan ? rZ.top.bar.area : 0) : 0;

      // 中间支座合并判别：YJK 默认取大拉通归并；关闭时仅在两侧需求相差 > 1.35 倍且均非零时分两侧标注
      var isInterior = (lSpan >= 0 && rSpan >= 0);
      var canMerge = isInterior && !lMan && !rMan && (
        pfOpts.mergeSupport ||
        Math.max(lNeed, rNeed) <= Math.max(1, Math.min(lNeed, rNeed)) * 1.35
      );
      supportStations.push({
        vi: vi,
        isFreeTip: isFreeTip,
        isInterior: isInterior,
        merged: canMerge,
        lSpan: lSpan, rSpan: rSpan,
        lZ: lZ, rZ: rZ,
        lMan: lMan, rMan: rMan,
        lNeed: lNeed, rNeed: rNeed
      });
    }

    // 3. 联合寻优上部通长筋（默认 2 根角筋 2C dT）与全部支座/跨中上部匹配纵筋
    var dTMinCode = isSeis12 ? 14 : 12;
    var candDTs = allowedDias.filter(function (d) { return d >= dTMinCode; });
    if (!candDTs.length) { candDTs = [allowedDias[allowedDias.length - 1] || 14]; }
    var nTopCont = 2;
    if (pfOpts.topContCount === "auto") {
      var minBChain = Math.min.apply(null, chainItems.map(function (it) { return it.r.geom.b; }));
      var minMidTopNeed = Math.min.apply(null, chainItems.map(function (it) { return it.r.zones[1].top.asNeed || 0; }));
      var dTopMaxAllow = allowedDias[allowedDias.length - 1] || 25;
      if (minBChain >= 550 && minMidTopNeed > 2 * Math.PI * dTopMaxAllow * dTopMaxAllow * 0.25) {
        nTopCont = 4;
      }
    }

    var totalChainLen = chainItems.reduce(function (s, it) { return s + Math.max(0.5, it.lenM || it.r.L || 4); }, 0);
    var bestTopPlan = null;

    function solveZoneTopWithCont(spanIdx, z, contSpec) {
      var it = chainItems[spanIdx];
      var r = it.r;
      var dStirZ = (z.shear && z.shear.stir && z.shear.stir.d) || 8;
      var legsZ = Math.max((z.shear && z.shear.stir && z.shear.stir.legs) || 2, cenStirObj.legs || 2);
      return pickMatchedBeamBars(z.top.asNeed || 0, contSpec, {
        tag: tag, b: r.geom.b, h: r.geom.h, c: r.geom.c, dStir: dStirZ, isTop: true,
        stirLegs: legsZ,
        dMaxCol: dMaxColUse,
        minOuterBars: (legsZ >= 4) ? legsZ : 2,
        allowMixedDia: pfOpts.allowMixedDia,
        maxDiaStep: pfOpts.maxDiaStep,
        diaOpts: diaOpts,
        maxRho: r.geom.beamMaxRho,
        cc: r.cc, rb: r.rb, env: r.env,
        Md: z.forces.top.Md, Mq: z.forces.top.Mq,
        xiLim: z.top.xiLim,
        asCompReal: z.bot.bar.area, aspComp: z.bot.bar.asDist,
        slsControl: r.geom.slsControlRebar !== false
      });
    }

    for (var ti = 0; ti < candDTs.length; ti++) {
      var dT = candDTs[ti];
      var contTopSpec = { n: nTopCont, d: dT };
      var aTopCont = nTopCont * Math.PI * dT * dT * 0.25;
      var supBars = [];
      var midTopBars = [];
      var maxEndTopArea = aTopCont;
      var allFeasible = true;
      var extraSteelVol = 0; // mm²·m
      var mixCount = 0, row2Count = 0, row3Count = 0, upDiaCount = 0;

      // 3a. 求解全部支座上部纵筋
      for (var svi = 0; svi < supportStations.length; svi++) {
        var st = supportStations[svi];
        var resSup = { merged: st.merged, leftBar: null, rightBar: null };
        if (st.merged) {
          var refSpan = st.lNeed >= st.rNeed ? st.lSpan : st.rSpan;
          var refR = chainItems[refSpan].r;
          var bMinSup = Math.min(chainItems[st.lSpan].r.geom.b, chainItems[st.rSpan].r.geom.b);
          var hMinSup = Math.min(chainItems[st.lSpan].r.geom.h, chainItems[st.rSpan].r.geom.h);
          var dStirSup = Math.max((st.lZ.shear.stir && st.lZ.shear.stir.d) || 8, (st.rZ.shear.stir && st.rZ.shear.stir.d) || 8);
          var needSup = Math.max(st.lNeed, st.rNeed);
          var MdSup = Math.max(st.lZ.forces.top.Md || 0, st.rZ.forces.top.Md || 0);
          var MqSup = Math.max(st.lZ.forces.top.Mq || 0, st.rZ.forces.top.Mq || 0);
          var xiSup = Math.min(st.lZ.top.xiLim || 0.5, st.rZ.top.xiLim || 0.5);
          var compSup = Math.min(st.lZ.bot.bar.area, st.rZ.bot.bar.area);
          var legsSup = Math.max((st.lZ.shear.stir && st.lZ.shear.stir.legs) || 2, (st.rZ.shear.stir && st.rZ.shear.stir.legs) || 2, cenStirObj.legs || 2);
          var barM = pickMatchedBeamBars(needSup, contTopSpec, {
            tag: tag, b: bMinSup, h: hMinSup, c: refR.geom.c, dStir: dStirSup, isTop: true,
            stirLegs: legsSup,
            dMaxCol: dMaxColUse,
            minOuterBars: (legsSup >= 4) ? legsSup : 2,
            allowMixedDia: pfOpts.allowMixedDia, maxDiaStep: pfOpts.maxDiaStep,
            diaOpts: diaOpts, maxRho: refR.geom.beamMaxRho,
            cc: refR.cc, rb: refR.rb, env: refR.env,
            Md: MdSup, Mq: MqSup, xiLim: xiSup,
            asCompReal: compSup, aspComp: Math.max(st.lZ.bot.bar.asDist, st.rZ.bot.bar.asDist),
            slsControl: refR.geom.slsControlRebar !== false
          });
          resSup.leftBar = barM;
          resSup.rightBar = barM;
          if (!barM.spacingOk || barM.area + 1e-6 < needSup) { allFeasible = false; }
          if (barM.area > maxEndTopArea) { maxEndTopArea = barM.area; }
          var lLen = chainItems[st.lSpan].lenM || 4, rLen = chainItems[st.rSpan].lenM || 4;
          extraSteelVol += Math.max(0, barM.area - aTopCont) * (0.33 * (lLen + rLen));
          if (barM.isMixed) { mixCount++; if (barM.contMatch && barM.contMatch.dAdd > dT) { upDiaCount++; } }
          if (barM.rowCount === 2) { row2Count++; }
          else if (barM.rowCount >= 3) { row3Count++; }
        } else {
          if (st.lSpan >= 0) {
            var bL = st.lMan ? st.lZ.top.bar : solveZoneTopWithCont(st.lSpan, st.lZ, contTopSpec);
            resSup.leftBar = bL;
            if (!st.lMan && (!bL.spacingOk || bL.area + 1e-6 < st.lNeed)) { allFeasible = false; }
            if (bL.area > maxEndTopArea) { maxEndTopArea = bL.area; }
            extraSteelVol += Math.max(0, bL.area - aTopCont) * (0.36 * (chainItems[st.lSpan].lenM || 4));
            if (bL.isMixed) { mixCount++; if (bL.contMatch && bL.contMatch.dAdd > dT) { upDiaCount++; } }
            if (bL.rowCount === 2) { row2Count++; } else if (bL.rowCount >= 3) { row3Count++; }
          }
          if (st.rSpan >= 0) {
            var bR = st.rMan ? st.rZ.top.bar : solveZoneTopWithCont(st.rSpan, st.rZ, contTopSpec);
            resSup.rightBar = bR;
            if (!st.rMan && (!bR.spacingOk || bR.area + 1e-6 < st.rNeed)) { allFeasible = false; }
            if (bR.area > maxEndTopArea) { maxEndTopArea = bR.area; }
            extraSteelVol += Math.max(0, bR.area - aTopCont) * (0.36 * (chainItems[st.rSpan].lenM || 4));
            if (bR.isMixed) { mixCount++; if (bR.contMatch && bR.contMatch.dAdd > dT) { upDiaCount++; } }
            if (bR.rowCount === 2) { row2Count++; } else if (bR.rowCount >= 3) { row3Count++; }
          }
        }
        supBars.push(resSup);
      }

      // 3b. 求解各跨跨中上部纵筋（悬挑跨按 22G101-1 §8.9 由根部支座负筋贯通至悬挑端，不另设冲突跨中上筋）
      for (var msi = 0; msi < nSpans; msi++) {
        var zMid = getSpanZone(msi, "mid");
        var midMan = hasManualZone(msi, "mid", "top");
        var bMidT = midMan ? zMid.top.bar : solveZoneTopWithCont(msi, zMid, contTopSpec);
        if (!midMan && chainItems[msi].isCantilever) {
          var cantRootBar = (msi === 0 && isLeftFreeTip) ? (supBars[1] && supBars[1].leftBar)
            : (supBars[msi] && supBars[msi].rightBar);
          if (cantRootBar && cantRootBar.area + 1e-6 >= (zMid.top.asNeed || 0)) {
            bMidT = cantRootBar;
          }
        }
        midTopBars.push(bMidT);
        if (!midMan && (!bMidT.spacingOk || bMidT.area + 1e-6 < (zMid.top.asNeed || 0))) { allFeasible = false; }
        extraSteelVol += Math.max(0, bMidT.area - aTopCont) * (0.50 * (chainItems[msi].lenM || 4));
        if (bMidT.isMixed) { mixCount++; }
        if (bMidT.rowCount === 2) { row2Count++; } else if (bMidT.rowCount >= 3) { row3Count++; }
      }

      // 3c. GB 50011 §6.3.4-1：一、二级抗震框架梁沿梁全长顶面通长筋 >= max(2C14, 1/4 * maxEndTopArea)
      //     GB 50011 §6.3.4-3 & 22G101-1：同时检验贯通中柱 d <= hc/20 与端支座弯锚 0.4*labE <= hc - c_col
      var quarterOk = !isSeis12 || (aTopCont + 1e-6 >= 0.25 * maxEndTopArea);
      var colAncTopOk = (dT <= dMaxColUse) && supBars.every(function (sb) {
        return (!sb.leftBar || sb.leftBar.dMax <= dMaxColUse) && (!sb.rightBar || sb.rightBar.dMax <= dMaxColUse);
      });
      var totalSteelVol = aTopCont * totalChainLen + extraSteelVol;
      var costT = totalSteelVol * (1 + 0.025 * mixCount + 0.06 * row2Count + 0.18 * row3Count + 0.015 * upDiaCount + (colAncTopOk ? 0 : 0.45));
      var planT = {
        nCont: nTopCont, dCont: dT, areaCont: aTopCont,
        supBars: supBars, midTopBars: midTopBars,
        maxEndTopArea: maxEndTopArea,
        quarterOk: quarterOk, colAncOk: colAncTopOk, allFeasible: allFeasible,
        cost: costT
      };
      var planTScoreOk = planT.allFeasible && planT.quarterOk && planT.colAncOk;
      var bestTScoreOk = bestTopPlan && bestTopPlan.allFeasible && bestTopPlan.quarterOk && bestTopPlan.colAncOk;
      if (!bestTopPlan ||
          (planTScoreOk && !bestTScoreOk) ||
          (planTScoreOk === bestTScoreOk &&
           ((planT.quarterOk && !bestTopPlan.quarterOk) ||
            (planT.quarterOk === bestTopPlan.quarterOk && planT.cost < bestTopPlan.cost - 1e-6)))) {
        bestTopPlan = planT;
      }
    }

    // 3d. 先把上部纵筋写回各跨支座/跨中（跳过手改截面），用于精确计算梁端抗震底顶比与受压区高度需求
    for (var swi = 0; swi < supportStations.length; swi++) {
      var stW = supportStations[swi], sbW = bestTopPlan.supBars[swi];
      if (stW.lSpan >= 0 && !stW.lMan && sbW.leftBar) { stW.lZ.top.bar = sbW.leftBar; }
      if (stW.rSpan >= 0 && !stW.rMan && sbW.rightBar) { stW.rZ.top.bar = sbW.rightBar; }
    }
    for (var mwi = 0; mwi < nSpans; mwi++) {
      if (!hasManualZone(mwi, "mid", "top") && bestTopPlan.midTopBars[mwi]) {
        getSpanZone(mwi, "mid").top.bar = bestTopPlan.midTopBars[mwi];
      }
    }

    // 3e. 多肢箍架立筋（22G101-1 §4.2.3）：当箍筋肢数 > 通长筋根数时自动配置 +(nErect C dErect)
    var nErect = Math.max(0, (cenStirObj.legs || 2) - bestTopPlan.nCont);
    var dErect = Math.min(bestTopPlan.dCont, Math.max(12, pfOpts.erectDia || 12));
    var topContMainStr = bestTopPlan.nCont + tag + bestTopPlan.dCont;
    var topErectStr = nErect > 0 ? ("(" + nErect + tag + dErect + ")") : "";
    var topContStr = topErectStr ? (topContMainStr + "+" + topErectStr) : topContMainStr;

    // 4. 联合寻优下部通长筋（默认 2 根角筋 2C dB）与各跨通长下部纵筋
    //    先基于最终上部支座实配面积重算各跨下部包络需求（满足跨中正弯矩、支座反转正弯矩、抗震梁端底顶比、受压筋需求、裂缝与挠度）
    var spanBotDemands = chainItems.map(function (it, si) {
      var r = it.r;
      var zs = r.zones;
      var needMax = 0, MdMax = 0, MqMax = 0, xiMinB = 1.0;
      zs.forEach(function (z) {
        var topAreaNow = z.top.bar.area;
        var h0TopNow = Math.max(50, r.geom.h - z.top.bar.asDist);
        var compForXi = (z.forces.top.Md > 1e-4)
          ? Math.max(0, (r.rb.fy * topAreaNow - r.cc.a1 * r.cc.fc * r.geom.b * z.top.xiLim * h0TopNow) / Math.max(r.rb.fyp, 1e-9))
          : 0;
        var seisBotMin = (z.isEndZone && !isNonFrame && seismic && seismic.beamBotTopMin > 0 && z.forces.top.Md > 1e-4)
          ? (seismic.beamBotTopMin * topAreaNow) : 0;
        var zNeed = Math.max(z.bot.asNeed || 0, z.top.asCompReq || 0, compForXi, seisBotMin);
        if (zNeed > needMax) { needMax = zNeed; }
        if ((z.forces.bot.Md || 0) > MdMax) { MdMax = z.forces.bot.Md || 0; }
        if ((z.forces.bot.Mq || 0) > MqMax) { MqMax = z.forces.bot.Mq || 0; }
        if (z.bot.xiLim && z.bot.xiLim < xiMinB) { xiMinB = z.bot.xiLim; }
      });
      var dStirMid = (zs[1].shear && zs[1].shear.stir && zs[1].shear.stir.d) || 8;
      var minOuterBot = (spanStirs[si].legs >= 4) ? spanStirs[si].legs : 2;
      return {
        asNeed: needMax,
        Md: MdMax,
        Mq: MqMax,
        xiLim: xiMinB < 1.0 ? xiMinB : zs[1].bot.xiLim,
        dStir: dStirMid,
        minOuterBars: minOuterBot,
        deflCtx: {
          L_m: r.L,
          geom: r.geom,
          topSide: zs[1].top,
          forces: zs[1].forces,
          elasticDeflK_mm: r._elasticDeflK_mm || (r.deflDetail && r.deflDetail.elasticDeflK) || 0
        }
      };
    });

    var botContStr = "", botContMainSpec = null, spanBotBars = [], botQuarterOk = true;
    var dBMinCode = isSeis12 ? 14 : 12;
    var candDBs = allowedDias.filter(function (d) { return d >= dBMinCode; });
    if (!candDBs.length) { candDBs = [allowedDias[allowedDias.length - 1] || 14]; }

    if (pfOpts.botContMode === "both") {
      var nBotCont = 2;
      var bestBotPlan = null;
      for (var bi = 0; bi < candDBs.length; bi++) {
        var dB = candDBs[bi];
        var contBotSpec = { n: nBotCont, d: dB };
        var aBotCont = nBotCont * Math.PI * dB * dB * 0.25;
        var curBars = [];
        var maxBotEndArea = aBotCont;
        var allOkB = true, steelVolB = 0, mixB = 0, r2B = 0, r3B = 0, upB = 0;
        for (var sbi = 0; sbi < nSpans; sbi++) {
          var itB = chainItems[sbi], rB = itB.r, dmB = spanBotDemands[sbi];
          var manMidB = hasManualZone(sbi, "mid", "bot");
          var barB = manMidB ? rB.zones[1].bot.bar : pickMatchedBeamBars(dmB.asNeed, contBotSpec, {
            tag: tag, b: rB.geom.b, h: rB.geom.h, c: rB.geom.c, dStir: dmB.dStir, isTop: false,
            stirLegs: spanStirs[sbi].legs || 2,
            dMaxCol: dMaxColUse,
            allowMixedDia: pfOpts.allowMixedDia, maxDiaStep: pfOpts.maxDiaStep,
            minOuterBars: dmB.minOuterBars,
            diaOpts: diaOpts, maxRho: rB.geom.beamMaxRho,
            cc: rB.cc, rb: rB.rb, env: rB.env,
            Md: dmB.Md, Mq: dmB.Mq, xiLim: dmB.xiLim,
            asCompReal: rB.zones[1].top.bar.area, aspComp: rB.zones[1].top.bar.asDist,
            slsControl: rB.geom.slsControlRebar !== false,
            deflCtx: dmB.deflCtx
          });
          curBars.push(barB);
          if (!manMidB && (!barB.spacingOk || barB.area + 1e-6 < dmB.asNeed)) { allOkB = false; }
          if (barB.area > maxBotEndArea) { maxBotEndArea = barB.area; }
          steelVolB += barB.area * (itB.lenM || rB.L || 4);
          if (barB.isMixed) { mixB++; if (barB.contMatch && barB.contMatch.dAdd > dB) { upB++; } }
          if (barB.rowCount === 2) { r2B++; } else if (barB.rowCount >= 3) { r3B++; }
        }
        var qOkB = !isSeis12 || (aBotCont + 1e-6 >= 0.25 * maxBotEndArea);
        var colAncBotOk = (dB <= dMaxColUse) && curBars.every(function (cb) { return !cb || cb.dMax <= dMaxColUse; });
        var costB = steelVolB * (1 + 0.025 * mixB + 0.06 * r2B + 0.18 * r3B + 0.015 * upB + (colAncBotOk ? 0 : 0.45));
        var planB = { nCont: nBotCont, dCont: dB, areaCont: aBotCont, bars: curBars, quarterOk: qOkB, colAncOk: colAncBotOk, allFeasible: allOkB, cost: costB };
        var planBScoreOk = planB.allFeasible && planB.quarterOk && planB.colAncOk;
        var bestBScoreOk = bestBotPlan && bestBotPlan.allFeasible && bestBotPlan.quarterOk && bestBotPlan.colAncOk;
        if (!bestBotPlan ||
            (planBScoreOk && !bestBScoreOk) ||
            (planBScoreOk === bestBScoreOk &&
             ((planB.quarterOk && !bestBotPlan.quarterOk) ||
              (planB.quarterOk === bestBotPlan.quarterOk && planB.cost < bestBotPlan.cost - 1e-6)))) {
          bestBotPlan = planB;
        }
      }
      botContMainSpec = { n: bestBotPlan.nCont, d: bestBotPlan.dCont, area: bestBotPlan.areaCont };
      botContStr = bestBotPlan.nCont + tag + bestBotPlan.dCont;
      spanBotBars = bestBotPlan.bars;
      botQuarterOk = bestBotPlan.quarterOk;
    } else {
      // 逐跨原位下部模式（集中标注仅写上部通长筋，每跨在跨中原位标注下部纵筋）
      spanBotBars = chainItems.map(function (itB, sbi) {
        var rB = itB.r, dmB = spanBotDemands[sbi];
        if (hasManualZone(sbi, "mid", "bot")) { return rB.zones[1].bot.bar; }
        var bestSingleB = null;
        for (var di2 = 0; di2 < candDBs.length; di2++) {
          var candB = pickMatchedBeamBars(dmB.asNeed, { n: 2, d: candDBs[di2] }, {
            tag: tag, b: rB.geom.b, h: rB.geom.h, c: rB.geom.c, dStir: dmB.dStir, isTop: false,
            allowMixedDia: pfOpts.allowMixedDia, maxDiaStep: pfOpts.maxDiaStep,
            minOuterBars: dmB.minOuterBars,
            diaOpts: diaOpts, maxRho: rB.geom.beamMaxRho,
            cc: rB.cc, rb: rB.rb, env: rB.env,
            Md: dmB.Md, Mq: dmB.Mq, xiLim: dmB.xiLim,
            asCompReal: rB.zones[1].top.bar.area, aspComp: rB.zones[1].top.bar.asDist,
            slsControl: rB.geom.slsControlRebar !== false,
            deflCtx: dmB.deflCtx
          });
          if (!bestSingleB || (candB.spacingOk && !bestSingleB.spacingOk) ||
              (candB.spacingOk === bestSingleB.spacingOk && candB.area * (1 + (candB.rowCount - 1) * 0.16 + (candB.isMixed ? 0.045 : 0)) < bestSingleB.area * (1 + (bestSingleB.rowCount - 1) * 0.16 + (bestSingleB.isMixed ? 0.045 : 0)))) {
            bestSingleB = candB;
          }
        }
        return bestSingleB || rB.zones[1].bot.bar;
      });
    }

    // 4b. 将各跨通长下部纵筋写回该跨 L/M/R 三区段（跳过手改截面），并依据最终纵筋最小直径闭环复核箍筋加密间距（GB 50011 表6.3.3）
    for (var wbi = 0; wbi < nSpans; wbi++) {
      var itW = chainItems[wbi], rW = itW.r, botBarW = spanBotBars[wbi];
      var ovW = rW.overrides || {};
      rW.zones.forEach(function (z) {
        var manB = ovW.zones && ovW.zones[z.key] && ovW.zones[z.key].botN > 0 && ovW.zones[z.key].botD > 0;
        if (!manB && botBarW) { z.bot.bar = botBarW; }
      });
      // 按最终实配纵筋最小直径 dLongMin 同步复核各区段箍筋加密/非加密间距（跳过手改箍筋）
      var dLongMinFinal = 32;
      rW.zones.forEach(function (z) {
        if (z.top && z.top.bar && z.top.bar.dMin < dLongMinFinal) { dLongMinFinal = z.top.bar.dMin; }
        if (z.bot && z.bot.bar && z.bot.bar.dMin < dLongMinFinal) { dLongMinFinal = z.bot.bar.dMin; }
      });
      rW.zones.forEach(function (z) {
        var manS = ovW.zones && ovW.zones[z.key] && ovW.zones[z.key].stirD > 0 && ovW.zones[z.key].stirS > 0;
        if (!manS && z.shear) {
          var newStir = pickStirrupSmart(z.shear.asvNeed, rW.geom.b, z.isEndZone || itW.isCantilever, tag, {
            seismic: seismic, h: rW.geom.h, dLongMin: dLongMinFinal,
            isNonFrame: isNonFrame, isCantilever: !!itW.isCantilever, isCoupling: isCoupling
          });
          if (newStir && newStir.text !== z.shear.stir.text) {
            z.shear.stir = newStir;
            var fyvN = (newStir.tag === "A") ? 270 : Math.min(rb.fy, 360);
            z.shear.fyv = fyvN;
            z.shear.Vs = fyvN * newStir.asv_s * z.shear.h0 / 1000;
            z.shear.Vu = z.shear.Vc + z.shear.Vs;
            z.shear.rhoSvReal = newStir.asv_s / rW.geom.b;
            z.shear.etaV = z.shear.Vd > 1e-6 ? z.shear.Vd / Math.max(z.shear.Vu, 1e-9) : 0;
            z.shear.ok = z.shear.secOk && (z.shear.Vu + 1e-6 >= z.shear.Vd) && (z.shear.rhoSvReal + 1e-9 >= z.shear.rhoSvMin);
          }
        }
      });
      rW.stirrup = rW.zones.map(function (z) { return z.shear.stir; }).reduce(function (a, b2) { return b2.asv_s > a.asv_s ? b2 : a; }, rW.zones[0].shear.stir);
      refreshBeamAfterPingfa(rW);
    }

    // 4c. 箍筋闭环复核后刷新整链集中标注箍筋与架立筋
    spanStirs = chainItems.map(function (it) {
      return formatSpanStirrupPingfa(it.r, it.isCantilever, isNonFrame);
    });
    stirFreq = {}; cenStirObj = spanStirs[0]; bestStirF = 0;
    spanStirs.forEach(function (st) {
      stirFreq[st.text] = (stirFreq[st.text] || 0) + 1;
      if (stirFreq[st.text] > bestStirF || (stirFreq[st.text] === bestStirF && st.legs > cenStirObj.legs)) {
        bestStirF = stirFreq[st.text];
        cenStirObj = st;
      }
    });
    cenStir = cenStirObj.text;
    nErect = Math.max(0, (cenStirObj.legs || 2) - bestTopPlan.nCont);
    dErect = Math.min(bestTopPlan.dCont, Math.max(12, pfOpts.erectDia || 12));
    topErectStr = nErect > 0 ? ("(" + nErect + tag + dErect + ")") : "";
    topContStr = topErectStr ? (topContMainStr + "+" + topErectStr) : topContMainStr;

    // 5. 各跨腰筋计算（抗扭 N 优先；否则 hw >= 450mm 自动配置构造腰筋 G，拉筋间距严格 = 2×非加密区箍筋间距）
    var spanWaists = chainItems.map(function (it, si) {
      var r = it.r;
      var sMidSp = (spanStirs[si] && spanStirs[si].sMid) || 200;
      var wObj = calcBeamWaistRebar(r.geom.b, r.geom.h, it.hSlab || 0, r.torsion, r.rb, pfOpts, sMidSp);
      r.waist = wObj;
      if (wObj && wObj.kind === "N" && r.torsion) { r.torsion.waistText = wObj.text; }
      return wObj ? wObj.text : "";
    });
    var waistValid = spanWaists.filter(Boolean);
    var waistFreq = {}, cenWaist = "", bestWF = 0;
    waistValid.forEach(function (wt) {
      waistFreq[wt] = (waistFreq[wt] || 0) + 1;
      if (waistFreq[wt] > bestWF) { bestWF = waistFreq[wt]; cenWaist = wt; }
    });
    if (waistValid.length < Math.max(1, Math.ceil(nSpans * 0.5))) { cenWaist = ""; }

    var diagValid = chainItems.map(function (it) {
      return (it.r.couplingInfo && it.r.couplingInfo.needDiagRebar && it.r.couplingInfo.diagText) ? it.r.couplingInfo.diagText : "";
    }).filter(Boolean);
    var cenDiag = diagValid.length ? diagValid[0] : "";
    var cenExtra = [cenWaist, cenDiag].filter(Boolean).join(" ");

    // 6. 组装整条连续梁 22G101-1 集中标注（含第 5 项标高高差）+ 逐支座/逐跨原位标注（含纯悬挑 XL、自由悬挑端、非抗震二排底筋不伸入支座）
    var bMm0 = Math.round(firstR.geom.b || 300), hMm0 = Math.round(firstR.geom.h || 500);
    var dim0 = bMm0 + "×" + hMm0;
    var chainCode = chainMeta.code || ((chainMeta.prefix || (isCoupling ? "LL" : "KL")) + (firstR.mid != null ? firstR.mid : "") + (chainMeta.spanTag || ""));
    // 纯悬挑梁 XL：直接以根部受力筋作为集中标注上部纵筋，自由端不标原位负筋
    if (isPureCant && nSpans === 1) {
      var rootVi = isLeftFreeTip ? 1 : 0;
      var rootBarXL = (rootVi === 0 ? bestTopPlan.supBars[0].rightBar : bestTopPlan.supBars[1].leftBar) || bestTopPlan.midTopBars[0];
      if (rootBarXL) {
        topContMainStr = fmtPingfaBar(rootBarXL, true);
        topContStr = topContMainStr;
        bestTopPlan.areaCont = rootBarXL.area;
        bestTopPlan.nCont = rootBarXL.n;
        bestTopPlan.dCont = rootBarXL.d;
      }
    }
    var contLine = (topContStr && botContStr) ? (topContStr + "; " + botContStr) : (topContStr || botContStr || "—");

    // 22G101-1 §4.2.3 第 5 项：梁顶面标高高差 (±0.xxx)
    function fmtElevDiff(dz) {
      if (!isFinite(dz) || Math.abs(dz) < 0.01) { return ""; }
      return "(" + (dz > 0 ? "+" : "") + dz.toFixed(3) + ")";
    }
    var spanElevTags = chainItems.map(function (it) { return fmtElevDiff(it.elevDiff || 0); });
    var nonEmptyElevs = spanElevTags.filter(Boolean);
    var cenElevTag = (nonEmptyElevs.length === nSpans && nonEmptyElevs.every(function (e) { return e === nonEmptyElevs[0]; })) ? nonEmptyElevs[0] : "";

    var centralLines = [{ text: chainCode + " " + dim0, role: "head" }];
    if (cenStir) { centralLines.push({ text: cenStir, role: "stir" }); }
    centralLines.push({ text: contLine, role: "cont" });
    if (cenExtra) { centralLines.push({ text: cenExtra, role: "extra" }); }
    if (cenElevTag) { centralLines.push({ text: cenElevTag, role: "elev" }); }

    // 支座上部原位标注数组（长度 = nSpans + 1；合并支座用字符串，非对称支座用 { left, right }，悬挑自由端绝不标支座负筋）
    var chainSupportTops = [];
    var chainSupportDetails = [];
    for (var pvi = 0; pvi <= nSpans; pvi++) {
      var stP = supportStations[pvi], sbP = bestTopPlan.supBars[pvi];
      if (stP.isFreeTip || isPureCant) {
        chainSupportTops.push("");
        chainSupportDetails.push({ merged: true, text: "", left: "", right: "" });
        continue;
      }
      var lBar = sbP.leftBar, rBar = sbP.rightBar;
      var lIsExtra = !!(lBar && (lBar.area > bestTopPlan.areaCont + 1e-3 || lBar.n > bestTopPlan.nCont || lBar.d !== bestTopPlan.dCont));
      var rIsExtra = !!(rBar && (rBar.area > bestTopPlan.areaCont + 1e-3 || rBar.n > bestTopPlan.nCont || rBar.d !== bestTopPlan.dCont));
      var txtSup = "";
      var detailSup = { merged: true, text: "", left: "", right: "" };
      if (pvi === 0) {
        txtSup = rIsExtra ? fmtPingfaBar(rBar, true) : "";
        detailSup = { merged: true, text: txtSup, left: "", right: txtSup };
      } else if (pvi === nSpans) {
        txtSup = lIsExtra ? fmtPingfaBar(lBar, true) : "";
        detailSup = { merged: true, text: txtSup, left: txtSup, right: "" };
      } else if (stP.merged) {
        txtSup = (lIsExtra || rIsExtra) ? fmtPingfaBar(lBar || rBar, true) : "";
        detailSup = { merged: true, text: txtSup, left: txtSup, right: txtSup };
      } else {
        var lt = lIsExtra ? fmtPingfaBar(lBar, true) : "";
        var rt = rIsExtra ? fmtPingfaBar(rBar, true) : "";
        if (lt && rt && lt === rt) {
          txtSup = lt;
          detailSup = { merged: true, text: lt, left: lt, right: rt };
        } else if (lt || rt) {
          txtSup = lt && rt ? (lt + " | " + rt) : (lt || rt);
          detailSup = { merged: false, text: txtSup, left: lt, right: rt };
        }
      }
      chainSupportTops.push(txtSup);
      chainSupportDetails.push(detailSup);
    }

    // 22G101-1 §4.2.4 可选非抗震下部二排纵筋不伸入支座 (-n) 标注（如 6C20 2(-2)/4）
    function fmtBotWithOptionalCutoff(botBar, rSpan) {
      if (!botBar) { return ""; }
      var baseTxt = fmtPingfaBar(botBar, false);
      if (!(pfOpts.botCutoff && isNonFrame && !botBar.isMixed && botBar.rowCount === 2 && botBar.rows.length === 2)) {
        return baseTxt;
      }
      var r0 = botBar.rows[0], r1 = botBar.rows[1];
      var aOuter = r0 * Math.PI * botBar.d * botBar.d * 0.25;
      var endNeedMax = Math.max((rSpan.zones[0].bot.asNeed || 0), (rSpan.zones[2].bot.asNeed || 0), botBar.area / 3);
      if (r0 >= 2 && r1 >= 2 && aOuter + 1e-3 >= endNeedMax) {
        return botBar.n + (botBar.tag || tag) + botBar.d + " " + r1 + "(-" + r1 + ")/" + r0;
      }
      return baseTxt;
    }

    // 各跨原位标注数组（跨中上部、跨中下部、局部差异箍筋/腰筋/截面/标高高差）
    var chainSpanInSitu = chainItems.map(function (it, si) {
      var r = it.r;
      var midT = bestTopPlan.midTopBars[si];
      var midTopTxt = (!isPureCant && !it.isCantilever && midT && (midT.area > bestTopPlan.areaCont + 1e-3 || midT.n > bestTopPlan.nCont || midT.d !== bestTopPlan.dCont))
        ? fmtPingfaBar(midT, true) : "";
      var botB = spanBotBars[si];
      var midBotTxt = "";
      if (pfOpts.botContMode === "inSitu") {
        midBotTxt = fmtBotWithOptionalCutoff(botB, r);
      } else if (botB && botContMainSpec && (botB.area > botContMainSpec.area + 1e-3 || botB.n > botContMainSpec.n || botB.d !== botContMainSpec.d)) {
        midBotTxt = fmtBotWithOptionalCutoff(botB, r);
      }
      var ovStir = (spanStirs[si].text && spanStirs[si].text !== cenStir) ? spanStirs[si].text : "";
      var ovWaist = (spanWaists[si] && spanWaists[si] !== cenWaist) ? spanWaists[si] : "";
      var bS = Math.round(r.geom.b || 300), hS = Math.round(r.geom.h || 500);
      var dimS = bS + "×" + hS;
      var ovDim = (dimS !== dim0) ? dimS : "";
      var ovElev = (spanElevTags[si] && spanElevTags[si] !== cenElevTag) ? spanElevTags[si] : "";
      return {
        midTop: midTopTxt,
        midBot: midBotTxt,
        stirrup: ovStir,
        waist: ovWaist,
        dim: ovDim,
        elev: ovElev,
        extra: [ovDim, ovStir, ovWaist, ovElev].filter(Boolean).join(" ")
      };
    });

    // 6B. 规范施工详图构造参数汇总（22G101-1：加密区长度、锚固长度、截断长度、柱宽锚固校验、拉筋）
    var maxDiaChain = bestTopPlan.dCont;
    chainItems.forEach(function (it) {
      it.r.zones.forEach(function (z) {
        if (z.top && z.top.bar && z.top.bar.dMax > maxDiaChain) { maxDiaChain = z.top.bar.dMax; }
        if (z.bot && z.bot.bar && z.bot.bar.dMax > maxDiaChain) { maxDiaChain = z.bot.bar.dMax; }
      });
    });
    var ancMax = calcAnchorageLengths(firstR.cc, rb, isNonFrame ? SEISMIC_COL.none : seismic, maxDiaChain);
    var colAncOkFinal = !(pfOpts.colDiaLimit !== false && colAncInfo.dMax > 0) || (maxDiaChain <= colAncInfo.dMax);
    var lneTxt = isPureCant ? "全长加密（悬挑梁）"
      : (isNonFrame ? "非框架梁（无抗震加密区）"
      : (seismic.id === "g1" ? ("max(2.0h, 500) = " + Math.max(2 * hMm0, 500) + "mm")
      : (isSeisAny ? ("max(1.5h, 500) = " + Math.max(Math.round(1.5 * hMm0), 500) + "mm") : "非抗震")));
    var firstWaistObj = chainItems.map(function (it) { return it.r.waist; }).filter(Boolean)[0] || null;
    var detailingObj = {
      lne: lneTxt,
      lab: ancMax.lab,
      laE: ancMax.laE,
      bendStraight: ancMax.bendStraight,
      maxDia: maxDiaChain,
      negLen1: "支座边起 ln/3（一排负筋）",
      negLen2: "支座边起 ln/4（二排负筋）",
      erectLap: nErect > 0 ? "架立筋与支座负筋搭接 150mm" : "无架立筋",
      waistTie: firstWaistObj ? firstWaistObj.tieText : "—",
      colAnchorage: {
        hcInt: colAncInfo.hcInt,
        hcEnd: colAncInfo.hcEnd,
        dMaxByCol: colAncInfo.dMax,
        actualMaxDia: maxDiaChain,
        ok: colAncOkFinal,
        note: colAncInfo.reason
          ? (colAncInfo.reason + (colAncOkFinal ? "（满足）" : ("（当前最大径 C" + maxDiaChain + " 超限，需加大柱宽或采用机械锚固）")))
          : ("锚固长度 laE=" + ancMax.laE + "mm，弯锚平直段 0.4labE=" + ancMax.bendStraight + "mm")
      }
    };

    var chainSummaryObj = {
      chainId: chainMeta.chainId || ("CH_" + chainCode),
      code: chainCode,
      prefix: chainMeta.prefix || (isCoupling ? "LL" : "KL"),
      spanTag: chainMeta.spanTag || "",
      isNonFrame: isNonFrame,
      isCoupling: isCoupling,
      isPureCant: isPureCant,
      dim: dim0,
      cenStirrup: cenStir,
      topCont: topContStr,
      topContMain: topContMainStr,
      topContSpec: { n: bestTopPlan.nCont, d: bestTopPlan.dCont, area: bestTopPlan.areaCont },
      topErect: topErectStr,
      botCont: botContStr,
      botContSpec: botContMainSpec,
      contLine: contLine,
      cenWaist: cenWaist,
      cenDiag: cenDiag,
      cenElev: cenElevTag,
      cenExtra: cenExtra,
      centralLines: centralLines,
      supportTops: chainSupportTops,
      supportDetails: chainSupportDetails,
      spanInSitu: chainSpanInSitu,
      intersections: chainMeta.intersections || [],
      detailing: detailingObj,
      memberIds: chainItems.map(function (it) { return it.mid; }),
      checks: {
        topContMatched: true,
        botContMatched: true,
        topQuarterRuleOk: bestTopPlan.quarterOk,
        botQuarterRuleOk: botQuarterOk,
        erectBarsAdded: nErect > 0,
        colAnchorageOk: colAncOkFinal,
        rowRuleOk: chainItems.every(function (it) {
          return it.r.zones.every(function (z) { return z.top.bar.rowRuleOk !== false && z.bot.bar.rowRuleOk !== false; });
        })
      }
    };

    // 7. 为每跨构件生成完整的 r.pingfa 对象（与整链集中/原位标注严格一致！）
    chainItems.forEach(function (it, si) {
      var r = it.r;
      r.isNonFrame = isNonFrame;
      r.isCantilever = !!it.isCantilever;
      var isRev = !!it.rev;
      var startSupDetail = chainSupportDetails[si];
      var endSupDetail = chainSupportDetails[si + 1];
      var startTopTxt = startSupDetail.merged ? startSupDetail.text : startSupDetail.right;
      var endTopTxt = endSupDetail.merged ? endSupDetail.text : endSupDetail.left;
      var leftTopM = isRev ? endTopTxt : startTopTxt;
      var rightTopM = isRev ? startTopTxt : endTopTxt;
      var spIn = chainSpanInSitu[si];
      var midTopM = spIn.midTop;
      var midBotM = spIn.midBot;
      var bMm = Math.round(r.geom.b || 300), hMm = Math.round(r.geom.h || 500);
      var dimM = bMm + "×" + hMm;
      var stirM = spanStirs[si].text || cenStir;
      var waistM = spanWaists[si] || "";
      var diagM = (r.couplingInfo && r.couplingInfo.needDiagRebar && r.couplingInfo.diagText) ? r.couplingInfo.diagText : "";
      var extraM = [waistM, diagM].filter(Boolean).join(" ");
      var spanInters = (chainSummaryObj.intersections || []).filter(function (ix) { return ix.spanIdx === si; });

      var inSituParts = [];
      if (leftTopM) { inSituParts.push("左支座 " + leftTopM); }
      if (midTopM) { inSituParts.push("跨中上 " + midTopM); }
      if (rightTopM) { inSituParts.push("右支座 " + rightTopM); }
      if (midBotM) { inSituParts.push("跨中下 " + midBotM); }
      if (spIn.stirrup) { inSituParts.push("本跨箍筋 " + spIn.stirrup); }
      if (spIn.waist) { inSituParts.push("本跨腰筋 " + spIn.waist); }
      if (spIn.elev) { inSituParts.push("标高 " + spIn.elev); }
      if (spanInters.length) {
        inSituParts.push("次梁交点 " + spanInters.map(function (ix) { return ix.label; }).join("/"));
      }

      var headM = chainCode + " " + dimM;
      var centerLineM = [headM, stirM, contLine, extraM, cenElevTag].filter(Boolean).join("  ");
      var summaryM = inSituParts.length ? (centerLineM + " ｜ " + inSituParts.join(" · ")) : centerLineM;

      r.pingfa = {
        chainId: chainSummaryObj.chainId,
        chainSpanIndex: si,
        chainSpanCount: nSpans,
        chainRev: isRev,
        code: chainCode,
        prefix: chainSummaryObj.prefix,
        spanTag: chainSummaryObj.spanTag,
        dim: dimM,
        head: headM,
        stirrup: stirM,
        cenStirrup: cenStir,
        topCont: topContStr,
        topContMain: topContMainStr,
        topContSpec: chainSummaryObj.topContSpec,
        topErect: topErectStr,
        botCont: botContStr,
        botContSpec: chainSummaryObj.botContSpec,
        contLine: contLine,
        leftTop: leftTopM,
        midTop: midTopM,
        rightTop: rightTopM,
        midBot: midBotM,
        leftBot: "",
        rightBot: "",
        waist: waistM,
        waistDetail: r.waist || null,
        diag: diagM,
        elev: spanElevTags[si] || cenElevTag || "",
        extraLine: extraM,
        centerLine: centerLineM,
        inSituText: inSituParts.join(" · "),
        summary: summaryM,
        intersections: spanInters,
        detailing: detailingObj,
        checks: chainSummaryObj.checks,
        chain: chainSummaryObj
      };
    });

    return chainSummaryObj;
  }

  // 预识别全楼混凝土梁结构角色（KL/WKL/L/XL/LL、悬挑与标高高差），使非框架次梁 L 从首轮设计即严格按非抗震构造执行
  function preclassifyModelBeams(model, nodesMap, args) {
    var roleMap = {};
    if (!model || !Array.isArray(model.members) || !nodesMap) { return roleMap; }
    var colPts = [], wallSegs = [], beamPre = [];
    (model.members || []).forEach(function (m) {
      if (m.isWallEmbed) { return; }
      var na = nodesMap[m.a], nb = nodesMap[m.b];
      if (!na || !nb) { return; }
      var za = isFinite(na.z) ? na.z : (na.y || 0), zb = isFinite(nb.z) ? nb.z : (nb.y || 0);
      var ya = isFinite(na.z) ? (na.y || 0) : 0, yb = isFinite(nb.z) ? (nb.y || 0) : 0;
      var manualK = (args.memDesignKind || {})[m.id] || "auto";
      var cls = classifyMember(m, nodesMap, manualK);
      var matLabel = ((args.memMat || {})[m.id] || {}).label || "C30";
      var matObj = (args.memMat || {})[m.id] || null;
      var sec = (args.memSec || {})[m.id] || { type: "rect", b: 0.3, h: 0.5 };
      if (cls.kind === "col") {
        var rad = Math.max(0.45, Math.max(Number(sec.b || sec.d || 0.5), Number(sec.h || sec.d || 0.5)) * 0.65);
        colPts.push({ x: 0.5 * (na.x + nb.x), y: 0.5 * (ya + yb), zTop: Math.max(za, zb), zBot: Math.min(za, zb), rad: rad });
      } else if (cls.kind === "beam" && isConcrete(matLabel, matObj) && Math.abs(za - zb) < 0.35) {
        var dx = nb.x - na.x, dy = yb - ya, L2 = Math.hypot(dx, dy);
        if (L2 < 0.05) { return; }
        beamPre.push({
          mid: m.id, x1: na.x, y1: ya, x2: nb.x, y2: yb, z: 0.5 * (za + zb),
          ux: dx / L2, uy: dy / L2, b: (sec.b || 0.3) * 1000, h: (sec.h || 0.5) * 1000,
          isCoupling: !!(m.isCouplingBeam || m.kind === "coupling" || manualK === "coupling")
        });
      }
    });
    (model.areas || []).forEach(function (ar) {
      if (!ar || !(ar.role === "wall" || ar.isWall) || !Array.isArray(ar.nodes) || ar.nodes.length < 3) { return; }
      var pts = ar.nodes.map(function (nid) { return nodesMap[nid]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var zs = pts.map(function (p) { return isFinite(p.z) ? p.z : (p.y || 0); });
      var zTop = Math.max.apply(null, zs), zBot = Math.min.apply(null, zs);
      var topPts = pts.filter(function (p) { return Math.abs((isFinite(p.z) ? p.z : (p.y || 0)) - zTop) < 0.35; });
      if (topPts.length >= 2) {
        var p0 = topPts[0], p1 = topPts[topPts.length - 1], bestD = -1;
        for (var i = 0; i < topPts.length; i++) {
          for (var j = i + 1; j < topPts.length; j++) {
            var d = Math.hypot(topPts[i].x - topPts[j].x, (topPts[i].y || 0) - (topPts[j].y || 0));
            if (d > bestD) { bestD = d; p0 = topPts[i]; p1 = topPts[j]; }
          }
        }
        var wSec = (args.areaSec && args.areaSec[ar.id]) || {};
        wallSegs.push({ x1: p0.x, y1: isFinite(p0.z) ? (p0.y || 0) : 0, x2: p1.x, y2: isFinite(p1.z) ? (p1.y || 0) : 0, zTop: zTop, zBot: zBot, t: Number(wSec.t || ar.t || 0.25) });
      }
    });
    function ptSeg(px, py, ax, ay, bx, by) {
      var dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      if (l2 < 1e-9) { return Math.hypot(px - ax, py - ay); }
      var t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    }
    var END_TOL = 0.18, COS_COL = Math.cos(8 * Math.PI / 180), COS_X = Math.cos(25 * Math.PI / 180);
    // 按楼层聚类
    var buckets = [];
    beamPre.forEach(function (br) {
      var bk = null;
      for (var i = 0; i < buckets.length; i++) { if (Math.abs(buckets[i].z - br.z) < 0.35) { bk = buckets[i]; break; } }
      if (!bk) { bk = { z: br.z, beams: [] }; buckets.push(bk); }
      bk.beams.push(br);
    });
    buckets.forEach(function (bk) {
      var fz = bk.z, fb = bk.beams, used = {};
      function hasPri(px, py) {
        for (var i = 0; i < colPts.length; i++) {
          var c = colPts[i];
          if ((Math.abs(c.zTop - fz) < 0.45 || Math.abs(c.zBot - fz) < 0.45) && Math.hypot(px - c.x, py - c.y) <= c.rad) { return true; }
        }
        for (var j = 0; j < wallSegs.length; j++) {
          var w = wallSegs[j];
          if ((Math.abs(w.zTop - fz) < 0.45 || Math.abs(w.zBot - fz) < 0.45) && ptSeg(px, py, w.x1, w.y1, w.x2, w.y2) <= Math.max(0.35, w.t * 0.8 + 0.15)) { return true; }
        }
        for (var k = 0; k < (model.nodes || []).length; k++) {
          var nd = model.nodes[k];
          if (!nd || !nd.bc) { continue; }
          var nz = isFinite(nd.z) ? nd.z : (nd.y || 0), ny = isFinite(nd.z) ? (nd.y || 0) : 0;
          if (Math.abs(nz - fz) < 0.35 && Math.hypot(px - nd.x, py - ny) <= END_TOL && (nd.bc.uz || nd.bc.uy || nd.bc.ux)) { return true; }
        }
        return false;
      }
      function hasCross(px, py, ux, uy, idSet) {
        for (var i = 0; i < fb.length; i++) {
          var ob = fb[i];
          if (idSet[ob.mid]) { continue; }
          if (Math.abs(ux * ob.ux + uy * ob.uy) > COS_X) { continue; }
          if (ptSeg(px, py, ob.x1, ob.y1, ob.x2, ob.y2) <= END_TOL) { return true; }
        }
        return false;
      }
      function findN(px, py, dx, dy, ref) {
        var best = null, bd = COS_COL;
        for (var i = 0; i < fb.length; i++) {
          var c = fb[i];
          if (used[c.mid] || c.isCoupling !== ref.isCoupling) { continue; }
          if (Math.abs(c.b - ref.b) > 50 || Math.abs(c.h - ref.h) > 150) { continue; }
          if (Math.hypot(c.x1 - px, c.y1 - py) <= END_TOL) {
            var d1 = dx * c.ux + dy * c.uy; if (d1 >= bd) { bd = d1; best = { rec: c, rev: false }; }
          } else if (Math.hypot(c.x2 - px, c.y2 - py) <= END_TOL) {
            var d2 = dx * (-c.ux) + dy * (-c.uy); if (d2 >= bd) { bd = d2; best = { rec: c, rev: true }; }
          }
        }
        return best;
      }
      for (var bi = 0; bi < fb.length; bi++) {
        var seed = fb[bi]; if (used[seed.mid]) { continue; }
        used[seed.mid] = true;
        var run = [{ rec: seed, rev: false }];
        while (true) {
          var tl = run[run.length - 1];
          var nx = findN(tl.rev ? tl.rec.x1 : tl.rec.x2, tl.rev ? tl.rec.y1 : tl.rec.y2, tl.rev ? -tl.rec.ux : tl.rec.ux, tl.rev ? -tl.rec.uy : tl.rec.uy, seed);
          if (!nx) { break; } used[nx.rec.mid] = true; run.push(nx);
        }
        while (true) {
          var hd = run[0];
          var pr = findN(hd.rev ? hd.rec.x2 : hd.rec.x1, hd.rev ? hd.rec.y2 : hd.rec.y1, hd.rev ? hd.rec.ux : -hd.rec.ux, hd.rev ? hd.rec.uy : -hd.rec.uy, seed);
          if (!pr) { break; } used[pr.rec.mid] = true; run.unshift({ rec: pr.rec, rev: !pr.rev });
        }
        var verts = [{ x: run[0].rev ? run[0].rec.x2 : run[0].rec.x1, y: run[0].rev ? run[0].rec.y2 : run[0].rec.y1 }];
        run.forEach(function (it) { verts.push({ x: it.rev ? it.rec.x1 : it.rec.x2, y: it.rev ? it.rec.y1 : it.rec.y2 }); });
        var idSet = {}; run.forEach(function (it) { idSet[it.rec.mid] = true; });
        var cux = verts[verts.length - 1].x - verts[0].x, cuy = verts[verts.length - 1].y - verts[0].y;
        var cl = Math.hypot(cux, cuy) || 1; cux /= cl; cuy /= cl;
        var hp = verts.map(function (v) { return hasPri(v.x, v.y); });
        var ha = verts.map(function (v, vi) { return hp[vi] || hasCross(v.x, v.y, cux, cuy, idSet); });
        var nSp = run.length;
        var lCant = nSp >= 2 && !ha[0] && ha[1];
        var rCant = nSp >= 2 && !ha[nSp] && ha[nSp - 1];
        var sCant = nSp === 1 && ha[0] !== ha[1];
        var nPri = hp.filter(Boolean).length;
        var isNF = !seed.isCoupling && (sCant || nPri < 2);
        run.forEach(function (it, si) {
          var isC = sCant || (lCant && si === 0) || (rCant && si === nSp - 1);
          roleMap[it.rec.mid] = { isNonFrame: isNF, isCantilever: isC, isCoupling: seed.isCoupling };
        });
      }
    });
    return roleMap;
  }

  // 全楼连续梁识别 + 22G101-1 平法整链协调配筋（含柱宽锚固校验、悬挑/次梁/连梁专项规则、主次梁附加箍筋与吊筋）
  function coordinateAllBeamChainsPingfa(model, nodesMap, members, args) {
    if (!model || !Array.isArray(model.members) || !nodesMap || !members) { return []; }
    var pfOpts = extractPingfaOpts(args);
    var beamRecs = [];
    var colPts = [];
    var wallSegs = [];
    var maxFloorZ = -Infinity;

    (model.nodes || []).forEach(function (nd) {
      var zv = isFinite(nd.z) ? nd.z : (nd.y || 0);
      if (zv > maxFloorZ) { maxFloorZ = zv; }
    });
    var minFloorZ = Infinity;
    (model.nodes || []).forEach(function (nd) {
      var zv = isFinite(nd.z) ? nd.z : (nd.y || 0);
      if (zv < minFloorZ) { minFloorZ = zv; }
    });
    var isMultiStory = (maxFloorZ - minFloorZ) > 1.5;

    // 收集柱支座（含 X/Y 向截面尺寸 bx/hy，用于精准计算沿梁方向的柱宽 hc）与剪力墙支座
    (model.members || []).forEach(function (m) {
      if (m.isWallEmbed) { return; }
      var r = members[m.id];
      if (!r) { return; }
      var na = nodesMap[m.a], nb = nodesMap[m.b];
      if (!na || !nb) { return; }
      var za = isFinite(na.z) ? na.z : (na.y || 0);
      var zb = isFinite(nb.z) ? nb.z : (nb.y || 0);
      var ya = isFinite(na.z) ? (na.y || 0) : 0;
      var yb = isFinite(nb.z) ? (nb.y || 0) : 0;

      if (r.kind === "col") {
        var topZ = Math.max(za, zb);
        var botZ = Math.min(za, zb);
        var secC = (args.memSec && args.memSec[m.id]) || r.sec || {};
        var bxMm = Math.round(Number(secC.b || secC.d || 0.5) * 1000);
        var hyMm = Math.round(Number(secC.h || secC.d || 0.5) * 1000);
        var radC = Math.max(0.45, Math.max(bxMm, hyMm) * 0.001 * 0.65);
        colPts.push({ x: 0.5 * (na.x + nb.x), y: 0.5 * (ya + yb), zTop: topZ, zBot: botZ, rad: radC, bxMm: bxMm, hyMm: hyMm });
      } else if (r.type === "conc" && r.kind === "beam" && Math.abs(za - zb) < 0.35) {
        var dx = nb.x - na.x, dy = yb - ya;
        var len2D = Math.hypot(dx, dy);
        if (len2D < 0.05) { return; }
        beamRecs.push({
          mid: m.id, m: m, r: r,
          x1: na.x, y1: ya, x2: nb.x, y2: yb, z: 0.5 * (za + zb),
          ux: dx / len2D, uy: dy / len2D, lenM: len2D,
          b: (r.geom && r.geom.b) || 300,
          h: (r.geom && r.geom.h) || 500,
          isCoupling: !!r.isCouplingBeam,
          hSlab: inferBeamSlabThick(m, model, nodesMap, args.areaSec, args)
        });
      }
    });

    (model.areas || []).forEach(function (ar) {
      if (!ar || !(ar.role === "wall" || ar.isWall) || !Array.isArray(ar.nodes) || ar.nodes.length < 3) { return; }
      var pts = ar.nodes.map(function (nid) { return nodesMap[nid]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var zs = pts.map(function (p) { return isFinite(p.z) ? p.z : (p.y || 0); });
      var zTop = Math.max.apply(null, zs), zBot = Math.min.apply(null, zs);
      var topPts = pts.filter(function (p) { return Math.abs((isFinite(p.z) ? p.z : (p.y || 0)) - zTop) < 0.35; });
      if (topPts.length >= 2) {
        var p0 = topPts[0], p1 = topPts[topPts.length - 1];
        var bestD = -1;
        for (var i = 0; i < topPts.length; i++) {
          for (var j = i + 1; j < topPts.length; j++) {
            var d = Math.hypot(topPts[i].x - topPts[j].x, (topPts[i].y || 0) - (topPts[j].y || 0));
            if (d > bestD) { bestD = d; p0 = topPts[i]; p1 = topPts[j]; }
          }
        }
        var wSec = (args.areaSec && args.areaSec[ar.id]) || {};
        wallSegs.push({
          x1: p0.x, y1: isFinite(p0.z) ? (p0.y || 0) : 0,
          x2: p1.x, y2: isFinite(p1.z) ? (p1.y || 0) : 0,
          zTop: zTop, zBot: zBot, t: Number(wSec.t || ar.t || 0.25)
        });
      }
    });

    function ptToSeg2D(px, py, ax, ay, bx, by) {
      var dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      if (l2 < 1e-9) { return Math.hypot(px - ax, py - ay); }
      var t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    }

    // 按楼层标高分组识别连续梁（允许 ±0.35m 内降板梁同层归组并计算标高高差）
    var floorBuckets = [];
    beamRecs.forEach(function (br) {
      var bk = null;
      for (var i = 0; i < floorBuckets.length; i++) {
        if (Math.abs(floorBuckets[i].z - br.z) < 0.35) { bk = floorBuckets[i]; break; }
      }
      if (!bk) { bk = { z: br.z, beams: [] }; floorBuckets.push(bk); }
      bk.beams.push(br);
    });
    floorBuckets.sort(function (a, b) { return a.z - b.z; });

    var allChains = [];
    var END_TOL = 0.18;
    var COS_COLLINEAR = Math.cos(8 * Math.PI / 180);
    var COS_CROSS = Math.cos(25 * Math.PI / 180);

    floorBuckets.forEach(function (bucket, floorIdx) {
      var fz = bucket.z;
      var fBeams = bucket.beams;
      // 计算该层众数标高作为基准楼面标高，用于识别降板/抬高梁高差 (±0.xxx)
      var zCounts = {}, nomZ = fz, maxZC = 0;
      fBeams.forEach(function (br) {
        var zk = br.z.toFixed(3);
        zCounts[zk] = (zCounts[zk] || 0) + 1;
        if (zCounts[zk] > maxZC) { maxZC = zCounts[zk]; nomZ = br.z; }
      });
      var isRoofFloor = isMultiStory && Math.abs(nomZ - maxFloorZ) < 0.35;

      function getColWidthAlong(px, py, ux, uy) {
        var bestHc = 0;
        for (var i = 0; i < colPts.length; i++) {
          var c = colPts[i];
          if (Math.abs(c.zTop - nomZ) < 0.55 || Math.abs(c.zBot - nomZ) < 0.55) {
            if (Math.hypot(px - c.x, py - c.y) <= c.rad) {
              var hcDir = Math.abs(ux) * c.bxMm + Math.abs(uy) * c.hyMm;
              if (hcDir > bestHc) { bestHc = hcDir; }
            }
          }
        }
        return Math.round(bestHc);
      }

      function hasPrimarySup(px, py) {
        for (var i = 0; i < colPts.length; i++) {
          var c = colPts[i];
          if (Math.abs(c.zTop - nomZ) < 0.55 || Math.abs(c.zBot - nomZ) < 0.55) {
            if (Math.hypot(px - c.x, py - c.y) <= c.rad) { return true; }
          }
        }
        for (var j = 0; j < wallSegs.length; j++) {
          var w = wallSegs[j];
          if (Math.abs(w.zTop - nomZ) < 0.55 || Math.abs(w.zBot - nomZ) < 0.55) {
            if (ptToSeg2D(px, py, w.x1, w.y1, w.x2, w.y2) <= Math.max(0.35, w.t * 0.8 + 0.15)) { return true; }
          }
        }
        for (var k = 0; k < (model.nodes || []).length; k++) {
          var nd = model.nodes[k];
          if (!nd || !nd.bc) { continue; }
          var nz = isFinite(nd.z) ? nd.z : (nd.y || 0);
          var ny = isFinite(nd.z) ? (nd.y || 0) : 0;
          if (Math.abs(nz - nomZ) < 0.45 && Math.hypot(px - nd.x, py - ny) <= END_TOL) {
            if (nd.bc.uz || nd.bc.uy || nd.bc.ux || nd.bc.rx || nd.bc.ry || nd.bc.rz) { return true; }
          }
        }
        return false;
      }

      function hasCrossBeamSup(px, py, ux, uy, idSet) {
        for (var i = 0; i < fBeams.length; i++) {
          var ob = fBeams[i];
          if (idSet[ob.mid]) { continue; }
          if (Math.abs(ux * ob.ux + uy * ob.uy) > COS_CROSS) { continue; }
          if (ptToSeg2D(px, py, ob.x1, ob.y1, ob.x2, ob.y2) <= END_TOL) { return true; }
        }
        return false;
      }

      var used = {};
      var floorChains = [];
      function findNext(px, py, dx, dy, ref) {
        var best = null, bestDot = COS_COLLINEAR;
        for (var i = 0; i < fBeams.length; i++) {
          var cand = fBeams[i];
          if (used[cand.mid]) { continue; }
          if (cand.isCoupling !== ref.isCoupling) { continue; }
          // 允许同宽度且梁高相近（差值 ≤ 150mm，例如悬挑变高或走廊跨）归并到同一连续梁并在原位标差异截面
          if (Math.abs(cand.b - ref.b) > 50 || Math.abs(cand.h - ref.h) > 150) { continue; }
          var d1 = Math.hypot(cand.x1 - px, cand.y1 - py);
          var d2 = Math.hypot(cand.x2 - px, cand.y2 - py);
          if (d1 <= END_TOL) {
            var dot1 = dx * cand.ux + dy * cand.uy;
            if (dot1 >= bestDot) { bestDot = dot1; best = { rec: cand, rev: false }; }
          } else if (d2 <= END_TOL) {
            var dot2 = dx * (-cand.ux) + dy * (-cand.uy);
            if (dot2 >= bestDot) { bestDot = dot2; best = { rec: cand, rev: true }; }
          }
        }
        return best;
      }

      for (var bi = 0; bi < fBeams.length; bi++) {
        var seed = fBeams[bi];
        if (used[seed.mid]) { continue; }
        used[seed.mid] = true;
        var run = [{ rec: seed, rev: false }];
        while (true) {
          var tail = run[run.length - 1];
          var tx = tail.rev ? tail.rec.x1 : tail.rec.x2;
          var ty = tail.rev ? tail.rec.y1 : tail.rec.y2;
          var tdx = tail.rev ? -tail.rec.ux : tail.rec.ux;
          var tdy = tail.rev ? -tail.rec.uy : tail.rec.uy;
          var nxt = findNext(tx, ty, tdx, tdy, seed);
          if (!nxt) { break; }
          used[nxt.rec.mid] = true;
          run.push(nxt);
        }
        while (true) {
          var head = run[0];
          var hx = head.rev ? head.rec.x2 : head.rec.x1;
          var hy = head.rev ? head.rec.y2 : head.rec.y1;
          var hdx = head.rev ? head.rec.ux : -head.rec.ux;
          var hdy = head.rev ? head.rec.uy : -head.rec.uy;
          var prv = findNext(hx, hy, hdx, hdy, seed);
          if (!prv) { break; }
          used[prv.rec.mid] = true;
          run.unshift({ rec: prv.rec, rev: !prv.rev });
        }

        // 统一平法阅读方向：水平左→右，竖直下→上
        var sx0 = run[0].rev ? run[0].rec.x2 : run[0].rec.x1;
        var sy0 = run[0].rev ? run[0].rec.y2 : run[0].rec.y1;
        var ex0 = run[run.length - 1].rev ? run[run.length - 1].rec.x1 : run[run.length - 1].rec.x2;
        var ey0 = run[run.length - 1].rev ? run[run.length - 1].rec.y1 : run[run.length - 1].rec.y2;
        var isHoriz = Math.abs(ex0 - sx0) >= Math.abs(ey0 - sy0);
        if (isHoriz ? (ex0 < sx0 - 1e-4) : (ey0 < sy0 - 1e-4)) {
          run.reverse();
          run = run.map(function (it) { return { rec: it.rec, rev: !it.rev }; });
        }

        var cx1 = run[0].rev ? run[0].rec.x2 : run[0].rec.x1;
        var cy1 = run[0].rev ? run[0].rec.y2 : run[0].rec.y1;
        var cx2 = run[run.length - 1].rev ? run[run.length - 1].rec.x1 : run[run.length - 1].rec.x2;
        var cy2 = run[run.length - 1].rev ? run[run.length - 1].rec.y1 : run[run.length - 1].rec.y2;
        var cLen = Math.hypot(cx2 - cx1, cy2 - cy1) || 1;
        var cux = (cx2 - cx1) / cLen, cuy = (cy2 - cy1) / cLen;
        var idSet = {};
        run.forEach(function (it) { idSet[it.rec.mid] = true; });

        var verts = [{ x: cx1, y: cy1 }];
        run.forEach(function (it) {
          verts.push({ x: it.rev ? it.rec.x1 : it.rec.x2, y: it.rev ? it.rec.y1 : it.rec.y2 });
        });
        var hasPri = verts.map(function (v) { return hasPrimarySup(v.x, v.y); });
        var hasAny = verts.map(function (v, vi) { return hasPri[vi] || hasCrossBeamSup(v.x, v.y, cux, cuy, idSet); });
        var nSp = run.length;
        var leftCant = (nSp >= 2 && !hasAny[0] && hasAny[1]);
        var rightCant = (nSp >= 2 && !hasAny[nSp] && hasAny[nSp - 1]);
        var singleCant = (nSp === 1 && hasAny[0] !== hasAny[1]);
        var freeTipSide = singleCant ? (!hasAny[0] ? "left" : "right") : null;
        var nPri = hasPri.filter(Boolean).length;
        var prefix = seed.isCoupling ? "LL" : (singleCant ? "XL" : (nPri >= 2 ? (isRoofFloor ? "WKL" : "KL") : "L"));
        var nCant = (leftCant ? 1 : 0) + (rightCant ? 1 : 0) + (singleCant ? 1 : 0);
        var nMain = Math.max(0, nSp - nCant);
        var cantSuf = nCant === 1 ? "A" : (nCant >= 2 ? "B" : "");
        var spanTag = (prefix === "XL") ? "" : ("(" + nMain + cantSuf + ")");

        // 统计沿梁方向的中柱/端柱最小柱宽 hcInt / hcEnd（用于 GB 50011 §6.3.4-3 d≤hc/20 与弯锚 0.4labE 限制）
        var hcIntMin = 0, hcEndMin = 0;
        verts.forEach(function (v, vi) {
          var hc = getColWidthAlong(v.x, v.y, cux, cuy);
          if (!(hc > 0)) { return; }
          if (vi === 0 || vi === nSp) {
            if (!hcEndMin || hc < hcEndMin) { hcEndMin = hc; }
          } else {
            if (!hcIntMin || hc < hcIntMin) { hcIntMin = hc; }
          }
        });

        floorChains.push({
          prefix: prefix, spanTag: spanTag, isHoriz: isHoriz,
          x1: cx1, y1: cy1, z: nomZ, cux: cux, cuy: cuy,
          leftCant: leftCant, rightCant: rightCant, singleCant: singleCant, freeTipSide: freeTipSide,
          hcIntMm: hcIntMin, hcEndMm: hcEndMin,
          verts: verts, idSet: idSet,
          run: run
        });
      }

      var typeRank = { WKL: 0, KL: 0, L: 1, XL: 2, LL: 3 };
      floorChains.sort(function (a, b) {
        if ((typeRank[a.prefix] || 0) !== (typeRank[b.prefix] || 0)) { return (typeRank[a.prefix] || 0) - (typeRank[b.prefix] || 0); }
        if (a.isHoriz !== b.isHoriz) { return a.isHoriz ? -1 : 1; }
        if (a.isHoriz) {
          if (Math.abs(a.y1 - b.y1) > 0.2) { return b.y1 - a.y1; }
          return a.x1 - b.x1;
        }
        if (Math.abs(a.x1 - b.x1) > 0.2) { return a.x1 - b.x1; }
        return a.y1 - b.y1;
      });

      // 检测同层主次梁相交处附加箍筋与吊筋（GB 50010 §9.2.11；同时兼容未打断跨内交点与自动打断后的主梁中间节点）
      function detectChainIntersections(fc) {
        var interMap = {};
        var chStart = fc.verts[0], chEnd = fc.verts[fc.verts.length - 1];
        fc.run.forEach(function (it, si) {
          var bm = it.rec;
          var ax = it.rev ? bm.x2 : bm.x1, ay = it.rev ? bm.y2 : bm.y1;
          var bx = it.rev ? bm.x1 : bm.x2, by = it.rev ? bm.y1 : bm.y2;
          var sdx = bx - ax, sdy = by - ay, sl2 = sdx * sdx + sdy * sdy;
          if (sl2 < 1e-6) { return; }
          for (var j = 0; j < fBeams.length; j++) {
            var ob = fBeams[j];
            if (fc.idSet[ob.mid]) { continue; }
            if (Math.abs(fc.cux * ob.ux + fc.cuy * ob.uy) > COS_CROSS) { continue; }
            // 判断交叉次梁 ob 的某端点是否落在主梁本链内部（含自动打断的中间节点，不含主梁链两端柱支座）
            var ends = [
              { x: ob.x1, y: ob.y1, Vd: (ob.r.zones && ob.r.zones[0] && ob.r.zones[0].shear && ob.r.zones[0].shear.Vd) || Math.abs((ob.r.ctrl && ob.r.ctrl.V) || 0) },
              { x: ob.x2, y: ob.y2, Vd: (ob.r.zones && ob.r.zones[2] && ob.r.zones[2].shear && ob.r.zones[2].shear.Vd) || Math.abs((ob.r.ctrl && ob.r.ctrl.V) || 0) }
            ];
            for (var ei = 0; ei < 2; ei++) {
              var ep = ends[ei];
              var t = ((ep.x - ax) * sdx + (ep.y - ay) * sdy) / sl2;
              if (t < -0.02 || t > 1.02) { continue; }
              var tClamp = Math.max(0, Math.min(1, t));
              var px = ax + tClamp * sdx, py = ay + tClamp * sdy;
              if (Math.hypot(ep.x - px, ep.y - py) > END_TOL) { continue; }
              // 落在整个梁链的首尾端点处不属于跨内主次梁相交（该处可能是本梁搭在对方主梁上的端点）
              if (Math.hypot(px - chStart.x, py - chStart.y) <= END_TOL || Math.hypot(px - chEnd.x, py - chEnd.y) <= END_TOL) { continue; }
              if (hasPrimarySup(px, py)) { continue; } // 有柱/墙直接支承则不需要主梁吊筋
              // 次梁高度 <= 主梁高度，避免次梁反向给更高的主梁配吊筋
              if (ob.h > bm.h + 20) { continue; }
              var key = Math.round(px * 10) + "_" + Math.round(py * 10);
              if (!interMap[key]) {
                interMap[key] = { x: px, y: py, spanIdx: si, t: tClamp, F_kN: 0, secMids: [], seenMids: {}, mainR: bm.r };
              }
              if (!interMap[key].seenMids[ob.mid]) {
                interMap[key].seenMids[ob.mid] = true;
                interMap[key].F_kN += Math.abs(ep.Vd || 0);
                interMap[key].secMids.push(ob.mid);
              }
            }
          }
        });
        var out = [];
        Object.keys(interMap).forEach(function (k) {
          var ix = interMap[k];
          var mr = ix.mainR;
          var stM = (mr.zones && mr.zones[1] && mr.zones[1].shear && mr.zones[1].shear.stir) || mr.stirrup || makeStirrupSpec(2, 8, 150, "C");
          var fyvM = (stM.tag === "A") ? 270 : Math.min((mr.rb && mr.rb.fy) || 360, 360);
          var nAddStir = 6; // YJK 标准：次梁每侧各加 3 道 @50mm，共 6 道同规格附加箍筋
          var fStirCap = nAddStir * stM.asv * fyvM / 1000; // kN
          var addStirTxt = nAddStir + stM.tag + stM.d + "@50";
          var hangerTxt = "", hangerAs = 0;
          if (ix.F_kN > fStirCap + 1e-3) {
            var hMmM = (mr.geom && mr.geom.h) || 500;
            var sinA = hMmM > 800 ? Math.sin(Math.PI / 3) : Math.sin(Math.PI / 4); // h>800 取 60°, 否则 45°
            var fyH = (mr.rb && mr.rb.fy) || 360;
            hangerAs = ((ix.F_kN - fStirCap) * 1000) / Math.max(2 * fyH * sinA, 1);
            var hDias = [14, 16, 18, 20, 22, 25];
            var dH = 25;
            for (var hi = 0; hi < hDias.length; hi++) {
              if (2 * Math.PI * hDias[hi] * hDias[hi] * 0.25 + 1e-3 >= hangerAs) { dH = hDias[hi]; break; }
            }
            hangerTxt = "2" + ((mr.rb && mr.rb.tag) || "C") + dH;
          }
          out.push({
            x: ix.x, y: ix.y, spanIdx: ix.spanIdx, t: ix.t,
            secMids: ix.secMids,
            F_kN: Math.round(ix.F_kN * 10) / 10,
            fStirCap_kN: Math.round(fStirCap * 10) / 10,
            nAddStir: nAddStir,
            addStirText: addStirTxt,
            stirText: addStirTxt,
            hangerText: hangerTxt,
            hangerAs: Math.round(hangerAs),
            label: hangerTxt ? (addStirTxt + "+吊" + hangerTxt) : ("附箍" + addStirTxt),
            ok: true
          });
        });
        return out;
      }

      var rawEntries = [];
      floorChains.forEach(function (fc, fcIdx) {
        var tmpCode = fc.prefix + (fcIdx + 1) + fc.spanTag;
        var items = fc.run.map(function (it, si) {
          var isCantSp = fc.singleCant || (fc.leftCant && si === 0) || (fc.rightCant && si === fc.run.length - 1);
          return {
            mid: it.rec.mid,
            r: it.rec.r,
            rev: it.rev,
            lenM: it.rec.lenM,
            isCantilever: isCantSp,
            isCoupling: it.rec.isCoupling,
            isNonFrame: (fc.prefix === "L" || fc.prefix === "XL"),
            hSlab: it.rec.hSlab,
            elevDiff: Math.round((it.rec.z - nomZ) * 1000) / 1000
          };
        });
        var inters = detectChainIntersections(fc);
        var meta = {
          chainId: "F" + (floorIdx + 1) + "_RAW_" + (fcIdx + 1),
          prefix: fc.prefix,
          code: tmpCode,
          spanTag: fc.spanTag,
          isNonFrame: (fc.prefix === "L" || fc.prefix === "XL"),
          leftCant: fc.leftCant,
          rightCant: fc.rightCant,
          freeTipSide: fc.freeTipSide,
          hcIntMm: fc.hcIntMm,
          hcEndMm: fc.hcEndMm,
          intersections: inters,
          pingfaOpts: pfOpts
        };
        var chRes = coordinateBeamChainPingfa(items, meta);
        if (chRes) {
          rawEntries.push({ fc: fc, items: items, meta: meta, chRes: chRes });
        }
      });

      var mergedFloorChains = mergeBeamChainEntries(rawEntries, pfOpts, "F" + (floorIdx + 1));
      mergedFloorChains.forEach(function (ch) { allChains.push(ch); });
    });

    return allChains;
  }

  // YJK 梁归并编号与归并系数包络重选筋引擎（完整连接防漂移 + 取大包络绝不降配 + 图算一致写回）
  function mergeBeamChainEntries(rawEntries, pfOpts, floorTag) {
    if (!Array.isArray(rawEntries) || !rawEntries.length) { return []; }
    pfOpts = pfOpts || extractPingfaOpts({});
    var mergeEnable = pfOpts.mergeEnable !== false;
    var kMerge = clamp(Number(pfOpts.mergeFactor != null ? pfOpts.mergeFactor : 0.15), 0, 0.50);
    var spanTol = clamp(Number(pfOpts.mergeSpanTol != null ? pfOpts.mergeSpanTol : 0.20), 0, 0.50);
    var fTag = floorTag || "F1";

    function chainZoneAt(item, pos) {
      var zs = (item && item.r && item.r.zones) || [];
      if (zs.length < 3) { return zs[0] || null; }
      if (pos === 1) { return zs[1]; }
      if (pos === 0) { return item.rev ? zs[2] : zs[0]; }
      return item.rev ? zs[0] : zs[2];
    }

    function hasAnyManualOv(items) {
      return items.some(function (it) {
        var ov = it && it.r && it.r.overrides;
        if (!ov || !ov.zones) { return false; }
        return Object.keys(ov.zones).some(function (zk) {
          var oz = ov.zones[zk];
          return oz && ((oz.topN > 0 && oz.topD > 0) || (oz.botN > 0 && oz.botD > 0) || (oz.stirD > 0 && oz.stirS > 0));
        });
      });
    }

    function buildSig(entry) {
      var ch = entry.chRes, items = entry.items;
      var r0 = items[0] && items[0].r;
      var spans = items.map(function (it, si) {
        var r = it.r;
        var z0 = chainZoneAt(it, 0), z1 = chainZoneAt(it, 1), z2 = chainZoneAt(it, 2);
        var zList = [z0, z1, z2];
        var bMm = Math.round((r.geom && r.geom.b) || 300);
        var hMm = Math.round((r.geom && r.geom.h) || 500);
        var minRefA = Math.max(308, 0.002 * bMm * hMm);
        return {
          b: bMm,
          h: hMm,
          lenM: Number(it.lenM) || 4,
          isCant: !!it.isCantilever,
          elev: Math.round((Number(it.elevDiff) || 0) * 1000) / 1000,
          waistKind: (r.waist && r.waist.kind) || "",
          legs: (z1 && z1.shear && z1.shear.stir && z1.shear.stir.legs) || (r.stirrup && r.stirrup.legs) || 2,
          minRefA: minRefA,
          topNeed: zList.map(function (z) { return (z && z.top && z.top.asNeed) || 0; }),
          botNeed: zList.map(function (z) { return (z && z.bot && z.bot.asNeed) || 0; }),
          topArea: zList.map(function (z) { return (z && z.top && z.top.bar && z.top.bar.area) || 0; }),
          botArea: zList.map(function (z) { return (z && z.bot && z.bot.bar && z.bot.bar.area) || 0; }),
          asvNeed: zList.map(function (z) { return (z && z.shear && z.shear.asvNeed) || 0; }),
          stirReal: zList.map(function (z) { return (z && z.shear && z.shear.stir && z.shear.stir.asv_s) || 0; }),
          torNeed: (r.torsion && !r.torsion.isMinor) ? (r.torsion.Astl || 0) : 0
        };
      });
      var exactKey = JSON.stringify({
        prefix: ch.prefix,
        spanTag: ch.spanTag,
        dim: ch.dim,
        cenStirrup: ch.cenStirrup,
        contLine: ch.contLine,
        cenExtra: ch.cenExtra,
        cenElev: ch.cenElev || "",
        sup: ch.supportTops,
        sp: ch.spanInSitu.map(function (x) { return [x.midTop || "", x.midBot || "", x.extra || ""]; }),
        dims: spans.map(function (s) { return s.b + "x" + s.h + "@" + s.elev + (s.isCant ? "C" : ""); })
      });
      return {
        prefix: ch.prefix,
        spanTag: ch.spanTag,
        nSpans: items.length,
        fcu: (r0 && r0.cc && r0.cc.fcu) || 30,
        rebarName: (r0 && r0.rb && r0.rb.name) || "HRB400",
        hasManual: hasAnyManualOv(items),
        spans: spans,
        exactKey: exactKey
      };
    }

    var sigs = rawEntries.map(buildSig);

    // 校验候选梁 candIdx 加入组 grpIdxs 后，全组是否严格满足 YJK 归并前提与归并系数 kMerge（完整连接，杜绝链式漂移）
    function checkCanJoin(grpIdxs, candIdx) {
      var aSig = sigs[grpIdxs[0]], cSig = sigs[candIdx];
      if (aSig.prefix !== cSig.prefix || aSig.spanTag !== cSig.spanTag || aSig.nSpans !== cSig.nSpans) { return null; }
      if (aSig.fcu !== cSig.fcu || aSig.rebarName !== cSig.rebarName) { return null; }
      var allIdxs = grpIdxs.concat([candIdx]);
      // 手改构件仅允许与完全相同的配筋结果归并，绝不被归并包络覆盖手改
      if (aSig.hasManual || cSig.hasManual) {
        var allExactMan = allIdxs.every(function (idx) { return sigs[idx].exactKey === aSig.exactKey; });
        return allExactMan ? { ok: true, exact: true, maxDiff: 0 } : null;
      }
      // 逐跨硬性几何/构造前提检查
      for (var si = 0; si < aSig.nSpans; si++) {
        var sa0 = aSig.spans[si], sc0 = cSig.spans[si];
        if (Math.abs(sa0.b - sc0.b) > 1 || Math.abs(sa0.h - sc0.h) > 1) { return null; }
        if (sa0.isCant !== sc0.isCant) { return null; }
        if (Math.abs(sa0.elev - sc0.elev) >= 0.01) { return null; }
        if ((sa0.waistKind === "N") !== (sc0.waistKind === "N")) { return null; }
        if (sa0.legs !== sc0.legs) { return null; }
        var lMin = Infinity, lMax = 0;
        for (var gi = 0; gi < allIdxs.length; gi++) {
          var lV = sigs[allIdxs[gi]].spans[si].lenM;
          if (lV < lMin) { lMin = lV; }
          if (lV > lMax) { lMax = lV; }
        }
        if (lMax > 1e-6 && (lMax - lMin) / lMax > spanTol + 1e-6) { return null; }
      }
      // 完全一致快速通道（kMerge === 0 时仅走此通道）
      var allExact = allIdxs.every(function (idx) { return sigs[idx].exactKey === aSig.exactKey; });
      if (allExact) { return { ok: true, exact: true, maxDiff: 0 }; }
      if (kMerge <= 1e-6) { return null; }

      // 按 YJK 归并系数校核全组每一跨每一控制截面的最大-最小相对差异 <= kMerge
      var maxDiff = 0;
      for (var s2 = 0; s2 < aSig.nSpans; s2++) {
        var refA = aSig.spans[s2].minRefA;
        var minStirRef = Math.max(0.15, 0.0012 * aSig.spans[s2].b);
        for (var zi = 0; zi < 3; zi++) {
          var metrics = [
            { field: "topNeed", floor: refA, lim: kMerge },
            { field: "botNeed", floor: refA, lim: kMerge },
            { field: "topArea", floor: refA, lim: kMerge },
            { field: "botArea", floor: refA, lim: kMerge },
            { field: "asvNeed", floor: minStirRef, lim: kMerge }
          ];
          for (var mi = 0; mi < metrics.length; mi++) {
            var mf = metrics[mi];
            var vMin = Infinity, vMax = 0;
            for (var g2 = 0; g2 < allIdxs.length; g2++) {
              var v = sigs[allIdxs[g2]].spans[s2][mf.field][zi];
              if (v < vMin) { vMin = v; }
              if (v > vMax) { vMax = v; }
            }
            var den = Math.max(vMax, mf.floor);
            var rd = den > 1e-9 ? ((vMax - vMin) / den) : 0;
            if (rd > mf.lim + 1e-6) { return null; }
            if (mf.field !== "asvNeed" && rd > maxDiff) { maxDiff = rd; }
          }
        }
        // 受扭纵筋差异校核
        if (aSig.spans[s2].waistKind === "N") {
          var tMin = Infinity, tMax = 0;
          for (var g3 = 0; g3 < allIdxs.length; g3++) {
            var tv = sigs[allIdxs[g3]].spans[s2].torNeed;
            if (tv < tMin) { tMin = tv; }
            if (tv > tMax) { tMax = tv; }
          }
          var td = (tMax - tMin) / Math.max(tMax, 100);
          if (td > kMerge + 1e-6) { return null; }
          if (td > maxDiff) { maxDiff = td; }
        }
      }
      return { ok: true, exact: false, maxDiff: maxDiff };
    }

    // 完整连接聚类：保持首梁阅读顺序稳定编号
    var groups = [];
    for (var i = 0; i < rawEntries.length; i++) {
      var placed = false;
      if (mergeEnable) {
        var bestGrp = null, bestDiff = Infinity, bestExact = false;
        for (var gi = 0; gi < groups.length; gi++) {
          var resChk = checkCanJoin(groups[gi].idxs, i);
          if (resChk && resChk.ok) {
            if ((resChk.exact && !bestExact) || (resChk.exact === bestExact && resChk.maxDiff < bestDiff)) {
              bestGrp = groups[gi];
              bestDiff = resChk.maxDiff;
              bestExact = resChk.exact;
            }
          }
        }
        if (bestGrp) {
          bestGrp.idxs.push(i);
          bestGrp.exact = bestGrp.exact && bestExact;
          bestGrp.maxDiff = Math.max(bestGrp.maxDiff, bestDiff);
          placed = true;
        }
      }
      if (!placed) {
        groups.push({ idxs: [i], exact: true, maxDiff: 0 });
      }
    }

    // 辅助：把统一梁号与归并元数据写入单个梁链及其每跨构件
    function stampChainCodeAndMerge(entry, chObj, sharedCode, grpId, giInGrp, grpLen, maxDiffPct, allGrpMids, isEnvMerged) {
      var physChainId = grpId + (giInGrp > 0 ? ("#" + (giInGrp + 1)) : "");
      chObj.chainId = physChainId;
      chObj.code = sharedCode;
      chObj.mergeGroupId = grpId;
      chObj.mergeCount = grpLen;
      chObj.mergeIndex = giInGrp;
      chObj.isMergedDup = giInGrp > 0;
      chObj.mergeMaxDiffPct = maxDiffPct;
      chObj.mergeFactor = kMerge;
      chObj.mergeEnveloped = !!isEnvMerged;
      chObj.mergedMemberIds = allGrpMids.slice();
      if (chObj.centralLines && chObj.centralLines.length) {
        chObj.centralLines = chObj.centralLines.map(function (ln, li) {
          return li === 0 ? { text: sharedCode + " " + chObj.dim, role: "head" } : Object.assign({}, ln);
        });
      }
      var mergeInfoObj = {
        groupId: grpId,
        code: sharedCode,
        count: grpLen,
        index: giInGrp,
        isDup: giInGrp > 0,
        maxDiffPct: maxDiffPct,
        mergeFactor: kMerge,
        enveloped: !!isEnvMerged,
        memberIds: allGrpMids.slice()
      };
      entry.items.forEach(function (it, si) {
        var r = it.r;
        if (!r || !r.pingfa) { return; }
        var pf = r.pingfa;
        pf.chainId = physChainId;
        pf.code = sharedCode;
        pf.chain = chObj;
        pf.mergeInfo = mergeInfoObj;
        pf.mergeCount = grpLen;
        pf.mergeIndex = giInGrp;
        pf.isMergedDup = giInGrp > 0;
        var bMm = Math.round((r.geom && r.geom.b) || 300), hMm = Math.round((r.geom && r.geom.h) || 500);
        var headM = sharedCode + " " + bMm + "×" + hMm;
        pf.centerLine = [headM, pf.stirrup || chObj.cenStirrup, chObj.contLine, pf.extraLine || "", chObj.cenElev || ""].filter(Boolean).join("  ");
        pf.summary = pf.inSituText ? (pf.centerLine + " ｜ " + pf.inSituText) : pf.centerLine;
      });
    }

    // 辅助：构建虚拟包络链并按最大需求重选统一平法配筋，随后写回同组全部实体梁并反算校核
    function applyEnvelopeMergeToGroup(grpEntries, sharedCode, grpId, maxDiffPct, allGrpMids) {
      var nSp = grpEntries[0].items.length;
      var envItems = [];
      for (var si = 0; si < nSp; si++) {
        var baseIt = grpEntries[0].items[si];
        var baseR = baseIt.r;
        // 克隆轻量截面结果，按链方向 (0=start, 1=mid, 2=end) 取全组最大值包络
        var zEnv = [0, 1, 2].map(function (pos) {
          var bz = chainZoneAt(baseIt, pos);
          var zC = Object.assign({}, bz, {
            key: pos === 0 ? "L" : (pos === 1 ? "M" : "R"),
            isEndZone: pos !== 1,
            top: Object.assign({}, bz.top),
            bot: Object.assign({}, bz.bot),
            shear: Object.assign({}, bz.shear),
            forces: {
              top: Object.assign({}, (bz.forces && bz.forces.top) || {}),
              bot: Object.assign({}, (bz.forces && bz.forces.bot) || {})
            }
          });
          grpEntries.forEach(function (ge) {
            var gz = chainZoneAt(ge.items[si], pos);
            if (!gz) { return; }
            if (gz.top) {
              zC.top.asNeed = Math.max(zC.top.asNeed || 0, gz.top.asNeed || 0);
              zC.top.asMin = Math.max(zC.top.asMin || 0, gz.top.asMin || 0);
              zC.top.asCalc = Math.max(zC.top.asCalc || 0, gz.top.asCalc || 0);
            }
            if (gz.bot) {
              zC.bot.asNeed = Math.max(zC.bot.asNeed || 0, gz.bot.asNeed || 0);
              zC.bot.asMin = Math.max(zC.bot.asMin || 0, gz.bot.asMin || 0);
              zC.bot.asCalc = Math.max(zC.bot.asCalc || 0, gz.bot.asCalc || 0);
            }
            if (gz.forces && gz.forces.top) {
              zC.forces.top.Md = Math.max(Math.abs(zC.forces.top.Md || 0), Math.abs(gz.forces.top.Md || 0));
              zC.forces.top.Mq = Math.max(Math.abs(zC.forces.top.Mq || 0), Math.abs(gz.forces.top.Mq || 0));
            }
            if (gz.forces && gz.forces.bot) {
              zC.forces.bot.Md = Math.max(Math.abs(zC.forces.bot.Md || 0), Math.abs(gz.forces.bot.Md || 0));
              zC.forces.bot.Mq = Math.max(Math.abs(zC.forces.bot.Mq || 0), Math.abs(gz.forces.bot.Mq || 0));
            }
            if (gz.shear) {
              zC.shear.Vd = Math.max(zC.shear.Vd || 0, gz.shear.Vd || 0);
              zC.shear.asvNeed = Math.max(zC.shear.asvNeed || 0, gz.shear.asvNeed || 0);
              zC.shear.rhoSvMin = Math.max(zC.shear.rhoSvMin || 0, gz.shear.rhoSvMin || 0);
            }
          });
          return zC;
        });
        var maxLen = 0, envTor = baseR.torsion ? Object.assign({}, baseR.torsion) : null;
        grpEntries.forEach(function (ge) {
          var itG = ge.items[si];
          if ((itG.lenM || 0) > maxLen) { maxLen = itG.lenM || 0; }
          var tG = itG.r && itG.r.torsion;
          if (tG && !tG.isMinor) {
            if (!envTor || envTor.isMinor || (tG.Astl || 0) > (envTor.Astl || 0)) {
              envTor = Object.assign({}, tG);
            }
          }
        });
        var rEnv = Object.assign({}, baseR, {
          L: maxLen || baseR.L,
          zones: zEnv,
          torsion: envTor,
          overrides: {}
        });
        envItems.push({
          mid: baseIt.mid,
          r: rEnv,
          rev: false,
          lenM: maxLen || baseIt.lenM,
          isCantilever: baseIt.isCantilever,
          isCoupling: baseIt.isCoupling,
          isNonFrame: baseIt.isNonFrame,
          hSlab: baseIt.hSlab,
          elevDiff: baseIt.elevDiff
        });
      }
      // 保守取同组各梁最小柱宽作为锚固限径约束
      var hcIntMinG = 0, hcEndMinG = 0;
      grpEntries.forEach(function (ge) {
        if (ge.meta.hcIntMm > 0 && (!hcIntMinG || ge.meta.hcIntMm < hcIntMinG)) { hcIntMinG = ge.meta.hcIntMm; }
        if (ge.meta.hcEndMm > 0 && (!hcEndMinG || ge.meta.hcEndMm < hcEndMinG)) { hcEndMinG = ge.meta.hcEndMm; }
      });
      var envMeta = Object.assign({}, grpEntries[0].meta, {
        chainId: grpId + "_ENV",
        code: sharedCode,
        hcIntMm: hcIntMinG,
        hcEndMm: hcEndMinG,
        intersections: [],
        pingfaOpts: pfOpts
      });
      var envRes = coordinateBeamChainPingfa(envItems, envMeta);
      if (!envRes) { return null; }

      // 将包络后的统一实配钢筋、箍筋、腰筋写回组内每一根实体梁，并按各自内力重新校核 Mu/Vu/裂缝/挠度
      var outChains = [];
      grpEntries.forEach(function (ge, gi) {
        var chClone = Object.assign({}, envRes, {
          centralLines: envRes.centralLines.map(function (x) { return Object.assign({}, x); }),
          supportTops: envRes.supportTops.slice(),
          supportDetails: (envRes.supportDetails || []).map(function (d) { return Object.assign({}, d); }),
          spanInSitu: envRes.spanInSitu.map(function (s) { return Object.assign({}, s); }),
          intersections: (ge.meta.intersections || []).slice(),
          memberIds: ge.items.map(function (it) { return it.mid; })
        });
        ge.items.forEach(function (it, si) {
          var rPhys = it.r;
          var rE = envItems[si].r;
          var rbP = rPhys.rb || REBAR.HRB400;
          for (var pos = 0; pos < 3; pos++) {
            var zP = chainZoneAt(it, pos);
            var zE = rE.zones[pos];
            if (!zP || !zE) { continue; }
            zP.top.bar = zE.top.bar;
            zP.bot.bar = zE.bot.bar;
            if (zP.shear && zE.shear && zE.shear.stir) {
              var stE = zE.shear.stir;
              zP.shear.stir = stE;
              var fyvP = (stE.tag === "A") ? 270 : Math.min(rbP.fy, 360);
              zP.shear.fyv = fyvP;
              zP.shear.Vs = fyvP * stE.asv_s * zP.shear.h0 / 1000;
              zP.shear.Vu = zP.shear.Vc + zP.shear.Vs;
              zP.shear.rhoSvReal = stE.asv_s / Math.max(rPhys.geom.b || 300, 1);
              zP.shear.etaV = zP.shear.Vd > 1e-6 ? zP.shear.Vd / Math.max(zP.shear.Vu, 1e-9) : 0;
              zP.shear.ok = zP.shear.secOk && (zP.shear.Vu + 1e-6 >= zP.shear.Vd) && (zP.shear.rhoSvReal + 1e-9 >= zP.shear.rhoSvMin);
            }
          }
          rPhys.stirrup = rPhys.zones.map(function (z) { return z.shear.stir; }).reduce(function (a, b2) { return b2.asv_s > a.asv_s ? b2 : a; }, rPhys.zones[0].shear.stir);
          rPhys.waist = rE.waist ? Object.assign({}, rE.waist) : null;
          if (rPhys.waist && rPhys.waist.kind === "N" && rPhys.torsion) { rPhys.torsion.waistText = rPhys.waist.text; }
          refreshBeamAfterPingfa(rPhys);
          // 同步更新每跨 r.pingfa
          var pfE = rE.pingfa;
          if (pfE) {
            var isRev = !!it.rev;
            var leftT = isRev ? pfE.rightTop : pfE.leftTop;
            var rightT = isRev ? pfE.leftTop : pfE.rightTop;
            rPhys.pingfa = Object.assign({}, pfE, {
              leftTop: leftT,
              rightTop: rightT,
              chain: chClone
            });
          }
        });
        stampChainCodeAndMerge(ge, chClone, sharedCode, grpId, gi, grpEntries.length, maxDiffPct, allGrpMids, true);
        outChains.push(chClone);
      });
      return outChains;
    }

    // 顺序编号：每个独立归并组共享一个连续梁号（如 4 根相同梁共用 KL1(3)，下一类不同梁编为 KL2(3)）
    var seqByType = { WKL: 0, KL: 0, L: 0, XL: 0, LL: 0 };
    var outByIdx = new Array(rawEntries.length);
    groups.forEach(function (grp) {
      var firstEntry = rawEntries[grp.idxs[0]];
      var pref = firstEntry.chRes.prefix || "KL";
      seqByType[pref] = (seqByType[pref] || 0) + 1;
      var sharedCode = pref + seqByType[pref] + (firstEntry.chRes.spanTag || "");
      var grpId = fTag + "_" + sharedCode;
      var maxDiffPct = Math.round(grp.maxDiff * 1000) / 10; // e.g. 8.4 (%)
      var allGrpMids = [];
      grp.idxs.forEach(function (idx) {
        rawEntries[idx].items.forEach(function (it) { allGrpMids.push(it.mid); });
      });

      if (grp.idxs.length === 1 || grp.exact) {
        grp.idxs.forEach(function (idx, gi) {
          var ent = rawEntries[idx];
          stampChainCodeAndMerge(ent, ent.chRes, sharedCode, grpId, gi, grp.idxs.length, maxDiffPct, allGrpMids, false);
          outByIdx[idx] = ent.chRes;
        });
      } else {
        var grpEntries = grp.idxs.map(function (idx) { return rawEntries[idx]; });
        var envChains = applyEnvelopeMergeToGroup(grpEntries, sharedCode, grpId, maxDiffPct, allGrpMids);
        if (envChains && envChains.length === grp.idxs.length) {
          grp.idxs.forEach(function (idx, gi) { outByIdx[idx] = envChains[gi]; });
        } else {
          grp.idxs.forEach(function (idx, gi) {
            var ent = rawEntries[idx];
            stampChainCodeAndMerge(ent, ent.chRes, sharedCode, grpId, gi, grp.idxs.length, maxDiffPct, allGrpMids, false);
            outByIdx[idx] = ent.chRes;
          });
        }
      }
    });

    return outByIdx.filter(Boolean);
  }

  // 兼容旧单跨 buildBeamPingfa 接口（若尚未协调，直接按 22G101-1 格式化输出）
  function buildBeamPingfa(r) {
    if (!r) { return null; }
    if (r.pingfa && r.pingfa.chain) { return r.pingfa; }
    var zs = (r && r.zones) || [];
    var isCoupling = !!r.isCouplingBeam;
    var bMm = Math.round((r.geom && r.geom.b) || ((r.sec && r.sec.b) ? r.sec.b * 1000 : 300));
    var hMm = Math.round((r.geom && r.geom.h) || ((r.sec && r.sec.h) ? r.sec.h * 1000 : 500));
    var beamCode = (isCoupling ? "LL" : "KL") + (r.mid != null ? r.mid : "");
    var dim = bMm + "×" + hMm;
    var head = beamCode + " " + dim;
    var stirObj = formatSpanStirrupPingfa(r, false, false);
    var stirStr = stirObj.text;

    var zL = zs[0] || null, zM = zs[1] || null, zR = zs[2] || null;
    var tbL = (zL && zL.top && zL.top.bar) || (r.topBars3 && r.topBars3[0]) || r.asRealTop;
    var tbM = (zM && zM.top && zM.top.bar) || (r.topBars3 && r.topBars3[1]) || r.asRealTop;
    var tbR = (zR && zR.top && zR.top.bar) || (r.topBars3 && r.topBars3[2]) || r.asRealTop;
    var bbL = (zL && zL.bot && zL.bot.bar) || (r.botBars3 && r.botBars3[0]) || r.asRealBot;
    var bbM = (zM && zM.bot && zM.bot.bar) || (r.botBars3 && r.botBars3[1]) || r.asRealBot;
    var bbR = (zR && zR.bot && zR.bot.bar) || (r.botBars3 && r.botBars3[2]) || r.asRealBot;

    var topContBar = tbM || tbL || tbR;
    if (tbL && topContBar && tbL.area < topContBar.area - 1e-3) { topContBar = tbL; }
    if (tbR && topContBar && tbR.area < topContBar.area - 1e-3) { topContBar = tbR; }
    var botContBar = bbL || bbM || bbR;
    if (bbR && botContBar && bbR.area < botContBar.area - 1e-3) { botContBar = bbR; }
    if (bbM && botContBar && bbM.area < botContBar.area - 1e-3) { botContBar = bbM; }

    var topCont = fmtPingfaBar(topContBar, true);
    var botCont = fmtPingfaBar(botContBar, false);
    var contLine = (topCont && botCont) ? (topCont + "; " + botCont) : (topCont || botCont || "—");

    var leftTop = (tbL && topContBar && tbL.area > topContBar.area + 1e-3) ? fmtPingfaBar(tbL, true) : "";
    var rightTop = (tbR && topContBar && tbR.area > topContBar.area + 1e-3) ? fmtPingfaBar(tbR, true) : "";
    var midTop = (tbM && topContBar && tbM.area > topContBar.area + 1e-3) ? fmtPingfaBar(tbM, true) : "";
    var midBot = (bbM && botContBar && bbM.area > botContBar.area + 1e-3) ? fmtPingfaBar(bbM, false) : "";
    var leftBot = (bbL && botContBar && bbL.area > botContBar.area + 1e-3) ? fmtPingfaBar(bbL, false) : "";
    var rightBot = (bbR && botContBar && bbR.area > botContBar.area + 1e-3) ? fmtPingfaBar(bbR, false) : "";

    var waist = (r.waist && r.waist.text) || ((r.torsion && !r.torsion.isMinor && r.torsion.waistText) ? r.torsion.waistText : "");
    var diag = (r.couplingInfo && r.couplingInfo.needDiagRebar && r.couplingInfo.diagText) ? r.couplingInfo.diagText : "";
    var extraLine = [waist, diag].filter(Boolean).join(" ");

    var inSituParts = [];
    if (leftTop) { inSituParts.push("左支座 " + leftTop); }
    if (midTop) { inSituParts.push("跨中上 " + midTop); }
    if (rightTop) { inSituParts.push("右支座 " + rightTop); }
    if (midBot) { inSituParts.push("跨中下 " + midBot); }
    if (leftBot) { inSituParts.push("左下 " + leftBot); }
    if (rightBot) { inSituParts.push("右下 " + rightBot); }

    var centerLine = [head, stirStr, contLine, extraLine].filter(Boolean).join("  ");
    var summary = inSituParts.length ? (centerLine + " ｜ " + inSituParts.join(" · ")) : centerLine;

    return {
      code: beamCode, dim: dim, head: head, stirrup: stirStr,
      topCont: topCont, botCont: botCont, contLine: contLine,
      leftTop: leftTop, midTop: midTop, rightTop: rightTop,
      midBot: midBot, leftBot: leftBot, rightBot: rightBot,
      waist: waist, diag: diag, extraLine: extraLine,
      centerLine: centerLine, inSituText: inSituParts.join(" · "), summary: summary
    };
  }

  /* ---------------- 8. 辅助：控制内力、层间位移角、全楼设计 ---------------- */

  function ctrlForces(ana) {
    var out = {};
    if (!ana || !ana.byMember) { return out; }
    Object.keys(ana.byMember).forEach(function (key) {
      var els = ana.byMember[key], best = { N: 0, V: 0, M: 0, T: 0 }, bm = -1, maxT = 0;
      els.forEach(function (el) {
        if (Math.abs(el.torsion || 0) > maxT) { maxT = Math.abs(el.torsion || 0); }
        (el.forces || []).forEach(function (p) {
          if (Math.abs(p.T || 0) > maxT) { maxT = Math.abs(p.T || 0); }
          var mAbs = Math.max(Math.abs(p.M || 0), Math.abs(p.My || 0), Math.abs(p.Mz || 0));
          if (mAbs > bm) { bm = mAbs; best = { N: el.axial || 0, V: p.S != null ? p.S : (p.Vy || 0), M: (p.Mz != null ? p.Mz : p.M) || 0, T: maxT }; }
        });
      });
      best.T = maxT;
      out[key] = best;
    });
    return out;
  }

  function storyDrift(ana, model, H) {
    if (!ana || !model) { return { stories: [], maxRatio: 0 }; }
    var st = (ana.all && ana.all.length && ana.u && ana.u.length >= ana.all.length * 6 - 1e-9) ? 6 : 3;
    var hasZ = (model.nodes || []).some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    function avgComp(ids, comp) {
      var s = 0, n = 0;
      ids.forEach(function (id) {
        var gi = ana.idx[id];
        if (gi !== undefined) { s += ana.u[st * gi + comp] || 0; n++; }
      });
      return n ? s / n : 0;
    }
    var sm = model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length ? model.storyMeta : null;
    if (sm) {
      var storiesM = [], maxRM = 0;
      var baseIds = (model.nodes || []).filter(function (n) {
        return Math.abs((hasZ ? (n.z || 0) : n.y) - sm.stories[0].baseElev) <= 0.05;
      }).map(function (n) { return n.id; });
      for (var si = 0; si < sm.stories.length; si++) {
        var cur = sm.stories[si];
        var loIds = si === 0 ? baseIds : sm.stories[si - 1].nodeIds;
        var upIds = cur.nodeIds || [];
        var dhM = cur.h || (cur.topElev - cur.baseElev) || H || 4;
        var dx = Math.abs(avgComp(upIds, 0) - avgComp(loIds, 0));
        var dy = st === 6 ? Math.abs(avgComp(upIds, 1) - avgComp(loIds, 1)) : 0;
        var driftM = Math.max(dx, dy);
        var ratioM = driftM / dhM;
        if (ratioM > maxRM) { maxRM = ratioM; }
        storiesM.push({ storyNo: cur.storyNo, name: cur.name, y0: cur.baseElev, y1: cur.topElev, h: dhM, drift: driftM * 1000, driftX: dx * 1000, driftY: dy * 1000, ratio: ratioM });
      }
      return { stories: storiesM, maxRatio: maxRM, source: "yjk" };
    }
    var ys = {};
    model.nodes.forEach(function (n) {
      var lvl = hasZ ? (n.z || 0) : n.y;
      var k = Math.round(lvl * 1e6) / 1e6;
      (ys[k] = ys[k] || []).push(n.id);
    });
    var levels = Object.keys(ys).map(Number).sort(function (a, b) { return a - b; });
    var stories = [], maxR = 0;
    for (var i = 1; i < levels.length; i++) {
      var up = avgComp(ys[levels[i]], 0), lo = avgComp(ys[levels[i - 1]], 0);
      var dh = levels[i] - levels[i - 1] || H || 4;
      var drift = Math.abs(up - lo);
      var ratio = drift / dh;
      if (ratio > maxR) { maxR = ratio; }
      stories.push({ y0: levels[i - 1], y1: levels[i], h: dh, drift: drift * 1000, ratio: ratio });
    }
    return { stories: stories, maxRatio: maxR };
  }

  /* ---------------- 8A. GB 50011 规范抗震内力调整全链条 ---------------- */
  var SEISMIC_AMP_TBL = {
    "1":    { etaC: 1.7, etaC0: 1.7,  etaVb: 1.3, etaVc: 1.5, weakAmp: 1.25, wallMuLim: 0.50, wallYbzLim: 0.20 },
    "2":    { etaC: 1.5, etaC0: 1.5,  etaVb: 1.2, etaVc: 1.3, weakAmp: 1.15, wallMuLim: 0.60, wallYbzLim: 0.30 },
    "3":    { etaC: 1.3, etaC0: 1.3,  etaVb: 1.1, etaVc: 1.2, weakAmp: 1.15, wallMuLim: 0.60, wallYbzLim: 0.30 },
    "4":    { etaC: 1.2, etaC0: 1.15, etaVb: 1.0, etaVc: 1.1, weakAmp: 1.15, wallMuLim: 0.60, wallYbzLim: 99 },
    "none": { etaC: 1.0, etaC0: 1.0,  etaVb: 1.0, etaVc: 1.0, weakAmp: 1.00, wallMuLim: 0.60, wallYbzLim: 99 }
  };

  function buildSeismicContext(model, nodesMap, args) {
    var nodes = (model && model.nodes) || [];
    var hasZ = nodes.some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    function nZ(n) { return hasZ ? (n.z || 0) : (n.y || 0); }
    function nY(n) { return hasZ ? (n.y || 0) : 0; }
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
    nodes.forEach(function (n) {
      if (n.x < minX) { minX = n.x; } if (n.x > maxX) { maxX = n.x; }
      var y = nY(n), z = nZ(n);
      if (y < minY) { minY = y; } if (y > maxY) { maxY = y; }
      if (z < minZ) { minZ = z; }
    });
    var is3D = (maxY - minY) > 1e-6;
    var weakSet = {};
    (args.weakStories || []).forEach(function (s) { weakSet[s] = true; });
    return {
      hasZ: hasZ, is3D: is3D, minX: minX, maxX: maxX, minY: minY, maxY: maxY, minZ: minZ,
      weakSet: weakSet,
      v02AmpByStory: args.v02AmpByStory || {},
      beamNegFactor: (args.beamNegFactor != null && isFinite(args.beamNegFactor)) ? Math.max(0.75, Math.min(1.0, Number(args.beamNegFactor))) : 0.85,
      enableSeismicAdj: args.enableSeismicAdj !== false
    };
  }

  function memberStoryNoOf(model, m, nodesMap, hasZ) {
    if (model && model.storyMeta && model.storyMeta.memberStoryMap && model.storyMeta.memberStoryMap[m.id]) {
      return model.storyMeta.memberStoryMap[m.id].storyNo || 0;
    }
    var A = nodesMap[m.a], B = nodesMap[m.b];
    if (!A || !B) { return 1; }
    var zHi = Math.max(hasZ ? (A.z || 0) : (A.y || 0), hasZ ? (B.z || 0) : (B.y || 0));
    return Math.max(1, Math.round(zHi / 3.6));
  }

  function computeSeismicAdjMeta(kind, m, nodesMap, seisCtx, seismicId, model) {
    var grade = SEISMIC_AMP_TBL[seismicId] ? seismicId : "none";
    var tb = SEISMIC_AMP_TBL[grade];
    var A = nodesMap[m.a], B = nodesMap[m.b];
    var nZ = function (n) { return seisCtx.hasZ ? (n.z || 0) : (n.y || 0); };
    var nY = function (n) { return seisCtx.hasZ ? (n.y || 0) : 0; };
    var isBottomCol = false, isCorner = false;
    if (kind === "col" && A && B) {
      var zLo = Math.min(nZ(A), nZ(B));
      isBottomCol = (zLo <= seisCtx.minZ + 0.05);
      var cx = 0.5 * (A.x + B.x), cy = 0.5 * (nY(A) + nY(B));
      var onX = (Math.abs(cx - seisCtx.minX) <= 0.08 || Math.abs(cx - seisCtx.maxX) <= 0.08);
      var onY = !seisCtx.is3D || (Math.abs(cy - seisCtx.minY) <= 0.08 || Math.abs(cy - seisCtx.maxY) <= 0.08);
      isCorner = onX && onY && (seisCtx.maxX - seisCtx.minX > 0.5);
    }
    var stNo = memberStoryNoOf(model, m, nodesMap, seisCtx.hasZ);
    var isWeakStory = !!seisCtx.weakSet[stNo];
    var v02Amp = (kind === "col" && seisCtx.v02AmpByStory[stNo] > 1.0) ? Number(seisCtx.v02AmpByStory[stNo]) : 1.0;

    var enabled = seisCtx.enableSeismicAdj && (grade !== "none" || (kind === "beam" && seisCtx.beamNegFactor < 0.999));
    var cornerAmp = (grade !== "none" && isCorner) ? 1.10 : 1.0;
    var weakAmp = (grade !== "none" && isWeakStory) ? tb.weakAmp : 1.0;
    var etaCUse = (grade !== "none" && kind === "col") ? (isBottomCol ? tb.etaC0 : tb.etaC) : 1.0;
    var etaVUse = (grade !== "none") ? (kind === "col" ? tb.etaVc : (kind === "beam" ? tb.etaVb : 1.0)) : 1.0;
    var totalMAmp = (kind === "col") ? (etaCUse * cornerAmp * v02Amp) : 1.0;
    var totalVAmp = etaVUse * cornerAmp * weakAmp * v02Amp;
    var beamNegFactor = (kind === "beam" && seisCtx.enableSeismicAdj) ? seisCtx.beamNegFactor : 1.0;

    return {
      enabled: enabled, grade: grade, storyNo: stNo,
      isCorner: isCorner, isBottomCol: isBottomCol, isWeakStory: isWeakStory,
      beamNegFactor: beamNegFactor, etaC: etaCUse, etaV: etaVUse,
      cornerAmp: cornerAmp, weakAmp: weakAmp, v02Amp: v02Amp,
      totalMAmp: Math.round(totalMAmp * 1000) / 1000,
      totalVAmp: Math.round(totalVAmp * 1000) / 1000,
      _rawMAmp: totalMAmp, _rawVAmp: totalVAmp
    };
  }

  /**
   * 零组合对象分配流式管线：直接在 Float64Array (ulsVals/slsVals) 上执行 GB 50011/50010 抗震内力调整，
   * 并一次遍历提取紧凑 stations 包络与三区段控制内力（_beamZones / _colZones），消除全楼设计百万级临时对象。
   */
  function buildCompactProfileFromBuffers(bufRes, comboCtx, kind, L_m, b_mm, h_mm, adjMeta) {
    var xs = bufRes.xs, nSt = bufRes.nSt, nUls = bufRes.nUls;
    var ulsVals = bufRes.ulsVals, slsVals = bufRes.slsVals;
    var ulsDefs = comboCtx.ulsDefs, idRefs = comboCtx.comboIdRefs;
    var isCol = (kind === "col" || kind === "brace");
    var invL = L_m > 1e-9 ? (1 / L_m) : 0;

    // 1) 梁端竖向荷载负弯矩调幅（GB 50010 §5.4）+ 跨中正弯矩静力平衡补偿（原地 Float64Array）
    if (adjMeta.enabled && kind === "beam" && adjMeta.beamNegFactor < 0.999 && nSt >= 3 && nUls > 0) {
      var bnf = adjMeta.beamNegFactor;
      var lastBase = (nSt - 1) * nUls * 6;
      for (var ci = 0; ci < nUls; ci++) {
        if (ulsDefs[ci].seismic) { continue; }
        var mL = ulsVals[ci * 6 + 4];
        var mR = ulsVals[lastBase + ci * 6 + 4];
        var dML = (mL < 0) ? Math.abs(mL) * (1 - bnf) : 0;
        var dMR = (mR < 0) ? Math.abs(mR) * (1 - bnf) : 0;
        if (dML <= 1e-9 && dMR <= 1e-9) { continue; }
        for (var si1 = 0; si1 < nSt; si1++) {
          var rt1 = xs[si1] * invL;
          var off1 = (si1 * nUls + ci) * 6 + 4;
          if (rt1 <= 0.25 + 1e-7 || rt1 >= 0.75 - 1e-7) {
            if (ulsVals[off1] < 0) { ulsVals[off1] *= bnf; }
          } else {
            ulsVals[off1] += (1 - rt1) * dML + rt1 * dMR;
          }
        }
      }
    }

    // 2) 抗震组合内力放大（强柱弱梁 / 强剪弱弯 / 角柱 / 薄弱层 / 0.2V0）
    if (adjMeta.enabled && adjMeta.grade !== "none" && nUls > 0) {
      var mAmp = adjMeta._rawMAmp != null ? adjMeta._rawMAmp : adjMeta.totalMAmp;
      var vAmp = adjMeta._rawVAmp != null ? adjMeta._rawVAmp : adjMeta.totalVAmp;
      var doM = mAmp > 1.0 + 1e-6;
      var doV = vAmp > 1.0 + 1e-6;
      if (doM || doV) {
        for (var ui2 = 0; ui2 < nUls; ui2++) {
          if (!ulsDefs[ui2].seismic) { continue; }
          for (var si2 = 0; si2 < nSt; si2++) {
            var off2 = (si2 * nUls + ui2) * 6;
            if (doM) { ulsVals[off2 + 3] *= mAmp; ulsVals[off2 + 4] *= mAmp; }
            if (doV) { ulsVals[off2 + 1] *= vAmp; ulsVals[off2 + 2] *= vAmp; }
          }
        }
      }
    }

    // 3) 生成紧凑 stations 包络并同步提取三区段控制力
    var stations = new Array(nSt);
    var zDefs = isCol ? [
      { key: "L", name: "柱底截面", rangeText: "[0, 0.25L]",    r0: 0,    r1: 0.25 },
      { key: "M", name: "柱中截面", rangeText: "[0.25L, 0.75L]", r0: 0.25, r1: 0.75 },
      { key: "R", name: "柱顶截面", rangeText: "[0.75L, L]",    r0: 0.75, r1: 1.0  }
    ] : [
      { key: "L", name: "左支座截面", rangeText: "[0, 0.25L]",    r0: 0,    r1: 0.25 },
      { key: "M", name: "跨中截面",   rangeText: "[0.25L, 0.75L]", r0: 0.25, r1: 0.75 },
      { key: "R", name: "右支座截面", rangeText: "[0.75L, L]",    r0: 0.75, r1: 1.0  }
    ];

    var zCnt = [0, 0, 0];
    var bTop, bBot, bSh;
    var cCtrl, cScore, cAx, cMaxComp, cV, cMaxV;
    var sMinAx, sMinAxVal, sMaxMx, sMaxMxVal, sMaxMy, sMaxMyVal;
    var hm = Math.max(h_mm / 1000, 0.2), bm = Math.max(b_mm / 1000, 0.2);
    // 预取柱两端站位索引，用于记录同一组合下的柱底/柱顶弯矩 (M1, M2) 以计算等效弯矩系数 βm
    var siBot = 0, siTop = Math.max(0, nSt - 1);

    if (isCol) {
      cCtrl = [null, null, null]; cScore = [-1, -1, -1];
      cAx = [null, null, null]; cMaxComp = [-1e18, -1e18, -1e18];
      cV = [null, null, null]; cMaxV = [-1, -1, -1];
      sMinAx = [null, null, null]; sMinAxVal = [1e18, 1e18, 1e18];
      sMaxMx = [null, null, null]; sMaxMxVal = [-1, -1, -1];
      sMaxMy = [null, null, null]; sMaxMyVal = [-1, -1, -1];
    } else {
      bTop = [
        { Md: 0, x: 0, comboId: "—", comboName: "无负弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 },
        { Md: 0, x: 0.25 * L_m, comboId: "—", comboName: "无负弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 },
        { Md: 0, x: 0.75 * L_m, comboId: "—", comboName: "无负弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 }
      ];
      bBot = [
        { Md: 0, x: 0.125 * L_m, comboId: "—", comboName: "无正弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 },
        { Md: 0, x: 0.5 * L_m,   comboId: "—", comboName: "无正弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 },
        { Md: 0, x: 0.875 * L_m, comboId: "—", comboName: "无正弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 }
      ];
      bSh = [
        { Vd: 0, Vsign: 0, x: 0, comboId: "—", comboName: "零剪力", formula: "—", N: 0 },
        { Vd: 0, Vsign: 0, x: 0.25 * L_m, comboId: "—", comboName: "零剪力", formula: "—", N: 0 },
        { Vd: 0, Vsign: 0, x: 0.75 * L_m, comboId: "—", comboName: "零剪力", formula: "—", N: 0 }
      ];
    }

    for (var si = 0; si < nSt; si++) {
      var x = xs[si];
      var ratio = x * invL;
      var zone = ratio <= 0.25 + 1e-7 ? "L" : (ratio >= 0.75 - 1e-7 ? "R" : "M");
      var inL = ratio <= 0.25 + 1e-6;
      var inM = ratio >= 0.25 - 1e-6 && ratio <= 0.75 + 1e-6;
      var inR = ratio >= 0.75 - 1e-6;
      if (inL) { zCnt[0]++; }
      if (inM) { zCnt[1]++; }
      if (inR) { zCnt[2]++; }

      var stBase = si * nUls * 6;
      var Mmax = -1e18, Mmin = 1e18, Vmax = 0, Vpos = 0, Vneg = 0, Nmax = -1e18, Nmin = 1e18, Tmax = 0;
      var iMmax = -1, iMmin = -1, iVmax = -1;
      for (var ui = 0; ui < nUls; ui++) {
        var o = stBase + ui * 6;
        var Nv = ulsVals[o], Vy = ulsVals[o + 1], Vz = ulsVals[o + 2];
        var My = ulsVals[o + 3], Mz = ulsVals[o + 4], Tv = ulsVals[o + 5];
        if (Mz > Mmax) { Mmax = Mz; iMmax = ui; }
        if (Mz < Mmin) { Mmin = Mz; iMmin = ui; }
        var aV = Math.abs(Vy);
        if (aV >= Vmax) { Vmax = aV; iVmax = ui; }
        if (Vy > Vpos) { Vpos = Vy; }
        if (Vy < Vneg) { Vneg = Vy; }
        if (Nv > Nmax) { Nmax = Nv; }
        if (Nv < Nmin) { Nmin = Nv; }
        var aT = Math.abs(Tv);
        if (aT > Tmax) { Tmax = aT; }

        if (isCol) {
          var Nd = -Nv;
          var MxA = Math.abs(Mz), MyA = Math.abs(My);
          // 注意：solver 局部坐标系中 Vy 为沿强轴腹板主剪力，Vz 为沿弱轴翼缘剪力
          var Vweb = aV, Vflg = Math.abs(Vz);
          var Vtot = Math.hypot(Vweb, Vflg);
          var score = MxA / hm + MyA / bm + (Nd < 0 ? Math.abs(Nd) * 1.2 : Nd * 0.12);
          function makeColCand(udObj) {
            var oBot = siBot * nUls * 6 + ui * 6;
            var oTop = siTop * nUls * 6 + ui * 6;
            return {
              Nd: Nd, Mx: MxA, My: MyA, Vx: Vflg, Vy: Vweb, V: Vtot, T: aT,
              M1x: ulsVals[oBot + 4], M2x: ulsVals[oTop + 4],
              M1y: ulsVals[oBot + 3], M2y: ulsVals[oTop + 3],
              x: x, comboId: udObj.id, comboName: udObj.name, formula: udObj.formula
            };
          }
          for (var ziC = 0; ziC < 3; ziC++) {
            if ((ziC === 0 && !inL) || (ziC === 1 && !inM) || (ziC === 2 && !inR)) { continue; }
            if (score > cScore[ziC]) {
              cScore[ziC] = score;
              cCtrl[ziC] = makeColCand(ulsDefs[ui]);
            }
            if (Nd > cMaxComp[ziC]) {
              cMaxComp[ziC] = Nd;
              cAx[ziC] = makeColCand(ulsDefs[ui]);
            }
            if (Nd < sMinAxVal[ziC]) {
              sMinAxVal[ziC] = Nd;
              sMinAx[ziC] = makeColCand(ulsDefs[ui]);
            }
            if (MxA > sMaxMxVal[ziC]) {
              sMaxMxVal[ziC] = MxA;
              sMaxMx[ziC] = makeColCand(ulsDefs[ui]);
            }
            if (MyA > sMaxMyVal[ziC]) {
              sMaxMyVal[ziC] = MyA;
              sMaxMy[ziC] = makeColCand(ulsDefs[ui]);
            }
            if (Vtot > cMaxV[ziC]) {
              cMaxV[ziC] = Vtot;
              var udV = ulsDefs[ui];
              cV[ziC] = {
                Vx: Vweb, Vy: Vflg, Vweb: Vweb, Vflg: Vflg, V: Vtot, T: aT,
                Nd: Nd, Mx: MxA, My: MyA,
                M1x: ulsVals[siBot * nUls * 6 + ui * 6 + 4], M2x: ulsVals[siTop * nUls * 6 + ui * 6 + 4],
                M1y: ulsVals[siBot * nUls * 6 + ui * 6 + 3], M2y: ulsVals[siTop * nUls * 6 + ui * 6 + 3],
                x: x, comboId: udV.id, comboName: udV.name, formula: udV.formula
              };
            }
          }
        }
      }
      if (!nUls) { Mmax = 0; Mmin = 0; Nmax = 0; Nmin = 0; }
      var sOff = si * 4;
      var MkMax = slsVals[sOff], MkMin = slsVals[sOff + 1], MqMax = slsVals[sOff + 2], MqMin = slsVals[sOff + 3];

      stations[si] = {
        x: x, ratio: ratio, zone: zone,
        env: {
          Mmax: Mmax, Mmin: Mmin,
          MmaxCombo: iMmax >= 0 ? idRefs[iMmax] : null,
          MminCombo: iMmin >= 0 ? idRefs[iMmin] : null,
          Vmax: Vmax, Vpos: Vpos, Vneg: Vneg,
          VmaxCombo: iVmax >= 0 ? idRefs[iVmax] : null,
          Nmax: Nmax, Nmin: Nmin, Tmax: Tmax,
          MkMax: MkMax, MkMin: MkMin, MqMax: MqMax, MqMin: MqMin
        }
      };

      if (!isCol) {
        for (var ziB = 0; ziB < 3; ziB++) {
          if ((ziB === 0 && !inL) || (ziB === 1 && !inM) || (ziB === 2 && !inR)) { continue; }
          if (Mmin < -bTop[ziB].Md) {
            var dMin = iMmin >= 0 ? ulsDefs[iMmin] : null;
            bTop[ziB] = {
              Md: -Mmin, x: x,
              comboId: dMin ? dMin.id : "U", comboName: dMin ? dMin.name : "基本组合", formula: dMin ? dMin.formula : "",
              Mk: Math.max(0, -MkMin), Mq: Math.max(0, -MqMin),
              N: iMmin >= 0 ? ulsVals[stBase + iMmin * 6] : 0
            };
          }
          if (Mmax > bBot[ziB].Md) {
            var dMax = iMmax >= 0 ? ulsDefs[iMmax] : null;
            bBot[ziB] = {
              Md: Mmax, x: x,
              comboId: dMax ? dMax.id : "U", comboName: dMax ? dMax.name : "基本组合", formula: dMax ? dMax.formula : "",
              Mk: Math.max(0, MkMax), Mq: Math.max(0, MqMax),
              N: iMmax >= 0 ? ulsVals[stBase + iMmax * 6] : 0
            };
          }
          if (Vmax > bSh[ziB].Vd) {
            var dV = iVmax >= 0 ? ulsDefs[iVmax] : null;
            bSh[ziB] = {
              Vd: Vmax, Vsign: iVmax >= 0 ? ulsVals[stBase + iVmax * 6 + 1] : 0, x: x,
              comboId: dV ? dV.id : "U", comboName: dV ? dV.name : "基本组合", formula: dV ? dV.formula : "",
              N: iVmax >= 0 ? ulsVals[stBase + iVmax * 6] : 0
            };
          }
        }
      }
    }

    var out = { _compact: true, xs: xs, stations: stations };
    if (isCol) {
      var colZones = new Array(3);
      for (var zc = 0; zc < 3; zc++) {
        var dfC = zDefs[zc];
        var ctrlZ = cCtrl[zc] || { Nd: 0, Mx: 0, My: 0, x: dfC.r0 * L_m, comboId: "—", comboName: "无荷载", formula: "—" };
        var shZ = cV[zc] || { Vx: 0, Vy: 0, Vweb: 0, Vflg: 0, V: 0, T: 0, Nd: 0, Mx: 0, My: 0, x: dfC.r0 * L_m, comboId: "—", comboName: "无荷载", formula: "—" };
        var candList = [];
        var seenKey = {};
        [
          { tag: "压弯最不利", obj: ctrlZ },
          { tag: "最大轴压", obj: cAx[zc] },
          { tag: "最小轴压/轴拉", obj: sMinAx[zc] },
          { tag: "最大强轴弯矩", obj: sMaxMx[zc] },
          { tag: "最大弱轴弯矩", obj: sMaxMy[zc] },
          { tag: "最大剪力", obj: cV[zc] ? { Nd: shZ.Nd || 0, Mx: shZ.Mx || 0, My: shZ.My || 0, Vx: shZ.Vflg || 0, Vy: shZ.Vweb || 0, V: shZ.V || 0, T: shZ.T || 0, M1x: shZ.M1x || 0, M2x: shZ.M2x || 0, M1y: shZ.M1y || 0, M2y: shZ.M2y || 0, x: shZ.x, comboId: shZ.comboId, comboName: shZ.comboName, formula: shZ.formula } : null }
        ].forEach(function (it) {
          if (!it.obj) { return; }
          var k = (it.obj.comboId || "") + "@" + (it.obj.x != null ? it.obj.x.toFixed(3) : "0");
          if (seenKey[k]) {
            seenKey[k].tags.push(it.tag);
          } else {
            var cp = Object.assign({ tags: [it.tag] }, it.obj);
            seenKey[k] = cp;
            candList.push(cp);
          }
        });
        colZones[zc] = {
          key: dfC.key, name: dfC.name, rangeText: dfC.rangeText,
          xRange: [dfC.r0 * L_m, dfC.r1 * L_m], sampleCount: Math.max(1, zCnt[zc]),
          ctrl: ctrlZ,
          axialMax: cAx[zc] || ctrlZ,
          shear: shZ,
          steelCandidates: candList
        };
      }
      out._colZones = colZones;
    } else {
      var beamZones = new Array(3);
      for (var zb = 0; zb < 3; zb++) {
        var dfB = zDefs[zb];
        beamZones[zb] = {
          key: dfB.key, name: dfB.name, rangeText: dfB.rangeText,
          xRange: [dfB.r0 * L_m, dfB.r1 * L_m], sampleCount: Math.max(1, zCnt[zb]),
          top: bTop[zb], bot: bBot[zb], shear: bSh[zb]
        };
      }
      out._beamZones = beamZones;
    }
    return out;
  }

  function applySeismicAdjustmentsToProfile(prof, kind, m, nodesMap, seisCtx, seismicId, model, opts) {
    var adjMeta = computeSeismicAdjMeta(kind, m, nodesMap, seisCtx, seismicId, model);
    var grade = adjMeta.grade;
    var enabled = adjMeta.enabled;
    var totalMAmp = adjMeta._rawMAmp != null ? adjMeta._rawMAmp : adjMeta.totalMAmp;
    var totalVAmp = adjMeta._rawVAmp != null ? adjMeta._rawVAmp : adjMeta.totalVAmp;
    var beamNegFactor = adjMeta.beamNegFactor;
    delete adjMeta._rawMAmp; delete adjMeta._rawVAmp;
    if (!prof || !Array.isArray(prof.stations) || !enabled) {
      return { profile: prof, seismicAdj: adjMeta };
    }

    // inPlace=true（全楼设计临时采样）直接原地修改避免深拷贝 25×N 组合对象；外部调用保持不可变深拷贝
    var out = (opts && opts.inPlace) ? prof : { xs: prof.xs.slice(), stations: prof.stations.map(function (st) {
      return {
        x: st.x, ratio: st.ratio, zone: st.zone, byCase: st.byCase,
        slsk: st.slsk, slsq: st.slsq,
        uls: (st.uls || []).map(function (u) { return Object.assign({}, u); }),
        env: Object.assign({}, st.env || {})
      };
    }) };

    var sts = out.stations;
    var nSt = sts.length;

    // 1) 梁端竖向荷载负弯矩调幅（GB 50010 §5.4）+ 跨中正弯矩静力平衡补偿
    if (kind === "beam" && beamNegFactor < 0.999 && nSt >= 3) {
      var stL = sts[0], stR = sts[nSt - 1];
      var ulsL = stL.uls || [], ulsR = stR.uls || [];
      var nC = ulsL.length;
      for (var ci = 0; ci < nC; ci++) {
        var uL = ulsL[ci], uR = ulsR[ci];
        if (!uL || uL.seismic) { continue; }
        var dML = (uL.M < 0) ? Math.abs(uL.M) * (1 - beamNegFactor) : 0;
        var dMR = (uR && uR.M < 0) ? Math.abs(uR.M) * (1 - beamNegFactor) : 0;
        if (dML <= 1e-9 && dMR <= 1e-9) { continue; }
        for (var si1 = 0; si1 < nSt; si1++) {
          var st1 = sts[si1];
          var u1 = st1.uls && st1.uls[ci];
          if (!u1) { continue; }
          if ((st1.zone === "L" || st1.zone === "R") && u1.M < 0) {
            u1.M *= beamNegFactor;
            u1.Mz = u1.M;
          } else if (st1.zone === "M") {
            var comp = (1 - st1.ratio) * dML + st1.ratio * dMR;
            u1.M += comp;
            u1.Mz = u1.M;
          }
        }
      }
    }

    // 2) 抗震组合内力放大（强柱弱梁 / 强剪弱弯 / 角柱 / 薄弱层 / 0.2V0）
    if (grade !== "none") {
      var doM = totalMAmp > 1.0 + 1e-6;
      var doV = totalVAmp > 1.0 + 1e-6;
      if (doM || doV) {
        for (var si2 = 0; si2 < nSt; si2++) {
          var uArr2 = sts[si2].uls || [];
          for (var ui2 = 0; ui2 < uArr2.length; ui2++) {
            var u2 = uArr2[ui2];
            if (!u2.seismic) { continue; }
            if (doM) { u2.M *= totalMAmp; u2.Mz *= totalMAmp; u2.My *= totalMAmp; }
            if (doV) { u2.V *= totalVAmp; u2.Vy *= totalVAmp; u2.Vz *= totalVAmp; }
          }
        }
      }
    }

    // 3) 重算各站位 ULS 包络极值
    for (var si3 = 0; si3 < nSt; si3++) {
      var st3 = sts[si3];
      var uArr3 = st3.uls || [];
      if (!uArr3.length) { continue; }
      var Mmax = -1e18, Mmin = 1e18, Vmax = 0, Vpos = 0, Vneg = 0, Nmax = -1e18, Nmin = 1e18, Tmax = 0;
      var MmaxC = null, MminC = null, VmaxC = null;
      for (var ui3 = 0; ui3 < uArr3.length; ui3++) {
        var v = uArr3[ui3];
        if (v.M > Mmax) { Mmax = v.M; MmaxC = v; }
        if (v.M < Mmin) { Mmin = v.M; MminC = v; }
        var aV = Math.abs(v.V);
        if (aV >= Vmax) { Vmax = aV; VmaxC = v; }
        if (v.V > Vpos) { Vpos = v.V; }
        if (v.V < Vneg) { Vneg = v.V; }
        if (v.N > Nmax) { Nmax = v.N; }
        if (v.N < Nmin) { Nmin = v.N; }
        var aT = Math.abs(v.T || 0);
        if (aT > Tmax) { Tmax = aT; }
      }
      st3.env.Mmax = Mmax; st3.env.Mmin = Mmin; st3.env.MmaxCombo = MmaxC; st3.env.MminCombo = MminC;
      st3.env.Vmax = Vmax; st3.env.Vpos = Vpos; st3.env.Vneg = Vneg; st3.env.VmaxCombo = VmaxC;
      st3.env.Nmax = Nmax; st3.env.Nmin = Nmin; st3.env.Tmax = Tmax;
    }
    return { profile: out, seismicAdj: adjMeta };
  }

  /* ---------------- 8B. 剪力墙与楼板规范配筋设计（GB 50010 / GB 50011） ---------------- */

  function pickAreaMeshBar(asReqPerM, isDouble) {
    // 返回双排或单排分布筋实配方案（asReqPerM: mm²/m）
    var layers = isDouble ? 2 : 1;
    var dias = [8, 10, 12, 14, 16];
    var gaps = [200, 180, 150, 125, 100];
    for (var i = 0; i < dias.length; i++) {
      for (var j = 0; j < gaps.length; j++) {
        var area1 = Math.PI * dias[i] * dias[i] / 4;
        var prov = layers * area1 * (1000 / gaps[j]);
        if (prov >= asReqPerM - 1e-6) {
          return {
            dia: dias[i], gap: gaps[j], layers: layers, areaPerM: Math.round(prov),
            text: (isDouble ? "双排" : "") + "Φ" + dias[i] + "@" + gaps[j]
          };
        }
      }
    }
    return { dia: 16, gap: 100, layers: layers, areaPerM: Math.round(layers * 201 * 10), text: (isDouble ? "双排" : "") + "Φ16@100" };
  }

  function designWall(a, areaElems, sec, mat, rebar, opts) {
    opts = opts || {};
    var cProp = concOf(mat || "C30");
    var rProp = rebarOf((rebar && rebar.grade) || "HRB400");
    var grade = SEISMIC_AMP_TBL[opts.seismicId] ? opts.seismicId : "none";
    var tb = SEISMIC_AMP_TBL[grade];
    var bw = Math.max(100, ((sec && sec.t) || 0.25) * 1000); // mm
    var nodesMap = opts.nodesMap || {};
    var pts = (a.nodes || []).map(function (id) { return nodesMap[id]; }).filter(Boolean);
    var xs = pts.map(function (p) { return p.x; });
    var ys = pts.map(function (p) { return isFinite(p.z) ? (p.y || 0) : 0; });
    var zs = pts.map(function (p) { return isFinite(p.z) ? p.z : (p.y || 0); });
    var hwM = Math.max(0.5, Math.hypot(Math.max.apply(null, xs) - Math.min.apply(null, xs), Math.max.apply(null, ys) - Math.min.apply(null, ys)));
    var HwM = Math.max(0.5, Math.max.apply(null, zs) - Math.min.apply(null, zs));
    var hw = hwM * 1000, hw0 = hw - 300;
    if (hw0 < 0.7 * hw) { hw0 = 0.85 * hw; }

    // 积分墙片壳单元内力得 N (轴压正), V (面内剪力), M (面内弯矩)
    var elems = (areaElems || []).filter(function (ae) { return ae.aid === a.id && ae.s; });
    var N = 0, V = 0, M = 0;
    if (elems.length) {
      var nSum = 0, vSum = 0, mMax = 0;
      elems.forEach(function (ae) {
        nSum += -(ae.s.ny || ae.s.nz || 0); // 竖向压应力为负 -> 轴压为正
        vSum += Math.abs(ae.s.nxy || ae.s.nxz || 0);
        mMax = Math.max(mMax, Math.abs(ae.s.mx || 0), Math.abs(ae.s.my || 0));
      });
      var avgN = nSum / elems.length; // kN/m
      var avgV = vSum / elems.length; // kN/m
      N = Math.max(0, avgN * hwM);
      V = avgV * hwM;
      M = Math.max(V * HwM * 0.5, mMax * hwM);
    }
    var gammaRE = grade !== "none" ? 0.85 : 1.0;
    var muN = (N * 1000) / Math.max(cProp.fc * bw * hw, 1);
    var axialOk = muN <= tb.wallMuLim + 1e-6;
    var isConstrainedEdge = (grade !== "none") && (muN > tb.wallYbzLim);

    // 水平分布筋（GB 50011 §6.4.6 偏心受压剪力墙斜截面受剪）
    var lambda = Math.max(1.5, Math.min(2.2, HwM / hwM));
    var Vc = (1 / (lambda - 0.5)) * (0.4 * cProp.ft * bw * hw0 + 0.1 * Math.min(N * 1000, 0.2 * cProp.fc * bw * hw)) / 1000; // kN
    var Vreq = Math.max(0, V * gammaRE - Vc);
    var ashOverS = (Vreq * 1000) / Math.max(0.8 * rProp.fy * hw0, 1); // mm²/mm
    var rhoMin = (grade === "1" || grade === "2" || grade === "3") ? 0.0025 : 0.0020;
    var asHorizPerM = Math.max(ashOverS * 1000, rhoMin * bw * 1000);
    var asVertPerM = Math.max(rhoMin * bw * 1000, (M > 0 ? (M * 1e6 / Math.max(rProp.fy * hw0 * hwM, 1)) * 0.25 : 0));
    var horizSpec = pickAreaMeshBar(asHorizPerM, true);
    var vertSpec = pickAreaMeshBar(asVertPerM, true);

    // 边缘构件纵筋（GB 50011 §6.4.5）
    var lc = Math.max(400, Math.round((isConstrainedEdge ? 0.20 : 0.12) * hw));
    var AcEdge = bw * lc;
    var rhoEdgeMin = isConstrainedEdge ? (grade === "1" ? 0.012 : 0.010) : 0.008;
    var asEdgeReq = Math.max(rhoEdgeMin * AcEdge, isConstrainedEdge ? 6 * 201 : 6 * 154);
    var nEdgeBars = Math.max(6, Math.ceil(asEdgeReq / 201));
    if (nEdgeBars % 2 === 1) { nEdgeBars++; }
    var edgeType = isConstrainedEdge ? "约束边缘构件 (YBZ)" : "构造边缘构件 (GBZ)";
    var edgeText = edgeType + " lc=" + lc + "mm, " + nEdgeBars + "Φ16";

    // 受剪截面条件 V <= (1/γRE) * 0.20 * fc * bw * hw0
    var VmaxLim = (0.20 * cProp.fc * bw * hw0 / 1000) / gammaRE;
    var shearSecOk = V <= VmaxLim + 1e-6;
    var ok = axialOk && shearSecOk;
    var wallFailTags = [];
    if (!axialOk) { wallFailTags.push("轴压超限"); }
    if (!shearSecOk) { wallFailTags.push("剪压超限"); }
    var wallEta = Math.max(tb.wallMuLim > 1e-6 ? muN / tb.wallMuLim : 0, VmaxLim > 1e-6 ? V / VmaxLim : 0);
    return {
      aid: a.id, kind: "wall", mat: (mat && mat.label) || "C30", t: bw / 1000, hw: hwM, Hw: HwM,
      N: N, V: V, M: M, muN: muN, muNLim: tb.wallMuLim, axialOk: axialOk, shearSecOk: shearSecOk,
      isConstrainedEdge: isConstrainedEdge, edgeType: edgeType, edgeText: edgeText, lc: lc, asEdgeReq: Math.round(asEdgeReq),
      rhoSh: horizSpec.areaPerM / (bw * 1000), rhoSv: vertSpec.areaPerM / (bw * 1000),
      horizSpec: horizSpec, vertSpec: vertSpec, ok: ok,
      planInfo: {
        muN: muN, muNLim: tb.wallMuLim,
        edgeTag: isConstrainedEdge ? "YBZ" : "GBZ",
        edgeAsCm2: Math.round(asEdgeReq) / 100,
        edgeBarText: nEdgeBars + "Φ16",
        horizText: horizSpec.text.replace(/^双排/, ""),
        vertText: vertSpec.text.replace(/^双排/, ""),
        rhoShPct: +(horizSpec.areaPerM / (bw * 1000) * 100).toFixed(2),
        rhoSvPct: +(vertSpec.areaPerM / (bw * 1000) * 100).toFixed(2),
        maxEta: wallEta,
        failTags: wallFailTags
      }
    };
  }

  function makeSlabMeshSpec(dia, gap, isDouble) {
    var d = Math.max(6, Math.round(Number(dia) || 8));
    var s = Math.max(50, Math.round(Number(gap) || 150));
    var layers = isDouble ? 2 : 1;
    var area1 = Math.PI * d * d / 4;
    var prov = layers * area1 * (1000 / s);
    return {
      dia: d, gap: s, layers: layers, area1: area1, areaPerM: Math.round(prov), areaExact: prov,
      text: (isDouble ? "双排" : "") + "Φ" + d + "@" + s
    };
  }

  function evalSlabSection(key, name, dir, isTop, Md, cProp, rProp, h, h0, asDist, overrideBar) {
    var b = 1000; // 取 1m 板带宽度 (mm)
    var a1 = cProp.a1 || 1.0, b1 = cProp.b1 || 0.8;
    var xib = b1 / (1 + rProp.fy / (rProp.Es * 0.0033));
    var alphaSmax = xib * (1 - 0.5 * xib);
    var M = Math.max(0, Math.abs(Number(Md) || 0));
    var M_Nmm = M * 1e6;
    var alphaS = M_Nmm / Math.max(a1 * cProp.fc * b * h0 * h0, 1);
    var overReinf = alphaS > alphaSmax + 1e-9;
    var xi = alphaS < 0.5 ? (1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS))) : xib;
    if (xi > xib) { xi = xib; }
    var x = xi * h0;
    var xLim = xib * h0;
    var asCalc = (a1 * cProp.fc * b * x) / rProp.fy;
    var rhoMin = Math.max(0.0020, 0.45 * cProp.ft / rProp.fy);
    var asMin = rhoMin * b * h;
    var asNeed = Math.max(asCalc, asMin);

    var spec = (overrideBar && overrideBar.dia > 0 && overrideBar.gap > 0)
      ? makeSlabMeshSpec(overrideBar.dia, overrideBar.gap, false)
      : pickAreaMeshBar(asNeed, false);
    if (!spec.area1) { spec.area1 = Math.PI * spec.dia * spec.dia / 4; }
    if (!spec.areaExact) { spec.areaExact = spec.area1 * (1000 / spec.gap); }

    var asReal = spec.areaExact;
    var rhoReal = asReal / (b * h);
    var xReal = (rProp.fy * asReal) / (a1 * cProp.fc * b);
    var xRealEff = Math.min(xReal, xLim);
    var Mu = a1 * cProp.fc * b * xRealEff * (h0 - 0.5 * xRealEff) * 1e-6;
    var etaM = Mu > 1e-9 ? (M / Mu) : (M > 1e-6 ? 9.99 : 0);
    var margin = M > 1e-6 ? ((Mu - M) / M) : 1.0;
    var capOk = Mu + 1e-6 >= M;
    var minOk = asReal + 1e-6 >= asMin;
    var ok = !overReinf && capOk && minOk;

    return {
      key: key, name: name, dir: dir, isTop: !!isTop,
      b: b, h: h, asDist: asDist, h0: h0,
      Md: M, a1: a1, b1: b1, xib: xib, alphaSmax: alphaSmax,
      alphaS: alphaS, xi: xi, x: x, xLim: xLim, overReinf: overReinf,
      asCalc: asCalc, rhoMin: rhoMin, asMin: asMin, asNeed: asNeed,
      spec: spec, asReal: asReal, rhoReal: rhoReal,
      xReal: xReal, xRealEff: xRealEff, Mu: Mu, etaM: etaM, margin: margin,
      capOk: capOk, minOk: minOk, ok: ok
    };
  }

  // 楼板按裂缝与挠度控制自动优选板筋网格（在满足承载力前提下，优先最小面积的细直径密布方案）
  function upgradeSlabSectionsForSLS(sections, geom, cProp, rProp, env, loadInfo, ovBars, rebuildSec) {
    var serv = evalSlabServiceability(sections, geom, cProp, rProp, env, loadInfo);
    var dias = [8, 10, 12, 14, 16];
    var gaps = [200, 180, 150, 125, 100];
    var meshCands = [];
    for (var di = 0; di < dias.length; di++) {
      for (var gi = 0; gi < gaps.length; gi++) {
        var a1 = Math.PI * dias[di] * dias[di] / 4;
        meshCands.push({ dia: dias[di], gap: gaps[gi], areaExact: a1 * (1000 / gaps[gi]) });
      }
    }
    meshCands.sort(function (a, b) { return a.areaExact - b.areaExact || a.dia - b.dia; });

    var qRatioQ = (loadInfo && loadInfo.qUls > 1e-6) ? (loadInfo.qSlsq / loadInfo.qUls) : 0.68;
    var cs = clamp(geom.c, 20, 65);
    var changed = false;

    for (var si = 0; si < sections.length; si++) {
      var sec = sections[si];
      var ci = serv.crackItems[si];
      if (!ci || ci.ok || (ovBars && ovBars[sec.key])) { continue; }
      var Mq = sec.Md * qRatioQ;
      for (var mi = 0; mi < meshCands.length; mi++) {
        var mc = meshCands[mi];
        if (mc.areaExact + 1e-6 < sec.asNeed) { continue; }
        var rhoTe = clamp(mc.areaExact / (0.5 * 1000 * geom.h), 0.01, 0.10);
        var sigmaSq = (Mq * 1e6) / (0.87 * sec.h0 * mc.areaExact);
        var psi = sigmaSq > 1e-6 ? clamp(1.1 - 0.65 * cProp.ftk / (rhoTe * sigmaSq), 0.2, 1.0) : 0.2;
        var wmax = Mq > 1e-6 ? 1.9 * psi * (sigmaSq / rProp.Es) * (1.9 * cs + 0.08 * mc.dia / rhoTe) : 0;
        if (wmax <= env.wLim + 1e-6) {
          sections[si] = rebuildSec(sec, { dia: mc.dia, gap: mc.gap });
          sections[si].slsControlled = "crack";
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      serv = evalSlabServiceability(sections, geom, cProp, rProp, env, loadInfo);
    }
    // 短跨挠度超限时尝试增大短跨板底正筋
    if (!serv.defl.ok) {
      var shortIdx = (geom.lx <= geom.ly) ? 0 : 1;
      var sSec = sections[shortIdx];
      if (sSec && !(ovBars && ovBars[sSec.key])) {
        for (var mj = 0; mj < meshCands.length; mj++) {
          var mc2 = meshCands[mj];
          if (mc2.areaExact <= sSec.asReal + 1e-6) { continue; }
          var trialSec = rebuildSec(sSec, { dia: mc2.dia, gap: mc2.gap });
          var trialList = sections.slice();
          trialList[shortIdx] = trialSec;
          var trialServ = evalSlabServiceability(trialList, geom, cProp, rProp, env, loadInfo);
          if (trialServ.defl.ok && trialServ.crackItems[shortIdx].ok) {
            trialSec.slsControlled = sSec.slsControlled ? "crack+defl" : "defl";
            sections[shortIdx] = trialSec;
            serv = trialServ;
            break;
          }
        }
      }
    }
    return serv;
  }

  function evalSlabServiceability(sections, geom, cProp, rProp, env, loadInfo) {
    var h = geom.h, cCov = geom.c, lx = geom.lx, ly = geom.ly;
    var lShort = Math.min(lx, ly);
    var qRatioK = (loadInfo && loadInfo.qUls > 1e-6) ? (loadInfo.qSlsk / loadInfo.qUls) : 0.76;
    var qRatioQ = (loadInfo && loadInfo.qUls > 1e-6) ? (loadInfo.qSlsq / loadInfo.qUls) : 0.68;

    // 1) 最大裂缝宽度验算（GB 50010 §7.1.2）：取 6 控制截面中 Mq 驱动应力最不利截面
    var crackItems = sections.map(function (sec) {
      var Mq = sec.Md * qRatioQ;
      var asR = Math.max(sec.asReal, 1);
      var rhoTe = clamp(asR / (0.5 * 1000 * h), 0.01, 0.10);
      var cs = clamp(cCov, 20, 65);
      var deq = sec.spec.dia;
      var sigmaSq = (Mq * 1e6) / (0.87 * sec.h0 * asR);
      var psi = sigmaSq > 1e-6 ? clamp(1.1 - 0.65 * cProp.ftk / (rhoTe * sigmaSq), 0.2, 1.0) : 0.2;
      var wmax = Mq > 1e-6
        ? 1.9 * psi * (sigmaSq / rProp.Es) * (1.9 * cs + 0.08 * deq / rhoTe)
        : 0;
      return {
        key: sec.key, name: sec.name, Md: sec.Md, Mq: Mq, h0: sec.h0, asReal: asR,
        dia: deq, gap: sec.spec.gap, specText: sec.spec.text,
        cCov: cCov, cs: cs, rhoTe: rhoTe, sigmaSq: sigmaSq, psi: psi,
        wmax: wmax, wLim: env.wLim, ok: wmax <= env.wLim + 1e-6
      };
    });
    var worstCrack = crackItems.reduce(function (a, b2) { return b2.wmax > a.wmax ? b2 : a; }, crackItems[0]);

    // 2) 短跨受弯挠度与跨厚比验算（GB 50010 §7.2.2 / §7.2.3 / 表 3.4.3 / §9.1.2）
    var cantInfo = loadInfo && loadInfo.cantilever;
    var shortSec = (lx <= ly) ? sections[0] : sections[1]; // botX or botY
    if (cantInfo && cantInfo.span > 1e-4) {
      var rsIdx = { L: 2, R: 3, B: 4, T: 5 }[cantInfo.rootSide];
      if (rsIdx != null && sections[rsIdx]) { shortSec = sections[rsIdx]; }
    }
    var Mk = shortSec.Md * qRatioK;
    var MqDef = shortSec.Md * qRatioQ;
    var asDef = Math.max(shortSec.asReal, 1);
    var rho = asDef / (1000 * shortSec.h0);
    var alphaE = rProp.Es / cProp.Ec;
    var rhoTeDef = clamp(asDef / (0.5 * 1000 * h), 0.01, 0.10);
    var sigmaSqDef = (MqDef * 1e6) / (0.87 * shortSec.h0 * asDef);
    var psiDef = sigmaSqDef > 1e-6 ? clamp(1.1 - 0.65 * cProp.ftk / (rhoTeDef * sigmaSqDef), 0.2, 1.0) : 0.2;
    var Bs = (rProp.Es * asDef * shortSec.h0 * shortSec.h0) / (1.15 * psiDef + 0.2 + 6 * alphaE * rho); // N·mm²/m
    var theta = 2.0;
    var B = (Mk > 1e-6) ? (Mk / (MqDef * (theta - 1) + Mk)) * Bs : Bs;
    var EcI0 = cProp.Ec * (1000 * Math.pow(h, 3) / 12);
    // 跨中挠度：悬挑板按 f = (1/4)·(Mk·Lc²)/B，限值按 2Lc/200（GB 50010 表3.4.3注2）；非悬挑按 αf·(Mk·l0²)/B
    var nFixShort = (loadInfo && loadInfo.nFixShort != null) ? loadInfo.nFixShort : 1;
    var alphaF = (cantInfo && cantInfo.span > 1e-4) ? 0.25 : (nFixShort === 2 ? (1 / 16) : (nFixShort === 1 ? (1 / 12) : (5 / 48)));
    var l0mm = (cantInfo && cantInfo.span > 1e-4) ? (cantInfo.span * 1000) : (lShort * 1000);
    var fVal = (B > 1e-6) ? (alphaF * (Mk * 1e6) * l0mm * l0mm / B) : 0; // mm
    var limDen = (cantInfo && cantInfo.span > 1e-4) ? 100 : (lShort < 7.0 ? 200 : (lShort <= 9.0 ? 250 : 300));
    var fLim = l0mm / limDen;
    var deflOk = fVal <= fLim + 1e-6;

    var isOneWay = (loadInfo && (loadInfo.loadMode === "oneWayX" || loadInfo.loadMode === "oneWayY"));
    var spanThickRatio = l0mm / h;
    var spanThickLim = (cantInfo && cantInfo.span > 1e-4) ? 12 : (isOneWay ? 35 : 40);
    var spanThickOk = spanThickRatio <= spanThickLim + 1e-6;

    return {
      crackItems: crackItems,
      crack: worstCrack,
      defl: {
        shortDir: (lx <= ly) ? "X" : "Y",
        shortSecName: shortSec.name,
        lShort: lShort, l0mm: l0mm, h0: shortSec.h0, asReal: asDef,
        Mk: Mk, Mq: MqDef, rho: rho, alphaE: alphaE, psi: psiDef,
        Bs: Bs, theta: theta, B: B, EcI0: EcI0,
        nFixShort: nFixShort, alphaF: alphaF,
        val: fVal, limDen: limDen, lim: fLim, ok: deflOk,
        spanThickRatio: spanThickRatio, spanThickLim: spanThickLim, spanThickOk: spanThickOk
      }
    };
  }

  /**
   * 经典导荷楼板（双向板 twoWay / 单向板 oneWayX / oneWayY）按 GB 50010 + 弹性双向板 Marcus 系数法计算全量配筋：
   * 返回板底 X/Y 跨中正筋 + 四边支座负筋（左 L / 右 R / 下 B / 上 T）+ 完整规范中间步骤（供计算书手工复核与微调反算）。
   */
  function designClassicSlab(slabSpec, opts) {
    opts = opts || {};
    var matLabel = (slabSpec && slabSpec.mat && slabSpec.mat.label) || (typeof (slabSpec && slabSpec.mat) === "string" ? slabSpec.mat : "C30");
    var grade = (slabSpec && slabSpec.rebar && slabSpec.rebar.grade) || opts.rebarGrade || "HRB400";
    var cProp = concOf(matLabel);
    var rProp = rebarOf(grade);
    var envBaseCS = envOf(opts.envId || (slabSpec && slabSpec.envId) || "1");
    var env = (opts.crackLim != null && opts.crackLim > 0) ? Object.assign({}, envBaseCS, { wLim: Number(opts.crackLim) }) : envBaseCS;
    var cCov = env.cSlab || 15;
    var h = Math.max(80, ((slabSpec && slabSpec.t) || 0.12) * 1000); // mm
    var asDistX = cCov + 5;  // 外层钢筋中心至板边距离（按 Φ10 预估 c + d/2）
    var asDistY = cCov + 13; // 内层钢筋中心至板边距离（c + 1.5d）
    var h0x = Math.max(50, h - asDistX);
    var h0y = Math.max(45, h - asDistY);

    // 几何跨度（m）
    var pts = (slabSpec && slabSpec.pts) || [];
    var lx = Number(slabSpec && slabSpec.lx) || 0;
    var ly = Number(slabSpec && slabSpec.ly) || 0;
    if ((lx <= 0 || ly <= 0) && pts.length >= 3) {
      var xs = pts.map(function (p) { return p.x; });
      var ys = pts.map(function (p) { return p.y; });
      lx = Math.max(0.5, Math.max.apply(null, xs) - Math.min.apply(null, xs));
      ly = Math.max(0.5, Math.max.apply(null, ys) - Math.min.apply(null, ys));
    }
    if (lx <= 0) { lx = 4.0; }
    if (ly <= 0) { ly = 4.0; }

    // 荷载组合（GB 55001-2021 §3.1.8 & GB 50009）
    var lds = (slabSpec && slabSpec.loads) || {};
    var gD = Math.abs(Number(lds.D) || 0);
    var gL = Math.abs(Number(lds.L) || 0);
    var usedSelfWeightFallback = false;
    if (gD < 1e-6 && gL < 1e-6) { gD = 25 * (h / 1000); usedSelfWeightFallback = true; }
    var qUls1 = 1.3 * gD + 1.5 * gL;
    var qUls2 = 1.35 * gD + 1.5 * 0.7 * gL;
    var qUls = Math.max(qUls1, qUls2);
    var ulsCtrl = qUls1 >= qUls2 ? "1.3D + 1.5L" : "1.35D + 1.5×0.7L";
    var qSlsk = gD + gL;
    var qSlsq = gD + 0.5 * gL;

    // 四边连续性（L=-X, R=+X, B=-Y, T=+Y；连续边固支，外边缘梁支座按弱嵌固处理）
    var fe = (slabSpec && slabSpec.fixedEdges) || { L: false, R: false, B: false, T: false };
    var fixL = !!fe.L, fixR = !!fe.R, fixB = !!fe.B, fixT = !!fe.T;
    var loadMode = (slabSpec && slabSpec.loadMode) || "twoWay";
    var nFX = (fixL ? 1 : 0) + (fixR ? 1 : 0);
    var nFY = (fixB ? 1 : 0) + (fixT ? 1 : 0);

    var mBotX = 0, mBotY = 0, mTopL = 0, mTopR = 0, mTopB = 0, mTopT = 0;
    var nu = 0.2;
    var momentDetail = {
      method: "twoWayMarcus", nu: nu, nFX: nFX, nFY: nFY,
      kX: 1, kY: 1, wX: 0.5, wY: 0.5, redX: 1, redY: 1,
      cMX0: 0, cMY0: 0, mX0: 0, mY0: 0, cSupX: 0, cSupY: 0, mSupXFix: 0, mSupYFix: 0
    };

    var cantSpec = (slabSpec && slabSpec.cantilever && slabSpec.cantilever.span > 1e-4) ? slabSpec.cantilever : null;
    if (cantSpec) {
      // 单边悬挑板：根部支座负弯矩 M_top = 0.5 * qUls * Lc²，板底及非根部配构造最小筋
      var Lc = cantSpec.span;
      var rootSide = cantSpec.rootSide || "L";
      var mCant = 0.5 * qUls * Lc * Lc;
      var mDistC = 0.2 * mCant;
      if (rootSide === "L") { mTopL = mCant; mTopB = mDistC; mTopT = mDistC; }
      else if (rootSide === "R") { mTopR = mCant; mTopB = mDistC; mTopT = mDistC; }
      else if (rootSide === "B") { mTopB = mCant; mTopL = mDistC; mTopR = mDistC; }
      else { mTopT = mCant; mTopL = mDistC; mTopR = mDistC; }
      mBotX = 0; mBotY = 0;
      momentDetail.method = "cantilever" + rootSide;
      momentDetail.cantileverSpan = Lc;
      momentDetail.mCant = mCant;
      momentDetail.wX = (rootSide === "L" || rootSide === "R") ? 1 : 0;
      momentDetail.wY = (rootSide === "B" || rootSide === "T") ? 1 : 0;
    } else if (loadMode === "oneWayX" || (loadMode === "twoWay" && ly / lx >= 3.0)) {
      var cMidX = nFX === 2 ? (1 / 24) : (nFX === 1 ? (1 / 14.2) : (1 / 8));
      var cSupFX = nFX === 2 ? (1 / 12) : (1 / 8);
      mBotX = cMidX * qUls * lx * lx;
      mTopL = (fixL ? cSupFX : (1 / 24)) * qUls * lx * lx;
      mTopR = (fixR ? cSupFX : (1 / 24)) * qUls * lx * lx;
      mBotY = 0.2 * mBotX;
      mTopB = 0.2 * mBotX;
      mTopT = 0.2 * mBotX;
      momentDetail.method = "oneWayX";
      momentDetail.wX = 1; momentDetail.wY = 0;
      momentDetail.cMX0 = cMidX; momentDetail.cSupX = cSupFX;
      momentDetail.mX0 = mBotX; momentDetail.mSupXFix = cSupFX * qUls * lx * lx;
    } else if (loadMode === "oneWayY" || (loadMode === "twoWay" && lx / ly >= 3.0)) {
      var cMidY = nFY === 2 ? (1 / 24) : (nFY === 1 ? (1 / 14.2) : (1 / 8));
      var cSupFY = nFY === 2 ? (1 / 12) : (1 / 8);
      mBotY = cMidY * qUls * ly * ly;
      mTopB = (fixB ? cSupFY : (1 / 24)) * qUls * ly * ly;
      mTopT = (fixT ? cSupFY : (1 / 24)) * qUls * ly * ly;
      mBotX = 0.2 * mBotY;
      mTopL = 0.2 * mBotY;
      mTopR = 0.2 * mBotY;
      momentDetail.method = "oneWayY";
      momentDetail.wX = 0; momentDetail.wY = 1;
      momentDetail.cMY0 = cMidY; momentDetail.cSupY = cSupFY;
      momentDetail.mY0 = mBotY; momentDetail.mSupYFix = cSupFY * qUls * ly * ly;
    } else {
      var kX = nFX === 2 ? 5.0 : (nFX === 1 ? 2.5 : 1.0);
      var kY = nFY === 2 ? 5.0 : (nFY === 1 ? 2.5 : 1.0);
      var lx4 = Math.pow(lx, 4), ly4 = Math.pow(ly, 4);
      var wX = (kX * ly4) / Math.max(kX * ly4 + kY * lx4, 1e-9);
      var wY = 1 - wX;
      var redX = Math.max(0.55, 1 - (5 / 6) * wX * wY * (nFX === 0 ? 1.0 : (nFX === 1 ? 0.85 : 0.72)));
      var redY = Math.max(0.55, 1 - (5 / 6) * wX * wY * (nFY === 0 ? 1.0 : (nFY === 1 ? 0.85 : 0.72)));
      var cMX0 = nFX === 2 ? (1 / 24) : (nFX === 1 ? (1 / 14.2) : (1 / 8));
      var cMY0 = nFY === 2 ? (1 / 24) : (nFY === 1 ? (1 / 14.2) : (1 / 8));
      var mX0 = wX * cMX0 * redX * qUls * lx * lx;
      var mY0 = wY * cMY0 * redY * qUls * ly * ly;
      mBotX = mX0 + nu * mY0;
      mBotY = mY0 + nu * mX0;

      var cSupX = nFX === 2 ? (1 / 12) : (1 / 8);
      var cSupY = nFY === 2 ? (1 / 12) : (1 / 8);
      var mSupXFix = 1.15 * wX * cSupX * qUls * lx * lx;
      var mSupYFix = 1.15 * wY * cSupY * qUls * ly * ly;
      mTopL = fixL ? mSupXFix : Math.max(0.5 * mBotX, mSupXFix * 0.35);
      mTopR = fixR ? mSupXFix : Math.max(0.5 * mBotX, mSupXFix * 0.35);
      mTopB = fixB ? mSupYFix : Math.max(0.5 * mBotY, mSupYFix * 0.35);
      mTopT = fixT ? mSupYFix : Math.max(0.5 * mBotY, mSupYFix * 0.35);

      momentDetail = {
        method: "twoWayMarcus", nu: nu, nFX: nFX, nFY: nFY,
        kX: kX, kY: kY, wX: wX, wY: wY, redX: redX, redY: redY,
        cMX0: cMX0, cMY0: cMY0, mX0: mX0, mY0: mY0,
        cSupX: cSupX, cSupY: cSupY, mSupXFix: mSupXFix, mSupYFix: mSupYFix
      };
    }

    var ovBars = (opts.overrides && opts.overrides.bars) || {};
    var secBotX = evalSlabSection("botX", "跨中板底 X 向正筋", "X", false, mBotX, cProp, rProp, h, h0x, asDistX, ovBars.botX);
    var secBotY = evalSlabSection("botY", "跨中板底 Y 向正筋", "Y", false, mBotY, cProp, rProp, h, h0y, asDistY, ovBars.botY);
    var secTopL = evalSlabSection("topL", "左支座板顶负筋（-X 边）", "X", true, mTopL, cProp, rProp, h, h0x, asDistX, ovBars.topL);
    var secTopR = evalSlabSection("topR", "右支座板顶负筋（+X 边）", "X", true, mTopR, cProp, rProp, h, h0x, asDistX, ovBars.topR);
    var secTopB = evalSlabSection("topB", "下支座板顶负筋（-Y 边）", "Y", true, mTopB, cProp, rProp, h, h0y, asDistY, ovBars.topB);
    var secTopT = evalSlabSection("topT", "上支座板顶负筋（+Y 边）", "Y", true, mTopT, cProp, rProp, h, h0y, asDistY, ovBars.topT);
    var sections = [secBotX, secBotY, secTopL, secTopR, secTopB, secTopT];

    var geom = { h: h, c: cCov, asDistX: asDistX, asDistY: asDistY, h0x: h0x, h0y: h0y, lx: lx, ly: ly, areaM2: lx * ly };
    var loadDetail = {
      gD: gD, gL: gL, usedSelfWeightFallback: usedSelfWeightFallback,
      qUls1: qUls1, qUls2: qUls2, qUls: qUls, ulsCtrl: ulsCtrl,
      qSlsk: qSlsk, qSlsq: qSlsq, loadMode: loadMode,
      cantilever: cantSpec,
      nFixShort: (lx <= ly) ? nFX : nFY
    };
    var serv = (opts.slsControlRebar !== false)
      ? upgradeSlabSectionsForSLS(sections, geom, cProp, rProp, env, loadDetail, ovBars, function (sec0, barOv) {
          return evalSlabSection(sec0.key, sec0.name, sec0.dir, sec0.isTop, sec0.Md, cProp, rProp, h, sec0.h0, sec0.asDist, barOv);
        })
      : evalSlabServiceability(sections, geom, cProp, rProp, env, loadDetail);
    secBotX = sections[0]; secBotY = sections[1]; secTopL = sections[2]; secTopR = sections[3]; secTopB = sections[4]; secTopT = sections[5];

    var overReinf = sections.some(function (s) { return s.overReinf; });
    var bendOk = sections.every(function (s) { return s.ok; });
    var ok = bendOk && serv.crack.ok && serv.defl.ok;
    var failTags = [];
    if (overReinf) { failTags.push("板超筋"); }
    else if (!bendOk) { failTags.push("受弯不足"); }
    if (!serv.crack.ok) { failTags.push("裂缝超限"); }
    if (!serv.defl.ok) { failTags.push("挠度超限"); }
    if (!serv.defl.spanThickOk) { failTags.push("板厚偏薄"); }

    var maxEta = Math.max.apply(null, sections.map(function (s) { return s.etaM; }).concat([
      serv.crack.wLim > 1e-6 ? serv.crack.wmax / serv.crack.wLim : 0,
      serv.defl.lim > 1e-6 ? serv.defl.val / serv.defl.lim : 0
    ]));
    if (overReinf) { maxEta = Math.max(maxEta, 1.15); }

    return {
      kind: "slab", classic: true, loadMode: loadMode,
      mat: matLabel, grade: grade, codeConc: opts.codeConc || "GB50010-2020",
      cc: cProp, rb: rProp, env: env, geom: geom, t: h / 1000,
      lx: lx, ly: ly, qUls: qUls, fixedEdges: { L: fixL, R: fixR, B: fixB, T: fixT },
      loadDetail: loadDetail, momentDetail: momentDetail,
      sections: sections,
      mxMax: Math.max(mBotX, mTopL, mTopR), myMax: Math.max(mBotY, mTopB, mTopT),
      mBotX: mBotX, mBotY: mBotY, mTopL: mTopL, mTopR: mTopR, mTopB: mTopB, mTopT: mTopT,
      asX: Math.round(secBotX.asNeed), asY: Math.round(secBotY.asNeed),
      asBotX: Math.round(secBotX.asNeed), asBotY: Math.round(secBotY.asNeed),
      asTopL: Math.round(secTopL.asNeed), asTopR: Math.round(secTopR.asNeed),
      asTopB: Math.round(secTopB.asNeed), asTopT: Math.round(secTopT.asNeed),
      specX: secBotX.spec, specY: secBotY.spec,
      specTopL: secTopL.spec, specTopR: secTopR.spec, specTopB: secTopB.spec, specTopT: secTopT.spec,
      crackDetail: serv.crack, crackItems: serv.crackItems, deflDetail: serv.defl,
      punchRatio: 0, punchOk: true, bendOk: bendOk, crackOk: serv.crack.ok, deflOk: serv.defl.ok, ok: ok,
      planInfo: {
        asXcm2m: +(secBotX.asNeed / 100).toFixed(1),
        asYcm2m: +(secBotY.asNeed / 100).toFixed(1),
        asBotXcm2m: +(secBotX.asNeed / 100).toFixed(1),
        asBotYcm2m: +(secBotY.asNeed / 100).toFixed(1),
        specXText: secBotX.spec.text,
        specYText: secBotY.spec.text,
        specBotXText: secBotX.spec.text,
        specBotYText: secBotY.spec.text,
        asTopLcm2m: +(secTopL.asNeed / 100).toFixed(1),
        asTopRcm2m: +(secTopR.asNeed / 100).toFixed(1),
        asTopBcm2m: +(secTopB.asNeed / 100).toFixed(1),
        asTopTcm2m: +(secTopT.asNeed / 100).toFixed(1),
        specTopLText: secTopL.spec.text,
        specTopRText: secTopR.spec.text,
        specTopBText: secTopB.spec.text,
        specTopTText: secTopT.spec.text,
        hMm: Math.round(h),
        lx: +lx.toFixed(2), ly: +ly.toFixed(2),
        spanThickRatio: +serv.defl.spanThickRatio.toFixed(1), spanThickLim: serv.defl.spanThickLim,
        fixedEdges: { L: fixL, R: fixR, B: fixB, T: fixT },
        qUls: +qUls.toFixed(2),
        punchRatio: 0,
        maxEta: maxEta,
        failTags: failTags
      }
    };
  }

  function designSlab(a, areaElems, sec, mat, rebar, opts) {
    opts = opts || {};
    var matLabel = (mat && mat.label) || "C30";
    var grade = (rebar && rebar.grade) || "HRB400";
    var cProp = concOf(matLabel);
    var rProp = rebarOf(grade);
    var envBaseS = envOf(opts.envId || "1");
    var env = (opts.crackLim != null && opts.crackLim > 0) ? Object.assign({}, envBaseS, { wLim: Number(opts.crackLim) }) : envBaseS;
    var cCov = env.cSlab || 15;
    var h = Math.max(80, ((sec && sec.t) || 0.12) * 1000); // mm
    var asDistX = cCov + 5;
    var asDistY = cCov + 13;
    var h0 = Math.max(50, h - asDistX);
    var h0y = Math.max(45, h - asDistY);
    var nodesMap = opts.nodesMap || {};
    var polyPts = (a.nodes || []).map(function (id) { return nodesMap[id]; }).filter(Boolean);
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    polyPts.forEach(function (p) {
      var py = isFinite(p.z) ? (p.y || 0) : 0;
      if (p.x < minX) { minX = p.x; } if (p.x > maxX) { maxX = p.x; }
      if (py < minY) { minY = py; } if (py > maxY) { maxY = py; }
    });
    var lx = isFinite(minX) ? Math.max(0.5, maxX - minX) : (Number(opts.lx) || 4.0);
    var ly = isFinite(minY) ? Math.max(0.5, maxY - minY) : (Number(opts.ly) || 4.0);
    var cx = isFinite(minX) ? 0.5 * (minX + maxX) : 0;
    var cy = isFinite(minY) ? 0.5 * (minY + maxY) : 0;

    var elems = (areaElems || []).filter(function (ae) { return ae.aid === a.id && ae.s; });
    // 1.6 弹性膜楼板（仅面内刚度、无面外弯曲刚度）：免弯矩配筋，按构造温度收缩筋配置
    if (a.elasticMembrane || a.etype === "membrane" || a.shellMode === "membrane" || opts.elasticMembrane) {
      var memEmpty = evalSlabSection("mem", "弹性膜构造筋", "X", false, 0, cProp, rProp, h, h0, asDistX, null);
      var memSpec = memEmpty.spec;
      return {
        aid: a.id, kind: "slab", classic: false, loadMode: "elasticMembrane", isMembrane: true, shellMode: "membrane",
        mat: matLabel, grade: grade, codeConc: opts.codeConc || "GB50010-2020",
        cc: cProp, rb: rProp, env: env, geom: geom, t: h / 1000, lx: lx, ly: ly,
        momentDetail: { method: "elasticMembrane", elemCount: elems.length, mxMax: 0, myMax: 0, mxyMax: 0, vxMax: 0, vyMax: 0, comboEnvelope: false, comboEnvelopeCount: 0 },
        sections: [memEmpty],
        mxMax: 0, myMax: 0, vmax: 0,
        comboEnvelope: false, comboEnvelopeCount: 0,
        asX: Math.round(memEmpty.asNeed), asY: Math.round(memEmpty.asNeed),
        specX: memSpec, specY: memSpec,
        specTopL: memSpec, specTopR: memSpec, specTopB: memSpec, specTopT: memSpec,
        bendOk: true, crackOk: true, deflOk: true, punchOk: true, ok: true,
        planInfo: {
          asXcm2m: +(memEmpty.asNeed / 100).toFixed(1), asYcm2m: +(memEmpty.asNeed / 100).toFixed(1),
          specXText: memSpec.text, specYText: memSpec.text,
          hMm: Math.round(h), lx: +lx.toFixed(2), ly: +ly.toFixed(2),
          text: "弹性膜(免配筋)", isMembrane: true, maxEta: 0, failTags: []
        }
      };
    }

    var mxMax = 0, myMax = 0, mxyMax = 0, vxMax = 0, vyMax = 0;
    var mxRawMax = 0, myRawMax = 0;
    var mxPos = 0, myPos = 0, mxNegL = 0, mxNegR = 0, myNegB = 0, myNegT = 0;
    var comboEnvCount = 0;
    function accumSlabMoment(mxv, myv, mxyv, vxv, vyv, ex, ey) {
      var mxy = Math.abs(mxyv || 0);
      mxRawMax = Math.max(mxRawMax, Math.abs(mxv));
      myRawMax = Math.max(myRawMax, Math.abs(myv));
      mxyMax = Math.max(mxyMax, mxy);
      var mxAbs = Math.abs(mxv) + mxy, myAbs = Math.abs(myv) + mxy;
      mxMax = Math.max(mxMax, mxAbs);
      myMax = Math.max(myMax, myAbs);
      vxMax = Math.max(vxMax, Math.abs(vxv || 0));
      vyMax = Math.max(vyMax, Math.abs(vyv || 0));
      if (mxv >= 0) { mxPos = Math.max(mxPos, mxv + mxy); }
      else {
        if (ex <= cx + 1e-6) { mxNegL = Math.max(mxNegL, -mxv + mxy); }
        if (ex >= cx - 1e-6) { mxNegR = Math.max(mxNegR, -mxv + mxy); }
      }
      if (myv >= 0) { myPos = Math.max(myPos, myv + mxy); }
      else {
        if (ey <= cy + 1e-6) { myNegB = Math.max(myNegB, -myv + mxy); }
        if (ey >= cy - 1e-6) { myNegT = Math.max(myNegT, -myv + mxy); }
      }
    }

    // 1.2 弹性壳板 femShell 多组合 Wood-Armer 包络
    var ulsCombosSlab = [];
    if (opts.caseAnas && Array.isArray(opts.combos) && opts.combos.length) {
      for (var ciS = 0; ciS < opts.combos.length; ciS++) {
        var cbS = opts.combos[ciS];
        if (!cbS || cbS.enabled === false || (cbS.category && String(cbS.category).indexOf("SLS") === 0)) { continue; }
        if (!cbS.factors || typeof cbS.factors !== "object") { continue; }
        ulsCombosSlab.push(cbS);
      }
    }
    var usedComboEnv = false;
    if (ulsCombosSlab.length > 0 && opts.caseAidMap) {
      var aidMap = opts.caseAidMap;
      var refLen = 0;
      var validCases = [];
      for (var vc = 0; vc < ulsCombosSlab.length; vc++) {
        var fkList = Object.keys(ulsCombosSlab[vc].factors);
        for (var fk = 0; fk < fkList.length; fk++) {
          var ck = fkList[fk];
          if (Math.abs(Number(ulsCombosSlab[vc].factors[ck]) || 0) > 1e-9 && aidMap[ck] && aidMap[ck][a.id] && aidMap[ck][a.id].length > refLen) {
            refLen = aidMap[ck][a.id].length;
          }
        }
      }
      if (refLen > 0) {
        usedComboEnv = true;
        comboEnvCount = ulsCombosSlab.length;
        for (var eiS = 0; eiS < refLen; eiS++) {
          var exS = cx, eyS = cy;
          var refEl = elems[eiS] || null;
          if (refEl) {
            exS = (refEl.cx != null) ? refEl.cx : ((refEl.x != null) ? refEl.x : cx);
            eyS = (refEl.cy != null) ? refEl.cy : ((refEl.y != null) ? refEl.y : cy);
          }
          for (var cIdx = 0; cIdx < ulsCombosSlab.length; cIdx++) {
            var facMap = ulsCombosSlab[cIdx].factors;
            var mxC = 0, myC = 0, mxyC = 0, vxC = 0, vyC = 0, hitC = false;
            var fks = Object.keys(facMap);
            for (var fi = 0; fi < fks.length; fi++) {
              var cidS = fks[fi], fvS = Number(facMap[cidS]) || 0;
              if (!fvS) { continue; }
              var cArr = aidMap[cidS] && aidMap[cidS][a.id];
              var cEl = cArr && cArr[eiS];
              if (!cEl || !cEl.s) { continue; }
              mxC += fvS * (cEl.s.mx || 0);
              myC += fvS * (cEl.s.my || 0);
              mxyC += fvS * (cEl.s.mxy || 0);
              vxC += fvS * (cEl.s.vx || 0);
              vyC += fvS * (cEl.s.vy || 0);
              if (!refEl) {
                exS = (cEl.cx != null) ? cEl.cx : ((cEl.x != null) ? cEl.x : cx);
                eyS = (cEl.cy != null) ? cEl.cy : ((cEl.y != null) ? cEl.y : cy);
              }
              hitC = true;
            }
            if (hitC) { accumSlabMoment(mxC, myC, mxyC, vxC, vyC, exS, eyS); }
          }
        }
      }
    }
    if (!usedComboEnv) {
      elems.forEach(function (ae) {
        var ex = (ae.cx != null) ? ae.cx : ((ae.x != null) ? ae.x : cx);
        var ey = (ae.cy != null) ? ae.cy : ((ae.y != null) ? ae.y : cy);
        accumSlabMoment(ae.s.mx || 0, ae.s.my || 0, ae.s.mxy || 0, ae.s.vx || 0, ae.s.vy || 0, ex, ey);
      });
    }

    var mBotX = Math.max(mxPos, mxMax * 0.65);
    var mBotY = Math.max(myPos, myMax * 0.65);
    var mTopL = Math.max(mxNegL, mxMax * 0.85);
    var mTopR = Math.max(mxNegR, mxMax * 0.85);
    var mTopB = Math.max(myNegB, myMax * 0.85);
    var mTopT = Math.max(myNegT, myMax * 0.85);

    var ovBars = (opts.overrides && opts.overrides.bars) || {};
    var secBotX = evalSlabSection("botX", "跨中板底 X 向正筋", "X", false, mBotX, cProp, rProp, h, h0, asDistX, ovBars.botX);
    var secBotY = evalSlabSection("botY", "跨中板底 Y 向正筋", "Y", false, mBotY, cProp, rProp, h, h0y, asDistY, ovBars.botY);
    var secTopL = evalSlabSection("topL", "左支座板顶负筋（-X 边）", "X", true, mTopL, cProp, rProp, h, h0, asDistX, ovBars.topL);
    var secTopR = evalSlabSection("topR", "右支座板顶负筋（+X 边）", "X", true, mTopR, cProp, rProp, h, h0, asDistX, ovBars.topR);
    var secTopB = evalSlabSection("topB", "下支座板顶负筋（-Y 边）", "Y", true, mTopB, cProp, rProp, h, h0y, asDistY, ovBars.topB);
    var secTopT = evalSlabSection("topT", "上支座板顶负筋（+Y 边）", "Y", true, mTopT, cProp, rProp, h, h0y, asDistY, ovBars.topT);
    var sections = [secBotX, secBotY, secTopL, secTopR, secTopB, secTopT];

    // 兼容旧版 asX / asY（按峰值包络）
    var secPeakX = evalSlabSection("peakX", "X向包络", "X", false, mxMax, cProp, rProp, h, h0, asDistX, ovBars.botX);
    var secPeakY = evalSlabSection("peakY", "Y向包络", "Y", false, myMax, cProp, rProp, h, h0y, asDistY, ovBars.botY);

    var geom = { h: h, c: cCov, asDistX: asDistX, asDistY: asDistY, h0x: h0, h0y: h0y, lx: lx, ly: ly, areaM2: lx * ly };
    var femLoadInfo = { qUls: 1, qSlsk: 0.76, qSlsq: 0.68, loadMode: "femShell", nFixShort: 1 };
    var serv = (opts.slsControlRebar !== false)
      ? upgradeSlabSectionsForSLS(sections, geom, cProp, rProp, env, femLoadInfo, ovBars, function (sec0, barOv) {
          return evalSlabSection(sec0.key, sec0.name, sec0.dir, sec0.isTop, sec0.Md, cProp, rProp, h, sec0.h0, sec0.asDist, barOv);
        })
      : evalSlabServiceability(sections, geom, cProp, rProp, env, femLoadInfo);
    secBotX = sections[0]; secBotY = sections[1]; secTopL = sections[2]; secTopR = sections[3]; secTopB = sections[4]; secTopT = sections[5];

    // 板柱受冲切验算（GB 50010 §6.5.1）：取角点支撑柱典型截面 400×400，周长 um = 4*(400 + h0)
    var um = 4 * (400 + h0);
    var vMax = Math.max(vxMax, vyMax);
    var Fl = vMax * (um / 1000); // kN
    var betaH = h <= 800 ? 1.0 : (h >= 2000 ? 0.9 : (1.0 - 0.1 * (h - 800) / 1200));
    var FpunchCap = 0.7 * betaH * cProp.ft * um * h0 / 1000; // kN
    var punchRatio = FpunchCap > 1e-6 ? (Fl / FpunchCap) : 0;
    var punchOk = punchRatio <= 1.0 + 1e-6;
    var overReinf = sections.some(function (s) { return s.overReinf; }) || secPeakX.overReinf || secPeakY.overReinf;
    var bendOk = sections.every(function (s) { return s.ok; }) && !overReinf;
    var ok = bendOk && punchOk && serv.crack.ok && serv.defl.ok;
    var slabFailTags = [];
    if (overReinf) { slabFailTags.push("超筋"); }
    else if (!bendOk) { slabFailTags.push("受弯不足"); }
    if (!punchOk) { slabFailTags.push("冲切超限"); }
    if (!serv.crack.ok) { slabFailTags.push("裂缝超限"); }
    if (!serv.defl.ok) { slabFailTags.push("挠度超限"); }
    var slabEta = Math.max.apply(null, [punchRatio].concat(sections.map(function (s) { return s.etaM; })));

    return {
      aid: a.id, kind: "slab", classic: false, loadMode: "femShell",
      mat: matLabel, grade: grade, codeConc: opts.codeConc || "GB50010-2020",
      cc: cProp, rb: rProp, env: env, geom: geom, t: h / 1000,
      lx: lx, ly: ly,
      momentDetail: {
        method: "femWoodArmer", elemCount: elems.length,
        comboEnvelope: usedComboEnv, comboEnvelopeCount: comboEnvCount,
        mxRawMax: mxRawMax, myRawMax: myRawMax, mxyMax: mxyMax,
        mxMax: mxMax, myMax: myMax, vxMax: vxMax, vyMax: vyMax
      },
      comboEnvelope: usedComboEnv, comboEnvelopeCount: comboEnvCount,
      sections: sections,
      mxMax: mxMax, myMax: myMax, vmax: vMax,
      mBotX: mBotX, mBotY: mBotY, mTopL: mTopL, mTopR: mTopR, mTopB: mTopB, mTopT: mTopT,
      asX: Math.round(secPeakX.asNeed), asY: Math.round(secPeakY.asNeed),
      asBotX: Math.round(secBotX.asNeed), asBotY: Math.round(secBotY.asNeed),
      asTopL: Math.round(secTopL.asNeed), asTopR: Math.round(secTopR.asNeed),
      asTopB: Math.round(secTopB.asNeed), asTopT: Math.round(secTopT.asNeed),
      specX: secPeakX.spec, specY: secPeakY.spec,
      specTopL: secTopL.spec, specTopR: secTopR.spec, specTopB: secTopB.spec, specTopT: secTopT.spec,
      crackDetail: serv.crack, crackItems: serv.crackItems, deflDetail: serv.defl,
      punchDetail: { colSize: 400, h0: h0, um: um, vMax: vMax, betaH: betaH, Fl: Fl, FpunchCap: FpunchCap, punchRatio: punchRatio, ok: punchOk },
      punchFl: Fl, punchCap: FpunchCap, punchRatio: punchRatio, punchOk: punchOk,
      bendOk: bendOk, crackOk: serv.crack.ok, deflOk: serv.defl.ok, ok: ok,
      planInfo: {
        asXcm2m: +(secPeakX.asNeed / 100).toFixed(1),
        asYcm2m: +(secPeakY.asNeed / 100).toFixed(1),
        asBotXcm2m: +(secBotX.asNeed / 100).toFixed(1),
        asBotYcm2m: +(secBotY.asNeed / 100).toFixed(1),
        specXText: secPeakX.spec.text,
        specYText: secPeakY.spec.text,
        specBotXText: secBotX.spec.text,
        specBotYText: secBotY.spec.text,
        asTopLcm2m: +(secTopL.asNeed / 100).toFixed(1),
        asTopRcm2m: +(secTopR.asNeed / 100).toFixed(1),
        asTopBcm2m: +(secTopB.asNeed / 100).toFixed(1),
        asTopTcm2m: +(secTopT.asNeed / 100).toFixed(1),
        specTopLText: secTopL.spec.text,
        specTopRText: secTopR.spec.text,
        specTopBText: secTopB.spec.text,
        specTopTText: secTopT.spec.text,
        hMm: Math.round(h),
        lx: +lx.toFixed(2), ly: +ly.toFixed(2),
        spanThickRatio: +serv.defl.spanThickRatio.toFixed(1),
        spanThickLim: serv.defl.spanThickLim,
        punchRatio: punchRatio,
        maxEta: slabEta,
        failTags: slabFailTags
      }
    };
  }

  function designAllAreas(model, ana, args) {
    var out = {}, walls = 0, slabs = 0, unsafe = 0;
    var nodesMap = {};
    (model && model.nodes || []).forEach(function (n) { nodesMap[n.id] = n; });
    var areaElems = (ana && ana.areaElems) || [];
    var elemsByAid = {};
    for (var ei = 0; ei < areaElems.length; ei++) {
      var ae = areaElems[ei];
      if (!ae || !ae.s) { continue; }
      (elemsByAid[ae.aid] = elemsByAid[ae.aid] || []).push(ae);
    }
    // 1.2 预索引各荷载工况下的壳单元结果，供 femShell 多组合 Wood-Armer 包络使用
    var caseAidMap = null;
    if (args.caseAnas && Array.isArray(args.combos) && args.combos.length) {
      caseAidMap = {};
      var caKeys = Object.keys(args.caseAnas);
      for (var ckI = 0; ckI < caKeys.length; ckI++) {
        var cidK = caKeys[ckI];
        var caObj = args.caseAnas[cidK];
        if (!caObj || !Array.isArray(caObj.areaElems)) { continue; }
        var mapAid = {};
        for (var eci = 0; eci < caObj.areaElems.length; eci++) {
          var cae = caObj.areaElems[eci];
          if (!cae || !cae.s) { continue; }
          (mapAid[cae.aid] = mapAid[cae.aid] || []).push(cae);
        }
        caseAidMap[cidK] = mapAid;
      }
    }
    // 预收集所有水平自由导荷板的包围盒以自动判别四边连续性（L/R/B/T）
    var freeSlabBoxes = [];
    (model && model.areas || []).forEach(function (a0) {
      if (!a0 || a0.etype !== "slab" || !a0.nodes || a0.nodes.length < 3) { return; }
      var p0 = a0.nodes.map(function (id) { return nodesMap[id]; }).filter(Boolean);
      if (p0.length < 3) { return; }
      var xs0 = p0.map(function (p) { return p.x; });
      var ys0 = p0.map(function (p) { return isFinite(p.z) ? (p.y || 0) : 0; });
      var zs0 = p0.map(function (p) { return isFinite(p.z) ? p.z : (p.y || 0); });
      freeSlabBoxes.push({
        id: a0.id,
        z: zs0.reduce(function (s, v) { return s + v; }, 0) / zs0.length,
        minX: Math.min.apply(null, xs0), maxX: Math.max.apply(null, xs0),
        minY: Math.min.apply(null, ys0), maxY: Math.max.apply(null, ys0)
      });
    });
    function detectFreeSlabFixedEdges(aid) {
      var me = null;
      for (var bi = 0; bi < freeSlabBoxes.length; bi++) {
        if (freeSlabBoxes[bi].id === aid) { me = freeSlabBoxes[bi]; break; }
      }
      var fe = { L: false, R: false, B: false, T: false };
      if (!me) { return fe; }
      var tolE = 0.2;
      freeSlabBoxes.forEach(function (ot) {
        if (ot.id === me.id || Math.abs(ot.z - me.z) > 0.2) { return; }
        var ovY = Math.min(me.maxY, ot.maxY) - Math.max(me.minY, ot.minY);
        var ovX = Math.min(me.maxX, ot.maxX) - Math.max(me.minX, ot.minX);
        if (ovY > 0.3) {
          if (Math.abs(ot.maxX - me.minX) <= tolE) { fe.L = true; }
          if (Math.abs(ot.minX - me.maxX) <= tolE) { fe.R = true; }
        }
        if (ovX > 0.3) {
          if (Math.abs(ot.maxY - me.minY) <= tolE) { fe.B = true; }
          if (Math.abs(ot.minY - me.maxY) <= tolE) { fe.T = true; }
        }
      });
      return fe;
    }

    // 预计算自由导荷板的支承边格局（识别单边悬挑板等非封闭区，驱动悬挑板顶负筋计算）
    var freeSlabSupMap = (global.FrameLoadCases && typeof global.FrameLoadCases.inspectFreeSlabSupports === "function")
      ? global.FrameLoadCases.inspectFreeSlabSupports(model).byId : {};

    (model && model.areas || []).forEach(function (a) {
      var pts = (a.nodes || []).map(function (id) { return nodesMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var zs = pts.map(function (p) { return isFinite(p.z) ? p.z : (p.y || 0); });
      var dz = Math.max.apply(null, zs) - Math.min.apply(null, zs);
      var sec = (args.areaSec || {})[a.id] || { t: dz < 0.05 ? 0.12 : 0.25 };
      var mat = (args.areaMat || {})[a.id] || { label: "C30" };
      var rb = (args.areaRebar || {})[a.id] || { grade: "HRB400" };
      var subElems = elemsByAid[a.id] || [];
      var res;
      if (dz < 0.05 && a.etype === "slab") {
        // 自由模型导荷板：采用与 YJK 完全一致的经典双向/单向弹性板设计引擎
        var slOvC = (args.areaDesignOverrides || {})[a.id] || {};
        var lcD = (args.loadCaseStore && args.loadCaseStore.D && args.loadCaseStore.D.areaLoads && args.loadCaseStore.D.areaLoads[a.id]) || null;
        var lcL = (args.loadCaseStore && args.loadCaseStore.L && args.loadCaseStore.L.areaLoads && args.loadCaseStore.L.areaLoads[a.id]) || null;
        var tM = Number(sec.t || a.t || 0.12);
        var qD = (lcD && isFinite(lcD.qz)) ? Number(lcD.qz) : 0;
        var qL = (lcL && isFinite(lcL.qz)) ? Number(lcL.qz) : 0;
        if (args.autoSlabSelfWeight !== false && !(lcD && lcD._includesSlabSW)) {
          var gConc = (mat && mat.label && /^Q/i.test(mat.label)) ? 78.5 : 25.0;
          qD -= gConc * tM;
        }
        var pts2 = pts.map(function (p) { return { x: p.x, y: isFinite(p.z) ? (p.y || 0) : 0 }; });
        var supInfA = freeSlabSupMap[a.id] || null;
        res = designClassicSlab({
          pts: pts2,
          t: tM,
          mat: mat,
          rebar: rb,
          loadMode: a.loadMode || "twoWay",
          loads: { D: qD, L: qL },
          fixedEdges: detectFreeSlabFixedEdges(a.id),
          cantilever: (supInfA && supInfA.pattern === "cantilever") ? supInfA.cantilever : null
        }, {
          envId: slOvC.envId || args.envId || "1",
          crackLim: args.crackLim,
          slsControlRebar: args.slsControlRebar !== false,
          codeConc: args.codeConc || "GB50010-2020",
          overrides: slOvC
        });
        res.aid = a.id;
        res.loads = { D: qD, L: qL };
        slabs++;
      } else if (dz < 0.05) {
        var slOv = (args.areaDesignOverrides || {})[a.id] || {};
        res = designSlab(a, subElems, sec, mat, rb, {
          seismicId: args.seismicId || "none",
          envId: slOv.envId || args.envId || "1",
          crackLim: args.crackLim,
          slsControlRebar: args.slsControlRebar !== false,
          codeConc: args.codeConc || "GB50010-2020",
          overrides: slOv,
          nodesMap: nodesMap,
          caseAnas: args.caseAnas || null,
          combos: args.combos || null,
          caseAidMap: caseAidMap,
          elasticMembrane: !!(a.elasticMembrane || (args.overallCfg && args.overallCfg.elasticMembrane && a.etype === "shell"))
        });
        slabs++;
      } else {
        res = designWall(a, subElems, sec, mat, rb, { seismicId: args.seismicId || "none", nodesMap: nodesMap });
        walls++;
      }
      out[a.id] = res;
      if (!res.ok) { unsafe++; }
    });
    return { areas: out, summary: { total: walls + slabs, walls: walls, slabs: slabs, unsafe: unsafe } };
  }

  /* ---------------- 8C. 梁弯剪扭联合配筋 (GB 50010 §6.4) + 连梁设计 (GB 50011 §6.4.7) ---------------- */

  function designBeamTorsion(sec, matLabel, rebarGrade, Tknm, Vkn, seismicId) {
    var T = Math.abs(Number(Tknm) || 0), V = Math.abs(Number(Vkn) || 0);
    var cProp = concOf(matLabel || "C30");
    var rProp = rebarOf(rebarGrade || "HRB400");
    var b = Math.max(150, ((sec && sec.b) || 0.3) * 1000);
    var h = Math.max(200, ((sec && sec.h) || 0.6) * 1000);
    var bMin = Math.min(b, h), hMax = Math.max(b, h);
    var h0 = Math.max(100, h - 45);
    var Wt = bMin * bMin * (3 * hMax - bMin) / 6; // mm³
    var Tcrit = 0.175 * cProp.ft * Wt / 1e6; // kN·m
    var gammaRE = (seismicId && seismicId !== "none") ? 0.85 : 1.0;
    var betaC = (cProp && cProp.bc) ? cProp.bc : 1.0;

    // 截面临界条件（GB 50010 §6.4.1）：V/(b*h0) + T/(0.8*Wt) <= 0.25*βc*fc / γRE
    var tauV = (V * 1000) / (b * h0);
    var tauT = (T * 1e6) / (0.8 * Wt);
    var tauLim = (0.25 * betaC * cProp.fc) / gammaRE;
    var secRatio = tauLim > 1e-6 ? ((tauV + tauT) / tauLim) : 0;
    var secOk = secRatio <= 1.0 + 1e-6;

    if (T <= Tcrit) {
      return {
        T: T, V: V, Wt: Wt, Tcrit: Tcrit, isMinor: true, betaT: 1.0,
        secRatio: secRatio, secOk: secOk, ast1_s: 0, Astl: 0,
        waistText: "构造腰筋", ok: secOk
      };
    }

    // 剪扭相关性系数 βt（GB 50010 §6.4.4）
    var betaT = 1.5 / (1 + 0.5 * (V * 1000 * Wt) / Math.max(T * 1e6 * b * h0, 1));
    betaT = Math.max(0.5, Math.min(1.0, betaT));
    var zeta = 1.2;
    var bCor = Math.max(60, b - 60), hCor = Math.max(80, h - 60);
    var Acor = bCor * hCor, uCor = 2 * (bCor + hCor);
    var fyv = Math.min(rProp.fy, 360);
    var ast1_s = Math.max(0, (T * 1e6 * gammaRE - 0.35 * betaT * cProp.ft * Wt) / Math.max(1.2 * Math.sqrt(zeta) * fyv * Acor, 1));
    var Astl = Math.max(
      zeta * (fyv / rProp.fy) * ast1_s * uCor,
      0.002 * b * h
    );
    // 选配受扭腰筋（沿梁两侧对称布置 N 开头，采用对应钢筋牌号符号）
    var nWaist = Math.max(2, Math.ceil(Astl / (2 * 154)) * 2); // 14mm 起步，偶数对称
    var dWaist = Astl > 1600 ? 16 : 14;
    if (dWaist === 16) { nWaist = Math.max(4, Math.ceil(Astl / (2 * 201)) * 2); }
    var waistText = "N" + nWaist + (rProp.tag || "C") + dWaist;
    return {
      T: T, V: V, Wt: Wt, Tcrit: Tcrit, isMinor: false, betaT: betaT,
      secRatio: secRatio, secOk: secOk,
      ast1_s: ast1_s, Astl: Math.round(Astl), waistText: waistText, ok: secOk
    };
  }

  function enhanceCouplingBeamDesign(r, m, sec, matLabel, rebarGrade, seismicId) {
    var cProp = concOf(matLabel || "C30");
    var rProp = rebarOf(rebarGrade || "HRB400");
    var b = Math.max(150, ((sec && sec.b) || 0.25) * 1000);
    var h = Math.max(250, ((sec && sec.h) || 0.8) * 1000);
    var h0 = Math.max(150, h - 45);
    var ln = Math.max(300, (m.L || 1.5) * 1000);
    var spanDepth = ln / h;
    var gammaRE = (seismicId && seismicId !== "none") ? 0.85 : 1.0;
    var vMax = Math.abs((r.ctrl && r.ctrl.V) || 0);
    if (r.zones) {
      r.zones.forEach(function (z) { if (z.shear && Math.abs(z.shear.V) > vMax) { vMax = Math.abs(z.shear.V); } });
    }
    var coeff = spanDepth <= 2.5 ? 0.15 : 0.20;
    var vLim = (coeff * cProp.fc * b * h0 / 1000) / gammaRE;
    var vRatio = vLim > 1e-6 ? (vMax / vLim) : 0;
    var overShear = vRatio > 1.0 + 1e-6;
    var needDiag = overShear || spanDepth <= 1.5;
    var alpha = Math.atan2(Math.max(100, h - 90), ln);
    var asDiag = needDiag ? Math.round((vMax * 1000) / Math.max(2 * rProp.fy * Math.sin(alpha), 1)) : 0;
    var nDiag = Math.max(4, Math.ceil(asDiag / 201));
    if (nDiag % 2 === 1) { nDiag++; }
    r.isCouplingBeam = true;
    r.couplingInfo = {
      spanDepthRatio: Math.round(spanDepth * 100) / 100,
      vMax: vMax, vLim: vLim, vRatio: vRatio,
      overShear: overShear, needDiagRebar: needDiag,
      asDiag: asDiag, diagText: needDiag ? ("交叉斜筋 2×" + nDiag + "Φ16") : "常规对向纵筋+加密箍"
    };
    if (overShear) { r.ok = false; }
  }

  /* ---------------- 8D. 梁柱节点核心区抗剪验算 (GB 50011 附录 D) ---------------- */
  var ETA_JB_TBL = { "1": 1.50, "2": 1.35, "3": 1.20, "4": 1.05, "none": 1.00 };

  function checkAllJointCores(model, nodesMap, membersDesign, args) {
    var joints = [], failed = 0, maxEta = 0;
    if (!model || !model.nodes || !model.members) { return { joints: joints, summary: { total: 0, failed: 0, maxEta: 0 } }; }
    var grade = ETA_JB_TBL[args.seismicId] ? args.seismicId : "none";
    var etaJb = ETA_JB_TBL[grade];
    var gammaRE = grade !== "none" ? 0.85 : 1.0;

    // 按节点汇总相连梁、柱
    var nodeCols = {}, nodeBeams = {};
    (model.members || []).forEach(function (m) {
      var r = membersDesign[m.id];
      if (!r || r.type !== "conc") { return; }
      if (r.kind === "col") {
        (nodeCols[m.a] = nodeCols[m.a] || []).push({ m: m, r: r, end: "a" });
        (nodeCols[m.b] = nodeCols[m.b] || []).push({ m: m, r: r, end: "b" });
      } else if (r.kind === "beam") {
        (nodeBeams[m.a] = nodeBeams[m.a] || []).push({ m: m, r: r, end: "a" });
        (nodeBeams[m.b] = nodeBeams[m.b] || []).push({ m: m, r: r, end: "b" });
      }
    });

    Object.keys(nodeCols).forEach(function (nidStr) {
      var nid = +nidStr;
      var cols = nodeCols[nid] || [], beams = nodeBeams[nid] || [];
      if (!cols.length || !beams.length) { return; }
      // 选用截面最大的相连柱作为核心区基准
      var mainCol = cols[0];
      var colSec = (args.memSec || {})[mainCol.m.id] || { type: "rect", b: 0.5, h: 0.5 };
      var colMat = ((args.memMat || {})[mainCol.m.id] || {}).label || "C30";
      var colRb = ((args.memRebar || {})[mainCol.m.id] || {}).grade || "HRB400";
      var cProp = concOf(colMat), rProp = rebarOf(colRb);
      var bc = Math.max(250, (colSec.b || colSec.d || 0.5) * 1000);
      var hc = Math.max(250, (colSec.h || colSec.d || 0.5) * 1000);
      var Hc = Math.max(2000, (mainCol.m.L || 3.6) * 1000);

      // 计算节点处梁端设计弯矩合力 ΣMb（取该节点所有梁中主方向两侧绝对弯矩之和）
      var sumMb = 0, hbMax = 400, bbMax = 250;
      var hasXPos = false, hasXNeg = false, hasYPos = false, hasYNeg = false;
      var nd = nodesMap[nid];
      beams.forEach(function (bi) {
        var bs = (args.memSec || {})[bi.m.id] || { type: "rect", b: 0.3, h: 0.6 };
        hbMax = Math.max(hbMax, (bs.h || 0.6) * 1000);
        bbMax = Math.max(bbMax, (bs.b || 0.3) * 1000);
        var other = nodesMap[bi.end === "a" ? bi.m.b : bi.m.a];
        if (nd && other) {
          var dx = other.x - nd.x, dy = (isFinite(other.z) ? (other.y || 0) : 0) - (isFinite(nd.z) ? (nd.y || 0) : 0);
          if (dx > 0.2) { hasXPos = true; } if (dx < -0.2) { hasXNeg = true; }
          if (dy > 0.2) { hasYPos = true; } if (dy < -0.2) { hasYNeg = true; }
        }
        // 取梁对应端区（L 或 R）的最大弯矩绝对值
        var endZone = bi.r.zones && bi.r.zones.filter(function (z) { return z.id === (bi.end === "a" ? "L" : "R"); })[0];
        var mEnd = endZone ? Math.max(Math.abs(endZone.Mpos || 0), Math.abs(endZone.Mneg || 0)) : Math.abs((bi.r.ctrl && bi.r.ctrl.M) || 0);
        sumMb += mEnd;
      });
      // 若双向来梁，单向计算取 65%（近似 X/Y 主方向分担）
      var is4Side = hasXPos && hasXNeg && hasYPos && hasYNeg;
      var mbDir = (hasYPos || hasYNeg) && (hasXPos || hasXNeg) ? (0.65 * sumMb) : sumMb;
      var etaJ = is4Side ? 1.35 : 1.00;
      var hb0 = Math.max(200, hbMax - 45), asPrime = 45;
      var denom = Math.max(150, hb0 - asPrime);
      var Vj = (etaJb * mbDir * 1e6 / denom) * Math.max(0.5, 1 - denom / Math.max(500, Hc - hbMax)) / 1000; // kN
      var bj = Math.min(bc, Math.max(bbMax + 0.5 * hc, 0.5 * bc));
      var hj = hc;
      var VjLim = (0.30 * etaJ * cProp.fc * bj * hj / 1000) / gammaRE; // kN
      var etaSec = VjLim > 1e-6 ? (Vj / VjLim) : 0;
      var secOk = etaSec <= 1.0 + 1e-6;

      // 核心区水平箍筋面积 Asvj / s（GB 50011 Eq. D.1.3）
      var Ncol = Math.abs((mainCol.r.ctrl && mainCol.r.ctrl.N) || 0);
      var Ncap = Math.min(Ncol * 1000, 0.5 * cProp.fc * bc * hc);
      var VcJoint = (1.1 * etaJ * cProp.ft * bj * hj + 0.05 * etaJ * Ncap * (bj / bc)) / 1000; // kN
      var fyv = Math.min(rProp.fy, 360);
      var asvj_s = Math.max(0.002 * bj, Math.max(0, Vj * gammaRE - VcJoint) * 1000 / Math.max(fyv * denom, 1));
      var hoopText = asvj_s > 2.5 ? "4肢Φ12@100" : (asvj_s > 1.6 ? "4肢Φ10@100" : "4肢Φ8@100");

      if (etaSec > maxEta) { maxEta = etaSec; }
      if (!secOk) { failed++; }
      joints.push({
        nid: nid, is4Side: is4Side, etaJ: etaJ, etaJb: etaJb,
        Vj: Vj, VjLim: VjLim, etaSec: etaSec, secOk: secOk, ok: secOk,
        asvj_s: asvj_s, hoopText: hoopText
      });
    });
    return { joints: joints, summary: { total: joints.length, failed: failed, maxEta: maxEta } };
  }

  /* ---------------- 8E. 强柱弱梁按节点 ΣMc = ηc·ΣMb 分配（GB 50011 §6.2.2 / YJK） ---------------- */

  function applyNodalSCWB(model, nodesMap, members, args) {
    var summary = { enabled: false, jointCount: 0, upgradedCols: 0, mode: "etaC*ΣMb", maxRatio: 1.0 };
    if (!model || !Array.isArray(model.members) || !nodesMap || !members) { return summary; }
    var sidRaw = String(args.seismicId || "none").replace(/^g/, "");
    var grade = SEISMIC_AMP_TBL[sidRaw] ? sidRaw : "none";
    if (grade === "none" || args.enableSeismicAdj === false) { return summary; }
    summary.enabled = true;
    var tb = SEISMIC_AMP_TBL[grade];
    var is9Deg = !!(args.is9Deg || args.intensity === 9 || (args.overallCfg && (args.overallCfg.intensity === 9 || args.overallCfg.seismicIntensity === 9 || String(args.overallCfg.seismicIntensity || "").indexOf("9") === 0)));
    var useRealMu = (grade === "1" && is9Deg);
    summary.mode = useRealMu ? "1.2*ΣMbua" : "ηc*ΣMb";

    var nodeCols = {}, nodeBeams = {};
    model.members.forEach(function (m) {
      if (!m || m.isWallEmbed) { return; }
      var r = members[m.id];
      if (!r || r.type !== "conc") { return; }
      if (r.kind === "col") {
        (nodeCols[m.a] = nodeCols[m.a] || []).push({ m: m, r: r, end: "a" });
        (nodeCols[m.b] = nodeCols[m.b] || []).push({ m: m, r: r, end: "b" });
      } else if (r.kind === "beam" && !r.isNonFrame && !r.isCouplingBeam) {
        (nodeBeams[m.a] = nodeBeams[m.a] || []).push({ m: m, r: r, end: "a" });
        (nodeBeams[m.b] = nodeBeams[m.b] || []).push({ m: m, r: r, end: "b" });
      }
    });

    function colStiff(item, dir) {
      var r = item.r;
      var sec = (args.memSec && args.memSec[item.m.id]) || r.sec || { type: "rect", b: 0.4, h: 0.4 };
      var E = (r.cc && r.cc.Ec) || 30000;
      var L = Math.max(0.5, Number(r.L) || 3.6);
      var I;
      if (sec.type === "circle" && sec.d > 0) {
        I = Math.PI * Math.pow(sec.d, 4) / 64;
      } else {
        var bw = sec.b || 0.4, hw = sec.h || 0.4;
        I = (dir === "X") ? (bw * Math.pow(hw, 3) / 12) : (hw * Math.pow(bw, 3) / 12);
      }
      return E * I / L;
    }

    var upgradedSet = {};
    var colNeedMap = {}; // mid -> { L: { Mx, My, info }, R: { Mx, My, info } }

    Object.keys(nodeCols).forEach(function (nidStr) {
      var nid = +nidStr;
      var cols = nodeCols[nid] || [];
      var beams = nodeBeams[nid] || [];
      if (!cols.length || !beams.length) { return; }
      var nd = nodesMap[nid];
      if (!nd) { return; }
      summary.jointCount++;
      var isBottomJoint = cols.some(function (c) { return c.r.seismicAdj && c.r.seismicAdj.isBottomCol && c.end === "a"; });
      var etaC = isBottomJoint ? tb.etaC0 : tb.etaC;

      var dirGroups = { X: { pos: [], neg: [] }, Y: { pos: [], neg: [] } };
      beams.forEach(function (bi) {
        var other = nodesMap[bi.end === "a" ? bi.m.b : bi.m.a];
        if (!other) { return; }
        var hasZ = (nd.z != null || other.z != null);
        var dx = (other.x || 0) - (nd.x || 0);
        var dy = hasZ ? ((other.y || 0) - (nd.y || 0)) : 0;
        var zKey = (bi.end === "a") ? 0 : 2;
        var bz = bi.r.zones && bi.r.zones[zKey];
        if (!bz) { return; }
        var mTop = useRealMu ? ((bz.top && bz.top.Mu) || 0) : ((bz.top && bz.top.Md) || 0);
        var mBot = useRealMu ? ((bz.bot && bz.bot.Mu) || 0) : ((bz.bot && bz.bot.Md) || 0);
        var entry = { mTop: mTop, mBot: mBot, mMax: Math.max(mTop, mBot) };
        if (Math.abs(dx) >= Math.abs(dy)) {
          if (dx >= 0) { dirGroups.X.pos.push(entry); } else { dirGroups.X.neg.push(entry); }
        } else {
          if (dy >= 0) { dirGroups.Y.pos.push(entry); } else { dirGroups.Y.neg.push(entry); }
        }
      });

      ["X", "Y"].forEach(function (dir) {
        var grp = dirGroups[dir];
        if (!grp.pos.length && !grp.neg.length) { return; }
        var pTop = grp.pos.reduce(function (s, e) { return Math.max(s, e.mTop); }, 0);
        var pBot = grp.pos.reduce(function (s, e) { return Math.max(s, e.mBot); }, 0);
        var nTop = grp.neg.reduce(function (s, e) { return Math.max(s, e.mTop); }, 0);
        var nBot = grp.neg.reduce(function (s, e) { return Math.max(s, e.mBot); }, 0);
        var sumMb = Math.max(pTop + nBot, pBot + nTop);
        if (sumMb <= 1e-3) { return; }
        var targetMc = useRealMu ? (1.2 * sumMb) : (etaC * sumMb);
        var sumI = 0;
        var stiffs = cols.map(function (c) { var k = colStiff(c, dir); sumI += k; return k; });
        if (sumI <= 1e-9) { return; }

        cols.forEach(function (c, idx) {
          var share = targetMc * (stiffs[idx] / sumI);
          var zKey = (c.end === "a") ? "L" : "R";
          var zIdx = (c.end === "a") ? 0 : 2;
          var cz = c.r.zones && c.r.zones[zIdx];
          if (!cz) { return; }
          var curM = (dir === "X") ? Math.abs(cz.Mx || 0) : Math.abs(cz.My || 0);
          var prevEta = (c.r.seismicAdj && c.r.seismicAdj.etaC > 0) ? c.r.seismicAdj.etaC : 1.0;
          var ratio = curM > 1e-3 ? (share / curM) : (share > 1.0 ? 2.0 : 1.0);
          if (ratio > summary.maxRatio && ratio < 10) { summary.maxRatio = ratio; }
          var rec = colNeedMap[c.m.id] = colNeedMap[c.m.id] || {};
          var zr = rec[zKey] = rec[zKey] || { nid: nid, info: [] };
          if (dir === "X") { zr.targetMx = Math.max(zr.targetMx || 0, share); }
          else { zr.targetMy = Math.max(zr.targetMy || 0, share); }
          zr.info.push({
            nid: nid, dir: dir, mode: summary.mode, etaC: etaC,
            sumMb: sumMb, targetMc: targetMc, colShare: share,
            curM: curM, prevEtaC: prevEta, rawM: curM / prevEta,
            applied: share > curM + 0.5
          });
        });
      });
    });

    Object.keys(colNeedMap).forEach(function (mid) {
      var r = members[mid];
      if (!r || !r.zones || !r.cage || !r.stirrup) { return; }
      var rec = colNeedMap[mid];
      var anyUp = false;
      var infos = [];
      [["L", 0], ["R", 2]].forEach(function (pair) {
        var zk = pair[0], zi = pair[1];
        var zr = rec[zk];
        if (!zr) { return; }
        infos = infos.concat(zr.info);
        var cz = r.zones[zi];
        if (!cz) { return; }
        var curMx = Math.abs(cz.Mx || 0), curMy = Math.abs(cz.My || 0);
        var newMx = zr.targetMx != null ? Math.max(curMx, zr.targetMx) : curMx;
        var newMy = zr.targetMy != null ? Math.max(curMy, zr.targetMy) : curMy;
        if (newMx > curMx + 0.5 || newMy > curMy + 0.5) {
          anyUp = true;
          var newZi = Object.assign({}, cz.forces, {
            ctrl: Object.assign({}, cz.forces.ctrl, { Mx: newMx, My: newMy })
          });
          var updated = calcColumnZone(newZi, r.geom, r.L, r.cc, r.rb, r.cage, r.stirrup, r.codeConc, r.seismic, r.effLen || r.l0Factor);
          updated.scwbTargetMx = zr.targetMx || curMx;
          updated.scwbTargetMy = zr.targetMy || curMy;
          updated.scwbApplied = true;
          r.zones[zi] = updated;
        }
      });
      r.scwbInfo = { enabled: true, mode: summary.mode, applied: anyUp, details: infos };
      if (anyUp) {
        upgradedSet[mid] = true;
        var worstZ = r.zones.reduce(function (a, b2) { return (b2.etaPMM > a.etaPMM) ? b2 : a; }, r.zones[0]);
        r.worstZone = worstZ;
        r.margin = 1 - worstZ.etaPMM;
        r.bendOk = r.zones.every(function (z) { return z.pmmOk; });
        r.ok = r.zones.every(function (z) { return z.ok; }) && r.minRebarOk !== false && (r.cage ? r.cage.layoutOk !== false : true);
      }
    });
    summary.upgradedCols = Object.keys(upgradedSet).length;
    return summary;
  }

  function runDesign(args) {
    // args: {model, memMat, memSec, memRebar, memDesignKind?, memDesignOverrides?, ana, caseAnas?, combos?, codeConc, codeSteel, envId?, seismicId?, secForces?, profiles?, elasticDefls?}
    var model = args.model, ana = args.ana;
    var codeConc = args.codeConc || "GB50010-2010";
    var codeSteel = args.codeSteel || "GB50017-2017";
    var nodesMap = {};
    (model.nodes || []).forEach(function (n) { nodesMap[n.id] = n; });
    var seisCtx = buildSeismicContext(model, nodesMap, args);

    var lcMod = global.FrameLoadCases || (typeof require === "function" ? (function () { try { return require("./load_cases.js"); } catch (e) { return null; } })() : null);
    var ctrls = ctrlForces(ana);
    var members = {}, unsafe = 0;
    var concVol = 0, rebarWt = 0, steelWt = 0;

    // 计算标准组合下的弹性挠度参考（若提供了 caseAnas 与 combos）
    var slskAna = null;
    if (lcMod && args.caseAnas && args.combos && args.combos.length) {
      var firstK = args.combos.filter(function (c) { return c.enabled !== false && c.category === "SLS-k"; })[0];
      if (firstK) { slskAna = lcMod.combineAnas(args.caseAnas, firstK.factors, ana); }
    }

    // 预编译多工况组合索引与杆件集中/梯形荷载特殊站位表（避免在全楼杆件循环中反复扫描）
    var comboCtx = (lcMod && lcMod.prepareComboContext && args.caseAnas && args.combos)
      ? lcMod.prepareComboContext(args.caseAnas, args.combos) : null;
    var extraXsByMem = {};
    if (args.loadCaseStore) {
      var lcsKeys = Object.keys(args.loadCaseStore);
      for (var lci = 0; lci < lcsKeys.length; lci++) {
        var mlMap = args.loadCaseStore[lcsKeys[lci]] && args.loadCaseStore[lcsKeys[lci]].memLoads;
        if (!mlMap) { continue; }
        var mlKeys = Object.keys(mlMap);
        for (var mli = 0; mli < mlKeys.length; mli++) {
          var ml = mlMap[mlKeys[mli]];
          if (!Array.isArray(ml) || !ml.length) { continue; }
          var dstXs = null;
          for (var ldi = 0; ldi < ml.length; ldi++) {
            var ld = ml[ldi];
            if (ld.type === "point" && isFinite(ld.a)) {
              dstXs = dstXs || (extraXsByMem[mlKeys[mli]] = extraXsByMem[mlKeys[mli]] || []);
              dstXs.push(ld.a);
            } else if (ld.type === "trap") {
              if (isFinite(ld.c)) {
                dstXs = dstXs || (extraXsByMem[mlKeys[mli]] = extraXsByMem[mlKeys[mli]] || []);
                dstXs.push(ld.c);
              }
              if (isFinite(ld.d)) {
                dstXs = dstXs || (extraXsByMem[mlKeys[mli]] = extraXsByMem[mlKeys[mli]] || []);
                dstXs.push(ld.d);
              }
            }
          }
        }
      }
    }

    var allMems = model.members || [];
    var totalMems = allMems.length;
    // 楼层标高统计（供活载按层折减 GB 50009 §5.1.2 与 0.2V0 调整 JGJ 3 §8.1.4）
    var storyZs = (function () {
      var zs = [];
      (model.nodes || []).forEach(function (nd) {
        var z = (nd.z != null) ? Number(nd.z) : Number(nd.y || 0);
        if (!zs.some(function (ez) { return Math.abs(ez - z) < 0.35; })) { zs.push(z); }
      });
      zs.sort(function (a, b) { return a - b; });
      return zs;
    })();
    function liveColReduceFactor(nAbove) {
      if (nAbove <= 1) { return 1.00; }
      if (nAbove <= 3) { return 0.85; }
      if (nAbove <= 5) { return 0.70; }
      if (nAbove <= 8) { return 0.65; }
      if (nAbove <= 20) { return 0.60; }
      return 0.55;
    }
    function memberTopZ(m) {
      var ni = nodesMap[m.i], nj = nodesMap[m.j];
      if (!ni || !nj) { return 0; }
      var zi = (ni.z != null) ? Number(ni.z) : Number(ni.y || 0);
      var zj = (nj.z != null) ? Number(nj.z) : Number(nj.y || 0);
      return Math.max(zi, zj);
    }
    // 预运行剪力墙（墙肢/边缘构件/壳梁）设计引擎，提取真实楼层墙剪力 ΣVw 用于 0.2V0 调整与下游出图算量
    var wallEngDesign = global.FrameWallDesign || (typeof require === "function" ? (function () { try { return require("./wall_design.js"); } catch (e) { return null; } })() : null);
    var wallResAll = null;
    if (wallEngDesign && typeof wallEngDesign.designAllWalls === "function" && model && (model.areas || []).length) {
      try {
        wallResAll = wallEngDesign.designAllWalls({
          model: model, ana: ana,
          caseAnas: args.caseAnas || null, combos: args.combos || null,
          areaSec: args.areaSec, areaMat: args.areaMat, areaRebar: args.areaRebar,
          memSec: args.memSec, overallCfg: args.overallCfg || {},
          seismicId: args.seismicId || "none",
          wallSeismicGrade: args.wallSeismicGrade || (args.overallCfg && args.overallCfg.wallSeismicGrade) || args.seismicId || "none",
          wallHorizSpacing: args.wallHorizSpacing,
          wallVertSpacing: args.wallVertSpacing,
          wallVertRho: args.wallVertRho,
          edgeCombineMode: args.edgeCombineMode,
          wallDesignMode: args.wallDesignMode,
          compositeWallSets: args.compositeWallSets,
          weakStories: args.weakStories || [],
          liveColReduce: !!(args.liveColReduce || (args.overallCfg && args.overallCfg.liveColReduce))
        });
      } catch (eWD) {
        wallResAll = null;
      }
    }

    var v02qSummary = { enabled: !!args.v02qAdj, appliedCount: 0, maxAmp: 1.0, byStory: [], usedRealWallShear: false };
    var v02qStoryAmp = {};
    if (args.v02qAdj && storyZs.length >= 2) {
      var hasWallAreas = (model.areas || []).some(function (a) { return a && (a.role === "wall" || a.isWall || (a.meta && a.meta.source === "stdWall")); });
      var realSwMap = (wallResAll && wallResAll.storyWallShear) || {};
      var hasRealWallShear = Object.keys(realSwMap).length > 0;
      if (hasRealWallShear) { v02qSummary.usedRealWallShear = true; }
      if (hasWallAreas || hasRealWallShear || args.structSys === "frame_wall" || args.structSys === "frame_core") {
        var storyVf = {}, maxVfAll = 0;
        allMems.forEach(function (mm) {
          if (mm.isWallEmbed) { return; }
          var cls0 = classifyMember(mm, nodesMap, (args.memDesignKind || {})[mm.id] || "auto");
          if (cls0.kind !== "col") { return; }
          var tz = memberTopZ(mm);
          var sIdx = 1;
          for (var si = 1; si < storyZs.length; si++) { if (Math.abs(storyZs[si] - tz) < 0.5) { sIdx = si; break; } }
          var fv = Math.abs((ctrls[mm.id] && ctrls[mm.id].V) || 0);
          storyVf[sIdx] = (storyVf[sIdx] || 0) + fv;
        });
        Object.keys(storyVf).forEach(function (k) { if (storyVf[k] > maxVfAll) { maxVfAll = storyVf[k]; } });
        var wallShareEst = hasWallAreas ? 3.5 : 0;
        Object.keys(storyVf).forEach(function (k) {
          var vf = storyVf[k] || 0;
          var rsw = realSwMap[k];
          var vwReal = rsw ? Math.max(Number(rsw.Vx) || 0, Number(rsw.Vy) || 0) : 0;
          var v0 = (vwReal > 1e-6) ? (vf + vwReal) : (vf * (1 + wallShareEst));
          if (vf > 1e-6 && v0 > 1e-6 && vf < 0.2 * v0) {
            var target = Math.min(0.2 * v0, 1.5 * Math.max(vf, maxVfAll));
            var amp = Math.max(1.0, Math.min(2.0, target / vf));
            v02qStoryAmp[k] = amp;
            if (amp > 1.01) {
              v02qSummary.appliedCount++;
              if (amp > v02qSummary.maxAmp) { v02qSummary.maxAmp = amp; }
            }
            v02qSummary.byStory.push({ story: +k, vf: vf, vw: vwReal, v0: v0, realWallShear: vwReal > 1e-6, ratio: vf / v0, amp: amp });
          }
        });
      }
    }
    var effLenEngAll = getEffLenEngine();
    var effLenCtxAll = (effLenEngAll && model) ? effLenEngAll.buildTopologyContext(model, nodesMap, args.memMat, args.memSec, args.memReleases, args.memEcc) : null;
    var is3DRouting = (args.dim === "3d") || (model && (model.nodes || []).some(function (n) { return n && isFinite(n.z) && Math.abs(Number(n.y) || 0) > 1e-4; }));
    var isPortalCfgRouting = !!(args.overallCfg && (args.overallCfg.structSys === "portal_frame" || args.overallCfg.presetMode === "portal" || args.overallCfg.codeSteel === "GB51022-2015"));
    var isMultiSteelRouting = !isPortalCfgRouting && is3DRouting && (storyZs.length > 2 || (args.overallCfg && (args.overallCfg.structSys === "steel_frame" || args.overallCfg.structSys === "steel_brace")));
    var rawInPlaneMethod = args.inPlaneMethod || (isMultiSteelRouting ? "gb50017_e" : "gb51022_a08");
    var inPlaneMethodAll = (effLenEngAll && effLenEngAll.normalizeInPlaneMethod)
      ? effLenEngAll.normalizeInPlaneMethod(rawInPlaneMethod)
      : rawInPlaneMethod;
    var outPlaneMethodAll = args.outPlaneMethod || (args.overallCfg && args.overallCfg.outPlaneMethod) || "brace_spacing";
    var damProtocolAll = args.damProtocol || (args.overallCfg && args.overallCfg.damProtocol) || "gb50017_table522";
    var damUseTauBAll = !!(args.damUseTauB || (args.overallCfg && args.overallCfg.damUseTauB));
    var impModeAll = args.imperfectionMode || (args.overallCfg && args.overallCfg.imperfectionMode) || (args.bucklingCfg && args.bucklingCfg.imperfectionMode) || "auto";

    // 预检是否存在钢构件（供多方法稳定校核自动对比 & 3D 自动多阶特征值屈曲触发）
    var hasSteelMemAll = allMems.some(function (mm) {
      if (!mm || mm.isWallEmbed) { return false; }
      var mo = (args.memMat || {})[mm.id] || {};
      return isSteel(mo.label || "", mo);
    });
    var wantStabCmp = !args._isComparePass && (args.compareStability !== false) && hasSteelMemAll &&
      (inPlaneMethodAll === "second_order_elastic" || inPlaneMethodAll === "direct_elastic");

    // 若需要 2D/3D 屈曲结果但尚未传入，自动调用一级屈曲模块 FrameBuckling.run（保证 3D 屈曲反算、一致缺陷模态法及多方法对比开箱即用）
    var effectiveBuckleRes = (args.buckleRes && args.buckleRes.ok) ? args.buckleRes : null;
    var needAutoBuckle = !effectiveBuckleRes && (
      inPlaneMethodAll === "buckling" ||
      outPlaneMethodAll === "buckling_3d" ||
      wantStabCmp ||
      ((inPlaneMethodAll === "second_order_elastic" || inPlaneMethodAll === "direct_elastic") &&
        (impModeAll === "buckling_mode" || impModeAll === "auto"))
    );
    var is3DRunCtx = (args.dim === "3d") || (model.nodes || []).some(function (n) { return n && isFinite(n.z) && Math.abs(Number(n.y) || 0) > 1e-4; });
    if (needAutoBuckle && model && (model.members || []).length) {
      var bkModAuto = global.FrameBuckling ||
        (typeof require === "function" ? (function () { try { return require("./buckling_analysis.js"); } catch (e) { return null; } })() : null);
      var solverModAuto = args.solver || global.FrameSolver ||
        (typeof require === "function" ? (function () { try { return require("./solver.js"); } catch (e) { return null; } })() : null);
      if (bkModAuto && typeof bkModAuto.run === "function" && solverModAuto) {
        try {
          var bkCfgAuto = Object.assign({}, args.bucklingCfg || {});
          var autoBk = bkModAuto.run({
            solver: solverModAuto,
            model: model,
            dim: is3DRunCtx ? "3d" : "2d",
            memMat: args.memMat,
            memSec: args.memSec,
            memReleases: args.memReleases || {},
            memMods: args.memMods || {},
            areaMat: args.areaMat,
            areaSec: args.areaSec,
            loadCaseStore: args.loadCaseStore,
            combos: args.combos,
            autoSelfWeight: args.autoSelfWeight !== false,
            autoSlabSelfWeight: !!args.autoSlabSelfWeight,
            min3DModes: (is3DRunCtx && wantStabCmp) ? 12 : undefined,
            bucklingCfg: bkCfgAuto
          });
          if (autoBk && autoBk.ok) { effectiveBuckleRes = autoBk; }
        } catch (eBkAuto) {}
      }
    }

    // 若为二阶弹性法 (§5.4) 或直接分析法 4A (§5.5 DAM-E)，交由独立模块 second_order.js 编排：
    // 分层施加假想水平力 H_ni 或一致缺陷模态法 + 按组合用应力刚化/柔化矩阵 K+K_g(N) 迭代求解（含 ±双向包络），杜绝线性叠加
    var secondOrderEngineAll = getSecondOrderEngine();
    var secondOrderMetaAll = args.secondOrderMeta || null;
    var secondOrderResAll = null;
    var effCaseAnas = args.caseAnas;
    var effCombos = args.combos;
    if ((inPlaneMethodAll === "second_order_elastic" || inPlaneMethodAll === "direct_elastic") &&
        ((secondOrderEngineAll && secondOrderEngineAll.solveCombos) || (effLenEngAll && effLenEngAll.solveCombosSecondOrder)) &&
        args.loadCaseStore && args.combos && args.combos.length && !args.secondOrderMeta) {
      var solveFnSo = args.solveFn || (global.FrameSolver && global.FrameSolver.solve) ||
        (typeof require === "function" ? (function () { try { return require("./solver.js").solve; } catch (e) { return null; } })() : null);
      if (typeof solveFnSo === "function") {
        var is3DSo = (args.dim === "3d") || (model.nodes || []).some(function (n) { return n && isFinite(n.z) && Math.abs(Number(n.y) || 0) > 1e-4; });
        var baseCtxSo = {
          model: model, dim: is3DSo ? "3d" : "2d",
          memMat: args.memMat, memSec: args.memSec,
          memReleases: args.memReleases || {},
          memMods: args.memMods || {},
          areaMat: args.areaMat, areaSec: args.areaSec,
          NSUB: (args.NSUB != null ? args.NSUB : 1),
          soilM: args.soilM || 0
        };
        var soOpts = {
          mode: inPlaneMethodAll,
          damProtocol: damProtocolAll,
          eiFactor: args.damEiFactor,
          eaFactor: args.damEaFactor,
          useTauB: damUseTauBAll,
          theta0: args.damTheta0,
          notionalDir: args.damNotionalDir,
          notionalDirs: args.damNotionalDirs,
          singleDir: !!args.damSingleDir,
          bidirectional3D: args.damBidirectional3D,
          nsubMin: args.damNsubMin,
          pDeltaMaxIter: args.pDeltaMaxIter,
          pDeltaTol: args.pDeltaTol,
          buckleRes: effectiveBuckleRes || null,
          imperfectionMode: impModeAll,
          imperfectionBase: args.imperfectionBase || (args.bucklingCfg && args.bucklingCfg.imperfectionBase) || "auto",
          imperfectionDenom: args.imperfectionDenom || (args.bucklingCfg && args.bucklingCfg.imperfectionDenom) || 300,
          imperfectionBidirectional: (args.imperfectionBidirectional != null) ? !!args.imperfectionBidirectional : (!args.bucklingCfg || args.bucklingCfg.imperfectionBidirectional !== false)
        };
        secondOrderResAll = (secondOrderEngineAll && secondOrderEngineAll.solveCombos)
          ? secondOrderEngineAll.solveCombos(solveFnSo, baseCtxSo, args.loadCaseStore, args.combos, soOpts)
          : effLenEngAll.solveCombosSecondOrder(solveFnSo, baseCtxSo, args.loadCaseStore, args.combos, soOpts);
        if (secondOrderResAll && secondOrderResAll.ok) {
          secondOrderMetaAll = secondOrderResAll.summary;
          effCaseAnas = secondOrderResAll.comboAnas;
          effCombos = (Array.isArray(secondOrderResAll.effCombos) && secondOrderResAll.effCombos.length)
            ? secondOrderResAll.effCombos
            : args.combos.map(function (c, ci) {
                var cid = c.id || c.name || ("C" + ci);
                var fId = {};
                fId[cid] = 1.0;
                return Object.assign({}, c, { factors: fId });
              });
          if (lcMod && lcMod.prepareComboContext) {
            comboCtx = lcMod.prepareComboContext(effCaseAnas, effCombos);
          }
        }
      }
    }

    // 汇总各构件控制受压轴力（优先取 ULS 组合最大压力，避免仅用恒载 D 低估稳定压力）
    function collectGoverningCompression() {
      var axialMap = {};
      allMems.forEach(function (mb) {
        var maxComp = 0;
        if (args.caseAnas && args.combos && args.combos.length) {
          for (var ci = 0; ci < args.combos.length; ci++) {
            var cb = args.combos[ci];
            if (!cb || cb.enabled === false || (cb.category && String(cb.category).indexOf("SLS") === 0)) { continue; }
            var facMap = cb.factors || {};
            var Ncb = 0;
            var hit = false;
            var fks = Object.keys(facMap);
            for (var fk = 0; fk < fks.length; fk++) {
              var ck = fks[fk], fv = Number(facMap[ck]) || 0;
              var ca = args.caseAnas[ck];
              var bm = ca && ca.byMember && ca.byMember[mb.id];
              if (!bm || !fv) { continue; }
              var nVal = (bm.N != null) ? Number(bm.N) : ((Array.isArray(bm) && bm.length) ? Number(bm[0].N) : 0);
              if (!isFinite(nVal)) { nVal = 0; }
              Ncb += fv * nVal;
              hit = true;
            }
            if (hit && -Ncb > maxComp) { maxComp = -Ncb; } // solver 拉+压- -> 压+
          }
        }
        if (maxComp <= 1e-6) {
          var fm = ctrls[mb.id];
          if (fm && fm.N != null) { maxComp = Math.max(0, -(Number(fm.N) || 0)); }
        }
        axialMap[mb.id] = maxComp;
      });
      return axialMap;
    }

    var a08ResAll = null;
    var bucklingResAll = null;
    var axialMapAll = null;
    if ((inPlaneMethodAll === "gb51022_a08" || inPlaneMethodAll === "gb51022_a" || inPlaneMethodAll === "buckling" || outPlaneMethodAll === "buckling_3d") && effLenEngAll && model) {
      axialMapAll = collectGoverningCompression();
      if (inPlaneMethodAll === "gb51022_a08" && effLenEngAll.solveGB51022A08EffectiveLengths) {
        a08ResAll = effLenEngAll.solveGB51022A08EffectiveLengths(model, args.memMat, args.memSec, args.memReleases || {}, axialMapAll, {});
      }
      if ((inPlaneMethodAll === "buckling" || outPlaneMethodAll === "buckling_3d")) {
        if (effectiveBuckleRes && effectiveBuckleRes.ok && effLenEngAll.computeBucklingEffectiveLengthsFromRes) {
          bucklingResAll = effLenEngAll.computeBucklingEffectiveLengthsFromRes(model, args.memMat, args.memSec, axialMapAll, effectiveBuckleRes, {});
        } else if (inPlaneMethodAll === "buckling" && effLenEngAll.solve2DBucklingEffectiveLengths) {
          bucklingResAll = effLenEngAll.solve2DBucklingEffectiveLengths(model, args.memMat, args.memSec, args.memReleases || {}, axialMapAll, {});
        }
      }
    }
    var onProgress = (typeof args.onProgress === "function") ? args.onProgress : null;
    // 预识别全楼梁结构角色（框架梁 KL/WKL、非框架次梁 L、悬挑梁 XL、连梁 LL），确保次梁从首轮设计即严格按非抗震构造执行
    var beamRolePreMap = preclassifyModelBeams(model, nodesMap, args);
    allMems.forEach(function (m, mIdx) {
      if (onProgress && (mIdx === 0 || (mIdx + 1) % 16 === 0 || mIdx + 1 === totalMems)) {
        onProgress(10 + Math.round(((mIdx + 1) / Math.max(1, totalMems)) * 75),
          "规范设计构件 " + (mIdx + 1) + "/" + totalMems + "...");
      }
      if (m.isWallEmbed) { return; }
      var sec = (args.memSec || {})[m.id] || { type: "rect", b: 0.3, h: 0.5 };
      var mat = ((args.memMat || {})[m.id] || {}).label || "C30";
      var rb = (args.memRebar || {})[m.id] || { grade: "HRB400" };
      var fRaw = ctrls[m.id] || { N: 0, V: 0, M: 0 };
      var f = { N: fRaw.N || 0, V: fRaw.V || 0, M: fRaw.M || 0, T: fRaw.T || 0 };
      var memLiveColFac = 1.0, memV02qAmp = 1.0;
      if (args.liveColReduce && (m.type !== "beam")) {
        var clsTmp = classifyMember(m, nodesMap, (args.memDesignKind || {})[m.id] || "auto");
        if (clsTmp.kind === "col" || clsTmp.kind === "brace") {
          var tzM = memberTopZ(m);
          var nAbove = storyZs.filter(function (z) { return z >= tzM - 0.35; }).length;
          memLiveColFac = liveColReduceFactor(nAbove);
          if (memLiveColFac < 0.999) { f.N = f.N * (0.7 + 0.3 * memLiveColFac); }
        }
      }
      if (args.v02qAdj && Object.keys(v02qStoryAmp).length) {
        var clsTmp2 = classifyMember(m, nodesMap, (args.memDesignKind || {})[m.id] || "auto");
        if (clsTmp2.kind === "col") {
          var tz2 = memberTopZ(m), sIdx2 = 1;
          for (var si2 = 1; si2 < storyZs.length; si2++) { if (Math.abs(storyZs[si2] - tz2) < 0.5) { sIdx2 = si2; break; } }
          memV02qAmp = v02qStoryAmp[sIdx2] || 1.0;
          if (memV02qAmp > 1.01) { f.V *= memV02qAmp; f.M *= memV02qAmp; }
        }
      }
      var sf = args.secForces ? args.secForces[m.id] : null;
      var suppliedProf = args.profiles ? args.profiles[m.id] : null;
      var manualKind = (args.memDesignKind || {})[m.id] || "auto";
      var overrides = (args.memDesignOverrides || {})[m.id] || {};
      var effSeismic = overrides.seismicId || args.seismicId || "none";
      var clsPre = classifyMember(m, nodesMap, manualKind);
      var elDeflK = args.elasticDefls ? args.elasticDefls[m.id] : 0;
      if (!elDeflK && clsPre.kind === "beam" && lcMod && slskAna) {
        elDeflK = lcMod.sampleMemberMaxRelDeflMm(slskAna, m, nodesMap);
      }
      var prof = suppliedProf;
      var adjRes;
      if (!prof && comboCtx && lcMod && lcMod.sampleMemberToBuffers && m.L > 0) {
        // 零组合对象分配流式路径：Float64Array 采样 + 原地抗震调整 + 紧凑包络与三区段提取
        var whP = rectWH(sec) || { b: 0.3, h: 0.5 };
        var bP = (whP.circle ? (sec.d || 0.4) * 0.8 : (whP.b || 0.3)) * 1000;
        var hP = (whP.circle ? (sec.d || 0.4) : (whP.h || 0.5)) * 1000;
        var adjMetaFast = computeSeismicAdjMeta(clsPre.kind, m, nodesMap, seisCtx, effSeismic, model);
        var bufRes = lcMod.sampleMemberToBuffers(comboCtx, m.id, m.L, extraXsByMem[m.id] || null, 24);
        var compactProf = buildCompactProfileFromBuffers(bufRes, comboCtx, clsPre.kind, m.L, bP, hP, adjMetaFast);
        delete adjMetaFast._rawMAmp; delete adjMetaFast._rawVAmp;
        adjRes = { profile: compactProf, seismicAdj: adjMetaFast };
      } else {
        if (!prof && lcMod && effCaseAnas && effCombos && m.L > 0) {
          prof = lcMod.sampleMemberCombinations(effCaseAnas, effCombos, m.id, m.L, extraXsByMem[m.id] || null, 24, {
            ctx: comboCtx, omitByCase: true, compactSLS: true
          });
        }
        adjRes = applySeismicAdjustmentsToProfile(prof, clsPre.kind, m, nodesMap, seisCtx, effSeismic, model, {
          inPlace: !suppliedProf
        });
      }
      var r = designMember(m.id, m.type || "user", m.L || 4, sec, mat, rb, f, codeConc, codeSteel, sf, {
        member: m, model: model, nodesMap: nodesMap, memMat: args.memMat, memSec: args.memSec, areaSec: args.areaSec, effLenCtx: effLenCtxAll,
        manualKind: manualKind,
        profile: adjRes.profile, elasticDeflK_mm: elDeflK,
        envId: overrides.envId || args.envId || "1",
        beamCover: args.beamCover,
        colCover: args.colCover,
        minBarDia: args.minBarDia,
        maxBarDia: args.maxBarDia,
        slsControlRebar: args.slsControlRebar !== false,
        beamMaxRho: args.beamMaxRho,
        crackLim: args.crackLim,
        pingfaTopContCount: args.pingfaTopContCount,
        pingfaBotContMode: args.pingfaBotContMode,
        pingfaAllowMixedDia: args.pingfaAllowMixedDia,
        pingfaMaxDiaStep: args.pingfaMaxDiaStep,
        pingfaMergeSupport: args.pingfaMergeSupport,
        pingfaErectDia: args.pingfaErectDia,
        pingfaWaistAuto: args.pingfaWaistAuto,
        pingfaColDiaLimit: args.pingfaColDiaLimit,
        pingfaBotCutoff: args.pingfaBotCutoff,
        pingfaMergeEnable: args.pingfaMergeEnable,
        pingfaMergeFactor: args.pingfaMergeFactor,
        pingfaMergeSpanTol: args.pingfaMergeSpanTol,
        pingfaMergeCompactDup: args.pingfaMergeCompactDup,
        pingfaSlabThick: args.pingfaSlabThick,
        isNonFrame: !!(beamRolePreMap[m.id] && beamRolePreMap[m.id].isNonFrame),
        isCantilever: !!(beamRolePreMap[m.id] && beamRolePreMap[m.id].isCantilever),
        isCoupling: !!(beamRolePreMap[m.id] && beamRolePreMap[m.id].isCoupling),
        _deferChainPingfa: true,
        seismicId: effSeismic,
        steelSwayMode: args.steelSwayMode || "sway",
        inPlaneMethod: inPlaneMethodAll,
        outPlaneMethod: outPlaneMethodAll,
        a08Res: a08ResAll,
        bucklingRes: bucklingResAll,
        axialMap: axialMapAll,
        memReleases: args.memReleases || null,
        secondOrderMeta: secondOrderMetaAll,
        overallCfg: args.overallCfg || null,
        rigidZone: !!(args.rigidZone || (args.overallCfg && args.overallCfg.rigidZone)),
        enableTBeam: args.enableTBeam !== false,
        beamFaceMoment: args.beamFaceMoment !== false,
        l0Factor: overrides.l0Factor || 1.0,
        overrides: overrides
      });
      r.seismicAdj = adjRes.seismicAdj;
      r.liveColFactor = memLiveColFac;
      r.v02qFactor = memV02qAmp;
      // 1) 混凝土梁弯剪扭联合配筋（GB 50010 §6.4）— 已在 designMember 内按同组合同步提取并联动箍筋选筋
      if (r.type === "conc" && r.kind === "beam" && !r.torsion) {
        r.torsion = designBeamTorsion(sec, mat, rb.grade, Math.abs((f && f.T) || 0), Math.abs((f && f.V) || 0), effSeismic);
        if (r.torsion && !r.torsion.ok) { r.ok = false; }
      }
      // 及时断开本构件临时完整 profile 引用，允许 V8 新生代立即回收
      prof = null; adjRes.profile = null;
      // 2) 剪力墙洞顶连梁专项设计（GB 50011 §6.4.7）
      if (r.type === "conc" && (m.isCouplingBeam || m.kind === "coupling" || manualKind === "coupling")) {
        enhanceCouplingBeamDesign(r, m, sec, mat, rb.grade, effSeismic);
      }
      // 若采用二阶弹性/直接分析法，提取同基准组合下的一阶线性内力（N_I, Mx_I, My_I）供手工校验对比放大效应
      if (secondOrderResAll && secondOrderResAll.ok && r.type === "steel" && args.caseAnas && Array.isArray(args.combos)) {
        var metaC = r.memberStabMeta || (r.worstZone ? { comboId: r.worstZone.comboId, comboName: r.worstZone.comboM, x: r.worstZone.xM } : null);
        var cidRun = metaC && metaC.comboId;
        var baseIdHit = cidRun;
        if (Array.isArray(secondOrderResAll.effCombos) && cidRun) {
          var ecHit = secondOrderResAll.effCombos.filter(function (ec) { return ec && ec.id === cidRun; })[0];
          if (ecHit && ecHit.baseId) { baseIdHit = ecHit.baseId; }
        }
        var baseComboObj = baseIdHit ? args.combos.filter(function (cb) { return cb && (cb.id === baseIdHit || cb.name === baseIdHit); })[0] : null;
        if (baseComboObj && baseComboObj.factors) {
          var n1Sum = 0, mx1Sum = 0, my1Sum = 0, any1 = false;
          var xSample = (metaC && isFinite(metaC.x)) ? Number(metaC.x) : 0;
          Object.keys(baseComboObj.factors).forEach(function (ck) {
            var fv = Number(baseComboObj.factors[ck]) || 0;
            if (!fv) { return; }
            var ca1 = args.caseAnas[ck];
            if (!ca1) { return; }
            var s1 = (lcMod && typeof lcMod.sampleMemberFromAna === "function")
              ? lcMod.sampleMemberFromAna(ca1, m.id, xSample)
              : null;
            if (s1) {
              n1Sum += fv * (-(Number(s1.N) || 0)); // 压+ 拉-
              mx1Sum += fv * (Number(s1.Mz != null ? s1.Mz : s1.M) || 0);
              my1Sum += fv * (Number(s1.My) || 0);
              any1 = true;
            } else if (ca1.byMember && ca1.byMember[m.id]) {
              var bm1 = ca1.byMember[m.id];
              var row1 = Array.isArray(bm1) ? bm1[0] : bm1;
              if (row1) {
                n1Sum += fv * (-(Number(row1.N) || 0));
                mx1Sum += fv * (Number(row1.Mz != null ? row1.Mz : row1.M) || 0);
                my1Sum += fv * (Number(row1.My) || 0);
                any1 = true;
              }
            }
          });
          if (any1) {
            var m2x = Math.abs(metaC && metaC.Mx != null ? metaC.Mx : (r.worstZone ? (r.worstZone.Mx != null ? r.worstZone.Mx : r.worstZone.M) : 0));
            var m2y = Math.abs(metaC && metaC.My != null ? metaC.My : (r.worstZone ? (r.worstZone.My || 0) : 0));
            var m1x = Math.abs(mx1Sum), m1y = Math.abs(my1Sum);
            r.firstOrderForce = {
              baseComboId: baseComboObj.id || baseIdHit,
              baseComboName: baseComboObj.name || baseComboObj.formula || baseIdHit,
              runComboId: cidRun || baseIdHit,
              x: xSample,
              N1: n1Sum,
              Mx1: m1x,
              My1: m1y,
              N2: (metaC && metaC.N != null) ? metaC.N : (r.worstZone ? r.worstZone.N : 0),
              Mx2: m2x,
              My2: m2y,
              ampMx: m1x > 1e-4 ? (m2x / m1x) : null,
              ampMy: m1y > 1e-4 ? (m2y / m1y) : null
            };
          }
        }
      }
      members[m.id] = r;
    });

    // 2B) 全楼连续梁 22G101-1 平法整链协调选筋与 YJK 归并编号（集中标注通长筋与全部原位标注严格匹配）
    var beamChains = coordinateAllBeamChainsPingfa(model, nodesMap, members, args);
    // 2C) 1.4 强柱弱梁按节点 ΣMc = ηc·ΣMb（或 9 度/一级 1.2·ΣMbua）分配上下柱
    var scwbSummary = applyNodalSCWB(model, nodesMap, members, args);
    var pfOptsRun = extractPingfaOpts(args);
    var uniqueMergeGroups = {};
    beamChains.forEach(function (ch) { uniqueMergeGroups[ch.mergeGroupId || ch.chainId || ch.code] = true; });
    var beamMergeSummary = {
      enabled: pfOptsRun.mergeEnable,
      mergeFactor: pfOptsRun.mergeFactor,
      spanTol: pfOptsRun.mergeSpanTol,
      compactDup: pfOptsRun.mergeCompactDup,
      rawChainCount: beamChains.length,
      mergedCodeCount: Object.keys(uniqueMergeGroups).length
    };

    // 3) 标准化平面配筋简图直读摘要 planInfo & 全楼用量/超限汇总
    allMems.forEach(function (m) {
      if (m.isWallEmbed) { return; }
      var r = members[m.id];
      if (!r) { return; }
      var sec = (args.memSec || {})[m.id] || { type: "rect", b: 0.3, h: 0.5 };
      (function (rr) {
        var failTags = [], maxEta = 0;
        if (rr.type === "steel") {
          maxEta = Number(rr.ratio) || 0;
          var eStab = isFinite(rr.etaStab) ? rr.etaStab : maxEta;
          var eStabIn = isFinite(rr.etaStabIn) ? rr.etaStabIn : eStab;
          var eStabOut = isFinite(rr.etaStabOut) ? rr.etaStabOut : eStab;
          var eStr = isFinite(rr.etaStrength) ? rr.etaStrength : maxEta;
          var slInfo = rr.slender || null;
          var lamX = slInfo && isFinite(slInfo.lamX) ? slInfo.lamX : 0;
          var lamY = slInfo && isFinite(slInfo.lamY) ? slInfo.lamY : 0;
          var lamYZ = slInfo && isFinite(slInfo.lamYZ) ? slInfo.lamYZ : lamY;
          var lamMax = slInfo && isFinite(slInfo.lamMax) ? slInfo.lamMax : 0;
          var lamLim = slInfo && isFinite(slInfo.lamLim) ? slInfo.lamLim : (rr.lamLim || 150);
          var lamOk = slInfo ? (slInfo.ok !== false) : (lamMax <= lamLim + 1e-6);
          var strOk = eStr <= 1.0 + 1e-6;
          var stabInOk = eStabIn <= 1.0 + 1e-6;
          var stabOutOk = eStabOut <= 1.0 + 1e-6;
          var stabOk = stabInOk && stabOutOk;
          if (!stabOk) { failTags.push("稳定超限"); }
          if (!lamOk) { failTags.push("长细比超限"); }
          if (!strOk) { failTags.push("强度超限"); }
          if (rr.localOk === false) { failTags.push("局稳超限"); }
          if (!rr.ok && !failTags.length) { failTags.push("钢超限"); }
          var isColS = (rr.kind === "col" || rr.kind === "brace");
          var strLbl = "强" + eStr.toFixed(2);
          // 钢柱 4 个值（强度、面内稳定、面外稳定、长细比 λx/λy），钢梁 3 个值（强度、面内稳定、面外稳定）
          var stabPair = "稳" + eStabIn.toFixed(2) + "/" + eStabOut.toFixed(2);
          var stabLbl = stabPair;
          var lamLbl = isColS
            ? ((lamMax > 0 && lamLim > 0) ? ("λ=" + Math.round(lamX) + "/" + Math.round(lamYZ) + "(" + Math.round(lamLim) + ")") : "")
            : ((!lamOk && lamMax > 0 && lamLim > 0) ? ("λ=" + Math.round(lamMax) + "/" + Math.round(lamLim)) : "");
          rr.planInfo = {
            kind: "steel", memberKind: rr.kind || "beam",
            eta: maxEta, maxEta: Math.max(maxEta, eStab, lamLim > 0 ? lamMax / lamLim : 0),
            etaStab: eStab, etaStabIn: eStabIn, etaStabOut: eStabOut, etaStrength: eStr,
            strengthOk: strOk, stabOk: stabOk, stabInOk: stabInOk, stabOutOk: stabOutOk,
            stabRatios3: rr.stabRatios3 || rr.ratios3 || [eStab, eStab, eStab],
            yjkStabEta: rr.yjkStabEta || rr.yjkEta || eStab.toFixed(2),
            lamX: lamX, lamY: lamY, lamYZ: lamYZ, lamMax: lamMax, lamLim: lamLim, lamOk: lamOk,
            localOk: rr.localOk !== false,
            strLabel: strLbl, stabLabel: stabLbl, stabShort: stabPair, lamLabel: lamLbl,
            effLenIn: (rr.effLen && isFinite(rr.effLen.l0x)) ? rr.effLen.l0x : null,
            effLenOut: (rr.effLen && isFinite(rr.effLen.l0y)) ? rr.effLen.l0y : null,
            effLenMuX: (rr.effLen && isFinite(rr.effLen.muX)) ? rr.effLen.muX : null,
            effLenMuY: (rr.effLen && isFinite(rr.effLen.muY)) ? rr.effLen.muY : null,
            label: strLbl + " " + stabLbl + (lamLbl ? (" " + lamLbl) : ""),
            failTags: failTags
          };
        } else if (rr.kind === "col" || rr.kind === "brace") {
          var wz = rr.worstZone || {};
          var muN = Number(wz.muN || 0), muLim = Number(wz.muNLim || 1);
          var etaPmm = Number(wz.etaPMM || 0);
          maxEta = Math.max(etaPmm, muLim > 1e-6 ? muN / muLim : 0);
          if (rr.axialOk === false) { failTags.push("轴压超限"); }
          if (rr.bendOk === false || rr.over) { failTags.push("PMM超限"); }
          if (rr.shearOk === false) { failTags.push("抗剪超限"); }
          var cg = rr.cage || {};
          var asTotCm2 = +((cg.asTotal || (rr.asReal && rr.asReal.area) || 0) / 100).toFixed(1);
          var asCorCm2 = +(((rr.colBars && rr.colBars.corner && rr.colBars.corner.area) || 0) / 100).toFixed(1);
          var asCor1Cm2 = +(asCorCm2 / 4).toFixed(1);
          var asSideXCm2 = +((cg.asSideX || 0) / 100).toFixed(1);
          var asSideYCm2 = +((cg.asSideY || cg.asSideX || 0) / 100).toFixed(1);
          rr.planInfo = {
            kind: rr.kind, muN: muN, muNLim: muLim, etaPmm: etaPmm,
            asTotCm2: asTotCm2, asCornerCm2: asCorCm2, asCorner1Cm2: asCor1Cm2,
            asSideCm2: asSideXCm2, asSideXCm2: asSideXCm2, asSideYCm2: asSideYCm2,
            cornerText: (rr.colBars && rr.colBars.corner && rr.colBars.corner.text) || "",
            sideText: (rr.colBars && rr.colBars.side && rr.colBars.side.text) || "",
            stirrupText: (rr.stirrup && rr.stirrup.text) || "",
            gText: rr.yjkG || "",
            maxEta: maxEta, failTags: failTags
          };
        } else {
          var t3 = (rr.top3 || [0, 0, 0]).map(function (v) { return +(v / 100).toFixed(1); });
          var b3 = (rr.bot3 || [0, 0, 0]).map(function (v) { return +(v / 100).toFixed(1); });
          var tb3 = (rr.topBars3 || []).map(function (x) { return (x && (x.text || x.shortText)) || ""; });
          var bb3 = (rr.botBars3 || []).map(function (x) { return (x && (x.text || x.shortText)) || ""; });
          (rr.zones || []).forEach(function (z) {
            if (z.top && z.top.etaM > maxEta) { maxEta = z.top.etaM; }
            if (z.bot && z.bot.etaM > maxEta) { maxEta = z.bot.etaM; }
            if (z.shear && z.shear.etaV > maxEta) { maxEta = z.shear.etaV; }
          });
          if (rr.torsion && rr.torsion.secRatio > maxEta) { maxEta = rr.torsion.secRatio; }
          if (rr.couplingInfo && rr.couplingInfo.vRatio > maxEta) { maxEta = rr.couplingInfo.vRatio; }
          if (rr.bendOk === false || rr.over) { failTags.push("受弯超筋"); }
          if (rr.shearOk === false) { failTags.push("抗剪超限"); }
          if (rr.torsion && !rr.torsion.ok) { failTags.push("剪扭超限"); }
          if (rr.couplingInfo && rr.couplingInfo.overShear) { failTags.push("连梁超剪"); }
          if (rr.crackOk === false) { failTags.push("裂缝超限"); }
          if (rr.deflOk === false) { failTags.push("挠度超限"); }
          var pingfaObj = rr.pingfa || buildBeamPingfa(rr);
          rr.pingfa = pingfaObj;
          var waistEffTxt = (pingfaObj && pingfaObj.waist) || (rr.waist && rr.waist.text) || ((rr.torsion && !rr.torsion.isMinor) ? (rr.torsion.waistText || "") : "");
          rr.planInfo = {
            kind: rr.isCouplingBeam ? "coupling" : "beam",
            isCoupling: !!rr.isCouplingBeam,
            asTop3Cm2: t3, asBot3Cm2: b3,
            topBars3: tb3, botBars3: bb3,
            pingfa: pingfaObj,
            gText: rr.yjkG || "",
            stirrupText: (pingfaObj && pingfaObj.stirrup) || (rr.stirrup && rr.stirrup.text) || "",
            torsionCm2: (rr.torsion && !rr.torsion.isMinor) ? +(rr.torsion.Astl / 100).toFixed(1) : 0,
            waistText: waistEffTxt,
            couplingRatio: rr.couplingInfo ? rr.couplingInfo.vRatio : 0,
            couplingDiag: (rr.couplingInfo && rr.couplingInfo.needDiagRebar) ? rr.couplingInfo.diagText : "",
            defl: rr.defl || 0, deflAllow: rr.deflAllow || 0,
            crack: rr.crack || 0, crackAllow: rr.crackAllow || 0,
            maxEta: maxEta, failTags: failTags
          };
        }
      })(r);
      if (!r.ok) { unsafe++; }
      if (r.type === "conc") {
        concVol += r.concVol || 0;
        var longA = (r.kind === "col" || r.kind === "brace")
          ? (r.cage ? r.cage.asTotal : ((r.asReal || {}).area || 0))
          : ((r.asRealTop && r.asRealBot) ? (r.asRealTop.area + r.asRealBot.area) : ((r.asReal || {}).area || 0));
        rebarWt += longA * 1e-6 * r.L * 7850;
        var stirAsvS = r.stirrup ? r.stirrup.asv_s : (r.asv_s || 0);
        var perim = r.geom ? 2 * (r.geom.b + r.geom.h - 4 * r.geom.c) : 1200;
        rebarWt += (stirAsvS / Math.max(r.stirrup ? r.stirrup.legs : 2, 2)) * perim * r.L * 1000 * 1e-9 * 7850;
      } else {
        steelWt += sectionA(sec) * r.L * 7850;
      }
    });

    // 释放构件设计循环的临时引用，允许 GC 及时回收
    slskAna = null;
    comboCtx = null;

    // 层间位移角：若有多工况，取全部标准组合与抗震组合的最大层间位移角（仅轻量叠加节点位移向量，避免重复构建全量 combineAnas）
    var sd = storyDrift(ana, model);
    var topDisp = ana && ana.res ? ana.res.roof : 0;
    if (lcMod && args.caseAnas && args.combos) {
      var maxDriftR = sd.maxRatio;
      var combineDispFn = lcMod.combineDisplacements || lcMod.combineAnas;
      var driftUBuf = (ana && ana.u) ? new Float64Array(ana.u.length) : null;
      for (var cbi = 0; cbi < args.combos.length; cbi++) {
        var cb = args.combos[cbi];
        if (!cb || cb.enabled === false || (cb.category !== "SLS-k" && !cb.seismic)) { continue; }
        var cAna = combineDispFn(args.caseAnas, cb.factors, ana, driftUBuf);
        if (!cAna) { continue; }
        var sd2 = storyDrift(cAna, model);
        if (sd2.maxRatio > maxDriftR) { maxDriftR = sd2.maxRatio; sd = sd2; }
        if (cAna.res && Math.abs(cAna.res.roof) > Math.abs(topDisp)) { topDisp = cAna.res.roof; }
      }
      driftUBuf = null;
    }

    var areaRes = designAllAreas(model, ana, args);
    if (wallResAll && wallResAll.areasCompat) {
      var compatKeys = Object.keys(wallResAll.areasCompat);
      if (compatKeys.length) {
        compatKeys.forEach(function (ak) { areaRes.areas[ak] = wallResAll.areasCompat[ak]; });
        var wUnsafe = 0;
        Object.keys(areaRes.areas).forEach(function (ak) { if (areaRes.areas[ak] && !areaRes.areas[ak].ok) { wUnsafe++; } });
        areaRes.summary.unsafe = wUnsafe;
      }
    }
    var jointRes = checkAllJointCores(model, nodesMap, members, args);
    var columnSchedule = buildColumnSchedule(members, model, { nodesMap: nodesMap, hasZ: seisCtx.hasZ });

    // 多方法稳定校核同台对比（选 4 → 自动附带 3 vs 4；选 5 → 自动附带 3 vs 4 vs 5；刚度口径不同则方法 4 独立重算未折减 P-Δ）
    var stabilityCompare = null;
    if (wantStabCmp) {
      stabilityCompare = (function buildStabilityCompare() {
        var cmpMethods = (inPlaneMethodAll === "direct_elastic")
          ? ["buckling", "second_order_elastic", "direct_elastic"]
          : ["buckling", "second_order_elastic"];
        var steelMemsList = allMems.filter(function (mm) {
          if (!mm || mm.isWallEmbed) { return false; }
          var mo = (args.memMat || {})[mm.id] || {};
          return isSteel(mo.label || "", mo);
        });
        if (!steelMemsList.length) { return null; }

        var axMapCmp = axialMapAll || collectGoverningCompression();
        var bkResForM3 = null;
        if (effectiveBuckleRes && effectiveBuckleRes.ok && effLenEngAll && effLenEngAll.computeBucklingEffectiveLengthsFromRes) {
          bkResForM3 = effLenEngAll.computeBucklingEffectiveLengthsFromRes(model, args.memMat, args.memSec, axMapCmp, effectiveBuckleRes, {});
        } else if (!is3DRunCtx && effLenEngAll && effLenEngAll.solve2DBucklingEffectiveLengths) {
          bkResForM3 = effLenEngAll.solve2DBucklingEffectiveLengths(model, args.memMat, args.memSec, args.memReleases || {}, axMapCmp, {});
        }

        function evalSteelPass(mthName, useCaseAnas, useCombos, useSoMeta, useBkRes, useOutMth) {
          var cCtxLocal = (lcMod && lcMod.prepareComboContext && useCaseAnas && useCombos && useCombos.length)
            ? lcMod.prepareComboContext(useCaseAnas, useCombos) : null;
          var out = {};
          steelMemsList.forEach(function (mm) {
            var secM = (args.memSec || {})[mm.id] || { type: "rect", b: 0.3, h: 0.5 };
            var matM = ((args.memMat || {})[mm.id] || {}).label || "Q355";
            var rbM = (args.memRebar || {})[mm.id] || { grade: "HRB400" };
            var ovM = (args.memDesignOverrides || {})[mm.id] || {};
            var fM = ctrls[mm.id] || { N: 0, V: 0, M: 0, T: 0 };
            var profM = null;
            if (cCtxLocal && lcMod && lcMod.sampleMemberToBuffers && mm.L > 0) {
              var clsM = classifyMember(mm, nodesMap, (args.memDesignKind || {})[mm.id] || "auto");
              var whM = rectWH(secM) || { b: 0.3, h: 0.5 };
              var adjM = computeSeismicAdjMeta(clsM.kind, mm, nodesMap, seisCtx, ovM.seismicId || args.seismicId || "none", model);
              var bufM = lcMod.sampleMemberToBuffers(cCtxLocal, mm.id, mm.L, extraXsByMem[mm.id] || null, 24);
              profM = buildCompactProfileFromBuffers(bufM, cCtxLocal, clsM.kind, mm.L, (whM.b || 0.3) * 1000, (whM.h || 0.5) * 1000, adjM);
            } else if (lcMod && useCaseAnas && useCombos && mm.L > 0) {
              profM = lcMod.sampleMemberCombinations(useCaseAnas, useCombos, mm.id, mm.L, extraXsByMem[mm.id] || null, 24, { omitByCase: true, compactSLS: true });
            }
            out[mm.id] = designMember(mm.id, mm.type || "user", mm.L || 4, secM, matM, rbM, fM, codeConc, codeSteel, args.secForces ? args.secForces[mm.id] : null, {
              member: mm, model: model, nodesMap: nodesMap, memMat: args.memMat, memSec: args.memSec, areaSec: args.areaSec, effLenCtx: effLenCtxAll,
              manualKind: (args.memDesignKind || {})[mm.id] || "auto",
              profile: profM,
              seismicId: ovM.seismicId || args.seismicId || "none",
              steelSwayMode: args.steelSwayMode || "sway",
              inPlaneMethod: mthName,
              outPlaneMethod: useOutMth,
              bucklingRes: useBkRes,
              axialMap: axMapCmp,
              memReleases: args.memReleases || null,
              secondOrderMeta: useSoMeta,
              overrides: ovM
            });
          });
          return out;
        }

        // 方法三（特征值屈曲法，线性内力 + 多阶屈曲反算 μx/μy + φ）
        var outMth3 = (is3DRunCtx && bkResForM3 && bkResForM3.ok) ? "buckling_3d" : outPlaneMethodAll;
        var resByMth = {};
        resByMth.buckling = evalSteelPass("buckling", args.caseAnas, args.combos, null, bkResForM3, outMth3);

        // 方法四（§5.4 二阶弹性法，未折减 EI/EA + μ=1.0 + 保留 φ）
        var m4SolveSource = "primary";
        var m4SoMeta = null;
        if (inPlaneMethodAll === "second_order_elastic") {
          resByMth.second_order_elastic = members;
          m4SoMeta = secondOrderMetaAll;
        } else {
          // 当前主法为方法五（direct_elastic）：检查是否开启了刚度折减，不同口径必须独立重算未折减 P-Δ！
          var eiF = args.damEiFactor != null ? Number(args.damEiFactor) : ((args.overallCfg && args.overallCfg.damEiFactor != null) ? Number(args.overallCfg.damEiFactor) : 1.0);
          var eaF = args.damEaFactor != null ? Number(args.damEaFactor) : ((args.overallCfg && args.overallCfg.damEaFactor != null) ? Number(args.overallCfg.damEaFactor) : 1.0);
          var hasStiffRed = (eiF < 0.999) || (eaF < 0.999) || !!damUseTauBAll;
          var solveFnCmp = args.solveFn || (global.FrameSolver && global.FrameSolver.solve) ||
            (typeof require === "function" ? (function () { try { return require("./solver.js").solve; } catch (e) { return null; } })() : null);
          if (hasStiffRed && secondOrderEngineAll && secondOrderEngineAll.solveCombos && args.loadCaseStore && args.combos && args.combos.length && typeof solveFnCmp === "function") {
            var baseCtxCmp = {
              model: model, dim: is3DRunCtx ? "3d" : "2d",
              memMat: args.memMat, memSec: args.memSec,
              memReleases: args.memReleases || {}, memMods: args.memMods || {},
              areaMat: args.areaMat, areaSec: args.areaSec,
              NSUB: (args.NSUB != null ? args.NSUB : 1), soilM: args.soilM || 0
            };
            var soResM4 = secondOrderEngineAll.solveCombos(solveFnCmp, baseCtxCmp, args.loadCaseStore, args.combos, {
              mode: "second_order_elastic",
              damProtocol: damProtocolAll,
              eiFactor: 1.0, eaFactor: 1.0, useTauB: false,
              theta0: args.damTheta0, notionalDir: args.damNotionalDir, notionalDirs: args.damNotionalDirs,
              singleDir: !!args.damSingleDir, bidirectional3D: args.damBidirectional3D,
              nsubMin: args.damNsubMin, pDeltaMaxIter: args.pDeltaMaxIter, pDeltaTol: args.pDeltaTol,
              buckleRes: effectiveBuckleRes || null,
              imperfectionMode: impModeAll,
              imperfectionBase: args.imperfectionBase || (args.bucklingCfg && args.bucklingCfg.imperfectionBase) || "auto",
              imperfectionDenom: args.imperfectionDenom || (args.bucklingCfg && args.bucklingCfg.imperfectionDenom) || 300,
              imperfectionBidirectional: (args.imperfectionBidirectional != null) ? !!args.imperfectionBidirectional : (!args.bucklingCfg || args.bucklingCfg.imperfectionBidirectional !== false)
            });
            if (soResM4 && soResM4.ok) {
              m4SolveSource = "independent_unreduced";
              m4SoMeta = soResM4.summary;
              var m4Combos = (Array.isArray(soResM4.effCombos) && soResM4.effCombos.length) ? soResM4.effCombos : args.combos;
              resByMth.second_order_elastic = evalSteelPass("second_order_elastic", soResM4.comboAnas, m4Combos, soResM4.summary, bkResForM3, outPlaneMethodAll);
            }
          }
          if (!resByMth.second_order_elastic) {
            m4SolveSource = "shared_same_stiffness";
            m4SoMeta = secondOrderMetaAll;
            resByMth.second_order_elastic = evalSteelPass("second_order_elastic", effCaseAnas, effCombos, secondOrderMetaAll, bkResForM3, outPlaneMethodAll);
          }
          resByMth.direct_elastic = members;
        }

        function packOne(rr) {
          if (!rr) { return null; }
          var st = (rr.memberStabRes && rr.memberStabRes.stability) || {};
          var el = rr.effLen || {};
          var eIn = isFinite(rr.etaStabIn) ? rr.etaStabIn : 0;
          var eOut = isFinite(rr.etaStabOut) ? rr.etaStabOut : 0;
          var eStr = isFinite(rr.etaStrength) ? rr.etaStrength : 0;
          var eMax = Math.max(Number(rr.ratio) || 0, eIn, eOut, eStr);
          return {
            eta: eMax, etaStr: eStr, etaStabIn: eIn, etaStabOut: eOut,
            muX: isFinite(el.muX) ? el.muX : null,
            muY: isFinite(el.muY) ? el.muY : null,
            phiX: isFinite(st.phiX) ? st.phiX : null,
            phiY: isFinite(st.phiY) ? st.phiY : null,
            phiB: isFinite(st.phiB) ? st.phiB : null,
            B1: isFinite(st.B1) ? st.B1 : (isFinite(rr.B1) ? rr.B1 : null),
            Mimp: isFinite(st.Mimp) ? st.Mimp : (isFinite(rr.Mimp) ? rr.Mimp : null),
            ok: !!rr.ok,
            sourceTagX: el.bucklingSourceTagX || "",
            sourceTagY: el.bucklingSourceTagY || "",
            lowAxialWarn: !!el.bucklingLowAxialWarn,
            hasTorsionGov: !!el.bucklingHasTorsionGov,
            govModeNo: el.bucklingGovMemberModeNo || el.bucklingModeNo || null,
            govModeDir: el.bucklingGovMemberModeDir || el.bucklingDomDirX || "",
            govEnergyPct: el.bucklingGovMemberEnergyPct || 0
          };
        }

        function fmtSecShort(sc) {
          if (!sc) { return "—"; }
          if (sc.type === "pipe") { return "Ø" + Math.round((sc.d || 0) * 1000) + "×" + Math.round((sc.t || sc.tw || 0) * 1000); }
          if (sc.type === "box") { return "□" + Math.round((sc.h || 0) * 1000) + "×" + Math.round((sc.b || 0) * 1000) + "×" + Math.round((sc.tw || sc.t || 0) * 1000); }
          if (sc.type === "I") { return "H" + Math.round((sc.h || 0) * 1000) + "×" + Math.round((sc.b || 0) * 1000) + "×" + Math.round((sc.tw || 0) * 1000) + "×" + Math.round((sc.tf || 0) * 1000); }
          return Math.round((sc.b || 0) * 1000) + "×" + Math.round((sc.h || 0) * 1000);
        }

        var summaries = {};
        cmpMethods.forEach(function (mn) {
          var mp = resByMth[mn] || {};
          var maxE = 0, ctrlMid = null, failC = 0, totC = 0;
          steelMemsList.forEach(function (mm) {
            var p = packOne(mp[mm.id]);
            if (!p) { return; }
            totC++;
            if (p.eta >= maxE) { maxE = p.eta; ctrlMid = mm.id; }
            if (!p.ok) { failC++; }
          });
          summaries[mn] = { maxEta: maxE, ctrlMid: ctrlMid, failCount: failC, totalCount: totC };
        });

        var rows = [], flipCount = 0, warnDiffCount = 0, lowAxialCount = 0;
        steelMemsList.forEach(function (mm) {
          var p3 = packOne((resByMth.buckling || {})[mm.id]);
          var p4 = packOne((resByMth.second_order_elastic || {})[mm.id]);
          var p5 = cmpMethods.indexOf("direct_elastic") >= 0 ? packOne((resByMth.direct_elastic || {})[mm.id]) : null;
          var vals = [p3, p4, p5].filter(Boolean);
          var etas = vals.map(function (v) { return v.eta; });
          var minEta = Math.min.apply(null, etas);
          var maxEta = Math.max.apply(null, etas);
          var maxDiff = maxEta - minEta;
          var maxDiffPct = maxEta > 1e-4 ? (maxDiff / maxEta) * 100 : 0;
          var oks = vals.map(function (v) { return v.ok; });
          var flipped = oks.some(function (o) { return o !== oks[0]; });
          var warnDiff = maxDiffPct > 10.0;
          if (flipped) { flipCount++; }
          if (warnDiff) { warnDiffCount++; }
          if (p3 && p3.lowAxialWarn) { lowAxialCount++; }
          rows.push({
            mid: mm.id,
            kind: (members[mm.id] && members[mm.id].kind) || mm.type || "steel",
            secText: fmtSecShort((args.memSec || {})[mm.id]),
            L: Number(mm.L || 0),
            m3: p3, m4: p4, m5: p5,
            maxDiff: maxDiff, maxDiffPct: maxDiffPct,
            flipped: flipped, warnDiff: warnDiff
          });
        });

        var hasTorsionGov = !!(effectiveBuckleRes && effectiveBuckleRes.governingByDir && effectiveBuckleRes.governingByDir.T &&
          effectiveBuckleRes.governingByDir.T.lambdaCr <= (effectiveBuckleRes.governingLambdaCr || Infinity) * 1.05);
        return {
          primaryMethod: inPlaneMethodAll,
          methods: cmpMethods,
          is3D: is3DRunCtx,
          m4SolveSource: m4SolveSource,
          bucklingMeta: (effectiveBuckleRes && effectiveBuckleRes.ok) ? {
            lambdaCr: effectiveBuckleRes.governingLambdaCr,
            governingMode: effectiveBuckleRes.governingGlobalMode || 1,
            numModesSolved: effectiveBuckleRes.numModesSolved || effectiveBuckleRes.nModes || 0,
            numModesRequested: effectiveBuckleRes.numModesRequested || effectiveBuckleRes.nModes || 0,
            autoExpandedModes: !!effectiveBuckleRes.autoExpandedModes,
            globalCount: effectiveBuckleRes.globalCount || 0,
            localCount: effectiveBuckleRes.localCount || 0,
            hasTorsionGov: hasTorsionGov,
            refCaseLabel: effectiveBuckleRes.refCaseLabel || ""
          } : (bkResForM3 && bkResForM3.ok ? {
            lambdaCr: bkResForM3.lambdaCr, governingMode: bkResForM3.governingMode || 1,
            numModesSolved: 0, numModesRequested: 0, autoExpandedModes: false,
            globalCount: 1, localCount: bkResForM3.skippedLocalCount || 0, hasTorsionGov: false,
            refCaseLabel: bkResForM3.refCaseLabel || ""
          } : null),
          m4SecondOrder: m4SoMeta,
          m5SecondOrder: inPlaneMethodAll === "direct_elastic" ? secondOrderMetaAll : null,
          summaries: summaries,
          rows: rows,
          flipCount: flipCount,
          warnDiffCount: warnDiffCount,
          lowAxialCount: lowAxialCount
        };
      })();
    }

    var H = 0;
    (model.nodes || []).forEach(function (n) { var vv = (n && isFinite(n.z)) ? n.z : (n.y || 0); H = Math.max(H, vv); });
    var topRatio = H > 0 ? Math.abs(topDisp) / 1000 / H : 0;
    return {
      members: members, unsafe: unsafe, total: (model.members || []).length,
      beamChains: beamChains,
      beamMergeSummary: beamMergeSummary,
      areas: areaRes.areas, areaSummary: areaRes.summary,
      wallPiers: wallResAll ? wallResAll.piers : [],
      edgeMembers: wallResAll ? wallResAll.edgeMembers : [],
      spandrels: wallResAll ? wallResAll.spandrels : [],
      compositeGroups: wallResAll ? wallResAll.compositeGroups : [],
      storyWallShear: wallResAll ? wallResAll.storyWallShear : {},
      wallSummary: wallResAll ? wallResAll.summary : null,
      joints: jointRes.joints, jointSummary: jointRes.summary,
      stories: sd.stories, maxDrift: sd.maxRatio,
      topDisp: topDisp, topRatio: topRatio, height: H,
      concVol: concVol, rebarWt: rebarWt, steelWt: steelWt,
      codeConc: codeConc, codeSteel: codeSteel,
      inPlaneMethod: inPlaneMethodAll,
      outPlaneMethod: outPlaneMethodAll,
      damProtocol: damProtocolAll,
      a08Summary: a08ResAll ? { ok: a08ResAll.ok, applicable: a08ResAll.applicable, Klat: a08ResAll.Klat, Qall: a08ResAll.Qall, lambdaK: a08ResAll.lambdaK, rockerCount: a08ResAll.rockerCount, note: a08ResAll.note } : null,
      bucklingSummary: bucklingResAll ? { ok: bucklingResAll.ok, is3D: !!bucklingResAll.is3D, lambdaCr: bucklingResAll.lambdaCr, governingMode: bucklingResAll.governingMode || 1, skippedLocalCount: bucklingResAll.skippedLocalCount || 0, refCaseLabel: bucklingResAll.refCaseLabel || "", note: bucklingResAll.note } : (effectiveBuckleRes && effectiveBuckleRes.ok ? { ok: true, is3D: !!effectiveBuckleRes.is3D, lambdaCr: effectiveBuckleRes.governingLambdaCr, governingMode: effectiveBuckleRes.governingGlobalMode || 1, skippedLocalCount: effectiveBuckleRes.localCount || 0, refCaseLabel: effectiveBuckleRes.refCaseLabel || "", note: (effectiveBuckleRes.verdict && effectiveBuckleRes.verdict.label) || "" } : null),
      bucklingDetail: (effectiveBuckleRes && effectiveBuckleRes.ok) ? {
        is3D: !!effectiveBuckleRes.is3D,
        refCaseLabel: effectiveBuckleRes.refCaseLabel || "",
        nDofFree: effectiveBuckleRes.nDofFree || 0,
        effNSUB: effectiveBuckleRes.effNSUB || 1,
        governingGlobalMode: effectiveBuckleRes.governingGlobalMode || 1,
        governingLambdaCr: effectiveBuckleRes.governingLambdaCr,
        globalCount: effectiveBuckleRes.globalCount || 0,
        localCount: effectiveBuckleRes.localCount || 0,
        selectedModes: effectiveBuckleRes.selectedModes || [],
        verdict: effectiveBuckleRes.verdict || null,
        modes: (effectiveBuckleRes.modes || []).map(function (md) {
          return {
            mode: md.mode, lambdaCr: md.lambdaCr, isLocal: !!md.isLocal,
            domDir: md.domDir, dirAxis: md.dirAxis,
            energyConcentration: md.energyConcentration,
            participatingMembers: md.participatingMembers,
            totalMembers: md.totalMembers,
            domMemberId: md.domMemberId || null
          };
        }),
        nodePhiMapByMode: effectiveBuckleRes.nodePhiMapByMode || null,
        muByMember: bucklingResAll ? bucklingResAll.muByMember : null
      } : (bucklingResAll && bucklingResAll.ok ? {
        is3D: !!bucklingResAll.is3D,
        refCaseLabel: bucklingResAll.refCaseLabel || "",
        governingGlobalMode: bucklingResAll.governingMode || 1,
        governingLambdaCr: bucklingResAll.lambdaCr,
        modes: [],
        muByMember: bucklingResAll.muByMember || null
      } : null),
      secondOrder: secondOrderMetaAll,
      stabilityCompare: stabilityCompare,
      scwbSummary: scwbSummary,
      columnSchedule: columnSchedule,
      v02qSummary: v02qSummary,
      steelMulti: (function () {
        var sm = global.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
        return (hasSteelMemAll && sm && typeof sm.runSteelMultiChecks === "function") ? sm.runSteelMultiChecks(model, nodesMap, members, args) : null;
      })(),
      steelTakeoff: (function () {
        var sm = global.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
        return (hasSteelMemAll && sm && typeof sm.calcSteelTakeoff === "function") ? sm.calcSteelTakeoff(model, args) : null;
      })(),
      combos: args.combos || null,
      envId: args.envId || "1", seismicId: args.seismicId || "none"
    };
  }

  /* ---------------- 8F. YJK 风格框架柱归并编号与柱配筋表（含圆形/矩形截面 SVG + 跃层标识） ---------------- */

  function compressStoryRanges(stories) {
    var sorted = Array.from(new Set((stories || []).filter(function (s) { return isFinite(s) && s > 0; }))).sort(function (a, b) { return a - b; });
    if (!sorted.length) { return "—"; }
    var parts = [], s0 = sorted[0], s1 = sorted[0];
    for (var i = 1; i < sorted.length; i++) {
      if (sorted[i] === s1 + 1) { s1 = sorted[i]; }
      else { parts.push(s0 === s1 ? (s0 + "F") : (s0 + "F~" + s1 + "F")); s0 = s1 = sorted[i]; }
    }
    parts.push(s0 === s1 ? (s0 + "F") : (s0 + "F~" + s1 + "F"));
    return parts.join(", ");
  }

  function renderColumnThumbSVG(row, opts) {
    opts = opts || {};
    var W = opts.width || 96, H = opts.height || 84;
    var isCirc = (row.shape === "circle");
    var pad = 11;
    var drawW = W - 2 * pad, drawH = H - 2 * pad;
    var bMm = isCirc ? row.dMm : row.bMm;
    var hMm = isCirc ? row.dMm : row.hMm;
    var sc = Math.min(drawW / Math.max(bMm, 1), drawH / Math.max(hMm, 1));
    var cx = W / 2, cy = H / 2;
    var bw = bMm * sc, bh = hMm * sc;
    var s = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="display:block;margin:auto;background:#fff">';
    var cage = row.sampleCage;
    var bars = (cage && Array.isArray(cage.bars)) ? cage.bars : [];
    var rMaxBar = bars.reduce(function (m, br) { return Math.max(m, br.d * sc * 0.52); }, 2.2);
    var rBarClamp = Math.max(1.8, Math.min(3.5, rMaxBar));
    var sw = 1.2;
    if (isCirc) {
      var rConc = bw / 2;
      var rSt = Math.max(4, (cage && cage.rBar ? cage.rBar * sc : rConc - 6) + rBarClamp + sw * 0.5 + 0.65);
      s += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + rConc.toFixed(1) + '" fill="#f8fafc" stroke="#1e293b" stroke-width="1.3"/>';
      s += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + rSt.toFixed(1) + '" fill="none" stroke="#16a34a" stroke-width="' + sw + '"/>';
      // 135° 弯钩示意（右上角）
      var ha = -Math.PI / 4;
      var hx0 = cx + rSt * Math.cos(ha), hy0 = cy + rSt * Math.sin(ha);
      s += '<line x1="' + hx0.toFixed(1) + '" y1="' + hy0.toFixed(1) + '" x2="' + (hx0 - 4.0).toFixed(1) + '" y2="' + (hy0 + 4.0).toFixed(1) + '" stroke="#16a34a" stroke-width="' + sw + '" stroke-linecap="round"/>';
    } else {
      var bx = cx - bw / 2, by = cy - bh / 2;
      s += '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="#f8fafc" stroke="#1e293b" stroke-width="1.3"/>';
      var minBx = Infinity, maxBx = -Infinity, minBy = Infinity, maxBy = -Infinity;
      bars.forEach(function (br) {
        var px = cx + br.x * sc, py = cy - br.y * sc;
        if (px < minBx) { minBx = px; } if (px > maxBx) { maxBx = px; }
        if (py < minBy) { minBy = py; } if (py > maxBy) { maxBy = py; }
      });
      var off = rBarClamp + sw * 0.5 + 0.65;
      var hx1 = isFinite(minBx) ? (minBx - off) : (bx + 4);
      var hy1 = isFinite(minBy) ? (minBy - off) : (by + 4);
      var hw = isFinite(maxBx) ? (maxBx - minBx + 2 * off) : (bw - 8);
      var hh = isFinite(maxBy) ? (maxBy - minBy + 2 * off) : (bh - 8);
      s += '<rect x="' + hx1.toFixed(1) + '" y="' + hy1.toFixed(1) + '" width="' + hw.toFixed(1) + '" height="' + hh.toFixed(1) + '" rx="2" fill="none" stroke="#16a34a" stroke-width="' + sw + '"/>';
      // 135° 弯钩（右上角）
      s += '<line x1="' + (hx1 + hw - 0.5).toFixed(1) + '" y1="' + (hy1 + 0.5).toFixed(1) + '" x2="' + (hx1 + hw - 4.2).toFixed(1) + '" y2="' + (hy1 + 4.2).toFixed(1) + '" stroke="#16a34a" stroke-width="' + sw + '" stroke-linecap="round"/>';
      s += '<line x1="' + (hx1 + hw - 0.5).toFixed(1) + '" y1="' + (hy1 + 0.5).toFixed(1) + '" x2="' + (hx1 + hw - 5.2).toFixed(1) + '" y2="' + (hy1 + 1.8).toFixed(1) + '" stroke="#16a34a" stroke-width="' + sw + '" stroke-linecap="round"/>';
    }
    bars.forEach(function (br) {
      var px = cx + br.x * sc, py = cy - br.y * sc;
      var rDot = Math.max(1.8, Math.min(3.5, br.d * sc * 0.52));
      var col = br.role === "corner" ? "#dc2626" : (br.role === "ring" ? "#0284c7" : "#2563eb");
      s += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="' + rDot.toFixed(1) + '" fill="' + col + '" stroke="#fff" stroke-width="0.4"/>';
    });
    s += '</svg>';
    return s;
  }

  function buildColumnSchedule(membersDesign, model, opts) {
    opts = opts || {};
    var nodesMap = opts.nodesMap || {};
    var hasZ = opts.hasZ != null ? !!opts.hasZ : false;
    var memMap = {};
    ((model && model.members) || []).forEach(function (m) { memMap[m.id] = m; });
    var groups = {};
    var totalCols = 0, mergedCols = 0, scwbCols = 0;

    Object.keys(membersDesign || {}).forEach(function (mid) {
      var r = membersDesign[mid];
      if (!r || r.type !== "conc" || r.kind !== "col") { return; }
      totalCols++;
      var m = memMap[mid] || { id: +mid || mid };
      var isCirc = !!(r.geom && r.geom.circle) || !!(r.cage && r.cage.shape === "circle");
      var dMm = isCirc ? Math.round(((r.geom && r.geom.d) || (r.cage && r.cage.d) || 500) / 10) * 10 : 0;
      var bMm = isCirc ? dMm : Math.round(((r.geom && r.geom.b) || 400) / 10) * 10;
      var hMm = isCirc ? dMm : Math.round(((r.geom && r.geom.h) || 400) / 10) * 10;
      var mat = r.mat || "C30";
      var barSpec = (r.cage && (r.cage.shortText || r.cage.text)) || "—";
      var stirSpec = (r.stirrup && r.stirrup.text) || "—";
      var stNo = memberStoryNoOf(model, m, nodesMap, hasZ);
      var key = [isCirc ? "circle" : "rect", bMm, hMm, dMm, mat, barSpec, stirSpec].join("|");
      var g = groups[key];
      if (!g) {
        g = {
          key: key, shape: isCirc ? "circle" : "rect",
          bMm: bMm, hMm: hMm, dMm: dMm,
          areaMm2: isCirc ? (Math.PI * dMm * dMm / 4) : (bMm * hMm),
          mat: mat, barSpec: barSpec, stirrupSpec: stirSpec,
          asTotalMm2: (r.cage && r.cage.asTotal) || 0,
          rhoPct: (r.rhoAllActual || 0) * 100,
          maxMuN: 0, maxEtaPMM: 0,
          l0xMin: Infinity, l0xMax: 0, l0yMin: Infinity, l0yMax: 0,
          hasMerged: false, mergedIds: [],
          scwbCount: 0, stories: [], memberIds: [],
          okCount: 0, failCount: 0, sampleCage: r.cage || null
        };
        groups[key] = g;
      }
      g.memberIds.push(mid);
      if (stNo > 0) { g.stories.push(stNo); }
      if (r.ok) { g.okCount++; } else { g.failCount++; }
      var zMuN = (r.zones || []).reduce(function (mx, z) { return Math.max(mx, Number(z.muN) || 0); }, 0);
      var zEta = (r.zones || []).reduce(function (mx, z) { return Math.max(mx, Number(z.etaPMM) || 0); }, 0);
      if (zMuN > g.maxMuN) { g.maxMuN = zMuN; }
      if (zEta > g.maxEtaPMM) { g.maxEtaPMM = zEta; }
      var el = r.effLen || {};
      var lx = Number(el.l0x || r.L || 0), ly = Number(el.l0y || r.L || 0);
      if (lx > 0) { g.l0xMin = Math.min(g.l0xMin, lx); g.l0xMax = Math.max(g.l0xMax, lx); }
      if (ly > 0) { g.l0yMin = Math.min(g.l0yMin, ly); g.l0yMax = Math.max(g.l0yMax, ly); }
      if (el.mergedX || el.mergedY) {
        g.hasMerged = true;
        g.mergedIds.push(mid);
        mergedCols++;
      }
      if (r.scwbInfo && r.scwbInfo.applied) { g.scwbCount++; scwbCols++; }
    });

    var rows = Object.keys(groups).map(function (k) { return groups[k]; });
    rows.sort(function (a, b) {
      if (a.shape !== b.shape) { return a.shape === "rect" ? -1 : 1; }
      if (Math.abs(b.areaMm2 - a.areaMm2) > 100) { return b.areaMm2 - a.areaMm2; }
      return b.rhoPct - a.rhoPct;
    });
    rows.forEach(function (row, idx) {
      row.code = "KZ" + (idx + 1);
      row.storyRange = compressStoryRanges(row.stories);
      row.count = row.memberIds.length;
      row.secText = row.shape === "circle" ? ("Ø" + row.dMm) : (row.bMm + "×" + row.hMm);
      row.ok = row.failCount === 0;
      row.l0xText = isFinite(row.l0xMin) ? (Math.abs(row.l0xMax - row.l0xMin) < 0.05 ? row.l0xMax.toFixed(2) : (row.l0xMin.toFixed(2) + "~" + row.l0xMax.toFixed(2))) : "—";
      row.l0yText = isFinite(row.l0yMin) ? (Math.abs(row.l0yMax - row.l0yMin) < 0.05 ? row.l0yMax.toFixed(2) : (row.l0yMin.toFixed(2) + "~" + row.l0yMax.toFixed(2))) : "—";
      row.svg = renderColumnThumbSVG(row);
      row.memberIds.forEach(function (mid) {
        if (membersDesign[mid]) { membersDesign[mid].colCode = row.code; }
      });
    });

    return {
      specCount: rows.length,
      totalCols: totalCols,
      mergedCols: mergedCols,
      scwbCols: scwbCols,
      rows: rows
    };
  }

  function renderColumnScheduleHTML(schedOrMembers, opts) {
    opts = opts || {};
    var sched = (schedOrMembers && Array.isArray(schedOrMembers.rows))
      ? schedOrMembers
      : buildColumnSchedule(schedOrMembers || {}, opts.model || null, opts);
    var rows = opts.maxRows ? sched.rows.slice(0, opts.maxRows) : sched.rows;
    function escH(v) { return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
    var h = [];
    if (opts.standalone) {
      h.push('<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>框架柱配筋表（YJK 柱归并）</title>');
      h.push('<style>body{font-family:"Microsoft YaHei",system-ui,sans-serif;padding:16px;background:#f8fafc;color:#0f172a}table{border-collapse:collapse;width:100%;background:#fff;font-size:12px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:center;vertical-align:middle}th{background:#f1f5f9;font-weight:600}.badge{display:inline-block;padding:1px 5px;border-radius:3px;font-size:10px;margin-left:3px}.b-m{background:#fef3c7;color:#92400e;border:1px solid #fcd34d}.b-s{background:#dbeafe;color:#1e40af;border:1px solid #93c5fd}.b-ok{color:#15803d;font-weight:700}.b-fail{color:#b91c1c;font-weight:700}</style></head><body>');
      h.push('<h2 style="margin:0 0 8px">框架柱配筋表（归并规格 ' + sched.specCount + ' 种 / 共 ' + sched.totalCols + ' 根' + (sched.mergedCols ? (' · 跃层/穿层 ' + sched.mergedCols + ' 根') : '') + '）</h2>');
    }
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
    h.push('<th>柱号</th><th>适用楼层</th><th>截面(mm)</th><th>混凝土</th><th>配筋截面大样</th><th>全部纵筋 (ρ%)</th><th>箍筋</th><th>计算长度 l0x/l0y(m)</th><th>最大 Uc</th><th>η_PMM</th><th>根数</th><th>状态</th>');
    h.push('</tr></thead><tbody>');
    rows.forEach(function (row) {
      var badges = '';
      if (row.hasMerged) { badges += '<span class="badge b-m" style="background:#fef3c7;color:#92400e;border:1px solid #fcd34d;padding:1px 4px;border-radius:3px;font-size:10px;margin-left:3px">跃层/穿层</span>'; }
      if (row.scwbCount > 0) { badges += '<span class="badge b-s" style="background:#dbeafe;color:#1e40af;border:1px solid #93c5fd;padding:1px 4px;border-radius:3px;font-size:10px;margin-left:3px">强柱</span>'; }
      h.push('<tr' + (row.ok ? '' : ' class="or-row-fail"') + '>');
      h.push('<td><b>' + escH(row.code) + '</b></td>');
      h.push('<td>' + escH(row.storyRange) + '</td>');
      h.push('<td>' + escH(row.secText) + '</td>');
      h.push('<td>' + escH(row.mat) + '</td>');
      h.push('<td style="padding:2px">' + row.svg + '</td>');
      h.push('<td><b>' + escH(row.barSpec) + '</b><br><span style="color:#64748b;font-size:10px">' + row.rhoPct.toFixed(2) + '%</span></td>');
      h.push('<td>' + escH(row.stirrupSpec) + '</td>');
      h.push('<td>' + escH(row.l0xText + ' / ' + row.l0yText) + badges + '</td>');
      h.push('<td>' + row.maxMuN.toFixed(2) + '</td>');
      h.push('<td>' + row.maxEtaPMM.toFixed(2) + '</td>');
      h.push('<td>' + row.count + '</td>');
      h.push('<td>' + (row.ok ? '<span style="color:#15803d;font-weight:700">✔</span>' : '<span style="color:#b91c1c;font-weight:700">✘(' + row.failCount + ')</span>') + '</td>');
      h.push('</tr>');
    });
    h.push('</tbody></table></div>');
    if (opts.standalone) { h.push('</body></html>'); }
    return h.join("");
  }

  /* ---------------- 9. 纯文本/Markdown 详细计算书（兼容旧版导出与复制） ---------------- */

  function mdCalcBook(m, sec, matLabel, rebar, r) {
    var L = [];
    function secTxt() {
      if (!sec) { return "—"; }
      if (sec.type === "rect") { return "矩形 " + (sec.b * 1000).toFixed(0) + "×" + (sec.h * 1000).toFixed(0) + " mm"; }
      if (sec.type === "circle") { return "圆形 φ" + (sec.d * 1000).toFixed(0) + " mm"; }
      if (sec.type === "box") {
        var twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
        return "矩形钢管 □" + (sec.h * 1000).toFixed(0) + "×" + (sec.b * 1000).toFixed(0) + "×" + (twb * 1000).toFixed(1) + (Math.abs(tfb - twb) > 1e-4 ? ("×" + (tfb * 1000).toFixed(1)) : "") + " mm";
      }
      if (sec.type === "pipe") { return "圆钢管 Ø" + (sec.d * 1000).toFixed(0) + "×" + ((sec.t || 0.008) * 1000).toFixed(1) + " mm"; }
      return "工字形 h=" + (sec.h * 1000).toFixed(0) + " b=" + (sec.b * 1000).toFixed(0) + " tw=" + (sec.tw * 1000).toFixed(1) + " tf=" + (sec.tf * 1000).toFixed(1) + " mm";
    }
    var kindLabel = (r.cls && r.cls.label) || (r.kind === "col" ? "柱" : r.kind === "brace" ? "斜撑" : "梁");
    L.push("## 构件 M" + m.id + "（" + kindLabel + "）详细计算书");
    L.push("");
    L.push("- 构件类型：**" + kindLabel + "**" + (r.cls ? (r.cls.manual ? "（手动指定，倾角 " + r.cls.angleDeg.toFixed(1) + "°）" : "（自动识别，倾角 " + r.cls.angleDeg.toFixed(1) + "°）") : ""));
    L.push("- 规范：混凝土 **" + (r.codeConc || "GB50010-2010") + "**，钢结构 **" + (r.codeSteel || "GB50017-2017") + "**");
    L.push("- 截面：" + secTxt() + "；材料：" + matLabel + "；杆长 L=" + Number(r.L).toFixed(3) + " m");
    if (r.seismicAdj && r.seismicAdj.enabled) {
      var sa = r.seismicAdj;
      L.push("- 抗震与内力调整（GB 50011）：" +
        (r.kind === "beam" ? ("梁端负弯矩调幅系数 β=" + sa.beamNegFactor.toFixed(2) + "，抗震剪力增大 ηvb=" + sa.etaV.toFixed(2)) :
          ("柱端弯矩综合增大 ×" + sa.totalMAmp.toFixed(2) + "（ηc=" + sa.etaC.toFixed(2) + (sa.isBottomCol ? " 底层柱底" : "") + (sa.isCorner ? " 角柱×1.10" : "") + "），剪力综合增大 ×" + sa.totalVAmp.toFixed(2) + (sa.isWeakStory ? " 薄弱层放大" : ""))));
    }

    if (r.torsion && !r.torsion.isMinor) {
      L.push("- 弯剪扭联合验算（GB 50010 §6.4）：T=" + r.torsion.T.toFixed(2) + " kN·m（临界 Tcr=" + r.torsion.Tcrit.toFixed(2) + "），βt=" + r.torsion.betaT.toFixed(2) + "，截面剪扭比=" + r.torsion.secRatio.toFixed(2) + "，受扭腰筋 " + r.torsion.waistText);
    }
    if (r.couplingInfo) {
      L.push("- 连梁专项验算（GB 50011 §6.4.7）：跨高比 ln/h=" + r.couplingInfo.spanDepthRatio.toFixed(2) + "，剪压比 V/Vlim=" + r.couplingInfo.vRatio.toFixed(2) + "，" + r.couplingInfo.diagText);
    }
    if (r.type === "steel") {
      var isColMd = (r.kind === "col" || r.kind === "brace");
      var eStrMd = isFinite(r.etaStrength) ? r.etaStrength : r.ratio;
      var eInMd = isFinite(r.etaStabIn) ? r.etaStabIn : (isFinite(r.etaStab) ? r.etaStab : r.ratio);
      var eOutMd = isFinite(r.etaStabOut) ? r.etaStabOut : (isFinite(r.etaStab) ? r.etaStab : r.ratio);
      var slMd = r.slender || null;
      L.push("- 控制指标汇总（" + (isColMd ? "钢柱四项" : "钢梁三项") + "）："
        + "强度 η强=**" + eStrMd.toFixed(3) + "** | "
        + "面内稳定 η内=**" + eInMd.toFixed(3) + "** | "
        + "面外稳定 η外=**" + eOutMd.toFixed(3) + "**"
        + (isColMd && slMd ? (" | 长细比 λx=**" + slMd.lamX.toFixed(1) + "** / λy(yz)=**" + (slMd.lamYZ != null ? slMd.lamYZ : slMd.lamY).toFixed(1) + "** ([λ]=" + slMd.lamLim + ", " + (slMd.ok ? "满足" : "超限") + ")") : ""));
      if (isColMd && r.memberStabRes && r.memberStabRes.stability) {
        var msMd = r.memberStabRes.stability;
        L.push("- 整柱整体稳定（大端截面统一验算）：φx=" + msMd.phiX.toFixed(3) + ", φy=" + msMd.phiY.toFixed(3) + ", φb=" + msMd.phiB.toFixed(3) + " → η内=" + msMd.etaIn.toFixed(3) + (msMd.okIn ? " ✔" : " ✘") + "，η外=" + msMd.etaOut.toFixed(3) + (msMd.okOut ? " ✔" : " ✘"));
      }
      (r.zones || []).forEach(function (z) {
        L.push("");
        L.push("### " + z.name + " " + z.rangeText);
        L.push("- 控制内力：M=" + z.M.toFixed(2) + " kN·m（x=" + z.xM.toFixed(2) + "m，" + z.comboM + "），N=" + z.N.toFixed(2) + " kN，V=" + z.V.toFixed(2) + " kN");
        L.push("- 正应力 σ = σN + σM = " + z.sigmaN.toFixed(2) + " + " + z.sigmaM.toFixed(2) + " = " + z.sigma.toFixed(2) + " MPa ≤ f=" + r.allow.toFixed(0) + " MPa；剪应力 τ=" + z.tau.toFixed(2) + " MPa ≤ fv=" + z.fv.toFixed(1) + " MPa");
        L.push("- " + (isColMd ? ("截面强度利用比 η强=" + (z.etaStrength != null ? z.etaStrength : z.ratio).toFixed(3)) : ("区段利用比 η=" + z.ratio.toFixed(3))) + (z.ok ? " ✔ 通过" : " ✘ 不满足"));
      });
      return L.join("\n");
    }

    L.push("- 混凝土：" + matLabel + "（fc=" + r.fc + " MPa, ft=" + r.ft + " MPa, Ec=" + (r.cc ? r.cc.Ec : 30000) + " MPa）");
    L.push("- 钢筋：" + r.grade + "（fy=" + r.fy + " MPa, fyk=" + r.fyk + " MPa）");

    if (r.kind === "col" || r.kind === "brace") {
      L.push("- 抗震等级：" + (r.seismic ? r.seismic.label : "非抗震") + "（轴压比限值 " + (r.seismic ? r.seismic.muLim.toFixed(2) : "1.00") + "）");
      if (r.cage) {
        L.push("- 全截面实配纵筋：**" + r.cage.text + "**（As总=" + r.cage.asTotal.toFixed(0) + " mm²，ρ总=" + (r.rhoAllActual * 100).toFixed(2) + "% ≥ ρmin=" + (r.rhoAllMin * 100).toFixed(2) + "%）");
      }
      L.push("- 箍筋实配：**" + r.stirrup.text + "**");
      (r.zones || []).forEach(function (z) {
        L.push("");
        L.push("### " + z.name + " " + z.rangeText);
        L.push("- 控制组合：" + z.forces.ctrl.comboName + "（x=" + z.forces.ctrl.x.toFixed(2) + "m），Nd=" + z.Nd.toFixed(2) + " kN，Mx=" + z.Mx.toFixed(2) + " kN·m，My=" + z.My.toFixed(2) + " kN·m");
        L.push("- 轴压比 μN = " + z.muN.toFixed(3) + " ≤ " + z.muLim.toFixed(2) + (z.axialOk ? " ✔" : " ✘"));
        L.push("- 二阶效应：l0=" + z.l0.toFixed(0) + " mm，l0/h=" + z.slendX.toFixed(2) + "，ηns=" + z.etaNsX.toFixed(3) + "，放大弯矩 Mx*=" + z.MxAmp.toFixed(2) + " kN·m");
        L.push("- 双向纤维截面 PMM 利用比：ηPMM = " + z.etaPMM.toFixed(3) + (z.pmmOk ? " ✔ 通过" : " ✘ 超限"));
        L.push("- 斜截面受剪：Vx=" + z.shear.Vx.toFixed(2) + " kN ≤ Vu=" + z.shear.Vu.toFixed(2) + " kN（ηV=" + z.shear.etaBiShear.toFixed(3) + "）" + (z.shear.ok ? " ✔" : " ✘"));
      });
      L.push("");
      L.push("### 结论：" + (r.ok ? "**安全通过**" : "**不满足要求**"));
      return L.join("\n");
    }

    // 混凝土梁
    L.push("- 环境类别：" + (r.env ? r.env.label : "一类") + "（c=" + (r.geom ? r.geom.c : 20) + " mm，[w]=" + Number(r.crackAllow != null ? r.crackAllow : (r.env && r.env.wLim) || 0.30).toFixed(2) + " mm）");
    L.push("- YJK 三段理论配筋：上部 **" + r.yjkTop + "** cm²，下部 **" + r.yjkBot + "** cm²，箍筋 **" + r.yjkG + "** cm²/100mm");
    (r.zones || []).forEach(function (z, idx) {
      L.push("");
      L.push("### " + (idx + 1) + ". " + z.name + " " + z.rangeText + "（采样 " + z.sampleCount + " 点包络）");
      L.push("- 上部受拉：Md-=" + z.top.Md.toFixed(2) + " kN·m（x=" + z.forces.top.x.toFixed(2) + "m，" + z.forces.top.comboName + "），αs=" + z.top.alphaS.toFixed(4) + "，x=" + z.top.x.toFixed(1) + " mm，As需求=" + z.top.asNeed.toFixed(0) + " mm²，实配 **" + z.top.bar.text + "**（" + z.top.bar.area.toFixed(0) + " mm²），反算 Mu=" + z.top.Mu.toFixed(2) + " kN·m（η=" + z.top.etaM.toFixed(3) + "）" + (z.top.ok ? " ✔" : " ✘"));
      L.push("- 下部受拉：Md+=" + z.bot.Md.toFixed(2) + " kN·m（x=" + z.forces.bot.x.toFixed(2) + "m，" + z.forces.bot.comboName + "），αs=" + z.bot.alphaS.toFixed(4) + "，x=" + z.bot.x.toFixed(1) + " mm，As需求=" + z.bot.asNeed.toFixed(0) + " mm²，实配 **" + z.bot.bar.text + "**（" + z.bot.bar.area.toFixed(0) + " mm²），反算 Mu=" + z.bot.Mu.toFixed(2) + " kN·m（η=" + z.bot.etaM.toFixed(3) + "）" + (z.bot.ok ? " ✔" : " ✘"));
      L.push("- 斜截面受剪：Vd=" + z.shear.Vd.toFixed(2) + " kN（x=" + z.forces.shear.x.toFixed(2) + "m，" + z.forces.shear.comboName + "），Vc=" + z.shear.Vc.toFixed(2) + " kN，实配 **" + z.shear.stir.text + "**，Vu=" + z.shear.Vu.toFixed(2) + " kN（ηV=" + z.shear.etaV.toFixed(3) + "）" + (z.shear.ok ? " ✔" : " ✘"));
      L.push("- 裂缝宽度：wmax=" + z.crack.wmax.toFixed(3) + " mm ≤ [w]=" + z.crack.wLim.toFixed(2) + " mm" + (z.crack.ok ? " ✔" : " ✘"));
    });
    L.push("");
    L.push("### 4. 整梁挠度验算（GB 50010 §7.2）");
    L.push("- f = " + r.defl.toFixed(2) + " mm ≤ [f] = L/" + (r.deflDetail ? r.deflDetail.limDen : 250) + " = " + r.deflAllow.toFixed(2) + " mm" + (r.deflOk ? " ✔" : " ✘"));
    L.push("");
    L.push("### 5. 结论：" + (r.ok ? "**安全通过**" : "**不满足要求**"));
    return L.join("\n");
  }

  function mdSlabCalcBook(sl, r) {
    if (!r) { return "## 楼板计算书\n\n尚未完成设计。"; }
    var L = [];
    var lbl = (sl && sl.label) || (r.aid != null ? ("S" + r.aid) : "楼板");
    var modeMap = { femShell: "弹性壳板（有限元）", twoWay: "双向板（Marcus 弹性系数法）", oneWayX: "X向单向板", oneWayY: "Y向单向板" };
    L.push("## 楼板 " + lbl + " 结构设计详细计算书");
    L.push("");
    L.push("- 计算模式：**" + (modeMap[r.loadMode] || "双向板") + "**");
    L.push("- 规范：**" + (r.codeConc || "GB50010-2020") + "**");
    L.push("- 几何尺寸：lx = " + Number(r.lx).toFixed(2) + " m，ly = " + Number(r.ly).toFixed(2) + " m，板厚 h = " + Math.round((r.t || 0.12) * 1000) + " mm");
    L.push("- 材料：混凝土 **" + r.mat + "**（fc=" + r.cc.fc + " MPa, ft=" + r.cc.ft + " MPa），钢筋 **" + (r.grade || "HRB400") + "**（fy=" + r.rb.fy + " MPa）");
    if (r.loadDetail) {
      L.push("- 荷载组合：恒载 D=" + r.loadDetail.gD.toFixed(2) + " kN/m²，活载 L=" + r.loadDetail.gL.toFixed(2) + " kN/m² → 基本组合 q=" + r.loadDetail.qUls.toFixed(2) + " kN/m²（" + r.loadDetail.ulsCtrl + "）");
    }
    L.push("");
    L.push("### 控制截面受弯配筋与承载力复核（按 b=1000mm 板带）");
    (r.sections || []).forEach(function (sec) {
      L.push("- **" + sec.name + "**：Md=" + sec.Md.toFixed(2) + " kN·m/m，h0=" + sec.h0.toFixed(0) + " mm，αs=" + sec.alphaS.toFixed(4) + "，x=" + sec.x.toFixed(1) + " mm，As需求=" + sec.asNeed.toFixed(0) + " mm²/m，实配 **" + sec.spec.text + "**（As=" + sec.asReal.toFixed(0) + " mm²/m），反算 Mu=" + sec.Mu.toFixed(2) + " kN·m/m（η=" + sec.etaM.toFixed(3) + "）" + (sec.ok ? " ✔" : " ✘"));
    });
    if (r.crackDetail) {
      L.push("- 裂缝验算（GB 50010 §7.1.2）：wmax=" + r.crackDetail.wmax.toFixed(3) + " mm ≤ [w]=" + r.crackDetail.wLim.toFixed(2) + " mm" + (r.crackDetail.ok ? " ✔" : " ✘"));
    }
    if (r.deflDetail) {
      L.push("- 挠度验算（GB 50010 §7.2）：f=" + r.deflDetail.val.toFixed(2) + " mm ≤ [f]=l0/" + r.deflDetail.limDen + "=" + r.deflDetail.lim.toFixed(2) + " mm；跨厚比 l/h=" + r.deflDetail.spanThickRatio.toFixed(1) + "/" + r.deflDetail.spanThickLim + (r.deflDetail.ok ? " ✔" : " ✘"));
    }
    if (r.punchDetail) {
      L.push("- 冲切验算（GB 50010 §6.5.1）：Fl=" + r.punchDetail.Fl.toFixed(1) + " kN ≤ Fcap=" + r.punchDetail.FpunchCap.toFixed(1) + " kN（η=" + r.punchDetail.punchRatio.toFixed(3) + "）" + (r.punchDetail.ok ? " ✔" : " ✘"));
    }
    L.push("");
    L.push("### 结论：" + (r.ok ? "**满足规范要求**" : "**存在不满足项**"));
    return L.join("\n");
  }

  function mdSummary(design) {
    var L = [];
    L.push("## 全楼设计汇总");
    L.push("");
    L.push("- 规范：混凝土 " + design.codeConc + "；钢结构 " + design.codeSteel);
    L.push("- 杆件总数 " + design.total + "，不满足 " + design.unsafe + " 根");
    L.push("- 最大层间位移角 1/" + (design.maxDrift > 0 ? Math.round(1 / design.maxDrift) : "∞") + "（限值 1/550）");
    L.push("- 顶点位移 " + Number(design.topDisp).toFixed(2) + " mm，顶点位移角 " + design.topRatio.toExponential(2));
    L.push("- 混凝土用量 " + design.concVol.toFixed(2) + " m³");
    L.push("- 钢筋用量约 " + (design.rebarWt / 1000).toFixed(2) + " t");
    L.push("- 钢材用量约 " + (design.steelWt / 1000).toFixed(2) + " t");
    return L.join("\n");
  }

  var api = {
    CONC: CONC, REBAR: REBAR, ENV_INFO: ENV_INFO, SEISMIC_COL: SEISMIC_COL,
    BEAM_DIAS: BEAM_DIAS, COL_DIAS: COL_DIAS, STIR_DIAS: STIR_DIAS, STIR_GAPS: STIR_GAPS,
    isConcrete: isConcrete, isSteel: isSteel, concOf: concOf, steelF: steelF, rebarOf: rebarOf,
    classifyMember: classifyMember,
    solveMuNonSway: solveMuNonSway,
    solveMuSway: solveMuSway,
    computeSteelFrameEffectiveLength: computeSteelFrameEffectiveLength,
    computeConcreteColumnEffectiveLength: computeConcreteColumnEffectiveLength,
    filterBarDias: filterBarDias,
    layoutBeamBars: layoutBeamBars,
    pickBeamBars: pickBeamBars,
    makeBeamBarSpec: makeBeamBarSpec,
    makeMixedBeamBarSpec: makeMixedBeamBarSpec,
    parsePingfaBarExpr: parsePingfaBarExpr,
    pickMatchedBeamBars: pickMatchedBeamBars,
    calcAnchorageLengths: calcAnchorageLengths,
    calcMaxBarDiaForColumn: calcMaxBarDiaForColumn,
    calcBeamWaistRebar: calcBeamWaistRebar,
    buildBeamPingfa: buildBeamPingfa,
    coordinateBeamChainPingfa: coordinateBeamChainPingfa,
    mergeBeamChainEntries: mergeBeamChainEntries,
    coordinateAllBeamChainsPingfa: coordinateAllBeamChainsPingfa,
    makeStirrupSpec: makeStirrupSpec,
    designMember: designMember,
    designBeamTorsion: designBeamTorsion,
    designWall: designWall,
    designSlab: designSlab,
    designClassicSlab: designClassicSlab,
    makeSlabMeshSpec: makeSlabMeshSpec,
    designAllAreas: designAllAreas,
    checkAllJointCores: checkAllJointCores,
    applySeismicAdjustmentsToProfile: applySeismicAdjustmentsToProfile,
    applyNodalSCWB: applyNodalSCWB,
    calcBeamEffectiveFlange: calcBeamEffectiveFlange,
    getSupportingColumnDepthMm: getSupportingColumnDepthMm,
    buildColumnSchedule: buildColumnSchedule,
    renderColumnThumbSVG: renderColumnThumbSVG,
    renderColumnScheduleHTML: renderColumnScheduleHTML,
    runDesign: runDesign,
    mdCalcBook: mdCalcBook,
    mdSlabCalcBook: mdSlabCalcBook,
    mdSummary: mdSummary,
    ctrlForces: ctrlForces,
    storyDrift: storyDrift,
    CODES_CONC: ["GB50010-2010", "GB50010-2020"],
    CODES_STEEL: ["GB50017-2003", "GB50017-2017", "GB51022-2015"]
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameDesign = api;
})(typeof window !== "undefined" ? window : globalThis);
