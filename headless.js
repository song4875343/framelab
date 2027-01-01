/* FrameLab 零 DOM 无头计算与建模编排入口（面向 Node.js 脚本与外部 LLM Agent）
 *
 * 用法：
 *   const FL = require("./headless.js");
 *   // 1. 用 YJK 标准层建模（支持轴号寻址）或直接构造自由 2D/3D 模型
 *   // 2. 一行运行全流程：编译 → 53项自动体检 → 自动风载 → 反应谱 → 静力求解 → 规范配筋 → 10章总体指标
 *   // 3. 导出与 index.html「打开」按钮 100% 兼容的 .framelab.json 工程文件及平面配筋 SVG / 数检报告
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = __dirname;

// 按 index.html 相同依赖顺序加载零 DOM 核心引擎到 globalThis
const CORE_MODULES = [
  "load_cases.js",
  "column_pmm.js",
  "steel_toolbox.js",
  "second_order.js",
  "effective_length.js",
  "wall_design.js",
  "design.js",
  "overall_report.js",
  "calcbook.js",
  "faer_wasm/framelab_faer_wasm.b64.js",
  "solver_wasm.js",
  "solver.js",
  "response_spectrum.js",
  "buckling_analysis.js",
  "yjk_model.js",
  "model_check.js",
  "rebar_plan.js",
  "rebar_takeoff.js",
  "project_io.js",
  "raft_mesher.js",
  "raft_model.js",
  "steel_conn_toolbox.js",
  "dxf_io.js",
  "portal_geometry.js",
  "portal_joint_engine.js",
  "portal_detail_scene.js"
];

for (const file of CORE_MODULES) {
  const full = path.join(ROOT, file);
  if (!fs.existsSync(full)) {
    throw new Error("FrameLab headless 缺少核心模块: " + full);
  }
  const mod = require(full);
  // 兼容仅 module.exports 或挂载 globalThis 的模块
  void mod;
}

const FrameYJK = globalThis.FrameYJK;
const FrameLoadCases = globalThis.FrameLoadCases;
const FrameModelCheck = globalThis.FrameModelCheck;
const FrameSolver = globalThis.FrameSolver;
const FrameResponseSpectrum = globalThis.FrameResponseSpectrum;
const FrameBuckling = globalThis.FrameBuckling;
const FrameDesign = globalThis.FrameDesign;
const FrameWallDesign = globalThis.FrameWallDesign;
const FrameOverallReport = globalThis.FrameOverallReport;
const FrameRebarPlan = globalThis.FrameRebarPlan;
const FrameRebarTakeoff = globalThis.FrameRebarTakeoff;
const FrameCalcBook = globalThis.FrameCalcBook;
const FrameColumnPMM = globalThis.FrameColumnPMM;
const FrameSteelToolbox = globalThis.FrameSteelToolbox;
const FrameSecondOrder = globalThis.FrameSecondOrder;
const FrameEffectiveLength = globalThis.FrameEffectiveLength;
const FrameProjectIO = globalThis.FrameProjectIO;
const RaftMesher = globalThis.RaftMesher;
const FrameRaft = globalThis.FrameRaft;

// 标准材料库（E 单位 kN/m² = kPa，与 index.html 完全一致）
const MATERIALS = {
  C20:  { label: "C20",  E: 2.55e7, nu: 0.20 },
  C25:  { label: "C25",  E: 2.80e7, nu: 0.20 },
  C30:  { label: "C30",  E: 3.00e7, nu: 0.20 },
  C35:  { label: "C35",  E: 3.15e7, nu: 0.20 },
  C40:  { label: "C40",  E: 3.25e7, nu: 0.20 },
  C45:  { label: "C45",  E: 3.35e7, nu: 0.20 },
  C50:  { label: "C50",  E: 3.45e7, nu: 0.20 },
  C55:  { label: "C55",  E: 3.55e7, nu: 0.20 },
  C60:  { label: "C60",  E: 3.60e7, nu: 0.20 },
  Q235: { label: "Q235", E: 2.06e8, nu: 0.30 },
  Q345: { label: "Q345", E: 2.06e8, nu: 0.30 },
  Q355: { label: "Q355", E: 2.06e8, nu: 0.30 },
  Q390: { label: "Q390", E: 2.06e8, nu: 0.30 },
  Q420: { label: "Q420", E: 2.06e8, nu: 0.30 }
};

const DEF_STIFF = {
  col:  { EA: 4.5e6, EI: 93750,  GA: 1.0e9 },
  beam: { EA: 4.5e6, EI: 150000, GA: 1.0e9 },
  user: { EA: 4.5e6, EI: 150000, GA: 1.0e9 }
};

function clone(x) {
  return x == null ? x : JSON.parse(JSON.stringify(x));
}

function toMeter(v) {
  const n = Number(v);
  if (!isFinite(n) || n <= 0) return 0;
  return n > 10 ? n / 1000 : n; // >10 自动视为 mm 转为 m
}

/**
 * 便捷解析截面：支持对象或字符串简写
 * 如 "300x600" / "300×600" -> { type:"rect", b:0.3, h:0.6 }
 *    "D600" -> { type:"circle", d:0.6 }
 *    "H400x200x8x12" -> { type:"I", h:0.4, b:0.2, tw:0.008, tf:0.012 }
 */
function parseSection(spec, fallback) {
  if (spec && typeof spec === "object") return clone(spec);
  const s = String(spec || "").trim().toUpperCase().replace(/[×*]/g, "X");
  if (!s) return fallback ? clone(fallback) : { type: "rect", b: 0.3, h: 0.6 };
  const mI = /^H(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)$/.exec(s);
  if (mI) {
    return { type: "I", h: toMeter(mI[1]), b: toMeter(mI[2]), tw: toMeter(mI[3]), tf: toMeter(mI[4]) };
  }
  const mC = /^[DΦ](\d+(?:\.\d+)?)$/.exec(s);
  if (mC) {
    return { type: "circle", d: toMeter(mC[1]) };
  }
  const mR = /^(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)$/.exec(s);
  if (mR) {
    return { type: "rect", b: toMeter(mR[1]), h: toMeter(mR[2]) };
  }
  return fallback ? clone(fallback) : { type: "rect", b: 0.3, h: 0.6 };
}

/**
 * 便捷解析材料：支持对象或牌号字符串 ("C30" / "C35" / "Q355" 等)
 */
function parseMaterial(spec, fallback) {
  if (spec && typeof spec === "object" && isFinite(Number(spec.E))) return clone(spec);
  const k = String(spec || "").trim().toUpperCase();
  if (MATERIALS[k]) return clone(MATERIALS[k]);
  return fallback ? clone(fallback) : clone(MATERIALS.C30);
}

/* ==================== YJK 轴号寻址便捷辅助 ==================== */

