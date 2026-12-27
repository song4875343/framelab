/* FrameLab 2D/3D 多阶弹性特征值屈曲模态分析与复杂钢构稳定设计端到端验证测试
 * 覆盖：
 *   1. 2D 悬臂柱 & 两端铰接柱欧拉解析解对标（第 1、2 阶 λcr 误差 < 0.5%）
 *   2. 3D 矩形截面悬臂柱（Iz ≠ Iy）弱轴/强轴双阶屈曲对标（误差 < 0.5%）
 *   3. 含受拉构件（负特征值）结构谱移过滤与最小正特征值收敛
 *   4. 主框架 + 细弱次杆局部失稳模态自动识别（isLocal）与整体控制模态跳过（governingGlobalMode）
 *   5. P2: buckling / buckling_3d 双轴计算长度反算 + FrameDesign.runDesign 集成
 *   6. P2: 无楼层结构（两铰拱）二阶弹性法 (§5.4) 与直接分析法 (§5.5) 一致缺陷模态法 (±Δ 双向包络)
 *   7. P3: 多 ULS 组合扫描 (refMode: "all_uls")、getModeAna、renderReportHtml、FrameXara 对标及 headless.runBuckling
 * 运行：node tests/verify_buckling.mjs
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const Solver = require(path.join(ROOT, "solver.js"));
const LoadCases = require(path.join(ROOT, "load_cases.js"));
const Buckling = require(path.join(ROOT, "buckling_analysis.js"));
const SecondOrder = require(path.join(ROOT, "second_order.js"));
const EffLen = require(path.join(ROOT, "effective_length.js"));
const SteelToolbox = require(path.join(ROOT, "steel_toolbox.js"));
const Design = require(path.join(ROOT, "design.js"));
const OverallReport = require(path.join(ROOT, "overall_report.js"));
const Xara = require(path.join(ROOT, "xara.js"));
const Headless = require(path.join(ROOT, "headless.js"));

globalThis.FrameSolver = Solver;
globalThis.FrameLoadCases = LoadCases;
globalThis.FrameBuckling = Buckling;
globalThis.FrameSecondOrder = SecondOrder;
globalThis.FrameEffectiveLength = EffLen;
globalThis.FrameSteelToolbox = SteelToolbox;
globalThis.FrameDesign = Design;
globalThis.FrameOverallReport = OverallReport;
globalThis.FrameXara = Xara;
globalThis.window = globalThis;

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

function relErr(a, b) {
  return Math.abs(a - b) / Math.max(Math.abs(b), 1e-12);
}

const E_STEEL = 2.06e8; // kN/m^2
const MAT_Q355 = { label: "Q355", type: "steel", grade: "Q355", fy: 355, E: E_STEEL, nu: 0.30, rho: 7850 };

function solveCase(model, memMat, memSec, store, dim = "2d", memReleases = {}) {
  const solved = LoadCases.solveAllCases(
    (ctx) => Solver.solve(ctx),
    { model, memMat, memSec, memReleases, dim, NSUB: 1 },
    store,
    { autoSelfWeight: false }
  );
  return solved.caseAnas;
}

console.log("=== 1. 2D 欧拉柱解析解对标（悬臂柱 & 两端铰接柱） ===");
{
  const H = 6.0;
  const P = 100.0;
  const sec = { type: "rect", b: 0.10, h: 0.12 }; // 细长欧拉柱 L/h=50，剪切变形可忽略
  const I_inplane = sec.b * Math.pow(sec.h, 3) / 12; // 2D X-Z 平面绕 Y 轴弯曲 (在 FrameLab 2D 中使用 b*h^3/12)

  // 1a. 2D 悬臂柱 (底端固接, 顶端自由受竖向压载 -P)
  const cantModel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 0, y: 0, z: H, bc: {} }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: []
  };
  const mm = { 1: MAT_Q355 }, ms = { 1: sec };
  const store = LoadCases.normalizeStore({ D: { nodeLoads: { 2: { fz: -P } } } });
  const caseAnas = solveCase(cantModel, mm, ms, store, "2d");
  const resCant = Buckling.run({
    model: cantModel, dim: "2d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas,
    cfg: { numModes: 3, refMode: "single", refCaseKey: "CASE:D" }
  });
  const lam1Exact = (Math.PI * Math.PI * E_STEEL * I_inplane / (4 * H * H)) / P;
  const lam2Exact = (9 * Math.PI * Math.PI * E_STEEL * I_inplane / (4 * H * H)) / P;
  check("2D 悬臂柱求解成功", resCant && resCant.ok && resCant.modes.length >= 2,
    resCant && resCant.ok ? `modes=${resCant.modes.length}` : (resCant && resCant.error));
  if (resCant && resCant.ok && resCant.modes.length >= 2) {
    const e1 = relErr(resCant.modes[0].lambdaCr, lam1Exact);
    const e2 = relErr(resCant.modes[1].lambdaCr, lam2Exact);
    check("2D 悬臂柱第 1 阶 λ1 误差 < 0.5%", e1 < 0.005,
      `calc=${resCant.modes[0].lambdaCr.toFixed(4)}, exact=${lam1Exact.toFixed(4)}, err=${(e1 * 100).toFixed(3)}%`);
    check("2D 悬臂柱第 2 阶 λ2 误差 < 0.5%", e2 < 0.005,
      `calc=${resCant.modes[1].lambdaCr.toFixed(4)}, exact=${lam2Exact.toFixed(4)}, err=${(e2 * 100).toFixed(3)}%`);
  }

  // 1b. 2D 两端铰接柱 (底端 ux,uz 固定, 顶端 ux 固定 uz 自由)
  const pinModel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true } },
      { id: 2, x: 0, y: 0, z: H, bc: { ux: true } }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: []
  };
  const caseAnasPin = solveCase(pinModel, mm, ms, store, "2d");
  const resPin = Buckling.run({
    model: pinModel, dim: "2d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas: caseAnasPin,
    cfg: { numModes: 3, refMode: "single", refCaseKey: "CASE:D" }
  });
  const pin1Exact = (Math.PI * Math.PI * E_STEEL * I_inplane / (H * H)) / P;
  const pin2Exact = (4 * Math.PI * Math.PI * E_STEEL * I_inplane / (H * H)) / P;
  check("2D 铰接柱求解成功", resPin && resPin.ok && resPin.modes.length >= 2,
    resPin && resPin.ok ? `modes=${resPin.modes.length}` : (resPin && resPin.error));
  if (resPin && resPin.ok && resPin.modes.length >= 2) {
    const e1 = relErr(resPin.modes[0].lambdaCr, pin1Exact);
    const e2 = relErr(resPin.modes[1].lambdaCr, pin2Exact);
    check("2D 铰接柱第 1 阶 λ1 误差 < 0.5%", e1 < 0.005,
      `calc=${resPin.modes[0].lambdaCr.toFixed(4)}, exact=${pin1Exact.toFixed(4)}, err=${(e1 * 100).toFixed(3)}%`);
    check("2D 铰接柱第 2 阶 λ2 误差 < 0.5%", e2 < 0.005,
      `calc=${resPin.modes[1].lambdaCr.toFixed(4)}, exact=${pin2Exact.toFixed(4)}, err=${(e2 * 100).toFixed(3)}%`);
  }
}

console.log("\n=== 2. 3D 矩形截面悬臂柱（强弱轴双阶屈曲对标） ===");
{
  const H = 6.0;
  const P = 100.0;
  // b = 0.20, h = 0.40 => Istrong = 0.2*0.4^3/12 = 1.0667e-3, Iweak = 0.4*0.2^3/12 = 2.6667e-4 (ratio 4:1)
  const sec3D = { type: "rect", b: 0.20, h: 0.40 };
  const Istrong = sec3D.b * Math.pow(sec3D.h, 3) / 12;
  const Iweak = sec3D.h * Math.pow(sec3D.b, 3) / 12;

  const col3D = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 0, y: 0, z: H, bc: {} }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: []
  };
  const mm = { 1: MAT_Q355 }, ms = { 1: sec3D };
  const store = LoadCases.normalizeStore({ D: { nodeLoads: { 2: { fz: -P } } } });
  const caseAnas = solveCase(col3D, mm, ms, store, "3d");
  const res3D = Buckling.run({
    model: col3D, dim: "3d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas,
    cfg: { numModes: 4, refMode: "single", refCaseKey: "CASE:D" }
  });
  const weakExact = (Math.PI * Math.PI * E_STEEL * Iweak / (4 * H * H)) / P;
  const strongExact = (Math.PI * Math.PI * E_STEEL * Istrong / (4 * H * H)) / P;
  check("3D 悬臂柱求解成功", res3D && res3D.ok && res3D.is3D && res3D.modes.length >= 2,
    res3D && res3D.ok ? `modes=${res3D.modes.length}` : (res3D && res3D.error));
  if (res3D && res3D.ok && res3D.modes.length >= 2) {
    const eWeak = relErr(res3D.modes[0].lambdaCr, weakExact);
    const eStrong = relErr(res3D.modes[1].lambdaCr, strongExact);
    check("3D 悬臂柱弱轴第 1 阶 λ1 误差 < 0.5%", eWeak < 0.005,
      `calc=${res3D.modes[0].lambdaCr.toFixed(4)}, exact=${weakExact.toFixed(4)}, err=${(eWeak * 100).toFixed(3)}%, dir=${res3D.modes[0].domDir}`);
    check("3D 悬臂柱强轴第 2 阶 λ2 误差 < 0.5%", eStrong < 0.005,
      `calc=${res3D.modes[1].lambdaCr.toFixed(4)}, exact=${strongExact.toFixed(4)}, err=${(eStrong * 100).toFixed(3)}%, dir=${res3D.modes[1].domDir}`);
  }
}

console.log("\n=== 3. 含受拉构件（负特征值）结构谱移过滤验证 ===");
{
  const sec = { type: "I", h: 0.30, b: 0.15, tw: 0.008, tf: 0.012 };
  const mixModel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 3, x: 0, y: 0, z: 5, bc: {} },
      { id: 4, x: 6, y: 0, z: 5, bc: {} }
    ],
    members: [
      { id: 1, a: 1, b: 3, type: "col" },
      { id: 2, a: 2, b: 4, type: "col" },
      { id: 3, a: 3, b: 4, type: "beam" }
    ],
    areas: []
  };
  const mm = { 1: MAT_Q355, 2: MAT_Q355, 3: MAT_Q355 };
  const ms = { 1: sec, 2: sec, 3: sec };
  const store = LoadCases.normalizeStore({
    D: { nodeLoads: { 3: { fx: 80, fz: 180 }, 4: { fz: -220 } } }
  });
  const caseAnas = solveCase(mixModel, mm, ms, store, "2d");
  const resMix = Buckling.run({
    model: mixModel, dim: "2d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas,
    cfg: { numModes: 4, refMode: "single", refCaseKey: "CASE:D" }
  });
  check("含受拉构件结构求解成功且全部 λ > 0",
    resMix && resMix.ok && resMix.modes.length >= 1 && resMix.modes.every(m => m.lambdaCr > 0),
    resMix && resMix.ok ? `λ=${resMix.modes.map(m => m.lambdaCr.toFixed(2)).join(", ")}` : (resMix && resMix.error));
  if (resMix && resMix.ok && resMix.modes.length >= 2) {
    let mono = true;
    for (let i = 1; i < resMix.modes.length; i++) {
      if (resMix.modes[i].lambdaCr < resMix.modes[i - 1].lambdaCr - 1e-6) mono = false;
    }
    check("正特征值按升序排列", mono);
  }
}

console.log("\n=== 4. 局部伪失稳模态识别与自动跳过 ===");
{
  const mainSec = { type: "rect", b: 0.35, h: 0.45 };
  const slenderSec = { type: "rect", b: 0.11, h: 0.11 }; // 细弱受压次柱（1阶局部屈曲低于主框，2阶高于主框）
  const locModel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 8, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 3, x: 0, y: 0, z: 5, bc: {} },
      { id: 4, x: 8, y: 0, z: 5, bc: {} },
      { id: 5, x: 4, y: 0, z: 0, bc: { ux: true, uz: true } },
      { id: 6, x: 4, y: 0, z: 5, bc: {} }
    ],
    members: [
      { id: 1, a: 1, b: 3, type: "col" },
      { id: 2, a: 2, b: 4, type: "col" },
      { id: 3, a: 3, b: 6, type: "beam" },
      { id: 4, a: 6, b: 4, type: "beam" },
      { id: 5, a: 5, b: 6, type: "col" }
    ],
    areas: []
  };
  const mm = { 1: MAT_Q355, 2: MAT_Q355, 3: MAT_Q355, 4: MAT_Q355, 5: MAT_Q355 };
  const ms = { 1: mainSec, 2: mainSec, 3: mainSec, 4: mainSec, 5: slenderSec };
  const store = LoadCases.normalizeStore({
    D: { nodeLoads: { 3: { fz: -300 }, 4: { fz: -300 }, 6: { fz: -80 } } }
  });
  const caseAnas = solveCase(locModel, mm, ms, store, "2d");
  const resLoc = Buckling.run({
    model: locModel, dim: "2d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas,
    cfg: { numModes: 6, refMode: "single", refCaseKey: "CASE:D", localEnergyThresh: 0.65 }
  });
  check("含细弱次杆框架屈曲求解成功", resLoc && resLoc.ok && resLoc.modes.length >= 2,
    resLoc && resLoc.ok ? `modes=${resLoc.modes.length}, gov=M${resLoc.governingGlobalMode}, skipped=${JSON.stringify(resLoc.localCount)}` : (resLoc && resLoc.error));
  if (resLoc && resLoc.ok) {
    check("第 1 阶被正确识别为局部模态 (isLocal=true)", resLoc.modes[0].isLocal === true,
      `M1: λ=${resLoc.modes[0].lambdaCr.toFixed(3)}, topRatio=${(resLoc.modes[0].energyConcentration * 100).toFixed(1)}%, topMem=M${resLoc.modes[0].domMemberId}`);
    check("governingGlobalMode 自动跳过局部模态", resLoc.governingGlobalMode > 1,
      `governingGlobalMode=M${resLoc.governingGlobalMode}, λ_gov=${resLoc.modes[resLoc.governingGlobalMode - 1].lambdaCr.toFixed(3)}`);
  }
}

console.log("\n=== 5. P2: 3D 框架 buckling_3d 双轴计算长度反算 + FrameDesign.runDesign ===");
{
  const colSec = { type: "I", h: 0.35, b: 0.25, tw: 0.010, tf: 0.014 };
  const beamSec = { type: "I", h: 0.40, b: 0.20, tw: 0.008, tf: 0.012 };
  const frame3D = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 3, x: 6, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 4, x: 0, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 5, x: 0, y: 0, z: 4.5, bc: {} },
      { id: 6, x: 6, y: 0, z: 4.5, bc: {} },
      { id: 7, x: 6, y: 5, z: 4.5, bc: {} },
      { id: 8, x: 0, y: 5, z: 4.5, bc: {} }
    ],
    members: [
      { id: 1, a: 1, b: 5, type: "col" },
      { id: 2, a: 2, b: 6, type: "col" },
      { id: 3, a: 3, b: 7, type: "col" },
      { id: 4, a: 4, b: 8, type: "col" },
      { id: 5, a: 5, b: 6, type: "beam" },
      { id: 6, a: 6, b: 7, type: "beam" },
      { id: 7, a: 7, b: 8, type: "beam" },
      { id: 8, a: 8, b: 5, type: "beam" }
    ],
    areas: []
  };
  const mm = {}, ms = {};
  for (let id = 1; id <= 8; id++) {
    mm[id] = MAT_Q355;
    ms[id] = id <= 4 ? colSec : beamSec;
  }
  const store = LoadCases.normalizeStore({
    D: { nodeLoads: { 5: { fz: -250 }, 6: { fz: -250 }, 7: { fz: -250 }, 8: { fz: -250 } } }
  });
  const caseAnas = solveCase(frame3D, mm, ms, store, "3d");
  const bRes3D = Buckling.run({
    model: frame3D, dim: "3d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas,
    cfg: { numModes: 6, refMode: "single", refCaseKey: "CASE:D" }
  });
  check("3D 钢框架屈曲模态求解成功", bRes3D && bRes3D.ok && bRes3D.modes.length >= 2,
    bRes3D && bRes3D.ok ? `λ1=${bRes3D.governingLambdaCr.toFixed(3)}, gov=M${bRes3D.governingGlobalMode}` : (bRes3D && bRes3D.error));

  const bkCache = EffLen.computeBucklingEffectiveLengthsFromRes(frame3D, mm, ms, bRes3D.refAxialByMember, bRes3D, { dim: "3d" });
  check("computeBucklingEffectiveLengthsFromRes 返回 3D 双轴 muX/muY",
    !!(bkCache && bkCache.ok && bkCache.is3D && bkCache.muByMember && bkCache.muByMember[1] && bkCache.muByMember[1].muX > 0 && bkCache.muByMember[1].muY > 0),
    bkCache && bkCache.muByMember && bkCache.muByMember[1]
      ? `M1: μx=${bkCache.muByMember[1].muX.toFixed(3)}, μy=${bkCache.muByMember[1].muY.toFixed(3)}` : "none");

  const combos = [{ id: "ULS-1", category: "ULS", formula: "1.3D", factors: { D: 1.3 }, enabled: true }];
  const dRes = Design.runDesign({
    model: frame3D, dim: "3d",
    memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas, combos, ana: caseAnas.D,
    codeSteel: "GB50017",
    inPlaneMethod: "buckling",
    outPlaneMethod: "buckling_3d",
    buckleRes: bRes3D
  });
  const col1 = dRes && dRes.members && dRes.members[1];
  check("FrameDesign.runDesign 激活 buckling + buckling_3d 双轴反算",
    !!(col1 && col1.effLen && col1.effLen.inPlaneMethod === "buckling" && col1.effLen.outPlaneMethod === "buckling_3d" && !col1.effLen.outPlaneFallback),
    col1 && col1.effLen ? `in=${col1.effLen.inPlaneMethod} (μx=${col1.effLen.muX?.toFixed(2)}), out=${col1.effLen.outPlaneMethod} (μy=${col1.effLen.muY?.toFixed(2)}), fallback=${!!col1.effLen.outPlaneFallback}` : "missing");
}

console.log("\n=== 6. P2: 无楼层两铰拱一致缺陷模态法 (±Δ 双向包络) ===");
{
  const sec = { type: "rect", b: 0.25, h: 0.35 };
  const nSeg = 8, Lspan = 24.0, rise = 4.0;
  const nodes = [], members = [], nodeLoads = {};
  for (let i = 0; i <= nSeg; i++) {
    const x = (Lspan * i) / nSeg;
    const t = (x - Lspan / 2) / (Lspan / 2);
    const z = rise * (1 - t * t);
    nodes.push({ id: i + 1, x, y: 0, z, bc: (i === 0 || i === nSeg) ? { ux: true, uz: true } : {} });
    if (i > 0 && i < nSeg) {
      nodeLoads[i + 1] = { fz: -120 };
    }
  }
  const mm = {}, ms = {};
  for (let i = 1; i <= nSeg; i++) {
    members.push({ id: i, a: i, b: i + 1, type: "beam" });
    mm[i] = MAT_Q355;
    ms[i] = sec;
  }
  const archModel = { nodes, members, areas: [] };
  const store = LoadCases.normalizeStore({ D: { nodeLoads } });
  const caseAnas = solveCase(archModel, mm, ms, store, "2d");
  const bArch = Buckling.run({
    model: archModel, dim: "2d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas,
    cfg: { numModes: 4, refMode: "single", refCaseKey: "CASE:D" }
  });
  check("两铰拱屈曲模态求解成功", bArch && bArch.ok && bArch.governingLambdaCr > 0,
    bArch && bArch.ok ? `λ1=${bArch.governingLambdaCr.toFixed(3)}, gov=M${bArch.governingGlobalMode}` : (bArch && bArch.error));

  const combos = [{ id: "ULS-1", category: "ULS", formula: "1.3D", factors: { D: 1.3 }, enabled: true }];
  const soRes = SecondOrder.solveCombos(
    (ctx) => Solver.solve(ctx),
    { model: archModel, memMat: mm, memSec: ms, dim: "2d", NSUB: 1 },
    store, combos, {
      mode: "second_order_elastic",
      buckleRes: bArch,
      imperfectionMode: "buckling_mode",
      imperfectionBase: "L_300",
      imperfectionBidirectional: true
    }
  );
  const daRes = SecondOrder.solveCombos(
    (ctx) => Solver.solve(ctx),
    { model: archModel, memMat: mm, memSec: ms, dim: "2d", NSUB: 1 },
    store, combos, {
      mode: "direct_elastic",
      eiFactor: 0.80,
      eaFactor: 0.80,
      buckleRes: bArch,
      imperfectionMode: "buckling_mode",
      imperfectionBase: "L_300",
      imperfectionBidirectional: true
    }
  );
  const soS = soRes && soRes.summary;
  const daS = daRes && daRes.summary;
  const soA1 = soRes && soRes.comboAnas && soRes.comboAnas["ULS-1_B1_pos"];
  const daA1 = daRes && daRes.comboAnas && daRes.comboAnas["ULS-1_B1_pos"];
  check("§5.4 二阶弹性法启用一致缺陷模态 (±Δ) 成功",
    !!(soRes && soRes.ok && soS && soS.imperfectionSource === "buckling_mode" && soS.imperfectionAmp > 0.05 && soS.maxNotional === 0 && soS.allConverged),
    soS ? `source=${soS.imperfectionSource}, Δ=${(soS.imperfectionAmp * 1000).toFixed(1)}mm, base=${soS.imperfectionBaseLabel}, runs=${soS.runCount}, maxAmp=${soS.maxAmpRatio.toFixed(4)}` : "missing");
  check("§5.5 直接分析法 DAM-E 一致缺陷模态 + 0.80 刚度折减成功",
    !!(daRes && daRes.ok && daS && daS.imperfectionSource === "buckling_mode" && daS.eiFactor === 0.8 && daS.allConverged),
    daS ? `eiFactor=${daS.eiFactor}, maxAmp=${daS.maxAmpRatio.toFixed(4)}, maxDisp=${(daA1 ? daA1.res.maxDisp * 1000 : 0).toFixed(2)}mm` : "missing");
  if (soA1 && daA1 && soA1.res && daA1.res) {
    check("DAM-E (0.80 刚度折减) 变形大于二阶弹性法 (1.0 刚度)", daA1.res.maxDisp > soA1.res.maxDisp,
      `DAM-E=${(daA1.res.maxDisp * 1000).toFixed(2)}mm > SO=${(soA1.res.maxDisp * 1000).toFixed(2)}mm`);
  }
}

console.log("\n=== 7. P3: 多 ULS 组合扫描、视口模态、报告渲染、Xara 对标与 Headless API ===");
{
  const H = 6.0;
  const sec = { type: "rect", b: 0.20, h: 0.30 };
  const colModel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 0, y: 0, z: H, bc: {} }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: []
  };
  const mm = { 1: MAT_Q355 }, ms = { 1: sec };
  const store = LoadCases.normalizeStore({
    D: { nodeLoads: { 2: { fz: -100 } } },
    L: { nodeLoads: { 2: { fz: -80 } } }
  });
  const caseAnas = solveCase(colModel, mm, ms, store, "2d");
  const combos = [
    { id: "ULS-D", category: "ULS", formula: "1.3D", factors: { D: 1.3 }, enabled: true },
    { id: "ULS-DL", category: "ULS", formula: "1.3D+1.5L", factors: { D: 1.3, L: 1.5 }, enabled: true }
  ];
  const scanRes = Buckling.run({
    model: colModel, dim: "2d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas, combos,
    cfg: { numModes: 3, refMode: "all_uls" }
  });
  check("all_uls 多组合扫描自动锁定最不利组合 ULS-DL",
    !!(scanRes && scanRes.ok && scanRes.refCaseKey === "COMBO:ULS-DL" && scanRes.comboScanSummary && scanRes.comboScanSummary.length === 2),
    scanRes ? `refCase=${scanRes.refCaseKey}, scanned=${scanRes.comboScanSummary ? scanRes.comboScanSummary.length : 0}, λ1=${scanRes.governingLambdaCr?.toFixed(3)}` : "failed");

  const modeAna = Buckling.getModeAna(scanRes, 1);
  check("getModeAna 返回可渲染模态对象", !!(modeAna && modeAna.ok && modeAna.u && modeAna.u.length > 0),
    modeAna && modeAna.res ? `maxDisp=${modeAna.res.maxDisp.toFixed(3)}` : "missing");

  const html = Buckling.renderReportHtml(scanRes, { isLight: true, interactive: true });
  check("renderReportHtml 生成完整屈曲报告 HTML", typeof html === "string" && html.length > 500 && html.includes("bk-preview-btn"),
    `len=${html ? html.length : 0}`);

  const pyScript = Xara.buildBucklingScript({ model: colModel, memMat: mm, memSec: ms, dim: "2d", ana: caseAnas.D }, { numModes: 3 });
  check("FrameXara.buildBucklingScript 生成含 __FRAMELAB_BUCKLE_JSON__ 标记的脚本",
    typeof pyScript === "string" && pyScript.includes("__FRAMELAB_BUCKLE_JSON__"),
    `len=${pyScript ? pyScript.length : 0}`);

  const cmp = Xara.compareBuckling(scanRes, { lambdas: scanRes.modes.map(m => m.lambdaCr * 1.002) });
  check("FrameXara.compareBuckling 交叉印证计算正常", !!(cmp && cmp.rows && cmp.rows.length === 3 && cmp.maxErrPct < 1.0),
    cmp ? `rows=${cmp.rows.length}, maxErrPct=${cmp.maxErrPct.toFixed(3)}%` : "missing");

  const hlRes = Headless.runBuckling({
    model: colModel, dim: "2d", memMat: mm, memSec: ms,
    loadCaseStore: store, caseAnas
  }, { numModes: 2, refMode: "single", refCaseKey: "CASE:D" });
  check("headless.runBuckling 正常调用", !!(hlRes && hlRes.ok && hlRes.modes.length === 2),
    hlRes && hlRes.ok ? `λ1=${hlRes.governingLambdaCr.toFixed(3)}` : (hlRes && hlRes.error));
}

console.log(`\n=== 汇总：PASS ${pass} / FAIL ${fail} ===`);
if (fail > 0) process.exit(1);
