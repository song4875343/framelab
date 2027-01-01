import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Solver = require("../solver.js");
const Buckling = require("../buckling_analysis.js");
const EffLen = require("../effective_length.js");
const SecondOrder = require("../second_order.js");
const LoadCases = require("../load_cases.js");
const Design = require("../design.js");
const CalcBook = require("../calcbook.js");
const Overall = require("../overall_report.js");

globalThis.FrameSolver = Solver;
globalThis.FrameBuckling = Buckling;
globalThis.FrameEffLen = EffLen;
globalThis.FrameSecondOrder = SecondOrder;
globalThis.FrameLoadCases = LoadCases;
globalThis.FrameDesign = Design;
globalThis.FrameCalcBook = CalcBook;
globalThis.FrameOverallReport = Overall;

let pass = 0, fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log("  PASS:", name);
  } catch (err) {
    fail++;
    console.error("  FAIL:", name, "-", err && err.message ? err.message : err);
  }
}

function make2DFrame() {
  const model = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 3, x: 0, y: 0, z: 5 },
      { id: 4, x: 6, y: 0, z: 5 }
    ],
    members: [
      { id: 1, a: 1, b: 3, L: 5, type: "col" },
      { id: 2, a: 2, b: 4, L: 5, type: "col" },
      { id: 3, a: 3, b: 4, L: 6, type: "beam" }
    ]
  };
  const matS = { E: 2.06e8, nu: 0.3, rho: 7850, fy: 355000, label: "Q355" };
  const secC = { type: "I", h: 0.30, b: 0.20, tw: 0.008, tf: 0.012 };
  const secB = { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 };
  const memMat = { 1: matS, 2: matS, 3: matS };
  const memSec = { 1: secC, 2: secC, 3: secB };
  const loadCaseStore = {
    D: { nodeLoads: { 3: { fx: 0, fz: -350, my: 0 }, 4: { fx: 0, fz: -350, my: 0 } }, memLoads: {} },
    L: { nodeLoads: { 3: { fx: 0, fz: -250, my: 0 }, 4: { fx: 0, fz: -250, my: 0 } }, memLoads: {} },
    WX: { nodeLoads: { 3: { fx: 45, fz: 0, my: 0 } }, memLoads: {} }
  };
  const combos = [
    { id: "U1", name: "1.3D+1.5L", enabled: true, category: "ULS", factors: { D: 1.3, L: 1.5 } },
    { id: "U2", name: "1.3D+1.5L+0.9WX", enabled: true, category: "ULS", factors: { D: 1.3, L: 1.5, WX: 0.9 } }
  ];
  const caseAnas = {
    D: Solver.solve({ model, dim: "2d", memMat, memSec, nodeLoads: loadCaseStore.D.nodeLoads, memLoads: {} }),
    L: Solver.solve({ model, dim: "2d", memMat, memSec, nodeLoads: loadCaseStore.L.nodeLoads, memLoads: {} }),
    WX: Solver.solve({ model, dim: "2d", memMat, memSec, nodeLoads: loadCaseStore.WX.nodeLoads, memLoads: {} })
  };
  const ana = LoadCases.combineAnas(caseAnas, combos[1].factors, caseAnas.D);
  return { model, memMat, memSec, loadCaseStore, combos, caseAnas, ana };
}

function make3DSteelFrame() {
  const model = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 3, x: 6, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 4, x: 0, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 5, x: 0, y: 0, z: 4.5 },
      { id: 6, x: 6, y: 0, z: 4.5 },
      { id: 7, x: 6, y: 5, z: 4.5 },
      { id: 8, x: 0, y: 5, z: 4.5 }
    ],
    members: [
      { id: 1, a: 1, b: 5, L: 4.5, type: "col" },
      { id: 2, a: 2, b: 6, L: 4.5, type: "col" },
      { id: 3, a: 3, b: 7, L: 4.5, type: "col" },
      { id: 4, a: 4, b: 8, L: 4.5, type: "col" },
      { id: 5, a: 5, b: 6, L: 6.0, type: "beam" },
      { id: 6, a: 7, b: 8, L: 6.0, type: "beam" },
      { id: 7, a: 5, b: 8, L: 5.0, type: "beam" },
      { id: 8, a: 6, b: 7, L: 5.0, type: "beam" }
    ]
  };
  const matS = { E: 2.06e8, nu: 0.3, rho: 7850, fy: 355000, label: "Q355" };
  const secC = { type: "I", h: 0.30, b: 0.25, tw: 0.008, tf: 0.012 };
  const secB = { type: "I", h: 0.35, b: 0.20, tw: 0.008, tf: 0.012 };
  const memMat = {}, memSec = {};
  model.members.forEach(m => { memMat[m.id] = matS; memSec[m.id] = m.type === "col" ? secC : secB; });
  const loadCaseStore = {
    D: { nodeLoads: { 5: { fz: -300 }, 6: { fz: -300 }, 7: { fz: -300 }, 8: { fz: -300 } }, memLoads: {} },
    L: { nodeLoads: { 5: { fz: -200 }, 6: { fz: -200 }, 7: { fz: -200 }, 8: { fz: -200 } }, memLoads: {} },
    WX: { nodeLoads: { 5: { fx: 30 }, 8: { fx: 30 } }, memLoads: {} }
  };
  const combos = [
    { id: "U1", name: "1.3D+1.5L", enabled: true, category: "ULS", factors: { D: 1.3, L: 1.5 } },
    { id: "U2", name: "1.3D+1.5L+0.9WX", enabled: true, category: "ULS", factors: { D: 1.3, L: 1.5, WX: 0.9 } }
  ];
  const caseAnas = {
    D: Solver.solve({ model, dim: "3d", memMat, memSec, nodeLoads: loadCaseStore.D.nodeLoads, memLoads: {} }),
    L: Solver.solve({ model, dim: "3d", memMat, memSec, nodeLoads: loadCaseStore.L.nodeLoads, memLoads: {} }),
    WX: Solver.solve({ model, dim: "3d", memMat, memSec, nodeLoads: loadCaseStore.WX.nodeLoads, memLoads: {} })
  };
  const ana = LoadCases.combineAnas(caseAnas, combos[1].factors, caseAnas.D);
  return { model, memMat, memSec, loadCaseStore, combos, caseAnas, ana };
}

