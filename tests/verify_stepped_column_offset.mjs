import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(".");
const ctx = {
  window: null,
  globalThis: null,
  self: null,
  document: { readyState: "complete", addEventListener() {}, getElementById() { return null; }, querySelector() { return null; }, querySelectorAll() { return []; }, createElement() { return { style: {}, appendChild() {}, setAttribute() {} }; }, head: { appendChild() {} } },
  console,
  fetch: () => Promise.reject(new Error("offline")),
  setTimeout() {}, clearTimeout() {},
  localStorage: { getItem() { return null; }, setItem() {} },
  Math,
  Number,
  String,
  Boolean,
  Array,
  Object,
  JSON,
  Date,
  RegExp,
  Map,
  Set,
  Error,
  isNaN,
  isFinite,
  parseFloat,
  parseInt
};
ctx.window = ctx;
ctx.globalThis = ctx;
ctx.self = ctx;
vm.createContext(ctx);

for (const f of ["crane_library.js", "solver.js", "effective_length.js", "design.js", "model_check.js", "model_ui.js", "xara.js"]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), ctx, { filename: f });
}

const Solver = ctx.FrameSolver;
const Loads = ctx.FrameLoads;
const EffLen = ctx.FrameEffectiveLength;
const ModelCheck = ctx.FrameModelCheck;
const ModelUI = ctx.FrameModelUI;
const Xara = ctx.FrameXara;

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log("  PASS", name, detail ? ` [${detail}]` : "");
  } else {
    fail++;
    console.error("  FAIL", name, detail ? ` [${detail}]` : "");
  }
}

console.log("## 1. 门刚模板 UI 分页重命名、吊车入口位置与默认参数");
{
  const uiSrc = fs.readFileSync(path.join(ROOT, "model_ui.js"), "utf8");
  check("第一分页已重命名为「基本信息」（不再显示「几何多跨」）",
    uiSrc.includes(">基本信息</button>") && !uiSrc.includes(">几何多跨</button>"));
  check("「基本信息」分页包含「是否有吊车」选项",
    uiSrc.includes('tpChkCell("是否有吊车", "hasCrane"'));
  check("「吊车」分页已移除启用吊车复选框",
    !uiSrc.includes('data-tp="hasCrane"\' + (p.hasCrane ? " checked" : "") + \' /> 启用吊车'));

  const p = Object.assign({}, ModelUI.TPL_PARAMS.portal);
  ModelUI.applyPortalCraneDefaults(p);
  check("勾选有吊车后默认边/中柱脚均改为刚接",
    p.outerSupport === "fixed" && p.innerSupport === "fixed",
    `outer=${p.outerSupport}, inner=${p.innerSupport}`);
  check("勾选有吊车后默认柱构造切换为阶形柱且开启边柱外皮平齐",
    p.craneColMode === "stepped" && p.steppedColFlushOuter === true,
    `mode=${p.craneColMode}, flush=${p.steppedColFlushOuter}`);
  check("勾选有吊车后下柱默认600等截面、上柱默认350等截面",
    p.colSecStr.startsWith("H600") && !p.colSecStr.includes("~") &&
    p.upperColSecStr.startsWith("H350") && !p.upperColSecStr.includes("~") &&
    p.midColSecStr.startsWith("H600") && p.upperMidColSecStr.startsWith("H350"),
    `lo=${p.colSecStr}, up=${p.upperColSecStr}`);
}

