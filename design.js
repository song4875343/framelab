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
  function seismicOf(sid) { return SEISMIC_COL[sid] || SEISMIC_COL.none; }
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

  // 计算梁钢筋排布（最多 3 排、最多 50 根，始终外排优先排满 r0>=r1>=r2，自动校验 GB50010 §9.2.1 最紧排净距）
  function layoutBeamBars(n, d, b, c, dStir, isTop) {
    n = clamp(Math.round(n || 2), 2, 50);
    d = Math.max(8, Math.round(d || 16));
    var snMin = isTop ? Math.max(30, 1.5 * d) : Math.max(25, d);
    var avail = Math.max(40, b - 2 * c - 2 * dStir);
    var maxPerRow = Math.max(2, Math.floor((avail + snMin) / (d + snMin)));
    var rows;
    if (n <= maxPerRow) {
      rows = [n];
    } else if (n <= 2 * maxPerRow) {
      rows = [maxPerRow, n - maxPerRow];
    } else if (n <= 3 * maxPerRow) {
      rows = [maxPerRow, maxPerRow, n - 2 * maxPerRow];
    } else {
      // 超 3 排上限时仍按外排优先排满（r0 >= r1 >= r2），绝不出现外排少内排多
      var base3 = Math.floor(n / 3), rem3 = n % 3;
      rows = [base3 + (rem3 > 0 ? 1 : 0), base3 + (rem3 > 1 ? 1 : 0), base3];
    }
    var n1 = rows[0], n2 = rows[1] || 0, n3 = rows[2] || 0;
    var maxInRow = Math.max(n1, n2, n3);
    var snActual = maxInRow > 1 ? (avail - maxInRow * d) / (maxInRow - 1) : avail;
    var rowGap = Math.max(25, d);
    var y1 = c + dStir + d / 2;
    var y2 = y1 + d + rowGap;
    var y3 = y2 + d + rowGap;
    var asDist = (n1 * y1 + n2 * y2 + n3 * y3) / Math.max(1, n1 + n2 + n3);
    var spacingOk = (snActual >= snMin - 1e-6) && (maxInRow <= maxPerRow);
    return {
      n: n, d: d, rows: rows, rowCount: rows.length, maxPerRow: maxPerRow,
      sn: snActual, snMin: snMin, asDist: asDist,
      spacingOk: spacingOk,
      rowText: rows.join("/")
    };
  }

  function makeBeamBarSpec(n, d, tag, b, c, dStir, isTop) {
    var lay = layoutBeamBars(n, d, b, c, dStir, isTop);
    var area = Math.PI * lay.d * lay.d / 4 * lay.n;
    var text = lay.n + tag + lay.d + (lay.rowCount > 1 ? (" " + lay.rowText) : "");
    return Object.assign(lay, {
      area: area, tag: tag, text: text, shortText: lay.n + tag + lay.d
    });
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
          }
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

  function makeStirrupSpec(legs, d, s, tag) {
    legs = Math.max(2, Math.round(legs || 2));
    d = Math.max(6, Math.round(d || 8));
    s = Math.max(50, Math.round(s || 150));
    var a1 = Math.PI * d * d / 4;
    var asv = legs * a1;
    var asv_s = asv / s; // mm²/mm
    var sTag = (d >= 10 && tag === "C") ? "C" : "A";
    return {
      legs: legs, d: d, s: s, g: s, a1: a1, asv: asv, v: asv_s, asv_s: asv_s,
      tag: sTag, text: sTag + d + "@" + s + "(" + legs + ")"
    };
  }

  // 按梁宽自适应多肢箍选筋（b<350: 2/4肢; 350~450: 4/2/6肢; 450~650: 4/6/2肢; >=650: 6/8/4肢），优先常规间距再加密至 80mm
  function pickStirrupSmart(asvNeed, b, isEndZone, tag) {
    var legOpts = b >= 650 ? [6, 8, 4, 2]
      : (b >= 450 ? [4, 6, 2]
      : (b >= 350 ? [4, 2, 6] : [2, 4]));
    var stdGaps = isEndZone ? [100, 120, 150, 200] : [200, 150, 120, 100];
    // 阶梯优选：1) 常用直径 [8,10,12] + 常规间距（按梁宽多肢箍优先） -> 2) 直径14 + 常规间距 -> 3) 加密至 @80
    var tiers = [
      { dias: [8, 10, 12], gaps: stdGaps },
      { dias: [14], gaps: stdGaps },
      { dias: [10, 12, 14], gaps: [80] }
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

    var asp = (flexCtx.aspOverride && flexCtx.aspOverride > 15) ? flexCtx.aspOverride : Math.max(25, c + dStir + 10);
    var M_Nmm = Math.max(0, Md_kNm) * 1e6;

    function solveFlexAt(h0Val) {
      var aS = M_Nmm / Math.max(a1 * fc * b * h0Val * h0Val, 1e-9);
      var dbl = false, xiV = 0, xV = 0, asC = 0, asCompR = 0, m1k = 0, m2k = 0;
      if (M_Nmm <= 1e-3) {
        xiV = 0; xV = 0; asC = 0;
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
        asNeed: need, minControlled: minCtrl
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
      // 反算 Mu 将在上下两面都选好筋后进行（这样双筋时能准确计入另一侧实配受压筋与真实重心 as'！）
      Mu: 0, xReal: 0, xRaw: 0, xLim: xiLim * h0, etaM: 0, ok: true
    };
  }

  // 反算实配受弯承载力 Mu（计入实际受压筋面积 asCompReal 与真实受压筋重心 aspReal，并验算抗震受压区高度及 2.5% 最大配筋率）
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
    // 尝试计入受压筋
    var xRaw = (fy * As - fyp * asCompReal) / Math.max(a1fc * b, 1e-9);
    var xReal, Mu_Nmm, shallowCompMode = false;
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
    var deq = bar.d / Math.max(rb.nu || 1.0, 0.7);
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
    var seismic = geom.seismic || SEISMIC_COL.none;
    var diaOpts = { minBarDia: geom.minBarDia, maxBarDia: geom.maxBarDia };
    var flexBase = { seismic: seismic, isEndZone: !!isEndZone, beamMaxRho: geom.beamMaxRho };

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

    // 斜截面受剪（GB 50010 §6.3.1 & §6.3.4）
    var h0v, Vd, hwRatio, secCoef, Vlim, secShearOk, Vc, fyv, asvTor, asvCalc, rhoSvMin, asvMin, asvNeed, stir;
    function solveShear() {
      h0v = Math.min(top.h0, bot.h0);
      Vd = Math.abs(zInput.shear.Vd || 0);
      hwRatio = h0v / Math.max(b, 1);
      secCoef = hwRatio <= 4 ? 0.25 : (hwRatio >= 6 ? 0.20 : (0.25 - 0.05 * (hwRatio - 4) / 2));
      Vlim = secCoef * cc.bc * cc.fc * b * h0v / 1000; // kN
      secShearOk = Vd <= Vlim + 1e-6;
      Vc = 0.7 * cc.ft * b * h0v / 1000; // kN
      fyv = Math.min(rb.fy, 360); // 箍筋设计强度（HRB400 取 360，HPB300 取 270）
      if (dStir <= 8 && !overrideZone) { fyv = 270; } // 默认 A8 用 HPB300
      asvTor = (geom.torsionAst1_s && geom.torsionAst1_s > 0) ? (2 * geom.torsionAst1_s) : 0; // GB 50010 §6.4.4 受扭外圈双肢箍需求
      asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0; // mm²/mm
      rhoSvMin = 0.24 * cc.ft / fyv;
      asvMin = rhoSvMin * b; // mm²/mm
      asvNeed = Math.max(asvCalc + asvTor, asvMin);

      if (overrideZone && overrideZone.stirD > 0 && overrideZone.stirS > 0) {
        stir = makeStirrupSpec(overrideZone.stirLegs || 2, overrideZone.stirD, overrideZone.stirS, rb.tag);
        fyv = (stir.d <= 8 && stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
        asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0;
        rhoSvMin = 0.24 * cc.ft / fyv;
        asvMin = rhoSvMin * b;
        asvNeed = Math.max(asvCalc + asvTor, asvMin);
      } else {
        stir = pickStirrupSmart(asvNeed, b, isEndZone, rb.tag);
        fyv = (stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
        // 同步按实选箍筋强度重核 asvCalc/asvMin
        asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0;
        rhoSvMin = 0.24 * cc.ft / fyv;
        asvMin = rhoSvMin * b;
        asvNeed = Math.max(asvCalc + asvTor, asvMin);
        if (stir.asv_s + 1e-9 < asvNeed) {
          stir = pickStirrupSmart(asvNeed, b, isEndZone, rb.tag);
          fyv = (stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
          asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0;
          rhoSvMin = 0.24 * cc.ft / fyv;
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

    // 轴压比（取最大轴压组合）
    var muN = NmaxComp * 1000 / Math.max(cc.fc * b * h, 1e-9);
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

  // 自动选择柱四边纵筋笼：满足最小配筋率、净距要求，且三区段 PMM 全部通过
  function autoPickColCage(zonesInput, geom, L_m, cc, rb, codeConc, seismicInfo, l0Factor) {
    var pmmEng = getPMMEngine();
    var strict = (codeConc === "GB50010-2020");
    var rhoAllMin = seismicInfo.rhoAllMin * (strict ? 1.05 : 1.0);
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
        var effLen = (kind === "col")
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
            tbRes = steelEng.calcSteel(Object.assign({
              code: codeSteel, grade: gradeS,
              L: L, l0x: L, l0y: l0yBeam, lamLim: lamLimSB,
              N: NdBeam, Mx: Mabs, My: 0, Vy: Vabs, Vx: 0,
              directAnalysis: (opts.inPlaneMethod === "direct_elastic"),
              hasLateralSupport: (ov.hasLateralSupport === true || (mObj && mObj.hasLateralSupport === true))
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
      // 钢梁计算长度：面内按跨长 l0x=L（μx=1）；面外取受压翼缘侧撑间距包络 l0y（隅撑/系杆间距）
      var l0yEffB = zonesS.reduce(function (mx, z) { return Math.max(mx, isFinite(z.l0y) ? z.l0y : 0); }, 0);
      if (!(l0yEffB > 0)) { l0yEffB = L; }
      l0yEffB = Math.min(L, Math.max(0.1, l0yEffB));
      var effLenB = {
        material: "steel", memberKind: kind, swayMode: "beam",
        muX: 1.0, l0x: L, muY: l0yEffB / Math.max(L, 1e-6), l0y: l0yEffB,
        note: "钢梁面内计算长度取跨长 l0x=L（μx=1.00）；面外取受压翼缘侧撑间距包络 l0y"
      };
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
        asCalc: 0, asMin: 0, asTheory: 0, asReal: null,
        defl: 0, deflAllow: L / 250 * 1000, crack: 0, crackAllow: 0.3,
        ok: okS, margin: 1 - worst.ratio,
        note: "钢梁强=" + etaStrB.toFixed(2) + " 稳=" + etaStabInB.toFixed(2) + "/" + etaStabOutB.toFixed(2) + "（三区段包络 " + yjkEta(ratios3) + "）" + matAutoSteelNote
      };
    }

    /* ========== B. 混凝土几何准备 ========== */
    var cc = concOf(matLabel, matObj);
    var wh2 = rectWH(sec) || { b: 0.3, h: 0.5 };
    var b = (wh2.b || 0.3) * 1000;
    var h = (wh2.h || 0.5) * 1000;
    if (wh2.circle) { b = (sec.d || 0.4) * 1000 * 0.8; h = (sec.d || 0.4) * 1000; }
    var cCov = (ov.cover != null && ov.cover >= 15) ? ov.cover : (kind === "beam" ? env.cBeam : env.cCol);
    var geom = { b: b, h: h, c: cCov, circle: !!wh2.circle, minBarDia: opts.minBarDia, maxBarDia: opts.maxBarDia, slsControlRebar: opts.slsControlRebar !== false, beamMaxRho: (opts.beamMaxRho > 0 ? Number(opts.beamMaxRho) / 100 : 0.025), seismic: seismic };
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
      if (pmmEng && ov.colCage && ov.colCage.cornerDia > 0) {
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
      var asMinAll = rhoAllMin * b * h;
      var rhoAllActual = cage.asTotal / (b * h);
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

    var beamZonesIn = extractBeamZones(profile, L, S3raw);
    var zonesB = beamZonesIn.map(function (zi, idx) {
      var ovZ = (ov.zones && ov.zones[zi.key]) ? ov.zones[zi.key] : null;
      return designBeamZone(zi, geom, cc, rb, codeConc, env, idx !== 1, ovZ);
    });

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

    return {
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
      overrides: ov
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
    "1":    { etaC: 1.7, etaC0: 1.7,  etaVb: 1.3, etaVc: 1.5, weakAmp: 1.25, wallMuLim: 0.40, wallYbzLim: 0.10 },
    "2":    { etaC: 1.5, etaC0: 1.5,  etaVb: 1.2, etaVc: 1.3, weakAmp: 1.15, wallMuLim: 0.50, wallYbzLim: 0.20 },
    "3":    { etaC: 1.3, etaC0: 1.3,  etaVb: 1.1, etaVc: 1.2, weakAmp: 1.15, wallMuLim: 0.60, wallYbzLim: 0.30 },
    "4":    { etaC: 1.2, etaC0: 1.15, etaVb: 1.0, etaVc: 1.1, weakAmp: 1.15, wallMuLim: 0.60, wallYbzLim: 0.30 },
    "none": { etaC: 1.0, etaC0: 1.0,  etaVb: 1.0, etaVc: 1.0, weakAmp: 1.00, wallMuLim: 0.60, wallYbzLim: 0.30 }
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
    var mxMax = 0, myMax = 0, mxyMax = 0, vxMax = 0, vyMax = 0;
    var mxRawMax = 0, myRawMax = 0;
    var mxPos = 0, myPos = 0, mxNegL = 0, mxNegR = 0, myNegB = 0, myNegT = 0;
    elems.forEach(function (ae) {
      var mxy = Math.abs(ae.s.mxy || 0);
      var mxv = ae.s.mx || 0, myv = ae.s.my || 0;
      mxRawMax = Math.max(mxRawMax, Math.abs(mxv));
      myRawMax = Math.max(myRawMax, Math.abs(myv));
      mxyMax = Math.max(mxyMax, mxy);
      var mxAbs = Math.abs(mxv) + mxy, myAbs = Math.abs(myv) + mxy;
      mxMax = Math.max(mxMax, mxAbs);
      myMax = Math.max(myMax, myAbs);
      vxMax = Math.max(vxMax, Math.abs(ae.s.vx || 0));
      vyMax = Math.max(vyMax, Math.abs(ae.s.vy || 0));

      var ex = (ae.cx != null) ? ae.cx : ((ae.x != null) ? ae.x : cx);
      var ey = (ae.cy != null) ? ae.cy : ((ae.y != null) ? ae.y : cy);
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
    });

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
        mxRawMax: mxRawMax, myRawMax: myRawMax, mxyMax: mxyMax,
        mxMax: mxMax, myMax: myMax, vxMax: vxMax, vyMax: vyMax
      },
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
          nodesMap: nodesMap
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
    // 选配受扭腰筋（沿梁两侧对称布置 N 开头）
    var nWaist = Math.max(2, Math.ceil(Astl / (2 * 154)) * 2); // Φ14 起步，偶数对称
    var dWaist = Astl > 1600 ? 16 : 14;
    if (dWaist === 16) { nWaist = Math.max(4, Math.ceil(Astl / (2 * 201)) * 2); }
    var waistText = "N" + nWaist + "Φ" + dWaist;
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
    var v02qSummary = { enabled: !!args.v02qAdj, appliedCount: 0, maxAmp: 1.0, byStory: [] };
    var v02qStoryAmp = {};
    if (args.v02qAdj && storyZs.length >= 2) {
      var hasWallAreas = (model.areas || []).some(function (a) { return a && (a.role === "wall" || a.isWall); });
      if (hasWallAreas || args.structSys === "frame_wall" || args.structSys === "frame_core") {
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
          var v0 = vf * (1 + wallShareEst);
          if (vf > 1e-6 && v0 > 1e-6 && vf < 0.2 * v0) {
            var target = Math.min(0.2 * v0, 1.5 * Math.max(vf, maxVfAll));
            var amp = Math.max(1.0, Math.min(2.0, target / vf));
            v02qStoryAmp[k] = amp;
            if (amp > 1.01) {
              v02qSummary.appliedCount++;
              if (amp > v02qSummary.maxAmp) { v02qSummary.maxAmp = amp; }
            }
            v02qSummary.byStory.push({ story: +k, vf: vf, v0: v0, ratio: vf / v0, amp: amp });
          }
        });
      }
    }
    var effLenEngAll = getEffLenEngine();
    var effLenCtxAll = (effLenEngAll && model) ? effLenEngAll.buildTopologyContext(model, nodesMap, args.memMat, args.memSec, args.memReleases, args.memEcc) : null;
    var rawInPlaneMethod = args.inPlaneMethod || "gb51022_a08";
    var inPlaneMethodAll = (effLenEngAll && effLenEngAll.normalizeInPlaneMethod)
      ? effLenEngAll.normalizeInPlaneMethod(rawInPlaneMethod)
      : rawInPlaneMethod;
    var outPlaneMethodAll = args.outPlaneMethod || "brace_spacing";

    // 若为二阶弹性法 (§5.4) 或直接分析法 4A (§5.5 DAM-E)，交由独立模块 second_order.js 编排：
    // 分层施加假想水平力 H_ni + 按组合用应力刚化/柔化矩阵 K+K_g(N) 迭代求解（含 ±X 双向包络），杜绝线性叠加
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
        var baseCtxSo = {
          model: model, memMat: args.memMat, memSec: args.memSec,
          memReleases: args.memReleases || {},
          memMods: args.memMods || {},
          areaMat: args.areaMat, areaSec: args.areaSec,
          NSUB: (args.NSUB != null ? args.NSUB : 1),
          soilM: args.soilM || 0
        };
        var soOpts = {
          mode: inPlaneMethodAll,
          eiFactor: args.damEiFactor,
          eaFactor: args.damEaFactor,
          useTauB: !!args.damUseTauB,
          theta0: args.damTheta0,
          notionalDir: args.damNotionalDir,
          notionalDirs: args.damNotionalDirs,
          singleDir: !!args.damSingleDir,
          bidirectional3D: args.damBidirectional3D,
          nsubMin: args.damNsubMin,
          pDeltaMaxIter: args.pDeltaMaxIter,
          pDeltaTol: args.pDeltaTol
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
    if ((inPlaneMethodAll === "gb51022_a08" || inPlaneMethodAll === "gb51022_a" || inPlaneMethodAll === "buckling") && effLenEngAll && model) {
      axialMapAll = collectGoverningCompression();
      if (inPlaneMethodAll === "gb51022_a08" && effLenEngAll.solveGB51022A08EffectiveLengths) {
        a08ResAll = effLenEngAll.solveGB51022A08EffectiveLengths(model, args.memMat, args.memSec, args.memReleases || {}, axialMapAll, {});
      } else if (inPlaneMethodAll === "buckling" && effLenEngAll.solve2DBucklingEffectiveLengths) {
        bucklingResAll = effLenEngAll.solve2DBucklingEffectiveLengths(model, args.memMat, args.memSec, args.memReleases || {}, axialMapAll, {});
      }
    }
    var onProgress = (typeof args.onProgress === "function") ? args.onProgress : null;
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
        member: m, model: model, nodesMap: nodesMap, memMat: args.memMat, memSec: args.memSec, effLenCtx: effLenCtxAll,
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
        seismicId: effSeismic,
        steelSwayMode: args.steelSwayMode || "sway",
        inPlaneMethod: inPlaneMethodAll,
        outPlaneMethod: outPlaneMethodAll,
        a08Res: a08ResAll,
        bucklingRes: bucklingResAll,
        axialMap: axialMapAll,
        memReleases: args.memReleases || null,
        secondOrderMeta: secondOrderMetaAll,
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
      // 3) 标准化平面配筋简图直读摘要 planInfo（供 rebar_plan.js 双模式复用）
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
          var tb3 = (rr.topBars3 || []).map(function (x) { return (x && (x.shortText || x.text)) || ""; });
          var bb3 = (rr.botBars3 || []).map(function (x) { return (x && (x.shortText || x.text)) || ""; });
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
          rr.planInfo = {
            kind: rr.isCouplingBeam ? "coupling" : "beam",
            isCoupling: !!rr.isCouplingBeam,
            asTop3Cm2: t3, asBot3Cm2: b3,
            topBars3: tb3, botBars3: bb3,
            gText: rr.yjkG || "",
            stirrupText: (rr.stirrup && rr.stirrup.text) || "",
            torsionCm2: (rr.torsion && !rr.torsion.isMinor) ? +(rr.torsion.Astl / 100).toFixed(1) : 0,
            waistText: (rr.torsion && !rr.torsion.isMinor) ? (rr.torsion.waistText || "") : "",
            couplingRatio: rr.couplingInfo ? rr.couplingInfo.vRatio : 0,
            couplingDiag: (rr.couplingInfo && rr.couplingInfo.needDiagRebar) ? rr.couplingInfo.diagText : "",
            defl: rr.defl || 0, deflAllow: rr.deflAllow || 0,
            crack: rr.crack || 0, crackAllow: rr.crackAllow || 0,
            maxEta: maxEta, failTags: failTags
          };
        }
      })(r);
      members[m.id] = r;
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
    var jointRes = checkAllJointCores(model, nodesMap, members, args);
    var H = 0;
    (model.nodes || []).forEach(function (n) { var vv = (n && isFinite(n.z)) ? n.z : (n.y || 0); H = Math.max(H, vv); });
    var topRatio = H > 0 ? Math.abs(topDisp) / 1000 / H : 0;
    return {
      members: members, unsafe: unsafe, total: (model.members || []).length,
      areas: areaRes.areas, areaSummary: areaRes.summary,
      joints: jointRes.joints, jointSummary: jointRes.summary,
      stories: sd.stories, maxDrift: sd.maxRatio,
      topDisp: topDisp, topRatio: topRatio, height: H,
      concVol: concVol, rebarWt: rebarWt, steelWt: steelWt,
      codeConc: codeConc, codeSteel: codeSteel,
      inPlaneMethod: inPlaneMethodAll,
      a08Summary: a08ResAll ? { ok: a08ResAll.ok, applicable: a08ResAll.applicable, Klat: a08ResAll.Klat, Qall: a08ResAll.Qall, lambdaK: a08ResAll.lambdaK, rockerCount: a08ResAll.rockerCount, note: a08ResAll.note } : null,
      bucklingSummary: bucklingResAll ? { ok: bucklingResAll.ok, lambdaCr: bucklingResAll.lambdaCr, note: bucklingResAll.note } : null,
      secondOrder: secondOrderMetaAll,
      v02qSummary: v02qSummary,
      combos: args.combos || null,
      envId: args.envId || "1", seismicId: args.seismicId || "none"
    };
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