console.log("=== 钢结构多方法稳定校核同台对比验证 (3 vs 4 vs 5 + 3D 多阶屈曲) ===");

check("2D 框架选方法四 (§5.4) 自动附带 方法三 vs 方法四 对比", () => {
  const f = make2DFrame();
  const res = Design.runDesign({
    model: f.model, dim: "2d", memMat: f.memMat, memSec: f.memSec,
    ana: f.ana, caseAnas: f.caseAnas, combos: f.combos, loadCaseStore: f.loadCaseStore,
    inPlaneMethod: "second_order_elastic", codeSteel: "GB50017-2017", solveFn: Solver.solve
  });
  const cmp = res.stabilityCompare;
  assert.ok(cmp, "应生成 stabilityCompare");
  assert.deepEqual(cmp.methods, ["buckling", "second_order_elastic"]);
  assert.equal(cmp.m4SolveSource, "primary");
  assert.equal(cmp.rows.length, 3);
  assert.ok(cmp.summaries.buckling.maxEta > 0 && cmp.summaries.second_order_elastic.maxEta > 0);
  const html = CalcBook.renderStabilityAuditHtml({ model: f.model, designRes: res, memMat: f.memMat, memSec: f.memSec, isLight: true });
  assert.ok(html.includes("多方法稳定校核同台对比") && html.includes("方法三") && html.includes("方法四"));
  assert.ok(!html.includes("NaN") && !html.includes("undefined"), "对比 HTML 不得含 NaN/undefined");
  console.log(`    [2D 3vs4] M3 ηmax=${cmp.summaries.buckling.maxEta.toFixed(3)}, M4 ηmax=${cmp.summaries.second_order_elastic.maxEta.toFixed(3)}, λcr=${cmp.bucklingMeta.lambdaCr.toFixed(2)}`);
});

check("2D 框架选方法五 (§5.5) 默认同刚度 → 复用二阶解输出 3 vs 4 vs 5", () => {
  const f = make2DFrame();
  const res = Design.runDesign({
    model: f.model, dim: "2d", memMat: f.memMat, memSec: f.memSec,
    ana: f.ana, caseAnas: f.caseAnas, combos: f.combos, loadCaseStore: f.loadCaseStore,
    inPlaneMethod: "direct_elastic", codeSteel: "GB50017-2017", solveFn: Solver.solve
  });
  const cmp = res.stabilityCompare;
  assert.ok(cmp);
  assert.deepEqual(cmp.methods, ["buckling", "second_order_elastic", "direct_elastic"]);
  assert.equal(cmp.m4SolveSource, "shared_same_stiffness");
  assert.ok(cmp.summaries.direct_elastic.maxEta > 0);
  console.log(`    [2D 同刚度 3vs4vs5] M3=${cmp.summaries.buckling.maxEta.toFixed(3)}, M4=${cmp.summaries.second_order_elastic.maxEta.toFixed(3)}, M5=${cmp.summaries.direct_elastic.maxEta.toFixed(3)}`);
});

