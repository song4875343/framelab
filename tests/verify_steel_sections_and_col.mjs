import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Solver = require("../solver.js");
const LoadCases = require("../load_cases.js");
const SteelToolbox = require("../steel_toolbox.js");
const Design = require("../design.js");
const CalcBook = require("../calcbook.js");
const ModelCheck = require("../model_check.js");
const Xara = require("../xara.js");

globalThis.FrameSteelToolbox = SteelToolbox;

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) {
    pass++;
    console.log(`  PASS ${name}${detail ? `  [${detail}]` : ""}`);
  } else {
    fail++;
    console.error(`  FAIL ${name}${detail ? `  [${detail}]` : ""}`);
  }
}

console.log("## 1. GB 50017-2017 附录E 计算长度系数超越方程精度核验");
{
  const muNS_00 = Design.solveMuNonSway(0, 0);
  const muNS_0i = Design.solveMuNonSway(0, 1e4);
  const muNS_ii = Design.solveMuNonSway(1e4, 1e4);
  const muNS_11 = Design.solveMuNonSway(1, 1);
  check("无侧移 K1=0, K2=0 => μ=1.000", Math.abs(muNS_00 - 1.0) < 1e-3, `μ=${muNS_00.toFixed(4)}`);
  check("无侧移 K1=0, K2=∞ => μ≈0.700", Math.abs(muNS_0i - 0.6992) < 2e-3, `μ=${muNS_0i.toFixed(4)}`);
  check("无侧移 K1=∞, K2=∞ => μ=0.500", Math.abs(muNS_ii - 0.5) < 1e-3, `μ=${muNS_ii.toFixed(4)}`);
  check("无侧移 K1=1, K2=1 => μ≈0.774", Math.abs(muNS_11 - 0.7743) < 2e-3, `μ=${muNS_11.toFixed(4)}`);

  const muSW_0i = Design.solveMuSway(0, 1e4);
  const muSW_ii = Design.solveMuSway(1e4, 1e4);
  const muSW_11 = Design.solveMuSway(1, 1);
  const muSW_05 = Design.solveMuSway(0.5, 0.5);
  const muSW_1_10 = Design.solveMuSway(1, 10);
  check("有侧移 K1=0, K2=∞ => μ=2.000", Math.abs(muSW_0i - 2.0) < 1e-3, `μ=${muSW_0i.toFixed(4)}`);
  check("有侧移 K1=∞, K2=∞ => μ=1.000", Math.abs(muSW_ii - 1.0) < 1e-3, `μ=${muSW_ii.toFixed(4)}`);
  check("有侧移 K1=1, K2=1 => μ≈1.317", Math.abs(muSW_11 - 1.3173) < 2e-3, `μ=${muSW_11.toFixed(4)}`);
  check("有侧移 K1=0.5, K2=0.5 => μ≈1.590", Math.abs(muSW_05 - 1.5895) < 2e-3, `μ=${muSW_05.toFixed(4)}`);
  check("有侧移 K1=1, K2=10 => μ≈1.173", Math.abs(muSW_1_10 - 1.1734) < 2e-3, `μ=${muSW_1_10.toFixed(4)}`);
}

