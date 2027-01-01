/**
 * FrameLab 钢筋混凝土精细化算量与主体预算引擎 (FrameRebarTakeoff)
 * 对标：YJK-SMART 智算工程量 / 广联达 GTJ
 * 规范：22G101-1/2/3（兼容 16G101）、GB 50010-2010(2024)、GB 50011、GB 50854、GB/T 1499
 * 零 DOM 依赖，支持浏览器主线程、Web Worker、Neutralino 及 Node.js 无头引擎。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.FrameRebarTakeoff = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  "use strict";

  var VERSION = "1.0.0";

  /* =========================================================================
   * 1. 规范基准参数表 (22G101-1 P61 / 16G101-1 P57 / GB/T 1499)
   * ========================================================================= */

  var CONC_GRADES = ["C20", "C25", "C30", "C35", "C40", "C45", "C50", "C55", "C60"];

  // 受拉钢筋基本锚固长度倍数 lab = k * d
  var LAB_MULT_TABLE = {
    HPB300: {
      le25: [40, 34, 30, 28, 25, 24, 23, 22, 21],
      gt25: [44, 37, 33, 31, 28, 26, 25, 24, 23]
    },
    HRB400: {
      le25: [46, 40, 35, 32, 29, 27, 26, 25, 24],
      gt25: [51, 44, 39, 35, 32, 30, 29, 27, 26]
    },
    HRB500: {
      le25: [58, 50, 43, 40, 36, 34, 32, 31, 30],
      gt25: [64, 55, 48, 44, 40, 38, 35, 34, 33]
    }
  };

  // GB/T 1499 国标公称线密度 (kg/m)
  var NOMINAL_WEIGHT_KG_M = {
    6: 0.222,
    6.5: 0.260,
    8: 0.395,
    10: 0.617,
    12: 0.888,
    14: 1.210,
    16: 1.580,
    18: 2.000,
    20: 2.470,
    22: 2.980,
    25: 3.850,
    28: 4.830,
    32: 6.310,
    36: 7.990,
    40: 9.870
  };

  var GRADE_TO_TAG = { HPB300: "A", HRB335: "B", HRB400: "C", HRB500: "D" };
  var TAG_TO_GRADE = { A: "HPB300", B: "HRB400", C: "HRB400", D: "HRB500", "Φ": "HPB300", "φ": "HPB300" };

  function num(v, def) {
    if (v == null || v === "") { return def === undefined ? 0 : def; }
    var n = Number(v);
    return isFinite(n) ? n : (def === undefined ? 0 : def);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escXml(s) {
    return escHtml(s).replace(/'/g, "&apos;");
  }

  function fmtN(v, dec) {
    var n = Number(v);
    if (!isFinite(n)) { return "0"; }
    return n.toFixed(dec == null ? 2 : dec);
  }

  function fmtInt(v) {
    var n = Math.round(Number(v) || 0);
    return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function normalizeConcGrade(label) {
    var m = String(label || "C30").toUpperCase().match(/C(\d{2})/);
    var val = m ? Number(m[1]) : 30;
    if (val <= 20) { return "C20"; }
    if (val >= 60) { return "C60"; }
    var idx = Math.round((val - 20) / 5);
    return CONC_GRADES[clamp(idx, 0, CONC_GRADES.length - 1)];
  }

  function normalizeRebarGrade(gOrTag, dia) {
    if (!gOrTag) { return (num(dia, 16) <= 6.5) ? "HPB300" : "HRB400"; }
    var s = String(gOrTag).trim().toUpperCase();
    if (s === "HPB300" || s === "A" || s === "Φ" || s === "φ") { return "HPB300"; }
    if (s === "HRB500" || s === "D") { return "HRB500"; }
    if (s === "HRB400" || s === "C" || s === "HRB400E" || s === "HRB335" || s === "B") { return "HRB400"; }
    return "HRB400";
  }

  function gradeToTag(grade) {
    return GRADE_TO_TAG[normalizeRebarGrade(grade)] || "C";
  }

  function isSteelLabel(label) {
    var s = String(label || "").toUpperCase();
    return /^Q\d{3}/.test(s) || s.indexOf("STEEL") >= 0 || s.indexOf("钢") >= 0;
  }

  function diaBandKey(dia) {
    var d = num(dia, 16);
    if (d <= 10) { return "d_le_10"; }
    if (d <= 14) { return "d_12_14"; }
    if (d <= 25) { return "d_16_25"; }
    return "d_ge_28";
  }

  function couplerBandKey(dia) {
    var d = num(dia, 16);
    if (d <= 20) { return "16_20"; }
    if (d <= 25) { return "22_25"; }
    return "ge_28";
  }

  function defaultConfig(overrides) {
    return Object.assign({
      codeEdition: "22G101",
      lengthMode: "budget_outer",          // "budget_outer" | "shop_centerline"
      anchorageRoundingMode: "table_kd",   // "table_kd" | "exact_mm"
      unitWeightMode: "gbt1499",           // "gbt1499" | "formula"
      stirrupHookMode: "gtj_exact",        // "gtj_exact" | "classic_11_9d"
      startOffsetMm: 50,                   // 50 | "half_s"
      countRoundMode: "ceil_plus_1",       // "ceil_plus_1" | "round_plus_1"
      epoxyCoated: false,

      foundationScope: "withDowels",       // "superOnly" | "withDowels" | "fullBuilding"
      virtualFndThickMm: 800,
      virtualFndCoverMm: 40,
      includeMeasureBars: true,

      stockLengthHorizMm: 9000,
      stockLengthVertMm: 9000,
      horizMechMinDia: 16,
      vertWeldMinDia: 14,
      vertMechMinDia: 22,
      beamLapRatioPct: 25,
      vertLapRatioPct: 50,

      beamBotContinuousMode: "per_span",   // "per_span" | "continuous"
      wklEndBendToBottom: true,
      wallTieLayout: "plum",               // "plum" | "rect"
      wallTieSpacingMm: 600,
      slabNegMeasureFrom: "beam_center",   // "beam_center" | "beam_face"
      slabNegRatioInterior: 0.25,
      slabChairSpacingMm: 1000,
      concBeamSlabRule: "beam_to_slab_bot" // "beam_to_slab_bot" | "beam_full_h"
    }, overrides || {});
  }

  function defaultPriceConfig(overrides) {
    var base = {
      preset: "all_in",                    // "all_in" (含人工辅材综合单价) | "material_only" (纯主材参考价)
      rebarLossPct: 2.0,
      concLossPct: 1.5,
      includeFormwork: false,
      rebar: {
        HPB300_d_le_10: 5150,
        HRB400_d_le_10: 5050,
        HRB400_d_12_14: 4900,
        HRB400_d_16_25: 4800,
        HRB400_d_ge_28: 4950,
        HRB500_all: 5250
      },
      joints: {
        coupler_16_20: 8.5,
        coupler_22_25: 12.0,
        coupler_ge_28: 18.0,
        weld_esw: 4.5
      },
      concrete: {
        C20: 410, C25: 430, C30: 450, C35: 475,
        C40: 505, C45: 540, C50: 585, C55: 620, C60: 660
      },
      steelLossPct: 3.0,
      boltLossPct: 2.0,
      steel: {
        Q235: 7600,
        Q355: 8100
      },
      steelMulti: {
        colTon: 6600,
        beamTon: 6200,
        braceTon: 6300,
        connTon: 6800,
        hsBoltSet: 8.5,
        anchorBoltSet: 45.0,
        studEach: 5.5,
        deckM2: 145,
        firePaintM2: 68,
        antiRustM2: 32
      },
      formworkPerM2: 58.0
    };
    if (overrides && overrides.preset === "material_only" && !overrides.rebar) {
      base.preset = "material_only";
      base.rebar = {
        HPB300_d_le_10: 3850,
        HRB400_d_le_10: 3750,
        HRB400_d_12_14: 3650,
        HRB400_d_16_25: 3550,
        HRB400_d_ge_28: 3680,
        HRB500_all: 3950
      };
      base.joints = { coupler_16_20: 4.5, coupler_22_25: 7.0, coupler_ge_28: 11.0, weld_esw: 2.0 };
      base.concrete = {
        C20: 340, C25: 360, C30: 380, C35: 405,
        C40: 435, C45: 470, C50: 515, C55: 550, C60: 590
      };
      base.steelMulti = {
        colTon: 4650, beamTon: 4450, braceTon: 4500, connTon: 4750,
        hsBoltSet: 5.2, anchorBoltSet: 28.0, studEach: 3.0,
        deckM2: 88, firePaintM2: 38, antiRustM2: 16
      };
      base.formworkPerM2 = 28.0;
    }
    if (!overrides) { return base; }
    var out = Object.assign({}, base, overrides);
    if (overrides.rebar) { out.rebar = Object.assign({}, base.rebar, overrides.rebar); }
    if (overrides.joints) { out.joints = Object.assign({}, base.joints, overrides.joints); }
    if (overrides.concrete) { out.concrete = Object.assign({}, base.concrete, overrides.concrete); }
    if (overrides.steel) { out.steel = Object.assign({}, base.steel, overrides.steel); }
    if (overrides.steelMulti) { out.steelMulti = Object.assign({}, base.steelMulti, overrides.steelMulti); }
    return out;
  }

  function seismicZetaAE(seismicId) {
    var s = String(seismicId || "g2").toLowerCase();
    if (s === "g1" || s === "g2" || s === "1" || s === "2" || s === "一级" || s === "二级") { return 1.15; }
    if (s === "g3" || s === "3" || s === "三级") { return 1.05; }
    return 1.00;
  }

  function lapRatioZetaL(pct) {
    var p = num(pct, 25);
    if (p <= 25) { return 1.2; }
    if (p <= 50) { return 1.4; }
    return 1.6;
  }

  function lookupAnchorage(concGrade, rebarGrade, dia, seismicId, cfg) {
    cfg = cfg || defaultConfig();
    var cG = normalizeConcGrade(concGrade);
    var rG = normalizeRebarGrade(rebarGrade, dia);
    var d = Math.max(6, num(dia, 16));
    var cIdx = CONC_GRADES.indexOf(cG);
    if (cIdx < 0) { cIdx = 2; } // C30
    var row = (LAB_MULT_TABLE[rG] || LAB_MULT_TABLE.HRB400)[d > 25 ? "gt25" : "le25"];
    var kLab = row[cIdx];
    var zetaAE = seismicZetaAE(seismicId);
    var zetaA = cfg.epoxyCoated ? 1.25 : 1.0;

    var kLabE = Math.round(kLab * zetaAE);
    var lab = Math.round(kLab * d);
    var labE = (cfg.anchorageRoundingMode === "exact_mm")
      ? Math.round(lab * zetaAE)
      : Math.round(kLabE * d);

    var la = Math.max(Math.round(zetaA * lab), 200);
    var laE = Math.max(Math.round(zetaA * labE), 200);
    var zetaL = lapRatioZetaL(cfg.lapRatioPct != null ? cfg.lapRatioPct : cfg.beamLapRatioPct);
    var ll = Math.max(Math.round(zetaL * la), 300);
    var llE = Math.max(Math.round(zetaL * laE), 300);

    return {
      concGrade: cG,
      rebarGrade: rG,
      dia: d,
      seismicId: seismicId || "g2",
      zetaAE: zetaAE,
      kLab: kLab,
      kLabE: kLabE,
      lab: lab,
      labE: labE,
      la: la,
      laE: laE,
      ll: ll,
      llE: llE
    };
  }

  function lookupUnitWeight(dia, cfg) {
    var d = num(dia, 16);
    if (cfg && cfg.unitWeightMode === "formula") {
      return Number((0.00616538 * d * d).toFixed(4));
    }
    if (NOMINAL_WEIGHT_KG_M[d] != null) {
      return NOMINAL_WEIGHT_KG_M[d];
    }
    return Number((0.00616538 * d * d).toFixed(3));
  }

  function bendInnerDia(dia, grade) {
    var d = num(dia, 16);
    var g = normalizeRebarGrade(grade, d);
    if (g === "HPB300") { return 2.5 * d; }
    if (g === "HRB500") { return (d <= 25 ? 6 : 7) * d; }
    return (d <= 25 ? 4 : 6) * d;
  }

  function calcBendDeductMm(angleDeg, dia, grade, cfg) {
    if (!cfg || cfg.lengthMode !== "shop_centerline") { return 0; }
    var d = num(dia, 16);
    var D = bendInnerDia(d, grade);
    var rad = Math.abs(num(angleDeg, 90)) * Math.PI / 180;
    if (rad < 1e-6) { return 0; }
    return Math.max(0, 2 * (D / 2 + d) * Math.tan(rad / 2) - (D / 2 + d / 2) * rad);
  }

  function calcHook135AddMm(dia, grade, seismicId, cfg) {
    cfg = cfg || defaultConfig();
    var d = num(dia, 8);
    var g = normalizeRebarGrade(grade, d);
    var isSeis = String(seismicId || "g2").toLowerCase() !== "none";
    var lSt = isSeis ? Math.max(10 * d, 75) : Math.max(5 * d, 50);
    if (cfg.lengthMode === "shop_centerline") {
      var D = (g === "HPB300") ? 2.5 * d : 4 * d;
      return (3 * Math.PI / 4) * (D / 2 + d / 2) + lSt;
    }
    if (cfg.stirrupHookMode === "classic_11_9d") {
      return lSt + 1.9 * d;
    }
    // GTJ2021+ 精确模式: HRB400 +2.89d, HPB300 +1.90d
    var arcAdd = (g === "HPB300") ? (1.90 * d) : (2.89 * d);
    return lSt + arcAdd;
  }

  function calcHook180AddMm(dia, grade) {
    var d = num(dia, 8);
    if (normalizeRebarGrade(grade, d) === "HPB300") { return 6.25 * d; }
    return 0;
  }

  function calcCountBySpacing(netSpanMm, spacingMm, startOffsetMm, cfg) {
    var s = Math.max(25, num(spacingMm, 200));
    var s0 = (startOffsetMm === "half_s") ? (s / 2) : num(startOffsetMm, 50);
    var eff = netSpanMm - 2 * s0;
    if (eff <= 0) { return 1; }
    var ratio = eff / s;
    if (cfg && cfg.countRoundMode === "round_plus_1") {
      return Math.round(ratio) + 1;
    }
    return Math.ceil(ratio - 1e-9) + 1;
  }

  function resolveSpliceMethod(dia, dir, cfg) {
    cfg = cfg || defaultConfig();
    var d = num(dia, 16);
    if (dir === "vert") {
      if (d >= num(cfg.vertMechMinDia, 22)) { return "coupler"; }
      if (d >= num(cfg.vertWeldMinDia, 14)) { return "esw"; }
      return "lap";
    }
    if (d >= num(cfg.horizMechMinDia, 16)) { return "coupler"; }
    return "lap";
  }

  function calcStockSplices(rawLenMm, dia, dir, llE, cfg) {
    cfg = cfg || defaultConfig();
    var Lstock = (dir === "vert") ? num(cfg.stockLengthVertMm, 9000) : num(cfg.stockLengthHorizMm, 9000);
    var method = resolveSpliceMethod(dia, dir, cfg);
    if (!Lstock || Lstock <= 0 || rawLenMm <= Lstock + 1e-6) {
      return { method: method, splicesPerBar: 0, lapAddMm: 0 };
    }
    if (method === "coupler" || method === "esw") {
      var nSp = Math.ceil(rawLenMm / Lstock - 1e-9) - 1;
      return { method: method, splicesPerBar: Math.max(0, nSp), lapAddMm: 0 };
    }
    var step = Math.max(1000, Lstock - num(llE, 800));
    var nLap = Math.ceil((rawLenMm - Lstock) / step - 1e-9);
    return { method: "lap", splicesPerBar: Math.max(0, nLap), lapAddMm: Math.max(0, nLap) * num(llE, 800) };
  }

  /**
   * 梁/柱多肢复合箍筋拆解 (22G101-1 P91)
   * 返回 { outerLenMm, innerItems: [{ roleLabel, widthMm, heightMm, lenMm, countPerSec, shapeCode }], totalLenPerSecMm }
   */
  function calcStirrupPerimeter(bMm, hMm, cMm, dia, legs, nOuterBars, dMainBar, cfg, seismicId, grade) {
    cfg = cfg || defaultConfig();
    var b = Math.max(100, num(bMm, 300));
    var h = Math.max(100, num(hMm, 500));
    var c = Math.max(15, num(cMm, 20));
    var ds = Math.max(6, num(dia, 8));
    var lg = Math.max(2, Math.round(num(legs, 2)));
    var g = normalizeRebarGrade(grade, ds);
    var dMain = Math.max(12, num(dMainBar, 20));
    var nOut = Math.max(lg, Math.round(num(nOuterBars, lg)));

    var B0 = Math.max(40, b - 2 * c);
    var H0 = Math.max(40, h - 2 * c);
    var hook135 = calcHook135AddMm(ds, g, seismicId || "g2", cfg);

    function closedLoopLen(wOut, hOut) {
      if (cfg.lengthMode === "shop_centerline") {
        var ded90 = calcBendDeductMm(90, ds, g, cfg);
        return Math.round(2 * ((wOut - ds) + (hOut - ds)) - 3 * ded90 + 2 * hook135);
      }
      return Math.round(2 * (wOut + hOut) + 2 * hook135);
    }

    function singleTieLen(spanOut) {
      if (cfg.lengthMode === "shop_centerline") {
        return Math.round((spanOut - ds) + 2 * hook135);
      }
      return Math.round(spanOut + 2 * hook135);
    }

    var outerLenMm = closedLoopLen(B0, H0);
    var innerItems = [];

    if (lg === 3) {
      innerItems.push({
        roleLabel: "内单肢竖向拉筋",
        widthMm: 0,
        heightMm: H0,
        lenMm: singleTieLen(H0),
        countPerSec: 1,
        shapeCode: "TIE_135"
      });
    } else if (lg >= 4) {
      // 22G101-1 P91: 外排角筋中心水平总距 Bc = b - 2c - 2ds - dMain
      var Bc = Math.max(40, b - 2 * c - 2 * ds - dMain);
      var dx = (nOut > 1) ? (Bc / (nOut - 1)) : Bc;
      var nInnerClosed = Math.floor((lg - 2) / 2);
      var hasExtraTie = ((lg - 2) % 2) === 1;
      var Bin = Math.round(dx + dMain + 2 * ds);
      Bin = clamp(Bin, 60, B0);
      if (nInnerClosed > 0) {
        innerItems.push({
          roleLabel: "内封闭复合小箍",
          widthMm: Bin,
          heightMm: H0,
          lenMm: closedLoopLen(Bin, H0),
          countPerSec: nInnerClosed,
          shapeCode: "STIRRUP_CLOSED"
        });
      }
      if (hasExtraTie) {
        innerItems.push({
          roleLabel: "内单肢竖向拉筋",
          widthMm: 0,
          heightMm: H0,
          lenMm: singleTieLen(H0),
          countPerSec: 1,
          shapeCode: "TIE_135"
        });
      }
    }

    var totalLenPerSecMm = outerLenMm;
    innerItems.forEach(function (it) { totalLenPerSecMm += it.lenMm * it.countPerSec; });

    return {
      B0: B0,
      H0: H0,
      hook135Mm: Number(hook135.toFixed(2)),
      outerLenMm: outerLenMm,
      innerItems: innerItems,
      totalLenPerSecMm: totalLenPerSecMm
    };
  }

  /* =========================================================================
   * 2. 平法钢筋表达式解析器（支持多排 4/2、架立筋 +(2C12)、截断筋 (-2)）
   * ========================================================================= */

  function parseBarRowsExpr(txt) {
    var empty = { rows: [], erect: [], cutoffN: 0, totalN: 0, dMax: 0, raw: "" };
    if (!txt) { return empty; }
    var s = String(txt).trim();
    if (!s || s === "—" || s === "-") { return empty; }

    var erect = [];
    var mainStr = s.replace(/\(\s*(\d+)\s*([ΦφCcAaBbDd])\s*(\d+)\s*\)/g, function (_, ns, tg, ds) {
      var nn = Number(ns), dd = Number(ds);
      if (nn > 0 && dd > 0) {
        erect.push({ n: nn, d: dd, tag: tg.toUpperCase(), grade: normalizeRebarGrade(tg, dd) });
      }
      return "";
    });

    var cutoffN = 0;
    mainStr = mainStr.replace(/\(\s*-\s*(\d+)\s*\)/g, function (_, ns) {
      cutoffN += Number(ns) || 0;
      return "";
    });

    // 提取末尾排布如 " 4/2" 或 " 4/3/2"
    var rowCounts = null;
    var suffixMatch = mainStr.match(/\s+(\d+(?:\/\d+)+)\s*$/);
    if (suffixMatch) {
      rowCounts = suffixMatch[1].split("/").map(Number);
      mainStr = mainStr.replace(/\s+\d+(?:\/\d+)+\s*$/, "");
    }

    // 检查是否直接用 "/" 分隔的多排表达式，如 "4C20/2C18"
    var rows = [];
    var dMax = 0, totalN = 0;
    var slashParts = mainStr.split("/").map(function (p) { return p.trim(); }).filter(Boolean);
    if (slashParts.length > 1 && !rowCounts) {
      slashParts.forEach(function (part) {
        var rBars = [];
        var re = /(\d+)\s*([ΦφCcAaBbDd])\s*(\d+)/g, m;
        while ((m = re.exec(part)) !== null) {
          var nn = Number(m[1]), dd = Number(m[3]), tg = m[2].toUpperCase();
          if (nn > 0 && dd > 0) {
            rBars.push({ n: nn, d: dd, tag: tg, grade: normalizeRebarGrade(tg, dd) });
            totalN += nn;
            if (dd > dMax) { dMax = dd; }
          }
        }
        if (rBars.length) { rows.push(rBars); }
      });
    } else {
      var flat = [];
      var re2 = /(\d+)\s*([ΦφCcAaBbDd])\s*(\d+)/g, m2;
      while ((m2 = re2.exec(mainStr)) !== null) {
        var nn2 = Number(m2[1]), dd2 = Number(m2[3]), tg2 = m2[2].toUpperCase();
        if (nn2 > 0 && dd2 > 0) {
          flat.push({ n: nn2, d: dd2, tag: tg2, grade: normalizeRebarGrade(tg2, dd2) });
          totalN += nn2;
          if (dd2 > dMax) { dMax = dd2; }
        }
      }
      if (rowCounts && rowCounts.length > 1 && flat.length > 0) {
        // 按 rowCounts 顺序从 flat 中切分各排
        var queue = flat.map(function (b) { return Object.assign({}, b); });
        rowCounts.forEach(function (rc) {
          var need = rc;
          var rBars = [];
          while (need > 0 && queue.length > 0) {
            var cur = queue[0];
            var take = Math.min(need, cur.n);
            rBars.push({ n: take, d: cur.d, tag: cur.tag, grade: cur.grade });
            cur.n -= take;
            need -= take;
            if (cur.n <= 0) { queue.shift(); }
          }
          if (rBars.length) { rows.push(rBars); }
        });
        if (queue.length > 0) {
          if (!rows.length) { rows.push([]); }
          queue.forEach(function (q) { rows[rows.length - 1].push(q); });
        }
      } else if (flat.length > 0) {
        rows.push(flat);
      }
    }

    return { rows: rows, erect: erect, cutoffN: cutoffN, totalN: totalN, dMax: dMax, raw: s };
  }

  function parseStirrupExpr(txt) {
    var def = { tag: "C", grade: "HRB400", dia: 8, sEnc: 100, sMid: 200, legs: 2, hasEnc: true, raw: String(txt || "") };
    if (!txt) { return def; }
    var s = String(txt).trim();
    var m = s.match(/([ΦφCcAaBbDd])\s*(\d+(?:\.\d+)?)\s*@\s*(\d+)(?:\s*\/\s*(\d+))?(?:\s*\(\s*(\d+)\s*\))?/);
    if (!m) { return def; }
    var tg = m[1].toUpperCase();
    var dia = Number(m[2]) || 8;
    var s1 = Number(m[3]) || 100;
    var s2 = m[4] ? Number(m[4]) : s1;
    var legs = m[5] ? Number(m[5]) : 2;
    return {
      tag: (tg === "Φ" || tg === "φ") ? "A" : tg,
      grade: normalizeRebarGrade(tg, dia),
      dia: dia,
      sEnc: Math.min(s1, s2),
      sMid: Math.max(s1, s2),
      legs: legs,
      hasEnc: Boolean(m[4] && s1 !== s2),
      raw: s
    };
  }

  function parseWaistExpr(txt) {
    if (!txt) { return null; }
    var s = String(txt).trim();
    var m = s.match(/([GNgn])\s*(\d+)\s*([ΦφCcAaBbDd])\s*(\d+)/);
    if (!m) { return null; }
    var kind = m[1].toUpperCase();
    var n = Number(m[2]) || 0;
    var tg = m[3].toUpperCase();
    var d = Number(m[4]) || 12;
    if (n <= 0) { return null; }
    return { kind: kind, n: n, tag: tg, grade: normalizeRebarGrade(tg, d), d: d, raw: s };
  }

  function parseSpacingSpec(spec) {
    if (!spec) { return { tag: "C", grade: "HRB400", dia: 8, spacing: 200, layers: 1 }; }
    if (typeof spec === "object") {
      var d = num(spec.dia || spec.d, 8);
      var sp = num(spec.gap || spec.spacing || spec.s, 200);
      var g = normalizeRebarGrade(spec.grade || spec.tag, d);
      return { tag: gradeToTag(g), grade: g, dia: d, spacing: sp, layers: num(spec.layers, 1) };
    }
    var m = String(spec).match(/([ΦφCcAaBbDd])?\s*(\d+(?:\.\d+)?)\s*@\s*(\d+)/);
    if (!m) { return { tag: "C", grade: "HRB400", dia: 8, spacing: 200, layers: 1 }; }
    var d2 = Number(m[2]) || 8;
    var g2 = normalizeRebarGrade(m[1], d2);
    return { tag: gradeToTag(g2), grade: g2, dia: d2, spacing: Number(m[3]) || 200, layers: 1 };
  }

  /**
   * 从第 1 排支座负筋中剥离已计入的通长筋 (nCont 根 dCont)
   */
  function stripThroughFromRow1(rows, nCont, dCont) {
    var out = rows.map(function (r) { return r.map(function (b) { return Object.assign({}, b); }); });
    if (!out.length || nCont <= 0) { return out; }
    var rem = nCont;
    // 优先扣除同直径通长筋
    for (var i = 0; i < out[0].length && rem > 0; i++) {
      if (out[0][i].d === dCont) {
        var tk = Math.min(rem, out[0][i].n);
        out[0][i].n -= tk;
        rem -= tk;
      }
    }
    // 若剩余未扣完（例如支座负筋整体改粗了直径），按顺序从第 1 排继续扣除
    for (var j = 0; j < out[0].length && rem > 0; j++) {
      var tk2 = Math.min(rem, out[0][j].n);
      out[0][j].n -= tk2;
      rem -= tk2;
    }
    out[0] = out[0].filter(function (b) { return b.n > 0; });
    return out;
  }

  /* =========================================================================
   * 3. 几何辅助：多边形面积、边界盒、平行线切片 (Polygon Scanline Clipping)
   * ========================================================================= */

  function polyAreaM2(pts) {
    if (!pts || pts.length < 3) { return 0; }
    var a = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      a += (pts[j].x * pts[i].y - pts[i].x * pts[j].y);
    }
    return Math.abs(a) * 0.5;
  }

  function polyBBox(pts) {
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    (pts || []).forEach(function (p) {
      if (p.x < minX) { minX = p.x; }
      if (p.x > maxX) { maxX = p.x; }
      if (p.y < minY) { minY = p.y; }
      if (p.y > maxY) { maxY = p.y; }
    });
    if (!isFinite(minX)) { return { minX: 0, maxX: 0, minY: 0, maxY: 0, lx: 0, ly: 0 }; }
    return { minX: minX, maxX: maxX, minY: minY, maxY: maxY, lx: maxX - minX, ly: maxY - minY };
  }

  /**
   * 沿 X 向（水平线 y = coord）或 Y 向（竖直线 x = coord）切割简单多边形，返回交线段长度数组（m）
   */
  function clipPolygonScanline(pts, axis, coord) {
    if (!pts || pts.length < 3) { return []; }
    var xs = [];
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var p1 = pts[j], p2 = pts[i];
      var v1 = (axis === "x") ? p1.y : p1.x;
      var v2 = (axis === "x") ? p2.y : p2.x;
      var u1 = (axis === "x") ? p1.x : p1.y;
      var u2 = (axis === "x") ? p2.x : p2.y;
      if ((v1 <= coord && v2 > coord) || (v2 <= coord && v1 > coord)) {
        var t = (coord - v1) / (v2 - v1);
        xs.push(u1 + t * (u2 - u1));
      }
    }
    xs.sort(function (a, b) { return a - b; });
    var segs = [];
    for (var k = 0; k + 1 < xs.length; k += 2) {
      var len = xs[k + 1] - xs[k];
      if (len > 1e-4) { segs.push({ a: xs[k], b: xs[k + 1], len: len }); }
    }
    return segs;
  }

  function sectionAreaM2(sec) {
    if (!sec) { return 0.15; }
    if (sec.type === "circ" || sec.type === "circle") {
      var d = num(sec.d || sec.D || sec.b, 0.4);
      return Math.PI * d * d * 0.25;
    }
    return num(sec.b, 0.3) * num(sec.h, 0.5);
  }

  function getNodeCoords(n, is3D) {
    if (!n) { return { x: 0, y: 0, z: 0 }; }
    if (is3D) {
      return { x: num(n.x, 0), y: num(n.y, 0), z: num(n.z, 0) };
    }
    // 2D 模型：x 为水平，y 为竖向高程
    return { x: num(n.x, 0), y: 0, z: num(n.y, 0) };
  }

  function isModel3D(model) {
    if (!model) { return false; }
    if (model.dim === "3d" || model.is3D) { return true; }
    var nodes = model.nodes || [];
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].z !== undefined && Math.abs(num(nodes[i].z, 0)) > 1e-6) { return true; }
      if (nodes[i].y !== undefined && nodes[i].z !== undefined) { return true; }
    }
    return false;
  }

  /* =========================================================================
   * 4. 三维拓扑识别、净跨/净高解算与柱列串联 (TopologyAndNetSpanResolver)
   * ========================================================================= */

  function buildTopologyContext(ctx) {
    ctx = ctx || {};
    var model = ctx.model || { nodes: [], members: [], areas: [] };
    var memSec = ctx.memSec || {};
    var memMat = ctx.memMat || {};
    var areaSec = ctx.areaSec || {};
    var areaMat = ctx.areaMat || {};
    var designRes = ctx.designRes || { members: {}, areas: {}, beamChains: [] };
    var is3D = isModel3D(model);

    var nodesMap = {};
    (model.nodes || []).forEach(function (n) {
      nodesMap[n.id] = { raw: n, pt: getNodeCoords(n, is3D) };
    });

    // 楼层列表推导
    var stories = [];
    if (model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length) {
      stories = model.storyMeta.stories.map(function (st, idx) {
        return {
          storyNo: st.storyNo || (idx + 1),
          storyId: st.id || ("ST" + (idx + 1)),
          label: st.name || ((idx + 1) + "F"),
          zBot: num(st.zBot, 0),
          zTop: num(st.zTop, num(st.elev, (idx + 1) * 3.6)),
          height: num(st.height, num(st.zTop, 3.6) - num(st.zBot, 0)),
          areaM2: num(st.areaM2 || st.floorArea, 0)
        };
      });
    } else {
      // 从节点 Z 标高聚类推导楼层
      var zVals = [];
      (model.nodes || []).forEach(function (n) {
        var z = getNodeCoords(n, is3D).z;
        if (!zVals.some(function (v) { return Math.abs(v - z) < 0.15; })) {
          zVals.push(z);
        }
      });
      zVals.sort(function (a, b) { return a - b; });
      if (zVals.length >= 2) {
        for (var zi = 1; zi < zVals.length; zi++) {
          stories.push({
            storyNo: zi,
            storyId: "ST" + zi,
            label: zi + "F",
            zBot: zVals[zi - 1],
            zTop: zVals[zi],
            height: zVals[zi] - zVals[zi - 1],
            areaM2: 0
          });
        }
      } else {
        stories.push({ storyNo: 1, storyId: "ST1", label: "1F", zBot: 0, zTop: 3.6, height: 3.6, areaM2: 0 });
      }
    }

    function findStoryByZ(zVal) {
      var best = stories[0];
      var bestD = Infinity;
      for (var i = 0; i < stories.length; i++) {
        var st = stories[i];
        if (zVal >= st.zBot - 0.08 && zVal <= st.zTop + 0.08) {
          var dTop = Math.abs(zVal - st.zTop);
          if (dTop < bestD) { bestD = dTop; best = st; }
        }
      }
      if (!isFinite(bestD)) {
        for (var j = 0; j < stories.length; j++) {
          var d = Math.abs(zVal - stories[j].zTop);
          if (d < bestD) { bestD = d; best = stories[j]; }
        }
      }
      return best || stories[0];
    }

    // 节点关联构件索引
    var nodeCols = {};
    var nodeBeams = {};
    var nodeWalls = {};
    var memberMap = {};
    var colList = [];
    var beamList = [];

    (model.members || []).forEach(function (m) {
      memberMap[m.id] = m;
      var na = nodesMap[m.a], nb = nodesMap[m.b];
      if (!na || !nb) { return; }
      var dx = nb.pt.x - na.pt.x;
      var dy = nb.pt.y - na.pt.y;
      var dz = nb.pt.z - na.pt.z;
      var L = Math.hypot(dx, dy, dz);
      var dr = (designRes.members && designRes.members[m.id]) || null;
      var kind = (dr && dr.kind) || m.type || (Math.abs(dz) > Math.hypot(dx, dy) * 1.5 ? "col" : "beam");
      var sec = memSec[m.id] || (dr && dr.sec) || { type: "rect", b: 0.3, h: 0.5 };
      var mat = memMat[m.id] || { label: (dr && dr.mat) || "C30" };
      var entry = {
        m: m, id: m.id, kind: kind, L: L, dx: dx, dy: dy, dz: dz,
        pA: na.pt, pB: nb.pt, sec: sec, mat: mat, dr: dr
      };
      if (kind === "col") {
        colList.push(entry);
        (nodeCols[m.a] = nodeCols[m.a] || []).push(entry);
        (nodeCols[m.b] = nodeCols[m.b] || []).push(entry);
      } else if (kind === "beam") {
        beamList.push(entry);
        (nodeBeams[m.a] = nodeBeams[m.a] || []).push(entry);
        (nodeBeams[m.b] = nodeBeams[m.b] || []).push(entry);
      }
    });

    // 墙面节点索引
    (model.areas || []).forEach(function (a) {
      var drA = (designRes.areas && designRes.areas[a.id]) || null;
      var isWall = (drA && drA.kind === "wall") || a.etype === "wall";
      if (!isWall) { return; }
      var pts = (a.nodes || []).map(function (nid) { return nodesMap[nid] ? nodesMap[nid].pt : null; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var minZ = Infinity, maxZ = -Infinity;
      pts.forEach(function (p) { if (p.z < minZ) { minZ = p.z; } if (p.z > maxZ) { maxZ = p.z; } });
      var botPts = pts.filter(function (p) { return Math.abs(p.z - minZ) < 0.15; });
      if (botPts.length < 2) { botPts = [pts[0], pts[1]]; }
      var p1 = botPts[0], p2 = botPts[botPts.length - 1];
      var wLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      var ux = wLen > 1e-4 ? (p2.x - p1.x) / wLen : 1;
      var uy = wLen > 1e-4 ? (p2.y - p1.y) / wLen : 0;
      var tM = num((areaSec[a.id] && areaSec[a.id].t) || (drA && drA.t), 0.2);
      var wObj = { a: a, id: a.id, tMm: tM * 1000, lenMm: wLen * 1000, ux: ux, uy: uy, zBot: minZ, zTop: maxZ };
      (a.nodes || []).forEach(function (nid) {
        (nodeWalls[nid] = nodeWalls[nid] || []).push(wObj);
      });
    });

    /**
     * 解算梁端节点 P 处的支座几何 (c_in, c_out, hc, supportType, cSup)
     * dirX, dirY 为从 P 指向梁跨内侧的单位方向向量
     */
    function resolveBeamEndSupport(nodeId, dirX, dirY, selfBeamId, selfBeamH) {
      var cols = nodeCols[nodeId] || [];
      if (cols.length > 0) {
        // 选该节点下方柱（若无则取上方柱）
        var col = cols[0];
        for (var ci = 0; ci < cols.length; ci++) {
          if (Math.max(cols[ci].pA.z, cols[ci].pB.z) <= (nodesMap[nodeId].pt.z + 0.05)) {
            col = cols[ci]; break;
          }
        }
        var sec = col.sec || { type: "rect", b: 0.5, h: 0.5 };
        var bx = num(sec.b, 0.5) * 1000;
        var hy = num(sec.h || sec.b, 0.5) * 1000;
        var hc;
        if (sec.type === "circ" || sec.type === "circle") {
          hc = num(sec.d || sec.D || sec.b, 0.5) * 1000;
        } else {
          // 沿梁单位方向 (dirX, dirY) 投影柱截面宽度
          var ax = Math.abs(dirX), ay = Math.abs(dirY);
          hc = (ax >= ay) ? (bx * ax + hy * ay) : (bx * ax + hy * ay);
          // 对正交轴向精确取 bx 或 hy
          if (ay < 0.05) { hc = bx; }
          else if (ax < 0.05) { hc = hy; }
        }
        var cCol = num(col.dr && col.dr.geom && col.dr.geom.c, 20);
        return {
          supportType: "col",
          hc: Math.round(hc),
          cIn: Math.round(hc / 2),
          cOut: Math.round(hc / 2),
          cSup: cCol,
          colId: col.id
        };
      }

      var walls = nodeWalls[nodeId] || [];
      if (walls.length > 0) {
        var w = walls[0];
        var dot = Math.abs(dirX * w.ux + dirY * w.uy);
        if (dot > 0.85) {
          // 顺墙方向锚入墙肢
          return {
            supportType: "wall_inplane",
            hc: Math.round(w.lenMm),
            cIn: 0,
            cOut: Math.round(w.lenMm),
            cSup: 20,
            wallId: w.id
          };
        }
        var sinT = Math.max(0.3, Math.sqrt(Math.max(0, 1 - dot * dot)));
        var hcW = Math.round(w.tMm / sinT);
        return {
          supportType: "wall_outplane",
          hc: hcW,
          cIn: Math.round(hcW / 2),
          cOut: Math.round(hcW / 2),
          cSup: 15,
          wallId: w.id
        };
      }

      // 检查是否搁置在相交主梁上
      var beams = (nodeBeams[nodeId] || []).filter(function (b) { return b.id !== selfBeamId; });
      for (var bi = 0; bi < beams.length; bi++) {
        var ob = beams[bi];
        var lenH = Math.hypot(ob.dx, ob.dy) || 1;
        var ux = ob.dx / lenH, uy = ob.dy / lenH;
        var cross = Math.abs(dirX * uy - dirY * ux);
        if (cross > 0.35) {
          var bMainMm = num(ob.sec && ob.sec.b, 0.3) * 1000;
          var hcB = Math.round(bMainMm / Math.max(0.5, cross));
          return {
            supportType: "beam",
            hc: hcB,
            cIn: Math.round(hcB / 2),
            cOut: Math.round(hcB / 2),
            cSup: num(ob.dr && ob.dr.geom && ob.dr.geom.c, 20),
            beamId: ob.id
          };
        }
      }

      // 检查节点是否有竖向固定支座（如 2D 简支/固端梁模型）
      var rawNode = nodesMap[nodeId] && nodesMap[nodeId].raw;
      if (rawNode && (rawNode.fy || rawNode.fz || rawNode.fixY || rawNode.fixZ || rawNode.sup === "pin" || rawNode.sup === "fix" || rawNode.sup === "roller")) {
        return { supportType: "pin_support", hc: 400, cIn: 200, cOut: 200, cSup: 20 };
      }

      return { supportType: "free_tip", hc: 0, cIn: 0, cOut: 0, cSup: 20 };
    }

    // 串联跨层竖向柱列 ColumnStack (50mm 水平容差)
    var colStacks = [];
    colList.forEach(function (ce) {
      if (isSteelLabel(ce.mat.label) || (ce.dr && ce.dr.type === "steel")) { return; }
      var cx = 0.5 * (ce.pA.x + ce.pB.x);
      var cy = 0.5 * (ce.pA.y + ce.pB.y);
      var zBot = Math.min(ce.pA.z, ce.pB.z);
      var zTop = Math.max(ce.pA.z, ce.pB.z);
      var topNodeId = (ce.pA.z >= ce.pB.z) ? ce.m.a : ce.m.b;
      var botNodeId = (ce.pA.z >= ce.pB.z) ? ce.m.b : ce.m.a;

      // 柱顶相连梁最大梁高
      var hBeamMaxMm = 0;
      (nodeBeams[topNodeId] || []).forEach(function (bm) {
        var bh = num(bm.sec && bm.sec.h, 0.5) * 1000;
        if (bh > hBeamMaxMm) { hBeamMaxMm = bh; }
      });

      var seg = {
        ce: ce,
        memberId: ce.id,
        cx: cx, cy: cy,
        zBot: zBot, zTop: zTop,
        topNodeId: topNodeId,
        botNodeId: botNodeId,
        HstoryMm: Math.round((zTop - zBot) * 1000),
        hBeamMaxMm: Math.round(hBeamMaxMm),
        HnMm: Math.max(500, Math.round((zTop - zBot) * 1000 - hBeamMaxMm)),
        story: findStoryByZ(zTop)
      };

      var matched = null;
      for (var si = 0; si < colStacks.length; si++) {
        if (Math.hypot(colStacks[si].cx - cx, colStacks[si].cy - cy) <= 0.055) {
          matched = colStacks[si];
          break;
        }
      }
      if (!matched) {
        matched = { stackId: "CS_" + (colStacks.length + 1), cx: cx, cy: cy, segments: [], topRole: "interior", missingDirs: [] };
        colStacks.push(matched);
      }
      matched.segments.push(seg);
    });

    // 柱列排序并识别顶层 中柱 / 边柱 / 角柱
    colStacks.forEach(function (st) {
      st.segments.sort(function (a, b) { return a.zBot - b.zBot; });
      var topSeg = st.segments[st.segments.length - 1];
      var beamsAtTop = nodeBeams[topSeg.topNodeId] || [];
      var hasPosX = false, hasNegX = false, hasPosY = false, hasNegY = false;
      var topPt = nodesMap[topSeg.topNodeId].pt;
      beamsAtTop.forEach(function (bm) {
        var otherPt = (bm.m.a === topSeg.topNodeId) ? bm.pB : bm.pA;
        var vx = otherPt.x - topPt.x;
        var vy = otherPt.y - topPt.y;
        var l = Math.hypot(vx, vy);
        if (l < 0.1) { return; }
        var ux = vx / l, uy = vy / l;
        if (ux > 0.5) { hasPosX = true; }
        if (ux < -0.5) { hasNegX = true; }
        if (uy > 0.5) { hasPosY = true; }
        if (uy < -0.5) { hasNegY = true; }
      });

      var xBoth = hasPosX && hasNegX;
      var yBoth = hasPosY && hasNegY;
      var xOne = (hasPosX !== hasNegX);
      var yOne = (hasPosY !== hasNegY);

      if (!is3D) {
        // 2D 平面框架：仅检查 X 方向
        if (xBoth) { st.topRole = "interior"; }
        else {
          st.topRole = "edge_x";
          if (!hasNegX) { st.missingDirs.push("-X"); }
          if (!hasPosX) { st.missingDirs.push("+X"); }
        }
      } else {
        if (xBoth && yBoth) {
          st.topRole = "interior";
        } else if (xOne && yOne) {
          st.topRole = "corner";
          st.missingDirs.push(hasPosX ? "-X" : "+X", hasPosY ? "-Y" : "+Y");
        } else if (xOne && yBoth) {
          st.topRole = "edge_x";
          st.missingDirs.push(hasPosX ? "-X" : "+X");
        } else if (yOne && xBoth) {
          st.topRole = "edge_y";
          st.missingDirs.push(hasPosY ? "-Y" : "+Y");
        } else if (beamsAtTop.length === 0) {
          st.topRole = "interior";
        } else {
          // 单向有梁，按边柱处理
          st.topRole = (hasPosX || hasNegX) ? "edge_x" : "edge_y";
        }
      }
    });

    return {
      is3D: is3D,
      nodesMap: nodesMap,
      memberMap: memberMap,
      stories: stories,
      findStoryByZ: findStoryByZ,
      nodeCols: nodeCols,
      nodeBeams: nodeBeams,
      nodeWalls: nodeWalls,
      colList: colList,
      beamList: beamList,
      colStacks: colStacks,
      resolveBeamEndSupport: resolveBeamEndSupport
    };
  }

  /* =========================================================================
   * 5. 通用钢筋条目构造器（自动结算外皮/下料长度、定尺接头与重量）
   * ========================================================================= */

  function makeBarItem(opts, cfg) {
    var d = num(opts.dia, 16);
    var grade = normalizeRebarGrade(opts.grade || opts.tag, d);
    var tag = gradeToTag(grade);
    var rawLenMm = Math.max(0, Math.round(num(opts.rawLenMm, 0)));
    var bendDeductMm = Math.round(num(opts.bendDeductMm, 0));
    var baseLenMm = Math.max(50, rawLenMm - bendDeductMm);

    var spliceInfo = { method: "none", splicesPerBar: 0, lapAddMm: 0 };
    if (opts.applyStockSplice) {
      spliceInfo = calcStockSplices(baseLenMm, d, opts.dir || "horiz", num(opts.llE, 800), cfg);
    } else if (opts.explicitSpliceMethod) {
      spliceInfo = {
        method: opts.explicitSpliceMethod,
        splicesPerBar: num(opts.explicitSplicesPerBar, 0),
        lapAddMm: Math.round(num(opts.explicitLapAddMm, 0))
      };
    }

    var singleLenMm = Math.round(baseLenMm + spliceInfo.lapAddMm);
    var count = Math.max(0, Math.round(num(opts.count, 0)));
    var totalLenM = Number(((singleLenMm * count) / 1000).toFixed(3));
    var unitWeightKgM = lookupUnitWeight(d, cfg);
    var weightKg = Number((totalLenM * unitWeightKgM).toFixed(3));
    var couplers = (spliceInfo.method === "coupler") ? (spliceInfo.splicesPerBar * count) : 0;
    var welds = (spliceInfo.method === "esw") ? (spliceInfo.splicesPerBar * count) : 0;

    var formulaText = String(opts.formula || "");
    if (spliceInfo.splicesPerBar > 0 && opts.applyStockSplice) {
      var spLabel = spliceInfo.method === "coupler"
        ? ("套筒" + spliceInfo.splicesPerBar + "个/根")
        : (spliceInfo.method === "esw"
          ? ("电渣焊" + spliceInfo.splicesPerBar + "个/根")
          : ("绑扎搭接" + spliceInfo.splicesPerBar + "处 +" + Math.round(spliceInfo.lapAddMm) + "mm"));
      var Lstk = (opts.dir === "vert" ? cfg.stockLengthVertMm : cfg.stockLengthHorizMm) / 1000;
      formulaText += " [定尺" + Lstk + "m: " + spLabel + "]";
    }

    return {
      barNo: opts.barNo || 0,
      role: opts.role || "rebar",
      roleLabel: opts.roleLabel || "钢筋",
      specText: opts.specText || (count + tag + d),
      grade: grade,
      tag: tag,
      dia: d,
      shapeCode: opts.shapeCode || "STRAIGHT",
      shapeSegsMm: opts.shapeSegsMm || [{ type: "h", len: singleLenMm, label: String(singleLenMm) }],
      rawLenMm: rawLenMm,
      bendDeductMm: bendDeductMm,
      spliceMethod: spliceInfo.method,
      splicesPerBar: spliceInfo.splicesPerBar,
      lapAddMm: Math.round(spliceInfo.lapAddMm),
      singleLenMm: singleLenMm,
      count: count,
      totalLenM: totalLenM,
      unitWeightKgM: unitWeightKgM,
      weightKg: weightKg,
      couplers: couplers,
      welds: welds,
      clause: opts.clause || (cfg.codeEdition + "-1"),
      formula: formulaText,
      isMeasure: !!opts.isMeasure
    };
  }

  /* =========================================================================
   * 6. 拆分器 A：连续梁 / 框架梁 / 次梁 / 悬挑梁 / 连梁 (BeamChainSplitter)
   * ========================================================================= */

  function calcBeamEndAnchor(endRole, d, hc, cSup, hb, cBeam, anc, isRoof, isTopBar, isNonFrame, cfg, warnings, compLabel) {
    var codeEd = cfg.codeEdition || "22G101";
    if (endRole === "free_tip") {
      if (isTopBar) {
        return {
          lenMm: Math.max(0, 12 * d - cBeam),
          bendMm: 12 * d,
          straightMm: -cBeam,
          type: "cant_tip",
          bends90: 1,
          clause: codeEd + "-1 P95 悬挑自由端下弯12d",
          desc: "悬挑端(-" + cBeam + "+12×" + d + "=" + (12 * d - cBeam) + ")"
        };
      }
      return {
        lenMm: -cBeam,
        bendMm: 0,
        straightMm: -cBeam,
        type: "cant_tip_bot",
        bends90: 0,
        clause: codeEd + "-1 P95 悬挑底筋伸至端头",
        desc: "悬挑端(-" + cBeam + ")"
      };
    }

    var avail = Math.max(0, hc - cSup);
    if (isNonFrame) {
      if (!isTopBar) {
        return {
          lenMm: 12 * d,
          bendMm: 0,
          straightMm: 12 * d,
          type: "straight_12d",
          bends90: 0,
          clause: codeEd + "-1 P92 非框架梁底筋直锚12d",
          desc: "次梁底直锚(12×" + d + "=" + (12 * d) + ")"
        };
      }
      if (avail >= anc.la) {
        return {
          lenMm: anc.la,
          bendMm: 0,
          straightMm: anc.la,
          type: "straight_la",
          bends90: 0,
          clause: codeEd + "-1 P92 非框架梁端支座直锚la",
          desc: "直锚(la=" + anc.la + ")"
        };
      }
      var lenL = avail + 15 * d;
      return {
        lenMm: lenL,
        bendMm: 15 * d,
        straightMm: avail,
        type: "bend_15d",
        bends90: 1,
        clause: codeEd + "-1 P92 非框架梁端支座弯锚",
        desc: "弯锚(" + hc + "-" + cSup + "+15×" + d + "=" + lenL + ")"
      };
    }

    // 屋面框架梁 WKL 端支座上部纵筋
    if (isRoof && isTopBar) {
      if (!cfg.wklEndBendToBottom && avail >= anc.laE) {
        var strWkl = Math.min(avail, Math.max(anc.laE, Math.round(0.5 * hc + 5 * d)));
        return {
          lenMm: strWkl,
          bendMm: 0,
          straightMm: strWkl,
          type: "straight_laE",
          bends90: 0,
          clause: codeEd + "-1 P85 屋面WKL端支座直锚",
          desc: "直锚(" + strWkl + ")"
        };
      }
      var bendToBot = Math.max(15 * d, hb - cBeam);
      var lenWkl = avail + bendToBot;
      return {
        lenMm: lenWkl,
        bendMm: bendToBot,
        straightMm: avail,
        type: "wkl_bend_bot",
        bends90: 1,
        clause: codeEd + "-1 P85 屋面WKL端支座弯至梁底",
        desc: "WKL弯至梁底(" + avail + "+" + bendToBot + "=" + lenWkl + ")"
      };
    }

    // 楼层框架梁 KL 端支座（及 WKL 下部纵筋）
    if (avail >= anc.laE) {
      var strKl = Math.min(avail, Math.max(anc.laE, Math.round(0.5 * hc + 5 * d)));
      return {
        lenMm: strKl,
        bendMm: 0,
        straightMm: strKl,
        type: "straight_laE",
        bends90: 0,
        clause: codeEd + "-1 P84 框架梁端支座直锚",
        desc: "直锚(max(laE=" + anc.laE + ",0.5hc+5d)=" + strKl + ")"
      };
    }
    if (avail < 0.4 * anc.labE && warnings) {
      warnings.push(compLabel + " 端支座平直段 " + avail + "mm < 0.4labE(" + Math.round(0.4 * anc.labE) + "mm)，建议减小纵筋直径或加设机械锚固板。");
    }
    var lenKl = avail + 15 * d;
    return {
      lenMm: lenKl,
      bendMm: 15 * d,
      straightMm: avail,
      type: "bend_15d",
      bends90: 1,
      clause: codeEd + "-1 P84 楼层KL端支座弯锚",
      desc: "弯锚(" + hc + "-" + cSup + "+15×" + d + "=" + lenKl + ")"
    };
  }

  function splitBeamChain(chain, ctx, topo, cfg, warnings) {
    var designRes = ctx.designRes || { members: {} };
    var memSec = ctx.memSec || {};
    var memMat = ctx.memMat || {};
    var memberIds = chain.memberIds || [];
    if (!memberIds.length) { return null; }

    var m = memberIds.length;
    var spanModels = [];
    var totalConcNetM3 = 0;
    var totalConcRawM3 = 0;
    var totalFormworkM2 = 0;

    // 推断楼层与抗震等级
    var firstM = topo.memberMap[memberIds[0]];
    var firstDr = designRes.members && designRes.members[memberIds[0]];
    var zRef = firstM && topo.nodesMap[firstM.a] ? topo.nodesMap[firstM.a].pt.z : 3.6;
    var story = topo.findStoryByZ(zRef);
    var concGrade = normalizeConcGrade((memMat[memberIds[0]] && memMat[memberIds[0]].label) || (firstDr && firstDr.mat) || "C30");
    var seismicId = (firstDr && firstDr.seismic && firstDr.seismic.id) || (ctx.seismicId) || "g2";
    var isRoof = (chain.prefix === "WKL") || (story && topo.stories.length && story.storyNo === topo.stories[topo.stories.length - 1].storyNo && chain.prefix === "WKL");
    var isNonFrame = !!chain.isNonFrame || chain.prefix === "L";
    var isCoupling = !!chain.isCoupling || chain.prefix === "LL";
    var isPureCant = !!chain.isPureCant || chain.prefix === "XL";
    var codeEd = cfg.codeEdition || "22G101";

    // 获取默认相邻板厚（用于有梁板梁高扣板厚）
    var defaultSlabThickM = num(ctx.defaultSlabThickM, 0.12);

    // 逐跨提取几何与支座宽度
    var supports = new Array(m + 1);
    for (var i = 0; i < m; i++) {
      var mid = memberIds[i];
      var bm = topo.memberMap[mid];
      var dr = (designRes.members && designRes.members[mid]) || {};
      var sec = memSec[mid] || dr.sec || { b: 0.3, h: 0.6 };
      var bMm = Math.round(num(dr.geom && dr.geom.b, num(sec.b, 0.3) * 1000));
      var hMm = Math.round(num(dr.geom && dr.geom.h, num(sec.h, 0.6) * 1000));
      var cMm = Math.round(num(dr.geom && dr.geom.c, (dr.env && dr.env.cBeam) || 20));
      var LaxisM = num(bm && bm.L, num(dr.L, 6.0));
      var pA = bm && topo.nodesMap[bm.a] ? topo.nodesMap[bm.a].pt : { x: 0, y: 0, z: zRef };
      var pB = bm && topo.nodesMap[bm.b] ? topo.nodesMap[bm.b].pt : { x: LaxisM, y: 0, z: zRef };
      if (!LaxisM || LaxisM <= 0) { LaxisM = Math.hypot(pB.x - pA.x, pB.y - pA.y, pB.z - pA.z); }
      var lenH = Math.hypot(pB.x - pA.x, pB.y - pA.y) || 1;
      var ux = (pB.x - pA.x) / lenH, uy = (pB.y - pA.y) / lenH;

      var supL = bm ? topo.resolveBeamEndSupport(bm.a, ux, uy, mid, hMm) : { supportType: "col", hc: 500, cIn: 250, cOut: 250, cSup: cMm };
      var supR = bm ? topo.resolveBeamEndSupport(bm.b, -ux, -uy, mid, hMm) : { supportType: "col", hc: 500, cIn: 250, cOut: 250, cSup: cMm };
      if (!supports[i]) { supports[i] = supL; }
      supports[i + 1] = supR;

      var lnMm = Math.max(100, Math.round(LaxisM * 1000 - supL.cIn - supR.cIn));
      var spIn = (chain.spanInSitu && chain.spanInSitu[i]) || {};
      var elevMm = Math.round(num(spIn.elevMm, 0));

      // 混凝土净体积与模板接触面积
      var slabDeductionM = (cfg.concBeamSlabRule === "beam_to_slab_bot" && !isCoupling) ? Math.min(defaultSlabThickM, hMm / 1000 * 0.5) : 0;
      var hNetM = Math.max(0.05, hMm / 1000 - slabDeductionM);
      totalConcRawM3 += (bMm / 1000) * (hMm / 1000) * LaxisM;
      totalConcNetM3 += (bMm / 1000) * hNetM * (lnMm / 1000);
      totalFormworkM2 += ((bMm / 1000) + 2 * hNetM) * (lnMm / 1000);

      spanModels.push({
        spanIdx: i,
        mid: mid,
        bMm: bMm,
        hMm: hMm,
        cMm: cMm,
        LaxisMm: Math.round(LaxisM * 1000),
        lnMm: lnMm,
        supL: supL,
        supR: supR,
        elevMm: elevMm,
        spIn: spIn,
        dr: dr,
        isCantilever: !!dr.isCantilever || supL.supportType === "free_tip" || supR.supportType === "free_tip"
      });
    }

    var compCode = chain.code || ("KL" + memberIds[0]);
    var compId = "BEAM_CHAIN:" + story.label + ":" + compCode;
    var bars = [];
    var barSeq = 1;
    function pushBar(o) {
      o.barNo = barSeq++;
      var item = makeBarItem(o, cfg);
      if (item.count > 0) { bars.push(item); }
      return item;
    }

    // 解析上部通长筋与架立筋
    var topContParsed = parseBarRowsExpr(chain.topContMain || chain.topCont || "");
    var topContBar = (topContParsed.rows[0] && topContParsed.rows[0][0]) || null;
    var nTopCont = topContBar ? topContBar.n : (chain.topContSpec ? num(chain.topContSpec.n, 0) : 0);
    var dTopCont = topContBar ? topContBar.d : (chain.topContSpec ? num(chain.topContSpec.d, 0) : 0);
    var gTopCont = topContBar ? topContBar.grade : "HRB400";

    var erectParsed = parseBarRowsExpr(chain.topErect || "");
    var erectBar = erectParsed.erect[0] || (erectParsed.rows[0] && erectParsed.rows[0][0]) || null;

    var ancTopCont = dTopCont > 0 ? lookupAnchorage(concGrade, gTopCont, dTopCont, seismicId, cfg) : null;

    // 1. 上部通长筋 (top_through) — 检测中间支座是否存在 >50mm 标高突变
    var elevLayoutBars = [];
    if (nTopCont > 0 && dTopCont > 0) {
      if (isCoupling) {
        // 剪力墙连梁 LL: 洞口净宽 + 2 * max(laE, 600)
        var sp0 = spanModels[0];
        var ancLL = Math.max(ancTopCont.laE, 600);
        var rawLL = sp0.lnMm + 2 * ancLL;
        pushBar({
          role: "top_through", roleLabel: "连梁上部纵筋",
          specText: nTopCont + gradeToTag(gTopCont) + dTopCont,
          grade: gTopCont, dia: dTopCont, count: nTopCont,
          rawLenMm: rawLL, applyStockSplice: true, dir: "horiz", llE: ancTopCont.llE,
          shapeCode: "STRAIGHT",
          shapeSegsMm: [{ type: "h", len: rawLL, label: String(rawLL) }],
          clause: codeEd + "-1 P115 连梁纵筋锚入墙内max(laE,600)",
          formula: "洞口净宽(" + sp0.lnMm + ") + 2×max(laE=" + ancTopCont.laE + ",600)=" + rawLL + "mm"
        });
      } else {
        // 按标高分段
        var segRanges = [];
        var segStart = 0;
        for (var si = 1; si < m; si++) {
          if (Math.abs(spanModels[si].elevMm - spanModels[si - 1].elevMm) > 50) {
            segRanges.push([segStart, si - 1]);
            segStart = si;
          }
        }
        segRanges.push([segStart, m - 1]);

        segRanges.forEach(function (rng) {
          var sA = rng[0], sB = rng[1];
          var spA = spanModels[sA], spB = spanModels[sB];
          var ancL = calcBeamEndAnchor(supports[sA].supportType, dTopCont, supports[sA].hc, supports[sA].cSup, spA.hMm, spA.cMm, ancTopCont, isRoof, true, isNonFrame, cfg, warnings, compCode);
          var ancR = calcBeamEndAnchor(supports[sB + 1].supportType, dTopCont, supports[sB + 1].hc, supports[sB + 1].cSup, spB.hMm, spB.cMm, ancTopCont, isRoof, true, isNonFrame, cfg, warnings, compCode);
          var sumLn = 0, lnParts = [], sumMidSup = 0, midParts = [];
          for (var k = sA; k <= sB; k++) {
            sumLn += spanModels[k].lnMm;
            lnParts.push(spanModels[k].lnMm);
            if (k < sB) {
              sumMidSup += supports[k + 1].hc;
              midParts.push(supports[k + 1].hc);
            }
          }
          var rawLen = sumLn + sumMidSup + ancL.lenMm + ancR.lenMm;
          var bendDed = (ancL.bends90 + ancR.bends90) * calcBendDeductMm(90, dTopCont, gTopCont, cfg);
          var shapeCode = (ancL.bendMm > 0 && ancR.bendMm > 0) ? "BEND_BOTH_90"
            : (ancL.bendMm > 0 ? "BEND_LEFT_90" : (ancR.bendMm > 0 ? "BEND_RIGHT_90" : "STRAIGHT"));
          var segs = [];
          if (ancL.bendMm > 0) { segs.push({ type: "v_down", len: ancL.bendMm, label: String(ancL.bendMm) }); }
          segs.push({ type: "h", len: Math.round(sumLn + sumMidSup + ancL.straightMm + ancR.straightMm), label: String(Math.round(sumLn + sumMidSup + ancL.straightMm + ancR.straightMm)) });
          if (ancR.bendMm > 0) { segs.push({ type: "v_down", len: ancR.bendMm, label: String(ancR.bendMm) }); }

          var fStr = "净跨(" + lnParts.join("+") + ")"
            + (midParts.length ? " + 中支座(" + midParts.join("+") + ")" : "")
            + " + 左" + ancL.desc + " + 右" + ancR.desc + " = " + rawLen + "mm";

          pushBar({
            role: "top_through", roleLabel: "上部通长筋",
            specText: nTopCont + gradeToTag(gTopCont) + dTopCont,
            grade: gTopCont, dia: dTopCont, count: nTopCont,
            rawLenMm: rawLen, bendDeductMm: bendDed,
            applyStockSplice: true, dir: "horiz", llE: ancTopCont.llE,
            shapeCode: shapeCode, shapeSegsMm: segs,
            clause: ancL.clause, formula: fStr
          });
          elevLayoutBars.push({ role: "top_through", label: nTopCont + gradeToTag(gTopCont) + dTopCont, sA: sA, sB: sB, bendL: ancL.bendMm > 0, bendR: ancR.bendMm > 0 });
        });
      }
    }

    // 2 & 3. 端支座与中间支座上部多排附加负筋
    var supportDetails = chain.supportDetails || [];
    var spanHasLeftNeg = new Array(m).fill(false);
    var spanHasRightNeg = new Array(m).fill(false);
    var spanLeftNegLen = new Array(m).fill(0);
    var spanRightNegLen = new Array(m).fill(0);
    var alphaByRow = [1 / 3, 1 / 4, 1 / 5];

    if (!isCoupling) {
      for (var j = 0; j <= m; j++) {
        var sd = supportDetails[j];
        if (!sd) { continue; }
        var sup = supports[j];
        if (sup.supportType === "free_tip") { continue; }

        if (j === 0 || j === m) {
          // 端支座
          var adjIdx = (j === 0) ? 0 : (m - 1);
          var spAdj = spanModels[adjIdx];
          var expr = sd.merged ? sd.text : (j === 0 ? (sd.right || sd.text) : (sd.left || sd.text));
          var parsedEnd = parseBarRowsExpr(expr);
          var strippedEnd = stripThroughFromRow1(parsedEnd.rows, nTopCont, dTopCont);
          strippedEnd.forEach(function (rBars, rIdx) {
            var alpha = alphaByRow[Math.min(rIdx, 2)];
            var extLen = Math.ceil(alpha * spAdj.lnMm);
            rBars.forEach(function (b) {
              if (b.n <= 0) { return; }
              var ancB = lookupAnchorage(concGrade, b.grade, b.d, seismicId, cfg);
              var endA = calcBeamEndAnchor(sup.supportType, b.d, sup.hc, sup.cSup, spAdj.hMm, spAdj.cMm, ancB, isRoof, true, isNonFrame, cfg, warnings, compCode);
              var rawL = endA.lenMm + extLen;
              var bendDed = endA.bends90 * calcBendDeductMm(90, b.d, b.grade, cfg);
              var sideTag = (j === 0) ? "左端" : "右端";
              var shapeCode = endA.bendMm > 0 ? ((j === 0) ? "BEND_LEFT_90" : "BEND_RIGHT_90") : "STRAIGHT";
              var segs = (j === 0)
                ? (endA.bendMm > 0 ? [{ type: "v_down", len: endA.bendMm, label: String(endA.bendMm) }, { type: "h", len: endA.straightMm + extLen, label: String(endA.straightMm + extLen) }] : [{ type: "h", len: rawL, label: String(rawL) }])
                : (endA.bendMm > 0 ? [{ type: "h", len: endA.straightMm + extLen, label: String(endA.straightMm + extLen) }, { type: "v_down", len: endA.bendMm, label: String(endA.bendMm) }] : [{ type: "h", len: rawL, label: String(rawL) }]);

              pushBar({
                role: "end_sup_neg_r" + (rIdx + 1),
                roleLabel: sideTag + "支座" + (rIdx + 1) + "排负筋",
                specText: b.n + b.tag + b.d,
                grade: b.grade, dia: b.d, count: b.n,
                rawLenMm: rawL, bendDeductMm: bendDed,
                applyStockSplice: false,
                shapeCode: shapeCode, shapeSegsMm: segs,
                clause: codeEd + "-1 P84 端支座第" + (rIdx + 1) + "排负筋(ln/" + Math.round(1 / alpha) + ")",
                formula: (rIdx === 0 && nTopCont > 0 ? ("剥离" + nTopCont + "C" + dTopCont + "通长后剩" + b.n + b.tag + b.d + "；") : "")
                  + sideTag + endA.desc + " + ln/" + Math.round(1 / alpha) + "(" + spAdj.lnMm + "/" + Math.round(1 / alpha) + "=" + extLen + ") = " + rawL + "mm"
              });
              if (rIdx === 0) {
                if (j === 0) { spanHasLeftNeg[0] = true; spanLeftNegLen[0] = Math.max(spanLeftNegLen[0], extLen); }
                else { spanHasRightNeg[m - 1] = true; spanRightNegLen[m - 1] = Math.max(spanRightNegLen[m - 1], extLen); }
              }
              elevLayoutBars.push({ role: "end_neg", side: (j === 0 ? "L" : "R"), spanIdx: adjIdx, row: rIdx, extRatio: alpha, label: b.n + b.tag + b.d });
            });
          });
        } else {
          // 中间支座 j (位于第 j-1 跨与第 j 跨之间)
          var spL = spanModels[j - 1], spR = spanModels[j];
          var lnMax = Math.max(spL.lnMm, spR.lnMm);
          if (sd.merged !== false) {
            var parsedMid = parseBarRowsExpr(sd.text || sd.left || sd.right || "");
            var strippedMid = stripThroughFromRow1(parsedMid.rows, nTopCont, dTopCont);
            strippedMid.forEach(function (rBars, rIdx) {
              var alpha = alphaByRow[Math.min(rIdx, 2)];
              var ext = Math.ceil(alpha * lnMax);
              rBars.forEach(function (b) {
                if (b.n <= 0) { return; }
                var rawL = ext + sup.hc + ext;
                pushBar({
                  role: "mid_sup_neg_r" + (rIdx + 1),
                  roleLabel: "第" + (j + 1) + "支座" + (rIdx + 1) + "排负筋",
                  specText: b.n + b.tag + b.d,
                  grade: b.grade, dia: b.d, count: b.n,
                  rawLenMm: rawL, applyStockSplice: true, dir: "horiz",
                  llE: lookupAnchorage(concGrade, b.grade, b.d, seismicId, cfg).llE,
                  shapeCode: "STRAIGHT",
                  shapeSegsMm: [{ type: "h", len: rawL, label: ext + "+" + sup.hc + "+" + ext }],
                  clause: codeEd + "-1 P84 中间支座第" + (rIdx + 1) + "排负筋(ln_max/" + Math.round(1 / alpha) + ")",
                  formula: "ln_max/" + Math.round(1 / alpha) + "(" + lnMax + "/" + Math.round(1 / alpha) + "=" + ext + ")×2 + 支座宽(" + sup.hc + ") = " + rawL + "mm"
                });
                if (rIdx === 0) {
                  spanHasRightNeg[j - 1] = true; spanRightNegLen[j - 1] = Math.max(spanRightNegLen[j - 1], ext);
                  spanHasLeftNeg[j] = true; spanLeftNegLen[j] = Math.max(spanLeftNegLen[j], ext);
                }
                elevLayoutBars.push({ role: "mid_neg", supIdx: j, row: rIdx, extRatio: alpha, label: b.n + b.tag + b.d });
              });
            });
          } else {
            // 左右分侧标注：分别剥离通长筋，共有部分贯通，差额单侧锚固
            var pL = stripThroughFromRow1(parseBarRowsExpr(sd.left || "").rows, nTopCont, dTopCont);
            var pR = stripThroughFromRow1(parseBarRowsExpr(sd.right || "").rows, nTopCont, dTopCont);
            var maxRows = Math.max(pL.length, pR.length);
            for (var rIdx = 0; rIdx < maxRows; rIdx++) {
              var alpha = alphaByRow[Math.min(rIdx, 2)];
              var bL = (pL[rIdx] && pL[rIdx][0]) || null;
              var bR = (pR[rIdx] && pR[rIdx][0]) || null;
              var nCommon = (bL && bR && bL.d === bR.d) ? Math.min(bL.n, bR.n) : 0;
              if (nCommon > 0) {
                var extC = Math.ceil(alpha * lnMax);
                var rawC = extC + sup.hc + extC;
                pushBar({
                  role: "mid_sup_neg_r" + (rIdx + 1),
                  roleLabel: "第" + (j + 1) + "支座" + (rIdx + 1) + "排贯通负筋",
                  specText: nCommon + bL.tag + bL.d,
                  grade: bL.grade, dia: bL.d, count: nCommon,
                  rawLenMm: rawC, applyStockSplice: false,
                  shapeCode: "STRAIGHT",
                  shapeSegsMm: [{ type: "h", len: rawC, label: String(rawC) }],
                  clause: codeEd + "-1 P84 中间支座贯通负筋",
                  formula: extC + "×2 + 支座宽(" + sup.hc + ") = " + rawC + "mm"
                });
              }
              if (bL && bL.n > nCommon) {
                var diffL = bL.n - nCommon;
                var ancL = lookupAnchorage(concGrade, bL.grade, bL.d, seismicId, cfg);
                var endL = calcBeamEndAnchor(sup.supportType, bL.d, sup.hc, sup.cSup, spL.hMm, spL.cMm, ancL, false, true, isNonFrame, cfg, warnings, compCode);
                var extL = Math.ceil(alpha * spL.lnMm);
                pushBar({
                  role: "mid_sup_neg_r" + (rIdx + 1),
                  roleLabel: "第" + (j + 1) + "支座左侧差额负筋",
                  specText: diffL + bL.tag + bL.d,
                  grade: bL.grade, dia: bL.d, count: diffL,
                  rawLenMm: endL.lenMm + extL,
                  bendDeductMm: endL.bends90 * calcBendDeductMm(90, bL.d, bL.grade, cfg),
                  shapeCode: endL.bendMm > 0 ? "BEND_RIGHT_90" : "STRAIGHT",
                  clause: codeEd + "-1 P84 中间支座单侧锚固负筋",
                  formula: "支座锚固(" + endL.lenMm + ") + 左跨ln/" + Math.round(1 / alpha) + "(" + extL + ") = " + (endL.lenMm + extL) + "mm"
                });
              }
              if (bR && bR.n > nCommon) {
                var diffR = bR.n - nCommon;
                var ancR = lookupAnchorage(concGrade, bR.grade, bR.d, seismicId, cfg);
                var endR = calcBeamEndAnchor(sup.supportType, bR.d, sup.hc, sup.cSup, spR.hMm, spR.cMm, ancR, false, true, isNonFrame, cfg, warnings, compCode);
                var extR = Math.ceil(alpha * spR.lnMm);
                pushBar({
                  role: "mid_sup_neg_r" + (rIdx + 1),
                  roleLabel: "第" + (j + 1) + "支座右侧差额负筋",
                  specText: diffR + bR.tag + bR.d,
                  grade: bR.grade, dia: bR.d, count: diffR,
                  rawLenMm: endR.lenMm + extR,
                  bendDeductMm: endR.bends90 * calcBendDeductMm(90, bR.d, bR.grade, cfg),
                  shapeCode: endR.bendMm > 0 ? "BEND_LEFT_90" : "STRAIGHT",
                  clause: codeEd + "-1 P84 中间支座单侧锚固负筋",
                  formula: "支座锚固(" + endR.lenMm + ") + 右跨ln/" + Math.round(1 / alpha) + "(" + extR + ") = " + (endR.lenMm + extR) + "mm"
                });
              }
            }
          }
        }
      }
    }

    // 4. 上部架立筋 (top_erect)
    if (erectBar && !isCoupling) {
      spanModels.forEach(function (sp, si) {
        if (sp.isCantilever || (sp.spIn && sp.spIn.midTop)) { return; }
        var lNegL = spanHasLeftNeg[si] ? spanLeftNegLen[si] : 0;
        var lNegR = spanHasRightNeg[si] ? spanRightNegLen[si] : 0;
        var addL = spanHasLeftNeg[si] ? 150 : 0;
        var addR = spanHasRightNeg[si] ? 150 : 0;
        var rawL = Math.max(300, sp.lnMm - lNegL - lNegR + addL + addR);
        pushBar({
          role: "top_erect",
          roleLabel: "第" + (si + 1) + "跨上部架立筋",
          specText: erectBar.n + erectBar.tag + erectBar.d,
          grade: erectBar.grade, dia: erectBar.d, count: erectBar.n,
          rawLenMm: rawL,
          shapeCode: "STRAIGHT",
          shapeSegsMm: [{ type: "h", len: rawL, label: String(rawL) }],
          clause: codeEd + "-1 P84 架立筋与支座负筋搭接150mm",
          formula: "净跨(" + sp.lnMm + ") - 左负(" + lNegL + ") - 右负(" + lNegR + ") + 搭接(" + (addL + addR) + ") = " + rawL + "mm"
        });
      });
    }

    // 5. 跨中上部原位附加筋 (mid_span_top)
    spanModels.forEach(function (sp, si) {
      if (!sp.spIn || !sp.spIn.midTop) { return; }
      var parsedMT = stripThroughFromRow1(parseBarRowsExpr(sp.spIn.midTop).rows, nTopCont, dTopCont);
      parsedMT.forEach(function (rBars) {
        rBars.forEach(function (b) {
          var ancB = lookupAnchorage(concGrade, b.grade, b.d, seismicId, cfg);
          var aL = (si === 0) ? calcBeamEndAnchor(supports[0].supportType, b.d, supports[0].hc, supports[0].cSup, sp.hMm, sp.cMm, ancB, isRoof, true, isNonFrame, cfg).lenMm : Math.max(ancB.laE, Math.round(0.5 * supports[si].hc + 5 * b.d));
          var aR = (si === m - 1) ? calcBeamEndAnchor(supports[m].supportType, b.d, supports[m].hc, supports[m].cSup, sp.hMm, sp.cMm, ancB, isRoof, true, isNonFrame, cfg).lenMm : Math.max(ancB.laE, Math.round(0.5 * supports[si + 1].hc + 5 * b.d));
          var rawL = sp.lnMm + aL + aR;
          pushBar({
            role: "mid_span_top",
            roleLabel: "第" + (si + 1) + "跨上部原位筋",
            specText: b.n + b.tag + b.d,
            grade: b.grade, dia: b.d, count: b.n,
            rawLenMm: rawL, applyStockSplice: true, dir: "horiz", llE: ancB.llE,
            shapeCode: "STRAIGHT",
            clause: codeEd + "-1 P84 跨中上部原位纵筋",
            formula: "净跨(" + sp.lnMm + ") + 左锚(" + aL + ") + 右锚(" + aR + ") = " + rawL + "mm"
          });
        });
      });
    });

    // 6. 下部纵筋 (bot_span_through & bot_span_cutoff)
    spanModels.forEach(function (sp, si) {
      var botExpr = (sp.spIn && sp.spIn.midBot) || chain.botCont || "";
      var parsedBot = parseBarRowsExpr(botExpr);
      var allBot = [];
      parsedBot.rows.forEach(function (r) { r.forEach(function (b) { allBot.push(Object.assign({}, b)); }); });
      if (!allBot.length) { return; }

      // 若存在 (-n_cut) 不伸入支座钢筋，从末尾扣出
      var cutRem = parsedBot.cutoffN;
      for (var bi = allBot.length - 1; bi >= 0 && cutRem > 0; bi--) {
        var tk = Math.min(cutRem, allBot[bi].n);
        allBot[bi].n -= tk;
        cutRem -= tk;
        if (tk > 0) {
          var lCut = Math.round(0.8 * sp.lnMm);
          pushBar({
            role: "bot_span_cutoff",
            roleLabel: "第" + (si + 1) + "跨下部不伸入支座筋",
            specText: tk + allBot[bi].tag + allBot[bi].d,
            grade: allBot[bi].grade, dia: allBot[bi].d, count: tk,
            rawLenMm: lCut,
            shapeCode: "STRAIGHT",
            shapeSegsMm: [{ type: "h", len: lCut, label: String(lCut) }],
            clause: codeEd + "-1 P90 下部不伸入支座纵筋(0.8ln)",
            formula: "0.8 × 净跨(" + sp.lnMm + ") = " + lCut + "mm"
          });
        }
      }

      allBot.forEach(function (b) {
        if (b.n <= 0) { return; }
        var ancB = lookupAnchorage(concGrade, b.grade, b.d, seismicId, cfg);
        var aL, aR, descL, descR, bends = 0, bendL = 0, bendR = 0;
        if (isCoupling) {
          var ancLL = Math.max(ancB.laE, 600);
          aL = ancLL; aR = ancLL;
          descL = "直锚(" + ancLL + ")"; descR = "直锚(" + ancLL + ")";
        } else if (isNonFrame) {
          aL = 12 * b.d; aR = 12 * b.d;
          descL = "12d(" + aL + ")"; descR = "12d(" + aR + ")";
        } else {
          if (si === 0) {
            var eL = calcBeamEndAnchor(supports[0].supportType, b.d, supports[0].hc, supports[0].cSup, sp.hMm, sp.cMm, ancB, false, false, false, cfg, warnings, compCode);
            aL = eL.lenMm; descL = eL.desc; bends += eL.bends90; bendL = eL.bendMm;
          } else {
            aL = Math.max(ancB.laE, Math.round(0.5 * supports[si].hc + 5 * b.d));
            descL = "中直锚(" + aL + ")";
          }
          if (si === m - 1) {
            var eR = calcBeamEndAnchor(supports[m].supportType, b.d, supports[m].hc, supports[m].cSup, sp.hMm, sp.cMm, ancB, false, false, false, cfg, warnings, compCode);
            aR = eR.lenMm; descR = eR.desc; bends += eR.bends90; bendR = eR.bendMm;
          } else {
            aR = Math.max(ancB.laE, Math.round(0.5 * supports[si + 1].hc + 5 * b.d));
            descR = "中直锚(" + aR + ")";
          }
        }
        var rawL = sp.lnMm + aL + aR;
        var bendDed = bends * calcBendDeductMm(90, b.d, b.grade, cfg);
        var shapeCode = (bendL > 0 && bendR > 0) ? "BEND_BOTH_90_UP"
          : (bendL > 0 ? "BEND_LEFT_90_UP" : (bendR > 0 ? "BEND_RIGHT_90_UP" : "STRAIGHT"));
        pushBar({
          role: "bot_span_through",
          roleLabel: "第" + (si + 1) + "跨下部纵筋",
          specText: b.n + b.tag + b.d,
          grade: b.grade, dia: b.d, count: b.n,
          rawLenMm: rawL, bendDeductMm: bendDed,
          applyStockSplice: true, dir: "horiz", llE: ancB.llE,
          shapeCode: shapeCode,
          shapeSegsMm: [{ type: "h", len: rawL, label: String(rawL) }],
          clause: codeEd + "-1 P84 梁下部纵筋逐跨锚固",
          formula: "净跨(" + sp.lnMm + ") + 左" + descL + " + 右" + descR + " = " + rawL + "mm"
        });
        elevLayoutBars.push({ role: "bot_span", spanIdx: si, label: b.n + b.tag + b.d });
      });
    });

    // 7. 侧面纵向构造筋 G / 受扭筋 N 与拉筋
    spanModels.forEach(function (sp, si) {
      var waistTxt = (sp.spIn && sp.spIn.waist) || chain.cenWaist || "";
      var wObj = parseWaistExpr(waistTxt);
      if (!wObj) { return; }
      var ancW = lookupAnchorage(concGrade, wObj.grade, wObj.d, seismicId, cfg);
      var rawL, clauseW, formulaW;
      if (wObj.kind === "G") {
        rawL = sp.lnMm + 2 * 15 * wObj.d;
        clauseW = codeEd + "-1 P89 侧面构造腰筋G(每端锚固15d)";
        formulaW = "净跨(" + sp.lnMm + ") + 2×15×" + wObj.d + " = " + rawL + "mm";
      } else {
        var aL = (si === 0) ? calcBeamEndAnchor(supports[0].supportType, wObj.d, supports[0].hc, supports[0].cSup, sp.hMm, sp.cMm, ancW, false, false, isNonFrame, cfg).lenMm : Math.max(ancW.laE, Math.round(0.5 * supports[si].hc + 5 * wObj.d));
        var aR = (si === m - 1) ? calcBeamEndAnchor(supports[m].supportType, wObj.d, supports[m].hc, supports[m].cSup, sp.hMm, sp.cMm, ancW, false, false, isNonFrame, cfg).lenMm : Math.max(ancW.laE, Math.round(0.5 * supports[si + 1].hc + 5 * wObj.d));
        rawL = sp.lnMm + aL + aR;
        clauseW = codeEd + "-1 P89 侧面抗扭腰筋N(锚固同下部受拉纵筋)";
        formulaW = "净跨(" + sp.lnMm + ") + 左锚(" + aL + ") + 右锚(" + aR + ") = " + rawL + "mm";
      }
      pushBar({
        role: "beam_waist",
        roleLabel: "第" + (si + 1) + "跨" + (wObj.kind === "G" ? "构造腰筋" : "抗扭腰筋"),
        specText: wObj.raw,
        grade: wObj.grade, dia: wObj.d, count: wObj.n,
        rawLenMm: rawL, applyStockSplice: true, dir: "horiz", llE: ancW.llE,
        shapeCode: "STRAIGHT",
        clause: clauseW, formula: formulaW
      });

      // 腰筋拉筋
      var stirSp = parseStirrupExpr((sp.spIn && sp.spIn.stirrup) || chain.cenStirrup);
      var dTie = (sp.bMm <= 350) ? 6 : 8;
      var sTie = Math.min(400, 2 * stirSp.sMid);
      var nRows = Math.max(1, Math.floor(wObj.n / 2));
      var hookTie = calcHook135AddMm(dTie, "HPB300", seismicId, cfg);
      var lTie = Math.round((sp.bMm - 2 * sp.cMm) + 2 * hookTie);
      var s0 = (cfg.startOffsetMm === "half_s") ? (sTie / 2) : num(cfg.startOffsetMm, 50);
      var nTiePerRow = Math.floor(Math.max(0, sp.lnMm - 2 * s0) / sTie) + 1;
      var nTieTotal = nRows * nTiePerRow;
      pushBar({
        role: "beam_waist_tie",
        roleLabel: "第" + (si + 1) + "跨腰筋拉筋",
        specText: "A" + dTie + "@" + sTie,
        grade: "HPB300", dia: dTie, count: nTieTotal,
        rawLenMm: lTie,
        shapeCode: "TIE_135",
        shapeSegsMm: [{ type: "h", len: sp.bMm - 2 * sp.cMm, label: String(sp.bMm - 2 * sp.cMm) }],
        clause: codeEd + "-1 P89 梁侧面腰筋拉筋(间距2×非加密箍距)",
        formula: "单长(" + sp.bMm + "-2×" + sp.cMm + "+2×" + hookTie.toFixed(1) + ")=" + lTie + "mm；" + nRows + "排×(⌊(" + sp.lnMm + "-2×" + s0 + ")/" + sTie + "⌋+1)=" + nTieTotal + "根"
      });
    });

    // 8. 梁箍筋与多肢复合箍拆解 (beam_stirrup_outer & beam_stirrup_inner)
    spanModels.forEach(function (sp, si) {
      var stir = parseStirrupExpr((sp.spIn && sp.spIn.stirrup) || chain.cenStirrup);
      var dMain = Math.max(16, dTopCont || 20);
      var nOuter = Math.max(stir.legs, nTopCont || 2);
      var perim = calcStirrupPerimeter(sp.bMm, sp.hMm, sp.cMm, stir.dia, stir.legs, nOuter, dMain, cfg, seismicId, stir.grade);
      var s0 = (cfg.startOffsetMm === "half_s") ? (stir.sEnc / 2) : num(cfg.startOffsetMm, 50);
      var nSec = 0;
      var countFormula = "";

      if (isPureCant || isCoupling || !stir.hasEnc) {
        var sUse = (isPureCant || isCoupling) ? stir.sEnc : stir.sMid;
        nSec = calcCountBySpacing(sp.lnMm, sUse, cfg.startOffsetMm, cfg);
        countFormula = "全跨@" + sUse + ": ⌈(" + sp.lnMm + "-2×" + s0 + ")/" + sUse + "⌉+1=" + nSec + "道";
      } else if (isNonFrame) {
        nSec = calcCountBySpacing(sp.lnMm, stir.sMid, cfg.startOffsetMm, cfg);
        countFormula = "非框架梁全跨@" + stir.sMid + ": " + nSec + "道";
      } else {
        var lneMult = (String(seismicId).toLowerCase() === "g1") ? 2.0 : 1.5;
        var lne = Math.max(Math.round(lneMult * sp.hMm), 500);
        if (2 * lne >= sp.lnMm - 2 * s0) {
          nSec = calcCountBySpacing(sp.lnMm, stir.sEnc, cfg.startOffsetMm, cfg);
          countFormula = "2×加密区(" + lne + ")≥净跨，全跨@" + stir.sEnc + ": " + nSec + "道";
        } else {
          var nEnc1 = Math.ceil((lne - s0) / stir.sEnc - 1e-9) + 1;
          var lMid = sp.lnMm - 2 * lne;
          var nMid = Math.max(0, Math.ceil(lMid / stir.sMid - 1e-9) - 1);
          nSec = 2 * nEnc1 + nMid;
          countFormula = "加密区lne=" + lne + "mm(单侧⌈(" + lne + "-" + s0 + ")/" + stir.sEnc + "⌉+1=" + nEnc1 + "×2=" + (2 * nEnc1) + ") + 非加密(" + lMid + "/" + stir.sMid + "→" + nMid + ") = " + nSec + "道";
        }
      }

      pushBar({
        role: "beam_stirrup_outer",
        roleLabel: "第" + (si + 1) + "跨外包封闭箍筋",
        specText: stir.raw,
        grade: stir.grade, dia: stir.dia, count: nSec,
        rawLenMm: perim.outerLenMm,
        shapeCode: "STIRRUP_CLOSED",
        shapeSegsMm: [{ type: "rect", w: perim.B0, h: perim.H0, label: perim.B0 + "×" + perim.H0 }],
        clause: codeEd + "-1 P91 梁加密/非加密外箍",
        formula: "单长2×(" + perim.B0 + "+" + perim.H0 + ")+2×" + perim.hook135Mm + "=" + perim.outerLenMm + "mm；" + countFormula
      });

      perim.innerItems.forEach(function (inn) {
        pushBar({
          role: "beam_stirrup_inner",
          roleLabel: "第" + (si + 1) + "跨" + inn.roleLabel,
          specText: stir.tag + stir.dia + "(内箍)",
          grade: stir.grade, dia: stir.dia, count: nSec * inn.countPerSec,
          rawLenMm: inn.lenMm,
          shapeCode: inn.shapeCode,
          shapeSegsMm: inn.widthMm > 0
            ? [{ type: "rect", w: inn.widthMm, h: inn.heightMm, label: inn.widthMm + "×" + inn.heightMm }]
            : [{ type: "h", len: inn.heightMm, label: String(inn.heightMm) }],
          clause: codeEd + "-1 P91 复合箍内小箍按纵筋净距拆解",
          formula: (inn.widthMm > 0 ? ("内宽" + inn.widthMm + "×高" + inn.heightMm) : ("竖向拉筋高" + inn.heightMm)) + "，单长" + inn.lenMm + "mm × " + (nSec * inn.countPerSec) + "个"
        });
      });
    });

    // 9. 主次梁交接附加箍筋与元宝吊筋 (beam_add_stirrup & beam_hanger)
    (chain.intersections || []).forEach(function (ix, ixIdx) {
      var spIdx = clamp(num(ix.spanIdx, 0), 0, m - 1);
      var sp = spanModels[spIdx];
      var stir = parseStirrupExpr((sp.spIn && sp.spIn.stirrup) || chain.cenStirrup);
      var perim = calcStirrupPerimeter(sp.bMm, sp.hMm, sp.cMm, stir.dia, stir.legs, Math.max(stir.legs, nTopCont || 2), dTopCont || 20, cfg, seismicId, stir.grade);

      var nAdd = num(ix.nAddStir, 0);
      if (!nAdd && ix.addStirText) {
        var am = String(ix.addStirText).match(/^(\d+)/);
        if (am) { nAdd = Number(am[1]); }
      }
      if (nAdd > 0) {
        pushBar({
          role: "beam_add_stirrup",
          roleLabel: "第" + (spIdx + 1) + "跨次梁交点附加箍筋#" + (ixIdx + 1),
          specText: ix.addStirText || (nAdd + stir.tag + stir.dia + "@50"),
          grade: stir.grade, dia: stir.dia, count: nAdd,
          rawLenMm: perim.outerLenMm,
          shapeCode: "STIRRUP_CLOSED",
          shapeSegsMm: [{ type: "rect", w: perim.B0, h: perim.H0, label: perim.B0 + "×" + perim.H0 }],
          clause: codeEd + "-1 P93 主次梁交接附加箍筋",
          formula: "次梁两侧各" + (nAdd / 2) + "道×外箍单长" + perim.outerLenMm + "mm"
        });
        perim.innerItems.forEach(function (inn) {
          pushBar({
            role: "beam_add_stirrup",
            roleLabel: "第" + (spIdx + 1) + "跨附加复合内箍#" + (ixIdx + 1),
            specText: stir.tag + stir.dia,
            grade: stir.grade, dia: stir.dia, count: nAdd * inn.countPerSec,
            rawLenMm: inn.lenMm,
            shapeCode: inn.shapeCode,
            clause: codeEd + "-1 P93 主次梁交接附加内箍",
            formula: nAdd + "道×内箍单长" + inn.lenMm + "mm"
          });
        });
      }

      if (ix.hangerText) {
        var hm = String(ix.hangerText).match(/(\d+)\s*([ΦφCcAaBbDd])\s*(\d+)/);
        if (hm) {
          var nH = Number(hm[1]), tgH = hm[2].toUpperCase(), dH = Number(hm[3]);
          var gH = normalizeRebarGrade(tgH, dH);
          var bSub = num(ix.bSubMm, 250);
          var alphaDeg = (sp.hMm <= 800) ? 45 : 60;
          var sinA = Math.sin(alphaDeg * Math.PI / 180);
          var hVert = Math.max(100, sp.hMm - 2 * sp.cMm);
          var slopeLen = hVert / sinA;
          var botLen = bSub + 100;
          var topFlat = 20 * dH;
          var rawH = Math.round(botLen + 2 * slopeLen + 2 * topFlat);
          var bendDedH = 4 * calcBendDeductMm(alphaDeg, dH, gH, cfg);
          pushBar({
            role: "beam_hanger",
            roleLabel: "第" + (spIdx + 1) + "跨次梁交点吊筋#" + (ixIdx + 1),
            specText: ix.hangerText,
            grade: gH, dia: dH, count: nH,
            rawLenMm: rawH, bendDeductMm: bendDedH,
            shapeCode: "HANGER",
            shapeSegsMm: [
              { type: "h", len: topFlat, label: "20d=" + topFlat },
              { type: "slope", len: Math.round(slopeLen), label: Math.round(slopeLen) },
              { type: "h", len: botLen, label: String(botLen) },
              { type: "slope", len: Math.round(slopeLen), label: Math.round(slopeLen) },
              { type: "h", len: topFlat, label: "20d=" + topFlat }
            ],
            clause: codeEd + "-1 P93 吊筋(" + alphaDeg + "°斜弯,平直段20d)",
            formula: "底段(" + bSub + "+100) + 2×斜段(" + hVert + "/sin" + alphaDeg + "°=" + slopeLen.toFixed(1) + ") + 2×20×" + dH + " = " + rawH + "mm"
          });
        }
      }
    });

    // 10. 连梁对角斜筋 (LL cenDiag, 如 2X4C18)
    if (isCoupling && chain.cenDiag) {
      var dm = String(chain.cenDiag).match(/(\d+)\s*[Xx×]\s*(\d+)\s*([ΦφCcAaBbDd])\s*(\d+)/);
      if (dm) {
        var nGrp = Number(dm[1]), nPer = Number(dm[2]), tgD = dm[3].toUpperCase(), dD = Number(dm[4]);
        var gD = normalizeRebarGrade(tgD, dD);
        var sp0 = spanModels[0];
        var ancD = lookupAnchorage(concGrade, gD, dD, seismicId, cfg);
        var hEff = Math.max(100, sp0.hMm - 2 * sp0.cMm - 2 * dD);
        var diagLen = Math.hypot(sp0.lnMm, hEff);
        var ancLen = Math.max(ancD.laE, 600);
        var rawDiag = Math.round(diagLen + 2 * ancLen);
        pushBar({
          role: "ll_diag",
          roleLabel: "连梁对角交叉斜筋",
          specText: chain.cenDiag,
          grade: gD, dia: dD, count: nGrp * nPer,
          rawLenMm: rawDiag,
          shapeCode: "STRAIGHT",
          clause: codeEd + "-1 P115 连梁对角斜筋",
          formula: "斜长√(" + sp0.lnMm + "²+" + hEff + "²)=" + Math.round(diagLen) + " + 2×max(laE,600)=" + rawDiag + "mm"
        });
      }
    }

    var rebarTotalKg = 0, couplersTotal = 0, weldsTotal = 0;
    bars.forEach(function (b) {
      rebarTotalKg += b.weightKg;
      couplersTotal += b.couplers;
      weldsTotal += b.welds;
    });

    return {
      compId: compId,
      category: "beam",
      subType: chain.prefix || "KL",
      code: compCode,
      dimText: chain.dim || (spanModels[0].bMm + "×" + spanModels[0].hMm),
      storyNo: story.storyNo,
      storyLabel: story.label,
      concGrade: concGrade,
      seismicId: seismicId,
      memberIds: memberIds.slice(),
      areaIds: [],
      concNetVolM3: Number(totalConcNetM3.toFixed(3)),
      concRawVolM3: Number(totalConcRawM3.toFixed(3)),
      formworkM2: Number(totalFormworkM2.toFixed(2)),
      rebarTotalKg: Number(rebarTotalKg.toFixed(3)),
      couplersTotal: couplersTotal,
      weldsTotal: weldsTotal,
      pingfaSummary: [compCode, chain.dim, chain.cenStirrup, chain.topContMain || chain.topCont, chain.botCont, chain.cenWaist].filter(Boolean).join("  "),
      elevLayoutModel: {
        spans: spanModels.map(function (s) { return { lnMm: s.lnMm, bMm: s.bMm, hMm: s.hMm, mid: s.mid }; }),
        supports: supports.map(function (s) { return { hc: s.hc, type: s.supportType }; }),
        bars: elevLayoutBars
      },
      bars: bars
    };
  }

  /* =========================================================================
   * 7. 拆分器 B：框架柱跨层柱列 (ColumnStackSplitter)
   * ========================================================================= */

  function splitColumnStack(stack, ctx, topo, cfg) {
    var memSec = ctx.memSec || {};
    var memMat = ctx.memMat || {};
    var fnd = ctx.foundation || null;
    var codeEd = cfg.codeEdition || "22G101";
    var comps = [];

    // 确定该柱脚基础厚度 hf 与保护层 cf
    var fndThickMm = num(cfg.virtualFndThickMm, 800);
    var fndCoverMm = num(cfg.virtualFndCoverMm, 40);
    if (fnd && fnd.params) {
      fndThickMm = Math.round(num(fnd.params.thick, fndThickMm / 1000) * 1000);
      fndCoverMm = Math.round(num(fnd.params.cover, fndCoverMm / 1000) * 1000);
    }

    var K = stack.segments.length;
    for (var k = 0; k < K; k++) {
      var seg = stack.segments[k];
      var ce = seg.ce;
      var dr = ce.dr || {};
      var sec = ce.sec || memSec[seg.memberId] || { type: "rect", b: 0.5, h: 0.5 };
      var isCirc = (sec.type === "circ" || sec.type === "circle");
      var bxMm = Math.round(num(dr.geom && dr.geom.b, num(sec.b || sec.d, 0.5) * 1000));
      var hyMm = Math.round(num(dr.geom && dr.geom.h, num(sec.h || sec.d || sec.b, 0.5) * 1000));
      var cMm = Math.round(num(dr.geom && dr.geom.c, (dr.env && dr.env.cCol) || 20));
      var concGrade = normalizeConcGrade((ce.mat && ce.mat.label) || dr.mat || "C30");
      var seismicId = (dr.seismic && dr.seismic.id) || ctx.seismicId || "g2";

      // 解析柱纵筋笼 cage
      var cage = dr.cage || {};
      var nx = Math.max(2, Math.round(num(cage.nx, 3)));
      var ny = Math.max(2, Math.round(num(cage.ny, 3)));
      var nTotal = Math.max(4, Math.round(num(cage.nTotal, isCirc ? 8 : (2 * nx + 2 * ny - 4))));
      var dCor = num(cage.cornerDia || (dr.colBars && dr.colBars.corner && dr.colBars.corner.d), 20);
      var dSide = num(cage.sideDia || (dr.colBars && dr.colBars.side && dr.colBars.side.d), dCor);
      var gBar = normalizeRebarGrade(cage.grade, dCor);
      var tagBar = gradeToTag(gBar);

      var ancCor = lookupAnchorage(concGrade, gBar, dCor, seismicId, Object.assign({}, cfg, { lapRatioPct: cfg.vertLapRatioPct }));
      var spliceMethod = resolveSpliceMethod(dCor, "vert", cfg);

      var bars = [];
      var barSeq = 1;
      function pushBar(o) {
        o.barNo = barSeq++;
        var it = makeBarItem(o, cfg);
        if (it.count > 0) { bars.push(it); }
      }

      // 1. 首层基础插筋 (k === 0 && foundationScope !== "superOnly")
      var dowelOut1 = 0, dowelOut2 = 0;
      if (k === 0 && cfg.foundationScope !== "superOnly") {
        var hnc = Math.round(seg.HnMm / 3);
        var bendFoot = (fndThickMm - fndCoverMm >= ancCor.laE) ? Math.max(6 * dCor, 150) : (15 * dCor);
        var inFnd = (fndThickMm - fndCoverMm) + bendFoot;
        var nBatch1 = Math.ceil(nTotal / 2);
        var nBatch2 = nTotal - nBatch1;
        var bendDedFoot = calcBendDeductMm(90, dCor, gBar, cfg);

        if (spliceMethod === "lap") {
          dowelOut1 = hnc + ancCor.llE;
          dowelOut2 = hnc + Math.round(2.3 * ancCor.llE);
        } else {
          dowelOut1 = hnc;
          dowelOut2 = hnc + 35 * dCor;
        }
        var lDowel1 = inFnd + dowelOut1;
        var lDowel2 = inFnd + dowelOut2;

        pushBar({
          role: "col_dowel", roleLabel: "基础插筋(第1批)",
          specText: nBatch1 + tagBar + dCor,
          grade: gBar, dia: dCor, count: nBatch1,
          rawLenMm: lDowel1, bendDeductMm: bendDedFoot,
          shapeCode: "BEND_LEFT_90",
          shapeSegsMm: [{ type: "h", len: bendFoot, label: String(bendFoot) }, { type: "v_up", len: fndThickMm - fndCoverMm + dowelOut1, label: String(fndThickMm - fndCoverMm + dowelOut1) }],
          clause: codeEd + "-3 P66 柱基础插筋(50%错开)",
          formula: "基础内(" + fndThickMm + "-" + fndCoverMm + "+" + bendFoot + "=" + inFnd + ") + 伸出(" + dowelOut1 + ") = " + lDowel1 + "mm"
        });
        if (nBatch2 > 0) {
          pushBar({
            role: "col_dowel", roleLabel: "基础插筋(第2批错开)",
            specText: nBatch2 + tagBar + dCor,
            grade: gBar, dia: dCor, count: nBatch2,
            rawLenMm: lDowel2, bendDeductMm: bendDedFoot,
            shapeCode: "BEND_LEFT_90",
            clause: codeEd + "-3 P66 柱基础插筋(第2批错开)",
            formula: "基础内(" + inFnd + ") + 伸出(" + dowelOut2 + ") = " + lDowel2 + "mm"
          });
        }

        // 基础内稳固箍筋
        var stirInfo = parseStirrupExpr((dr.stirrup && (dr.stirrup.text || dr.stirrup.tag)) || "C8@100/200");
        var fndStirPerim = calcStirrupPerimeter(bxMm, hyMm, cMm, stirInfo.dia, 2, 2, dCor, cfg, seismicId, stirInfo.grade);
        var nFndStir = Math.max(2, Math.ceil(Math.max(100, fndThickMm - 100) / 500));
        pushBar({
          role: "col_fnd_stirrup", roleLabel: "基础内柱稳固箍筋",
          specText: stirInfo.tag + stirInfo.dia + "@500",
          grade: stirInfo.grade, dia: stirInfo.dia, count: nFndStir,
          rawLenMm: fndStirPerim.outerLenMm,
          shapeCode: "STIRRUP_CLOSED",
          clause: codeEd + "-3 P66 基础内柱箍筋(≤500且≥2道)",
          formula: "max(2, ⌈(" + fndThickMm + "-100)/500⌉) = " + nFndStir + "道 × " + fndStirPerim.outerLenMm + "mm"
        });
      }

      // 2. 本层柱纵筋（区分 中间层 vs 顶层中/边/角柱）
      var isTop = (k === K - 1);
      var baseOffset1 = (k === 0 && cfg.foundationScope !== "superOnly") ? (spliceMethod === "lap" ? Math.round(seg.HnMm / 3) : dowelOut1) : 0;
      var baseOffset2 = (k === 0 && cfg.foundationScope !== "superOnly") ? (spliceMethod === "lap" ? (Math.round(seg.HnMm / 3) + Math.round(1.3 * ancCor.llE)) : dowelOut2) : 0;
      var avgBaseOffset = (k === 0 && cfg.foundationScope !== "superOnly") ? Math.round(0.5 * (baseOffset1 + baseOffset2)) : 0;

      if (!isTop) {
        // 中间层（检查上层截面是否收进）
        var upSeg = stack.segments[k + 1];
        var upSec = upSeg.ce.sec || {};
        var upBx = Math.round(num(upSeg.ce.dr && upSeg.ce.dr.geom && upSeg.ce.dr.geom.b, num(upSec.b, bxMm / 1000) * 1000));
        var deltaC = Math.abs(bxMm - upBx) / 2;
        var hb = Math.max(300, seg.hBeamMaxMm || 600);
        var slopeAdd = (deltaC > 5 && deltaC / hb <= 1 / 6) ? Math.round(Math.hypot(hb, deltaC) - hb) : 0;
        var lStory = Math.max(500, seg.HstoryMm - avgBaseOffset + slopeAdd);
        var lapAdd = (spliceMethod === "lap") ? ancCor.llE : 0;
        var spPerBar = (spliceMethod === "coupler" || spliceMethod === "esw") ? 1 : 0;
        pushBar({
          role: "col_vert", roleLabel: "柱身竖向纵筋",
          specText: nTotal + tagBar + dCor,
          grade: gBar, dia: dCor, count: nTotal,
          rawLenMm: lStory,
          explicitSpliceMethod: spliceMethod,
          explicitSplicesPerBar: spPerBar,
          explicitLapAddMm: lapAdd,
          shapeCode: "STRAIGHT",
          clause: codeEd + "-1 P68 中间层柱纵筋连接",
          formula: "层高(" + seg.HstoryMm + ")" + (avgBaseOffset ? " - 插筋伸出均长(" + avgBaseOffset + ")" : "")
            + (slopeAdd ? " + 变截面斜弯(+" + slopeAdd + ")" : "")
            + (lapAdd ? " + 搭接llE(" + lapAdd + ")" : "") + " = " + (lStory + lapAdd) + "mm"
        });
      } else {
        // 顶层封顶锚固 (22G101-1 P69~P70)
        var hbTop = seg.hBeamMaxMm || 600;
        var straightTop = seg.HstoryMm - cMm - avgBaseOffset;
        var needBendInner = (hbTop - cMm) < ancCor.laE;
        var innerBend = needBendInner ? (12 * dCor) : 0;
        var innerLen = straightTop + innerBend;

        var nOuter = 0;
        if (stack.topRole === "corner") {
          nOuter = isCirc ? Math.round(nTotal / 2) : (nx + ny - 1);
        } else if (stack.topRole === "edge_x") {
          nOuter = isCirc ? Math.round(nTotal / 3) : ny;
        } else if (stack.topRole === "edge_y") {
          nOuter = isCirc ? Math.round(nTotal / 3) : nx;
        }
        nOuter = clamp(nOuter, 0, nTotal);
        var nInner = nTotal - nOuter;

        if (nOuter > 0) {
          // 边/角柱外侧纵筋：自屋面梁底起算锚固 1.5 * labE
          var outerAnchorFromBeamBot = Math.round(1.5 * ancCor.labE);
          var outerLen = (seg.HstoryMm - hbTop - avgBaseOffset) + outerAnchorFromBeamBot;
          var outerBendHoriz = Math.max(0, outerAnchorFromBeamBot - (hbTop - cMm));
          pushBar({
            role: "col_top_outer",
            roleLabel: "顶层" + (stack.topRole === "corner" ? "角柱" : "边柱") + "外侧纵筋",
            specText: nOuter + tagBar + dCor,
            grade: gBar, dia: dCor, count: nOuter,
            rawLenMm: outerLen,
            bendDeductMm: outerBendHoriz > 0 ? calcBendDeductMm(90, dCor, gBar, cfg) : 0,
            explicitSpliceMethod: (k > 0 || cfg.foundationScope !== "superOnly") ? spliceMethod : "none",
            explicitSplicesPerBar: (k > 0 || cfg.foundationScope !== "superOnly") && (spliceMethod === "coupler" || spliceMethod === "esw") ? 1 : 0,
            explicitLapAddMm: (k > 0 && spliceMethod === "lap") ? ancCor.llE : 0,
            shapeCode: "BEND_RIGHT_90",
            shapeSegsMm: [
              { type: "v_up", len: seg.HstoryMm - cMm - avgBaseOffset, label: String(seg.HstoryMm - cMm - avgBaseOffset) },
              { type: "h", len: outerBendHoriz, label: "弯入梁" + outerBendHoriz }
            ],
            clause: codeEd + "-1 P69 顶层边角柱外侧纵筋(自梁底1.5labE=" + outerAnchorFromBeamBot + "mm)",
            formula: "净高(" + (seg.HstoryMm - hbTop) + ")" + (avgBaseOffset ? "-" + avgBaseOffset : "") + " + 1.5labE(1.5×" + ancCor.labE + "=" + outerAnchorFromBeamBot + ") = " + outerLen + "mm"
          });
        }

        if (nInner > 0) {
          pushBar({
            role: "col_top_inner",
            roleLabel: (nOuter > 0 ? "顶层内侧纵筋" : "顶层中柱纵筋"),
            specText: nInner + tagBar + dCor,
            grade: gBar, dia: dCor, count: nInner,
            rawLenMm: innerLen,
            bendDeductMm: innerBend > 0 ? calcBendDeductMm(90, dCor, gBar, cfg) : 0,
            explicitSpliceMethod: (k > 0 || cfg.foundationScope !== "superOnly") ? spliceMethod : "none",
            explicitSplicesPerBar: (k > 0 || cfg.foundationScope !== "superOnly") && (spliceMethod === "coupler" || spliceMethod === "esw") ? 1 : 0,
            explicitLapAddMm: (k > 0 && spliceMethod === "lap") ? ancCor.llE : 0,
            shapeCode: innerBend > 0 ? "BEND_RIGHT_90" : "STRAIGHT",
            clause: codeEd + "-1 P70 顶层中柱/内侧纵筋" + (innerBend > 0 ? "(柱顶弯折12d=" + innerBend + "mm)" : "(直锚至柱顶)"),
            formula: "层高(" + seg.HstoryMm + ")-保护层(" + cMm + ")" + (avgBaseOffset ? "-" + avgBaseOffset : "") + (innerBend > 0 ? "+12×" + dCor + "(" + innerBend + ")" : "") + " = " + innerLen + "mm"
          });
        }
      }

      // 3. 柱分段箍筋（底部加密 + 中间非加密 + 顶部加密 + 节点核心区）
      var stir = parseStirrupExpr((dr.stirrup && (dr.stirrup.text || dr.stirrup.tag)) || "C8@100/200");
      var legsX = Math.max(2, num(dr.stirrup && dr.stirrup.legs, nx >= 4 ? 4 : 2));
      var hcMax = Math.max(bxMm, hyMm);
      var lEncBot = (k === 0) ? Math.max(Math.round(seg.HnMm / 3), hcMax, 500) : Math.max(hcMax, Math.round(seg.HnMm / 6), 500);
      var lEncTop = Math.max(hcMax, Math.round(seg.HnMm / 6), 500) + seg.hBeamMaxMm;
      var isShortCol = (seg.HnMm / Math.max(100, hcMax)) <= 4.0;
      var s0 = (cfg.startOffsetMm === "half_s") ? (stir.sEnc / 2) : num(cfg.startOffsetMm, 50);

      var nColStir = 0;
      var stirFormula = "";
      if (isShortCol || !stir.hasEnc || (lEncBot + lEncTop >= seg.HstoryMm - 2 * s0)) {
        nColStir = calcCountBySpacing(seg.HstoryMm, stir.sEnc, cfg.startOffsetMm, cfg);
        stirFormula = (isShortCol ? "短柱全高加密" : "加密区覆盖全高") + "@" + stir.sEnc + ": " + nColStir + "道";
      } else {
        var nBot = Math.ceil((lEncBot - s0) / stir.sEnc - 1e-9) + 1;
        var nTop = Math.ceil((lEncTop - s0) / stir.sEnc - 1e-9) + 1;
        var lMid = seg.HstoryMm - lEncBot - lEncTop;
        var nMid = Math.max(0, Math.ceil(lMid / stir.sMid - 1e-9) - 1);
        nColStir = nBot + nTop + nMid;
        stirFormula = "底加密(" + lEncBot + "→" + nBot + ") + 顶及核心区(" + lEncTop + "→" + nTop + ") + 中非加密(" + lMid + "→" + nMid + ") = " + nColStir + "道";
      }

      if (isCirc) {
        var hookC = calcHook135AddMm(stir.dia, stir.grade, seismicId, cfg);
        var lCirc = Math.round(Math.PI * Math.max(50, bxMm - 2 * cMm) + 2 * hookC);
        pushBar({
          role: "col_stirrup_outer", roleLabel: "圆形柱箍筋",
          specText: stir.raw, grade: stir.grade, dia: stir.dia, count: nColStir,
          rawLenMm: lCirc, shapeCode: "STIRRUP_CIRC",
          clause: codeEd + "-1 P71 圆形柱箍筋",
          formula: "π×(" + bxMm + "-2×" + cMm + ")+2×" + hookC.toFixed(1) + "=" + lCirc + "mm；" + stirFormula
        });
      } else {
        var cPerim = calcStirrupPerimeter(bxMm, hyMm, cMm, stir.dia, legsX, nx, dCor, cfg, seismicId, stir.grade);
        pushBar({
          role: "col_stirrup_outer", roleLabel: "柱外包封闭大箍",
          specText: stir.raw, grade: stir.grade, dia: stir.dia, count: nColStir,
          rawLenMm: cPerim.outerLenMm, shapeCode: "STIRRUP_CLOSED",
          shapeSegsMm: [{ type: "rect", w: cPerim.B0, h: cPerim.H0, label: cPerim.B0 + "×" + cPerim.H0 }],
          clause: codeEd + "-1 P71 柱加密区及核心区箍筋",
          formula: "单长" + cPerim.outerLenMm + "mm；" + stirFormula
        });
        cPerim.innerItems.forEach(function (inn) {
          pushBar({
            role: "col_stirrup_inner", roleLabel: "柱" + inn.roleLabel,
            specText: stir.tag + stir.dia, grade: stir.grade, dia: stir.dia,
            count: nColStir * inn.countPerSec, rawLenMm: inn.lenMm, shapeCode: inn.shapeCode,
            clause: codeEd + "-1 P71 柱复合内箍",
            formula: "内箍单长" + inn.lenMm + "mm × " + (nColStir * inn.countPerSec) + "个"
          });
        });
      }

      var concNet = sectionAreaM2(sec) * (seg.HstoryMm / 1000);
      var fwPerim = isCirc ? (Math.PI * bxMm / 1000) : (2 * (bxMm + hyMm) / 1000);
      var fwM2 = fwPerim * (seg.HnMm / 1000);

      var rebarTotalKg = 0, couplersTotal = 0, weldsTotal = 0;
      bars.forEach(function (b) { rebarTotalKg += b.weightKg; couplersTotal += b.couplers; weldsTotal += b.welds; });

      var subType = stack.topRole === "corner" ? "JZ" : (stack.topRole.indexOf("edge") === 0 ? "BZ" : "KZ");
      var codeStr = "KZ" + seg.memberId;
      comps.push({
        compId: "COL:" + seg.story.label + ":" + codeStr,
        category: "col",
        subType: isTop ? subType : "KZ",
        topRole: stack.topRole,
        code: codeStr,
        dimText: isCirc ? ("D=" + bxMm) : (bxMm + "×" + hyMm),
        storyNo: seg.story.storyNo,
        storyLabel: seg.story.label,
        concGrade: concGrade,
        seismicId: seismicId,
        memberIds: [seg.memberId],
        areaIds: [],
        concNetVolM3: Number(concNet.toFixed(3)),
        concRawVolM3: Number(concNet.toFixed(3)),
        formworkM2: Number(fwM2.toFixed(2)),
        rebarTotalKg: Number(rebarTotalKg.toFixed(3)),
        couplersTotal: couplersTotal,
        weldsTotal: weldsTotal,
        pingfaSummary: codeStr + " " + (isCirc ? ("D" + bxMm) : (bxMm + "×" + hyMm)) + " " + nTotal + tagBar + dCor + " " + stir.raw + (isTop ? (" [" + (stack.topRole === "corner" ? "顶层角柱" : (stack.topRole === "interior" ? "顶层中柱" : "顶层边柱")) + "]") : ""),
        bars: bars
      });
    }
    return comps;
  }

  /* =========================================================================
   * 8. 拆分器 C：剪力墙 (ShearWallSplitter，暗柱端点空间哈希全局去重)
   * ========================================================================= */

  function splitShearWalls(ctx, topo, cfg) {
    var model = ctx.model || { areas: [] };
    var areaSec = ctx.areaSec || {};
    var areaMat = ctx.areaMat || {};
    var designRes = ctx.designRes || { areas: {} };
    var codeEd = cfg.codeEdition || "22G101";
    var comps = [];
    var edgeZoneSeen = {}; // key: storyNo:round(x*10),round(y*10) 全局去重

    (model.areas || []).forEach(function (a) {
      var dr = (designRes.areas && designRes.areas[a.id]) || null;
      var isWall = (dr && dr.kind === "wall") || a.etype === "wall";
      if (!isWall) { return; }

      var matLb = (areaMat[a.id] && areaMat[a.id].label) || (dr && dr.mat) || "C30";
      if (isSteelLabel(matLb)) { return; }
      var concGrade = normalizeConcGrade(matLb);
      var seismicId = (dr && dr.seismic && dr.seismic.id) || ctx.seismicId || "g2";

      var pts = (a.nodes || []).map(function (nid) { return topo.nodesMap[nid] ? topo.nodesMap[nid].pt : null; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var minZ = Infinity, maxZ = -Infinity;
      pts.forEach(function (p) { if (p.z < minZ) { minZ = p.z; } if (p.z > maxZ) { maxZ = p.z; } });
      var HwMm = Math.round(num(dr && dr.Hw, maxZ - minZ) * 1000) || 3000;
      var botPts = pts.filter(function (p) { return Math.abs(p.z - minZ) < 0.15; });
      if (botPts.length < 2) { botPts = [pts[0], pts[1]]; }
      var p1 = botPts[0], p2 = botPts[botPts.length - 1];
      var hwMm = Math.round(num(dr && dr.hw, Math.hypot(p2.x - p1.x, p2.y - p1.y)) * 1000) || 2000;
      var bwMm = Math.round(num((areaSec[a.id] && areaSec[a.id].t) || (dr && dr.t), 0.2) * 1000);
      var cMm = 15;
      var story = topo.findStoryByZ(maxZ);
      var isFirstStory = (story.storyNo === 1);
      var isTopStory = (story.storyNo === topo.stories[topo.stories.length - 1].storyNo);

      var bars = [];
      var barSeq = 1;
      function pushBar(o) {
        o.barNo = barSeq++;
        var it = makeBarItem(o, cfg);
        if (it.count > 0) { bars.push(it); }
      }

      // 1. 两端边缘构件 YBZ / GBZ (端点哈希去重)
      var lcMm = Math.round(num(dr && dr.lc, Math.max(400, Math.min(hwMm * 0.2, 600))));
      var isYbz = !!(dr && dr.isConstrainedEdge);
      var edgeLabel = isYbz ? "YBZ" : "GBZ";
      var edgeCountAdded = 0;
      [p1, p2].forEach(function (ep, eIdx) {
        var hash = story.storyNo + ":" + Math.round(ep.x * 10) + "," + Math.round(ep.y * 10);
        if (edgeZoneSeen[hash]) { return; }
        edgeZoneSeen[hash] = true;
        edgeCountAdded++;

        // 优先从 designRes.edgeMembers 读取精准合并后的边缘构件几何与实配钢筋（对齐施工图）
        var matchedEdge = null;
        if (designRes && Array.isArray(designRes.edgeMembers)) {
          for (var emi = 0; emi < designRes.edgeMembers.length; emi++) {
            var emCand = designRes.edgeMembers[emi];
            if (emCand && emCand.storyNo === story.storyNo && Math.hypot(emCand.x - ep.x, emCand.y - ep.y) <= 0.15) {
              matchedEdge = emCand; break;
            }
          }
        }
        var edgeTxt = (matchedEdge && matchedEdge.barSpec) || (dr && (dr.edgeText || (dr.planInfo && dr.planInfo.edgeBarText))) || "6C16";
        var effEdgeLabel = (matchedEdge && matchedEdge.code) || edgeLabel;
        var effLcMm = (matchedEdge && matchedEdge.lShadowMm) || lcMm;
        var em = String(edgeTxt).match(/(\d+)\s*([ΦφCcAaBbDd])\s*(\d+)/);
        var nEdge = em ? Number(em[1]) : 6;
        var tgEdge = em ? em[2].toUpperCase() : "C";
        var dEdge = em ? Number(em[3]) : 16;
        var gEdge = normalizeRebarGrade(tgEdge, dEdge);
        var ancE = lookupAnchorage(concGrade, gEdge, dEdge, seismicId, Object.assign({}, cfg, { lapRatioPct: cfg.vertLapRatioPct }));
        var spMethod = resolveSpliceMethod(dEdge, "vert", cfg);

        var lEdge = isTopStory ? (HwMm - 20 + 12 * dEdge) : HwMm;
        pushBar({
          role: "wall_edge_vert",
          roleLabel: effEdgeLabel + "边缘构件纵筋#" + (eIdx + 1),
          specText: nEdge + tgEdge + dEdge,
          grade: gEdge, dia: dEdge, count: nEdge,
          rawLenMm: lEdge,
          explicitSpliceMethod: isTopStory ? "none" : spMethod,
          explicitSplicesPerBar: (!isTopStory && (spMethod === "coupler" || spMethod === "esw")) ? 1 : 0,
          explicitLapAddMm: (!isTopStory && spMethod === "lap") ? ancE.llE : 0,
          shapeCode: isTopStory ? "BEND_RIGHT_90" : "STRAIGHT",
          clause: codeEd + "-1 P74 剪力墙" + effEdgeLabel + "纵筋(端点去重)",
          formula: isTopStory ? ("层高(" + HwMm + ")-20+12×" + dEdge + "=" + lEdge + "mm") : ("层高(" + HwMm + ")mm")
        });

        // 边缘构件箍筋
        var sEdgeStir = matchedEdge ? matchedEdge.hoopGap : (isYbz ? 100 : 150);
        var dEdgeStir = matchedEdge ? matchedEdge.hoopDia : 8;
        var ePerim = calcStirrupPerimeter(bwMm, effLcMm, cMm, dEdgeStir, 2, 2, dEdge, cfg, seismicId, "HRB400");
        var nEdgeStir = calcCountBySpacing(HwMm, sEdgeStir, cfg.startOffsetMm, cfg);
        pushBar({
          role: "wall_edge_stirrup",
          roleLabel: edgeLabel + "边缘构件箍筋#" + (eIdx + 1),
          specText: "C" + dEdgeStir + "@" + sEdgeStir,
          grade: "HRB400", dia: dEdgeStir, count: nEdgeStir,
          rawLenMm: ePerim.outerLenMm, shapeCode: "STIRRUP_CLOSED",
          clause: codeEd + "-1 P74 " + edgeLabel + "箍筋",
          formula: "截面" + bwMm + "×" + lcMm + "，单长" + ePerim.outerLenMm + "mm × " + nEdgeStir + "道"
        });
      });

      // 2. 墙身净区竖向分布筋 (扣除两端暗柱 lc)
      var vSpec = parseSpacingSpec(dr && dr.vertSpec ? dr.vertSpec : "C10@200");
      var LwebMm = Math.max(0, hwMm - 2 * lcMm);
      var ancV = lookupAnchorage(concGrade, vSpec.grade, vSpec.dia, seismicId, cfg);
      if (LwebMm > 100) {
        var s0 = (cfg.startOffsetMm === "half_s") ? (vSpec.spacing / 2) : num(cfg.startOffsetMm, 50);
        var nV1 = Math.floor(Math.max(0, LwebMm - 2 * s0) / vSpec.spacing) + 1;
        var nV = nV1 * 2;
        var vMethod = resolveSpliceMethod(vSpec.dia, "vert", cfg);
        var lVert = isTopStory ? (HwMm - 15 + 12 * vSpec.dia) : (vMethod === "lap" ? (HwMm + Math.round(1.2 * ancV.laE)) : HwMm);
        pushBar({
          role: "wall_web_vert", roleLabel: "墙身净区竖向分布筋",
          specText: "(2)" + vSpec.tag + vSpec.dia + "@" + vSpec.spacing,
          grade: vSpec.grade, dia: vSpec.dia, count: nV,
          rawLenMm: lVert,
          explicitSpliceMethod: isTopStory ? "none" : vMethod,
          explicitSplicesPerBar: (!isTopStory && (vMethod === "coupler" || vMethod === "esw")) ? 1 : 0,
          shapeCode: isTopStory ? "BEND_RIGHT_90" : "STRAIGHT",
          clause: codeEd + "-1 P78 剪力墙竖向分布筋(扣暗柱防重叠)",
          formula: "净宽(" + hwMm + "-2×" + lcMm + "=" + LwebMm + ")→2×" + nV1 + "=" + nV + "根；单长" + lVert + "mm"
        });

        if (isFirstStory && cfg.foundationScope !== "superOnly") {
          var hf = num(cfg.virtualFndThickMm, 800), cf = num(cfg.virtualFndCoverMm, 40);
          var lDowelW = (hf - cf) + Math.max(6 * vSpec.dia, 150) + Math.round(1.2 * ancV.laE);
          pushBar({
            role: "wall_dowel", roleLabel: "墙身竖向基础插筋",
            specText: "(2)" + vSpec.tag + vSpec.dia + "@" + vSpec.spacing,
            grade: vSpec.grade, dia: vSpec.dia, count: nV,
            rawLenMm: lDowelW, shapeCode: "BEND_LEFT_90",
            clause: codeEd + "-3 P68 剪力墙基础插筋",
            formula: "基础内(" + (hf - cf) + "+" + Math.max(6 * vSpec.dia, 150) + ") + 1.2laE(" + Math.round(1.2 * ancV.laE) + ") = " + lDowelW + "mm"
          });
        }
      }

      // 3. 墙身水平分布筋 (全墙长贯通)
      var hSpec = parseSpacingSpec(dr && dr.horizSpec ? dr.horizSpec : "C10@200");
      var ancH = lookupAnchorage(concGrade, hSpec.grade, hSpec.dia, seismicId, cfg);
      var nH1 = calcCountBySpacing(HwMm, hSpec.spacing, cfg.startOffsetMm, cfg);
      var nH = nH1 * 2;
      var lHoriz = hwMm - 2 * cMm + 2 * 10 * hSpec.dia;
      pushBar({
        role: "wall_horiz", roleLabel: "墙身水平分布筋",
        specText: "(2)" + hSpec.tag + hSpec.dia + "@" + hSpec.spacing,
        grade: hSpec.grade, dia: hSpec.dia, count: nH,
        rawLenMm: lHoriz, applyStockSplice: true, dir: "horiz", llE: ancH.llE,
        shapeCode: "BEND_BOTH_90",
        clause: codeEd + "-1 P75 剪力墙水平分布筋(端部弯折10d)",
        formula: "墙长(" + hwMm + ")-2×" + cMm + "+2×10×" + hSpec.dia + "=" + lHoriz + "mm；双排" + nH + "根"
      });

      // 4. 墙身拉筋 (梅花布置 vs 矩形布置)
      var sTie = num(cfg.wallTieSpacingMm, 600);
      var dWT = 6;
      var hookWT = calcHook135AddMm(dWT, "HPB300", seismicId, cfg);
      var lWT = Math.round((bwMm - 2 * cMm) + 2 * hookWT);
      var nRect = (Math.floor(Math.max(0, LwebMm) / sTie) + 1) * (Math.floor(Math.max(0, HwMm - 200) / sTie) + 1);
      var nWT = (cfg.wallTieLayout === "rect") ? nRect : (2 * nRect);
      pushBar({
        role: "wall_tie", roleLabel: "墙身拉筋(" + (cfg.wallTieLayout === "rect" ? "矩形" : "梅花") + ")",
        specText: "A" + dWT + "@" + sTie + "×" + sTie,
        grade: "HPB300", dia: dWT, count: nWT,
        rawLenMm: lWT, shapeCode: "TIE_135",
        clause: codeEd + "-1 P75 剪力墙拉筋",
        formula: "单长" + lWT + "mm；" + (cfg.wallTieLayout === "rect" ? "矩形" : "梅花2×") + nRect + "=" + nWT + "根"
      });

      // 5. 洞口扣减与洞边补强筋
      var openAreaM2 = 0;
      var openings = (dr && dr.openings) || (a.openings) || [];
      openings.forEach(function (op, opi) {
        var wo = Math.round(num(op.w, 0) * 1000);
        var ho = Math.round(num(op.h, 0) * 1000);
        if (wo <= 0 || ho <= 0) { return; }
        openAreaM2 += (wo / 1000) * (ho / 1000);
        if (wo > 300 || ho > 300) {
          var ancOp = lookupAnchorage(concGrade, "HRB400", 16, seismicId, cfg);
          pushBar({
            role: "wall_opening_reinf", roleLabel: "洞口#" + (opi + 1) + "上下补强筋",
            specText: "4C16", grade: "HRB400", dia: 16, count: 4,
            rawLenMm: wo + 2 * ancOp.laE, shapeCode: "STRAIGHT",
            clause: codeEd + "-1 P117 洞口补强纵筋",
            formula: "洞宽(" + wo + ")+2×laE(" + ancOp.laE + ")=" + (wo + 2 * ancOp.laE) + "mm"
          });
          pushBar({
            role: "wall_opening_reinf", roleLabel: "洞口#" + (opi + 1) + "左右补强筋",
            specText: "4C16", grade: "HRB400", dia: 16, count: 4,
            rawLenMm: ho + 2 * ancOp.laE, shapeCode: "STRAIGHT",
            clause: codeEd + "-1 P117 洞口补强纵筋",
            formula: "洞高(" + ho + ")+2×laE(" + ancOp.laE + ")=" + (ho + 2 * ancOp.laE) + "mm"
          });
        }
      });

      var grossArea = (hwMm / 1000) * (HwMm / 1000);
      var netArea = Math.max(0.05, grossArea - openAreaM2);
      var concNet = netArea * (bwMm / 1000);
      var fwM2 = netArea * 2;
      var rebarTotalKg = 0, couplersTotal = 0, weldsTotal = 0;
      bars.forEach(function (b) { rebarTotalKg += b.weightKg; couplersTotal += b.couplers; weldsTotal += b.welds; });

      var codeStr = "Q" + a.id;
      comps.push({
        compId: "WALL:" + story.label + ":" + codeStr,
        category: "wall",
        subType: "Q",
        code: codeStr,
        dimText: "t=" + bwMm + " L=" + hwMm,
        storyNo: story.storyNo,
        storyLabel: story.label,
        concGrade: concGrade,
        seismicId: seismicId,
        memberIds: [],
        areaIds: [a.id],
        concNetVolM3: Number(concNet.toFixed(3)),
        concRawVolM3: Number((grossArea * (bwMm / 1000)).toFixed(3)),
        formworkM2: Number(fwM2.toFixed(2)),
        rebarTotalKg: Number(rebarTotalKg.toFixed(3)),
        couplersTotal: couplersTotal,
        weldsTotal: weldsTotal,
        pingfaSummary: codeStr + " 厚" + bwMm + " 长" + hwMm + " 高" + HwMm + " · 竖" + vSpec.tag + vSpec.dia + "@" + vSpec.spacing + " 水" + hSpec.tag + hSpec.dia + "@" + hSpec.spacing + (edgeCountAdded ? (" +" + edgeCountAdded + "×" + edgeLabel) : ""),
        bars: bars
      });
    });

    return comps;
  }

  /* =========================================================================
   * 9. 拆分器 D：楼板与公共支座负筋合并去重 (SlabSplitter)
   * ========================================================================= */

  function collectSlabsByStory(ctx, topo) {
    var slabsByStory = {};
    var model = ctx.model || { areas: [] };
    var areaSec = ctx.areaSec || {};
    var areaMat = ctx.areaMat || {};
    var designRes = ctx.designRes || { areas: {} };
    var yjk = ctx.yjkProject || null;

    function addSlab(storyNo, slabObj) {
      (slabsByStory[storyNo] = slabsByStory[storyNo] || []).push(slabObj);
    }

    // 1. 优先消费显式传入的 ctx.slabs（便于单元测试与独立调用）
    if (Array.isArray(ctx.slabs) && ctx.slabs.length) {
      ctx.slabs.forEach(function (sl, idx) {
        var stNo = num(sl.storyNo, 1);
        addSlab(stNo, {
          id: sl.id || ("SL" + (idx + 1)),
          storyNo: stNo,
          storyLabel: sl.storyLabel || (stNo + "F"),
          pts: sl.pts || [
            { x: 0, y: 0 }, { x: num(sl.lx, 4.8), y: 0 },
            { x: num(sl.lx, 4.8), y: num(sl.ly, 5.4) }, { x: 0, y: num(sl.ly, 5.4) }
          ],
          tMm: Math.round(num(sl.tMm, num(sl.t, 0.12) * 1000)),
          cMm: Math.round(num(sl.cMm, 15)),
          concGrade: normalizeConcGrade(sl.concGrade || sl.mat || "C30"),
          bSupMm: num(sl.bSupMm, 300),
          specX: parseSpacingSpec(sl.specX || "C8@200"),
          specY: parseSpacingSpec(sl.specY || "C8@200"),
          specTopL: parseSpacingSpec(sl.specTopL || sl.specX || "C8@150"),
          specTopR: parseSpacingSpec(sl.specTopR || sl.specX || "C8@150"),
          specTopB: parseSpacingSpec(sl.specTopB || sl.specY || "C8@150"),
          specTopT: parseSpacingSpec(sl.specTopT || sl.specY || "C8@150"),
          areaId: sl.areaId || null
        });
      });
      return slabsByStory;
    }

    // 2. 若存在 YJK 工程，遍历每层非洞口楼板
    if (yjk && Array.isArray(yjk.storyAssembly) && Array.isArray(yjk.stdFloors)) {
      var stdMap = {};
      yjk.stdFloors.forEach(function (sf) { stdMap[sf.id] = sf; });
      yjk.storyAssembly.forEach(function (sa, sIdx) {
        var sf = stdMap[sa.stdFloorId];
        if (!sf || !Array.isArray(sf.slabs)) { return; }
        var stNo = sIdx + 1;
        var stLabel = sa.name || (stNo + "F");
        var nodesById = {};
        (sf.nodes || []).forEach(function (n) { nodesById[n.id] = n; });
        sf.slabs.forEach(function (sl, slIdx) {
          if (sl.isOpening || sl.t <= 0) { return; }
          var pts = (sl.nodeIds || sl.nodes || []).map(function (nid) {
            var pn = typeof nid === "object" ? nid : nodesById[nid];
            return pn ? { x: num(pn.x, 0), y: num(pn.y, 0) } : null;
          }).filter(Boolean);
          if (pts.length < 3) { return; }
          var bb = polyBBox(pts);
          var tMm = Math.round(num(sl.t, 0.12) * 1000);
          var concG = normalizeConcGrade(sl.mat || sf.conc || "C30");
          var specBotX = "C8@200", specBotY = "C8@200", specTop = "C8@150";
          if (typeof globalThis !== "undefined" && globalThis.FrameDesign && typeof globalThis.FrameDesign.designClassicSlab === "function") {
            try {
              var sd = globalThis.FrameDesign.designClassicSlab({
                lx: bb.lx, ly: bb.ly, h: tMm / 1000,
                g: num(sl.dead, 1.5), q: num(sl.live, 2.0),
                conc: concG
              });
              if (sd && sd.specX) { specBotX = sd.specX; }
              if (sd && sd.specY) { specBotY = sd.specY; }
              if (sd && sd.specTopL) { specTop = sd.specTopL; }
            } catch (_e) { /* fallback */ }
          }
          addSlab(stNo, {
            id: "LB" + stNo + "_" + (slIdx + 1),
            storyNo: stNo,
            storyLabel: stLabel,
            pts: pts,
            tMm: tMm,
            cMm: 15,
            concGrade: concG,
            bSupMm: 300,
            specX: parseSpacingSpec(specBotX),
            specY: parseSpacingSpec(specBotY),
            specTopL: parseSpacingSpec(specTop),
            specTopR: parseSpacingSpec(specTop),
            specTopB: parseSpacingSpec(specTop),
            specTopT: parseSpacingSpec(specTop),
            areaId: null
          });
        });
      });
    }

    // 3. 自由壳板 (model.areas 中水平板单元)
    if (Object.keys(slabsByStory).length === 0) {
      (model.areas || []).forEach(function (a) {
        var dr = (designRes.areas && designRes.areas[a.id]) || null;
        var isSlab = (dr && dr.kind === "slab") || a.etype === "slab";
        if (!isSlab) { return; }
        var pts3 = (a.nodes || []).map(function (nid) { return topo.nodesMap[nid] ? topo.nodesMap[nid].pt : null; }).filter(Boolean);
        if (pts3.length < 3) { return; }
        var zAvg = pts3.reduce(function (s, p) { return s + p.z; }, 0) / pts3.length;
        var st = topo.findStoryByZ(zAvg);
        var pts2 = pts3.map(function (p) { return { x: p.x, y: p.y }; });
        addSlab(st.storyNo, {
          id: "LB" + a.id,
          storyNo: st.storyNo,
          storyLabel: st.label,
          pts: pts2,
          tMm: Math.round(num((areaSec[a.id] && areaSec[a.id].t) || (dr && dr.t), 0.12) * 1000),
          cMm: Math.round(num(dr && dr.env && dr.env.cSlab, 15)),
          concGrade: normalizeConcGrade((areaMat[a.id] && areaMat[a.id].label) || (dr && dr.mat) || "C30"),
          bSupMm: 300,
          specX: parseSpacingSpec(dr && dr.specX ? dr.specX : "C8@200"),
          specY: parseSpacingSpec(dr && dr.specY ? dr.specY : "C8@200"),
          specTopL: parseSpacingSpec(dr && dr.specTopL ? dr.specTopL : "C8@150"),
          specTopR: parseSpacingSpec(dr && dr.specTopR ? dr.specTopR : "C8@150"),
          specTopB: parseSpacingSpec(dr && dr.specTopB ? dr.specTopB : "C8@150"),
          specTopT: parseSpacingSpec(dr && dr.specTopT ? dr.specTopT : "C8@150"),
          areaId: a.id
        });
      });
    }

    return slabsByStory;
  }

  function splitSlabs(ctx, topo, cfg) {
    var slabsByStory = collectSlabsByStory(ctx, topo);
    var codeEd = cfg.codeEdition || "22G101";
    var seismicId = ctx.seismicId || "g2";
    var comps = [];

    Object.keys(slabsByStory).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (stKey) {
      var slabs = slabsByStory[stKey];
      var storyNo = Number(stKey);
      var storyLabel = (slabs[0] && slabs[0].storyLabel) || (storyNo + "F");

      // 1. 逐块板计算板底筋、混凝土与马凳筋
      var supportEdges = [];
      slabs.forEach(function (sl) {
        var bb = polyBBox(sl.pts);
        var lxMm = Math.round(bb.lx * 1000);
        var lyMm = Math.round(bb.ly * 1000);
        var bSup = num(sl.bSupMm, 300);
        var lnx = Math.max(200, lxMm - bSup);
        var lny = Math.max(200, lyMm - bSup);
        var areaM2 = polyAreaM2(sl.pts);
        var bars = [];
        var barSeq = 1;
        function pushBar(o) {
          o.barNo = barSeq++;
          var it = makeBarItem(o, cfg);
          if (it.count > 0) { bars.push(it); }
        }

        // X 向底筋
        var sx = sl.specX;
        var ancX = Math.max(5 * sx.dia, Math.round(bSup / 2));
        var lenBotX = lnx + 2 * ancX;
        var nBotX = calcCountBySpacing(lny, sx.spacing, cfg.startOffsetMm, cfg);
        pushBar({
          role: "slab_bot_x", roleLabel: "板底X向受力筋",
          specText: sx.tag + sx.dia + "@" + sx.spacing,
          grade: sx.grade, dia: sx.dia, count: nBotX,
          rawLenMm: lenBotX, shapeCode: "STRAIGHT",
          clause: codeEd + "-1 P103 板底筋伸入支座max(5d,b/2)",
          formula: "净跨(" + lnx + ")+2×max(5×" + sx.dia + "," + (bSup / 2) + ")=" + lenBotX + "mm；根数" + nBotX
        });

        // Y 向底筋
        var sy = sl.specY;
        var ancY = Math.max(5 * sy.dia, Math.round(bSup / 2));
        var lenBotY = lny + 2 * ancY;
        var nBotY = calcCountBySpacing(lnx, sy.spacing, cfg.startOffsetMm, cfg);
        pushBar({
          role: "slab_bot_y", roleLabel: "板底Y向受力筋",
          specText: sy.tag + sy.dia + "@" + sy.spacing,
          grade: sy.grade, dia: sy.dia, count: nBotY,
          rawLenMm: lenBotY, shapeCode: "STRAIGHT",
          clause: codeEd + "-1 P103 板底筋伸入支座max(5d,b/2)",
          formula: "净跨(" + lny + ")+2×max(5×" + sy.dia + "," + (bSup / 2) + ")=" + lenBotY + "mm；根数" + nBotY
        });

        // 板马凳措施筋
        if (cfg.includeMeasureBars) {
          var dCh = (sl.tMm <= 140) ? 8 : 10;
          var sChM = num(cfg.slabChairSpacingMm, 1000) / 1000;
          var Hm = Math.max(40, sl.tMm - 2 * sl.cMm - 2 * Math.max(sx.dia, sy.dia));
          var lChair = 200 + 2 * Hm + 200;
          var nChair = Math.max(1, Math.ceil(areaM2 / (sChM * sChM)));
          pushBar({
            role: "slab_chair", roleLabel: "楼板措施马凳筋",
            specText: "C" + dCh + "@" + Math.round(sChM * 1000),
            grade: "HRB400", dia: dCh, count: nChair,
            rawLenMm: lChair, shapeCode: "CHAIR", isMeasure: true,
            clause: "施工措施筋 Ⅰ型几字马凳",
            formula: "L=200+2×" + Hm + "+2×100=" + lChair + "mm；面积" + areaM2.toFixed(1) + "m²→" + nChair + "个"
          });
        }

        // 记录 4 条边用于公共支座负筋合并去重
        var shortSpanMm = Math.min(lxMm, lyMm);
        var shortNetMm = Math.min(lnx, lny);
        supportEdges.push(
          { side: "L", dir: "x", coord: Math.round(bb.minX * 1000), segA: Math.round(bb.minY * 1000), segB: Math.round(bb.maxY * 1000), inward: 1, l0: shortSpanMm, ln0: shortNetMm, spec: sl.specTopL, tMm: sl.tMm, cMm: sl.cMm, bSup: bSup, concGrade: sl.concGrade },
          { side: "R", dir: "x", coord: Math.round(bb.maxX * 1000), segA: Math.round(bb.minY * 1000), segB: Math.round(bb.maxY * 1000), inward: -1, l0: shortSpanMm, ln0: shortNetMm, spec: sl.specTopR, tMm: sl.tMm, cMm: sl.cMm, bSup: bSup, concGrade: sl.concGrade },
          { side: "B", dir: "y", coord: Math.round(bb.minY * 1000), segA: Math.round(bb.minX * 1000), segB: Math.round(bb.maxX * 1000), inward: 1, l0: shortSpanMm, ln0: shortNetMm, spec: sl.specTopB, tMm: sl.tMm, cMm: sl.cMm, bSup: bSup, concGrade: sl.concGrade },
          { side: "T", dir: "y", coord: Math.round(bb.maxY * 1000), segA: Math.round(bb.minX * 1000), segB: Math.round(bb.maxX * 1000), inward: -1, l0: shortSpanMm, ln0: shortNetMm, spec: sl.specTopT, tMm: sl.tMm, cMm: sl.cMm, bSup: bSup, concGrade: sl.concGrade }
        );

        var concNet = areaM2 * (sl.tMm / 1000);
        var rebarKg = bars.reduce(function (s, b) { return s + b.weightKg; }, 0);
        comps.push({
          compId: "SLAB:" + storyLabel + ":" + sl.id,
          category: "slab",
          subType: "LB",
          code: sl.id,
          dimText: "h=" + sl.tMm + " (" + bb.lx.toFixed(1) + "×" + bb.ly.toFixed(1) + "m)",
          storyNo: storyNo,
          storyLabel: storyLabel,
          concGrade: sl.concGrade,
          seismicId: seismicId,
          memberIds: [],
          areaIds: sl.areaId != null ? [sl.areaId] : [],
          concNetVolM3: Number(concNet.toFixed(3)),
          concRawVolM3: Number(concNet.toFixed(3)),
          formworkM2: Number(areaM2.toFixed(2)),
          rebarTotalKg: Number(rebarKg.toFixed(3)),
          couplersTotal: 0,
          weldsTotal: 0,
          pingfaSummary: sl.id + " h=" + sl.tMm + " 底筋 X:" + sx.tag + sx.dia + "@" + sx.spacing + " Y:" + sy.tag + sy.dia + "@" + sy.spacing,
          bars: bars
        });
      });

      // 2. 本层板顶支座负筋合并去重 + 分布筋 (归入本层「板顶支座负筋」专项汇总构件)
      var mergedMap = {};
      var mergedList = [];
      supportEdges.forEach(function (e) {
        // 按支座轴线坐标(100mm容差) + 线段中点归并公共支座
        var mid = Math.round(0.5 * (e.segA + e.segB) / 100);
        var key = e.dir + ":" + Math.round(e.coord / 100) + ":" + mid;
        var cur = mergedMap[key];
        if (!cur) {
          cur = {
            key: key, dir: e.dir, coord: e.coord,
            segA: e.segA, segB: e.segB,
            posL0: e.inward > 0 ? e.l0 : 0,
            negL0: e.inward < 0 ? e.l0 : 0,
            posLn0: e.inward > 0 ? e.ln0 : 0,
            negLn0: e.inward < 0 ? e.ln0 : 0,
            spec: e.spec, tMm: e.tMm, cMm: e.cMm, bSup: e.bSup, concGrade: e.concGrade
          };
          mergedMap[key] = cur;
          mergedList.push(cur);
        } else {
          cur.segA = Math.min(cur.segA, e.segA);
          cur.segB = Math.max(cur.segB, e.segB);
          if (e.inward > 0) { cur.posL0 = Math.max(cur.posL0, e.l0); cur.posLn0 = Math.max(cur.posLn0, e.ln0); }
          else { cur.negL0 = Math.max(cur.negL0, e.l0); cur.negLn0 = Math.max(cur.negLn0, e.ln0); }
          // 取较大配筋面积规格
          var aCur = (cur.spec.dia * cur.spec.dia) / cur.spec.spacing;
          var aNew = (e.spec.dia * e.spec.dia) / e.spec.spacing;
          if (aNew > aCur) { cur.spec = e.spec; }
        }
      });

      var negBars = [];
      var negSeq = 1;
      var ratioInt = num(cfg.slabNegRatioInterior, 0.25);
      mergedList.forEach(function (mg, mIdx) {
        var Wseg = Math.max(300, mg.segB - mg.segA);
        var sp = mg.spec;
        var hookDown = Math.max(40, mg.tMm - 2 * mg.cMm);
        var isShared = (mg.posL0 > 0 && mg.negL0 > 0);
        var nNeg = calcCountBySpacing(Wseg, sp.spacing, cfg.startOffsetMm, cfg);

        if (isShared) {
          var ext1, ext2, flatLen;
          if (cfg.slabNegMeasureFrom === "beam_face") {
            ext1 = Math.ceil(ratioInt * mg.posLn0);
            ext2 = Math.ceil(ratioInt * mg.negLn0);
            flatLen = ext1 + mg.bSup + ext2;
          } else {
            ext1 = Math.ceil(ratioInt * mg.posL0);
            ext2 = Math.ceil(ratioInt * mg.negL0);
            flatLen = ext1 + ext2;
          }
          var totalNegLen = flatLen + 2 * hookDown;
          negBars.push(makeBarItem({
            barNo: negSeq++,
            role: "slab_top_neg_shared",
            roleLabel: "公共支座跨梁负筋#" + (mIdx + 1),
            specText: sp.tag + sp.dia + "@" + sp.spacing,
            grade: sp.grade, dia: sp.dia, count: nNeg,
            rawLenMm: totalNegLen,
            bendDeductMm: 2 * calcBendDeductMm(90, sp.dia, sp.grade, cfg),
            shapeCode: "BEND_BOTH_90",
            shapeSegsMm: [
              { type: "v_down", len: hookDown, label: String(hookDown) },
              { type: "h", len: flatLen, label: String(flatLen) },
              { type: "v_down", len: hookDown, label: String(hookDown) }
            ],
            clause: codeEd + "-1 P103 公共支座负筋合并去重(仅计1组)",
            formula: "两侧延伸(" + ext1 + "+" + ext2 + (cfg.slabNegMeasureFrom === "beam_face" ? ("+" + mg.bSup) : "") + ") + 2×弯折(" + mg.tMm + "-2×" + mg.cMm + ") = " + totalNegLen + "mm；根数" + nNeg
          }, cfg));

          // 两侧分布筋
          var dDist = (mg.tMm <= 120) ? 6 : 8;
          var sDist = 250;
          var wing1 = Math.max(200, ext1 - (cfg.slabNegMeasureFrom === "beam_center" ? mg.bSup / 2 : 0));
          var wing2 = Math.max(200, ext2 - (cfg.slabNegMeasureFrom === "beam_center" ? mg.bSup / 2 : 0));
          var rowsDist = Math.max(1, Math.floor((wing1 - 50) / sDist) + 1) + Math.max(1, Math.floor((wing2 - 50) / sDist) + 1);
          var lenDist = Math.max(300, Wseg - 2 * Math.round(ratioInt * Wseg) + 300);
          negBars.push(makeBarItem({
            barNo: negSeq++,
            role: "slab_dist",
            roleLabel: "公共支座负筋分布筋#" + (mIdx + 1),
            specText: "A" + dDist + "@" + sDist,
            grade: "HPB300", dia: dDist, count: rowsDist,
            rawLenMm: lenDist, shapeCode: "STRAIGHT",
            clause: codeEd + "-1 P103 板负筋分布筋(与正交负筋搭接150mm)",
            formula: "双侧共" + rowsDist + "根 × 单长" + lenDist + "mm"
          }, cfg));
        } else {
          // 外边梁端支座负筋
          var l0Side = Math.max(mg.posL0, mg.negL0);
          var ln0Side = Math.max(mg.posLn0, mg.negLn0);
          var extSide = Math.ceil(ratioInt * (cfg.slabNegMeasureFrom === "beam_face" ? ln0Side : l0Side));
          var ancSide = lookupAnchorage(mg.concGrade, sp.grade, sp.dia, seismicId, cfg);
          var availEdge = Math.max(50, mg.bSup - 20);
          var aEdge = (availEdge >= ancSide.la) ? ancSide.la : (availEdge + 15 * sp.dia);
          var lenEdge = aEdge + extSide + hookDown;
          negBars.push(makeBarItem({
            barNo: negSeq++,
            role: "slab_top_neg_edge",
            roleLabel: "边支座负筋#" + (mIdx + 1),
            specText: sp.tag + sp.dia + "@" + sp.spacing,
            grade: sp.grade, dia: sp.dia, count: nNeg,
            rawLenMm: lenEdge,
            bendDeductMm: 2 * calcBendDeductMm(90, sp.dia, sp.grade, cfg),
            shapeCode: "BEND_BOTH_90",
            clause: codeEd + "-1 P103 外边梁板负筋",
            formula: "支座锚固(" + aEdge + ") + 延伸(" + extSide + ") + 端钩(" + hookDown + ") = " + lenEdge + "mm"
          }, cfg));

          var dDistE = (mg.tMm <= 120) ? 6 : 8;
          var wingE = Math.max(200, extSide - (cfg.slabNegMeasureFrom === "beam_center" ? mg.bSup / 2 : 0));
          var rowsDistE = Math.max(1, Math.floor((wingE - 50) / 250) + 1);
          var lenDistE = Math.max(300, Wseg - 2 * Math.round(ratioInt * Wseg) + 300);
          negBars.push(makeBarItem({
            barNo: negSeq++,
            role: "slab_dist",
            roleLabel: "边支座负筋分布筋#" + (mIdx + 1),
            specText: "A" + dDistE + "@250",
            grade: "HPB300", dia: dDistE, count: rowsDistE,
            rawLenMm: lenDistE, shapeCode: "STRAIGHT",
            clause: codeEd + "-1 P103 边支座分布筋",
            formula: rowsDistE + "根 × 单长" + lenDistE + "mm"
          }, cfg));
        }
      });

      if (negBars.length) {
        var negKg = negBars.reduce(function (s, b) { return s + b.weightKg; }, 0);
        comps.push({
          compId: "SLAB_NEG:" + storyLabel,
          category: "slab",
          subType: "LB_NEG",
          code: storyLabel + "-板顶支座负筋",
          dimText: "合并去重 " + mergedList.length + " 道支座",
          storyNo: storyNo,
          storyLabel: storyLabel,
          concGrade: (slabs[0] && slabs[0].concGrade) || "C30",
          seismicId: seismicId,
          memberIds: [],
          areaIds: [],
          concNetVolM3: 0,
          concRawVolM3: 0,
          formworkM2: 0,
          rebarTotalKg: Number(negKg.toFixed(3)),
          couplersTotal: 0,
          weldsTotal: 0,
          pingfaSummary: storyLabel + " 支座负筋合并去重(" + mergedList.length + "道) + 分布筋",
          bars: negBars
        });
      }
    });

    return comps;
  }

  /* =========================================================================
   * 10. 拆分器 E：基础工程（筏板多边形切片 / 独基 0.9B 缩减 / 桩基承台）
   * ========================================================================= */

  function splitFoundation(ctx, cfg) {
    if (cfg.foundationScope !== "fullBuilding" && !ctx.forceFoundation) {
      return [];
    }
    var codeEd = cfg.codeEdition || "22G101";
    var comps = [];

    // 1. 筏板基础 (FrameRaft)
    var fnd = ctx.foundation || null;
    if (fnd && Array.isArray(fnd.rafts) && fnd.rafts.length) {
      var params = fnd.params || {};
      var concG = normalizeConcGrade(params.conc || "C30");
      var hfMm = Math.round(num(params.thick, 0.8) * 1000);
      var cfMm = Math.round(num(params.cover, 0.04) * 1000);
      var grouped = (fnd.rebarPlan && fnd.rebarPlan.grouped) || (fnd.results && fnd.results.rebar && fnd.results.rebar.grouped) || null;
      var baseReb = (grouped && grouped.base) || (fnd.rebarPlan && fnd.rebarPlan.customBase) || {
        xBot: { dia: 16, spacing: 150 }, yBot: { dia: 16, spacing: 150 },
        xTop: { dia: 14, spacing: 150 }, yTop: { dia: 14, spacing: 150 }
      };

      fnd.rafts.forEach(function (raft, rIdx) {
        var pts = raft.pts || [];
        if (pts.length < 3) { return; }
        var bb = polyBBox(pts);
        var areaM2 = polyAreaM2(pts);
        var bars = [];
        var barSeq = 1;
        function pushBar(o) {
          o.barNo = barSeq++;
          var it = makeBarItem(o, cfg);
          if (it.count > 0) { bars.push(it); }
        }

        var layers = [
          { key: "xBot", axis: "x", label: "筏板底层X向通长筋", spec: baseReb.xBot },
          { key: "yBot", axis: "y", label: "筏板底层Y向通长筋", spec: baseReb.yBot },
          { key: "xTop", axis: "x", label: "筏板顶层X向通长筋", spec: baseReb.xTop },
          { key: "yTop", axis: "y", label: "筏板顶层Y向通长筋", spec: baseReb.yTop }
        ];

        layers.forEach(function (ly) {
          var sp = parseSpacingSpec(ly.spec);
          var ancR = lookupAnchorage(concG, sp.grade, sp.dia, "g2", cfg);
          var stepM = sp.spacing / 1000;
          var startC = (ly.axis === "x" ? bb.minY : bb.minX) + 0.05;
          var endC = (ly.axis === "x" ? bb.maxY : bb.maxX) - 0.05;
          var totalCutLenMm = 0, barCnt = 0;
          for (var c = startC; c <= endC + 1e-6; c += stepM) {
            var segs = clipPolygonScanline(pts, ly.axis, c);
            segs.forEach(function (sg) {
              var netMm = Math.max(200, Math.round(sg.len * 1000) - 2 * cfMm + 2 * 12 * sp.dia);
              totalCutLenMm += netMm;
              barCnt++;
            });
          }
          if (barCnt > 0) {
            var avgLenMm = Math.round(totalCutLenMm / barCnt);
            pushBar({
              role: "raft_" + ly.key, roleLabel: ly.label,
              specText: sp.tag + sp.dia + "@" + sp.spacing,
              grade: sp.grade, dia: sp.dia, count: barCnt,
              rawLenMm: avgLenMm, applyStockSplice: true, dir: "horiz", llE: ancR.llE,
              shapeCode: "BEND_BOTH_90",
              clause: codeEd + "-3 P81 筏板多边形扫描线切片+封边12d",
              formula: "多边形按@" + sp.spacing + "切片共" + barCnt + "根，平均单长(含两端12d封边)=" + avgLenMm + "mm"
            });
          }
        });

        // 附加筋区 addZones
        ((grouped && grouped.addZones) || []).forEach(function (az, azIdx) {
          var sp = parseSpacingSpec(az);
          var wMm = Math.round(Math.abs(num(az.x2, 0) - num(az.x1, 0)) * 1000);
          var hMm = Math.round(Math.abs(num(az.y2, 0) - num(az.y1, 0)) * 1000);
          if (wMm <= 0 || hMm <= 0) { return; }
          var isX = (az.dir === "x" || az.axis === "x");
          var barL = isX ? wMm : hMm;
          var distL = isX ? hMm : wMm;
          var cnt = calcCountBySpacing(distL, sp.spacing, 50, cfg);
          pushBar({
            role: "raft_add_zone", roleLabel: "筏板附加筋区#" + (azIdx + 1),
            specText: sp.tag + sp.dia + "@" + sp.spacing,
            grade: sp.grade, dia: sp.dia, count: cnt,
            rawLenMm: barL, shapeCode: "STRAIGHT",
            clause: codeEd + "-3 P81 筏板局部附加筋",
            formula: "附加区" + wMm + "×" + hMm + "mm，" + cnt + "根×" + barL + "mm"
          });
        });

        // 筏板重型措施马凳支架
        if (cfg.includeMeasureBars) {
          var dCh = (hfMm <= 800) ? 16 : 18;
          var sChM = (hfMm <= 800) ? 1.0 : 1.2;
          var hLeg = Math.max(200, hfMm - 2 * cfMm - 60);
          var lCh = 300 + 2 * hLeg + 300;
          var nCh = Math.max(4, Math.ceil(areaM2 / (sChM * sChM)));
          pushBar({
            role: "raft_chair", roleLabel: "筏板重型马凳支架",
            specText: "C" + dCh + "@" + Math.round(sChM * 1000),
            grade: "HRB400", dia: dCh, count: nCh,
            rawLenMm: lCh, shapeCode: "CHAIR", isMeasure: true,
            clause: "基础措施筋 筏板马凳支架",
            formula: "h=" + hfMm + "mm → 单长" + lCh + "mm × " + nCh + "个"
          });
        }

        var concNet = areaM2 * (hfMm / 1000);
        var perimM = 0;
        for (var pi = 0, pj = pts.length - 1; pi < pts.length; pj = pi++) {
          perimM += Math.hypot(pts[pi].x - pts[pj].x, pts[pi].y - pts[pj].y);
        }
        var rebarKg = 0, couplers = 0, welds = 0;
        bars.forEach(function (b) { rebarKg += b.weightKg; couplers += b.couplers; welds += b.welds; });

        comps.push({
          compId: "FND:RAFT:" + (rIdx + 1),
          category: "foundation",
          subType: "RAFT",
          code: raft.name || ("筏板-" + (rIdx + 1)),
          dimText: "h=" + hfMm + " (" + areaM2.toFixed(1) + "m²)",
          storyNo: 0,
          storyLabel: "基础层",
          concGrade: concG,
          seismicId: "g2",
          memberIds: [],
          areaIds: [],
          concNetVolM3: Number(concNet.toFixed(3)),
          concRawVolM3: Number(concNet.toFixed(3)),
          formworkM2: Number((perimM * hfMm / 1000).toFixed(2)),
          rebarTotalKg: Number(rebarKg.toFixed(3)),
          couplersTotal: couplers,
          weldsTotal: welds,
          pingfaSummary: "平板式筏板 h=" + hfMm + "mm 面积" + areaM2.toFixed(1) + "m²",
          bars: bars
        });
      });
    }

    // 2. 柱下独立基础 (22G101-3 P63: 边长 ≥ 2500mm 缩减 10% 强条!)
    (ctx.footings || []).forEach(function (ft, fIdx) {
      var BxMm = Math.round(num(ft.BxMm, num(ft.Bx || ft.B, 3.0) * 1000));
      var ByMm = Math.round(num(ft.ByMm, num(ft.By || ft.L || ft.B, 3.0) * 1000));
      var hMm = Math.round(num(ft.hMm, num(ft.h || ft.H, 0.6) * 1000));
      var cf = Math.round(num(ft.coverMm, num(cfg.virtualFndCoverMm, 40)));
      var concG = normalizeConcGrade(ft.conc || "C30");
      var spX = parseSpacingSpec(ft.specX || "C14@150");
      var spY = parseSpacingSpec(ft.specY || ft.specX || "C14@150");
      var bars = [];
      var barSeq = 1;

      function addFootingDir(axisLabel, spanMm, distMm, sp) {
        var nTotal = ft["count" + axisLabel] || Math.round((distMm - 2 * cf) / sp.spacing) || calcCountBySpacing(distMm, sp.spacing, cf, cfg);
        var fullLen = spanMm - 2 * cf;
        if (spanMm >= 2500 && nTotal > 2 && !ft.disableShrink) {
          var shrinkLen = Math.round(0.9 * spanMm);
          bars.push(makeBarItem({
            barNo: barSeq++, role: "footing_outer_" + axisLabel.toLowerCase(),
            roleLabel: "独基" + axisLabel + "向外侧全长底筋",
            specText: "2" + sp.tag + sp.dia, grade: sp.grade, dia: sp.dia, count: 2,
            rawLenMm: fullLen, shapeCode: "STRAIGHT",
            clause: codeEd + "-3 P63 独基边长≥2500外侧各1根不缩减",
            formula: "边长(" + spanMm + ")-2×" + cf + "=" + fullLen + "mm × 2根"
          }, cfg));
          bars.push(makeBarItem({
            barNo: barSeq++, role: "footing_inner_" + axisLabel.toLowerCase(),
            roleLabel: "独基" + axisLabel + "向中间缩减10%底筋",
            specText: (nTotal - 2) + sp.tag + sp.dia, grade: sp.grade, dia: sp.dia, count: nTotal - 2,
            rawLenMm: shrinkLen, shapeCode: "STRAIGHT",
            clause: codeEd + "-3 P63 独基边长≥2500中间缩减10%(0.9B)",
            formula: "0.9 × 边长(" + spanMm + ") = " + shrinkLen + "mm × " + (nTotal - 2) + "根"
          }, cfg));
        } else {
          bars.push(makeBarItem({
            barNo: barSeq++, role: "footing_bot_" + axisLabel.toLowerCase(),
            roleLabel: "独基" + axisLabel + "向底筋",
            specText: nTotal + sp.tag + sp.dia, grade: sp.grade, dia: sp.dia, count: nTotal,
            rawLenMm: fullLen, shapeCode: "STRAIGHT",
            clause: codeEd + "-3 P63 独基底筋",
            formula: "边长(" + spanMm + ")-2×" + cf + "=" + fullLen + "mm × " + nTotal + "根"
          }, cfg));
        }
      }

      addFootingDir("X", BxMm, ByMm, spX);
      addFootingDir("Y", ByMm, BxMm, spY);

      var concNet = (BxMm / 1000) * (ByMm / 1000) * (hMm / 1000);
      var rebarKg = bars.reduce(function (s, b) { return s + b.weightKg; }, 0);
      comps.push({
        compId: "FND:DJ:" + (ft.code || ("DJ" + (fIdx + 1))),
        category: "foundation",
        subType: "DJ",
        code: ft.code || ("DJ" + (fIdx + 1)),
        dimText: BxMm + "×" + ByMm + "×" + hMm,
        storyNo: 0,
        storyLabel: "基础层",
        concGrade: concG,
        seismicId: "g2",
        memberIds: [],
        areaIds: [],
        concNetVolM3: Number(concNet.toFixed(3)),
        concRawVolM3: Number(concNet.toFixed(3)),
        formworkM2: Number((2 * (BxMm + ByMm) / 1000 * (hMm / 1000)).toFixed(2)),
        rebarTotalKg: Number(rebarKg.toFixed(3)),
        couplersTotal: 0,
        weldsTotal: 0,
        pingfaSummary: (ft.code || ("DJ" + (fIdx + 1))) + " " + BxMm + "×" + ByMm + "×" + hMm + (BxMm >= 2500 || ByMm >= 2500 ? " (含22G101-3缩减10%)" : ""),
        bars: bars
      });
    });

    // 3. 桩基承台 (PileCap)
    (ctx.pileCaps || []).forEach(function (pc, pIdx) {
      var BxMm = Math.round(num(pc.BxMm, num(pc.Bx || 2.4) * 1000));
      var ByMm = Math.round(num(pc.ByMm, num(pc.By || 2.4) * 1000));
      var hMm = Math.round(num(pc.hMm, num(pc.h || 1.0) * 1000));
      var cf = Math.round(num(pc.coverMm, 50));
      var concG = normalizeConcGrade(pc.conc || "C35");
      var spX = parseSpacingSpec(pc.specX || "C16@150");
      var spY = parseSpacingSpec(pc.specY || pc.specX || "C16@150");
      var bars = [];
      var barSeq = 1;
      var nX = calcCountBySpacing(ByMm, spX.spacing, cf, cfg);
      var nY = calcCountBySpacing(BxMm, spY.spacing, cf, cfg);
      bars.push(makeBarItem({
        barNo: barSeq++, role: "pilecap_bot_x", roleLabel: "承台X向底筋(端弯10d)",
        specText: spX.tag + spX.dia + "@" + spX.spacing, grade: spX.grade, dia: spX.dia, count: nX,
        rawLenMm: (BxMm - 2 * cf) + 2 * 10 * spX.dia, shapeCode: "BEND_BOTH_90_UP",
        clause: codeEd + "-3 P96 承台双向底筋(端弯10d)",
        formula: "(" + BxMm + "-2×" + cf + ")+2×10×" + spX.dia + "=" + ((BxMm - 2 * cf) + 20 * spX.dia) + "mm"
      }, cfg));
      bars.push(makeBarItem({
        barNo: barSeq++, role: "pilecap_bot_y", roleLabel: "承台Y向底筋(端弯10d)",
        specText: spY.tag + spY.dia + "@" + spY.spacing, grade: spY.grade, dia: spY.dia, count: nY,
        rawLenMm: (ByMm - 2 * cf) + 2 * 10 * spY.dia, shapeCode: "BEND_BOTH_90_UP",
        clause: codeEd + "-3 P96 承台双向底筋(端弯10d)",
        formula: "(" + ByMm + "-2×" + cf + ")+2×10×" + spY.dia + "=" + ((ByMm - 2 * cf) + 20 * spY.dia) + "mm"
      }, cfg));

      var concNet = (BxMm / 1000) * (ByMm / 1000) * (hMm / 1000);
      var rebarKg = bars.reduce(function (s, b) { return s + b.weightKg; }, 0);
      comps.push({
        compId: "FND:CT:" + (pc.code || ("CT" + (pIdx + 1))),
        category: "foundation",
        subType: "CT",
        code: pc.code || ("CT" + (pIdx + 1)),
        dimText: BxMm + "×" + ByMm + "×" + hMm,
        storyNo: 0,
        storyLabel: "基础层",
        concGrade: concG,
        seismicId: "g2",
        memberIds: [],
        areaIds: [],
        concNetVolM3: Number(concNet.toFixed(3)),
        concRawVolM3: Number(concNet.toFixed(3)),
        formworkM2: Number((2 * (BxMm + ByMm) / 1000 * (hMm / 1000)).toFixed(2)),
        rebarTotalKg: Number(rebarKg.toFixed(3)),
        couplersTotal: 0,
        weldsTotal: 0,
        pingfaSummary: (pc.code || ("CT" + (pIdx + 1))) + " " + BxMm + "×" + ByMm + "×" + hMm,
        bars: bars
      });
    });

    return comps;
  }

  /* =========================================================================
   * 11. 主体直接工程费预算计价器 (DirectCostEstimator, O(1) 实时重算)
   * ========================================================================= */

  function computeBudgetCost(takeoffRes, priceCfgInput) {
    var pCfg = defaultPriceConfig(priceCfgInput || (takeoffRes && takeoffRes.priceCfg));
    var rLoss = 1 + num(pCfg.rebarLossPct, 0) / 100;
    var cLoss = 1 + num(pCfg.concLossPct, 0) / 100;
    var lineItems = [];

    // 1. 钢筋工程分档计价
    var rebarBuckets = {
      HPB300_d_le_10: { label: "HPB300 光圆钢筋 (d≤10)", qtyTon: 0, unitPrice: num(pCfg.rebar.HPB300_d_le_10, 5150) },
      HRB400_d_le_10: { label: "HRB400 带肋细筋 (d≤10)", qtyTon: 0, unitPrice: num(pCfg.rebar.HRB400_d_le_10, 5050) },
      HRB400_d_12_14: { label: "HRB400 带肋中筋 (d=12~14)", qtyTon: 0, unitPrice: num(pCfg.rebar.HRB400_d_12_14, 4900) },
      HRB400_d_16_25: { label: "HRB400 带肋主筋 (d=16~25)", qtyTon: 0, unitPrice: num(pCfg.rebar.HRB400_d_16_25, 4800) },
      HRB400_d_ge_28: { label: "HRB400 带肋大直径筋 (d≥28)", qtyTon: 0, unitPrice: num(pCfg.rebar.HRB400_d_ge_28, 4950) },
      HRB500_all:     { label: "HRB500 高强钢筋 (全直径)", qtyTon: 0, unitPrice: num(pCfg.rebar.HRB500_all, 5250) }
    };

    (takeoffRes.byGradeDia || []).forEach(function (gd) {
      var ton = num(gd.weightKg, 0) / 1000;
      if (gd.grade === "HPB300") { rebarBuckets.HPB300_d_le_10.qtyTon += ton; }
      else if (gd.grade === "HRB500") { rebarBuckets.HRB500_all.qtyTon += ton; }
      else {
        var bk = "HRB400_" + (gd.band || diaBandKey(gd.dia));
        if (rebarBuckets[bk]) { rebarBuckets[bk].qtyTon += ton; }
        else { rebarBuckets.HRB400_d_16_25.qtyTon += ton; }
      }
    });

    var rebarCostYuan = 0;
    Object.keys(rebarBuckets).forEach(function (k) {
      var b = rebarBuckets[k];
      if (b.qtyTon <= 1e-6) { return; }
      var qtyWithLoss = b.qtyTon * rLoss;
      var cost = qtyWithLoss * b.unitPrice;
      rebarCostYuan += cost;
      lineItems.push({
        group: "钢筋工程", key: "rebar." + k, label: b.label,
        unit: "t", netQty: Number(b.qtyTon.toFixed(3)), billedQty: Number(qtyWithLoss.toFixed(3)),
        unitPrice: b.unitPrice, amountYuan: Number(cost.toFixed(2))
      });
    });

    // 2. 钢筋接头计价
    var couplerBands = { "16_20": 0, "22_25": 0, "ge_28": 0 };
    var cByDia = (takeoffRes.totals && takeoffRes.totals.couplersByDia) || {};
    Object.keys(cByDia).forEach(function (dStr) {
      couplerBands[couplerBandKey(Number(dStr))] += num(cByDia[dStr], 0);
    });
    var jointCostYuan = 0;
    [
      { k: "16_20", pk: "coupler_16_20", label: "直螺纹机械连接套筒 (d=16~20)" },
      { k: "22_25", pk: "coupler_22_25", label: "直螺纹机械连接套筒 (d=22~25)" },
      { k: "ge_28", pk: "coupler_ge_28", label: "直螺纹机械连接套筒 (d≥28)" }
    ].forEach(function (it) {
      var q = couplerBands[it.k];
      if (q <= 0) { return; }
      var up = num(pCfg.joints[it.pk], 10);
      var amt = q * up;
      jointCostYuan += amt;
      lineItems.push({
        group: "钢筋接头", key: "joints." + it.pk, label: it.label,
        unit: "个", netQty: q, billedQty: q, unitPrice: up, amountYuan: Number(amt.toFixed(2))
      });
    });
    var weldsTot = num(takeoffRes.totals && takeoffRes.totals.weldsTotal, 0);
    if (weldsTot > 0) {
      var upW = num(pCfg.joints.weld_esw, 4.5);
      var amtW = weldsTot * upW;
      jointCostYuan += amtW;
      lineItems.push({
        group: "钢筋接头", key: "joints.weld_esw", label: "电渣压力焊接头 (d=14~20)",
        unit: "个", netQty: weldsTot, billedQty: weldsTot, unitPrice: upW, amountYuan: Number(amtW.toFixed(2))
      });
    }

    // 3. 混凝土工程分标号计价
    var concCostYuan = 0;
    var concByGrade = (takeoffRes.concByGrade) || {};
    Object.keys(concByGrade).sort().forEach(function (cg) {
      var v = num(concByGrade[cg], 0);
      if (v <= 1e-6) { return; }
      var up = num(pCfg.concrete[cg], 450);
      var vBill = v * cLoss;
      var amt = vBill * up;
      concCostYuan += amt;
      lineItems.push({
        group: "混凝土工程", key: "concrete." + cg, label: "商品混凝土 " + cg,
        unit: "m³", netQty: Number(v.toFixed(2)), billedQty: Number(vBill.toFixed(2)),
        unitPrice: up, amountYuan: Number(amt.toFixed(2))
      });
    });

    // 4. 钢结构工程（多高层钢构分部分项清单 GB/T 50854-2024，含节点用钢量、螺栓、楼承板、防火防腐）
    var steelCostYuan = 0;
    var stTk = takeoffRes && takeoffRes.steelTakeoff;
    if (stTk && stTk.hasSteel) {
      var sLoss = 1 + num(pCfg.steelLossPct, 3.0) / 100;
      var bLoss = 1 + num(pCfg.boltLossPct, 2.0) / 100;
      var smP = pCfg.steelMulti || {};
      var pushSteelItem = function (grp, key, lbl, unit, netQ, lossMul, up, dec) {
        if (!netQ || netQ <= 1e-6) { return; }
        var billQ = unit === "套" || unit === "个" ? Math.ceil(netQ * lossMul) : (netQ * lossMul);
        var amt = billQ * up;
        steelCostYuan += amt;
        lineItems.push({
          group: grp, key: key, label: lbl, unit: unit,
          netQty: Number(netQ.toFixed(dec != null ? dec : 3)),
          billedQty: Number(billQ.toFixed(dec != null ? dec : 3)),
          unitPrice: up, amountYuan: Number(amt.toFixed(2))
        });
      };
      var bk = stTk.byKindKg || {};
      pushSteelItem("钢结构主体", "steelMulti.colTon", "实腹/箱形钢柱制作安装 (GZ)", "t", (bk.col || 0) / 1000, sLoss, num(smP.colTon, 6600), 3);
      pushSteelItem("钢结构主体", "steelMulti.beamTon", "框架钢主梁制作安装 (GL，柱外皮净跨)", "t", (bk.mainBeam || 0) / 1000, sLoss, num(smP.beamTon, 6200), 3);
      pushSteelItem("钢结构主体", "steelMulti.beamTon", "钢次梁制作安装 (GCL，铰接净跨)", "t", (bk.subBeam || 0) / 1000, sLoss, num(smP.beamTon, 6200), 3);
      pushSteelItem("钢结构主体", "steelMulti.braceTon", "中心钢支撑制作安装 (ZC)", "t", (bk.brace || 0) / 1000, sLoss, num(smP.braceTon, 6300), 3);
      pushSteelItem("钢结构节点", "steelMulti.connTon", "钢节点板/内隔板/加劲肋/柱脚/补强板 (外接矩形实算)", "t", (stTk.connActualKg || 0) / 1000, sLoss, num(smP.connTon, 6800), 3);
      if (stTk.bolts && stTk.bolts.hsTotal > 0) {
        pushSteelItem("紧固件连接", "steelMulti.hsBoltSet", "10.9级高强摩擦型螺栓 (M16~M30汇总)", "套", stTk.bolts.hsTotal, bLoss, num(smP.hsBoltSet, 8.5), 0);
      }
      if (stTk.bolts && stTk.bolts.anchorTotal > 0) {
        pushSteelItem("紧固件连接", "steelMulti.anchorBoltSet", "柱脚地脚锚栓 (含双螺母垫板)", "套", stTk.bolts.anchorTotal, 1.0, num(smP.anchorBoltSet, 45.0), 0);
      }
      if (stTk.studCount > 0) {
        pushSteelItem("紧固件连接", "steelMulti.studEach", "Φ19圆柱头焊钉/栓钉", "个", stTk.studCount, 1.02, num(smP.studEach, 5.5), 0);
      }
      if (stTk.deckAreaM2 > 0) {
        pushSteelItem("楼板与涂装", "steelMulti.deckM2", "压型钢板/钢筋桁架楼承板 (扣柱截面)", "m²", stTk.deckAreaM2, 1.02, num(smP.deckM2, 145), 1);
      }
      if (stTk.fireAreaM2 > 0) {
        pushSteelItem("楼板与涂装", "steelMulti.firePaintM2", "钢结构防火涂料涂装 (扣梁顶面)", "m²", stTk.fireAreaM2, 1.0, num(smP.firePaintM2, 68), 1);
      }
      if (stTk.antiRustAreaM2 > 0) {
        pushSteelItem("楼板与涂装", "steelMulti.antiRustM2", "抛丸除锈与防腐底漆/面漆涂装", "m²", stTk.antiRustAreaM2, 1.0, num(smP.antiRustM2, 32), 1);
      }
    } else {
      var steelTon = num(takeoffRes.totals && takeoffRes.totals.steelProfileKg, 0) / 1000;
      if (steelTon > 1e-5) {
        var upS = num(pCfg.steel.Q355, 8100);
        steelCostYuan = steelTon * upS;
        lineItems.push({
          group: "型钢工程", key: "steel.Q355", label: "钢结构/型钢构件",
          unit: "t", netQty: Number(steelTon.toFixed(3)), billedQty: Number(steelTon.toFixed(3)),
          unitPrice: upS, amountYuan: Number(steelCostYuan.toFixed(2))
        });
      }
    }

    // 5. 模板参考项
    var fwM2 = num(takeoffRes.totals && takeoffRes.totals.formworkAreaM2, 0);
    var upFw = num(pCfg.formworkPerM2, 58.0);
    var formworkCostYuan = fwM2 * upFw;
    if (fwM2 > 0) {
      lineItems.push({
        group: "模板参考项", key: "formworkPerM2", label: "现浇混凝土模板接触面参考费" + (pCfg.includeFormwork ? "" : " (未计入总价)"),
        unit: "m²", netQty: Number(fwM2.toFixed(1)), billedQty: Number(fwM2.toFixed(1)),
        unitPrice: upFw, amountYuan: Number(formworkCostYuan.toFixed(2)),
        excluded: !pCfg.includeFormwork
      });
    }

    var totalDirectNoFw = rebarCostYuan + jointCostYuan + concCostYuan + steelCostYuan;
    var totalDirectWithFw = totalDirectNoFw + formworkCostYuan;
    var activeTotal = pCfg.includeFormwork ? totalDirectWithFw : totalDirectNoFw;
    var floorArea = num(takeoffRes.totals && takeoffRes.totals.floorAreaM2, 0);
    if (floorArea <= 1 && stTk && stTk.floorAreaM2 > 1) { floorArea = stTk.floorAreaM2; }

    return {
      priceCfg: pCfg,
      rebarCostYuan: Number(rebarCostYuan.toFixed(2)),
      jointCostYuan: Number(jointCostYuan.toFixed(2)),
      concCostYuan: Number(concCostYuan.toFixed(2)),
      steelCostYuan: Number(steelCostYuan.toFixed(2)),
      formworkCostYuan: Number(formworkCostYuan.toFixed(2)),
      totalDirectYuan: Number(activeTotal.toFixed(2)),
      totalDirectNoFormworkYuan: Number(totalDirectNoFw.toFixed(2)),
      totalDirectWithFormworkYuan: Number(totalDirectWithFw.toFixed(2)),
      totalDirectWan: Number((activeTotal / 10000).toFixed(2)),
      costPerM2Yuan: floorArea > 0 ? Number((activeTotal / floorArea).toFixed(2)) : 0,
      rebarSharePct: activeTotal > 0 ? Number((rebarCostYuan / activeTotal * 100).toFixed(1)) : 0,
      concSharePct: activeTotal > 0 ? Number((concCostYuan / activeTotal * 100).toFixed(1)) : 0,
      steelSharePct: activeTotal > 0 ? Number((steelCostYuan / activeTotal * 100).toFixed(1)) : 0,
      lineItems: lineItems
    };
  }

  /* =========================================================================
   * 12. 全楼算量总入口 (computeBuildingTakeoff) & 方案对比 (compareTakeoffSchemes)
   * ========================================================================= */

  function computeBuildingTakeoff(ctx, cfgInput, priceCfgInput) {
    ctx = ctx || {};
    var cfg = defaultConfig(cfgInput);
    var priceCfg = defaultPriceConfig(priceCfgInput);
    var topo = buildTopologyContext(ctx);
    var warnings = [];
    var components = [];
    var designRes = ctx.designRes || { members: {}, areas: {}, beamChains: [] };
    var model = ctx.model || { members: [], areas: [], nodes: [] };
    var memSec = ctx.memSec || {};
    var memMat = ctx.memMat || {};

    // 1. 梁构件：优先消费 designRes.beamChains，未入链的单跨混凝土梁自动补链
    var chainedMemberIds = {};
    (designRes.beamChains || []).forEach(function (ch) {
      (ch.memberIds || []).forEach(function (mid) { chainedMemberIds[mid] = true; });
      var comp = splitBeamChain(ch, ctx, topo, cfg, warnings);
      if (comp) { components.push(comp); }
    });

    topo.beamList.forEach(function (be) {
      if (chainedMemberIds[be.id]) { return; }
      if (isSteelLabel(be.mat.label) || (be.dr && be.dr.type === "steel")) { return; }
      var dr = be.dr || {};
      var z0 = (dr.zones && dr.zones[0]) || {};
      var z1 = (dr.zones && dr.zones[1]) || {};
      var z2 = (dr.zones && dr.zones[2]) || {};
      var topL = (z0.top && z0.top.bar && z0.top.bar.text) || "2C18";
      var topM = (z1.top && z1.top.bar && z1.top.bar.text) || "2C18";
      var topR = (z2.top && z2.top.bar && z2.top.bar.text) || "2C18";
      var botM = (z1.bot && z1.bot.bar && z1.bot.bar.text) || "3C18";
      var stirT = (z0.shear && z0.shear.stir && z0.shear.stir.text) || "C8@100/200(2)";
      var synthChain = {
        chainId: "SINGLE_BM_" + be.id,
        code: (dr.pingfa && dr.pingfa.code) || ("KL" + be.id),
        prefix: dr.isNonFrame ? "L" : "KL",
        isNonFrame: !!dr.isNonFrame,
        dim: Math.round(num(be.sec.b, 0.3) * 1000) + "×" + Math.round(num(be.sec.h, 0.5) * 1000),
        cenStirrup: stirT,
        topContMain: topM,
        botCont: botM,
        cenWaist: (dr.waist && dr.waist.tag) || "",
        supportDetails: [{ merged: true, text: topL }, { merged: true, text: topR }],
        spanInSitu: [{ midTop: "", midBot: botM, stirrup: stirT, waist: (dr.waist && dr.waist.tag) || "" }],
        intersections: [],
        memberIds: [be.id]
      };
      var comp = splitBeamChain(synthChain, ctx, topo, cfg, warnings);
      if (comp) { components.push(comp); }
    });

    // 2. 柱构件：按跨层柱列拆分
    topo.colStacks.forEach(function (st) {
      var colComps = splitColumnStack(st, ctx, topo, cfg);
      colComps.forEach(function (c) { components.push(c); });
    });

    // 3. 剪力墙
    var wallComps = splitShearWalls(ctx, topo, cfg);
    wallComps.forEach(function (c) { components.push(c); });

    // 4. 楼板
    var slabComps = splitSlabs(ctx, topo, cfg);
    slabComps.forEach(function (c) { components.push(c); });

    // 5. 基础
    var fndComps = splitFoundation(ctx, cfg);
    fndComps.forEach(function (c) { components.push(c); });

    // 6. 钢构件统计（混合结构兼容）
    var steelProfileKg = 0;
    (model.members || []).forEach(function (m) {
      var mat = memMat[m.id] || {};
      var dr = designRes.members && designRes.members[m.id];
      if (isSteelLabel(mat.label) || (dr && dr.type === "steel")) {
        steelProfileKg += sectionAreaM2(memSec[m.id]) * num(m.L, 0) * 7850;
      }
    });

    // 7. 多维聚合 (byCategory / byGradeDia / byStory / concByGrade / indexes)
    var byCategory = {
      beam:       { label: "梁构件 (KL/WKL/L/XL/LL)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      col:        { label: "柱构件 (KZ/BZ/XZ)",       rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      wall:       { label: "剪力墙 (墙身+YBZ/GBZ)",    rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      slab:       { label: "现浇楼板 (底筋+负筋+分布)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      foundation: { label: "基础本体 (筏板/独基/承台)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      measure:    { label: "措施钢筋 (板/基础马凳支架)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 }
    };

    var gradeDiaMap = {};
    var storyMap = {};
    var concByGrade = {};
    var couplersByDia = {};
    var weldsByDia = {};
    var indexByMemberId = {};
    var indexByAreaId = {};

    var rebarTotalKg = 0, measureRebarKg = 0;
    var concNetVolM3 = 0, concRawVolM3 = 0, formworkAreaM2 = 0;
    var couplersTotal = 0, weldsTotal = 0;

    function touchStory(stNo, stLabel) {
      if (!storyMap[stNo]) {
        var metaSt = topo.stories.find(function (s) { return s.storyNo === stNo; });
        storyMap[stNo] = {
          storyNo: stNo,
          storyId: metaSt ? metaSt.storyId : ("ST" + stNo),
          label: stLabel || (stNo === 0 ? "基础层" : (stNo + "F")),
          areaM2: metaSt ? metaSt.areaM2 : 0,
          beamKg: 0, colKg: 0, wallKg: 0, slabKg: 0, foundationKg: 0, measureKg: 0,
          totalRebarKg: 0, rebarKgPerM2: 0,
          beamConcM3: 0, colConcM3: 0, wallConcM3: 0, slabConcM3: 0, foundationConcM3: 0, totalConcM3: 0,
          couplers: 0, welds: 0
        };
      }
      return storyMap[stNo];
    }

    components.forEach(function (comp) {
      var cat = byCategory[comp.category] || byCategory.beam;
      var sb = touchStory(comp.storyNo, comp.storyLabel);

      concNetVolM3 += comp.concNetVolM3;
      concRawVolM3 += comp.concRawVolM3;
      formworkAreaM2 += comp.formworkM2;
      cat.concM3 += comp.concNetVolM3;
      sb.totalConcM3 += comp.concNetVolM3;
      if (comp.category === "beam") { sb.beamConcM3 += comp.concNetVolM3; }
      else if (comp.category === "col") { sb.colConcM3 += comp.concNetVolM3; }
      else if (comp.category === "wall") { sb.wallConcM3 += comp.concNetVolM3; }
      else if (comp.category === "slab") { sb.slabConcM3 += comp.concNetVolM3; }
      else if (comp.category === "foundation") { sb.foundationConcM3 += comp.concNetVolM3; }

      if (comp.concNetVolM3 > 0) {
        concByGrade[comp.concGrade] = (concByGrade[comp.concGrade] || 0) + comp.concNetVolM3;
      }

      // 建立 O(1) 反向索引
      (comp.memberIds || []).forEach(function (mid, spIdx) {
        indexByMemberId[String(mid)] = { compId: comp.compId, spanIndex: spIdx };
      });
      (comp.areaIds || []).forEach(function (aid) {
        indexByAreaId[String(aid)] = { compId: comp.compId };
      });

      (comp.bars || []).forEach(function (b) {
        rebarTotalKg += b.weightKg;
        couplersTotal += b.couplers;
        weldsTotal += b.welds;
        sb.totalRebarKg += b.weightKg;
        sb.couplers += b.couplers;
        sb.welds += b.welds;

        if (b.isMeasure) {
          measureRebarKg += b.weightKg;
          byCategory.measure.rebarKg += b.weightKg;
          sb.measureKg += b.weightKg;
        } else {
          cat.rebarKg += b.weightKg;
          cat.couplers += b.couplers;
          cat.welds += b.welds;
          if (comp.category === "beam") { sb.beamKg += b.weightKg; }
          else if (comp.category === "col") { sb.colKg += b.weightKg; }
          else if (comp.category === "wall") { sb.wallKg += b.weightKg; }
          else if (comp.category === "slab") { sb.slabKg += b.weightKg; }
          else if (comp.category === "foundation") { sb.foundationKg += b.weightKg; }
        }

        if (b.couplers > 0) { couplersByDia[String(b.dia)] = (couplersByDia[String(b.dia)] || 0) + b.couplers; }
        if (b.welds > 0) { weldsByDia[String(b.dia)] = (weldsByDia[String(b.dia)] || 0) + b.welds; }

        var gdKey = b.grade + ":" + b.dia;
        if (!gradeDiaMap[gdKey]) {
          gradeDiaMap[gdKey] = {
            grade: b.grade, tag: b.tag, dia: b.dia, band: diaBandKey(b.dia),
            beamKg: 0, colKg: 0, wallKg: 0, slabKg: 0, fndMeasureKg: 0,
            totalLenM: 0, weightKg: 0, pct: 0, couplers: 0, welds: 0
          };
        }
        var gdm = gradeDiaMap[gdKey];
        gdm.totalLenM += b.totalLenM;
        gdm.weightKg += b.weightKg;
        gdm.couplers += b.couplers;
        gdm.welds += b.welds;
        if (b.isMeasure || comp.category === "foundation") { gdm.fndMeasureKg += b.weightKg; }
        else if (comp.category === "beam") { gdm.beamKg += b.weightKg; }
        else if (comp.category === "col") { gdm.colKg += b.weightKg; }
        else if (comp.category === "wall") { gdm.wallKg += b.weightKg; }
        else if (comp.category === "slab") { gdm.slabKg += b.weightKg; }
      });
    });

    // 建筑面积估算：优先取每层板面积，其次取 storyMeta，其次取节点外包矩形面积
    var totalFloorAreaM2 = num(ctx.floorAreaM2, 0);
    var byStory = Object.keys(storyMap).map(function (k) { return storyMap[k]; }).sort(function (a, b) { return a.storyNo - b.storyNo; });
    if (totalFloorAreaM2 <= 0) {
      // 从板组件统计每层面积
      var slabAreaBySt = {};
      components.forEach(function (c) {
        if (c.category === "slab" && c.subType === "LB" && c.formworkM2 > 0) {
          slabAreaBySt[c.storyNo] = (slabAreaBySt[c.storyNo] || 0) + c.formworkM2;
        }
      });
      var bbAll = polyBBox((model.nodes || []).map(function (n) { var pt = getNodeCoords(n, topo.is3D); return { x: pt.x, y: pt.y }; }));
      var footprintM2 = (bbAll.lx > 0 && bbAll.ly > 0) ? (bbAll.lx * bbAll.ly) : (bbAll.lx > 0 ? bbAll.lx * 6.0 : 0);
      byStory.forEach(function (sb) {
        if (sb.storyNo === 0) { return; }
        if (sb.areaM2 <= 0) { sb.areaM2 = slabAreaBySt[sb.storyNo] || footprintM2; }
        totalFloorAreaM2 += sb.areaM2;
      });
    }

    byStory.forEach(function (sb) {
      sb.beamKg = Number(sb.beamKg.toFixed(2));
      sb.colKg = Number(sb.colKg.toFixed(2));
      sb.wallKg = Number(sb.wallKg.toFixed(2));
      sb.slabKg = Number(sb.slabKg.toFixed(2));
      sb.foundationKg = Number(sb.foundationKg.toFixed(2));
      sb.measureKg = Number(sb.measureKg.toFixed(2));
      sb.totalRebarKg = Number(sb.totalRebarKg.toFixed(2));
      sb.rebarKgPerM2 = sb.areaM2 > 0 ? Number((sb.totalRebarKg / sb.areaM2).toFixed(2)) : 0;
      sb.beamConcM3 = Number(sb.beamConcM3.toFixed(2));
      sb.colConcM3 = Number(sb.colConcM3.toFixed(2));
      sb.wallConcM3 = Number(sb.wallConcM3.toFixed(2));
      sb.slabConcM3 = Number(sb.slabConcM3.toFixed(2));
      sb.foundationConcM3 = Number(sb.foundationConcM3.toFixed(2));
      sb.totalConcM3 = Number(sb.totalConcM3.toFixed(2));
    });

    Object.keys(byCategory).forEach(function (ck) {
      var c = byCategory[ck];
      c.rebarKg = Number(c.rebarKg.toFixed(2));
      c.concM3 = Number(c.concM3.toFixed(2));
      c.pct = rebarTotalKg > 0 ? Number((c.rebarKg / rebarTotalKg * 100).toFixed(2)) : 0;
    });

    var byGradeDia = Object.keys(gradeDiaMap).map(function (k) {
      var g = gradeDiaMap[k];
      g.beamKg = Number(g.beamKg.toFixed(2));
      g.colKg = Number(g.colKg.toFixed(2));
      g.wallKg = Number(g.wallKg.toFixed(2));
      g.slabKg = Number(g.slabKg.toFixed(2));
      g.fndMeasureKg = Number(g.fndMeasureKg.toFixed(2));
      g.totalLenM = Number(g.totalLenM.toFixed(2));
      g.weightKg = Number(g.weightKg.toFixed(2));
      g.pct = rebarTotalKg > 0 ? Number((g.weightKg / rebarTotalKg * 100).toFixed(2)) : 0;
      return g;
    }).sort(function (a, b) {
      if (a.grade !== b.grade) { return a.grade < b.grade ? -1 : 1; }
      return a.dia - b.dia;
    });

    var quotaDefs = [
      { key: "HPB300_d_le_10", label: "现浇构件圆钢 d≤10 (HPB300)", weightKg: 0 },
      { key: "HRB400_d_le_10", label: "现浇构件螺纹钢 d≤10 (HRB400)", weightKg: 0 },
      { key: "HRB400_d_12_14", label: "现浇构件螺纹钢 d12~14 (HRB400)", weightKg: 0 },
      { key: "HRB400_d_16_25", label: "现浇构件螺纹钢 d16~25 (HRB400)", weightKg: 0 },
      { key: "HRB400_d_ge_28", label: "现浇构件螺纹钢 d≥28 (HRB400)", weightKg: 0 },
      { key: "HRB500_all",     label: "高强钢筋全直径 (HRB500)", weightKg: 0 }
    ];
    var qMap = {};
    quotaDefs.forEach(function (q) { qMap[q.key] = q; });
    byGradeDia.forEach(function (g) {
      var qk = g.grade === "HPB300" ? "HPB300_d_le_10" : (g.grade === "HRB500" ? "HRB500_all" : ("HRB400_" + g.band));
      if (qMap[qk]) { qMap[qk].weightKg += g.weightKg; }
    });
    var byQuotaBand = quotaDefs.filter(function (q) { return q.weightKg > 0; }).map(function (q) {
      return {
        key: q.key, label: q.label,
        weightKg: Number(q.weightKg.toFixed(2)),
        weightTon: Number((q.weightKg / 1000).toFixed(3)),
        pct: rebarTotalKg > 0 ? Number((q.weightKg / rebarTotalKg * 100).toFixed(2)) : 0
      };
    });

    var result = {
      version: VERSION,
      timestamp: new Date().toISOString(),
      cfg: cfg,
      priceCfg: priceCfg,
      totals: {
        floorAreaM2: Number(totalFloorAreaM2.toFixed(2)),
        rebarTotalKg: Number(rebarTotalKg.toFixed(2)),
        rebarTotalTon: Number((rebarTotalKg / 1000).toFixed(3)),
        rebarKgPerM2: totalFloorAreaM2 > 0 ? Number((rebarTotalKg / totalFloorAreaM2).toFixed(2)) : 0,
        measureRebarKg: Number(measureRebarKg.toFixed(2)),
        concNetVolM3: Number(concNetVolM3.toFixed(2)),
        concRawVolM3: Number(concRawVolM3.toFixed(2)),
        concM3PerM2: totalFloorAreaM2 > 0 ? Number((concNetVolM3 / totalFloorAreaM2).toFixed(3)) : 0,
        steelProfileKg: Number(steelProfileKg.toFixed(2)),
        formworkAreaM2: Number(formworkAreaM2.toFixed(2)),
        formworkCoeff: concNetVolM3 > 0 ? Number((formworkAreaM2 / concNetVolM3).toFixed(2)) : 0,
        couplersTotal: couplersTotal,
        weldsTotal: weldsTotal,
        couplersByDia: couplersByDia,
        weldsByDia: weldsByDia
      },
      byCategory: byCategory,
      byGradeDia: byGradeDia,
      byQuotaBand: byQuotaBand,
      byStory: byStory,
      concByGrade: concByGrade,
      components: components,
      indexByMemberId: indexByMemberId,
      indexByAreaId: indexByAreaId,
      warnings: warnings
    };

    var smTk = (typeof window !== "undefined" ? window.FrameSteelMulti : (typeof globalThis !== "undefined" ? globalThis.FrameSteelMulti : null)) || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
    if (smTk && typeof smTk.calcSteelTakeoff === "function" && ctx && ctx.model) {
      result.steelTakeoff = smTk.calcSteelTakeoff(ctx.model, ctx);
      if (result.steelTakeoff && result.steelTakeoff.hasSteel) {
        if (result.totals.floorAreaM2 <= 1 && result.steelTakeoff.floorAreaM2 > 1) {
          result.totals.floorAreaM2 = Number(result.steelTakeoff.floorAreaM2.toFixed(2));
        }
        // 同步精准实算钢材总重(含节点板)，修复旧版按矩形毛截面面积估算造成的偏大
        result.totals.steelProfileKg = Number((result.steelTakeoff.grossSteelTon * 1000).toFixed(2));
        // 若采用 twoWay 导荷未生成楼板壳单元，按组合/桁架楼承板实算补齐 C30 现浇层混凝土与附加楼板钢筋（楼承板作永久底模，不计木模）
        if (result.totals.concNetVolM3 < 0.5 && result.steelTakeoff.deckConcM3 > 0) {
          var dcM3 = result.steelTakeoff.deckConcM3;
          var dcRaw = Number((dcM3 * 1.015).toFixed(2));
          var dsRebar = result.steelTakeoff.deckSlabRebarKg || 0;
          result.totals.concNetVolM3 = dcM3;
          result.totals.concRawVolM3 = dcRaw;
          result.totals.concM3PerM2 = result.totals.floorAreaM2 > 0 ? Number((dcM3 / result.totals.floorAreaM2).toFixed(3)) : 0;
          result.byCategory.slab.concM3 = dcM3;
          result.concByGrade.C30 = dcM3;
          if (result.totals.rebarTotalKg < 1 && dsRebar > 0) {
            result.totals.rebarTotalKg = Number(dsRebar.toFixed(2));
            result.totals.rebarTotalTon = Number((dsRebar / 1000).toFixed(3));
            result.totals.rebarKgPerM2 = result.totals.floorAreaM2 > 0 ? Number((dsRebar / result.totals.floorAreaM2).toFixed(2)) : 0;
            result.byCategory.slab.rebarKg = Number(dsRebar.toFixed(2));
            result.byCategory.slab.pct = 100;
            result.byGradeDia.push({ grade: "HRB400", dia: 10, band: "d_le_10", weightKg: Number(dsRebar.toFixed(2)), pct: 100, lengthM: Number((dsRebar / 0.617).toFixed(1)) });
          }
        }
      }
    }
    result.budget = computeBudgetCost(result, priceCfg);
    // 分摊各层参考直接造价 (万元)
    var avgRebarPrice = result.totals.rebarTotalTon > 0 ? (result.budget.rebarCostYuan / result.totals.rebarTotalTon) : 4900;
    var avgConcPrice = result.totals.concNetVolM3 > 0 ? (result.budget.concCostYuan / result.totals.concNetVolM3) : 450;
    result.byStory.forEach(function (sb) {
      var estYuan = (sb.totalRebarKg / 1000) * avgRebarPrice + sb.totalConcM3 * avgConcPrice + sb.couplers * 10 + sb.welds * 4.5;
      sb.estCostWan = Number((estYuan / 10000).toFixed(2));
    });
    return result;
  }

  function compareTakeoffSchemes(baselineRes, currentRes) {
    if (!baselineRes || !currentRes) { return null; }
    function diffObj(a, b) {
      var d = Number((b - a).toFixed(3));
      var pct = Math.abs(a) > 1e-6 ? Number((d / a * 100).toFixed(2)) : 0;
      return { base: a, curr: b, diff: d, pct: pct };
    }
    var catKeys = ["beam", "col", "wall", "slab", "foundation", "measure"];
    var byCategory = {};
    catKeys.forEach(function (k) {
      byCategory[k] = {
        label: (currentRes.byCategory[k] || baselineRes.byCategory[k] || {}).label || k,
        rebarKg: diffObj(num(baselineRes.byCategory[k] && baselineRes.byCategory[k].rebarKg), num(currentRes.byCategory[k] && currentRes.byCategory[k].rebarKg)),
        concM3: diffObj(num(baselineRes.byCategory[k] && baselineRes.byCategory[k].concM3), num(currentRes.byCategory[k] && currentRes.byCategory[k].concM3))
      };
    });
    return {
      rebarTotalTon: diffObj(baselineRes.totals.rebarTotalTon, currentRes.totals.rebarTotalTon),
      rebarKgPerM2: diffObj(baselineRes.totals.rebarKgPerM2, currentRes.totals.rebarKgPerM2),
      concNetVolM3: diffObj(baselineRes.totals.concNetVolM3, currentRes.totals.concNetVolM3),
      couplersTotal: diffObj(baselineRes.totals.couplersTotal, currentRes.totals.couplersTotal),
      totalDirectWan: diffObj(baselineRes.budget.totalDirectWan, currentRes.budget.totalDirectWan),
      costPerM2Yuan: diffObj(baselineRes.budget.costPerM2Yuan, currentRes.budget.costPerM2Yuan),
      steelGrossTon: diffObj(baselineRes.steelTakeoff ? baselineRes.steelTakeoff.grossSteelTon : 0, currentRes.steelTakeoff ? currentRes.steelTakeoff.grossSteelTon : 0),
      steelKgPerM2: diffObj(baselineRes.steelTakeoff ? baselineRes.steelTakeoff.kgPerM2 : 0, currentRes.steelTakeoff ? currentRes.steelTakeoff.kgPerM2 : 0),
      steelConnTon: diffObj(baselineRes.steelTakeoff ? baselineRes.steelTakeoff.connAllowanceTon : 0, currentRes.steelTakeoff ? currentRes.steelTakeoff.connAllowanceTon : 0),
      hsBoltsTotal: diffObj(baselineRes.steelTakeoff && baselineRes.steelTakeoff.bolts ? baselineRes.steelTakeoff.bolts.hsTotal : 0, currentRes.steelTakeoff && currentRes.steelTakeoff.bolts ? currentRes.steelTakeoff.bolts.hsTotal : 0),
      byCategory: byCategory
    };
  }

  /* =========================================================================
   * 13. 矢量图形 SVG 渲染器 (单号钢筋简图 & 连续梁立面纵筋拆分排布图)
   * ========================================================================= */

  function renderBarShapeSVG(barItem, opts) {
    opts = opts || {};
    var w = num(opts.width, 130), h = num(opts.height, 34);
    var sc = (barItem && barItem.shapeCode) || "STRAIGHT";
    var lenTxt = barItem ? String(barItem.singleLenMm) : "";
    var stroke = opts.stroke || "#2563eb";
    var svgBody = "";

    if (sc === "BEND_BOTH_90") {
      svgBody = '<path d="M16,24 L16,10 L114,10 L114,24" fill="none" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<text x="65" y="27" font-size="9" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    } else if (sc === "BEND_BOTH_90_UP") {
      svgBody = '<path d="M16,10 L16,24 L114,24 L114,10" fill="none" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<text x="65" y="18" font-size="9" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    } else if (sc === "BEND_LEFT_90") {
      svgBody = '<path d="M18,24 L18,10 L116,10" fill="none" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<text x="68" y="25" font-size="9" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    } else if (sc === "BEND_RIGHT_90") {
      svgBody = '<path d="M14,10 L112,10 L112,24" fill="none" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<text x="62" y="25" font-size="9" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    } else if (sc === "STIRRUP_CLOSED") {
      var seg = barItem && barItem.shapeSegsMm && barItem.shapeSegsMm[0];
      var lbl = (seg && seg.label) || lenTxt;
      svgBody = '<rect x="34" y="6" width="62" height="22" rx="3" fill="none" stroke="' + stroke + '" stroke-width="2"/>'
        + '<path d="M34,11 L41,16 M39,6 L44,13" stroke="' + stroke + '" stroke-width="1.6"/>'
        + '<text x="65" y="20" font-size="8.5" text-anchor="middle" fill="currentColor">' + escHtml(lbl) + '</text>';
    } else if (sc === "STIRRUP_CIRC") {
      svgBody = '<circle cx="65" cy="17" r="11" fill="none" stroke="' + stroke + '" stroke-width="2"/>'
        + '<text x="65" y="20" font-size="8" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    } else if (sc === "TIE_135") {
      svgBody = '<path d="M24,11 L18,17 L112,17 L106,23" fill="none" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<text x="65" y="12" font-size="8.5" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    } else if (sc === "HANGER") {
      svgBody = '<path d="M12,10 L32,10 L46,24 L84,24 L98,10 L118,10" fill="none" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<text x="65" y="19" font-size="8.5" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    } else if (sc === "CHAIR") {
      svgBody = '<path d="M18,24 L36,24 L36,10 L94,10 L94,24 L112,24" fill="none" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<text x="65" y="23" font-size="8.5" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    } else {
      svgBody = '<line x1="12" y1="16" x2="118" y2="16" stroke="' + stroke + '" stroke-width="2" stroke-linecap="round"/>'
        + '<text x="65" y="29" font-size="9" text-anchor="middle" fill="currentColor">' + escHtml(lenTxt) + '</text>';
    }

    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 130 34" class="rt-bar-svg">' + svgBody + '</svg>';
  }

  function renderBeamSplitElevationSVG(compTakeoff, opts) {
    if (!compTakeoff || !compTakeoff.elevLayoutModel || !compTakeoff.elevLayoutModel.spans.length) {
      return "";
    }
    opts = opts || {};
    var W = num(opts.width, 760), H = num(opts.height, 175);
    var padX = 28, topY = 34, beamH = 56, botY = topY + beamH;
    var model = compTakeoff.elevLayoutModel;
    var spans = model.spans;
    var sups = model.supports;

    var totalLenMm = 0;
    sups.forEach(function (s) { totalLenMm += Math.max(200, s.hc || 300); });
    spans.forEach(function (sp) { totalLenMm += sp.lnMm; });
    if (totalLenMm <= 0) { return ""; }

    var scale = (W - 2 * padX) / totalLenMm;
    var parts = [];
    parts.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="var(--rt-svg-bg, #f8fafc)" stroke="var(--rt-border, #cbd5e1)" stroke-width="1"/>');

    // 计算支座与净跨的 X 坐标
    var supX = [], spanX = [];
    var curX = padX;
    for (var i = 0; i < spans.length; i++) {
      var sw = Math.max(200, sups[i].hc || 300) * scale;
      supX.push({ x1: curX, x2: curX + sw, w: sw, hc: sups[i].hc });
      curX += sw;
      var lw = spans[i].lnMm * scale;
      spanX.push({ x1: curX, x2: curX + lw, w: lw, ln: spans[i].lnMm });
      curX += lw;
    }
    var lastSw = Math.max(200, sups[spans.length].hc || 300) * scale;
    supX.push({ x1: curX, x2: curX + lastSw, w: lastSw, hc: sups[spans.length].hc });

    // 1. 绘制梁轮廓与支座柱
    parts.push('<rect x="' + supX[0].x1.toFixed(1) + '" y="' + topY + '" width="' + (supX[supX.length - 1].x2 - supX[0].x1).toFixed(1) + '" height="' + beamH + '" fill="rgba(148,163,184,0.14)" stroke="#64748b" stroke-width="1.2"/>');
    supX.forEach(function (sx, idx) {
      if (sx.hc > 0) {
        parts.push('<rect x="' + sx.x1.toFixed(1) + '" y="' + (topY - 14) + '" width="' + sx.w.toFixed(1) + '" height="' + (beamH + 46) + '" fill="rgba(100,116,139,0.22)" stroke="#475569" stroke-width="1"/>');
        parts.push('<text x="' + (sx.x1 + sx.w / 2).toFixed(1) + '" y="' + (botY + 44) + '" font-size="9" text-anchor="middle" fill="#64748b">支座' + (idx + 1) + '(' + sx.hc + ')</text>');
      }
    });

    // 2. 绘制各跨净跨尺寸与加密区阴影
    spanX.forEach(function (sp, idx) {
      var lnePx = Math.min(sp.w * 0.4, (Math.max(1.5 * spans[idx].hMm, 500)) * scale);
      parts.push('<rect x="' + sp.x1.toFixed(1) + '" y="' + topY + '" width="' + lnePx.toFixed(1) + '" height="' + beamH + '" fill="rgba(245,158,11,0.12)"/>');
      parts.push('<rect x="' + (sp.x2 - lnePx).toFixed(1) + '" y="' + topY + '" width="' + lnePx.toFixed(1) + '" height="' + beamH + '" fill="rgba(245,158,11,0.12)"/>');
      parts.push('<text x="' + (sp.x1 + sp.w / 2).toFixed(1) + '" y="' + (botY + 18) + '" font-size="10" text-anchor="middle" fill="#334155">ln=' + sp.ln + 'mm</text>');
    });

    // 3. 绘制通长筋、支座负筋截断点与下部纵筋
    (model.bars || []).forEach(function (b) {
      if (b.role === "top_through") {
        var xA = supX[b.sA].x1 + 3, xB = supX[b.sB + 1].x2 - 3;
        var yT = topY + 8;
        var dPath = (b.bendL ? ("M" + xA.toFixed(1) + "," + (yT + 14) + " L" + xA.toFixed(1) + "," + yT) : ("M" + xA.toFixed(1) + "," + yT))
          + " L" + xB.toFixed(1) + "," + yT
          + (b.bendR ? (" L" + xB.toFixed(1) + "," + (yT + 14)) : "");
        parts.push('<path d="' + dPath + '" fill="none" stroke="#2563eb" stroke-width="2.2"/>');
        parts.push('<text x="' + ((xA + xB) / 2).toFixed(1) + '" y="' + (topY - 4) + '" font-size="10" font-weight="600" text-anchor="middle" fill="#2563eb">通长 ' + escHtml(b.label) + '</text>');
      } else if (b.role === "end_neg") {
        var sp = spanX[b.spanIdx];
        var yN = topY + 16 + b.row * 8;
        if (b.side === "L") {
          var xEnd = sp.x1 + sp.w * b.extRatio;
          parts.push('<path d="M' + (supX[0].x1 + 5).toFixed(1) + ',' + (yN + 10) + ' L' + (supX[0].x1 + 5).toFixed(1) + ',' + yN + ' L' + xEnd.toFixed(1) + ',' + yN + '" fill="none" stroke="#dc2626" stroke-width="1.8"/>');
          parts.push('<text x="' + (xEnd + 2).toFixed(1) + '" y="' + (yN + 3) + '" font-size="8.5" fill="#dc2626">ln/' + Math.round(1 / b.extRatio) + ' ' + escHtml(b.label) + '</text>');
        } else {
          var xStart = sp.x2 - sp.w * b.extRatio;
          parts.push('<path d="M' + xStart.toFixed(1) + ',' + yN + ' L' + (supX[supX.length - 1].x2 - 5).toFixed(1) + ',' + yN + ' L' + (supX[supX.length - 1].x2 - 5).toFixed(1) + ',' + (yN + 10) + '" fill="none" stroke="#dc2626" stroke-width="1.8"/>');
          parts.push('<text x="' + (xStart - 2).toFixed(1) + '" y="' + (yN + 3) + '" font-size="8.5" text-anchor="end" fill="#dc2626">' + escHtml(b.label) + ' ln/' + Math.round(1 / b.extRatio) + '</text>');
        }
      } else if (b.role === "mid_neg") {
        var sx = supX[b.supIdx];
        var spL = spanX[b.supIdx - 1], spR = spanX[b.supIdx];
        var extPx = Math.max(spL.w, spR.w) * b.extRatio;
        var yM = topY + 16 + b.row * 8;
        parts.push('<line x1="' + (sx.x1 - extPx).toFixed(1) + '" y1="' + yM + '" x2="' + (sx.x2 + extPx).toFixed(1) + '" y2="' + yM + '" stroke="#dc2626" stroke-width="1.8"/>');
        parts.push('<text x="' + (sx.x1 + sx.w / 2).toFixed(1) + '" y="' + (yM - 2) + '" font-size="8.5" text-anchor="middle" fill="#dc2626">' + escHtml(b.label) + ' (ln/' + Math.round(1 / b.extRatio) + ')</text>');
      } else if (b.role === "bot_span") {
        var spB = spanX[b.spanIdx];
        var yB = botY - 8;
        parts.push('<line x1="' + (spB.x1 - 8).toFixed(1) + '" y1="' + yB + '" x2="' + (spB.x2 + 8).toFixed(1) + '" y2="' + yB + '" stroke="#059669" stroke-width="2"/>');
        parts.push('<text x="' + (spB.x1 + spB.w / 2).toFixed(1) + '" y="' + (yB - 4) + '" font-size="9.5" text-anchor="middle" fill="#059669">底筋 ' + escHtml(b.label) + '</text>');
      }
    });

    // 图例
    parts.push('<text x="' + padX + '" y="' + (H - 8) + '" font-size="9" fill="#64748b">图例：蓝色=上部通长筋 · 红色=支座负筋截断(ln/3,ln/4) · 绿色=跨内底筋 · 橙色底纹=箍筋加密区</text>');

    return '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 ' + W + ' ' + H + '" style="max-width:' + W + 'px;display:block;margin:8px 0">' + parts.join("") + '</svg>';
  }

  /* =========================================================================
   * 14. HTML 渲染器（单构件计算书嵌入 + 全楼 5-Tab 预算工作台）
   * ========================================================================= */

  function renderColumnLayoutSVG(compTakeoff, opts) {
    opts = opts || {};
    var W = num(opts.width, 540), H = num(opts.height, 185);
    var parts = [];
    parts.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="var(--rt-svg-bg, #f8fafc)" stroke="var(--rt-border, #cbd5e1)" stroke-width="1"/>');
    // 左侧立面简图：基础插筋 + 层间柱身 + 顶层锚固
    parts.push('<rect x="44" y="28" width="58" height="118" fill="rgba(148,163,184,0.16)" stroke="#64748b" stroke-width="1.2"/>');
    parts.push('<rect x="24" y="146" width="98" height="22" fill="rgba(100,116,139,0.22)" stroke="#475569" stroke-width="1"/>');
    parts.push('<text x="73" y="161" font-size="9" text-anchor="middle" fill="#475569">基础 / 下层支座</text>');
    parts.push('<rect x="44" y="28" width="58" height="26" fill="rgba(245,158,11,0.14)"/>');
    parts.push('<rect x="44" y="114" width="58" height="32" fill="rgba(245,158,11,0.14)"/>');
    // 纵筋线条
    var isCornerOrEdge = (compTakeoff.topRole === "corner" || (compTakeoff.topRole || "").indexOf("edge") === 0);
    parts.push('<path d="M53,160 L53,34 L' + (isCornerOrEdge ? '138' : '68') + ',34" fill="none" stroke="#dc2626" stroke-width="2"/>');
    parts.push('<path d="M93,160 L93,34 L79,34" fill="none" stroke="#2563eb" stroke-width="2"/>');
    parts.push('<text x="73" y="20" font-size="10" font-weight="600" text-anchor="middle" fill="#334155">' + escHtml(compTakeoff.code) + ' 立面锚固 (' + escHtml(compTakeoff.topRole || "标准层") + ')</text>');
    if (isCornerOrEdge) {
      parts.push('<text x="142" y="38" font-size="9" fill="#dc2626">外侧筋 1.5labE</text>');
    }
    // 右侧截面复合箍拆解图
    var cx = 370, cy = 94, rw = 96, rh = 96;
    parts.push('<rect x="' + (cx - rw / 2) + '" y="' + (cy - rh / 2) + '" width="' + rw + '" height="' + rh + '" fill="rgba(148,163,184,0.12)" stroke="#64748b" stroke-width="1.2"/>');
    parts.push('<rect x="' + (cx - rw / 2 + 10) + '" y="' + (cy - rh / 2 + 10) + '" width="' + (rw - 20) + '" height="' + (rh - 20) + '" rx="3" fill="none" stroke="#2563eb" stroke-width="2"/>');
    var hasInner = (compTakeoff.bars || []).some(function (b) { return b.role === "col_stirrup_inner"; });
    if (hasInner) {
      parts.push('<rect x="' + (cx - 16) + '" y="' + (cy - rh / 2 + 10) + '" width="32" height="' + (rh - 20) + '" rx="2" fill="none" stroke="#059669" stroke-width="1.6" stroke-dasharray="4 2"/>');
    }
    // 角筋点
    [[cx - 38, cy - 38], [cx + 38, cy - 38], [cx - 38, cy + 38], [cx + 38, cy + 38]].forEach(function (pt) {
      parts.push('<circle cx="' + pt[0] + '" cy="' + pt[1] + '" r="3.5" fill="#dc2626"/>');
    });
    parts.push('<text x="' + cx + '" y="24" font-size="10" font-weight="600" text-anchor="middle" fill="#334155">截面配筋与复合箍 (' + escHtml(compTakeoff.dimText) + ')</text>');
    parts.push('<text x="' + cx + '" y="164" font-size="9" text-anchor="middle" fill="#64748b">蓝=外封闭大箍 · 绿=复合内小箍 · 红=纵筋</text>');
    return '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 ' + W + ' ' + H + '" style="max-width:' + W + 'px;display:block;margin:6px 0">' + parts.join("") + '</svg>';
  }

  function renderWallLayoutSVG(compTakeoff, opts) {
    opts = opts || {};
    var W = num(opts.width, 540), H = num(opts.height, 175);
    var parts = [];
    parts.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="var(--rt-svg-bg, #f8fafc)" stroke="var(--rt-border, #cbd5e1)" stroke-width="1"/>');
    parts.push('<rect x="34" y="30" width="472" height="110" fill="rgba(148,163,184,0.12)" stroke="#64748b" stroke-width="1.2"/>');
    // 左右暗柱区
    parts.push('<rect x="34" y="30" width="76" height="110" fill="rgba(220,38,38,0.12)" stroke="#dc2626" stroke-width="1.2"/>');
    parts.push('<rect x="430" y="30" width="76" height="110" fill="rgba(220,38,38,0.12)" stroke="#dc2626" stroke-width="1.2"/>');
    parts.push('<text x="72" y="88" font-size="10" font-weight="600" text-anchor="middle" fill="#dc2626">YBZ/GBZ</text>');
    parts.push('<text x="468" y="88" font-size="10" font-weight="600" text-anchor="middle" fill="#dc2626">YBZ/GBZ</text>');
    // 净墙身分布筋网格
    for (var x = 132; x <= 410; x += 28) {
      parts.push('<line x1="' + x + '" y1="32" x2="' + x + '" y2="138" stroke="#2563eb" stroke-width="1.2" opacity="0.7"/>');
    }
    for (var y = 46; y <= 130; y += 22) {
      parts.push('<line x1="38" y1="' + y + '" x2="502" y2="' + y + '" stroke="#059669" stroke-width="1.2" opacity="0.75"/>');
    }
    parts.push('<text x="270" y="20" font-size="10" font-weight="600" text-anchor="middle" fill="#334155">' + escHtml(compTakeoff.code) + ' 边缘构件暗柱 + 净墙身分布筋分区图 (' + escHtml(compTakeoff.dimText) + ')</text>');
    parts.push('<text x="270" y="160" font-size="9" text-anchor="middle" fill="#64748b">红区=端点去重边缘构件(lc) · 蓝线=净墙身竖向分布筋(L_web) · 绿线=通长水平分布筋</text>');
    return '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 ' + W + ' ' + H + '" style="max-width:' + W + 'px;display:block;margin:6px 0">' + parts.join("") + '</svg>';
  }

  function renderSlabLayoutSVG(compTakeoff, opts) {
    opts = opts || {};
    var W = num(opts.width, 540), H = num(opts.height, 175);
    var parts = [];
    parts.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="var(--rt-svg-bg, #f8fafc)" stroke="var(--rt-border, #cbd5e1)" stroke-width="1"/>');
    parts.push('<rect x="60" y="30" width="420" height="110" fill="rgba(148,163,184,0.10)" stroke="#475569" stroke-width="1.5"/>');
    // 板底双向受力筋
    parts.push('<line x1="72" y1="86" x2="468" y2="86" stroke="#059669" stroke-width="2"/>');
    parts.push('<line x1="270" y1="40" x2="270" y2="132" stroke="#059669" stroke-width="2"/>');
    // 四周支座负筋
    parts.push('<path d="M54,60 L150,60 M486,60 L390,60" stroke="#dc2626" stroke-width="2.2"/>');
    parts.push('<path d="M180,24 L180,72 M360,146 L360,102" stroke="#dc2626" stroke-width="2.2"/>');
    parts.push('<text x="270" y="20" font-size="10" font-weight="600" text-anchor="middle" fill="#334155">' + escHtml(compTakeoff.code) + ' 板底双向正筋与支座负筋排布简图 (' + escHtml(compTakeoff.dimText) + ')</text>');
    parts.push('<text x="270" y="160" font-size="9" text-anchor="middle" fill="#64748b">绿线=板底X/Y向受力正筋 · 红线=跨梁合并去重支座负筋与分布筋</text>');
    return '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 ' + W + ' ' + H + '" style="max-width:' + W + 'px;display:block;margin:6px 0">' + parts.join("") + '</svg>';
  }

  function renderComponentLayoutSVG(compTakeoff, opts) {
    if (!compTakeoff) { return ""; }
    if (compTakeoff.category === "beam") { return renderBeamSplitElevationSVG(compTakeoff, opts); }
    if (compTakeoff.category === "col") { return renderColumnLayoutSVG(compTakeoff, opts); }
    if (compTakeoff.category === "wall") { return renderWallLayoutSVG(compTakeoff, opts); }
    return renderSlabLayoutSVG(compTakeoff, opts);
  }

  function renderBarDerivationHTML(barItem, compTakeoff, takeoffRes) {
    if (!barItem || !compTakeoff) { return ""; }
    var cfg = (takeoffRes && takeoffRes.cfg) || defaultConfig();
    var anc = lookupAnchorage(compTakeoff.concGrade || "C30", barItem.grade, barItem.dia, compTakeoff.seismicId || "g2", cfg);
    return '<div class="rt-deriv-card">'
      + '<div class="rt-deriv-title">🔍 22G101 锚固与算式白盒拆解 · #' + barItem.barNo + ' ' + escHtml(barItem.roleLabel) + ' (' + escHtml(barItem.specText) + ')</div>'
      + '<div class="rt-deriv-row"><b>规范查表参数：</b>' + escHtml(anc.concGrade) + ' + ' + escHtml(anc.rebarGrade) + ' + d=' + anc.dia + 'mm (' + escHtml(compTakeoff.seismicId || "g2") + ') → '
      + 'l<sub>ab</sub>=' + anc.kLab + 'd=' + anc.lab + 'mm · l<sub>abE</sub>=l<sub>aE</sub>=' + anc.kLabE + 'd=' + anc.laE + 'mm · 0.4l<sub>abE</sub>=' + Math.round(0.4 * anc.labE) + 'mm · l<sub>lE</sub>=' + anc.llE + 'mm</div>'
      + '<div class="rt-deriv-row"><b>长度口径：</b>' + (cfg.lengthMode === "budget_outer" ? "外皮预算长度（广联达GTJ默认，弯曲调整值=0）" : ("翻样中心线长度（扣弯曲调整值 -" + barItem.bendDeductMm + "mm）")) + '</div>'
      + '<div class="rt-deriv-row"><b>详细中文算式：</b>' + escHtml(barItem.formula) + '</div>'
      + '<div class="rt-deriv-row"><b>图集依据：</b>' + escHtml(barItem.clause) + ' · 单长 <b>' + fmtInt(barItem.singleLenMm) + 'mm</b> × ' + barItem.count + '根 = ' + fmtN(barItem.totalLenM, 3) + 'm × ' + barItem.unitWeightKgM + 'kg/m = <b>' + fmtN(barItem.weightKg, 3) + 'kg</b></div>'
      + '</div>';
  }

  function renderComponentTakeoffHTML(compTakeoff, opts) {
    if (!compTakeoff) { return ""; }
    opts = opts || {};
    var elevSvg = (compTakeoff.category === "beam") ? renderBeamSplitElevationSVG(compTakeoff) : "";
    var rowsHtml = (compTakeoff.bars || []).map(function (b) {
      return '<tr>'
        + '<td style="text-align:center">#' + b.barNo + '</td>'
        + '<td><b>' + escHtml(b.roleLabel) + '</b><div class="rt-formula">↳ 计算式：' + escHtml(b.formula) + '</div><div class="rt-clause">↳ 依据：' + escHtml(b.clause) + (b.couplers ? (' · 套筒 ' + b.couplers + '个') : '') + (b.welds ? (' · 电渣焊 ' + b.welds + '个') : '') + '</div></td>'
        + '<td style="text-align:center">' + escHtml(b.specText) + '</td>'
        + '<td style="text-align:center">' + renderBarShapeSVG(b) + '</td>'
        + '<td style="text-align:right">' + fmtInt(b.singleLenMm) + '</td>'
        + '<td style="text-align:right">' + fmtInt(b.count) + '</td>'
        + '<td style="text-align:right">' + fmtN(b.totalLenM, 2) + '</td>'
        + '<td style="text-align:right"><b>' + fmtN(b.weightKg, 2) + '</b></td>'
        + '</tr>';
    }).join("");

    return '<div class="rt-comp-box">'
      + '<div class="rt-comp-head">'
      + '<div><b>' + escHtml(compTakeoff.storyLabel + " · " + compTakeoff.code) + '</b> (' + escHtml(compTakeoff.dimText) + ', ' + escHtml(compTakeoff.concGrade) + ')</div>'
      + '<div class="rt-comp-kpis">钢筋 <b>' + fmtN(compTakeoff.rebarTotalKg, 2) + ' kg</b> · 砼净量 <b>' + fmtN(compTakeoff.concNetVolM3, 2) + ' m³</b>'
      + (compTakeoff.couplersTotal ? (' · 套筒 <b>' + compTakeoff.couplersTotal + ' 个</b>') : '')
      + (compTakeoff.weldsTotal ? (' · 电渣焊 <b>' + compTakeoff.weldsTotal + ' 个</b>') : '')
      + '</div></div>'
      + (compTakeoff.pingfaSummary ? ('<div class="rt-pingfa-line">平法：' + escHtml(compTakeoff.pingfaSummary) + '</div>') : '')
      + elevSvg
      + '<table class="rt-tbl"><thead><tr>'
      + '<th style="width:42px">编号</th><th>钢筋部位与中文计算式</th><th style="width:76px">规格</th><th style="width:136px">钢筋简图</th>'
      + '<th style="width:68px">单长(mm)</th><th style="width:52px">根数</th><th style="width:70px">总长(m)</th><th style="width:72px">重量(kg)</th>'
      + '</tr></thead><tbody>' + rowsHtml + '</tbody></table>'
      + '</div>';
  }

  function renderWorkspaceHTML(takeoffRes, uiState) {
    uiState = uiState || {};
    var activeTab = uiState.activeTab || "overview";
    var searchQ = String(uiState.search || "").trim().toLowerCase();
    var selectedCompId = uiState.selectedCompId || (takeoffRes.components[0] && takeoffRes.components[0].compId) || "";
    var baselineRes = uiState.baselineRes || null;
    var tot = takeoffRes.totals;
    var bud = takeoffRes.budget;
    var cfg = takeoffRes.cfg;
    var pCfg = bud.priceCfg;

    var kpiHtml = '<div class="rt-kpi-grid">'
      + '<div class="rt-kpi"><div class="rt-kpi-lbl">全楼钢筋总净重</div><div class="rt-kpi-val">' + fmtN(tot.rebarTotalTon, 2) + ' <small>t</small></div><div class="rt-kpi-sub">梁' + fmtN(takeoffRes.byCategory.beam.pct, 0) + '% · 柱' + fmtN(takeoffRes.byCategory.col.pct, 0) + '% · 墙' + fmtN(takeoffRes.byCategory.wall.pct, 0) + '% · 板' + fmtN(takeoffRes.byCategory.slab.pct, 0) + '%</div></div>'
      + '<div class="rt-kpi"><div class="rt-kpi-lbl">单方含钢量</div><div class="rt-kpi-val">' + fmtN(tot.rebarKgPerM2, 2) + ' <small>kg/m²</small></div><div class="rt-kpi-sub">建筑面积 ' + fmtN(tot.floorAreaM2, 1) + ' m² · 措施筋 ' + fmtN(tot.measureRebarKg, 0) + ' kg</div></div>'
      + '<div class="rt-kpi"><div class="rt-kpi-lbl">混凝土净体积</div><div class="rt-kpi-val">' + fmtN(tot.concNetVolM3, 1) + ' <small>m³</small></div><div class="rt-kpi-sub">折算厚 ' + fmtN(tot.concM3PerM2, 3) + ' m · 扣重叠 ' + fmtN(Math.max(0, tot.concRawVolM3 - tot.concNetVolM3), 1) + ' m³</div></div>'
      + '<div class="rt-kpi"><div class="rt-kpi-lbl">机械套筒 / 电渣焊</div><div class="rt-kpi-val">' + fmtInt(tot.couplersTotal) + ' <small>个</small> / ' + fmtInt(tot.weldsTotal) + ' <small>个</small></div><div class="rt-kpi-sub">定尺 ' + (cfg.stockLengthHorizMm / 1000) + 'm · 水平≥C' + cfg.horizMechMinDia + '套筒</div></div>'
      + '<div class="rt-kpi rt-kpi-accent"><div class="rt-kpi-lbl">主体直接工程总造价</div><div class="rt-kpi-val">¥ ' + fmtN(bud.totalDirectWan, 2) + ' <small>万元</small></div><div class="rt-kpi-sub">单方 ' + fmtN(bud.costPerM2Yuan, 1) + ' 元/m² (钢筋' + bud.rebarSharePct + '% · 砼' + bud.concSharePct + '%)</div></div>'
      + '</div>';

    var tabs = [
      { id: "overview", label: "1. 预算造价与总览" },
      { id: "gradeDia", label: "2. 钢筋规格汇总表(广联达对量)" },
      { id: "byStory",  label: "3. 分层·分构件含钢量" },
      { id: "details",  label: "4. 构件钢筋拆分与计算式" },
      { id: "compare",  label: "5. 方案对比" + (baselineRes ? " ●" : "") }
    ];
    var tabBarHtml = '<div class="rt-tabs">' + tabs.map(function (t) {
      return '<button type="button" class="rt-tab' + (activeTab === t.id ? ' active' : '') + '" data-rt-tab="' + t.id + '">' + escHtml(t.label) + '</button>';
    }).join("") + '</div>';

    var bodyHtml = "";
    if (activeTab === "overview") {
      var priceRows = bud.lineItems.map(function (it) {
        return '<tr' + (it.excluded ? ' style="opacity:0.55"' : '') + '>'
          + '<td>' + escHtml(it.group) + '</td>'
          + '<td>' + escHtml(it.label) + '</td>'
          + '<td style="text-align:center">' + escHtml(it.unit) + '</td>'
          + '<td style="text-align:right">' + fmtN(it.netQty, it.unit === "个" ? 0 : 2) + '</td>'
          + '<td style="text-align:right">' + fmtN(it.billedQty, it.unit === "个" ? 0 : 2) + '</td>'
          + '<td style="text-align:right"><input type="number" step="any" class="rt-price-in" data-rt-price="' + escHtml(it.key) + '" value="' + it.unitPrice + '" /></td>'
          + '<td style="text-align:right"><b>¥ ' + fmtN(it.amountYuan, 0) + '</b></td>'
          + '</tr>';
      }).join("");

      bodyHtml = '<div class="rt-sec-bar">'
        + '<div><b>主体结构直接工程费预算表</b>（修改右侧综合单价毫秒级刷新合价）</div>'
        + '<div class="rt-sec-actions">'
        + '<label><input type="checkbox" data-rt-pcfg="includeFormwork"' + (pCfg.includeFormwork ? ' checked' : '') + '/> 含模板参考费</label>'
        + '<label>钢筋损耗% <input type="number" step="0.5" min="0" max="10" style="width:54px" data-rt-pcfg="rebarLossPct" value="' + pCfg.rebarLossPct + '"/></label>'
        + '<label>砼损耗% <input type="number" step="0.5" min="0" max="10" style="width:54px" data-rt-pcfg="concLossPct" value="' + pCfg.concLossPct + '"/></label>'
        + '<button type="button" class="rt-btn-sm" data-rt-preset="all_in">综合全费单价</button>'
        + '<button type="button" class="rt-btn-sm" data-rt-preset="material_only">纯主材市场价</button>'
        + '</div></div>'
        + '<table class="rt-tbl"><thead><tr><th>计价大类</th><th>定额分档子项</th><th>单位</th><th>净工程量</th><th>含损耗量</th><th style="width:110px">综合单价(元)</th><th style="width:120px">合价(元)</th></tr></thead>'
        + '<tbody>' + priceRows + '</tbody>'
        + '<tfoot><tr><td colspan="6" style="text-align:right"><b>主体结构直接工程费合计</b></td><td style="text-align:right"><b>¥ ' + fmtN(bud.totalDirectYuan, 0) + ' (' + fmtN(bud.totalDirectWan, 2) + ' 万元)</b></td></tr></tfoot></table>';
    } else if (activeTab === "gradeDia") {
      var gdRows = takeoffRes.byGradeDia.map(function (g) {
        return '<tr><td>' + escHtml(g.grade) + ' (' + escHtml(g.tag) + ')</td><td style="text-align:center">' + g.tag + g.dia + '</td>'
          + '<td style="text-align:right">' + fmtN(g.totalLenM, 2) + '</td>'
          + '<td style="text-align:right">' + fmtN(g.weightKg, 2) + '</td>'
          + '<td style="text-align:right"><b>' + fmtN(g.weightKg / 1000, 3) + '</b></td>'
          + '<td style="text-align:right">' + fmtInt(g.couplers) + '</td>'
          + '<td style="text-align:right">' + fmtInt(g.welds) + '</td></tr>';
      }).join("");
      bodyHtml = '<div class="rt-sec-bar"><b>按钢筋级别 × 直径汇总表（对标广联达 GTJ 钢筋汇总表）</b></div>'
        + '<table class="rt-tbl"><thead><tr><th>钢筋牌号</th><th>规格</th><th>总长度(m)</th><th>总净重(kg)</th><th>总净重(t)</th><th>套筒(个)</th><th>电渣焊(个)</th></tr></thead>'
        + '<tbody>' + gdRows + '</tbody>'
        + '<tfoot><tr><td colspan="3"><b>合计</b></td><td style="text-align:right"><b>' + fmtN(tot.rebarTotalKg, 2) + '</b></td><td style="text-align:right"><b>' + fmtN(tot.rebarTotalTon, 3) + '</b></td><td style="text-align:right"><b>' + fmtInt(tot.couplersTotal) + '</b></td><td style="text-align:right"><b>' + fmtInt(tot.weldsTotal) + '</b></td></tr></tfoot></table>';
    } else if (activeTab === "byStory") {
      var stRows = takeoffRes.byStory.map(function (s) {
        return '<tr><td><b>' + escHtml(s.label) + '</b></td><td style="text-align:right">' + fmtN(s.areaM2, 1) + '</td>'
          + '<td style="text-align:right">' + fmtN(s.beamKg, 1) + '</td><td style="text-align:right">' + fmtN(s.colKg, 1) + '</td>'
          + '<td style="text-align:right">' + fmtN(s.wallKg, 1) + '</td><td style="text-align:right">' + fmtN(s.slabKg, 1) + '</td>'
          + '<td style="text-align:right">' + fmtN(s.measureKg, 1) + '</td><td style="text-align:right"><b>' + fmtN(s.totalRebarKg, 1) + '</b></td>'
          + '<td style="text-align:right"><b>' + fmtN(s.rebarKgPerM2, 2) + '</b></td><td style="text-align:right">' + fmtN(s.totalConcM3, 2) + '</td></tr>';
      }).join("");
      bodyHtml = '<div class="rt-sec-bar"><b>分楼层 · 分构件钢筋与混凝土净用量统计表</b></div>'
        + '<table class="rt-tbl"><thead><tr><th>楼层</th><th>面积(m²)</th><th>梁(kg)</th><th>柱(kg)</th><th>剪力墙(kg)</th><th>楼板(kg)</th><th>措施筋(kg)</th><th>总钢筋(kg)</th><th>含钢量(kg/m²)</th><th>砼净量(m³)</th></tr></thead>'
        + '<tbody>' + stRows + '</tbody></table>';
    } else if (activeTab === "details") {
      var filtered = takeoffRes.components.filter(function (c) {
        if (!searchQ) { return true; }
        return (c.code + " " + c.storyLabel + " " + c.subType + " " + c.dimText).toLowerCase().indexOf(searchQ) >= 0;
      });
      var selComp = filtered.find(function (c) { return c.compId === selectedCompId; }) || filtered[0] || null;
      var treeHtml = filtered.map(function (c) {
        var act = selComp && selComp.compId === c.compId;
        return '<div class="rt-tree-item' + (act ? ' active' : '') + '" data-rt-comp="' + escHtml(c.compId) + '">'
          + '<span>' + escHtml(c.storyLabel + ' · ' + c.code) + '</span>'
          + '<span class="rt-tree-wt">' + fmtN(c.rebarTotalKg, 1) + ' kg</span></div>';
      }).join("");
      var locateBtn = (selComp && ((selComp.memberIds && selComp.memberIds.length) || (selComp.areaIds && selComp.areaIds.length)))
        ? '<button type="button" class="rt-btn-sm" data-rt-locate="' + escHtml(selComp.compId) + '">🎯 在三维/平面图中高亮定位</button>'
        : '';
      bodyHtml = '<div class="rt-split-pane">'
        + '<div class="rt-tree-col"><input type="text" class="rt-search" data-rt-search placeholder="🔍 搜索编号/楼层/类型..." value="' + escHtml(uiState.search || "") + '"/>'
        + '<div class="rt-tree-list">' + (treeHtml || '<div class="rt-empty">无匹配构件</div>') + '</div></div>'
        + '<div class="rt-detail-col">'
        + (selComp ? ('<div style="display:flex;justify-content:flex-end;margin-bottom:6px">' + locateBtn + '</div>' + renderComponentTakeoffHTML(selComp)) : '<div class="rt-empty">请选择左侧构件查看 22G101 钢筋拆分与计算式</div>')
        + '</div></div>';
    } else if (activeTab === "compare") {
      if (!baselineRes) {
        bodyHtml = '<div class="rt-empty" style="padding:36px">尚未锁定对比基准方案。请点击右上角 <b>「📌 锁为对比基准」</b>，然后修改截面、配筋或算量规则，即可在此实时对比两套方案的用钢量与造价增减。</div>';
      } else {
        var cmp = compareTakeoffSchemes(baselineRes, takeoffRes);
        function cmpRow(lbl, dObj, unit) {
          var cls = dObj.diff > 0 ? "rt-diff-up" : (dObj.diff < 0 ? "rt-diff-dn" : "");
          var sign = dObj.diff > 0 ? "+" : "";
          return '<tr><td>' + escHtml(lbl) + '</td><td style="text-align:right">' + fmtN(dObj.base, 2) + ' ' + unit + '</td>'
            + '<td style="text-align:right">' + fmtN(dObj.curr, 2) + ' ' + unit + '</td>'
            + '<td style="text-align:right" class="' + cls + '"><b>' + sign + fmtN(dObj.diff, 2) + ' ' + unit + ' (' + sign + fmtN(dObj.pct, 1) + '%)</b></td></tr>';
        }
        bodyHtml = '<div class="rt-sec-bar"><b>方案用钢量与主体造价对比（当前方案 vs. 已锁定基准）</b></div>'
          + '<table class="rt-tbl"><thead><tr><th>对比指标</th><th>基准方案</th><th>当前方案</th><th>增减变化</th></tr></thead><tbody>'
          + cmpRow("全楼钢筋总净重", cmp.rebarTotalTon, "t")
          + cmpRow("单方含钢量", cmp.rebarKgPerM2, "kg/m²")
          + cmpRow("混凝土净体积", cmp.concNetVolM3, "m³")
          + cmpRow("直螺纹套筒总数", cmp.couplersTotal, "个")
          + cmpRow("主体直接工程总造价", cmp.totalDirectWan, "万元")
          + cmpRow("主体单方直接造价", cmp.costPerM2Yuan, "元/m²")
          + '</tbody></table>';
      }
    }

    var warnHtml = (takeoffRes.warnings && takeoffRes.warnings.length)
      ? '<div class="rt-warn-box">⚠ 构造提示（' + takeoffRes.warnings.length + '条）：' + escHtml(takeoffRes.warnings.slice(0, 3).join("；")) + '</div>'
      : '';

    return kpiHtml + warnHtml + tabBarHtml + '<div class="rt-tab-body">' + bodyHtml + '</div>';
  }

  /* =========================================================================
   * 15. 多工作表 Excel (SpreadsheetML .xls) / CSV / 独立 HTML 手册导出器
   * ========================================================================= */

  function exportExcelXML(takeoffRes, opts) {
    opts = opts || {};
    function cell(v, type) {
      var t = type || (typeof v === "number" && isFinite(v) ? "Number" : "String");
      return '<Cell><Data ss:Type="' + t + '">' + escXml(v) + '</Data></Cell>';
    }
    function row(cells) { return '<Row>' + cells.join("") + '</Row>'; }
    function sheet(name, rows) {
      return '<Worksheet ss:Name="' + escXml(name) + '"><Table>' + rows.join("") + '</Table></Worksheet>';
    }

    // Sheet 1: 预算造价总表
    var s1 = [row([cell("计价大类"), cell("定额分档子项"), cell("单位"), cell("净工程量"), cell("含损耗量"), cell("综合单价(元)"), cell("合价(元)")])];
    (takeoffRes.budget.lineItems || []).forEach(function (it) {
      s1.push(row([cell(it.group), cell(it.label), cell(it.unit), cell(it.netQty, "Number"), cell(it.billedQty, "Number"), cell(it.unitPrice, "Number"), cell(it.amountYuan, "Number")]));
    });
    s1.push(row([cell("合计"), cell("主体直接工程费"), cell("元"), cell(""), cell(""), cell(""), cell(takeoffRes.budget.totalDirectYuan, "Number")]));

    // Sheet 2: 钢筋规格汇总表
    var s2 = [row([cell("钢筋牌号"), cell("直径(mm)"), cell("总长度(m)"), cell("总净重(kg)"), cell("总净重(t)"), cell("机械套筒(个)"), cell("电渣焊(个)")])];
    (takeoffRes.byGradeDia || []).forEach(function (g) {
      s2.push(row([cell(g.grade), cell(g.dia, "Number"), cell(g.totalLenM, "Number"), cell(g.weightKg, "Number"), cell(Number((g.weightKg / 1000).toFixed(3)), "Number"), cell(g.couplers, "Number"), cell(g.welds, "Number")]));
    });

    // Sheet 3: 分层分构件表
    var s3 = [row([cell("楼层"), cell("面积(m²)"), cell("梁(kg)"), cell("柱(kg)"), cell("剪力墙(kg)"), cell("楼板(kg)"), cell("措施筋(kg)"), cell("总钢筋(kg)"), cell("含钢量(kg/m²)"), cell("砼净量(m³)")])];
    (takeoffRes.byStory || []).forEach(function (st) {
      s3.push(row([cell(st.label), cell(st.areaM2, "Number"), cell(st.beamKg, "Number"), cell(st.colKg, "Number"), cell(st.wallKg, "Number"), cell(st.slabKg, "Number"), cell(st.measureKg, "Number"), cell(st.totalRebarKg, "Number"), cell(st.rebarKgPerM2, "Number"), cell(st.totalConcM3, "Number")]));
    });

    // Sheet 4: 构件计算式明细表
    var s4 = [row([cell("楼层"), cell("构件编号"), cell("截面尺寸"), cell("钢筋部位"), cell("规格"), cell("单长(mm)"), cell("根数"), cell("总长(m)"), cell("重量(kg)"), cell("套筒"), cell("电渣焊"), cell("规范依据"), cell("中文计算式")])];
    (takeoffRes.components || []).forEach(function (c) {
      (c.bars || []).forEach(function (b) {
        s4.push(row([
          cell(c.storyLabel), cell(c.code), cell(c.dimText), cell(b.roleLabel), cell(b.specText),
          cell(b.singleLenMm, "Number"), cell(b.count, "Number"), cell(b.totalLenM, "Number"), cell(b.weightKg, "Number"),
          cell(b.couplers, "Number"), cell(b.welds, "Number"), cell(b.clause), cell(b.formula)
        ]));
      });
    });

    return '<?xml version="1.0" encoding="UTF-8"?>\n'
      + '<?mso-application progid="Excel.Sheet"?>\n'
      + '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">'
      + sheet("预算造价总表", s1)
      + sheet("钢筋规格汇总表", s2)
      + sheet("分层分构件表", s3)
      + sheet("构件计算式明细表", s4)
      + (function () {
          var st = takeoffRes && takeoffRes.steelTakeoff;
          if (!st || !st.hasSteel) { return ""; }
          var s5 = [row([cell("类别"), cell("材质"), cell("截面规格"), cell("根数"), cell("轴线长(m)"), cell("扣减净长(m)"), cell("净重(t)"), cell("防火面积(m²)")])];
          (st.bySection || []).forEach(function (sec) {
            s5.push(row([cell(sec.catName), cell(sec.grade), cell(sec.secStr), cell(sec.count, "Number"), cell(Number(sec.totalClLenM.toFixed(2)), "Number"), cell(Number(sec.totalNetLenM.toFixed(2)), "Number"), cell(Number((sec.netWeightKg / 1000).toFixed(3)), "Number"), cell(Number(sec.fireAreaM2.toFixed(2)), "Number")]));
          });
          s5.push(row([cell("---"), cell("节点明细"), cell("节点类型"), cell("数量"), cell("高强螺栓/锚栓"), cell("实算重(kg)"), cell("实算重(t)"), cell("占比%")]));
          var cb = st.connBreakdown || {};
          Object.keys(cb).forEach(function (k) {
            var it = cb[k];
            if (!it || it.weightKg <= 0) { return; }
            var pct = st.netSteelTon > 0 ? Number(((it.weightKg / 1000) / st.netSteelTon * 100).toFixed(2)) : 0;
            s5.push(row([cell(it.code), cell("节点板"), cell(it.name), cell(it.count, "Number"), cell(it.boltCount || it.anchorCount || 0, "Number"), cell(Number(it.weightKg.toFixed(1)), "Number"), cell(Number((it.weightKg / 1000).toFixed(3)), "Number"), cell(pct, "Number")]));
          });
          var s6 = [row([cell("紧固件规格"), cell("梁柱栓焊(套)"), cell("主次梁铰接(套)"), cell("支撑节点(套)"), cell("柱拼接(套)"), cell("净数量(套)"), cell("含2%损耗(套)")])];
          ((st.bolts && st.bolts.hsByDia) || []).forEach(function (b) {
            s6.push(row([cell(b.label), cell(b.beamCol, "Number"), cell(b.subPin, "Number"), cell(b.brace, "Number"), cell(b.colSplice, "Number"), cell(b.total, "Number"), cell(Math.ceil(b.total * 1.02), "Number")]));
          });
          ((st.bolts && st.bolts.anchorByDia) || []).forEach(function (a) {
            s6.push(row([cell(a.label), cell(0, "Number"), cell(0, "Number"), cell(0, "Number"), cell(0, "Number"), cell(a.count, "Number"), cell(a.count, "Number")]));
          });
          return sheet("钢构构件与节点明细", s5) + sheet("高强螺栓与锚栓统计", s6);
        })()
      + '</Workbook>';
  }

  function exportCSV(takeoffRes, sheetKey) {
    function csvEsc(v) {
      var s = String(v == null ? "" : v);
      return (/[",\n\r]/.test(s)) ? ('"' + s.replace(/"/g, '""') + '"') : s;
    }
    var lines = [];
    if (sheetKey === "budget") {
      lines.push(["计价大类", "子项", "单位", "净量", "含损耗量", "单价", "合价"].map(csvEsc).join(","));
      (takeoffRes.budget.lineItems || []).forEach(function (it) {
        lines.push([it.group, it.label, it.unit, it.netQty, it.billedQty, it.unitPrice, it.amountYuan].map(csvEsc).join(","));
      });
    } else if (sheetKey === "details") {
      lines.push(["楼层", "构件", "部位", "规格", "单长mm", "根数", "总长m", "重量kg", "计算式"].map(csvEsc).join(","));
      (takeoffRes.components || []).forEach(function (c) {
        (c.bars || []).forEach(function (b) {
          lines.push([c.storyLabel, c.code, b.roleLabel, b.specText, b.singleLenMm, b.count, b.totalLenM, b.weightKg, b.formula].map(csvEsc).join(","));
        });
      });
    } else {
      lines.push(["钢筋牌号", "直径mm", "总长m", "重量kg", "重量t", "套筒", "电渣焊"].map(csvEsc).join(","));
      (takeoffRes.byGradeDia || []).forEach(function (g) {
        lines.push([g.grade, g.dia, g.totalLenM, g.weightKg, (g.weightKg / 1000).toFixed(3), g.couplers, g.welds].map(csvEsc).join(","));
      });
    }
    return "\uFEFF" + lines.join("\r\n");
  }

  function exportStandaloneReportHTML(takeoffRes, opts) {
    opts = opts || {};
    var title = opts.title || "FrameLab 钢筋精细化算量与主体预算手册";
    var compsHtml = (takeoffRes.components || []).map(function (c) {
      return renderComponentTakeoffHTML(c);
    }).join("");

    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>' + escHtml(title) + '</title>'
      + '<style>'
      + 'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#0f172a;background:#fff;margin:20px auto;max-width:1080px;font-size:13px;line-height:1.5}'
      + 'h1{font-size:20px;margin:0 0 6px} .meta{color:#64748b;font-size:12px;margin-bottom:14px}'
      + '.rt-kpi-grid{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:16px}'
      + '.rt-kpi{border:1px solid #cbd5e1;border-radius:8px;padding:10px;background:#f8fafc}'
      + '.rt-kpi-lbl{font-size:11px;color:#64748b}.rt-kpi-val{font-size:18px;font-weight:700;margin:2px 0}.rt-kpi-sub{font-size:11px;color:#475569}'
      + '.rt-tbl{width:100%;border-collapse:collapse;margin:8px 0 16px;font-size:12px}'
      + '.rt-tbl th,.rt-tbl td{border:1px solid #cbd5e1;padding:5px 7px;vertical-align:middle}'
      + '.rt-tbl th{background:#f1f5f9;font-weight:600}'
      + '.rt-comp-box{border:1px solid #cbd5e1;border-radius:8px;padding:12px;margin-bottom:14px;page-break-inside:avoid}'
      + '.rt-comp-head{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e2e8f0;padding-bottom:6px;margin-bottom:6px}'
      + '.rt-pingfa-line{font-size:11.5px;color:#334155;background:#f8fafc;padding:4px 8px;border-radius:4px;margin-bottom:6px}'
      + '.rt-formula{font-size:11px;color:#475569;margin-top:2px}.rt-clause{font-size:10.5px;color:#64748b}'
      + '@media print{body{margin:0;max-width:none}}'
      + '</style></head><body>'
      + '<h1>' + escHtml(title) + '</h1>'
      + '<div class="meta">图集规范：' + escHtml(takeoffRes.cfg.codeEdition) + ' · 长度口径：' + (takeoffRes.cfg.lengthMode === "budget_outer" ? "外皮预算长度(广联达GTJ)" : "施工翻样中心线长度") + ' · 生成时间：' + escHtml(takeoffRes.timestamp) + '</div>'
      + renderWorkspaceHTML(takeoffRes, { activeTab: "overview" })
      + '<h2>二、钢筋级别 × 直径汇总表</h2>'
      + renderWorkspaceHTML(takeoffRes, { activeTab: "gradeDia" }).split('<div class="rt-tab-body">')[1]
      + '<h2>三、分楼层·分构件含钢量统计</h2>'
      + renderWorkspaceHTML(takeoffRes, { activeTab: "byStory" }).split('<div class="rt-tab-body">')[1]
      + '<h2>四、全楼构件 22G101 钢筋拆分与计算式明细</h2>'
      + compsHtml
      + '</body></html>';
  }

  return {
    VERSION: VERSION,
    CONC_GRADES: CONC_GRADES,
    LAB_MULT_TABLE: LAB_MULT_TABLE,
    NOMINAL_WEIGHT_KG_M: NOMINAL_WEIGHT_KG_M,
    defaultConfig: defaultConfig,
    defaultPriceConfig: defaultPriceConfig,
    lookupAnchorage: lookupAnchorage,
    lookupUnitWeight: lookupUnitWeight,
    calcBendDeductMm: calcBendDeductMm,
    calcHook135AddMm: calcHook135AddMm,
    calcHook180AddMm: calcHook180AddMm,
    calcStirrupPerimeter: calcStirrupPerimeter,
    resolveSpliceMethod: resolveSpliceMethod,
    calcStockSplices: calcStockSplices,
    parseBarRowsExpr: parseBarRowsExpr,
    parseStirrupExpr: parseStirrupExpr,
    buildTopologyContext: buildTopologyContext,
    computeBuildingTakeoff: computeBuildingTakeoff,
    computeBudgetCost: computeBudgetCost,
    compareTakeoffSchemes: compareTakeoffSchemes,
    renderBarShapeSVG: renderBarShapeSVG,
    renderBeamSplitElevationSVG: renderBeamSplitElevationSVG,
    renderComponentLayoutSVG: renderComponentLayoutSVG,
    renderBarDerivationHTML: renderBarDerivationHTML,
    renderComponentTakeoffHTML: renderComponentTakeoffHTML,
    renderWorkspaceHTML: renderWorkspaceHTML,
    exportExcelXML: exportExcelXML,
    exportCSV: exportCSV,
    exportStandaloneReportHTML: exportStandaloneReportHTML
  };
});
