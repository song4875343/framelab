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
    C60: { fcu: 60, fck: 38.5, fc: 27.5, ftk: 2.85, ft: 2.04, Ec: 36000, a1: 0.98, b1: 0.78, bc: 0.93 }
  };

  var REBAR = {
    HPB300: { name: "HPB300", fyk: 300, fy: 270, fyp: 270, Es: 210000, tag: "A", nu: 0.7 },
    HRB400: { name: "HRB400", fyk: 400, fy: 360, fyp: 360, Es: 200000, tag: "C", nu: 1.0 },
    HRB500: { name: "HRB500", fyk: 500, fy: 435, fyp: 410, Es: 200000, tag: "B", nu: 1.0 }
  };

  var ENV_INFO = {
    "1":  { id: "1",  label: "一类（室内正常）", cBeam: 20, cCol: 20, wLim: 0.30 },
    "2a": { id: "2a", label: "二a类（潮湿/露天）", cBeam: 25, cCol: 25, wLim: 0.20 },
    "2b": { id: "2b", label: "二b类（干湿交替）", cBeam: 35, cCol: 35, wLim: 0.20 },
    "3a": { id: "3a", label: "三a类（氯盐/近海）", cBeam: 40, cCol: 40, wLim: 0.20 }
  };

  var SEISMIC_COL = {
    none: { id: "none", label: "非抗震",   muLim: 1.00, rhoAllMin: 0.006, rhoSideMin: 0.002 },
    g4:   { id: "g4",   label: "四级抗震", muLim: 0.90, rhoAllMin: 0.006, rhoSideMin: 0.002 },
    g3:   { id: "g3",   label: "三级抗震", muLim: 0.85, rhoAllMin: 0.007, rhoSideMin: 0.002 },
    g2:   { id: "g2",   label: "二级抗震", muLim: 0.75, rhoAllMin: 0.008, rhoSideMin: 0.002 },
    g1:   { id: "g1",   label: "一级抗震", muLim: 0.65, rhoAllMin: 0.009, rhoSideMin: 0.002 }
  };

  var STEEL_F = {
    "GB50017-2003": { Q235: 215, Q345: 315, Q355: 315, Q390: 350 },
    "GB50017-2017": { Q235: 215, Q345: 310, Q355: 305, Q390: 350 }
  };

  var BEAM_DIAS = [12, 14, 16, 18, 20, 22, 25, 28, 32];
  var COL_DIAS  = [14, 16, 18, 20, 22, 25, 28, 32];
  var STIR_DIAS = [6, 8, 10, 12];
  var STIR_GAPS = [100, 120, 150, 200];

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isConcrete(matLabel) { return !!matLabel && /^C\d/i.test(String(matLabel).trim()); }
  function isSteel(matLabel) { return !!matLabel && /^Q\d/i.test(String(matLabel).trim()); }
  function concOf(label) {
    var k = String(label || "C30").toUpperCase().replace(/[^A-Z0-9]/g, "");
    var m = k.match(/C\d+/);
    return CONC[m ? m[0] : k] || CONC.C30;
  }
  function rebarOf(grade) { return REBAR[grade] || REBAR.HRB400; }
  function envOf(envId) { return ENV_INFO[envId] || ENV_INFO["1"]; }
  function seismicOf(sid) { return SEISMIC_COL[sid] || SEISMIC_COL.none; }
  function steelF(matLabel, codeSteel) {
    var tab = STEEL_F[codeSteel] || STEEL_F["GB50017-2017"];
    var k = String(matLabel || "Q235").toUpperCase();
    if (k.indexOf("390") >= 0) { return tab.Q390; }
    if (k.indexOf("355") >= 0) { return tab.Q355; }
    if (k.indexOf("345") >= 0) { return tab.Q345; }
    return tab.Q235;
  }
  function cm2(mm2) { return mm2 / 100; }
  function f1(v) { return (Math.round(v * 10) / 10).toFixed(1); }
  function yjk3(arr) { return arr.map(function (v) { return f1(cm2(v)); }).join("-"); }
  function yjkG(enc, non) { return "G" + f1(enc * 10) + "-" + f1(non * 10); }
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
    return null;
  }
  function sectionA(sec) {
    if (!sec) { return 0; }
    if (sec.type === "rect") { return sec.b * sec.h; }
    if (sec.type === "circle") { return Math.PI * sec.d * sec.d / 4; }
    if (sec.type === "I") { return 2 * sec.b * sec.tf + (sec.h - 2 * sec.tf) * sec.tw; }
    return 0;
  }
  function steelW(sec) {
    var wh = rectWH(sec) || { b: 0.2, h: 0.4 };
    if (wh.W) { return wh.W; }
    if (sec.type === "circle") { return Math.PI * Math.pow(sec.d, 3) / 32; }
    return (wh.b || 0.2) * Math.pow(wh.h || 0.4, 2) / 6;
  }

  // 计算梁钢筋排布（最多 2 排，自动校验 GB50010 §9.2.1 净距）
  function layoutBeamBars(n, d, b, c, dStir, isTop) {
    n = Math.max(2, Math.round(n || 2));
    d = Math.max(8, Math.round(d || 16));
    var snMin = isTop ? Math.max(30, 1.5 * d) : Math.max(25, d);
    var avail = Math.max(40, b - 2 * c - 2 * dStir);
    var maxPerRow = Math.max(2, Math.floor((avail + snMin) / (d + snMin)));
    var rows;
    if (n <= maxPerRow) {
      rows = [n];
    } else {
      var r1 = maxPerRow;
      var r2 = n - r1;
      rows = [r1, r2];
    }
    var n1 = rows[0], n2 = rows[1] || 0;
    var sn1 = n1 > 1 ? (avail - n1 * d) / (n1 - 1) : avail;
    var rowGap = Math.max(25, d);
    var y1 = c + dStir + d / 2;
    var y2 = y1 + d + rowGap;
    var asDist = n2 > 0 ? (n1 * y1 + n2 * y2) / (n1 + n2) : y1;
    var spacingOk = (sn1 >= snMin - 1e-6) && (n2 <= maxPerRow);
    return {
      n: n, d: d, rows: rows, rowCount: rows.length,
      sn: sn1, snMin: snMin, asDist: asDist,
      spacingOk: spacingOk,
      rowText: rows.length > 1 ? (rows[0] + "/" + rows[1]) : String(rows[0])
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

  // 自动梁选筋：优先单排满足净距，且面积最经济（超配最小）
  function pickBeamBars(asNeedMm2, tag, b, c, dStir, isTop) {
    var bestSingle = null, bestMulti = null;
    for (var di = 0; di < BEAM_DIAS.length; di++) {
      var d = BEAM_DIAS[di];
      var a1 = Math.PI * d * d / 4;
      for (var n = 2; n <= 10; n++) {
        var a = a1 * n;
        if (a + 1e-6 >= asNeedMm2) {
          var spec = makeBeamBarSpec(n, d, tag, b, c, dStir, isTop);
          if (spec.spacingOk && spec.rowCount === 1) {
            if (!bestSingle || spec.area < bestSingle.area - 1e-6 || (Math.abs(spec.area - bestSingle.area) < 1e-6 && spec.n < bestSingle.n)) {
              bestSingle = spec;
            }
          } else if (spec.spacingOk) {
            if (!bestMulti || spec.area < bestMulti.area - 1e-6) { bestMulti = spec; }
          }
          break;
        }
      }
    }
    if (bestSingle) { return bestSingle; }
    if (bestMulti) { return bestMulti; }
    // 兜底：大直径多根
    return makeBeamBarSpec(Math.max(2, Math.ceil(asNeedMm2 / (Math.PI * 28 * 28 / 4))), 28, tag, b, c, dStir, isTop);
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

  function pickStirrupSmart(asvNeed, b, isEndZone, tag) {
    var defaultLegs = b >= 350 ? 4 : 2;
    var legOpts = defaultLegs === 4 ? [4, 2] : [2, 4];
    var gaps = isEndZone ? [100, 150, 200] : [200, 150, 100];
    var dias = [8, 10, 12];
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
    return makeStirrupSpec(4, 12, 100, tag);
  }

  /* ---------------- 4. 梁单截面规范设计引擎（正截面 + 斜截面 + 裂缝 + 反算） ---------------- */

  function xiBOf(cc, fy, Es) {
    var ecu = Math.min(0.0033, 0.0033 - (cc.fcu - 50) * 1e-5);
    return cc.b1 / (1 + fy / (Es * ecu));
  }

  /**
   * 梁单侧受弯配筋与反算（GB 50010 §6.2.10）
   * side: "top" (上部受拉，抵抗负弯矩) | "bot" (下部受拉，抵抗正弯矩)
   */
  function calcBeamFlexSide(Md_kNm, b, h, c, dStir, cc, rb, codeConc, asCompOtherNeed, overrideSide, isTop) {
    var strict = (codeConc === "GB50010-2020");
    var a1 = cc.a1, fc = cc.fc, ft = cc.ft, fy = rb.fy, fyp = rb.fyp, Es = rb.Es;
    var xib = xiBOf(cc, fy, Es);
    var alphaSmax = xib * (1 - 0.5 * xib);
    var rhoMin = strict ? Math.max(0.0025, 0.50 * ft / fy) : Math.max(0.0020, 0.45 * ft / fy);
    var asMin = rhoMin * b * h;

    // 预估有效高度（若有手动配筋则直接用手动布筋重心）
    var estAs = c + dStir + 10;
    if (overrideSide && overrideSide.n > 0 && overrideSide.d > 0) {
      estAs = layoutBeamBars(overrideSide.n, overrideSide.d, b, c, dStir, isTop).asDist;
    }
    var h0 = Math.max(50, h - estAs);
    var asp = Math.max(25, c + dStir + 10);

    var M_Nmm = Math.max(0, Md_kNm) * 1e6;
    var alphaS = M_Nmm / Math.max(a1 * fc * b * h0 * h0, 1e-9);
    var isDouble = false, overLimit = false;
    var xi = 0, x = 0, asCalc = 0, asCompReq = 0, M1_kNm = 0, M2_kNm = 0;

    if (M_Nmm <= 1e-3) {
      xi = 0; x = 0; asCalc = 0;
    } else if (alphaS <= alphaSmax) {
      xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS));
      x = xi * h0;
      asCalc = a1 * fc * b * x / fy;
    } else {
      // 超出单筋界限受压区，按规范自动转双筋矩形截面（GB 50010 §6.2.10）
      isDouble = true;
      xi = xib;
      x = xib * h0;
      var M1_Nmm = alphaSmax * a1 * fc * b * h0 * h0;
      var M2_Nmm = Math.max(0, M_Nmm - M1_Nmm);
      M1_kNm = M1_Nmm / 1e6;
      M2_kNm = M2_Nmm / 1e6;
      asCompReq = M2_Nmm / Math.max(fyp * Math.max(h0 - asp, 20), 1e-9);
      asCalc = a1 * fc * b * x / fy + (fyp / fy) * asCompReq;
      // 若计算受拉配筋率超过 2.5% 或受压筋超过受拉筋，标记截面过小预警
      if (asCalc / (b * h0) > 0.025 || M2_Nmm > M1_Nmm * 0.85) { overLimit = true; }
    }

    var asNeed = Math.max(asCalc, asMin, asCompOtherNeed || 0);
    var minControlled = (asNeed <= asMin + 1e-6 && asCalc < asMin);

    // 选筋或采用手动覆盖
    var bar;
    if (overrideSide && overrideSide.n > 0 && overrideSide.d > 0) {
      bar = makeBeamBarSpec(overrideSide.n, overrideSide.d, rb.tag, b, c, dStir, isTop);
    } else {
      bar = pickBeamBars(asNeed, rb.tag, b, c, dStir, isTop);
      // 若选出双排筋，用真实 asDist 重新迭代校验一次 h0 与配筋需求
      if (bar.rowCount > 1 && Math.abs(bar.asDist - estAs) > 3) {
        h0 = Math.max(50, h - bar.asDist);
        alphaS = M_Nmm / Math.max(a1 * fc * b * h0 * h0, 1e-9);
        if (alphaS <= alphaSmax) {
          isDouble = false; overLimit = false; asCompReq = 0;
          xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS));
          x = xi * h0;
          asCalc = a1 * fc * b * x / fy;
        } else {
          isDouble = true; xi = xib; x = xib * h0;
          var M1b = alphaSmax * a1 * fc * b * h0 * h0;
          var M2b = Math.max(0, M_Nmm - M1b);
          M1_kNm = M1b / 1e6; M2_kNm = M2b / 1e6;
          asCompReq = M2b / Math.max(fyp * Math.max(h0 - asp, 20), 1e-9);
          asCalc = a1 * fc * b * x / fy + (fyp / fy) * asCompReq;
          overLimit = (asCalc / (b * h0) > 0.025 || M2b > M1b * 0.85);
        }
        asNeed = Math.max(asCalc, asMin, asCompOtherNeed || 0);
        if (bar.area + 1e-6 < asNeed) {
          bar = pickBeamBars(asNeed, rb.tag, b, c, dStir, isTop);
        }
      }
    }

    h0 = Math.max(50, h - bar.asDist);
    return {
      Md: Md_kNm, h0: h0, asDist: bar.asDist, asp: asp,
      a1: a1, b1: cc.b1, xib: xib, alphaSmax: alphaSmax,
      alphaS: alphaS, xi: xi, x: x,
      isDouble: isDouble, overLimit: overLimit,
      M1: M1_kNm, M2: M2_kNm,
      asCalc: asCalc, asCompReq: asCompReq,
      rhoMin: rhoMin, asMin: asMin, asNeed: asNeed,
      minControlled: minControlled,
      bar: bar,
      rhoReal: bar.area / (b * h),
      rhoEffReal: bar.area / (b * h0),
      // 反算 Mu 将在上下两面都选好筋后进行（这样双筋时能准确计入另一侧实配受压筋！）
      Mu: 0, xReal: 0, etaM: 0, ok: true
    };
  }

  // 反算实配受弯承载力 Mu（计入实际受压筋面积 asCompReal）
  function evalBeamCapacity(sideRes, asCompReal, b, cc, rb) {
    var a1fc = cc.a1 * cc.fc, fy = rb.fy, fyp = rb.fyp;
    var h0 = sideRes.h0, asp = sideRes.asp, As = sideRes.bar.area;
    var xb = sideRes.xib * h0;
    // 尝试计入受压筋
    var xRaw = (fy * As - fyp * asCompReal) / Math.max(a1fc * b, 1e-9);
    var xReal, Mu_Nmm;
    if (xRaw >= 2 * asp && xRaw <= xb) {
      xReal = xRaw;
      Mu_Nmm = a1fc * b * xReal * (h0 - 0.5 * xReal) + fyp * asCompReal * (h0 - asp);
    } else if (xRaw < 2 * asp) {
      // 受压区很浅，按单筋或对受压筋取矩两者取大（GB 50010 §6.2.10 注）
      var xSingle = Math.min(xb, fy * As / Math.max(a1fc * b, 1e-9));
      var MuSingle = a1fc * b * xSingle * (h0 - 0.5 * xSingle);
      var MuArm = fy * As * Math.max(h0 - asp, 0);
      xReal = xSingle;
      Mu_Nmm = Math.max(MuSingle, Math.min(MuArm, MuSingle * 1.15));
    } else {
      // 超界限受压区，按界限受压区 xb 截断保守评定承载力
      xReal = xb;
      Mu_Nmm = a1fc * b * xb * (h0 - 0.5 * xb) + fyp * asCompReal * (h0 - asp);
    }
    var Mu = Mu_Nmm / 1e6;
    var etaM = sideRes.Md > 1e-6 ? sideRes.Md / Math.max(Mu, 1e-9) : 0;
    var areaOk = As + 1e-6 >= sideRes.asMin;
    var capOk = Mu + 1e-6 >= sideRes.Md;
    var ok = capOk && areaOk && !sideRes.overLimit;
    sideRes.xReal = xReal;
    sideRes.Mu = Mu;
    sideRes.etaM = etaM;
    sideRes.asCompReal = asCompReal;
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

  // 梁单区段完整计算（左 / 中 / 右之一）
  function designBeamZone(zInput, geom, cc, rb, codeConc, env, isEndZone, overrideZone) {
    var b = geom.b, h = geom.h, c = geom.c, dStir = (overrideZone && overrideZone.stirD) || 8;
    var ovTop = overrideZone && overrideZone.topN > 0 ? { n: overrideZone.topN, d: overrideZone.topD } : null;
    var ovBot = overrideZone && overrideZone.botN > 0 ? { n: overrideZone.botN, d: overrideZone.botD } : null;

    // 第一轮分别算上部和下部
    var top1 = calcBeamFlexSide(zInput.top.Md, b, h, c, dStir, cc, rb, codeConc, 0, ovTop, true);
    var bot1 = calcBeamFlexSide(zInput.bot.Md, b, h, c, dStir, cc, rb, codeConc, 0, ovBot, false);

    // 若一侧双筋需要受压筋，把受压筋需求补到另一侧再确认选筋
    var top = top1, bot = bot1;
    if (bot1.asCompReq > top1.asNeed && !ovTop) {
      top = calcBeamFlexSide(zInput.top.Md, b, h, c, dStir, cc, rb, codeConc, bot1.asCompReq, ovTop, true);
    }
    if (top1.asCompReq > bot1.asNeed && !ovBot) {
      bot = calcBeamFlexSide(zInput.bot.Md, b, h, c, dStir, cc, rb, codeConc, top1.asCompReq, ovBot, false);
    }

    // 反算两侧真实承载力
    evalBeamCapacity(top, bot.bar.area, b, cc, rb);
    evalBeamCapacity(bot, top.bar.area, b, cc, rb);

    // 斜截面受剪（GB 50010 §6.3.1 & §6.3.4）
    var h0v = Math.min(top.h0, bot.h0);
    var Vd = Math.abs(zInput.shear.Vd || 0);
    var hwRatio = h0v / Math.max(b, 1);
    var secCoef = hwRatio <= 4 ? 0.25 : (hwRatio >= 6 ? 0.20 : (0.25 - 0.05 * (hwRatio - 4) / 2));
    var Vlim = secCoef * cc.bc * cc.fc * b * h0v / 1000; // kN
    var secShearOk = Vd <= Vlim + 1e-6;
    var Vc = 0.7 * cc.ft * b * h0v / 1000; // kN
    var fyv = Math.min(rb.fy, 360); // 箍筋设计强度（HRB400 取 360，HPB300 取 270）
    if (dStir <= 8 && !overrideZone) { fyv = 270; } // 默认 A8 用 HPB300
    var asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0; // mm²/mm
    var rhoSvMin = 0.24 * cc.ft / fyv;
    var asvMin = rhoSvMin * b; // mm²/mm
    var asvNeed = Math.max(asvCalc, asvMin);

    var stir;
    if (overrideZone && overrideZone.stirD > 0 && overrideZone.stirS > 0) {
      stir = makeStirrupSpec(overrideZone.stirLegs || 2, overrideZone.stirD, overrideZone.stirS, rb.tag);
      fyv = (stir.d <= 8 && stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
      asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0;
      rhoSvMin = 0.24 * cc.ft / fyv;
      asvMin = rhoSvMin * b;
      asvNeed = Math.max(asvCalc, asvMin);
    } else {
      stir = pickStirrupSmart(asvNeed, b, isEndZone, rb.tag);
      fyv = (stir.tag === "A") ? 270 : Math.min(rb.fy, 360);
      // 同步按实选箍筋强度重核 asvCalc/asvMin
      asvCalc = Vd > Vc ? ((Vd - Vc) * 1000 / Math.max(fyv * h0v, 1e-9)) : 0;
      rhoSvMin = 0.24 * cc.ft / fyv;
      asvMin = rhoSvMin * b;
      asvNeed = Math.max(asvCalc, asvMin);
      if (stir.asv_s + 1e-9 < asvNeed) {
        stir = pickStirrupSmart(asvNeed, b, isEndZone, rb.tag);
      }
    }
    var Vs = fyv * stir.asv_s * h0v / 1000; // kN
    var Vu = Vc + Vs;
    var rhoSvReal = stir.asv_s / b;
    var etaV = Vd > 1e-6 ? Vd / Math.max(Vu, 1e-9) : 0;
    var shearOk = secShearOk && (Vu + 1e-6 >= Vd) && (rhoSvReal + 1e-9 >= rhoSvMin);

    // 裂缝宽度（上部与下部各自验算，取控制值）
    var crackTop = calcCrackWidth(zInput.top.Mq, b, h, top.h0, c, top.bar, cc, rb, env.wLim);
    var crackBot = calcCrackWidth(zInput.bot.Mq, b, h, bot.h0, c, bot.bar, cc, rb, env.wLim);
    var crackCtrl = crackTop.wmax >= crackBot.wmax ? Object.assign({ side: "top" }, crackTop) : Object.assign({ side: "bot" }, crackBot);

    var ok = top.ok && bot.ok && shearOk && crackTop.ok && crackBot.ok;

    return {
      key: zInput.key, name: zInput.name, rangeText: zInput.rangeText,
      xRange: zInput.xRange, sampleCount: zInput.sampleCount,
      forces: zInput,
      top: top, bot: bot,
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

  function calcColumnZone(zInput, geom, L_m, cc, rb, cage, stir, codeConc, seismicInfo, l0Factor) {
    var b = geom.b, h = geom.h;
    var pmmEng = getPMMEngine();
    var l0 = (l0Factor || 1.0) * L_m * 1000; // mm
    var slendX = l0 / h, slendY = l0 / b;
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
    // 二阶弯矩增大系数 ηns（仅受压且长细比大时 >1）
    function calcEtaNs(l0_mm, dim_mm, e0_mm, N_kN) {
      if (N_kN <= 1e-3 || l0_mm / dim_mm <= 5) { return 1.0; }
      var h0d = Math.max(50, dim_mm - 40);
      var zetaC = clamp(0.5 * cc.fc * b * h / Math.max(N_kN * 1000, 1e-9), 0, 1.0);
      var denom = Math.max(1300 * (e0_mm + eaX) / h0d, 1e-6);
      var raw = 1 + (1 / denom) * Math.pow(l0_mm / dim_mm, 2) * zetaC;
      return clamp(raw, 1.0, 2.5);
    }
    var etaNsX = calcEtaNs(l0, h, e0x, Nd);
    var etaNsY = calcEtaNs(l0, b, e0y, Nd);
    var MxAmp = Math.max(Mx * etaNsX, Math.abs(Nd) * eaX / 1000);
    var MyAmp = My > 1e-6 ? Math.max(My * etaNsY, Math.abs(Nd) * eaY / 1000) : 0;

    // 调用 FrameColumnPMM 纤维截面精确计算
    var pmm = null, etaPMM = 0, eccType = "large", pmmOk = true;
    if (pmmEng) {
      pmm = pmmEng.analyzeColumnPMM({
        b: b, h: h, cc: cc, rb: rb, cage: cage,
        Nd: Nd, Mxd: MxAmp, Myd: MyAmp, phiStab: phi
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
      l0: l0, slendX: slendX, slendY: slendY, slendMax: slendMax, phi: phi,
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
    for (var di = 0; di < COL_DIAS.length; di++) {
      var d = COL_DIAS[di];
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
    for (var ci = 0; ci < cands.length; ci++) {
      var cg = cands[ci];
      var allOk = true;
      for (var zi = 0; zi < zonesInput.length; zi++) {
        var zr = calcColumnZone(zonesInput[zi], geom, L_m, cc, rb, cg, stirTmp, codeConc, seismicInfo, l0Factor);
        if (!zr.pmmOk) { allOk = false; break; }
      }
      if (allOk) { best = cg; break; }
    }
    if (!best) {
      best = cands.length ? cands[cands.length - 1] : pmmEng.buildColRebarCage({
        b: geom.b, h: geom.h, c: geom.c, dStir: 10, cornerDia: 25, sideDia: 25, nx: 4, ny: 4, rb: rb
      });
    }
    return best;
  }

  /* ---------------- 6. 三区段加密采样包络提取（方案 A：[0,0.25L] / [0.25L,0.75L] / [0.75L,L]） ---------------- */

  function extractBeamZones(profile, L_m, fallbackS3) {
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
          shear: { Vd: Math.abs(s.V || 0), Vsign: s.V || 0, x: xsDef[idx], comboId: "U1", comboName: "当前内力", formula: "当前分析", N: s.N || 0 },
          samples: [{ x: xsDef[idx], Mmax: botMd, Mmin: -topMd, Vmax: Math.abs(s.V || 0), N: s.N || 0 }]
        };
      });
    }

    return defs.map(function (df) {
      var sts = profile.stations.filter(function (st) {
        return st.ratio >= df.r0 - 1e-6 && st.ratio <= df.r1 + 1e-6;
      });
      if (!sts.length) { sts = [profile.stations[0]]; }

      var bestTop = { Md: 0, x: df.r0 * L_m, comboId: "—", comboName: "无负弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 };
      var bestBot = { Md: 0, x: (df.r0 + df.r1) * 0.5 * L_m, comboId: "—", comboName: "无正弯矩", formula: "—", Mk: 0, Mq: 0, N: 0 };
      var bestV   = { Vd: 0, Vsign: 0, x: df.r0 * L_m, comboId: "—", comboName: "零剪力", formula: "—", N: 0 };

      sts.forEach(function (st) {
        var e = st.env;
        // 上部受拉：M < 0
        if (e.Mmin < -bestTop.Md) {
          var cMin = e.MminCombo || {};
          bestTop = {
            Md: -e.Mmin, x: st.x,
            comboId: cMin.comboId || "U", comboName: cMin.comboName || "基本组合", formula: cMin.formula || "",
            Mk: Math.max(0, -e.MkMin), Mq: Math.max(0, -e.MqMin), N: cMin.N || 0
          };
        }
        // 下部受拉：M > 0
        if (e.Mmax > bestBot.Md) {
          var cMax = e.MmaxCombo || {};
          bestBot = {
            Md: e.Mmax, x: st.x,
            comboId: cMax.comboId || "U", comboName: cMax.comboName || "基本组合", formula: cMax.formula || "",
            Mk: Math.max(0, e.MkMax), Mq: Math.max(0, e.MqMax), N: cMax.N || 0
          };
        }
        // 剪力
        if (e.Vmax > bestV.Vd) {
          var cV = e.VmaxCombo || {};
          bestV = {
            Vd: e.Vmax, Vsign: cV.V || 0, x: st.x,
            comboId: cV.comboId || "U", comboName: cV.comboName || "基本组合", formula: cV.formula || "",
            N: cV.N || 0
          };
        }
      });

      var samples = sts.map(function (st) {
        return {
          x: st.x, ratio: st.ratio,
          Mmax: st.env.Mmax, Mmin: st.env.Mmin,
          Vmax: st.env.Vmax, Nmin: st.env.Nmin, Nmax: st.env.Nmax,
          topCombo: st.env.MminCombo ? st.env.MminCombo.comboId : "—",
          botCombo: st.env.MmaxCombo ? st.env.MmaxCombo.comboId : "—",
          vCombo: st.env.VmaxCombo ? st.env.VmaxCombo.comboId : "—"
        };
      });

      return {
        key: df.key, name: df.name, rangeText: df.rangeText,
        xRange: [df.r0 * L_m, df.r1 * L_m], sampleCount: sts.length,
        top: bestTop, bot: bestBot, shear: bestV, samples: samples
      };
    });
  }

  function extractColZones(profile, L_m, b_mm, h_mm, fallbackS3) {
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
          shear: { Vx: Vx, Vy: Vy, V: Math.hypot(Vx, Vy), x: xsDef[idx], comboId: "U1", comboName: "当前内力", formula: "当前分析" },
          candidates: [{ Nd: Nd, Mx: Mx, My: My, comboId: "U1" }]
        };
      });
    }

    var hm = Math.max(h_mm / 1000, 0.2), bm = Math.max(b_mm / 1000, 0.2);
    return defs.map(function (df) {
      var sts = profile.stations.filter(function (st) {
        return st.ratio >= df.r0 - 1e-6 && st.ratio <= df.r1 + 1e-6;
      });
      if (!sts.length) { sts = [profile.stations[0]]; }

      var bestCtrl = null, bestScore = -1;
      var bestAx = null, maxComp = -1e18;
      var bestV = null, maxV = -1;
      var candMap = {};

      sts.forEach(function (st) {
        (st.uls || []).forEach(function (v) {
          var Nd = -v.N; // 压为正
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
          // 每个组合保留本区段最不利的一条代表记录
          if (!candMap[v.comboId] || score > candMap[v.comboId]._score) {
            candMap[v.comboId] = { Nd: Nd, Mx: Mx, My: My, Vx: Vx, Vy: Vy, x: st.x, comboId: v.comboId, comboName: v.comboName, formula: v.formula, _score: score };
          }
        });
      });

      if (!bestCtrl) { bestCtrl = { Nd: 0, Mx: 0, My: 0, x: df.r0 * L_m, comboId: "—", comboName: "无荷载", formula: "—" }; }
      if (!bestAx) { bestAx = bestCtrl; }
      if (!bestV) { bestV = { Vx: 0, Vy: 0, V: 0, x: df.r0 * L_m, comboId: "—", comboName: "无荷载", formula: "—" }; }

      return {
        key: df.key, name: df.name, rangeText: df.rangeText,
        xRange: [df.r0 * L_m, df.r1 * L_m], sampleCount: sts.length,
        ctrl: bestCtrl, axialMax: bestAx, shear: bestV,
        candidates: Object.keys(candMap).map(function (k) { return candMap[k]; })
      };
    });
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
    var isC = isConcrete(matLabel), isS = isSteel(matLabel);
    var grade = (rebar && rebar.grade) || "HRB400";
    var rbBase = rebarOf(grade);
    var rb = {
      name: rbBase.name, tag: rbBase.tag, Es: rbBase.Es, nu: rbBase.nu,
      fyk: (rebar && rebar.fyk > 0) ? rebar.fyk : rbBase.fyk,
      fy:  (rebar && rebar.fd > 0) ? rebar.fd : rbBase.fy,
      fyp: (rebar && rebar.fd > 0) ? Math.min(rebar.fd, rbBase.fyp) : rbBase.fyp
    };
    var env = envOf(opts.envId || "1");
    var seismic = seismicOf(opts.seismicId || "none");
    var profile = opts.profile || null;
    var ov = opts.overrides || {};

    // 旧 S3 兜底
    function effM(s) { return Math.max(Math.abs(s.M || 0), Math.abs(s.My || 0), Math.abs(s.Mz || 0)); }
    var S3raw = (secs && secs.length === 3) ? secs : [f || { N: 0, V: 0, M: 0 }, f || { N: 0, V: 0, M: 0 }, f || { N: 0, V: 0, M: 0 }];

    /* ========== A. 钢构件三区段设计 ========== */
    if (isS || (!isC && sec && sec.type === "I")) {
      var A = sectionA(sec), W = steelW(sec);
      var fdes = steelF(matLabel, codeSteel);
      var steelZonesIn = extractBeamZones(profile, L, S3raw);
      var steelEng = getSteelEngine();

      var zonesS = steelZonesIn.map(function (zi) {
        var Mabs = Math.max(zi.top.Md, zi.bot.Md);
        var Msrc = zi.top.Md >= zi.bot.Md ? zi.top : zi.bot;
        var Nabs = Math.abs(Msrc.N || 0);
        var Vabs = Math.abs(zi.shear.Vd || 0);
        var sigmaN = Nabs * 1000 / Math.max(A, 1e-9) / 1e6;
        var sigmaM = Mabs * 1000 / Math.max(W, 1e-9) / 1e6;
        var sigma = sigmaN + sigmaM;
        var tau = Vabs * 1000 / Math.max(A * 0.6, 1e-9) / 1e6;
        var fv = fdes * 0.58;
        var etaNormal = sigma / fdes;
        var etaShear = tau / fv;
        var eta = Math.max(etaNormal, etaShear);
        var tbRes = null;
        if (steelEng && sec && sec.type === "I") {
          try {
            tbRes = steelEng.calcSteel({
              code: codeSteel, grade: matLabel.toUpperCase().indexOf("355") >= 0 ? "Q355" : (matLabel.toUpperCase().indexOf("345") >= 0 ? "Q345" : "Q235"),
              secType: "H", H: sec.h * 1000, B: sec.b * 1000, tw: sec.tw * 1000, tf: sec.tf * 1000,
              L: L, l0x: L, l0y: L,
              N: -(Msrc.N || 0), Mx: Mabs, My: 0, Vx: Vabs, Vy: 0
            });
            if (tbRes && isFinite(tbRes.etaMax)) { eta = tbRes.etaMax; }
          } catch (e) {}
        }
        return {
          key: zi.key, name: zi.name, rangeText: zi.rangeText,
          xRange: zi.xRange, sampleCount: zi.sampleCount,
          N: Msrc.N || 0, M: Mabs, V: Vabs,
          xM: Msrc.x, comboM: Msrc.comboName, formulaM: Msrc.formula,
          xV: zi.shear.x, comboV: zi.shear.comboName,
          sigmaN: sigmaN, sigmaM: sigmaM, sigma: sigma, tau: tau, fv: fv,
          etaNormal: etaNormal, etaShear: etaShear, ratio: eta,
          tbRes: tbRes, ok: eta <= 1.0 + 1e-6
        };
      });
      var ratios3 = zonesS.map(function (z) { return z.ratio; });
      var worst = zonesS.reduce(function (a, b2) { return b2.ratio > a.ratio ? b2 : a; }, zonesS[0]);
      var okS = zonesS.every(function (z) { return z.ok; });
      return {
        mid: mid, type: "steel", mat: matLabel, kind: kind, cls: cls, L: L,
        sec: sec, codeConc: codeConc, codeSteel: codeSteel,
        ctrl: { N: worst.N, V: worst.V, M: worst.M },
        zones: zonesS, profile: profile,
        secs: zonesS.map(function (z) { return { x: z.name, N: z.N, V: z.V, M: z.M, sigma: z.sigma, ratio: z.ratio }; }),
        ratios3: ratios3, yjkEta: yjkEta(ratios3),
        stress: worst.sigma, allow: fdes, ratio: worst.ratio,
        asCalc: 0, asMin: 0, asTheory: 0, asReal: null,
        defl: 0, deflAllow: L / 250 * 1000, crack: 0, crackAllow: 0.3,
        ok: okS, margin: 1 - worst.ratio,
        note: "钢构件三区段包络应力比 η=" + yjkEta(ratios3)
      };
    }

    /* ========== B. 混凝土几何准备 ========== */
    var cc = concOf(matLabel);
    var wh2 = rectWH(sec) || { b: 0.3, h: 0.5 };
    var b = (wh2.b || 0.3) * 1000;
    var h = (wh2.h || 0.5) * 1000;
    if (wh2.circle) { b = (sec.d || 0.4) * 1000 * 0.8; h = (sec.d || 0.4) * 1000; }
    var cCov = (ov.cover != null && ov.cover >= 15) ? ov.cover : (kind === "beam" ? env.cBeam : env.cCol);
    var geom = { b: b, h: h, c: cCov, circle: !!wh2.circle };
    var A_m2 = sectionA(sec) || (b * h / 1e6);

    /* ========== C. 混凝土柱 / 斜撑 三区段设计 ========== */
    if (kind === "col" || kind === "brace") {
      var l0Factor = ov.l0Factor || (kind === "col" ? 1.0 : 1.0);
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
        cage = autoPickColCage(colZonesIn, geom, L, cc, rb, codeConc, seismic, l0Factor);
      }

      // 箍筋选配（满足三区段最大剪力与最小配箍率）
      var maxVcol = Math.max.apply(null, colZonesIn.map(function (z) { return z.shear.V; }).concat([0]));
      var rhoSvMinCol = 0.24 * cc.ft / 270;
      var asvNeedCol = Math.max(rhoSvMinCol * b, maxVcol > 0 ? (maxVcol * 1000 / Math.max(270 * (h - 40), 1e-9) * 0.4) : 0);
      var stirCol = (ov.colStir && ov.colStir.d > 0 && ov.colStir.s > 0)
        ? makeStirrupSpec(ov.colStir.legs || 2, ov.colStir.d, ov.colStir.s, rb.tag)
        : pickStirrupSmart(asvNeedCol, b, true, rb.tag);

      var zonesC = colZonesIn.map(function (zi) {
        return calcColumnZone(zi, geom, L, cc, rb, cage, stirCol, codeConc, seismic, l0Factor);
      });
      // 若自动箍筋仍未通过某区段抗剪，升级箍筋重算一次
      if (!(ov.colStir && ov.colStir.d > 0) && zonesC.some(function (z) { return !z.shear.ok; })) {
        stirCol = makeStirrupSpec(b >= 350 ? 4 : 2, 10, 100, rb.tag);
        zonesC = colZonesIn.map(function (zi) {
          return calcColumnZone(zi, geom, L, cc, rb, cage, stirCol, codeConc, seismic, l0Factor);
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
        codeConc: codeConc, codeSteel: codeSteel, l0Factor: l0Factor,
        profile: profile, zones: zonesC, worstZone: worstZoneC,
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
    var beamZonesIn = extractBeamZones(profile, L, S3raw);
    var zonesB = beamZonesIn.map(function (zi, idx) {
      var ovZ = (ov.zones && ov.zones[zi.key]) ? ov.zones[zi.key] : null;
      return designBeamZone(zi, geom, cc, rb, codeConc, env, idx !== 1, ovZ);
    });

    // 整体挠度（按跨中区段实配与标准/准永久组合弯矩计算）
    var deflRes = calcBeamDeflection(L, geom, zonesB[1], cc, rb,
      zonesB[1].forces.bot.Mk, zonesB[1].forces.bot.Mq, opts.elasticDeflK_mm);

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

    var bendOk = zonesB.every(function (z) { return z.top.ok && z.bot.ok; });
    var shearOk = zonesB.every(function (z) { return z.shear.ok; });
    var crackOk = zonesB.every(function (z) { return z.crackTop.ok && z.crackBot.ok; });
    var okB = bendOk && shearOk && crackOk && deflRes.ok;

    var asTheory = Math.max.apply(null, top3) + Math.max.apply(null, bot3);
    var asMinTotal = zonesB[0].top.asMin + zonesB[0].bot.asMin;
    var marginB = Math.min(1 - Math.max(worstEtaM, worstEtaV), deflRes.ok ? (deflRes.lim / Math.max(deflRes.val, 1e-9) - 1) : -1);
    if (!isFinite(marginB)) { marginB = 1; }

    return {
      mid: mid, type: "conc", mat: matLabel, kind: kind, cls: cls, L: L,
      sec: sec, geom: geom, cc: cc, rb: rb, env: env, seismic: seismic,
      codeConc: codeConc, codeSteel: codeSteel,
      profile: profile, zones: zonesB, deflDetail: deflRes,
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
      shearOk: shearOk, bendOk: bendOk, crackOk: crackOk, deflOk: deflRes.ok,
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
      var els = ana.byMember[key], best = { N: 0, V: 0, M: 0 }, bm = -1;
      els.forEach(function (el) {
        (el.forces || []).forEach(function (p) {
          var mAbs = Math.max(Math.abs(p.M || 0), Math.abs(p.My || 0), Math.abs(p.Mz || 0));
          if (mAbs > bm) { bm = mAbs; best = { N: el.axial || 0, V: p.S != null ? p.S : (p.Vy || 0), M: (p.Mz != null ? p.Mz : p.M) || 0 }; }
        });
      });
      out[key] = best;
    });
    return out;
  }

  function storyDrift(ana, model, H) {
    if (!ana || !model) { return { stories: [], maxRatio: 0 }; }
    var st = (ana.all && ana.all.length && ana.u && ana.u.length >= ana.all.length * 6 - 1e-9) ? 6 : 3;
    var hasZ = (model.nodes || []).some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    var ys = {};
    model.nodes.forEach(function (n) {
      var lvl = hasZ ? (n.z || 0) : n.y;
      var k = Math.round(lvl * 1e6) / 1e6;
      (ys[k] = ys[k] || []).push(n.id);
    });
    var levels = Object.keys(ys).map(Number).sort(function (a, b) { return a - b; });
    var stories = [], maxR = 0;
    for (var i = 1; i < levels.length; i++) {
      var up = avgUx(ys[levels[i]]), lo = avgUx(ys[levels[i - 1]]);
      var dh = levels[i] - levels[i - 1] || H || 4;
      var drift = Math.abs(up - lo);
      var ratio = drift / dh;
      if (ratio > maxR) { maxR = ratio; }
      stories.push({ y0: levels[i - 1], y1: levels[i], h: dh, drift: drift * 1000, ratio: ratio });
    }
    function avgUx(ids) {
      var s = 0, n = 0;
      ids.forEach(function (id) {
        var gi = ana.idx[id];
        if (gi !== undefined) { s += ana.u[st * gi] || 0; n++; }
      });
      return n ? s / n : 0;
    }
    return { stories: stories, maxRatio: maxR };
  }

  function runDesign(args) {
    // args: {model, memMat, memSec, memRebar, memDesignKind?, memDesignOverrides?, ana, caseAnas?, combos?, codeConc, codeSteel, envId?, seismicId?, secForces?, profiles?, elasticDefls?}
    var model = args.model, ana = args.ana;
    var codeConc = args.codeConc || "GB50010-2010";
    var codeSteel = args.codeSteel || "GB50017-2017";
    var nodesMap = {};
    (model.nodes || []).forEach(function (n) { nodesMap[n.id] = n; });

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

    (model.members || []).forEach(function (m) {
      var sec = (args.memSec || {})[m.id] || { type: "rect", b: 0.3, h: 0.5 };
      var mat = ((args.memMat || {})[m.id] || {}).label || "C30";
      var rb = (args.memRebar || {})[m.id] || { grade: "HRB400" };
      var f = ctrls[m.id] || { N: 0, V: 0, M: 0 };
      var sf = args.secForces ? args.secForces[m.id] : null;
      var prof = args.profiles ? args.profiles[m.id] : null;
      if (!prof && lcMod && args.caseAnas && args.combos && m.L > 0) {
        // 收集该杆件在所有工况下的集中荷载作用点，确保采样不漏极值
        var extraXs = [];
        if (args.loadCaseStore) {
          Object.keys(args.loadCaseStore).forEach(function (cid) {
            var ml = args.loadCaseStore[cid] && args.loadCaseStore[cid].memLoads && args.loadCaseStore[cid].memLoads[m.id];
            if (Array.isArray(ml)) {
              ml.forEach(function (ld) {
                if (ld.type === "point" && isFinite(ld.a)) { extraXs.push(ld.a); }
                if (ld.type === "trap") { if (isFinite(ld.c)) { extraXs.push(ld.c); } if (isFinite(ld.d)) { extraXs.push(ld.d); } }
              });
            }
          });
        }
        prof = lcMod.sampleMemberCombinations(args.caseAnas, args.combos, m.id, m.L, extraXs, 24);
      }
      var elDeflK = args.elasticDefls ? args.elasticDefls[m.id] : 0;
      if (!elDeflK && lcMod && slskAna) {
        elDeflK = lcMod.sampleMemberMaxRelDeflMm(slskAna, m, nodesMap);
      }
      var manualKind = (args.memDesignKind || {})[m.id] || "auto";
      var overrides = (args.memDesignOverrides || {})[m.id] || {};
      var r = designMember(m.id, m.type || "user", m.L || 4, sec, mat, rb, f, codeConc, codeSteel, sf, {
        member: m, nodesMap: nodesMap, manualKind: manualKind,
        profile: prof, elasticDeflK_mm: elDeflK,
        envId: overrides.envId || args.envId || "1",
        seismicId: overrides.seismicId || args.seismicId || "none",
        l0Factor: overrides.l0Factor || 1.0,
        overrides: overrides
      });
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

    // 层间位移角：若有多工况，取全部标准组合的最大层间位移角
    var sd = storyDrift(ana, model);
    var topDisp = ana && ana.res ? ana.res.roof : 0;
    if (lcMod && args.caseAnas && args.combos) {
      var maxDriftR = sd.maxRatio;
      args.combos.filter(function (c) { return c.enabled !== false && (c.category === "SLS-k" || c.seismic); }).forEach(function (cb) {
        var cAna = lcMod.combineAnas(args.caseAnas, cb.factors, ana);
        if (!cAna) { return; }
        var sd2 = storyDrift(cAna, model);
        if (sd2.maxRatio > maxDriftR) { maxDriftR = sd2.maxRatio; sd = sd2; }
        if (cAna.res && Math.abs(cAna.res.roof) > Math.abs(topDisp)) { topDisp = cAna.res.roof; }
      });
    }

    var H = 0;
    (model.nodes || []).forEach(function (n) { var vv = (n && isFinite(n.z)) ? n.z : (n.y || 0); H = Math.max(H, vv); });
    var topRatio = H > 0 ? Math.abs(topDisp) / 1000 / H : 0;
    return {
      members: members, unsafe: unsafe, total: (model.members || []).length,
      stories: sd.stories, maxDrift: sd.maxRatio,
      topDisp: topDisp, topRatio: topRatio, height: H,
      concVol: concVol, rebarWt: rebarWt, steelWt: steelWt,
      codeConc: codeConc, codeSteel: codeSteel,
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
      return "工字形 h=" + (sec.h * 1000).toFixed(0) + " b=" + (sec.b * 1000).toFixed(0) + " tw=" + (sec.tw * 1000).toFixed(1) + " tf=" + (sec.tf * 1000).toFixed(1) + " mm";
    }
    var kindLabel = (r.cls && r.cls.label) || (r.kind === "col" ? "柱" : r.kind === "brace" ? "斜撑" : "梁");
    L.push("## 构件 M" + m.id + "（" + kindLabel + "）详细计算书");
    L.push("");
    L.push("- 构件类型：**" + kindLabel + "**" + (r.cls ? (r.cls.manual ? "（手动指定，倾角 " + r.cls.angleDeg.toFixed(1) + "°）" : "（自动识别，倾角 " + r.cls.angleDeg.toFixed(1) + "°）") : ""));
    L.push("- 规范：混凝土 **" + (r.codeConc || "GB50010-2010") + "**，钢结构 **" + (r.codeSteel || "GB50017-2017") + "**");
    L.push("- 截面：" + secTxt() + "；材料：" + matLabel + "；杆长 L=" + Number(r.L).toFixed(3) + " m");

    if (r.type === "steel") {
      L.push("- 三区段应力比 η（左-中-右）：**" + r.yjkEta + "**");
      (r.zones || []).forEach(function (z) {
        L.push("");
        L.push("### " + z.name + " " + z.rangeText);
        L.push("- 控制内力：M=" + z.M.toFixed(2) + " kN·m（x=" + z.xM.toFixed(2) + "m，" + z.comboM + "），N=" + z.N.toFixed(2) + " kN，V=" + z.V.toFixed(2) + " kN");
        L.push("- 正应力 σ = σN + σM = " + z.sigmaN.toFixed(2) + " + " + z.sigmaM.toFixed(2) + " = " + z.sigma.toFixed(2) + " MPa ≤ f=" + r.allow.toFixed(0) + " MPa；剪应力 τ=" + z.tau.toFixed(2) + " MPa ≤ fv=" + z.fv.toFixed(1) + " MPa");
        L.push("- 综合利用比 η=" + z.ratio.toFixed(3) + (z.ok ? " ✔ 通过" : " ✘ 不满足"));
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
    L.push("- 环境类别：" + (r.env ? r.env.label : "一类") + "（c=" + (r.geom ? r.geom.c : 20) + " mm，[w]=" + r.crackAllow.toFixed(2) + " mm）");
    L.push("- YJK 三段理论配筋：上部 **" + r.yjkTop + "** cm²，下部 **" + r.yjkBot + "** cm²，箍筋 **" + r.yjkG + "** cm²/m");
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
    isConcrete: isConcrete, isSteel: isSteel, concOf: concOf, rebarOf: rebarOf,
    classifyMember: classifyMember,
    layoutBeamBars: layoutBeamBars,
    makeBeamBarSpec: makeBeamBarSpec,
    makeStirrupSpec: makeStirrupSpec,
    designMember: designMember,
    runDesign: runDesign,
    mdCalcBook: mdCalcBook,
    mdSummary: mdSummary,
    ctrlForces: ctrlForces,
    storyDrift: storyDrift,
    CODES_CONC: ["GB50010-2010", "GB50010-2020"],
    CODES_STEEL: ["GB50017-2003", "GB50017-2017"]
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameDesign = api;
})(typeof window !== "undefined" ? window : globalThis);