console.log("\n## 2. 矩形钢管 (box) 与圆钢管 (pipe) 3D 钢框架全流程建模—求解—设计—计算书");
{
  // 1 跨 x 1 跨 1 层 3D 钢框架（4 柱 + 4 梁）
  // 柱 1: 矩形钢管 □300×300×10（刚接柱脚）
  // 柱 2: 圆钢管 Ø299×10（铰接柱脚）
  // 柱 3: H型钢 H350×350×12×19（刚接柱脚）
  // 柱 4: 矩形钢管 □300×300×10（刚接柱脚）
  const H = 4.2, Lx = 6.0, Ly = 6.0;
  const nodes = [
    { id: 1, x: 0,  y: 0,  z: 0, bc: { ux: true, uy: true, uz: true, rx: true,  ry: true,  rz: true } }, // 刚接
    { id: 2, x: Lx, y: 0,  z: 0, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } }, // 铰接
    { id: 3, x: Lx, y: Ly, z: 0, bc: { ux: true, uy: true, uz: true, rx: true,  ry: true,  rz: true } }, // 刚接
    { id: 4, x: 0,  y: Ly, z: 0, bc: { ux: true, uy: true, uz: true, rx: true,  ry: true,  rz: true } }, // 刚接
    { id: 5, x: 0,  y: 0,  z: H, bc: {} },
    { id: 6, x: Lx, y: 0,  z: H, bc: {} },
    { id: 7, x: Lx, y: Ly, z: H, bc: {} },
    { id: 8, x: 0,  y: Ly, z: H, bc: {} }
  ];
  const members = [
    { id: 1, a: 1, b: 5, type: "col",  L: H },
    { id: 2, a: 2, b: 6, type: "col",  L: H },
    { id: 3, a: 3, b: 7, type: "col",  L: H },
    { id: 4, a: 4, b: 8, type: "col",  L: H },
    { id: 5, a: 5, b: 6, type: "beam", L: Lx },
    { id: 6, a: 6, b: 7, type: "beam", L: Ly },
    { id: 7, a: 7, b: 8, type: "beam", L: Lx },
    { id: 8, a: 8, b: 5, type: "beam", L: Ly }
  ];
  const model = { nodes, members, areas: [] };
  const matQ355 = { label: "Q355", E: 2.06e8, nu: 0.30 };
  const secBox  = { type: "box",  h: 0.30, b: 0.30, tw: 0.010, tf: 0.010 };
  const secPipe = { type: "pipe", d: 0.299, t: 0.010 };
  const secHCol = { type: "I",    h: 0.35, b: 0.35, tw: 0.012, tf: 0.019 };
  const secHBeam = { type: "I",   h: 0.40, b: 0.20, tw: 0.008, tf: 0.013 };

  const memMat = {};
  for (let id = 1; id <= 8; id++) { memMat[id] = matQ355; }
  const memSec = {
    1: secBox, 2: secPipe, 3: secHCol, 4: secBox,
    5: secHBeam, 6: secHBeam, 7: secHBeam, 8: secHBeam
  };

  // 模型体检支持 box / pipe 且无截面报错
  const chk = ModelCheck.checkAll({ model, memMat, memSec, dim: "3d" });
  const propErrs = (chk.issues || []).filter(it => it.code === "PROP-01" || it.code === "PROP-02");
  check("ModelCheck 认可 box 与 pipe 截面无 PROP 错误", propErrs.length === 0, `propErrs=${propErrs.length}`);

  // 求解器 3D 分析（恒载 D + 活载 L + X向风载 Wx + Y向风载 Wy）
  const baseState = {
    model, memMat, memSec, dim: "3d", NSUB: 1,
    areaMat: {}, areaSec: {}, memLoads: {}, nodeLoads: {}, areaLoads: {}
  };
  const anaD = Solver.solve({
    ...baseState,
    nodeLoads: { 5: { fz: -300 }, 6: { fz: -300 }, 7: { fz: -300 }, 8: { fz: -300 } },
    memLoads: { 5: [{ type: "udl", q: -25 }], 6: [{ type: "udl", q: -25 }], 7: [{ type: "udl", q: -25 }], 8: [{ type: "udl", q: -25 }] }
  });
  const anaL = Solver.solve({
    ...baseState,
    nodeLoads: { 5: { fz: -120 }, 6: { fz: -120 }, 7: { fz: -120 }, 8: { fz: -120 } },
    memLoads: { 5: [{ type: "udl", q: -12 }], 6: [{ type: "udl", q: -12 }], 7: [{ type: "udl", q: -12 }], 8: [{ type: "udl", q: -12 }] }
  });
  const anaWx = Solver.solve({
    ...baseState,
    nodeLoads: { 5: { fx: 40 }, 8: { fx: 40 } }
  });
  const anaWy = Solver.solve({
    ...baseState,
    nodeLoads: { 5: { fy: 35 }, 6: { fy: 35 } }
  });

  check("3D 求解器对 box/pipe/H 钢框架求解成功", !!(anaD.ok && anaL.ok && anaWx.ok && anaWy.ok));

  const caseAnas = { D: anaD, L: anaL, Wx: anaWx, Wy: anaWy };
  const combos = LoadCases.generateCombos(["D", "L", "Wx", "Wy"], "GB55001");

  // 有侧移框架设计
  const desSway = Design.runDesign({
    model, memMat, memSec, memRebar: {},
    caseAnas, combos, ana: anaD,
    codeConc: "GB50010-2010", codeSteel: "GB50017-2017",
    seismicId: "none", steelSwayMode: "sway"
  });
  // 无侧移框架设计
  const desNonSway = Design.runDesign({
    model, memMat, memSec, memRebar: {},
    caseAnas, combos, ana: anaD,
    codeConc: "GB50010-2010", codeSteel: "GB50017-2017",
    seismicId: "none", steelSwayMode: "nonsway"
  });
  // 抗震二级设计（检验长细比限值自动联动 80*epsK）
  const desSeisG2 = Design.runDesign({
    model, memMat, memSec, memRebar: {},
    caseAnas, combos, ana: anaD,
    codeConc: "GB50010-2010", codeSteel: "GB50017-2017",
    seismicId: "g2", steelSwayMode: "sway"
  });

  const rBoxSway = desSway.members[1];
  const rPipeSway = desSway.members[2];
  const rHSway = desSway.members[3];
  const rBoxNonSway = desNonSway.members[1];
  const rBoxG2 = desSeisG2.members[1];

  check("矩形钢管柱控制内力含真实轴压力 (N > 500 kN)", rBoxSway.ctrl.N > 500, `N=${rBoxSway.ctrl.N.toFixed(1)} kN`);
  check("圆钢管柱控制内力含真实轴压力 (N > 500 kN)", rPipeSway.ctrl.N > 500, `N=${rPipeSway.ctrl.N.toFixed(1)} kN`);
  check("H型钢柱控制内力含真实轴压力 (N > 500 kN)", rHSway.ctrl.N > 500, `N=${rHSway.ctrl.N.toFixed(1)} kN`);
  check("矩形钢管柱三区段均有非零轴力与双向弯矩", rBoxSway.zones.every(z => z.N > 400 && z.Mx > 1 && z.My > 1),
    `zones N=${rBoxSway.zones.map(z => z.N.toFixed(0)).join("/")}`);
  check("矩形钢管柱联动 steel_toolbox 返回完整强度/稳定/局稳/长细比", !!(rBoxSway.zones[0].tbRes && rBoxSway.zones[0].tbRes.sec.type === "box" && rBoxSway.zones[0].tbRes.stability.etaIn > 0));
  check("圆钢管柱联动 steel_toolbox 返回完整强度/稳定/局稳/长细比", !!(rPipeSway.zones[0].tbRes && rPipeSway.zones[0].tbRes.sec.type === "pipe" && rPipeSway.zones[0].tbRes.stability.phiB === 1.0));

  check("有侧移钢框架柱 μx > 1.0, μy > 1.0", rBoxSway.effLen.muX > 1.0 && rBoxSway.effLen.muY > 1.0,
    `μx=${rBoxSway.effLen.muX.toFixed(3)}, μy=${rBoxSway.effLen.muY.toFixed(3)}`);
  check("无侧移钢框架柱 0.5 < μx < 1.0", rBoxNonSway.effLen.muX > 0.5 && rBoxNonSway.effLen.muX < 1.0,
    `μx=${rBoxNonSway.effLen.muX.toFixed(3)}, μy=${rBoxNonSway.effLen.muY.toFixed(3)}`);
  check("铰接柱脚圆管柱 μ > 刚接柱脚矩形管柱 μ", rPipeSway.effLen.muX > rBoxSway.effLen.muX,
    `铰接 μx=${rPipeSway.effLen.muX.toFixed(3)} vs 刚接 μx=${rBoxSway.effLen.muX.toFixed(3)}`);
  check("二级抗震钢框架柱长细比限值自动收严至 ~65 (80·εk)", rBoxG2.lamLim >= 64 && rBoxG2.lamLim <= 66,
    `[λ]=${rBoxG2.lamLim} (非抗震=${rBoxSway.lamLim})`);

  // 验证计算书 HTML（详版 & 简明版）
  const htmlDetailBox = CalcBook.renderHtml(members[0], rBoxSway, { detailMode: "detail", combos });
  const htmlSimplePipe = CalcBook.renderHtml(members[1], rPipeSway, { detailMode: "simple", combos });
  check("详版矩形钢管柱计算书包含轴力 N、计算长度推导、面内/面外整体稳定与长细比",
    htmlDetailBox.includes("矩形钢管") && htmlDetailBox.includes("钢框架柱计算长度推导") &&
    htmlDetailBox.includes("面内整体稳定") && htmlDetailBox.includes("面外整体稳定") &&
    htmlDetailBox.includes("长细比") && htmlDetailBox.includes("N = <b>"),
    `len=${htmlDetailBox.length}`);
  check("简明版圆钢管柱计算书包含圆钢管尺寸、μx/μy 与稳定/长细比汇总",
    htmlSimplePipe.includes("圆钢管") && htmlSimplePipe.includes("钢框架柱计算长度") &&
    htmlSimplePipe.includes("面内整体稳定") && htmlSimplePipe.includes("长细比"),
    `len=${htmlSimplePipe.length}`);

  globalThis.__steelSnap = { model, memSec, desSway, rBoxSway, rPipeSway };
  // 检查 Xara 脚本生成兼容 box / pipe
  const xaraScript = Xara.buildScriptTrue3D({
    ...baseState, D: { dim: "3d", NSUB: 1 }, model, memMat, memSec
  });
  const xTxt = typeof xaraScript === "string" ? xaraScript : (xaraScript && (xaraScript.script || xaraScript.code || JSON.stringify(xaraScript))) || "";
  check("Xara/OpenSees 脚本生成支持 box 与 pipe 截面", xTxt.length > 200 && !xTxt.includes("NaN"), `len=${xTxt.length}`);
}


