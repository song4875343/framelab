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

D.menu = "load"; D.view = "model"; D.showLoads = true; D.showLoadVals = true; D.showIds = true; D.showMat = true;
cvTexts = []; setTopScale(1.0);
const load1 = fontPxOf(t => /^(q=|P=|Fx|Fz)/.test(t.txt));
cvTexts = []; setTopScale(2.0);
const load2 = fontPxOf(t => /^(q=|P=|Fx|Fz)/.test(t.txt));
D.menu = "model";
cvTexts = []; setTopScale(1.0);
const id1 = fontPxOf(t => /^[NM]\d+$/.test(t.txt));
const mat1 = fontPxOf(t => /C30/.test(t.txt));
cvTexts = []; setTopScale(2.0);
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

console.log("\n## 5. 新版「综合指标」10 章全量数据、精确静力平衡与简洁版/详细版报表");
const rep = app.getOverallRes();
check("静态分析默认输出 13 项控制指标", rep && rep.items.length === 13 && rep.itemStats.total === 13, `pass=${rep.itemStats.pass} fail=${rep.itemStats.fail} info=${rep.itemStats.info}`);
check("完整覆盖 YJK 七大比（轴压比/周期比/位移比/刚度比/剪重比/刚重比/受剪承载力比）",
  rep.sevenRatios.length === 7 && rep.sevenRatios.map(s => s.tag).join(",") === "轴压比,周期比,位移比,刚度比,剪重比,刚重比,受剪承载力比");
check("楼层受剪承载力比实算产出 (>0)", rep.keyMetrics.minShearCapRatio != null && rep.keyMetrics.minShearCapRatio > 0, `Vu1/Vu2=${rep.keyMetrics.minShearCapRatio.toFixed(3)}`);
check("第1章包含全量荷载组合清单", Array.isArray(rep.combosList) && rep.combosList.length >= 3 && rep.combosList[0].formula.length > 0, `combos=${rep.combosList.length}`);
check("第3章实算各楼层质心(Xm,Ym)、刚心(Xr,Yr)与偏心率",
  rep.stories.length === 2 && isFinite(rep.stories[0].xm) && isFinite(rep.stories[0].xr) && isFinite(rep.stories[0].unitMassKgM2) && rep.stories[0].unitMassKgM2 > 0,
  `1F Xm=${rep.stories[0].xm.toFixed(2)}, Xr=${rep.stories[0].xr.toFixed(2)}, mass=${rep.stories[0].unitMassKgM2.toFixed(0)}kg/m2`);
check("第5章分工况位移表包含独立工况与精确控制节点号 N#",
  rep.dispByCase.length >= 3 && rep.dispByCase.some(e => e.stories[0].dispNodeId != null && e.stories[0].driftNodeId != null),
  `cases=${rep.dispByCase.map(e => e.name).join(",")}`);
check("第7章实算逐层倾覆力矩与 0.2V0 框架柱剪力分担",
  rep.stories[0].MoQ > 0 && rep.stories[0].MoW > 0 && rep.stories[0].Vf > 0,
  `MoQ=${rep.stories[0].MoQ.toFixed(1)}, MoW=${rep.stories[0].MoW.toFixed(1)}, Vf=${rep.stories[0].Vf.toFixed(1)}`);
check("第8章各工况精确静力平衡校核全部通过（误差 < 1e-4%）",
  rep.equilibrium.length >= 4 && rep.equilibrium.every(e => e.ok && e.errPct < 1e-4),
  rep.equilibrium.map(e => `${e.caseId}:err=${e.errPct.toExponential(1)}%`).join(", "));
check("第9章全楼构件明细台账覆盖全部柱与梁",
  rep.memberLedgers.cols.length > 0 && rep.memberLedgers.beams.length > 0 &&
  (rep.memberLedgers.cols.length + rep.memberLedgers.beams.length + rep.memberLedgers.steels.length) === rep.memberStats.designed,
  `cols=${rep.memberLedgers.cols.length}, beams=${rep.memberLedgers.beams.length}`);
check("第10章分楼层与分材料等级工程量汇总一致",
  rep.storyMaterials.length === 2 && rep.gradeMaterials.length >= 1 &&
  Math.abs(rep.storyMaterials.reduce((a, b) => a + b.totConc, 0) - rep.materials.concVol) < 1e-3,
  `totConc=${rep.materials.concVol.toFixed(3)}m3, grades=${rep.gradeMaterials.map(g => g.grade).join(",")}`);

