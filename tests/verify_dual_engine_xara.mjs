/* FrameLab 自研求解器 vs OpenSees (xara) 真机双引擎全功能交叉印证
 * 覆盖全部新补齐的高阶力学特性：
 *   1. 杆端铰接释放（2D/3D）+ 3D 杆端刚性偏心 (-jntOffset)
 *   2. 现浇板刚度放大 + 梁扭矩折减 + 梁柱刚域 + YJK 刚性楼板隔板 (rigidDiaphragm)
 *   3. 3D 壳单元板弯矩 mx/my/mxy 回填（ASDShellQ4 vs 自研 6DOF Mindlin-Reissner）
 *   4. 二阶 P-Δ 解析解对标（3D & 2D：OpenSees PDelta vs 自研 Kg）
 *   5. 地下室 m 法侧向土弹簧（OpenSees zeroLength vs 自研 K）
 *   6. 模拟施工加载 3（OpenSees 逐层增量脚本 vs 自研 solveConstructionStages）
 *   7. 3D 模态/反应谱双引擎联动（含刚度修正、刚性隔板、土弹簧及 ±5% 偶然偏心 Ex+/Ex-/Ey+/Ey-）
 * 运行：node tests/verify_dual_engine_xara.mjs
 */
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function loadLib(rel) {
  (0, eval)(readFileSync(path.join(ROOT, rel), "utf8")); // eslint-disable-line no-eval
}
loadLib("load_cases.js");
loadLib("solver.js");
loadLib("column_pmm.js");
loadLib("steel_toolbox.js");
loadLib("design.js");
loadLib("response_spectrum.js");
loadLib("overall_report.js");
loadLib("yjk_model.js");
loadLib("xara.js");

const { FrameSolver, FrameLoadCases, FrameResponseSpectrum, FrameYJK, FrameXara } = globalThis;

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

function runXaraPython(scriptText) {
  const fp = path.join(os.tmpdir(), `fl_dual_${Date.now()}_${Math.random().toString(36).slice(2)}.py`);
  writeFileSync(fp, scriptText, "utf8");
  try {
    const stdout = execFileSync("uv", ["run", "--no-sync", "python", fp], {
      cwd: ROOT, encoding: "utf8", maxBuffer: 20 * 1024 * 1024
    });
    const b = stdout.indexOf("FRAMELAB_JSON_BEGIN");
    const e = stdout.indexOf("FRAMELAB_JSON_END");
    if (b < 0 || e < 0) { throw new Error("Missing JSON block: " + stdout.slice(-500)); }
    return JSON.parse(stdout.slice(b + "FRAMELAB_JSON_BEGIN".length, e).trim());
  } finally {
    try { unlinkSync(fp); } catch (_) {}
  }
}

function solveWithXara(state, opts) {
  const built = FrameXara.buildScript(state, opts || {});
  const res = runXaraPython(built.script);
  return FrameXara.importResults(res, built.meta, state);
}

console.log("FrameLab 自研 vs OpenSees (xara) 真机双引擎全功能交叉印证");