// =========================================================================
// 5. 全仓库渲染、平面视图、配筋图/DXF 导出与自重/地震质量截面一致性验证
// =========================================================================
console.log("\n## 3. 全仓库渲染、平面视图、配筋图/DXF 导出与自重/地震质量截面一致性验证");
{
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

  const htmlSrc = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const scripts = [...htmlSrc.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  let htmlSyntaxOk = scripts.length > 0;
  for (const m of scripts) {
    try { new Function(m[1]); } catch (e) { htmlSyntaxOk = false; }
  }
  check("index.html 内联脚本语法完全合法", htmlSyntaxOk, `scripts=${scripts.length}`);
  check("index.html 3D 实体渲染支持空心截面内轮廓 secInnerOutline 与内腔壁/环形端盖",
    htmlSrc.includes("function secInnerOutline(") &&
    htmlSrc.includes("inRings") &&
    htmlSrc.includes("shadeAny(colA, 0.62)"),
    "3D hollow box/pipe extrusion");

  const yjkUiSrc = fs.readFileSync(path.join(root, "yjk_ui.js"), "utf8");
  check("yjk_ui.js cloneSecObj 保留 box/pipe 参数且 drawPlanColShape 区分 5 种截面形状",
    yjkUiSrc.includes('else if (out.type === "box")') &&
    yjkUiSrc.includes('else if (out.type === "pipe")') &&
    yjkUiSrc.includes("function drawPlanColShape(") &&
    yjkUiSrc.includes("function planSecLabel("),
    "YJK 2D plan view true shapes");

  const rebarSrc = fs.readFileSync(path.join(root, "rebar_plan.js"), "utf8");
  check("rebar_plan.js Canvas 与 SVG 导出均区分 box/pipe/I/circle 截面",
    rebarSrc.includes('"pipe"') &&
    rebarSrc.includes('"box"') &&
    rebarSrc.includes("<polygon") &&
    rebarSrc.includes("<circle"),
    "rebar_plan Canvas+SVG");

  // 直接运行 dxf_io.js 验证 5 种柱截面（rect/circle/I/box/pipe）的真实 DXF 实体导出
  const dxfCtx = { window: {}, console, Math, Number, String, Array, Object, isFinite };
  dxfCtx.globalThis = dxfCtx.window;
  vm.runInNewContext(fs.readFileSync(path.join(root, "dxf_io.js"), "utf8"), dxfCtx);
  const dxfStr = dxfCtx.window.FrameDXF.exportRebarPlanDXF({
    model: {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0 }, { id: 2, x: 0, y: 0, z: 3.6 },
        { id: 3, x: 6, y: 0, z: 0 }, { id: 4, x: 6, y: 0, z: 3.6 },
        { id: 5, x: 0, y: 6, z: 0 }, { id: 6, x: 0, y: 6, z: 3.6 },
        { id: 7, x: 6, y: 6, z: 0 }, { id: 8, x: 6, y: 6, z: 3.6 },
        { id: 9, x: 3, y: 3, z: 0 }, { id: 10, x: 3, y: 3, z: 3.6 }
      ],
      members: [
        { id: 1, i: 1, j: 2 }, // rect
        { id: 2, i: 3, j: 4 }, // circle
        { id: 3, i: 5, j: 6 }, // I
        { id: 4, i: 7, j: 8 }, // box
        { id: 5, i: 9, j: 10 }, // pipe
        { id: 6, i: 2, j: 4 }, // box beam
        { id: 7, i: 6, j: 8 }  // pipe beam
      ]
    },
    memSec: {
      1: { type: "rect", b: 0.4, h: 0.4 },
      2: { type: "circle", d: 0.4 },
      3: { type: "I", h: 0.35, b: 0.35, tw: 0.012, tf: 0.019 },
      4: { type: "box", h: 0.3, b: 0.3, tw: 0.01, tf: 0.01 },
      5: { type: "pipe", d: 0.299, t: 0.01 },
      6: { type: "box", h: 0.4, b: 0.25, tw: 0.01, tf: 0.01 },
      7: { type: "pipe", d: 0.219, t: 0.008 }
    },
    storyZ: 3.6
  });
  const circleCount = (dxfStr.match(/CIRCLE/g) || []).length;
  const polyCount = (dxfStr.match(/LWPOLYLINE/g) || []).length;
  check("dxf_io.js 导出 5 种柱截面（圆1+圆管2=3 CIRCLE；H形12顶点 LWPOLYLINE；箱形内外双框）与梁标注",
    circleCount === 3 && polyCount === 1 && dxfStr.includes("BOX400x250x10") && dxfStr.includes("D219x8"),
    `CIRCLE=${circleCount}, LWPOLYLINE=${polyCount}`);


  // 验证钢结构平面(rebar_plan)与空间(index.html)及DXF按 YJK 样式输出稳定应力比 + 长细比
  const { model: m3, memSec: ms3, desSway, rBoxSway, rPipeSway } = globalThis.__steelSnap;
  const rBoxPI = rBoxSway.planInfo;
  const rPipePI = rPipeSway.planInfo;
  const rBeam = desSway.members[5] || Object.values(desSway.members).find(x => x && x.type === "steel" && x.kind === "beam");
  check("钢柱 planInfo 包含稳定应力比(etaStab/stabLabel)与长细比(lamMax/lamLim/lamLabel)",
    rBoxPI && rBoxPI.kind === "steel" && isFinite(rBoxPI.etaStab) && rBoxPI.etaStab > 0 &&
    rBoxPI.stabLabel.startsWith("稳") && rBoxPI.lamLabel.startsWith("λ=") &&
    rPipePI && rPipePI.lamLabel.includes("/"),
    `box=${rBoxPI && rBoxPI.label}, pipe=${rPipePI && rPipePI.label}`);
  check("钢梁 planInfo 包含三区段稳定应力比与长细比",
    rBeam && rBeam.planInfo && rBeam.planInfo.stabLabel.startsWith("稳") && rBeam.planInfo.lamLabel.startsWith("λ="),
    `beam=${rBeam && rBeam.planInfo && rBeam.planInfo.label}`);

  // 验证 rebar_plan.js 平面图 SVG 导出钢柱/钢梁显示稳定应力比与长细比
  const rpCtx = { window: {}, console, Math, Number, String, Array, Object, isFinite };
  rpCtx.globalThis = rpCtx.window;
  vm.runInNewContext(fs.readFileSync(path.join(root, "rebar_plan.js"), "utf8"), rpCtx);
  const RP = rpCtx.window.FrameRebarPlan;
  const topZ3 = Math.max(...m3.nodes.map(n => n.z || 0));
  const scSteel = RP.buildFloorRebarSceneFromModel(m3, desSway, topZ3, { memSec: ms3, storyName: "1F" });
  const svgSteel = RP.exportFloorRebarSVG(scSteel, { mode: "rebar" });
  check("rebar_plan.js 钢结构平面 SVG 导出显示稳定应力比(稳...)与长细比(λ=.../...)",
    svgSteel.includes("稳") && svgSteel.includes("λ="),
    `svgLen=${svgSteel.length}`);

  // 验证 index.html 3D 空间透视与立面视图对钢构件直接标注稳定应力比与长细比
  check("index.html 3D 空间视图对钢构件直接标注稳定应力比(stabShort/stabLabel)与长细比(lamLabel)",
    htmlSrc.includes("if (isSteelM)") &&
    htmlSrc.includes("pi.stabShort") &&
    htmlSrc.includes("pi.lamLabel"),
    "3D steel stress ratio + slenderness");

  // 验证 dxf_io.js 导出钢构件稳定应力比与长细比 (eta_s / lam)
  const dxfSteel = dxfCtx.window.FrameDXF.exportRebarPlanDXF({
    model: m3, designRes: desSway, memSec: ms3, storyZ: topZ3
  });
  check("dxf_io.js 导出钢结构平面标注包含稳定应力比 eta_s= 与长细比 lam=",
    dxfSteel.includes("eta_s=") && dxfSteel.includes("lam="),
    `dxfLen=${dxfSteel.length}`);

  // 验证自重荷载 (load_cases.js) 对 box / pipe 计算准确（不再回退为默认 0.12 m²）
  const Abox = LoadCases.sectionArea ? LoadCases.sectionArea({ type: "box", h: 0.3, b: 0.3, tw: 0.01, tf: 0.01 }) : null;
  for (const fn of ["load_cases.js", "response_spectrum.js", "overall_report.js", "toolbox.js", "yjk_model.js"]) {
    const src = fs.readFileSync(path.join(root, fn), "utf8");
    check(`${fn} 已完整支持 box 与 pipe 截面`,
      src.includes('"box"') && src.includes('"pipe"'),
      fn + (fn === "load_cases.js" && Abox ? ` (Abox=${Abox.toFixed(4)})` : ""));
  }
}


  // 验证钢梁绝不被误判为混凝土梁（覆盖 "钢材 Q345" 中文前缀、以及 I/box/pipe 截面误配 C30 材料）
  const rBeamZhMat = Design.designMember(901, "beam", 6.0, { type: "I", h: 0.4, b: 0.2, tw: 0.008, tf: 0.013 }, "钢材 Q345", { grade: "HRB400" }, { N: 0, V: 60, M: 120 }, "GB50010-2020", "GB50017-2017");
  const rBeamBoxC30 = Design.designMember(902, "beam", 6.0, { type: "box", h: 0.4, b: 0.25, tw: 0.01, tf: 0.01 }, "C30", { grade: "HRB400" }, { N: 0, V: 60, M: 120 }, "GB50010-2020", "GB50017-2017");
  const rBeamRectZhSteel = Design.designMember(903, "beam", 6.0, { type: "rect", b: 0.2, h: 0.4 }, "钢材 Q235", { grade: "HRB400" }, { N: 0, V: 60, M: 120 }, "GB50010-2020", "GB50017-2017");
  const rBeamConc = Design.designMember(904, "beam", 6.0, { type: "rect", b: 0.3, h: 0.6 }, "混凝土 C30", { grade: "HRB400" }, { N: 0, V: 60, M: 120 }, "GB50010-2020", "GB50017-2017");
  check("带中文前缀「钢材 Q345」的 H 型钢梁按钢结构规范验算（不按混凝土配筋）",
    rBeamZhMat.type === "steel" && rBeamZhMat.asCalc === 0 && !rBeamZhMat.yjkTop,
    `type=${rBeamZhMat.type}, mat=${rBeamZhMat.mat}, etaStab=${rBeamZhMat.etaStab && rBeamZhMat.etaStab.toFixed(2)}`);
  check("型钢/钢管梁即使误挂 C30 材料也自动按 Q355 钢梁验算（绝不按混凝土配筋）",
    rBeamBoxC30.type === "steel" && rBeamBoxC30.mat === "Q355" && rBeamBoxC30.asCalc === 0 && !rBeamBoxC30.yjkTop,
    `type=${rBeamBoxC30.type}, mat=${rBeamBoxC30.mat}`);
  check("带中文前缀「钢材 Q235」的矩形钢梁正确识别为钢构件，而「混凝土 C30」矩形梁仍按混凝土配筋",
    rBeamRectZhSteel.type === "steel" && rBeamConc.type === "conc" && rBeamConc.asCalc > 0,
    `steel=${rBeamRectZhSteel.type}, conc=${rBeamConc.type} (As=${rBeamConc.asCalc.toFixed(0)})`);