function axisPoint(proj, label1, label2, gridId) {
  const grids = (proj && proj.grids) || [];
  const g = gridId ? grids.find((x) => x.id === gridId) : grids[0];
  if (!g) throw new Error("工程中未找到主轴网");
  const xs = [0], ys = [0];
  (g.xSpacings || []).forEach((s) => xs.push(Math.round((xs[xs.length - 1] + (Number(s) || 0)) * 1e6) / 1e6));
  (g.ySpacings || []).forEach((s) => ys.push(Math.round((ys[ys.length - 1] + (Number(s) || 0)) * 1e6) / 1e6));
  const ca = { xs, ys };
  const s1 = String(label1).trim();
  const s2 = String(label2).trim();
  let ix = g.xLabels.indexOf(s1);
  let iy = g.yLabels.indexOf(s2);
  if (ix < 0 || iy < 0) {
    // 自动兼容 ("A", "1") 与 ("1", "A") 两种顺序
    const ix2 = g.xLabels.indexOf(s2);
    const iy2 = g.yLabels.indexOf(s1);
    if (ix2 >= 0 && iy2 >= 0) { ix = ix2; iy = iy2; }
  }
  if (ix < 0 || iy < 0) {
    throw new Error(`未在轴网 ${g.id} 找到轴号交点 (${label1}, ${label2})；X轴=${g.xLabels.join(",")} Y轴=${g.yLabels.join(",")}`);
  }
  const lx = ca.xs[ix];
  const ly = ca.ys[iy];
  const rad = ((Number(g.angleDeg) || 0) * Math.PI) / 180;
  const ox = Number(g.origin && g.origin.x) || 0;
  const oy = Number(g.origin && g.origin.y) || 0;
  return {
    x: Math.round((ox + lx * Math.cos(rad) - ly * Math.sin(rad)) * 1e6) / 1e6,
    y: Math.round((oy + lx * Math.sin(rad) + ly * Math.cos(rad)) * 1e6) / 1e6
  };
}

function nodeAtAxis(proj, sf, label1, label2, opts) {
  const pt = axisPoint(proj, label1, label2, opts && opts.gridId);
  return FrameYJK.findOrAddStdNode(sf, pt.x, pt.y, opts || {});
}

function addColAtAxis(proj, sf, label1, label2, opts) {
  opts = opts || {};
  const nd = nodeAtAxis(proj, sf, label1, label2, opts);
  const colOpts = Object.assign({}, opts, {
    sec: parseSection(opts.sec, { type: "rect", b: 0.5, h: 0.5 }),
    mat: parseMaterial(opts.mat, MATERIALS.C30)
  });
  return FrameYJK.addStdColumn(sf, nd.id, colOpts);
}

function addBeamByAxis(proj, sf, a1, b1, a2, b2, opts) {
  opts = opts || {};
  const n1 = nodeAtAxis(proj, sf, a1, b1, opts);
  const n2 = nodeAtAxis(proj, sf, a2, b2, opts);
  const bmOpts = Object.assign({ proj: proj }, opts, {
    sec: parseSection(opts.sec, { type: "rect", b: 0.3, h: 0.6 }),
    mat: parseMaterial(opts.mat, MATERIALS.C30)
  });
  return FrameYJK.addStdBeamAutoSplit(sf, n1.id, n2.id, bmOpts);
}

function addWallByAxis(proj, sf, a1, b1, a2, b2, opts) {
  opts = opts || {};
  const n1 = nodeAtAxis(proj, sf, a1, b1, opts);
  const n2 = nodeAtAxis(proj, sf, a2, b2, opts);
  const wlOpts = Object.assign({ proj: proj }, opts, {
    t: opts.t != null ? toMeter(opts.t) : 0.25,
    mat: parseMaterial(opts.mat, MATERIALS.C35)
  });
  return FrameYJK.addStdWallAutoSplit(sf, n1.id, n2.id, wlOpts);
}

/* ==================== 规范化默认状态与快照读写 ==================== */

function defaultD(overrides) {
  const cfg = FrameOverallReport ? FrameOverallReport.defaultConfig() : {};
  return Object.assign({
    bays: 1, stories: 2, W: 6, h: 4, NSUB: 1, AMESH: 2, HMAX: 1.0,
    mag: 1, dscale: 1, loadScale: 1, displayScale: 1, view: "disp",
    nodeTolMm: 2, dim: "3d", modelMode: "free",
    baysX: 1, baysY: 1, WX: 6, WY: 6,
    winAssign: ["plan", "secX", "secY", "persp"], planeZ: 0, secY0: 0, secX0: 0,
    showAxial: false, showMoment: true, showShear: false, showLoadVals: false,
    showForceVals: false, showDispVals: false, showExtreme: false,
    showIds: false, showLoads: true, showMat: false, showSec: false,
    showAreaMesh: true, showAreaCloud: true, cloudVar: "vm", showAreaShrink: false,
    dispVar: "mag", showShellBeam: false, showShellCol: false,
    showShellBeamF: false, showShellColF: false, showExtrude: false,
    cutSnap: true, cutVar: "sx", showCutPanel: true, cutPos: 0.5, showCuts: true,
    light: true, lenUnit: "m", forceUnit: "kN", cloudLo: null, cloudHi: null,
    dispLo: null, dispHi: null, station: 0.5, cam3: {}, prot3: null,
    hideLeft: false, hideSide: false,
    designSteel: "GB50017-2017", designConc: "GB50010-2010", designMode: "rebar",
    loadCode: "GB55001", autoSelfWeight: true, livePatterning: false,
    enableSeismicAdj: true, beamNegFactor: 0.85,
    beamStiffAmp: 1.0, beamTorsionFactor: 1.0, couplingBeamFactor: 0.6,
    rigidEndZone: false, pDelta: false, constructionSim: false, soilM: 0,
    viewCase: "ALL_SUM", autoComputeMode: "smart",
    designEnv: "1", designSeismic: "none", calcDetailMode: "detail",
    overallReportMode: "detail",
    overallCfg: cfg,
    autoLoads: { wind: false, spectrum: true },
    autoWindMeta: null,
    acknowledgedNotices: {},
    dispCurveSegs: 0
  }, overrides || {});
}

