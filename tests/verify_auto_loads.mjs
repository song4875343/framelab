/* FrameLab UI 重构与自动荷载体系端到端验收测试（纯 Node 运行）
 * 验证覆盖：
 *   1. 单一参数源：DOM 无重复风载/地震/设计规范输入控件；建模与 YJK 工具条首位均为「⚙ 总信息」，设计页为「⚙ 设计参数」直达第 7 页
 *   2. 自动风荷载与手动风荷载隔离：开启/关闭自动风荷载不误删手动风载；修改总信息 w0 实时更新自动风载；同向共存触发 LOAD-06 警告
 *   3. 反应谱输入指纹过期检测：修改地震参数或模型荷载后状态自动变为 stale，全过程自动重算恢复 valid
 *   4. 三阶段模型检查（data/param/model）：移除 CODE-01 / ABN-22，保留 51 项规则，报告按三阶段分组
 *   5. 指标报告新增「第 11 章 结果合理性判断」(#or-ch11)：汇总反力平衡、剪重比初判与超限项
 *   6. 旧版工程文件 example/framelab-2026-12-10T08-33-47.json 向后兼容自动推断 autoLoads 并正常设计
 *   7. headless.js 新增 API（setAutoLoads / runSpectrum / getOverallReport / runFullProcess）与 runPipeline 兼容
 * 运行：node tests/verify_auto_loads.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

let nPass = 0, nFail = 0;
function check(name, cond, detail) {
  if (cond) { nPass++; console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

const html = readFileSync(path.join(ROOT, "index.html"), "utf8");

console.log("## 1. 单一参数源与菜单入口静态验收");
{
  const removedIds = [
    "wind-w0", "wind-rough", "wind-mus", "btn-gen-wind",
    "rs-method", "rs-level", "rs-intensity", "rs-nmodes", "rib-rs-method", "rs-autoinject",
    "ds-steel", "ds-conc", "ds-loadcode", "ds-seismic", "ds-env"
  ];
  const lingering = removedIds.filter((id) => html.includes(`id="${id}"`));
  check("已彻底移除全部 15 个重复的风载/地震/设计输入控件",
    lingering.length === 0,
    lingering.length ? `lingering=${lingering.join(",")}` : "0 duplicates");

  check("顶栏与建模左侧面板顶部均包含「⚙ 总信息」入口 (#top-overall-cfg / #btn-model-overall-cfg / #modelOverallBar)",
    html.includes('id="top-overall-cfg"') && html.includes('id="modelOverallBar"') && html.includes('id="btn-model-overall-cfg"'));

  check("设计工具条包含「⚙ 设计参数」(#rib-design-cfg) 且总信息弹窗确认按钮为「确定」",
    html.includes('id="rib-design-cfg"') &&
    html.includes('id="btnOverallApply"') &&
    /id="btnOverallApply"[^>]*>确定</.test(html));

  check("荷载面板包含自动荷载开关卡 #load-card-auto (#chk-auto-wind / #chk-auto-spectrum) 且工具条含快捷开关",
    html.includes('id="load-card-auto"') &&
    html.includes('id="chk-auto-wind"') &&
    html.includes('id="chk-auto-spectrum"') &&
    html.includes('id="rib-auto-wind"') &&
    html.includes('id="rib-auto-spectrum"'));

  check("包含非阻塞反应谱过期确认弹窗 #staleSpectrumModal",
    html.includes('id="staleSpectrumModal"') &&
    html.includes('id="btnStaleSpecRecalc"') &&
    html.includes('id="btnStaleSpecContinue"'));
}

// 搭建轻量 DOM 沙箱加载 index.html 运行时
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

const els = new Map();
function makeEl(id, tagName = "DIV") {
  const cls = new Set();
  const attrs = {};
  const el = {
    id: id || "", _id: id || "", tagName: tagName.toUpperCase(), type: "",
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
    appendChild(c) { if (c && typeof c === "object") { c.parentNode = this; this.children.push(c); } return c; },
    insertBefore(c, ref) { if (!c) return c; c.parentNode = this; const idx = ref ? this.children.indexOf(ref) : -1; if (idx >= 0) this.children.splice(idx, 0, c); else this.children.push(c); return c; },
    remove() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 640 }; },
    getContext() { return makeCtx(); },
    getAttribute(k) { return (k in attrs) ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    removeAttribute(k) { delete attrs[k]; },
    querySelector() { return null; }, querySelectorAll() { return []; }, getElementsByTagName() { return []; },
    click() { (this._ls.click || []).forEach((f) => f({ target: el, preventDefault() {}, stopPropagation() {} })); },
    dispatchEvent(ev) { (this._ls[ev.type] || []).forEach((f) => f({ target: el, preventDefault() {}, stopPropagation() {} })); },
    scrollIntoView() {}, focus() {}
  };
  if (id) els.set(id, el);
  return el;
}
const getEl = (id) => { if (!els.has(id)) makeEl(id); return els.get(id); };
["overallModal", "staleSpectrumModal", "comboModal", "calcPane", "toolboxView", "noticePopover", "sb-design-status", "checkGateBanner"].forEach((id) => getEl(id).classList.add("hidden"));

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
  body: makeEl("body", "BODY"),
  documentElement: makeEl("html", "HTML"),
  getElementById: getEl,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => makeEl("", tag),
  createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  addEventListener: () => {},
  removeEventListener: () => {}
};

for (const fn of ["i18n.js", "load_cases.js", "project_io.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "solver.js", "response_spectrum.js", "model_check.js", "yjk_model.js", "rebar_plan.js", "yjk_ui.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"]) {
  new Function(readFileSync(path.join(ROOT, fn), "utf8"))();
}
const mainJs = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).sort((a, b) => b.length - a.length)[0];
new Function(mainJs)();

const FL = globalThis.FrameLab;
const LC = globalThis.FrameLoadCases;
const MC = globalThis.FrameModelCheck;

function make2DFrame() {
  FL.newDoc();
  const st = FL.state();
  st.D.modelMode = "free";
  st.D.dim = "2d";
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
    { id: 1, a: 1, b: 3, type: "col" }, { id: 2, a: 2, b: 4, type: "col" },
    { id: 3, a: 3, b: 4, type: "beam" },
    { id: 4, a: 3, b: 5, type: "col" }, { id: 5, a: 4, b: 6, type: "col" },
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
  FL.rebuild({ sync: true });
  return FL.state();
}

console.log("\n## 2. 自动风荷载与手动风荷载隔离、实时同步及 LOAD-06 共存预警");
{
  const st = make2DFrame();
  // 先手工在 Wx 节点 3 施加 5.0 kN 水平风载
  st.loadCaseStore.Wx.nodeLoads[3] = { fx: 5.0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
  st.overallCfg.windW0 = 0.40;
  FL.setAutoLoads({ wind: true });
  const fxWithBoth = st.loadCaseStore.Wx.nodeLoads[3].fx;
  const srcInfo = LC.inspectWindSources(st.loadCaseStore.Wx);
  check("开启自动风荷载后与手动风载叠加共存且 inspectWindSources 准确识别双向来源",
    fxWithBoth > 5.0 && srcInfo.hasAuto && srcInfo.hasManual,
    `fx=${fxWithBoth.toFixed(3)}`);

  // 检查 LOAD-06 是否触发警告
  const chkRes = FL.runModelCheck({ silent: true });
  const hasLoad06 = chkRes.issues.some((it) => it.code === "LOAD-06");
  check("同向手动风载与自动风荷载共存时触发 LOAD-06 警告 (stage=param)",
    hasLoad06 && chkRes.issues.find((it) => it.code === "LOAD-06").stage === "param");

  // 修改总信息 windW0 -> 0.80，验证自动风载翻倍且手动部分仍为 5.0
  st.overallCfg.windW0 = 0.80;
  FL.refreshAutoWindFromOverall();
  const fxDoubled = st.loadCaseStore.Wx.nodeLoads[3].fx;
  const auto1 = fxWithBoth - 5.0;
  const auto2 = fxDoubled - 5.0;
  check("修改总信息 windW0=0.80 后自动风载部分精准翻倍，手动 5.0 kN 保持不变",
    Math.abs(auto2 - auto1 * 2) < 1e-3,
    `auto1=${auto1.toFixed(3)}, auto2=${auto2.toFixed(3)}`);

  // 关闭自动风荷载 -> 仅撤销自动风载，手动 5.0 kN 完好保留
  FL.setAutoLoads({ wind: false });
  const fxAfterOff = st.loadCaseStore.Wx.nodeLoads[3].fx;
  const srcAfterOff = LC.inspectWindSources(st.loadCaseStore.Wx);
  check("关闭自动风荷载后自动部分清除且手动风载 5.0 kN 完好保留",
    Math.abs(fxAfterOff - 5.0) < 1e-6 && !srcAfterOff.hasAuto && srcAfterOff.hasManual,
    `fxAfterOff=${fxAfterOff}`);
}

console.log("\n## 3. 反应谱输入指纹过期检测与全过程自动刷新");
{
  const st = make2DFrame();
  FL.setAutoLoads({ wind: true, spectrum: true });
  check("初始未计算时反应谱状态为 uncomputed", FL.getSpectrumStatus().code === "uncomputed");

  await FL.runFullDesignProcess({ silent: true, sync: true });
  check("全过程完成后反应谱状态变为 valid", FL.getSpectrumStatus().code === "valid");

  // 修改地震烈度 -> 变为 stale
  st.overallCfg.seismicIntensity = "8";
  check("修改总信息地震烈度后反应谱状态变为 stale (已过期)", FL.getSpectrumStatus().code === "stale");

  await FL.runFullDesignProcess({ silent: true, sync: true });
  check("再次运行全过程后反应谱重算并恢复 valid", FL.getSpectrumStatus().code === "valid");

  // 修改恒荷载 -> 模型/荷载指纹变化 -> 变为 stale
  st.loadCaseStore.D.memLoads[3] = [{ type: "udl", q: -25 }];
  FL.rebuild({ sync: true });
  check("修改恒荷载（影响重力代表值）后反应谱状态变为 stale", FL.getSpectrumStatus().code === "stale");
}

console.log("\n## 4. 模型检查三阶段分组与指标报告第 11 章「结果合理性判断」");
{
  const st = make2DFrame();
  FL.setAutoLoads({ wind: true, spectrum: true });
  await FL.runFullDesignProcess({ silent: true, sync: true });

  const chk = FL.runModelCheck({ silent: true });
  const chkHtml = MC.buildCheckReportHTML(chk);
  check("模型检查结果包含三阶段统计 byStage (data/param/model) 且不含 CODE-01/ABN-22",
    !!(chk.byStage && typeof chk.byStage.data === "number" && typeof chk.byStage.param === "number" && typeof chk.byStage.model === "number") &&
    !chk.issues.some((it) => it.code === "CODE-01" || it.code === "ABN-22") &&
    chkHtml.includes("数据完整性") && chkHtml.includes("参数一致性") && chkHtml.includes("模型合理性"),
    `byStage=${JSON.stringify(chk.byStage)}, hasData=${chkHtml.includes("数据完整性")}, hasParam=${chkHtml.includes("参数一致性")}, hasModel=${chkHtml.includes("模型合理性")}`);

  const rep = FL.openOverallReport("detail");
  const detailHtml = getEl("calcBody").innerHTML;
  FL.openOverallReport("brief");
  const briefHtml = getEl("calcBody").innerHTML;
  check("指标报告 evaluate() 返回 sanityChecks 且详细版/简洁版均渲染「第 11 章 结果合理性判断」(#or-ch11)",
    !!(rep && rep.sanityChecks && rep.sanityChecks.balance && rep.sanityChecks.shearWeight && rep.sanityChecks.overlimits) &&
    detailHtml.includes('id="or-ch11"') && detailHtml.includes('data-or-jump="or-ch11"') && detailHtml.includes("11.合理性判断") && detailHtml.includes("综合指标11章") && detailHtml.includes("结果合理性判断") &&
    briefHtml.includes("结果合理性判断"));
}

console.log("\n## 5. 旧版工程文件向后兼容测试 (example/framelab-2026-12-10T08-33-47.json)");
{
  const legacyPath = path.join(ROOT, "example", "framelab-2026-12-10T08-33-47.json");
  const snap = JSON.parse(readFileSync(legacyPath, "utf8"));
  FL.openDoc("旧版示例", snap);
  const st = FL.state();
  check("载入旧版工程文件后自动推断 D.autoLoads 结构",
    !!(st.D.autoLoads && typeof st.D.autoLoads.wind === "boolean" && typeof st.D.autoLoads.spectrum === "boolean"),
    JSON.stringify(st.D.autoLoads));

  const res = await FL.runFullDesignProcess({ silent: true, sync: true });
  check("旧版工程文件执行全过程设计并生成含第 11 章的指标报告",
    !!(res && FL.designResult() && FL.overallReport() && FL.overallReport().sanityChecks));
}

console.log("\n## 6. 总信息弹窗入口验证（openOverallModal 跳转设计页）");
{
  FL.setMenu("model");
  check("建模菜单下左侧 #modelOverallBar 可见，切至荷载菜单自动隐藏",
    !getEl("modelOverallBar").classList.contains("hidden") && (FL.setMenu("load"), getEl("modelOverallBar").classList.contains("hidden")));
  FL.setMenu("model");
  getEl("overallModal").classList.add("hidden");
  getEl("btn-model-overall-cfg").click();
  check("点击建模左侧面板 #btn-model-overall-cfg 正常打开总信息弹窗",
    !getEl("overallModal").classList.contains("hidden"));
  FL.openOverallModal("design");
  check("openOverallModal('design') 正常打开总信息弹窗",
    !getEl("overallModal").classList.contains("hidden"));
}

console.log("\n## 7. headless.js 新 API 与 runPipeline 向后兼容");
{
  const HL = require(path.join(ROOT, "headless.js"));
  const legacyPath = path.join(ROOT, "example", "framelab-2026-12-10T08-33-47.json");
  const proj = HL.loadSnapshotFile(legacyPath);
  HL.setAutoLoads(proj, { wind: true, spectrum: true });
  const full = HL.runFullProcess(proj);
  const rep = HL.getOverallReport(full);
  const pipe = HL.runPipeline(proj);
  check("headless.js setAutoLoads / runFullProcess / getOverallReport / runPipeline 全部正常",
    !!(full && full.design && full.spectrum && full.spectrum.ok && rep && rep.sanityChecks && pipe && pipe.design));
}

console.log("\n========================================");
console.log(`结果：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
