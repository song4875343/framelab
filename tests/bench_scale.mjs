/* FrameLab 规模性能基准 + Web Worker 异步管线 + 零重算/脏标记调度综合验证
 * 运行：node tests/bench_scale.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

function loadLib(rel) {
  const code = readFileSync(path.join(ROOT, rel), "utf8");
  (0, eval)(code); // eslint-disable-line no-eval
}
loadLib("load_cases.js");
loadLib("solver.js");
loadLib("column_pmm.js");
loadLib("steel_toolbox.js");
loadLib("design.js");
loadLib("response_spectrum.js");
loadLib("overall_report.js");
loadLib("yjk_model.js");
loadLib("compute_client.js");

const {
  FrameYJK, FrameSolver, FrameLoadCases, FrameDesign,
  FrameOverallReport, FrameResponseSpectrum, FrameColumnPMM, FrameCompute
} = globalThis;

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

function nowMs() { return Number(process.hrtime.bigint()) / 1e6; }

function buildCase(name, stories, baysX, baysY, rigid) {
  const xSpacings = Array(baysX).fill(6.0);
  const ySpacings = Array(baysY).fill(6.0);
  const proj = FrameYJK.createDefaultProject({
    xSpacings, ySpacings, stories,
    firstHeight: 4.2, typicalHeight: 3.6,
    slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay"
  });
  if (rigid) {
    (proj.storyInstances || []).forEach((st) => { st.diaphragm = "rigid"; });
  }
  const tC0 = nowMs();
  const compiled = FrameYJK.compile(proj);
  const msCompile = nowMs() - tC0;

  const baseCtx = {
    model: compiled.model, NSUB: 5, AMESH: 2,
    memMat: compiled.memMat, memSec: compiled.memSec,
    memStiff: compiled.memStiff, memReleases: compiled.memReleases || {},
    memEcc: compiled.memEcc || {}, memDiv: compiled.memDiv || {},
    areaMat: compiled.areaMat || {}, areaSec: compiled.areaSec || {}, areaDiv: compiled.areaDiv || {}
  };

  const tS0 = nowMs();
  const solved = FrameLoadCases.solveAllCases(FrameSolver.solve, baseCtx, compiled.loadCaseStore, {
    autoSelfWeight: true, solverMod: FrameSolver
  });
  const msStatic = nowMs() - tS0;

  const cfg = FrameOverallReport.defaultConfig();
  cfg.seismicIntensity = "8(0.20g)";
  cfg.eigenCount = 15;
  cfg.spectrumMethod = "CQC";

  let rsProgCalls = 0, rsProgMono = true, rsLastPct = -1;
  const tR0 = nowMs();
  const rs = FrameResponseSpectrum.run({
    solver: FrameSolver,
    solverCtx: baseCtx,
    model: compiled.model,
    memMat: compiled.memMat, memSec: compiled.memSec, memStiff: compiled.memStiff,
    areaMat: compiled.areaMat || {}, areaSec: compiled.areaSec || {},
    memDiv: compiled.memDiv || {}, areaDiv: compiled.areaDiv || {},
    loadCaseStore: compiled.loadCaseStore,
    overallCfg: cfg, method: "CQC", seismicLevel: "frequent", numModes: 15,
    NSUB: 5, AMESH: 2,
    onProgress: (pct) => {
      rsProgCalls++;
      if (pct < rsLastPct) { rsProgMono = false; }
      rsLastPct = pct;
    }
  });
  const msRs = nowMs() - tR0;

  const caseAnas = Object.assign({}, solved.caseAnas);
  if (rs && rs.ok && rs.directions) {
    ["Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-"].forEach((dk) => {
      if (rs.directions[dk] && rs.directions[dk].ana) { caseAnas[dk] = rs.directions[dk].ana; }
    });
  }
  const combos = FrameLoadCases.generateCombos(Object.keys(caseAnas), "GB55001");

  let dProgCalls = 0, dProgMono = true, dLastPct = -1;
  const tD0 = nowMs();
  const des = FrameDesign.runDesign({
    model: compiled.model,
    memMat: compiled.memMat, memSec: compiled.memSec, memRebar: compiled.memRebar || {},
    areaMat: compiled.areaMat || {}, areaSec: compiled.areaSec || {}, areaRebar: compiled.areaRebar || {},
    memDesignKind: compiled.memDesignKind || {}, memDesignOverrides: {},
    loadCaseStore: compiled.loadCaseStore, caseAnas, combos,
    ana: caseAnas.D, codeConc: "GB50010-2010", codeSteel: "GB50017-2017",
    envId: "1", seismicId: "2", enableSeismicAdj: true, beamNegFactor: 0.85,
    onProgress: (pct) => {
      dProgCalls++;
      if (pct < dLastPct) { dProgMono = false; }
      dLastPct = pct;
    }
  });
  const msDesign = nowMs() - tD0;

  const est = FrameCompute.estimateDof(compiled.model, "3d", 5, 2);
  return {
    name, compiled, baseCtx, solved, rs, des, caseAnas, combos, cfg, est,
    msCompile, msStatic, msRs, msDesign,
    rsProgCalls, rsProgMono, dProgCalls, dProgMono
  };
}

console.log("FrameLab 性能基准与异步管线验证");

// ==================== 1. 多规模 3D 建筑端到端基准 ====================
console.log("\n## 1. 多规模 3D 建筑端到端性能与精度基准");
const specs = [
  { name: "3F 2x2 弹性", stories: 3, bx: 2, by: 2, rigid: false, maxStatic: 1500, maxRs: 3000, maxDesign: 1500 },
  { name: "6F 3x3 弹性", stories: 6, bx: 3, by: 3, rigid: false, maxStatic: 2500, maxRs: 5000, maxDesign: 2500 },
  { name: "6F 3x3 刚性板", stories: 6, bx: 3, by: 3, rigid: true, maxStatic: 2500, maxRs: 5000, maxDesign: 2500 },
  { name: "12F 3x3 刚性板", stories: 12, bx: 3, by: 3, rigid: true, maxStatic: 4000, maxRs: 8000, maxDesign: 4000 }
];

const results = [];
for (const sp of specs) {
  const r = buildCase(sp.name, sp.stories, sp.bx, sp.by, sp.rigid);
  results.push(r);
  const dAna = r.solved.caseAnas.D;
  const nMem = r.compiled.model.members.length;
  const nNod = r.compiled.model.nodes.length;
  const T1 = r.rs && r.rs.ok ? r.rs.summary.T1 : 0;
  const cumX = r.rs && r.rs.ok ? r.rs.summary.cumMassX : 0;
  const cumY = r.rs && r.rs.ok ? r.rs.summary.cumMassY : 0;
  const designedCount = r.des && r.des.members ? Object.keys(r.des.members).length : 0;
  console.log(
    `  [${sp.name}] nodes=${nNod} mems=${nMem} coreDOF=${r.est.coreDof} rawDOF=${r.est.rawDof} | ` +
    `compile=${r.msCompile.toFixed(1)}ms static=${r.msStatic.toFixed(0)}ms RS(15m)=${r.msRs.toFixed(0)}ms design=${r.msDesign.toFixed(0)}ms | ` +
    `T1=${T1.toFixed(3)}s cumX=${cumX.toFixed(1)}% cumY=${cumY.toFixed(1)}%`
  );
  check(`${sp.name} 静力求解成功且达标`, !!(dAna && dAna.ok && r.msStatic < sp.maxStatic), `${r.msStatic.toFixed(0)}ms < ${sp.maxStatic}ms`);
  check(`${sp.name} 反应谱精度与耗时达标`, !!(r.rs && r.rs.ok && T1 > 0.1 && cumX > 90 && cumY > 90 && r.msRs < sp.maxRs),
    `T1=${T1.toFixed(3)}s cumX=${cumX.toFixed(1)}% ${r.msRs.toFixed(0)}ms`);
  check(`${sp.name} 规范设计完整性与耗时达标`, !!(r.des && designedCount === nMem && r.msDesign < sp.maxDesign),
    `${designedCount}/${nMem} mems ${r.msDesign.toFixed(0)}ms`);
  check(`${sp.name} 进度回调单调递增`, r.rsProgCalls >= 3 && r.rsProgMono && r.dProgCalls >= 2 && r.dProgMono,
    `RS=${r.rsProgCalls}次 Design=${r.dProgCalls}次`);
}

// ==================== 2. 柱 PMM 懒加载曲线验证 ====================
console.log("\n## 2. 柱 PMM 批量跳过重曲线 + 详情按需懒加载验证");
{
  const r0 = results[0];
  const colEntry = Object.values(r0.des.members).find((x) => x && x.kind === "col" && x.worstZone && x.worstZone.pmm);
  const pmm = colEntry && colEntry.worstZone && colEntry.worstZone.pmm;
  check("批量设计生成有效柱 PMM 结果", !!(pmm && pmm.ok !== undefined && isFinite(pmm.etaPMM)),
    pmm ? `etaPMM=${pmm.etaPMM.toFixed(3)}` : "missing");
  const hadCurvesBefore = !!(pmm && pmm.nmX);
  const hadContourBefore = !!(pmm && pmm.contour);
  check("批量设计默认跳过 360° 轮廓与 3 条 N-M 曲线", !hadCurvesBefore && !hadContourBefore,
    `nmX=${hadCurvesBefore}, contour=${hadContourBefore}`);

  const pmmMockRes = {
    geom: { b: colEntry.geom.b, h: colEntry.geom.h, c: colEntry.geom.c, A: colEntry.geom.b * colEntry.geom.h },
    cc: colEntry.cc, rb: colEntry.rb, rebar: { cage: colEntry.cage }, pmm
  };
  const tL0 = nowMs();
  FrameColumnPMM.ensureCurves(pmmMockRes);
  const msLazy = nowMs() - tL0;
  check("ensureCurves 按需懒加载补全完整曲线且 <50ms",
    !!(pmm.nmX && pmm.nmY && pmm.nmAlpha && pmm.contour && pmm.contour.length >= 24 && msLazy < 50),
    `contourPts=${pmm.contour ? pmm.contour.length : 0}, ${msLazy.toFixed(1)}ms`);
}

// ==================== 3. compute_worker.js 消息协议端到端验证 ====================
console.log("\n## 3. compute_worker.js 独立沙盒协议验证");
{
  const workerMessages = [];
  const workerCtx = {
    console, Math, Date, Number, String, Boolean, Array, Object, Map, Set, Float64Array, Int32Array, Uint32Array, Uint8Array,
    JSON, Error, TypeError, RangeError, isFinite, isNaN, parseFloat, parseInt,
    postMessage: (msg) => workerMessages.push(msg),
    importScripts: (...scripts) => {
      for (const rel of scripts) {
        const code = readFileSync(path.join(ROOT, rel), "utf8");
        vm.runInContext(code, sandbox, { filename: rel });
      }
    }
  };
  workerCtx.self = workerCtx;
  workerCtx.globalThis = workerCtx;
  const sandbox = vm.createContext(workerCtx);
  vm.runInContext(readFileSync(path.join(ROOT, "compute_worker.js"), "utf8"), sandbox, { filename: "compute_worker.js" });

  const r0 = results[0];

  // 3.1 solveAllCases
  workerMessages.length = 0;
  sandbox.self.onmessage({
    data: {
      jobId: 1,
      kind: "solveAllCases",
      payload: { baseCtx: r0.baseCtx, loadCaseStore: r0.compiled.loadCaseStore, opts: { autoSelfWeight: true } }
    }
  });
  const done1 = workerMessages.find((m) => m.type === "done" && m.jobId === 1);
  const prog1 = workerMessages.filter((m) => m.type === "progress" && m.jobId === 1);
  check("Worker solveAllCases 返回完整工况解且回报进度",
    !!(done1 && done1.result && done1.result.caseAnas && done1.result.caseAnas.D && done1.result.caseAnas.D.ok && prog1.length >= 1),
    `progress=${prog1.length}, elapsed=${done1 ? done1.elapsedMs : -1}ms`);

  // 3.2 responseSpectrum
  workerMessages.length = 0;
  sandbox.self.onmessage({
    data: {
      jobId: 2,
      kind: "responseSpectrum",
      payload: {
        solverCtx: r0.baseCtx,
        model: r0.compiled.model,
        memMat: r0.compiled.memMat, memSec: r0.compiled.memSec, memStiff: r0.compiled.memStiff,
        areaMat: r0.compiled.areaMat || {}, areaSec: r0.compiled.areaSec || {},
        memDiv: r0.compiled.memDiv || {}, areaDiv: r0.compiled.areaDiv || {},
        loadCaseStore: r0.compiled.loadCaseStore,
        overallCfg: r0.cfg, method: "CQC", seismicLevel: "frequent", numModes: 9,
        NSUB: 5, AMESH: 2
      }
    }
  });
  const done2 = workerMessages.find((m) => m.type === "done" && m.jobId === 2);
  const prog2 = workerMessages.filter((m) => m.type === "progress" && m.jobId === 2);
  const relT1 = done2 && done2.result && done2.result.ok
    ? Math.abs(done2.result.summary.T1 - r0.rs.summary.T1) / r0.rs.summary.T1 : 1;
  check("Worker responseSpectrum 结果与主线程完全一致",
    !!(done2 && done2.result && done2.result.ok && relT1 < 1e-9 && prog2.length >= 3),
    `relT1=${relT1.toExponential(2)}, progress=${prog2.length}`);

  // 3.3 runDesign (含 overallRes)
  workerMessages.length = 0;
  sandbox.self.onmessage({
    data: {
      jobId: 3,
      kind: "runDesign",
      payload: {
        designArgs: {
          model: r0.compiled.model,
          memMat: r0.compiled.memMat, memSec: r0.compiled.memSec, memRebar: r0.compiled.memRebar || {},
          areaMat: r0.compiled.areaMat || {}, areaSec: r0.compiled.areaSec || {}, areaRebar: r0.compiled.areaRebar || {},
          memDesignKind: r0.compiled.memDesignKind || {}, memDesignOverrides: {},
          loadCaseStore: r0.compiled.loadCaseStore, caseAnas: r0.caseAnas, combos: r0.combos,
          ana: r0.caseAnas.D, codeConc: "GB50010-2010", codeSteel: "GB50017-2017",
          envId: "1", seismicId: "2", enableSeismicAdj: true, beamNegFactor: 0.85
        },
        overallArgs: {
          model: r0.compiled.model,
          memMat: r0.compiled.memMat, memSec: r0.compiled.memSec,
          areaMat: r0.compiled.areaMat || {}, areaSec: r0.compiled.areaSec || {},
          ana: r0.caseAnas.D, caseAnas: r0.caseAnas, loadCaseStore: r0.compiled.loadCaseStore,
          combos: r0.combos, overallCfg: r0.cfg, modalSpectrum: null, dim: "3d", autoSelfWeight: true
        }
      }
    }
  });
  const done3 = workerMessages.find((m) => m.type === "done" && m.jobId === 3);
  const prog3 = workerMessages.filter((m) => m.type === "progress" && m.jobId === 3);
  check("Worker runDesign 同步产出配筋与总体指标报表",
    !!(done3 && done3.result && done3.result.designRes && done3.result.overallRes && prog3.length >= 2),
    `mems=${done3 ? Object.keys(done3.result.designRes.members).length : 0}, items=${done3 && done3.result.overallRes ? done3.result.overallRes.itemStats.total : 0}`);
}

// ==================== 4. FrameCompute 客户端智能调度与取消验证 ====================
console.log("\n## 4. compute_client.js 智能规模调度、异步状态流与任务取消验证");
{
  const smallModel = results[0].compiled.model; // 3F 2x2: ~1800 raw DOF
  const largeModel = results[1].compiled.model; // 6F 3x3: ~6432 raw DOF

  check("smart 模式：小模型允许编辑实时自动重算",
    FrameCompute.shouldAutoSolve(smallModel, "3d", "smart", 5, 2) === true);
  check("smart 模式：大模型（6F 3x3）自动切为延迟重算防卡顿",
    FrameCompute.shouldAutoSolve(largeModel, "3d", "smart", 5, 2) === false);
  check("auto 模式：大模型也强制自动重算",
    FrameCompute.shouldAutoSolve(largeModel, "3d", "auto", 5, 2) === true);
  check("manual 模式：小模型也不自动重算",
    FrameCompute.shouldAutoSolve(smallModel, "3d", "manual", 5, 2) === false);

  // 测试异步任务执行 + onStatus 通知 + 排队同槽取消
  const statusEvents = [];
  const off = FrameCompute.onStatus((st) => statusEvents.push(Object.assign({}, st)));

  const r0 = results[0];
  const pCancel = FrameCompute.run("solveAllCases", {
    baseCtx: r0.baseCtx, loadCaseStore: r0.compiled.loadCaseStore, opts: { autoSelfWeight: true }
  }, { slot: "static", label: "将被替换的静力任务" });

  // 立刻提交同槽新任务 → 旧任务应收到 cancelled 拒绝
  const pKeep = FrameCompute.run("solveAllCases", {
    baseCtx: r0.baseCtx, loadCaseStore: r0.compiled.loadCaseStore, opts: { autoSelfWeight: true }
  }, { slot: "static", label: "最新静力任务" });

  let cancelledOk = false;
  try { await pCancel; } catch (e) { cancelledOk = !!(e && e.cancelled); }
  const resKeep = await pKeep;
  off();

  check("同槽位新任务自动取消旧任务 (err.cancelled=true)", cancelledOk);
  check("最新异步任务完整返回有效工况结果",
    !!(resKeep && resKeep.result && resKeep.result.caseAnas && resKeep.result.caseAnas.D && resKeep.result.caseAnas.D.ok),
    `backend=${resKeep.backend}, ${resKeep.elapsedMs}ms`);
  check("onStatus 状态流经历 busy=true -> busy=false 闭环",
    statusEvents.some((s) => s.busy === true) && statusEvents[statusEvents.length - 1].busy === false,
    `events=${statusEvents.length}`);
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
process.exit(nFail > 0 ? 1 : 0);