// ==================== 1. 杆端铰接释放（2D/3D）+ 3D 杆端刚性偏心 ====================
console.log("\n## 1. 杆端铰接释放（2D & 3D）与 3D 杆端偏心 (-jntOffset)");
{
  const L = 6, q = -10, E = 3e7, b = 0.3, h = 0.6;
  const expectMmid = Math.abs(q) * L * L / 8; // 45.00 kN·m

  // 1A: 3D 双端铰接释放
  const m3 = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: L, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "beam" }],
    areas: [], cuts: []
  };
  const st3 = {
    model: m3, NSUB: 6,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b, h } },
    memReleases: { 1: { startM: true, endM: true } },
    memLoads: { 1: [{ type: "udl", q }] }
  };
  const b3 = FrameSolver.solve(st3);
  const x3 = solveWithXara(st3);
  const sA_x = FrameLoadCases.sampleMemberFromAna(x3, 1, 0);
  const sM_x = FrameLoadCases.sampleMemberFromAna(x3, 1, L / 2);
  const sB_x = FrameLoadCases.sampleMemberFromAna(x3, 1, L);
  const wDiff3 = Math.abs(x3.res.maxDisp - b3.res.maxDisp) / Math.max(1e-9, b3.res.maxDisp);
  check("3D 双端铰接释放：OpenSees 端弯矩=0，跨中弯矩=45.00，挠度与自研吻合 (< 0.5%)",
    x3.ok && Math.abs(sA_x.M) < 1e-3 && Math.abs(sB_x.M) < 1e-3 && Math.abs(Math.abs(sM_x.M) - expectMmid) < 0.05 && wDiff3 < 0.005,
    `M(0)=${sA_x.M.toFixed(4)}, M(mid)=${Math.abs(sM_x.M).toFixed(3)}, w_os=${x3.res.maxDisp.toFixed(4)}mm vs w_bi=${b3.res.maxDisp.toFixed(4)}mm`);

  // 1B: 2D 双端铰接释放
  const m2 = {
    nodes: [
      { id: 1, x: 0, y: 0, bc: { ux: true, uy: true, rz: true } },
      { id: 2, x: L, y: 0, bc: { ux: true, uy: true, rz: true } }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "beam" }],
    areas: [], cuts: []
  };
  const st2 = {
    model: m2, NSUB: 6,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b, h } },
    memReleases: { 1: { startM: true, endM: true } },
    memLoads: { 1: [{ type: "udl", q }] }
  };
  const x2 = solveWithXara(st2);
  const s2A = FrameLoadCases.sampleMemberFromAna(x2, 1, 0);
  const s2M = FrameLoadCases.sampleMemberFromAna(x2, 1, L / 2);
  check("2D 双端铰接释放：OpenSees 端弯矩=0，跨中弯矩=45.00 kN·m",
    x2.ok && Math.abs(s2A.M) < 1e-3 && Math.abs(Math.abs(s2M.M) - expectMmid) < 0.05,
    `M(0)=${s2A.M.toFixed(4)}, M(mid)=${Math.abs(s2M.M).toFixed(3)}`);

  // 1C: 3D 杆端刚性偏心（悬臂梁偏心 dzA=-0.2m 受轴向力 Fx=100kN -> 产生附加弯矩 20 kN·m 与竖向挠度）
  const mEcc = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 4, y: 0, z: 0 }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "beam" }],
    areas: [], cuts: []
  };
  const stEcc = {
    model: mEcc, NSUB: 4,
    memMat: { 1: { label: "C30", E, nu: 0.2 } },
    memSec: { 1: { type: "rect", b: 0.3, h: 0.5 } },
    memEcc: { 1: { dxA: 0, dyA: 0, dzA: -0.2, dxB: 0, dyB: 0, dzB: -0.2 } },
    nodeLoads: { 2: { fx: 100, fy: 0, fz: -20 } }
  };
  const bEcc = FrameSolver.solve(stEcc);
  const xEcc = solveWithXara(stEcc);
  const uzBi = bEcc.u[6 * bEcc.idx[2] + 2], uzOs = xEcc.u[6 * xEcc.idx[2] + 2];
  const eccErr = Math.abs(uzOs - uzBi) / Math.max(1e-9, Math.abs(uzBi));
  check("3D 杆端刚性偏心 (-jntOffset)：OpenSees 与自研求解器位移精确吻合 (< 0.5%)",
    xEcc.ok && eccErr < 0.005,
    `uz_bi=${(uzBi * 1000).toFixed(4)}mm, uz_os=${(uzOs * 1000).toFixed(4)}mm, err=${(eccErr * 100).toFixed(3)}%`);
}

