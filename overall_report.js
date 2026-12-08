/* FrameLab 结构总信息计算参数与整体指标评判报表模块
 * 深度仿照盈建科 (YJK) / PKPM (SATWE) 计算参数对话框与 WMASS.OUT / WDISP.OUT / WZQ.OUT / WV02Q.OUT 体系
 * 零外部依赖，可同时在浏览器 (window.FrameOverallReport) 与 Node (module.exports) 中运行。
 *
 * 模块包含三大核心能力：
 *   1. YJK / PKPM 10 大选项卡、80 项工程计算参数体系（PARAM_TABS + 规范查表联动 + 底部即时条文帮助）；
 *   2. 基于真实有限元模型与分析/设计结果的 13 项整体控制指标计算（完整覆盖 YJK「七大比」：
 *      轴压比、周期比、位移比、刚度比、剪重比、刚重比、受剪承载力比 + 层间位移角、顶点侧移/高宽比、
 *      楼层质量比、抗倾覆、全楼构件承载力、正常使用挠度裂缝）；
 *   3. 「简洁版（审图核心指标）」与「详细版（YJK全量章节 + 双矢量SVG + 仿WMASS/WDISP/WZQ等宽文本）」双模式报表，
 *      支持暗/亮双主题、打印/导出 PDF、超限构件直达单构件计算书与一键复制文本报告。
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
    }
  };

  var SAFETY_GRADES = {
    "1": { id: "1", label: "一级（重要建筑，γ0=1.10）", gamma0: 1.10 },
    "2": { id: "2", label: "二级（一般建筑，γ0=1.00）", gamma0: 1.00 },
    "3": { id: "3", label: "三级（次要建筑，γ0=0.90）", gamma0: 0.90 }
  };

  // GB 50011-2010 表 5.2.5 楼层最小地震剪力系数（剪重比 λ_min，%）
  var SEISMIC_INTENSITY = {
    "0":   { id: "0",   label: "非抗震（<6度）", ag: 0,    alphaMax: 0,    shearWeightLim: 0 },
    "6":   { id: "6",   label: "6度 (0.05g)",    ag: 0.05, alphaMax: 0.04, shearWeightLim: 0.8 },
    "7":   { id: "7",   label: "7度 (0.10g)",    ag: 0.10, alphaMax: 0.08, shearWeightLim: 1.6 },
    "7.5": { id: "7.5", label: "7度半 (0.15g)",  ag: 0.15, alphaMax: 0.12, shearWeightLim: 2.4 },
    "8":   { id: "8",   label: "8度 (0.20g)",    ag: 0.20, alphaMax: 0.16, shearWeightLim: 3.2 },
    "8.5": { id: "8.5", label: "8度半 (0.30g)",  ag: 0.30, alphaMax: 0.24, shearWeightLim: 4.8 },
    "9":   { id: "9",   label: "9度 (0.40g)",    ag: 0.40, alphaMax: 0.32, shearWeightLim: 6.4 }
  };

  // GB 50011-2010 表 5.1.4-2 特征周期 Tg (s)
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

  function lookupTg(siteClass, seismicGroup) {
    var row = TG_TABLE[String(seismicGroup || "2")] || TG_TABLE["2"];
    return row[String(siteClass || "II")] || 0.40;
  }

  /* ==================== 2. YJK / PKPM 10 大选项卡、80 项参数完整定义 ==================== */

  var PARAM_TABS = [
    {
      id: "general", title: "1. 结构总体信息", short: "总信息",
      desc: "定义结构体系、主材、安全等级、地下室/嵌固端及加载方式，决定规范条文套用与整体指标算法。",
      fields: [
        { key: "structSys", label: "结构体系", type: "select", presetTrigger: "sys",
          options: [["frame", "钢筋混凝土框架结构"], ["frame_wall", "框架-剪力墙结构"], ["wall", "剪力墙结构"], ["frame_core", "框架-核心筒结构"], ["steel_frame", "多高层钢结构框架"], ["steel_brace", "钢框架-支撑结构"]],
          help: "GB 50011 §5.5.1 / JGJ 3 表3.7.3：切换体系将自动联动弹性层间位移角限值、刚重比判别模式、阻尼比与周期折减系数。" },
        { key: "structMat", label: "结构材料信息", type: "select",
          options: [["rc", "钢筋混凝土结构"], ["steel", "钢结构"], ["hybrid", "钢与混凝土混合结构"]],
          help: "决定结构阻尼比默认值、风振阻尼比及材料汇总统计基准。" },
        { key: "safetyGrade", label: "安全等级 / 重要性系数 γ0", type: "select",
          options: [["1", "一级（重要建筑，γ0=1.10）"], ["2", "二级（一般建筑，γ0=1.00）"], ["3", "三级（次要建筑，γ0=0.90）"]],
          help: "GB 50068 表3.2.1：结构重要性系数 γ0 用于承载能力极限状态表达式，一般民用建筑取二级 γ0=1.00。" },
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
          help: "GB 50011 §5.3.1：8度/9度大跨度结构、长悬臂及9度高层建筑应计算竖向地震作用。" }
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
          options: [["GB50017-2017", "GB 50017-2017"], ["GB50017-2003", "GB 50017-2003"]],
          help: "同步左侧设计面板钢结构规范，控制 Q235/Q345/Q355 强度设计值及稳定系数。" },
        { key: "frameSeismicGrade", label: "框架抗震等级", type: "select", presetTrigger: "grade", syncMain: "ds-seismic",
          options: [["none", "非抗震"], ["g4", "四级抗震"], ["g3", "三级抗震"], ["g2", "二级抗震"], ["g1", "一级抗震"]],
          help: "GB 50011 表6.1.2：同步左侧抗震等级并自动联动柱轴压比限值、强柱弱梁系数 ηc 及最小配筋率。" },
        { key: "wallSeismicGrade", label: "剪力墙抗震等级", type: "select",
          options: [["none", "非抗震"], ["g4", "四级抗震"], ["g3", "三级抗震"], ["g2", "二级抗震"], ["g1", "一级抗震"]],
          help: "GB 50011 表6.1.2：控制剪力墙边缘构件、轴压比及底部加强区配筋构造要求。" },
        { key: "envId", label: "混凝土耐久性环境类别", type: "select", presetTrigger: "env", syncMain: "ds-env",
          options: [["1", "一类（室内正常，w≤0.30）"], ["2a", "二a类（露天/潮湿，w≤0.20）"], ["2b", "二b类（干湿交替，w≤0.20）"], ["3a", "三a类（氯盐/近海，w≤0.20）"]],
          help: "GB 50010 表3.5.2 & 表3.4.5：自动联动梁/柱保护层厚度与最大裂缝宽度限值 [w]。" },
        { key: "colAxialLimAdj", label: "柱最大轴压比限值 [μN]", type: "number", unit: "", min: 0.50, max: 1.05, step: 0.05,
          help: "GB 50011 表6.3.6：框架柱一级0.65、二级0.75、三级0.85、四级0.90、非抗震1.00，直接参与整体指标第10项校核。" },
        { key: "shearCapRatioLim", label: "楼层受剪承载力比限值", type: "number", unit: "", min: 0.50, max: 1.00, step: 0.05,
          help: "GB 50011 §3.4.3 / JGJ 3 §3.5.3：楼层抗侧力构件受剪承载力不宜小于相邻上一层的 80%（A级高规不应小于 65%）。" },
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
        { key: "beamRhoMin", label: "梁受拉纵筋最小配筋率", type: "number", unit: "%", min: 0.15, max: 0.50, step: 0.05,
          help: "GB 50010 §8.5.1：取 max(0.20%, 45ft/fy%)；抗震梁支座按抗震等级取 0.25%~0.40%。" },
        { key: "colRhoMin", label: "柱全部纵筋最小配筋率", type: "number", unit: "%", min: 0.50, max: 1.50, step: 0.05,
          help: "GB 50011 表6.3.7：框架柱全部纵筋最小配筋率 0.6%~1.0%（角柱/边柱另增 0.1%）。" },
        { key: "beamMaxRho", label: "梁纵筋最大配筋率限值", type: "number", unit: "%", min: 1.50, max: 3.00, step: 0.10,
          help: "GB 50011 §6.3.3：抗震框架梁端纵向受拉钢筋配筋率不应大于 2.50%。" },
        { key: "crackLim", label: "梁最大裂缝宽度限值 [w]", type: "number", unit: "mm", min: 0.15, max: 0.40, step: 0.05,
          help: "GB 50010 表3.4.5：一类环境取 0.30mm，二a/二b/三a类环境取 0.20mm。" },
        { key: "deflLimDen", label: "梁挠度允许限值 L/n", type: "number", unit: "", min: 150, max: 500, step: 50,
          help: "GB 50010 表3.4.3：跨度 <7m 取 L/200，7~9m 取 L/250，>9m 取 L/300。" }
      ]
    },
    {
      id: "basement", title: "9. 地下室与嵌固端", short: "地下室",
      desc: "设置地下室回填土侧向刚度比、嵌固端刚度比判别限值及地下室外墙土压力参数。",
      fields: [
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
      // 1. 总信息
      structSys: "frame",
      structMat: "rc",
      safetyGrade: "2",
      designLife: "50",
      horizAngle: 0,
      floorLoadMethod: "sim1",
      baseStories: 0,
      embedFloor: 1,
      podiumStories: 0,
      transferFloor: 0,
      rigidFloor: true,
      // 2. 计算控制
      calcPDelta: true,
      calcMemSecondOrder: true,
      rigidZone: false,
      wallOutPlane: true,
      stiffRatioMethod: "shear",
      eigenCount: 15,
      effMassLim: 90,
      periodRatioLim: 0.90,
      // 3. 风荷载
      windW0: 0.40,
      windW0_100: 0.45,
      windRoughness: "B",
      windShapeCoef: 1.30,
      windDamping: 0.05,
      windGust: true,
      windCross: false,
      windComfortLim: 0.25,
      // 4. 地震信息
      seismicIntensity: "7",
      seismicCat: "C",
      siteClass: "II",
      seismicGroup: "2",
      tg: 0.40,
      dampingRatio: 0.05,
      periodFactor: 0.70,
      eccentricity: true,
      biSeismic: false,
      vertSeismic: false,
      // 5. 活荷载
      liveCombPsiC: 0.70,
      liveCombPsiQ: 0.50,
      gravityDeadCoef: 1.00,
      livePattern: false,
      liveColReduce: true,
      liveBeamReduce: false,
      // 6. 调整信息
      beamStiffAmp: 2.00,
      beamTorReduce: 0.40,
      cbStiffReduce: 0.70,
      beamEndMReduce: 0.85,
      weakStoryAmp: 1.25,
      strongColCoef: 1.00,
      shearWeightAdj: true,
      v02qAdj: false,
      // 7. 设计信息
      codeConc: "GB50010-2010",
      codeSteel: "GB50017-2017",
      frameSeismicGrade: "none",
      wallSeismicGrade: "none",
      envId: "1",
      colAxialLimAdj: 1.00,
      shearCapRatioLim: 0.80,
      steelNetGross: 0.85,
      // 8. 配筋裂缝
      beamCover: 25,
      colCover: 25,
      wallCover: 20,
      beamRhoMin: 0.20,
      colRhoMin: 0.60,
      beamMaxRho: 2.50,
      crackLim: 0.30,
      deflLimDen: 250,
      // 9. 地下室
      soilStiffRatio: 3.0,
      baseEmbedRatioLim: 2.0,
      outdoorElev: -0.45,
      soilGamma: 18.0,
      soilK0: 0.50,
      // 10. 指标限值与组合
      loadCode: "GB55001",
      driftLimDen: 550,
      dispRatioLim: 1.20,
      stiffRatioLim: 0.70,
      massRatioLim: 1.50,
      shearWeightLim: 1.6,
      stiffWeightLim: 10.0,
      overturnLim: 1.50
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
      structMat: sys.structMat,
      dampingRatio: sys.dampingRatio,
      windDamping: sys.windDamping,
      periodFactor: sys.periodFactor,
      periodRatioLim: sys.periodRatioLim,
      driftLimDen: sys.driftLimDen,
      dispRatioLim: sys.dispRatioLim,
      stiffRatioLim: sys.stiffRatioLim,
      massRatioLim: sys.massRatioLim,
      shearCapRatioLim: sys.shearCapRatioLim,
      stiffWeightLim: sys.stiffWeightLim,
      shearWeightLim: sei.shearWeightLim,
      v02qAdj: (sysId === "frame_wall" || sysId === "frame_core")
    };
    if (siteClass || seismicGroup) {
      out.tg = lookupTg(siteClass || "II", seismicGroup || "2");
    }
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

  /* ==================== 3. 辅助计算工具 ==================== */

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
    return hasZ ? (n.z || 0) : (isFinite(n.z) ? n.z : (n.y || 0));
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
    return 0.3 * Math.pow(0.5, 3) / 12;
  }
  function sectionText(sec) {
    if (!sec) { return "—"; }
    if (sec.type === "rect") { return Math.round((sec.b || 0.3) * 1000) + "×" + Math.round((sec.h || 0.5) * 1000); }
    if (sec.type === "circle") { return "φ" + Math.round((sec.d || 0.4) * 1000); }
    return "I" + Math.round((sec.h || 0.4) * 1000) + "×" + Math.round((sec.b || 0.2) * 1000);
  }
  function matUnitWeight(mat) {
    var lb = String((mat && mat.label) || "").toUpperCase();
    if (/^Q\d/.test(lb) || lb.indexOf("STEEL") >= 0) { return 78.5; }
    return 25.0;
  }
  function matE_kPa(mat) {
    if (mat && isFinite(mat.E) && mat.E > 0) { return mat.E; }
    var lb = String((mat && mat.label) || "").toUpperCase();
    if (/^Q\d/.test(lb)) { return 2.06e8; }
    return 3.0e7;
  }
  function areaGeom3D(a, nodesMap, hasZ) {
    if (!a || !a.nodes || a.nodes.length < 3) { return { area: 0, cz: 0 }; }
    var pts = [];
    for (var i = 0; i < a.nodes.length; i++) {
      var nd = nodesMap[a.nodes[i]];
      if (!nd) { return { area: 0, cz: 0 }; }
      pts.push([nd.x || 0, nodeY(nd, hasZ), nodeZ(nd, hasZ)]);
    }
    var area = 0, cz = 0;
    for (var k = 0; k < pts.length; k++) { cz += pts[k][2]; }
    cz /= pts.length;
    for (var j = 1; j < pts.length - 1; j++) {
      var u0 = pts[j][0] - pts[0][0], u1 = pts[j][1] - pts[0][1], u2 = pts[j][2] - pts[0][2];
      var v0 = pts[j + 1][0] - pts[0][0], v1 = pts[j + 1][1] - pts[0][1], v2 = pts[j + 1][2] - pts[0][2];
      var cx = u1 * v2 - u2 * v1, cy = u2 * v0 - u0 * v2, cz2 = u0 * v1 - u1 * v0;
      area += Math.hypot(cx, cy, cz2) * 0.5;
    }
    return { area: area, cz: cz };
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
    if (r.bendOk === false) { tags.push("受弯"); }
    if (r.shearOk === false) { tags.push("受剪"); }
    if (r.deflOk === false) { tags.push("挠度"); }
    if (r.crackOk === false) { tags.push("裂缝"); }
    return (tags.length ? tags.slice(0, 2).join("/") : "超限");
  }

  /* ==================== 4. 核心整体指标计算引擎（13 项含 YJK 完整七大比） ==================== */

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
    var designRes = (args && args.designRes) || null;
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

    // 4.1 楼层聚类
    var zRaw = nodes.map(function (n) { return { id: n.id, z: nodeZ(n, hasZ) }; })
      .sort(function (a, b) { return a.z - b.z; });
    var levels = [];
    zRaw.forEach(function (item) {
      if (!levels.length || Math.abs(item.z - levels[levels.length - 1].z) > 0.05) {
        levels.push({ z: item.z, nodeIds: [item.id] });
      } else {
        levels[levels.length - 1].nodeIds.push(item.id);
      }
    });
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

    // 4.2 楼层重力荷载代表值 Gi = gravityDeadCoef * D + liveCombPsiQ * L
    var storyD = levels.map(function () { return 0; });
    var storyL = levels.map(function () { return 0; });
    var selfWeightTot = 0;
    members.forEach(function (m) {
      var A = nodesMap[m.a], B = nodesMap[m.b];
      if (!A || !B) { return; }
      var L = m.L || Math.hypot((B.x || 0) - (A.x || 0), nodeY(B, hasZ) - nodeY(A, hasZ), nodeZ(B, hasZ) - nodeZ(A, hasZ));
      var w = sectionArea(memSec[m.id]) * matUnitWeight(memMat[m.id]) * L;
      selfWeightTot += w;
      var iA = nearestLevelIdx(nodeZ(A, hasZ)), iB = nearestLevelIdx(nodeZ(B, hasZ));
      storyD[iA] += w * 0.5;
      storyD[iB] += w * 0.5;
    });
    areas.forEach(function (a) {
      var ag = areaGeom3D(a, nodesMap, hasZ);
      var secA = areaSec[a.id] || { t: 0.2 };
      var w = ag.area * (secA.t || 0.2) * matUnitWeight(areaMat[a.id]);
      selfWeightTot += w;
      storyD[nearestLevelIdx(ag.cz)] += w;
    });
    function addVerticalCase(caseId, targetArr) {
      var b = loadCaseStore[caseId];
      if (!b) { return; }
      Object.keys(b.nodeLoads || {}).forEach(function (nid) {
        var nl = b.nodeLoads[nid], nd = nodesMap[+nid];
        if (!nl || !nd) { return; }
        var fz = (nl.fz != null ? nl.fz : nl.fy) || 0;
        if (Math.abs(fz) > 1e-12) { targetArr[nearestLevelIdx(nodeZ(nd, hasZ))] += Math.abs(fz); }
      });
      Object.keys(b.memLoads || {}).forEach(function (mid) {
        var arr = b.memLoads[mid], m = null;
        for (var j = 0; j < members.length; j++) { if (String(members[j].id) === String(mid)) { m = members[j]; break; } }
        if (!m || !Array.isArray(arr)) { return; }
        var A = nodesMap[m.a], B = nodesMap[m.b];
        if (!A || !B) { return; }
        var L = m.L || Math.hypot((B.x || 0) - (A.x || 0), nodeY(B, hasZ) - nodeY(A, hasZ), nodeZ(B, hasZ) - nodeZ(A, hasZ));
        var dZ = Math.abs(nodeZ(B, hasZ) - nodeZ(A, hasZ));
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
          var iA = nearestLevelIdx(nodeZ(A, hasZ)), iB = nearestLevelIdx(nodeZ(B, hasZ));
          targetArr[iA] += sumW * 0.5;
          targetArr[iB] += sumW * 0.5;
        }
      });
      Object.keys(b.areaLoads || {}).forEach(function (aid) {
        var al = b.areaLoads[aid], a = null;
        for (var j = 0; j < areas.length; j++) { if (String(areas[j].id) === String(aid)) { a = areas[j]; break; } }
        if (!a || !al) { return; }
        var qz = (al.qz != null ? al.qz : al.qy) || 0;
        if (Math.abs(qz) > 1e-12) {
          var ag = areaGeom3D(a, nodesMap, hasZ);
          targetArr[nearestLevelIdx(ag.cz)] += Math.abs(qz) * ag.area;
        }
      });
    }
    addVerticalCase("D", storyD);
    addVerticalCase("L", storyL);

    var dCoef = cfg.gravityDeadCoef || 1.0;
    var qCoef = cfg.liveCombPsiQ != null ? cfg.liveCombPsiQ : 0.5;
    var storyG = levels.map(function (_, i) { return storyD[i] * dCoef + storyL[i] * qCoef; });
    var totalD = 0, totalL = 0, totalG = 0;
    for (var gi = 1; gi <= nStories; gi++) { totalD += storyD[gi]; totalL += storyL[gi]; totalG += storyG[gi]; }
    if (totalG < 1e-6) { totalG = selfWeightTot; }

    // 4.3 水平外力与层剪力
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

    var latD = lateralForcesOfCase("D");
    var latWx = lateralForcesOfCase("Wx"), latWy = lateralForcesOfCase("Wy");
    var latEx = lateralForcesOfCase("Ex"), latEy = lateralForcesOfCase("Ey");
    var hasQuakeX = latEx.hasAny && !!caseAnas.Ex;
    var hasQuakeY = is3D && latEy.hasAny && !!caseAnas.Ey;
    var hasWindX = latWx.hasAny && !!caseAnas.Wx;
    var hasWindY = is3D && latWy.hasAny && !!caseAnas.Wy;
    var hasAnyLateral = hasQuakeX || hasQuakeY || hasWindX || hasWindY || latD.hasAny;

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

    // 4.4 逐工况位移与位移比计算
    function evalDispForAna(oneAna, name, axis) {
      if (!oneAna || !oneAna.u || !oneAna.idx || !levels.length) { return null; }
      var st = (oneAna.all && oneAna.all.length && oneAna.u.length >= oneAna.all.length * 6 - 1e-9) ? 6 : 3;
      var comp = (axis === "y" && st === 6) ? 1 : 0;
      var lvlStats = levels.map(function (lv) {
        var vals = [];
        lv.nodeIds.forEach(function (nid) {
          var gi = oneAna.idx[nid];
          if (gi !== undefined) { vals.push(oneAna.u[st * gi + comp] || 0); }
        });
        if (!vals.length) { return { avg: 0, maxAbs: 0, dispRatio: 1.0, signedAvg: 0 }; }
        var sum = 0, absSum = 0, maxA = 0;
        vals.forEach(function (v) { sum += v; absSum += Math.abs(v); if (Math.abs(v) > maxA) { maxA = Math.abs(v); } });
        var avg = sum / vals.length, absAvg = absSum / vals.length;
        var ratio = (is3D && vals.length >= 2 && absAvg > 1e-9) ? (maxA / absAvg) : 1.0;
        return { avg: absAvg, signedAvg: avg, maxAbs: maxA, dispRatio: ratio };
      });
      var stArr = [];
      for (var i = 1; i <= nStories; i++) {
        var dh = Math.max(1e-6, levels[i].z - levels[i - 1].z);
        var avgDrift = Math.abs(lvlStats[i].signedAvg - lvlStats[i - 1].signedAvg);
        var maxDrift = avgDrift;
        if (is3D && levels[i].nodeIds.length >= 2) {
          members.forEach(function (m) {
            var nA = nodesMap[m.a], nB = nodesMap[m.b];
            if (!nA || !nB) { return; }
            var lA = nearestLevelIdx(nodeZ(nA, hasZ)), lB = nearestLevelIdx(nodeZ(nB, hasZ));
            if ((lA === i && lB === i - 1) || (lB === i && lA === i - 1)) {
              var gA = oneAna.idx[m.a], gB = oneAna.idx[m.b];
              if (gA !== undefined && gB !== undefined) {
                var du = Math.abs((oneAna.u[st * gA + comp] || 0) - (oneAna.u[st * gB + comp] || 0));
                if (du > maxDrift) { maxDrift = du; }
              }
            }
          });
        }
        var driftRatio = (is3D && avgDrift > 1e-9) ? (maxDrift / avgDrift) : lvlStats[i].dispRatio;
        stArr.push({
          story: i, h: dh, z0: levels[i - 1].z, z1: levels[i].z,
          dispMm: lvlStats[i].maxAbs * 1000, avgDispMm: lvlStats[i].avg * 1000,
          driftMm: maxDrift * 1000, avgDriftMm: avgDrift * 1000,
          theta: maxDrift / dh, dispRatio: Math.max(lvlStats[i].dispRatio, driftRatio),
          caseName: name, axis: axis
        });
      }
      return { levels: lvlStats, stories: stArr, topDispMm: lvlStats.length ? lvlStats[lvlStats.length - 1].maxAbs * 1000 : 0 };
    }

    var dispCandidates = [];
    ["Wx", "Wy", "Ex", "Ey", "D", "L"].forEach(function (cid) {
      if (caseAnas[cid]) {
        dispCandidates.push({ ana: caseAnas[cid], name: cid, axis: (cid === "Wy" || cid === "Ey") ? "y" : "x" });
        if (is3D && (cid === "D" || cid === "L")) {
          dispCandidates.push({ ana: caseAnas[cid], name: cid + "(Y)", axis: "y" });
        }
      }
    });
    if (lcMod && combos && combos.length && Object.keys(caseAnas).length) {
      combos.filter(function (c) { return c.enabled !== false && (c.category === "SLS-k" || c.seismic); }).forEach(function (cb) {
        var cAna = lcMod.combineAnas(caseAnas, cb.factors, ana);
        if (cAna) {
          var isY = !!(cb.factors && (Math.abs(cb.factors.Wy || 0) > 0 || Math.abs(cb.factors.Ey || 0) > 0) &&
                       Math.abs(cb.factors.Wx || 0) === 0 && Math.abs(cb.factors.Ex || 0) === 0);
          dispCandidates.push({ ana: cAna, name: cb.name || cb.id, axis: isY ? "y" : "x" });
        }
      });
    }
    if (!dispCandidates.length && ana) {
      dispCandidates.push({ ana: ana, name: "当前工况", axis: "x" });
      if (is3D) { dispCandidates.push({ ana: ana, name: "当前工况(Y)", axis: "y" }); }
    }

    // 4.5 逐层柱抗侧 D 值刚度 & 逐层竖向构件受剪承载力 Vu（YJK 七大比之七：受剪承载力比）
    var storyColK = levels.map(function () { return 0; });
    var storyVu = levels.map(function () { return 0; });
    members.forEach(function (m) {
      var nA = nodesMap[m.a], nB = nodesMap[m.b];
      if (!nA || !nB) { return; }
      var lA = nearestLevelIdx(nodeZ(nA, hasZ)), lB = nearestLevelIdx(nodeZ(nB, hasZ));
      if (lA === lB) { return; }
      var lo = Math.min(lA, lB), hi = Math.max(lA, lB);
      var dh = Math.max(0.5, levels[hi].z - levels[lo].z);
      var EI = matE_kPa(memMat[m.id]) * sectionI(memSec[m.id]);
      var kc = 12 * EI / Math.pow(dh, 3);
      var vuMem = 0;
      var rm = designRes && designRes.members ? designRes.members[m.id] : null;
      if (rm) {
        if (rm.type === "steel") {
          var fv = (rm.zones && rm.zones[0] && rm.zones[0].fv) || 125;
          var sec = memSec[m.id] || rm.sec;
          var Av = (sec && sec.type === "I") ? ((sec.h || 0.4) * (sec.tw || 0.008) * 1e6) : (sectionArea(sec) * 1e6 * 0.6);
          vuMem = Av * fv / 1000; // kN
        } else if (rm.zones && rm.zones.length) {
          var minVu = Infinity;
          rm.zones.forEach(function (z) {
            var vv = z.shear && isFinite(z.shear.Vu) ? z.shear.Vu : Infinity;
            if (vv < minVu) { minVu = vv; }
          });
          if (isFinite(minVu) && minVu > 0) { vuMem = minVu; }
        }
      }
      for (var s = lo + 1; s <= hi; s++) {
        storyColK[s] += kc / Math.max(1, hi - lo);
        storyVu[s] += vuMem;
      }
    });

    // 4.6 构造逐层包络数据表
    var storyRows = [];
    var refDispEval = refLatAna ? evalDispForAna(refLatAna, refLatCaseId || "当前", refLatAxis) : null;
    var maxTheta = 0, maxThetaStory = 0, maxThetaCase = "—";
    var maxTopDispMm = 0, maxTopDispCase = "—";
    var maxDispRatio = 1.0, maxDispRatioStory = 0, maxDispRatioCase = "—";

    for (var sIdx = 1; sIdx <= nStories; sIdx++) {
      var bestTheta = 0, bestDriftMm = 0, bestCase = "—", bestDispMm = 0, bestAvgDispMm = 0;
      var bestDR = 1.0, bestDRCase = "—";
      dispCandidates.forEach(function (cand) {
        var ev = evalDispForAna(cand.ana, cand.name, cand.axis);
        if (!ev || !ev.stories[sIdx - 1]) { return; }
        var sr = ev.stories[sIdx - 1];
        if (sr.theta >= bestTheta) {
          bestTheta = sr.theta; bestDriftMm = sr.driftMm; bestCase = sr.caseName;
          bestDispMm = sr.dispMm; bestAvgDispMm = sr.avgDispMm;
        }
        if (sr.dispRatio > bestDR && sr.dispMm > 0.05) {
          bestDR = sr.dispRatio; bestDRCase = sr.caseName;
        }
        if (sIdx === nStories && ev.topDispMm >= maxTopDispMm) {
          maxTopDispMm = ev.topDispMm; maxTopDispCase = cand.name;
        }
      });

      var dh = Math.max(1e-6, levels[sIdx].z - levels[sIdx - 1].z);
      var refDriftM = (refDispEval && refDispEval.stories[sIdx - 1]) ? (refDispEval.stories[sIdx - 1].avgDriftMm / 1000) : 0;
      var vRef = refStoryShear[sIdx] || 0;
      var useDVal = cfg.stiffRatioMethod === "d_val";
      var kLat = (!useDVal && vRef > 1e-6 && refDriftM > 1e-9) ? (vRef / refDriftM) : storyColK[sIdx];
      var kSource = (!useDVal && vRef > 1e-6 && refDriftM > 1e-9) ? "V/Δu" : "D值法";

      var cumG = 0;
      for (var j = sIdx; j <= nStories; j++) { cumG += storyG[j]; }
      var qV = Math.max(quakeShearX ? quakeShearX[sIdx] : 0, quakeShearY ? quakeShearY[sIdx] : 0);
      var wV = Math.max(windShearX ? windShearX[sIdx] : 0, windShearY ? windShearY[sIdx] : 0);
      var shearWeightPct = (cumG > 1e-6 && qV > 0) ? (qV / cumG * 100) : 0;
      var frameSW = (storyG[sIdx] > 1e-6 && kLat > 0) ? (kLat * dh / storyG[sIdx]) : 0;

      storyRows.push({
        story: sIdx, z0: levels[sIdx - 1].z, z1: levels[sIdx].z, h: dh,
        Gd: storyD[sIdx], Gl: storyL[sIdx], G: storyG[sIdx], cumG: cumG,
        Vref: vRef, Vq: qV, Vw: wV, Vu: storyVu[sIdx],
        dispMm: bestDispMm, avgDispMm: bestAvgDispMm, driftMm: bestDriftMm,
        theta: bestTheta, thetaDen: bestTheta > 1e-9 ? Math.round(1 / bestTheta) : 0, thetaCase: bestCase,
        dispRatio: bestDR, dispRatioCase: bestDRCase,
        K: kLat, kSource: kSource,
        stiffRatio: null, shearCapRatio: null, massRatio: null,
        shearWeightPct: shearWeightPct, frameSW: frameSW,
        isWeakStiff: false, isWeakCap: false
      });

      if (bestTheta > maxTheta) { maxTheta = bestTheta; maxThetaStory = sIdx; maxThetaCase = bestCase; }
      if (bestDR > maxDispRatio) { maxDispRatio = bestDR; maxDispRatioStory = sIdx; maxDispRatioCase = bestDRCase; }
    }

    var minStiffRatio = Infinity, minStiffStory = 0;
    var minShearCapRatio = Infinity, minShearCapStory = 0;
    var maxMassRatio = 0, maxMassStory = 0;
    var minFrameSW = Infinity, minFrameSWStory = 0;
    var minShearWeightPct = Infinity, minShearWeightStory = 0;

    for (var rI = 0; rI < storyRows.length; rI++) {
      var cur = storyRows[rI];
      if (rI < storyRows.length - 1) {
        var nxt = storyRows[rI + 1];
        if (nxt.K > 1e-6 && cur.K > 0) {
          var hCorr = (cfg.stiffRatioMethod === "shear_h") ? (cur.h / Math.max(nxt.h, 1e-6)) : 1.0;
          cur.stiffRatio = (cur.K / nxt.K) * hCorr;
          if (cur.stiffRatio < (cfg.stiffRatioLim || 0.70) - 1e-6) { cur.isWeakStiff = true; }
          if (cur.stiffRatio < minStiffRatio) { minStiffRatio = cur.stiffRatio; minStiffStory = cur.story; }
        }
        if (nxt.Vu > 1e-6 && cur.Vu > 0) {
          cur.shearCapRatio = cur.Vu / nxt.Vu;
          if (cur.shearCapRatio < (cfg.shearCapRatioLim || 0.80) - 1e-6) { cur.isWeakCap = true; }
          if (cur.shearCapRatio < minShearCapRatio) { minShearCapRatio = cur.shearCapRatio; minShearCapStory = cur.story; }
        }
      }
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

    // 4.7 瑞利法基本周期 T1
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
    var empTlo = nStories > 0 ? sys.periodCoefLo * nStories : 0;
    var empThi = nStories > 0 ? sys.periodCoefHi * nStories : 0;

    // 4.8 抗倾覆力矩 MR / MO
    var Mo = 0, Mr = 0, overturnRatio = 0;
    var MoWind = 0, MoQuake = 0;
    var baseWidth = refLatAxis === "y" ? (By || Bx) : (Bx || By);
    if (storyRows.length) {
      for (var oi = 1; oi <= nStories; oi++) {
        var dz = Math.max(0, levels[oi].z - minZ);
        if (refLatCaseId) { Mo += Math.abs(refLatVec[oi] || 0) * dz; }
        MoWind += Math.max(Math.abs(latWx.fx[oi] || 0), Math.abs(latWy.fy[oi] || 0)) * dz;
        MoQuake += Math.max(Math.abs(latEx.fx[oi] || 0), Math.abs(latEy.fy[oi] || 0)) * dz;
      }
      Mr = totalG * (baseWidth * 0.5);
      if (Mo > 1e-6 && Mr > 0) { overturnRatio = Mr / Mo; }
    }

    // 4.9 构件统计与超限诊断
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

    if (designRes && designRes.members) {
      members.forEach(function (m) {
        var r = designRes.members[m.id];
        if (!r) { return; }
        designedMembers++;
        if (r.ok) { passedMembers++; } else { failedCount++; }
        if (r.type === "steel") {
          steelCnt++;
          if (!r.ok) { steelFail++; }
          if ((r.ratio || 0) > maxSteelEta) { maxSteelEta = r.ratio || 0; maxSteelMid = m.id; }
        } else {
          concCnt++;
          if (r.kind === "col") { colCnt++; if (!r.ok) { colFail++; } }
          else if (r.kind === "brace") { braceCnt++; if (!r.ok) { braceFail++; } }
          else { beamCnt++; if (!r.ok) { beamFail++; } }
          if (r.kind === "col" || r.kind === "brace") {
            var colMuMax = 0;
            (r.zones || []).forEach(function (z) { if (isFinite(z.muN) && z.muN > colMuMax) { colMuMax = z.muN; } });
            if (colMuMax > maxMuN) { maxMuN = colMuMax; maxMuNMid = m.id; }
            if (r.axialOk === false || colMuMax > muNLimUsed + 1e-6) { muNFailCnt++; }
          } else {
            var dr = (r.deflAllow > 1e-6) ? (r.defl / r.deflAllow) : 0;
            if (dr > maxDeflRatio) { maxDeflRatio = dr; maxDeflMm = r.defl || 0; maxDeflMid = m.id; }
            if (r.deflOk === false) { deflFailCnt++; }
            if ((r.crack || 0) > maxCrackMm) { maxCrackMm = r.crack || 0; maxCrackLim = r.crackAllow || cfg.crackLim || 0.30; maxCrackMid = m.id; }
            if (r.crackOk === false) { crackFailCnt++; }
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
            mid: m.id,
            kindLabel: (r.cls && r.cls.label) || (r.kind === "col" ? "柱" : r.kind === "brace" ? "斜撑" : "梁"),
            mat: r.mat || "—", secText: sectionText(memSec[m.id] || r.sec),
            brief: memberFailBrief(r), reasons: reasons.length ? reasons.join("；") : "设计验算不满足", maxUtil: maxUtil
          });
        }
      });
    }

    // 等效楼面面积估算（用于 YJK 单方含钢量 kg/m² 与单方砼量 m³/m² 经济指标参考）
    var floorAreaOne = is3D ? (Bx * By) : (Bx * 6.0); // 2D 框架按常规 6m 柱距估算从属面积
    var equivTotalArea = nStories > 0 && floorAreaOne > 1e-3 ? (floorAreaOne * nStories) : Math.max(1, Bx * 6.0);

    // 4.10 严格汇总 13 项整体控制指标（含完整 YJK「七大比」）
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
    pushItem("刚度与变形", "顶点最大侧移与高宽比 u_top/H", "", "JGJ 3 §3.3.2 / §3.7.3",
      "u=" + fx(maxTopDispMm, 2) + "mm (" + (topRatio > 1e-9 ? "1/" + Math.round(1 / topRatio) : "≈0") + ")；H/B=" + fx(hbMax, 2),
      "u/H≤1/" + Math.round(cfg.driftLimDen) + "；H/B≤" + fx(sys.hbLim, 1),
      topRatio > 1e-9 ? fx(topRatio / driftLim, 3) : "0.000",
      (H > 1e-6) ? ((topOk && hbOk) ? "pass" : "fail") : "info",
      (!hbOk ? "高宽比偏大，需加强基础埋深与抗倾覆；" : "") + (topOk ? "顶点位移满足控制" : "顶点总侧移超限"));

    // 3. 位移比（七大比 #3）
    if (is3D && nStories > 0 && maxTopDispMm > 0.05) {
      var drOk = maxDispRatio <= (cfg.dispRatioLim || 1.20) + 1e-6;
      pushItem("平面规则性", "楼层最大位移比 δmax/δavg", "位移比", "JGJ 3 §3.4.5 / GB 50011 §3.4.3",
        fx(maxDispRatio, 3) + "（第" + maxDispRatioStory + "层，" + maxDispRatioCase + "）",
        "≤ " + fx(cfg.dispRatioLim, 2) + "（严控1.40）",
        fx(maxDispRatio / (cfg.dispRatioLim || 1.20), 3),
        drOk ? "pass" : "fail",
        drOk ? "平面抗扭分布均匀，无扭转不规则" : "存在扭转不规则：建议将抗侧构件外移或减小质心刚心偏心");
    } else {
      pushItem("平面规则性", "楼层最大位移比 δmax/δavg", "位移比", "JGJ 3 §3.4.5",
        is3D ? "1.000（无显著水平侧移）" : "1.000（2D 平面模型）",
        "≤ " + fx(cfg.dispRatioLim, 2), "—", "info",
        is3D ? "施加水平风/震荷载后实算扭转位移比" : "2D 平面模型不发生空间扭转，3D 空间模型自动实算");
    }

    // 4. 侧向刚度比（七大比 #4）
    if (nStories >= 2 && isFinite(minStiffRatio)) {
      var srOk = minStiffRatio >= (cfg.stiffRatioLim || 0.70) - 1e-6;
      pushItem("竖向规则性", "楼层最小侧向刚度比 Ki/Ki+1", "刚度比", "GB 50011 §3.4.3 / JGJ 3 §3.5.2",
        fx(minStiffRatio, 3) + "（第" + minStiffStory + "层/第" + (minStiffStory + 1) + "层，" + storyRows[minStiffStory - 1].kSource + "）",
        "≥ " + fx(cfg.stiffRatioLim, 2),
        fx((cfg.stiffRatioLim || 0.70) / Math.max(minStiffRatio, 1e-6), 3),
        srOk ? "pass" : "fail",
        srOk ? "竖向侧向刚度连续，无刚度软弱层" : "第" + minStiffStory + "层为刚度软弱层，地震剪力应按总信息放大 " + fx(cfg.weakStoryAmp, 2) + " 倍");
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
        scrOk ? "各楼层抗侧力构件受剪承载力连续，无承载力薄弱层" : "第" + minShearCapStory + "层为承载力薄弱层，建议加大该层柱截面或加密箍筋");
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
        qOk ? "地震基底及各层剪重比满足规范下限" : "剪重比不足，应按表5.2.5放大楼层地震剪力或提高抗侧刚度");
    } else {
      pushItem("抗震与稳定", "楼层最小剪重比 λ = VE/ΣG", "剪重比", "GB 50011 表5.2.5", "未施加 Ex/Ey 工况", "≥ " + fx(swMinLim, 2) + "%", "—", "info", "在荷载面板 Ex/Ey 工况施加水平地震后自动核算");
    }

    // 9. 基本自振周期与周期比（七大比 #2）
    if (T1raw > 0) {
      var tInRange = (empTlo <= 0) || (T1red >= empTlo * 0.5 && T1red <= empThi * 1.6);
      pushItem("动力特性", "基本自振周期 T1 与周期比说明", "周期比", "JGJ 3 §4.3.17 / §3.4.5",
        "T1=" + fx(T1raw, 3) + "s，折减 " + fx(T1red, 3) + "s（" + t1Method + "）",
        "经验 " + fx(empTlo, 2) + "~" + fx(empThi, 2) + "s；Tt/T1≤" + fx(cfg.periodRatioLim, 2),
        empThi > 0 ? fx(T1red / ((empTlo + empThi) * 0.5), 2) : "—",
        tInRange ? "pass" : "info",
        "折减系数 ψT=" + fx(cfg.periodFactor, 2) + "、场地 Tg=" + fx(cfg.tg, 2) + "s；扭转周期比 Tt/T1 需模态特征值分析专项复核");
    } else {
      pushItem("动力特性", "基本自振周期 T1 与周期比说明", "周期比", "JGJ 3 §4.3.17", "—", "Tt/T1 ≤ " + fx(cfg.periodRatioLim, 2), "—", "info", "内置静力法未触发多层侧向瑞利周期");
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
      var capFail = failedList.filter(function (f) {
        return /受弯|受剪|PMM|轴压比|η=|配筋率/.test(f.brief);
      }).length;
      pushItem("构件承载力", "全楼构件承载力 / 配筋 / 应力比", "", "GB 50010 / GB 50017",
        "已设计 " + designedMembers + " 根（通过 " + (designedMembers - capFail) + " / 承载力超限 " + capFail + " 根）" + (steelCnt ? "；钢最大η=" + fx(maxSteelEta, 2) : ""),
        "超限构件数 = 0（η≤1.00）",
        fx((designedMembers - capFail) / designedMembers * 100, 1) + "%",
        capFail === 0 ? "pass" : "fail",
        capFail === 0 ? "全部设计构件强度、配筋及压弯承载力满足要求" : "存在承载力超限构件，详见超限杆件清单");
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

    // 汇总 YJK 七大比专表（顺序固定：轴压比、周期比、位移比、刚度比、剪重比、刚重比、受剪承载力比）
    var sevenOrder = ["轴压比", "周期比", "位移比", "刚度比", "剪重比", "刚重比", "受剪承载力比"];
    var sevenRatios = sevenOrder.map(function (tag) {
      var it = items.filter(function (x) { return x.sevenTag === tag; })[0];
      return {
        tag: tag,
        value: it ? it.calcText : "—",
        limit: it ? it.limitText : "—",
        status: it ? it.status : "info",
        clause: it ? it.clause : ""
      };
    });

    var passItems = 0, failItems = 0, infoItems = 0;
    items.forEach(function (it) {
      if (it.status === "pass") { passItems++; }
      else if (it.status === "fail") { failItems++; }
      else { infoItems++; }
    });
    var overallOk = (failItems === 0 && failedCount === 0 && designedMembers > 0);
    var concVol = (designRes && designRes.concVol) || 0;
    var rebarWt = (designRes && designRes.rebarWt) || 0;
    var steelWt = (designRes && designRes.steelWt) || 0;

    return {
      cfg: cfg, sys: sys, safety: safety, seismicIntensity: seiInfo,
      seismicGrade: (designRes && designRes.seismicId) || cfg.frameSeismicGrade || "none",
      seismicGradeLabel: SEISMIC_LABELS[(designRes && designRes.seismicId) || cfg.frameSeismicGrade || "none"] || "非抗震",
      codeConc: (designRes && designRes.codeConc) || cfg.codeConc || "GB50010-2010",
      codeSteel: (designRes && designRes.codeSteel) || cfg.codeSteel || "GB50017-2017",
      dim: is3D ? "3D" : "2D",
      geometry: {
        nodes: nodes.length, members: totalMembers, areas: areas.length,
        stories: nStories, height: H, Bx: Bx, By: By,
        totalD: totalD, totalL: totalL, totalG: totalG, selfWeightTot: selfWeightTot,
        equivArea: equivTotalArea
      },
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
      overallOk: overallOk,
      hasLateral: hasAnyLateral,
      autoSelfWeight: autoSelfWeight,
      comboCount: (combos || []).filter(function (c) { return c.enabled !== false; }).length
    };
  }

  /* ==================== 5. 仿 YJK 纯文本 WMASS / WDISP / WZQ 报告生成 ==================== */

  function padR(s, n) { s = String(s == null ? "" : s); while (s.length < n) { s += " "; } return s; }
  function padL(s, n) { s = String(s == null ? "" : s); while (s.length < n) { s = " " + s; } return s; }

  function toYjkPlainText(rep) {
    var L = [], c = rep.cfg, g = rep.geometry, ms = rep.memberStats, st = rep.itemStats, km = rep.keyMetrics;
    L.push("================================================================================");
    L.push("  FrameLab 结构总信息与整体指标计算报告（仿 YJK WMASS.OUT / WDISP.OUT / WZQ.OUT）");
    L.push("================================================================================");
    L.push("【一、总信息参数摘要 (WMASS.OUT)】");
    L.push("  结构体系        : " + rep.sys.label + " (" + rep.dim + ")");
    L.push("  结构安全等级    : " + rep.safety.label + "   设计使用年限: " + c.designLife + " 年");
    L.push("  抗震设防烈度    : " + rep.seismicIntensity.label + "   抗震等级(框/墙): " + (SEISMIC_LABELS[c.frameSeismicGrade] || "非抗震") + " / " + (SEISMIC_LABELS[c.wallSeismicGrade] || "非抗震"));
    L.push("  场地类别与分组  : " + (SITE_CLASSES[c.siteClass] || c.siteClass) + " / 第" + c.seismicGroup + "组   特征周期 Tg = " + fx(c.tg, 2) + " s");
    L.push("  阻尼比 / 折减   : ζ = " + fx(c.dampingRatio, 2) + "   周期折减 ψT = " + fx(c.periodFactor, 2) + "   中梁刚度放大 = " + fx(c.beamStiffAmp, 2));
    L.push("  基本风压 w0     : " + fx(c.windW0, 2) + " kN/m² (粗糙度 " + c.windRoughness + " 类，体型系数 " + fx(c.windShapeCoef, 2) + ")");
    L.push("  结构规模与重力  : " + g.stories + " 层 / 总高 H=" + fx(g.height, 2) + " m / 总重力代表值 ΣG=" + fx(g.totalG, 1) + " kN (恒 " + fx(g.totalD, 1) + " + " + fx(c.liveCombPsiQ, 2) + "×活 " + fx(g.totalL, 1) + ")");
    L.push("");
    L.push("【二、YJK 七大比及 13 项整体指标校核结论】 共 " + st.total + " 项：通过 " + st.pass + " / 超限 " + st.fail + " / 提示 " + st.info);
    rep.items.forEach(function (it) {
      var stTxt = it.status === "pass" ? "[PASS]" : (it.status === "fail" ? "[FAIL]" : "[INFO]");
      L.push("  " + padL(it.index, 2) + ". " + stTxt + " " + it.name + " : " + it.calcText + "  (限值: " + it.limitText + ")");
    });
    L.push("");
    if (rep.stories && rep.stories.length) {
      L.push("【三、各楼层指标明细 (WMASS + WDISP)】");
      L.push("  Floor  Elev(m)   H(m)    Gi(kN)   Vref(kN)   Drift(mm)    Theta   DispRat  StiffRat  CapRat  ShearWt%");
      for (var i = rep.stories.length - 1; i >= 0; i--) {
        var sr = rep.stories[i];
        L.push("  " + padL(sr.story + "F", 5) + padL(fx(sr.z1, 2), 9) + padL(fx(sr.h, 2), 7) +
          padL(fx(sr.G, 1), 10) + padL(sr.Vref > 1e-6 ? fx(sr.Vref, 1) : "0.0", 11) +
          padL(fx(sr.driftMm, 2), 12) + padL(sr.thetaDen ? ("1/" + sr.thetaDen) : "0", 9) +
          padL(fx(sr.dispRatio, 2), 9) + padL(sr.stiffRatio != null ? fx(sr.stiffRatio, 2) : "—", 10) +
          padL(sr.shearCapRatio != null ? fx(sr.shearCapRatio, 2) : "—", 8) +
          padL(sr.Vq > 0 ? (fx(sr.shearWeightPct, 2) + "%") : "—", 10));
      }
      L.push("");
    }
    L.push("【四、全楼构件统计与材料经济指标】");
    L.push("  模型总构件: " + ms.total + " 根   已设计: " + ms.designed + " 根   通过: " + ms.passed + " 根   超限: " + ms.failed + " 根 (通过率 " + fx(ms.passRate, 1) + "%)");
    L.push("  混凝土: " + fx(rep.materials.concVol, 2) + " m³ (" + fx(rep.materials.concPerM2, 3) + " m³/m²)   钢筋: " + fx(rep.materials.rebarWt / 1000, 2) + " t (" + fx(rep.materials.rebarPerM2, 1) + " kg/m²)   型钢: " + fx(rep.materials.steelWt / 1000, 2) + " t");
    L.push("  基本自振周期(瑞利法): T1=" + fx(km.T1raw, 3) + "s   折减后 T1'=" + fx(km.T1red, 3) + "s   抗倾覆 MR/MO=" + (km.overturnRatio > 0 ? fx(km.overturnRatio, 2) : "—"));
    if (rep.failedMembers.length) {
      L.push("  超限杆件明细:");
      rep.failedMembers.forEach(function (fm) {
        L.push("    - M" + fm.mid + " (" + fm.kindLabel + ", " + fm.mat + ", " + fm.secText + "): " + fm.reasons);
      });
    }
    return L.join("\n");
  }

  /* ==================== 6. 矢量 SVG 图表 ==================== */

  function palette(isLight) {
    if (isLight) {
      return { bg: "#ffffff", card: "#f6f8fc", border: "#cbd5e6", text: "#1e293b", muted: "#5a6b88", grid: "#dbe3f0", primary: "#0b7fa8", ok: "#15803d", fail: "#dc2626", bar2: "#6366f1" };
    }
    return { bg: "#262c3e", card: "#2f364c", border: "#485270", text: "#edf0f7", muted: "#9aa5c2", grid: "#3d4662", primary: "#e5b567", ok: "#4ade80", fail: "#ff6b6b", bar2: "#60a5fa" };
  }

  function drawStoryDriftSVG(rep, isLight) {
    var pal = palette(isLight), stories = rep.stories || [];
    var W = 330, H = 210, padL = 44, padR = 24, padT = 26, padB = 30;
    var pw = W - padL - padR, ph = H - padT - padB;
    var limTheta = 1 / Math.max(10, rep.keyMetrics.driftLimDen || 550);
    var maxV = limTheta * 1.25;
    stories.forEach(function (s) { if (s.theta > maxV) { maxV = s.theta * 1.15; } });
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">各楼层层间位移角 θ 与规范限值</text>');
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
    svg.push('<line x1="' + limX.toFixed(1) + '" y1="' + padT + '" x2="' + limX.toFixed(1) + '" y2="' + (padT + ph) + '" stroke="' + pal.fail + '" stroke-width="1.5" stroke-dasharray="4,3"/>');
    svg.push('<text x="' + Math.min(W - 6, limX + 3).toFixed(1) + '" y="' + (padT + 10) + '" font-size="9" font-weight="700" fill="' + pal.fail + '">限值1/' + Math.round(rep.keyMetrics.driftLimDen) + '</text>');
    var rowH = ph / stories.length, pts = [];
    stories.forEach(function (s, idx) {
      var cy = padT + ph - (idx + 0.5) * rowH;
      var cx = padL + pw * Math.min(1, s.theta / maxV);
      var bh = Math.min(16, rowH * 0.56);
      var col = (s.theta > limTheta + 1e-9) ? pal.fail : pal.primary;
      svg.push('<rect x="' + padL + '" y="' + (cy - bh / 2).toFixed(1) + '" width="' + Math.max(1.5, cx - padL).toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="' + col + '" opacity="0.72"/>');
      svg.push('<text x="' + (padL - 5) + '" y="' + (cy + 3).toFixed(1) + '" text-anchor="end" font-size="9.5" fill="' + pal.text + '">' + s.story + 'F</text>');
      svg.push('<text x="' + Math.min(W - 6, cx + 4).toFixed(1) + '" y="' + (cy + 3).toFixed(1) + '" font-size="9" fill="' + pal.text + '">' + (s.theta > 1e-9 ? ("1/" + s.thetaDen) : "0") + '</text>');
      pts.push(cx.toFixed(1) + "," + cy.toFixed(1));
    });
    if (pts.length >= 2) { svg.push('<polyline fill="none" stroke="' + pal.text + '" stroke-width="1.2" opacity="0.55" points="' + pts.join(" ") + '"/>'); }
    svg.push('<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (padT + ph) + '" stroke="' + pal.muted + '"/>');
    svg.push('<line x1="' + padL + '" y1="' + (padT + ph) + '" x2="' + (padL + pw) + '" y2="' + (padT + ph) + '" stroke="' + pal.muted + '"/></svg>');
    return svg.join("");
  }

  function drawStoryGravityStiffSVG(rep, isLight) {
    var pal = palette(isLight), stories = rep.stories || [];
    var W = 330, H = 210, padL = 44, padR = 24, padT = 26, padB = 30;
    var pw = W - padL - padR, ph = H - padT - padB;
    var maxG = 1e-6, maxK = 1e-6;
    stories.forEach(function (s) { if (s.G > maxG) { maxG = s.G; } if (s.K > maxK) { maxK = s.K; } });
    var svg = ['<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">'];
    svg.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="4" fill="' + pal.card + '" stroke="' + pal.border + '"/>');
    svg.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.text + '">楼层重力 Gi (柱) 与侧向刚度 Ki (折线)</text>');
    if (!stories.length) {
      svg.push('<text x="' + (W / 2) + '" y="' + (H / 2) + '" text-anchor="middle" font-size="11" fill="' + pal.muted + '">无多层数据</text></svg>');
      return svg.join("");
    }
    var rowH = ph / stories.length, kPts = [];
    stories.forEach(function (s, idx) {
      var cy = padT + ph - (idx + 0.5) * rowH;
      var gx = padL + pw * 0.85 * (s.G / maxG);
      var kx = padL + pw * 0.85 * (s.K / maxK);
      var bh = Math.min(15, rowH * 0.52);
      svg.push('<rect x="' + padL + '" y="' + (cy - bh / 2).toFixed(1) + '" width="' + Math.max(2, gx - padL).toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="2" fill="' + pal.bar2 + '" opacity="0.55"/>');
      svg.push('<text x="' + (padL - 5) + '" y="' + (cy + 3).toFixed(1) + '" text-anchor="end" font-size="9.5" fill="' + pal.text + '">' + s.story + 'F</text>');
      svg.push('<text x="' + (gx + 4).toFixed(1) + '" y="' + (cy + 3).toFixed(1) + '" font-size="8.8" fill="' + pal.muted + '">' + fx(s.G, 0) + 'kN</text>');
      kPts.push(kx.toFixed(1) + "," + cy.toFixed(1));
    });
    if (kPts.length >= 2) { svg.push('<polyline fill="none" stroke="' + pal.primary + '" stroke-width="2" points="' + kPts.join(" ") + '"/>'); }
    stories.forEach(function (s, idx) {
      var cy = padT + ph - (idx + 0.5) * rowH, kx = padL + pw * 0.85 * (s.K / maxK);
      svg.push('<circle cx="' + kx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="3.2" fill="' + pal.primary + '" stroke="' + pal.bg + '" stroke-width="1"/>');
    });
    svg.push('<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (padT + ph) + '" stroke="' + pal.muted + '"/>');
    svg.push('<line x1="' + padL + '" y1="' + (padT + ph) + '" x2="' + (padL + pw) + '" y2="' + (padT + ph) + '" stroke="' + pal.muted + '"/>');
    svg.push('<text x="' + padL + '" y="' + (H - 10) + '" font-size="9" fill="' + pal.bar2 + '">■ 层重力 Gi</text>');
    svg.push('<text x="' + (padL + 95) + '" y="' + (H - 10) + '" font-size="9" fill="' + pal.primary + '">● 层抗侧刚度 Ki</text></svg>');
    return svg.join("");
  }

  /* ==================== 7. 报表 HTML 渲染（「简洁版」与「详细版」双模式） ==================== */

  function statusBadge(status) {
    if (status === "pass") { return '<span class="cb-badge ok">✔ 满足</span>'; }
    if (status === "fail") { return '<span class="cb-badge fail">✘ 超限</span>'; }
    return '<span class="cb-badge info">ℹ 提示</span>';
  }

  function renderSevenRatioCards(rep) {
    var h = ['<div class="or-seven-grid">'];
    rep.sevenRatios.forEach(function (sr) {
      var cls = sr.status === "fail" ? "fail" : (sr.status === "pass" ? "ok" : "info");
      h.push('<div class="or-seven-card ' + cls + '">');
      h.push('<div class="or-s-top"><span>' + esc(sr.tag) + '</span>' + statusBadge(sr.status) + '</div>');
      h.push('<div class="or-s-val" title="' + esc(sr.value) + '">' + esc(sr.value) + '</div>');
      h.push('<div class="or-s-lim">限值：' + esc(sr.limit) + '</div>');
      h.push('</div>');
    });
    h.push('</div>');
    return h.join("");
  }

  function renderMemberSummarySection(rep, numPrefix, isBrief) {
    var ms = rep.memberStats, h = [];
    h.push('<div class="cb-sec"><h3>' + numPrefix + '构件设计统计与超限杆件清单</h3>');
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
    h.push('<th>构件类别</th><th>模型总数</th><th>已设计数</th><th>通过数</th><th>超限数</th><th>通过率</th>');
    h.push('</tr></thead><tbody>');
    function catRow(nm, tot, fail) {
      var okN = Math.max(0, tot - fail);
      h.push('<tr><td>' + nm + '</td><td>' + tot + '</td><td>' + tot + '</td><td>' + okN + '</td><td style="' + (fail > 0 ? 'color:#ef4444;font-weight:700' : '') + '">' + fail + '</td><td>' + (tot > 0 ? fx(okN / tot * 100, 1) + '%' : '—') + '</td></tr>');
    }
    h.push('<tr><td><b>全楼合计</b></td><td><b>' + ms.total + '</b></td><td><b>' + ms.designed + '</b></td><td><b>' + ms.passed + '</b></td><td style="' + (ms.failed > 0 ? 'color:#ef4444;font-weight:700' : 'color:#22c55e;font-weight:700') + '"><b>' + ms.failed + '</b></td><td><b>' + fx(ms.passRate, 1) + '%</b></td></tr>');
    if (!isBrief) {
      if (ms.beamCnt) { catRow("混凝土梁", ms.beamCnt, ms.beamFail); }
      if (ms.colCnt) { catRow("混凝土柱", ms.colCnt, ms.colFail); }
      if (ms.braceCnt) { catRow("混凝土斜撑", ms.braceCnt, ms.braceFail); }
      if (ms.steelCnt) { catRow("钢结构构件", ms.steelCnt, ms.steelFail); }
    }
    h.push('</tbody></table></div>');

    if (rep.failedMembers.length) {
      h.push('<div class="cb-tbl-wrap" style="margin-top:6px"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
      h.push('<th>杆件号</th><th>类型</th><th>材料</th><th>截面(mm)</th><th>超限原因</th><th>利用比</th><th>操作</th>');
      h.push('</tr></thead><tbody>');
      rep.failedMembers.forEach(function (fm) {
        h.push('<tr class="or-row-fail">');
        h.push('<td style="text-align:center"><b>M' + fm.mid + '</b></td>');
        h.push('<td style="text-align:center">' + esc(fm.kindLabel) + '</td>');
        h.push('<td style="text-align:center">' + esc(fm.mat) + '</td>');
        h.push('<td style="text-align:center">' + esc(fm.secText) + '</td>');
        h.push('<td style="text-align:left">' + esc(fm.reasons) + '</td>');
        h.push('<td style="text-align:center">' + (fm.maxUtil > 0 ? fx(fm.maxUtil, 2) : '—') + '</td>');
        h.push('<td style="text-align:center"><button type="button" class="cb-btn-reset or-jump-btn" data-or-mid="' + fm.mid + '">查看计算书</button></td>');
        h.push('</tr>');
      });
      h.push('</tbody></table></div>');
    } else if (ms.designed > 0) {
      h.push('<div class="cb-conclusion ok"><div class="cb-con-t">✔ 全楼 ' + ms.designed + ' 根已设计构件全部满足要求，无超限杆件。</div></div>');
    }
    h.push('</div>');
    return h.join("");
  }

  function fmtParamValue(f, val) {
    if (f.type === "bool") { return val ? "是（勾选）" : "否"; }
    if (f.type === "select" && Array.isArray(f.options)) {
      for (var i = 0; i < f.options.length; i++) {
        if (String(f.options[i][0]) === String(val)) { return f.options[i][1]; }
      }
    }
    return String(val == null ? "—" : val) + (f.unit ? (" " + f.unit) : "");
  }

  function renderHtml(rep, opts) {
    opts = opts || {};
    var isLight = !!opts.isLight;
    var mode = opts.reportMode === "brief" ? "brief" : "detail"; // "brief" 简洁版 | "detail" 详细版
    var ms = rep.memberStats, g = rep.geometry, st = rep.itemStats, km = rep.keyMetrics, m = rep.materials;
    var h = [];
    h.push('<div class="cb-doc or-doc">');

    // 顶部交互工具条：简洁版 / 详细版切换 + 打开总信息设置 + 复制 YJK 纯文本
    if (!opts.forPrint) {
      h.push('<div class="cb-toolbar">');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="openParams">⚙ 修改总信息参数</button>');
      h.push('<button type="button" class="cb-btn-reset" data-or-act="copyTxt">📋 复制 YJK 文本报告</button>');
      h.push('<div class="cb-seg">');
      h.push('<button type="button" data-or-mode="brief" class="' + (mode === "brief" ? "active" : "") + '">简洁版（审图核心）</button>');
      h.push('<button type="button" data-or-mode="detail" class="' + (mode === "detail" ? "active" : "") + '">详细版（YJK全量）</button>');
      h.push('</div></div>');
    }

    // 顶部总评头卡片
    h.push('<div class="cb-header-card ' + (rep.overallOk ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-hc-top">');
    h.push('<div><div class="cb-hc-title">' + (mode === "brief" ? '主要指标汇总表（简洁版 · YJK 审图速查）' : '结构总信息与工程指标汇总详细报表（YJK / PKPM 全量版）') + '</div>');
    h.push('<div class="cb-hc-sub">' + esc(rep.sys.label) + ' · ' + esc(rep.dim) + ' · ' + esc(rep.codeConc) + ' / ' + esc(rep.codeSteel) + ' · ' + esc(rep.seismicIntensity.label) + ' · ' + esc(rep.seismicGradeLabel) + ' · Tg=' + fx(rep.cfg.tg, 2) + 's</div></div>');
    h.push(rep.overallOk ? '<span class="cb-badge ok">✔ 整体评判通过</span>' : '<span class="cb-badge fail">✘ 存在超限指标</span>');
    h.push('</div>');
    h.push('<div class="cb-kv-grid">');
    h.push('<div><span>总体控制指标（共 ' + st.total + ' 项）</span><b>通过 ' + st.pass + ' · 超限 ' + st.fail + ' · 提示 ' + st.info + '</b></div>');
    h.push('<div><span>全楼构件统计</span><b>共 ' + ms.total + ' 根 · 已设计 ' + ms.designed + ' · 超限 ' + ms.failed + '</b></div>');
    h.push('<div><span>建筑规模（层数 / 总高）</span><b>' + g.stories + ' 层 / ' + fx(g.height, 2) + ' m（' + g.nodes + ' 节点）</b></div>');
    h.push('<div><span>总重力代表值 ΣG</span><b>' + fx(g.totalG, 1) + ' kN（恒 ' + fx(g.totalD, 0) + ' / 活 ' + fx(g.totalL, 0) + '）</b></div>');
    h.push('<div><span>层间位移角 / 瑞利周期</span><b>' + (km.maxThetaDen ? ('1/' + km.maxThetaDen) : '≈0') + ' / T1\'=' + fx(km.T1red, 3) + 's</b></div>');
    h.push('<div><span>技术经济指标（含钢量参考）</span><b>砼 ' + fx(m.concVol, 2) + 'm³ · 筋 ' + fx(m.rebarWt / 1000, 2) + 't (' + fx(m.rebarPerM2, 1) + 'kg/m²)</b></div>');
    h.push('</div></div>');

    // YJK 七大比速查矩阵（两版共有，一眼审图）
    h.push('<div class="cb-sec"><h3>YJK「七大比」核心控制指标速查</h3>' + renderSevenRatioCards(rep) + '</div>');

    if (mode === "brief") {
      // ===== 简洁版：紧缩 13 项审图对比表 + 构件统计 + 材料经济简表 =====
      h.push('<div class="cb-sec"><h3>一、总体控制指标严格对比表（共 ' + st.total + ' 项：通过 ' + st.pass + ' · 超限 ' + st.fail + ' · 提示 ' + st.info + '）</h3>');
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

      h.push(renderMemberSummarySection(rep, "二、", true));

      h.push('<div class="cb-sec"><h3>三、技术经济与材料用量简表</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>项目</th><th>混凝土用量</th><th>钢筋总重</th><th>型钢总重</th><th>等效楼面面积</th><th>单方含钢量参考</th></tr></thead><tbody>');
      h.push('<tr><td>全楼汇总</td><td>' + fx(m.concVol, 2) + ' m³</td><td>' + fx(m.rebarWt / 1000, 2) + ' t</td><td>' + fx(m.steelWt / 1000, 2) + ' t</td><td>' + fx(g.equivArea, 1) + ' m²</td><td>' + fx(m.rebarPerM2 + m.steelPerM2, 1) + ' kg/m²</td></tr>');
      h.push('</tbody></table></div></div>');
    } else {
      // ===== 详细版：对标 YJK 完整计算书（8 大章 + 可折叠 WMASS/WDISP/WZQ 纯文本） =====

      // 第一章：10 大类 80 项总信息计算参数全表（WMASS.OUT 头部）
      h.push('<div class="cb-sec"><h3>第一章、结构总信息与计算参数全览（对标 YJK WMASS.OUT，共 ' + PARAM_TABS.reduce(function (a, t) { return a + t.fields.length; }, 0) + ' 项）</h3>');
      PARAM_TABS.forEach(function (tab) {
        h.push('<details class="cb-details" ' + (tab.id === "general" || tab.id === "seismic" || tab.id === "limits" ? "open" : "") + '>');
        h.push('<summary>' + esc(tab.title) + '（' + tab.fields.length + ' 项）</summary>');
        h.push('<div class="cb-tbl-wrap" style="margin-top:5px"><table class="cb-tbl cb-tbl-compact"><tbody>');
        for (var fi = 0; fi < tab.fields.length; fi += 2) {
          var f1 = tab.fields[fi], f2 = tab.fields[fi + 1];
          h.push('<tr>');
          h.push('<th style="width:24%">' + esc(f1.label) + '</th><td style="text-align:left;width:26%">' + esc(fmtParamValue(f1, rep.cfg[f1.key])) + '</td>');
          if (f2) {
            h.push('<th style="width:24%">' + esc(f2.label) + '</th><td style="text-align:left;width:26%">' + esc(fmtParamValue(f2, rep.cfg[f2.key])) + '</td>');
          } else {
            h.push('<th></th><td></td>');
          }
          h.push('</tr>');
        }
        h.push('</tbody></table></div></details>');
      });
      h.push('</div>');

      // 第二章：13 项总体控制指标规范深度对比评判表
      h.push('<div class="cb-sec"><h3>第二章、整体控制指标规范逐条深度评判表（共 ' + st.total + ' 项：实算校核 ' + st.checked + ' · 通过 ' + st.pass + ' · 超限 ' + st.fail + ' · 提示 ' + st.info + '）</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
      h.push('<th>序</th><th>类别</th><th>总体控制指标与工程调改建议</th><th>规范条文</th><th>计算结果</th><th>规范限值</th><th>比值</th><th>结论</th>');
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

      // 第三章：双矢量 SVG 指标分布图
      if (rep.stories && rep.stories.length) {
        h.push('<div class="cb-sec"><h3>第三章、楼层整体指标分布图</h3><div class="cb-pmm-grid">');
        h.push('<div>' + drawStoryDriftSVG(rep, isLight) + '</div>');
        h.push('<div>' + drawStoryGravityStiffSVG(rep, isLight) + '</div>');
        h.push('</div></div>');
      }

      // 第四章：质量、刚度、受剪承载力与刚重比明细（WMASS.OUT）
      h.push('<div class="cb-sec"><h3>第四章、各楼层质量、刚度、受剪承载力与刚重比明细（仿 WMASS.OUT）</h3>');
      if (rep.stories && rep.stories.length) {
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>层号</th><th>标高(m)</th><th>层高(m)</th><th>恒载D(kN)</th><th>活载L(kN)</th><th>重力代表Gi</th><th>质量比</th><th>侧向刚度Ki</th><th>刚度比</th><th>受剪承载力Vu</th><th>承载力比</th><th>层刚重比</th>');
        h.push('</tr></thead><tbody>');
        for (var si = rep.stories.length - 1; si >= 0; si--) {
          var sr = rep.stories[si];
          h.push('<tr' + ((sr.isWeakStiff || sr.isWeakCap) ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + sr.story + 'F</b></td>');
          h.push('<td>' + fx(sr.z1, 2) + '</td><td>' + fx(sr.h, 2) + '</td>');
          h.push('<td>' + fx(sr.Gd, 1) + '</td><td>' + fx(sr.Gl, 1) + '</td><td><b>' + fx(sr.G, 1) + '</b></td>');
          h.push('<td>' + (sr.massRatio != null ? fx(sr.massRatio, 2) : '—') + '</td>');
          h.push('<td>' + (sr.K > 0 ? fx(sr.K, 0) : '—') + '</td>');
          h.push('<td>' + (sr.stiffRatio != null ? (fx(sr.stiffRatio, 2) + (sr.isWeakStiff ? ' ✘' : '')) : '—') + '</td>');
          h.push('<td>' + (sr.Vu > 0 ? fx(sr.Vu, 1) : '—') + '</td>');
          h.push('<td>' + (sr.shearCapRatio != null ? (fx(sr.shearCapRatio, 2) + (sr.isWeakCap ? ' ✘' : '')) : '—') + '</td>');
          h.push('<td>' + (sr.frameSW > 0 ? fx(sr.frameSW, 1) : '—') + '</td>');
          h.push('</tr>');
        }
        h.push('</tbody></table></div>');
      } else {
        h.push('<div class="cb-subcell">当前模型无多层楼层划分。</div>');
      }
      h.push('</div>');

      // 第五章：位移、层间位移角与扭转位移比明细（WDISP.OUT）
      h.push('<div class="cb-sec"><h3>第五章、各楼层位移、层间位移角与扭转位移比明细（仿 WDISP.OUT）</h3>');
      if (rep.stories && rep.stories.length) {
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>');
        h.push('<th>层号</th><th>最大位移(mm)</th><th>平均位移(mm)</th><th>最大层间位移(mm)</th><th>层间位移角</th><th>控制工况/组合</th><th>扭转位移比</th><th>位移角判别</th>');
        h.push('</tr></thead><tbody>');
        var dLim = 1 / Math.max(10, km.driftLimDen || 550);
        for (var di = rep.stories.length - 1; di >= 0; di--) {
          var s2 = rep.stories[di], okS = s2.theta <= dLim + 1e-9;
          h.push('<tr' + (!okS ? ' class="or-row-fail"' : '') + '>');
          h.push('<td style="text-align:center"><b>' + s2.story + 'F</b></td>');
          h.push('<td>' + fx(s2.dispMm, 2) + '</td><td>' + fx(s2.avgDispMm, 2) + '</td>');
          h.push('<td>' + fx(s2.driftMm, 2) + '</td><td><b>' + (s2.thetaDen ? ('1/' + s2.thetaDen) : '≈0') + '</b></td>');
          h.push('<td style="text-align:center">' + esc(s2.thetaCase) + '</td>');
          h.push('<td>' + fx(s2.dispRatio, 3) + '</td>');
          h.push('<td style="text-align:center">' + (okS ? '<span class="cb-badge ok">✔</span>' : '<span class="cb-badge fail">✘</span>') + '</td>');
          h.push('</tr>');
        }
        h.push('</tbody></table></div>');
      }
      h.push('</div>');

      // 第六章：动力特性、剪重比与抗倾覆明细（WZQ.OUT & 抗倾覆）
      h.push('<div class="cb-sec"><h3>第六章、动力特性、地震剪重比与抗倾覆明细（仿 WZQ.OUT）</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><tbody>');
      h.push('<tr><th>瑞利法估算基本周期 T1</th><td>' + fx(km.T1raw, 3) + ' s（' + esc(km.t1Method) + '）</td><th>折减后基本周期 T1\'</th><td>' + fx(km.T1red, 3) + ' s（ψT=' + fx(rep.cfg.periodFactor, 2) + '）</td></tr>');
      h.push('<tr><th>场地特征周期 Tg</th><td>' + fx(rep.cfg.tg, 2) + ' s（' + esc(SITE_CLASSES[rep.cfg.siteClass] || rep.cfg.siteClass) + '·第' + esc(rep.cfg.seismicGroup) + '组）</td><th>风/震倾覆力矩 MO</th><td>风 ' + fx(km.MoWind, 1) + ' / 震 ' + fx(km.MoQuake, 1) + ' kN·m</td></tr>');
      h.push('<tr><th>基底抗倾覆力矩 MR</th><td>' + fx(km.Mr, 1) + ' kN·m</td><th>抗倾覆安全系数 MR/MO</th><td><b>' + (km.overturnRatio > 0 ? fx(km.overturnRatio, 2) : '—') + '</b>（限值 ≥ ' + fx(rep.cfg.overturnLim, 2) + '）</td></tr>');
      h.push('</tbody></table></div>');
      if (rep.stories && rep.stories.length) {
        h.push('<div class="cb-tbl-wrap" style="margin-top:5px"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>层号</th><th>累计重力 ΣG(kN)</th><th>风载层剪力 Vw(kN)</th><th>地震层剪力 VE(kN)</th><th>地震剪重比 λ(%)</th><th>规范限值(%)</th></tr></thead><tbody>');
        for (var qi = rep.stories.length - 1; qi >= 0; qi--) {
          var s3 = rep.stories[qi];
          h.push('<tr><td style="text-align:center"><b>' + s3.story + 'F</b></td><td>' + fx(s3.cumG, 1) + '</td><td>' + (s3.Vw > 1e-6 ? fx(s3.Vw, 1) : '—') + '</td><td>' + (s3.Vq > 1e-6 ? fx(s3.Vq, 1) : '—') + '</td><td>' + (s3.Vq > 0 ? (fx(s3.shearWeightPct, 2) + '%') : '—') + '</td><td>' + (rep.cfg.shearWeightLim > 0 ? ('≥ ' + fx(rep.cfg.shearWeightLim, 2) + '%') : '非抗震') + '</td></tr>');
        }
        h.push('</tbody></table></div>');
      }
      h.push('</div>');

      // 第七章：构件设计统计与超限杆件清单
      h.push(renderMemberSummarySection(rep, "第七章、", false));

      // 第八章：全楼材料与经济指标统计
      h.push('<div class="cb-sec"><h3>第八章、全楼材料用量与技术经济指标</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>材料类别</th><th>全楼总量</th><th>等效楼面面积参考</th><th>单方含量指标</th></tr></thead><tbody>');
      h.push('<tr><td>混凝土用量</td><td>' + fx(m.concVol, 2) + ' m³</td><td>' + fx(g.equivArea, 1) + ' m²</td><td>' + fx(m.concPerM2, 3) + ' m³/m²</td></tr>');
      h.push('<tr><td>钢筋估算总重</td><td>' + fx(m.rebarWt / 1000, 2) + ' t（' + fx(m.rebarWt, 0) + ' kg）</td><td>' + fx(g.equivArea, 1) + ' m²</td><td>' + fx(m.rebarPerM2, 1) + ' kg/m²</td></tr>');
      h.push('<tr><td>型钢估算总重</td><td>' + fx(m.steelWt / 1000, 2) + ' t（' + fx(m.steelWt, 0) + ' kg）</td><td>' + fx(g.equivArea, 1) + ' m²</td><td>' + fx(m.steelPerM2, 1) + ' kg/m²</td></tr>');
      h.push('</tbody></table></div></div>');

      // 第九章：仿 YJK 等宽文本预览
      if (!opts.forPrint) {
        h.push('<details class="cb-details"><summary>第九章、仿 YJK 纯文本报告预览（WMASS / WDISP / WZQ 格式）</summary>');
        h.push('<pre class="or-plain-pre">' + esc(toYjkPlainText(rep)) + '</pre></details>');
      }
    }

    // 底部结论卡片
    h.push('<div class="cb-conclusion ' + (rep.overallOk ? 'ok' : 'fail') + '">');
    h.push('<div class="cb-con-t">' + (rep.overallOk ? '✔ 总体评判结论：全部已校核整体指标（七大比及控制项）与构件设计均满足规范要求。' : '✘ 总体评判结论：共检出 ' + st.fail + ' 项整体指标超限、' + ms.failed + ' 根构件超限，请按清单调整方案后复算。') + '</div>');
    h.push('<div class="cb-sign-row"><span>报表模式：' + (mode === "brief" ? "简洁版（审图核心）" : "详细版（YJK全量）") + '</span><span>校核：' + st.total + ' 项整体指标 / ' + ms.designed + ' 构件</span></div>');
    h.push('</div></div>');
    return h.join("");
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
    var aBtns = root.querySelectorAll("[data-or-act]");
    for (var k = 0; k < aBtns.length; k++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-or-act");
          if (act === "openParams" && typeof cb.onOpenParams === "function") { cb.onOpenParams(); }
          if (act === "copyTxt" && typeof cb.onCopyText === "function") { cb.onCopyText(); }
        });
      })(aBtns[k]);
    }
  }

  /* ==================== 8. YJK 大型「计算参数（总信息）」对话框渲染器 ==================== */

  function renderParamDialog(cfg, activeTabId) {
    var c = defaultConfig(cfg);
    var curTab = activeTabId || PARAM_TABS[0].id;
    var nav = ['<div class="yjk-nav">'];
    PARAM_TABS.forEach(function (t) {
      nav.push('<button type="button" class="yjk-tab' + (t.id === curTab ? ' active' : '') + '" data-yjk-tab="' + t.id + '">' + esc(t.title) + '<span>' + t.fields.length + '</span></button>');
    });
    nav.push('</div>');

    var panes = ['<div class="yjk-panes">'];
    PARAM_TABS.forEach(function (t) {
      panes.push('<div class="yjk-pane' + (t.id === curTab ? ' active' : '') + '" data-yjk-pane="' + t.id + '">');
      panes.push('<div class="yjk-pane-head"><b>' + esc(t.title) + '</b><span>' + esc(t.desc) + '</span></div>');
      panes.push('<div class="yjk-grid">');
      t.fields.forEach(function (f) {
        var val = c[f.key];
        var helpAttr = esc(f.help || "");
        var trigAttr = f.presetTrigger ? (' data-yjk-trig="' + f.presetTrigger + '"') : '';
        if (f.type === "bool") {
          panes.push('<label class="yjk-field yjk-bool" data-yjk-help="' + helpAttr + '" data-yjk-lbl="' + esc(f.label) + '">');
          panes.push('<input type="checkbox" data-yjk-key="' + f.key + '"' + (val ? ' checked' : '') + trigAttr + ' />');
          panes.push('<span class="yjk-flbl">' + esc(f.label) + '</span></label>');
        } else if (f.type === "select") {
          panes.push('<label class="yjk-field" data-yjk-help="' + helpAttr + '" data-yjk-lbl="' + esc(f.label) + '">');
          panes.push('<span class="yjk-flbl">' + esc(f.label) + '</span>');
          panes.push('<select data-yjk-key="' + f.key + '"' + trigAttr + '>');
          (f.options || []).forEach(function (opt) {
            panes.push('<option value="' + esc(opt[0]) + '"' + (String(val) === String(opt[0]) ? ' selected' : '') + '>' + esc(opt[1]) + '</option>');
          });
          panes.push('</select></label>');
        } else {
          panes.push('<label class="yjk-field" data-yjk-help="' + helpAttr + '" data-yjk-lbl="' + esc(f.label) + '">');
          panes.push('<span class="yjk-flbl">' + esc(f.label) + (f.unit ? (' <em>(' + esc(f.unit) + ')</em>') : '') + '</span>');
          panes.push('<input type="number" data-yjk-key="' + f.key + '" value="' + esc(val) + '"' +
            (f.min != null ? (' min="' + f.min + '"') : '') +
            (f.max != null ? (' max="' + f.max + '"') : '') +
            (f.step != null ? (' step="' + f.step + '"') : '') + trigAttr + ' />');
          panes.push('</label>');
        }
      });
      panes.push('</div></div>');
    });
    panes.push('</div>');

    return '<div class="yjk-layout">' + nav.join("") + panes.join("") + '</div>';
  }

  function readParamDialog(root, prevCfg) {
    var c = defaultConfig(prevCfg);
    if (!root) { return c; }
    var els = root.querySelectorAll("[data-yjk-key]");
    for (var i = 0; i < els.length; i++) {
      var el = els[i], k = el.getAttribute("data-yjk-key");
      if (!k || !(k in c)) { continue; }
      if (el.type === "checkbox") { c[k] = !!el.checked; }
      else if (el.type === "number") { var v = parseFloat(el.value); if (isFinite(v)) { c[k] = v; } }
      else { c[k] = String(el.value); }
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
    return sys.short + " · " + sei.label + " · " + (SITE_CLASSES[c.siteClass] || c.siteClass) + c.seismicGroup + "组(Tg=" + fx(c.tg, 2) + "s) · 位移角1/" + Math.round(c.driftLimDen) + " · 阻尼" + fx(c.dampingRatio, 2);
  }

  var api = {
    STRUCT_SYSTEMS: STRUCT_SYSTEMS,
    SAFETY_GRADES: SAFETY_GRADES,
    SEISMIC_INTENSITY: SEISMIC_INTENSITY,
    SITE_CLASSES: SITE_CLASSES,
    TG_TABLE: TG_TABLE,
    PARAM_TABS: PARAM_TABS,
    lookupTg: lookupTg,
    defaultConfig: defaultConfig,
    presetsForSystem: presetsForSystem,
    memberFailBrief: memberFailBrief,
    evaluate: evaluate,
    toYjkPlainText: toYjkPlainText,
    renderHtml: renderHtml,
    bindInteractions: bindInteractions,
    renderParamDialog: renderParamDialog,
    readParamDialog: readParamDialog,
    writeParamDialog: writeParamDialog,
    summaryText: summaryText
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameOverallReport = api;
})(typeof window !== "undefined" ? window : globalThis);
