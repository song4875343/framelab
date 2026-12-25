/* 验证：YJK 分层模型支座层平面显示（标准层模式/全楼模式/设计视图）+ 独基列表与柱脚/支座双向联动 + 门刚点击支座不误开柱计算书 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let nPass = 0, nFail = 0;
function check(name, cond, detail = "") {
  if (cond) { nPass++; console.log(`  PASS ${name}${detail ? "  [" + detail + "]" : ""}`); }
  else { nFail++; console.log(`  FAIL ${name}${detail ? "  [" + detail + "]" : ""}`); }
}

const htmlSrc = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const yjkUiSrc = fs.readFileSync(path.join(ROOT, "yjk_ui.js"), "utf8");
const render3dSrc = fs.readFileSync(path.join(ROOT, "render3d.js"), "utf8");
const appIoSrc = fs.readFileSync(path.join(ROOT, "app_io.js"), "utf8");
const proToolsSrc = fs.readFileSync(path.join(ROOT, "pro_tools.js"), "utf8");

console.log("## 1. 静态集成契约核查（index.html / render3d.js / yjk_ui.js / app_io.js / pro_tools.js）");
check("index.html activeStoryMetaAtZ 支持识别支座层 isSupportLayer",
  htmlSrc.includes("function getYjkSupportElevs()") &&
  htmlSrc.includes("isSupportLayer: true") &&
  htmlSrc.includes('name: "支座层"'));
check("index.html storyElevLevels 包含支座标高",
  /function storyElevLevels\(\)[\s\S]{0,600}getYjkSupportElevs\(\)/.test(htmlSrc));
check("index.html handleLeftClick3D 修复门刚点击支座误开柱计算书（hit3.node === null && hit3.member !== null）",
  htmlSrc.includes("D.view === \"design\" && hit3.node === null && hit3.member !== null") &&
  htmlSrc.includes("FrameProTools.syncFoundationSelection(hit3.node)"));
check("index.html 主画布双击支座直接打开独基计算书",
  htmlSrc.includes("FrameProTools.syncFoundationSelection(pkD.node, { openCalc: true })") &&
  htmlSrc.includes("openFoundationForNode: function (nid)"));
check("index.html 暴露工具箱导入回调供 YJK 支座层与配筋简图回填",
  htmlSrc.includes("isToolboxPickMode: function ()") &&
  htmlSrc.includes("finishToolboxPickBySupportNode: function (nid)") &&
  htmlSrc.includes("finishToolboxPickByRebarHit: function (hitR)"));
check("index.html onSelectNode 联动 YJK 支座层与全楼平面标高",
  htmlSrc.includes('FrameYJKUI.setViewTarget("support", "support", { keepSelection: true })') &&
  htmlSrc.includes('FrameYJKUI.setRebarTarget({ kind: "support" })'));
check("render3d.js 设计模式与建模/荷载模式均支持全楼 plan 切至支座层",
  render3dSrc.includes("stSupDesign.isSupportLayer") &&
  render3dSrc.includes("stPlanMeta.isSupportLayer") &&
  (render3dSrc.match(/FrameYJKUI\.drawSupportPlanView/g) || []).length >= 2);
check("app_io.js syncRebarPlanBar 与 applyStoryVal 支持 support:base 选项",
  appIoSrc.includes('val: "support:base"') &&
  appIoSrc.includes('v === "support:base"') &&
  appIoSrc.includes("支座层 / 基础"));
check("yjk_ui.js 暴露 isSupportPlanActive / getSupportLayerInfo / drawSupportPlanView",
  yjkUiSrc.includes("isSupportPlanActive: isSupportPlanActive") &&
  yjkUiSrc.includes("getSupportLayerInfo: getSupportLayerInfo") &&
  yjkUiSrc.includes("drawSupportPlanView: drawSupportPlanView"));
check("yjk_ui.js isPlan2DActive 与 isDesignPlanActive 均保留 wk0 === \"plan\" 并兼容 support",
  /function isDesignPlanActive\(\)[\s\S]{0,260}wk0 === "plan"/.test(yjkUiSrc) &&
  /function isPlan2DActive\(\)[\s\S]{0,260}wk0 === "plan"/.test(yjkUiSrc));
check("pro_tools.js 导出 syncFoundationSelection 与 getLastFoundationRes 且行带 data-fnd-ok",
  proToolsSrc.includes("syncFoundationSelection: syncFoundationSelection") &&
  proToolsSrc.includes("getLastFoundationRes: getLastFoundationRes") &&
  proToolsSrc.includes('data-fnd-ok="'));

console.log("\n## 2. pro_tools.js 独基列表浮窗/停靠双向联动与失败底色保留");
{
  const mkClassList = (init = []) => {
    const s = new Set(init);
    return {
      add: (...ks) => ks.forEach((k) => s.add(k)),
      remove: (...ks) => ks.forEach((k) => s.delete(k)),
      contains: (k) => s.has(k),
      toggle: (k, f) => { if (f === undefined) { if (s.has(k)) s.delete(k); else s.add(k); } else if (f) s.add(k); else s.delete(k); }
    };
  };
  function parseRowsFromHtml(html) {
    const rows = [];
    const re = /<tr\s+([^>]*)>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const attrs = m[1];
      const nidM = attrs.match(/data-fnd-row="([^"]+)"/);
      if (!nidM) continue;
      const okM = attrs.match(/data-fnd-ok="([^"]+)"/);
      const bgM = attrs.match(/background:\s*([^;"]+)/);
      rows.push({
        attrs: { "data-fnd-row": nidM[1], "data-fnd-ok": okM ? okM[1] : "1" },
        style: { background: bgM ? bgM[1].trim() : "" },
        scrolled: false,
        _ev: {},
        getAttribute(k) { return this.attrs[k] ?? null; },
        addEventListener(ev, fn) { (this._ev[ev] ||= []).push(fn); },
        scrollIntoView() { this.scrolled = true; }
      });
    }
    return rows;
  }
  const elements = new Map();
  function mkEl(id) {
    if (elements.has(id)) return elements.get(id);
    const el = {
      id, tagName: "DIV", style: { display: "none" }, classList: mkClassList(),
      _innerHTML: "", _rows: [], _listeners: {},
      set innerHTML(v) {
        this._innerHTML = String(v);
        this._rows = parseRowsFromHtml(this._innerHTML);
      },
      get innerHTML() { return this._innerHTML; },
      querySelector(sel) {
        if (sel.startsWith("#")) return mkEl(sel.slice(1));
        return null;
      },
      querySelectorAll(sel) {
        if (sel === "tr[data-fnd-row]") return this._rows;
        return [];
      },
      addEventListener(ev, fn) { (this._listeners[ev] ||= []).push(fn); },
      getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600, bottom: 600 }; },
      appendChild(ch) { if (ch && ch.id) elements.set(ch.id, ch); return ch; }
    };
    elements.set(id, el);
    return el;
  }
  const fndDockSlot = mkEl("fndDockSlot");
  fndDockSlot.classList.add("hidden");
  const calcPane = mkEl("calcPane");
  calcPane.classList.add("hidden");
  // 不预先注入 fndFloatWin，让 pro_tools.js 的 ensureFoundationFloatWin() 自行创建真实 DOM 与 _applyDockLayout
  const fndFloatBody = mkEl("fndFloatBody");
  const fndFloatHead = mkEl("fndFloatHead");
  const fndWinDock = mkEl("fndWinDock");
  const fndWinMin = mkEl("fndWinMin");
  const fndWinClose = mkEl("fndWinClose");
  const fndDragHint = mkEl("fndDragHint");

  const sandbox = {
    console, Math, Date, JSON, Object, Array, Number, String, Boolean, RegExp, isFinite, isNaN,
    setTimeout, clearTimeout,
    window: null,
    document: {
      body: { appendChild: (ch) => { if (ch && ch.id) {
        if (ch.id === "fndFloatWin") {
          ch.querySelector = (sel) => {
            if (sel === "#fndFloatBody") return fndFloatBody;
            if (sel === "#fndFloatHead") return fndFloatHead;
            if (sel === "#fndWinDock") return fndWinDock;
            if (sel === "#fndWinMin") return fndWinMin;
            if (sel === "#fndWinClose") return fndWinClose;
            if (sel === "#fndDragHint") return fndDragHint;
            return null;
          };
        }
        elements.set(ch.id, ch);
      } return ch; } },
      getElementById: (id) => elements.get(id) || null,
      createElement: () => mkEl("tmp_" + Math.random())
    },
    addEventListener: () => {}
  };
  sandbox.window = sandbox;
  vm.runInNewContext(proToolsSrc, sandbox);
  const PT = sandbox.FrameProTools;
  const getFndWin = () => elements.get("fndFloatWin");

  const model = {
    dim: "2d", is3D: false,
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uz: true, ry: true } },
      { id: 2, x: 18, y: 0, z: 0, bc: { ux: true, uz: true, ry: false } },
      { id: 3, x: 0, y: 0, z: 6, bc: {} }
    ],
    members: [{ id: 1, a: 1, b: 3 }]
  };
  const ana = {
    reactions: {
      byNode: {
        1: { rx: -20, rz: 450, rmy: -120 },
        2: { rx: -15, rz: 380, rmy: 0 }
      }
    }
  };
  let calcOpened = [];
  let selectedByCtx = [];
  const ctx = {
    model, ana, memSec: { 1: { b: 0.4, h: 0.6 } }, state: { dim: "2d" },
    onSelectNode: (nid) => selectedByCtx.push(nid),
    onOpenFoundationCalc: (item) => { calcOpened.push(item.nodeId); calcPane.classList.remove("hidden"); },
    isFoundationCalcOpen: () => !calcPane.classList.contains("hidden")
  };

  // 先测试关闭状态：syncFoundationSelection 不应弹窗
  const closedRes = PT.syncFoundationSelection(1);
  check("独基窗口未打开时 syncFoundationSelection 返回 false 且不弹窗", closedRes === false && !getFndWin());

  // 打开浮窗并反向高亮 N2（显式 dock: false）
  PT.openFoundationModal(ctx, { dock: false });
  const fndFloatWin = getFndWin();
  const r2Hit = PT.syncFoundationSelection(2);
  const floatRows = fndFloatBody.querySelectorAll("tr[data-fnd-row]");
  const row1 = floatRows.find((r) => r.getAttribute("data-fnd-row") === "1");
  const row2 = floatRows.find((r) => r.getAttribute("data-fnd-row") === "2");
  check("浮窗模式下反向点击支座 N2 成功高亮列表对应行并滚动可见",
    r2Hit === true && row2 && row2.style.background.includes("255,159,67") && row2.scrolled === true &&
    row1 && !row1.style.background.includes("255,159,67"),
    `row1Bg=${row1 && row1.style.background}, row2Bg=${row2 && row2.style.background}`);
  check("getLastFoundationRes 返回当前基础计算结果（供支座层平面画虚线轮廓）",
    PT.getLastFoundationRes() && PT.getLastFoundationRes().items.length === 2);

  // 验证默认嵌入模式（不传 opts.dock）、全列内容、窄宽自动简略模式、5 行默认高度与拖拽调高
  let resizeCalls = 0;
  ctx.onResize = () => { resizeCalls++; };
  fndDockSlot.clientWidth = 1100;
  fndDockSlot.parentNode = { clientHeight: 700 };
  const fakeResizer = {
    classList: mkClassList(), offsetHeight: 6, _ev: {},
    addEventListener(ev, fn) { this._ev[ev] = fn; },
    setPointerCapture() {}
  };
  const origDockQS = fndDockSlot.querySelector.bind(fndDockSlot);
  fndDockSlot.querySelector = (sel) => {
    if (sel === ".fnd-dock-resizer") return fakeResizer;
    if (sel === ".fnd-dock-head") return { offsetHeight: 28 };
    if (sel === ".fnd-dock-subbar") return { offsetHeight: 20 };
    if (sel === "thead") return { offsetHeight: 26 };
    if (sel === "tbody tr") return { offsetHeight: 26 };
    return origDockQS(sel);
  };
  fndDockSlot.classList.add("hidden");
  fndFloatWin.style.display = "none";
  PT.openFoundationModal(ctx);
  check("未传 opts.dock 时默认以嵌入式打开（显示 #fndDockSlot、隐藏 #fndFloatWin）",
    !fndDockSlot.classList.contains("hidden") && fndFloatWin.style.display === "none");
  check("嵌入式默认包含全部 12 列（含 fnd-col-opt 可选列）、顶部调高拖条，且参数已并入标题行无独立副行",
    fndDockSlot.innerHTML.includes("fnd-dock-resizer") &&
    !fndDockSlot.innerHTML.includes("fnd-dock-subbar") &&
    fndDockSlot.innerHTML.includes('class="fnd-dock-params"') &&
    fndDockSlot.innerHTML.includes("工况") &&
    fndDockSlot.innerHTML.includes("Fk / Vk") &&
    fndDockSlot.innerHTML.includes("Mx/My(含剪臂)") &&
    fndDockSlot.innerHTML.includes("配筋 X/Y") &&
    fndDockSlot.innerHTML.includes('class="fnd-col-opt"') &&
    !fndDockSlot.classList.contains("fnd-compact"));
  check("嵌入式默认高度按 3 行基础计算 (6+28+26+3*26+2 = 140px)",
    fndDockSlot.style.height === "140px", `height=${fndDockSlot.style.height}`);
  // 模拟窄窗口触发 Resize -> 自动切换简略模式 .fnd-compact
  fndDockSlot.clientWidth = 640;
  fndDockSlot.classList.add("hidden");
  PT.openFoundationModal(ctx);
  check("窄宽时嵌入式自动加上 .fnd-compact 切换为简略列模式",
    fndDockSlot.classList.contains("fnd-compact"));
  // 模拟拖拽调高条：向上拖 80px (140 -> 220px)
  fndDockSlot.getBoundingClientRect = () => ({ height: 140 });
  if (fakeResizer._ev.pointerdown) {
    fakeResizer._ev.pointerdown({ clientY: 500, pointerId: 1, preventDefault() {} });
    fakeResizer._ev.pointermove({ clientY: 420 });
    fakeResizer._ev.pointerup({});
  }
  check("拖拽顶部调高条可实时调整嵌入式高度并通知画布重绘",
    fndDockSlot.style.height === "220px" && fndFloatWin._fndDockHeight === 220 && resizeCalls >= 1,
    `height=${fndDockSlot.style.height}, saved=${fndFloatWin._fndDockHeight}, resizeCalls=${resizeCalls}`);
  // 还原测试状态
  fndDockSlot.clientWidth = 1100;
  fndFloatWin._fndDockHeight = null;

  // 停靠底部：单击只高亮关联、不弹计算书；双击才打开计算书；反向单击支座滚动到当前视野（避开粘性表头）
  calcPane.classList.remove("hidden");
  fndFloatWin._applyDockLayout(true);
  PT.openFoundationModal(ctx, { dock: true, selectedNodeId: 2 });
  const fakeScroller = {
    scrollTop: 0, scrollHeight: 400, clientHeight: 130,
    getBoundingClientRect: () => ({ top: 550, bottom: 680, height: 130 }),
    querySelector: (s) => (s === "thead" ? { getBoundingClientRect: () => ({ height: 26 }) } : null),
    scrollTo: function (o) { this.scrollTop = o.top; }
  };
  const prevQS2 = fndDockSlot.querySelector;
  fndDockSlot.querySelector = (s) => (s === ".fnd-dock-body" ? fakeScroller : prevQS2(s));
  selectedByCtx = []; calcOpened = [];
  const dockRows = fndDockSlot.querySelectorAll("tr[data-fnd-row]");
  const dRow1 = dockRows.find((r) => r.getAttribute("data-fnd-row") === "1");
  // 模拟 N1 位于视口下方：visTop=576, visBot=680, center=628; N1 center=833 -> scrollTop=205
  dRow1.getBoundingClientRect = () => ({ top: 820, bottom: 846, height: 26 });
  const dHit = PT.syncFoundationSelection(1);
  check("嵌入式反向单击支座 N1 仅高亮 N1 行、不强制切换计算书并居中滚动到视口",
    dHit === true && calcOpened.length === 0 && selectedByCtx.length === 0 &&
    dRow1 && dRow1.style.background.includes("255,159,67") && fakeScroller.scrollTop === 205,
    `calcOpened=${calcOpened.join(",")}, scrollTop=${fakeScroller.scrollTop}`);
  // 模拟 N1 被粘性表头遮挡（top=550 < visTop=576）-> 向上回滚避免被 thead 盖住
  fakeScroller.scrollTop = 100;
  dRow1.getBoundingClientRect = () => ({ top: 550, bottom: 576, height: 26 });
  PT.syncFoundationSelection(1);
  check("反向点击被粘性表头遮挡的支座行时自动向上滚回可视区",
    fakeScroller.scrollTop < 100, `scrollTop=${fakeScroller.scrollTop}`);
  fndDockSlot.querySelector = prevQS2;

  // 单击嵌入式行 N2 -> 仅高亮并联动选中支座 N2，不开计算书
  selectedByCtx = []; calcOpened = [];
  const dRow2 = dockRows.find((r) => r.getAttribute("data-fnd-row") === "2");
  if (dRow2 && dRow2._ev.click) {
    dRow2._ev.click.forEach((fn) => fn.call(dRow2, { target: { tagName: "TD" } }));
  }
  check("嵌入式单击基础行 N2 仅高亮支座并联动列表，不打开计算书",
    selectedByCtx.length === 1 && selectedByCtx[0] === 2 && calcOpened.length === 0 &&
    dRow2 && dRow2.style.background.includes("255,159,67"),
    `selected=${JSON.stringify(selectedByCtx)}, calcOpened=${JSON.stringify(calcOpened)}`);

  // 双击嵌入式行 N2 -> 高亮支座并打开 N2 计算书
  selectedByCtx = []; calcOpened = [];
  if (dRow2 && dRow2._ev.dblclick) {
    dRow2._ev.dblclick.forEach((fn) => fn.call(dRow2, { target: { tagName: "TD" } }));
  }
  check("嵌入式双击基础行 N2 高亮支座并打开计算书",
    selectedByCtx.length === 1 && selectedByCtx[0] === 2 && calcOpened.length === 1 && calcOpened[0] === 2,
    `selected=${JSON.stringify(selectedByCtx)}, calcOpened=${JSON.stringify(calcOpened)}`);

  // 显式传 { openCalc: true } 反向打开计算书且不递归调用 onSelectNode
  selectedByCtx = []; calcOpened = [];
  const dOpenHit = PT.syncFoundationSelection(1, { openCalc: true });
  check("显式 openCalc=true 反向切换计算书 N1 且无递归调用 onSelectNode",
    dOpenHit === true && calcOpened.length === 1 && calcOpened[0] === 1 && selectedByCtx.length === 0,
    `calcOpened=${calcOpened.join(",")}, onSelectCalls=${selectedByCtx.length}`);

  // 点击关闭后再反向调用应返回 false
  fndDockSlot.classList.add("hidden");
  fndFloatWin._fndDocked = false;
  fndFloatWin.style.display = "none";
  check("停靠栏关闭后 syncFoundationSelection 返回 false", PT.syncFoundationSelection(1) === false);
}

console.log("\n## 3. YJK 支座层平面绘制与点击联动（含分台阶标高 + 独基虚线轮廓）");
{
  const drawnTexts = [];
  const drawnRects = [];
  const ctx2d = {
    save() {}, restore() {}, setTransform() {}, setLineDash() {}, beginPath() {}, closePath() {},
    moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fill() {}, translate() {}, rotate() {},
    fillRect(x, y, w, h) { drawnRects.push({ x, y, w, h, fill: this.fillStyle }); },
    strokeRect() {},
    fillText(t, x, y) { drawnTexts.push({ t: String(t), x, y, fill: this.fillStyle }); },
    measureText(t) { return { width: String(t).length * 7 }; },
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "", textAlign: "", textBaseline: "", globalAlpha: 1
  };
  const cvEl = {
    width: 800, height: 600,
    parentNode: { getBoundingClientRect: () => ({ width: 800, height: 600 }) },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: () => ctx2d,
    addEventListener(ev, fn) { (this._ev ||= {})[ev] = fn; }
  };
  const yjkEls = new Map([["cv", cvEl], ["wtag0", { textContent: "" }], ["in-planeZ", { value: "" }]]);
  const fndSyncCalls = [];
  const fndSyncOpts = [];
  const sandbox = {
    console, Math, Date, JSON, Object, Array, Number, String, Boolean, RegExp, isFinite, isNaN,
    devicePixelRatio: 1, window: null,
    document: {
      body: { classList: { toggle() {} } },
      getElementById: (id) => yjkEls.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    },
    addEventListener: () => {},
    FrameProTools: {
      syncFoundationSelection: (nid, opts) => { fndSyncCalls.push(nid); fndSyncOpts.push(opts || null); return true; },
      getLastFoundationRes: () => ({
        items: [
          { nodeId: 101, B: 2.2, L: 2.2, H: 0.5, ok: true },
          { nodeId: 102, B: 2.6, L: 2.4, H: 0.6, ok: false }
        ]
      })
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "yjk_model.js"), "utf8"), sandbox);
  vm.runInNewContext(yjkUiSrc, sandbox);
  const YJK = sandbox.FrameYJK;
  const YUI = sandbox.FrameYJKUI;

  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1 });
  const sf = proj.stdFloors[0];
  sf.nodes = []; sf.columns = []; sf.beams = []; sf.walls = []; sf.slabs = []; sf.braces = [];
  const n1 = YJK.findOrAddStdNode(sf, 0, 0);
  const n2 = YJK.findOrAddStdNode(sf, 6, 0);
  YJK.addStdColumn(sf, n1.id, { sec: { type: "rect", b: 0.5, h: 0.5 } });
  YJK.addStdColumn(sf, n2.id, { sec: { type: "rect", b: 0.5, h: 0.5 } });
  proj.storyAssembly = [{ id: "ST1", name: "1F", stdFloorId: sf.id, height: 3.6, baseElev: 0, topElev: 3.6 }];

  const mdl = {
    nodes: [
      { id: 101, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 102, x: 6, y: 0, z: 3.6, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } }, // 分台阶支座
      { id: 103, x: 0, y: 0, z: 3.6, bc: {} }
    ],
    members: [{ id: 1, a: 101, b: 103 }]
  };
  let selNodes = {};
  let pickModeOn = false;
  const pickedSupportIds = [];
  const D = { modelMode: "yjk", dim: "3d", menu: "model", view: "model", winAssign: ["plan", "persp", "secX", "secY"], planeZ: 3.6, displayScale: 1, light: false, showAxes: true };
  YUI.init({
    getD: () => D, isYJKMode: () => true, getProject: () => proj, setProject: () => {},
    getFreeState: () => ({ model: mdl, memSec: { 1: { type: "rect", b: 0.5, h: 0.5 } } }),
    getSelNodes: () => selNodes,
    isToolboxPickMode: () => pickModeOn,
    finishToolboxPickBySupportNode: (nid) => { pickedSupportIds.push(nid); pickModeOn = false; return true; },
    getSelectedCompiledNodes: () => Object.keys(selNodes).filter((k) => selNodes[k]).map((k) => ({ nid: +k, node: mdl.nodes.find((x) => x.id === +k), compileInfo: {} })),
    setCompiledSelection: (hit) => { selNodes = {}; if (hit && hit.nodes) hit.nodes.forEach((id) => { selNodes[id] = true; }); },
    draw: () => { YUI.drawPlanView("cv"); },
    compileYJK: () => {}, updateSliceNav: () => {}
  });

  const supInfo = YUI.getSupportLayerInfo();
  check("getSupportLayerInfo 正确检出全部 2 个支座与分台阶标高",
    supInfo.count === 2 && supInfo.minZ === 0 && supInfo.maxZ === 3.6 && supInfo.isStepped === true,
    `count=${supInfo.count}, minZ=${supInfo.minZ}, maxZ=${supInfo.maxZ}, stepped=${supInfo.isStepped}`);

  YUI.setViewTarget("support", "support");
  check("setViewTarget('support') 激活支座层、同步标高 D.planeZ=0 与主窗标题",
    YUI.isSupportPlanActive() === true && YUI.isPlan2DActive() === true && D.planeZ === 0 &&
    yjkEls.get("wtag0").textContent.includes("支座层"),
    `wtag0=${yjkEls.get("wtag0").textContent}, planeZ=${D.planeZ}`);

  drawnTexts.length = 0;
  selNodes = { 102: true };
  YUI.drawPlanView("cv");
  const allTxt = drawnTexts.map((x) => x.t).join(" | ");
  check("支座层平面绘制节点编号(N101/N102)、刚/铰标识、分台阶 Z=3.60m、独基尺寸与底部角标",
    allTxt.includes("N101 刚") && allTxt.includes("N102 铰") &&
    allTxt.includes("Z=3.60m") && allTxt.includes("2.2×2.2") && allTxt.includes("2.6×2.4 ✘") &&
    allTxt.includes("支座层 (基础平面)") && allTxt.includes("已选 1 项"),
    allTxt.slice(0, 180));
  const hlN102 = drawnTexts.find((x) => x.t.includes("N102"));
  check("已选中支座 N102 使用 #ff6b35 高亮色标注",
    hlN102 && hlN102.fill === "#ff6b35", `fill=${hlN102 && hlN102.fill}`);

  // 测试标准层楼层列表渲染出支座层入口
  const mgrCard = { innerHTML: "", classList: { remove() {}, add() {}, toggle() {} }, querySelectorAll: () => [], querySelector: () => null };
  yjkEls.set("yjkManagerCard", mgrCard);
  YUI.renderManagerPanel();
  check("YJK 楼层管理面板渲染「支座层 (基础)」入口 (data-ysupport=1) 与分台阶标高",
    mgrCard.innerHTML.includes('data-ysupport="1"') && mgrCard.innerHTML.includes("支座层 (基础)") &&
    mgrCard.innerHTML.includes("2 个支座（含分台阶）"));

  // 测试在支座层直接点击画布上的支座节点 N101 -> 选中 N101 并反向触发 syncFoundationSelection(101)
  if (cvEl._ev && cvEl._ev.mousedown) {
    const n101Label = drawnTexts.find((x) => x.t === "N101 刚");
    const clickX = n101Label ? n101Label.x - 14 : 200;
    const clickY = n101Label ? n101Label.y + 4 : 300;
    fndSyncCalls.length = 0;
    cvEl._ev.mousedown({ button: 0, clientX: clickX, clientY: clickY, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    check("支座层点击画布上支座 N101 选中该节点并反向联动独基列表",
      selNodes[101] === true && fndSyncCalls.length === 1 && fndSyncCalls[0] === 101 && !fndSyncOpts[0],
      `sel=${JSON.stringify(selNodes)}, fndSync=${JSON.stringify(fndSyncCalls)}`);
    fndSyncCalls.length = 0; fndSyncOpts.length = 0;
    if (cvEl._ev.dblclick) {
      cvEl._ev.dblclick({ button: 0, clientX: clickX, clientY: clickY, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    }
    check("支座层双击画布上支座 N101 打开对应独基计算书",
      selNodes[101] === true && fndSyncCalls.length === 1 && fndSyncCalls[0] === 101 &&
      fndSyncOpts[0] && fndSyncOpts[0].openCalc === true,
      `fndSync=${JSON.stringify(fndSyncCalls)}, opts=${JSON.stringify(fndSyncOpts)}`);
    // 测试工具箱「导入」拾取模式：点击支座 N101 应直接回填工具箱且不触发 syncFoundationSelection
    fndSyncCalls.length = 0; fndSyncOpts.length = 0; pickedSupportIds.length = 0;
    pickModeOn = true;
    cvEl._ev.mousedown({ button: 0, clientX: clickX, clientY: clickY, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
    check("工具箱导入拾取模式下点击 YJK 支座层 N101 立即回填并返回工具箱",
      pickedSupportIds.length === 1 && pickedSupportIds[0] === 101 && pickModeOn === false && fndSyncCalls.length === 0,
      `picked=${JSON.stringify(pickedSupportIds)}, fndSync=${JSON.stringify(fndSyncCalls)}`);
  }

  // 测试标准层导航（1F <-> 支座层）
  const navAtSup = YUI.getStdFloorNavInfo();
  check("支座层导航信息：prev 为 null（最低）、next 为首标准层、isSupport=true",
    navAtSup.isSupport === true && navAtSup.prev === null && navAtSup.next && navAtSup.next.id === sf.id);
  YUI.stepStdFloor(1);
  check("stepStdFloor(1) 从支座层切至首标准层",
    proj.activeViewTarget.kind === "std" && proj.activeViewTarget.id === sf.id);
  YUI.stepStdFloor(-1);
  check("stepStdFloor(-1) 从首标准层切回支座层",
    proj.activeViewTarget.kind === "support");

  // 确认设计视图下切换 rebarTarget 到 support 仍保持 isDesignPlanActive && isSupportPlanActive
  D.menu = "design"; D.view = "design";
  YUI.setRebarTarget({ kind: "story", storyId: "ST1" });
  check("设计视图下 rebarTarget=story 时退出支座层回到配筋简图",
    proj.activeViewTarget.kind === "std" && YUI.isDesignPlanActive() === true && YUI.isSupportPlanActive() === false);
  YUI.setRebarTarget({ kind: "support" });
  check("设计视图下 rebarTarget=support 时激活支座层且保留设计条状态",
    proj.activeViewTarget.kind === "support" && YUI.isDesignPlanActive() === true && YUI.isSupportPlanActive() === true);
}

console.log("\n## 4. 独基设计 / 工具箱算法统一、深宽修正默认启用、maxUtil 与计算书可调宽");
{
  const ptCode4 = fs.readFileSync(path.join(ROOT, "pro_tools.js"), "utf8");
  const ptWin4 = { console, Math, Date, JSON, Object, Array, Number, String, Boolean, RegExp, isFinite, isNaN };
  ptWin4.window = ptWin4;
  vm.runInNewContext(ptCode4, ptWin4, { filename: "pro_tools.js" });
  const PT4 = ptWin4.FrameProTools;

  const ftCode = fs.readFileSync(path.join(ROOT, "footing_toolbox.js"), "utf8");
  const ftWin = { console, Math, Date, JSON, Object, Array, Number, String, Boolean, RegExp, isFinite, isNaN };
  ftWin.window = ftWin;
  vm.runInNewContext(ftCode, ftWin, { filename: "footing_toolbox.js" });
  const FT = ftWin.FrameFootingToolbox;

  // 1) 构造与 pro_tools 一致的单柱 3D 节点模型，对比同一输入在 0.95 / 0.80 / 1.00 下的 B/L/H
  const defFt = FT.defaultFootingParams();
  check("工具箱 defaultFootingParams 默认启用深宽修正且 maxUtil=0.95",
    defFt.useBearingCorr === true && defFt.maxUtil === 0.95 && defFt.gammaM === 18.2 && defFt.gammaW === 19.0,
    JSON.stringify({ useBearingCorr: defFt.useBearingCorr, maxUtil: defFt.maxUtil, gammaM: defFt.gammaM, gammaW: defFt.gammaW }));

  const mockModel = {
    dim: "3d", is3D: true,
    nodes: [
      { id: 1, x: 0, y: 0, z: 0, bc: { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true } },
      { id: 2, x: 0, y: 0, z: 4, bc: {} }
    ],
    members: [{ id: 1, a: 1, b: 2 }]
  };
  const mockAna = {
    reactions: { byNode: { 1: { rx: 0, ry: 0, rz: 676, rmx: -8.4, rmy: -28.6 } } }
  };
  const mockMemSec = { 1: { b: 0.5, h: 0.5 } };

  const ptDefRes = PT4.designFoundations({
    model: mockModel, ana: mockAna, memSec: mockMemSec, is3D: true
  });
  check("独基设计默认启用深宽修正、maxUtil=0.95、γm/γw 与工具箱对齐",
    ptDefRes.params.useBearingCorr === true && ptDefRes.params.maxUtil === 0.95 &&
    ptDefRes.params.gammaM === 18.2 && ptDefRes.params.gammaW === 19.0,
    JSON.stringify({ useBearingCorr: ptDefRes.params.useBearingCorr, maxUtil: ptDefRes.params.maxUtil, gammaM: ptDefRes.params.gammaM, gammaW: ptDefRes.params.gammaW }));

  const commonLoad = { Nk: 676, Mxk: 8.4, Myk: 28.6, Vxk: 0, Vyk: 0, pedB: 0.8, pedH: 0.8 };
  for (const mu of [0.95, 0.80, 1.00]) {
    const rPt = PT4.designFoundations({
      model: mockModel, ana: mockAna, memSec: mockMemSec,
      is3D: true, fa: 180, depth: 1.5, pedTopElev: 0.3, allowZeroStress: "none", maxUtil: mu,
      overrides: { 1: { pedB: commonLoad.pedB, pedH: commonLoad.pedH } }
    }).items[0];
    const rFt = FT.calcFooting({
      Nk: commonLoad.Nk, Mxk: commonLoad.Mxk, Myk: commonLoad.Myk, Vxk: 0, Vyk: 0,
      fak: 180, depth: 1.5, pedTopElev: 0.3, pedB: commonLoad.pedB, pedH: commonLoad.pedH,
      allowZeroStress: "none", useBearingCorr: true, gammaM: 18.2, gammaW: 19.0,
      gammaG: 20.0, loadFactor: 1.35, minH: 0.4, stepSize: 0.1, maxAspect: 2.0, maxUtil: mu,
      enableSettlement: false
    });
    const ptPkRatio = rPt.pk / rPt.fa;
    const ptPmaxRatio = rPt.pmax / (1.2 * rPt.fa);
    check(`maxUtil=${mu} 时独基设计与工具箱自动选型 B×L 完全一致且利用率≤${mu}`,
      rPt.B === rFt.geom.B && rPt.L === rFt.geom.L &&
      Math.max(ptPkRatio, ptPmaxRatio, rPt.punchRatio) <= mu + 1e-4 &&
      Math.max(rFt.sls.pr.pk / rFt.sls.fa, rFt.sls.pr.pmax / (1.2 * rFt.sls.fa), rFt.punch.rMax) <= mu + 1e-4,
      `PT=${rPt.B}x${rPt.L}x${rPt.H}(pkR=${ptPkRatio.toFixed(3)},pmR=${ptPmaxRatio.toFixed(3)},pu=${rPt.punchRatio.toFixed(3)}) FT=${rFt.geom.B}x${rFt.geom.L}x${rFt.geom.H}`);
  }

  // 验证 maxUtil=0.80 比 maxUtil=0.95 选出的底面积更大（余量更充足），且锁定尺寸仍按 1.0 规范验算
  const r95 = PT4.designFoundations({
    model: mockModel, ana: mockAna, memSec: mockMemSec,
    is3D: true, fa: 180, depth: 1.5, maxUtil: 0.95
  }).items[0];
  const r80 = PT4.designFoundations({
    model: mockModel, ana: mockAna, memSec: mockMemSec,
    is3D: true, fa: 180, depth: 1.5, maxUtil: 0.80
  }).items[0];
  const rLock = PT4.designFoundations({
    model: mockModel, ana: mockAna, memSec: mockMemSec,
    is3D: true, fa: 180, depth: 1.5, maxUtil: 0.80,
    overrides: { 1: { locked: true, B: r95.B, L: r95.L, H: r95.H } }
  }).items[0];
  check("maxUtil 越低底面积越大，且锁定尺寸仍按 1.0 规范限值判定通过",
    r80.B * r80.L > r95.B * r95.L && rLock.ok === true,
    `95%=${r95.B}x${r95.L}, 80%=${r80.B}x${r80.L}, lockOk=${rLock.ok}`);

  // 确认旧的 ×1.12 / ×1.15 人为放大系数已移除
  check("pro_tools.js 已移除 ×1.12 与 ×1.15 硬编码放大系数并提供 #fs-maxu",
    !proToolsSrc.includes("Areq * 1.12") && !proToolsSrc.includes("L * 1.15") && proToolsSrc.includes('id="fs-maxu"'));

  // 确认 #split-calc 分隔条与 CSS 变量已接入
  const cssSrc = fs.readFileSync(path.join(ROOT, "app.css"), "utf8");
  check("计算书分栏宽度已接入可拖拽分隔条 #split-calc 与 fl_calcW 持久化",
    htmlSrc.includes('id="split-calc"') && htmlSrc.includes('initVSplitter("split-calc"') &&
    htmlSrc.includes("fl_calcW") && cssSrc.includes("--calc-w") && cssSrc.includes(".stage.split #split-calc"));
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