console.log("\n## 4. 梁三排/50根选筋、总信息最大最小钢筋直径约束与多楼板批量荷载修改验证");
{
  // 4.1 梁三排排布与 50 根上限
  const lay3 = Design.layoutBeamBars(18, 25, 450, 25, 10, true);
  check("大梁 18C25 自动排成 3 排且满足 GB50010 净距要求",
    lay3.rowCount === 3 && lay3.rows.length === 3 && (lay3.rows[0] + lay3.rows[1] + lay3.rows[2] === 18) && lay3.spacingOk && lay3.rowText.split("/").length === 3,
    `rows=${lay3.rowText}, sn=${lay3.sn.toFixed(1)}>=${lay3.snMin}, as=${lay3.asDist.toFixed(1)}mm`);

  const lay50 = Design.layoutBeamBars(50, 20, 1200, 25, 10, false);
  check("超大截面梁支持最多 50 根钢筋三排排布",
    lay50.n === 50 && lay50.rowCount <= 3 && lay50.spacingOk,
    `n=${lay50.n}, rows=${lay50.rowText}, sn=${lay50.sn.toFixed(1)}mm`);

  const bigPick = Design.pickBeamBars(9000, "C", 500, 25, 10, true, { minBarDia: 16, maxBarDia: 25 });
  check("大配筋需求自动突破 10 根/2 排限制，选出 3 排且直径落在 [16,25] 内",
    bigPick.n > 10 && bigPick.n <= 50 && bigPick.rowCount === 3 && bigPick.spacingOk && bigPick.area >= 9000 && bigPick.d >= 16 && bigPick.d <= 25,
    `pick=${bigPick.text} (${bigPick.rowText}, As=${bigPick.area.toFixed(0)}mm²)`);

  // 4.2 总信息 minBarDia / maxBarDia 配置项与梁柱全链路生效
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const Overall = require("../overall_report.js");
  const defCfg = Overall.defaultConfig();
  const tabs = Overall.CONFIG_TABS || Overall.TABS || Overall.CONFIG_SCHEMA || [];
  const rebarTab = tabs.find(t => t.id === "rebar");
  const ovSrc = fs.readFileSync(path.join(root, "overall_report.js"), "utf8");
  const hasMinField = (rebarTab && rebarTab.fields && rebarTab.fields.some(f => f.key === "minBarDia")) || ovSrc.includes('key: "minBarDia"');
  const hasMaxField = (rebarTab && rebarTab.fields && rebarTab.fields.some(f => f.key === "maxBarDia")) || ovSrc.includes('key: "maxBarDia"');
  check("总信息「8. 配筋与裂缝信息」已配置最小/最大钢筋直径 (minBarDia / maxBarDia)",
    defCfg.minBarDia === 12 && defCfg.maxBarDia === 32 && hasMinField && hasMaxField,
    `default=[${defCfg.minBarDia}, ${defCfg.maxBarDia}]`);

  const rBeamLim = Design.designMember(910, "beam", 6.0, { type: "rect", b: 0.35, h: 0.7 }, "C35", { grade: "HRB400" },
    { N: 0, V: 120, M: 320 }, "GB50010-2020", "GB50017-2017", null, { minBarDia: 18, maxBarDia: 22 });
  const beamDiasUsed = rBeamLim.zones.flatMap(z => [z.top.bar.d, z.bot.bar.d]);
  check("混凝土梁选筋严格遵守总信息 [18, 22] 直径上下限",
    beamDiasUsed.every(d => d >= 18 && d <= 22),
    `beamDias=${beamDiasUsed.join(",")}`);

  const rColLim = Design.designMember(911, "col", 3.6, { type: "rect", b: 0.5, h: 0.5 }, "C35", { grade: "HRB400" },
    { N: -1200, V: 60, M: 160 }, "GB50010-2020", "GB50017-2017", null, { minBarDia: 18, maxBarDia: 22 });
  const colCornerD = rColLim.cage && rColLim.cage.cornerDia;
  const colSideD = rColLim.cage && rColLim.cage.sideDia;
  check("混凝土柱选筋严格遵守总信息 [18, 22] 直径上下限",
    colCornerD >= 18 && colCornerD <= 22 && colSideD >= 18 && colSideD <= 22,
    `colDias=corner:${colCornerD}, side:${colSideD}`);

  // 4.3 calcbook.js、index.html 与 yjk_ui.js 联动核验
  const calcSrc = fs.readFileSync(path.join(root, "calcbook.js"), "utf8");
  check("calcbook.js 梁微调下拉支持至 50 根且计算书支持三排显示",
    calcSrc.includes("45, 50") && calcSrc.includes('"三排 "'),
    "calcbook 3-row & 50-bar ok");

  const idxSrc = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const minCnt = (idxSrc.match(/minBarDia:/g) || []).length;
  const maxCnt = (idxSrc.match(/maxBarDia:/g) || []).length;
  check("index.html 全部 3 处设计入口均透传总信息 minBarDia / maxBarDia",
    minCnt >= 3 && maxCnt >= 3,
    `minBarDia=${minCnt}, maxBarDia=${maxCnt}`);

  const yjkSrc = fs.readFileSync(path.join(root, "yjk_ui.js"), "utf8");
  check("yjk_ui.js 荷载页与属性页支持多块楼板批量修改荷载/板厚/导荷及全选板/跨板框选",
    yjkSrc.includes("批量楼板荷载") && yjkSrc.includes("选本层全部板") && yjkSrc.includes('data-qsel="slabs"') &&
    yjkSrc.includes("targets.forEach(function (sl)") && yjkSrc.includes('ui.panelTab !== "loads"'),
    "yjk_ui multi-slab batch load edit ok");
}


