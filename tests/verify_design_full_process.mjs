/* FrameLab「开始设计」与「全过程」联动检查与按总信息重算专项验证（纯 Node 运行）
 * 验证覆盖：
 *   1. 界面结构：工具条与侧栏「开始设计」旁均新增「全过程」按钮，状态栏含 #sb-design-status
 *   2. 点击「开始设计」：仅检查是否有自动风荷载与反应谱计算，缺失时仍继续设计并在状态栏给出提示
 *   3. 点击「全过程」：
 *      - 均缺失时按总信息自动补齐风荷载与反应谱并完成设计
 *      - 均已有且与总信息一致时直接继续设计（无不一致记录）
 *      - 已有自动风荷载与总信息不一致时（如 w0=0.45 vs 总信息 0.40 / 粗糙度 / 体型系数），按总信息重算风载后设计，并在状态栏提示与记录
 *      - 已有反应谱与总信息不一致时（如烈度/Tg/组合方法/D荷载变更），按总信息重算反应谱后设计，并在状态栏提示与记录
 *      - 3D 模式下双项不一致重算 + 浮窗记录展示 + Ribbon data-rclick 触发
 * 运行：node tests/verify_design_full_process.mjs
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

function matchesSimple(el, part) {
  if (!el || !el.classList || !el.tagName) return false;
  const s = part.trim();
  if (!s) return true;
  let rest = s;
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

function findAll(root, selector) {
  const out = [], seen = new Set();
  for (const rawSel of String(selector).split(",")) {
    const parts = rawSel.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    let scope = root, idx = 0;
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
            let p = c.parentNode, pi = parts.length - 2;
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

const els = new Map();
function makeEl(id, tagName, initClasses = [], initAttrs = {}) {
  const cls = new Set(initClasses);
  const attrs = { ...initAttrs };
  let _innerHTML = "";
  const el = {
    id: id || "", _id: id || "", tagName: (tagName || "DIV").toUpperCase(), type: "",
    value: "", checked: false, textContent: "",
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) { _innerHTML = String(v == null ? "" : v); if (!_innerHTML) { this.children.length = 0; } },
    title: "",
    width: 900, height: 640, clientWidth: 900, clientHeight: 640, scrollTop: 0,
    style: {}, dataset: {}, children: [], childNodes: [], parentNode: null, nextSibling: null,
    get firstChild() { return this.children[0] || null; },
    get className() { return [...cls].join(" "); },
    set className(v) { cls.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach((c) => cls.add(c)); },
    classList: {
      add(c) { cls.add(c); }, remove(c) { cls.delete(c); },
      toggle(c, f) {
        if (f === undefined) { if (cls.has(c)) { cls.delete(c); return false; } cls.add(c); return true; }
        if (f) cls.add(c); else cls.delete(c);
        return !!f;
      },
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
    remove() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 640 }; },
    getContext() { return makeCtx(); },
    getAttribute(k) { return (k in attrs) ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    removeAttribute(k) { delete attrs[k]; },
    querySelector(sel) { return findAll(this, sel)[0] || null; },
    querySelectorAll(sel) { return findAll(this, sel); },
    getElementsByTagName(tag) {
      const out = [], tU = String(tag).toUpperCase();
      (function walk(node) {
        for (const c of (node.children || [])) {
          if (c.tagName === tU) out.push(c);
          walk(c);
        }
      })(this);
      return out;
    },
    click() {
      let cur = el;
      while (cur) {
        (cur._ls.click || []).forEach((f) => f({ target: el, preventDefault() {}, stopPropagation() {} }));
        cur = cur.parentNode;
      }
    },
    dispatchEvent(ev) {
      let cur = el;
      while (cur) {
        (cur._ls[ev.type] || []).forEach((f) => f({ target: el, preventDefault() {}, stopPropagation() {} }));
        cur = cur.parentNode;
      }
    },
    scrollIntoView() {}, focus() {}
  };
  if (id) els.set(id, el);
  return el;
}

const documentRoot = makeEl("docroot", "HTML");
const bodyEl = makeEl("body", "BODY");
documentRoot.appendChild(bodyEl);

const ribbonBar = makeEl("ribbonBar", "DIV", ["ribbon"]);
const ribDesignRun = makeEl("", "BUTTON", ["rbtn", "primary"], { "data-rclick": "btn-design-run" });
const ribDesignFull = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-design-full" });
ribbonBar.appendChild(ribDesignRun);
ribbonBar.appendChild(ribDesignFull);
bodyEl.appendChild(ribbonBar);

const getEl = (id) => {
  if (!els.has(id)) {
    const el = makeEl(id, "DIV");
    bodyEl.appendChild(el);
  }
  return els.get(id);
};

// 初始化状态栏浮窗与表单默认控件
getEl("noticePopover").classList.add("hidden");
getEl("noticePopover").appendChild(getEl("noticePopBody"));
getEl("sb-design-status").classList.add("hidden");
getEl("calcPane").classList.add("hidden");
getEl("toolboxView").classList.add("hidden");
getEl("overallModal").classList.add("hidden");
getEl("comboModal").classList.add("hidden");

getEl("ml-type").value = "udl";
getEl("ds-steel").value = "GB50017-2017";
getEl("ds-conc").value = "GB50010-2010";
getEl("ds-loadcode").value = "GB55001";
getEl("ds-env").value = "1";
getEl("ds-seismic").value = "none";
getEl("wind-w0").value = "0.45";
getEl("wind-rough").value = "B";
getEl("wind-mus").value = "1.3";

const alerts = [];
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.devicePixelRatio = 1;
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.Event = class Event { constructor(t) { this.type = t; } };
globalThis.alert = (m) => { alerts.push(String(m)); };
globalThis.document = {
  body: bodyEl,
  documentElement: documentRoot,
  getElementById: getEl,
  querySelector: (sel) => findAll(documentRoot, sel)[0] || null,
  querySelectorAll: (sel) => findAll(documentRoot, sel),
  createElement: (tag) => makeEl("", tag),
  createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  addEventListener: () => {},
  removeEventListener: () => {}
};

console.log("## 1. 界面元素与 i18n 静态检查");
check("设计工具条包含 data-rclick=\"btn-design-full\" 紧邻开始设计",
  html.includes('data-rclick="btn-design-run"') &&
  html.includes('data-rclick="btn-design-full"') &&
  html.indexOf('data-rclick="btn-design-run"') < html.indexOf('data-rclick="btn-design-full"'));
check("左侧设计面板包含 #btn-design-full 紧邻 #btn-design-run",
  html.includes('id="btn-design-run"') &&
  html.includes('id="btn-design-full"') &&
  html.indexOf('id="btn-design-run"') < html.indexOf('id="btn-design-full"'));
check("状态栏包含 #sb-design-status 提示条",
  html.includes('id="sb-design-status"'));
check("i18n.js 包含 rib.designFull 中英文词条",
  i18nSrc.includes('"rib.designFull": "⚡ 全过程"') &&
  i18nSrc.includes('"rib.designFull": "⚡ Full Process"'));

// 加载模块与主脚本
for (const fn of ["i18n.js", "load_cases.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "solver.js", "response_spectrum.js", "yjk_model.js", "rebar_plan.js", "yjk_ui.js"]) {
  new Function(readFileSync(path.join(ROOT, fn), "utf8"))();
}
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainJs = scripts.map((m) => m[1]).sort((a, b) => b.length - a.length)[0];
new Function(mainJs)();

const FL = globalThis.FrameLab;

function setup2DFrame() {
  FL.newDoc();
  const st = FL.state();
  st.model.nodes.length = 0; st.model.members.length = 0; st.model.areas.length = 0;
  st.model.nodes.push(
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 3, x: 0, y: 0, z: 3.6, bc: {} },
    { id: 4, x: 6, y: 0, z: 3.6, bc: {} },
    { id: 5, x: 0, y: 0, z: 7.2, bc: {} },
    { id: 6, x: 6, y: 0, z: 7.2, bc: {} }
  );
  st.model.members.push(
    { id: 1, a: 1, b: 3, type: "col" },
    { id: 2, a: 2, b: 4, type: "col" },
    { id: 3, a: 3, b: 4, type: "beam" },
    { id: 4, a: 3, b: 5, type: "col" },
    { id: 5, a: 4, b: 6, type: "col" },
    { id: 6, a: 5, b: 6, type: "beam" }
  );
  for (const m of st.model.members) {
    st.memMat[m.id] = { label: "C30", E: 3.0e7, nu: 0.2 };
    st.memSec[m.id] = m.type === "col" ? { type: "rect", b: 0.4, h: 0.4 } : { type: "rect", b: 0.25, h: 0.5 };
    st.memRebar[m.id] = { grade: "HRB400", fyk: 400, fd: 360 };
  }
  st.loadCaseStore.D.memLoads[3] = [{ type: "udl", q: -20 }];
  st.loadCaseStore.D.memLoads[6] = [{ type: "udl", q: -16 }];
  st.loadCaseStore.L.memLoads[3] = [{ type: "udl", q: -8 }];
  st.loadCaseStore.L.memLoads[6] = [{ type: "udl", q: -5 }];
  FL.rebuild({ sync: true });
  return FL.state();
}

const sbStatus = getEl("sb-design-status");
const sbNoticeBtn = getEl("sb-notice-btn");

console.log("\n## 2. 点击「开始设计」：只检查是否有自动风荷载与反应谱，缺失仍继续设计并在状态栏提示");
setup2DFrame();
getEl("btn-design-run").click();
await new Promise((r) => setTimeout(r, 10));
check("无风荷载与反应谱时点击「开始设计」仍正常完成设计",
  !!FL.designResult() && Object.keys(FL.designResult().members).length === 6);
check("状态栏提示缺少自动风荷载与反应谱计算",
  !sbStatus.classList.contains("hidden") &&
  sbStatus.classList.contains("warn") &&
  sbStatus.textContent.includes("自动风荷载") &&
  sbStatus.textContent.includes("反应谱计算") &&
  sbStatus.textContent.includes("已继续设计"),
  sbStatus.textContent);
check("状态栏提示徽章亮起并可在浮窗查看详情",
  sbNoticeBtn.classList.contains("has-warn") && sbNoticeBtn.textContent.includes("提示 1"));

// 仅补充自动风荷载（用面板默认 w0=0.45），仍未算反应谱，再次点击「开始设计」
getEl("btn-gen-wind").click();
getEl("btn-design-run").click();
await new Promise((r) => setTimeout(r, 10));
check("仅缺反应谱时点击「开始设计」继续设计，状态栏仅提示缺少反应谱计算",
  !!FL.designResult() &&
  !sbStatus.classList.contains("hidden") &&
  !sbStatus.textContent.includes("自动风荷载") &&
  sbStatus.textContent.includes("反应谱计算"),
  sbStatus.textContent);

// 再补充反应谱计算，再次点击「开始设计」-> 两样都有，状态栏告警消失
FL.runResponseSpectrum({ silent: true, keepView: true });
getEl("btn-design-run").click();
await new Promise((r) => setTimeout(r, 10));
check("两项均有后点击「开始设计」正常完成设计且状态栏告警清除",
  !!FL.designResult() && sbStatus.classList.contains("hidden") && !sbNoticeBtn.classList.contains("has-warn"));

console.log("\n## 3. 点击「全过程」：均缺失 -> 自动按总信息补齐并设计");
{
  const st = setup2DFrame();
  st.overallCfg.windW0 = 0.55;
  st.overallCfg.windRoughness = "C";
  st.overallCfg.windShapeCoef = 1.40;
  st.overallCfg.seismicIntensity = "8";
  st.overallCfg.tg = 0.45;
  st.overallCfg.spectrumMethod = "SRSS";

  await FL.runFullDesignProcess({ silent: true, sync: true });
  const prereq = FL.checkDesignPrereqs();
  const rs = FL.getResponseSpectrum();
  check("全过程自动按总信息添加风荷载 (w0=0.55, C类, μs=1.40)",
    prereq.wind.present && prereq.wind.consistent &&
    globalThis.FrameLoadCases.hasCaseLoads(st.loadCaseStore.Wx) &&
    st.D.autoWindMeta.w0 === 0.55 && st.D.autoWindMeta.roughness === "C" && st.D.autoWindMeta.muS === 1.40);
  check("全过程自动补充反应谱计算 (8度, Tg=0.45s, SRSS)",
    prereq.spectrum.present && prereq.spectrum.consistent &&
    rs && rs.ok && rs.method === "SRSS" && rs.spectrum.intensity === "8" && Math.abs(rs.spectrum.tg - 0.45) < 1e-6);
  check("全过程自动补齐后完成设计且无不一致记录",
    !!FL.designResult() &&
    sbStatus.classList.contains("ok") &&
    sbStatus.textContent.includes("补充") &&
    FL.getDesignStatus().records.length === 0,
    sbStatus.textContent);
}

console.log("\n## 4. 点击「全过程」：均已有且与总信息一致 -> 直接继续设计");
{
  await FL.runFullDesignProcess({ silent: true, sync: true });
  check("一致时直接继续完成设计，状态栏提示校验一致且无不一致记录",
    !!FL.designResult() &&
    sbStatus.classList.contains("ok") &&
    sbStatus.textContent.includes("校验一致") &&
    FL.getDesignStatus().records.length === 0,
    sbStatus.textContent);
}

console.log("\n## 5. 点击「全过程」：已有风荷载与总信息不一致 -> 按总信息重算并记录");
{
  const st = FL.state();
  // 通过荷载面板把风载改为与总信息不一致的值 (w0=0.30, A类, μs=1.2)
  getEl("wind-w0").value = "0.30";
  getEl("wind-rough").value = "A";
  getEl("wind-mus").value = "1.2";
  getEl("btn-gen-wind").click();
  const fxBefore = st.loadCaseStore.Wx.nodeLoads[3].fx;

  await FL.runFullDesignProcess({ silent: true, sync: true });
  const fxAfter = st.loadCaseStore.Wx.nodeLoads[3].fx;
  const ds = FL.getDesignStatus();
  check("风荷载与总信息不一致时已按总信息(w0=0.55, C类, μs=1.4)重算覆盖",
    Math.abs(fxAfter - fxBefore) > 1e-3 &&
    st.D.autoWindMeta.w0 === 0.55 && st.D.autoWindMeta.roughness === "C" && st.D.autoWindMeta.muS === 1.40,
    `fx: ${fxBefore} -> ${fxAfter}`);
  check("状态栏提示不一致并记录按总信息值计算的明细",
    sbStatus.classList.contains("warn") &&
    sbStatus.textContent.includes("不一致") &&
    sbStatus.textContent.includes("基本风压") &&
    ds.records.length === 1 &&
    ds.records[0].items.some((it) => it.item === "自动风荷载"),
    sbStatus.textContent);
}

console.log("\n## 6. 点击「全过程」：已有反应谱与总信息不一致 -> 按总信息重算并记录");
{
  const st = FL.state();
  // 直接修改总信息中的地震水准/Tg/组合方法（模拟总信息与已算反应谱不一致）
  st.overallCfg.seismicIntensity = "7.5";
  st.overallCfg.tg = 0.55;
  st.overallCfg.spectrumMethod = "CQC";

  await FL.runFullDesignProcess({ silent: true, sync: true });
  const rs = FL.getResponseSpectrum();
  const ds = FL.getDesignStatus();
  check("反应谱与总信息不一致时已按总信息重算 (7.5度, Tg=0.55s, CQC)",
    rs && rs.ok && rs.method === "CQC" && rs.spectrum.intensity === "7.5" && Math.abs(rs.spectrum.tg - 0.55) < 1e-6);
  check("状态栏提示反应谱不一致且记录列表新增第 2 条记录，并在浮窗展示",
    sbStatus.classList.contains("warn") &&
    sbStatus.textContent.includes("反应谱计算") &&
    ds.records.length === 2,
    sbStatus.textContent);

  sbStatus.click();
  check("点击状态栏设计提示可打开详情浮窗并展示重算记录",
    !getEl("noticePopover").classList.contains("hidden") &&
    getEl("noticePopBody").children.length >= 2 &&
    getEl("noticePopover").querySelectorAll(".notice-card").length >= 2);
  getEl("noticePopClose").click();
}

console.log("\n## 7. 3D 模式 + 工具条「⚡ 全过程」按钮联合测试");
{
  const st = setup2DFrame();
  st.D.dim = "3d";
  st.model.nodes.length = 0; st.model.members.length = 0;
  st.model.nodes.push(
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 3, x: 0, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 4, x: 6, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 5, x: 0, y: 0, z: 3.6, bc: {} },
    { id: 6, x: 6, y: 0, z: 3.6, bc: {} },
    { id: 7, x: 0, y: 5, z: 3.6, bc: {} },
    { id: 8, x: 6, y: 5, z: 3.6, bc: {} }
  );
  st.model.members.push(
    { id: 1, a: 1, b: 5, type: "col" }, { id: 2, a: 2, b: 6, type: "col" },
    { id: 3, a: 3, b: 7, type: "col" }, { id: 4, a: 4, b: 8, type: "col" },
    { id: 5, a: 5, b: 6, type: "beam" }, { id: 6, a: 7, b: 8, type: "beam" },
    { id: 7, a: 5, b: 7, type: "beam" }, { id: 8, a: 6, b: 8, type: "beam" }
  );
  for (const m of st.model.members) {
    st.memMat[m.id] = { label: "C30", E: 3.0e7, nu: 0.2 };
    st.memSec[m.id] = m.type === "col" ? { type: "rect", b: 0.4, h: 0.4 } : { type: "rect", b: 0.25, h: 0.5 };
    st.memRebar[m.id] = { grade: "HRB400", fyk: 400, fd: 360 };
  }
  st.loadCaseStore.D.memLoads[5] = [{ type: "udl", q: -18 }];
  st.loadCaseStore.D.memLoads[6] = [{ type: "udl", q: -18 }];
  FL.rebuild({ sync: true });

  // 先用面板生成风载(0.45, B类, 1.3)与反应谱，然后改总信息使两者同时不一致
  getEl("wind-w0").value = "0.45";
  getEl("wind-rough").value = "B";
  getEl("wind-mus").value = "1.3";
  getEl("btn-gen-wind").click();
  FL.runResponseSpectrum({ silent: true, keepView: true });
  const ovNow = FL.state().overallCfg;
  ovNow.windW0 = 0.60;
  ovNow.seismicIntensity = "8";

  // 通过工具条按钮触发 click
  ribDesignFull.click();
  await new Promise((r) => setTimeout(r, 20));
  const rs3 = FL.getResponseSpectrum();
  check("3D 模式下工具条「全过程」自动重算 Wx/Wy 与 3D 反应谱并完成设计",
    !!FL.designResult() &&
    globalThis.FrameLoadCases.hasCaseLoads(st.loadCaseStore.Wx) &&
    globalThis.FrameLoadCases.hasCaseLoads(st.loadCaseStore.Wy) &&
    st.D.autoWindMeta.w0 === 0.60 &&
    rs3 && rs3.ok && rs3.is3D && rs3.spectrum.intensity === "8");
  check("3D 模式下两者同时不一致时状态栏清晰提示风载与反应谱均已重算",
    !sbStatus.classList.contains("hidden") &&
    sbStatus.classList.contains("warn") &&
    sbStatus.textContent.includes("自动风荷载") &&
    sbStatus.textContent.includes("反应谱计算"),
    sbStatus.textContent);
}

console.log("\n========================================");
console.log(`结果：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