function toSnapshot(state) {
  const D = state.D || defaultD();
  const store = state.loadCaseStore || FrameLoadCases.createEmptyStore();
  const activeCase = state.activeEditCase || "D";
  const bucket = store[activeCase] || FrameLoadCases.emptyBucket();
  return {
    app: "FrameLab",
    ver: 2,
    D: clone(D),
    model: clone(state.model),
    memStiff: clone(state.memStiff || {}),
    memReleases: clone(state.memReleases || {}),
    memEcc: clone(state.memEcc || {}),
    memMat: clone(state.memMat || {}),
    memSec: clone(state.memSec || {}),
    memLoads: clone(bucket.memLoads || {}),
    nodeLoads: clone(bucket.nodeLoads || {}),
    areaMat: clone(state.areaMat || {}),
    areaSec: clone(state.areaSec || {}),
    areaLoads: clone(bucket.areaLoads || {}),
    loadCaseStore: clone(store),
    activeEditCase: activeCase,
    loadCombos: clone(state.loadCombos || []),
    combosCustom: !!state.combosCustom,
    memDesignKind: clone(state.memDesignKind || {}),
    memDesignOverrides: clone(state.memDesignOverrides || {}),
    memDiv: clone(state.memDiv || {}),
    areaDiv: clone(state.areaDiv || {}),
    memRebar: clone(state.memRebar || {}),
    areaRebar: clone(state.areaRebar || {}),
    yjkProject: state.yjkProject ? clone(state.yjkProject) : null,
    foundation: state.foundation && FrameRaft ? FrameRaft.serializeFoundation(state.foundation) : (state.foundation ? clone(state.foundation) : null)
  };
}

function saveSnapshot(stateOrSnap, filePath) {
  const snap = (stateOrSnap && stateOrSnap.app === "FrameLab") ? stateOrSnap : toSnapshot(stateOrSnap);
  const abs = path.resolve(filePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(snap, null, 2), "utf8");
  return abs;
}

function loadSnapshotFile(filePath) {
  const raw = fs.readFileSync(path.resolve(filePath), "utf8");
  return JSON.parse(raw);
}

/* ==================== 一键无头全流程管线 ==================== */

function collectSolverCtx(st) {
  const D = st.D;
  const bucketD = (st.loadCaseStore && st.loadCaseStore.D) || FrameLoadCases.emptyBucket();
  return {
    model: st.model,
    NSUB: D.NSUB != null ? D.NSUB : 1,
    AMESH: D.AMESH != null ? D.AMESH : 2,
    HMAX: D.HMAX != null ? D.HMAX : 1.0,
    memStiff: st.memStiff || {},
    memReleases: st.memReleases || {},
    memEcc: st.memEcc || {},
    stiffMods: {
      beamStiffAmp: D.beamStiffAmp != null ? D.beamStiffAmp : 1.0,
      beamTorsionFactor: D.beamTorsionFactor != null ? D.beamTorsionFactor : 1.0,
      couplingBeamFactor: D.couplingBeamFactor != null ? D.couplingBeamFactor : 0.6,
      rigidEndZone: !!D.rigidEndZone,
      rigidZoneFactor: 0.5
    },
    pDelta: !!D.pDelta,
    soilM: Number(D.soilM) || 0,
    memMat: st.memMat || {},
    memSec: st.memSec || {},
    memLoads: bucketD.memLoads || {},
    nodeLoads: bucketD.nodeLoads || {},
    areaMat: st.areaMat || {},
    areaSec: st.areaSec || {},
    areaLoads: bucketD.areaLoads || {},
    memDiv: st.memDiv || {},
    areaDiv: st.areaDiv || {},
    MATERIALS: MATERIALS,
    DEF_STIFF: DEF_STIFF
  };
}

function normalizeInputState(input, opts) {
  opts = opts || {};
  let yjkProject = null;
  let compileMap = null;
  let compileStats = null;
  let model = null;
  let memMat = {}, memSec = {}, memReleases = {}, memEcc = {}, memStiff = {};
  let areaMat = {}, areaSec = {}, memDiv = {}, areaDiv = {}, memRebar = {}, areaRebar = {};
  let memDesignKind = {}, memDesignOverrides = {};
  let loadCaseStore = FrameLoadCases.createEmptyStore();
  let loadCombos = [];
  let combosCustom = false;
  let dInit = {};

  // 情况 1：直接传入 YJK project 对象（含 stdFloors 与 storyAssembly）
  if (input && Array.isArray(input.stdFloors) && Array.isArray(input.storyAssembly)) {
    yjkProject = FrameYJK.normalizeProject(input);
  } else if (input && input.yjkProject) {
    yjkProject = FrameYJK.normalizeProject(input.yjkProject);
  }

  if (yjkProject) {
    const comp = FrameYJK.compile(yjkProject, {});
    model = comp.model;
    memMat = comp.memMat || {};
    memSec = comp.memSec || {};
    memReleases = comp.memReleases || {};
    memEcc = comp.memEcc || {};
    areaMat = comp.areaMat || {};
    areaSec = comp.areaSec || {};
    loadCaseStore = FrameLoadCases.normalizeStore(comp.loadCaseStore);
    compileMap = comp.compileMap || null;
    compileStats = comp.stats || null;
    dInit = Object.assign({ dim: "3d", modelMode: "yjk", autoSelfWeight: true }, (input && input.D) || {});
  } else if (input && input.model) {
    model = clone(input.model);
    memMat = clone(input.memMat || {});
    memSec = clone(input.memSec || {});
    memReleases = clone(input.memReleases || {});
    memEcc = clone(input.memEcc || {});
    memStiff = clone(input.memStiff || {});
    areaMat = clone(input.areaMat || {});
    areaSec = clone(input.areaSec || {});
    memDiv = clone(input.memDiv || {});
    areaDiv = clone(input.areaDiv || {});
    memRebar = clone(input.memRebar || {});
    areaRebar = clone(input.areaRebar || {});
    memDesignKind = clone(input.memDesignKind || {});
    memDesignOverrides = clone(input.memDesignOverrides || {});
    loadCaseStore = input.loadCaseStore
      ? FrameLoadCases.normalizeStore(input.loadCaseStore)
      : FrameLoadCases.createEmptyStore();
    if (!input.loadCaseStore && (input.memLoads || input.nodeLoads || input.areaLoads)) {
      loadCaseStore.D = {
        memLoads: clone(input.memLoads || {}),
        nodeLoads: clone(input.nodeLoads || {}),
        areaLoads: clone(input.areaLoads || {})
      };
    }
    loadCombos = clone(input.loadCombos || []);
    combosCustom = !!input.combosCustom;
    const inferred3D = (model.nodes || []).some((n) => Math.abs(Number(n.y) || 0) > 1e-6);
    dInit = Object.assign({ dim: inferred3D ? "3d" : "2d", modelMode: "free" }, input.D || {});
  } else {
    throw new Error("runPipeline 需要传入 yjkProject、含 model 的状态对象或 .framelab.json 快照");
  }

  // 合并用户传入的 overallCfg / D 覆写
  const D = defaultD(Object.assign({}, dInit, opts.D || {}));
  const baseCfg = FrameOverallReport ? FrameOverallReport.defaultConfig() : {};
  D.overallCfg = Object.assign({}, baseCfg, D.overallCfg || {}, (input && input.overallCfg) || {}, opts.overallCfg || {});
  if (opts.overallCfg && opts.overallCfg.frameSeismicGrade) {
    D.designSeismic = opts.overallCfg.frameSeismicGrade;
  } else if (D.designSeismic && D.designSeismic !== "none" && (!D.overallCfg.frameSeismicGrade || D.overallCfg.frameSeismicGrade === "none")) {
    D.overallCfg.frameSeismicGrade = D.designSeismic;
  } else if (D.overallCfg.frameSeismicGrade) {
    D.designSeismic = D.overallCfg.frameSeismicGrade;
  }
  if (opts.autoSelfWeight != null) D.autoSelfWeight = !!opts.autoSelfWeight;
  if (opts.dim) D.dim = opts.dim;
  if (opts.NSUB != null) D.NSUB = opts.NSUB;
  if (opts.HMAX != null) D.HMAX = opts.HMAX;

  // 确保默认钢筋等级（混凝土构件默认 HRB400）
  (model.members || []).forEach((m) => {
    if (!memRebar[m.id]) memRebar[m.id] = { grade: "HRB400", fyk: 400, fd: 360 };
  });
  (model.areas || []).forEach((a) => {
    if (!areaRebar[a.id]) areaRebar[a.id] = { grade: "HRB400", fyk: 400, fd: 360 };
  });

  // 补充几何长度 m.L
  const nmap = {};
  (model.nodes || []).forEach((n) => { nmap[n.id] = n; });
  (model.members || []).forEach((m) => {
    const a = nmap[m.a], b = nmap[m.b];
    if (a && b) {
      const az = isFinite(Number(a.z)) ? Number(a.z) : Number(a.y || 0);
      const bz = isFinite(Number(b.z)) ? Number(b.z) : Number(b.y || 0);
      const ay = isFinite(Number(a.z)) ? Number(a.y || 0) : 0;
      const by = isFinite(Number(b.z)) ? Number(b.y || 0) : 0;
      m.L = Math.hypot(b.x - a.x, by - ay, bz - az);
    }
  });

  return {
    D, model, yjkProject, compileMap, compileStats,
    memMat, memSec, memReleases, memEcc, memStiff,
    areaMat, areaSec, memDiv, areaDiv, memRebar, areaRebar,
    memDesignKind, memDesignOverrides,
    loadCaseStore, activeEditCase: "D", loadCombos, combosCustom
  };
}