// 简洁版
D.overallReportMode = "brief";
app.openOverallReport(false);
const briefHtml = getEl("calcBody").innerHTML;
check("简洁版报表包含审图速查标题、七大比卡片与 13 项紧凑表（不含10章吸顶导航）",
  briefHtml.includes("结构综合指标汇总表（简洁版") &&
  briefHtml.includes("or-seven-grid") &&
  briefHtml.includes("共 13 项") &&
  !briefHtml.includes('class="or-chnav"'),
  `briefLen=${briefHtml.length}`);

// 详细版（10 章 + 吸顶导航 + 4 张 SVG + 导出 HTML/Word）
D.overallReportMode = "detail";
app.openOverallReport(false);
const detailHtml = getEl("calcBody").innerHTML;
const all10Chapters = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].every(n => detailHtml.includes(`id="or-ch${n}"`));
check("详细版报表包含吸顶导航、全部 10 大标准章节与 4 张矢量 SVG",
  detailHtml.includes("结构综合指标详细计算书") &&
  detailHtml.includes('class="or-chnav"') &&
  all10Chapters &&
  detailHtml.includes('data-or-act="exportHtml"') &&
  detailHtml.includes('data-or-act="exportWord"') &&
  (detailHtml.match(/<svg /g) || []).length === 4 &&
  detailHtml.length > briefHtml.length * 1.8,
  `chapters=10, svgs=${(detailHtml.match(/<svg /g) || []).length}, detailLen=${detailHtml.length}`);

const exportHtml = OR.buildExportHtml(rep, { reportMode: "detail", asWord: false });
const exportWord = OR.buildExportHtml(rep, { reportMode: "detail", asWord: true });
check("独立 HTML 与 Word (.doc) 导出文档格式完整且自动展开明细",
  exportHtml.startsWith("<!DOCTYPE html>") && exportHtml.includes("第 10 章") &&
  exportWord.includes("urn:schemas-microsoft-com:office:word") && !exportWord.includes('class="or-chnav"'),
  `html=${exportHtml.length}B, word=${exportWord.length}B`);

const plainTxt = OR.toYjkPlainText(rep);
check("纯文本摘要包含各核心章节与静力平衡信息",
  plainTxt.includes("第 1 章") && plainTxt.includes("第 8 章") && plainTxt.includes("基本周期"),
  `txtLen=${plainTxt.length}`);