console.log("\n## 5. 总信息「按裂缝与挠度控制自动选筋」梁/板正反对比验证");
{
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const Overall = require("../overall_report.js");

  // 5.1 总信息默认开启 slsControlRebar 且 8 号页含该勾选项
  const defCfg = Overall.defaultConfig();
  const ovSrc = fs.readFileSync(path.join(root, "overall_report.js"), "utf8");
  check("总信息「8. 配筋与裂缝信息」默认开启按裂缝与挠度控制自动选筋 (slsControlRebar=true)",
    defCfg.slsControlRebar === true && ovSrc.includes('key: "slsControlRebar"'),
    `default=${defCfg.slsControlRebar}`);

  // 5.2 梁裂缝控制选筋：二a类环境 [w]=0.20mm 下，关闭时裂缝超限泛红，开启后自动优选通过
  const profCrack = [
    { x: 0.0, uls: { M: -175, V: 110, N: 0 }, slsK: { M: -130, V: 80, N: 0 }, slsQ: { M: -115, V: 70, N: 0 } },
    { x: 3.0, uls: { M: 165,  V: 10,  N: 0 }, slsK: { M: 122,  V: 8,  N: 0 }, slsQ: { M: 108,  V: 6,  N: 0 } },
    { x: 6.0, uls: { M: -175, V: -110, N: 0 }, slsK: { M: -130, V: -80, N: 0 }, slsQ: { M: -115, V: -70, N: 0 } }
  ];
  const rBeamCrackOff = Design.designMember(920, "beam", 6.0, { type: "rect", b: 0.30, h: 0.55 }, "C30", { grade: "HRB400" },
    { N: 0, V: 110, M: 175 }, "GB50010-2020", "GB50017-2017", null,
    { profile: profCrack, envId: "2a", crackLim: 0.20, slsControlRebar: false });
  const rBeamCrackOn = Design.designMember(920, "beam", 6.0, { type: "rect", b: 0.30, h: 0.55 }, "C30", { grade: "HRB400" },
    { N: 0, V: 110, M: 175 }, "GB50010-2020", "GB50017-2017", null,
    { profile: profCrack, envId: "2a", crackLim: 0.20, slsControlRebar: true });
  check("梁裂缝控制选筋：关闭时仅按承载力选筋导致裂缝超限，开启后自动优选使 wmax <= 0.20mm 通过",
    !rBeamCrackOff.crackOk && rBeamCrackOn.crackOk && rBeamCrackOn.crack <= 0.20 + 1e-6 &&
    rBeamCrackOn.zones.some(z => z.top.slsControlled === "crack" || z.bot.slsControlled === "crack"),
    `OFF: w=${rBeamCrackOff.crack.toFixed(3)}mm(${rBeamCrackOff.zones[0].top.bar.text}) -> ON: w=${rBeamCrackOn.crack.toFixed(3)}mm(${rBeamCrackOn.zones[0].top.bar.text})`);

  // 5.3 梁挠度控制选筋：7.8m 跨梁关闭时挠度超限，开启后自动增配跨中底筋使挠度通过
  const profDefl = [
    { x: 0.0, uls: { M: -80, V: 95, N: 0 }, slsK: { M: -60, V: 70, N: 0 }, slsQ: { M: -50, V: 60, N: 0 } },
    { x: 3.9, uls: { M: 165, V: 5,  N: 0 }, slsK: { M: 132, V: 4,  N: 0 }, slsQ: { M: 112, V: 3,  N: 0 } },
    { x: 7.8, uls: { M: -80, V: -95, N: 0 }, slsK: { M: -60, V: -70, N: 0 }, slsQ: { M: -50, V: -60, N: 0 } }
  ];
  const rBeamDeflOff = Design.designMember(921, "beam", 7.8, { type: "rect", b: 0.30, h: 0.50 }, "C30", { grade: "HRB400" },
    { N: 0, V: 95, M: 165 }, "GB50010-2020", "GB50017-2017", null,
    { profile: profDefl, envId: "1", crackLim: 0.30, slsControlRebar: false });
  const rBeamDeflOn = Design.designMember(921, "beam", 7.8, { type: "rect", b: 0.30, h: 0.50 }, "C30", { grade: "HRB400" },
    { N: 0, V: 95, M: 165 }, "GB50010-2020", "GB50017-2017", null,
    { profile: profDefl, envId: "1", crackLim: 0.30, slsControlRebar: true });
  check("梁挠度控制选筋：关闭时挠度超限，开启后自动增配跨中底筋使 f <= [f] 通过",
    !rBeamDeflOff.deflOk && rBeamDeflOn.deflOk && rBeamDeflOn.ok &&
    rBeamDeflOn.zones[1].bot.bar.area > rBeamDeflOff.zones[1].bot.bar.area,
    `OFF: f=${rBeamDeflOff.defl.toFixed(1)}/${rBeamDeflOff.deflAllow.toFixed(1)}mm(${rBeamDeflOff.zones[1].bot.bar.text}) -> ON: f=${rBeamDeflOn.defl.toFixed(1)}mm(${rBeamDeflOn.zones[1].bot.bar.text})`);

  // 5.4 楼板按挠度/裂缝控制选筋：5.0x5.5m 板关闭时挠度超限泛红，开启后自动优选板筋使挠度与裂缝均通过
  const slabSpec = {
    lx: 5.0, ly: 5.5, t: 0.15, mat: { label: "C30" }, loadMode: "twoWay",
    loads: { D: -7.0, L: -4.0 }, fixedEdges: { L: false, R: false, B: false, T: false }
  };
  const rSlOff = Design.designClassicSlab(slabSpec, { envId: "1", slsControlRebar: false });
  const rSlOn = Design.designClassicSlab(slabSpec, { envId: "1", slsControlRebar: true });
  check("楼板按挠度/裂缝控制选筋：关闭时板挠度超限，开启后自动优选板筋使挠度与裂缝均通过",
    !rSlOff.deflOk && rSlOn.deflOk && rSlOn.crackOk && rSlOn.ok,
    `OFF: f=${rSlOff.deflDetail.val.toFixed(1)}/${rSlOff.deflDetail.lim.toFixed(1)}mm(${rSlOff.specX.text}) -> ON: f=${rSlOn.deflDetail.val.toFixed(1)}mm(${rSlOn.specX.text})`);

  // 5.5 index.html 与 calcbook.js 全链路接线核验
  const idxSrc = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const calcHtml = CalcBook.renderHtml({ id: 920, L: 6.0 }, rBeamCrackOn, { detailMode: "detail" });
  check("index.html 全部设计入口与总信息脏标记均已接线 slsControlRebar，且计算书标注按裂缝控制优选",
    (idxSrc.match(/slsControlRebar/g) || []).length >= 5 && calcHtml.includes("按裂缝控制优选"),
    `indexRefs=${(idxSrc.match(/slsControlRebar/g) || []).length}`);
}


