/* FrameLab Rust faer WASM 双求解器与三步安全优化综合验收测试
 * 运行：node tests/verify_wasm_solver.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

for (const rel of [
  "load_cases.js", "faer_wasm/framelab_faer_wasm.b64.js", "solver_wasm.js", "solver.js", "column_pmm.js", "steel_toolbox.js",
  "design.js", "response_spectrum.js", "overall_report.js", "yjk_model.js"
]) {
  (0, eval)(readFileSync(path.join(ROOT, rel), "utf8"));
}

const {
  FrameYJK, FrameSolver, FrameSolverWasm, FrameLoadCases, FrameOverallReport, FrameResponseSpectrum
} = globalThis;

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}
function nowMs() { return Number(process.hrtime.bigint()) / 1e6; }
function memMB() {
  const m = process.memoryUsage();
  return { heap: (m.heapUsed / 1048576).toFixed(1), rss: (m.rss / 1048576).toFixed(1) };
}

console.log("=== 1. 默认引擎与 WASM 就绪检查 ===");
check("默认求解引擎为 faer_wasm", FrameSolver.getSolverEngine() === "faer_wasm", FrameSolver.getSolverEngine());
check("FrameSolverWasm 已自动就绪", FrameSolverWasm.isReady() === true, JSON.stringify(FrameSolverWasm.getStatus()));

console.log("\n=== 2. 6层框剪（含刚性板主从消元）JS vs faer WASM 双引擎数值对账 ===");
const proj6 = FrameYJK.createDefaultProject({
  xSpacings: [6, 6, 6], ySpacings: [6, 6], stories: 6,
  firstHeight: 4.2, typicalHeight: 3.3, slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay"
});
(proj6.storyInstances || proj6.stories || []).forEach(st => { st.diaphragm = "rigid"; });
const sfs6 = proj6.stdFloors || proj6.standardFloors || proj6.floors;
for (const sf of sfs6) {
  const n0 = sf.nodes.find(n => Math.abs(n.x - 6) < 1e-3 && Math.abs(n.y - 0) < 1e-3);
  const n1 = sf.nodes.find(n => Math.abs(n.x - 6) < 1e-3 && Math.abs(n.y - 6) < 1e-3);
  const n2 = sf.nodes.find(n => Math.abs(n.x - 12) < 1e-3 && Math.abs(n.y - 6) < 1e-3);
  if (n0 && n1) FrameYJK.addStdWall(sf, n0.id, n1.id, { t: 0.25, mat: { label: "C35", E: 3.15e7, nu: 0.2 } });
  if (n1 && n2) FrameYJK.addStdWall(sf, n1.id, n2.id, { t: 0.25, mat: { label: "C35", E: 3.15e7, nu: 0.2 } });
}
const comp6 = FrameYJK.compile(proj6);
const ctx6 = {
  model: comp6.model, NSUB: 1, AMESH: 1, HMAX: 1.5,
  memMat: comp6.memMat, memSec: comp6.memSec, memStiff: comp6.memStiff,
  memReleases: comp6.memReleases || {}, memEcc: comp6.memEcc || {}, memDiv: comp6.memDiv || {},
  areaMat: comp6.areaMat || {}, areaSec: comp6.areaSec || {}, areaDiv: comp6.areaDiv || {}
};

// 2a. JS Skyline
FrameSolver.setSolverEngine("js_skyline");
FrameSolver.clearFactorCache();
const solJS = FrameLoadCases.solveAllCases(FrameSolver.solve, ctx6, comp6.loadCaseStore, { autoSelfWeight: true, solverMod: FrameSolver });
const engJS = FrameSolver.getLastUsedEngine();
const cfg6 = FrameOverallReport.defaultConfig();
cfg6.seismicIntensity = "8(0.20g)"; cfg6.eigenCount = 9; cfg6.spectrumMethod = "CQC";
const rsJS = FrameResponseSpectrum.run({
  solver: FrameSolver, solverCtx: ctx6, model: comp6.model,
  memMat: comp6.memMat, memSec: comp6.memSec, memStiff: comp6.memStiff,
  areaMat: comp6.areaMat || {}, areaSec: comp6.areaSec || {},
  memDiv: comp6.memDiv || {}, areaDiv: comp6.areaDiv || {},
  loadCaseStore: comp6.loadCaseStore, overallCfg: cfg6, method: "CQC", seismicLevel: "frequent", numModes: 9,
  NSUB: 1, AMESH: 1, HMAX: 1.5
});

// 2b. faer WASM
FrameSolver.setSolverEngine("faer_wasm");
FrameSolver.clearFactorCache();
const solWasm = FrameLoadCases.solveAllCases(FrameSolver.solve, ctx6, comp6.loadCaseStore, { autoSelfWeight: true, solverMod: FrameSolver });
const engWasm = FrameSolver.getLastUsedEngine();
const rsWasm = FrameResponseSpectrum.run({
  solver: FrameSolver, solverCtx: ctx6, model: comp6.model,
  memMat: comp6.memMat, memSec: comp6.memSec, memStiff: comp6.memStiff,
  areaMat: comp6.areaMat || {}, areaSec: comp6.areaSec || {},
  memDiv: comp6.memDiv || {}, areaDiv: comp6.areaDiv || {},
  loadCaseStore: comp6.loadCaseStore, overallCfg: cfg6, method: "CQC", seismicLevel: "frequent", numModes: 9,
  NSUB: 1, AMESH: 1, HMAX: 1.5
});

check("JS 模式实际走 js_skyline", engJS === "js_skyline", engJS);
check("WASM 模式实际走 faer_wasm", engWasm === "faer_wasm", engWasm);

const uJS = solJS.caseAnas.D.u, uW = solWasm.caseAnas.D.u;
let maxU = 0, maxDiff = 0;
for (let i = 0; i < uJS.length; i++) {
  maxU = Math.max(maxU, Math.abs(uJS[i]));
  maxDiff = Math.max(maxDiff, Math.abs(uJS[i] - uW[i]));
}
const relErrU = maxDiff / Math.max(maxU, 1e-12);
check("静力 D 位移全自由度相对误差 < 1e-8", relErrU < 1e-8, `relErr=${relErrU.toExponential(2)}`);

const rErrZ = Math.abs(solJS.caseAnas.D.reactions.rz - solWasm.caseAnas.D.reactions.rz) / Math.max(Math.abs(solJS.caseAnas.D.reactions.rz), 1);
check("支座竖向总反力 ΣRz 相对误差 < 1e-8", rErrZ < 1e-8, `relErr=${rErrZ.toExponential(2)}`);

const t1Err = Math.abs(rsJS.modes[0].T - rsWasm.modes[0].T) / rsJS.modes[0].T;
const t2Err = Math.abs(rsJS.modes[1].T - rsWasm.modes[1].T) / rsJS.modes[1].T;
const t3Err = Math.abs(rsJS.modes[2].T - rsWasm.modes[2].T) / rsJS.modes[2].T;
check("前三阶自振周期 T1/T2/T3 误差 < 1e-6", Math.max(t1Err, t2Err, t3Err) < 1e-6,
  `T1=${rsWasm.modes[0].T.toFixed(4)}s, maxRelErr=${Math.max(t1Err,t2Err,t3Err).toExponential(2)}`);

console.log("\n=== 3. 33层百米全剪力墙 (HMAX=1.0m, 89,760 DOF) faer WASM 全流程实测 ===");
const xSpacings = [4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0];
const ySpacings = [3.75, 3.75, 3.75, 3.75];
const proj33 = FrameYJK.createDefaultProject({
  xSpacings, ySpacings, stories: 33,
  firstHeight: 4.2, typicalHeight: 3.0, slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay"
});
(proj33.storyInstances || proj33.stories || []).forEach(st => { st.diaphragm = "rigid"; });
const sfs33 = proj33.stdFloors || proj33.standardFloors || proj33.floors;
const xs = [0]; xSpacings.forEach(s => xs.push(xs[xs.length-1] + s));
const ys = [0]; ySpacings.forEach(s => ys.push(ys[ys.length-1] + s));
const wallPairs = [];
for (const ix of [0, 3, 6, 9]) wallPairs.push([ix, 0, ix, 1], [ix, 1, ix, 2], [ix, 3, ix, 4]);
wallPairs.push([4, 1, 4, 2], [4, 2, 4, 3], [5, 1, 5, 2], [5, 2, 5, 3], [4, 1, 5, 1], [4, 3, 5, 3]);
for (const [x1, y1, x2, y2] of [
  [0, 0, 1, 0], [2, 0, 3, 0], [6, 0, 7, 0], [8, 0, 9, 0],
  [0, 4, 1, 4], [2, 4, 3, 4], [6, 4, 7, 4], [8, 4, 9, 4],
  [1, 2, 2, 2], [2, 2, 3, 2], [6, 2, 7, 2], [7, 2, 8, 2],
  [1, 1, 1, 2], [2, 3, 2, 4], [7, 1, 7, 2], [8, 3, 8, 4]
]) wallPairs.push([x1, y1, x2, y2]);

for (const sf of sfs33) {
  const nodeAt = (ix, iy) => sf.nodes.find(n => Math.abs(n.x - xs[ix]) < 1e-3 && Math.abs(n.y - ys[iy]) < 1e-3);
  for (const [x1, y1, x2, y2] of wallPairs) {
    const na = nodeAt(x1, y1), nb = nodeAt(x2, y2);
    if (na && nb) FrameYJK.addStdWall(sf, na.id, nb.id, { t: 0.25, mat: { label: "C40", E: 3.25e7, nu: 0.2 } });
  }
  const wallNodeIds = new Set();
  sf.walls.forEach(w => { wallNodeIds.add(w.a); wallNodeIds.add(w.b); });
  sf.columns = sf.columns.filter(c => !wallNodeIds.has(c.nodeId));
}

const comp33 = FrameYJK.compile(proj33);
const ctx33 = {
  model: comp33.model, NSUB: 1, AMESH: 1, HMAX: 1.0,
  memMat: comp33.memMat, memSec: comp33.memSec, memStiff: comp33.memStiff,
  memReleases: comp33.memReleases || {}, memEcc: comp33.memEcc || {}, memDiv: comp33.memDiv || {},
  areaMat: comp33.areaMat || {}, areaSec: comp33.areaSec || {}, areaDiv: comp33.areaDiv || {}
};

FrameSolver.setSolverEngine("faer_wasm");
FrameSolver.clearFactorCache();

const tS0 = nowMs();
const sol33 = FrameLoadCases.solveAllCases(FrameSolver.solve, ctx33, comp33.loadCaseStore, { autoSelfWeight: true, solverMod: FrameSolver });
const msStatic33 = nowMs() - tS0;
const mS = memMB();

const cfg33 = FrameOverallReport.defaultConfig();
cfg33.seismicIntensity = "8(0.20g)"; cfg33.eigenCount = 15; cfg33.spectrumMethod = "CQC";
const tR0 = nowMs();
const rs33 = FrameResponseSpectrum.run({
  solver: FrameSolver, solverCtx: ctx33, model: comp33.model,
  memMat: comp33.memMat, memSec: comp33.memSec, memStiff: comp33.memStiff,
  areaMat: comp33.areaMat || {}, areaSec: comp33.areaSec || {},
  memDiv: comp33.memDiv || {}, areaDiv: comp33.areaDiv || {},
  loadCaseStore: comp33.loadCaseStore, overallCfg: cfg33, method: "CQC", seismicLevel: "frequent", numModes: 15,
  NSUB: 1, AMESH: 1, HMAX: 1.0
});
const msRs33 = nowMs() - tR0;
const mR = memMB();

const totalSec = (msStatic33 + msRs33) / 1000;
console.log(`  33F (HMAX=1.0m) 静力=${(msStatic33/1000).toFixed(2)}s (RSS=${mS.rss}MB), 15阶CQC=${(msRs33/1000).toFixed(2)}s (RSS=${mR.rss}MB), 总计=${totalSec.toFixed(2)}s`);
console.log(`  前三阶周期: T1=${rs33.modes[0].T.toFixed(3)}s, T2=${rs33.modes[1].T.toFixed(3)}s, T3=${rs33.modes[2].T.toFixed(3)}s`);

check("33F 1.0m 静力 + 15阶CQC 全部成功且总耗时 < 45s", sol33 && rs33 && rs33.ok && totalSec < 45, `${totalSec.toFixed(2)}s`);
check("33F 1.0m 峰值 RSS 内存 < 1800MB", Math.max(Number(mS.rss), Number(mR.rss)) < 1800, `peakRSS=${Math.max(Number(mS.rss), Number(mR.rss)).toFixed(1)}MB`);

FrameSolver.clearFactorCache();
console.log(`\n汇总：${nPass} PASS, ${nFail} FAIL`);
process.exit(nFail > 0 ? 1 : 0);
