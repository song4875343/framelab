/* 专项回归验证：bug报告.md 全部 16 项多选与混合态缺陷（BUG-01 ~ BUG-16）
 * 运行：node tests/verify_multiselect_bugs.mjs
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

// ---- 轻量 DOM 仿真（支持 innerHTML 自动提取带 id 的控件与 option/value/checked/attrs） ----
const els = new Map();
function makeEl(id, tag = "div") {
  const cls = new Set();
  const attrs = {};
  const listeners = {};
  let _innerHTML = "";
  const el = {
    id, tagName: tag.toUpperCase(),
    value: "", checked: false, indeterminate: false, disabled: false, placeholder: "",
    textContent: "", style: {}, dataset: {}, options: [],
    classList: {
      add(...a) { a.forEach(c => cls.add(c)); },
      remove(...a) { a.forEach(c => cls.delete(c)); },
      toggle(c, f) { if (f === undefined) { cls.has(c) ? cls.delete(c) : cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
      contains(c) { return cls.has(c); },
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatchEvent(ev) {
      const list = listeners[ev.type] || [];
      list.forEach(fn => fn.call(el, ev));
      if (ev.type === "click" && typeof el.onclick === "function") el.onclick.call(el, ev);
      if (ev.type === "change" && typeof el.onchange === "function") el.onchange.call(el, ev);
      if (ev.type === "input" && typeof el.oninput === "function") el.oninput.call(el, ev);
    },
    click() { el.dispatchEvent({ type: "click", target: el, preventDefault() {}, stopPropagation() {} }); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    getElementsByTagName() { return []; },
    appendChild() {}, removeChild() {}, focus() {}, select() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }; },
    getContext() { return new Proxy({}, { get: (_, k) => k === "measureText" ? () => ({ width: 20 }) : () => undefined }); },
    get innerHTML() { return _innerHTML; },
    set innerHTML(html) {
      _innerHTML = String(html || "");
      // 解析其中的 input / select / button 元素并注册到 els
      const tagRe = /<(input|select|button)\b([^>]*)>([\s\S]*?)<\/\1>|<(input)\b([^>]*?)\/?>/gi;
      let m;
      while ((m = tagRe.exec(_innerHTML)) !== null) {
        const tname = (m[1] || m[4] || "").toLowerCase();
        const attrStr = m[2] || m[5] || "";
        const body = m[3] || "";
        const idm = attrStr.match(/\bid="([^"]+)"/i);
        if (!idm) continue;
        const cid = idm[1];
        const child = makeEl(cid, tname);
        const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
        let am;
        while ((am = attrRe.exec(attrStr)) !== null) {
          child.setAttribute(am[1], am[2]);
          if (am[1] === "value") child.value = am[2];
          if (am[1] === "placeholder") child.placeholder = am[2];
        }
        if (/\bchecked\b/i.test(attrStr)) child.checked = true;
        if (tname === "select") {
          const optRe = /<option\b([^>]*)>([^<]*)<\/option>/gi;
          let om, firstVal = null, selVal = null;
          while ((om = optRe.exec(body)) !== null) {
            const ovM = om[1].match(/\bvalue="([^"]*)"/i);
            const ov = ovM ? ovM[1] : om[2];
            child.options.push({ value: ov, text: om[2] });
            if (firstVal === null) firstVal = ov;
            if (/\bselected\b/i.test(om[1])) selVal = ov;
          }
          child.value = selVal !== null ? selVal : (firstVal !== null ? firstVal : "");
        }
        els.set(cid, child);
      }
    }
  };
  return el;
}

const docListeners = {};
globalThis.document = {
  getElementById(id) {
    if (!els.has(id)) els.set(id, makeEl(id));
    return els.get(id);
  },
  createElement(tag) { return makeEl("", tag); },
  querySelectorAll() { return []; },
  querySelector() { return null; },
  addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); },
  body: makeEl("body", "body"),
  documentElement: makeEl("html", "html"),
};
globalThis.window = globalThis; globalThis.addEventListener = () => {};
globalThis.alert = () => {};
globalThis.confirm = () => true;
globalThis.requestAnimationFrame = () => 0;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

// 加载核心脚本
function loadScript(rel) {
  const code = readFileSync(path.join(ROOT, rel), "utf8");
  (0, eval)(code);
}
loadScript("solver.js");
loadScript("yjk_model.js");
loadScript("model_ui.js");
loadScript("yjk_ui.js");

const FrameYJK = globalThis.FrameYJK;
const FrameModelUI = globalThis.FrameModelUI;
const FrameYJKUI = globalThis.FrameYJKUI;

// =========================================================================
const freeNodes = [
  { id: 1, x: 0, y: 0, z: 3, bc: {} },
  { id: 2, x: 6, y: 0, z: 4, bc: {} },
  { id: 3, x: 6, y: 5, z: 3, bc: {} },
];
const freeMembers = [
  { id: 10, a: 1, b: 2, type: "beam" },
  { id: 11, a: 2, b: 3, type: "beam" },
];
const freeAreas = [
  { id: 20, nodes: [1, 2, 3], etype: "slab", loadMode: "twoWay" },
  { id: 21, nodes: [1, 2, 3], etype: "shell" },
];
const freeMaps = {
  memSec: { 10: { type: "rect", b: 0.3, h: 0.5 }, 11: { type: "rect", b: 0.3, h: 0.5 } },
  memMat: {}, memStiff: {}, memDiv: {}, memRebar: {},
  memReleases: { 10: { startM: true, endM: false }, 11: { startM: false, endM: false } },
  memEcc: { 10: { dxA: 0.1, dyA: 0, dzA: 0, dxB: 0.1, dyB: 0, dzB: 0 }, 11: { dxA: 0.2, dyA: 0, dzA: 0, dxB: 0.2, dyB: 0, dzB: 0 } },
  areaSec: { 20: { t: 0.12, kind: "slab-transfer" }, 21: { t: 0.25, kind: "shell-thick" } },
  areaMat: {}, areaDiv: {}, areaRebar: {},
};
let curFreeSel = { nodes: {}, members: {}, areas: {} };
let mergeCalled = 0;
FrameModelUI.init({
  D: { dim: "3d", mode: "select", lenUnit: "m", matLib: [], secLib: [], areaSecLib: [], createDefaults: {} },
  MATERIALS: { C30: { label: "C30", E: 3e10, nu: 0.2, rho: 2500, isConc: true }, C40: { label: "C40", E: 3.25e10, nu: 0.2, rho: 2500, isConc: true } },
  REBARS: { HRB400: { fyk: 400, fy: 360 } },
  BC_PRESETS: { free: {} },
  bcKeyOf: () => "free",
  getModel: () => ({ nodes: freeNodes, members: freeMembers, areas: freeAreas }),
  getMaps: () => freeMaps,
  getSelection: () => curFreeSel, getModelStats: () => ({ nodes: freeNodes.length, members: freeMembers.length, areas: freeAreas.length }), getSelectionCenter: () => ({ x: 0, y: 0, z: 0 }),
  nodeById: id => freeNodes.find(n => n.id === id) || null,
  memberById: id => freeMembers.find(m => m.id === id) || null,
  areaById: id => freeAreas.find(a => a.id === id) || null,
  stiffOf: () => ({ EA: 1e7, EI: 1e5, GA: 1e6 }),
  lenO: v => v, lenI: v => v, fO: v => v, fI: v => v,
  nyo: n => n.y, nv: n => n.z,
  mergeDuplicateNodes: () => { mergeCalled++; },
  rebuild: () => {},
  draw: () => {},
  setMode: () => {},
});
FrameModelUI.ensureLibraries();

// PART 1: YJK 模式全部多选与混合态测试（BUG-01 ~ BUG-09, BUG-14, BUG-16）
// =========================================================================
console.log("\n## 1. YJK 标准层与空间层多选回归（BUG-01 ~ BUG-09, 14, 16）");

const proj = FrameYJK.createDefaultProject();
const sf = proj.stdFloors[0];
// 添加 2 片剪力墙、2 根层内斜撑、确认至少 2 根柱、2 根梁、2 块板、2 个节点
const n0 = sf.nodes[0], n1 = sf.nodes[1], n2 = sf.nodes[2], n3 = sf.nodes[3];
const w1 = FrameYJK.addStdWall(sf, n0.id, n1.id, { t: 0.20, mat: { label: "C30", E: 3e10, nu: 0.2, rho: 2500, isConc: true } });
const w2 = FrameYJK.addStdWall(sf, n1.id, n2.id, { t: 0.30, mat: { label: "C40", E: 3.25e10, nu: 0.2, rho: 2500, isConc: true } });
const br1 = FrameYJK.addStdBrace(sf, { nodeId: n0.id, zEnd: "bot", dz: 0 }, { nodeId: n1.id, zEnd: "top", dz: 0 }, {
  sec: { type: "I", h: 0.25, b: 0.15, tw: 0.008, tf: 0.012 }, mat: { label: "Q235", E: 2.06e11, nu: 0.3, rho: 7850 }
});
const br2 = FrameYJK.addStdBrace(sf, { nodeId: n1.id, zEnd: "bot", dz: 0 }, { nodeId: n2.id, zEnd: "top", dz: 0 }, {
  sec: { type: "I", h: 0.35, b: 0.18, tw: 0.010, tf: 0.014 }, mat: { label: "Q345", E: 2.06e11, nu: 0.3, rho: 7850 }
});

// 初始化 FrameYJKUI 宿主桥接
let compiled = FrameYJK.compile(proj);
let mockSelCompiledMids = [];
let mockCompiledSel = null;
const yjkHost = {
  isYJKMode: () => true, getProject: () => proj,
  setProject: () => {},
  getD: () => ({ modelMode: "yjk", dim: "3d", menu: "model" }),
  getModel: () => compiled.model,
  getCompileMap: () => compiled.compileMap,
  compileYJK: () => { compiled = FrameYJK.compile(proj); return compiled; },
  draw: () => {},
  rebuild: () => { compiled = FrameYJK.compile(proj); },
  getSelectedCompiledMember: () => {
    if (mockSelCompiledMids.length !== 1) return null;
    const mid = mockSelCompiledMids[0];
    return { mid, compileInfo: compiled.compileMap.members[mid] || null };
  },
  getSelectedCompiledMembers: () => mockSelCompiledMids.map(mid => ({ mid, compileInfo: compiled.compileMap.members[mid] || null })).filter(x => x.compileInfo),
  setCompiledSelection: (h) => { mockCompiledSel = h; },
  ensureGravityEditCase: () => {},
};
FrameYJKUI.init(yjkHost);
FrameYJKUI.setViewTarget("std", sf.id);
FrameYJKUI.setPanelTab("prop");

const setSel = (patch) => { const ss = FrameYJKUI.getSelSet(); Object.keys(ss).forEach(k => { ss[k].length = 0; }); Object.keys(patch).forEach(k => { ss[k].push(...patch[k]); }); };

// --- BUG-06: 框选 1 根梁 + 2 个端点应进入单梁详情面板，不退化为混合多选 ---
setSel({ axes: [], nodes: [sf.beams[0].a, sf.beams[0].b], cols: [], beams: [sf.beams[0].id], walls: [], braces: [], slabs: [] });
FrameYJKUI.renderManagerPanel();
check("BUG-06: 框选 1 根梁+2 节点进入单梁详情面板", els.get("yjkManagerCard").innerHTML.includes("梁属性 · " + sf.beams[0].id) && !!els.get("yp-apply-bm"), "has #yp-apply-bm");

// --- BUG-01: 多选剪力墙批量修改墙厚与材料（含混合态保护） ---
setSel({ axes: [], nodes: [], cols: [], beams: [], walls: [w1.id, w2.id], braces: [], slabs: [] });
FrameYJKUI.renderManagerPanel();
check("BUG-01a: 多选 2 片不同墙厚剪力墙展示批量墙面板且墙厚为混合留空", els.get("yjkManagerCard").innerHTML.includes("批量剪力墙属性") && els.get("yp-wl-t").value === "" && els.get("yp-mat").value === "__mixed__");
els.get("yp-mat").value = "C35";
els.get("yp-apply-wl").click();
check("BUG-01b: 仅改材料为 C35 时两片墙材料生效且保留各自原墙厚 0.20/0.30", w1.mat.label === "C35" && w2.mat.label === "C35" && Math.abs(w1.t - 0.20) < 1e-6 && Math.abs(w2.t - 0.30) < 1e-6, `t1=${w1.t}, t2=${w2.t}`);
els.get("yp-wl-t").value = "0.28";
els.get("yp-apply-wl").click();
check("BUG-01c: 填写墙厚 0.28 后两片墙均更新为 0.28", Math.abs(w1.t - 0.28) < 1e-6 && Math.abs(w2.t - 0.28) < 1e-6, `t1=${w1.t}, t2=${w2.t}`);

// --- BUG-02: 多选层内斜撑批量改材料并保留各自不同截面 ---
setSel({ axes: [], nodes: [], cols: [], beams: [], walls: [], braces: [br1.id, br2.id], slabs: [] });
FrameYJKUI.renderManagerPanel();
check("BUG-02a: 多选 2 根斜撑展示批量斜撑面板且材料为混合", els.get("yjkManagerCard").innerHTML.includes("批量层内斜撑属性") && els.get("yp-mat").value === "__mixed__");
els.get("yp-mat").value = "Q355";
els.get("yp-apply-br").click();
check("BUG-02b: 仅改材料为 Q355 时两根斜撑生效且保留各自原截面高度 0.25/0.35", br1.mat.label === "Q355" && br2.mat.label === "Q355" && Math.abs(br1.sec.h - 0.25) < 1e-6 && Math.abs(br2.sec.h - 0.35) < 1e-6, `h1=${br1.sec.h}, h2=${br2.sec.h}`);

// --- BUG-03: 多选标准层节点批量修改顶高差 dzTop ---
n0.dzTop = 0; n1.dzTop = 0.5;
setSel({ axes: [], nodes: [n0.id, n1.id], cols: [], beams: [], walls: [], braces: [], slabs: [] });
FrameYJKUI.renderManagerPanel();
check("BUG-03a: 多选 2 个节点展示批量节点面板且 dzTop 混合留空", els.get("yjkManagerCard").innerHTML.includes("批量标准层节点") && els.get("yp-nd-dzt").value === "");
els.get("yp-nd-dzt").value = "-0.3";
els.get("yp-apply-nd").click();
check("BUG-03b: 批量修改 dzTop=-0.3 作用于全部选中节点", Math.abs(n0.dzTop + 0.3) < 1e-6 && Math.abs(n1.dzTop + 0.3) < 1e-6, `dz0=${n0.dzTop}, dz1=${n1.dzTop}`);

// --- BUG-04 & BUG-14: 多选柱完整批量属性 + 混合态防误覆盖 ---
const c1 = sf.columns[0], c2 = sf.columns[1];
c1.sec = { type: "rect", b: 0.4, h: 0.4 }; c2.sec = { type: "rect", b: 0.6, h: 0.6 };
c1.eccX = 0.05; c2.eccX = 0.0;
c1.releaseBot = false; c2.releaseBot = true;
setSel({ axes: [], nodes: [], cols: [c1.id, c2.id], beams: [], walls: [], braces: [], slabs: [] });
FrameYJKUI.renderManagerPanel();
check("BUG-04a: 多选柱面板包含 dzTop/eccX/eccY/支座/端铰接控件", !!els.get("yp-bcol-dzt") && !!els.get("yp-bcol-ex") && !!els.get("yp-bcol-bc") && !!els.get("yp-bcol-rb") && !!els.get("yp-bcol-rt"));
els.get("yp-bcol-bc").value = "pin3d";
els.get("yp-bcol-rt").value = "1";
els.get("yp-apply-bcol").click();
const repStId = proj.storyAssembly.find(s => s.stdFloorId === sf.id).id;
const bc1 = proj.nodeBcOverrides["story:" + repStId + ":" + c1.nodeId + ":bot"];
const bc2 = proj.nodeBcOverrides["story:" + repStId + ":" + c2.nodeId + ":bot"];
check("BUG-04b/14: 批量设柱底铰支与顶端铰接生效，且不覆盖各自不同截面(0.4/0.6)与eccX(0.05/0)",
  bc1 && bc1.ux && !bc1.rx && bc2 && bc2.ux && !bc2.rx && c1.releaseTop && c2.releaseTop &&
  Math.abs(c1.sec.b - 0.4) < 1e-6 && Math.abs(c2.sec.b - 0.6) < 1e-6 && Math.abs(c1.eccX - 0.05) < 1e-6 && Math.abs(c2.eccX) < 1e-6);

// --- BUG-05 & BUG-14: 多选梁批量端铰接、荷载混合保护、批量等分打断 ---
const bm1 = sf.beams[0], bm2 = sf.beams[1];
bm1.sec = { type: "rect", b: 0.25, h: 0.5 }; bm2.sec = { type: "rect", b: 0.35, h: 0.7 };
bm1.loads = { D: [{ type: "udl", q: -10 }], L: [{ type: "udl", q: -2 }] };
bm2.loads = { D: [{ type: "udl", q: -20 }], L: [{ type: "udl", q: -2 }] };
setSel({ axes: [], nodes: [], cols: [], beams: [bm1.id, bm2.id], walls: [], braces: [], slabs: [] });
FrameYJKUI.renderManagerPanel();
check("BUG-05a: 多选梁面板包含 A/B端铰接与批量等分打断控件", !!els.get("yp-bbm-ra") && !!els.get("yp-bbm-rb") && !!els.get("yp-bm-subdiv"));
els.get("yp-bbm-ra").value = "1";
els.get("yp-bbm-rb").value = "1";
els.get("yp-apply-bbm").click();
check("BUG-05b/14: 批量设梁两端铰接生效且保留各自不同截面 0.25/0.35", bm1.releaseA && bm1.releaseB && bm2.releaseA && bm2.releaseB && Math.abs(bm1.sec.b - 0.25) < 1e-6 && Math.abs(bm2.sec.b - 0.35) < 1e-6);
// 仅改活载 qL=-5，恒载 qD 混合留空不应覆盖 -10/-20
check("BUG-14a: 多选不同恒载梁 qD 输入框混合留空", els.get("yp-bml-qd").value === "");
els.get("yp-bml-ql").value = "-5";
els.get("yp-apply-bm-load").click();
check("BUG-14b: 仅改活载 -5 后两根梁 qL=-5 且保留原恒载 -10/-20",
  bm1.loads.L[0].q === -5 && bm2.loads.L[0].q === -5 && bm1.loads.D[0].q === -10 && bm2.loads.D[0].q === -20);
// 批量等分打断 2 根梁为 4 段
const beforeBmCnt = sf.beams.length;
els.get("yp-bm-nsub").value = "2";
els.get("yp-bm-subdiv").click();
check("BUG-05c: 批量等分打断 2 根梁生成 4 段并全部选中", sf.beams.length === beforeBmCnt + 2 && FrameYJKUI.getSelSet().beams.length === 4, `beams=${sf.beams.length}, sel=${FrameYJKUI.getSelSet().beams.length}`);

// --- BUG-07: 多选不同厚度/导荷模式楼板改活载不覆盖厚度与模式 ---
const sl1 = sf.slabs[0], sl2 = sf.slabs[1];
sl1.t = 0.10; sl1.loadMode = "twoWay"; sl1.loads = { D: -4, L: -2 };
sl2.t = 0.15; sl2.loadMode = "oneWayX"; sl2.loads = { D: -6, L: -2 };
setSel({ axes: [], nodes: [], cols: [], beams: [], walls: [], braces: [], slabs: [sl1.id, sl2.id] });
FrameYJKUI.renderManagerPanel();
check("BUG-07a: 多选不同厚度/模式楼板 t/D 留空且 mode 为 __mixed__", els.get("yp-sl-t").value === "" && els.get("yp-sl-d").value === "" && els.get("yp-sl-mode").value === "__mixed__");
els.get("yp-sl-l").value = "-3.5";
els.get("yp-apply-sl").click();
check("BUG-07b: 仅改活载 -3.5 后两块板均更新且保留各自原板厚 0.10/0.15 与导荷模式",
  sl1.loads.L === -3.5 && sl2.loads.L === -3.5 && Math.abs(sl1.t - 0.10) < 1e-6 && Math.abs(sl2.t - 0.15) < 1e-6 &&
  sl1.loadMode === "twoWay" && sl2.loadMode === "oneWayX" && sl1.loads.D === -4 && sl2.loads.D === -6);

// --- BUG-08 & BUG-16: 3D 视图多选编译杆件批量分离到空间层 + 柱 kind 统一为 column ---
compiled = FrameYJK.compile(proj);
const stdColMids = Object.keys(compiled.compileMap.members).map(Number).filter(mid => compiled.compileMap.members[mid].source === "stdCol");
const stdBmMids = Object.keys(compiled.compileMap.members).map(Number).filter(mid => compiled.compileMap.members[mid].source === "stdBeam");
mockSelCompiledMids = [stdColMids[0], stdBmMids[0]];
FrameYJKUI.setViewTarget("assembly3d", "assembly3d");
FrameYJKUI.renderManagerPanel();
check("BUG-08a: 3D 多选 2 根编译杆件显示批量分离按钮", els.get("yjkManagerCard").innerHTML.includes("批量分离到空间层") && !!els.get("yjk-detach-mem"));
const spBefore = (proj.spaceLayer.members || []).length;
els.get("yjk-detach-mem").click();
const spAfterMems = proj.spaceLayer.members || [];
const detachedCol = spAfterMems.slice(spBefore).find(m => m.kind === "column");
check("BUG-08b & BUG-16: 批量分离 2 根构件到空间层成功，且分离柱 kind==='column'",
  spAfterMems.length === spBefore + 2 && !!detachedCol, `added=${spAfterMems.length - spBefore}, colKind=${detachedCol && detachedCol.kind}`);

// --- BUG-09: 空间层多选（Shift+点选、批量改属性、批量删除） ---
const spn1 = FrameYJK.addSpaceNode(proj, 0, 0, 12);
const spn2 = FrameYJK.addSpaceNode(proj, 5, 0, 15);
const spn3 = FrameYJK.addSpaceNode(proj, 5, 5, 15);
const spm1 = FrameYJK.addSpaceMember(proj, { kind: "space", nodeId: spn1.id }, { kind: "space", nodeId: spn2.id }, { kind: "brace", mat: { label: "Q235", E: 2.06e11, nu: 0.3, rho: 7850 } });
const spm2 = FrameYJK.addSpaceMember(proj, { kind: "space", nodeId: spn2.id }, { kind: "space", nodeId: spn3.id }, { kind: "beam", mat: { label: "Q345", E: 2.06e11, nu: 0.3, rho: 7850 } });
FrameYJKUI.setViewTarget("space", "space");
compiled = FrameYJK.compile(proj);
const spCid1 = Number(Object.keys(compiled.compileMap.members).find(cid => compiled.compileMap.members[cid].spaceMemberId === spm1.id));
const spCid2 = Number(Object.keys(compiled.compileMap.members).find(cid => compiled.compileMap.members[cid].spaceMemberId === spm2.id));
FrameYJKUI.handleSpaceClick3D("cv", { member: spCid1 }, null, {});
FrameYJKUI.handleSpaceClick3D("cv", { member: spCid2 }, null, { shift: true });
check("BUG-09a: 空间层多选 2 根空间杆件展示批量面板且材料/类型为混合", els.get("yjkManagerCard").innerHTML.includes("批量空间杆件 (2 根)") && els.get("ysp-ed-mat").value === "__mixed__" && els.get("ysp-ed-kind").value === "__mixed__");
els.get("ysp-ed-mat").value = "Q355";
els.get("ysp-save-mem").click();
check("BUG-09b: 批量改空间杆件材料为 Q355 生效且保留各自原类型 brace/beam", spm1.mat.label === "Q355" && spm2.mat.label === "Q355" && spm1.kind === "brace" && spm2.kind === "beam");
els.get("ysp-del-sel").click();
check("BUG-09c: 空间层批量删除 2 根空间杆件成功", !proj.spaceLayer.members.some(m => m.id === spm1.id || m.id === spm2.id));

// =========================================================================
// PART 2: 自由模式 model_ui.js 回归（BUG-11, BUG-13, BUG-15）
// =========================================================================
console.log("\n## 2. 自由模式 model_ui.js 回归（BUG-11, BUG-13, BUG-15）");



// BUG-13: 多选不同坐标节点，仅改 Z=6.0 不覆盖各自 X/Y
curFreeSel = { nodes: { 1: true, 2: true, 3: true }, members: {}, areas: {} };
FrameModelUI.renderPropTab();
check("BUG-13a: 多选不同 X/Y/Z 节点时三轴均为混合留空", els.get("mui-sn-x").value === "" && els.get("mui-sn-y").value === "" && els.get("mui-sn-z").value === "");
els.get("mui-sn-z").value = "6.0";
els.get("mui-sn-coord").click();
check("BUG-13b: 仅填写 Z=6.0 后全部节点 Z=6.0 且各自 X/Y 原值完好",
  freeNodes[0].z === 6 && freeNodes[1].z === 6 && freeNodes[2].z === 6 &&
  freeNodes[0].x === 0 && freeNodes[1].x === 6 && freeNodes[2].y === 5);

// BUG-15: 多选不同偏心杆件仅改 B 端铰接，写入 startM/endM 且保留各自不同 dxA(0.1/0.2)
curFreeSel = { nodes: {}, members: { 10: true, 11: true }, areas: {} };
FrameModelUI.renderPropTab();
check("BUG-15a: 多选不同 A 端铰接和偏心杆件，rs 为混合态且 ex 留空", els.get("mui-sm-rs").getAttribute("data-mixed") === "1" && els.get("mui-sm-ex").value === "");
els.get("mui-sm-re").checked = true;
els.get("mui-sm-re").dispatchEvent({ type: "change" });
els.get("mui-sm-relapply").click();
check("BUG-15b: 仅勾选 B 端铰接后写入求解器字段 startM/endM，保留各自 A 端铰接与原偏心 dxA=0.1/0.2",
  freeMaps.memReleases[10].startM === true && freeMaps.memReleases[10].endM === true &&
  freeMaps.memReleases[11].startM === false && freeMaps.memReleases[11].endM === true &&
  Math.abs(freeMaps.memEcc[10].dxA - 0.1) < 1e-6 && Math.abs(freeMaps.memEcc[11].dxA - 0.2) < 1e-6);

// BUG-11: 多选不同厚度和类型面单元仅改材料，不覆盖厚度(0.12/0.25)和类型(slab/shell)
curFreeSel = { nodes: {}, members: {}, areas: { 20: true, 21: true } };
FrameModelUI.renderPropTab();
check("BUG-11a: 多选不同厚度/类型面单元，t 留空且 etype 为 __mixed__", els.get("mui-sa-t").value === "" && els.get("mui-sa-etype").value === "__mixed__");
els.get("mui-sa-mat").value = "C40";
els.get("mui-sa-apply").click();
check("BUG-11b: 仅改材料为 C40 后两块面材料生效且保留原厚度 0.12/0.25 与类型 slab/shell",
  freeMaps.areaMat[20].label === "C40" && freeMaps.areaMat[21].label === "C40" &&
  Math.abs(freeMaps.areaSec[20].t - 0.12) < 1e-6 && Math.abs(freeMaps.areaSec[21].t - 0.25) < 1e-6 &&
  freeAreas[0].etype === "slab" && freeAreas[1].etype === "shell");

// =========================================================================
// PART 3: index.html 源码级静态断言（BUG-10, BUG-12, BUG-13, BUG-15）
// =========================================================================
console.log("\n## 3. index.html 关键修复验证（BUG-10, BUG-12, BUG-13, BUG-15）");
const indexHtml = readFileSync(path.join(ROOT, "index.html"), "utf8");
check("BUG-10: #op-copy 使用 selNodes[map[k]] = true 而非 selNodes[k]",
  indexHtml.includes("Object.keys(map).forEach(function (k) { selNodes[map[k]] = true; });") &&
  !indexHtml.includes("Object.keys(map).forEach(function (k) { selNodes[k] = true; });"));
check("BUG-12: #cut-del / #cut-restore / #cut-mid / #cut-align / #pp-del 均改用 selCutIds() 批处理",
  indexHtml.includes("function selCutIds()") &&
  indexHtml.includes("var delC = selCutIds();") &&
  indexHtml.includes("var ids = selCutIds();\n    if (ids.length) {"));
check("BUG-13 (index.html): #nd-coord 支持单轴留空不变且 updatePopup 识别多节点混合坐标",
  indexHtml.includes('if (hasX) { n.x = x; }') && indexHtml.includes('placeholder = nxSameP ? "" : "混合(留空不变)"'));
check("BUG-15 (index.html): #rel-apply 区分 relTouched / eccTouched 防止互相覆盖",
  indexHtml.includes("var applyRel = relTouched || (!eccTouched) || mids.length === 1;"));

console.log(`\n========================================\n总计：${nPass} PASS / ${nFail} FAIL`);
process.exit(nFail > 0 ? 1 : 0);