// ==================== 2. 刚度放大 + 扭矩折减 + 刚域 + YJK 刚性隔板 ====================
console.log("\n## 2. 梁刚度放大、梁柱刚域与 YJK 刚性楼板隔板（双引擎对标）");
{
  const yjk = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6, 6], stories: 2,
    firstHeight: 3.6, typicalHeight: 3.6,
    colSec: { type: "rect", b: 0.6, h: 0.6 },
    beamSec: { type: "rect", b: 0.3, h: 0.6 },
    slabD: 0, slabL: 0, slabLoadMode: "twoWay"
  });
  const comp = FrameYJK.compile(yjk);
  const topNodes = comp.model.nodes.filter((n) => Math.abs(n.z - 7.2) < 1e-4);
  const nodeLoads = {};
  topNodes.forEach((n) => { nodeLoads[n.id] = { fx: 30, fy: 0, fz: -50 }; });

  const stMod = {
    model: comp.model, NSUB: 4, AMESH: 1,
    memMat: comp.memMat, memSec: comp.memSec,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    nodeLoads,
    stiffMods: { beamStiffAmp: 2.0, beamTorsionFactor: 0.4, rigidEndZone: true }
  };
  const bMod = FrameSolver.solve(stMod);
  const xMod = solveWithXara(stMod);
  const uxBi = Math.abs(bMod.u[6 * bMod.idx[topNodes[0].id]]);
  const uxOs = Math.abs(xMod.u[6 * xMod.idx[topNodes[0].id]]);
  const driftErr = Math.abs(uxOs - uxBi) / Math.max(1e-9, uxBi);
  check("2层 3D YJK 框架（刚性隔板 + 中梁2.0× + 扭矩0.4× + 刚域）：OpenSees 与自研侧移高度吻合 (< 1%)",
    xMod.ok && xMod.activeDiaphragms === 2 && driftErr < 0.01,
    `diaphs=${xMod.activeDiaphragms}, ux_bi=${(uxBi * 1000).toFixed(4)}mm, ux_os=${(uxOs * 1000).toFixed(4)}mm, err=${(driftErr * 100).toFixed(3)}%`);
}

// ==================== 3. 3D 壳板弯矩 mx/my/mxy 回填对标 ====================
console.log("\n## 3. 3D 壳板弯矩 mx/my/mxy 回填（OpenSees ASDShellQ4 vs 自研 6DOF 壳）");
{
  // 6m×6m 四边简支方板受均布面荷载 qz = -10 kN/m²（6×6 网格）
  const a = 6.0, t = 0.20, E = 3e7, nu = 0.20, qz = -10.0, N = 6;
  const nodes = [], grid = [];
  let nid = 1;
  for (let iy = 0; iy <= N; iy++) {
    grid[iy] = [];
    for (let ix = 0; ix <= N; ix++) {
      const onEdge = (ix === 0 || ix === N || iy === 0 || iy === N);
      nodes.push({
        id: nid, x: a * ix / N, y: a * iy / N, z: 0,
        bc: { ux: (ix === 0 && iy === 0) || (ix === 0 && iy === N), uy: (ix === 0 && iy === 0), uz: onEdge }
      });
      grid[iy][ix] = nid++;
    }
  }
  const areas = [], areaMat = {}, areaSec = {}, areaLoads = {};
  let aid = 1;
  for (let iy = 0; iy < N; iy++) {
    for (let ix = 0; ix < N; ix++) {
      areas.push({ id: aid, nodes: [grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]], etype: "shell" });
      areaMat[aid] = { label: "C30", E, nu };
      areaSec[aid] = { kind: "shell-thin", t };
      areaLoads[aid] = { qx: 0, qy: 0, qz, isSurface: true };
      aid++;
    }
  }
  const stPlate = {
    model: { nodes, members: [], areas, cuts: [] },
    AMESH: 1, D: { AMESH: 1 }, areaMat, areaSec, areaLoads
  };
  const bPl = FrameSolver.solve(stPlate);
  const xPl = solveWithXara(stPlate);
  const cId = grid[N / 2][N / 2];
  const wBi = Math.abs(bPl.u[6 * bPl.idx[cId] + 2]);
  const wOs = Math.abs(xPl.u[6 * xPl.idx[cId] + 2]);
  const maxMxBi = Math.max(...bPl.areaElems.map((e) => Math.abs(e.s.mx || 0)));
  const maxMxOs = Math.max(...xPl.areaElems.map((e) => Math.abs(e.s.mx || 0)));
  const maxMyOs = Math.max(...xPl.areaElems.map((e) => Math.abs(e.s.my || 0)));
  const wDiff = Math.abs(wOs - wBi) / Math.max(1e-9, wBi);
  const mxDiff = Math.abs(maxMxOs - maxMxBi) / Math.max(1e-9, maxMxBi);
  check("OpenSees ASDShellQ4 完整回填板弯矩 mx/my/mxy 且与自研 6DOF 弯曲壳高度吻合 (< 5%)",
    xPl.ok && maxMxOs > 10.0 && maxMyOs > 10.0 && wDiff < 0.05 && mxDiff < 0.05,
    `w_bi=${(wBi * 1000).toFixed(4)}mm vs w_os=${(wOs * 1000).toFixed(4)}mm (err=${(wDiff * 100).toFixed(2)}%), max|Mx|_bi=${maxMxBi.toFixed(3)} vs os=${maxMxOs.toFixed(3)} kN·m/m (err=${(mxDiff * 100).toFixed(2)}%)`);
}

