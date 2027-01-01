/* ============================================================================
 * FrameLab 模型模式 UI 重构模块 (model_ui.js)
 * - 左侧 3 子面板：定义 (材料/截面/面库) · 属性 (上下文驱动) · 编辑 (平移/复制/镜像/拓扑)
 * - 模板向导弹窗 (SAP2000 / PKPM 风格)：门式刚架 · 复杂钢结构(DXF) · 3D框架 · 网架 + 实时预览画布
 * ============================================================================ */
(function (global) {
  "use strict";

  var B = null; // bridge from index.html
  var ui = {
    editOp: "move",      // "move" | "copy" | "mirror"
    ctxFocus: "auto",    // "auto" | "node" | "member" | "area"
    defEditMat: null,    // mat id being edited or "__new__"
    defEditSec: null,    // sec id being edited or "__new__"
    defEditArea: null,   // area sec id being edited or "__new__"
    defFold: { mat: false, sec: false, area: false }, // 各类库折叠状态
    tplType: "portal",   // "portal" | "complex_steel" | "frame3d" | "truss"
    tplReplace: true,
    tplApplyPreset: true,
    tplPresetMap: { portal: "portal", complex_steel: "space_steel", frame3d: "rc_multi", truss: "space_steel" },
    tplPortalSub: "geo", // "geo" | "sec" | "wind" | "snow" | "crane"
    tplFrame3dSub: "rc", // "rc" | "steel"（3D多高层：混凝土 / 钢结构分项）
    tplPortalPreview: "geo", // "geo" | "WxL" | "WxR" | "S1" | "S2" | "S3" | "S4" | "CDL" | "CDR" | "CTL" | "CTR"
    tplComplexSub: "dxf", // "dxf" | "sec" | "stab" | "load"
    tplComplexPreview: "geo", // "geo" | "DL" | "Wx" | "Wy"
    tplYaw: -0.62,
    tplPitch: 0.36,
    tplDrag: null
  };

  var PORTAL_WIND_PRESETS = {
    gb51022_closed:   { name: "GB 51022 封闭式（内区）", wallW: 0.25, roofW: -0.60, roofL: -0.40, wallL: -0.35 },
    gb51022_halfopen: { name: "GB 51022 半封闭式",       wallW: 0.45, roofW: -0.80, roofL: -0.60, wallL: -0.55 },
    gb50009:          { name: "GB 50009 常规体形",       wallW: 0.80, roofW: -0.60, roofL: -0.50, wallL: -0.50 }
  };

  var TPL_PARAMS = {
    portal: {
      // 几何与多跨（PKPM STS 门式刚架）
      spans: "18, 18",        // 各跨跨度序列 (m)，逗号分隔支持单跨/多跨/不等跨
      roofType: "double",     // "double" 多跨双坡带天沟 | "single" 单坡 | "multiDouble" 单一大双坡
      baySpacing: 6,          // 柱距 S (m)
      baysY: 1,               // 纵向开间数 (1=单榀2D, >=2=3D门刚)
      eaveH: 6.5,             // 檐口标高 H (m，相对±0.000)
      baseElev: -0.35,        // 柱脚底板标高 (m，相对±0.000，常规 -0.30~-0.50m)
      slope: 0.05,            // 屋面坡度 i (1:20 = 0.05)
      outerSupport: "pin",    // 边柱脚: "pin" 铰接 | "fixed" 刚接
      innerSupport: "pin",    // 中柱脚: "pin" 铰接 | "fixed" 刚接
      colAlignMode: "outer_flush", // 边柱轴线定位: "outer_flush" 外柱皮(默认) | "bot_center" 柱脚截面中心 | "outer_offset" 距离外柱皮xx
      colOuterOffsetMm: 200,  // "outer_offset" 模式时轴线距外柱皮距离 (mm，常见 100 / 200 / 250)
      innerRocker: false,     // 中柱作为摇摆柱（两端铰接）
      midCol: false,          // 单一大双坡时跨中增设摇摆柱
      hasBracing: true,       // 3D 模式下首尾开间增设柱间交叉支撑
      // 截面与材料（PKPM STS 常规分段：近柱变截面 + 中间等截面 + 跨中/屋脊变或等截面）
      matKey: "Q355",
      colSecStr: "H(350~600)×220×8×12",
      midColSecStr: "H350×200×8×12",
      beamSegMode: 3,                          // 3=变+等+变/等（PKPM常规） | 2=变+等 | 1=整坡单段
      beamSeg1Len: 3.0,                        // 近柱变截面段长 (m)
      beamSeg1SecStr: "H(600~350)×220×8×12",   // 近柱段（大端靠柱，向跨中收缩）
      beamSeg2SecStr: "H350×220×8×12",         // 中间等截面段
      beamSeg3Len: 2.5,                        // 跨中/屋脊段长 (m)
      beamSeg3SecStr: "H(350~450)×220×8×12",   // 跨中/屋脊段（可填等截面如 H350×220×8×12）
      beamSecStr: "H(600~350)×220×8×12",       // 单段模式整坡截面
      tieSecStr: "Ø140×5",
      haunchApprox: false,                     // 旧版加腋近似（仅兼容历史测试脚本）
      haunchLen: 1.8,
      haunchSecStr: "H(700~500)×220×8×12",
      // 计算长度与面外支撑（默认 GB 51022 附录 A.0.8 整体侧向刚度法）
      inPlaneMethod: "gb51022_a08", // "gb51022_a08" | "gb51022_a" | "buckling" | "second_order_elastic" | "direct_elastic"
      l1Top: 1.5,             // 上翼缘檩条/墙梁侧向支撑间距 (m)
      l1Bot: 3.0,             // 下翼缘隅撑侧向支撑间距 (m)
      // 恒活与风荷载（GB 51022-2015）
      applyLoads: true,
      autoSelfWeight: true,
      roofD: 0.30,            // 屋面附加恒载 (kN/m²)
      roofL: 0.50,            // 屋面活载 (kN/m²)
      applyWind: true,
      w0: 0.45,               // 基本风压 w0 (kN/m²)
      windRoughness: "B",     // 地面粗糙度 A/B/C/D
      windBeta: 1.0,          // 风荷载调整系数 β
      windPreset: "gb51022_closed",
      muWallW: 0.25,          // 迎风墙体型系数
      muRoofW: -0.60,         // 迎风屋面体型系数（负=吸）
      muRoofL: -0.40,         // 背风/内区屋面体型系数（负=吸）
      muWallL: -0.35,         // 背风墙体型系数（负=吸）
      windBothDir: true,      // 同时生成左风 WxL 与右风 WxR
      // 雪荷载多种工况（GB 50009 表 7.2.1）
      applySnow: true,
      s0: 0.40,               // 基本雪压 s0 (kN/m²)
      snowMode: "0.5_1.0",    // "0.5_1.0" | "0_1.0"
      snowUni: true,          // S1 均匀全跨积雪
      snowLeft: true,         // S2 左不均匀积雪
      snowRight: true,        // S3 右不均匀积雪
      snowValley: true,       // S4 多跨谷线/天沟梯形堆积积雪
      // 吊车参数（PKPM STS 门式刚架吊车模块 · GB 51022 / GB 50009 §6）
      hasCrane: false,              // 是否带吊车
      craneSpans: "all",            // "all" 或 1 基跨号序列如 "1" / "1, 2"
      craneColMode: "corbel",       // "corbel" 牛腿柱（等/变截面） | "stepped" 阶形柱（自动衔接 A.0.5）
      steppedColFlushOuter: false,  // 阶形柱边柱上柱与下柱外边柱皮平齐（开启吊车时默认勾选，PKPM 显式偏移 + 刚臂）
      upperColSecStr: "H350×200×8×12",    // 阶形柱上边柱截面（有吊车可编辑）
      upperMidColSecStr: "H350×200×8×12", // 阶形柱上中柱截面（有吊车可编辑）
      craneVendor: "beiqi",         // 吊车库厂商筛选："all" | "beiqi" | "dqdz"
      craneSeries: "LD",            // 吊车库系列筛选："all" | "LD" | "LX" | "LH" | "QD" | "QD6" | "QDY"
      craneDutyFilter: "all",       // 吊车库工作制筛选："all" | "A1_A3" | "A4_A5" | "A6_A7" | "A8"
      craneLibId: "BQ_LD_5_16p5",   // 吊车库型号 ID
      craneDuty: "A1_A3",           // "A1_A3" | "A4_A5" | "A6_A7" | "A8"
      craneCount: 1,                // 每跨吊车台数 1 / 2
      craneQ: 5,                    // 额定起重量 (t)
      craneGtrolley: 0.72,          // 小车/葫芦自重 (t)
      cranePmax: 34.5,              // 单轮最大轮压标准值 (kN)
      cranePmin: 9.8,               // 单轮最小轮压标准值 (kN)
      craneWheelK: 2.45,            // 同车大车轮距 K (m)
      craneWheelD: 1.00,            // 两台紧靠相邻轮距 d = B - K (m)
      craneHcrane: 1.25,            // 轨顶至起重机最高点高度 Hc (m)
      craneEndOverhang: 0.18,       // 轨中至吊车端梁外缘距离 B1 (m，源自吊车样本)
      craneSideClearMin: 0.10,      // 柱边安全净距限值 c_min (m，源自吊车样本，如 0.10/0.13/0.17/0.23)
      craneTopClearMin: 0.15,       // 顶部安全净空限值 (m，源自吊车样本)
      craneWheelCount: 4,           // 车轮总数 (4 或 8)
      craneIsSuspended: false,      // 是否悬挂式（LX 系列）
      craneIsHardHook: false,       // 是否硬钩吊车
      craneAlphaH: 0.10,            // 横向水平制动力系数（软钩 0.10，硬钩 0.20）
      cranePhiDyn: 1.05,            // 动力系数（轻中 1.05，重级 1.10）
      cranePhiInFrame: false,       // 门刚主框架是否乘动力系数（GB 50009 §6.1.1 排架一般不乘）
      craneMultiFactor: 0.90,       // 多台吊车组合折减系数（GB 50009 表6.2.2：2台轻中0.90/重0.95）
      craneRailTopH: 4.8,           // 轨道顶标高 (m)
      craneBeamH: 0.60,             // 吊车梁高度 (m)
      craneRailH: 0.134,            // 钢轨及垫层高度 (m)
      craneEcc: 0.75,               // 轨道中心线相对柱轴线距离 λ/e (m，标准模数 (L-Lk)/2=0.75m；≥75t常取1.00m)
      craneBeamG: 1.40,             // 吊车梁及轨道附件自重 (kN/m，计入 D)
      craneBrakeOn: true            // 自动生成横向刹车工况 CTL / CTR
    },
    complex_steel: {
      // 1. DXF 源文件与解析参数（默认内置二阶树形分叉结构 3D DXF，可随时读取本地任意 .dxf）
      dxfSource: "builtin_tree", // "builtin_tree" | "uploaded"
      dxfFileName: "二阶树形分叉钢结构(默认).dxf",
      dxfCustomText: "",
      dxfUnitMode: "auto",       // "auto" | "mm" | "m"
      dxfTolMm: 20,              // 节点合并容差 (mm)
      dxfNormalizeZ: true,       // 底部标高自动归零至 Z=0
      dxfCenterXY: true,         // X/Y 中心归零
      supportMode: "fixed",      // "fixed" 底部固结 | "pin" 底部铰支
      supportZTol: 0.08,         // 底部支座节点识别标高容差 (m)
      jointMode: "rigid",        // "rigid" 全刚接(焊接空间树默认，无铰接机构) | "hybrid" 树枝刚接+系杆单端铰接
      // 默认二阶树形分叉结构参数（修改时实时重生成标准 ASCII DXF 并经 FrameDXF.parseDXF 解析）
      trunkH: 4.2,               // 主干柱高 H1 (m)
      branch1H: 3.2,             // 一级分叉高 H2 (m)
      branch2H: 2.6,             // 二级分叉高 H3 (m)
      branch1R: 2.8,             // 一级分叉水平半径 R1 (m)
      branch2R: 5.6,             // 二级分叉水平半径 R2 (m)
      nBranch1: 4,               // 一级分叉枝数（每枝再分2枝，共 2*nBranch1=8 根二级枝）
      treeUnits: 1,              // 1=单树单元 | 2=双树连体
      includeCanopy: true,       // 生成屋面环梁与中心联系系杆
      includeMidRing: false,     // 可选一级分叉腰环拉杆
      // 2. 材料与按 DXF 图层映射截面
      matKey: "Q355",
      codeSteel: "GB50017-2017",
      defaultSecStr: "Ø273×10",
      layerSections: {
        TRUNK: "Ø550×18",
        BRANCH_1: "Ø377×14",
        BRANCH_2: "Ø273×10",
        ROOF_RING: "H350×200×8×12",
        ROOF_TIE: "Ø245×10"
      },
      layerPinned: {
        TRUNK: false,
        BRANCH_1: false,
        BRANCH_2: false,
        ROOF_RING: false,
        ROOF_TIE: false
      },
      // 3. 钢结构稳定计算方法（严格对标《钢结构稳定设计汇总.md》三种核心路径）
      stabilityMethod: "buckling",     // "buckling" | "second_order_elastic" | "direct_elastic"
      // 3A. 特征值屈曲法参数 (buckling)
      buckleNumModes: 6,               // 屈曲提取阶数
      buckleRefMode: "single",         // "single" 自动重力ULS组合 | "all_uls" 全ULS组合扫描
      buckleLocalThresh: 0.65,         // 局部细杆伪模态单杆能量占比阈值
      buckleOutPlane3D: true,          // 3D 双向屈曲反算 μx / μy (outPlaneMethod="buckling_3d")
      // 3B. 二阶弹性法 & 直接分析法共用整体初始缺陷与迭代参数 (GB 50017 §5.2 / §5.4 / §5.5)
      imperfectionMode: "buckling_mode", // "buckling_mode" 一致缺陷模态法 | "notional" 等效假想水平力
      imperfectionBase: "H_250",       // "H_250" 树状柱/塔类 §5.2.1 | "L_300" 网壳/大跨拱 JGJ 7 | "custom"
      imperfectionDenom: 250,          // 自定义分母
      imperfectionBidirectional: true, // ±Δ 正负双向包络
      pDeltaMaxIter: 15,               // P-Δ 最大迭代次数
      pDeltaTol: 1e-4,                 // 收敛容差
      // 3C. 二阶直接分析法 (DAM-E) 规范口径（两套口径严禁混用）
      damProtocol: "gb50017_table522", // "gb50017_table522" GB 50017 §5.5 表5.2.2(EI×1.0) | "aisc_080_l1000" AISC(0.80 EI/EA + l/1000)
      damUseTauB: false,               // AISC 口径高轴压 τ_b 二次刚度折减
      // 4. 荷载与自动风荷载 (GB 50009-2012)
      applyLoads: true,
      autoSelfWeight: true,
      roofD: 0.60,                     // 屋面恒载 (kN/m²，按树冠投影面积导荷至顶层节点)
      roofL: 0.50,                     // 屋面活载 (kN/m²)
      applyAutoWind: true,             // 启用自动风荷载 (Wx / Wy)
      w0: 0.45,                        // 基本风压 w0 (kN/m²)
      windRoughness: "B",              // 地面粗糙度 A/B/C/D
      windMuS: 1.30,                   // 体型系数 μs
      windBetaZ: 1.20                  // 风振系数 βz
    },
    frame3d: {
      xSpacings: "6, 6, 6",
      ySpacings: "6, 4.5, 6",
      stories: 4,
      firstH: 4.2,
      storyH: 3.6,
      slabAssumption: "rigid",
      colSecStr: "0.5x0.5",
      beamSecStr: "0.3x0.6",
      slabD: -2.0,
      slabL: -2.0,
      autoSlabSelfWeight: true,
      slabLoadMode: "twoWay",
      matKey: "C30",
      support: "fixed",
      slabT: 0.12,
      // 钢结构多高层专属参数（GB 50017 / GB 50011 / JGJ 99，梁柱采用栓焊刚接）
      steelStructSys: "steel_frame",
      steelMatKey: "Q355",
      steelColSecStr: "□400×400×16",
      steelBeamSecStr: "H500×200×10×16",
      steelBeamYSecStr: "",
      subBeamCount: 1,
      subBeamDir: "X",
      subBeamSecStr: "H300×150×6.5×9",
      bracePattern: "X",
      braceLayout: "corners",
      braceSecStr: "H250×250×9×14",
      slabSystem: "composite_deck",
      steelSupport: "fixed",
      compositeBeam: false,
      beamSlabRestraint: true,
      steelInPlaneMethod: "gb50017_e",      // "gb50017_e" | "second_order_elastic" | "direct_elastic" | "buckling"
      steelImperfectionMode: "notional"     // "notional" 等效假想水平力 | "buckling_mode" 一致缺陷模态
    },
    truss: {
      pattern: "square", // "square" 正放四角锥 | "diag" 斜放四角锥
      nx: 6, ny: 4,
      gridSize: 3.0,     // 网格尺寸 (m)
      depth: 2.0,        // 网架高度 (m)
      support: "perimBot", // "perimBot" 周边下弦 | "cornerBot" 四角下弦 | "perimTop" 周边上弦
      pipeD: 0.14
    }
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function numVal(v, def) {
    var n = parseFloat(v);
    return isFinite(n) ? n : def;
  }
  function round3(v) { return Math.round((+v || 0) * 1000) / 1000; }

  /* ==================== 工程库初始化与读写 ==================== */
  function ensureLibraries() {
    if (!B) { return; }
    var D = B.D;
    if (!Array.isArray(D.matLib) || !D.matLib.length) {
      D.matLib = [
        { id: "C30",   name: "C30",   E: 3.00e7, nu: 0.20, isConc: true,  rebar: "HRB400" },
        { id: "C35",   name: "C35",   E: 3.15e7, nu: 0.20, isConc: true,  rebar: "HRB400" },
        { id: "C40",   name: "C40",   E: 3.25e7, nu: 0.20, isConc: true,  rebar: "HRB400" },
        { id: "Q235",  name: "Q235",  E: 2.06e8, nu: 0.30, isConc: false, rebar: "" },
        { id: "Q345",  name: "Q345",  E: 2.06e8, nu: 0.30, isConc: false, rebar: "" },
        { id: "Q355",  name: "Q355",  E: 2.06e8, nu: 0.30, isConc: false, rebar: "" },
        { id: "AL6061",name: "AL6061",E: 6.90e7, nu: 0.33, isConc: false, rebar: "" }
      ];
    }
    if (!Array.isArray(D.secLib) || !D.secLib.length) {
      D.secLib = [
        { id: "C400x400", name: "C400×400", type: "rect", b: 0.4, h: 0.4 },
        { id: "B300x600", name: "B300×600", type: "rect", b: 0.3, h: 0.6 },
        { id: "B300x500", name: "B300×500", type: "rect", b: 0.3, h: 0.5 },
        { id: "H400x200", name: "H400×200×8×12", type: "I", h: 0.4, b: 0.2, tw: 0.008, tf: 0.012 },
        { id: "BOX300x10", name: "□300×300×10", type: "box", h: 0.3, b: 0.3, tw: 0.010, tf: 0.010 },
        { id: "BOX400x250x10", name: "□400×250×10", type: "box", h: 0.4, b: 0.25, tw: 0.010, tf: 0.010 },
        { id: "PIPE299x10", name: "Ø299×10", type: "pipe", d: 0.299, t: 0.010 },
        { id: "D300",     name: "Ø300(实心)", type: "circle", d: 0.3 }
      ];
    }
    if (!Array.isArray(D.areaLib) || !D.areaLib.length) {
      D.areaLib = [
        { id: "S120", name: "S120 (壳120mm)", kind: "shell-thick", t: 0.12 },
        { id: "W200", name: "W200 (墙200mm)", kind: "shell-thick", t: 0.20 },
        { id: "P200", name: "P200 (平面200mm)", kind: "stress", t: 0.20 }
      ];
    }
    if (!D.createDefaults) {
      D.createDefaults = {
        nodeBc: { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false },
        memSecId: D.secLib[1] ? D.secLib[1].id : D.secLib[0].id,
        memMatId: D.matLib[0].id,
        memRelStart: false,
        memRelEnd: false,
        memEcc: { ax: 0, ay: 0, az: 0 },
        memDivN: 0,
        areaSecId: D.areaLib[0].id,
        areaMatId: D.matLib[0].id,
        slabT: 0.12,
        slabLoadMode: "twoWay",
        slabD: -2.0,
        slabL: -2.0,
        areaHmax: 0
      };
    }
    // 同步自定义材料到 index.html MATERIALS 字典，便于求解/设计读取
    if (B.MATERIALS) {
      D.matLib.forEach(function (m) {
        B.MATERIALS[m.id] = { label: m.name, short: m.name, E: m.E, nu: m.nu };
      });
    }
  }

  function findMat(id) {
    ensureLibraries();
    return B.D.matLib.find(function (x) { return x.id === id; }) || null;
  }
  function findSec(id) {
    ensureLibraries();
    return B.D.secLib.find(function (x) { return x.id === id; }) || null;
  }
  function findAreaSec(id) {
    ensureLibraries();
    return B.D.areaLib.find(function (x) { return x.id === id; }) || null;
  }

  function isTaperedSecUI(s) {
    if (!s || (s.type !== "I" && s.type !== "rect" && s.type !== "box")) { return false; }
    var h0 = Number(s.h), h1 = Number(s.hEnd);
    return isFinite(h0) && isFinite(h1) && h1 > 1e-6 && Math.abs(h1 - h0) > 1e-4;
  }

  function secDesc(s) {
    if (!s) { return "—"; }
    var tap = isTaperedSecUI(s);
    if (s.type === "rect") {
      var hStrR = tap ? ("(" + Math.round(s.h * 1000) + "~" + Math.round(s.hEnd * 1000) + ")") : Math.round(s.h * 1000);
      return Math.round(s.b * 1000) + "×" + hStrR + "mm";
    }
    if (s.type === "circle") { return "Ø" + Math.round(s.d * 1000) + "mm"; }
    if (s.type === "box") {
      var twB = Math.round((s.tw || s.t || 0.01) * 1000), tfB = Math.round((s.tf || s.t || s.tw || 0.01) * 1000);
      var hStrB = tap ? ("(" + Math.round(s.h * 1000) + "~" + Math.round(s.hEnd * 1000) + ")") : Math.round(s.h * 1000);
      return "□" + hStrB + "×" + Math.round(s.b * 1000) + "×" + (twB === tfB ? twB : (twB + "×" + tfB));
    }
    if (s.type === "pipe") {
      return "Ø" + Math.round(s.d * 1000) + "×" + Math.round((s.t || 0.008) * 1000);
    }
    var hStrI = tap ? ("(" + Math.round(s.h * 1000) + "~" + Math.round(s.hEnd * 1000) + ")") : Math.round(s.h * 1000);
    return "H" + hStrI + "×" + Math.round(s.b * 1000) + "×" + Math.round(s.tw * 1000) + "×" + Math.round(s.tf * 1000);
  }

  function matchSecIdForObj(secObj) {
    if (!secObj) { return ""; }
    if (secObj.libId && findSec(secObj.libId)) { return secObj.libId; }
    ensureLibraries();
    var eps = 1e-4;
    var heO = isTaperedSecUI(secObj) ? Number(secObj.hEnd) : 0;
    for (var i = 0; i < B.D.secLib.length; i++) {
      var s = B.D.secLib[i];
      if (s.type !== secObj.type) { continue; }
      var heS = isTaperedSecUI(s) ? Number(s.hEnd) : 0;
      if (Math.abs(heS - heO) >= eps) { continue; }
      if (s.type === "rect" && Math.abs(s.b - secObj.b) < eps && Math.abs(s.h - secObj.h) < eps) { return s.id; }
      if (s.type === "circle" && Math.abs(s.d - secObj.d) < eps) { return s.id; }
      if (s.type === "I" && Math.abs(s.h - secObj.h) < eps && Math.abs(s.b - secObj.b) < eps &&
          Math.abs(s.tw - secObj.tw) < eps && Math.abs(s.tf - secObj.tf) < eps) { return s.id; }
      if (s.type === "box" && Math.abs(s.h - secObj.h) < eps && Math.abs(s.b - secObj.b) < eps &&
          Math.abs((s.tw || s.t || 0) - (secObj.tw || secObj.t || 0)) < eps &&
          Math.abs((s.tf || s.t || s.tw || 0) - (secObj.tf || secObj.t || secObj.tw || 0)) < eps) { return s.id; }
      if (s.type === "pipe" && Math.abs(s.d - secObj.d) < eps && Math.abs((s.t || 0) - (secObj.t || 0)) < eps) { return s.id; }
    }
    return "";
  }

  function matchMatIdForObj(matObj) {
    if (!matObj) { return ""; }
    ensureLibraries();
    if (matObj.libId && findMat(matObj.libId)) { return matObj.libId; }
    if (matObj.label && findMat(matObj.label)) { return matObj.label; }
    for (var i = 0; i < B.D.matLib.length; i++) {
      var m = B.D.matLib[i];
      if (m.name === matObj.label || (Math.abs(m.E - matObj.E) / Math.max(1, m.E) < 1e-3 && Math.abs(m.nu - matObj.nu) < 1e-3)) {
        return m.id;
      }
    }
    return "";
  }

  function matchAreaSecIdForObj(aSec) {
    if (!aSec) { return ""; }
    ensureLibraries();
    if (aSec.libId && findAreaSec(aSec.libId)) { return aSec.libId; }
    for (var i = 0; i < B.D.areaLib.length; i++) {
      var s = B.D.areaLib[i];
      if (s.kind === aSec.kind && Math.abs(s.t - aSec.t) < 1e-4) { return s.id; }
    }
    return "";
  }

  function makeMemSecPayload(s) {
    var out;
    if (s.type === "rect") { out = { type: "rect", b: s.b, h: s.h, libId: s.id }; }
    else if (s.type === "circle") { return { type: "circle", d: s.d, libId: s.id }; }
    else if (s.type === "box") { out = { type: "box", h: s.h, b: s.b, tw: s.tw || s.t || 0.01, tf: s.tf || s.t || s.tw || 0.01, libId: s.id }; }
    else if (s.type === "pipe") { return { type: "pipe", d: s.d, t: s.t || 0.008, libId: s.id }; }
    else { out = { type: "I", h: s.h, b: s.b, tw: s.tw, tf: s.tf, libId: s.id }; }
    if (isTaperedSecUI(s)) { out.hEnd = Number(s.hEnd); }
    return out;
  }

  function makeMatPayload(m) {
    var out = { label: m.name, E: m.E, nu: m.nu, libId: m.id, isConc: !!m.isConc };
    if (Number(m.fc) > 0) { out.fc = Number(m.fc); }
    if (Number(m.ft) > 0) { out.ft = Number(m.ft); }
    if (Number(m.ftk) > 0) { out.ftk = Number(m.ftk); }
    if (Number(m.f) > 0) { out.f = Number(m.f); }
    return out;
  }

  function matDesignPreview(m) {
    var fd = global.FrameDesign;
    if (!fd) { return ""; }
    if (m.isConc) {
      var cc = fd.concOf(m.name, m);
      var custTag = (Number(m.fc) > 0 || Number(m.ft) > 0) ? "自定义" : "GB 50010 自动";
      return custTag + "：fc=" + cc.fc + " · ft=" + cc.ft + " · ftk=" + cc.ftk + " MPa";
    }
    if (fd.steelF && (/(?:^|[^A-Z0-9])Q\d{3}|钢|STEEL/i.test(m.name) || Number(m.f) > 0)) {
      var fVal = fd.steelF(m.name, "GB50017-2017", m);
      var sTag = (Number(m.f) > 0) ? "自定义" : "GB 50017 自动";
      return sTag + "：强度设计值 f=" + fVal + " MPa";
    }
    return "非标准结构材料（仅弹性分析）";
  }

  function ensureSecInLib(spec) {
    ensureLibraries();
    var existing = matchSecIdForObj(spec);
    if (existing) { return existing; }
    var id = spec.id || ("S_" + (B.D.secLib.length + 1) + "_" + Math.floor(Math.random() * 900 + 100));
    var item = Object.assign({ id: id, name: spec.name || secDesc(spec) }, spec);
    item.id = id;
    B.D.secLib.push(item);
    return id;
  }

  function ensureMatInLib(spec) {
    ensureLibraries();
    var ex = findMat(spec.id) || B.D.matLib.find(function (m) { return m.name === spec.name; });
    if (ex) { return ex.id; }
    var id = spec.id || ("M_" + (B.D.matLib.length + 1));
    var item = Object.assign({ id: id }, spec);
    B.D.matLib.push(item);
    if (B.MATERIALS) { B.MATERIALS[item.id] = { label: item.name, short: item.name, E: item.E, nu: item.nu }; }
    return item.id;
  }

  /* ==================== 创建默认值挂钩 ==================== */
  function getDefaultNodeBc() {
    ensureLibraries();
    var bc = B.D.createDefaults.nodeBc || {};
    var any = bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz;
    return any ? Object.assign({}, bc) : null;
  }

  function applyCreateDefaultsForMember(m) {
    if (!B || !m || B.D.modelMode === "yjk") { return false; }
    ensureLibraries();
    var cd = B.D.createDefaults;
    var sec = (cd.memSecId === "__custom__" && cd.memSecCustom) ? cd.memSecCustom : (findSec(cd.memSecId) || B.D.secLib[0]);
    var mat = findMat(cd.memMatId) || B.D.matLib[0];
    var maps = B.getMaps();
    if (sec) { maps.memSec[m.id] = makeMemSecPayload(sec); }
    if (mat) {
      maps.memMat[m.id] = makeMatPayload(mat);
      if (mat.isConc) {
        var rb = B.REBARS[mat.rebar || "HRB400"] || { fyk: 400, fy: 360 };
        maps.memRebar[m.id] = { grade: mat.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
      }
    }
    if (cd.memRelStart || cd.memRelEnd) {
      maps.memReleases[m.id] = { startM: !!cd.memRelStart, endM: !!cd.memRelEnd };
    }
    var ec = cd.memEcc || {};
    if (ec.ax || ec.ay || ec.az) {
      maps.memEcc[m.id] = { dxA: +ec.ax || 0, dyA: +ec.ay || 0, dzA: +ec.az || 0, dxB: +ec.ax || 0, dyB: +ec.ay || 0, dzB: +ec.az || 0 };
    }
    if (cd.memDivN && cd.memDivN > 0) {
      maps.memDiv[m.id] = { n: cd.memDivN, lmax: 0 };
    }
    return true;
  }

  function applyCreateDefaultsForArea(a) {
    if (!B || !a || B.D.modelMode === "yjk") { return false; }
    ensureLibraries();
    var cd = B.D.createDefaults;
    var asec = findAreaSec(cd.areaSecId) || B.D.areaLib[0];
    var mat = findMat(cd.areaMatId) || B.D.matLib[0];
    var maps = B.getMaps();
    if (a.etype === "slab") {
      a.loadMode = a.loadMode || cd.slabLoadMode || "twoWay";
      var tSl = Math.max(0.05, numVal(cd.slabT, 0.12));
      maps.areaSec[a.id] = { t: tSl, kind: "slab-transfer" };
      if (B.applyFreeSlabDefaultLoads) {
        B.applyFreeSlabDefaultLoads(a.id, numVal(cd.slabD, -2.0), numVal(cd.slabL, -2.0));
      }
    } else if (asec) {
      var kind = a.etype === "shell" ? (asec.kind.indexOf("shell") === 0 ? asec.kind : "shell-thick") : (asec.kind.indexOf("shell") === 0 ? "stress" : asec.kind);
      maps.areaSec[a.id] = { t: asec.t, kind: kind, libId: asec.id };
    }
    if (mat) {
      maps.areaMat[a.id] = makeMatPayload(mat);
      if (mat.isConc) {
        var rb = B.REBARS[mat.rebar || "HRB400"] || { fyk: 400, fy: 360 };
        maps.areaRebar[a.id] = { grade: mat.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
      }
    }
    if (a.etype !== "slab" && cd.areaHmax && cd.areaHmax > 0) {
      maps.areaDiv[a.id] = { nx: 0, ny: 0, hmax: cd.areaHmax, tri: "n2" };
    }
    return true;
  }

  /* ==================== 1. 「定义」子面板 ==================== */
  var _defineTargetHost = null;
  var _defineOnChange = null;

  function renderDefineInto(hostEl, onChange) {
    _defineTargetHost = hostEl || $("host-model-define");
    _defineOnChange = typeof onChange === "function" ? onChange : null;
    renderDefineTab(_defineTargetHost);
  }

  function libSecHeadHTML(key, title, count, addId) {
    var open = !ui.defFold[key];
    return '<div class="sec-head">' +
      '<button type="button" class="mui-lib-toggle' + (open ? ' open' : '') + '" data-fold-key="' + key + '" aria-expanded="' + (open ? 'true' : 'false') + '" title="' + (open ? '折叠' : '展开') + '">' +
        '<span class="caret" aria-hidden="true">▸</span>' +
        '<span class="sec-ttl">' + esc(title) + '</span>' +
        '<span class="mui-lib-count">(' + count + ')</span>' +
      '</button>' +
      '<span class="sec-acts"><button type="button" class="ibtn pri" id="' + addId + '">＋ 新增</button></span>' +
    '</div>';
  }

  var _libModalKeyHandler = null;

  function closeLibModal(skipRender) {
    var old = $("muiLibModal");
    if (old) { old.remove(); }
    if (_libModalKeyHandler) {
      document.removeEventListener("keydown", _libModalKeyHandler, true);
      _libModalKeyHandler = null;
    }
    var hadEdit = !!(ui.defEditMat || ui.defEditSec || ui.defEditArea);
    ui.defEditMat = null;
    ui.defEditSec = null;
    ui.defEditArea = null;
    if (!skipRender && hadEdit) { renderDefineTab(); }
  }

  function openLibModal(kind) {
    if (!B) { return; }
    ensureLibraries();
    var D = B.D;
    var old = $("muiLibModal");
    if (old) { old.remove(); }
    if (_libModalKeyHandler) {
      document.removeEventListener("keydown", _libModalKeyHandler, true);
      _libModalKeyHandler = null;
    }

    var title = "";
    var bodyHTML = "";
    var saveId = "";
    var saveText = "";
    var focusId = "";

    if (kind === "mat") {
      var isNewMat = ui.defEditMat === "__new__";
      var em = isNewMat
        ? { id: "", name: "C35", E: 3.15e7, nu: 0.20, isConc: true, rebar: "HRB400" }
        : (findMat(ui.defEditMat) || D.matLib[0]);
      title = isNewMat ? "新增材料" : ("编辑材料 · " + em.name);
      saveId = "mui-mf-save";
      saveText = "保存材料";
      focusId = "mui-mf-name";
      bodyHTML =
        '<div class="mui-lib-modal-grid">' +
          '<label>名称<input type="text" id="mui-mf-name" placeholder="如 C35 / C50 / Q355" value="' + esc(em.name) + '" /></label>' +
          '<label>类型<select id="mui-mf-conc">' +
            '<option value="1"' + (em.isConc ? " selected" : "") + '>混凝土</option>' +
            '<option value="0"' + (!em.isConc ? " selected" : "") + '>钢材/其他</option>' +
          '</select></label>' +
          '<label>E (kPa)<input type="number" id="mui-mf-E" step="1e6" value="' + em.E + '" /></label>' +
          '<label>泊松比 ν<input type="number" id="mui-mf-nu" step="0.01" value="' + em.nu + '" /></label>' +
        '</div>' +
        '<div id="mui-mf-conc-str" class="mui-lib-modal-grid' + (!em.isConc ? ' hidden' : '') + '">' +
          '<label title="留空即按牌号（C20~C80）自动查 GB 50010 规范表或线性插值；填写则覆盖设计值">fc (MPa, 可选)<input type="number" id="mui-mf-fc" step="0.1" placeholder="自动查表" value="' + (Number(em.fc) > 0 ? em.fc : '') + '" /></label>' +
          '<label title="留空即按牌号自动查 GB 50010 规范表；填写则覆盖设计值">ft (MPa, 可选)<input type="number" id="mui-mf-ft" step="0.01" placeholder="自动查表" value="' + (Number(em.ft) > 0 ? em.ft : '') + '" /></label>' +
        '</div>' +
        '<div id="mui-mf-steel-str" class="mui-lib-modal-grid' + (em.isConc ? ' hidden' : '') + '">' +
          '<label class="span2" title="留空即按牌号（Q235~Q460）自动查 GB 50017 规范表；填写则覆盖设计值">强度 f (MPa, 可选)<input type="number" id="mui-mf-f" step="5" placeholder="自动查表" value="' + (Number(em.f) > 0 ? em.f : '') + '" /></label>' +
        '</div>' +
        '<div id="mui-mf-preview" class="mui-lib-modal-preview">' + esc(matDesignPreview(em)) + '</div>' +
        (!isNewMat ? '<div class="mui-lib-modal-note">保存后将自动同步更新已引用该材料的杆件与面。</div>' : '');
    } else if (kind === "sec") {
      var isNewSec = ui.defEditSec === "__new__";
      var es = isNewSec
        ? { id: "", name: "", type: "rect", b: 0.3, h: 0.5, d: 0.4, tw: 0.010, tf: 0.012, t: 0.010 }
        : Object.assign({ b: 0.3, h: 0.5, d: 0.4, tw: 0.010, tf: 0.012, t: 0.010 }, findSec(ui.defEditSec) || D.secLib[0]);
      title = isNewSec ? "新增杆件截面" : ("编辑截面 · " + es.name);
      saveId = "mui-sf-save";
      saveText = "保存截面";
      focusId = "mui-sf-name";
      bodyHTML =
        '<div class="mui-lib-modal-grid">' +
          '<label>名称<input type="text" id="mui-sf-name" placeholder="留空自动命名" value="' + esc(es.name) + '" /></label>' +
          '<label>形状<select id="mui-sf-type">' +
            '<option value="rect"' + (es.type === "rect" ? " selected" : "") + '>矩形 b×h</option>' +
            '<option value="I"' + (es.type === "I" ? " selected" : "") + '>工字形 H</option>' +
            '<option value="box"' + (es.type === "box" ? " selected" : "") + '>矩形钢管 □</option>' +
            '<option value="pipe"' + (es.type === "pipe" ? " selected" : "") + '>圆钢管 Ø×t</option>' +
            '<option value="circle"' + (es.type === "circle" ? " selected" : "") + '>实心圆 Ø</option>' +
          '</select></label>' +
        '</div>' +
        '<div id="mui-sf-rect" class="mui-lib-modal-grid' + (es.type !== "rect" ? " hidden" : "") + '">' +
          '<label>宽 b (m)<input type="number" id="mui-sf-b" step="0.05" value="' + es.b + '" /></label>' +
          '<label>高 h (m)<input type="number" id="mui-sf-h" step="0.05" value="' + es.h + '" /></label>' +
        '</div>' +
        '<div id="mui-sf-circle" class="mui-lib-modal-grid' + (es.type !== "circle" ? " hidden" : "") + '">' +
          '<label class="span2">直径 d (m)<input type="number" id="mui-sf-d" step="0.05" value="' + es.d + '" /></label>' +
        '</div>' +
        '<div id="mui-sf-I" class="mui-lib-modal-grid' + (es.type !== "I" && es.type !== "box" ? " hidden" : "") + '">' +
          '<label>始端高 h₁ (m)<input type="number" id="mui-sf-Ih" step="0.05" value="' + es.h + '" /></label>' +
          '<label>末端高 h₂ (m，留空等截)<input type="number" id="mui-sf-IhEnd" step="0.05" placeholder="同 h₁" value="' + (isTaperedSecUI(es) ? es.hEnd : '') + '" /></label>' +
          '<label>宽 b (m)<input type="number" id="mui-sf-Ib" step="0.02" value="' + es.b + '" /></label>' +
          '<label>腹板/侧壁 tw (m)<input type="number" id="mui-sf-Itw" step="0.002" value="' + es.tw + '" /></label>' +
          '<label>翼缘/顶底 tf (m)<input type="number" id="mui-sf-Itf" step="0.002" value="' + es.tf + '" /></label>' +
        '</div>' +
        '<div id="mui-sf-pipe" class="mui-lib-modal-grid' + (es.type !== "pipe" ? " hidden" : "") + '">' +
          '<label>外径 D (m)<input type="number" id="mui-sf-pd" step="0.02" value="' + es.d + '" /></label>' +
          '<label>壁厚 t (m)<input type="number" id="mui-sf-pt" step="0.002" value="' + (es.t || 0.010) + '" /></label>' +
        '</div>' +
        (!isNewSec ? '<div class="mui-lib-modal-note">保存后将自动同步更新已引用该截面的所有杆件。</div>' : '');
    } else if (kind === "area") {
      var isNewArea = ui.defEditArea === "__new__";
      var ea = isNewArea
        ? { id: "", name: "", kind: "shell-thick", t: 0.15 }
        : (findAreaSec(ui.defEditArea) || D.areaLib[0]);
      title = isNewArea ? "新增面/壳截面" : ("编辑面/壳截面 · " + ea.name);
      saveId = "mui-af-save";
      saveText = "保存";
      focusId = "mui-af-name";
      bodyHTML =
        '<div class="mui-lib-modal-grid">' +
          '<label>名称<input type="text" id="mui-af-name" placeholder="留空自动命名" value="' + esc(ea.name) + '" /></label>' +
          '<label>厚度 t (m)<input type="number" id="mui-af-t" step="0.02" value="' + ea.t + '" /></label>' +
          '<label class="span2">力学假设<select id="mui-af-kind">' +
            '<option value="shell-thick"' + (ea.kind === "shell-thick" ? " selected" : "") + '>壳 - 厚板 (Mindlin)</option>' +
            '<option value="shell-thin"' + (ea.kind === "shell-thin" ? " selected" : "") + '>壳 - 薄板 (Kirchhoff)</option>' +
            '<option value="stress"' + (ea.kind === "stress" ? " selected" : "") + '>平面应力</option>' +
            '<option value="strain"' + (ea.kind === "strain" ? " selected" : "") + '>平面应变</option>' +
          '</select></label>' +
        '</div>' +
        (!isNewArea ? '<div class="mui-lib-modal-note">保存后将自动同步更新已引用该面/壳截面的构件。</div>' : '');
    } else {
      return;
    }

    var mask = document.createElement("div");
    mask.id = "muiLibModal";
    mask.className = "modal-mask";
    mask.setAttribute("role", "dialog");
    mask.setAttribute("aria-modal", "true");
    mask.setAttribute("aria-label", title);
    mask.innerHTML =
      '<div class="modal-box mui-lib-modal-box">' +
        '<div class="modal-head"><span>' + esc(title) + '</span><button type="button" class="ibtn" data-mclose="1">关闭</button></div>' +
        '<div class="modal-body">' + bodyHTML + '</div>' +
        '<div class="modal-foot">' +
          '<button type="button" class="ibtn ghost" data-mclose="1">取消</button>' +
          '<button type="button" class="ibtn solid" id="' + saveId + '">' + saveText + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);

    mask.addEventListener("click", function (ev) {
      if (ev.target === mask || (ev.target && ev.target.closest && ev.target.closest("[data-mclose]"))) {
        closeLibModal();
      }
    });

    _libModalKeyHandler = function (ev) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeLibModal();
      }
    };
    document.addEventListener("keydown", _libModalKeyHandler, true);

    if (kind === "mat") {
      function refreshMatFormPreview() {
        var prevEl = $("mui-mf-preview");
        if (!prevEl) { return; }
        var isC = $("mui-mf-conc") && $("mui-mf-conc").value === "1";
        if ($("mui-mf-conc-str")) { $("mui-mf-conc-str").classList.toggle("hidden", !isC); }
        if ($("mui-mf-steel-str")) { $("mui-mf-steel-str").classList.toggle("hidden", isC); }
        var fcV = $("mui-mf-fc") ? parseFloat($("mui-mf-fc").value) : NaN;
        var ftV = $("mui-mf-ft") ? parseFloat($("mui-mf-ft").value) : NaN;
        var fV = $("mui-mf-f") ? parseFloat($("mui-mf-f").value) : NaN;
        var ev = $("mui-mf-E") ? parseFloat($("mui-mf-E").value) : NaN;
        var mock = {
          name: ($("mui-mf-name") ? $("mui-mf-name").value : "").trim() || "C30",
          isConc: isC,
          E: isFinite(ev) && ev > 0 ? ev : undefined,
          fc: isFinite(fcV) && fcV > 0 ? fcV : undefined,
          ft: isFinite(ftV) && ftV > 0 ? ftV : undefined,
          f: isFinite(fV) && fV > 0 ? fV : undefined
        };
        prevEl.textContent = matDesignPreview(mock);
      }
      if ($("mui-mf-name")) {
        $("mui-mf-name").oninput = function () {
          var nm = ($("mui-mf-name").value || "").trim().toUpperCase();
          var fd = global.FrameDesign;
          if (ui.defEditMat === "__new__" && fd) {
            if (/^C\d{2}$/.test(nm)) {
              var ccAuto = fd.concOf(nm);
              if ($("mui-mf-conc")) { $("mui-mf-conc").value = "1"; }
              if ($("mui-mf-E")) { $("mui-mf-E").value = ccAuto.Ec * 1000; }
              if ($("mui-mf-nu")) { $("mui-mf-nu").value = 0.20; }
            } else if (/^Q\d{3}$/.test(nm)) {
              if ($("mui-mf-conc")) { $("mui-mf-conc").value = "0"; }
              if ($("mui-mf-E")) { $("mui-mf-E").value = 2.06e8; }
              if ($("mui-mf-nu")) { $("mui-mf-nu").value = 0.30; }
            }
          }
          refreshMatFormPreview();
        };
      }
      ["mui-mf-conc", "mui-mf-fc", "mui-mf-ft", "mui-mf-f", "mui-mf-E"].forEach(function (id) {
        if ($(id)) { $(id).oninput = refreshMatFormPreview; $(id).onchange = refreshMatFormPreview; }
      });
      if ($("mui-mf-save")) {
        $("mui-mf-save").onclick = function () {
          var name = ($("mui-mf-name").value || "").trim() || "MAT";
          var E = Math.max(1, numVal($("mui-mf-E").value, 3e7));
          var nu = Math.max(0, Math.min(0.49, numVal($("mui-mf-nu").value, 0.2)));
          var isConc = $("mui-mf-conc").value === "1";
          var fcRaw = $("mui-mf-fc") ? parseFloat($("mui-mf-fc").value) : NaN;
          var ftRaw = $("mui-mf-ft") ? parseFloat($("mui-mf-ft").value) : NaN;
          var fRaw = $("mui-mf-f") ? parseFloat($("mui-mf-f").value) : NaN;
          var fcVal = (isConc && isFinite(fcRaw) && fcRaw > 0) ? fcRaw : undefined;
          var ftVal = (isConc && isFinite(ftRaw) && ftRaw > 0) ? ftRaw : undefined;
          var fVal = (!isConc && isFinite(fRaw) && fRaw > 0) ? fRaw : undefined;
          if (ui.defEditMat === "__new__") {
            var nid = name.replace(/\s+/g, "_");
            if (findMat(nid)) { nid += "_" + (D.matLib.length + 1); }
            var newMat = { id: nid, name: name, E: E, nu: nu, isConc: isConc, rebar: isConc ? "HRB400" : "" };
            if (fcVal !== undefined) { newMat.fc = fcVal; }
            if (ftVal !== undefined) { newMat.ft = ftVal; }
            if (fVal !== undefined) { newMat.f = fVal; }
            D.matLib.push(newMat);
            ui.defFold.mat = false;
          } else {
            var item = findMat(ui.defEditMat);
            if (item) {
              item.name = name; item.E = E; item.nu = nu; item.isConc = isConc;
              if (fcVal !== undefined) { item.fc = fcVal; } else { delete item.fc; }
              if (ftVal !== undefined) { item.ft = ftVal; } else { delete item.ft; }
              if (fVal !== undefined) { item.f = fVal; } else { delete item.f; }
              // 联动更新已引用该材料的杆件与面
              var maps = B.getMaps();
              Object.keys(maps.memMat).forEach(function (k) {
                if (matchMatIdForObj(maps.memMat[k]) === item.id) {
                  maps.memMat[k] = makeMatPayload(item);
                  delete maps.memStiff[k];
                }
              });
              Object.keys(maps.areaMat).forEach(function (k) {
                if (matchMatIdForObj(maps.areaMat[k]) === item.id) {
                  maps.areaMat[k] = makeMatPayload(item);
                }
              });
              B.rebuild();
            }
          }
          ensureLibraries();
          closeLibModal(true);
          renderAll();
        };
      }
    } else if (kind === "sec") {
      if ($("mui-sf-type")) {
        $("mui-sf-type").onchange = function () {
          var t = $("mui-sf-type").value;
          $("mui-sf-rect").classList.toggle("hidden", t !== "rect");
          $("mui-sf-circle").classList.toggle("hidden", t !== "circle");
          $("mui-sf-I").classList.toggle("hidden", t !== "I" && t !== "box");
          if ($("mui-sf-pipe")) { $("mui-sf-pipe").classList.toggle("hidden", t !== "pipe"); }
        };
      }
      if ($("mui-sf-save")) {
        $("mui-sf-save").onclick = function () {
          var t = $("mui-sf-type").value;
          var spec = { type: t };
          if (t === "rect") {
            spec.b = Math.max(0.01, numVal($("mui-sf-b").value, 0.3));
            spec.h = Math.max(0.01, numVal($("mui-sf-h").value, 0.5));
          } else if (t === "circle") {
            spec.d = Math.max(0.01, numVal($("mui-sf-d").value, 0.4));
          } else if (t === "pipe") {
            spec.d = Math.max(0.02, numVal($("mui-sf-pd").value, 0.299));
            spec.t = Math.max(0.002, Math.min(spec.d * 0.45, numVal($("mui-sf-pt").value, 0.010)));
          } else {
            spec.h = Math.max(0.02, numVal($("mui-sf-Ih").value, t === "box" ? 0.3 : 0.4));
            spec.b = Math.max(0.02, numVal($("mui-sf-Ib").value, t === "box" ? 0.3 : 0.2));
            spec.tw = Math.max(0.002, numVal($("mui-sf-Itw").value, 0.010));
            spec.tf = Math.max(0.002, numVal($("mui-sf-Itf").value, t === "box" ? spec.tw : 0.012));
            var heRaw = $("mui-sf-IhEnd") ? parseFloat($("mui-sf-IhEnd").value) : NaN;
            if (isFinite(heRaw) && heRaw > 0.02 && Math.abs(heRaw - spec.h) > 1e-4) {
              spec.hEnd = heRaw;
            }
          }
          var name = ($("mui-sf-name").value || "").trim() || secDesc(spec);
          if (ui.defEditSec === "__new__") {
            var sid = "SEC_" + (D.secLib.length + 1) + "_" + Math.floor(Math.random() * 900 + 100);
            D.secLib.push(Object.assign({ id: sid, name: name }, spec));
            ui.defFold.sec = false;
          } else {
            var item = findSec(ui.defEditSec);
            if (item) {
              item.name = name; item.type = spec.type;
              item.b = spec.b; item.h = spec.h; item.d = spec.d; item.tw = spec.tw; item.tf = spec.tf; item.t = spec.t;
              if (spec.hEnd > 0) { item.hEnd = spec.hEnd; } else { delete item.hEnd; }
              // 联动更新已引用该截面的所有杆件
              var maps = B.getMaps();
              Object.keys(maps.memSec).forEach(function (k) {
                if (maps.memSec[k] && maps.memSec[k].libId === item.id) {
                  maps.memSec[k] = makeMemSecPayload(item);
                  delete maps.memStiff[k];
                }
              });
              B.rebuild();
            }
          }
          closeLibModal(true);
          renderAll();
        };
      }
    } else if (kind === "area") {
      if ($("mui-af-save")) {
        $("mui-af-save").onclick = function () {
          var t = Math.max(0.01, numVal($("mui-af-t").value, 0.15));
          var kindVal = $("mui-af-kind").value || "shell-thick";
          var prefix = kindVal.indexOf("shell") === 0 ? "S" : "P";
          var name = ($("mui-af-name").value || "").trim() || (prefix + Math.round(t * 1000));
          if (ui.defEditArea === "__new__") {
            var aid = "ASEC_" + (D.areaLib.length + 1) + "_" + Math.floor(Math.random() * 900 + 100);
            D.areaLib.push({ id: aid, name: name, kind: kindVal, t: t });
            ui.defFold.area = false;
          } else {
            var item = findAreaSec(ui.defEditArea);
            if (item) {
              item.name = name; item.kind = kindVal; item.t = t;
              var maps = B.getMaps();
              Object.keys(maps.areaSec).forEach(function (k) {
                if (maps.areaSec[k] && maps.areaSec[k].libId === item.id) {
                  maps.areaSec[k] = { t: item.t, kind: item.kind, libId: item.id };
                }
              });
              B.rebuild();
            }
          }
          closeLibModal(true);
          renderAll();
        };
      }
    }

    var focusEl = focusId ? $(focusId) : null;
    if (focusEl && typeof focusEl.focus === "function") {
      try { focusEl.focus(); focusEl.select && focusEl.select(); } catch (e) {}
    }
  }

  function renderDefineTab(targetEl) {
    var host = targetEl || (_defineTargetHost && _defineTargetHost.isConnected ? _defineTargetHost : null) || $("host-model-define");
    if (!host || !B) { return; }
    var otherId = host.id === "yjkDefineHost" ? "host-model-define" : "yjkDefineHost";
    var otherEl = $(otherId);
    if (otherEl && otherEl !== host && otherEl.innerHTML) { otherEl.innerHTML = ""; }
    ensureLibraries();
    var D = B.D;
    var h = [];

    // ---- 1. 材料库 ----
    h.push('<div class="prop-sec' + (ui.defFold.mat ? ' collapsed' : '') + '">');
    h.push(libSecHeadHTML("mat", "材料库", D.matLib.length, "mui-add-mat"));
    h.push('<div class="sec-body' + (ui.defFold.mat ? ' hidden' : '') + '">');
    h.push('<div class="mui-lib-list">');
    D.matLib.forEach(function (m) {
      var act = ui.defEditMat === m.id ? " active" : "";
      var fd = global.FrameDesign;
      var strengthTag = "";
      if (fd && m.isConc) {
        var ccM = fd.concOf(m.name, m);
        strengthTag = " · fc=" + ccM.fc;
      } else if (fd && fd.steelF && (/(?:^|[^A-Z0-9])Q\d{3}|钢|STEEL/i.test(m.name) || Number(m.f) > 0)) {
        strengthTag = " · f=" + fd.steelF(m.name, "GB50017-2017", m);
      }
      h.push('<div class="mui-lib-row' + act + '" data-mat-id="' + esc(m.id) + '">' +
        '<span class="mui-lib-name">' + esc(m.name) + '</span>' +
        '<span class="mui-lib-meta">E=' + (m.E / 1e6).toFixed(1) + 'G · ν=' + m.nu + strengthTag + '</span>' +
        '<span class="mui-lib-acts">' +
          '<button type="button" class="mui-icbtn mui-mat-edit" data-id="' + esc(m.id) + '" title="编辑材料">✎</button>' +
          (D.matLib.length > 1 ? '<button type="button" class="mui-icbtn del mui-mat-del" data-id="' + esc(m.id) + '" title="删除">×</button>' : '') +
        '</span></div>');
    });
    h.push('</div></div></div>');

    // ---- 2. 杆件截面库 ----
    h.push('<div class="prop-sec' + (ui.defFold.sec ? ' collapsed' : '') + '">');
    h.push(libSecHeadHTML("sec", "杆件截面库", D.secLib.length, "mui-add-sec"));
    h.push('<div class="sec-body' + (ui.defFold.sec ? ' hidden' : '') + '">');
    h.push('<div class="mui-lib-list">');
    D.secLib.forEach(function (s) {
      var act = ui.defEditSec === s.id ? " active" : "";
      h.push('<div class="mui-lib-row' + act + '" data-sec-id="' + esc(s.id) + '">' +
        '<span class="mui-lib-name">' + esc(s.name) + '</span>' +
        '<span class="mui-lib-meta">' + esc(secDesc(s)) + '</span>' +
        '<span class="mui-lib-acts">' +
          '<button type="button" class="mui-icbtn mui-sec-edit" data-id="' + esc(s.id) + '" title="编辑截面（联动更新关联杆件）">✎</button>' +
          (D.secLib.length > 1 ? '<button type="button" class="mui-icbtn del mui-sec-del" data-id="' + esc(s.id) + '" title="删除">×</button>' : '') +
        '</span></div>');
    });
    h.push('</div></div></div>');

    // ---- 3. 面/壳截面库 ----
    h.push('<div class="prop-sec' + (ui.defFold.area ? ' collapsed' : '') + '">');
    h.push(libSecHeadHTML("area", "面 / 壳截面库", D.areaLib.length, "mui-add-area"));
    h.push('<div class="sec-body' + (ui.defFold.area ? ' hidden' : '') + '">');
    h.push('<div class="mui-lib-list">');
    D.areaLib.forEach(function (a) {
      var act = ui.defEditArea === a.id ? " active" : "";
      var kTxt = { stress: "平面应力", strain: "平面应变", "shell-thin": "薄壳", "shell-thick": "厚壳" }[a.kind] || a.kind;
      h.push('<div class="mui-lib-row' + act + '" data-asec-id="' + esc(a.id) + '">' +
        '<span class="mui-lib-name">' + esc(a.name) + '</span>' +
        '<span class="mui-lib-meta">' + kTxt + ' · ' + Math.round(a.t * 1000) + 'mm</span>' +
        '<span class="mui-lib-acts">' +
          '<button type="button" class="mui-icbtn mui-asec-edit" data-id="' + esc(a.id) + '" title="编辑">✎</button>' +
          (D.areaLib.length > 1 ? '<button type="button" class="mui-icbtn del mui-asec-del" data-id="' + esc(a.id) + '" title="删除">×</button>' : '') +
        '</span></div>');
    });
    h.push('</div></div></div>');

    host.innerHTML = h.join("");
    bindDefineEvents(host);
  }

  function bindDefineEvents(host) {
    var D = B.D;
    host.querySelectorAll(".mui-lib-toggle").forEach(function (btn) {
      btn.onclick = function () {
        var key = btn.getAttribute("data-fold-key");
        if (!key) { return; }
        ui.defFold[key] = !ui.defFold[key];
        renderDefineTab(host);
      };
    });

    if ($("mui-add-mat")) {
      $("mui-add-mat").onclick = function () {
        ui.defEditMat = "__new__"; ui.defEditSec = null; ui.defEditArea = null;
        renderDefineTab(host);
        openLibModal("mat");
      };
    }
    if ($("mui-add-sec")) {
      $("mui-add-sec").onclick = function () {
        ui.defEditMat = null; ui.defEditSec = "__new__"; ui.defEditArea = null;
        renderDefineTab(host);
        openLibModal("sec");
      };
    }
    if ($("mui-add-area")) {
      $("mui-add-area").onclick = function () {
        ui.defEditMat = null; ui.defEditSec = null; ui.defEditArea = "__new__";
        renderDefineTab(host);
        openLibModal("area");
      };
    }

    host.querySelectorAll(".mui-mat-edit").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        ui.defEditMat = b.getAttribute("data-id"); ui.defEditSec = null; ui.defEditArea = null;
        renderDefineTab(host);
        openLibModal("mat");
      };
    });
    host.querySelectorAll(".mui-mat-del").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var id = b.getAttribute("data-id");
        D.matLib = D.matLib.filter(function (x) { return x.id !== id; });
        if (ui.defEditMat === id) { closeLibModal(true); }
        renderAll();
      };
    });

    host.querySelectorAll(".mui-sec-edit").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        ui.defEditMat = null; ui.defEditSec = b.getAttribute("data-id"); ui.defEditArea = null;
        renderDefineTab(host);
        openLibModal("sec");
      };
    });
    host.querySelectorAll(".mui-sec-del").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var id = b.getAttribute("data-id");
        D.secLib = D.secLib.filter(function (x) { return x.id !== id; });
        if (ui.defEditSec === id) { closeLibModal(true); }
        renderAll();
      };
    });

    host.querySelectorAll(".mui-asec-edit").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        ui.defEditMat = null; ui.defEditSec = null; ui.defEditArea = b.getAttribute("data-id");
        renderDefineTab(host);
        openLibModal("area");
      };
    });
    host.querySelectorAll(".mui-asec-del").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        var id = b.getAttribute("data-id");
        D.areaLib = D.areaLib.filter(function (x) { return x.id !== id; });
        if (ui.defEditArea === id) { closeLibModal(true); }
        renderAll();
      };
    });
  }

  /* ==================== 2. 「属性」子面板（上下文驱动） ==================== */
  function bcPresetOptionsHTML(curKey) {
    var opts = [
      ["free", "自由（无约束）"],
      ["fixed", "2D 固结 (Ux,Uz,Ry)"],
      ["fixed3d", "3D 全固结 (6DOF)"],
      ["pin", "2D 铰支 (Ux,Uz)"],
      ["pin3d", "3D 铰支 (Ux,Uy,Uz)"],
      ["rollerZ", "竖向滚轴 (Uz)"],
      ["rollerX", "水平滚轴 (Ux)"],
      ["custom", "自定义 6DOF"]
    ];
    return opts.map(function (o) {
      return '<option value="' + o[0] + '"' + (curKey === o[0] ? " selected" : "") + '>' + o[1] + '</option>';
    }).join("");
  }

  /* -------------------- 共享节点边界条件卡片（自由模式 & YJK 全楼3D 共用） -------------------- */
  function renderNodeBcCardHTML(prefix, bc, opts) {
    opts = opts || {};
    var b = bc || {};
    var bcKeySel = (B && B.bcKeyOf) ? B.bcKeyOf(b) : "free";
    var title = opts.title || "边界条件 (支座约束)";
    var applyText = opts.applyText || "应用";
    var acts = '';
    if (opts.resetText) {
      acts += '<button type="button" class="ibtn" id="' + esc(prefix) + '-bcreset" style="margin-right:4px">' + esc(opts.resetText) + '</button>';
    }
    acts += '<button type="button" class="ibtn pri" id="' + esc(prefix) + '-bcapply">' + esc(applyText) + '</button>';
    var html = '<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">' + esc(title) + '</span>' +
      '<span class="sec-acts">' + acts + '</span></div>' +
      '<div class="sec-body">';
    if (opts.noteHtml) {
      html += '<div style="font-size:10.5px;color:var(--tx-3);margin-bottom:5px">' + opts.noteHtml + '</div>';
    }
    html += '<select id="' + esc(prefix) + '-bc" style="width:100%;margin-bottom:6px">' + bcPresetOptionsHTML(bcKeySel) + '</select>' +
      '<div class="bc-dof-grid">' +
        ["ux", "uy", "uz", "rx", "ry", "rz"].map(function (k) {
          return '<label class="chk"><input type="checkbox" class="' + esc(prefix) + '-dof" data-dof="' + k + '"' + (b[k] ? " checked" : "") + ' /> ' + k.toUpperCase() + '</label>';
        }).join("") +
      '</div></div></div>';
    return html;
  }

  function bindNodeBcCardEvents(prefix, container, opts) {
    opts = opts || {};
    var rootEl = container || document;
    var selEl = rootEl.querySelector("#" + prefix + "-bc") || $(prefix + "-bc");
    var dofs = rootEl.querySelectorAll("." + prefix + "-dof");
    var applyEl = rootEl.querySelector("#" + prefix + "-bcapply") || $(prefix + "-bcapply");
    var resetEl = rootEl.querySelector("#" + prefix + "-bcreset") || $(prefix + "-bcreset");
    function readDofs() {
      var bc = { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false };
      dofs.forEach(function (cb) { bc[cb.getAttribute("data-dof")] = !!cb.checked; });
      return bc;
    }
    if (selEl) {
      selEl.onchange = function () {
        var p = B && B.BC_PRESETS && B.BC_PRESETS[this.value];
        if (p) {
          dofs.forEach(function (cb) { cb.checked = !!p[cb.getAttribute("data-dof")]; });
        }
      };
    }
    dofs.forEach(function (cb) {
      cb.onchange = function () {
        if (selEl && B && B.bcKeyOf) { selEl.value = B.bcKeyOf(readDofs()); }
      };
    });
    if (applyEl && opts.onApply) {
      applyEl.onclick = function () { opts.onApply(readDofs()); };
    }
    if (resetEl && opts.onReset) {
      resetEl.onclick = function () { opts.onReset(); };
    }
  }

  function matOptionsHTML(selId, allowMixed) {
    ensureLibraries();
    var h = [];
    if (allowMixed) { h.push('<option value="__mixed__"' + (selId === "__mixed__" ? " selected" : "") + '>&lt;多种材料&gt;</option>'); }
    if (!selId && !allowMixed) { h.push('<option value="" selected>— 选择材料 —</option>'); }
    B.D.matLib.forEach(function (m) {
      h.push('<option value="' + esc(m.id) + '"' + (selId === m.id ? " selected" : "") + '>' + esc(m.name) + ' (' + (m.E / 1e6).toFixed(1) + 'G)</option>');
    });
    return h.join("");
  }

  function secOptionsHTML(selId, allowMixed) {
    ensureLibraries();
    var h = [];
    if (allowMixed) { h.push('<option value="__mixed__"' + (selId === "__mixed__" ? " selected" : "") + '>&lt;多种截面&gt;</option>'); }
    if (!selId && !allowMixed) { h.push('<option value="" selected>— 自定义/选择截面 —</option>'); }
    B.D.secLib.forEach(function (s) {
      h.push('<option value="' + esc(s.id) + '"' + (selId === s.id ? " selected" : "") + '>' + esc(s.name) + ' · ' + esc(secDesc(s)) + '</option>');
    });
    return h.join("");
  }

  function areaSecOptionsHTML(selId, allowMixed) {
    ensureLibraries();
    var h = [];
    if (allowMixed) { h.push('<option value="__mixed__"' + (selId === "__mixed__" ? " selected" : "") + '>&lt;多种面截面&gt;</option>'); }
    if (!selId && !allowMixed) { h.push('<option value="" selected>— 自定义厚度 —</option>'); }
    B.D.areaLib.forEach(function (a) {
      h.push('<option value="' + esc(a.id) + '"' + (selId === a.id ? " selected" : "") + '>' + esc(a.name) + '</option>');
    });
    return h.join("");
  }


  /* -------------------- 紧凑内联截面参数表（模型模式 & YJK 模式共用） -------------------- */
  function normalizeSecObj(secObj) {
    var s = secObj || {};
    var type = (s.type === "I" || s.type === "circle" || s.type === "box" || s.type === "pipe") ? s.type : "rect";
    var he = Number(s.hEnd);
    return {
      type: type,
      b: numVal(s.b, type === "I" ? 0.20 : 0.30),
      h: numVal(s.h, type === "I" ? 0.40 : (type === "box" ? 0.30 : 0.50)),
      hEnd: (isFinite(he) && he > 1e-4) ? he : 0,
      d: numVal(s.d, type === "pipe" ? 0.299 : 0.40),
      tw: numVal(s.tw, 0.010),
      tf: numVal(s.tf, type === "box" ? numVal(s.tw, 0.010) : 0.012),
      t: numVal(s.t, 0.010)
    };
  }

  function renderCompactSecHTML(prefix, secObj, opts) {
    opts = opts || {};
    ensureLibraries();
    var s = normalizeSecObj(secObj);
    var libId = opts.libId != null ? opts.libId : matchSecIdForObj(secObj);
    var isMixed = !!opts.isMixed;
    var showSaveBtn = opts.showSaveBtn !== false;
    var secSelOpts = '';
    if (isMixed) { secSelOpts += '<option value="__mixed__" selected>&lt;多种&gt;</option>'; }
    secSelOpts += '<option value="__custom__"' + (!isMixed && !libId ? ' selected' : '') + '>(零星修改 / 自定义)</option>';
    B.D.secLib.forEach(function (item) {
      secSelOpts += '<option value="' + esc(item.id) + '"' + (!isMixed && libId === item.id ? ' selected' : '') + '>' + esc(item.name) + ' · ' + esc(secDesc(item)) + '</option>';
    });
    var h = [];
    h.push('<div class="mui-sec-wrap" data-sec-prefix="' + esc(prefix) + '">');
    h.push('<label class="mui-row-lab">' + esc(opts.label || "截面") + '<select id="' + esc(prefix) + '-sec">' + secSelOpts + '</select></label>');
    h.push('<div class="mui-sec-inline">');
    h.push('<div class="mui-sec-head">' +
      '<select id="' + esc(prefix) + '-stype" class="mui-sec-type">' +
        '<option value="rect"' + (s.type === "rect" ? ' selected' : '') + '>矩形 b×h</option>' +
        '<option value="I"' + (s.type === "I" ? ' selected' : '') + '>工字 H</option>' +
        '<option value="box"' + (s.type === "box" ? ' selected' : '') + '>矩形钢管 □</option>' +
        '<option value="pipe"' + (s.type === "pipe" ? ' selected' : '') + '>圆钢管 Ø×t</option>' +
        '<option value="circle"' + (s.type === "circle" ? ' selected' : '') + '>实心圆 Ø</option>' +
      '</select>' +
      (showSaveBtn ? '<button type="button" class="mui-sec-savebtn" id="' + esc(prefix) + '-ssave" title="将当前参数保存到「定义」截面库">＋存库</button>' : '') +
    '</div>');
    h.push('<div class="mui-sec-dims" id="' + esc(prefix) + '-dims-rect"' + (s.type !== "rect" ? ' style="display:none"' : '') + '>' +
      '<label>b(m)<input type="number" step="0.05" min="0.02" id="' + esc(prefix) + '-sb" value="' + s.b + '" /></label>' +
      '<label>h(m)<input type="number" step="0.05" min="0.02" id="' + esc(prefix) + '-sh" value="' + s.h + '" /></label>' +
    '</div>');
    h.push('<div class="mui-sec-dims mui-sec-dims1" id="' + esc(prefix) + '-dims-circle"' + (s.type !== "circle" ? ' style="display:none"' : '') + '>' +
      '<label>直径 d(m)<input type="number" step="0.05" min="0.02" id="' + esc(prefix) + '-sd" value="' + s.d + '" /></label>' +
    '</div>');
    h.push('<div class="mui-sec-dims mui-sec-dims4" id="' + esc(prefix) + '-dims-I"' + (s.type !== "I" && s.type !== "box" ? ' style="display:none"' : '') + '>' +
      '<label>h₁(m)<input type="number" step="0.05" min="0.05" id="' + esc(prefix) + '-sIh" value="' + s.h + '" /></label>' +
      '<label>b(m)<input type="number" step="0.02" min="0.03" id="' + esc(prefix) + '-sIb" value="' + s.b + '" /></label>' +
      '<label>tw<input type="number" step="0.002" min="0.002" id="' + esc(prefix) + '-sItw" value="' + s.tw + '" /></label>' +
      '<label>tf<input type="number" step="0.002" min="0.002" id="' + esc(prefix) + '-sItf" value="' + s.tf + '" /></label>' +
      '<label style="grid-column:1/3" title="留空或等于 h₁ 为等截面；填写不同高度自动启用变截面求解与 3D 放样">h₂ 末端(m)<input type="number" step="0.05" min="0" placeholder="等截面" id="' + esc(prefix) + '-sIhEnd" value="' + (s.hEnd > 0 && Math.abs(s.hEnd - s.h) > 1e-4 ? s.hEnd : '') + '" /></label>' +
    '</div>');
    h.push('<div class="mui-sec-dims" id="' + esc(prefix) + '-dims-pipe"' + (s.type !== "pipe" ? ' style="display:none"' : '') + '>' +
      '<label>D(m)<input type="number" step="0.02" min="0.03" id="' + esc(prefix) + '-spd" value="' + s.d + '" /></label>' +
      '<label>t(m)<input type="number" step="0.002" min="0.002" id="' + esc(prefix) + '-spt" value="' + s.t + '" /></label>' +
    '</div>');
    h.push('</div></div>');
    return h.join("");
  }

  function readCompactSec(prefix) {
    var selEl = $(prefix + "-sec");
    var tEl = $(prefix + "-stype");
    if (!tEl) { return null; }
    var type = tEl.value || "rect";
    var sec = { type: type };
    if (type === "rect") {
      sec.b = Math.max(0.02, numVal($(prefix + "-sb") && $(prefix + "-sb").value, 0.3));
      sec.h = Math.max(0.02, numVal($(prefix + "-sh") && $(prefix + "-sh").value, 0.5));
    } else if (type === "circle") {
      sec.d = Math.max(0.02, numVal($(prefix + "-sd") && $(prefix + "-sd").value, 0.4));
    } else if (type === "pipe") {
      sec.d = Math.max(0.03, numVal($(prefix + "-spd") && $(prefix + "-spd").value, 0.299));
      sec.t = Math.max(0.002, Math.min(sec.d * 0.45, numVal($(prefix + "-spt") && $(prefix + "-spt").value, 0.010)));
    } else {
      sec.h = Math.max(0.05, numVal($(prefix + "-sIh") && $(prefix + "-sIh").value, type === "box" ? 0.3 : 0.4));
      sec.b = Math.max(0.03, numVal($(prefix + "-sIb") && $(prefix + "-sIb").value, type === "box" ? 0.3 : 0.2));
      sec.tw = Math.max(0.002, numVal($(prefix + "-sItw") && $(prefix + "-sItw").value, 0.010));
      sec.tf = Math.max(0.002, numVal($(prefix + "-sItf") && $(prefix + "-sItf").value, type === "box" ? sec.tw : 0.012));
      var heEl = $(prefix + "-sIhEnd");
      var heV = heEl ? parseFloat(heEl.value) : NaN;
      if (isFinite(heV) && heV > 0.05 && Math.abs(heV - sec.h) > 1e-4) { sec.hEnd = heV; }
    }
    var sv = selEl ? selEl.value : "";
    if (sv && sv !== "__custom__" && sv !== "__mixed__") {
      var found = findSec(sv);
      if (found && matchSecIdForObj(sec) === found.id) { sec.libId = found.id; }
    }
    return sec;
  }

  function fillCompactSecInputs(prefix, secObj) {
    var s = normalizeSecObj(secObj);
    if ($(prefix + "-stype")) { $(prefix + "-stype").value = s.type; }
    if ($(prefix + "-dims-rect")) { $(prefix + "-dims-rect").style.display = s.type === "rect" ? "" : "none"; }
    if ($(prefix + "-dims-circle")) { $(prefix + "-dims-circle").style.display = s.type === "circle" ? "" : "none"; }
    if ($(prefix + "-dims-I")) { $(prefix + "-dims-I").style.display = (s.type === "I" || s.type === "box") ? "" : "none"; }
    if ($(prefix + "-dims-pipe")) { $(prefix + "-dims-pipe").style.display = s.type === "pipe" ? "" : "none"; }
    if ($(prefix + "-sb")) { $(prefix + "-sb").value = s.b; }
    if ($(prefix + "-sh")) { $(prefix + "-sh").value = s.h; }
    if ($(prefix + "-sd")) { $(prefix + "-sd").value = s.d; }
    if ($(prefix + "-sIh")) { $(prefix + "-sIh").value = s.h; }
    if ($(prefix + "-sIhEnd")) { $(prefix + "-sIhEnd").value = (s.hEnd > 0 && Math.abs(s.hEnd - s.h) > 1e-4) ? s.hEnd : ""; }
    if ($(prefix + "-sIb")) { $(prefix + "-sIb").value = s.b; }
    if ($(prefix + "-sItw")) { $(prefix + "-sItw").value = s.tw; }
    if ($(prefix + "-sItf")) { $(prefix + "-sItf").value = s.tf; }
    if ($(prefix + "-spd")) { $(prefix + "-spd").value = s.d; }
    if ($(prefix + "-spt")) { $(prefix + "-spt").value = s.t; }
  }

  function bindCompactSecEvents(prefix, opts) {
    opts = opts || {};
    var selEl = $(prefix + "-sec");
    var tEl = $(prefix + "-stype");
    var saveBtn = $(prefix + "-ssave");

    function fireChange(fromLibId) {
      var sec = readCompactSec(prefix);
      if (opts.onChange && sec) { opts.onChange(sec, fromLibId || sec.libId || null); }
    }

    if (selEl) {
      selEl.addEventListener("change", function () {
        var v = this.value;
        if (v && v !== "__custom__" && v !== "__mixed__") {
          var s = findSec(v);
          if (s) {
            fillCompactSecInputs(prefix, s);
            fireChange(s.id);
          }
        }
      });
    }
    if (tEl) {
      tEl.addEventListener("change", function () {
        var tp = this.value;
        if ($(prefix + "-dims-rect")) { $(prefix + "-dims-rect").style.display = tp === "rect" ? "" : "none"; }
        if ($(prefix + "-dims-circle")) { $(prefix + "-dims-circle").style.display = tp === "circle" ? "" : "none"; }
        if ($(prefix + "-dims-I")) { $(prefix + "-dims-I").style.display = (tp === "I" || tp === "box") ? "" : "none"; }
        if ($(prefix + "-dims-pipe")) { $(prefix + "-dims-pipe").style.display = tp === "pipe" ? "" : "none"; }
        var sec = readCompactSec(prefix);
        var mid = matchSecIdForObj(sec);
        if (selEl) { selEl.value = mid || "__custom__"; }
        fireChange(mid || null);
      });
    }
    ["-sb", "-sh", "-sd", "-sIh", "-sIhEnd", "-sIb", "-sItw", "-sItf", "-spd", "-spt"].forEach(function (suf) {
      var el = $(prefix + suf);
      if (el) {
        el.addEventListener("change", function () {
          var sec = readCompactSec(prefix);
          var mid = matchSecIdForObj(sec);
          if (selEl) { selEl.value = mid || "__custom__"; }
          fireChange(mid || null);
        });
      }
    });
    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        var sec = readCompactSec(prefix);
        if (!sec) { return; }
        var id = ensureSecInLib(Object.assign({
          name: secDesc(sec),
          type: sec.type,
          b: sec.b, h: sec.h, d: sec.d, tw: sec.tw, tf: sec.tf, t: sec.t
        }, sec.hEnd > 0 ? { hEnd: sec.hEnd } : {}));
        if (selEl) {
          var optsHtml = '<option value="__custom__">(零星修改 / 自定义)</option>';
          B.D.secLib.forEach(function (item) {
            optsHtml += '<option value="' + esc(item.id) + '"' + (item.id === id ? ' selected' : '') + '>' + esc(item.name) + ' · ' + esc(secDesc(item)) + '</option>';
          });
          selEl.innerHTML = optsHtml;
          selEl.value = id;
        }
        renderDefineTab();
        fireChange(id);
        if (opts.onSavedToLib) { opts.onSavedToLib(id, findSec(id)); }
      });
    }
  }

  function renderPropTab() {
    var host = $("host-model-prop");
    if (!host || !B) { return; }
    ensureLibraries();
    var D = B.D;
    var mode = D.mode || "select";
    var cd = D.createDefaults;
    var h = [];

    // ===== 分支 A：新建模式（点选顶栏 节点 / 杆件 / 平面 / 壳 / 导荷板 时） =====
    if (mode === "node" || mode === "member" || mode === "plane" || mode === "shell" || mode === "slab" || mode === "slabSelect") {
      var modeNames = { node: "新建节点", member: "新建杆件", plane: "新建平面", shell: "新建壳单元", slab: "手动布板", slabSelect: "选择生板" };
      h.push('<div class="mui-ctx-banner create"><span>✦ ' + modeNames[mode] + ' · 默认属性</span>' +
        '<button type="button" class="ibtn ghost" id="mui-exit-create" title="返回选择模式">完成</button></div>');

      if (mode === "node") {
        var bcKey = B.bcKeyOf(cd.nodeBc);
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">快速坐标输入 (m)</span>' +
          '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-cn-add">＋ 添加节点</button></span></div>' +
          '<div class="sec-body"><div class="pp-grid3">' +
            '<label>X<input type="number" id="mui-cn-x" step="0.5" value="0" /></label>' +
            '<label>Y<input type="number" id="mui-cn-y" step="0.5" value="0" /></label>' +
            '<label>Z<input type="number" id="mui-cn-z" step="0.5" value="0" /></label>' +
          '</div><div class="mui-hint">也可直接在画布左键点击放置节点。</div></div></div>');
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">新建节点默认边界条件</span></div>' +
          '<div class="sec-body">' +
            '<select id="mui-cn-bc" style="width:100%;margin-bottom:6px">' + bcPresetOptionsHTML(bcKey) + '</select>' +
            '<div class="bc-dof-grid">' +
              ["ux", "uy", "uz", "rx", "ry", "rz"].map(function (k) {
                return '<label class="chk"><input type="checkbox" class="mui-cn-dof" data-dof="' + k + '"' + (cd.nodeBc[k] ? " checked" : "") + ' /> ' + k.toUpperCase() + '</label>';
              }).join("") +
            '</div>' +
          '</div></div>');
      } else if (mode === "member") {
        var cmSecCur = (cd.memSecId === "__custom__" && cd.memSecCustom) ? cd.memSecCustom : (findSec(cd.memSecId) || B.D.secLib[0]);
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">截面与材料（新画杆件生效）</span></div>' +
          '<div class="sec-body">' +
            renderCompactSecHTML("mui-cm", cmSecCur, { libId: cd.memSecId === "__custom__" ? "" : cd.memSecId }) +
            '<label class="mui-row-lab" style="margin-top:4px">材料<select id="mui-cm-mat">' + matOptionsHTML(cd.memMatId, false) + '</select></label>' +
          '</div></div>');
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">杆端释放与偏心</span></div>' +
          '<div class="sec-body">' +
            '<div class="pp-grid2" style="margin-bottom:5px">' +
              '<label class="chk"><input type="checkbox" id="mui-cm-rs"' + (cd.memRelStart ? " checked" : "") + ' /> A端铰接</label>' +
              '<label class="chk"><input type="checkbox" id="mui-cm-re"' + (cd.memRelEnd ? " checked" : "") + ' /> B端铰接</label>' +
            '</div>' +
            '<div class="pp-grid3">' +
              '<label>ex(m)<input type="number" id="mui-cm-ex" step="0.05" value="' + (cd.memEcc.ax || 0) + '" /></label>' +
              '<label>ey(m)<input type="number" id="mui-cm-ey" step="0.05" value="' + (cd.memEcc.ay || 0) + '" /></label>' +
              '<label>ez(m)<input type="number" id="mui-cm-ez" step="0.05" value="' + (cd.memEcc.az || 0) + '" /></label>' +
            '</div>' +
          '</div></div>');
        h.push('<details class="mui-adv"><summary>细分设置（可选）</summary>' +
          '<div class="mui-adv-body"><label class="mui-row-lab">默认分段数 n (0=沿用全局)<input type="number" id="mui-cm-divn" min="0" max="50" value="' + (cd.memDivN || 0) + '" /></label></div></details>');
      } else if (mode === "slab" || mode === "slabSelect") {
        var autoSwF = !!(B.D && B.D.autoSlabSelfWeight !== false);
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">导荷板默认属性（45° 导荷至梁）</span></div>' +
          '<div class="sec-body">' +
            '<div class="pp-grid2">' +
              '<label>板厚 t (m)<input type="number" id="mui-cs-t" step="0.01" min="0.06" max="0.8" value="' + (cd.slabT != null ? cd.slabT : 0.12) + '" /></label>' +
              '<label>导荷模式<select id="mui-cs-mode">' +
                '<option value="twoWay"' + ((cd.slabLoadMode || "twoWay") === "twoWay" ? " selected" : "") + '>双向导荷 (45°)</option>' +
                '<option value="oneWayX"' + (cd.slabLoadMode === "oneWayX" ? " selected" : "") + '>单向导荷 (沿X跨)</option>' +
                '<option value="oneWayY"' + (cd.slabLoadMode === "oneWayY" ? " selected" : "") + '>单向导荷 (沿Y跨)</option>' +
              '</select></label>' +
            '</div>' +
            '<label class="mui-row-lab" style="margin-top:4px">材料<select id="mui-ca-mat">' + matOptionsHTML(cd.areaMatId, false) + '</select></label>' +
            '<div class="pp-grid2" style="margin-top:4px">' +
              '<label>' + (autoSwF ? '附加恒 D(kN/m²)' : '总恒载 D(kN/m²)') + '<input type="number" id="mui-cs-d" step="0.5" value="' + (cd.slabD != null ? cd.slabD : -2.0) + '" /></label>' +
              '<label>活载 L(kN/m²)<input type="number" id="mui-cs-l" step="0.5" value="' + (cd.slabL != null ? cd.slabL : -2.0) + '" /></label>' +
            '</div>' +
            '<div class="mui-hint">' + (mode === "slabSelect"
              ? '在画布点击闭合水平梁格内部生成单块板，或拉框自动查找封闭区域生板（已有板不覆盖）；悬停顶栏「▣ 板」可切换「手动布板」或「全楼重新生板」。'
              : '在画布依次点击 3~4 个节点，右键完成；悬停顶栏「▣ 板」可切换「选择生板」或「全楼重新生板」。') + '</div>' +
          '</div></div>');
      } else {
        h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">面 / 壳默认属性</span></div>' +
          '<div class="sec-body">' +
            '<label class="mui-row-lab">面截面<select id="mui-ca-sec">' + areaSecOptionsHTML(cd.areaSecId, false) + '</select></label>' +
            '<label class="mui-row-lab">材料<select id="mui-ca-mat">' + matOptionsHTML(cd.areaMatId, false) + '</select></label>' +
            '<label class="mui-row-lab">局部网格最大尺寸 (m, 0=全局)<input type="number" id="mui-ca-hmax" min="0" max="20" step="0.1" value="' + (cd.areaHmax || 0) + '" /></label>' +
            '<div class="mui-hint">在画布依次点击 3~4 个节点，右键完成生成。</div>' +
          '</div></div>');
      }

      host.innerHTML = h.join("");
      bindCreatePropEvents();
      return;
    }

    // ===== 分支 B：选择模式（随选中对象动态呈现对应属性） =====
    var sel = B.getSelection();
    var nIds = Object.keys(sel.nodes).map(Number);
    var mIds = Object.keys(sel.members).map(Number);
    var aIds = Object.keys(sel.areas).map(Number);
    var total = nIds.length + mIds.length + aIds.length;

    if (total === 0) {
      var stats = B.getModelStats();
      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">属性检查器</span></div>' +
        '<div class="sec-body">' +
          '<div class="mui-empty-box">' +
            '<div style="font-weight:600;color:var(--tx-1);margin-bottom:4px">未选中任何对象</div>' +
            '<div>• 在画布点选或框选 <b>节点 / 杆件 / 面</b> 查看并修改属性</div>' +
            '<div>• 点击顶栏 <b>节点 / 杆件 / 平面 / 壳</b> 设置新建默认参数</div>' +
            '<div class="mui-stat-bar">当前模型：<b>' + stats.n + '</b> 节点 · <b>' + stats.m + '</b> 杆件 · <b>' + stats.a + '</b> 面</div>' +
          '</div>' +
        '</div></div>');
      host.innerHTML = h.join("");
      return;
    }

    // 决定当前展示的对象类型（混合选择时提供切换胶囊）
    var typesPresent = [];
    if (nIds.length) { typesPresent.push({ k: "node", label: "节点 " + nIds.length }); }
    if (mIds.length) { typesPresent.push({ k: "member", label: "杆件 " + mIds.length }); }
    if (aIds.length) { typesPresent.push({ k: "area", label: "面 " + aIds.length }); }

    var activeType = ui.ctxFocus;
    if (!typesPresent.some(function (t) { return t.k === activeType; })) {
      // 优先展示杆件 > 面 > 节点（更符合框选后改构件属性的直觉）
      activeType = mIds.length ? "member" : (aIds.length ? "area" : "node");
      ui.ctxFocus = activeType;
    }

    if (typesPresent.length > 1) {
      h.push('<div class="mui-pill-bar">');
      typesPresent.forEach(function (t) {
        h.push('<button type="button" class="mui-pill' + (activeType === t.k ? " active" : "") + '" data-ctxk="' + t.k + '">' + t.label + '</button>');
      });
      h.push('</div>');
    }

    var maps = B.getMaps();

    if (mIds.length > 0 && nIds.length > 0) {
      h.push('<div class="prop-sec" style="border-color:rgba(16,185,129,0.45);background:rgba(16,185,129,0.06)">' +
        '<div class="sec-body" style="padding:7px 8px">' +
          '<div style="font-size:11px;color:var(--tx-2);margin-bottom:5px">已同时选中 <b>' + mIds.length + '</b> 根杆件与 <b>' + nIds.length + '</b> 个节点</div>' +
          '<button type="button" class="ibtn pri" id="mui-ctx-split-by-nodes" style="width:100%">✂ 按已选节点打断杆件（保留截面与荷载）</button>' +
        '</div></div>');
    }

    if (activeType === "node") {
      var nObjs = nIds.map(function (id) { return B.nodeById(id); }).filter(Boolean);
      var n0 = nObjs[0] || B.nodeById(nIds[0]);
      var bc = (n0 && n0.bc) ? n0.bc : {};
      var bcKeySel = B.bcKeyOf(bc);
      var nxSame = nObjs.length <= 1 || nObjs.every(function (n) { return Math.abs(B.lenO(n.x) - B.lenO(n0.x)) < 1e-6; });
      var nySame = nObjs.length <= 1 || nObjs.every(function (n) { return Math.abs(B.lenO(B.nyo(n)) - B.lenO(B.nyo(n0))) < 1e-6; });
      var nzSame = nObjs.length <= 1 || nObjs.every(function (n) { return Math.abs(B.lenO(B.nv(n)) - B.lenO(B.nv(n0))) < 1e-6; });
      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">节点坐标 (m)' + (nIds.length > 1 ? ' · ' + nIds.length + '个' : ' · N' + nIds[0]) + '</span>' +
        '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-sn-coord">应用</button></span></div>' +
        '<div class="sec-body"><div class="pp-grid3">' +
          '<label>X<input type="number" id="mui-sn-x" step="0.1" value="' + (nxSame && n0 ? round3(B.lenO(n0.x)) : '') + '"' + (nxSame ? '' : ' placeholder="混合"') + ' /></label>' +
          '<label>Y<input type="number" id="mui-sn-y" step="0.1" value="' + (nySame && n0 ? round3(B.lenO(B.nyo(n0))) : '') + '"' + (nySame ? '' : ' placeholder="混合"') + ' /></label>' +
          '<label>Z<input type="number" id="mui-sn-z" step="0.1" value="' + (nzSame && n0 ? round3(B.lenO(B.nv(n0))) : '') + '"' + (nzSame ? '' : ' placeholder="混合"') + ' /></label>' +
        '</div>' + (nIds.length > 1 ? '<div style="font-size:10px;color:var(--tx-3);margin-top:3px">留空坐标轴保持各节点原值，仅修改填写的轴</div>' : '') + '</div></div>');

      h.push(renderNodeBcCardHTML("mui-sn", bc, { title: "边界条件 (支座约束)" }));
      h.push('<div style="margin-top:6px"><button type="button" class="ibtn" id="mui-sn-del" style="width:100%;color:#ef4444;border-color:rgba(239,68,68,0.35)">✕ 删除已选 ' + nIds.length + ' 个节点（含相连杆件）</button></div>');
    } else if (activeType === "member") {
      // 检查多选截面/材料是否一致
      var secIds = mIds.map(function (id) { return matchSecIdForObj(maps.memSec[id]); });
      var matIds = mIds.map(function (id) { return matchMatIdForObj(maps.memMat[id]); });
      var secVal = secIds.every(function (v) { return v === secIds[0]; }) ? secIds[0] : "__mixed__";
      var matVal = matIds.every(function (v) { return v === matIds[0]; }) ? matIds[0] : "__mixed__";
      var m0 = B.memberById(mIds[0]);
      function _rRel(id) {
        var r = maps.memReleases[id] || {};
        return { startM: !!(r.startM || r.start || r.releaseA), endM: !!(r.endM || r.end || r.releaseB) };
      }
      function _rEcc(id) {
        var e = maps.memEcc[id] || {};
        return {
          dxA: +(e.dxA != null ? e.dxA : e.ax) || 0,
          dyA: +(e.dyA != null ? e.dyA : e.ay) || 0,
          dzA: +(e.dzA != null ? e.dzA : e.az) || 0,
          dxB: +(e.dxB != null ? e.dxB : e.bx) || 0,
          dyB: +(e.dyB != null ? e.dyB : e.by) || 0,
          dzB: +(e.dzB != null ? e.dzB : e.bz) || 0
        };
      }
      var rel0 = _rRel(mIds[0]);
      var ecc0 = _rEcc(mIds[0]);
      var rsSame = mIds.every(function (id) { return _rRel(id).startM === rel0.startM; });
      var reSame = mIds.every(function (id) { return _rRel(id).endM === rel0.endM; });
      var exSame = mIds.every(function (id) { return Math.abs(_rEcc(id).dxA - ecc0.dxA) < 1e-6; });
      var eySame = mIds.every(function (id) { return Math.abs(_rEcc(id).dyA - ecc0.dyA) < 1e-6; });
      var ezSame = mIds.every(function (id) { return Math.abs(_rEcc(id).dzA - ecc0.dzA) < 1e-6; });
      var ebxSame = mIds.every(function (id) { return Math.abs(_rEcc(id).dxB - ecc0.dxB) < 1e-6; });
      var ebySame = mIds.every(function (id) { return Math.abs(_rEcc(id).dyB - ecc0.dyB) < 1e-6; });
      var ebzSame = mIds.every(function (id) { return Math.abs(_rEcc(id).dzB - ecc0.dzB) < 1e-6; });
      var div0 = maps.memDiv[mIds[0]] || {};
      var st0 = m0 ? B.stiffOf(m0) : { EA: 0, EI: 0, GA: 0 };

      var smSec0 = maps.memSec[mIds[0]] || findSec(secVal) || B.D.secLib[0];
      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">截面与材料' + (mIds.length > 1 ? ' · ' + mIds.length + '根杆' : ' · M' + mIds[0]) + '</span>' +
        '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-sm-apply">应用</button></span></div>' +
        '<div class="sec-body">' +
          renderCompactSecHTML("mui-sm", smSec0, { libId: secVal === "__mixed__" ? "" : secVal, isMixed: secVal === "__mixed__" }) +
          '<label class="mui-row-lab" style="margin-top:4px">材料<select id="mui-sm-mat">' + matOptionsHTML(matVal, matVal === "__mixed__") + '</select></label>' +
        '</div></div>');

      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">杆端铰接释放与偏心</span>' +
        '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-sm-relapply">应用</button></span></div>' +
        '<div class="sec-body">' +
          '<div class="pp-grid2" style="margin-bottom:5px">' +
            '<label class="chk"><input type="checkbox" id="mui-sm-rs"' + (rsSame && rel0.startM ? " checked" : "") + (rsSame ? "" : ' data-mixed="1"') + ' /> A端铰接' + (rsSame ? '' : ' (混合)') + '</label>' +
            '<label class="chk"><input type="checkbox" id="mui-sm-re"' + (reSame && rel0.endM ? " checked" : "") + (reSame ? "" : ' data-mixed="1"') + ' /> B端铰接' + (reSame ? '' : ' (混合)') + '</label>' +
          '</div>' +
          '<div class="pp-grid3">' +
            '<label>eAx(m)<input type="number" id="mui-sm-ex" step="0.05" value="' + (exSame ? ecc0.dxA : '') + '"' + (exSame ? '' : ' placeholder="混合"') + ' /></label>' +
            '<label>eAy(m)<input type="number" id="mui-sm-ey" step="0.05" value="' + (eySame ? ecc0.dyA : '') + '"' + (eySame ? '' : ' placeholder="混合"') + ' /></label>' +
            '<label>eAz(m)<input type="number" id="mui-sm-ez" step="0.05" value="' + (ezSame ? ecc0.dzA : '') + '"' + (ezSame ? '' : ' placeholder="混合"') + ' /></label>' +
          '</div>' +
          '<div class="pp-grid3" style="margin-top:4px">' +
            '<label>eBx(m)<input type="number" id="mui-sm-ebx" step="0.05" value="' + (ebxSame ? ecc0.dxB : '') + '"' + (ebxSame ? '' : ' placeholder="混合"') + ' /></label>' +
            '<label>eBy(m)<input type="number" id="mui-sm-eby" step="0.05" value="' + (ebySame ? ecc0.dyB : '') + '"' + (ebySame ? '' : ' placeholder="混合"') + ' /></label>' +
            '<label>eBz(m)<input type="number" id="mui-sm-ebz" step="0.05" value="' + (ebzSame ? ecc0.dzB : '') + '"' + (ebzSame ? '' : ' placeholder="混合"') + ' /></label>' +
          '</div>' +
        '</div></div>');

      h.push('<details class="mui-adv"><summary>细分与刚度覆盖（高级）</summary><div class="mui-adv-body">' +
        '<div class="pp-grid2" style="margin-bottom:6px">' +
          '<label>分段数 n<input type="number" id="mui-sm-divn" min="0" max="50" value="' + (div0.n || 0) + '" /></label>' +
          '<label>最大段长(m)<input type="number" id="mui-sm-lmax" min="0" step="0.5" value="' + (div0.lmax || 0) + '" /></label>' +
        '</div>' +
        '<div style="display:flex;gap:4px;margin-bottom:8px">' +
          '<button type="button" class="ibtn pri" id="mui-sm-divapply" style="flex:1">应用细分</button>' +
          '<button type="button" class="ibtn" id="mui-sm-divsplit" style="flex:1">物理分割</button>' +
        '</div>' +
        '<div class="pp-grid3" style="margin-bottom:5px">' +
          '<label>EA<input type="number" id="mui-sm-ea" value="' + Math.round(B.fO(st0.EA)) + '" /></label>' +
          '<label>EI<input type="number" id="mui-sm-ei" value="' + Math.round(B.fO(st0.EI)) + '" /></label>' +
          '<label>GA<input type="number" id="mui-sm-ga" value="' + Math.round(B.fO(st0.GA)) + '" /></label>' +
        '</div>' +
        '<button type="button" class="ibtn" id="mui-sm-stapply" style="width:100%">覆盖刚度 (EA/EI/GA)</button>' +
      '</div></details>');
      h.push('<div style="margin-top:6px"><button type="button" class="ibtn" id="mui-sm-break" style="width:100%">✂ 打断已选 ' + mIds.length + ' 根杆件（按节点/等分/距离）</button></div>');
    } else if (activeType === "area") {
      var a0 = B.areaById(aIds[0]);
      var asecIds = aIds.map(function (id) { return matchAreaSecIdForObj(maps.areaSec[id]); });
      var amatIds = aIds.map(function (id) { return matchMatIdForObj(maps.areaMat[id]); });
      var asecVal = asecIds.every(function (v) { return v === asecIds[0]; }) ? asecIds[0] : "__mixed__";
      var amatVal = amatIds.every(function (v) { return v === amatIds[0]; }) ? amatIds[0] : "__mixed__";
      var asec0 = maps.areaSec[aIds[0]] || { t: 0.2, kind: (a0 && a0.etype === "shell") ? "shell-thick" : "stress" };
      var adiv0 = maps.areaDiv[aIds[0]] || { nx: 0, ny: 0, hmax: 0 };
      function _areaTypeOf(id) {
        var ao = B.areaById(id);
        return (ao && ao.etype === "slab") ? ("slab:" + (ao.loadMode || "twoWay")) : ((ao && ao.etype) || "plane");
      }
      var curTypeVal = _areaTypeOf(aIds[0]);
      var aTypeSame = aIds.every(function (id) { return _areaTypeOf(id) === curTypeVal; });
      var at0 = numVal(asec0.t, 0.2);
      var aThickSame = aIds.every(function (id) {
        var sc = maps.areaSec[id];
        return Math.abs(numVal(sc && sc.t, 0.2) - at0) < 1e-6;
      });
      h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">面 / 壳 / 导荷板属性' + (aIds.length > 1 ? ' · ' + aIds.length + '个' : ' · A' + aIds[0]) + '</span>' +
        '<span class="sec-acts"><button type="button" class="ibtn pri" id="mui-sa-apply">应用</button></span></div>' +
        '<div class="sec-body">' +
          '<label class="mui-row-lab">面截面库<select id="mui-sa-sec">' + areaSecOptionsHTML(asecVal, asecVal === "__mixed__") + '</select></label>' +
          '<label class="mui-row-lab">材料<select id="mui-sa-mat">' + matOptionsHTML(amatVal, amatVal === "__mixed__") + '</select></label>' +
          '<div class="pp-grid2" style="margin-top:4px">' +
            '<label>厚度 t (m)<input type="number" id="mui-sa-t" step="0.02" value="' + (aThickSame ? at0 : '') + '"' + (aThickSame ? '' : ' placeholder="混合(留空不变)"') + ' /></label>' +
            '<label>类型 / 导荷模式<select id="mui-sa-etype">' +
              (aTypeSame ? '' : '<option value="__mixed__" selected>（混合 · 保持原值）</option>') +
              '<option value="slab:twoWay"' + (aTypeSame && curTypeVal === "slab:twoWay" ? " selected" : "") + '>双向导荷板 (45°)</option>' +
              '<option value="slab:oneWayX"' + (aTypeSame && curTypeVal === "slab:oneWayX" ? " selected" : "") + '>单向X导荷板</option>' +
              '<option value="slab:oneWayY"' + (aTypeSame && curTypeVal === "slab:oneWayY" ? " selected" : "") + '>单向Y导荷板</option>' +
              '<option value="shell"' + (aTypeSame && curTypeVal === "shell" ? " selected" : "") + '>有限元壳单元</option>' +
              '<option value="plane"' + (aTypeSame && curTypeVal === "plane" ? " selected" : "") + '>平面应力/应变</option>' +
            '</select></label>' +
          '</div>' +
        '</div></div>');

      h.push('<details class="mui-adv"><summary>面网格细分（高级）</summary><div class="mui-adv-body">' +
        '<div class="pp-grid3" style="margin-bottom:6px">' +
          '<label>nx<input type="number" id="mui-sa-nx" min="0" max="50" value="' + (adiv0.nx || 0) + '" /></label>' +
          '<label>ny<input type="number" id="mui-sa-ny" min="0" max="50" value="' + (adiv0.ny || 0) + '" /></label>' +
          '<label>最大尺寸<input type="number" id="mui-sa-hmax" min="0" step="0.1" value="' + (adiv0.hmax || 0) + '" /></label>' +
        '</div>' +
        '<button type="button" class="ibtn pri" id="mui-sa-divapply" style="width:100%">应用面细分</button>' +
      '</div></details>');
    }

    host.innerHTML = h.join("");
    bindSelectPropEvents(host, nIds, mIds, aIds);
  }

  function bindCreatePropEvents() {
    var cd = B.D.createDefaults;
    if ($("mui-exit-create")) { $("mui-exit-create").onclick = function () { B.setMode("select"); }; }
    if ($("mui-cn-bc")) {
      $("mui-cn-bc").onchange = function () {
        var preset = B.BC_PRESETS[$("mui-cn-bc").value];
        if (preset) {
          cd.nodeBc = Object.assign({}, preset);
          renderPropTab();
        }
      };
    }
    document.querySelectorAll(".mui-cn-dof").forEach(function (cb) {
      cb.onchange = function () {
        cd.nodeBc[cb.getAttribute("data-dof")] = cb.checked;
        if ($("mui-cn-bc")) { $("mui-cn-bc").value = B.bcKeyOf(cd.nodeBc); }
      };
    });
    if ($("mui-cn-add")) {
      $("mui-cn-add").onclick = function () {
        var x = B.lenI(numVal($("mui-cn-x").value, 0));
        var y = B.lenI(numVal($("mui-cn-y").value, 0));
        var z = B.lenI(numVal($("mui-cn-z").value, 0));
        var nn = B.addNode(x, z, getDefaultNodeBc(), y);
        if (nn) { B.selectOnly("node", [nn.id]); B.rebuild(); }
      };
    }
    if ($("mui-cm-sec")) {
      bindCompactSecEvents("mui-cm", {
        onChange: function (secObj, libId) {
          if (libId) { cd.memSecId = libId; cd.memSecCustom = null; }
          else { cd.memSecId = "__custom__"; cd.memSecCustom = secObj; }
        }
      });
    }
    if ($("mui-cm-mat")) { $("mui-cm-mat").onchange = function () { cd.memMatId = this.value; }; }
    if ($("mui-cm-rs")) { $("mui-cm-rs").onchange = function () { cd.memRelStart = this.checked; }; }
    if ($("mui-cm-re")) { $("mui-cm-re").onchange = function () { cd.memRelEnd = this.checked; }; }
    ["ex", "ey", "ez"].forEach(function (k, idx) {
      var el = $("mui-cm-" + k);
      if (el) {
        var prop = ["ax", "ay", "az"][idx];
        el.onchange = function () { cd.memEcc[prop] = numVal(this.value, 0); };
      }
    });
    if ($("mui-cm-divn")) { $("mui-cm-divn").onchange = function () { cd.memDivN = Math.max(0, parseInt(this.value, 10) || 0); }; }
    if ($("mui-ca-sec")) { $("mui-ca-sec").onchange = function () { cd.areaSecId = this.value; }; }
    if ($("mui-ca-mat")) { $("mui-ca-mat").onchange = function () { cd.areaMatId = this.value; }; }
    if ($("mui-ca-hmax")) { $("mui-ca-hmax").onchange = function () { cd.areaHmax = Math.max(0, numVal(this.value, 0)); }; }
    if ($("mui-cs-t")) { $("mui-cs-t").onchange = function () { cd.slabT = Math.max(0.05, numVal(this.value, 0.12)); }; }
    if ($("mui-cs-mode")) { $("mui-cs-mode").onchange = function () { cd.slabLoadMode = this.value || "twoWay"; }; }
    if ($("mui-cs-d")) { $("mui-cs-d").onchange = function () { cd.slabD = numVal(this.value, -2.0); }; }
    if ($("mui-cs-l")) { $("mui-cs-l").onchange = function () { cd.slabL = numVal(this.value, -2.0); }; }
  }

  function bindSelectPropEvents(host, nIds, mIds, aIds) {
    var maps = B.getMaps();
    host.querySelectorAll(".mui-pill[data-ctxk]").forEach(function (b) {
      b.onclick = function () { ui.ctxFocus = b.getAttribute("data-ctxk"); renderPropTab(); };
    });

    // 节点编辑
    if ($("mui-sn-coord")) {
      $("mui-sn-coord").onclick = function () {
        var rawX = String($("mui-sn-x").value || "").trim();
        var rawY = String($("mui-sn-y").value || "").trim();
        var rawZ = String($("mui-sn-z").value || "").trim();
        var hasX = rawX !== "" && isFinite(parseFloat(rawX));
        var hasY = rawY !== "" && isFinite(parseFloat(rawY));
        var hasZ = rawZ !== "" && isFinite(parseFloat(rawZ));
        if (!hasX && !hasY && !hasZ) { return; }
        var x = hasX ? B.lenI(parseFloat(rawX)) : 0;
        var y = hasY ? B.lenI(parseFloat(rawY)) : 0;
        var z = hasZ ? B.lenI(parseFloat(rawZ)) : 0;
        nIds.forEach(function (id) {
          var n = B.nodeById(id);
          if (n) {
            if (hasX) { n.x = x; }
            if (hasY) { n.y = y; }
            if (hasZ) { n.z = z; }
          }
        });
        B.mergeDuplicateNodes();
        B.rebuild();
      };
    }
    if ($("mui-ctx-split-by-nodes")) {
      $("mui-ctx-split-by-nodes").onclick = function () {
        if (B.breakSelectedMembers) { B.breakSelectedMembers({ useSelectedNodesOnly: true }); }
      };
    }
    bindNodeBcCardEvents("mui-sn", host, {
      onApply: function (bc) {
        nIds.forEach(function (id) {
          var n = B.nodeById(id);
          if (n) { n.bc = Object.assign({}, bc); }
        });
        B.rebuild();
      }
    });
    if ($("mui-sn-del")) {
      $("mui-sn-del").onclick = function () {
        if (B.deleteSelectedNodes) { B.deleteSelectedNodes(); }
      };
    }
    if ($("mui-sm-break")) {
      $("mui-sm-break").onclick = function () {
        if (B.breakSelectedMembers) { B.breakSelectedMembers(); }
      };
    }

    // 杆件编辑
    var smSecTouched = false;
    if ($("mui-sm-sec")) {
      bindCompactSecEvents("mui-sm", {
        onChange: function () { smSecTouched = true; }
      });
    }
    if ($("mui-sm-apply")) {
      $("mui-sm-apply").onclick = function () {
        var sv = $("mui-sm-sec").value;
        var mv = $("mui-sm-mat").value;
        var sec = null;
        if (sv && sv !== "__mixed__") {
          sec = (sv === "__custom__") ? readCompactSec("mui-sm") : (findSec(sv) || readCompactSec("mui-sm"));
        } else if (smSecTouched) {
          sec = readCompactSec("mui-sm");
        }
        var mat = (mv && mv !== "__mixed__") ? findMat(mv) : null;
        mIds.forEach(function (id) {
          if (sec) { maps.memSec[id] = makeMemSecPayload(sec); delete maps.memStiff[id]; }
          if (mat) {
            maps.memMat[id] = makeMatPayload(mat); delete maps.memStiff[id];
            if (mat.isConc) {
              var rb = B.REBARS[mat.rebar || "HRB400"] || { fyk: 400, fy: 360 };
              maps.memRebar[id] = { grade: mat.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
            } else { delete maps.memRebar[id]; }
          }
        });
        B.rebuild();
      };
    }
    var rsEl = $("mui-sm-rs"), reEl = $("mui-sm-re");
    var rsTouched = false, reTouched = false;
    var exTouched = false, eyTouched = false, ezTouched = false;
    var ebxTouched = false, ebyTouched = false, ebzTouched = false;
    if (rsEl) {
      if (rsEl.getAttribute("data-mixed") === "1") { rsEl.indeterminate = true; }
      rsEl.onchange = function () { rsTouched = true; rsEl.indeterminate = false; rsEl.removeAttribute("data-mixed"); };
    }
    if (reEl) {
      if (reEl.getAttribute("data-mixed") === "1") { reEl.indeterminate = true; }
      reEl.onchange = function () { reTouched = true; reEl.indeterminate = false; reEl.removeAttribute("data-mixed"); };
    }
    if ($("mui-sm-ex")) { $("mui-sm-ex").oninput = function () { exTouched = true; }; }
    if ($("mui-sm-ey")) { $("mui-sm-ey").oninput = function () { eyTouched = true; }; }
    if ($("mui-sm-ez")) { $("mui-sm-ez").oninput = function () { ezTouched = true; }; }
    if ($("mui-sm-ebx")) { $("mui-sm-ebx").oninput = function () { ebxTouched = true; }; }
    if ($("mui-sm-eby")) { $("mui-sm-eby").oninput = function () { ebyTouched = true; }; }
    if ($("mui-sm-ebz")) { $("mui-sm-ebz").oninput = function () { ebzTouched = true; }; }
    if ($("mui-sm-relapply")) {
      $("mui-sm-relapply").onclick = function () {
        var rsMixed = !!(rsEl && rsEl.getAttribute("data-mixed") === "1");
        var reMixed = !!(reEl && reEl.getAttribute("data-mixed") === "1");
        var anyEccTouched = exTouched || eyTouched || ezTouched || ebxTouched || ebyTouched || ebzTouched;
        var applyRs = rsTouched || (mIds.length === 1) || (!rsMixed && !anyEccTouched && !reTouched);
        var applyRe = reTouched || (mIds.length === 1) || (!reMixed && !anyEccTouched && !rsTouched);
        var rawEx = String($("mui-sm-ex").value || "").trim();
        var rawEy = String($("mui-sm-ey").value || "").trim();
        var rawEz = String($("mui-sm-ez").value || "").trim();
        var rawEbx = String(($("mui-sm-ebx") && $("mui-sm-ebx").value) || "").trim();
        var rawEby = String(($("mui-sm-eby") && $("mui-sm-eby").value) || "").trim();
        var rawEbz = String(($("mui-sm-ebz") && $("mui-sm-ebz").value) || "").trim();
        var applyEx = rawEx !== "" && isFinite(parseFloat(rawEx)) && (exTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var applyEy = rawEy !== "" && isFinite(parseFloat(rawEy)) && (eyTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var applyEz = rawEz !== "" && isFinite(parseFloat(rawEz)) && (ezTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var applyEbx = rawEbx !== "" && isFinite(parseFloat(rawEbx)) && (ebxTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var applyEby = rawEby !== "" && isFinite(parseFloat(rawEby)) && (ebyTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var applyEbz = rawEbz !== "" && isFinite(parseFloat(rawEbz)) && (ebzTouched || mIds.length === 1 || (!rsTouched && !reTouched));
        var rsVal = !!(rsEl && rsEl.checked), reVal = !!(reEl && reEl.checked);
        var exVal = applyEx ? parseFloat(rawEx) : 0;
        var eyVal = applyEy ? parseFloat(rawEy) : 0;
        var ezVal = applyEz ? parseFloat(rawEz) : 0;
        var ebxVal = applyEbx ? parseFloat(rawEbx) : 0;
        var ebyVal = applyEby ? parseFloat(rawEby) : 0;
        var ebzVal = applyEbz ? parseFloat(rawEbz) : 0;
        mIds.forEach(function (id) {
          if (applyRs || applyRe) {
            var prevR = maps.memReleases[id] || {};
            var curS = applyRs ? rsVal : !!(prevR.startM || prevR.start || prevR.releaseA);
            var curE = applyRe ? reVal : !!(prevR.endM || prevR.end || prevR.releaseB);
            if (curS || curE) { maps.memReleases[id] = { startM: curS, endM: curE }; }
            else { delete maps.memReleases[id]; }
          }
          if (applyEx || applyEy || applyEz || applyEbx || applyEby || applyEbz) {
            var prevE = maps.memEcc[id] || {};
            var curX = applyEx ? exVal : (+(prevE.dxA != null ? prevE.dxA : prevE.ax) || 0);
            var curY = applyEy ? eyVal : (+(prevE.dyA != null ? prevE.dyA : prevE.ay) || 0);
            var curZ = applyEz ? ezVal : (+(prevE.dzA != null ? prevE.dzA : prevE.az) || 0);
            var curBx = applyEbx ? ebxVal : (+(prevE.dxB != null ? prevE.dxB : prevE.bx) || 0);
            var curBy = applyEby ? ebyVal : (+(prevE.dyB != null ? prevE.dyB : prevE.by) || 0);
            var curBz = applyEbz ? ebzVal : (+(prevE.dzB != null ? prevE.dzB : prevE.bz) || 0);
            if (curX || curY || curZ || curBx || curBy || curBz) {
              maps.memEcc[id] = { dxA: curX, dyA: curY, dzA: curZ, dxB: curBx, dyB: curBy, dzB: curBz };
            } else { delete maps.memEcc[id]; }
          }
        });
        B.rebuild();
      };
    }
    if ($("mui-sm-divapply")) {
      $("mui-sm-divapply").onclick = function () {
        var n = Math.max(0, parseInt($("mui-sm-divn").value, 10) || 0);
        var lm = Math.max(0, numVal($("mui-sm-lmax").value, 0));
        mIds.forEach(function (id) {
          if (n > 0 || lm > 0) { maps.memDiv[id] = { n: n || 1, lmax: lm }; } else { delete maps.memDiv[id]; }
        });
        B.rebuild();
      };
    }
    if ($("mui-sm-divsplit")) {
      $("mui-sm-divsplit").onclick = function () {
        mIds.forEach(function (id) { B.physicalMeshMember(id); });
        B.rebuild();
      };
    }
    if ($("mui-sm-stapply")) {
      $("mui-sm-stapply").onclick = function () {
        var EA = B.fI(numVal($("mui-sm-ea").value, 0));
        var EI = B.fI(numVal($("mui-sm-ei").value, 0));
        var GA = B.fI(numVal($("mui-sm-ga").value, 0));
        if (EA > 0 && EI > 0 && GA > 0) {
          mIds.forEach(function (id) { maps.memStiff[id] = { EA: EA, EI: EI, GA: GA }; });
          B.rebuild();
        }
      };
    }

    // 面/壳编辑
    if ($("mui-sa-sec")) {
      $("mui-sa-sec").onchange = function () {
        var as = findAreaSec(this.value);
        if (as && $("mui-sa-t")) { $("mui-sa-t").value = as.t; }
      };
    }
    if ($("mui-sa-apply")) {
      $("mui-sa-apply").onclick = function () {
        var asv = $("mui-sa-sec").value;
        var mv = $("mui-sa-mat").value;
        var as = (asv && asv !== "__mixed__") ? findAreaSec(asv) : null;
        var mat = (mv && mv !== "__mixed__") ? findMat(mv) : null;
        var rawT = String($("mui-sa-t").value || "").trim();
        var hasT = rawT !== "" && isFinite(parseFloat(rawT));
        var tVal = hasT ? Math.max(0.01, parseFloat(rawT)) : null;
        var rawType = $("mui-sa-etype").value || "__mixed__";
        var hasType = rawType !== "__mixed__";
        var isSlabMode = hasType && rawType.indexOf("slab:") === 0;
        var etype = isSlabMode ? "slab" : rawType;
        var lMode = isSlabMode ? rawType.slice(5) : null;
        aIds.forEach(function (id) {
          var a = B.areaById(id);
          if (a && hasType) {
            a.etype = etype;
            if (isSlabMode) { a.loadMode = lMode || "twoWay"; }
            else { delete a.loadMode; }
          }
          var prevSec = maps.areaSec[id] || { t: 0.2, kind: (a && a.etype === "shell") ? "shell-thick" : "stress" };
          var curIsSlab = a && a.etype === "slab";
          var effT = (tVal !== null) ? tVal : numVal(prevSec.t, 0.2);
          var kind = hasType
            ? (isSlabMode ? "slab-transfer" : (as ? as.kind : (etype === "shell" ? "shell-thick" : "stress")))
            : (as ? (curIsSlab ? "slab-transfer" : as.kind) : prevSec.kind);
          var libId = as ? (curIsSlab ? undefined : as.id) : (hasType && isSlabMode ? undefined : prevSec.libId);
          if (hasT || hasType || as) {
            maps.areaSec[id] = { t: effT, kind: kind, libId: libId };
          }
          if (mat) {
            maps.areaMat[id] = makeMatPayload(mat);
            if (mat.isConc) {
              var rb = B.REBARS[mat.rebar || "HRB400"] || { fyk: 400, fy: 360 };
              maps.areaRebar[id] = { grade: mat.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
            } else { delete maps.areaRebar[id]; }
          }
        });
        B.rebuild();
      };
    }
    if ($("mui-sa-divapply")) {
      $("mui-sa-divapply").onclick = function () {
        var nx = Math.max(0, parseInt($("mui-sa-nx").value, 10) || 0);
        var ny = Math.max(0, parseInt($("mui-sa-ny").value, 10) || 0);
        var hm = Math.max(0, numVal($("mui-sa-hmax").value, 0));
        aIds.forEach(function (id) {
          if (nx > 0 || ny > 0 || hm > 0) { maps.areaDiv[id] = { nx: nx, ny: ny, hmax: hm, tri: "n2" }; }
          else { delete maps.areaDiv[id]; }
        });
        B.rebuild();
      };
    }
  }

  /* ==================== 3. 「编辑」子面板（平移 / 复制 / 镜像 / 拓扑） ==================== */
  function syncEditRibbonBtns() {
    var inEdit = B && B.D.menu === "model" && B.D.modelMode !== "yjk" && B.D.modelSub === "edit";
    document.querySelectorAll('#ribbonBar [data-medit]').forEach(function (btn) {
      btn.classList.toggle("active", inEdit && btn.getAttribute("data-medit") === ui.editOp);
    });
  }

  function openEditOp(op) {
    ui.editOp = op || "move";
    if (B) {
      if (B.D.menu !== "model") { B.setMenu("model"); }
      if (B.D.mode !== "select") { B.setMode("select"); }
      B.setModelSub("edit");
    }
    renderEditTab();
    syncEditRibbonBtns();
  }

  function renderEditTab() {
    var host = $("host-model-edit");
    if (!host || !B) { return; }
    var sel = B.getSelection();
    var cnt = Object.keys(sel.nodes).length + Object.keys(sel.members).length + Object.keys(sel.areas).length;
    var h = [];

    h.push('<div class="prop-sec">');
    h.push('<div class="sec-head"><span class="sec-ttl">几何变换</span></div>');
    h.push('<div class="sec-body">');
    h.push('<div class="mui-seg3" id="mui-edit-seg">' +
      '<button type="button" data-op="move"' + (ui.editOp === "move" ? " class=\"active\"" : "") + '>✥ 平移</button>' +
      '<button type="button" data-op="copy"' + (ui.editOp === "copy" ? " class=\"active\"" : "") + '>❐ 复制</button>' +
      '<button type="button" data-op="mirror"' + (ui.editOp === "mirror" ? " class=\"active\"" : "") + '>⇄ 镜像</button>' +
    '</div>');

    if (ui.editOp === "move" || ui.editOp === "copy") {
      h.push('<div class="pp-grid3" style="margin-top:8px">' +
        '<label>Δx (m)<input type="number" id="mui-ed-dx" step="0.5" value="0" /></label>' +
        '<label>Δy (m)<input type="number" id="mui-ed-dy" step="0.5" value="0" /></label>' +
        '<label>Δz (m)<input type="number" id="mui-ed-dz" step="0.5" value="0" /></label>' +
      '</div>');
      if (ui.editOp === "copy") {
        h.push('<label class="mui-row-lab" style="margin-top:6px">复制数量 N (阵列份数)<input type="number" id="mui-ed-count" min="1" max="50" step="1" value="1" /></label>');
      }
      h.push('<button type="button" class="ibtn pri" id="mui-ed-exec" style="width:100%;margin-top:8px">' +
        (ui.editOp === "move" ? "应用平移" : "应用复制") + (cnt ? ("（当前已选 " + cnt + " 项）") : "（请先选中对象）") + '</button>');
    } else {
      var ctr = B.getSelectionCenter();
      h.push('<div class="pp-grid2" style="margin-top:8px">' +
        '<label>对称面/轴<select id="mui-mir-axis">' +
          '<option value="x">X = 基准值 (左右镜像)</option>' +
          '<option value="y">Y = 基准值 (前后镜像)</option>' +
          '<option value="z">Z = 基准值 (上下镜像)</option>' +
        '</select></label>' +
        '<label>基准坐标 (m)<input type="number" id="mui-mir-val" step="0.5" value="' + round3(B.lenO(ctr.x)) + '" /></label>' +
      '</div>');
      h.push('<div style="display:flex;align-items:center;justify-content:space-between;margin-top:6px">' +
        '<label class="chk" style="margin:0"><input type="checkbox" id="mui-mir-keep" checked /> 保留原对象（镜像复制）</label>' +
        '<button type="button" class="ibtn ghost" id="mui-mir-ctr" title="填入当前选区几何中心">取中心</button>' +
      '</div>');
      h.push('<button type="button" class="ibtn pri" id="mui-ed-exec" style="width:100%;margin-top:8px">应用镜像' +
        (cnt ? ("（当前已选 " + cnt + " 项）") : "（请先选中对象）") + '</button>');
    }
    h.push('</div></div>');

    // 拓扑维护卡片（承接从顶栏移出的消重与打断）
    h.push('<div class="prop-sec"><div class="sec-head"><span class="sec-ttl">拓扑维护</span></div>' +
      '<div class="sec-body">' +
        '<div style="display:flex;gap:5px">' +
          '<button type="button" class="ibtn" id="mui-topo-merge" style="flex:1" title="按容差合并重合节点并清理零长杆">节点消重</button>' +
          '<button type="button" class="ibtn" id="mui-topo-split" style="flex:1" title="按分段数将选中杆件物理打断">杆件打断</button>' +
        '</div>' +
      '</div></div>');

    host.innerHTML = h.join("");
    bindEditEvents(host);
    syncEditRibbonBtns();
  }

  function bindEditEvents(host) {
    host.querySelectorAll("#mui-edit-seg button").forEach(function (b) {
      b.onclick = function () { ui.editOp = b.getAttribute("data-op"); renderEditTab(); };
    });
    if ($("mui-mir-axis")) {
      $("mui-mir-axis").onchange = function () {
        var ctr = B.getSelectionCenter();
        var ax = this.value;
        $("mui-mir-val").value = round3(B.lenO(ctr[ax] || 0));
      };
    }
    if ($("mui-mir-ctr")) {
      $("mui-mir-ctr").onclick = function () {
        var ctr = B.getSelectionCenter();
        var ax = $("mui-mir-axis").value;
        $("mui-mir-val").value = round3(B.lenO(ctr[ax] || 0));
      };
    }
    if ($("mui-ed-exec")) {
      $("mui-ed-exec").onclick = function () {
        if (ui.editOp === "move") {
          var dx = B.lenI(numVal($("mui-ed-dx").value, 0));
          var dy = B.lenI(numVal($("mui-ed-dy").value, 0));
          var dz = B.lenI(numVal($("mui-ed-dz").value, 0));
          B.moveSelection(dx, dy, dz);
        } else if (ui.editOp === "copy") {
          var cx = B.lenI(numVal($("mui-ed-dx").value, 0));
          var cy = B.lenI(numVal($("mui-ed-dy").value, 0));
          var cz = B.lenI(numVal($("mui-ed-dz").value, 0));
          var count = Math.max(1, Math.min(50, parseInt($("mui-ed-count").value, 10) || 1));
          B.copySelectionArray(cx, cy, cz, count);
        } else {
          var ax = $("mui-mir-axis").value;
          var val = B.lenI(numVal($("mui-mir-val").value, 0));
          var keep = $("mui-mir-keep").checked;
          B.mirrorSelection(ax, val, keep);
        }
        renderEditTab();
      };
    }
    if ($("mui-topo-merge")) {
      $("mui-topo-merge").onclick = function () { B.mergeDuplicateNodes(); B.rebuild(); };
    }
    if ($("mui-topo-split")) {
      $("mui-topo-split").onclick = function () {
        var sel = B.getSelection();
        Object.keys(sel.members).forEach(function (k) { B.physicalMeshMember(+k); });
        B.rebuild();
      };
    }
  }

  /* ==================== 4. 模板向导弹窗（SAP2000 / PKPM 风格） ==================== */
  function parseSpansList(str, fallback) {
    var arr = String(str || "").split(/[,，\s]+/).map(function (s) { return parseFloat(s); }).filter(function (v) { return isFinite(v) && v > 0.2; });
    return arr.length ? arr : fallback;
  }

  function tipHTML(text) {
    return '<span class="tpl-tip" tabindex="0" data-tip="' + esc(text) + '" title="' + esc(text) + '">?</span>';
  }

  function parsePortalSection(str, fallback) {
    var fb = fallback || { type: "I", h: 0.45, b: 0.22, tw: 0.008, tf: 0.012 };
    var raw = String(str || "").trim();
    if (!raw) { return Object.assign({}, fb); }
    var up = raw.toUpperCase();
    function toM(v, isThick) {
      if (isThick) { return v > 0.5 ? v / 1000 : v; }
      return v > 5 ? v / 1000 : v;
    }
    // 识别变截面格式：H(350~600)×220×8×12 或 H350~600x220x8x12 或 □(300~500)×200×10
    var tapM = raw.match(/[\(（]?\s*([0-9.]+)\s*[~～\-—–]\s*([0-9.]+)\s*[\)）]?/);
    var hEndParsed = 0;
    var cleanStr = raw;
    if (tapM) {
      var hA = toM(parseFloat(tapM[1]), false);
      var hB = toM(parseFloat(tapM[2]), false);
      if (isFinite(hA) && isFinite(hB) && hA > 0 && hB > 0) {
        cleanStr = raw.replace(tapM[0], " " + tapM[1] + " ");
        if (Math.abs(hB - hA) > 1e-4) { hEndParsed = hB; }
      }
    }
    var nums = cleanStr.replace(/[A-Za-z\u4e00-\u9fa5□ØΦφ×*xX,，_\s\-~～\(\)（）]+/g, " ").trim().split(/\s+/).map(parseFloat).filter(function (v) { return isFinite(v) && v > 0; });
    if (!nums.length) { return Object.assign({}, fb); }
    if (/^[□]|^BOX/.test(up)) {
      var hb = toM(nums[0], false);
      var bb = nums.length >= 2 ? toM(nums[1], false) : hb;
      var twb = nums.length >= 3 ? toM(nums[2], true) : 0.010;
      var tfb = nums.length >= 4 ? toM(nums[3], true) : twb;
      var resB = { type: "box", h: hb, b: bb, tw: twb, tf: tfb };
      if (hEndParsed > 0) { resB.hEnd = hEndParsed; }
      return resB;
    }
    if (/^[ØΦφ]|^PIPE|^P\d/.test(up)) {
      var dp = toM(nums[0], false);
      if (nums.length >= 2) {
        return { type: "pipe", d: dp, t: Math.min(dp * 0.45, toM(nums[1], true)) };
      }
      return { type: "circle", d: dp };
    }
    var h = toM(nums[0], false);
    var b = nums.length >= 2 ? toM(nums[1], false) : Math.max(0.15, h * 0.45);
    var tw = nums.length >= 3 ? toM(nums[2], true) : 0.008;
    var tf = nums.length >= 4 ? toM(nums[3], true) : 0.012;
    var resI = { type: "I", h: h, b: b, tw: tw, tf: tf };
    if (hEndParsed > 0) { resI.hEnd = hEndParsed; }
    return resI;
  }

  function flipTaperEnds(sec) {
    if (!sec || !isTaperedSecUI(sec)) { return sec; }
    var out = Object.assign({}, sec);
    out.h = Number(sec.hEnd);
    out.hEnd = Number(sec.h);
    return out;
  }

  function windHeightFactorPortal(z, roughness) {
    if (global.FrameLoadCases && typeof global.FrameLoadCases.windHeightFactor === "function") {
      return global.FrameLoadCases.windHeightFactor(z, roughness);
    }
    var cat = String(roughness || "B").toUpperCase();
    var tbl = {
      A: { c: 1.284, alpha: 0.24, zMin: 5,  zMax: 300 },
      B: { c: 1.000, alpha: 0.30, zMin: 10, zMax: 350 },
      C: { c: 0.544, alpha: 0.44, zMin: 15, zMax: 450 },
      D: { c: 0.262, alpha: 0.60, zMin: 30, zMax: 550 }
    }[cat] || { c: 1.000, alpha: 0.30, zMin: 10, zMax: 350 };
    var zz = Math.max(tbl.zMin, Math.min(tbl.zMax, Number(z) || 0));
    return tbl.c * Math.pow(zz / 10.0, tbl.alpha);
  }

  function snowSlopeFactorPortal(slope) {
    var deg = Math.atan(Math.max(0, slope || 0)) * 180 / Math.PI;
    if (deg <= 25) { return 1.0; }
    if (deg >= 50) { return 0.0; }
    return (50 - deg) / 25;
  }

  function getCraneLibUI() {
    if (global.FrameCraneLibrary) { return global.FrameCraneLibrary; }
    if (typeof require === "function") {
      try { return require("./crane_library.js"); } catch (e) {}
    }
    return null;
  }

  function interpSecAtUI(sec, t) {
    if (!sec) { return null; }
    var out = Object.assign({}, sec);
    if (isTaperedSecUI(sec)) {
      var h0 = Number(sec.h), h1 = Number(sec.hEnd);
      var hAt = h0 + (h1 - h0) * t;
      out.h = hAt;
    }
    return out;
  }

  function makeSplitTaperSegUI(sec, t0, t1) {
    if (!sec) { return null; }
    var out = Object.assign({}, sec);
    if (isTaperedSecUI(sec)) {
      var h0 = Number(sec.h), h1 = Number(sec.hEnd);
      out.h = Math.round((h0 + (h1 - h0) * t0) * 1e5) / 1e5;
      out.hEnd = Math.round((h0 + (h1 - h0) * t1) * 1e5) / 1e5;
      if (Math.abs(out.h - out.hEnd) < 1e-4) { delete out.hEnd; }
    }
    return out;
  }

  function parseCraneSpanIndices(raw, nSpans) {
    var total = Math.max(1, parseInt(nSpans, 10) || 1);
    var s = String(raw == null ? "all" : raw).trim().toLowerCase();
    if (!s || s === "all" || s === "全部" || s === "*") {
      var all = [];
      for (var i = 0; i < total; i++) { all.push(i); }
      return all;
    }
    var seen = {}, out = [];
    s.split(/[,，;\s]+/).forEach(function (tok) {
      var idx = parseInt(tok, 10) - 1;
      if (isFinite(idx) && idx >= 0 && idx < total && !seen[idx]) {
        seen[idx] = true;
        out.push(idx);
      }
    });
    if (!out.length) {
      for (var j = 0; j < total; j++) { out.push(j); }
    }
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  function calcCorbelYSumFallback(baySpacing, nCranes, K, dMin, mode, wheelCount) {
    var L = Math.max(1.0, Number(baySpacing) || 6.0);
    var nc = Number(nCranes) >= 2 ? 2 : 1;
    var kw = Math.max(0.5, Number(K) || 2.45);
    var d = Math.max(0.4, Number(dMin) || 1.0);
    var perSide = (Number(wheelCount) === 8) ? 4 : 2;
    var sub = Math.min(1.0, kw * 0.2);
    var single = perSide === 4 ? [0, sub, kw - sub, kw] : [0, kw];
    var offsets = single.slice();
    if (nc === 2) {
      for (var i = 0; i < single.length; i++) { offsets.push(kw + d + single[i]); }
    }
    var isEnd = (mode === "end");
    var best = 0;
    for (var pi = 0; pi < offsets.length; pi++) {
      var xLead = -offsets[pi], sum = 0;
      for (var j = 0; j < offsets.length; j++) {
        var x = xLead + offsets[j];
        if (isEnd) {
          if (x >= -1e-7 && x <= L + 1e-7) { sum += Math.max(0, 1 - Math.max(0, Math.min(L, x)) / L); }
        } else {
          if (x > -L + 1e-7 && x < L - 1e-7) { sum += Math.max(0, 1 - Math.abs(x) / L); }
        }
      }
      if (sum > best) { best = sum; }
    }
    return best;
  }

  function getPortalEdgeAxisShift(p, colSecObj) {
    var mode = (p && p.colAlignMode) ? String(p.colAlignMode) : "outer_flush";
    var sec = colSecObj || parsePortalSection(p && p.colSecStr, { type: "I", h: 0.50, b: 0.25, tw: 0.008, tf: 0.014 });
    var hBot = Math.max(0.10, Number(sec.h || sec.d || 0.50));
    var offsetMm = Math.max(0, numVal(p && p.colOuterOffsetMm, 200));
    var offsetM = offsetMm / 1000;
    var inwardShift = 0;
    var outerFromAxis = 0;
    if (mode === "bot_center") {
      inwardShift = 0;
      outerFromAxis = 0.5 * hBot;
    } else if (mode === "outer_offset") {
      inwardShift = 0.5 * hBot - offsetM;
      outerFromAxis = offsetM;
    } else {
      mode = "outer_flush";
      inwardShift = 0.5 * hBot;
      outerFromAxis = 0;
    }
    return {
      mode: mode,
      offsetMm: mode === "outer_offset" ? offsetMm : 0,
      hBot: hBot,
      inwardShift: inwardShift,
      outerFromAxis: outerFromAxis
    };
  }

  function getPortalCraneSummary(p, portalMeta) {
    var meta = portalMeta || getPortalMeta(p);
    var enabled = !!p.hasCrane;
    var nSpans = meta.spans.length;
    var spanIndices = parseCraneSpanIndices(p.craneSpans, nSpans);
    var isSuspended = !!p.craneIsSuspended;
    var colMode = (p.craneColMode === "stepped" && !isSuspended) ? "stepped" : "corbel";
    var bayLen = Math.max(2.0, numVal(p.baySpacing, 6.0));
    var eaveH = meta.eaveH;
    var baseElev = isFinite(Number(meta.baseElev)) ? Number(meta.baseElev) : 0;
    var railTopH = Math.max(2.0, numVal(p.craneRailTopH, Math.min(4.8, eaveH - 1.5)));
    var craneBeamH = Math.max(0.25, numVal(p.craneBeamH, 0.60));
    var railH = Math.max(0.05, numVal(p.craneRailH, 0.134));
    var rawCorbelH = railTopH - craneBeamH - railH;
    var corbelH = Math.max(baseElev + 1.0, Math.min(eaveH - 0.5, rawCorbelH));
    var Hcrane = Math.max(0.2, numVal(p.craneHcrane, 1.25));
    var Q = Math.max(0.5, numVal(p.craneQ, 5));
    var clearance = eaveH - (railTopH + Hcrane);
    var defaultTopClearMin = isSuspended ? 0.08 : (Q <= 10 ? 0.15 : (Q <= 20 ? 0.20 : (Q <= 50 ? 0.25 : 0.30)));
    var clearanceMin = Math.max(0.05, numVal(p.craneTopClearMin, defaultTopClearMin));
    var clearanceOk = isSuspended ? (railTopH <= eaveH - 0.1) : (clearance >= clearanceMin - 1e-4);
    var recommendedEaveH = Math.ceil((railTopH + Hcrane + clearanceMin) * 10) / 10;

    var nCranes = numVal(p.craneCount, 1) >= 2 ? 2 : 1;
    var gTrolley = Math.max(0, numVal(p.craneGtrolley, Q <= 50 ? 0.25 * Q : 0.3 * Q));
    var Pmax = Math.max(1, numVal(p.cranePmax, 34.5));
    var Pmin = Math.max(0, numVal(p.cranePmin, 9.8));
    var K = Math.max(0.5, numVal(p.craneWheelK, 2.45));
    var dMin = Math.max(0.4, numVal(p.craneWheelD, 1.0));
    var wheelCount = Number(p.craneWheelCount) === 8 ? 8 : 4;
    var alphaH = p.craneIsHardHook ? 0.20 : Math.max(0.05, Math.min(0.25, numVal(p.craneAlphaH, 0.10)));
    var phiDyn = Math.max(1.0, numVal(p.cranePhiDyn, (p.craneDuty === "A6_A7" || p.craneDuty === "A8") ? 1.10 : 1.05));
    var phiUse = p.cranePhiInFrame ? phiDyn : 1.0;
    var multiFactor = (nCranes >= 2) ? Math.max(0.7, Math.min(1.0, numVal(p.craneMultiFactor, (p.craneDuty === "A6_A7" || p.craneDuty === "A8") ? 0.95 : 0.90))) : 1.0;
    var ecc = Math.max(0, numVal(p.craneEcc, 0.75));
    var beamG = Math.max(0, numVal(p.craneBeamG, 1.40));
    var brakeOn = p.craneBrakeOn !== false;

    // 柱边安全净距校核（吊车端梁外缘至上柱内翼缘净距 = e - h_up/2 - B1 ≥ c_min，c_min 取自吊车样本或手输）
    var endOverhang = Math.max(0.05, numVal(p.craneEndOverhang, isSuspended ? 0.14 : (Q <= 5 ? 0.18 : (Q <= 20 ? 0.26 : 0.33))));
    var defaultSideClearMin = isSuspended ? 0.10 : (Q <= 10 ? 0.10 : (Q <= 20 ? 0.13 : (Q <= 50 ? 0.17 : 0.23)));
    var sideClearMin = Math.max(0.05, numVal(p.craneSideClearMin, defaultSideClearMin));
    var colSecObjC = parsePortalSection(p.colSecStr, { type: "I", h: 0.50, b: 0.25, tw: 0.008, tf: 0.014 });
    var upColSecObjC = parsePortalSection(p.upperColSecStr, { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 });
    var axisShift = getPortalEdgeAxisShift(p, colSecObjC);
    var hLoAtCorbel = isTaperedSecUI(colSecObjC) ? colSecObjC.hEnd : (colSecObjC.h || colSecObjC.d || 0.50);
    var hUpAtCorbel = upColSecObjC.h || upColSecObjC.d || 0.35;
    var flushOuter = (colMode === "stepped" && !isSuspended && !!p.steppedColFlushOuter);
    var outerShift = flushOuter ? Math.max(0, 0.5 * (hLoAtCorbel - hUpAtCorbel)) : 0;
    var hUpperAtRail;
    if (colMode === "stepped") {
      hUpperAtRail = Math.max(upColSecObjC.h || upColSecObjC.d || 0.35, upColSecObjC.hEnd || 0);
    } else {
      var h0c = colSecObjC.h || colSecObjC.d || 0.50;
      var h1c = isTaperedSecUI(colSecObjC) ? colSecObjC.hEnd : h0c;
      var tRail = Math.max(0, Math.min(1, (railTopH - baseElev) / Math.max(eaveH - baseElev, 1e-6)));
      var hAtRail = h0c + (h1c - h0c) * tRail;
      hUpperAtRail = Math.max(hAtRail, h1c);
    }
    var effHalfUpper = Math.max(0, 0.5 * hUpperAtRail - outerShift);
    // 边柱内皮至定位轴线距离（随边柱轴线定位方式：外柱皮 / 柱脚中心 / 距外皮xx 实时联动）
    var edgeInnerAtRail;
    if (colMode === "stepped") {
      edgeInnerAtRail = flushOuter
        ? Math.max(0, hUpperAtRail - axisShift.outerFromAxis)
        : Math.max(0, axisShift.inwardShift + 0.5 * hUpperAtRail);
    } else {
      edgeInnerAtRail = (axisShift.mode === "bot_center")
        ? Math.max(0, 0.5 * hUpperAtRail)
        : Math.max(0, hUpperAtRail - axisShift.outerFromAxis);
    }
    var sideClear = isSuspended ? 0.25 : (ecc - edgeInnerAtRail - endOverhang);
    var sideClearOk = isSuspended ? true : (sideClear >= sideClearMin - 1e-4);
    var recommendedEcc = Math.ceil((edgeInnerAtRail + endOverhang + sideClearMin) * 20) / 20;
    var eccEdge = Math.max(0.05, ecc - axisShift.inwardShift);

    var CL = getCraneLibUI();
    var libRec = (CL && p.craneLibId && CL.getCraneById) ? CL.getCraneById(p.craneLibId) : null;
    var yFn = (CL && CL.calcCorbelInfluenceFactor) ? CL.calcCorbelInfluenceFactor : calcCorbelYSumFallback;
    var ySumInt = yFn(bayLen, nCranes, K, dMin, "interior", wheelCount);
    var ySumEnd = yFn(bayLen, nCranes, K, dMin, "end", wheelCount);
    // GB 50009 §6.1.2：单轮横向水平制动力标准值
    var Tk = alphaH * (Q + gTrolley) * 9.81 / 4;

    var DmaxInt = multiFactor * phiUse * Pmax * ySumInt;
    var DminInt = multiFactor * phiUse * Pmin * ySumInt;
    var TmaxInt = multiFactor * Tk * ySumInt;
    var GcbInt = beamG * bayLen;

    var DmaxEnd = multiFactor * phiUse * Pmax * ySumEnd;
    var DminEnd = multiFactor * phiUse * Pmin * ySumEnd;
    var TmaxEnd = multiFactor * Tk * ySumEnd;
    var GcbEnd = beamG * 0.5 * bayLen;

    return {
      enabled: enabled, spanIndices: spanIndices, isSuspended: isSuspended, colMode: colMode,
      railTopH: railTopH, craneBeamH: craneBeamH, railH: railH, corbelH: corbelH, rawCorbelH: rawCorbelH,
      Hcrane: Hcrane, clearance: clearance, clearanceMin: clearanceMin, clearanceOk: clearanceOk,
      recommendedEaveH: recommendedEaveH,
      nCranes: nCranes, Q: Q, gTrolley: gTrolley, Pmax: Pmax, Pmin: Pmin, K: K, dMin: dMin,
      wheelCount: wheelCount, alphaH: alphaH, phiDyn: phiDyn, phiUse: phiUse, multiFactor: multiFactor,
      ecc: ecc, beamG: beamG, brakeOn: brakeOn, bayLen: bayLen,
      ySumInt: ySumInt, ySumEnd: ySumEnd, Tk: Tk,
      DmaxInt: DmaxInt, DminInt: DminInt, TmaxInt: TmaxInt, GcbInt: GcbInt,
      DmaxEnd: DmaxEnd, DminEnd: DminEnd, TmaxEnd: TmaxEnd, GcbEnd: GcbEnd,
      endOverhang: endOverhang, hUpperAtRail: hUpperAtRail,
      hLoAtCorbel: hLoAtCorbel, hUpAtCorbel: hUpAtCorbel,
      flushOuter: flushOuter, outerShift: outerShift,
      axisShift: axisShift, edgeInnerAtRail: edgeInnerAtRail, eccEdge: eccEdge,
      craneLibId: p.craneLibId || "",
      craneModel: libRec ? libRec.model : "",
      craneSeries: libRec ? libRec.series : (p.craneSeries || ""),
      craneVendor: libRec ? libRec.vendorName : "",
      craneSpanLk: libRec ? libRec.S : null,
      sideClear: sideClear, sideClearMin: sideClearMin, sideClearOk: sideClearOk,
      recommendedEcc: recommendedEcc,
      allClearanceOk: clearanceOk && sideClearOk,
      zArm: craneBeamH + railH
    };
  }

  function estimateCraneBeamHFromAtlasUI(Q, baySpacingM) {
    if (global.FramePortalJoint && typeof global.FramePortalJoint.estimateCraneGirderFromAtlas === "function") {
      return global.FramePortalJoint.estimateCraneGirderFromAtlas(Q, baySpacingM);
    }
    var list = (global.FramePkpmSteelToolbox && Array.isArray(global.FramePkpmSteelToolbox.CRANE_ATLAS_PRESETS))
      ? global.FramePkpmSteelToolbox.CRANE_ATLAS_PRESETS
      : [
          { span: 6.0, Q: 5, hw: 476, tt: 12, tb: 12, hRail: 100 },
          { span: 6.0, Q: 10, hw: 600, tt: 12, tb: 12, hRail: 100 },
          { span: 6.0, Q: 16, hw: 760, tt: 14, tb: 14, hRail: 100 },
          { span: 6.0, Q: 20, hw: 800, tt: 16, tb: 14, hRail: 120 },
          { span: 6.0, Q: 32, hw: 900, tt: 18, tb: 16, hRail: 120 },
          { span: 7.5, Q: 10, hw: 700, tt: 12, tb: 12, hRail: 100 },
          { span: 7.5, Q: 16, hw: 850, tt: 14, tb: 14, hRail: 100 },
          { span: 7.5, Q: 20, hw: 900, tt: 16, tb: 14, hRail: 120 },
          { span: 9.0, Q: 10, hw: 850, tt: 14, tb: 12, hRail: 100 },
          { span: 9.0, Q: 16, hw: 1000, tt: 16, tb: 14, hRail: 100 },
          { span: 9.0, Q: 20, hw: 1050, tt: 16, tb: 16, hRail: 120 },
          { span: 12.0, Q: 10, hw: 1050, tt: 14, tb: 14, hRail: 100 },
          { span: 12.0, Q: 16, hw: 1200, tt: 16, tb: 16, hRail: 120 },
          { span: 12.0, Q: 20, hw: 1300, tt: 18, tb: 16, hRail: 120 }
        ];
    var qVal = Math.max(1, numVal(Q, 10));
    var spVal = Math.max(3, numVal(baySpacingM, 6.0));
    var stdSp = [6.0, 7.5, 9.0, 12.0];
    var bestSp = stdSp[0], minD = Infinity;
    stdSp.forEach(function (sp) { var d = Math.abs(sp - spVal); if (d < minD) { minD = d; bestSp = sp; } });
    var pool = list.filter(function (it) { return Math.abs(it.span - bestSp) < 0.1; }).sort(function (a, b) { return a.Q - b.Q; });
    var picked = pool.find(function (it) { return it.Q >= qVal - 0.1; }) || pool[pool.length - 1] || list[0];
    return { H: picked.hw + picked.tt + picked.tb, hRail: picked.hRail || 120 };
  }

  function applyPortalCraneDefaults(p) {
    if (!p) { return p; }
    p.hasCrane = true;
    p.outerSupport = "fixed";
    if (!p.innerRocker) { p.innerSupport = "fixed"; }
    if (!p.craneIsSuspended) {
      p.craneColMode = "stepped";
      p.colSecStr = "H600×250×10×14";
      p.upperColSecStr = "H350×200×8×12";
      if (!p.innerRocker) { p.midColSecStr = "H600×250×10×14"; }
      p.upperMidColSecStr = "H350×200×8×12";
      p.steppedColFlushOuter = true;
      var estB = estimateCraneBeamHFromAtlasUI(p.craneQ, p.baySpacing);
      if (estB && estB.H > 200) {
        p.craneBeamH = Math.round((estB.H / 1000) * 1000) / 1000;
      }
    }
    var pmInit = getPortalMeta(p);
    if (p.craneRailTopH >= pmInit.eaveH - 0.8) {
      p.craneRailTopH = Math.max(2.5, Math.round((pmInit.eaveH - 1.6) * 10) / 10);
    }
    return p;
  }

  function getPortalMeta(p) {
    var rawSpans = p.spans != null ? p.spans : (p.span != null ? String(p.span) : "18, 18");
    var spans = parseSpansList(rawSpans, [18, 18]).slice(0, 8);
    var totalL = spans.reduce(function (s, v) { return s + v; }, 0);
    var roofType = p.roofType || "double";
    var eaveH = Math.max(2.5, numVal(p.eaveH, 6.5));
    var baseElev = Math.max(-5.0, Math.min(2.0, numVal(p.baseElev, 0)));
    var colH = Math.max(0.5, eaveH - baseElev);
    var slp = Math.max(0, Math.min(0.5, numVal(p.slope, 0.05)));
    var maxSpan = Math.max.apply(null, spans);
    var ridgeH = roofType === "single"
      ? eaveH + totalL * slp
      : (roofType === "multiDouble" ? eaveH + (totalL / 2) * slp : eaveH + (maxSpan / 2) * slp);
    var alphaDeg = Math.atan(slp) * 180 / Math.PI;
    var muZ = windHeightFactorPortal(0.5 * (eaveH + ridgeH), p.windRoughness || "B");
    var muSlope = snowSlopeFactorPortal(slp);
    return {
      spans: spans, totalL: totalL, roofType: roofType, eaveH: eaveH, baseElev: baseElev, colH: colH, slope: slp,
      ridgeH: ridgeH, alphaDeg: alphaDeg, muZ: muZ, muSlope: muSlope,
      isMultiSpan: spans.length >= 2,
      hasValley: roofType === "double" && spans.length >= 2
    };
  }

  function buildTemplateGeometry(type, p) {
    var nodes = []; // { x, y, z, bc }
    var members = []; // { a, b, role, ... }
    var areas = []; // { ids: [a,b,c,d], role }
    var is3d = false;
    var portalMeta = null;

    function addN(x, y, z, bc) {
      for (var i = 0; i < nodes.length; i++) {
        var q = nodes[i];
        if (Math.abs(q.x - x) < 1e-4 && Math.abs(q.y - y) < 1e-4 && Math.abs(q.z - z) < 1e-4) {
          if (bc) { q.bc = bc; }
          return i;
        }
      }
      nodes.push({ x: x, y: y, z: z, bc: bc || null });
      return nodes.length - 1;
    }
    function addM(a, b, role, extra) {
      if (a === b) { return null; }
      for (var i = 0; i < members.length; i++) {
        var m = members[i];
        if ((m.a === a && m.b === b) || (m.a === b && m.b === a)) { return m; }
      }
      var rec = Object.assign({ a: a, b: b, role: role || "beam" }, extra || {});
      members.push(rec);
      return rec;
    }

    if (type === "portal") {
      portalMeta = getPortalMeta(p);
      var spans = portalMeta.spans;
      var totalL = portalMeta.totalL;
      var roofType = portalMeta.roofType;
      var H = portalMeta.eaveH;
      var slp = portalMeta.slope;
      var S = Math.max(2, numVal(p.baySpacing, 6));
      var nBay = Math.max(1, Math.min(12, parseInt(p.baysY, 10) || 1));
      is3d = nBay > 1;
      var outerSup = p.outerSupport || p.support || "pin";
      var innerSup = p.innerSupport || "pin";
      var bcPin = is3d ? { ux: true, uy: true, uz: true } : { ux: true, uz: true };
      var bcFix = is3d ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } : { ux: true, uz: true, ry: true };
      var bcOuter = outerSup === "fixed" ? bcFix : bcPin;
      var bcInner = (p.innerRocker || innerSup !== "fixed") ? bcPin : bcFix;

      var xs = [0];
      spans.forEach(function (w) { xs.push(xs[xs.length - 1] + w); });
      var haunchOn = !!p.haunchApprox;
      var haunchLenCfg = Math.max(0.5, numVal(p.haunchLen, 1.8));
      var segModeRaw = parseInt(p.beamSegMode, 10);
      var beamSegMode = haunchOn ? 1 : ((segModeRaw === 1 || segModeRaw === 2 || segModeRaw === 3) ? segModeRaw : 3);
      var pBmSeg1 = parsePortalSection(p.beamSeg1SecStr || p.beamSecStr, { type: "I", h: 0.60, hEnd: 0.35, b: 0.22, tw: 0.008, tf: 0.012 });
      var pBmSeg2 = parsePortalSection(p.beamSeg2SecStr, { type: "I", h: 0.35, b: 0.22, tw: 0.008, tf: 0.012 });
      var pBmSeg3 = parsePortalSection(p.beamSeg3SecStr, { type: "I", h: 0.35, hEnd: 0.45, b: 0.22, tw: 0.008, tf: 0.012 });
      var pBmSingle = parsePortalSection(p.beamSecStr, { type: "I", h: 0.60, hEnd: 0.35, b: 0.22, tw: 0.008, tf: 0.012 });
      var seg1LenCfg = Math.max(0.5, numVal(p.beamSeg1Len, 3.0));
      var seg3LenCfg = Math.max(0.5, numVal(p.beamSeg3Len, 2.5));

      function cloneSecUI(sc) {
        return sc ? Object.assign({}, sc) : null;
      }

      function roofZAt(x) {
        if (roofType === "single") { return H + x * slp; }
        if (roofType === "multiDouble") { return H + Math.min(x, totalL - x) * slp; }
        // double: per-span gable
        for (var si = 0; si < spans.length; si++) {
          var xa = xs[si], xb = xs[si + 1];
          if (x >= xa - 1e-6 && x <= xb + 1e-6) {
            var xm = 0.5 * (xa + xb);
            return H + Math.min(x - xa, xb - x) * slp;
          }
        }
        return H;
      }

      // 构建一榀门刚斜梁坡段（从左 (x0,z0) -> 右 (x1,z1)），按 PKPM STS 常规 2~3 段切分（近柱变截面 + 中间等截面 + 跨中/屋脊变或等截面）
      function addRafterSlope(y, fi, x0, z0, x1, z1, slopeMeta) {
        var dxS = x1 - x0, dzS = z1 - z0;
        var lenS = Math.hypot(dxS, dzS);
        var isDown = (slopeMeta.slopeDir === "down");
        var pts = [{ x: x0, z: z0 }, { x: x1, z: z1 }];
        var segDefs = []; // 与 pts 区间一一对应：{ role, sec, segIdx, segKind }

        if (haunchOn && lenS > 1.8) {
          // 兼容旧版加腋近似开关（仅历史脚本使用）
          var hl = Math.min(haunchLenCfg, lenS * 0.35);
          var t0 = hl / lenS;
          var lowStart = slopeMeta.haunchStart;
          var lowEnd = slopeMeta.haunchEnd;
          var newPts = [{ x: x0, z: z0 }];
          if (lowStart) { newPts.push({ x: x0 + dxS * t0, z: z0 + dzS * t0 }); }
          if (lowEnd) { newPts.push({ x: x1 - dxS * t0, z: z1 - dzS * t0 }); }
          newPts.push({ x: x1, z: z1 });
          pts = newPts;
          for (var hk = 0; hk < pts.length - 1; hk++) {
            var isHaunchSeg = (hk === 0 && lowStart) || (hk === pts.length - 2 && lowEnd);
            segDefs.push({
              role: isHaunchSeg ? "haunch" : "rafter",
              sec: isHaunchSeg ? null : cloneSecUI(isDown ? flipTaperEnds(pBmSingle) : pBmSingle),
              segIdx: hk,
              segKind: isHaunchSeg ? "haunch" : "single"
            });
          }
        } else if (beamSegMode === 3 && lenS > 2.4) {
          // PKPM 经典 3 段：近柱变截面 -> 中间等截面 -> 跨中/屋脊段（右坡自动镜像对称）
          var l1 = seg1LenCfg, l3 = seg3LenCfg;
          if (l1 + l3 > lenS * 0.78) {
            var scLen = (lenS * 0.75) / Math.max(l1 + l3, 1e-6);
            l1 *= scLen; l3 *= scLen;
          }
          var tA = (isDown ? l3 : l1) / lenS;
          var tB = 1.0 - (isDown ? l1 : l3) / lenS;
          pts = [
            { x: x0, z: z0 },
            { x: x0 + dxS * tA, z: z0 + dzS * tA },
            { x: x0 + dxS * tB, z: z0 + dzS * tB },
            { x: x1, z: z1 }
          ];
          if (!isDown) {
            segDefs = [
              { role: "rafter", sec: cloneSecUI(pBmSeg1), segIdx: 0, segKind: "eave" },
              { role: "rafter", sec: cloneSecUI(pBmSeg2), segIdx: 1, segKind: "mid" },
              { role: "rafter", sec: cloneSecUI(pBmSeg3), segIdx: 2, segKind: "ridge" }
            ];
          } else {
            segDefs = [
              { role: "rafter", sec: cloneSecUI(flipTaperEnds(pBmSeg3)), segIdx: 0, segKind: "ridge" },
              { role: "rafter", sec: cloneSecUI(pBmSeg2), segIdx: 1, segKind: "mid" },
              { role: "rafter", sec: cloneSecUI(flipTaperEnds(pBmSeg1)), segIdx: 2, segKind: "eave" }
            ];
          }
        } else if (beamSegMode === 2 && lenS > 1.8) {
          // PKPM 2 段：近柱变截面 -> 其余等截面（右坡自动镜像对称）
          var l1_2 = Math.min(seg1LenCfg, lenS * 0.55);
          var tSplit = isDown ? (1.0 - l1_2 / lenS) : (l1_2 / lenS);
          pts = [
            { x: x0, z: z0 },
            { x: x0 + dxS * tSplit, z: z0 + dzS * tSplit },
            { x: x1, z: z1 }
          ];
          if (!isDown) {
            segDefs = [
              { role: "rafter", sec: cloneSecUI(pBmSeg1), segIdx: 0, segKind: "eave" },
              { role: "rafter", sec: cloneSecUI(pBmSeg2), segIdx: 1, segKind: "mid" }
            ];
          } else {
            segDefs = [
              { role: "rafter", sec: cloneSecUI(pBmSeg2), segIdx: 0, segKind: "mid" },
              { role: "rafter", sec: cloneSecUI(flipTaperEnds(pBmSeg1)), segIdx: 1, segKind: "eave" }
            ];
          }
        } else {
          // 1 段整坡
          segDefs = [
            { role: "rafter", sec: cloneSecUI(isDown ? flipTaperEnds(pBmSingle) : pBmSingle), segIdx: 0, segKind: "single" }
          ];
        }

        for (var k = 0; k < pts.length - 1; k++) {
          var pA = pts[k], pB = pts[k + 1];
          var sd = segDefs[k];
          var na = addN(pA.x, y, pA.z, null);
          var nb = addN(pB.x, y, pB.z, null);
          addM(na, nb, sd.role, {
            frameIdx: fi,
            spanIdx: slopeMeta.spanIdx,
            slopeIdx: slopeMeta.slopeIdx,
            slopeDir: slopeMeta.slopeDir, // "up" (左升右高) | "down" (左高右低)
            segIdx: sd.segIdx,
            segKind: sd.segKind,
            sec: sd.sec,
            slopeX0: x0, slopeX1: x1,
            segX0: pA.x, segX1: pB.x,
            isFirstWindwardLeft: !!slopeMeta.isFirstWindwardLeft,
            isFirstWindwardRight: !!slopeMeta.isFirstWindwardRight,
            valleyLeftX: slopeMeta.valleyLeftX,
            valleyRightX: slopeMeta.valleyRightX,
            slopeLenH: Math.abs(dxS)
          });
        }
      }

      var fCount = is3d ? (nBay + 1) : 1;
      var frames = [];
      // 吊车参数与受牛腿影响的柱列（非悬挂式）
      var craneInfo = getPortalCraneSummary(p, portalMeta);
      var colCraneMap = {}; // ci -> { hasLeft, hasRight, leftSpanIdx, rightSpanIdx }
      if (craneInfo.enabled && !craneInfo.isSuspended) {
        craneInfo.spanIndices.forEach(function (si) {
          var cL = si, cR = si + 1;
          colCraneMap[cL] = colCraneMap[cL] || { hasLeft: false, hasRight: false, leftSpanIdx: -1, rightSpanIdx: -1 };
          colCraneMap[cL].hasRight = true; colCraneMap[cL].rightSpanIdx = si;
          colCraneMap[cR] = colCraneMap[cR] || { hasLeft: false, hasRight: false, leftSpanIdx: -1, rightSpanIdx: -1 };
          colCraneMap[cR].hasLeft = true; colCraneMap[cR].leftSpanIdx = si;
        });
      }
      var pColBaseSec = parsePortalSection(p.colSecStr, { type: "I", h: 0.50, b: 0.25, tw: 0.008, tf: 0.014 });
      var pMidBaseSec = parsePortalSection(p.midColSecStr, { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 });
      var pUpperColSec = parsePortalSection(p.upperColSecStr, { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 });
      var pUpperMidColSec = parsePortalSection(p.upperMidColSecStr || p.upperColSecStr, { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 });
      var edgeAxisShift = getPortalEdgeAxisShift(p, pColBaseSec);
      var archXs = xs.slice(); // 建筑定位轴线坐标 (m)
      var colBaseXs = archXs.map(function (ax, ci) {
        if (ci === 0) { return ax + edgeAxisShift.inwardShift; }
        if (ci === archXs.length - 1 && archXs.length > 1) { return ax - edgeAxisShift.inwardShift; }
        return ax;
      });
      portalMeta.archColXs = archXs.slice();
      portalMeta.colBaseXs = colBaseXs.slice();
      portalMeta.modelColAlignMode = edgeAxisShift.mode;
      portalMeta.modelColOuterOffsetMm = edgeAxisShift.offsetMm;
      portalMeta.edgeInwardShift = edgeAxisShift.inwardShift;
      portalMeta.baySpacing = S;
      portalMeta.crane = craneInfo;
      portalMeta.corbels = [];
      portalMeta.suspensions = [];

      for (var fi = 0; fi < fCount; fi++) {
        var y = fi * S;
        var colTopIds = [];
        var colTopXs = [];
        var colTopZs = [];
        var colBotIds = [];
        var ridgeIds = [];
        var valleyIds = [];
        var isEndFrame = is3d && (fi === 0 || fi === fCount - 1);
        // 边柱与跨间中柱（默认外柱皮定位时，边柱实际计算轴线向跨内偏移 hBot/2）
        for (var ci = 0; ci < archXs.length; ci++) {
          var xArch = archXs[ci];
          var x = colBaseXs[ci];
          var isOuter = (ci === 0 || ci === archXs.length - 1);
          var zTop = roofZAt(xArch);
          var cRole = isOuter ? "colOuter" : (p.innerRocker ? "colRocker" : "colInner");
          var cc = colCraneMap[ci];
          var zBase = isFinite(Number(portalMeta.baseElev)) ? Number(portalMeta.baseElev) : 0;
          var canSplitCorbel = !!(cc && !p.innerRocker && craneInfo.corbelH > zBase + 0.5 && craneInfo.corbelH < zTop - 0.4);
          var dxOut = 0;
          if (canSplitCorbel && isOuter && craneInfo.flushOuter && craneInfo.outerShift > 1e-6) {
            dxOut = (ci === 0) ? -craneInfo.outerShift : craneInfo.outerShift;
          }
          var xTop = x + dxOut;
          var nBot = addN(x, y, zBase, isOuter ? bcOuter : bcInner);
          var nTop = addN(xTop, y, zTop, null);
          if (canSplitCorbel) {
            var zCor = craneInfo.corbelH;
            var nCor = addN(x, y, zCor, null);
            var baseColSec = isOuter ? pColBaseSec : pMidBaseSec;
            var tCor = (zCor - zBase) / Math.max(zTop - zBase, 1e-6);
            var loSec, upSec;
            if (craneInfo.colMode === "stepped") {
              loSec = cloneSecUI(baseColSec);
              upSec = cloneSecUI(isOuter ? pUpperColSec : pUpperMidColSec);
            } else {
              loSec = makeSplitTaperSegUI(baseColSec, 0, tCor);
              upSec = makeSplitTaperSegUI(baseColSec, tCor, 1);
            }
            addM(nBot, nCor, cRole, {
              frameIdx: fi, isOuter: isOuter,
              wallSide: ci === 0 ? "L" : (ci === archXs.length - 1 ? "R" : null),
              rocker: false, colSeg: "lower", sec: loSec,
              isStepped: craneInfo.colMode === "stepped"
            });
            addM(nCor, nTop, cRole, {
              frameIdx: fi, isOuter: isOuter,
              wallSide: ci === 0 ? "L" : (ci === archXs.length - 1 ? "R" : null),
              rocker: false, colSeg: "upper", sec: upSec,
              isStepped: craneInfo.colMode === "stepped",
              ecc: Math.abs(dxOut) > 1e-6 ? { dxA: dxOut, dyA: 0, dzA: 0, dxB: 0, dyB: 0, dzB: 0 } : null
            });
            portalMeta.corbels.push({
              nodeIdx: nCor, frameIdx: fi, colIdx: ci, x: x, xArch: xArch, y: y, z: zCor,
              isOuter: isOuter,
              side: ci === 0 ? "L" : (ci === archXs.length - 1 ? "R" : "M"),
              hasLeft: !!cc.hasLeft, hasRight: !!cc.hasRight,
              leftSpanIdx: cc.leftSpanIdx, rightSpanIdx: cc.rightSpanIdx,
              isEndFrame: isEndFrame
            });
          } else {
            addM(nBot, nTop, cRole, {
              frameIdx: fi,
              isOuter: isOuter,
              wallSide: ci === 0 ? "L" : (ci === archXs.length - 1 ? "R" : null),
              rocker: !isOuter && !!p.innerRocker,
              releaseA: !isOuter && !!p.innerRocker,
              releaseB: !isOuter && !!p.innerRocker
            });
          }
          colBotIds.push(nBot);
          colTopIds.push(nTop);
          colTopXs.push(xTop);
          colTopZs.push(zTop);
          if (!isOuter && roofType === "double") { valleyIds.push(nTop); }
        }
        // 悬挂式吊车（LX 系列）：记录各布置跨左右柱顶悬挂点
        if (craneInfo.enabled && craneInfo.isSuspended) {
          craneInfo.spanIndices.forEach(function (si) {
            if (colTopIds[si] != null && colTopIds[si + 1] != null) {
              portalMeta.suspensions.push({
                frameIdx: fi, spanIdx: si, isEndFrame: isEndFrame,
                leftNodeIdx: colTopIds[si], rightNodeIdx: colTopIds[si + 1],
                xL: xs[si], xR: xs[si + 1], y: y,
                zL: roofZAt(xs[si]), zR: roofZAt(xs[si + 1])
              });
            }
          });
        }

        // 屋面斜梁坡段（边柱外皮平齐时，梁端节点自动随上柱柱顶外移并保持檐口标高）
        var slopeIdxSeq = 0;
        if (roofType === "double") {
          for (var si = 0; si < spans.length; si++) {
            var xa = colTopXs[si], xb = colTopXs[si + 1], xm = 0.5 * (xs[si] + xs[si + 1]);
            var za = colTopZs[si], zb = colTopZs[si + 1];
            var zm = H + 0.5 * spans[si] * slp;
            var nPeak = addN(xm, y, zm, null);
            ridgeIds.push(nPeak);
            // 左坡 (xa -> xm)
            addRafterSlope(y, fi, xa, za, xm, zm, {
              spanIdx: si, slopeIdx: slopeIdxSeq++, slopeDir: "up",
              haunchStart: true, haunchEnd: false,
              isFirstWindwardLeft: (si === 0),
              isFirstWindwardRight: false,
              valleyLeftX: (si > 0) ? xa : null,
              valleyRightX: null
            });
            // 右坡 (xm -> xb)
            addRafterSlope(y, fi, xm, zm, xb, zb, {
              spanIdx: si, slopeIdx: slopeIdxSeq++, slopeDir: "down",
              haunchStart: false, haunchEnd: true,
              isFirstWindwardLeft: false,
              isFirstWindwardRight: (si === spans.length - 1),
              valleyLeftX: null,
              valleyRightX: (si < spans.length - 1) ? xb : null
            });
            // 单跨勾选「跨中摇摆柱」时在屋脊处增设摇摆柱
            if (spans.length === 1 && p.midCol) {
              var nBM = addN(xm, y, isFinite(Number(portalMeta.baseElev)) ? Number(portalMeta.baseElev) : 0, bcPin);
              addM(nBM, nPeak, "colRocker", { frameIdx: fi, isOuter: false, rocker: true, releaseA: true, releaseB: true });
            }
          }
        } else if (roofType === "single") {
          for (var si2 = 0; si2 < spans.length; si2++) {
            var sx0 = colTopXs[si2], sx1 = colTopXs[si2 + 1];
            var sz0 = colTopZs[si2], sz1 = colTopZs[si2 + 1];
            addRafterSlope(y, fi, sx0, sz0, sx1, sz1, {
              spanIdx: si2, slopeIdx: slopeIdxSeq++, slopeDir: "up",
              haunchStart: (si2 === 0), haunchEnd: (si2 === spans.length - 1),
              isFirstWindwardLeft: (si2 === 0),
              isFirstWindwardRight: false,
              valleyLeftX: null, valleyRightX: null
            });
          }
        } else {
          // multiDouble: 单一大双坡，在 x = totalL/2 设唯一屋脊；按各柱位与屋脊拆分坡段
          var xPeak = 0.5 * totalL, zPeak = H + xPeak * slp;
          var nPeakM = addN(xPeak, y, zPeak, null);
          ridgeIds.push(nPeakM);
          var leftPts = [];
          var rightPts = [{ x: xPeak, z: zPeak }];
          for (var ciM = 0; ciM < xs.length; ciM++) {
            if (xs[ciM] < xPeak - 1e-4) { leftPts.push({ x: colTopXs[ciM], z: colTopZs[ciM] }); }
            else if (xs[ciM] > xPeak + 1e-4) { rightPts.push({ x: colTopXs[ciM], z: colTopZs[ciM] }); }
          }
          leftPts.push({ x: xPeak, z: zPeak });
          for (var li = 0; li < leftPts.length - 1; li++) {
            addRafterSlope(y, fi, leftPts[li].x, leftPts[li].z, leftPts[li + 1].x, leftPts[li + 1].z, {
              spanIdx: li, slopeIdx: slopeIdxSeq++, slopeDir: "up",
              haunchStart: (li === 0), haunchEnd: false,
              isFirstWindwardLeft: (li === 0),
              isFirstWindwardRight: false,
              valleyLeftX: null, valleyRightX: null
            });
          }
          for (var ri = 0; ri < rightPts.length - 1; ri++) {
            addRafterSlope(y, fi, rightPts[ri].x, rightPts[ri].z, rightPts[ri + 1].x, rightPts[ri + 1].z, {
              spanIdx: ri, slopeIdx: slopeIdxSeq++, slopeDir: "down",
              haunchStart: false, haunchEnd: (ri === rightPts.length - 2),
              isFirstWindwardLeft: false,
              isFirstWindwardRight: (ri === rightPts.length - 2),
              valleyLeftX: null, valleyRightX: null
            });
          }
          if (p.midCol && !xs.some(function (vx) { return Math.abs(vx - xPeak) < 1e-4; })) {
            var nBM2 = addN(xPeak, y, isFinite(Number(portalMeta.baseElev)) ? Number(portalMeta.baseElev) : 0, bcPin);
            addM(nBM2, nPeakM, "colRocker", { frameIdx: fi, isOuter: false, rocker: true, releaseA: true, releaseB: true });
          }
        }
        frames.push({ colBotIds: colBotIds, colTopIds: colTopIds, ridgeIds: ridgeIds, valleyIds: valleyIds });
      }

      if (is3d) {
        for (var j = 0; j < frames.length - 1; j++) {
          var fA = frames[j], fB = frames[j + 1];
          // 边柱檐口系杆、屋脊系杆、天沟/中柱系杆
          addM(fA.colTopIds[0], fB.colTopIds[0], "tie", { frameIdx: -1, releaseA: true, releaseB: true });
          addM(fA.colTopIds[fA.colTopIds.length - 1], fB.colTopIds[fB.colTopIds.length - 1], "tie", { frameIdx: -1, releaseA: true, releaseB: true });
          fA.ridgeIds.forEach(function (rid, k) {
            addM(rid, fB.ridgeIds[k], "tie", { frameIdx: -1, releaseA: true, releaseB: true });
          });
          fA.valleyIds.forEach(function (vid, k) {
            addM(vid, fB.valleyIds[k], "tie", { frameIdx: -1, releaseA: true, releaseB: true });
          });
          // 首尾开间柱间交叉支撑（抗纵向水平力）
          if (p.hasBracing && (j === 0 || j === frames.length - 2)) {
            var lastC = fA.colTopIds.length - 1;
            addM(fA.colBotIds[0], fB.colTopIds[0], "brace", { frameIdx: -1, releaseA: true, releaseB: true });
            addM(fA.colTopIds[0], fB.colBotIds[0], "brace", { frameIdx: -1, releaseA: true, releaseB: true });
            addM(fA.colBotIds[lastC], fB.colTopIds[lastC], "brace", { frameIdx: -1, releaseA: true, releaseB: true });
            addM(fA.colTopIds[lastC], fB.colBotIds[lastC], "brace", { frameIdx: -1, releaseA: true, releaseB: true });
          }
        }
      }
    } else if (type === "complex_steel") {
      var dxfMod = global.FrameDXF;
      var dxfTxt = "";
      if (p.dxfSource === "uploaded" && p.dxfCustomText) {
        dxfTxt = p.dxfCustomText;
      } else if (dxfMod && typeof dxfMod.buildTreeBifurcationDXF === "function") {
        dxfTxt = dxfMod.buildTreeBifurcationDXF({
          trunkH: numVal(p.trunkH, 4.2),
          branch1H: numVal(p.branch1H, 3.2),
          branch2H: numVal(p.branch2H, 2.6),
          branch1R: numVal(p.branch1R, 2.8),
          branch2R: numVal(p.branch2R, 5.6),
          nBranch1: parseInt(p.nBranch1, 10) || 4,
          treeUnits: parseInt(p.treeUnits, 10) || 1,
          includeCanopy: p.includeCanopy !== false,
          includeMidRing: !!p.includeMidRing
        });
      }
      var parsed = (dxfMod && typeof dxfMod.parseDXF === "function" && dxfTxt)
        ? dxfMod.parseDXF(dxfTxt, {
            unitMode: p.dxfUnitMode || "auto",
            tol: Math.max(0.002, numVal(p.dxfTolMm, 20) / 1000),
            normalizeBaseZ: p.dxfNormalizeZ !== false,
            centerXY: p.dxfCenterXY !== false
          })
        : { nodes: [], members: [], layers: [], is3D: true, bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0, spanX: 0, spanY: 0, height: 0 }, stats: { rawSegments: 0, nodeCount: 0, memberCount: 0, layerCount: 0, scaleUsed: 1 } };

      is3d = !!parsed.is3D;
      var zMinC = (parsed.bounds && isFinite(parsed.bounds.minZ)) ? parsed.bounds.minZ : 0;
      var zMaxC = (parsed.bounds && isFinite(parsed.bounds.maxZ)) ? parsed.bounds.maxZ : 0;
      var supTol = Math.max(0.01, numVal(p.supportZTol, 0.08));
      var supBc = is3d
        ? (p.supportMode === "pin"
            ? { ux: true, uy: true, uz: true }
            : { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true })
        : (p.supportMode === "pin"
            ? { ux: true, uz: true }
            : { ux: true, uz: true, ry: true });

      var dxfIdToIdx = {};
      var supCount = 0;
      var topNodeIndices = [];
      var topTol = Math.max(0.50, (zMaxC - zMinC) * 0.06);
      (parsed.nodes || []).forEach(function (dn) {
        var isSup = Math.abs((dn.z || 0) - zMinC) <= supTol;
        if (isSup) { supCount++; }
        var idx = addN(dn.x, is3d ? dn.y : 0, dn.z, isSup ? supBc : null);
        dxfIdToIdx[dn.id] = idx;
        if ((zMaxC - zMinC) > 0.2 && (zMaxC - (dn.z || 0)) <= topTol) {
          topNodeIndices.push(idx);
        }
      });

      var layerSecs = p.layerSections || {};
      var layerPins = p.layerPinned || {};
      var defSecC = parsePortalSection(p.defaultSecStr || "Ø273×10", { type: "pipe", d: 0.273, t: 0.010 });
      var rawMemsC = [];
      (parsed.members || []).forEach(function (dm) {
        var ia = dxfIdToIdx[dm.i], ib = dxfIdToIdx[dm.j];
        if (ia == null || ib == null || ia === ib) { return; }
        var ly = String(dm.layer || "0");
        var nA = nodes[ia], nB = nodes[ib];
        var dx = nB.x - nA.x, dy = nB.y - nA.y, dz = nB.z - nA.z;
        var L = Math.hypot(dx, dy, dz) || 1;
        var az = Math.abs(dz / L);
        var roleC = "col";
        if (ly === "TRUNK") { roleC = "col"; }
        else if (ly === "BRANCH_1" || ly === "BRANCH_2") { roleC = "branch"; }
        else if (ly === "ROOF_RING") { roleC = "beam"; }
        else if (ly === "ROOF_TIE") { roleC = "tie"; }
        else { roleC = (az >= 0.707) ? "col" : (az <= 0.15 ? "beam" : "branch"); }
        var secStrL = layerSecs[ly] || p.defaultSecStr || "Ø273×10";
        var secObjL = parsePortalSection(secStrL, defSecC);
        var isPinL = (p.jointMode === "hybrid")
          ? (layerPins[ly] != null ? !!layerPins[ly] : (ly === "ROOF_TIE"))
          : !!layerPins[ly];
        rawMemsC.push({ ia: ia, ib: ib, roleC: roleC, layer: ly, sec: secObjL, releaseA: isPinL, releaseB: isPinL });
      });
      // 安全防机构守卫：若某无支座节点的全部相连杆件均被设为铰接释放，则自动保留其中 1 根杆端刚接，杜绝 BC-03 转动机构
      var nodeInc = {};
      rawMemsC.forEach(function (rm, rIdx) {
        (nodeInc[rm.ia] = nodeInc[rm.ia] || []).push({ rIdx: rIdx, end: "A" });
        (nodeInc[rm.ib] = nodeInc[rm.ib] || []).push({ rIdx: rIdx, end: "B" });
      });
      Object.keys(nodeInc).forEach(function (nk) {
        var idxN = +nk;
        var nd = nodes[idxN];
        if (nd && nd.bc && (nd.bc.rx || nd.bc.ry || nd.bc.rz)) { return; }
        var inc = nodeInc[nk];
        if (!inc || !inc.length) { return; }
        var allRel = inc.every(function (it) {
          var rm = rawMemsC[it.rIdx];
          return it.end === "A" ? rm.releaseA : rm.releaseB;
        });
        if (allRel) {
          // 保留全部连接于该中心/枢纽节点的该端刚接（如屋面中心焊接球/铸钢节点），彻底消除零转动刚度机构
          inc.forEach(function (it) {
            var rm = rawMemsC[it.rIdx];
            if (it.end === "A") { rm.releaseA = false; } else { rm.releaseB = false; }
          });
        }
      });
      rawMemsC.forEach(function (rm) {
        addM(rm.ia, rm.ib, rm.roleC, {
          layer: rm.layer,
          sec: rm.sec,
          releaseA: rm.releaseA,
          releaseB: rm.releaseB
        });
      });

      var complexMeta = {
        dxfText: dxfTxt,
        fileName: p.dxfFileName || "二阶树形分叉钢结构(默认).dxf",
        source: p.dxfSource || "builtin_tree",
        bounds: parsed.bounds,
        layers: parsed.layers || [],
        stats: parsed.stats || {},
        supportCount: supCount,
        topNodeIndices: topNodeIndices
      };
      return { nodes: nodes, members: members, areas: areas, is3d: is3d, portalMeta: null, complexMeta: complexMeta };
    } else if (type === "frame3d") {
      is3d = true;
      var xList = String(p.xSpacings || "6, 6, 6").split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v >= 0.5; });
      var yList = String(p.ySpacings || "6, 4.5, 6").split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v >= 0.5; });
      if (!xList.length) { xList = [6, 6]; }
      if (!yList.length) { yList = [6, 6]; }
      var xs3 = [0], ys3 = [0];
      xList.forEach(function (v) { xs3.push(xs3[xs3.length - 1] + v); });
      yList.forEach(function (v) { ys3.push(ys3[ys3.length - 1] + v); });
      var st = Math.max(1, Math.min(30, parseInt(p.stories, 10) || 4));
      var h13 = Math.max(0.5, numVal(p.firstH, 4.2));
      var sh3 = Math.max(0.5, numVal(p.storyH, 3.6));
      var zs3 = [0];
      for (var zr = 1; zr <= st; zr++) { zs3.push(zs3[zr - 1] + (zr === 1 ? h13 : sh3)); }
      var bc3 = p.support === "pin"
        ? { ux: true, uy: true, uz: true }
        : { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true };
      var grid = [];
      for (var kz = 0; kz <= st; kz++) {
        grid[kz] = [];
        for (var iy = 0; iy < ys3.length; iy++) {
          grid[kz][iy] = [];
          for (var ix = 0; ix < xs3.length; ix++) {
            grid[kz][iy][ix] = addN(xs3[ix], ys3[iy], zs3[kz], kz === 0 ? bc3 : null);
          }
        }
      }
      for (var kz2 = 0; kz2 < st; kz2++) {
        for (var iy2 = 0; iy2 < ys3.length; iy2++) {
          for (var ix2 = 0; ix2 < xs3.length; ix2++) {
            addM(grid[kz2][iy2][ix2], grid[kz2 + 1][iy2][ix2], "col");
          }
        }
      }
      for (var kz3 = 1; kz3 <= st; kz3++) {
        for (var iy3 = 0; iy3 < ys3.length; iy3++) {
          for (var ix3 = 0; ix3 < xs3.length - 1; ix3++) { addM(grid[kz3][iy3][ix3], grid[kz3][iy3][ix3 + 1], "beam"); }
        }
        for (var iy4 = 0; iy4 < ys3.length - 1; iy4++) {
          for (var ix4 = 0; ix4 < xs3.length; ix4++) { addM(grid[kz3][iy4][ix4], grid[kz3][iy4 + 1][ix4], "beam"); }
        }
        if (ui.tplFrame3dSub === "steel") {
          var scCnt = Math.max(0, Math.min(2, parseInt(p.subBeamCount, 10) || 0));
          if (scCnt > 0) {
            for (var iyS = 0; iyS < ys3.length - 1; iyS++) {
              for (var ixS = 0; ixS < xs3.length - 1; ixS++) {
                for (var sk = 1; sk <= scCnt; sk++) {
                  var fS = sk / (scCnt + 1);
                  if ((p.subBeamDir || "X") === "X") {
                    var yM = ys3[iyS] + (ys3[iyS + 1] - ys3[iyS]) * fS;
                    addM(addN(xs3[ixS], yM, zs3[kz3], null), addN(xs3[ixS + 1], yM, zs3[kz3], null), "beam");
                  } else {
                    var xM = xs3[ixS] + (xs3[ixS + 1] - xs3[ixS]) * fS;
                    addM(addN(xM, ys3[iyS], zs3[kz3], null), addN(xM, ys3[iyS + 1], zs3[kz3], null), "beam");
                  }
                }
              }
            }
          }
          if (p.steelStructSys === "steel_brace" && (p.bracePattern || "X") !== "none") {
            var addBrPrev = function (n1b, n2b, n1t, n2t) {
              if (p.bracePattern === "X") { addM(n1b, n2t, "brace"); addM(n2b, n1t, "brace"); }
              else if (p.bracePattern === "chevron_invV") {
                var p1 = nodes[n1t - 1], p2 = nodes[n2t - 1];
                var nm = addN(0.5 * (p1.x + p2.x), 0.5 * (p1.y + p2.y), zs3[kz3], null);
                addM(n1b, nm, "brace"); addM(n2b, nm, "brace");
              } else if (p.bracePattern === "chevron_V") {
                var q1 = nodes[n1b - 1], q2 = nodes[n2b - 1];
                var nm2 = addN(0.5 * (q1.x + q2.x), 0.5 * (q1.y + q2.y), zs3[kz3 - 1], null);
                addM(n1t, nm2, "brace"); addM(n2t, nm2, "brace");
              }
            };
            var bxList = (p.braceLayout === "perimeter") ? Array.from({ length: xs3.length - 1 }, function (_, i) { return i; }) : (xs3.length - 1 >= 2 ? [0, xs3.length - 2] : [0]);
            var byList = (p.braceLayout === "perimeter") ? Array.from({ length: ys3.length - 1 }, function (_, i) { return i; }) : (ys3.length - 1 >= 2 ? [0, ys3.length - 2] : [0]);
            bxList.forEach(function (bx) {
              addBrPrev(grid[kz3 - 1][0][bx], grid[kz3 - 1][0][bx + 1], grid[kz3][0][bx], grid[kz3][0][bx + 1]);
              addBrPrev(grid[kz3 - 1][ys3.length - 1][bx], grid[kz3 - 1][ys3.length - 1][bx + 1], grid[kz3][ys3.length - 1][bx], grid[kz3][ys3.length - 1][bx + 1]);
            });
            byList.forEach(function (by) {
              addBrPrev(grid[kz3 - 1][by][0], grid[kz3 - 1][by + 1][0], grid[kz3][by][0], grid[kz3][by + 1][0]);
              addBrPrev(grid[kz3 - 1][by][xs3.length - 1], grid[kz3 - 1][by + 1][xs3.length - 1], grid[kz3][by][xs3.length - 1], grid[kz3][by + 1][xs3.length - 1]);
            });
          }
        }
        if (p.slabLoadMode !== "none") {
          for (var iy5 = 0; iy5 < ys3.length - 1; iy5++) {
            for (var ix5 = 0; ix5 < xs3.length - 1; ix5++) {
              areas.push({ ids: [grid[kz3][iy5][ix5], grid[kz3][iy5][ix5 + 1], grid[kz3][iy5 + 1][ix5 + 1], grid[kz3][iy5 + 1][ix5]], role: "slab" });
            }
          }
        }
      }
    } else if (type === "truss") {
      is3d = true;
      var nx = Math.max(2, Math.min(12, parseInt(p.nx, 10) || 6));
      var ny = Math.max(2, Math.min(12, parseInt(p.ny, 10) || 4));
      var gs = Math.max(1.0, numVal(p.gridSize, 3.0));
      var dep = Math.max(0.5, numVal(p.depth, 2.0));
      var sup = p.support || "perimBot";
      var pinBc = { ux: true, uy: true, uz: true };

      // 正放四角锥（下弦 nx×ny 节点，上弦 (nx+1)×(ny+1) 节点错半格）
      var top = [], bot = [];
      for (var j1 = 0; j1 <= ny; j1++) {
        top[j1] = [];
        for (var i1 = 0; i1 <= nx; i1++) {
          var isPerimT = (i1 === 0 || i1 === nx || j1 === 0 || j1 === ny);
          top[j1][i1] = addN(i1 * gs, j1 * gs, dep, (sup === "perimTop" && isPerimT) ? pinBc : null);
        }
      }
      for (var j2 = 0; j2 < ny; j2++) {
        bot[j2] = [];
        for (var i2 = 0; i2 < nx; i2++) {
          var isPerimB = (i2 === 0 || i2 === nx - 1 || j2 === 0 || j2 === ny - 1);
          var isCornerB = (i2 === 0 || i2 === nx - 1) && (j2 === 0 || j2 === ny - 1);
          var bbc = (sup === "perimBot" && isPerimB) || (sup === "cornerBot" && isCornerB) ? pinBc : null;
          bot[j2][i2] = addN((i2 + 0.5) * gs, (j2 + 0.5) * gs, 0, bbc);
        }
      }
      // 上弦网格
      for (var j3 = 0; j3 <= ny; j3++) {
        for (var i3 = 0; i3 < nx; i3++) { addM(top[j3][i3], top[j3][i3 + 1], "chord"); }
      }
      for (var j4 = 0; j4 < ny; j4++) {
        for (var i4 = 0; i4 <= nx; i4++) { addM(top[j4][i4], top[j4 + 1][i4], "chord"); }
      }
      // 下弦网格
      for (var j5 = 0; j5 < ny; j5++) {
        for (var i5 = 0; i5 < nx - 1; i5++) { addM(bot[j5][i5], bot[j5][i5 + 1], "chord"); }
      }
      for (var j6 = 0; j6 < ny - 1; j6++) {
        for (var i6 = 0; i6 < nx; i6++) { addM(bot[j6][i6], bot[j6 + 1][i6], "chord"); }
      }
      // 腹杆（每个下弦节点连向四周 4 个上弦节点；斜放模式交错跳格）
      for (var j7 = 0; j7 < ny; j7++) {
        for (var i7 = 0; i7 < nx; i7++) {
          if (p.pattern === "diag" && ((i7 + j7) % 2 === 1)) { continue; }
          var bn = bot[j7][i7];
          addM(bn, top[j7][i7], "web");
          addM(bn, top[j7][i7 + 1], "web");
          addM(bn, top[j7 + 1][i7], "web");
          addM(bn, top[j7 + 1][i7 + 1], "web");
        }
      }
    }

    return { nodes: nodes, members: members, areas: areas, is3d: is3d, portalMeta: portalMeta };
  }

  /* ---- 门式刚架荷载生成器（恒/活 + GB 51022 定向风 WxL/WxR + GB 50009 多工况雪 S1..S4） ---- */
  function buildPortalFrameLoads(p, geo, nodeIds, memberIds) {
    var buckets = {};
    if (!geo || !geo.portalMeta) { return buckets; }
    var meta = geo.portalMeta;
    var S = Math.max(2, numVal(p.baySpacing, 6));
    var nBay = Math.max(1, Math.min(12, parseInt(p.baysY, 10) || 1));
    var is3d = geo.is3d;
    var fCount = is3d ? (nBay + 1) : 1;
    var nodes = geo.nodes;
    var members = geo.members;

    function ensureB(cid) {
      if (!buckets[cid]) { buckets[cid] = { memLoads: {}, nodeLoads: {}, areaLoads: {} }; }
      return buckets[cid];
    }
    function addMemLoad(cid, mKey, ld) {
      var b = ensureB(cid);
      if (!b.memLoads[mKey]) { b.memLoads[mKey] = []; }
      b.memLoads[mKey].push(ld);
    }
    function addNodeForce(cid, nKey, fx, fy, fz) {
      if (Math.abs(fx) < 1e-12 && Math.abs(fy) < 1e-12 && Math.abs(fz) < 1e-12) { return; }
      var b = ensureB(cid);
      var nl = b.nodeLoads[nKey] || (b.nodeLoads[nKey] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
      nl.fx = Math.round(((nl.fx || 0) + fx) * 1e4) / 1e4;
      nl.fy = Math.round(((nl.fy || 0) + fy) * 1e4) / 1e4;
      nl.fz = Math.round(((nl.fz || 0) + fz) * 1e4) / 1e4;
    }
    function tribOf(frameIdx) {
      if (!is3d || fCount <= 1) { return S; }
      return (frameIdx === 0 || frameIdx === fCount - 1) ? (0.5 * S) : S;
    }
    // 将竖向水平投影面荷载 wH1->wH2 (kN/m, 向下为正) 精确分解到斜梁法向 q_local 与两端等效节点力
    // 确保 ΣFx = 0, ΣFz = -0.5*(wH1+wH2)*dx 严格静力平衡！
    function applyGravityTrap(cid, m, mKey, nKeyA, nKeyB, wH1, wH2) {
      if (Math.abs(wH1) < 1e-10 && Math.abs(wH2) < 1e-10) { return; }
      var nA = nodes[m.a], nB = nodes[m.b];
      var dx = nB.x - nA.x, dz = nB.z - nA.z;
      var L = Math.hypot(dx, dz);
      if (L < 1e-6) { return; }
      var c = dx / L, s = dz / L; // c > 0 (斜梁均由左向右生成)
      var qn1 = -wH1 * c * c;
      var qn2 = -wH2 * c * c;
      if (Math.abs(qn1 - qn2) < 1e-6) {
        addMemLoad(cid, mKey, { type: "udl", q: Math.round(qn1 * 1e4) / 1e4 });
      } else {
        addMemLoad(cid, mKey, { type: "trap", c: 0, d: Math.round(L * 1e4) / 1e4, q1: Math.round(qn1 * 1e4) / 1e4, q2: Math.round(qn2 * 1e4) / 1e4 });
      }
      // 沿杆轴向分量（每米杆长）q_t = -wH * c * s；按梯形重心分配到两端节点，消除斜向竖向/水平残差
      var qt1 = -wH1 * c * s, qt2 = -wH2 * c * s;
      var Qt = 0.5 * (qt1 + qt2) * L;
      if (Math.abs(Qt) > 1e-9) {
        var fracB = Math.abs(qt1 + qt2) > 1e-12 ? ((qt1 + 2 * qt2) / (3 * (qt1 + qt2))) : 0.5;
        var fracA = 1 - fracB;
        addNodeForce(cid, nKeyA, Qt * fracA * c, 0, Qt * fracA * s);
        addNodeForce(cid, nKeyB, Qt * fracB * c, 0, Qt * fracB * s);
      }
    }

    // 1. 恒载 D 与屋面活载 L（屋面斜梁）
    var qD = Math.max(0, numVal(p.roofD, 0.30));
    var qL = Math.max(0, numVal(p.roofL, 0.50));
    // 2. 风荷载 WxL / WxR（solver.js 2D/3D 已统一对齐 beamAxes3D，竖柱正值统一指向 +X）
    var colSignPlusX = 1;
    var w0 = Math.max(0.05, numVal(p.w0, 0.45));
    var beta = Math.max(0.5, numVal(p.windBeta, 1.0));
    var muZ = meta.muZ;
    var wk = beta * muZ * w0; // kN/m²
    var muWW = numVal(p.muWallW, 0.25);
    var muRW = numVal(p.muRoofW, -0.60);
    var muRL = numVal(p.muRoofL, -0.40);
    var muWL = numVal(p.muWallL, -0.35);

    // 3. 雪荷载多种工况（S1 均匀 / S2 左不均 / S3 右不均 / S4 谷线梯形堆积）
    var s0 = Math.max(0, numVal(p.s0, 0.40));
    var muSlp = meta.muSlope;
    var sMin = (p.snowMode === "0_1.0") ? 0.0 : 0.5;
    function snowCoeffAt(m, xPos, mode) {
      if (mode === "S1") { return 1.0 * muSlp; }
      if (mode === "S2" || mode === "S3") {
        var isLeft = (mode === "S2");
        if (meta.roofType === "single") {
          var xmS = 0.5 * meta.totalL;
          var inLeft = xPos < xmS;
          return (isLeft ? (inLeft ? sMin : 1.0) : (inLeft ? 1.0 : sMin)) * muSlp;
        }
        var up = (m.slopeDir === "up");
        return (isLeft ? (up ? sMin : 1.0) : (up ? 1.0 : sMin)) * muSlp;
      }
      if (mode === "S4") {
        var vL = m.valleyLeftX, vR = m.valleyRightX;
        var spanH = Math.max(0.5, m.slopeLenH || 9);
        if (vL != null) {
          var tL = Math.max(0, Math.min(1, (xPos - vL) / spanH));
          return (1.4 - (1.4 - 0.5) * tL) * muSlp;
        }
        if (vR != null) {
          var tR = Math.max(0, Math.min(1, (vR - xPos) / spanH));
          return (1.4 - (1.4 - 0.5) * tR) * muSlp;
        }
        return 1.0 * muSlp;
      }
      return 0;
    }

    members.forEach(function (m, idx) {
      var mKey = memberIds ? memberIds[idx] : idx;
      var nKeyA = nodeIds ? nodeIds[m.a] : m.a;
      var nKeyB = nodeIds ? nodeIds[m.b] : m.b;
      if (m.frameIdx < 0) { return; }
      var tr = tribOf(m.frameIdx);
      var isRafter = (m.role === "rafter" || m.role === "haunch");

      if (isRafter) {
        if (qD > 1e-9) { applyGravityTrap("D", m, mKey, nKeyA, nKeyB, qD * tr, qD * tr); }
        if (qL > 1e-9) { applyGravityTrap("L", m, mKey, nKeyA, nKeyB, qL * tr, qL * tr); }

        if (p.applyWind) {
          // 局部 +q 指向屋面法向外侧（上方）：负体型系数（风吸）=> q > 0
          var muL = m.isFirstWindwardLeft ? muRW : muRL;
          var qWL = -muL * wk * tr;
          if (Math.abs(qWL) > 1e-9) { addMemLoad("WxL", mKey, { type: "udl", q: Math.round(qWL * 1e4) / 1e4 }); }
          if (p.windBothDir) {
            var muR = m.isFirstWindwardRight ? muRW : muRL;
            var qWR = -muR * wk * tr;
            if (Math.abs(qWR) > 1e-9) { addMemLoad("WxR", mKey, { type: "udl", q: Math.round(qWR * 1e4) / 1e4 }); }
          }
        }

        if (p.applySnow && s0 > 1e-9 && muSlp > 1e-9) {
          var sx0 = m.segX0 != null ? m.segX0 : nodes[m.a].x;
          var sx1 = m.segX1 != null ? m.segX1 : nodes[m.b].x;
          var smid = 0.5 * (sx0 + sx1);
          if (p.snowUni) {
            var c1 = snowCoeffAt(m, smid, "S1");
            applyGravityTrap("S1", m, mKey, nKeyA, nKeyB, c1 * s0 * tr, c1 * s0 * tr);
          }
          if (p.snowLeft) {
            if (meta.roofType === "single") {
              var xmS = 0.5 * meta.totalL;
              if (sx0 < xmS - 1e-4 && sx1 > xmS + 1e-4) {
                var w2L = sMin * muSlp * s0 * tr, w2R = 1.0 * muSlp * s0 * tr;
                var segL = Math.hypot(nodes[m.b].x - nodes[m.a].x, nodes[m.b].z - nodes[m.a].z);
                var cosA = (nodes[m.b].x - nodes[m.a].x) / (segL || 1), sinA = (nodes[m.b].z - nodes[m.a].z) / (segL || 1);
                var tMid = (xmS - sx0) / Math.max(1e-6, sx1 - sx0) * segL;
                addMemLoad("S2", mKey, { type: "trap", c: 0, d: Math.round(tMid * 1e4) / 1e4, q1: Math.round(-w2L * cosA * cosA * 1e4) / 1e4, q2: Math.round(-w2L * cosA * cosA * 1e4) / 1e4 });
                addMemLoad("S2", mKey, { type: "trap", c: Math.round(tMid * 1e4) / 1e4, d: Math.round(segL * 1e4) / 1e4, q1: Math.round(-w2R * cosA * cosA * 1e4) / 1e4, q2: Math.round(-w2R * cosA * cosA * 1e4) / 1e4 });
                var qt2L = -w2L * cosA * sinA * tMid, qt2R = -w2R * cosA * sinA * (segL - tMid);
                var c2Arm = (qt2L * 0.5 * tMid + qt2R * (tMid + 0.5 * (segL - tMid))) / (segL || 1);
                var c2Tot = qt2L + qt2R;
                addNodeForce("S2", nKeyA, (c2Tot - c2Arm) * cosA, 0, (c2Tot - c2Arm) * sinA);
                addNodeForce("S2", nKeyB, c2Arm * cosA, 0, c2Arm * sinA);
              } else {
                var c2a = snowCoeffAt(m, sx0 + 1e-4, "S2"), c2b = snowCoeffAt(m, sx1 - 1e-4, "S2");
                applyGravityTrap("S2", m, mKey, nKeyA, nKeyB, c2a * s0 * tr, c2b * s0 * tr);
              }
            } else {
              var c2 = snowCoeffAt(m, smid, "S2");
              applyGravityTrap("S2", m, mKey, nKeyA, nKeyB, c2 * s0 * tr, c2 * s0 * tr);
            }
          }
          if (p.snowRight) {
            if (meta.roofType === "single") {
              var xmS3 = 0.5 * meta.totalL;
              if (sx0 < xmS3 - 1e-4 && sx1 > xmS3 + 1e-4) {
                var w3L = 1.0 * muSlp * s0 * tr, w3R = sMin * muSlp * s0 * tr;
                var segL3 = Math.hypot(nodes[m.b].x - nodes[m.a].x, nodes[m.b].z - nodes[m.a].z);
                var cosA3 = (nodes[m.b].x - nodes[m.a].x) / (segL3 || 1), sinA3 = (nodes[m.b].z - nodes[m.a].z) / (segL3 || 1);
                var tMid3 = (xmS3 - sx0) / Math.max(1e-6, sx1 - sx0) * segL3;
                addMemLoad("S3", mKey, { type: "trap", c: 0, d: Math.round(tMid3 * 1e4) / 1e4, q1: Math.round(-w3L * cosA3 * cosA3 * 1e4) / 1e4, q2: Math.round(-w3L * cosA3 * cosA3 * 1e4) / 1e4 });
                addMemLoad("S3", mKey, { type: "trap", c: Math.round(tMid3 * 1e4) / 1e4, d: Math.round(segL3 * 1e4) / 1e4, q1: Math.round(-w3R * cosA3 * cosA3 * 1e4) / 1e4, q2: Math.round(-w3R * cosA3 * cosA3 * 1e4) / 1e4 });
                var qt3L = -w3L * cosA3 * sinA3 * tMid3, qt3R = -w3R * cosA3 * sinA3 * (segL3 - tMid3);
                var c3Arm = (qt3L * 0.5 * tMid3 + qt3R * (tMid3 + 0.5 * (segL3 - tMid3))) / (segL3 || 1);
                var c3Tot = qt3L + qt3R;
                addNodeForce("S3", nKeyA, (c3Tot - c3Arm) * cosA3, 0, (c3Tot - c3Arm) * sinA3);
                addNodeForce("S3", nKeyB, c3Arm * cosA3, 0, c3Arm * sinA3);
              } else {
                var c3a = snowCoeffAt(m, sx0 + 1e-4, "S3"), c3b = snowCoeffAt(m, sx1 - 1e-4, "S3");
                applyGravityTrap("S3", m, mKey, nKeyA, nKeyB, c3a * s0 * tr, c3b * s0 * tr);
              }
            } else {
              var c3 = snowCoeffAt(m, smid, "S3");
              applyGravityTrap("S3", m, mKey, nKeyA, nKeyB, c3 * s0 * tr, c3 * s0 * tr);
            }
          }
          if (p.snowValley && meta.hasValley) {
            var c4a = snowCoeffAt(m, sx0, "S4");
            var c4b = snowCoeffAt(m, sx1, "S4");
            applyGravityTrap("S4", m, mKey, nKeyA, nKeyB, c4a * s0 * tr, c4b * s0 * tr);
          }
        }
      } else if (m.role === "colOuter" && p.applyWind) {
        // 边柱风荷载：左风(+X)时，左柱迎风压(+muWW 推向+X)，右柱背风吸(muWL 为负则吸向+X)
        // 右风(-X)时，右柱迎风压(+muWW 推向-X)，左柱背风吸(muWL 为负则吸向-X)
        if (m.wallSide === "L") {
          var fxL_plus = muWW * wk * tr;        // 推向 +X
          addMemLoad("WxL", mKey, { type: "udl", q: Math.round(colSignPlusX * fxL_plus * 1e4) / 1e4 });
          if (p.windBothDir) {
            var fxL_minus = muWL * wk * tr;     // μs < 0 吸向左 (-X)
            addMemLoad("WxR", mKey, { type: "udl", q: Math.round(colSignPlusX * fxL_minus * 1e4) / 1e4 });
          }
        } else if (m.wallSide === "R") {
          var fxR_plus = -muWL * wk * tr;       // μs < 0 背风吸向右 (+X)
          addMemLoad("WxL", mKey, { type: "udl", q: Math.round(colSignPlusX * fxR_plus * 1e4) / 1e4 });
          if (p.windBothDir) {
            var fxR_minus = -muWW * wk * tr;    // 右风迎风推向左 (-X)
            addMemLoad("WxR", mKey, { type: "udl", q: Math.round(colSignPlusX * fxR_minus * 1e4) / 1e4 });
          }
        }
      }
    });

    // 4. PKPM STS 门式刚架吊车荷载（CDL/CDR 竖向满载与偏心弯矩 + CTL/CTR 横向水平制动力 + D 吊车梁自重）
    var craneSum = meta.crane || getPortalCraneSummary(p, meta);
    function addNodeForceMoment(cid, nKey, fx, fy, fz, mx, my, mz) {
      if (Math.abs(fx) < 1e-12 && Math.abs(fy) < 1e-12 && Math.abs(fz) < 1e-12 &&
          Math.abs(mx) < 1e-12 && Math.abs(my) < 1e-12 && Math.abs(mz) < 1e-12) { return; }
      var b = ensureB(cid);
      var nl = b.nodeLoads[nKey] || (b.nodeLoads[nKey] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
      nl.fx = Math.round(((nl.fx || 0) + fx) * 1e4) / 1e4;
      nl.fy = Math.round(((nl.fy || 0) + fy) * 1e4) / 1e4;
      nl.fz = Math.round(((nl.fz || 0) + fz) * 1e4) / 1e4;
      nl.mx = Math.round(((nl.mx || 0) + mx) * 1e4) / 1e4;
      nl.my = Math.round(((nl.my || 0) + my) * 1e4) / 1e4;
      nl.mz = Math.round(((nl.mz || 0) + mz) * 1e4) / 1e4;
    }
    if (craneSum && craneSum.enabled) {
      var ecc = craneSum.ecc;
      var zArm = craneSum.zArm;
      // RHS-XYZ: 位于柱右侧(+e)的向下力(-F)产生绕 +Y 轴顺时针弯矩 my = +e * F；
      //          位于柱左侧(-e)的向下力(-F)产生 my = -e * F；
      //          位于牛腿上方(+zArm)的向右刹车力(+T)产生 my = +T * zArm。
      if (!craneSum.isSuspended && Array.isArray(meta.corbels)) {
        meta.corbels.forEach(function (cb) {
          var nKey = nodeIds ? nodeIds[cb.nodeIdx] : cb.nodeIdx;
          var isEnd = !!cb.isEndFrame;
          var dMax = isEnd ? craneSum.DmaxEnd : craneSum.DmaxInt;
          var dMin = isEnd ? craneSum.DminEnd : craneSum.DminInt;
          var tMax = isEnd ? craneSum.TmaxEnd : craneSum.TmaxInt;
          var gCb = isEnd ? craneSum.GcbEnd : craneSum.GcbInt;
          var eccNode = cb.isOuter ? Math.max(0.05, ecc - (meta.edgeInwardShift || 0)) : ecc;

          if (cb.hasRight && !cb.hasLeft) {
            if (gCb > 1e-9) { addNodeForceMoment("D", nKey, 0, 0, -gCb, 0, gCb * eccNode, 0); }
            addNodeForceMoment("CDL", nKey, 0, 0, -dMax, 0, dMax * eccNode, 0);
            addNodeForceMoment("CDR", nKey, 0, 0, -dMin, 0, dMin * eccNode, 0);
            if (craneSum.brakeOn && tMax > 1e-9) {
              addNodeForceMoment("CTL", nKey, -tMax, 0, 0, 0, -tMax * zArm, 0);
              addNodeForceMoment("CTR", nKey, tMax, 0, 0, 0, tMax * zArm, 0);
            }
          } else if (cb.hasLeft && !cb.hasRight) {
            if (gCb > 1e-9) { addNodeForceMoment("D", nKey, 0, 0, -gCb, 0, -gCb * eccNode, 0); }
            addNodeForceMoment("CDL", nKey, 0, 0, -dMin, 0, -dMin * eccNode, 0);
            addNodeForceMoment("CDR", nKey, 0, 0, -dMax, 0, -dMax * eccNode, 0);
            if (craneSum.brakeOn && tMax > 1e-9) {
              addNodeForceMoment("CTL", nKey, -tMax, 0, 0, 0, -tMax * zArm, 0);
              addNodeForceMoment("CTR", nKey, tMax, 0, 0, 0, tMax * zArm, 0);
            }
          } else if (cb.hasLeft && cb.hasRight) {
            // 相邻两跨均有吊车：恒载两侧对称叠加；CDL 各跨左轨 Dmax(+e) + 右轨 Dmin(-e)；CDR 对称反向
            if (gCb > 1e-9) { addNodeForceMoment("D", nKey, 0, 0, -2 * gCb, 0, 0, 0); }
            addNodeForceMoment("CDL", nKey, 0, 0, -(dMax + dMin), 0, (dMax - dMin) * eccNode, 0);
            addNodeForceMoment("CDR", nKey, 0, 0, -(dMax + dMin), 0, -(dMax - dMin) * eccNode, 0);
            if (craneSum.brakeOn && tMax > 1e-9) {
              addNodeForceMoment("CTL", nKey, -tMax, 0, 0, 0, -tMax * zArm, 0);
              addNodeForceMoment("CTR", nKey, tMax, 0, 0, 0, tMax * zArm, 0);
            }
          }
        });
      } else if (craneSum.isSuspended && Array.isArray(meta.suspensions)) {
        meta.suspensions.forEach(function (sp) {
          var nL = nodeIds ? nodeIds[sp.leftNodeIdx] : sp.leftNodeIdx;
          var nR = nodeIds ? nodeIds[sp.rightNodeIdx] : sp.rightNodeIdx;
          var isEnd = !!sp.isEndFrame;
          var dMax = isEnd ? craneSum.DmaxEnd : craneSum.DmaxInt;
          var dMin = isEnd ? craneSum.DminEnd : craneSum.DminInt;
          var tMax = isEnd ? craneSum.TmaxEnd : craneSum.TmaxInt;
          var gCb = isEnd ? craneSum.GcbEnd : craneSum.GcbInt;
          if (gCb > 1e-9) {
            addNodeForceMoment("D", nL, 0, 0, -gCb, 0, 0, 0);
            addNodeForceMoment("D", nR, 0, 0, -gCb, 0, 0, 0);
          }
          addNodeForceMoment("CDL", nL, 0, 0, -dMax, 0, 0, 0);
          addNodeForceMoment("CDL", nR, 0, 0, -dMin, 0, 0, 0);
          addNodeForceMoment("CDR", nL, 0, 0, -dMin, 0, 0, 0);
          addNodeForceMoment("CDR", nR, 0, 0, -dMax, 0, 0, 0);
          if (craneSum.brakeOn && tMax > 1e-9) {
            addNodeForceMoment("CTL", nL, -tMax, 0, 0, 0, 0, 0);
            addNodeForceMoment("CTL", nR, -tMax, 0, 0, 0, 0, 0);
            addNodeForceMoment("CTR", nL, tMax, 0, 0, 0, 0, 0);
            addNodeForceMoment("CTR", nR, tMax, 0, 0, 0, 0, 0);
          }
        });
      }
    }
    return buckets;
  }

  /* ---- 复杂钢结构（DXF 树形/空间结构）荷载与自动风预览生成器 ---- */
  function complexLayerColor(layer, light) {
    var ly = String(layer || "0").toUpperCase();
    if (ly === "TRUNK") { return light ? "#1d4ed8" : "#60a5fa"; }
    if (ly === "BRANCH_1") { return light ? "#0284c7" : "#38bdf8"; }
    if (ly === "BRANCH_2") { return light ? "#059669" : "#34d399"; }
    if (ly === "ROOF_RING") { return light ? "#d97706" : "#fbbf24"; }
    if (ly === "ROOF_TIE") { return light ? "#7c3aed" : "#c084fc"; }
    var palette = light
      ? ["#2563eb", "#0891b2", "#059669", "#d97706", "#7c3aed", "#dc2626"]
      : ["#60a5fa", "#22d3ee", "#34d399", "#fbbf24", "#c084fc", "#f87171"];
    var h = 0;
    for (var i = 0; i < ly.length; i++) { h = (h * 31 + ly.charCodeAt(i)) >>> 0; }
    return palette[h % palette.length];
  }

  function buildComplexSteelLoads(p, geo, nodeIds) {
    var out = { D: { nodeLoads: {}, memLoads: {}, areaLoads: {} }, L: { nodeLoads: {}, memLoads: {}, areaLoads: {} }, summary: { canopyArea: 0, totalD: 0, totalL: 0, topNodeCount: 0 } };
    if (!geo || !geo.nodes || !geo.nodes.length || !p.applyLoads) { return out; }
    var cm = geo.complexMeta || {};
    var bnd = cm.bounds || { spanX: 10, spanY: 10, height: 10 };
    var topIdxs = Array.isArray(cm.topNodeIndices) && cm.topNodeIndices.length ? cm.topNodeIndices : [];
    if (!topIdxs.length) {
      var zMax = -Infinity;
      geo.nodes.forEach(function (n) { if (n.z > zMax) zMax = n.z; });
      geo.nodes.forEach(function (n, idx) { if (Math.abs(n.z - zMax) <= 0.6) { topIdxs.push(idx); } });
    }
    var canopyArea = geo.is3d
      ? Math.max(4.0, (Math.PI * 0.25) * Math.max(1, bnd.spanX || 10) * Math.max(1, bnd.spanY || 10))
      : Math.max(4.0, (bnd.spanX || 10) * 6.0);
    var qD = Math.max(0, numVal(p.roofD, 0.60));
    var qL = Math.max(0, numVal(p.roofL, 0.50));
    var totD = canopyArea * qD;
    var totL = canopyArea * qL;
    var nTop = Math.max(1, topIdxs.length);
    var fzD = -(totD / nTop);
    var fzL = -(totL / nTop);
    topIdxs.forEach(function (idx) {
      var nk = nodeIds ? nodeIds[idx] : idx;
      if (Math.abs(fzD) > 1e-6) {
        out.D.nodeLoads[nk] = { fx: 0, fy: 0, fz: +fzD.toFixed(3), mx: 0, my: 0, mz: 0 };
      }
      if (Math.abs(fzL) > 1e-6) {
        out.L.nodeLoads[nk] = { fx: 0, fy: 0, fz: +fzL.toFixed(3), mx: 0, my: 0, mz: 0 };
      }
    });
    out.summary = { canopyArea: canopyArea, totalD: totD, totalL: totL, topNodeCount: topIdxs.length, fzDEach: fzD, fzLEach: fzL };
    return out;
  }

  function buildComplexSteelPreviewWind(p, geo) {
    if (!geo || !geo.nodes || !geo.nodes.length || !p.applyAutoWind || !global.FrameLoadCases || !global.FrameLoadCases.generateWindLoads) {
      return null;
    }
    var tmpModel = {
      nodes: geo.nodes.map(function (n, idx) { return { id: idx + 1, x: n.x, y: n.y, z: n.z, bc: n.bc || {} }; }),
      members: geo.members.map(function (m, idx) { return { id: idx + 1, a: m.a + 1, b: m.b + 1 }; }),
      areas: []
    };
    return global.FrameLoadCases.generateWindLoads(tmpModel, {
      w0: Math.max(0.05, numVal(p.w0, 0.45)),
      roughness: String(p.windRoughness || "B").toUpperCase(),
      muS: Math.max(0.2, numVal(p.windMuS, 1.30)),
      betaZ: Math.max(0.5, numVal(p.windBetaZ, 1.20)),
      dir: "both"
    });
  }

  function renderTemplatePreviewBar() {
    var bar = $("tplPreviewBar");
    if (!bar) { return; }
    if (ui.tplType === "complex_steel") {
      var pc = TPL_PARAMS.complex_steel;
      var cBtns = [{ id: "geo", label: "DXF几何与图层" }];
      if (pc.applyLoads) { cBtns.push({ id: "DL", label: "树冠恒活载 D+L" }); }
      if (pc.applyAutoWind) {
        cBtns.push({ id: "Wx", label: "自动风 Wx" });
        cBtns.push({ id: "Wy", label: "自动风 Wy" });
      }
      if (!cBtns.some(function (b) { return b.id === ui.tplComplexPreview; })) {
        ui.tplComplexPreview = "geo";
      }
      bar.classList.remove("hidden");
      bar.innerHTML = cBtns.map(function (b) {
        return '<button type="button" data-tpv-c="' + b.id + '"' + (ui.tplComplexPreview === b.id ? ' class="active"' : '') + '>' + b.label + '</button>';
      }).join("");
      bar.querySelectorAll("button[data-tpv-c]").forEach(function (btn) {
        btn.onclick = function () {
          ui.tplComplexPreview = btn.getAttribute("data-tpv-c");
          renderTemplatePreviewBar();
          renderTemplatePreview();
        };
      });
      return;
    }
    if (ui.tplType !== "portal") {
      bar.classList.add("hidden");
      bar.innerHTML = "";
      return;
    }
    var p = TPL_PARAMS.portal;
    var meta = getPortalMeta(p);
    var btns = [{ id: "geo", label: "几何与截面" }];
    if (p.applyLoads) {
      if (p.applyWind) {
        btns.push({ id: "WxL", label: "左风 WxL" });
        if (p.windBothDir) { btns.push({ id: "WxR", label: "右风 WxR" }); }
      }
      if (p.applySnow) {
        if (p.snowUni) { btns.push({ id: "S1", label: "均匀雪 S1" }); }
        if (p.snowLeft) { btns.push({ id: "S2", label: "左不均雪 S2" }); }
        if (p.snowRight) { btns.push({ id: "S3", label: "右不均雪 S3" }); }
        if (p.snowValley && meta.hasValley) { btns.push({ id: "S4", label: "谷线雪 S4" }); }
      }
      if (p.hasCrane) {
        btns.push({ id: "CDL", label: "吊车左满 CDL" });
        btns.push({ id: "CDR", label: "吊车右满 CDR" });
        if (p.craneBrakeOn !== false) {
          btns.push({ id: "CTL", label: "左刹 CTL" });
          btns.push({ id: "CTR", label: "右刹 CTR" });
        }
      }
    }
    if (!btns.some(function (b) { return b.id === ui.tplPortalPreview; })) {
      ui.tplPortalPreview = "geo";
    }
    bar.classList.remove("hidden");
    bar.innerHTML = btns.map(function (b) {
      return '<button type="button" data-tpv="' + b.id + '"' + (ui.tplPortalPreview === b.id ? ' class="active"' : '') + '>' + b.label + '</button>';
    }).join("");
    bar.querySelectorAll("button[data-tpv]").forEach(function (btn) {
      btn.onclick = function () {
        ui.tplPortalPreview = btn.getAttribute("data-tpv");
        renderTemplatePreviewBar();
        renderTemplatePreview();
      };
    });
  }

  function renderTemplatePreview() {
    var cv = $("tplPreviewCanvas");
    if (!cv) { return; }
    var dpr = window.devicePixelRatio || 1;
    var rect = cv.getBoundingClientRect();
    var W = Math.max(280, Math.round(rect.width || 480));
    var H = Math.max(240, Math.round(rect.height || 360));
    if (cv.width !== W * dpr || cv.height !== H * dpr) {
      cv.width = W * dpr; cv.height = H * dpr;
    }
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var light = document.body.classList.contains("light");
    ctx.fillStyle = light ? "#f8fafc" : "#11161f";
    ctx.fillRect(0, 0, W, H);

    var geo = buildTemplateGeometry(ui.tplType, TPL_PARAMS[ui.tplType]);
    if (!geo.nodes.length) { return; }

    // 投影计算
    var yaw = geo.is3d ? ui.tplYaw : 0;
    var pitch = geo.is3d ? ui.tplPitch : 0;
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var cp = Math.cos(pitch), sp = Math.sin(pitch);

    var cx = 0, cy0 = 0, cz = 0;
    geo.nodes.forEach(function (n) { cx += n.x; cy0 += n.y; cz += n.z; });
    cx /= geo.nodes.length; cy0 /= geo.nodes.length; cz /= geo.nodes.length;

    function projRaw(pt) {
      var x = pt.x - cx, y = pt.y - cy0, z = pt.z - cz;
      if (!geo.is3d) { return { u: x, v: z }; }
      var rx = x * cy - y * sy;
      var ry = x * sy + y * cy;
      return { u: rx, v: z * cp - ry * sp };
    }

    var pts = geo.nodes.map(projRaw);
    var minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    pts.forEach(function (p) {
      if (p.u < minU) minU = p.u; if (p.u > maxU) maxU = p.u;
      if (p.v < minV) minV = p.v; if (p.v > maxV) maxV = p.v;
    });
    var spanU = Math.max(1, maxU - minU), spanV = Math.max(1, maxV - minV);
    var pad = (ui.tplType === "portal" && ui.tplPortalPreview !== "geo") ? 64 : 46;
    var scale = Math.min((W - pad * 2) / spanU, (H - pad * 2) / spanV);
    var offU = W / 2 - ((minU + maxU) / 2) * scale;
    var offV = H / 2 + ((minV + maxV) / 2) * scale + (ui.tplType === "portal" && ui.tplPortalPreview !== "geo" ? 12 : 0);

    function toScreen(pt) {
      var pr = projRaw(pt);
      return { x: pr.u * scale + offU, y: -pr.v * scale + offV };
    }
    var spts = pts.map(function (p) { return { x: p.u * scale + offU, y: -p.v * scale + offV }; });

    // 面单元预览
    if (geo.areas.length) {
      ctx.fillStyle = light ? "rgba(37,99,235,0.12)" : "rgba(96,165,250,0.15)";
      geo.areas.forEach(function (a) {
        ctx.beginPath();
        a.ids.forEach(function (id, idx) {
          var q = spts[id];
          if (idx === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
        });
        ctx.closePath();
        ctx.fill();
      });
    }

    // 杆件预览（门刚所有构件统一按真实截面高度/直径与等比例 scale 渲染，含等截面中柱、摇摆柱与多段梁）
    var pColSec = ui.tplType === "portal" ? parsePortalSection(TPL_PARAMS.portal.colSecStr) : null;
    var pMidSec = ui.tplType === "portal" ? parsePortalSection(TPL_PARAMS.portal.midColSecStr) : null;
    var pBmSec  = ui.tplType === "portal" ? parsePortalSection(TPL_PARAMS.portal.beamSecStr) : null;
    var pHchSec = ui.tplType === "portal" ? parsePortalSection(TPL_PARAMS.portal.haunchSecStr) : null;
    var pTieSec = ui.tplType === "portal" ? parsePortalSection(TPL_PARAMS.portal.tieSecStr) : null;
    geo.members.forEach(function (m) {
      var pa = spts[m.a], pb = spts[m.b];
      ctx.save();
      if (m.ecc) {
        var eAx = +m.ecc.dxA || 0, eAy = +m.ecc.dyA || 0, eAz = +m.ecc.dzA || 0;
        var eBx = +m.ecc.dxB || 0, eBy = +m.ecc.dyB || 0, eBz = +m.ecc.dzB || 0;
        var rawA = geo.nodes[m.a], rawB = geo.nodes[m.b];
        if (eAx || eAy || eAz) {
          var paOff = toScreen({ x: rawA.x + eAx, y: rawA.y + eAy, z: rawA.z + eAz });
          ctx.save();
          ctx.strokeStyle = light ? "#dc2626" : "#f87171";
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(pa.x, pa.y);
          ctx.lineTo(paOff.x, paOff.y);
          ctx.stroke();
          ctx.fillStyle = light ? "#dc2626" : "#f87171";
          ctx.beginPath(); ctx.arc(paOff.x, paOff.y, 2.2, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
          pa = paOff;
        }
        if (eBx || eBy || eBz) {
          var pbOff = toScreen({ x: rawB.x + eBx, y: rawB.y + eBy, z: rawB.z + eBz });
          ctx.save();
          ctx.strokeStyle = light ? "#dc2626" : "#f87171";
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(pb.x, pb.y);
          ctx.lineTo(pbOff.x, pbOff.y);
          ctx.stroke();
          ctx.fillStyle = light ? "#dc2626" : "#f87171";
          ctx.beginPath(); ctx.arc(pbOff.x, pbOff.y, 2.2, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
          pb = pbOff;
        }
      }
      var secDraw = null;
      if (ui.tplType === "portal") {
        if (m.sec) { secDraw = m.sec; }
        else if (m.role === "colOuter") { secDraw = pColSec; }
        else if (m.role === "colInner" || m.role === "colRocker") { secDraw = pMidSec; }
        else if (m.role === "rafter") { secDraw = ((m.slopeDir === "down") ? flipTaperEnds(pBmSec) : pBmSec); }
        else if (m.role === "haunch") { secDraw = pHchSec; }
        else if (m.role === "tie" || m.role === "brace") { secDraw = pTieSec; }
      }
      var h0Raw = secDraw ? Number(secDraw.h || secDraw.d || 0) : 0;
      if (secDraw && h0Raw > 1e-6) {
        var h1Raw = (isTaperedSecUI(secDraw) && Number(secDraw.hEnd) > 1e-6) ? Number(secDraw.hEnd) : h0Raw;
        var vx = pb.x - pa.x, vy = pb.y - pa.y, vl = Math.hypot(vx, vy) || 1;
        var nx = -vy / vl, ny = vx / vl;
        var h0p = Math.max(1.5, Math.min(48, h0Raw * scale));
        var h1p = Math.max(1.5, Math.min(48, h1Raw * scale));
        var fillC, strokeC;
        if (m.role === "colRocker") {
          fillC = light ? "rgba(124,58,237,0.22)" : "rgba(192,132,252,0.28)";
          strokeC = light ? "#7c3aed" : "#c084fc";
          ctx.setLineDash([4, 2]);
        } else if (m.role === "colOuter" || m.role === "colInner") {
          fillC = light ? "rgba(29,78,216,0.28)" : "rgba(96,165,250,0.34)";
          strokeC = light ? "#1d4ed8" : "#60a5fa";
        } else if (m.role === "tie") {
          fillC = light ? "rgba(13,148,136,0.25)" : "rgba(45,212,191,0.30)";
          strokeC = light ? "#0d9488" : "#2dd4bf";
        } else if (m.role === "brace") {
          fillC = light ? "rgba(5,150,105,0.20)" : "rgba(52,211,153,0.25)";
          strokeC = light ? "#059669" : "#34d399";
          ctx.setLineDash([4, 3]);
        } else if (m.role === "haunch") {
          fillC = light ? "rgba(180,83,9,0.32)" : "rgba(245,158,11,0.38)";
          strokeC = light ? "#b45309" : "#f59e0b";
        } else {
          fillC = light ? "rgba(217,119,6,0.28)" : "rgba(251,191,36,0.34)";
          strokeC = light ? "#d97706" : "#fbbf24";
        }
        ctx.fillStyle = fillC;
        ctx.strokeStyle = strokeC;
        ctx.lineWidth = (m.role === "tie" || m.role === "brace") ? 0.9 : 1.15;
        ctx.beginPath();
        ctx.moveTo(pa.x + nx * h0p * 0.5, pa.y + ny * h0p * 0.5);
        ctx.lineTo(pb.x + nx * h1p * 0.5, pb.y + ny * h1p * 0.5);
        ctx.lineTo(pb.x - nx * h1p * 0.5, pb.y - ny * h1p * 0.5);
        ctx.lineTo(pa.x - nx * h0p * 0.5, pa.y - ny * h0p * 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      if (ui.tplType === "complex_steel") {
        var cCol = complexLayerColor(m.layer, light);
        ctx.strokeStyle = cCol;
        var secD = m.sec ? Number(m.sec.d || m.sec.h || 0.22) : 0.22;
        ctx.lineWidth = Math.max(1.4, Math.min(5.2, secD * 10.5));
        if (m.releaseA && m.releaseB) { ctx.setLineDash([4, 2]); }
      }
      else if (m.role === "col" || m.role === "colOuter") { ctx.strokeStyle = light ? "#1d4ed8" : "#60a5fa"; ctx.lineWidth = 2.6; }
      else if (m.role === "colInner") { ctx.strokeStyle = light ? "#2563eb" : "#93c5fd"; ctx.lineWidth = 2.0; }
      else if (m.role === "colRocker") { ctx.strokeStyle = light ? "#7c3aed" : "#c084fc"; ctx.lineWidth = 1.8; ctx.setLineDash([5, 3]); }
      else if (m.role === "haunch") { ctx.strokeStyle = light ? "#b45309" : "#f59e0b"; ctx.lineWidth = 3.6; }
      else if (m.role === "brace") { ctx.strokeStyle = light ? "#059669" : "#34d399"; ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]); }
      else if (m.role === "web") { ctx.strokeStyle = light ? "#64748b" : "#94a3b8"; ctx.lineWidth = 1.1; }
      else if (m.role === "tie") { ctx.strokeStyle = light ? "#0d9488" : "#2dd4bf"; ctx.lineWidth = 1.4; }
      else { ctx.strokeStyle = light ? "#d97706" : "#fbbf24"; ctx.lineWidth = 2.1; }
      ctx.stroke();
      ctx.restore();
    });

    // 门式刚架 ±0.000 地坪基准线（当柱脚底板标高低于 ±0.000 时清晰显示）
    if (ui.tplType === "portal" && geo.portalMeta && geo.portalMeta.baseElev < -0.001) {
      var g0L = toScreen({ x: -0.6, y: 0, z: 0 });
      var g0R = toScreen({ x: geo.portalMeta.totalL + 0.6, y: 0, z: 0 });
      ctx.save();
      ctx.strokeStyle = light ? "rgba(100,116,139,0.75)" : "rgba(148,163,184,0.65)";
      ctx.lineWidth = 1.0;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(g0L.x, g0L.y);
      ctx.lineTo(g0R.x, g0R.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = light ? "#475569" : "#94a3b8";
      ctx.font = "10px Consolas, monospace";
      ctx.textAlign = "left";
      ctx.fillText("±0.000", g0R.x + 3, g0R.y + 3);
      ctx.restore();
    }

    // 门式刚架吊车几何示意（牛腿托座 + 吊车梁 + 轨道 + 桥架净空包络）
    if (ui.tplType === "portal" && geo.portalMeta && geo.portalMeta.crane && geo.portalMeta.crane.enabled) {
      var ciP = geo.portalMeta.crane;
      var pmP = geo.portalMeta;
      var pXs = [0];
      pmP.spans.forEach(function (sw) { pXs.push(pXs[pXs.length - 1] + sw); });
      var cColFill = light ? "rgba(217,119,6,0.38)" : "rgba(245,158,11,0.45)";
      var cColStrk = light ? "#b45309" : "#f59e0b";
      var cEnvStrk = ciP.allClearanceOk ? (light ? "#d97706" : "#fbbf24") : "#ef4444";

      // 焊接梯形钢牛腿（顶面水平 + 外端垂直短腹板 + 底部斜切收分）+ 吊车梁断面 + 钢轨小截面
      if (!ciP.isSuspended && Array.isArray(pmP.corbels)) {
        pmP.corbels.forEach(function (cb) {
          var pN = toScreen({ x: cb.x, y: cb.y, z: cb.z });
          var drawBracket = function (dir) {
            var ePx = Math.max(10, Math.min(28, ciP.ecc * scale));
            var bhPx = Math.max(7, Math.min(18, ciP.craneBeamH * scale));
            var bLen = ePx * 1.28;                      // 牛腿水平外伸总长
            var hRoot = Math.max(10, ePx * 0.92);       // 根部（柱侧）高度
            var hTip = Math.max(4.5, hRoot * 0.44);     // 外端高度（梯形牛腿）
            var x0 = pN.x, y0 = pN.y;
            var x1 = x0 + dir * bLen;
            ctx.save();
            ctx.fillStyle = cColFill;
            ctx.strokeStyle = cColStrk;
            ctx.lineWidth = 1.25;
            // 梯形牛腿本体
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y0);
            ctx.lineTo(x1, y0 + hTip);
            ctx.lineTo(x0, y0 + hRoot);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            // 顶盖承压板加粗线
            ctx.beginPath();
            ctx.moveTo(x0, y0 + 0.5);
            ctx.lineTo(x1, y0 + 0.5);
            ctx.lineWidth = 2.0;
            ctx.stroke();
            // 吊车梁横断面 + 顶部钢轨
            var gx = x0 + dir * ePx;
            var gw = Math.max(5, Math.min(9, bhPx * 0.48));
            ctx.lineWidth = 1.1;
            ctx.fillStyle = light ? "rgba(180,83,9,0.58)" : "rgba(251,191,36,0.58)";
            ctx.fillRect(gx - gw * 0.5, y0 - bhPx, gw, bhPx);
            ctx.strokeRect(gx - gw * 0.5, y0 - bhPx, gw, bhPx);
            ctx.fillStyle = cColStrk;
            ctx.fillRect(gx - gw * 0.3, y0 - bhPx - 2.5, gw * 0.6, 2.5);
            ctx.restore();
          };
          if (cb.hasRight) { drawBracket(1); }
          if (cb.hasLeft) { drawBracket(-1); }
        });
      }
      // 桥架轮廓包络（仅首榀清晰绘制）
      ciP.spanIndices.forEach(function (si) {
        var xa = pXs[si], xb = pXs[si + 1];
        var xL = xa + (ciP.isSuspended ? 0.4 : ciP.ecc);
        var xR = xb - (ciP.isSuspended ? 0.4 : ciP.ecc);
        if (xR <= xL + 0.5) { return; }
        var pBL = toScreen({ x: xL, y: 0, z: ciP.railTopH });
        var pBR = toScreen({ x: xR, y: 0, z: ciP.railTopH });
        var pTL = toScreen({ x: xL, y: 0, z: ciP.railTopH + ciP.Hcrane });
        var pTR = toScreen({ x: xR, y: 0, z: ciP.railTopH + ciP.Hcrane });
        ctx.save();
        ctx.fillStyle = ciP.allClearanceOk ? "rgba(245,158,11,0.08)" : "rgba(239,68,68,0.14)";
        ctx.strokeStyle = cEnvStrk;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(pBL.x, pBL.y); ctx.lineTo(pBR.x, pBR.y);
        ctx.lineTo(pTR.x, pTR.y); ctx.lineTo(pTL.x, pTL.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = cEnvStrk;
        ctx.font = "bold 10px Consolas, sans-serif";
        ctx.textAlign = "center";
        var midX = 0.5 * (pTL.x + pTR.x), midY = 0.5 * (pTL.y + pBL.y);
        var warnTag = !ciP.clearanceOk && !ciP.sideClearOk ? " · 顶/侧净距不足!"
          : (!ciP.clearanceOk ? " · 顶净空不足!"
          : (!ciP.sideClearOk ? " · 柱边净距不足!" : (" · 轨顶" + ciP.railTopH.toFixed(1) + "m")));
        var cTxt = (ciP.isSuspended ? "悬挂 " : "吊车 ") + ciP.Q + "t" + (ciP.nCranes >= 2 ? "×2" : "") + warnTag;
        ctx.fillText(cTxt, midX, midY + 3);
        ctx.restore();
      });
    }

    // 门式刚架荷载叠加预览（风荷载箭头 / 雪荷载分布 / 吊车集中力与偏心弯矩）
    var previewCase = (ui.tplType === "portal") ? ui.tplPortalPreview : "geo";
    var isCranePrev = (previewCase === "CDL" || previewCase === "CDR" || previewCase === "CTL" || previewCase === "CTR");
    if (ui.tplType === "portal" && isCranePrev) {
      var cBuckets = buildPortalFrameLoads(TPL_PARAMS.portal, geo, null, null);
      var cbk = cBuckets[previewCase];
      if (cbk && cbk.nodeLoads) {
        var cHex = light ? "#b45309" : "#fbbf24";
        Object.keys(cbk.nodeLoads).forEach(function (nk) {
          var nIdx = +nk;
          var nd = geo.nodes[nIdx];
          if (!nd || (geo.is3d && Math.abs(nd.y) > 1e-4)) { return; }
          var nl = cbk.nodeLoads[nk];
          var sp = toScreen(nd);
          ctx.save();
          ctx.strokeStyle = cHex;
          ctx.fillStyle = cHex;
          ctx.lineWidth = 2.0;
          if (Math.abs(nl.fz || 0) > 1e-3) {
            var aLen = Math.max(24, Math.min(44, Math.abs(nl.fz) * 0.34));
            var yTop = sp.y - aLen;
            ctx.beginPath(); ctx.moveTo(sp.x, yTop); ctx.lineTo(sp.x, sp.y - 2); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(sp.x, sp.y); ctx.lineTo(sp.x - 4, sp.y - 8); ctx.lineTo(sp.x + 4, sp.y - 8); ctx.closePath(); ctx.fill();
            var fzTxt = Math.abs(nl.fz).toFixed(1) + "kN";
            ctx.font = "bold 10px Consolas, monospace";
            var fzW = ctx.measureText(fzTxt).width + 8;
            var lblX = sp.x + (nd.x < 1e-3 ? -6 : (Math.abs(nd.x - (geo.portalMeta ? geo.portalMeta.totalL : 0)) < 1e-3 ? 6 : 0));
            var lblY = yTop - 16;
            ctx.fillStyle = light ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.88)";
            ctx.fillRect(lblX - fzW / 2, lblY - 7, fzW, 14);
            ctx.strokeStyle = cHex;
            ctx.lineWidth = 0.8;
            ctx.strokeRect(lblX - fzW / 2, lblY - 7, fzW, 14);
            ctx.fillStyle = cHex;
            ctx.textAlign = "center";
            ctx.fillText(fzTxt, lblX, lblY + 3.5);
          }
          if (Math.abs(nl.fx || 0) > 1e-3) {
            var dirX = nl.fx > 0 ? 1 : -1;
            var hLen = 36;
            ctx.strokeStyle = cHex;
            ctx.lineWidth = 2.0;
            ctx.beginPath(); ctx.moveTo(sp.x - dirX * hLen, sp.y); ctx.lineTo(sp.x - dirX * 2, sp.y); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(sp.x, sp.y); ctx.lineTo(sp.x - dirX * 8, sp.y - 4); ctx.lineTo(sp.x - dirX * 8, sp.y + 4); ctx.closePath(); ctx.fill();
            var fxTxt = (nl.fx > 0 ? "+" : "") + nl.fx.toFixed(1) + "kN";
            ctx.font = "bold 10px Consolas, monospace";
            var fxW = ctx.measureText(fxTxt).width + 6;
            var fxX = sp.x - dirX * (hLen + 4 + fxW / 2);
            ctx.fillStyle = light ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.88)";
            ctx.fillRect(fxX - fxW / 2, sp.y - 7, fxW, 14);
            ctx.fillStyle = cHex;
            ctx.textAlign = "center";
            ctx.fillText(fxTxt, fxX, sp.y + 3.5);
          }
          if (Math.abs(nl.my || 0) > 1e-3) {
            ctx.strokeStyle = cHex;
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            var ccw = nl.my < 0;
            ctx.arc(sp.x, sp.y, 13, ccw ? -0.4 : Math.PI - 0.4, ccw ? Math.PI + 0.5 : 0.4, ccw);
            ctx.stroke();
            var mTxt = "M=" + nl.my.toFixed(1);
            ctx.font = "9px Consolas, monospace";
            var mW = ctx.measureText(mTxt).width + 6;
            ctx.fillStyle = light ? "rgba(255,255,255,0.9)" : "rgba(15,23,42,0.86)";
            ctx.fillRect(sp.x - mW / 2, sp.y + 17, mW, 12);
            ctx.fillStyle = cHex;
            ctx.textAlign = "center";
            ctx.fillText(mTxt, sp.x, sp.y + 26);
          }
          ctx.restore();
        });
      }
    } else if (ui.tplType === "portal" && previewCase !== "geo") {
      var ldBuckets = buildPortalFrameLoads(TPL_PARAMS.portal, geo, null, null);
      var lb = ldBuckets[previewCase];
      if (lb && lb.memLoads) {
        var maxQ = 0;
        Object.keys(lb.memLoads).forEach(function (mk) {
          lb.memLoads[mk].forEach(function (ld) {
            if (ld.type === "udl") { maxQ = Math.max(maxQ, Math.abs(ld.q)); }
            else if (ld.type === "trap") { maxQ = Math.max(maxQ, Math.abs(ld.q1), Math.abs(ld.q2)); }
          });
        });
        maxQ = Math.max(0.1, maxQ);
        var isWindPrev = (previewCase === "WxL" || previewCase === "WxR");
        var colHex = isWindPrev ? (light ? "#059669" : "#34d399") : (light ? "#0284c7" : "#7dd3fc");
        var fillRgba = isWindPrev ? "rgba(52,211,153,0.16)" : "rgba(56,189,248,0.22)";
        var maxOffPx = 38;
        Object.keys(lb.memLoads).forEach(function (mk) {
          var mi = +mk;
          var m = geo.members[mi];
          if (!m || m.frameIdx > 0) { return; } // 3D 时仅清晰绘制首榀荷载避免遮挡
          var nA = geo.nodes[m.a], nB = geo.nodes[m.b];
          var dx = nB.x - nA.x, dz = nB.z - nA.z, L = Math.hypot(dx, dz) || 1;
          // 局部法向单位矢量（与 solver.js 严格一致）
          var isVert = Math.abs(dz / L) > 0.99;
          var nxG = isVert ? (geo.is3d ? 1 : -1) : (-dz / L);
          var nzG = isVert ? 0 : (dx / L);
          lb.memLoads[mk].forEach(function (ld) {
            var c0 = ld.type === "trap" ? ld.c : 0;
            var d0 = ld.type === "trap" ? ld.d : L;
            var q1 = ld.type === "trap" ? ld.q1 : ld.q;
            var q2 = ld.type === "trap" ? ld.q2 : ld.q;
            if (Math.abs(q1) < 1e-6 && Math.abs(q2) < 1e-6) { return; }
            var t1 = c0 / L, t2 = d0 / L;
            var p1 = { x: nA.x + dx * t1, y: nA.y, z: nA.z + dz * t1 };
            var p2 = { x: nA.x + dx * t2, y: nA.y, z: nA.z + dz * t2 };
            var sp1 = toScreen(p1), sp2 = toScreen(p2);
            // 屏幕上的局部 +q 方向
            var pOff1 = toScreen({ x: p1.x + nxG, y: p1.y, z: p1.z + nzG });
            var ux = pOff1.x - sp1.x, uy = pOff1.y - sp1.y;
            var ul = Math.hypot(ux, uy) || 1;
            ux /= ul; uy /= ul;
            // 风荷载：箭头指向杆件(压)或背离杆件(吸)；雪荷载：画在屋面上方指向下
            function tipOf(sp, qVal) {
              var mag = (Math.abs(qVal) / maxQ) * maxOffPx;
              if (isWindPrev) {
                var dirS = qVal >= 0 ? -1 : 1; // +q 方向受力 => 箭头尾在 -nx 侧指向杆件
                return { x: sp.x + ux * dirS * mag, y: sp.y + uy * dirS * mag, pull: (qVal > 0 && !isVert) || (m.wallSide === "L" && qVal < 0) || (m.wallSide === "R" && qVal > 0) };
              }
              var magS = Math.max(8, mag);
              return { x: sp.x + ux * magS, y: sp.y + uy * magS };
            }
            var o1 = tipOf(sp1, q1), o2 = tipOf(sp2, q2);
            ctx.save();
            ctx.fillStyle = fillRgba;
            ctx.strokeStyle = colHex;
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.moveTo(sp1.x, sp1.y);
            ctx.lineTo(o1.x, o1.y);
            ctx.lineTo(o2.x, o2.y);
            ctx.lineTo(sp2.x, sp2.y);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            // 绘制分布箭头
            var nArr = Math.max(2, Math.min(6, Math.round(Math.hypot(sp2.x - sp1.x, sp2.y - sp1.y) / 28)));
            for (var ai = 0; ai <= nArr; ai++) {
              var f = ai / nArr;
              var qA = q1 + (q2 - q1) * f;
              var bs = { x: sp1.x + (sp2.x - sp1.x) * f, y: sp1.y + (sp2.y - sp1.y) * f };
              var tp = tipOf(bs, qA);
              ctx.beginPath(); ctx.moveTo(tp.x, tp.y); ctx.lineTo(bs.x, bs.y); ctx.stroke();
            }
            // 中点标注 kN/m
            var qMid = 0.5 * (q1 + q2);
            var xmTxt = 0.5 * (o1.x + o2.x), ymTxt = 0.5 * (o1.y + o2.y);
            ctx.fillStyle = colHex;
            ctx.font = "10px Consolas, monospace";
            ctx.textAlign = "center";
            var labelTxt = isWindPrev ? ((qMid >= 0 ? "+" : "") + qMid.toFixed(2)) : Math.abs(qMid).toFixed(2);
            ctx.fillText(labelTxt, xmTxt, ymTxt - 3);
            ctx.restore();
          });
        });
      }
    }

    // 节点与支座符号
    geo.nodes.forEach(function (n, idx) {
      var q = spts[idx];
      if (n.bc) {
        var isFix = !!(n.bc.ry || n.bc.rx);
        ctx.fillStyle = isFix ? "#3b82f6" : "#10b981";
        if (isFix) {
          ctx.fillRect(q.x - 6, q.y, 12, 6);
        } else {
          ctx.beginPath();
          ctx.moveTo(q.x, q.y + 1);
          ctx.lineTo(q.x - 5, q.y + 9);
          ctx.lineTo(q.x + 5, q.y + 9);
          ctx.closePath();
          ctx.fill();
        }
      }
      ctx.fillStyle = light ? "#0f172a" : "#e2e8f0";
      ctx.beginPath();
      ctx.arc(q.x, q.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    });

    // 复杂钢结构：DXF 图层图例 + 竖向树冠荷载(D+L) / 自动风荷载(Wx/Wy) 箭头预览
    if (ui.tplType === "complex_steel" && geo.complexMeta) {
      var pcPrev = TPL_PARAMS.complex_steel;
      var cmPrev = geo.complexMeta;
      // 左上角图层颜色图例
      if (cmPrev.layers && cmPrev.layers.length) {
        ctx.save();
        var lyY = 14;
        ctx.font = "10.5px system-ui, sans-serif";
        ctx.textAlign = "left";
        cmPrev.layers.slice(0, 6).forEach(function (ly) {
          var lc = complexLayerColor(ly.name, light);
          ctx.fillStyle = lc;
          ctx.fillRect(12, lyY - 7, 10, 4);
          ctx.fillStyle = light ? "#334155" : "#cbd5e1";
          var secLbl = (pcPrev.layerSections && pcPrev.layerSections[ly.name]) || pcPrev.defaultSecStr || "";
          ctx.fillText(ly.name + " (" + ly.count + "根 · " + secLbl + ")", 27, lyY - 2);
          lyY += 15;
        });
        ctx.restore();
      }
      if (ui.tplComplexPreview === "DL" && pcPrev.applyLoads) {
        var dlPrev = buildComplexSteelLoads(pcPrev, geo, null);
        var dlCol = light ? "#dc2626" : "#f87171";
        Object.keys(dlPrev.D.nodeLoads || {}).forEach(function (nk) {
          var idxN = +nk;
          var sp = spts[idxN];
          if (!sp) { return; }
          var fzD = Math.abs((dlPrev.D.nodeLoads[nk] && dlPrev.D.nodeLoads[nk].fz) || 0);
          var fzL = Math.abs((dlPrev.L.nodeLoads[nk] && dlPrev.L.nodeLoads[nk].fz) || 0);
          var fTot = fzD + fzL;
          if (fTot < 1e-4) { return; }
          ctx.save();
          ctx.strokeStyle = dlCol; ctx.fillStyle = dlCol; ctx.lineWidth = 1.8;
          ctx.beginPath(); ctx.moveTo(sp.x, sp.y - 28); ctx.lineTo(sp.x, sp.y - 3); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(sp.x, sp.y - 1); ctx.lineTo(sp.x - 3.5, sp.y - 8); ctx.lineTo(sp.x + 3.5, sp.y - 8); ctx.closePath(); ctx.fill();
          ctx.font = "9.5px Consolas, monospace"; ctx.textAlign = "center";
          ctx.fillText("-" + fTot.toFixed(1) + "kN", sp.x, sp.y - 31);
          ctx.restore();
        });
      } else if ((ui.tplComplexPreview === "Wx" || ui.tplComplexPreview === "Wy") && pcPrev.applyAutoWind) {
        var wPrev = buildComplexSteelPreviewWind(pcPrev, geo);
        var wBucket = wPrev && wPrev[ui.tplComplexPreview];
        if (wBucket && wBucket.nodeLoads) {
          var wCol = light ? "#0284c7" : "#38bdf8";
          var isWyP = (ui.tplComplexPreview === "Wy");
          Object.keys(wBucket.nodeLoads).forEach(function (nidStr) {
            var nIdx = (+nidStr) - 1;
            var nd = geo.nodes[nIdx];
            var nl = wBucket.nodeLoads[nidStr];
            if (!nd || !nl) { return; }
            var fv = isWyP ? (nl.fy || 0) : (nl.fx || 0);
            if (Math.abs(fv) < 1e-4) { return; }
            var spEnd = spts[nIdx];
            var dirVec = isWyP
              ? { x: nd.x, y: nd.y - 1.8 * Math.sign(fv), z: nd.z }
              : { x: nd.x - 1.8 * Math.sign(fv), y: nd.y, z: nd.z };
            var spStart = toScreen(dirVec);
            var dxA = spEnd.x - spStart.x, dyA = spEnd.y - spStart.y;
            var lenA = Math.hypot(dxA, dyA) || 1;
            var ux = dxA / lenA, uy = dyA / lenA;
            var aPx = Math.max(24, Math.min(44, lenA));
            var sx0 = spEnd.x - ux * aPx, sy0 = spEnd.y - uy * aPx;
            ctx.save();
            ctx.strokeStyle = wCol; ctx.fillStyle = wCol; ctx.lineWidth = 1.9;
            ctx.beginPath(); ctx.moveTo(sx0, sy0); ctx.lineTo(spEnd.x - ux * 3, spEnd.y - uy * 3); ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(spEnd.x, spEnd.y);
            ctx.lineTo(spEnd.x - ux * 8 - uy * 3.5, spEnd.y - uy * 8 + ux * 3.5);
            ctx.lineTo(spEnd.x - ux * 8 + uy * 3.5, spEnd.y - uy * 8 - ux * 3.5);
            ctx.closePath(); ctx.fill();
            ctx.font = "9.5px Consolas, monospace"; ctx.textAlign = "center";
            ctx.fillText(fv.toFixed(1) + "kN", sx0, sy0 - 4);
            ctx.restore();
          });
        }
      }
    }

    // 右下角统计角标
    var metaEl = $("tplPreviewMeta");
    if (metaEl) {
      var extraTxt = "";
      if (ui.tplType === "portal" && geo.portalMeta) {
        var pm = geo.portalMeta;
        extraTxt = " · " + pm.spans.length + "跨(总宽" + pm.totalL.toFixed(1) + "m) · 脊高" + pm.ridgeH.toFixed(2) + "m";
        if (previewCase !== "geo") { extraTxt += " · 预览:" + previewCase + "(kN/m)"; }
      } else if (ui.tplType === "complex_steel" && geo.complexMeta) {
        var cm2 = geo.complexMeta;
        var mLblMap = { buckling: "特征值屈曲法", second_order_elastic: "二阶弹性法§5.4", direct_elastic: "二阶直接法§5.5" };
        extraTxt = " · " + (cm2.layers ? cm2.layers.length : 0) + "图层 · H=" + (cm2.bounds ? cm2.bounds.height.toFixed(1) : "0") + "m · " +
          (mLblMap[TPL_PARAMS.complex_steel.stabilityMethod] || "特征值屈曲法");
      }
      metaEl.textContent = (geo.is3d ? "3D 预览（可拖拽旋转） · " : "2D 立面预览 · ") +
        geo.nodes.length + " 节点 · " + geo.members.length + " 杆件" + (geo.areas.length ? (" · " + geo.areas.length + " 面") : "") + extraTxt;
    }
  }

  function syncCraneLiveUI(body, p) {
    if (!body || ui.tplType !== "portal") { return; }
    var pmK = getPortalMeta(p);
    var csK = getPortalCraneSummary(p, pmK);
    var corbelChip = body.querySelector('[data-crane-chip="corbel"]');
    if (corbelChip) {
      corbelChip.textContent = "牛腿 " + (csK.isSuspended ? "无" : (csK.corbelH.toFixed(2) + "m"));
    }
    var psiChip = body.querySelector('[data-crane-chip="psi"]');
    if (psiChip) {
      var psiCC = (p.craneIsHardHook || p.craneDuty === "A8") ? 0.95 : 0.70;
      psiChip.textContent = "ψc=" + psiCC.toFixed(2);
    }
    var kpRefresh = body.querySelector('[data-crane-kpi="1"]');
    if (kpRefresh) {
      kpRefresh.innerHTML =
        '<div class="tpl-kpi">牛腿顶标高<b>' + (csK.isSuspended ? "悬挂无牛腿" : (csK.corbelH.toFixed(2) + " m")) + '</b></div>' +
        '<div class="tpl-kpi">Dmax / Dmin<b>' + csK.DmaxInt.toFixed(1) + ' / ' + csK.DminInt.toFixed(1) + ' kN</b></div>' +
        '<div class="tpl-kpi">Tmax (单轨)<b>' + csK.TmaxInt.toFixed(2) + ' kN</b></div>';
    }
    var clrNote = body.querySelector('[data-crane-note="clearance"]');
    if (clrNote) {
      clrNote.className = "tpl-pkpm-note " + (csK.clearanceOk ? "ok" : "warn");
      clrNote.innerHTML = csK.clearanceOk
        ? ('✔ 顶部净空：' + pmK.eaveH.toFixed(2) + ' − (' + csK.railTopH.toFixed(2) + ' + ' + csK.Hcrane.toFixed(2) + ') = <b>' + csK.clearance.toFixed(2) + 'm</b> ≥ ' + csK.clearanceMin.toFixed(2) + 'm ｜ ySum=' + csK.ySumInt.toFixed(2) + '/' + csK.ySumEnd.toFixed(2))
        : ('⚠ 顶部净空不足（余量 ' + csK.clearance.toFixed(2) + 'm < ' + csK.clearanceMin.toFixed(2) + 'm），建议檐高 ≥ <b>' + csK.recommendedEaveH.toFixed(1) + 'm</b>');
    }
    var sideNote = body.querySelector('[data-crane-note="sideClear"]');
    if (sideNote) {
      if (csK.isSuspended) {
        sideNote.className = "tpl-pkpm-note ok";
        sideNote.innerHTML = '✔ 悬挂式（LX）无牛腿，请按样本核对轨端至柱翼缘净距 ≥ ' + csK.sideClearMin.toFixed(2) + 'm。';
      } else {
        sideNote.className = "tpl-pkpm-note " + (csK.sideClearOk ? "ok" : "warn");
        var axLblK = csK.axisShift && csK.axisShift.mode === "bot_center" ? "柱心定位" : (csK.axisShift && csK.axisShift.mode === "outer_offset" ? ("距外皮" + Math.round(csK.axisShift.offsetMm) + "mm") : "外柱皮定位");
        sideNote.innerHTML = csK.sideClearOk
          ? ('✔ 柱边净距(' + axLblK + ')：λ=' + csK.ecc.toFixed(2) + ' − 柱内皮(' + csK.edgeInnerAtRail.toFixed(3) + ') − B₁(' + csK.endOverhang.toFixed(2) + ') = <b>' + csK.sideClear.toFixed(2) + 'm</b> ≥ ' + csK.sideClearMin.toFixed(2) + 'm')
          : ('⚠ 柱边净距不足(' + axLblK + '：<b>' + csK.sideClear.toFixed(2) + 'm</b> < ' + csK.sideClearMin.toFixed(2) + 'm），建议增大 λ ≥ <b>' + csK.recommendedEcc.toFixed(2) + 'm</b> 或调整边柱定位/上柱高！');
      }
    }
    var flushNodes = body.querySelectorAll('[data-crane-note="flushOuter"]');
    flushNodes.forEach(function (el) {
      el.textContent = csK.flushOuter
        ? ('外移 ' + Math.round(csK.outerShift * 1000) + ' mm（刚臂+梁端外移）')
        : '柱轴线对齐（无外移）';
    });
  }

  function renderTemplateParams() {
    var body = $("tplParamBody");
    if (!body) { return; }
    var p = TPL_PARAMS[ui.tplType];
    var h = [];

    // 统一 3 列 PKPM 紧凑表格助手（所有模板与门刚 5 个分页共用）
    function tpCell(lbl, bodyHtml, unit, noUnitSpan) {
      if (noUnitSpan) {
        return '<td class="lbl" title="' + esc(lbl) + '">' + esc(lbl) + '</td>' +
          '<td class="val" colspan="2">' + bodyHtml + '</td>';
      }
      return '<td class="lbl" title="' + esc(lbl) + '">' + esc(lbl) + '</td>' +
        '<td class="val">' + bodyHtml + '</td>' +
        '<td class="unit">' + esc(unit || "") + '</td>';
    }
    function tpNum(k, val, step, min, max) {
      return '<input type="number" data-tp="' + k + '" step="' + step + '"' +
        (min != null ? (' min="' + min + '"') : '') + (max != null ? (' max="' + max + '"') : '') +
        ' value="' + esc(val) + '" />';
    }
    function tpTxt(k, val, disabled) {
      return '<input type="text" data-tp="' + k + '" value="' + esc(val) + '"' + (disabled ? ' disabled' : '') + ' />';
    }
    function tpSel(k, opts, cur, disabled) {
      return '<select data-tp="' + k + '"' + (disabled ? ' disabled' : '') + '>' +
        opts.map(function (o) {
          var v = o[0], t = o[1];
          return '<option value="' + esc(v) + '"' + (String(cur) === String(v) ? ' selected' : '') + '>' + esc(t) + '</option>';
        }).join("") + '</select>';
    }
    function tpChkCell(lbl, k, checked, disabled) {
      return '<td class="lbl" title="' + esc(lbl) + '">' + esc(lbl) + '</td>' +
        '<td class="val chk-cell" colspan="2"><input type="checkbox" data-tp="' + k + '"' +
        (checked ? ' checked' : '') + (disabled ? ' disabled' : '') + ' /></td>';
    }

    if (ui.tplType === "portal") {
      var pm = getPortalMeta(p);
      var sub = ui.tplPortalSub || "geo";
      var portalTip = "开间数 = 1 生成单榀 2D 刚架；≥ 2 生成 3D 门式刚架（含系杆及可选柱间支撑）。可在右侧画布上方切换预览风/雪/吊车工况。";
      h.push('<div class="tpl-sec-ttl"><span>门式刚架（PKPM STS 风格）</span>' + tipHTML(portalTip) + '</div>');
      h.push('<div class="tpl-subtabs">' +
        '<button type="button" data-psub="geo"' + (sub === "geo" ? ' class="active"' : '') + '>基本信息</button>' +
        '<button type="button" data-psub="sec"' + (sub === "sec" ? ' class="active"' : '') + '>截面·稳定</button>' +
        '<button type="button" data-psub="wind"' + (sub === "wind" ? ' class="active"' : '') + '>恒活·风</button>' +
        '<button type="button" data-psub="snow"' + (sub === "snow" ? ' class="active"' : '') + '>雪工况</button>' +
        '<button type="button" data-psub="crane"' + (sub === "crane" ? ' class="active"' : '') + '>' + (p.hasCrane ? '吊车●' : '吊车') + '</button>' +
      '</div>');

      if (sub === "geo") {
        var axShiftGeo = getPortalEdgeAxisShift(p);
        var isOffsetMode = axShiftGeo.mode === "outer_offset";
        var shiftDesc = axShiftGeo.mode === "bot_center"
          ? "按标准跨度下柱中心建模（受力偏安全，绘图改外柱皮时需重校吊车净距）"
          : (axShiftGeo.mode === "outer_offset"
            ? ("边柱外皮外偏轴线 " + Math.round(axShiftGeo.offsetMm) + "mm，柱轴向里偏 " + Math.round(axShiftGeo.inwardShift * 1000) + "mm")
            : ("边柱外皮压定位轴线，柱轴向里偏移 h/2 = " + Math.round(axShiftGeo.inwardShift * 1000) + "mm"));
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>基本信息、跨度、柱脚与吊车模式</span><span class="tpl-pkpm-chip">' + pm.spans.length + '跨 · ' + pm.totalL.toFixed(1) + 'm</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr><td class="lbl">各跨跨度</td><td class="val" colspan="5">' + tpTxt("spans", p.spans) + '</td>' +
                tpCell("钢材牌号", tpSel("matKey", [["Q235", "Q235"], ["Q345", "Q345"], ["Q355", "Q355"]], p.matKey), "", true) + '</tr>' +
            '<tr>' + tpCell("屋面形式", tpSel("roofType", [["double", "多跨双坡"], ["multiDouble", "单一大双坡"], ["single", "单坡屋面"]], p.roofType), "", true) +
                     tpCell("檐口标高", tpNum("eaveH", p.eaveH, 0.5, 2.5), "m") +
                     tpCell("屋面坡度", tpNum("slope", p.slope, 0.01, 0, 0.5), "") + '</tr>' +
            '<tr>' + tpCell("底板标高", tpNum("baseElev", p.baseElev != null ? p.baseElev : 0, 0.05, -5.0, 2.0), "m") +
                     '<td colspan="6" class="unit" data-base-elev-note="1" style="text-align:left;padding-left:6px">柱脚底板相对 ±0.000 标高（如 -0.35m）· 实际柱高 = <b>' + pm.colH.toFixed(2) + ' m</b>（檐口 ' + pm.eaveH.toFixed(2) + ' − 底板 ' + pm.baseElev.toFixed(2) + '）</td></tr>' +
            '<tr>' + tpCell("开间数", tpNum("baysY", p.baysY, 1, 1, 12), "跨") +
                     tpCell("柱距 S", tpNum("baySpacing", p.baySpacing, 0.5, 2), "m") +
                     tpCell("边柱脚", tpSel("outerSupport", [["pin", "铰接"], ["fixed", "刚接"]], p.outerSupport), "", true) + '</tr>' +
            '<tr>' + tpCell("边柱轴线", tpSel("colAlignMode", [["outer_flush", "1.外柱皮(默认)"], ["bot_center", "2.柱脚截面中心"], ["outer_offset", "3.距离外柱皮xx"]], axShiftGeo.mode), "", true) +
                     tpCell("距外柱皮", tpNum("colOuterOffsetMm", p.colOuterOffsetMm != null ? p.colOuterOffsetMm : 200, 50, 0, 500), "mm") +
                     tpCell("中柱脚", tpSel("innerSupport", [["pin", "铰接"], ["fixed", "刚接"]], p.innerSupport, p.innerRocker), "", true) + '</tr>' +
            '<tr><td colspan="9" class="unit" data-axis-note="1" style="text-align:left;padding-left:6px">ℹ ' + esc(shiftDesc) + (isOffsetMode ? '' : '（选模式3可调距外柱皮 100/200mm）') + '</td></tr>' +
            '<tr>' + tpChkCell("中柱摇摆", "innerRocker", !!p.innerRocker) +
                     tpChkCell("柱间支撑", "hasBracing", !!p.hasBracing) +
                     tpChkCell("是否有吊车", "hasCrane", !!p.hasCrane) + '</tr>' +
            '<tr><td colspan="9" class="unit" style="text-align:left;padding-left:6px">' + (p.hasCrane ? '已开启吊车（默认刚接柱脚 + 阶形柱：下柱600/上柱350 + 外皮平齐）' : '勾选「是否有吊车」后自动设为刚接柱脚与阶形柱（下柱600 / 上柱350）') + '</td></tr>' +
            ((pm.spans.length === 1 || p.roofType === "multiDouble")
              ? ('<tr>' + tpChkCell("屋脊摇摆", "midCol", !!p.midCol) +
                     '<td colspan="6" class="unit" style="text-align:center">单跨或单一大双坡可增设屋脊摇摆柱</td></tr>')
              : '') +
          '</table>' +
        '</div>');
        h.push('<div class="tpl-kpi-strip" style="margin-top:0">' +
          '<div class="tpl-kpi">跨数 / 总宽<b>' + pm.spans.length + ' 跨 · ' + pm.totalL.toFixed(1) + ' m</b></div>' +
          '<div class="tpl-kpi">最大脊高<b>' + pm.ridgeH.toFixed(2) + ' m</b></div>' +
          '<div class="tpl-kpi">屋面倾角<b>' + pm.alphaDeg.toFixed(1) + '°</b></div>' +
        '</div>');
      } else if (sub === "sec") {
        var secTip = "原生支持变截面：输入 H(h1~h2)×b×tw×tf（单位 mm）。无吊车或悬挂式时上柱灰显为单段整柱；开启吊车后上柱可编辑（输入不同截面自动按阶形柱在牛腿标高处分段，并联动 A.0.5）。斜梁支持 2~3 段左右坡镜像对称。";
        var curSegMode = parseInt(p.beamSegMode, 10);
        if (curSegMode !== 1 && curSegMode !== 2 && curSegMode !== 3) { curSegMode = 3; }
        var hasUpCol = !!(p.hasCrane && !p.craneIsSuspended);
        var colBadge = !p.hasCrane ? "无吊车（整柱）" : (p.craneIsSuspended ? "LX悬挂（整柱）" : (p.craneColMode === "stepped" ? "阶形柱（分段）" : "牛腿柱（可输上柱）"));
        // 卡片 1：钢柱截面（下柱 / 上柱 分开，没吊车上柱灰显，有吊车可输）
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>钢柱截面（下柱 / 上柱 · 单位 mm）</span><span style="display:flex;align-items:center;gap:4px"><span class="tpl-pkpm-chip">' + colBadge + '</span>' + tipHTML(secTip) + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr><td class="lbl">下边柱</td><td class="val" colspan="3">' + tpTxt("colSecStr", p.colSecStr) + '</td>' +
                '<td class="lbl">上边柱</td><td class="val" colspan="4">' + tpTxt("upperColSecStr", hasUpCol ? (p.upperColSecStr || "H350×200×8×12") : "（无吊车）", !hasUpCol) + '</td></tr>' +
            '<tr><td class="lbl">下中柱</td><td class="val" colspan="3">' + tpTxt("midColSecStr", p.midColSecStr) + '</td>' +
                '<td class="lbl">上中柱</td><td class="val" colspan="4">' + tpTxt("upperMidColSecStr", hasUpCol ? (p.upperMidColSecStr || p.upperColSecStr || "H350×200×8×12") : "（无吊车）", !hasUpCol) + '</td></tr>' +
            '<tr><td class="lbl">系杆支撑</td><td class="val" colspan="3">' + tpTxt("tieSecStr", p.tieSecStr) + '</td>' +
                '<td class="lbl">柱构造</td><td class="val" colspan="4">' + tpSel("craneColMode", [["corbel", "牛腿柱（等/变连续）"], ["stepped", "阶形柱（联动 A.0.5）"]], hasUpCol ? (p.craneColMode === "stepped" ? "stepped" : "corbel") : "corbel", !hasUpCol) + '</td></tr>' +
            ((hasUpCol && p.craneColMode === "stepped")
              ? (function () {
                  var csSec = getPortalCraneSummary(p, pm);
                  return '<tr>' + tpChkCell("边柱外皮平齐", "steppedColFlushOuter", !!p.steppedColFlushOuter) +
                    '<td colspan="6" class="unit" data-crane-note="flushOuter" style="text-align:left;padding-left:6px">' +
                    (csSec.flushOuter ? ('外移 ' + Math.round(csSec.outerShift * 1000) + ' mm（刚臂+梁端外移）') : '柱轴线对齐（无外移）') +
                    '</td></tr>';
                })()
              : '') +
          '</table>' +
        '</div>');
        // 卡片 2：屋面斜梁截面（独立分栏）
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>屋面斜梁截面（分段模式 · 单位 mm）</span><span class="tpl-pkpm-chip">' + esc(p.matKey) + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr><td class="lbl">分段模式</td><td class="val" colspan="5">' + tpSel("beamSegMode", [[3, "3 段（近柱变 + 中间等 + 跨中段 · 推荐）"], [2, "2 段（近柱变 + 其余等）"], [1, "1 段（整坡单段）"]], curSegMode) + '</td>' +
                '<td class="unit" colspan="3" style="text-align:center">左右坡镜像</td></tr>' +
            (curSegMode === 1
              ? ('<tr><td class="lbl">整坡斜梁</td><td class="val" colspan="8">' + tpTxt("beamSecStr", p.beamSecStr) + '</td></tr>')
              : ('<tr><td class="lbl">近柱段长</td><td class="val">' + tpNum("beamSeg1Len", p.beamSeg1Len || 3.0, 0.2, 0.5, 12) + '</td><td class="unit">m</td>' +
                     '<td class="lbl">近柱截面</td><td class="val" colspan="5">' + tpTxt("beamSeg1SecStr", p.beamSeg1SecStr || p.beamSecStr) + '</td></tr>' +
                 '<tr><td class="lbl">中段截面</td><td class="val" colspan="8">' + tpTxt("beamSeg2SecStr", p.beamSeg2SecStr || "H350×220×8×12") + '</td></tr>' +
                 (curSegMode === 3
                   ? ('<tr><td class="lbl">跨中段长</td><td class="val">' + tpNum("beamSeg3Len", p.beamSeg3Len || 2.5, 0.2, 0.5, 12) + '</td><td class="unit">m</td>' +
                          '<td class="lbl">跨中截面</td><td class="val" colspan="5">' + tpTxt("beamSeg3SecStr", p.beamSeg3SecStr || "H350×220×8×12") + '</td></tr>')
                   : ''))) +
          '</table>' +
        '</div>');
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>稳定设计方法与面外侧向支撑</span>' +
            tipHTML("① A.0.8 仅适用单层等高无阶形 2D 门刚；② A.0.1~A.0.6 含 A.0.5 阶形柱与 A.0.6 摇摆柱 η；③ 屈曲法仅 2D；④ 二阶弹性法含 ±X 假想力与 K+Kg；⑤ 直接分析法按 GB 50017 §5.5.7 免 μ/φx/φy。") +
          '</div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr><td class="lbl">稳定方法</td><td class="val" colspan="8">' + tpSel("inPlaneMethod", [
              ["gb51022_a08", "GB 51022 附录 A.0.8 整体侧向刚度法（默认）"],
              ["gb51022_a", "GB 51022 附录 A.0.1~A.0.6（含阶形柱/摇摆柱）"],
              ["gb50017_e", "GB 50017 附录 E 框架柱计算长度系数法（白盒推导）"],
              ["buckling", "一阶弹性屈曲模态反算法（仅 2D）"],
              ["second_order_elastic", "GB 50017 §5.4 二阶弹性法（假想力 + K+Kg）"],
              ["direct_elastic", "GB 50017 §5.5 直接分析法（免 μ/φx/φy）"]
            ], p.inPlaneMethod || "gb51022_a08") + '</td></tr>' +
            '<tr>' + tpCell("上翼侧撑", tpNum("l1Top", p.l1Top || 1.5, 0.5, 0.5), "m") +
                     tpCell("下翼隅撑", tpNum("l1Bot", p.l1Bot || 3.0, 0.5, 0.5), "m") +
                     '<td colspan="3" class="unit" style="text-align:center">l1,top / l1,bot</td></tr>' +
          '</table>' +
        '</div>');
      } else if (sub === "wind") {
        var windTip = "参考高度 0.5(H+H脊)=" + (0.5 * (pm.eaveH + pm.ridgeH)).toFixed(2) + "m → μz=" + pm.muZ.toFixed(3) + "，wk0=" + (numVal(p.windBeta, 1) * pm.muZ * numVal(p.w0, 0.45)).toFixed(3) + " kN/m²；组合中定向风不反号并含 1.0D+1.5W 防上拔。";
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>屋面恒活荷载与总开关</span><span style="display:flex;align-items:center;gap:4px"><span class="tpl-pkpm-chip">GB 51022</span>' + tipHTML(windTip) + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr>' + tpChkCell("自动荷载", "applyLoads", !!p.applyLoads) +
                     tpChkCell("计入自重", "autoSelfWeight", !!p.autoSelfWeight) +
                     tpChkCell("自动风载", "applyWind", !!p.applyWind) + '</tr>' +
            '<tr>' + tpCell("屋面恒载", tpNum("roofD", p.roofD, 0.05, 0), "kN/m²") +
                     tpCell("屋面活载", tpNum("roofL", p.roofL, 0.05, 0), "kN/m²") +
                     tpChkCell("双风向", "windBothDir", !!p.windBothDir, !p.applyWind) + '</tr>' +
          '</table>' +
        '</div>');
        if (p.applyWind) {
          var wpOpts = Object.keys(PORTAL_WIND_PRESETS).map(function (k) { return [k, PORTAL_WIND_PRESETS[k].name]; });
          h.push('<div class="tpl-pkpm-group">' +
            '<div class="tpl-pkpm-head"><span>风荷载参数与体型系数 μs</span><span class="tpl-pkpm-chip">μz=' + pm.muZ.toFixed(2) + '</span></div>' +
            '<table class="tpl-pkpm-grid">' +
              '<tr><td class="lbl">规范预设</td><td class="val" colspan="8">' + tpSel("windPreset", wpOpts, p.windPreset) + '</td></tr>' +
              '<tr>' + tpCell("基本风压", tpNum("w0", p.w0, 0.05, 0.05), "kN/m²") +
                       tpCell("粗糙度", tpSel("windRoughness", [["A", "A 类"], ["B", "B 类"], ["C", "C 类"], ["D", "D 类"]], p.windRoughness), "", true) +
                       tpCell("调整 β", tpNum("windBeta", p.windBeta, 0.05, 0.5), "") + '</tr>' +
              '<tr>' + tpCell("迎风墙", tpNum("muWallW", p.muWallW, 0.05), "") +
                       tpCell("迎风屋面", tpNum("muRoofW", p.muRoofW, 0.05), "") +
                       tpCell("背风屋面", tpNum("muRoofL", p.muRoofL, 0.05), "") + '</tr>' +
              '<tr>' + tpCell("背风墙", tpNum("muWallL", p.muWallL, 0.05), "") +
                       '<td colspan="6" class="unit" style="text-align:center">负值表示风吸力 · 含 1.0D+1.5W 防上拔组合</td></tr>' +
            '</table>' +
          '</div>');
        }
      } else if (sub === "snow") {
        var snowTip = "坡度折减系数 μslope=" + pm.muSlope.toFixed(2) + "（α=" + pm.alphaDeg.toFixed(1) + "°）；斜梁按 cos²α 分解并补偿等效节点轴向力，竖向平衡严格精确。组合时 S1~S4 与屋面活载 L 互斥。";
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>雪荷载多工况（GB 50009 表7.2.1）</span><span style="display:flex;align-items:center;gap:4px"><span class="tpl-pkpm-chip">μslope=' + pm.muSlope.toFixed(2) + '</span>' + tipHTML(snowTip) + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr>' + tpChkCell("自动雪载", "applySnow", !!p.applySnow) +
                     tpCell("基本雪压", tpNum("s0", p.s0, 0.05, 0), "kN/m²") +
                     tpCell("轻坡系数", tpSel("snowMode", [["0.5_1.0", "0.5/1.0"], ["0_1.0", "0.0/1.0"]], p.snowMode), "", true) + '</tr>' +
            (p.applySnow
              ? ('<tr>' + tpChkCell("S1 均匀雪", "snowUni", !!p.snowUni) +
                          tpChkCell("S2 左不均", "snowLeft", !!p.snowLeft) +
                          tpChkCell("S3 右不均", "snowRight", !!p.snowRight) + '</tr>' +
                 '<tr>' + tpChkCell("S4 谷线雪", "snowValley", !!p.snowValley, !pm.hasValley) +
                          '<td colspan="6" class="unit" style="text-align:center">' + (pm.hasValley ? "梯形 μr=1.4→0.5 · 与活载 L 互斥" : "仅多跨双坡带天沟可用") + '</td></tr>')
              : '') +
          '</table>' +
        '</div>');
      } else if (sub === "crane") {
        var csUI = getPortalCraneSummary(p, pm);
        var CLui = getCraneLibUI();
        var craneTip = "对标 PKPM STS 门刚吊车模块：① 支持等/变截面牛腿柱与阶形柱（阶形柱自动联动 GB 51022 附录 A.0.5，支持边柱外皮平齐显式偏移与刚臂）；② 内置北起梁式（LD/LX/LH）与大起大重桥式（QD/QDY）吊车库（含 A3~A8 多工作制）；③ 组合与 PKPM 严格一致（含无刹/左刹/右刹、恒载有利 1.0D、活雪互斥、地震不计刹车）；④ 调整轨顶/吊车梁高/轨高实时联动牛腿顶标高。";
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head">' +
            '<span>吊车参数表（PKPM STS 门刚吊车模块）</span>' +
            '<span style="display:flex;align-items:center;gap:4px"><span class="tpl-pkpm-chip">' + (p.hasCrane ? '已启用 · GB 51022' : '未启用') + '</span>' + tipHTML(craneTip) + '</span>' +
          '</div>' +
          (!p.hasCrane
            ? ('<div class="tpl-pkpm-note" style="margin:6px">ℹ 当前未启用吊车，请先在 <b>「基本信息」</b> 分页勾选 <b>是否有吊车</b>。<button type="button" class="ibtn" data-psub="geo" style="margin-left:8px">前往基本信息</button></div>')
            : '') +
        '</div>');
        if (p.hasCrane) {
          // 1. 标准吊车库选型（3 列：厂商 | 系列 | 工作制）
          if (CLui && Array.isArray(CLui.CRANE_CATALOG)) {
            var vSel = p.craneVendor || "all";
            var sSel = p.craneSeries || "all";
            var dSel = p.craneDutyFilter || "all";
            var vOpts = [["all", "全部厂商"], ["beiqi", "北起·梁式"], ["dqdz", "大起大重·桥式"]];
            var sPool = CLui.listSeries ? CLui.listSeries(vSel) : [];
            var sOpts = [["all", "全部系列"]].concat(sPool.map(function (it) { return [it.id, it.name]; }));
            var dOpts = (CLui.DUTY_LEVELS || [{ id: "all", label: "全部工作制" }]).map(function (it) { return [it.id, it.short || it.label]; });
            var mPool = CLui.queryCranes ? CLui.queryCranes({ vendor: vSel, series: sSel, duty: dSel }) : CLui.CRANE_CATALOG;
            var mOpts = [["", "— 自定义 / 选择标准吊车（" + mPool.length + "型）—"]].concat(mPool.map(function (c) {
              var tg = c.isSuspended ? " [悬挂]" : (c.wheelCount === 8 ? " [8轮]" : "");
              return [c.id, c.label + tg];
            }));
            h.push('<div class="tpl-pkpm-group">' +
              '<div class="tpl-pkpm-head"><span>标准吊车库选型</span><span class="tpl-pkpm-chip">' + mPool.length + ' 机型</span></div>' +
              '<table class="tpl-pkpm-grid">' +
                '<tr>' + tpCell("吊车厂商", tpSel("craneVendor", vOpts, vSel), "", true) +
                         tpCell("吊车系列", tpSel("craneSeries", sOpts, sSel), "", true) +
                         tpCell("工作制", tpSel("craneDutyFilter", dOpts, dSel), "", true) + '</tr>' +
                '<tr><td class="lbl">型号规格</td><td class="val" colspan="8">' + tpSel("craneLibId", mOpts, p.craneLibId || "") + '</td></tr>' +
              '</table>' +
            '</div>');
          }

          // 2. 布置、构造与标高尺寸（紧凑 3 列，无截断）
          h.push('<div class="tpl-pkpm-group">' +
            '<div class="tpl-pkpm-head"><span>布置、柱构造与标高尺寸</span><span class="tpl-pkpm-chip" data-crane-chip="corbel">牛腿 ' + (csUI.isSuspended ? "无" : (csUI.corbelH.toFixed(2) + "m")) + '</span></div>' +
            '<table class="tpl-pkpm-grid">' +
              '<tr>' + tpCell("布置跨号", tpTxt("craneSpans", p.craneSpans || "all"), "跨") +
                       tpCell("柱构造", tpSel("craneColMode", [["corbel", "牛腿柱"], ["stepped", "阶形柱"]], csUI.colMode, csUI.isSuspended), "", true) +
                       tpCell("工作级别", tpSel("craneDuty", [["A1_A3", "轻 A1~A3"], ["A4_A5", "中 A4~A5"], ["A6_A7", "重 A6~A7"], ["A8", "特重 A8"]], p.craneDuty), "", true) + '</tr>' +
              '<tr>' + tpCell("每跨台数", tpSel("craneCount", [[1, "1台"], [2, "2台"]], csUI.nCranes), "台") +
                       tpCell("轨顶标高", tpNum("craneRailTopH", csUI.railTopH, 0.1, 2), "m") +
                       tpCell("吊车梁高", tpNum("craneBeamH", csUI.craneBeamH, 0.05, 0.25), "m") + '</tr>' +
              '<tr>' + tpCell("轨高垫层", tpNum("craneRailH", csUI.railH, 0.01, 0.05), "m") +
                       tpCell("偏心距 e", tpNum("craneEcc", csUI.ecc, 0.05, 0), "m") +
                       tpCell("吊车净高", tpNum("craneHcrane", csUI.Hcrane, 0.05, 0.2), "m") + '</tr>' +
              '<tr>' + tpCell("端梁外伸", tpNum("craneEndOverhang", csUI.endOverhang, 0.01, 0.05), "m") +
                       tpCell("柱边限值", tpNum("craneSideClearMin", csUI.sideClearMin, 0.01, 0.05), "m") +
                       tpCell("顶部限值", tpNum("craneTopClearMin", csUI.clearanceMin, 0.01, 0.05), "m") + '</tr>' +
              (csUI.colMode === "stepped"
                ? ('<tr><td class="lbl">上边柱</td><td class="val" colspan="3">' + tpTxt("upperColSecStr", p.upperColSecStr || "H350×200×8×12") + '</td>' +
                       '<td class="lbl">上中柱</td><td class="val" colspan="4">' + tpTxt("upperMidColSecStr", p.upperMidColSecStr || p.upperColSecStr || "H350×200×8×12") + '</td></tr>' +
                   '<tr>' + tpChkCell("边柱外皮平齐", "steppedColFlushOuter", !!p.steppedColFlushOuter) +
                       '<td colspan="6" class="unit" data-crane-note="flushOuter" style="text-align:left;padding-left:6px">' +
                       (csUI.flushOuter ? ('外移 ' + Math.round(csUI.outerShift * 1000) + ' mm（刚臂+梁端外移）') : '柱轴线对齐（无外移）') +
                       '</td></tr>')
                : '') +
            '</table>' +
          '</div>');

          // 3. 轮压、轮距与荷载系数（紧凑 3 列）
          var psiCC = (p.craneIsHardHook || p.craneDuty === "A8") ? 0.95 : 0.70;
          h.push('<div class="tpl-pkpm-group">' +
            '<div class="tpl-pkpm-head"><span>吊车轮压、轮距与组合系数</span><span class="tpl-pkpm-chip" data-crane-chip="psi">ψc=' + psiCC.toFixed(2) + '</span></div>' +
            '<table class="tpl-pkpm-grid">' +
              '<tr>' + tpCell("起重量 Q", tpNum("craneQ", csUI.Q, 1, 0.5), "t") +
                       tpCell("小车重", tpNum("craneGtrolley", csUI.gTrolley, 0.1, 0), "t") +
                       tpCell("梁轨自重", tpNum("craneBeamG", csUI.beamG, 0.1, 0), "kN/m") + '</tr>' +
              '<tr>' + tpCell("最大轮压", tpNum("cranePmax", csUI.Pmax, 1, 1), "kN") +
                       tpCell("最小轮压", tpNum("cranePmin", csUI.Pmin, 1, 0), "kN") +
                       tpCell("制动力 α", tpNum("craneAlphaH", csUI.alphaH, 0.01, 0.05, 0.25), "") + '</tr>' +
              '<tr>' + tpCell("同车轮距", tpNum("craneWheelK", csUI.K, 0.05, 0.5), "m") +
                       tpCell("相邻轮距", tpNum("craneWheelD", csUI.dMin, 0.05, 0.4), "m") +
                       tpCell("多台折减", tpNum("craneMultiFactor", csUI.multiFactor, 0.05, 0.7, 1.0), "") + '</tr>' +
              '<tr>' + tpChkCell("横向刹车", "craneBrakeOn", p.craneBrakeOn !== false) +
                       tpChkCell("计动力φ", "cranePhiInFrame", !!p.cranePhiInFrame) +
                       tpChkCell("硬钩吊车", "craneIsHardHook", !!p.craneIsHardHook) + '</tr>' +
              '<tr>' + tpChkCell("悬挂(LX)", "craneIsSuspended", !!p.craneIsSuspended) +
                       '<td colspan="6" class="unit" style="text-align:center">含无刹/左刹/右刹、1.0D 有利组合、地震不计刹车</td></tr>' +
            '</table>' +
          '</div>');

          // 4. 实时反力 KPI 与屋面净空校验条
          h.push('<div class="tpl-kpi-strip" data-crane-kpi="1" style="margin-top:0">' +
            '<div class="tpl-kpi">牛腿顶标高<b>' + (csUI.isSuspended ? "悬挂无牛腿" : (csUI.corbelH.toFixed(2) + " m")) + '</b></div>' +
            '<div class="tpl-kpi">Dmax / Dmin<b>' + csUI.DmaxInt.toFixed(1) + ' / ' + csUI.DminInt.toFixed(1) + ' kN</b></div>' +
            '<div class="tpl-kpi">Tmax (单轨)<b>' + csUI.TmaxInt.toFixed(2) + ' kN</b></div>' +
          '</div>');
          h.push('<div class="tpl-pkpm-group" style="margin-top:6px;margin-bottom:0">' +
            '<div class="tpl-pkpm-note ' + (csUI.clearanceOk ? "ok" : "warn") + '" data-crane-note="clearance">' +
              (csUI.clearanceOk
                ? ('✔ 顶部净空：' + pm.eaveH.toFixed(2) + ' − (' + csUI.railTopH.toFixed(2) + ' + ' + csUI.Hcrane.toFixed(2) + ') = <b>' + csUI.clearance.toFixed(2) + 'm</b> ≥ ' + csUI.clearanceMin.toFixed(2) + 'm ｜ ySum=' + csUI.ySumInt.toFixed(2) + '/' + csUI.ySumEnd.toFixed(2))
                : ('⚠ 顶部净空不足（余量 ' + csUI.clearance.toFixed(2) + 'm < ' + csUI.clearanceMin.toFixed(2) + 'm），建议檐高 ≥ <b>' + csUI.recommendedEaveH.toFixed(1) + 'm</b>')) +
            '</div>' +
            '<div class="tpl-pkpm-note ' + (csUI.sideClearOk ? "ok" : "warn") + '" data-crane-note="sideClear">' +
              (csUI.isSuspended
                ? ('✔ 悬挂式（LX）无牛腿，请按样本核对轨端至柱翼缘净距 ≥ ' + csUI.sideClearMin.toFixed(2) + 'm。')
                : (csUI.sideClearOk
                  ? ('✔ 柱边净距(' + (csUI.axisShift && csUI.axisShift.mode === "bot_center" ? "柱心定位" : (csUI.axisShift && csUI.axisShift.mode === "outer_offset" ? ("距外皮" + Math.round(csUI.axisShift.offsetMm) + "mm") : "外柱皮定位")) + ')：λ=' + csUI.ecc.toFixed(2) + ' − 柱内皮(' + csUI.edgeInnerAtRail.toFixed(3) + ') − B₁(' + csUI.endOverhang.toFixed(2) + ') = <b>' + csUI.sideClear.toFixed(2) + 'm</b> ≥ ' + csUI.sideClearMin.toFixed(2) + 'm')
                  : ('⚠ 柱边净距不足（<b>' + csUI.sideClear.toFixed(2) + 'm</b> < ' + csUI.sideClearMin.toFixed(2) + 'm），建议增大 λ ≥ <b>' + csUI.recommendedEcc.toFixed(2) + 'm</b> 或调整边柱定位/上柱高！'))) +
            '</div>' +
            ((p.craneColMode === "stepped" && !csUI.isSuspended && (p.inPlaneMethod || "gb51022_a08") === "gb51022_a08")
              ? '<div class="tpl-pkpm-note">ℹ 生成时将自动切换稳定方法为 <b>GB 51022 附录 A.0.5（阶形柱）</b>。</div>'
              : '') +
          '</div>');
        }
      }
    } else if (ui.tplType === "complex_steel") {
      var cSub = ui.tplComplexSub || "dxf";
      var cGeo = buildTemplateGeometry("complex_steel", p);
      var cm = cGeo.complexMeta || { layers: [], bounds: { spanX: 0, spanY: 0, height: 0 }, stats: {}, supportCount: 0 };
      var cLayers = cm.layers || [];
      if (!p.layerSections) { p.layerSections = {}; }
      if (!p.layerPinned) { p.layerPinned = {}; }
      cLayers.forEach(function (ly) {
        if (!p.layerSections[ly.name]) { p.layerSections[ly.name] = p.defaultSecStr || "Ø219×10"; }
        if (p.layerPinned[ly.name] == null) { p.layerPinned[ly.name] = (ly.name === "ROOF_TIE"); }
      });

      h.push('<div class="tpl-subtabs cols-4">' +
        '<button type="button" data-cxsub="dxf"' + (cSub === "dxf" ? ' class="active"' : '') + '>1.DXF几何</button>' +
        '<button type="button" data-cxsub="sec"' + (cSub === "sec" ? ' class="active"' : '') + '>2.图层截面</button>' +
        '<button type="button" data-cxsub="stab"' + (cSub === "stab" ? ' class="active"' : '') + '>3.稳定3法</button>' +
        '<button type="button" data-cxsub="load"' + (cSub === "load" ? ' class="active"' : '') + '>4.荷载自动风</button>' +
      '</div>');

      if (cSub === "dxf") {
        var isBuiltinTree = (p.dxfSource !== "uploaded");
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>DXF 源文件读取与解析（杆系钢结构）</span><span class="tpl-pkpm-chip">' + (isBuiltinTree ? "默认二阶树形 DXF" : "自定义 DXF") + '</span></div>' +
          '<div class="tpl-dxf-bar">' +
            '<input type="file" id="tplComplexDxfFile" accept=".dxf,.DXF" style="display:none" />' +
            '<button type="button" class="ibtn solid" id="btnComplexDxfUpload">📂 读取本地 DXF</button>' +
            '<button type="button" class="ibtn" id="btnComplexDxfDefault">🌲 默认二阶树形</button>' +
            '<button type="button" class="ibtn" id="btnComplexDxfExport">⬇ 导出 DXF</button>' +
            '<span class="tpl-dxf-src" title="' + esc(p.dxfFileName || "") + '">' + esc(p.dxfFileName || "") + '</span>' +
          '</div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr>' +
              tpCell("DXF 单位", tpSel("dxfUnitMode", [["auto", "自动识别"], ["mm", "毫米(mm)"], ["m", "米(m)"]], p.dxfUnitMode || "auto"), "", true) +
              tpCell("合并容差", tpNum("dxfTolMm", p.dxfTolMm, 5, 2, 200), "mm") +
              tpCell("支座容差", tpNum("supportZTol", p.supportZTol, 0.02, 0.01, 1.0), "m") +
            '</tr>' +
            '<tr>' +
              tpCell("底部支座", tpSel("supportMode", [["fixed", "固结(6约束)"], ["pin", "铰支(3约束)"]], p.supportMode || "fixed"), "", true) +
              tpCell("节点连接", tpSel("jointMode", [["hybrid", "主枝刚接+系杆铰"], ["rigid", "全刚接"]], p.jointMode || "hybrid"), "", true) +
              tpChkCell("底标归零", "dxfNormalizeZ", p.dxfNormalizeZ !== false) +
            '</tr>' +
          '</table>' +
          '<div class="tpl-pkpm-note ok">ℹ 默认模型由标准 3D ASCII DXF 实时生成并经 <code>FrameDXF.parseDXF</code> 解析（支持 LINE / LWPOLYLINE / 3D POLYLINE）。</div>' +
        '</div>');

        if (isBuiltinTree) {
          h.push('<div class="tpl-pkpm-group">' +
            '<div class="tpl-pkpm-head"><span>默认二阶树形分叉 DXF 参数（1 → ' + (p.nBranch1 || 4) + ' → ' + ((p.nBranch1 || 4) * 2) + ' 空间分叉）</span><span class="tpl-pkpm-chip">H=' + (numVal(p.trunkH, 4.2) + numVal(p.branch1H, 3.2) + numVal(p.branch2H, 2.6)).toFixed(1) + 'm</span></div>' +
            '<table class="tpl-pkpm-grid">' +
              '<tr>' +
                tpCell("主干高H1", tpNum("trunkH", p.trunkH, 0.2, 1.5, 20), "m") +
                tpCell("一级高H2", tpNum("branch1H", p.branch1H, 0.2, 1.0, 15), "m") +
                tpCell("二级高H3", tpNum("branch2H", p.branch2H, 0.2, 1.0, 15), "m") +
              '</tr>' +
              '<tr>' +
                tpCell("一级半径", tpNum("branch1R", p.branch1R, 0.2, 0.8, 12), "m") +
                tpCell("二级半径", tpNum("branch2R", p.branch2R, 0.2, 1.5, 24), "m") +
                tpCell("一级枝数", tpSel("nBranch1", [[3, "3枝(→6)"], [4, "4枝(→8)"], [6, "6枝(→12)"]], parseInt(p.nBranch1, 10) || 4), "", true) +
              '</tr>' +
              '<tr>' +
                tpCell("树单元数", tpSel("treeUnits", [[1, "单树单元"], [2, "双树连体"]], parseInt(p.treeUnits, 10) || 1), "", true) +
                tpChkCell("屋面环梁", "includeCanopy", p.includeCanopy !== false) +
                tpChkCell("一级腰环", "includeMidRing", !!p.includeMidRing) +
              '</tr>' +
            '</table>' +
          '</div>');
        }

        h.push('<div class="tpl-kpi-strip">' +
          '<div class="tpl-kpi">DXF 节点 / 杆件<b>' + cGeo.nodes.length + ' 节点 / ' + cGeo.members.length + ' 杆</b></div>' +
          '<div class="tpl-kpi">包络尺寸 (X×Y×H)<b>' + (cm.bounds ? (cm.bounds.spanX.toFixed(1) + '×' + cm.bounds.spanY.toFixed(1) + '×' + cm.bounds.height.toFixed(1) + ' m') : "—") + '</b></div>' +
          '<div class="tpl-kpi">识别图层 / 支座<b>' + cLayers.length + ' 层 / ' + (cm.supportCount || 0) + ' 支座</b></div>' +
        '</div>');

      } else if (cSub === "sec") {
        var steelMatsC = [["Q235", "Q235"], ["Q345", "Q345"], ["Q355", "Q355"], ["Q390", "Q390"], ["Q420", "Q420"]];
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>钢材材质与默认兜底截面</span><span class="tpl-pkpm-chip">' + esc(p.matKey || "Q355") + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr>' +
              tpCell("主体钢号", tpSel("matKey", steelMatsC, p.matKey || "Q355"), "", true) +
              tpCell("设计规范", tpSel("codeSteel", [["GB50017-2017", "GB 50017-2017"], ["GB50017-2003", "GB 50017-2003"]], p.codeSteel || "GB50017-2017"), "", true) +
              tpCell("默认截面", tpTxt("defaultSecStr", p.defaultSecStr || "Ø219×10"), "", true) +
            '</tr>' +
          '</table>' +
          '<div class="tpl-pkpm-note">支持圆管 <code>Ø500×16</code>、方/矩形管 <code>□300×300×12</code>、H 型钢 <code>H350×200×8×12</code>。</div>' +
        '</div>');

        var lyRows = cLayers.map(function (ly) {
          var lName = ly.name;
          var lSec = (p.layerSections && p.layerSections[lName]) || p.defaultSecStr || "Ø219×10";
          var lPin = !!(p.layerPinned && p.layerPinned[lName]);
          var lDot = complexLayerColor(lName, document.body.classList.contains("light"));
          var cnAlias = lName === "TRUNK" ? "主干柱" : (lName === "BRANCH_1" ? "一级分叉" : (lName === "BRANCH_2" ? "二级分叉" : (lName === "ROOF_RING" ? "屋面环梁" : (lName === "ROOF_TIE" ? "屋面系杆" : "DXF图层"))));
          return '<tr>' +
            '<td class="lbl" style="width:160px;text-align:left;padding-left:6px"><span class="tpl-layer-dot" style="background:' + lDot + '"></span><b>' + esc(lName) + '</b> <span style="opacity:.72;font-weight:400">(' + cnAlias + ')</span></td>' +
            '<td class="val" style="width:72px;text-align:center;font-size:10.5px;color:var(--tx-2)">' + ly.count + '根 / ' + ly.totalLen.toFixed(1) + 'm</td>' +
            '<td class="val"><input type="text" data-cly-sec="' + esc(lName) + '" value="' + esc(lSec) + '" /></td>' +
            '<td class="val chk-cell" style="width:62px"><label class="chk" style="margin:0;justify-content:center;font-size:10px"><input type="checkbox" data-cly-pin="' + esc(lName) + '"' + (lPin ? ' checked' : '') + ' /> 铰接</label></td>' +
          '</tr>';
        }).join("");

        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>按 DXF 图层映射截面与杆端释放</span><span class="tpl-pkpm-chip">' + cLayers.length + ' 图层</span></div>' +
          '<table class="tpl-pkpm-grid">' + (lyRows || '<tr><td colspan="4" class="unit">未解析到有效 DXF 图层</td></tr>') + '</table>' +
          '<div class="tpl-pkpm-note ok">ℹ 树形结构主干与一/二级分叉默认刚接（抗弯+抗压），屋面系杆在“混合连接”模式下两端铰接释放弯矩。</div>' +
        '</div>');

      } else if (cSub === "stab") {
        var sm = p.stabilityMethod || "buckling";
        h.push('<div class="tpl-stab-cards">' +
          '<button type="button" class="tpl-stab-card' + (sm === "buckling" ? ' active' : '') + '" data-cstab="buckling">' +
            '<span class="sc-tag">方法 1 · Buckling</span>' +
            '<span class="sc-ttl">特征值屈曲法</span>' +
            '<span class="sc-sub">Ke·φ=λKg·φ 反算 μx/μy + φ 验算</span>' +
          '</button>' +
          '<button type="button" class="tpl-stab-card' + (sm === "second_order_elastic" ? ' active' : '') + '" data-cstab="second_order_elastic">' +
            '<span class="sc-tag">方法 2 · GB50017 §5.4</span>' +
            '<span class="sc-ttl">二阶弹性法</span>' +
            '<span class="sc-sub">P-Δ 迭代 + 缺陷 + μ=1.0 保留 φ</span>' +
          '</button>' +
          '<button type="button" class="tpl-stab-card' + (sm === "direct_elastic" ? ' active' : '') + '" data-cstab="direct_elastic">' +
            '<span class="sc-tag">方法 3 · GB50017 §5.5</span>' +
            '<span class="sc-ttl">二阶直接分析法</span>' +
            '<span class="sc-sub">P-Δ+P-δ+缺陷 · 免算 μ/φ</span>' +
          '</button>' +
        '</div>');

        if (sm === "buckling") {
          h.push('<div class="tpl-pkpm-group">' +
            '<div class="tpl-pkpm-head"><span>特征值屈曲法参数（2D/3D 屈曲模态反算计算长度）</span><span class="tpl-pkpm-chip">Ke·φ = λcr·(-Kg)·φ</span></div>' +
            '<table class="tpl-pkpm-grid">' +
              '<tr>' +
                tpCell("提取阶数", tpNum("buckleNumModes", p.buckleNumModes, 1, 1, 20), "阶") +
                tpCell("参考荷载", tpSel("buckleRefMode", [["single", "自动重力 ULS"], ["all_uls", "全 ULS 扫描"]], p.buckleRefMode || "single"), "", true) +
                tpCell("局部阈值", tpNum("buckleLocalThresh", p.buckleLocalThresh, 0.05, 0.35, 0.95), "") +
              '</tr>' +
              '<tr>' +
                tpChkCell("3D反算μy", "buckleOutPlane3D", p.buckleOutPlane3D !== false) +
                '<td colspan="6" class="unit" style="text-align:left;padding-left:6px">自动跳过局部细杆伪模态（单杆能量占比 &gt; 阈值），按 X/Y 主导整体模态反算 μx/μy</td>' +
              '</tr>' +
            '</table>' +
            '<div class="tpl-pkpm-note ok"><b>手工校验链路：</b>① 解广义特征值 <code>λcr</code> 及 <code>θ_II = 1/λcr</code> → ② 逐杆求 <code>Pcr = λcr·Nref</code> → ③ 欧拉反算 <code>μ = √[π²EI/(Pcr·L²)]</code> → ④ <code>l0 = μL, λ = l0/i → φx/φy</code> → ⑤ GB 50017 §8.2.5 压弯稳定验算。</div>' +
          '</div>');
        } else if (sm === "second_order_elastic") {
          h.push('<div class="tpl-pkpm-group">' +
            '<div class="tpl-pkpm-head"><span>二阶弹性分析法参数（GB 50017-2017 §5.4 · P-Δ + μ=1.0）</span><span class="tpl-pkpm-chip">按组合独立迭代</span></div>' +
            '<table class="tpl-pkpm-grid">' +
              '<tr>' +
                tpCell("初始缺陷", tpSel("imperfectionMode", [["buckling_mode", "一致缺陷模态法"], ["notional", "等效假想水平力"]], p.imperfectionMode || "buckling_mode"), "", true) +
                tpCell("幅值基准", tpSel("imperfectionBase", [["H_250", "H/250 (树状柱)"], ["L_300", "L/300 (网壳/拱)"], ["custom", "自定义 1/N"]], p.imperfectionBase || "H_250"), "", true) +
                tpCell("分母 1/N", tpNum("imperfectionDenom", p.imperfectionDenom, 10, 50, 1000), "") +
              '</tr>' +
              '<tr>' +
                tpCell("屈曲阶数", tpNum("buckleNumModes", p.buckleNumModes, 1, 1, 20), "阶") +
                tpCell("迭代上限", tpNum("pDeltaMaxIter", p.pDeltaMaxIter, 1, 5, 30), "步") +
                tpChkCell("±Δ 双向", "imperfectionBidirectional", p.imperfectionBidirectional !== false) +
              '</tr>' +
            '</table>' +
            '<div class="tpl-pkpm-note ok"><b>手工校验链路：</b>① 提取整体屈曲模态叠加 <code>±Δ0</code>（树状柱 <code>H/250</code>，网壳 <code>L/300</code>）或施加假想力 → ② 按各 ULS 组合独立做 <code>K+Kg(N)</code> 二阶迭代（记录每步收敛误差与 <code>u_II/u_I</code>）→ ③ 对比一阶/二阶内力并校核 <code>θ_II</code> (§5.1.6) → ④ 柱强制取 <code>μ=1.0</code> 保留 <code>φx/φy</code> 稳定验算。</div>' +
          '</div>');
        } else {
          var isAisc = (p.damProtocol === "aisc_080_l1000");
          h.push('<div class="tpl-pkpm-group">' +
            '<div class="tpl-pkpm-head"><span>二阶直接分析法 DAM-E 参数（GB 50017 §5.5 / AISC 360）</span><span class="tpl-pkpm-chip">免算 μ / φx / φy</span></div>' +
            '<table class="tpl-pkpm-grid">' +
              '<tr><td class="lbl">规范口径</td><td class="val" colspan="8">' + tpSel("damProtocol", [
                ["gb50017_table522", "GB 50017 §5.5 不细分后处理（EI×1.00 + 表5.2.2缺陷 a~d + B1放大，推荐）"],
                ["aisc_080_l1000", "AISC 360-16 显式折减口径（EI×0.80 / EA×0.80 + 构件 l/1000 + NSUB=4）"]
              ], p.damProtocol || "gb50017_table522") + '</td></tr>' +
              '<tr>' +
                tpCell("整体缺陷", tpSel("imperfectionMode", [["buckling_mode", "一致缺陷模态法(推荐)"], ["notional", "等效假想水平力"]], p.imperfectionMode || "buckling_mode"), "", true) +
                tpCell("幅值基准", tpSel("imperfectionBase", [["H_250", "H/250 (树状柱/塔类)"], ["L_300", "L/300 (网壳/大跨拱)"], ["custom", "自定义 1/N"]], p.imperfectionBase || "H_250"), "", true) +
                tpCell("迭代上限", tpNum("pDeltaMaxIter", p.pDeltaMaxIter, 1, 5, 30), "步") +
              '</tr>' +
              '<tr>' +
                tpChkCell("±Δ 双向", "imperfectionBidirectional", p.imperfectionBidirectional !== false) +
                (isAisc
                  ? tpChkCell("启用 τ_b", "damUseTauB", !!p.damUseTauB)
                  : '<td colspan="3" class="unit" style="text-align:center">刚度 EI×1.0 / EA×1.0</td>') +
                '<td colspan="3" class="unit" style="text-align:center">' + (isAisc ? "构件缺陷 e0 = l/1000" : "表5.2.2: a1/400~d1/250") + '</td>' +
              '</tr>' +
            '</table>' +
            '<div class="tpl-pkpm-note ' + (isAisc ? 'warn' : 'ok') + '">' +
              (isAisc
                ? '⚠ <b>口径严格配套：</b>已锁定 <code>0.80 EI / 0.80 EA + l/1000 + NSUB=4</code>（AISC 360-16），禁止与 GB 50017 表 5.2.2 混用。'
                : '<b>手工校验链路：</b>① 整体缺陷 <code>±Δ0</code> + <code>K+Kg</code> 二阶迭代 → ② 逐杆求 <code>e0=(e0/l)·L</code>、<code>Mimp=N·e0</code>、<code>Ncr=π²EI/L²</code>、<code>B1=1/(1-N/Ncr)</code> → ③ <code>M_eff=B1(|M_II|+Mimp)</code> → ④ §5.5.7-1/2 截面强度验算（免算 μ/φx/φy）。') +
            '</div>' +
          '</div>');
        }

        h.push('<div class="tpl-pkpm-group" style="margin-bottom:0">' +
          '<div class="tpl-pkpm-head"><span>GB 50017-2017 §5.1.6 侧移刚度准入门槛 &amp; 中间过程核验</span><span class="tpl-pkpm-chip">可手工复核</span></div>' +
          '<div class="tpl-pkpm-note">• <b>θ_II ≤ 0.10 (λcr ≥ 10)</b>：可采用特征值屈曲法或一阶分析；<b>0.10 &lt; θ_II ≤ 0.25 (4 ≤ λcr &lt; 10)</b>：宜用二阶弹性法或直接法；<b>θ_II &gt; 0.25 (λcr &lt; 4)</b>：须直接分析法或加大刚度。<br>• 设计完成后，点击顶部「<b>稳定校验</b>」或单杆「<b>计算书</b>」即可查看每步公式代入与迭代收敛表。</div>' +
        '</div>');

      } else if (cSub === "load") {
        var dlInfo = buildComplexSteelLoads(p, cGeo, null);
        var wInfo = buildComplexSteelPreviewWind(p, cGeo);
        var sumFwx = 0, sumFwy = 0, maxWk = 0, maxMuz = 1.0;
        if (wInfo && Array.isArray(wInfo.stories)) {
          wInfo.stories.forEach(function (st) {
            sumFwx += Number(st.Fwx || 0);
            sumFwy += Number(st.Fwy || 0);
            if (Number(st.wk || 0) > maxWk) { maxWk = Number(st.wk || 0); }
            if (Number(st.muZ || 0) > maxMuz) { maxMuz = Number(st.muZ || 0); }
          });
        }
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>屋面/树冠竖向荷载（恒载 D / 活载 L）</span><span class="tpl-pkpm-chip">' + (p.applyLoads ? "已启用" : "未启用") + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr>' +
              tpChkCell("自动导荷", "applyLoads", p.applyLoads !== false) +
              tpChkCell("钢构自重", "autoSelfWeight", p.autoSelfWeight !== false) +
              '<td colspan="3" style="font-size:10.5px;color:var(--tx-2);text-align:center;white-space:nowrap">顶部 ' + dlInfo.summary.topNodeCount + ' 节点导荷</td>' +
            '</tr>' +
            '<tr>' +
              tpCell("屋面恒载", tpNum("roofD", p.roofD, 0.1, 0, 20), "kN/m²") +
              tpCell("屋面活载", tpNum("roofL", p.roofL, 0.1, 0, 20), "kN/m²") +
              '<td colspan="3" style="font-size:10.5px;color:var(--tx-2);text-align:center;white-space:nowrap">面积≈' + dlInfo.summary.canopyArea.toFixed(1) + ' m²</td>' +
            '</tr>' +
          '</table>' +
          '<div class="tpl-pkpm-note ok">单顶节点竖向集中力：<code>D = ' + (dlInfo.summary.fzDEach || 0).toFixed(2) + ' kN</code>（总 ' + dlInfo.summary.totalD.toFixed(1) + ' kN），<code>L = ' + (dlInfo.summary.fzLEach || 0).toFixed(2) + ' kN</code>（总 ' + dlInfo.summary.totalL.toFixed(1) + ' kN）。</div>' +
        '</div>');

        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>自动风荷载（GB 50009-2012 · Wx / Wy 双向）</span><span class="tpl-pkpm-chip">' + (p.applyAutoWind ? "自动联动总信息" : "已关闭") + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr>' +
              tpChkCell("自动风载", "applyAutoWind", p.applyAutoWind !== false) +
              tpCell("基本风压", tpNum("w0", p.w0, 0.05, 0.15, 2.0), "kN/m²") +
              tpCell("粗糙类别", tpSel("windRoughness", [["A", "A类(海面)"], ["B", "B类(郊区)"], ["C", "C类(市区)"], ["D", "D类(密集)"]], p.windRoughness || "B"), "", true) +
            '</tr>' +
            '<tr>' +
              tpCell("体型系数", tpNum("windMuS", p.windMuS, 0.1, 0.4, 2.5), "") +
              tpCell("风振系数", tpNum("windBetaZ", p.windBetaZ, 0.05, 1.0, 2.5), "") +
              '<td colspan="3" class="unit" style="text-align:center">wk = βz·μs·μz·w0</td>' +
            '</tr>' +
          '</table>' +
          '<div class="tpl-kpi-strip" style="padding:5px 6px">' +
            '<div class="tpl-kpi">顶标高 μz / wk<b>' + maxMuz.toFixed(2) + ' / ' + maxWk.toFixed(2) + ' kN/m²</b></div>' +
            '<div class="tpl-kpi">X向基底总风剪力<b>' + sumFwx.toFixed(1) + ' kN</b></div>' +
            '<div class="tpl-kpi">Y向基底总风剪力<b>' + sumFwy.toFixed(1) + ' kN</b></div>' +
          '</div>' +
        '</div>');
      }
    } else if (ui.tplType === "frame3d") {
      var f3Sub = ui.tplFrame3dSub || "rc";
      h.push('<div class="tpl-subtabs" style="margin-bottom:8px;display:flex;gap:6px">' +
        '<button type="button" class="ibtn' + (f3Sub === "rc" ? ' solid' : '') + '" data-f3sub="rc" style="flex:1">🧱 混凝土多高层 (RC)</button>' +
        '<button type="button" class="ibtn' + (f3Sub === "steel" ? ' solid' : '') + '" data-f3sub="steel" style="flex:1">🏗 钢结构多高层 (钢框架 / 钢框撑)</button>' +
      '</div>');
      if (f3Sub === "steel") {
        var stMatOpts = ["Q235", "Q345", "Q355", "Q390", "Q420"].map(function (mk) { return [mk, mk]; });
        var isBraced = (p.steelStructSys === "steel_brace");
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>YJK 3D 钢结构多高层参数（梁柱栓焊刚接）</span><span class="tpl-pkpm-chip">' + esc(p.steelMatKey || "Q355") + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr>' + tpCell("结构体系", tpSel("steelStructSys", [["steel_frame", "钢框架"], ["steel_brace", "钢框架-中心支撑"]], p.steelStructSys || "steel_frame"), "", true) +
                     tpCell("钢材牌号", tpSel("steelMatKey", stMatOpts, p.steelMatKey || "Q355"), "", true) +
                     tpCell("柱脚支座", tpSel("steelSupport", [["fixed", "刚接柱脚"], ["pin", "铰接柱脚"]], p.steelSupport || "fixed"), "", true) + '</tr>' +
            '<tr><td class="lbl">X向开间</td><td class="val" colspan="2">' + tpTxt("xSpacings", p.xSpacings) + '</td>' +
                '<td class="lbl">Y向进深</td><td class="val" colspan="2">' + tpTxt("ySpacings", p.ySpacings) + '</td>' +
                tpCell("自然层数", tpNum("stories", p.stories, 1, 1, 30), "层") + '</tr>' +
            '<tr>' + tpCell("首层层高", tpNum("firstH", p.firstH, 0.1, 0.5), "m") +
                     tpCell("标准层高", tpNum("storyH", p.storyH, 0.1, 0.5), "m") +
                     tpCell("楼板假定", tpSel("slabAssumption", [["rigid", "刚性楼板"], ["elastic", "弹性楼板"], ["none", "无隔板"]], p.slabAssumption), "", true) + '</tr>' +
            '<tr>' + tpCell("钢柱截面", tpTxt("steelColSecStr", p.steelColSecStr || "□400×400×16"), "mm") +
                     tpCell("X主梁截面", tpTxt("steelBeamSecStr", p.steelBeamSecStr || "H500×200×10×16"), "mm") +
                     tpCell("Y主梁截面", tpTxt("steelBeamYSecStr", p.steelBeamYSecStr || ""), "留空同X") + '</tr>' +
            '<tr>' + tpCell("次梁道数", tpSel("subBeamCount", [["0", "无次梁"], ["1", "每跨1道(铰接)"], ["2", "每跨2道(铰接)"]], String(p.subBeamCount != null ? p.subBeamCount : 1)), "", true) +
                     tpCell("次梁方向", tpSel("subBeamDir", [["X", "沿 X 向"], ["Y", "沿 Y 向"]], p.subBeamDir || "X"), "", true) +
                     tpCell("次梁截面", tpTxt("subBeamSecStr", p.subBeamSecStr || "H300×150×6.5×9"), "mm") + '</tr>' +
            (isBraced ? (
              '<tr>' + tpCell("支撑形式", tpSel("bracePattern", [["X", "X形交叉"], ["chevron_invV", "人字形(倒V)"], ["chevron_V", "V形支撑"]], p.bracePattern || "X"), "", true) +
                       tpCell("支撑布置", tpSel("braceLayout", [["corners", "四角边跨"], ["perimeter", "周边全跨"]], p.braceLayout || "corners"), "", true) +
                       tpCell("支撑截面", tpTxt("braceSecStr", p.braceSecStr || "H250×250×9×14"), "mm") + '</tr>'
            ) : '') +
            '<tr>' + tpCell("楼板体系", tpSel("slabSystem", [["composite_deck", "压型钢板组合板"], ["truss_deck", "钢筋桁架楼承板"], ["cast_in_situ", "现浇C30板"]], p.slabSystem || "composite_deck"), "", true) +
                     tpCell("楼板厚度", tpNum("slabT", p.slabT || 0.12, 0.01, 0.08, 0.30), "m") +
                     tpCell("导荷策略", tpSel("slabLoadMode", [["twoWay", "双向板45°"], ["oneWayX", "单向板 X"], ["oneWayY", "单向板 Y"], ["femShell", "壳板 shell"]], p.slabLoadMode), "", true) + '</tr>' +
            '<tr><td class="lbl" id="tpl-sd-lab">' + (p.autoSlabSelfWeight ? "附加恒载" : "总恒载 D") + '</td><td class="val">' + tpNum("slabD", p.slabD, 0.5) + '</td><td class="unit">kN/m²</td>' +
                tpCell("楼面活载", tpNum("slabL", p.slabL, 0.5), "kN/m²") +
                tpChkCell("组合梁效应", "compositeBeam", !!p.compositeBeam) + '</tr>' +
            '<tr>' + tpChkCell("自动板重", "autoSlabSelfWeight", !!p.autoSlabSelfWeight) +
                     tpChkCell("楼板约束梁(免稳定/l0y)", "beamSlabRestraint", p.beamSlabRestraint !== false) +
                     '<td colspan="3" class="unit" style="text-align:left;padding-left:6px">主梁-柱默认<b>栓焊混合刚接</b>（非端板/法兰）</td></tr>' +
            '<tr><td class="lbl">稳定算法</td><td class="val" colspan="5">' + tpSel("steelInPlaneMethod", [
              ["gb50017_e", "GB 50017 附录 E 框架柱计算长度法（K1/K2 白盒推导）"],
              ["second_order_elastic", "GB 50017 §5.4 假想力二阶弹性法（Hn,i=±θ0·Gi + K+Kg + μ=1.0）"],
              ["direct_elastic", "GB 50017 §5.5 直接分析法 DAM-E（表5.2.2缺陷 + B1，免μ/φ）"],
              ["buckling", "3D 弹性屈曲特征值模态反算法"]
            ], p.steelInPlaneMethod || "gb50017_e") + '</td>' +
            '<td class="lbl">初始缺陷</td><td class="val" colspan="2">' + tpSel("steelImperfectionMode", [
              ["notional", "等效假想水平力 (±θ0·Gi)"],
              ["buckling_mode", "一致屈曲模态 (±Δ0)"]
            ], p.steelImperfectionMode || "notional") + '</td></tr>' +
          '</table>' +
        '</div>');
      } else {
        var matOpts3 = ["C25", "C30", "C35", "C40", "C45", "C50"].map(function (mk) { return [mk, mk]; });
        h.push('<div class="tpl-pkpm-group">' +
          '<div class="tpl-pkpm-head"><span>YJK 轴网与 3D 混凝土框架参数</span><span class="tpl-pkpm-chip">' + esc(p.matKey || "C30") + '</span></div>' +
          '<table class="tpl-pkpm-grid">' +
            '<tr><td class="lbl">X向开间</td><td class="val" colspan="2">' + tpTxt("xSpacings", p.xSpacings) + '</td>' +
                '<td class="lbl">Y向进深</td><td class="val" colspan="2">' + tpTxt("ySpacings", p.ySpacings) + '</td>' +
                tpCell("自然层数", tpNum("stories", p.stories, 1, 1, 30), "层") + '</tr>' +
            '<tr>' + tpCell("首层层高", tpNum("firstH", p.firstH, 0.1, 0.5), "m") +
                     tpCell("标准层高", tpNum("storyH", p.storyH, 0.1, 0.5), "m") +
                     tpCell("楼板假定", tpSel("slabAssumption", [["rigid", "刚性楼板"], ["elastic", "弹性楼板"], ["none", "无隔板"]], p.slabAssumption), "", true) + '</tr>' +
            '<tr>' + tpCell("柱截面", tpTxt("colSecStr", p.colSecStr), "m") +
                     tpCell("主梁截面", tpTxt("beamSecStr", p.beamSecStr), "m") +
                     tpCell("主体材料", tpSel("matKey", matOpts3, p.matKey || "C30"), "", true) + '</tr>' +
            '<tr><td class="lbl" id="tpl-sd-lab">' + (p.autoSlabSelfWeight ? "附加恒载" : "总恒载 D") + '</td><td class="val">' + tpNum("slabD", p.slabD, 0.5) + '</td><td class="unit">kN/m²</td>' +
                tpCell("楼面活载", tpNum("slabL", p.slabL, 0.5), "kN/m²") +
                tpCell("导荷策略", tpSel("slabLoadMode", [["twoWay", "双向板45°"], ["oneWayX", "单向板 X"], ["oneWayY", "单向板 Y"], ["femShell", "壳板 shell"]], p.slabLoadMode), "", true) + '</tr>' +
            '<tr>' + tpChkCell("自动板重", "autoSlabSelfWeight", !!p.autoSlabSelfWeight) +
                     '<td colspan="6" class="unit" style="text-align:center">按 γ·t 计入 D（120mm C30 板约 -3.0 kN/m²）</td></tr>' +
          '</table>' +
        '</div>');
      }
    } else if (ui.tplType === "truss") {
      h.push('<div class="tpl-pkpm-group">' +
        '<div class="tpl-pkpm-head"><span>空间网架参数</span><span class="tpl-pkpm-chip">3D Truss</span></div>' +
        '<table class="tpl-pkpm-grid">' +
          '<tr>' + tpCell("网架形式", tpSel("pattern", [["square", "正放四角锥"], ["diag", "斜放四角锥"]], p.pattern), "", true) +
                   tpCell("支承方式", tpSel("support", [["perimBot", "周边下弦"], ["cornerBot", "四角下弦"], ["perimTop", "周边上弦"]], p.support), "", true) +
                   tpCell("网架高度", tpNum("depth", p.depth, 0.2, 0.5), "m") + '</tr>' +
          '<tr>' + tpCell("X网格数", tpNum("nx", p.nx, 1, 2, 12), "格") +
                   tpCell("Y网格数", tpNum("ny", p.ny, 1, 2, 12), "格") +
                   tpCell("网格尺寸", tpNum("gridSize", p.gridSize, 0.5, 1), "m") + '</tr>' +
        '</table>' +
      '</div>');
    }

    // 关联总信息「0. 常用模式」预设：门刚仅在第 1 页「几何多跨」、复杂钢结构仅在第 1 页「DXF几何」保留
    var showPresetBox = (ui.tplType !== "portal" && ui.tplType !== "complex_steel") ||
      (ui.tplType === "portal" && (ui.tplPortalSub || "geo") === "geo") ||
      (ui.tplType === "complex_steel" && (ui.tplComplexSub || "dxf") === "dxf");
    if (showPresetBox) {
      var curModeId = ui.tplPresetMap[ui.tplType] || "rc_multi";
      var modesList = (window.FrameOverallReport && FrameOverallReport.listCommonModes)
        ? FrameOverallReport.listCommonModes()
        : [
            { id: "portal", name: "门刚" },
            { id: "rc_multi", name: "混凝土多高层" },
            { id: "steel_multi", name: "钢构多高层" },
            { id: "space_steel", name: "空间钢构" }
          ];
      var mOpts = modesList.map(function (m) {
        return '<option value="' + esc(m.id) + '"' + (m.id === curModeId ? ' selected' : '') + '>' + esc(m.name) + (m.tag ? (' (' + esc(m.tag) + ')') : '') + '</option>';
      }).join("");
      h.push('<div class="tpl-preset-box">' +
        '<div class="tpl-sec-ttl" style="margin-bottom:4px">⚙ 关联总信息常用模式</div>' +
        '<select id="tplPresetSelect" style="width:100%">' + mOpts + '</select>' +
        '<label class="chk" style="margin-top:5px"><input type="checkbox" id="tplApplyPresetChk"' + (ui.tplApplyPreset ? ' checked' : '') + ' /> 生成模型时自动应用该总信息预设（同步更新1~10页）</label>' +
      '</div>');
    }

    body.innerHTML = h.join("");
    if ($("tplPresetSelect")) {
      $("tplPresetSelect").addEventListener("change", function () {
        ui.tplPresetMap[ui.tplType] = this.value;
      });
    }
    if ($("tplApplyPresetChk")) {
      $("tplApplyPresetChk").addEventListener("change", function () {
        ui.tplApplyPreset = this.checked;
      });
    }
    body.querySelectorAll(".tpl-tip").forEach(function (tip) {
      function posTip() {
        var r = tip.getBoundingClientRect();
        var tx = Math.min(window.innerWidth - 310, Math.max(12, r.right + 8));
        var ty = Math.min(window.innerHeight - 110, Math.max(12, r.top - 4));
        tip.style.setProperty("--tip-x", tx + "px");
        tip.style.setProperty("--tip-y", ty + "px");
      }
      tip.addEventListener("mouseenter", posTip);
      tip.addEventListener("focus", posTip);
    });
    body.querySelectorAll("button[data-psub]").forEach(function (btn) {
      btn.onclick = function () {
        ui.tplPortalSub = btn.getAttribute("data-psub");
        renderTemplateParams();
      };
    });
    body.querySelectorAll("button[data-f3sub]").forEach(function (btn) {
      btn.onclick = function () {
        ui.tplFrame3dSub = btn.getAttribute("data-f3sub") || "rc";
        ui.tplPresetMap.frame3d = (ui.tplFrame3dSub === "steel") ? "steel_multi" : "rc_multi";
        renderTemplateParams();
        drawTemplatePreview();
      };
    });
    body.querySelectorAll("button[data-cxsub]").forEach(function (btn) {
      btn.onclick = function () {
        ui.tplComplexSub = btn.getAttribute("data-cxsub");
        renderTemplateParams();
      };
    });
    body.querySelectorAll("button[data-cstab]").forEach(function (btn) {
      btn.onclick = function () {
        TPL_PARAMS.complex_steel.stabilityMethod = btn.getAttribute("data-cstab");
        renderTemplateParams();
      };
    });
    body.querySelectorAll("[data-cly-sec]").forEach(function (inp) {
      inp.addEventListener("input", function () {
        var ly = inp.getAttribute("data-cly-sec");
        if (!TPL_PARAMS.complex_steel.layerSections) { TPL_PARAMS.complex_steel.layerSections = {}; }
        TPL_PARAMS.complex_steel.layerSections[ly] = inp.value;
        renderTemplatePreview();
      });
    });
    body.querySelectorAll("[data-cly-pin]").forEach(function (chk) {
      chk.addEventListener("change", function () {
        var ly = chk.getAttribute("data-cly-pin");
        if (!TPL_PARAMS.complex_steel.layerPinned) { TPL_PARAMS.complex_steel.layerPinned = {}; }
        TPL_PARAMS.complex_steel.layerPinned[ly] = chk.checked;
        renderTemplatePreview();
      });
    });
    if ($("btnComplexDxfUpload") && $("tplComplexDxfFile")) {
      $("btnComplexDxfUpload").onclick = function () { $("tplComplexDxfFile").click(); };
      $("tplComplexDxfFile").onchange = function (ev) {
        var f = ev.target && ev.target.files && ev.target.files[0];
        if (!f) { return; }
        var reader = new FileReader();
        reader.onload = function () {
          var txt = String(reader.result || "");
          var pc = TPL_PARAMS.complex_steel;
          pc.dxfSource = "uploaded";
          pc.dxfFileName = f.name || "imported.dxf";
          pc.dxfCustomText = txt;
          renderTemplateParams();
        };
        reader.readAsText(f);
      };
    }
    if ($("btnComplexDxfDefault")) {
      $("btnComplexDxfDefault").onclick = function () {
        var pc = TPL_PARAMS.complex_steel;
        pc.dxfSource = "builtin_tree";
        pc.dxfFileName = "二阶树形分叉钢结构(默认).dxf";
        pc.dxfCustomText = "";
        renderTemplateParams();
      };
    }
    if ($("btnComplexDxfExport")) {
      $("btnComplexDxfExport").onclick = function () {
        var gExp = buildTemplateGeometry("complex_steel", TPL_PARAMS.complex_steel);
        var txtExp = (gExp && gExp.complexMeta && gExp.complexMeta.dxfText) || "";
        if (txtExp && global.FrameDXF && typeof global.FrameDXF.downloadTextFile === "function") {
          global.FrameDXF.downloadTextFile(TPL_PARAMS.complex_steel.dxfFileName || "complex_steel_tree.dxf", txtExp);
        }
      };
    }
    body.querySelectorAll("[data-tp]").forEach(function (inp) {
      var ev = (inp.tagName === "SELECT" || inp.type === "checkbox") ? "change" : "input";
      inp.addEventListener(ev, function () {
        var k = inp.getAttribute("data-tp");
        var needRerender = false;
        if (inp.type === "checkbox") {
          p[k] = inp.checked;
          if (ui.tplType === "portal" && (k === "innerRocker" || k === "haunchApprox" || k === "applyWind" || k === "applySnow" || k === "applyLoads" || k === "windBothDir" || k === "snowUni" || k === "snowLeft" || k === "snowRight" || k === "snowValley" || k === "hasCrane" || k === "craneBrakeOn" || k === "cranePhiInFrame" || k === "craneIsHardHook" || k === "craneIsSuspended" || k === "steppedColFlushOuter")) {
            if (k === "craneIsHardHook") { p.craneAlphaH = inp.checked ? 0.20 : 0.10; }
            if (k === "hasCrane" && inp.checked) {
              applyPortalCraneDefaults(p);
            }
            needRerender = true;
          }
          if (ui.tplType === "complex_steel" && (k === "applyLoads" || k === "applyAutoWind" || k === "includeCanopy" || k === "includeMidRing" || k === "dxfNormalizeZ" || k === "imperfectionBidirectional" || k === "buckleOutPlane3D" || k === "damUseTauB")) {
            needRerender = true;
          }
          if (k === "autoSlabSelfWeight" && ui.tplType === "frame3d") {
            var sdInp = body.querySelector('[data-tp="slabD"]');
            var sdLab = $("tpl-sd-lab");
            if (inp.checked && Math.abs(numVal(p.slabD, -5) - (-5)) < 1e-6) { p.slabD = -2.0; if (sdInp) { sdInp.value = "-2"; } }
            else if (!inp.checked && Math.abs(numVal(p.slabD, -2) - (-2)) < 1e-6) { p.slabD = -5.0; if (sdInp) { sdInp.value = "-5"; } }
            if (sdLab && sdLab.firstChild && sdLab.firstChild.nodeType === 3) {
              sdLab.firstChild.textContent = inp.checked ? "楼面附加恒载 D (kN/m²)" : "楼面总恒载 D (含自重)";
            }
          }
        }
        else if (inp.type === "number") {
          p[k] = parseFloat(inp.value);
          if (ui.tplType === "portal") {
            if (k === "baseElev" || k === "eaveH") {
              var beNote = body.querySelector('[data-base-elev-note="1"]');
              if (beNote) {
                var pmTmp = getPortalMeta(p);
                beNote.innerHTML = '柱脚底板相对 ±0.000 标高（如 -0.35m）· 实际柱高 = <b>' + pmTmp.colH.toFixed(2) + ' m</b>（檐口 ' + pmTmp.eaveH.toFixed(2) + ' − 底板 ' + pmTmp.baseElev.toFixed(2) + '）';
              }
            }
            if (k === "colOuterOffsetMm") {
              var axNote = body.querySelector('[data-axis-note="1"]');
              if (axNote) {
                var shTmp = getPortalEdgeAxisShift(p);
                axNote.textContent = "ℹ " + (shTmp.mode === "outer_offset"
                  ? ("边柱外皮外偏轴线 " + Math.round(shTmp.offsetMm) + "mm，柱轴向里偏 " + Math.round(shTmp.inwardShift * 1000) + "mm")
                  : (shTmp.mode === "bot_center" ? "按标准跨度下柱中心建模（受力偏安全，绘图改外柱皮时需重校吊车净距）" : ("边柱外皮压定位轴线，柱轴向里偏移 h/2 = " + Math.round(shTmp.inwardShift * 1000) + "mm")));
              }
            }
            syncCraneLiveUI(body, p);
          }
        }
        else {
          p[k] = inp.value;
          if (ui.tplType === "frame3d" && (k === "steelStructSys" || k === "bracePattern" || k === "subBeamCount")) {
            needRerender = true;
          }
          if (ui.tplType === "portal" && (k === "upperColSecStr" || k === "upperMidColSecStr") && p.hasCrane && !p.craneIsSuspended) {
            if (p.craneColMode !== "stepped") {
              p.craneColMode = "stepped";
              var cmSel = body.querySelector('[data-tp="craneColMode"]');
              if (cmSel) { cmSel.value = "stepped"; }
            }
            syncCraneLiveUI(body, p);
          }
          if (ui.tplType === "portal" && (k === "colSecStr" || k === "midColSecStr")) {
            syncCraneLiveUI(body, p);
          }
          if (ui.tplType === "complex_steel" && (k === "damProtocol" || k === "imperfectionMode" || k === "imperfectionBase" || k === "nBranch1" || k === "treeUnits" || k === "dxfUnitMode" || k === "supportMode" || k === "jointMode" || k === "windRoughness" || k === "matKey" || k === "buckleRefMode")) {
            if (k === "imperfectionBase") {
              if (inp.value === "H_250") { p.imperfectionDenom = 250; }
              else if (inp.value === "L_300") { p.imperfectionDenom = 300; }
            }
            needRerender = true;
          }
          if (ui.tplType === "portal" && k === "windPreset" && PORTAL_WIND_PRESETS[inp.value]) {
            var wp = PORTAL_WIND_PRESETS[inp.value];
            p.muWallW = wp.wallW; p.muRoofW = wp.roofW; p.muRoofL = wp.roofL; p.muWallL = wp.wallL;
            needRerender = true;
          } else if (ui.tplType === "portal" && (k === "roofType" || k === "colAlignMode" || k === "snowMode" || k === "beamSegMode" || k === "craneColMode" || k === "craneCount" || k === "craneDuty" || k === "craneVendor" || k === "craneSeries" || k === "craneDutyFilter" || k === "craneLibId")) {
            if (k === "beamSegMode") { p.haunchApprox = false; p.beamSegMode = parseInt(inp.value, 10) || 3; }
            if (k === "craneCount") { p.craneCount = parseInt(inp.value, 10) >= 2 ? 2 : 1; }
            if (k === "craneDuty") {
              var isHvyD = (inp.value === "A6_A7" || inp.value === "A8");
              p.cranePhiDyn = isHvyD ? 1.10 : 1.05;
              p.craneMultiFactor = isHvyD ? 0.95 : 0.90;
            }
            if (k === "craneVendor") { p.craneSeries = "all"; p.craneLibId = ""; }
            if (k === "craneSeries") { p.craneLibId = ""; }
            if (k === "craneDutyFilter") {
              var CLf = getCraneLibUI();
              var prevRec = (CLf && p.craneLibId) ? CLf.getCraneById(p.craneLibId) : null;
              if (CLf && inp.value !== "all") {
                var poolD = CLf.queryCranes({ vendor: p.craneVendor || "all", series: p.craneSeries || "all", duty: inp.value });
                var sameMatch = prevRec ? poolD.find(function (c) { return c.Q === prevRec.Q && Math.abs(c.S - prevRec.S) < 0.1; }) : null;
                var pickD = sameMatch || poolD[0] || null;
                if (pickD) {
                  p.craneLibId = pickD.id;
                  p.craneDuty = pickD.duty;
                  p.craneQ = pickD.Q; p.craneGtrolley = pickD.Gtrolley;
                  p.cranePmax = pickD.Pmax; p.cranePmin = pickD.Pmin;
                  p.craneWheelK = pickD.K; p.craneWheelD = pickD.dMin;
                  p.craneHcrane = pickD.Hcrane; p.craneWheelCount = pickD.wheelCount || 4;
                  p.craneEndOverhang = pickD.endOverhang || 0.22;
                  p.craneSideClearMin = pickD.sideClearMin || 0.10;
                  p.craneTopClearMin = pickD.topClearMin || 0.15;
                  if (pickD.stdLambda > 0) { p.craneEcc = pickD.stdLambda; }
                  p.craneIsSuspended = !!pickD.isSuspended; p.craneIsHardHook = !!pickD.isHardHook;
                  p.craneAlphaH = pickD.alphaH; p.cranePhiDyn = pickD.phiDyn;
                  p.craneMultiFactor = (pickD.duty === "A6_A7" || pickD.duty === "A8") ? 0.95 : 0.90;
                  p.craneRailH = Math.round((pickD.hRail / 1000) * 1000) / 1000;
                  var estPickD = estimateCraneBeamHFromAtlasUI(pickD.Q, p.baySpacing);
                  if (estPickD && estPickD.H > 200) { p.craneBeamH = Math.round((estPickD.H / 1000) * 1000) / 1000; }
                } else {
                  p.craneLibId = "";
                }
              }
            }
            if (k === "craneLibId") {
              var CLp = getCraneLibUI();
              var recP = (CLp && inp.value) ? CLp.getCraneById(inp.value) : null;
              if (recP) {
                p.craneVendor = recP.vendor;
                p.craneSeries = recP.series;
                p.craneDuty = recP.duty;
                p.craneQ = recP.Q;
                p.craneGtrolley = recP.Gtrolley;
                p.cranePmax = recP.Pmax;
                p.cranePmin = recP.Pmin;
                p.craneWheelK = recP.K;
                p.craneWheelD = recP.dMin;
                p.craneHcrane = recP.Hcrane;
                p.craneEndOverhang = recP.endOverhang || 0.22;
                p.craneSideClearMin = recP.sideClearMin || 0.10;
                p.craneTopClearMin = recP.topClearMin || 0.15;
                if (recP.stdLambda > 0) { p.craneEcc = recP.stdLambda; }
                p.craneWheelCount = recP.wheelCount || 4;
                p.craneIsSuspended = !!recP.isSuspended;
                p.craneIsHardHook = !!recP.isHardHook;
                p.craneAlphaH = recP.alphaH;
                p.cranePhiDyn = recP.phiDyn;
                p.craneMultiFactor = (recP.duty === "A6_A7" || recP.duty === "A8") ? 0.95 : 0.90;
                p.craneRailH = Math.round((recP.hRail / 1000) * 1000) / 1000;
                var estRecP = estimateCraneBeamHFromAtlasUI(recP.Q, p.baySpacing);
                if (estRecP && estRecP.H > 200) { p.craneBeamH = Math.round((estRecP.H / 1000) * 1000) / 1000; }
                p.craneBeamG = Math.round((recP.gTrack + (recP.Q >= 32 ? 1.6 : (recP.Q >= 16 ? 1.1 : 0.75))) * 100) / 100;
                if (recP.isSuspended) { p.craneColMode = "corbel"; }
              }
            }
            needRerender = true;
          }
        }
        if (needRerender) {
          renderTemplateParams();
        } else {
          renderTemplatePreviewBar();
          renderTemplatePreview();
        }
      });
    });
    renderTemplatePreviewBar();
    renderTemplatePreview();
  }

  function applyTemplateToModel() {
    if (!B) { return; }
    var p = TPL_PARAMS[ui.tplType];
    if (ui.tplType === "frame3d" && global.FrameYJK && typeof B.enterYJKWithProject === "function") {
      var parseList3 = function (s, fb) {
        var a = String(s || "").split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v >= 0.5; });
        return a.length ? a : fb;
      };
      var parseBxH3 = function (s, db, dh) {
        var parts = String(s || "").toLowerCase().split(/[x×*,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v > 0.05; });
        if (parts.length >= 2) { return { b: parts[0], h: parts[1] }; }
        if (parts.length === 1) { return { b: parts[0], h: parts[0] }; }
        return { b: db, h: dh };
      };
      var matSpecOf3 = function (k) {
        var key = String(k || "C30").toUpperCase();
        if (key === "Q235" || key === "Q345" || key === "Q355") { return { label: key, E: 2.06e8, nu: 0.30 }; }
        if (key === "AL6061") { return { label: "AL6061", E: 6.9e7, nu: 0.33 }; }
        if (key === "C25") { return { label: "C25", E: 2.80e7, nu: 0.20 }; }
        if (key === "C35") { return { label: "C35", E: 3.15e7, nu: 0.20 }; }
        if (key === "C40") { return { label: "C40", E: 3.25e7, nu: 0.20 }; }
        if (key === "C45") { return { label: "C45", E: 3.35e7, nu: 0.20 }; }
        if (key === "C50") { return { label: "C50", E: 3.45e7, nu: 0.20 }; }
        return { label: "C30", E: 3.0e7, nu: 0.20 };
      };
      var isSteel3 = (ui.tplFrame3dSub === "steel");
      var smEng = global.FrameSteelMulti || null;
      var autoSw3 = !!p.autoSlabSelfWeight;
      var colSecObj3, bmSecObj3, bmYSecObj3 = null, matObj3, slabMatObj3;
      if (isSteel3) {
        var stKey3 = String(p.steelMatKey || "Q355").toUpperCase();
        matObj3 = { label: stKey3, E: 2.06e8, nu: 0.30 };
        slabMatObj3 = { label: "C30", E: 3.0e7, nu: 0.20 };
        colSecObj3 = smEng ? smEng.parseSteelSecStr(p.steelColSecStr || "□400×400×16", { type: "box", h: 0.4, b: 0.4, tw: 0.016, tf: 0.016 }) : { type: "box", h: 0.4, b: 0.4, tw: 0.016, tf: 0.016 };
        bmSecObj3 = smEng ? smEng.parseSteelSecStr(p.steelBeamSecStr || "H500×200×10×16", { type: "I", h: 0.5, b: 0.2, tw: 0.010, tf: 0.016 }) : { type: "I", h: 0.5, b: 0.2, tw: 0.010, tf: 0.016 };
        if (String(p.steelBeamYSecStr || "").trim()) {
          bmYSecObj3 = smEng ? smEng.parseSteelSecStr(p.steelBeamYSecStr, bmSecObj3) : bmSecObj3;
        }
      } else {
        var colS3 = parseBxH3(p.colSecStr, 0.5, 0.5);
        var bmS3 = parseBxH3(p.beamSecStr, 0.3, 0.6);
        colSecObj3 = { type: "rect", b: colS3.b, h: colS3.h };
        bmSecObj3 = { type: "rect", b: bmS3.b, h: bmS3.h };
        matObj3 = matSpecOf3(p.matKey);
        slabMatObj3 = matObj3;
      }
      var np3 = global.FrameYJK.createDefaultProject({
        xSpacings: parseList3(p.xSpacings, [6, 6]),
        ySpacings: parseList3(p.ySpacings, [6, 6]),
        stories: Math.max(1, parseInt(p.stories, 10) || 4),
        firstHeight: Math.max(0.5, numVal(p.firstH, 4.2)),
        typicalHeight: Math.max(0.5, numVal(p.storyH, 3.6)),
        colSec: colSecObj3,
        beamSec: bmSecObj3,
        mat: matObj3,
        slabMat: slabMatObj3,
        slabT: numVal(p.slabT, 0.12),
        slabD: numVal(p.slabD, autoSw3 ? -2.0 : -5.0),
        slabL: numVal(p.slabL, -2.0),
        autoSlabSelfWeight: autoSw3,
        slabLoadMode: p.slabLoadMode || "twoWay",
        slabAssumption: p.slabAssumption || "rigid"
      });
      if (isSteel3 && smEng && typeof smEng.applySteelMultiToYJKProject === "function") {
        smEng.applySteelMultiToYJKProject(np3, {
          structSys: p.steelStructSys || "steel_frame",
          mat: matObj3,
          slabMat: slabMatObj3,
          slabSystem: p.slabSystem || "composite_deck",
          beamYSec: bmYSecObj3,
          subBeamCount: parseInt(p.subBeamCount, 10) || 0,
          subBeamDir: p.subBeamDir || "X",
          subBeamSecStr: p.subBeamSecStr || "H300×150×6.5×9",
          bracePattern: p.steelStructSys === "steel_brace" ? (p.bracePattern || "X") : "none",
          braceLayout: p.braceLayout || "corners",
          braceSecStr: p.braceSecStr || "H250×250×9×14",
          support: p.steelSupport || "fixed",
          compositeBeam: !!p.compositeBeam,
          beamSlabRestraint: p.beamSlabRestraint !== false
        }, global.FrameYJK);
      }
      if (ui.tplApplyPreset && typeof B.applyOverallPresetMode === "function") {
        var presetId3 = isSteel3 ? "steel_multi" : (ui.tplPresetMap[ui.tplType] || "rc_multi");
        B.applyOverallPresetMode(presetId3);
        if (isSteel3 && B.D && B.D.overallCfg) {
          B.D.overallCfg.structSys = p.steelStructSys || "steel_frame";
          B.D.overallCfg.driftLimDen = (p.steelStructSys === "steel_brace") ? 300 : 250;
          B.D.overallCfg.compositeBeam = !!p.compositeBeam;
          B.D.overallCfg.beamSlabRestraint = p.beamSlabRestraint !== false;
          B.D.overallCfg.inPlaneMethod = p.steelInPlaneMethod || "gb50017_e";
          B.D.overallCfg.imperfectionMode = p.steelImperfectionMode || "notional";
        }
      }
      closeTemplateModal();
      B.enterYJKWithProject(np3, "已按模板生成 " + np3.storyAssembly.length + " 层 YJK " + (isSteel3 ? "钢结构多高层" : "混凝土多高层") + "模型。");
      renderAll();
      return;
    }
    if (B.D.modelMode === "yjk" && typeof B.setModelMode === "function") {
      B.setModelMode("free");
    }
    var geo = buildTemplateGeometry(ui.tplType, p);
    var targetDim = geo.is3d ? "3d" : "2d";

    if (ui.tplReplace) {
      B.resetFreeModel(targetDim);
    } else if (geo.is3d && B.D.dim !== "3d") {
      B.setDim("3d");
    }

    ensureLibraries();
    var maps = B.getMaps();

    // 为对应模板写入规范材料与截面到「定义」库
    var matId, colSecId, midColSecId, beamSecId, haunchSecId, webSecId;
    if (ui.tplType === "portal") {
      var mkP = String(p.matKey || "Q355").toUpperCase();
      matId = ensureMatInLib({ id: mkP, name: mkP, E: 2.06e8, nu: 0.30, isConc: false, rebar: "" });
      var cObj = parsePortalSection(p.colSecStr, { type: "I", h: 0.50, b: 0.25, tw: 0.008, tf: 0.014 });
      var mcObj = parsePortalSection(p.midColSecStr, { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 });
      var bObj = parsePortalSection(p.beamSecStr, { type: "I", h: 0.45, b: 0.22, tw: 0.008, tf: 0.012 });
      var hObj = parsePortalSection(p.haunchSecStr, { type: "I", h: 0.65, b: 0.22, tw: 0.008, tf: 0.012 });
      var tObj = parsePortalSection(p.tieSecStr, { type: "pipe", d: 0.14, t: 0.005 });
      colSecId = ensureSecInLib(Object.assign({ name: secDesc(cObj) }, cObj));
      midColSecId = ensureSecInLib(Object.assign({ name: secDesc(mcObj) }, mcObj));
      beamSecId = ensureSecInLib(Object.assign({ name: secDesc(bObj) }, bObj));
      haunchSecId = ensureSecInLib(Object.assign({ name: secDesc(hObj) }, hObj));
      webSecId = ensureSecInLib(Object.assign({ name: secDesc(tObj) }, tObj));
    } else if (ui.tplType === "complex_steel") {
      var mkC = String(p.matKey || "Q355").toUpperCase();
      matId = ensureMatInLib({ id: mkC, name: mkC, E: 2.06e8, nu: 0.30, isConc: false, rebar: "" });
      var defSecObjC = parsePortalSection(p.defaultSecStr || "Ø219×10", { type: "pipe", d: 0.219, t: 0.010 });
      colSecId = ensureSecInLib(Object.assign({ name: secDesc(defSecObjC) }, defSecObjC));
      midColSecId = colSecId;
      beamSecId = colSecId;
      haunchSecId = colSecId;
      webSecId = colSecId;
      var lyMapC = p.layerSections || {};
      Object.keys(lyMapC).forEach(function (lk) {
        var so = parsePortalSection(lyMapC[lk], defSecObjC);
        ensureSecInLib(Object.assign({ name: secDesc(so) }, so));
      });
    } else if (ui.tplType === "truss") {
      matId = ensureMatInLib({ id: "Q345", name: "Q345", E: 2.06e8, nu: 0.30, isConc: false, rebar: "" });
      colSecId = ensureSecInLib({ name: "Ø140", type: "circle", d: numVal(p.pipeD, 0.14) });
      midColSecId = colSecId;
      beamSecId = colSecId;
      haunchSecId = colSecId;
      webSecId = ensureSecInLib({ name: "Ø114", type: "circle", d: Math.max(0.06, numVal(p.pipeD, 0.14) * 0.8) });
    } else {
      matId = ensureMatInLib({ id: "C30", name: "C30", E: 3.00e7, nu: 0.20, isConc: true, rebar: "HRB400" });
      var cb = Math.max(0.2, numVal(p.colB, 0.5));
      var bh = Math.max(0.25, numVal(p.beamH, 0.6));
      var bb = Math.max(0.15, numVal(p.beamB, 0.3));
      colSecId = ensureSecInLib({ name: "C" + Math.round(cb * 1000) + "×" + Math.round(cb * 1000), type: "rect", b: cb, h: cb });
      midColSecId = colSecId;
      beamSecId = ensureSecInLib({ name: "B" + Math.round(bb * 1000) + "×" + Math.round(bh * 1000), type: "rect", b: bb, h: bh });
      haunchSecId = beamSecId;
      webSecId = beamSecId;
    }

    var matObj = findMat(matId);
    var colSec = findSec(colSecId), midColSec = findSec(midColSecId), beamSec = findSec(beamSecId), haunchSec = findSec(haunchSecId), webSec = findSec(webSecId);

    var idMap = geo.nodes.map(function (n) {
      return B.addNode(n.x, n.z, n.bc, n.y).id;
    });

    var memIdMap = geo.members.map(function (m) {
      var role = (m.role === "col" || m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker" || m.role === "branch") ? "col" : "beam";
      var nm = B.addMemberById(idMap[m.a], idMap[m.b], role);
      if (!nm) { return null; }
      if (m.layer) { nm.dxfLayer = m.layer; }
      var useSec = beamSec;
      var flipRafter = (ui.tplType === "portal" && m.role === "rafter" && m.slopeDir === "down");
      if (m.role === "col" || m.role === "colOuter") { useSec = colSec; }
      else if (m.role === "colInner" || m.role === "colRocker") { useSec = midColSec; }
      else if (m.role === "haunch") { useSec = haunchSec; }
      else if (m.role === "web" || m.role === "tie" || m.role === "brace") { useSec = webSec; }
      if ((ui.tplType === "portal" || ui.tplType === "complex_steel") && m.sec) {
        maps.memSec[nm.id] = Object.assign({}, m.sec);
      } else if (useSec) {
        var payload = makeMemSecPayload(useSec);
        maps.memSec[nm.id] = flipRafter ? flipTaperEnds(payload) : payload;
      }
      if (ui.tplType === "portal" && (m.role === "rafter" || m.role === "colOuter" || m.role === "colInner")) {
        if (numVal(p.l1Top, 0) > 0) { nm.l1Top = numVal(p.l1Top, 1.5); }
        if (numVal(p.l1Bot, 0) > 0) { nm.l1Bot = numVal(p.l1Bot, 3.0); }
      }
      if (matObj) {
        maps.memMat[nm.id] = makeMatPayload(matObj);
        if (matObj.isConc) {
          var rb = B.REBARS[matObj.rebar || "HRB400"] || { fyk: 400, fy: 360 };
          maps.memRebar[nm.id] = { grade: matObj.rebar || "HRB400", fyk: rb.fyk, fd: rb.fy };
        } else { delete maps.memRebar[nm.id]; }
      }
      if (ui.tplType === "truss" || m.releaseA || m.releaseB) {
        maps.memReleases[nm.id] = {
          startM: ui.tplType === "truss" ? true : !!m.releaseA,
          endM: ui.tplType === "truss" ? true : !!m.releaseB
        };
      }
      if (m.ecc && (m.ecc.dxA || m.ecc.dyA || m.ecc.dzA || m.ecc.dxB || m.ecc.dyB || m.ecc.dzB)) {
        maps.memEcc[nm.id] = {
          dxA: +m.ecc.dxA || 0, dyA: +m.ecc.dyA || 0, dzA: +m.ecc.dzA || 0,
          dxB: +m.ecc.dxB || 0, dyB: +m.ecc.dyB || 0, dzB: +m.ecc.dzB || 0
        };
      }
      return nm.id;
    });

    if (ui.tplType === "portal" && geo.portalMeta && typeof B.setPortalMeta === "function") {
      var pmSaved = JSON.parse(JSON.stringify(geo.portalMeta));
      if (Array.isArray(pmSaved.corbels)) {
        pmSaved.corbels.forEach(function (cb) {
          if (cb.nodeIdx != null && idMap[cb.nodeIdx] != null) { cb.nodeId = idMap[cb.nodeIdx]; }
        });
      }
      B.setPortalMeta(pmSaved);
      if (global.FramePortalDetailUI && typeof global.FramePortalDetailUI.syncFromModelMeta === "function") {
        global.FramePortalDetailUI.syncFromModelMeta(pmSaved);
      }
    }
    if (ui.tplType === "portal" && p.applyLoads && typeof B.setLoadCaseBucket === "function") {
      var pBuckets = buildPortalFrameLoads(p, geo, idMap, memIdMap);
      Object.keys(pBuckets).forEach(function (cid) {
        B.setLoadCaseBucket(cid, pBuckets[cid]);
      });
      if (typeof B.syncTemplateLoads === "function") {
        B.syncTemplateLoads({
          autoSelfWeight: !!p.autoSelfWeight,
          activeCase: "D",
          craneComboOpts: p.hasCrane ? { craneDuty: p.craneDuty, craneIsHardHook: !!p.craneIsHardHook } : null
        });
      }
    }
    if (ui.tplType === "portal" && B.D) {
      if (!B.D.overallCfg) { B.D.overallCfg = {}; }
      var chosenMethod = p.inPlaneMethod || "gb51022_a08";
      if (p.hasCrane && !p.craneIsSuspended && p.craneColMode === "stepped" && chosenMethod === "gb51022_a08") {
        chosenMethod = "gb51022_a"; // 阶形柱自动切换为 GB 51022 附录 A.0.5
      }
      B.D.overallCfg.inPlaneMethod = chosenMethod;
      B.D.overallCfg.outPlaneMethod = "brace_spacing";
    }

    geo.areas.forEach(function (a) {
      var na = B.addAreaByIds(a.ids.map(function (idx) { return idMap[idx]; }), "shell");
      if (na && matObj) {
        maps.areaMat[na.id] = makeMatPayload(matObj);
        maps.areaSec[na.id] = { t: numVal(p.slabT, 0.12), kind: "shell-thick", libId: "S120" };
      }
    });

    if (ui.tplApplyPreset && typeof B.applyOverallPresetMode === "function") {
      var linkedMode = ui.tplPresetMap[ui.tplType] || "rc_multi";
      B.applyOverallPresetMode(linkedMode);
    }

    if (ui.tplType === "complex_steel") {
      if (p.applyLoads && typeof B.setLoadCaseBucket === "function") {
        var cBuckets = buildComplexSteelLoads(p, geo, idMap);
        B.setLoadCaseBucket("D", cBuckets.D);
        B.setLoadCaseBucket("L", cBuckets.L);
      }
      if (B.D) {
        if (!B.D.overallCfg) { B.D.overallCfg = {}; }
        var smC = p.stabilityMethod || "buckling";
        var isAiscC = (smC === "direct_elastic" && p.damProtocol === "aisc_080_l1000");
        B.D.designSteel = p.codeSteel || "GB50017-2017";
        B.D.overallCfg.codeSteel = p.codeSteel || "GB50017-2017";
        B.D.overallCfg.inPlaneMethod = smC;
        B.D.overallCfg.outPlaneMethod = (smC === "buckling" && p.buckleOutPlane3D !== false) ? "buckling_3d" : "brace_spacing";
        B.D.overallCfg.damProtocol = p.damProtocol || "gb50017_table522";
        B.D.overallCfg.damUseTauB = !!p.damUseTauB;
        B.D.overallCfg.damEiFactor = isAiscC ? 0.80 : 1.0;
        B.D.overallCfg.damEaFactor = isAiscC ? 0.80 : 1.0;
        B.D.overallCfg.damNsubMin = isAiscC ? 4 : 1;
        B.D.overallCfg.pDeltaMaxIter = Math.max(5, parseInt(p.pDeltaMaxIter, 10) || 15);
        B.D.overallCfg.pDeltaTol = numVal(p.pDeltaTol, 1e-4);
        B.D.overallCfg.windW0 = Math.max(0.05, numVal(p.w0, 0.45));
        B.D.overallCfg.windRoughness = String(p.windRoughness || "B").toUpperCase();
        B.D.overallCfg.windShapeCoef = Math.max(0.2, numVal(p.windMuS, 1.30));
        B.D.bucklingCfg = {
          numModes: Math.max(1, Math.min(20, parseInt(p.buckleNumModes, 10) || 6)),
          refMode: p.buckleRefMode || "single",
          refCaseKey: "AUTO_GRAVITY",
          localEnergyThresh: numVal(p.buckleLocalThresh, 0.65),
          selectedModes: [],
          imperfectionMode: p.imperfectionMode || "buckling_mode",
          imperfectionBase: p.imperfectionBase || "H_250",
          imperfectionDenom: Math.max(50, parseInt(p.imperfectionDenom, 10) || 250),
          imperfectionBidirectional: p.imperfectionBidirectional !== false
        };
      }
      if (typeof B.syncTemplateLoads === "function") {
        B.syncTemplateLoads({
          autoSelfWeight: p.autoSelfWeight !== false,
          activeCase: "D",
          autoWindCfg: p.applyAutoWind !== false ? {
            w0: Math.max(0.05, numVal(p.w0, 0.45)),
            roughness: String(p.windRoughness || "B").toUpperCase(),
            muS: Math.max(0.2, numVal(p.windMuS, 1.30)),
            betaZ: Math.max(0.5, numVal(p.windBetaZ, 1.20))
          } : null,
          disableAutoWind: p.applyAutoWind === false,
          autoSpectrum: false
        });
      }
    }
    if (ui.tplType === "portal" && B.D) {
      if (!B.D.overallCfg) { B.D.overallCfg = {}; }
      var chosenMethodP = p.inPlaneMethod || "gb51022_a08";
      if (p.hasCrane && !p.craneIsSuspended && p.craneColMode === "stepped" && chosenMethodP === "gb51022_a08") {
        chosenMethodP = "gb51022_a";
      }
      B.D.overallCfg.inPlaneMethod = chosenMethodP;
      B.D.overallCfg.outPlaneMethod = "brace_spacing";
    }
    closeTemplateModal();
    B.rebuild();
    B.fitView();
    renderAll();
  }

  function openTemplateModal(initialType) {
    if (initialType && TPL_PARAMS[initialType]) { ui.tplType = initialType; }
    else if (B && B.D && B.D.modelMode === "yjk") { ui.tplType = "frame3d"; }
    var m = $("tplModal");
    if (!m) { return; }
    m.classList.remove("hidden");
    m.querySelectorAll("#tplTypeTabs button").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-tpl") === ui.tplType);
    });
    if ($("tplReplaceChk")) { $("tplReplaceChk").checked = ui.tplReplace; }
    renderTemplateParams();
  }

  function closeTemplateModal() {
    var m = $("tplModal");
    if (m) { m.classList.add("hidden"); }
  }

  function wireTemplateModal() {
    var m = $("tplModal");
    if (!m) { return; }
    if ($("tplModalClose")) { $("tplModalClose").onclick = closeTemplateModal; }
    if ($("btnTplCancel")) { $("btnTplCancel").onclick = closeTemplateModal; }
    if ($("btnTplApply")) { $("btnTplApply").onclick = applyTemplateToModel; }
    if ($("tplReplaceChk")) {
      $("tplReplaceChk").onchange = function () { ui.tplReplace = this.checked; };
    }
    m.querySelectorAll("#tplTypeTabs button").forEach(function (b) {
      b.onclick = function () {
        ui.tplType = b.getAttribute("data-tpl");
        m.querySelectorAll("#tplTypeTabs button").forEach(function (x) {
          x.classList.toggle("active", x === b);
        });
        renderTemplateParams();
      };
    });
    // 拖拽旋转 3D 预览
    var cv = $("tplPreviewCanvas");
    if (cv) {
      cv.addEventListener("mousedown", function (e) {
        ui.tplDrag = { x: e.clientX, y: e.clientY, yaw: ui.tplYaw, pitch: ui.tplPitch };
      });
      window.addEventListener("mousemove", function (e) {
        if (!ui.tplDrag) { return; }
        ui.tplYaw = ui.tplDrag.yaw + (e.clientX - ui.tplDrag.x) * 0.01;
        ui.tplPitch = Math.max(-1.2, Math.min(1.2, ui.tplDrag.pitch + (e.clientY - ui.tplDrag.y) * 0.01));
        renderTemplatePreview();
      });
      window.addEventListener("mouseup", function () { ui.tplDrag = null; });
    }
  }

  function renderAll() {
    if (!B) { return; }
    if (B.D.modelMode !== "yjk") {
      _defineTargetHost = $("host-model-define");
      _defineOnChange = null;
      renderDefineTab(_defineTargetHost);
    } else if (_defineTargetHost && _defineTargetHost.isConnected) {
      renderDefineTab(_defineTargetHost);
    }
    renderPropTab();
    renderEditTab();
    syncEditRibbonBtns();
    if (_defineOnChange) { try { _defineOnChange(); } catch (e) {} }
  }

  function onModeChange(mode) {
    if (!B || B.D.modelMode === "yjk" || B.D.menu !== "model") { return; }
    if (mode === "node" || mode === "member" || mode === "plane" || mode === "shell") {
      if (B.D.modelSub !== "prop") { B.setModelSub("prop"); }
    }
    renderPropTab();
    syncEditRibbonBtns();
  }

  function onSelectionChange() {
    if (!B || B.D.modelMode === "yjk") { return; }
    renderPropTab();
    if (B.D.modelSub === "edit") { renderEditTab(); }
  }

  function init(bridge) {
    B = bridge;
    ensureLibraries();
    wireTemplateModal();

    // 绑定左侧「模板」按钮
    if ($("btn-model-template")) {
      $("btn-model-template").addEventListener("click", function () { openTemplateModal(); });
    }
    // 绑定顶栏「移动 / 复制 / 镜像」快捷按钮（直达编辑子面板）
    document.querySelectorAll('#ribbonBar [data-medit]').forEach(function (btn) {
      btn.addEventListener("click", function () {
        openEditOp(btn.getAttribute("data-medit"));
      });
    });

    renderAll();
  }

  global.FrameModelUI = {
    init: init,
    renderAll: renderAll,
    renderDefineTab: renderDefineTab,
    renderPropTab: renderPropTab,
    renderEditTab: renderEditTab,
    openEditOp: openEditOp,
    openTemplateModal: openTemplateModal,
    closeTemplateModal: closeTemplateModal,
    onModeChange: onModeChange,
    onSelectionChange: onSelectionChange,
    getDefaultNodeBc: getDefaultNodeBc,
    applyCreateDefaultsForMember: applyCreateDefaultsForMember,
    applyCreateDefaultsForArea: applyCreateDefaultsForArea,
    syncEditRibbonBtns: syncEditRibbonBtns,
    ensureLibraries: ensureLibraries,
    renderDefineInto: renderDefineInto,
    renderCompactSecHTML: renderCompactSecHTML,
    bindCompactSecEvents: bindCompactSecEvents,
    readCompactSec: readCompactSec,
    secOptionsHTML: secOptionsHTML,
    matOptionsHTML: matOptionsHTML,
    areaSecOptionsHTML: areaSecOptionsHTML,
    bcPresetOptionsHTML: bcPresetOptionsHTML,
    renderNodeBcCardHTML: renderNodeBcCardHTML,
    bindNodeBcCardEvents: bindNodeBcCardEvents,
    findSec: findSec,
    findMat: findMat,
    findAreaSec: findAreaSec,
    ensureSecInLib: ensureSecInLib,
    ensureMatInLib: ensureMatInLib,
    makeMemSecPayload: makeMemSecPayload,
    makeMatPayload: makeMatPayload,
    matchSecIdForObj: matchSecIdForObj,
    matchMatIdForObj: matchMatIdForObj,
    secDesc: secDesc,
    parsePortalSection: parsePortalSection,
    flipTaperEnds: flipTaperEnds,
    buildTemplateGeometry: buildTemplateGeometry,
    buildPortalFrameLoads: buildPortalFrameLoads,
    getPortalCraneSummary: getPortalCraneSummary,
    getPortalEdgeAxisShift: getPortalEdgeAxisShift,
    applyPortalCraneDefaults: applyPortalCraneDefaults,
    parseCraneSpanIndices: parseCraneSpanIndices,
    PORTAL_WIND_PRESETS: PORTAL_WIND_PRESETS,
    TPL_PARAMS: TPL_PARAMS
  };
})(typeof window !== "undefined" ? window : globalThis);
