/* FrameLab 构件设计工具箱（独立模块）
 * 支持混凝土 梁 / 板 / 柱 三类核心构件，严格依据 GB 50010-2010(2015年版) / GB 50010-2020(GB 55002)
 * 覆盖：荷载组合与弯矩计算值、正/斜截面配筋计算值、构造要求（最小/最大配筋率、保护层、间距、轴压比等）、
 *       短期/长期刚度与挠度验算、最大裂缝宽度验算。
 * 提供：左侧实时参数示意图（受力/弯矩简图 + 截面配筋详图）与右侧双模式计算书（简化版 / 详细版）。
 */
(function (global) {
  "use strict";

  /* ==================== 1. 规范材料与系数表 ==================== */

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

  // 环境类别对应最小保护层厚度（mm，C25以上，GB50010 表8.2.1）与常规裂缝限值（表3.4.5）
  var ENV_INFO = {
    "1":  { label: "一类（室内正常环境）", cSlab: 15, cBeam: 20, cCol: 20, wLim: 0.30 },
    "2a": { label: "二a类（室内潮湿/露天）", cSlab: 20, cBeam: 25, cCol: 25, wLim: 0.20 },
    "2b": { label: "二b类（干湿交替/严寒）", cSlab: 25, cBeam: 35, cCol: 35, wLim: 0.20 },
    "3a": { label: "三a类（严寒氯盐/近海）", cSlab: 30, cBeam: 40, cCol: 40, wLim: 0.20 }
  };

  // 抗震等级对应框架柱轴压比限值（GB50011 表6.3.6）、全部纵筋最小配筋率（表6.3.7 中柱）及框架梁端抗震控制（§6.3.3）
  var SEISMIC_COL = {
    none: { id: "none", label: "非抗震",   muLim: 1.00, rhoAllMin: 0.006, rhoSideMin: 0.002, beamXiLim: null, beamRhoMax: 0.025, beamBotTopMin: 0 },
    g4:   { id: "g4",   label: "四级抗震", muLim: 0.90, rhoAllMin: 0.006, rhoSideMin: 0.002, beamXiLim: null, beamRhoMax: 0.025, beamBotTopMin: 0 },
    g3:   { id: "g3",   label: "三级抗震", muLim: 0.85, rhoAllMin: 0.007, rhoSideMin: 0.002, beamXiLim: 0.35, beamRhoMax: 0.025, beamBotTopMin: 0.30 },
    g2:   { id: "g2",   label: "二级抗震", muLim: 0.75, rhoAllMin: 0.008, rhoSideMin: 0.002, beamXiLim: 0.35, beamRhoMax: 0.025, beamBotTopMin: 0.30 },
    g1:   { id: "g1",   label: "一级抗震", muLim: 0.65, rhoAllMin: 0.009, rhoSideMin: 0.002, beamXiLim: 0.25, beamRhoMax: 0.025, beamBotTopMin: 0.50 }
  };

  // 双向板弹性弯矩系数（《建筑结构静力计算手册》泊松比 ν=0 基础系数，后续叠加 ν=0.2）
  // lambda = lx / ly in [0.5, 0.6, 0.7, 0.8, 0.9, 1.0]
  // 每项: [mx0, my0, mxSup, mySup, f0]
  var SLAB_LAMS = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
  var SLAB_TABLE = {
    // 1. 四边简支 (S-S-S-S)
    ssss: [
      [0.0964, 0.0174, 0,      0,      0.01013],
      [0.0812, 0.0241, 0,      0,      0.00867],
      [0.0672, 0.0303, 0,      0,      0.00727],
      [0.0551, 0.0347, 0,      0,      0.00602],
      [0.0450, 0.0369, 0,      0,      0.00496],
      [0.0368, 0.0368, 0,      0,      0.00406]
    ],
    // 2. 一长边固定三边简支 (F-S-S-S)
    fsss: [
      [0.0652, 0.0145, 0.1165, 0,      0.00516],
      [0.0574, 0.0195, 0.1082, 0,      0.00462],
      [0.0493, 0.0244, 0.0987, 0,      0.00405],
      [0.0419, 0.0280, 0.0885, 0,      0.00350],
      [0.0352, 0.0301, 0.0785, 0,      0.00297],
      [0.0294, 0.0306, 0.0692, 0,      0.00251]
    ],
    // 3. 两邻边固定两邻边简支 (F-F-S-S)
    ffss: [
      [0.0574, 0.0135, 0.1095, 0.0750, 0.00468],
      [0.0498, 0.0176, 0.1008, 0.0736, 0.00412],
      [0.0422, 0.0211, 0.0910, 0.0715, 0.00355],
      [0.0354, 0.0235, 0.0808, 0.0685, 0.00299],
      [0.0294, 0.0247, 0.0706, 0.0648, 0.00249],
      [0.0243, 0.0243, 0.0612, 0.0612, 0.00205]
    ],
    // 4. 两长边固定两短边简支 (F-S-F-S)
    fsfs: [
      [0.0405, 0.0098, 0.0830, 0,      0.00258],
      [0.0384, 0.0128, 0.0815, 0,      0.00247],
      [0.0353, 0.0159, 0.0785, 0,      0.00230],
      [0.0315, 0.0185, 0.0740, 0,      0.00210],
      [0.0274, 0.0204, 0.0684, 0,      0.00187],
      [0.0234, 0.0214, 0.0622, 0,      0.00164]
    ],
    // 5. 三边固定一短边简支 (F-F-F-S)
    fffs: [
      [0.0398, 0.0092, 0.0825, 0.0572, 0.00252],
      [0.0365, 0.0119, 0.0802, 0.0570, 0.00237],
      [0.0325, 0.0145, 0.0762, 0.0566, 0.00215],
      [0.0281, 0.0165, 0.0708, 0.0558, 0.00191],
      [0.0238, 0.0176, 0.0644, 0.0544, 0.00166],
      [0.0199, 0.0181, 0.0577, 0.0526, 0.00143]
    ],
    // 6. 四边固定 (F-F-F-F)
    ffff: [
      [0.0390, 0.0085, 0.0822, 0.0571, 0.00244],
      [0.0346, 0.0108, 0.0788, 0.0569, 0.00222],
      [0.0297, 0.0130, 0.0734, 0.0562, 0.00195],
      [0.0249, 0.0146, 0.0666, 0.0550, 0.00168],
      [0.0205, 0.0156, 0.0590, 0.0532, 0.00143],
      [0.0168, 0.0168, 0.0513, 0.0513, 0.00126]
    ],
    // 7. 一短边固定、三边简支 (S-F-S-S)
    sfss: [
      [0.0912, 0.0160, 0,      0.0835, 0.00945],
      [0.0748, 0.0218, 0,      0.0812, 0.00782],
      [0.0598, 0.0268, 0,      0.0785, 0.00630],
      [0.0472, 0.0298, 0,      0.0752, 0.00500],
      [0.0372, 0.0310, 0,      0.0720, 0.00394],
      [0.0294, 0.0306, 0,      0.0692, 0.00251]
    ],
    // 8. 两短边固定、两长边简支 (S-F-S-F)
    sfsf: [
      [0.0865, 0.0145, 0,      0.0785, 0.00885],
      [0.0690, 0.0195, 0,      0.0762, 0.00705],
      [0.0532, 0.0235, 0,      0.0732, 0.00545],
      [0.0408, 0.0252, 0,      0.0695, 0.00412],
      [0.0310, 0.0245, 0,      0.0658, 0.00308],
      [0.0234, 0.0214, 0,      0.0622, 0.00164]
    ],
    // 9. 一长边固定、两短边固定、一长边简支 (F-F-S-F)
    ffsf: [
      [0.0535, 0.0120, 0.1045, 0.0720, 0.00425],
      [0.0450, 0.0155, 0.0942, 0.0702, 0.00362],
      [0.0368, 0.0182, 0.0835, 0.0675, 0.00298],
      [0.0296, 0.0195, 0.0730, 0.0638, 0.00240],
      [0.0242, 0.0192, 0.0645, 0.0588, 0.00188],
      [0.0199, 0.0181, 0.0577, 0.0526, 0.00143]
    ]
  };

  var SLAB_BC_LABELS = {
    ssss: "四边简支",
    fsss: "一长边固定、三边简支",
    ffss: "两邻边固定、两邻边简支",
    fsfs: "两对边（长边）固定、两短边简支",
    fffs: "三边固定、一短边简支",
    ffff: "四边固定",
    custom: "自定义边界（点击图上四边）"
  };

  var EDGE_LABEL = { fixed: "固结", pin: "铰接", free: "自由" };
  var EDGE_SHORT = { fixed: "固", pin: "铰", free: "自" };

  var BEAM_BC_LABELS = {
    simply:      "简支梁",
    fixed_pin:   "一端固结、一端铰接",
    fixed_fixed: "两端固结梁",
    cantilever:  "悬臂梁",
    continuous:  "连续梁"
  };

  function edgesFromPreset(bc) {
    if (bc === "ssss") { return { top: "pin", right: "pin", bottom: "pin", left: "pin" }; }
    if (bc === "fsss") { return { top: "fixed", right: "pin", bottom: "pin", left: "pin" }; }
    if (bc === "ffss") { return { top: "fixed", right: "pin", bottom: "pin", left: "fixed" }; }
    if (bc === "fsfs") { return { top: "fixed", right: "pin", bottom: "fixed", left: "pin" }; }
    if (bc === "fffs") { return { top: "fixed", right: "pin", bottom: "fixed", left: "fixed" }; }
    return { top: "fixed", right: "fixed", bottom: "fixed", left: "fixed" };
  }

  function presetFromEdges(e) {
    if (e.top === "free" || e.right === "free" || e.bottom === "free" || e.left === "free") { return "custom"; }
    var fL = (e.top === "fixed" ? 1 : 0) + (e.bottom === "fixed" ? 1 : 0);
    var fS = (e.left === "fixed" ? 1 : 0) + (e.right === "fixed" ? 1 : 0);
    if (fL === 0 && fS === 0) { return "ssss"; }
    if (fL === 1 && fS === 0) { return "fsss"; }
    if (fL === 1 && fS === 1) { return "ffss"; }
    if (fL === 2 && fS === 0) { return "fsfs"; }
    if (fL === 2 && fS === 1) { return "fffs"; }
    if (fL === 2 && fS === 2) { return "ffff"; }
    return "custom";
  }

  function isSlabStable(e) {
    var nFix = (e.top === "fixed" ? 1 : 0) + (e.right === "fixed" ? 1 : 0) + (e.bottom === "fixed" ? 1 : 0) + (e.left === "fixed" ? 1 : 0);
    if (nFix >= 1) { return true; }
    return (e.top !== "free" && e.bottom !== "free") || (e.left !== "free" && e.right !== "free");
  }

  function cycleEdgeState(edges, key) {
    var order = ["fixed", "pin", "free"];
    var cur = edges[key] || "fixed";
    var idx = order.indexOf(cur);
    for (var step = 1; step <= 3; step++) {
      var cand = Object.assign({}, edges);
      cand[key] = order[(idx + step) % 3];
      if (isSlabStable(cand)) { return cand; }
    }
    return edges;
  }

  function beamEndsFromPreset(bc) {
    if (bc === "simply") { return { bcL: "pin", bcR: "pin" }; }
    if (bc === "fixed_pin") { return { bcL: "fixed", bcR: "pin" }; }
    if (bc === "fixed_fixed") { return { bcL: "fixed", bcR: "fixed" }; }
    if (bc === "cantilever") { return { bcL: "fixed", bcR: "free" }; }
    return { bcL: "pin", bcR: "pin" };
  }

  function beamPresetFromEnds(bcL, bcR, isCont) {
    if (isCont) { return "continuous"; }
    if (bcL === "pin" && bcR === "pin") { return "simply"; }
    if (bcL === "fixed" && bcR === "fixed") { return "fixed_fixed"; }
    if ((bcL === "fixed" && bcR === "pin") || (bcL === "pin" && bcR === "fixed")) { return "fixed_pin"; }
    return "cantilever";
  }

  function cycleBeamEnd(p, which) {
    var order = ["pin", "fixed", "free"];
    var isCont = (p.bc === "continuous");
    var curL = p.bcL || "pin", curR = p.bcR || "pin";
    var cur = (which === "left") ? curL : curR;
    var next = order[(order.indexOf(cur) + 1) % 3];
    if (which === "left") { curL = next; } else { curR = next; }
    // 力学稳定性守卫
    if (!isCont) {
      if (curL === "free" && curR !== "fixed") { curR = "fixed"; }
      if (curR === "free" && curL !== "fixed") { curL = "fixed"; }
      p.bcL = curL; p.bcR = curR;
      p.bc = beamPresetFromEnds(curL, curR, false);
    } else {
      var sp = clamp(Math.round(num(p.spans, 3)), 2, 5);
      // 2跨连续梁不能两端同时自由（否则仅剩1个中铰支座，机构失稳）
      if (sp === 2 && curL === "free" && curR === "free") {
        if (which === "left") { curR = "pin"; } else { curL = "pin"; }
      }
      p.bcL = curL; p.bcR = curR;
    }
  }

  /* ==================== 2. 通用辅助工具 ==================== */

  function num(v, d) {
    var n = parseFloat(v);
    return isFinite(n) ? n : d;
  }
  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }
  function fx(v, d) {
    if (!isFinite(v)) { return "—"; }
    return Number(v).toFixed(d == null ? 2 : d);
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function concOf(g) { return CONC[String(g || "C30").toUpperCase()] || CONC.C30; }
  function rebarOf(g) { return REBAR[String(g || "HRB400").toUpperCase()] || REBAR.HRB400; }
  function envOf(e) { return ENV_INFO[String(e || "1")] || ENV_INFO["1"]; }

  // 界限相对受压区高度 ξb（GB50010 §6.2.7）
  function calcXiB(cc, rb) {
    var ecu = Math.min(0.0033, 0.0033 - Math.max(0, cc.fcu - 50) * 1e-5);
    return cc.b1 / (1 + rb.fy / (rb.Es * ecu));
  }

  // 最小配筋率 ρmin（GB50010 表8.5.1；GB50010-2020/GB55002 略有从严选项）
  function calcRhoMinFlex(cc, rb, code) {
    var strict = (code === "GB50010-2020");
    var base = strict ? 0.0022 : 0.0020;
    var k = strict ? 0.48 : 0.45;
    return Math.max(base, k * cc.ft / rb.fy);
  }

  // 钢筋直径目录与范围筛选
  var BEAM_DIAS = [12, 14, 16, 18, 20, 22, 25, 28, 32];
  var SLAB_DIAS = [6, 8, 10, 12, 14, 16];
  var COL_DIAS  = [12, 14, 16, 18, 20, 22, 25, 28, 32];
  var SLAB_SPACINGS = [200, 180, 160, 150, 140, 120, 100, 80];

  function filterDias(catalog, minD, maxD) {
    var lo = Math.min(num(minD, catalog[0]), num(maxD, catalog[catalog.length - 1]));
    var hi = Math.max(num(minD, catalog[0]), num(maxD, catalog[catalog.length - 1]));
    var out = catalog.filter(function (d) { return d >= lo - 1e-6 && d <= hi + 1e-6; });
    return out.length ? out : [catalog[0]];
  }

  // 依据 GB 50010 §9.2.1（梁） / §9.3.1（柱）排布单排或多排纵筋（一般不超过 3 排）
  function layoutMultiRowBars(n, d, b, c, dStir, opts) {
    opts = opts || {};
    var isTop = !!opts.isTop;
    var isCol = !!opts.isCol;
    var maxRows = opts.maxRows || 3;
    // 规范最小水平净距：柱 >= max(50, d)；梁上部 >= max(30, 1.5d)；梁下部 >= max(25, d)
    var snMin = isCol ? Math.max(50, d) : (isTop ? Math.max(30, 1.5 * d) : Math.max(25, d));
    // 多排上下排最小竖向净距：梁 >= max(25, d)，柱 >= max(30, d)
    var svMin = isCol ? Math.max(30, d) : Math.max(25, d);
    var bNet = Math.max(d, b - 2 * c - 2 * dStir);
    var nMax1 = Math.floor((bNet + snMin + 1e-9) / (d + snMin));
    if (nMax1 < 1) { nMax1 = 1; }

    var rows = Math.ceil(n / nMax1);
    var rowCounts = [];
    if (rows === 1) {
      rowCounts = [n];
    } else if (rows === 2) {
      var r1 = Math.min(nMax1, n);
      var r2 = n - r1;
      // 尽量避免内排仅 1 根不对称：如 5 根 4/1 -> 3/2
      if (r2 === 1 && r1 >= 3) { r1 -= 1; r2 += 1; }
      rowCounts = [r1, r2];
    } else {
      var capRows = Math.min(rows, maxRows);
      if (rows > maxRows) {
        // 超 maxRows 上限时仍按外排优先排满（r0 >= r1 >= r2），绝不外排少内排多
        var baseR = Math.floor(n / capRows), remR = n % capRows;
        for (var k = 0; k < capRows; k++) {
          rowCounts.push(baseR + (k < remR ? 1 : 0));
        }
      } else {
        var rem = n;
        for (var k2 = 0; k2 < capRows; k2++) {
          var take = (k2 === capRows - 1) ? rem : Math.min(nMax1, rem);
          rowCounts.push(take);
          rem -= take;
        }
      }
      if (rows <= maxRows && rowCounts.length >= 2 && rowCounts[rowCounts.length - 1] === 1) {
        for (var j = rowCounts.length - 2; j >= 0; j--) {
          if (rowCounts[j] >= 3) {
            rowCounts[j] -= 1;
            rowCounts[rowCounts.length - 1] += 1;
            break;
          }
        }
      }
    }

    // 计算最紧一排的实际水平净距
    var minClear = 999;
    for (var ri = 0; ri < rowCounts.length; ri++) {
      var cnt = rowCounts[ri];
      if (cnt > 1) {
        var cl = (bNet - cnt * d) / (cnt - 1);
        if (cl < minClear) { minClear = cl; }
      }
    }
    var rowsOk = rows <= maxRows;
    var clearOk = rowsOk && (minClear + 1e-6 >= snMin) && (nMax1 >= 2 || n === 1);

    // 精确计算多排钢筋合力点距受拉/受压边缘距离 as
    var sumNY = 0, sumN = 0, pitchV = d + svMin;
    for (var rk = 0; rk < rowCounts.length; rk++) {
      var yk = c + dStir + d / 2 + rk * pitchV;
      sumNY += rowCounts[rk] * yk;
      sumN += rowCounts[rk];
    }
    var asDist = sumN > 0 ? (sumNY / sumN) : (c + dStir + d / 2);

    // 22G101 平法排布格式（从上到下：梁下部为 内排/外排 如 2/4；梁上部为 外排/内排 如 4/2）
    var pingfaRows = "";
    if (rowCounts.length > 1) {
      var dispArr = (isTop || isCol) ? rowCounts.slice() : rowCounts.slice().reverse();
      pingfaRows = dispArr.join("/");
    }

    return {
      n: n, d: d, rows: rows, maxRows: maxRows, rowCounts: rowCounts,
      nMax1: nMax1, snMin: snMin, svMin: svMin, clear: minClear,
      asDist: asDist, pingfaRows: pingfaRows,
      rowsOk: rowsOk, clearOk: clearOk, layoutOk: rowsOk && clearOk
    };
  }

  function makeBarResult(n, d, rb, layout) {
    var area = n * Math.PI * d * d / 4;
    var baseTxt = n + rb.tag + d;
    var fullTxt = layout.pingfaRows ? (baseTxt + " " + layout.pingfaRows) : baseTxt;
    return {
      n: n, d: d, area: area,
      rows: layout.rows, maxRows: layout.maxRows, rowCounts: layout.rowCounts,
      nMax1: layout.nMax1, snMin: layout.snMin, svMin: layout.svMin,
      clear: layout.clear, asDist: layout.asDist, pingfaRows: layout.pingfaRows,
      rowsOk: layout.rowsOk, clearOk: layout.clearOk, layoutOk: layout.layoutOk,
      shortText: baseTxt, text: fullTxt
    };
  }

  // 自动选配梁纵筋（严格限定直径范围 [minDia, maxDia]，按规范间距排 1~3 排）
  function autoPickBeamBars(asNeed, b, c, dStir, rb, opts) {
    opts = opts || {};
    var dias = filterDias(BEAM_DIAS, opts.minDia, opts.maxDia);
    var minArea = 2 * Math.PI * dias[0] * dias[0] / 4;
    var need = Math.max(asNeed, minArea);
    var best = null;
    for (var i = 0; i < dias.length; i++) {
      var d = dias[i];
      var a1 = Math.PI * d * d / 4;
      var nReq = Math.max(2, Math.ceil(need / a1 - 1e-9));
      var lay = layoutMultiRowBars(nReq, d, b, c, dStir, { isTop: !!opts.isTop, isCol: false, maxRows: 3 });
      var area = nReq * a1;
      // 优先级：满足≤3排且净距合规 > 排数更少（1排最优、2排次之、3排再次） > 用钢更省
      var rowWeight = lay.rows === 1 ? 1.00 : (lay.rows === 2 ? 1.12 : (lay.rows === 3 ? 1.28 : 5.0 + lay.rows));
      var score = area * rowWeight + (lay.layoutOk ? 0 : 1e7);
      if (!best || score < best.score) {
        best = makeBarResult(nReq, d, rb, lay);
        best.score = score;
      }
    }
    if (!best) {
      var dFallback = dias[dias.length - 1];
      var layF = layoutMultiRowBars(2, dFallback, b, c, dStir, { isTop: !!opts.isTop, isCol: false, maxRows: 3 });
      best = makeBarResult(2, dFallback, rb, layF);
    }
    return best;
  }

  // 自动选配板钢筋（限定直径范围 [minDia, maxDia]，间距 80~maxSp）
  function autoPickSlabBars(asNeedPerM, maxSp, rb, opts) {
    opts = opts || {};
    var dias = filterDias(SLAB_DIAS, opts.minDia, opts.maxDia);
    var best = null;
    for (var i = 0; i < dias.length; i++) {
      var d = dias[i];
      var a1 = Math.PI * d * d / 4;
      for (var j = 0; j < SLAB_SPACINGS.length; j++) {
        var s = SLAB_SPACINGS[j];
        if (s > maxSp) { continue; }
        var area = a1 * 1000 / s;
        if (area + 1e-6 >= asNeedPerM) {
          var penalty = (s < 100 ? 1.08 : (s > 180 ? 1.03 : 1.0));
          var score = area * penalty;
          if (!best || score < best.score) {
            best = { d: d, s: s, area: area, score: score, text: rb.tag + d + "@" + s };
          }
        }
      }
    }
    if (!best) {
      // 范围内最密规格兜底，若面积仍不足将在 rebarOk 中提示超限
      var dMax = dias[dias.length - 1];
      var sMin = SLAB_SPACINGS[SLAB_SPACINGS.length - 1];
      var aMax = Math.PI * dMax * dMax / 4;
      best = { d: dMax, s: sMin, area: aMax * 1000 / sMin, text: rb.tag + dMax + "@" + sMin };
    }
    return best;
  }

  // 自动选配箍筋
  function autoPickStirrup(asvPerMm, b, h, rbStir) {
    var legs = b >= 350 ? 4 : 2;
    var dias = [8, 10, 12];
    var spMax = h <= 300 ? 150 : (h <= 500 ? 200 : 250);
    var gaps = [200, 150, 120, 100].filter(function (g) { return g <= spMax; });
    if (!gaps.length) { gaps = [150, 100]; }
    var best = null;
    for (var i = 0; i < dias.length; i++) {
      var d = dias[i];
      var asv1 = Math.PI * d * d / 4;
      for (var j = 0; j < gaps.length; j++) {
        var s = gaps[j];
        var ratio = legs * asv1 / s;
        if (ratio + 1e-9 >= asvPerMm) {
          if (!best || ratio < best.ratio) {
            best = { d: d, s: s, legs: legs, ratio: ratio, text: rbStir.tag + d + "@" + s + "(" + legs + "肢)" };
          }
        }
      }
    }
    if (!best) {
      var d0 = 12, s0 = 100, l0 = Math.max(legs, 4);
      best = { d: d0, s: s0, legs: l0, ratio: l0 * Math.PI * d0 * d0 / 4 / s0, text: rbStir.tag + d0 + "@" + s0 + "(" + l0 + "肢)" };
    }
    return best;
  }

  // 自动选配柱单侧纵筋（严格限定直径范围 [minDia, maxDia]，按 GB 50010 §9.3.1 净距 ≥50mm 排 1~3 排）
  function autoPickColSideBars(asSideNeed, b, c, dStir, rb, opts) {
    opts = opts || {};
    var dias = filterDias(COL_DIAS, opts.minDia, opts.maxDia);
    var minArea = 2 * Math.PI * dias[0] * dias[0] / 4;
    var need = Math.max(asSideNeed, minArea);
    var best = null;
    for (var i = 0; i < dias.length; i++) {
      var d = dias[i];
      var a1 = Math.PI * d * d / 4;
      var nReq = Math.max(2, Math.ceil(need / a1 - 1e-9));
      var lay = layoutMultiRowBars(nReq, d, b, c, dStir, { isCol: true, maxRows: 3 });
      var area = nReq * a1;
      var rowWeight = lay.rows === 1 ? 1.00 : (lay.rows === 2 ? 1.15 : (lay.rows === 3 ? 1.32 : 5.0 + lay.rows));
      var score = area * rowWeight + (lay.layoutOk ? 0 : 1e7);
      if (!best || score < best.score) {
        best = makeBarResult(nReq, d, rb, lay);
        best.score = score;
      }
    }
    if (!best) {
      var dF = dias[dias.length - 1];
      var layF = layoutMultiRowBars(2, dF, b, c, dStir, { isCol: true, maxRows: 3 });
      best = makeBarResult(2, dF, rb, layF);
    }
    return best;
  }

  function interpSlabCoeff(bc, lam) {
    var tab = SLAB_TABLE[bc] || SLAB_TABLE.ssss;
    var L = clamp(lam, 0.5, 1.0);
    var idx = 0;
    for (var i = 0; i < SLAB_LAMS.length - 1; i++) {
      if (L >= SLAB_LAMS[i] && L <= SLAB_LAMS[i + 1]) { idx = i; break; }
    }
    var t = (L - SLAB_LAMS[idx]) / (SLAB_LAMS[idx + 1] - SLAB_LAMS[idx]);
    var a = tab[idx], b = tab[idx + 1];
    return {
      mx0: a[0] + (b[0] - a[0]) * t,
      my0: a[1] + (b[1] - a[1]) * t,
      mxSup: a[2] + (b[2] - a[2]) * t,
      mySup: a[3] + (b[3] - a[3]) * t,
      f0: a[4] + (b[4] - a[4]) * t
    };
  }

  // 高斯消元（主元选择），求解小型线性方程组 A·x = b
  function solveLinearSystem(A, b) {
    var n = b.length, i, j, k;
    var M = A.map(function (row, idx) { return row.concat([b[idx]]); });
    for (i = 0; i < n; i++) {
      var piv = i;
      for (j = i + 1; j < n; j++) {
        if (Math.abs(M[j][i]) > Math.abs(M[piv][i])) { piv = j; }
      }
      if (Math.abs(M[piv][i]) < 1e-12) { continue; }
      if (piv !== i) { var tmp = M[i]; M[i] = M[piv]; M[piv] = tmp; }
      var div = M[i][i];
      for (k = i; k <= n; k++) { M[i][k] /= div; }
      for (j = 0; j < n; j++) {
        if (j === i) { continue; }
        var fac = M[j][i];
        if (Math.abs(fac) < 1e-15) { continue; }
        for (k = i; k <= n; k++) { M[j][k] -= fac * M[i][k]; }
      }
    }
    return M.map(function (row) { return row[n]; });
  }

  // 单跨 / 不等跨多跨连续梁精确矩阵位移法（EI=1，长度 m，力 kN，弯矩 kN·m，挠度指标 vEI 单位 kN·m³）
  // 第1参数支持：跨数整数（配合第2参数等跨 L）或各跨跨度数组 [L0, L1, ...]
  function solveBeamAnalysis(spansOrLens, L, q, P, bcL, bcR) {
    var spanLengths;
    if (Array.isArray(spansOrLens) && spansOrLens.length) {
      spanLengths = spansOrLens.slice(0, 5).map(function (v) { return Math.max(0.5, num(v, 6.0)); });
    } else {
      var m0 = clamp(Math.round(spansOrLens || 1), 1, 5);
      var lDef = Math.max(0.5, num(L, 6.0));
      spanLengths = [];
      for (var ii = 0; ii < m0; ii++) { spanLengths.push(lDef); }
    }
    var m = spanLengths.length;
    var totalL = spanLengths.reduce(function (a, b) { return a + b; }, 0);
    var nodeX = [0];
    for (var nx = 0; nx < m; nx++) { nodeX.push(nodeX[nx] + spanLengths[nx]); }
    var nodeXNorm = nodeX.map(function (x) { return x / Math.max(totalL, 1e-6); });

    var nNodes = m + 1;
    var ndof = 2 * nNodes;
    var K = [], F = [];
    for (var r = 0; r < ndof; r++) {
      var row = [];
      for (var c = 0; c < ndof; c++) { row.push(0); }
      K.push(row); F.push(0);
    }

    var elemInfos = [];
    for (var e = 0; e < m; e++) {
      var Le = spanLengths[e];
      var L2 = Le * Le, L3 = Le * Le * Le;
      var ke = [
        [ 12 / L3,  6 / L2, -12 / L3,  6 / L2],
        [  6 / L2,  4 / Le,  -6 / L2,  2 / Le],
        [-12 / L3, -6 / L2,  12 / L3, -6 / L2],
        [  6 / L2,  2 / Le,  -6 / L2,  4 / Le]
      ];
      var isLeftCant = (e === 0 && bcL === "free");
      var isRightCant = (e === m - 1 && bcR === "free");
      var hasMidP = (!isLeftCant && !isRightCant && P > 0);
      var fq = [q * Le / 2, q * L2 / 12, q * Le / 2, -q * L2 / 12];
      var fp = hasMidP ? [P / 2, P * Le / 8, P / 2, -P * Le / 8] : [0, 0, 0, 0];
      var fe = [fq[0] + fp[0], fq[1] + fp[1], fq[2] + fp[2], fq[3] + fp[3]];
      elemInfos.push({ L: Le, ke: ke, fe: fe, hasMidP: hasMidP, isLeftCant: isLeftCant, isRightCant: isRightCant });
      var map = [2 * e, 2 * e + 1, 2 * (e + 1), 2 * (e + 1) + 1];
      for (var a = 0; a < 4; a++) {
        F[map[a]] += fe[a];
        for (var b2 = 0; b2 < 4; b2++) { K[map[a]][map[b2]] += ke[a][b2]; }
      }
      // 悬臂自由端集中力加在自由端节点
      if (isLeftCant && P > 0) { F[0] += P; }
      if (isRightCant && P > 0) { F[2 * m] += P; }
    }

    // 施加边界约束
    var fixedDofs = {};
    if (bcL === "fixed") { fixedDofs[0] = true; fixedDofs[1] = true; }
    else if (bcL === "pin") { fixedDofs[0] = true; }
    for (var ni = 1; ni < m; ni++) { fixedDofs[2 * ni] = true; } // 中间支座均为竖向铰支
    if (bcR === "fixed") { fixedDofs[2 * m] = true; fixedDofs[2 * m + 1] = true; }
    else if (bcR === "pin") { fixedDofs[2 * m] = true; }

    var freeIdx = [];
    for (var d = 0; d < ndof; d++) { if (!fixedDofs[d]) { freeIdx.push(d); } }
    var u = new Array(ndof).fill(0);
    if (freeIdx.length) {
      var Kr = freeIdx.map(function (ri) { return freeIdx.map(function (ci) { return K[ri][ci]; }); });
      var Fr = freeIdx.map(function (ri) { return F[ri]; });
      var ur = solveLinearSystem(Kr, Fr);
      for (var fi = 0; fi < freeIdx.length; fi++) { u[freeIdx[fi]] = ur[fi] || 0; }
    }

    // 逐跨采样弯矩、剪力、挠度（每跨 20 等分）
    var maxPosM = 0, maxNegM = 0, maxV = 0, maxDeflEI = 0;
    var samples = []; // { xNorm: 0..1, M: kN·m }
    var spanStats = [];
    var NS = 20;
    for (var e2 = 0; e2 < m; e2++) {
      var elInfo = elemInfos[e2];
      var Le2 = elInfo.L, ke2 = elInfo.ke;
      var ue = [u[2 * e2], u[2 * e2 + 1], u[2 * (e2 + 1)], u[2 * (e2 + 1) + 1]];
      var fend = [0, 0, 0, 0];
      for (var r2 = 0; r2 < 4; r2++) {
        var sv = 0;
        for (var c2 = 0; c2 < 4; c2++) { sv += ke2[r2][c2] * ue[c2]; }
        fend[r2] = sv - elInfo.fe[r2];
      }
      var Ra = -fend[0];
      var Ma = fend[1];
      var spPosM = 0, spNegM = 0, spDeflEI = 0;
      for (var k2 = 0; k2 <= NS; k2++) {
        if (e2 > 0 && k2 === 0) { continue; }
        var xi = k2 / NS;
        var x = xi * Le2;
        var Pdrop = (elInfo.hasMidP && x > Le2 * 0.5) ? P : 0;
        var PtipL = (elInfo.isLeftCant && P > 0 && x > 0) ? P : 0;
        var Vx = Ra - q * x - Pdrop - PtipL;
        var Mx = Ma + Ra * x - 0.5 * q * x * x - (elInfo.hasMidP && x > Le2 * 0.5 ? P * (x - Le2 * 0.5) : 0) - (elInfo.isLeftCant && P > 0 ? P * x : 0);
        // Hermite 齐次挠度 + 固端特解挠度（EI=1）
        var h1 = 1 - 3 * xi * xi + 2 * xi * xi * xi;
        var h2 = Le2 * (xi - 2 * xi * xi + xi * xi * xi);
        var h3 = 3 * xi * xi - 2 * xi * xi * xi;
        var h4 = Le2 * (-xi * xi + xi * xi * xi);
        var vh = h1 * ue[0] + h2 * ue[1] + h3 * ue[2] + h4 * ue[3];
        var vpq = q * x * x * (Le2 - x) * (Le2 - x) / 24;
        var xmin = Math.min(x, Le2 - x);
        var vpp = elInfo.hasMidP ? (P * (3 * Le2 * xmin * xmin - 4 * xmin * xmin * xmin) / 48) : 0;
        var vx = Math.abs(vh + vpq + vpp);

        if (Mx > spPosM) { spPosM = Mx; }
        if (-Mx > spNegM) { spNegM = -Mx; }
        if (vx > spDeflEI) { spDeflEI = vx; }
        if (Mx > maxPosM) { maxPosM = Mx; }
        if (-Mx > maxNegM) { maxNegM = -Mx; }
        if (Math.abs(Vx) > maxV) { maxV = Math.abs(Vx); }
        if (vx > maxDeflEI) { maxDeflEI = vx; }
        samples.push({ xNorm: (nodeX[e2] + x) / Math.max(totalL, 1e-6), M: Mx });
      }
      spanStats.push({
        index: e2, L: Le2, maxPosM: spPosM, maxNegM: spNegM, maxDeflEI: spDeflEI,
        isCant: elInfo.isLeftCant || elInfo.isRightCant
      });
    }
    return {
      spans: m, spanLengths: spanLengths, totalL: totalL, nodeXNorm: nodeXNorm, spanStats: spanStats,
      bcL: bcL, bcR: bcR,
      maxPosM: maxPosM, maxNegM: maxNegM, maxV: maxV, maxDeflEI: maxDeflEI,
      samples: samples, hasFreeEnd: (bcL === "free" || bcR === "free")
    };
  }

  // 四边任意边界（固结 / 铰接 / 自由）双向板求解器
  function solveSlabEdges(edges, lx, ly, qd, qkComb, qqComb) {
    var top = edges.top || "fixed", bot = edges.bottom || "fixed";
    var left = edges.left || "fixed", right = edges.right || "fixed";
    var freeL = (top === "free" ? 1 : 0) + (bot === "free" ? 1 : 0);
    var freeS = (left === "free" ? 1 : 0) + (right === "free" ? 1 : 0);
    var nFree = freeL + freeS;
    var fL = (top === "fixed" ? 1 : 0) + (bot === "fixed" ? 1 : 0);
    var fS = (left === "fixed" ? 1 : 0) + (right === "fixed" ? 1 : 0);
    var nu = 0.2;
    var lam = clamp(lx / ly, 0.5, 1.0);
    var desc = "四边[" + EDGE_SHORT[top] + "/" + EDGE_SHORT[right] + "/" + EDGE_SHORT[bot] + "/" + EDGE_SHORT[left] + "]";

    // 情况 1：四边均支承（无自由边），精确 9 种弹性查表
    if (nFree === 0) {
      var keyMap = {
        "0,0": "ssss", "1,0": "fsss", "0,1": "sfss",
        "1,1": "ffss", "2,0": "fsfs", "0,2": "sfsf",
        "2,1": "fffs", "1,2": "ffsf", "2,2": "ffff"
      };
      var key = keyMap[fL + "," + fS] || "ffff";
      var c = interpSlabCoeff(key, lam);
      c.mxNu = c.mx0 + nu * c.my0;
      c.myNu = c.my0 + nu * c.mx0;
      return {
        mode: "twoway", coeff: c, isCantilever: false, deflSpan: lx,
        Mx: c.mxNu * qd * lx * lx,
        My: c.myNu * qd * lx * lx,
        MxSup: c.mxSup * qd * lx * lx,
        MySup: c.mySup * qd * lx * lx,
        Mxk: c.mxNu * qkComb * lx * lx,
        Mxq: c.mxNu * qqComb * lx * lx,
        Vd: 0.5 * qd * lx * (1 - 0.25 * lam),
        formulaDesc: "弹性双向板查表（" + desc + "，λ=" + fx(lam, 3) + "，ν=0.2）"
      };
    }

    // 情况 2：三边支承 + 一边自由（按静力计算手册三边支承板系数平滑插值）
    if (nFree === 1) {
      var tLam = (lam - 0.5) / 0.5; // 0..1
      var fixFrac = (fL + fS) / 3;
      var mx0, my0, mxSup, mySup, f0;
      if (freeL === 1) {
        // 一长边自由，两短边+对侧长边支承
        var mxPin = 0.024 + 0.026 * tLam, mxFix = 0.014 + 0.015 * tLam;
        var myPin = 0.088 + 0.024 * tLam, myFix = 0.032 + 0.014 * tLam;
        mx0 = mxPin * (1 - fixFrac) + mxFix * fixFrac;
        my0 = myPin * (1 - fixFrac) + myFix * fixFrac;
        mxSup = fL > 0 ? (0.062 + 0.048 * tLam) : 0;
        mySup = fS > 0 ? (0.072 + 0.020 * tLam) * (fS === 2 ? 1.0 : 1.08) : 0;
        f0 = (0.0098 + 0.0028 * tLam) * (1 - fixFrac) + (0.0030 + 0.0016 * tLam) * fixFrac;
      } else {
        // 一短边自由，两长边+对侧短边支承
        var mxPin2 = 0.114 - 0.018 * tLam, mxFix2 = 0.042 - 0.006 * tLam;
        var myPin2 = 0.016 + 0.018 * tLam, myFix2 = 0.010 + 0.010 * tLam;
        mx0 = mxPin2 * (1 - fixFrac) + mxFix2 * fixFrac;
        my0 = myPin2 * (1 - fixFrac) + myFix2 * fixFrac;
        mxSup = fL > 0 ? (0.084 - 0.006 * tLam) * (fL === 2 ? 1.0 : 1.15) : 0;
        mySup = fS > 0 ? (0.056 + 0.014 * tLam) : 0;
        f0 = (0.0124 - 0.0016 * tLam) * (1 - fixFrac) + (0.0027 - 0.0003 * tLam) * fixFrac;
      }
      var c3 = { mx0: mx0, my0: my0, mxNu: mx0 + nu * my0, myNu: my0 + nu * mx0, mxSup: mxSup, mySup: mySup, f0: f0 };
      return {
        mode: "twoway", coeff: c3, isCantilever: false, deflSpan: lx,
        Mx: c3.mxNu * qd * lx * lx, My: c3.myNu * qd * lx * lx,
        MxSup: c3.mxSup * qd * lx * lx, MySup: c3.mySup * qd * lx * lx,
        Mxk: c3.mxNu * qkComb * lx * lx, Mxq: c3.mxNu * qqComb * lx * lx,
        Vd: 0.55 * qd * lx,
        formulaDesc: "三边支承一边自由板（" + desc + "，λ=" + fx(lam, 3) + "）"
      };
    }

    // 情况 3：两对边自由 -> 退化为精确单向板
    if (nFree === 2 && (freeL === 2 || freeS === 2)) {
      var Lspan = (freeS === 2) ? lx : ly;
      var bcA = (freeS === 2) ? top : left;
      var bcB = (freeS === 2) ? bot : right;
      var bmD = solveBeamAnalysis(1, Lspan, qd, 0, bcA, bcB);
      var bmK = solveBeamAnalysis(1, Lspan, qkComb, 0, bcA, bcB);
      var bmQ = solveBeamAnalysis(1, Lspan, qqComb, 0, bcA, bcB);
      return {
        mode: "oneway_equiv", coeff: null, isCantilever: false, deflSpan: Lspan,
        deflEI: bmK.maxDeflEI,
        Mx: Math.max(bmD.maxPosM, bmD.maxNegM), My: 0,
        MxSup: bmD.maxNegM, MySup: 0,
        Mxk: Math.max(bmK.maxPosM, bmK.maxNegM), Mxq: Math.max(bmQ.maxPosM, bmQ.maxNegM),
        Vd: bmD.maxV,
        formulaDesc: "两对边自由，按单向板计算（" + desc + "，有效跨度 " + fx(Lspan, 2) + "m）"
      };
    }

    // 情况 4：两邻边自由（角部悬挑双向板）
    if (nFree === 2) {
      var c2 = {
        mx0: 0.045, my0: 0.032, mxNu: 0.0514, myNu: 0.041,
        mxSup: fL > 0 ? (0.24 + 0.08 * lam) : 0,
        mySup: fS > 0 ? (0.18 + 0.06 * lam) : 0,
        f0: 0.032 + 0.010 * lam
      };
      var mCtrlD = Math.max(c2.mxSup, c2.mySup, c2.mxNu) * qd * lx * lx;
      var mCtrlK = Math.max(c2.mxSup, c2.mySup, c2.mxNu) * qkComb * lx * lx;
      var mCtrlQ = Math.max(c2.mxSup, c2.mySup, c2.mxNu) * qqComb * lx * lx;
      return {
        mode: "twoway", coeff: c2, isCantilever: true, deflSpan: lx,
        Mx: mCtrlD, My: Math.max(c2.mySup, c2.myNu) * qd * lx * lx,
        MxSup: c2.mxSup * qd * lx * lx, MySup: c2.mySup * qd * lx * lx,
        Mxk: mCtrlK, Mxq: mCtrlQ,
        Vd: 0.85 * qd * lx,
        formulaDesc: "两邻边支承两邻边自由角板（" + desc + "，上部负筋为主，悬挑挠度按 2lx 控制）"
      };
    }

    // 情况 5：三边自由 + 一边固结 -> 单向悬臂板
    var Lc = (fL === 1) ? lx : ly;
    var bmCD = solveBeamAnalysis(1, Lc, qd, 0, "fixed", "free");
    var bmCK = solveBeamAnalysis(1, Lc, qkComb, 0, "fixed", "free");
    var bmCQ = solveBeamAnalysis(1, Lc, qqComb, 0, "fixed", "free");
    return {
      mode: "oneway_equiv", coeff: null, isCantilever: true, deflSpan: Lc,
      deflEI: bmCK.maxDeflEI,
      Mx: bmCD.maxNegM, My: 0, MxSup: bmCD.maxNegM, MySup: 0,
      Mxk: bmCK.maxNegM, Mxq: bmCQ.maxNegM, Vd: bmCD.maxV,
      formulaDesc: "三边自由一边固结，按单向悬臂板计算（悬挑长 " + fx(Lc, 2) + "m，M=q·l²/2）"
    };
  }

  // 正截面单筋/双筋/T形受弯配筋通用内核（支持抗震受压区高度限值 xiLim）
  function solveFlexSection(M_kNm, b, h, h0, asP, cc, rb, xiLim, bf, hf) {
    var M = Math.abs(M_kNm) * 1e6; // N·mm
    var a1fc = cc.a1 * cc.fc;
    var isT = (bf > b && hf > 0);
    var tType = 0; // 0: rect, 1: T-type I, 2: T-type II
    var alphaS = 0, xi = 0, x = 0, asCalc = 0, asComp = 0;
    var alphaSmax = xiLim * (1 - 0.5 * xiLim);
    var isDouble = false, overMax = false;

    var Mf = 0, M1 = 0, M2 = M, MuLim = 0, bEff = b;
    if (M <= 1e-3) {
      return { M: 0, isT: isT, tType: isT ? 1 : 0, bEff: b, Mf: 0, M1: 0, M2: 0, MuLim: 0, alphaS: 0, alphaSmax: alphaSmax, xiLim: xiLim, xi: 0, x: 0, asCalc: 0, asComp: 0, isDouble: false, overMax: false };
    }

    if (isT) {
      Mf = a1fc * bf * hf * (h0 - hf / 2);
      if (M <= Mf) {
        tType = 1; bEff = bf; M2 = M;
        alphaS = M / (a1fc * bf * h0 * h0);
        MuLim = a1fc * bf * h0 * h0 * alphaSmax;
        if (alphaS <= alphaSmax) {
          xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS));
          x = xi * h0;
          asCalc = a1fc * bf * x / rb.fy;
        } else {
          isDouble = true;
          xi = xiLim; x = xiLim * h0;
          asComp = (M - MuLim) / (rb.fyp * Math.max(h0 - asP, 20));
          asCalc = (a1fc * bf * x + rb.fyp * asComp) / rb.fy;
        }
      } else {
        tType = 2; bEff = b;
        M1 = a1fc * (bf - b) * hf * (h0 - hf / 2);
        M2 = M - M1;
        alphaS = M2 / (a1fc * b * h0 * h0);
        MuLim = a1fc * b * h0 * h0 * alphaSmax;
        if (alphaS <= alphaSmax) {
          xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS));
          x = xi * h0;
          asCalc = (a1fc * b * x + a1fc * (bf - b) * hf) / rb.fy;
        } else {
          isDouble = true;
          xi = xiLim; x = xiLim * h0;
          asComp = (M2 - MuLim) / (rb.fyp * Math.max(h0 - asP, 20));
          asCalc = (a1fc * b * x + a1fc * (bf - b) * hf + rb.fyp * asComp) / rb.fy;
        }
      }
    } else {
      bEff = b; M2 = M;
      alphaS = M / (a1fc * b * h0 * h0);
      MuLim = a1fc * b * h0 * h0 * alphaSmax;
      if (alphaS <= alphaSmax) {
        xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS));
        x = xi * h0;
        asCalc = a1fc * b * x / rb.fy;
      } else {
        isDouble = true;
        xi = xiLim; x = xiLim * h0;
        asComp = (M - MuLim) / (rb.fyp * Math.max(h0 - asP, 20));
        asCalc = (a1fc * b * x + rb.fyp * asComp) / rb.fy;
      }
    }
    if (asCalc / Math.max(b * h0, 1e-9) > 0.025 + 1e-6) { overMax = true; }
    return {
      M: M, isT: isT, tType: tType, bEff: bEff, Mf: Mf, M1: M1, M2: M2, MuLim: MuLim,
      alphaS: alphaS, alphaSmax: alphaSmax, xiLim: xiLim,
      xi: xi, x: x, asCalc: asCalc, asComp: asComp, isDouble: isDouble, overMax: overMax
    };
  }

  // 受弯构件短期刚度 Bs、长期刚度 B 与最大裂缝宽度 wmax（GB 50010 §7.1 & §7.2）
  function solveServiceFlex(opts) {
    // opts: { Mk_kNm, Mq_kNm, b, h, h0, bf, hf, c, dBar, asProv, asCompProv, cc, rb, alphaCr }
    var Mk = Math.abs(opts.Mk_kNm) * 1e6;
    var Mq = Math.abs(opts.Mq_kNm) * 1e6;
    var b = opts.b, h = opts.h, h0 = opts.h0;
    var bf = (opts.bf && opts.bf > b && opts.hf > 0) ? opts.bf : b;
    var hf = (bf > b) ? opts.hf : 0;
    var As = Math.max(opts.asProv, 1e-6);
    var Asp = Math.max(opts.asCompProv || 0, 0);
    var cc = opts.cc, rb = opts.rb;

    var alphaE = rb.Es / cc.Ec;
    var rho = As / (b * h0);
    var rhoP = Asp / (b * h0);
    var gammaFp = (bf > b && hf > 0) ? ((bf - b) * Math.min(hf, 0.2 * h0)) / (b * h0) : 0;

    // 有效受拉混凝土截面积 Ate = 0.5bh（GB50010 §7.1.2）
    var Ate = 0.5 * b * h;
    var rhoTeRaw = As / Ate;
    var rhoTe = clamp(rhoTeRaw, 0.01, 0.10);

    // 荷载准永久组合或标准组合下钢筋应力 σsk（GB50010 7.1.4，矩形/T形受弯取 0.87*h0）
    var sigmaSk = Mk > 1e-3 ? (Mk / (0.87 * h0 * As)) : 0;
    var psiRaw = sigmaSk > 1e-6 ? (1.1 - 0.65 * cc.ftk / (rhoTe * sigmaSk)) : 0.2;
    var psi = clamp(psiRaw, 0.2, 1.0);

    // 短期刚度 Bs（GB50010 §7.2.3）
    var denomBs = 1.15 * psi + 0.2 + (6 * alphaE * rho) / (1 + 3.5 * gammaFp);
    var Bs = (rb.Es * As * h0 * h0) / denomBs;
    // 未开裂刚度参考 0.85 Ec I0
    var I0 = b * Math.pow(h, 3) / 12;
    var B0 = 0.85 * cc.Ec * I0;
    if (Mk <= 1e-3) { Bs = B0; }

    // 长期刚度 B（GB50010 §7.2.2）
    var theta = 2.0;
    if (Asp > 0 && As > 0) {
      theta = Math.max(1.6, 2.0 - 0.4 * Math.min(1.0, rhoP / rho));
    }
    var B = (Mk > 1e-3) ? (Bs * Mk / (Mq * (theta - 1) + Mk)) : (B0 / theta);

    // 最大裂缝宽度 wmax（GB50010 §7.1.2）
    var cs = clamp(opts.c, 20, 65);
    var deq = opts.dBar / (rb.nu || 1.0);
    var alphaCr = opts.alphaCr || 1.9;
    var wmax = Mk > 1e-3 ? (alphaCr * psi * (sigmaSk / rb.Es) * (1.9 * cs + 0.08 * deq / rhoTe)) : 0;
    // 开裂弯矩参考 Mcr = γm * ftk * W0
    var Mcr = 1.55 * cc.ftk * (b * h * h / 6) / 1e6; // kN·m

    return {
      alphaE: alphaE, rho: rho, rhoP: rhoP, gammaFp: gammaFp,
      Ate: Ate, rhoTeRaw: rhoTeRaw, rhoTe: rhoTe,
      sigmaSk: sigmaSk, psiRaw: psiRaw, psi: psi,
      denomBs: denomBs, I0: I0, Bs: Bs, B: B, B0: B0, theta: theta,
      cs: cs, deq: deq, alphaCr: alphaCr, wmax: wmax, Mcr: Mcr
    };
  }

  /* ==================== 3. 梁计算引擎 ==================== */

  function defaultBeamParams(codeConc) {
    var strict = codeConc === "GB50010-2020";
    return {
      codeConc: codeConc || "GB50010-2010",
      inputMode: "load", // 'load' | 'force'
      bc: "simply",      // 'simply' | 'fixed_pin' | 'fixed_fixed' | 'cantilever' | 'continuous'
      bcL: "pin",        // 左端边界：'pin' | 'fixed' | 'free'
      bcR: "pin",        // 右端边界：'pin' | 'fixed' | 'free'
      spans: 3,          // 连续梁跨数（2~5）
      spanLengths: [6.0, 6.0, 6.0], // 连续梁各跨跨度 m
      l0: 6.0,           // 单跨计算跨度 m
      gk: 12.0,          // 附加恒载标准值 kN/m
      qk: 10.0,          // 活载标准值 kN/m
      Pk: 0,             // 跨中/悬臂端集中活载标准值 kN
      autoSW: true,      // 自动计入梁自重
      gammaG: strict ? 1.3 : 1.2,
      gammaQ: strict ? 1.5 : 1.4,
      psiQ: 0.5,         // 准永久值系数
      // 直接输入内力模式参数
      Md: 145,           // 弯矩设计值 kN·m
      Mk: 110,           // 弯矩标准值 kN·m
      Mq: 85,            // 弯矩准永久值 kN·m
      Vd: 115,           // 剪力设计值 kN
      // 截面与材料
      b: 250,            // mm
      h: 550,            // mm
      useT: false,       // 是否按T形截面
      bf: 800,           // 翼缘有效宽度 mm
      hf: 120,           // 翼缘厚度 mm
      conc: "C30",
      rebar: "HRB400",
      stirrupGrade: "HPB300",
      env: "1",
      seismic: "none",   // 抗震等级：none | g4 | g3 | g2 | g1
      isEndZone: true,   // 抗震时是否按梁端塑性铰区控制受压区高度（一级0.25/二三级0.35）
      c: 25,             // 保护层厚度 mm
      // 配筋与验算控制
      autoBar: true,
      satisfyDefl: false,  // 选筋同时满足挠度
      satisfyCrack: false, // 选筋同时满足裂缝
      minDia: 14,          // 选筋最小直径 mm
      maxDia: 25,          // 选筋最大直径 mm
      barDia: 20,
      barNum: 3,
      compDia: 14,
      compNum: 2,
      deflDenom: 200,      // 挠度限值分母 l0 / 200
      wLim: 0.30           // 裂缝限值 mm
    };
  }

  function calcBeam(raw) {
    var p = Object.assign(defaultBeamParams(raw && raw.codeConc), raw || {});
    // 若调用方仅指定 bc 预设而未显式指定 bcL/bcR，则同步左右端支承
    if (raw && raw.bc && raw.bc !== "continuous" && raw.bcL === undefined && raw.bcR === undefined) {
      var ends0 = beamEndsFromPreset(raw.bc);
      p.bcL = ends0.bcL; p.bcR = ends0.bcR;
    }
    var isCont = (p.bc === "continuous");
    var spans = isCont ? clamp(Math.round(num(p.spans, 3)), 2, 5) : 1;
    var bcL = p.bcL || "pin", bcR = p.bcR || "pin";
    if (!isCont) {
      if (bcL === "free" && bcR !== "fixed") { bcR = "fixed"; }
      if (bcR === "free" && bcL !== "fixed") { bcL = "fixed"; }
    } else if (spans === 2 && bcL === "free" && bcR === "free") {
      bcR = "pin";
    }
    p.bcL = bcL; p.bcR = bcR; p.spans = spans;

    var cc = concOf(p.conc), rb = rebarOf(p.rebar), rbS = rebarOf(p.stirrupGrade), ev = envOf(p.env);
    var b = Math.max(100, num(p.b, 250));
    var h = Math.max(150, num(p.h, 550));
    var l0 = Math.max(0.5, num(p.l0, 6.0));
    var spanLengths;
    if (isCont) {
      var rawLens = (raw && Array.isArray(raw.spanLengths) && raw.spanLengths.length)
        ? raw.spanLengths
        : ((raw && raw.l0 !== undefined && (!raw.spanLengths || !raw.spanLengths.length)) ? null : p.spanLengths);
      spanLengths = [];
      for (var sl = 0; sl < spans; sl++) {
        var valL = (rawLens && rawLens[sl] != null) ? rawLens[sl] : ((rawLens && rawLens.length) ? rawLens[rawLens.length - 1] : l0);
        spanLengths.push(Math.max(0.5, num(valL, l0)));
      }
      p.spanLengths = spanLengths.slice();
    } else {
      spanLengths = [l0];
    }
    var totalL = spanLengths.reduce(function (a, b2) { return a + b2; }, 0);
    var l0mm = l0 * 1000;
    var c = Math.max(10, num(p.c, 25));
    var bf = p.useT ? Math.max(b, num(p.bf, 800)) : b;
    var hf = p.useT ? clamp(num(p.hf, 120), 0, h * 0.5) : 0;

    // 1. 荷载与弯矩计算值（单跨与不等跨多跨连续梁统一采用精确矩阵位移法）
    var sw = p.autoSW ? (25 * (b / 1000) * (h / 1000)) : 0; // kN/m
    var gkTot = num(p.gk, 0) + sw;
    var qk = num(p.qk, 0);
    var Pk = num(p.Pk, 0);
    var gG = num(p.gammaG, 1.2), gQ = num(p.gammaQ, 1.4), psiQ = clamp(num(p.psiQ, 0.5), 0, 1);

    var qd = gG * gkTot + gQ * qk;
    var qkComb = gkTot + qk;
    var qqComb = gkTot + psiQ * qk;
    var Pd = gQ * Pk;
    var Pq = psiQ * Pk;

    var MdPos = 0, MdNeg = 0, MkCtrl = 0, MqCtrl = 0, Vd = 0;
    var MdCtrl = 0, ctrlSide = "bottom"; // 'bottom' 受拉正弯矩, 'top' 受拉负弯矩
    var mFormulaDesc = "";
    var beamAnaD = null, beamAnaK = null, beamAnaQ = null;
    var hasFreeEnd = false;

    if (p.inputMode === "load") {
      beamAnaD = solveBeamAnalysis(spanLengths, l0, qd, Pd, bcL, bcR);
      beamAnaK = solveBeamAnalysis(spanLengths, l0, qkComb, Pk, bcL, bcR);
      beamAnaQ = solveBeamAnalysis(spanLengths, l0, qqComb, Pq, bcL, bcR);
      MdPos = beamAnaD.maxPosM;
      MdNeg = beamAnaD.maxNegM;
      Vd = beamAnaD.maxV;
      hasFreeEnd = beamAnaD.hasFreeEnd;
      if (MdNeg >= MdPos && MdNeg > 1e-6) {
        MdCtrl = MdNeg; ctrlSide = "top";
        MkCtrl = beamAnaK.maxNegM;
        MqCtrl = beamAnaQ.maxNegM;
      } else {
        MdCtrl = MdPos; ctrlSide = "bottom";
        MkCtrl = beamAnaK.maxPosM;
        MqCtrl = beamAnaQ.maxPosM;
      }
      var endDesc = "左" + EDGE_LABEL[bcL] + "/右" + EDGE_LABEL[bcR];
      if (isCont) {
        var spanStr = spanLengths.map(function (v) { return fx(v, 1); }).join("+");
        mFormulaDesc = spans + "跨连续梁（" + spanStr + "m，" + endDesc + "）：M跨=" + fx(MdPos, 1) + "，M支=" + fx(MdNeg, 1) + " kN·m";
      } else if (bcL === "pin" && bcR === "pin") {
        mFormulaDesc = "M = q·l₀²/8" + (Pk > 0 ? " + P·l₀/4" : "") + "（" + endDesc + "）";
      } else if (hasFreeEnd) {
        mFormulaDesc = "M支 = q·l₀²/2" + (Pk > 0 ? " + P·l₀" : "") + "（悬臂，" + endDesc + "）";
      } else if (bcL === "fixed" && bcR === "fixed") {
        mFormulaDesc = "M支 = q·l₀²/12，M跨 = q·l₀²/24（" + endDesc + "）";
      } else {
        mFormulaDesc = "M支 = q·l₀²/8，M跨 = 9q·l₀²/128（" + endDesc + "）";
      }
    } else {
      MdCtrl = Math.abs(num(p.Md, 145));
      MdPos = MdCtrl;
      MkCtrl = Math.abs(num(p.Mk, 110));
      MqCtrl = Math.abs(num(p.Mq, 85));
      Vd = Math.abs(num(p.Vd, 115));
      ctrlSide = "bottom";
      mFormulaDesc = "直接输入控制截面内力";
    }

    var deflDenom = Math.max(50, num(p.deflDenom, 200));
    // 逐跨找出控制挠度跨（利用比 f_e / [f_e] 最大者；悬挑跨按 2*L_e / denom）
    var ctrlSpanIdx = 0, ctrlSpanDeflEI = 0, deflEffSpan = (p.inputMode === "load" && hasFreeEnd) ? (2 * l0mm) : l0mm;
    if (p.inputMode === "load" && beamAnaK && beamAnaK.spanStats && beamAnaK.spanStats.length) {
      var bestRatio = -1;
      for (var ss = 0; ss < beamAnaK.spanStats.length; ss++) {
        var stItem = beamAnaK.spanStats[ss];
        var effMm = (stItem.isCant ? 2 : 1) * stItem.L * 1000;
        var rVal = stItem.maxDeflEI / Math.max(effMm, 1);
        if (rVal > bestRatio) {
          bestRatio = rVal;
          ctrlSpanIdx = ss;
          ctrlSpanDeflEI = stItem.maxDeflEI;
          deflEffSpan = effMm;
        }
      }
    }
    var deflAllow = deflEffSpan / deflDenom;
    var wLim = Math.max(0.05, num(p.wLim, ev.wLim));

    function evalBeamDefl(B_val) {
      if (p.inputMode === "load" && beamAnaK) {
        return ctrlSpanDeflEI * 1e12 / Math.max(B_val, 1);
      }
      return (5 / 48) * (MkCtrl * 1e6) * l0mm * l0mm / Math.max(B_val, 1);
    }

    // 2. 截面有效高度、正截面配筋与多排自洽迭代（GB50010 §6.2 / GB50011 §6.3.3 & §9.2.1）
    var seismic = SEISMIC_COL[p.seismic] || SEISMIC_COL.none;
    var isEndZone = (p.isEndZone !== false);
    var dStirEst = 8;
    var minDia = Math.min(num(p.minDia, 14), num(p.maxDia, 25));
    var maxDia = Math.max(num(p.minDia, 14), num(p.maxDia, 25));
    var isTopMain = (ctrlSide === "top");
    var asEst = c + dStirEst + (p.autoBar ? clamp(20, minDia, maxDia) / 2 : num(p.barDia, 20) / 2);
    var asP = c + dStirEst + (p.autoBar ? minDia / 2 : num(p.compDia, 14) / 2);
    var h0 = Math.max(50, h - asEst);
    var xiB = calcXiB(cc, rb);
    var xiLim = (isEndZone && seismic.beamXiLim && seismic.beamXiLim > 0) ? Math.min(xiB, seismic.beamXiLim) : xiB;
    var xiLimSeismic = !!(isEndZone && seismic.beamXiLim && xiLim < xiB - 1e-6);
    var a1fc = cc.a1 * cc.fc;
    var effBf = (ctrlSide === "bottom" && p.useT) ? bf : b;
    var effHf = (ctrlSide === "bottom" && p.useT) ? hf : 0;

    var rhoMin = calcRhoMinFlex(cc, rb, p.codeConc);
    var asMin = rhoMin * b * h;
    var rhoMax = 0.025; // GB 50011 §6.3.3 / JGJ 3 §6.3.2：2.5% 最大有效配筋率限值
    var flex, flexOther = null, asDesign = 0, minControlled = false, mainBar, compBar;

    // 迭代至承载力多排形心 as、受压筋形心 as' 与 h0 完全收敛
    for (var iter = 0; iter < 6; iter++) {
      h0 = Math.max(50, h - asEst);
      flex = solveFlexSection(MdCtrl, b, h, h0, asP, cc, rb, xiLim, effBf, effHf);
      flexOther = null;
      if (p.inputMode === "load" && MdPos > 0 && MdNeg > 0) {
        var mOther = (ctrlSide === "top") ? MdPos : MdNeg;
        var oBf = (ctrlSide === "top" && p.useT) ? bf : b;
        var oHf = (ctrlSide === "top" && p.useT) ? hf : 0;
        flexOther = solveFlexSection(mOther, b, h, h0, asP, cc, rb, xiLim, oBf, oHf);
      }
      asDesign = Math.max(flex.asCalc, asMin);
      minControlled = asMin > flex.asCalc;

      if (p.autoBar) {
        mainBar = autoPickBeamBars(asDesign, b, c, dStirEst, rb, { minDia: minDia, maxDia: maxDia, isTop: isTopMain });
      } else {
        var bd = clamp(num(p.barDia, 20), 8, 36);
        var bn = clamp(Math.round(num(p.barNum, 3)), 2, 36);
        var layM = layoutMultiRowBars(bn, bd, b, c, dStirEst, { isTop: isTopMain, isCol: false, maxRows: 3 });
        mainBar = makeBarResult(bn, bd, rb, layM);
      }

      var otherMin = 2 * Math.PI * minDia * minDia / 4;
      var compForXi = 0;
      if (MdCtrl > 1e-4) {
        var cFlange = (flex.isT && flex.tType === 2) ? (a1fc * (effBf - b) * effHf) : 0;
        var bCompXi = (flex.isT && flex.tType === 1) ? effBf : b;
        compForXi = Math.max(0, (rb.fy * mainBar.area - a1fc * bCompXi * xiLim * h0 - cFlange) / Math.max(rb.fyp, 1e-9));
      }
      var botTopSeisNeed = (isEndZone && seismic.beamBotTopMin > 0 && MdCtrl > 1e-4 && (ctrlSide === "top" || p.inputMode === "force"))
        ? (seismic.beamBotTopMin * mainBar.area) : 0;
      var otherNeed = Math.max(flex.asComp, compForXi, botTopSeisNeed, flexOther ? flexOther.asCalc : 0, otherMin);
      if (flexOther) { otherNeed = Math.max(otherNeed, asMin); }
      if (p.autoBar) {
        compBar = autoPickBeamBars(otherNeed, b, c, dStirEst, rb, { minDia: minDia, maxDia: maxDia, isTop: !isTopMain });
      } else {
        var cd = clamp(num(p.compDia, 14), 8, 36);
        var cn = clamp(Math.round(num(p.compNum, 2)), 2, 36);
        var layC = layoutMultiRowBars(cn, cd, b, c, dStirEst, { isTop: !isTopMain, isCol: false, maxRows: 3 });
        compBar = makeBarResult(cn, cd, rb, layC);
      }

      var nextAs = mainBar.asDist;
      var nextAsP = compBar.asDist;
      if (Math.abs(nextAs - asEst) < 0.5 && Math.abs(nextAsP - asP) < 0.5) {
        asEst = nextAs; asP = nextAsP; h0 = Math.max(50, h - asEst);
        break;
      }
      asEst = nextAs; asP = nextAsP;
    }
    // 按最终重心复核一次，确保 asDesign 与实配一致
    h0 = Math.max(50, h - mainBar.asDist);
    asEst = mainBar.asDist;
    asP = compBar.asDist;
    flex = solveFlexSection(MdCtrl, b, h, h0, asP, cc, rb, xiLim, effBf, effHf);
    asDesign = Math.max(flex.asCalc, asMin);
    minControlled = asMin > flex.asCalc;
    if (p.autoBar && mainBar.area + 1e-6 < asDesign) {
      mainBar = autoPickBeamBars(asDesign, b, c, dStirEst, rb, { minDia: minDia, maxDia: maxDia, isTop: isTopMain });
      asEst = mainBar.asDist;
      h0 = Math.max(50, h - asEst);
      flex = solveFlexSection(MdCtrl, b, h, h0, asP, cc, rb, xiLim, effBf, effHf);
      asDesign = Math.max(flex.asCalc, asMin);
      minControlled = asMin > flex.asCalc;
      var compForXi2 = MdCtrl > 1e-4
        ? Math.max(0, (rb.fy * mainBar.area - a1fc * ((flex.isT && flex.tType === 1) ? effBf : b) * xiLim * h0 - ((flex.isT && flex.tType === 2) ? a1fc * (effBf - b) * effHf : 0)) / Math.max(rb.fyp, 1e-9))
        : 0;
      var botTopSeis2 = (isEndZone && seismic.beamBotTopMin > 0 && MdCtrl > 1e-4 && (ctrlSide === "top" || p.inputMode === "force"))
        ? (seismic.beamBotTopMin * mainBar.area) : 0;
      var otherNeed2 = Math.max(flex.asComp, compForXi2, botTopSeis2, flexOther ? flexOther.asCalc : 0, 2 * Math.PI * minDia * minDia / 4);
      if (otherNeed2 > compBar.area + 1e-6) {
        compBar = autoPickBeamBars(otherNeed2, b, c, dStirEst, rb, { minDia: minDia, maxDia: maxDia, isTop: !isTopMain });
        asP = compBar.asDist;
        flex = solveFlexSection(MdCtrl, b, h, h0, asP, cc, rb, xiLim, effBf, effHf);
        asDesign = Math.max(flex.asCalc, asMin);
      }
    }

    // 2.5 可选：选筋自动满足挠度 / 裂缝（在直径范围与 ≤3排、ρeff≤2.5%、x≤ξlim·h0 内寻全局最优解）
    var serviceControlled = false, serviceOptFailed = false, serviceControlLabel = "";
    if (p.autoBar && (p.satisfyDefl || p.satisfyCrack)) {
      var svc0 = solveServiceFlex({
        Mk_kNm: MkCtrl, Mq_kNm: MqCtrl, b: b, h: h, h0: h0,
        bf: effBf, hf: effHf, c: c, dBar: mainBar.d,
        asProv: mainBar.area, asCompProv: compBar.area, cc: cc, rb: rb, alphaCr: 1.9
      });
      var d0Ok = !p.satisfyDefl || (evalBeamDefl(svc0.B) <= deflAllow + 1e-6);
      var c0Ok = !p.satisfyCrack || (svc0.wmax <= wLim + 1e-6);
      if (!d0Ok || !c0Ok) {
        var diasOpt = filterDias(BEAM_DIAS, minDia, maxDia);
        var bestSvc = null;
        for (var oi = 0; oi < diasOpt.length; oi++) {
          var od = diasOpt[oi];
          var oa1 = Math.PI * od * od / 4;
          var probeLay = layoutMultiRowBars(2, od, b, c, dStirEst, { isTop: isTopMain, isCol: false, maxRows: 3 });
          var nMaxAll = Math.min(probeLay.nMax1 * 3, Math.floor((rhoMax * b * h) / oa1));
          var nStart = Math.max(2, Math.ceil(asDesign / oa1 - 1e-9));
          for (var on = nStart; on <= nMaxAll; on++) {
            var candLay = layoutMultiRowBars(on, od, b, c, dStirEst, { isTop: isTopMain, isCol: false, maxRows: 3 });
            if (!candLay.layoutOk) { continue; }
            var candH0 = Math.max(50, h - candLay.asDist);
            var candArea = on * oa1;
            if (candArea / Math.max(b * candH0, 1e-9) > rhoMax + 1e-6) { break; }
            var candFlex = solveFlexSection(MdCtrl, b, h, candH0, asP, cc, rb, xiLim, effBf, effHf);
            var candNeed = Math.max(candFlex.asCalc, asMin);
            if (candArea + 1e-6 < candNeed) { continue; }
            var candXRaw = (rb.fy * candArea - rb.fyp * compBar.area - ((candFlex.isT && candFlex.tType === 2) ? a1fc * (effBf - b) * effHf : 0)) / Math.max(a1fc * ((candFlex.isT && candFlex.tType === 1) ? effBf : b), 1e-9);
            if (MdCtrl > 1e-4 && candXRaw > xiLim * candH0 + 0.5) { continue; }
            var candSvc = solveServiceFlex({
              Mk_kNm: MkCtrl, Mq_kNm: MqCtrl, b: b, h: h, h0: candH0,
              bf: effBf, hf: effHf, c: c, dBar: od,
              asProv: candArea, asCompProv: compBar.area, cc: cc, rb: rb, alphaCr: 1.9
            });
            var okD = !p.satisfyDefl || (evalBeamDefl(candSvc.B) <= deflAllow + 1e-6);
            var okC = !p.satisfyCrack || (candSvc.wmax <= wLim + 1e-6);
            if (okD && okC) {
              var rw = candLay.rows === 1 ? 1.00 : (candLay.rows === 2 ? 1.12 : 1.26);
              var scVal = candArea * rw;
              if (!bestSvc || scVal < bestSvc.score) {
                bestSvc = {
                  bar: makeBarResult(on, od, rb, candLay),
                  h0: candH0, asEst: candLay.asDist, flex: candFlex, asDesign: candNeed, score: scVal
                };
              }
              break; // 该直径更少根数已满足，无需继续加根数
            }
          }
        }
        if (bestSvc) {
          mainBar = bestSvc.bar;
          h0 = bestSvc.h0; asEst = bestSvc.asEst; flex = bestSvc.flex; asDesign = bestSvc.asDesign;
          serviceControlled = true;
          serviceControlLabel = (!d0Ok && !c0Ok) ? "挠度+裂缝控制" : (!d0Ok ? "挠度控制" : "裂缝控制");
        } else {
          serviceOptFailed = true;
        }
      }
    }
    var h0Actual = h0;

    // 3. 实配正截面受弯承载力精确反算（计入双筋受压筋 As' 与真实重心 as'）及抗震最大配筋率双控验算
    var xLim = xiLim * h0;
    var xRaw, xReal, MuProv, shallowCompMode = false;
    if (flex.isT && flex.tType === 2) {
      var Cf = a1fc * (effBf - b) * effHf;
      var MfPart = Cf * (h0 - 0.5 * effHf);
      xRaw = (rb.fy * mainBar.area - rb.fyp * compBar.area - Cf) / Math.max(a1fc * b, 1e-9);
      if (xRaw >= 2 * asP && xRaw <= xLim) {
        xReal = xRaw;
        MuProv = (MfPart + a1fc * b * xReal * (h0 - 0.5 * xReal) + rb.fyp * compBar.area * (h0 - asP)) / 1e6;
      } else if (xRaw < 2 * asP) {
        var xS2 = Math.min(xLim, Math.max(0, (rb.fy * mainBar.area - Cf) / Math.max(a1fc * b, 1e-9)));
        var MuS2 = (MfPart + a1fc * b * xS2 * (h0 - 0.5 * xS2)) / 1e6;
        var MuArm2 = compBar.area > 1e-6 ? ((rb.fy * mainBar.area * Math.max(h0 - asP, 0)) / 1e6) : 0;
        if (MuArm2 >= MuS2) {
          shallowCompMode = true;
          xReal = Math.max(0, xRaw);
          MuProv = MuArm2;
        } else {
          xReal = xS2;
          MuProv = MuS2;
        }
      } else {
        xReal = xLim;
        MuProv = (MfPart + a1fc * b * xLim * (h0 - 0.5 * xLim) + rb.fyp * compBar.area * (h0 - asP)) / 1e6;
      }
    } else {
      var bCap = (flex.isT && flex.tType === 1) ? effBf : b;
      xRaw = (rb.fy * mainBar.area - rb.fyp * compBar.area) / Math.max(a1fc * bCap, 1e-9);
      if (xRaw >= 2 * asP && xRaw <= xLim) {
        xReal = xRaw;
        MuProv = (a1fc * bCap * xReal * (h0 - 0.5 * xReal) + rb.fyp * compBar.area * (h0 - asP)) / 1e6;
      } else if (xRaw < 2 * asP) {
        // 受压区浅（x < 2as'）：按 GB 50010 §6.2.10-4 对受压筋合力点取矩 Mu = fy·As·(h0 - as')，并与不计受压筋的单筋承载力取大
        var xS1 = Math.min(xLim, (rb.fy * mainBar.area) / Math.max(a1fc * bCap, 1e-9));
        var MuS1 = (a1fc * bCap * xS1 * (h0 - 0.5 * xS1)) / 1e6;
        var MuArm1 = compBar.area > 1e-6 ? ((rb.fy * mainBar.area * Math.max(h0 - asP, 0)) / 1e6) : 0;
        if (MuArm1 >= MuS1) {
          shallowCompMode = true;
          xReal = Math.max(0, xRaw);
          MuProv = MuArm1;
        } else {
          xReal = xS1;
          MuProv = MuS1;
        }
      } else {
        xReal = xLim;
        MuProv = (a1fc * bCap * xLim * (h0 - 0.5 * xLim) + rb.fyp * compBar.area * (h0 - asP)) / 1e6;
      }
    }
    var etaM = MdCtrl > 1e-6 ? (MdCtrl / Math.max(MuProv, 1e-9)) : 0;
    var capOk = (MuProv + 1e-6 >= MdCtrl);

    var rhoActual = mainBar.area / (b * h);
    var rhoActualH0 = mainBar.area / (b * h0);
    var rhoCompH0 = compBar.area / (b * h0);
    var rhoMaxSeisSingle = (a1fc * xiLim) / Math.max(rb.fy, 1e-9);
    var rhoMaxSeis = rhoMaxSeisSingle + (rb.fyp / Math.max(rb.fy, 1e-9)) * rhoCompH0;
    var xiLimOk = (MdCtrl <= 1e-4) || (xRaw <= xLim + 0.5);
    var rhoMax25Ok = (rhoActualH0 <= rhoMax + 1e-6);
    var botTopMin = (isEndZone && seismic.beamBotTopMin > 0 && MdCtrl > 1e-4 && (ctrlSide === "top" || p.inputMode === "force")) ? seismic.beamBotTopMin : 0;
    var botTopRatio = compBar.area / Math.max(mainBar.area, 1e-9);
    var botTopOk = !(botTopMin > 0) || (botTopRatio + 1e-6 >= botTopMin);
    var rebarOk = capOk && (mainBar.area + 1e-6 >= asMin);

    // 4. 斜截面受剪计算（GB50010 §6.3）
    var V_N = Vd * 1000;
    var hw = h0 - effHf;
    var hwRatio = hw / b;
    var shearLimCoef = hwRatio <= 4 ? 0.25 : (hwRatio >= 6 ? 0.20 : (0.25 - 0.025 * (hwRatio - 4)));
    var Vmax = shearLimCoef * cc.bc * cc.fc * b * h0 / 1000; // kN
    var shearSecOk = Vd <= Vmax;
    var Vc = 0.7 * cc.ft * b * h0 / 1000; // kN
    var asvCalcPerMm = Math.max(0, (V_N - 0.7 * cc.ft * b * h0) / (rbS.fy * h0));
    var rhoSvMin = 0.24 * cc.ft / rbS.fy;
    var asvMinPerMm = rhoSvMin * b;
    var asvDesignPerMm = Math.max(asvCalcPerMm, asvMinPerMm);
    var stirrup = autoPickStirrup(asvDesignPerMm, b, h, rbS);
    var rhoSvActual = stirrup.ratio / b;
    var VuShear = (0.7 * cc.ft * b * h0 + rbS.fy * stirrup.ratio * h0) / 1000;
    var shearOk = shearSecOk && (VuShear + 1e-6 >= Vd) && (rhoSvActual + 1e-9 >= rhoSvMin);

    // 5. 构造项汇总检查（含排数 ≤ 3 排、抗震受压区高度、抗震最大配筋率与 2.5% 双控、保护层）
    var coverMin = ev.cBeam;
    var coverOk = c >= coverMin;
    var rhoMinOk = rhoActual + 1e-9 >= rhoMin;
    var rhoMaxOk = rhoMax25Ok && xiLimOk;
    var rowsOk = mainBar.rowsOk;
    var clearOk = mainBar.clearOk;
    var detailingOk = coverOk && rhoMinOk && rhoMax25Ok && xiLimOk && botTopOk && mainBar.layoutOk;

    // 6. 挠度与裂缝验算（GB50010 §7.1 & §7.2）
    var svc = solveServiceFlex({
      Mk_kNm: MkCtrl, Mq_kNm: MqCtrl, b: b, h: h, h0: h0,
      bf: effBf, hf: effHf, c: c, dBar: mainBar.d,
      asProv: mainBar.area, asCompProv: compBar.area,
      cc: cc, rb: rb, alphaCr: 1.9
    });

    var defl = evalBeamDefl(svc.B);
    var deflFormula = "";
    if (p.inputMode === "load") {
      if (isCont) { deflFormula = "连续梁位移法控制跨（第" + (ctrlSpanIdx + 1) + "跨，l=" + fx(spanLengths[ctrlSpanIdx], 2) + "m）f = max|v(x)| / B"; }
      else if (bcL === "pin" && bcR === "pin") { deflFormula = "f = 5·qk·l₀⁴ / (384·B)" + (Pk > 0 ? " + Pk·l₀³ / (48·B)" : ""); }
      else if (hasFreeEnd) { deflFormula = "f = qk·l₀⁴ / (8·B)" + (Pk > 0 ? " + Pk·l₀³ / (3·B)" : ""); }
      else if (bcL === "fixed" && bcR === "fixed") { deflFormula = "f = qk·l₀⁴ / (384·B)" + (Pk > 0 ? " + Pk·l₀³ / (192·B)" : ""); }
      else { deflFormula = "f = qk·l₀⁴ / (185·B)" + (Pk > 0 ? " + Pk·l₀³ / (107.3·B)" : ""); }
    } else {
      deflFormula = "f = (5/48)·Mk·l₀² / B";
    }
    var deflOk = defl <= deflAllow + 1e-6;
    var crackOk = svc.wmax <= wLim + 1e-6;

    var checks = [
      { id: "moment", name: "正截面受弯承载力", ok: capOk && rebarOk },
      { id: "shear",  name: "斜截面受剪承载力", ok: shearOk },
      { id: "detail", name: "构造与抗震配筋率（ξlim/2.5%/排布/保护层）", ok: detailingOk },
      { id: "defl",   name: "挠度验算", ok: deflOk },
      { id: "crack",  name: "裂缝宽度验算", ok: crackOk }
    ];
    var failCount = checks.filter(function (k) { return !k.ok; }).length;

    // 工程建议
    var advices = [];
    if (serviceControlled) { advices.push("已按「" + serviceControlLabel + "」自动优选实配纵筋 " + mainBar.text + "，使正常使用验算一次通过。"); }
    if (serviceOptFailed) { advices.push("已勾选满足挠度/裂缝选筋，但在 Φ" + minDia + "~Φ" + maxDia + "、≤3排及 ρeff≤2.5% 约束内无法仅靠增配钢筋满足，建议增大梁高 h。"); }
    if (!rowsOk) { advices.push("当前纵筋需排布 " + mainBar.rows + " 排，已超过一般不超过 3 排的构造限制！建议增大梁宽 b、梁高 h 或放宽最大直径 dmax。"); }
    else if (!clearOk) { advices.push("纵筋水平净距不满足规范最小净距 " + fx(mainBar.snMin, 0) + "mm 要求，建议增大梁宽 b 或选用更大直径。"); }
    else if (mainBar.rows > 1) { advices.push("单排净距不足（单排最多 " + mainBar.nMax1 + " 根），已按规范自动排为 " + mainBar.rows + " 排（" + mainBar.pingfaRows + "），并按实际形心 as=" + fx(asEst, 1) + "mm 折减 h₀=" + fx(h0, 1) + "mm 复核。"); }
    if (flex.isDouble) { advices.push("受压区高度超过限值 ξlim=" + fx(xiLim, 3) + "（" + seismic.label + "），已按双筋截面配置受压纵筋；如条件允许建议适当增大梁高 h。"); }
    if (!capOk || !rebarOk) { advices.push("当前实配纵筋抗弯承载力或面积小于计算需求，请增大直径/根数，或开启「自动选筋」。"); }
    if (!xiLimOk) { advices.push("计入受压筋后的受压区高度 x实=" + fx(Math.max(0, xRaw), 1) + "mm 超过 " + seismic.label + " 限值 ξlim·h₀=" + fx(xLim, 1) + "mm（对应最大配筋率 ρmax,抗震=" + fx(rhoMaxSeis * 100, 2) + "%），建议增配受压筋或增大梁截面。"); }
    if (!rhoMax25Ok) { advices.push("有效配筋率 ρeff = As/(b·h₀) = " + fx(rhoActualH0 * 100, 2) + "% 超过规范 2.50% 上限（GB 50011 §6.3.3），建议加大梁截面尺寸。"); }
    if (!botTopOk) { advices.push("梁端底顶纵筋面积比 As'/As = " + fx(botTopRatio, 2) + " 小于 " + seismic.label + " 限值 " + fx(botTopMin, 2) + "（GB 50011 §6.3.3），建议增大受压/底筋面积。"); }
    if (!shearSecOk) { advices.push("剪力超过截面限制条件 V > " + fx(Vmax, 1) + " kN，必须增大梁截面尺寸或提高混凝土等级。"); }
    if (!coverOk) { advices.push("保护层厚度 c=" + c + "mm 小于 " + ev.label + " 最小要求 " + coverMin + "mm。"); }
    if (!deflOk) { advices.push("挠度超限（" + fx(defl, 2) + " > " + fx(deflAllow, 2) + "mm），最有效措施为增大梁高 h 或勾选「满足挠度」自动增配纵筋。"); }
    if (!crackOk) { advices.push("裂缝宽度超限（" + fx(svc.wmax, 3) + " > " + fx(wLim, 2) + "mm），建议勾选「满足裂缝」自动优选小直径密排钢筋或增大面积。"); }
    if (!advices.length) {
      advices.push(minControlled
        ? "各项承载力及正常使用验算均满足规范要求（纵筋由构造最小配筋率控制）。"
        : "各项承载力、抗震配筋率、构造要求、挠度及裂缝验算均满足规范要求。");
    }

    return {
      memberType: "beam", params: p, cc: cc, rb: rb, rbS: rbS, ev: ev, seismic: seismic, isEndZone: isEndZone,
      geom: { b: b, h: h, l0: l0, l0mm: l0mm, c: c, bf: effBf, hf: effHf, h0: h0, h0Actual: h0Actual, asEst: asEst, asP: asP, spans: spans, spanLengths: spanLengths, totalL: totalL, bcL: bcL, bcR: bcR, isCont: isCont, hasFreeEnd: hasFreeEnd },
      loads: { sw: sw, gkTot: gkTot, qk: qk, Pk: Pk, qd: qd, qkComb: qkComb, qqComb: qqComb, Pd: Pd, Pq: Pq, gammaG: gG, gammaQ: gQ, psiQ: psiQ },
      forces: { MdPos: MdPos, MdNeg: MdNeg, MdCtrl: MdCtrl, MkCtrl: MkCtrl, MqCtrl: MqCtrl, Vd: Vd, ctrlSide: ctrlSide, mFormulaDesc: mFormulaDesc },
      beamAna: beamAnaD,
      flex: flex, flexOther: flexOther, xiB: xiB, xiLim: xiLim, xiLimSeismic: xiLimSeismic, xLim: xLim,
      rebar: {
        rhoMin: rhoMin, rhoMax: rhoMax, rhoMaxSeisSingle: rhoMaxSeisSingle, rhoMaxSeis: rhoMaxSeis,
        asMin: asMin, asDesign: asDesign, minControlled: minControlled,
        serviceControlled: serviceControlled, serviceControlLabel: serviceControlLabel,
        minDia: minDia, maxDia: maxDia,
        mainBar: mainBar, compBar: compBar, rhoActual: rhoActual, rhoActualH0: rhoActualH0, rhoCompH0: rhoCompH0,
        xRaw: xRaw, xReal: xReal, MuProv: MuProv, etaM: etaM, capOk: capOk, shallowCompMode: shallowCompMode,
        botTopMin: botTopMin, botTopRatio: botTopRatio, botTopOk: botTopOk,
        margin: (mainBar.area / Math.max(asDesign, 1e-6) - 1) * 100, rebarOk: rebarOk
      },
      shear: {
        Vmax: Vmax, Vc: Vc, VuShear: VuShear, shearLimCoef: shearLimCoef, hwRatio: hwRatio,
        asvCalcPerMm: asvCalcPerMm, rhoSvMin: rhoSvMin, asvMinPerMm: asvMinPerMm, asvDesignPerMm: asvDesignPerMm,
        stirrup: stirrup, rhoSvActual: rhoSvActual, shearSecOk: shearSecOk, shearOk: shearOk
      },
      detailing: { coverMin: coverMin, coverOk: coverOk, rhoMinOk: rhoMinOk, rhoMaxOk: rhoMaxOk, rhoMax25Ok: rhoMax25Ok, xiLimOk: xiLimOk, botTopOk: botTopOk, rowsOk: rowsOk, clearOk: clearOk, layoutOk: mainBar.layoutOk, ok: detailingOk },
      service: svc,
      defl: { val: defl, allow: deflAllow, denom: deflDenom, effSpan: deflEffSpan, ratio: defl / Math.max(deflAllow, 1e-6), formula: deflFormula, ok: deflOk },
      crack: { val: svc.wmax, allow: wLim, ratio: svc.wmax / Math.max(wLim, 1e-6), ok: crackOk },
      checks: checks, failCount: failCount, ok: failCount === 0, advices: advices
    };
  }

  /* ==================== 4. 板计算引擎 ==================== */

  function defaultSlabParams(codeConc) {
    var strict = codeConc === "GB50010-2020";
    return {
      codeConc: codeConc || "GB50010-2010",
      slabType: "twoway", // 'oneway' | 'twoway'
      inputMode: "load",  // 'load' | 'force'
      bcTwoWay: "ffff",   // ssss | fsss | ffss | fsfs | fffs | ffff | custom
      edges: { top: "fixed", right: "fixed", bottom: "fixed", left: "fixed" }, // 四边独立边界：fixed | pin | free
      bcOneWay: "simply", // simply | fixed_pin | fixed_fixed | cantilever
      lx: 4.2,            // 短跨 / 受力跨 m
      ly: 5.4,            // 长跨 m
      h: 120,             // 板厚 mm
      gk: 1.5,            // 附加恒载标准值 kN/m²（不含板自重）
      qk: 2.5,            // 活载标准值 kN/m²
      autoSW: true,       // 自动计入板自重
      gammaG: strict ? 1.3 : 1.2,
      gammaQ: strict ? 1.5 : 1.4,
      psiQ: 0.5,
      // 直接内力模式
      Mxd: 12.5, Myd: 8.0, Mxk: 9.5, Mxq: 7.5, Vd: 18.0,
      // 材料与构造
      conc: "C30",
      rebar: "HRB400",
      env: "1",
      c: 15,
      autoBar: true,
      satisfyDefl: false,
      satisfyCrack: false,
      minDia: 8,
      maxDia: 14,
      barDia: 10,
      barSp: 150,
      deflDenom: 200,
      wLim: 0.30
    };
  }

  function calcSlab(raw) {
    var p = Object.assign(defaultSlabParams(raw && raw.codeConc), raw || {});
    // 若调用方传入 bcTwoWay 预设但未传 edges，则同步四边状态
    if (raw && raw.bcTwoWay && raw.bcTwoWay !== "custom" && !raw.edges) {
      p.edges = edgesFromPreset(raw.bcTwoWay);
    } else {
      p.edges = Object.assign({ top: "fixed", right: "fixed", bottom: "fixed", left: "fixed" }, p.edges || {});
    }
    var cc = concOf(p.conc), rb = rebarOf(p.rebar), ev = envOf(p.env);
    var b = 1000; // 取 1m 板带
    var h = Math.max(60, num(p.h, 120));
    var c = Math.max(10, num(p.c, 15));
    var lxRaw = Math.max(0.5, num(p.lx, 4.2));
    var lyRaw = Math.max(0.5, num(p.ly, 5.4));
    var swapped = (p.slabType === "twoway" && lxRaw > lyRaw);
    var lx = swapped ? lyRaw : lxRaw;
    var ly = swapped ? lxRaw : lyRaw;
    var lam = p.slabType === "twoway" ? clamp(lx / ly, 0.5, 1.0) : 0;

    // 1. 荷载组合
    var sw = p.autoSW ? (25 * h / 1000) : 0; // kN/m²
    var gkTot = num(p.gk, 0) + sw;
    var qk = num(p.qk, 0);
    var gG = num(p.gammaG, 1.2), gQ = num(p.gammaQ, 1.4), psiQ = clamp(num(p.psiQ, 0.5), 0, 1);
    var qd = gG * gkTot + gQ * qk;
    var qkComb = gkTot + qk;
    var qqComb = gkTot + psiQ * qk;

    // 2. 弯矩计算值
    var nu = 0.2;
    var coeff = null, edgeSol = null;
    var Mx = 0, My = 0, MxSup = 0, MySup = 0, Mxk = 0, Mxq = 0, Vd = 0;
    var mFormulaDesc = "";
    var isCantilever = (p.slabType === "oneway" && p.bcOneWay === "cantilever");
    var deflSpanM = lx;

    if (p.inputMode === "load") {
      if (p.slabType === "twoway") {
        edgeSol = solveSlabEdges(p.edges, lx, ly, qd, qkComb, qqComb);
        coeff = edgeSol.coeff;
        Mx = edgeSol.Mx; My = edgeSol.My;
        MxSup = edgeSol.MxSup; MySup = edgeSol.MySup;
        Mxk = edgeSol.Mxk; Mxq = edgeSol.Mxq; Vd = edgeSol.Vd;
        isCantilever = edgeSol.isCantilever;
        deflSpanM = edgeSol.deflSpan || lx;
        mFormulaDesc = edgeSol.formulaDesc;
      } else {
        if (p.bcOneWay === "simply") {
          Mx = qd * lx * lx / 8; Mxk = qkComb * lx * lx / 8; Mxq = qqComb * lx * lx / 8; Vd = qd * lx / 2;
          mFormulaDesc = "单向简支板 M = q·l₀²/8";
        } else if (p.bcOneWay === "cantilever") {
          MxSup = qd * lx * lx / 2; Mx = MxSup; Mxk = qkComb * lx * lx / 2; Mxq = qqComb * lx * lx / 2; Vd = qd * lx;
          mFormulaDesc = "单向悬臂板 M支 = q·l₀²/2（上部受拉）";
        } else if (p.bcOneWay === "fixed_pin") {
          MxSup = qd * lx * lx / 8; Mx = 9 * qd * lx * lx / 128;
          Mxk = 9 * qkComb * lx * lx / 128; Mxq = 9 * qqComb * lx * lx / 128; Vd = 5 * qd * lx / 8;
          mFormulaDesc = "单向一端固支板 M支 = q·l₀²/8，M跨 = 9q·l₀²/128";
        } else {
          MxSup = qd * lx * lx / 12; Mx = qd * lx * lx / 24;
          Mxk = qkComb * lx * lx / 24; Mxq = qqComb * lx * lx / 24; Vd = qd * lx / 2;
          mFormulaDesc = "单向两端固支板 M支 = q·l₀²/12，M跨 = q·l₀²/24";
        }
      }
    } else {
      Mx = Math.abs(num(p.Mxd, 12.5));
      My = p.slabType === "twoway" ? Math.abs(num(p.Myd, 8.0)) : 0;
      Mxk = Math.abs(num(p.Mxk, 9.5));
      Mxq = Math.abs(num(p.Mxq, 7.5));
      Vd = Math.abs(num(p.Vd, 18.0));
      mFormulaDesc = "直接输入板带控制内力（每米板宽）";
    }

    var deflDenom = Math.max(50, num(p.deflDenom, 200));
    var deflSpanMm = deflSpanM * 1000;
    var deflEffSpan = isCantilever ? (2 * deflSpanMm) : deflSpanMm;
    var deflAllow = deflEffSpan / deflDenom;
    var wLim = Math.max(0.05, num(p.wLim, ev.wLim));

    function evalSlabDefl(B_val) {
      if (p.inputMode === "load") {
        var qkNmm = qkComb;
        if (p.slabType === "twoway") {
          if (edgeSol && edgeSol.mode === "oneway_equiv") {
            return edgeSol.deflEI * 1e12 / Math.max(B_val, 1);
          }
          var Deff = B_val / (1 - nu * nu);
          return coeff.f0 * qkNmm * Math.pow(deflSpanMm, 4) / Math.max(Deff, 1);
        } else {
          if (p.bcOneWay === "simply") { return 5 * qkNmm * Math.pow(deflSpanMm, 4) / (384 * B_val); }
          if (p.bcOneWay === "cantilever") { return qkNmm * Math.pow(deflSpanMm, 4) / (8 * B_val); }
          if (p.bcOneWay === "fixed_pin") { return qkNmm * Math.pow(deflSpanMm, 4) / (185 * B_val); }
          return qkNmm * Math.pow(deflSpanMm, 4) / (384 * B_val);
        }
      }
      return (5 / 48) * (Mxk * 1e6) * deflSpanMm * deflSpanMm / Math.max(B_val, 1);
    }

    // 3. 配筋计算
    var minDia = Math.min(num(p.minDia, 8), num(p.maxDia, 14));
    var maxDia = Math.max(num(p.minDia, 8), num(p.maxDia, 14));
    var dEst = p.autoBar ? clamp(10, minDia, maxDia) : num(p.barDia, 10);
    var h0x = Math.max(40, h - c - dEst / 2);
    var h0y = Math.max(35, h0x - dEst); // 长跨钢筋置于短跨之上
    var xiB = calcXiB(cc, rb);

    var flexX = solveFlexSection(Mx, b, h, h0x, c + 5, cc, rb, xiB, b, 0);
    var flexY = p.slabType === "twoway" ? solveFlexSection(My, b, h, h0y, c + 5, cc, rb, xiB, b, 0) : null;
    var flexXSup = MxSup > 1e-3 ? solveFlexSection(MxSup, b, h, h0x, c + 5, cc, rb, xiB, b, 0) : null;
    var flexYSup = (p.slabType === "twoway" && MySup > 1e-3) ? solveFlexSection(MySup, b, h, h0y, c + 5, cc, rb, xiB, b, 0) : null;

    // 4. 构造要求与选筋（GB50010 §8.5.1, §9.1）
    var rhoMin = calcRhoMinFlex(cc, rb, p.codeConc);
    var asMin = rhoMin * b * h;
    var minSp = 70; // 规范及施工最小板筋间距 mm
    var maxSp = h <= 150 ? 200 : Math.min(Math.round(1.5 * h), 250);
    var asDesignX = Math.max(flexX.asCalc, asMin);
    var minControlledX = asMin > flexX.asCalc;

    var barX;
    if (p.autoBar) {
      barX = autoPickSlabBars(asDesignX, maxSp, rb, { minDia: minDia, maxDia: maxDia });
    } else {
      var sd = clamp(num(p.barDia, 10), 6, 20);
      var ss = clamp(num(p.barSp, 150), 50, 300);
      barX = { d: sd, s: ss, area: (Math.PI * sd * sd / 4) * 1000 / ss, text: rb.tag + sd + "@" + ss };
    }

    // 可选：板自动选筋同时满足挠度 / 裂缝
    var serviceControlled = false, serviceOptFailed = false, serviceControlLabel = "";
    if (p.autoBar && (p.satisfyDefl || p.satisfyCrack)) {
      var svcTest0 = solveServiceFlex({
        Mk_kNm: Mxk, Mq_kNm: Mxq, b: b, h: h, h0: h0x, bf: b, hf: 0,
        c: c, dBar: barX.d, asProv: barX.area, asCompProv: 0, cc: cc, rb: rb, alphaCr: 1.9
      });
      var d0Ok = !p.satisfyDefl || (evalSlabDefl(svcTest0.B) <= deflAllow + 1e-6);
      var c0Ok = !p.satisfyCrack || (svcTest0.wmax <= wLim + 1e-6);
      if (!d0Ok || !c0Ok) {
        var sDias = filterDias(SLAB_DIAS, minDia, maxDia);
        var bestS = null;
        for (var si = 0; si < sDias.length; si++) {
          var sDia = sDias[si];
          var sa1 = Math.PI * sDia * sDia / 4;
          for (var sj = 0; sj < SLAB_SPACINGS.length; sj++) {
            var sSp = SLAB_SPACINGS[sj];
            if (sSp > maxSp) { continue; }
            var sArea = sa1 * 1000 / sSp;
            if (sArea + 1e-6 < asDesignX) { continue; }
            var cH0 = Math.max(40, h - c - sDia / 2);
            var cSvc = solveServiceFlex({
              Mk_kNm: Mxk, Mq_kNm: Mxq, b: b, h: h, h0: cH0, bf: b, hf: 0,
              c: c, dBar: sDia, asProv: sArea, asCompProv: 0, cc: cc, rb: rb, alphaCr: 1.9
            });
            var okD = !p.satisfyDefl || (evalSlabDefl(cSvc.B) <= deflAllow + 1e-6);
            var okC = !p.satisfyCrack || (cSvc.wmax <= wLim + 1e-6);
            if (okD && okC) {
              var pen = (sSp < 100 ? 1.06 : 1.0);
              var scV = sArea * pen;
              if (!bestS || scV < bestS.score) {
                bestS = { d: sDia, s: sSp, area: sArea, score: scV, h0x: cH0, text: rb.tag + sDia + "@" + sSp };
              }
            }
          }
        }
        if (bestS) {
          barX = bestS; h0x = bestS.h0x;
          serviceControlled = true;
          serviceControlLabel = (!d0Ok && !c0Ok) ? "挠度+裂缝控制" : (!d0Ok ? "挠度控制" : "裂缝控制");
        } else {
          serviceOptFailed = true;
        }
      }
    }

    var barY = (p.slabType === "twoway" && flexY && My > 1e-6)
      ? autoPickSlabBars(Math.max(flexY.asCalc, asMin), maxSp, rb, { minDia: minDia, maxDia: maxDia })
      : autoPickSlabBars(Math.max(0.15 * barX.area, 0.0015 * b * h), 250, rb, { minDia: Math.min(8, minDia), maxDia: maxDia });
    var barXSup = flexXSup ? autoPickSlabBars(Math.max(flexXSup.asCalc, asMin), maxSp, rb, { minDia: minDia, maxDia: maxDia }) : null;
    var barYSup = flexYSup ? autoPickSlabBars(Math.max(flexYSup.asCalc, asMin), maxSp, rb, { minDia: minDia, maxDia: maxDia }) : null;

    var rhoActualX = barX.area / (b * h);
    var rebarOk = (barX.area + 1e-6 >= asDesignX) && !flexX.isDouble;

    // 受剪验算（无腹筋板 GB50010 §6.3.3：V ≤ 0.7 βh ft b h0）
    var betaH = Math.pow(800 / clamp(h0x, 800, 2000), 0.25); // h0<=800 取 1.0
    var VcSlab = 0.7 * betaH * cc.ft * b * h0x / 1000; // kN/m
    var shearOk = Vd <= VcSlab;

    // 构造核对
    var coverMin = ev.cSlab;
    var coverOk = c >= coverMin;
    var spOk = (barX.s >= minSp) && (barX.s <= maxSp);
    var rhoMinOk = rhoActualX + 1e-9 >= rhoMin;
    var hMin = p.slabType === "twoway" ? Math.max(80, Math.round(deflSpanM * 1000 / (isCantilever ? 12 : 45))) : Math.max(60, Math.round(lx * 1000 / (isCantilever ? 12 : 35)));
    var hOk = h >= hMin;
    var detailingOk = coverOk && spOk && rhoMinOk && hOk;

    // 5. 挠度与裂缝验算（以短跨/主受力方向控制）
    var MctrlK = (p.slabType === "oneway" && p.bcOneWay !== "simply" && MxSup > Mx && p.inputMode === "load")
      ? (isCantilever ? Mxk : (p.bcOneWay === "fixed_pin" ? qkComb * lx * lx / 8 : qkComb * lx * lx / 12))
      : Mxk;
    var svc = solveServiceFlex({
      Mk_kNm: Mxk, Mq_kNm: Mxq, b: b, h: h, h0: h0x,
      bf: b, hf: 0, c: c, dBar: barX.d,
      asProv: barX.area, asCompProv: 0,
      cc: cc, rb: rb, alphaCr: 1.9
    });
    var svcCrack = (MctrlK > Mxk && barXSup) ? solveServiceFlex({
      Mk_kNm: MctrlK, Mq_kNm: MctrlK * (Mxq / Math.max(Mxk, 1e-6)), b: b, h: h, h0: h0x,
      bf: b, hf: 0, c: c, dBar: barXSup.d,
      asProv: barXSup.area, asCompProv: 0,
      cc: cc, rb: rb, alphaCr: 1.9
    }) : svc;

    var defl = evalSlabDefl(svc.B);
    var deflFormula = "";
    if (p.inputMode === "load") {
      if (p.slabType === "twoway") {
        deflFormula = (edgeSol && edgeSol.mode === "oneway_equiv")
          ? "等效单向板位移法挠度 f = max|v(x)| / B"
          : ("f = f₀·qk·lx⁴ / [B / (1 - ν²)]，f₀=" + fx(coeff.f0, 5));
      } else if (p.bcOneWay === "simply") { deflFormula = "f = 5·qk·l₀⁴ / (384·B)"; }
      else if (p.bcOneWay === "cantilever") { deflFormula = "f = qk·l₀⁴ / (8·B)"; }
      else if (p.bcOneWay === "fixed_pin") { deflFormula = "f = qk·l₀⁴ / (185·B)"; }
      else { deflFormula = "f = qk·l₀⁴ / (384·B)"; }
    } else {
      deflFormula = "f = (5/48)·Mk·lx² / B";
    }
    var deflOk = defl <= deflAllow + 1e-6;
    var wVal = Math.max(svc.wmax, svcCrack.wmax);
    var crackOk = wVal <= wLim + 1e-6;

    var checks = [
      { id: "moment", name: "正截面受弯配筋", ok: rebarOk },
      { id: "shear",  name: "板受剪承载力", ok: shearOk },
      { id: "detail", name: "板厚与构造要求", ok: detailingOk },
      { id: "defl",   name: "板挠度验算", ok: deflOk },
      { id: "crack",  name: "裂缝宽度验算", ok: crackOk }
    ];
    var failCount = checks.filter(function (k) { return !k.ok; }).length;

    var advices = [];
    if (serviceControlled) { advices.push("已按「" + serviceControlLabel + "」自动优选板筋 " + barX.text + "，使挠度/裂缝验算通过。"); }
    if (serviceOptFailed) { advices.push("已勾选满足挠度/裂缝选筋，但在 Φ" + minDia + "~Φ" + maxDia + " 与规范间距约束下仍无法满足，建议增加板厚 h。"); }
    if (swapped) { advices.push("已自动将较小跨度作为短跨 lx=" + fx(lx, 2) + "m，长跨 ly=" + fx(ly, 2) + "m。"); }
    if (!hOk) { advices.push("板厚 h=" + h + "mm 偏薄（建议 ≥" + hMin + "mm），易产生较大挠度与振动。"); }
    if (!rebarOk) { advices.push("实配板筋面积不足，建议加密间距或增大钢筋直径。"); }
    if (!coverOk) { advices.push("保护层厚度 c=" + c + "mm 小于 " + ev.label + " 最小要求 " + coverMin + "mm。"); }
    if (!spOk) { advices.push("钢筋间距 " + barX.s + "mm 不在规范允许范围 [" + minSp + ", " + maxSp + "]mm 内。"); }
    if (!deflOk) { advices.push("板挠度超限（" + fx(defl, 2) + " > " + fx(deflAllow, 2) + "mm），建议增加板厚 10~20mm 或勾选「满足挠度」。"); }
    if (!crackOk) { advices.push("裂缝宽度超限（" + fx(wVal, 3) + " > " + fx(wLim, 2) + "mm），建议勾选「满足裂缝」优选小直径密排板筋。"); }
    if (!advices.length) {
      advices.push(minControlledX
        ? "楼板承载力、板厚构造、挠度及裂缝均满足规范要求（主筋由最小配筋率控制）。"
        : "楼板正/斜截面承载力、构造、挠度及裂缝验算均满足规范要求。");
    }

    return {
      memberType: "slab", params: p, cc: cc, rb: rb, ev: ev,
      geom: { b: b, h: h, lx: lx, ly: ly, lam: lam, swapped: swapped, c: c, h0x: h0x, h0y: h0y, hMin: hMin, maxSp: maxSp, edges: p.edges, deflSpanM: deflSpanM },
      loads: { sw: sw, gkTot: gkTot, qk: qk, qd: qd, qkComb: qkComb, qqComb: qqComb, gammaG: gG, gammaQ: gQ, psiQ: psiQ },
      coeff: coeff, edgeSol: edgeSol,
      forces: { Mx: Mx, My: My, MxSup: MxSup, MySup: MySup, Mxk: Mxk, Mxq: Mxq, Vd: Vd, mFormulaDesc: mFormulaDesc },
      flexX: flexX, flexY: flexY, flexXSup: flexXSup, flexYSup: flexYSup, xiB: xiB,
      rebar: {
        rhoMin: rhoMin, asMin: asMin, asDesignX: asDesignX, minControlledX: minControlledX,
        serviceControlled: serviceControlled, serviceControlLabel: serviceControlLabel,
        minDia: minDia, maxDia: maxDia,
        barX: barX, barY: barY, barXSup: barXSup, barYSup: barYSup,
        rhoActualX: rhoActualX, margin: (barX.area / Math.max(asDesignX, 1e-6) - 1) * 100, rebarOk: rebarOk
      },
      shear: { VcSlab: VcSlab, betaH: betaH, shearOk: shearOk },
      detailing: { coverMin: coverMin, coverOk: coverOk, spOk: spOk, rhoMinOk: rhoMinOk, hOk: hOk, ok: detailingOk },
      service: svc, serviceCrack: svcCrack,
      defl: { val: defl, allow: deflAllow, denom: deflDenom, effSpan: deflEffSpan, ratio: defl / Math.max(deflAllow, 1e-6), formula: deflFormula, ok: deflOk },
      crack: { val: wVal, allow: wLim, ratio: wVal / Math.max(wLim, 1e-6), ok: crackOk },
      checks: checks, failCount: failCount, ok: failCount === 0, advices: advices
    };
  }

  /* ==================== 5. 柱计算引擎（双向弯剪 + 纤维截面 PMM 包络） ==================== */

  function getColPMM() {
    if (global.FrameColumnPMM) { return global.FrameColumnPMM; }
    if (typeof require === "function") {
      try { return require("./column_pmm.js"); } catch (e) {}
    }
    return null;
  }

  function defaultColParams(codeConc) {
    var strict = codeConc === "GB50010-2020";
    return {
      codeConc: codeConc || "GB50010-2010",
      inputMode: "force", // 'force' | 'load'
      b: 500,             // 截面宽（沿X向）mm
      h: 550,             // 截面高（沿Y向）mm
      H0: 4.0,            // 柱净高 m
      muLx: 1.0,          // X向（绕X弯矩/沿h平面）计算长度系数
      muLy: 1.0,          // Y向（绕Y弯矩/沿b平面）计算长度系数
      // 直接内力模式（双向弯矩与双向剪力）
      Nd: 1800,           // 轴压设计值 kN（压+拉-）
      Mxd: 240,           // 绕X轴弯矩设计值 kN·m（沿h）
      Myd: 110,           // 绕Y轴弯矩设计值 kN·m（沿b）
      Vyd: 105,           // 沿h向剪力设计值 kN
      Vxd: 65,            // 沿b向剪力设计值 kN
      Nk: 1350,           // 轴力标准值 kN
      Mxk: 180,           // Mx标准值 kN·m
      Myk: 82,            // My标准值 kN·m
      // 荷载组合模式
      Ng: 1050, Nq: 300,
      Mxg: 115, Mxq: 65, Myg: 50, Myq: 32,
      Vyg: 50, Vyq: 30, Vxg: 30, Vxq: 18,
      gammaG: strict ? 1.3 : 1.2,
      gammaQ: strict ? 1.5 : 1.4,
      psiQ: 0.5,
      // 材料与构造
      conc: "C35",
      rebar: "HRB400",
      stirrupGrade: "HRB400",
      env: "1",
      seismic: "g3",      // none | g4 | g3 | g2 | g1
      c: 25,
      autoBar: true,
      satisfyDefl: false,
      satisfyCrack: false,
      minDia: 16,
      maxDia: 25,
      cornerDia: 22,      // 角筋直径 mm（手动可调）
      sideDia: 20,        // B/H边中部纵筋直径 mm（手动可调）
      nx: 4,              // B边(上下排)根数，含角筋
      ny: 4,              // H边(左右排)根数，含角筋
      wLim: 0.30
    };
  }

  // 单向矩形对称配筋解析求解（用于提供快速估算初值与规范对比）
  function solveColUniaxialRef(N_N, M_Nmm, bEff, hEff, asDist, cc, rb, xiB) {
    var h0 = Math.max(100, hEff - asDist);
    var asP = asDist;
    var a1fc = cc.a1 * cc.fc;
    var e0 = Math.abs(N_N) > 1 ? (M_Nmm / Math.abs(N_N)) : 0;
    var ea = Math.max(20, hEff / 30);
    var ei = e0 + ea;
    var e = ei + hEff / 2 - asDist;
    var eP = ei - hEff / 2 + asP;
    if (N_N <= 1) {
      var fl = solveFlexSection(M_Nmm / 1e6, bEff, hEff, h0, asP, cc, rb, xiB, bEff, 0);
      return { eccType: N_N < -1 ? "tension" : "flex", x: fl.x, xi: fl.xi, sigmaS: rb.fy, asSideCalc: Math.max(fl.asCalc, fl.asComp) + Math.max(0, -N_N) / (2 * rb.fy) };
    }
    var xTrial = N_N / (a1fc * bEff);
    if (xTrial <= xiB * h0) {
      var asL = xTrial >= 2 * asP
        ? (N_N * e - a1fc * bEff * xTrial * (h0 - xTrial / 2)) / (rb.fyp * (h0 - asP))
        : (N_N * Math.max(eP, 0)) / (rb.fy * (h0 - asP));
      return { eccType: "large", x: xTrial, xi: xTrial / h0, sigmaS: rb.fy, asSideCalc: Math.max(0, asL) };
    }
    var evalF = function (xiVal) {
      var sig = clamp(rb.fy * (xiVal - cc.b1) / (xiB - cc.b1), -rb.fyp, rb.fy);
      var asV = (N_N * e - a1fc * bEff * h0 * h0 * xiVal * (1 - 0.5 * xiVal)) / (rb.fyp * (h0 - asP));
      return { F: a1fc * bEff * h0 * xiVal + (rb.fyp - sig) * asV - N_N, asV: asV, sig: sig };
    };
    var lo = xiB, hi = Math.max(2.0, hEff / h0 * 1.6), resLo = evalF(lo);
    for (var it = 0; it < 44; it++) {
      var mid = 0.5 * (lo + hi), rm = evalF(mid);
      if (Math.abs(rm.F) < 1e-3) { lo = hi = mid; break; }
      if ((rm.F < 0 && resLo.F < 0) || (rm.F > 0 && resLo.F > 0)) { lo = mid; resLo = rm; }
      else { hi = mid; }
    }
    var xi = 0.5 * (lo + hi), fin = evalF(xi);
    return { eccType: "small", x: xi * h0, xi: xi, sigmaS: fin.sig, asSideCalc: Math.max(0, fin.asV) };
  }

  // 双向复合箍筋自动选配（GB 50010 §6.3.12 & §6.3.17 椭圆耦合）
  function autoPickBiaxialColStirrup(Vyd, Vxd, Vcy, Vcx, b, h, h0x, h0y, rbS, cage, cc, seis) {
    var legsY = clamp(cage.nx >= 4 ? Math.min(cage.nx, 4) : (cage.nx === 3 ? 3 : 2), 2, 6); // 平行于 h (抗 Vy)
    var legsX = clamp(cage.ny >= 4 ? Math.min(cage.ny, 4) : (cage.ny === 3 ? 3 : 2), 2, 6); // 平行于 b (抗 Vx)
    var rhoSvMin = Math.max(0.24 * cc.ft / rbS.fy, seis.rhoAllMin >= 0.008 ? 0.0025 : 0.0015);
    var maxSp = seis.rhoAllMin >= 0.008 ? 150 : 200;
    var dias = [8, 10, 12];
    var sps = [200, 150, 120, 100];
    var best = null;
    for (var di = 0; di < dias.length; di++) {
      var d = dias[di], a1 = Math.PI * d * d / 4;
      for (var si = 0; si < sps.length; si++) {
        var sp = sps[si];
        if (sp > maxSp && di === 0 && si === 0) { continue; }
        var asvY = legsY * a1 / sp; // mm²/mm (抗 Vy)
        var asvX = legsX * a1 / sp; // mm²/mm (抗 Vx)
        if (asvY < rhoSvMin * b || asvX < rhoSvMin * h) { continue; }
        var Vuy = Vcy + (rbS.fy * asvY * h0x) / 1000;
        var Vux = Vcx + (rbS.fy * asvX * h0y) / 1000;
        var etaBi = Math.hypot(Vyd / Math.max(Vuy, 1e-3), Vxd / Math.max(Vux, 1e-3));
        var cand = {
          d: d, s: sp, legsY: legsY, legsX: legsX, legs: legsY,
          ratio: asvY, ratioY: asvY, ratioX: asvX,
          Vuy: Vuy, Vux: Vux, etaBi: etaBi,
          text: rbS.tag + d + "@" + sp + " (" + legsY + "×" + legsX + "肢)"
        };
        if (etaBi <= 1.0 + 1e-6) {
          if (!best || (d * d / sp < best.d * best.d / best.s)) { best = cand; }
        } else if (!best || cand.etaBi < best.etaBi) {
          best = cand;
        }
      }
    }
    return best;
  }

  function calcColumn(raw) {
    raw = raw || {};
    var p = Object.assign(defaultColParams(raw.codeConc), raw);
    // 兼容旧单向字段调用（Md/Vd/Mk/muL/barDia/sideNum）
    if (raw.Md != null && raw.Mxd == null) { p.Mxd = raw.Md; if (raw.Myd == null) { p.Myd = 0; } }
    if (raw.Vd != null && raw.Vyd == null) { p.Vyd = raw.Vd; if (raw.Vxd == null) { p.Vxd = 0; } }
    if (raw.Mk != null && raw.Mxk == null) { p.Mxk = raw.Mk; if (raw.Myk == null) { p.Myk = 0; } }
    if (raw.muL != null && raw.muLx == null) { p.muLx = raw.muL; if (raw.muLy == null) { p.muLy = raw.muL; } }
    if (raw.barDia != null && raw.cornerDia == null) { p.cornerDia = raw.barDia; if (raw.sideDia == null) { p.sideDia = raw.barDia; } }
    if (raw.sideNum != null && raw.nx == null) { p.nx = raw.sideNum; if (raw.ny == null) { p.ny = Math.min(3, Math.max(2, raw.sideNum)); } }
    if (raw.Mg != null && raw.Mxg == null) { p.Mxg = raw.Mg; if (raw.Myg == null) { p.Myg = 0; } }
    if (raw.Mq != null && raw.Mxq == null) { p.Mxq = raw.Mq; if (raw.Myq == null) { p.Myq = 0; } }
    if (raw.Vg != null && raw.Vyg == null) { p.Vyg = raw.Vg; if (raw.Vxg == null) { p.Vxg = 0; } }
    if (raw.Vq != null && raw.Vyq == null) { p.Vyq = raw.Vq; if (raw.Vxq == null) { p.Vxq = 0; } }

    var PMM = getColPMM();
    var cc = concOf(p.conc), rb = rebarOf(p.rebar), rbS = rebarOf(p.stirrupGrade);
    var ev = envOf(p.env), seis = SEISMIC_COL[p.seismic] || SEISMIC_COL.g3;
    var b = Math.max(200, num(p.b, 500));
    var h = Math.max(200, num(p.h, 550));
    var H0 = Math.max(1.0, num(p.H0, 4.0));
    var muLx = clamp(num(p.muLx, 1.0), 0.5, 2.5);
    var muLy = clamp(num(p.muLy, 1.0), 0.5, 2.5);
    var l0x = muLx * H0, l0y = muLy * H0; // m
    var l0xMm = l0x * 1000, l0yMm = l0y * 1000;
    var c = Math.max(15, num(p.c, 25));
    var A = b * h;

    // 1. 双向内力组合
    var gG = num(p.gammaG, 1.2), gQ = num(p.gammaQ, 1.4), psiQ = clamp(num(p.psiQ, 0.5), 0, 1);
    var Nd, Mxd, Myd, Vyd, Vxd, Nk, Mxk, Myk;
    if (p.inputMode === "load") {
      var Ng = num(p.Ng, 1050), Nq = num(p.Nq, 300);
      var Mxg = num(p.Mxg, 115), Mxq = num(p.Mxq, 65);
      var Myg = num(p.Myg, 50),  Myq = num(p.Myq, 32);
      var Vyg = num(p.Vyg, 50),  Vyq = num(p.Vyq, 30);
      var Vxg = num(p.Vxg, 30),  Vxq = num(p.Vxq, 18);
      Nd = gG * Ng + gQ * Nq;
      Mxd = Math.abs(gG * Mxg + gQ * Mxq);
      Myd = Math.abs(gG * Myg + gQ * Myq);
      Vyd = Math.abs(gG * Vyg + gQ * Vyq);
      Vxd = Math.abs(gG * Vxg + gQ * Vxq);
      Nk = Ng + Nq;
      Mxk = Math.abs(Mxg + Mxq);
      Myk = Math.abs(Myg + Myq);
    } else {
      Nd = num(p.Nd, 1800); // 允许负值表示拉弯柱
      Mxd = Math.abs(num(p.Mxd, 240));
      Myd = Math.abs(num(p.Myd, 110));
      Vyd = Math.abs(num(p.Vyd, 105));
      Vxd = Math.abs(num(p.Vxd, 65));
      Nk = num(p.Nk, 1350);
      Mxk = Math.abs(num(p.Mxk, 180));
      Myk = Math.abs(num(p.Myk, 82));
    }

    var dStirEst = 10;
    var minDia = Math.min(num(p.minDia, 16), num(p.maxDia, 25));
    var maxDia = Math.max(num(p.minDia, 16), num(p.maxDia, 25));
    var xiB = calcXiB(cc, rb);

    // 2. 双向初始/附加偏心距与二阶效应放大（GB 50010 §6.2.4）
    var N_N = Nd * 1000;
    var Mx_Nmm = Mxd * 1e6, My_Nmm = Myd * 1e6;
    var e0x = N_N > 1 ? (Mx_Nmm / N_N) : 0;
    var e0y = N_N > 1 ? (My_Nmm / N_N) : 0;
    var eax = Math.max(20, h / 30);
    var eay = Math.max(20, b / 30);
    // 双向弯矩按规范：主弯矩方向计入附加偏心距，若该向有弯矩或轴压存在均考虑附加偏心距（单向弯矩时次方向不强加附加弯矩）
    var eix = (Mxd > 1e-4 || Myd <= 1e-4) ? (e0x + eax) : 0;
    var eiy = (Myd > 1e-4) ? (e0y + eay) : 0;
    var slenderX = l0xMm / h;
    var slenderY = l0yMm / b;
    var slender = Math.max(slenderX, slenderY);
    var phiStab = PMM ? PMM.colAxialPhi(slender) : 1.0;

    var zetaC = N_N > 1 ? Math.min(1.0, (0.5 * cc.fc * A) / N_N) : 1.0;
    var h0xEst = Math.max(100, h - (c + dStirEst + 10));
    var h0yEst = Math.max(100, b - (c + dStirEst + 10));
    var etaNsX = (slenderX > 5.0 && N_N > 1 && eix > 0)
      ? (1.0 + (1 / (1300 * Math.max(eix / h0xEst, 0.1))) * slenderX * slenderX * zetaC)
      : 1.0;
    var etaNsY = (slenderY > 5.0 && N_N > 1 && eiy > 0)
      ? (1.0 + (1 / (1300 * Math.max(eiy / h0yEst, 0.1))) * slenderY * slenderY * zetaC)
      : 1.0;

    var MxdDesign = (N_N > 1 && eix > 0) ? (etaNsX * N_N * eix / 1e6) : Mxd;
    var MydDesign = (N_N > 1 && eiy > 0) ? (etaNsY * N_N * eiy / 1e6) : Myd;
    var MresDesign = Math.hypot(MxdDesign, MydDesign);
    var isBiaxial = MxdDesign > 1e-3 && MydDesign > 1e-3;

    // 单向解析参考配筋（同时给出 X/Y 两个方向的规范参考值）
    var refX = solveColUniaxialRef(N_N, MxdDesign * 1e6, b, h, c + dStirEst + 10, cc, rb, xiB);
    var refY = MydDesign > 1e-3
      ? solveColUniaxialRef(N_N, MydDesign * 1e6, h, b, c + dStirEst + 10, cc, rb, xiB)
      : { eccType: "none", x: 0, xi: 0, sigmaS: rb.fy, asSideCalc: 0 };

    // 3. 规范构造配筋率限值（GB 50010 §8.5.1）
    var strict = (p.codeConc === "GB50010-2020");
    var rhoSideMin = seis.rhoSideMin;
    var rhoAllMin = seis.rhoAllMin * (strict ? 1.1 : 1.0);
    var rhoAllMax = 0.05;
    var asSideMin = rhoSideMin * A;
    var asAllMin = rhoAllMin * A;
    var asSideDesign = Math.max(refX.asSideCalc, asSideMin, 0.5 * asAllMin);

    // 4. 双向挠度与裂缝评估函数（对任意四边纵筋笼 cage 评估正常使用性能）
    var Nk_N = Math.max(0, Nk) * 1000;
    var Mxk_Nmm = Mxk * 1e6, Myk_Nmm = Myk * 1e6;
    var cs = clamp(c, 20, 65), AteX = 0.5 * b * h, AteY = 0.5 * h * b;
    var I0x = b * Math.pow(h, 3) / 12, I0y = h * Math.pow(b, 3) / 12;
    var alphaEC = rb.Es / cc.Ec;
    var deflAllow = Math.min(l0xMm, l0yMm) / 250;
    var wLim = Math.max(0.05, num(p.wLim, ev.wLim));

    function evalOneDirSvc(MkVal, l0m, etaNsVal, bDir, hDir, I0dir, areaSide, areaTensZone, dBar, asD) {
      var h0d = Math.max(100, hDir - asD);
      var yArm = Math.max(0, hDir / 2 - asD);
      var BcolD = 0.7 * cc.Ec * (I0dir + 2 * (alphaEC - 1) * areaSide * yArm * yArm);
      var latD = (MkVal * 1e6) * l0m * l0m / (8 * BcolD) * etaNsVal;
      var MkNmm = MkVal * 1e6;
      var e0kD = Nk_N > 1 ? (MkNmm / Nk_N) : (MkNmm > 1 ? 99999 : 0);
      var noCr = (MkNmm <= 1) || (Nk_N > 1 && e0kD <= 0.55 * h0d);
      var rhoTeD = clamp(areaTensZone / (0.5 * bDir * hDir), 0.01, 0.10);
      var deqD = dBar / (rb.nu || 1.0);
      var zD = 0.87 * h0d, sigD = 0, psiD = 0.2, wD = 0;
      if (!noCr && MkNmm > 1e-3) {
        if (Nk_N > 1) {
          var ekD = e0kD + hDir / 2 - asD;
          zD = clamp((0.87 - 0.12 * Math.pow(h0d / Math.max(e0kD, h0d * 0.55), 2)) * h0d, 0.5 * h0d, 0.87 * h0d);
          sigD = Math.max(0, Nk_N * (ekD - zD) / (areaSide * zD));
        } else {
          sigD = MkNmm / (0.87 * h0d * areaSide);
        }
        psiD = sigD > 1e-6 ? clamp(1.1 - 0.65 * cc.ftk / (rhoTeD * sigD), 0.2, 1.0) : 0.2;
        wD = 1.9 * psiD * (sigD / rb.Es) * (1.9 * cs + 0.08 * deqD / rhoTeD);
      }
      return { Bcol: BcolD, latDefl: latD, noCrack: noCr, e0k: e0kD, rhoTe: rhoTeD, deq: deqD, zCrack: zD, sigmaSk: sigD, psi: psiD, wmax: wD };
    }

    function evalColCageSvc(cageObj) {
      // 计入受拉半截面内侧边纵筋对裂缝与刚度的贡献（按距形心比例折算等效面积，GB50010 §7.1.2）
      var asEffX = 0, asZoneX = 0, asEffY = 0, asZoneY = 0;
      var yMax = Math.max(10, h / 2 - cageObj.asDistX);
      var xMax = Math.max(10, b / 2 - cageObj.asDistY);
      for (var bi = 0; bi < cageObj.bars.length; bi++) {
        var br = cageObj.bars[bi];
        if (br.y < -1e-3) { asZoneX += br.area; asEffX += br.area * clamp(Math.abs(br.y) / yMax, 0, 1); }
        if (br.x < -1e-3) { asZoneY += br.area; asEffY += br.area * clamp(Math.abs(br.x) / xMax, 0, 1); }
      }
      asEffX = Math.max(asEffX, cageObj.asSideX);
      asZoneX = Math.max(asZoneX, cageObj.asSideX);
      asEffY = Math.max(asEffY, cageObj.asSideY);
      asZoneY = Math.max(asZoneY, cageObj.asSideY);

      var sx = evalOneDirSvc(Mxk, l0xMm, etaNsX, b, h, I0x, asEffX, asZoneX, cageObj.cornerDia, cageObj.asDistX);
      var sy = Myd > 1e-3 || Myk > 1e-3
        ? evalOneDirSvc(Myk, l0yMm, etaNsY, h, b, I0y, asEffY, asZoneY, cageObj.cornerDia, cageObj.asDistY)
        : { Bcol: 0.7 * cc.Ec * I0y, latDefl: 0, noCrack: true, e0k: 0, rhoTe: 0.01, deq: cageObj.cornerDia, zCrack: 0.87 * h0yEst, sigmaSk: 0, psi: 0.2, wmax: 0 };
      var latTot = Math.hypot(sx.latDefl, sy.latDefl);
      var ctrl = (sy.wmax > sx.wmax) ? sy : sx;
      return {
        sx: sx, sy: sy, Bcol: sx.Bcol, BcolY: sy.Bcol, latDefl: latTot,
        asEffX: asEffX, asZoneX: asZoneX, asEffY: asEffY, asZoneY: asZoneY,
        noCrack: sx.noCrack && sy.noCrack,
        e0k: ctrl.e0k, rhoTe: ctrl.rhoTe, deq: ctrl.deq,
        zCrack: ctrl.zCrack, sigmaSk: ctrl.sigmaSk, psi: ctrl.psi,
        wmax: Math.max(sx.wmax, sy.wmax), ctrlDir: (sy.wmax > sx.wmax ? "Y" : "X")
      };
    }

    // 5. 四边纵筋笼自动生成 或 手动调整
    var cage = null;
    var serviceControlled = false, serviceOptFailed = false, serviceControlLabel = "";

    if (p.autoBar && PMM) {
      var cDias = filterDias(COL_DIAS, minDia, maxDia);
      var candidates = [];
      for (var di = 0; di < cDias.length; di++) {
        var dCand = cDias[di];
        var a1 = Math.PI * dCand * dCand / 4;
        var snMinC = Math.max(50, dCand);
        var xeMax = Math.max(10, b / 2 - c - dStirEst - dCand / 2);
        var yeMax = Math.max(10, h / 2 - c - dStirEst - dCand / 2);
        var nMaxX = clamp(Math.floor(2 * xeMax / (snMinC + dCand)) + 1, 2, 10);
        var nMaxY = clamp(Math.floor(2 * yeMax / (snMinC + dCand)) + 1, 2, 10);
        for (var nxC = 2; nxC <= nMaxX; nxC++) {
          for (var nyC = 2; nyC <= nMaxY; nyC++) {
            var nTot = 2 * (nxC + nyC - 2);
            var asTot = nTot * a1;
            if (asTot / A > rhoAllMax + 1e-9) { continue; }
            if (asTot + 1e-6 < asAllMin) { continue; }
            if (nxC * a1 + 1e-6 < asSideMin || nyC * a1 + 1e-6 < asSideMin) { continue; }
            var cg = PMM.buildColRebarCage({ b: b, h: h, c: c, dStir: dStirEst, cornerDia: dCand, sideDia: dCand, nx: nxC, ny: nyC, rb: rb });
            if (!cg.layoutOk) { continue; }
            // 优先严格满足 GB50010 §9.3.1-3 中距 <= 300mm，同用钢量下优先沿主弯矩方向布筋及均匀对称
            var spRank = cg.maxSpOk ? 0 : 1;
            var dirMismatch = (MxdDesign >= MydDesign && nyC > nxC) || (MydDesign > MxdDesign && nxC > nyC);
            var balPen = (dirMismatch ? 1.015 : 1.0) * (1 + 0.004 * Math.abs(nxC - nyC));
            candidates.push({ cage: cg, spRank: spRank, score: asTot * balPen, asTot: asTot });
          }
        }
      }
      candidates.sort(function (u, v) { return (u.spRank - v.spRank) || (u.score - v.score); });

      var bestStrength = null, bestSvc = null, bestFallback = null;
      var checkSvc = !!(p.satisfyDefl || p.satisfyCrack);

      for (var ci = 0; ci < candidates.length; ci++) {
        var cObj = candidates[ci].cage;
        var pmmFast = PMM.analyzeColumnPMM({
          b: b, h: h, cc: cc, rb: rb, cage: cObj,
          Nd: Nd, Mxd: MxdDesign, Myd: MydDesign, phiStab: phiStab,
          fastOnly: true, gridN: 12
        });
        if (!bestFallback || pmmFast.etaPMM < bestFallback.eta) {
          bestFallback = { cage: cObj, eta: pmmFast.etaPMM };
        }
        if (pmmFast.ok) {
          if (!bestStrength) { bestStrength = cObj; }
          if (!checkSvc) { bestSvc = cObj; break; }
          var svEval = evalColCageSvc(cObj);
          var okD = !p.satisfyDefl || (svEval.latDefl <= deflAllow + 1e-6);
          var okC = !p.satisfyCrack || (svEval.wmax <= wLim + 1e-6);
          if (okD && okC) { bestSvc = cObj; break; }
        }
      }

      if (bestSvc) {
        cage = bestSvc;
        if (checkSvc && bestStrength && bestSvc !== bestStrength) {
          var svBase = evalColCageSvc(bestStrength);
          var d0Ok = !p.satisfyDefl || (svBase.latDefl <= deflAllow + 1e-6);
          var c0Ok = !p.satisfyCrack || (svBase.wmax <= wLim + 1e-6);
          if (!d0Ok || !c0Ok) {
            serviceControlled = true;
            serviceControlLabel = (!d0Ok && !c0Ok) ? "挠度+裂缝控制" : (!d0Ok ? "挠度控制" : "裂缝控制");
          }
        }
      } else if (bestStrength) {
        cage = bestStrength;
        if (checkSvc) { serviceOptFailed = true; }
      } else if (bestFallback) {
        cage = bestFallback.cage;
      } else {
        var dFb = clamp(20, minDia, maxDia);
        cage = PMM.buildColRebarCage({ b: b, h: h, c: c, dStir: dStirEst, cornerDia: dFb, sideDia: dFb, nx: 3, ny: 3, rb: rb });
      }
    } else {
      var cDiaMan = clamp(num(p.cornerDia, 22), 12, 36);
      var sDiaMan = clamp(num(p.sideDia, cDiaMan), 12, 36);
      var nxMan = clamp(Math.round(num(p.nx, 4)), 2, 12);
      var nyMan = clamp(Math.round(num(p.ny, 4)), 2, 12);
      cage = PMM.buildColRebarCage({ b: b, h: h, c: c, dStir: dStirEst, cornerDia: cDiaMan, sideDia: sDiaMan, nx: nxMan, ny: nyMan, rb: rb });
    }

    var asDistX = cage.asDistX, asDistY = cage.asDistY;
    var h0x = Math.max(100, h - asDistX);
    var h0y = Math.max(100, b - asDistY);

    // 6. 精确三维纤维截面 PMM 包络分析（N-Mx / N-My / N-Mα 与 N=Nd 等轴力 Mx-My 封闭面）
    var pmm = PMM.analyzeColumnPMM({
      b: b, h: h, cc: cc, rb: rb, cage: cage,
      Nd: Nd, Mxd: MxdDesign, Myd: MydDesign, phiStab: phiStab,
      fastOnly: false, gridN: 22
    });

    var asTotalProv = cage.asTotal;
    var rhoSideX = cage.asSideX / A;
    var rhoSideY = cage.asSideY / A;
    var rhoSideActual = Math.min(rhoSideX, rhoSideY);
    var rhoAllActual = asTotalProv / A;
    var rebarOk = pmm.ok && (rhoAllActual + 1e-9 >= rhoAllMin) && (rhoSideX + 1e-9 >= rhoSideMin) && (rhoSideY + 1e-9 >= rhoSideMin);

    // 兼容旧 sideBar 对象结构
    var sideBar = {
      n: cage.nx, d: cage.cornerDia, area: cage.asSideX, text: cage.shortText,
      rows: 1, rowCounts: [cage.nx], pingfaRows: cage.shortText,
      nMax1: cage.nx, clear: Math.min(cage.clearX, cage.clearY),
      snMin: cage.snMin, svMin: 30, asDist: asDistX,
      rowsOk: true, clearOk: cage.layoutOk, layoutOk: cage.layoutOk
    };

    // 7. 轴压比验算
    var muN = Math.max(0, N_N) / (cc.fc * A);
    var muLim = seis.muLim;
    var axialRatioOk = muN <= muLim + 1e-6;

    // 8. 双向斜截面受剪验算（GB 50010 §6.3.12 & §6.3.17）
    var Vy_N = Vyd * 1000, Vx_N = Vxd * 1000;
    var VmaxY = 0.25 * cc.bc * cc.fc * b * h0x / 1000; // kN (沿 h)
    var VmaxX = 0.25 * cc.bc * cc.fc * h * h0y / 1000; // kN (沿 b)
    var etaShearSec = Math.hypot(Vyd / Math.max(VmaxY, 1e-3), Vxd / Math.max(VmaxX, 1e-3));
    var shearSecOk = etaShearSec <= 1.0 + 1e-6;

    var lamVx = Vy_N > 1 ? clamp(Mx_Nmm / (Vy_N * h0x), 1.0, 3.0) : 2.0;
    var lamVy = Vx_N > 1 ? clamp(My_Nmm / (Vx_N * h0y), 1.0, 3.0) : 2.0;
    var Ncap = Math.max(0, Math.min(N_N, 0.3 * cc.fc * A));
    var Vcy = ((1.75 / (lamVx + 1)) * cc.ft * b * h0x + 0.07 * Ncap) / 1000;
    var Vcx = ((1.75 / (lamVy + 1)) * cc.ft * h * h0y + 0.07 * Ncap) / 1000;
    var asvCalcY = Math.max(0, (Vy_N - Vcy * 1000) / (rbS.fy * h0x));
    var asvCalcX = Math.max(0, (Vx_N - Vcx * 1000) / (rbS.fy * h0y));
    var rhoSvMin = 0.24 * cc.ft / rbS.fy;
    var stirrup = autoPickBiaxialColStirrup(Vyd, Vxd, Vcy, Vcx, b, h, h0x, h0y, rbS, cage, cc, seis);
    var etaBiShear = stirrup.etaBi;
    var shearOk = shearSecOk && (etaBiShear <= 1.0 + 1e-6);

    // 9. 构造核对
    var coverMin = ev.cCol;
    var coverOk = c >= coverMin;
    var rhoMinOk = (rhoAllActual + 1e-9 >= rhoAllMin) && (rhoSideX + 1e-9 >= rhoSideMin) && (rhoSideY + 1e-9 >= rhoSideMin);
    var rhoMaxOk = rhoAllActual <= rhoAllMax + 1e-9;
    var clearOk = cage.layoutOk;
    var detailingOk = coverOk && rhoMinOk && rhoMaxOk && axialRatioOk && clearOk;

    // 10. 双向长细比、侧向挠度与裂缝宽度验算
    var slenderLim = 30;
    var slenderOk = slender <= slenderLim;
    var finalSvc = evalColCageSvc(cage);
    var deflOk = slenderOk && (finalSvc.latDefl <= deflAllow + 1e-6);
    var crackOk = finalSvc.wmax <= wLim + 1e-6;

    var checks = [
      { id: "pmm",    name: "双向偏压承载力(PMM包络)", ok: pmm.ok },
      { id: "shear",  name: "双向斜截面受剪承载力", ok: shearOk },
      { id: "detail", name: "轴压比与配筋构造", ok: detailingOk },
      { id: "defl",   name: "双向长细比与侧向挠度", ok: deflOk },
      { id: "crack",  name: "裂缝宽度验算", ok: crackOk }
    ];
    var failCount = checks.filter(function (k) { return !k.ok; }).length;

    var advices = [];
    if (serviceControlled) { advices.push("已按「" + serviceControlLabel + "」自动优选柱四边纵筋 " + cage.text + "，使裂缝/侧向挠度满足规范限值。"); }
    if (serviceOptFailed) { advices.push("已勾选满足挠度/裂缝选筋，但在 Φ" + minDia + "~Φ" + maxDia + "、净距≥50mm 及 ρ≤5% 约束内无法满足，建议增大柱截面。"); }
    if (!pmm.ok) {
      advices.push(pmm.axialOutOfRange
        ? ("轴力 N=" + fx(Nd, 0) + " kN 超出截面轴压/轴拉包络极限（[" + fx(pmm.NtMax, 0) + ", " + fx(pmm.NuMax, 0) + "] kN），必须增大柱截面或提高混凝土强度！")
        : ("荷载点 (" + fx(MxdDesign, 1) + ", " + fx(MydDesign, 1) + ") 落在 N=" + fx(Nd, 0) + " kN 承载力包络面之外（ηPMM=" + fx(pmm.etaPMM, 3) + " > 1.0），请增大纵筋直径/根数或加大柱截面。"));
    }
    if (!shearOk) { advices.push("双向受剪耦合利用比 ηV=" + fx(etaBiShear, 3) + " > 1.0（Vy/Vuy=" + fx(Vyd / stirrup.Vuy, 2) + "，Vx/Vux=" + fx(Vxd / stirrup.Vux, 2) + "），建议加密复合箍筋或加大截面。"); }
    if (!axialRatioOk) { advices.push("轴压比 μN=" + fx(muN, 3) + " 超过" + seis.label + "限值 " + fx(muLim, 2) + "，请增大柱截面或提高混凝土等级！"); }
    if (!clearOk) { advices.push("柱纵筋净距（B边 " + fx(cage.clearX, 1) + "mm / H边 " + fx(cage.clearY, 1) + "mm）小于规范最小要求 " + fx(cage.snMin, 0) + "mm，请减少边筋根数或增大截面。"); }
    if (!cage.maxSpOk) { advices.push("纵筋中距（B边 " + fx(cage.ccx, 0) + "mm / H边 " + fx(cage.ccy, 0) + "mm）大于 300mm（GB50010 §9.3.1），建议适当增加中部纵筋根数。"); }
    if (!coverOk) { advices.push("保护层厚度 c=" + c + "mm 小于最小要求 " + coverMin + "mm。"); }
    if (!rhoMinOk) { advices.push("柱纵筋配筋率低于规范最小要求（ρ总≥" + fx(rhoAllMin * 100, 2) + "%，单侧≥" + fx(rhoSideMin * 100, 2) + "%），请增大直径或根数。"); }
    if (!rhoMaxOk) { advices.push("全部纵筋配筋率 " + fx(rhoAllActual * 100, 2) + "% 超过 5.0% 规范上限，必须增大柱截面。"); }
    if (!slenderOk) { advices.push("柱长细比 l₀/h(b)=" + fx(slender, 1) + " > 30，请增大柱截面尺寸。"); }
    if (!deflOk && slenderOk) { advices.push("柱双向合侧向挠度 f=" + fx(finalSvc.latDefl, 2) + "mm 超限（[f]=" + fx(deflAllow, 2) + "mm），建议增大截面刚度。"); }
    if (!crackOk) { advices.push("裂缝宽度超限（wmax=" + fx(finalSvc.wmax, 3) + " > " + fx(wLim, 2) + "mm），建议增加纵筋面积或选用小直径多根排布。"); }
    if (!advices.length) {
      advices.push("设计荷载点严格位于三维 N-Mx-My 承载力包络面内部（ηPMM=" + fx(pmm.etaPMM, 3) + "，安全系数 K=" + fx(pmm.safetyFactor, 2) + "），双向受剪、轴压比、构造、稳定与裂缝全部满足规范要求。");
    }

    return {
      memberType: "column", params: p, cc: cc, rb: rb, rbS: rbS, ev: ev, seis: seis,
      geom: { b: b, h: h, A: A, I0x: I0x, I0y: I0y, H0: H0, muLx: muLx, muLy: muLy, muL: muLx, l0x: l0x, l0y: l0y, l0: Math.max(l0x, l0y), l0xMm: l0xMm, l0yMm: l0yMm, l0mm: Math.max(l0xMm, l0yMm), c: c, h0x: h0x, h0y: h0y, h0xEst: h0xEst, h0yEst: h0yEst, h0: h0x, asDist: asDistX, asDistX: asDistX, asDistY: asDistY, asP: asDistX },
      forces: {
        Nd: Nd, Mxd: Mxd, Myd: Myd, MxdDesign: MxdDesign, MydDesign: MydDesign, MresDesign: MresDesign,
        Vyd: Vyd, Vxd: Vxd, Vres: Math.hypot(Vyd, Vxd),
        Nk: Nk, Mxk: Mxk, Myk: Myk, isBiaxial: isBiaxial,
        // 兼容字段
        Md: Mxd, MdDesign: MxdDesign, Vd: Vyd, Mk: Mxk, Mq: Mxk * 0.8
      },
      ecc: {
        e0x: e0x, e0y: e0y, eax: eax, eay: eay, eix: eix, eiy: eiy,
        slenderX: slenderX, slenderY: slenderY, slender: slender, phiStab: phiStab,
        zetaC: zetaC, etaNsX: etaNsX, etaNsY: etaNsY, etaNs: Math.max(etaNsX, etaNsY),
        eccType: refX.eccType, x: refX.x, xi: refX.xi, xiB: xiB, sigmaS: refX.sigmaS,
        e0: e0x, ea: eax, ei: eix
      },
      pmm: pmm,
      rebar: {
        cage: cage, sideBar: sideBar,
        asSideCalcX: refX.asSideCalc, asSideCalcY: refY.asSideCalc,
        asSideCalc: refX.asSideCalc, asSideMin: asSideMin, asAllMin: asAllMin, asSideDesign: asSideDesign,
        minControlled: asAllMin >= asTotalProv * 0.99,
        serviceControlled: serviceControlled, serviceControlLabel: serviceControlLabel,
        minDia: minDia, maxDia: maxDia,
        asTotalProv: asTotalProv,
        rhoSideMin: rhoSideMin, rhoAllMin: rhoAllMin, rhoAllMax: rhoAllMax,
        rhoSideX: rhoSideX, rhoSideY: rhoSideY, rhoSideActual: rhoSideActual, rhoAllActual: rhoAllActual,
        margin: (1 / Math.max(pmm.etaPMM, 0.01) - 1) * 100, rebarOk: rebarOk
      },
      axial: { muN: muN, muLim: muLim, ok: axialRatioOk },
      shear: {
        VmaxY: VmaxY, VmaxX: VmaxX, Vmax: VmaxY, etaShearSec: etaShearSec, Ncap: Ncap / 1000,
        Vcy: Vcy, Vcx: Vcx, VcCol: Vcy,
        Vuy: stirrup.Vuy, Vux: stirrup.Vux, VuShear: stirrup.Vuy,
        lamVx: lamVx, lamVy: lamVy, lamV: lamVx,
        asvCalcY: asvCalcY, asvCalcX: asvCalcX, asvCalcPerMm: asvCalcY,
        rhoSvMin: rhoSvMin, stirrup: stirrup, etaBiShear: etaBiShear,
        shearSecOk: shearSecOk, shearOk: shearOk
      },
      detailing: { coverMin: coverMin, coverOk: coverOk, rhoMinOk: rhoMinOk, rhoMaxOk: rhoMaxOk, axialRatioOk: axialRatioOk, rowsOk: true, clearOk: clearOk, maxSpOk: cage.maxSpOk, layoutOk: clearOk, ok: detailingOk },
      defl: { val: finalSvc.latDefl, valX: finalSvc.sx.latDefl, valY: finalSvc.sy.latDefl, allow: deflAllow, slender: slender, slenderX: slenderX, slenderY: slenderY, slenderLim: slenderLim, Bcol: finalSvc.Bcol, BcolY: finalSvc.BcolY, asEffX: finalSvc.asEffX, asEffY: finalSvc.asEffY, ratio: finalSvc.latDefl / Math.max(deflAllow, 1e-6), ok: deflOk },
      crack: { val: finalSvc.wmax, valX: finalSvc.sx.wmax, valY: finalSvc.sy.wmax, sx: finalSvc.sx, sy: finalSvc.sy, asEffX: finalSvc.asEffX, asZoneX: finalSvc.asZoneX, asEffY: finalSvc.asEffY, asZoneY: finalSvc.asZoneY, ctrlDir: finalSvc.ctrlDir, allow: wLim, ratio: finalSvc.wmax / Math.max(wLim, 1e-6), noCrack: finalSvc.noCrack, e0k: finalSvc.e0k, zCrack: finalSvc.zCrack, sigmaSk: finalSvc.sigmaSk, psi: finalSvc.psi, rhoTe: finalSvc.rhoTe, cs: cs, deq: finalSvc.deq, ok: crackOk },
      checks: checks, failCount: failCount, ok: failCount === 0, advices: advices
    };
  }

  /* ==================== 6. 实时矢量示意图（CAD 工程风格 SVG） ==================== */

  function palette(isLight) {
    return isLight ? {
      bg: "#f7f9fe", grid: "rgba(90,120,190,0.11)", concFill: "#e4ebf7", concStroke: "#3b5280",
      compFill: "rgba(47,123,255,0.22)", compStroke: "#2f7bff",
      dim: "#475a85", text: "#1d2d4f", muted: "#627399",
      accent: "#2f7bff", load: "#e06d1f", momentFill: "rgba(47,123,255,0.14)", momentStroke: "#2f7bff",
      rebarMain: "#d93838", rebarComp: "#0a8a78", stirrup: "#3b82f6",
      ok: "#059669", fail: "#dc2626", neutral: "#9333ea"
    } : {
      bg: "#23283b", grid: "rgba(255,255,255,0.055)", concFill: "#333b54", concStroke: "#9aa8cf",
      compFill: "rgba(229,181,103,0.24)", compStroke: "#e5b567",
      dim: "#94a3c4", text: "#f2f4fa", muted: "#8c96b4",
      accent: "#e5b567", load: "#fb923c", momentFill: "rgba(96,165,250,0.20)", momentStroke: "#60a5fa",
      rebarMain: "#f87171", rebarComp: "#34d399", stirrup: "#60a5fa",
      ok: "#34d399", fail: "#f87171", neutral: "#c084fc"
    };
  }

  function svgGridDefs(id, pal) {
    return '<defs>' +
      '<pattern id="grd-' + id + '" width="16" height="16" patternUnits="userSpaceOnUse">' +
      '<path d="M 16 0 L 0 0 0 16" fill="none" stroke="' + pal.grid + '" stroke-width="0.8"/>' +
      '</pattern>' +
      '<marker id="arr-' + id + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">' +
      '<path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="' + pal.load + '"/></marker>' +
      '<marker id="darr-' + id + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">' +
      '<path d="M 0 2 L 8 5 L 0 8 z" fill="' + pal.dim + '"/></marker>' +
      '</defs>' +
      '<rect width="100%" height="100%" fill="' + pal.bg + '"/>' +
      '<rect width="100%" height="100%" fill="url(#grd-' + id + ')"/>';
  }

  function drawDimLine(x1, y1, x2, y2, label, pal, id, offsetLabel) {
    var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    var dy = offsetLabel != null ? offsetLabel : -5;
    return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="' + pal.dim + '" stroke-width="1" marker-start="url(#darr-' + id + ')" marker-end="url(#darr-' + id + ')"/>' +
      '<text x="' + mx + '" y="' + (my + dy) + '" text-anchor="middle" fill="' + pal.text + '" font-size="10.5" font-weight="600">' + esc(label) + '</text>';
  }

  function drawBeamElevationSVG(res, pal) {
    var p = res.params, f = res.forces, g = res.geom;
    var W = 320, H = 205;
    var x0 = 40, x1 = 280, yB = 92;
    var spans = g.spans || 1;
    var bcL = g.bcL || "pin", bcR = g.bcR || "pin";
    var isLoad = p.inputMode === "load";
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += svgGridDefs("be", pal);

    // 标题与交互提示
    var title = isLoad
      ? (g.isCont ? (spans + "跨连续梁") : (BEAM_BC_LABELS[p.bc] || "受弯梁"))
      : "直接内力模式";
    s += '<text x="10" y="15" fill="' + pal.muted + '" font-size="9.8" font-weight="600">' + esc(title) + '</text>';
    if (isLoad) {
      s += '<text x="' + (W - 8) + '" y="15" text-anchor="end" fill="' + pal.accent + '" font-size="9">点击两端支座切换：铰/固/自</text>';
    }

    // 均布荷载箭头
    var hasQ = isLoad ? (res.loads.qd > 0.01) : true;
    if (hasQ) {
      var yTop = 40;
      s += '<line x1="' + x0 + '" y1="' + yTop + '" x2="' + x1 + '" y2="' + yTop + '" stroke="' + pal.load + '" stroke-width="1.3"/>';
      var nArr = spans > 2 ? 12 : 8;
      for (var i = 0; i <= nArr; i++) {
        var xi = x0 + (x1 - x0) * i / nArr;
        s += '<line x1="' + xi + '" y1="' + yTop + '" x2="' + xi + '" y2="' + (yB - 8) + '" stroke="' + pal.load + '" stroke-width="1" marker-end="url(#arr-be)"/>';
      }
      var qLab = isLoad
        ? "q=" + fx(res.loads.qd, 1) + " kN/m (qk=" + fx(res.loads.qkComb, 1) + ")"
        : "Md=" + fx(f.MdCtrl, 1) + " kN·m  Vd=" + fx(f.Vd, 1) + " kN";
      s += '<text x="' + ((x0 + x1) / 2) + '" y="33" text-anchor="middle" fill="' + pal.load + '" font-size="10" font-weight="600">' + esc(qLab) + '</text>';
    }

    var spanLens = (g.spanLengths && g.spanLengths.length === spans) ? g.spanLengths : [g.l0];
    var totalL = spanLens.reduce(function (a, b2) { return a + b2; }, 0);
    var nodeXPos = [x0];
    var accL = 0;
    for (var nx = 0; nx < spans; nx++) {
      accL += spanLens[nx];
      nodeXPos.push(x0 + (x1 - x0) * (accL / Math.max(totalL, 1e-6)));
    }

    // 集中荷载箭头（按真实跨长定位）
    if (isLoad && res.loads.Pk > 0) {
      for (var pe = 0; pe < spans; pe++) {
        var sxA = nodeXPos[pe], sxB = nodeXPos[pe + 1];
        var px = (pe === 0 && bcL === "free") ? sxA : ((pe === spans - 1 && bcR === "free") ? sxB : (sxA + sxB) / 2);
        s += '<line x1="' + px + '" y1="22" x2="' + px + '" y2="' + (yB - 9) + '" stroke="' + pal.fail + '" stroke-width="2" marker-end="url(#arr-be)"/>';
      }
    }

    // 梁身
    s += '<rect x="' + x0 + '" y="' + (yB - 5) + '" width="' + (x1 - x0) + '" height="10" rx="2" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.5"/>';

    // 支座符号绘制
    var drawPin = function (cx, small) {
      var hw = small ? 6 : 7.5, hh = small ? 12 : 14;
      return '<polygon points="' + cx + ',' + (yB + 5) + ' ' + (cx - hw) + ',' + (yB + 5 + hh) + ' ' + (cx + hw) + ',' + (yB + 5 + hh) + '" fill="none" stroke="' + pal.accent + '" stroke-width="1.5"/>' +
        '<line x1="' + (cx - hw - 3) + '" y1="' + (yB + 6 + hh) + '" x2="' + (cx + hw + 3) + '" y2="' + (yB + 6 + hh) + '" stroke="' + pal.accent + '" stroke-width="1.3"/>';
    };
    var drawFixed = function (cx, side) {
      var out = '<line x1="' + cx + '" y1="' + (yB - 16) + '" x2="' + cx + '" y2="' + (yB + 16) + '" stroke="' + pal.accent + '" stroke-width="2.5"/>';
      for (var k = -13; k <= 13; k += 6) {
        out += '<line x1="' + cx + '" y1="' + (yB + k) + '" x2="' + (cx + side * 7) + '" y2="' + (yB + k + 5) + '" stroke="' + pal.accent + '" stroke-width="1.1"/>';
      }
      return out;
    };
    var drawFree = function (cx) {
      return '<circle cx="' + cx + '" cy="' + yB + '" r="4.5" fill="' + pal.bg + '" stroke="' + pal.load + '" stroke-width="1.6" stroke-dasharray="2,1.5"/>';
    };

    // 中间支座（连续梁按真实跨长比例定位）
    for (var mi = 1; mi < spans; mi++) {
      s += drawPin(nodeXPos[mi], true);
    }

    // 左右端支座（按荷载模式下支持图上直接点击循环切换：铰接 / 固结 / 自由）
    var drawEndNode = function (which, cx, kind, side) {
      var sym = kind === "fixed" ? drawFixed(cx, side) : (kind === "pin" ? drawPin(cx, false) : drawFree(cx));
      if (!isLoad) { return sym; }
      var pillFill = kind === "fixed" ? pal.accent : (kind === "pin" ? pal.momentStroke : pal.load);
      var pillX = cx + side * 19;
      var pillY = yB - 20;
      return '<g class="tbx-hit" data-beam-end="' + which + '">' +
        '<title>点击切换' + (which === "left" ? "左端" : "右端") + '边界（当前：' + EDGE_LABEL[kind] + '）</title>' +
        '<rect x="' + (cx - 22) + '" y="' + (yB - 26) + '" width="44" height="52" rx="6" fill="transparent" class="tbx-hit-area"/>' +
        sym +
        '<rect x="' + (pillX - 13) + '" y="' + (pillY - 9) + '" width="26" height="15" rx="7.5" fill="' + pillFill + '" class="tbx-pill-bg"/>' +
        '<text x="' + pillX + '" y="' + (pillY + 2) + '" text-anchor="middle" fill="#1b2030" font-size="9" font-weight="700">' + EDGE_LABEL[kind] + '</text>' +
        '</g>';
    };
    s += drawEndNode("left", x0, isLoad ? bcL : "pin", -1);
    s += drawEndNode("right", x1, isLoad ? bcR : "pin", 1);

    // 精确弯矩图（位于梁下方 yM = 148；正弯矩向下、负弯矩向上，符合中国结构力学习惯）
    var yM = 148, amp = 26;
    s += '<line x1="' + x0 + '" y1="' + yM + '" x2="' + x1 + '" y2="' + yM + '" stroke="' + pal.dim + '" stroke-width="1" stroke-dasharray="3,2"/>';
    if (isLoad && res.beamAna && res.beamAna.samples && res.beamAna.samples.length > 2) {
      var samps = res.beamAna.samples;
      var maxAbsM = Math.max(res.beamAna.maxPosM, res.beamAna.maxNegM, 1e-6);
      var pts = ["M " + x0 + " " + yM];
      for (var si = 0; si < samps.length; si++) {
        var sx = x0 + (x1 - x0) * samps[si].xNorm;
        var sy = yM + (samps[si].M / maxAbsM) * amp; // 正弯矩向下(+y)，负弯矩向上(-y)
        pts.push("L " + sx.toFixed(1) + " " + sy.toFixed(1));
      }
      pts.push("L " + x1 + " " + yM + " Z");
      s += '<path d="' + pts.join(" ") + '" fill="' + pal.momentFill + '" stroke="' + pal.momentStroke + '" stroke-width="1.5"/>';
    } else {
      var pathD = "M " + x0 + " " + yM + " Q " + ((x0 + x1) / 2) + " " + (yM + amp * 1.8) + " " + x1 + " " + yM + " Z";
      s += '<path d="' + pathD + '" fill="' + pal.momentFill + '" stroke="' + pal.momentStroke + '" stroke-width="1.5"/>';
    }
    var mLabTxt = (f.MdPos > 0.1 && f.MdNeg > 0.1)
      ? ("M跨=" + fx(f.MdPos, 1) + "  M支=-" + fx(f.MdNeg, 1) + " kN·m")
      : ("M控制 = " + fx(f.MdCtrl, 1) + " kN·m");
    s += '<text x="' + ((x0 + x1) / 2) + '" y="' + (yM + 26) + '" text-anchor="middle" fill="' + pal.momentStroke + '" font-size="9.8" font-weight="700">' + esc(mLabTxt) + '</text>';

    // 跨度标注（连续梁逐跨等比标注各跨长度）
    if (g.isCont && spans > 1) {
      for (var di = 0; di < spans; di++) {
        var dxA = nodeXPos[di], dxB = nodeXPos[di + 1];
        s += '<line x1="' + dxA + '" y1="189" x2="' + dxA + '" y2="196" stroke="' + pal.dim + '" stroke-width="1"/>';
        if (di === spans - 1) {
          s += '<line x1="' + dxB + '" y1="189" x2="' + dxB + '" y2="196" stroke="' + pal.dim + '" stroke-width="1"/>';
        }
        s += '<line x1="' + dxA + '" y1="193" x2="' + dxB + '" y2="193" stroke="' + pal.dim + '" stroke-width="1"/>';
        s += '<text x="' + ((dxA + dxB) / 2) + '" y="189" text-anchor="middle" fill="' + pal.text + '" font-size="9.2" font-weight="600">' + fx(spanLens[di], 1) + 'm</text>';
      }
    } else {
      s += drawDimLine(x0, 193, x1, 193, "l₀ = " + fx(g.l0, 2) + " m", pal, "be", -4);
    }
    s += '</svg>';
    return s;
  }

  function drawBeamSectionSVG(res, pal) {
    var g = res.geom, fl = res.flex, rb = res.rebar, st = res.shear.stirrup;
    var W = 250, H = 205;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += svgGridDefs("bs", pal);
    s += '<text x="10" y="16" fill="' + pal.muted + '" font-size="10" font-weight="600">截面配筋详图 (' + g.b + '×' + g.h + ')</text>';

    var maxH = 122, maxW = 110;
    var totW = (g.bf > g.b) ? g.bf : g.b;
    var sc = Math.min(maxH / g.h, maxW / totW);
    var bw = Math.max(44, g.b * sc);
    var bh = Math.max(76, g.h * sc);
    var cx = 124, yTop = 34;
    var bx = cx - bw / 2, yBot = yTop + bh;

    // 截面轮廓（矩形或T形）
    if (g.bf > g.b && g.hf > 0) {
      var bfw = Math.min(165, Math.max(bw + 34, g.bf * sc));
      var hfh = Math.max(16, g.hf * sc);
      var fL = cx - bfw / 2, fR = cx + bfw / 2;
      var poly = fL + ',' + yTop + ' ' + fR + ',' + yTop + ' ' + fR + ',' + (yTop + hfh) + ' ' +
                 (bx + bw) + ',' + (yTop + hfh) + ' ' + (bx + bw) + ',' + yBot + ' ' +
                 bx + ',' + yBot + ' ' + bx + ',' + (yTop + hfh) + ' ' + fL + ',' + (yTop + hfh);
      s += '<polygon points="' + poly + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.6"/>';
    } else {
      s += '<rect x="' + bx + '" y="' + yTop + '" width="' + bw + '" height="' + bh + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.6"/>';
    }

    // 受压区高度 x 阴影
    var xRatio = clamp(fl.x / g.h, 0, 0.72);
    var xPx = xRatio * bh;
    var topTension = res.forces.ctrlSide === "top";
    if (xPx > 2) {
      var xy = topTension ? (yBot - xPx) : yTop;
      s += '<rect x="' + (bx + 1) + '" y="' + xy + '" width="' + (bw - 2) + '" height="' + xPx + '" fill="' + pal.compFill + '" stroke="none"/>';
      var yNA = topTension ? (yBot - xPx) : (yTop + xPx);
      s += '<line x1="' + (bx - 12) + '" y1="' + yNA + '" x2="' + (bx + bw + 12) + '" y2="' + yNA + '" stroke="' + pal.compStroke + '" stroke-width="1.1" stroke-dasharray="4,2"/>';
      s += '<text x="' + (bx + bw + 14) + '" y="' + (yNA + 3) + '" fill="' + pal.compStroke + '" font-size="9.5">x=' + fx(fl.x, 0) + '</text>';
    }

    // 箍筋闭环
    var pad = Math.max(6, Math.min(11, g.c * sc + 3));
    s += '<rect x="' + (bx + pad) + '" y="' + (yTop + pad) + '" width="' + (bw - 2 * pad) + '" height="' + (bh - 2 * pad) + '" rx="3" fill="none" stroke="' + pal.stirrup + '" stroke-width="1.3"/>';

    // 主筋（支持 1~3 排真实绘制）与架立/受压筋圆点
    var drawMultiRows = function (barObj, yOuter, dirToInside, color, r) {
      var out = "";
      var xL = bx + pad + 4, xR = bx + bw - pad - 4;
      var counts = (barObj && barObj.rowCounts && barObj.rowCounts.length) ? barObj.rowCounts : [Math.min(barObj.n || 2, 6)];
      var rowStep = Math.max(7.5, Math.min(11, (barObj.d + (barObj.svMin || 25)) * sc));
      for (var k = 0; k < Math.min(counts.length, 3); k++) {
        var n = Math.min(counts[k], 7);
        var yPos = yOuter + dirToInside * k * rowStep;
        for (var i = 0; i < n; i++) {
          var rx = n === 1 ? cx : xL + (xR - xL) * i / (n - 1);
          out += '<circle cx="' + rx + '" cy="' + yPos + '" r="' + r + '" fill="' + color + '"/>';
        }
      }
      return out;
    };
    var yMain = topTension ? (yTop + pad + 5) : (yBot - pad - 5);
    var yComp = topTension ? (yBot - pad - 5) : (yTop + pad + 5);
    s += drawMultiRows(rb.mainBar, yMain, topTension ? 1 : -1, pal.rebarMain, 3.3);
    s += drawMultiRows(rb.compBar, yComp, topTension ? -1 : 1, pal.rebarComp, 2.6);

    // 尺寸标注 b, h, h0
    s += drawDimLine(bx, yBot + 16, bx + bw, yBot + 16, "b=" + g.b, pal, "bs", 13);
    s += '<line x1="' + (bx - 16) + '" y1="' + yTop + '" x2="' + (bx - 16) + '" y2="' + yBot + '" stroke="' + pal.dim + '" stroke-width="1" marker-start="url(#darr-bs)" marker-end="url(#darr-bs)"/>';
    s += '<text x="' + (bx - 21) + '" y="' + ((yTop + yBot) / 2 + 3) + '" text-anchor="end" fill="' + pal.text + '" font-size="10" font-weight="600">h=' + g.h + '</text>';

    // 右侧配筋引出标注（含排数提示）
    var lx = bx + bw + 12;
    s += '<text x="' + lx + '" y="' + (yMain + 3) + '" fill="' + (rb.mainBar.layoutOk ? pal.rebarMain : pal.fail) + '" font-size="10" font-weight="700">' + esc(rb.mainBar.text) + '</text>';
    if (rb.mainBar.rows > 1) {
      s += '<text x="' + lx + '" y="' + (yMain + (topTension ? 14 : -9)) + '" fill="' + (rb.mainBar.rowsOk ? pal.accent : pal.fail) + '" font-size="9">' + rb.mainBar.rows + '排 · sn=' + fx(rb.mainBar.clear, 0) + 'mm</text>';
    }
    s += '<text x="' + lx + '" y="' + (yComp + 3) + '" fill="' + pal.rebarComp + '" font-size="9.5" font-weight="600">' + esc(rb.compBar.text) + '</text>';
    s += '<text x="10" y="196" fill="' + pal.stirrup + '" font-size="9.6" font-weight="600">箍筋 ' + esc(st.text) + '  |  h₀=' + fx(g.h0, 0) + 'mm  (' + rb.mainBar.rows + '排)</text>';
    s += '</svg>';
    return s;
  }

  function drawSlabPlanSVG(res, pal) {
    var p = res.params, g = res.geom, f = res.forces;
    var W = 320, H = 205;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += svgGridDefs("sp", pal);

    var isTwo = p.slabType === "twoway";
    var isLoad = p.inputMode === "load";
    var headTxt = isTwo ? "双向板平面" : ("单向板 · " + (BEAM_BC_LABELS[p.bcOneWay] || ""));
    s += '<text x="10" y="15" fill="' + pal.muted + '" font-size="9.8" font-weight="600">' + esc(headTxt) + '</text>';
    if (isTwo && isLoad) {
      s += '<text x="' + (W - 8) + '" y="15" text-anchor="end" fill="' + pal.accent + '" font-size="9">点击四边切换：固结/铰接/自由</text>';
    }

    var ratio = isTwo ? clamp(g.lx / Math.max(g.ly, 0.1), 0.5, 1.0) : 0.6;
    var rw = 166, rh = Math.round(rw * ratio);
    if (rh < 84) { rh = 84; }
    if (rh > 112) { rh = 112; }
    var x0 = (W - rw) / 2, y0 = 38;
    var x1 = x0 + rw, y1 = y0 + rh;

    s += '<rect x="' + x0 + '" y="' + y0 + '" width="' + rw + '" height="' + rh + '" fill="' + pal.concFill + '" stroke="none"/>';

    // 四边状态
    var edges = isTwo
      ? (g.edges || p.edges || { top: "fixed", right: "fixed", bottom: "fixed", left: "fixed" })
      : {
          top: "free", bottom: "free",
          left: (p.bcOneWay === "simply" ? "pin" : "fixed"),
          right: (p.bcOneWay === "cantilever" ? "free" : (p.bcOneWay === "fixed_fixed" ? "fixed" : "pin"))
        };

    var drawSlabEdge = function (edgeKey, ax, ay, bx, by, kind, pillX, pillY, clickable) {
      var lineSvg = "";
      if (kind === "fixed") {
        lineSvg = '<line x1="' + ax + '" y1="' + ay + '" x2="' + bx + '" y2="' + by + '" stroke="' + pal.accent + '" stroke-width="3.6"/>';
      } else if (kind === "pin") {
        lineSvg = '<line x1="' + ax + '" y1="' + ay + '" x2="' + bx + '" y2="' + by + '" stroke="' + pal.momentStroke + '" stroke-width="2" stroke-dasharray="6,3"/>';
      } else {
        lineSvg = '<line x1="' + ax + '" y1="' + ay + '" x2="' + bx + '" y2="' + by + '" stroke="' + pal.load + '" stroke-width="1.5" stroke-dasharray="2,3"/>';
      }
      if (!clickable) { return lineSvg; }
      var pillFill = kind === "fixed" ? pal.accent : (kind === "pin" ? pal.momentStroke : pal.load);
      var isHoriz = Math.abs(ay - by) < 1;
      var hitRect = isHoriz
        ? '<rect x="' + Math.min(ax, bx) + '" y="' + (ay - 9) + '" width="' + Math.abs(bx - ax) + '" height="18" fill="transparent" class="tbx-hit-area"/>'
        : '<rect x="' + (ax - 9) + '" y="' + Math.min(ay, by) + '" width="18" height="' + Math.abs(by - ay) + '" fill="transparent" class="tbx-hit-area"/>';
      return '<g class="tbx-hit" data-slab-edge="' + edgeKey + '">' +
        '<title>点击切换该边边界（当前：' + EDGE_LABEL[kind] + '）</title>' +
        hitRect + lineSvg +
        '<rect x="' + (pillX - 13) + '" y="' + (pillY - 7.5) + '" width="26" height="15" rx="7.5" fill="' + pillFill + '" class="tbx-pill-bg"/>' +
        '<text x="' + pillX + '" y="' + (pillY + 3) + '" text-anchor="middle" fill="#1b2030" font-size="8.8" font-weight="700">' + EDGE_LABEL[kind] + '</text>' +
        '</g>';
    };

    var mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    var clickTwo = isTwo && isLoad;
    s += drawSlabEdge("top",    x0, y0, x1, y0, edges.top,    mx, y0 - 11, clickTwo);
    s += drawSlabEdge("right",  x1, y0, x1, y1, edges.right,  x1 + 17, my, clickTwo);
    s += drawSlabEdge("bottom", x0, y1, x1, y1, edges.bottom, mx, y1 + 11, clickTwo);
    s += drawSlabEdge("left",   x0, y0, x0, y1, edges.left,   x0 - 17, my, clickTwo);

    // 内部受力方向双箭头与弯矩标注
    if (isTwo) {
      s += '<line x1="' + (mx - 14) + '" y1="' + (y0 + 12) + '" x2="' + (mx - 14) + '" y2="' + (y1 - 12) + '" stroke="' + pal.rebarMain + '" stroke-width="1.4" marker-start="url(#darr-sp)" marker-end="url(#darr-sp)"/>';
      if (f.My > 1e-3) {
        s += '<line x1="' + (x0 + 16) + '" y1="' + (my + 12) + '" x2="' + (x1 - 16) + '" y2="' + (my + 12) + '" stroke="' + pal.stirrup + '" stroke-width="1.2" marker-start="url(#darr-sp)" marker-end="url(#darr-sp)"/>';
      }
      s += '<text x="' + (mx - 4) + '" y="' + (my - 3) + '" fill="' + pal.rebarMain + '" font-size="10.2" font-weight="700">Mx=' + fx(f.Mx, 1) + '</text>';
      if (f.My > 1e-3) {
        s += '<text x="' + (mx - 4) + '" y="' + (my + 25) + '" fill="' + pal.stirrup + '" font-size="9.6" font-weight="600">My=' + fx(f.My, 1) + '</text>';
      }
      s += drawDimLine(x0, y1 + 27, x1, y1 + 27, "长跨 ly = " + fx(g.ly, 2) + " m", pal, "sp", 11);
      s += '<text x="' + (x0 - 34) + '" y="' + (my + 3) + '" text-anchor="end" fill="' + pal.text + '" font-size="9.5" font-weight="600">lx=' + fx(g.lx, 2) + '</text>';
    } else {
      s += '<line x1="' + (x0 + 16) + '" y1="' + my + '" x2="' + (x1 - 16) + '" y2="' + my + '" stroke="' + pal.rebarMain + '" stroke-width="1.8" marker-start="url(#darr-sp)" marker-end="url(#darr-sp)"/>';
      s += '<text x="' + mx + '" y="' + (my - 8) + '" text-anchor="middle" fill="' + pal.rebarMain + '" font-size="10.5" font-weight="700">M = ' + fx(Math.max(f.Mx, f.MxSup), 2) + ' kN·m/m</text>';
      s += drawDimLine(x0, y1 + 18, x1, y1 + 18, "计算跨度 l₀ = " + fx(g.lx, 2) + " m", pal, "sp", 12);
    }

    // 底部图例
    s += '<text x="10" y="198" fill="' + pal.muted + '" font-size="9">实线=固结  虚线=铰接  点线=自由  q=' + fx(res.loads.qd, 1) + ' kN/m²</text>';
    s += '</svg>';
    return s;
  }

  function drawSlabSectionSVG(res, pal) {
    var g = res.geom, fl = res.flexX, rb = res.rebar;
    var W = 250, H = 205;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += svgGridDefs("ss", pal);
    s += '<text x="10" y="16" fill="' + pal.muted + '" font-size="10" font-weight="600">1000mm 板带剖面 (h=' + g.h + 'mm)</text>';

    var x0 = 42, x1 = 224, bh = clamp(g.h * 0.55, 58, 92);
    var yTop = 58, yBot = yTop + bh;
    s += '<rect x="' + x0 + '" y="' + yTop + '" width="' + (x1 - x0) + '" height="' + bh + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.6"/>';

    // 受压区高度 x
    var xPx = clamp(fl.x / g.h, 0, 0.65) * bh;
    if (xPx > 2) {
      s += '<rect x="' + (x0 + 1) + '" y="' + (yTop + 1) + '" width="' + (x1 - x0 - 2) + '" height="' + xPx + '" fill="' + pal.compFill + '"/>';
      s += '<line x1="' + (x0 - 8) + '" y1="' + (yTop + xPx) + '" x2="' + (x1 + 8) + '" y2="' + (yTop + xPx) + '" stroke="' + pal.compStroke + '" stroke-width="1" stroke-dasharray="4,2"/>';
    }

    // 底部纵筋线 + 分布筋圆点
    var yBar = yBot - 11;
    s += '<line x1="' + (x0 + 6) + '" y1="' + yBar + '" x2="' + (x1 - 6) + '" y2="' + yBar + '" stroke="' + pal.rebarMain + '" stroke-width="2.2"/>';
    for (var i = 0; i < 6; i++) {
      var cx = x0 + 18 + i * ((x1 - x0 - 36) / 5);
      s += '<circle cx="' + cx + '" cy="' + (yBar - 4.5) + '" r="2.7" fill="' + pal.rebarComp + '"/>';
    }
    // 顶部支座负筋（如有）
    if (rb.barXSup) {
      s += '<line x1="' + (x0 + 6) + '" y1="' + (yTop + 11) + '" x2="' + (x0 + 70) + '" y2="' + (yTop + 11) + '" stroke="' + pal.accent + '" stroke-width="2"/>';
      s += '<text x="' + (x0 + 74) + '" y="' + (yTop + 14) + '" fill="' + pal.accent + '" font-size="9.5" font-weight="600">支座 ' + esc(rb.barXSup.text) + '</text>';
    }

    // 厚度标注
    s += '<line x1="' + (x0 - 15) + '" y1="' + yTop + '" x2="' + (x0 - 15) + '" y2="' + yBot + '" stroke="' + pal.dim + '" stroke-width="1" marker-start="url(#darr-ss)" marker-end="url(#darr-ss)"/>';
    s += '<text x="' + (x0 - 19) + '" y="' + ((yTop + yBot) / 2 + 3) + '" text-anchor="end" fill="' + pal.text + '" font-size="10" font-weight="600">h=' + g.h + '</text>';

    s += '<text x="12" y="' + (yBot + 22) + '" fill="' + pal.rebarMain + '" font-size="10.5" font-weight="700">底筋(X向): ' + esc(rb.barX.text) + '  (As=' + fx(rb.barX.area, 0) + 'mm²/m)</text>';
    s += '<text x="12" y="' + (yBot + 38) + '" fill="' + pal.rebarComp + '" font-size="10" font-weight="600">' + (res.params.slabType === "twoway" ? "底筋(Y向): " : "分布筋: ") + esc(rb.barY.text) + '  |  h₀=' + fx(g.h0x, 0) + 'mm</text>';
    s += '</svg>';
    return s;
  }

  function drawColElevationSVG(res, pal) {
    var g = res.geom, f = res.forces, e = res.ecc;
    var W = 320, H = 205;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += svgGridDefs("ce", pal);
    s += '<text x="10" y="16" fill="' + pal.muted + '" font-size="9.8" font-weight="600">双向偏压柱立面 · ηns,x/y=' + fx(e.etaNsX, 2) + '/' + fx(e.etaNsY, 2) + '</text>';

    var cx = 148, cw = 26, yTop = 52, yBot = 176;
    // 柱身
    s += '<rect x="' + (cx - cw / 2) + '" y="' + yTop + '" width="' + cw + '" height="' + (yBot - yTop) + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.5"/>';
    // 柱底固支
    s += '<line x1="' + (cx - 26) + '" y1="' + yBot + '" x2="' + (cx + 26) + '" y2="' + yBot + '" stroke="' + pal.accent + '" stroke-width="2.2"/>';
    for (var k = -20; k <= 20; k += 8) {
      s += '<line x1="' + (cx + k) + '" y1="' + yBot + '" x2="' + (cx + k - 6) + '" y2="' + (yBot + 8) + '" stroke="' + pal.accent + '" stroke-width="1.1"/>';
    }
    // 二阶侧向挠曲虚线
    s += '<path d="M ' + cx + ' ' + yBot + ' Q ' + (cx + 16) + ' ' + ((yTop + yBot) / 2) + ' ' + cx + ' ' + yTop + '" fill="none" stroke="' + pal.momentStroke + '" stroke-width="1.5" stroke-dasharray="4,3"/>';

    // 轴力 N 与偏心距 e0
    var eShift = clamp(e.e0 / Math.max(g.h, 1) * 34, 4, 24);
    var nx = cx + eShift;
    s += '<line x1="' + nx + '" y1="22" x2="' + nx + '" y2="' + (yTop - 4) + '" stroke="' + pal.load + '" stroke-width="2.2" marker-end="url(#arr-ce)"/>';
    s += '<text x="' + (nx + 8) + '" y="34" fill="' + pal.load + '" font-size="10.5" font-weight="700">N=' + fx(f.Nd, 0) + ' kN</text>';
    s += '<text x="' + (nx + 8) + '" y="47" fill="' + pal.accent + '" font-size="9.5">e₀=' + fx(e.e0, 0) + 'mm (eᵢ=' + fx(e.ei, 0) + ')</text>';

    // 弯矩弧与剪力箭头
    s += '<path d="M ' + (cx - 28) + ' ' + (yTop + 8) + ' A 20 14 0 0 1 ' + (cx - 8) + ' ' + (yTop - 12) + '" fill="none" stroke="' + pal.momentStroke + '" stroke-width="1.7" marker-end="url(#arr-ce)"/>';
    s += '<text x="' + (cx - 32) + '" y="' + (yTop + 2) + '" text-anchor="end" fill="' + pal.momentStroke + '" font-size="9.5" font-weight="700">Mx=' + fx(f.Mxd, 0) + (f.Myd > 0.1 ? (' My=' + fx(f.Myd, 0)) : '') + '</text>';
    s += '<line x1="' + (cx - 46) + '" y1="' + (yTop + 26) + '" x2="' + (cx - cw / 2 - 4) + '" y2="' + (yTop + 26) + '" stroke="' + pal.rebarComp + '" stroke-width="1.7" marker-end="url(#arr-ce)"/>';
    s += '<text x="' + (cx - 48) + '" y="' + (yTop + 29) + '" text-anchor="end" fill="' + pal.rebarComp + '" font-size="9.2" font-weight="600">Vy=' + fx(f.Vyd, 0) + (f.Vxd > 0.1 ? (' Vx=' + fx(f.Vxd, 0)) : '') + '</text>';

    // 高度与长细比标注
    s += '<line x1="' + (cx + 42) + '" y1="' + yTop + '" x2="' + (cx + 42) + '" y2="' + yBot + '" stroke="' + pal.dim + '" stroke-width="1" marker-start="url(#darr-ce)" marker-end="url(#darr-ce)"/>';
    s += '<text x="' + (cx + 48) + '" y="' + ((yTop + yBot) / 2 - 4) + '" fill="' + pal.text + '" font-size="10" font-weight="600">H₀=' + fx(g.H0, 2) + 'm</text>';
    s += '<text x="' + (cx + 48) + '" y="' + ((yTop + yBot) / 2 + 10) + '" fill="' + pal.muted + '" font-size="9.5">l₀=' + fx(g.l0, 2) + 'm</text>';
    s += '<text x="' + (cx + 48) + '" y="' + ((yTop + yBot) / 2 + 24) + '" fill="' + pal.accent + '" font-size="9.5">l₀/h=' + fx(e.slender, 1) + '</text>';

    var eccTxt = e.eccType === "large" ? "大偏心受压" : (e.eccType === "small" ? "小偏心受压" : "受弯控制");
    s += '<text x="10" y="196" fill="' + pal.text + '" font-size="9.8" font-weight="600">判别：' + eccTxt + '  |  轴压比 μN=' + fx(res.axial.muN, 3) + ' / ' + fx(res.axial.muLim, 2) + '</text>';
    s += '</svg>';
    return s;
  }

  function drawColSectionSVG(res, pal) {
    var g = res.geom, e = res.ecc, rb = res.rebar, st = res.shear.stirrup;
    var W = 250, H = 205;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += svgGridDefs("cs", pal);
    s += '<text x="10" y="16" fill="' + pal.muted + '" font-size="10" font-weight="600">柱截面配筋 (' + g.b + '×' + g.h + ')</text>';

    var sc = Math.min(116 / g.h, 112 / g.b);
    var bw = Math.max(66, g.b * sc), bh = Math.max(66, g.h * sc);
    var cx = 120, yTop = 36, bx = cx - bw / 2, yBot = yTop + bh;

    s += '<rect x="' + bx + '" y="' + yTop + '" width="' + bw + '" height="' + bh + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.6"/>';

    // 受压区（上部受压，下部受拉/小偏压远侧）
    var xPx = clamp(e.x / g.h, 0, 1.0) * bh;
    if (xPx > 2) {
      s += '<rect x="' + (bx + 1) + '" y="' + (yTop + 1) + '" width="' + (bw - 2) + '" height="' + Math.min(xPx, bh - 2) + '" fill="' + pal.compFill + '"/>';
      if (xPx < bh - 2) {
        s += '<line x1="' + (bx - 10) + '" y1="' + (yTop + xPx) + '" x2="' + (bx + bw + 10) + '" y2="' + (yTop + xPx) + '" stroke="' + pal.compStroke + '" stroke-width="1.1" stroke-dasharray="4,2"/>';
        s += '<text x="' + (bx + bw + 12) + '" y="' + (yTop + xPx + 3) + '" fill="' + pal.compStroke + '" font-size="9.5">x=' + fx(e.x, 0) + '</text>';
      }
    }

    // 箍筋
    var pad = 9;
    s += '<rect x="' + (bx + pad) + '" y="' + (yTop + pad) + '" width="' + (bw - 2 * pad) + '" height="' + (bh - 2 * pad) + '" rx="3" fill="none" stroke="' + pal.stirrup + '" stroke-width="1.3"/>';

    // 对称配筋上下多排（支持 1~3 排真实绘制）+ 侧面构造筋示意
    var counts = (rb.sideBar.rowCounts && rb.sideBar.rowCounts.length) ? rb.sideBar.rowCounts : [Math.min(rb.sideBar.n, 6)];
    var xL = bx + pad + 4, xR = bx + bw - pad - 4;
    var rowStep = Math.max(7.5, Math.min(11, (rb.sideBar.d + (rb.sideBar.svMin || 30)) * sc));
    for (var rk = 0; rk < Math.min(counts.length, 3); rk++) {
      var nRow = Math.min(counts[rk], 7);
      var dy = rk * rowStep;
      for (var i = 0; i < nRow; i++) {
        var rx = nRow === 1 ? cx : xL + (xR - xL) * i / (nRow - 1);
        s += '<circle cx="' + rx + '" cy="' + (yTop + pad + 4 + dy) + '" r="3.1" fill="' + pal.rebarComp + '"/>';
        s += '<circle cx="' + rx + '" cy="' + (yBot - pad - 4 - dy) + '" r="3.1" fill="' + pal.rebarMain + '"/>';
      }
    }
    // 两侧中间构造筋
    s += '<circle cx="' + xL + '" cy="' + ((yTop + yBot) / 2) + '" r="2.5" fill="' + pal.dim + '"/>';
    s += '<circle cx="' + xR + '" cy="' + ((yTop + yBot) / 2) + '" r="2.5" fill="' + pal.dim + '"/>';

    // 标注
    s += drawDimLine(bx, yBot + 16, bx + bw, yBot + 16, "b=" + g.b, pal, "cs", 12);
    s += '<line x1="' + (bx - 16) + '" y1="' + yTop + '" x2="' + (bx - 16) + '" y2="' + yBot + '" stroke="' + pal.dim + '" stroke-width="1" marker-start="url(#darr-cs)" marker-end="url(#darr-cs)"/>';
    s += '<text x="' + (bx - 20) + '" y="' + ((yTop + yBot) / 2 + 3) + '" text-anchor="end" fill="' + pal.text + '" font-size="10" font-weight="600">h=' + g.h + '</text>';

    var lx = bx + bw + 10;
    s += '<text x="' + lx + '" y="' + (yTop + 16) + '" fill="' + pal.rebarComp + '" font-size="9.5" font-weight="700">As\' ' + esc(rb.sideBar.text) + '</text>';
    s += '<text x="' + lx + '" y="' + (yBot - 6) + '" fill="' + (rb.sideBar.layoutOk ? pal.rebarMain : pal.fail) + '" font-size="9.5" font-weight="700">As ' + esc(rb.sideBar.text) + '</text>';
    s += '<text x="10" y="196" fill="' + pal.stirrup + '" font-size="9.5" font-weight="600">箍筋 ' + esc(st.text) + ' | ρ=' + fx(rb.rhoAllActual * 100, 2) + '% | ' + rb.sideBar.rows + '排</text>';
    s += '</svg>';
    return s;
  }

  function getSteelEngine() {
    if (global.FrameSteelToolbox) { return global.FrameSteelToolbox; }
    if (typeof require === "function") {
      try { return require("./steel_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getFootingEngine() {
    if (global.FrameFootingToolbox) { return global.FrameFootingToolbox; }
    if (typeof require === "function") {
      try { return require("./footing_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getPkpmEngine() {
    if (global.FramePkpmSteelToolbox) { return global.FramePkpmSteelToolbox; }
    if (typeof require === "function") {
      try { return require("./pkpm_steel_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getStairEngine() {
    if (global.FrameStairToolbox) { return global.FrameStairToolbox; }
    if (typeof require === "function") {
      try { return require("./stair_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getRetainingWallEngine() {
    if (global.FrameRetainingWallToolbox) { return global.FrameRetainingWallToolbox; }
    if (typeof require === "function") {
      try { return require("./retaining_wall_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getEmbedCorbelEngine() {
    if (global.FrameEmbedCorbelToolbox) { return global.FrameEmbedCorbelToolbox; }
    if (typeof require === "function") {
      try { return require("./embed_corbel_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getSteelConnEngine() {
    if (global.FrameSteelConnToolbox) { return global.FrameSteelConnToolbox; }
    if (typeof require === "function") {
      try { return require("./steel_conn_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getPileCapEngine() {
    if (global.FramePileCapToolbox) { return global.FramePileCapToolbox; }
    if (typeof require === "function") {
      try { return require("./pile_cap_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getRetroBondEngine() {
    if (global.FrameRetroBondToolbox) { return global.FrameRetroBondToolbox; }
    if (typeof require === "function") {
      try { return require("./retro_bond_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function getRetroSectionEngine() {
    if (global.FrameRetroSectionToolbox) { return global.FrameRetroSectionToolbox; }
    if (typeof require === "function") {
      try { return require("./retro_section_toolbox.js"); } catch (e) {}
    }
    return null;
  }

  function renderSchematicSVG(type, res, isLight, viewMode, colLeftView) {
    var pal = palette(isLight);
    if (type === "steel") {
      var st = getSteelEngine();
      return st ? st.renderSteelSVG(res, pal, viewMode) : "";
    }
    if (type === "steel_col") {
      var stc = getSteelEngine();
      return stc ? stc.renderSteelColSVG(res, pal, viewMode) : "";
    }
    if (type === "footing") {
      var ft = getFootingEngine();
      return ft ? ft.renderFootingSVG(res, pal, viewMode) : "";
    }
    if (type === "purlin") {
      var pkP = getPkpmEngine();
      return pkP ? pkP.renderPurlinSVG(res, pal, viewMode) : "";
    }
    if (type === "girt") {
      var pkG = getPkpmEngine();
      return pkG ? pkG.renderGirtSVG(res, pal, viewMode) : "";
    }
    if (type === "crane") {
      var pkC = getPkpmEngine();
      return pkC ? pkC.renderCraneSVG(res, pal, viewMode) : "";
    }
    if (type === "stair") {
      var stE = getStairEngine();
      return stE ? stE.renderStairSVG(res, pal, viewMode) : "";
    }
    if (type === "retaining") {
      var rwE = getRetainingWallEngine();
      return rwE ? rwE.renderRetainingWallSVG(res, pal, viewMode) : "";
    }
    if (type === "embed_anchor") {
      var eaE = getEmbedCorbelEngine();
      return eaE ? eaE.renderEmbedAnchorSVG(res, pal, viewMode) : "";
    }
    if (type === "corbel") {
      var cbE = getEmbedCorbelEngine();
      return cbE ? cbE.renderCorbelSVG(res, pal, viewMode) : "";
    }
    if (type === "steel_base") {
      var sbE = getSteelConnEngine();
      return sbE ? sbE.renderSteelBaseSVG(res, pal, viewMode) : "";
    }
    if (type === "steel_conn") {
      var scE = getSteelConnEngine();
      return scE ? scE.renderSteelConnSVG(res, pal, viewMode) : "";
    }
    if (type === "pile_cap") {
      var pcE = getPileCapEngine();
      return pcE ? pcE.renderPileCapSVG(res, pal, viewMode) : "";
    }
    if (type === "retro_cfrp") {
      var rcE = getRetroBondEngine();
      return rcE ? rcE.renderRetroCfrpSVG(res, pal, viewMode) : "";
    }
    if (type === "retro_steelplate") {
      var rpE = getRetroBondEngine();
      return rpE ? rpE.renderRetroSteelPlateSVG(res, pal, viewMode) : "";
    }
    if (type === "retro_enlarge") {
      var reE = getRetroSectionEngine();
      return reE ? reE.renderRetroEnlargeSVG(res, pal, viewMode) : "";
    }
    if (type === "retro_encase") {
      var rkE = getRetroSectionEngine();
      return rkE ? rkE.renderRetroEncaseSVG(res, pal, viewMode) : "";
    }
    var leftSvg, rightSvg;
    if (type === "beam") {
      leftSvg = drawBeamElevationSVG(res, pal);
      rightSvg = drawBeamSectionSVG(res, pal);
    } else if (type === "slab") {
      leftSvg = drawSlabPlanSVG(res, pal);
      rightSvg = drawSlabSectionSVG(res, pal);
    } else {
      var PMM = getColPMM();
      if (PMM && res.pmm) {
        if (colLeftView === "mxmy") { leftSvg = PMM.drawColMxMyContourSVG(res, pal, { compact: true }); }
        else if (colLeftView === "elev") { leftSvg = drawColElevationSVG(res, pal); }
        else { leftSvg = PMM.drawColPMCurveSVG(res, pal, { compact: true }); }
        rightSvg = PMM.drawColBiaxialSectionSVG(res, pal);
      } else {
        leftSvg = drawColElevationSVG(res, pal);
        rightSvg = drawColSectionSVG(res, pal);
      }
    }
    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + leftSvg + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + rightSvg + '</div>'; }
    return '<div class="tbx-svg-grid">' + leftSvg + rightSvg + '</div>';
  }

  /* ==================== 7. 计算书渲染（简化版 & 详细版） ==================== */

  function badge(ok, okTxt, failTxt) {
    return ok
      ? '<span class="tbx-badge ok">✔ ' + esc(okTxt || "满足") + '</span>'
      : '<span class="tbx-badge fail">✘ ' + esc(failTxt || "不满足") + '</span>';
  }
  function warnBadge(txt) {
    return '<span class="tbx-badge warn">▲ ' + esc(txt) + '</span>';
  }
  function barMeter(ratio, ok) {
    var pct = clamp(ratio * 100, 0, 100);
    var cls = !ok ? "fail" : (ratio > 0.85 ? "warn" : "ok");
    return '<div class="tbx-meter"><span class="tbx-meter-fill ' + cls + '" style="width:' + fx(pct, 1) + '%"></span></div>';
  }

  function renderKpiStrip(res) {
    var items = [];
    if (res.memberType === "beam") {
      items = [
        { sec: "sec-moment", label: "弯矩计算值", val: fx(res.forces.MdCtrl, 1) + " kN·m", sub: "Mu=" + fx(res.rebar.MuProv, 1) + " | V=" + fx(res.forces.Vd, 1) + "kN", ok: res.rebar.capOk && res.shear.shearSecOk },
        { sec: "sec-rebar",  label: "配筋计算/实配", val: res.rebar.mainBar.text, sub: "算" + fx(res.flex.asCalc, 0) + " / 实" + fx(res.rebar.mainBar.area, 0) + " mm²", ok: res.rebar.rebarOk },
        { sec: "sec-detail", label: "有效配筋率 ρeff", val: fx(res.rebar.rhoActualH0 * 100, 2) + "%", sub: (res.seismic ? res.seismic.label + " " : "") + "限≤" + fx(Math.min(res.rebar.rhoMax, res.rebar.rhoMaxSeis || res.rebar.rhoMax) * 100, 2) + "%", ok: res.detailing.ok },
        { sec: "sec-defl",   label: "挠度验算", val: fx(res.defl.val, 2) + " mm", sub: "限值 " + fx(res.defl.allow, 2) + " mm (l₀/" + res.defl.denom + ")", ok: res.defl.ok },
        { sec: "sec-crack",  label: "裂缝验算", val: fx(res.crack.val, 3) + " mm", sub: "限值 " + fx(res.crack.allow, 2) + " mm", ok: res.crack.ok }
      ];
    } else if (res.memberType === "slab") {
      items = [
        { sec: "sec-moment", label: "短跨弯矩 Mx", val: fx(res.forces.Mx, 2) + " kN·m", sub: res.params.slabType === "twoway" ? ("My=" + fx(res.forces.My, 2) + " kN·m/m") : ("Mk=" + fx(res.forces.Mxk, 2) + " kN·m/m"), ok: res.shear.shearOk },
        { sec: "sec-rebar",  label: "实配板筋", val: res.rebar.barX.text, sub: "算" + fx(res.flexX.asCalc, 0) + " / 实" + fx(res.rebar.barX.area, 0) + " mm²/m", ok: res.rebar.rebarOk },
        { sec: "sec-detail", label: "构造配筋率", val: fx(res.rebar.rhoActualX * 100, 2) + "%", sub: "最小 " + fx(res.rebar.rhoMin * 100, 2) + "% | h≥" + res.geom.hMin, ok: res.detailing.ok },
        { sec: "sec-defl",   label: "挠度验算", val: fx(res.defl.val, 2) + " mm", sub: "限值 " + fx(res.defl.allow, 2) + " mm", ok: res.defl.ok },
        { sec: "sec-crack",  label: "裂缝验算", val: fx(res.crack.val, 3) + " mm", sub: "限值 " + fx(res.crack.allow, 2) + " mm", ok: res.crack.ok }
      ];
    } else if (res.memberType === "steel") {
      var sst = res.strength, ssb = res.stability, sloc = res.local, ssl = res.slender;
      items = [
        { sec: "sec-strength", label: "强度验算", val: "η=" + fx(sst.etaMax, 3), sub: "σ=" + fx(sst.sigTotal, 0) + " / τ=" + fx(sst.tauMax, 0) + " MPa", ok: sst.ok },
        { sec: "sec-stab",     label: "整体稳定", val: "η=" + fx(ssb.etaMax, 3), sub: "φx=" + fx(ssb.phiX, 2) + " φy=" + fx(ssb.phiY, 2) + " φb=" + fx(ssb.phiB, 2), ok: ssb.ok },
        { sec: "sec-local",    label: "局部稳定", val: sloc.secClass + "级", sub: "Ae/A=" + fx(sloc.effAreaRatio * 100, 0) + "% · " + (sloc.localOk ? "满足" : "超限"), ok: sloc.localOk },
        { sec: "sec-slender",  label: "长细比",   val: fx(ssl.lamMax, 1), sub: "λx=" + fx(ssl.lamX, 0) + " / λy=" + fx(ssl.lamYZ, 0) + " ≤ " + ssl.lamLim, ok: ssl.ok },
        { sec: "sec-strength", label: "综合控制", val: "η=" + fx(res.etaMax, 3), sub: res.ok ? "满足规范" : (res.failCount + "项超限"), ok: res.ok }
      ];
    } else if (res.memberType === "footing") {
      var fte = getFootingEngine();
      items = fte ? fte.renderFootingKpi(res) : [];
    } else if (res.memberType === "purlin") {
      var pkPk = getPkpmEngine();
      items = pkPk ? pkPk.renderPurlinKpi(res) : [];
    } else if (res.memberType === "girt") {
      var pkGk = getPkpmEngine();
      items = pkGk ? pkGk.renderGirtKpi(res) : [];
    } else if (res.memberType === "crane") {
      var pkCk = getPkpmEngine();
      items = pkCk ? pkCk.renderCraneKpi(res) : [];
    } else if (res.memberType === "stair") {
      var stK = getStairEngine();
      items = stK ? stK.renderStairKpi(res) : [];
    } else if (res.memberType === "retaining") {
      var rwK = getRetainingWallEngine();
      items = rwK ? rwK.renderRetainingWallKpi(res) : [];
    } else if (res.memberType === "embed_anchor") {
      var eaK = getEmbedCorbelEngine();
      items = eaK ? eaK.renderEmbedAnchorKpi(res) : [];
    } else if (res.memberType === "corbel") {
      var cbK = getEmbedCorbelEngine();
      items = cbK ? cbK.renderCorbelKpi(res) : [];
    } else if (res.memberType === "steel_base") {
      var sbK = getSteelConnEngine();
      items = sbK ? sbK.renderSteelBaseKpi(res) : [];
    } else if (res.memberType === "steel_conn") {
      var scK = getSteelConnEngine();
      items = scK ? scK.renderSteelConnKpi(res) : [];
    } else if (res.memberType === "pile_cap") {
      var pcK = getPileCapEngine();
      items = pcK ? pcK.renderPileCapKpi(res) : [];
    } else if (res.memberType === "retro_cfrp") {
      var rcK = getRetroBondEngine();
      items = rcK ? rcK.renderRetroCfrpKpi(res) : [];
    } else if (res.memberType === "retro_steelplate") {
      var rpK = getRetroBondEngine();
      items = rpK ? rpK.renderRetroSteelPlateKpi(res) : [];
    } else if (res.memberType === "retro_enlarge") {
      var reK = getRetroSectionEngine();
      items = reK ? reK.renderRetroEnlargeKpi(res) : [];
    } else if (res.memberType === "retro_encase") {
      var rkK = getRetroSectionEngine();
      items = rkK ? rkK.renderRetroEncaseKpi(res) : [];
    } else if (res.memberType === "steel_col") {
      var cst = res.strength, csb = res.stability, cloc = res.local, csl = res.slender, cc2 = res.column, cseis = res.seismic;
      items = [
        { sec: "sec-stab",     label: "压弯稳定", val: "η=" + fx(csb.etaMax, 3), sub: "φx=" + fx(csb.phiX, 2) + " φy=" + fx(csb.phiY, 2) + " | μ=" + fx(cc2.muX, 2) + "/" + fx(cc2.muY, 2), ok: csb.ok },
        { sec: "sec-strength", label: "截面强度", val: "η=" + fx(cst.etaMax, 3), sub: "σ=" + fx(cst.sigTotal, 0) + " / τ=" + fx(cst.tauMax, 0) + " MPa", ok: cst.ok },
        { sec: "sec-slender",  label: "柱长细比", val: fx(csl.lamMax, 1), sub: "λx=" + fx(csl.lamX, 0) + " / λy=" + fx(csl.lamYZ, 0) + " ≤ " + csl.lamLim, ok: csl.ok },
        { sec: "sec-local",    label: "局部稳定", val: cloc.secClass + "级", sub: cseis.reqClass ? ("抗震≤" + cseis.reqClass + " · " + (cloc.localOk ? "满足" : "超限")) : ("Ae/A=" + fx(cloc.effAreaRatio * 100, 0) + "% · " + (cloc.localOk ? "满足" : "超限")), ok: cloc.localOk },
        { sec: "sec-geom",     label: "轴压比/综合", val: "n=" + fx(cc2.nu, 3), sub: cseis.label + (res.ok ? " · 通过" : (" · " + res.failCount + "项超限")), ok: res.ok }
      ];
    } else {
      var cp = res.pmm, cg = res.rebar.cage;
      items = [
        { sec: "sec-pmm",    label: "PMM 包络利用", val: "η=" + fx(cp.etaPMM, 3), sub: "K=" + fx(cp.safetyFactor, 2) + " | M=" + fx(res.forces.MresDesign, 0) + "/" + fx(cp.McapRes, 0), ok: cp.ok },
        { sec: "sec-rebar",  label: "四边实配纵筋", val: cg.shortText, sub: "总" + fx(res.rebar.asTotalProv, 0) + "mm² (ρ=" + fx(res.rebar.rhoAllActual * 100, 2) + "%)", ok: res.rebar.rebarOk },
        { sec: "sec-shear",  label: "双向受剪耦合", val: "ηV=" + fx(res.shear.etaBiShear, 2), sub: res.shear.stirrup.text, ok: res.shear.shearOk },
        { sec: "sec-detail", label: "轴压比 / 构造", val: fx(res.axial.muN, 3) + " / " + fx(res.axial.muLim, 2), sub: "sn=" + fx(Math.min(cg.clearX, cg.clearY), 0) + "mm | c=" + res.geom.c, ok: res.detailing.ok },
        { sec: "sec-crack",  label: "稳定 / 裂缝", val: res.crack.noCrack ? "0.000 mm" : (fx(res.crack.val, 3) + " mm"), sub: "l₀/h=" + fx(res.defl.slender, 1) + " | f=" + fx(res.defl.val, 1) + "mm", ok: res.defl.ok && res.crack.ok }
      ];
    }
    return '<div class="tbx-kpi-grid">' + items.map(function (it) {
      return '<button type="button" class="tbx-kpi ' + (it.ok ? "ok" : "fail") + '" data-jump="' + it.sec + '">' +
        '<div class="tbx-kpi-top"><span>' + esc(it.label) + '</span><i>' + (it.ok ? "✔" : "✘") + '</i></div>' +
        '<div class="tbx-kpi-val">' + esc(it.val) + '</div>' +
        '<div class="tbx-kpi-sub">' + esc(it.sub) + '</div>' +
        '</button>';
    }).join("") + '</div>';
  }

  function auditHeaderHtml(codeName, extra) {
    return '<div class="tbx-audit-meta">' +
      '<span><b>计算依据：</b>' + esc(codeName) + '</span>' +
      '<span><b>采用单位：</b>尺寸 mm · 跨度 m · 力 kN · 弯矩 kN·m · 应力 MPa (N/mm²)</span>' +
      (extra ? ('<span>' + esc(extra) + '</span>') : '') +
      '</div>';
  }
  function eqStep(title, clause, lines) {
    return '<div class="tbx-eq-step">' +
      '<div class="tbx-eq-head"><span>' + title + '</span>' + (clause ? ('<span class="tbx-clause">' + esc(clause) + '</span>') : '') + '</div>' +
      lines.filter(Boolean).map(function (ln) { return '<div class="tbx-eq-sub">' + ln + '</div>'; }).join("") +
      '</div>';
  }
  function auditSignHtml() {
    return '<div class="tbx-sign-bar"><span>计算：______________</span><span>校对：______________</span><span>审核：______________</span><span>日期：______________</span></div>';
  }

  /* ---- 梁计算书 HTML ---- */
  function renderBeamCalcHtml(r, mode) {
    var g = r.geom, f = r.forces, l = r.loads, rb = r.rebar, sh = r.shear, dt = r.detailing, sv = r.service;
    var h = [];
    var isDetail = (mode === "detail");
    var titlePrefix = isDetail ? "钢筋混凝土受弯梁详细计算书" : "钢筋混凝土受弯梁简明计算书";

    var seisB = r.seismic || SEISMIC_COL.none;
    var xiLimB = r.xiLim || r.xiB;
    var xLimB = r.xLim || (xiLimB * g.h0);
    var posLblB = (r.isEndZone !== false) ? "梁端" : "跨中";

    h.push('<div class="tbx-doc-title"><h2>' + titlePrefix + '</h2><span class="tbx-doc-code">' + esc(r.params.codeConc) + ' · ' + esc(seisB.label) + ' · ' + esc(r.ev.label) + '</span></div>');

    if (!isDetail) {
      // === 简化版 ===
      h.push('<div class="tbx-card" id="sec-moment"><h3>1. 基本参数与弯矩计算值</h3>');
      h.push('<div class="tbx-kv-grid">' +
        '<div><span>截面尺寸</span><b>' + g.b + ' × ' + g.h + ' mm' + (g.bf > g.b ? (' (T形 bf=' + g.bf + ', hf=' + g.hf + ')') : '') + '</b></div>' +
        '<div><span>计算跨度 l₀</span><b>' + (g.isCont ? (g.spanLengths.map(function (v) { return fx(v, 1); }).join(" + ") + ' m（' + g.spans + '跨连续）') : (fx(g.l0, 2) + ' m（' + esc(r.params.inputMode === "load" ? BEAM_BC_LABELS[r.params.bc] : "直接内力") + '）')) + '</b></div>' +
        '<div><span>材料 / 抗震</span><b>' + esc(r.params.conc) + ' / ' + esc(r.params.rebar) + ' · ' + esc(seisB.label) + (r.xiLimSeismic ? (' (x≤' + fx(xiLimB, 2) + 'h₀)') : ' (x≤ξbh₀)') + '</b></div>' +
        '<div><span>保护层 / h₀</span><b>c = ' + g.c + ' mm / h₀ = ' + fx(g.h0, 0) + ' mm</b></div>' +
        '</div>');
      h.push('<table class="tbx-tbl"><thead><tr><th>内力项</th><th>基本组合设计值</th><th>标准组合值</th><th>准永久组合值</th><th>计算说明</th></tr></thead><tbody>' +
        '<tr><td>控制弯矩 M</td><td><b>' + fx(f.MdCtrl, 2) + ' kN·m</b></td><td>' + fx(f.MkCtrl, 2) + ' kN·m</td><td>' + fx(f.MqCtrl, 2) + ' kN·m</td><td>' + esc(f.mFormulaDesc) + ' · 实配 Mu=' + fx(rb.MuProv, 1) + ' kN·m ' + badge(rb.capOk, "承载力满足", "承载力不足") + '</td></tr>' +
        (f.MdPos > 0 && f.MdNeg > 0 ? ('<tr><td>跨中/支座分项</td><td colspan="3">正弯矩 M跨=' + fx(f.MdPos, 2) + ' kN·m，负弯矩 M支=' + fx(f.MdNeg, 2) + ' kN·m</td><td>控制侧：' + (f.ctrlSide === "top" ? "上部受拉" : "下部受拉") + '</td></tr>') : '') +
        '<tr><td>控制剪力 V</td><td><b>' + fx(f.Vd, 2) + ' kN</b></td><td>—</td><td>—</td><td>截面限值 0.25βcfcbh₀=' + fx(sh.Vmax, 1) + ' kN ' + badge(sh.shearSecOk) + '</td></tr>' +
        '</tbody></table></div>');

      h.push('<div class="tbx-card" id="sec-rebar"><h3>2. 配筋计算值与构造对比</h3>');
      h.push('<table class="tbx-tbl"><thead><tr><th>配筋项目</th><th>计算需要值</th><th>构造最小限值</th><th>控制采用值</th><th>实配方案与面积</th><th>状态</th></tr></thead><tbody>' +
        '<tr><td>主受拉纵筋</td><td>' + fx(r.flex.asCalc, 0) + ' mm²</td><td>' + fx(rb.asMin, 0) + ' mm² (' + fx(rb.rhoMin * 100, 2) + '%)</td><td><b>' + fx(rb.asDesign, 0) + ' mm²</b></td><td><b>' + esc(rb.mainBar.text) + '</b> (' + fx(rb.mainBar.area, 0) + ' mm², +' + fx(rb.margin, 1) + '%)</td><td>' + (rb.serviceControlled ? warnBadge(rb.serviceControlLabel) : (rb.minControlled ? warnBadge("构造控制") : badge(rb.rebarOk))) + '</td></tr>' +
        '<tr><td>受压/架立筋</td><td>' + fx(r.flex.asComp, 0) + ' mm²</td><td>2C12 (226 mm²)</td><td>' + fx(Math.max(r.flex.asComp, 226), 0) + ' mm²</td><td><b>' + esc(rb.compBar.text) + '</b> (' + fx(rb.compBar.area, 0) + ' mm²)</td><td>' + (r.flex.isDouble ? warnBadge("双筋受弯") : badge(true, "适筋")) + '</td></tr>' +
        '<tr><td>抗剪箍筋 Asv/s</td><td>' + fx(sh.asvCalcPerMm * 1000, 0) + ' mm²/m</td><td>' + fx(sh.asvMinPerMm * 1000, 0) + ' mm²/m (' + fx(sh.rhoSvMin * 100, 2) + '%)</td><td>' + fx(sh.asvDesignPerMm * 1000, 0) + ' mm²/m</td><td><b>' + esc(sh.stirrup.text) + '</b> (Vu=' + fx(sh.VuShear, 1) + ' kN)</td><td>' + badge(sh.shearOk) + '</td></tr>' +
        '</tbody></table></div>');

      var xiRatioB = Math.max(0, rb.xRaw) / Math.max(xLimB, 1e-6);
      h.push('<div class="tbx-card" id="sec-detail"><h3>3. 抗震最大配筋率、构造、挠度与裂缝验算汇总</h3>');
      h.push('<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算结果</th><th>规范限值</th><th>利用比</th><th>判定</th></tr></thead><tbody>' +
        '<tr><td>抗震受压区高度 / 对应最大配筋率</td><td><b>x/h₀ = ' + fx(Math.max(0, rb.xRaw) / Math.max(g.h0, 1), 3) + '</b>（ρmax,抗震=' + fx(rb.rhoMaxSeis * 100, 2) + '%）</td><td>≤ ' + fx(xiLimB, 3) + '（' + esc(seisB.label) + posLblB + '）</td><td>' + barMeter(xiRatioB, dt.xiLimOk) + '</td><td>' + badge(dt.xiLimOk, "满足", "受压区超限") + '</td></tr>' +
        '<tr><td>纵筋最小 / 2.5% 最大配筋率</td><td>ρ=' + fx(rb.rhoActual * 100, 2) + '% · <b>ρeff=' + fx(rb.rhoActualH0 * 100, 2) + '%</b></td><td>ρ≥' + fx(rb.rhoMin * 100, 2) + '% 且 ρeff≤2.50%</td><td>' + barMeter(rb.rhoActualH0 / rb.rhoMax, dt.rhoMinOk && dt.rhoMax25Ok) + '</td><td>' + badge(dt.rhoMinOk && dt.rhoMax25Ok, "满足", !dt.rhoMax25Ok ? "超2.5%限值" : "不足") + '</td></tr>' +
        (rb.botTopMin > 0 ? ('<tr><td>梁端底顶纵筋面积比（GB 50011 §6.3.3）</td><td><b>As\'/As = ' + fx(rb.botTopRatio, 2) + '</b></td><td>≥ ' + fx(rb.botTopMin, 2) + '（' + esc(seisB.label) + '）</td><td>' + barMeter(rb.botTopMin / Math.max(rb.botTopRatio, 1e-6), dt.botTopOk) + '</td><td>' + badge(dt.botTopOk) + '</td></tr>') : '') +
        '<tr><td>排布与水平净距（≤3排）</td><td><b>' + rb.mainBar.rows + '排</b>（sn=' + fx(rb.mainBar.clear, 1) + 'mm，as=' + fx(g.asEst, 0) + 'mm）</td><td>≤3排，sn ≥ ' + fx(rb.mainBar.snMin, 0) + ' mm（Φ' + rb.minDia + '~' + rb.maxDia + '）</td><td>' + barMeter(rb.mainBar.rows / 3, dt.layoutOk) + '</td><td>' + badge(dt.layoutOk, rb.mainBar.rows + "排满足", rb.mainBar.rows > 3 ? "超3排" : "净距不足") + '</td></tr>' +
        '<tr><td>保护层厚度 c</td><td>' + g.c + ' mm</td><td>≥ ' + dt.coverMin + ' mm（' + esc(r.ev.label.slice(0, 3)) + '）</td><td>—</td><td>' + badge(dt.coverOk) + '</td></tr>' +
        '<tr id="sec-defl"><td>长期挠度 f（B=' + fx(sv.B / 1e12, 2) + '×10¹²）</td><td><b>' + fx(r.defl.val, 2) + ' mm</b></td><td>[f] = ' + fx(r.defl.allow, 2) + ' mm (l₀/' + r.defl.denom + ')</td><td>' + barMeter(r.defl.ratio, r.defl.ok) + '</td><td>' + badge(r.defl.ok) + '</td></tr>' +
        '<tr id="sec-crack"><td>最大裂缝宽度 wmax</td><td><b>' + fx(r.crack.val, 3) + ' mm</b></td><td>[wmax] = ' + fx(r.crack.allow, 2) + ' mm</td><td>' + barMeter(r.crack.ratio, r.crack.ok) + '</td><td>' + badge(r.crack.ok) + '</td></tr>' +
        '</tbody></table></div>');
    } else {
      // === 详细版（审核级：全公式 + 全参数代入 + 人工可逐项复核） ===
      var ecuB = Math.min(0.0033, 0.0033 - Math.max(0, r.cc.fcu - 50) * 1e-5);
      var dStirB = 8, bNetB = Math.max(rb.mainBar.d, g.b - 2 * g.c - 2 * dStirB);
      var as1Main = Math.PI * rb.mainBar.d * rb.mainBar.d / 4;
      var asv1B = Math.PI * sh.stirrup.d * sh.stirrup.d / 4;
      var a1fcB = r.cc.a1 * r.cc.fc;

      h.push(auditHeaderHtml("《混凝土结构设计规范》" + r.params.codeConc + " / 《建筑抗震设计规范》GB 50011", "抗震等级：" + seisB.label + "（" + posLblB + "） · 环境类别：" + r.ev.label + " · 审核校对级详细计算书"));

      // 一、设计依据、材料指标与截面几何参数
      var rowAsParts = [];
      var rcArr = rb.mainBar.rowCounts || [rb.mainBar.n];
      for (var rk = 0; rk < rcArr.length; rk++) {
        var yk = g.c + dStirB + rb.mainBar.d / 2 + rk * (rb.mainBar.d + (rb.mainBar.svMin || 25));
        rowAsParts.push(rcArr[rk] + "×" + fx(yk, 1));
      }
      h.push('<div class="tbx-sec"><h3>一、设计依据、材料指标与截面有效高度</h3><div class="tbx-formula-box">' +
        eqStep("1. 混凝土与钢筋力学指标查表", r.params.codeConc + " §4.1~§4.2", [
          '混凝土 <b>' + esc(r.params.conc) + '</b>：fcu,k = ' + r.cc.fcu + ' MPa，fc = ' + r.cc.fc + ' MPa，ft = ' + r.cc.ft + ' MPa，ftk = ' + r.cc.ftk + ' MPa，Ec = ' + r.cc.Ec + ' MPa，α₁ = ' + r.cc.a1 + '，β₁ = ' + r.cc.b1 + '，βc = ' + r.cc.bc,
          '受拉纵筋 <b>' + esc(r.params.rebar) + '</b>：fy = ' + r.rb.fy + ' MPa，fy\' = ' + r.rb.fyp + ' MPa，Es = ' + r.rb.Es + ' MPa，相对粘结系数 ν = ' + (r.rb.nu || 1.0) + '；箍筋 <b>' + esc(r.params.stirrupGrade) + '</b>：fyv = ' + r.rbS.fy + ' MPa'
        ]) +
        eqStep("2. 界限相对受压区高度 ξb、抗震限值 ξlim 与极限系数 αs,max", "GB 50010 §6.2.7 / GB 50011 §6.3.3", [
          '混凝土极限压应变：<code>εcu = 0.0033 - (fcu,k - 50)×10⁻⁵ ≤ 0.0033</code> → εcu = <b>' + fx(ecuB, 5) + '</b>',
          '<code>ξb = β₁ / [1 + fy / (Es·εcu)]</code> = ' + r.cc.b1 + ' / [1 + ' + r.rb.fy + ' / (' + r.rb.Es + ' × ' + fx(ecuB, 5) + ')] = <b>' + fx(r.xiB, 4) + '</b>',
          '受压区控制限值（' + esc(seisB.label) + ' · ' + posLblB + '）：' + (r.xiLimSeismic ? ('按 GB 50011 §6.3.3 取 <code>ξlim = <b>' + fx(xiLimB, 3) + '</b></code> ≤ ξb = ' + fx(r.xiB, 4)) : ('取界限值 <code>ξlim = ξb = <b>' + fx(xiLimB, 4) + '</b></code>')),
          '<code>αs,max = ξlim·(1 - 0.5ξlim)</code> = ' + fx(xiLimB, 4) + ' × (1 - 0.5×' + fx(xiLimB, 4) + ') = <b>' + fx(r.flex.alphaSmax, 4) + '</b>'
        ]) +
        eqStep("3. 截面几何与多排纵筋合力点计算", "GB 50010 §9.2.1", [
          '截面尺寸：b = ' + g.b + ' mm，h = ' + g.h + ' mm' + (g.bf > g.b ? ('，T形翼缘 bf\' = ' + g.bf + ' mm，hf\' = ' + g.hf + ' mm') : '（矩形截面）') + '；保护层 c = ' + g.c + ' mm，箍筋估取 dsv = ' + dStirB + ' mm',
          '纵筋排布 ' + rb.mainBar.rows + ' 排（各排根数 ' + rcArr.join(" / ") + '），合力点距受拉边缘：<code>as = Σ(nk·yk) / Σnk</code> = (' + rowAsParts.join(" + ") + ') / ' + rb.mainBar.n + ' = <b>' + fx(g.asEst, 1) + ' mm</b>',
          '截面有效高度：<code>h₀ = h - as</code> = ' + g.h + ' - ' + fx(g.asEst, 1) + ' = <b>' + fx(g.h0, 1) + ' mm</b>；受压区合力点 as\' = ' + fx(g.asP, 1) + ' mm'
        ]) +
        '</div></div>');

      // 二、荷载组合与控制内力计算
      var loadSteps = [];
      if (r.params.inputMode === "load") {
        var gkAdd = Math.max(0, l.gkTot - l.sw);
        loadSteps.push(eqStep("1. 梁自重与荷载分项组合", r.params.codeConc + " / GB 50009", [
          r.params.autoSW
            ? ('梁自重：<code>g自 = γc·b·h</code> = 25 × ' + fx(g.b / 1000, 3) + ' × ' + fx(g.h / 1000, 3) + ' = <b>' + fx(l.sw, 2) + ' kN/m</b> → 恒载总标准值 <code>gk = g附加 + g自</code> = ' + fx(gkAdd, 2) + ' + ' + fx(l.sw, 2) + ' = <b>' + fx(l.gkTot, 2) + ' kN/m</b>')
            : ('未计自重：恒载标准值 gk = <b>' + fx(l.gkTot, 2) + ' kN/m</b>'),
          '基本组合（承载力）：<code>q = γG·gk + γQ·qk</code> = ' + l.gammaG + '×' + fx(l.gkTot, 2) + ' + ' + l.gammaQ + '×' + fx(l.qk, 2) + ' = <b>' + fx(l.qd, 2) + ' kN/m</b>' + (l.Pk > 0 ? ('；集中荷载 <code>P = γQ·Pk</code> = ' + l.gammaQ + '×' + fx(l.Pk, 1) + ' = <b>' + fx(l.Pd, 2) + ' kN</b>') : ''),
          '标准组合（挠度/裂缝）：<code>qk,总 = gk + qk</code> = ' + fx(l.gkTot, 2) + ' + ' + fx(l.qk, 2) + ' = <b>' + fx(l.qkComb, 2) + ' kN/m</b>' + (l.Pk > 0 ? ('，Pk = ' + fx(l.Pk, 1) + ' kN') : ''),
          '准永久组合（长期刚度）：<code>qq = gk + ψq·qk</code> = ' + fx(l.gkTot, 2) + ' + ' + l.psiQ + '×' + fx(l.qk, 2) + ' = <b>' + fx(l.qqComb, 2) + ' kN/m</b>' + (l.Pk > 0 ? ('，Pq = ' + l.psiQ + '×' + fx(l.Pk, 1) + ' = ' + fx(l.Pq, 2) + ' kN') : '')
        ]));

        var innerEqs = [];
        if (g.isCont && r.beamAna) {
          innerEqs.push('连续梁跨度布置：' + g.spans + ' 跨，各跨跨度 L = [' + g.spanLengths.map(function (v) { return fx(v, 2) + 'm'; }).join(', ') + ']，总长 ' + fx(g.totalL, 2) + ' m（左端 ' + EDGE_LABEL[g.bcL] + '，右端 ' + EDGE_LABEL[g.bcR] + '）');
          innerEqs.push('按等刚度矩阵位移法（每跨精确平衡单元）求解：最大跨中正弯矩 <b>M跨 = ' + fx(f.MdPos, 2) + ' kN·m</b>，最大支座负弯矩 <b>M支 = ' + fx(f.MdNeg, 2) + ' kN·m</b>，最大支座剪力 <b>V = ' + fx(f.Vd, 2) + ' kN</b>');
        } else if (g.bcL === "pin" && g.bcR === "pin") {
          innerEqs.push('简支梁跨中弯矩：<code>M = q·l₀²/8' + (l.Pd > 0 ? ' + P·l₀/4' : '') + '</code> = ' + fx(l.qd, 2) + '×' + fx(g.l0, 2) + '²/8' + (l.Pd > 0 ? (' + ' + fx(l.Pd, 2) + '×' + fx(g.l0, 2) + '/4') : '') + ' = <b>' + fx(f.MdCtrl, 2) + ' kN·m</b>');
          innerEqs.push('支座剪力：<code>V = q·l₀/2' + (l.Pd > 0 ? ' + P/2' : '') + '</code> = ' + fx(l.qd, 2) + '×' + fx(g.l0, 2) + '/2' + (l.Pd > 0 ? (' + ' + fx(l.Pd, 2) + '/2') : '') + ' = <b>' + fx(f.Vd, 2) + ' kN</b>');
        } else if (g.hasFreeEnd) {
          innerEqs.push('悬臂梁根部弯矩：<code>M支 = q·l₀²/2' + (l.Pd > 0 ? ' + P·l₀' : '') + '</code> = ' + fx(l.qd, 2) + '×' + fx(g.l0, 2) + '²/2' + (l.Pd > 0 ? (' + ' + fx(l.Pd, 2) + '×' + fx(g.l0, 2)) : '') + ' = <b>' + fx(f.MdCtrl, 2) + ' kN·m</b>（上部受拉）');
          innerEqs.push('根部剪力：<code>V = q·l₀' + (l.Pd > 0 ? ' + P' : '') + '</code> = ' + fx(l.qd, 2) + '×' + fx(g.l0, 2) + (l.Pd > 0 ? (' + ' + fx(l.Pd, 2)) : '') + ' = <b>' + fx(f.Vd, 2) + ' kN</b>');
        } else if (g.bcL === "fixed" && g.bcR === "fixed") {
          innerEqs.push('两端固支梁支座负弯矩：<code>M支 = q·l₀²/12' + (l.Pd > 0 ? ' + P·l₀/8' : '') + '</code> = <b>' + fx(f.MdNeg, 2) + ' kN·m</b>；跨中正弯矩：<code>M跨 = q·l₀²/24' + (l.Pd > 0 ? ' + P·l₀/8' : '') + '</code> = <b>' + fx(f.MdPos, 2) + ' kN·m</b>');
          innerEqs.push('支座剪力：<code>V = q·l₀/2' + (l.Pd > 0 ? ' + P/2' : '') + '</code> = <b>' + fx(f.Vd, 2) + ' kN</b>');
        } else {
          innerEqs.push('一端固支一端简支：<code>M支 = q·l₀²/8' + (l.Pd > 0 ? ' + 3P·l₀/16' : '') + '</code> = <b>' + fx(f.MdNeg, 2) + ' kN·m</b>；<code>M跨 ≈ 9q·l₀²/128' + (l.Pd > 0 ? ' + 5P·l₀/32' : '') + '</code> = <b>' + fx(f.MdPos, 2) + ' kN·m</b>；<code>V = 5q·l₀/8' + (l.Pd > 0 ? ' + 11P/16' : '') + '</code> = <b>' + fx(f.Vd, 2) + ' kN</b>');
        }
        innerEqs.push('控制内力汇总：基本组合 <b>M = ' + fx(f.MdCtrl, 2) + ' kN·m</b>（' + (f.ctrlSide === "top" ? "上部受拉" : "下部受拉") + '），标准组合 Mk = <b>' + fx(f.MkCtrl, 2) + ' kN·m</b>，准永久组合 Mq = <b>' + fx(f.MqCtrl, 2) + ' kN·m</b>，剪力 <b>V = ' + fx(f.Vd, 2) + ' kN</b>');
        loadSteps.push(eqStep("2. 内力计算过程与控制值", "结构力学静力平衡", innerEqs));
      } else {
        loadSteps.push(eqStep("1. 直接输入设计控制内力", "人工给定内力", [
          '计算跨度 l₀ = ' + fx(g.l0, 2) + ' m；弯矩设计值 <b>M = ' + fx(f.MdCtrl, 2) + ' kN·m</b>，标准组合 Mk = ' + fx(f.MkCtrl, 2) + ' kN·m，准永久组合 Mq = ' + fx(f.MqCtrl, 2) + ' kN·m，剪力设计值 <b>V = ' + fx(f.Vd, 2) + ' kN</b>'
        ]));
      }
      h.push('<div class="tbx-sec" id="sec-moment"><h3>二、荷载组合与控制内力计算</h3><div class="tbx-formula-box">' + loadSteps.join("") + '</div></div>');

      // 三、正截面受弯承载力与配筋计算
      var flexSteps = [];
      if (r.flex.isT) {
        flexSteps.push(eqStep("1. T形截面类型判别", "GB 50010 §6.2.11", [
          '翼缘全部受压极限弯矩：<code>Mf = α₁·fc·bf\'·hf\'·(h₀ - hf\'/2)</code> = ' + r.cc.a1 + '×' + r.cc.fc + '×' + g.bf + '×' + g.hf + '×(' + fx(g.h0, 1) + ' - ' + fx(g.hf / 2, 1) + ')×10⁻⁶ = <b>' + fx(r.flex.Mf / 1e6, 2) + ' kN·m</b>',
          r.flex.tType === 1
            ? ('M = ' + fx(f.MdCtrl, 2) + ' kN·m ≤ Mf = ' + fx(r.flex.Mf / 1e6, 2) + ' kN·m → 属<b>第一类 T 形截面</b>（按宽 bf\' = ' + g.bf + ' mm 矩形计算）')
            : ('M = ' + fx(f.MdCtrl, 2) + ' kN·m ＞ Mf = ' + fx(r.flex.Mf / 1e6, 2) + ' kN·m → 属<b>第二类 T 形截面</b>：翼缘分担 <code>M₁ = α₁·fc·(bf\'-b)·hf\'·(h₀-hf\'/2)</code> = <b>' + fx(r.flex.M1 / 1e6, 2) + ' kN·m</b>，腹板分担 <code>M₂ = M - M₁</code> = <b>' + fx(r.flex.M2 / 1e6, 2) + ' kN·m</b>')
        ]));
      }
      var mNumTxt = r.flex.tType === 2 ? fx(r.flex.M2 / 1e6, 2) : fx(f.MdCtrl, 2);
      flexSteps.push(eqStep((r.flex.isT ? "2" : "1") + ". 截面受压区系数 αs、ξ 与受压区高度 x", "GB 50010 §6.2.10 / GB 50011 §6.3.3", [
        '<code>αs = ' + (r.flex.tType === 2 ? 'M₂' : 'M') + ' / (α₁·fc·' + (r.flex.tType === 1 ? 'bf\'' : 'b') + '·h₀²)</code> = (' + mNumTxt + '×10⁶) / (' + r.cc.a1 + '×' + r.cc.fc + '×' + r.flex.bEff + '×' + fx(g.h0, 1) + '²) = <b>' + fx(r.flex.alphaS, 4) + '</b>',
        r.flex.isDouble
          ? ('αs = ' + fx(r.flex.alphaS, 4) + ' ＞ αs,max = ' + fx(r.flex.alphaSmax, 4) + ' → 超出单筋/抗震受压区限值，按<b>双筋截面</b>计算，取 ξ = ξlim = <b>' + fx(xiLimB, 4) + '</b>，x = ξlim·h₀ = <b>' + fx(r.flex.x, 1) + ' mm</b>')
          : ('αs = ' + fx(r.flex.alphaS, 4) + ' ≤ αs,max = ' + fx(r.flex.alphaSmax, 4) + '（适筋单筋截面 ✔）；<code>ξ = 1 - √(1 - 2αs)</code> = 1 - √(1 - 2×' + fx(r.flex.alphaS, 4) + ') = <b>' + fx(r.flex.xi, 4) + '</b> ≤ ξlim = ' + fx(xiLimB, 4)),
        '受压区高度：<code>x = ξ·h₀</code> = ' + fx(r.flex.xi, 4) + ' × ' + fx(g.h0, 1) + ' = <b>' + fx(r.flex.x, 1) + ' mm</b>'
      ]));

      var asEqLines = [];
      if (r.flex.isDouble) {
        asEqLines.push('单筋极限抗弯：<code>Mu,lim = α₁·fc·b·h₀²·αs,max</code> = ' + fx(r.flex.MuLim / 1e6, 2) + ' kN·m');
        asEqLines.push('受压纵筋：<code>As\' = (M - Mu,lim) / [fy\'·(h₀ - as\')]</code> = (' + mNumTxt + ' - ' + fx(r.flex.MuLim / 1e6, 2) + ')×10⁶ / [' + r.rb.fyp + '×(' + fx(g.h0, 1) + ' - ' + fx(g.asP, 1) + ')] = <b>' + fx(r.flex.asComp, 1) + ' mm²</b>');
        asEqLines.push('受拉纵筋：<code>As,calc = (α₁·fc·b·x' + (r.flex.tType === 2 ? ' + α₁·fc·(bf\'-b)·hf\'' : '') + ' + fy\'·As\') / fy</code> = <b>' + fx(r.flex.asCalc, 1) + ' mm²</b>');
      } else if (r.flex.tType === 2) {
        asEqLines.push('<code>As,calc = [α₁·fc·b·x + α₁·fc·(bf\'-b)·hf\'] / fy</code> = [' + fx(a1fcB, 2) + '×' + g.b + '×' + fx(r.flex.x, 1) + ' + ' + fx(a1fcB, 2) + '×(' + g.bf + '-' + g.b + ')×' + g.hf + '] / ' + r.rb.fy + ' = <b>' + fx(r.flex.asCalc, 1) + ' mm²</b>');
      } else {
        asEqLines.push('<code>As,calc = α₁·fc·' + (r.flex.tType === 1 ? 'bf\'' : 'b') + '·x / fy</code> = (' + r.cc.a1 + '×' + r.cc.fc + '×' + r.flex.bEff + '×' + fx(r.flex.x, 1) + ') / ' + r.rb.fy + ' = <b>' + fx(r.flex.asCalc, 1) + ' mm²</b>');
      }
      var kRhoB = r.params.codeConc === "GB50010-2020" ? 0.48 : 0.45;
      var baseRhoB = r.params.codeConc === "GB50010-2020" ? 0.22 : 0.20;
      asEqLines.push('最小配筋率（GB 50010 §8.5.1）：<code>ρmin = max(' + baseRhoB + '%, ' + Math.round(kRhoB * 100) + '·ft/fy)</code> = max(' + baseRhoB + '%, ' + fx(kRhoB * r.cc.ft / r.rb.fy * 100, 3) + '%) = <b>' + fx(rb.rhoMin * 100, 3) + '%</b> → <code>As,min = ρmin·b·h</code> = ' + fx(rb.rhoMin, 5) + '×' + g.b + '×' + g.h + ' = <b>' + fx(rb.asMin, 1) + ' mm²</b>');
      asEqLines.push('控制配筋面积：<code>As,req = max(As,calc, As,min)</code> = max(' + fx(r.flex.asCalc, 1) + ', ' + fx(rb.asMin, 1) + ') = <b>' + fx(rb.asDesign, 1) + ' mm²</b>');
      asEqLines.push('实配主筋：<b>' + esc(rb.mainBar.text) + '</b>，单根面积 As1 = π×' + rb.mainBar.d + '²/4 = ' + fx(as1Main, 1) + ' mm² → 实配 <code>As = ' + rb.mainBar.n + '×' + fx(as1Main, 1) + '</code> = <b>' + fx(rb.mainBar.area, 1) + ' mm²</b>（富裕度 +' + fx(rb.margin, 1) + '%）；对侧受压/架立筋 <b>' + esc(rb.compBar.text) + '</b>（As\' = ' + fx(rb.compBar.area, 1) + ' mm²，as\' = ' + fx(g.asP, 1) + ' mm）');
      var capFormulaB = rb.shallowCompMode
        ? ('<code>x = ' + fx(rb.xReal, 1) + ' mm ＜ 2as\' = ' + fx(2 * g.asP, 1) + ' mm</code>（受压筋充足，按 GB 50010 §6.2.10-4 对受压筋取矩 <code>Mu = fy·As·(h₀ - as\')</code>）')
        : ('<code>x实 = ' + fx(rb.xReal, 1) + ' mm</code>');
      asEqLines.push('实配承载力精确反算：' + capFormulaB + ' → <code>Mu = <b>' + fx(rb.MuProv, 2) + ' kN·m</b></code> ' + (rb.capOk ? "≥" : "＜") + ' <code>M = ' + fx(f.MdCtrl, 2) + ' kN·m</code>（利用比 ηM = ' + fx(rb.etaM, 3) + '） ' + badge(rb.capOk, "承载力满足", "承载力不足"));
      flexSteps.push(eqStep((r.flex.isT ? "3" : "2") + ". 理论配筋、最小配筋与实配校核", "GB 50010 §6.2.10 / §8.5.1", asEqLines));
      h.push('<div class="tbx-sec" id="sec-rebar"><h3>三、正截面受弯承载力与配筋计算</h3><div class="tbx-formula-box">' + flexSteps.join("") + '</div></div>');

      // 四、斜截面受剪承载力与箍筋计算
      h.push('<div class="tbx-sec"><h3>四、斜截面受剪承载力与箍筋计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 截面受剪限制条件（防斜压破坏）", "GB 50010 §6.3.1", [
          '腹板高宽比：<code>hw / b = (h₀ - hf\') / b</code> = (' + fx(g.h0, 1) + ' - ' + g.hf + ') / ' + g.b + ' = <b>' + fx(sh.hwRatio, 2) + '</b> → 截面限制系数取 kv = <b>' + fx(sh.shearLimCoef, 3) + '</b>',
          '<code>Vmax = kv·βc·fc·b·h₀</code> = ' + fx(sh.shearLimCoef, 3) + '×' + r.cc.bc + '×' + r.cc.fc + '×' + g.b + '×' + fx(g.h0, 1) + '×10⁻³ = <b>' + fx(sh.Vmax, 1) + ' kN</b> ' + (sh.shearSecOk ? "≥" : "＜") + ' V = ' + fx(f.Vd, 2) + ' kN ' + badge(sh.shearSecOk)
        ]) +
        eqStep("2. 混凝土抗剪贡献 Vc 与计算配箍 Asv/s", "GB 50010 §6.3.4", [
          '<code>Vc = 0.7·ft·b·h₀</code> = 0.7 × ' + r.cc.ft + ' × ' + g.b + ' × ' + fx(g.h0, 1) + ' × 10⁻³ = <b>' + fx(sh.Vc, 2) + ' kN</b>',
          '<code>(Asv/s)calc = max(0, (V - Vc)·10³ / (fyv·h₀))</code> = max(0, (' + fx(f.Vd, 2) + ' - ' + fx(sh.Vc, 2) + ')×10³ / (' + r.rbS.fy + '×' + fx(g.h0, 1) + ')) = <b>' + fx(sh.asvCalcPerMm, 3) + ' mm²/mm</b>（' + fx(sh.asvCalcPerMm * 1000, 1) + ' mm²/m）',
          '最小配箍率（GB 50010 §9.2.9）：<code>ρsv,min = 0.24·ft/fyv</code> = 0.24×' + r.cc.ft + '/' + r.rbS.fy + ' = <b>' + fx(sh.rhoSvMin * 100, 3) + '%</b> → <code>(Asv/s)min = ρsv,min·b</code> = <b>' + fx(sh.asvMinPerMm, 3) + ' mm²/mm</b>'
        ]) +
        eqStep("3. 实配箍筋与受剪承载力复核 Vu", "GB 50010 §6.3.4", [
          '选用 <b>' + esc(sh.stirrup.text) + '</b>：单肢面积 Asv1 = π×' + sh.stirrup.d + '²/4 = ' + fx(asv1B, 1) + ' mm² → <code>Asv/s = n·Asv1/s</code> = ' + sh.stirrup.legs + '×' + fx(asv1B, 1) + '/' + sh.stirrup.s + ' = <b>' + fx(sh.stirrup.ratio, 3) + ' mm²/mm</b>，<code>ρsv = (Asv/s)/b</code> = <b>' + fx(sh.rhoSvActual * 100, 3) + '%</b> ≥ ρsv,min',
          '<code>Vu = Vc + fyv·(Asv/s)·h₀</code> = ' + fx(sh.Vc, 2) + ' + ' + r.rbS.fy + '×' + fx(sh.stirrup.ratio, 3) + '×' + fx(g.h0, 1) + '×10⁻³ = <b>' + fx(sh.VuShear, 2) + ' kN</b> ' + (sh.shearOk ? "≥" : "＜") + ' V = ' + fx(f.Vd, 2) + ' kN ' + badge(sh.shearOk)
        ]) +
        '</div></div>');

      // 五、构造与抗震最大配筋率逐项核对
      var maxRowCntB = Math.max.apply(null, rcArr);
      var rhoStepLines = [
        '最小配筋率（GB 50010 §8.5.1）：<code>ρ = As / (b·h)</code> = ' + fx(rb.mainBar.area, 1) + ' / (' + g.b + '×' + g.h + ') = <b>' + fx(rb.rhoActual * 100, 3) + '%</b> ' + (dt.rhoMinOk ? "≥" : "＜") + ' ρmin = ' + fx(rb.rhoMin * 100, 3) + '% ' + badge(dt.rhoMinOk),
        '① 抗震等级对应最大配筋率（' + esc(seisB.label) + ' · ' + posLblB + '，ξlim = ' + fx(xiLimB, 3) + '）：<code>ρmax,抗震 = α₁·fc·ξlim/fy + (fy\'/fy)·ρ\'</code> = ' + fx(rb.rhoMaxSeisSingle * 100, 2) + '% + ' + fx((rb.rhoMaxSeis - rb.rhoMaxSeisSingle) * 100, 2) + '% = <b>' + fx(rb.rhoMaxSeis * 100, 2) + '%</b>（等价 <code>x实 = ' + fx(Math.max(0, rb.xRaw), 1) + ' mm ' + (dt.xiLimOk ? "≤" : "＞") + ' ξlim·h₀ = ' + fx(xLimB, 1) + ' mm</code>） ' + badge(dt.xiLimOk, "满足", "受压区超限"),
        '② 规范 2.5% 最大配筋率限值（GB 50011 §6.3.3 / JGJ 3 §6.3.2）：<code>ρeff = As / (b·h₀)</code> = ' + fx(rb.mainBar.area, 1) + ' / (' + g.b + '×' + fx(g.h0, 1) + ') = <b>' + fx(rb.rhoActualH0 * 100, 3) + '%</b> ' + (dt.rhoMax25Ok ? "≤" : "＞") + ' 2.500% ' + badge(dt.rhoMax25Ok, "满足", "超2.5%限值")
      ];
      if (rb.botTopMin > 0) {
        rhoStepLines.push('③ 梁端底顶纵筋面积比（GB 50011 §6.3.3-3，' + esc(seisB.label) + '）：<code>As\' / As = <b>' + fx(rb.botTopRatio, 3) + '</b></code> ' + (dt.botTopOk ? "≥" : "＜") + ' ' + fx(rb.botTopMin, 2) + ' ' + badge(dt.botTopOk, "满足", "底顶比不足"));
      }
      h.push('<div class="tbx-sec" id="sec-detail"><h3>五、构造与抗震最大配筋率逐项核对</h3><div class="tbx-formula-box">' +
        eqStep("1. 纵筋最小配筋率、抗震等级对应最大配筋率与 2.5% 双控验算", "GB 50010 §8.5.1 / GB 50011 §6.3.3", rhoStepLines) +
        eqStep("2. 混凝土保护层与多排净距核对", "GB 50010 §8.2.1 / §9.2.1", [
          '保护层厚度：c = <b>' + g.c + ' mm</b> ' + (dt.coverOk ? "≥" : "＜") + ' cmin = ' + dt.coverMin + ' mm（' + esc(r.ev.label) + '）' + badge(dt.coverOk),
          '箍筋内净宽：<code>bnet = b - 2c - 2dsv</code> = ' + g.b + ' - 2×' + g.c + ' - 2×' + dStirB + ' = <b>' + fx(bNetB, 0) + ' mm</b>；规范最小水平净距 sn,min = <b>' + fx(rb.mainBar.snMin, 1) + ' mm</b>',
          '单排最大容许根数：<code>nmax,1 = ⌊(bnet + sn,min) / (d + sn,min)⌋</code> = ⌊(' + fx(bNetB, 0) + '+' + fx(rb.mainBar.snMin, 1) + ')/(' + rb.mainBar.d + '+' + fx(rb.mainBar.snMin, 1) + ')⌋ = <b>' + rb.mainBar.nMax1 + ' 根</b>；实排 <b>' + rb.mainBar.rows + ' 排</b>' + (rb.mainBar.pingfaRows ? ('（平法 ' + rb.mainBar.pingfaRows + '）') : ''),
          (maxRowCntB > 1 ? ('最紧排水平净距：<code>sn = (bnet - n排·d) / (n排 - 1)</code> = (' + fx(bNetB, 0) + ' - ' + maxRowCntB + '×' + rb.mainBar.d + ') / (' + maxRowCntB + ' - 1) = <b>' + fx(rb.mainBar.clear, 1) + ' mm</b> ≥ ' + fx(rb.mainBar.snMin, 1) + ' mm ') : '单根排布 ') + badge(dt.layoutOk, rb.mainBar.rows + "排合规", rb.mainBar.rows > 3 ? "超3排上限" : "净距不足")
        ]) +
        '</div></div>');

      // 六、短期刚度、长期刚度与挠度验算
      h.push('<div class="tbx-sec" id="sec-defl"><h3>六、刚度与长期挠度验算</h3><div class="tbx-formula-box">' +
        eqStep("1. 弹性模量比、有效配筋率与钢筋应力 σsk", "GB 50010 §7.1.2 / §7.1.4", [
          '<code>αE = Es / Ec</code> = ' + r.rb.Es + ' / ' + r.cc.Ec + ' = <b>' + fx(sv.alphaE, 3) + '</b>；<code>ρ = As / (b·h₀)</code> = ' + fx(rb.mainBar.area, 1) + ' / (' + g.b + '×' + fx(g.h0, 1) + ') = <b>' + fx(sv.rho * 100, 3) + '%</b>；<code>γf\'</code> = ' + fx(sv.gammaFp, 3),
          '<code>Ate = 0.5·b·h</code> = 0.5×' + g.b + '×' + g.h + ' = ' + fx(sv.Ate, 0) + ' mm² → <code>ρte = As / Ate</code> = ' + fx(rb.mainBar.area, 1) + '/' + fx(sv.Ate, 0) + ' = ' + fx(sv.rhoTeRaw * 100, 3) + '% → 规范截断 [1%, 10%] 取 <b>' + fx(sv.rhoTe * 100, 3) + '%</b>',
          '<code>σsk = Mk·10⁶ / (0.87·h₀·As)</code> = (' + fx(f.MkCtrl, 2) + '×10⁶) / (0.87×' + fx(g.h0, 1) + '×' + fx(rb.mainBar.area, 1) + ') = <b>' + fx(sv.sigmaSk, 2) + ' MPa</b>',
          '<code>ψ = 1.1 - 0.65·ftk / (ρte·σsk)</code> = 1.1 - 0.65×' + r.cc.ftk + '/(' + fx(sv.rhoTe, 4) + '×' + fx(sv.sigmaSk, 2) + ') = ' + fx(sv.psiRaw, 3) + ' → 截断 [0.2, 1.0] 取 <b>' + fx(sv.psi, 3) + '</b>'
        ]) +
        eqStep("2. 短期刚度 Bs 与长期刚度 B", "GB 50010 §7.2.2~§7.2.3", [
          '分母：<code>D = 1.15ψ + 0.2 + 6αEρ / (1 + 3.5γf\')</code> = 1.15×' + fx(sv.psi, 3) + ' + 0.2 + 6×' + fx(sv.alphaE, 3) + '×' + fx(sv.rho, 5) + '/(1+3.5×' + fx(sv.gammaFp, 3) + ') = <b>' + fx(sv.denomBs, 4) + '</b>',
          '<code>Bs = Es·As·h₀² / D</code> = (' + r.rb.Es + '×' + fx(rb.mainBar.area, 1) + '×' + fx(g.h0, 1) + '²) / ' + fx(sv.denomBs, 4) + ' = <b>' + fx(sv.Bs / 1e12, 3) + ' × 10¹² N·mm²</b>',
          '荷载长期效应系数：<code>ρ\' = As\'/(b·h₀)</code> = ' + fx(sv.rhoP * 100, 3) + '% → <code>θ = max(1.6, 2.0 - 0.4·min(1, ρ\'/ρ))</code> = <b>' + fx(sv.theta, 3) + '</b>',
          '<code>B = Bs·Mk / [Mq·(θ - 1) + Mk]</code> = ' + fx(sv.Bs / 1e12, 3) + '×10¹² × ' + fx(f.MkCtrl, 2) + ' / [' + fx(f.MqCtrl, 2) + '×(' + fx(sv.theta, 3) + '-1) + ' + fx(f.MkCtrl, 2) + '] = <b>' + fx(sv.B / 1e12, 3) + ' × 10¹² N·mm²</b>'
        ]) +
        eqStep("3. 最大挠度计算与限值判定", "GB 50010 表3.4.3", [
          '计算算式：' + esc(r.defl.formula) + '（其中 l₀ = ' + fx(g.l0mm, 0) + ' mm，B = ' + fx(sv.B / 1e12, 3) + '×10¹² N·mm²）',
          '代入结果：<b>f = ' + fx(r.defl.val, 2) + ' mm</b> ' + (r.defl.ok ? "≤" : "＞") + ' <code>[f] = ' + fx(r.defl.effSpan, 0) + ' / ' + r.defl.denom + '</code> = <b>' + fx(r.defl.allow, 2) + ' mm</b>（利用比 ' + fx(r.defl.ratio, 3) + '）' + badge(r.defl.ok)
        ]) +
        '</div></div>');

      // 七、最大裂缝宽度验算
      h.push('<div class="tbx-sec" id="sec-crack"><h3>七、最大裂缝宽度验算</h3><div class="tbx-formula-box">' +
        eqStep("1. 裂缝宽度计算参数与公式代入", "GB 50010 §7.1.2", [
          '受力特征系数 αcr = <b>' + sv.alphaCr + '</b>；最外层纵筋保护层 <code>cs = clamp(c, 20, 65)</code> = <b>' + sv.cs + ' mm</b>；等效直径 <code>deq = d / ν</code> = ' + rb.mainBar.d + ' / ' + (r.rb.nu || 1.0) + ' = <b>' + fx(sv.deq, 1) + ' mm</b>',
          '公式：<code>wmax = αcr · ψ · (σsk / Es) · (1.9·cs + 0.08·deq / ρte)</code>',
          '代入：wmax = ' + sv.alphaCr + ' × ' + fx(sv.psi, 3) + ' × (' + fx(sv.sigmaSk, 2) + ' / ' + r.rb.Es + ') × (1.9×' + sv.cs + ' + 0.08×' + fx(sv.deq, 1) + '/' + fx(sv.rhoTe, 4) + ') = <b>' + fx(r.crack.val, 3) + ' mm</b> ' + (r.crack.ok ? "≤" : "＞") + ' [wmax] = <b>' + fx(r.crack.allow, 2) + ' mm</b> ' + badge(r.crack.ok)
        ]) +
        '</div></div>');
    }

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '">' +
      '<div class="tbx-con-head">' + (r.ok ? "✔ 梁构件综合验算通过" : ("✘ 存在 " + r.failCount + " 项不满足，请按建议调整")) + '</div>' +
      '<div class="tbx-con-rebar">推荐施工配筋：受拉纵筋 <b>' + esc(rb.mainBar.text) + '</b>，架立/受压筋 <b>' + esc(rb.compBar.text) + '</b>，箍筋 <b>' + esc(sh.stirrup.text) + '</b></div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    if (isDetail) { h.push(auditSignHtml()); }
    return h.join("");
  }

  /* ---- 板计算书 HTML ---- */
  function renderSlabCalcHtml(r, mode) {
    var g = r.geom, f = r.forces, l = r.loads, rb = r.rebar, dt = r.detailing, sv = r.service;
    var isDetail = (mode === "detail");
    var isTwo = r.params.slabType === "twoway";
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>钢筋混凝土' + (isTwo ? "双向板" : "单向板") + (isDetail ? "详细计算书" : "简明计算书") + '</h2><span class="tbx-doc-code">' + esc(r.params.codeConc) + ' · ' + esc(r.ev.label) + '</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-card" id="sec-moment"><h3>1. 板跨与弯矩计算值（按 1m 板带）</h3>');
      h.push('<div class="tbx-kv-grid">' +
        '<div><span>板尺寸 / 板厚</span><b>' + (isTwo ? (fx(g.lx, 2) + '×' + fx(g.ly, 2) + ' m (λ=' + fx(g.lam, 2) + ')') : ('l₀=' + fx(g.lx, 2) + ' m')) + ' / h=' + g.h + ' mm</b></div>' +
        '<div><span>支承条件</span><b>' + esc(isTwo ? SLAB_BC_LABELS[r.params.bcTwoWay] : BEAM_BC_LABELS[r.params.bcOneWay]) + '</b></div>' +
        '<div><span>荷载组合</span><b>q=' + fx(l.qd, 2) + ' / qk=' + fx(l.qkComb, 2) + ' / qq=' + fx(l.qqComb, 2) + ' kN/m²</b></div>' +
        '<div><span>材料 / 有效高度</span><b>' + esc(r.params.conc) + ' / ' + esc(r.params.rebar) + ' | h₀x=' + fx(g.h0x, 0) + ' mm</b></div>' +
        '</div>');
      h.push('<table class="tbx-tbl"><thead><tr><th>位置与方向</th><th>弯矩设计值 (kN·m/m)</th><th>计算配筋 (mm²/m)</th><th>最小配筋 (mm²/m)</th><th>实配板筋</th></tr></thead><tbody>' +
        '<tr><td>X向（短跨）跨中</td><td><b>' + fx(f.Mx, 2) + '</b></td><td>' + fx(r.flexX.asCalc, 0) + '</td><td>' + fx(rb.asMin, 0) + '</td><td><b>' + esc(rb.barX.text) + '</b> (' + fx(rb.barX.area, 0) + ')</td></tr>' +
        (isTwo ? ('<tr><td>Y向（长跨）跨中</td><td><b>' + fx(f.My, 2) + '</b></td><td>' + fx(r.flexY.asCalc, 0) + '</td><td>' + fx(rb.asMin, 0) + '</td><td><b>' + esc(rb.barY.text) + '</b> (' + fx(rb.barY.area, 0) + ')</td></tr>') :
          ('<tr><td>分布筋（垂直主筋）</td><td>—</td><td>构造 ≥15%主筋</td><td>' + fx(0.0015 * 1000 * g.h, 0) + '</td><td><b>' + esc(rb.barY.text) + '</b> (' + fx(rb.barY.area, 0) + ')</td></tr>')) +
        (rb.barXSup ? ('<tr><td>X向支座负弯矩</td><td><b>' + fx(f.MxSup, 2) + '</b></td><td>' + fx(r.flexXSup.asCalc, 0) + '</td><td>' + fx(rb.asMin, 0) + '</td><td><b>' + esc(rb.barXSup.text) + '</b> (' + fx(rb.barXSup.area, 0) + ')</td></tr>') : '') +
        (rb.barYSup ? ('<tr><td>Y向支座负弯矩</td><td><b>' + fx(f.MySup, 2) + '</b></td><td>' + fx(r.flexYSup.asCalc, 0) + '</td><td>' + fx(rb.asMin, 0) + '</td><td><b>' + esc(rb.barYSup.text) + '</b> (' + fx(rb.barYSup.area, 0) + ')</td></tr>') : '') +
        '</tbody></table></div>');

      h.push('<div class="tbx-card" id="sec-rebar"><h3>2. 承载力、构造、挠度与裂缝验算汇总</h3>');
      h.push('<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th>利用比</th><th>判定</th></tr></thead><tbody>' +
        '<tr><td>短跨正截面受弯</td><td>As=' + fx(rb.barX.area, 0) + ' mm²/m</td><td>≥ ' + fx(rb.asDesignX, 0) + ' mm²/m</td><td>' + barMeter(rb.asDesignX / Math.max(rb.barX.area, 1), rb.rebarOk) + '</td><td>' + (rb.serviceControlled ? warnBadge(rb.serviceControlLabel) : (rb.minControlledX ? warnBadge("构造控制") : badge(rb.rebarOk))) + '</td></tr>' +
        '<tr><td>板受剪承载力 V</td><td>' + fx(f.Vd, 2) + ' kN/m</td><td>0.7βhftbh₀ = ' + fx(r.shear.VcSlab, 1) + ' kN/m</td><td>' + barMeter(f.Vd / Math.max(r.shear.VcSlab, 1), r.shear.shearOk) + '</td><td>' + badge(r.shear.shearOk) + '</td></tr>' +
        '<tr id="sec-detail"><td>配筋率 / 板厚 / 间距</td><td>ρ=' + fx(rb.rhoActualX * 100, 2) + '%, h=' + g.h + ', s=' + rb.barX.s + '</td><td>ρ≥' + fx(rb.rhoMin * 100, 2) + '%, h≥' + g.hMin + ', s≤' + g.maxSp + '</td><td>—</td><td>' + badge(dt.ok) + '</td></tr>' +
        '<tr id="sec-defl"><td>长期挠度 f</td><td><b>' + fx(r.defl.val, 2) + ' mm</b></td><td>[f] = ' + fx(r.defl.allow, 2) + ' mm (l/' + r.defl.denom + ')</td><td>' + barMeter(r.defl.ratio, r.defl.ok) + '</td><td>' + badge(r.defl.ok) + '</td></tr>' +
        '<tr id="sec-crack"><td>最大裂缝宽度 wmax</td><td><b>' + fx(r.crack.val, 3) + ' mm</b></td><td>[wmax] = ' + fx(r.crack.allow, 2) + ' mm</td><td>' + barMeter(r.crack.ratio, r.crack.ok) + '</td><td>' + badge(r.crack.ok) + '</td></tr>' +
        '</tbody></table></div>');
    } else {
      // === 详细版（审核级：全公式 + 全参数代入） ===
      var ecuS = Math.min(0.0033, 0.0033 - Math.max(0, r.cc.fcu - 50) * 1e-5);
      var a1fcS = r.cc.a1 * r.cc.fc;
      var as1X = Math.PI * rb.barX.d * rb.barX.d / 4;
      var as1Y = Math.PI * rb.barY.d * rb.barY.d / 4;

      h.push(auditHeaderHtml("《混凝土结构设计规范》" + r.params.codeConc, "单位板带 b = 1000 mm · " + r.ev.label));

      h.push('<div class="tbx-sec"><h3>一、设计依据、材料指标与板带几何参数</h3><div class="tbx-formula-box">' +
        eqStep("1. 混凝土与钢筋力学指标", r.params.codeConc + " §4.1~§4.2", [
          '混凝土 <b>' + esc(r.params.conc) + '</b>：fc = ' + r.cc.fc + ' MPa，ft = ' + r.cc.ft + ' MPa，ftk = ' + r.cc.ftk + ' MPa，Ec = ' + r.cc.Ec + ' MPa，α₁ = ' + r.cc.a1 + '，β₁ = ' + r.cc.b1,
          '板筋 <b>' + esc(r.params.rebar) + '</b>：fy = ' + r.rb.fy + ' MPa，Es = ' + r.rb.Es + ' MPa，ν = ' + (r.rb.nu || 1.0) + '；<code>ξb = β₁/[1 + fy/(Es·εcu)]</code> = ' + r.cc.b1 + '/[1 + ' + r.rb.fy + '/(' + r.rb.Es + '×' + fx(ecuS, 5) + ')] = <b>' + fx(r.xiB, 4) + '</b>'
        ]) +
        eqStep("2. 几何跨度与双层有效高度 h₀x / h₀y", "GB 50010 §8.2.1", [
          isTwo
            ? ('短跨 lx = <b>' + fx(g.lx, 2) + ' m</b>，长跨 ly = <b>' + fx(g.ly, 2) + ' m</b>，跨度比 <code>λ = lx / ly</code> = ' + fx(g.lx, 2) + '/' + fx(g.ly, 2) + ' = <b>' + fx(g.lam, 3) + '</b>；四边支承（上/右/下/左）：' + esc([EDGE_LABEL[g.edges.top], EDGE_LABEL[g.edges.right], EDGE_LABEL[g.edges.bottom], EDGE_LABEL[g.edges.left]].join(" / ")))
            : ('单向板计算跨度 l₀ = <b>' + fx(g.lx, 2) + ' m</b>，支承形式：' + esc(BEAM_BC_LABELS[r.params.bcOneWay])),
          '板厚 h = ' + g.h + ' mm，保护层 c = ' + g.c + ' mm，计算板带 b = 1000 mm；<code>h₀x = h - c - d/2</code> = ' + g.h + ' - ' + g.c + ' - ' + fx(rb.barX.d / 2, 1) + ' = <b>' + fx(g.h0x, 1) + ' mm</b>' + (isTwo ? ('；长跨钢筋置于短跨之上 <code>h₀y = h₀x - d</code> = <b>' + fx(g.h0y, 1) + ' mm</b>') : '')
        ]) +
        '</div></div>');

      var slabLoadSteps = [];
      if (r.params.inputMode === "load") {
        var gkAddS = Math.max(0, l.gkTot - l.sw);
        slabLoadSteps.push(eqStep("1. 板自重与面荷载组合", r.params.codeConc + " / GB 50009", [
          r.params.autoSW
            ? ('板自重：<code>g自 = 25 × (h/1000)</code> = 25 × ' + fx(g.h / 1000, 3) + ' = <b>' + fx(l.sw, 2) + ' kN/m²</b> → 恒载标准值 <code>gk = ' + fx(gkAddS, 2) + ' + ' + fx(l.sw, 2) + '</code> = <b>' + fx(l.gkTot, 2) + ' kN/m²</b>')
            : ('恒载标准值 gk = <b>' + fx(l.gkTot, 2) + ' kN/m²</b>（未计自重）'),
          '基本组合：<code>q = γG·gk + γQ·qk</code> = ' + l.gammaG + '×' + fx(l.gkTot, 2) + ' + ' + l.gammaQ + '×' + fx(l.qk, 2) + ' = <b>' + fx(l.qd, 2) + ' kN/m²</b>',
          '标准组合：<code>qk,总 = gk + qk</code> = ' + fx(l.gkTot, 2) + ' + ' + fx(l.qk, 2) + ' = <b>' + fx(l.qkComb, 2) + ' kN/m²</b>；准永久组合：<code>qq = gk + ψq·qk</code> = ' + fx(l.gkTot, 2) + ' + ' + l.psiQ + '×' + fx(l.qk, 2) + ' = <b>' + fx(l.qqComb, 2) + ' kN/m²</b>'
        ]));
        var mLines = [];
        if (isTwo && r.coeff && !(r.edgeSol && r.edgeSol.mode === "oneway_equiv")) {
          mLines.push('弹性板查表插值（λ=' + fx(g.lam, 3) + '，泊松比 ν=0.2）：mx0 = ' + fx(r.coeff.mx0, 4) + '，my0 = ' + fx(r.coeff.my0, 4) + '，挠度系数 f₀ = ' + fx(r.coeff.f0, 5));
          mLines.push('考虑泊松比修正：<code>mx = mx0 + ν·my0</code> = ' + fx(r.coeff.mx0, 4) + ' + 0.2×' + fx(r.coeff.my0, 4) + ' = <b>' + fx(r.coeff.mxNu, 4) + '</b>；<code>my = my0 + ν·mx0</code> = ' + fx(r.coeff.my0, 4) + ' + 0.2×' + fx(r.coeff.mx0, 4) + ' = <b>' + fx(r.coeff.myNu, 4) + '</b>');
          mLines.push('短跨跨中弯矩：<code>Mx = mx · q · lx²</code> = ' + fx(r.coeff.mxNu, 4) + ' × ' + fx(l.qd, 2) + ' × ' + fx(g.lx, 2) + '² = <b>' + fx(f.Mx, 2) + ' kN·m/m</b>');
          mLines.push('长跨跨中弯矩：<code>My = my · q · lx²</code> = ' + fx(r.coeff.myNu, 4) + ' × ' + fx(l.qd, 2) + ' × ' + fx(g.lx, 2) + '² = <b>' + fx(f.My, 2) + ' kN·m/m</b>');
          if (f.MxSup > 0 || f.MySup > 0) {
            mLines.push('支座负弯矩：' + (f.MxSup > 0 ? ('<code>Mx支 = mx\'·q·lx²</code> = ' + fx(r.coeff.mxSup, 4) + '×' + fx(l.qd, 2) + '×' + fx(g.lx, 2) + '² = <b>' + fx(f.MxSup, 2) + ' kN·m/m</b>') : '') + (f.MySup > 0 ? ('；<code>My支 = my\'·q·lx²</code> = ' + fx(r.coeff.mySup, 4) + '×' + fx(l.qd, 2) + '×' + fx(g.lx, 2) + '² = <b>' + fx(f.MySup, 2) + ' kN·m/m</b>') : ''));
          }
        } else {
          mLines.push('内力计算说明：' + esc(f.mFormulaDesc) + '（计算跨度 ' + fx(g.deflSpanM || g.lx, 2) + ' m）');
          mLines.push('控制弯矩：<b>Mx = ' + fx(f.Mx, 2) + ' kN·m/m</b>' + (f.MxSup > 0 ? ('，支座负弯矩 Mx支 = <b>' + fx(f.MxSup, 2) + ' kN·m/m</b>') : '') + (isTwo && f.My > 0 ? ('，My = <b>' + fx(f.My, 2) + ' kN·m/m</b>') : ''));
        }
        mLines.push('正常使用弯矩：标准组合 Mxk = <b>' + fx(f.Mxk, 2) + ' kN·m/m</b>，准永久组合 Mxq = <b>' + fx(f.Mxq, 2) + ' kN·m/m</b>；支座剪力 <b>V = ' + fx(f.Vd, 2) + ' kN/m</b>');
        slabLoadSteps.push(eqStep("2. 内力系数与弯矩、剪力代入", "弹性薄板理论 / 静力平衡", mLines));
      } else {
        slabLoadSteps.push(eqStep("1. 直接输入控制内力（每米板带）", "人工给定内力", [
          'Mx = <b>' + fx(f.Mx, 2) + ' kN·m/m</b>' + (isTwo ? ('，My = <b>' + fx(f.My, 2) + ' kN·m/m</b>') : '') + '，Mxk = ' + fx(f.Mxk, 2) + ' kN·m/m，Mxq = ' + fx(f.Mxq, 2) + ' kN·m/m，剪力 V = <b>' + fx(f.Vd, 2) + ' kN/m</b>'
        ]));
      }
      h.push('<div class="tbx-sec" id="sec-moment"><h3>二、面荷载组合与弯矩、剪力计算</h3><div class="tbx-formula-box">' + slabLoadSteps.join("") + '</div></div>');

      var slabRebarSteps = [];
      slabRebarSteps.push(eqStep("1. X向（短跨/主受力方向）正截面配筋计算", "GB 50010 §6.2.10", [
        '<code>αs = Mx·10⁶ / (α₁·fc·b·h₀x²)</code> = (' + fx(f.Mx, 2) + '×10⁶) / (' + r.cc.a1 + '×' + r.cc.fc + '×1000×' + fx(g.h0x, 1) + '²) = <b>' + fx(r.flexX.alphaS, 4) + '</b>',
        '<code>ξ = 1 - √(1 - 2αs)</code> = 1 - √(1 - 2×' + fx(r.flexX.alphaS, 4) + ') = <b>' + fx(r.flexX.xi, 4) + '</b> ≤ ξb = ' + fx(r.xiB, 4) + ' → <code>x = ξ·h₀x</code> = <b>' + fx(r.flexX.x, 1) + ' mm</b>',
        '<code>Asx,calc = α₁·fc·b·x / fy</code> = (' + fx(a1fcS, 2) + '×1000×' + fx(r.flexX.x, 1) + ') / ' + r.rb.fy + ' = <b>' + fx(r.flexX.asCalc, 1) + ' mm²/m</b>',
        '构造最小配筋：<code>As,min = ρmin·b·h</code> = ' + fx(rb.rhoMin * 100, 3) + '% × 1000 × ' + g.h + ' = <b>' + fx(rb.asMin, 1) + ' mm²/m</b> → 控制采用 As,req = <b>' + fx(rb.asDesignX, 1) + ' mm²/m</b>',
        'X向实配 <b>' + esc(rb.barX.text) + '</b>：<code>As = (π·d²/4) × (1000/s)</code> = ' + fx(as1X, 1) + ' × (1000/' + rb.barX.s + ') = <b>' + fx(rb.barX.area, 1) + ' mm²/m</b>（ρ=' + fx(rb.rhoActualX * 100, 3) + '%）' + badge(rb.rebarOk)
      ]));
      if (isTwo && r.flexY) {
        slabRebarSteps.push(eqStep("2. Y向（长跨）正截面配筋计算", "GB 50010 §6.2.10", [
          '<code>αsy = My·10⁶ / (α₁·fc·b·h₀y²)</code> = (' + fx(f.My, 2) + '×10⁶) / (' + fx(a1fcS, 2) + '×1000×' + fx(g.h0y, 1) + '²) = <b>' + fx(r.flexY.alphaS, 4) + '</b> → ξy = ' + fx(r.flexY.xi, 4) + '，xy = ' + fx(r.flexY.x, 1) + ' mm',
          '<code>Asy,calc = α₁·fc·b·xy / fy</code> = <b>' + fx(r.flexY.asCalc, 1) + ' mm²/m</b> → 实配 <b>' + esc(rb.barY.text) + '</b>（As = ' + fx(as1Y, 1) + '×1000/' + rb.barY.s + ' = <b>' + fx(rb.barY.area, 1) + ' mm²/m</b>）'
        ]));
      } else {
        slabRebarSteps.push(eqStep("2. 分布钢筋构造配置", "GB 50010 §9.1.7", [
          '<code>As,分 ≥ max(15%·Asx, 0.15%·b·h)</code> = max(' + fx(0.15 * rb.barX.area, 1) + ', ' + fx(0.0015 * 1000 * g.h, 1) + ') mm²/m → 实配 <b>' + esc(rb.barY.text) + '</b>（<b>' + fx(rb.barY.area, 1) + ' mm²/m</b>）'
        ]));
      }
      if (rb.barXSup) {
        slabRebarSteps.push(eqStep("3. 支座负弯矩配筋", "GB 50010 §6.2.10", [
          'X向支座：Mx支 = ' + fx(f.MxSup, 2) + ' kN·m/m → αs=' + fx(r.flexXSup.alphaS, 4) + '，As,calc=' + fx(r.flexXSup.asCalc, 1) + ' mm²/m → 实配 <b>' + esc(rb.barXSup.text) + '</b>（' + fx(rb.barXSup.area, 1) + ' mm²/m）' +
          (rb.barYSup ? ('；Y向支座：My支 = ' + fx(f.MySup, 2) + ' kN·m/m → As,calc=' + fx(r.flexYSup.asCalc, 1) + ' mm²/m → 实配 <b>' + esc(rb.barYSup.text) + '</b>（' + fx(rb.barYSup.area, 1) + ' mm²/m）') : '')
        ]));
      }
      slabRebarSteps.push(eqStep((rb.barXSup ? "4" : "3") + ". 无腹筋板斜截面受剪复核", "GB 50010 §6.3.3", [
        '截面高度影响系数：<code>βh = (800 / clamp(h₀x, 800, 2000))^0.25</code> = <b>' + fx(r.shear.betaH, 3) + '</b>',
        '<code>Vc = 0.7·βh·ft·b·h₀x</code> = 0.7 × ' + fx(r.shear.betaH, 3) + ' × ' + r.cc.ft + ' × 1000 × ' + fx(g.h0x, 1) + ' × 10⁻³ = <b>' + fx(r.shear.VcSlab, 2) + ' kN/m</b> ' + (r.shear.shearOk ? "≥" : "＜") + ' V = ' + fx(f.Vd, 2) + ' kN/m ' + badge(r.shear.shearOk)
      ]));
      h.push('<div class="tbx-sec" id="sec-rebar"><h3>三、正截面受弯配筋与受剪复核</h3><div class="tbx-formula-box">' + slabRebarSteps.join("") + '</div></div>');

      h.push('<div class="tbx-sec" id="sec-detail"><h3>四、楼板构造要求逐项核对</h3><div class="tbx-formula-box">' +
        eqStep("1. 配筋率、板厚、间距与保护层核对", "GB 50010 §8.2 / §8.5 / §9.1", [
          '配筋率：<code>ρ = As / (b·h)</code> = ' + fx(rb.barX.area, 1) + '/(1000×' + g.h + ') = <b>' + fx(rb.rhoActualX * 100, 3) + '%</b> ≥ ρmin = ' + fx(rb.rhoMin * 100, 3) + '% ' + badge(dt.rhoMinOk),
          '板厚高跨比：h = <b>' + g.h + ' mm</b> ≥ 建议最小厚度 hmin = ' + g.hMin + ' mm ' + badge(dt.hOk),
          '受力筋间距：s = <b>' + rb.barX.s + ' mm</b> ∈ [70, ' + g.maxSp + '] mm ' + badge(dt.spOk) + '；保护层 c = <b>' + g.c + ' mm</b> ≥ cmin = ' + dt.coverMin + ' mm ' + badge(dt.coverOk)
        ]) +
        '</div></div>');

      var DeffS = sv.B / (1 - 0.04);
      h.push('<div class="tbx-sec" id="sec-defl"><h3>五、板刚度与长期挠度验算</h3><div class="tbx-formula-box">' +
        eqStep("1. 短期刚度 Bs 与长期刚度 B 代入", "GB 50010 §7.2.2~§7.2.3", [
          '<code>αE = Es/Ec</code> = ' + fx(sv.alphaE, 3) + '；<code>ρ = As/(b·h₀x)</code> = ' + fx(sv.rho * 100, 3) + '%；<code>ρte = As/(0.5bh)</code> = ' + fx(sv.rhoTeRaw * 100, 3) + '% → 取 <b>' + fx(sv.rhoTe * 100, 3) + '%</b>',
          '<code>σsk = Mxk·10⁶ / (0.87·h₀x·As)</code> = (' + fx(f.Mxk, 2) + '×10⁶)/(0.87×' + fx(g.h0x, 1) + '×' + fx(rb.barX.area, 1) + ') = <b>' + fx(sv.sigmaSk, 2) + ' MPa</b>；<code>ψ = 1.1 - 0.65ftk/(ρte·σsk)</code> = <b>' + fx(sv.psi, 3) + '</b>',
          '<code>Bs = Es·As·h₀x² / (1.15ψ + 0.2 + 6αEρ)</code> = (' + r.rb.Es + '×' + fx(rb.barX.area, 1) + '×' + fx(g.h0x, 1) + '²) / ' + fx(sv.denomBs, 4) + ' = <b>' + fx(sv.Bs / 1e11, 3) + ' × 10¹¹ N·mm²/m</b>',
          '<code>B = Bs·Mxk / [Mxq·(θ-1) + Mxk]</code>（θ=' + fx(sv.theta, 2) + '）= <b>' + fx(sv.B / 1e11, 3) + ' × 10¹¹ N·mm²/m</b>' + (isTwo && !(r.edgeSol && r.edgeSol.mode === "oneway_equiv") ? (' → 双向板修正刚度 <code>D = B/(1-ν²)</code> = <b>' + fx(DeffS / 1e11, 3) + ' × 10¹¹ N·mm²/m</b>') : '')
        ]) +
        eqStep("2. 长期挠度代入与限值核对", "GB 50010 表3.4.3", [
          '算式：' + esc(r.defl.formula) + '（计算跨度 l = ' + fx((g.deflSpanM || g.lx) * 1000, 0) + ' mm，qk = ' + fx(l.qkComb, 2) + ' kN/m²）',
          '结果：<b>f = ' + fx(r.defl.val, 2) + ' mm</b> ' + (r.defl.ok ? "≤" : "＞") + ' <code>[f] = ' + fx(r.defl.effSpan, 0) + '/' + r.defl.denom + '</code> = <b>' + fx(r.defl.allow, 2) + ' mm</b> ' + badge(r.defl.ok)
        ]) +
        '</div></div>');

      var sc = r.serviceCrack;
      h.push('<div class="tbx-sec" id="sec-crack"><h3>六、最大裂缝宽度验算</h3><div class="tbx-formula-box">' +
        eqStep("1. 裂缝宽度公式与逐参代入", "GB 50010 §7.1.2", [
          'αcr = 1.9，<code>cs = clamp(c, 20, 65)</code> = ' + sc.cs + ' mm，<code>deq = d/ν</code> = ' + fx(sc.deq, 1) + ' mm，ρte = ' + fx(sc.rhoTe * 100, 3) + '%，σsk = ' + fx(sc.sigmaSk, 2) + ' MPa，ψ = ' + fx(sc.psi, 3),
          '<code>wmax = αcr · ψ · (σsk / Es) · (1.9·cs + 0.08·deq / ρte)</code>',
          '代入：wmax = 1.9 × ' + fx(sc.psi, 3) + ' × (' + fx(sc.sigmaSk, 2) + ' / ' + r.rb.Es + ') × (1.9×' + sc.cs + ' + 0.08×' + fx(sc.deq, 1) + '/' + fx(sc.rhoTe, 4) + ') = <b>' + fx(r.crack.val, 3) + ' mm</b> ' + (r.crack.ok ? "≤" : "＞") + ' [wmax] = <b>' + fx(r.crack.allow, 2) + ' mm</b> ' + badge(r.crack.ok)
        ]) +
        '</div></div>');
    }

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '">' +
      '<div class="tbx-con-head">' + (r.ok ? "✔ 楼板综合验算通过" : ("✘ 存在 " + r.failCount + " 项不满足，请按建议调整")) + '</div>' +
      '<div class="tbx-con-rebar">推荐板筋：底筋 X向 <b>' + esc(rb.barX.text) + '</b>，' + (isTwo ? "Y向" : "分布筋") + ' <b>' + esc(rb.barY.text) + '</b>' + (rb.barXSup ? ('；支座负筋 <b>' + esc(rb.barXSup.text) + '</b>') : '') + '</div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    if (isDetail) { h.push(auditSignHtml()); }
    return h.join("");
  }

  /* ---- 柱计算书 HTML（含压力-弯矩 N-M 包络图 + 等轴力 Mx-My 双向包络面） ---- */
  function renderColCalcHtml(r, mode, isLight) {
    var g = r.geom, f = r.forces, e = r.ecc, rb = r.rebar, cg = rb.cage, sh = r.shear, dt = r.detailing, ax = r.axial, cr = r.crack, pmm = r.pmm;
    var isDetail = (mode === "detail");
    var PMM = getColPMM();
    var pal = palette(!!isLight);
    var eccTxt = e.eccType === "large" ? "大偏心受压（ξ ≤ ξb）" : (e.eccType === "small" ? "小偏心受压（ξ > ξb）" : (e.eccType === "tension" ? "偏心受拉" : "受弯控制"));
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>钢筋混凝土双向偏压柱' + (isDetail ? "详细计算书" : "简明计算书") + '</h2><span class="tbx-doc-code">' + esc(r.params.codeConc) + ' · ' + esc(r.seis.label) + ' · 纤维截面法</span></div>');

    // 专业压力-弯矩包络图双联面板（N-M 包络线 + N=Nd 等轴力 Mx-My 封闭包络面）
    if (PMM && pmm) {
      h.push('<div class="tbx-card" id="sec-pmm"><h3>' + (isDetail ? "一、三维承载力包络图（N-M 曲线 & N=" + fx(f.Nd, 0) + " kN 等轴力 Mx-My 包络面）" : "1. 压力-弯矩承载力包络图与荷载点校核") + '</h3>' +
        '<div class="tbx-pmm-grid">' +
          PMM.drawColPMCurveSVG(r, pal, { compact: false }) +
          PMM.drawColMxMyContourSVG(r, pal, { compact: false }) +
        '</div>' +
        '<div class="tbx-kv-grid">' +
          '<div><span>荷载控制点 (N, Mx*, My*)</span><b>(' + fx(f.Nd, 0) + ' kN, ' + fx(f.MxdDesign, 1) + ', ' + fx(f.MydDesign, 1) + ' kN·m) · 合弯矩 ' + fx(f.MresDesign, 1) + ' kN·m</b></div>' +
          '<div><span>包络面承载力与安全系数</span><b>Muα=' + fx(pmm.McapRes, 1) + ' kN·m（Mux=' + fx(pmm.MuxAtNd, 0) + ', Muy=' + fx(pmm.MuyAtNd, 0) + '）· ηPMM=' + fx(pmm.etaPMM, 3) + '（K=' + fx(pmm.safetyFactor, 2) + '）</b></div>' +
          '<div><span>包络极限与界限破坏点</span><b>Nu,max=' + fx(pmm.NuMax, 0) + ' kN，Nt,max=' + fx(pmm.NtMax, 0) + ' kN，界限 Nb=' + fx(pmm.nmAlpha.balanced ? pmm.nmAlpha.balanced.N : 0, 0) + ' kN / Mb=' + fx(pmm.nmAlpha.balanced ? pmm.nmAlpha.balanced.M : 0, 0) + ' kN·m</b></div>' +
          '<div><span>中性轴倾角与规范折算对比</span><b>弯矩角 α=' + fx(pmm.alphaDeg, 1) + '°，中性轴倾角 θ=' + fx(pmm.thetaDeg, 1) + '° | Bresler 折算比=' + fx(pmm.breslerRatio, 3) + '</b></div>' +
        '</div></div>');
    }

    if (!isDetail) {
      h.push('<div class="tbx-card" id="sec-rebar"><h3>2. 双向配筋方案与斜截面受剪复核</h3>');
      h.push('<table class="tbx-tbl"><thead><tr><th>配置/验算项目</th><th>设计内力 / 需求</th><th>截面承载力 / 限值</th><th>实配方案与比例</th><th>判定</th></tr></thead><tbody>' +
        '<tr><td>四边纵筋（' + (r.params.autoBar ? "自动优选" : "手动调整") + '）</td><td>Mx*=' + fx(f.MxdDesign, 1) + '，My*=' + fx(f.MydDesign, 1) + ' kN·m</td><td>ηPMM = <b>' + fx(pmm.etaPMM, 3) + '</b> ≤ 1.000</td><td><b>' + esc(cg.text) + '</b>（总 ' + fx(rb.asTotalProv, 0) + ' mm², ρ=' + fx(rb.rhoAllActual * 100, 2) + '%）</td><td>' + (rb.serviceControlled ? warnBadge(rb.serviceControlLabel) : badge(pmm.ok && rb.rebarOk)) + '</td></tr>' +
        '<tr id="sec-shear"><td>双向受剪耦合（Vy / Vx）</td><td>Vy=' + fx(f.Vyd, 1) + '，Vx=' + fx(f.Vxd, 1) + ' kN</td><td>Vuy=' + fx(sh.Vuy, 0) + '，Vux=' + fx(sh.Vux, 0) + ' kN（ηV=' + fx(sh.etaBiShear, 2) + '）</td><td><b>' + esc(sh.stirrup.text) + '</b>（截面限值比 ' + fx(sh.etaShearSec, 2) + '）</td><td>' + badge(sh.shearOk) + '</td></tr>' +
        '</tbody></table></div>');

      h.push('<div class="tbx-card" id="sec-detail"><h3>3. 轴压比、四边构造、长细比与裂缝验算</h3>');
      h.push('<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算结果</th><th>规范限值</th><th>利用比</th><th>判定</th></tr></thead><tbody>' +
        '<tr><td>柱轴压比 μN = N/(fc·A)</td><td><b>' + fx(ax.muN, 3) + '</b></td><td>≤ ' + fx(ax.muLim, 2) + '（' + esc(r.seis.label) + '）</td><td>' + barMeter(ax.muN / Math.max(ax.muLim, 0.01), ax.ok) + '</td><td>' + badge(ax.ok) + '</td></tr>' +
        '<tr><td>四边纵筋净距与中距</td><td>净距 B:' + fx(cg.clearX, 0) + ' / H:' + fx(cg.clearY, 0) + ' mm；中距 ' + fx(cg.ccx, 0) + '/' + fx(cg.ccy, 0) + '</td><td>净距 ≥ ' + fx(cg.snMin, 0) + ' mm，中距 ≤ 300 mm</td><td>' + barMeter(cg.snMin / Math.max(Math.min(cg.clearX, cg.clearY), 1), dt.clearOk) + '</td><td>' + badge(dt.clearOk, cg.maxSpOk ? "满足" : "净距满足") + '</td></tr>' +
        '<tr><td>配筋率 & 保护层</td><td>ρ总=' + fx(rb.rhoAllActual * 100, 2) + '%（B侧' + fx(rb.rhoSideX * 100, 2) + '% / H侧' + fx(rb.rhoSideY * 100, 2) + '%）</td><td>ρ总 ' + fx(rb.rhoAllMin * 100, 2) + '~5.0% · c=' + g.c + '≥' + dt.coverMin + 'mm</td><td>' + barMeter(rb.rhoAllActual / rb.rhoAllMax, dt.rhoMinOk && dt.rhoMaxOk && dt.coverOk) + '</td><td>' + badge(dt.rhoMinOk && dt.rhoMaxOk && dt.coverOk) + '</td></tr>' +
        '<tr id="sec-defl"><td>双向长细比与合侧向挠度</td><td>l₀x/h=' + fx(r.defl.slenderX, 1) + ', l₀y/b=' + fx(r.defl.slenderY, 1) + ' | f=' + fx(r.defl.val, 2) + ' mm</td><td>λ ≤ 30 / [f]=' + fx(r.defl.allow, 1) + ' mm</td><td>' + barMeter(Math.max(r.defl.ratio, r.defl.slender / 30), r.defl.ok) + '</td><td>' + badge(r.defl.ok) + '</td></tr>' +
        '<tr id="sec-crack"><td>最大裂缝宽度 wmax</td><td><b>' + (cr.noCrack ? "0.000 mm（全截面受压不开裂）" : (fx(cr.val, 3) + " mm（" + cr.ctrlDir + "向控制）")) + '</b></td><td>[wmax] = ' + fx(cr.allow, 2) + ' mm</td><td>' + barMeter(cr.ratio, cr.ok) + '</td><td>' + badge(cr.ok) + '</td></tr>' +
        '</tbody></table></div>');
    } else {
      // === 详细版（审核级：三维 PMM 纤维截面 + 双向二阶效应 + 双向受剪 + 全公式代入） ===
      var fcuC = r.cc.fcu || 35;
      var eps0C = Math.max(0.002, 0.002 + 0.5 * (fcuC - 50) * 1e-5);
      var epsCuC = Math.min(0.0033, 0.0033 - (fcuC - 50) * 1e-5);
      var nExpC = Math.min(2.0, 2.0 - (fcuC - 50) / 60);
      var aCorner = Math.PI * cg.cornerDia * cg.cornerDia / 4;
      var aSide = Math.PI * cg.sideDia * cg.sideDia / 4;
      var asv1C = Math.PI * sh.stirrup.d * sh.stirrup.d / 4;
      var xeC = Math.max(10, g.b / 2 - g.c - 10 - cg.cornerDia / 2);
      var yeC = Math.max(10, g.h / 2 - g.c - 10 - cg.cornerDia / 2);
      var alphaEC = r.rb.Es / r.cc.Ec;

      h.push(auditHeaderHtml("《混凝土结构设计规范》" + r.params.codeConc + " · " + r.seis.label, "环境类别：" + r.ev.label + " · 纤维截面法审核计算书"));

      // 二、基本参数、双向内力与二阶效应放大
      var forceLines = [];
      if (r.params.inputMode === "load") {
        forceLines.push('基本组合（γG=' + r.params.gammaG + '，γQ=' + r.params.gammaQ + '）：<code>N = γG·NG + γQ·NQ</code> = ' + r.params.gammaG + '×' + fx(r.params.Ng, 1) + ' + ' + r.params.gammaQ + '×' + fx(r.params.Nq, 1) + ' = <b>' + fx(f.Nd, 1) + ' kN</b>');
        forceLines.push('<code>Mx = γG·MxG + γQ·MxQ</code> = <b>' + fx(f.Mxd, 2) + ' kN·m</b>，<code>My = γG·MyG + γQ·MyQ</code> = <b>' + fx(f.Myd, 2) + ' kN·m</b>，<code>Vy</code> = ' + fx(f.Vyd, 1) + ' kN，<code>Vx</code> = ' + fx(f.Vxd, 1) + ' kN');
      } else {
        forceLines.push('设计内力：<b>N = ' + fx(f.Nd, 1) + ' kN</b>（' + (f.Nd >= 0 ? "受压" : "受拉") + '），<b>Mx = ' + fx(f.Mxd, 2) + ' kN·m</b>，<b>My = ' + fx(f.Myd, 2) + ' kN·m</b>，<b>Vy = ' + fx(f.Vyd, 1) + ' kN</b>，<b>Vx = ' + fx(f.Vxd, 1) + ' kN</b>');
      }
      forceLines.push('标准组合内力（正常使用验算）：Nk = ' + fx(f.Nk, 1) + ' kN，Mxk = ' + fx(f.Mxk, 2) + ' kN·m，Myk = ' + fx(f.Myk, 2) + ' kN·m');

      h.push('<div class="tbx-sec"><h3>二、材料本构、双向内力与二阶效应放大</h3><div class="tbx-formula-box">' +
        eqStep("1. 截面几何、计算长度与材料本构参数", r.params.codeConc + " §4.1~§4.2 / §6.2.1", [
          '截面尺寸：b = ' + g.b + ' mm，h = ' + g.h + ' mm，<code>A = b·h</code> = ' + g.b + '×' + g.h + ' = <b>' + fx(g.A, 0) + ' mm²</b>（' + fx(g.A / 1e4, 2) + ' cm²），c = ' + g.c + ' mm',
          '计算长度：<code>l₀x = μlx·H₀</code> = ' + fx(g.muLx, 2) + '×' + fx(g.H0, 2) + ' = <b>' + fx(g.l0x, 2) + ' m</b>（l₀x/h = ' + fx(e.slenderX, 2) + '）；<code>l₀y = μly·H₀</code> = ' + fx(g.muLy, 2) + '×' + fx(g.H0, 2) + ' = <b>' + fx(g.l0y, 2) + ' m</b>（l₀y/b = ' + fx(e.slenderY, 2) + '）→ 查表6.2.15轴压稳定系数 <b>φ = ' + fx(e.phiStab, 3) + '</b>',
          '混凝土 <b>' + esc(r.params.conc) + '</b>：fc = ' + r.cc.fc + ' MPa，ft = ' + r.cc.ft + ' MPa，ftk = ' + r.cc.ftk + ' MPa，Ec = ' + r.cc.Ec + ' MPa，βc = ' + r.cc.bc + '；纤维本构 ε₀ = ' + fx(eps0C, 5) + '，εcu = ' + fx(epsCuC, 5) + '，n = ' + fx(nExpC, 3),
          '纵筋 <b>' + esc(r.params.rebar) + '</b>：fy = fy\' = ' + r.rb.fy + ' MPa，Es = ' + r.rb.Es + ' MPa，ξb = ' + fx(e.xiB, 4) + '；箍筋 <b>' + esc(r.params.stirrupGrade) + '</b>：fyv = ' + r.rbS.fy + ' MPa'
        ]) +
        eqStep("2. 双向设计内力汇总", "基本组合 / 标准组合", forceLines) +
        eqStep("3. X向与Y向初始偏心、附加偏心及二阶效应放大 ηns", "GB 50010 §6.2.4", [
          '曲率修正系数：<code>ζc = min(1.0, 0.5·fc·A / N)</code> = min(1.0, 0.5×' + r.cc.fc + '×' + fx(g.A, 0) + '/(' + fx(Math.max(1, f.Nd), 1) + '×10³)) = <b>' + fx(e.zetaC, 3) + '</b>',
          'X向：<code>e₀x = Mx·10⁶ / (N·10³)</code> = ' + fx(e.e0x, 1) + ' mm；<code>eax = max(20, h/30)</code> = max(20, ' + fx(g.h / 30, 1) + ') = ' + fx(e.eax, 1) + ' mm → <code>eix = e₀x + eax</code> = <b>' + fx(e.eix, 1) + ' mm</b>',
          'X向二阶放大（l₀x/h=' + fx(e.slenderX, 2) + '）：<code>ηns,x = 1 + [1 / (1300·max(eix/h₀x, 0.1))] · (l₀x/h)² · ζc</code> = <b>' + fx(e.etaNsX, 3) + '</b> → <code>Mx* = ηns,x·N·eix·10⁻³</code> = ' + fx(e.etaNsX, 3) + '×' + fx(f.Nd, 1) + '×' + fx(e.eix, 1) + '×10⁻³ = <b>' + fx(f.MxdDesign, 2) + ' kN·m</b>',
          'Y向：<code>e₀y = My·10⁶ / (N·10³)</code> = ' + fx(e.e0y, 1) + ' mm；<code>eay = max(20, b/30)</code> = ' + fx(e.eay, 1) + ' mm → <code>eiy</code> = <b>' + fx(e.eiy, 1) + ' mm</b>；<code>ηns,y</code> = <b>' + fx(e.etaNsY, 3) + '</b> → <code>My*</code> = <b>' + fx(f.MydDesign, 2) + ' kN·m</b>',
          '双向控制合弯矩：<code>M* = √(Mx*² + My*²)</code> = √(' + fx(f.MxdDesign, 2) + '² + ' + fx(f.MydDesign, 2) + '²) = <b>' + fx(f.MresDesign, 2) + ' kN·m</b>，弯矩方位角 <code>α = arctan(My*/Mx*)</code> = <b>' + fx(pmm.alphaDeg, 1) + '°</b>'
        ]) +
        '</div></div>');

      // 三、四边纵筋与三维纤维截面 PMM 承载力验算
      h.push('<div class="tbx-sec" id="sec-rebar"><h3>三、四边纵筋参数、纤维截面 PMM 承载力与 Bresler 校核</h3><div class="tbx-formula-box">' +
        eqStep("1. 四边纵筋截面面积与有效高度", "GB 50010 §9.3.1", [
          '实配方案（' + (r.params.autoBar ? "自动生成" : "手动调整") + '）：<b>' + esc(cg.text) + '</b>（共 ' + cg.nTotal + ' 根；角筋4根 d=' + cg.cornerDia + 'mm 单根 ' + fx(aCorner, 1) + 'mm²；边筋 d=' + cg.sideDia + 'mm 单根 ' + fx(aSide, 1) + 'mm²）',
          '<code>As,总 = 4·Ac + 2(nx-2)·As + 2(ny-2)·As</code> = 4×' + fx(aCorner, 1) + ' + ' + (2 * cg.midX) + '×' + fx(aSide, 1) + ' + ' + (2 * cg.midY) + '×' + fx(aSide, 1) + ' = <b>' + fx(rb.asTotalProv, 1) + ' mm²</b>',
          '单侧面积：<code>Asx = 2Ac + (nx-2)As</code> = <b>' + fx(cg.asSideX, 1) + ' mm²</b>（h₀x = h - asx = ' + g.h + ' - ' + fx(g.asDistX, 1) + ' = <b>' + fx(g.h0x, 1) + ' mm</b>）；<code>Asy = 2Ac + (ny-2)As</code> = <b>' + fx(cg.asSideY, 1) + ' mm²</b>（h₀y = b - asy = <b>' + fx(g.h0y, 1) + ' mm</b>）'
        ]) +
        eqStep("2. 轴压与轴拉极限承载力（包络上下界）", "GB 50010 §6.2.15", [
          '全截面轴压毛极限：<code>Nu,raw = [fc·(A - As,总) + fy\'·As,总] × 10⁻³</code> = [' + r.cc.fc + '×(' + fx(g.A, 0) + '-' + fx(rb.asTotalProv, 0) + ') + ' + r.rb.fyp + '×' + fx(rb.asTotalProv, 0) + ']×10⁻³ = <b>' + fx(pmm.NuRaw, 1) + ' kN</b>',
          '规范轴压上限：<code>Nu,max = 0.9·φ·Nu,raw</code> = 0.9 × ' + fx(pmm.phiStab, 3) + ' × ' + fx(pmm.NuRaw, 1) + ' = <b>' + fx(pmm.NuMax, 1) + ' kN</b>；纯拉极限 <code>Nt,max = -fy·As,总×10⁻³</code> = <b>' + fx(pmm.NtMax, 1) + ' kN</b>'
        ]) +
        eqStep("3. 三维纤维截面法（22×22 网格）荷载点校核", "GB 50010 §6.2.1", [
          '平截面假定积分：<code>N = Σσc(εi)dA + Σ[σs(εk)-σc(εk)]Ask</code>，<code>Mx = Σσ·y·dA</code>，<code>My = Σσ·x·dA</code>（X向参考判别：' + esc(eccTxt) + '）',
          '在 N = ' + fx(f.Nd, 1) + ' kN 水平切片上：主轴抗弯 <b>Mux(N) = ' + fx(pmm.MuxAtNd, 1) + ' kN·m</b>，<b>Muy(N) = ' + fx(pmm.MuyAtNd, 1) + ' kN·m</b>；匹配弯矩角 α = ' + fx(pmm.alphaDeg, 1) + '° 的中性轴倾角 <b>θ = ' + fx(pmm.thetaDeg, 1) + '°</b>（受压区深度 cna = ' + fx(pmm.loadState ? pmm.loadState.cNa : 0, 1) + ' mm）',
          '包络面边界抗弯：<code>Muα = √(Mcap,x² + Mcap,y²)</code> = √(' + fx(pmm.McapX, 1) + '² + ' + fx(pmm.McapY, 1) + '²) = <b>' + fx(pmm.McapRes, 1) + ' kN·m</b>',
          '包络利用比：<code>ηPMM = M* / Muα</code> = ' + fx(f.MresDesign, 2) + ' / ' + fx(pmm.McapRes, 1) + ' = <b>' + fx(pmm.etaPMM, 3) + '</b> ' + (pmm.ok ? "≤" : "＞") + ' 1.000（安全系数 <code>K = 1/ηPMM</code> = <b>' + fx(pmm.safetyFactor, 2) + '</b>）' + badge(pmm.ok)
        ]) +
        eqStep("4. 规范 Bresler 双向相关方程交叉校核", "GB 50010 §6.2.18 参考", [
          '相关指数：<code>αB = clamp(1.0 + 0.5·N/Nu,max, 1.15, 1.50)</code> = <b>' + fx(pmm.breslerAlpha, 3) + '</b>',
          '<code>ηB = [(Mx*/Mux)^αB + (My*/Muy)^αB]^(1/αB)</code> = [(' + fx(f.MxdDesign, 1) + '/' + fx(pmm.MuxAtNd, 1) + ')^' + fx(pmm.breslerAlpha, 2) + ' + (' + fx(f.MydDesign, 1) + '/' + fx(pmm.MuyAtNd, 1) + ')^' + fx(pmm.breslerAlpha, 2) + ']^(1/' + fx(pmm.breslerAlpha, 2) + ') = <b>' + fx(pmm.breslerRatio, 3) + '</b>（与纤维法 ηPMM=' + fx(pmm.etaPMM, 3) + ' 一致性良好）'
        ]) +
        '</div></div>');

      // 四、双向斜截面受剪承载力与复合箍筋计算
      h.push('<div class="tbx-sec" id="sec-shear"><h3>四、双向斜截面受剪承载力与复合箍筋计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 双向截面限制条件（防斜压破坏）", "GB 50010 §6.3.1", [
          '<code>Vy,max = 0.25·βc·fc·b·h₀x</code> = 0.25×' + r.cc.bc + '×' + r.cc.fc + '×' + g.b + '×' + fx(g.h0x, 1) + '×10⁻³ = <b>' + fx(sh.VmaxY, 1) + ' kN</b>',
          '<code>Vx,max = 0.25·βc·fc·h·h₀y</code> = 0.25×' + r.cc.bc + '×' + r.cc.fc + '×' + g.h + '×' + fx(g.h0y, 1) + '×10⁻³ = <b>' + fx(sh.VmaxX, 1) + ' kN</b>',
          '<code>ηV,sec = √[(Vy/Vy,max)² + (Vx/Vx,max)²]</code> = √[(' + fx(f.Vyd, 1) + '/' + fx(sh.VmaxY, 1) + ')² + (' + fx(f.Vxd, 1) + '/' + fx(sh.VmaxX, 1) + ')²] = <b>' + fx(sh.etaShearSec, 3) + '</b> ≤ 1.0 ' + badge(sh.shearSecOk)
        ]) +
        eqStep("2. 混凝土与轴压力抗剪贡献 Vcy / Vcx", "GB 50010 §6.3.12", [
          '轴力有利项上限：<code>N\' = min(N, 0.3·fc·A)</code> = min(' + fx(Math.max(0, f.Nd), 1) + ', ' + fx(0.3 * r.cc.fc * g.A / 1000, 1) + ') = <b>' + fx(sh.Ncap, 1) + ' kN</b>',
          'Y向（沿h）：剪跨比 <code>λx = clamp(Mx/(Vy·h₀x), 1.0, 3.0)</code> = <b>' + fx(sh.lamVx, 2) + '</b> → <code>Vcy = [1.75/(λx+1)]·ft·b·h₀x + 0.07·N\'</code> = [' + fx(1.75 / (sh.lamVx + 1), 3) + '×' + r.cc.ft + '×' + g.b + '×' + fx(g.h0x, 1) + '×10⁻³] + 0.07×' + fx(sh.Ncap, 1) + ' = <b>' + fx(sh.Vcy, 1) + ' kN</b>',
          'X向（沿b）：剪跨比 <code>λy = clamp(My/(Vx·h₀y), 1.0, 3.0)</code> = <b>' + fx(sh.lamVy, 2) + '</b> → <code>Vcx = [1.75/(λy+1)]·ft·h·h₀y + 0.07·N\'</code> = <b>' + fx(sh.Vcx, 1) + ' kN</b>'
        ]) +
        eqStep("3. 复合箍筋配置与双向受剪椭圆相关验算", "GB 50010 §6.3.12 & §6.3.17", [
          '选用复合箍筋：<b>' + esc(sh.stirrup.text) + '</b>（单肢 Asv1 = π×' + sh.stirrup.d + '²/4 = ' + fx(asv1C, 1) + ' mm²；最小配箍率 ρsv,min = 0.24ft/fyv = ' + fx(sh.rhoSvMin * 100, 3) + '%）',
          'Y向抗剪：<code>(Asv/s)y = ' + sh.stirrup.legsY + '×' + fx(asv1C, 1) + '/' + sh.stirrup.s + '</code> = ' + fx(sh.stirrup.ratioY, 3) + ' mm²/mm → <code>Vuy = Vcy + fyv·(Asv/s)y·h₀x</code> = ' + fx(sh.Vcy, 1) + ' + ' + r.rbS.fy + '×' + fx(sh.stirrup.ratioY, 3) + '×' + fx(g.h0x, 1) + '×10⁻³ = <b>' + fx(sh.Vuy, 1) + ' kN</b>',
          'X向抗剪：<code>(Asv/s)x = ' + sh.stirrup.legsX + '×' + fx(asv1C, 1) + '/' + sh.stirrup.s + '</code> = ' + fx(sh.stirrup.ratioX, 3) + ' mm²/mm → <code>Vux = Vcx + fyv·(Asv/s)x·h₀y</code> = <b>' + fx(sh.Vux, 1) + ' kN</b>',
          '双向椭圆相关：<code>ηV,xy = √[(Vy/Vuy)² + (Vx/Vux)²]</code> = √[(' + fx(f.Vyd, 1) + '/' + fx(sh.Vuy, 1) + ')² + (' + fx(f.Vxd, 1) + '/' + fx(sh.Vux, 1) + ')²] = <b>' + fx(sh.etaBiShear, 3) + '</b> ' + (sh.shearOk ? "≤" : "＞") + ' 1.000 ' + badge(sh.shearOk)
        ]) +
        '</div></div>');

      // 五、轴压比与构造要求逐项核对
      h.push('<div class="tbx-sec" id="sec-detail"><h3>五、轴压比与构造要求逐项核对</h3><div class="tbx-formula-box">' +
        eqStep("1. 柱轴压比核对", "GB 50010 §11.4.16 / 抗规表6.3.6", [
          '<code>μN = N·10³ / (fc·b·h)</code> = (' + fx(Math.max(0, f.Nd), 1) + '×10³) / (' + r.cc.fc + '×' + g.b + '×' + g.h + ') = <b>' + fx(ax.muN, 3) + '</b> ' + (ax.ok ? "≤" : "＞") + ' [' + fx(ax.muLim, 2) + ']（' + esc(r.seis.label) + '）' + badge(ax.ok)
        ]) +
        eqStep("2. 配筋率、四边净距/中距与保护层核对", "GB 50010 §8.5.1 / §9.3.1", [
          '配筋率：<code>ρ总 = As,总/A</code> = ' + fx(rb.asTotalProv, 0) + '/' + fx(g.A, 0) + ' = <b>' + fx(rb.rhoAllActual * 100, 2) + '%</b> ∈ [' + fx(rb.rhoAllMin * 100, 2) + '%, 5.00%]；B侧 <code>ρx</code> = ' + fx(rb.rhoSideX * 100, 2) + '%，H侧 <code>ρy</code> = ' + fx(rb.rhoSideY * 100, 2) + '% ≥ ' + fx(rb.rhoSideMin * 100, 2) + '% ' + badge(dt.rhoMinOk && dt.rhoMaxOk),
          'B边间距：角筋中心距 <code>2xe = ' + fx(2 * xeC, 0) + ' mm</code> → 中距 <code>ccx = 2xe/(nx-1)</code> = <b>' + fx(cg.ccx, 1) + ' mm</b>，净距 <code>snx</code> = <b>' + fx(cg.clearX, 1) + ' mm</b> ≥ ' + fx(cg.snMin, 0) + ' mm',
          'H边间距：角筋中心距 <code>2ye = ' + fx(2 * yeC, 0) + ' mm</code> → 中距 <code>ccy = 2ye/(ny-1)</code> = <b>' + fx(cg.ccy, 1) + ' mm</b>，净距 <code>sny</code> = <b>' + fx(cg.clearY, 1) + ' mm</b> ≥ ' + fx(cg.snMin, 0) + ' mm ' + badge(dt.clearOk),
          '保护层厚度：c = <b>' + g.c + ' mm</b> ≥ cmin = ' + dt.coverMin + ' mm（' + esc(r.ev.label) + '）' + badge(dt.coverOk)
        ]) +
        '</div></div>');

      // 六、双向长细比与侧向挠度验算
      h.push('<div class="tbx-sec" id="sec-defl"><h3>六、双向长细比与侧向挠度验算</h3><div class="tbx-formula-box">' +
        eqStep("1. 双向长细比核对", "GB 50010 §6.2.4", [
          '<code>l₀x/h</code> = ' + fx(g.l0xMm, 0) + '/' + g.h + ' = <b>' + fx(r.defl.slenderX, 2) + '</b>，<code>l₀y/b</code> = ' + fx(g.l0yMm, 0) + '/' + g.b + ' = <b>' + fx(r.defl.slenderY, 2) + '</b> → λmax = <b>' + fx(r.defl.slender, 2) + '</b> ≤ 30 ' + badge(r.defl.slender <= 30)
        ]) +
        eqStep("2. 等效刚度与双向合侧向挠度代入", "GB 50010 §7.2", [
          '换算惯性矩（αE = ' + fx(alphaEC, 2) + '）：<code>Bx = 0.7·Ec·[bh³/12 + 2(αE-1)·As,eff,x·(h/2-asx)²]</code> = <b>' + fx(r.defl.Bcol / 1e12, 3) + ' × 10¹² N·mm²</b>；<code>By</code> = <b>' + fx((r.defl.BcolY || r.defl.Bcol) / 1e12, 3) + ' × 10¹² N·mm²</b>',
          '<code>fx = ηns,x·Mxk·l₀x² / (8·Bx)</code> = ' + fx(e.etaNsX, 3) + '×(' + fx(f.Mxk, 1) + '×10⁶)×' + fx(g.l0xMm, 0) + '² / (8×' + fx(r.defl.Bcol / 1e12, 3) + '×10¹²) = <b>' + fx(r.defl.valX, 2) + ' mm</b>；<code>fy</code> = <b>' + fx(r.defl.valY, 2) + ' mm</b>',
          '双向合挠度：<code>f = √(fx² + fy²)</code> = √(' + fx(r.defl.valX, 2) + '² + ' + fx(r.defl.valY, 2) + '²) = <b>' + fx(r.defl.val, 2) + ' mm</b> ' + (r.defl.ok ? "≤" : "＞") + ' <code>[f] = min(l₀x, l₀y)/250</code> = <b>' + fx(r.defl.allow, 2) + ' mm</b> ' + badge(r.defl.ok)
        ]) +
        '</div></div>');

      // 七、偏心受压裂缝宽度验算
      var crLines = [];
      if (cr.noCrack) {
        crLines.push('X向标准偏心距 <code>e₀k,x = Mxk/Nk</code> = ' + fx(cr.sx ? cr.sx.e0k : cr.e0k, 1) + ' mm ≤ 0.55·h₀x = ' + fx(0.55 * g.h0x, 1) + ' mm；Y向亦满足 e₀k,y ≤ 0.55·h₀y');
        crLines.push('判定：两向均处于全截面受压状态，不出现受拉裂缝（<b>wmax = 0.000 mm</b>）' + badge(true, "不开裂"));
      } else {
        var isYCtrl = cr.ctrlDir === "Y";
        var hCtrl = isYCtrl ? g.b : g.h, h0Ctrl = isYCtrl ? g.h0y : g.h0x, asCtrl = isYCtrl ? g.asDistY : g.asDistX;
        var asEffCtrl = isYCtrl ? cr.asEffY : cr.asEffX;
        crLines.push('控制方向（<b>' + cr.ctrlDir + '向</b>）：<code>e₀k = Mk/Nk</code> = <b>' + fx(cr.e0k, 1) + ' mm</b> ＞ 0.55·h₀ = ' + fx(0.55 * h0Ctrl, 1) + ' mm（出现受拉裂缝）');
        crLines.push('内力臂与钢筋应力：<code>ek = e₀k + h/2 - as</code> = ' + fx(cr.e0k + hCtrl / 2 - asCtrl, 1) + ' mm，<code>z = [0.87 - 0.12·(h₀/e₀k)²]·h₀</code> = <b>' + fx(cr.zCrack, 1) + ' mm</b> → <code>σsk = Nk·(ek - z) / (As,eff·z)</code>（As,eff=' + fx(asEffCtrl, 0) + 'mm²）= <b>' + fx(cr.sigmaSk, 2) + ' MPa</b>');
        crLines.push('有效配筋率 ρte = <b>' + fx(cr.rhoTe * 100, 3) + '%</b>，<code>ψ = 1.1 - 0.65·ftk/(ρte·σsk)</code> = <b>' + fx(cr.psi, 3) + '</b>，cs = ' + cr.cs + ' mm，deq = ' + fx(cr.deq, 1) + ' mm');
        crLines.push('<code>wmax = 1.9·ψ·(σsk/Es)·(1.9·cs + 0.08·deq/ρte)</code> = 1.9×' + fx(cr.psi, 3) + '×(' + fx(cr.sigmaSk, 2) + '/' + r.rb.Es + ')×(1.9×' + cr.cs + ' + 0.08×' + fx(cr.deq, 1) + '/' + fx(cr.rhoTe, 4) + ') = <b>' + fx(cr.val, 3) + ' mm</b>（wx=' + fx(cr.valX, 3) + ', wy=' + fx(cr.valY, 3) + '）' + (cr.ok ? "≤" : "＞") + ' [wmax] = <b>' + fx(cr.allow, 2) + ' mm</b> ' + badge(cr.ok));
      }
      h.push('<div class="tbx-sec" id="sec-crack"><h3>七、偏心受压裂缝宽度验算</h3><div class="tbx-formula-box">' +
        eqStep("1. 偏心受压受拉裂缝判别与公式代入", "GB 50010 §7.1.2 / §7.1.4", crLines) +
        '</div></div>');
    }

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '">' +
      '<div class="tbx-con-head">' + (r.ok ? ("✔ 双向偏压柱综合验算通过（包络利用比 ηPMM=" + fx(pmm.etaPMM, 3) + "，双向受剪 ηV=" + fx(sh.etaBiShear, 2) + "）") : ("✘ 存在 " + r.failCount + " 项不满足，请按建议调整")) + '</div>' +
      '<div class="tbx-con-rebar">实配四边纵筋：<b>' + esc(cg.text) + '</b>（As=' + fx(rb.asTotalProv, 0) + ' mm²，ρ=' + fx(rb.rhoAllActual * 100, 2) + '%），复合箍筋 <b>' + esc(sh.stirrup.text) + '</b></div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    if (isDetail) { h.push(auditSignHtml()); }
    return h.join("");
  }

  function renderCalcHtml(type, res, mode, isLight) {
    if (type === "beam") { return renderBeamCalcHtml(res, mode); }
    if (type === "slab") { return renderSlabCalcHtml(res, mode); }
    if (type === "steel") {
      var st = getSteelEngine();
      return st ? st.renderSteelCalcHtml(res, mode) : "";
    }
    if (type === "steel_col") {
      var stc = getSteelEngine();
      return stc ? stc.renderSteelColCalcHtml(res, mode) : "";
    }
    if (type === "footing") {
      var fte = getFootingEngine();
      return fte ? fte.renderFootingCalcHtml(res, mode) : "";
    }
    if (type === "purlin") {
      var pkPh = getPkpmEngine();
      return pkPh ? pkPh.renderPurlinCalcHtml(res, mode) : "";
    }
    if (type === "girt") {
      var pkGh = getPkpmEngine();
      return pkGh ? pkGh.renderGirtCalcHtml(res, mode) : "";
    }
    if (type === "crane") {
      var pkCh = getPkpmEngine();
      return pkCh ? pkCh.renderCraneCalcHtml(res, mode) : "";
    }
    if (type === "stair") {
      var stH = getStairEngine();
      return stH ? stH.renderStairCalcHtml(res, mode) : "";
    }
    if (type === "retaining") {
      var rwH = getRetainingWallEngine();
      return rwH ? rwH.renderRetainingWallCalcHtml(res, mode) : "";
    }
    if (type === "embed_anchor") {
      var eaH = getEmbedCorbelEngine();
      return eaH ? eaH.renderEmbedAnchorCalcHtml(res, mode) : "";
    }
    if (type === "corbel") {
      var cbH = getEmbedCorbelEngine();
      return cbH ? cbH.renderCorbelCalcHtml(res, mode) : "";
    }
    if (type === "steel_base") {
      var sbH = getSteelConnEngine();
      return sbH ? sbH.renderSteelBaseCalcHtml(res, mode) : "";
    }
    if (type === "steel_conn") {
      var scH = getSteelConnEngine();
      return scH ? scH.renderSteelConnCalcHtml(res, mode) : "";
    }
    if (type === "pile_cap") {
      var pcH = getPileCapEngine();
      return pcH ? pcH.renderPileCapCalcHtml(res, mode) : "";
    }
    if (type === "retro_cfrp") {
      var rcH = getRetroBondEngine();
      return rcH ? rcH.renderRetroCfrpCalcHtml(res, mode) : "";
    }
    if (type === "retro_steelplate") {
      var rpH = getRetroBondEngine();
      return rpH ? rpH.renderRetroSteelPlateCalcHtml(res, mode) : "";
    }
    if (type === "retro_enlarge") {
      var reH = getRetroSectionEngine();
      return reH ? reH.renderRetroEnlargeCalcHtml(res, mode) : "";
    }
    if (type === "retro_encase") {
      var rkH = getRetroSectionEngine();
      return rkH ? rkH.renderRetroEncaseCalcHtml(res, mode) : "";
    }
    return renderColCalcHtml(res, mode, isLight);
  }

  // 生成纯文本计算书（用于一键复制，先剥离内嵌 SVG 避免坐标刻度混入文本）
  function renderCalcText(type, res, mode) {
    var html = renderCalcHtml(type, res, mode, true).replace(/<svg[\s\S]*?<\/svg>/gi, "");
    return html
      .replace(/<\/(div|h2|h3|tr|li|p)>/gi, "\n")
      .replace(/<\/(td|th)>/gi, "\t")
      .replace(/<\/span>/gi, "  ")
      .replace(/<[^>]+>/g, "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n").trim();
  }

  /* ==================== 8. 左侧参数表单模板 ==================== */

  function optList(arr, cur) {
    return arr.map(function (it) {
      var v = Array.isArray(it) ? it[0] : it;
      var l = Array.isArray(it) ? it[1] : it;
      return '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(l) + '</option>';
    }).join("");
  }

  var CONC_OPTS = Object.keys(CONC);
  var REBAR_OPTS = Object.keys(REBAR);
  var ENV_OPTS = [
    ["1", "一类（室内正常）"],
    ["2a", "二a类（潮湿/露天）"],
    ["2b", "二b类（干湿交替）"],
    ["3a", "三a类（氯盐/近海）"]
  ];
  var BEAM_BC_OPTS = Object.keys(BEAM_BC_LABELS).map(function (k) { return [k, BEAM_BC_LABELS[k]]; });
  var ONEWAY_BC_OPTS = ["simply", "fixed_pin", "fixed_fixed", "cantilever"].map(function (k) { return [k, BEAM_BC_LABELS[k]]; });
  var SLAB_BC_OPTS = Object.keys(SLAB_BC_LABELS).map(function (k) { return [k, SLAB_BC_LABELS[k]]; });
  var SEISMIC_OPTS = Object.keys(SEISMIC_COL).map(function (k) { return [k, SEISMIC_COL[k].label + " ≤" + fx(SEISMIC_COL[k].muLim, 2)]; });
  function diaOpts(list) { return list.map(function (d) { return [d, "Φ" + d]; }); }

  function numField(key, label, val, unit, step, min, max, cls) {
    return '<label class="tbx-field' + (cls ? (" " + cls) : "") + '"><span>' + esc(label) + (unit ? ' <em>' + esc(unit) + '</em>' : '') + '</span>' +
      '<input type="number" data-k="' + esc(key) + '" value="' + esc(val) + '"' +
      (step != null ? ' step="' + step + '"' : '') +
      (min != null ? ' min="' + min + '"' : '') +
      (max != null ? ' max="' + max + '"' : '') + '/></label>';
  }

  function selField(key, label, opts, val, cls) {
    return '<label class="tbx-field' + (cls ? (" " + cls) : "") + '"><span>' + esc(label) + '</span>' +
      '<select data-k="' + esc(key) + '">' + optList(opts, val) + '</select></label>';
  }

  // PKPM 参数输入表行构造器（标签 | 输入框 | 单位 | 标签 | 输入框 | 单位）
  function pkCell(key, label, val, unit, typeOrOpts, step, min, max) {
    var ctrl;
    if (Array.isArray(typeOrOpts)) {
      ctrl = '<select data-k="' + esc(key) + '">' + optList(typeOrOpts, val) + '</select>';
    } else if (typeOrOpts === "chk") {
      ctrl = '<input type="checkbox" data-k="' + esc(key) + '"' + (val ? ' checked' : '') + ' style="width:auto;height:auto"/>';
    } else {
      ctrl = '<input type="number" data-k="' + esc(key) + '" value="' + esc(val) + '"' +
        (step != null ? ' step="' + step + '"' : '') +
        (min != null ? ' min="' + min + '"' : '') +
        (max != null ? ' max="' + max + '"' : '') + '/>';
    }
    return '<td class="lbl">' + esc(label) + '</td><td class="val">' + ctrl + '</td><td class="unit">' + esc(unit || "") + '</td>';
  }

  function renderParamsForm(type, p) {
    if (type === "embed_anchor") {
      var EC = getEmbedCorbelEngine();
      if (!EC) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 embed_corbel_toolbox.js</span></div></div>'; }
      var isPlant = p.mode === "plant";
      var isPost = p.mode === "post";
      var headChip = isPlant ? "GB 50367 §15.2 / JGJ 145" : (isPost ? "JGJ 145-2013" : "GB 50010 §9.7");
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>预埋件 / 植筋 / 后锚固参数表</span><span class="tbx-mat-chip">' + headChip + '</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("mode", "锚固类型", p.mode, "", [["embed", "预埋件(直锚筋)"], ["plant", "植筋(GB50367)"], ["post", "后锚固(化学/扩底)"]]) +
                     pkCell("conc", "基材混凝土", p.conc, "", ["C20", "C25", "C30", "C35", "C40", "C45", "C50"]) +
                     (isPost ? pkCell("cracked", "开裂混凝土", p.cracked, "", "chk") : (isPlant ? pkCell("glueGrade", "结构胶等级", p.glueGrade, "", [["A", "A级胶"], ["B", "B级胶"]]) : pkCell("plateGrade", "锚板钢材", p.plateGrade, "", ["Q235", "Q355"]))) + '</tr>' +
            '<tr>' + pkCell("isSeismic", "抗震设防", p.isSeismic, "", "chk") +
                     (p.isSeismic ? pkCell("seismicGrade", "抗震等级", p.seismicGrade, "", [["g4", "四级"], ["g3", "三级"], ["g2", "二级"], ["g1", "一级"]]) : '<td colspan="3" class="unit">非抗震</td>') +
                     (isPlant ? pkCell("isCantilever", "悬挑构件", p.isCantilever, "", "chk") : '<td colspan="3" class="unit"></td>') + '</tr>' +
            '<tr>' + pkCell("Nd", "法向力 Nd(+拉)", p.Nd, "kN", "num", 5, -500, 1500) +
                     pkCell("Vd", "剪力 Vd", p.Vd, "kN", "num", 5, 0, 1500) +
                     pkCell("Md", "弯矩 Md", p.Md, "kN·m", "num", 1, 0, 300) + '</tr>' +
          '</table>' +
        '</div>' +
        (isPlant ? (
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>植筋算法、尺寸与环境修正（GB 50367 / JGJ 145）</span></div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              '<tr>' + pkCell("plantAlgo", "计算算法", p.plantAlgo || "full", "", [["full", "满强度(GB50367)"], ["area_red", "不充分利用·面积比"], ["force_cap", "按拉力浅埋(JGJ145)"], ["through", "穿孔贯通+背面锚板"]]) +
                       pkCell("rebar", "植筋牌号", p.rebar, "", ["HPB300", "HRB400", "HRB500"]) +
                       pkCell("fastGlue", "快固胶(>C30×0.8)", p.fastGlue, "", "chk") + '</tr>' +
              '<tr>' + pkCell("plantDia", "实配直径 d", p.plantDia, "mm", [[8, "Φ8"], [10, "Φ10"], [12, "Φ12"], [14, "Φ14"], [16, "Φ16"], [18, "Φ18"], [20, "Φ20"], [22, "Φ22"], [25, "Φ25"], [28, "Φ28"], [32, "Φ32"]]) +
                       pkCell("nPlant", "实配根数 n", p.nPlant, "根", "num", 1, 1, 16) +
                       pkCell("memberRole", "受力类型", p.memberRole, "", [["tension", "受拉构件"], ["comp", "受压构件"]]) + '</tr>' +
              ((p.plantAlgo === "area_red") ? (
                '<tr>' + pkCell("reqDia", "计算需直径", p.reqDia, "mm", [[6, "Φ6"], [8, "Φ8"], [10, "Φ10"], [12, "Φ12"], [14, "Φ14"], [16, "Φ16"], [18, "Φ18"], [20, "Φ20"], [22, "Φ22"], [25, "Φ25"]]) +
                         pkCell("reqNum", "计算需根数", p.reqNum, "根", "num", 1, 1, 20) +
                         '<td colspan="3" class="unit">折减 ηs=As,需/As,实</td></tr>'
              ) : '') +
              ((p.plantAlgo === "through") ? (
                '<tr>' + pkCell("backPlateW", "背锚板边长", p.backPlateW, "mm", "num", 10, 40, 300) +
                         pkCell("backPlateT", "背锚板厚度", p.backPlateT, "mm", "num", 2, 8, 40) +
                         '<td colspan="3" class="unit">背面穿孔塞焊/螺母</td></tr>'
              ) : '') +
              '<tr>' + pkCell("c1Plant", "顺剪边距 c1", p.c1Plant != null ? p.c1Plant : p.cEdge, "mm", "num", 10, 20, 600) +
                       pkCell("cEdge", "垂剪边距 c2", p.cEdge, "mm", "num", 10, 20, 600) +
                       pkCell("sSpace", "间距 s", p.sSpace, "mm", "num", 10, 20, 600) + '</tr>' +
              '<tr>' + pkCell("hMemPlant", "基材厚 h", p.hMemPlant, "mm", "num", 20, 80, 1200) +
                       pkCell("hasStirrup", "边缘约束箍", p.hasStirrup, "", "chk") +
                       pkCell("wetHole", "潮湿孔壁", p.wetHole, "", "chk") + '</tr>' +
              ((p.plantAlgo !== "through") ? (
                '<tr>' + pkCell("highTemp", "长期>60℃", p.highTemp, "", "chk") +
                         pkCell("autoPlantLd", "自动取 ld", p.autoPlantLd !== false, "", "chk") +
                         (p.autoPlantLd === false ? pkCell("ldManual", "手输深度 ld", p.ldManual, "mm", "num", 10, 50, 1200) : ((p.plantAlgo === "force_cap") ? pkCell("crackedPlant", "开裂混凝土", p.crackedPlant, "", "chk") : '<td colspan="3" class="unit">自动10mm模数</td>')) + '</tr>'
              ) : ('<tr>' + pkCell("highTemp", "长期>60℃", p.highTemp, "", "chk") + '<td colspan="6" class="unit">全厚贯通+背面锚板</td></tr>')) +
            '</table>' +
          '</div>'
        ) : (isPost ? (
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>锚栓规格与群锚布置（JGJ 145）</span></div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              '<tr>' + pkCell("anchorType", "锚栓类型", p.anchorType, "", [["chemical", "化学锚栓"], ["undercut", "扩底锚栓"], ["expansion", "膨胀锚栓"]]) +
                       pkCell("anchorGrade", "钢材等级", p.anchorGrade, "", [["5.8", "5.8级"], ["8.8", "8.8级"], ["A4-70", "A4-70"]]) +
                       pkCell("anchorDia", "公称直径", p.anchorDia, "mm", [[10, "M10"], [12, "M12"], [16, "M16"], [20, "M20"], [24, "M24"], [27, "M27"], [30, "M30"]]) + '</tr>' +
              '<tr>' + pkCell("nRowA", "竖向排数", p.nRowA, "排", [[1, "1"], [2, "2"], [3, "3"], [4, "4"]]) +
                       pkCell("nColA", "每排根数", p.nColA, "根", [[1, "1"], [2, "2"], [3, "3"], [4, "4"]]) +
                       pkCell("hef", "有效埋深", p.hef, "mm", "num", 5, 40, 500) + '</tr>' +
              '<tr>' + pkCell("sx", "横向间距 sx", p.sx, "mm", "num", 10, 40, 600) +
                       pkCell("sy", "竖向间距 sy", p.sy, "mm", "num", 10, 40, 600) +
                       pkCell("hMem", "基材厚度 h", p.hMem, "mm", "num", 20, 100, 1200) + '</tr>' +
              '<tr>' + pkCell("c1", "顺剪边距 c1", p.c1, "mm", "num", 10, 30, 800) +
                       pkCell("c2", "垂剪边距 c2", p.c2, "mm", "num", 10, 30, 800) +
                       '<td colspan="3" class="unit"></td></tr>' +
            '</table>' +
          '</div>'
        ) : (
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>锚板与直锚筋布置（GB 50010 §9.7）</span></div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              '<tr>' + pkCell("rebar", "锚筋牌号", p.rebar, "", ["HPB300", "HRB400", "HRB500"]) +
                       pkCell("barDia", "锚筋直径", p.barDia, "mm", [[10, "Φ10"], [12, "Φ12"], [14, "Φ14"], [16, "Φ16"], [18, "Φ18"], [20, "Φ20"], [22, "Φ22"], [25, "Φ25"]]) +
                       pkCell("tp", "锚板厚度 t", p.tp, "mm", "num", 2, 6, 40) + '</tr>' +
              '<tr>' + pkCell("nRows", "锚筋排数", p.nRows, "排", [[2, "2排"], [3, "3排"], [4, "4排"]]) +
                       pkCell("nCols", "每排根数", p.nCols, "根", [[2, "2根"], [3, "3根"], [4, "4根"], [5, "5根"]]) +
                       pkCell("preventBend", "防弯措施αb=1", p.preventBend, "", "chk") + '</tr>' +
              '<tr>' + pkCell("plateW", "锚板宽 W", p.plateW, "mm", "num", 20, 100, 1200) +
                       pkCell("plateH", "锚板高 H", p.plateH, "mm", "num", 20, 100, 1200) +
                       pkCell("edgeC1", "顺剪边距 c1", p.edgeC1 != null ? p.edgeC1 : 140, "mm", "num", 10, 20, 600) + '</tr>' +
              '<tr>' + pkCell("zDist", "外排筋距 z", p.zDist, "mm", "num", 10, 40, 1000) +
                       pkCell("colDist", "同排跨距 b", p.colDist, "mm", "num", 10, 40, 1000) +
                       pkCell("edgeDist", "垂剪边距 c", p.edgeDist, "mm", "num", 10, 20, 600) + '</tr>' +
            '</table>' +
          '</div>'
        )))
      );
    }

    if (type === "corbel") {
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>牛腿几何与荷载参数表</span><span class="tbx-mat-chip">GB 50010 §9.3.10~13</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("corbelType", "牛腿类型", p.corbelType, "", [["crane", "吊车梁 β=0.65"], ["other", "一般 β=0.80"]]) +
                     pkCell("conc", "混凝土", p.conc, "", ["C25", "C30", "C35", "C40", "C45", "C50"]) +
                     pkCell("rebar", "受力钢筋", p.rebar, "", ["HRB400", "HRB500"]) + '</tr>' +
            '<tr>' + pkCell("b", "宽度 b", p.b, "mm", "num", 50, 200, 1200) +
                     pkCell("h", "根部高 h", p.h, "mm", "num", 50, 250, 2000) +
                     pkCell("h1", "外缘高 h1", p.h1, "mm", "num", 25, 150, 1200) + '</tr>' +
            '<tr>' + pkCell("cProj", "外挑长 c", p.cProj, "mm", "num", 20, 150, 1200) +
                     pkCell("colH", "柱截面 hc", p.colH, "mm", "num", 50, 300, 1500) +
                     pkCell("c", "保护层 cov", p.c, "mm", "num", 5, 20, 60) + '</tr>' +
            '<tr>' + pkCell("a0", "标称剪跨 a0", p.a0, "mm", "num", 10, -200, 1000) +
                     pkCell("installDev", "安装偏差 Δ", p.installDev, "mm", "num", 5, 0, 50) +
                     pkCell("bPad", "垫板长 bp", p.bPad, "mm", "num", 20, 100, 800) + '</tr>' +
            '<tr>' + pkCell("aPad", "垫板宽 ap", p.aPad, "mm", "num", 20, 100, 800) +
                     pkCell("Fvk", "竖向标准 Fvk", p.Fvk, "kN", "num", 20, 0, 5000) +
                     pkCell("Fhk", "水平标准 Fhk", p.Fhk, "kN", "num", 10, 0, 1500) + '</tr>' +
            '<tr>' + pkCell("Fv", "竖向设计 Fv", p.Fv, "kN", "num", 20, 0, 7000) +
                     pkCell("Fh", "水平设计 Fh", p.Fh, "kN", "num", 10, 0, 2000) +
                     pkCell("autoBar", "自动配筋", p.autoBar !== false, "", "chk") + '</tr>' +
          '</table>' +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>主筋、斜弯钢筋与水平箍筋构造</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            (p.autoBar === false ? (
              '<tr>' + pkCell("barDia", "主筋直径", p.barDia, "mm", [[12, "Φ12"], [14, "Φ14"], [16, "Φ16"], [18, "Φ18"], [20, "Φ20"], [22, "Φ22"], [25, "Φ25"], [28, "Φ28"]]) +
                       pkCell("barNum", "主筋根数", p.barNum, "根", "num", 1, 4, 16) +
                       '<td colspan="3" class="unit">手选模式</td></tr>'
            ) : '') +
            '<tr>' + pkCell("useBent", "设斜弯钢筋", p.useBent !== false, "", "chk") +
                     pkCell("bentDia", "斜弯直径", p.bentDia, "mm", [[12, "Φ12"], [14, "Φ14"], [16, "Φ16"], [18, "Φ18"], [20, "Φ20"], [22, "Φ22"], [25, "Φ25"]]) +
                     pkCell("bentNum", "斜弯根数", p.bentNum, "根", [[2, "2根"], [3, "3根"], [4, "4根"], [6, "6根"]]) + '</tr>' +
            '<tr>' + pkCell("stirDia", "水平箍直径", p.stirDia, "mm", [[6, "φ6"], [8, "φ8"], [10, "φ10"], [12, "φ12"]]) +
                     pkCell("stirSp", "水平箍间距", p.stirSp, "mm", [[80, "@80"], [100, "@100"], [120, "@120"], [150, "@150"]]) +
                     '<td colspan="3" class="unit">上部2h₀/3</td></tr>' +
          '</table>' +
        '</div>'
      );
    }

    if (type === "steel_base") {
      var isFixedB = p.baseType !== "pinned";
      var isBoxB = p.colSecType === "box";
      var isBootB = isFixedB && (p.baseStyle !== "plate");
      var ancOpts = isFixedB
        ? [["two_side", "双侧对称(外)"], ["four_side", "四周环形"]]
        : (isBoxB
          ? [["two_side", "双侧近壁"], ["four_side", "四周对称"]]
          : [["inner_pin", "翼缘内锚(标准铰)"], ["two_side", "翼缘外双侧"]]);
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head">' +
            '<span>钢柱脚参数表（PKPM/YJK · ' + (isFixedB ? (isBootB ? '靴梁式刚接' : '平板式刚接') : '平板式铰接') + '）</span>' +
            '<span style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
              '<label class="tbx-inline-chk" title="按柱底内力实时自动优选底板L×B×t、锚栓数量/直径与加劲肋"><input type="checkbox" data-k="autoSize"' + (p.autoSize ? ' checked' : '') + '/>自动优选</label>' +
              '<button type="button" class="tbx-tbtn" data-base-opt="1" title="按当前内力一键优选底板尺寸、锚栓数量与加劲肋（若想保持当前每侧根数请先勾选自动优选再调根数）">⚡ 按内力优选</button>' +
              '<span class="tbx-mat-chip">GB 50017 / GB 51022</span>' +
            '</span>' +
          '</div>' +
          (p._optNote ? '<div class="tbx-note-bar" style="padding:3px 6px">' + esc(p._optNote) + '</div>' : '') +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("baseType", "柱脚性质", p.baseType || "fixed", "", [["fixed", "刚接柱脚"], ["pinned", "铰接柱脚"]]) +
                     (isFixedB
                       ? pkCell("baseStyle", "构造型式", p.baseStyle || "boot", "", [["boot", "靴梁式(托座)"], ["plate", "平板式(无靴梁)"]])
                       : '<td class="lbl">构造型式</td><td class="val"><span style="font-size:11px;color:var(--tx-2)">平板式铰接</span></td><td class="unit">无靴梁</td>') +
                     pkCell("colSecType", "柱截面型", p.colSecType || "H", "", [["H", "H型钢柱"], ["box", "矩形钢管柱"]]) + '</tr>' +
            '<tr>' + pkCell("grade", "柱/底板钢", p.grade, "", ["Q235", "Q355", "Q390"]) +
                     pkCell("conc", "基础混凝土", p.conc, "", ["C20", "C25", "C30", "C35", "C40"]) +
                     (isFixedB
                       ? pkCell("calcMethod", "压弯算法", p.calcMethod || "elastic",
                           (!isBootB && !(p.useStiffener === true || p.useStiffener !== false) && p.calcMethod === "plastic") ? "纯板禁!" : "",
                           [["elastic", "比拟弹性法"], ["plastic", isBootB ? "极限平衡法" : "极限法(限密肋)"]])
                       : pkCell("betaL", "局压系数βl", p.betaL != null ? p.betaL : 1.25, "", "num", 0.05, 1.0, 2.0)) + '</tr>' +
            '<tr>' + pkCell("N", "轴力 N(+压)", p.N, "kN", "num", 20, -2000, 6000) +
                     (isFixedB
                       ? pkCell("M", "弯矩 M", p.M, "kN·m", "num", 10, 0, 2000)
                       : '<td class="lbl">弯矩 M</td><td class="val"><span style="font-size:11px;color:var(--tx-2)">0 (铰接)</span></td><td class="unit">kN·m</td>') +
                     pkCell("V", "剪力 V", p.V, "kN", "num", 10, 0, 1500) + '</tr>' +
            '<tr>' + pkCell("Hc", "柱高 Hc", p.Hc, "mm", "num", 20, 150, 1500) +
                     pkCell("Bc", "柱宽 Bc", p.Bc, "mm", "num", 10, 120, 1000) +
                     pkCell("tf", isBoxB ? "钢管壁厚 t" : "翼缘厚 tf", p.tf, "mm", "num", 2, 6, 50) + '</tr>' +
            (isBoxB
              ? (isFixedB ? ('<tr>' + pkCell("betaL", "局压系数βl", p.betaL != null ? p.betaL : 1.25, "", "num", 0.05, 1.0, 2.0) + pkCell("groutT", "灌浆层厚", p.groutT != null ? p.groutT : 50, "mm", "num", 10, 20, 120) + '<td colspan="3" class="unit"></td></tr>') : '')
              : ('<tr>' + pkCell("tw", "腹板厚 tw", p.tw != null ? p.tw : 10, "mm", "num", 1, 5, 40) +
                          (isFixedB ? pkCell("betaL", "局压系数βl", p.betaL != null ? p.betaL : 1.25, "", "num", 0.05, 1.0, 2.0) : '<td colspan="3" class="unit"></td>') +
                          pkCell("groutT", "灌浆层厚", p.groutT != null ? p.groutT : 50, "mm", "num", 10, 20, 120) + '</tr>')) +
            '<tr>' + pkCell("Lbase", "底板长 L", p.Lbase, "mm", "num", 20, 220, 2000) +
                     pkCell("Bbase", "底板宽 B", p.Bbase, "mm", "num", 20, 180, 1500) +
                     pkCell("tBase", "底板厚 t", p.tBase, "mm", "num", 2, 12, 80) + '</tr>' +
            '<tr>' + pkCell("colWeldType", "柱底焊缝", p.colWeldType || (isFixedB ? "butt" : "fillet"), "", [["butt", "翼缘全熔透"], ["fillet", "周边角焊缝"]]) +
                     pkCell("colHf", "柱底焊脚", p.colHf != null ? p.colHf : 8, "mm", "num", 1, 4, 22) +
                     pkCell("milledEnd", "柱底铣平", p.milledEnd !== false, "", "chk") + '</tr>' +
            '<tr>' + pkCell("anchorLayout", "锚栓布置", p.anchorLayout || (isFixedB ? "two_side" : (isBoxB ? "two_side" : "inner_pin")), "", ancOpts) +
                     pkCell("anchorMat", "锚栓材质", p.anchorMat, "", [["Q235", "Q235"], ["Q355", "Q355"], ["5.8", "5.8级"], ["8.8", "8.8级"]]) +
                     pkCell("anchorD", "锚栓直径", p.anchorD, "mm", [[20, "M20"], [24, "M24"], [27, "M27"], [30, "M30"], [36, "M36"], [42, "M42"], [48, "M48"]]) + '</tr>' +
            '<tr>' + pkCell("nAnchorSide", isFixedB || p.anchorLayout !== "inner_pin" ? "每侧根数" : "每排根数", p.nAnchorSide, "根", [[1, "1"], [2, "2"], [3, "3"], [4, "4"]]) +
                     ((!isFixedB && p.anchorLayout === "inner_pin")
                       ? pkCell("washerT", "垫板厚 t垫", p.washerT != null ? p.washerT : 16, "mm", "num", 2, 8, 40)
                       : pkCell("anchorEdge", "锚栓边距", p.anchorEdge, "mm", "num", 5, 35, 160)) +
                     pkCell("muFric", "摩擦系数 μ", p.muFric, "", "num", 0.05, 0.2, 0.6) + '</tr>' +
            (isBootB
              ? ('<tr>' + pkCell("bootH", "靴梁高 h靴", p.bootH != null ? p.bootH : 260, "mm", "num", 20, 140, 700) +
                          pkCell("bootT", "靴梁厚 t靴", p.bootT != null ? p.bootT : 14, "mm", "num", 2, 8, 40) +
                          pkCell("bootHf", "靴梁焊脚", p.bootHf != null ? p.bootHf : 8, "mm", "num", 1, 4, 20) + '</tr>' +
                 '<tr>' + pkCell("bootTopT", "顶板厚 t顶", p.bootTopT != null ? p.bootTopT : 22, "mm", "num", 2, 12, 50) +
                          pkCell("bootBoxS", "夹肋净距s", p.bootBoxS != null ? p.bootBoxS : 120, "mm", "num", 10, 70, 260) +
                          pkCell("stiffT", "夹肋/隔板t", p.stiffT != null ? p.stiffT : 12, "mm", "num", 2, 6, 40) + '</tr>' +
                 '<tr>' + pkCell("stiffHf", "肋焊脚 hf", p.stiffHf != null ? p.stiffHf : 8, "mm", "num", 1, 4, 20) +
                          pkCell("useShearKey", "设抗剪键", p.useShearKey, "", "chk") +
                          '<td colspan="3" class="unit">隔板自动避栓 · 禁栓抗剪</td></tr>')
              : (function () {
                  var hasStiffP = p.useStiffener === true || (isFixedB && p.useStiffener !== false);
                  var isInnerPinP = !isFixedB && p.anchorLayout === "inner_pin";
                  var stiffCntCell = isInnerPinP
                    ? '<td class="lbl">每侧肋数</td><td class="val"><span style="font-size:11px;color:var(--tx-2)">腹板中肋 (1道)</span></td><td class="unit">避内锚</td>'
                    : pkCell("nStiffSide", "每侧肋数", p.nStiffSide || "auto", "", [["auto", "自动配栓"], ["1", "1道/侧"], ["2", "2道/侧"], ["3", "3道/侧"], ["4", "4道/侧"]]);
                  if (!hasStiffP) {
                    return '<tr>' + pkCell("useStiffener", "设竖向肋", false, "", "chk") +
                                    pkCell("washerT", "垫板厚 t垫", p.washerT != null ? p.washerT : 16, "mm", "num", 2, 8, 40) +
                                    '<td colspan="3" class="unit">纯平板构造(无靴梁)</td></tr>' +
                           '<tr><td colspan="6" class="unit">底板无肋，锚栓直接压底板+垫板</td>' +
                                    pkCell("useShearKey", "设抗剪键", p.useShearKey, "", "chk") + '</tr>';
                  }
                  return '<tr>' + pkCell("useStiffener", "设竖向肋", true, "", "chk") +
                                  stiffCntCell +
                                  pkCell("stiffH", "肋高 h肋", p.stiffH != null ? p.stiffH : 220, "mm", "num", 20, 100, 600) + '</tr>' +
                         '<tr>' + pkCell("stiffT", "肋厚 t肋", p.stiffT != null ? p.stiffT : 12, "mm", "num", 2, 6, 40) +
                                  pkCell("stiffHf", "肋焊脚 hf", p.stiffHf != null ? p.stiffHf : 8, "mm", "num", 1, 4, 20) +
                                  pkCell("washerT", "垫板厚 t垫", p.washerT != null ? p.washerT : 16, "mm", "num", 2, 8, 40) + '</tr>' +
                         '<tr>' + pkCell("useShearKey", "设抗剪键", p.useShearKey, "", "chk") +
                                  '<td colspan="6" class="unit">加劲肋随锚栓自动错位避让，校核垫板/扳手净距</td></tr>';
                })()) +
            (p.useShearKey
              ? ('<tr>' + pkCell("keyB", "键受压宽B", p.keyB, "mm", "num", 10, 60, 400) +
                          pkCell("keyH", "键截面高H", p.keyH != null ? p.keyH : 100, "mm", "num", 10, 60, 300) +
                          pkCell("keyD", "键埋深 d", p.keyD, "mm", "num", 10, 40, 250) + '</tr>' +
                 '<tr>' + pkCell("keyTw", "键腹板 tw", p.keyTw, "mm", "num", 2, 6, 30) +
                          pkCell("keyHf", "键焊脚 hf", p.keyHf != null ? p.keyHf : 8, "mm", "num", 1, 4, 20) +
                          '<td colspan="3" class="unit">承压+弯剪+键焊缝</td></tr>')
              : '') +
          '</table>' +
        '</div>'
      );
    }

    if (type === "steel_conn") {
      var isWeld = p.connMode === "weld_group", isEp = p.connMode === "endplate", isBw = p.connMode === "bolt_weld";
      var isBoxE = p.colSecType === "box", isFlushE = p.epType === "flush";
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>钢结构节点参数表（MSteel 规范精算）</span><span class="tbx-mat-chip">GB 50017 / GB 51022</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("connMode", "节点类型", p.connMode, "", [["bolt_weld", "梁柱栓焊刚接节点"], ["bolt_group", "高强螺栓群"], ["weld_group", "偏心角焊缝"], ["endplate", "刚接端板节点"]]) +
                     pkCell("grade", "钢材牌号", p.grade, "", ["Q235", "Q355", "Q390"]) +
                     (isBw ? pkCell("colSecType", "柱截面型", p.colSecType || "box", "", [["box", "箱形钢柱"], ["I", "H型钢柱"]]) : pkCell("N", "轴力 N(+拉)", p.N, "kN", "num", 10, -1000, 3000)) + '</tr>' +
            '<tr>' + pkCell("V", "剪力 V", p.V, "kN", "num", 10, 0, 3000) +
                     pkCell("M", "弯矩 M", p.M, "kN·m", "num", 5, 0, 1500) +
                     (isBw
                       ? pkCell("Mb2", "对侧弯矩Mb2", p.Mb2 != null ? p.Mb2 : 0, "kN·m", "num", 10, 0, 1500)
                       : (!isWeld && !isEp
                         ? pkCell("M_out", "面外弯矩", p.M_out != null ? p.M_out : 0, "kN·m", "num", 2, 0, 500)
                         : (isWeld
                           ? pkCell("ecc", "剪力偏心e", p.ecc != null ? p.ecc : 0, "mm", "num", 10, 0, 500)
                           : pkCell("colSecType", "柱截面型", p.colSecType || "H", "", [["H", "H型钢柱"], ["box", "矩形钢管柱"]])))) + '</tr>' +
            (isBw
              ? ('<tr>' + pkCell("Hc", "柱高 Hc", p.Hc != null ? p.Hc : 400, "mm", "num", 20, 150, 1200) +
                          pkCell("Bc", "柱宽 Bc", p.Bc != null ? p.Bc : 400, "mm", "num", 20, 120, 1200) +
                          pkCell("twc", "柱腹板/壁twc", p.twc != null ? p.twc : 16, "mm", "num", 1, 6, 60) + '</tr>' +
                 '<tr>' + pkCell("tfc", "柱翼缘tfc", p.tfc != null ? p.tfc : 16, "mm", "num", 1, 8, 60) +
                          pkCell("Hb", "梁高 Hb", p.Hb != null ? p.Hb : 500, "mm", "num", 20, 180, 1200) +
                          pkCell("Bb", "梁宽 Bb", p.Bb != null ? p.Bb : 200, "mm", "num", 10, 100, 600) + '</tr>' +
                 '<tr>' + pkCell("twb", "梁腹板twb", p.twb != null ? p.twb : 10, "mm", "num", 1, 5, 40) +
                          pkCell("tfb", "梁翼缘tfb", p.tfb != null ? p.tfb : 16, "mm", "num", 1, 6, 50) +
                          pkCell("seismicId", "抗震等级", p.seismicId || "g4", "", [["none", "非抗震"], ["g4", "四级"], ["g3", "三级"], ["g2", "二级"], ["g1", "一级"]]) + '</tr>' +
                 '<tr>' + pkCell("boltD", "螺栓直径", p.boltD != null ? p.boltD : 20, "mm", [[16, "M16"], [20, "M20"], [22, "M22"], [24, "M24"], [27, "M27"], [30, "M30"]]) +
                          pkCell("boltRows", "螺栓行数", p.boltRows != null ? p.boltRows : 4, "行", [[2, "2"], [3, "3"], [4, "4"], [5, "5"], [6, "6"], [7, "7"], [8, "8"]]) +
                          pkCell("boltCols", "螺栓列数", p.boltCols != null ? p.boltCols : 1, "列", [[1, "单列(1)"], [2, "双列(2)"]]) + '</tr>' +
                 '<tr>' + pkCell("shearTabT", "剪切板厚t", p.shearTabT != null ? p.shearTabT : 12, "mm", "num", 1, 8, 40) +
                          pkCell("weldHf", "角焊缝hf", p.weldHf != null ? p.weldHf : 8, "mm", "num", 1, 6, 20) +
                          pkCell("accessHoleR", "过焊孔R", p.accessHoleR != null ? p.accessHoleR : 30, "mm", "num", 2, 20, 40) + '</tr>' +
                 '<tr>' + pkCell("isDoubleSide", "中柱双侧梁", !!p.isDoubleSide, "", "chk") +
                          '<td colspan="6" class="unit">翼缘一级全熔透对接焊缝 + 腹板高强摩擦螺栓剪切板 + 节点域抗剪</td></tr>')
              : (isWeld
              ? ('<tr>' + pkCell("weldType", "焊缝布置", p.weldType, "", [["double_side", "双侧竖缝"], ["three_side", "三面围焊"], ["four_side", "四面围焊"]]) +
                          pkCell("loadType", "荷载性质", p.loadType || "static", "", [["static", "静载(βf=1.22)"], ["dynamic", "动载(βf=1.0)"]]) +
                          pkCell("hf", "焊脚 hf", p.hf, "mm", "num", 1, 4, 24) + '</tr>' +
                 '<tr>' + pkCell("Lw", "竖缝长 Lw", p.Lw, "mm", "num", 20, 60, 1000) +
                          pkCell("Bw", "间距/横缝", p.Bw, "mm", "num", 10, 40, 800) +
                          pkCell("tMinPlate", "较薄板tmin", p.tMinPlate != null ? p.tMinPlate : 10, "mm", "num", 1, 4, 40) + '</tr>' +
                 '<tr>' + pkCell("tMaxPlate", "较厚板tmax", p.tMaxPlate != null ? p.tMaxPlate : 16, "mm", "num", 2, 6, 80) +
                          '<td colspan="6" class="unit">自动校核 hf ∈ [1.5√tmax, 1.2tmin]</td></tr>')
              : (isEp
                ? ('<tr>' + pkCell("epType", "端板型式", p.epType || "extended", "", [["extended", "外伸端板"], ["flush", "平齐端板"]]) +
                            pkCell("useEpRib", "端板加劲肋", !isFlushE && p.useEpRib !== false, "", "chk") +
                            pkCell("useColStiff", isBoxE ? "设内隔板" : "柱水平肋", p.useColStiff !== false, "", "chk") + '</tr>' +
                   '<tr>' + pkCell("epH", "端板高 H", p.epH, "mm", "num", 20, 250, 1200) +
                            pkCell("epB", "端板宽 B", p.epB, "mm", "num", 10, 120, 600) +
                            pkCell("epT", "端板厚 t", p.epT, "mm", "num", 2, 12, 50) + '</tr>' +
                   '<tr>' + pkCell("beamH", "梁高 Hb", p.beamH, "mm", "num", 20, 200, 1200) +
                            pkCell("beamB", "梁宽 Bb", p.beamB != null ? p.beamB : 180, "mm", "num", 10, 100, 500) +
                            pkCell("beamTf", "梁翼缘 tf", p.beamTf, "mm", "num", 2, 6, 40) + '</tr>' +
                   '<tr>' + pkCell("beamTw", "梁腹板 tw", p.beamTw != null ? p.beamTw : 8, "mm", "num", 1, 5, 30) +
                            pkCell("colHc", "柱高 Hc", p.colHc != null ? p.colHc : 360, "mm", "num", 20, 180, 1000) +
                            pkCell("colTw", isBoxE ? "钢管壁厚t" : "柱腹板tw", p.colTw, "mm", "num", 1, 5, 40) + '</tr>' +
                   '<tr>' + pkCell("colStiffT", isBoxE ? "隔板厚" : "柱肋厚", p.colStiffT != null ? p.colStiffT : 12, "mm", "num", 2, 6, 40) +
                            pkCell("epBoltGrade", "螺栓等级", p.epBoltGrade, "", ["10.9S", "8.8S"]) +
                            pkCell("epBoltD", "螺栓直径", p.epBoltD, "mm", [[16, "M16"], [20, "M20"], [22, "M22"], [24, "M24"], [27, "M27"], [30, "M30"]]) + '</tr>' +
                   '<tr>' + pkCell("nBoltRows", "螺栓排数", p.nBoltRows != null ? p.nBoltRows : 4, "排", [[4, "4排(8颗)"], [6, "6排(12颗)"]]) +
                            pkCell("epBoltDist", "翼缘栓距ef", p.epBoltDist, "mm", "num", 5, 30, 120) +
                            pkCell("epBoltSp", "横向栓距sb", p.epBoltSp != null ? p.epBoltSp : 110, "mm", "num", 10, 70, 300) + '</tr>' +
                   '<tr>' + pkCell("hfFlange", "翼缘焊脚", p.hfFlange != null ? p.hfFlange : 10, "mm", "num", 1, 4, 24) +
                            (isBoxE ? '<td colspan="6" class="unit">箱柱按双壁节点域(2tw)及内隔板校核</td>' : (pkCell("colTf", "柱翼缘tf", p.colTf != null ? p.colTf : 14, "mm", "num", 2, 8, 50) + '<td colspan="3" class="unit"></td>')) + '</tr>')
                : ('<tr>' + pkCell("boltType", "受力类型", p.boltType, "", [["friction", "摩擦型"], ["bearing", "承压型"]]) +
                            pkCell("boltGrade", "螺栓等级", p.boltGrade, "", ["10.9S", "8.8S"]) +
                            pkCell("boltD", "螺栓直径", p.boltD, "mm", [[16, "M16"], [20, "M20"], [22, "M22"], [24, "M24"], [27, "M27"], [30, "M30"]]) + '</tr>' +
                   '<tr>' + pkCell("nRows", "行数", p.nRows, "行", [[1, "1"], [2, "2"], [3, "3"], [4, "4"], [5, "5"], [6, "6"]]) +
                            pkCell("nCols", "列数", p.nCols, "列", [[1, "1"], [2, "2"], [3, "3"], [4, "4"]]) +
                            pkCell("nFricSurf", "传力面", p.nFricSurf, "面", [[1, "单剪(1)"], [2, "双剪(2)"]]) + '</tr>' +
                   '<tr>' + pkCell("spX", "列距 sx", p.spX, "mm", "num", 5, 45, 250) +
                            pkCell("spY", "行距 sy", p.spY, "mm", "num", 5, 45, 250) +
                            pkCell("tPlate", "连接板Σt", p.tPlate != null ? p.tPlate : 16, "mm", "num", 2, 6, 80) + '</tr>' +
                   '<tr>' + pkCell("eEnd", "顺力端距e1", p.eEnd != null ? p.eEnd : 50, "mm", "num", 5, 25, 160) +
                            pkCell("eEdge", "垂力边距e2", p.eEdge != null ? p.eEdge : 40, "mm", "num", 5, 20, 140) +
                            pkCell("muSlip", "抗滑移 μ", p.muSlip, "", "num", 0.05, 0.25, 0.55) + '</tr>')))) +
          '</table>' +
        '</div>'
      );
    }

    if (type === "pile_cap") {
      var PC = getPileCapEngine();
      if (!PC) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 pile_cap_toolbox.js</span></div></div>'; }
      var pcSoilHtml = "";
      if (p.useSoilEst) {
        var pls = Array.isArray(p.soilLayers) ? p.soilLayers : PC.defaultPileSoilLayers();
        pcSoilHtml =
          '<div class="tbx-in-tbl-wrap"><table class="tbx-in-tbl"><thead><tr>' +
            '<th>#</th><th>土层</th><th>厚h(m)</th><th>qsik(kPa)</th><th>qpk(kPa)</th><th>抗拔λ</th><th></th>' +
          '</tr></thead><tbody>' +
          pls.map(function (ly, i) {
            return '<tr><td class="tbx-idx">' + (i + 1) + '</td>' +
              '<td><input class="txt-l" type="text" data-pcsoil-i="' + i + '" data-pcsoil-k="name" value="' + esc(ly.name || "") + '"/></td>' +
              '<td><input type="number" step="0.5" min="0.2" max="40" data-pcsoil-i="' + i + '" data-pcsoil-k="h" value="' + esc(ly.h) + '"/></td>' +
              '<td><input type="number" step="2" min="0" max="200" data-pcsoil-i="' + i + '" data-pcsoil-k="qsik" value="' + esc(ly.qsik) + '"/></td>' +
              '<td><input type="number" step="100" min="0" max="10000" data-pcsoil-i="' + i + '" data-pcsoil-k="qpk" value="' + esc(ly.qpk) + '"/></td>' +
              '<td><input type="number" step="0.05" min="0.4" max="0.85" data-pcsoil-i="' + i + '" data-pcsoil-k="lamU" value="' + esc(ly.lamU) + '"/></td>' +
              '<td><button type="button" class="tbx-row-del" data-pcsoil-del="' + i + '">×</button></td></tr>';
          }).join("") +
          '</tbody></table></div>' +
          '<div class="tbx-tbl-toolbar"><div><button type="button" class="tbx-tbtn" data-pcsoil-add="1">+ 添加土层</button> ' +
          '<button type="button" class="tbx-tbtn" data-pcsoil-reset="1">恢复默认土层</button></div></div>';
      }
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>桩基承台参数表（含单桩承载力估算）</span><span class="tbx-mat-chip">JGJ 94-2008</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("pileCount", "承台桩数", p.pileCount, "桩", [[1, "单桩承台"], [2, "双桩承台"], [3, "三桩等边"], [4, "四桩矩形"]]) +
                     pkCell("conc", "混凝土", p.conc, "", ["C25", "C30", "C35", "C40", "C45"]) +
                     pkCell("rebar", "底筋牌号", p.rebar, "", ["HRB400", "HRB500"]) + '</tr>' +
            '<tr>' + pkCell("dp", "桩径 d", p.dp, "mm", "num", 50, 300, 1600) +
                     pkCell("Hcap", "承台高 H", p.Hcap, "mm", "num", 50, 400, 3000) +
                     pkCell("edgeP", "桩心边距", p.edgeP, "mm", "num", 50, 250, 1200) + '</tr>' +
            '<tr>' + pkCell("spX", "X桩距", p.spX, "mm", "num", 100, 800, 5000) +
                     pkCell("spY", "Y桩距", p.spY, "mm", "num", 100, 800, 5000) +
                     pkCell("cBot", "底部保护层", p.cBot, "mm", "num", 10, 70, 200) + '</tr>' +
            '<tr>' + pkCell("bc", "柱宽 bc", p.bc, "mm", "num", 50, 250, 1600) +
                     pkCell("hc", "柱高 hc", p.hc, "mm", "num", 50, 250, 1600) +
                     pkCell("autoBar", "自动配筋", p.autoBar, "", "chk") + '</tr>' +
            '<tr>' + pkCell("Nk", "标准轴力 Nk", p.Nk, "kN", "num", 100, -5000, 30000) +
                     pkCell("Mxk", "标准 Mxk", p.Mxk, "kN·m", "num", 20, -5000, 5000) +
                     pkCell("Myk", "标准 Myk", p.Myk, "kN·m", "num", 20, -5000, 5000) + '</tr>' +
            '<tr>' + pkCell("useSoilEst", "土表估单桩", p.useSoilEst, "", "chk") +
                     (p.useSoilEst ? pkCell("pileL", "有效桩长 L", p.pileL, "m", "num", 1, 3, 60) : pkCell("RaManual", "抗压 Ra", p.RaManual, "kN", "num", 50, 50, 10000)) +
                     (p.useSoilEst ? pkCell("gammaComb", "组合系数", p.gammaComb, "", "num", 0.05, 1.0, 1.6) : pkCell("RtaManual", "抗拔 Rta", p.RtaManual, "kN", "num", 20, 0, 5000)) + '</tr>' +
          '</table>' +
          pcSoilHtml +
        '</div>'
      );
    }

    if (type === "retro_cfrp") {
      var cm = p.cfrpMode || "beam_flex";
      var concOptsR = ["C15", "C20", "C25", "C30", "C35", "C40", "C45", "C50"];
      var cfrpOpts = [["cloth_300", "高强I级300g布"], ["cloth_200", "高强I级200g布"], ["cloth_II", "高强II级300g布"], ["plate_12", "I级1.2mm碳板"], ["plate_14", "I级1.4mm碳板"]];
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>粘贴碳纤维复合材加固参数表（PKPM/YJK 二次受力）</span><span class="tbx-mat-chip">GB 50367 第10章</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("cfrpMode", "加固部位", cm, "", [["beam_flex", "梁/板受弯"], ["beam_shear", "梁斜截面受剪"], ["col_confine", "柱环向约束抗剪"]]) +
                     pkCell("conc", "原混凝土", p.conc, "", concOptsR) +
                     pkCell("cfrpType", "碳纤品种", p.cfrpType, "", cfrpOpts) + '</tr>' +
            '<tr>' + pkCell("glueGrade", "结构胶级", p.glueGrade || "A", "", [["A", "A级胶(承重)"], ["B", "B级胶"]]) +
                     pkCell("tempC", "环境温度", p.tempC != null ? p.tempC : 45, "℃", "num", 5, 10, 90) +
                     pkCell("rebar", "原纵筋", p.rebar, "", ["HPB300", "HRB335", "HRB400", "HRB500"]) + '</tr>' +
            (cm === "beam_flex"
              ? ('<tr>' + pkCell("b", "原梁宽 b", p.b, "mm", "num", 25, 120, 1500) +
                          pkCell("h", "原梁高 h", p.h, "mm", "num", 25, 100, 1800) +
                          pkCell("as", "拉筋合力as", p.as, "mm", "num", 5, 20, 120) + '</tr>' +
                 '<tr>' + pkCell("As0", "原拉筋As0", p.As0, "mm²", "num", 50, 50, 12000) +
                          pkCell("As0p", "原压筋As0\'", p.As0p, "mm²", "num", 50, 0, 8000) +
                          pkCell("M0k", "初始M0k", p.M0k, "kN·m", "num", 10, 0, 2000) + '</tr>' +
                 '<tr>' + pkCell("M", "目标弯矩M", p.M, "kN·m", "num", 10, 5, 4000) +
                          pkCell("nf", "粘贴层数", p.nf, "层", [[1, "1层"], [2, "2层"], [3, "3层"], [4, "4层"]]) +
                          pkCell("bf", "粘贴宽bf", p.bf, "mm", "num", 20, 50, 1200) + '</tr>')
              : (cm === "beam_shear"
                ? ('<tr>' + pkCell("b", "原梁宽 b", p.b, "mm", "num", 25, 120, 1200) +
                            pkCell("h", "原梁高 h", p.h, "mm", "num", 25, 180, 1800) +
                            pkCell("V", "目标剪力V", p.V, "kN", "num", 10, 10, 2500) + '</tr>' +
                   '<tr>' + pkCell("stirDia", "原箍直径", p.stirDia, "mm", [[6, "φ6"], [8, "φ8"], [10, "φ10"], [12, "φ12"]]) +
                            pkCell("stirLegs", "原箍肢数", p.stirLegs, "肢", [[2, "2肢"], [4, "4肢"], [6, "6肢"]]) +
                            pkCell("stirSp", "原箍间距", p.stirSp, "mm", "num", 20, 80, 350) + '</tr>' +
                   '<tr>' + pkCell("wrapType", "粘贴方式", p.wrapType, "", [["closed", "封闭全包"], ["u_anchor", "U形箍+压条"], ["u_plain", "普通U形箍"]]) +
                            pkCell("nf", "粘贴层数", p.nf, "层", [[1, "1层"], [2, "2层"], [3, "3层"], [4, "4层"]]) +
                            pkCell("wf", "条带宽wf", p.wf, "mm", "num", 10, 40, 300) + '</tr>' +
                   '<tr>' + pkCell("sf", "条带距sf", p.sf, "mm", "num", 10, 60, 400) +
                            pkCell("isConcLoad", "集中荷载", !!p.isConcLoad, "", "chk") +
                            pkCell("lambda", "剪跨比λ", p.lambda, "", "num", 0.2, 1.5, 3.0) + '</tr>')
                : ('<tr>' + pkCell("colB", "柱宽 b", p.colB, "mm", "num", 50, 250, 1500) +
                            pkCell("colH", "柱高 h", p.colH, "mm", "num", 50, 250, 1500) +
                            pkCell("rc", "柱倒角rc", p.rc, "mm", "num", 5, 10, 60) + '</tr>' +
                   '<tr>' + pkCell("N", "轴力 N", p.N, "kN", "num", 50, 50, 20000) +
                            pkCell("V", "剪力 V", p.V, "kN", "num", 20, 0, 3000) +
                            pkCell("nfCol", "环包层数", p.nfCol, "层", [[1, "1层"], [2, "2层"], [3, "3层"], [4, "4层"], [5, "5层"], [6, "6层"]]) + '</tr>' +
                   '<tr>' + pkCell("wfCol", "条带宽wf", p.wfCol, "mm", "num", 20, 80, 400) +
                            pkCell("sfCol", "条带距sf", p.sfCol, "mm", "num", 20, 80, 400) +
                            pkCell("stirSp", "原箍间距", p.stirSp, "mm", "num", 20, 80, 350) + '</tr>'))) +
          '</table>' +
        '</div>'
      );
    }

    if (type === "retro_steelplate") {
      var sm = p.spMode || "beam_flex";
      var concOptsS = ["C15", "C20", "C25", "C30", "C35", "C40", "C45", "C50"];
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>粘贴钢板加固参数表（受弯 / U形箍受剪 · 碳布横向对比）</span><span class="tbx-mat-chip">GB 50367 第9章</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("spMode", "加固类型", sm, "", [["beam_flex", "梁/板粘钢受弯"], ["beam_shear", "梁粘钢U形箍受剪"]]) +
                     pkCell("conc", "原混凝土", p.conc, "", concOptsS) +
                     pkCell("plateGrade", "钢板牌号", p.plateGrade || "Q235", "", ["Q235", "Q355"]) + '</tr>' +
            '<tr>' + pkCell("rebar", "原纵筋", p.rebar, "", ["HPB300", "HRB335", "HRB400", "HRB500"]) +
                     pkCell("glueGrade", "结构胶级", p.glueGrade || "A", "", [["A", "A级胶(承重)"], ["B", "B级胶"]]) +
                     pkCell("tempC", "环境温度", p.tempC != null ? p.tempC : 45, "℃", "num", 5, 10, 90) + '</tr>' +
            (sm === "beam_flex"
              ? ('<tr>' + pkCell("b", "原梁宽 b", p.b, "mm", "num", 25, 120, 1500) +
                          pkCell("h", "原梁高 h", p.h, "mm", "num", 25, 100, 1800) +
                          pkCell("as", "拉筋合力as", p.as, "mm", "num", 5, 20, 120) + '</tr>' +
                 '<tr>' + pkCell("As0", "原拉筋As0", p.As0, "mm²", "num", 50, 50, 12000) +
                          pkCell("As0p", "原压筋As0\'", p.As0p, "mm²", "num", 50, 0, 8000) +
                          pkCell("M0k", "初始M0k", p.M0k, "kN·m", "num", 10, 0, 2000) + '</tr>' +
                 '<tr>' + pkCell("M", "目标弯矩M", p.M, "kN·m", "num", 10, 5, 4000) +
                          pkCell("bondMethod", "涂胶工艺", p.bondMethod || "manual", "", [["manual", "人工涂胶(≤5mm)"], ["inject", "压力注胶(≤10mm)"]]) +
                          pkCell("bsp", "钢板宽bsp", p.bsp, "mm", "num", 20, 50, 1200) + '</tr>' +
                 '<tr>' + pkCell("tsp", "钢板厚tsp", p.tsp, "mm", "num", 1, 2, 12) +
                          '<td colspan="6" class="unit">自动验算二次受力 ψsp、端锚长度 la 与等效碳布对比</td></tr>')
              : ('<tr>' + pkCell("b", "原梁宽 b", p.b, "mm", "num", 25, 120, 1200) +
                          pkCell("h", "原梁高 h", p.h, "mm", "num", 25, 180, 1800) +
                          pkCell("V", "目标剪力V", p.V, "kN", "num", 10, 10, 2500) + '</tr>' +
                 '<tr>' + pkCell("stirDia", "原箍直径", p.stirDia, "mm", [[6, "φ6"], [8, "φ8"], [10, "φ10"], [12, "φ12"]]) +
                          pkCell("stirLegs", "原箍肢数", p.stirLegs, "肢", [[2, "2肢"], [4, "4肢"], [6, "6肢"]]) +
                          pkCell("stirSp", "原箍间距", p.stirSp, "mm", "num", 20, 80, 350) + '</tr>' +
                 '<tr>' + pkCell("wrapType", "箍板型式", p.wrapType || "u_anchor", "", [["u_anchor", "U形箍+顶压条"], ["closed", "封闭钢箍"]]) +
                          pkCell("wsp", "箍板宽wsp", p.wsp, "mm", "num", 10, 40, 200) +
                          pkCell("tspV", "箍板厚tsp", p.tspV, "mm", "num", 1, 2, 8) + '</tr>' +
                 '<tr>' + pkCell("ssp", "箍板距ssp", p.ssp, "mm", "num", 10, 60, 350) +
                          pkCell("isConcLoad", "集中荷载", !!p.isConcLoad, "", "chk") +
                          pkCell("lambda", "剪跨比λ", p.lambda, "", "num", 0.2, 1.5, 3.0) + '</tr>')) +
          '</table>' +
        '</div>'
      );
    }

    if (type === "retro_enlarge") {
      var em = p.enlMode || "col";
      var concOptsE = ["C15", "C20", "C25", "C30", "C35", "C40", "C45", "C50"];
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>增大截面加固参数表（柱 / 梁 / 板叠合 · αcs=0.80, αs=0.90）</span><span class="tbx-mat-chip">GB 50367 第5章</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("enlMode", "加固构件", em, "", [["col", "柱增大截面"], ["beam", "梁增大截面"], ["slab", "楼板叠合层"]]) +
                     pkCell("conc0", "原混凝土", p.conc0, "", concOptsE) +
                     pkCell("conc1", "新增混凝土", p.conc1, "", concOptsE) + '</tr>' +
            '<tr>' + pkCell("rebar0", "原纵筋", p.rebar0, "", ["HPB300", "HRB335", "HRB400", "HRB500"]) +
                     pkCell("rebar1", "新增纵筋", p.rebar1, "", ["HRB335", "HRB400", "HRB500"]) +
                     pkCell("stirGrade", "新增箍筋", p.stirGrade, "", ["HPB300", "HRB400"]) + '</tr>' +
            (em === "col"
              ? ('<tr>' + pkCell("colWrap", "包裹形式", p.colWrap || "four_side", "", [["four_side", "四面外包"], ["two_side", "受弯两侧加大"], ["one_side", "单侧加大"]]) +
                          pkCell("b0", "原柱宽b0", p.b0, "mm", "num", 50, 250, 1500) +
                          pkCell("h0", "原柱高h0", p.h0, "mm", "num", 50, 250, 1500) + '</tr>' +
                 '<tr>' + pkCell("tAddH", "新增厚tH", p.tAddH, "mm", "num", 10, 40, 250) +
                          pkCell("tAddB", "新增厚tB", p.tAddB, "mm", "num", 10, 40, 250) +
                          pkCell("l0", "计算长l0", p.l0, "m", "num", 0.2, 2.0, 12.0) + '</tr>' +
                 '<tr>' + pkCell("As0Side", "原单侧As0", p.As0Side, "mm²", "num", 50, 100, 10000) +
                          pkCell("As1Side", "新单侧As1", p.As1Side, "mm²", "num", 50, 100, 12000) +
                          pkCell("stirDia1", "新箍直径", p.stirDia1, "mm", [[8, "φ8"], [10, "φ10"], [12, "φ12"]]) + '</tr>' +
                 '<tr>' + pkCell("colN", "设计轴力N", p.colN, "kN", "num", 100, 50, 25000) +
                          pkCell("colM", "设计弯矩M", p.colM, "kN·m", "num", 20, 0, 5000) +
                          pkCell("colV", "设计剪力V", p.colV, "kN", "num", 20, 0, 3000) + '</tr>' +
                 '<tr>' + pkCell("stirSp1", "新箍间距", p.stirSp1, "mm", "num", 20, 80, 300) +
                          '<td colspan="6" class="unit">自动比较原柱 vs 加固后轴压比与组合偏压</td></tr>')
              : (em === "beam"
                ? ('<tr>' + pkCell("beamWrap", "加大形式", p.beamWrap || "bottom", "", [["bottom", "梁底加高"], ["top", "梁顶叠合"], ["three_side", "三面外包"]]) +
                            pkCell("bmB0", "原梁宽b0", p.bmB0, "mm", "num", 25, 150, 1200) +
                            pkCell("bmH0", "原梁高h0", p.bmH0, "mm", "num", 25, 250, 1500) + '</tr>' +
                   '<tr>' + pkCell("bmDh", "新增高dh", p.bmDh, "mm", "num", 10, 40, 350) +
                            pkCell("bmDb", "侧宽db", p.bmDb, "mm", "num", 10, 40, 200) +
                            pkCell("bmAs0", "原拉筋As0", p.bmAs0, "mm²", "num", 50, 100, 12000) + '</tr>' +
                   '<tr>' + pkCell("bmAs0p", "原压筋As0\'", p.bmAs0p, "mm²", "num", 50, 0, 8000) +
                            pkCell("bmAs1", "新增筋As1", p.bmAs1, "mm²", "num", 50, 100, 12000) +
                            pkCell("bmM", "目标弯矩M", p.bmM, "kN·m", "num", 20, 10, 5000) + '</tr>' +
                   '<tr>' + pkCell("bmV", "目标剪力V", p.bmV, "kN", "num", 20, 10, 3000) +
                            pkCell("bmStirDia1", "新U箍直径", p.bmStirDia1, "mm", [[8, "φ8"], [10, "φ10"], [12, "φ12"]]) +
                            pkCell("bmStirSp1", "新U箍间距", p.bmStirSp1, "mm", "num", 20, 80, 300) + '</tr>')
                : ('<tr>' + pkCell("slabSide", "叠合位置", p.slabSide || "top", "", [["top", "板顶叠合层"], ["bottom", "板底喷射层"]]) +
                            pkCell("slabH0", "原板厚h0", p.slabH0, "mm", "num", 10, 80, 300) +
                            pkCell("slabDh", "叠合厚dh", p.slabDh, "mm", "num", 10, 30, 150) + '</tr>' +
                   '<tr>' + pkCell("slabAs0", "原板筋As0", p.slabAs0, "mm²/m", "num", 20, 100, 3000) +
                            pkCell("slabAs1", "新增筋As1", p.slabAs1, "mm²/m", "num", 20, 80, 3000) +
                            pkCell("slabM", "目标弯矩M", p.slabM, "kN·m/m", "num", 2, 1, 300) + '</tr>' +
                   '<tr>' + pkCell("slabV", "目标剪力V", p.slabV, "kN/m", "num", 5, 1, 300) +
                            '<td colspan="6" class="unit">按 b=1000mm 单位板带验算抗弯与结合面抗剪</td></tr>'))) +
          '</table>' +
        '</div>'
      );
    }

    if (type === "retro_encase") {
      var km = p.encMode || "col";
      var angOpts = [["L63x6", "L63×6"], ["L75x5", "L75×5"], ["L75x6", "L75×6"], ["L75x8", "L75×8"], ["L80x6", "L80×6"], ["L80x8", "L80×8"], ["L90x7", "L90×7"], ["L90x8", "L90×8"], ["L100x8", "L100×8"], ["L100x10", "L100×10"], ["L110x8", "L110×8"], ["L125x10", "L125×10"], ["L140x10", "L140×10"]];
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>外粘型钢（湿式外包钢）加固参数表（角钢 + 缀板）</span><span class="tbx-mat-chip">GB 50367 第8章</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("encMode", "加固构件", km, "", [["col", "柱四角外包角钢"], ["beam", "梁外包角钢+U缀板"]]) +
                     pkCell("bondType", "粘结工艺", p.bondType || "wet", "", [["wet", "湿式灌胶(αa=0.90)"], ["dry", "干式外包(αa=0.75)"]]) +
                     pkCell("steelGrade", "型钢牌号", p.steelGrade || "Q235", "", ["Q235", "Q355"]) + '</tr>' +
            '<tr>' + pkCell("conc", "原混凝土", p.conc, "", ["C15", "C20", "C25", "C30", "C35", "C40"]) +
                     pkCell("rebar", "原纵筋", p.rebar, "", ["HPB300", "HRB335", "HRB400", "HRB500"]) +
                     pkCell("stirGrade", "原箍筋", p.stirGrade, "", ["HPB300", "HRB400"]) + '</tr>' +
            (km === "col"
              ? ('<tr>' + pkCell("b", "原柱宽 b", p.b, "mm", "num", 50, 250, 1500) +
                          pkCell("h", "原柱高 h", p.h, "mm", "num", 50, 250, 1500) +
                          pkCell("l0", "计算长l0", p.l0, "m", "num", 0.2, 2.0, 12.0) + '</tr>' +
                 '<tr>' + pkCell("As0Side", "原单侧As0", p.As0Side, "mm²", "num", 50, 100, 10000) +
                          pkCell("N", "设计轴力N", p.N, "kN", "num", 100, 50, 25000) +
                          pkCell("M", "设计弯矩M", p.M, "kN·m", "num", 20, 0, 5000) + '</tr>' +
                 '<tr>' + pkCell("V", "设计剪力V", p.V, "kN", "num", 20, 0, 3000) +
                          pkCell("angleSpec", "四角角钢", p.angleSpec || "L90x8", "", angOpts) +
                          pkCell("bBatten", "缀板宽 b", p.bBatten, "mm", "num", 10, 30, 160) + '</tr>' +
                 '<tr>' + pkCell("tBatten", "缀板厚 t", p.tBatten, "mm", "num", 1, 3, 20) +
                          pkCell("sBatten", "缀板距 s", p.sBatten, "mm", "num", 20, 100, 600) +
                          pkCell("stirSp", "原箍间距", p.stirSp, "mm", "num", 20, 80, 350) + '</tr>')
              : ('<tr>' + pkCell("bmB", "原梁宽 b", p.bmB, "mm", "num", 25, 150, 1200) +
                          pkCell("bmH", "原梁高 h", p.bmH, "mm", "num", 25, 250, 1500) +
                          pkCell("bmAs0", "原拉筋As0", p.bmAs0, "mm²", "num", 50, 100, 12000) + '</tr>' +
                 '<tr>' + pkCell("bmAs0p", "原压筋As0\'", p.bmAs0p, "mm²", "num", 50, 0, 8000) +
                          pkCell("bmM0k", "初始M0k", p.bmM0k, "kN·m", "num", 10, 0, 2000) +
                          pkCell("bmM", "目标弯矩M", p.bmM, "kN·m", "num", 20, 10, 5000) + '</tr>' +
                 '<tr>' + pkCell("bmV", "目标剪力V", p.bmV, "kN", "num", 20, 10, 3000) +
                          pkCell("bmAngleSpec", "底双角钢", p.bmAngleSpec || "L75x6", "", angOpts) +
                          pkCell("bBatten", "U缀板宽", p.bBatten, "mm", "num", 10, 30, 140) + '</tr>' +
                 '<tr>' + pkCell("tBatten", "U缀板厚", p.tBatten, "mm", "num", 1, 4, 16) +
                          pkCell("sBatten", "U缀板距", p.sBatten, "mm", "num", 20, 100, 400) +
                          '<td colspan="3" class="unit">含二次受力滞后与U缀板抗剪</td></tr>')) +
          '</table>' +
        '</div>'
      );
    }

    if (type === "retaining") {
      var RW = getRetainingWallEngine();
      if (!RW) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 retaining_wall_toolbox.js 模块</span></div></div>'; }
      var isBsm = p.wallMode === "basement";
      var isPool = p.wallMode === "pool";
      var isRet = p.wallMode === "retaining";
      var isGrav = isRet && p.retType === "gravity";
      var is2St = isBsm && (p.nStories === 2 || Number(p.nStories) === 2);

      var modeChip = isBsm ? "理正 / PKPM / YJK" : (isPool ? "GB 50069-2002 / 理正" : "GB 50007 / GB 50330");
      var topBcOpts = isBsm ? [["pin", "铰接"], ["fixed", "嵌固"], ["free", "自由(悬臂)"]] : [["free", "自由(敞口)"], ["pin", "铰接(顶盖)"], ["fixed", "嵌固(厚盖)"]];
      var botBcOpts = [["fixed", "嵌固"], ["pin", "铰接"]];

      var soilTblHtml = "";
      if ((isBsm || (isPool && p.poolBuried)) && p.useMultiSoil) {
        var rwLayers = Array.isArray(p.soilLayers) ? p.soilLayers : RW.defaultSoilLayers();
        var sRows = rwLayers.map(function (ly, i) {
          return '<tr>' +
            '<td class="tbx-idx">' + (i + 1) + '</td>' +
            '<td><input class="txt-l" type="text" data-rwsoil-i="' + i + '" data-rwsoil-k="name" value="' + esc(ly.name || "") + '"/></td>' +
            '<td><input type="number" step="0.2" min="0.2" max="30" data-rwsoil-i="' + i + '" data-rwsoil-k="h" value="' + esc(ly.h) + '"/></td>' +
            '<td><input type="number" step="0.5" min="12" max="26" data-rwsoil-i="' + i + '" data-rwsoil-k="gamma" value="' + esc(ly.gamma) + '"/></td>' +
            '<td><input type="number" step="0.5" min="14" max="27" data-rwsoil-i="' + i + '" data-rwsoil-k="gammaSat" value="' + esc(ly.gammaSat) + '"/></td>' +
            '<td><input type="number" step="1" min="5" max="55" data-rwsoil-i="' + i + '" data-rwsoil-k="phi" value="' + esc(ly.phi) + '"/></td>' +
            '<td><input type="number" step="1" min="0" max="80" data-rwsoil-i="' + i + '" data-rwsoil-k="c" value="' + esc(ly.c) + '"/></td>' +
            '<td><input type="number" step="0.02" min="0.1" max="1" data-rwsoil-i="' + i + '" data-rwsoil-k="K" value="' + esc(ly.K) + '"/></td>' +
            '<td><button type="button" class="tbx-row-del" data-rwsoil-del="' + i + '" title="删除土层">×</button></td>' +
          '</tr>';
        }).join("");
        soilTblHtml =
          '<div class="tbx-in-tbl-wrap"><table class="tbx-in-tbl"><thead><tr>' +
            '<th>#</th><th>土层名称</th><th>厚h(m)</th><th>γ</th><th>γsat</th><th>φ(°)</th><th>c(kPa)</th><th>K(自填)</th><th></th>' +
          '</tr></thead><tbody>' + sRows + '</tbody></table></div>' +
          '<div class="tbx-tbl-toolbar">' +
            '<div><button type="button" class="tbx-tbtn" data-rwsoil-add="1">+ 添加土层</button> ' +
            '<button type="button" class="tbx-tbtn" data-rwsoil-reset="1">恢复默认土层</button></div>' +
            '<span class="tbx-note-bar" style="padding:0">勾选「自定义」土压力时采用表内 K 列</span>' +
          '</div>';
      }

      var geomCard = "";
      if (isBsm) {
        geomCard =
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>挡土墙参数表（地下室挡墙 · 1层 / 2层）</span><span class="tbx-mat-chip">' + modeChip + '</span></div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              '<tr>' + pkCell("wallMode", "构件类型", p.wallMode, "", [["basement", "地下室挡墙"], ["pool", "水池池壁"], ["retaining", "普通挡土墙"]]) +
                       pkCell("nStories", "地下层数", p.nStories, "层", [[1, "1层地下室"], [2, "2层地下室"]]) +
                       pkCell("waterGrade", "抗渗等级", p.waterGrade, "", ["P6", "P8", "P10", "P12"]) + '</tr>' +
              '<tr>' + pkCell("H1", "1层净高 H1", p.H1, "m", "num", 0.1, 2.0, 9.0) +
                       pkCell("t1", "1层墙厚 t1", p.t1, "mm", "num", 25, 200, 1200) +
                       pkCell("topBC", "顶板支承", p.topBC, "", topBcOpts) + '</tr>' +
              (is2St
                ? ('<tr>' + pkCell("H2", "2层净高 H2", p.H2, "m", "num", 0.1, 2.0, 9.0) +
                            pkCell("t2", "2层墙厚 t2", p.t2, "mm", "num", 25, 200, 1200) +
                            pkCell("botBC", "底板支承", p.botBC, "", botBcOpts) + '</tr>')
                : ('<tr>' + pkCell("botBC", "底板支承", p.botBC, "", botBcOpts) +
                            pkCell("dSoil", "覆土埋深", p.dSoil, "m", "num", 0.1, 0, 10) +
                            pkCell("dWater", "地下水位", p.dWater, "m", "num", 0.1, 0, 20) + '</tr>')) +
              (is2St
                ? ('<tr>' + pkCell("dSoil", "覆土埋深", p.dSoil, "m", "num", 0.1, 0, 10) +
                            pkCell("dWater", "地下水位", p.dWater, "m", "num", 0.1, 0, 20) +
                            pkCell("momentRedist", "弯矩调幅", p.momentRedist, "", "num", 0.05, 0.85, 1.0) + '</tr>')
                : ('<tr>' + pkCell("momentRedist", "弯矩调幅", p.momentRedist, "", "num", 0.05, 0.85, 1.0) +
                            pkCell("useAxial", "计上部轴力", p.useAxial, "", "chk") +
                            (p.useAxial ? pkCell("Nk", "轴力 Nk", p.Nk, "kN/m", "num", 20, 0, 3000) : '<td colspan="3" class="unit" style="text-align:center">纯受弯偏安全</td>') + '</tr>')) +
              (is2St
                ? ('<tr>' + pkCell("useAxial", "计上部轴力", p.useAxial, "", "chk") +
                            (p.useAxial ? pkCell("Nk", "轴力 Nk", p.Nk, "kN/m", "num", 20, 0, 3000) : '<td colspan="3" class="unit" style="text-align:center">纯受弯偏安全</td>') +
                            pkCell("autoSW", "轴力含自重", p.autoSW, "", "chk") + '</tr>')
                : '') +
            '</table>' +
          '</div>';
      } else if (isPool) {
        geomCard =
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>水池池壁参数表（满水/空池双向包络）</span><span class="tbx-mat-chip">' + modeChip + '</span></div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              '<tr>' + pkCell("wallMode", "构件类型", p.wallMode, "", [["basement", "地下室挡墙"], ["pool", "水池池壁"], ["retaining", "普通挡土墙"]]) +
                       pkCell("poolCalcType", "计算模型", p.poolCalcType, "", [["cantilever_1d", "竖向单向板"], ["twoway_plate", "矩形双向板"]]) +
                       pkCell("waterGrade", "抗渗等级", p.waterGrade, "", ["P6", "P8", "P10", "P12"]) + '</tr>' +
              '<tr>' + pkCell("H1", "池壁高 H", p.H1, "m", "num", 0.1, 1.5, 10) +
                       pkCell("t1", "壁厚 t", p.t1, "mm", "num", 25, 200, 1200) +
                       pkCell("hWaterIn", "内水深 hw", p.hWaterIn, "m", "num", 0.1, 0.5, 10) + '</tr>' +
              '<tr>' + pkCell("topBC", "池顶支承", p.topBC, "", topBcOpts) +
                       pkCell("botBC", "池底支承", p.botBC, "", botBcOpts) +
                       pkCell("poolBuried", "地下水池", p.poolBuried, "", "chk") + '</tr>' +
              '<tr>' + pkCell("poolLen", "池格长 L", p.poolLen, "m", "num", 0.2, 1.5, 30) +
                       pkCell("poolWid", "池格宽 B", p.poolWid, "m", "num", 0.2, 1.5, 30) +
                       pkCell("poolBaseT", "底板厚", p.poolBaseT, "mm", "num", 50, 250, 1200) + '</tr>' +
              '<tr>' + pkCell("Ntk", "水平拉力Ntk", p.Ntk, "kN/m", "num", 5, 0, 500) +
                       (p.poolBuried ? pkCell("dSoil", "覆土埋深", p.dSoil, "m", "num", 0.1, 0, 10) : '<td colspan="3" class="unit"></td>') +
                       (p.poolBuried ? pkCell("dWater", "外水位埋深", p.dWater, "m", "num", 0.1, 0, 20) : '<td colspan="3" class="unit"></td>') + '</tr>' +
              (p.poolBuried
                ? ('<tr>' + pkCell("poolToeExt", "挑趾长度 a", p.poolToeExt, "m", "num", 0.05, 0, 5.0) +
                            pkCell("autoPoolToe", "自动伸长抗浮", p.autoPoolToe, "", "chk") +
                            pkCell("kufAllow", "抗浮 [Kuf]", p.kufAllow, "", "num", 0.01, 1.00, 1.35) + '</tr>')
                : '') +
            '</table>' +
          '</div>';
      } else {
        geomCard =
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>普通挡土墙参数表（悬臂式 / 重力式）</span><span class="tbx-mat-chip">' + modeChip + '</span></div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              '<tr>' + pkCell("wallMode", "构件类型", p.wallMode, "", [["basement", "地下室挡墙"], ["pool", "水池池壁"], ["retaining", "普通挡土墙"]]) +
                       pkCell("retType", "挡墙型式", p.retType, "", [["cantilever", "悬臂式(RC)"], ["gravity", "重力式(素/砌)"]]) +
                       pkCell("earthTheory", "土压理论", p.earthTheory, "", [["rankine", "朗肯主动"], ["coulomb", "库仑主动"]]) + '</tr>' +
              '<tr>' + pkCell("H_wall", "总高 H", p.H_wall, "m", "num", 0.1, 1.2, 12) +
                       pkCell("bTop", "墙顶宽", p.bTop, "mm", "num", 50, 200, 1500) +
                       pkCell("bBot", isGrav ? "墙底宽 B" : "立板根厚", p.bBot, "mm", "num", 50, 250, 6000) + '</tr>' +
              (!isGrav
                ? ('<tr>' + pkCell("Ltoe", "墙趾长", p.Ltoe, "m", "num", 0.05, 0.1, 4.0) +
                            pkCell("Lheel", "墙踵长", p.Lheel, "m", "num", 0.05, 0.2, 6.0) +
                            pkCell("tBase", "底板厚", p.tBase, "mm", "num", 50, 250, 1500) + '</tr>')
                : ('<tr>' + pkCell("gravityMat", "墙体材料", p.gravityMat, "", [["C15", "C15素砼"], ["C20", "C20素砼"], ["C25", "C25素砼"], ["MU30", "MU30毛石"]]) +
                            '<td colspan="6" class="unit" style="text-align:center">无钢筋重力式，按拉压应力验算</td></tr>')) +
              '<tr>' + pkCell("betaDeg", "填土坡角 β", p.betaDeg, "°", "num", 1, 0, 25) +
                       pkCell("deltaDeg", "墙背摩擦 δ", p.deltaDeg, "°", "num", 1, 0, 25) +
                       pkCell("muBase", "基底摩擦 μ", p.muBase, "", "num", 0.02, 0.15, 0.85) + '</tr>' +
              '<tr>' + pkCell("fa", "地基 fa", p.fa, "kPa", "num", 10, 40, 600) +
                       pkCell("KsAllow", "抗滑 [Ks]", p.KsAllow, "", "num", 0.05, 1.0, 2.5) +
                       pkCell("KqAllow", "抗倾 [Kq]", p.KqAllow, "", "num", 0.05, 1.1, 3.0) + '</tr>' +
              '<tr>' + pkCell("usePassive", "计被动土压", p.usePassive, "", "chk") +
                       (p.usePassive ? pkCell("hFrontSoil", "墙前埋深", p.hFrontSoil, "m", "num", 0.1, 0, 3.0) : '<td colspan="3" class="unit" style="text-align:center">偏安全不计 Ep</td>') +
                       '<td colspan="3" class="unit"></td></tr>' +
            '</table>' +
          '</div>';
      }

      var soilCard = "";
      if (isBsm || (isPool && p.poolBuried) || isRet) {
        soilCard =
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>土压力、地下水与荷载分项系数（理正 / PKPM / YJK）</span>' +
              ((isBsm || isPool) ? ('<div class="tbx-head-right"><label class="tbx-inline-chk"><input type="checkbox" data-k="useMultiSoil"' + (p.useMultiSoil ? ' checked' : '') + '/>分层土表</label></div>') : '') +
            '</div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              (!isRet
                ? ('<tr>' + pkCell("earthMode", "土压力类型", p.earthMode, "", [["K0", "静止 K0"], ["Ka", "朗肯 Ka"], ["custom", "自定义 K"]]) +
                            pkCell("waterSoilMode", "水土原则", p.waterSoilMode, "", [["separate", "水土分算"], ["combined", "水土合算"]]) +
                            (p.earthMode === "K0" ? pkCell("autoK0", "1-sinφ自动", p.autoK0, "", "chk") : pkCell("Kcustom", "侧压系数 K", p.Kcustom, "", "num", 0.02, 0.1, 1.0)) + '</tr>')
                : '') +
              (!p.useMultiSoil || isRet
                ? ('<tr>' + pkCell("gamma", "天然重度 γ", p.gamma, "kN/m³", "num", 0.5, 12, 24) +
                            pkCell("gammaSat", "饱和 γsat", p.gammaSat, "kN/m³", "num", 0.5, 14, 26) +
                            pkCell("phi", "内摩擦角 φ", p.phi, "°", "num", 1, 5, 50) + '</tr>' +
                   '<tr>' + pkCell("cSoil", "粘聚力 c", p.cSoil, "kPa", "num", 1, 0, 80) +
                            pkCell("gkSurf", "永久超载", p.gkSurf, "kN/m²", "num", 1, 0, 50) +
                            pkCell("qkSurf", "可变超载", p.qkSurf, "kN/m²", "num", 1, 0, 50) + '</tr>')
                : ('<tr>' + pkCell("gkSurf", "永久超载", p.gkSurf, "kN/m²", "num", 1, 0, 50) +
                            pkCell("qkSurf", "可变超载", p.qkSurf, "kN/m²", "num", 1, 0, 50) +
                            pkCell("gammaW", "水重度 γw", p.gammaW, "kN/m³", "num", 0.2, 9.5, 12) + '</tr>')) +
              '<tr>' + pkCell("gammaG", "土/恒 γG", p.gammaG, "", "num", 0.01, 1.0, 1.5) +
                       pkCell("gammaW_load", "水压 γW", p.gammaW_load, "", "num", 0.01, 1.0, 1.6) +
                       pkCell("gammaQ", "活载 γQ", p.gammaQ, "", "num", 0.05, 1.0, 1.8) + '</tr>' +
              '<tr>' + pkCell("psiSoil", "土准永久ψ", p.psiSoil, "", "num", 0.05, 0.5, 1.0) +
                       pkCell("psiW", "水准永久ψ", p.psiW, "", "num", 0.05, 0.5, 1.0) +
                       pkCell("psiQ", "活准永久ψ", p.psiQ, "", "num", 0.05, 0.3, 1.0) + '</tr>' +
            '</table>' +
            soilTblHtml +
          '</div>';
      } else {
        soilCard =
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>水池荷载分项系数（GB 50069-2002 表4.3.2 / 4.3.3）</span></div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              '<tr>' + pkCell("gammaW", "水重度 γw", p.gammaW, "kN/m³", "num", 0.2, 9.5, 12) +
                       pkCell("gammaW_load", "水压 γW", p.gammaW_load, "", "num", 0.01, 1.0, 1.6) +
                       pkCell("psiW", "水准永久ψ", p.psiW, "", "num", 0.05, 0.5, 1.0) + '</tr>' +
            '</table>' +
          '</div>';
      }

      var matCard = isGrav ? "" : (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>混凝土材料、保护层与配筋控制</span><span class="tbx-mat-chip">' + esc(p.conc) + ' / ' + esc(p.rebar) + '</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("conc", "混凝土", p.conc, "", ["C25", "C30", "C35", "C40", "C45", "C50"]) +
                     pkCell("rebar", "受力钢筋", p.rebar, "", ["HRB400", "HRB500", "HPB300"]) +
                     pkCell("wLim", "裂缝限值", p.wLim, "mm", [[0.15, "0.15"], [0.20, "0.20"], [0.25, "0.25"], [0.30, "0.30"]]) + '</tr>' +
            '<tr>' + pkCell("cOut", "迎水保护层", p.cOut, "mm", "num", 5, 20, 70) +
                     pkCell("cIn", "背水保护层", p.cIn, "mm", "num", 5, 15, 60) +
                     pkCell("crackCombo", "裂缝组合", p.crackCombo, "", [["quasi", "准永久组合"], ["std", "标准组合"]]) + '</tr>' +
            '<tr>' + pkCell("autoBar", "自动选筋", p.autoBar, "", "chk") +
                     pkCell("satisfyCrack", "按裂缝优选", p.satisfyCrack, "", "chk") +
                     pkCell("minDia", "最小直径", p.minDia, "mm", [[10, "Φ10"], [12, "Φ12"], [14, "Φ14"], [16, "Φ16"]]) + '</tr>' +
            (p.autoBar
              ? ('<tr>' + pkCell("maxDia", "最大直径", p.maxDia, "mm", [[16, "Φ16"], [18, "Φ18"], [20, "Φ20"], [22, "Φ22"], [25, "Φ25"], [28, "Φ28"]]) +
                          '<td colspan="6" class="unit" style="text-align:center">细筋密排更有利于控制防水裂缝</td></tr>')
              : ('<tr>' + pkCell("outD", "外侧直径", p.outD, "mm", [[12, "Φ12"], [14, "Φ14"], [16, "Φ16"], [18, "Φ18"], [20, "Φ20"], [22, "Φ22"], [25, "Φ25"]]) +
                          pkCell("outS", "外侧间距", p.outS, "mm", [[100, "100"], [120, "120"], [150, "150"], [180, "180"], [200, "200"]]) +
                          pkCell("inD", "内侧直径", p.inD, "mm", [[12, "Φ12"], [14, "Φ14"], [16, "Φ16"], [18, "Φ18"], [20, "Φ20"], [22, "Φ22"]]) + '</tr>' +
                 '<tr>' + pkCell("inS", "内侧间距", p.inS, "mm", [[100, "100"], [120, "120"], [150, "150"], [180, "180"], [200, "200"]]) +
                          '<td colspan="6" class="unit"></td></tr>')) +
          '</table>' +
        '</div>'
      );

      return geomCard + soilCard + matCard;
    }

    if (type === "stair") {
      var STR = getStairEngine();
      if (!STR) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 stair_toolbox.js 模块</span></div></div>'; }
      var stTypeOpts = Object.keys(STR.STAIR_TYPES).map(function (k) { return [k, STR.STAIR_TYPES[k].label]; });
      var stSupOpts = Object.keys(STR.SUPPORT_MODES).map(function (k) { return [k, STR.SUPPORT_MODES[k].label]; });
      var stMeta = STR.STAIR_TYPES[p.stairType] || STR.STAIR_TYPES.AT;
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>板式楼梯参数表（理正工具箱 / 16G101-2）</span><span class="tbx-mat-chip">' + esc(p.codeConc) + '</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("stairType", "楼梯型式", p.stairType, "", stTypeOpts) +
                     pkCell("supportMode", "支座条件", p.supportMode, "", stSupOpts) +
                     pkCell("stairW", "梯段宽", p.stairW, "m", "num", 0.1, 0.6, 4.0) + '</tr>' +
            '<tr>' + pkCell("nStep", "踏步数", p.nStep, "步", "num", 1, 3, 30) +
                     pkCell("bs", "踏步宽 bs", p.bs, "mm", "num", 10, 200, 380) +
                     pkCell("hs", "踏步高 hs", p.hs, "mm", "num", 5, 120, 210) + '</tr>' +
            '<tr>' + pkCell("h", "梯板厚 h", p.h, "mm", "num", 10, 80, 300) +
                     pkCell("hPlat", "平台板厚", p.hPlat, "mm", "num", 10, 80, 300) +
                     '<td colspan="3" class="unit" style="text-align:center">heq=h/cosα+hs/2</td></tr>' +
            ((stMeta.hasLow || stMeta.hasHigh)
              ? ('<tr>' + (stMeta.hasLow ? pkCell("Llow", "低端板长", p.Llow, "m", "num", 0.1, 0.4, 5.0) : '<td colspan="3"></td>') +
                          (stMeta.hasHigh ? pkCell("Lhigh", "高端板长", p.Lhigh, "m", "num", 0.1, 0.4, 5.0) : '<td colspan="3"></td>') +
                          '<td colspan="3" class="unit"></td></tr>') : '') +
            '<tr>' + pkCell("aL", "左支座宽", p.aL, "mm", "num", 50, 100, 600) +
                     pkCell("aR", "右支座宽", p.aR, "mm", "num", 50, 100, 600) +
                     pkCell("c", "保护层 c", p.c, "mm", "num", 5, 15, 50) + '</tr>' +
          '</table>' +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>楼梯荷载（水平投影标准值）</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("gFinish", "面层抹灰", p.gFinish, "kN/m²", "num", 0.1, 0, 5) +
                     pkCell("gRail", "栏杆线荷", p.gRail, "kN/m", "num", 0.1, 0, 3) +
                     pkCell("qk", "活荷载 qk", p.qk, "kN/m²", "num", 0.5, 0, 10) + '</tr>' +
            '<tr>' + pkCell("psiQ", "准永久 ψq", p.psiQ, "", "num", 0.05, 0.2, 1.0) +
                     pkCell("gammaG", "恒载 γG", p.gammaG, "", "num", 0.05, 1.0, 1.6) +
                     pkCell("gammaQ", "活载 γQ", p.gammaQ, "", "num", 0.05, 1.0, 1.8) + '</tr>' +
          '</table>' +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>材料、配筋与裂缝挠度限值</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk"><input type="checkbox" data-k="autoBar"' + (p.autoBar ? ' checked' : '') + '/>自动选筋</label>' +
              (p.autoBar ? (
                '<label class="tbx-inline-chk"><input type="checkbox" data-k="satisfyDefl"' + (p.satisfyDefl ? ' checked' : '') + '/>满足挠度</label>' +
                '<label class="tbx-inline-chk"><input type="checkbox" data-k="satisfyCrack"' + (p.satisfyCrack ? ' checked' : '') + '/>满足裂缝</label>'
              ) : '') +
            '</div></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("conc", "混凝土", p.conc, "", Object.keys(STR.CONC)) +
                     pkCell("rebar", "受力钢筋", p.rebar, "", Object.keys(STR.REBAR)) +
                     pkCell("distRebar", "分布筋", p.distRebar, "", ["HPB300", "HRB400"]) + '</tr>' +
            '<tr>' + pkCell("deflDenom", "挠度限值", p.deflDenom, "", [[200, "l₀/200"], [250, "l₀/250"], [300, "l₀/300"]]) +
                     pkCell("wLim", "裂缝限值", p.wLim, "", [[0.20, "0.20mm"], [0.30, "0.30mm"]]) +
                     '<td colspan="3" class="unit" style="text-align:center">自动优选满足双控</td></tr>' +
            (!p.autoBar
              ? ('<tr>' + pkCell("barD", "底筋直径", p.barD, "", diaOpts([8, 10, 12, 14, 16, 18])) +
                          pkCell("barS", "底筋间距", p.barS, "", [80, 100, 120, 140, 150, 180, 200].map(function (s) { return [s, "@" + s]; })) +
                          '<td colspan="3" class="unit"></td></tr>') : '') +
          '</table>' +
        '</div>'
      );
    }

    if (type === "crane") {
      var PKC = getPkpmEngine();
      if (!PKC) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 pkpm_steel_toolbox.js 模块</span></div></div>'; }
      var dutyOpts = Object.keys(PKC.CRANE_DUTY).map(function (k) { return [k, PKC.CRANE_DUTY[k].label]; });
      var CL = (PKC.getCraneLibrary && PKC.getCraneLibrary()) || global.FrameCraneLibrary || null;
      var craneLibHtml = "";
      if (CL && Array.isArray(CL.CRANE_CATALOG)) {
        var selVendor = p._craneVendor || "all";
        var selSeries = p._craneSeries || "all";
        var selDuty = p._craneDuty || "all";
        var vendorOpts = [["all", "全部厂商"], ["beiqi", "北起 · 梁式"], ["dqdz", "大起大重 · 桥式"]];
        var serPool = CL.listSeries ? CL.listSeries(selVendor) : [];
        var seriesOpts = [["all", "全部系列"]].concat(serPool.map(function (s) { return [s.id, s.name]; }));
        var dutyLibOpts = (CL.DUTY_LEVELS || [{ id: "all", label: "全部工作制" }]).map(function (d) { return [d.id, d.label]; });
        var modelPool = CL.queryCranes ? CL.queryCranes({ vendor: selVendor, series: selSeries, duty: selDuty }) : CL.CRANE_CATALOG;
        var modelOpts = [["", "— 选择标准吊车自动填入参数（共 " + modelPool.length + " 型）—"]].concat(modelPool.map(function (c) {
          var tag = c.isSuspended ? " [悬挂]" : (c.wheelCount === 8 ? " [8轮]" : "");
          return [c.id, c.label + tag];
        }));
        craneLibHtml =
          '<div class="tbx-group">' +
            '<div class="tbx-group-head"><span>标准吊车库选型（北起梁式 / 大起大重桥式）</span><span class="tbx-mat-chip">' + modelPool.length + ' 机型</span></div>' +
            '<table class="tbx-pkpm-grid cols3">' +
              '<tr><td class="lbl">吊车厂商</td><td class="val" colspan="2"><select data-crane-vendor="1">' + optList(vendorOpts, selVendor) + '</select></td>' +
                  '<td class="lbl">吊车系列</td><td class="val" colspan="2"><select data-crane-series="1">' + optList(seriesOpts, selSeries) + '</select></td>' +
                  '<td class="lbl">工作制</td><td class="val" colspan="2"><select data-crane-duty="1">' + optList(dutyLibOpts, selDuty) + '</select></td></tr>' +
              '<tr><td class="lbl">型号规格</td><td class="val" colspan="8"><select data-crane-lib="1">' + optList(modelOpts, p._craneId || "") + '</select></td></tr>' +
            '</table>' +
            (p._craneNote ? '<div class="tbx-note-bar" style="padding:3px 6px">' + esc(p._craneNote) + '</div>' : '<div class="tbx-note-bar" style="padding:3px 6px;opacity:.78">参考样本：北起 LD/LX/LH 梁式（A3~A5）、大起大重 QD/QDY 桥式（A4~A8）；施工图请核对厂家总图。</div>') +
          '</div>';
      }
      return (
        craneLibHtml +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>PKPM 吊车梁参数表（吊车资料与荷载）</span><span class="tbx-mat-chip">GB 50017-2017</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("duty", "工作制", p.duty, "", dutyOpts) +
                     pkCell("Q", "起重量 Q", p.Q, "t", "num", 1, 1, 500) +
                     pkCell("nCranes", "吊车台数", p.nCranes, "台", [[1, "1台"], [2, "2台"]]) + '</tr>' +
            '<tr>' + pkCell("L", "梁跨度 L", p.L, "m", "num", 0.5, 2, 24) +
                     pkCell("Pmax", "最大轮压", p.Pmax, "kN", "num", 5, 10, 1000) +
                     pkCell("Pmin", "最小轮压", p.Pmin, "kN", "num", 5, 0, 500) + '</tr>' +
            '<tr>' + pkCell("Bw", "同车轮距", p.Bw, "m", "num", 0.1, 0.8, 10) +
                     pkCell("Bd", "相邻轮距", p.Bd, "m", "num", 0.1, 0.4, 8) +
                     pkCell("gTrolley", "小车重", p.gTrolley || 0, "t", "num", 0.5, 0, 120) + '</tr>' +
            '<tr>' + pkCell("phiDyn", "动力系数", p.phiDyn, "", "num", 0.05, 1.0, 1.5) +
                     pkCell("alphaH", "制动系数", p.alphaH, "", "num", 0.02, 0.05, 0.25) +
                     pkCell("gTrack", "轨道附件重", p.gTrack, "kN/m", "num", 0.1, 0, 5) + '</tr>' +
            '<tr>' + pkCell("isHardHook", "硬钩吊车", p.isHardHook, "", "chk") +
                     '<td colspan="6" class="unit" style="text-align:center">相邻轮距 Bd = B桥宽 - K轮距；小车重 0=自动估算</td></tr>' +
          '</table>' +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>主梁截面与制动结构（焊接不等宽H型钢）</span>' +
            '<div class="tbx-head-right">' +
              '<button type="button" class="tbx-tbtn" data-crane-opt="1" title="按 GB 50017 全项验算 + 常用钢板序列自动搜寻最轻截面">⚡ 自动优选</button>' +
              '<span class="tbx-mat-chip">' + esc(p.grade) + '</span>' +
            '</div></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr><td class="lbl">标准图集库</td><td class="val" colspan="5"><select data-crane-atlas="1">' +
              optList([["", "按跨度/吨位调取参考截面（20G520 / 05G514）"]].concat((PKC.CRANE_ATLAS_PRESETS || []).map(function (it) { return [it.id, it.label]; })), p._atlasId || "") +
            '</select></td>' +
            pkCell("grade", "钢材牌号", p.grade, "", ["Q235", "Q355", "Q390"]) + '</tr>' +
            '<tr>' + pkCell("hRail", "轨道高度", p.hRail, "mm", "num", 5, 50, 220) +
                     pkCell("aStiff", "加劲肋距", p.aStiff, "mm", "num", 50, 400, 4000) +
                     pkCell("hw", "腹板高 hw", p.hw, "mm", "num", 20, 250, 2200) + '</tr>' +
            '<tr>' + pkCell("tw", "腹板厚 tw", p.tw, "mm", "num", 1, 6, 36) +
                     pkCell("bt", "上翼缘 bt", p.bt, "mm", "num", 10, 120, 800) +
                     pkCell("tt", "上翼缘 tt", p.tt, "mm", "num", 1, 8, 50) + '</tr>' +
            '<tr>' + pkCell("bb", "下翼缘 bb", p.bb, "mm", "num", 10, 120, 800) +
                     pkCell("tb", "下翼缘 tb", p.tb, "mm", "num", 1, 8, 50) +
                     pkCell("brakeType", "制动结构", p.brakeType, "", [["none", "无"], ["plate", "制动板"], ["truss", "制动桁架"]]) + '</tr>' +
            '<tr>' + pkCell("Bbr", "制动宽", p.Bbr, "mm", "num", 50, 200, 2000) +
                     (p.brakeType === "truss" ? pkCell("Abr", "弦杆面积", p.Abr, "cm²", "num", 2, 5, 100) : pkCell("tbr", "制动板厚", p.tbr, "mm", "num", 1, 6, 20)) +
                     '<td colspan="3" class="unit" style="text-align:center">用钢 ' + fx(0.785 * (p.bt * p.tt + p.hw * p.tw + p.bb * p.tb) / 100, 1) + ' kg/m</td></tr>' +
          '</table>' +
          (p._optNote ? '<div class="tbx-note-bar" style="padding:3px 6px">' + esc(p._optNote) + '</div>' : '') +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>疲劳、挠度与分项系数（第16章 / 附录B）</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("fatigueMode", "疲劳验算", p.fatigueMode, "", [["auto", "自动"], ["on", "强制"], ["off", "关闭"]]) +
                     pkCell("fatigueAllow", "容许应力幅", p.fatigueAllow, "MPa", "num", 5, 40, 180) +
                     pkCell("deflDenom", "挠度 L/", p.deflDenom, "", [[500, "500"], [800, "800(轻)"], [1000, "1000(中)"], [1200, "1200(重)"]]) + '</tr>' +
            '<tr>' + pkCell("gammaQ", "活载 γQ", p.gammaQ, "", "num", 0.05, 1.0, 1.8) +
                     pkCell("gammaG", "恒载 γG", p.gammaG, "", "num", 0.05, 1.0, 1.6) +
                     '<td colspan="3" class="unit" style="text-align:center">L>12m挠度×0.9</td></tr>' +
          '</table>' +
        '</div>'
      );
    }

    if (type === "purlin") {
      var PK = getPkpmEngine();
      if (!PK) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 pkpm_steel_toolbox.js 模块</span></div></div>'; }
      var prList = PK.PURLIN_PRESETS[p.secType] || [];
      var curPr = "";
      for (var ip = 0; ip < prList.length; ip++) {
        var it = prList[ip];
        var match = (p.secType === "c_cold" || p.secType === "z_cold" || p.secType === "double_c")
          ? (it.H === p.H && it.B === p.B && it.c === p.c && it.t === p.t)
          : (it.H === p.H && it.B === p.B && it.tw === p.tw && it.tf === p.tf);
        if (match) { curPr = it.id; break; }
      }
      var prOpts = [["", "自定义"]].concat(prList.map(function (x) { return [x.id, x.label]; }));
      var isColdP = p.secType === "c_cold" || p.secType === "z_cold" || p.secType === "double_c";
      var isContP = p.supportType === "continuous";
      var nSpP = isContP ? clamp(Math.round(num(p.nSpan, 3)), 2, 5) : 1;
      var spArr = Array.isArray(p.spanLengths) ? p.spanLengths : [];
      var llArr = Array.isArray(p.lapLefts) ? p.lapLefts : [];
      var lrArr = Array.isArray(p.lapRights) ? p.lapRights : [];

      var spanTblHtml = "";
      if (isContP) {
        var spCells = [];
        for (var si = 0; si < nSpP; si++) {
          var sv = spArr[si] != null ? spArr[si] : (p.L || 6.0);
          spCells.push('<td><input type="number" step="0.1" min="1.5" max="18" data-pspan-idx="' + si + '" value="' + esc(sv) + '"/></td>');
        }
        spanTblHtml +=
          '<div class="tbx-in-tbl-wrap"><table class="tbx-in-tbl"><thead><tr>' +
          '<th style="width:66px">各跨跨长</th>' +
          Array.from({ length: nSpP }, function (_, k) { return '<th>第' + (k + 1) + '跨 (m)</th>'; }).join("") +
          '</tr></thead><tbody><tr><td class="tbx-idx">L</td>' + spCells.join("") + '</tr></tbody></table></div>';

        var lapRows = [];
        for (var li = 0; li < nSpP - 1; li++) {
          var lLv = p.autoLap ? Number((Math.ceil((num(spArr[li], p.L || 6) * 0.12) / 0.05) * 0.05).toFixed(2)) : (llArr[li] != null ? llArr[li] : 0.6);
          var lRv = p.autoLap ? Number((Math.ceil((num(spArr[li + 1], p.L || 6) * 0.12) / 0.05) * 0.05).toFixed(2)) : (lrArr[li] != null ? lrArr[li] : 0.6);
          lapRows.push('<tr><td class="tbx-idx">支座' + (li + 2) + '</td>' +
            '<td><input type="number" step="0.05" min="0" max="3" data-plapl-idx="' + li + '" value="' + esc(lLv) + '"' + (p.autoLap ? ' disabled' : '') + '/></td>' +
            '<td><input type="number" step="0.05" min="0" max="3" data-plapr-idx="' + li + '" value="' + esc(lRv) + '"' + (p.autoLap ? ' disabled' : '') + '/></td>' +
            '<td class="tbx-idx">' + fx(num(lLv, 0) + num(lRv, 0), 2) + ' m</td></tr>');
        }
        spanTblHtml +=
          '<div class="tbx-in-tbl-wrap"><table class="tbx-in-tbl"><thead><tr>' +
          '<th>中间支座</th><th>左搭接 (m)</th><th>右搭接 (m)</th><th>总搭接</th>' +
          '</tr></thead><tbody>' + lapRows.join("") + '</tbody></table></div>';
      }

      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>PKPM 檩条参数表（布置、连续跨与搭接）</span>' +
            '<div class="tbx-head-right">' +
              (isContP ? '<label class="tbx-inline-chk" title="按跨长的 12% 自动优选左右搭接长度"><input type="checkbox" data-k="autoLap"' + (p.autoLap ? ' checked' : '') + '/>优选搭接</label>' : '') +
              '<span class="tbx-mat-chip">' + esc(p.code) + '</span>' +
            '</div></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("code", "设计规范", p.code, "", [["GB51022-2015", "GB51022"], ["GB50018-2002", "GB50018"]]) +
                     pkCell("supportType", "布置形式", p.supportType, "", [["continuous", "连续檩条"], ["simply", "简支檩条"]]) +
                     (isContP ? pkCell("nSpan", "连续跨数", p.nSpan, "跨", [[2, "2跨"], [3, "3跨"], [4, "4跨"], [5, "5跨"]])
                              : pkCell("L", "简支跨度", p.L, "m", "num", 0.1, 1.5, 18)) + '</tr>' +
            '<tr>' + pkCell("spacing", "檩条间距", p.spacing, "m", "num", 0.05, 0.5, 4.0) +
                     pkCell("slopeDenom", "坡度 1/", p.slopeDenom, "", "num", 1, 2, 30) +
                     pkCell("nTie", "拉条道数", p.nTie, "道", [[0, "无"], [1, "1道"], [2, "2道"], [3, "3道"]]) + '</tr>' +
            '<tr>' + pkCell("cantL", "左挑檐", p.cantL, "m", "num", 0.1, 0, 3.0) +
                     pkCell("cantR", "右挑檐", p.cantR, "m", "num", 0.1, 0, 3.0) +
                     pkCell("deflDenom", "挠度 L/", p.deflDenom, "", [[150, "150"], [180, "180"], [200, "200"], [240, "240"], [250, "250"]]) + '</tr>' +
          '</table>' +
          spanTblHtml +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>稳定约束、折减与构造控制</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("topRestrained", "屋板约束上翼", p.topRestrained, "", "chk") +
                     pkCell("botTieRestraint", "风吸下翼拉条", p.botTieRestraint, "", "chk") +
                     pkCell("coldFormedEffect", "计冷弯效应", p.coldFormedEffect, "", "chk") + '</tr>' +
            '<tr>' + pkCell("netAreaRatio", "净截面系数", p.netAreaRatio, "", "num", 0.01, 0.75, 1.0) +
                     pkCell("stiffReduce", "刚度折减", p.stiffReduce, "", "num", 0.02, 0.65, 1.0) +
                     pkCell("momentRedist", "弯矩调幅", p.momentRedist, "", "num", 0.02, 0.80, 1.0) + '</tr>' +
          '</table>' +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>屋面荷载参数表（标准值 · 含积灰/检修/风压风吸）</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("gk", "恒载(无自重)", p.gk, "kN/m²", "num", 0.05, 0, 5) +
                     pkCell("qk", "活荷载", p.qk, "kN/m²", "num", 0.05, 0, 5) +
                     pkCell("sk", "雪荷载", p.sk, "kN/m²", "num", 0.05, 0, 5) + '</tr>' +
            '<tr>' + pkCell("dk", "积灰荷载", p.dk, "kN/m²", "num", 0.05, 0, 5) +
                     pkCell("Pk", "检修集中力", p.Pk, "kN", "num", 0.2, 0, 20) +
                     pkCell("w0", "基本风压", p.w0, "kN/m²", "num", 0.05, 0.2, 2.0) + '</tr>' +
            '<tr>' + pkCell("roughness", "粗糙度", p.roughness, "类", ["A", "B", "C", "D"]) +
                     pkCell("zElev", "计算高度", p.zElev, "m", "num", 0.5, 3, 60) +
                     pkCell("betaZ", "阵风 βgz", p.betaZ, "", "num", 0.05, 1.0, 2.5) + '</tr>' +
            '<tr>' + pkCell("musPos", "正压 μs+", p.musPos, "", "num", 0.1, 0, 2.0) +
                     pkCell("musNeg", "风吸 μs-", p.musNeg, "", "num", 0.1, -3.0, 0) +
                     pkCell("gammaG", "恒载 γG", p.gammaG, "", "num", 0.05, 1.0, 1.6) + '</tr>' +
            '<tr>' + pkCell("gammaQ", "活雪 γQ", p.gammaQ, "", "num", 0.05, 1.0, 1.8) +
                     pkCell("gammaW", "风载 γW", p.gammaW, "", "num", 0.05, 1.0, 1.8) +
                     '<td colspan="3" class="unit" style="text-align:center">风吸按 1.0G+γW·W 控</td></tr>' +
          '</table>' +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>截面与钢材规格（含斜卷边Z、双C组合）</span><span class="tbx-mat-chip">' + esc(p.grade) + '</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("secType", "截面类型", p.secType, "", [["z_cold", "Z型钢"], ["c_cold", "C型钢"], ["double_c", "双C组合"], ["H", "H型钢"], ["channel", "槽钢"]]) +
                     pkCell("grade", "钢材牌号", p.grade, "", ["Q235", "Q355", "Q390"]) +
                     pkCell("preset", "常用预设", curPr, "", prOpts) + '</tr>' +
            (isColdP
              ? ('<tr>' + pkCell("H", "高度 H", p.H, "mm", "num", 10, 80, 500) +
                          pkCell("B", "翼缘 B", p.B, "mm", "num", 5, 30, 200) +
                          pkCell("c", "卷边 c", p.c, "mm", "num", 2, 0, 60) + '</tr>' +
                 '<tr>' + pkCell("t", "壁厚 t", p.t, "mm", "num", 0.2, 1.2, 6.0) +
                          pkCell("lipAngle", "卷边角", p.lipAngle, "°", [[90, "90°直"], [60, "60°斜"], [45, "45°斜"]]) +
                          '<td colspan="3" class="unit" style="text-align:center">有效宽度法自动折减</td></tr>')
              : ('<tr>' + pkCell("H", "高度 H", p.H, "mm", "num", 10, 80, 500) +
                          pkCell("B", "翼缘 B", p.B, "mm", "num", 5, 40, 300) +
                          pkCell("tw", "腹板 tw", p.tw, "mm", "num", 0.5, 3, 25) + '</tr>' +
                 '<tr>' + pkCell("tf", "翼缘 tf", p.tf, "mm", "num", 0.5, 4, 30) +
                          '<td colspan="6" class="unit"></td></tr>')) +
          '</table>' +
        '</div>'
      );
    }

    if (type === "girt") {
      var PKG = getPkpmEngine();
      if (!PKG) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 pkpm_steel_toolbox.js 模块</span></div></div>'; }
      var gPrList = PKG.PURLIN_PRESETS[p.secType] || [];
      var gCurPr = "";
      for (var igp = 0; igp < gPrList.length; igp++) {
        var git = gPrList[igp];
        var gmatch = (p.secType === "c_cold" || p.secType === "z_cold" || p.secType === "double_c")
          ? (git.H === p.H && git.B === p.B && git.c === p.c && git.t === p.t)
          : (git.H === p.H && git.B === p.B && git.tw === p.tw && git.tf === p.tf);
        if (gmatch) { gCurPr = git.id; break; }
      }
      var gPrOpts = [["", "自定义"]].concat(gPrList.map(function (x) { return [x.id, x.label]; }));
      var isColdG = p.secType === "c_cold" || p.secType === "z_cold" || p.secType === "double_c";
      var isContG = p.supportType === "continuous";
      var nSpG = isContG ? clamp(Math.round(num(p.nSpan, 3)), 2, 5) : 1;
      var spArrG = Array.isArray(p.spanLengths) ? p.spanLengths : [];
      var llArrG = Array.isArray(p.lapLefts) ? p.lapLefts : [];
      var lrArrG = Array.isArray(p.lapRights) ? p.lapRights : [];
      var gSpanHtml = "";
      if (isContG) {
        var gSpCells = [];
        for (var gsi = 0; gsi < nSpG; gsi++) {
          var gsv = spArrG[gsi] != null ? spArrG[gsi] : (p.L || 6.0);
          gSpCells.push('<td><input type="number" step="0.1" min="1.5" max="18" data-pspan-idx="' + gsi + '" value="' + esc(gsv) + '"/></td>');
        }
        gSpanHtml += '<div class="tbx-in-tbl-wrap"><table class="tbx-in-tbl"><thead><tr><th style="width:66px">各跨跨长</th>' +
          Array.from({ length: nSpG }, function (_, k) { return '<th>第' + (k + 1) + '跨(m)</th>'; }).join("") +
          '</tr></thead><tbody><tr><td class="tbx-idx">L</td>' + gSpCells.join("") + '</tr></tbody></table></div>';
        var gLapRows = [];
        for (var gli = 0; gli < nSpG - 1; gli++) {
          var glL = p.autoLap ? Number((Math.ceil((num(spArrG[gli], p.L || 6) * 0.12) / 0.05) * 0.05).toFixed(2)) : (llArrG[gli] != null ? llArrG[gli] : 0.6);
          var glR = p.autoLap ? Number((Math.ceil((num(spArrG[gli + 1], p.L || 6) * 0.12) / 0.05) * 0.05).toFixed(2)) : (lrArrG[gli] != null ? lrArrG[gli] : 0.6);
          gLapRows.push('<tr><td class="tbx-idx">支座' + (gli + 2) + '</td>' +
            '<td><input type="number" step="0.05" min="0" max="3" data-plapl-idx="' + gli + '" value="' + esc(glL) + '"' + (p.autoLap ? ' disabled' : '') + '/></td>' +
            '<td><input type="number" step="0.05" min="0" max="3" data-plapr-idx="' + gli + '" value="' + esc(glR) + '"' + (p.autoLap ? ' disabled' : '') + '/></td>' +
            '<td class="tbx-idx">' + fx(num(glL, 0) + num(glR, 0), 2) + ' m</td></tr>');
        }
        gSpanHtml += '<div class="tbx-in-tbl-wrap"><table class="tbx-in-tbl"><thead><tr><th>中间支座</th><th>左搭接(m)</th><th>右搭接(m)</th><th>总搭接</th></tr></thead><tbody>' + gLapRows.join("") + '</tbody></table></div>';
      }
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>PKPM 墙梁参数表（布置、连续跨与搭接）</span>' +
            '<div class="tbx-head-right">' + (isContG ? '<label class="tbx-inline-chk"><input type="checkbox" data-k="autoLap"' + (p.autoLap ? ' checked' : '') + '/>优选搭接</label>' : '') +
            '<span class="tbx-mat-chip">' + esc(p.code) + '</span></div></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("code", "设计规范", p.code, "", [["GB51022-2015", "GB51022"], ["GB50018-2002", "GB50018"]]) +
                     pkCell("supportType", "布置形式", p.supportType, "", [["simply", "简支墙梁"], ["continuous", "连续搭接"]]) +
                     (isContG ? pkCell("nSpan", "连续跨数", p.nSpan, "跨", [[2, "2跨"], [3, "3跨"], [4, "4跨"], [5, "5跨"]])
                              : pkCell("L", "墙梁跨度", p.L, "m", "num", 0.1, 1.5, 18)) + '</tr>' +
            '<tr>' + pkCell("wallMaterial", "墙体材料", p.wallMaterial || "profile", "", [["profile", "压型钢板"], ["sandwich", "夹芯/复合板"], ["board", "轻质墙板"]]) +
                     pkCell("wallSide", "墙板设置", p.wallSide || "single", "", [["single", "单侧挂板"], ["double", "双侧挂板"]]) +
                     pkCell("opening", "开口朝向", p.opening || "down", "", [["down", "口朝下"], ["up", "口朝上"]]) + '</tr>' +
            '<tr>' + pkCell("spacing", "墙梁间距", p.spacing, "m", "num", 0.05, 0.5, 4.0) +
                     pkCell("zElev", "离地高度", p.zElev, "m", "num", 0.5, 2, 60) +
                     pkCell("nTie", "拉条道数", p.nTie, "道", [[0, "无"], [1, "1道"], [2, "2道"], [3, "3道"], [4, "4道"]]) + '</tr>' +
            '<tr>' + pkCell("tieAction", "拉条作用", p.tieAction || "inner", "", [["inner", "约束内翼缘"], ["outer", "约束外翼缘"], ["both", "约束内、外翼缘"]]) +
                     pkCell("wallWeightSupported", "墙板重量由墙梁支撑", p.wallWeightSupported !== false, "", "chk") +
                     pkCell("wallEccentricity", "墙板重心偏距", p.wallEccentricity || 0, "m", "num", 0.01, 0, 2) + '</tr>' +
            '<tr>' + pkCell("deflDenomH", "水平 L/", p.deflDenomH, "", [[150, "150"], [180, "180"], [200, "200"]]) +
                     pkCell("deflDenomV", "竖向 Ly/", p.deflDenomV, "", [[200, "200"], [250, "250"], [300, "300"]]) +
                     pkCell("extraGk", "洞口附加", p.extraGk, "kN/m", "num", 0.1, 0, 10) + '</tr>' +
          '</table>' + gSpanHtml +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>稳定约束、折减与荷载参数表（标准值）</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("outerRestrained", "墙板约束外翼", p.outerRestrained, "", "chk") +
                     pkCell("innerTieRestraint", "附加内翼缘约束", p.innerTieRestraint, "", "chk") +
                     pkCell("coldFormedEffect", "计冷弯效应", p.coldFormedEffect, "", "chk") + '</tr>' +
            '<tr>' + pkCell("netAreaRatio", "净截面系数", p.netAreaRatio, "", "num", 0.01, 0.75, 1.0) +
                     pkCell("stiffReduce", "刚度折减", p.stiffReduce, "", "num", 0.02, 0.65, 1.0) +
                     pkCell("momentRedist", "弯矩调幅", p.momentRedist, "", "num", 0.02, 0.80, 1.0) + '</tr>' +
            '<tr>' + pkCell("gk", "单侧墙板重量", p.gk, "kN/m²", "num", 0.05, 0, 5) +
                     pkCell("w0", "基本风压", p.w0, "kN/m²", "num", 0.05, 0.2, 2.0) +
                     pkCell("roughness", "粗糙度", p.roughness, "类", ["A", "B", "C", "D"]) + '</tr>' +
            '<tr>' + pkCell("musPosEdge", "边跨迎风 μ+", p.musPosEdge != null ? p.musPosEdge : p.musPos, "", "num", 0.1, 0, 2.0) +
                     pkCell("musNegEdge", "边跨风吸 μ−", p.musNegEdge != null ? p.musNegEdge : p.musNeg, "", "num", 0.1, -3.0, 0) +
                     pkCell("betaZ", "门规风压 β", p.betaZ, "", "num", 0.05, 1.0, 2.5) + '</tr>' +
            '<tr>' + pkCell("musPosInner", "中跨迎风 μ+", p.musPosInner != null ? p.musPosInner : p.musPos, "", "num", 0.1, 0, 2.0) +
                     pkCell("musNegInner", "中跨风吸 μ−", p.musNegInner != null ? p.musNegInner : p.musNeg, "", "num", 0.1, -3.0, 0) +
                     '<td colspan="3" class="unit" style="text-align:center">边跨与中间跨分区取控制包络</td></tr>' +
            '<tr>' + pkCell("gammaG", "恒载 γG", p.gammaG, "", "num", 0.05, 1.0, 1.6) +
                     pkCell("gammaW", "风载 γW", p.gammaW, "", "num", 0.05, 1.0, 1.8) +
                     '<td colspan="3" class="unit" style="text-align:center">水平风强轴·自重弱轴</td></tr>' +
          '</table>' +
        '</div>' +
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>截面与钢材规格</span><span class="tbx-mat-chip">' + esc(p.grade) + '</span></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("secType", "截面类型", p.secType, "", [["c_cold", "C型钢"], ["z_cold", "Z型钢"], ["double_c", "双C组合"], ["H", "H型钢"], ["channel", "槽钢"]]) +
                     pkCell("grade", "钢材牌号", p.grade, "", ["Q235", "Q355", "Q390"]) +
                     pkCell("preset", "常用预设", gCurPr, "", gPrOpts) + '</tr>' +
            (isColdG
              ? ('<tr>' + pkCell("H", "高度 H", p.H, "mm", "num", 10, 80, 500) +
                          pkCell("B", "翼缘 B", p.B, "mm", "num", 5, 30, 200) +
                          pkCell("c", "卷边 c", p.c, "mm", "num", 2, 0, 60) + '</tr>' +
                 '<tr>' + pkCell("t", "壁厚 t", p.t, "mm", "num", 0.2, 1.2, 6.0) +
                          pkCell("lipAngle", "卷边角", p.lipAngle, "°", [[90, "90°直"], [60, "60°斜"], [45, "45°斜"]]) +
                          '<td colspan="3" class="unit" style="text-align:center">有效宽度法自动折减</td></tr>')
              : ('<tr>' + pkCell("H", "高度 H", p.H, "mm", "num", 10, 80, 500) +
                          pkCell("B", "翼缘 B", p.B, "mm", "num", 5, 40, 300) +
                          pkCell("tw", "腹板 tw", p.tw, "mm", "num", 0.5, 3, 25) + '</tr>' +
                 '<tr>' + pkCell("tf", "翼缘 tf", p.tf, "mm", "num", 0.5, 4, 30) +
                          '<td colspan="6" class="unit"></td></tr>')) +
          '</table>' +
        '</div>'
      );
    }

    if (type === "footing") {
      var FT = getFootingEngine();
      if (!FT) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 footing_toolbox.js 模块</span></div></div>'; }
      var fConcOpts = Object.keys(FT.CONC);
      var fRebarOpts = Object.keys(FT.REBAR);
      var fSoilTypeOpts = Object.keys(FT.SOIL_TYPES).map(function (k) { return [k, FT.SOIL_TYPES[k].label]; });
      var fIsBoth = p.loadInputMode === "both";
      var fLayers = Array.isArray(p.soilLayers) ? p.soilLayers : FT.defaultSoilLayers();
      var fIsBotMode = p.soilInputMode === "bottomDepth";
      var fNorm = FT.normalizeSoilLayers(fLayers, p.soilInputMode);
      var fSoilRowsHtml = fLayers.map(function (lay, idx) {
        var normL = fNorm[idx];
        var depthVal = fIsBotMode ? Number(normL.bot.toFixed(2)) : Number(num(lay.h, normL.h).toFixed(2));
        return '<tr data-soil-row="' + idx + '">' +
          '<td class="tbx-idx">' + (idx + 1) + '</td>' +
          '<td><input type="text" class="txt-l" data-soil-k="name" data-soil-i="' + idx + '" value="' + esc(lay.name) + '"/></td>' +
          '<td><select data-soil-k="type" data-soil-i="' + idx + '">' + optList(fSoilTypeOpts, lay.type || "clay") + '</select></td>' +
          '<td><input type="number" step="0.1" min="0.1" max="80" data-soil-k="' + (fIsBotMode ? "bot" : "h") + '" data-soil-i="' + idx + '" value="' + esc(depthVal) + '"/></td>' +
          '<td><input type="number" step="0.1" min="10" max="30" data-soil-k="gamma" data-soil-i="' + idx + '" value="' + esc(lay.gamma) + '"/></td>' +
          '<td><input type="number" step="0.1" min="10" max="32" data-soil-k="gammaSat" data-soil-i="' + idx + '" value="' + esc(lay.gammaSat) + '"/></td>' +
          '<td><input type="number" step="0.5" min="0.5" max="200" data-soil-k="Es" data-soil-i="' + idx + '" value="' + esc(lay.Es) + '"/></td>' +
          '<td><button type="button" class="tbx-row-del" data-soil-del="' + idx + '" title="删除该土层">×</button></td>' +
        '</tr>';
      }).join("");

      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>柱脚荷载与组合（门刚独立基础参数表）</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk" title="抗震组合启用承载力调整系数 ζa (GB 50011 §4.2.3)"><input type="checkbox" data-k="isSeismic"' + (p.isSeismic ? ' checked' : '') + '/>抗震ζa</label>' +
              '<div class="tbx-mini-seg">' +
                '<button type="button" data-set-k="loadInputMode" data-set-v="sls" class="' + (!fIsBoth ? "active" : "") + '">标准放大</button>' +
                '<button type="button" data-set-k="loadInputMode" data-set-v="both" class="' + (fIsBoth ? "active" : "") + '">SLS+ULS</button>' +
              '</div></div></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("Nk", "轴力 Nk", p.Nk, "kN", "num", 20, -2000, 30000) +
                     pkCell("Mxk", "弯矩 Mxk", p.Mxk, "kN·m", "num", 5, -5000, 5000) +
                     pkCell("Myk", "弯矩 Myk", p.Myk, "kN·m", "num", 5, -5000, 5000) + '</tr>' +
            '<tr>' + pkCell("Vxk", "剪力 Vxk", p.Vxk, "kN", "num", 2, -2000, 2000) +
                     pkCell("Vyk", "剪力 Vyk", p.Vyk, "kN", "num", 2, -2000, 2000) +
                     pkCell("loadFactor", "放大系数", p.loadFactor, "", "num", 0.05, 1.0, 2.0) + '</tr>' +
            '<tr>' + pkCell("psiQ", "准永 ψq", p.psiQ, "", "num", 0.05, 0.2, 1.0) +
                     pkCell("Nq", "直输 Nq", p.Nq, "kN", "num", 20, 0, 30000) +
                     pkCell("zetaA", "抗震 ζa", p.zetaA, "", "num", 0.05, 1.0, 1.5) + '</tr>' +
            (fIsBoth
              ? ('<tr>' + pkCell("Nd", "ULS Nd", p.Nd, "kN", "num", 20, -2000, 40000) +
                          pkCell("Mxd", "ULS Mxd", p.Mxd, "kN·m", "num", 5, -8000, 8000) +
                          pkCell("Myd", "ULS Myd", p.Myd, "kN·m", "num", 5, -8000, 8000) + '</tr>' +
                 '<tr>' + pkCell("Vxd", "ULS Vxd", p.Vxd, "kN", "num", 2, -3000, 3000) +
                          pkCell("Vyd", "ULS Vyd", p.Vyd, "kN", "num", 2, -3000, 3000) +
                          '<td colspan="3" class="unit"></td></tr>') : '') +
            '<tr>' + pkCell("extraNk", "附加 Nk", p.extraNk, "kN", "num", 5, 0, 2000) +
                     pkCell("extraMxk", "附加 Mxk", p.extraMxk, "kN·m", "num", 2, -500, 500) +
                     pkCell("extraMyk", "附加 Myk", p.extraMyk, "kN·m", "num", 2, -500, 500) + '</tr>' +
          '</table>' +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>基础几何、埋深与材料</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk"><input type="checkbox" data-k="autoSize"' + (p.autoSize ? ' checked' : '') + '/>自动优选</label>' +
              '<label class="tbx-inline-chk"><input type="checkbox" data-k="autoBar"' + (p.autoBar ? ' checked' : '') + '/>自动配筋</label>' +
            '</div></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("footingType", "基础型式", p.footingType, "", [["stepped", "阶梯型"], ["sloped", "锥型"]]) +
                     pkCell("depth", "埋深 d", p.depth, "m", "num", 0.1, 0.4, 12) +
                     pkCell("groundElev", "地坪标高", p.groundElev, "m", "num", 0.1, -10, 10) + '</tr>' +
            '<tr>' + pkCell("pedTopElev", "短柱顶", p.pedTopElev, "m", "num", 0.05, -5, 5) +
                     pkCell("pedB", "短柱宽 b", p.pedB, "m", "num", 0.05, 0.25, 3.0) +
                     pkCell("pedH", "短柱高 h", p.pedH, "m", "num", 0.05, 0.25, 3.0) + '</tr>' +
            '<tr>' + pkCell("cushionT", "垫层厚", p.cushionT, "mm", "num", 10, 0, 300) +
                     pkCell("gammaG", "平均重度", p.gammaG, "kN/m³", "num", 0.5, 15, 25) +
                     pkCell("allowZeroStress", "零应力区", p.allowZeroStress, "", [["none", "禁脱空"], ["25pct", "≤25%"]]) + '</tr>' +
            (!p.autoSize
              ? ('<tr>' + pkCell("B", "底宽 B", p.B, "m", "num", 0.1, 0.6, 15) +
                          pkCell("L", "底长 L", p.L, "m", "num", 0.1, 0.6, 15) +
                          pkCell("H", "总高 H", p.H, "m", "num", 0.05, 0.3, 4.0) + '</tr>' +
                 '<tr>' + (p.footingType === "sloped" ? pkCell("hEdge", "边缘高", p.hEdge, "m", "num", 0.05, 0.2, 2.0) : pkCell("stepH", "底阶高", p.stepH, "m", "num", 0.05, 0.2, 2.0)) +
                          '<td colspan="6" class="unit"></td></tr>')
              : ('<tr>' + pkCell("minH", "最小高度", p.minH, "m", "num", 0.05, 0.3, 2.0) +
                          pkCell("stepSize", "尺寸模数", p.stepSize, "m", "num", 0.05, 0.05, 0.5) +
                          pkCell("maxAspect", "长宽比≤", p.maxAspect, "", "num", 0.1, 1.0, 5.0) + '</tr>' +
                 '<tr>' + pkCell("maxUtil", "最大利用率", p.maxUtil != null ? p.maxUtil : 0.95, "", "num", 0.05, 0.5, 1.0) +
                          '<td colspan="6" class="unit" style="text-align:left">自动优选目标余量（0.5~1.0，验算限值仍为1.0）</td></tr>')) +
            '<tr>' + pkCell("conc", "混凝土", p.conc, "", fConcOpts) +
                     pkCell("rebar", "受力钢筋", p.rebar, "", fRebarOpts) +
                     pkCell("cover", "保护层 c", p.cover, "mm", "num", 5, 35, 100) + '</tr>' +
            '<tr>' + pkCell("fak", "fak", p.fak, "kPa", "num", 10, 40, 1500) +
                     pkCell("useBearingCorr", "深宽修正", p.useBearingCorr, "", "chk") +
                     pkCell("etaB", "ηb", p.etaB, "", "num", 0.1, 0, 3.0) + '</tr>' +
            (p.useBearingCorr
              ? ('<tr>' + pkCell("etaD", "ηd", p.etaD, "", "num", 0.1, 0, 5.0) +
                          pkCell("gammaM", "上重度γm", p.gammaM, "kN/m³", "num", 0.2, 10, 26) +
                          pkCell("gammaW", "下重度γ", p.gammaW, "kN/m³", "num", 0.2, 10, 26) + '</tr>') : '') +
            (!p.autoBar
              ? ('<tr>' + pkCell("barDX", "B向筋径", p.barDX, "", diaOpts([10, 12, 14, 16, 18, 20, 22, 25])) +
                          pkCell("barSX", "B向间距", p.barSX, "", [100, 120, 140, 150, 180, 200].map(function (s) { return [s, "@" + s]; })) +
                          pkCell("barDY", "L向筋径", p.barDY, "", diaOpts([10, 12, 14, 16, 18, 20, 22, 25])) + '</tr>' +
                 '<tr>' + pkCell("barSY", "L向间距", p.barSY, "", [100, 120, 140, 150, 180, 200].map(function (s) { return [s, "@" + s]; })) +
                          '<td colspan="6" class="unit"></td></tr>') : '') +
          '</table>' +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>沉降计算与土层参数（理正工具箱 · GB 50007 §5.3）</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk"><input type="checkbox" data-k="enableSettlement"' + (p.enableSettlement !== false ? ' checked' : '') + '/>启用沉降计算</label>' +
            '</div></div>' +
          '<table class="tbx-pkpm-grid cols3">' +
            '<tr>' + pkCell("waterDepth", "地下水位", p.waterDepth, "m", "num", 0.2, 0, 50) +
                     pkCell("znMode", "计算深度", p.znMode, "", [["norm", "§5.3.7迭代"], ["simple", "§5.3.8简化"], ["manual", "手动"]]) +
                     pkCell("sAllow", "允许沉降", p.sAllow, "mm", "num", 10, 20, 500) + '</tr>' +
            '<tr>' + pkCell("psiSMode", "经验系数", p.psiSMode, "", [["auto", "表5.3.5"], ["manual", "手动"]]) +
                     (p.znMode === "manual" ? pkCell("znManual", "指定 zn", p.znManual, "m", "num", 0.5, 0.5, 40) : pkCell("adjFactor", "邻基系数", p.adjFactor, "倍", "num", 0.05, 0.8, 2.5)) +
                     (p.psiSMode === "manual" ? pkCell("psiSManual", "手动 ψs", p.psiSManual, "", "num", 0.05, 0.1, 3.0) : pkCell("soilInputMode", "分层录入", p.soilInputMode, "", [["thickness", "按层厚"], ["bottomDepth", "按层底"]])) + '</tr>' +
            (p.psiSMode === "manual"
              ? ('<tr>' + pkCell("soilInputMode", "分层录入", p.soilInputMode, "", [["thickness", "按层厚"], ["bottomDepth", "按层底"]]) +
                          '<td colspan="6" class="unit" style="text-align:center">水位以下按浮重度 γ\'=γsat-10</td></tr>') : '') +
          '</table>' +
          '<div class="tbx-in-tbl-wrap"><table class="tbx-in-tbl"><thead><tr>' +
            '<th>#</th><th>土层名称</th><th>土类</th><th>' + (fIsBotMode ? '层底(m)' : '层厚(m)') + '</th><th>γ</th><th>γsat</th><th>Es(MPa)</th><th></th>' +
          '</tr></thead><tbody>' + fSoilRowsHtml + '</tbody></table></div>' +
          '<div class="tbx-tbl-toolbar">' +
            '<span class="tbx-note-bar" style="padding:0">基岩/Es≥50MPa 自动作为压缩层底界</span>' +
            '<div style="display:flex;gap:5px">' +
              '<button type="button" class="tbx-tbtn" data-soil-add="1">+ 添加土层</button>' +
              '<button type="button" class="tbx-tbtn" data-soil-reset="1">默认地质剖面</button>' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    if (type === "steel_col") {
      var STC = getSteelEngine();
      if (!STC) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 steel_toolbox.js 模块</span></div></div>'; }
      var cCodeOpts = Object.keys(STC.STEEL_CODES).map(function (k) { return [k, STC.STEEL_CODES[k].name + " · " + STC.STEEL_CODES[k].short]; });
      var cSecOpts = Object.keys(STC.SEC_TYPES).map(function (k) { return [k, STC.SEC_TYPES[k].name]; });
      var cGradeOpts = Object.keys(STC.STEEL_GRADES);
      var cEndOpts = Object.keys(STC.COL_END_MODES).map(function (k) { return [k, STC.COL_END_MODES[k].name]; });
      var cSeisOpts = Object.keys(STC.STEEL_COL_SEIS).map(function (k) {
        var si = STC.STEEL_COL_SEIS[k];
        return [k, si.label + (si.reqClass ? (" (≤" + si.reqClass + ")") : "")];
      });
      var ctRef = p.secType === "pipe" || p.secType === "c_cold" || p.secType === "z_cold" ? num(p.t, 10) : Math.max(num(p.tw, 10), num(p.tf, 15));
      var cMatInfo = STC.steelStrength(p.grade, ctRef, p.code);
      var cSteelChip = '<span class="tbx-mat-chip">f=' + cMatInfo.f + ' · fv=' + cMatInfo.fv + ' · εk=' + fx(cMatInfo.epsK, 2) + '</span>';

      var cPresets = (STC.COL_SEC_PRESETS && STC.COL_SEC_PRESETS[p.secType]) || STC.SEC_PRESETS[p.secType] || [];
      var cCurPreset = "";
      for (var cpi = 0; cpi < cPresets.length; cpi++) {
        var cpr = cPresets[cpi];
        var chit = (p.secType === "pipe" && cpr.D === p.D && cpr.t === p.t)
          || ((p.secType === "c_cold" || p.secType === "z_cold") && cpr.H === p.H && cpr.B === p.B && cpr.c === p.c && cpr.t === p.t)
          || ((p.secType === "H" || p.secType === "channel" || p.secType === "box") && cpr.H === p.H && cpr.B === p.B && cpr.tw === p.tw && cpr.tf === p.tf);
        if (chit) { cCurPreset = cpr.id; break; }
      }
      var cPresetOpts = [["", "自定义尺寸"]].concat(cPresets.map(function (pr) { return [pr.id, pr.label]; }));

      var cCanTap = (p.secType === "H" || p.secType === "box");
      var cTapOn = !!(cCanTap && p.isTapered);
      var cTapRowHtml = "";
      if (cTapOn) {
        var cHuse = Number((num(p.H, 300) + (num(p.hEnd, 500) - num(p.H, 300)) * clamp(num(p.taperPos, 0.5), 0, 1)).toFixed(0));
        var cTanA = Math.abs(num(p.hEnd, 500) - num(p.H, 300)) / (Math.max(0.5, num(p.Hcol, 4.5)) * 1000);
        cTapRowHtml =
          '<div class="tbx-fgrid4">' +
            numField("hEnd", "柱顶 H₂", p.hEnd != null ? p.hEnd : 500, "mm", 10, 80, 2500) +
            selField("taperPos", "验算站位", [[0, "0.00 柱底 H₁"], [0.25, "0.25 1/4柱高"], [0.5, "0.50 柱中"], [0.75, "0.75 3/4柱高"], [1, "1.00 柱顶 H₂"]], p.taperPos != null ? p.taperPos : 0.5, "span2") +
            '<div class="tbx-field"><span>变截面概要</span><span class="tbx-mat-chip" style="height:24px;display:inline-flex;align-items:center;justify-content:center">H=' + cHuse + ' · α=' + fx(cTanA, 3) + '</span></div>' +
          '</div>';
      }
      var cDimRowHtml = "";
      if (p.secType === "pipe") {
        cDimRowHtml =
          '<div class="tbx-fgrid4">' +
            numField("D", "外径 D", p.D, "mm", 5, 40, 2000, "span2") +
            numField("t", "壁厚 t", p.t, "mm", 0.5, 2, 80, "span2") +
          '</div>';
      } else if (p.secType === "c_cold" || p.secType === "z_cold") {
        cDimRowHtml =
          '<div class="tbx-fgrid4">' +
            numField("H", "截面高 H", p.H, "mm", 10, 60, 600) +
            numField("B", "翼缘宽 B", p.B, "mm", 5, 30, 250) +
            numField("c", "卷边长 c", p.c, "mm", 2, 0, 80) +
            numField("t", "壁厚 t", p.t, "mm", 0.2, 1.0, 12) +
          '</div>';
      } else {
        cDimRowHtml =
          '<div class="tbx-fgrid4">' +
            numField("H", cTapOn ? "柱底 H₁" : "截面高 H", p.H, "mm", 10, 80, 2500) +
            numField("B", "翼缘宽 B", p.B, "mm", 10, 40, 1500) +
            numField("tw", "腹板 tw", p.tw, "mm", 0.5, 3, 100) +
            numField("tf", "翼缘 tf", p.tf, "mm", 0.5, 4, 120) +
          '</div>' + cTapRowHtml;
      }

      var isFrameX = p.endModeX === "sway_frame" || p.endModeX === "nonsway_frame";
      var isFrameY = p.endModeY === "sway_frame" || p.endModeY === "nonsway_frame";
      var isDirectX = p.endModeX === "direct";
      var isDirectY = p.endModeY === "direct";
      var isBetaAuto = p.betaMode !== "manual";
      var hcNow = Math.max(0.5, num(p.Hcol, 4.5));
      var muXPreview = isFrameX ? STC.solveFrameMuAppendixE(p.K1x, p.K2x, p.endModeX === "sway_frame")
        : (isDirectX ? (num(p.l0xDirect, hcNow) / hcNow) : ((STC.COL_END_MODES[p.endModeX] && STC.COL_END_MODES[p.endModeX].mu) || 1.0));
      var muYPreview = isFrameY ? STC.solveFrameMuAppendixE(p.K1y, p.K2y, p.endModeY === "sway_frame")
        : (isDirectY ? (num(p.l0yDirect, hcNow) / hcNow) : ((STC.COL_END_MODES[p.endModeY] && STC.COL_END_MODES[p.endModeY].mu) || 1.0));
      var l0xShow = Number((muXPreview * hcNow).toFixed(2));
      var l0yShow = Number((muYPreview * hcNow).toFixed(2));
      var cQuickEndOpts = [
        ["direct", "直接输入 l₀"],
        ["sway_frame", "有侧移框架 (弹窗算μ)"],
        ["nonsway_frame", "无侧移框架 (弹窗算μ)"],
        ["pin_pin", "两端铰接 μ=1.00"],
        ["fix_pin", "下固上铰 μ=0.70"],
        ["fix_free", "下固上自由 μ=2.00"],
        ["fix_fix", "两端固结 μ=0.50"],
        ["fix_slide", "下固上定向 μ=1.00"]
      ];

      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>柱设计内力与几何高度</span><span class="tbx-mat-chip">压+拉- · 双向压弯</span></div>' +
          '<div class="tbx-fgrid4">' +
            numField("N", "轴力 N(压+)", p.N, "kN", 50, -30000, 50000) +
            numField("Mx", "强轴 Mx", p.Mx, "kN·m", 10, -20000, 20000) +
            numField("My", "弱轴 My", p.My, "kN·m", 5, -15000, 15000) +
            numField("T", "扭矩 T", p.T, "kN·m", 1, -5000, 5000) +
          '</div>' +
          '<div class="tbx-fgrid4">' +
            numField("Vy", "强轴剪 Vy", p.Vy, "kN", 5, -10000, 10000) +
            numField("Vx", "弱轴剪 Vx", p.Vx, "kN", 5, -10000, 10000) +
            numField("Hcol", "柱高 Hc", p.Hcol, "m", 0.2, 0.5, 40) +
            selField("seisGrade", "抗震等级", cSeisOpts, p.seisGrade) +
          '</div>' +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>计算长度 l₀（直接输入或弹窗按梁柱自动算 μ）</span><span class="tbx-mat-chip">μx=' + fx(muXPreview, 2) + ' · μy=' + fx(muYPreview, 2) + '</span></div>' +
          '<div class="tbx-l0-row">' +
            numField("l0xDirect", "强轴 l₀x", l0xShow, "m", 0.1, 0.3, 60) +
            selField("endModeX", "强轴方式", cQuickEndOpts, p.endModeX) +
            '<button type="button" class="tbx-mu-btn" data-open-mu="x" title="输入上柱、下柱与左右梁截面跨度，按 GB 50017 附录E 自动计算 μx 与 l₀x">算 μx (梁柱)</button>' +
          '</div>' +
          '<div class="tbx-l0-row">' +
            numField("l0yDirect", "弱轴 l₀y", l0yShow, "m", 0.1, 0.3, 60) +
            selField("endModeY", "弱轴方式", cQuickEndOpts, p.endModeY) +
            '<button type="button" class="tbx-mu-btn" data-open-mu="y" title="输入上柱、下柱与左右梁截面跨度，按 GB 50017 附录E 自动计算 μy 与 l₀y">算 μy (梁柱)</button>' +
          '</div>' +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>规范、柱截面类型与规格</span>' +
            '<div class="tbx-head-right">' +
              (cCanTap ? '<label class="tbx-inline-chk" title="启用楔形变截面钢柱（GB 51022 §7.1.2/§7.1.5）"><input type="checkbox" data-k="isTapered"' + (p.isTapered ? ' checked' : '') + '/>变截面</label>' : '') +
              cSteelChip +
            '</div></div>' +
          '<div class="tbx-fgrid4">' +
            selField("code", "设计规范", cCodeOpts, p.code, "span2") +
            selField("secType", "截面类型", cSecOpts, p.secType) +
            selField("grade", "钢材牌号", cGradeOpts, p.grade) +
          '</div>' +
          '<div class="tbx-fgrid4">' +
            selField("preset", "常用柱型钢", cPresetOpts, cCurPreset, "span2") +
            selField("lamLim", "静力限值 [λ]", [[120, "120 重要柱"], [150, "150 常规压杆"], [180, "180 门刚柱"], [200, "200 轻钢次柱"]], p.lamLim, "span2") +
          '</div>' +
          cDimRowHtml +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>等效弯矩 βm 与抗震选项</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk" title="按规范截面等级考虑塑性发展系数 γx/γy"><input type="checkbox" data-k="usePlastic"' + (p.usePlastic ? ' checked' : '') + '/>塑性 γ</label>' +
              '<label class="tbx-inline-chk" title="抗震组合启用承载力抗震调整系数 γRE (0.80/0.75)"><input type="checkbox" data-k="useSeisGammaRE"' + (p.useSeisGammaRE !== false ? ' checked' : '') + '/>抗震 γRE</label>' +
            '</div></div>' +
          '<div class="tbx-fgrid4">' +
            selField("betaMode", "βm 取值方式", [["auto", "按侧移/端弯矩比自动"], ["manual", "手动指定 βmx/βmy"]], p.betaMode, "span2") +
            (isBetaAuto
              ? (numField("psiX", "强轴端弯比 ψx", p.psiX, "", 0.1, -1, 1) + numField("psiY", "弱轴端弯比 ψy", p.psiY, "", 0.1, -1, 1))
              : (selField("betaMx", "强轴 βmx", [[0.65, "0.65 反弯"], [0.85, "0.85 常规"], [1.0, "1.00 有侧移"]], p.betaMx) + selField("betaMy", "弱轴 βmy", [[0.65, "0.65 反弯"], [0.85, "0.85 常规"], [1.0, "1.00 有侧移"]], p.betaMy))) +
          '</div>' +
        '</div>'
      );
    }

    if (type === "steel") {
      var ST = getSteelEngine();
      if (!ST) { return '<div class="tbx-group"><div class="tbx-group-head"><span>缺少 steel_toolbox.js 模块</span></div></div>'; }
      var codeOpts = Object.keys(ST.STEEL_CODES).map(function (k) { return [k, ST.STEEL_CODES[k].name + " · " + ST.STEEL_CODES[k].short]; });
      var secOpts = Object.keys(ST.SEC_TYPES).map(function (k) { return [k, ST.SEC_TYPES[k].name]; });
      var gradeOpts = Object.keys(ST.STEEL_GRADES);
      var tRef = p.secType === "pipe" || p.secType === "c_cold" || p.secType === "z_cold" ? num(p.t, 6) : Math.max(num(p.tw, 8), num(p.tf, 12));
      var matInfo = ST.steelStrength(p.grade, tRef, p.code);
      var steelChip = '<span class="tbx-mat-chip">f=' + matInfo.f + ' · fv=' + matInfo.fv + ' · εk=' + fx(matInfo.epsK, 2) + '</span>';

      // 匹配当前规格预设（如无完全一致则显示自定义）
      var presets = ST.SEC_PRESETS[p.secType] || [];
      var curPreset = "";
      for (var pi = 0; pi < presets.length; pi++) {
        var pr = presets[pi];
        var hit = (p.secType === "pipe" && pr.D === p.D && pr.t === p.t)
          || ((p.secType === "c_cold" || p.secType === "z_cold") && pr.H === p.H && pr.B === p.B && pr.c === p.c && pr.t === p.t)
          || ((p.secType === "H" || p.secType === "channel" || p.secType === "box") && pr.H === p.H && pr.B === p.B && pr.tw === p.tw && pr.tf === p.tf);
        if (hit) { curPreset = pr.id; break; }
      }
      var presetOpts = [["", "自定义尺寸"]].concat(presets.map(function (pr) { return [pr.id, pr.label]; }));

      var sCanTap = (p.secType === "H" || p.secType === "box");
      var sTapOn = !!(sCanTap && p.isTapered);
      var sTapRowHtml = "";
      if (sTapOn) {
        var sLmem = Math.max(0.2, num(p.Lmem, num(p.l0x, 6.0)));
        var sHuse = Number((num(p.H, 400) + (num(p.hEnd, 600) - num(p.H, 400)) * clamp(num(p.taperPos, 0.5), 0, 1)).toFixed(0));
        var sTanA = Math.abs(num(p.hEnd, 600) - num(p.H, 400)) / (sLmem * 1000);
        sTapRowHtml =
          '<div class="tbx-fgrid4">' +
            numField("hEnd", "末端 H₂", p.hEnd != null ? p.hEnd : 600, "mm", 10, 80, 2500) +
            numField("Lmem", "构件长 L", sLmem, "m", 0.2, 0.3, 60) +
            selField("taperPos", "验算站位", [[0, "0.00 起端 H₁"], [0.25, "0.25 1/4跨"], [0.5, "0.50 跨中"], [0.75, "0.75 3/4跨"], [1, "1.00 末端 H₂"]], p.taperPos != null ? p.taperPos : 0.5) +
            '<div class="tbx-field"><span>变截面概要</span><span class="tbx-mat-chip" style="height:24px;display:inline-flex;align-items:center;justify-content:center">H=' + sHuse + ' · α=' + fx(sTanA, 3) + '</span></div>' +
          '</div>';
      }
      var dimRowHtml = "";
      if (p.secType === "pipe") {
        dimRowHtml =
          '<div class="tbx-fgrid4">' +
            numField("D", "外径 D", p.D, "mm", 5, 40, 2000, "span2") +
            numField("t", "壁厚 t", p.t, "mm", 0.5, 1.5, 80, "span2") +
          '</div>';
      } else if (p.secType === "c_cold" || p.secType === "z_cold") {
        dimRowHtml =
          '<div class="tbx-fgrid4">' +
            numField("H", "截面高 H", p.H, "mm", 10, 60, 600) +
            numField("B", "翼缘宽 B", p.B, "mm", 5, 30, 250) +
            numField("c", "卷边长 c", p.c, "mm", 2, 0, 80) +
            numField("t", "壁厚 t", p.t, "mm", 0.2, 1.0, 12) +
          '</div>';
      } else {
        dimRowHtml =
          '<div class="tbx-fgrid4">' +
            numField("H", sTapOn ? "起端 H₁" : "截面高 H", p.H, "mm", 10, 80, 2500) +
            numField("B", "翼缘宽 B", p.B, "mm", 10, 40, 1200) +
            numField("tw", "腹板 tw", p.tw, "mm", 0.5, 2, 80) +
            numField("tf", "翼缘 tf", p.tf, "mm", 0.5, 3, 100) +
          '</div>' + sTapRowHtml;
      }

      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>设计内力与计算长度</span><span class="tbx-mat-chip">压+拉- · 直接内力</span></div>' +
          '<div class="tbx-fgrid4">' +
            numField("N", "轴力 N(压+)", p.N, "kN", 10, -20000, 20000) +
            numField("Mx", "强轴 Mx", p.Mx, "kN·m", 10, -20000, 20000) +
            numField("My", "弱轴 My", p.My, "kN·m", 5, -10000, 10000) +
            numField("T", "扭矩 T", p.T, "kN·m", 1, -5000, 5000) +
          '</div>' +
          '<div class="tbx-fgrid4">' +
            numField("Vy", "腹板剪 Vy", p.Vy, "kN", 5, -10000, 10000) +
            numField("Vx", "翼缘剪 Vx", p.Vx, "kN", 5, -10000, 10000) +
            numField("l0x", "面内 l₀x", p.l0x, "m", 0.2, 0.3, 40) +
            numField("l0y", "面外 l₀y", p.l0y, "m", 0.2, 0.3, 40) +
          '</div>' +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>规范、截面类型与尺寸</span>' +
            '<div class="tbx-head-right">' +
              (sCanTap ? '<label class="tbx-inline-chk" title="启用楔形变截面钢梁（GB 51022 §7.1.2/§7.1.5）"><input type="checkbox" data-k="isTapered"' + (p.isTapered ? ' checked' : '') + '/>变截面</label>' : '') +
              steelChip +
            '</div></div>' +
          '<div class="tbx-fgrid4">' +
            selField("code", "设计规范", codeOpts, p.code, "span2") +
            selField("secType", "截面类型", secOpts, p.secType) +
            selField("grade", "钢材牌号", gradeOpts, p.grade) +
          '</div>' +
          dimRowHtml +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>规格预设与稳定系数</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk" title="按规范截面等级考虑塑性发展系数 γx/γy"><input type="checkbox" data-k="usePlastic"' + (p.usePlastic ? ' checked' : '') + '/>塑性发展 γ</label>' +
            '</div></div>' +
          '<div class="tbx-fgrid4">' +
            selField("preset", "常用型钢", presetOpts, curPreset) +
            selField("betaMx", "等效弯矩 βm", [[0.65, "0.65 端弯反弯"], [0.85, "0.85 均布/常见"], [1.0, "1.00 保守/悬臂"]], p.betaMx) +
            selField("betaB", "侧扭系数 βb", [[1.0, "1.00 纯弯"], [1.07, "1.07 均布上翼"], [1.13, "1.13 均布形心"], [1.3, "1.30 跨中集中"]], p.betaB) +
            selField("lamLim", "长细比 [λ]", [[150, "150 钢构压杆"], [180, "180 门刚斜梁"], [200, "200 冷弯/次梁"], [220, "220 门刚隅撑"], [250, "250 压弯次构件"], [300, "300 拉杆/轻构"]], p.lamLim) +
          '</div>' +
        '</div>'
      );
    }

    var cc = concOf(p.conc), rb = rebarOf(p.rebar);
    var matChip = '<span class="tbx-mat-chip">fc=' + cc.fc + ' · ft=' + cc.ft + ' · fy=' + rb.fy + '</span>';

    if (type === "beam") {
      var isLoad = p.inputMode === "load";
      var bDiaOpts = diaOpts(BEAM_DIAS);
      var bRangeDias = filterDias(BEAM_DIAS, p.minDia, p.maxDia);
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>荷载与弯矩</span>' +
            '<div class="tbx-head-right">' +
              (isLoad ? '<label class="tbx-inline-chk"><input type="checkbox" data-k="autoSW"' + (p.autoSW ? ' checked' : '') + '/>计自重</label>' : '') +
              '<div class="tbx-mini-seg">' +
                '<button type="button" data-set-k="inputMode" data-set-v="load" class="' + (isLoad ? "active" : "") + '">按荷载</button>' +
                '<button type="button" data-set-k="inputMode" data-set-v="force" class="' + (!isLoad ? "active" : "") + '">输内力</button>' +
              '</div></div></div>' +
          (isLoad ? (
            '<div class="tbx-fgrid4">' +
              selField("bc", "支承形式", BEAM_BC_OPTS, p.bc, "span2") +
              (p.bc === "continuous"
                ? selField("spans", "跨数", [[2, "2跨"], [3, "3跨"], [4, "4跨"], [5, "5跨"]], p.spans)
                : numField("l0", "跨度 l₀", p.l0, "m", 0.1, 0.5, 30)) +
              numField("psiQ", "准永久 ψq", p.psiQ, "", 0.05, 0, 1.0) +
            '</div>' +
            (p.bc === "continuous" ? (function () {
              var nSp = clamp(Math.round(num(p.spans, 3)), 2, 5);
              var arrL = Array.isArray(p.spanLengths) ? p.spanLengths : [];
              var cells = [];
              for (var si = 0; si < nSp; si++) {
                var lv = arrL[si] != null ? arrL[si] : (p.l0 || 6);
                cells.push('<label class="tbx-field"><span>跨' + (si + 1) + ' <em>m</em></span>' +
                  '<input type="number" data-span-idx="' + si + '" value="' + esc(lv) + '" step="0.1" min="0.5" max="30"/></label>');
              }
              return '<div class="tbx-fgrid-spans" style="grid-template-columns:repeat(' + nSp + ',minmax(0,1fr))">' + cells.join("") + '</div>';
            })() : '') +
            '<div class="tbx-fgrid4">' +
              numField("gk", "恒载 gk", p.gk, "kN/m", 0.5, 0, 500) +
              numField("qk", "活载 qk", p.qk, "kN/m", 0.5, 0, 500) +
              numField("Pk", "集中 Pk", p.Pk, "kN", 1, 0, 2000) +
              '<div class="tbx-dual-inline">' +
                numField("gammaG", "γG", p.gammaG, "", 0.05, 1.0, 2.0) +
                numField("gammaQ", "γQ", p.gammaQ, "", 0.05, 1.0, 2.0) +
              '</div>' +
            '</div>'
          ) : (
            '<div class="tbx-fgrid4">' +
              numField("Md", "弯矩 M", p.Md, "kN·m", 5, 0, 10000) +
              numField("Mk", "标准 Mk", p.Mk, "kN·m", 5, 0, 10000) +
              numField("Mq", "准永 Mq", p.Mq, "kN·m", 5, 0, 10000) +
              numField("Vd", "剪力 V", p.Vd, "kN", 5, 0, 5000) +
            '</div>' +
            '<div class="tbx-fgrid4">' +
              numField("l0", "跨度 l₀", p.l0, "m", 0.1, 0.5, 30) +
            '</div>'
          )) +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>截面与材料</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk"><input type="checkbox" data-k="useT"' + (p.useT ? ' checked' : '') + '/>T形翼缘</label>' +
              ((p.seismic && p.seismic !== "none") ? ('<label class="tbx-inline-chk" title="按 GB 50011 §6.3.3 梁端塑性铰区控制受压区高度（一级≤0.25h0，二/三级≤0.35h0）"><input type="checkbox" data-k="isEndZone"' + (p.isEndZone !== false ? ' checked' : '') + '/>梁端截面</label>') : '') +
              matChip +
            '</div></div>' +
          '<div class="tbx-fgrid4">' +
            numField("b", "梁宽 b", p.b, "mm", 50, 100, 2000) +
            numField("h", "梁高 h", p.h, "mm", 50, 150, 3000) +
            numField("c", "保护层 c", p.c, "mm", 5, 15, 70) +
            selField("conc", "混凝土", CONC_OPTS, p.conc) +
          '</div>' +
          (p.useT ? (
            '<div class="tbx-fgrid4">' +
              numField("bf", "翼缘宽 bf\'", p.bf, "mm", 50, p.b, 4000, "span2") +
              numField("hf", "翼缘厚 hf\'", p.hf, "mm", 10, 50, 500, "span2") +
            '</div>'
          ) : '') +
          '<div class="tbx-fgrid4">' +
            selField("rebar", "纵筋牌号", REBAR_OPTS, p.rebar) +
            selField("stirrupGrade", "箍筋牌号", ["HPB300", "HRB400"], p.stirrupGrade) +
            selField("env", "环境类别", ENV_OPTS, p.env) +
            selField("seismic", "抗震等级", SEISMIC_OPTS, p.seismic || "none") +
          '</div>' +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>选筋范围与限值</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk"><input type="checkbox" data-k="autoBar"' + (p.autoBar ? ' checked' : '') + '/>自动</label>' +
              (p.autoBar ? (
                '<label class="tbx-inline-chk" title="自动选筋时增配纵筋直至满足挠度限值"><input type="checkbox" data-k="satisfyDefl"' + (p.satisfyDefl ? ' checked' : '') + '/>满足挠度</label>' +
                '<label class="tbx-inline-chk" title="自动选筋时优选直径与根数直至满足裂缝限值"><input type="checkbox" data-k="satisfyCrack"' + (p.satisfyCrack ? ' checked' : '') + '/>满足裂缝</label>'
              ) : '') +
            '</div></div>' +
          '<div class="tbx-fgrid4">' +
            selField("minDia", "最小直径", bDiaOpts, p.minDia) +
            selField("maxDia", "最大直径", bDiaOpts, p.maxDia) +
            selField("deflDenom", "挠度限值", [[200, "l₀/200"], [250, "l₀/250"], [300, "l₀/300"], [400, "l₀/400"]], p.deflDenom) +
            selField("wLim", "裂缝限值", [[0.20, "0.20mm"], [0.30, "0.30mm"], [0.40, "0.40mm"]], p.wLim) +
          '</div>' +
          (!p.autoBar ? (
            '<div class="tbx-fgrid4">' +
              selField("barDia", "受拉直径", diaOpts(bRangeDias.indexOf(p.barDia) >= 0 ? bRangeDias : BEAM_DIAS), p.barDia) +
              numField("barNum", "受拉根数", p.barNum, "根", 1, 2, 36) +
              selField("compDia", "受压直径", bDiaOpts, p.compDia) +
              numField("compNum", "受压根数", p.compNum, "根", 1, 2, 36) +
            '</div>'
          ) : '') +
        '</div>'
      );
    }

    if (type === "slab") {
      var isTwo = p.slabType === "twoway";
      var isLoadS = p.inputMode === "load";
      var sDiaOpts = diaOpts(SLAB_DIAS);
      var sRangeDias = filterDias(SLAB_DIAS, p.minDia, p.maxDia);
      return (
        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>板型与荷载</span>' +
            '<div class="tbx-head-right">' +
              (isLoadS ? '<label class="tbx-inline-chk"><input type="checkbox" data-k="autoSW"' + (p.autoSW ? ' checked' : '') + '/>计自重</label>' : '') +
              '<div class="tbx-mini-seg">' +
                '<button type="button" data-set-k="slabType" data-set-v="twoway" class="' + (isTwo ? "active" : "") + '">双向板</button>' +
                '<button type="button" data-set-k="slabType" data-set-v="oneway" class="' + (!isTwo ? "active" : "") + '">单向板</button>' +
              '</div>' +
              '<div class="tbx-mini-seg">' +
                '<button type="button" data-set-k="inputMode" data-set-v="load" class="' + (isLoadS ? "active" : "") + '">荷载</button>' +
                '<button type="button" data-set-k="inputMode" data-set-v="force" class="' + (!isLoadS ? "active" : "") + '">内力</button>' +
              '</div></div></div>' +
          (isLoadS ? (
            '<div class="tbx-fgrid4">' +
              (isTwo ? selField("bcTwoWay", "边界预设（图上可点）", SLAB_BC_OPTS, p.bcTwoWay, "span2") : selField("bcOneWay", "支承条件", ONEWAY_BC_OPTS, p.bcOneWay, "span2")) +
              numField("lx", isTwo ? "短跨 lx" : "跨度 l₀", p.lx, "m", 0.1, 0.5, 15) +
              (isTwo ? numField("ly", "长跨 ly", p.ly, "m", 0.1, 0.5, 20) : numField("h", "板厚 h", p.h, "mm", 10, 60, 400)) +
            '</div>' +
            '<div class="tbx-fgrid4">' +
              (isTwo ? numField("h", "板厚 h", p.h, "mm", 10, 60, 400) : ('<div class="tbx-dual-inline">' + numField("gammaG", "γG", p.gammaG, "", 0.05, 1.0, 2.0) + numField("gammaQ", "γQ", p.gammaQ, "", 0.05, 1.0, 2.0) + '</div>')) +
              numField("gk", "恒载 gk", p.gk, "kN/m²", 0.2, 0, 50) +
              numField("qk", "活载 qk", p.qk, "kN/m²", 0.2, 0, 50) +
              numField("psiQ", "准永久 ψq", p.psiQ, "", 0.05, 0, 1.0) +
            '</div>'
          ) : (
            '<div class="tbx-fgrid4">' +
              numField("lx", "跨度 lx", p.lx, "m", 0.1, 0.5, 15) +
              numField("h", "板厚 h", p.h, "mm", 10, 60, 400) +
              numField("Mxd", "Mx设计", p.Mxd, "kN·m", 0.5, 0, 300) +
              numField("Vd", "剪力 V", p.Vd, "kN/m", 1, 0, 200) +
            '</div>' +
            '<div class="tbx-fgrid4">' +
              numField("Mxk", "Mx标准", p.Mxk, "kN·m", 0.5, 0, 300) +
              numField("Mxq", "Mx准永", p.Mxq, "kN·m", 0.5, 0, 300) +
              (isTwo ? numField("Myd", "My设计", p.Myd, "kN·m", 0.5, 0, 300) : '<div></div>') +
            '</div>'
          )) +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>材料与环境</span>' + matChip + '</div>' +
          '<div class="tbx-fgrid4">' +
            selField("conc", "混凝土", CONC_OPTS, p.conc) +
            selField("rebar", "受力筋", REBAR_OPTS, p.rebar) +
            numField("c", "保护层 c", p.c, "mm", 5, 10, 50) +
            selField("env", "环境类别", ENV_OPTS, p.env) +
          '</div>' +
        '</div>' +

        '<div class="tbx-group">' +
          '<div class="tbx-group-head"><span>选筋范围与限值</span>' +
            '<div class="tbx-head-right">' +
              '<label class="tbx-inline-chk"><input type="checkbox" data-k="autoBar"' + (p.autoBar ? ' checked' : '') + '/>自动</label>' +
              (p.autoBar ? (
                '<label class="tbx-inline-chk" title="自动选筋时加密/增大板筋直至满足挠度限值"><input type="checkbox" data-k="satisfyDefl"' + (p.satisfyDefl ? ' checked' : '') + '/>满足挠度</label>' +
                '<label class="tbx-inline-chk" title="自动选筋时优选小直径密排板筋直至满足裂缝限值"><input type="checkbox" data-k="satisfyCrack"' + (p.satisfyCrack ? ' checked' : '') + '/>满足裂缝</label>'
              ) : '') +
            '</div></div>' +
          '<div class="tbx-fgrid4">' +
            selField("minDia", "最小直径", sDiaOpts, p.minDia) +
            selField("maxDia", "最大直径", sDiaOpts, p.maxDia) +
            selField("deflDenom", "挠度限值", [[200, "lx/200"], [250, "lx/250"], [300, "lx/300"]], p.deflDenom) +
            selField("wLim", "裂缝限值", [[0.20, "0.20mm"], [0.30, "0.30mm"], [0.40, "0.40mm"]], p.wLim) +
          '</div>' +
          (!p.autoBar ? (
            '<div class="tbx-fgrid2">' +
              selField("barDia", "X向主筋直径", diaOpts(sRangeDias.indexOf(p.barDia) >= 0 ? sRangeDias : SLAB_DIAS), p.barDia) +
              selField("barSp", "X向主筋间距", [80, 100, 120, 140, 150, 160, 180, 200, 220, 250].map(function (s) { return [s, "@" + s + " mm"]; }), p.barSp) +
            '</div>'
          ) : '') +
        '</div>'
      );
    }

    // Column（双向弯矩 + 双向剪力 + 四边自动/手动纵筋）
    var isForceC = p.inputMode === "force";
    var cDiaOpts = diaOpts(COL_DIAS);
    return (
      '<div class="tbx-group">' +
        '<div class="tbx-group-head"><span>柱双向控制内力（压+拉-）</span>' +
          '<div class="tbx-mini-seg">' +
            '<button type="button" data-set-k="inputMode" data-set-v="force" class="' + (isForceC ? "active" : "") + '">输内力</button>' +
            '<button type="button" data-set-k="inputMode" data-set-v="load" class="' + (!isForceC ? "active" : "") + '">恒活组合</button>' +
          '</div></div>' +
        (isForceC ? (
          '<div class="tbx-fgrid4">' +
            numField("Nd", "轴力 N", p.Nd, "kN", 20, -20000, 50000) +
            numField("Mxd", "弯矩 Mx", p.Mxd, "kN·m", 10, 0, 10000) +
            numField("Myd", "弯矩 My", p.Myd, "kN·m", 10, 0, 10000) +
            numField("Vyd", "剪力 Vy", p.Vyd, "kN", 5, 0, 5000) +
          '</div>' +
          '<div class="tbx-fgrid4">' +
            numField("Vxd", "剪力 Vx", p.Vxd, "kN", 5, 0, 5000) +
            numField("Nk", "标准 Nk", p.Nk, "kN", 20, -20000, 50000) +
            numField("Mxk", "标准 Mxk", p.Mxk, "kN·m", 10, 0, 10000) +
            numField("Myk", "标准 Myk", p.Myk, "kN·m", 10, 0, 10000) +
          '</div>' +
          '<div class="tbx-fgrid4">' +
            numField("H0", "柱净高 H₀", p.H0, "m", 0.1, 1.0, 20) +
            numField("muLx", "X长系 μlx", p.muLx, "", 0.05, 0.5, 2.5) +
            numField("muLy", "Y长系 μly", p.muLy, "", 0.05, 0.5, 2.5) +
            selField("seismic", "抗震等级", SEISMIC_OPTS, p.seismic) +
          '</div>'
        ) : (
          '<div class="tbx-fgrid4">' +
            numField("Ng", "恒轴 NG", p.Ng, "kN", 20, -10000, 30000) +
            numField("Mxg", "恒 MxG", p.Mxg, "kN·m", 5, 0, 5000) +
            numField("Myg", "恒 MyG", p.Myg, "kN·m", 5, 0, 5000) +
            numField("Vyg", "恒 VyG", p.Vyg, "kN", 5, 0, 3000) +
          '</div>' +
          '<div class="tbx-fgrid4">' +
            numField("Nq", "活轴 NQ", p.Nq, "kN", 20, -10000, 30000) +
            numField("Mxq", "活 MxQ", p.Mxq, "kN·m", 5, 0, 5000) +
            numField("Myq", "活 MyQ", p.Myq, "kN·m", 5, 0, 5000) +
            numField("Vyq", "活 VyQ", p.Vyq, "kN", 5, 0, 3000) +
          '</div>' +
          '<div class="tbx-fgrid4">' +
            numField("Vxg", "恒 VxG", p.Vxg, "kN", 5, 0, 3000) +
            numField("Vxq", "活 VxQ", p.Vxq, "kN", 5, 0, 3000) +
            numField("H0", "净高 H₀", p.H0, "m", 0.1, 1.0, 20) +
            selField("seismic", "抗震等级", SEISMIC_OPTS, p.seismic) +
          '</div>'
        )) +
      '</div>' +

      '<div class="tbx-group">' +
        '<div class="tbx-group-head"><span>柱截面与材料</span>' + matChip + '</div>' +
        '<div class="tbx-fgrid4">' +
          numField("b", "柱宽 b(X)", p.b, "mm", 50, 200, 2500) +
          numField("h", "柱高 h(Y)", p.h, "mm", 50, 200, 2500) +
          numField("c", "保护层 c", p.c, "mm", 5, 15, 70) +
          selField("conc", "混凝土", CONC_OPTS, p.conc) +
        '</div>' +
        '<div class="tbx-fgrid4">' +
          selField("rebar", "纵筋牌号", REBAR_OPTS, p.rebar) +
          selField("stirrupGrade", "箍筋牌号", ["HPB300", "HRB400"], p.stirrupGrade) +
          selField("env", "环境类别", ENV_OPTS, p.env, "span2") +
        '</div>' +
      '</div>' +

      '<div class="tbx-group">' +
        '<div class="tbx-group-head"><span>四边纵筋配置与限值</span>' +
          '<div class="tbx-head-right">' +
            '<label class="tbx-inline-chk" title="勾选自动按三维 PMM 包络最优生成四边纵筋；取消即可手动调整角筋与B/H边筋"><input type="checkbox" data-k="autoBar"' + (p.autoBar ? ' checked' : '') + '/>自动生成</label>' +
            (p.autoBar ? (
              '<label class="tbx-inline-chk" title="自动选筋时增配纵筋以满足侧向挠度限值"><input type="checkbox" data-k="satisfyDefl"' + (p.satisfyDefl ? ' checked' : '') + '/>满足挠度</label>' +
              '<label class="tbx-inline-chk" title="自动选筋时优选直径与根数以满足裂缝限值"><input type="checkbox" data-k="satisfyCrack"' + (p.satisfyCrack ? ' checked' : '') + '/>满足裂缝</label>'
            ) : '') +
          '</div></div>' +
        '<div class="tbx-fgrid4">' +
          selField("minDia", "最小直径", cDiaOpts, p.minDia) +
          selField("maxDia", "最大直径", cDiaOpts, p.maxDia) +
          selField("wLim", "裂缝限值", [[0.20, "0.20mm"], [0.30, "0.30mm"], [0.40, "0.40mm"]], p.wLim, "span2") +
        '</div>' +
        (!p.autoBar ? (
          '<div class="tbx-fgrid4">' +
            selField("cornerDia", "角筋直径", cDiaOpts, p.cornerDia) +
            selField("sideDia", "边筋直径", cDiaOpts, p.sideDia) +
            numField("nx", "B边根数", p.nx, "含角", 1, 2, 12) +
            numField("ny", "H边根数", p.ny, "含角", 1, 2, 12) +
          '</div>'
        ) : '') +
      '</div>'
    );
  }

  /* ==================== 9. 交互挂载器 ==================== */

  function mount(container, hooks) {
    if (!container) { return null; }
    hooks = hooks || {};
    var code0 = (hooks.getCodeConc && hooks.getCodeConc()) || "GB50010-2010";
    var ST = getSteelEngine();
    var FT0 = getFootingEngine();
    var PK0 = getPkpmEngine();
    var STR0 = getStairEngine();
    var RW0 = getRetainingWallEngine();
    var EC0 = getEmbedCorbelEngine();
    var SC0 = getSteelConnEngine();
    var PC0 = getPileCapEngine();
    var RB0 = getRetroBondEngine();
    var RS0 = getRetroSectionEngine();
    var state = {
      type: "beam",
      calcMode: "simple",   // 'simple' | 'detail'
      svgView: "both",      // 'both' | 'elev' | 'sec'
      colLeftView: "pm",    // 'pm' | 'mxmy' | 'elev'
      leftPct: 47,
      params: {
        beam: defaultBeamParams(code0),
        slab: defaultSlabParams(code0),
        column: defaultColParams(code0),
        steel: ST ? ST.defaultSteelParams("GB50017-2017") : null,
        steel_col: ST ? ST.defaultSteelColParams("GB50017-2017") : null,
        footing: FT0 ? FT0.defaultFootingParams(code0) : null,
        purlin: PK0 ? PK0.defaultPurlinParams() : null,
        girt: PK0 ? PK0.defaultGirtParams() : null,
        crane: PK0 ? PK0.defaultCraneParams() : null,
        stair: STR0 ? STR0.defaultStairParams(code0) : null,
        retaining: RW0 ? RW0.defaultRetainingWallParams(code0) : null,
        embed_anchor: EC0 ? EC0.defaultEmbedAnchorParams(code0) : null,
        corbel: EC0 ? EC0.defaultCorbelParams(code0) : null,
        steel_base: SC0 ? SC0.defaultSteelBaseParams() : null,
        steel_conn: SC0 ? SC0.defaultSteelConnParams() : null,
        pile_cap: PC0 ? PC0.defaultPileCapParams(code0) : null,
        retro_cfrp: RB0 ? RB0.defaultRetroCfrpParams() : null,
        retro_steelplate: RB0 ? RB0.defaultRetroSteelPlateParams() : null,
        retro_enlarge: RS0 ? RS0.defaultRetroEnlargeParams() : null,
        retro_encase: RS0 ? RS0.defaultRetroEncaseParams() : null
      },
      lastRes: null
    };

    var TOOL_GROUPS = [
      {
        title: "混凝土构件",
        items: [
          { id: "beam",   label: "梁 · 受弯",  sub: "GB 50010 双筋/受剪/挠裂", icon: '<svg viewBox="0 0 20 20"><rect x="2" y="7" width="16" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M4 13 L2 17 M6 13 L8 17 M14 13 L12 17 M16 13 L18 17" stroke="currentColor" stroke-width="1.4"/></svg>' },
          { id: "slab",   label: "板 · 楼板",  sub: "单向板 / 双向板配筋", icon: '<svg viewBox="0 0 20 20"><polygon points="2,11 10,5 18,11 10,16" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M2 11 L2 14 L10 19 L18 14 L18 11" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>' },
          { id: "column", label: "柱 · 偏压",  sub: "双向 PMM 包络与受剪", icon: '<svg viewBox="0 0 20 20"><rect x="7" y="2" width="6" height="15" rx="1" fill="none" stroke="currentColor" stroke-width="1.7"/><line x1="3" y1="17" x2="17" y2="17" stroke="currentColor" stroke-width="1.8"/></svg>' },
          { id: "corbel", label: "牛腿",       sub: "GB 50010 §9.3.10 短悬臂", icon: '<svg viewBox="0 0 20 20"><path d="M4 2 V18 H8 V12 H16 V7 H8 V2 Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>' },
          { id: "embed_anchor", label: "预埋与后锚固", sub: "GB 50010 / JGJ 145", icon: '<svg viewBox="0 0 20 20"><rect x="7" y="3" width="3" height="14" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 6 H17 M10 14 H17 M3 10 H7" stroke="currentColor" stroke-width="1.6"/></svg>' }
        ]
      },
      {
        title: "钢结构构件与节点",
        items: [
          { id: "steel",      label: "钢梁 · 受弯", sub: "GB 50017 / 51022 / 50018", icon: '<svg viewBox="0 0 20 20"><path d="M4 3.5 H16 M4 16.5 H16 M10 3.5 V16.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="square"/></svg>' },
          { id: "steel_col",  label: "钢柱 · 压弯", sub: "附录E μ 计算与稳定", icon: '<svg viewBox="0 0 20 20"><path d="M6.5 2.5 V16.5 M13.5 2.5 V16.5 M6.5 9.5 H13.5 M3 16.5 H17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square"/></svg>' },
          { id: "steel_base", label: "钢柱脚",      sub: "铰接/刚接 · 锚栓/抗剪键", icon: '<svg viewBox="0 0 20 20"><path d="M7 2 V14 M13 2 V14 M7 8 H13 M3 14 H17 V17 H3 Z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>' },
          { id: "steel_conn", label: "钢结构节点",  sub: "螺栓 / 焊缝 / 端板", icon: '<svg viewBox="0 0 20 20"><rect x="3" y="4" width="14" height="12" rx="1" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="7" cy="8" r="1.2" fill="currentColor"/><circle cx="13" cy="8" r="1.2" fill="currentColor"/><circle cx="7" cy="12" r="1.2" fill="currentColor"/><circle cx="13" cy="12" r="1.2" fill="currentColor"/></svg>' },
          { id: "purlin",     label: "檩条",        sub: "PKPM 多跨搭接 / 风吸", icon: '<svg viewBox="0 0 20 20"><path d="M2 13 L18 6" stroke="currentColor" stroke-width="1.8"/><path d="M5 11.7 V16 M10 9.5 V14 M15 7.3 V12" stroke="currentColor" stroke-width="1.4"/></svg>' },
          { id: "girt",       label: "墙梁",        sub: "PKPM 双向受力 / 搭接", icon: '<svg viewBox="0 0 20 20"><path d="M4 2 V18 M16 2 V18" stroke="currentColor" stroke-width="1.6"/><path d="M4 6 H16 M4 10.5 H16 M4 15 H16" stroke="currentColor" stroke-width="1.5"/></svg>' },
          { id: "crane",      label: "吊车梁",      sub: "影响线 / 图集 / 优选", icon: '<svg viewBox="0 0 20 20"><rect x="2" y="10" width="16" height="5" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="6" cy="7.5" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="14" cy="7.5" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M6 3 V5.5 M14 3 V5.5" stroke="currentColor" stroke-width="1.4"/></svg>' }
        ]
      },
      {
        title: "基础、挡墙与楼梯",
        items: [
          { id: "footing",   label: "独立基础", sub: "门刚独基 + 理正沉降", icon: '<svg viewBox="0 0 20 20"><rect x="7.5" y="2.5" width="5" height="7" fill="none" stroke="currentColor" stroke-width="1.6"/><polygon points="2,16.5 18,16.5 18,13 13.5,9.5 6.5,9.5 2,13" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>' },
          { id: "pile_cap",  label: "桩基承台", sub: "JGJ 94 1~4桩 + 单桩估算", icon: '<svg viewBox="0 0 20 20"><rect x="3" y="6" width="14" height="5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6 11 V18 M14 11 V18 M8.5 2 V6 M11.5 2 V6" stroke="currentColor" stroke-width="1.5"/></svg>' },
          { id: "retaining", label: "挡土墙",   sub: "地下室 / 水池 / 挡墙", icon: '<svg viewBox="0 0 20 20"><path d="M5 2.5 H8.5 V14 H17.5 V17.5 H2.5 V14 H5 Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M11 6 H17 M11 9.5 H17 M11 12.5 H17" stroke="currentColor" stroke-width="1.2" opacity="0.75"/></svg>' },
          { id: "stair",     label: "板式楼梯", sub: "理正 / 16G101-2", icon: '<svg viewBox="0 0 20 20"><path d="M2 16 H6 V12 H10 V8 H14 V4 H18" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M2 18 L18 7" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>' }
        ]
      },
      {
        title: "结构加固 · GB 50367",
        items: [
          { id: "retro_cfrp",       label: "碳纤维加固", sub: "CFRP 受弯/受剪/柱约束", icon: '<svg viewBox="0 0 20 20"><rect x="4" y="3" width="12" height="11" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3 16.5 H17 M3 14 V16.5 M17 14 V16.5" stroke="currentColor" stroke-width="2"/></svg>' },
          { id: "retro_steelplate", label: "粘贴钢板",   sub: "梁板粘钢 / U形箍抗剪", icon: '<svg viewBox="0 0 20 20"><rect x="4" y="3" width="12" height="11" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="4" y="15" width="12" height="2.5" fill="currentColor"/></svg>' },
          { id: "retro_enlarge",    label: "增大截面",   sub: "柱/梁/板外包叠合 · 界面筋", icon: '<svg viewBox="0 0 20 20"><rect x="2.5" y="2.5" width="15" height="15" rx="1" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="6" y="6" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2,1.5"/></svg>' },
          { id: "retro_encase",     label: "外包型钢",   sub: "湿式角钢 + 缀板套箍", icon: '<svg viewBox="0 0 20 20"><rect x="5" y="5" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 7 V3 H7 M13 3 H17 V7 M17 13 V17 H13 M7 17 H3 V13" fill="none" stroke="currentColor" stroke-width="2.1"/></svg>' }
        ]
      }
    ];
    var TOOL_MAP = {};
    TOOL_GROUPS.forEach(function (g) { g.items.forEach(function (it) { TOOL_MAP[it.id] = it; }); });
    var navHost = hooks.navHost || null;

    var fallbackTabsHtml = navHost ? "" : (
      '<div class="tbx-tabs-wrap" id="tbx-tabs-wrap">' +
        '<div class="tbx-member-tabs" id="tbx-mtabs" title="按住左键左右拖动或滚动滚轮浏览全部工具">' +
          TOOL_GROUPS.map(function (g) {
            return g.items.map(function (it) {
              return '<button type="button" data-mtype="' + it.id + '"' + (it.id === state.type ? ' class="active"' : '') + '>' + it.icon + it.label + '</button>';
            }).join("");
          }).join('<span class="tbx-tab-sep"></span>') +
        '</div>' +
      '</div>'
    );

    if (navHost) {
      navHost.innerHTML =
        '<div class="tbx-side-nav" id="tbx-side-nav">' +
          '<div class="tbx-side-head">' +
            '<strong>工具箱</strong>' +
            '<div class="tbx-side-acts">' +
              '<button type="button" class="tbx-side-btn" id="tbx-import" title="返回模型点选梁 / 板 / 柱 / 钢梁 / 钢柱 / 支座节点并自动导入工具箱">导入</button>' +
              '<button type="button" class="tbx-side-btn" id="tbx-reset" title="恢复当前构件默认示例参数">重置</button>' +
              '<button type="button" class="tbx-side-btn" id="tbx-close" title="返回模型视图">返回</button>' +
            '</div>' +
          '</div>' +
          TOOL_GROUPS.map(function (g) {
            return '<div class="tbx-side-group">' +
              '<div class="tbx-side-group-title">' + esc(g.title) + '</div>' +
              '<div class="tbx-side-list">' +
                g.items.map(function (it) {
                  return '<button type="button" class="tbx-side-item' + (it.id === state.type ? ' active' : '') + '" data-mtype="' + it.id + '">' +
                    it.icon +
                    '<span class="tbx-si-txt"><b>' + esc(it.label) + '</b><span>' + esc(it.sub) + '</span></span>' +
                  '</button>';
                }).join("") +
              '</div></div>';
          }).join("") +
        '</div>';
    }

    container.innerHTML =
      '<div class="tbx-shell">' +
        (navHost ? '' : (
          '<div class="tbx-topbar">' +
            fallbackTabsHtml +
            '<div class="tbx-top-actions">' +
              '<select id="tbx-code" title="混凝土设计规范">' +
                '<option value="GB50010-2010">GB 50010-2010</option>' +
                '<option value="GB50010-2020">GB 50010-2020</option>' +
              '</select>' +
              '<button type="button" class="tbx-tbtn" id="tbx-import" title="将当前模型中选中的杆件尺寸、材料及内力导入工具箱">导入选中构件</button>' +
              '<button type="button" class="tbx-tbtn" id="tbx-reset" title="恢复当前构件默认示例参数">重置示例</button>' +
              '<span class="tbx-overall-pill" id="tbx-overall">—</span>' +
              '<button type="button" class="tbx-tbtn close" id="tbx-close">返回模型</button>' +
            '</div>' +
          '</div>'
        )) +
        '<div class="tbx-split" id="tbx-split">' +
          '<div class="tbx-left" id="tbx-left" style="flex:0 0 47%">' +
            '<div class="tbx-diagram-card">' +
              '<div class="tbx-card-bar">' +
                '<span class="tbx-bar-title" id="tbx-diag-title">参数与配筋示意图</span>' +
                '<div class="tbx-head-right">' +
                  '<div class="tbx-mini-seg" id="tbx-colview" style="display:none">' +
                    '<button type="button" data-cv="pm" class="active">N-M包络</button>' +
                    '<button type="button" data-cv="mxmy">Mx-My面</button>' +
                    '<button type="button" data-cv="elev">立面</button>' +
                  '</div>' +
                  '<div class="tbx-mini-seg" id="tbx-svgseg">' +
                    '<button type="button" data-sv="both" class="active">双图</button>' +
                    '<button type="button" data-sv="elev">简图</button>' +
                    '<button type="button" data-sv="sec">截面</button>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<div class="tbx-diagram-stage" id="tbx-diagram"></div>' +
            '</div>' +
            '<div class="tbx-params-scroll" id="tbx-params"></div>' +
          '</div>' +
          '<div class="tbx-resizer" id="tbx-resizer" title="左右拖动调整分栏比例"></div>' +
          '<div class="tbx-right" id="tbx-right">' +
            '<div class="tbx-report-head">' +
              '<div class="tbx-report-title-wrap">' +
                '<span class="tbx-bar-title">结构计算书</span>' +
                '<div class="tbx-mode-seg" id="tbx-modeseg">' +
                  '<button type="button" data-cmode="simple" class="active">简化版</button>' +
                  '<button type="button" data-cmode="detail">详细版</button>' +
                '</div>' +
                (navHost ? '<span class="tbx-overall-pill" id="tbx-overall">—</span>' : '') +
              '</div>' +
              '<div class="tbx-report-btns">' +
                '<button type="button" class="tbx-tbtn" id="tbx-copy">复制计算书</button>' +
                '<button type="button" class="tbx-tbtn accent" id="tbx-print">打印 / PDF</button>' +
              '</div>' +
            '</div>' +
            '<div id="tbx-kpi-host"></div>' +
            '<div class="tbx-report-body" id="tbx-report"></div>' +
          '</div>' +
        '</div>' +
      '</div>';

    var q = function (sel) { return container.querySelector(sel) || (navHost ? navHost.querySelector(sel) : null); };
    var curCode = code0;
    var elCode = q("#tbx-code");
    if (elCode) { elCode.value = curCode; }

    function compute() {
      var p = state.params[state.type];
      if (state.type === "steel") {
        var st = getSteelEngine();
        state.lastRes = st ? st.calcSteel(p) : null;
        return state.lastRes;
      }
      if (state.type === "steel_col") {
        var stc = getSteelEngine();
        state.lastRes = stc ? stc.calcSteelColumn(p) : null;
        return state.lastRes;
      }
      if (state.type === "footing") {
        var ft = getFootingEngine();
        if (p) { p.codeConc = curCode; }
        state.lastRes = ft ? ft.calcFooting(p) : null;
        return state.lastRes;
      }
      if (state.type === "purlin") {
        var pk = getPkpmEngine();
        state.lastRes = pk ? pk.calcPurlin(p) : null;
        return state.lastRes;
      }
      if (state.type === "girt") {
        var pkg = getPkpmEngine();
        state.lastRes = pkg ? pkg.calcGirt(p) : null;
        return state.lastRes;
      }
      if (state.type === "crane") {
        var pkc = getPkpmEngine();
        state.lastRes = pkc ? pkc.calcCrane(p) : null;
        return state.lastRes;
      }
      if (state.type === "stair") {
        var stre = getStairEngine();
        if (p) { p.codeConc = curCode; }
        state.lastRes = stre ? stre.calcStair(p) : null;
        return state.lastRes;
      }
      if (state.type === "retaining") {
        var rwe = getRetainingWallEngine();
        if (p) { p.codeConc = curCode; }
        state.lastRes = rwe ? rwe.calcRetainingWall(p) : null;
        return state.lastRes;
      }
      if (state.type === "embed_anchor") {
        var eae = getEmbedCorbelEngine();
        if (p) { p.codeConc = curCode; }
        state.lastRes = eae ? eae.calcEmbedAnchor(p) : null;
        return state.lastRes;
      }
      if (state.type === "corbel") {
        var cbe = getEmbedCorbelEngine();
        if (p) { p.codeConc = curCode; }
        state.lastRes = cbe ? cbe.calcCorbel(p) : null;
        return state.lastRes;
      }
      if (state.type === "steel_base") {
        var sbe = getSteelConnEngine();
        if (sbe && p && p.autoSize && typeof sbe.autoDesignSteelBase === "function") {
          var optSB = sbe.autoDesignSteelBase(Object.assign({}, p, {
            lockAnchorSide: !!p._autoLockN,
            lockAnchorD: !!p._autoLockD,
            lockStiffSide: !!p._autoLockStiff
          }));
          if (!optSB.found && (p._autoLockN || p._autoLockD || p._autoLockStiff)) {
            optSB = sbe.autoDesignSteelBase(Object.assign({}, p, { lockAnchorSide: false, lockAnchorD: false, lockStiffSide: false }));
          }
          if (optSB.found && optSB.bestParams) {
            ["Lbase", "Bbase", "tBase", "anchorD", "nAnchorSide", "anchorEdge", "nStiffSide", "stiffH", "stiffT", "stiffHf", "washerT", "bootH", "bootT", "bootHf", "bootTopT", "colHf", "useShearKey", "keyB", "keyH", "keyD", "keyTw", "keyHf"].forEach(function (dk) {
              if (optSB.bestParams[dk] != null) { p[dk] = optSB.bestParams[dk]; }
            });
          }
          p._optNote = optSB.summary;
          state.lastRes = optSB.result;
          if (state.lastRes) { state.lastRes.autoDesigned = true; state.lastRes.autoSummary = optSB.summary; }
          return state.lastRes;
        }
        state.lastRes = sbe ? sbe.calcSteelBase(p) : null;
        return state.lastRes;
      }
      if (state.type === "steel_conn") {
        var sce = getSteelConnEngine();
        state.lastRes = sce ? sce.calcSteelConn(p) : null;
        return state.lastRes;
      }
      if (state.type === "pile_cap") {
        var pce = getPileCapEngine();
        if (p) { p.codeConc = curCode; }
        state.lastRes = pce ? pce.calcPileCap(p) : null;
        return state.lastRes;
      }
      if (state.type === "retro_cfrp") {
        var rce = getRetroBondEngine();
        state.lastRes = rce ? rce.calcRetroCfrp(p) : null;
        return state.lastRes;
      }
      if (state.type === "retro_steelplate") {
        var rpe = getRetroBondEngine();
        state.lastRes = rpe ? rpe.calcRetroSteelPlate(p) : null;
        return state.lastRes;
      }
      if (state.type === "retro_enlarge") {
        var ree = getRetroSectionEngine();
        state.lastRes = ree ? ree.calcRetroEnlarge(p) : null;
        return state.lastRes;
      }
      if (state.type === "retro_encase") {
        var rke = getRetroSectionEngine();
        state.lastRes = rke ? rke.calcRetroEncase(p) : null;
        return state.lastRes;
      }
      p.codeConc = curCode;
      if (state.type === "beam") { state.lastRes = calcBeam(p); }
      else if (state.type === "slab") { state.lastRes = calcSlab(p); }
      else { state.lastRes = calcColumn(p); }
      return state.lastRes;
    }

    function renderOutputsOnly() {
      var res = compute();
      if (!res) { return; }
      if (elCode) { elCode.style.display = (state.type === "steel" || state.type === "steel_col" || state.type === "purlin" || state.type === "girt" || state.type === "crane" || state.type === "steel_base" || state.type === "steel_conn" || state.type === "retro_cfrp" || state.type === "retro_steelplate" || state.type === "retro_enlarge" || state.type === "retro_encase") ? "none" : ""; }
      var elColView = q("#tbx-colview");
      if (elColView) { elColView.style.display = (state.type === "column") ? "" : "none"; }
      var isLight = document.body.classList.contains("light");
      q("#tbx-diagram").innerHTML = renderSchematicSVG(state.type, res, isLight, state.svgView, state.colLeftView);
      var diagTitle = state.type === "beam"
        ? ("梁 " + res.geom.b + "×" + res.geom.h + " · " + res.params.conc + " / " + res.params.rebar)
        : (state.type === "slab"
          ? ((res.params.slabType === "twoway" ? "双向板 " : "单向板 ") + fx(res.geom.lx, 1) + (res.params.slabType === "twoway" ? "×" + fx(res.geom.ly, 1) : "") + "m · h=" + res.geom.h)
          : (state.type === "steel"
            ? (res.sec.name + " · " + res.mat.grade + " · " + res.codeInfo.name + " (" + res.local.secClass + "级)")
            : (state.type === "steel_col"
              ? ("钢柱 " + res.sec.name + " · " + res.mat.grade + " · " + res.seismic.label + " (μ=" + fx(res.column.muX, 2) + "/" + fx(res.column.muY, 2) + ")")
              : (state.type === "footing"
                ? ("独立基础 " + fx(res.geom.B, 2) + "×" + fx(res.geom.L, 2) + "×" + fx(res.geom.H * 1000, 0) + " · 沉降 " + fx(res.settlement.sFinal, 1) + "mm")
                : (state.type === "purlin"
                  ? ("屋面檩条 " + res.sec.name + " · L=" + fx(res.geom.L, 1) + "m · " + res.params.grade)
                  : (state.type === "girt"
                    ? ("墙面墙梁 " + res.sec.name + " · L=" + fx(res.geom.L, 1) + "m · " + res.params.grade)
                    : (state.type === "crane"
                      ? ("吊车梁 H" + fx(res.sec.H, 0) + " · " + res.duty.label + " · L=" + fx(res.geom.L, 1) + "m")
                      : (state.type === "stair"
                        ? ("板式楼梯 " + res.params.stairType + "型 · l₀=" + fx(res.geom.l0, 2) + "m · h=" + res.geom.h + "mm")
                        : (state.type === "retaining"
                          ? (res.wallMode === "basement"
                            ? (res.geom.nStories + "层地下室挡墙 · H=" + fx(res.geom.Htot, 1) + "m · t=" + res.geom.t1 + (res.geom.nStories === 2 ? ("/" + res.geom.t2) : "") + "mm")
                            : (res.wallMode === "pool"
                              ? ("水池池壁 · H=" + fx(res.geom.H, 1) + "m · t=" + res.geom.t + "mm · " + res.params.waterGrade)
                              : ((res.retType === "gravity" ? "重力式挡土墙" : "悬臂式挡土墙") + " · H=" + fx(res.geom.H, 1) + "m · B=" + fx(res.geom.B, 2) + "m")))
                          : (state.type === "embed_anchor"
                            ? (res.mode === "plant" ? ("植筋 " + res.geom.nP + res.rb.sym + res.geom.d + " · ld=" + res.calc.ldUsed + "mm · " + res.seis.label) : (res.mode === "post" ? ("后锚固 " + res.geom.nTot + "×M" + res.sp.d + " · " + res.params.conc + (res.geom.isSeismic ? " · 抗震" : "")) : ("预埋件 " + res.geom.nBars + res.rb.sym + res.geom.d + " · t=" + res.geom.tp + "mm")))
                            : (state.type === "corbel"
                              ? ("牛腿 " + res.geom.b + "×" + res.geom.h + " · " + res.params.conc)
                              : (state.type === "steel_base"
                                ? ((res.isBox ? "矩形钢管" : "H型钢") + (res.styleName || (res.isFixed ? "刚接" : "铰接")) + "柱脚 · " + res.geom.L + "×" + res.geom.B + "×" + res.geom.tBase)
                                : (state.type === "steel_conn"
                                  ? ("钢节点 · " + (res.connMode === "bolt_weld" ? "梁柱栓焊刚接节点" : (res.connMode === "weld_group" ? "偏心角焊缝" : (res.connMode === "endplate" ? ((res.isBoxCol ? "箱柱" : "H柱") + (res.isFlush ? "平齐" : "外伸") + "端板") : "高强螺栓群"))))
                                  : (state.type === "pile_cap"
                                    ? (res.geom.nP + "桩承台 · H=" + res.geom.Hcap + "mm · d=" + res.geom.dp + "mm")
                                    : (state.type === "retro_cfrp"
                                      ? ("碳纤维加固 · " + (res.cfrpMode === "beam_shear" ? "斜截面受剪" : (res.cfrpMode === "col_confine" ? "柱环向约束" : "梁板受弯")) + " · " + res.cf.label)
                                      : (state.type === "retro_steelplate"
                                        ? ("粘贴钢板 · " + (res.spMode === "beam_shear" ? "U形箍受剪" : "梁板受弯") + " · " + res.params.plateGrade)
                                        : (state.type === "retro_enlarge"
                                          ? ("增大截面 · " + (res.enlMode === "col" ? ("柱 " + res.geom.b0 + "×" + res.geom.h0 + "→" + res.geom.b + "×" + res.geom.h) : (res.enlMode === "beam" ? ("梁 " + res.geom.b0 + "×" + res.geom.h0 + "→" + res.geom.b + "×" + res.geom.h) : ("板 " + res.geom.h0 + "→" + res.geom.h + "mm"))))
                                          : (state.type === "retro_encase"
                                            ? ("外包型钢 · " + (res.encMode === "col" ? ("柱 4×" + res.ang.label) : ("梁 2×" + res.ang.label)) + " · " + res.params.steelGrade)
                                            : ("双向柱 " + res.geom.b + "×" + res.geom.h + " · " + res.params.conc + " / " + res.seis.label)))))))))))))))))));
      q("#tbx-diag-title").textContent = diagTitle;

      var pill = q("#tbx-overall");
      pill.className = "tbx-overall-pill " + (res.ok ? "ok" : "fail");
      pill.textContent = res.ok ? ("✔ 全部 " + res.checks.length + " 项验算通过") : ("✘ " + res.failCount + " 项不满足");

      q("#tbx-kpi-host").innerHTML = renderKpiStrip(res);
      q("#tbx-report").innerHTML = renderCalcHtml(state.type, res, state.calcMode, isLight);
    }

    function syncActiveTool(t) {
      var meta = TOOL_MAP[t] || TOOL_MAP.beam;
      var curBtn = q("#tbx-cur-tool");
      if (curBtn && meta) {
        curBtn.innerHTML = meta.icon + '<span>' + esc(meta.label) + '</span><small>' + esc(meta.sub) + '</small>';
      }
      if (navHost) {
        navHost.querySelectorAll("button[data-mtype]").forEach(function (x) {
          x.classList.toggle("active", x.getAttribute("data-mtype") === t);
        });
      }
      var mtabs = q("#tbx-mtabs");
      if (mtabs) {
        mtabs.querySelectorAll("button[data-mtype]").forEach(function (x) {
          x.classList.toggle("active", x.getAttribute("data-mtype") === t);
        });
      }
    }

    function renderAll() {
      syncActiveTool(state.type);
      q("#tbx-params").innerHTML = renderParamsForm(state.type, state.params[state.type]);
      renderOutputsOnly();
    }

    // 构件类型切换（优先挂载于左侧主面板 #host-design-toolbox，无 navHost 时回退到顶栏标签）
    var navClickRoot = navHost || q("#tbx-mtabs");
    if (navClickRoot) {
      navClickRoot.addEventListener("click", function (ev) {
        var b = ev.target.closest("button[data-mtype]");
        if (!b) { return; }
        state.type = b.getAttribute("data-mtype");
        renderAll();
      });
    }
    var curToolBtn = q("#tbx-cur-tool");
    if (curToolBtn) {
      curToolBtn.addEventListener("click", function () {
        if (hooks.onShowSidebar) { hooks.onShowSidebar(); }
      });
    }

    function openSvgZoomModal(clickedSvg) {
      if (!clickedSvg) { return; }
      var oldZoom = document.getElementById("tbx-svg-zoom-modal");
      if (oldZoom) { oldZoom.remove(); }
      var zoomScale = 1.0, fitScale = 1.0, tx = 0, ty = 0;
      var showAll = false;
      var isLight = document.body.classList.contains("light");
      var allSvgs = Array.prototype.slice.call(q("#tbx-diagram").querySelectorAll("svg.tbx-svg"));
      var canToggleAll = allSvgs.length > 1;
      var singleHtml = clickedSvg.outerHTML;
      var allHtml = state.lastRes ? renderSchematicSVG(state.type, state.lastRes, isLight, "both", state.colLeftView) : singleHtml;

      var mask = document.createElement("div");
      mask.id = "tbx-svg-zoom-modal";
      mask.className = "tbx-modal-mask";
      mask.innerHTML =
        '<div class="tbx-zoom-card">' +
          '<div class="tbx-modal-hd">' +
            '<span><b>简图放大查看</b> · ' + esc(q("#tbx-diag-title").textContent) + ' <span style="opacity:.68;font-weight:400;font-size:11px">（滚轮缩放 · 中键/左键拖动 · 双击适配）</span></span>' +
            '<div style="display:flex;align-items:center;gap:6px">' +
              (canToggleAll ? '<button type="button" class="tbx-tbtn" data-zact="toggle">双图并排</button>' : '') +
              '<button type="button" class="tbx-tbtn" data-zact="out">−</button>' +
              '<span class="tbx-mat-chip" id="tbx-zoom-pct">100%</span>' +
              '<button type="button" class="tbx-tbtn" data-zact="in">+</button>' +
              '<button type="button" class="tbx-tbtn" data-zact="reset">适配</button>' +
              '<button type="button" class="tbx-tbtn close" data-zact="close">关闭 ✕</button>' +
            '</div>' +
          '</div>' +
          '<div class="tbx-zoom-stage" id="tbx-zoom-stage"><div class="tbx-zoom-inner" id="tbx-zoom-inner">' + singleHtml + '</div></div>' +
        '</div>';
      document.body.appendChild(mask);

      var stage = mask.querySelector("#tbx-zoom-stage");
      var inner = mask.querySelector("#tbx-zoom-inner");
      var pctEl = mask.querySelector("#tbx-zoom-pct");
      var contentW = 500, contentH = 320, svgItems = [], baseGap = 12;

      // 记录每个 SVG 的自然 viewBox 尺寸；缩放时直接调整 SVG 真实宽/高而非 CSS scale()，彻底避免 GPU 纹理拉伸模糊！
      function readSvgBaseSizes() {
        svgItems = [];
        var svgs = inner.querySelectorAll("svg.tbx-svg");
        var totalW = 0, maxH = 0;
        svgs.forEach(function (sv, idx) {
          var vb = (sv.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
          var w = (vb.length === 4 && vb[2] > 0) ? vb[2] : (sv.clientWidth || 480);
          var h = (vb.length === 4 && vb[3] > 0) ? vb[3] : (sv.clientHeight || 300);
          sv.style.flex = "0 0 auto";
          svgItems.push({ el: sv, w: w, h: h });
          totalW += w + (idx > 0 ? baseGap : 0);
          if (h > maxH) { maxH = h; }
        });
        contentW = Math.max(100, totalW);
        contentH = Math.max(80, maxH);
      }

      function applyTransform() {
        var scaledW = 0, scaledMaxH = 0, sGap = baseGap * zoomScale;
        for (var si = 0; si < svgItems.length; si++) {
          var it = svgItems[si];
          var sw = it.w * zoomScale, sh = it.h * zoomScale;
          it.el.style.width = sw.toFixed(1) + "px";
          it.el.style.height = sh.toFixed(1) + "px";
          scaledW += sw + (si > 0 ? sGap : 0);
          if (sh > scaledMaxH) { scaledMaxH = sh; }
        }
        var grid = inner.querySelector(".tbx-svg-grid");
        if (grid) {
          grid.style.display = "flex";
          grid.style.flexWrap = "nowrap";
          grid.style.alignItems = "center";
          grid.style.gap = sGap.toFixed(1) + "px";
          grid.style.width = scaledW.toFixed(1) + "px";
          grid.style.height = scaledMaxH.toFixed(1) + "px";
        }
        inner.style.width = scaledW.toFixed(1) + "px";
        inner.style.height = scaledMaxH.toFixed(1) + "px";
        inner.style.left = Math.round(tx) + "px";
        inner.style.top = Math.round(ty) + "px";
        inner.style.transform = "none";
        var relPct = fitScale > 1e-4 ? Math.round((zoomScale / fitScale) * 100) : 100;
        pctEl.textContent = relPct + "%";
      }

      function fitView() {
        readSvgBaseSizes();
        var pad = 28;
        var sw = Math.max(120, stage.clientWidth - pad);
        var sh = Math.max(100, stage.clientHeight - pad);
        fitScale = clamp(Math.min(sw / contentW, sh / contentH), 0.25, 3.5);
        zoomScale = fitScale;
        tx = (stage.clientWidth - contentW * zoomScale) * 0.5;
        ty = (stage.clientHeight - contentH * zoomScale) * 0.5;
        applyTransform();
      }

      function zoomAt(factor, cx, cy) {
        var next = clamp(zoomScale * factor, fitScale * 0.35, fitScale * 6.0);
        var ratio = next / Math.max(zoomScale, 1e-4);
        tx = cx - (cx - tx) * ratio;
        ty = cy - (cy - ty) * ratio;
        zoomScale = next;
        applyTransform();
      }

      var dragging = false, dragStartX = 0, dragStartY = 0, dragTx0 = 0, dragTy0 = 0;
      function onWinMove(mev) {
        if (!dragging) { return; }
        tx = dragTx0 + (mev.clientX - dragStartX);
        ty = dragTy0 + (mev.clientY - dragStartY);
        applyTransform();
      }
      function onWinUp() {
        if (!dragging) { return; }
        dragging = false;
        stage.classList.remove("tbx-zoom-dragging");
      }
      function onKey(kev) {
        if (kev.key === "Escape") { closeZoom(); }
      }
      function closeZoom() {
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("mousemove", onWinMove);
        window.removeEventListener("mouseup", onWinUp);
        mask.remove();
      }

      document.addEventListener("keydown", onKey);
      window.addEventListener("mousemove", onWinMove);
      window.addEventListener("mouseup", onWinUp);

      // 滚轮缩放（直接滚轮无需按 Ctrl，以鼠标指针为中心缩放）
      stage.addEventListener("wheel", function (wev) {
        wev.preventDefault();
        var rect = stage.getBoundingClientRect();
        var mx = wev.clientX - rect.left;
        var my = wev.clientY - rect.top;
        zoomAt(wev.deltaY < 0 ? 1.15 : (1 / 1.15), mx, my);
      }, { passive: false });

      // 中键或左键拖动平移（屏蔽中键默认自动滚动圆标）
      stage.addEventListener("mousedown", function (dev) {
        if (dev.button !== 0 && dev.button !== 1) { return; }
        dev.preventDefault();
        dragging = true;
        dragStartX = dev.clientX;
        dragStartY = dev.clientY;
        dragTx0 = tx;
        dragTy0 = ty;
        stage.classList.add("tbx-zoom-dragging");
      });
      stage.addEventListener("auxclick", function (aev) {
        if (aev.button === 1) { aev.preventDefault(); }
      });
      stage.addEventListener("dblclick", function () { fitView(); });

      mask.addEventListener("click", function (cev) {
        if (cev.target === mask) { closeZoom(); return; }
        var btn = cev.target.closest && cev.target.closest("button[data-zact]");
        if (!btn) { return; }
        var act = btn.getAttribute("data-zact");
        if (act === "close") { closeZoom(); }
        else if (act === "in") { zoomAt(1.25, stage.clientWidth * 0.5, stage.clientHeight * 0.5); }
        else if (act === "out") { zoomAt(1 / 1.25, stage.clientWidth * 0.5, stage.clientHeight * 0.5); }
        else if (act === "reset") { fitView(); }
        else if (act === "toggle") {
          showAll = !showAll;
          inner.innerHTML = showAll ? allHtml : singleHtml;
          btn.textContent = showAll ? "仅当前图" : "双图并排";
          fitView();
        }
      });

      // 打开后立即自动适配到最佳比例并居中
      fitView();
    }

    // 示意图交互点击：梁支座（铰接/固结/自由）与双向板四边（固结/铰接/自由）+ 任意简图点击放大
    q("#tbx-diagram").addEventListener("click", function (ev) {
      var beamEnd = ev.target.closest && ev.target.closest("[data-beam-end]");
      if (beamEnd && state.type === "beam" && state.params.beam.inputMode === "load") {
        cycleBeamEnd(state.params.beam, beamEnd.getAttribute("data-beam-end"));
        renderAll();
        return;
      }
      var slabEdge = ev.target.closest && ev.target.closest("[data-slab-edge]");
      if (slabEdge && state.type === "slab" && state.params.slab.slabType === "twoway" && state.params.slab.inputMode === "load") {
        var sp = state.params.slab;
        sp.edges = cycleEdgeState(sp.edges || edgesFromPreset(sp.bcTwoWay), slabEdge.getAttribute("data-slab-edge"));
        sp.bcTwoWay = presetFromEdges(sp.edges);
        renderAll();
        return;
      }
      var svgHit = ev.target.closest && ev.target.closest("svg.tbx-svg");
      if (svgHit) { openSvgZoomModal(svgHit); }
    });

    // 示意图视图切换
    q("#tbx-svgseg").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-sv]");
      if (!b) { return; }
      state.svgView = b.getAttribute("data-sv");
      q("#tbx-svgseg").querySelectorAll("button").forEach(function (x) {
        x.classList.toggle("active", x === b);
      });
      renderOutputsOnly();
    });
    // 柱包络图/立面切换
    q("#tbx-colview").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-cv]");
      if (!b) { return; }
      state.colLeftView = b.getAttribute("data-cv");
      q("#tbx-colview").querySelectorAll("button").forEach(function (x) {
        x.classList.toggle("active", x === b);
      });
      renderOutputsOnly();
    });

    // 计算书简化版/详细版切换
    q("#tbx-modeseg").addEventListener("click", function (ev) {
      var b = ev.target.closest("button[data-cmode]");
      if (!b) { return; }
      state.calcMode = b.getAttribute("data-cmode");
      q("#tbx-modeseg").querySelectorAll("button").forEach(function (x) {
        x.classList.toggle("active", x === b);
      });
      renderOutputsOnly();
    });

    // KPI 点击平滑定位对应章节
    q("#tbx-kpi-host").addEventListener("click", function (ev) {
      var btn = ev.target.closest("button[data-jump]");
      if (!btn) { return; }
      var target = q("#tbx-report").querySelector("#" + btn.getAttribute("data-jump"));
      if (target) { target.scrollIntoView({ behavior: "smooth", block: "start" }); }
    });

    // 规范切换并同步左侧主设计面板（仅独立挂载且存在 #tbx-code 时绑定）
    if (elCode) {
      elCode.addEventListener("change", function () {
        var c = elCode.value;
        curCode = c;
        var strict = (c === "GB50010-2020");
        ["beam", "slab", "column", "footing", "stair"].forEach(function (k) {
          if (!state.params[k]) { return; }
          state.params[k].codeConc = c;
          state.params[k].gammaG = strict ? 1.3 : 1.2;
          state.params[k].gammaQ = strict ? 1.5 : 1.4;
        });
        if (hooks.onCodeConcChange) { hooks.onCodeConcChange(c); }
        renderAll();
      });
    }

    // 参数表单实时事件（输入数字时局部更新计算书，避免表单重绘丢失焦点）
    var paramsHost = q("#tbx-params");
    paramsHost.addEventListener("input", function (ev) {
      var el = ev.target;
      var soilK = el.getAttribute && el.getAttribute("data-soil-k");
      if (soilK && state.type === "footing") {
        var si = +el.getAttribute("data-soil-i");
        var fp = state.params.footing;
        if (fp && Array.isArray(fp.soilLayers) && fp.soilLayers[si]) {
          if (soilK === "name") {
            fp.soilLayers[si].name = el.value;
          } else if (el.type === "number") {
            var sv0 = parseFloat(el.value);
            if (isFinite(sv0)) { fp.soilLayers[si][soilK] = sv0; }
          }
          renderOutputsOnly();
        }
        return;
      }
      var pcSoilK = el.getAttribute && el.getAttribute("data-pcsoil-k");
      if (pcSoilK && state.type === "pile_cap") {
        var pci = +el.getAttribute("data-pcsoil-i");
        var pcp = state.params.pile_cap;
        if (pcp && Array.isArray(pcp.soilLayers) && pcp.soilLayers[pci]) {
          if (pcSoilK === "name") {
            pcp.soilLayers[pci].name = el.value;
          } else if (el.type === "number") {
            var pcsv = parseFloat(el.value);
            if (isFinite(pcsv)) { pcp.soilLayers[pci][pcSoilK] = pcsv; }
          }
          renderOutputsOnly();
        }
        return;
      }
      var rwSoilK = el.getAttribute && el.getAttribute("data-rwsoil-k");
      if (rwSoilK && state.type === "retaining") {
        var rwi = +el.getAttribute("data-rwsoil-i");
        var rwp = state.params.retaining;
        if (rwp && Array.isArray(rwp.soilLayers) && rwp.soilLayers[rwi]) {
          if (rwSoilK === "name") {
            rwp.soilLayers[rwi].name = el.value;
          } else if (el.type === "number") {
            var rsv = parseFloat(el.value);
            if (isFinite(rsv)) { rwp.soilLayers[rwi][rwSoilK] = rsv; }
          }
          renderOutputsOnly();
        }
        return;
      }
      if (el.type !== "number") { return; }
      var spIdx = el.getAttribute && el.getAttribute("data-span-idx");
      if (spIdx !== null && spIdx !== "" && state.type === "beam") {
        var sv = parseFloat(el.value);
        if (!isFinite(sv) || sv <= 0) { return; }
        var bp = state.params.beam;
        if (!Array.isArray(bp.spanLengths)) { bp.spanLengths = []; }
        bp.spanLengths[+spIdx] = sv;
        renderOutputsOnly();
        return;
      }
      var pSpIdx = el.getAttribute && el.getAttribute("data-pspan-idx");
      if (pSpIdx !== null && pSpIdx !== "" && (state.type === "purlin" || state.type === "girt")) {
        var psv = parseFloat(el.value);
        if (!isFinite(psv) || psv <= 0) { return; }
        var pp = state.params[state.type];
        if (!Array.isArray(pp.spanLengths)) { pp.spanLengths = []; }
        pp.spanLengths[+pSpIdx] = psv;
        renderOutputsOnly();
        return;
      }
      var pllIdx = el.getAttribute && el.getAttribute("data-plapl-idx");
      if (pllIdx !== null && pllIdx !== "" && (state.type === "purlin" || state.type === "girt")) {
        var pllv = parseFloat(el.value);
        if (!isFinite(pllv) || pllv < 0) { return; }
        var ppL = state.params[state.type];
        if (!Array.isArray(ppL.lapLefts)) { ppL.lapLefts = []; }
        ppL.lapLefts[+pllIdx] = pllv;
        var rowL = el.closest("tr");
        if (rowL && rowL.lastElementChild) {
          var rVal0 = (ppL.lapRights && ppL.lapRights[+pllIdx] != null) ? ppL.lapRights[+pllIdx] : 0.6;
          rowL.lastElementChild.textContent = fx(pllv + num(rVal0, 0), 2) + " m";
        }
        renderOutputsOnly();
        return;
      }
      var plrIdx = el.getAttribute && el.getAttribute("data-plapr-idx");
      if (plrIdx !== null && plrIdx !== "" && (state.type === "purlin" || state.type === "girt")) {
        var plrv = parseFloat(el.value);
        if (!isFinite(plrv) || plrv < 0) { return; }
        var ppR = state.params[state.type];
        if (!Array.isArray(ppR.lapRights)) { ppR.lapRights = []; }
        ppR.lapRights[+plrIdx] = plrv;
        var rowR = el.closest("tr");
        if (rowR && rowR.lastElementChild) {
          var lVal0 = (ppR.lapLefts && ppR.lapLefts[+plrIdx] != null) ? ppR.lapLefts[+plrIdx] : 0.6;
          rowR.lastElementChild.textContent = fx(num(lVal0, 0) + plrv, 2) + " m";
        }
        renderOutputsOnly();
        return;
      }
      var k = el.getAttribute && el.getAttribute("data-k");
      if (!k) { return; }
      var v = parseFloat(el.value);
      if (!isFinite(v)) { return; }
      state.params[state.type][k] = v;
      if (state.type === "steel_col") {
        if (k === "l0xDirect") { state.params.steel_col.endModeX = "direct"; }
        if (k === "l0yDirect") { state.params.steel_col.endModeY = "direct"; }
      }
      if (state.type === "steel_base" && state.params.steel_base.autoSize) {
        var sbP = state.params.steel_base;
        var sbManualKeys = ["Lbase", "Bbase", "tBase", "anchorEdge", "stiffH", "stiffT", "stiffHf", "washerT", "bootH", "bootT", "bootHf", "bootTopT", "colHf", "keyB", "keyH", "keyD", "keyTw", "keyHf"];
        if (sbManualKeys.indexOf(k) >= 0) {
          sbP.autoSize = false;
          sbP._autoLockN = false; sbP._autoLockD = false; sbP._autoLockStiff = false;
          sbP._optNote = "";
          var chkAuto = paramsHost.querySelector('input[data-k="autoSize"]');
          if (chkAuto) { chkAuto.checked = false; }
          renderOutputsOnly();
          return;
        }
        renderOutputsOnly();
        ["Lbase", "Bbase", "tBase", "anchorD", "nAnchorSide", "anchorEdge", "nStiffSide", "stiffH", "stiffT", "stiffHf", "washerT", "bootH", "bootT", "bootHf", "bootTopT", "colHf"].forEach(function (dk) {
          var inp = paramsHost.querySelector('[data-k="' + dk + '"]');
          if (inp && sbP[dk] != null && document.activeElement !== inp) {
            inp.value = String(sbP[dk]);
          }
        });
        var noteEl = paramsHost.querySelector(".tbx-note-bar");
        if (noteEl && sbP._optNote) { noteEl.textContent = sbP._optNote; }
        return;
      }
      renderOutputsOnly();
    });
    paramsHost.addEventListener("change", function (ev) {
      var el = ev.target;
      var soilK = el.getAttribute && el.getAttribute("data-soil-k");
      if (el.getAttribute && state.type === "crane") {
        var PKcl = getPkpmEngine();
        var CLh = (PKcl && PKcl.getCraneLibrary && PKcl.getCraneLibrary()) || global.FrameCraneLibrary || null;
        var cpL = state.params.crane;
        if (el.getAttribute("data-crane-vendor") && cpL) {
          cpL._craneVendor = el.value;
          cpL._craneSeries = "all";
          cpL._craneId = "";
          renderAll();
          return;
        }
        if (el.getAttribute("data-crane-series") && cpL) {
          cpL._craneSeries = el.value;
          cpL._craneId = "";
          renderAll();
          return;
        }
        if (el.getAttribute("data-crane-duty") && cpL) {
          cpL._craneDuty = el.value;
          cpL._craneId = "";
          renderAll();
          return;
        }
        if (el.getAttribute("data-crane-lib") && cpL && CLh) {
          var cid = el.value;
          cpL._craneId = cid;
          var rec = cid ? CLh.getCraneById(cid) : null;
          if (rec) {
            cpL._craneVendor = rec.vendor;
            cpL._craneSeries = rec.series;
            cpL.duty = rec.duty;
            cpL.Q = rec.Q;
            cpL.gTrolley = rec.Gtrolley;
            cpL.Scr = rec.S;
            cpL.Pmax = rec.Pmax;
            cpL.Pmin = rec.Pmin;
            cpL.Bw = rec.K;
            cpL.Bd = rec.dMin;
            cpL.phiDyn = rec.phiDyn;
            cpL.alphaH = rec.alphaH;
            cpL.isHardHook = !!rec.isHardHook;
            cpL.hRail = rec.hRail;
            cpL.gTrack = rec.gTrack;
            if (PKcl && PKcl.CRANE_DUTY && PKcl.CRANE_DUTY[rec.duty]) {
              cpL.deflDenom = PKcl.CRANE_DUTY[rec.duty].deflDenom;
            }
            var extraWarn = "";
            if (rec.isSuspended) { extraWarn = " ｜注意：LX 为悬挂式，运行于屋架/钢梁下翼缘"; }
            else if (rec.wheelCount === 8) { extraWarn = " ｜注意：8轮大吨位机型，已按单轮 Pmax 填入"; }
            cpL._craneNote = "✔ 已选 " + rec.vendorName + " " + rec.model +
              "｜总重 " + fx(rec.Gtotal, 1) + "t · 小车 " + fx(rec.Gtrolley, 1) + "t · 桥宽 B=" + fx(rec.B, 2) +
              "m · 轮距 K=" + fx(rec.K, 2) + "m · 轨型 " + rec.rail + "(hr=" + rec.hRail + "mm) · 吊车高 Hc=" + fx(rec.Hcrane, 2) + "m" + extraWarn;
          } else {
            cpL._craneNote = "";
          }
          renderAll();
          return;
        }
      }
      if (el.getAttribute && el.getAttribute("data-crane-atlas") && state.type === "crane") {
        var PKat = getPkpmEngine();
        var aid = el.value;
        var cpA = state.params.crane;
        if (PKat && cpA) {
          cpA._atlasId = aid;
          var hit = (PKat.CRANE_ATLAS_PRESETS || []).find(function (x) { return x.id === aid; });
          if (hit) {
            ["hw", "tw", "bt", "tt", "bb", "tb", "hRail", "aStiff", "brakeType", "Bbr", "tbr", "Abr"].forEach(function (dk) {
              if (hit[dk] != null) { cpA[dk] = hit[dk]; }
            });
            cpA._optNote = "已调取 " + hit.label + "（可点击⚡自动优选继续减重）";
          }
          renderAll();
        }
        return;
      }
      if (soilK === "type" && state.type === "footing") {
        var si = +el.getAttribute("data-soil-i");
        var fp = state.params.footing;
        var FTc = getFootingEngine();
        if (fp && FTc && fp.soilLayers[si]) {
          var meta = FTc.SOIL_TYPES[el.value];
          fp.soilLayers[si].type = el.value;
          if (meta) {
            fp.soilLayers[si].gamma = meta.gamma;
            fp.soilLayers[si].gammaSat = meta.gammaSat;
            fp.soilLayers[si].Es = meta.Es;
          }
          renderAll();
        }
        return;
      }
      var k = el.getAttribute && el.getAttribute("data-k");
      if (!k) { return; }
      var p = state.params[state.type];
      if (el.type === "checkbox") {
        p[k] = el.checked;
        if (k === "isTapered" && el.checked && (state.type === "steel" || state.type === "steel_col")) {
          if (!p.hEnd || Math.abs(num(p.hEnd, p.H) - num(p.H, 300)) < 1) {
            p.hEnd = Math.round(num(p.H, 300) * 1.5);
          }
          if (p.taperPos == null) { p.taperPos = 0.5; }
          if (state.type === "steel" && (!p.Lmem || p.Lmem <= 0)) { p.Lmem = num(p.l0x, 6.0); }
        }
        // 关闭自动选筋时把当前自动选出的规格回填给手动框，体验顺滑
        if (k === "autoSize" && state.type === "steel_base") {
          p._autoLockN = false; p._autoLockD = false; p._autoLockStiff = false;
          if (!el.checked) { p._optNote = ""; }
        }
        if (k === "autoBar" && !el.checked && state.lastRes) {
          if (state.type === "beam") {
            p.barDia = state.lastRes.rebar.mainBar.d;
            p.barNum = state.lastRes.rebar.mainBar.n;
            p.compDia = state.lastRes.rebar.compBar.d;
            p.compNum = state.lastRes.rebar.compBar.n;
          } else if (state.type === "slab") {
            p.barDia = state.lastRes.rebar.barX.d;
            p.barSp = state.lastRes.rebar.barX.s;
          } else if (state.type === "column" && state.lastRes.rebar.cage) {
            var cg0 = state.lastRes.rebar.cage;
            p.cornerDia = cg0.cornerDia;
            p.sideDia = cg0.sideDia;
            p.nx = cg0.nx;
            p.ny = cg0.ny;
          }
        }
        renderAll();
        return;
      }
      if (el.tagName === "SELECT") {
        var val = el.value;
        if (state.type === "girt" && k === "wallMaterial") {
          p.wallMaterial = val;
          // 与 PKPM 墙体材料选项联动给出相应的默认水平挠跨比，后续仍可手工调整。
          p.deflDenomH = val === "profile" ? 150 : 200;
          renderAll();
          return;
        }
        if ((state.type === "steel" || state.type === "steel_col") && k === "preset") {
          var stP = getSteelEngine();
          if (stP && val) {
            var plist = (state.type === "steel_col" && stP.COL_SEC_PRESETS && stP.COL_SEC_PRESETS[p.secType]) || stP.SEC_PRESETS[p.secType] || [];
            for (var pi = 0; pi < plist.length; pi++) {
              if (plist[pi].id === val) {
                var pr = plist[pi];
                ["H", "B", "tw", "tf", "c", "t", "D"].forEach(function (dk) {
                  if (pr[dk] != null) { p[dk] = pr[dk]; }
                });
                break;
              }
            }
          }
          renderAll();
          return;
        }
        if ((state.type === "purlin" || state.type === "girt") && k === "preset") {
          var pkPr = getPkpmEngine();
          if (pkPr && val) {
            var plistP = pkPr.PURLIN_PRESETS[p.secType] || [];
            for (var ppi = 0; ppi < plistP.length; ppi++) {
              if (plistP[ppi].id === val) {
                var ppr = plistP[ppi];
                ["H", "B", "c", "t", "tw", "tf"].forEach(function (dk) { if (ppr[dk] != null) { p[dk] = ppr[dk]; } });
                break;
              }
            }
          }
          renderAll();
          return;
        }
        if ((state.type === "purlin" || state.type === "girt") && k === "secType") {
          var pkSc = getPkpmEngine();
          p.secType = val;
          var listSc = pkSc && pkSc.PURLIN_PRESETS[val];
          if (listSc && listSc[1]) {
            ["H", "B", "c", "t", "tw", "tf"].forEach(function (dk) { if (listSc[1][dk] != null) { p[dk] = listSc[1][dk]; } });
          }
          renderAll();
          return;
        }
        if (state.type === "crane" && k === "duty") {
          var pkD = getPkpmEngine();
          var dm = pkD && pkD.CRANE_DUTY[val];
          p.duty = val;
          if (dm) { p.deflDenom = dm.deflDenom; p.phiDyn = dm.phiDyn; }
          renderAll();
          return;
        }
        if (state.type === "retaining" && k === "wallMode") {
          p.wallMode = val;
          if (val === "pool") {
            p.gammaW_load = 1.27;
            p.gammaG = 1.27;
            p.gammaQ = 1.40;
            p.psiW = 1.00;
            p.wLim = 0.20;
            p.topBC = "free";
            p.botBC = "fixed";
            p.cOut = 40;
            p.cIn = 40;
          } else if (val === "basement") {
            p.gammaW_load = 1.50;
            p.gammaG = 1.30;
            p.gammaQ = 1.50;
            p.wLim = 0.20;
            p.topBC = "pin";
            p.botBC = "fixed";
            p.cOut = 40;
            p.cIn = 25;
          } else if (val === "retaining") {
            p.gammaG = 1.30;
            p.gammaQ = 1.50;
            p.wLim = 0.25;
            p.cOut = 40;
          }
          renderAll();
          return;
        }
        if (state.type === "retaining" && k === "retType") {
          p.retType = val;
          if (val === "gravity") {
            p.bTop = 600; p.bBot = 2200; p.H_wall = 3.5; p.earthTheory = "coulomb"; p.deltaDeg = 15; p.muBase = 0.45;
          } else {
            p.bTop = 250; p.bBot = 450; p.Ltoe = 0.70; p.Lheel = 2.00; p.tBase = 450; p.earthTheory = "rankine"; p.deltaDeg = 0; p.muBase = 0.40;
          }
          renderAll();
          return;
        }
        var numKeys = ["barDia", "barD", "barS", "compDia", "cornerDia", "sideDia", "barSp", "deflDenom", "deflDenomH", "deflDenomV", "wLim", "minDia", "maxDia", "spans", "nSpan", "lipAngle", "betaMx", "betaMy", "betaB", "lamLim", "nTie", "nCranes", "taperPos", "nStories", "outD", "outS", "inD", "inS", "anchorDia", "nRowA", "nColA", "nRows", "nCols", "anchorD", "nAnchorSide", "boltD", "nFricSurf", "epBoltD", "nBoltRows", "pileCount", "plantDia", "nPlant", "reqDia", "reqNum", "barNum", "bentDia", "bentNum", "stirDia", "stirSp", "nf", "nfCol", "stirLegs", "stirDia1", "bmStirDia1"];
        p[k] = numKeys.indexOf(k) >= 0 ? parseFloat(val) : val;
        if (state.type === "steel_base" && p.autoSize) {
          if (k === "nAnchorSide") { p._autoLockN = true; }
          else if (k === "anchorD") { p._autoLockD = true; }
          else if (k === "nStiffSide") { p._autoLockStiff = true; }
        }
        if (state.type === "steel_base" && (k === "baseType" || k === "baseStyle" || k === "colSecType")) {
          p._autoLockN = false; p._autoLockD = false; p._autoLockStiff = false;
          var isBoxSB = p.colSecType === "box";
          var hcSB = num(p.Hc, 400), bcSB = num(p.Bc, 250);
          if (k === "baseType") {
            if (val === "pinned") {
              p.baseStyle = "plate";
              p.useStiffener = false;
              p.anchorLayout = isBoxSB ? "two_side" : "inner_pin";
              p.Lbase = Math.round((isBoxSB ? (hcSB + 160) : (hcSB + 100)) / 20) * 20;
              p.Bbase = Math.round((bcSB + 100) / 20) * 20;
              p.tBase = 20;
              p.anchorD = 24;
              p.colWeldType = "fillet";
              p.M = 0;
            } else {
              p.baseStyle = p.baseStyle || "boot";
              p.useStiffener = true;
              p.nStiffSide = p.nStiffSide || "auto";
              if (p.anchorLayout === "inner_pin") { p.anchorLayout = "two_side"; }
              p.Lbase = Math.max(num(p.Lbase, 660), Math.round((hcSB + 260) / 20) * 20);
              p.Bbase = Math.max(num(p.Bbase, 440), Math.round((bcSB + 180) / 20) * 20);
              p.tBase = Math.max(num(p.tBase, 24), 24);
              p.anchorD = Math.max(num(p.anchorD, 30), 27);
              p.colWeldType = "butt";
              if (num(p.M, 0) <= 0) { p.M = 120; }
            }
          } else if (k === "baseStyle") {
            if (val === "plate") {
              p.useStiffener = true;
              p.nStiffSide = p.nStiffSide || "auto";
              p.tBase = Math.max(num(p.tBase, 28), 28);
            } else {
              p.useStiffener = true;
              if (p.anchorLayout === "inner_pin") { p.anchorLayout = "two_side"; }
            }
          } else if (k === "colSecType") {
            if (val === "box") {
              if (p.anchorLayout === "inner_pin") { p.anchorLayout = p.baseType === "pinned" ? "two_side" : "four_side"; }
              if (num(p.Bc, 250) < 300) { p.Bc = 300; }
              if (num(p.Bbase, 420) < 440) { p.Bbase = p.baseType === "pinned" ? 420 : 520; }
            } else if (p.baseType === "pinned") {
              p.anchorLayout = "inner_pin";
            }
          }
          renderAll();
          return;
        }
        if (state.type === "steel_conn" && k === "epType") {
          p.epH = val === "flush" ? (num(p.beamH, 400) + 30) : (num(p.beamH, 400) + 140);
          renderAll();
          return;
        }
        if ((state.type === "purlin" || state.type === "girt") && k === "nSpan") {
          var nSpN = clamp(Math.round(num(p.nSpan, 3)), 2, 5);
          p.nSpan = nSpN;
          p.spanLengths = Array.isArray(p.spanLengths) ? p.spanLengths.slice(0, nSpN) : [];
          while (p.spanLengths.length < nSpN) { p.spanLengths.push(p.spanLengths.length ? p.spanLengths[p.spanLengths.length - 1] : (p.L || 6.0)); }
          var nIntN = nSpN - 1;
          p.lapLefts = Array.isArray(p.lapLefts) ? p.lapLefts.slice(0, nIntN) : [];
          p.lapRights = Array.isArray(p.lapRights) ? p.lapRights.slice(0, nIntN) : [];
          while (p.lapLefts.length < nIntN) { p.lapLefts.push(0.6); }
          while (p.lapRights.length < nIntN) { p.lapRights.push(0.6); }
          renderAll();
          return;
        }
        if (state.type === "steel" || state.type === "steel_col") {
          var stE = getSteelEngine();
          if (stE && k === "code" && stE.STEEL_CODES[val]) {
            p.lamLim = stE.STEEL_CODES[val].defLamLim;
          }
          if (stE && k === "secType") {
            if (state.type === "steel_col" && stE.applyColSectionPreset) { stE.applyColSectionPreset(p, val); }
            else { stE.applySectionPreset(p, val); }
            if (val !== "H" && val !== "box") { p.isTapered = false; }
          }
          renderAll();
          return;
        }
        // 梁支承预设切换时同步左右端边界与跨长数组
        if (k === "bc") {
          var ends = beamEndsFromPreset(val);
          p.bcL = ends.bcL; p.bcR = ends.bcR;
          if (val === "continuous") {
            var nSp0 = clamp(Math.round(num(p.spans, 3)), 2, 5);
            if (!Array.isArray(p.spanLengths) || p.spanLengths.length < nSp0) {
              var baseL = p.l0 || 6;
              p.spanLengths = Array.isArray(p.spanLengths) ? p.spanLengths.slice() : [];
              while (p.spanLengths.length < nSp0) { p.spanLengths.push(p.spanLengths.length ? p.spanLengths[p.spanLengths.length - 1] : baseL); }
            }
          }
        }
        if (k === "spans") {
          var nSp1 = clamp(Math.round(p.spans), 2, 5);
          p.spanLengths = Array.isArray(p.spanLengths) ? p.spanLengths.slice(0, nSp1) : [];
          while (p.spanLengths.length < nSp1) {
            p.spanLengths.push(p.spanLengths.length ? p.spanLengths[p.spanLengths.length - 1] : (p.l0 || 6));
          }
        }
        // 双向板边界预设切换时同步四边状态
        if (k === "bcTwoWay" && val !== "custom") {
          p.edges = edgesFromPreset(val);
        }
        // 保证最小直径 ≤ 最大直径
        if (k === "minDia" && p.minDia > p.maxDia) { p.maxDia = p.minDia; }
        if (k === "maxDia" && p.maxDia < p.minDia) { p.minDia = p.maxDia; }
        // 切换环境类别时自动联动推荐保护层与裂缝限值
        if (k === "env") {
          var evInfo = envOf(val);
          p.c = state.type === "slab" ? evInfo.cSlab : (state.type === "column" ? evInfo.cCol : evInfo.cBeam);
          p.wLim = evInfo.wLim;
        }
        renderAll();
      }
    });
    function defaultMuModalCfg(axis, p) {
      var saved = axis === "y" ? p.muCfgY : p.muCfgX;
      var sway0 = axis === "y" ? (p.endModeY === "sway_frame") : (p.endModeX !== "nonsway_frame");
      if (saved) {
        return JSON.parse(JSON.stringify(saved));
      }
      return {
        sway: sway0,
        baseType: "fixed",
        hasUpCol: true,
        upSameCol: true,
        Hup: p.Hcol || 4.5,
        upSec: { secType: p.secType || "H", H: p.H || 300, B: p.B || 300, tw: p.tw || 10, tf: p.tf || 15, D: p.D || 299, t: p.t || 10 },
        topBeamL: { enabled: true,  L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
        topBeamR: { enabled: true,  L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
        dnSameCol: true,
        Hdn: p.Hcol || 4.5,
        dnSec: { secType: p.secType || "H", H: p.H || 300, B: p.B || 300, tw: p.tw || 10, tf: p.tf || 15, D: p.D || 299, t: p.t || 10 },
        botSameTop: true,
        botBeamL: { enabled: true,  L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
        botBeamR: { enabled: true,  L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 }
      };
    }

    function openMuCalcModal(axis) {
      var STC = getSteelEngine();
      var p = state.params.steel_col;
      if (!STC || !p) { return; }
      var oldMask = container.querySelector("#tbx-mu-modal");
      if (oldMask) { oldMask.remove(); }

      var cfg = defaultMuModalCfg(axis, p);
      var beamPresets = [
        { id: "", label: "自定义梁截面" },
        { id: "HN300x150", label: "HN 300×150×6.5×9", H: 300, B: 150, tw: 6.5, tf: 9 },
        { id: "HN350x175", label: "HN 350×175×7×11",  H: 350, B: 175, tw: 7,   tf: 11 },
        { id: "HN400x200", label: "HN 400×200×8×13",  H: 400, B: 200, tw: 8,   tf: 13 },
        { id: "HN450x200", label: "HN 450×200×9×14",  H: 450, B: 200, tw: 9,   tf: 14 },
        { id: "HN500x200", label: "HN 500×200×10×16", H: 500, B: 200, tw: 10,  tf: 16 },
        { id: "HN600x200", label: "HN 600×200×11×17", H: 600, B: 200, tw: 11,  tf: 17 },
        { id: "HN700x300", label: "HN 700×300×13×24", H: 700, B: 300, tw: 13,  tf: 24 }
      ];
      var farOpts = [["rigid", "远端刚接"], ["pinned", "远端铰接"], ["fixed", "远端嵌固"]];

      function matchBeamPreset(b) {
        for (var i = 1; i < beamPresets.length; i++) {
          var bp = beamPresets[i];
          if (bp.H === b.H && bp.B === b.B && bp.tw === b.tw && bp.tf === b.tf) { return bp.id; }
        }
        return "";
      }

      function beamCardHtml(prefix, title, b) {
        var pOpts = beamPresets.map(function (bp) { return [bp.id, bp.label]; });
        return '<div class="tbx-mu-card">' +
          '<div class="tbx-mu-card-hd">' +
            '<label class="tbx-inline-chk"><input type="checkbox" data-m="' + prefix + '.enabled"' + (b.enabled ? ' checked' : '') + '/><b>' + esc(title) + '</b></label>' +
          '</div>' +
          (b.enabled ? (
            '<div class="tbx-fgrid4">' +
              '<label class="tbx-field span2"><span>常用钢梁</span><select data-bpreset="' + prefix + '">' + optList(pOpts, matchBeamPreset(b)) + '</select></label>' +
              '<label class="tbx-field"><span>跨度 L <em>m</em></span><input type="number" step="0.2" min="0.5" max="40" data-m="' + prefix + '.L" value="' + esc(b.L) + '"/></label>' +
              '<label class="tbx-field"><span>远端支承</span><select data-m="' + prefix + '.farEnd">' + optList(farOpts, b.farEnd) + '</select></label>' +
            '</div>' +
            '<div class="tbx-fgrid4">' +
              '<label class="tbx-field"><span>H <em>mm</em></span><input type="number" step="10" min="80" max="2000" data-m="' + prefix + '.H" value="' + esc(b.H) + '"/></label>' +
              '<label class="tbx-field"><span>B <em>mm</em></span><input type="number" step="10" min="50" max="800" data-m="' + prefix + '.B" value="' + esc(b.B) + '"/></label>' +
              '<label class="tbx-field"><span>tw <em>mm</em></span><input type="number" step="0.5" min="3" max="60" data-m="' + prefix + '.tw" value="' + esc(b.tw) + '"/></label>' +
              '<label class="tbx-field"><span>tf <em>mm</em></span><input type="number" step="0.5" min="4" max="80" data-m="' + prefix + '.tf" value="' + esc(b.tf) + '"/></label>' +
            '</div>'
          ) : '<div class="tbx-mu-empty">未勾选（边柱无此侧梁）</div>') +
        '</div>';
      }

      function colSubFieldsHtml(prefix, secObj) {
        var stOpts = [["H", "H型钢"], ["box", "箱形柱"], ["pipe", "圆钢管"]];
        return '<div class="tbx-fgrid4">' +
          '<label class="tbx-field"><span>截面</span><select data-m="' + prefix + '.secType">' + optList(stOpts, secObj.secType || "H") + '</select></label>' +
          (secObj.secType === "pipe"
            ? ('<label class="tbx-field"><span>外径 D <em>mm</em></span><input type="number" step="10" min="60" max="2000" data-m="' + prefix + '.D" value="' + esc(secObj.D || 299) + '"/></label>' +
               '<label class="tbx-field"><span>壁厚 t <em>mm</em></span><input type="number" step="1" min="2" max="80" data-m="' + prefix + '.t" value="' + esc(secObj.t || 10) + '"/></label>')
            : ('<label class="tbx-field"><span>H <em>mm</em></span><input type="number" step="10" min="80" max="2000" data-m="' + prefix + '.H" value="' + esc(secObj.H || 300) + '"/></label>' +
               '<label class="tbx-field"><span>B <em>mm</em></span><input type="number" step="10" min="80" max="1500" data-m="' + prefix + '.B" value="' + esc(secObj.B || 300) + '"/></label>' +
               '<label class="tbx-field"><span>tw/tf <em>mm</em></span><input type="number" step="1" min="4" max="80" data-m="' + prefix + '.tf" value="' + esc(secObj.tf || 15) + '"/></label>')) +
        '</div>';
      }

      var mask = document.createElement("div");
      mask.id = "tbx-mu-modal";
      mask.className = "tbx-modal-mask";
      container.appendChild(mask);

      function calcNow() {
        return STC.calcFrameKFromMembers(Object.assign({}, cfg, {
          axis: axis,
          Hcol: p.Hcol || 4.5,
          colSec: { secType: p.secType, H: p.H, B: p.B, tw: p.tw, tf: p.tf, c: p.c, t: p.t, D: p.D }
        }));
      }

      function renderModal() {
        var r = calcNow();
        var axisTitle = axis === "y" ? "弱轴 Y（绕 y 轴失稳）" : "强轴 X（绕 x 轴失稳）";
        mask.innerHTML =
          '<div class="tbx-modal-card">' +
            '<div class="tbx-modal-hd">' +
              '<span>GB 50017 附录E 计算长度计算器 · <b>' + axisTitle + '</b></span>' +
              '<button type="button" class="tbx-tbtn close" data-mact="close">✕</button>' +
            '</div>' +
            '<div class="tbx-modal-body">' +
              '<div class="tbx-fgrid4">' +
                '<label class="tbx-field span2"><span>框架侧移条件</span><select data-m="sway">' +
                  '<option value="true"' + (cfg.sway ? ' selected' : '') + '>有侧移框架 (附录 E.0.2)</option>' +
                  '<option value="false"' + (!cfg.sway ? ' selected' : '') + '>无侧移框架 (附录 E.0.1)</option>' +
                '</select></label>' +
                '<label class="tbx-field span2"><span>柱底支承 / 下柱条件</span><select data-m="baseType">' +
                  '<option value="fixed"' + (cfg.baseType === "fixed" ? ' selected' : '') + '>底层刚接柱脚 (K₂ = 10)</option>' +
                  '<option value="pinned"' + (cfg.baseType === "pinned" ? ' selected' : '') + '>底层铰接柱脚 (K₂ = 0)</option>' +
                  '<option value="story"' + (cfg.baseType === "story" ? ' selected' : '') + '>非底层（输入下柱与柱底梁）</option>' +
                '</select></label>' +
              '</div>' +

              '<div class="tbx-mu-sec">' +
                '<div class="tbx-mu-sec-hd"><span>1. 本柱与上柱</span><span class="tbx-mat-chip">本柱 Hc=' + fx(p.Hcol || 4.5, 2) + 'm · Ic=' + fx(r.Ic / 1e4, 0) + ' cm⁴</span></div>' +
                '<div class="tbx-mu-inline">' +
                  '<label class="tbx-inline-chk"><input type="checkbox" data-m="hasUpCol"' + (cfg.hasUpCol ? ' checked' : '') + '/>有上柱（非顶层柱）</label>' +
                  (cfg.hasUpCol ? (
                    '<label class="tbx-inline-chk"><input type="checkbox" data-m="upSameCol"' + (cfg.upSameCol ? ' checked' : '') + '/>上柱同本柱截面</label>' +
                    '<label class="tbx-field" style="max-width:130px"><span>上柱高 H上 <em>m</em></span><input type="number" step="0.2" min="0.5" max="30" data-m="Hup" value="' + esc(cfg.Hup) + '"/></label>'
                  ) : '') +
                '</div>' +
                (cfg.hasUpCol && !cfg.upSameCol ? colSubFieldsHtml("upSec", cfg.upSec) : '') +
              '</div>' +

              '<div class="tbx-mu-sec">' +
                '<div class="tbx-mu-sec-hd"><span>2. 柱顶左梁与右梁（用于计算上端线刚度比 K₁）</span><span class="tbx-mat-chip">K₁ = ' + fx(r.K1, 3) + '</span></div>' +
                '<div class="tbx-mu-grid">' +
                  beamCardHtml("topBeamL", "柱顶左梁", cfg.topBeamL) +
                  beamCardHtml("topBeamR", "柱顶右梁", cfg.topBeamR) +
                '</div>' +
              '</div>' +

              (cfg.baseType === "story" ? (
                '<div class="tbx-mu-sec">' +
                  '<div class="tbx-mu-sec-hd"><span>3. 下柱与柱底左/右梁（用于计算下端线刚度比 K₂）</span><span class="tbx-mat-chip">K₂ = ' + fx(r.K2, 3) + '</span></div>' +
                  '<div class="tbx-mu-inline">' +
                    '<label class="tbx-inline-chk"><input type="checkbox" data-m="dnSameCol"' + (cfg.dnSameCol ? ' checked' : '') + '/>下柱同本柱截面</label>' +
                    '<label class="tbx-field" style="max-width:130px"><span>下柱高 H下 <em>m</em></span><input type="number" step="0.2" min="0.5" max="30" data-m="Hdn" value="' + esc(cfg.Hdn) + '"/></label>' +
                    '<label class="tbx-inline-chk"><input type="checkbox" data-m="botSameTop"' + (cfg.botSameTop ? ' checked' : '') + '/>柱底梁同柱顶梁</label>' +
                  '</div>' +
                  (!cfg.dnSameCol ? colSubFieldsHtml("dnSec", cfg.dnSec) : '') +
                  (!cfg.botSameTop ? (
                    '<div class="tbx-mu-grid" style="margin-top:6px">' +
                      beamCardHtml("botBeamL", "柱底左梁", cfg.botBeamL) +
                      beamCardHtml("botBeamR", "柱底右梁", cfg.botBeamR) +
                    '</div>'
                  ) : '') +
                '</div>'
              ) : '') +
            '</div>' +

            '<div class="tbx-mu-resbar">' +
              '<div class="tbx-mu-resvals" id="tbx-mu-resvals">' +
                '<span>K₁ = <b>' + fx(r.K1, 3) + '</b></span>' +
                '<span>K₂ = <b>' + fx(r.K2, 3) + '</b></span>' +
                '<span>计算长度系数 μ = <b class="hi">' + fx(r.mu, 3) + '</b></span>' +
                '<span>计算长度 l₀ = <b class="hi">' + fx(r.l0, 2) + ' m</b></span>' +
              '</div>' +
              '<div class="tbx-mu-btns">' +
                '<button type="button" class="tbx-tbtn" data-mact="close">取消</button>' +
                '<button type="button" class="tbx-tbtn accent" data-mact="apply">应用到' + (axis === "y" ? "弱轴 Y" : "强轴 X") + '</button>' +
              '</div>' +
            '</div>' +
          '</div>';
      }

      function setPath(path, val) {
        var parts = path.split(".");
        var cur = cfg;
        for (var i = 0; i < parts.length - 1; i++) { cur = cur[parts[i]]; }
        cur[parts[parts.length - 1]] = val;
        if (parts[0] === "upSec" && parts[1] === "tf") { cfg.upSec.tw = Math.max(4, Math.round(val * 0.7)); }
        if (parts[0] === "dnSec" && parts[1] === "tf") { cfg.dnSec.tw = Math.max(4, Math.round(val * 0.7)); }
      }

      function refreshResOnly() {
        var r = calcNow();
        var el = mask.querySelector("#tbx-mu-resvals");
        if (el) {
          el.innerHTML =
            '<span>K₁ = <b>' + fx(r.K1, 3) + '</b></span>' +
            '<span>K₂ = <b>' + fx(r.K2, 3) + '</b></span>' +
            '<span>计算长度系数 μ = <b class="hi">' + fx(r.mu, 3) + '</b></span>' +
            '<span>计算长度 l₀ = <b class="hi">' + fx(r.l0, 2) + ' m</b></span>';
        }
      }

      mask.addEventListener("input", function (ev) {
        var el = ev.target;
        var mp = el.getAttribute && el.getAttribute("data-m");
        if (!mp || el.type !== "number") { return; }
        var v = parseFloat(el.value);
        if (!isFinite(v)) { return; }
        setPath(mp, v);
        refreshResOnly();
      });

      mask.addEventListener("change", function (ev) {
        var el = ev.target;
        var bp = el.getAttribute && el.getAttribute("data-bpreset");
        if (bp) {
          for (var i = 1; i < beamPresets.length; i++) {
            if (beamPresets[i].id === el.value) {
              cfg[bp].H = beamPresets[i].H;
              cfg[bp].B = beamPresets[i].B;
              cfg[bp].tw = beamPresets[i].tw;
              cfg[bp].tf = beamPresets[i].tf;
              break;
            }
          }
          renderModal();
          return;
        }
        var mp = el.getAttribute && el.getAttribute("data-m");
        if (!mp) { return; }
        if (el.type === "checkbox") {
          setPath(mp, el.checked);
        } else if (mp === "sway") {
          cfg.sway = (el.value === "true");
        } else {
          setPath(mp, el.value);
        }
        renderModal();
      });

      mask.addEventListener("click", function (ev) {
        if (ev.target === mask) { mask.remove(); return; }
        var btn = ev.target.closest("button[data-mact]");
        if (!btn) { return; }
        var act = btn.getAttribute("data-mact");
        if (act === "close") { mask.remove(); return; }
        if (act === "apply") {
          var r = calcNow();
          var modeVal = cfg.sway ? "sway_frame" : "nonsway_frame";
          if (axis === "y") {
            p.endModeY = modeVal;
            p.K1y = r.K1;
            p.K2y = r.K2;
            p.l0yDirect = r.l0;
            p.muCfgY = JSON.parse(JSON.stringify(cfg));
          } else {
            p.endModeX = modeVal;
            p.K1x = r.K1;
            p.K2x = r.K2;
            p.l0xDirect = r.l0;
            p.muCfgX = JSON.parse(JSON.stringify(cfg));
          }
          mask.remove();
          renderAll();
        }
      });

      renderModal();
    }

    paramsHost.addEventListener("click", function (ev) {
      var pcDel = ev.target.closest("button[data-pcsoil-del]");
      if (pcDel && state.type === "pile_cap") {
        var pcpD = state.params.pile_cap;
        if (pcpD && Array.isArray(pcpD.soilLayers) && pcpD.soilLayers.length > 1) {
          pcpD.soilLayers.splice(+pcDel.getAttribute("data-pcsoil-del"), 1);
          renderAll();
        }
        return;
      }
      var pcAdd = ev.target.closest("button[data-pcsoil-add]");
      if (pcAdd && state.type === "pile_cap") {
        var pcpA = state.params.pile_cap;
        if (pcpA) {
          if (!Array.isArray(pcpA.soilLayers)) { pcpA.soilLayers = []; }
          var pcIdx = pcpA.soilLayers.length + 1;
          pcpA.soilLayers.push({ name: pcIdx + "层 粉质粘土", h: 3.0, qsik: 45, qpk: 0, lamU: 0.70 });
          renderAll();
        }
        return;
      }
      var pcRst = ev.target.closest("button[data-pcsoil-reset]");
      if (pcRst && state.type === "pile_cap") {
        var PCr = getPileCapEngine();
        if (PCr && state.params.pile_cap) {
          state.params.pile_cap.soilLayers = PCr.defaultPileSoilLayers();
          renderAll();
        }
        return;
      }
      var rwDel = ev.target.closest("button[data-rwsoil-del]");
      if (rwDel && state.type === "retaining") {
        var rwpD = state.params.retaining;
        if (rwpD && Array.isArray(rwpD.soilLayers) && rwpD.soilLayers.length > 1) {
          rwpD.soilLayers.splice(+rwDel.getAttribute("data-rwsoil-del"), 1);
          renderAll();
        }
        return;
      }
      var rwAdd = ev.target.closest("button[data-rwsoil-add]");
      if (rwAdd && state.type === "retaining") {
        var rwpA = state.params.retaining;
        if (rwpA) {
          if (!Array.isArray(rwpA.soilLayers)) { rwpA.soilLayers = []; }
          var rwIdx = rwpA.soilLayers.length + 1;
          rwpA.soilLayers.push({ name: rwIdx + "层 粉质粘土", h: 2.5, gamma: 19.0, gammaSat: 20.0, phi: 26, c: 8, K: 0.50 });
          renderAll();
        }
        return;
      }
      var rwRst = ev.target.closest("button[data-rwsoil-reset]");
      if (rwRst && state.type === "retaining") {
        var RWr = getRetainingWallEngine();
        if (RWr && state.params.retaining) {
          state.params.retaining.soilLayers = RWr.defaultSoilLayers();
          renderAll();
        }
        return;
      }
      var sDel = ev.target.closest("button[data-soil-del]");
      if (sDel && state.type === "footing") {
        var fpD = state.params.footing;
        if (fpD && Array.isArray(fpD.soilLayers) && fpD.soilLayers.length > 1) {
          fpD.soilLayers.splice(+sDel.getAttribute("data-soil-del"), 1);
          renderAll();
        }
        return;
      }
      var cOptBtn = ev.target.closest("button[data-crane-opt]");
      if (cOptBtn && state.type === "crane") {
        var PKopt = getPkpmEngine();
        var cpO = state.params.crane;
        if (PKopt && typeof PKopt.optimizeCraneSection === "function" && cpO) {
          var opt = PKopt.optimizeCraneSection(cpO);
          if (opt.found && opt.bestParams) {
            ["hw", "tw", "bt", "tt", "bb", "tb", "aStiff"].forEach(function (dk) {
              cpO[dk] = opt.bestParams[dk];
            });
            cpO._atlasId = "";
            var dlt = opt.savingPct >= 0.1 ? ("（较原截面省钢 " + fx(opt.savingPct, 1) + "%）") : (opt.savingPct <= -0.1 ? ("（原截面超限，增重 " + fx(-opt.savingPct, 1) + "%）") : "（已接近最轻）");
            cpO._optNote = "✔ 已优选：上" + cpO.bt + "×" + cpO.tt + " · 腹" + cpO.hw + "×" + cpO.tw + " · 下" + cpO.bb + "×" + cpO.tb + " · " + fx(opt.optKgPerM, 1) + " kg/m " + dlt + " · 试算 " + opt.testedCount + " 组";
          } else {
            cpO._optNote = "✘ 在常用板厚范围内未找到全项通过截面，请增设制动结构或提高钢材等级后重试。";
          }
          renderAll();
        }
        return;
      }
      var sbOptBtn = ev.target.closest("button[data-base-opt]");
      if (sbOptBtn && state.type === "steel_base") {
        var SBO = getSteelConnEngine();
        var bpO = state.params.steel_base;
        if (SBO && typeof SBO.autoDesignSteelBase === "function" && bpO) {
          bpO._autoLockN = false; bpO._autoLockD = false; bpO._autoLockStiff = false;
          var optB = SBO.autoDesignSteelBase(Object.assign({}, bpO, { autoSize: false }));
          if (optB.found && optB.bestParams) {
            ["Lbase", "Bbase", "tBase", "anchorD", "nAnchorSide", "anchorEdge", "nStiffSide", "stiffH", "stiffT", "stiffHf", "washerT", "bootH", "bootT", "bootHf", "bootTopT", "colHf", "useShearKey", "keyB", "keyH", "keyD", "keyTw", "keyHf"].forEach(function (dk) {
              if (optB.bestParams[dk] != null) { bpO[dk] = optB.bestParams[dk]; }
            });
          }
          bpO._optNote = optB.summary;
          renderAll();
        }
        return;
      }
      var sAdd = ev.target.closest("button[data-soil-add]");
      if (sAdd && state.type === "footing") {
        var fpA = state.params.footing;
        if (fpA) {
          if (!Array.isArray(fpA.soilLayers)) { fpA.soilLayers = []; }
          var nextIdx = fpA.soilLayers.length + 1;
          var prevBot = fpA.soilLayers.reduce(function (s, l) { return s + (parseFloat(l.h) || 2); }, 0);
          fpA.soilLayers.push({ name: nextIdx + "层 粉质粘土", type: "clay", h: 3.0, bot: Number((prevBot + 3.0).toFixed(2)), gamma: 19.0, gammaSat: 20.0, Es: 8.0, fak: 180, e0: 0.75 });
          renderAll();
        }
        return;
      }
      var sRst = ev.target.closest("button[data-soil-reset]");
      if (sRst && state.type === "footing") {
        var FTr = getFootingEngine();
        if (FTr && state.params.footing) {
          state.params.footing.soilLayers = FTr.defaultSoilLayers();
          state.params.footing.soilInputMode = "thickness";
          renderAll();
        }
        return;
      }
      var muBtn = ev.target.closest("button[data-open-mu]");
      if (muBtn && state.type === "steel_col") {
        openMuCalcModal(muBtn.getAttribute("data-open-mu"));
        return;
      }
      var b = ev.target.closest("button[data-set-k]");
      if (!b) { return; }
      var k = b.getAttribute("data-set-k"), v = b.getAttribute("data-set-v");
      state.params[state.type][k] = v;
      renderAll();
    });

    // 重置示例
    q("#tbx-reset").addEventListener("click", function () {
      var c = curCode;
      if (state.type === "beam") { state.params.beam = defaultBeamParams(c); }
      else if (state.type === "slab") { state.params.slab = defaultSlabParams(c); }
      else if (state.type === "steel") {
        var stR = getSteelEngine();
        if (stR) { state.params.steel = stR.defaultSteelParams(state.params.steel ? state.params.steel.code : "GB50017-2017"); }
      }
      else if (state.type === "steel_col") {
        var stRC = getSteelEngine();
        if (stRC) { state.params.steel_col = stRC.defaultSteelColParams(state.params.steel_col ? state.params.steel_col.code : "GB50017-2017"); }
      }
      else if (state.type === "footing") {
        var ftR = getFootingEngine();
        if (ftR) { state.params.footing = ftR.defaultFootingParams(c); }
      }
      else if (state.type === "purlin") {
        var pkR = getPkpmEngine();
        if (pkR) { state.params.purlin = pkR.defaultPurlinParams(); }
      }
      else if (state.type === "girt") {
        var pkGR = getPkpmEngine();
        if (pkGR) { state.params.girt = pkGR.defaultGirtParams(); }
      }
      else if (state.type === "crane") {
        var pkCR = getPkpmEngine();
        if (pkCR) { state.params.crane = pkCR.defaultCraneParams(); }
      }
      else if (state.type === "stair") {
        var strR = getStairEngine();
        if (strR) { state.params.stair = strR.defaultStairParams(c); }
      }
      else if (state.type === "retaining") {
        var rwR = getRetainingWallEngine();
        if (rwR) {
          var prevMode = state.params.retaining ? state.params.retaining.wallMode : "basement";
          var defRw = rwR.defaultRetainingWallParams(c);
          defRw.wallMode = prevMode;
          if (prevMode === "pool") { defRw.gammaW_load = 1.27; defRw.gammaG = 1.27; defRw.gammaQ = 1.40; defRw.topBC = "free"; defRw.cIn = 40; }
          state.params.retaining = defRw;
        }
      }
      else if (state.type === "embed_anchor") {
        var ecR = getEmbedCorbelEngine();
        if (ecR) { state.params.embed_anchor = ecR.defaultEmbedAnchorParams(c); }
      }
      else if (state.type === "corbel") {
        var cbR = getEmbedCorbelEngine();
        if (cbR) { state.params.corbel = cbR.defaultCorbelParams(c); }
      }
      else if (state.type === "steel_base") {
        var sbR = getSteelConnEngine();
        if (sbR) { state.params.steel_base = sbR.defaultSteelBaseParams(); }
      }
      else if (state.type === "steel_conn") {
        var scR = getSteelConnEngine();
        if (scR) { state.params.steel_conn = scR.defaultSteelConnParams(); }
      }
      else if (state.type === "pile_cap") {
        var pcR = getPileCapEngine();
        if (pcR) { state.params.pile_cap = pcR.defaultPileCapParams(c); }
      }
      else if (state.type === "retro_cfrp") {
        var rcR = getRetroBondEngine();
        if (rcR) { state.params.retro_cfrp = rcR.defaultRetroCfrpParams(); }
      }
      else if (state.type === "retro_steelplate") {
        var rpR = getRetroBondEngine();
        if (rpR) { state.params.retro_steelplate = rpR.defaultRetroSteelPlateParams(); }
      }
      else if (state.type === "retro_enlarge") {
        var reR = getRetroSectionEngine();
        if (reR) { state.params.retro_enlarge = reR.defaultRetroEnlargeParams(); }
      }
      else if (state.type === "retro_encase") {
        var rkR = getRetroSectionEngine();
        if (rkR) { state.params.retro_encase = rkR.defaultRetroEncaseParams(); }
      }
      else { state.params.column = defaultColParams(c); }
      renderAll();
    });

    function importPickedInfo(info) {
      if (!info) { return false; }
      if (info.kind === "footing") {
        if (!state.params.footing) { return false; }
        state.type = "footing";
        syncActiveTool("footing");
        var fp = state.params.footing;
        fp.loadInputMode = info.hasRealUls ? "both" : "sls";
        fp.Nk = Number((info.Nk || 0).toFixed(1));
        fp.Mxk = Number((info.Mxk || 0).toFixed(2));
        fp.Myk = Number((info.Myk || 0).toFixed(2));
        fp.Vxk = Number((info.Vxk || 0).toFixed(2));
        fp.Vyk = Number((info.Vyk || 0).toFixed(2));
        fp.Nd = Number((info.Nd != null ? info.Nd : fp.Nk * (fp.loadFactor || 1.35)).toFixed(1));
        fp.Mxd = Number((info.Mxd != null ? info.Mxd : fp.Mxk * (fp.loadFactor || 1.35)).toFixed(2));
        fp.Myd = Number((info.Myd != null ? info.Myd : fp.Myk * (fp.loadFactor || 1.35)).toFixed(2));
        fp.Vxd = Number((info.Vxd != null ? info.Vxd : fp.Vxk * (fp.loadFactor || 1.35)).toFixed(2));
        fp.Vyd = Number((info.Vyd != null ? info.Vyd : fp.Vyk * (fp.loadFactor || 1.35)).toFixed(2));
        if (info.colB > 0) { fp.pedB = Number(Math.max(0.25, info.colB).toFixed(2)); }
        if (info.colH > 0) { fp.pedH = Number(Math.max(0.25, info.colH).toFixed(2)); }
        if (info.conc && /^C(25|30|35|40|45)$/i.test(info.conc)) { fp.conc = info.conc.toUpperCase(); }
        renderAll();
        return true;
      }
      if (info.kind === "slab") {
        if (!state.params.slab) { return false; }
        state.type = "slab";
        syncActiveTool("slab");
        var sp = state.params.slab;
        sp.inputMode = "load";
        if (info.lx > 0 && info.ly > 0) {
          var s1 = Math.min(info.lx, info.ly);
          var s2 = Math.max(info.lx, info.ly);
          sp.lx = Number(s1.toFixed(2));
          sp.ly = Number(s2.toFixed(2));
          sp.slabType = (s2 / Math.max(s1, 0.1) > 2.0) ? "oneway" : "twoway";
        }
        if (info.h > 0) { sp.h = Math.round(info.h); }
        if (info.conc && CONC[info.conc]) { sp.conc = info.conc; }
        if (info.rebar && REBAR[info.rebar]) { sp.rebar = info.rebar; }
        if (info.gk != null && isFinite(info.gk) && info.gk >= 0) { sp.gk = Number(info.gk.toFixed(2)); }
        if (info.qk != null && isFinite(info.qk) && info.qk >= 0) { sp.qk = Number(info.qk.toFixed(2)); }
        renderAll();
        return true;
      }
      var useSteel = !!(info.isSteel || (info.sec && (info.sec.type === "I" || info.sec.type === "box" || info.sec.type === "pipe")));
      var targetType = useSteel ? ((info.kind === "col" || info.kind === "brace") ? "steel_col" : "steel") : ((info.kind === "col") ? "column" : "beam");
      state.type = targetType;
      syncActiveTool(targetType);
      var p = state.params[targetType];
      if (targetType === "steel" || targetType === "steel_col") {
        var sc = info.sec || {};
        if (sc.type === "I") {
          p.secType = "H";
          p.H = Math.round((sc.h || 0.4) * 1000);
          p.B = Math.round((sc.b || 0.2) * 1000);
          p.tw = Number(((sc.tw || 0.008) * 1000).toFixed(1));
          p.tf = Number(((sc.tf || 0.013) * 1000).toFixed(1));
          if (sc.hEnd > 0 && Math.abs(sc.hEnd - (sc.h || 0)) > 1e-4) {
            p.isTapered = true;
            p.hEnd = Math.round(sc.hEnd * 1000);
            p.taperPos = 0.5;
            if (targetType === "steel") { p.Lmem = Number((info.L || 6).toFixed(2)); }
          } else {
            p.isTapered = false;
          }
        } else if (sc.type === "box") {
          p.secType = "box";
          p.H = Math.round((sc.h || 0.3) * 1000);
          p.B = Math.round((sc.b || 0.3) * 1000);
          var twb = sc.tw || sc.t || 0.01;
          var tfb = sc.tf || sc.t || twb;
          p.tw = Number((twb * 1000).toFixed(1));
          p.tf = Number((tfb * 1000).toFixed(1));
          if (sc.hEnd > 0 && Math.abs(sc.hEnd - (sc.h || 0)) > 1e-4) {
            p.isTapered = true;
            p.hEnd = Math.round(sc.hEnd * 1000);
            p.taperPos = 0.5;
            if (targetType === "steel") { p.Lmem = Number((info.L || 6).toFixed(2)); }
          } else {
            p.isTapered = false;
          }
        } else if (sc.type === "pipe") {
          p.secType = "pipe";
          p.isTapered = false;
          p.D = Math.round((sc.d || 0.3) * 1000);
          p.t = Number(((sc.t || 0.008) * 1000).toFixed(1));
        } else if (sc.type === "circle") {
          p.secType = "pipe";
          p.isTapered = false;
          p.D = Math.round((sc.d || 0.25) * 1000);
          p.t = Math.max(4, Math.round(p.D * 0.04));
        } else {
          p.secType = "box";
          p.isTapered = false;
          p.H = Math.round((info.h || 0.3) * 1000);
          p.B = Math.round((info.b || 0.15) * 1000);
          p.tw = 8; p.tf = 8;
        }
        if (info.conc && /Q(235|345|355|390|420|460)/i.test(info.conc)) {
          var gStr = info.conc.toUpperCase().replace("Q345", "Q355");
          if (getSteelEngine() && getSteelEngine().STEEL_GRADES[gStr]) { p.grade = gStr; }
        }
        if (targetType === "steel_col") {
          p.Hcol = Number((info.L || 4.5).toFixed(2));
          if (info.kind === "brace") { p.endModeX = "pin_pin"; p.endModeY = "pin_pin"; }
          p.N = Number((info.N || 0).toFixed(1));
          p.Mx = Number(Math.abs(info.M || 0).toFixed(2));
          p.Vy = Number(Math.abs(info.V || 0).toFixed(1));
          p.My = 0; p.Vx = 0; p.T = 0;
        } else {
          p.l0x = Number((info.L || 6).toFixed(2));
          p.l0y = Number((Math.min(info.L || 6, 3.0)).toFixed(2));
          p.N = Number((info.N || 0).toFixed(1));
          p.Mx = Number(Math.abs(info.M || 0).toFixed(2));
          p.Vy = Number(Math.abs(info.V || 0).toFixed(1));
          p.My = 0; p.Vx = 0; p.T = 0;
        }
        renderAll();
        return true;
      }
      p.inputMode = "force";
      if (info.b) { p.b = Math.round(info.b * 1000); }
      if (info.h) { p.h = Math.round(info.h * 1000); }
      if (info.conc && CONC[info.conc]) { p.conc = info.conc; }
      if (info.rebar && REBAR[info.rebar]) { p.rebar = info.rebar; }
      if (targetType === "beam") {
        p.l0 = Number((info.L || 6).toFixed(2));
        p.Md = Number(Math.abs(info.M || 0).toFixed(2));
        p.Mk = Number((p.Md / 1.3).toFixed(2));
        p.Mq = Number((p.Md / 1.5).toFixed(2));
        p.Vd = Number(Math.abs(info.V || 0).toFixed(2));
        if (info.seismic && SEISMIC_COL[info.seismic]) { p.seismic = info.seismic; }
      } else {
        p.H0 = Number((info.L || 4).toFixed(2));
        p.Nd = Number(Math.abs(info.N || 0).toFixed(1));
        p.Mxd = Number(Math.abs(info.M || 0).toFixed(2));
        p.Myd = 0;
        p.Vyd = Number(Math.abs(info.V || 0).toFixed(2));
        p.Vxd = 0;
        p.Nk = Number((p.Nd / 1.3).toFixed(1));
        p.Mxk = Number((p.Mxd / 1.3).toFixed(2));
        p.Myk = 0;
      }
      renderAll();
      return true;
    }

    // 从模型交互点选导入（若宿主提供 onRequestPick，先切回模型选择，再自动回到工具箱并导入）
    q("#tbx-import").addEventListener("click", function () {
      if (typeof hooks.onRequestPick === "function") {
        hooks.onRequestPick();
        return;
      }
      if (!hooks.getSelectedMember) { return; }
      var info = hooks.getSelectedMember();
      if (!info) {
        alert("请先在模型视图中选中一根梁、柱或钢构件杆件，再点击「导入选中构件」。");
        return;
      }
      importPickedInfo(info);
    });

    // 复制计算书
    q("#tbx-copy").addEventListener("click", function () {
      if (!state.lastRes) { return; }
      var txt = renderCalcText(state.type, state.lastRes, state.calcMode);
      var btn = q("#tbx-copy");
      var done = function () {
        btn.textContent = "已复制 ✔";
        setTimeout(function () { btn.textContent = "复制计算书"; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(done).catch(function () {
          var ta = document.createElement("textarea");
          ta.value = txt; document.body.appendChild(ta); ta.select();
          try { document.execCommand("copy"); } catch (e) {}
          ta.remove(); done();
        });
      } else {
        var ta = document.createElement("textarea");
        ta.value = txt; document.body.appendChild(ta); ta.select();
        try { document.execCommand("copy"); } catch (e) {}
        ta.remove(); done();
      }
    });

    // 打印 / 导出 PDF（复用主页面 #printArea，始终使用白底亮色矢量图）
    q("#tbx-print").addEventListener("click", function () {
      if (!state.lastRes) { return; }
      var pa = document.getElementById("printArea");
      if (!pa) { window.print(); return; }
      var printSvg = renderSchematicSVG(state.type, state.lastRes, true, "both", state.colLeftView);
      var calcHtml = renderCalcHtml(state.type, state.lastRes, state.calcMode, true);
      pa.innerHTML = '<div class="tbx-print-wrap">' + printSvg + calcHtml + '</div>';
      window.print();
    });

    // 关闭返回模型
    q("#tbx-close").addEventListener("click", function () {
      if (hooks.onClose) { hooks.onClose(); }
    });

    // 工具箱标签条手拖动横向滚动 + 滚轮横向滚动 + 边缘渐隐提示
    (function initTabsDragScroll() {
      var tabs = q("#tbx-mtabs");
      var wrap = q("#tbx-tabs-wrap");
      if (!tabs || !wrap) { return; }
      function syncFade() {
        var maxS = Math.max(0, tabs.scrollWidth - tabs.clientWidth);
        wrap.classList.toggle("can-left", tabs.scrollLeft > 4);
        wrap.classList.toggle("can-right", maxS - tabs.scrollLeft > 4);
      }
      var down = false, moved = false, startX = 0, startSL = 0;
      tabs.addEventListener("mousedown", function (ev) {
        if (ev.button !== 0) { return; }
        down = true; moved = false;
        startX = ev.clientX; startSL = tabs.scrollLeft;
      });
      window.addEventListener("mousemove", function (ev) {
        if (!down) { return; }
        var dx = ev.clientX - startX;
        if (!moved && Math.abs(dx) > 5) {
          moved = true;
          tabs.classList.add("is-dragging");
        }
        if (moved) {
          tabs.scrollLeft = startSL - dx;
          syncFade();
          ev.preventDefault();
        }
      });
      window.addEventListener("mouseup", function () {
        if (!down) { return; }
        down = false;
        tabs.classList.remove("is-dragging");
        if (moved) {
          // 阻止本次松开鼠标触发误切换标签
          var suppress = function (cev) { cev.stopPropagation(); cev.preventDefault(); };
          tabs.addEventListener("click", suppress, { capture: true, once: true });
          setTimeout(function () { tabs.removeEventListener("click", suppress, { capture: true }); }, 60);
        }
      });
      // 滚轮垂直滚动自动映射为标签条横向滚动
      tabs.addEventListener("wheel", function (ev) {
        if (tabs.scrollWidth <= tabs.clientWidth + 1) { return; }
        if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
          tabs.scrollLeft += ev.deltaY;
          syncFade();
          ev.preventDefault();
        }
      }, { passive: false });
      tabs.addEventListener("scroll", syncFade);
      window.addEventListener("resize", syncFade);
      // 切换激活项时自动滚入视野
      var origTabsClick = tabs.addEventListener.bind(tabs);
      origTabsClick("click", function (ev) {
        var b = ev.target.closest && ev.target.closest("button[data-mtype]");
        if (b && typeof b.scrollIntoView === "function") {
          setTimeout(function () { b.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" }); syncFade(); }, 0);
        }
      });
      setTimeout(syncFade, 60);
    })();

    // 左侧工具面板（#tbx-side-nav）超出容器高度时支持手拖动纵向滚动 + 边缘渐隐提示（与顶部工具条 #ribbonBar 手感一致）
    (function initSideNavDragScroll() {
      if (!navHost) { return; }
      var sideNav = navHost.querySelector("#tbx-side-nav");
      if (!sideNav) { return; }
      var scroller = navHost.closest(".ctrl-body") || navHost.parentElement;
      if (!scroller) { return; }

      function syncSideOverflow() {
        if (!navHost || navHost.classList.contains("hidden")) {
          scroller.classList.remove("tbx-nav-can-top", "tbx-nav-can-bottom");
          sideNav.classList.remove("tbx-nav-overflow");
          return;
        }
        var maxS = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        var hasOverflow = maxS > 2;
        sideNav.classList.toggle("tbx-nav-overflow", hasOverflow);
        scroller.classList.toggle("tbx-nav-can-top", hasOverflow && scroller.scrollTop > 2);
        scroller.classList.toggle("tbx-nav-can-bottom", hasOverflow && maxS - scroller.scrollTop > 2);
      }

      var down = false, moved = false, startY = 0, startST = 0;
      sideNav.addEventListener("mousedown", function (ev) {
        if (ev.button !== 0) { return; }
        if (scroller.scrollHeight <= scroller.clientHeight + 2) { return; }
        var tag = ev.target && ev.target.tagName ? ev.target.tagName.toUpperCase() : "";
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "OPTION") { return; }
        down = true; moved = false;
        startY = ev.clientY; startST = scroller.scrollTop;
      });
      window.addEventListener("mousemove", function (ev) {
        if (!down) { return; }
        var dy = ev.clientY - startY;
        if (!moved && Math.abs(dy) > 5) {
          moved = true;
          sideNav.classList.add("tbx-nav-dragging");
        }
        if (moved) {
          scroller.scrollTop = startST - dy;
          syncSideOverflow();
          ev.preventDefault();
        }
      });
      window.addEventListener("mouseup", function () {
        if (!down) { return; }
        down = false;
        sideNav.classList.remove("tbx-nav-dragging");
        if (moved) {
          var suppress = function (cev) { cev.stopPropagation(); cev.preventDefault(); };
          sideNav.addEventListener("click", suppress, { capture: true, once: true });
          setTimeout(function () { sideNav.removeEventListener("click", suppress, { capture: true }); }, 60);
        }
      });
      // 触摸屏手拖动支持
      var tDown = false, tMoved = false, tStartY = 0, tStartST = 0;
      sideNav.addEventListener("touchstart", function (ev) {
        if (!ev.touches || ev.touches.length !== 1) { return; }
        if (scroller.scrollHeight <= scroller.clientHeight + 2) { return; }
        tDown = true; tMoved = false;
        tStartY = ev.touches[0].clientY; tStartST = scroller.scrollTop;
      }, { passive: true });
      sideNav.addEventListener("touchmove", function (ev) {
        if (!tDown || !ev.touches || ev.touches.length !== 1) { return; }
        var dy = ev.touches[0].clientY - tStartY;
        if (!tMoved && Math.abs(dy) > 5) { tMoved = true; }
        if (tMoved) {
          scroller.scrollTop = tStartST - dy;
          syncSideOverflow();
          ev.preventDefault();
        }
      }, { passive: false });
      sideNav.addEventListener("touchend", function () { tDown = false; }, { passive: true });

      scroller.addEventListener("scroll", syncSideOverflow, { passive: true });
      window.addEventListener("resize", syncSideOverflow);
      if (typeof MutationObserver === "function") {
        var mo = new MutationObserver(syncSideOverflow);
        mo.observe(navHost, { attributes: true, attributeFilter: ["class"] });
      }
      setTimeout(syncSideOverflow, 80);
    })();

    // 拖拽调整左右分栏比例
    (function initResizer() {
      var resizer = q("#tbx-resizer"), split = q("#tbx-split"), left = q("#tbx-left");
      var dragging = false;
      resizer.addEventListener("mousedown", function (ev) {
        dragging = true;
        document.body.classList.add("tbx-resizing");
        ev.preventDefault();
      });
      window.addEventListener("mousemove", function (ev) {
        if (!dragging) { return; }
        var rect = split.getBoundingClientRect();
        if (rect.width < 200) { return; }
        var pct = clamp((ev.clientX - rect.left) / rect.width * 100, 32, 66);
        state.leftPct = pct;
        left.style.flex = "0 0 " + pct.toFixed(1) + "%";
      });
      window.addEventListener("mouseup", function () {
        if (!dragging) { return; }
        dragging = false;
        document.body.classList.remove("tbx-resizing");
      });
    })();

    renderAll();

    return {
      refreshTheme: function () { renderOutputsOnly(); },
      setCodeConc: function (c) {
        if (curCode === c) { return; }
        curCode = c;
        if (elCode) { elCode.value = c; }
        ["beam", "slab", "column", "footing", "stair", "retaining", "embed_anchor", "corbel", "pile_cap"].forEach(function (k) { if (state.params[k]) { state.params[k].codeConc = c; } });
        renderOutputsOnly();
      },
      setMemberType: function (t) {
        if (!state.params[t]) { return; }
        state.type = t;
        renderAll();
      },
      importPicked: importPickedInfo,
      setCalcMode: function (m) {
        if (m !== "simple" && m !== "detail") { return; }
        state.calcMode = m;
        q("#tbx-modeseg").querySelectorAll("button").forEach(function (x) {
          x.classList.toggle("active", x.getAttribute("data-cmode") === m);
        });
        renderOutputsOnly();
      },
      getState: function () { return state; },
      recompute: renderOutputsOnly
    };
  }

  var api = {
    CONC: CONC, REBAR: REBAR, ENV_INFO: ENV_INFO, SEISMIC_COL: SEISMIC_COL,
    BEAM_DIAS: BEAM_DIAS, SLAB_DIAS: SLAB_DIAS, COL_DIAS: COL_DIAS,
    layoutMultiRowBars: layoutMultiRowBars,
    solveBeamAnalysis: solveBeamAnalysis,
    solveSlabEdges: solveSlabEdges,
    cycleBeamEnd: cycleBeamEnd,
    cycleEdgeState: cycleEdgeState,
    defaultBeamParams: defaultBeamParams,
    defaultSlabParams: defaultSlabParams,
    defaultColParams: defaultColParams,
    calcBeam: calcBeam,
    calcSlab: calcSlab,
    calcColumn: calcColumn,
    calcSteel: function (raw) { var st = getSteelEngine(); return st ? st.calcSteel(raw) : null; },
    calcSteelColumn: function (raw) { var st = getSteelEngine(); return st ? st.calcSteelColumn(raw) : null; },
    calcFooting: function (raw) { var ft = getFootingEngine(); return ft ? ft.calcFooting(raw) : null; },
    calcPurlin: function (raw) { var pk = getPkpmEngine(); return pk ? pk.calcPurlin(raw) : null; },
    calcGirt: function (raw) { var pk = getPkpmEngine(); return pk ? pk.calcGirt(raw) : null; },
    calcCrane: function (raw) { var pk = getPkpmEngine(); return pk ? pk.calcCrane(raw) : null; },
    calcStair: function (raw) { var st = getStairEngine(); return st ? st.calcStair(raw) : null; },
    calcRetainingWall: function (raw) { var rw = getRetainingWallEngine(); return rw ? rw.calcRetainingWall(raw) : null; },
    calcEmbedAnchor: function (raw) { var ec = getEmbedCorbelEngine(); return ec ? ec.calcEmbedAnchor(raw) : null; },
    calcCorbel: function (raw) { var cb = getEmbedCorbelEngine(); return cb ? cb.calcCorbel(raw) : null; },
    autoDesignSteelBase: function (raw) { var sb = getSteelConnEngine(); return sb && sb.autoDesignSteelBase ? sb.autoDesignSteelBase(raw) : null; },
    calcSteelBase: function (raw) { var sb = getSteelConnEngine(); return sb ? sb.calcSteelBase(raw) : null; },
    calcSteelConn: function (raw) { var sc = getSteelConnEngine(); return sc ? sc.calcSteelConn(raw) : null; },
    calcPileCap: function (raw) { var pc = getPileCapEngine(); return pc ? pc.calcPileCap(raw) : null; },
    calcRetroCfrp: function (raw) { var rc = getRetroBondEngine(); return rc ? rc.calcRetroCfrp(raw) : null; },
    calcRetroSteelPlate: function (raw) { var rp = getRetroBondEngine(); return rp ? rp.calcRetroSteelPlate(raw) : null; },
    calcRetroEnlarge: function (raw) { var re = getRetroSectionEngine(); return re ? re.calcRetroEnlarge(raw) : null; },
    calcRetroEncase: function (raw) { var rk = getRetroSectionEngine(); return rk ? rk.calcRetroEncase(raw) : null; },
    renderSchematicSVG: renderSchematicSVG,
    renderCalcHtml: renderCalcHtml,
    renderCalcText: renderCalcText,
    mount: mount
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.FrameToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
