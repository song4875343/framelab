/* FrameLab 荷载三类分体开关、显示场景边界、自动板自重与楼板分色专项验证（纯 Node 运行）：
 *   1. 静态检查：荷载「符号 ▾」三类分体按钮（nodeBeam / slab / trib）、顶层浮层与 i18n
 *   2. 显示场景边界：仅在「荷载菜单」与「检查 → 导荷视图」显示荷载符号/数值/导荷线，建模/分析/结果/设计/检查非导荷视图一律隐藏
 *   3. 三类荷载分体按钮交互：主按钮一键开关与记忆恢复、部分态 n/3、单勾/取消最后一项、全选/清空、Esc 关闭
 *   4. 自动板自重（参考 YJK）：自重与附加恒载分开显示、改板厚自动联动自重、老模型无字段默认关闭兼容总恒载、壳板不重复计入自重
 *   5. 楼板半透明涂色规则：
 *      - 荷载面板：按（附加D, L）分色，与板厚/板自重无关；左侧渲染分色图例
 *      - 非荷载面板 + 开板截面：按板厚分色（不同板厚不同色）
 *      - 非荷载面板 + 关板截面：全部统一浅蓝色
 *   6. YJK 2D 梁上荷载/节点荷载绘制 + 3D 荷载分项过滤 + 快照持久化往返
 * 运行：node tests/verify_load_display_and_slab_sw.mjs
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

console.log("FrameLab 荷载三类显示开关 / 自动板自重 / 楼板分色专项验证\n");

console.log("## 1. 静态结构与国际化检查");
check("YJK/自由/检查工具条均含荷载分体按钮 data-load-split",
  html.includes('data-load-split="yjk"') && html.includes('data-load-split="free"') && html.includes('data-load-split="check"'));
check("顶层浮层 #loadFilterPopover 含三类子项 (nodeBeam / slab / trib)",
  html.includes('id="loadFilterPopover"') &&
  ["nodeBeam", "slab", "trib"].every((k) => html.includes(`data-loadkind="${k}"`)) &&
  html.includes('id="loadPopAll"') && html.includes('id="loadPopNone"'));
check("i18n.js 包含 loadPop.* 中英文词条",
  i18nSrc.includes('"loadPop.nodeBeam": "节点/梁荷载"') && i18nSrc.includes('"loadPop.trib": "Yield Lines"'));

// ==================== 无头 DOM / Canvas 环境 ====================
const drawLog = { texts: [], fills: [], strokes: [] };
function clearDrawLog() {
  drawLog.texts.length = 0;
  drawLog.fills.length = 0;
  drawLog.strokes.length = 0;
}

function makeCtx() {
  const store = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1 };
  let curPathOps = [];
  return new Proxy(store, {
    get(t, k) {
      if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
      if (k === "getImageData") return () => ({ data: [] });
      if (k === "createLinearGradient") return () => ({ addColorStop() {} });
      if (k === "beginPath") return () => { curPathOps = []; };
      if (k === "moveTo" || k === "lineTo") return (x, y) => { curPathOps.push([k, x, y]); };
      if (k === "closePath") return () => { curPathOps.push(["close"]); };
      if (k === "fill") return () => { drawLog.fills.push({ color: t.fillStyle, ops: curPathOps.slice() }); };
      if (k === "stroke") return () => { drawLog.strokes.push({ color: t.strokeStyle, lw: t.lineWidth, ops: curPathOps.slice() }); };
      if (k === "fillText") return (txt) => { drawLog.texts.push({ txt: String(txt), color: t.fillStyle }); };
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

const ribbonBar = makeEl("ribbonBar", "DIV", ["ribbon"]);
const yjkLoadStrip = makeEl("yjkLoadStrip", "DIV", ["hidden"]);
ribbonBar.appendChild(yjkLoadStrip);
bodyEl.appendChild(ribbonBar);

function buildLoadSplit(mode) {
  const sp = makeEl("", "DIV", ["rbtn-split"], { "data-load-split": mode });
  const main = makeEl("", "BUTTON", ["rbtn", "toggle", "rbtn-split-main"], { "data-load-master": "1" });
  const lbl = makeEl("", "SPAN", [], { "data-i18n": "rib.loadSym" });
  lbl.textContent = "符号";
  const cnt = makeEl("", "SPAN", ["rbtn-sec-cnt"], { "data-load-cnt": "1" });
  main.appendChild(lbl); main.appendChild(cnt);
  const drop = makeEl("", "BUTTON", ["rbtn", "toggle", "rbtn-split-drop"], { "data-load-drop": "1", "aria-expanded": "false" });
  drop.textContent = "▾";
  sp.appendChild(main); sp.appendChild(drop);
  return { sp, main, cnt, drop };
}
const yjkLoadSplit = buildLoadSplit("yjk");
yjkLoadStrip.appendChild(yjkLoadSplit.sp);

const loadPop = makeEl("loadFilterPopover", "DIV", ["sec-pop", "hidden"]);
const loadPopStat = makeEl("loadPopStat", "SPAN", ["sec-pop-stat"]);
loadPop.appendChild(loadPopStat);
const loadChks = {};
for (const k of ["nodeBeam", "slab", "trib", "slabTransfer"]) {
  const lab = makeEl("", "LABEL", ["sec-pop-item"]);
  const inp = makeEl("", "INPUT", [], { type: "checkbox", "data-loadkind": k });
  lab.appendChild(inp);
  loadPop.appendChild(lab);
  loadChks[k] = inp;
}
const loadPopAll = makeEl("loadPopAll", "BUTTON", ["sec-pop-act"]);
const loadPopNone = makeEl("loadPopNone", "BUTTON", ["sec-pop-act"]);
loadPop.appendChild(loadPopAll);
loadPop.appendChild(loadPopNone);
bodyEl.appendChild(loadPop);

const documentStub = {
  body: bodyEl,
  documentElement: { style: {} },
  getElementById(id) {
    if (!id || typeof id !== "string") return null;
    if (!els.has(id)) {
      const tag = id.startsWith("cv") ? "CANVAS"
        : (id.startsWith("in-") || id.startsWith("show") || id.startsWith("f-") || id === "areaShrink" ? "INPUT" : "DIV");
      const el = makeEl(id, tag);
      if (id === "showLoads" || id === "showLoadVals" || id === "showAreaMesh" || id === "f-moment" || id === "f-areacloud" || id === "f-cuts" || id === "cut-snap") {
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

for (const sf of [
  "i18n.js", "solver.js", "load_cases.js", "response_spectrum.js",
  "column_pmm.js", "design.js", "overall_report.js", "calcbook.js",
  "model_check.js", "rebar_plan.js", "yjk_model.js", "yjk_ui.js",
  "model_ui.js", "project_io.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"
]) {
  (0, eval)(readFileSync(path.join(ROOT, sf), "utf8"));
}

const sStart = html.lastIndexOf("<script>");
const sEnd = html.indexOf("</script>", sStart);
const inlineJs = html.slice(sStart + "<script>".length, sEnd);
const hookSnippet = `
window.__TEST_API__ = {
  getD: function () { return D; },
  draw: draw,
  setMenu: setMenu,
  enterYJKWithProject: enterYJKWithProject,
  buildSnapshot: buildSnapshot,
  applySnapshot: applySnapshot,
  isLoadDisplayScene: isLoadDisplayScene,
  isLoadTypeOn: isLoadTypeOn,
  isLoadValsOn: isLoadValsOn
};
`;
const iifeIdx = inlineJs.lastIndexOf("})();");
(0, eval)(inlineJs.slice(0, iifeIdx) + hookSnippet + inlineJs.slice(iifeIdx));

const API = window.__TEST_API__;
const D = API.getD();

console.log("\n## 2. 自动板自重计算与老模型兼容性");
{
  // (a) 开启自动板自重的新工程：3 块板（S1: t=0.12 附D=-2 L=-2；S2: t=0.16 附D=-2 L=-2；S3: t=0.12 附D=-3 L=-3.5）
  const pNew = FrameYJK.createDefaultProject({
    xSpacings: [6, 6, 6], ySpacings: [6], stories: 1,
    slabT: 0.12, slabD: -2.0, slabL: -2.0, autoSlabSelfWeight: true
  });
  const sf = pNew.stdFloors[0];
  sf.slabs[0].t = 0.12; sf.slabs[0].loads = { D: -2.0, L: -2.0 }; // 自重 -3.0, 附D -2.0 => 总D -5.0 (area 36 => 180kN)
  sf.slabs[1].t = 0.16; sf.slabs[1].loads = { D: -2.0, L: -2.0 }; // 自重 -4.0, 附D -2.0 => 总D -6.0 (area 36 => 216kN)
  sf.slabs[2].t = 0.12; sf.slabs[2].loads = { D: -3.0, L: -3.5 }; // 自重 -3.0, 附D -3.0 => 总D -6.0 (area 36 => 216kN)
  const cNew = FrameYJK.compile(pNew);
  check("开启自动板自重：slabSelfWeight(120mm)=-3.0, (160mm)=-4.0",
    Math.abs(FrameYJK.slabSelfWeight(sf.slabs[0]) - (-3.0)) < 1e-6 &&
    Math.abs(FrameYJK.slabSelfWeight(sf.slabs[1]) - (-4.0)) < 1e-6);
  check("开启自动板自重：总恒载导荷精确 = 180+216+216 = 612kN（其中板自重 360kN）",
    Math.abs(cNew.stats.slabLoadTotalD - 612) < 1e-3 && Math.abs(cNew.stats.slabSelfWeightTotalD - 360) < 1e-3,
    `totalD=${cNew.stats.slabLoadTotalD} swD=${cNew.stats.slabSelfWeightTotalD}`);

  // (b) 老模型（无 autoSlabSelfWeight 字段）：按总恒载计算，不额外叠自重
  const legacyRaw = JSON.parse(JSON.stringify(pNew));
  delete legacyRaw.autoSlabSelfWeight;
  legacyRaw.stdFloors[0].slabs.forEach((s) => { s.loads = { D: -5.0, L: -2.0 }; });
  const pOld = FrameYJK.normalizeProject(legacyRaw);
  const cOld = FrameYJK.compile(pOld);
  check("老模型无 autoSlabSelfWeight 字段时默认关闭，恒载按总荷载 3×36×5=540kN 不重算自重",
    pOld.autoSlabSelfWeight === false && Math.abs(cOld.stats.slabLoadTotalD - 540) < 1e-3 && Math.abs(cOld.stats.slabSelfWeightTotalD) < 1e-6,
    `autoSW=${pOld.autoSlabSelfWeight} totalD=${cOld.stats.slabLoadTotalD}`);

  // (c) 有限元壳板开启 autoSlabSelfWeight 时，model_check.js 荷载统计不重复计入板自重
  const pShell = FrameYJK.createDefaultProject({
    xSpacings: [6], ySpacings: [6], stories: 1,
    slabT: 0.12, slabD: -2.0, slabL: -2.0, slabLoadMode: "femShell", autoSlabSelfWeight: true
  });
  const cShell = FrameYJK.compile(pShell);
  const ls = FrameModelCheck.buildLoadStats({
    D: { autoSelfWeight: true, modelMode: "yjk" },
    model: cShell.model, memMat: cShell.memMat, memSec: cShell.memSec,
    areaMat: cShell.areaMat, areaSec: cShell.areaSec, loadCaseStore: cShell.loadCaseStore,
    yjkProject: pShell
  });
  const areaDLoad = cShell.loadCaseStore.D.areaLoads[cShell.model.areas[0].id];
  check("壳板开启自动板自重时 qz=-5.0 且标记 _includesSlabSW=true，数检自重不双算壳板",
    Math.abs(areaDLoad.qz - (-5.0)) < 1e-6 && areaDLoad._includesSlabSW === true &&
    Math.abs(ls.caseSummary.D.bySource.manualArea.fz - (-180)) < 1e-3,
    `qz=${areaDLoad.qz} areaFz=${ls.caseSummary.D.bySource.manualArea.fz}`);
}

console.log("\n## 3. 荷载显示场景边界 + 三类分体开关交互");
const proj = FrameYJK.createDefaultProject({
  xSpacings: [6, 6, 6], ySpacings: [6], stories: 1,
  slabT: 0.12, slabD: -2.0, slabL: -2.0, autoSlabSelfWeight: true
});
const sf1 = proj.stdFloors[0];
// S1(t=120, 附D=-2, L=-2), S2(t=160, 附D=-2, L=-2 -> 与 S1 同荷载组合不同板厚!), S3(t=120, 附D=-3, L=-3.5 -> 不同荷载组合同板厚!)
sf1.slabs[0].t = 0.12; sf1.slabs[0].loads = { D: -2.0, L: -2.0 };
sf1.slabs[1].t = 0.16; sf1.slabs[1].loads = { D: -2.0, L: -2.0 };
sf1.slabs[2].t = 0.12; sf1.slabs[2].loads = { D: -3.0, L: -3.5 };
// 给第一根梁加手工线荷载，给第一个节点加手工节点荷载
sf1.beams[0].loads = { D: [{ type: "udl", q: -8.5 }], L: [] };
sf1.nodeLoads = { D: { [sf1.nodes[0].id]: { fx: 0, fy: 0, fz: -25 } } };

API.enterYJKWithProject(proj);

// 建模菜单：不应显示任何荷载文字/导荷线
D.menu = "model"; D.showLoads = true; D.showLoadVals = true;
clearDrawLog(); API.draw();
const modelTexts = drawLog.texts.map((x) => x.txt);
check("建模菜单下不显示任何板自重/附加恒载/梁荷载/节点荷载文字",
  !modelTexts.some((t) => /自重=|附D=|总D=|qD=|Fz=/.test(t)),
  `modelTexts=${JSON.stringify(modelTexts.filter((t) => /自重|附D|qD|Fz/.test(t)))}`);

// 结果、设计、检查-问题 均不显示荷载
for (const [m, vz] of [["result", "issues"], ["design", "issues"], ["check", "issues"], ["check", "sec"]]) {
  D.menu = m; D.checkViz = vz;
  check(`菜单 ${m}(${vz}) 不允许显示荷载`, !API.isLoadDisplayScene());
}
D.menu = "load";
check("荷载菜单允许显示荷载", API.isLoadDisplayScene());
D.menu = "check"; D.checkViz = "load";
check("检查 → 导荷视图允许显示荷载", API.isLoadDisplayScene());

// 切回荷载菜单，测试四类分体开关交互（默认 slabTransfer=false，即 3/4）
API.setMenu("load");
yjkLoadSplit.drop.click();
check("点击荷载「符号」右侧箭头展开 #loadFilterPopover (3/4)",
  !loadPop.classList.contains("hidden") && yjkLoadSplit.sp.classList.contains("open") && loadPopStat.textContent === "3/4");

loadChks.trib.checked = false; loadChks.trib.dispatch("change");
check("取消「板导荷线」后进入部分态 2/4 且浮层不收起",
  !loadPop.classList.contains("hidden") && yjkLoadSplit.sp.classList.contains("partial") && yjkLoadSplit.cnt.textContent === "2/4");

yjkLoadSplit.main.click();
check("点击荷载左半主按钮一键关闭", D.showLoads === false && !yjkLoadSplit.sp.classList.contains("on") && loadPopStat.textContent === "0/4");

yjkLoadSplit.main.click();
check("再点荷载左半主按钮恢复上次 2/4（仅 nodeBeam + slab）",
  D.showLoads === true && yjkLoadSplit.cnt.textContent === "2/4" && API.isLoadTypeOn("nodeBeam") && API.isLoadTypeOn("slab") && !API.isLoadTypeOn("trib"));

loadPopAll.click();
check("点击「全选」恢复 4/4", D.showLoads === true && !yjkLoadSplit.sp.classList.contains("partial") && loadPopStat.textContent === "4/4");

console.log("\n## 4. 荷载面板单独显示自重与附加恒载 + 梁/节点荷载 + 涂色规则");
// 辅助提取 3 块楼板多边形的填充颜色（多边形有 4 条 moveTo/lineTo + close）
function slabFillColors() {
  return drawLog.fills
    .filter((f) => f.ops.filter((o) => o[0] === "moveTo" || o[0] === "lineTo").length === 4 && f.ops.some((o) => o[0] === "close"))
    .map((f) => f.color);
}

// 4A. 荷载菜单下：自重与附加恒载单独显示 + 同(附D,L)不同板厚同色、不同(附D,L)不同色
D.menu = "load"; D.showLoads = true; D.showLoadVals = true;
D.loadFilter = { nodeBeam: true, slab: true, trib: true };
clearDrawLog(); API.draw();
const loadTexts = drawLog.texts.map((x) => x.txt);
check("荷载面板单独显示板自重（自重=3 / 自重=4）与附加恒活（附D=2 L=2 / 附D=3 L=3.5）",
  loadTexts.includes("自重=3") && loadTexts.includes("自重=4") && loadTexts.includes("附D=2 L=2") && loadTexts.includes("附D=3 L=3.5"),
  `slabTexts=${JSON.stringify(loadTexts.filter((t) => /自重|附D/.test(t)))}`);
check("荷载面板同时显示梁线荷载 恒8.5 与节点荷载 Fz=25",
  loadTexts.some((t) => t.includes("恒8.5")) && loadTexts.includes("Fz=25"));

const loadSlabFills = slabFillColors();
check("荷载面板按（附加D, L）分色且与板厚/板自重无关：S1(t=120) 与 S2(t=160) 同色，S3(附D=3 L=3.5) 异色",
  loadSlabFills.length >= 3 && loadSlabFills[0] === loadSlabFills[1] && loadSlabFills[0] !== loadSlabFills[2],
  `fills=${JSON.stringify(loadSlabFills.slice(0, 3))}`);

// 仅开 nodeBeam、关 slab 和 trib：不显示板自重/附D，保留梁/节点荷载
D.loadFilter = { nodeBeam: true, slab: false, trib: false, slabTransfer: false };
clearDrawLog(); API.draw();
const nbOnlyTexts = drawLog.texts.map((x) => x.txt);
check("仅开「节点/梁荷载」：保留 恒8.5 / Fz=25，隐藏板自重与附D",
  nbOnlyTexts.some((t) => t.includes("恒8.5")) && nbOnlyTexts.includes("Fz=25") && !nbOnlyTexts.some((t) => /自重=|附D=/.test(t)));

// 4B. 建模菜单 + 显示板截面：不同板厚不同色（S1 t=120 与 S3 t=120 同色，S2 t=160 异色）
D.menu = "model"; D.showSec = true; D.secFilter = { col: false, beam: false, wall: false, slab: true, brace: false };
clearDrawLog(); API.draw();
const thickFills = slabFillColors();
check("建模菜单开启「截面-板」：不同板厚涂色不同（S1/S3=120mm 同色，S2=160mm 异色）",
  thickFills.length >= 3 && thickFills[0] === thickFills[2] && thickFills[0] !== thickFills[1],
  `fills=${JSON.stringify(thickFills.slice(0, 3))}`);

// 4C. 建模菜单 + 关闭板截面：所有板均为统一浅蓝色
D.menu = "model"; D.showSec = false;
clearDrawLog(); API.draw();
const uniformFills = slabFillColors();
check("建模菜单关闭「截面-板」：所有楼板均为统一浅蓝色",
  uniformFills.length >= 3 && uniformFills[0] === uniformFills[1] && uniformFills[1] === uniformFills[2] && uniformFills[0].includes("59,130,246"),
  `fills=${JSON.stringify(uniformFills.slice(0, 3))}`);

// 4D. 左侧荷载面板渲染分色图例与自动板自重开关
API.setMenu("load");
const mgrHtml = document.getElementById("yjkManagerCard").innerHTML;
check("左侧 YJK 荷载面板包含自动板自重开关与恒活分色图例",
  mgrHtml.includes('id="yjk-auto-slab-sw"') && mgrHtml.includes("楼面荷载分色图例") && mgrHtml.includes("附D=2 · L=2") && mgrHtml.includes("附D=3 · L=3.5"));

console.log("\n## 5. 全楼 3D 视图荷载场景隔离与分项过滤 + 快照持久化");
proj.activeViewTarget = { kind: "assembly3d", id: null };
D.winAssign = ["persp", "plan", "secX", "secY"];
D.menu = "model"; D.showLoads = true; D.showLoadVals = true;
clearDrawLog(); API.draw();
check("3D 建模菜单下不绘制任何荷载数值（无 q= / Fz）",
  !drawLog.texts.some((x) => /^q=|^Fz/.test(x.txt)));

D.menu = "load"; D.loadFilter = { nodeBeam: true, slab: true, trib: true };
clearDrawLog(); API.draw();
check("3D 荷载菜单下开启 nodeBeam 绘制梁/节点荷载数值",
  drawLog.texts.some((x) => /^q=/.test(x.txt)));

D.loadFilter = { nodeBeam: false, slab: true, trib: true };
clearDrawLog(); API.draw();
check("3D 荷载菜单下关闭 nodeBeam 后隐藏梁/节点荷载数值",
  !drawLog.texts.some((x) => /^q=/.test(x.txt)));

// 快照往返
D.loadFilter = { nodeBeam: true, slab: false, trib: true };
const snap = JSON.parse(JSON.stringify(API.buildSnapshot()));
D.loadFilter = { nodeBeam: true, slab: true, trib: true };
API.applySnapshot(snap);
check("快照往返精确保留 D.loadFilter 与 yjkProject.autoSlabSelfWeight",
  D.loadFilter.nodeBeam === true && D.loadFilter.slab === false && D.loadFilter.trib === true &&
  snap.yjkProject && snap.yjkProject.autoSlabSelfWeight === true);

console.log(`\n========================================\n汇总：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