console.log("## 2. 求解器 2D/3D 刚臂偏心力学解析核验（NSUB=1 与 NSUB=5 一致）");
{
  // 阶形悬臂柱：下柱 (0,0)->(0,5)，上柱节点 (0,5)->(-0.125,8) 且 eA=(-0.125,0,0)
  // 竖向荷载 P=-100kN 作用在柱顶 (-0.125,8)：
  // 上柱轴心受压 M_up=0；牛腿刚臂传递弯矩 M=100*0.125=12.5 kN·m 至下柱全长！
  // 水平荷载 H=+10kN 作用在柱顶 (-0.125,8)：
  // 柱脚弯矩 M_base = 10*8 = 80 kN·m，牛腿处弯矩 M_cor = 10*3 = 30 kN·m
  const secLo = { type: "I", h: 0.60, b: 0.25, tw: 0.010, tf: 0.014 };
  const secUp = { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 };
  const mat = { E: 2.06e8, nu: 0.30, name: "Q355", isConc: false };
  const stiffOf = (m) => {
    const sc = m.id === 1 ? secLo : secUp;
    const p = Solver.secProps(sc);
    const G = mat.E / (2 * (1 + mat.nu));
    return { EA: mat.E * p.A, EI: mat.E * p.Ix, EIz: mat.E * p.Iy, GJ: G * p.J, GA: G * p.Av, GAy: G * p.Av, GAz: G * (p.Avz || p.Av) };
  };

  function runCantilever(dim, nsub, loadVec) {
    const is3d = dim === "3d";
    const bcFix = is3d ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } : { ux: true, uz: true, ry: true };
    const model = {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: bcFix },
        { id: 2, x: 0, y: 0, z: 5, bc: null },
        { id: 3, x: -0.125, y: 0, z: 8, bc: null }
      ],
      members: [
        { id: 1, a: 1, b: 2, type: "col" },
        { id: 2, a: 2, b: 3, type: "col" }
      ],
      areas: []
    };
    const memEcc = { 2: { dxA: -0.125, dyA: 0, dzA: 0, dxB: 0, dyB: 0, dzB: 0 } };
    const nodeLoads = { 3: loadVec };
    const C = {
      model, dim, nsub,
      stiffOf,
      memEcc,
      memSec: { 1: secLo, 2: secUp },
      memMat: { 1: mat, 2: mat },
      nodeLoads, memLoads: {},
      memReleases: {}, memDiv: {}, areaLoads: {}, areaSec: {}, areaMat: {},
      autoSelfWeight: false, shearDef: false
    };
    return Solver.solve(C);
  }

  // Case A: 竖向偏心荷载 P = -100 kN
  const a2_1 = runCantilever("2d", 1, { fx: 0, fy: 0, fz: -100, mx: 0, my: 0, mz: 0 });
  const a2_5 = runCantilever("2d", 5, { fx: 0, fy: 0, fz: -100, mx: 0, my: 0, mz: 0 });
  const a3_1 = runCantilever("3d", 1, { fx: 0, fy: 0, fz: -100, mx: 0, my: 0, mz: 0 });
  const a3_5 = runCantilever("3d", 5, { fx: 0, fy: 0, fz: -100, mx: 0, my: 0, mz: 0 });

  const r2_1 = a2_1.reactions.byNode[1], r2_5 = a2_5.reactions.byNode[1];
  const r3_1 = a3_1.reactions.byNode[1], r3_5 = a3_5.reactions.byNode[1];
  const mBase2_1 = Math.abs(r2_1.rmy || 0);
  const mBase2_5 = Math.abs(r2_5.rmy || 0);
  const mBase3_1 = Math.abs(r3_1.rmy || 0);
  const mBase3_5 = Math.abs(r3_5.rmy || 0);
  check("2D 竖向偏心荷载通过刚臂精确传递柱脚弯矩 |M|=12.50 kN·m (NSUB=1 & NSUB=5)",
    Math.abs(mBase2_1 - 12.5) < 1e-4 && Math.abs(mBase2_5 - 12.5) < 1e-4 && Math.abs(r2_1.rz - 100) < 1e-4,
    `M1=${mBase2_1.toFixed(4)}, M5=${mBase2_5.toFixed(4)}, Rz=${r2_1.rz.toFixed(3)}`);
  check("3D 竖向偏心荷载通过刚臂精确传递柱脚弯矩 |M|=12.50 kN·m (NSUB=1 & NSUB=5)",
    Math.abs(mBase3_1 - 12.5) < 1e-4 && Math.abs(mBase3_5 - 12.5) < 1e-4 && Math.abs(r3_1.rz - 100) < 1e-4,
    `M1=${mBase3_1.toFixed(4)}, M5=${mBase3_5.toFixed(4)}, Rz=${r3_1.rz.toFixed(3)}`);

  // 上柱应无弯矩（纯轴压），物理长度 L=3.000m（而非斜长 hypot(0.125,3)=3.0026m）
  const upEls2 = a2_5.elems.filter((e) => e.key === 2);
  const upLenSum2 = upEls2.reduce((s, e) => s + e.Lsub, 0);
  const upMaxM2 = Math.max(...upEls2.flatMap((e) => e.forces.map((f) => Math.abs(f.M || f.M3 || 0))));
  const upEls3 = a3_5.elems.filter((e) => e.key === 2);
  const upLenSum3 = upEls3.reduce((s, e) => s + e.Lsub, 0);
  const upMaxM3 = Math.max(...upEls3.flatMap((e) => e.forces.map((f) => Math.abs(f.M3 || f.Mz || 0))));
  check("上柱物理长度为精确竖直长 3.000m 且竖向荷载下上柱弯矩为 0",
    Math.abs(upLenSum2 - 3.0) < 1e-6 && Math.abs(upLenSum3 - 3.0) < 1e-6 && upMaxM2 < 1e-4 && upMaxM3 < 1e-4,
    `L2=${upLenSum2.toFixed(6)}, L3=${upLenSum3.toFixed(6)}, Mup2=${upMaxM2.toExponential(2)}, Mup3=${upMaxM3.toExponential(2)}`);

  const ux2_1 = a2_1.u[a2_1.idx[3] * 3];
  const ux2_5 = a2_5.u[a2_5.idx[3] * 3];
  const ux3_1 = a3_1.u[a3_1.idx[3] * 6];
  const ux3_5 = a3_5.u[a3_5.idx[3] * 6];
  check("2D 与 3D 及 NSUB=1/5 柱顶侧移完全一致",
    Math.abs(ux2_1 - ux2_5) < 1e-7 && Math.abs(ux2_1 - ux3_1) < 1e-7 && Math.abs(ux3_1 - ux3_5) < 1e-7,
    `ux2_1=${(ux2_1 * 1000).toFixed(4)}mm, ux3_5=${(ux3_5 * 1000).toFixed(4)}mm`);

  // Case B: 水平荷载 H = +10 kN
  const b2_5 = runCantilever("2d", 5, { fx: 10, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
  const b3_5 = runCantilever("3d", 5, { fx: 10, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
  const bm2 = Math.abs(b2_5.reactions.byNode[1].rmy || 0);
  const bm3 = Math.abs(b3_5.reactions.byNode[1].rmy || 0);
  check("水平力 H=10kN 柱脚弯矩精确为 80.0 kN·m (2D & 3D)",
    Math.abs(bm2 - 80.0) < 1e-4 && Math.abs(bm3 - 80.0) < 1e-4,
    `M2=${bm2.toFixed(4)}, M3=${bm3.toFixed(4)}`);
}

console.log("## 3. 门刚阶形柱边柱外皮平齐（节点外移 + 梁端衔接 + 刚臂偏心 + 静力平衡 + 体检 + A.0.5）");
{
  function buildAndSolvePortal(pOverrides) {
    const p = Object.assign({}, ModelUI.TPL_PARAMS.portal);
    ModelUI.applyPortalCraneDefaults(p);
    Object.assign(p, pOverrides || {});
    const geo = ModelUI.buildTemplateGeometry("portal", p);
    const dim = geo.is3d ? "3d" : "2d";
    const nodes = geo.nodes.map((n, i) => ({ id: i + 1, x: n.x, y: n.y, z: n.z, bc: n.bc || null }));
    const memSec = {}, memMat = {}, memReleases = {}, memEcc = {};
    const mat = { id: "Q355", name: "Q355", E: 2.06e8, nu: 0.30, isConc: false };
    const members = geo.members.map((m, i) => {
      const id = i + 1;
      const role = (m.role === "col" || m.role === "colOuter" || m.role === "colInner" || m.role === "colRocker") ? "col" : "beam";
      if (m.sec) { memSec[id] = Object.assign({}, m.sec); }
      else { memSec[id] = { type: "pipe", d: 0.14, t: 0.005 }; }
      memMat[id] = mat;
      if (m.releaseA || m.releaseB) { memReleases[id] = { startM: !!m.releaseA, endM: !!m.releaseB }; }
      if (m.ecc) { memEcc[id] = Object.assign({}, m.ecc); }
      return { id, a: m.a + 1, b: m.b + 1, type: role, role: m.role, colSeg: m.colSeg };
    });
    const nodeIds = nodes.map((n) => n.id);
    const memberIds = members.map((m) => m.id);
    const buckets = ModelUI.buildPortalFrameLoads(p, geo, nodeIds, memberIds);
    const model = { nodes, members, areas: [] };
    const stiffOf = (m) => {
      const sc = memSec[m.id] || { type: "I", h: 0.4, b: 0.2, tw: 0.008, tf: 0.012 };
      const pr = Solver.secProps(sc);
      const G = mat.E / (2 * (1 + mat.nu));
      return { EA: mat.E * pr.A, EI: mat.E * pr.Ix, EIz: mat.E * pr.Iy, GJ: G * pr.J, GA: G * pr.Av, GAy: G * pr.Av, GAz: G * (pr.Avz || pr.Av) };
    };
    const solveCase = (cid) => {
      const bk = buckets[cid] || { memLoads: {}, nodeLoads: {}, areaLoads: {} };
      const C = {
        model, dim, nsub: 3, stiffOf, memSec, memMat, memReleases, memEcc,
        memLoads: bk.memLoads, nodeLoads: bk.nodeLoads, areaLoads: {},
        memDiv: {}, areaSec: {}, areaMat: {}, autoSelfWeight: false, shearDef: false
      };
      return Solver.solve(C);
    };
    return { p, geo, model, dim, memSec, memMat, memReleases, memEcc, buckets, solveCase };
  }

  // 3.1 单跨双坡 18m 阶形柱外皮平齐（默认外柱皮定位：下柱中心向里偏 300mm，上柱外移 125mm 至 0.175m，外皮严格压 0 / 18m 轴线！）
  const r1 = buildAndSolvePortal({ spans: "18", baysY: 1, eaveH: 7.2, craneRailTopH: 5.0 });
  const cs1 = r1.geo.portalMeta.crane;
  check("单跨双坡自动计算外移量 outerShift = (600-350)/2 = 125mm",
    cs1.flushOuter && Math.abs(cs1.outerShift - 0.125) < 1e-6,
    `outerShift=${(cs1.outerShift * 1000).toFixed(1)}mm`);

  // 对比关闭外皮平齐时的柱边净距
  const csNoFlush = ModelUI.getPortalCraneSummary(Object.assign({}, r1.p, { steppedColFlushOuter: false }));
  check("开启外皮平齐后柱边安全净距精确增加 0.125m",
    Math.abs((cs1.sideClear - csNoFlush.sideClear) - 0.125) < 1e-6,
    `flush=${cs1.sideClear.toFixed(3)}m vs noFlush=${csNoFlush.sideClear.toFixed(3)}m`);

  const outerUpperMems = r1.model.members.filter((m) => m.role === "colOuter" && m.colSeg === "upper");
  check("左右边柱上柱均生成显式 memEcc（左 -0.125m, 右 +0.125m, B端 0）",
    outerUpperMems.length === 2 &&
    Math.abs(r1.memEcc[outerUpperMems[0].id].dxA - (-0.125)) < 1e-6 &&
    Math.abs(r1.memEcc[outerUpperMems[1].id].dxA - 0.125) < 1e-6 &&
    r1.memEcc[outerUpperMems[0].id].dxB === 0 && r1.memEcc[outerUpperMems[1].id].dxB === 0);

  const leftTop = r1.model.nodes.find((n) => n.id === outerUpperMems[0].b);
  const rightTop = r1.model.nodes.find((n) => n.id === outerUpperMems[1].b);
  const raftersAtLeftTop = r1.model.members.filter((m) => m.role === "rafter" && (m.a === leftTop.id || m.b === leftTop.id));
  const raftersAtRightTop = r1.model.members.filter((m) => m.role === "rafter" && (m.a === rightTop.id || m.b === rightTop.id));
  check("默认外柱皮模式下左右上柱顶节点位于 0.175m / 17.825m（外皮严格压 0 / 18m 轴线）且斜梁端节点直接衔接",
    Math.abs(leftTop.x - 0.175) < 1e-6 && Math.abs(rightTop.x - 17.825) < 1e-6 &&
    Math.abs(leftTop.z - 7.2) < 1e-6 && raftersAtLeftTop.length === 1 && raftersAtRightTop.length === 1,
    `L=(${leftTop.x},${leftTop.z}), R=(${rightTop.x},${rightTop.z})`);

  // 全工况求解 + 静力平衡核验
  const cids = ["D", "L", "WxL", "WxR", "CDL", "CDR", "CTL", "CTR"];
  const allOk = cids.every((cid) => {
    const a = r1.solveCase(cid);
    return a && a.ok && a.reactions && a.reactions.byNode && Object.keys(a.reactions.byNode).length >= 2;
  });
  check("单跨外皮平齐门刚全工况 (D/L/WxL/WxR/CDL/CDR/CTL/CTR) 求解成功", allOk);

  // 恒载 D 静力平衡：屋面水平投影宽 = 17.825 - 0.175 = 17.65m, 0.30*6*17.65 = 31.77 kN + 2*吊车梁自重
  const aD = r1.solveCase("D");
  const sumRzD = aD.reactions.rz || 0;
  const sumRxD = aD.reactions.rx || 0;
  const expD = 0.30 * 6 * (rightTop.x - leftTop.x) + 2 * cs1.GcbInt;
  check("恒载 D 竖向与水平反力严格静力平衡",
    Math.abs(sumRzD - expD) < 0.05 && Math.abs(sumRxD) < 0.05,
    `ΣRz=${sumRzD.toFixed(3)} vs exp=${expD.toFixed(3)}, ΣFx=${sumRxD.toFixed(4)}`);

  // 柱脚中心模式 (bot_center) 兼容验证：上柱顶外移至 -0.125m / 18.125m
  const r1Center = buildAndSolvePortal({ spans: "18", baysY: 1, eaveH: 7.2, craneRailTopH: 5.0, colAlignMode: "bot_center" });
  const upCenter = r1Center.model.members.filter((m) => m.role === "colOuter" && m.colSeg === "upper");
  const ltC = r1Center.model.nodes.find((n) => n.id === upCenter[0].b);
  const rtC = r1Center.model.nodes.find((n) => n.id === upCenter[1].b);
  check("柱脚中心模式 (bot_center) 下柱顶节点外移至 -0.125m / 18.125m",
    Math.abs(ltC.x - (-0.125)) < 1e-6 && Math.abs(rtC.x - 18.125) < 1e-6,
    `L=${ltC.x}, R=${rtC.x}`);

  // GB 51022 附录 A.0.5 阶形柱合并与模型体检
  const topo = EffLen.buildTopologyContext(r1.model, null, r1.memMat, r1.memSec, r1.memReleases, r1.memEcc);
  const upColId = outerUpperMems[0].id;
  const vecUp = topo.memInfo[upColId].vec;
  check("effective_length.js 正确识别偏心上柱为严格竖直柱 (uz=1.0, L=zTop-zCor)",
    Math.abs(vecUp.uz - 1.0) < 1e-6 && Math.abs(vecUp.L - (7.2 - cs1.corbelH)) < 1e-4,
    `uz=${vecUp.uz.toFixed(6)}, L=${vecUp.L.toFixed(3)}`);

  const chk = ModelCheck.checkAll({
    model: r1.model, memSec: r1.memSec, memMat: r1.memMat,
    memReleases: r1.memReleases, memEcc: r1.memEcc,
    loadCaseStore: r1.buckets, autoSelfWeight: false,
    overallCfg: { structSys: "portal_frame", structMat: "steel", codeSteel: "GB51022-2015", presetMode: "portal", inPlaneMethod: "gb51022_a", outPlaneMethod: "brace_spacing", rigidFloor: false },
    D: { dim: "2d" }, ana: aD
  });
  const errCnt = (chk.issues || []).filter((it) => it.severity === "error").length;
  check("门刚体检通过 (0 错误) 且正确识别阶形柱 hasSteppedCol=true",
    errCnt === 0 && chk.portalMeta && chk.portalMeta.hasSteppedCol === true,
    `err=${errCnt}, hasSteppedCol=${chk.portalMeta && chk.portalMeta.hasSteppedCol}`);

  // 3.2 单坡与单一大双坡屋面外皮平齐衔接核验
  const rSingle = buildAndSolvePortal({ spans: "18", roofType: "single", baysY: 1, eaveH: 7.2, craneRailTopH: 5.0 });
  const aSingle = rSingle.solveCase("D");
  check("单坡屋面外皮平齐生成与求解成功", !!(aSingle && aSingle.ok));

  const rMulti = buildAndSolvePortal({ spans: "18, 18", roofType: "multiDouble", baysY: 1, eaveH: 7.2, craneRailTopH: 5.0 });
  const aMulti = rMulti.solveCase("D");
  check("双跨单一大双坡外皮平齐生成与求解成功", !!(aMulti && aMulti.ok));

  // 3.3 3D 多开间外皮平齐门刚全工况求解 + OpenSees 导出核验
  const r3d = buildAndSolvePortal({ spans: "18", baysY: 2, eaveH: 7.2, craneRailTopH: 5.0 });
  const a3d = r3d.solveCase("CDL");
  check("3D 多开间外皮平齐阶形柱门刚 CDL 求解成功", !!(a3d && a3d.ok));

  if (Xara && typeof Xara.buildOpenSeesInput === "function") {
    const xaraIn = Xara.buildOpenSeesInput({
      model: r3d.model, dim: "3d", memSec: r3d.memSec, memMat: r3d.memMat,
      memReleases: r3d.memReleases, memEcc: r3d.memEcc,
      memLoads: r3d.buckets.D.memLoads, nodeLoads: r3d.buckets.D.nodeLoads
    });
    const hasJntOffset = JSON.stringify(xaraIn).includes("-0.125") && JSON.stringify(xaraIn).includes("0.125");
    check("xara.js OpenSees 导出包含精确偏心刚臂偏移 (±0.125m)", hasJntOffset);
  }
}

console.log(`\n=== TOTAL: ${pass} PASS, ${fail} FAIL ===`);
if (fail > 0) { process.exit(1); }
