/* FrameLab 状态栏执行状态标记（已自动执行 / 已手动执行 / 待手动执行）专项验证（纯 Node 运行）
 * 运行：node tests/verify_exec_status_badge.mjs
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
const appCss = readFileSync(path.join(ROOT, "app.css"), "utf8");
const i18nSrc = readFileSync(path.join(ROOT, "i18n.js"), "utf8");

console.log("## 1. 静态 HTML / CSS / i18n 检查");
check("状态栏包含 #sb-exec-status 按钮", html.includes('id="sb-exec-status"'));
check("CSS 包含 auto-done / manual-done / manual-pending / running 样式",
  appCss.includes(".sb-exec-status.auto-done") &&
  appCss.includes(".sb-exec-status.manual-done") &&
  appCss.includes(".sb-exec-status.manual-pending") &&
  appCss.includes(".sb-exec-status.running"));
check("i18n.js 包含中英文执行状态词条",
  i18nSrc.includes('"sb.execAutoDone": "已自动执行"') &&
  i18nSrc.includes('"sb.execManualPending": "待手动执行"') &&
  i18nSrc.includes('"sb.execManualDone": "已手动执行"') &&
  i18nSrc.includes('"sb.execAutoDone": "Auto Executed"') &&
  i18nSrc.includes('"sb.execManualPending": "Manual Run Needed"'));

// 构建轻量 DOM 沙箱加载 index.html 业务脚本
function makeCtx() {
  const store = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1 };
  return new Proxy(store, {
    get(t, k) {
      if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
      if (k === "getImageData") return () => ({ data: [] });
      if (k === "createLinearGradient") return () => ({ addColorStop() {} });
      return (k in t) ? t[k] : (() => undefined);
    },
    set(t, k, v) { t[k] = v; return true; }
  });
}

function createEl(tag, id) {
  const listeners = {};
  const attrs = {};
  const cls = new Set();
  const el = {
    tagName: String(tag || "DIV").toUpperCase(),
    id: id || "",
    value: "",
    checked: false,
    disabled: false,
    textContent: "",
    innerHTML: "",
    title: "",
    width: 1200,
    height: 760,
    clientWidth: 1200,
    clientHeight: 760,
    scrollWidth: 1200,
    scrollLeft: 0,
    style: {},
    children: [],
    parentNode: null,
    dataset: {},
    classList: {
      add(...cs) { cs.forEach(c => c && cls.add(c)); },
      remove(...cs) { cs.forEach(c => cls.delete(c)); },
      toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
      contains(c) { return cls.has(c); }
    },
    get className() { return Array.from(cls).join(" "); },
    set className(v) { cls.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
    setAttribute(k, v) { attrs[k] = String(v); if (k === "id") el.id = String(v); if (k === "class") el.className = String(v); },
    getAttribute(k) { return (k in attrs) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
    removeEventListener(ev, fn) { if (listeners[ev]) listeners[ev] = listeners[ev].filter(f => f !== fn); },
    dispatchEvent(ev) {
      const e = typeof ev === "string" ? { type: ev, target: el, preventDefault() {}, stopPropagation() {} } : ev;
      e.target = e.target || el;
      (listeners[e.type] || []).forEach(fn => fn.call(el, e));
      return true;
    },
    click() { el.dispatchEvent({ type: "click", target: el, preventDefault() {}, stopPropagation() {} }); },
    appendChild(c) { if (c) { c.parentNode = el; el.children.push(c); } return c; },
    removeChild(c) { el.children = el.children.filter(x => x !== c); return c; },
    insertBefore(c) { return el.appendChild(c); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getElementsByTagName() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 760, right: 1200, bottom: 760 }; },
    getContext() { return makeCtx(); },
    focus() {}, blur() {}, scrollIntoView() {}
  };
  return el;
}

const byId = new Map();
// 预注册 index.html 中所有带 id 的元素
for (const m of html.matchAll(/<([a-zA-Z0-9]+)([^>]*)\bid="([^"]+)"([^>]*)>/g)) {
  const tag = m[1], rest = m[2] + " " + m[4], id = m[3];
  if (!byId.has(id)) {
    const el = createEl(tag, id);
    const valM = /\bvalue="([^"]*)"/.exec(rest);
    if (valM) el.value = valM[1];
    if (/\bchecked\b/.test(rest)) el.checked = true;
    const clsM = /\bclass="([^"]*)"/.exec(rest);
    if (clsM) el.className = clsM[1];
    byId.set(id, el);
  }
}

const bodyEl = createEl("body", "");
const docEl = createEl("html", "");
const storage = new Map();
const fakeWindow = {
  devicePixelRatio: 1,
  innerWidth: 1440,
  innerHeight: 900,
  localStorage: {
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(k, String(v)); },
    removeItem(k) { storage.delete(k); }
  },
  addEventListener() {},
  removeEventListener() {},
  requestAnimationFrame(fn) { return setTimeout(() => fn(Date.now()), 0); },
  cancelAnimationFrame(id) { clearTimeout(id); },
  alert() {},
  confirm() { return true; },
  prompt() { return null; },
  getComputedStyle() { return { getPropertyValue() { return "#ccc"; } }; },
  matchMedia() { return { matches: false, addEventListener() {} }; },
  location: { href: "http://localhost/", search: "", hash: "" }
};
const fakeDocument = {
  body: bodyEl,
  documentElement: docEl,
  getElementById(id) { return byId.get(id) || null; },
  createElement(tag) { return createEl(tag, ""); },
  createTextNode(t) { return { nodeType: 3, textContent: String(t || "") }; },
  querySelector(sel) {
    if (sel.startsWith("#")) return byId.get(sel.slice(1)) || null;
    return null;
  },
  querySelectorAll(sel) {
    if (sel.startsWith("#")) { const e = byId.get(sel.slice(1)); return e ? [e] : []; }
    return [];
  },
  addEventListener() {},
  removeEventListener() {}
};

globalThis.window = fakeWindow;
globalThis.document = fakeDocument;
globalThis.localStorage = fakeWindow.localStorage;
globalThis.alert = fakeWindow.alert;
globalThis.confirm = fakeWindow.confirm;
globalThis.requestAnimationFrame = fakeWindow.requestAnimationFrame;
globalThis.cancelAnimationFrame = fakeWindow.cancelAnimationFrame;
globalThis.getComputedStyle = fakeWindow.getComputedStyle;
fakeWindow.document = fakeDocument;
fakeWindow.window = fakeWindow;

// 加载核心脚本（与 index.html 顺序一致）
const scripts = [
  "i18n.js",
  "solver.js",
  "load_cases.js",
  "response_spectrum.js",
  "column_pmm.js",
  "design.js",
  "overall_report.js",
  "model_check.js",
  "compute_client.js",
  "app_io.js",
  "viewport_panels.js",
  "analysis_ui.js",
  "render3d.js"
];
for (const f of scripts) {
  const src = readFileSync(path.join(ROOT, f), "utf8");
  (0, eval)(src);
}

// 同步暴露到 globalThis 以便 inline script 读取
for (const k of Object.keys(fakeWindow)) {
  if (k.startsWith("Frame")) globalThis[k] = fakeWindow[k];
}

// 提取并执行 index.html 主内联脚本
const scriptBlocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const mainScript = scriptBlocks.reduce((a, b) => (b.length > a.length ? b : a), "");
(0, eval)(mainScript);

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const badge = byId.get("sb-exec-status");

console.log("\n## 1.5 空模型初始化 -> 状态栏标记隐藏");
check("空模型时状态栏标记隐藏", badge.classList.contains("hidden") && badge.getAttribute("data-exec-state") === "empty", "state=" + badge.getAttribute("data-exec-state"));

// 生成小规模默认示例模型并等待自动链路完成
fakeWindow.FrameLab.demo();
await wait(450);

console.log("\n## 2. 小规模默认模型：自动执行完成 -> 显示「已自动执行」");
check("状态栏标记可见", !badge.classList.contains("hidden"), "class=" + badge.className);
check("状态为 auto-done", badge.getAttribute("data-exec-state") === "auto-done", "state=" + badge.getAttribute("data-exec-state"));
check("文本包含「已自动执行」", badge.textContent.includes("已自动执行"), "text=" + badge.textContent);

console.log("\n## 3. 切换为手动模式并触发重建 -> 显示「待手动执行」");
const selAuto = byId.get("sel-autocompute");
selAuto.value = "manual";
selAuto.dispatchEvent("change");
fakeWindow.FrameLab.rebuild();
await wait(250);
check("手动模式下编辑后状态为 manual-pending", badge.getAttribute("data-exec-state") === "manual-pending", "state=" + badge.getAttribute("data-exec-state"));
check("文本包含「待手动执行」", badge.textContent.includes("待手动执行"), "text=" + badge.textContent);
check("悬浮提示说明待执行步骤", badge.title.includes("静力计算") && badge.title.includes("规范设计"), "title=" + badge.title);

console.log("\n## 4. 点击状态栏「待手动执行」标记 -> 自动触发全过程并切为「已手动执行」");
badge.click();
await wait(450);
check("点击标记执行全过程后状态为 manual-done", badge.getAttribute("data-exec-state") === "manual-done", "state=" + badge.getAttribute("data-exec-state"));
check("文本包含「已手动执行」", badge.textContent.includes("已手动执行"), "text=" + badge.textContent);

console.log("\n## 5. 手动模式下再次修改模型 -> 重新切回「待手动执行」");
fakeWindow.FrameLab.rebuild();
await wait(250);
check("再次修改后恢复为 manual-pending", badge.getAttribute("data-exec-state") === "manual-pending", "state=" + badge.getAttribute("data-exec-state"));

console.log("\n## 6. 智能模式下仅完成静力未完成设计的大规模模型 -> 仍显示「待手动执行」");
selAuto.value = "smart";
selAuto.dispatchEvent("change");
// 临时模拟大规模阈值超限
const origShouldAuto = fakeWindow.FrameCompute.shouldAutoSolve;
fakeWindow.FrameCompute.shouldAutoSolve = () => false;
fakeWindow.FrameLab.rebuild({ deferIfLarge: false, sync: true });
await wait(250);
check("大规模模型仅完成静力时仍为 manual-pending", badge.getAttribute("data-exec-state") === "manual-pending", "state=" + badge.getAttribute("data-exec-state"));
check("提示中仅列待执行反应谱/规范设计（不含静力）", !badge.title.includes("待执行：静力计算") && badge.title.includes("规范设计"), "title=" + badge.title);

console.log("\n## 7. 中英文切换同步刷新状态栏标记");
fakeWindow.FrameI18n.setLocale("en");
check("英文界面显示 Manual Run Needed", badge.textContent.includes("Manual Run Needed"), "text=" + badge.textContent);
fakeWindow.FrameI18n.setLocale("zh-CN");
check("切回中文界面恢复「待手动执行」", badge.textContent.includes("待手动执行"), "text=" + badge.textContent);

// 恢复 shouldAutoSolve，切回小规模自动模式
fakeWindow.FrameCompute.shouldAutoSolve = origShouldAuto;
fakeWindow.FrameLab.rebuild();
await wait(450);
check("恢复小规模自动模式后重新显示「已自动执行」", badge.getAttribute("data-exec-state") === "auto-done" && badge.textContent.includes("已自动执行"), "state=" + badge.getAttribute("data-exec-state") + ", text=" + badge.textContent);

console.log("\n========================================");
console.log("结果：" + nPass + " PASS / " + nFail + " FAIL");
if (nFail > 0) process.exit(1);