function buildCompactSummary(pack) {
  const chk = pack.postCheck || pack.preCheck;
  const rs = pack.spectrum;
  const ov = pack.overall;
  const ds = pack.design;

  const overLimitMembers = [];
  if (ds && ds.members) {
    Object.keys(ds.members).forEach((mid) => {
      const r = ds.members[mid];
      if (!r) return;
      if (r.ok === false || (r.maxEta != null && r.maxEta > 1.0) || (r.failReasons && r.failReasons.length)) {
        overLimitMembers.push({
          id: Number(mid),
          role: r.kind || r.role || "",
          maxEta: r.maxEta != null ? Math.round(r.maxEta * 1000) / 1000 : null,
          reasons: r.failReasons || []
        });
      }
    });
  }

  return {
    ok: !!(pack.ok && (!chk || chk.ok)),
    scale: pack.digest ? pack.digest.scale : null,
    check: chk ? {
      ok: chk.ok,
      isPortal: !!chk.isPortal,
      checkSystem: chk.checkSystem || "multistory",
      score: chk.score, counts: chk.counts,
      autoFixed: pack.autoFixed || [],
      equilibriumErrPct: chk.loadStats && chk.loadStats.balance ? chk.loadStats.balance.errPct : null,
      issues: (chk.issues || []).map((it) => ({
        code: it.code, category: it.category, severity: it.severity, title: it.title
      }))
    } : null,
    spectrum: rs && rs.ok ? {
      method: rs.method,
      T1: rs.summary && rs.summary.T1,
      T2: rs.summary && rs.summary.T2,
      T3: rs.summary && rs.summary.T3,
      effMassX: rs.summary && rs.summary.effMassX,
      effMassY: rs.summary && rs.summary.effMassY,
      baseShearEx: rs.summary && rs.summary.baseShearEx,
      baseShearEy: rs.summary && rs.summary.baseShearEy,
      baseShearWeightEx: rs.summary && rs.summary.baseShearWeightEx,
      baseShearWeightEy: rs.summary && rs.summary.baseShearWeightEy
    } : null,
    overall: ov ? {
      passCount: ov.passCount,
      warnCount: ov.warnCount,
      failCount: ov.failCount,
      checks: (ov.checks || []).map((c) => ({
        code: c.code || c.id, name: c.name || c.title,
        value: c.valueText || c.value, limit: c.limitText || c.limit,
        status: c.status || (c.ok ? "pass" : "fail")
      }))
    } : null,
    design: ds ? {
      memberCount: Object.keys(ds.members || {}).length,
      overLimitCount: overLimitMembers.length,
      overLimitMembers: overLimitMembers.slice(0, 20)
    } : null,
    takeoff: pack.takeoff ? {
      rebarTotalKg: pack.takeoff.totals.rebarTotalKg,
      rebarTotalTon: pack.takeoff.totals.rebarTotalTon,
      rebarKgPerM2: pack.takeoff.totals.rebarKgPerM2,
      concNetVolM3: pack.takeoff.totals.concNetVolM3,
      couplersTotal: pack.takeoff.totals.couplersTotal,
      weldsTotal: pack.takeoff.totals.weldsTotal,
      totalDirectWan: pack.takeoff.budget ? pack.takeoff.budget.totalDirectWan : 0,
      costPerM2Yuan: pack.takeoff.budget ? pack.takeoff.budget.costPerM2Yuan : 0
    } : null
  };
}

/**
 * 一键无头全流程执行：
 *   编译 → 53项自动体检(+可选自动修复) → 自动风载 → CQC/SRSS反应谱 → 多工况静力求解 → 规范配筋设计 → 10章总体指标 → 求解后平衡复核
 */
