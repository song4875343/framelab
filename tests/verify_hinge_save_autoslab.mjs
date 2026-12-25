/* 专项验证：
 *   1. 杆端铰接释放空心圆 ○：
 *      - YJK 2D 平面、平面配筋简图：在柱绘制之后按柱截面边精确外推至柱边，绝不被柱子遮挡；
 *      - 2D/3D 常规视图（线框与 3D 拉伸实体）：常态显示铰接圆圈并外推至柱边，不局限在「检查→连接」模式。
 *   2. 顶栏「保存 / 另存为」悬停下拉菜单：
 *      - #btnSave 悬停弹出 #saveMenuPopover（含保存 #btnSaveDirect 与另存为 #btnSaveAs），点击与 Esc 正常关闭。
 *   3. YJK 自动生板识别修复 + 手动添板模式：
 *      - 复现截图场景（大跨外框未打断 + 框边额外共线节点 + 内部十字交叉次梁）：正确切分为 4 块子板而非 1 块大板；
 *      - 原大跨已有旧板时新增十字次梁再点自动生板：自动替换过时旧大板并继承板厚/荷载生成 4 块子板；
 *      - addStdBeamAutoSplit 双向打断既有 T 形边梁与 X 形交叉次梁；
 *      - 悬挑死端次梁不破坏相邻闭合房间识别；
 *      - 顶栏「板▾」悬停菜单支持「手动添板」逐点点击角点闭合生成楼板。
 * 运行：node tests/verify_hinge_save_autoslab.mjs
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

// ---- 搭建 DOM / Canvas 仿真环境（记录精确绘制顺序与几何位置） ----
let drawSeq = [];
function resetSeq() { drawSeq = []; }

function makeCtx(track) {
  const stateStack = [];
  const store = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1,
    textAlign: "left", textBaseline: "alphabetic", lineCap: "butt", lineJoin: "miter",
  };
  let curArc = null;
  let curPathPts = [];
  return new Proxy(store, {
    get(t, k) {
      if (k === "save") return () => { stateStack.push({ ...t }); };
      if (k === "restore") return () => { const s = stateStack.pop(); if (s) Object.assign(t, s); };
      if (k === "beginPath") return () => { curArc = null; curPathPts = []; };
      if (k === "moveTo") return (x, y) => { curPathPts.push([x, y]); };
      if (k === "lineTo") return (x, y) => { curPathPts.push([x, y]); };
      if (k === "arc") return (x, y, r) => { curArc = { x, y, r }; };
      if (k === "stroke") return () => {
        if (track && curArc) {
          drawSeq.push({ kind: "arc", x: curArc.x, y: curArc.y, r: curArc.r, stroke: String(t.strokeStyle), fill: String(t.fillStyle) });
        } else if (track && curPathPts.length) {
          drawSeq.push({ kind: "stroke", stroke: String(t.strokeStyle), pts: curPathPts.slice() });
        }
      };
      if (k === "fill") return () => {
        if (track && curPathPts.length >= 3) {
          drawSeq.push({ kind: "poly", fill: String(t.fillStyle), pts: curPathPts.slice() });
        }
      };
      if (k === "fillRect") return (x, y, w, h) => {
        if (track) { drawSeq.push({ kind: "fillRect", x, y, w, h, fill: String(t.fillStyle) }); }
      };
      if (k === "strokeRect") return (x, y, w, h) => {
        if (track) { drawSeq.push({ kind: "strokeRect", x, y, w, h, stroke: String(t.strokeStyle) }); }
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
      contains(c) { return cls.has(c); },
    },
    get className() { return [...cls].join(" "); },
    set className(v) { cls.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
    _listeners: {},
    addEventListener(ev, fn, opts) {
      const cap = (opts === true) || !!(opts && opts.capture);
      const list = (el._listeners[ev] ||= []);
      if (cap) list.unshift(fn); else list.push(fn);
    },
    removeEventListener() {},
    dispatch(ev, evtObj) {
      let stopped = false;
      const e = Object.assign({
        target: el, currentTarget: el,
        preventDefault() {}, stopPropagation() {},
        stopImmediatePropagation() { stopped = true; },
      }, evtObj || {});
      for (const fn of (el._listeners[ev] || []).slice()) {
        if (stopped) break;
        fn.call(el, e);
      }
    },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    removeAttribute(k) { delete attrs[k]; },
    hasAttribute(k) { return k in attrs; },
    appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
    insertBefore(c) { el.children.push(c); c.parentNode = el; return c; },
    removeChild(c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); return c; },
    remove() {},
    contains(t) { return t === el || el.children.some(c => c && c.contains && c.contains(t)); },
    closest(sel) {
      if (sel === "[data-yflyout]" && ("data-yflyout" in attrs)) return el;
      return null;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    getElementsByTagName(tag) { return el.querySelectorAll(tag); },
    getElementsByClassName(c) { return el.querySelectorAll("." + c); },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of (n.children || [])) {
          if (matchesSimple(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    getBoundingClientRect() { return { left: 0, top: 0, width: el.clientWidth, height: el.clientHeight, right: el.clientWidth, bottom: el.clientHeight }; },
    focus() {}, blur() {}, click() { el.dispatch("click"); },
    getContext() { return el._ctx || (el._ctx = makeCtx(id === "cv" || id === "cv0" || id === "cv1")); },
  };
  return el;
}

function matchesSimple(el, sel) {
  for (const part of sel.split(",").map(s => s.trim())) {
    if (part.startsWith(".")) { if (el.classList.contains(part.slice(1))) return true; }
    else if (part.includes("[")) {
      const m = part.match(/^([a-z0-9]*)?\[([^=\]]+)(?:="([^"]*)")?\]/i);
      if (m) {
        if (m[1] && el.tagName.toLowerCase() !== m[1].toLowerCase()) continue;
        const val = el.getAttribute(m[2]);
        if (m[3] !== undefined ? val === m[3] : val !== null) return true;
      }
    } else if (el.tagName && el.tagName.toLowerCase() === part.toLowerCase()) return true;
  }
  return false;
}

const byId = {};
const allEls = [];
function regEl(id, tag, extraAttrs = {}, classes = []) {
  if (byId[id]) return byId[id];
  const e = makeEl(id, tag);
  for (const [k, v] of Object.entries(extraAttrs)) e.setAttribute(k, v);
  classes.forEach(c => e.classList.add(c));
  byId[id] = e;
  allEls.push(e);
  return e;
}

for (const m of html.matchAll(/<([a-z0-9]+)\b[^>]*\bid="([^"]+)"[^>]*>/gi)) {
  const tag = m[1], id = m[2], raw = m[0];
  const attrs = {};
  for (const am of raw.matchAll(/\s(data-[a-z0-9-]+|type|value|min|max|step)="([^"]*)"/gi)) {
    attrs[am[1]] = am[2];
  }
  const cm = raw.match(/\bclass="([^"]*)"/i);
  const classes = cm ? cm[1].split(/\s+/).filter(Boolean) : [];
  const el = regEl(id, tag, attrs, classes);
  if ("value" in attrs) el.value = attrs.value;
  if (/\bchecked\b/i.test(raw)) el.checked = true;
}

// 顶栏保存菜单与按钮父子关系
const btnSave = byId.btnSave;
const savePop = byId.saveMenuPopover;
const btnSaveDirect = byId.btnSaveDirect;
const btnSaveAs = byId.btnSaveAs;
if (savePop && btnSaveDirect && btnSaveAs) {
  savePop.appendChild(btnSaveDirect);
  savePop.appendChild(btnSaveAs);
}

// YJK 面板 flyout 容器动态解析 innerHTML 中的 button[data-fltool]
const yjkFly = byId.yjkToolFlyout;
if (yjkFly) {
  Object.defineProperty(yjkFly, "innerHTML", {
    get() { return yjkFly._html || ""; },
    set(v) {
      yjkFly._html = String(v || "");
      yjkFly.children = [];
      for (const m of yjkFly._html.matchAll(/data-fltool="([^"]+)"/g)) {
        const b = makeEl("", "button");
        b.setAttribute("data-fltool", m[1]);
        yjkFly.appendChild(b);
      }
    },
  });
}

// yjk-rib-autoslab 内嵌 label span
const ribAutoSlab = byId["yjk-rib-autoslab"];
if (ribAutoSlab) {
  const lbl = makeEl("", "span");
  lbl.classList.add("yjk-fl-lbl");
  lbl.textContent = "▣ 板";
  ribAutoSlab.appendChild(lbl);
}
if (byId.yjkRibStrip && ribAutoSlab) {
  byId.yjkRibStrip.appendChild(ribAutoSlab);
}

// 默认选中控制
if (byId["top-gscale"]) byId["top-gscale"].value = "1";
if (byId["s-mag"]) byId["s-mag"].value = "1";
if (byId["s-dsc"]) byId["s-dsc"].value = "1";
if (byId["s-lsc"]) byId["s-lsc"].value = "1";

const docListeners = {};
const winListeners = {};
globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
globalThis.innerWidth = 1440;
globalThis.innerHeight = 900;
globalThis.localStorage = { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.alert = () => {};
globalThis.confirm = () => true;
globalThis.prompt = () => "";
globalThis.addEventListener = (ev, fn) => { (winListeners[ev] ||= []).push(fn); };
globalThis.removeEventListener = () => {};
globalThis.dispatchWin = (ev, evtObj) => {
  const e = Object.assign({ preventDefault() {}, stopPropagation() {} }, evtObj || {});
  (winListeners[ev] || []).forEach(fn => fn(e));
};

const bodyEl = makeEl("__body", "body");
globalThis.document = {
  body: bodyEl,
  documentElement: makeEl("__html", "html"),
  activeElement: bodyEl,
  title: "",
  getElementById(id) { return byId[id] || null; },
  createElement(tag) { return makeEl("", tag); },
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  querySelectorAll(sel) {
    if (sel.startsWith("#")) {
      const m = sel.match(/^#([a-zA-Z0-9_-]+)\s+(.+)$/);
      if (m && byId[m[1]]) return byId[m[1]].querySelectorAll(m[2]);
    }
    return allEls.filter(e => matchesSimple(e, sel));
  },
  addEventListener(ev, fn) { (docListeners[ev] ||= []).push(fn); },
  removeEventListener() {},
  dispatchDoc(ev, evtObj) {
    const e = Object.assign({ target: bodyEl, preventDefault() {}, stopPropagation() {} }, evtObj || {});
    (docListeners[ev] || []).forEach(fn => fn(e));
  },
};

// 按 index.html 实际声明顺序加载全部外部脚本
const scriptOrder = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)].map(m => m[1]);
for (const f of scriptOrder) {
  const src = readFileSync(path.join(ROOT, f), "utf8");
  (0, eval)(src);
}

// 加载 index.html 内联脚本并暴露核心测试句柄
const inlineScripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .filter(m => !/\bsrc=/.test(m[0]))
  .map(m => m[1]);
const mainSrc = inlineScripts.join("\n;\n").replace(/\}\)\(\);\s*$/, `
  globalThis.__TEST__ = {
    getD: () => D,
    getModel: () => model,
    setModel: (m) => { model = m; },
    getMemSec: () => memSec,
    getMemReleases: () => memReleases,
    draw: () => draw(),
    drawOneView: (cvId, kind, isMain) => drawOneView(cvId, kind, isMain),
    enterYJK: (proj) => {
      D.modelMode = "yjk";
      yjkProject = proj;
      compileYJKProject();
    },
    getYJKProj: () => yjkProject,
  };
})();
`);
(0, eval)(mainSrc);
const T = globalThis.__TEST__;
const YJK = globalThis.FrameYJK;

// ============================================================================
console.log("\n## 1. 杆端铰接释放空心圆（柱边显示 + 3D 常态显示）");
// ============================================================================

// 1A. YJK 2D 平面：大截面柱 800x800 + 两端铰接梁
{
  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1 });
  const sf = proj.stdFloors[0];
  sf.columns.forEach(c => { c.sec = { type: "rect", b: 0.8, h: 0.8 }; });
  // 水平梁 B1 两端释放
  const bm = sf.beams.find(b => {
    const a = sf.nodes.find(n => n.id === b.a), bb = sf.nodes.find(n => n.id === b.b);
    return a && bb && Math.abs(a.y - bb.y) < 1e-6;
  });
  bm.releaseA = true;
  bm.releaseB = true;
  T.enterYJK(proj);
  T.getD().menu = "model";
  T.getD().dim = "3d";
  T.getD().winAssign = ["plan", "persp", "secX", "secY"];

  resetSeq();
  globalThis.FrameYJKUI.drawPlanView("cv");

  // 找出所有柱 fillRect（柱尺寸在 10~28px）和琥珀色铰接圆 arc (#f59e0b)
  const colRects = drawSeq
    .map((op, idx) => ({ op, idx }))
    .filter(x => x.op.kind === "fillRect" && x.op.w >= 10 && x.op.w <= 28 && x.op.h >= 10 && x.op.h <= 28);
  const hingeArcs = drawSeq
    .map((op, idx) => ({ op, idx }))
    .filter(x => x.op.kind === "arc" && x.op.stroke.toLowerCase() === "#f59e0b");

  const maxColIdx = colRects.reduce((m, x) => Math.max(m, x.idx), -1);
  const allAfterCols = hingeArcs.length === 2 && hingeArcs.every(h => h.idx > maxColIdx);
  check("YJK 2D 平面：两端铰接圆圈在柱子之后绘制（绝不被柱子覆盖）", allAfterCols,
    `hinges=${hingeArcs.length}, maxColIdx=${maxColIdx}, hingeIdxs=[${hingeArcs.map(h => h.idx)}]`);

  // 验证每个铰接圆心都在相邻柱矩形之外（无重叠）
  const outsideAllCols = hingeArcs.length === 2 && hingeArcs.every(h => {
    return colRects.every(c => {
      const cx = c.op.x + c.op.w / 2, cy = c.op.y + c.op.h / 2;
      const dx = Math.abs(h.op.x - cx), dy = Math.abs(h.op.y - cy);
      // 圆心至少在柱半宽+半径之外（任一轴方向）
      return dx > c.op.w / 2 + h.op.r * 0.8 || dy > c.op.h / 2 + h.op.r * 0.8;
    });
  });
  check("YJK 2D 平面：铰接圆圈外推至 800×800 柱边之外且不与柱重叠", outsideAllCols,
    hingeArcs.map(h => `(${h.op.x.toFixed(1)},${h.op.y.toFixed(1)},r=${h.op.r.toFixed(1)})`).join(" "));
}

// 1B. 平面配筋简图：柱边铰接圆圈不被柱遮挡
{
  const fakeScene = {
    xLines: [0, 6], yLines: [0, 6],
    bounds: { minX: 0, maxX: 6, minY: 0, maxY: 6 },
    beams: [{ memberId: 10, ax: 0, ay: 0, bx: 6, by: 0, releaseA: true, releaseB: true, ok: true, top: [], bot: [], stir: "" }],
    columns: [
      { memberId: 1, x: 0, y: 0, sec: { type: "rect", b: 0.8, h: 0.8 }, ok: true },
      { memberId: 2, x: 6, y: 0, sec: { type: "rect", b: 0.8, h: 0.8 }, ok: true },
    ],
    walls: [], slabs: [], joints: [],
  };
  resetSeq();
  const ctxRP = makeCtx(true);
  const tfRP = { cw: 900, ch: 640, bs: 80, toX: (x) => 150 + x * 80, toY: (y) => 560 - y * 80 };
  globalThis.FrameRebarPlan.drawFloorRebarPlan(ctxRP, fakeScene, tfRP, {
    mode: "real", light: false, gScale: 1, layers: { grid: true, beam: true, col: true, wall: true, joint: false, slab: false },
  });
  const colRectsRP = drawSeq.map((op, idx) => ({ op, idx })).filter(x => x.op.kind === "fillRect" && x.op.w >= 10 && x.op.w <= 28);
  const hingeArcsRP = drawSeq.map((op, idx) => ({ op, idx })).filter(x => x.op.kind === "arc" && x.op.stroke.toLowerCase() === "#f59e0b");
  const maxColRP = colRectsRP.reduce((m, x) => Math.max(m, x.idx), -1);
  check("平面配筋简图：两端铰接圆圈在柱后绘制且位于柱边之外",
    hingeArcsRP.length === 2 && hingeArcsRP.every(h => h.idx > maxColRP) &&
    hingeArcsRP.every(h => colRectsRP.every(c => Math.abs(h.op.x - (c.op.x + c.op.w / 2)) > c.op.w / 2 + h.op.r * 0.8 || Math.abs(h.op.y - (c.op.y + c.op.h / 2)) > c.op.h / 2 + h.op.r * 0.8)),
    `hinges=${hingeArcsRP.length}, maxColIdx=${maxColRP}`);
}

// 1C. 3D 常规视图（建模模式，线框 & 3D 拉伸实体）：必须常态显示铰接圆圈并外推至柱边
{
  const proj3 = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1 });
  const sf3 = proj3.stdFloors[0];
  sf3.columns.forEach(c => { c.sec = { type: "rect", b: 0.8, h: 0.8 }; });
  sf3.beams[0].releaseA = true;
  sf3.beams[0].releaseB = true;
  T.enterYJK(proj3);
  const D = T.getD();
  D.menu = "model";
  D.view = "model";
  D.dim = "3d";
  D.winAssign = ["persp", "plan", "secX", "secY"];

  // 3D 线框
  D.showExtrude = false;
  resetSeq();
  T.drawOneView("cv", "persp", true);
  const hinges3DWire = drawSeq.filter(op => op.kind === "arc" && op.stroke.toLowerCase() === "#f59e0b");
  check("3D 线框模式（常规建模视图，非检查菜单）：常态显示两端铰接圆圈", hinges3DWire.length === 2,
    `wireHinges=${hinges3DWire.length}`);

  // 3D 拉伸实体
  D.showExtrude = true;
  resetSeq();
  T.drawOneView("cv", "persp", true);
  const hinges3DExt = drawSeq.filter(op => op.kind === "arc" && op.stroke.toLowerCase() === "#f59e0b");
  check("3D 拉伸实体模式（常规建模视图）：常态显示两端铰接圆圈", hinges3DExt.length === 2,
    `extrudeHinges=${hinges3DExt.length}`);
  // 校验两端铰接圆心离柱节点中心均有明显外推距离（> 柱半宽投影）
  if (hinges3DExt.length === 2) {
    const distBetweenHinges = Math.hypot(hinges3DExt[1].x - hinges3DExt[0].x, hinges3DExt[1].y - hinges3DExt[0].y);
    check("3D 拉伸实体模式：两端铰接圆圈各自外推至柱边（未重合在柱心或跨中）", distBetweenHinges > 40,
      `dist=${distBetweenHinges.toFixed(1)}px`);
  }
  D.showExtrude = false;
}

// ============================================================================
console.log("\n## 2. 顶栏「保存 / 另存为」悬停下拉菜单");
// ============================================================================
{
  check("顶栏存在带下拉箭头的 #btnSave 按钮与顶层菜单 #saveMenuPopover（含保存与另存为两项）",
    !!btnSave && btnSave.classList.contains("tb-drop") && !!savePop && !!btnSaveDirect && !!btnSaveAs);
  check("初始状态下 #saveMenuPopover 隐藏", savePop.classList.contains("hidden"));

  btnSave.dispatch("mouseenter");
  check("鼠标悬停 #btnSave 时自动展开 #saveMenuPopover",
    !savePop.classList.contains("hidden") && btnSave.getAttribute("aria-expanded") === "true");

  document.dispatchDoc("keydown", { key: "Escape" });
  check("按 Esc 键可关闭 #saveMenuPopover",
    savePop.classList.contains("hidden") && btnSave.getAttribute("aria-expanded") === "false");

  btnSave.dispatch("mouseenter");
  btnSaveAs.dispatch("click");
  check("点击下拉项「另存为」关闭菜单并打开工程保存对话框",
    savePop.classList.contains("hidden") && byId.projIoModal && !byId.projIoModal.classList.contains("hidden"));
}

// ============================================================================
console.log("\n## 3. YJK 自动生板识别修复 + 手动添板模式");
// ============================================================================

// 3A. 复现截图场景：2×2 网格，左上大跨外框未打断 + 框边额外共线点 + 内部十字交叉次梁（直接 addStdBeam 模拟旧工程/未打断状态）
{
  const proj = YJK.createDefaultProject({ xSpacings: [6, 6], ySpacings: [6, 6], stories: 1 });
  const sf = proj.stdFloors[0];
  sf.slabs = []; // 清空后测试纯识别

  // 左上大跨坐标 [0..6] × [6..12]
  // 在顶边 y=12 上额外加两个共线孤立点（模拟截图轴 2/3 上的节点）
  YJK.findOrAddStdNode(sf, 1.0, 12.0);
  YJK.findOrAddStdNode(sf, 4.0, 12.0);
  // 添加十字次梁端点（落在未打断的四条外框梁上）
  const nTop = YJK.findOrAddStdNode(sf, 3.0, 12.0);
  const nBot = YJK.findOrAddStdNode(sf, 3.0, 6.0);
  const nLeft = YJK.findOrAddStdNode(sf, 0.0, 9.0);
  const nRight = YJK.findOrAddStdNode(sf, 6.0, 9.0);
  // 故意用 raw addStdBeam 直接连，不先打断外框梁，也不先建十字交点！
  YJK.addStdBeam(sf, nTop.id, nBot.id, { role: "secondary" });
  YJK.addStdBeam(sf, nLeft.id, nRight.id, { role: "secondary" });

  const created = YJK.autoDetectSlabs(sf, { t: 0.12, loads: { D: -5, L: -2 } });
  // 左上大跨应生成 4 块 3×3=9m² 子板，其余 3 个大跨各 1 块 6×6=36m² 板，共 7 块板
  const nMap = Object.fromEntries(sf.nodes.map(n => [n.id, n]));
  const subSlabsInTL = sf.slabs.filter(sl => {
    const pts = sl.nodeIds.map(id => nMap[id]);
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    return cx > 0 && cx < 6 && cy > 6 && cy < 12;
  });
  check("复现截图场景（未打断外框+共线节点+十字次梁）：左上红框区域精确生成 4 块子板（全层共 7 块）",
    created.length === 7 && sf.slabs.length === 7 && subSlabsInTL.length === 4 && subSlabsInTL.every(s => s.nodeIds.length === 4),
    `total=${sf.slabs.length}, TL=${subSlabsInTL.length}`);
}

// 3B. 原已有旧大板（h=150, D=-6），后加十字次梁再自动生板：应替换旧大板并继承板厚与荷载生成 4 块子板
{
  const proj = YJK.createDefaultProject({ xSpacings: [6, 6], ySpacings: [6, 6], stories: 1 });
  const sf = proj.stdFloors[0];
  // 将左上大跨原有板设为特殊厚 150mm、D=-6
  const nMap0 = Object.fromEntries(sf.nodes.map(n => [n.id, n]));
  const tlOld = sf.slabs.find(sl => {
    const pts = sl.nodeIds.map(id => nMap0[id]);
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    return cx > 0 && cx < 6 && cy > 6 && cy < 12;
  });
  tlOld.t = 0.15;
  tlOld.loads = { D: -6.0, L: -3.0 };
  const oldId = tlOld.id;

  const nTop = YJK.findOrAddStdNode(sf, 3.0, 12.0);
  const nBot = YJK.findOrAddStdNode(sf, 3.0, 6.0);
  const nLeft = YJK.findOrAddStdNode(sf, 0.0, 9.0);
  const nRight = YJK.findOrAddStdNode(sf, 6.0, 9.0);
  YJK.addStdBeam(sf, nTop.id, nBot.id, { role: "secondary" });
  YJK.addStdBeam(sf, nLeft.id, nRight.id, { role: "secondary" });

  const created = YJK.autoDetectSlabs(sf, { t: 0.12, loads: { D: -5, L: -2 } });
  const stillHasOld = sf.slabs.some(s => s.id === oldId);
  const inheritedOk = created.length === 4 && created.every(s => Math.abs(s.t - 0.15) < 1e-6 && Math.abs(s.loads.D - (-6.0)) < 1e-6);
  check("原有大板被十字次梁划分后再自动生板：自动移除旧大板、新增 4 块子板且继承原板厚(150mm)/荷载(D=-6)",
    !stillHasOld && created.replacedCount === 1 && sf.slabs.length === 7 && inheritedOk,
    `replaced=${created.replacedCount}, added=${created.length}, total=${sf.slabs.length}, stillOld=${stillHasOld}`);
}

// 3C. addStdBeamAutoSplit 双向打断既有边梁与十字交叉次梁
{
  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1 });
  const sf = proj.stdFloors[0];
  sf.slabs = [];
  const nL = YJK.findOrAddStdNode(sf, 0, 3), nR = YJK.findOrAddStdNode(sf, 6, 3);
  const nB = YJK.findOrAddStdNode(sf, 3, 0), nT = YJK.findOrAddStdNode(sf, 3, 6);
  YJK.addStdBeamAutoSplit(sf, nL.id, nR.id, { role: "secondary" });
  YJK.addStdBeamAutoSplit(sf, nB.id, nT.id, { role: "secondary" });
  const centerNd = sf.nodes.find(n => Math.abs(n.x - 3) < 0.01 && Math.abs(n.y - 3) < 0.01);
  const slabs = YJK.autoDetectSlabs(sf, { planarize: false });
  check("addStdBeamAutoSplit 双向打断既有外框梁与十字交叉次梁（自动生成交点并得 12 段共节点梁 + 4 块板）",
    !!centerNd && sf.beams.length === 12 && slabs.length === 4,
    `center=${!!centerNd}, beams=${sf.beams.length}, slabs=${slabs.length}`);
}

// 3D. 悬挑死端次梁不破坏相邻闭合房间识别
{
  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1 });
  const sf = proj.stdFloors[0];
  sf.slabs = [];
  const nCorner = sf.nodes.find(n => Math.abs(n.x - 6) < 0.01 && Math.abs(n.y - 6) < 0.01);
  const nCant = YJK.findOrAddStdNode(sf, 8, 6);
  YJK.addStdBeam(sf, nCorner.id, nCant.id, { role: "secondary" });
  const created = YJK.autoDetectSlabs(sf);
  check("外接悬挑死端次梁不干扰相邻闭合房间自动生板", created.length === 1 && sf.slabs.length === 1,
    `created=${created.length}`);
}

// 3E. 顶栏「板▾」悬停菜单 + 手动添板（slabDraw）逐点闭合生成楼板
{
  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1 });
  const sf = proj.stdFloors[0];
  sf.slabs = [];
  T.enterYJK(proj);
  T.getD().menu = "model";
  T.getD().dim = "3d";
  T.getD().winAssign = ["plan", "persp", "secX", "secY"];
  globalThis.FrameYJKUI.drawPlanView("cv");

  // 悬停 #yjk-rib-autoslab 弹出菜单
  ribAutoSlab.dispatch("mouseenter");
  const flItems = yjkFly.querySelectorAll("button[data-fltool]").map(b => b.getAttribute("data-fltool"));
  check("悬停「▣ 板▾」按钮弹出悬浮菜单，包含 autoSlab 与 slabDraw 两项",
    !yjkFly.classList.contains("hidden") && flItems.includes("autoSlab") && flItems.includes("slabDraw"),
    `items=[${flItems.join(",")}]`);

  // 点击「手动添板」进入 slabDraw
  const manualBtn = yjkFly.querySelector('button[data-fltool="slabDraw"]');
  manualBtn.dispatch("click");
  check("点击「手动添板」后顶栏按钮切换激活态并显示「⬠ 添板」",
    ribAutoSlab.classList.contains("active") && ribAutoSlab.querySelector(".yjk-fl-lbl").textContent.includes("添板"));

  // 获取 2D 平面变换并模拟点击 4 个角点 + 点回第 1 个角点闭合
  // 先重绘确保 viewTf 有效
  globalThis.FrameYJKUI.drawPlanView("cv");
  // 顺手测试点 3 个点后 Backspace 撤回 1 点，再补点 3、4 并点击起点闭合
  const n0 = sf.nodes.find(n => Math.abs(n.x) < 0.01 && Math.abs(n.y) < 0.01);
  const n1 = sf.nodes.find(n => Math.abs(n.x - 6) < 0.01 && Math.abs(n.y) < 0.01);
  const n2 = sf.nodes.find(n => Math.abs(n.x - 6) < 0.01 && Math.abs(n.y - 6) < 0.01);
  const n3 = sf.nodes.find(n => Math.abs(n.x) < 0.01 && Math.abs(n.y - 6) < 0.01);

  // 直接用坐标推算屏幕位置：planView 居中铺满 [0..6]×[0..6]
  // 通过模拟 mousemove 在 (0,0) 确认 snap，或直接从 drawPlanView 的网格尺寸计算
  const bs = Math.min((900 - 120) / 6, (640 - 120) / 6);
  const ox = 900 / 2 - 3 * bs;
  const oy = 640 / 2 + 3 * bs;
  const toScr = (pt) => ({ clientX: ox + pt.x * bs, clientY: oy - pt.y * bs });

  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n0) });
  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n1) });
  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n2) });
  // Backspace 撤回第 3 点再重新点击第 3、4 点，最后点击起点 n0 闭合
  globalThis.dispatchWin("keydown", { key: "Backspace" });
  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n2) });
  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n3) });
  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n0) });

  check("YJK 手动添板：依次点击 4 角点（含 Backspace 撤回测试）并点击起点闭合成功生成 1 块楼板",
    sf.slabs.length === 1 && sf.slabs[0].nodeIds.length === 4,
    `slabs=${sf.slabs.length}, corners=${sf.slabs[0]?.nodeIds?.length}`);

  // 测试右键闭合生成三角形板
  sf.slabs = [];
  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n0) });
  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n1) });
  byId.cv.dispatch("mousedown", { button: 0, ...toScr(n2) });
  byId.cv.dispatch("mousedown", { button: 2, ...toScr(n2) });
  check("YJK 手动添板：点击 3 角点后右键快捷闭合生成三角形楼板",
    sf.slabs.length === 1 && sf.slabs[0].nodeIds.length === 3,
    `slabs=${sf.slabs.length}, corners=${sf.slabs[0]?.nodeIds?.length}`);
}

console.log("\n========================================");
console.log(`结果：${nPass} PASS / ${nFail} FAIL`);
process.exit(nFail > 0 ? 1 : 0);
