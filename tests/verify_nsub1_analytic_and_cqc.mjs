/* 综合验证：默认 NSUB=1 解析精度 + Hermite 弯曲渲染 + 紧凑 CQC 内存/性能 + 保留分段能力
 * 运行：node tests/verify_nsub1_analytic_and_cqc.mjs
 */
import { readFileSync } from "node:fs";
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
loadLib("compute_client.js");

const {
  FrameSolver, FrameLoadCases, FrameDesign,
  FrameResponseSpectrum, FrameOverallReport, FrameYJK
} = globalThis;

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}
function relErr(a, b) {
  return Math.abs(b) > 1e-12 ? Math.abs(a - b) / Math.abs(b) : Math.abs(a - b);
}
function nowMs() { return Number(process.hrtime.bigint()) / 1e6; }

console.log("FrameLab 默认 NSUB=1 解析精度、弯曲渲染与大规模 CQC 性能综合验证");

// ==================== 1. 解析挠度与精准内力站位（NSUB=1 vs 闭式解 & NSUB=5） ====================
console.log("\n## 1. NSUB=1 精确解析挠度与集中力/梯形精准内力站位");
{
  const L = 6.0, E = 3.0e7, nu = 0.2, b = 0.3, h = 0.6;
  const I = b * Math.pow(h, 3) / 12, EI = E * I;
  const G = E / (2 * (1 + nu)), GA = G * (5 / 6) * b * h;

  // 1A: 2D Timoshenko 简支梁均布荷载（默认不传 NSUB -> 默认 1）
  const q = -12;
  const m2 = {
    nodes: [
      { id: 1, x: 0, z: 0, bc: { ux: true, uz: true, ry: false } },
      { id: 2, x: L, z: 0, bc: { ux: false, uz: true, ry: false } }
    ],
    members: [{ id: 1, a: 1, b: 2, L, type: "beam" }],
    areas: [], cuts: []
  };
  const a2 = FrameSolver.solve({
    model: m2, memMat: { 1: { label: "C30", E, nu } }, memSec: { 1: { type: "rect", b, h } },
    memLoads: { 1: [{ type: "udl", q }] }
  });
  const exactTimoMm = (5 * Math.abs(q) * Math.pow(L, 4) / (384 * EI) + Math.abs(q) * L * L / (8 * GA)) * 1000;
  const exactM = Math.abs(q) * L * L / 8;
  const mid2D = Math.abs(FrameSolver.evalElemDisp(a2, a2.elems[0], L / 2)[2]) * 1000;
  check("默认不传 NSUB 时自动采用 NSUB=1", a2.elems.length === 1, `elems=${a2.elems.length}`);
  check("2D Timoshenko 简支梁 NSUB=1 跨中挠度与闭式解误差 < 1e-6",
    relErr(mid2D, exactTimoMm) < 1e-6 && relErr(a2.res.maxDisp, exactTimoMm) < 1e-6,
    `got=${mid2D.toFixed(6)}mm exact=${exactTimoMm.toFixed(6)}mm`);
  check("2D 简支梁 NSUB=1 跨中弯矩与 qL²/8 误差 < 1e-6",
    relErr(a2.res.maxM, exactM) < 1e-6, `got=${a2.res.maxM.toFixed(4)} exact=${exactM.toFixed(4)}`);

  // 1B: 3D 双端释放铰接梁均布荷载（NSUB=1）
  const m3Rel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: L, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } }
    ],
    members: [{ id: 1, a: 1, b: 2, L, type: "beam" }],
    areas: [], cuts: []
  };
  const a3Rel = FrameSolver.solve({
    model: m3Rel, NSUB: 1, memMat: { 1: { label: "C30", E, nu } }, memSec: { 1: { type: "rect", b, h } },
    memReleases: { 1: { startM: true, endM: true } },
    memLoads: { 1: [{ type: "udl", q: -10 }] }
  });
  const exactTimoRelMm = (5 * 10 * Math.pow(L, 4) / (384 * EI) + 10 * L * L / (8 * GA)) * 1000;
  const relDeflMm = FrameLoadCases.sampleMemberMaxRelDeflMm(a3Rel, m3Rel.members[0], { 1: m3Rel.nodes[0], 2: m3Rel.nodes[1] });
  check("3D 双端释放梁 NSUB=1 解析挠度与 Timoshenko 闭式解误差 < 1e-6",
    relErr(relDeflMm, exactTimoRelMm) < 1e-6 && relErr(a3Rel.res.maxDisp, exactTimoRelMm) < 1e-6,
    `relDefl=${relDeflMm.toFixed(6)}mm exact=${exactTimoRelMm.toFixed(6)}mm`);

  // 1C: 3D 非等分点集中力（a=0.37L）+ 梯形荷载组合（不同站位网格线性合并）
  const aPt = 0.37 * L, P = -50;
  const mPt = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: false, rz: false } },
      { id: 2, x: L, y: 0, z: 0, bc: { ux: false, uy: true, uz: true, rx: true, ry: false, rz: false } }
    ],
    members: [{ id: 1, a: 1, b: 2, L, type: "beam" }],
    areas: [], cuts: []
  };
  const aPt1 = FrameSolver.solve({
    model: mPt, NSUB: 1, memMat: { 1: { label: "C30", E, nu } }, memSec: { 1: { type: "rect", b, h } },
    memLoads: { 1: [{ type: "point", P, a: aPt }] }
  });
  const exactMpt = Math.abs(P) * aPt * (L - aPt) / L;
  const exactWptMm = (Math.abs(P) * aPt * aPt * (L - aPt) * (L - aPt) / (3 * EI * L) + Math.abs(P) * aPt * (L - aPt) / (GA * L)) * 1000;
  const gotWptMm = Math.abs(FrameSolver.evalElemDisp(aPt1, aPt1.elems[0], aPt)[2]) * 1000;
  const sL = FrameLoadCases.sampleMemberFromAna(aPt1, 1, aPt - 1e-4);
  const sR = FrameLoadCases.sampleMemberFromAna(aPt1, 1, aPt + 1e-4);
  check("3D 集中力(0.37L) NSUB=1 弯矩尖峰无削平且剪力跳变精确等于 P",
    relErr(aPt1.res.maxM, exactMpt) < 1e-5 && Math.abs((sR.V - sL.V) - P) < 1e-3,
    `M=${aPt1.res.maxM.toFixed(4)} vs ${exactMpt.toFixed(4)}, ΔV=${(sR.V - sL.V).toFixed(3)} vs ${P}`);
  check("3D 集中力(0.37L) NSUB=1 挠度与 Timoshenko 闭式解误差 < 1e-6",
    relErr(gotWptMm, exactWptMm) < 1e-6, `got=${gotWptMm.toFixed(6)}mm exact=${exactWptMm.toFixed(6)}mm`);

  // 组合工况（工况 D 为梯形荷载，工况 L 为集中力 -> 站位数不同，检验 combineAnas 合并与组合挠度）
  const lcs = {
    D: { nodeLoads: {}, memLoads: { 1: [{ type: "trap", c: 0.6, d: 5.4, q1: -8, q2: -16 }] }, areaLoads: {} },
    L: { nodeLoads: {}, memLoads: { 1: [{ type: "point", P: -30, a: 2.22 }] }, areaLoads: {} }
  };
  const solved1 = FrameLoadCases.solveAllCases(FrameSolver.solve, {
    model: mPt, NSUB: 1, memMat: { 1: { label: "C30", E, nu } }, memSec: { 1: { type: "rect", b, h } }
  }, lcs, { autoSelfWeight: false, solverMod: FrameSolver });
  const solved5 = FrameLoadCases.solveAllCases(FrameSolver.solve, {
    model: mPt, NSUB: 5, memMat: { 1: { label: "C30", E, nu } }, memSec: { 1: { type: "rect", b, h } }
  }, lcs, { autoSelfWeight: false, solverMod: FrameSolver });
  const comb1 = FrameLoadCases.combineAnas(solved1.caseAnas, { D: 1.0, L: 1.0 }, solved1.caseAnas.D);
  const comb5 = FrameLoadCases.combineAnas(solved5.caseAnas, { D: 1.0, L: 1.0 }, solved5.caseAnas.D);
  const deflC1 = FrameLoadCases.sampleMemberMaxRelDeflMm(comb1, mPt.members[0], { 1: mPt.nodes[0], 2: mPt.nodes[1] });
  const deflC5 = FrameLoadCases.sampleMemberMaxRelDeflMm(comb5, mPt.members[0], { 1: mPt.nodes[0], 2: mPt.nodes[1] });
  check("组合工况(梯形+集中力) NSUB=1 与 NSUB=5 最大弯矩/挠度精确一致 (< 0.2%)",
    relErr(comb1.res.maxM, comb5.res.maxM) < 0.002 && relErr(deflC1, deflC5) < 0.002,
    `M: ${comb1.res.maxM.toFixed(3)} vs ${comb5.res.maxM.toFixed(3)}, defl: ${deflC1.toFixed(4)} vs ${deflC5.toFixed(4)}mm`);

  // 1D: 规范梁配筋设计 GB 50010 §7.2 弹性挠度输入在 NSUB=1 下与 NSUB=5 一致
  const proj3 = FrameYJK.createDefaultProject({
    xSpacings: [6, 6], ySpacings: [6], stories: 2, firstHeight: 4.0, typicalHeight: 3.6,
    slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay"
  });
  const comp3 = FrameYJK.compile(proj3);
  const s3_1 = FrameLoadCases.solveAllCases(FrameSolver.solve, {
    model: comp3.model, NSUB: 1, AMESH: 2, memMat: comp3.memMat, memSec: comp3.memSec, memStiff: comp3.memStiff
  }, comp3.loadCaseStore, { autoSelfWeight: true, solverMod: FrameSolver });
  const s3_5 = FrameLoadCases.solveAllCases(FrameSolver.solve, {
    model: comp3.model, NSUB: 5, AMESH: 2, memMat: comp3.memMat, memSec: comp3.memSec, memStiff: comp3.memStiff
  }, comp3.loadCaseStore, { autoSelfWeight: true, solverMod: FrameSolver });
  const combos3 = FrameLoadCases.generateCombos(Object.keys(s3_1.caseAnas), "GB55001");
  const des1 = FrameDesign.runDesign({
    model: comp3.model, memMat: comp3.memMat, memSec: comp3.memSec, memRebar: comp3.memRebar,
    loadCaseStore: comp3.loadCaseStore, caseAnas: s3_1.caseAnas, combos: combos3, ana: s3_1.caseAnas.D
  });
  const des5 = FrameDesign.runDesign({
    model: comp3.model, memMat: comp3.memMat, memSec: comp3.memSec, memRebar: comp3.memRebar,
    loadCaseStore: comp3.loadCaseStore, caseAnas: s3_5.caseAnas, combos: combos3, ana: s3_5.caseAnas.D
  });
  const beamId = comp3.model.members.find((m) => m.type === "beam").id;
  const df1 = des1.members[beamId].deflDetail, df5 = des5.members[beamId].deflDetail;
  check("规范设计 GB 50010 梁弹性挠度 NSUB=1 非零且与 NSUB=5 偏差 < 0.5%",
    df1.elasticDeflK > 0.1 && relErr(df1.elasticDeflK, df5.elasticDeflK) < 0.005 && relErr(df1.val, df5.val) < 0.005,
    `elDefl: ${df1.elasticDeflK.toFixed(4)} vs ${df5.elasticDeflK.toFixed(4)}mm, f: ${df1.val.toFixed(3)} vs ${df5.val.toFixed(3)}mm`);

  // 1E: 两端全约束孤立单跨简支梁在 NSUB=1 下反应谱自动兜底成功
  const rsIso = FrameResponseSpectrum.run({
    solver: FrameSolver, model: m2, NSUB: 1,
    memMat: { 1: { label: "C30", E, nu } }, memSec: { 1: { type: "rect", b, h } },
    loadCaseStore: { D: { nodeLoads: {}, memLoads: { 1: [{ type: "udl", q: -20 }] }, areaLoads: {} } },
    overallCfg: FrameOverallReport.defaultConfig({ seismicIntensity: "7", periodFactor: 1.0, eigenCount: 3 }),
    method: "CQC"
  });
  check("两端全约束孤立简支梁在 NSUB=1 下自动兜底成功算出竖向模态",
    rsIso && rsIso.ok && rsIso.summary.T1 > 0.01,
    rsIso && rsIso.ok ? `T1=${rsIso.summary.T1.toFixed(4)}s` : (rsIso && rsIso.error));
}

