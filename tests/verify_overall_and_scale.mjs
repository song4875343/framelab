/* 综合验证：
 *   1. 顶栏保存按钮左侧全局「显示比例」滑杆同步缩放荷载/结果/设计/建模所有图与文字标识；
 *   2. 独立模块 overall_report.js：YJK/PKPM 10大类 80项总信息大型对话框（不在侧栏）、规范自动查表联动、
 *      13 项总体指标（完整覆盖 YJK 七大比：轴压比/周期比/位移比/刚度比/剪重比/刚重比/受剪承载力比）；
 *   3. 总体指标报表「简洁版（审图核心）」与「详细版（YJK全量 + 双SVG + 仿WMASS/WDISP/WZQ文本）」双模式；
 *   4. 设计视图主画布左下角「设计总信息」（总构件/已设计/超限杆件/13项总体指标）。
 * 运行：node tests/verify_overall_and_scale.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

let nFail = 0;
function check(name, cond, detail) {
  if (cond) { console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

const html = readFileSync(path.join(ROOT, "index.html"), "utf8");

console.log("## 1. 顶栏 HTML 位置、YJK 大型对话框结构与按钮布局");
const idxScale = html.indexOf('id="top-gscale"');
const idxSave = html.indexOf('id="btnSave"');
check("全局比例滑杆位于顶栏保存按钮左侧", idxScale > 0 && idxSave > 0 && idxScale < idxSave, `top-gscale@${idxScale} < btnSave@${idxSave}`);
check("总信息设置已从左侧面板移出为独立大型弹窗 #overallModal", !html.includes('id="overallPanel"') && html.includes('id="overallModal"') && html.includes('class="modal-box yjk-modal-box"'));
check("弹窗底部包含仿 YJK 即时条文帮助栏 #overallHelpBar", html.includes('id="overallHelpBar"'));
check("设计工具条与面板包含「总信息设置」与「总体指标报表」按钮",
  html.includes('data-rclick="btn-overall-cfg"') && html.includes('id="btn-overall-cfg"') &&
  html.includes('data-rclick="btn-overall-report"') && html.includes('id="btn-overall-report"'));
check("index.html 引入独立模块 overall_report.js", html.includes('<script src="overall_report.js"></script>'));

// ---- 搭建 DOM / Canvas 仿真环境 ----
let cvTexts = [];
function makeCtx(track) {
  const store = { font: "", fillStyle: "", strokeStyle: "" };
  return new Proxy(store, {
    get(t, k) {
      if (k === "fillText") { return (txt, x, y) => { if (track) { cvTexts.push({ txt: String(txt), font: t.font, x, y }); } }; }
      if (k === "measureText") { return (s) => ({ width: String(s || "").length * 6 }); }
      if (k === "getImageData") { return () => ({ data: [] }); }
      if (k in t) { return t[k]; }
      return () => undefined;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}
function makeEl(id) {
  const cls = new Set();
  const el = {
    _id: id, value: "", checked: false, textContent: "", innerHTML: "", title: "",
    width: 900, height: 640, clientWidth: 900, clientHeight: 640, scrollTop: 0,
    style: {}, dataset: {}, children: [], childNodes: [],
    parentNode: null, nextSibling: null,
    classList: {
      add(c) { cls.add(c); },
      remove(c) { cls.delete(c); },
      toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
      contains(c) { return cls.has(c); }
    },
    _ls: {},
    addEventListener(ev, fn) { (this._ls[ev] = this._ls[ev] || []).push(fn); },
    removeEventListener() {},
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    remove() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 640 }; },
    getContext() { return makeCtx(id === "cv"); },
    getAttribute() { return null; }, setAttribute() {}, removeAttribute() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    getElementsByTagName() { return []; },
    click() { (this._ls.click || []).forEach(f => f({ target: el })); },
    dispatchEvent(ev) { (this._ls[ev.type] || []).forEach(f => f({ target: el })); },
    scrollIntoView() {}, focus() {},
  };
  return el;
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
globalThis.confirm = () => false;
globalThis.document = {
  documentElement: { setAttribute() {}, getAttribute() { return "zh"; } },
  body: makeEl("body"),
  getElementById: getEl,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => makeEl(tag + "_" + Math.random()),
  addEventListener: () => {},
};

for (const f of ["i18n.js", "solver.js", "load_cases.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "toolbox.js"]) {
  new Function(readFileSync(path.join(ROOT, f), "utf8"))();
}
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
const src = scripts[scripts.length - 1];
const patched = src.replace(/\}\)\(\);\s*$/, "window.__app = { D, draw, rebuild, model, memMat, memSec, loadCaseStore, runDesignFromUI, openOverallDialog, openOverallReport, getDesignRes: () => designRes, getOverallRes: () => overallRes }; })();");
new Function(patched)();

const app = window.__app;
const OR = window.FrameOverallReport;

// 布置两层单跨框架的恒载 D、活载 L、风载 Wx、地震 Ex
const { model, loadCaseStore, memMat, memSec, D } = app;
const beams = model.members.filter(m => {
  const A = model.nodes.find(n => n.id === m.a), B = model.nodes.find(n => n.id === m.b);
  return Math.abs((A.z || 0) - (B.z || 0)) < 0.1;
});
const topNodes = model.nodes.filter(n => (n.z || 0) > 1);
beams.forEach(m => {
  loadCaseStore.D.memLoads[m.id] = [{ type: "udl", q: -18 }];
  loadCaseStore.L.memLoads[m.id] = [{ type: "udl", q: -8 }];
});
topNodes.forEach(n => {
  const isRoof = (n.z || 0) > 5;
  loadCaseStore.Wx.nodeLoads[n.id] = { fx: isRoof ? 12 : 8, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
  loadCaseStore.Ex.nodeLoads[n.id] = { fx: isRoof ? 22 : 14, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
});
model.members.forEach(m => {
  memMat[m.id] = { label: "C30", E: 3.0e7, nu: 0.2 };
  memSec[m.id] = { type: "rect", b: 0.35, h: 0.55 };
});

app.rebuild();
app.runDesignFromUI();

console.log("\n## 2. 全局「显示比例」跨荷载 / 结果 / 建模 / 设计同步缩放");
function fontPxOf(filterFn) {
  const hits = cvTexts.filter(filterFn);
  const px = [...new Set(hits.map(t => { const m = t.font.match(/(\d+(?:\.\d+)?)px/); return m ? Number(m[1]) : 0; }))].filter(Boolean);
  return { count: hits.length, px };
}
function setTopScale(v) {
  getEl("top-gscale").value = String(v);
  getEl("top-gscale").dispatchEvent(new Event("input"));
}

D.view = "model"; D.showLoads = true; D.showLoadVals = true; D.showIds = true; D.showMat = true;
cvTexts = []; setTopScale(1.0);
const load1 = fontPxOf(t => /^(q=|P=|Fx|Fz)/.test(t.txt));
const id1 = fontPxOf(t => /^[NM]\d+$/.test(t.txt));
const mat1 = fontPxOf(t => /C30/.test(t.txt));
cvTexts = []; setTopScale(2.0);
const load2 = fontPxOf(t => /^(q=|P=|Fx|Fz)/.test(t.txt));
const id2 = fontPxOf(t => /^[NM]\d+$/.test(t.txt));
const mat2 = fontPxOf(t => /C30/.test(t.txt));

check("顶栏滑杆同步更新 displayScale / loadScale / dscale", D.displayScale === 2 && D.loadScale === 2 && D.dscale === 2 && getEl("v-gscale").textContent === "2.0×");
check("荷载数值字号随顶栏比例放大", load1.count > 0 && load2.px[0] > load1.px[0], `${load1.px}px -> ${load2.px}px`);
check("建模编号字号随顶栏比例放大", id1.count > 0 && id2.px[0] > id1.px[0], `${id1.px}px -> ${id2.px}px`);
check("建模材料标注字号随顶栏比例放大", mat1.count > 0 && mat2.px[0] > mat1.px[0], `${mat1.px}px -> ${mat2.px}px`);

D.view = "force"; D.showMoment = true; D.showForceVals = true; D.showExtreme = true;
cvTexts = []; setTopScale(1.0);
const fval1 = fontPxOf(t => /^M3?\s/.test(t.txt));
cvTexts = []; setTopScale(2.0);
const fval2 = fontPxOf(t => /^M3?\s/.test(t.txt));
check("结果内力数值字号随顶栏比例放大", fval1.count > 0 && fval2.px[0] > fval1.px[0], `${fval1.px}px -> ${fval2.px}px`);

D.view = "design"; D.designMode = "info";
cvTexts = []; setTopScale(1.0);
const ds1 = fontPxOf(t => /^[✔✘]M\d+/.test(t.txt));
cvTexts = []; setTopScale(2.0);
const ds2 = fontPxOf(t => /^[✔✘]M\d+/.test(t.txt));
check("设计视图构件标注字号随顶栏比例放大", ds1.count > 0 && ds2.px[0] > ds1.px[0], `${ds1.px}px -> ${ds2.px}px`);

console.log("\n## 3. 设计视图左下角总体信息卡片");
const bottomLeftTexts = cvTexts.filter(t => t.x < 30 && t.y > 400).map(t => t.txt);
check("左下角显示模型构件总数", bottomLeftTexts.some(s => s.includes("模型构件总数") && s.includes(model.members.length + " 根")), bottomLeftTexts.find(s => s.includes("模型构件总数")));
check("左下角显示已设计构件数", bottomLeftTexts.some(s => s.includes("已设计构件") && s.includes(model.members.length + " 根")), bottomLeftTexts.find(s => s.includes("已设计构件")));
check("左下角显示超限杆件数", bottomLeftTexts.some(s => s.includes("超限杆件")), bottomLeftTexts.find(s => s.includes("超限杆件")));
check("左下角显示总体指标评判共 13 项", bottomLeftTexts.some(s => s.includes("总体指标评判") && s.includes("共 13 项")), bottomLeftTexts.find(s => s.includes("总体指标评判")));

console.log("\n## 4. YJK 10 大选项卡 80 项总信息对话框与规范自动查表");
const totalParamFields = OR.PARAM_TABS.reduce((acc, t) => acc + t.fields.length, 0);
check("YJK 参数定义共 10 大选项卡且 ≥ 75 项参数", OR.PARAM_TABS.length === 10 && totalParamFields >= 75, `tabs=${OR.PARAM_TABS.length}, params=${totalParamFields}`);
check("GB 50011 特征周期表查表正确 (III类3组=0.65s, II类2组=0.40s)", OR.lookupTg("III", "3") === 0.65 && OR.lookupTg("II", "2") === 0.40);
const preSteel8 = OR.presetsForSystem("steel_frame", "8", "g2", "III", "3", "2a");
check("规范联动预设正确 (钢框架+8度+二级+III类3组+二a类)",
  preSteel8.driftLimDen === 250 && preSteel8.shearWeightLim === 3.2 && preSteel8.tg === 0.65 &&
  preSteel8.colAxialLimAdj === 0.75 && preSteel8.strongColCoef === 1.50 && preSteel8.crackLim === 0.20);

app.openOverallDialog();
const dlgHtml = getEl("overallModalBody").innerHTML;
check("打开大型总信息对话框渲染全部 10 个选项卡及帮助属性",
  !getEl("overallModal").classList.contains("hidden") &&
  (dlgHtml.match(/data-yjk-tab="/g) || []).length === 10 &&
  (dlgHtml.match(/data-yjk-help="/g) || []).length === totalParamFields,
  `tabs=10, fields=${totalParamFields}`);

console.log("\n## 5. 总体指标评判（13 项含 YJK 完整七大比）与 简洁版 / 详细版 双模式报表");
const rep = app.getOverallRes();
check("整体评判严格输出 13 项控制指标", rep && rep.items.length === 13 && rep.itemStats.total === 13, `pass=${rep.itemStats.pass} fail=${rep.itemStats.fail} info=${rep.itemStats.info}`);
check("完整覆盖 YJK 七大比（轴压比/周期比/位移比/刚度比/剪重比/刚重比/受剪承载力比）",
  rep.sevenRatios.length === 7 && rep.sevenRatios.map(s => s.tag).join(",") === "轴压比,周期比,位移比,刚度比,剪重比,刚重比,受剪承载力比");
check("楼层受剪承载力比实算产出 (>0)", rep.keyMetrics.minShearCapRatio != null && rep.keyMetrics.minShearCapRatio > 0, `Vu1/Vu2=${rep.keyMetrics.minShearCapRatio.toFixed(3)}`);

// 简洁版
D.overallReportMode = "brief";
app.openOverallReport(false);
const briefHtml = getEl("calcBody").innerHTML;
check("简洁版报表包含审图核心标题、七大比卡片与 13 项紧凑表（不含第九章全文）",
  briefHtml.includes("主要指标汇总表（简洁版") &&
  briefHtml.includes("or-seven-grid") &&
  briefHtml.includes("共 13 项") &&
  !briefHtml.includes("第九章、仿 YJK 纯文本报告预览"),
  `briefLen=${briefHtml.length}`);

// 详细版
D.overallReportMode = "detail";
app.openOverallReport(false);
const detailHtml = getEl("calcBody").innerHTML;
check("详细版报表包含全部九章（参数全览+13项深度表+双SVG+WMASS+WDISP+WZQ+纯文本预览）",
  detailHtml.includes("结构总信息与工程指标汇总详细报表") &&
  detailHtml.includes("第一章、结构总信息与计算参数全览") &&
  detailHtml.includes("第四章、各楼层质量、刚度、受剪承载力与刚重比明细") &&
  detailHtml.includes("第五章、各楼层位移、层间位移角与扭转位移比明细") &&
  detailHtml.includes("第六章、动力特性、地震剪重比与抗倾覆明细") &&
  detailHtml.includes("第九章、仿 YJK 纯文本报告预览") &&
  (detailHtml.match(/<svg /g) || []).length === 2 &&
  detailHtml.length > briefHtml.length * 1.6,
  `detailLen=${detailHtml.length} > briefLen=${briefHtml.length}`);

const plainTxt = OR.toYjkPlainText(rep);
check("仿 YJK 纯文本报告包含 WMASS / WDISP / WZQ 关键段",
  plainTxt.includes("WMASS.OUT") && plainTxt.includes("WDISP") && plainTxt.includes("基本自振周期"),
  `txtLen=${plainTxt.length}`);

console.log("\nRESULT: " + (nFail === 0 ? "ALL PASS" : nFail + " FAILED"));
if (nFail > 0) { process.exit(1); }