console.log("\n## 6. 多肢箍自适应选筋、同组合剪扭验算与计算书超限一键跳转验证");
{
  // 6.1 宽梁高剪力自动选用 6 肢箍满足抗剪（不再卡死在 4 肢箍而误报超限）
  const rWideShear = Design.designMember(930, "beam", 6.0, { type: "rect", b: 0.50, h: 0.80 }, "C40", { grade: "HRB400" },
    { N: 0, V: 1450, M: 520 }, "GB50010-2020", "GB50017-2017");
  check("500mm 宽梁大剪力自动选用 6 肢箍满足抗剪承载力（不因4肢上限误报超限）",
    rWideShear.shearOk && rWideShear.stirrup && rWideShear.stirrup.legs >= 6,
    `stir=${rWideShear.stirrup && rWideShear.stirrup.text}, etaV=${rWideShear.zones[0].shear.etaV.toFixed(2)}`);

  // 6.2 同组合同步提取剪扭内力（不同工况极值不机械叠加虚高剪扭比）且 designMember 直接自带 r.torsion
  const profSepTV = {
    stations: [
      { x: 0.0, ratio: 0.0, uls: [{ comboId: "C1", M: -150, V: 340, T: 2 }, { comboId: "C2", M: -90, V: 40, T: 32 }], env: { Mmin: -150, Mmax: 0, Vmax: 340, Tmax: 32 } },
      { x: 3.0, ratio: 0.5, uls: [{ comboId: "C1", M: 160, V: 10, T: 1 },  { comboId: "C2", M: 80,  V: 10, T: 10 }], env: { Mmin: 0, Mmax: 160, Vmax: 10, Tmax: 10 } },
      { x: 6.0, ratio: 1.0, uls: [{ comboId: "C1", M: -150, V: -340, T: 2 }, { comboId: "C2", M: -90, V: -40, T: 32 }], env: { Mmin: -150, Mmax: 0, Vmax: 340, Tmax: 32 } }
    ]
  };
  const rSepTV = Design.designMember(931, "beam", 6.0, { type: "rect", b: 0.30, h: 0.55 }, "C30", { grade: "HRB400" },
    { N: 0, V: 340, M: 160, T: 32 }, "GB50010-2020", "GB50017-2017", null, { profile: profSepTV });
  check("弯剪扭按同组合同步提取控制内力，避免异工况 Vmax+Tmax 机械叠加虚高剪扭超限",
    rSepTV.torsion && rSepTV.torsion.secOk && rSepTV.torsionOk && rSepTV.shearOk,
    `T=${rSepTV.torsion.T}, V=${rSepTV.torsion.V}, secRatio=${rSepTV.torsion.secRatio.toFixed(3)}, stir=${rSepTV.stirrup.text}`);

  // 6.3 真正弯剪扭超限时，详细计算书渲染第四章「整梁弯剪扭联合验算」+ 顶部可点击超限跳转徽章与锚点
  const rTorFail = Design.designMember(932, "beam", 6.0, { type: "rect", b: 0.25, h: 0.45 }, "C30", { grade: "HRB400" },
    { N: 0, V: 220, M: 120, T: 55 }, "GB50010-2020", "GB50017-2017");
  const htmlTorFail = CalcBook.renderHtml({ id: 932, a: 1, b: 2, L: 6.0 }, rTorFail, { detailMode: "detail" });
  check("剪扭超限梁的详细计算书包含「四、整梁弯剪扭联合验算」及可点击超限跳转徽章与锚点",
    !rTorFail.ok && !rTorFail.torsionOk &&
    htmlTorFail.includes('id="cb-beam-torsion"') &&
    htmlTorFail.includes('四、整梁弯剪扭联合验算') &&
    htmlTorFail.includes('data-cb-jump="#cb-beam-torsion"') &&
    htmlTorFail.includes('cb-jump-pill'),
    `secRatio=${rTorFail.torsion.secRatio.toFixed(2)}`);

  // 6.4 bindInteractions 点击超限跳转标志时正确触发 scrollIntoView 与高亮闪烁
  let scrolledId = null, flashed = false;
  const fakeDest = {
    classList: {
      remove() {},
      add(c) { if (c === "cb-jump-flash") flashed = true; }
    },
    offsetWidth: 100,
    scrollIntoView() { scrolledId = "#cb-beam-torsion"; }
  };
  const fakeRoot = {
    querySelector(sel) { return sel === "#cb-beam-torsion" ? fakeDest : null; },
    querySelectorAll() { return [fakeDest]; }
  };
  CalcBook.bindInteractions(fakeRoot, {});
  fakeRoot.onclick({
    target: {
      getAttribute(k) { return k === "data-cb-jump" ? "#cb-beam-torsion" : null; },
      closest(s) { return s === "[data-cb-jump]" ? this : null; }
    }
  });
  check("点击详细计算书超限标志直接平滑滚动到对应超限位置并触发高亮提示",
    scrolledId === "#cb-beam-torsion" && flashed,
    `scrolled=${scrolledId}, flashed=${flashed}`);
}


/* ============================================================================
 * 7. YJK 模式全视角切换 & 模型/YJK 全视图设计信息显示验证
 * ============================================================================ */
console.log("\n=== 7. YJK 视角切换 & 全视图设计信息显示 ===");
{
  const fs7 = require("node:fs");
  const path7 = require("node:path");
  const vm7 = require("node:vm");
  const ROOT7 = path7.resolve(path7.dirname(new URL(import.meta.url).pathname), "..");
  const yjkSrc = fs7.readFileSync(path7.join(ROOT7, "yjk_ui.js"), "utf8");
  const htmlSrc = fs7.readFileSync(path7.join(ROOT7, "index.html"), "utf8");
  const rpSrc = fs7.readFileSync(path7.join(ROOT7, "rebar_plan.js"), "utf8");

  // 7.1 YJK isPlan2DActive & isDesignPlanActive 检查 D.winAssign[0] === "plan"
  check("yjk_ui.js isDesignPlanActive 检查主窗视角 wk0 === plan",
    /function isDesignPlanActive\(\)[\s\S]{0,260}wk0 === "plan"/.test(yjkSrc));
  check("yjk_ui.js isPlan2DActive 检查主窗视角 wk0 === plan（允许切换 3D/X剖/Y剖）",
    /function isPlan2DActive\(\)[\s\S]{0,260}wk0 === "plan"/.test(yjkSrc));

  // 7.2 index.html 主窗一键视角切换控件 + switchMainView
  check("index.html 包含主窗一键视角切换条 #mainViewSwitch（平面/X剖/Y剖/3D）",
    htmlSrc.includes('id="mainViewSwitch"') &&
    htmlSrc.includes('data-vswitch="plan"') &&
    htmlSrc.includes('data-vswitch="secX"') &&
    htmlSrc.includes('data-vswitch="secY"') &&
    htmlSrc.includes('data-vswitch="persp"') &&
    htmlSrc.includes('function switchMainView(targetKind)'));

  // 7.3 index.html 移除 && isMain 限制，所有 4 视图（主窗+三小窗）均渲染设计标注
  check("index.html drawOneView 设计标注取消 && isMain 限制（各视图均可显示）",
    htmlSrc.includes('if (D.view === "design" && typeof designRes !== "undefined" && designRes)') &&
    !htmlSrc.includes('if (D.view === "design" && isMain && typeof designRes !== "undefined" && designRes)'));

  // 7.4 index.html 小窗平面配筋视图启用 forceLod: 1，不再隐藏合格构件设计信息
  check("index.html 小窗平面配筋视图启用 forceLod: isMain ? null : 1",
    htmlSrc.includes('forceLod: isMain ? null : 1'));

  // 7.5 3D 透视不再隐藏合格混凝土构件（钢梁/钢柱/混凝土梁/混凝土柱均显示）
  check("index.html 3D 透视视图对钢构件与混凝土构件均输出设计标注",
    !htmlSrc.includes('if (isPerspD && r.ok && !isSelM && !isSteelM) { return; }'));

  // 7.6 rebar_plan.js 在 Z=0 底层平面回退显示起柱钢柱/混凝土柱
  const rpCtx = { window: {}, globalThis: {} };
  vm7.createContext(rpCtx);
  vm7.runInContext(rpSrc, rpCtx);
  const RP = rpCtx.window.FrameRebarPlan;
  const miniModel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 0, y: 0, z: 3.6 },
      { id: 3, x: 6, y: 0, z: 3.6 }
    ],
    members: [
      { id: 10, a: 1, b: 2 },
      { id: 11, a: 2, b: 3 }
    ],
    areas: []
  };
  const miniDesign = {
    members: {
      10: { type: "steel", kind: "col", ok: true, ratio: 0.42, etaStab: 0.42, slender: { lamMax: 65, lamLim: 150, ok: true } },
      11: { type: "steel", kind: "beam", ok: true, ratio: 0.35, etaStab: 0.35, slender: { lamMax: 80, lamLim: 150, ok: true } }
    }
  };
  const scBase = RP.buildFloorRebarSceneFromModel(miniModel, miniDesign, 0, {});
  const scTop = RP.buildFloorRebarSceneFromModel(miniModel, miniDesign, 3.6, {});
  check("rebar_plan.js Z=0 底层切片可回退显示起柱钢柱应力比",
    scBase.columns.length === 1 && scBase.columns[0].pi && scBase.columns[0].pi.kind === "steel",
    `baseCols=${scBase.columns.length}`);
  check("rebar_plan.js Z=3.6m 楼层切片同时显示钢梁与钢柱应力比",
    scTop.beams.length === 1 && scTop.columns.length === 1 && scTop.beams[0].pi.kind === "steel" && scTop.columns[0].pi.kind === "steel",
    `topBeams=${scTop.beams.length}, topCols=${scTop.columns.length}`);
}