// ==================== 2. 渲染显示精确与保留分段能力（无头 index.html Canvas） ====================
console.log("\n## 2. index.html 默认 NSUB=1、Hermite 平滑弯曲渲染、云图渐变与保留分段能力");
{
  const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
  const drawOps = [];
  function makeCtx(elId) {
    const store = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1 };
    let curPath = [];
    return new Proxy(store, {
      get(t, k) {
        if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
        if (k === "getImageData") return () => ({ data: [] });
        if (k === "beginPath") return () => { curPath = []; };
        if (k === "moveTo") return (x, y) => { curPath.push(["M", x, y]); };
        if (k === "lineTo") return (x, y) => { curPath.push(["L", x, y]); };
        if (k === "stroke") return () => {
          if (curPath.length >= 2) { drawOps.push({ el: elId, op: "stroke", strokeStyle: t.strokeStyle, path: curPath.slice() }); }
        };
        if (k === "fill" || k === "arc" || k === "closePath" || k === "save" || k === "restore" || k === "setTransform" || k === "clearRect" || k === "fillRect" || k === "strokeRect" || k === "fillText" || k === "strokeText" || k === "setLineDash" || k === "clip" || k === "translate" || k === "rotate") {
          return () => {};
        }
        return (k in t) ? t[k] : (() => undefined);
      },
      set(t, k, v) { t[k] = v; return true; }
    });
  }
  function makeEl(id) {
    const cls = new Set();
    const el = {
      _id: id, value: "", checked: false, textContent: "", innerHTML: "", title: "",
      width: 900, height: 640, clientWidth: 900, clientHeight: 640, scrollTop: 0,
      style: {}, dataset: {}, children: [], childNodes: [], parentNode: null, nextSibling: null,
      classList: {
        add(c) { cls.add(c); }, remove(c) { cls.delete(c); },
        toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
        contains(c) { return cls.has(c); }
      },
      _ls: {},
      addEventListener(ev, fn) { (this._ls[ev] = this._ls[ev] || []).push(fn); },
      removeEventListener() {}, appendChild(c) { this.children.push(c); return c; },
      insertBefore(c) { this.children.push(c); return c; }, remove() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 640 }; },
      getContext() { return makeCtx(id); },
      getAttribute() { return null; }, setAttribute() {}, removeAttribute() {},
      querySelector() { return null; }, querySelectorAll() { return []; }, getElementsByTagName() { return []; },
      click() { (this._ls.click || []).forEach((f) => f({ target: el })); },
      dispatchEvent(ev) { (this._ls[ev.type] || []).forEach((f) => f({ target: el })); },
      scrollIntoView() {}, focus() {}
    };
    return el;
  }
  const els = new Map();
  const getEl = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  globalThis.window = globalThis;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.devicePixelRatio = 1;
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.Event = class Event { constructor(t) { this.type = t; } };
  globalThis.alert = () => {};
  globalThis.document = {
    body: makeEl("body"), documentElement: makeEl("html"),
    getElementById: getEl, querySelector: () => null, querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    addEventListener: () => {}, removeEventListener: () => {}
  };
  for (const fn of ["load_cases.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "toolbox.js", "solver.js", "response_spectrum.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"]) {
    new Function(readFileSync(path.join(ROOT, fn), "utf8"))();
  }
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const mainJs = scripts.map((m) => m[1]).sort((a, b) => b.length - a.length)[0];
  new Function(mainJs)();

  const FL = globalThis.FrameLab;
  let st = FL.state();
  check("UI 初始默认段数 D.NSUB === 1", st.D.NSUB === 1, `D.NSUB=${st.D.NSUB}`);

  // 搭建单跨简支梁（NSUB=1，受均布荷载），检查位移云图渐变与弯曲弧线渲染
  st.model.nodes.length = 0; st.model.members.length = 0; st.model.areas.length = 0; st.model.cuts.length = 0;
  st.model.nodes.push(
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: false } },
    { id: 2, x: 6, y: 0, z: 0, bc: { ux: false, uz: true, ry: false } }
  );
  st.model.members.push({ id: 1, a: 1, b: 2, type: "beam" });
  st.memLoads[1] = [{ type: "udl", q: -20 }];
  st.D.dim = "2d"; st.D.NSUB = 1; st.D.view = "disp"; st.D.mag = 500; st.D.dispVar = "mag";
  drawOps.length = 0;
  FL.rebuild();
  st = FL.state();
  const rgbBeamOps = drawOps.filter((o) => o.el === "cv" && /^rgb\(/.test(o.strokeStyle || "") && o.path.length === 2);
  const distinctRgb = new Set(rgbBeamOps.map((o) => o.strokeStyle));
  const ys = rgbBeamOps.flatMap((o) => o.path.map((pt) => pt[2]));
  const ySpanPx = ys.length ? (Math.max(...ys) - Math.min(...ys)) : 0;
  check("NSUB=1 简支梁渲染为多段 Hermite 弯曲弧线（跨中显著下挠而非直线）且位移云图渐变 ≥3 色",
    st.ana.elems.length === 1 && rgbBeamOps.length >= 6 && distinctRgb.size >= 3 && ySpanPx > 5,
    `femElems=${st.ana.elems.length}, drawSegs=${rgbBeamOps.length}, colors=${distinctRgb.size}, sagPx=${ySpanPx.toFixed(1)}`);

  // 验证用户仍可调大 NSUB=5 与单杆 memDiv 供后续非线性细化
  st.D.NSUB = 5;
  FL.rebuild();
  st = FL.state();
  check("保留全局 NSUB 调整能力（设为 5 即切分 5 段）", st.ana.elems.length === 5, `elems=${st.ana.elems.length}`);
  st.D.NSUB = 1;
  st.memDiv[1] = { n: 4 };
  FL.rebuild();
  st = FL.state();
  check("保留单杆 memDiv 局部细分覆盖能力（设为 4 即切分 4 段）", st.ana.elems.length === 4, `elems=${st.ana.elems.length}`);

  // 恢复建筑模型测试懒加载振型预览
  delete st.memDiv[1];
  FL.resetDemo && FL.resetDemo();
  const rsUI = FL.runResponseSpectrum({ method: "CQC", silent: true });
  check("反应谱默认懒加载 modeAnas（初始不预拷贝，点击 previewMode 后按需生成）",
    rsUI && rsUI.ok && Array.isArray(rsUI.modeAnas) && rsUI.modeAnas.every((x) => x === null),
    `preAlloc=${rsUI.modeAnas.filter(Boolean).length}/${rsUI.modeAnas.length}`);
  FL.previewMode(1);
  check("previewMode(1) 按需毫秒级构建并缓存第 1 阶振型 ana",
    FL.state().ana && FL.state().ana.isModeShape === true && FL.state().ana.modeIndex === 1 && !!rsUI.modeAnas[0]);
}

