/* FrameLab 工业起重机标准吊车库数据模块（零 DOM 依赖）
 *
 * 包含两套主流厂标参考系列（供门式刚架模板带吊车参数与工具箱吊车梁计算共用）：
 *   1. 北起 · 梁式吊车（北京起重运输机械系列参考 · JB/T 1306 / JB/T 2603）：
 *        - LD   电动单梁桥式起重机（A3，1t~10t，跨度 7.5~22.5m，软钩地面操纵）
 *        - LX   电动单梁悬挂起重机（A3，1t~5t，跨度 6~15m，悬挂式）
 *        - LH   电动葫芦双梁桥式起重机（A3~A5，5t~32t，跨度 10.5~25.5m）
 *   2. 大起大重 · 桥式吊车（大连重工·起重系列参考 · GB/T 14405）：
 *        - QD   通用双梁吊钩桥式起重机（A5 中级，5t~100/20t，跨度 10.5~31.5m）
 *        - QD6  通用双梁吊钩桥式起重机（A6 重级，10t~50/10t，跨度 13.5~28.5m）
 *        - QDY  冶金铸造桥式起重机（A7 重级，16/5t~50/10t，跨度 16.5~28.5m）
 *
 * 说明：
 *   - 轮压按静力杠杆平衡公式核验：2 × (Pmax + Pmin) ≈ (Q + Gtotal) × 9.81 kN（4轮标准机型）；
 *     8轮大吨位机型按 4 × (Pmax + Pmin) ≈ (Q + Gtotal) × 9.81 kN。
 *   - 数据为工程选型与方案设计参考样本，施工图阶段应以实际订货厂家《总图及基础荷载表》为准。
 */
