/* FrameLab 按钮状态与互斥切换专项验证（纯 Node 运行）：
 *   1. 设计区「指标报表 / 计算书 / 工具箱」三按钮（顶部工具条 + 侧栏）互斥高亮、切换、再点关闭与叉号关闭同步
 *   2. 「工具箱」→「计算书」（杆件/楼板）切换自动关闭工具箱并清除其 active 状态
 *   3. 分析区「反应谱报告」、求解器「OpenSees 求解 / 回到内置」按钮状态同步
 *   4. 建模区「网格」、结果区「+壳剖面」、荷载区「节点/均布/集中/梯形/面荷载」按钮状态同步
 *   5. 弹窗类「总信息」「荷载组合」按钮开/关高亮同步
 *   6. YJK 模式下从建模（非选择工具）切到结果/设计时，顶部「▸ 选择」按钮不再残留熄灭态
 * 运行：node tests/verify_button_states.mjs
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
  const out = [];
  const seen = new Set();
  for (const rawSel of String(selector).split(",")) {
    const parts = rawSel.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) continue;
    let scope = root;
    let idx = 0;
    if (parts[0].startsWith("#") && root === documentRoot) {
      const id = parts[0].slice(1);
      scope = els.get(id) || null;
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
    id: id || "", _id: id || "", tagName: (tagName || "DIV").toUpperCase(), type: "",
    value: "", checked: false, textContent: "", innerHTML: "", title: "",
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
    appendChild(c) {
      if (c && typeof c === "object") { c.parentNode = this; this.children.push(c); }
      return c;
    },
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

const els = new Map();
const documentRoot = makeEl("docroot", "HTML");
const bodyEl = makeEl("body", "BODY");
documentRoot.appendChild(bodyEl);

// 构建真实 Ribbon 与弹窗/面板容器结构
const ribbonBar = makeEl("ribbonBar", "DIV", ["ribbon"]);
bodyEl.appendChild(ribbonBar);

const ribSelect = makeEl("", "BUTTON", ["rbtn", "active"], { "data-rmode": "select" });
const ribNode = makeEl("", "BUTTON", ["rbtn"], { "data-rmode": "node" });
const ribGrid = makeEl("", "BUTTON", ["rbtn"], { "data-rsub": "model:grid" });
const ribLoadNode = makeEl("", "BUTTON", ["rbtn"], { "data-rload": "node" });
const ribLoadUdl = makeEl("", "BUTTON", ["rbtn"], { "data-rload": "udl" });
const ribLoadPoint = makeEl("", "BUTTON", ["rbtn"], { "data-rload": "point" });
const ribLoadArea = makeEl("", "BUTTON", ["rbtn"], { "data-rload": "area" });
const ribRsReport = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-rs-report" });
const ribXaraRun = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-xara-run" });
const ribXaraBack = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-xara-back" });
const ribCutAdd = makeEl("rib-cut-add", "BUTTON", ["rbtn"]);
const ribOvCfg = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-overall-cfg" });
const ribCombos = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-combos" });
const ribOvReport = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-overall-report" });
const ribCalcBook = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-calcbook" });
const ribToolbox = makeEl("", "BUTTON", ["rbtn"], { "data-rclick": "btn-design-toolbox" });

const yjkRibStrip = makeEl("yjkRibStrip", "DIV", ["hidden"]);
const yjkBeamBtn = makeEl("", "BUTTON", ["rbtn"], { "data-ytool": "beam" });
yjkRibStrip.appendChild(yjkBeamBtn);

for (const b of [
  ribSelect, ribNode, ribGrid, ribLoadNode, ribLoadUdl, ribLoadPoint, ribLoadArea,
  ribRsReport, ribXaraRun, ribXaraBack, ribCutAdd,
  ribOvCfg, ribCombos, ribOvReport, ribCalcBook, ribToolbox, yjkRibStrip
]) {
  ribbonBar.appendChild(b);
}

const calcPane = makeEl("calcPane", "DIV", ["hidden"]);
const toolboxView = makeEl("toolboxView", "DIV", ["hidden"]);
const overallModal = makeEl("overallModal", "DIV", ["hidden"]);
const comboModal = makeEl("comboModal", "DIV", ["hidden"]);
bodyEl.appendChild(calcPane);
bodyEl.appendChild(toolboxView);
bodyEl.appendChild(overallModal);
bodyEl.appendChild(comboModal);

const getEl = (id) => {
  if (!els.has(id)) {
    const el = makeEl(id, "DIV");
    bodyEl.appendChild(el);
  }
  return els.get(id);
};

// 初始化默认表单值
getEl("ml-type").value = "udl";
getEl("ds-steel").value = "GB50017-2017";
getEl("ds-conc").value = "GB50010-2010";
getEl("ds-loadcode").value = "GB55001";
getEl("ds-env").value = "1";
getEl("ds-seismic").value = "none";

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

console.log("FrameLab 按钮状态与互斥切换专项验证");

// 静态检查 HTML 按钮类名（避免永久 primary/pri/solid 掩盖切换状态）
console.log("\n## 1. HTML 静态按钮类检查");
check("设计工具条「指标报表」不再硬编码 primary 类",
  html.includes('<button type="button" class="rbtn" data-rclick="btn-overall-report"') &&
  !html.includes('class="rbtn primary" data-rclick="btn-overall-report"'));
check("侧栏「总体指标报表 / 详细计算书 / 工具箱 / 反应谱报告」默认均为中性 ibtn 类",
  html.includes('class="ibtn" id="btn-overall-report"') &&
  html.includes('class="ibtn" id="btn-calcbook"') &&
  html.includes('class="ibtn" id="btn-design-toolbox"') &&
  html.includes('class="ibtn" id="btn-rs-report"'));
check("CSS .rbtn.active 使用实心高亮 (--accent-solid)，与 .rib-seg / .ibtn.active 一致",
  /\.rbtn\.active\s*\{[^}]*var\(--accent-solid\)/.test(html));

// 加载模块与主脚本
for (const fn of ["load_cases.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "solver.js", "response_spectrum.js", "yjk_model.js", "rebar_plan.js", "yjk_ui.js"]) {
  new Function(readFileSync(path.join(ROOT, fn), "utf8"))();
}
// 轻量桩替换 FrameToolbox.mount（无头环境不解析 innerHTML 子 DOM）
let toolboxOnClose = null;
globalThis.FrameToolbox = {
  mount(container, opts) {
    toolboxOnClose = opts && opts.onClose;
    return { setCodeConc() {}, refreshTheme() {} };
  }
};
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainJs = scripts.map((m) => m[1]).sort((a, b) => b.length - a.length)[0];
new Function(mainJs)();

const FL = globalThis.FrameLab;
const st = FL.state();

// 准备简单可设计框架模型并选中 M1
st.model.nodes.length = 0; st.model.members.length = 0; st.model.areas.length = 0;
st.model.nodes.push(
  { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
  { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
  { id: 3, x: 0, y: 0, z: 3.6, bc: {} },
  { id: 4, x: 6, y: 0, z: 3.6, bc: {} }
);
st.model.members.push(
  { id: 1, a: 1, b: 3, type: "col" },
  { id: 2, a: 2, b: 4, type: "col" },
  { id: 3, a: 3, b: 4, type: "beam" }
);
st.memLoads[3] = [{ type: "udl", q: -20 }];
FL.rebuild();

function activeDesignSet() {
  const s = [];
  if (ribOvReport.classList.contains("active")) s.push("rib:report");
  if (ribCalcBook.classList.contains("active")) s.push("rib:book");
  if (ribToolbox.classList.contains("active")) s.push("rib:toolbox");
  if (getEl("btn-overall-report").classList.contains("active")) s.push("side:report");
  if (getEl("btn-calcbook").classList.contains("active")) s.push("side:book");
  if (getEl("btn-design-toolbox").classList.contains("active")) s.push("side:toolbox");
  return s.join(",");
}

console.log("\n## 2. 设计区「指标报表 / 计算书 / 工具箱」三按钮互斥与状态同步");
FL.setMenu("design");
check("初始状态三按钮均未激活", activeDesignSet() === "", "active=" + activeDesignSet());

// 1) 点「指标报表」
ribOvReport.click();
check("点击「指标报表」后仅指标报表高亮（工具条+侧栏同步）",
  activeDesignSet() === "rib:report,side:report" && !calcPane.classList.contains("hidden"),
  "active=" + activeDesignSet());

// 2) 选中 M3 后切到「计算书」
FL.selectMember(3);
ribCalcBook.click();
check("从「指标报表」切到「计算书」：指标报表熄灭，仅计算书高亮",
  activeDesignSet() === "rib:book,side:book" && !calcPane.classList.contains("hidden"),
  "active=" + activeDesignSet());

// 3) 从「计算书」切到「工具箱」
ribToolbox.click();
check("从「计算书」切到「工具箱」：计算书熄灭，仅工具箱高亮且 calcPane 隐藏",
  activeDesignSet() === "rib:toolbox,side:toolbox" && calcPane.classList.contains("hidden") && !toolboxView.classList.contains("hidden"),
  "active=" + activeDesignSet());

// 4) 从「工具箱」直接切回「计算书」（之前存在未关工具箱的 bug！）
ribCalcBook.click();
check("从「工具箱」切到「计算书」：自动关闭工具箱、恢复画布、仅计算书高亮",
  activeDesignSet() === "rib:book,side:book" &&
  toolboxView.classList.contains("hidden") &&
  !getEl("cvwrap").classList.contains("hidden") &&
  !calcPane.classList.contains("hidden"),
  "active=" + activeDesignSet());

// 5) 再次点击「计算书」→ 折叠关闭
ribCalcBook.click();
check("再次点击「计算书」关闭计算书面板且三按钮全部熄灭",
  activeDesignSet() === "" && calcPane.classList.contains("hidden"),
  "active=" + activeDesignSet());

// 6) 点「指标报表」后再点「工具箱」再点「指标报表」再点「指标报表」关闭
ribOvReport.click();
ribToolbox.click();
check("「指标报表」→「工具箱」仅工具箱高亮", activeDesignSet() === "rib:toolbox,side:toolbox", "active=" + activeDesignSet());
ribOvReport.click();
check("「工具箱」→「指标报表」仅指标报表高亮且工具箱关闭",
  activeDesignSet() === "rib:report,side:report" && toolboxView.classList.contains("hidden"),
  "active=" + activeDesignSet());
ribOvReport.click();
check("再次点击「指标报表」关闭报表且三按钮全部熄灭",
  activeDesignSet() === "" && calcPane.classList.contains("hidden"),
  "active=" + activeDesignSet());

// 7) 点关闭按钮 #calcClose 同步熄灭
ribOvReport.click();
getEl("calcClose").click();
check("点击 #calcClose 关闭面板后指标报表按钮熄灭",
  activeDesignSet() === "" && calcPane.classList.contains("hidden"),
  "active=" + activeDesignSet());

// 8) 侧栏「工具箱」点开后再点侧栏「工具箱」关闭，以及工具箱内部 onClose 关闭
getEl("btn-design-toolbox").click();
check("点击侧栏「工具箱」同步点亮工具条和侧栏按钮", activeDesignSet() === "rib:toolbox,side:toolbox", "active=" + activeDesignSet());
if (typeof toolboxOnClose === "function") toolboxOnClose();
check("通过工具箱内部「关闭」按钮关闭后，工具条和侧栏按钮同步熄灭",
  activeDesignSet() === "" && toolboxView.classList.contains("hidden"),
  "active=" + activeDesignSet());

console.log("\n## 3. 反应谱报告与求解器切换按钮状态");
FL.setMenu("analyze");
check("默认求解器状态：「回到内置」高亮、「OpenSees 求解」熄灭",
  ribXaraBack.classList.contains("active") && getEl("btn-xara-back").classList.contains("active") &&
  !ribXaraRun.classList.contains("active") && !getEl("btn-xara-run").classList.contains("active"));

FL.setExternalAna({ ok: true, is3D: false, nodes: {}, members: {}, areaElems: [] }, { backend: "xara" });
check("切换外部 OpenSees 结果后：「OpenSees 求解」高亮、「回到内置」熄灭",
  ribXaraRun.classList.contains("active") && getEl("btn-xara-run").classList.contains("active") &&
  !ribXaraBack.classList.contains("active") && !getEl("btn-xara-back").classList.contains("active"));

FL.clearExternalAna();
check("回到内置求解后：「回到内置」恢复高亮、「OpenSees 求解」熄灭",
  ribXaraBack.classList.contains("active") && getEl("btn-xara-back").classList.contains("active") &&
  !ribXaraRun.classList.contains("active") && !getEl("btn-xara-run").classList.contains("active"));

ribRsReport.click();
check("点击「反应谱报告」后工具条与侧栏按钮均高亮（且设计三按钮不高亮）",
  ribRsReport.classList.contains("active") && getEl("btn-rs-report").classList.contains("active") && activeDesignSet() === "",
  "rsActive=" + ribRsReport.classList.contains("active") + ", design=" + activeDesignSet());
ribRsReport.click();
check("再次点击「反应谱报告」关闭报告并熄灭按钮",
  !ribRsReport.classList.contains("active") && !getEl("btn-rs-report").classList.contains("active") && calcPane.classList.contains("hidden"));

console.log("\n## 4. 建模「网格」、结果「+壳剖面」、荷载快捷按钮与弹窗按钮状态");
FL.setMenu("model");
check("建模默认单位页下「网格」按钮不高亮", !ribGrid.classList.contains("active"));
ribGrid.click();
check("点击「⊞ 网格」后该按钮高亮", ribGrid.classList.contains("active"));
// 切回 unit 子页
FL.setMenu("result");
check("离开建模菜单后「⊞ 网格」熄灭", !ribGrid.classList.contains("active"));

// 结果区 +壳剖面
ribCutAdd.click();
check("点击「+壳剖面」进入剖面模式：#rib-cut-add 与 #cut-add 高亮，「▸ 选择」熄灭",
  ribCutAdd.classList.contains("active") && getEl("cut-add").classList.contains("active") && !ribSelect.classList.contains("active"));
ribCutAdd.click();
check("再次点击「+壳剖面」退出剖面模式：#rib-cut-add 与 #cut-add 熄灭，「▸ 选择」恢复高亮",
  !ribCutAdd.classList.contains("active") && !getEl("cut-add").classList.contains("active") && ribSelect.classList.contains("active"));

// 荷载区快捷按钮
FL.setMenu("load");
ribLoadPoint.click();
check("点击「↓ 杆集中」后仅该荷载快捷按钮高亮",
  ribLoadPoint.classList.contains("active") && !ribLoadNode.classList.contains("active") && !ribLoadUdl.classList.contains("active"));
ribLoadArea.click();
check("切到「▤ 面荷载」后原按钮熄灭、仅面荷载高亮",
  ribLoadArea.classList.contains("active") && !ribLoadPoint.classList.contains("active"));

// 总信息 / 荷载组合弹窗按钮
FL.setMenu("design");
ribOvCfg.click();
check("打开总信息弹窗时工具条与侧栏「总信息」按钮高亮",
  ribOvCfg.classList.contains("active") && getEl("btn-overall-cfg").classList.contains("active") && getEl("btn-rs-cfg").classList.contains("active"));
getEl("overallModalClose").click();
check("关闭总信息弹窗后「总信息」按钮熄灭",
  !ribOvCfg.classList.contains("active") && !getEl("btn-overall-cfg").classList.contains("active") && !getEl("btn-rs-cfg").classList.contains("active"));

ribCombos.click();
check("打开荷载组合弹窗时「荷载组合」按钮高亮",
  ribCombos.classList.contains("active") && getEl("btn-combos").classList.contains("active") && getEl("btn-combos-load").classList.contains("active"));
getEl("comboModalClose").click();
check("关闭荷载组合弹窗后「荷载组合」按钮熄灭",
  !ribCombos.classList.contains("active") && !getEl("btn-combos").classList.contains("active") && !getEl("btn-combos-load").classList.contains("active"));

console.log("\n## 5. YJK 模式下切换菜单时「▸ 选择」按钮同步");
const proj = globalThis.FrameYJK.createDefaultProject();
FL.yjk.enterWithProject(proj, "test");
FL.setMenu("model");
globalThis.FrameYJKUI.setTool("beam");
check("YJK 建模切到「梁」工具时「▸ 选择」熄灭", !ribSelect.classList.contains("active"));
FL.setMenu("design");
check("从 YJK 建模（梁工具）切到「设计」菜单时「▸ 选择」恢复高亮", ribSelect.classList.contains("active"));
FL.setMenu("model");
check("切回 YJK 建模菜单时「▸ 选择」再次按 ui.tool='beam' 熄灭", !ribSelect.classList.contains("active"));
globalThis.FrameYJKUI.setTool("select");
check("切回 YJK「选择」工具时「▸ 选择」高亮", ribSelect.classList.contains("active"));

console.log("\n========================================");
console.log(`结果：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