// ==================== 3. 大规模框剪 CQC 性能与内存基准（18F 10x3 + 30F 10x4） ====================
console.log("\n## 3. 大规模框剪 CQC 反应谱性能与峰值内存基准（7度 II类场地）");
function benchBuilding(label, stories, bx, by, nsub, amesh, numModes) {
  const matC40 = { label: "C40", E: 3.25e7, nu: 0.20 };
  const matC30 = { label: "C30", E: 3.00e7, nu: 0.20 };
  const proj = FrameYJK.createDefaultProject({
    xSpacings: Array(bx).fill(6.0), ySpacings: Array(by).fill(6.0),
    stories, firstHeight: 4.5, typicalHeight: 3.6,
    mat: matC40, colSec: { type: "rect", b: 0.70, h: 0.70 }, beamSec: { type: "rect", b: 0.30, h: 0.65 },
    slabT: 0.12, slabD: -5.0, slabL: -2.0, slabLoadMode: "twoWay", slabAssumption: "rigid"
  });
  proj.stdFloors.forEach((sf) => {
    const nodeAt = new Map();
    sf.nodes.forEach((n) => nodeAt.set(`${Math.round(n.x / 6.0)},${Math.round(n.y / 6.0)}`, n.id));
    const midY0 = Math.floor(by / 2), midY1 = Math.min(by, midY0 + 1);
    const walls = [
      [Math.floor(bx / 2) - 1, 0, Math.floor(bx / 2), 0], [Math.floor(bx / 2), 0, Math.floor(bx / 2) + 1, 0],
      [Math.floor(bx / 2) - 1, by, Math.floor(bx / 2), by], [Math.floor(bx / 2), by, Math.floor(bx / 2) + 1, by],
      [0, midY0, 0, midY1], [bx, midY0, bx, midY1],
      [3, midY0, 3, midY1], [bx - 3, midY0, bx - 3, midY1]
    ];
    for (const [x1, y1, x2, y2] of walls) {
      const a = nodeAt.get(`${x1},${y1}`), b = nodeAt.get(`${x2},${y2}`);
      if (a && b) FrameYJK.addStdWall(sf, a, b, { t: 0.25, mat: matC40 });
    }
    (sf.beams || []).forEach((b) => { b.mat = { ...matC30 }; });
  });
  const compiled = FrameYJK.compile(proj);
  const preset = FrameOverallReport.presetsForSystem("frame_wall", "7", "g2", "II", "2", "1");
  const cfg = FrameOverallReport.defaultConfig({
    ...preset, structSys: "frame_wall", seismicIntensity: "7", siteClass: "II", seismicGroup: "2",
    frameSeismicGrade: "g2", wallSeismicGrade: "g2", spectrumMethod: "CQC", seismicLevel: "frequent",
    eigenCount: numModes, eccentricity: true, rigidFloor: true
  });
  const t0 = nowMs();
  let peakHeap = process.memoryUsage().heapUsed;
  const rs = FrameResponseSpectrum.run({
    solver: FrameSolver,
    solverCtx: {
      model: compiled.model, NSUB: nsub, AMESH: amesh,
      memMat: compiled.memMat, memSec: compiled.memSec, memStiff: compiled.memStiff,
      areaMat: compiled.areaMat, areaSec: compiled.areaSec, memDiv: compiled.memDiv, areaDiv: compiled.areaDiv
    },
    model: compiled.model, memMat: compiled.memMat, memSec: compiled.memSec, memStiff: compiled.memStiff,
    areaMat: compiled.areaMat, areaSec: compiled.areaSec, memDiv: compiled.memDiv, areaDiv: compiled.areaDiv,
    loadCaseStore: compiled.loadCaseStore, overallCfg: cfg, method: "CQC", seismicLevel: "frequent",
    numModes, NSUB: nsub, AMESH: amesh,
    onProgress: () => {
      const h = process.memoryUsage().heapUsed;
      if (h > peakHeap) peakHeap = h;
    }
  });
  const ms = nowMs() - t0;
  peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  const s = rs.summary;
  console.log(
    `  [${label}] nodes=${compiled.model.nodes.length} mems=${compiled.model.members.length} walls=${compiled.model.areas.length} ` +
    `freeDOF=${rs.dofInfo.master + rs.dofInfo.slave} | ${(ms / 1000).toFixed(2)}s | peakHeap=${(peakHeap / 1048576).toFixed(1)}MB | ` +
    `T1=${s.T1.toFixed(3)}s Tt/T1=${s.periodRatio ? s.periodRatio.toFixed(3) : "-"} cumX=${s.cumMassX.toFixed(1)}% cumY=${s.cumMassY.toFixed(1)}% VEx=${s.baseShearEx.toFixed(0)}kN`
  );
  return { rs, ms, peakHeapMB: peakHeap / 1048576 };
}

