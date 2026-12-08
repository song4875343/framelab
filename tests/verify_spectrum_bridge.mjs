/* FrameLab 自研反应谱模块 (response_spectrum.js) vs OpenSees/xara 真机交叉印证测试
 * ----------------------------------------------------------------------------
 * 运行（仓库根目录）：
 *   node tests/verify_spectrum_bridge.mjs
 *
 * 验证链路：
 *   state -> FrameResponseSpectrum.run (自研 Guyan凝聚 + Jacobi + CQC/SRSS)  ──┐
 *                                                                            ├─> 逐项对比
 *   state -> FrameXara.buildSpectrumScript -> .venv python run_xara.py       ──┘
 *            (OpenSeesRT eigen('-fullGenLapack') + modalProperties + responseSpectrumAnalysis)
 *
 * 覆盖 4 组典型工程用例：
 *   Case 1: 2D 单自由度悬臂柱（Euler-Bernoulli 精确对标，误差 < 0.01%）
 *   Case 2: 2D 三层两跨框架（高 GA Euler-Bernoulli + 周期折减 ψT=0.70，6阶周期/CQC/SRSS 误差 < 0.05%）
 *   Case 3: 2D 三层两跨真实 RC 框架（内置 Timoshenko 含剪切变形 vs OpenSees Euler-Bernoulli 理论偏差校验）
 *   Case 4: 3D 两层偏心不对称空间框架（真3D 双向平扭耦联，CQC & SRSS 基底剪力/周期/Tt/T1/顶位移/弯矩/竖向Ez 误差 < 0.05%）
 */
import { writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PY = path.join(ROOT, ".venv", "Scripts", "python.exe");
const TMP = path.join(HERE, "tmp_rs_bridge");

const FrameSolver = require(path.join(ROOT, "solver.js"));
const FrameResponseSpectrum = require(path.join(ROOT, "response_spectrum.js"));
const FrameOverallReport = require(path.join(ROOT, "overall_report.js"));
const FrameXara = require(path.join(ROOT, "xara.js"));

let nFail = 0;
function check(name, cond, detail) {
  if (cond) { console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}
function cleanEnv() {
  const env = Object.assign({}, process.env);
  if (env.PATH) {
    env.PATH = env.PATH.split(";").filter((p) => !/\.venv[\\/]Library[\\/]bin/i.test(p)).join(";");
  }
  return env;
}
function runOpenSeesSpectrum(tag, state, opts) {
  const built = FrameXara.buildSpectrumScript(state, opts || {});
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
  const scriptPath = path.join(TMP, tag + ".py");
  const outPath = path.join(TMP, tag + ".json");
  writeFileSync(scriptPath, built.script, "utf8");
  execFileSync(PY, ["run_xara.py", scriptPath, "-o", outPath], { cwd: ROOT, env: cleanEnv(), stdio: "pipe" });
  const res = JSON.parse(readFileSync(outPath, "utf8"));
  if (!res.ok) throw new Error("OpenSees 反应谱求解失败：" + (res.error || "?"));
  return res;
}

// ==================== Case 1: 2D 单自由度悬臂柱（Euler 基准） ====================
console.log("## Case 1: 2D 单自由度悬臂柱（自研 vs OpenSeesRT Euler-Bernoulli 精确对标）");
{
  const H = 4.0, EI = 150000, EA = 1e10, GA = 1e12, Wtop = 200.0;
  const cfg = FrameOverallReport.defaultConfig({
    seismicIntensity: "7", tg: 0.40, dampingRatio: 0.05, periodFactor: 1.0,
    shearWeightAdj: false, eigenCount: 6
  });
  const state = {
    D: { NSUB: 1, AMESH: 2 },
    model: {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
        { id: 2, x: 0, y: 0, z: H, bc: {} }
      ],
      members: [{ id: 1, a: 1, b: 2, L: H, type: "col" }],
      areas: [], cuts: []
    },
    memMat: { 1: { label: "C30", E: 3e7, nu: 0.2 } },
    memSec: { 1: { type: "rect", b: 0.001, h: 0.001 } },
    memStiff: { 1: { EA, EI, GA } },
    memDiv: { 1: { n: 1 } },
    loadCaseStore: { D: { nodeLoads: { 2: { fz: -Wtop } }, memLoads: {}, areaLoads: {} } },
    overallCfg: cfg
  };
  const builtin = FrameResponseSpectrum.run({
    solver: FrameSolver, model: state.model, memMat: state.memMat, memSec: state.memSec, memStiff: state.memStiff,
    memDiv: state.memDiv, loadCaseStore: state.loadCaseStore, overallCfg: cfg, method: "CQC", NSUB: 1
  });
  const osRes = runOpenSeesSpectrum("case1_sdof", state, { method: "CQC" });
  const cmp = FrameXara.compareSpectrum(builtin, osRes);

  check("SDOF 周期 T1 自研 vs OpenSees 误差 < 0.01%",
    cmp.ok && cmp.summary.T1_diffPct < 0.01,
    `builtin=${cmp.summary.T1_builtin.toFixed(6)}s vs OS=${cmp.summary.T1_os.toFixed(6)}s (diff=${cmp.summary.T1_diffPct.toFixed(5)}%)`);
  check("SDOF Ex 基底剪力 (CQC & SRSS) 误差 < 0.01%",
    cmp.dirRows[0].cqcDiffPct < 0.01 && cmp.dirRows[0].srssDiffPct < 0.01,
    `builtin=${cmp.dirRows[0].cqc_builtin.toFixed(4)}kN vs OS=${cmp.dirRows[0].cqc_os.toFixed(4)}kN`);
  check("SDOF 顶点位移与柱底弯矩误差 < 0.01%",
    cmp.dirRows[0].roofDiffPct < 0.01 && cmp.dirRows[0].maxMDiffPct < 0.01,
    `roof=${cmp.dirRows[0].roof_builtin.toFixed(4)} vs ${cmp.dirRows[0].roof_os.toFixed(4)}mm, maxM=${cmp.dirRows[0].maxM_builtin.toFixed(3)} vs ${cmp.dirRows[0].maxM_os.toFixed(3)}kN·m`);
}

// ==================== Case 2 & 3: 2D 三层两跨框架 ====================
function make2DFrameState(highGA) {
  const bays = 2, stories = 3, W = 6, h = 3.6;
  const nodes = [], members = [];
  const memMat = {}, memSec = {}, memStiff = {}, memDiv = {};
  let nid = 1, mid = 1;
  const grid = [];
  for (let s = 0; s <= stories; s++) {
    grid[s] = [];
    for (let b = 0; b <= bays; b++) {
      const id = nid++;
      grid[s][b] = id;
      nodes.push({ id, x: b * W, y: 0, z: s * h, bc: s === 0 ? { ux: true, uz: true, ry: true } : {} });
    }
  }
  const E = 3e7;
  for (let s = 0; s < stories; s++) {
    for (let b = 0; b <= bays; b++) {
      const id = mid++;
      members.push({ id, a: grid[s][b], b: grid[s + 1][b], L: h, type: "col" });
      memMat[id] = { label: "C30", E, nu: 0.2 };
      memSec[id] = { type: "rect", b: 0.45, h: 0.45 };
      memDiv[id] = { n: 1 };
      if (highGA) { memStiff[id] = { EA: E * 0.45 * 0.45, EI: E * Math.pow(0.45, 4) / 12, GA: 1e12 }; }
    }
  }
  for (let s = 1; s <= stories; s++) {
    for (let b = 0; b < bays; b++) {
      const id = mid++;
      members.push({ id, a: grid[s][b], b: grid[s][b + 1], L: W, type: "beam" });
      memMat[id] = { label: "C30", E, nu: 0.2 };
      memSec[id] = { type: "rect", b: 0.25, h: 0.55 };
      memDiv[id] = { n: 1 };
      if (highGA) { memStiff[id] = { EA: E * 0.25 * 0.55, EI: E * 0.25 * Math.pow(0.55, 3) / 12, GA: 1e12 }; }
    }
  }
  const loadCaseStore = { D: { nodeLoads: {}, memLoads: {}, areaLoads: {} }, L: { nodeLoads: {}, memLoads: {}, areaLoads: {} } };
  members.forEach((m) => {
    if (m.type === "beam") {
      loadCaseStore.D.memLoads[m.id] = [{ type: "udl", q: -25 }];
      loadCaseStore.L.memLoads[m.id] = [{ type: "udl", q: -10 }];
    }
  });
  const cfg = FrameOverallReport.defaultConfig({
    seismicIntensity: "8", tg: 0.40, dampingRatio: 0.05, periodFactor: 0.70,
    shearWeightAdj: false, eigenCount: 12
  });
  return {
    D: { NSUB: 1, AMESH: 2 },
    model: { nodes, members, areas: [], cuts: [] },
    memMat, memSec, memStiff, memDiv, loadCaseStore, overallCfg: cfg
  };
}

console.log("## Case 2: 2D 三层两跨框架（Euler 高GA + 周期折减 ψT=0.70，全模态与 CQC/SRSS 精确对标）");
{
  const state = make2DFrameState(true);
  const builtin = FrameResponseSpectrum.run({
    solver: FrameSolver, model: state.model, memMat: state.memMat, memSec: state.memSec, memStiff: state.memStiff,
    memDiv: state.memDiv, loadCaseStore: state.loadCaseStore, overallCfg: state.overallCfg, method: "CQC", NSUB: 1
  });
  const osRes = runOpenSeesSpectrum("case2_2d_euler", state, { method: "CQC" });
  const cmp = FrameXara.compareSpectrum(builtin, osRes);
  check("2D 三层框架前 6 阶周期自研 vs OpenSees 最大误差 < 0.05%",
    cmp.ok && cmp.maxPeriodDiffPct < 0.05,
    `maxPeriodDiff=${cmp.maxPeriodDiffPct.toFixed(5)}%, T1=${cmp.summary.T1_builtin.toFixed(5)}s vs ${cmp.summary.T1_os.toFixed(5)}s`);
  check("2D 三层框架累计有效质量参与系数 X% 一致 (<0.05%)",
    Math.abs(cmp.summary.cumMassX_builtin - cmp.summary.cumMassX_os) < 0.05,
    `builtin=${cmp.summary.cumMassX_builtin.toFixed(3)}% vs OS=${cmp.summary.cumMassX_os.toFixed(3)}%`);
  check("2D 三层框架 Ex CQC & SRSS 基底剪力、顶位移、最大弯矩误差 < 0.05%",
    cmp.dirRows[0].cqcDiffPct < 0.05 && cmp.dirRows[0].srssDiffPct < 0.05 &&
    cmp.dirRows[0].roofDiffPct < 0.05 && cmp.dirRows[0].maxMDiffPct < 0.05,
    `CQC=${cmp.dirRows[0].cqc_builtin.toFixed(2)} vs ${cmp.dirRows[0].cqc_os.toFixed(2)}kN, SRSS=${cmp.dirRows[0].srss_builtin.toFixed(2)} vs ${cmp.dirRows[0].srss_os.toFixed(2)}kN, roof=${cmp.dirRows[0].roof_builtin.toFixed(3)} vs ${cmp.dirRows[0].roof_os.toFixed(3)}mm`);
}

console.log("## Case 3: 2D 三层两跨真实 RC 框架（内置 Timoshenko 含剪切变形 vs OpenSees Euler-Bernoulli）");
{
  const state = make2DFrameState(false);
  const builtin = FrameResponseSpectrum.run({
    solver: FrameSolver, model: state.model, memMat: state.memMat, memSec: state.memSec,
    memDiv: state.memDiv, loadCaseStore: state.loadCaseStore, overallCfg: state.overallCfg, method: "CQC", NSUB: 1
  });
  const osRes = runOpenSeesSpectrum("case3_2d_timo", state, { method: "CQC" });
  const cmp = FrameXara.compareSpectrum(builtin, osRes);
  check("真实 RC 框架：内置 Timoshenko T1 略长于 OpenSees Euler T1，且周期/剪力偏差在合理工程区间 (< 3%)",
    cmp.ok && cmp.summary.T1_builtin > cmp.summary.T1_os && cmp.summary.T1_diffPct < 3.0 && cmp.maxShearDiffPct < 3.0,
    `T1_timo=${cmp.summary.T1_builtin.toFixed(4)}s > T1_euler=${cmp.summary.T1_os.toFixed(4)}s (diff=${cmp.summary.T1_diffPct.toFixed(2)}%), V0_diff=${cmp.maxShearDiffPct.toFixed(2)}%`);
}

// ==================== Case 4: 3D 两层偏心空间框架（真3D 同为欧拉梁，CQC & SRSS 全项对标） ====================
console.log("## Case 4: 3D 两层偏心空间框架（密频平扭耦联 · CQC & SRSS · 竖向 Ez 真机精确对标）");
{
  const Wx = 6.0, Wy = 6.0, h = 3.6, stories = 2;
  const nodes = [], members = [], memMat = {}, memSec = {}, memDiv = {};
  let nid = 1, mid = 1;
  const g3 = [];
  for (let s = 0; s <= stories; s++) {
    g3[s] = {};
    for (let ix = 0; ix <= 1; ix++) {
      for (let iy = 0; iy <= 1; iy++) {
        const id = nid++;
        g3[s][`${ix}_${iy}`] = id;
        nodes.push({
          id, x: ix * Wx, y: iy * Wy, z: s * h,
          bc: s === 0 ? { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } : {}
        });
      }
    }
  }
  for (let s = 0; s < stories; s++) {
    for (let ix = 0; ix <= 1; ix++) {
      for (let iy = 0; iy <= 1; iy++) {
        const id = mid++;
        members.push({ id, a: g3[s][`${ix}_${iy}`], b: g3[s + 1][`${ix}_${iy}`], L: h, type: "col" });
        memMat[id] = { label: "C30", E: 3e7, nu: 0.2 };
        memSec[id] = (iy === 0) ? { type: "rect", b: 0.65, h: 0.65 } : { type: "rect", b: 0.35, h: 0.35 };
        memDiv[id] = { n: 1 };
      }
    }
  }
  for (let s = 1; s <= stories; s++) {
    [[`0_0`, `1_0`, Wx], [`0_1`, `1_1`, Wx], [`0_0`, `0_1`, Wy], [`1_0`, `1_1`, Wy]].forEach(([ka, kb, L]) => {
      const id = mid++;
      members.push({ id, a: g3[s][ka], b: g3[s][kb], L, type: "beam" });
      memMat[id] = { label: "C30", E: 3e7, nu: 0.2 };
      memSec[id] = { type: "rect", b: 0.30, h: 0.55 };
      memDiv[id] = { n: 1 };
    });
  }
  const loadCaseStore = { D: { nodeLoads: {}, memLoads: {}, areaLoads: {} }, L: { nodeLoads: {}, memLoads: {}, areaLoads: {} } };
  for (let s = 1; s <= stories; s++) {
    loadCaseStore.D.nodeLoads[g3[s]["0_1"]] = { fz: -160 };
    loadCaseStore.D.nodeLoads[g3[s]["1_1"]] = { fz: -140 };
    loadCaseStore.D.nodeLoads[g3[s]["0_0"]] = { fz: -80 };
    loadCaseStore.D.nodeLoads[g3[s]["1_0"]] = { fz: -80 };
  }
  const cfg3 = FrameOverallReport.defaultConfig({
    seismicIntensity: "8", tg: 0.40, dampingRatio: 0.05, periodFactor: 0.85,
    vertSeismic: true, shearWeightAdj: false, eigenCount: 15
  });
  const state3 = {
    D: { dim: "3d", NSUB: 1, AMESH: 2 },
    model: { nodes, members, areas: [], cuts: [] },
    memMat, memSec, memDiv, loadCaseStore, overallCfg: cfg3
  };

  const builtinCQC = FrameResponseSpectrum.run({
    solver: FrameSolver, model: state3.model, memMat, memSec, memDiv,
    loadCaseStore, overallCfg: cfg3, method: "CQC", NSUB: 1
  });
  const builtinSRSS = FrameResponseSpectrum.run({
    solver: FrameSolver, model: state3.model, memMat, memSec, memDiv,
    loadCaseStore, overallCfg: cfg3, method: "SRSS", NSUB: 1
  });
  const osResCQC = runOpenSeesSpectrum("case4_3d_ecc", state3, { method: "CQC" });
  const cmpCQC = FrameXara.compareSpectrum(builtinCQC, osResCQC);
  const cmpSRSS = FrameXara.compareSpectrum(builtinSRSS, osResCQC);

  check("3D 偏心框架前 6 阶周期自研 vs OpenSees 最大误差 < 0.05%",
    cmpCQC.ok && cmpCQC.maxPeriodDiffPct < 0.05,
    `maxPeriodDiff=${cmpCQC.maxPeriodDiffPct.toFixed(5)}%, T1=${cmpCQC.summary.T1_builtin.toFixed(5)}s vs ${cmpCQC.summary.T1_os.toFixed(5)}s`);
  check("3D 偏心框架扭转周期比 Tt/T1 完全一致 (< 0.05%)",
    cmpCQC.summary.TtRatio_builtin > 0 && cmpCQC.summary.TtRatio_os > 0 &&
    Math.abs(cmpCQC.summary.TtRatio_builtin - cmpCQC.summary.TtRatio_os) / cmpCQC.summary.TtRatio_os * 100 < 0.05,
    `builtin=${cmpCQC.summary.TtRatio_builtin.toFixed(5)} vs OS=${cmpCQC.summary.TtRatio_os.toFixed(5)}`);
  check("3D 双向累计有效质量参与系数 X/Y 完全一致 (< 0.05%)",
    Math.abs(cmpCQC.summary.cumMassX_builtin - cmpCQC.summary.cumMassX_os) < 0.05 &&
    Math.abs(cmpCQC.summary.cumMassY_builtin - cmpCQC.summary.cumMassY_os) < 0.05,
    `X: ${cmpCQC.summary.cumMassX_builtin.toFixed(2)}% vs ${cmpCQC.summary.cumMassX_os.toFixed(2)}%, Y: ${cmpCQC.summary.cumMassY_builtin.toFixed(2)}% vs ${cmpCQC.summary.cumMassY_os.toFixed(2)}%`);

  const rEx = cmpCQC.dirRows.find(r => r.dir === "Ex");
  const rEy = cmpCQC.dirRows.find(r => r.dir === "Ey");
  const rEz = cmpCQC.dirRows.find(r => r.dir === "Ez");
  check("3D Ex 方向：CQC 与 SRSS 基底剪力、顶位移、最大弯矩全项误差 < 0.05%",
    rEx && rEx.cqcDiffPct < 0.05 && rEx.srssDiffPct < 0.05 && rEx.roofDiffPct < 0.05 && rEx.maxMDiffPct < 0.05,
    `CQC=${rEx.cqc_builtin.toFixed(2)} vs ${rEx.cqc_os.toFixed(2)}kN (${rEx.cqcDiffPct.toFixed(4)}%), SRSS=${rEx.srss_builtin.toFixed(2)} vs ${rEx.srss_os.toFixed(2)}kN (${rEx.srssDiffPct.toFixed(4)}%), maxM=${rEx.maxM_builtin.toFixed(2)} vs ${rEx.maxM_os.toFixed(2)}kN·m`);
  check("3D Ey 方向：CQC 与 SRSS 基底剪力、顶位移、最大弯矩全项误差 < 0.05%",
    rEy && rEy.cqcDiffPct < 0.05 && rEy.srssDiffPct < 0.05 && rEy.roofDiffPct < 0.05 && rEy.maxMDiffPct < 0.05,
    `CQC=${rEy.cqc_builtin.toFixed(2)} vs ${rEy.cqc_os.toFixed(2)}kN (${rEy.cqcDiffPct.toFixed(4)}%), SRSS=${rEy.srss_builtin.toFixed(2)} vs ${rEy.srss_os.toFixed(2)}kN (${rEy.srssDiffPct.toFixed(4)}%)`);
  check("3D 竖向地震 Ez (0.65α)：CQC & SRSS 基底剪力误差 < 0.05%",
    rEz && rEz.cqcDiffPct < 0.05 && rEz.srssDiffPct < 0.05,
    `Ez CQC=${rEz.cqc_builtin.toFixed(2)} vs ${rEz.cqc_os.toFixed(2)}kN (${rEz.cqcDiffPct.toFixed(4)}%)`);
  check("SRSS 模式下顶点位移与最大弯矩对标误差同样 < 0.05%",
    cmpSRSS.dirRows[0].roofDiffPct < 0.05 && cmpSRSS.dirRows[0].maxMDiffPct < 0.05,
    `SRSS roof=${cmpSRSS.dirRows[0].roof_builtin.toFixed(3)} vs ${cmpSRSS.dirRows[0].roof_os.toFixed(3)}mm, maxM=${cmpSRSS.dirRows[0].maxM_builtin.toFixed(2)} vs ${cmpSRSS.dirRows[0].maxM_os.toFixed(2)}kN·m`);

  const htmlCmp = FrameXara.renderCompareHtml(cmpCQC);
  check("交叉印证 HTML 渲染表完整（含 CQC/SRSS 偏差列与振型周期对照）",
    htmlCmp.includes("自研引擎 vs OpenSees (xara)") && htmlCmp.includes("OpenSees CQC") && htmlCmp.includes("OpenSees SRSS") && htmlCmp.includes("高度吻合"));
}

rmSync(TMP, { recursive: true, force: true });
console.log("\nRESULT: " + (nFail === 0 ? "ALL PASS" : nFail + " FAILED"));
process.exit(nFail === 0 ? 0 : 1);