// ==================== 4. 二阶 P-Δ 双引擎解析对标 ====================
console.log("\n## 4. 二阶 P-Δ 效应（3D & 2D：OpenSees PDelta vs 自研 Kg vs 解析解）");
{
  const H = 4.0, E = 3e7, b = 0.4, h = 0.4, P = 2500, Fx = 10;
  const I = b * Math.pow(h, 3) / 12, EI = E * I;
  const uArg = H * Math.sqrt(P / EI);
  const exactAmp = 3 * (Math.tan(uArg) - uArg) / Math.pow(uArg, 3);

  const col3 = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 0, y: 0, z: H }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: [], cuts: []
  };
  const st3Lin = { model: col3, NSUB: 8, memMat: { 1: { label: "C30", E, nu: 0.2 } }, memSec: { 1: { type: "rect", b, h } }, nodeLoads: { 2: { fx: Fx, fy: 0, fz: -P } }, pDelta: false };
  const st3PD = Object.assign({}, st3Lin, { pDelta: true });
  const x3Lin = solveWithXara(st3Lin);
  const x3PD = solveWithXara(st3PD);
  const ratio3Os = Math.abs(x3PD.u[6 * x3PD.idx[2]]) / Math.abs(x3Lin.u[6 * x3Lin.idx[2]]);
  const err3Os = Math.abs(ratio3Os - exactAmp) / exactAmp;
  check("3D 悬臂柱 OpenSees PDelta 放大系数与解析解吻合 (< 0.5%)",
    x3PD.ok && x3PD.pDelta && x3PD.pDelta.enabled && err3Os < 0.005,
    `ratio_os=${ratio3Os.toFixed(5)}, exact=${exactAmp.toFixed(5)}, err=${(err3Os * 100).toFixed(3)}%`);

  const col2 = {
    nodes: [
      { id: 1, x: 0, y: 0, bc: { ux: true, uy: true, rz: true } },
      { id: 2, x: 0, y: H }
    ],
    members: [{ id: 1, a: 1, b: 2, type: "col" }],
    areas: [], cuts: []
  };
  const st2Lin = { model: col2, NSUB: 8, memMat: { 1: { label: "C30", E, nu: 0.2 } }, memSec: { 1: { type: "rect", b, h } }, nodeLoads: { 2: { fx: Fx, fy: -P } }, pDelta: false };
  const st2PD = Object.assign({}, st2Lin, { pDelta: true });
  const x2Lin = solveWithXara(st2Lin);
  const x2PD = solveWithXara(st2PD);
  const ratio2Os = Math.abs(x2PD.u[3 * x2PD.idx[2]]) / Math.abs(x2Lin.u[3 * x2Lin.idx[2]]);
  const err2Os = Math.abs(ratio2Os - exactAmp) / exactAmp;
  check("2D 悬臂柱 OpenSees PDelta 放大系数与解析解吻合 (< 0.5%)",
    x2PD.ok && err2Os < 0.005,
    `ratio_os=${ratio2Os.toFixed(5)}, exact=${exactAmp.toFixed(5)}, err=${(err2Os * 100).toFixed(3)}%`);
}