check("2D 框架选方法五 + 刚度折减(EI=0.80) → 方法四独立重算未折减 P-Δ", () => {
  const f = make2DFrame();
  const res = Design.runDesign({
    model: f.model, dim: "2d", memMat: f.memMat, memSec: f.memSec,
    ana: f.ana, caseAnas: f.caseAnas, combos: f.combos, loadCaseStore: f.loadCaseStore,
    inPlaneMethod: "direct_elastic", damEiFactor: 0.80, damEaFactor: 0.80,
    codeSteel: "GB50017-2017", solveFn: Solver.solve
  });
  const cmp = res.stabilityCompare;
  assert.ok(cmp);
  assert.equal(cmp.m4SolveSource, "independent_unreduced", "刚度口径不同时方法四必须独立重算未折减二阶解");
  assert.ok(Math.abs((cmp.m4SecondOrder.eiFactor || 1) - 1.0) < 1e-6, "方法四刚度折减系数必须为 1.0");
  assert.ok(Math.abs((cmp.m5SecondOrder.eiFactor || 1) - 0.80) < 1e-6, "方法五刚度折减系数应为 0.80");
  assert.ok(cmp.m5SecondOrder.maxAmpRatio > cmp.m4SecondOrder.maxAmpRatio, "折减刚度方法五位移放大应大于未折减方法四");
  console.log(`    [独立双算] M4(EI=1.0) amp=${cmp.m4SecondOrder.maxAmpRatio.toFixed(4)} vs M5(EI=0.8) amp=${cmp.m5SecondOrder.maxAmpRatio.toFixed(4)}`);
});

check("3D 空间钢框架选方法五 → 自动多阶屈曲(≥12阶) + 控制模态标注 + 3 vs 4 vs 5 报告", () => {
  const f = make3DSteelFrame();
  const res = Design.runDesign({
    model: f.model, dim: "3d", memMat: f.memMat, memSec: f.memSec,
    ana: f.ana, caseAnas: f.caseAnas, combos: f.combos, loadCaseStore: f.loadCaseStore,
    inPlaneMethod: "direct_elastic", codeSteel: "GB50017-2017", solveFn: Solver.solve,
    bucklingCfg: { numModes: 6 }
  });
  const cmp = res.stabilityCompare;
  assert.ok(cmp, "3D 应生成 stabilityCompare");
  assert.equal(cmp.is3D, true);
  assert.deepEqual(cmp.methods, ["buckling", "second_order_elastic", "direct_elastic"]);
  assert.ok(cmp.bucklingMeta.numModesSolved >= 12, `3D 应自动多算至 ≥12 阶，实际 ${cmp.bucklingMeta.numModesSolved}`);
  assert.equal(cmp.bucklingMeta.autoExpandedModes, true, "应标记自动扩阶");
  const colRow = cmp.rows.find(r => r.mid === 1);
  assert.ok(colRow && colRow.m3 && /^B\d+/.test(colRow.m3.sourceTagX), `3D 柱应记录控制模态号，实际 ${colRow?.m3?.sourceTagX}`);
  const html = CalcBook.renderStabilityAuditHtml({ model: f.model, designRes: res, memMat: f.memMat, memSec: f.memSec, isLight: true });
  assert.ok(html.includes("自动扩阶") && html.includes("方法五"));
  assert.ok(html.includes("全局特征值屈曲多阶模态与方向覆盖明细"), "方法五稳定报告必须显示完整多阶屈曲模态表");
  assert.ok(html.includes("B1") && html.includes("B2") && html.includes("B3"), "报告中必须能看到多阶模态 B1/B2/B3");
  assert.equal(res.secondOrder.imperfectionSource, "multi_mode_plus_notional", "3D 复杂结构默认应启用多模态缺陷+假想力联合包络");
  assert.ok(res.secondOrder.imperfectionModes.length >= 2, `应纳入多阶缺陷模态，实际 ${res.secondOrder.imperfectionModes.join(",")}`);
  assert.ok(res.secondOrder.notionalDirs.some(d => d.includes("B1")) && res.secondOrder.notionalDirs.some(d => d.includes("pX") || d.includes("Hnx")),
    "缺陷方向包络应同时含屈曲模态与楼层假想力");
  assert.ok(html.includes('data-imp-mode="1"') && html.includes('data-imp-mode="2"'), "报告中应提供多阶缺陷模态预览按钮");
  assert.ok(!html.includes("NaN") && !html.includes("undefined"), "3D 对比 HTML 不得含 NaN/undefined");
  console.log(`    [3D 多模态+假想力] src=${res.secondOrder.imperfectionSource}, impModes=[${res.secondOrder.imperfectionModes.join(",")}], dirs=${res.secondOrder.notionalDirs.length}组, solved=${cmp.bucklingMeta.numModesSolved}阶, M3=${cmp.summaries.buckling.maxEta.toFixed(3)}, M4=${cmp.summaries.second_order_elastic.maxEta.toFixed(3)}, M5=${cmp.summaries.direct_elastic.maxEta.toFixed(3)}`);
});

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
if (fail > 0) process.exit(1);