function runPipeline(input, opts) {
  opts = opts || {};
  const st = normalizeInputState(input, opts);
  const cfg = st.D.overallCfg || {};

  // 1. 前置自动体检（可选安全自动修复）
  let preCheck = FrameModelCheck.checkAll({
    model: st.model, memMat: st.memMat, memSec: st.memSec,
    memReleases: st.memReleases, memEcc: st.memEcc, memDesignKind: st.memDesignKind,
    areaMat: st.areaMat, areaSec: st.areaSec,
    loadCaseStore: st.loadCaseStore, loadCombos: st.loadCombos,
    overallCfg: cfg, yjkProject: st.yjkProject, yjkCompileMap: st.compileMap,
    ruleConfig: opts.ruleConfig || null, D: st.D
  });
  const autoFixed = [];
  if (preCheck.counts.error > 0 && opts.autoFix !== false) {
    const zf = FrameModelCheck.fixZeroLengthMembers(st.model, st);
    if (zf > 0) autoFixed.push(`清理零长杆 ${zf} 根`);
    const df = FrameModelCheck.fixDuplicateMembers(st.model, st);
    if (df > 0) autoFixed.push(`去重杆件 ${df} 根`);
    const sf = FrameModelCheck.fixSplitTIntersections(st.model, st, (st.D.nodeTolMm || 2) / 1000);
    if (sf > 0) autoFixed.push(`打断T形交点 ${sf} 处`);
    const of = FrameModelCheck.fixOrphanNodes(st.model, st);
    if (of > 0) autoFixed.push(`清理孤立节点 ${of} 个`);
    if (autoFixed.length) {
      preCheck = FrameModelCheck.checkAll({
        model: st.model, memMat: st.memMat, memSec: st.memSec,
        memReleases: st.memReleases, memEcc: st.memEcc, memDesignKind: st.memDesignKind,
        areaMat: st.areaMat, areaSec: st.areaSec,
        loadCaseStore: st.loadCaseStore, loadCombos: st.loadCombos,
        overallCfg: cfg, yjkProject: st.yjkProject, yjkCompileMap: st.compileMap,
        ruleConfig: opts.ruleConfig || null, D: st.D
      });
    }
  }
  if (preCheck.counts.error > 0 && !opts.ignoreCheckErrors) {
    const digestFail = FrameModelCheck.buildModelDigestForLLM({ model: st.model, overallCfg: cfg, D: st.D }, preCheck);
    const outFail = {
      ok: false, blockedByCheck: true, state: st, preCheck, postCheck: null, autoFixed,
      digest: digestFail, ana: null, caseAnas: {}, combos: [], spectrum: null, design: null, overall: null
    };
    outFail.summary = buildCompactSummary(outFail);
    outFail.snapshot = toSnapshot(st);
    outFail.saveSnapshot = (fp) => saveSnapshot(outFail.snapshot, fp);
    return outFail;
  }

  // 2. 自动风荷载（默认按 overallCfg 补齐，若已有手动风载可通过 opts.autoWind = false 跳过）
  if (opts.autoWind !== false && FrameLoadCases.generateWindLoads) {
    const w0 = Math.max(0.05, Number(cfg.windW0 != null ? cfg.windW0 : 0.40));
    const roughness = String(cfg.windRoughness || "B").toUpperCase();
    const muS = Number(cfg.windShapeCoef) > 0 ? Number(cfg.windShapeCoef) : 1.30;
    const wRes = FrameLoadCases.generateWindLoads(st.model, { w0, roughness, muS, betaZ: 1.0, dir: "both" });
    st.loadCaseStore.Wx = wRes.Wx;
    st.loadCaseStore.Wy = FrameLoadCases.hasCaseLoads(wRes.Wy) ? wRes.Wy : FrameLoadCases.emptyBucket();
    st.D.autoWindMeta = {
      source: "auto", w0, roughness, muS, betaZ: 1.0,
      wxCount: FrameLoadCases.countCaseItems(st.loadCaseStore.Wx),
      wyCount: FrameLoadCases.countCaseItems(st.loadCaseStore.Wy),
      at: Date.now()
    };
  }

  // 3. 振型分解反应谱（默认按 overallCfg 运行）
  let spectrum = null;
  const solverCtx = collectSolverCtx(st);
  if (opts.runSpectrum !== false && FrameResponseSpectrum && FrameResponseSpectrum.run) {
    spectrum = FrameResponseSpectrum.run({
      solver: FrameSolver,
      solverCtx: solverCtx,
      model: st.model, memMat: st.memMat, memSec: st.memSec, memStiff: st.memStiff,
      areaMat: st.areaMat, areaSec: st.areaSec, memDiv: st.memDiv, areaDiv: st.areaDiv,
      loadCaseStore: st.loadCaseStore,
      overallCfg: cfg,
      method: cfg.spectrumMethod || "CQC",
      seismicLevel: cfg.seismicLevel || "frequent",
      numModes: cfg.eigenCount || 15,
      NSUB: st.D.NSUB, AMESH: st.D.AMESH, HMAX: st.D.HMAX
    });
  }

  // 4. 多工况静力求解 + 注入反应谱工况 + 自动生成规范组合
  const solved = FrameLoadCases.solveAllCases(FrameSolver.solve, solverCtx, st.loadCaseStore, {
    autoSelfWeight: !!st.D.autoSelfWeight,
    livePatterning: !!st.D.livePatterning,
    constructionSim: !!st.D.constructionSim
  });
  const caseAnas = solved.caseAnas || {};
  const is3D = (st.D.dim || "3d") === "3d";
  if (spectrum && spectrum.ok && spectrum.directions) {
    if (spectrum.directions.Ex && spectrum.directions.Ex.ana && !FrameLoadCases.hasCaseLoads(st.loadCaseStore.Ex)) {
      caseAnas.Ex = spectrum.directions.Ex.ana;
    }
    if (is3D) {
      if (spectrum.directions.Ey && spectrum.directions.Ey.ana && !FrameLoadCases.hasCaseLoads(st.loadCaseStore.Ey)) {
        caseAnas.Ey = spectrum.directions.Ey.ana;
      }
      ["Ex+", "Ex-", "Ey+", "Ey-"].forEach((dk) => {
        if (spectrum.directions[dk] && spectrum.directions[dk].ana) {
          caseAnas[dk] = spectrum.directions[dk].ana;
        }
      });
    }
  }
  const activeIds = Object.keys(caseAnas).filter((k) => caseAnas[k] && caseAnas[k].ok);
  const combos = (st.loadCombos && st.loadCombos.length && st.combosCustom)
    ? st.loadCombos
    : FrameLoadCases.generateCombos(activeIds.length ? activeIds : ["D"], st.D.loadCode || "GB55001");
  st.loadCombos = combos;
  const ana = solved.sumAna || caseAnas.D || Object.values(caseAnas)[0] || null;

  // 5. 规范配筋设计
  let design = null;
  if (opts.runDesign !== false && ana && ana.ok && FrameDesign && FrameDesign.runDesign) {
    design = FrameDesign.runDesign({
      model: st.model, memMat: st.memMat, memSec: st.memSec, memRebar: st.memRebar,
      areaMat: st.areaMat, areaSec: st.areaSec, areaRebar: st.areaRebar,
      memDesignKind: st.memDesignKind, memDesignOverrides: st.memDesignOverrides,
      loadCaseStore: st.loadCaseStore, caseAnas, combos, ana,
      codeConc: st.D.designConc, codeSteel: st.D.designSteel,
      envId: st.D.designEnv || "1", seismicId: st.D.designSeismic || (cfg && cfg.frameSeismicGrade) || "none",
      overallCfg: cfg,
      wallSeismicGrade: (cfg && cfg.wallSeismicGrade) || st.D.designSeismic || "none",
      wallHorizSpacing: (cfg && cfg.wallHorizSpacing != null) ? Number(cfg.wallHorizSpacing) : undefined,
      wallVertSpacing: (cfg && cfg.wallVertSpacing != null) ? Number(cfg.wallVertSpacing) : undefined,
      wallVertRho: (cfg && cfg.wallVertRho != null) ? Number(cfg.wallVertRho) : undefined,
      edgeCombineMode: (cfg && cfg.edgeCombineMode) || "sum",
      wallDesignMode: (cfg && cfg.wallDesignMode) || "pier",
      compositeWallSets: (opts.compositeWallSets != null) ? opts.compositeWallSets : (cfg && cfg.compositeWallSets),
      v02qAdj: !!(cfg && cfg.v02qAdj),
      liveColReduce: !(cfg && cfg.liveColReduce === false),
      beamMaxRho: (cfg && cfg.beamMaxRho != null) ? Number(cfg.beamMaxRho) : undefined,
      beamCover: (cfg && cfg.beamCover != null) ? Number(cfg.beamCover) : undefined,
      colCover: (cfg && cfg.colCover != null) ? Number(cfg.colCover) : undefined,
      minBarDia: (cfg && cfg.minBarDia != null) ? Number(cfg.minBarDia) : undefined,
      maxBarDia: (cfg && cfg.maxBarDia != null) ? Number(cfg.maxBarDia) : undefined,
      slsControlRebar: !(cfg && cfg.slsControlRebar === false),
      crackLim: (cfg && cfg.crackLim != null) ? Number(cfg.crackLim) : undefined,
      pingfaBotContMode: (cfg && cfg.pingfaBotContMode) || "both",
      pingfaAllowMixedDia: !(cfg && cfg.pingfaAllowMixedDia === false),
      pingfaMaxDiaStep: (cfg && cfg.pingfaMaxDiaStep != null) ? Number(cfg.pingfaMaxDiaStep) : 2,
      pingfaMergeSupport: !(cfg && cfg.pingfaMergeSupport === false),
      pingfaErectDia: (cfg && cfg.pingfaErectDia != null) ? Number(cfg.pingfaErectDia) : 12,
      pingfaWaistAuto: !(cfg && cfg.pingfaWaistAuto === false),
      pingfaColDiaLimit: !(cfg && cfg.pingfaColDiaLimit === false),
      pingfaBotCutoff: !!(cfg && cfg.pingfaBotCutoff),
      pingfaMergeEnable: !(cfg && cfg.pingfaMergeEnable === false),
      pingfaMergeFactor: (cfg && cfg.pingfaMergeFactor != null) ? Number(cfg.pingfaMergeFactor) : 0.15,
      pingfaMergeSpanTol: (cfg && cfg.pingfaMergeSpanTol != null) ? Number(cfg.pingfaMergeSpanTol) : 0.20,
      pingfaMergeCompactDup: !(cfg && cfg.pingfaMergeCompactDup === false),
      enableSeismicAdj: st.D.enableSeismicAdj !== false,
      beamNegFactor: st.D.beamNegFactor != null ? st.D.beamNegFactor : 0.85,
      inPlaneMethod: opts.inPlaneMethod || (cfg && cfg.inPlaneMethod) || "gb51022_a08",
      outPlaneMethod: opts.outPlaneMethod || (cfg && cfg.outPlaneMethod) || "brace_spacing",
      memReleases: st.memReleases || {},
      NSUB: (st.D && st.D.NSUB) || 1
    });
  }

  // 5.5 22G101 精细化钢筋算量与主体直接工程费预算
  let takeoff = null;
  if (opts.runTakeoff !== false && design && FrameRebarTakeoff && FrameRebarTakeoff.computeBuildingTakeoff) {
    takeoff = FrameRebarTakeoff.computeBuildingTakeoff({
      model: st.model, memMat: st.memMat, memSec: st.memSec,
      areaMat: st.areaMat, areaSec: st.areaSec,
      yjkProject: st.yjkProject || null,
      compileMap: st.compileMap || null,
      designRes: design,
      foundation: st.foundation || null,
      seismicId: st.D.designSeismic || (cfg && cfg.frameSeismicGrade) || "g2"
    }, opts.takeoffCfg || st.D.takeoffCfg || null, opts.takeoffPriceCfg || st.D.takeoffPriceCfg || null);
  }

  // 6. 10 章总体指标评估
  let overall = null;
  if (opts.runOverall !== false && design && FrameOverallReport && FrameOverallReport.evaluate) {
    overall = FrameOverallReport.evaluate({
      model: st.model, memMat: st.memMat, memSec: st.memSec,
      areaMat: st.areaMat, areaSec: st.areaSec,
      ana, caseAnas, loadCaseStore: st.loadCaseStore,
      combos, designRes: design, overallCfg: cfg,
      takeoffRes: takeoff, yjkProject: st.yjkProject || null, foundation: st.foundation || null,
      modalSpectrum: spectrum && spectrum.ok ? spectrum.modalSpectrum : null,
      dim: st.D.dim || "3d", autoSelfWeight: !!st.D.autoSelfWeight
    });
  }

  // 7. 求解后体检（纳入最新静力平衡误差与位移预警）
  const postCheck = FrameModelCheck.checkAll({
    model: st.model, memMat: st.memMat, memSec: st.memSec,
    memReleases: st.memReleases, memEcc: st.memEcc, memDesignKind: st.memDesignKind,
    areaMat: st.areaMat, areaSec: st.areaSec,
    loadCaseStore: st.loadCaseStore, loadCombos: combos,
    overallCfg: cfg, ana, rsRes: spectrum,
    yjkProject: st.yjkProject, yjkCompileMap: st.compileMap,
    ruleConfig: opts.ruleConfig || null, D: st.D
  });
  const digest = FrameModelCheck.buildModelDigestForLLM({ model: st.model, overallCfg: cfg, D: st.D }, postCheck);
  const snapshot = toSnapshot(st);

  const pack = {
    ok: !!(ana && ana.ok),
    blockedByCheck: false,
    state: st,
    snapshot,
    preCheck,
    postCheck,
    autoFixed,
    digest,
    ana,
    caseAnas,
    combos,
    spectrum,
    design,
    takeoff,
    overall,
    saveSnapshot(filePath) { return saveSnapshot(snapshot, filePath); },
    saveProject(dirPath, projectName) {
      if (!FrameProjectIO) throw new Error("project_io.js 未加载");
      const bundle = FrameProjectIO.buildProjectBundle(projectName || "framelab-project", snapshot, {
        ana, caseAnas, anaSource: "builtin", anaXaraMeta: null,
        rsRes: spectrum, rsRunMeta: null, rsOwnedModal: !!(spectrum && spectrum.ok),
        extModalSpectrum: spectrum && spectrum.modalSpectrum ? spectrum.modalSpectrum : null,
        designRes: design, overallRes: overall,
        dirtyFlags: { static: !ana, spectrum: !(spectrum && spectrum.ok), design: !design }
      });
      return FrameProjectIO.saveBundleToNodeFs(dirPath, bundle);
    },
    exportCheckReportHTML(title) {
      return FrameModelCheck.buildCheckReportHTML(postCheck, { title: title || "FrameLab 数检报告" });
    },
    exportOverallReportHTML() {
      if (!overall || !FrameOverallReport) return null;
      const fn = FrameOverallReport.renderReportHtml || FrameOverallReport.renderHtml;
      return fn ? fn(overall, { mode: "detail", isLight: true }) : null;
    },
    exportEdgeScheduleHTML(filePath, esOpts) {
      if (!design || !FrameWallDesign || !FrameWallDesign.renderEdgeScheduleHTML) return null;
      const html = FrameWallDesign.renderEdgeScheduleHTML(design.edgeMembers || [], Object.assign({ standalone: true }, esOpts || {}));
      if (filePath) {
        const abs = path.resolve(filePath);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, html, "utf8");
        return abs;
      }
      return html;
    },
    exportColumnScheduleHTML(filePath, csOpts) {
      if (!design || !FrameDesign || !FrameDesign.renderColumnScheduleHTML) return null;
      const src = design.columnSchedule || design.members || {};
      const html = FrameDesign.renderColumnScheduleHTML(src, Object.assign({ standalone: true, model }, csOpts || {}));
      if (filePath) {
        const abs = path.resolve(filePath);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, html, "utf8");
        return abs;
      }
      return html;
    },
    exportTakeoffExcel(filePath) {
      if (!takeoff || !FrameRebarTakeoff) return null;
      const xml = FrameRebarTakeoff.exportExcelXML(takeoff);
      if (filePath) {
        const abs = path.resolve(filePath);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, xml, "utf8");
        return abs;
      }
      return xml;
    },
    designPortalJoints(pdOpts) {
      const eng = globalThis.FramePortalJoint;
      if (!eng || typeof eng.designPortalFrame !== "function") throw new Error("portal_joint_engine.js 未加载");
      return eng.designPortalFrame({
        model: st.model, memSec: st.memSec, memMat: st.memMat, memReleases: st.memReleases,
        ana, caseAnas, combos, designRes: design, portalMeta: st.model && st.model.portalMeta
      }, pdOpts || {});
    },
    renderPortalDetailSVG(pdOpts) {
      const scMod = globalThis.FramePortalDetailScene;
      if (!scMod) throw new Error("portal_detail_scene.js 未加载");
      const resPD = pack.designPortalJoints(pdOpts);
      const scene = scMod.buildDetailSheetScene(resPD, resPD.config);
      return scMod.renderSheetSVG(scene, Object.assign({ theme: resPD.config.theme }, pdOpts || {}));
    },
    exportPortalDetailDXF(filePath, pdOpts) {
      const scMod = globalThis.FramePortalDetailScene;
      const dxfMod = globalThis.FrameDXF;
      if (!scMod || !dxfMod || !dxfMod.exportPortalDetailDXF) throw new Error("portal_detail_scene.js 或 dxf_io.js 未加载");
      const resPD = pack.designPortalJoints(pdOpts);
      const scene = scMod.buildDetailSheetScene(resPD, resPD.config);
      const dxf = dxfMod.exportPortalDetailDXF(scene, pdOpts || {});
      if (filePath) {
        const abs = path.resolve(filePath);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, dxf, "utf8");
        return abs;
      }
      return dxf;
    },
    exportTakeoffReportHTML(filePath, title) {
      if (!takeoff || !FrameRebarTakeoff) return null;
      const html = FrameRebarTakeoff.exportStandaloneReportHTML(takeoff, { title: title || "FrameLab 钢筋精细化算量与主体预算手册" });
      if (filePath) {
        const abs = path.resolve(filePath);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, html, "utf8");
        return abs;
      }
      return html;
    },
    renderRebarSVG(storyIdOrIndex, mode, extraOpts) {
      if (!FrameRebarPlan) return null;
      const stories = FrameRebarPlan.listModelStories(st.model);
      if (!stories.length) return null;
      let chosen = stories[0];
      if (typeof storyIdOrIndex === "number") chosen = stories[storyIdOrIndex] || stories[0];
      else if (typeof storyIdOrIndex === "string") chosen = stories.find((s) => s.storyId === storyIdOrIndex || s.name === storyIdOrIndex) || stories[0];
      const scene = st.yjkProject
        ? FrameRebarPlan.buildFloorRebarSceneFromYJK(st.yjkProject, st.compileMap, st.model, design, { kind: "story", storyId: chosen.storyId }, { memSec: st.memSec, areaSec: st.areaSec })
        : FrameRebarPlan.buildFloorRebarSceneFromFree3D(st.model, design, chosen, { memSec: st.memSec, areaSec: st.areaSec });
      return FrameRebarPlan.exportFloorRebarSVG(scene, Object.assign({ mode: mode || "rebar", light: true }, extraOpts || {}));
    }
  };
  pack.summary = buildCompactSummary(pack);
  return pack;
}