const b18_15 = benchBuilding("18F 10x3 默认(NSUB=1,AMESH=2,15m)", 18, 10, 3, 1, 2, 15);
check("18F 10x3 默认 CQC (15阶) 耗时 < 8s、堆内存 < 300MB 且双向质量参与 >= 95%",
  b18_15.rs.ok && b18_15.ms < 8000 && b18_15.peakHeapMB < 300 && b18_15.rs.summary.cumMassX >= 95 && b18_15.rs.summary.cumMassY >= 95,
  `${(b18_15.ms / 1000).toFixed(2)}s, ${b18_15.peakHeapMB.toFixed(1)}MB`);

const b18_18 = benchBuilding("18F 10x3 默认(NSUB=1,AMESH=2,18m)", 18, 10, 3, 1, 2, 18);
check("18F 10x3 默认 CQC (18阶) 耗时 < 10s、堆内存 < 350MB 且零 OOM",
  b18_18.rs.ok && b18_18.ms < 10000 && b18_18.peakHeapMB < 350,
  `${(b18_18.ms / 1000).toFixed(2)}s, ${b18_18.peakHeapMB.toFixed(1)}MB`);

const b30_18 = benchBuilding("30F 10x4 超大规模(NSUB=1,AMESH=2,18m)", 30, 10, 4, 1, 2, 18);
check("30F 10x4 框剪 CQC (18阶) 稳定求解且堆内存 < 500MB、双向质量参与 >= 90%",
  b30_18.rs.ok && b30_18.peakHeapMB < 500 && b30_18.rs.summary.effMassOk,
  `${(b30_18.ms / 1000).toFixed(2)}s, ${b30_18.peakHeapMB.toFixed(1)}MB`);

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
process.exit(nFail === 0 ? 0 : 1);