console.log("\n## 6. 3D 求解精确支座反力静力平衡验证");
const m3d = {
  nodes: [
    { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 3, x: 0, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 4, x: 6, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
    { id: 5, x: 0, y: 0, z: 3.6 }, { id: 6, x: 6, y: 0, z: 3.6 },
    { id: 7, x: 0, y: 5, z: 3.6 }, { id: 8, x: 6, y: 5, z: 3.6 },
  ],
  members: [
    { id: 1, a: 1, b: 5 }, { id: 2, a: 2, b: 6 }, { id: 3, a: 3, b: 7 }, { id: 4, a: 4, b: 8 },
    { id: 5, a: 5, b: 6 }, { id: 6, a: 7, b: 8 }, { id: 7, a: 5, b: 7 }, { id: 8, a: 6, b: 8 },
  ],
  areas: []
};
const m3Mat = {}, m3Sec = {};
m3d.members.forEach(m => { m3Mat[m.id] = { label: "C30", E: 3e7, nu: 0.2 }; m3Sec[m.id] = { type: "rect", b: 0.4, h: 0.4 }; });
const ana3 = window.FrameSolver.solve({
  model: m3d, memMat: m3Mat, memSec: m3Sec, areaMat: {}, areaSec: {},
  nodeLoads: { 5: { fx: 30, fy: 15, fz: -50 }, 6: { fx: 20, fy: 10, fz: -40 } },
  memLoads: { 5: [{ type: "udl", q: -12 }] }, areaLoads: {}
});
check("3D 空间框架支座反力与外荷载三向精确平衡（残差 < 1e-8 kN）",
  ana3.ok && ana3.reactions &&
  Math.abs(ana3.reactions.errFx) < 1e-8 && Math.abs(ana3.reactions.errFy) < 1e-8 && Math.abs(ana3.reactions.errFz) < 1e-8,
  `err=(${ana3.reactions.errFx.toExponential(1)}, ${ana3.reactions.errFy.toExponential(1)}, ${ana3.reactions.errFz.toExponential(1)})`);

console.log("\n## 7. 反应谱 / 模态分析扩展接口（GB 50011 α(T) + FrameLab.setModalSpectrum）");
const spCfg = OR.defaultConfig({ seismicIntensity: "7", siteClass: "II", seismicGroup: "2", tg: 0.40, dampingRatio: 0.05 });
check("GB 50011 §5.1.5 反应谱 α(T) 在平台段(0.1~Tg)等于 αmax=0.08 且长周期平滑衰减",
  Math.abs(OR.codeSpectrumAlpha(0, spCfg) - 0.036) < 1e-6 &&
  Math.abs(OR.codeSpectrumAlpha(0.25, spCfg) - 0.08) < 1e-6 &&
  OR.codeSpectrumAlpha(1.0, spCfg) < 0.08 && OR.codeSpectrumAlpha(1.0, spCfg) > 0.03,
  `α(0)=${OR.codeSpectrumAlpha(0, spCfg).toFixed(4)}, α(0.25)=${OR.codeSpectrumAlpha(0.25, spCfg).toFixed(4)}, α(1.0)=${OR.codeSpectrumAlpha(1.0, spCfg).toFixed(4)}`);

const mockSpectrum = {
  source: "MockCQC",
  modes: [
    { mode: 1, T: 0.520, uxFactor: 0.96, uyFactor: 0.02, rzFactor: 0.02, massPartX: 78.5, massPartY: 0.5, massPartRz: 0.4 },
    { mode: 2, T: 0.374, uxFactor: 0.04, uyFactor: 0.06, rzFactor: 0.90, massPartX: 1.2, massPartY: 1.0, massPartRz: 86.0 },
    { mode: 3, T: 0.185, uxFactor: 0.92, uyFactor: 0.04, rzFactor: 0.04, massPartX: 16.8, massPartY: 0.2, massPartRz: 0.5 },
  ],
  directions: {
    Ex: {
      label: "Ex (CQC 0°)", angleDeg: 0, eccSign: 0, baseShear: 68.4, overturnM: 342.0, effMassRatio: 96.5,
      stories: [
        { story: 1, shear: 68.4, overturnM: 342.0, maxDispMm: 3.1, avgDispMm: 2.9, dispNodeId: 3, driftMm: 3.1, avgDriftMm: 2.9, driftNodeId: 3, dispRatio: 1.07 },
        { story: 2, shear: 41.2, overturnM: 148.3, maxDispMm: 5.8, avgDispMm: 5.3, dispNodeId: 5, driftMm: 2.7, avgDriftMm: 2.4, driftNodeId: 5, dispRatio: 1.09 }
      ]
    },
    "Ex+": {
      label: "Ex+ (偶然偏心+5%)", angleDeg: 0, eccSign: 1, baseShear: 71.2, overturnM: 356.0, effMassRatio: 96.5,
      stories: [
        { story: 1, shear: 71.2, overturnM: 356.0, maxDispMm: 3.4, avgDispMm: 3.0, dispNodeId: 3, driftMm: 3.4, avgDriftMm: 3.0, driftNodeId: 3, dispRatio: 1.13 },
        { story: 2, shear: 43.0, overturnM: 154.8, maxDispMm: 6.3, avgDispMm: 5.5, dispNodeId: 5, driftMm: 2.9, avgDriftMm: 2.5, driftNodeId: 5, dispRatio: 1.15 }
      ]
    }
  }
};
const repSpec = window.FrameLab.setModalSpectrum(mockSpectrum);
check("注入反应谱数据后自动升级为 14 项指标（含有效质量系数 ≥90% 与真周期比 Tt/T1）",
  repSpec && repSpec.modal.connected && repSpec.items.length === 14 &&
  Math.abs(repSpec.modal.periodRatio - (0.374 / 0.520)) < 1e-4 &&
  repSpec.modal.cumMassX > 90 && repSpec.modal.effMassOk === true,
  `Tt/T1=${repSpec.modal.periodRatio.toFixed(3)}, ΣMX=${repSpec.modal.cumMassX.toFixed(1)}%, items=${repSpec.items.length}`);

const specDetailHtml = getEl("calcBody").innerHTML;
check("注入反应谱后第4/5/7章自动渲染振型明细表、CQC方向位移表与基底剪力子表",
  specDetailHtml.includes("MockCQC") && specDetailHtml.includes("累计有效质量参与系数") &&
  specDetailHtml.includes("Ex (CQC 0°)") && specDetailHtml.includes("Ex+ (偶然偏心+5%)") &&
  !specDetailHtml.includes("反应谱 / 模态扩展接口已就绪"),
  `specHtmlLen=${specDetailHtml.length}`);

window.FrameLab.clearModalSpectrum();
const repCleared = app.getOverallRes();
check("清空反应谱数据后平滑回退为 13 项静力/瑞利模式", repCleared && !repCleared.modal.connected && repCleared.items.length === 13);

console.log("\n## 8. 3D 偶然偏心 Ey+/Ey- 扭转位移比轴向与工况过滤回归验证");
{
  // 构造 3D 2 层收进偏心框架（1F 4柱、2F 仅单侧2柱），并注入 Ey+/Ey- 与 ULS 组合，验证不会误按 X 向求位移比或受 D/ULS 污染
  const m3 = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 6, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 3, x: 0, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 4, x: 6, y: 5, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 5, x: 0, y: 0, z: 4, bc: {} }, { id: 6, x: 6, y: 0, z: 4, bc: {} },
      { id: 7, x: 0, y: 5, z: 4, bc: {} }, { id: 8, x: 6, y: 5, z: 4, bc: {} },
      { id: 9, x: 0, y: 0, z: 7.6, bc: {} }, { id: 10, x: 6, y: 0, z: 7.6, bc: {} }
    ],
    members: [
      { id: 1, a: 1, b: 5, type: "col" }, { id: 2, a: 2, b: 6, type: "col" },
      { id: 3, a: 3, b: 7, type: "col" }, { id: 4, a: 4, b: 8, type: "col" },
      { id: 5, a: 5, b: 9, type: "col" }, { id: 6, a: 6, b: 10, type: "col" },
      { id: 7, a: 5, b: 6, type: "beam" }, { id: 8, a: 7, b: 8, type: "beam" },
      { id: 9, a: 5, b: 7, type: "beam" }, { id: 10, a: 6, b: 8, type: "beam" },
      { id: 11, a: 9, b: 10, type: "beam" }
    ],
    areas: []
  };
  const idx3 = {};
  m3.nodes.forEach((n, i) => { idx3[n.id] = i; });
  const all3 = m3.nodes.map(n => [n.x, n.y, n.z]);
  function makeAna3(dispFn) {
    const u = new Float64Array(m3.nodes.length * 6);
    m3.nodes.forEach((n, i) => {
      const d = dispFn(n);
      u[6 * i] = d[0] || 0; u[6 * i + 1] = d[1] || 0; u[6 * i + 2] = d[2] || 0;
    });
    return { ok: true, all: all3, idx: idx3, u };
  }
  // Ey+ 为纯 Y 向地震 + 轻微扭转：X 向正负对称抵消（均值≈0），Y 向平均位移 3.5mm / 7.0mm
  const anaD3 = makeAna3(n => n.z === 0 ? [0, 0, 0] : [n.x === 0 ? 0.0001 : 0.00004, 0, -0.001]);
  const anaEyPlus = makeAna3(n => {
    if (n.z === 0) return [0, 0, 0];
    if (n.z < 5) return [n.y === 0 ? 0.0012 : -0.00118, n.x === 0 ? -0.0042 : -0.0028, 0];
    return [n.x === 0 ? 0.0021 : -0.00209, n.x === 0 ? -0.0082 : -0.0062, 0];
  });
  const lc3 = window.FrameLoadCases.createEmptyStore();
  lc3.D.memLoads[7] = [{ type: "udl", q: -15 }];
  const mm3 = {}, ms3 = {};
  m3.members.forEach(m => { mm3[m.id] = { label: "C30", E: 3e7, nu: 0.2 }; ms3[m.id] = { type: "rect", b: 0.4, h: 0.4 }; });
  const combos3 = [
    { id: "U32", name: "基本32: 1.3D +0.65L -1.4Ey+", category: "ULS", enabled: true, seismic: true, factors: { D: 1.3, "Ey+": -1.4 }, formula: "1.3D -1.4Ey+" },
    { id: "K1", name: "标准1: 1.0D", category: "SLS-k", enabled: true, seismic: false, factors: { D: 1.0 }, formula: "1.0D" }
  ];
  const rep3 = OR.evaluate({
    model: m3, dim: "3d", ana: anaEyPlus,
    caseAnas: { D: anaD3, "Ey+": anaEyPlus },
    loadCaseStore: lc3, combos: combos3,
    memMat: mm3, memSec: ms3, overallCfg: OR.defaultConfig()
  });
  check("3D Ey+ 不会误按 X 向求位移比（不出现 100+ 爆炸值），且不被 D / ULS 基本组合污染",
    rep3 && rep3.keyMetrics.maxDispRatio > 1.05 && rep3.keyMetrics.maxDispRatio < 1.35 &&
    !String(rep3.items[2].calcText).includes("基本32") && !String(rep3.items[0].calcText).includes("基本32"),
    `maxDispRatio=${rep3.keyMetrics.maxDispRatio.toFixed(3)}, item3=${rep3.items[2].calcText}`);
  const html3 = OR.renderHtml(rep3, { reportMode: "detail", isLight: true, forPrint: false });
  check("第5章逐层包络表标明扭转位移比算法及控制工况且纯竖向工况不误报扭转位移比",
    html3.includes("最大扭转位移比（规定水平力法") && html3.includes("不计扭转位移比"),
    `stories=${rep3.stories.map(s => s.story + "F:" + s.dispRatio.toFixed(2) + "(" + s.dispRatioCase + ")").join(",")}`);

  // 检验总信息 dispRatioMethod 在 prescribed (规定水平力法默认) 与 cqc (CQC直接位移法) 间无缝切换
  const mockDualSpec = {
    source: "MockDual", method: "CQC", dispRatioMethod: "prescribed",
    modes: [{ mode: 1, T: 0.45, uxFactor: 0.02, uyFactor: 0.93, rzFactor: 0.05, massPartX: 2, massPartY: 92, massPartRz: 5 }],
    directions: {
      "Ey+": {
        label: "Ey+ (偶然偏心+5%)", angleDeg: 90, eccSign: 1, baseShear: 380, overturnM: 3500, effMassRatio: 92,
        stories: [
          { story: 1, shear: 380, shearRaw: 380, overturnM: 3500, maxDispMm: 3.5, avgDispMm: 2.45, dispNodeId: 8, driftMm: 3.5, avgDriftMm: 2.45, driftNodeId: 8, dispRatio: 1.348, driftRatio: 1.348, dispRatioPrescribed: 1.348, driftRatioPrescribed: 1.348, dispRatioCQC: 1.436, driftRatioCQC: 1.436 },
          { story: 2, shear: 320, shearRaw: 320, overturnM: 2000, maxDispMm: 7.2, avgDispMm: 6.0, dispNodeId: 10, driftMm: 3.7, avgDriftMm: 3.2, driftNodeId: 10, dispRatio: 1.144, driftRatio: 1.089, dispRatioPrescribed: 1.144, driftRatioPrescribed: 1.089, dispRatioCQC: 1.204, driftRatioCQC: 1.155 }
        ]
      }
    }
  };
  const repPres = OR.evaluate({
    model: m3, dim: "3d", ana: anaEyPlus, caseAnas: { D: anaD3 },
    loadCaseStore: lc3, combos: combos3, memMat: mm3, memSec: ms3,
    modalSpectrum: mockDualSpec, overallCfg: OR.defaultConfig({ dispRatioMethod: "prescribed" })
  });
  const repCqc = OR.evaluate({
    model: m3, dim: "3d", ana: anaEyPlus, caseAnas: { D: anaD3 },
    loadCaseStore: lc3, combos: combos3, memMat: mm3, memSec: ms3,
    modalSpectrum: mockDualSpec, overallCfg: OR.defaultConfig({ dispRatioMethod: "cqc" })
  });
  check("总信息默认启用规定水平力法 (1.348) 且可即时切换 CQC 直接位移法 (1.436)",
    OR.defaultConfig().dispRatioMethod === "prescribed" &&
    Math.abs(repPres.keyMetrics.maxDispRatio - 1.348) < 1e-4 &&
    Math.abs(repCqc.keyMetrics.maxDispRatio - 1.436) < 1e-4 &&
    repPres.items[2].note.includes("规定水平力法") && repCqc.items[2].note.includes("CQC/SRSS直接位移法"),
    `pres=${repPres.keyMetrics.maxDispRatio.toFixed(3)}, cqc=${repCqc.keyMetrics.maxDispRatio.toFixed(3)}`);
}

console.log("\nRESULT: " + (nFail === 0 ? "ALL PASS" : nFail + " FAILED"));
if (nFail > 0) { process.exit(1); }
