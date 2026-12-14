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

  // 检查 Xara 脚本生成兼容 box / pipe
  const xaraScript = Xara.buildScriptTrue3D({
    ...baseState, D: { dim: "3d", NSUB: 1 }, model, memMat, memSec
  });
  const xTxt = typeof xaraScript === "string" ? xaraScript : (xaraScript && (xaraScript.script || xaraScript.code || JSON.stringify(xaraScript))) || "";
  check("Xara/OpenSees 脚本生成支持 box 与 pipe 截面", xTxt.length > 200 && !xTxt.includes("NaN"), `len=${xTxt.length}`);
}

console.log(`\n========================================\n结果：${pass} PASS / ${fail} FAIL`);
if (fail > 0) { process.exit(1); }
