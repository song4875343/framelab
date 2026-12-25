/* FrameLab 模型检查、荷载校核、自动体检与全过程前置自检专项验证（纯 Node 运行）
 * 运行：node tests/verify_model_check.mjs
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
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); },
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

const getEl = (id) => {
  if (!els.has(id)) {
    const el = makeEl(id, "DIV");
    bodyEl.appendChild(el);
  }
  return els.get(id);
};

// 初始化核心容器
["noticePopover", "sb-design-status", "calcPane", "toolboxView", "overallModal", "comboModal", "checkGateBanner", "checkLegendOverlay"].forEach((id) => {
  getEl(id).classList.add("hidden");
});
getEl("noticePopover").appendChild(getEl("noticePopBody"));
getEl("chk-gate-enable").checked = true;
getEl("ml-type").value = "udl";
getEl("ds-steel").value = "GB50017-2017";
getEl("ds-conc").value = "GB50010-2010";
getEl("ds-loadcode").value = "GB55001";
getEl("ds-env").value = "1";
getEl("ds-seismic").value = "none";
getEl("wind-w0").value = "0.40";
getEl("wind-rough").value = "B";
getEl("wind-mus").value = "1.3";

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.devicePixelRatio = 1;
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.Event = class Event { constructor(t) { this.type = t; } };
globalThis.alert = () => {};
globalThis.Blob = class Blob { constructor(p) { this.parts = p; } };
globalThis.URL = { createObjectURL: () => "blob:mock", revokeObjectURL: () => {} };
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

console.log("## 1. 界面结构、脚本引入与 i18n 静态校验");
check("主菜单包含 data-menu=\"check\" 位于荷载与分析之间且无多余角标",
  html.indexOf('data-menu="load"') < html.indexOf('data-menu="check"') &&
  html.indexOf('data-menu="check"') < html.indexOf('data-menu="analyze"') &&
  !html.includes('id="menu-check-badge"'));
check("Ribbon 包含 data-rib=\"check\" 工具条、6 种核查视图与 #chk-lc-rib",
  html.includes('data-rib="check"') &&
  html.includes('id="rib-chk-run"') &&
  html.includes('id="rib-chk-fixall"') &&
  html.includes('id="rib-chk-report"') &&
  html.includes('id="rib-chk-viz"') &&
  html.includes('id="chk-lc-rib"'));
check("左侧包含 #checkSubTabs 三子页与 #pane-check / #checkGateBanner / #checkLegendOverlay",
  html.includes('id="checkSubTabs"') &&
  html.includes('data-csub="auto"') &&
  html.includes('data-csub="model"') &&
  html.includes('data-csub="load"') &&
  html.includes('id="pane-check"') &&
  html.includes('id="checkGateBanner"') &&
  html.includes('id="checkLegendOverlay"'));
check("index.html 正确加载 model_check.js", html.includes('<script src="model_check.js"></script>'));
check("i18n.js 包含检查模块中英文词条",
  i18nSrc.includes('"menu.check": "检查"') &&
  i18nSrc.includes('"menu.check": "Check"') &&
  i18nSrc.includes('"sub.chkAuto": "自动体检"') &&
  i18nSrc.includes('"sub.chkLoad": "Load Audit"'));

// 加载模块与主脚本
for (const fn of ["i18n.js", "load_cases.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "solver.js", "response_spectrum.js", "yjk_model.js", "model_check.js", "rebar_plan.js", "yjk_ui.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"]) {
  new Function(readFileSync(path.join(ROOT, fn), "utf8"))();
}
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainJs = scripts.map((m) => m[1]).sort((a, b) => b.length - a.length)[0];
new Function(mainJs)();

const FL = globalThis.FrameLab;
const MC = globalThis.FrameModelCheck;

function makeCleanFrameCtx() {
  const model = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
      { id: 3, x: 0, y: 0, z: 3.6, bc: {} },
      { id: 4, x: 6, y: 0, z: 3.6, bc: {} }
    ],
    members: [
      { id: 1, a: 1, b: 3, type: "col" },
      { id: 2, a: 2, b: 4, type: "col" },
      { id: 3, a: 3, b: 4, type: "beam" }
    ],
    areas: [],
    nextNode: 5, nextMember: 4, nextArea: 1
  };
  const memMat = { 1: { label: "C30", E: 3e7, nu: 0.2 }, 2: { label: "C30", E: 3e7, nu: 0.2 }, 3: { label: "C30", E: 3e7, nu: 0.2 } };
  const memSec = { 1: { type: "rect", b: 0.4, h: 0.4 }, 2: { type: "rect", b: 0.4, h: 0.4 }, 3: { type: "rect", b: 0.3, h: 0.6 } };
  const store = globalThis.FrameLoadCases.createEmptyStore();
  store.D.memLoads[3] = [{ type: "udl", q: -20 }];
  store.L.memLoads[3] = [{ type: "udl", q: -8 }];
  const combos = [{ id: "ULS-1", category: "ULS", factors: { D: 1.3, L: 1.5 } }];
  return { model, memMat, memSec, memReleases: {}, memEcc: {}, memDesignKind: {}, areaMat: {}, areaSec: {}, loadCaseStore: store, loadCombos: combos, D: { dim: "2d", nodeTolMm: 2, autoSelfWeight: false } };
}

console.log("\n## 2. FrameModelCheck 核心规则正反验证（5 大类）");
{
  const clean = makeCleanFrameCtx();
  const r0 = MC.checkAll(clean);
  check("干净框架 0 错误 0 警告且健康分 100", r0.ok && r0.counts.error === 0 && r0.counts.warning === 0 && r0.score === 100,
    `err=${r0.counts.error}, warn=${r0.counts.warning}, score=${r0.score}`);
}
{
  // GEO-01 重合节点 + GEO-02 零长杆 + GEO-03 重复杆 + GEO-04 孤立点 + GEO-05 T形未打断
  const c = makeCleanFrameCtx();
  c.model.nodes.push(
    { id: 5, x: 6.0005, y: 0, z: 3.6, bc: {} }, // 与节点4重合
    { id: 6, x: 3.0, y: 0, z: 3.6, bc: {} },    // 落在梁3(3->4)跨中！
    { id: 7, x: 3.0, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 8, x: 10, y: 0, z: 0, bc: {} }        // 孤立节点
  );
  c.model.members.push(
    { id: 4, a: 1, b: 1, type: "beam" },        // 零长杆
    { id: 5, a: 3, b: 4, type: "beam" },        // 重复杆
    { id: 6, a: 7, b: 6, type: "col" }          // 柱顶落在梁3跨中形成T形未打断
  );
  c.memMat[5] = { label: "C30", E: 3e7, nu: 0.2 };
  c.memSec[5] = { type: "rect", b: 0.3, h: 0.6 };
  c.memMat[6] = { label: "C30", E: 3e7, nu: 0.2 };
  c.memSec[6] = { type: "rect", b: 0.4, h: 0.4 };
  const r = MC.checkAll(c);
  const codes = new Set(r.issues.map((x) => x.code));
  check("检出 GEO-01(重合节点) / GEO-02(零长杆) / GEO-03(重复杆) / GEO-04(孤立点) / GEO-05(T形未打断)",
    codes.has("GEO-01") && codes.has("GEO-02") && codes.has("GEO-03") && codes.has("GEO-04") && codes.has("GEO-05"),
    [...codes].join(","));

  // 测试纯函数自动修复（节点5与节点8均无连杆，故孤立点共清理2个）
  const fZero = MC.fixZeroLengthMembers(c.model, c);
  const fDup = MC.fixDuplicateMembers(c.model, c);
  const fSplit = MC.fixSplitTIntersections(c.model, c, 0.01);
  const fOrph = MC.fixOrphanNodes(c.model, c);
  check("安全修复纯函数成功清理零长杆/重复杆/孤立点并自动打断T形交点",
    fZero === 1 && fDup === 1 && fSplit === 1 && fOrph === 2 && c.model.members.length === 5,
    `zero=${fZero}, dup=${fDup}, split=${fSplit}, orphan=${fOrph}, members=${c.model.members.length}`);
}
{
  // BC-01 无支座 + BC-03 全铰机构 + BC-04 孤立无支座子块
  const c = makeCleanFrameCtx();
  c.model.nodes[0].bc = {}; c.model.nodes[1].bc = {};
  c.memReleases[1] = { startM: false, endM: true };
  c.memReleases[3] = { startM: true, endM: false }; // 节点3全铰
  c.model.nodes.push({ id: 9, x: 12, y: 0, z: 0, bc: {} }, { id: 10, x: 12, y: 0, z: 3, bc: {} });
  c.model.members.push({ id: 9, a: 9, b: 10, type: "col" });
  const r = MC.checkAll(c);
  const codes = new Set(r.issues.map((x) => x.code));
  check("检出 BC-01(缺支座) / BC-03(节点全铰机构) / BC-04(孤立无支座子块)",
    codes.has("BC-01") && codes.has("BC-03") && codes.has("BC-04"),
    [...codes].join(","));
}
{
  // PROP-01 非法截面 + PROP-03 偏心过大 + PROP-04 上下层柱截面倒置 + LOAD-04 荷载反向 + LOAD-07 组合漏覆盖
  const c = makeCleanFrameCtx();
  c.model.nodes.push({ id: 5, x: 0, y: 0, z: 7.2, bc: {} }, { id: 6, x: 6, y: 0, z: 7.2, bc: {} });
  c.model.members.push(
    { id: 4, a: 3, b: 5, type: "col" },
    { id: 5, a: 4, b: 6, type: "col" },
    { id: 6, a: 5, b: 6, type: "beam" }
  );
  c.memMat[4] = { label: "C40", E: 3.25e7, nu: 0.2 };
  c.memSec[4] = { type: "rect", b: 0.6, h: 0.6 }; // 比下层 400x400 更大 -> PROP-04
  c.memMat[5] = { label: "C30", E: -100, nu: 0.2 }; // 非法 E -> PROP-01
  c.memSec[5] = { type: "rect", b: 0.4, h: 0.4 };
  c.memMat[6] = { label: "C30", E: 3e7, nu: 0.2 };
  c.memSec[6] = { type: "rect", b: 0.3, h: 0.6 };
  c.memEcc[3] = { dxA: 0.8, dyA: 0, dzA: 0, dxB: 0, dyB: 0, dzB: 0 }; // 偏心过大 -> PROP-03
  c.loadCaseStore.D.memLoads[6] = [{ type: "udl", q: +15 }]; // 向上 -> LOAD-04
  c.loadCaseStore.Wx.nodeLoads[5] = { fx: 10, fy: 0, fz: 0 }; // 组合未覆盖 Wx -> LOAD-07
  const r = MC.checkAll(c);
  const codes = new Set(r.issues.map((x) => x.code));
  check("检出 PROP-01 / PROP-03 / PROP-04(柱倒置) / LOAD-04(反向) / LOAD-07(组合漏覆盖)",
    codes.has("PROP-01") && codes.has("PROP-03") && codes.has("PROP-04") && codes.has("LOAD-04") && codes.has("LOAD-07"),
    [...codes].join(","));
}

console.log("\n## 3. YJK 模式漏输板载、45°导荷守恒、手工核查统计与 HTML 数检报告");
{
  const proj = globalThis.FrameYJK.createDefaultProject({ xSpacings: [6], ySpacings: [5], stories: 2 });
  // 将标准层1的楼板荷载清零以触发 LOAD-03
  const sf = proj.stdFloors[0];
  if (sf.slabs && sf.slabs.length) {
    sf.slabs[0].loads = { D: 0, L: 0 };
  }
  const comp = globalThis.FrameYJK.compile(proj, {});
  const rY = MC.checkAll({
    model: comp.model, memMat: comp.memMat, memSec: comp.memSec,
    memReleases: comp.memReleases, memEcc: comp.memEcc, memDesignKind: {},
    areaMat: comp.areaMat, areaSec: comp.areaSec,
    loadCaseStore: comp.loadCaseStore, loadCombos: [{ id: "ULS-1", factors: { D: 1.3, L: 1.5 } }],
    overallCfg: {}, D: { dim: "3d", modelMode: "yjk", nodeTolMm: 2, autoSelfWeight: true },
    yjkProject: proj, yjkCompileMap: comp.compileMap
  });
  check("YJK 模式下检出 LOAD-03 漏输板面荷载与楼层面积统计",
    rY.issues.some((x) => x.code === "LOAD-03") &&
    rY.loadStats.slabTransferCheck.missingSlabs.length >= 1 &&
    rY.loadStats.stories.length === 2,
    `missingSlabs=${rY.loadStats.slabTransferCheck.missingSlabs.length}, stories=${rY.loadStats.stories.length}`);

  check("手动模型核查汇总包含截面/材料/角色与支座分组",
    rY.modelStats.sections.length >= 2 &&
    rY.modelStats.materials.length >= 1 &&
    rY.modelStats.connections.supportGroups.length === 1);

  const probe = MC.inspectEntity("member", comp.model.members[0].id, {
    model: comp.model, memMat: comp.memMat, memSec: comp.memSec, loadCaseStore: comp.loadCaseStore, D: { dim: "3d" }
  }, rY);
  check("构件核查探针返回完整几何、截面、材料与连接信息",
    probe && probe.length > 0 && probe.section && probe.material);

  const repHtml = MC.buildCheckReportHTML(rY, { title: "测试数检报告" });
  check("数检报告 HTML 生成完整包含评分、问题表、截面表、楼层表与平衡核验",
    repHtml.includes("测试数检报告") && repHtml.includes("LOAD-03") && repHtml.includes("楼层荷载与单位面积质量核查"));
}

console.log("\n## 4. 界面联动、静力平衡校核、宽松守门与「⚡ 全过程」前置自动体检");
{
  FL.newDoc();
  if (FL.yjk && FL.yjk.isActive && FL.yjk.isActive()) { FL.yjk.bakeToFree({ newTab: false }); }
  const st = FL.state();
  st.D.modelMode = "free"; st.D.dim = "2d";
  st.model.nodes.length = 0; st.model.members.length = 0; st.model.areas.length = 0;
  if (st.memDesignKind) { Object.keys(st.memDesignKind).forEach((k) => delete st.memDesignKind[k]); }
  st.model.nodes.push(
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 3, x: 0, y: 0, z: 3.6, bc: {} },
    { id: 4, x: 6, y: 0, z: 3.6, bc: {} }
  );
  st.model.members.push(
    { id: 1, a: 1, b: 3, type: "col" },
    { id: 2, a: 2, b: 4, type: "col" },
    { id: 3, a: 3, b: 4, type: "beam" }
  );
  for (const m of st.model.members) {
    st.memMat[m.id] = { label: "C30", E: 3e7, nu: 0.2 };
    st.memSec[m.id] = m.type === "col" ? { type: "rect", b: 0.4, h: 0.4 } : { type: "rect", b: 0.3, h: 0.6 };
    st.memRebar[m.id] = { grade: "HRB400", fyk: 400, fd: 360 };
  }
  st.loadCaseStore.D.memLoads[3] = [{ type: "udl", q: -20 }];
  st.loadCaseStore.L.memLoads[3] = [{ type: "udl", q: -8 }];
  FL.rebuild({ sync: true });

  // 切入检查菜单并切换 3 子页与着色模式
  FL.setMenu("check");
  const rpt0 = FL.getCheckReport();
  check("切入「检查」菜单渲染成功且静力平衡误差 < 0.1%",
    rpt0 && rpt0.ok && rpt0.loadStats.balance.available && rpt0.loadStats.balance.errPct < 0.1,
    `errPct=${rpt0 && rpt0.loadStats.balance.errPct}%`);
  FL.setCheckSub("model");
  FL.setCheckViz("sec");
  FL.setCheckViz("conn");
  FL.setCheckSub("load");
  check("切换自动体检/模型核查/荷载校核子页及图面着色渲染零报错",
    getEl("chk-model-table-wrap").children.length > 0 &&
    getEl("chk-story-table-wrap").children.length > 0 &&
    getEl("chk-balance-card").innerHTML.includes("静力平衡误差"));

  // 注入可自动修复的致命错误（重复杆 + 零长杆），验证宽松守门与全过程自动修复后设计
  st.model.members.push({ id: 90, a: 3, b: 4, type: "beam" }, { id: 91, a: 3, b: 3, type: "beam" });
  FL.runModelCheck({ silent: true });
  FL.setMenu("design");
  check("存在阻断错误进入设计页时，宽松守门条 #checkGateBanner 自动弹出且底部状态栏提示更新",
    !getEl("checkGateBanner").classList.contains("hidden") &&
    getEl("sb-notice-btn").classList.contains("has-warn"));

  const dRes = await FL.runFullDesignProcess({ silent: true, sync: true });
  const ds1 = FL.getDesignStatus();
  check("「⚡ 全过程」前置自动体检自动修复零长杆与重复杆并顺利完成设计",
    !!dRes &&
    ds1.fullProcessCheck &&
    ds1.fullProcessCheck.autoFixed.length >= 2 &&
    ds1.fullProcessCheck.postCheck &&
    ds1.fullProcessCheck.postCheck.ok &&
    getEl("sb-design-status").textContent.includes("自动检查并修复"),
    `fixed=${JSON.stringify(ds1.fullProcessCheck && ds1.fullProcessCheck.autoFixed)}`);

  // 注入不可自动修复的致命错误（删除全部支座 -> BC-01），验证全过程安全中止并提示
  st.model.nodes[0].bc = {}; st.model.nodes[1].bc = {};
  const dBlocked = await FL.runFullDesignProcess({ silent: true, sync: true });
  check("存在不可自动修复的阻断错误(无支座 BC-01)时，「⚡ 全过程」安全中止设计并写入阻断提示",
    dBlocked === null &&
    getEl("sb-design-status").classList.contains("warn") &&
    getEl("sb-design-status").textContent.includes("自动检查未通过"),
    getEl("sb-design-status").textContent);
}

console.log("\n## 5. 超常规预警（ABN-01~ABN-21）、三阶段分类、规则勾选/取消与自然语言(LLM)规则扩展接口");
{
  check("RULE_CATALOG 包含 ≥ 50 项内置规则、21 项超常规预警 (ABN-01~ABN-21)，且已移除 CODE-01/ABN-22 并完成三阶段分类",
    MC.RULE_CATALOG.length >= 50 &&
    MC.RULE_CATALOG.filter((r) => r.category === "abnormal").length === 21 &&
    !MC.RULE_CATALOG.some((r) => r.id === "CODE-01" || r.id === "ABN-22") &&
    MC.RULE_CATALOG.every((r) => r.stage === "data" || r.stage === "param" || r.stage === "model"),
    `total=${MC.RULE_CATALOG.length}, abnormal=${MC.RULE_CATALOG.filter((r) => r.category === "abnormal").length}`);

  check("界面包含检查项配置弹窗 #checkRulesModal、规则清单与 LLM 接口控件",
    html.includes('id="checkRulesModal"') &&
    html.includes('id="chkRuleList"') &&
    html.includes('id="chkLlmPrompt"') &&
    html.includes('id="btn-cr-llm-gen"') &&
    html.includes('id="btn-chk-rules"'));

  // 构造触发多项超常规预警的杆系模型：大跨高比梁(ABN-01)+大跨(ABN-04)+宽扁梁(ABN-03)+大悬挑(ABN-05)+小柱(ABN-06)+低标号C20(ABN-19)+超大线载(ABN-14)+超大节点力(ABN-15)+高大层高(ABN-16)+相邻层高突变(ABN-17)+梁柱悬殊(ABN-20)
  const abnCtx = makeCleanFrameCtx();
  abnCtx.model.nodes = [
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 2, x: 14, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 3, x: 0, y: 0, z: 7.0, bc: {} },
    { id: 4, x: 14, y: 0, z: 7.0, bc: {} },
    { id: 5, x: 17.5, y: 0, z: 7.0, bc: {} }, // 3.5m 大悬挑
    { id: 6, x: 0, y: 0, z: 9.0, bc: {} },    // 2.0m 矮层 + 与下层 7m 突变
    { id: 7, x: 14, y: 0, z: 9.0, bc: {} }
  ];
  abnCtx.model.members = [
    { id: 1, a: 1, b: 3, type: "col" },  // 7m / 0.25m = 28 -> 细长小柱 ABN-06
    { id: 2, a: 2, b: 4, type: "col" },  // 柱宽 250mm
    { id: 3, a: 3, b: 4, type: "beam" }, // 14m 跨，450x350 宽扁大跨梁 -> ABN-01(L/h=40), ABN-03(h/b=0.78), ABN-04(L=14m), ABN-20(bBeam=450 > bCol=250+50)
    { id: 4, a: 4, b: 5, type: "beam" }, // 3.5m 大悬挑 -> ABN-05
    { id: 5, a: 3, b: 6, type: "col" },  // 2.0m 高 / 0.6m 宽 = 3.33 -> 短柱 ABN-07
    { id: 6, a: 4, b: 7, type: "col" },  // 900x250 扁平柱 -> ABN-08
    { id: 7, a: 6, b: 7, type: "beam" }
  ];
  abnCtx.memMat = {
    1: { label: "C20", E: 2.55e7, nu: 0.2 }, // C20 -> ABN-19
    2: { label: "C30", E: 3e7, nu: 0.2 },
    3: { label: "C30", E: 3e7, nu: 0.2 },
    4: { label: "C30", E: 3e7, nu: 0.2 },
    5: { label: "C30", E: 3e7, nu: 0.2 },
    6: { label: "C30", E: 3e7, nu: 0.2 },
    7: { label: "C30", E: 3e7, nu: 0.2 }
  };
  abnCtx.memSec = {
    1: { type: "rect", b: 0.25, h: 0.25 },
    2: { type: "rect", b: 0.25, h: 0.25 },
    3: { type: "rect", b: 0.45, h: 0.35 },
    4: { type: "rect", b: 0.25, h: 0.50 },
    5: { type: "rect", b: 0.60, h: 0.60 },
    6: { type: "rect", b: 0.25, h: 0.90 },
    7: { type: "rect", b: 0.30, h: 0.60 }
  };
  abnCtx.loadCaseStore.D.memLoads[3] = [{ type: "udl", q: -120 }]; // >80 -> ABN-14
  abnCtx.loadCaseStore.D.nodeLoads[3] = { fx: 0, fy: 0, fz: -3000, mx: 0, my: 0, mz: 0 }; // >2000 -> ABN-15
  const rAbn = MC.checkAll(abnCtx);
  const abnCodes = new Set(rAbn.issues.map((x) => x.code));
  const expectedAbn = ["ABN-01", "ABN-03", "ABN-04", "ABN-05", "ABN-06", "ABN-07", "ABN-08", "ABN-14", "ABN-15", "ABN-16", "ABN-17", "ABN-19", "ABN-20"];
  const hitAll = expectedAbn.every((c) => abnCodes.has(c));
  check("精准命中 13 项杆系与荷载超常规预警（跨高比/大跨/悬挑/短柱/扁柱/超载/层高突变/低标号/梁柱悬殊）",
    hitAll && rAbn.byCategory.abnormal >= 13,
    `hits=${[...abnCodes].filter((c) => c.startsWith("ABN-")).join(",")}`);

  // 测试 YJK 楼板超常规预警：薄板(ABN-10)、大跨厚比(ABN-11)、单项漏活载(ABN-12)、异常大恒载(ABN-13)
  const projAbn = globalThis.FrameYJK.createDefaultProject({ xSpacings: [7], ySpacings: [7], stories: 2 });
  const sf0 = projAbn.stdFloors[0];
  if (sf0.slabs && sf0.slabs.length) {
    sf0.slabs[0].t = 0.08; // 80mm 薄板 -> ABN-10 & ABN-11
    sf0.slabs[0].loads = { D: -18.0, L: 0 }; // 单项漏活载 ABN-12 & 异常大恒载 ABN-13
  }
  const compAbn = globalThis.FrameYJK.compile(projAbn, {});
  const rYAbn = MC.checkAll({
    model: compAbn.model, memMat: compAbn.memMat, memSec: compAbn.memSec,
    memReleases: compAbn.memReleases, memEcc: compAbn.memEcc, memDesignKind: {},
    areaMat: compAbn.areaMat, areaSec: compAbn.areaSec,
    loadCaseStore: compAbn.loadCaseStore, loadCombos: [{ id: "ULS-1", factors: { D: 1.3, L: 1.5 } }],
    overallCfg: {}, D: { dim: "3d", modelMode: "yjk", nodeTolMm: 2, autoSelfWeight: true },
    yjkProject: projAbn, yjkCompileMap: compAbn.compileMap
  });
  const yAbnCodes = new Set(rYAbn.issues.map((x) => x.code));
  check("YJK 模式精准命中楼板超常规预警 ABN-10(薄板) / ABN-11(大跨厚比) / ABN-12(单项漏活载) / ABN-13(异常大恒载)",
    yAbnCodes.has("ABN-10") && yAbnCodes.has("ABN-11") && yAbnCodes.has("ABN-12") && yAbnCodes.has("ABN-13"),
    [...yAbnCodes].filter((c) => c.startsWith("ABN-")).join(","));

  // 测试勾选/取消规则项生效
  const rDisabled = MC.checkAll(Object.assign({}, abnCtx, { ruleConfig: { disabled: { "ABN-01": true, "ABN-04": true } } }));
  const disCodes = new Set(rDisabled.issues.map((x) => x.code));
  check("取消勾选 ABN-01 / ABN-04 后体检结果立即忽略该两项且 ruleSummary 准确统计禁用数",
    !disCodes.has("ABN-01") && !disCodes.has("ABN-04") && disCodes.has("ABN-05") && rDisabled.ruleSummary.disabled === 2,
    `enabled=${rDisabled.ruleSummary.enabled}/${rDisabled.ruleSummary.total}, disabled=${rDisabled.ruleSummary.disabled}`);

  // 测试自然语言 LLM 接口：未接入时优雅返回 interface_ready + schema
  MC.registerLLMRuleTranslator(null);
  const resStub = await FL.parseNaturalLanguageRule("当梁跨高比大于11时预警");
  check("未接入 LLM 后端时 parseNaturalLanguageRule 返回 interface_ready 与完整 Schema",
    resStub && resStub.ok === false && resStub.notConnected === true && resStub.mode === "interface_ready" &&
    resStub.schema && Array.isArray(resStub.schema.targets) && resStub.schema.targets.length >= 8);

  // 测试接入自定义 LLM 转换器回调 -> 自然语言自动转声明式 JSON 规则并实时生效！
  FL.registerLLMRuleTranslator(async (prompt, schema) => {
    return {
      code: "LLM-01",
      name: "AI规则：梁跨高比 > 11 预警",
      category: "custom",
      severity: "warning",
      description: "由自然语言转译：" + prompt,
      spec: { target: "beam", metric: "spanToDepth", op: ">", value: 11 }
    };
  });
  const resLlm = await FL.parseNaturalLanguageRule("当梁跨高比大于11时提醒核查挠度");
  // 重建一个干净的 6m 跨 250x500 梁 (L/h = 12 > 11)
  FL.newDoc();
  if (FL.yjk && FL.yjk.isActive && FL.yjk.isActive()) { FL.yjk.bakeToFree({ newTab: false }); }
  const st2 = FL.state();
  st2.D.modelMode = "free"; st2.D.dim = "2d";
  st2.model.nodes.length = 0; st2.model.members.length = 0; st2.model.areas.length = 0;
  Object.keys(st2.memDesignKind || {}).forEach((k) => delete st2.memDesignKind[k]);
  Object.keys(st2.memLoads || {}).forEach((k) => delete st2.memLoads[k]);
  if (st2.loadCaseStore && st2.loadCaseStore.D) {
    Object.keys(st2.loadCaseStore.D.memLoads || {}).forEach((k) => delete st2.loadCaseStore.D.memLoads[k]);
    Object.keys(st2.loadCaseStore.D.areaLoads || {}).forEach((k) => delete st2.loadCaseStore.D.areaLoads[k]);
  }
  st2.model.nodes.push(
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: false, uz: true, rx: false, ry: true, rz: false } },
    { id: 3, x: 0, y: 0, z: 3.6, bc: {} },
    { id: 4, x: 6, y: 0, z: 3.6, bc: {} }
  );
  st2.model.members.push({ id: 1, a: 1, b: 3, type: "col" }, { id: 2, a: 2, b: 4, type: "col" }, { id: 3, a: 3, b: 4, type: "beam" });
  for (const m of st2.model.members) {
    st2.memMat[m.id] = { label: "C30", E: 3e7, nu: 0.2 };
    st2.memSec[m.id] = m.type === "col" ? { type: "rect", b: 0.4, h: 0.4 } : { type: "rect", b: 0.25, h: 0.5 };
  }
  st2.loadCaseStore.D.memLoads[3] = [{ type: "udl", q: -15 }];
  const rAfterLlm = FL.runModelCheck({ silent: true });
  FL.openCheckRulesModal();
  const modalRenderedRows = getEl("chkRuleList").children.length;
  check("接入 LLM 转换器后自然语言规则自动注册、弹窗展示并在体检中精确命中梁 #3 (L/h=12 > 11)",
    resLlm && resLlm.ok &&
    rAfterLlm.issues.some((x) => x.code === "LLM-01" && x.memberIds.includes(3)) &&
    modalRenderedRows >= 50 &&
    getEl("crLlmStatus").classList.contains("ready"),
    `modalRows=${modalRenderedRows}`);

  // 取消勾选 LLM-01 与删除自定义规则
  FL.setCheckRuleEnabled("LLM-01", false);
  const rMuted = FL.getCheckReport();
  const delCnt = FL.unregisterCustomCheckRule("LLM-01");
  FL.registerLLMRuleTranslator(null);
  FL.closeCheckRulesModal();
  check("支持对 AI/自定义规则单独取消勾选与删除清理",
    !rMuted.issues.some((x) => x.code === "LLM-01") && delCnt === 1);

  // 测试方案一增强：只读沙箱 JS 脚本规则安全校验与真实执行
  const badScr1 = FL.validateRuleScript("return fetch('https://evil.example');");
  const badScr2 = FL.validateRuleScript("window.alert(1); return null;");
  const okScr = FL.validateRuleScript("var hs = data.beams.filter(function(b){ return b.spanToDepth > 10 && b.memUdlMax >= 15; }); return hs.length ? { title: '复合梁荷载跨高比预警', summary: '命中 ' + hs.length + ' 根梁', memberIds: hs.map(function(x){ return x.id; }) } : null;");
  check("只读沙箱 JS 校验拦截 fetch/window 等危险访问并放行合法只读检查脚本",
    !badScr1.ok && !badScr2.ok && okScr.ok);

  const regJs = FL.registerCustomCheckRule({
    code: "AI-JS-TEST",
    name: "沙箱JS复合梁预警",
    category: "custom",
    severity: "warning",
    script: okScr.script
  });
  const rAfterJs = FL.runModelCheck({ silent: true });
  FL.unregisterCustomCheckRule("AI-JS-TEST");
  check("沙箱 JS 规则注册并在 checkAll 中精确命中复合条件梁 #3",
    regJs.ok && rAfterJs.issues.some((x) => x.code === "AI-JS-TEST" && x.memberIds.includes(3)));

  // 测试方案二：压缩工程摘要与 AI 宏观审图接口（未接入态 + 已接入态）
  const dg = FL.buildModelDigestForLLM();
  check("方案二 buildModelDigestForLLM 生成紧凑工程摘要并含规模/截面/楼层/估算 Token",
    dg && dg.scale && dg.scale.members === 3 && dg.approxTokens > 0 && dg.approxTokens < 2000,
    `approxTokens=${dg && dg.approxTokens}`);

  FL.registerLLMModelReviewer(null);
  const revStub = await FL.runLLMModelReview("请评估本框架传力与薄弱部位");
  check("方案二未接入 LLM 时返回 interface_ready 与压缩工程摘要",
    revStub && revStub.ok === false && revStub.notConnected === true && revStub.mode === "interface_ready" && !!revStub.digest);

  FL.registerLLMModelReviewer(async (prompt, digest) => ({
    summary: "总体传力清晰，框架规模 " + digest.scale.members + " 根杆，建议补充侧向荷载。",
    findings: [{ code: "REV-01", severity: "warning", title: "建议复核梁柱线刚度比", summary: "跨度 6m 梁宜关注边柱配筋。" }]
  }));
  const revOk = await FL.runLLMModelReview("请评估本框架传力与薄弱部位");
  FL.openCheckRulesModal();
  const revBadgeReady = getEl("crRevStatus").classList.contains("ready");
  FL.closeCheckRulesModal();
  FL.registerLLMModelReviewer(null);
  check("方案二接入 LLM 宏观审图回调后正确返回评审意见、要点数组并点亮状态徽章",
    revOk && revOk.ok && revOk.mode === "llm-review" && revOk.summary.includes("3 根杆") &&
    revOk.findings.length === 1 && revBadgeReady);

  check("界面包含双接口按钮与悬停帮助气泡 (.cr-help-tip / #crLlmHelpTip / #btn-cr-llm-review)",
    html.includes('id="crLlmHelpTip"') &&
    html.includes('class="cr-help-tip"') &&
    html.includes('id="btn-cr-llm-review"') &&
    html.includes('id="btn-cr-digest"') &&
    html.includes('id="btn-cr-json-script-demo"'));
}

console.log("\n========================================");
console.log(`结果：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
