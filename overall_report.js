/* FrameLab 结构总信息计算参数与新版「综合指标」评判报表模块
 * 深度对标盈建科 (YJK) 新版「综合指标」十章体系 + 10 选项卡 80 项工程计算参数对话框，
 * 并内置标准化的反应谱/模态分析扩展接口（modalSpectrum / registerSpectrumProvider）。
 * 零外部依赖，可同时在浏览器 (window.FrameOverallReport) 与 Node (module.exports) 中运行。
 *
 * 核心能力：
 *   1. YJK / PKPM 10 大选项卡、80 项工程计算参数体系（PARAM_TABS + 规范查表联动 + 即时条文帮助）；
 *   2. 标准化反应谱 / 模态分析扩展接口（modalSpectrum），含 GB 50011 §5.1.5 规范反应谱 α(T) 计算；
 *   3. 基于真实有限元与设计结果的 10 大章节全量工程数据核算：
 *      Ch1 工程概况/参数/荷载组合全表 · Ch2 综合指标与七大比 · Ch3 质量分布/质心/刚心/偏心率 ·
 *      Ch4 动力特性/振型/反应谱曲线 · Ch5 分工况逐层位移/控制节点/位移比 · Ch6 双向刚度比/上三层均值/薄弱层 ·
 *      Ch7 剪力/剪重比/刚重比/逐层倾覆/0.2V0 · Ch8 各工况精确静力平衡校核 · Ch9 全楼构件明细台账 ·
 *      Ch10 分楼层与分材料等级工程量经济指标；
 *   4. 「简洁版（审图速查）」与「详细版（新版综合指标 10 章 + 吸顶章节导航）」双模式报表，
 *      支持 4 张矢量 SVG、一键导出独立 HTML / Word (.doc)、打印 PDF 与复制纯文本摘要。
 */
(function (global) {
  "use strict";

  /* ==================== 1. 规范参数基准表（GB 50011 / JGJ 3 / GB 50068 / GB 50009 / GB 50010 / GB 50017） ==================== */

  var STRUCT_SYSTEMS = {
    frame: {
      id: "frame", label: "钢筋混凝土框架结构", short: "RC框架", structMat: "rc",
      driftLimDen: 550, dispRatioLim: 1.20, dispRatioStrict: 1.40,
      stiffRatioLim: 0.70, massRatioLim: 1.50, shearCapRatioLim: 0.80,
      stiffWeightMode: "frame", stiffWeightLim: 10.0, stiffWeightPDeltaLim: 20.0,
      dampingRatio: 0.05, windDamping: 0.05, periodFactor: 0.70, periodCoefLo: 0.08, periodCoefHi: 0.15,
      hbLim: 4.0, periodRatioLim: 0.90, driftClause: "GB 50011 §5.5.1 / JGJ 3 表3.7.3"
    },
    frame_wall: {
      id: "frame_wall", label: "框架-剪力墙结构", short: "框剪", structMat: "rc",
      driftLimDen: 800, dispRatioLim: 1.20, dispRatioStrict: 1.40,
      stiffRatioLim: 0.70, massRatioLim: 1.50, shearCapRatioLim: 0.80,
      stiffWeightMode: "wall", stiffWeightLim: 1.40, stiffWeightPDeltaLim: 2.70,
      dampingRatio: 0.05, windDamping: 0.05, periodFactor: 0.80, periodCoefLo: 0.06, periodCoefHi: 0.12,
      hbLim: 5.0, periodRatioLim: 0.90, driftClause: "GB 50011 §5.5.1 / JGJ 3 表3.7.3"
    },
    wall: {
      id: "wall", label: "剪力墙结构", short: "剪力墙", structMat: "rc",
      driftLimDen: 1000, dispRatioLim: 1.20, dispRatioStrict: 1.40,
      stiffRatioLim: 0.70, massRatioLim: 1.50, shearCapRatioLim: 0.80,
      stiffWeightMode: "wall", stiffWeightLim: 1.40, stiffWeightPDeltaLim: 2.70,
      dampingRatio: 0.05, windDamping: 0.05, periodFactor: 0.90, periodCoefLo: 0.04, periodCoefHi: 0.08,
      hbLim: 6.0, periodRatioLim: 0.90, driftClause: "GB 50011 §5.5.1 / JGJ 3 表3.7.3"
    },
    frame_core: {
      id: "frame_core", label: "框架-核心筒结构", short: "框筒", structMat: "rc",
      driftLimDen: 800, dispRatioLim: 1.20, dispRatioStrict: 1.40,
      stiffRatioLim: 0.70, massRatioLim: 1.50, shearCapRatioLim: 0.80,
      stiffWeightMode: "wall", stiffWeightLim: 1.40, stiffWeightPDeltaLim: 2.70,
      dampingRatio: 0.05, windDamping: 0.05, periodFactor: 0.80, periodCoefLo: 0.06, periodCoefHi: 0.12,
      hbLim: 6.0, periodRatioLim: 0.85, driftClause: "JGJ 3 表3.7.3 / 表3.4.5"
    },
    steel_frame: {
      id: "steel_frame", label: "多高层钢结构框架", short: "钢框架", structMat: "steel",
      driftLimDen: 250, dispRatioLim: 1.20, dispRatioStrict: 1.40,
      stiffRatioLim: 0.70, massRatioLim: 1.50, shearCapRatioLim: 0.80,
      stiffWeightMode: "frame", stiffWeightLim: 10.0, stiffWeightPDeltaLim: 20.0,
      dampingRatio: 0.04, windDamping: 0.02, periodFactor: 0.85, periodCoefLo: 0.10, periodCoefHi: 0.20,
      hbLim: 6.0, periodRatioLim: 0.90, driftClause: "GB 50011 §5.5.1 / GB 50017 §B.1"
    },
    steel_brace: {
      id: "steel_brace", label: "钢框架-支撑结构", short: "钢框撑", structMat: "steel",
      driftLimDen: 300, dispRatioLim: 1.20, dispRatioStrict: 1.40,
      stiffRatioLim: 0.70, massRatioLim: 1.50, shearCapRatioLim: 0.80,
      stiffWeightMode: "wall", stiffWeightLim: 1.40, stiffWeightPDeltaLim: 2.70,
      dampingRatio: 0.04, windDamping: 0.02, periodFactor: 0.85, periodCoefLo: 0.08, periodCoefHi: 0.15,
      hbLim: 6.5, periodRatioLim: 0.90, driftClause: "GB 50011 §5.5.1 / JGJ 99"
    },
    portal_frame: {
      id: "portal_frame", label: "门式刚架（轻型房屋钢结构）", short: "门式刚架", structMat: "steel", isPortal: true,
      driftLimDen: 60, dispRatioLim: 1.50, dispRatioStrict: 1.50,
      stiffRatioLim: 0, massRatioLim: 0, shearCapRatioLim: 0,
      stiffWeightMode: "frame", stiffWeightLim: 10.0, stiffWeightPDeltaLim: 20.0,
      dampingRatio: 0.04, windDamping: 0.02, periodFactor: 1.00, periodCoefLo: 0.08, periodCoefHi: 0.18,
      hbLim: 0, periodRatioLim: 0, driftClause: "GB 51022-2015 表3.3.1"
    }
  };

  var SAFETY_GRADES = {
    "1": { id: "1", label: "一级（重要建筑，γ0=1.10）", gamma0: 1.10 },
    "2": { id: "2", label: "二级（一般建筑，γ0=1.00）", gamma0: 1.00 },
    "3": { id: "3", label: "三级（次要建筑，γ0=0.90）", gamma0: 0.90 }
  };

  var SEISMIC_INTENSITY = {
    "0":   { id: "0",   label: "非抗震（<6度）", ag: 0,    alphaMax: 0,    shearWeightLim: 0 },
    "6":   { id: "6",   label: "6度 (0.05g)",    ag: 0.05, alphaMax: 0.04, shearWeightLim: 0.8 },
    "7":   { id: "7",   label: "7度 (0.10g)",    ag: 0.10, alphaMax: 0.08, shearWeightLim: 1.6 },
    "7.5": { id: "7.5", label: "7度半 (0.15g)",  ag: 0.15, alphaMax: 0.12, shearWeightLim: 2.4 },
    "8":   { id: "8",   label: "8度 (0.20g)",    ag: 0.20, alphaMax: 0.16, shearWeightLim: 3.2 },
    "8.5": { id: "8.5", label: "8度半 (0.30g)",  ag: 0.30, alphaMax: 0.24, shearWeightLim: 4.8 },
    "9":   { id: "9",   label: "9度 (0.40g)",    ag: 0.40, alphaMax: 0.32, shearWeightLim: 6.4 }
  };

  var TG_TABLE = {
    "1": { I0: 0.20, I1: 0.25, II: 0.35, III: 0.45, IV: 0.65 },
    "2": { I0: 0.25, I1: 0.30, II: 0.40, III: 0.55, IV: 0.75 },
    "3": { I0: 0.30, I1: 0.35, II: 0.45, III: 0.65, IV: 0.90 }
  };

  var SITE_CLASSES = {
    I0: "I0类场地", I1: "I1类场地", II: "II类场地", III: "III类场地", IV: "IV类场地"
  };

  var SEISMIC_MU_LIM = { none: 1.00, g4: 0.90, g3: 0.85, g2: 0.75, g1: 0.65 };
  var SEISMIC_STRONG_COL = { none: 1.00, g4: 1.20, g3: 1.30, g2: 1.50, g1: 1.70 };
  var SEISMIC_COL_RHOMIN = { none: 0.60, g4: 0.60, g3: 0.70, g2: 0.80, g1: 0.90 };
  var SEISMIC_LABELS = { none: "非抗震", g4: "四级抗震", g3: "三级抗震", g2: "二级抗震", g1: "一级抗震" };

  var ENV_PRESETS = {
    "1":  { beamCover: 20, colCover: 20, wallCover: 15, crackLim: 0.30 },
    "2a": { beamCover: 25, colCover: 25, wallCover: 20, crackLim: 0.20 },
    "2b": { beamCover: 35, colCover: 35, wallCover: 25, crackLim: 0.20 },
    "3a": { beamCover: 40, colCover: 40, wallCover: 30, crackLim: 0.20 }
  };

  var CASE_LABELS = {
    D: "恒载 D", L: "活载 L", Wx: "X向风载 Wx", Wy: "Y向风载 Wy",
    Ex: "X向地震 Ex", Ey: "Y向地震 Ey", T: "温度作用 T"
  };

  function lookupTg(siteClass, seismicGroup) {
    var row = TG_TABLE[String(seismicGroup || "2")] || TG_TABLE["2"];
    return row[String(siteClass || "II")] || 0.40;
  }


  /* ==================== 1.5 总信息「0. 常用模式」工程预设与自定义模式 ==================== */

  var CUSTOM_MODES_STORAGE_KEY = "framelab_overall_custom_modes_v1";

  var COMMON_MODES = [
    {
      id: "portal",
      name: "门刚",
      fullName: "门式刚架（轻型房屋钢结构）",
      tag: "GB 51022 / 轻钢",
      desc: "单层/轻型门式刚架：弹性非刚性楼板、无填充墙周期不折减、钢材阻尼比 0.04、柱顶位移角限值 H/60。",
      builtin: true,
      cfg: {
        structSys: "portal_frame", structMat: "steel", safetyGrade: "2", designLife: "50",
        horizAngle: 0, floorLoadMethod: "once", baseStories: 0, embedFloor: 1,
        podiumStories: 0, transferFloor: 0, rigidFloor: false,
        calcPDelta: true, calcMemSecondOrder: true, rigidZone: false, wallOutPlane: false,
        wallMeshHmax: 1.0, slabMeshHmax: 1.0,
        stiffRatioMethod: "shear", eigenCount: 9, effMassLim: 90, periodRatioLim: 0.90,
        windW0: 0.45, windW0_100: 0.50, windRoughness: "B", windShapeCoef: 1.30,
        windDamping: 0.02, windGust: false, windCross: false, windComfortLim: 0.25,
        seismicIntensity: "7", seismicCat: "C", siteClass: "II", seismicGroup: "2",
        tg: 0.40, dampingRatio: 0.04, periodFactor: 1.00, eccentricity: false,
        biSeismic: false, vertSeismic: false,
        spectrumMethod: "CQC", dispRatioMethod: "cqc", seismicLevel: "frequent", spectrumAutoInject: true,
        liveCombPsiC: 0.70, liveCombPsiQ: 0.50, gravityDeadCoef: 1.00,
        livePattern: false, liveColReduce: false, liveBeamReduce: false,
        beamStiffAmp: 1.00, beamTorReduce: 1.00, cbStiffReduce: 1.00, beamEndMReduce: 1.00,
        weakStoryAmp: 1.15, strongColCoef: 1.00, shearWeightAdj: false, v02qAdj: false,
        codeConc: "GB50010-2010", codeSteel: "GB51022-2015", frameSeismicGrade: "none",
        wallSeismicGrade: "none", envId: "1", colAxialLimAdj: 1.00, shearCapRatioLim: 0.80, steelNetGross: 0.85,
        beamCover: 25, colCover: 25, wallCover: 20, wallVertRho: 0, wallHorizSpacing: 200, bottomStrengthenStories: 0, edgeCombineMode: "sum", wallDesignMode: "pier", compositeWallSets: "", beamRhoMin: 0.20, colRhoMin: 0.60,
        beamMaxRho: 2.50, crackLim: 0.30, deflLimDen: 180,
        loadCode: "GB55001", driftLimDen: 60, dispRatioLim: 1.50, stiffRatioLim: 0.70,
        massRatioLim: 1.50, shearWeightLim: 1.6, stiffWeightLim: 10.0, overturnLim: 1.50
      }
    },
    {
      id: "rc_multi",
      name: "混凝土多高层",
      fullName: "混凝土多高层建筑（RC 框架 / 框剪）",
      tag: "GB 50010 / JGJ 3",
      desc: "常规多高层钢筋混凝土建筑：刚性楼板假定、模拟施工加载、阻尼比 0.05、周期折减 0.70、位移角 1/550、三级抗震。",
      builtin: true,
      cfg: {
        structSys: "frame", structMat: "rc", safetyGrade: "2", designLife: "50",
        horizAngle: 0, floorLoadMethod: "sim1", baseStories: 0, embedFloor: 1,
        podiumStories: 0, transferFloor: 0, rigidFloor: true,
        calcPDelta: true, calcMemSecondOrder: true, rigidZone: false, wallOutPlane: true,
        wallMeshHmax: 1.0, slabMeshHmax: 1.0,
        stiffRatioMethod: "shear", modalMethod: "ritz", eigenCount: 15, effMassLim: 90, periodRatioLim: 0.90,
        windW0: 0.40, windW0_100: 0.45, windRoughness: "C", windShapeCoef: 1.30,
        windDamping: 0.05, windGust: true, windCross: false, windComfortLim: 0.25,
        seismicIntensity: "7", seismicCat: "C", siteClass: "II", seismicGroup: "2",
        tg: 0.40, dampingRatio: 0.05, periodFactor: 0.70, eccentricity: true,
        biSeismic: false, vertSeismic: false,
        spectrumMethod: "CQC", dispRatioMethod: "prescribed", seismicLevel: "frequent", spectrumAutoInject: true,
        liveCombPsiC: 0.70, liveCombPsiQ: 0.50, gravityDeadCoef: 1.00,
        livePattern: true, liveColReduce: true, liveBeamReduce: false,
        beamStiffAmp: 2.00, beamTorReduce: 0.40, cbStiffReduce: 0.70, beamEndMReduce: 0.85,
        weakStoryAmp: 1.25, strongColCoef: 1.30, shearWeightAdj: true, v02qAdj: false,
        codeConc: "GB50010-2010", codeSteel: "GB50017-2017", frameSeismicGrade: "g3",
        wallSeismicGrade: "g3", envId: "1", colAxialLimAdj: 0.85, shearCapRatioLim: 0.80, steelNetGross: 0.85,
        beamCover: 25, colCover: 25, wallCover: 20, beamRhoMin: 0.25, colRhoMin: 0.70,
        beamMaxRho: 2.50, crackLim: 0.30, deflLimDen: 250,
        loadCode: "GB55001", driftLimDen: 550, dispRatioLim: 1.20, stiffRatioLim: 0.70,
        massRatioLim: 1.50, shearWeightLim: 1.6, stiffWeightLim: 10.0, overturnLim: 1.50
      }
    },
    {
      id: "steel_multi",
      name: "钢构多高层",
      fullName: "钢结构多高层建筑（钢框架 / 钢框撑）",
      tag: "GB 50017 / JGJ 99",
      desc: "多高层钢结构建筑：刚性楼板、阻尼比 0.04（风振 0.02）、周期折减 0.85、位移角限值 1/250、不调幅。",
      builtin: true,
      cfg: {
        structSys: "steel_frame", structMat: "steel", safetyGrade: "2", designLife: "50",
        horizAngle: 0, floorLoadMethod: "sim1", baseStories: 0, embedFloor: 1,
        podiumStories: 0, transferFloor: 0, rigidFloor: true,
        calcPDelta: true, calcMemSecondOrder: true, rigidZone: false, wallOutPlane: true,
        wallMeshHmax: 1.0, slabMeshHmax: 1.0,
        stiffRatioMethod: "shear", modalMethod: "ritz", eigenCount: 15, effMassLim: 90, periodRatioLim: 0.90,
        windW0: 0.45, windW0_100: 0.50, windRoughness: "C", windShapeCoef: 1.30,
        windDamping: 0.02, windGust: true, windCross: false, windComfortLim: 0.25,
        seismicIntensity: "7", seismicCat: "C", siteClass: "II", seismicGroup: "2",
        tg: 0.40, dampingRatio: 0.04, periodFactor: 0.85, eccentricity: true,
        biSeismic: false, vertSeismic: false,
        spectrumMethod: "CQC", dispRatioMethod: "prescribed", seismicLevel: "frequent", spectrumAutoInject: true,
        liveCombPsiC: 0.70, liveCombPsiQ: 0.50, gravityDeadCoef: 1.00,
        livePattern: true, liveColReduce: true, liveBeamReduce: false,
        beamStiffAmp: 1.20, beamTorReduce: 1.00, cbStiffReduce: 1.00, beamEndMReduce: 1.00,
        weakStoryAmp: 1.25, strongColCoef: 1.20, shearWeightAdj: true, v02qAdj: false,
        codeConc: "GB50010-2010", codeSteel: "GB50017-2017", frameSeismicGrade: "g4",
        inPlaneMethod: "gb50017_e", beamSlabRestraint: true,
        wallSeismicGrade: "none", envId: "1", colAxialLimAdj: 0.90, shearCapRatioLim: 0.80, steelNetGross: 0.85,
        beamCover: 25, colCover: 25, wallCover: 20, wallVertRho: 0, wallHorizSpacing: 200, bottomStrengthenStories: 0, edgeCombineMode: "sum", wallDesignMode: "pier", compositeWallSets: "", beamRhoMin: 0.20, colRhoMin: 0.60,
        beamMaxRho: 2.50, crackLim: 0.30, deflLimDen: 250,
        loadCode: "GB55001", driftLimDen: 250, dispRatioLim: 1.20, stiffRatioLim: 0.70,
        massRatioLim: 1.50, shearWeightLim: 1.6, stiffWeightLim: 10.0, overturnLim: 1.50
      }
    },
    {
      id: "space_steel",
      name: "空间钢构",
      fullName: "空间钢结构（网架 / 网壳 / 大跨屋盖）",
      tag: "JGJ 7 / 空间网格",
      desc: "大跨度空间网架/网壳：取消刚性楼板、阻尼比 0.02、启用双向与竖向地震、18 阶振型、挠度控制 L/250。",
      builtin: true,
      cfg: {
        structSys: "steel_brace", structMat: "steel", safetyGrade: "2", designLife: "50",
        horizAngle: 0, floorLoadMethod: "once", baseStories: 0, embedFloor: 1,
        podiumStories: 0, transferFloor: 0, rigidFloor: false,
        calcPDelta: true, calcMemSecondOrder: true, rigidZone: false, wallOutPlane: false,
        wallMeshHmax: 1.0, slabMeshHmax: 1.0,
        stiffRatioMethod: "shear", eigenCount: 18, effMassLim: 90, periodRatioLim: 0.90,
        windW0: 0.45, windW0_100: 0.55, windRoughness: "B", windShapeCoef: 1.20,
        windDamping: 0.02, windGust: true, windCross: true, windComfortLim: 0.25,
        seismicIntensity: "7", seismicCat: "C", siteClass: "II", seismicGroup: "2",
        tg: 0.40, dampingRatio: 0.02, periodFactor: 1.00, eccentricity: false,
        biSeismic: true, vertSeismic: true,
        spectrumMethod: "CQC", dispRatioMethod: "cqc", seismicLevel: "frequent", spectrumAutoInject: true,
        liveCombPsiC: 0.70, liveCombPsiQ: 0.50, gravityDeadCoef: 1.00,
        livePattern: false, liveColReduce: false, liveBeamReduce: false,
        beamStiffAmp: 1.00, beamTorReduce: 1.00, cbStiffReduce: 1.00, beamEndMReduce: 1.00,
        weakStoryAmp: 1.15, strongColCoef: 1.00, shearWeightAdj: false, v02qAdj: false,
        codeConc: "GB50010-2010", codeSteel: "GB51022-2015", frameSeismicGrade: "none",
        wallSeismicGrade: "none", envId: "1", colAxialLimAdj: 1.00, shearCapRatioLim: 0.80, steelNetGross: 0.85,
        beamCover: 25, colCover: 25, wallCover: 20, wallVertRho: 0, wallHorizSpacing: 200, bottomStrengthenStories: 0, edgeCombineMode: "sum", wallDesignMode: "pier", compositeWallSets: "", beamRhoMin: 0.20, colRhoMin: 0.60,
        beamMaxRho: 2.50, crackLim: 0.30, deflLimDen: 250,
        loadCode: "GB55001", driftLimDen: 300, dispRatioLim: 1.40, stiffRatioLim: 0.70,
        massRatioLim: 1.50, shearWeightLim: 1.6, stiffWeightLim: 10.0, overturnLim: 1.50
      }
    }
  ];

  function loadCustomModes() {
    try {
      if (typeof localStorage === "undefined") { return []; }
      var raw = localStorage.getItem(CUSTOM_MODES_STORAGE_KEY);
      if (!raw) { return []; }
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.filter(function (x) { return x && x.id && x.name && x.cfg; }) : [];
    } catch (e) { return []; }
  }

  function persistCustomModes(arr) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(CUSTOM_MODES_STORAGE_KEY, JSON.stringify(arr || []));
      }
    } catch (e) {}
  }

  function listCommonModes() {
    return COMMON_MODES.concat(loadCustomModes());
  }

  function getCommonMode(id) {
    var all = listCommonModes();
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === id) { return all[i]; }
    }
    return null;
  }

  function saveCustomMode(name, desc, cfgObj) {
    var nm = String(name || "").trim();
    if (!nm) { return null; }
    var cleanCfg = defaultConfig(cfgObj);
    var id = "custom_" + Date.now().toString(36);
    cleanCfg.presetMode = id;
    cleanCfg.presetModeName = nm;
    var item = {
      id: id,
      name: nm,
      fullName: nm,
      tag: "自定义模式",
      desc: String(desc || "").trim() || ("自定义总信息预设：" + summaryText(cleanCfg)),
      builtin: false,
      cfg: cleanCfg
    };
    var arr = loadCustomModes();
    arr.push(item);
    persistCustomModes(arr);
    return item;
  }

  function deleteCustomMode(id) {
    var arr = loadCustomModes().filter(function (m) { return m.id !== id; });
    persistCustomModes(arr);
    return arr;
  }

  function applyCommonMode(modeId, prevCfg) {
    var m = getCommonMode(modeId);
    var base = defaultConfig(prevCfg);
    if (!m || !m.cfg) { return base; }
    var merged = defaultConfig(Object.assign({}, base, m.cfg));
    merged.presetMode = m.id;
    merged.presetModeName = m.name;
    return merged;
  }

  /* ==================== 2. YJK / PKPM 10 大选项卡、80 项参数完整定义 ==================== */

  var PARAM_TABS = [
    {
      id: "general", title: "1. 结构总体信息", short: "总信息",
      desc: "定义结构体系、主材、安全等级、地下室/嵌固端及加载方式，决定规范条文套用与整体指标算法。",
      fields: [
        { key: "structSys", label: "结构体系", type: "select", presetTrigger: "sys",
          options: [["frame", "钢筋混凝土框架结构"], ["frame_wall", "框架-剪力墙结构"], ["wall", "剪力墙结构"], ["frame_core", "框架-核心筒结构"], ["steel_frame", "多高层钢结构框架"], ["steel_brace", "钢框架-支撑结构"], ["portal_frame", "门式刚架（轻型房屋钢结构）"]],
          help: "GB 50011 §5.5.1 / JGJ 3 表3.7.3：切换体系将自动联动弹性层间位移角限值、刚重比判别模式、阻尼比与周期折减系数。" },
        { key: "structMat", label: "结构材料信息", type: "select",
          options: [["rc", "钢筋混凝土结构"], ["steel", "钢结构"], ["hybrid", "钢与混凝土混合结构"]],
          help: "决定结构阻尼比默认值、风振阻尼比及材料汇总统计基准。" },
        { key: "safetyGrade", label: "安全等级 / 重要性系数 γ0", type: "select",
          options: [["1", "一级（重要建筑，γ0=1.10）"], ["2", "二级（一般建筑，γ0=1.00）"], ["3", "三级（次要建筑，γ0=0.90）"]],
          help: "GB 50068 表3.2.1：结构重要性系数 γ0 用于承载能力极限状态表达式，一般民用建筑取二级 γ0=1.00。" },
        { key: "frameSeismicGrade", label: "抗震等级（框架）", type: "select", presetTrigger: "grade", syncMain: "ds-seismic",
          options: [["none", "非抗震"], ["g4", "四级抗震"], ["g3", "三级抗震"], ["g2", "二级抗震"], ["g1", "一级抗震"]],
          help: "GB 50011 表6.1.2 / §6.3.3：与「7. 设计信息」联动，决定梁端受压区相对高度限值（一级 x≤0.25h0、二/三级 x≤0.35h0、四级/非抗震 x≤ξbh0）、抗震等级对应最大配筋率及 2.5% 最大配筋率验算、柱轴压比限值与强柱弱梁系数 ηc。" },
        { key: "designLife", label: "设计使用年限", type: "select",
          options: [["50", "50 年（普通房屋和构筑物）"], ["100", "100 年（纪念性/特别重要建筑）"], ["25", "25 年（易于替换构件）"]],
          help: "GB 50068 表3.3.1：影响风荷载/雪荷载重现期与耐久性保护层厚度控制。" },
        { key: "horizAngle", label: "水平力与整体坐标夹角", type: "number", unit: "°", min: -180, max: 180, step: 5,
          help: "YJK 总信息参数：输入主轴与整体 X 轴夹角，斜交抗侧力构件或非正交平面可按主轴方向施加水平力。" },
        { key: "floorLoadMethod", label: "恒活荷载加载方式", type: "select",
          options: [["sim1", "模拟施工加载 1（逐层找平）"], ["sim3", "模拟施工加载 3（分层刚度）"], ["once", "一次性加载"]],
          help: "YJK/SATWE 竖向荷载计算方式：多高层宜采用模拟施工加载以消除竖向构件轴向压缩差对上部梁内力的畸变。" },
        { key: "baseStories", label: "地下室层数", type: "number", unit: "层", min: 0, max: 10, step: 1,
          help: "地下室层数影响风荷载起算标高、地下室侧向土约束及底部加强区起算位置。" },
        { key: "embedFloor", label: "嵌固端所在层号", type: "number", unit: "层", min: 1, max: 10, step: 1,
          help: "GB 50011 §6.1.14：无地下室时取 1（基础顶面）；地下室顶板作嵌固端时取地下室层数+1，且需满足地下室刚度比 ≥2.0。" },
        { key: "podiumStories", label: "裙房层数", type: "number", unit: "层", min: 0, max: 10, step: 1,
          help: "带裙房高层建筑中，裙房及上下相邻层的抗震等级与剪力墙边缘构件需按高规加强。" },
        { key: "transferFloor", label: "转换层所在层号", type: "number", unit: "层", min: 0, max: 20, step: 1,
          help: "0 表示无转换层；设转换层时需专项校核转换层上下等效侧向刚度比（JGJ 3 附录 E）。" },
        { key: "rigidFloor", label: "强制刚性楼板假定（整体指标校核用）", type: "bool",
          help: "JGJ 3 §3.4.5：计算扭转位移比与周期比时规范要求勾选刚性楼板假定，配筋计算时宜采用弹性板/真实刚度。" }
      ]
    },
    {
      id: "control", title: "2. 计算控制信息", short: "计算控制",
      desc: "控制二阶效应、刚域模型、层刚度比算法及动力振型与周期比控制基准。",
      fields: [
        { key: "calcPDelta", label: "考虑重力二阶效应 (P-Δ)", type: "bool",
          help: "JGJ 3 §5.4.4：当刚重比不满足免考二阶效应限值（框架 <20 / 墙 <2.7）时，必须勾选考虑 P-Δ 效应。" },
        { key: "calcMemSecondOrder", label: "考虑构件二阶挠曲效应 (p-δ)", type: "bool",
          help: "GB 50010 §6.2.4：柱长细比 l0/h > 5 时，设计引擎已按 ηns 放大弯矩计入构件挠曲二阶效应。" },
        { key: "rigidZone", label: "梁柱重叠部分简化作刚域", type: "bool",
          help: "YJK 计算控制项：考虑节点核心区尺寸刚度，避免按轴线跨度算出的梁端支座负弯矩偏保守。" },
        { key: "wallOutPlane", label: "剪力墙考虑平面外刚度", type: "bool",
          help: "壳单元采用薄板/厚板弯曲刚度时自动计入平面外刚度，防止悬挑梁或楼面梁搭接在墙面外出现机构。" },
        { key: "elasticMembrane", label: "弹性板按弹性膜假定（仅面内刚度）", type: "bool",
          help: "YJK 弹性膜假定：仅计入楼板面内拉压与剪力刚度，面外弯曲/剪切刚度置零（适用于斜屋面、转换厚板或仅传递水平剪力的楼盖）。" },
        { key: "wallMeshHmax", label: "墙元细分最大控制边长", type: "number", unit: "m", min: 0, max: 20, step: 0.1,
          help: "PKPM SATWE / YJK 计算控制信息：剪力墙壳单元自动剖分最大边长（默认 1.0 m，常规取 1.0~2.0 m；设 0 时回退固定面细分）。" },
        { key: "slabMeshHmax", label: "弹性板(壳板)细分最大控制边长", type: "number", unit: "m", min: 0, max: 20, step: 0.1,
          help: "PKPM SATWE / YJK 计算控制信息：有限元壳板 (femShell) 自动剖分最大边长（默认 1.0 m，大模型可取 1.0~2.0 m；设 0 时回退固定面细分）。" },
        { key: "stiffRatioMethod", label: "层侧向刚度比计算方法", type: "select",
          options: [["shear", "地震剪力与层间位移比 (Vi/Δui)"], ["shear_h", "规范层高修正剪切刚度 (高规 §3.5.2)"], ["d_val", "柱抗侧 D 值法等效刚度"]],
          help: "JGJ 3 §3.5.2 / GB 50011 §3.4.3：框架结构宜采用 Vi/Δui，相邻层层高不同时需按层高比修正。" },
        { key: "eigenCount", label: "计算振型个数", type: "number", unit: "阶", min: 3, max: 60, step: 3,
          help: "GB 50011 §5.2.2：一般取 3×楼层数（不少于 9~15 阶），以保证 X/Y 双向振型参与质量系数均 ≥90%。" },
        { key: "effMassLim", label: "有效质量参与系数限值", type: "number", unit: "%", min: 80, max: 99, step: 1,
          help: "JGJ 3 §5.1.13：振型数应使各方向有效质量系数不小于 90%。" },
        { key: "periodRatioLim", label: "扭转周期比限值 Tt/T1", type: "number", unit: "", min: 0.70, max: 0.95, step: 0.05,
          help: "JGJ 3 §3.4.5：A 级高度高层建筑 Tt/T1 不应大于 0.90，B 级高度及混合/复杂高层不应大于 0.85。" }
      ]
    },
    {
      id: "wind", title: "3. 风荷载信息", short: "风荷载",
      desc: "按《建筑结构荷载规范》GB 50009 定义基本风压、粗糙度、体型系数、风振及舒适度限值。",
      fields: [
        { key: "windW0", label: "50年重现期基本风压 w0", type: "number", unit: "kN/m²", min: 0.20, max: 1.50, step: 0.05,
          help: "GB 50009 附录 E：一般建筑按 50 年一遇基本风压取值（如北京 0.45、上海 0.55、广州 0.50）。" },
        { key: "windW0_100", label: "100年重现期基本风压", type: "number", unit: "kN/m²", min: 0.20, max: 1.80, step: 0.05,
          help: "JGJ 3 §4.2.2：对风荷载比较敏感的高层建筑，承载力设计应按 100 年重现期风压或乘 1.1 放大。" },
        { key: "windRoughness", label: "地面粗糙度类别", type: "select",
          options: [["A", "A 类（近海海面/海岛/沙漠）"], ["B", "B 类（田野/乡村/中小城镇）"], ["C", "C 类（有密集建筑群的城市市区）"], ["D", "D 类（大城市高楼密集市中心）"]],
          help: "GB 50009 §8.2.1：决定风压高度变化系数 μz，市区常规工程多选 B 类或 C 类。" },
        { key: "windShapeCoef", label: "结构风荷载体型系数 μs", type: "number", unit: "", min: 0.6, max: 2.0, step: 0.05,
          help: "GB 50009 表8.3.1：常规矩形平面迎风+背风合体型系数取 1.30（高规取 1.3~1.4）。" },
        { key: "windDamping", label: "风荷载计算阻尼比", type: "number", unit: "", min: 0.01, max: 0.10, step: 0.01,
          help: "GB 50009 §8.4.4：钢筋混凝土结构风振阻尼比取 0.05，钢结构取 0.01~0.02。" },
        { key: "windGust", label: "考虑顺风向风振影响 (βz)", type: "bool",
          help: "GB 50009 §8.4.1：高度 >30m 且高宽比 >1.5 或基本周期 T1 > 0.25s 的房屋应考虑顺风向风振。" },
        { key: "windCross", label: "考虑横风向及扭转风振", type: "bool",
          help: "GB 50009 §8.5：对超高层或高宽比较大、截面规则的结构宜复核横风向与扭转风振。" },
        { key: "windComfortLim", label: "顶点风振加速度限值", type: "number", unit: "m/s²", min: 0.10, max: 0.40, step: 0.05,
          help: "JGJ 3 §3.7.6：10 年重现期风荷载下，住宅/公寓 ≤0.15 m/s²，办公/旅馆 ≤0.25 m/s²。" }
      ]
    },
    {
      id: "seismic", title: "4. 地震信息", short: "地震信息",
      desc: "按《建筑抗震设计规范》GB 50011 设置设防烈度、场地、分组、自动查表特征周期 Tg 及阻尼折减。",
      fields: [
        { key: "seismicIntensity", label: "抗震设防烈度", type: "select", presetTrigger: "intensity",
          options: [["0", "非抗震（<6度）"], ["6", "6度 (0.05g)"], ["7", "7度 (0.10g)"], ["7.5", "7度半 (0.15g)"], ["8", "8度 (0.20g)"], ["8.5", "8度半 (0.30g)"], ["9", "9度 (0.40g)"]],
          help: "GB 50011 表3.2.2 & 表5.2.5：切换烈度自动联动地震影响系数最大值 αmax 及最小剪重比限值 λmin。" },
        { key: "seismicCat", label: "抗震设防类别", type: "select",
          options: [["C", "标准设防类（丙类）"], ["B", "重点设防类（乙类，抗震措施+1度）"], ["A", "特殊设防类（甲类）"], ["D", "适度设防类（丁类）"]],
          help: "GB 50223：乙类建筑地震作用按本地区设防烈度，抗震措施提高一度（9度时不提高）。" },
        { key: "siteClass", label: "建筑场地类别", type: "select", presetTrigger: "tg",
          options: [["I0", "I0 类场地"], ["I1", "I1 类场地"], ["II", "II 类场地"], ["III", "III 类场地"], ["IV", "IV 类场地"]],
          help: "GB 50011 表5.1.4-2：与设计地震分组共同决定场地特征周期 Tg。" },
        { key: "seismicGroup", label: "设计地震分组", type: "select", presetTrigger: "tg",
          options: [["1", "第一组"], ["2", "第二组"], ["3", "第三组"]],
          help: "GB 50011 表5.1.4-2：更改后自动查表更新特征周期 Tg（如 II类2组 → Tg=0.40s）。" },
        { key: "tg", label: "特征周期 Tg", type: "number", unit: "s", min: 0.15, max: 1.20, step: 0.05,
          help: "GB 50011 表5.1.4-2：已按场地类别与地震分组自动查表填充，支持罕遇地震(+0.05s)或安评手改。" },
        { key: "dampingRatio", label: "结构阻尼比 ζ", type: "number", unit: "", min: 0.01, max: 0.20, step: 0.01,
          help: "GB 50011 §5.1.5 / §8.2.2：混凝土结构取 0.05，钢结构高度≤50m取0.04、50~200m取0.03、>200m取0.02。" },
        { key: "periodFactor", label: "周期折减系数 ψT", type: "number", unit: "", min: 0.40, max: 1.00, step: 0.05,
          help: "JGJ 3 §4.3.17：考虑非承重填充墙刚度影响，框架取 0.6~0.7，框剪取 0.7~0.8，剪力墙取 0.8~1.0。" },
        { key: "eccentricity", label: "考虑偶然偏心影响 (5%L)", type: "bool",
          help: "JGJ 3 §4.3.3：计算单向水平地震作用与楼层位移比时应考虑 5% 垂直边长的偶然偏心。" },
        { key: "biSeismic", label: "考虑双向地震作用", type: "bool",
          help: "GB 50011 §5.1.1：质量与刚度分布明显不对称的结构，应计入双向水平地震作用下的扭转影响。" },
        { key: "vertSeismic", label: "考虑竖向地震作用", type: "bool",
          help: "GB 50011 §5.3.1：8度/9度大跨度结构、长悬臂及9度高层建筑应计算竖向地震作用。" },
        { key: "spectrumMethod", label: "振型组合方法 (CQC/SRSS)", type: "select",
          options: [["CQC", "CQC 法（完全二次型，考虑扭转耦联 · YJK推荐）"], ["SRSS", "SRSS 法（平方和开平方 · GB 50011 §5.2.2）"]],
          help: "GB 50011 §5.2.2~5.2.3：空间耦联及密频振型应采用 CQC 法（含耦联相关系数 ρjk）；平面无耦联结构可用 SRSS 法对照。" },
        { key: "dispRatioMethod", label: "规定水平力与位移比算法", type: "select",
          options: [
            ["prescribed", "规定水平力法（楼层剪力差静力法 · 高规§3.4.5默认）"],
            ["cqc", "振型组合直接位移法（CQC/SRSS 节点位移直接比）"]
          ],
          help: "JGJ 3 §3.4.5 & 条文说明（YJK / PKPM 默认）：楼层剪力差法由振型组合后的层剪力反算各层水平力 Fi=Vi-Vi+1，施加于楼层质心并叠加 ±5% 偶然偏心扭矩静力求解位移比，消除 CQC 直接组合丢失正负号与动力扭转放大失真；可随时切换 CQC 直接法对照。" },
        { key: "seismicLevel", label: "反应谱地震水准", type: "select",
          options: [["frequent", "多遇地震（小震 · 常规承载力/位移设计）"], ["moderate", "设防地震（中震 · 性能化复核）"], ["rare", "罕遇地震（大震 · Tg自动+0.05s）"]],
          help: "GB 50011 表5.1.4-1：不同地震水准自动查表切换 αmax（罕遇地震特征周期自动增加 0.05s）。" },
        { key: "spectrumAutoInject", label: "反应谱 Ex/Ey 自动并入设计组合", type: "bool",
          help: "YJK 计算联动：运行反应谱后自动将 Ex/Ey（CQC/SRSS）写入地震荷载工况，参与 GB 55001 抗震基本组合与构件配筋设计。" }
      ]
    },
    {
      id: "live", title: "5. 活荷载信息", short: "活荷载",
      desc: "控制活荷载组合值/准永久值系数、重力荷载代表值组合及柱墙/梁活荷载折减。",
      fields: [
        { key: "liveCombPsiC", label: "活荷载组合值系数 ψc", type: "number", unit: "", min: 0.50, max: 1.00, step: 0.05,
          help: "GB 50009 表5.1.1：一般民用建筑楼面活荷载组合值系数 ψc=0.70，藏书库/档案库取 0.90。" },
        { key: "liveCombPsiQ", label: "活荷载准永久/重力代表系数 ψq", type: "number", unit: "", min: 0.30, max: 1.00, step: 0.05,
          help: "GB 50011 表5.1.3：楼面活荷载计入重力荷载代表值 Gi = D + ψq·L，一般民用建筑取 0.50。" },
        { key: "gravityDeadCoef", label: "重力荷载代表值恒载系数", type: "number", unit: "", min: 0.90, max: 1.20, step: 0.05,
          help: "GB 50011 §5.1.3：永久荷载标准值分项系数取 1.00，本项直接参与整体报表各层 Gi 计算。" },
        { key: "livePattern", label: "考虑楼面活荷载不利布置", type: "bool",
          help: "YJK 活荷载信息：连续梁/框架跨中及支座在棋盘式活荷载布置下弯矩常大于满布荷载。" },
        { key: "liveColReduce", label: "柱、墙设计活荷载按层数折减", type: "bool",
          help: "GB 50009 表5.1.2：多层建筑设计柱、墙与基础时，可按计算截面以上层数对活荷载进行折减。" },
        { key: "liveBeamReduce", label: "楼面梁活荷载按从属面积折减", type: "bool",
          help: "GB 50009 §5.1.2：当楼面梁从属面积超过 25m²/50m² 时，允许对活荷载乘 0.90 折减系数。" }
      ]
    },
    {
      id: "adjust", title: "6. 调整信息", short: "调整信息",
      desc: "控制梁刚度放大、扭矩/连梁折减、弯矩调幅、薄弱层放大及强柱弱梁/0.2V0 抗震内力调整。",
      fields: [
        { key: "beamStiffAmp", label: "中梁刚度放大系数", type: "number", unit: "", min: 1.00, max: 2.50, step: 0.10,
          help: "JGJ 3 §5.2.2：考虑现浇楼板翼缘共同工作，现浇楼面中梁刚度放大系数可取 1.3~2.0，边梁取 1.5。" },
        { key: "beamTorReduce", label: "梁扭矩折减系数", type: "number", unit: "", min: 0.40, max: 1.00, step: 0.05,
          help: "JGJ 3 §5.2.4：现浇楼板对梁扭转的约束作用，框架梁扭矩折减系数一般取 0.40。" },
        { key: "cbStiffReduce", label: "连梁刚度折减系数", type: "number", unit: "", min: 0.50, max: 1.00, step: 0.05,
          help: "JGJ 3 §5.2.1：地震作用下剪力墙连梁允许开裂耗能，刚度折减系数不宜小于 0.50，常规取 0.70。" },
        { key: "beamEndMReduce", label: "竖向荷载梁端负弯矩调幅系数", type: "number", unit: "", min: 0.70, max: 1.00, step: 0.05,
          help: "JGJ 3 §5.2.3：现浇框架梁端负弯矩调幅系数取 0.8~0.9（默认 0.85），装配整体式取 0.7~0.8。" },
        { key: "weakStoryAmp", label: "薄弱层地震剪力放大系数", type: "number", unit: "", min: 1.00, max: 1.50, step: 0.05,
          help: "GB 50011 §3.4.4 / JGJ 3 §3.5.8：刚度比或受剪承载力比判别为薄弱层时，该层地震剪力应乘以不小于 1.25 的放大系数。" },
        { key: "strongColCoef", label: "强柱弱梁柱端弯矩增大系数 ηc", type: "number", unit: "", min: 1.00, max: 2.00, step: 0.10,
          help: "GB 50011 §6.2.2：一级1.7、二级1.5、三级1.3、四级1.2、非抗震1.0，切换框架抗震等级自动联动。" },
        { key: "shearWeightAdj", label: "剪重比不足自动放大楼层地震剪力", type: "bool",
          help: "GB 50011 §5.2.5：楼层地震剪力系数小于表5.2.5限值时，应对该层地震剪力进行等比放大。" },
        { key: "v02qAdj", label: "框剪结构框架柱 0.2V0 剪力调整", type: "bool",
          help: "GB 50011 §6.2.13 / JGJ 3 §8.1.4：框剪结构任一层框架承担剪力小于 0.2V0 时，按 min(0.2V0, 1.5Vf,max) 调整。" }
      ]
    },
    {
      id: "design", title: "7. 设计信息", short: "设计信息",
      desc: "设置现行混凝土/钢结构规范、框架与剪力墙抗震等级、环境类别及轴压比/受剪承载力比控制。",
      fields: [
        { key: "codeConc", label: "混凝土结构设计规范", type: "select", syncMain: "ds-conc",
          options: [["GB50010-2010", "GB 50010-2010 (2015年版)"], ["GB50010-2020", "GB 50010-2020 (局部修订)"]],
          help: "同步左侧设计面板混凝土规范，控制最小配筋率严格度与正/斜截面设计公式。" },
        { key: "codeSteel", label: "钢结构设计标准", type: "select", syncMain: "ds-steel",
          options: [["GB50017-2017", "GB 50017-2017"], ["GB50017-2003", "GB 50017-2003"], ["GB51022-2015", "GB 51022-2015（门刚）"]],
          help: "GB 50017-2017 / GB 51022-2015 钢构件强度、整体稳定及变截面门刚验算。" },
        { key: "inPlaneMethod", label: "钢结构稳定设计方法", type: "select",
          options: [
            ["gb50017_e", "GB 50017 附录 E 框架柱计算长度系数法（多高层钢框架默认）"],
            ["gb51022_a08", "GB 51022 附录 A.0.8 整体侧向刚度法（单层等高门刚默认）"],
            ["gb51022_a", "GB 51022 附录 A.0.1~A.0.6 局部法（含 A.0.5 阶形柱 / A.0.6 η）"],
            ["buckling", "一阶弹性屈曲模态反算法（2D/3D 通用 · 自动跳过局部模态）"],
            ["second_order_elastic", "GB 50017 §5.4 二阶弹性法（P-Δ + 缺陷 + μ=1.0 保留 φ）"],
            ["direct_elastic", "GB 50017 §5.5 直接分析法 DAM-E（P-Δ+P-δ + 缺陷 · 免算 μ/φ）"]
          ],
          help: "【方法实测规律与适用范围】① A.0.8 适用于常规单层等高门刚；② A.0.1~A.0.6 适用于单跨/带吊车阶形柱门刚；③ 屈曲模态反算法支持 2D/3D 空间钢结构（自动跳过局部伪模态并双向反算 μx/μy）；④ 二阶弹性法按 ULS 组合施加整体初始缺陷并做 K+Kg 迭代，强制 μ=1.0 保留 φ 验算；⑤ 直接分析法 DAM-E 同步计入整体与构件缺陷，免算 μ/φ 直接验算截面承载力。" },
        { key: "outPlaneMethod", label: "钢构件面外稳定计算长度方式", type: "select",
          options: [
            ["brace_spacing", "侧向支撑/隅撑间距法（常规框架/门刚默认）"],
            ["buckling_3d", "3D 弹性屈曲模态反算 μy（复杂空间钢结构/树状柱推荐）"]
          ],
          help: "当结构为 3D 复杂空间钢结构且采用特征值屈曲法时，选 buckling_3d 将自动由 3D 屈曲模态同步反算强弱轴 μx/μy。" },
        { key: "damProtocol", label: "直接分析法 (DAM-E) 规范口径", type: "select",
          options: [
            ["gb50017_table522", "GB 50017-2017 §5.5 不细分后处理（EI×1.0 + 表5.2.2缺陷 + B1放大，推荐）"],
            ["aisc_080_l1000", "AISC 360-16 刚度折减口径（EI×0.80 / EA×0.80 + 构件 l/1000 + NSUB≥4）"]
          ],
          help: "两套规范口径严格配套、禁止混用：选 GB 50017 表 5.2.2 时刚度不折减（残余应力已等效计入表 5.2.2 综合缺陷）；选 AISC 口径时弹性刚度折减 0.80 并采用构件 l/1000 制造容许初弯曲。" },
        { key: "damUseTauB", label: "AISC 口径启用高轴压 τ_b 刚度折减", type: "bool",
          help: "仅在 AISC 360-16 刚度折减口径下生效：当 αPr/Py > 0.5 时按 τ_b = 4α(1-α) 进一步折减受压构件 EI。" },
        { key: "frameSeismicGrade", label: "框架抗震等级", type: "select", presetTrigger: "grade", syncMain: "ds-seismic",
          options: [["none", "非抗震"], ["g4", "四级抗震"], ["g3", "三级抗震"], ["g2", "二级抗震"], ["g1", "一级抗震"]],
          help: "GB 50011 表6.1.2 / §6.3.3：与「1. 结构总体信息」同步，自动联动梁端受压区高度限值（一级0.25h0、二/三级0.35h0）、梁最大配筋率验算、柱轴压比限值、强柱弱梁系数 ηc 及最小配筋率。" },
        { key: "wallSeismicGrade", label: "剪力墙抗震等级", type: "select",
          options: [["none", "非抗震"], ["g4", "四级抗震"], ["g3", "三级抗震"], ["g2", "二级抗震"], ["g1", "一级抗震"]],
          help: "GB 50011 表6.1.2：控制剪力墙边缘构件、轴压比及底部加强区配筋构造要求。" },
        { key: "envId", label: "混凝土耐久性环境类别", type: "select", presetTrigger: "env", syncMain: "ds-env",
          options: [["1", "一类（室内正常，w≤0.30）"], ["2a", "二a类（露天/潮湿，w≤0.20）"], ["2b", "二b类（干湿交替，w≤0.20）"], ["3a", "三a类（氯盐/近海，w≤0.20）"]],
          help: "GB 50010 表3.5.2 & 表3.4.5：自动联动梁/柱保护层厚度与最大裂缝宽度限值 [w]。" },
        { key: "colAxialLimAdj", label: "柱最大轴压比限值 [μN]", type: "number", unit: "", min: 0.50, max: 1.05, step: 0.05,
          help: "GB 50011 表6.3.6：框架柱一级0.65、二级0.75、三级0.85、四级0.90、非抗震1.00，直接参与整体指标轴压比校核。" },
        { key: "shearCapRatioLim", label: "楼层受剪承载力比限值", type: "number", unit: "", min: 0.50, max: 1.00, step: 0.05,
          help: "GB 50011 §3.4.3 / JGJ 3 §3.5.3：楼层抗侧力构件受剪承载力不宜小于相邻上一层的 80%（A级高规不应小于 65%）。" },
        { key: "steelSwayMode", label: "钢框架柱侧移类型（计算长度）", type: "select",
          options: [["sway", "有侧移框架（纯钢框架默认，GB50017 表E.0.2）"], ["nonsway", "无侧移 / 强支撑框架（GB50017 表E.0.1）"]],
          help: "GB 50017-2017 §8.3.1 & 附录E：自动按节点上下端梁柱线刚度比 K1/K2 求解钢框架柱双向计算长度系数 μx、μy。" },
        { key: "steelNetGross", label: "钢构件净截面与毛截面比 An/A", type: "number", unit: "", min: 0.70, max: 1.00, step: 0.05,
          help: "GB 50017：考虑高强螺栓孔削弱后的受拉净截面比，常规取 0.85。" }
      ]
    },
    {
      id: "rebar", title: "8. 配筋与裂缝信息", short: "配筋裂缝",
      desc: "控制各类构件保护层厚度、最小/最大配筋率、裂缝宽度限值与梁挠度允许值。",
      fields: [
        { key: "beamCover", label: "梁纵筋保护层厚度 c", type: "number", unit: "mm", min: 15, max: 60, step: 5,
          help: "GB 50010 表8.2.1：一类环境梁最小保护层 20mm（YJK 常用 25mm 计入箍筋与施工误差）。" },
        { key: "colCover", label: "柱纵筋保护层厚度 c", type: "number", unit: "mm", min: 15, max: 60, step: 5,
          help: "GB 50010 表8.2.1：一类环境柱最小保护层 20mm，二a类 25mm，二b类 35mm。" },
        { key: "wallCover", label: "剪力墙分布筋保护层 c", type: "number", unit: "mm", min: 15, max: 50, step: 5,
          help: "GB 50010 表8.2.1：一类环境剪力墙最小保护层 15mm，地下室外墙迎水面取 50mm。" },
        { key: "wallVertRho", label: "剪力墙竖向分布筋配筋率 ρsv", type: "number", unit: "%", min: 0, max: 1.20, step: 0.05,
          help: "JGJ 3 §7.2.18：0=按抗震等级自动取最小配筋率（一~三级 0.25%，四级/非抗震 0.20%）；输入正值则按指定值计算墙肢正截面。" },
        { key: "wallHorizSpacing", label: "剪力墙简图水平/竖向分布筋折算间距 Swh", type: "number", unit: "mm", min: 100, max: 300, step: 50,
          help: "YJK 墙柱配筋简图 H Ash / V Asv 的统计间距，默认 200mm（设 100mm 则输出每 100mm 面积）。" },
        { key: "bottomStrengthenStories", label: "剪力墙底部加强部位层数", type: "number", unit: "层", min: 0, max: 10, step: 1,
          help: "JGJ 3 §7.1.4：0=程序自动取 max(底部两层, 0.1H)；>0 时按用户指定层数控制。" },
        { key: "edgeCombineMode", label: "边缘构件纵筋组装方式", type: "select",
          options: [["sum", "相交墙肢端部计算 As 叠加（YJK 缺省）"], ["max", "相交墙肢端部计算 As 取大值"]],
          help: "L/T/十字形墙相交节点处边缘构件计算配筋合并规则，叠加模式自动扣除翼缘重叠区已计入腹板筋。" },
        { key: "wallDesignMode", label: "剪力墙肢设计模式", type: "select",
          options: [
            ["pier", "单肢（一字形墙肢）独立设计（YJK 缺省）"],
            ["selected", "仅对局部指定组合墙肢按整体双偏压设计"],
            ["composite", "全楼连通 L/T/十字墙按组合墙肢双偏压设计"]
          ],
          help: "缺省与 YJK 一致按单肢独立计算；切换 selected 或在下方填写组合墙肢分组后，仅局部指定墙肢按二维纤维双向偏压 PMM 联合配筋并回写边缘构件。" },
        { key: "compositeWallSets", label: "局部组合墙肢定义（可选）", type: "text",
          help: "格式示例：CW1: W1,W2; CW2: A3,A4,A5（支持填标准层墙号 Wx、面号 Ax 或墙肢号 WPx，按同层自动成组执行二维纤维双向偏压配筋；即便为 pier 模式也会对显式指定组生效）。" },
        { key: "beamRhoMin", label: "梁受拉纵筋最小配筋率", type: "number", unit: "%", min: 0.15, max: 0.50, step: 0.05,
          help: "GB 50010 §8.5.1：取 max(0.20%, 45ft/fy%)；抗震梁支座按抗震等级取 0.25%~0.40%。" },
        { key: "colRhoMin", label: "柱全部纵筋最小配筋率", type: "number", unit: "%", min: 0.50, max: 1.50, step: 0.05,
          help: "GB 50011 表6.3.7：框架柱全部纵筋最小配筋率 0.6%~1.0%（角柱/边柱另增 0.1%）。" },
        { key: "beamMaxRho", label: "梁纵筋最大配筋率限值", type: "number", unit: "%", min: 1.50, max: 3.00, step: 0.10,
          help: "GB 50011 §6.3.3 / JGJ 3 §6.3.2：梁端纵向受拉钢筋有效配筋率 ρeff = As/(b·h0) 不宜大于 2.50%，且计入受压筋后的受压区高度应满足各抗震等级限值（一级 x≤0.25h0，二/三级 x≤0.35h0）。" },
        { key: "crackLim", label: "梁最大裂缝宽度限值 [w]", type: "number", unit: "mm", min: 0.15, max: 0.40, step: 0.05,
          help: "GB 50010 表3.4.5：一类环境取 0.30mm，二a/二b/三a类环境取 0.20mm。" },
        { key: "deflLimDen", label: "梁挠度允许限值 L/n", type: "number", unit: "", min: 150, max: 500, step: 50,
          help: "GB 50010 表3.4.3：跨度 <7m 取 L/200，7~9m 取 L/250，>9m 取 L/300。" },
        { key: "minBarDia", label: "纵筋最小选用直径 dmin", type: "select",
          options: [[12, "12 mm"], [14, "14 mm"], [16, "16 mm"], [18, "18 mm"], [20, "20 mm"], [22, "22 mm"], [25, "25 mm"]],
          help: "限制梁、柱自动选筋的纵筋直径下限，避免选用过细或工程不常用直径。" },
        { key: "maxBarDia", label: "纵筋最大选用直径 dmax", type: "select",
          options: [[18, "18 mm"], [20, "20 mm"], [22, "22 mm"], [25, "25 mm"], [28, "28 mm"], [32, "32 mm"]],
          help: "限制梁、柱自动选筋的纵筋直径上限（避免选用不常用特大直径）；大梁配筋自动支持最多 3 排、50 根。" },
        { key: "slsControlRebar", label: "按裂缝与挠度控制自动选筋", type: "bool",
          help: "开启后，梁、板自动选筋在满足受弯承载力基础上，同步优选满足最大裂缝宽度 [w] 与挠度限值 L/n 的最经济配筋（细直径密布或适度增配），避免仅按承载力选筋导致正常使用极限状态泛红超限；关闭则仅按承载力选筋并独立校核。" },
        { key: "pingfaBotContMode", label: "梁平法集中标注通长筋模式", type: "select",
          options: [["both", "上下通长筋均集中标注（2Cxx; 2Cyy，YJK默认）"], ["inSitu", "仅上通长筋集中标注，下部逐跨原位标注"]],
          help: "22G101-1 §4.2.3 & YJK 梁平法：集中标注上下部各设 2 根角部通长筋，所有支座负筋与跨中纵筋均与通长筋严格匹配。" },
        { key: "pingfaAllowMixedDia", label: "允许同排大小直径纵筋搭配", type: "bool",
          help: "22G101-1 §4.2.4：开启后允许角部通长筋与中部支座/跨中纵筋采用不同直径搭配（如 2C20+2C22），角部通长筋始终在前；关闭则全梁同排严格等径选筋。" },
        { key: "pingfaMaxDiaStep", label: "同排纵筋最大允许直径级差", type: "select",
          options: [[1, "1 级（如 C18+C20 / C20+C22）"], [2, "2 级（如 C18+C22 / C20+C25，YJK默认）"]],
          help: "YJK 施工图选筋规范：控制同排搭配钢筋的直径级差（且绝不超过 6mm），确保施工绑扎与应力传递合理。" },
        { key: "pingfaMergeSupport", label: "连续梁中间支座左右负筋拉通归并", type: "bool",
          help: "YJK 默认开启：中间支座左右两侧支座负筋取大拉通归并，避免钢筋在柱节点内二次锚固拥堵；关闭时两侧差异＞1.35倍则分侧标注。" },
        { key: "pingfaErectDia", label: "多肢箍梁架立筋直径", type: "select",
          options: [[12, "12 mm（C12，YJK默认）"], [14, "14 mm（C14）"]],
          help: "22G101-1 §4.2.3：当梁采用四肢/六肢复合箍且上部通长筋为 2 根时，自动在集中标注中补齐架立筋，如 2C20+(2C12)。" },
        { key: "pingfaWaistAuto", label: "腹板 hw≥450mm 自动配置构造腰筋 G", type: "bool",
          help: "GB 50010 §9.2.13：梁腹板高度 hw = h - hf ≥ 450mm 时，自动沿梁两侧按间距 ≤200mm、每侧配筋率 ≥0.1%bhw 配置 G 构造腰筋（受扭超临界时升级为 N 抗扭腰筋）。" },
        { key: "pingfaColDiaLimit", label: "按柱宽限制梁纵筋最大直径（hc/20 与弯锚）", type: "bool",
          help: "GB 50011 §6.3.4-3 & 22G101-1：一、二级抗震框架梁贯通中柱纵筋直径 d ≤ hc/20，且端支座满足弯锚平直段 0.4labE ≤ hc - c，防止选用过粗钢筋导致锚固不足。" },
        { key: "pingfaBotCutoff", label: "非框架梁允许二排底筋不伸入支座 (-n)", type: "bool",
          help: "22G101-1 §4.2.4：开启后，非框架次梁 L 的双排下部纵筋在外排满足支座需求且 ≥1/3 跨中配筋时，标注二排不伸入支座（如 6C20 2(-2)/4）；框架梁默认全伸入支座。" },
        { key: "pingfaMergeEnable", label: "同层梁自动归并同一梁号（YJK 梁归并）", type: "bool",
          help: "22G101-1 §4.2.1 & YJK 施工图归并：截面、跨数与拓扑一致且配筋差异在归并系数内的梁，自动取大包络统一选筋并共用同一梁号（如多根相同框架梁共用 KL1(3)），避免重复新编梁号。" },
        { key: "pingfaMergeFactor", label: "梁配筋归并系数（允许最大配筋差异）", type: "num", step: 0.05, min: 0, max: 0.50,
          help: "YJK 梁归并系数（默认 0.15 = 15%）：设为 0 时仅归并截面与配筋完全相同的梁；设为 0.15~0.25 时，配筋差异在系数以内的同类梁取大包络归并为同一梁号（绝不降配）。" },
        { key: "pingfaMergeSpanTol", label: "归并允许跨度差异容差", type: "num", step: 0.05, min: 0, max: 0.50,
          help: "同跨数连续梁对应跨长相对差异不超过此容差（默认 0.20 = 20%）时允许归并编号。" },
        { key: "pingfaMergeCompactDup", label: "同编号归并梁仅首根标全（其余简标梁号）", type: "bool",
          help: "22G101-1 §4.2.1：开启后，同编号多根归并梁在当前可见方向的首根梁上标完整集中+原位标注，其余同编号梁仅标梁号（如 KL1(3)）以防图面拥挤；关闭则每根均完整标注。" }
      ]
    },
    {
      id: "basement", title: "9. 地下室与嵌固端", short: "地下室",
      desc: "设置地下室土弹簧约束、嵌固端刚度比判别限值及地下室外墙土压力参数。",
      fields: [
        { key: "soilM", label: "地下室侧向土弹簧 m 值", type: "number", unit: "kN/m⁴", min: 0, max: 100000, step: 1000,
          help: "地下室侧向土弹簧刚度系数 m 值（0 表示不计土弹簧约束），直接传入有限元求解器。" },
        { key: "soilStiffRatio", label: "回填土对地下室约束相对刚度比", type: "number", unit: "", min: -1, max: 10, step: 0.5,
          help: "YJK 地下室参数：一般取 3.0；取 0 表示不考虑土约束，取 -1 表示地下室顶板完全侧向嵌固。" },
        { key: "baseEmbedRatioLim", label: "地下室与首层侧向刚度比限值", type: "number", unit: "", min: 1.0, max: 3.0, step: 0.5,
          help: "GB 50011 §6.1.14：地下室顶板作为上部结构嵌固部位时，地下一层与首层剪切刚度比不宜小于 2.0。" },
        { key: "outdoorElev", label: "室外地坪标高", type: "number", unit: "m", min: -10, max: 5, step: 0.15,
          help: "用于确定地下室覆土深度及风荷载起算高度。" },
        { key: "soilGamma", label: "回填土天然重度 γ", type: "number", unit: "kN/m³", min: 14, max: 22, step: 0.5,
          help: "用于地下室外墙侧向土压力计算，黏性土/素填土常规取 18.0 kN/m³。" },
        { key: "soilK0", label: "静止土压力系数 K0", type: "number", unit: "", min: 0.30, max: 0.80, step: 0.05,
          help: "地下室外墙水土合算/分算用静止土压力系数，常规取 0.50。" }
      ]
    },
    {
      id: "limits", title: "10. 指标限值与荷载组合", short: "指标限值",
      desc: "集中管理 YJK 七大比及全部整体控制指标的规范判别限值，以及荷载组合规范标准。",
      fields: [
        { key: "loadCode", label: "荷载组合规范", type: "select", syncMain: "ds-loadcode",
          options: [["GB55001", "GB 55001-2021 (恒1.3 / 活1.5)"], ["GB50009-2012", "GB 50009-2012 (恒1.2 / 活1.4)"]],
          help: "同步荷载组合生成引擎的分项系数标准（GB 55001 全文强制通用规范为 1.3/1.5）。" },
        { key: "driftLimDen", label: "最大层间位移角限值 1/n", type: "number", unit: "", min: 50, max: 2000, step: 50,
          help: "GB 50011 表5.5.1：RC框架 1/550、框剪/框筒 1/800、剪力墙 1/1000、钢框架 1/250、钢框撑 1/300。" },
        { key: "dispRatioLim", label: "楼层最大位移比限值", type: "number", unit: "", min: 1.00, max: 1.80, step: 0.05,
          help: "JGJ 3 §3.4.5：考虑偶然偏心时不宜大于 1.20，A 级高度不应大于 1.50（常规严控 1.40）。" },
        { key: "stiffRatioLim", label: "楼层最小侧向刚度比限值", type: "number", unit: "", min: 0.40, max: 1.00, step: 0.05,
          help: "GB 50011 §3.4.3：本层侧向刚度小于相邻上层 70% 或上三层均值 80% 时判为竖向刚度不规则/软弱层。" },
        { key: "massRatioLim", label: "楼层最大质量比限值", type: "number", unit: "", min: 1.10, max: 2.00, step: 0.10,
          help: "JGJ 3 §3.5.6：楼层质量沿竖向宜均匀分布，不宜大于相邻下层质量的 1.50 倍。" },
        { key: "shearWeightLim", label: "楼层最小剪重比限值 λmin", type: "number", unit: "%", min: 0, max: 15, step: 0.2,
          help: "GB 50011 表5.2.5：6度0.8%、7度1.6%、7度半2.4%、8度3.2%、8度半4.8%、9度6.4%。" },
        { key: "stiffWeightLim", label: "整体稳定刚重比限值", type: "number", unit: "", min: 0.5, max: 30, step: 0.5,
          help: "JGJ 3 §5.4.4：框架结构层刚重比 Dihi/Gi ≥ 10（免P-Δ≥20）；剪力墙/框剪 EJd/(GH²) ≥ 1.4（免P-Δ≥2.7）。" },
        { key: "overturnLim", label: "整体抗倾覆安全系数限值", type: "number", unit: "", min: 1.0, max: 4.0, step: 0.1,
          help: "JGJ 3 §12.1.7：抗倾覆力矩 MR 与倾覆力矩 MO 之比不宜小于 1.50，保证基底零拉应力区可控。" }
      ]
    }
  ];

  function defaultConfig(overrides) {
    var base = {
      presetMode: "rc_multi", presetModeName: "混凝土多高层",
      structSys: "frame", structMat: "rc", safetyGrade: "2", designLife: "50",
      horizAngle: 0, floorLoadMethod: "sim1", baseStories: 0, embedFloor: 1,
      podiumStories: 0, transferFloor: 0, rigidFloor: true,
      calcPDelta: true, calcMemSecondOrder: true, rigidZone: false, wallOutPlane: true,
        wallMeshHmax: 1.0, slabMeshHmax: 1.0,
      stiffRatioMethod: "shear", modalMethod: "ritz", eigenCount: 15, effMassLim: 90, periodRatioLim: 0.90,
      windW0: 0.40, windW0_100: 0.45, windRoughness: "B", windShapeCoef: 1.30,
      windDamping: 0.05, windGust: true, windCross: false, windComfortLim: 0.25,
      seismicIntensity: "7", seismicCat: "C", siteClass: "II", seismicGroup: "2",
      tg: 0.40, dampingRatio: 0.05, periodFactor: 0.70, eccentricity: true,
      biSeismic: false, vertSeismic: false,
      spectrumMethod: "CQC", dispRatioMethod: "prescribed", seismicLevel: "frequent", spectrumAutoInject: true,
      liveCombPsiC: 0.70, liveCombPsiQ: 0.50, gravityDeadCoef: 1.00,
      livePattern: false, liveColReduce: true, liveBeamReduce: false,
      beamStiffAmp: 2.00, beamTorReduce: 0.40, cbStiffReduce: 0.70, beamEndMReduce: 0.85,
      weakStoryAmp: 1.25, strongColCoef: 1.00, shearWeightAdj: true, v02qAdj: false,
      codeConc: "GB50010-2010", codeSteel: "GB50017-2017", frameSeismicGrade: "none",
      wallSeismicGrade: "none", envId: "1", colAxialLimAdj: 1.00, shearCapRatioLim: 0.80, steelSwayMode: "sway", inPlaneMethod: "gb51022_a08", outPlaneMethod: "brace_spacing", damProtocol: "gb50017_table522", damUseTauB: false, steelNetGross: 0.85,
      beamCover: 25, colCover: 25, wallCover: 20, wallVertRho: 0, wallHorizSpacing: 200, bottomStrengthenStories: 0, edgeCombineMode: "sum", wallDesignMode: "pier", compositeWallSets: "", beamRhoMin: 0.20, colRhoMin: 0.60,
      beamMaxRho: 2.50, crackLim: 0.30, deflLimDen: 250, minBarDia: 12, maxBarDia: 32, slsControlRebar: true,
      pingfaTopContCount: 2, pingfaBotContMode: "both", pingfaAllowMixedDia: true, pingfaMaxDiaStep: 2,
      pingfaMergeSupport: true, pingfaErectDia: 12, pingfaWaistAuto: true, pingfaColDiaLimit: true, pingfaBotCutoff: false,
      pingfaMergeEnable: true, pingfaMergeFactor: 0.15, pingfaMergeSpanTol: 0.20, pingfaMergeCompactDup: true,
      soilM: 0, soilStiffRatio: 3.0, baseEmbedRatioLim: 2.0, outdoorElev: -0.45, soilGamma: 18.0, soilK0: 0.50,
      loadCode: "GB55001", driftLimDen: 550, dispRatioLim: 1.20, stiffRatioLim: 0.70,
      massRatioLim: 1.50, shearWeightLim: 1.6, stiffWeightLim: 10.0, overturnLim: 1.50
    };
    if (overrides && typeof overrides === "object") {
      Object.keys(base).forEach(function (k) {
        if (overrides[k] !== undefined && overrides[k] !== null && overrides[k] !== "") {
          if (typeof base[k] === "boolean") { base[k] = !!overrides[k]; }
          else if (typeof base[k] === "number") { var n = Number(overrides[k]); if (isFinite(n)) { base[k] = n; } }
          else { base[k] = String(overrides[k]); }
        }
      });
    }
    return base;
  }

  function presetsForSystem(sysId, intensityId, gradeId, siteClass, seismicGroup, envId) {
    var sys = STRUCT_SYSTEMS[sysId] || STRUCT_SYSTEMS.frame;
    var sei = SEISMIC_INTENSITY[String(intensityId != null ? intensityId : "7")] || SEISMIC_INTENSITY["7"];
    var out = {
      structMat: sys.structMat, dampingRatio: sys.dampingRatio, windDamping: sys.windDamping,
      periodFactor: sys.periodFactor, periodRatioLim: sys.periodRatioLim,
      driftLimDen: sys.driftLimDen, dispRatioLim: sys.dispRatioLim,
      stiffRatioLim: sys.stiffRatioLim, massRatioLim: sys.massRatioLim,
      shearCapRatioLim: sys.shearCapRatioLim, stiffWeightLim: sys.stiffWeightLim,
      shearWeightLim: sei.shearWeightLim, v02qAdj: (sysId === "frame_wall" || sysId === "frame_core")
    };
    if (siteClass || seismicGroup) { out.tg = lookupTg(siteClass || "II", seismicGroup || "2"); }
    if (gradeId != null) {
      out.colAxialLimAdj = SEISMIC_MU_LIM[gradeId] != null ? SEISMIC_MU_LIM[gradeId] : 1.00;
      out.strongColCoef = SEISMIC_STRONG_COL[gradeId] != null ? SEISMIC_STRONG_COL[gradeId] : 1.00;
      out.colRhoMin = SEISMIC_COL_RHOMIN[gradeId] != null ? SEISMIC_COL_RHOMIN[gradeId] : 0.60;
    }
    if (envId != null && ENV_PRESETS[envId]) {
      out.beamCover = ENV_PRESETS[envId].beamCover;
      out.colCover = ENV_PRESETS[envId].colCover;
      out.wallCover = ENV_PRESETS[envId].wallCover;
      out.crackLim = ENV_PRESETS[envId].crackLim;
    }
    return out;
  }

  /* ==================== 3. 反应谱 / 模态分析标准化扩展接口（GB 50011 §5.1.5） ==================== */

  var _spectrumProvider = null;

  function registerSpectrumProvider(fn) {
    _spectrumProvider = (typeof fn === "function") ? fn : null;
  }
  function getSpectrumProvider() { return _spectrumProvider; }

  // GB 50011-2010 §5.1.5 地震影响系数曲线参数
  function codeSpectrumParams(cfg, overrides) {
    var c = defaultConfig(cfg);
    var sei = SEISMIC_INTENSITY[c.seismicIntensity] || SEISMIC_INTENSITY["7"];
    var zeta = (overrides && isFinite(overrides.zeta)) ? overrides.zeta : (c.dampingRatio || 0.05);
    var tg = (overrides && isFinite(overrides.tg)) ? overrides.tg : (c.tg || 0.40);
    var alphaMax = (overrides && isFinite(overrides.alphaMax)) ? overrides.alphaMax : (sei.alphaMax || 0.08);
    var gamma = (overrides && isFinite(overrides.gamma)) ? overrides.gamma : (0.9 + (0.05 - zeta) / (0.3 + 6 * zeta));
    var eta1 = (overrides && isFinite(overrides.eta1)) ? overrides.eta1 : Math.max(0, 0.02 + (0.05 - zeta) / (4 + 32 * zeta));
    var eta2 = (overrides && isFinite(overrides.eta2)) ? overrides.eta2 : Math.max(0.55, 1 + (0.05 - zeta) / (0.08 + 1.6 * zeta));
    return { alphaMax: alphaMax, tg: tg, zeta: zeta, gamma: gamma, eta1: eta1, eta2: eta2 };
  }

  function codeSpectrumAlpha(T, cfg, specParams) {
    var sp = specParams || codeSpectrumParams(cfg);
    if (sp.alphaMax <= 0) { return 0; }
    var t = Math.max(0, Number(T) || 0);
    if (t < 0.1) {
      return (0.45 + (sp.eta2 - 0.45) * (t / 0.1)) * sp.alphaMax;
    }
    if (t <= sp.tg) {
      return sp.eta2 * sp.alphaMax;
    }
    if (t <= 5 * sp.tg) {
      return Math.pow(sp.tg / t, sp.gamma) * sp.eta2 * sp.alphaMax;
    }
    var a5 = Math.pow(0.2, sp.gamma) * sp.eta2;
    return Math.max(0, (a5 - sp.eta1 * (t - 5 * sp.tg)) * sp.alphaMax);
  }

  function normalizeModalSpectrum(raw, cfg, is3D) {
    var baseSpec = codeSpectrumParams(cfg, raw && raw.spectrumCurve);
    if (!raw || typeof raw !== "object") {
      return {
        connected: false, source: null, modes: [], directions: {},
        spectrumCurve: baseSpec,
        T1: 0, T1Mode: 0, Tt: 0, TtMode: 0, periodRatio: null,
        cumMassX: 0, cumMassY: 0, cumMassRz: 0,
        effMassLim: cfg.effMassLim || 90, effMassOk: null, localModes: []
      };
    }
    var rawModes = Array.isArray(raw.modes) ? raw.modes : [];
    var modes = rawModes.map(function (m, idx) {
      var T = Number(m.T) || 0;
      var freq = isFinite(m.freq) && m.freq > 0 ? Number(m.freq) : (T > 1e-9 ? 1 / T : 0);
      var uxF = Number(m.uxFactor || 0), uyF = Number(m.uyFactor || 0), rzF = Number(m.rzFactor || 0);
      var mX = Number(m.massPartX || 0), mY = Number(m.massPartY || 0), mRz = Number(m.massPartRz || 0);
      var alpha = isFinite(m.alpha) ? Number(m.alpha) : codeSpectrumAlpha(T, cfg, baseSpec);
      var isTorsion = rzF >= 0.50;
      var domType = isTorsion ? "扭转" : (uxF >= uyF ? "X平动" : "Y平动");
      return {
        mode: m.mode != null ? m.mode : (idx + 1),
        T: T, freq: freq,
        angleDeg: isFinite(m.angleDeg) ? Number(m.angleDeg) : (uxF >= uyF ? 0 : 90),
        uxFactor: uxF, uyFactor: uyF, rzFactor: rzF,
        massPartX: mX, massPartY: mY, massPartRz: mRz,
        alpha: alpha,
        baseShearX: isFinite(m.baseShearX) ? Number(m.baseShearX) : null,
        baseShearY: isFinite(m.baseShearY) ? Number(m.baseShearY) : null,
        isLocal: !!m.isLocal,
        isTorsion: isTorsion,
        domType: domType
      };
    });

    var T1 = 0, T1Mode = 0, Tt = 0, TtMode = 0;
    var cumX = 0, cumY = 0, cumRz = 0, localModes = [];
    modes.forEach(function (m) {
      cumX += m.massPartX;
      cumY += m.massPartY;
      cumRz += m.massPartRz;
      if (m.isLocal) { localModes.push(m.mode); }
      if (!T1 && !m.isTorsion && !m.isLocal && m.T > 0) { T1 = m.T; T1Mode = m.mode; }
      if (!Tt && m.isTorsion && !m.isLocal && m.T > 0) { Tt = m.T; TtMode = m.mode; }
    });
    if (!T1 && modes.length && modes[0].T > 0) { T1 = modes[0].T; T1Mode = modes[0].mode; }
    var periodRatio = (T1 > 1e-9 && Tt > 1e-9) ? (Tt / T1) : null;
    var effLim = cfg.effMassLim || 90;
    var effMassOk = modes.length ? (cumX >= effLim - 1e-6 && (!is3D || cumY >= effLim - 1e-6)) : null;

    var directions = {};
    if (raw.directions && typeof raw.directions === "object") {
      Object.keys(raw.directions).forEach(function (dk) {
        var d = raw.directions[dk];
        if (!d) { return; }
        directions[dk] = {
          key: dk,
          label: d.label || ("反应谱 " + dk),
          method: d.method || raw.method || cfg.spectrumMethod || "CQC",
          angleDeg: isFinite(d.angleDeg) ? Number(d.angleDeg) : ((dk.indexOf("y") >= 0 || dk.indexOf("Y") >= 0) ? 90 : 0),
          eccSign: d.eccSign || 0,
          isVertical: !!d.isVertical || dk === "Ez",
          baseShear: isFinite(d.baseShear) ? Number(d.baseShear) : 0,
          baseShearCQC: isFinite(d.baseShearCQC) ? Number(d.baseShearCQC) : null,
          baseShearSRSS: isFinite(d.baseShearSRSS) ? Number(d.baseShearSRSS) : null,
          overturnM: isFinite(d.overturnM) ? Number(d.overturnM) : 0,
          effMassRatio: isFinite(d.effMassRatio) ? Number(d.effMassRatio) : null,
          stories: Array.isArray(d.stories) ? d.stories.slice() : []
        };
      });
    }

    return {
      connected: modes.length > 0 || Object.keys(directions).length > 0,
      source: raw.source || "response_spectrum",
      method: raw.method || cfg.spectrumMethod || "CQC",
      dispRatioMethod: raw.dispRatioMethod || cfg.dispRatioMethod || "prescribed",
      modes: modes,
      directions: directions,
      spectrumCurve: baseSpec,
      T1: T1, T1Mode: T1Mode, Tt: Tt, TtMode: TtMode, periodRatio: periodRatio,
      cumMassX: cumX, cumMassY: cumY, cumMassRz: cumRz,
      effMassLim: effLim, effMassOk: effMassOk, localModes: localModes
    };
  }

  /* ==================== 4. 辅助计算工具 ==================== */

  function fx(v, d) {
    return (v != null && isFinite(v)) ? Number(v).toFixed(d == null ? 2 : d) : "—";
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function nodeZ(n, hasZ) {
    if (!n) { return 0; }
    return hasZ ? (n.z || 0) : (isFinite(n.y) ? n.y : (n.z || 0));
  }
  function nodeY(n, hasZ) {
    if (!n) { return 0; }
    return hasZ ? (n.y || 0) : 0;
  }
  function sectionArea(sec) {
    if (!sec) { return 0.12; }
    if (sec.type === "rect") { return Math.max(0, (sec.b || 0.3) * (sec.h || 0.5)); }
    if (sec.type === "circle") { var d = sec.d || 0.4; return Math.PI * d * d / 4; }
    if (sec.type === "I") {
      var h = sec.h || 0.4, b = sec.b || 0.2, tw = sec.tw || 0.008, tf = sec.tf || 0.012;
      return Math.max(0, 2 * b * tf + Math.max(0, h - 2 * tf) * tw);
    }
    if (sec.type === "box") {
      var hb = sec.h || 0.3, bb = sec.b || 0.3, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      return Math.max(0, bb * hb - Math.max(0, bb - 2 * twb) * Math.max(0, hb - 2 * tfb));
    }
    if (sec.type === "pipe") {
      var dp = sec.d || 0.3, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      return Math.max(0, Math.PI * (dp * dp - di * di) / 4);
    }
    return 0.12;
  }
  function sectionI(sec) {
    if (!sec) { return 0.3 * Math.pow(0.5, 3) / 12; }
    if (sec.type === "rect") { return (sec.b || 0.3) * Math.pow(sec.h || 0.5, 3) / 12; }
    if (sec.type === "circle") { return Math.PI * Math.pow(sec.d || 0.4, 4) / 64; }
    if (sec.type === "I") {
      var h = sec.h || 0.4, b = sec.b || 0.2, tw = sec.tw || 0.008, tf = sec.tf || 0.012;
      var hw = Math.max(0, h - 2 * tf);
      return (b * Math.pow(h, 3) - (b - tw) * Math.pow(hw, 3)) / 12;
    }
    if (sec.type === "box") {
      var hb = sec.h || 0.3, bb = sec.b || 0.3, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      return (bb * Math.pow(hb, 3) - bi * Math.pow(hi, 3)) / 12;
    }
    if (sec.type === "pipe") {
      var dp = sec.d || 0.3, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      return Math.PI * (Math.pow(dp, 4) - Math.pow(di, 4)) / 64;
    }
    return 0.3 * Math.pow(0.5, 3) / 12;
  }
  function sectionIy(sec) {
    if (!sec) { return 0.5 * Math.pow(0.3, 3) / 12; }
    if (sec.type === "rect") { return (sec.h || 0.5) * Math.pow(sec.b || 0.3, 3) / 12; }
    if (sec.type === "circle") { return Math.PI * Math.pow(sec.d || 0.4, 4) / 64; }
    if (sec.type === "I") {
      var h = sec.h || 0.4, b = sec.b || 0.2, tw = sec.tw || 0.008, tf = sec.tf || 0.012;
      var hw = Math.max(0, h - 2 * tf);
      return (2 * tf * Math.pow(b, 3) + hw * Math.pow(tw, 3)) / 12;
    }
    if (sec.type === "box") {
      var hb = sec.h || 0.3, bb = sec.b || 0.3, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      return (hb * Math.pow(bb, 3) - hi * Math.pow(bi, 3)) / 12;
    }
    if (sec.type === "pipe") {
      var dp = sec.d || 0.3, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      return Math.PI * (Math.pow(dp, 4) - Math.pow(di, 4)) / 64;
    }
    return 0.5 * Math.pow(0.3, 3) / 12;
  }
  function sectionText(sec) {
    if (!sec) { return "—"; }
    if (sec.type === "rect") { return Math.round((sec.b || 0.3) * 1000) + "×" + Math.round((sec.h || 0.5) * 1000); }
    if (sec.type === "circle") { return "φ" + Math.round((sec.d || 0.4) * 1000); }
    if (sec.type === "box") { return "□" + Math.round((sec.h || 0.3) * 1000) + "×" + Math.round((sec.b || 0.3) * 1000) + "×" + Math.round((sec.tw || sec.t || 0.01) * 1000); }
    if (sec.type === "pipe") { return "Ø" + Math.round((sec.d || 0.3) * 1000) + "×" + Math.round((sec.t || 0.008) * 1000); }
    return "I" + Math.round((sec.h || 0.4) * 1000) + "×" + Math.round((sec.b || 0.2) * 1000);
  }
  function matUnitWeight(mat) {
    var lb = String((mat && mat.label) || "").toUpperCase();
    if (/(?:^|[^A-Z0-9])Q\d{3}|STEEL|钢/.test(lb)) { return 78.5; }
    return 25.0;
  }
  function matE_kPa(mat) {
    if (mat && isFinite(mat.E) && mat.E > 0) { return mat.E; }
    var lb = String((mat && mat.label) || "").toUpperCase();
    if (/(?:^|[^A-Z0-9])Q\d{3}|STEEL|钢/.test(lb)) { return 2.06e8; }
    return 3.0e7;
  }
  function isSteelLabel(lb) {
    var s = String(lb || "").toUpperCase();
    return /^Q\d/.test(s) || s.indexOf("STEEL") >= 0;
  }
  function areaGeom3D(a, nodesMap, hasZ) {
    if (!a || !a.nodes || a.nodes.length < 3) { return { area: 0, cx: 0, cy: 0, cz: 0 }; }
    var pts = [];
    for (var i = 0; i < a.nodes.length; i++) {
      var nd = nodesMap[a.nodes[i]];
      if (!nd) { return { area: 0, cx: 0, cy: 0, cz: 0 }; }
      pts.push([nd.x || 0, nodeY(nd, hasZ), nodeZ(nd, hasZ)]);
    }
    var area = 0, cx = 0, cy = 0, cz = 0;
    for (var k = 0; k < pts.length; k++) { cx += pts[k][0]; cy += pts[k][1]; cz += pts[k][2]; }
    cx /= pts.length; cy /= pts.length; cz /= pts.length;
    for (var j = 1; j < pts.length - 1; j++) {
      var u0 = pts[j][0] - pts[0][0], u1 = pts[j][1] - pts[0][1], u2 = pts[j][2] - pts[0][2];
      var v0 = pts[j + 1][0] - pts[0][0], v1 = pts[j + 1][1] - pts[0][1], v2 = pts[j + 1][2] - pts[0][2];
      var nx = u1 * v2 - u2 * v1, ny = u2 * v0 - u0 * v2, nz = u0 * v1 - u1 * v0;
      area += Math.hypot(nx, ny, nz) * 0.5;
    }
    return { area: area, cx: cx, cy: cy, cz: cz };
  }
  function formatComboFormula(cb, lcMod) {
    if (lcMod && typeof lcMod.comboFormula === "function") {
      try { return lcMod.comboFormula(cb); } catch (e) {}
    }
    if (!cb || !cb.factors) { return "—"; }
    var parts = [];
    Object.keys(cb.factors).forEach(function (k) {
      var f = cb.factors[k];
      if (!f || Math.abs(f) < 1e-9) { return; }
      var sgn = f < 0 ? " - " : (parts.length ? " + " : "");
      parts.push(sgn + Math.abs(f).toFixed(2).replace(/\.00$/, ".0") + k);
    });
    return parts.length ? parts.join("") : "—";
  }

  function memberFailBrief(r) {
    if (!r || r.ok) { return ""; }
    var tags = [];
    if (r.type === "steel") { return "η=" + Number(r.ratio || 0).toFixed(2); }
    if (r.kind === "col" || r.kind === "brace") {
      if (r.axialOk === false) { tags.push("轴压比"); }
      if (r.bendOk === false) { tags.push("PMM"); }
      if (r.shearOk === false) { tags.push("受剪"); }
      if (r.minRebarOk === false) { tags.push("配筋率"); }
      return (tags.length ? tags.slice(0, 2).join("/") : "超限");
    }
    if (r.bendCapOk === false) { tags.push("受弯"); }
    else if (r.over || r.bendOk === false) { tags.push("配筋率"); }
    if (r.shearOk === false) { tags.push("受剪"); }
    if (r.deflOk === false) { tags.push("挠度"); }
    if (r.crackOk === false) { tags.push("裂缝"); }
    return (tags.length ? tags.slice(0, 2).join("/") : "超限");
  }

  /* ==================== 5. 核心综合指标计算引擎（完整 10 章工程数据） ==================== */

  function evaluate(args) {
    var model = (args && args.model) || { nodes: [], members: [], areas: [] };
    var memMat = (args && args.memMat) || {};
    var memSec = (args && args.memSec) || {};
    var areaMat = (args && args.areaMat) || {};
    var areaSec = (args && args.areaSec) || {};
    var ana = (args && args.ana) || null;
    var caseAnas = (args && args.caseAnas) || {};
    var loadCaseStore = (args && args.loadCaseStore) || {};
    var combos = (args && args.combos) || [];
    var designRes = (args && (args.designRes || args.design)) || null;
    var cfg = defaultConfig(args && args.overallCfg);
    var sys = STRUCT_SYSTEMS[cfg.structSys] || STRUCT_SYSTEMS.frame;
    var safety = SAFETY_GRADES[cfg.safetyGrade] || SAFETY_GRADES["2"];
    var seiInfo = SEISMIC_INTENSITY[cfg.seismicIntensity] || SEISMIC_INTENSITY["7"];
    var dim = (args && args.dim) || "2d";
    var autoSelfWeight = !!(args && args.autoSelfWeight);
    var lcMod = global.FrameLoadCases || (typeof require === "function" ? (function () { try { return require("./load_cases.js"); } catch (e) { return null; } })() : null);

    var nodes = model.nodes || [];
    var members = model.members || [];
    var areas = model.areas || [];
    var nodesMap = {};
    var hasZ = nodes.some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    nodes.forEach(function (n) {
      nodesMap[n.id] = n;
      var x = n.x || 0, y = nodeY(n, hasZ), z = nodeZ(n, hasZ);
      if (x < minX) { minX = x; } if (x > maxX) { maxX = x; }
      if (y < minY) { minY = y; } if (y > maxY) { maxY = y; }
      if (z < minZ) { minZ = z; } if (z > maxZ) { maxZ = z; }
    });
    if (!nodes.length) { minX = maxX = minY = maxY = minZ = maxZ = 0; }
    var H = Math.max(0, maxZ - minZ);
    var Bx = Math.max(0, maxX - minX);
    var By = Math.max(0, maxY - minY);
    var is3D = (dim === "3d") || By > 1e-6;

    // 反应谱/模态扩展数据获取（优先传入参数，其次注册的 provider）
    var rawModal = (args && args.modalSpectrum) || (_spectrumProvider ? (function () {
      try { return _spectrumProvider({ model: model, memMat: memMat, memSec: memSec, cfg: cfg, dim: dim }); } catch (e) { return null; }
    })() : null);
    var modal = normalizeModalSpectrum(rawModal, cfg, is3D);

    // 5.1 楼层划分（优先采用 YJK model.storyMeta 精确自然层定义，缺省时退回 Z 标高 0.05m 聚类）
    var storyMeta = (model && model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length) ? model.storyMeta : null;
    var levels = [];
    if (storyMeta) {
      var baseZ0 = storyMeta.stories[0].baseElev;
      var baseIds = [];
      nodes.forEach(function (n) {
        if (Math.abs(nodeZ(n, hasZ) - baseZ0) <= 0.05) { baseIds.push(n.id); }
      });
      levels.push({ z: baseZ0, nodeIds: baseIds, name: "基底" });
      storyMeta.stories.forEach(function (st) {
        var nids = (st.nodeIds && st.nodeIds.length) ? st.nodeIds.slice() : nodes.filter(function (n) {
          return Math.abs(nodeZ(n, hasZ) - st.topElev) <= 0.05;
        }).map(function (n) { return n.id; });
        levels.push({ z: st.topElev, nodeIds: nids, name: st.name, storyMeta: st });
      });
    } else {
      var zRaw = nodes.map(function (n) { return { id: n.id, z: nodeZ(n, hasZ) }; })
        .sort(function (a, b) { return a.z - b.z; });
      zRaw.forEach(function (item) {
        if (!levels.length || Math.abs(item.z - levels[levels.length - 1].z) > 0.05) {
          levels.push({ z: item.z, nodeIds: [item.id] });
        } else {
          levels[levels.length - 1].nodeIds.push(item.id);
        }
      });
    }
    var nStories = Math.max(0, levels.length - 1);

    function nearestLevelIdx(z) {
      if (!levels.length) { return 0; }
      var bi = 0, bd = Infinity;
      for (var i = 0; i < levels.length; i++) {
        var d = Math.abs(z - levels[i].z);
        if (d < bd) { bd = d; bi = i; }
      }
      return bi;
    }
    function memberStoryIdx(m) {
      if (storyMeta && storyMeta.memberStoryMap && storyMeta.memberStoryMap[m.id]) {
        var smi = storyMeta.memberStoryMap[m.id];
        if (smi.isSpace) { return 0; }
        if (smi.storyNo >= 1 && smi.storyNo <= nStories) { return smi.storyNo; }
      }
      var A = nodesMap[m.a], B = nodesMap[m.b];
      if (!A || !B || nStories <= 0) { return 0; }
      var lA = nearestLevelIdx(nodeZ(A, hasZ)), lB = nearestLevelIdx(nodeZ(B, hasZ));
      return Math.max(1, Math.min(nStories, Math.max(lA, lB)));
    }
    function isSpaceMember(m) {
      return !!(storyMeta && storyMeta.memberStoryMap && storyMeta.memberStoryMap[m.id] && storyMeta.memberStoryMap[m.id].isSpace);
    }

    // 5.2 楼层质量、重力荷载代表值与质心坐标 (Xm, Ym)
    var storyD = levels.map(function () { return 0; });
    var storyL = levels.map(function () { return 0; });
    var storyDX = levels.map(function () { return 0; });
    var storyDY = levels.map(function () { return 0; });
    var storyLX = levels.map(function () { return 0; });
    var storyLY = levels.map(function () { return 0; });
    var selfWeightTot = 0;

    function addMassPt(arrW, arrX, arrY, lvIdx, w, x, y) {
      if (w <= 0) { return; }
      arrW[lvIdx] += w;
      arrX[lvIdx] += w * x;
      arrY[lvIdx] += w * y;
    }

    members.forEach(function (m) {
      var A = nodesMap[m.a], B = nodesMap[m.b];
      if (!A || !B) { return; }
      var xA = A.x || 0, yA = nodeY(A, hasZ), zA = nodeZ(A, hasZ);
      var xB = B.x || 0, yB = nodeY(B, hasZ), zB = nodeZ(B, hasZ);
      var L = m.L || Math.hypot(xB - xA, yB - yA, zB - zA);
      var w = sectionArea(memSec[m.id]) * matUnitWeight(memMat[m.id]) * L;
      selfWeightTot += w;
      var iA = nearestLevelIdx(zA), iB = nearestLevelIdx(zB);
      addMassPt(storyD, storyDX, storyDY, iA, w * 0.5, (xA + xB) * 0.5, (yA + yB) * 0.5);
      addMassPt(storyD, storyDX, storyDY, iB, w * 0.5, (xA + xB) * 0.5, (yA + yB) * 0.5);
    });
    areas.forEach(function (a) {
      var ag = areaGeom3D(a, nodesMap, hasZ);
      var secA = areaSec[a.id] || { t: 0.2 };
      var w = ag.area * (secA.t || 0.2) * matUnitWeight(areaMat[a.id]);
      selfWeightTot += w;
      addMassPt(storyD, storyDX, storyDY, nearestLevelIdx(ag.cz), w, ag.cx, ag.cy);
    });

    function addVerticalCase(caseId, arrW, arrX, arrY) {
      var b = loadCaseStore[caseId];
      if (!b) { return; }
      Object.keys(b.nodeLoads || {}).forEach(function (nid) {
        var nl = b.nodeLoads[nid], nd = nodesMap[+nid];
        if (!nl || !nd) { return; }
        var fz = (nl.fz != null ? nl.fz : nl.fy) || 0;
        if (Math.abs(fz) > 1e-12) {
          addMassPt(arrW, arrX, arrY, nearestLevelIdx(nodeZ(nd, hasZ)), Math.abs(fz), nd.x || 0, nodeY(nd, hasZ));
        }
      });
      Object.keys(b.memLoads || {}).forEach(function (mid) {
        var arr = b.memLoads[mid], m = null;
        for (var j = 0; j < members.length; j++) { if (String(members[j].id) === String(mid)) { m = members[j]; break; } }
        if (!m || !Array.isArray(arr)) { return; }
        var A = nodesMap[m.a], B = nodesMap[m.b];
        if (!A || !B) { return; }
        var xA = A.x || 0, yA = nodeY(A, hasZ), zA = nodeZ(A, hasZ);
        var xB = B.x || 0, yB = nodeY(B, hasZ), zB = nodeZ(B, hasZ);
        var L = m.L || Math.hypot(xB - xA, yB - yA, zB - zA);
        var dZ = Math.abs(zB - zA);
        var cosSlope = L > 1e-9 ? Math.sqrt(Math.max(0, 1 - (dZ / L) * (dZ / L))) : 1;
        var sumW = 0;
        arr.forEach(function (ld) {
          if (!ld) { return; }
          if (ld.type === "udl") { sumW += Math.abs(ld.q || 0) * L * cosSlope; }
          else if (ld.type === "point") { sumW += Math.abs(ld.P || 0) * cosSlope; }
          else if (ld.type === "trap") {
            var span = Math.max(0, (ld.d == null ? L : ld.d) - (ld.c || 0));
            sumW += Math.abs(((ld.q1 || 0) + (ld.q2 || 0)) * 0.5) * span * cosSlope;
          }
        });
        if (sumW > 0) {
          var iA = nearestLevelIdx(zA), iB = nearestLevelIdx(zB);
          addMassPt(arrW, arrX, arrY, iA, sumW * 0.5, (xA + xB) * 0.5, (yA + yB) * 0.5);
          addMassPt(arrW, arrX, arrY, iB, sumW * 0.5, (xA + xB) * 0.5, (yA + yB) * 0.5);
        }
      });
      Object.keys(b.areaLoads || {}).forEach(function (aid) {
        var al = b.areaLoads[aid], a = null;
        for (var j = 0; j < areas.length; j++) { if (String(areas[j].id) === String(aid)) { a = areas[j]; break; } }
        if (!a || !al) { return; }
        var qz = (al.qz != null ? al.qz : al.qy) || 0;
        if (Math.abs(qz) > 1e-12) {
          var ag = areaGeom3D(a, nodesMap, hasZ);
          addMassPt(arrW, arrX, arrY, nearestLevelIdx(ag.cz), Math.abs(qz) * ag.area, ag.cx, ag.cy);
        }
      });
    }
    addVerticalCase("D", storyD, storyDX, storyDY);
    addVerticalCase("L", storyL, storyLX, storyLY);

    var dCoef = cfg.gravityDeadCoef || 1.0;
    var qCoef = cfg.liveCombPsiQ != null ? cfg.liveCombPsiQ : 0.5;
    var storyG = levels.map(function (_, i) { return storyD[i] * dCoef + storyL[i] * qCoef; });
    var storyXm = levels.map(function (_, i) {
      var g = storyG[i];
      return g > 1e-9 ? ((storyDX[i] * dCoef + storyLX[i] * qCoef) / g) : ((minX + maxX) * 0.5);
    });
    var storyYm = levels.map(function (_, i) {
      var g = storyG[i];
      return g > 1e-9 ? ((storyDY[i] * dCoef + storyLY[i] * qCoef) / g) : ((minY + maxY) * 0.5);
    });
    var totalD = 0, totalL = 0, totalG = 0;
    for (var gi = 1; gi <= nStories; gi++) { totalD += storyD[gi]; totalL += storyL[gi]; totalG += storyG[gi]; }
    if (totalG < 1e-6) { totalG = selfWeightTot; }

    var floorAreaOne = is3D ? Math.max(1e-3, Bx * By) : Math.max(1e-3, Bx * 6.0);
    var equivTotalArea = nStories > 0 ? (floorAreaOne * nStories) : Math.max(1, floorAreaOne);

    // 5.3 水平外力、层剪力与逐层倾覆力矩
    function lateralForcesOfCase(caseId) {
      var fxArr = levels.map(function () { return 0; });
      var fyArr = levels.map(function () { return 0; });
      var b = loadCaseStore[caseId];
      if (!b) { return { fx: fxArr, fy: fyArr, hasAny: false }; }
      var hasAny = false;
      Object.keys(b.nodeLoads || {}).forEach(function (nid) {
        var nl = b.nodeLoads[nid], nd = nodesMap[+nid];
        if (!nl || !nd) { return; }
        var li = nearestLevelIdx(nodeZ(nd, hasZ));
        if (Math.abs(nl.fx || 0) > 1e-12) { fxArr[li] += nl.fx; hasAny = true; }
        if (is3D && Math.abs(nl.fy || 0) > 1e-12) { fyArr[li] += nl.fy; hasAny = true; }
      });
      Object.keys(b.memLoads || {}).forEach(function (mid) {
        var arr = b.memLoads[mid], m = null;
        for (var j = 0; j < members.length; j++) { if (String(members[j].id) === String(mid)) { m = members[j]; break; } }
        if (!m || !Array.isArray(arr)) { return; }
        var A = nodesMap[m.a], B = nodesMap[m.b];
        if (!A || !B) { return; }
        var dx = (B.x || 0) - (A.x || 0), dy = nodeY(B, hasZ) - nodeY(A, hasZ), dz = nodeZ(B, hasZ) - nodeZ(A, hasZ);
        var L = m.L || Math.hypot(dx, dy, dz);
        if (L < 1e-9 || Math.abs(dz) / L < 0.3) { return; }
        var sinSlope = Math.abs(dz) / L, sumH = 0;
        arr.forEach(function (ld) {
          if (!ld) { return; }
          if (ld.type === "udl") { sumH += (ld.q || 0) * L * sinSlope; }
          else if (ld.type === "point") { sumH += (ld.P || 0) * sinSlope; }
          else if (ld.type === "trap") {
            var span = Math.max(0, (ld.d == null ? L : ld.d) - (ld.c || 0));
            sumH += (((ld.q1 || 0) + (ld.q2 || 0)) * 0.5) * span * sinSlope;
          }
        });
        if (Math.abs(sumH) > 1e-12) {
          var iA = nearestLevelIdx(nodeZ(A, hasZ)), iB = nearestLevelIdx(nodeZ(B, hasZ));
          fxArr[iA] += sumH * 0.5; fxArr[iB] += sumH * 0.5; hasAny = true;
        }
      });
      Object.keys(b.areaLoads || {}).forEach(function (aid) {
        var al = b.areaLoads[aid], a = null;
        for (var j = 0; j < areas.length; j++) { if (String(areas[j].id) === String(aid)) { a = areas[j]; break; } }
        if (!a || !al) { return; }
        var ag = areaGeom3D(a, nodesMap, hasZ), li = nearestLevelIdx(ag.cz);
        if (Math.abs(al.qx || 0) > 1e-12) { fxArr[li] += al.qx * ag.area; hasAny = true; }
        if (is3D && Math.abs(al.qy || 0) > 1e-12) { fyArr[li] += al.qy * ag.area; hasAny = true; }
      });
      return { fx: fxArr, fy: fyArr, hasAny: hasAny };
    }
    function cumShear(arr) {
      var V = arr.map(function () { return 0; }), s = 0;
      for (var i = arr.length - 1; i >= 1; i--) { s += arr[i]; V[i] = Math.abs(s); }
      return V;
    }
    function cumOverturn(shearArr) {
      var M = shearArr.map(function () { return 0; }), s = 0;
      for (var i = shearArr.length - 1; i >= 1; i--) {
        var dh = Math.max(0, levels[i].z - levels[i - 1].z);
        s += (shearArr[i] || 0) * dh;
        M[i] = s;
      }
      return M;
    }

    var latD = lateralForcesOfCase("D");
    var latWx = lateralForcesOfCase("Wx"), latWy = lateralForcesOfCase("Wy");
    var latEx = lateralForcesOfCase("Ex"), latEy = lateralForcesOfCase("Ey");
    var hasQuakeX = latEx.hasAny && !!caseAnas.Ex;
    var hasQuakeY = is3D && latEy.hasAny && !!caseAnas.Ey;
    var hasWindX = latWx.hasAny && !!caseAnas.Wx;
    var hasWindY = is3D && latWy.hasAny && !!caseAnas.Wy;
    var hasAnyLateral = hasQuakeX || hasQuakeY || hasWindX || hasWindY || latD.hasAny || Object.keys(modal.directions).length > 0;

    var refLatCaseId = hasQuakeX ? "Ex" : (hasWindX ? "Wx" : (latD.hasAny ? "D" : (hasQuakeY ? "Ey" : (hasWindY ? "Wy" : null))));
    var refLatAxis = (refLatCaseId === "Ey" || refLatCaseId === "Wy") ? "y" : "x";
    var refLatAna = refLatCaseId ? (caseAnas[refLatCaseId] || ana) : ana;
    var refLatVec = refLatCaseId === "Ex" ? latEx.fx
      : refLatCaseId === "Wx" ? latWx.fx
      : refLatCaseId === "Ey" ? latEy.fy
      : refLatCaseId === "Wy" ? latWy.fy
      : latD.fx;
    var refStoryShear = cumShear(refLatVec);
    var windShearX = hasWindX ? cumShear(latWx.fx) : null;
    var windShearY = hasWindY ? cumShear(latWy.fy) : null;
    var quakeShearX = hasQuakeX ? cumShear(latEx.fx) : null;
    var quakeShearY = hasQuakeY ? cumShear(latEy.fy) : null;

    var windMoX = windShearX ? cumOverturn(windShearX) : null;
    var windMoY = windShearY ? cumOverturn(windShearY) : null;
    var quakeMoX = quakeShearX ? cumOverturn(quakeShearX) : null;
    var quakeMoY = quakeShearY ? cumOverturn(quakeShearY) : null;

    // 若已接入反应谱方向层剪力，合并进地震层剪力基准
    var specStoryShear = levels.map(function () { return 0; });
    var specStoryMo = levels.map(function () { return 0; });
    Object.keys(modal.directions).forEach(function (dk) {
      var d = modal.directions[dk];
      if (!d || d.isVertical) { return; }
      (d.stories || []).forEach(function (sr) {
        var si = sr.story;
        if (si >= 1 && si <= nStories) {
          if (Math.abs(sr.shear || 0) > specStoryShear[si]) { specStoryShear[si] = Math.abs(sr.shear || 0); }
          if (Math.abs(sr.overturnM || 0) > specStoryMo[si]) { specStoryMo[si] = Math.abs(sr.overturnM || 0); }
        }
      });
    });

    // 5.4 逐工况位移、控制节点号与扭转位移比/层间位移比计算
    // 预索引各层跨层竖向构件，避免在每工况×每楼层中 O(nStories*nMembers) 重复扫描
    var storyInterMems = new Array(nStories + 1);
    for (var smi = 1; smi <= nStories; smi++) { storyInterMems[smi] = []; }
    for (var mi = 0; mi < members.length; mi++) {
      var mm = members[mi];
      var nAm = nodesMap[mm.a], nBm = nodesMap[mm.b];
      if (!nAm || !nBm) { continue; }
      var zAm = nodeZ(nAm, hasZ), zBm = nodeZ(nBm, hasZ);
      var lAm = nearestLevelIdx(zAm), lBm = nearestLevelIdx(zBm);
      var dxyM = Math.hypot((nBm.x || 0) - (nAm.x || 0), nodeY(nBm, hasZ) - nodeY(nAm, hasZ));
      var dzM = Math.abs(zBm - zAm);
      var isBraceM = (mm.type === "brace") || (dzM > 1e-6 && dxyM > 0.25 * dzM);
      if (lAm >= 1 && lAm <= nStories && lBm === lAm - 1) {
        storyInterMems[lAm].push({ a: mm.a, b: mm.b, topId: mm.a, botId: mm.b, isBrace: isBraceM });
      } else if (lBm >= 1 && lBm <= nStories && lAm === lBm - 1) {
        storyInterMems[lBm].push({ a: mm.a, b: mm.b, topId: mm.b, botId: mm.a, isBrace: isBraceM });
      }
    }
    function evalDispForAna(oneAna, name, axis, caseKey) {
      if (!oneAna || !oneAna.u || !oneAna.idx || !levels.length) { return null; }
      var st = (oneAna.all && oneAna.all.length && oneAna.u.length >= oneAna.all.length * 6 - 1e-9) ? 6 : 3;
      var comp = (axis === "y" && st === 6) ? 1 : 0;
      var lvlStats = levels.map(function (lv) {
        var vals = [], nids = [];
        lv.nodeIds.forEach(function (nid) {
          var gi = oneAna.idx[nid];
          if (gi !== undefined) { vals.push(oneAna.u[st * gi + comp] || 0); nids.push(nid); }
        });
        if (!vals.length) { return { avg: 0, maxAbs: 0, dispRatio: 1.0, signedAvg: 0, maxNodeId: null }; }
        var sum = 0, absSum = 0, maxA = -1, maxNid = nids[0];
        for (var k = 0; k < vals.length; k++) {
          var v = vals[k], av = Math.abs(v);
          sum += v; absSum += av;
          if (av > maxA) { maxA = av; maxNid = nids[k]; }
        }
        var avg = sum / vals.length, absAvg = absSum / vals.length;
        var ratio = (is3D && vals.length >= 2 && absAvg > 1e-5) ? (maxA / absAvg) : 1.0;
        return { avg: absAvg, signedAvg: avg, maxAbs: Math.max(0, maxA), dispRatio: ratio, maxNodeId: maxNid };
      });
      var stArr = [];
      for (var i = 1; i <= nStories; i++) {
        var dh = Math.max(1e-6, levels[i].z - levels[i - 1].z);
        var lvlAvgDrift = Math.abs(lvlStats[i].signedAvg - lvlStats[i - 1].signedAvg);
        var maxDrift = 0;
        var driftAbsSum = 0, driftCnt = 0;
        var driftNid = lvlStats[i].maxNodeId;
        var interAll = storyInterMems[i] || [];
        var hasVertCol = false;
        for (var vc = 0; vc < interAll.length; vc++) { if (!interAll[vc].isBrace) { hasVertCol = true; break; } }
        if (levels[i].nodeIds.length >= 1 && interAll.length) {
          for (var im = 0; im < interAll.length; im++) {
            var it = interAll[im];
            if (hasVertCol && it.isBrace) { continue; }
            var gTop = oneAna.idx[it.topId], gBot = oneAna.idx[it.botId];
            if (gTop !== undefined && gBot !== undefined) {
              var du = Math.abs((oneAna.u[st * gTop + comp] || 0) - (oneAna.u[st * gBot + comp] || 0));
              driftAbsSum += du;
              driftCnt++;
              if (du > maxDrift + 1e-12) {
                maxDrift = du;
                driftNid = it.topId;
              }
            }
          }
        }
        // 以本层实际竖向构件层间位移均值作为 avgDrift（与 response_spectrum.js 一致，避免收进层节点数不一致或正负抵消导致比值发散）
        var avgDrift = driftCnt > 0 ? (driftAbsSum / driftCnt) : lvlAvgDrift;
        if (driftCnt === 0) { maxDrift = lvlAvgDrift; }
        var driftRatio = (is3D && (driftCnt >= 2 || (driftCnt === 0 && levels[i].nodeIds.length >= 2)) && avgDrift > 1e-5)
          ? (maxDrift / avgDrift) : lvlStats[i].dispRatio;
        var th = maxDrift / dh;
        stArr.push({
          story: i, h: dh, z0: levels[i - 1].z, z1: levels[i].z,
          dispMm: lvlStats[i].maxAbs * 1000, avgDispMm: lvlStats[i].avg * 1000,
          dispNodeId: lvlStats[i].maxNodeId,
          driftMm: maxDrift * 1000, avgDriftMm: avgDrift * 1000,
          driftNodeId: driftNid,
          theta: th, thetaDen: th > 1e-9 ? Math.round(1 / th) : 0,
          dispRatioOnly: lvlStats[i].dispRatio,
          driftRatioOnly: driftRatio,
          dispRatio: Math.max(lvlStats[i].dispRatio, driftRatio),
          caseName: name, axis: axis
        });
      }
      var maxTh = 0, maxThSt = 0, maxDR = 1.0, maxDRSt = 0;
      stArr.forEach(function (sr) {
        if (sr.theta > maxTh) { maxTh = sr.theta; maxThSt = sr.story; }
        if (sr.dispRatio > maxDR && sr.dispMm > 0.05 && sr.avgDispMm > 0.01) { maxDR = sr.dispRatio; maxDRSt = sr.story; }
      });
      return {
        key: caseKey || name, name: name, axis: axis,
        levels: lvlStats, stories: stArr,
        topDispMm: lvlStats.length ? lvlStats[lvlStats.length - 1].maxAbs * 1000 : 0,
        maxTheta: maxTh, maxThetaStory: maxThSt, maxDispRatio: maxDR, maxDispRatioStory: maxDRSt
      };
    }

    function isYLatCaseId(cid) {
      return cid === "Wy" || cid === "Ey" || cid === "Ey+" || cid === "Ey-";
    }
    function isPureLatCaseId(cid) {
      return cid === "Wx" || cid === "Wy" || cid === "Ex" || cid === "Ey" ||
             cid === "Ex+" || cid === "Ex-" || cid === "Ey+" || cid === "Ey-";
    }
    var usePrescribedDR = (cfg.dispRatioMethod || "prescribed") !== "cqc";
    var drMethodName = usePrescribedDR ? "规定水平力法·楼层剪力差" : "CQC/SRSS直接位移法";
    var dispCandidates = [];
    var dispByCase = [];
    ["Wx", "Wy", "Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-", "D", "L"].forEach(function (cid) {
      if (!caseAnas[cid]) { return; }
      var isSeisCase = (cid === "Ex" || cid === "Ey" || cid === "Ex+" || cid === "Ex-" || cid === "Ey+" || cid === "Ey-");
      var hasSpecDir = isSeisCase && !!(modal.directions && modal.directions[cid] && modal.directions[cid].stories && modal.directions[cid].stories.length);
      if (hasSpecDir) {
        return; // 反应谱方向已包含精确地震位移及规定水平力/CQC位移比，避免与注入工况重复且口径不一
      }
      var ax = isYLatCaseId(cid) ? "y" : "x";
      var lbl = (CASE_LABELS[cid] || cid) + (is3D ? (" (" + ax.toUpperCase() + "向)") : "");
      var isLat = isPureLatCaseId(cid) || (cid === "D" && latD.hasAny);
      dispCandidates.push({
        ana: caseAnas[cid], name: cid, label: lbl, axis: ax,
        isPrimaryCase: true, isLateral: isLat, forDispRatio: isPureLatCaseId(cid)
      });
      if (is3D && (cid === "D" || cid === "L")) {
        dispCandidates.push({
          ana: caseAnas[cid], name: cid + "(Y)", label: (CASE_LABELS[cid] || cid) + " (Y向)", axis: "y",
          isPrimaryCase: false, isLateral: (cid === "D" && latD.hasAny), forDispRatio: false
        });
      }
    });

    var evalCache = [];
    var comboDispEvals = [];
    var bestComboEv = null;
    dispCandidates.forEach(function (cand) {
      var ev = evalDispForAna(cand.ana, cand.name, cand.axis, cand.name);
      if (!ev) { return; }
      ev.label = cand.label || cand.name;
      ev.isPrimaryCase = !!cand.isPrimaryCase;
      ev.isCombo = false;
      ev.isLateral = !!cand.isLateral;
      ev.forDispRatio = !!cand.forDispRatio;
      evalCache.push(ev);
      if (cand.isPrimaryCase) { dispByCase.push(ev); }
    });

    // 组合工况逐个轻量叠加节点位移并即时求值，仅驻留统计摘要，杜绝同时滞留 30+ 份完整 combineAnas 爆内存
    // 按 GB 50011 §5.5.1 / JGJ 3 §3.7.3：弹性层间位移角与侧移验算采用荷载标准值/标准组合（SLS-k），不计入含分项系数的承载力基本组合（ULS）
    if (lcMod && combos && combos.length && Object.keys(caseAnas).length) {
      var combineDispFn = lcMod.combineDisplacements || lcMod.combineAnas;
      var comboUBuf = (ana && ana.u) ? new Float64Array(ana.u.length) : null;
      for (var cbi = 0; cbi < combos.length; cbi++) {
        var cb = combos[cbi];
        if (!cb || cb.enabled === false || cb.category !== "SLS-k") { continue; }
        var cAna = combineDispFn(caseAnas, cb.factors, ana, comboUBuf);
        if (!cAna) { continue; }
        var cf = cb.factors || {};
        var hasLatX = Math.abs(cf.Wx || 0) > 0 || Math.abs(cf.Ex || 0) > 0 ||
                      Math.abs(cf["Ex+"] || 0) > 0 || Math.abs(cf["Ex-"] || 0) > 0;
        var hasLatY = Math.abs(cf.Wy || 0) > 0 || Math.abs(cf.Ey || 0) > 0 ||
                      Math.abs(cf["Ey+"] || 0) > 0 || Math.abs(cf["Ey-"] || 0) > 0;
        var hasGrav = Math.abs(cf.D || 0) > 0 || Math.abs(cf.L || 0) > 0 ||
                      Math.abs(cf.L_A || 0) > 0 || Math.abs(cf.L_B || 0) > 0;
        var axesToEval = (hasLatX && hasLatY) ? ["x", "y"] : (hasLatY ? ["y"] : ["x"]);
        var cName = cb.name || cb.id;
        for (var ai = 0; ai < axesToEval.length; ai++) {
          var axC = axesToEval[ai];
          var evName = axesToEval.length > 1 ? (cName + " (" + axC.toUpperCase() + "向)") : cName;
          var evC = evalDispForAna(cAna, evName, axC, evName);
          if (!evC) { continue; }
          evC.label = "组合 " + evName;
          evC.isPrimaryCase = false;
          evC.isCombo = true;
          evC.isLateral = (hasLatX || hasLatY);
          // 扭转位移比仅在纯水平荷载下计算，避免竖向重力荷载叠加扭曲比值
          evC.forDispRatio = (hasLatX || hasLatY) && !hasGrav;
          evalCache.push(evC);
          comboDispEvals.push(evC);
          if (!bestComboEv || evC.maxTheta > bestComboEv.maxTheta) { bestComboEv = evC; }
        }
      }
      comboUBuf = null;
    }

    if (!evalCache.length && ana) {
      var fallbackCands = [{ ana: ana, name: "当前工况", label: "当前分析工况 (X向)", axis: "x", isPrimaryCase: true }];
      if (is3D) { fallbackCands.push({ ana: ana, name: "当前工况(Y)", label: "当前分析工况 (Y向)", axis: "y", isPrimaryCase: true }); }
      fallbackCands.forEach(function (cand) {
        var ev = evalDispForAna(cand.ana, cand.name, cand.axis, cand.name);
        if (!ev) { return; }
        ev.label = cand.label || cand.name;
        ev.isPrimaryCase = true;
        ev.isCombo = false;
        ev.isLateral = true;
        ev.forDispRatio = true;
        evalCache.push(ev);
        dispByCase.push(ev);
      });
    }
    if (bestComboEv && bestComboEv.maxTheta > 1e-9) {
      bestComboEv.label = "最不利标准组合：" + bestComboEv.name;
      dispByCase.push(bestComboEv);
    }

    // 若已接入反应谱方向位移结果，一并加入 dispByCase 并在包络统计中参与对比（跳过竖向地震 Ez）
    Object.keys(modal.directions).forEach(function (dk) {
      var d = modal.directions[dk];
      if (!d || d.isVertical || !d.stories || !d.stories.length) { return; }
      var stMapped = [];
      var maxTh = 0, maxThSt = 0, maxDR = 1.0, maxDRSt = 0, topD = 0;
      for (var si = 1; si <= nStories; si++) {
        var found = d.stories.filter(function (x) { return x.story === si; })[0];
        var dh = Math.max(1e-6, levels[si].z - levels[si - 1].z);
        var dMm = found ? Number(found.maxDispMm || 0) : 0;
        var aMm = found ? Number(found.avgDispMm != null ? found.avgDispMm : dMm) : 0;
        var drMm = found ? Number(found.driftMm || 0) : 0;
        var adrMm = found ? Number(found.avgDriftMm != null ? found.avgDriftMm : drMm) : 0;
        var th = (found && isFinite(found.theta)) ? Number(found.theta) : (drMm / 1000 / dh);
        var dRat, drRat;
        if (usePrescribedDR && found && isFinite(found.dispRatioPrescribed)) {
          dRat = Number(found.dispRatioPrescribed);
          drRat = isFinite(found.driftRatioPrescribed) ? Number(found.driftRatioPrescribed) : dRat;
        } else if (!usePrescribedDR && found && isFinite(found.dispRatioCQC)) {
          dRat = Number(found.dispRatioCQC);
          drRat = isFinite(found.driftRatioCQC) ? Number(found.driftRatioCQC) : dRat;
        } else {
          dRat = (found && isFinite(found.dispRatio)) ? Number(found.dispRatio) : (aMm > 1e-2 ? dMm / aMm : 1.0);
          drRat = (found && isFinite(found.driftRatio)) ? Number(found.driftRatio) : (adrMm > 1e-2 ? drMm / adrMm : dRat);
        }
        var mRat = Math.max(dRat, drRat);
        if (th > maxTh) { maxTh = th; maxThSt = si; }
        if (mRat > maxDR && dMm > 0.05 && aMm > 0.01) { maxDR = mRat; maxDRSt = si; }
        if (si === nStories) { topD = dMm; }
        stMapped.push({
          story: si, h: dh, z0: levels[si - 1].z, z1: levels[si].z,
          dispMm: dMm, avgDispMm: aMm, dispNodeId: found && found.dispNodeId != null ? found.dispNodeId : null,
          driftMm: drMm, avgDriftMm: adrMm, driftNodeId: found && found.driftNodeId != null ? found.driftNodeId : null,
          theta: th, thetaDen: th > 1e-9 ? Math.round(1 / th) : 0,
          dispRatioOnly: dRat, driftRatioOnly: drRat, dispRatio: mRat,
          caseName: d.label, axis: (Math.abs(d.angleDeg - 90) < 45) ? "y" : "x"
        });
      }
      var mTag = d.method || modal.method || "CQC";
      var specLabel = (d.label && (d.label.indexOf("CQC") >= 0 || d.label.indexOf("SRSS") >= 0))
        ? (d.label + " · 反应谱")
        : (d.label + "（" + mTag + "反应谱）");
      var specEv = {
        key: "SPEC_" + dk, name: d.label, label: specLabel,
        axis: (Math.abs(d.angleDeg - 90) < 45) ? "y" : "x", isSpectrum: true,
        isLateral: true, forDispRatio: true,
        dispRatioMethod: usePrescribedDR ? "prescribed" : "cqc",
        stories: stMapped, topDispMm: topD, maxTheta: maxTh, maxThetaStory: maxThSt,
        maxDispRatio: maxDR, maxDispRatioStory: maxDRSt
      };
      evalCache.push(specEv);
      dispByCase.push(specEv);
    });

    // 若全模型无独立水平风/震工况（例如用户仅在恒载 D 中施加了水平荷载），允许含水平力的 D 工况兜底参与扭转位移比
    if (!evalCache.some(function (ev) { return ev.forDispRatio; })) {
      evalCache.forEach(function (ev) {
        if (ev.isLateral && !ev.isCombo) { ev.forDispRatio = true; }
      });
    }

    // 5.5 逐层柱抗侧 D 值刚度(X/Y双向)、刚心 (Xr, Yr)、受剪承载力 Vu 与柱框架剪力分担 Vf (0.2V0)
    var storyColKx = levels.map(function () { return 0; });
    var storyColKy = levels.map(function () { return 0; });
    var storyRxNum = levels.map(function () { return 0; });
    var storyRyNum = levels.map(function () { return 0; });
    var storyVu = levels.map(function () { return 0; });
    var storyColShearV = levels.map(function () { return 0; });
    var colMembersByStory = levels.map(function () { return []; });

    members.forEach(function (m) {
      var nA = nodesMap[m.a], nB = nodesMap[m.b];
      if (!nA || !nB) { return; }
      var lA = nearestLevelIdx(nodeZ(nA, hasZ)), lB = nearestLevelIdx(nodeZ(nB, hasZ));
      if (lA === lB) { return; }
      var lo = Math.min(lA, lB), hi = Math.max(lA, lB);
      var dh = Math.max(0.5, levels[hi].z - levels[lo].z);
      var E = matE_kPa(memMat[m.id]);
      var sec = memSec[m.id];
      var kcx = 12 * E * sectionI(sec) / Math.pow(dh, 3);
      var kcy = 12 * E * sectionIy(sec) / Math.pow(dh, 3);
      var cx = ((nA.x || 0) + (nB.x || 0)) * 0.5;
      var cy = (nodeY(nA, hasZ) + nodeY(nB, hasZ)) * 0.5;

      var vuMem = 0;
      var rm = designRes && designRes.members ? designRes.members[m.id] : null;
      if (rm) {
        if (rm.type === "steel") {
          var fv = (rm.zones && rm.zones[0] && rm.zones[0].fv) || 125;
          var s2 = sec || rm.sec;
          var Av = (s2 && s2.type === "I") ? ((s2.h || 0.4) * (s2.tw || 0.008) * 1e6) : (s2 && s2.type === "box") ? (2 * (s2.h || 0.3) * (s2.tw || s2.t || 0.01) * 1e6) : (s2 && s2.type === "pipe") ? (sectionArea(s2) * 1e6 * 0.5) : (sectionArea(s2) * 1e6 * 0.6);
          vuMem = Av * fv / 1000;
        } else if (rm.zones && rm.zones.length) {
          var minVu = Infinity;
          rm.zones.forEach(function (z) {
            var vv = z.shear && isFinite(z.shear.Vu) ? z.shear.Vu : Infinity;
            if (vv < minVu) { minVu = vv; }
          });
          if (isFinite(minVu) && minVu > 0) { vuMem = minVu; }
        }
      }

      // 提取该柱在参考水平荷载工况下的实际剪力（用于 0.2V0 框架剪力分担统计）
      var memV = 0;
      if (refLatAna && refLatAna.byMember && refLatAna.byMember[m.id]) {
        var els = refLatAna.byMember[m.id];
        els.forEach(function (el) {
          (el.forces || []).forEach(function (p) {
            var vv = Math.abs(refLatAxis === "y" && p.Vz != null ? p.Vz : (p.S != null ? p.S : (p.Vy || 0)));
            if (vv > memV) { memV = vv; }
          });
        });
      }

      var spanSt = Math.max(1, hi - lo);
      for (var s = lo + 1; s <= hi; s++) {
        storyColKx[s] += kcx / spanSt;
        storyColKy[s] += kcy / spanSt;
        storyRxNum[s] += (kcy / spanSt) * cx;
        storyRyNum[s] += (kcx / spanSt) * cy;
        storyVu[s] += vuMem;
        storyColShearV[s] += memV;
        colMembersByStory[s].push(m.id);
      }
    });

    // 若有 X/Y 单独的侧向工况，分别计算双向实际剪切刚度 Kx / Ky
    var evalWx = caseAnas.Wx ? evalDispForAna(caseAnas.Wx, "Wx", "x") : null;
    var evalWy = caseAnas.Wy ? evalDispForAna(caseAnas.Wy, "Wy", "y") : null;
    var evalEx = caseAnas.Ex ? evalDispForAna(caseAnas.Ex, "Ex", "x") : null;
    var evalEy = caseAnas.Ey ? evalDispForAna(caseAnas.Ey, "Ey", "y") : null;
    var refDispEval = refLatAna ? evalDispForAna(refLatAna, refLatCaseId || "当前", refLatAxis) : null;

    // 5.6 构造逐层综合指标表
    var storyRows = [];
    var maxTheta = 0, maxThetaStory = 0, maxThetaCase = "—";
    var maxTopDispMm = 0, maxTopDispCase = "—";
    var maxDispRatio = 1.0, maxDispRatioStory = 0, maxDispRatioCase = "—";

    for (var sIdx = 1; sIdx <= nStories; sIdx++) {
      var bestTheta = 0, bestDriftMm = 0, bestCase = "—", bestDispMm = 0, bestAvgDispMm = 0;
      var bestDispNode = null, bestDriftNode = null;
      var bestDR = 1.0, bestDRCase = "—", hasDR = false;
      evalCache.forEach(function (ev) {
        if (!ev || !ev.stories[sIdx - 1]) { return; }
        var sr = ev.stories[sIdx - 1];
        if (sr.theta >= bestTheta) {
          bestTheta = sr.theta; bestDriftMm = sr.driftMm; bestCase = sr.caseName;
          bestDispMm = sr.dispMm; bestAvgDispMm = sr.avgDispMm;
          bestDispNode = sr.dispNodeId; bestDriftNode = sr.driftNodeId;
        }
        if (ev.forDispRatio && sr.dispMm > 0.05 && sr.avgDispMm > 0.01 && (!hasDR || sr.dispRatio > bestDR)) {
          hasDR = true; bestDR = sr.dispRatio; bestDRCase = sr.caseName;
        }
        if (sIdx === nStories && ev.topDispMm >= maxTopDispMm) {
          maxTopDispMm = ev.topDispMm; maxTopDispCase = ev.name;
        }
      });

      var dh = Math.max(1e-6, levels[sIdx].z - levels[sIdx - 1].z);
      var refDriftM = (refDispEval && refDispEval.stories[sIdx - 1]) ? (refDispEval.stories[sIdx - 1].avgDriftMm / 1000) : 0;
      var vRef = refStoryShear[sIdx] || 0;
      var useDVal = cfg.stiffRatioMethod === "d_val";
      var kLat = (!useDVal && vRef > 1e-6 && refDriftM > 1e-9) ? (vRef / refDriftM) : storyColKx[sIdx];
      var kSource = (!useDVal && vRef > 1e-6 && refDriftM > 1e-9) ? "V/Δu" : "D值法";

      // 双向层刚度 Kx / Ky
      var kxVal = storyColKx[sIdx], kyVal = storyColKy[sIdx];
      if (!useDVal) {
        if (quakeShearX && evalEx && evalEx.stories[sIdx - 1] && evalEx.stories[sIdx - 1].avgDriftMm > 1e-6 && quakeShearX[sIdx] > 1e-6) {
          kxVal = quakeShearX[sIdx] / (evalEx.stories[sIdx - 1].avgDriftMm / 1000);
        } else if (windShearX && evalWx && evalWx.stories[sIdx - 1] && evalWx.stories[sIdx - 1].avgDriftMm > 1e-6 && windShearX[sIdx] > 1e-6) {
          kxVal = windShearX[sIdx] / (evalWx.stories[sIdx - 1].avgDriftMm / 1000);
        }
        if (quakeShearY && evalEy && evalEy.stories[sIdx - 1] && evalEy.stories[sIdx - 1].avgDriftMm > 1e-6 && quakeShearY[sIdx] > 1e-6) {
          kyVal = quakeShearY[sIdx] / (evalEy.stories[sIdx - 1].avgDriftMm / 1000);
        } else if (windShearY && evalWy && evalWy.stories[sIdx - 1] && evalWy.stories[sIdx - 1].avgDriftMm > 1e-6 && windShearY[sIdx] > 1e-6) {
          kyVal = windShearY[sIdx] / (evalWy.stories[sIdx - 1].avgDriftMm / 1000);
        }
      }

      var cumG = 0;
      for (var j = sIdx; j <= nStories; j++) { cumG += storyG[j]; }
      var qV = Math.max(quakeShearX ? quakeShearX[sIdx] : 0, quakeShearY ? quakeShearY[sIdx] : 0, specStoryShear[sIdx] || 0);
      var wV = Math.max(windShearX ? windShearX[sIdx] : 0, windShearY ? windShearY[sIdx] : 0);
      var moQ = Math.max(quakeMoX ? quakeMoX[sIdx] : 0, quakeMoY ? quakeMoY[sIdx] : 0, specStoryMo[sIdx] || 0);
      var moW = Math.max(windMoX ? windMoX[sIdx] : 0, windMoY ? windMoY[sIdx] : 0);
      var shearWeightPct = (cumG > 1e-6 && qV > 0) ? (qV / cumG * 100) : 0;
      var swLimNow = cfg.shearWeightLim != null ? cfg.shearWeightLim : seiInfo.shearWeightLim;
      var swAdjFactor = (swLimNow > 0 && shearWeightPct > 1e-6 && shearWeightPct < swLimNow) ? (swLimNow / shearWeightPct) : 1.0;
      var frameSW = (storyG[sIdx] > 1e-6 && kLat > 0) ? (kLat * dh / storyG[sIdx]) : 0;

      // 质心、刚心与偏心率
      var xm = storyXm[sIdx], ym = storyYm[sIdx];
      var xr = storyColKy[sIdx] > 1e-9 ? (storyRxNum[sIdx] / storyColKy[sIdx]) : ((minX + maxX) * 0.5);
      var yr = storyColKx[sIdx] > 1e-9 ? (storyRyNum[sIdx] / storyColKx[sIdx]) : ((minY + maxY) * 0.5);
      var ex = xm - xr, ey = is3D ? (ym - yr) : 0;
      var exRatio = Bx > 1e-6 ? Math.abs(ex) / Bx : 0;
      var eyRatio = (is3D && By > 1e-6) ? Math.abs(ey) / By : 0;
      var unitMassKgM2 = floorAreaOne > 1e-6 ? (storyG[sIdx] * 1000 / 9.81 / floorAreaOne) : 0;

      storyRows.push({
        story: sIdx, z0: levels[sIdx - 1].z, z1: levels[sIdx].z, h: dh,
        Gd: storyD[sIdx], Gl: storyL[sIdx], G: storyG[sIdx], cumG: cumG,
        unitMassKgM2: unitMassKgM2,
        xm: xm, ym: ym, xr: xr, yr: yr, ex: ex, ey: ey, exRatio: exRatio, eyRatio: eyRatio,
        Vref: vRef, Vq: qV, Vw: wV, MoQ: moQ, MoW: moW, Vu: storyVu[sIdx],
        Vf: storyColShearV[sIdx], vfStoryShare: vRef > 1e-6 ? Math.min(100, storyColShearV[sIdx] / vRef * 100) : null,
        vfBaseShare: null,
        dispMm: bestDispMm, avgDispMm: bestAvgDispMm, dispNodeId: bestDispNode,
        driftMm: bestDriftMm, driftNodeId: bestDriftNode,
        theta: bestTheta, thetaDen: bestTheta > 1e-9 ? Math.round(1 / bestTheta) : 0, thetaCase: bestCase,
        dispRatio: bestDR, dispRatioCase: bestDRCase,
        K: kLat, Kx: kxVal, Ky: kyVal, kSource: kSource,
        stiffRatio: null, stiffRatioY: null, stiffRatio3: null,
        shearCapRatio: null, massRatio: null,
        shearWeightPct: shearWeightPct, swAdjFactor: swAdjFactor, frameSW: frameSW,
        isWeakStiff: false, isWeakCap: false, weakAmp: 1.0
      });

      if (bestTheta > maxTheta) { maxTheta = bestTheta; maxThetaStory = sIdx; maxThetaCase = bestCase; }
      if (hasDR && (maxDispRatioStory === 0 || bestDR > maxDispRatio)) {
        maxDispRatio = bestDR; maxDispRatioStory = sIdx; maxDispRatioCase = bestDRCase;
      }
    }

    var baseVref = storyRows.length ? Math.max(storyRows[0].Vref || 0, storyRows[0].Vq || 0) : 0;
    var minStiffRatio = Infinity, minStiffStory = 0;
    var minStiffRatio3 = Infinity, minStiff3Story = 0;
    var minShearCapRatio = Infinity, minShearCapStory = 0;
    var maxMassRatio = 0, maxMassStory = 0;
    var minFrameSW = Infinity, minFrameSWStory = 0;
    var minShearWeightPct = Infinity, minShearWeightStory = 0;

    for (var rI = 0; rI < storyRows.length; rI++) {
      var cur = storyRows[rI];
      if (baseVref > 1e-6 && cur.Vf > 0) {
        cur.vfBaseShare = cur.Vf / baseVref * 100;
      }
      if (rI < storyRows.length - 1) {
        var nxt = storyRows[rI + 1];
        if (nxt.K > 1e-6 && cur.K > 0) {
          var hCorr = (cfg.stiffRatioMethod === "shear_h") ? (cur.h / Math.max(nxt.h, 1e-6)) : 1.0;
          cur.stiffRatio = (cur.K / nxt.K) * hCorr;
          if (cur.stiffRatio < (cfg.stiffRatioLim || 0.70) - 1e-6) { cur.isWeakStiff = true; }
          if (cur.stiffRatio < minStiffRatio) { minStiffRatio = cur.stiffRatio; minStiffStory = cur.story; }
        }
        if (is3D && nxt.Ky > 1e-6 && cur.Ky > 0) {
          cur.stiffRatioY = cur.Ky / nxt.Ky;
        }
        // 高规 §3.5.2：相邻上三层侧向刚度平均值比值 (≥ 0.80)
        var upperCnt = Math.min(3, storyRows.length - 1 - rI);
        if (upperCnt >= 2) {
          var uSum = 0;
          for (var uk = 1; uk <= upperCnt; uk++) { uSum += storyRows[rI + uk].K || 0; }
          var uAvg = uSum / upperCnt;
          if (uAvg > 1e-6 && cur.K > 0) {
            cur.stiffRatio3 = cur.K / uAvg;
            if (cur.stiffRatio3 < 0.80 - 1e-6) { cur.isWeakStiff = true; }
            if (cur.stiffRatio3 < minStiffRatio3) { minStiffRatio3 = cur.stiffRatio3; minStiff3Story = cur.story; }
          }
        }
        if (nxt.Vu > 1e-6 && cur.Vu > 0) {
          cur.shearCapRatio = cur.Vu / nxt.Vu;
          if (cur.shearCapRatio < (cfg.shearCapRatioLim || 0.80) - 1e-6) { cur.isWeakCap = true; }
          if (cur.shearCapRatio < minShearCapRatio) { minShearCapRatio = cur.shearCapRatio; minShearCapStory = cur.story; }
        }
      }
      if (cur.isWeakStiff || cur.isWeakCap) { cur.weakAmp = cfg.weakStoryAmp || 1.25; }
      if (rI > 0 && (rI < storyRows.length - 1 || storyRows.length === 2)) {
        var prv = storyRows[rI - 1];
        if (prv.G > 1e-6 && cur.G > 0) {
          cur.massRatio = cur.G / prv.G;
          if (cur.massRatio > maxMassRatio) { maxMassRatio = cur.massRatio; maxMassStory = cur.story; }
        }
      }
      if (cur.frameSW > 0 && cur.frameSW < minFrameSW) { minFrameSW = cur.frameSW; minFrameSWStory = cur.story; }
      if (cur.Vq > 0 && cur.shearWeightPct < minShearWeightPct) { minShearWeightPct = cur.shearWeightPct; minShearWeightStory = cur.story; }
    }

    // 刚重比
    var overallSW = 0, swMode = sys.stiffWeightMode;
    if (swMode === "frame") {
      overallSW = isFinite(minFrameSW) ? minFrameSW : 0;
    } else {
      var baseV = storyRows.length ? storyRows[0].Vref : 0;
      var topU = (refDispEval && refDispEval.topDispMm > 1e-6) ? (refDispEval.topDispMm / 1000) : 0;
      if (baseV > 1e-6 && topU > 1e-9 && H > 1e-6 && totalG > 1e-6) {
        overallSW = ((11 / 120) * baseV * Math.pow(H, 3) / topU) / (totalG * H * H);
      } else if (storyRows.length && totalG > 1e-6 && H > 1e-6) {
        var invK = 0;
        storyRows.forEach(function (sr) { if (sr.K > 1e-6) { invK += 1 / sr.K; } });
        if (invK > 1e-9) { overallSW = ((11 / 120) * Math.pow(H, 3) / invK) / (totalG * H * H); }
      }
    }

    // 5.7 瑞利法基本周期 T1（或已接入模态特征值 T1）
    var T1raw = 0, T1red = 0, t1Method = "—";
    if (storyRows.length && totalG > 1e-6) {
      var numR = 0, denR = 0;
      if (refDispEval && refLatCaseId && refLatVec.some(function (v) { return Math.abs(v) > 1e-9; })) {
        for (var ti = 1; ti <= nStories; ti++) {
          var dM = refDispEval.levels[ti] ? refDispEval.levels[ti].avg : 0;
          var fi = Math.abs(refLatVec[ti] || 0);
          numR += storyG[ti] * dM * dM;
          denR += fi * dM;
        }
        if (numR > 1e-12 && denR > 1e-12) {
          T1raw = 2 * Math.PI * Math.sqrt(numR / (9.81 * denR));
          t1Method = "瑞利法(" + refLatCaseId + ")";
        }
      }
      if (T1raw <= 0) {
        var cumDelta = 0, n2 = 0, d2 = 0;
        for (var tj = 0; tj < storyRows.length; tj++) {
          var sr2 = storyRows[tj];
          if (sr2.K > 1e-6) { cumDelta += sr2.cumG / sr2.K; }
          n2 += sr2.G * cumDelta * cumDelta;
          d2 += sr2.G * cumDelta;
        }
        if (n2 > 1e-12 && d2 > 1e-12) {
          T1raw = 2 * Math.PI * Math.sqrt(n2 / (9.81 * d2));
          t1Method = "瑞利法(层刚度串联)";
        }
      }
      T1red = T1raw * (cfg.periodFactor || 1);
    }
    if (modal.connected && modal.T1 > 0) {
      T1raw = modal.T1;
      T1red = modal.T1 * (cfg.periodFactor || 1);
      t1Method = "模态特征值(振型" + modal.T1Mode + ")";
    }
    var empTlo = nStories > 0 ? sys.periodCoefLo * nStories : 0;
    var empThi = nStories > 0 ? sys.periodCoefHi * nStories : 0;

    // 5.8 抗倾覆力矩 MR / MO
    var Mo = 0, Mr = 0, overturnRatio = 0;
    var MoWind = storyRows.length ? storyRows[0].MoW : 0;
    var MoQuake = storyRows.length ? storyRows[0].MoQ : 0;
    var baseWidth = refLatAxis === "y" ? (By || Bx) : (Bx || By);
    if (storyRows.length) {
      for (var oi = 1; oi <= nStories; oi++) {
        var dz = Math.max(0, levels[oi].z - minZ);
        if (refLatCaseId) { Mo += Math.abs(refLatVec[oi] || 0) * dz; }
      }
      Mo = Math.max(Mo, MoQuake, MoWind);
      Mr = totalG * (baseWidth * 0.5);
      if (Mo > 1e-6 && Mr > 0) { overturnRatio = Mr / Mo; }
    }

    // 5.9 第 8 章：各工况精确静力平衡校核表（直接读取 solver.js 的 reactions）
    var equilibrium = [];
    var eqIds = Object.keys(caseAnas || {});
    if (eqIds.length) {
      eqIds.forEach(function (cid) {
        var one = caseAnas[cid];
        if (!one || one.isSpectrum || !one.reactions) { return; }
        var rc = one.reactions;
        var scale = Math.max(Math.abs(rc.extFx || 0), Math.abs(rc.extFy || 0), Math.abs(rc.extFz || 0), Math.abs(rc.rx || 0), Math.abs(rc.ry || 0), Math.abs(rc.rz || 0));
        var maxErr = Math.max(Math.abs(rc.errFx || 0), Math.abs(rc.errFy || 0), Math.abs(rc.errFz || 0));
        var errPct = scale > 1e-9 ? (maxErr / scale * 100) : 0;
        equilibrium.push({
          caseId: cid, label: CASE_LABELS[cid] || cid,
          extFx: rc.extFx || 0, extFy: rc.extFy || 0, extFz: rc.extFz || 0,
          rx: rc.rx || 0, ry: rc.ry || 0, rz: rc.rz || 0,
          errFx: rc.errFx || 0, errFy: rc.errFy || 0, errFz: rc.errFz || 0,
          maxErr: maxErr, errPct: errPct, ok: errPct < 0.05 || maxErr < 1e-3
        });
      });
    } else if (ana && ana.reactions) {
      var rc0 = ana.reactions;
      var sc0 = Math.max(Math.abs(rc0.extFx || 0), Math.abs(rc0.extFy || 0), Math.abs(rc0.extFz || 0));
      var me0 = Math.max(Math.abs(rc0.errFx || 0), Math.abs(rc0.errFy || 0), Math.abs(rc0.errFz || 0));
      var ep0 = sc0 > 1e-9 ? (me0 / sc0 * 100) : 0;
      equilibrium.push({
        caseId: "CUR", label: "当前分析工况",
        extFx: rc0.extFx || 0, extFy: rc0.extFy || 0, extFz: rc0.extFz || 0,
        rx: rc0.rx || 0, ry: rc0.ry || 0, rz: rc0.rz || 0,
        errFx: rc0.errFx || 0, errFy: rc0.errFy || 0, errFz: rc0.errFz || 0,
        maxErr: me0, errPct: ep0, ok: ep0 < 0.05 || me0 < 1e-3
      });
    }

    // 5.10 第 9 & 10 章：全楼构件明细台账、超限诊断、分楼层与分材料等级工程量统计
    var totalMembers = members.length;
    var designedMembers = 0, passedMembers = 0, failedCount = 0;
    var beamCnt = 0, colCnt = 0, braceCnt = 0, steelCnt = 0, concCnt = 0;
    var beamFail = 0, colFail = 0, braceFail = 0, steelFail = 0;
    var maxMuN = 0, maxMuNMid = null;
    var muNLimUsed = cfg.colAxialLimAdj || SEISMIC_MU_LIM[(designRes && designRes.seismicId) || cfg.frameSeismicGrade || "none"] || 1.0;
    var muNFailCnt = 0;
    var maxDeflMm = 0, maxDeflRatio = 0, maxDeflMid = null, deflFailCnt = 0;
    var maxCrackMm = 0, maxCrackLim = cfg.crackLim || 0.30, maxCrackMid = null, crackFailCnt = 0;
    var maxSteelEta = 0, maxSteelMid = null;
    var failedList = [];
    var memberLedgers = { cols: [], beams: [], steels: [] };

    // 分楼层材料桶 + 分材料等级桶
    var storyMatBuckets = [];
    for (var smi = 1; smi <= Math.max(1, nStories); smi++) {
      storyMatBuckets.push({
        story: nStories > 0 ? smi : 0,
        label: nStories > 0 ? (smi + "F") : "全楼",
        beamConc: 0, colConc: 0, braceConc: 0, wallConc: 0, totConc: 0,
        rebarKg: 0, steelKg: 0
      });
    }
    var gradeMap = {};
    function touchGrade(lb, isSt) {
      var k = String(lb || "C30");
      if (!gradeMap[k]) { gradeMap[k] = { grade: k, isSteel: !!isSt, count: 0, concVol: 0, rebarKg: 0, steelKg: 0 }; }
      return gradeMap[k];
    }

    members.forEach(function (m) {
      var stIdx = memberStoryIdx(m);
      var sb = storyMatBuckets[Math.max(0, Math.min(storyMatBuckets.length - 1, (stIdx || 1) - 1))];
      var sec = memSec[m.id] || { type: "rect", b: 0.3, h: 0.5 };
      var matObj = memMat[m.id] || { label: "C30" };
      var matLb = matObj.label || "C30";
      var A_m2 = sectionArea(sec);
      var L = m.L || 0;
      var r = (designRes && designRes.members) ? designRes.members[m.id] : null;
      var isSt = r ? (r.type === "steel") : isSteelLabel(matLb);
      var gm = touchGrade(matLb, isSt);
      gm.count++;

      if (isSt) {
        var stKg = A_m2 * L * 7850;
        sb.steelKg += stKg;
        gm.steelKg += stKg;
      } else {
        var vol = (r && isFinite(r.concVol)) ? r.concVol : (A_m2 * L);
        var kindGuess = r ? r.kind : (m.type === "col" ? "col" : (m.type === "brace" ? "brace" : "beam"));
        if (kindGuess === "col") { sb.colConc += vol; }
        else if (kindGuess === "brace") { sb.braceConc += vol; }
        else { sb.beamConc += vol; }
        sb.totConc += vol;
        gm.concVol += vol;
        // 估算该构件钢筋重量（与 design.js 口径一致）
        var rKg = 0;
        if (r && r.asReal && isFinite(r.asReal.area)) {
          rKg = (r.asReal.area * 1e-6) * L * 7850 * 1.25;
        } else {
          rKg = vol * 110;
        }
        sb.rebarKg += rKg;
        gm.rebarKg += rKg;
      }

      if (!r) { return; }
      designedMembers++;
      if (r.ok) { passedMembers++; } else { failedCount++; }

      if (r.type === "steel") {
        steelCnt++;
        if (!r.ok) { steelFail++; }
        if ((r.ratio || 0) > maxSteelEta) { maxSteelEta = r.ratio || 0; maxSteelMid = m.id; }
        memberLedgers.steels.push({
          mid: m.id, story: stIdx, kindLabel: (r.cls && r.cls.label) || "钢构件",
          mat: r.mat || matLb, secText: sectionText(sec || r.sec), L: L,
          N: r.ctrl ? r.ctrl.N : 0, M: r.ctrl ? r.ctrl.M : 0, V: r.ctrl ? r.ctrl.V : 0,
          sigma: r.stress || 0, allow: r.allow || 0, ratio: r.ratio || 0, yjkEta: r.yjkEta || fx(r.ratio, 2),
          ok: !!r.ok, brief: memberFailBrief(r)
        });
      } else {
        concCnt++;
        if (r.kind === "col") { colCnt++; if (!r.ok) { colFail++; } }
        else if (r.kind === "brace") { braceCnt++; if (!r.ok) { braceFail++; } }
        else { beamCnt++; if (!r.ok) { beamFail++; } }

        if (r.kind === "col" || r.kind === "brace") {
          var colMuMax = 0, colEtaV = 0;
          (r.zones || []).forEach(function (z) {
            if (isFinite(z.muN) && z.muN > colMuMax) { colMuMax = z.muN; }
            if (z.shear && isFinite(z.shear.etaBiShear) && z.shear.etaBiShear > colEtaV) { colEtaV = z.shear.etaBiShear; }
          });
          if (colMuMax > maxMuN) { maxMuN = colMuMax; maxMuNMid = m.id; }
          if (r.axialOk === false || colMuMax > muNLimUsed + 1e-6) { muNFailCnt++; }
          var wzC = r.worstZone || (r.zones && r.zones[0]) || {};
          memberLedgers.cols.push({
            mid: m.id, story: stIdx, kindLabel: (r.cls && r.cls.label) || (r.kind === "col" ? "框架柱" : "斜撑"),
            mat: r.mat || matLb, secText: sectionText(sec || r.sec), L: L,
            Nd: wzC.Nd || 0, Mx: wzC.Mx || 0, My: wzC.My || 0, Vx: wzC.shear ? wzC.shear.Vx : 0,
            muN: colMuMax, muLim: wzC.muLim || muNLimUsed,
            etaPMM: wzC.etaPMM || 0, etaV: colEtaV,
            cageText: (r.cage && (r.cage.shortText || r.cage.text)) || (r.asReal && r.asReal.text) || "—",
            stirText: (r.stirrup && r.stirrup.text) || "—",
            rhoPct: (r.rhoAllActual || 0) * 100,
            ok: !!r.ok, brief: memberFailBrief(r)
          });
        } else {
          var dr = (r.deflAllow > 1e-6) ? (r.defl / r.deflAllow) : 0;
          if (dr > maxDeflRatio) { maxDeflRatio = dr; maxDeflMm = r.defl || 0; maxDeflMid = m.id; }
          if (r.deflOk === false) { deflFailCnt++; }
          if ((r.crack || 0) > maxCrackMm) { maxCrackMm = r.crack || 0; maxCrackLim = r.crackAllow || cfg.crackLim || 0.30; maxCrackMid = m.id; }
          if (r.crackOk === false) { crackFailCnt++; }
          var zL = r.zones && r.zones[0], zM = r.zones && r.zones[1], zR = r.zones && r.zones[2];
          var etaMmax = 0, etaVmax = 0;
          (r.zones || []).forEach(function (z) {
            if (z.top && z.top.etaM > etaMmax) { etaMmax = z.top.etaM; }
            if (z.bot && z.bot.etaM > etaMmax) { etaMmax = z.bot.etaM; }
            if (z.shear && z.shear.etaV > etaVmax) { etaVmax = z.shear.etaV; }
          });
          memberLedgers.beams.push({
            mid: m.id, story: stIdx, kindLabel: (r.cls && r.cls.label) || "框架梁",
            mat: r.mat || matLb, secText: sectionText(sec || r.sec), L: L,
            MtopL: zL && zL.top ? zL.top.Md : 0,
            MbotM: zM && zM.bot ? zM.bot.Md : 0,
            MtopR: zR && zR.top ? zR.top.Md : 0,
            Vmax: r.ctrl ? r.ctrl.V : 0,
            topBars: (zL && zL.top && zL.top.bar ? zL.top.bar.text : "—") + " / " + (zR && zR.top && zR.top.bar ? zR.top.bar.text : "—"),
            botBars: zM && zM.bot && zM.bot.bar ? zM.bot.bar.text : ((r.asRealBot && r.asRealBot.text) || "—"),
            stirText: (r.stirrup && r.stirrup.text) || "—",
            etaM: etaMmax, etaV: etaVmax,
            defl: r.defl || 0, deflAllow: r.deflAllow || 0,
            crack: r.crack || 0, crackAllow: r.crackAllow || 0.3,
            ok: !!r.ok, brief: memberFailBrief(r)
          });
        }
      }

      if (!r.ok) {
        var reasons = [], maxUtil = 0;
        if (r.type === "steel") {
          reasons.push("钢构件强度/稳定应力比 η=" + fx(r.ratio, 2) + " > 1.00"); maxUtil = r.ratio || 1;
        } else if (r.kind === "col" || r.kind === "brace") {
          var wz = r.worstZone || (r.zones && r.zones[0]);
          if (r.axialOk === false && wz) { reasons.push("轴压比 μN=" + fx(wz.muN, 3) + " > " + fx(wz.muLim, 2)); maxUtil = Math.max(maxUtil, wz.muN / (wz.muLim || 1)); }
          if (r.bendOk === false && wz) { reasons.push("PMM压弯利用比 η=" + fx(wz.etaPMM, 3) + " > 1.00"); maxUtil = Math.max(maxUtil, wz.etaPMM || 1); }
          if (r.shearOk === false && wz && wz.shear) { reasons.push("斜截面受剪超限 ηV=" + fx(wz.shear.etaBiShear, 3)); maxUtil = Math.max(maxUtil, wz.shear.etaBiShear || 1); }
          if (r.minRebarOk === false) { reasons.push("纵筋配筋率不满足最小要求"); }
        } else {
          if (r.bendOk === false) { reasons.push("正截面受弯超筋/承载力不足"); }
          if (r.shearOk === false) { reasons.push("斜截面受剪超限"); }
          if (r.deflOk === false) { reasons.push("挠度 f=" + fx(r.defl, 2) + "mm > [" + fx(r.deflAllow, 2) + "]"); maxUtil = Math.max(maxUtil, r.defl / Math.max(r.deflAllow, 1e-6)); }
          if (r.crackOk === false) { reasons.push("裂缝 w=" + fx(r.crack, 3) + "mm > [" + fx(r.crackAllow, 2) + "]"); maxUtil = Math.max(maxUtil, r.crack / Math.max(r.crackAllow, 1e-6)); }
          (r.zones || []).forEach(function (z) {
            if (z.top && z.top.etaM > maxUtil) { maxUtil = z.top.etaM; }
            if (z.bot && z.bot.etaM > maxUtil) { maxUtil = z.bot.etaM; }
            if (z.shear && z.shear.etaV > maxUtil) { maxUtil = z.shear.etaV; }
          });
        }
        failedList.push({
          mid: m.id, story: stIdx,
          kindLabel: (r.cls && r.cls.label) || (r.kind === "col" ? "柱" : r.kind === "brace" ? "斜撑" : "梁"),
          mat: r.mat || "—", secText: sectionText(sec || r.sec),
          brief: memberFailBrief(r), reasons: reasons.length ? reasons.join("；") : "设计验算不满足", maxUtil: maxUtil
        });
      }
    });

    // 面单元（剪力墙/板）混凝土用量并入分楼层和分等级统计
    areas.forEach(function (a) {
      var ag = areaGeom3D(a, nodesMap, hasZ);
      var secA = areaSec[a.id] || { t: 0.2 };
      var matA = areaMat[a.id] || { label: "C30" };
      var vol = ag.area * (secA.t || 0.2);
      var stI = Math.max(1, Math.min(storyMatBuckets.length, nearestLevelIdx(ag.cz) || 1));
      var sb = storyMatBuckets[stI - 1];
      var isSt = isSteelLabel(matA.label);
      var gm = touchGrade(matA.label, isSt);
      gm.count++;
      if (isSt) { sb.steelKg += vol * 7850; gm.steelKg += vol * 7850; }
      else { sb.wallConc += vol; sb.totConc += vol; gm.concVol += vol; sb.rebarKg += vol * 95; gm.rebarKg += vol * 95; }
    });
    var gradeMaterials = Object.keys(gradeMap).map(function (k) { return gradeMap[k]; });

    // 若 FrameRebarTakeoff 已加载且存在 designRes，使用 22G101 精细化算量同源回写第 10 章工程量
    var takeoffExact = null;
    var rtEngine = (typeof window !== "undefined" && window.FrameRebarTakeoff) || (typeof globalThis !== "undefined" && globalThis.FrameRebarTakeoff) || null;
    if (((args && args.takeoffRes) || rtEngine) && designRes) {
      try {
        takeoffExact = (args && args.takeoffRes) || rtEngine.computeBuildingTakeoff({
          model: model, memMat: memMat, memSec: memSec,
          areaMat: areaMat, areaSec: areaSec,
          yjkProject: (args && args.yjkProject) || null,
          designRes: designRes,
          foundation: (args && args.foundation) || null,
          seismicId: (cfg && cfg.frameSeismicGrade) || "g2"
        }, (args && args.takeoffCfg) || null, (args && args.takeoffPriceCfg) || null);
        if (takeoffExact && takeoffExact.byStory && takeoffExact.byStory.length) {
          var tStoryMap = {};
          takeoffExact.byStory.forEach(function (ts) { tStoryMap[ts.storyNo] = ts; });
          storyMatBuckets.forEach(function (sb) {
            var ts = tStoryMap[sb.story || 1];
            if (ts) {
              sb.beamConc = ts.beamConcM3;
              sb.colConc = ts.colConcM3;
              sb.wallConc = Number((ts.wallConcM3 + ts.slabConcM3).toFixed(2));
              sb.totConc = ts.totalConcM3;
              sb.rebarKg = ts.totalRebarKg;
              sb.couplers = ts.couplers || 0;
              sb.welds = ts.welds || 0;
            }
          });
        }
      } catch (_eTakeoff) { takeoffExact = null; }
    }

    // 空间层构件独立统计（YJK 模式下区分“楼层主体”与“空间层”）
    var spaceLayerStats = {
      hasSpace: false, nNodes: 0, nMembers: 0, nAreas: 0,
      concVol: 0, steelKg: 0, rigidDiaphragms: storyMeta && storyMeta.diaphragms ? storyMeta.diaphragms.length : 0,
      storySource: storyMeta ? "yjk" : "z-cluster"
    };
    if (storyMeta) {
      spaceLayerStats.nNodes = (storyMeta.spaceNodeIds || []).length;
      spaceLayerStats.nMembers = (storyMeta.spaceMemberIds || []).length;
      spaceLayerStats.nAreas = (storyMeta.spaceAreaIds || []).length;
      spaceLayerStats.hasSpace = (spaceLayerStats.nNodes + spaceLayerStats.nMembers + spaceLayerStats.nAreas) > 0;
      members.forEach(function (m) {
        if (!isSpaceMember(m)) { return; }
        var A = nodesMap[m.a], B = nodesMap[m.b];
        if (!A || !B) { return; }
        var L = m.L || Math.hypot((B.x || 0) - (A.x || 0), nodeY(B, hasZ) - nodeY(A, hasZ), nodeZ(B, hasZ) - nodeZ(A, hasZ));
        var vol = sectionArea(memSec[m.id]) * L;
        var matM = memMat[m.id] || { label: "Q345" };
        if (isSteelLabel(matM.label)) { spaceLayerStats.steelKg += vol * 7850; }
        else { spaceLayerStats.concVol += vol; }
      });
    }

    // 荷载组合清单（第 1 章）
    var combosList = (combos || []).map(function (cb, idx) {
      return {
        index: idx + 1,
        id: cb.id || ("C" + (idx + 1)),
        name: cb.name || cb.id || ("组合" + (idx + 1)),
        category: cb.category || "ULS",
        seismic: !!cb.seismic,
        enabled: cb.enabled !== false,
        formula: formatComboFormula(cb, lcMod)
      };
    });

    // 5.11 严格汇总整体控制指标（13 项基准 + 接入反应谱时自动扩展有效质量参与系数为第 14 项）
    var items = [];
    function pushItem(cat, name, sevenTag, clause, calcText, limitText, ratioText, status, note) {
      items.push({
        index: items.length + 1,
        category: cat, name: name, sevenTag: sevenTag || "",
        clause: clause, calcText: calcText, limitText: limitText,
        ratioText: ratioText, status: status, note: note || ""
      });
    }

    var driftLim = 1 / Math.max(10, cfg.driftLimDen || sys.driftLimDen);
    // 1. 最大层间位移角
    if (nStories > 0) {
      var driftOk = maxTheta <= driftLim + 1e-9;
      pushItem("刚度与变形", "最大弹性层间位移角 θmax", "", sys.driftClause,
        maxTheta > 1e-9 ? ("1/" + Math.round(1 / maxTheta) + "（第" + maxThetaStory + "层，" + maxThetaCase + "）") : "≈ 0",
        "≤ 1/" + Math.round(cfg.driftLimDen || sys.driftLimDen),
        maxTheta > 1e-9 ? fx(maxTheta / driftLim, 3) : "0.000",
        driftOk ? "pass" : "fail",
        driftOk ? "各楼层弹性层间位移角满足规范限值" : "层间侧移超限：建议加大柱/墙截面或增设抗侧支撑");
    } else {
      pushItem("刚度与变形", "最大弹性层间位移角 θmax", "", sys.driftClause, "单层/平面梁（无楼层高差）", "≤ 1/" + Math.round(cfg.driftLimDen), "—", "info", "多层立面自动触发");
    }

    // 2. 顶点位移与高宽比
    var topRatio = (H > 1e-6) ? (maxTopDispMm / 1000 / H) : 0;
    var hbMax = Math.max((Bx > 1e-6 ? H / Bx : 0), (is3D && By > 1e-6 ? H / By : 0));
    var topOk = (H <= 1e-6) || (topRatio <= driftLim + 1e-9);
    var hbOk = (hbMax <= 0) || (hbMax <= sys.hbLim + 1e-6);
    var topUtil = (topRatio > 1e-9 && driftLim > 1e-9) ? (topRatio / driftLim) : 0;
    var hbUtil = (hbMax > 0 && sys.hbLim > 1e-9) ? (hbMax / sys.hbLim) : 0;
    var row2RatioText = (H > 1e-6)
      ? (hbMax > 0
          ? (fx(Math.max(topUtil, hbUtil), 3) + (hbUtil > topUtil ? " (H/B)" : " (u/H)"))
          : fx(topUtil, 3))
      : "—";
    pushItem("刚度与变形", "顶点最大侧移与高宽比 u_top/H", "", "JGJ 3 §3.3.2 / §3.7.3",
      "u=" + fx(maxTopDispMm, 2) + "mm (" + (topRatio > 1e-9 ? "1/" + Math.round(1 / topRatio) : "≈0") + ")；H/B=" + fx(hbMax, 2),
      "u/H≤1/" + Math.round(cfg.driftLimDen) + "；H/B≤" + fx(sys.hbLim, 1),
      row2RatioText,
      (H > 1e-6) ? ((topOk && hbOk) ? "pass" : "fail") : "info",
      (!hbOk ? "高宽比超限（H/B=" + fx(hbMax, 2) + " > " + fx(sys.hbLim, 1) + "），需加强基础埋深与抗倾覆；" : "") + (topOk ? "顶点位移满足控制" : "顶点总侧移超限"));

    // 3. 位移比（七大比 #3）
    if (is3D && nStories > 0 && maxTopDispMm > 0.05 && maxDispRatioStory > 0) {
      var drOk = maxDispRatio <= (cfg.dispRatioLim || 1.20) + 1e-6;
      var drStrictLim = (cfg.dispRatioStrict || sys.dispRatioStrict || 1.40);
      var drStrictOk = maxDispRatio <= drStrictLim + 1e-6;
      var drNote = drOk
        ? ("平面抗扭分布均匀，无扭转不规则（算法：" + drMethodName + "）")
        : (drStrictOk
          ? ("存在一般扭转不规则（>" + fx(cfg.dispRatioLim, 2) + " 且 ≤" + fx(drStrictLim, 2) + "，算法：" + drMethodName + "）：建议将抗侧构件外移或减小质心刚心偏心")
          : ("存在严重扭转不规则（>" + fx(drStrictLim, 2) + "，算法：" + drMethodName + "）：必须调整结构平面布置或加强外围抗扭刚度"));
      pushItem("平面规则性", "楼层最大位移比 δmax/δavg", "位移比", "JGJ 3 §3.4.5 / GB 50011 §3.4.3",
        fx(maxDispRatio, 3) + "（第" + maxDispRatioStory + "层，" + maxDispRatioCase + "）",
        "≤ " + fx(cfg.dispRatioLim, 2) + "（严控" + fx(drStrictLim, 2) + "）",
        fx(maxDispRatio / (cfg.dispRatioLim || 1.20), 3),
        drOk ? "pass" : "fail",
        drNote);
    } else {
      pushItem("平面规则性", "楼层最大位移比 δmax/δavg", "位移比", "JGJ 3 §3.4.5",
        is3D ? "1.000（无显著水平侧移）" : "1.000（2D 平面模型）",
        "≤ " + fx(cfg.dispRatioLim, 2), "—", "info",
        is3D ? "施加水平风/震荷载后实算扭转位移比" : "2D 平面模型不发生空间扭转，3D 空间模型自动实算");
    }

    // 4. 侧向刚度比（七大比 #4，含上三层均值比校核）
    if (nStories >= 2 && isFinite(minStiffRatio)) {
      var sr1Ok = minStiffRatio >= (cfg.stiffRatioLim || 0.70) - 1e-6;
      var sr3Ok = !isFinite(minStiffRatio3) || (minStiffRatio3 >= 0.80 - 1e-6);
      var srOk = sr1Ok && sr3Ok;
      var srTxt = fx(minStiffRatio, 3) + "（" + minStiffStory + "F/" + (minStiffStory + 1) + "F）" +
        (isFinite(minStiffRatio3) ? ("；上三层比 " + fx(minStiffRatio3, 3) + "(" + minStiff3Story + "F)") : "");
      pushItem("竖向规则性", "楼层最小侧向刚度比 Ki/Ki+1", "刚度比", "GB 50011 §3.4.3 / JGJ 3 §3.5.2",
        srTxt, "≥ " + fx(cfg.stiffRatioLim, 2) + "（上三层均值≥0.80）",
        fx((cfg.stiffRatioLim || 0.70) / Math.max(minStiffRatio, 1e-6), 3),
        srOk ? "pass" : "fail",
        srOk ? "竖向相邻层及上三层刚度连续，无刚度软弱层" : "检出刚度软弱层，该层地震剪力应放大 " + fx(cfg.weakStoryAmp, 2) + " 倍");
    } else {
      pushItem("竖向规则性", "楼层最小侧向刚度比 Ki/Ki+1", "刚度比", "GB 50011 §3.4.3", "层数 < 2", "≥ " + fx(cfg.stiffRatioLim, 2), "—", "info", "多层结构（≥2层）自动触发软弱层判别");
    }

    // 5. 楼层受剪承载力比（七大比 #7）
    if (nStories >= 2 && isFinite(minShearCapRatio)) {
      var scrLim = cfg.shearCapRatioLim || 0.80;
      var scrOk = minShearCapRatio >= scrLim - 1e-6;
      pushItem("竖向规则性", "楼层受剪承载力比 Vu,i/Vu,i+1", "受剪承载力比", "GB 50011 §3.4.3 / JGJ 3 §3.5.3",
        fx(minShearCapRatio, 3) + "（第" + minShearCapStory + "层/第" + (minShearCapStory + 1) + "层）",
        "≥ " + fx(scrLim, 2) + "（严控0.65）",
        fx(scrLim / Math.max(minShearCapRatio, 1e-6), 3),
        scrOk ? "pass" : "fail",
        scrOk ? "各楼层抗侧力构件受剪承载力连续，无承载力薄弱层" : "第" + minShearCapStory + "层为承载力薄弱层，建议加大柱截面或加密箍筋");
    } else {
      pushItem("竖向规则性", "楼层受剪承载力比 Vu,i/Vu,i+1", "受剪承载力比", "JGJ 3 §3.5.3", nStories < 2 ? "层数 < 2" : "无竖向柱受剪数据", "≥ " + fx(cfg.shearCapRatioLim || 0.80, 2), "—", "info", "多层含柱结构完成构件设计后自动核算");
    }

    // 6. 楼层质量比
    if (nStories >= 2 && maxMassRatio > 0) {
      var mrOk = maxMassRatio <= (cfg.massRatioLim || 1.50) + 1e-6;
      pushItem("竖向规则性", "楼层最大质量比 Gi/Gi-1", "", "JGJ 3 §3.5.6",
        fx(maxMassRatio, 3) + "（第" + maxMassStory + "层/第" + (maxMassStory - 1) + "层）",
        "≤ " + fx(cfg.massRatioLim, 2),
        fx(maxMassRatio / (cfg.massRatioLim || 1.50), 3),
        mrOk ? "pass" : "fail",
        mrOk ? "竖向楼层质量分布均匀，无质量突变" : "存在质量突变，请复核楼面荷载与板厚布置");
    } else {
      pushItem("竖向规则性", "楼层最大质量比 Gi/Gi-1", "", "JGJ 3 §3.5.6", "层数 < 2", "≤ " + fx(cfg.massRatioLim, 2), "—", "info", "多层结构（≥2层）自动触发");
    }

    // 7. 刚重比（七大比 #6）
    if (nStories >= 1 && overallSW > 0) {
      var swLim = cfg.stiffWeightLim || sys.stiffWeightLim;
      var swPDelta = sys.stiffWeightPDeltaLim;
      var swOk = overallSW >= swLim - 1e-6;
      var swNoPDelta = overallSW >= swPDelta - 1e-6;
      var swLabel = swMode === "frame" ? "框架层刚重比 Dihi/Gi" : "结构刚重比 EJd/(GH²)";
      pushItem("抗震与稳定", swLabel, "刚重比", "JGJ 3 §5.4.4",
        fx(overallSW, 2) + (swMode === "frame" ? "（第" + minFrameSWStory + "层）" : ""),
        "≥ " + fx(swLim, 1) + "（免P-Δ≥" + fx(swPDelta, 1) + "）",
        fx(swLim / Math.max(overallSW, 1e-6), 3),
        swOk ? "pass" : "fail",
        !swOk ? "整体失稳风险高，必须增大抗侧刚度" : (swNoPDelta ? "满足整体稳定且可免考重力二阶效应" : "满足整体稳定，须保持勾选 P-Δ 重力二阶效应"));
    } else {
      pushItem("抗震与稳定", "结构刚重比（整体稳定）", "刚重比", "JGJ 3 §5.4.4", "—", "≥ " + fx(cfg.stiffWeightLim, 1), "—", "info", "需具备楼层重力与侧向刚度");
    }

    // 8. 最小剪重比（七大比 #5）
    var swMinLim = cfg.shearWeightLim != null ? cfg.shearWeightLim : seiInfo.shearWeightLim;
    if (cfg.seismicIntensity === "0" || swMinLim <= 0) {
      pushItem("抗震与稳定", "楼层最小剪重比 λ = VE/ΣG", "剪重比", "GB 50011 §5.2.5", "非抗震设防", "无要求", "—", "info", "总信息设为非抗震，跳过最小剪重比校核");
    } else if (isFinite(minShearWeightPct) && minShearWeightStory > 0) {
      var qOk = minShearWeightPct >= swMinLim - 1e-6;
      pushItem("抗震与稳定", "楼层最小剪重比 λ = VE/ΣG", "剪重比", "GB 50011 表5.2.5",
        fx(minShearWeightPct, 2) + "%（第" + minShearWeightStory + "层）",
        "≥ " + fx(swMinLim, 2) + "%（" + seiInfo.label + "）",
        fx(swMinLim / Math.max(minShearWeightPct, 1e-6), 3),
        qOk ? "pass" : "fail",
        qOk ? "地震基底及各层剪重比满足规范下限" : "剪重比不足，应按第7章放大系数放大楼层地震剪力或提高抗侧刚度");
    } else {
      pushItem("抗震与稳定", "楼层最小剪重比 λ = VE/ΣG", "剪重比", "GB 50011 表5.2.5", "未施加 Ex/Ey 或反应谱工况", "≥ " + fx(swMinLim, 2) + "%", "—", "info", "施加水平地震工况或接入反应谱模块后自动核算");
    }

    // 9. 基本自振周期与扭转周期比（七大比 #2 — 接入 modalSpectrum 后自动实算真 Tt/T1！）
    if (modal.connected && modal.periodRatio != null) {
      var prLim = cfg.periodRatioLim || 0.90;
      var prOk = modal.periodRatio <= prLim + 1e-6;
      pushItem("动力特性", "扭转周期比 Tt/T1（实算模态）", "周期比", "JGJ 3 §3.4.5 / §4.3.17",
        "Tt/T1=" + fx(modal.periodRatio, 3) + "（T1=" + fx(modal.T1, 3) + "s[M" + modal.T1Mode + "], Tt=" + fx(modal.Tt, 3) + "s[M" + modal.TtMode + "]）",
        "≤ " + fx(prLim, 2),
        fx(modal.periodRatio / prLim, 3),
        prOk ? "pass" : "fail",
        prOk ? "扭转周期比满足高规要求，抗扭刚度充足" : "扭转周期比超限：建议加强外围抗侧构件刚度或削弱核心局部刚度");
    } else if (T1raw > 0) {
      var tInRange = (empTlo <= 0) || (T1red >= empTlo * 0.5 && T1red <= empThi * 1.6);
      pushItem("动力特性", "基本自振周期 T1 与周期比", "周期比", "JGJ 3 §4.3.17 / §3.4.5",
        "T1=" + fx(T1raw, 3) + "s，折减 " + fx(T1red, 3) + "s（" + t1Method + "）",
        "经验 " + fx(empTlo, 2) + "~" + fx(empThi, 2) + "s；Tt/T1≤" + fx(cfg.periodRatioLim, 2),
        empThi > 0 ? fx(T1red / ((empTlo + empThi) * 0.5), 2) : "—",
        tInRange ? "pass" : "info",
        "折减系数 ψT=" + fx(cfg.periodFactor, 2) + "、场地 Tg=" + fx(cfg.tg, 2) + "s；真 Tt/T1 待接入反应谱/模态特征值接口后自动实算");
    } else {
      pushItem("动力特性", "基本自振周期 T1 与周期比", "周期比", "JGJ 3 §4.3.17", "待接入模态/反应谱", "Tt/T1 ≤ " + fx(cfg.periodRatioLim, 2), "—", "info", "已预留 FrameLab.setModalSpectrum() 扩展接口");
    }

    // 10. 结构整体抗倾覆
    if (Mo > 1e-6 && Mr > 0) {
      var otOk = overturnRatio >= (cfg.overturnLim || 1.50) - 1e-6;
      pushItem("抗震与稳定", "结构整体抗倾覆 MR/MO", "", "JGJ 3 §12.1.7",
        "MR/MO=" + fx(overturnRatio, 2) + "（MR=" + fx(Mr, 0) + "/MO=" + fx(Mo, 0) + " kN·m）",
        "≥ " + fx(cfg.overturnLim || 1.50, 2),
        fx((cfg.overturnLim || 1.50) / Math.max(overturnRatio, 1e-6), 3),
        otOk ? "pass" : "fail",
        otOk ? "基底抗倾覆力矩充足，零应力区可控" : "抗倾覆安全系数偏低，建议加大基底跨度或设抗拔措施");
    } else {
      pushItem("抗震与稳定", "结构整体抗倾覆 MR/MO", "", "JGJ 3 §12.1.7", "无水平倾覆力矩", "≥ " + fx(cfg.overturnLim || 1.50, 2), "—", "info", "施加水平风/震荷载后自动计算");
    }

    // 11. 柱最大轴压比（七大比 #1）
    if (colCnt + braceCnt > 0) {
      var axOk = muNFailCnt === 0 && maxMuN <= muNLimUsed + 1e-6;
      pushItem("构件承载力", "柱/斜撑最大轴压比 μN,max", "轴压比", "GB 50011 §6.3.6",
        fx(maxMuN, 3) + (maxMuNMid != null ? "（M" + maxMuNMid + "，超限 " + muNFailCnt + " 根）" : ""),
        "≤ " + fx(muNLimUsed, 2) + "（" + (SEISMIC_LABELS[(designRes && designRes.seismicId) || cfg.frameSeismicGrade || "none"] || "非抗震") + "）",
        fx(maxMuN / Math.max(muNLimUsed, 1e-6), 3),
        axOk ? "pass" : "fail",
        axOk ? "全部竖向混凝土构件轴压比满足延性控制要求" : "存在 " + muNFailCnt + " 根柱轴压比超限，需增大柱截面或提高砼等级");
    } else {
      pushItem("构件承载力", "柱/斜撑最大轴压比 μN,max", "轴压比", "GB 50011 §6.3.6", "无混凝土柱/斜撑", "≤ " + fx(muNLimUsed, 2), "—", "info", "当前模型不含混凝土柱构件");
    }

    // 12. 全楼构件承载力/配筋/应力比
    if (designedMembers > 0) {
      var capFail = failedList.filter(function (f) { return /受弯|受剪|PMM|轴压比|η=|配筋率/.test(f.brief); }).length;
      pushItem("构件承载力", "全楼构件承载力 / 配筋 / 应力比", "", "GB 50010 / GB 50017",
        "已设计 " + designedMembers + " 根（通过 " + (designedMembers - capFail) + " / 承载力超限 " + capFail + " 根）" + (steelCnt ? "；钢最大η=" + fx(maxSteelEta, 2) : ""),
        "超限构件数 = 0（η≤1.00）",
        fx((designedMembers - capFail) / designedMembers * 100, 1) + "%",
        capFail === 0 ? "pass" : "fail",
        capFail === 0 ? "全部设计构件强度、配筋及压弯承载力满足要求" : "存在承载力超限构件，详见第 9 章超限杆件诊断表");
    } else {
      pushItem("构件承载力", "全楼构件承载力 / 配筋 / 应力比", "", "GB 50010 / GB 50017", "尚未执行设计", "超限构件数 = 0", "—", "info", "请先点击「开始设计」");
    }

    // 13. 正常使用极限状态（挠度与裂缝）
    if (beamCnt > 0) {
      var slsOk = deflFailCnt === 0 && crackFailCnt === 0;
      pushItem("正常使用", "混凝土梁挠度与裂缝宽度汇总", "", "GB 50010 §7.1 / §7.2",
        "最大 f/[f]=" + fx(maxDeflRatio, 2) + (maxDeflMid != null ? "(M" + maxDeflMid + ")" : "") + "；最大 w=" + fx(maxCrackMm, 3) + "mm" + (maxCrackMid != null ? "(M" + maxCrackMid + ")" : ""),
        "f/[f]≤1.00；w≤" + fx(maxCrackLim, 2) + "mm",
        fx(Math.max(maxDeflRatio, maxCrackLim > 0 ? maxCrackMm / maxCrackLim : 0), 3),
        slsOk ? "pass" : "fail",
        slsOk ? "全部混凝土梁挠度与最大裂缝宽度满足正常使用要求" : "挠度超限 " + deflFailCnt + " 根、裂缝超限 " + crackFailCnt + " 根");
    } else {
      pushItem("正常使用", "混凝土梁挠度与裂缝宽度汇总", "", "GB 50010 §7.1 / §7.2", "无混凝土受弯梁", "f≤[f]；w≤[w]", "—", "info", "当前模型不含混凝土梁构件");
    }

    // 14. 若已接入模态分析数据，自动追加有效质量参与系数控制项（JGJ 3 §5.1.13）
    if (modal.connected && modal.modes.length > 0) {
      var effOk = !!modal.effMassOk;
      var minEff = is3D ? Math.min(modal.cumMassX, modal.cumMassY) : modal.cumMassX;
      pushItem("动力特性", "振型有效质量参与系数 ΣM*", "", "JGJ 3 §5.1.13 / GB 50011 §5.2.2",
        "X向 " + fx(modal.cumMassX, 1) + "%" + (is3D ? (" / Y向 " + fx(modal.cumMassY, 1) + "%") : "") + "（共 " + modal.modes.length + " 阶）",
        "≥ " + fx(modal.effMassLim, 0) + "%",
        fx(modal.effMassLim / Math.max(minEff, 1e-6), 3),
        effOk ? "pass" : "fail",
        effOk ? "各主轴方向振型有效质量系数满足规范 90% 要求" : "有效质量参与系数不足 90%，请在总信息中增加计算振型个数");
    }

    // 汇总 YJK 七大比专表
    var sevenOrder = ["轴压比", "周期比", "位移比", "刚度比", "剪重比", "刚重比", "受剪承载力比"];
    var sevenRatios = sevenOrder.map(function (tag) {
      var it = items.filter(function (x) { return x.sevenTag === tag; })[0];
      return {
        tag: tag, value: it ? it.calcText : "—", limit: it ? it.limitText : "—",
        status: it ? it.status : "info", clause: it ? it.clause : ""
      };
    });

    var passItems = 0, failItems = 0, infoItems = 0;
    items.forEach(function (it) {
      if (it.status === "pass") { passItems++; }
      else if (it.status === "fail") { failItems++; }
      else { infoItems++; }
    });
    var overallOk = (failItems === 0 && failedCount === 0 && designedMembers > 0);
    var concVol = (designRes && designRes.concVol) || storyMatBuckets.reduce(function (a, b) { return a + b.totConc; }, 0);
    var rebarWt = (designRes && designRes.rebarWt) || storyMatBuckets.reduce(function (a, b) { return a + b.rebarKg; }, 0);
    var steelWt = (designRes && designRes.steelWt) || storyMatBuckets.reduce(function (a, b) { return a + b.steelKg; }, 0);

    // 第 11 章：结果合理性判断（静力外载-反力平衡、剪重比初筛、整体指标与构件超限汇总）
    var sanityBalance = (function () {
      // 优先复用第 8 章实算的各静力工况精确平衡数据（确保第 8 章与第 11 章完全一致，不受当前视图切换为反应谱/组合预览影响）
      if (equilibrium && equilibrium.length) {
        var pickEq = equilibrium.filter(function (e) { return e.caseId === "D"; })[0] || equilibrium[0];
        var worstEq = equilibrium[0];
        equilibrium.forEach(function (e) { if ((e.errPct || 0) > (worstEq.errPct || 0)) { worstEq = e; } });
        var repEq = (worstEq.errPct > 1.0) ? worstEq : pickEq;
        var errP = Number(repEq.errPct || 0);
        var stEq = errP > 5 ? "fail" : (errP > 1 ? "warn" : "ok");
        return {
          available: true,
          caseId: repEq.caseId,
          sumFx: Math.round((repEq.extFx || 0) * 100) / 100,
          sumFy: Math.round((repEq.extFy || 0) * 100) / 100,
          sumFz: Math.round((repEq.extFz || 0) * 100) / 100,
          rx: Math.round((repEq.rx || 0) * 100) / 100,
          ry: Math.round((repEq.ry || 0) * 100) / 100,
          rz: Math.round((repEq.rz || 0) * 100) / 100,
          errPct: Math.round(errP * 1000) / 1000,
          ok: stEq === "ok",
          status: stEq,
          note: stEq === "ok"
            ? ("各静力工况外载合力与支座总反力最大相对误差 " + fx(worstEq.errPct, 3) + "% ≤ 1.0%（" + repEq.label + "：Fz=" + fx(repEq.extFz, 1) + ", Rz=" + fx(repEq.rz, 1) + " kN），静力平衡良好")
            : ("外载合力与支座总反力偏差 " + fx(errP, 2) + "%（" + repEq.label + "，> 1%），请核查求解更新或数值奇异")
        };
      }
      if (args.loadBalance && args.loadBalance.available) {
        var lb = args.loadBalance;
        var stB = lb.errPct > 5 ? "fail" : (lb.errPct > 1 ? "warn" : "ok");
        return {
          available: true,
          sumFx: lb.sumFx, sumFy: lb.sumFy, sumFz: lb.sumFz,
          rx: lb.rx, ry: lb.ry, rz: lb.rz,
          errPct: lb.errPct,
          ok: stB === "ok",
          status: stB,
          note: stB === "ok"
            ? ("外载合力与支座总反力相对误差 " + fx(lb.errPct, 2) + "% ≤ 1.0%，静力平衡良好")
            : ("外载合力与支座总反力偏差 " + fx(lb.errPct, 2) + "%（> 1%），请核查求解更新或数值奇异")
        };
      }
      var refAna = (caseAnas && caseAnas.D && caseAnas.D.ok) ? caseAnas.D : (ana && ana.ok ? ana : null);
      if (refAna && refAna.reactions && typeof refAna.reactions === "object") {
        var rcObj = refAna.reactions;
        var rx = 0, ry = 0, rz = 0, fxSum = 0, fySum = 0, fzSum = 0, hasRc = false;
        if (rcObj.rx != null || rcObj.ry != null || rcObj.rz != null || rcObj.extFz != null) {
          hasRc = true;
          rx = Number(rcObj.rx || 0); ry = Number(rcObj.ry || 0); rz = Number(rcObj.rz || 0);
          fxSum = Number(rcObj.extFx || 0); fySum = Number(rcObj.extFy || 0); fzSum = Number(rcObj.extFz || 0);
        } else {
          var byNd = rcObj.byNode || rcObj;
          Object.keys(byNd).forEach(function (k) {
            var r = byNd[k];
            if (!r || typeof r !== "object") { return; }
            if (r.rx == null && r.ry == null && r.rz == null && r.fx == null && r.fy == null && r.fz == null) { return; }
            hasRc = true;
            rx += Number(r.rx != null ? r.rx : (r.fx || 0));
            ry += Number(r.ry != null ? r.ry : (r.fy || 0));
            rz += Number(r.rz != null ? r.rz : (r.fz != null ? r.fz : (hasZ ? 0 : (r.ry || r.fy || 0))));
          });
          fzSum = (refAna === (caseAnas && caseAnas.D)) ? (-totalD) : (-(totalD + totalL));
        }
        if (hasRc) {
          var fN = Math.hypot(fxSum, fySum, fzSum), rN = Math.hypot(rx, ry, rz);
          var resN = Math.hypot(fxSum + rx, fySum + ry, fzSum + rz);
          var denom = Math.max(1, fN, rN);
          var errPct = resN / denom * 100;
          var stB2 = errPct > 5 ? "fail" : (errPct > 1 ? "warn" : "ok");
          return {
            available: true,
            sumFx: Math.round(fxSum * 100) / 100, sumFy: Math.round(fySum * 100) / 100, sumFz: Math.round(fzSum * 100) / 100,
            rx: Math.round(rx * 100) / 100, ry: Math.round(ry * 100) / 100, rz: Math.round(rz * 100) / 100,
            errPct: Math.round(errPct * 1000) / 1000,
            ok: stB2 === "ok",
            status: stB2,
            note: stB2 === "ok"
              ? ("竖向外载与基底总反力相对误差 " + fx(errPct, 2) + "% ≤ 1.0%，静力平衡良好")
              : ("竖向外载与基底总反力偏差 " + fx(errPct, 2) + "%（> 1%），请核查支座反力或模型收敛性")
          };
        }
      }
      return {
        available: false, sumFx: 0, sumFy: 0, sumFz: 0, rx: 0, ry: 0, rz: 0,
        errPct: null, ok: true, status: "info",
        note: "当前尚未获取静力求解支座反力，求解后自动核验外载与反力平衡"
      };
    })();

    var sanityShearWeight = (function () {
      var totG = Math.abs(totalG || (totalD + 0.5 * totalL));
      var latV = 0, latSrc = "—";
      function sumAbsArr(arr) {
        var s = 0;
        for (var i = 0; i < (arr || []).length; i++) { s += arr[i] || 0; }
        return Math.abs(s);
      }
      var mDirs = (modal && modal.directions) || {};
      var vWx = sumAbsArr(latWx && latWx.fx);
      var vWy = sumAbsArr(latWy && latWy.fy);
      var vEx = Math.max(sumAbsArr(latEx && latEx.fx), Math.abs((mDirs.Ex && mDirs.Ex.baseShear) || 0));
      var vEy = Math.max(sumAbsArr(latEy && latEy.fy), Math.abs((mDirs.Ey && mDirs.Ey.baseShear) || 0));
      var cands = [
        { k: "Wx", v: vWx },
        { k: "Wy", v: vWy },
        { k: "Ex", v: vEx },
        { k: "Ey", v: vEy }
      ];
      cands.forEach(function (c) { if (c.v > latV) { latV = c.v; latSrc = c.k; } });
      if (totG <= 10 || latV <= 1e-6) {
        return {
          available: false, totGrav: Math.round(totG * 100) / 100, latV: Math.round(latV * 100) / 100,
          latSrc: latSrc, ratioPct: null, ok: true, status: "info",
          note: "尚无水平风/地震剪力或重力代表值过小，未执行剪重比常规区间初筛"
        };
      }
      var pct = (latV / totG) * 100;
      var okSW = (pct >= 0.2 && pct <= 40.0);
      return {
        available: true,
        totGrav: Math.round(totG * 100) / 100,
        latV: Math.round(latV * 100) / 100,
        latSrc: latSrc,
        ratioPct: Math.round(pct * 100) / 100,
        ok: okSW,
        status: okSW ? "ok" : "warn",
        note: okSW
          ? ("最大基底水平剪力(" + latSrc + "=" + fx(latV, 1) + " kN) 与重力代表值(" + fx(totG, 1) + " kN) 之比为 " + fx(pct, 2) + "%，位于 0.2%~40% 常规合理区间")
          : ("最大基底水平剪力(" + latSrc + "=" + fx(latV, 1) + " kN) 与重力代表值(" + fx(totG, 1) + " kN) 之比为 " + fx(pct, 2) + "%，超出 0.2%~40% 常规区间，请核查风/地震参数或荷载单位")
      };
    })();

    var sanityOverlimits = (function () {
      var failItemsList = items.filter(function (it) { return it.status === "fail"; });
      var okOL = failItemsList.length === 0 && failedCount === 0;
      return {
        failItemCount: failItemsList.length,
        failMemberCount: failedCount,
        failItems: failItemsList.map(function (it) { return { name: it.name, calcText: it.calcText, limitText: it.limitText, clause: it.clause }; }),
        ok: okOL,
        status: okOL ? "ok" : "fail",
        note: okOL
          ? "全部已校核整体控制指标及构件配筋均无超限项"
          : ("检出 " + failItemsList.length + " 项整体指标超限、" + failedCount + " 根构件设计超限，需结合前序章节定位调整")
      };
    })();

    var sanityChecks = {
      balance: sanityBalance,
      shearWeight: sanityShearWeight,
      overlimits: sanityOverlimits,
      ok: sanityBalance.ok && sanityShearWeight.ok && sanityOverlimits.ok
    };

    // 顺风向风振舒适度估算（高规 JGJ 3 §3.7.6：按 10年/100年风压、基本周期 T1 与阻尼比估算顶点峰值加速度）
    var windComfort = (function () {
      var w100 = Number(cfg.windW0_100) || (Number(cfg.windW0) || 0.40) * 1.15;
      var w10 = (Number(cfg.windW0) || 0.40) * 0.70;
      var lim = Number(cfg.windComfortLim) || 0.25;
      var T1c = Math.max(0.08, (modal && modal.T1red) || (modal && modal.T1) || (0.08 * Math.max(1, nStories)));
      var damp = Math.max(0.01, Number(cfg.windDamping) || 0.05);
      var massTotT = Math.max(10, (totalG || 100) / 9.81);
      var areaWind = Math.max(10, Math.max(Bx || 6, By || 6) * Math.max(3, H || 3));
      // 简化脉动风响应峰值加速度 (m/s^2)
      var aMax = (0.35 * w10 * areaWind / (massTotT * Math.sqrt(damp))) * Math.min(2.5, Math.pow(T1c, 0.7));
      var ok = aMax <= lim + 1e-9;
      return { w10: w10, w100: w100, aMax: aMax, lim: lim, ok: ok, embedFloor: Math.max(1, Number(cfg.embedFloor) || 1) };
    })();
    if (H >= 10) {
      items.push({
        index: items.length + 1,
        category: "风振舒适度",
        name: "顶点顺风向风振峰值加速度 (10年重现期)",
        calcText: "a_max = " + windComfort.aMax.toFixed(3) + " m/s² (w0,100=" + windComfort.w100.toFixed(2) + " kN/m²)",
        limitText: "≤ " + windComfort.lim.toFixed(2) + " m/s²",
        ratioText: (windComfort.aMax / windComfort.lim).toFixed(2),
        status: windComfort.ok ? "ok" : "fail",
        clause: "JGJ 3 §3.7.6"
      });
    }

    // ==================== 门式刚架（轻型房屋钢结构）专项指标评判分支 ====================
    var isPortalMode = !!(
      sys.isPortal ||
      cfg.structSys === "portal_frame" ||
      cfg.presetMode === "portal" ||
      (cfg.codeSteel === "GB51022-2015" &&
        !areas.some(function (a) { return a && a.etype === "wall"; }) &&
        members.length > 0 &&
        members.every(function (m) { var mt = memMat[m.id]; return !mt || isSteelLabel(mt.label); }) &&
        !(storyMeta && storyMeta.stories && storyMeta.stories.length >= 2))
    );

    if (isPortalMode) {
      var portalData = (function () {
        function taperedArea(sec) {
          if (!sec) { return 0.01; }
          var a1 = sectionArea(sec);
          if (sec.hEnd != null && Math.abs(sec.hEnd - (sec.h || 0)) > 1e-6) {
            var sEnd = Object.assign({}, sec, { h: sec.hEnd });
            if (sec.bEnd != null) { sEnd.b = sec.bEnd; }
            return 0.5 * (a1 + sectionArea(sEnd));
          }
          return a1;
        }
        function fmtSecPortal(sec) {
          if (!sec) { return "—"; }
          var h1 = Math.round((sec.h || 0.4) * 1000);
          var h2 = sec.hEnd != null ? Math.round(sec.hEnd * 1000) : h1;
          var b1 = Math.round((sec.b || 0.2) * 1000);
          var tw = Math.round((sec.tw || 0.008) * 1000);
          var tf = Math.round((sec.tf || 0.012) * 1000);
          if (sec.type === "I" || sec.type === "H") {
            return (h1 !== h2 ? ("H(" + h1 + "~" + h2 + ")") : ("H" + h1)) + "×" + b1 + "×" + tw + "×" + tf;
          }
          return sectionText(sec);
        }
        function extractLocalInfo(r) {
          var webText = "—", flgText = "—", webRatio = 0, flgRatio = 0, webVal = 0, webLim = 0, flgVal = 0, flgLim = 0, secClass = "—", postBuck = false;
          var zs = (r && r.zones) || [];
          for (var zi = 0; zi < zs.length; zi++) {
            var loc = (zs[zi] && zs[zi].tbRes && zs[zi].tbRes.local) || null;
            if (!loc) { continue; }
            if (loc.postBucklingUsed) { postBuck = true; }
            if (loc.secClass && secClass === "—") { secClass = loc.secClass; }
            (loc.items || []).forEach(function (it) {
              if (!it) { return; }
              var nm = String(it.name || it.label || it.part || "");
              var val = isFinite(it.val) ? Number(it.val) : (isFinite(it.slend) ? Number(it.slend) : 0);
              var lim = isFinite(it.lim) ? Number(it.lim) : (isFinite(it.limit) ? Number(it.limit) : 0);
              var rat = (lim > 1e-9 && val > 0) ? (val / lim) : 0;
              if (nm.indexOf("腹板") >= 0) {
                if (rat >= webRatio) { webRatio = rat; webVal = val; webLim = lim; webText = fx(val, 1) + "/" + fx(lim, 1); }
              } else if (nm.indexOf("翼缘") >= 0) {
                if (rat >= flgRatio) { flgRatio = rat; flgVal = val; flgLim = lim; flgText = fx(val, 1) + "/" + fx(lim, 1); }
              }
            });
          }
          if (webText === "—" && flgText === "—" && r && r.memberSlendRes && r.memberSlendRes.local) {
            var locM = r.memberSlendRes.local;
            secClass = locM.secClass || secClass;
            postBuck = !!locM.postBucklingUsed;
            (locM.items || []).forEach(function (it) {
              if (!it) { return; }
              var nm = String(it.name || it.label || it.part || "");
              var val = isFinite(it.val) ? Number(it.val) : (isFinite(it.slend) ? Number(it.slend) : 0);
              var lim = isFinite(it.lim) ? Number(it.lim) : (isFinite(it.limit) ? Number(it.limit) : 0);
              if (nm.indexOf("腹板") >= 0) { webVal = val; webLim = lim; webRatio = lim > 1e-9 ? val / lim : 0; webText = fx(val, 1) + "/" + fx(lim, 1); }
              else if (nm.indexOf("翼缘") >= 0) { flgVal = val; flgLim = lim; flgRatio = lim > 1e-9 ? val / lim : 0; flgText = fx(val, 1) + "/" + fx(lim, 1); }
            });
          }
          return { webText: webText, flgText: flgText, webRatio: webRatio, flgRatio: flgRatio, webVal: webVal, webLim: webLim, flgVal: flgVal, flgLim: flgLim, secClass: secClass, postBuck: postBuck };
        }

        // 1) 支座节点、构件角色与几何特征识别（避免把屋脊节点误判为第二层）
        var baseNodeSet = {};
        nodes.forEach(function (nd) {
          var bc = nd.bc || {};
          var isVertSup = hasZ ? !!bc.uz : !!(bc.uy || bc.uz);
          if (isVertSup || Math.abs(nodeZ(nd, hasZ) - minZ) <= 0.15) {
            baseNodeSet[nd.id] = true;
          }
        });
        var baseNodeIds = Object.keys(baseNodeSet).map(function (k) { return nodesMap[k] ? nodesMap[k].id : k; })
          .sort(function (a, b) {
            var nA = nodesMap[a], nB = nodesMap[b];
            return ((nA ? nA.x : 0) - (nB ? nB.x : 0)) || (nodeY(nA, hasZ) - nodeY(nB, hasZ));
          });

        var memRoleMap = {};
        var eaveNodeSet = {};
        var rafterNodeSet = {};
        var colLineXs = [];
        var catWeightKg = { outerCol: 0, innerCol: 0, rockerCol: 0, rafter: 0, brace: 0 };
        var catCount = { outerCol: 0, innerCol: 0, rockerCol: 0, rafter: 0, brace: 0 };
        var colList = [], beamList = [], braceList = [];
        var maxWebVal = 0, maxWebLim = 0, maxFlgVal = 0, maxFlgLim = 0, webRatioMax = 0, flgRatioMax = 0, anyPostBuck = false;
        var totalSteelKg = 0;

        members.forEach(function (m) {
          var A = nodesMap[m.a], B = nodesMap[m.b];
          if (!A || !B) { return; }
          var xA = A.x || 0, yA = nodeY(A, hasZ), zA = nodeZ(A, hasZ);
          var xB = B.x || 0, yB = nodeY(B, hasZ), zB = nodeZ(B, hasZ);
          var dx = xB - xA, dy = yB - yA, dz = zB - zA;
          var dxy = Math.hypot(dx, dy);
          var L = m.L || Math.hypot(dx, dy, dz);
          var r = (designRes && designRes.members) ? designRes.members[m.id] : null;
          var isColGeom = (m.type === "col") || (Math.abs(dz) > Math.max(dxy, 1e-6) * 1.5);
          var isBraceGeom = (m.type === "brace") || (!isColGeom && Math.abs(dz) > Math.max(dxy, 1e-6) * 0.45 && (baseNodeSet[m.a] || baseNodeSet[m.b]));
          var cat = "rafter", role = "斜梁";
          if (isBraceGeom) {
            cat = "brace"; role = "支撑/系杆";
          } else if (isColGeom) {
            var xMid = 0.5 * (xA + xB);
            var isOuter = (Math.abs(xMid - minX) <= 0.25) || (Math.abs(xMid - maxX) <= 0.25);
            var elInfo = (r && r.effLen) || {};
            var relA = !!(m.relStart || (m.releases && (m.releases.start || m.releases.a)));
            var relB = !!(m.relEnd || (m.releases && (m.releases.end || m.releases.b)));
            var clsLbl = String((r && r.cls && r.cls.label) || "");
            var isRocker = (clsLbl.indexOf("摇摆") >= 0) || !!elInfo.mechanism || (relA && relB) ||
              (!isOuter && ((baseNodeSet[m.a] && !((A.bc && (A.bc.rz || A.bc.ry))) && relB) || (baseNodeSet[m.b] && !((B.bc && (B.bc.rz || B.bc.ry))) && relA)));
            if (isRocker) { cat = "rockerCol"; role = "摇摆柱"; }
            else if (isOuter) { cat = "outerCol"; role = "边柱"; }
            else { cat = "innerCol"; role = "中柱"; }
            var topNd = zA >= zB ? A : B;
            if (!isRocker) { eaveNodeSet[topNd.id] = true; }
            colLineXs.push(xMid);
          } else {
            rafterNodeSet[m.a] = true;
            rafterNodeSet[m.b] = true;
          }
          memRoleMap[m.id] = { cat: cat, role: role };
          catCount[cat]++;

          var sec = memSec[m.id] || (r && r.sec) || null;
          var kg = taperedArea(sec) * L * 7850;
          catWeightKg[cat] += kg;
          totalSteelKg += kg;

          if (!r) { return; }
          var locInfo = extractLocalInfo(r);
          if (locInfo.postBuck) { anyPostBuck = true; }
          if (locInfo.webRatio > webRatioMax) { webRatioMax = locInfo.webRatio; maxWebVal = locInfo.webVal; maxWebLim = locInfo.webLim; }
          if (locInfo.flgRatio > flgRatioMax) { flgRatioMax = locInfo.flgRatio; maxFlgVal = locInfo.flgVal; maxFlgLim = locInfo.flgLim; }
          var sl = (r.memberSlendRes && r.memberSlendRes.slender) || r.slender || {};
          var el = r.effLen || {};
          var matLb = r.mat || (memMat[m.id] && memMat[m.id].label) || "Q355";
          var rec = {
            mid: m.id, cat: cat, role: role, mat: matLb,
            secText: fmtSecPortal(sec), L: L,
            etaStrength: Number(r.etaStrength || 0),
            etaStabIn: Number(r.etaStabIn || 0),
            etaStabOut: Number(r.etaStabOut || 0),
            etaStab: Number(r.etaStab || 0),
            ratio: Number(r.ratio || 0),
            strengthOk: r.strengthOk !== false,
            stabOk: r.stabOk !== false,
            localOk: r.localOk !== false,
            lamX: Number(sl.lamX || 0),
            lamY: Number(sl.lamY || sl.lamYZ || 0),
            lamMax: Number(sl.lamMax || 0),
            lamLim: Number(sl.lamLim || r.lamLim || 180),
            lamOk: sl.ok !== false,
            muX: isFinite(el.muX) ? Number(el.muX) : null,
            muY: isFinite(el.muY) ? Number(el.muY) : null,
            l0x: isFinite(el.l0x) ? Number(el.l0x) : null,
            l0y: isFinite(el.l0y) ? Number(el.l0y) : null,
            method: el.method || "",
            Pcr: isFinite(el.Pcr) ? Number(el.Pcr) : null,
            rockerCountA06: el.rockerCountA06 || 0,
            rockerEtaA06: isFinite(el.rockerEtaA06) ? Number(el.rockerEtaA06) : 1.0,
            webText: locInfo.webText, flgText: locInfo.flgText,
            webRatio: locInfo.webRatio, flgRatio: locInfo.flgRatio,
            secClass: locInfo.secClass,
            ok: !!r.ok,
            brief: memberFailBrief(r)
          };
          if (cat === "rafter") { beamList.push(rec); }
          else if (cat === "brace") { braceList.push(rec); }
          else { colList.push(rec); }
        });

        // 柱轴线聚合并计算跨度序列
        colLineXs.sort(function (a, b) { return a - b; });
        var uniqColXs = [];
        colLineXs.forEach(function (xv) {
          if (!uniqColXs.length || Math.abs(xv - uniqColXs[uniqColXs.length - 1]) > 0.35) { uniqColXs.push(xv); }
        });
        var spans = [];
        for (var si = 1; si < uniqColXs.length; si++) { spans.push(uniqColXs[si] - uniqColXs[si - 1]); }
        if (!spans.length && Bx > 0.5) { spans.push(Bx); }
        var totalSpan = spans.reduce(function (a, b) { return a + b; }, 0) || Bx;
        var maxSpan = spans.length ? Math.max.apply(null, spans) : Bx;

        var eaveNodeIds = Object.keys(eaveNodeSet).map(function (k) { return nodesMap[k] ? nodesMap[k].id : k; });
        var rafterNodeIds = Object.keys(rafterNodeSet).map(function (k) { return nodesMap[k] ? nodesMap[k].id : k; });
        var eaveZs = eaveNodeIds.map(function (nid) { return nodeZ(nodesMap[nid], hasZ) - minZ; });
        var H_eave = eaveZs.length ? Math.max.apply(null, eaveZs) : H;
        var H_ridge = H;
        var slope = (maxSpan > 0.5 && H_ridge > H_eave) ? ((H_ridge - H_eave) / (maxSpan * 0.5)) : 0;

        // 2) GB 51022 表 3.3.1：柱顶水平位移角验算（分工况 + SLS-k 标准组合）
        var driftLimDen = Math.max(20, Number(cfg.driftLimDen) || 60);
        var driftAllowMm = H_eave > 1e-6 ? (H_eave * 1000 / driftLimDen) : 0;
        var eaveDriftRows = [];
        function evalEaveDrift(oneAna, cid, label, axis) {
          if (!oneAna || !oneAna.u || !oneAna.idx || !eaveNodeIds.length) { return null; }
          var st = (oneAna.all && oneAna.all.length && oneAna.u.length >= oneAna.all.length * 6 - 1e-9) ? 6 : 3;
          var comp = (axis === "y" && st === 6) ? 1 : 0;
          var maxDisp = 0, maxNid = null;
          eaveNodeIds.forEach(function (nid) {
            var gi = oneAna.idx[nid];
            if (gi === undefined) { return; }
            var v = Math.abs(oneAna.u[st * gi + comp] || 0);
            if (v >= maxDisp) { maxDisp = v; maxNid = nid; }
          });
          var mm = maxDisp * 1000;
          var ratio = H_eave > 1e-6 ? (maxDisp / H_eave) : 0;
          var den = ratio > 1e-9 ? Math.round(1 / ratio) : 0;
          var ok = driftAllowMm <= 0 || mm <= driftAllowMm + 1e-6;
          return { cid: cid, label: label, axis: axis, nodeId: maxNid, dispMm: mm, ratio: ratio, den: den, allowMm: driftAllowMm, limDen: driftLimDen, ok: ok, util: driftAllowMm > 0 ? (mm / driftAllowMm) : 0 };
        }
        var latOrder = ["WxL", "WxR", "Wx", "Wy", "Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-"];
        latOrder.forEach(function (cid) {
          if (!caseAnas[cid]) { return; }
          var ax = (cid === "Wy" || cid === "Ey" || cid === "Ey+" || cid === "Ey-") ? "y" : "x";
          var lblMap = { WxL: "左风 WxL", WxR: "右风 WxR", Wx: "X向风 Wx", Wy: "Y向风 Wy", Ex: "X向地震 Ex", Ey: "Y向地震 Ey" };
          var row = evalEaveDrift(caseAnas[cid], cid, lblMap[cid] || cid, ax);
          if (row) { eaveDriftRows.push(row); }
        });
        if (!eaveDriftRows.length && caseAnas.D) {
          var rowD = evalEaveDrift(caseAnas.D, "D", "恒载 D (水平分量)", "x");
          if (rowD) { eaveDriftRows.push(rowD); }
        }
        if (!eaveDriftRows.length && ana) {
          var rowA = evalEaveDrift(ana, "CUR", "当前工况", "x");
          if (rowA) { eaveDriftRows.push(rowA); }
        }
        // 也核查含水平力的 SLS-k 标准组合
        if (lcMod && combos && combos.length && Object.keys(caseAnas).length) {
          var combineDispFnP = lcMod.combineDisplacements || lcMod.combineAnas;
          var bufP = (ana && ana.u) ? new Float64Array(ana.u.length) : null;
          var bestComboDrift = null;
          combos.forEach(function (cb) {
            if (!cb || cb.enabled === false || cb.category !== "SLS-k") { return; }
            var cf = cb.factors || {};
            var hasLat = Object.keys(cf).some(function (k) { return /^(Wx|Wy|Ex|Ey)/.test(k) && Math.abs(cf[k] || 0) > 0; });
            if (!hasLat) { return; }
            var cAna = combineDispFnP(caseAnas, cf, ana, bufP);
            var ax = Object.keys(cf).some(function (k) { return /^(Wy|Ey)/.test(k) && Math.abs(cf[k] || 0) > 0; }) &&
              !Object.keys(cf).some(function (k) { return /^(Wx|Ex)/.test(k) && Math.abs(cf[k] || 0) > 0; }) ? "y" : "x";
            var rw = evalEaveDrift(cAna, cb.id || cb.name, "组合 " + (cb.name || cb.id), ax);
            if (rw && (!bestComboDrift || rw.dispMm > bestComboDrift.dispMm)) { bestComboDrift = rw; }
          });
          if (bestComboDrift && bestComboDrift.dispMm > 0.01) { eaveDriftRows.push(bestComboDrift); }
        }
        var maxEaveDrift = eaveDriftRows.reduce(function (best, r) { return (!best || r.dispMm > best.dispMm) ? r : best; }, null);

        // 3) GB 51022 表 3.3.2：斜梁/屋脊竖向挠度验算（相对于檐口平均竖向沉降）
        var deflLimDen = Math.max(50, Number(cfg.deflLimDen) || 180);
        var deflAllowMm = maxSpan > 1e-6 ? (maxSpan * 1000 / deflLimDen) : 0;
        var rafterDeflRows = [];
        function evalRafterDefl(oneAna, cid, label) {
          if (!oneAna || !oneAna.u || !oneAna.idx || !rafterNodeIds.length) { return null; }
          var st = (oneAna.all && oneAna.all.length && oneAna.u.length >= oneAna.all.length * 6 - 1e-9) ? 6 : 3;
          var zComp = hasZ ? 2 : 1;
          var eaveZAvg = 0, eaveCnt = 0;
          eaveNodeIds.forEach(function (nid) {
            var gi = oneAna.idx[nid];
            if (gi !== undefined) { eaveZAvg += (oneAna.u[st * gi + zComp] || 0); eaveCnt++; }
          });
          if (eaveCnt > 0) { eaveZAvg /= eaveCnt; }
          var maxDefl = 0, maxNid = null;
          rafterNodeIds.forEach(function (nid) {
            if (eaveNodeSet[nid]) { return; }
            var gi = oneAna.idx[nid];
            if (gi === undefined) { return; }
            var rel = Math.abs((oneAna.u[st * gi + zComp] || 0) - eaveZAvg);
            if (rel >= maxDefl) { maxDefl = rel; maxNid = nid; }
          });
          // 若无独立屋脊节点，则直接取梁节点相对差
          if (maxNid == null) {
            rafterNodeIds.forEach(function (nid) {
              var gi = oneAna.idx[nid];
              if (gi === undefined) { return; }
              var rel = Math.abs((oneAna.u[st * gi + zComp] || 0) - eaveZAvg);
              if (rel >= maxDefl) { maxDefl = rel; maxNid = nid; }
            });
          }
          var mm = maxDefl * 1000;
          var ratio = maxSpan > 1e-6 ? (maxDefl / maxSpan) : 0;
          var den = ratio > 1e-9 ? Math.round(1 / ratio) : 0;
          return { cid: cid, label: label, nodeId: maxNid, deflMm: mm, ratio: ratio, den: den, allowMm: deflAllowMm, limDen: deflLimDen, ok: deflAllowMm <= 0 || mm <= deflAllowMm + 1e-6, util: deflAllowMm > 0 ? (mm / deflAllowMm) : 0 };
        }
        var gravCases = ["D", "L", "S1", "S2", "S3", "S4"];
        gravCases.forEach(function (cid) {
          if (!caseAnas[cid]) { return; }
          var lblMap = { D: "恒载 D", L: "活载 L", S1: "均匀雪 S1", S2: "左不均雪 S2", S3: "右不均雪 S3", S4: "谷线雪 S4" };
          var rw = evalRafterDefl(caseAnas[cid], cid, lblMap[cid] || cid);
          if (rw) { rafterDeflRows.push(rw); }
        });
        if (lcMod && combos && combos.length && Object.keys(caseAnas).length) {
          var combineDFn = lcMod.combineDisplacements || lcMod.combineAnas;
          var bufD = (ana && ana.u) ? new Float64Array(ana.u.length) : null;
          var bestGravCombo = null;
          combos.forEach(function (cb) {
            if (!cb || cb.enabled === false || cb.category !== "SLS-k") { return; }
            var cf = cb.factors || {};
            var hasG = (Math.abs(cf.D || 0) + Math.abs(cf.L || 0) + Math.abs(cf.S1 || 0) + Math.abs(cf.S2 || 0) + Math.abs(cf.S3 || 0) + Math.abs(cf.S4 || 0)) > 0;
            if (!hasG) { return; }
            var cAna = combineDFn(caseAnas, cf, ana, bufD);
            var rw = evalRafterDefl(cAna, cb.id || cb.name, "组合 " + (cb.name || cb.id));
            if (rw && (!bestGravCombo || rw.deflMm > bestGravCombo.deflMm)) { bestGravCombo = rw; }
          });
          if (bestGravCombo) { rafterDeflRows.push(bestGravCombo); }
        }
        if (!rafterDeflRows.length && ana) {
          var rwA = evalRafterDefl(ana, "CUR", "当前工况");
          if (rwA) { rafterDeflRows.push(rwA); }
        }
        var maxRafterDefl = rafterDeflRows.reduce(function (best, r) { return (!best || r.deflMm > best.deflMm) ? r : best; }, null);

        // 4) 柱脚反力包络（精确读取 solver.js reactions.byNode）
        var rxnCases = [];
        var rxnByNode = {};
        baseNodeIds.forEach(function (nid) { rxnByNode[nid] = { nodeId: nid, x: nodesMap[nid] ? nodesMap[nid].x : 0, y: nodesMap[nid] ? nodeY(nodesMap[nid], hasZ) : 0, byCase: {} }; });
        var maxComp = 0, maxCompInfo = null;
        var maxUplift = 0, maxUpliftInfo = null;
        var maxShear = 0, maxShearInfo = null;
        var maxMoment = 0, maxMomentInfo = null;
        var caseKeys = Object.keys(caseAnas || {});
        function ingestRxnCase(cid, oneAna) {
          if (!oneAna || oneAna.isSpectrum || !oneAna.reactions || !oneAna.reactions.byNode) { return; }
          var bn = oneAna.reactions.byNode;
          var hasAny = false;
          baseNodeIds.forEach(function (nid) {
            var rc = bn[nid];
            if (!rc) { return; }
            hasAny = true;
            var rx = Number(rc.rx || 0), ry = Number(rc.ry || 0), rz = Number(rc.rz || 0);
            var rmx = Number(rc.rmx || 0), rmy = Number(rc.rmy || 0), rmz = Number(rc.rmz || 0);
            var rVert = hasZ ? rz : ry;
            var rShear = hasZ ? Math.hypot(rx, ry) : Math.abs(rx);
            var rMoment = hasZ ? Math.max(Math.abs(rmx), Math.abs(rmy)) : Math.abs(rmz);
            var rMomentSigned = hasZ ? (Math.abs(rmy) >= Math.abs(rmx) ? rmy : rmx) : rmz;
            rxnByNode[nid].byCase[cid] = { rx: rx, ry: ry, rz: rVert, rmx: rmx, rmy: rmy, rmz: rMomentSigned, rShear: rShear };
            if (rVert > maxComp) { maxComp = rVert; maxCompInfo = { nid: nid, cid: cid, val: rVert }; }
            if (rVert < maxUplift) { maxUplift = rVert; maxUpliftInfo = { nid: nid, cid: cid, val: rVert }; }
            if (rShear > maxShear) { maxShear = rShear; maxShearInfo = { nid: nid, cid: cid, val: rShear }; }
            if (rMoment > maxMoment) { maxMoment = rMoment; maxMomentInfo = { nid: nid, cid: cid, val: rMoment }; }
          });
          if (hasAny) { rxnCases.push(cid); }
        }
        if (caseKeys.length) {
          caseKeys.forEach(function (cid) { ingestRxnCase(cid, caseAnas[cid]); });
        } else if (ana) {
          ingestRxnCase("CUR", ana);
        }
        var rxnNodeRows = baseNodeIds.map(function (nid) { return rxnByNode[nid]; });

        // 5) 钢柱 / 钢梁控制包络汇总
        function maxOf(arr, fn) {
          var best = 0, mid = null;
          arr.forEach(function (x) { var v = fn(x); if (v > best) { best = v; mid = x.mid; } });
          return { val: best, mid: mid };
        }
        var colStrMax = maxOf(colList, function (x) { return x.etaStrength; });
        var colInMax = maxOf(colList, function (x) { return x.etaStabIn; });
        var colOutMax = maxOf(colList, function (x) { return x.etaStabOut; });
        var colLamMax = maxOf(colList, function (x) { return x.lamMax; });
        var colLamLim = colList.length ? colList[0].lamLim : 180;
        var colLamAllOk = colList.every(function (x) { return x.lamOk; });
        var colFailCnt = colList.filter(function (x) { return !x.ok; }).length;
        var beamStrMax = maxOf(beamList, function (x) { return x.etaStrength; });
        var beamInMax = maxOf(beamList, function (x) { return x.etaStabIn; });
        var beamOutMax = maxOf(beamList, function (x) { return x.etaStabOut; });
        var beamFailCnt = beamList.filter(function (x) { return !x.ok; }).length;
        var braceFailCnt = braceList.filter(function (x) { return !x.ok; }).length;

        // 6) 整体稳定与二阶效应信息
        var inPlaneMethod = (designRes && designRes.inPlaneMethod) || "gb51022_a08";
        var methodLabels = {
          gb50017_e: "GB 50017 附录 E 框架柱计算长度系数法（K1/K2 白盒超越方程）",
          gb51022_a08: "GB 51022 附录 A.0.8 整体侧向刚度法",
          gb51022_a: "GB 51022 附录 A.0.2~A.0.6 查表/摇摆放大法",
          buckling: "2D/3D 弹性特征值屈曲模态反算法",
          second_order_elastic: "GB 50017 §5.4 二阶弹性分析法（假想力+P-Δ+计算长度法）",
          direct_elastic: "GB 50017 §5.5 直接分析法 DAM-E（假想力+二阶刚度+μ=1.0）"
        };
        var a08 = (designRes && designRes.a08Summary) || null;
        var buck = (designRes && designRes.bucklingSummary) || null;
        var so = (designRes && designRes.secondOrder) || null;

        // 7) 抗震专项核查（GB 51022 §4.4 / §3.4.3 / GB 50011）
        var seiIntNum = parseFloat(cfg.seismicIntensity || "0") || 0;
        var needVertSeis = seiIntNum >= 8;
        var vertSeisPct = seiIntNum >= 9 ? 20 : (seiIntNum >= 8 ? 10 : 0);
        var hasSeisCombo = combos.some(function (cb) { return cb && cb.enabled !== false && cb.seismic; });
        var hasBaseShearEx = !!(latEx.hasAny || (modal.directions && modal.directions.Ex && modal.directions.Ex.baseShear));
        var baseShearEx = Math.max(
          (latEx.fx || []).reduce(function (a, b) { return a + Math.abs(b || 0); }, 0),
          Math.abs((modal.directions && modal.directions.Ex && modal.directions.Ex.baseShear) || 0)
        );
        var baseShearRatioPct = (totalG > 1 && baseShearEx > 1e-6) ? (baseShearEx / totalG * 100) : 0;
        var seiColLamLim = 150;
        var seiLamOk = !hasSeisCombo || colLamMax.val <= seiColLamLim + 1e-6;
        var seiOk = (!needVertSeis || !!cfg.vertSeismic) && seiLamOk;

        // 8) 分项用钢量统计（2D 门刚默认按 6.0m 柱距折算参考面积，并明确标注）
        var refSpacing = is3D ? By : 6.0;
        var refArea = Math.max(1, totalSpan * refSpacing);
        var steelBreakdown = [
          { key: "outerCol", label: "刚架边柱", count: catCount.outerCol, kg: catWeightKg.outerCol },
          { key: "innerCol", label: "刚架中柱", count: catCount.innerCol, kg: catWeightKg.innerCol },
          { key: "rockerCol", label: "摇摆柱", count: catCount.rockerCol, kg: catWeightKg.rockerCol },
          { key: "rafter", label: "屋面斜梁", count: catCount.rafter, kg: catWeightKg.rafter },
          { key: "brace", label: "支撑 / 系杆", count: catCount.brace, kg: catWeightKg.brace }
        ].filter(function (x) { return x.count > 0 || x.kg > 0; }).map(function (x) {
          return Object.assign({}, x, {
            ton: x.kg / 1000,
            pct: totalSteelKg > 1e-6 ? (x.kg / totalSteelKg * 100) : 0,
            kgPerM2: x.kg / refArea
          });
        });

        return {
          spans: spans, totalSpan: totalSpan, maxSpan: maxSpan,
          H_eave: H_eave, H_ridge: H_ridge, slope: slope,
          refSpacing: refSpacing, refArea: refArea, isRefSpacing: !is3D,
          baseNodeIds: baseNodeIds, eaveNodeIds: eaveNodeIds,
          driftLimDen: driftLimDen, driftAllowMm: driftAllowMm, eaveDriftRows: eaveDriftRows, maxEaveDrift: maxEaveDrift,
          deflLimDen: deflLimDen, deflAllowMm: deflAllowMm, rafterDeflRows: rafterDeflRows, maxRafterDefl: maxRafterDefl,
          inPlaneMethod: inPlaneMethod, methodLabel: methodLabels[inPlaneMethod] || inPlaneMethod,
          a08: a08, buckling: buck, secondOrder: so,
          stabilityCompare: (designRes && designRes.stabilityCompare) ? designRes.stabilityCompare : null,
          cols: colList, beams: beamList, braces: braceList,
          colStrMax: colStrMax, colInMax: colInMax, colOutMax: colOutMax, colLamMax: colLamMax, colLamLim: colLamLim, colLamAllOk: colLamAllOk, colFailCnt: colFailCnt,
          beamStrMax: beamStrMax, beamInMax: beamInMax, beamOutMax: beamOutMax, beamFailCnt: beamFailCnt, braceFailCnt: braceFailCnt,
          localSummary: {
            maxWebVal: maxWebVal, maxWebLim: maxWebLim, webRatioMax: webRatioMax,
            maxFlgVal: maxFlgVal, maxFlgLim: maxFlgLim, flgRatioMax: flgRatioMax,
            anyPostBuck: anyPostBuck,
            allOk: colList.every(function (x) { return x.localOk; }) && beamList.every(function (x) { return x.localOk; }) && braceList.every(function (x) { return x.localOk; })
          },
          seismicCheck: {
            intensity: seiInfo.label, intensityNum: seiIntNum,
            needVertSeis: needVertSeis, vertSeisPct: vertSeisPct, vertSeisEnabled: !!cfg.vertSeismic,
            hasSeisCombo: hasSeisCombo, hasBaseShearEx: hasBaseShearEx, baseShearEx: baseShearEx, baseShearRatioPct: baseShearRatioPct,
            seiColLamLim: seiColLamLim, colLamMax: colLamMax.val, seiLamOk: seiLamOk, ok: seiOk
          },
          rxnCases: rxnCases, rxnNodeRows: rxnNodeRows,
          maxComp: maxComp, maxCompInfo: maxCompInfo,
          maxUplift: maxUplift, maxUpliftInfo: maxUpliftInfo,
          maxShear: maxShear, maxShearInfo: maxShearInfo,
          maxMoment: maxMoment, maxMomentInfo: maxMomentInfo,
          totalSteelKg: totalSteelKg, steelPerM2: totalSteelKg / refArea, steelBreakdown: steelBreakdown,
          rockerCount: catCount.rockerCol
        };
      })();

      // 构建门刚专属规范核查清单（不含任何多高层噪声项）
      var pItems = [];
      function pushP(cat, name, clause, calcText, limitText, ratioText, status, note) {
        pItems.push({ index: pItems.length + 1, category: cat, name: name, clause: clause, calcText: calcText, limitText: limitText, ratioText: ratioText, status: status, note: note || "" });
      }
      var med = portalData.maxEaveDrift;
      pushP("变形验算", "柱顶水平位移角 Δ/H", "GB 51022-2015 表3.3.1",
        med ? (fx(med.dispMm, 2) + " mm (" + (med.den ? ("1/" + med.den) : "≈0") + ", " + med.label + ")") : "无水平位移数据",
        "≤ H/" + portalData.driftLimDen + " (" + fx(portalData.driftAllowMm, 2) + " mm)",
        med ? fx(med.util, 3) : "—",
        med ? (med.ok ? "pass" : "fail") : "info",
        med ? (med.ok ? "满足门式刚架柱顶侧移限值" : "柱顶侧移超限：建议加大柱/梁截面或改刚接柱脚") : "施加风/地震工况后自动核算");
      var mrd = portalData.maxRafterDefl;
      pushP("变形验算", "斜梁/屋脊竖向挠度 f/L", "GB 51022-2015 表3.3.2",
        mrd ? (fx(mrd.deflMm, 2) + " mm (" + (mrd.den ? ("L/" + mrd.den) : "≈0") + ", " + mrd.label + ")") : "无竖向挠度数据",
        "≤ L/" + portalData.deflLimDen + " (" + fx(portalData.deflAllowMm, 2) + " mm)",
        mrd ? fx(mrd.util, 3) : "—",
        mrd ? (mrd.ok ? "pass" : "fail") : "info",
        mrd ? (mrd.ok ? "满足屋面斜梁挠度控制要求" : "斜梁挠度超限：建议加大梁端/跨中截面高度") : "施加恒/活/雪荷载后自动核算");
      if (portalData.secondOrder) {
        var tc = portalData.secondOrder.thetaIICheck || {};
        var soOk = portalData.secondOrder.failedRuns === 0;
        pushP("稳定与二阶效应", "二阶弹性/直接分析 θ_II", portalData.secondOrder.codeRef || "GB 50017 §5.4/§5.5",
          "θ_II=" + fx(portalData.secondOrder.maxThetaII, 4) + "，B2≈" + fx(tc.b2Eq, 3) + "，假想力 Hn≤" + fx(portalData.secondOrder.maxNotional, 2) + " kN",
          "θ_II ≤ 0.25（二阶分析区间）",
          tc.value != null ? fx(tc.value / 0.25, 3) : "—",
          soOk ? (tc.limit025 === false ? "fail" : "pass") : "fail",
          tc.verdict || "已完成二阶刚度迭代包络求解");
      } else if (portalData.buckling && portalData.buckling.ok) {
        var bLam0 = portalData.buckling.lambdaCr;
        pushP("稳定与二阶效应", (portalData.buckling.is3D ? "3D" : "2D") + " 弹性屈曲临界系数 λcr", "GB 50017 §5.1.6 / JGJ 7",
          "λcr=" + fx(bLam0, 3) + "（控制阶 B" + (portalData.buckling.governingMode || 1) + "，θ_II≈" + fx(1 / Math.max(bLam0 || 1, 1e-6), 4) + "）",
          "≥ 4.0（≥10.0可一阶）",
          bLam0 > 0 ? fx(4.0 / bLam0, 3) : "—",
          bLam0 >= 4.0 ? "pass" : "warn",
          portalData.buckling.note || "已按弹性特征值屈曲模态反算计算长度");
      } else if (portalData.a08 && portalData.a08.applicable) {
        pushP("稳定与二阶效应", "整体侧向刚度法 λK / K", "GB 51022-2015 附录A.0.8",
          "K=" + fx(portalData.a08.Klat, 1) + " kN/m，Q=" + fx(portalData.a08.Qall, 1) + " kN/m，λK=" + fx(portalData.a08.lambdaK, 2),
          "摇摆柱数 " + portalData.a08.rockerCount + " 根",
          "—",
          portalData.a08.ok ? "pass" : "info",
          portalData.a08.note || "已按门刚附录 A.0.8 求解柱计算长度");
      } else {
        pushP("稳定与二阶效应", "柱计算长度求解方法", "GB 51022-2015 附录A",
          portalData.methodLabel, "摇摆柱 " + portalData.rockerCount + " 根", "—", "info", "已按所选方法计算各柱 μx/l0x");
      }
      pushP("钢柱验算", "钢柱强度最大应力比", "GB 51022-2015 §7.1.1 / §8.1.1",
        portalData.cols.length ? (fx(portalData.colStrMax.val, 3) + "（M" + portalData.colStrMax.mid + "）") : "—",
        "≤ 1.000", portalData.cols.length ? fx(portalData.colStrMax.val, 3) : "—",
        portalData.cols.length ? (portalData.colStrMax.val <= 1.0 + 1e-6 ? "pass" : "fail") : "info",
        "取柱身各控制截面（上/中/下）强度最大值");
      pushP("钢柱验算", "钢柱平面内稳定应力比", "GB 51022-2015 §7.1.2 / §8.2.5",
        portalData.cols.length ? (fx(portalData.colInMax.val, 3) + "（M" + portalData.colInMax.mid + "）") : "—",
        "≤ 1.000", portalData.cols.length ? fx(portalData.colInMax.val, 3) : "—",
        portalData.cols.length ? (portalData.colInMax.val <= 1.0 + 1e-6 ? "pass" : "fail") : "info",
        "按大端截面整杆稳定核验");
      pushP("钢柱验算", "钢柱平面外稳定应力比", "GB 51022-2015 §7.1.2 / §8.2.5",
        portalData.cols.length ? (fx(portalData.colOutMax.val, 3) + "（M" + portalData.colOutMax.mid + "）") : "—",
        "≤ 1.000", portalData.cols.length ? fx(portalData.colOutMax.val, 3) : "—",
        portalData.cols.length ? (portalData.colOutMax.val <= 1.0 + 1e-6 ? "pass" : "fail") : "info",
        "按大端截面与侧向支承间距 l0y 核验");
      pushP("钢柱验算", "钢柱最大长细比 λmax", "GB 51022-2015 表7.1.5",
        portalData.cols.length ? (fx(portalData.colLamMax.val, 1) + "（M" + portalData.colLamMax.mid + "）") : "—",
        "≤ " + portalData.colLamLim, portalData.cols.length ? fx(portalData.colLamMax.val / Math.max(1, portalData.colLamLim), 3) : "—",
        portalData.cols.length ? (portalData.colLamAllOk ? "pass" : "fail") : "info",
        portalData.colLamAllOk ? "全部钢柱长细比满足限值" : "钢柱长细比超限：需加大截面或增设隅撑/系杆");
      pushP("钢梁验算", "钢梁强度最大应力比", "GB 51022-2015 §7.1.1 / §8.1.1",
        portalData.beams.length ? (fx(portalData.beamStrMax.val, 3) + "（M" + portalData.beamStrMax.mid + "）") : "—",
        "≤ 1.000", portalData.beams.length ? fx(portalData.beamStrMax.val, 3) : "—",
        portalData.beams.length ? (portalData.beamStrMax.val <= 1.0 + 1e-6 ? "pass" : "fail") : "info",
        "三段截面正/剪/折算应力包络");
      pushP("钢梁验算", "钢梁平面内稳定应力比", "GB 51022-2015 §7.1.2 / §8.2.5",
        portalData.beams.length ? (fx(portalData.beamInMax.val, 3) + "（M" + portalData.beamInMax.mid + "）") : "—",
        "≤ 1.000", portalData.beams.length ? fx(portalData.beamInMax.val, 3) : "—",
        portalData.beams.length ? (portalData.beamInMax.val <= 1.0 + 1e-6 ? "pass" : "fail") : "info",
        "斜梁平面内压弯稳定");
      pushP("钢梁验算", "钢梁平面外稳定应力比", "GB 51022-2015 §7.1.2 / §8.2.5",
        portalData.beams.length ? (fx(portalData.beamOutMax.val, 3) + "（M" + portalData.beamOutMax.mid + "）") : "—",
        "≤ 1.000", portalData.beams.length ? fx(portalData.beamOutMax.val, 3) : "—",
        portalData.beams.length ? (portalData.beamOutMax.val <= 1.0 + 1e-6 ? "pass" : "fail") : "info",
        "受压翼缘侧向支承间距控制，超限可增设隅撑");
      var lsP = portalData.localSummary;
      pushP("局部稳定", "板件局部稳定（腹板 / 翼缘）", "GB 51022-2015 §7.1.1 / §6.1",
        "hw/tw=" + (lsP.maxWebVal > 0 ? (fx(lsP.maxWebVal, 1) + "/" + fx(lsP.maxWebLim, 1)) : "—") +
          "；b1/tf=" + (lsP.maxFlgVal > 0 ? (fx(lsP.maxFlgVal, 1) + "/" + fx(lsP.maxFlgLim, 1)) : "—"),
        "≤ 限值" + (lsP.anyPostBuck ? "（已启用腹板屈曲后强度）" : ""),
        (lsP.webRatioMax > 0 || lsP.flgRatioMax > 0) ? fx(Math.max(lsP.webRatioMax, lsP.flgRatioMax), 3) : "—",
        lsP.allOk ? "pass" : "fail",
        lsP.allOk ? "腹板与翼缘宽厚比均满足规范" : "板件宽厚比超限：需加厚腹板/翼缘或设纵向加劲肋");
      var scP = portalData.seismicCheck;
      pushP("抗震专项", "抗震设防与竖向地震核查", "GB 51022-2015 §4.4 / §3.4.3",
        scP.intensity + (scP.needVertSeis ? ("；8/9度竖向地震=" + scP.vertSeisPct + "%G" + (scP.vertSeisEnabled ? "（已启用）" : "（未勾选）")) : "；可不计竖向地震") +
          (scP.hasBaseShearEx ? ("；V_E/G=" + fx(scP.baseShearRatioPct, 2) + "%") : ""),
        scP.hasSeisCombo ? ("地震控制柱 λ≤" + scP.seiColLamLim) : "非地震控制 λ≤180",
        scP.hasSeisCombo ? fx(scP.colLamMax / 150, 3) : "—",
        scP.ok ? "pass" : "warn",
        scP.needVertSeis && !scP.vertSeisEnabled ? "GB 51022 §4.4.2 要求 8/9 度必须计算竖向地震作用" : (scP.seiLamOk ? "抗震专项核查满足" : "地震组合控制时柱长细比建议 ≤150"));
      pushP("静力平衡", "外载合力与支座反力平衡", "有限元求解核验",
        sanityBalance.available ? ("误差 " + fx(sanityBalance.errPct, 3) + "%（" + sanityBalance.caseId + "）") : "暂无反力数据",
        "≤ 1.000%", sanityBalance.available ? fx(sanityBalance.errPct, 3) : "—",
        sanityBalance.available ? (sanityBalance.status === "ok" ? "pass" : sanityBalance.status) : "info",
        sanityBalance.note);
      pushP("柱脚反力", "柱脚最大压力 / 抗拔力包络", "GB 51022-2015 §10.2 / 基础设计",
        "最大压=" + fx(portalData.maxComp, 1) + " kN；最大拔=" + fx(portalData.maxUplift, 1) + " kN；最大剪=" + fx(portalData.maxShear, 1) + " kN",
        "抗拔锚栓须按净拉力复核", "—",
        portalData.maxUplift < -1e-3 ? "warn" : "info",
        portalData.maxUplift < -1e-3 ? ("存在上拔反力（" + fx(portalData.maxUplift, 1) + " kN），请验算柱脚锚栓抗拔与基础抗浮") : "所列工况柱脚均未出现净拉力");

      var pPass = 0, pFail = 0, pInfo = 0;
      pItems.forEach(function (it) { if (it.status === "pass") { pPass++; } else if (it.status === "fail") { pFail++; } else { pInfo++; } });
      var pOverallOk = (pFail === 0 && failedCount === 0 && designedMembers > 0);
      var portalSanity = {
        balance: sanityBalance,
        uplift: { ok: portalData.maxUplift >= -1e-3, status: portalData.maxUplift < -1e-3 ? "warn" : "ok", note: portalData.maxUplift < -1e-3 ? ("柱脚出现上拔反力 " + fx(portalData.maxUplift, 1) + " kN（" + (portalData.maxUpliftInfo ? portalData.maxUpliftInfo.cid : "") + "，节点N" + (portalData.maxUpliftInfo ? portalData.maxUpliftInfo.nid : "") + "），需复核锚栓抗拔及基础配重") : "各工况柱脚均受压，无净上拔风险" },
        webStiff: { ok: lsP.maxWebVal <= 80 * 0.85, status: lsP.maxWebVal > 250 * 0.85 ? "fail" : (lsP.maxWebVal > 80 * 0.85 ? "warn" : "ok"), note: lsP.maxWebVal > 80 * 0.85 ? ("最大腹板高厚比 hw/tw=" + fx(lsP.maxWebVal, 1) + " > 80εk，需按 GB 51022 设置横向加劲肋" + (lsP.anyPostBuck ? "（已启用屈曲后强度）" : "")) : ("最大腹板高厚比 hw/tw=" + fx(lsP.maxWebVal, 1) + "，腹板较厚无需特殊加劲") },
        highSeis: { ok: !scP.needVertSeis || scP.vertSeisEnabled, status: (scP.needVertSeis && !scP.vertSeisEnabled) ? "warn" : "ok", note: scP.needVertSeis ? (scP.vertSeisEnabled ? "已按 8/9 度要求启用竖向地震作用" : "8/9 度设防未启用竖向地震（GB 51022 §4.4.2 建议开启）") : "设防烈度 ≤7度半，竖向地震可不单独计算" },
        overlimits: { failItemCount: pFail, failMemberCount: failedCount, ok: pFail === 0 && failedCount === 0, status: (pFail === 0 && failedCount === 0) ? "ok" : "fail", note: (pFail === 0 && failedCount === 0) ? "全部门刚控制指标与构件验算无超限项" : ("检出 " + pFail + " 项整体指标超限、" + failedCount + " 根构件设计超限") },
        ok: sanityBalance.ok && pFail === 0 && failedCount === 0
      };

      return {
        isPortal: true,
        portalData: portalData,
        cfg: cfg, sys: sys, safety: safety, seismicIntensity: seiInfo,
        windComfort: null,
        embedFloor: 1,
        v02qSummary: null,
        seismicGrade: (designRes && designRes.seismicId) || cfg.frameSeismicGrade || "none",
        seismicGradeLabel: SEISMIC_LABELS[(designRes && designRes.seismicId) || cfg.frameSeismicGrade || "none"] || "非抗震",
        codeConc: (designRes && designRes.codeConc) || cfg.codeConc || "GB50010-2010",
        codeSteel: (designRes && designRes.codeSteel) || cfg.codeSteel || "GB51022-2015",
        dim: is3D ? "3D" : "2D",
        geometry: {
          nodes: nodes.length, members: totalMembers, areas: areas.length,
          stories: 1, height: portalData.H_ridge, Bx: Bx, By: By,
          minX: minX, maxX: maxX, minY: minY, maxY: maxY, minZ: minZ, maxZ: maxZ,
          totalD: totalD, totalL: totalL, totalG: totalG, selfWeightTot: selfWeightTot,
          floorAreaOne: portalData.refArea, equivArea: portalData.refArea
        },
        combosList: combosList,
        modal: modal,
        dispByCase: dispByCase,
        equilibrium: equilibrium,
        memberLedgers: memberLedgers,
        areaDesigns: {}, areaDesignSummary: null, jointDesigns: [], jointSummary: null,
        basementEmbed: null,
        storyMaterials: storyMatBuckets,
        gradeMaterials: gradeMaterials,
        spaceLayerStats: spaceLayerStats,
        memberStats: {
          total: totalMembers, designed: designedMembers, passed: passedMembers, failed: failedCount,
          passRate: designedMembers > 0 ? (passedMembers / designedMembers * 100) : 0,
          beamCnt: portalData.beams.length, colCnt: portalData.cols.length, braceCnt: portalData.braces.length,
          steelCnt: steelCnt, concCnt: concCnt,
          beamFail: portalData.beamFailCnt, colFail: portalData.colFailCnt, braceFail: portalData.braceFailCnt, steelFail: steelFail
        },
        materials: {
          concVol: 0, rebarWt: 0, steelWt: portalData.totalSteelKg,
          concPerM2: 0, rebarPerM2: 0, steelPerM2: portalData.steelPerM2
        },
        keyMetrics: {
          maxTheta: med ? med.ratio : 0, maxThetaDen: med ? med.den : 0,
          driftLimDen: portalData.driftLimDen, driftOk: !med || med.ok,
          maxTopDispMm: med ? med.dispMm : 0, maxTopDispCase: med ? med.label : "",
          maxDispRatio: 1.0,
          minStiffRatio: null, minStiffRatio3: null, minShearCapRatio: null, maxMassRatio: null,
          overallSW: null, minShearWeightPct: null,
          T1raw: T1raw, T1red: T1red, t1Method: t1Method,
          overturnRatio: 0, Mo: 0, Mr: 0, MoWind: 0, MoQuake: 0,
          maxMuN: 0, muNLim: 1.0
        },
        stories: [],
        items: pItems,
        sevenRatios: [],
        itemStats: { total: pItems.length, checked: pPass + pFail, pass: pPass, fail: pFail, info: pInfo },
        failedMembers: failedList,
        sanityChecks: portalSanity,
        overallOk: pOverallOk,
        hasLateral: hasAnyLateral,
        autoSelfWeight: autoSelfWeight,
        comboCount: combosList.filter(function (c) { return c.enabled; }).length
      };
    }

    return {
      cfg: cfg, sys: sys, safety: safety, seismicIntensity: seiInfo,
      windComfort: windComfort,
      embedFloor: Math.max(1, Number(cfg.embedFloor) || 1),
      v02qSummary: (designRes && designRes.v02qSummary) ? designRes.v02qSummary : null,
      seismicGrade: (designRes && designRes.seismicId) || cfg.frameSeismicGrade || "none",
      seismicGradeLabel: SEISMIC_LABELS[(designRes && designRes.seismicId) || cfg.frameSeismicGrade || "none"] || "非抗震",
      codeConc: (designRes && designRes.codeConc) || cfg.codeConc || "GB50010-2010",
      codeSteel: (designRes && designRes.codeSteel) || cfg.codeSteel || "GB50017-2017",
      dim: is3D ? "3D" : "2D",
      geometry: {
        nodes: nodes.length, members: totalMembers, areas: areas.length,
        stories: nStories, height: H, Bx: Bx, By: By,
        minX: minX, maxX: maxX, minY: minY, maxY: maxY, minZ: minZ, maxZ: maxZ,
        totalD: totalD, totalL: totalL, totalG: totalG, selfWeightTot: selfWeightTot,
        floorAreaOne: floorAreaOne, equivArea: equivTotalArea
      },
      combosList: combosList,
      modal: modal,
      dispByCase: dispByCase,
      equilibrium: equilibrium,
      memberLedgers: memberLedgers,
      wallPiers: (designRes && Array.isArray(designRes.wallPiers)) ? designRes.wallPiers : [],
      edgeMembers: (designRes && Array.isArray(designRes.edgeMembers)) ? designRes.edgeMembers : [],
      compositeGroups: (designRes && Array.isArray(designRes.compositeGroups)) ? designRes.compositeGroups : [],
      columnSchedule: (designRes && designRes.columnSchedule) ? designRes.columnSchedule : null,
      scwbSummary: (designRes && designRes.scwbSummary) ? designRes.scwbSummary : null,
      areaDesigns: (designRes && designRes.areas) ? designRes.areas : {},
      areaDesignSummary: (designRes && designRes.areaSummary) ? designRes.areaSummary : null,
      jointDesigns: (designRes && designRes.joints) ? designRes.joints : [],
      jointSummary: (designRes && designRes.jointSummary) ? designRes.jointSummary : null,
      basementEmbed: (function () {
        if (!storyMeta || !Array.isArray(storyMeta.stories)) { return null; }
        var bIdx = -1;
        storyMeta.stories.forEach(function (st, idx) { if (st.isBasement) { bIdx = idx; } });
        if (bIdx < 0 || bIdx + 1 >= storyRows.length) { return null; }
        var kb = (storyRows[bIdx] && storyRows[bIdx].K) || 0;
        var k1 = (storyRows[bIdx + 1] && storyRows[bIdx + 1].K) || 0;
        var ratio = k1 > 1e-6 ? (kb / k1) : 0;
        return {
          basementStory: storyMeta.stories[bIdx].name,
          firstAboveStory: storyMeta.stories[bIdx + 1].name,
          kBsmt: kb, kAbove: k1, ratio: ratio, ok: ratio >= 2.0 - 1e-6
        };
      })(),
      storyMaterials: storyMatBuckets,
      gradeMaterials: gradeMaterials,
      takeoffSummary: takeoffExact ? {
        totals: takeoffExact.totals,
        byGradeDia: takeoffExact.byGradeDia,
        budget: takeoffExact.budget
      } : null,
      spaceLayerStats: spaceLayerStats,
      memberStats: {
        total: totalMembers, designed: designedMembers, passed: passedMembers, failed: failedCount,
        passRate: designedMembers > 0 ? (passedMembers / designedMembers * 100) : 0,
        beamCnt: beamCnt, colCnt: colCnt, braceCnt: braceCnt, steelCnt: steelCnt, concCnt: concCnt,
        beamFail: beamFail, colFail: colFail, braceFail: braceFail, steelFail: steelFail
      },
      materials: {
        concVol: concVol, rebarWt: rebarWt, steelWt: steelWt,
        concPerM2: equivTotalArea > 0 ? (concVol / equivTotalArea) : 0,
        rebarPerM2: equivTotalArea > 0 ? (rebarWt / equivTotalArea) : 0,
        steelPerM2: equivTotalArea > 0 ? (steelWt / equivTotalArea) : 0
      },
      keyMetrics: {
        maxTheta: maxTheta, maxThetaDen: maxTheta > 1e-9 ? Math.round(1 / maxTheta) : 0,
        driftLimDen: cfg.driftLimDen || sys.driftLimDen, driftOk: nStories === 0 || maxTheta <= driftLim + 1e-9,
        maxTopDispMm: maxTopDispMm, maxTopDispCase: maxTopDispCase,
        maxDispRatio: maxDispRatio,
        minStiffRatio: isFinite(minStiffRatio) ? minStiffRatio : null,
        minStiffRatio3: isFinite(minStiffRatio3) ? minStiffRatio3 : null,
        minShearCapRatio: isFinite(minShearCapRatio) ? minShearCapRatio : null,
        maxMassRatio: maxMassRatio || null,
        overallSW: overallSW,
        minShearWeightPct: isFinite(minShearWeightPct) ? minShearWeightPct : null,
        T1raw: T1raw, T1red: T1red, t1Method: t1Method,
        overturnRatio: overturnRatio, Mo: Mo, Mr: Mr, MoWind: MoWind, MoQuake: MoQuake,
        maxMuN: maxMuN, muNLim: muNLimUsed
      },
      stories: storyRows,
      items: items,
      sevenRatios: sevenRatios,
      itemStats: { total: items.length, checked: passItems + failItems, pass: passItems, fail: failItems, info: infoItems },
      failedMembers: failedList,
      sanityChecks: sanityChecks,
      overallOk: overallOk,
      hasLateral: hasAnyLateral,
      autoSelfWeight: autoSelfWeight,
      comboCount: combosList.filter(function (c) { return c.enabled; }).length
    };
  }

  /* ==================== 6. 纯文本摘要生成（用于剪贴板粘贴/邮件归档） ==================== */

  function padL(s, n) { s = String(s == null ? "" : s); while (s.length < n) { s = " " + s; } return s; }

  function toPortalPlainText(rep) {
    var L = [], c = rep.cfg, g = rep.geometry, ms = rep.memberStats, st = rep.itemStats, pd = rep.portalData || {};
    var spansTxt = (pd.spans || []).map(function (s) { return fx(s, 1) + "m"; }).join(" + ") || (fx(pd.totalSpan, 1) + "m");
    L.push("================================================================================");
    L.push("  FrameLab 门式刚架设计指标报告（GB 51022-2015 / GB 50017 / PKPM STS 口径）");
    L.push("================================================================================");
    L.push("【第 1 章 工程概况与设计参数】");
    L.push("  结构体系        : " + rep.sys.label + " (" + rep.dim + ")   规范: " + rep.codeSteel + " / " + (c.loadCode || "GB55001"));
    L.push("  跨度 / 标高     : " + spansTxt + " (总跨 " + fx(pd.totalSpan, 2) + "m)   檐高=" + fx(pd.H_eave, 2) + "m  脊高=" + fx(pd.H_ridge, 2) + "m  坡度 i=" + fx(pd.slope * 100, 1) + "%");
    L.push("  抗震 / 风参数   : " + rep.seismicIntensity.label + "  " + (SITE_CLASSES[c.siteClass] || c.siteClass) + "  Tg=" + fx(c.tg, 2) + "s  w0=" + fx(c.windW0, 2) + " kN/m²");
    L.push("  计算长度/分析法 : " + (pd.methodLabel || pd.inPlaneMethod || "—") + "   摇摆柱: " + (pd.rockerCount || 0) + " 根");
    L.push("");
    L.push("【第 2 章 规范控制指标核查汇总】 共 " + st.total + " 项：通过 " + st.pass + " / 超限 " + st.fail + " / 提示 " + st.info);
    rep.items.forEach(function (it) {
      var stTxt = it.status === "pass" ? "[PASS]" : (it.status === "fail" ? "[FAIL]" : (it.status === "warn" ? "[WARN]" : "[INFO]"));
      L.push("  " + padL(it.index, 2) + ". " + stTxt + " " + it.name + " : " + it.calcText + "  (限值: " + it.limitText + ")");
    });
    L.push("");
    L.push("【第 3 章 变形验算（GB 51022 表3.3.1 / 表3.3.2）】");
    (pd.eaveDriftRows || []).forEach(function (r) {
      L.push("  柱顶位移 " + padL(r.cid, 6) + " : " + fx(r.dispMm, 2) + " mm (" + (r.den ? "H/" + r.den : "≈0") + ")  限值 H/" + r.limDen + " (" + fx(r.allowMm, 2) + " mm) [" + (r.ok ? "OK" : "FAIL") + "]");
    });
    (pd.rafterDeflRows || []).forEach(function (r) {
      L.push("  斜梁挠度 " + padL(r.cid, 6) + " : " + fx(r.deflMm, 2) + " mm (" + (r.den ? "L/" + r.den : "≈0") + ")  限值 L/" + r.limDen + " (" + fx(r.allowMm, 2) + " mm) [" + (r.ok ? "OK" : "FAIL") + "]");
    });
    L.push("");
    L.push("【第 4 章 整体稳定与二阶效应】");
    if (pd.secondOrder) {
      var tc = pd.secondOrder.thetaIICheck || {};
      L.push("  " + (pd.secondOrder.codeRef || "GB 50017 §5.4/§5.5") + " : θ_II=" + fx(pd.secondOrder.maxThetaII, 4) + "  B2≈" + fx(tc.b2Eq, 3) + "  假想力≤" + fx(pd.secondOrder.maxNotional, 2) + " kN");
    } else if (pd.buckling && pd.buckling.ok) {
      L.push("  弹性特征值屈曲 : λcr=" + fx(pd.buckling.lambdaCr, 3) + " (控制阶 B" + (pd.buckling.governingMode || 1) + (pd.buckling.skippedLocalCount ? (" · 已跳过" + pd.buckling.skippedLocalCount + "阶局部模态") : "") + ")");
    } else if (pd.a08 && pd.a08.applicable) {
      L.push("  附录 A.0.8 : K=" + fx(pd.a08.Klat, 1) + " kN/m  Q=" + fx(pd.a08.Qall, 1) + " kN/m  λK=" + fx(pd.a08.lambdaK, 2));
    }
    (pd.cols || []).forEach(function (cl) {
      L.push("  M" + padL(cl.mid, 3) + " (" + cl.role + ") : μx=" + fx(cl.muX, 2) + "  l0x=" + fx(cl.l0x, 2) + "m  l0y=" + fx(cl.l0y, 2) + "m  λx=" + fx(cl.lamX, 1) + "  λy=" + fx(cl.lamY, 1) + "  [" + (cl.ok ? "OK" : "FAIL") + "]");
    });
    L.push("");
    L.push("【第 6 章 钢柱(4值) / 钢梁(3值) 控制统计】");
    L.push("  钢柱 " + (pd.cols || []).length + " 根: 强≤" + fx(pd.colStrMax && pd.colStrMax.val, 2) + "  稳内≤" + fx(pd.colInMax && pd.colInMax.val, 2) + "  稳外≤" + fx(pd.colOutMax && pd.colOutMax.val, 2) + "  λmax=" + fx(pd.colLamMax && pd.colLamMax.val, 1) + "/" + (pd.colLamLim || 180));
    L.push("  钢梁 " + (pd.beams || []).length + " 根: 强≤" + fx(pd.beamStrMax && pd.beamStrMax.val, 2) + "  稳内≤" + fx(pd.beamInMax && pd.beamInMax.val, 2) + "  稳外≤" + fx(pd.beamOutMax && pd.beamOutMax.val, 2));
    L.push("  柱脚反力包络 : 最大压=" + fx(pd.maxComp, 1) + " kN  最大拔=" + fx(pd.maxUplift, 1) + " kN  最大剪=" + fx(pd.maxShear, 1) + " kN  最大弯矩=" + fx(pd.maxMoment, 1) + " kN·m");
    L.push("  用钢量合计   : " + fx((pd.totalSteelKg || 0) / 1000, 2) + " t (" + fx(pd.steelPerM2, 1) + " kg/m²，" + (pd.isRefSpacing ? "按6.0m参考柱距" : "按实际柱距") + "折算面积 " + fx(g.equivArea, 1) + " m²)");
    if (rep.failedMembers && rep.failedMembers.length) {
      L.push("  超限构件明细 :");
      rep.failedMembers.forEach(function (fm) {
        L.push("    - M" + fm.mid + " (" + fm.kindLabel + ", " + fm.secText + "): " + fm.reasons);
      });
    }
    return L.join("\n");
  }

  function toYjkPlainText(rep) {
    if (rep && rep.isPortal) { return toPortalPlainText(rep); }
    var L = [], c = rep.cfg, g = rep.geometry, ms = rep.memberStats, st = rep.itemStats, km = rep.keyMetrics;
    L.push("================================================================================");
    L.push("  FrameLab 结构综合指标评判报告（综合指标 11 章体系 · 含结果合理性判断）");
    L.push("================================================================================");
    L.push("【第 1 章 工程概况与主要计算参数】");
    L.push("  结构体系        : " + rep.sys.label + " (" + rep.dim + ")   安全等级: " + rep.safety.label);
    L.push("  抗震设防烈度    : " + rep.seismicIntensity.label + "   抗震等级(框/墙): " + (SEISMIC_LABELS[c.frameSeismicGrade] || "非抗震") + " / " + (SEISMIC_LABELS[c.wallSeismicGrade] || "非抗震"));
    L.push("  场地类别与分组  : " + (SITE_CLASSES[c.siteClass] || c.siteClass) + " / 第" + c.seismicGroup + "组   特征周期 Tg = " + fx(c.tg, 2) + " s");
    L.push("  阻尼比 / 折减   : ζ = " + fx(c.dampingRatio, 2) + "   周期折减 ψT = " + fx(c.periodFactor, 2) + "   中梁刚度放大 = " + fx(c.beamStiffAmp, 2));
    L.push("  结构规模与重力  : " + g.stories + " 层 / 总高 H=" + fx(g.height, 2) + " m / 总重力 ΣG=" + fx(g.totalG, 1) + " kN / 启用组合 " + rep.comboCount + " 组");
    if (rep.spaceLayerStats && rep.spaceLayerStats.storySource === "yjk") {
      var sls = rep.spaceLayerStats;
      L.push("  楼层与空间层    : YJK 自然层元数据 (刚性楼板 " + sls.rigidDiaphragms + " 层)" +
        (sls.hasSpace ? ("；空间层独立统计：" + sls.nMembers + " 杆 / " + sls.nAreas + " 面 / 砼 " + fx(sls.concVol, 2) + " m³ / 型钢 " + fx(sls.steelKg, 0) + " kg") : ""));
    }
    L.push("");
    L.push("【第 2 章 综合指标与七大比校核】 共 " + st.total + " 项：通过 " + st.pass + " / 超限 " + st.fail + " / 提示 " + st.info);
    rep.items.forEach(function (it) {
      var stTxt = it.status === "pass" ? "[PASS]" : (it.status === "fail" ? "[FAIL]" : "[INFO]");
      L.push("  " + padL(it.index, 2) + ". " + stTxt + " " + it.name + " : " + it.calcText + "  (限值: " + it.limitText + ")");
    });
    L.push("");
    if (rep.modal && rep.modal.connected && rep.modal.modes.length) {
      L.push("【第 4 章 模态特征值与有效质量】 共 " + rep.modal.modes.length + " 阶，累计有效质量 X=" + fx(rep.modal.cumMassX, 1) + "% / Y=" + fx(rep.modal.cumMassY, 1) + "%");
      rep.modal.modes.slice(0, 12).forEach(function (md) {
        L.push("  Mode " + padL(md.mode, 2) + ": T=" + fx(md.T, 3) + "s  f=" + fx(md.freq, 2) + "Hz  " + md.domType +
          "  (Ux=" + fx(md.uxFactor, 2) + ", Uy=" + fx(md.uyFactor, 2) + ", Rz=" + fx(md.rzFactor, 2) + ")  α=" + fx(md.alpha, 4));
      });
      L.push("");
    }
    if (rep.stories && rep.stories.length) {
      L.push("【第 3/5/6/7 章 逐层综合指标明细】");
      L.push("  Floor  Elev(m)  Gi(kN)   Drift(mm)   Theta   DispRat  StiffRat  Rat3   CapRat  ShearWt%");
      for (var i = rep.stories.length - 1; i >= 0; i--) {
        var sr = rep.stories[i];
        L.push("  " + padL(sr.story + "F", 5) + padL(fx(sr.z1, 2), 9) + padL(fx(sr.G, 1), 9) +
          padL(fx(sr.driftMm, 2), 10) + padL(sr.thetaDen ? ("1/" + sr.thetaDen) : "0", 9) +
          padL(fx(sr.dispRatio, 2), 9) + padL(sr.stiffRatio != null ? fx(sr.stiffRatio, 2) : "—", 10) +
          padL(sr.stiffRatio3 != null ? fx(sr.stiffRatio3, 2) : "—", 7) +
          padL(sr.shearCapRatio != null ? fx(sr.shearCapRatio, 2) : "—", 8) +
          padL(sr.Vq > 0 ? (fx(sr.shearWeightPct, 2) + "%") : "—", 10));
      }
      L.push("");
    }
    if (rep.equilibrium && rep.equilibrium.length) {
      L.push("【第 8 章 各工况静力平衡校核】");
      rep.equilibrium.forEach(function (eq) {
        L.push("  " + padL(eq.caseId, 4) + ": 外荷载(Fx=" + fx(eq.extFx, 1) + ", Fz=" + fx(eq.extFz, 1) + ")  支座反力(Rx=" + fx(eq.rx, 1) + ", Rz=" + fx(eq.rz, 1) + ")  误差=" + fx(eq.errPct, 4) + "% [" + (eq.ok ? "OK" : "CHECK") + "]");
      });
      L.push("");
    }
    L.push("【第 9/10 章 构件统计与材料经济指标】");
    L.push("  总构件: " + ms.total + " 根   已设计: " + ms.designed + " 根   通过: " + ms.passed + " 根   超限: " + ms.failed + " 根 (通过率 " + fx(ms.passRate, 1) + "%)");
    L.push("  混凝土: " + fx(rep.materials.concVol, 2) + " m³ (" + fx(rep.materials.concPerM2, 3) + " m³/m²)   钢筋: " + fx(rep.materials.rebarWt / 1000, 2) + " t (" + fx(rep.materials.rebarPerM2, 1) + " kg/m²)   型钢: " + fx(rep.materials.steelWt / 1000, 2) + " t");
    L.push("  基本周期: T1=" + fx(km.T1raw, 3) + "s / T1'=" + fx(km.T1red, 3) + "s   抗倾覆 MR/MO=" + (km.overturnRatio > 0 ? fx(km.overturnRatio, 2) : "—"));
    if (rep.failedMembers.length) {
      L.push("  超限杆件明细:");
      rep.failedMembers.forEach(function (fm) {
        L.push("    - M" + fm.mid + " (" + fm.kindLabel + ", " + fm.mat + ", " + fm.secText + "): " + fm.reasons);
      });
    }
    if (rep.sanityChecks) {
      var scT = rep.sanityChecks;
      L.push("");
      L.push("【第 11 章 结果合理性判断】");
      L.push("  反力平衡: " + scT.balance.note);
      L.push("  剪重比初筛: " + scT.shearWeight.note);
      L.push("  超限汇总: " + scT.overlimits.note);
    }
    return L.join("\n");
  }

  /* ==================== 7. 四大矢量 SVG 图表 ==================== */

  function palette(isLight) {
    if (isLight) {
      return { bg: "#ffffff", card: "#f6f8fc", border: "#cbd5e6", text: "#1e293b", muted: "#5a6b88", grid: "#dbe3f0", primary: "#0b7fa8", ok: "#15803d", fail: "#dc2626", bar2: "#6366f1", warn: "#d97706" };
    }
    return { bg: "#262c3e", card: "#2f364c", border: "#485270", text: "#edf0f7", muted: "#9aa5c2", grid: "#3d4662", primary: "#e5b567", ok: "#4ade80", fail: "#ff6b6b", bar2: "#60a5fa", warn: "#fbbf24" };
  }

  // 图1：第 3 章 楼层质心/刚心平面偏心示意图
  function drawPlanEccentricitySVG(rep, isLight) {
    var pal = palette(isLight), stories = rep.stories || [], g = rep.geometry;
    var W = 330, H = 210, padL = 36, padR = 20, padT = 26, padB = 28;
    var pw = W - padL - padR, ph = H - padT - padB;
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">各楼层质心(M)与刚心(R)分布示意</text>');
    if (!stories.length) {
      svg.push('<text x="' + (W / 2) + '" y="' + (H / 2) + '" text-anchor="middle" font-size="11" fill="' + pal.muted + '">无楼层数据</text></svg>');
      return svg.join("");
    }
    var spanX = Math.max(1e-3, g.Bx), spanY = Math.max(1e-3, g.By > 1e-6 ? g.By : g.Bx * 0.5);
    var yBase = g.By > 1e-6 ? g.minY : -spanY * 0.5;
    function mapX(x) { return padL + ((x - g.minX) / spanX) * pw; }
    function mapY(y) { return padT + ph - ((y - yBase) / spanY) * ph; }
    // 建筑外框
    svg.push('<rect x="' + padL + '" y="' + padT + '" width="' + pw + '" height="' + ph + '" fill="none" stroke="' + pal.border + '" stroke-dasharray="4,2"/>');
    svg.push('<line x1="' + (padL + pw / 2) + '" y1="' + padT + '" x2="' + (padL + pw / 2) + '" y2="' + (padT + ph) + '" stroke="' + pal.grid + '"/>');
    svg.push('<line x1="' + padL + '" y1="' + (padT + ph / 2) + '" x2="' + (padL + pw) + '" y2="' + (padT + ph / 2) + '" stroke="' + pal.grid + '"/>');
    stories.forEach(function (s) {
      var mx = mapX(s.xm), my = mapY(s.ym), rx = mapX(s.xr), ry = mapY(s.yr);
      svg.push('<line x1="' + mx.toFixed(1) + '" y1="' + my.toFixed(1) + '" x2="' + rx.toFixed(1) + '" y2="' + ry.toFixed(1) + '" stroke="' + pal.fail + '" stroke-width="1.3"/>');
      svg.push('<circle cx="' + mx.toFixed(1) + '" cy="' + my.toFixed(1) + '" r="4" fill="' + pal.primary + '"/>');
      svg.push('<path d="M' + (rx - 4).toFixed(1) + ',' + ry.toFixed(1) + ' L' + (rx + 4).toFixed(1) + ',' + ry.toFixed(1) + ' M' + rx.toFixed(1) + ',' + (ry - 4).toFixed(1) + ' L' + rx.toFixed(1) + ',' + (ry + 4).toFixed(1) + '" stroke="' + pal.bar2 + '" stroke-width="1.8"/>');
      svg.push('<text x="' + (mx + 5).toFixed(1) + '" y="' + (my - 3).toFixed(1) + '" font-size="8.5" fill="' + pal.muted + '">' + s.story + 'F</text>');
    });
    svg.push('<circle cx="' + (padL + 8) + '" cy="' + (H - 11) + '" r="3.5" fill="' + pal.primary + '"/><text x="' + (padL + 15) + '" y="' + (H - 8) + '" font-size="9" fill="' + pal.muted + '">质心 M</text>');
    svg.push('<path d="M' + (padL + 66) + ',' + (H - 11) + ' L' + (padL + 74) + ',' + (H - 11) + ' M' + (padL + 70) + ',' + (H - 15) + ' L' + (padL + 70) + ',' + (H - 7) + '" stroke="' + pal.bar2 + '" stroke-width="1.6"/><text x="' + (padL + 78) + '" y="' + (H - 8) + '" font-size="9" fill="' + pal.muted + '">刚心 R</text>');
    svg.push('<text x="' + (W - padR) + '" y="' + (H - 8) + '" text-anchor="end" font-size="8.5" fill="' + pal.muted + '">X:' + fx(g.Bx, 1) + 'm' + (g.By > 1e-6 ? (' × Y:' + fx(g.By, 1) + 'm') : ' (2D投影)') + '</text>');
    svg.push('</svg>');
    return svg.join("");
  }

  // 图2：第 4 章 GB 50011 规范设计反应谱 α(T) 与结构自振周期对照图
  function drawSpectrumCurveSVG(rep, isLight) {
    var pal = palette(isLight), sp = (rep.modal && rep.modal.spectrumCurve) || codeSpectrumParams(rep.cfg);
    var W = 380, H = 210, padL = 44, padR = 20, padT = 26, padB = 30;
    var pw = W - padL - padR, ph = H - padT - padB;
    var Tmax = Math.max(3.0, Math.min(6.0, Math.ceil((sp.tg * 5 + 0.5) * 2) / 2));
    var aPeak = Math.max(0.04, sp.alphaMax * sp.eta2 * 1.15);
    function mapT(t) { return padL + Math.min(1, Math.max(0, t / Tmax)) * pw; }
    function mapA(a) { return padT + ph - Math.min(1, Math.max(0, a / aPeak)) * ph; }

    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">GB 50011 地震影响系数曲线 α(T)（Tg=' + fx(sp.tg, 2) + 's, ζ=' + fx(sp.zeta, 2) + '）</text>');
    for (var gi = 0; gi <= 4; gi++) {
      var gy = padT + ph * gi / 4;
      svg.push('<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (padL + pw) + '" y2="' + gy.toFixed(1) + '" stroke="' + pal.grid + '" stroke-dasharray="2,2"/>');
      svg.push('<text x="' + (padL - 5) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" font-size="8.5" fill="' + pal.muted + '">' + ((1 - gi / 4) * aPeak).toFixed(3) + '</text>');
    }
    for (var ti = 0; ti <= 5; ti++) {
      var tv = Tmax * ti / 5, tx = mapT(tv);
      svg.push('<line x1="' + tx.toFixed(1) + '" y1="' + padT + '" x2="' + tx.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="' + pal.grid + '" stroke-dasharray="2,2"/>');
      svg.push('<text x="' + tx.toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle" font-size="8.5" fill="' + pal.muted + '">' + tv.toFixed(1) + 's</text>');
    }
    // 绘制曲线
    var pts = [], N = 80;
    for (var i = 0; i <= N; i++) {
      var t = Tmax * i / N;
      var a = codeSpectrumAlpha(t, rep.cfg, sp);
      pts.push(mapT(t).toFixed(1) + "," + mapA(a).toFixed(1));
    }
    svg.push('<polyline fill="none" stroke="' + pal.primary + '" stroke-width="2.2" points="' + pts.join(" ") + '"/>');
    // 标注 Tg
    var tgX = mapT(sp.tg);
    svg.push('<line x1="' + tgX.toFixed(1) + '" y1="' + padT + '" x2="' + tgX.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="' + pal.muted + '" stroke-dasharray="3,2"/>');
    svg.push('<text x="' + (tgX + 3).toFixed(1) + '" y="' + (padT + 10) + '" font-size="8.5" fill="' + pal.muted + '">Tg=' + fx(sp.tg, 2) + '</text>');
    // 标注结构自振周期（接入模态则标 T1/T2/T3，否则标瑞利法 T1'）
    var markers = [];
    if (rep.modal && rep.modal.connected && rep.modal.modes.length) {
      rep.modal.modes.slice(0, 3).forEach(function (md) {
        if (md.T > 0) { markers.push({ label: "T" + md.mode + "=" + fx(md.T, 2) + "s", T: md.T, color: md.isTorsion ? pal.fail : pal.ok }); }
      });
    } else if (rep.keyMetrics.T1red > 0) {
      markers.push({ label: "T1'=" + fx(rep.keyMetrics.T1red, 2) + "s", T: rep.keyMetrics.T1red, color: pal.bar2 });
    }
    markers.forEach(function (mk, idx) {
      var mx = mapT(mk.T), ma = codeSpectrumAlpha(mk.T, rep.cfg, sp), my = mapA(ma);
      svg.push('<line x1="' + mx.toFixed(1) + '" y1="' + my.toFixed(1) + '" x2="' + mx.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="' + mk.color + '" stroke-width="1.3" stroke-dasharray="3,2"/>');
      svg.push('<circle cx="' + mx.toFixed(1) + '" cy="' + my.toFixed(1) + '" r="3.5" fill="' + mk.color + '"/>');
      svg.push('<text x="' + Math.min(W - 48, mx + 4).toFixed(1) + '" y="' + (padT + 22 + idx * 12) + '" font-size="8.5" font-weight="700" fill="' + mk.color + '">' + mk.label + '</text>');
    });
    svg.push('</svg>');
    return svg.join("");
  }

  // 图3：第 5 章 楼层层间位移角分布图
  function drawStoryDriftSVG(rep, isLight) {
    var pal = palette(isLight), stories = rep.stories || [];
    var W = 330, H = 210, padL = 44, padR = 24, padT = 26, padB = 30;
    var pw = W - padL - padR, ph = H - padT - padB;
    var limTheta = 1 / Math.max(10, rep.keyMetrics.driftLimDen || 550);
    var maxV = limTheta * 1.25;
    stories.forEach(function (s) { if (s.theta > maxV) { maxV = s.theta * 1.15; } });
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">各楼层包络层间位移角 θ 与规范限值</text>');
    if (!stories.length) {
      svg.push('<text x="' + (W / 2) + '" y="' + (H / 2) + '" text-anchor="middle" font-size="11" fill="' + pal.muted + '">无多层数据</text></svg>');
      return svg.join("");
    }
    for (var g = 0; g <= 4; g++) {
      var gx = padL + pw * g / 4;
      svg.push('<line x1="' + gx.toFixed(1) + '" y1="' + padT + '" x2="' + gx.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="' + pal.grid + '" stroke-dasharray="2,2"/>');
      svg.push('<text x="' + gx.toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle" font-size="9" fill="' + pal.muted + '">' + (maxV * g / 4 * 1000).toFixed(1) + '‰</text>');
    }
    var limX = padL + pw * (limTheta / maxV);
    svg.push('<line x1="' + limX.toFixed(1) + '" y1="' + padT + '" x2="' + limX.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="' + pal.fail + '" stroke-width="1.4" stroke-dasharray="4,2"/>');
    svg.push('<text x="' + Math.min(W - 4, limX + 3).toFixed(1) + '" y="' + (padT + 10) + '" font-size="8.5" font-weight="700" fill="' + pal.fail + '">限1/' + Math.round(rep.keyMetrics.driftLimDen) + '</text>');
    var n = stories.length, rowH = ph / n, barH = Math.max(7, Math.min(18, rowH * 0.58));
    stories.forEach(function (s, idx) {
      var yMid = padT + ph - (idx + 0.5) * rowH;
      var bw = Math.max(1.5, pw * (s.theta / maxV));
      var col = (s.theta <= limTheta + 1e-9) ? pal.ok : pal.fail;
      svg.push('<text x="' + (padL - 6) + '" y="' + (yMid + 3).toFixed(1) + '" text-anchor="end" font-size="9.5" fill="' + pal.text + '">' + s.story + 'F</text>');
      svg.push('<rect x="' + padL + '" y="' + (yMid - barH / 2).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + barH.toFixed(1) + '" rx="2" fill="' + col + '" fill-opacity="0.82"/>');
      if (s.thetaDen > 0) {
        svg.push('<text x="' + (padL + bw + 4).toFixed(1) + '" y="' + (yMid + 3).toFixed(1) + '" font-size="8.5" fill="' + pal.muted + '">1/' + s.thetaDen + '</text>');
      }
    });
    svg.push('</svg>');
    return svg.join("");
  }

  // 图4：第 6 章 楼层重力代表值 Gi 与侧向刚度 Ki 竖向分布图
  function drawStoryGravityStiffSVG(rep, isLight) {
    var pal = palette(isLight), stories = rep.stories || [];
    var W = 330, H = 210, padL = 44, padR = 20, padT = 26, padB = 30;
    var pw = W - padL - padR, ph = H - padT - padB;
    var maxG = 1, maxK = 1;
    stories.forEach(function (s) { if (s.G > maxG) { maxG = s.G; } if (s.K > maxK) { maxK = s.K; } });
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">楼层重力 Gi (黄) 与侧向刚度 Ki (蓝)</text>');
    if (!stories.length) {
      svg.push('<text x="' + (W / 2) + '" y="' + (H / 2) + '" text-anchor="middle" font-size="11" fill="' + pal.muted + '">无多层数据</text></svg>');
      return svg.join("");
    }
    var n = stories.length, rowH = ph / n, bh = Math.max(4, Math.min(9, rowH * 0.34));
    stories.forEach(function (s, idx) {
      var yMid = padT + ph - (idx + 0.5) * rowH;
      var gw = Math.max(1.5, pw * (s.G / maxG));
      var kw = Math.max(1.5, pw * (s.K / maxK));
      svg.push('<text x="' + (padL - 6) + '" y="' + (yMid + 3).toFixed(1) + '" text-anchor="end" font-size="9.5" fill="' + pal.text + '">' + s.story + 'F</text>');
      svg.push('<rect x="' + padL + '" y="' + (yMid - bh - 0.5).toFixed(1) + '" width="' + gw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="1.5" fill="' + pal.primary + '" fill-opacity="0.88"/>');
      svg.push('<rect x="' + padL + '" y="' + (yMid + 0.5).toFixed(1) + '" width="' + kw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="1.5" fill="' + pal.bar2 + '" fill-opacity="0.82"/>');
    });
    svg.push('<text x="' + padL + '" y="' + (H - 11) + '" font-size="8.5" fill="' + pal.primary + '">■ Gi max=' + fx(maxG, 0) + ' kN</text>');
    svg.push('<text x="' + (W - padR) + '" y="' + (H - 11) + '" text-anchor="end" font-size="8.5" fill="' + pal.bar2 + '">■ Ki max=' + fx(maxK, 0) + ' kN/m</text>');
    svg.push('</svg>');
    return svg.join("");
  }

  /* ==================== 8. 新版「综合指标」双模式 HTML 报表渲染器 ==================== */

  function statusBadge(st) {
    if (st === "pass" || st === "ok") { return '<span class="cb-badge ok">✔ 满足</span>'; }
    if (st === "fail") { return '<span class="cb-badge fail">✘ 超限</span>'; }
    if (st === "warn") { return '<span class="cb-badge warn">⚠ 警告</span>'; }
    return '<span class="cb-badge or-badge-info">ℹ 提示</span>';
  }

  function renderSevenRatioCards(rep) {
    var h = ['<div class="or-seven-grid">'];
    (rep.sevenRatios || []).forEach(function (sr) {
      var cls = sr.status === "pass" ? "ok" : (sr.status === "fail" ? "fail" : "info");
      h.push('<div class="or-seven-card ' + cls + '">');
      h.push('<div class="or-sc-top"><b>' + esc(sr.tag) + '</b>' + statusBadge(sr.status) + '</div>');
      h.push('<div class="or-sc-val">' + esc(sr.value) + '</div>');
      h.push('<div class="or-sc-lim">限值：' + esc(sr.limit) + '</div>');
      h.push('</div>');
    });
    h.push('</div>');
    return h.join("");
  }

  function renderOverlimitBanner(rep) {
    var failIts = rep.items.filter(function (x) { return x.status === "fail"; });
    var fm = rep.failedMembers || [];
    if (!failIts.length && !fm.length) { return ""; }
    var h = ['<div class="or-alert-banner">'];
    h.push('<div class="or-ab-head">⚠ 超限预警速览：共检出 ' + failIts.length + ' 项整体控制指标超限、' + fm.length + ' 根构件设计超限</div>');
    h.push('<div class="or-ab-list">');
    failIts.forEach(function (it) {
      h.push('<span>• <b>[' + esc(it.category) + '] ' + esc(it.name) + '</b>：' + esc(it.calcText) + '（限值 ' + esc(it.limitText) + '）</span>');
    });
    if (fm.length) {
      var topF = fm.slice(0, 6).map(function (m) { return 'M' + m.mid + '(' + m.kindLabel + ':' + m.brief + ')'; }).join("、");
      h.push('<span>• <b>超限构件</b>：' + esc(topF) + (fm.length > 6 ? (' 等共 ' + fm.length + ' 根') : '') + '</span>');
    }
    h.push('</div></div>');
    return h.join("");
  }

  function fmtParamValue(f, val) {
    if (f.type === "bool" || f.type === "checkbox") { return val ? "是（勾选）" : "否"; }
    if (f.type === "select" && Array.isArray(f.options)) {
      for (var i = 0; i < f.options.length; i++) {
        if (String(f.options[i][0]) === String(val)) { return f.options[i][1]; }
      }
    }
    return String(val == null ? "—" : val) + (f.unit ? (" " + f.unit) : "");
  }

  function renderMemberSummaryTable(rep, forPrint) {
    var ms = rep.memberStats, h = [];
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
    h.push('<th>构件类别</th><th>已设计数</th><th>通过数</th><th>超限数</th><th>通过率</th>');
    h.push('</tr></thead><tbody>');
    if (ms.beamCnt) { h.push('<tr><td>混凝土梁</td><td>' + ms.beamCnt + '</td><td>' + (ms.beamCnt - ms.beamFail) + '</td><td' + (ms.beamFail ? ' class="or-txt-fail"' : '') + '>' + ms.beamFail + '</td><td>' + fx((ms.beamCnt - ms.beamFail) / ms.beamCnt * 100, 1) + '%</td></tr>'); }
    if (ms.colCnt) { h.push('<tr><td>混凝土柱</td><td>' + ms.colCnt + '</td><td>' + (ms.colCnt - ms.colFail) + '</td><td' + (ms.colFail ? ' class="or-txt-fail"' : '') + '>' + ms.colFail + '</td><td>' + fx((ms.colCnt - ms.colFail) / ms.colCnt * 100, 1) + '%</td></tr>'); }
    if (ms.braceCnt) { h.push('<tr><td>混凝土斜撑</td><td>' + ms.braceCnt + '</td><td>' + (ms.braceCnt - ms.braceFail) + '</td><td' + (ms.braceFail ? ' class="or-txt-fail"' : '') + '>' + ms.braceFail + '</td><td>' + fx((ms.braceCnt - ms.braceFail) / ms.braceCnt * 100, 1) + '%</td></tr>'); }
    if (ms.steelCnt) { h.push('<tr><td>钢结构构件</td><td>' + ms.steelCnt + '</td><td>' + (ms.steelCnt - ms.steelFail) + '</td><td' + (ms.steelFail ? ' class="or-txt-fail"' : '') + '>' + ms.steelFail + '</td><td>' + fx((ms.steelCnt - ms.steelFail) / ms.steelCnt * 100, 1) + '%</td></tr>'); }
    h.push('<tr class="cb-row-total"><td><b>全楼合计（总模型 ' + ms.total + ' 根）</b></td><td><b>' + ms.designed + '</b></td><td><b>' + ms.passed + '</b></td><td' + (ms.failed ? ' class="or-txt-fail"' : '') + '><b>' + ms.failed + '</b></td><td><b>' + fx(ms.passRate, 1) + '%</b></td></tr>');
    h.push('</tbody></table></div>');

    if (rep.failedMembers && rep.failedMembers.length) {
      h.push('<div class="cb-tbl-wrap" style="margin-top:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
      h.push('<th>杆号</th><th>楼层</th><th>类别</th><th>材料/截面</th><th>超限诊断详情</th><th>最大利用比</th>' + (forPrint ? '' : '<th>操作</th>'));
      h.push('</tr></thead><tbody>');
      rep.failedMembers.forEach(function (fm) {
        h.push('<tr class="or-row-fail">');
        h.push('<td style="text-align:center"><b>M' + fm.mid + '</b></td>');
        h.push('<td style="text-align:center">' + (fm.story ? (fm.story + 'F') : '—') + '</td>');
        h.push('<td style="text-align:center">' + esc(fm.kindLabel) + '</td>');
        h.push('<td style="text-align:center">' + esc(fm.mat) + ' / ' + esc(fm.secText) + '</td>');
        h.push('<td style="text-align:left">' + esc(fm.reasons) + '</td>');
        h.push('<td style="text-align:center">' + (fm.maxUtil > 0 ? fx(fm.maxUtil, 2) : '—') + '</td>');
        if (!forPrint) { h.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-or-mid="' + fm.mid + '">计算书</button></td>'); }
        h.push('</tr>');
      });
      h.push('</tbody></table></div>');
    } else if (ms.designed > 0) {
      h.push('<div class="cb-conclusion ok" style="margin-top:6px"><div class="cb-con-t">✔ 全楼 ' + ms.designed + ' 根已设计构件全部满足规范要求，无超限杆件。</div></div>');
    }
    return h.join("");
  }

  function drawPortalDriftSVG(rep, isLight) {
    var pal = palette(isLight), pd = rep.portalData || {};
    var dRows = (pd.eaveDriftRows || []).slice(0, 8);
    var fRows = (pd.rafterDeflRows || []).slice(0, 8);
    var W = 680, H = 190, padL = 70, padR = 40, padT = 28, padB = 26;
    var halfW = (W - padL - padR - 46) / 2;
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');

    function drawPanel(x0, title, rows, valKey, allowMm, limLabel) {
      svg.push('<text x="' + (x0 + halfW / 2) + '" y="17" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">' + esc(title) + '</text>');
      var plotH = H - padT - padB;
      if (!rows.length) {
        svg.push('<text x="' + (x0 + halfW / 2) + '" y="' + (padT + plotH / 2) + '" text-anchor="middle" font-size="10.5" fill="' + pal.muted + '">暂无工况数据</text>');
        return;
      }
      var maxV = Math.max(allowMm * 1.15, 1e-3);
      rows.forEach(function (r) { if ((r[valKey] || 0) * 1.15 > maxV) { maxV = (r[valKey] || 0) * 1.15; } });
      var rowH = plotH / rows.length, bh = Math.max(7, Math.min(16, rowH * 0.56));
      var limX = x0 + Math.min(1, allowMm / maxV) * halfW;
      rows.forEach(function (r, idx) {
        var yMid = padT + (idx + 0.5) * rowH;
        var v = r[valKey] || 0;
        var bw = Math.max(2, (v / maxV) * halfW);
        var col = r.ok ? pal.ok : pal.fail;
        svg.push('<text x="' + (x0 - 6) + '" y="' + (yMid + 3).toFixed(1) + '" text-anchor="end" font-size="9" fill="' + pal.text + '">' + esc(r.cid || r.label) + '</text>');
        svg.push('<rect x="' + x0.toFixed(1) + '" y="' + (yMid - bh / 2).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="' + col + '" fill-opacity="0.86"/>');
        svg.push('<text x="' + (x0 + bw + 4).toFixed(1) + '" y="' + (yMid + 3).toFixed(1) + '" font-size="8.5" fill="' + pal.muted + '">' + fx(v, 1) + 'mm</text>');
      });
      if (allowMm > 0) {
        svg.push('<line x1="' + limX.toFixed(1) + '" y1="' + padT + '" x2="' + limX.toFixed(1) + '" y2="' + (padT + plotH) + '" stroke="' + pal.fail + '" stroke-dasharray="3,2" stroke-width="1.2"/>');
        svg.push('<text x="' + limX.toFixed(1) + '" y="' + (H - 9) + '" text-anchor="middle" font-size="8.5" fill="' + pal.fail + '">限值 ' + esc(limLabel) + '</text>');
      }
    }
    drawPanel(padL, "柱顶水平位移（表3.3.1）", dRows, "dispMm", pd.driftAllowMm || 0, fx(pd.driftAllowMm || 0, 1) + "mm");
    drawPanel(padL + halfW + 76, "斜梁/屋脊挠度（表3.3.2）", fRows, "deflMm", pd.deflAllowMm || 0, fx(pd.deflAllowMm || 0, 1) + "mm");
    svg.push('</svg>');
    return svg.join("");
  }

  function drawPortalSteelBarSVG(rep, isLight) {
    var pal = palette(isLight), pd = rep.portalData || {};
    var rows = pd.steelBreakdown || [];
    var W = 520, H = Math.max(120, 42 + rows.length * 26), padL = 90, padR = 110, padT = 26, padB = 14;
    var pw = W - padL - padR, ph = H - padT - padB;
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">分项用钢量分布（合计 ' + fx((pd.totalSteelKg || 0) / 1000, 2) + ' t / ' + fx(pd.steelPerM2 || 0, 1) + ' kg/m²）</text>');
    if (!rows.length) {
      svg.push('<text x="' + (W / 2) + '" y="' + (H / 2 + 4) + '" text-anchor="middle" font-size="10.5" fill="' + pal.muted + '">无钢材统计数据</text></svg>');
      return svg.join("");
    }
    var maxKg = Math.max(1, Math.max.apply(null, rows.map(function (r) { return r.kg || 0; })));
    var colors = [pal.primary, pal.bar2, pal.warn, pal.ok, "#a855f7"];
    var rowH = ph / rows.length, bh = Math.max(10, Math.min(18, rowH * 0.62));
    rows.forEach(function (r, idx) {
      var yMid = padT + (idx + 0.5) * rowH;
      var bw = Math.max(2, (r.kg / maxKg) * pw);
      svg.push('<text x="' + (padL - 8) + '" y="' + (yMid + 3).toFixed(1) + '" text-anchor="end" font-size="9.5" fill="' + pal.text + '">' + esc(r.label) + '</text>');
      svg.push('<rect x="' + padL + '" y="' + (yMid - bh / 2).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="' + colors[idx % colors.length] + '" fill-opacity="0.88"/>');
      svg.push('<text x="' + (padL + bw + 6).toFixed(1) + '" y="' + (yMid + 3).toFixed(1) + '" font-size="9" fill="' + pal.muted + '">' + fx(r.ton, 2) + 't (' + fx(r.pct, 1) + '%)</text>');
    });
    svg.push('</svg>');
    return svg.join("");
  }

  function renderPortalHtml(rep, opts) {
    opts = opts || {};
    var isLight = !!opts.isLight;
    var forPrint = !!opts.forPrint;
    var mode = opts.reportMode === "brief" ? "brief" : "detail";
    var pd = rep.portalData || {}, ms = rep.memberStats, g = rep.geometry, st = rep.itemStats, c = rep.cfg;
    var spansTxt = (pd.spans || []).map(function (s) { return fx(s, 1) + "m"; }).join(" + ") || (fx(pd.totalSpan, 1) + "m");
    var med = pd.maxEaveDrift, mrd = pd.maxRafterDefl;
    var h = [];
    h.push('<div class="cb-doc or-doc">');

    if (!forPrint) {
      h.push('<div class="cb-toolbar">');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="openParams">⚙ 总信息参数</button>');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="exportHtml">📄 导出 HTML</button>');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="exportWord">📝 导出 Word</button>');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="copyTxt">📋 复制摘要</button>');
      h.push('<div class="cb-seg">');
      h.push('<button type="button" data-or-mode="brief" class="' + (mode === "brief" ? "active" : "") + '">简洁版（审图速查）</button>');
      h.push('<button type="button" data-or-mode="detail" class="' + (mode === "detail" ? "active" : "") + '">详细版（门刚8章）</button>');
      h.push('</div></div>');
    }

    if (mode === "detail" && !forPrint) {
      var pLinks = [
        ["or-p1", "1.概况参数"], ["or-p2", "2.指标汇总"], ["or-p3", "3.变形验算"], ["or-p4", "4.稳定·μx"],
        ["or-p5", "5.抗震专项"], ["or-p6", "6.柱梁台账"], ["or-p7", "7.柱脚反力"], ["or-p8", "8.用钢量诊断"]
      ];
      h.push('<div class="or-chnav">');
      pLinks.forEach(function (lk) { h.push('<button type="button" class="or-ch-btn" data-or-jump="' + lk[0] + '">' + lk[1] + '</button>'); });
      h.push('</div>');
    }

    // 顶部总评头卡片
    h.push('<div class="cb-header-card ' + (rep.overallOk ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-hc-top">');
    h.push('<div><div class="cb-hc-title">' + (mode === "brief" ? '门式刚架设计指标汇总表（简洁版 · PKPM STS / GB 51022）' : '门式刚架设计指标详细计算书（门刚 8 章 · GB 51022 / GB 50017 / 抗规）') + '</div>');
    h.push('<div class="cb-hc-sub">' + esc(rep.sys.label) + ' · ' + esc(rep.dim) + ' · ' + esc(rep.codeSteel) + ' · ' + esc(rep.seismicIntensity.label) + ' · ' + esc(pd.methodLabel || "") + '</div></div>');
    h.push(rep.overallOk ? '<span class="cb-badge ok">✔ 整体评判通过</span>' : '<span class="cb-badge fail">✘ 存在超限指标</span>');
    h.push('</div>');
    h.push('<div class="cb-kv-grid">');
    h.push('<div><span>跨度序列 / 总跨度</span><b>' + esc(spansTxt) + '（' + fx(pd.totalSpan, 1) + ' m）</b></div>');
    h.push('<div><span>檐口高度 / 屋脊高度 / 坡度</span><b>' + fx(pd.H_eave, 2) + ' m / ' + fx(pd.H_ridge, 2) + ' m / ' + fx(pd.slope * 100, 1) + '%</b></div>');
    h.push('<div><span>控制指标（共 ' + st.total + ' 项）</span><b>通过 ' + st.pass + ' · 超限 ' + st.fail + ' · 提示 ' + st.info + '</b></div>');
    h.push('<div><span>门刚构件统计</span><b>共 ' + ms.total + ' 根（柱 ' + pd.cols.length + ' / 梁 ' + pd.beams.length + (pd.braces.length ? (' / 撑 ' + pd.braces.length) : '') + '）· 超限 ' + ms.failed + '</b></div>');
    h.push('<div><span>基本风压 / 设防烈度 / Tg</span><b>' + fx(c.windW0, 2) + ' kN/m² · ' + esc(rep.seismicIntensity.label) + ' · ' + fx(c.tg, 2) + ' s</b></div>');
    h.push('<div><span>总用钢量 / 参考含钢量</span><b>' + fx((pd.totalSteelKg || 0) / 1000, 2) + ' t（' + fx(pd.steelPerM2, 1) + ' kg/m²' + (pd.isRefSpacing ? '，6m柱距' : '') + '）</b></div>');
    h.push('</div></div>');

    h.push(renderOverlimitBanner(rep));

    function renderPortalKpiCards() {
      var k = ['<div class="or-seven-grid">'];
      function card(tag, val, lim, stt) {
        var cls = (stt === "pass" || stt === "ok") ? "ok" : (stt === "fail" ? "fail" : "info");
        k.push('<div class="or-seven-card ' + cls + '"><div class="or-sc-top"><b>' + esc(tag) + '</b>' + statusBadge(stt) + '</div><div class="or-sc-val">' + esc(val) + '</div><div class="or-sc-lim">' + esc(lim) + '</div></div>');
      }
      card("柱顶位移角", med ? (fx(med.dispMm, 1) + "mm (" + (med.den ? "H/" + med.den : "≈0") + ")") : "—", "限值 H/" + pd.driftLimDen + " (" + fx(pd.driftAllowMm, 1) + "mm)", med ? (med.ok ? "pass" : "fail") : "info");
      card("斜梁/屋脊挠度", mrd ? (fx(mrd.deflMm, 1) + "mm (" + (mrd.den ? "L/" + mrd.den : "≈0") + ")") : "—", "限值 L/" + pd.deflLimDen + " (" + fx(pd.deflAllowMm, 1) + "mm)", mrd ? (mrd.ok ? "pass" : "fail") : "info");
      var colOk = pd.cols.length ? pd.cols.every(function (x) { return x.ok; }) : true;
      card("钢柱控制(4值)", "强" + fx(pd.colStrMax.val, 2) + " / 稳" + fx(Math.max(pd.colInMax.val, pd.colOutMax.val), 2), "λmax=" + fx(pd.colLamMax.val, 1) + " / [" + pd.colLamLim + "]", pd.cols.length ? (colOk ? "pass" : "fail") : "info");
      var bmOk = pd.beams.length ? pd.beams.every(function (x) { return x.ok; }) : true;
      card("钢梁控制(3值)", "强" + fx(pd.beamStrMax.val, 2) + " / 稳内" + fx(pd.beamInMax.val, 2), "稳外=" + fx(pd.beamOutMax.val, 2) + " ≤ 1.00", pd.beams.length ? (bmOk ? "pass" : "fail") : "info");
      var stabLabel = pd.secondOrder ? ("θ_II=" + fx(pd.secondOrder.maxThetaII, 4)) : (pd.buckling && pd.buckling.ok ? ("λcr=" + fx(pd.buckling.lambdaCr, 2)) : (pd.a08 && pd.a08.applicable ? ("λK=" + fx(pd.a08.lambdaK, 2)) : ("摇摆柱 " + pd.rockerCount + " 根")));
      var stabLim = pd.secondOrder ? ("B2≈" + fx((pd.secondOrder.thetaIICheck || {}).b2Eq, 3) + " (≤0.25)") : (pd.buckling && pd.buckling.ok ? ("B" + (pd.buckling.governingMode || 1) + " · " + (pd.buckling.is3D ? "3D" : "2D")) : (pd.a08 && pd.a08.applicable ? ("K=" + fx(pd.a08.Klat, 0) + " kN/m") : esc(pd.inPlaneMethod)));
      card("整体稳定·二阶", stabLabel, stabLim, pd.secondOrder ? (pd.secondOrder.failedRuns ? "fail" : "pass") : (pd.buckling && pd.buckling.ok ? (pd.buckling.lambdaCr >= 4.0 ? "pass" : "warn") : (pd.a08 && pd.a08.ok ? "pass" : "info")));
      card("用钢量经济指标", fx((pd.totalSteelKg || 0) / 1000, 2) + " t", fx(pd.steelPerM2, 1) + " kg/m² (" + (pd.isRefSpacing ? "按6m柱距" : "实测面积") + ")", "info");
      k.push('</div>');
      return k.join("");
    }

    function renderPortalChecklistTable() {
      var t = ['<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>序</th><th>类别</th><th>门刚控制指标项</th><th>规范条文</th><th>计算结果</th><th>规范限值</th><th>比值</th><th>结论</th></tr></thead><tbody>'];
      rep.items.forEach(function (it) {
        t.push('<tr' + (it.status === "fail" ? ' class="or-row-fail"' : '') + '>');
        t.push('<td style="text-align:center">' + it.index + '</td>');
        t.push('<td style="text-align:center;white-space:nowrap">' + esc(it.category) + '</td>');
        t.push('<td style="text-align:left"><b>' + esc(it.name) + '</b></td>');
        t.push('<td style="text-align:center;font-size:10px;white-space:nowrap">' + esc(it.clause) + '</td>');
        t.push('<td style="text-align:left">' + esc(it.calcText) + '</td>');
        t.push('<td style="text-align:center;white-space:nowrap">' + esc(it.limitText) + '</td>');
        t.push('<td style="text-align:center">' + esc(it.ratioText) + '</td>');
        t.push('<td style="text-align:center;white-space:nowrap">' + statusBadge(it.status) + '</td></tr>');
      });
      t.push('</tbody></table></div>');
      return t.join("");
    }

    function renderPortalColTable() {
      if (!pd.cols.length) { return '<div class="cb-subcell">当前模型未识别到钢柱构件。</div>'; }
      var t = ['<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>杆号</th><th>角色</th><th>截面 / 材质</th><th>长度(m)</th><th>强度比</th><th>面内稳</th><th>面外稳</th><th>λx / λy (限值)</th><th>腹板 hw/tw</th><th>翼缘 b1/tf</th><th>状态</th>' + (forPrint ? '' : '<th>计算书</th>') + '</tr></thead><tbody>'];
      pd.cols.forEach(function (cl) {
        t.push('<tr' + (!cl.ok ? ' class="or-row-fail"' : '') + '>');
        t.push('<td style="text-align:center"><b>M' + cl.mid + '</b></td>');
        t.push('<td style="text-align:center">' + esc(cl.role) + '</td>');
        t.push('<td style="text-align:left">' + esc(cl.secText) + ' / ' + esc(cl.mat) + '</td>');
        t.push('<td>' + fx(cl.L, 2) + '</td>');
        t.push('<td' + (cl.etaStrength > 1 ? ' class="or-txt-fail"' : '') + '>' + fx(cl.etaStrength, 2) + '</td>');
        t.push('<td' + (cl.etaStabIn > 1 ? ' class="or-txt-fail"' : '') + '>' + fx(cl.etaStabIn, 2) + '</td>');
        t.push('<td' + (cl.etaStabOut > 1 ? ' class="or-txt-fail"' : '') + '>' + fx(cl.etaStabOut, 2) + '</td>');
        t.push('<td style="text-align:center' + (!cl.lamOk ? ';color:#dc2626;font-weight:700' : '') + '">' + fx(cl.lamX, 1) + ' / ' + fx(cl.lamY, 1) + ' (' + cl.lamLim + ')</td>');
        t.push('<td style="text-align:center">' + esc(cl.webText) + '</td>');
        t.push('<td style="text-align:center">' + esc(cl.flgText) + '</td>');
        t.push('<td style="text-align:center">' + statusBadge(cl.ok ? "ok" : "fail") + '</td>');
        if (!forPrint) { t.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-or-mid="' + cl.mid + '">详情</button></td>'); }
        t.push('</tr>');
      });
      t.push('</tbody></table></div>');
      return t.join("");
    }

    function renderPortalBeamTable() {
      if (!pd.beams.length) { return '<div class="cb-subcell">当前模型未识别到屋面斜梁构件。</div>'; }
      var t = ['<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>杆号</th><th>角色</th><th>截面 / 材质</th><th>长度(m)</th><th>强度比</th><th>面内稳</th><th>面外稳</th><th>腹板 hw/tw</th><th>翼缘 b1/tf</th><th>状态</th>' + (forPrint ? '' : '<th>计算书</th>') + '</tr></thead><tbody>'];
      pd.beams.forEach(function (bm) {
        t.push('<tr' + (!bm.ok ? ' class="or-row-fail"' : '') + '>');
        t.push('<td style="text-align:center"><b>M' + bm.mid + '</b></td>');
        t.push('<td style="text-align:center">' + esc(bm.role) + '</td>');
        t.push('<td style="text-align:left">' + esc(bm.secText) + ' / ' + esc(bm.mat) + '</td>');
        t.push('<td>' + fx(bm.L, 2) + '</td>');
        t.push('<td' + (bm.etaStrength > 1 ? ' class="or-txt-fail"' : '') + '>' + fx(bm.etaStrength, 2) + '</td>');
        t.push('<td' + (bm.etaStabIn > 1 ? ' class="or-txt-fail"' : '') + '>' + fx(bm.etaStabIn, 2) + '</td>');
        t.push('<td' + (bm.etaStabOut > 1 ? ' class="or-txt-fail"' : '') + '>' + fx(bm.etaStabOut, 2) + '</td>');
        t.push('<td style="text-align:center">' + esc(bm.webText) + '</td>');
        t.push('<td style="text-align:center">' + esc(bm.flgText) + '</td>');
        t.push('<td style="text-align:center">' + statusBadge(bm.ok ? "ok" : "fail") + '</td>');
        if (!forPrint) { t.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-or-mid="' + bm.mid + '">详情</button></td>'); }
        t.push('</tr>');
      });
      t.push('</tbody></table></div>');
      return t.join("");
    }

    if (mode === "brief") {
      // ===== 门刚简洁版（审图速查） =====
      h.push('<div class="cb-sec"><h3>一、门式刚架核心指标速查（GB 51022-2015 / GB 50017）</h3>' + renderPortalKpiCards() + '</div>');
      h.push('<div class="cb-sec"><h3>二、规范控制指标核查汇总（通过 ' + st.pass + ' · 超限 ' + st.fail + ' · 提示 ' + st.info + '）</h3>' + renderPortalChecklistTable() + '</div>');
      h.push('<div class="cb-sec"><h3>三、超限构件与柱脚反力包络速查</h3>');
      if (rep.failedMembers && rep.failedMembers.length) {
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>杆号</th><th>类别</th><th>截面/材质</th><th>超限原因</th><th>最大利用比</th>' + (forPrint ? '' : '<th>操作</th>') + '</tr></thead><tbody>');
        rep.failedMembers.forEach(function (fm) {
          h.push('<tr class="or-row-fail"><td style="text-align:center"><b>M' + fm.mid + '</b></td><td style="text-align:center">' + esc(fm.kindLabel) + '</td><td style="text-align:center">' + esc(fm.secText) + ' / ' + esc(fm.mat) + '</td><td style="text-align:left">' + esc(fm.reasons) + '</td><td style="text-align:center">' + fx(fm.maxUtil, 2) + '</td>' + (forPrint ? '' : '<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-or-mid="' + fm.mid + '">计算书</button></td>') + '</tr>');
        });
        h.push('</tbody></table></div>');
      } else {
        h.push('<div class="cb-conclusion ok"><div class="cb-con-t">✔ 全部 ' + ms.designed + ' 根门刚构件均满足规范要求，无超限杆件。</div></div>');
      }
      h.push('<div class="cb-tbl-wrap" style="margin-top:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>最大柱脚压力 Rz,max</th><th>最大上拔力 Rz,min</th><th>最大水平剪力 Vmax</th><th>最大柱脚弯矩 Mmax</th><th>总用钢量</th><th>参考含钢量</th></tr></thead><tbody>');
      h.push('<tr><td>' + fx(pd.maxComp, 1) + ' kN' + (pd.maxCompInfo ? (' (N' + pd.maxCompInfo.nid + '/' + pd.maxCompInfo.cid + ')') : '') + '</td>');
      h.push('<td' + (pd.maxUplift < -1e-3 ? ' class="or-txt-fail"' : '') + '>' + fx(pd.maxUplift, 1) + ' kN' + (pd.maxUpliftInfo ? (' (N' + pd.maxUpliftInfo.nid + '/' + pd.maxUpliftInfo.cid + ')') : '') + '</td>');
      h.push('<td>' + fx(pd.maxShear, 1) + ' kN</td><td>' + fx(pd.maxMoment, 1) + ' kN·m</td>');
      h.push('<td><b>' + fx((pd.totalSteelKg || 0) / 1000, 2) + ' t</b></td><td><b>' + fx(pd.steelPerM2, 1) + ' kg/m²</b></td></tr>');
      h.push('</tbody></table></div></div>');
    } else {
      // ===== 门刚详细版：专属 8 大章节 =====
      // 第 1 章
      h.push('<div class="cb-sec" id="or-p1"><h3>第 1 章 工程概况、设计参数与荷载组合</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><tbody>');
      h.push('<tr><th>结构体系</th><td style="text-align:left">' + esc(rep.sys.label) + '（' + esc(rep.dim) + '）</td><th>执行规范</th><td style="text-align:left">' + esc(rep.codeSteel) + ' / GB 50017-2017 / GB 50011 / ' + esc(c.loadCode || "GB55001") + '</td></tr>');
      h.push('<tr><th>跨度与高度</th><td style="text-align:left">' + esc(spansTxt) + '（总跨 ' + fx(pd.totalSpan, 2) + 'm），檐高 ' + fx(pd.H_eave, 2) + 'm，脊高 ' + fx(pd.H_ridge, 2) + 'm，坡度 ' + fx(pd.slope * 100, 1) + '%</td><th>计算模型规模</th><td style="text-align:left">' + g.nodes + ' 节点 / ' + g.members + ' 杆件（边柱/中柱/摇摆柱/斜梁）</td></tr>');
      h.push('<tr><th>风与地震参数</th><td style="text-align:left">w0=' + fx(c.windW0, 2) + ' kN/m²（' + esc(c.windRoughness) + '类）；' + esc(rep.seismicIntensity.label) + '，' + esc(SITE_CLASSES[c.siteClass] || c.siteClass) + '，Tg=' + fx(c.tg, 2) + 's，ζ=' + fx(c.dampingRatio, 2) + '</td><th>计算长度/分析方法</th><td style="text-align:left">' + esc(pd.methodLabel || "") + '</td></tr>');
      h.push('<tr><th>变形限值参考</th><td colspan="3" style="text-align:left">表3.3.1 柱顶水平位移：无吊车轻钢墙板 <b>H/60</b>，无吊车砌体墙 H/240，地面操作吊车 H/180，驾驶室吊车 H/400（当前取 <b>H/' + pd.driftLimDen + '</b>）；表3.3.2 斜梁挠度：压型钢板屋面 <b>L/180</b>，有吊顶 L/240，悬挂吊车 L/400（当前取 <b>L/' + pd.deflLimDen + '</b>）。</td></tr>');
      h.push('</tbody></table></div>');
      if (rep.combosList && rep.combosList.length) {
        h.push('<details class="cb-details"' + (forPrint ? ' open' : '') + '><summary>荷载组合全表（共 ' + rep.combosList.length + ' 组，启用 ' + rep.comboCount + ' 组）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>序</th><th>组合名称</th><th>类别</th><th>地震组合</th><th>组合表达式</th></tr></thead><tbody>');
        rep.combosList.forEach(function (cb) {
          h.push('<tr><td style="text-align:center">' + cb.index + '</td><td style="text-align:left">' + esc(cb.name) + '</td><td style="text-align:center">' + esc(cb.category) + '</td><td style="text-align:center">' + (cb.seismic ? '是' : '否') + '</td><td style="text-align:left">' + esc(cb.formula) + '</td></tr>');
        });
        h.push('</tbody></table></div></details>');
      }
      h.push('</div>');

      // 第 2 章
      h.push('<div class="cb-sec" id="or-p2"><h3>第 2 章 整体控制指标评判汇总</h3>' + renderPortalKpiCards() + renderPortalChecklistTable() + '</div>');

      // 第 3 章
      h.push('<div class="cb-sec" id="or-p3"><h3>第 3 章 变形验算（柱顶水平位移与斜梁挠度）</h3>');
      h.push('<div style="margin-bottom:8px">' + drawPortalDriftSVG(rep, isLight) + '</div>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>工况/组合</th><th>方向</th><th>控制节点</th><th>柱顶水平位移 (mm)</th><th>位移角 Δ/H</th><th>规范限值 (表3.3.1)</th><th>比值</th><th>结论</th></tr></thead><tbody>');
      (pd.eaveDriftRows || []).forEach(function (r) {
        h.push('<tr' + (!r.ok ? ' class="or-row-fail"' : '') + '><td style="text-align:left">' + esc(r.label) + '</td><td style="text-align:center">' + r.axis.toUpperCase() + '</td><td style="text-align:center">N' + (r.nodeId != null ? r.nodeId : '—') + '</td><td>' + fx(r.dispMm, 2) + '</td><td style="text-align:center">' + (r.den ? ('1/' + r.den) : '≈0') + '</td><td style="text-align:center">H/' + r.limDen + ' (' + fx(r.allowMm, 2) + 'mm)</td><td>' + fx(r.util, 3) + '</td><td style="text-align:center">' + statusBadge(r.ok ? "ok" : "fail") + '</td></tr>');
      });
      h.push('</tbody></table></div>');
      h.push('<div class="cb-tbl-wrap" style="margin-top:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>工况/组合</th><th>控制节点</th><th>斜梁/屋脊挠度 (mm)</th><th>挠跨比 f/L</th><th>规范限值 (表3.3.2)</th><th>比值</th><th>结论</th></tr></thead><tbody>');
      (pd.rafterDeflRows || []).forEach(function (r) {
        h.push('<tr' + (!r.ok ? ' class="or-row-fail"' : '') + '><td style="text-align:left">' + esc(r.label) + '</td><td style="text-align:center">N' + (r.nodeId != null ? r.nodeId : '—') + '</td><td>' + fx(r.deflMm, 2) + '</td><td style="text-align:center">' + (r.den ? ('L/' + r.den) : '≈0') + '</td><td style="text-align:center">L/' + r.limDen + ' (' + fx(r.allowMm, 2) + 'mm)</td><td>' + fx(r.util, 3) + '</td><td style="text-align:center">' + statusBadge(r.ok ? "ok" : "fail") + '</td></tr>');
      });
      h.push('</tbody></table></div></div>');

      // 第 4 章
      h.push('<div class="cb-sec" id="or-p4"><h3>第 4 章 整体稳定、二阶效应与柱计算长度汇总</h3>');
      h.push('<div class="cb-subcell" style="margin-bottom:6px"><b>当前分析与计算长度方法</b>：' + esc(pd.methodLabel || "") + ' &nbsp;|&nbsp; 摇摆柱数量：<b>' + pd.rockerCount + ' 根</b></div>');
      if (pd.secondOrder) {
        var tcD = pd.secondOrder.thetaIICheck || {};
        h.push('<div class="cb-tbl-wrap" style="margin-bottom:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>规范条文</th><th>最大 θ_II</th><th>等效 B2</th><th>假想力 Hn,max</th><th>刚度折减 EI / EA</th><th>运行/失败</th><th>判别结论</th></tr></thead><tbody>');
        h.push('<tr><td style="text-align:center">' + esc(pd.secondOrder.codeRef || "GB 50017 §5.4/§5.5") + '</td><td><b>' + fx(pd.secondOrder.maxThetaII, 4) + '</b></td><td>' + fx(tcD.b2Eq, 3) + '</td><td>' + fx(pd.secondOrder.maxNotional, 2) + ' kN</td><td style="text-align:center">' + fx(pd.secondOrder.eiFactor, 2) + ' / ' + fx(pd.secondOrder.eaFactor, 2) + '</td><td style="text-align:center">' + pd.secondOrder.runCount + ' / ' + pd.secondOrder.failedRuns + '</td><td style="text-align:left">' + esc(tcD.verdict || "") + '</td></tr>');
        h.push('</tbody></table></div>');
      } else if (pd.buckling && pd.buckling.ok) {
        h.push('<div class="cb-tbl-wrap" style="margin-bottom:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>分析维度</th><th>最小整体 λcr</th><th>控制阶次</th><th>参考荷载</th><th>跳过局部模态</th><th>说明</th></tr></thead><tbody>');
        h.push('<tr><td style="text-align:center">' + (pd.buckling.is3D ? '3D 空间' : '2D 平面') + '</td><td><b>' + fx(pd.buckling.lambdaCr, 3) + '</b></td><td style="text-align:center">B' + (pd.buckling.governingMode || 1) + '</td><td>' + esc(pd.buckling.refCaseLabel || '控制组合') + '</td><td style="text-align:center">' + (pd.buckling.skippedLocalCount || 0) + ' 阶</td><td style="text-align:left">' + esc(pd.buckling.note || '') + '</td></tr>');
        h.push('</tbody></table></div>');
      } else if (pd.a08 && pd.a08.applicable) {
        h.push('<div class="cb-tbl-wrap" style="margin-bottom:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>整体抗侧刚度 K (kN/m)</th><th>竖向压力折算 Q (kN/m)</th><th>无量纲参数 λK</th><th>摇摆柱数</th><th>说明</th></tr></thead><tbody>');
        h.push('<tr><td>' + fx(pd.a08.Klat, 1) + '</td><td>' + fx(pd.a08.Qall, 1) + '</td><td><b>' + fx(pd.a08.lambdaK, 3) + '</b></td><td style="text-align:center">' + pd.a08.rockerCount + '</td><td style="text-align:left">' + esc(pd.a08.note || "") + '</td></tr>');
        h.push('</tbody></table></div>');
      }
      if (pd.stabilityCompare && Array.isArray(pd.stabilityCompare.rows) && pd.stabilityCompare.rows.length) {
        var scOr = pd.stabilityCompare;
        var hasM5Or = scOr.methods.indexOf("direct_elastic") >= 0;
        var s3o = scOr.summaries.buckling || {}, s4o = scOr.summaries.second_order_elastic || {}, s5o = scOr.summaries.direct_elastic || {};
        h.push('<div class="cb-subcell" style="margin:6px 0 4px"><b>多方法稳定校核同台对比</b>（' +
          (hasM5Or ? '方法三 屈曲 vs 方法四 §5.4 vs 方法五 §5.5' : '方法三 屈曲 vs 方法四 §5.4') +
          ' · 方法四口径：' + esc(scOr.m4SolveSource === "independent_unreduced" ? "独立未折减二阶求解" : (scOr.m4SolveSource === "shared_same_stiffness" ? "同刚度复用" : "主分析")) +
          ' · 判定翻转 <b>' + (scOr.flipCount || 0) + '</b> 根 · 偏差&gt;10% <b>' + (scOr.warnDiffCount || 0) + '</b> 根）</div>');
        h.push('<div class="cb-tbl-wrap" style="margin-bottom:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>方法</th><th>ηmax</th><th>控制杆</th><th>超限 / 总数</th><th>关键参数</th></tr></thead><tbody>');
        h.push('<tr><td style="text-align:left">方法三 · 弹性屈曲反算法</td><td><b>' + fx(s3o.maxEta || 0, 3) + '</b></td><td style="text-align:center">M' + (s3o.ctrlMid || '—') + '</td><td style="text-align:center">' + (s3o.failCount || 0) + ' / ' + (s3o.totalCount || 0) + '</td><td style="text-align:left">λcr=' + fx((scOr.bucklingMeta && scOr.bucklingMeta.lambdaCr) || 0, 2) + (scOr.bucklingMeta && scOr.bucklingMeta.numModesSolved ? ('（' + scOr.bucklingMeta.numModesSolved + '阶）') : '') + '</td></tr>');
        h.push('<tr><td style="text-align:left">方法四 · GB 50017 §5.4 二阶弹性法</td><td><b>' + fx(s4o.maxEta || 0, 3) + '</b></td><td style="text-align:center">M' + (s4o.ctrlMid || '—') + '</td><td style="text-align:center">' + (s4o.failCount || 0) + ' / ' + (s4o.totalCount || 0) + '</td><td style="text-align:left">μ=1.0 保留 φ · θ_II=' + fx((scOr.m4SecondOrder && scOr.m4SecondOrder.maxThetaII) || 0, 4) + '</td></tr>');
        if (hasM5Or) {
          h.push('<tr><td style="text-align:left">方法五 · GB 50017 §5.5 直接分析法</td><td><b>' + fx(s5o.maxEta || 0, 3) + '</b></td><td style="text-align:center">M' + (s5o.ctrlMid || '—') + '</td><td style="text-align:center">' + (s5o.failCount || 0) + ' / ' + (s5o.totalCount || 0) + '</td><td style="text-align:left">表5.2.2+B1 · EI=' + fx((scOr.m5SecondOrder && scOr.m5SecondOrder.eiFactor) || 1, 2) + '</td></tr>');
        }
        h.push('</tbody></table></div>');
      }
      if (pd.cols.length) {
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>柱号</th><th>角色</th><th>长度 L(m)</th><th>大端/控制截面</th><th>方法</th><th>μx</th><th>l0x (m)</th><th>l0y (m)</th><th>λx</th><th>λy</th><th>限值</th><th>结论</th></tr></thead><tbody>');
        pd.cols.forEach(function (cl) {
          h.push('<tr' + (!cl.lamOk ? ' class="or-row-fail"' : '') + '><td style="text-align:center"><b>M' + cl.mid + '</b></td><td style="text-align:center">' + esc(cl.role) + '</td><td>' + fx(cl.L, 2) + '</td><td style="text-align:left">' + esc(cl.secText) + '</td><td style="text-align:center">' + esc(cl.method || pd.inPlaneMethod) + '</td><td><b>' + fx(cl.muX, 2) + '</b></td><td>' + fx(cl.l0x, 2) + '</td><td>' + fx(cl.l0y, 2) + '</td><td>' + fx(cl.lamX, 1) + '</td><td>' + fx(cl.lamY, 1) + '</td><td style="text-align:center">' + cl.lamLim + '</td><td style="text-align:center">' + statusBadge(cl.lamOk ? "ok" : "fail") + '</td></tr>');
        });
        h.push('</tbody></table></div>');
      }
      h.push('</div>');

      // 第 5 章
      var sc = pd.seismicCheck;
      h.push('<div class="cb-sec" id="or-p5"><h3>第 5 章 抗震专项核查（GB 51022-2015 §4.4 / §3.4.3 / GB 50011）</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>核查项目</th><th>规范条文</th><th>当前数值 / 状态</th><th>规范要求</th><th>结论</th></tr></thead><tbody>');
      h.push('<tr><td style="text-align:left"><b>设防烈度 / 场地 / 阻尼比</b></td><td style="text-align:center">GB 50011 §5.1.5</td><td style="text-align:left">' + esc(sc.intensity) + ' · ' + esc(SITE_CLASSES[c.siteClass] || c.siteClass) + ' · Tg=' + fx(c.tg, 2) + 's · ζ=' + fx(c.dampingRatio, 2) + '</td><td style="text-align:left">单层轻钢门刚周期不折减 ψT=1.00</td><td style="text-align:center">' + statusBadge("info") + '</td></tr>');
      h.push('<tr' + (sc.needVertSeis && !sc.vertSeisEnabled ? ' class="or-row-fail"' : '') + '><td style="text-align:left"><b>8/9 度竖向地震作用</b></td><td style="text-align:center">GB 51022 §4.4.2</td><td style="text-align:left">' + (sc.needVertSeis ? ('应计竖向地震 ' + sc.vertSeisPct + '%G（当前：' + (sc.vertSeisEnabled ? '已启用' : '未启用') + '）') : '设防烈度 ≤7度半，无需单算') + '</td><td style="text-align:left">8度取10%G，9度取20%G</td><td style="text-align:center">' + statusBadge((sc.needVertSeis && !sc.vertSeisEnabled) ? "warn" : "ok") + '</td></tr>');
      h.push('<tr' + (!sc.seiLamOk ? ' class="or-row-fail"' : '') + '><td style="text-align:left"><b>地震控制钢柱长细比</b></td><td style="text-align:center">GB 51022 §3.4.3</td><td style="text-align:left">λmax = ' + fx(sc.colLamMax, 1) + (sc.hasSeisCombo ? '（含地震组合）' : '（当前非地震控制）') + '</td><td style="text-align:left">地震控制 ≤ 150，非地震 ≤ 180</td><td style="text-align:center">' + statusBadge(sc.seiLamOk ? "ok" : "warn") + '</td></tr>');
      h.push('<tr><td style="text-align:left"><b>水平地震基底剪重比 V_E / G</b></td><td style="text-align:center">GB 50011 §5.2.5</td><td style="text-align:left">' + (sc.hasBaseShearEx ? ('V_E=' + fx(sc.baseShearEx, 1) + ' kN，剪重比 ' + fx(sc.baseShearRatioPct, 2) + '%') : '当前模型无 Ex 地震工况结果') + '</td><td style="text-align:left">仅供参考（轻钢单层阻尼比小，按实际振型/静力法）</td><td style="text-align:center">' + statusBadge("info") + '</td></tr>');
      h.push('</tbody></table></div></div>');

      // 第 6 章
      h.push('<div class="cb-sec" id="or-p6"><h3>第 6 章 钢柱（4值）与钢梁（3值）构件设计明细台账</h3>');
      h.push('<div style="font-size:11.5px;font-weight:700;margin:4px 0">6.1 钢柱设计台账（强 / 面内稳 / 面外稳 / 长细比 λx·λy）</div>' + renderPortalColTable());
      h.push('<div style="font-size:11.5px;font-weight:700;margin:10px 0 4px">6.2 屋面斜梁设计台账（强 / 面内稳 / 面外稳）</div>' + renderPortalBeamTable());
      h.push('</div>');

      // 第 7 章
      h.push('<div class="cb-sec" id="or-p7"><h3>第 7 章 柱脚反力包络与静力平衡校核</h3>');
      h.push('<div class="cb-tbl-wrap" style="margin-bottom:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>包络项目</th><th>数值</th><th>控制节点</th><th>控制工况</th><th>基础设计提示</th></tr></thead><tbody>');
      h.push('<tr><td style="text-align:left"><b>最大压力 Rz,max</b></td><td>' + fx(pd.maxComp, 2) + ' kN</td><td style="text-align:center">' + (pd.maxCompInfo ? ('N' + pd.maxCompInfo.nid) : '—') + '</td><td style="text-align:center">' + esc(pd.maxCompInfo ? pd.maxCompInfo.cid : '—') + '</td><td style="text-align:left">用于基础承载力与地脚锚栓承压验算</td></tr>');
      h.push('<tr' + (pd.maxUplift < -1e-3 ? ' class="or-row-fail"' : '') + '><td style="text-align:left"><b>最大上拔力 Rz,min</b></td><td>' + fx(pd.maxUplift, 2) + ' kN</td><td style="text-align:center">' + (pd.maxUpliftInfo ? ('N' + pd.maxUpliftInfo.nid) : '—') + '</td><td style="text-align:center">' + esc(pd.maxUpliftInfo ? pd.maxUpliftInfo.cid : '—') + '</td><td style="text-align:left">' + (pd.maxUplift < -1e-3 ? '存在净拉力，须复核锚栓抗拔与基础抗浮' : '无净上拔力') + '</td></tr>');
      h.push('<tr><td style="text-align:left"><b>最大水平剪力 Vmax</b></td><td>' + fx(pd.maxShear, 2) + ' kN</td><td style="text-align:center">' + (pd.maxShearInfo ? ('N' + pd.maxShearInfo.nid) : '—') + '</td><td style="text-align:center">' + esc(pd.maxShearInfo ? pd.maxShearInfo.cid : '—') + '</td><td style="text-align:left">用于抗剪键 / 锚栓受剪验算</td></tr>');
      h.push('<tr><td style="text-align:left"><b>最大柱脚弯矩 Mmax</b></td><td>' + fx(pd.maxMoment, 2) + ' kN·m</td><td style="text-align:center">' + (pd.maxMomentInfo ? ('N' + pd.maxMomentInfo.nid) : '—') + '</td><td style="text-align:center">' + esc(pd.maxMomentInfo ? pd.maxMomentInfo.cid : '—') + '</td><td style="text-align:left">刚接柱脚底板与锚栓拉弯验算</td></tr>');
      h.push('</tbody></table></div>');
      if (pd.rxnCases && pd.rxnCases.length && pd.rxnNodeRows && pd.rxnNodeRows.length) {
        h.push('<div class="cb-tbl-wrap" style="margin-bottom:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>柱脚节点</th><th>工况</th><th>Rx (kN)</th><th>Rz (kN, 压+)</th><th>弯矩 M (kN·m)</th></tr></thead><tbody>');
        pd.rxnNodeRows.forEach(function (nr) {
          pd.rxnCases.forEach(function (cid) {
            var rv = nr.byCase[cid];
            if (!rv) { return; }
            var mv = rv.rmz != null ? rv.rmz : (Math.abs(rv.rmy) >= Math.abs(rv.rmx) ? rv.rmy : rv.rmx);
            h.push('<tr><td style="text-align:center"><b>N' + nr.nodeId + '</b></td><td style="text-align:center">' + esc(cid) + '</td><td>' + fx(rv.rx, 2) + '</td><td' + (rv.rz < -1e-3 ? ' class="or-txt-fail"' : '') + '>' + fx(rv.rz, 2) + '</td><td>' + fx(mv, 2) + '</td></tr>');
          });
        });
        h.push('</tbody></table></div>');
      }
      if (rep.equilibrium && rep.equilibrium.length) {
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>工况</th><th>外载 Fx (kN)</th><th>反力 Rx (kN)</th><th>外载竖向 Fv (kN)</th><th>反力竖向 Rv (kN)</th><th>相对误差 %</th><th>平衡状态</th></tr></thead><tbody>');
        rep.equilibrium.forEach(function (eq) {
          var isVertZ = Math.abs(eq.extFz || 0) >= Math.abs(eq.extFy || 0) && Math.abs(eq.rz || 0) >= Math.abs(eq.ry || 0);
          var fV = isVertZ ? eq.extFz : eq.extFy;
          var rV = isVertZ ? eq.rz : eq.ry;
          h.push('<tr><td style="text-align:center">' + esc(eq.caseId) + '</td><td>' + fx(eq.extFx, 2) + '</td><td>' + fx(eq.rx, 2) + '</td><td>' + fx(fV, 2) + '</td><td>' + fx(rV, 2) + '</td><td>' + fx(eq.errPct, 4) + '%</td><td style="text-align:center">' + statusBadge(eq.ok ? "ok" : "warn") + '</td></tr>');
        });
        h.push('</tbody></table></div>');
      }
      h.push('</div>');

      // 第 8 章
      h.push('<div class="cb-sec" id="or-p8"><h3>第 8 章 分项用钢量统计与合理性诊断结论</h3>');
      h.push('<div style="margin-bottom:8px">' + drawPortalSteelBarSVG(rep, isLight) + '</div>');
      h.push('<div class="cb-tbl-wrap" style="margin-bottom:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>构件分类</th><th>数量 (根)</th><th>重量 (kg)</th><th>重量 (t)</th><th>占比 %</th><th>单方含钢量 (kg/m²)</th></tr></thead><tbody>');
      (pd.steelBreakdown || []).forEach(function (sb) {
        h.push('<tr><td style="text-align:left">' + esc(sb.label) + '</td><td style="text-align:center">' + sb.count + '</td><td>' + fx(sb.kg, 1) + '</td><td>' + fx(sb.ton, 3) + '</td><td>' + fx(sb.pct, 1) + '%</td><td>' + fx(sb.kgPerM2, 2) + '</td></tr>');
      });
      h.push('<tr class="cb-row-total"><td style="text-align:left"><b>合计（' + (pd.isRefSpacing ? '按6.0m柱距参考面积 ' : '实际面积 ') + fx(g.equivArea, 1) + ' m²）</b></td><td style="text-align:center"><b>' + ms.total + '</b></td><td><b>' + fx(pd.totalSteelKg, 1) + '</b></td><td><b>' + fx((pd.totalSteelKg || 0) / 1000, 3) + '</b></td><td><b>100.0%</b></td><td><b>' + fx(pd.steelPerM2, 2) + '</b></td></tr>');
      h.push('</tbody></table></div>');
      var ps = rep.sanityChecks || {};
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>诊断项目</th><th>状态</th><th>诊断说明</th></tr></thead><tbody>');
      [["静力反力平衡", ps.balance], ["柱脚风吸上拔", ps.uplift], ["腹板加劲肋核查", ps.webStiff], ["高烈度竖向地震", ps.highSeis], ["超限汇总", ps.overlimits]].forEach(function (pair) {
        if (!pair[1]) { return; }
        h.push('<tr><td style="text-align:left;width:24%"><b>' + pair[0] + '</b></td><td style="text-align:center;width:12%">' + statusBadge(pair[1].status) + '</td><td style="text-align:left">' + esc(pair[1].note) + '</td></tr>');
      });
      h.push('</tbody></table></div></div>');
    }

    h.push('<div class="cb-conclusion ' + (rep.overallOk ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-con-t">' + (rep.overallOk ? '✔ 门式刚架总体评判结论：全部变形、整体稳定、构件承载力及长细比均满足规范要求。' : '✘ 门式刚架总体评判结论：共检出 ' + st.fail + ' 项整体指标超限、' + ms.failed + ' 根构件设计超限，请按清单调整截面或支撑后复算。') + '</div>');
    h.push('<div class="cb-sign-row"><span>报表模式：' + (mode === "brief" ? "门刚简洁版（审图速查）" : "门刚详细版（8 章 · GB 51022-2015 / GB 50017）") + '</span><span>校核：' + st.total + ' 项指标 / ' + ms.designed + ' 构件</span></div>');
    h.push('</div></div>');
    return h.join("");
  }

  function renderHtml(rep, opts) {
    if (rep && rep.isPortal) { return renderPortalHtml(rep, opts); }
    opts = opts || {};
    var isLight = !!opts.isLight;
    var forPrint = !!opts.forPrint;
    var mode = opts.reportMode === "brief" ? "brief" : "detail";
    var ms = rep.memberStats, g = rep.geometry, st = rep.itemStats, km = rep.keyMetrics, m = rep.materials;
    var detAttr = forPrint ? " open" : "";
    var h = [];
    h.push('<div class="cb-doc or-doc">');

    // 顶部交互工具条
    if (!forPrint) {
      h.push('<div class="cb-toolbar">');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="openParams">⚙ 总信息参数</button>');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="exportHtml">📄 导出 HTML</button>');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="exportWord">📝 导出 Word</button>');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="copyTxt">📋 复制摘要</button>');
      h.push('<div class="cb-seg">');
      h.push('<button type="button" data-or-mode="brief" class="' + (mode === "brief" ? "active" : "") + '">简洁版（审图速查）</button>');
      h.push('<button type="button" data-or-mode="detail" class="' + (mode === "detail" ? "active" : "") + '">详细版（综合指标11章）</button>');
      h.push('</div></div>');
    }

    // 详细版吸顶 10 章快速跳转导航条
    if (mode === "detail" && !forPrint) {
      var chLinks = [
        ["or-ch1", "1.概况参数"], ["or-ch2", "2.综合指标"], ["or-ch3", "3.质心刚心"],
        ["or-ch4", "4.动力反应谱"], ["or-ch5", "5.分工况位移"], ["or-ch6", "6.刚度薄弱层"],
        ["or-ch7", "7.剪重倾覆"], ["or-ch8", "8.静力平衡"], ["or-ch9", "9.构件台账"], ["or-ch10", "10.工程量"], ["or-ch11", "11.合理性判断"]
      ];
      h.push('<div class="or-chnav">');
      chLinks.forEach(function (c) {
        h.push('<button type="button" class="or-ch-btn" data-or-jump="' + c[0] + '">' + c[1] + '</button>');
      });
      h.push('</div>');
    }

    // 顶部总评头卡片
    h.push('<div class="cb-header-card ' + (rep.overallOk ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-hc-top">');
    h.push('<div><div class="cb-hc-title">' + (mode === "brief" ? '结构综合指标汇总表（简洁版 · 审图速查）' : '结构综合指标详细计算书（综合指标 11 章 · 含结果合理性判断）') + '</div>');
    h.push('<div class="cb-hc-sub">' + esc(rep.sys.label) + ' · ' + esc(rep.dim) + ' · ' + esc(rep.codeConc) + ' / ' + esc(rep.codeSteel) + ' · ' + esc(rep.seismicIntensity.label) + ' · ' + esc(rep.seismicGradeLabel) + ' · Tg=' + fx(rep.cfg.tg, 2) + 's</div></div>');
    h.push(rep.overallOk ? '<span class="cb-badge ok">✔ 整体评判通过</span>' : '<span class="cb-badge fail">✘ 存在超限指标</span>');
    h.push('</div>');
    h.push('<div class="cb-kv-grid">');
    h.push('<div><span>总体控制指标（共 ' + st.total + ' 项）</span><b>通过 ' + st.pass + ' · 超限 ' + st.fail + ' · 提示 ' + st.info + '</b></div>');
    h.push('<div><span>全楼构件统计</span><b>共 ' + ms.total + ' 根 · 已设计 ' + ms.designed + ' · 超限 ' + ms.failed + '</b></div>');
    h.push('<div><span>建筑规模（层数 / 总高）</span><b>' + g.stories + ' 层 / ' + fx(g.height, 2) + ' m（' + g.nodes + ' 节点）</b></div>');
    h.push('<div><span>总重力代表值 ΣG</span><b>' + fx(g.totalG, 1) + ' kN（恒 ' + fx(g.totalD, 0) + ' / 活 ' + fx(g.totalL, 0) + '）</b></div>');
    h.push('<div><span>最大位移角 / 基本周期</span><b>' + (km.maxThetaDen ? ('1/' + km.maxThetaDen) : '≈0') + ' / T1\'=' + fx(km.T1red, 3) + 's</b></div>');
    h.push('<div><span>技术经济指标（含钢量参考）</span><b>砼 ' + fx(m.concVol, 2) + 'm³ · 筋 ' + fx(m.rebarWt / 1000, 2) + 't (' + fx(m.rebarPerM2, 1) + 'kg/m²)</b></div>');
    var v02Txt = (rep.v02qSummary && rep.v02qSummary.appliedCount > 0) ? ("已调整 " + rep.v02qSummary.appliedCount + " 层 (最大×" + fx(rep.v02qSummary.maxAmp, 2) + ")") : (rep.cfg.v02qAdj ? "开启(无需放大)" : "关");
    var wcTxt = rep.windComfort ? ("a=" + fx(rep.windComfort.aMax, 3) + "/" + fx(rep.windComfort.lim, 2) + " m/s²") : "—";
    h.push('<div><span>嵌固层 / 0.2V0 / 活载折减</span><b>第 ' + (rep.embedFloor || 1) + ' 层 · 0.2V0 ' + v02Txt + ' · 活载折减 ' + (rep.cfg.liveColReduce ? '开' : '关') + '</b></div>');
    h.push('<div><span>风振舒适度 (高规 §3.7.6)</span><b>' + wcTxt + (rep.windComfort && rep.windComfort.ok ? ' ✔' : ' ✘') + '</b></div>');
    h.push('</div></div>');

    // 超限置顶预警条（两种模式均优先提示）
    h.push(renderOverlimitBanner(rep));

    if (mode === "brief") {
      // ===== 简洁版（审图速查：1~2 页） =====
      h.push('<div class="cb-sec"><h3>一、YJK「七大比」核心控制指标速查</h3>' + renderSevenRatioCards(rep) + '</div>');

      h.push('<div class="cb-sec"><h3>二、总体控制指标严格对比表（共 ' + st.total + ' 项：通过 ' + st.pass + ' · 超限 ' + st.fail + ' · 提示 ' + st.info + '）</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
      h.push('<th>序</th><th>类别</th><th>总体指标项</th><th>计算结果</th><th>规范限值</th><th>比值</th><th>结论</th>');
      h.push('</tr></thead><tbody>');
      rep.items.forEach(function (it) {
        h.push('<tr' + (it.status === "fail" ? ' class="or-row-fail"' : '') + '>');
        h.push('<td style="text-align:center">' + it.index + '</td>');
        h.push('<td style="text-align:center;white-space:nowrap">' + esc(it.category) + '</td>');
        h.push('<td style="text-align:left"><b>' + esc(it.name) + '</b></td>');
        h.push('<td style="text-align:left">' + esc(it.calcText) + '</td>');
        h.push('<td style="text-align:center;white-space:nowrap">' + esc(it.limitText) + '</td>');
        h.push('<td style="text-align:center">' + esc(it.ratioText) + '</td>');
        h.push('<td style="text-align:center;white-space:nowrap">' + statusBadge(it.status) + '</td>');
        h.push('</tr>');
      });
      h.push('</tbody></table></div></div>');

      h.push('<div class="cb-sec"><h3>三、全楼构件统计与超限清单</h3>' + renderMemberSummaryTable(rep, forPrint) + '</div>');

      h.push('<div class="cb-sec"><h3>四、材料用量与经济指标简表</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>汇总范围</th><th>混凝土用量</th><th>钢筋总重</th><th>型钢总重</th><th>等效楼面面积</th><th>单方砼量</th><th>单方含钢量</th></tr></thead><tbody>');
      h.push('<tr><td>全楼汇总</td><td>' + fx(m.concVol, 2) + ' m³</td><td>' + fx(m.rebarWt / 1000, 2) + ' t</td><td>' + fx(m.steelWt / 1000, 2) + ' t</td><td>' + fx(g.equivArea, 1) + ' m²</td><td>' + fx(m.concPerM2, 3) + ' m³/m²</td><td>' + fx(m.rebarPerM2 + m.steelPerM2, 1) + ' kg/m²</td></tr>');
      h.push('</tbody></table></div></div>');
    } else {
      // ==================== 详细版：新版「综合指标」10 大标准章节 ====================

      // 第 1 章：工程概况、80项计算控制参数与全荷载组合表
      h.push('<div class="cb-sec" id="or-ch1"><h3>第 1 章 工程概况、计算控制参数与荷载组合全表</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><tbody>');
      h.push('<tr><th>结构体系 / 维度</th><td>' + esc(rep.sys.label) + '（' + esc(rep.dim) + '）</td><th>模型规模</th><td>' + g.nodes + ' 节点 / ' + g.members + ' 杆件 / ' + g.areas + ' 面单元</td></tr>');
      h.push('<tr><th>几何包络 (Bx×By×H)</th><td>' + fx(g.Bx, 2) + ' m × ' + fx(g.By, 2) + ' m × ' + fx(g.height, 2) + ' m（' + g.stories + ' 层）</td><th>等效楼面面积</th><td>单层 ' + fx(g.floorAreaOne, 1) + ' m² / 合计 ' + fx(g.equivArea, 1) + ' m²</td></tr>');
      h.push('<tr><th>现行设计规范</th><td>' + esc(rep.codeConc) + ' / ' + esc(rep.codeSteel) + ' / ' + esc(rep.cfg.loadCode) + '</td><th>动力/反应谱数据源</th><td>' + (rep.modal.connected ? ('已接入（' + esc(rep.modal.source) + '，' + rep.modal.modes.length + ' 阶振型）') : '静力等效/瑞利法（反应谱接口已就绪）') + '</td></tr>');
      h.push('</tbody></table></div>');

      PARAM_TABS.forEach(function (tab) {
        var openTab = forPrint || tab.id === "general" || tab.id === "seismic" || tab.id === "limits";
        h.push('<details class="cb-details"' + (openTab ? ' open' : '') + '>');
        h.push('<summary>' + esc(tab.title) + '（' + tab.fields.length + ' 项计算参数）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><tbody>');
        for (var fi = 0; fi < tab.fields.length; fi += 2) {
          var f1 = tab.fields[fi], f2 = tab.fields[fi + 1];
          h.push('<tr><th style="width:24%">' + esc(f1.label) + '</th><td style="text-align:left;width:26%">' + esc(fmtParamValue(f1, rep.cfg[f1.key])) + '</td>');
          if (f2) { h.push('<th style="width:24%">' + esc(f2.label) + '</th><td style="text-align:left;width:26%">' + esc(fmtParamValue(f2, rep.cfg[f2.key])) + '</td>'); }
          else { h.push('<th></th><td></td>'); }
          h.push('</tr>');
        }
        h.push('</tbody></table></div></details>');
      });

      if (rep.combosList && rep.combosList.length) {
        h.push('<details class="cb-details"' + detAttr + '><summary>荷载组合定义全表（共 ' + rep.combosList.length + ' 组，启用 ' + rep.comboCount + ' 组）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>序</th><th>组合编号</th><th>组合名称</th><th>类别</th><th>抗震</th><th>状态</th><th>组合表达式</th></tr></thead><tbody>');
        rep.combosList.forEach(function (cb) {
          h.push('<tr><td style="text-align:center">' + cb.index + '</td><td style="text-align:center">' + esc(cb.id) + '</td><td style="text-align:left">' + esc(cb.name) + '</td><td style="text-align:center">' + esc(cb.category) + '</td><td style="text-align:center">' + (cb.seismic ? '是' : '否') + '</td><td style="text-align:center">' + (cb.enabled ? '启用' : '停用') + '</td><td style="text-align:left;font-family:var(--mono,monospace)">' + esc(cb.formula) + '</td></tr>');
        });
        h.push('</tbody></table></div></details>');
      }
      h.push('</div>');

      // 第 2 章：总体控制指标与七大比超限核查汇总
      h.push('<div class="cb-sec" id="or-ch2"><h3>第 2 章 总体控制指标与 YJK「七大比」深度核查</h3>');
      h.push(renderSevenRatioCards(rep));
      h.push('<div class="cb-tbl-wrap" style="margin-top:8px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
      h.push('<th>序</th><th>类别</th><th>控制指标与工程调改建议</th><th>规范条文</th><th>计算结果</th><th>规范限值</th><th>比值</th><th>结论</th>');
      h.push('</tr></thead><tbody>');
      rep.items.forEach(function (it) {
        h.push('<tr' + (it.status === "fail" ? ' class="or-row-fail"' : '') + '>');
        h.push('<td style="text-align:center">' + it.index + '</td>');
        h.push('<td style="text-align:center;white-space:nowrap">' + esc(it.category) + '</td>');
        h.push('<td style="text-align:left"><b>' + esc(it.name) + '</b><div class="cb-subcell">' + esc(it.note) + '</div></td>');
        h.push('<td style="text-align:center;white-space:nowrap">' + esc(it.clause) + '</td>');
        h.push('<td style="text-align:left">' + esc(it.calcText) + '</td>');
        h.push('<td style="text-align:center;white-space:nowrap">' + esc(it.limitText) + '</td>');
        h.push('<td style="text-align:center">' + esc(it.ratioText) + '</td>');
        h.push('<td style="text-align:center;white-space:nowrap">' + statusBadge(it.status) + '</td>');
        h.push('</tr>');
      });
      h.push('</tbody></table></div></div>');

      // 第 3 章：质量分布、质心、刚心与偏心率
      h.push('<div class="cb-sec" id="or-ch3"><h3>第 3 章 楼层质量分布、质心、刚心与偏心率</h3>');
      if (rep.stories && rep.stories.length) {
        h.push('<div class="cb-pmm-grid" style="margin-bottom:8px"><div>' + drawPlanEccentricitySVG(rep, isLight) + '</div><div>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><tbody>');
        h.push('<tr><th>总恒载质量 D</th><td>' + fx(g.totalD, 1) + ' kN（' + fx(g.totalD / 9.81, 1) + ' t）</td></tr>');
        h.push('<tr><th>总活载质量 L</th><td>' + fx(g.totalL, 1) + ' kN（ψq=' + fx(rep.cfg.liveCombPsiQ, 2) + '）</td></tr>');
        h.push('<tr><th>总重力代表值 ΣG</th><td><b>' + fx(g.totalG, 1) + ' kN（' + fx(g.totalG / 9.81, 1) + ' t）</b></td></tr>');
        h.push('<tr><th>单位面积质量参考</th><td>' + fx(g.equivArea > 0 ? (g.totalG * 1000 / 9.81 / g.equivArea) : 0, 1) + ' kg/m²</td></tr>');
        h.push('<tr><th>最大楼层质量比</th><td>' + (km.maxMassRatio ? fx(km.maxMassRatio, 3) : '—') + '（限值 ≤ ' + fx(rep.cfg.massRatioLim, 2) + '）</td></tr>');
        h.push('</tbody></table></div></div></div>');

        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>层号</th><th>标高(m)</th><th>层高(m)</th><th>恒载D(kN)</th><th>活载L(kN)</th><th>重力代表Gi</th><th>累计ΣG</th><th>单位质量(kg/m²)</th><th>质量比</th><th>质心(Xm,Ym)</th><th>刚心(Xr,Yr)</th><th>偏心(ex,ey)</th><th>偏心率</th>');
        h.push('</tr></thead><tbody>');
        for (var m3 = rep.stories.length - 1; m3 >= 0; m3--) {
          var s3 = rep.stories[m3];
          var mrFail = s3.massRatio != null && s3.massRatio > (rep.cfg.massRatioLim || 1.5) + 1e-6;
          h.push('<tr' + (mrFail ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + s3.story + 'F</b></td>');
          h.push('<td>' + fx(s3.z1, 2) + '</td><td>' + fx(s3.h, 2) + '</td>');
          h.push('<td>' + fx(s3.Gd, 1) + '</td><td>' + fx(s3.Gl, 1) + '</td><td><b>' + fx(s3.G, 1) + '</b></td>');
          h.push('<td>' + fx(s3.cumG, 1) + '</td><td>' + fx(s3.unitMassKgM2, 0) + '</td>');
          h.push('<td>' + (s3.massRatio != null ? fx(s3.massRatio, 2) : '—') + '</td>');
          h.push('<td>(' + fx(s3.xm, 2) + ', ' + fx(s3.ym, 2) + ')</td>');
          h.push('<td>(' + fx(s3.xr, 2) + ', ' + fx(s3.yr, 2) + ')</td>');
          h.push('<td>(' + fx(s3.ex, 2) + ', ' + fx(s3.ey, 2) + ')</td>');
          h.push('<td>' + fx(Math.max(s3.exRatio, s3.eyRatio) * 100, 1) + '%</td></tr>');
        }
        h.push('</tbody></table></div>');
      } else {
        h.push('<div class="cb-subcell">当前为单层/平面梁模型，无楼层竖向质量划分。</div>');
      }
      h.push('</div>');

      // 第 4 章：动力特性与反应谱信息（含预留反应谱/模态接口）
      var md = rep.modal, sp = md.spectrumCurve;
      h.push('<div class="cb-sec" id="or-ch4"><h3>第 4 章 动力特性、自振振型与设计反应谱信息</h3>');
      h.push('<div class="cb-pmm-grid" style="margin-bottom:8px"><div>' + drawSpectrumCurveSVG(rep, isLight) + '</div><div>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><tbody>');
      h.push('<tr><th>αmax / 阻尼比 ζ</th><td>' + fx(sp.alphaMax, 3) + ' / ' + fx(sp.zeta, 2) + '</td></tr>');
      h.push('<tr><th>特征周期 Tg</th><td>' + fx(sp.tg, 2) + ' s（' + esc(SITE_CLASSES[rep.cfg.siteClass] || rep.cfg.siteClass) + '·第' + esc(rep.cfg.seismicGroup) + '组）</td></tr>');
      h.push('<tr><th>谱曲线调整参数</th><td>γ=' + fx(sp.gamma, 3) + ' · η1=' + fx(sp.eta1, 4) + ' · η2=' + fx(sp.eta2, 3) + '</td></tr>');
      h.push('<tr><th>基本周期 T1 / T1\'</th><td><b>' + fx(km.T1raw, 3) + ' s</b> / ' + fx(km.T1red, 3) + ' s（' + esc(km.t1Method) + '）</td></tr>');
      h.push('<tr><th>周期比 Tt/T1</th><td>' + (md.periodRatio != null ? ('<b>' + fx(md.periodRatio, 3) + '</b>（限值 ≤' + fx(rep.cfg.periodRatioLim, 2) + '）') : '待接入模态特征值（限值 ≤' + fx(rep.cfg.periodRatioLim, 2) + '）') + '</td></tr>');
      h.push('<tr><th>有效质量参与系数</th><td>' + (md.modes.length ? ('X: <b>' + fx(md.cumMassX, 1) + '%</b>' + (rep.dim === "3D" ? (' / Y: <b>' + fx(md.cumMassY, 1) + '%</b>') : '') + ' / Rz: ' + fx(md.cumMassRz, 1) + '%') : '等待接入反应谱/模态数据') + '</td></tr>');
      h.push('</tbody></table></div></div></div>');

      if (md.connected && md.modes.length) {
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>振型</th><th>周期 T(s)</th><th>频率 f(Hz)</th><th>主方向角(°)</th><th>平动 X</th><th>平动 Y</th><th>扭转 Rz</th><th>主导形态</th><th>质量参与X(%)</th><th>质量参与Y(%)</th><th>地震影响α</th><th>局部振型</th>');
        h.push('</tr></thead><tbody>');
        md.modes.forEach(function (mm) {
          h.push('<tr' + (mm.isLocal ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + mm.mode + '</b></td>');
          h.push('<td>' + fx(mm.T, 4) + '</td><td>' + fx(mm.freq, 3) + '</td><td>' + fx(mm.angleDeg, 1) + '</td>');
          h.push('<td>' + fx(mm.uxFactor, 2) + '</td><td>' + fx(mm.uyFactor, 2) + '</td><td>' + fx(mm.rzFactor, 2) + '</td>');
          h.push('<td style="text-align:center">' + esc(mm.domType) + '</td>');
          h.push('<td>' + fx(mm.massPartX, 2) + '</td><td>' + fx(mm.massPartY, 2) + '</td>');
          h.push('<td>' + fx(mm.alpha, 4) + '</td><td style="text-align:center">' + (mm.isLocal ? '⚠ 是' : '否') + '</td></tr>');
        });
        h.push('<tr class="cb-row-total"><td colspan="8" style="text-align:right"><b>累计有效质量参与系数（规范限值 ≥ ' + fx(md.effMassLim, 0) + '%）</b></td><td><b>' + fx(md.cumMassX, 2) + '%</b></td><td><b>' + fx(md.cumMassY, 2) + '%</b></td><td colspan="2" style="text-align:center">' + (md.effMassOk ? '<span class="cb-badge ok">✔ 满足</span>' : '<span class="cb-badge fail">✘ 不足</span>') + '</td></tr>');
        h.push('</tbody></table></div>');
      } else {
        h.push('<div class="or-api-hint">ℹ <b>反应谱 / 模态扩展接口已就绪</b>：当前内置求解器按静力等效与瑞利法估算基本周期。后期接入反应谱模块时，调用 <code>FrameLab.setModalSpectrum(data)</code> 或 <code>FrameOverallReport.registerSpectrumProvider(fn)</code> 后，本章将自动展开完整振型表、有效质量系数校核与真扭转周期比 Tt/T1，第 5 章与第 7 章同步显示 CQC 多方向地震位移与剪力。</div>');
      }
      h.push('</div>');

      // 第 5 章：分工况逐层位移、层间位移角与扭转位移比
      var drModeLbl5 = (rep.cfg && rep.cfg.dispRatioMethod === "cqc") ? "CQC/SRSS直接位移法" : "规定水平力法·楼层剪力差";
      h.push('<div class="cb-sec" id="or-ch5"><h3>第 5 章 分工况逐层位移、层间位移角与扭转位移比</h3>');
      if (rep.stories && rep.stories.length) {
        var dLim = 1 / Math.max(10, km.driftLimDen || 550);
        var drLim5 = (rep.cfg && rep.cfg.dispRatioLim) || 1.20;
        h.push('<div class="cb-pmm-grid" style="margin-bottom:8px"><div>' + drawStoryDriftSVG(rep, isLight) + '</div><div>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>层号</th><th>最大位移(mm)</th><th>控制节点</th><th>最大层间位移</th><th>层间位移角</th><th>层间控制工况</th><th>最大扭转位移比（' + drModeLbl5 + '）</th><th>判别</th></tr></thead><tbody>');
        for (var e5 = rep.stories.length - 1; e5 >= 0; e5--) {
          var s5 = rep.stories[e5];
          var okDrift5 = s5.theta <= dLim + 1e-9;
          var hasDR5 = rep.dim === "3D" && s5.dispRatioCase && s5.dispRatioCase !== "—";
          var okDR5 = !hasDR5 || s5.dispRatio <= drLim5 + 1e-6;
          var ok5 = okDrift5 && okDR5;
          var drCell5 = hasDR5
            ? ('<b' + (!okDR5 ? ' class="or-txt-fail"' : '') + '>' + fx(s5.dispRatio, 2) + '</b><div class="cb-subcell">' + esc(s5.dispRatioCase) + '</div>')
            : fx(s5.dispRatio, 2);
          h.push('<tr' + (!ok5 ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + s5.story + 'F</b></td><td>' + fx(s5.dispMm, 2) + '</td><td style="text-align:center">' + (s5.dispNodeId != null ? ('N' + s5.dispNodeId) : '—') + '</td>');
          h.push('<td>' + fx(s5.driftMm, 2) + '</td><td><b' + (!okDrift5 ? ' class="or-txt-fail"' : '') + '>' + (s5.thetaDen ? ('1/' + s5.thetaDen) : '≈0') + '</b></td><td style="text-align:center">' + esc(s5.thetaCase) + '</td><td style="text-align:center">' + drCell5 + '</td><td style="text-align:center">' + (ok5 ? '✔' : '✘') + '</td></tr>');
        }
        h.push('</tbody></table></div></div></div>');

        // 分工况/分组合/分反应谱方向逐层明细表
        (rep.dispByCase || []).forEach(function (ev, idx) {
          var openCase = forPrint || idx < 2 || ev.isSpectrum;
          var drTag = ev.isSpectrum ? (ev.dispRatioMethod === "cqc" ? "（CQC直接）" : "（规定水平力）") : "";
          var drSummary = ev.forDispRatio ? ('最大位移比 ' + fx(ev.maxDispRatio, 3) + drTag) : '不计扭转位移比（含重力/竖向工况）';
          h.push('<details class="cb-details"' + (openCase ? ' open' : '') + '>');
          h.push('<summary>分工况位移表 · ' + esc(ev.label || ev.name) + '（顶点 ' + fx(ev.topDispMm, 2) + ' mm · 最大层间角 ' + (ev.maxTheta > 1e-9 ? ('1/' + Math.round(1 / ev.maxTheta) + ' [' + ev.maxThetaStory + 'F]') : '≈0') + ' · ' + drSummary + '）</summary>');
          h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
          h.push('<th>层号</th><th>最大位移 Dmax(mm)</th><th>平均位移 Dave(mm)</th><th>位移控制节点</th><th>位移比 Dmax/Dave</th><th>最大层间位移 Δmax(mm)</th><th>平均层间 Δave(mm)</th><th>层间控制节点</th><th>层间位移比</th><th>层间位移角 θ</th><th>判别</th>');
          h.push('</tr></thead><tbody>');
          for (var k = ev.stories.length - 1; k >= 0; k--) {
            var r5 = ev.stories[k], okR = r5.theta <= dLim + 1e-9;
            h.push('<tr' + (!okR ? ' class="or-row-fail"' : '') + '>');
            h.push('<td style="text-align:center"><b>' + r5.story + 'F</b></td>');
            h.push('<td>' + fx(r5.dispMm, 2) + '</td><td>' + fx(r5.avgDispMm, 2) + '</td><td style="text-align:center">' + (r5.dispNodeId != null ? ('N' + r5.dispNodeId) : '—') + '</td><td>' + fx(r5.dispRatioOnly, 3) + '</td>');
            h.push('<td>' + fx(r5.driftMm, 2) + '</td><td>' + fx(r5.avgDriftMm, 2) + '</td><td style="text-align:center">' + (r5.driftNodeId != null ? ('N' + r5.driftNodeId) : '—') + '</td><td>' + fx(r5.driftRatioOnly, 3) + '</td>');
            h.push('<td><b>' + (r5.thetaDen ? ('1/' + r5.thetaDen) : '≈0') + '</b></td><td style="text-align:center">' + (okR ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">✘</span>') + '</td></tr>');
          }
          h.push('</tbody></table></div></details>');
        });
      } else {
        h.push('<div class="cb-subcell">当前模型无多层楼层划分。</div>');
      }
      h.push('</div>');

      // 第 6 章：楼层侧向刚度比、上三层均值比、受剪承载力比与薄弱层判别
      h.push('<div class="cb-sec" id="or-ch6"><h3>第 6 章 楼层侧向刚度比、受剪承载力比与薄弱层判别</h3>');
      if (rep.stories && rep.stories.length) {
        h.push('<div class="cb-pmm-grid" style="margin-bottom:8px"><div>' + drawStoryGravityStiffSVG(rep, isLight) + '</div><div>');
        var weakFloors = rep.stories.filter(function (s) { return s.isWeakStiff || s.isWeakCap; });
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><tbody>');
        h.push('<tr><th>刚度比算法</th><td>' + esc(rep.cfg.stiffRatioMethod === "d_val" ? "柱抗侧 D 值法" : (rep.cfg.stiffRatioMethod === "shear_h" ? "层高修正剪切刚度 (高规§3.5.2)" : "剪力位移比 Vi/Δui")) + '</td></tr>');
        h.push('<tr><th>最小相邻层刚度比</th><td><b>' + (km.minStiffRatio != null ? fx(km.minStiffRatio, 3) : '—') + '</b>（限值 ≥ ' + fx(rep.cfg.stiffRatioLim, 2) + '）</td></tr>');
        h.push('<tr><th>最小上三层均值比</th><td><b>' + (km.minStiffRatio3 != null ? fx(km.minStiffRatio3, 3) : '—') + '</b>（高规 §3.5.2 限值 ≥ 0.80）</td></tr>');
        h.push('<tr><th>最小受剪承载力比</th><td><b>' + (km.minShearCapRatio != null ? fx(km.minShearCapRatio, 3) : '—') + '</b>（限值 ≥ ' + fx(rep.cfg.shearCapRatioLim, 2) + '）</td></tr>');
        h.push('<tr><th>薄弱层自动判别</th><td>' + (weakFloors.length ? ('<b class="or-txt-fail">检出 ' + weakFloors.map(function (w) { return w.story + 'F'; }).join("、") + '（放大系数 ' + fx(rep.cfg.weakStoryAmp, 2) + '）</b>') : '<b style="color:var(--ok,#22c55e)">✔ 无刚度软弱层或承载力薄弱层</b>') + '</td></tr>');
        h.push('</tbody></table></div></div></div>');

        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>层号</th><th>算法</th><th>X向刚度 Kx(kN/m)</th>' + (rep.dim === "3D" ? '<th>Y向刚度 Ky(kN/m)</th>' : '') + '<th>相邻刚度比 Ki/Ki+1</th><th>上三层均值比</th><th>受剪承载力 Vu(kN)</th><th>承载力比 Vu,i/Vu,i+1</th><th>薄弱层判定</th><th>地震放大系数</th>');
        h.push('</tr></thead><tbody>');
        for (var k6 = rep.stories.length - 1; k6 >= 0; k6--) {
          var s6 = rep.stories[k6], isW = s6.isWeakStiff || s6.isWeakCap;
          h.push('<tr' + (isW ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + s6.story + 'F</b></td><td style="text-align:center">' + esc(s6.kSource) + '</td>');
          h.push('<td>' + fx(s6.Kx, 0) + '</td>' + (rep.dim === "3D" ? ('<td>' + fx(s6.Ky, 0) + '</td>') : ''));
          h.push('<td>' + (s6.stiffRatio != null ? (fx(s6.stiffRatio, 3) + (s6.stiffRatio < (rep.cfg.stiffRatioLim || 0.7) - 1e-6 ? ' ✘' : '')) : '—') + '</td>');
          h.push('<td>' + (s6.stiffRatio3 != null ? (fx(s6.stiffRatio3, 3) + (s6.stiffRatio3 < 0.80 - 1e-6 ? ' ✘' : '')) : '—') + '</td>');
          h.push('<td>' + (s6.Vu > 0 ? fx(s6.Vu, 1) : '—') + '</td>');
          h.push('<td>' + (s6.shearCapRatio != null ? (fx(s6.shearCapRatio, 3) + (s6.isWeakCap ? ' ✘' : '')) : '—') + '</td>');
          h.push('<td style="text-align:center">' + (isW ? '<span class="cb-badge fail">薄弱层</span>' : '<span class="cb-badge ok">正常</span>') + '</td>');
          h.push('<td style="text-align:center">' + fx(s6.weakAmp, 2) + '</td></tr>');
        }
        h.push('</tbody></table></div>');
      } else {
        h.push('<div class="cb-subcell">当前模型无多层楼层划分。</div>');
      }
      h.push('</div>');

      // 第 7 章：楼层剪力、剪重比、刚重比、逐层倾覆力矩与 0.2V0 框架剪力分担
      h.push('<div class="cb-sec" id="or-ch7"><h3>第 7 章 楼层剪力、剪重比、刚重比、倾覆力矩与 0.2V0 分担</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><tbody>');
      h.push('<tr><th>整体稳定刚重比</th><td><b>' + (km.overallSW > 0 ? fx(km.overallSW, 2) : '—') + '</b>（限值 ≥ ' + fx(rep.cfg.stiffWeightLim, 1) + '，免 P-Δ ≥ ' + fx(rep.sys.stiffWeightPDeltaLim, 1) + '）</td><th>基底倾覆 / 抗倾覆</th><td>MO=' + fx(km.Mo, 1) + ' / MR=' + fx(km.Mr, 1) + ' kN·m（<b>MR/MO=' + (km.overturnRatio > 0 ? fx(km.overturnRatio, 2) : '—') + '</b>）</td></tr>');
      h.push('<tr><th>风荷载基底倾覆力矩</th><td>' + fx(km.MoWind, 1) + ' kN·m</td><th>地震作用基底倾覆力矩</th><td>' + fx(km.MoQuake, 1) + ' kN·m</td></tr>');
      h.push('</tbody></table></div>');
      if (rep.stories && rep.stories.length) {
        h.push('<div class="cb-tbl-wrap" style="margin-top:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>层号</th><th>累计重力 ΣG</th><th>风剪力 Vw(kN)</th><th>风倾覆 Mw(kN·m)</th><th>地震剪力 VE(kN)</th><th>震倾覆 Mq(kN·m)</th><th>剪重比 λ(%)</th><th>规范限值</th><th>剪力调整系数</th><th>层刚重比</th><th>框架柱剪力 Vf / 0.2V0</th>');
        h.push('</tr></thead><tbody>');
        for (var k7 = rep.stories.length - 1; k7 >= 0; k7--) {
          var s7 = rep.stories[k7];
          var swFail = s7.Vq > 0 && rep.cfg.shearWeightLim > 0 && s7.shearWeightPct < rep.cfg.shearWeightLim - 1e-6;
          h.push('<tr' + (swFail ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + s7.story + 'F</b></td>');
          h.push('<td>' + fx(s7.cumG, 1) + '</td>');
          h.push('<td>' + (s7.Vw > 1e-6 ? fx(s7.Vw, 1) : '—') + '</td>');
          h.push('<td>' + (s7.MoW > 1e-6 ? fx(s7.MoW, 1) : '—') + '</td>');
          h.push('<td>' + (s7.Vq > 1e-6 ? fx(s7.Vq, 1) : '—') + '</td>');
          h.push('<td>' + (s7.MoQ > 1e-6 ? fx(s7.MoQ, 1) : '—') + '</td>');
          h.push('<td>' + (s7.Vq > 0 ? ('<b>' + fx(s7.shearWeightPct, 2) + '%</b>') : '—') + '</td>');
          h.push('<td>' + (rep.cfg.shearWeightLim > 0 ? ('≥' + fx(rep.cfg.shearWeightLim, 2) + '%') : '非抗震') + '</td>');
          h.push('<td style="text-align:center">' + (s7.Vq > 0 ? fx(s7.swAdjFactor, 2) : '—') + '</td>');
          h.push('<td>' + (s7.frameSW > 0 ? fx(s7.frameSW, 1) : '—') + '</td>');
          h.push('<td>' + (s7.Vf > 1e-6 ? (fx(s7.Vf, 1) + ' kN' + (s7.vfBaseShare != null ? (' (' + fx(s7.vfBaseShare, 1) + '%V0)') : '')) : '—') + '</td></tr>');
        }
        h.push('</tbody></table></div>');
      }
      // 若接入了多方向反应谱，补充 CQC/SRSS 方向基底剪力汇总子表
      var specDirKeys = Object.keys((rep.modal && rep.modal.directions) || {});
      if (specDirKeys.length) {
        var hasBothCS = specDirKeys.some(function (dk) { var d = rep.modal.directions[dk]; return d && d.baseShearCQC != null && d.baseShearSRSS != null; });
        h.push('<div class="cb-tbl-wrap" style="margin-top:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>反应谱方向工况</th><th>作用角(°)</th><th>偶然偏心</th>' + (hasBothCS ? '<th>CQC剪力(kN)</th><th>SRSS剪力(kN)</th>' : '') + '<th>采用总剪力 V0(kN)</th><th>基底倾覆力矩 M0(kN·m)</th><th>基底剪重比(%)</th><th>有效质量系数(%)</th></tr></thead><tbody>');
        specDirKeys.forEach(function (dk) {
          var d = rep.modal.directions[dk];
          var bSw = (g.totalG > 1e-6 && d.baseShear > 0) ? (d.baseShear / g.totalG * 100) : 0;
          h.push('<tr><td><b>' + esc(d.label) + '</b></td><td>' + fx(d.angleDeg, 1) + '</td><td>' + (d.eccSign ? (d.eccSign > 0 ? '+5%' : '-5%') : '无') + '</td>' + (hasBothCS ? ('<td>' + fx(d.baseShearCQC, 1) + '</td><td>' + fx(d.baseShearSRSS, 1) + '</td>') : '') + '<td><b>' + fx(d.baseShear, 1) + '</b></td><td>' + fx(d.overturnM, 1) + '</td><td>' + (bSw > 0 ? (fx(bSw, 2) + '%') : '—') + '</td><td>' + (d.effMassRatio != null ? (fx(d.effMassRatio, 1) + '%') : '—') + '</td></tr>');
        });
        h.push('</tbody></table></div>');
      }
      h.push('</div>');

      // 第 8 章：各工况静力平衡校核表（外荷载合力 vs 支座总反力）
      h.push('<div class="cb-sec" id="or-ch8"><h3>第 8 章 各工况静力平衡校核表（外荷载合力 vs 支座总反力）</h3>');
      if (rep.equilibrium && rep.equilibrium.length) {
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>工况</th><th>外载 ΣFx(kN)</th><th>反力 ΣRx(kN)</th>' + (rep.dim === "3D" ? '<th>外载 ΣFy</th><th>反力 ΣRy</th>' : '') + '<th>外载 ΣFz(kN)</th><th>反力 ΣRz(kN)</th><th>最大残差(kN)</th><th>相对误差(%)</th><th>平衡校核</th>');
        h.push('</tr></thead><tbody>');
        rep.equilibrium.forEach(function (eq) {
          h.push('<tr' + (!eq.ok ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + esc(eq.label) + '</b></td>');
          h.push('<td>' + fx(eq.extFx, 2) + '</td><td>' + fx(eq.rx, 2) + '</td>');
          if (rep.dim === "3D") { h.push('<td>' + fx(eq.extFy, 2) + '</td><td>' + fx(eq.ry, 2) + '</td>'); }
          h.push('<td>' + fx(eq.extFz, 2) + '</td><td>' + fx(eq.rz, 2) + '</td>');
          h.push('<td>' + eq.maxErr.toExponential(2) + '</td><td>' + fx(eq.errPct, 4) + '%</td>');
          h.push('<td style="text-align:center">' + (eq.ok ? '<span class="cb-badge ok">✔ 平衡</span>' : '<span class="cb-badge fail">✘ 失衡</span>') + '</td></tr>');
        });
        h.push('</tbody></table></div>');
      } else {
        h.push('<div class="cb-subcell">请先执行有限元分析以获取各工况精确支座反力。</div>');
      }
      h.push('</div>');

      // 第 9 章：全楼构件设计明细台账与超限诊断
      h.push('<div class="cb-sec" id="or-ch9"><h3>第 9 章 全楼构件设计明细台账与超限诊断</h3>');
      h.push(renderMemberSummaryTable(rep, forPrint));
      var lg = rep.memberLedgers;
      if (lg.cols.length) {
        h.push('<details class="cb-details"' + detAttr + '><summary>混凝土柱 / 斜撑全量设计台账（共 ' + lg.cols.length + ' 根）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>杆号</th><th>楼层</th><th>材料/截面</th><th>Nd(kN)</th><th>Mx(kN·m)</th><th>轴压比 μN</th><th>PMM比 η</th><th>受剪比 ηV</th><th>全截面配筋</th><th>箍筋</th><th>配筋率%</th><th>结论</th>' + (forPrint ? '' : '<th>详情</th>'));
        h.push('</tr></thead><tbody>');
        lg.cols.forEach(function (c9) {
          h.push('<tr' + (!c9.ok ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>M' + c9.mid + '</b></td><td style="text-align:center">' + (c9.story ? (c9.story + 'F') : '—') + '</td>');
          h.push('<td>' + esc(c9.mat) + ' ' + esc(c9.secText) + '</td><td>' + fx(c9.Nd, 1) + '</td><td>' + fx(c9.Mx, 1) + '</td>');
          h.push('<td>' + fx(c9.muN, 3) + '/' + fx(c9.muLim, 2) + '</td><td>' + fx(c9.etaPMM, 2) + '</td><td>' + fx(c9.etaV, 2) + '</td>');
          h.push('<td>' + esc(c9.cageText) + '</td><td>' + esc(c9.stirText) + '</td><td>' + fx(c9.rhoPct, 2) + '</td>');
          h.push('<td style="text-align:center">' + (c9.ok ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">' + esc(c9.brief || '✘') + '</span>') + '</td>');
          if (!forPrint) { h.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-or-mid="' + c9.mid + '">计算书</button></td>'); }
          h.push('</tr>');
        });
        h.push('</tbody></table></div></details>');
      }
      if (lg.beams.length) {
        h.push('<details class="cb-details"' + detAttr + '><summary>混凝土梁全量设计台账（共 ' + lg.beams.length + ' 根）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>杆号</th><th>楼层</th><th>材料/截面</th><th>左负/跨中/右负(kN·m)</th><th>最大剪力V</th><th>支座上筋(左/右)</th><th>跨中下筋</th><th>箍筋</th><th>受弯/剪比</th><th>挠度(mm)</th><th>裂缝(mm)</th><th>结论</th>' + (forPrint ? '' : '<th>详情</th>'));
        h.push('</tr></thead><tbody>');
        lg.beams.forEach(function (b9) {
          h.push('<tr' + (!b9.ok ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>M' + b9.mid + '</b></td><td style="text-align:center">' + (b9.story ? (b9.story + 'F') : '—') + '</td>');
          h.push('<td>' + esc(b9.mat) + ' ' + esc(b9.secText) + '</td>');
          h.push('<td>' + fx(b9.MtopL, 1) + ' / ' + fx(b9.MbotM, 1) + ' / ' + fx(b9.MtopR, 1) + '</td>');
          h.push('<td>' + fx(b9.Vmax, 1) + '</td><td>' + esc(b9.topBars) + '</td><td>' + esc(b9.botBars) + '</td><td>' + esc(b9.stirText) + '</td>');
          h.push('<td>' + fx(b9.etaM, 2) + '/' + fx(b9.etaV, 2) + '</td>');
          h.push('<td>' + fx(b9.defl, 1) + '/' + fx(b9.deflAllow, 1) + '</td><td>' + fx(b9.crack, 2) + '/' + fx(b9.crackAllow, 2) + '</td>');
          h.push('<td style="text-align:center">' + (b9.ok ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">' + esc(b9.brief || '✘') + '</span>') + '</td>');
          if (!forPrint) { h.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-or-mid="' + b9.mid + '">计算书</button></td>'); }
          h.push('</tr>');
        });
        h.push('</tbody></table></div></details>');
      }
      if (lg.steels.length) {
        h.push('<details class="cb-details"' + detAttr + '><summary>钢结构构件全量设计台账（共 ' + lg.steels.length + ' 根）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:4px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>杆号</th><th>楼层</th><th>材料/截面</th><th>N(kN)</th><th>M(kN·m)</th><th>V(kN)</th><th>最大应力(MPa)</th><th>容许值(MPa)</th><th>三区段应力比 η</th><th>结论</th>' + (forPrint ? '' : '<th>详情</th>'));
        h.push('</tr></thead><tbody>');
        lg.steels.forEach(function (s9) {
          h.push('<tr' + (!s9.ok ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>M' + s9.mid + '</b></td><td style="text-align:center">' + (s9.story ? (s9.story + 'F') : '—') + '</td>');
          h.push('<td>' + esc(s9.mat) + ' ' + esc(s9.secText) + '</td><td>' + fx(s9.N, 1) + '</td><td>' + fx(s9.M, 1) + '</td><td>' + fx(s9.V, 1) + '</td>');
          h.push('<td>' + fx(s9.sigma, 1) + '</td><td>' + fx(s9.allow, 1) + '</td><td><b>' + esc(s9.yjkEta) + '</b></td>');
          h.push('<td style="text-align:center">' + (s9.ok ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">✘</span>') + '</td>');
          if (!forPrint) { h.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-or-mid="' + s9.mid + '">计算书</button></td>'); }
          h.push('</tr>');
        });
        h.push('</tbody></table></div></details>');
      }
      if (rep.columnSchedule && Array.isArray(rep.columnSchedule.rows) && rep.columnSchedule.rows.length) {
        var fdOr = global.FrameDesign || (typeof require === "function" ? (function () { try { return require("./design.js"); } catch (e) { return null; } })() : null);
        if (fdOr && typeof fdOr.renderColumnScheduleHTML === "function") {
          var csOr = rep.columnSchedule;
          h.push('<details class="cb-details" open style="margin-top:6px"><summary>框架柱配筋表（YJK 柱归并，规格 ' + csOr.specCount + ' 种 / 共 ' + csOr.totalCols + ' 根' + (csOr.mergedCols ? (' · 跃层/穿层 ' + csOr.mergedCols + ' 根') : '') + '）</summary>');
          h.push(fdOr.renderColumnScheduleHTML(csOr, { maxRows: 80 }));
          h.push('</details>');
        }
      }
      if (Array.isArray(rep.compositeGroups) && rep.compositeGroups.length) {
        h.push('<details class="cb-details" open style="margin-top:6px"><summary>组合墙肢（L/T/十字/局部指定）二维纤维双向偏压 PMM 汇总（共 ' + rep.compositeGroups.length + ' 组）</summary>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>编号</th><th>楼层</th><th>包含墙肢</th><th>面积(m²)</th><th>控制组合 (N/Mx/My)</th><th>组合 Uc</th><th>η_PMM</th><th>组合总筋 vs 单肢和</th><th>状态</th>');
        h.push('</tr></thead><tbody>');
        rep.compositeGroups.forEach(function (cg) {
          var dTxt = (cg.deltaPct >= 0 ? "+" : "") + fx(cg.deltaPct, 1) + "%";
          h.push('<tr' + (cg.ok ? '' : ' class="or-row-fail"') + '><td><b>' + esc(cg.code) + '</b>' + (cg.isCustom ? ' <em>(局部)</em>' : '') + '</td><td>' + cg.storyNo + 'F</td>');
          h.push('<td>' + esc((cg.pierCodes || cg.pierIds || []).join(" + ")) + '</td>');
          h.push('<td>' + fx(cg.totalAreaM2, 2) + '</td>');
          h.push('<td>' + fx(cg.N, 0) + ' / ' + fx(cg.Mx, 0) + ' / ' + fx(cg.My, 0) + '</td>');
          h.push('<td>' + fx(cg.muN, 3) + '≤' + fx(cg.muNLim, 2) + '</td>');
          h.push('<td><b>' + fx(cg.maxEtaPmm, 2) + '</b></td>');
          h.push('<td><b>' + fx(cg.asReqTotCm2, 1) + '</b> / ' + fx(cg.asSingleSumCm2, 1) + ' cm² (' + dTxt + ')</td>');
          h.push('<td style="text-align:center">' + (cg.ok ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">✘</span>') + '</td></tr>');
        });
        h.push('</tbody></table></div></details>');
      }
      if (Array.isArray(rep.edgeMembers) && rep.edgeMembers.length) {
        var wdOr = global.FrameWallDesign || (typeof require === "function" ? (function () { try { return require("./wall_design.js"); } catch (e) { return null; } })() : null);
        if (wdOr && typeof wdOr.renderEdgeScheduleHTML === "function") {
          var schOr = wdOr.buildEdgeSchedule(rep.edgeMembers);
          h.push('<details class="cb-details" open style="margin-top:6px"><summary>剪力墙暗柱（边缘构件）配筋表（归并规格 ' + schOr.specCount + ' 种 / 总计 ' + schOr.totalEdges + ' 处，YBZ ' + schOr.ybzTotal + ' · GBZ ' + schOr.gbzTotal + '）</summary>');
          h.push(wdOr.renderEdgeScheduleHTML(rep.edgeMembers, { maxRows: 80 }));
          h.push('</details>');
        }
      }
      if (Array.isArray(rep.wallPiers) && rep.wallPiers.length) {
        h.push('<details class="cb-details" open style="margin-top:6px"><summary>剪力墙肢（墙柱）与边缘构件配筋设计汇总（墙肢 ' + rep.wallPiers.length + ' 片 / 边缘构件 ' + (rep.edgeMembers || []).length + ' 个，JGJ 3 / YJK 口径）</summary>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>墙肢</th><th>楼层</th><th>b×h(mm)</th><th>N/V/M</th><th>轴压比 Uc</th><th>简图 H/V</th><th>实配分布筋</th><th>边缘构件</th><th>状态</th>');
        h.push('</tr></thead><tbody>');
        rep.wallPiers.slice(0, 80).forEach(function (wp) {
          h.push('<tr' + (wp.ok ? '' : ' class="or-row-fail"') + '><td><b>' + esc(wp.code) + '</b></td><td>' + wp.storyNo + 'F</td>');
          h.push('<td>' + wp.bwMm + '×' + wp.hwMm + '</td>');
          h.push('<td>' + fx(wp.N, 0) + ' / ' + fx(wp.V, 0) + ' / ' + fx(wp.M, 0) + '</td>');
          h.push('<td>' + fx(wp.muN, 3) + '≤' + fx(wp.muNLim, 2) + '</td>');
          h.push('<td>' + esc(wp.yjkLine1) + '<br>' + esc(wp.yjkLine2) + '</td>');
          h.push('<td>H ' + esc(wp.horizSpec.text) + '<br>V ' + esc(wp.vertSpec.text) + '</td>');
          h.push('<td>' + esc((wp.edgeCodeL || "") + (wp.edgeCodeR && wp.edgeCodeR !== wp.edgeCodeL ? (" / " + wp.edgeCodeR) : "")) + '</td>');
          h.push('<td style="text-align:center">' + (wp.ok ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">✘</span>') + '</td></tr>');
        });
        h.push('</tbody></table></div></details>');
      }
      var areaDesKeys = Object.keys(rep.areaDesigns || {});
      if (areaDesKeys.length) {
        h.push('<details class="cb-details" open style="margin-top:6px"><summary>剪力墙与楼板规范配筋设计汇总（共 ' + areaDesKeys.length + ' 片，GB 50010 / GB 50011）</summary>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>面号</th><th>类型</th><th>厚度(mm)</th><th>控制内力 / 轴压比</th><th>实配分布筋 / 板筋</th><th>边缘构件 / 冲切验算</th><th>状态</th>');
        h.push('</tr></thead><tbody>');
        areaDesKeys.forEach(function (ak) {
          var ad = rep.areaDesigns[ak];
          if (ad.kind === "wall") {
            h.push('<tr><td><b>A' + ad.aid + '</b></td><td>剪力墙</td><td>' + Math.round(ad.t * 1000) + '</td>');
            h.push('<td>N=' + fx(ad.N, 1) + 'kN, V=' + fx(ad.V, 1) + 'kN, μN=' + fx(ad.muN, 3) + '≤' + fx(ad.muNLim, 2) + '</td>');
            h.push('<td>水平 ' + esc(ad.horizSpec.text) + ' / 竖向 ' + esc(ad.vertSpec.text) + '</td>');
            h.push('<td>' + esc(ad.edgeText) + '</td>');
            h.push('<td style="text-align:center">' + (ad.ok ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">✘</span>') + '</td></tr>');
          } else {
            h.push('<tr><td><b>A' + ad.aid + '</b></td><td>楼板</td><td>' + Math.round(ad.t * 1000) + '</td>');
            h.push('<td>Mx*=' + fx(ad.mxMax, 2) + ', My*=' + fx(ad.myMax, 2) + ' kN·m/m</td>');
            h.push('<td>X向 ' + esc(ad.specX.text) + ' / Y向 ' + esc(ad.specY.text) + '</td>');
            h.push('<td>冲切比=' + fx(ad.punchRatio, 2) + (ad.punchOk ? ' (满足)' : ' (超限)') + '</td>');
            h.push('<td style="text-align:center">' + (ad.ok ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">✘</span>') + '</td></tr>');
          }
        });
        h.push('</tbody></table></div></details>');
      }
      if (rep.jointDesigns && rep.jointDesigns.length) {
        var js = rep.jointSummary || { total: rep.jointDesigns.length, failed: 0, maxEta: 0 };
        h.push('<details class="cb-details" style="margin-top:6px"><summary>梁柱节点核心区抗剪验算汇总（共 ' + js.total + ' 节点，最大剪压比 ' + fx(js.maxEta, 2) + '，GB 50011 附录 D）</summary>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>节点号</th><th>约束形式</th><th>ηjb / ηj</th><th>核心区剪力 Vj(kN)</th><th>截面限值 Vj,lim(kN)</th><th>剪压比</th><th>核心区箍筋</th><th>状态</th>');
        h.push('</tr></thead><tbody>');
        rep.jointDesigns.slice(0, 60).forEach(function (jd) {
          h.push('<tr' + (jd.secOk ? '' : ' class="or-row-fail"') + '><td><b>N' + jd.nid + '</b></td><td>' + (jd.is4Side ? '四面正交梁约束' : '边/角节点') + '</td>');
          h.push('<td>' + fx(jd.etaJb, 2) + ' / ' + fx(jd.etaJ, 2) + '</td><td>' + fx(jd.Vj, 1) + '</td><td>' + fx(jd.VjLim, 1) + '</td>');
          h.push('<td><b>' + fx(jd.etaSec, 2) + '</b></td><td>' + esc(jd.hoopText) + '</td>');
          h.push('<td style="text-align:center">' + (jd.secOk ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">✘</span>') + '</td></tr>');
        });
        h.push('</tbody></table></div></details>');
      }
      if (rep.basementEmbed) {
        var be = rep.basementEmbed;
        h.push('<div class="cb-subcell" style="margin-top:6px"><b>地下室嵌固端刚度比判定（GB 50011 §6.1.14）</b>：' +
          esc(be.basementStory) + ' / ' + esc(be.firstAboveStory) + ' 侧向刚度比 = <b>' + fx(be.ratio, 2) +
          '</b>（限值 ≥ 2.00）— ' + (be.ok ? '✔ 满足上部结构嵌固端条件' : '✘ 刚度比不足 2.0，不可按地下室顶板嵌固') + '。</div>');
      }
      h.push('</div>');

      // 第 10 章：分楼层与分材料等级工程量统计与经济指标
      h.push('<div class="cb-sec" id="or-ch10"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><h3 style="margin:0">第 10 章 分楼层材料工程量与技术经济指标' + (rep.takeoffSummary ? ' <span style="font-size:11px;font-weight:500;color:#059669">（22G101精细算量同源）</span>' : '') + '</h3>' + (rep.takeoffSummary ? '<button type="button" class="cb-btn" onclick="if(window.FrameBudgetUI)window.FrameBudgetUI.openWorkspace(\'overview\')">📊 打开全楼预算与广联达对量表 →</button>' : '') + '</div>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
      h.push('<th>楼层</th><th>梁砼(m³)</th><th>柱砼(m³)</th><th>撑砼(m³)</th><th>墙/板砼(m³)</th><th>本层总砼(m³)</th><th>钢筋估算(kg)</th><th>型钢估算(kg)</th><th>单方砼(m³/m²)</th><th>单方含钢(kg/m²)</th>');
      h.push('</tr></thead><tbody>');
      var sumB = 0, sumC = 0, sumBr = 0, sumW = 0, sumAllC = 0, sumRb = 0, sumSt = 0;
      for (var sm = rep.storyMaterials.length - 1; sm >= 0; sm--) {
        var b10 = rep.storyMaterials[sm];
        sumB += b10.beamConc; sumC += b10.colConc; sumBr += b10.braceConc; sumW += b10.wallConc;
        sumAllC += b10.totConc; sumRb += b10.rebarKg; sumSt += b10.steelKg;
        var aOne = g.floorAreaOne > 1e-6 ? g.floorAreaOne : 1;
        h.push('<tr><td style="text-align:center"><b>' + esc(b10.label) + '</b></td>');
        h.push('<td>' + fx(b10.beamConc, 2) + '</td><td>' + fx(b10.colConc, 2) + '</td><td>' + fx(b10.braceConc, 2) + '</td><td>' + fx(b10.wallConc, 2) + '</td>');
        h.push('<td><b>' + fx(b10.totConc, 2) + '</b></td><td>' + fx(b10.rebarKg, 0) + '</td><td>' + fx(b10.steelKg, 0) + '</td>');
        h.push('<td>' + fx(b10.totConc / aOne, 3) + '</td><td>' + fx((b10.rebarKg + b10.steelKg) / aOne, 1) + '</td></tr>');
      }
      h.push('<tr class="cb-row-total"><td style="text-align:center"><b>全楼合计</b></td><td><b>' + fx(sumB, 2) + '</b></td><td><b>' + fx(sumC, 2) + '</b></td><td><b>' + fx(sumBr, 2) + '</b></td><td><b>' + fx(sumW, 2) + '</b></td><td><b>' + fx(sumAllC, 2) + '</b></td><td><b>' + fx(sumRb, 0) + '</b></td><td><b>' + fx(sumSt, 0) + '</b></td><td><b>' + fx(m.concPerM2, 3) + '</b></td><td><b>' + fx(m.rebarPerM2 + m.steelPerM2, 1) + '</b></td></tr>');
      h.push('</tbody></table></div>');

      if (rep.spaceLayerStats && rep.spaceLayerStats.hasSpace) {
        var slh = rep.spaceLayerStats;
        h.push('<div class="cb-subcell" style="margin-top:6px"><b>🌐 空间层构件分列统计</b>（不计入平面自然层层间指标）：空间节点 ' +
          slh.nNodes + ' 个，空间杆件 ' + slh.nMembers + ' 根，空间面/壳 ' + slh.nAreas + ' 片；其中混凝土用量 <b>' +
          fx(slh.concVol, 2) + ' m³</b>，型钢用量 <b>' + fx(slh.steelKg, 0) + ' kg</b>。</div>');
      }
      if (rep.gradeMaterials && rep.gradeMaterials.length) {
        h.push('<div class="cb-tbl-wrap" style="margin-top:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>材料强度等级</th><th>构件/单元数</th><th>混凝土总量(m³)</th><th>钢筋总重(t)</th><th>型钢总重(t)</th></tr></thead><tbody>');
        rep.gradeMaterials.forEach(function (gm) {
          h.push('<tr><td style="text-align:center"><b>' + esc(gm.grade) + '</b></td><td style="text-align:center">' + gm.count + '</td><td>' + (gm.concVol > 0 ? fx(gm.concVol, 2) : '—') + '</td><td>' + (gm.rebarKg > 0 ? fx(gm.rebarKg / 1000, 3) : '—') + '</td><td>' + (gm.steelKg > 0 ? fx(gm.steelKg / 1000, 3) : '—') + '</td></tr>');
        });
        h.push('</tbody></table></div>');
      }
      if (rep.takeoffSummary && rep.takeoffSummary.byGradeDia && rep.takeoffSummary.byGradeDia.length) {
        var ts = rep.takeoffSummary;
        h.push('<div class="cb-subcell" style="margin-top:6px"><b>📊 22G101 精细化算量与主体直接工程费参考摘要</b>：全楼钢筋净重 <b>' + fx(ts.totals.rebarTotalTon, 2) + ' t</b>（' + fx(ts.totals.rebarKgPerM2, 2) + ' kg/m²），扣减重叠后混凝土净量 <b>' + fx(ts.totals.concNetVolM3, 1) + ' m³</b>，直螺纹套筒 <b>' + (ts.totals.couplersTotal || 0) + ' 个</b>，电渣焊 <b>' + (ts.totals.weldsTotal || 0) + ' 个</b>，主体参考直接工程费 <b>¥ ' + fx(ts.budget.totalDirectWan, 2) + ' 万元</b>（' + fx(ts.budget.costPerM2Yuan, 1) + ' 元/m²）。</div>');
      }
      h.push('</div>');

      // 第 11 章：结果合理性判断（反力平衡、剪重比初筛、指标超限汇总）
      if (rep.sanityChecks) {
        var sc = rep.sanityChecks;
        h.push('<div class="cb-sec" id="or-ch11"><h3>第 11 章 结果合理性判断</h3>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th style="width:160px">合理性核查项</th><th style="width:160px">计算值</th><th style="width:130px">合理区间 / 限值</th><th style="width:68px">判定</th><th>说明与建议</th>');
        h.push('</tr></thead><tbody>');
        var sb = sc.balance;
        h.push('<tr' + (sb.status === 'fail' ? ' class="or-row-fail"' : '') + '><td><b>静力外载与支座反力平衡</b></td>');
        h.push('<td>' + (sb.available ? ('偏差 ' + fx(sb.errPct, 2) + '%（Fz=' + fx(sb.sumFz, 1) + ', Rz=' + fx(sb.rz, 1) + ' kN）') : '—') + '</td>');
        h.push('<td>≤ 1.0%（>5% 异常）</td><td style="text-align:center">' + statusBadge(sb.status) + '</td><td>' + esc(sb.note) + '</td></tr>');
        var sw = sc.shearWeight;
        h.push('<tr' + (sw.status === 'warn' ? ' class="or-row-warn"' : '') + '><td><b>水平风/地震剪重比初筛</b></td>');
        h.push('<td>' + (sw.available ? (fx(sw.ratioPct, 2) + '%（' + esc(sw.latSrc) + '）') : '—') + '</td>');
        h.push('<td>0.2% ~ 40.0%</td><td style="text-align:center">' + statusBadge(sw.status) + '</td><td>' + esc(sw.note) + '</td></tr>');
        var ol = sc.overlimits;
        h.push('<tr' + (ol.status === 'fail' ? ' class="or-row-fail"' : '') + '><td><b>整体指标与构件超限汇总</b></td>');
        h.push('<td>指标 ' + ol.failItemCount + ' 项 / 构件 ' + ol.failMemberCount + ' 根</td>');
        h.push('<td>0 项超限</td><td style="text-align:center">' + statusBadge(ol.status) + '</td><td>' + esc(ol.note) + '</td></tr>');
        h.push('</tbody></table></div></div>');
      }
    }

    // 简洁版同样展示结果合理性判断摘要
    if (mode === "brief" && rep.sanityChecks) {
      var scB = rep.sanityChecks;
      h.push('<div class="cb-sec" id="or-ch11"><h3>结果合理性判断</h3>');
      h.push('<div class="cb-subcell">' +
        '<b>反力平衡</b>：' + esc(scB.balance.note) + '<br/>' +
        '<b>剪重比初筛</b>：' + esc(scB.shearWeight.note) + '<br/>' +
        '<b>超限汇总</b>：' + esc(scB.overlimits.note) +
      '</div></div>');
    }

    // 多高层钢结构专项汇总（GB 50017 / GB 50011 / JGJ 99，栓焊刚接）
    var smRepEng = global.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
    if (smRepEng && rep && rep.design && rep.design.steelMulti && rep.design.steelMulti.enabled) {
      var stExtras = smRepEng.calcSteelOverallExtras(rep.cfg, rep.storyShears || [], rep.geometry && rep.geometry.H);
      h.push(smRepEng.renderSteelMultiReportHTML(rep.design.steelMulti, rep.design.steelTakeoff, stExtras));
    }

    // 底部结论卡片
    h.push('<div class="cb-conclusion ' + (rep.overallOk ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-con-t">' + (rep.overallOk ? '✔ 总体评判结论：全部已校核整体控制指标（七大比与全楼控制项）与构件设计均满足规范要求。' : '✘ 总体评判结论：共检出 ' + st.fail + ' 项整体控制指标超限、' + ms.failed + ' 根构件设计超限，请按清单调整方案后复算。') + '</div>');
    h.push('<div class="cb-sign-row"><span>报表模式：' + (mode === "brief" ? "简洁版（审图速查）" : "详细版（综合指标 11 章，含结果合理性判断）") + '</span><span>校核：' + st.total + ' 项整体指标 / ' + ms.designed + ' 构件</span></div>');
    h.push('</div></div>');
    return h.join("");
  }

  /* ==================== 9. 独立 HTML / Word (.doc) 完整文档导出生成器 ==================== */

  function buildExportHtml(rep, opts) {
    opts = opts || {};
    var asWord = !!opts.asWord;
    var mode = opts.reportMode === "brief" ? "brief" : "detail";
    var bodyHtml = renderHtml(rep, { isLight: true, forPrint: true, reportMode: mode });
    var title = rep && rep.isPortal
      ? ("FrameLab 门式刚架设计指标计算书（" + (mode === "brief" ? "简洁版" : "详细版8章") + "）")
      : ("FrameLab 结构综合指标计算书（" + (mode === "brief" ? "简洁版" : "详细版11章") + "）");
    var nsAttr = asWord ? ' xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"' : '';
    var css = [
      'body{margin:18px auto;max-width:1020px;padding:0 16px;font-family:"Microsoft YaHei","PingFang SC",sans-serif;font-size:12px;color:#1e293b;background:#fff;line-height:1.55}',
      '.cb-header-card{border:1px solid #cbd5e6;border-left:4px solid #15803d;border-radius:6px;padding:12px 14px;background:#f8fafc;margin-bottom:12px}',
      '.cb-header-card.fail{border-left-color:#dc2626}',
      '.cb-hc-top{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px}',
      '.cb-hc-title{font-size:16px;font-weight:700;color:#0f172a}.cb-hc-sub{font-size:11px;color:#475569;margin-top:2px}',
      '.cb-kv-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 12px;font-size:11px}',
      '.cb-kv-grid span{display:block;color:#64748b;font-size:10.5px}.cb-kv-grid b{color:#0f172a}',
      '.cb-sec{margin:14px 0;page-break-inside:avoid}',
      '.cb-sec h3{font-size:13.5px;margin:0 0 8px;padding:4px 8px;background:#eef3fa;border-left:3px solid #0b7fa8;color:#0f172a}',
      '.cb-tbl{width:100%;border-collapse:collapse;font-size:11px;margin-bottom:6px}',
      '.cb-tbl th,.cb-tbl td{border:1px solid #cbd5e6;padding:4px 6px;text-align:right}',
      '.cb-tbl th{background:#f1f5f9;color:#334155;font-weight:600;text-align:center}',
      '.cb-row-total td{background:#f8fafc;font-weight:700}',
      '.or-row-fail td{background:#fef2f2;color:#991b1b}',
      '.or-txt-fail{color:#dc2626;font-weight:700}',
      '.cb-badge{display:inline-block;padding:1px 6px;border-radius:10px;font-size:10.5px;font-weight:700}',
      '.cb-badge.ok{background:#dcfce7;color:#166534}.cb-badge.fail{background:#fee2e2;color:#b91c1c}.cb-badge.warn{background:#fef3c7;color:#b45309}.or-badge-info{background:#e2e8f0;color:#475569}',
      '.or-seven-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:8px}',
      '.or-seven-card{border:1px solid #cbd5e6;border-radius:5px;padding:6px 8px;background:#f8fafc}',
      '.or-seven-card.ok{border-top:2px solid #16a34a}.or-seven-card.fail{border-top:2px solid #dc2626;background:#fef2f2}',
      '.or-sc-top{display:flex;justify-content:space-between;align-items:center;font-size:11px;margin-bottom:3px}',
      '.or-sc-val{font-size:11px;font-weight:700;color:#0f172a}.or-sc-lim{font-size:10px;color:#64748b;margin-top:2px}',
      '.or-alert-banner{border:1px solid #fca5a5;background:#fef2f2;border-radius:6px;padding:8px 10px;margin-bottom:10px;color:#991b1b;font-size:11px}',
      '.or-ab-head{font-weight:700;margin-bottom:4px}.or-ab-list span{display:block;margin-top:2px}',
      '.or-api-hint{border:1px dashed #94a3b8;background:#f8fafc;padding:8px 10px;border-radius:5px;font-size:11px;color:#475569;margin-top:6px}',
      '.cb-pmm-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;align-items:start}',
      '.cb-svg{width:100%;height:auto;display:block}',
      '.cb-subcell{font-size:10.5px;color:#64748b;margin-top:2px}',
      '.cb-details{margin:6px 0;border:1px solid #e2e8f0;border-radius:4px;padding:4px 8px}',
      '.cb-details summary{font-weight:700;font-size:11.5px;color:#1e293b;cursor:pointer}',
      '.cb-conclusion{margin-top:14px;padding:10px 12px;border-radius:6px;border:1px solid #bbf7d0;background:#f0fdf4}',
      '.cb-conclusion.fail{border-color:#fecaca;background:#fef2f2}.cb-con-t{font-weight:700;font-size:12.5px}',
      '.cb-sign-row{display:flex;justify-content:space-between;font-size:10.5px;color:#64748b;margin-top:6px}',
      '@media print{body{margin:0;max-width:none}.cb-sec{page-break-inside:auto}}'
    ].join("\n");
    return '<!DOCTYPE html><html' + nsAttr + '><head><meta charset="utf-8"/><title>' + esc(title) + '</title><style>' + css + '</style></head><body>' + bodyHtml + '</body></html>';
  }

  function bindInteractions(root, cb) {
    if (!root || !cb) { return; }
    var btns = root.querySelectorAll("[data-or-mid]");
    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var mid = parseInt(btn.getAttribute("data-or-mid"), 10);
          if (isFinite(mid) && typeof cb.onOpenMember === "function") { cb.onOpenMember(mid); }
        });
      })(btns[i]);
    }
    var mBtns = root.querySelectorAll("[data-or-mode]");
    for (var j = 0; j < mBtns.length; j++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          if (typeof cb.onModeChange === "function") { cb.onModeChange(btn.getAttribute("data-or-mode")); }
        });
      })(mBtns[j]);
    }
    var jBtns = root.querySelectorAll("[data-or-jump]");
    for (var q = 0; q < jBtns.length; q++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var id = btn.getAttribute("data-or-jump");
          var target = id ? root.querySelector("#" + id) : null;
          if (target && typeof target.scrollIntoView === "function") {
            target.scrollIntoView({ behavior: "smooth", block: "start" });
          }
          if (typeof cb.onJumpChapter === "function") { cb.onJumpChapter(id); }
        });
      })(jBtns[q]);
    }
    var aBtns = root.querySelectorAll("[data-or-act]");
    for (var k = 0; k < aBtns.length; k++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-or-act");
          if (act === "openParams" && typeof cb.onOpenParams === "function") { cb.onOpenParams(); }
          if (act === "copyTxt" && typeof cb.onCopyText === "function") { cb.onCopyText(); }
          if (act === "exportHtml" && typeof cb.onExportHtml === "function") { cb.onExportHtml(); }
          if (act === "exportWord" && typeof cb.onExportWord === "function") { cb.onExportWord(); }
        });
      })(aBtns[k]);
    }
  }

  /* ==================== 10. YJK 大型「计算参数（总信息）」对话框渲染器 ==================== */

  function renderCommonModesPaneHTML(c) {
    var modes = listCommonModes();
    var h = [];
    h.push('<div class="yjk-pane-head"><b>0. 常用模式（工程预设）</b><span>选择结构类型预设，一键联动更新 1~10 页全部总信息参数；模板生成时亦自动匹配对应模式。</span></div>');
    h.push('<div class="ov-mode-grid">');
    modes.forEach(function (m) {
      var active = c.presetMode === m.id;
      var mc = m.cfg || {};
      var matTxt = mc.structMat === "steel" ? "钢结构" : (mc.structMat === "hybrid" ? "混合结构" : "混凝土");
      var rigidTxt = mc.rigidFloor ? "刚性楼板" : "非刚性板";
      var seiTxt = (mc.vertSeismic ? "三向地震" : (mc.biSeismic ? "双向地震" : "常规抗震"));
      h.push('<div class="ov-mode-card' + (active ? ' active' : '') + '" data-ov-mode="' + esc(m.id) + '">');
      h.push('<div class="ov-mc-head"><span class="ov-mc-name">' + esc(m.name) + '</span>');
      h.push('<span class="ov-mc-right"><span class="ov-mc-tag">' + esc(m.tag || "预设") + '</span>');
      if (!m.builtin) {
        h.push('<button type="button" class="ov-mc-del" data-ov-del-mode="' + esc(m.id) + '" title="删除此自定义模式">×</button>');
      }
      h.push('</span></div>');
      h.push('<div class="ov-mc-desc">' + esc(m.desc || m.fullName || "") + '</div>');
      h.push('<div class="ov-mc-chips">' +
        '<span>' + matTxt + '</span>' +
        '<span>' + rigidTxt + '</span>' +
        '<span>ζ=' + fx(mc.dampingRatio != null ? mc.dampingRatio : 0.05, 2) + '</span>' +
        '<span>ψT=' + fx(mc.periodFactor != null ? mc.periodFactor : 0.70, 2) + '</span>' +
        '<span>1/' + Math.round(mc.driftLimDen || 550) + '</span>' +
        '<span>' + seiTxt + '</span>' +
      '</div></div>');
    });
    h.push('</div>');
    h.push('<div class="ov-add-mode-box">');
    h.push('<div class="ov-add-ttl">＋ 新增模式（将当前 1~10 页参数保存为复用预设）</div>');
    h.push('<div class="ov-add-row">' +
      '<input type="text" id="ov-new-mode-name" placeholder="模式名称，如：8度剪力墙住宅 / 工业厂房" />' +
      '<input type="text" id="ov-new-mode-desc" placeholder="简述（选填）" />' +
      '<button type="button" class="ibtn pri" id="ov-btn-add-mode">保存为新模式</button>' +
    '</div></div>');
    return h.join("");
  }

  function renderParamDialog(cfg, activeTabId) {
    var c = defaultConfig(cfg);
    var validTab = (activeTabId === "presets") || PARAM_TABS.some(function (t) { return t.id === activeTabId; });
    var curTab = validTab ? activeTabId : "presets";
    var modesCount = listCommonModes().length;
    var nav = ['<div class="yjk-nav">'];
    nav.push('<button type="button" class="yjk-tab' + (curTab === "presets" ? ' active' : '') + '" data-yjk-tab="presets">0. 常用模式<span>' + modesCount + '</span></button>');
    PARAM_TABS.forEach(function (t) {
      nav.push('<button type="button" class="yjk-tab' + (t.id === curTab ? ' active' : '') + '" data-yjk-tab="' + t.id + '">' + esc(t.title) + '<span>' + t.fields.length + '</span></button>');
    });
    nav.push('</div>');

    var panes = ['<div class="yjk-panes">'];
    panes.push('<div class="yjk-pane' + (curTab === "presets" ? ' active' : '') + '" data-yjk-pane="presets" id="ovPresetsPane">' + renderCommonModesPaneHTML(c) + '</div>');
    PARAM_TABS.forEach(function (t) {
      panes.push('<div class="yjk-pane' + (t.id === curTab ? ' active' : '') + '" data-yjk-pane="' + t.id + '">');
      panes.push('<div class="yjk-pane-head"><b>' + esc(t.title) + '</b><span>' + esc(t.desc) + '</span></div>');
      panes.push('<div class="yjk-grid">');
      var UNIMPL_KEYS = {
        designLife: 1, baseStories: 1, podiumStories: 1, transferFloor: 1,
        calcMemSecondOrder: 1, wallOutPlane: 1, elasticMembrane: 1,
        windGust: 1, windCross: 1,
        seismicCat: 1, liveCombPsiC: 1, liveBeamReduce: 1,
        steelNetGross: 1, beamRhoMin: 1, deflLimDen: 1,
        soilStiffRatio: 1, baseEmbedRatioLim: 1, outdoorElev: 1, soilGamma: 1, soilK0: 1
      };
      t.fields.forEach(function (f) {
        var val = c[f.key];
        var isUnimpl = !!UNIMPL_KEYS[f.key];
        var helpTxt = isUnimpl ? ("【规划中 · 暂未接入求解/设计算法，后续版本补充】" + (f.help || "")) : (f.help || "");
        var helpAttr = esc(helpTxt);
        var trigAttr = (!isUnimpl && f.presetTrigger) ? (' data-yjk-trig="' + f.presetTrigger + '"') : '';
        var disAttr = isUnimpl ? ' disabled' : '';
        var unCls = isUnimpl ? ' yjk-unimpl' : '';
        var wipBadge = isUnimpl ? '<i class="yjk-wip-tag">规划中</i>' : '';
        var tipAttr = isUnimpl ? ' title="算法尚未实现，后续版本补充"' : '';
        if (f.type === "bool" || f.type === "checkbox") {
          panes.push('<label class="yjk-field yjk-bool' + unCls + '"' + tipAttr + ' data-yjk-help="' + helpAttr + '" data-yjk-lbl="' + esc(f.label) + '">');
          panes.push('<input type="checkbox" data-yjk-key="' + f.key + '"' + (val ? ' checked' : '') + trigAttr + disAttr + ' />');
          panes.push('<span class="yjk-flbl">' + esc(f.label) + wipBadge + '</span></label>');
        } else if (f.type === "select") {
          panes.push('<label class="yjk-field' + unCls + '"' + tipAttr + ' data-yjk-help="' + helpAttr + '" data-yjk-lbl="' + esc(f.label) + '">');
          panes.push('<span class="yjk-flbl">' + esc(f.label) + wipBadge + '</span>');
          panes.push('<select data-yjk-key="' + f.key + '"' + trigAttr + disAttr + '>');
          (f.options || []).forEach(function (opt) {
            panes.push('<option value="' + esc(opt[0]) + '"' + (String(val) === String(opt[0]) ? ' selected' : '') + '>' + esc(opt[1]) + '</option>');
          });
          panes.push('</select></label>');
        } else if (f.type === "text") {
          panes.push('<label class="yjk-field' + unCls + '"' + tipAttr + ' data-yjk-help="' + helpAttr + '" data-yjk-lbl="' + esc(f.label) + '">');
          panes.push('<span class="yjk-flbl">' + esc(f.label) + wipBadge + '</span>');
          panes.push('<input type="text" data-yjk-key="' + f.key + '" value="' + esc(val == null ? "" : val) + '" placeholder="如 CW1: W1,W2"' + trigAttr + disAttr + ' />');
          panes.push('</label>');
        } else {
          panes.push('<label class="yjk-field' + unCls + '"' + tipAttr + ' data-yjk-help="' + helpAttr + '" data-yjk-lbl="' + esc(f.label) + '">');
          panes.push('<span class="yjk-flbl">' + esc(f.label) + (f.unit ? (' <em>(' + esc(f.unit) + ')</em>') : '') + wipBadge + '</span>');
          panes.push('<input type="number" data-yjk-key="' + f.key + '" value="' + esc(val) + '"' +
            (f.min != null ? (' min="' + f.min + '"') : '') +
            (f.max != null ? (' max="' + f.max + '"') : '') +
            (f.step != null ? (' step="' + f.step + '"') : '') + trigAttr + disAttr + ' />');
          panes.push('</label>');
        }
      });
      panes.push('</div></div>');
    });
    panes.push('</div>');
    return '<div class="yjk-layout">' + nav.join("") + panes.join("") + '</div>';
  }

  function readParamDialog(root, prevCfg) {
    var base = defaultConfig(prevCfg);
    var c = defaultConfig(prevCfg);
    if (!root) { return c; }
    var els = root.querySelectorAll("[data-yjk-key]");
    var seen = {};
    for (var i = 0; i < els.length; i++) {
      var el = els[i], k = el.getAttribute("data-yjk-key");
      if (!k || !(k in c) || el.disabled) { continue; }
      var val;
      if (el.type === "checkbox") { val = !!el.checked; }
      else if (el.type === "number" || typeof c[k] === "number") { var v = parseFloat(el.value); if (!isFinite(v)) { continue; } val = v; }
      else { val = String(el.value); }
      if (!seen[k] || String(val) !== String(base[k])) {
        c[k] = val;
      }
      seen[k] = true;
    }
    return c;
  }

  function writeParamDialog(root, cfg) {
    if (!root || !cfg) { return; }
    var els = root.querySelectorAll("[data-yjk-key]");
    for (var i = 0; i < els.length; i++) {
      var el = els[i], k = el.getAttribute("data-yjk-key");
      if (!k || cfg[k] === undefined) { continue; }
      if (el.type === "checkbox") { el.checked = !!cfg[k]; }
      else { el.value = String(cfg[k]); }
    }
  }

  function summaryText(cfg) {
    var c = defaultConfig(cfg);
    var sys = STRUCT_SYSTEMS[c.structSys] || STRUCT_SYSTEMS.frame;
    var sei = SEISMIC_INTENSITY[c.seismicIntensity] || SEISMIC_INTENSITY["7"];
    var gradeLbl = SEISMIC_LABELS[c.frameSeismicGrade] || "非抗震";
    var pre = c.presetModeName ? ("[" + c.presetModeName + "] ") : "";
    return pre + sys.short + " · " + sei.label + " · " + gradeLbl + " · " + (SITE_CLASSES[c.siteClass] || c.siteClass) + c.seismicGroup + "组(Tg=" + fx(c.tg, 2) + "s) · 位移角1/" + Math.round(c.driftLimDen) + " · 阻尼" + fx(c.dampingRatio, 2);
  }

  var api = {
    STRUCT_SYSTEMS: STRUCT_SYSTEMS,
    SAFETY_GRADES: SAFETY_GRADES,
    SEISMIC_INTENSITY: SEISMIC_INTENSITY,
    SITE_CLASSES: SITE_CLASSES,
    TG_TABLE: TG_TABLE,
    COMMON_MODES: COMMON_MODES,
    listCommonModes: listCommonModes,
    getCommonMode: getCommonMode,
    saveCustomMode: saveCustomMode,
    deleteCustomMode: deleteCustomMode,
    applyCommonMode: applyCommonMode,
    renderCommonModesPaneHTML: renderCommonModesPaneHTML,
    PARAM_TABS: PARAM_TABS,
    lookupTg: lookupTg,
    defaultConfig: defaultConfig,
    presetsForSystem: presetsForSystem,
    registerSpectrumProvider: registerSpectrumProvider,
    getSpectrumProvider: getSpectrumProvider,
    codeSpectrumParams: codeSpectrumParams,
    codeSpectrumAlpha: codeSpectrumAlpha,
    normalizeModalSpectrum: normalizeModalSpectrum,
    memberFailBrief: memberFailBrief,
    evaluate: evaluate,
    toYjkPlainText: toYjkPlainText,
    renderHtml: renderHtml,
    buildExportHtml: buildExportHtml,
    bindInteractions: bindInteractions,
    renderParamDialog: renderParamDialog,
    readParamDialog: readParamDialog,
    writeParamDialog: writeParamDialog,
    summaryText: summaryText
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameOverallReport = api;
})(typeof window !== "undefined" ? window : globalThis);
