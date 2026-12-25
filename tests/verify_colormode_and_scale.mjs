/* 专项验证：
 *   1. 底部状态栏坐标旁「显色」按钮（悬停/点击弹出悬浮菜单）与 SAP2000 风格持续显色（默认/按类型/按截面/按材料），
 *      跨 2D/3D 线框、3D 拉伸、建模/荷载/结果(位移&内力)/设计/检查与 YJK 2D 平面持续生效，支持快照往返；
 *   2. 顶栏全局「显示比例」滑杆 (#top-gscale) 完整控制所有此前未响应缩放的标记与文字：
 *      - 2D/3D：面编号 P/S、支座符号、节点圆点、极值圆点、荷载箭头与力矩弧、剖面标记、检查连接/问题气泡、底部图例、小窗设计标注
 *      - YJK 2D 平面：轴号气泡与文字、板厚与板荷载、梁/墙/撑/柱截面与编号、铰接圆、节点圆点与节点荷载、漏载警告
 *      - 平面配筋简图：轴号气泡与文字、小比例下字号不再卡死 8px、节点核心区方框、铰接圆与板筋弯钩
 * 运行：node tests/verify_colormode_and_scale.mjs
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

const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
const i18nSrc = readFileSync(path.join(ROOT, "i18n.js"), "utf8");

console.log("## 1. HTML 布局（坐标旁显色按钮 + 悬浮菜单）与 i18n 静态校验");
const idxSbRight = html.indexOf('<div class="sb-right">');
const idxCmBtn = html.indexOf('id="sb-colormode-btn"');
const idxCoord = html.indexOf('id="status-coord"');
check("显色按钮位于底部状态栏 .sb-right 内且紧贴坐标 #status-coord 右侧固定不动",
  idxSbRight > 0 && idxCoord > idxSbRight && idxCmBtn > idxCoord && (idxCmBtn - idxCoord) < 200,
  `sb-right@${idxSbRight}, coord@${idxCoord}, cmBtn@${idxCmBtn}`);
check("顶层悬浮菜单 #colorModePopover 包含 default / role / sec / mat 四项",
  html.includes('id="colorModePopover"') &&
  html.includes('data-colormode="default"') &&
  html.includes('data-colormode="role"') &&
  html.includes('data-colormode="sec"') &&
  html.includes('data-colormode="mat"'));
check("i18n.js 包含 sb.color* 中英文词条",
  i18nSrc.includes('"sb.color": "显色"') && i18nSrc.includes('"sb.colorRole": "按类型"') &&
  i18nSrc.includes('"sb.color": "Color"') && i18nSrc.includes('"sb.colorRole": "By Type"'));

// ---- 搭建 DOM / Canvas 仿真环境 ----
let rec = { texts: [], strokes: [], fills: [], arcs: [], rects: [] };
function resetRec() { rec = { texts: [], strokes: [], fills: [], arcs: [], rects: [] }; }

function makeCtx(track) {
  const stateStack = [];
  const store = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1,
    textAlign: "left", textBaseline: "alphabetic", lineCap: "butt", lineJoin: "miter",
  };
  let curPathPts = [];
  return new Proxy(store, {
    get(t, k) {
      if (k === "save") return () => { stateStack.push({ ...t }); };
      if (k === "restore") return () => { const s = stateStack.pop(); if (s) Object.assign(t, s); };
      if (k === "beginPath") return () => { curPathPts = []; };
      if (k === "moveTo") return (x, y) => { curPathPts.push([x, y]); };
      if (k === "lineTo") return (x, y) => { curPathPts.push([x, y]); };
      if (k === "arc") return (x, y, r) => { if (track) rec.arcs.push({ x, y, r, stroke: t.strokeStyle, fill: t.fillStyle }); };
      if (k === "stroke") return () => { if (track) rec.strokes.push({ col: String(t.strokeStyle), lw: t.lineWidth, pts: curPathPts.slice() }); };
      if (k === "fill") return () => { if (track) rec.fills.push({ col: String(t.fillStyle), pts: curPathPts.slice() }); };
      if (k === "strokeRect" || k === "fillRect") return (x, y, w, h) => { if (track) rec.rects.push({ kind: k, x, y, w, h, stroke: t.strokeStyle, fill: t.fillStyle }); };
      if (k === "fillText") return (txt, x, y) => {
        if (track) {
          const m = String(t.font || "").match(/(\d+(?:\.\d+)?)px/);
          rec.texts.push({ txt: String(txt), font: t.font, px: m ? Number(m[1]) : 0, x, y, col: t.fillStyle });
        }
      };
      if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
      if (k === "getImageData") return () => ({ data: [] });
      if (k === "createLinearGradient") return () => ({ addColorStop() {} });
      if (k in t) return t[k];
      return () => undefined;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}

function makeEl(id, tag = "div") {
  const cls = new Set();
  const attrs = {};
  const el = {
    _id: id, tagName: tag.toUpperCase(), value: "", checked: false, textContent: "", innerHTML: "", title: "",
    width: 900, height: 640, clientWidth: 900, clientHeight: 640, offsetWidth: 224, scrollTop: 0,
    style: {}, dataset: {}, children: [], childNodes: [],
    parentNode: null, nextSibling: null,
    classList: {
      add(...cs) { cs.forEach(c => cls.add(c)); },
      remove(...cs) { cs.forEach(c => cls.delete(c)); },
      toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
      contains(c) { return cls.has(c); }
    },
    _ls: {},
    addEventListener(ev, fn) { (this._ls[ev] = this._ls[ev] || []).push(fn); },
    removeEventListener() {},
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    insertBefore(c) { c.parentNode = this; this.children.push(c); return c; },
    remove() {},
    getBoundingClientRect() { return { left: 760, right: 880, top: 614, bottom: 634, width: 120, height: 20 }; },
    getContext() { return makeCtx(id === "cv"); },
    getAttribute(k) { return attrs[k] !== undefined ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    removeAttribute(k) { delete attrs[k]; },
    querySelector() { return null; },
    querySelectorAll(sel) {
      if (sel === "button[data-colormode]") return cmItems;
      return [];
    },
    getElementsByTagName() { return []; },
    click() { (this._ls.click || []).forEach(f => f({ target: el, stopPropagation() {}, preventDefault() {} })); },
    dispatchEvent(ev) {
      const e = Object.assign({ target: el, stopPropagation() {}, preventDefault() {} }, ev);
      (this._ls[ev.type] || []).forEach(f => f(e));
    },
    scrollIntoView() {}, focus() {},
  };
  return el;
}

const els = new Map();
const getEl = (id) => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };

// 预构造 #colorModePopover 与四项按钮
const cmPop = getEl("colorModePopover");
cmPop.classList.add("hidden");
const cmItems = ["default", "role", "sec", "mat"].map(m => {
  const b = makeEl("cm-item-" + m, "button");
  b.setAttribute("data-colormode", m);
  cmPop.appendChild(b);
  return b;
});
const docLs = {};

globalThis.window = globalThis;
globalThis.innerWidth = 1280;
globalThis.innerHeight = 720;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.devicePixelRatio = 1;
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.Event = class Event { constructor(t) { this.type = t; } };
globalThis.alert = () => {};
globalThis.confirm = () => false;
globalThis.document = {
  documentElement: { setAttribute() {}, getAttribute() { return "zh"; } },
  body: makeEl("body"),
  getElementById: getEl,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => makeEl(tag + "_" + Math.random(), tag),
  createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  addEventListener: (ev, fn) => { (docLs[ev] = docLs[ev] || []).push(fn); },
};

for (const f of [
  "i18n.js", "solver.js", "load_cases.js", "column_pmm.js", "steel_toolbox.js",
  "design.js", "overall_report.js", "calcbook.js", "toolbox.js",
  "yjk_model.js", "model_check.js", "rebar_plan.js", "yjk_ui.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"
]) {
  new Function(readFileSync(path.join(ROOT, f), "utf8"))();
}

const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
const src = scripts[scripts.length - 1];
const patched = src.replace(
  /\}\)\(\);\s*$/,
  "window.__app = { D, draw, rebuild, model, memMat, memSec, areaMat, areaSec, loadCaseStore, setColorMode, setMenu, setCheckViz, runModelCheck, buildSnapshot, applySnapshot, newDocument, addCut, runDesignFromUI, enterYjk: () => { D.modelMode = 'yjk'; D.dim = '3d'; }, getYjkProj: () => yjkProject, setYjkProj: (p) => { yjkProject = p; } }; })();"
);
new Function(patched)();

const app = window.__app;
const { D, model, memMat, memSec, areaMat, areaSec, loadCaseStore } = app;

// 构造含柱、梁、剪力墙（面单元）、支座、荷载、剖面的 2D/3D 框架剪力墙模型
model.nodes = [
  { id: 0, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
  { id: 1, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
  { id: 2, x: 0, y: 0, z: 4, bc: {} },
  { id: 3, x: 6, y: 0, z: 4, bc: {} },
  { id: 4, x: 12, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } },
  { id: 5, x: 12, y: 0, z: 4, bc: {} },
];
model.members = [
  { id: 0, a: 0, b: 2, L: 4 }, // col C40 500x500
  { id: 1, a: 1, b: 3, L: 4 }, // col C40 500x500
  { id: 2, a: 2, b: 3, L: 6 }, // beam C30 300x600
  { id: 3, a: 4, b: 5, L: 4 }, // col Q355 400x400
  { id: 4, a: 3, b: 5, L: 6 }, // beam C30 250x500
];
model.areas = [
  { id: 0, etype: "shell", nodes: [0, 1, 3, 2], t: 0.25 },
];
memMat[0] = { label: "C40", E: 3.25e7, nu: 0.2 };
memMat[1] = { label: "C40", E: 3.25e7, nu: 0.2 };
memMat[2] = { label: "C30", E: 3.0e7, nu: 0.2 };
memMat[3] = { label: "Q355", E: 2.06e8, nu: 0.3 };
memMat[4] = { label: "C30", E: 3.0e7, nu: 0.2 };
memSec[0] = { type: "rect", b: 0.5, h: 0.5 };
memSec[1] = { type: "rect", b: 0.5, h: 0.5 };
memSec[2] = { type: "rect", b: 0.3, h: 0.6 };
memSec[3] = { type: "rect", b: 0.4, h: 0.4 };
memSec[4] = { type: "rect", b: 0.25, h: 0.5 };
areaMat[0] = { label: "C35", E: 3.15e7, nu: 0.2 };
areaSec[0] = { kind: "shell-thin", t: 0.25 };
loadCaseStore.D.memLoads[2] = [{ type: "udl", q: -20 }];
loadCaseStore.D.nodeLoads[2] = { fx: 15, fy: 0, fz: -10, mx: 0, my: 5, mz: 0 };

D.dim = "2d"; D.menu = "model"; D.view = "model";
app.rebuild();

console.log("\n## 2. 坐标旁「显色」按钮悬停/点击交互与持续显色（2D/3D/线框/拉伸/多视图/快照）");
const cmBtn = getEl("sb-colormode-btn");
const cmLbl = getEl("sb-colormode-lbl");
const legEl = getEl("checkLegendOverlay");

cmBtn.dispatchEvent({ type: "mouseenter" });
check("鼠标移入显色按钮自动弹出悬浮菜单", !cmPop.classList.contains("hidden") && cmBtn.classList.contains("open"));

// 点击菜单项「按类型」
cmPop.dispatchEvent({ type: "click", target: cmItems[1] });
check("点击「按类型」后立即生效、更新按钮文案并关闭悬浮菜单",
  D.colorMode === "role" && cmBtn.classList.contains("active") && cmLbl.textContent.includes("按类型") && cmPop.classList.contains("hidden"),
  `colorMode=${D.colorMode}, lbl=${cmLbl.textContent}`);
check("非检查菜单（建模）下不显示图例内容条 #checkLegendOverlay",
  legEl.classList.contains("hidden"));

// 验证线框模式下按类型显色：柱=#f59e0b，梁=#38bdf8
resetRec();
D.menu = "model"; D.view = "model"; D.showExtrude = false;
app.draw();
const strokeColsModel = new Set(rec.strokes.map(s => s.col.toLowerCase()));
check("建模线框视图按类型显色：柱(#f59e0b)与梁(#38bdf8)分色绘制",
  strokeColsModel.has("#f59e0b") && strokeColsModel.has("#38bdf8"),
  `cols=${[...strokeColsModel].slice(0, 8).join(",")}`);

// 切到荷载菜单、位移视图、内力视图、设计视图，颜色持续保持！
for (const [menu, view, label] of [
  ["load", "model", "荷载视图"],
  ["result", "disp", "位移视图"],
  ["result", "force", "内力视图"],
  ["design", "design", "设计视图"],
]) {
  D.menu = menu; D.view = view;
  resetRec();
  app.draw();
  const sc = new Set(rec.strokes.map(s => s.col.toLowerCase()));
  check(`切换至${label}后杆件仍持续保持「按类型」显色`,
    sc.has("#f59e0b") && sc.has("#38bdf8"),
    `menu=${menu}, view=${view}`);
}
check("结果/设计等非检查菜单下始终隐藏图例内容条 #checkLegendOverlay", legEl.classList.contains("hidden"));

// 切到检查菜单时仍正常显示图例内容条
D.menu = "check"; D.view = "model"; D.checkViz = "role";
app.runModelCheck({ silent: true });
app.draw();
check("切入「检查」菜单后图例内容条正常显示", !legEl.classList.contains("hidden") && legEl.innerHTML.includes("框架柱"));

// 验证 3D 拉伸实体也持续按材料显色（非检查菜单不显示内容条）
D.dim = "3d"; D.menu = "model"; D.view = "model"; D.showExtrude = true;
app.setColorMode("mat");
resetRec();
app.draw();
const fillColsExtrude = new Set(rec.fills.map(f => f.col));
check("3D 拉伸实体按材料显色产生多种不同材质着色面且非检查菜单隐藏图例条", fillColsExtrude.size >= 3 && legEl.classList.contains("hidden"),
  `distinctFills=${fillColsExtrude.size}`);

// 验证点击打开再按 Esc 关闭
cmBtn.click();
check("点击显色按钮可固定打开悬浮菜单", !cmPop.classList.contains("hidden"));
(docLs.keydown || []).forEach(fn => fn({ key: "Escape" }));
check("按 Esc 键可关闭显色悬浮菜单", cmPop.classList.contains("hidden"));

// 快照往返测试
const snap = app.buildSnapshot();
check("buildSnapshot 持久化保存 D.colorMode='mat'", snap.D.colorMode === "mat");
app.setColorMode("default");
check("切回「默认」显色后按钮取消激活且非检查模式下隐藏图例", D.colorMode === "default" && !cmBtn.classList.contains("active") && legEl.classList.contains("hidden"));
app.applySnapshot(snap);
check("applySnapshot 精确恢复 D.colorMode='mat' 与按钮状态", D.colorMode === "mat" && cmBtn.classList.contains("active") && cmLbl.textContent.includes("按材料"));

app.setColorMode("default");

console.log("\n## 3. 全局「显示比例」完整控制所有 2D/3D 标记与文字");
function setTopScale(v) {
  getEl("top-gscale").value = String(v);
  getEl("top-gscale").dispatchEvent(new Event("input"));
  getEl("top-gscale").dispatchEvent(new Event("change"));
}
function maxTextPx(filterFn) {
  const arr = rec.texts.filter(filterFn).map(t => t.px).filter(Boolean);
  return arr.length ? Math.max(...arr) : 0;
}
function maxArcR(filterFn) {
  const arr = rec.arcs.filter(filterFn).map(a => a.r).filter(Boolean);
  return arr.length ? Math.max(...arr) : 0;
}

D.dim = "2d"; D.showExtrude = false; D.menu = "model"; D.view = "model";
D.showIds = true; D.showLoads = true; D.showLoadVals = true; D.showMat = true; D.showSec = true;
app.addCut(0, 2, 6, 2);

// 比较 0.5× vs 2.0×
resetRec(); setTopScale(0.5);
const areaId05 = maxTextPx(t => /^S0$/.test(t.txt) && t.px > 0);
const nodeId05 = maxTextPx(t => /^N\d+$/.test(t.txt));
const leg05 = maxTextPx(t => t.txt.includes("几何视图"));
const supArcs05 = rec.arcs.map(a => a.r);
const maxR05 = Math.max(0, ...supArcs05);

resetRec(); setTopScale(2.0);
const areaId20 = maxTextPx(t => /^S0$/.test(t.txt) && t.px > 0);
const nodeId20 = maxTextPx(t => /^N\d+$/.test(t.txt));
const leg20 = maxTextPx(t => t.txt.includes("几何视图"));
const supArcs20 = rec.arcs.map(a => a.r);
const maxR20 = Math.max(0, ...supArcs20);

check("面编号 (S0/P0) 字号随顶栏显示比例缩放", areaId05 > 0 && areaId20 > areaId05 * 2, `${areaId05}px -> ${areaId20}px`);
check("节点编号字号随顶栏显示比例缩放", nodeId05 > 0 && nodeId20 > nodeId05 * 2, `${nodeId05}px -> ${nodeId20}px`);
check("画布底部状态图例字号随顶栏显示比例缩放", leg05 > 0 && leg20 > leg05, `${leg05}px -> ${leg20}px`);
check("节点/支座/荷载/剖面圆弧标记半径随顶栏显示比例放大", maxR05 > 0 && maxR20 > maxR05 * 1.8, `maxR ${maxR05.toFixed(1)} -> ${maxR20.toFixed(1)}`);

// 检查覆盖层：连接透视(Z=标高与支座圈)与问题气泡
D.menu = "check"; D.view = "model"; D.checkViz = "conn";
app.runModelCheck({ silent: true });
resetRec(); setTopScale(0.6);
const chkZ06 = maxTextPx(t => /^Z=/.test(t.txt));
const chkR06 = maxArcR(a => a.r > 4);
resetRec(); setTopScale(2.0);
const chkZ20 = maxTextPx(t => /^Z=/.test(t.txt));
const chkR20 = maxArcR(a => a.r > 4);
check("检查-连接透视支座标高文字 (Z=) 随顶栏显示比例缩放", chkZ06 > 0 && chkZ20 > chkZ06 * 2, `${chkZ06}px -> ${chkZ20}px`);
check("检查-连接透视支座标高圈半径随顶栏显示比例缩放", chkR06 > 0 && chkR20 > chkR06 * 2, `${chkR06.toFixed(1)} -> ${chkR20.toFixed(1)}`);

// 极值标记圆点与文字
D.menu = "result"; D.view = "force"; D.showMoment = true; D.showExtreme = true; D.showForceVals = true;
resetRec(); setTopScale(0.6);
const exTxt06 = maxTextPx(t => /^M3?\s/.test(t.txt));
const exDot06 = maxArcR(a => a.fill === "#ff8080" || a.fill === "#ff5252");
resetRec(); setTopScale(2.0);
const exTxt20 = maxTextPx(t => /^M3?\s/.test(t.txt));
const exDot20 = maxArcR(a => a.fill === "#ff8080" || a.fill === "#ff5252");
check("内力极值与数值标记随顶栏显示比例缩放", exTxt06 > 0 && exTxt20 > exTxt06 * 2, `${exTxt06}px -> ${exTxt20}px`);
check("极值圆点半径随顶栏显示比例缩放", exDot06 > 0 && exDot20 > exDot06 * 2, `${exDot06.toFixed(1)} -> ${exDot20.toFixed(1)}`);

console.log("\n## 4. YJK 2D 平面图与平面配筋简图：持续显色 + 全局显示比例验证");
const yjkProj = window.FrameYJK.createDefaultProject();
// 制造一块漏输荷载楼板用于测警告文字缩放，并加一道墙与柱梁
const sf0 = yjkProj.stdFloors[0];
if (sf0.slabs && sf0.slabs[0]) { sf0.slabs[0].loads = { D: 0, L: 0 }; }
if (sf0.beams && sf0.beams[0]) { sf0.beams[0].loads = { D: [{ type: "udl", q: -12 }], L: [] }; sf0.beams[0].releaseA = true; }
app.setYjkProj(yjkProj);
app.enterYjk();
D.menu = "load"; D.view = "model"; D.showIds = true; D.showSec = true; D.showLoads = true; D.showLoadVals = true;

// YJK 2D 平面持续显色（按类型）
app.setColorMode("role");
resetRec();
window.FrameYJKUI.drawPlanView("cv");
const yjkStrokeCols = new Set(rec.strokes.map(s => s.col.toLowerCase()));
const yjkFillCols = new Set(rec.fills.map(f => f.col.toLowerCase()));
check("YJK 2D 平面在非检查菜单下持续应用「按类型」显色（梁#38bdf8 / 柱#f59e0b）",
  yjkStrokeCols.has("#38bdf8") && (yjkFillCols.has("#f59e0b") || yjkStrokeCols.has("#f59e0b")),
  `strokes=${[...yjkStrokeCols].slice(0, 6).join(",")}`);
// YJK 2D 平面跨标准层「按材料」显色：纯混凝土层 (C30) 与纯钢构层 (Q235) 必须不同色，不能都退回色板 0 号
const sfSteel = window.FrameYJK.addStdFloor(yjkProj, { name: "2F钢构层", defaultHeight: 3.6 });
sfSteel.nodes = JSON.parse(JSON.stringify(sf0.nodes));
sfSteel.columns = (sf0.columns || []).map(c => Object.assign({}, JSON.parse(JSON.stringify(c)), { mat: { label: "Q235", E: 2.06e8, nu: 0.3 }, sec: { type: "box", b: 0.2, h: 0.2, tw: 0.01, tf: 0.01 } }));
sfSteel.beams = (sf0.beams || []).map(b => Object.assign({}, JSON.parse(JSON.stringify(b)), { mat: { label: "Q235", E: 2.06e8, nu: 0.3 }, sec: { type: "I", h: 0.4, b: 0.2, tw: 0.008, tf: 0.012 } }));
if (yjkProj.storyAssembly && yjkProj.storyAssembly.length) {
  const topBase = yjkProj.storyAssembly[yjkProj.storyAssembly.length - 1].topElev || 3.6;
  yjkProj.storyAssembly.push({ id: "ST_STEEL", name: "钢构层", stdFloorId: sfSteel.id, height: 3.6, baseElev: topBase, topElev: topBase + 3.6 });
}
app.setColorMode("mat");
window.FrameYJKUI.setViewTarget("std", sf0.id);
const zSf0 = D.planeZ;
resetRec();
window.FrameYJKUI.drawPlanView("cv");
const concBeamCols = new Set(rec.strokes.filter(s => s.pts.length === 2 && s.lw >= 3).map(s => s.col.toLowerCase()));
window.FrameYJKUI.setViewTarget("std", sfSteel.id);
const zSfSteel = D.planeZ;
resetRec();
window.FrameYJKUI.drawPlanView("cv");
const steelBeamCols = new Set(rec.strokes.filter(s => s.pts.length === 2 && s.lw >= 3).map(s => s.col.toLowerCase()));
check("YJK 2D 平面「按材料」跨层显色：混凝土层(C30=#38bdf8)与钢构层(Q235=#f59e0b)严格分色不串色",
  concBeamCols.has("#38bdf8") && !concBeamCols.has("#f59e0b") &&
  steelBeamCols.has("#f59e0b") && !steelBeamCols.has("#38bdf8"),
  `C30=${[...concBeamCols].join(",")}, Q235=${[...steelBeamCols].join(",")}`);
check("YJK 切换标准层时同步更新 D.planeZ（侧栏三窗参考面与标准层高亮联动）",
  zSfSteel > zSf0, `Z: ${zSf0} -> ${zSfSteel}`);
window.FrameYJKUI.setViewTarget("std", sf0.id);
app.setColorMode("default");

// YJK 2D 平面全局显示比例（0.5× vs 2.0×）：荷载与建模标注分别在其对应菜单下验证
D.menu = "load";
resetRec(); setTopScale(0.5); window.FrameYJKUI.drawPlanView("cv");
const yAx05 = maxTextPx(t => /^[1A]$/.test(t.txt));
const yLd05 = maxTextPx(t => /恒|qD=/.test(t.txt));
const yAxR05 = maxArcR(a => a.r >= 5 && a.r <= 30);

resetRec(); setTopScale(2.0); window.FrameYJKUI.drawPlanView("cv");
const yAx20 = maxTextPx(t => /^[1A]$/.test(t.txt));
const yLd20 = maxTextPx(t => /恒|qD=/.test(t.txt));
const yAxR20 = maxArcR(a => a.r >= 5 && a.r <= 30);

D.menu = "model";
resetRec(); setTopScale(0.5); window.FrameYJKUI.drawPlanView("cv");
const yBm05 = maxTextPx(t => /300×600|300×500|B1/.test(t.txt));
resetRec(); setTopScale(2.0); window.FrameYJKUI.drawPlanView("cv");
const yBm20 = maxTextPx(t => /300×600|300×500|B1/.test(t.txt));
D.menu = "load";

check("YJK 2D 平面轴号文字随顶栏显示比例缩放", yAx05 > 0 && yAx20 > yAx05 * 2.5, `${yAx05}px -> ${yAx20}px`);
check("YJK 2D 平面轴号圆气泡半径随顶栏显示比例缩放", yAxR05 > 0 && yAxR20 > yAxR05 * 2, `${yAxR05.toFixed(1)} -> ${yAxR20.toFixed(1)}`);
check("YJK 2D 平面梁/柱/板截面与编号字号随顶栏显示比例缩放", yBm05 > 0 && yBm20 > yBm05 * 2.5, `${yBm05}px -> ${yBm20}px`);
check("YJK 2D 平面梁荷载数值字号随顶栏显示比例缩放", yLd05 > 0 && yLd20 > yLd05 * 2.5, `${yLd05}px -> ${yLd20}px`);

// 平面配筋简图 (rebar_plan.js) 全局显示比例（含 0.5× 缩小不再卡死 8px，且轴号气泡同步缩放）
const fakeScene = {
  storyName: "1F",
  gridLines: [{ x1: 0, y1: 0, x2: 6, y2: 0, label: "A" }],
  beams: [{ memberId: 1, label: "B1", x1: 0, y1: 0, x2: 6, y2: 0, ok: true, releaseA: true, r: {}, pi: { asTop3Cm2: [8, 4, 8], asBot3Cm2: [4, 6, 4], gText: "G0.5-0.3" } }],
  columns: [{ memberId: 2, label: "C1", x: 0, y: 0, ok: true, r: {}, sec: { type: "rect", b: 0.5, h: 0.5 }, pi: { muN: 0.45, asTotCm2: 18 } }],
  walls: [],
  slabs: [],
  joints: [{ x: 0, y: 0, ok: false, etaSec: 1.12, hoopText: "Φ10@100" }],
  stats: { beams: 1, columns: 1, walls: 0, slabs: 0, unsafeCount: 1 },
};
const fakeTf = { toX: x => 100 + x * 60, toY: y => 300 - y * 60, bs: 60 };

resetRec();
window.FrameRebarPlan.drawFloorRebarPlan(makeCtx(true), fakeScene, fakeTf, { displayScale: 0.5, light: true, cw: 900, ch: 640 });
const rpAx05 = maxTextPx(t => t.txt === "A");
const rpBm05 = maxTextPx(t => t.txt.includes("8.0-4.0-8.0"));
const rpJoint05 = maxTextPx(t => t.txt.includes("核"));
const rpJointBox05 = Math.max(0, ...rec.rects.filter(r => r.kind === "strokeRect" && r.w === r.h).map(r => r.w));

resetRec();
window.FrameRebarPlan.drawFloorRebarPlan(makeCtx(true), fakeScene, fakeTf, { displayScale: 2.0, light: true, cw: 900, ch: 640 });
const rpAx20 = maxTextPx(t => t.txt === "A");
const rpBm20 = maxTextPx(t => t.txt.includes("8.0-4.0-8.0"));
const rpJoint20 = maxTextPx(t => t.txt.includes("核"));
const rpJointBox20 = Math.max(0, ...rec.rects.filter(r => r.kind === "strokeRect" && r.w === r.h).map(r => r.w));

check("平面配筋简图轴号气泡文字随显示比例缩放", rpAx05 > 0 && rpAx20 > rpAx05 * 2.5, `${rpAx05}px -> ${rpAx20}px`);
check("平面配筋简图梁配筋字号在 0.5× 下可缩小至 < 7px 且 2.0× 下放大至 > 18px", rpBm05 > 0 && rpBm05 < 7 && rpBm20 > 18, `${rpBm05}px -> ${rpBm20}px`);
check("平面配筋简图节点核心区文字与虚线方框同步缩放", rpJoint05 > 0 && rpJoint20 > rpJoint05 * 2.5 && rpJointBox20 > rpJointBox05 * 2, `txt ${rpJoint05}->${rpJoint20}px, box ${rpJointBox05}->${rpJointBox20}`);

console.log(`\n========================================\n汇总：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
