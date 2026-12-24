/* FrameLab 四项工程与界面修复专项验证（纯 Node 运行）：
 *   1. 结果面板「位移变形」专页、画布位移数值标注、结果工具条「拉伸3D」直达开关
 *   2. 拉伸实体 3D 位移云图多色渐变（修复全杆单色）、平滑连续扫掠无环缝、面板可调曲线段数
 *   3. YJK 同构合并不再污染高层支座、分台阶柱底自动支座 + 转换梁柱不误设支座 + 状态栏多标高提示与“已知晓”归零
 *   4. 节点约束信息可实时修改（含 6DOF 独立勾选、延迟占位模型不丢支座、YJK 持久化写回与恢复自动）
 * 运行：node tests/verify_ui_disp_extrude_yjk_bc.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

// ==================== 构建带线性渐变和节点树能力的无头 DOM / Canvas ====================
const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
const drawOps = [];
const textOps = [];

function makeCtx(elId) {
  const store = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1 };
  let curPath = [];
  return new Proxy(store, {
    get(t, k) {
      if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
      if (k === "getImageData") return () => ({ data: [] });
      if (k === "createLinearGradient") return (x0, y0, x1, y1) => {
        const stops = [];
        return {
          _grad: true, x0, y0, x1, y1, stops,
          addColorStop(pos, col) { stops.push([pos, col]); }
        };
      };
      if (k === "beginPath") return () => { curPath = []; };
      if (k === "moveTo") return (x, y) => { curPath.push(["M", x, y]); };
      if (k === "lineTo") return (x, y) => { curPath.push(["L", x, y]); };
      if (k === "stroke") return () => {
        if (curPath.length >= 2) { drawOps.push({ el: elId, op: "stroke", style: t.strokeStyle, lw: t.lineWidth, path: curPath.slice() }); }
      };
      if (k === "fill") return () => {
        if (curPath.length >= 3) { drawOps.push({ el: elId, op: "fill", style: t.fillStyle, path: curPath.slice() }); }
      };
      if (k === "fillText") return (txt, x, y) => { textOps.push({ el: elId, txt: String(txt), x, y, fillStyle: t.fillStyle }); };
      if (k === "arc" || k === "closePath" || k === "save" || k === "restore" || k === "setTransform" || k === "clearRect" || k === "fillRect" || k === "strokeRect" || k === "strokeText" || k === "setLineDash" || k === "clip" || k === "translate" || k === "rotate") {
        return () => {};
      }
      return (k in t) ? t[k] : (() => undefined);
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}

function makeEl(id, tagName) {
  const cls = new Set();
  const attrs = {};
  const el = {
    _id: id, tagName: (tagName || "DIV").toUpperCase(), type: "",
    value: "", checked: false, textContent: "", innerHTML: "", title: "",
    width: 900, height: 640, clientWidth: 900, clientHeight: 640, scrollTop: 0,
    style: {}, dataset: {}, children: [], childNodes: [], parentNode: null, nextSibling: null,
    get firstChild() { return this.children[0] || null; },
    classList: {
      add(c) { cls.add(c); }, remove(c) { cls.delete(c); },
      toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
      contains(c) { return cls.has(c); }
    },
    _ls: {},
    addEventListener(ev, fn) { (this._ls[ev] = this._ls[ev] || []).push(fn); },
    removeEventListener() {},
    appendChild(c) {
      if (c && typeof c === "object") { c.parentNode = this; this.children.push(c); }
      return c;
    },
    insertBefore(c, ref) {
      if (!c) { return c; }
      c.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
      return c;
    },
    remove() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 640 }; },
    getContext() { return makeCtx(id); },
    getAttribute(k) { return (k in attrs) ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    removeAttribute(k) { delete attrs[k]; },
    querySelector(sel) { return findAll(this, sel)[0] || null; },
    querySelectorAll(sel) { return findAll(this, sel); },
    getElementsByTagName(tag) {
      const out = [], tU = String(tag).toUpperCase();
      (function walk(node) {
        (node.children || []).forEach((c) => {
          if (c.tagName === tU) out.push(c);
          walk(c);
        });
      })(this);
      return out;
    },
    click() { (this._ls.click || []).forEach((f) => f({ target: el })); },
    dispatchEvent(ev) { (this._ls[ev.type] || []).forEach((f) => f({ target: el })); },
    scrollIntoView() {}, focus() {}
  };
  return el;
}

function findAll(root, sel) {
  const out = [];
  const mAttr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel.trim());
  (function walk(node) {
    (node.children || []).forEach((c) => {
      if (mAttr && typeof c.getAttribute === "function") {
        const v = c.getAttribute(mAttr[1]);
        if (mAttr[2] !== undefined ? v === mAttr[2] : v !== null) out.push(c);
      }
      walk(c);
    });
  })(root);
  return out;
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
  body: makeEl("body", "BODY"), documentElement: makeEl("html", "HTML"),
  getElementById: getEl, querySelector: () => null, querySelectorAll: () => [],
  createElement: (tag) => makeEl("", tag),
  createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  addEventListener: () => {}, removeEventListener: () => {}
};

// 初始化 HTML 结构检查（静态断言结果条按钮与子标签存在）
console.log("FrameLab 四项工程与界面修复专项验证");

console.log("\n## 1. 结果面板位移专页、画布位移值与结果工具条「拉伸3D」");
check("结果工具条包含「位移值」(#rib-dispvals) 与「拉伸3D」(#rib-res-extrude) 按钮",
  html.includes('id="rib-dispvals"') && html.includes('id="rib-res-extrude"'),
  "ribbon buttons ok");
check("结果子标签包含「位移变形」专页 (data-rsubtab=\"disp\") 且含 #host-res-disp / #dchart / #disp-curve-segs",
  html.includes('data-rsubtab="disp"') && html.includes('id="host-res-disp"') && html.includes('id="dchart"') && html.includes('id="disp-curve-segs"'),
  "result disp tab ok");

for (const fn of ["load_cases.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "toolbox.js", "solver.js", "response_spectrum.js", "yjk_model.js", "rebar_plan.js", "yjk_ui.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"]) {
  new Function(readFileSync(path.join(ROOT, fn), "utf8"))();
}
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainJs = scripts.map((m) => m[1]).sort((a, b) => b.length - a.length)[0];
new Function(mainJs)();

const FL = globalThis.FrameLab;
const { FrameYJK } = globalThis;

{
  const st = FL.state();
  check("默认结果子标签为位移专页 D.resultSub === 'disp'", st.D.resultSub === "disp", "resultSub=" + st.D.resultSub);
  // 搭建简支梁验证位移面板读数与画布位移值标注
  st.model.nodes.length = 0; st.model.members.length = 0; st.model.areas.length = 0; st.model.cuts.length = 0;
  st.model.nodes.push(
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } },
    { id: 2, x: 6, y: 0, z: 0, bc: { ux: false, uy: true, uz: true, rx: false, ry: false, rz: false } }
  );
  st.model.members.push({ id: 1, a: 1, b: 2, type: "beam" });
  st.memLoads[1] = [{ type: "udl", q: -20 }];
  st.D.dim = "2d"; st.D.NSUB = 1; st.D.view = "disp"; st.D.mag = 500; st.D.dispVar = "mag";
  st.D.showDispVals = true;
  textOps.length = 0;
  FL.rebuild();

  const sumHtml = getEl("res-disp-summary").innerHTML;
  check("位移面板输出真实最大总位移与 Uz 极值", sumHtml.includes("最大总位移") && sumHtml.includes("mm") && sumHtml.includes("M1跨内"), sumHtml.replace(/<br\s*\/?>/g, " | "));
  const hasMidLabel = textOps.some((o) => o.el === "cv" && /\d+\.\d{2}/.test(o.txt));
  check("开启 showDispVals 后在画布标注跨中位移变形量 (mm)", hasMidLabel, "labels=" + textOps.filter((o) => o.el === "cv").map((o) => o.txt).slice(0, 6).join(","));

  // 测试结果面板拉伸开关同步
  const resEx = getEl("res-extrude-chk");
  resEx.checked = true;
  resEx.dispatchEvent(new Event("change"));
  check("结果面板勾选「拉伸截面(3D)」立即同步 D.showExtrude === true", st.D.showExtrude === true && getEl("showExtrude").checked === true);

  // 曲线分段同时控制杆件沿跨位移图，且切换选项后立即刷新图表
  FL.selectMember(1);
  FL.rebuild();
  const chartSegSel = getEl("disp-curve-segs");
  function chartCurvePointsAfter(seg) {
    chartSegSel.value = String(seg);
    drawOps.length = 0;
    chartSegSel.dispatchEvent(new Event("change"));
    const paths = drawOps.filter((o) => o.el === "dchart" && o.op === "stroke").map((o) => o.path.length);
    return paths.length ? Math.max.apply(null, paths) : 0;
  }
  const chartN5 = chartCurvePointsAfter(5), chartN16 = chartCurvePointsAfter(16);
  check("「曲线分段」切换后立即重绘杆件沿跨位移图 (5段=6点, 16段=17点)",
    chartN5 === 6 && chartN16 === 17,
    `curvePoints(5)=${chartN5}, curvePoints(16)=${chartN16}`);
  FL.selectNode(1); // 清除杆件选中，避免后续拉伸渐变测试走选中色分支
}

// ==================== 2. 拉伸 3D 位移云图渐变 + 平滑扫掠 + 可调分段 ====================
console.log("\n## 2. 拉伸实体 3D 位移云图多色渐变、无缝扫掠与面板可调段数");
{
  const st = FL.state();
  st.D.showExtrude = true;
  st.D.view = "disp";
  st.D.mag = 500;
  st.D.dispCurveSegs = 0; // 自动平滑
  drawOps.length = 0;
  FL.draw();

  const gradFills = drawOps.filter((o) => o.el === "cv" && o.op === "fill" && o.style && o.style._grad);
  const gradStrokes = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.style && o.style._grad);
  const distinctCols = new Set();
  gradFills.forEach((f) => f.style.stops.forEach((s) => distinctCols.add(s[1])));
  check("自动光滑保留线框与拉伸实体连续渐变，且云图色阶 ≥ 4 色",
    gradFills.length >= 8 && gradStrokes.length >= 6 && distinctCols.size >= 4,
    `gradQuads=${gradFills.length}, gradLines=${gradStrokes.length}, distinctColors=${distinctCols.size}`);

  // 手动分段应使用逐段单色，才能直观看清分段数量与边界（5段 vs 16段）
  const segSel = getEl("disp-curve-segs");
  function solidQuadStats(seg) {
    segSel.value = String(seg);
    segSel.dispatchEvent(new Event("change"));
    drawOps.length = 0; FL.draw();
    const quads = drawOps.filter((o) => o.el === "cv" && o.op === "fill" && o.path.length === 4);
    return {
      n: quads.length,
      grads: quads.filter((o) => o.style && o.style._grad).length,
      colors: new Set(quads.filter((o) => typeof o.style === "string").map((o) => o.style)).size
    };
  }
  const ext5 = solidQuadStats(5), ext16 = solidQuadStats(16);
  check("手动曲线分段调节拉伸实体密度，且每段单色、不使用渐变 (16段 > 5段)",
    ext16.n > ext5.n && ext5.n >= 4 && ext16.n >= 12 && ext5.grads === 0 && ext16.grads === 0 && ext16.colors >= 4,
    `quads(5)=${ext5.n}, quads(16)=${ext16.n}, grads=${ext5.grads}/${ext16.grads}, colors(16)=${ext16.colors}`);

  st.D.showExtrude = false;
  segSel.value = "8";
  segSel.dispatchEvent(new Event("change"));
  drawOps.length = 0; FL.draw();
  const wireGrads = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.style && o.style._grad);
  const wireSolid = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.path.length === 2 && /^rgb\(/.test(o.style || ""));
  check("手动曲线分段的线框变形图同样逐段单色，不创建渐变色",
    wireSolid.length >= 8 && wireGrads.length === 0 && new Set(wireSolid.map((o) => o.style)).size >= 3,
    `solidLines=${wireSolid.length}, gradLines=${wireGrads.length}, colors=${new Set(wireSolid.map((o) => o.style)).size}`);
  st.D.showExtrude = true;
}

// ==================== 3. YJK 多层支座修复 + 分台阶判定 + 状态栏已知晓 ====================
console.log("\n## 3. YJK 多层支座污染修复、分台阶自动判定与状态栏「已知晓」归零");
{
  // 3A: 构造 3 层完全相同平面布置的自由框架（1F/2F/3F 同构，逆向转 YJK 后合并为 1 个共享 SF1）
  const projSame = FrameYJK.createDefaultProject({
    xSpacings: [6], ySpacings: [6], stories: 3, firstHeight: 3.6, typicalHeight: 3.6, slabD: 0, slabL: 0
  });
  projSame.stdFloors.forEach((sf) => { sf.slabs = []; });
  const bakedSame = FrameYJK.compile(projSame);
  const revSame = FrameYJK.fromFreeModel({
    model: Object.assign({}, bakedSame.model, { storyMeta: undefined }),
    memMat: bakedSame.memMat, memSec: bakedSame.memSec, memRebar: bakedSame.memRebar,
    loadCaseStore: bakedSame.loadCaseStore
  });
  const recompSame = FrameYJK.compile(revSame.yjkProject);
  const supNodes = recompSame.model.nodes.filter((n) => n.bc && (n.bc.ux || n.bc.uy || n.bc.uz || n.bc.rx || n.bc.ry || n.bc.rz));
  const upperSups = supNodes.filter((n) => n.z > 0.01);
  check("3 层同构框架逆向转 YJK 合并为 1 个标准层后，仅底层 z=0 有 4 个支座、高层 0 支座",
    revSame.summary.nStdFloors === 1 && supNodes.length === 4 && upperSups.length === 0,
    `stdFloors=${revSame.summary.nStdFloors}, totalSup=${supNodes.length}, upperSup=${upperSups.length}`);
  check("单一基础标高模型诊断提示为 0 条",
    (recompSame.diagnostics || []).length === 0,
    `diag=${(recompSame.diagnostics || []).length}`);

  // 3B: 分台阶基础 + 转换梁上托柱测试
  // 1F (z=0..4): 左跨 x=0..6, y=0..6，并在 (3,0,4) 有一根 1F 主梁经过（模拟转换梁节点）
  // 2F (z=4..8): 扩展到 x=0..12，右端 x=12 处两根柱下方既无下层柱也无梁连接 -> 应自动设分台阶支座；
  //              (3,0,4) 处托柱下端连着 1F 转换梁 -> 不应设支座！
  const projStep = {
    ver: 1,
    activeViewTarget: { kind: "std", id: "SF1" },
    activeStoryId: "ST1",
    grids: [FrameYJK.createGrid({ id: "G1", xSpacings: [3, 3, 6], ySpacings: [6] })],
    axisLines: [],
    stdFloors: [
      FrameYJK.createEmptyStdFloor("SF1", "首层", 4.0),
      FrameYJK.createEmptyStdFloor("SF2", "二层含台阶扩展", 4.0)
    ],
    storyAssembly: [
      { id: "ST1", storyNo: 1, name: "1F", stdFloorId: "SF1", height: 4.0, baseElev: 0, topElev: 4.0 },
      { id: "ST2", storyNo: 2, name: "2F", stdFloorId: "SF2", height: 4.0, baseElev: 4.0, topElev: 8.0 }
    ],
    spaceLayer: FrameYJK.createEmptySpaceLayer(),
    nodeBcOverrides: {},
    acknowledgedNotices: {}
  };
  const sf1 = projStep.stdFloors[0], sf2 = projStep.stdFloors[1];
  // SF1: (0,0),(3,0),(6,0),(0,6),(6,6)，柱在 4 个角点，(3,0) 无柱但有梁 (0,0)-(3,0)-(6,0)
  const n1_00 = FrameYJK.findOrAddStdNode(sf1, 0, 0);
  const n1_30 = FrameYJK.findOrAddStdNode(sf1, 3, 0);
  const n1_60 = FrameYJK.findOrAddStdNode(sf1, 6, 0);
  const n1_06 = FrameYJK.findOrAddStdNode(sf1, 0, 6);
  const n1_66 = FrameYJK.findOrAddStdNode(sf1, 6, 6);
  [n1_00, n1_60, n1_06, n1_66].forEach((n) => FrameYJK.addStdColumn(sf1, n.id));
  FrameYJK.addStdBeam(sf1, n1_00.id, n1_30.id);
  FrameYJK.addStdBeam(sf1, n1_30.id, n1_60.id);
  FrameYJK.addStdBeam(sf1, n1_06.id, n1_66.id);
  FrameYJK.addStdBeam(sf1, n1_00.id, n1_06.id);
  FrameYJK.addStdBeam(sf1, n1_60.id, n1_66.id);

  // SF2: 原 4 角柱 + 转换梁上托柱 (3,0) + 台阶外扩柱 (12,0), (12,6)
  const n2_00 = FrameYJK.findOrAddStdNode(sf2, 0, 0);
  const n2_30 = FrameYJK.findOrAddStdNode(sf2, 3, 0);
  const n2_60 = FrameYJK.findOrAddStdNode(sf2, 6, 0);
  const n2_120 = FrameYJK.findOrAddStdNode(sf2, 12, 0);
  const n2_06 = FrameYJK.findOrAddStdNode(sf2, 0, 6);
  const n2_66 = FrameYJK.findOrAddStdNode(sf2, 6, 6);
  const n2_126 = FrameYJK.findOrAddStdNode(sf2, 12, 6);
  [n2_00, n2_30, n2_60, n2_120, n2_06, n2_66, n2_126].forEach((n) => FrameYJK.addStdColumn(sf2, n.id));
  FrameYJK.addStdBeam(sf2, n2_00.id, n2_30.id);
  FrameYJK.addStdBeam(sf2, n2_30.id, n2_60.id);
  FrameYJK.addStdBeam(sf2, n2_60.id, n2_120.id);
  FrameYJK.addStdBeam(sf2, n2_06.id, n2_66.id);
  FrameYJK.addStdBeam(sf2, n2_66.id, n2_126.id);
  FrameYJK.addStdBeam(sf2, n2_00.id, n2_06.id);
  FrameYJK.addStdBeam(sf2, n2_60.id, n2_66.id);
  FrameYJK.addStdBeam(sf2, n2_120.id, n2_126.id);

  const compStep = FrameYJK.compile(projStep);
  const findAt = (x, y, z) => compStep.model.nodes.find((n) => Math.hypot(n.x - x, n.y - y, n.z - z) < 1e-3);
  const hasSup = (n) => !!(n && n.bc && (n.bc.ux || n.bc.uy || n.bc.uz || n.bc.rx || n.bc.ry || n.bc.rz));
  const nStepA = findAt(12, 0, 4), nStepB = findAt(12, 6, 4);
  const nTransfer = findAt(3, 0, 4), nOnCol = findAt(6, 0, 4), nGround = findAt(0, 0, 0);

  check("分台阶 2F 无梁落地柱 (12,0,4) 与 (12,6,4) 自动设置固定支座",
    hasSup(nStepA) && nStepA._bcSource === "autoStepped" && hasSup(nStepB) && nStepB._bcSource === "autoStepped",
    `src=${nStepA && nStepA._bcSource}/${nStepB && nStepB._bcSource}`);
  check("转换梁上托柱底节点 (3,0,4) 有梁连接 -> 不误设支座；下层柱顶 (6,0,4) -> 不误设支座",
    !hasSup(nTransfer) && !hasSup(nOnCol) && hasSup(nGround),
    `transferSup=${hasSup(nTransfer)}, onColSup=${hasSup(nOnCol)}, groundSup=${hasSup(nGround)}`);
  check("编译诊断检测到多标高基础提示 (multi_base_elev, 2 个标高)",
    compStep.diagnostics.length === 1 && compStep.diagnostics[0].id === "multi_base_elev" && compStep.diagnostics[0].details.length === 2,
    compStep.diagnostics[0] && compStep.diagnostics[0].title);

  // 3C: 在宿主 UI 中加载该分台阶 YJK 工程，验证状态栏提示 -> 点击详情 -> 勾选已知晓 -> 归零
  getEl("noticePopover").classList.add("hidden"); // 模拟 HTML 初始 class="notice-pop hidden"
  FL.yjk.enterWithProject(projStep);
  const badge = getEl("sb-notice-btn");
  check("基础不在同一标高时，状态栏提示徽章显示「⚠ 提示 1」",
    badge.textContent.includes("提示 1") && badge.classList.contains("has-warn"),
    `badge="${badge.textContent}"`);
  badge.click(); // 打开详情浮窗
  const ackCb = getEl("noticePopBody").querySelector('[data-notice-ack="multi_base_elev"]');
  check("点击状态栏提示后浮窗展示明细与「已知晓」勾选框",
    !getEl("noticePopover").classList.contains("hidden") && !!ackCb);
  ackCb.checked = true;
  ackCb.dispatchEvent(new Event("change"));
  check("勾选「已知晓」后状态栏提示计数立即归零为「✓ 提示 0」",
    badge.textContent.includes("提示 0") && !badge.classList.contains("has-warn"),
    `badge="${badge.textContent}"`);
  // 若后续修改导致新增加一个支座标高（指纹变化），状态栏应自动重新提醒
  const topNode = FL.state().model.nodes.find((n) => Math.abs(n.z - 8) < 1e-3);
  FL.selectNode(topNode.id);
  getEl("nd-bc").value = "pin3d";
  getEl("nd-bc").dispatchEvent(new Event("change"));
  check("基础/支座标高分布变化后（指纹改变），状态栏自动重新提示「⚠ 提示 1」",
    badge.textContent.includes("提示 1") && badge.classList.contains("has-warn"),
    `badge="${badge.textContent}"`);
  // 还原该顶层节点为自由，使后续测试环境干净
  getEl("nd-bc").value = "free";
  getEl("nd-bc").dispatchEvent(new Event("change"));
}

// ==================== 4. 节点约束编辑（6DOF + YJK 持久化写回 + 占位不丢失） ====================
console.log("\n## 4. 节点约束信息实时可改、6DOF 自由度勾选与 YJK 重编译持久化");
{
  // 当前已在 YJK 模式（projStep），找到 z=0 的底层支座节点
  const st = FL.state();
  const baseNode = st.model.nodes.find((n) => Math.hypot(n.x - 0, n.y - 0, n.z - 0) < 1e-3);
  // 模拟选中该节点并把其约束从 fixed3d 改为 pin3d（仅勾选 Ux/Uy/Uz）
  FL.selectNode(baseNode.id);
  getEl("nd-bc").value = "pin3d";
  getEl("nd-bc").dispatchEvent(new Event("change"));
  check("YJK 模式下修改节点支座为 pin3d 立即生效 (ux=uy=uz=true, rx=ry=rz=false)",
    baseNode.bc.ux && baseNode.bc.uy && baseNode.bc.uz && !baseNode.bc.rx && !baseNode.bc.ry && !baseNode.bc.rz);

  // 触发完整重新编译，验证修改已持久化进 yjkProject.nodeBcOverrides、不会被冲掉！
  const recomp = FL.yjk.compile({ sync: true });
  const nAfter = recomp.model.nodes.find((n) => Math.hypot(n.x - 0, n.y - 0, n.z - 0) < 1e-3);
  check("YJK 重编译后，自定义节点约束持久化保留（不再被冲回 fixed3d）",
    nAfter && nAfter.bc.ux && nAfter.bc.uy && nAfter.bc.uz && !nAfter.bc.rx && !nAfter.bc.ry && !nAfter.bc.rz && nAfter._bcSource === "override",
    `src=${nAfter && nAfter._bcSource}`);

  // 显式将该支座取消为 free，验证重编译后依然为自由节点
  FL.selectNode(nAfter.id);
  getEl("nd-bc").value = "free";
  getEl("nd-bc").dispatchEvent(new Event("change"));
  const recompFree = FL.yjk.compile({ sync: true });
  const nFree = recompFree.model.nodes.find((n) => Math.hypot(n.x - 0, n.y - 0, n.z - 0) < 1e-3);
  check("YJK 模式下将支座改为「自由」重编译后仍保持无约束",
    nFree && !nFree.bc.ux && !nFree.bc.uy && !nFree.bc.uz && !nFree.bc.rx && !nFree.bc.ry && !nFree.bc.rz);

  // 点击「恢复自动」清空覆盖，验证恢复为自动底层固接
  FL.selectNode(nFree.id);
  getEl("nd-bc-reset").click();
  const nReset = FL.state().model.nodes.find((n) => Math.hypot(n.x - 0, n.y - 0, n.z - 0) < 1e-3);
  check("点击「恢复自动」清除手动覆盖后，恢复默认底层固接",
    nReset && nReset.bc.ux && nReset.bc.uy && nReset.bc.uz && nReset.bc.rx && nReset.bc.ry && nReset.bc.rz && nReset._bcSource === "autoBase");

  // 自由 6DOF 独立勾选测试（例如只勾 Uy + Rz -> custom）
  FL.selectNode(nReset.id);
  ["ux", "uy", "uz", "rx", "ry", "rz"].forEach((k) => { getEl("nd-bc-" + k).checked = (k === "uy" || k === "rz"); });
  getEl("nd-bc-uy").dispatchEvent(new Event("change"));
  const nCustom = FL.state().model.nodes.find((n) => n.id === nReset.id);
  check("6DOF 复选框支持任意自定义自由度组合并自动切换下拉为 custom",
    nCustom && !nCustom.bc.ux && nCustom.bc.uy && !nCustom.bc.uz && !nCustom.bc.rx && !nCustom.bc.ry && nCustom.bc.rz && getEl("nd-bc").value === "custom",
    `dropdown=${getEl("nd-bc").value}`);
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
process.exit(nFail > 0 ? 1 : 0);
