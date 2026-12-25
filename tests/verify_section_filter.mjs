/* FrameLab 截面分体按钮 + 柱/梁/墙/板/撑分项显隐专项验证（纯 Node 运行）：
 *   1. HTML/CSS/i18n 静态结构检查（分体按钮、顶层浮层防裁切、5 构件复选框、全选/清空）
 *   2. 分体按钮交互：主按钮一键开关与记忆恢复、下拉浮层多选不自动收起、关闭态单勾仅开该项、取消最后一项自动关主开关、全选/清空、Esc/切换菜单关闭
 *   3. YJK 2D 标准层平面渲染：柱/梁/墙/板/撑严格按各自开关显隐（不再受 bs>=28 强显干扰）、板厚与 D/L 荷载解耦、选中构件兜底显示
 *   4. 全楼 3D 视图联动：柱/梁/撑杆件截面 + 剪力墙 t= + 楼板 h=（含导荷板与壳板）按分项过滤
 *   5. 快照持久化（buildSnapshot / applySnapshot）完整保留 showSec 与 secFilter
 * 运行：node tests/verify_section_filter.mjs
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

console.log("FrameLab 截面分构件显示开关专项验证\n");

console.log("## 1. 静态结构与国际化检查");
check("YJK 与自由模式工具条均包含分体截面按钮", html.includes('data-sec-split="yjk"') && html.includes('data-sec-split="free"'));
check("顶层浮层 #secFilterPopover 含柱/梁/墙/板/撑 5 项及全选/清空",
  html.includes('id="secFilterPopover"') &&
  ["col", "beam", "wall", "slab", "brace"].every((k) => html.includes(`data-seckind="${k}"`)) &&
  html.includes('id="secPopAll"') && html.includes('id="secPopNone"'));
check("i18n.js 包含 secPop.* 中英文词条",
  i18nSrc.includes('"secPop.title": "截面显示构件"') && i18nSrc.includes('"secPop.title": "Section Tags"'));

// ==================== 无头 DOM / Canvas 环境 ====================
const drawLog = { texts: [] };
function clearDrawLog() { drawLog.texts.length = 0; }

function makeCtx() {
  const store = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1 };
  return new Proxy(store, {
    get(t, k) {
      if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
      if (k === "getImageData") return () => ({ data: [] });
      if (k === "createLinearGradient") return () => ({ addColorStop() {} });
      if (k === "fillText") return (txt) => { drawLog.texts.push(String(txt)); };
      return (k in t) ? t[k] : (() => undefined);
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}

function matchesSimple(el, part) {
  if (!el || !el.classList || !el.tagName) return false;
  let rest = part.trim();
  if (!rest) return true;
  if (rest.startsWith("#")) {
    const m = /^#([A-Za-z0-9_-]+)/.exec(rest);
    if (!m || el.id !== m[1]) return false;
    rest = rest.slice(m[0].length);
  }
  const tagM = /^([A-Za-z][A-Za-z0-9]*)/.exec(rest);
  if (tagM) {
    if (el.tagName !== tagM[1].toUpperCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  while (rest.length) {
    if (rest.startsWith(".")) {
      const cm = /^\.([A-Za-z0-9_-]+)/.exec(rest);
      if (!cm || !el.classList.contains(cm[1])) return false;
      rest = rest.slice(cm[0].length);
    } else if (rest.startsWith("[")) {
      const am = /^\[([^=\]]+)(?:="([^"]*)")?\]/.exec(rest);
      if (!am) return false;
      const v = el.getAttribute(am[1]);
      if (am[2] !== undefined ? v !== am[2] : v === null) return false;
      rest = rest.slice(am[0].length);
    } else {
      return false;
    }
  }
  return true;
}

const els = new Map();
const docListeners = {};
const winListeners = {};

function findAll(root, selector) {
  const out = [];
  const seen = new Set();
  for (const rawSel of String(selector).split(",")) {
    const parts = rawSel.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    let scope = root;
    let idx = 0;
    if (parts[0].startsWith("#") && root === documentRoot) {
      scope = els.get(parts[0].slice(1)) || null;
      idx = 1;
      if (!scope) continue;
      if (idx === parts.length) {
        if (!seen.has(scope)) { seen.add(scope); out.push(scope); }
        continue;
      }
    }
    const targetPart = parts[parts.length - 1];
    (function walk(node) {
      for (const c of (node.children || [])) {
        if (matchesSimple(c, targetPart)) {
          let ok = true;
          if (parts.length - idx > 1) {
            let p = c.parentNode;
            let pi = parts.length - 2;
            while (p && pi >= idx) {
              if (matchesSimple(p, parts[pi])) pi--;
              p = p.parentNode;
            }
            if (pi >= idx) ok = false;
          }
          if (ok && !seen.has(c)) { seen.add(c); out.push(c); }
        }
        walk(c);
      }
    })(scope);
  }
  return out;
}

function makeEl(id, tagName, initClasses = [], initAttrs = {}) {
  const cls = new Set(initClasses);
  const attrs = { ...initAttrs };
  const el = {
    id: id || "", _id: id || "", tagName: (tagName || "DIV").toUpperCase(),
    type: initAttrs.type || "", value: initAttrs.value || "", checked: !!initAttrs.checked,
    disabled: false, textContent: "", innerHTML: "", title: "",
    width: 960, height: 680, clientWidth: 960, clientHeight: 680, scrollTop: 0,
    style: {}, dataset: {}, children: [], childNodes: [], parentNode: null, nextSibling: null,
    get firstChild() { return this.children[0] || null; },
    classList: {
      add(...cs) { cs.forEach((c) => cls.add(c)); },
      remove(...cs) { cs.forEach((c) => cls.delete(c)); },
      toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
      contains(c) { return cls.has(c); }
    },
    _ls: {},
    addEventListener(ev, fn) { (this._ls[ev] = this._ls[ev] || []).push(fn); },
    removeEventListener() {},
    appendChild(c) { if (c && typeof c === "object") { c.parentNode = this; this.children.push(c); } return c; },
    insertBefore(c, ref) {
      if (!c) return c;
      c.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, c); else this.children.push(c);
      return c;
    },
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
    },
    getBoundingClientRect() { return { left: 420, top: 44, bottom: 70, right: 485, width: 65, height: 26 }; },
    getContext() { return makeCtx(); },
    getAttribute(k) { return (k in attrs) ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    removeAttribute(k) { delete attrs[k]; },
    querySelector(sel) { return findAll(this, sel)[0] || null; },
    querySelectorAll(sel) { return findAll(this, sel); },
    getElementsByTagName(tag) { return findAll(this, tag); },
    closest(sel) {
      let cur = this;
      while (cur) { if (matchesSimple(cur, sel)) return cur; cur = cur.parentNode; }
      return null;
    },
    focus() {},
    dispatchEvent(evt) { this.dispatch(evt && evt.type || evt, evt); },
    click() { this.dispatch("click"); },
    dispatch(ev, extra) {
      let stopped = false;
      const evt = Object.assign({
        type: ev, target: this, currentTarget: this,
        preventDefault() {},
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; }
      }, extra || {});
      let cur = this;
      while (cur && !stopped) {
        evt.currentTarget = cur;
        for (const fn of (cur._ls[ev] || [])) { fn.call(cur, evt); if (stopped) break; }
        cur = cur.parentNode;
      }
      if (!stopped && docListeners[ev]) {
        for (const fn of docListeners[ev]) { fn.call(documentStub, evt); if (stopped) break; }
      }
    },
    contains(other) {
      let cur = other;
      while (cur) { if (cur === el) return true; cur = cur.parentNode; }
      return false;
    }
  };
  if (id) els.set(id, el);
  return el;
}

const documentRoot = makeEl("documentRoot", "HTML");
const bodyEl = makeEl("body", "BODY");
documentRoot.appendChild(bodyEl);

// 构造关键 DOM：#ribbonBar + #yjkRibStrip + 自由模式 strip + #secFilterPopover + 常用控件
const ribbonBar = makeEl("ribbonBar", "DIV", ["ribbon"]);
const yjkRibStrip = makeEl("yjkRibStrip", "DIV", ["hidden"]);
const freeModelStrip = makeEl("", "DIV", ["rib-strip"], { "data-rib": "model" });
ribbonBar.appendChild(yjkRibStrip);
ribbonBar.appendChild(freeModelStrip);
bodyEl.appendChild(ribbonBar);

function buildSplit(mode) {
  const sp = makeEl("", "DIV", ["rbtn-split"], { "data-sec-split": mode });
  const main = makeEl("", "BUTTON", ["rbtn", "toggle", "rbtn-split-main"], { "data-sec-master": "1" });
  const lbl = makeEl("", "SPAN", [], { "data-i18n": "rib.sec" });
  lbl.textContent = "截面";
  const cnt = makeEl("", "SPAN", ["rbtn-sec-cnt"], { "data-sec-cnt": "1" });
  main.appendChild(lbl); main.appendChild(cnt);
  const drop = makeEl("", "BUTTON", ["rbtn", "toggle", "rbtn-split-drop"], { "data-sec-drop": "1", "aria-expanded": "false" });
  drop.textContent = "▾";
  sp.appendChild(main); sp.appendChild(drop);
  return { sp, main, cnt, drop };
}

const yjkSplit = buildSplit("yjk");
const freeSplit = buildSplit("free");
yjkRibStrip.appendChild(yjkSplit.sp);
freeModelStrip.appendChild(freeSplit.sp);

const secPop = makeEl("secFilterPopover", "DIV", ["sec-pop", "hidden"]);
const secPopStat = makeEl("secPopStat", "SPAN", ["sec-pop-stat"]);
secPop.appendChild(secPopStat);
const popChks = {};
for (const k of ["col", "beam", "wall", "slab", "brace"]) {
  const lab = makeEl("", "LABEL", ["sec-pop-item"]);
  const inp = makeEl("", "INPUT", [], { type: "checkbox", "data-seckind": k });
  lab.appendChild(inp);
  secPop.appendChild(lab);
  popChks[k] = inp;
}
const secPopAll = makeEl("secPopAll", "BUTTON", ["sec-pop-act"]);
const secPopNone = makeEl("secPopNone", "BUTTON", ["sec-pop-act"]);
secPop.appendChild(secPopAll);
secPop.appendChild(secPopNone);
bodyEl.appendChild(secPop);

const documentStub = {
  body: bodyEl,
  documentElement: { style: {} },
  getElementById(id) {
    if (!id || typeof id !== "string") return null;
    if (!els.has(id)) {
      const tag = id.startsWith("cv") ? "CANVAS"
        : (id.startsWith("in-") || id.startsWith("show") || id.startsWith("f-") || id === "areaShrink" ? "INPUT" : "DIV");
      const el = makeEl(id, tag);
      if (id === "showLoads" || id === "showAreaMesh" || id === "f-moment" || id === "f-areacloud" || id === "f-cuts" || id === "cut-snap") {
        el.checked = true;
      }
      bodyEl.appendChild(el);
    }
    return els.get(id);
  },
  querySelector(sel) { return findAll(documentRoot, sel)[0] || null; },
  querySelectorAll(sel) { return findAll(documentRoot, sel); },
  createElement(tag) { return makeEl("", tag); },
  createTextNode(t) { return { nodeType: 3, textContent: String(t || "") }; },
  addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); },
  removeEventListener() {}
};

// 初始化 4 个画布
for (const cid of ["cv", "cv1", "cv2", "cv3"]) {
  const c = makeEl(cid, "CANVAS");
  c.width = 960; c.height = 680;
  bodyEl.appendChild(c);
}

globalThis.window = globalThis;
globalThis.document = documentStub;
globalThis.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
globalThis.devicePixelRatio = 1;
globalThis.innerWidth = 1280;
globalThis.innerHeight = 800;
globalThis.addEventListener = (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); };
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
globalThis.cancelAnimationFrame = () => {};
globalThis.Event = class { constructor(t) { this.type = t; } };
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } };
globalThis.HTMLElement = class {};
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });

// 加载项目脚本
const scriptFiles = [
  "i18n.js", "solver.js", "load_cases.js", "response_spectrum.js",
  "column_pmm.js", "design.js", "overall_report.js", "calcbook.js",
  "model_check.js", "rebar_plan.js", "yjk_model.js", "yjk_ui.js",
  "model_ui.js", "project_io.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"
];
for (const sf of scriptFiles) {
  const src = readFileSync(path.join(ROOT, sf), "utf8");
  (0, eval)(src);
}

// 执行 index.html 内联脚本，并在 IIFE 末尾暴露测试钩子
const sStart = html.lastIndexOf("<script>");
const sEnd = html.indexOf("</script>", sStart);
if (sStart < 0 || sEnd <= sStart) throw new Error("无法提取 index.html 内联脚本");
const inlineJs = html.slice(sStart + "<script>".length, sEnd);
const hookSnippet = `
window.__TEST_API__ = {
  getD: function () { return D; },
  draw: draw,
  setMenu: setMenu,
  enterYJKWithProject: enterYJKWithProject,
  buildSnapshot: buildSnapshot,
  applySnapshot: applySnapshot,
  syncRibbonToggles: syncRibbonToggles,
  isSecTypeOn: isSecTypeOn,
  toggleSecMaster: toggleSecMaster,
  toggleSecSubkind: toggleSecSubkind,
  setAllSecSubkinds: setAllSecSubkinds,
  closeSecPopover: closeSecPopover
};
`;
const iifeIdx = inlineJs.lastIndexOf("})();");
if (iifeIdx < 0) throw new Error("未找到 IIFE 结尾");
const hookedScript = inlineJs.slice(0, iifeIdx) + hookSnippet + inlineJs.slice(iifeIdx);
(0, eval)(hookedScript);

const API = window.__TEST_API__;
const D = API.getD();

// 构造包含 柱 / 梁 / 剪力墙 / 楼板(导荷+壳) / 层内斜撑 的 YJK 工程
const proj = FrameYJK.createDefaultProject({ baysX: 2, baysY: 1, spanX: 6, spanY: 6, stories: 2, storyH: 3.6 });
const sf1 = proj.stdFloors[0];
// 确保标准层同时有柱(500x500)、梁(300x600)、墙(t=250)、板(h=120)、撑(200x200)
const nByCoord = (x, y) => sf1.nodes.find((n) => Math.abs(n.x - x) < 1e-3 && Math.abs(n.y - y) < 1e-3);
const n00 = nByCoord(0, 0), n60 = nByCoord(6, 0), n66 = nByCoord(6, 6), n126 = nByCoord(12, 6);
FrameYJK.addStdWall(sf1, n00.id, n60.id, { t: 0.25 });
FrameYJK.addStdBrace(sf1, { nodeId: n60.id, zEnd: "bot", dz: 0 }, { nodeId: n66.id, zEnd: "top", dz: 0 }, { sec: { type: "rect", b: 0.2, h: 0.2 } });
if (sf1.slabs && sf1.slabs.length >= 2) {
  sf1.slabs[0].t = 0.12; sf1.slabs[0].loadMode = "twoWay";
  sf1.slabs[1].t = 0.14; sf1.slabs[1].loadMode = "femShell";
}

console.log("\n## 2. 进入 YJK 模式与分体按钮交互");
API.enterYJKWithProject(proj);
check("从自由模式进入 YJK 默认开启截面显示 (5/5)", D.showSec === true && yjkSplit.sp.classList.contains("on") && !yjkSplit.sp.classList.contains("partial") && yjkSplit.cnt.textContent === "");

// 点击下拉箭头展开浮层
yjkSplit.drop.click();
check("点击右侧箭头 ▾ 弹出 #secFilterPopover 且标记 open", !secPop.classList.contains("hidden") && yjkSplit.sp.classList.contains("open") && yjkSplit.drop.getAttribute("aria-expanded") === "true" && secPopStat.textContent === "5/5");

// 逐项取消 梁/墙/板/撑，确认浮层不自动关闭且状态进入 partial (1/5)
for (const k of ["beam", "wall", "slab", "brace"]) {
  popChks[k].checked = false;
  popChks[k].dispatch("change");
}
check("多选取消 4 项后浮层保持打开且按钮显示部分态 1/5",
  !secPop.classList.contains("hidden") && yjkSplit.sp.classList.contains("on") && yjkSplit.sp.classList.contains("partial") && yjkSplit.cnt.textContent === "1/5" && secPopStat.textContent === "1/5");

// 记忆恢复测试：勾选 wall -> 变成 col+wall (2/5)，点主按钮关闭，再点主按钮恢复 col+wall
popChks.wall.checked = true; popChks.wall.dispatch("change");
check("再勾选墙后为 2/5 (柱+墙)", yjkSplit.cnt.textContent === "2/5" && API.isSecTypeOn("col") && API.isSecTypeOn("wall") && !API.isSecTypeOn("beam"));

yjkSplit.main.click();
check("点击左半主按钮一键关闭所有截面", D.showSec === false && !yjkSplit.sp.classList.contains("on") && yjkSplit.cnt.textContent === "" && secPopStat.textContent === "0/5" && !popChks.col.checked);

yjkSplit.main.click();
check("再次点击左半主按钮精确恢复上次勾选的 2/5 (柱+墙)", D.showSec === true && yjkSplit.cnt.textContent === "2/5" && API.isSecTypeOn("col") && API.isSecTypeOn("wall") && !API.isSecTypeOn("beam") && !API.isSecTypeOn("slab"));

// 关闭态从浮层单勾一项：仅开启该项
yjkSplit.main.click(); // 关
popChks.slab.checked = true; popChks.slab.dispatch("change");
check("主开关关闭时从浮层勾选「板」，仅开启板 (1/5) 而非全开",
  D.showSec === true && yjkSplit.cnt.textContent === "1/5" && API.isSecTypeOn("slab") && !API.isSecTypeOn("col") && !API.isSecTypeOn("wall"));

// 取消最后一项自动关主开关
popChks.slab.checked = false; popChks.slab.dispatch("change");
check("取消最后一个已勾子项后主开关自动关闭", D.showSec === false && !yjkSplit.sp.classList.contains("on"));

// 全选 / 清空
secPopAll.click();
check("点击「全选」恢复 5/5 全部开启", D.showSec === true && !yjkSplit.sp.classList.contains("partial") && secPopStat.textContent === "5/5");
secPopNone.click();
check("点击「清空」一键关闭", D.showSec === false && secPopStat.textContent === "0/5");

// Esc 关闭浮层
const escEv = { key: "Escape" };
(docListeners.keydown || []).forEach((fn) => fn(escEv));
check("按 Esc 键收起浮层", secPop.classList.contains("hidden") && !yjkSplit.sp.classList.contains("open"));

console.log("\n## 3. YJK 2D 标准层平面按子项精准渲染");
function renderPlanTexts(filterObj, showSec = true) {
  D.showSec = showSec;
  D.secFilter = { col: false, beam: false, wall: false, slab: false, brace: false, ...filterObj };
  D.showIds = false;
  D.showLoads = true;
  D.showLoadVals = false;
  clearDrawLog();
  API.draw();
  return drawLog.texts.slice();
}

const tNone = renderPlanTexts({}, false);
check("全部关闭截面时：无柱/梁/墙/板厚/撑截面文字（梁不再因 bs>=28 强显）",
  !tNone.some((t) => /500×500|300×600|墙 t=|h=120|h=140|200×200/.test(t)),
  `texts=${JSON.stringify(tNone.filter((t) => /×|t=|h=/.test(t)))}`);
check("建模菜单下不显示荷载文字（避免干扰视线）",
  !tNone.some((t) => /D=\d+.*L=\d+/.test(t)));

D.menu = "load"; D.showLoads = true; D.showLoadVals = true;
clearDrawLog(); API.draw();
check("切到荷载菜单后：关闭板截面仍保留荷载标注", drawLog.texts.some((t) => /D=\d+.*L=\d+/.test(t)));
D.showLoads = false; D.showLoadVals = false;
clearDrawLog(); API.draw();
check("荷载菜单关闭荷载符号与数值后，楼板荷载文字隐藏", !drawLog.texts.some((t) => /D=\d+.*L=\d+/.test(t)));
D.menu = "model"; D.showLoads = true;

const tCol = renderPlanTexts({ col: true });
check("仅开「柱」：只出现柱截面 500×500",
  tCol.some((t) => t.includes("500×500")) && !tCol.some((t) => /300×600|墙 t=|h=120|200×200/.test(t)));

const tBeam = renderPlanTexts({ beam: true });
check("仅开「梁」：只出现梁截面 300×600",
  tBeam.some((t) => t.includes("300×600")) && !tBeam.some((t) => /500×500|墙 t=|h=120|200×200/.test(t)));

const tWall = renderPlanTexts({ wall: true });
check("仅开「墙」：只出现墙厚 墙 t=250",
  tWall.some((t) => t.includes("墙 t=250")) && !tWall.some((t) => /500×500|300×600|h=120|200×200/.test(t)));

const tSlab = renderPlanTexts({ slab: true });
check("仅开「板」：只出现板厚 h=120 / h=140 [壳]",
  tSlab.some((t) => t.includes("h=120")) && tSlab.some((t) => t.includes("h=140 [壳]")) && !tSlab.some((t) => /500×500|300×600|墙 t=|200×200/.test(t)));

const tBrace = renderPlanTexts({ brace: true });
check("仅开「撑」：只出现斜撑截面 200×200",
  tBrace.some((t) => t.includes("200×200")) && !tBrace.some((t) => /500×500|300×600|墙 t=|h=120/.test(t)));

console.log("\n## 4. 全楼 3D 视图联动分项渲染");
// 切换到 assembly3d 全楼 3D 主窗
proj.activeViewTarget = { kind: "assembly3d", id: null };
D.winAssign = ["persp", "plan", "secX", "secY"];
function render3DTexts(filterObj, showSec = true) {
  D.showSec = showSec;
  D.secFilter = { col: false, beam: false, wall: false, slab: false, brace: false, ...filterObj };
  D.showMat = false;
  clearDrawLog();
  API.draw();
  return drawLog.texts.slice();
}

const t3Col = render3DTexts({ col: true });
check("3D 仅开「柱」：显示柱截面且无梁/墙/板/撑",
  t3Col.some((t) => /矩(0\.5x0\.5|500x500)/.test(t)) && !t3Col.some((t) => /矩(0\.3x0\.6|300x600)|墙 t=|h=120|h=140|矩(0\.2x0\.2|200x200)/.test(t)),
  `sample=${JSON.stringify(t3Col.filter((t) => /矩|墙 t=|h=/.test(t)).slice(0, 4))}`);

const t3Beam = render3DTexts({ beam: true });
check("3D 仅开「梁」：显示梁截面且无柱/墙/板/撑",
  t3Beam.some((t) => /矩(0\.3x0\.6|300x600)/.test(t)) && !t3Beam.some((t) => /矩(0\.5x0\.5|500x500)|墙 t=|h=120|h=140|矩(0\.2x0\.2|200x200)/.test(t)),
  `sample=${JSON.stringify(t3Beam.filter((t) => /矩|墙 t=|h=/.test(t)).slice(0, 4))}`);

const t3Wall = render3DTexts({ wall: true });
check("3D 仅开「墙」：显示剪力墙 墙 t=250 且无柱/梁/板/撑",
  t3Wall.some((t) => /墙 t=250/.test(t)) && !t3Wall.some((t) => /矩(0\.5x0\.5|500x500)|矩(0\.3x0\.6|300x600)|h=120|h=140|矩(0\.2x0\.2|200x200)/.test(t)));

const t3Slab = render3DTexts({ slab: true });
check("3D 仅开「板」：同时显示导荷板 h=120 与壳板 h=140",
  t3Slab.some((t) => /h=120/.test(t)) && t3Slab.some((t) => /h=140/.test(t)) && !t3Slab.some((t) => /矩(0\.5x0\.5|500x500)|矩(0\.3x0\.6|300x600)|墙 t=|矩(0\.2x0\.2|200x200)/.test(t)));

const t3Brace = render3DTexts({ brace: true });
check("3D 仅开「撑」：显示斜撑截面 200×200 且无柱/梁/墙/板",
  t3Brace.some((t) => /矩(0\.2x0\.2|200x200)/.test(t)) && !t3Brace.some((t) => /矩(0\.5x0\.5|500x500)|矩(0\.3x0\.6|300x600)|墙 t=|h=120|h=140/.test(t)),
  `sample=${JSON.stringify(t3Brace.filter((t) => /矩|墙 t=|h=/.test(t)).slice(0, 4))}`);

console.log("\n## 5. 快照持久化往返 (buildSnapshot / applySnapshot)");
D.showSec = true;
D.secFilter = { col: true, beam: false, wall: true, slab: false, brace: false };
const snap = JSON.parse(JSON.stringify(API.buildSnapshot()));
D.showSec = false;
D.secFilter = { col: true, beam: true, wall: true, slab: true, brace: true };
API.applySnapshot(snap);
check("恢复快照后 showSec 与 secFilter (柱+墙 2/5) 精确还原",
  D.showSec === true && D.secFilter.col === true && D.secFilter.beam === false && D.secFilter.wall === true && D.secFilter.slab === false && D.secFilter.brace === false && yjkSplit.cnt.textContent === "2/5");

console.log(`\n========================================\n汇总：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
