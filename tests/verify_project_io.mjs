/* FrameLab 工程拆分存储（主模型 JSON + 同名结果文件夹）与风荷载持久化端到端验证
 * 运行：node tests/verify_project_io.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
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

const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const i18nSrc = fs.readFileSync(path.join(ROOT, "i18n.js"), "utf8");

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

function makeEl(id, tag = "div") {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  const el = {
    id, tagName: tag.toUpperCase(),
    value: "", checked: false, textContent: "", _innerHTML: "", title: "",
    style: {}, dataset: {},
    width: 900, height: 600, clientWidth: 900, clientHeight: 600,
    parentNode: null,
    get children() { return children; },
    get innerHTML() { return el._innerHTML; },
    set innerHTML(v) { el._innerHTML = String(v || ""); children.length = 0; },
    classList: {
      add(...cs) { cs.forEach((c) => classes.add(c)); },
      remove(...cs) { cs.forEach((c) => classes.delete(c)); },
      toggle(c, f) { if (f === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (f) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); }
    },
    get className() { return Array.from(classes).join(" "); },
    set className(v) { classes.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    addEventListener(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
    removeEventListener(ev, fn) { const arr = listeners.get(ev); if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); } },
    dispatchEvent(ev) {
      const arr = listeners.get(ev.type) || [];
      arr.forEach((fn) => fn.call(el, ev));
      return true;
    },
    click() { el.dispatchEvent({ type: "click", target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} }); },
    appendChild(ch) { if (ch) { ch.parentNode = el; children.push(ch); } return ch; },
    remove() { if (el.parentNode) { const i = el.parentNode.children.indexOf(el); if (i >= 0) el.parentNode.children.splice(i, 1); el.parentNode = null; } },
    getContext() { return makeCtx(); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600 }; },
    getElementsByTagName(t) {
      const T = t.toUpperCase();
      const out = [];
      (function walk(node) {
        for (const c of node.children || []) {
          if (c.tagName === T) out.push(c);
          walk(c);
        }
      })(el);
      return out;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    focus() {}, select() {}, removeAttribute() {}
  };
  return el;
}

const els = new Map();
function getEl(id, tag) {
  if (!els.has(id)) els.set(id, makeEl(id, tag || "div"));
  return els.get(id);
}

// 预创建关键控件
[
  ["cv", "canvas"], ["cv1", "canvas"], ["cv2", "canvas"], ["cv3", "canvas"], ["cvwrap", "div"],
  ["docTabs", "div"], ["mainMenu", "nav"], ["ribbonBar", "div"], ["viewseg", "div"], ["dimseg", "div"],
  ["showIds", "input"], ["showLoads", "input"], ["showLoadVals", "input"], ["showMat", "input"], ["showSec", "input"],
  ["showAreaMesh", "input"], ["areaShrink", "input"], ["cut-snap", "input"], ["f-axial", "input"], ["f-moment", "input"],
  ["f-shear", "input"], ["f-vals", "input"], ["f-extreme", "input"], ["f-areacloud", "input"], ["f-shellbeam", "input"],
  ["f-shellcol", "input"], ["f-cuts", "input"], ["showShellBeam", "input"], ["showShellCol", "input"],
  ["in-bays", "input"], ["in-stories", "input"], ["in-W", "input"], ["in-h", "input"], ["in-NSUB", "input"], ["in-AMESH", "input"],
  ["mag", "input"], ["v-mag", "span"], ["dscale", "input"], ["v-dscale", "span"], ["lscale", "input"], ["v-lscale", "span"],
  ["cloud-var", "select"], ["cloud-dvar", "select"], ["cut-var", "select"], ["st-pos", "input"],
  ["unit-len", "select"], ["unit-force", "select"], ["ds-steel", "select"], ["ds-conc", "select"],
  ["wind-w0", "input"], ["wind-rough", "select"], ["wind-mus", "input"], ["btn-gen-wind", "button"],
  ["btnSave", "button"], ["btnSaveAs", "button"], ["btnOpen", "button"], ["btnTheme", "button"],
  ["fileInput", "input"], ["dirInput", "input"], ["osFileInput", "input"],
  ["projIoModal", "div"], ["projIoTitle", "span"], ["projIoBody", "div"], ["projIoClose", "button"], ["projToast", "div"],
  ["btn-os-import", "button"], ["btn-os-demo-py", "button"], ["btn-os-demo-tcl", "button"],
  ["btn-design-run", "button"], ["btn-design-full", "button"], ["designSummary", "div"], ["rs-summary-box", "div"],
  ["calcPane", "div"], ["modebar", "div"], ["mt-key", "select"], ["mt-E", "input"], ["mt-nu", "input"],
  ["rb-grade", "select"], ["rb-fyk", "input"], ["rb-fd", "input"],
  ["nl-apply", "button"], ["nl-clear", "button"], ["ml-type", "select"], ["ml-apply", "button"], ["ml-clear", "button"],
  ["al-apply", "button"], ["al-clear", "button"], ["fitview", "button"]
].forEach(([id, tag]) => getEl(id, tag));

// 从 HTML 捕获所有带 id 的元素（避免漏掉某些按钮或表单项）
for (const m of html.matchAll(/<([a-zA-Z0-9]+)\b[^>]*\bid="([^"]+)"/g)) {
  getEl(m[2], m[1]);
}
getEl("calcPane").classList.add("hidden");
getEl("projIoModal").classList.add("hidden");
getEl("projToast").classList.add("hidden");

const docBody = makeEl("__body", "body");
const winListeners = new Map();
const documentObj = {
  body: docBody,
  documentElement: makeEl("__html", "html"),
  getElementById(id) { return els.get(id) || null; },
  createElement(t) { return makeEl("_dyn_" + Math.random().toString(36).slice(2, 7), t); },
  createTextNode(s) { return { nodeType: 3, textContent: String(s || "") }; },
  querySelector() { return null; },
  querySelectorAll() { return []; },
  addEventListener() {},
  removeEventListener() {}
};

globalThis.window = globalThis;
globalThis.document = documentObj;
globalThis.location = { protocol: "http:", origin: "http://127.0.0.1:8007", href: "http://127.0.0.1:8007/index.html" };
globalThis.devicePixelRatio = 1;
globalThis.localStorage = { _m: new Map(), getItem(k) { return this._m.get(k) || null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); } };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.alert = (m) => { globalThis.__lastAlert = String(m); };
globalThis.confirm = () => true;
globalThis.prompt = (_m, d) => d;
globalThis.addEventListener = (ev, fn) => { if (!winListeners.has(ev)) winListeners.set(ev, []); winListeners.get(ev).push(fn); };
globalThis.removeEventListener = () => {};

// 1. 静态检查
console.log("## 1. 界面元素与脚本引入静态检查");
check("index.html 加载 project_io.js", /<script src="project_io\.js"><\/script>/.test(html));
check("顶部栏包含 #btnSaveAs 与 #dirInput (webkitdirectory)", html.includes('id="btnSaveAs"') && html.includes('id="dirInput"') && html.includes("webkitdirectory"));
check("包含 #projIoModal 工程弹窗与 #projToast 提示条", html.includes('id="projIoModal"') && html.includes('id="projToast"'));
check("fileInput 接受 .zip 与 .json", /id="fileInput"[^>]*\.zip/.test(html));

// 2. 加载脚本并启动页面主脚本
new Function(i18nSrc)();
for (const mod of [
  "load_cases.js", "project_io.js", "column_pmm.js", "steel_toolbox.js",
  "design.js", "overall_report.js", "calcbook.js", "toolbox.js",
  "solver.js", "response_spectrum.js", "yjk_model.js", "model_check.js",
  "rebar_plan.js", "yjk_ui.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"
]) {
  require(path.join(ROOT, mod));
}
// 提取 index.html 内联主脚本
const inlineMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainScript = inlineMatches.sort((a, b) => b[1].length - a[1].length)[0][1];
new Function(mainScript)();

const FL = globalThis.FrameLab;
const PIO = globalThis.FrameProjectIO;
check("window.FrameLab 与 window.FrameProjectIO 均已就绪", !!(FL && PIO && FL.buildProjectBundle && FL.applyProjectBundle));

// 3. YJK 模式自动风荷载持久化与重编译保留测试
console.log("\n## 2. YJK 模式自动风荷载持久化与重编译不丢失");
const samplePath = path.join(ROOT, "example", "framelab-2026-12-10T08-33-47.json");
const sampleSnap = JSON.parse(fs.readFileSync(samplePath, "utf8"));
FL.openDoc("办公楼A", sampleSnap);
check("成功载入 4 层 YJK 示例工程", FL.yjk.isActive() && FL.state().model.nodes.length === 51);

FL.state().overallCfg.windW0 = 0.50;
FL.state().overallCfg.windRoughness = "C";
FL.state().overallCfg.windShapeCoef = 1.4;
FL.setAutoLoads({ wind: true });

let st1 = FL.state();
const wxBefore = Object.keys(st1.loadCaseStore.Wx.nodeLoads || {}).length;
const wyBefore = Object.keys(st1.loadCaseStore.Wy.nodeLoads || {}).length;
check("点击生成风载后 Wx/Wy 节点风载生成且写入 yjkProject.windAutoCfg",
  wxBefore === 12 && wyBefore === 13 &&
  st1.D.autoWindMeta && st1.D.autoWindMeta.w0 === 0.50 &&
  FL.yjk.getProject().windAutoCfg && FL.yjk.getProject().windAutoCfg.enabled === true &&
  FL.yjk.getProject().windAutoCfg.w0 === 0.50 && FL.yjk.getProject().windAutoCfg.roughness === "C",
  `Wx=${wxBefore}, Wy=${wyBefore}`
);

// 模拟 YJK 模型重新编译（之前这会直接清空 Wx/Wy！）
FL.yjk.compile({ sync: true });
st1 = FL.state();
const wxAfterCompile = Object.keys(st1.loadCaseStore.Wx.nodeLoads || {}).length;
const wyAfterCompile = Object.keys(st1.loadCaseStore.Wy.nodeLoads || {}).length;
check("YJK 重新编译后自动风荷载 Wx/Wy 完整保留且未清空",
  wxAfterCompile === 12 && wyAfterCompile === 13 &&
  st1.D.autoWindMeta && st1.D.autoWindMeta.w0 === 0.50 && st1.D.autoWindMeta.roughness === "C",
  `Wx=${wxAfterCompile}, Wy=${wyAfterCompile}`
);

// 4. 运行全流程（静力 + 反应谱 + 配筋设计 + 综合指标）并拆分落盘
console.log("\n## 3. 全流程计算 + 拆分保存（<名>.json + <名>/ 纯 JSON 结果目录）");
const rs1 = FL.runResponseSpectrum({ silent: true, keepView: true });
const des1 = FL.runDesign();
const ov1 = FL.overallReport();
check("反应谱、配筋设计与综合指标计算均成功",
  !!(rs1 && rs1.ok && des1 && des1.total > 0 && ov1 && ov1.itemStats && ov1.itemStats.total > 0),
  `T1=${rs1.summary.T1.toFixed(3)}s, members=${des1.total}, overallItems=${ov1.itemStats.total}`
);

const origAna = FL.state().ana;
const origEl0 = origAna.elems[0];
const origDispMid = globalThis.FrameSolver.evalElemDisp(origAna, origEl0, origEl0.Lsub * 0.5);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "framelab-pio-"));
const bundle = FL.buildProjectBundle("办公楼测试A");
const saveRes = PIO.saveBundleToNodeFs(tmpRoot, bundle);

const jsonPath = path.join(tmpRoot, "办公楼测试A.json");
const resDir = path.join(tmpRoot, "办公楼测试A");
check("磁盘生成轻量化主 JSON（<300 KB）与瘦身后的同名结果文件夹（<8 MB）",
  fs.existsSync(jsonPath) && fs.existsSync(path.join(resDir, "manifest.json")) &&
  bundle.summary.mainBytes < 300 * 1024 && bundle.summary.resultBytes < 8 * 1024 * 1024,
  `main=${PIO.formatBytes(bundle.summary.mainBytes)}, results=${PIO.formatBytes(bundle.summary.resultBytes)}, files=${bundle.summary.fileCount}`
);
check("结果文件夹拆分为 static/*.json + spectrum.json + design.json + overall.json",
  fs.existsSync(path.join(resDir, "static", "D.json")) &&
  fs.existsSync(path.join(resDir, "static", "L.json")) &&
  fs.existsSync(path.join(resDir, "static", "Wx.json")) &&
  fs.existsSync(path.join(resDir, "static", "Wy.json")) &&
  !fs.existsSync(path.join(resDir, "static", "Ex.json")) && // 不与 spectrum.json 重复存储
  fs.existsSync(path.join(resDir, "spectrum.json")) &&
  fs.existsSync(path.join(resDir, "design.json")) &&
  fs.existsSync(path.join(resDir, "overall.json")),
  `staticCases=${bundle.summary.staticCases.join(",")}`
);

const staticDJson = JSON.parse(fs.readFileSync(path.join(resDir, "static", "D.json"), "utf8"));
check("静力结果已瘦身（无 byMember / 无 kl / 无 klRaw / 无 Rt）",
  staticDJson.byMember === undefined &&
  staticDJson.elems[0].kl === undefined &&
  staticDJson.elems[0].klRaw === undefined &&
  staticDJson.elems[0].Rt === undefined &&
  Array.isArray(staticDJson.elems[0].forces) && staticDJson.elems[0].forces.length > 0
);

// 5. 切回空白文档，再从磁盘读取还原，验证零重算且数值完全一致
console.log("\n## 4. 从磁盘同名文件夹读取并还原（免重算 + 精度一致 + 多端载体）");
FL.newDoc();
check("新建空白文档后原设计与反应谱已彻底清空无残留",
  FL.designResult() === null && FL.getResponseSpectrum() === null
);

const loadedFromDisk = PIO.loadBundleFromNodeFs(jsonPath);
check("磁盘读取四层指纹校验全部通过并识别 4 个结果模块",
  loadedFromDisk.status.found === true &&
  loadedFromDisk.status.restoredModules.length === 4 &&
  loadedFromDisk.status.staleModules.length === 0,
  `restored=${loadedFromDisk.status.restoredModules.join(",")}`
);

FL.applyProjectBundle(loadedFromDisk, "办公楼测试A");
const st2 = FL.state();
const rs2 = FL.getResponseSpectrum();
const des2 = FL.designResult();
const ov2 = FL.overallReport();
const dispMid2 = globalThis.FrameSolver.evalElemDisp(st2.ana, st2.ana.elems[0], st2.ana.elems[0].Lsub * 0.5);
const dispErr = Math.hypot(dispMid2[0] - origDispMid[0], dispMid2[1] - origDispMid[1], dispMid2[2] - origDispMid[2]);

check("恢复后风荷载工况 Wx/Wy 及总信息风载参数/自动风荷载开关完整还原",
  Object.keys(st2.loadCaseStore.Wx.nodeLoads).length === 12 &&
  Object.keys(st2.loadCaseStore.Wy.nodeLoads).length === 13 &&
  Math.abs(Number(st2.overallCfg.windW0) - 0.5) < 1e-6 &&
  st2.overallCfg.windRoughness === "C" &&
  Math.abs(Number(st2.overallCfg.windShapeCoef) - 1.4) < 1e-6 &&
  st2.D.autoLoads && st2.D.autoLoads.wind === true &&
  getEl("chk-auto-wind").checked === true
);
check("恢复后静力位移解析插值 evalElemDisp 与原结果误差 < 1e-12 且 byMember 已重建",
  dispErr < 1e-12 && st2.ana.byMember && Object.keys(st2.ana.byMember).length === st2.model.members.length,
  `dispErr=${dispErr.toExponential(2)}`
);
check("恢复后反应谱 T1 与设计/综合指标与原结果完全一致",
  rs2 && Math.abs(rs2.summary.T1 - rs1.summary.T1) < 1e-9 &&
  des2 && des2.total === des1.total && Math.abs(des2.concVol - des1.concVol) < 1e-9 &&
  ov2 && ov2.itemStats.total === ov1.itemStats.total
);
const mode1 = FL.previewMode(1);
check("恢复后可按需从 _unitModeFast 懒构造振型预览 M1", !!(mode1 && mode1.T > 0 && FL.state().ana && FL.state().ana.ok));

// 6. ZIP 工程包往返（file:// 场景）
console.log("\n## 5. .framelab.zip 工程包与 webkitdirectory FileList 往返（file:// 降级场景）");
const zipBytes = PIO.encodeBundleToZip(bundle);
const zipDecoded = await PIO.decodeZipToProjects(zipBytes);
check("ZIP 解包识别出 1 个含结果工程", zipDecoded.projects.length === 1 && zipDecoded.projects[0].hasResults);
const zipParsed = zipDecoded.extractProject(zipDecoded.projects[0]);
check("ZIP 提取后四模块全部校验通过",
  zipParsed.status.restoredModules.length === 4 &&
  Math.abs(zipParsed.results.rsRes.summary.T1 - rs1.summary.T1) < 1e-9
);

// 模拟 webkitdirectory FileList
const fakeFileList = [];
function addFakeFile(relPath, fullPath) {
  const txt = fs.readFileSync(fullPath, "utf8");
  fakeFileList.push({
    name: path.basename(fullPath),
    webkitRelativePath: "MyProjects/" + relPath,
    text: () => Promise.resolve(txt)
  });
}
addFakeFile("办公楼测试A.json", jsonPath);
(function walkDir(dir, prefix) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    const rel = prefix + "/" + ent.name;
    if (ent.isDirectory()) walkDir(full, rel);
    else addFakeFile(rel, full);
  }
})(resDir, "办公楼测试A");

const flScan = PIO.scanFileList(fakeFileList);
check("webkitdirectory 扫描识别出工程与同名结果目录",
  flScan.projects.length === 1 && flScan.projects[0].name === "办公楼测试A" && flScan.projects[0].hasResults
);
const flParsed = await PIO.loadBundleFromFileList(flScan, flScan.projects[0]);
check("webkitdirectory 载入成功恢复全部 4 个结果模块", flParsed.status.restoredModules.length === 4);

// 7. 四层输入指纹过期/部分过期检验
console.log("\n## 6. 四层指纹一致性校验（防旧结果张冠李戴）");
const snapDesignChanged = JSON.parse(bundle.mainText);
snapDesignChanged.D.designSteel = "GB50017-2003";
const pDesStale = PIO.parseProjectBundle(snapDesignChanged, bundle.resultFiles);
check("仅改设计规范：静力与反应谱仍有效复用，仅设计与综合指标标脏",
  pDesStale.status.restoredModules.includes("static") &&
  pDesStale.status.restoredModules.includes("spectrum") &&
  pDesStale.status.staleModules.includes("design") &&
  pDesStale.results.designRes === null
);

const snapSpecChanged = JSON.parse(bundle.mainText);
snapSpecChanged.D.overallCfg.tg = 0.65;
const pSpecStale = PIO.parseProjectBundle(snapSpecChanged, bundle.resultFiles);
check("仅改反应谱 Tg：静力仍有效复用，反应谱与设计标脏",
  pSpecStale.status.restoredModules.includes("static") &&
  pSpecStale.status.staleModules.includes("spectrum") &&
  pSpecStale.status.staleModules.includes("design")
);

const snapLoadChanged = JSON.parse(bundle.mainText);
snapLoadChanged.loadCaseStore.D.nodeLoads["1"] = { fx: 0, fy: 0, fz: -999, mx: 0, my: 0, mz: 0 };
const pLoadStale = PIO.parseProjectBundle(snapLoadChanged, bundle.resultFiles);
check("修改荷载后：所有旧结果全部拒绝载入并给出过期提示",
  pLoadStale.results === null && pLoadStale.status.staleModules.length === 4 && pLoadStale.status.warnings.length > 0
);

// 8. 多标签页切换保留内存结果
console.log("\n## 7. 多标签页切换保留已算结果");
const docList = FL.listDocs();
const activeBefore = docList.find((d) => d.active);
const otherDoc = docList.find((d) => !d.active);
FL.switchDoc(otherDoc.id);
FL.switchDoc(activeBefore.id);
check("切到其他标签页再切回后，反应谱与设计结果均完整保留无需重算",
  FL.getResponseSpectrum() && Math.abs(FL.getResponseSpectrum().summary.T1 - rs1.summary.T1) < 1e-9 &&
  FL.designResult() && FL.designResult().total === des1.total
);

// 9. xara_server.py 本地桥接服务 HTTP 联调测试
console.log("\n## 8. xara_server.py 本地桥接工程读写接口联调");
const srvTmp = fs.mkdtempSync(path.join(os.tmpdir(), "framelab-srv-"));
const port = 18097;
const pyBin = fs.existsSync(path.join(ROOT, ".venv", "Scripts", "python.exe"))
  ? path.join(ROOT, ".venv", "Scripts", "python.exe")
  : "python";
const srvProc = spawn(pyBin, [path.join(ROOT, "xara_server.py"), "--port", String(port), "--dir", srvTmp], {
  stdio: ["ignore", "pipe", "pipe"]
});
const baseUrl = "http://127.0.0.1:" + port;
let srvReady = false;
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 150));
  try {
    const r = await fetch(baseUrl + "/api/health");
    if (r.ok) {
      const j = await r.json();
      if (j.ok && j.projects_api) { srvReady = true; break; }
    }
  } catch (e) {}
}
check("xara_server.py 启动且 /api/health 报告 projects_api=true", srvReady);
if (srvReady) {
  const srvSave = await PIO.saveBundleToServer(baseUrl, bundle);
  check("POST /api/project/save 在服务端 projects/ 写出 .json 与同名结果目录",
    srvSave.ok && fs.existsSync(path.join(srvTmp, "projects", "办公楼测试A.json")) &&
    fs.existsSync(path.join(srvTmp, "projects", "办公楼测试A", "manifest.json")),
    `fileCount=${srvSave.fileCount}`
  );
  const srvList = await PIO.listServerProjects(baseUrl);
  check("GET /api/projects 列出已保存工程及结果模块标签",
    srvList.ok && srvList.projects.length === 1 &&
    srvList.projects[0].name === "办公楼测试A" && srvList.projects[0].hasResults &&
    srvList.projects[0].modules.length === 4
  );
  const srvLoaded = await PIO.loadBundleFromServer(baseUrl, "办公楼测试A");
  check("GET /api/project/load 完整读回主模型与 4 个结果模块",
    srvLoaded.status.restoredModules.length === 4 &&
    Math.abs(srvLoaded.results.rsRes.summary.T1 - rs1.summary.T1) < 1e-9
  );
  // 防目录穿越安全测试
  const badResp = await fetch(baseUrl + "/api/project/load?name=..%2Fsecret");
  check("非法路径名 (../secret) 被安全拦截", !badResp.ok && (badResp.status === 400 || badResp.status === 403 || badResp.status === 404));
}
try { srvProc.kill(); } catch (e) {}

// 10. headless.js saveProject / loadProject 联调
console.log("\n## 9. headless.js 拆分工程保存与读取");
const HL = require(path.join(ROOT, "headless.js"));
const hlProj = HL.FrameYJK.createDefaultProject();
const hlPack = HL.runPipeline(hlProj, { runSpectrum: true, runDesign: true, runOverall: true, autoWind: { w0: 0.45, roughness: "B", muS: 1.3 } });
const hlDir = fs.mkdtempSync(path.join(os.tmpdir(), "framelab-hl-"));
const hlSaved = hlPack.saveProject(hlDir, "无头测试工程");
const hlLoaded = HL.loadProject(hlSaved.jsonPath);
check("headless.js saveProject + loadProject 完整恢复全部 4 个模块",
  fs.existsSync(hlSaved.jsonPath) &&
  fs.existsSync(path.join(hlDir, "无头测试工程", "manifest.json")) &&
  hlLoaded.status.restoredModules.length === 4
);

// 清理临时目录
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
try { fs.rmSync(srvTmp, { recursive: true, force: true }); } catch (e) {}
try { fs.rmSync(hlDir, { recursive: true, force: true }); } catch (e) {}

console.log("\n========================================");
console.log(`结果：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