/* ============================================================================
 * 8. PKPM/YJK 紧凑三段配筋 (xx-xx-xx) + 箍筋双数 (G加密-非加密) 全视图统一验证
 * ============================================================================ */
console.log("\n=== 8. PKPM/YJK 紧凑三段配筋与箍筋全视图统一验证 ===");
{
  const fs8 = require("node:fs");
  const path8 = require("node:path");
  const vm8 = require("node:vm");
  const ROOT8 = path8.resolve(path8.dirname(new URL(import.meta.url).pathname), "..");
  const rpSrc8 = fs8.readFileSync(path8.join(ROOT8, "rebar_plan.js"), "utf8");
  const htmlSrc8 = fs8.readFileSync(path8.join(ROOT8, "index.html"), "utf8");

  check("rebar_plan.js 已移除 spread3 分散排布，统一按 PKPM/YJK 居中紧凑 xx-xx-xx 输出",
    !rpSrc8.includes("var spread3 ="));

  const rpCtx8 = { window: {}, globalThis: {} };
  vm8.createContext(rpCtx8);
  vm8.runInContext(rpSrc8, rpCtx8);
  const RP8 = rpCtx8.window.FrameRebarPlan;
  const concScene = {
    title: "1F", isEnvelope: false,
    gridLines: [], columns: [], walls: [], slabs: [], joints: [],
    bounds: { minX: 0, maxX: 8, minY: 0, maxY: 6 },
    beams: [{
      memberId: 1, label: "M1", x1: 0, y1: 0, x2: 8, y2: 0, L: 8, ok: true,
      sec: { type: "rect", b: 0.3, h: 0.6 },
      r: { type: "conc", kind: "beam", ok: true },
      pi: { kind: "beam", asTop3Cm2: [12.5, 8.0, 14.2], asBot3Cm2: [6.2, 10.5, 6.2], gText: "G1.2-0.8", maxEta: 0.68 }
    }]
  };
  const drawn = [];
  const mockCtx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {},
    setLineDash() {}, translate() {}, rotate() {}, strokeText() {},
    fillText(t, x, y) { drawn.push({ t: String(t), x, y }); },
    measureText(t) { return { width: String(t).length * 6 }; },
    arc() {}, fillRect() {}, strokeRect() {}
  };
  RP8.drawFloorRebarPlan(mockCtx, concScene, { toX: (x) => 100 + x * 40, toY: (y) => 200 - y * 40, bs: 40 },
    { mode: "rebar", layers: { beams: true, columns: false, walls: false, slabs: false, joints: false, grids: false }, showTitle: false });
  const texts8 = drawn.map((d) => d.t);
  check("平面配筋 Canvas 长梁(320px)以紧凑居中格式输出 12.5-8.0-14.2 / 6.2-10.5-6.2 / G1.2-0.8",
    texts8.includes("12.5-8.0-14.2") && texts8.includes("6.2-10.5-6.2") && texts8.includes("G1.2-0.8") &&
    drawn.every((d) => d.x === 0),
    `texts=${JSON.stringify(texts8)}`);

  const svg8 = RP8.exportFloorRebarSVG(concScene, { mode: "rebar", layers: { beams: true, columns: false, walls: false, slabs: false, joints: false, grids: false } });
  check("平面配筋 SVG 导出同样以紧凑居中格式输出 12.5-8.0-14.2 / 6.2-10.5-6.2 / G1.2-0.8",
    svg8.includes("12.5-8.0-14.2") && svg8.includes("6.2-10.5-6.2") && svg8.includes("G1.2-0.8"));

  check("index.html 3D 透视视图对混凝土梁输出完整三段 xx-xx-xx + 箍筋 G加密-非加密（不再折叠成单数或隐藏箍筋）",
    htmlSrc8.includes('var fmt3P = function (arr) { return arr.map(function (v) { return Number(v || 0).toFixed(1); }).join("-"); };') &&
    htmlSrc8.includes('if (pi && pi.gText) { pAux.push(pi.gText); }') &&
    !htmlSrc8.includes('txtP = "上" + maxT3.toFixed(1) + "/下" + maxB3.toFixed(1);'));
}