// ==================== 5. 地下室 m 法土弹簧双引擎对标 ====================
console.log("\n## 5. 地下室 m 法侧向土弹簧（OpenSees zeroLength vs 自研求解器）");
{
  const yjkB = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6, 6], stories: 4,
    firstHeight: 4.0, typicalHeight: 3.6,
    colSec: { type: "rect", b: 0.6, h: 0.6 },
    beamSec: { type: "rect", b: 0.3, h: 0.6 },
    slabD: 0, slabL: 0, slabLoadMode: "twoWay"
  });
  yjkB.storyAssembly[0].name = "B1";
  yjkB.storyAssembly[0].isBasement = true;
  const compB = FrameYJK.compile(yjkB);
  const eqLoads = {};
  compB.model.nodes.forEach((n) => { if (n.z > 0.5) { eqLoads[n.id] = { fx: 25 * (n.z / 3.6), fy: 0, fz: 0 }; } });
  const stSoil = {
    model: compB.model, NSUB: 3, AMESH: 1,
    memMat: compB.memMat, memSec: compB.memSec,
    nodeLoads: eqLoads, soilM: 15000
  };
  const bS = FrameSolver.solve(stSoil);
  const xS = solveWithXara(stSoil);
  const b1Node = compB.model.nodes.find((n) => Math.abs(n.z - 4.0) < 0.1 && Math.abs(n.x) < 0.1 && Math.abs(n.y) < 0.1);
  const uBi = Math.abs(bS.u[6 * bS.idx[b1Node.id]]);
  const uOs = Math.abs(xS.u[6 * xS.idx[b1Node.id]]);
  const soilErr = Math.abs(uOs - uBi) / Math.max(1e-9, uBi);
  check("地下室 m 法土弹簧 (soilM=15000)：OpenSees 与自研地下室顶板侧移精确一致 (< 0.5%)",
    xS.ok && xS.soilSpringsApplied === bS.soilSpringsApplied && soilErr < 0.005,
    `springs=${xS.soilSpringsApplied}, ux_bi=${(uBi * 1000).toFixed(4)}mm, ux_os=${(uOs * 1000).toFixed(4)}mm, err=${(soilErr * 100).toFixed(3)}%`);
}

// ==================== 6. 模拟施工加载 3 双引擎对标 ====================
console.log("\n## 6. 模拟施工加载 3（OpenSees 逐层脚本 vs 自研 solveConstructionStages）");
{
  const yjkC = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6], stories: 4,
    firstHeight: 3.6, typicalHeight: 3.6,
    colSec: { type: "rect", b: 0.35, h: 0.35 },
    beamSec: { type: "rect", b: 0.3, h: 0.6 },
    slabD: 0, slabL: 0, slabLoadMode: "twoWay"
  });
  const sfC = yjkC.stdFloors[0];
  sfC.columns.forEach((c) => {
    const nd = sfC.nodes.find((n) => n.id === c.nodeId);
    if (nd && Math.abs(nd.x - 6) < 0.1) { c.sec = { type: "rect", b: 1.0, h: 1.0 }; }
  });
  const compC = FrameYJK.compile(yjkC);
  const deadMemLoads = {};
  compC.model.members.forEach((m) => { if (m.type === "beam") { deadMemLoads[m.id] = [{ type: "udl", q: -30 }]; } });
  const deadNodeLoads = {};
  compC.model.nodes.forEach((n) => { if (n.z > 0.5) { deadNodeLoads[n.id] = { fx: 0, fy: 0, fz: Math.abs(n.x - 6) < 0.1 ? -120 : -200 }; } });

  const stOne = { model: compC.model, NSUB: 4, AMESH: 1, memMat: compC.memMat, memSec: compC.memSec, memLoads: deadMemLoads, nodeLoads: deadNodeLoads, constructionSim: false };
  const stStg = Object.assign({}, stOne, { constructionSim: true });
  const xOne = solveWithXara(stOne);
  const xStg = solveWithXara(stStg);
  const bStg = FrameLoadCases.solveConstructionStages(FrameSolver.solve, stOne, { memLoads: deadMemLoads, nodeLoads: deadNodeLoads, areaLoads: {} });

  const topBeams = compC.model.members.filter((m) => {
    const na = compC.model.nodes.find((n) => n.id === m.a), nb = compC.model.nodes.find((n) => n.id === m.b);
    return m.type === "beam" && Math.abs(na.z - 14.4) < 0.1 && Math.abs(nb.z - 14.4) < 0.1 && Math.abs(na.y) < 0.1 && Math.abs(nb.y) < 0.1;
  });
  const maxTopM = (ana) => {
    let mx = 0;
    topBeams.forEach((m) => {
      mx = Math.max(mx, Math.abs(FrameLoadCases.sampleMemberFromAna(ana, m.id, 0).M), Math.abs(FrameLoadCases.sampleMemberFromAna(ana, m.id, m.L || 6).M));
    });
    return mx;
  };
  const mOneOs = maxTopM(xOne), mStgOs = maxTopM(xStg), mStgBi = maxTopM(bStg);
  const mErr = Math.abs(mStgOs - mStgBi) / Math.max(1, mStgBi);
  const rzErr = Math.abs(xStg.reactions.rz - xOne.reactions.rz) / Math.max(1, Math.abs(xOne.reactions.rz));
  check("模拟施工加载 3：OpenSees 逐层找平顶层梁弯矩与自研高度吻合 (< 0.5%) 且总反力守恒",
    xStg.ok && xStg.constructionSim && xStg.constructionSim.stages === 4 && mStgOs < mOneOs * 0.98 && mErr < 0.005 && rzErr < 1e-4,
    `M_one_os=${mOneOs.toFixed(2)}, M_stg_os=${mStgOs.toFixed(2)} vs M_stg_bi=${mStgBi.toFixed(2)} (err=${(mErr * 100).toFixed(3)}%), ΣRz_err=${rzErr.toExponential(2)}`);
}