(function (global) {
  "use strict";

  var G_ACC = 9.81;

  var VENDORS = {
    beiqi: {
      id: "beiqi",
      name: "北起（梁式吊车）",
      short: "北起",
      category: "beam",
      desc: "北京起重运输机械系列参考：LD 单梁 / LX 悬挂 / LH 葫芦双梁"
    },
    dqdz: {
      id: "dqdz",
      name: "大起大重（桥式吊车）",
      short: "大起大重",
      category: "bridge",
      desc: "大连重工·起重系列参考：QD(A5/A6) 通用桥式 / QDY(A7) 冶金桥式"
    }
  };

  var SERIES = {
    LD:  { id: "LD",  vendor: "beiqi", category: "beam",   name: "LD 电动单梁",       duty: "A1_A3", dutyCode: "A3", isSuspended: false, isHardHook: false },
    LX:  { id: "LX",  vendor: "beiqi", category: "beam",   name: "LX 单梁悬挂",       duty: "A1_A3", dutyCode: "A3", isSuspended: true,  isHardHook: false },
    LH:  { id: "LH",  vendor: "beiqi", category: "beam",   name: "LH 葫芦双梁",       duty: "A4_A5", dutyCode: "A4", isSuspended: false, isHardHook: false },
    QD:  { id: "QD",  vendor: "dqdz",  category: "bridge", name: "QD 桥式(A5中级)",   duty: "A4_A5", dutyCode: "A5", isSuspended: false, isHardHook: false },
    QD6: { id: "QD6", vendor: "dqdz",  category: "bridge", name: "QD 桥式(A6重级)",   duty: "A6_A7", dutyCode: "A6", isSuspended: false, isHardHook: false },
    QDY: { id: "QDY", vendor: "dqdz",  category: "bridge", name: "QDY 冶金桥式(A7)",  duty: "A6_A7", dutyCode: "A7", isSuspended: false, isHardHook: false }
  };

  var DUTY_LEVELS = [
    { id: "all",   label: "全部工作制", short: "全部" },
    { id: "A1_A3", label: "轻级 A1~A3", short: "A1~A3" },
    { id: "A4_A5", label: "中级 A4~A5", short: "A4~A5" },
    { id: "A6_A7", label: "重级 A6~A7", short: "A6~A7" },
    { id: "A8",    label: "特重级 A8",  short: "A8" }
  ];

  // 标准吊车轨道及附件预设（GB/T 3426 / 铁路钢轨 / 工字钢）
  var RAIL_PRESETS = [
    { id: "I22a",  name: "I22a 工字钢(悬挂/轻)", hRail: 220, gTrack: 0.35 },
    { id: "I25a",  name: "I25a 工字钢(悬挂)",    hRail: 250, gTrack: 0.40 },
    { id: "P24",   name: "P24 (24kg/m)",         hRail: 107, gTrack: 0.45 },
    { id: "P38",   name: "P38 (38kg/m)",         hRail: 134, gTrack: 0.65 },
    { id: "P43",   name: "P43 (43kg/m)",         hRail: 140, gTrack: 0.72 },
    { id: "QU70",  name: "QU70 (70kg/m)",        hRail: 120, gTrack: 0.85 },
    { id: "QU80",  name: "QU80 (80kg/m)",        hRail: 130, gTrack: 0.96 },
    { id: "QU100", name: "QU100 (100kg/m)",      hRail: 150, gTrack: 1.20 },
    { id: "QU120", name: "QU120 (120kg/m)",      hRail: 170, gTrack: 1.45 }
  ];

  var RAIL_MAP = {};
  RAIL_PRESETS.forEach(function (r) { RAIL_MAP[r.id] = r; });

  function round1(x) { return Math.round(x * 10) / 10; }
  function round2(x) { return Math.round(x * 100) / 100; }

  // 依据起重量、桥架重、小车重、跨度、极限距与车轮数生成物理自洽的吊车记录
  function makeEntry(spec) {
    var Q = spec.Q;
    var Qaux = spec.Qaux || 0;
    var S = spec.S;
    var Gtrolley = spec.Gtrolley;
    var Gbridge = spec.Gbridge;
    var Gtotal = round2(Gbridge + Gtrolley);
    var eLim = spec.eLim;
    var wheelCount = spec.wheelCount || 4;
    var nPerSide = wheelCount / 2;
    var ser = SERIES[spec.series];
    var vMeta = VENDORS[ser.vendor];
    var railInfo = RAIL_MAP[spec.rail] || RAIL_MAP.QU70;
    var dutyKey = spec.duty || ser.duty;
    var dutyCode = spec.dutyCode || ser.dutyCode;

    // 静力杠杆平衡公式：
    //   桥架均分至 4(或8) 个车轮；满载小车位于极限距 eLim 处分配至远近两侧轨道
    //   cabBias 为操纵室偏置至最大轮压侧的附加分量（若有）
    var pMaxRaw = ((Gbridge / wheelCount) + ((Q + Gtrolley) / nPerSide) * ((S - eLim) / S) + (spec.cabBias || 0)) * G_ACC;
    var pMinRaw = ((Gbridge / wheelCount) + ((Q + Gtrolley) / nPerSide) * (eLim / S) - (spec.cabBias || 0)) * G_ACC;
    var Pmax = spec.Pmax != null ? spec.Pmax : round1(pMaxRaw);
    var Pmin = spec.Pmin != null ? spec.Pmin : round1(Math.max(0.5, pMinRaw));

    var isHardHook = spec.isHardHook != null ? !!spec.isHardHook : ser.isHardHook;
    var alphaH = isHardHook ? 0.20 : 0.10;
    var phiDyn = (dutyKey === "A6_A7" || dutyKey === "A8") ? 1.10 : 1.05;
    // GB 50009-2012 §6.1.2：横向水平制动力分摊到 4 个(或 2 个单侧 2 轮组)车轮
    var Tmax = round2(alphaH * (Q + Gtrolley) * G_ACC / 4);

    var qTag = Qaux > 0 ? (Q + "/" + Qaux + "t") : (Q + "t");
    var sTag = (Math.abs(S - Math.round(S)) < 1e-6 ? String(Math.round(S)) : S.toFixed(1));
    var id = (ser.vendor === "beiqi" ? "BQ" : "DQDZ") + "_" + spec.series + "_" +
             String(Q).replace(".", "p") + "_" + sTag.replace(".", "p") +
             (spec.idSuffix ? ("_" + spec.idSuffix) : "");
    var model = (spec.series === "QD6" ? "QD" : spec.series) + " " + qTag + "-" + sTag + " " + dutyCode;
    var dMin = round2(Math.max(0.5, spec.B - spec.K));
    // 吊车端部外缘至轨道中心线距离 B1 及最小柱边安全净距 c_min / 顶部安全净距 H_min (m)
    // 注：不同厂家与吨位要求不同（典型 100 / 130 / 170 / 230mm），施工图应以厂家总图为准
    var endOverhang = spec.endOverhang != null ? spec.endOverhang : (
      ser.isSuspended ? 0.14 :
      spec.series === "LD" ? (Q <= 3 ? 0.16 : (Q <= 5 ? 0.18 : 0.22)) :
      spec.series === "LH" ? (Q <= 10 ? 0.22 : (Q <= 20 ? 0.26 : 0.30)) :
      (Q <= 10 ? 0.25 : (Q <= 20 ? 0.28 : (Q <= 50 ? 0.33 : 0.40)))
    );
    var sideClearMin = spec.sideClearMin != null ? spec.sideClearMin : (
      ser.isSuspended ? 0.10 :
      spec.series === "LD" ? (Q <= 5 ? 0.10 : 0.13) :
      spec.series === "LH" ? (Q <= 10 ? 0.10 : (Q <= 20 ? 0.13 : 0.17)) :
      (Q <= 10 ? 0.10 : (Q <= 20 ? 0.13 : (Q <= 50 ? 0.17 : 0.23)))
    );
    var topClearMin = spec.topClearMin != null ? spec.topClearMin : (
      ser.isSuspended ? 0.08 :
      (Q <= 10 ? 0.15 : (Q <= 20 ? 0.20 : (Q <= 50 ? 0.25 : 0.30)))
    );
    // 标准厂房柱轴线至吊车轨道中心线距离 λ = (厂房跨度 - 吊车跨度)/2（GB/T 50006 模数标准：常见 0.75m，大吨位 ≥75t 常取 1.00m）
    var stdLambda = spec.stdLambda != null ? spec.stdLambda : (
      ser.isSuspended ? 0.40 : (Q >= 75 ? 1.00 : 0.75)
    );

    return {
      id: id,
      vendor: ser.vendor,
      vendorName: vMeta.short,
      category: ser.category,
      series: spec.series,
      seriesName: ser.name,
      model: model,
      label: vMeta.short + " · " + model + " (Pmax=" + Pmax.toFixed(1) + "kN, K=" + spec.K.toFixed(2) + "m)",
      duty: dutyKey,
      dutyCode: dutyCode,
      Q: Q,
      Qaux: Qaux,
      S: S,
      Gtotal: Gtotal,
      Gbridge: round2(Gbridge),
      Gtrolley: round2(Gtrolley),
      B: round2(spec.B),
      K: round2(spec.K),
      dMin: dMin,
      eLim: round2(eLim),
      endOverhang: round2(endOverhang),
      sideClearMin: round2(sideClearMin),
      topClearMin: round2(topClearMin),
      stdLambda: round2(stdLambda),
      Hcrane: round2(spec.Hcrane),
      wheelCount: wheelCount,
      Pmax: Pmax,
      Pmin: Pmin,
      Tmax: Tmax,
      phiDyn: phiDyn,
      alphaH: alphaH,
      rail: railInfo.id,
      hRail: railInfo.hRail,
      gTrack: railInfo.gTrack,
      isHardHook: isHardHook,
      isSuspended: ser.isSuspended
    };
  }

  var RAW_SPECS = [
    /* ==================== 一、北起 · 梁式吊车（参考 JB/T 1306 / JB/T 2603） ==================== */

    // 1.1 LD 电动单梁桥式起重机（A3，地面操纵）
    // Q=1t
    { series: "LD", Q: 1,  S: 7.5,  Gbridge: 1.05, Gtrolley: 0.25, B: 2.30, K: 1.50, eLim: 0.65, Hcrane: 0.85, rail: "P24" },
    { series: "LD", Q: 1,  S: 10.5, Gbridge: 1.32, Gtrolley: 0.25, B: 2.50, K: 1.70, eLim: 0.65, Hcrane: 0.90, rail: "P24" },
    { series: "LD", Q: 1,  S: 13.5, Gbridge: 1.65, Gtrolley: 0.25, B: 2.70, K: 1.90, eLim: 0.65, Hcrane: 0.95, rail: "P24" },
    { series: "LD", Q: 1,  S: 16.5, Gbridge: 2.08, Gtrolley: 0.25, B: 3.10, K: 2.30, eLim: 0.70, Hcrane: 1.05, rail: "P24" },
    // Q=2t
    { series: "LD", Q: 2,  S: 7.5,  Gbridge: 1.18, Gtrolley: 0.36, B: 2.35, K: 1.50, eLim: 0.65, Hcrane: 0.90, rail: "P24" },
    { series: "LD", Q: 2,  S: 10.5, Gbridge: 1.52, Gtrolley: 0.36, B: 2.60, K: 1.80, eLim: 0.65, Hcrane: 0.95, rail: "P24" },
    { series: "LD", Q: 2,  S: 13.5, Gbridge: 1.92, Gtrolley: 0.36, B: 2.90, K: 2.10, eLim: 0.70, Hcrane: 1.05, rail: "P24" },
    { series: "LD", Q: 2,  S: 16.5, Gbridge: 2.38, Gtrolley: 0.36, B: 3.20, K: 2.40, eLim: 0.70, Hcrane: 1.12, rail: "P24" },
    { series: "LD", Q: 2,  S: 19.5, Gbridge: 2.95, Gtrolley: 0.36, B: 3.60, K: 2.70, eLim: 0.75, Hcrane: 1.20, rail: "P38" },
    // Q=3t
    { series: "LD", Q: 3,  S: 7.5,  Gbridge: 1.40, Gtrolley: 0.48, B: 2.45, K: 1.50, eLim: 0.70, Hcrane: 0.95, rail: "P24" },
    { series: "LD", Q: 3,  S: 10.5, Gbridge: 1.75, Gtrolley: 0.48, B: 2.70, K: 1.80, eLim: 0.70, Hcrane: 1.00, rail: "P24" },
    { series: "LD", Q: 3,  S: 13.5, Gbridge: 2.18, Gtrolley: 0.48, B: 3.00, K: 2.10, eLim: 0.70, Hcrane: 1.08, rail: "P24" },
    { series: "LD", Q: 3,  S: 16.5, Gbridge: 2.70, Gtrolley: 0.48, B: 3.30, K: 2.40, eLim: 0.75, Hcrane: 1.15, rail: "P38" },
    { series: "LD", Q: 3,  S: 19.5, Gbridge: 3.35, Gtrolley: 0.48, B: 3.70, K: 2.70, eLim: 0.75, Hcrane: 1.25, rail: "P38" },
    { series: "LD", Q: 3,  S: 22.5, Gbridge: 4.10, Gtrolley: 0.48, B: 4.10, K: 3.00, eLim: 0.80, Hcrane: 1.35, rail: "P38" },
    // Q=5t
    { series: "LD", Q: 5,  S: 7.5,  Gbridge: 1.65, Gtrolley: 0.72, B: 2.60, K: 1.60, eLim: 0.75, Hcrane: 1.02, rail: "P38" },
    { series: "LD", Q: 5,  S: 10.5, Gbridge: 2.10, Gtrolley: 0.72, B: 2.85, K: 1.85, eLim: 0.75, Hcrane: 1.08, rail: "P38" },
    { series: "LD", Q: 5,  S: 13.5, Gbridge: 2.60, Gtrolley: 0.72, B: 3.15, K: 2.15, eLim: 0.80, Hcrane: 1.15, rail: "P38" },
    { series: "LD", Q: 5,  S: 16.5, Gbridge: 3.20, Gtrolley: 0.72, B: 3.45, K: 2.45, eLim: 0.80, Hcrane: 1.25, rail: "P38" },
    { series: "LD", Q: 5,  S: 19.5, Gbridge: 3.95, Gtrolley: 0.72, B: 3.85, K: 2.80, eLim: 0.85, Hcrane: 1.35, rail: "P38" },
    { series: "LD", Q: 5,  S: 22.5, Gbridge: 4.80, Gtrolley: 0.72, B: 4.25, K: 3.10, eLim: 0.90, Hcrane: 1.45, rail: "P38" },
    // Q=10t
    { series: "LD", Q: 10, S: 10.5, Gbridge: 3.40, Gtrolley: 1.35, B: 3.20, K: 2.00, eLim: 0.85, Hcrane: 1.25, rail: "P38" },
    { series: "LD", Q: 10, S: 13.5, Gbridge: 4.15, Gtrolley: 1.35, B: 3.55, K: 2.35, eLim: 0.85, Hcrane: 1.32, rail: "P38" },
    { series: "LD", Q: 10, S: 16.5, Gbridge: 5.05, Gtrolley: 1.35, B: 3.90, K: 2.70, eLim: 0.90, Hcrane: 1.42, rail: "P43" },
    { series: "LD", Q: 10, S: 19.5, Gbridge: 6.10, Gtrolley: 1.35, B: 4.30, K: 3.00, eLim: 0.95, Hcrane: 1.52, rail: "P43" },
    { series: "LD", Q: 10, S: 22.5, Gbridge: 7.35, Gtrolley: 1.35, B: 4.70, K: 3.30, eLim: 1.00, Hcrane: 1.62, rail: "P43" },

    // 1.2 LX 电动单梁悬挂起重机（A3）
    { series: "LX", Q: 1, S: 6.0,  Gbridge: 0.72, Gtrolley: 0.24, B: 2.10, K: 1.30, eLim: 0.65, Hcrane: 0.40, rail: "I22a" },
    { series: "LX", Q: 1, S: 9.0,  Gbridge: 1.02, Gtrolley: 0.24, B: 2.30, K: 1.50, eLim: 0.65, Hcrane: 0.42, rail: "I22a" },
    { series: "LX", Q: 1, S: 12.0, Gbridge: 1.38, Gtrolley: 0.24, B: 2.60, K: 1.80, eLim: 0.70, Hcrane: 0.45, rail: "I22a" },
    { series: "LX", Q: 2, S: 6.0,  Gbridge: 0.88, Gtrolley: 0.35, B: 2.20, K: 1.40, eLim: 0.65, Hcrane: 0.42, rail: "I22a" },
    { series: "LX", Q: 2, S: 9.0,  Gbridge: 1.24, Gtrolley: 0.35, B: 2.40, K: 1.60, eLim: 0.70, Hcrane: 0.45, rail: "I25a" },
    { series: "LX", Q: 2, S: 12.0, Gbridge: 1.68, Gtrolley: 0.35, B: 2.75, K: 1.90, eLim: 0.70, Hcrane: 0.48, rail: "I25a" },
    { series: "LX", Q: 3, S: 6.0,  Gbridge: 1.08, Gtrolley: 0.46, B: 2.35, K: 1.50, eLim: 0.70, Hcrane: 0.45, rail: "I25a" },
    { series: "LX", Q: 3, S: 9.0,  Gbridge: 1.52, Gtrolley: 0.46, B: 2.60, K: 1.75, eLim: 0.75, Hcrane: 0.48, rail: "I25a" },
    { series: "LX", Q: 3, S: 12.0, Gbridge: 2.04, Gtrolley: 0.46, B: 2.95, K: 2.05, eLim: 0.75, Hcrane: 0.52, rail: "I25a" },
    { series: "LX", Q: 5, S: 9.0,  Gbridge: 1.95, Gtrolley: 0.70, B: 2.80, K: 1.90, eLim: 0.80, Hcrane: 0.52, rail: "I25a" },
    { series: "LX", Q: 5, S: 12.0, Gbridge: 2.55, Gtrolley: 0.70, B: 3.10, K: 2.15, eLim: 0.85, Hcrane: 0.55, rail: "I25a" },
    { series: "LX", Q: 5, S: 15.0, Gbridge: 3.25, Gtrolley: 0.70, B: 3.40, K: 2.45, eLim: 0.90, Hcrane: 0.60, rail: "I25a" },

    // 1.3 LH 电动葫芦双梁桥式起重机（A4）
    { series: "LH", Q: 5,  S: 10.5, Gbridge: 4.80, Gtrolley: 1.55, B: 3.55, K: 2.50, eLim: 0.95, Hcrane: 1.18, rail: "P38" },
    { series: "LH", Q: 5,  S: 13.5, Gbridge: 5.75, Gtrolley: 1.55, B: 3.85, K: 2.80, eLim: 0.95, Hcrane: 1.24, rail: "P38" },
    { series: "LH", Q: 5,  S: 16.5, Gbridge: 6.90, Gtrolley: 1.55, B: 4.15, K: 3.10, eLim: 1.00, Hcrane: 1.30, rail: "P38" },
    { series: "LH", Q: 5,  S: 19.5, Gbridge: 8.20, Gtrolley: 1.55, B: 4.45, K: 3.40, eLim: 1.00, Hcrane: 1.36, rail: "P38" },
    { series: "LH", Q: 10, S: 10.5, Gbridge: 6.20, Gtrolley: 2.45, B: 3.75, K: 2.70, eLim: 1.00, Hcrane: 1.32, rail: "P43" },
    { series: "LH", Q: 10, S: 13.5, Gbridge: 7.40, Gtrolley: 2.45, B: 4.05, K: 3.00, eLim: 1.00, Hcrane: 1.38, rail: "P43" },
    { series: "LH", Q: 10, S: 16.5, Gbridge: 8.85, Gtrolley: 2.45, B: 4.35, K: 3.30, eLim: 1.05, Hcrane: 1.45, rail: "P43" },
    { series: "LH", Q: 10, S: 19.5, Gbridge: 10.4, Gtrolley: 2.45, B: 4.70, K: 3.60, eLim: 1.05, Hcrane: 1.52, rail: "P43" },
    { series: "LH", Q: 10, S: 22.5, Gbridge: 12.2, Gtrolley: 2.45, B: 5.10, K: 3.90, eLim: 1.10, Hcrane: 1.60, rail: "P43" },
    { series: "LH", Q: 16, S: 13.5, Gbridge: 9.60, Gtrolley: 3.45, B: 4.25, K: 3.10, eLim: 1.10, Hcrane: 1.48, rail: "P43" },
    { series: "LH", Q: 16, S: 16.5, Gbridge: 11.4, Gtrolley: 3.45, B: 4.55, K: 3.40, eLim: 1.15, Hcrane: 1.55, rail: "P43" },
    { series: "LH", Q: 16, S: 19.5, Gbridge: 13.4, Gtrolley: 3.45, B: 4.90, K: 3.70, eLim: 1.15, Hcrane: 1.62, rail: "QU70" },
    { series: "LH", Q: 16, S: 22.5, Gbridge: 15.6, Gtrolley: 3.45, B: 5.25, K: 4.00, eLim: 1.20, Hcrane: 1.70, rail: "QU70" },
    { series: "LH", Q: 20, S: 13.5, Gbridge: 11.2, Gtrolley: 4.20, B: 4.45, K: 3.30, eLim: 1.15, Hcrane: 1.55, rail: "QU70" },
    { series: "LH", Q: 20, S: 16.5, Gbridge: 13.2, Gtrolley: 4.20, B: 4.75, K: 3.60, eLim: 1.20, Hcrane: 1.62, rail: "QU70" },
    { series: "LH", Q: 20, S: 19.5, Gbridge: 15.5, Gtrolley: 4.20, B: 5.10, K: 3.90, eLim: 1.20, Hcrane: 1.70, rail: "QU70" },
    { series: "LH", Q: 20, S: 22.5, Gbridge: 18.0, Gtrolley: 4.20, B: 5.45, K: 4.20, eLim: 1.25, Hcrane: 1.78, rail: "QU70" },
    { series: "LH", Q: 32, S: 16.5, Gbridge: 17.5, Gtrolley: 6.10, B: 5.15, K: 3.80, eLim: 1.30, Hcrane: 1.75, rail: "QU80" },
    { series: "LH", Q: 32, S: 19.5, Gbridge: 20.5, Gtrolley: 6.10, B: 5.50, K: 4.10, eLim: 1.30, Hcrane: 1.82, rail: "QU80" },
    { series: "LH", Q: 32, S: 22.5, Gbridge: 23.8, Gtrolley: 6.10, B: 5.85, K: 4.40, eLim: 1.35, Hcrane: 1.90, rail: "QU80" },

    /* ==================== 二、大起大重 · 桥式吊车（参考 GB/T 14405） ==================== */

    // 2.1 QD 通用双梁桥式起重机（A5 中级）
    // Q=5t
    { series: "QD", Q: 5,  S: 10.5, Gbridge: 10.2, Gtrolley: 3.1, B: 4.45, K: 3.50, eLim: 1.15, Hcrane: 1.40, cabBias: 0.25, rail: "P38" },
    { series: "QD", Q: 5,  S: 13.5, Gbridge: 11.4, Gtrolley: 3.1, B: 4.65, K: 3.70, eLim: 1.15, Hcrane: 1.45, cabBias: 0.25, rail: "P38" },
    { series: "QD", Q: 5,  S: 16.5, Gbridge: 12.7, Gtrolley: 3.1, B: 4.85, K: 3.80, eLim: 1.20, Hcrane: 1.50, cabBias: 0.25, rail: "P38" },
    { series: "QD", Q: 5,  S: 19.5, Gbridge: 15.1, Gtrolley: 3.1, B: 5.15, K: 4.00, eLim: 1.20, Hcrane: 1.55, cabBias: 0.25, rail: "P38" },
    { series: "QD", Q: 5,  S: 22.5, Gbridge: 17.8, Gtrolley: 3.1, B: 5.45, K: 4.30, eLim: 1.25, Hcrane: 1.62, cabBias: 0.25, rail: "P43" },
    { series: "QD", Q: 5,  S: 25.5, Gbridge: 20.6, Gtrolley: 3.1, B: 5.75, K: 4.50, eLim: 1.25, Hcrane: 1.68, cabBias: 0.25, rail: "P43" },
    // Q=10t
    { series: "QD", Q: 10, S: 10.5, Gbridge: 11.2, Gtrolley: 4.0, B: 4.55, K: 3.50, eLim: 1.20, Hcrane: 1.50, cabBias: 0.30, rail: "P43" },
    { series: "QD", Q: 10, S: 13.5, Gbridge: 12.6, Gtrolley: 4.0, B: 4.75, K: 3.70, eLim: 1.20, Hcrane: 1.55, cabBias: 0.30, rail: "P43" },
    { series: "QD", Q: 10, S: 16.5, Gbridge: 14.5, Gtrolley: 4.0, B: 4.95, K: 3.90, eLim: 1.25, Hcrane: 1.60, cabBias: 0.30, rail: "P43" },
    { series: "QD", Q: 10, S: 19.5, Gbridge: 16.8, Gtrolley: 4.0, B: 5.25, K: 4.10, eLim: 1.25, Hcrane: 1.65, cabBias: 0.30, rail: "P43" },
    { series: "QD", Q: 10, S: 22.5, Gbridge: 19.5, Gtrolley: 4.0, B: 5.55, K: 4.40, eLim: 1.30, Hcrane: 1.72, cabBias: 0.30, rail: "QU70" },
    { series: "QD", Q: 10, S: 25.5, Gbridge: 22.6, Gtrolley: 4.0, B: 5.90, K: 4.70, eLim: 1.30, Hcrane: 1.78, cabBias: 0.30, rail: "QU70" },
    // Q=16/3.2t
    { series: "QD", Q: 16, Qaux: 3.2, S: 13.5, Gbridge: 14.8, Gtrolley: 6.2, B: 4.85, K: 3.70, eLim: 1.30, Hcrane: 1.65, cabBias: 0.35, rail: "P43" },
    { series: "QD", Q: 16, Qaux: 3.2, S: 16.5, Gbridge: 16.9, Gtrolley: 6.2, B: 5.05, K: 3.90, eLim: 1.35, Hcrane: 1.70, cabBias: 0.35, rail: "QU70" },
    { series: "QD", Q: 16, Qaux: 3.2, S: 19.5, Gbridge: 19.4, Gtrolley: 6.2, B: 5.35, K: 4.15, eLim: 1.35, Hcrane: 1.76, cabBias: 0.35, rail: "QU70" },
    { series: "QD", Q: 16, Qaux: 3.2, S: 22.5, Gbridge: 22.3, Gtrolley: 6.2, B: 5.65, K: 4.40, eLim: 1.40, Hcrane: 1.82, cabBias: 0.35, rail: "QU70" },
    { series: "QD", Q: 16, Qaux: 3.2, S: 25.5, Gbridge: 25.6, Gtrolley: 6.2, B: 6.00, K: 4.70, eLim: 1.40, Hcrane: 1.90, cabBias: 0.35, rail: "QU70" },
    { series: "QD", Q: 16, Qaux: 3.2, S: 28.5, Gbridge: 29.4, Gtrolley: 6.2, B: 6.35, K: 5.00, eLim: 1.45, Hcrane: 1.98, cabBias: 0.35, rail: "QU80" },
    // Q=20/5t
    { series: "QD", Q: 20, Qaux: 5, S: 13.5, Gbridge: 16.2, Gtrolley: 7.5, B: 4.95, K: 3.80, eLim: 1.35, Hcrane: 1.70, cabBias: 0.40, rail: "QU70" },
    { series: "QD", Q: 20, Qaux: 5, S: 16.5, Gbridge: 18.6, Gtrolley: 7.5, B: 5.15, K: 4.00, eLim: 1.35, Hcrane: 1.76, cabBias: 0.40, rail: "QU70" },
    { series: "QD", Q: 20, Qaux: 5, S: 19.5, Gbridge: 21.3, Gtrolley: 7.5, B: 5.45, K: 4.25, eLim: 1.40, Hcrane: 1.82, cabBias: 0.40, rail: "QU70" },
    { series: "QD", Q: 20, Qaux: 5, S: 22.5, Gbridge: 24.4, Gtrolley: 7.5, B: 5.75, K: 4.50, eLim: 1.45, Hcrane: 1.88, cabBias: 0.40, rail: "QU70" },
    { series: "QD", Q: 20, Qaux: 5, S: 25.5, Gbridge: 28.0, Gtrolley: 7.5, B: 6.10, K: 4.80, eLim: 1.45, Hcrane: 1.96, cabBias: 0.40, rail: "QU80" },
    { series: "QD", Q: 20, Qaux: 5, S: 28.5, Gbridge: 32.0, Gtrolley: 7.5, B: 6.45, K: 5.10, eLim: 1.50, Hcrane: 2.04, cabBias: 0.40, rail: "QU80" },
    // Q=32/5t
    { series: "QD", Q: 32, Qaux: 5, S: 16.5, Gbridge: 22.5, Gtrolley: 11.2, B: 5.55, K: 4.30, eLim: 1.45, Hcrane: 1.90, cabBias: 0.45, rail: "QU80" },
    { series: "QD", Q: 32, Qaux: 5, S: 19.5, Gbridge: 25.8, Gtrolley: 11.2, B: 5.85, K: 4.55, eLim: 1.50, Hcrane: 1.96, cabBias: 0.45, rail: "QU80" },
    { series: "QD", Q: 32, Qaux: 5, S: 22.5, Gbridge: 29.5, Gtrolley: 11.2, B: 6.15, K: 4.80, eLim: 1.50, Hcrane: 2.05, cabBias: 0.45, rail: "QU80" },
    { series: "QD", Q: 32, Qaux: 5, S: 25.5, Gbridge: 33.8, Gtrolley: 11.2, B: 6.50, K: 5.10, eLim: 1.55, Hcrane: 2.12, cabBias: 0.45, rail: "QU80" },
    { series: "QD", Q: 32, Qaux: 5, S: 28.5, Gbridge: 38.5, Gtrolley: 11.2, B: 6.85, K: 5.40, eLim: 1.60, Hcrane: 2.20, cabBias: 0.45, rail: "QU100" },
    { series: "QD", Q: 32, Qaux: 5, S: 31.5, Gbridge: 43.8, Gtrolley: 11.2, B: 7.20, K: 5.70, eLim: 1.60, Hcrane: 2.28, cabBias: 0.45, rail: "QU100" },
    // Q=50/10t
    { series: "QD", Q: 50, Qaux: 10, S: 16.5, Gbridge: 29.0, Gtrolley: 17.5, B: 6.00, K: 4.70, eLim: 1.60, Hcrane: 2.12, cabBias: 0.50, rail: "QU80" },
    { series: "QD", Q: 50, Qaux: 10, S: 19.5, Gbridge: 33.2, Gtrolley: 17.5, B: 6.30, K: 4.95, eLim: 1.65, Hcrane: 2.20, cabBias: 0.50, rail: "QU100" },
    { series: "QD", Q: 50, Qaux: 10, S: 22.5, Gbridge: 37.8, Gtrolley: 17.5, B: 6.65, K: 5.20, eLim: 1.65, Hcrane: 2.28, cabBias: 0.50, rail: "QU100" },
    { series: "QD", Q: 50, Qaux: 10, S: 25.5, Gbridge: 43.0, Gtrolley: 17.5, B: 7.00, K: 5.50, eLim: 1.70, Hcrane: 2.36, cabBias: 0.50, rail: "QU100" },
    { series: "QD", Q: 50, Qaux: 10, S: 28.5, Gbridge: 48.8, Gtrolley: 17.5, B: 7.35, K: 5.80, eLim: 1.75, Hcrane: 2.45, cabBias: 0.50, rail: "QU100" },
    { series: "QD", Q: 50, Qaux: 10, S: 31.5, Gbridge: 55.2, Gtrolley: 17.5, B: 7.70, K: 6.10, eLim: 1.80, Hcrane: 2.55, cabBias: 0.50, rail: "QU120" },
    // Q=75/20t (8轮)
    { series: "QD", Q: 75, Qaux: 20, S: 19.5, Gbridge: 45.0, Gtrolley: 26.0, B: 6.90, K: 5.40, eLim: 1.85, Hcrane: 2.50, wheelCount: 8, cabBias: 0.25, rail: "QU100" },
    { series: "QD", Q: 75, Qaux: 20, S: 22.5, Gbridge: 51.0, Gtrolley: 26.0, B: 7.25, K: 5.70, eLim: 1.90, Hcrane: 2.58, wheelCount: 8, cabBias: 0.25, rail: "QU100" },
    { series: "QD", Q: 75, Qaux: 20, S: 25.5, Gbridge: 57.5, Gtrolley: 26.0, B: 7.60, K: 6.00, eLim: 1.95, Hcrane: 2.66, wheelCount: 8, cabBias: 0.25, rail: "QU120" },
    { series: "QD", Q: 75, Qaux: 20, S: 28.5, Gbridge: 64.5, Gtrolley: 26.0, B: 7.95, K: 6.30, eLim: 2.00, Hcrane: 2.75, wheelCount: 8, cabBias: 0.25, rail: "QU120" },
    // Q=100/20t (8轮)
    { series: "QD", Q: 100, Qaux: 20, S: 22.5, Gbridge: 61.5, Gtrolley: 32.5, B: 7.60, K: 6.00, eLim: 2.00, Hcrane: 2.75, wheelCount: 8, cabBias: 0.30, rail: "QU120" },
    { series: "QD", Q: 100, Qaux: 20, S: 25.5, Gbridge: 69.0, Gtrolley: 32.5, B: 7.95, K: 6.30, eLim: 2.05, Hcrane: 2.85, wheelCount: 8, cabBias: 0.30, rail: "QU120" },
    { series: "QD", Q: 100, Qaux: 20, S: 28.5, Gbridge: 77.2, Gtrolley: 32.5, B: 8.30, K: 6.60, eLim: 2.10, Hcrane: 2.95, wheelCount: 8, cabBias: 0.30, rail: "QU120" },

    // 2.2 QD 通用双梁桥式起重机（A6 重级）
    { series: "QD6", Q: 10, S: 13.5, Gbridge: 14.2, Gtrolley: 4.8,  B: 4.90, K: 3.85, eLim: 1.25, Hcrane: 1.62, cabBias: 0.35, rail: "QU70" },
    { series: "QD6", Q: 10, S: 16.5, Gbridge: 16.4, Gtrolley: 4.8,  B: 5.10, K: 4.00, eLim: 1.25, Hcrane: 1.68, cabBias: 0.35, rail: "QU70" },
    { series: "QD6", Q: 10, S: 19.5, Gbridge: 18.9, Gtrolley: 4.8,  B: 5.40, K: 4.25, eLim: 1.30, Hcrane: 1.74, cabBias: 0.35, rail: "QU70" },
    { series: "QD6", Q: 10, S: 22.5, Gbridge: 21.8, Gtrolley: 4.8,  B: 5.70, K: 4.50, eLim: 1.35, Hcrane: 1.80, cabBias: 0.35, rail: "QU70" },
    { series: "QD6", Q: 16, Qaux: 3.2, S: 16.5, Gbridge: 19.2, Gtrolley: 7.2,  B: 5.25, K: 4.10, eLim: 1.35, Hcrane: 1.78, cabBias: 0.40, rail: "QU70" },
    { series: "QD6", Q: 16, Qaux: 3.2, S: 19.5, Gbridge: 22.0, Gtrolley: 7.2,  B: 5.55, K: 4.35, eLim: 1.40, Hcrane: 1.84, cabBias: 0.40, rail: "QU80" },
    { series: "QD6", Q: 16, Qaux: 3.2, S: 22.5, Gbridge: 25.2, Gtrolley: 7.2,  B: 5.85, K: 4.60, eLim: 1.45, Hcrane: 1.92, cabBias: 0.40, rail: "QU80" },
    { series: "QD6", Q: 20, Qaux: 5,   S: 16.5, Gbridge: 21.2, Gtrolley: 8.8,  B: 5.40, K: 4.20, eLim: 1.40, Hcrane: 1.84, cabBias: 0.40, rail: "QU80" },
    { series: "QD6", Q: 20, Qaux: 5,   S: 19.5, Gbridge: 24.3, Gtrolley: 8.8,  B: 5.70, K: 4.45, eLim: 1.45, Hcrane: 1.92, cabBias: 0.40, rail: "QU80" },
    { series: "QD6", Q: 20, Qaux: 5,   S: 22.5, Gbridge: 27.8, Gtrolley: 8.8,  B: 6.00, K: 4.70, eLim: 1.45, Hcrane: 2.00, cabBias: 0.40, rail: "QU80" },
    { series: "QD6", Q: 32, Qaux: 5,   S: 16.5, Gbridge: 25.8, Gtrolley: 13.0, B: 5.80, K: 4.50, eLim: 1.50, Hcrane: 1.98, cabBias: 0.45, rail: "QU80" },
    { series: "QD6", Q: 32, Qaux: 5,   S: 19.5, Gbridge: 29.5, Gtrolley: 13.0, B: 6.10, K: 4.75, eLim: 1.55, Hcrane: 2.06, cabBias: 0.45, rail: "QU100" },
    { series: "QD6", Q: 32, Qaux: 5,   S: 22.5, Gbridge: 33.8, Gtrolley: 13.0, B: 6.45, K: 5.05, eLim: 1.55, Hcrane: 2.14, cabBias: 0.45, rail: "QU100" },
    { series: "QD6", Q: 50, Qaux: 10,  S: 19.5, Gbridge: 37.8, Gtrolley: 20.5, B: 6.55, K: 5.15, eLim: 1.70, Hcrane: 2.30, cabBias: 0.50, rail: "QU100" },
    { series: "QD6", Q: 50, Qaux: 10,  S: 22.5, Gbridge: 43.2, Gtrolley: 20.5, B: 6.90, K: 5.45, eLim: 1.75, Hcrane: 2.38, cabBias: 0.50, rail: "QU100" },
    { series: "QD6", Q: 50, Qaux: 10,  S: 28.5, Gbridge: 55.0, Gtrolley: 20.5, B: 7.60, K: 6.00, eLim: 1.80, Hcrane: 2.55, cabBias: 0.50, rail: "QU120" },

    // 2.3 QDY 冶金铸造桥式起重机（A7 重级）
    { series: "QDY", Q: 16, Qaux: 5,  S: 16.5, Gbridge: 21.8, Gtrolley: 8.6,  B: 5.45, K: 4.25, eLim: 1.40, Hcrane: 1.88, cabBias: 0.40, rail: "QU80" },
    { series: "QDY", Q: 16, Qaux: 5,  S: 19.5, Gbridge: 25.0, Gtrolley: 8.6,  B: 5.75, K: 4.50, eLim: 1.45, Hcrane: 1.95, cabBias: 0.40, rail: "QU80" },
    { series: "QDY", Q: 20, Qaux: 5,  S: 16.5, Gbridge: 24.5, Gtrolley: 10.4, B: 5.60, K: 4.35, eLim: 1.45, Hcrane: 1.95, cabBias: 0.45, rail: "QU80" },
    { series: "QDY", Q: 20, Qaux: 5,  S: 22.5, Gbridge: 32.0, Gtrolley: 10.4, B: 6.20, K: 4.85, eLim: 1.50, Hcrane: 2.10, cabBias: 0.45, rail: "QU100" },
    { series: "QDY", Q: 32, Qaux: 5,  S: 19.5, Gbridge: 34.0, Gtrolley: 15.2, B: 6.30, K: 4.90, eLim: 1.60, Hcrane: 2.15, cabBias: 0.45, rail: "QU100" },
    { series: "QDY", Q: 32, Qaux: 5,  S: 22.5, Gbridge: 39.2, Gtrolley: 15.2, B: 6.65, K: 5.20, eLim: 1.65, Hcrane: 2.24, cabBias: 0.45, rail: "QU100" },
    { series: "QDY", Q: 50, Qaux: 10, S: 22.5, Gbridge: 49.5, Gtrolley: 24.0, B: 7.10, K: 5.60, eLim: 1.80, Hcrane: 2.48, cabBias: 0.55, rail: "QU120" },
    { series: "QDY", Q: 50, Qaux: 10, S: 28.5, Gbridge: 63.0, Gtrolley: 24.0, B: 7.80, K: 6.20, eLim: 1.90, Hcrane: 2.68, cabBias: 0.55, rail: "QU120" }
  ];

  // 基于基准机型按工作级别（A3/A4/A5/A6/A7/A8）自动扩容样本库：
  //   保留全部原始 ID 不变；更高/更低工作级别按结构与传动自重经验系数换算后重新做杠杆平衡核算。
  function expandDutySpecs(baseSpecs) {
    var out = [];
    baseSpecs.forEach(function (sp) {
      out.push(sp);
      var variants = [];
      if (sp.series === "LD") {
        // 北起 LD 单梁：基准 A3 → 增补 A4(中级)、A5(中级)
        variants = [
          { duty: "A4_A5", dutyCode: "A4", idSuffix: "A4", gB: 1.05, gT: 1.04, hAdd: 0.04 },
          { duty: "A4_A5", dutyCode: "A5", idSuffix: "A5", gB: 1.11, gT: 1.08, hAdd: 0.08 }
        ];
      } else if (sp.series === "LX") {
        // 北起 LX 悬挂：基准 A3 → 增补 A4(中级)
        variants = [
          { duty: "A4_A5", dutyCode: "A4", idSuffix: "A4", gB: 1.06, gT: 1.04, hAdd: 0.03 }
        ];
      } else if (sp.series === "LH") {
        // 北起 LH 葫芦双梁：基准 A4 → 增补 A3(轻级)、A5(中级)
        variants = [
          { duty: "A1_A3", dutyCode: "A3", idSuffix: "A3", gB: 0.95, gT: 0.96, hAdd: -0.04 },
          { duty: "A4_A5", dutyCode: "A5", idSuffix: "A5", gB: 1.07, gT: 1.05, hAdd: 0.05 }
        ];
      } else if (sp.series === "QD") {
        // 大起大重 QD 桥式：基准 A5 → 增补 A4(中级) 与 10~50t 的 A6/A7 重级
        variants = [
          { duty: "A4_A5", dutyCode: "A4", idSuffix: "A4", gB: 0.95, gT: 0.96, hAdd: -0.04 }
        ];
        if (sp.Q >= 10 && sp.Q <= 50) {
          variants.push({ duty: "A6_A7", dutyCode: "A6", idSuffix: "A6", gB: 1.10, gT: 1.08, hAdd: 0.08 });
        }
      } else if (sp.series === "QDY") {
        // 大起大重 QDY 冶金桥式：基准 A7 → 增补 A8 特重级
        variants = [
          { duty: "A8", dutyCode: "A8", idSuffix: "A8", gB: 1.08, gT: 1.06, hAdd: 0.08 }
        ];
      }
      variants.forEach(function (v) {
        out.push(Object.assign({}, sp, {
          duty: v.duty,
          dutyCode: v.dutyCode,
          idSuffix: v.idSuffix,
          Gbridge: round2(sp.Gbridge * v.gB),
          Gtrolley: round2(sp.Gtrolley * v.gT),
          Hcrane: round2(Math.max(0.35, sp.Hcrane + v.hAdd))
        }));
      });
    });
    return out;
  }

  var CRANE_CATALOG = expandDutySpecs(RAW_SPECS).map(makeEntry);
  var CATALOG_BY_ID = {};
  CRANE_CATALOG.forEach(function (it) { CATALOG_BY_ID[it.id] = it; });

  function getCraneById(id) {
    return CATALOG_BY_ID[id] || null;
  }

  function queryCranes(filter) {
    filter = filter || {};
    return CRANE_CATALOG.filter(function (c) {
      if (filter.vendor && filter.vendor !== "all" && c.vendor !== filter.vendor) { return false; }
      if (filter.category && filter.category !== "all" && c.category !== filter.category) { return false; }
      if (filter.series && filter.series !== "all" && c.series !== filter.series) { return false; }
      if (filter.duty && filter.duty !== "all" && c.duty !== filter.duty) { return false; }
      if (filter.Q != null && filter.Q !== "" && Math.abs(c.Q - Number(filter.Q)) > 1e-6) { return false; }
      if (filter.minSpan != null && c.S < Number(filter.minSpan) - 1e-6) { return false; }
      if (filter.maxSpan != null && c.S > Number(filter.maxSpan) + 1e-6) { return false; }
      if (filter.excludeSuspended && c.isSuspended) { return false; }
      return true;
    });
  }

  function listSeries(vendor) {
    return Object.keys(SERIES).map(function (k) { return SERIES[k]; }).filter(function (s) {
      return !vendor || vendor === "all" || s.vendor === vendor;
    });
  }

  function findNearestCrane(opts) {
    opts = opts || {};
    var pool = queryCranes({ vendor: opts.vendor, series: opts.series, excludeSuspended: opts.excludeSuspended });
    if (!pool.length) { pool = CRANE_CATALOG; }
    var targetQ = Number(opts.Q) || 10;
    var targetS = Number(opts.S) || 16.5;
    var best = pool[0], bestScore = Infinity;
    for (var i = 0; i < pool.length; i++) {
      var c = pool[i];
      var qErr = Math.abs(c.Q - targetQ) / Math.max(targetQ, 1);
      var sErr = Math.abs(c.S - targetS) / Math.max(targetS, 1);
      var sc = qErr * 4.0 + sErr;
      if (sc < bestScore) { bestScore = sc; best = c; }
    }
    return best;
  }

  // 计算排架柱牛腿/支座反力影响线系数 ySum（单台或双台紧靠）
  // mode: "interior" 两跨连续相邻支座 x∈[-baySpacing, +baySpacing]; "end" 端榀单侧简支 x∈[0, baySpacing]
  function calcCorbelInfluenceFactor(baySpacing, nCranes, K, dMin, mode, wheelCount) {
    var L = Math.max(1.0, Number(baySpacing) || 6.0);
    var nc = Number(nCranes) >= 2 ? 2 : 1;
    var kw = Math.max(0.5, Number(K) || 3.4);
    var d = Math.max(0.4, Number(dMin) || 1.1);
    var perSide = (Number(wheelCount) === 8) ? 4 : 2;
    var singleOffsets = [];
    if (perSide === 4) {
      // 8轮吊车每侧2组台车（近似台车间距 0.25K、内距 0.50K）
      var sub = Math.min(1.0, kw * 0.2);
      singleOffsets = [0, sub, kw - sub, kw];
    } else {
      singleOffsets = [0, kw];
    }
    var offsets = singleOffsets.slice();
    if (nc === 2) {
      var base2 = kw + d;
      for (var i = 0; i < singleOffsets.length; i++) {
        offsets.push(base2 + singleOffsets[i]);
      }
    }
    var isEnd = (mode === "end");
    var bestSum = 0;
    var eps = 1e-7;
    for (var pi = 0; pi < offsets.length; pi++) {
      var xLead = -offsets[pi];
      var s = 0;
      for (var j = 0; j < offsets.length; j++) {
        var x = xLead + offsets[j];
        if (isEnd) {
          if (x >= -eps && x <= L + eps) {
            var xc = Math.max(0, Math.min(L, x));
            s += Math.max(0, 1 - xc / L);
          }
        } else {
          if (x > -L + eps && x < L - eps) {
            s += Math.max(0, 1 - Math.abs(x) / L);
          }
        }
      }
      if (s > bestSum) { bestSum = s; }
    }
    return bestSum;
  }

  // 根据吊车库条目计算单轮横向水平制动力（GB 50009-2012 §6.1.2）
  function calcCraneTmax(entry, alphaH) {
    if (!entry) { return 0; }
    var a = Number(alphaH) > 0 ? Number(alphaH) : (entry.isHardHook ? 0.20 : 0.10);
    return a * (Number(entry.Q) + Number(entry.Gtrolley || 0)) * G_ACC / 4;
  }

  var api = {
    VENDORS: VENDORS,
    SERIES: SERIES,
    DUTY_LEVELS: DUTY_LEVELS,
    RAIL_PRESETS: RAIL_PRESETS,
    CRANE_CATALOG: CRANE_CATALOG,
    getCraneById: getCraneById,
    queryCranes: queryCranes,
    listSeries: listSeries,
    findNearestCrane: findNearestCrane,
    calcCorbelInfluenceFactor: calcCorbelInfluenceFactor,
    calcCraneTmax: calcCraneTmax
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameCraneLibrary = api;
})(typeof window !== "undefined" ? window : globalThis);