// =========================================================================
// 9. 工具箱新增「钢柱 · 压弯」专项模块全链路验证
// =========================================================================
console.log("\n## 9. 工具箱新增「钢柱 · 压弯」专项模块全链路验证");
{
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const ST = require(path.join(root, "steel_toolbox.js"));
  const TB = require(path.join(root, "toolbox.js"));
  const tbxSrc = fs.readFileSync(path.join(root, "toolbox.js"), "utf8");

  // 9.1 GB 50017 附录 E 计算长度系数 μ 精度验证
  const muSway11 = ST.solveFrameMuAppendixE(1, 1, true);
  const muSway110 = ST.solveFrameMuAppendixE(1, 10, true);
  const muNoSway11 = ST.solveFrameMuAppendixE(1, 1, false);
  const muNoSway110 = ST.solveFrameMuAppendixE(1, 10, false);
  const muFixFree = ST.solveFrameMuAppendixE(0, 1000, true);
  const muFixPin = ST.solveFrameMuAppendixE(0, 1000, false);
  check("GB 50017 附录E.0.2 有侧移 K1=K2=1 -> μ≈1.32, K1=1/K2=10 -> μ≈1.17",
    Math.abs(muSway11 - 1.317) < 0.01 && Math.abs(muSway110 - 1.173) < 0.01,
    `mu(1,1)=${muSway11.toFixed(3)}, mu(1,10)=${muSway110.toFixed(3)}`);
  check("GB 50017 附录E.0.1 无侧移 K1=K2=1 -> μ≈0.77, K1=1/K2=10 -> μ≈0.65",
    Math.abs(muNoSway11 - 0.774) < 0.01 && Math.abs(muNoSway110 - 0.654) < 0.01,
    `mu(1,1)=${muNoSway11.toFixed(3)}, mu(1,10)=${muNoSway110.toFixed(3)}`);
  check("附录E 极限退化：悬臂 K1=0,K2=∞ -> μ≈2.00；一端固结一端铰接 -> μ≈0.70",
    Math.abs(muFixFree - 2.0) < 0.01 && Math.abs(muFixPin - 0.7) < 0.01,
    `fixFree=${muFixFree.toFixed(3)}, fixPin=${muFixPin.toFixed(3)}`);

  // 9.2 默认钢柱示例（HW300×300×10×15 Q355）计算通过且字段完备
  const defCol = ST.calcSteelColumn();
  check("钢柱默认示例 HW300×300×10×15 计算通过且包含 column/seismic/checks 完备数据",
    defCol.memberType === "steel_col" && defCol.ok === true && defCol.checks.length === 8 &&
    defCol.column.muX > 1.0 && defCol.column.muY < 1.0 && defCol.column.nu > 0 && defCol.column.nu < 0.85,
    `ok=${defCol.ok}, etaMax=${defCol.etaMax.toFixed(3)}, muX=${defCol.column.muX.toFixed(2)}, muY=${defCol.column.muY.toFixed(2)}, nu=${defCol.column.nu.toFixed(3)}`);

  // 9.3 抗震等级联动：长细比限值收紧、板件抗震等级校核、γRE 调整
  const seisCol2 = ST.calcSteelColumn({
    secType: "H", H: 300, B: 300, tw: 10, tf: 15, grade: "Q355",
    Hcol: 4.5, N: 1600, Mx: 180, My: 45, seisGrade: "2", useSeisGammaRE: true
  });
  const seisCol2NoRE = ST.calcSteelColumn({
    secType: "H", H: 300, B: 300, tw: 10, tf: 15, grade: "Q355",
    Hcol: 4.5, N: 1600, Mx: 180, My: 45, seisGrade: "2", useSeisGammaRE: false
  });
  check("二级抗震自动启用 γRE=0.80 且长细比限值按 80·εk 收紧",
    Math.abs(seisCol2.seismic.gammaRE - 0.80) < 1e-6 &&
    seisCol2.slender.lamLim === Math.round(80 * seisCol2.mat.epsK) &&
    seisCol2.strength.etaNormal < seisCol2NoRE.strength.etaNormal,
    `gammaRE=${seisCol2.seismic.gammaRE}, lamLim=${seisCol2.slender.lamLim}, etaRE=${seisCol2.strength.etaNormal.toFixed(3)} < ${seisCol2NoRE.strength.etaNormal.toFixed(3)}`);

  const thinSeis1 = ST.calcSteelColumn({
    secType: "box", H: 350, B: 350, tw: 6, tf: 6, grade: "Q355",
    Hcol: 4.5, N: 800, Mx: 60, seisGrade: "1"
  });
  check("薄壁箱形柱在一级抗震(S1)下能准确检出抗震宽厚比等级不满足",
    thinSeis1.seismic.reqClass === "S1" && thinSeis1.local.seisLocalOk === false && thinSeis1.local.localOk === false,
    `secClass=${thinSeis1.local.secClass}, req=${thinSeis1.seismic.reqClass}`);

  // 9.4 多种柱截面（箱形、圆管）与独立端弯矩比 βmx/βmy 验算
  const boxCol = ST.calcSteelColumn({
    secType: "box", H: 350, B: 350, tw: 14, tf: 14, grade: "Q355",
    Hcol: 5.0, endModeX: "nonsway_frame", endModeY: "nonsway_frame",
    betaMode: "auto", psiX: -0.8, psiY: 0.6, N: 2200, Mx: 200, My: 120
  });
  const pipeCol = ST.calcSteelColumn({
    secType: "pipe", D: 351, t: 12, grade: "Q355",
    Hcol: 5.0, endModeX: "pin_pin", endModeY: "pin_pin", N: 1500, Mx: 100, My: 50
  });
  check("无侧移箱形柱自动端弯矩比 βmx(ψ=-0.8) < βmy(ψ=0.6) 且圆管柱计算无 NaN",
    boxCol.column.betaMx < boxCol.column.betaMy && !isNaN(boxCol.etaMax) && !isNaN(pipeCol.etaMax) && pipeCol.column.muX === 1.0,
    `betaMx=${boxCol.column.betaMx.toFixed(2)}, betaMy=${boxCol.column.betaMy.toFixed(2)}, pipeEta=${pipeCol.etaMax.toFixed(3)}`);

  // 9.5 竖向钢柱 CAD SVG（深浅双主题零 undefined 黑色）与附录E 梁柱截面自动算 μ
  const svgCol = TB.renderSchematicSVG("steel_col", defCol, false, "both");
  const svgColLight = TB.renderSchematicSVG("steel_col", defCol, true, "both");
  check("钢柱 SVG 在深色与浅色主题下均无 undefined 颜色且使用统一网格底图与调色板",
    !svgCol.includes("undefined") && !svgColLight.includes("undefined") &&
    svgCol.includes("grd-sc") && svgCol.includes("#333b54") && svgColLight.includes("#e4ebf7"),
    `darkOk=${!svgCol.includes("undefined")}, lightOk=${!svgColLight.includes("undefined")}`);

  const mkSway = ST.calcFrameKFromMembers({
    sway: true, axis: "x", Hcol: 4.5,
    colSec: { secType: "H", H: 300, B: 300, tw: 10, tf: 15 },
    hasUpCol: true, upSameCol: true, Hup: 4.5,
    topBeamL: { enabled: true, L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
    topBeamR: { enabled: true, L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
    baseType: "fixed"
  });
  const mkNoSway = ST.calcFrameKFromMembers({
    sway: false, axis: "x", Hcol: 4.5,
    colSec: { secType: "H", H: 300, B: 300, tw: 10, tf: 15 },
    hasUpCol: true, upSameCol: true, Hup: 4.5,
    topBeamL: { enabled: true, L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
    topBeamR: { enabled: true, L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
    baseType: "fixed"
  });
  const mkStory = ST.calcFrameKFromMembers({
    sway: true, axis: "x", Hcol: 4.5,
    colSec: { secType: "H", H: 300, B: 300, tw: 10, tf: 15 },
    hasUpCol: true, upSameCol: true, Hup: 4.5,
    topBeamL: { enabled: true, L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
    topBeamR: { enabled: false, L: 6.0, farEnd: "rigid", secType: "H", H: 400, B: 200, tw: 8, tf: 13 },
    baseType: "story", dnSameCol: true, Hdn: 4.5, botSameTop: true
  });
  check("附录E 梁柱弹窗计算器自动由上柱/下柱/左右梁截面与跨度求得 K1/K2/μ/l0（有侧移>1、无侧移<1、非底层边柱K1=K2）",
    mkSway.K1 > 0.5 && mkSway.K2 === 10 && mkSway.mu > 1.0 && mkNoSway.mu < 1.0 &&
    Math.abs(mkStory.K1 - mkStory.K2) < 1e-3 && mkStory.mu > mkSway.mu,
    `sway(K1=${mkSway.K1},μ=${mkSway.mu},l0=${mkSway.l0}m), nosway(μ=${mkNoSway.mu}), edgeStory(K1=K2=${mkStory.K1},μ=${mkStory.mu})`);
  check("toolbox.js 钢柱支持直接输入 l0x/l0y 与点击弹出梁柱计算长度窗口",
    tbxSrc.includes('data-open-mu="x"') && tbxSrc.includes('data-open-mu="y"') &&
    tbxSrc.includes("function openMuCalcModal(") && tbxSrc.includes('tbx-mu-modal'),
    "direct l0 + modal calc");
  const htmlSimple = TB.renderCalcHtml("steel_col", defCol, "simple", false);
  const htmlDetail = TB.renderCalcHtml("steel_col", defCol, "detail", false);
  check("钢柱竖向立面 SVG 包含柱高 Hc、计算长度系数 μx/μy、柱脚与轴压比",
    svgCol.includes("钢柱计算简图") && svgCol.includes("Hc=") && svgCol.includes("μx=") && svgCol.includes("轴压比") && svgCol.includes("刚接柱脚"),
    `svgLen=${svgCol.length}`);
  check("钢柱简化版与详细版计算书完整渲染（含附录E、抗震参数与双向压弯交互）",
    htmlSimple.includes("钢柱构件结构计算书（简化版）") && htmlDetail.includes("钢柱构件结构计算书（详细版）") &&
    htmlDetail.includes("附录E") && htmlDetail.includes("双向压弯") && htmlDetail.includes("轴压比校核"),
    `simple=${htmlSimple.length}, detail=${htmlDetail.length}`);

  // 9.6 toolbox.js 集成：5 枚构件标签页、钢柱导出函数、模型导入自动分流钢柱/支撑
  check("toolbox.js 已注册「钢柱 · 压弯」标签页、calcSteelColumn 导出及钢柱/支撑自动导入分流",
    tbxSrc.includes('data-mtype="steel_col"') &&
    typeof TB.calcSteelColumn === "function" &&
    tbxSrc.includes('(info.kind === "col" || info.kind === "brace") ? "steel_col" : "steel"'),
    "toolbox steel_col wiring");
}

console.log(`\n========================================\n结果：${pass} PASS / ${fail} FAIL`);
if (fail > 0) { process.exit(1); }