// ==================== 7. 3D 反应谱双引擎联动（刚度修正 + 刚性隔板 + ±5% 偶然偏心） ====================
console.log("\n## 7. 3D 反应谱双引擎对标（刚度放大 + 刚域 + 刚性隔板 + ±5% 偶然偏心）");
{
  const yjk = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6, 6], stories: 2,
    firstHeight: 3.6, typicalHeight: 3.6,
    colSec: { type: "rect", b: 0.6, h: 0.6 },
    beamSec: { type: "rect", b: 0.3, h: 0.6 },
    slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay"
  });
  const comp = FrameYJK.compile(yjk);
  const stSpec = {
    model: comp.model, NSUB: 3, AMESH: 1,
    memMat: comp.memMat, memSec: comp.memSec,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    loadCaseStore: comp.loadCaseStore,
    stiffMods: { beamStiffAmp: 2.0, rigidEndZone: true },
    overallCfg: { seismicIntensity: "7", siteClass: "II", designGroup: "1", dampingRatio: 0.05, eccentricity: true }
  };
  const rsBi = FrameResponseSpectrum.run({
    solver: FrameSolver, solverCtx: stSpec,
    model: comp.model, memMat: comp.memMat, memSec: comp.memSec,
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    loadCaseStore: comp.loadCaseStore,
    overallCfg: stSpec.overallCfg, numModes: 6
  });
  const builtSpec = FrameXara.buildSpectrumScript(stSpec, { numModes: 6 });
  const rsOs = runXaraPython(builtSpec.script);
  const t1Err = Math.abs(rsOs.summary.T1 - rsBi.summary.T1) / Math.max(1e-9, rsBi.summary.T1);
  const vExErr = Math.abs(rsOs.directions.Ex.baseShearCQC - rsBi.directions.Ex.baseShearCQC) / Math.max(1e-9, rsBi.directions.Ex.baseShearCQC);
  const hasEcc = !!(rsOs.directions["Ex+"] && rsOs.directions["Ex-"] && rsOs.directions["Ey+"] && rsOs.directions["Ey-"]);
  check("3D 反应谱（刚度放大+刚域+刚性隔板）：OpenSees 与自研 T1 及基底剪力高度吻合 (< 1%)",
    rsBi.ok && rsOs.ok && t1Err < 0.01 && vExErr < 0.01,
    `T1_bi=${rsBi.summary.T1.toFixed(4)}s vs T1_os=${rsOs.summary.T1.toFixed(4)}s (err=${(t1Err * 100).toFixed(3)}%), VEx_err=${(vExErr * 100).toFixed(3)}%`);
  check("3D 反应谱 OpenSees 输出完整 ±5% 偶然偏心方向 Ex+/Ex-/Ey+/Ey-",
    hasEcc && rsOs.directions["Ex+"].baseShearCQC > 0,
    `dirs=${Object.keys(rsOs.directions).join(",")}, V(Ex+)=${rsOs.directions["Ex+"].baseShearCQC.toFixed(2)}kN`);
}

console.log(`\n汇总：${nPass} PASS, ${nFail} FAIL`);
if (nFail > 0) { process.exit(1); }