const api = {
  // 核心引擎原样暴露
  FrameYJK,
  FrameLoadCases,
  FrameModelCheck,
  FrameSolver,
  FrameResponseSpectrum,
  FrameBuckling,
  FrameDesign,
  FrameWallDesign,
  FrameOverallReport,
  FrameRebarPlan,
  FrameRebarTakeoff,
  runRebarTakeoff(resOrState, takeoffCfg, priceCfg) {
    if (!FrameRebarTakeoff) return null;
    const st = (resOrState && resOrState.state) ? resOrState.state : (resOrState || {});
    const designRes = (resOrState && resOrState.design) ? resOrState.design : st.designRes;
    return FrameRebarTakeoff.computeBuildingTakeoff({
      model: st.model, memMat: st.memMat, memSec: st.memSec,
      areaMat: st.areaMat, areaSec: st.areaSec,
      yjkProject: st.yjkProject || null, compileMap: st.compileMap || null,
      designRes: designRes, foundation: st.foundation || null
    }, takeoffCfg || (st.D && st.D.takeoffCfg), priceCfg || (st.D && st.D.takeoffPriceCfg));
  },
  FrameCalcBook,
  FrameColumnPMM,
  FrameSteelToolbox,
  FrameSecondOrder,
  FrameEffectiveLength,
  FrameProjectIO,
  RaftMesher,
  FrameRaft,
  MATERIALS,
  DEF_STIFF,
  // 便捷建模与寻址工具
  parseSection,
  parseMaterial,
  axisPoint,
  nodeAtAxis,
  addColAtAxis,
  addBeamByAxis,
  addWallByAxis,
  // 编排与快照读写
  defaultD,
  toSnapshot,
  saveSnapshot,
  loadSnapshotFile,
  loadProject(jsonFilePath) {
    if (!FrameProjectIO) throw new Error("project_io.js 未加载");
    return FrameProjectIO.loadBundleFromNodeFs(jsonFilePath);
  },
  runPipeline,
  /**
   * 切换自动荷载开关（自动风荷载实时生成/清除，保留手动风载；反应谱地震控制 Ex/Ey 并入组合）
   */
  setAutoLoads(state, patch) {
    if (!state || !state.model) throw new Error("setAutoLoads 需要包含 model 的状态对象");
    state.D = Object.assign(defaultD(), state.D || {});
    state.D.overallCfg = FrameOverallReport.defaultConfig(state.D.overallCfg);
    state.D.autoLoads = Object.assign({ wind: false, spectrum: true }, state.D.autoLoads || {});
    state.loadCaseStore = FrameLoadCases.normalizeStore(state.loadCaseStore);
    if (patch && patch.wind !== undefined) {
      state.D.autoLoads.wind = !!patch.wind;
      if (state.D.autoLoads.wind) {
        const cfg = state.D.overallCfg;
        const wRes = FrameLoadCases.generateWindLoads(state.model, {
          w0: cfg.windW0 != null ? cfg.windW0 : 0.40,
          roughness: cfg.windRoughness || "B",
          muS: cfg.windShapeCoef != null ? cfg.windShapeCoef : 1.30,
          betaZ: 1.0,
          dir: "both"
        });
        state.loadCaseStore.Wx = FrameLoadCases.setAutoWindBucket(state.loadCaseStore.Wx, wRes.Wx);
        state.loadCaseStore.Wy = FrameLoadCases.setAutoWindBucket(state.loadCaseStore.Wy, wRes.Wy);
        state.D.autoWindMeta = {
          source: "auto",
          w0: cfg.windW0 != null ? cfg.windW0 : 0.40,
          roughness: cfg.windRoughness || "B",
          muS: cfg.windShapeCoef != null ? cfg.windShapeCoef : 1.30,
          betaZ: 1.0,
          at: Date.now()
        };
      } else {
        state.loadCaseStore.Wx = FrameLoadCases.clearAutoWindBucket(state.loadCaseStore.Wx);
        state.loadCaseStore.Wy = FrameLoadCases.clearAutoWindBucket(state.loadCaseStore.Wy);
        state.D.autoWindMeta = null;
      }
    }
    if (patch && patch.spectrum !== undefined) {
      state.D.autoLoads.spectrum = !!patch.spectrum;
      state.D.overallCfg.spectrumAutoInject = !!state.D.autoLoads.spectrum;
    }
    return Object.assign({}, state.D.autoLoads);
  },
  /**
   * 单独执行振型分解反应谱分析（参数取自 overallCfg）
   */
  runBuckling(state, opts) {
    if (!state || !state.model) throw new Error("runBuckling 需要包含 model 的状态对象");
    if (!FrameBuckling || typeof FrameBuckling.run !== "function") throw new Error("FrameBuckling 未加载");
    const cfg = Object.assign({}, state.bucklingCfg || {}, (opts && opts.bucklingCfg) || {}, opts || {});
    const bk = FrameBuckling.run({
      solver: FrameSolver,
      model: state.model,
      dim: state.dim,
      memMat: state.memMat,
      memSec: state.memSec,
      memStiff: state.memStiff,
      memReleases: state.memReleases,
      memEcc: state.memEcc,
      stiffMods: state.stiffMods,
      memMods: state.memMods,
      soilM: state.soilM,
      areaMat: state.areaMat,
      areaSec: state.areaSec,
      memDiv: state.memDiv,
      areaDiv: state.areaDiv,
      rigidDiaphragm: state.rigidDiaphragm,
      NSUB: state.NSUB,
      AMESH: state.AMESH,
      HMAX: state.HMAX,
      loadCaseStore: state.loadCaseStore,
      combos: state.combos,
      nodeLoads: state.nodeLoads,
      memLoads: state.memLoads,
      areaLoads: state.areaLoads,
      refLoads: opts && opts.refLoads,
      bucklingCfg: cfg
    });
    state.buckleRes = bk;
    return bk;
  },

  runSpectrum(state, opts) {
    opts = opts || {};
    if (!state || !state.model) throw new Error("runSpectrum 需要包含 model 的状态对象");
    const D = Object.assign(defaultD(), state.D || {});
    const cfg = FrameOverallReport.defaultConfig(D.overallCfg);
    const rs = FrameResponseSpectrum.run({
      solver: FrameSolver,
      model: state.model,
      memMat: state.memMat || {},
      memSec: state.memSec || {},
      memStiff: state.memStiff || {},
      areaMat: state.areaMat || {},
      areaSec: state.areaSec || {},
      memDiv: state.memDiv || {},
      areaDiv: state.areaDiv || {},
      loadCaseStore: FrameLoadCases.normalizeStore(state.loadCaseStore),
      overallCfg: cfg,
      method: opts.method || cfg.spectrumMethod || "CQC",
      seismicLevel: opts.seismicLevel || cfg.seismicLevel || "frequent",
      numModes: opts.numModes || cfg.eigenCount || 15,
      NSUB: D.NSUB, AMESH: D.AMESH, HMAX: D.HMAX != null ? D.HMAX : 1.0
    });
    state.rsRes = rs;
    return rs;
  },
  /**
   * 获取综合指标报告（含第 11 章结果合理性判断）
   */
  getOverallReport(resOrState) {
    return (resOrState && resOrState.overall) || null;
  },
  /**
   * 按重构后全过程流程执行：检查 → 自动风载 → 按需反应谱 → 设计 → 指标报表（含合理性判断）
   */
  runFullProcess(input, opts) {
    opts = opts || {};
    const autoLoads = opts.autoLoads || (input && input.D && input.D.autoLoads) || null;
    const mergedOpts = Object.assign({}, opts);
    if (autoLoads) {
      if (mergedOpts.autoWind === undefined) mergedOpts.autoWind = !!autoLoads.wind;
      if (mergedOpts.runSpectrum === undefined) mergedOpts.runSpectrum = !!autoLoads.spectrum;
    }
    return runPipeline(input, mergedOpts);
  }
};

globalThis.FrameHeadless = api;
module.exports = api;
