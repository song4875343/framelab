/* 2D/3D 渲染交互统一 & 3D 缺口补齐回归验证（Node 运行）
 * 运行：node tests/verify_unify2d3d.mjs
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

let fillCount = 0;
let strokeCount = 0;
function makeCtx(track) {
  const store = {};
  return new Proxy(store, {
    get(t, k) {
      if (k === "fill") { return () => { if (track) { fillCount++; } }; }
      if (k === "stroke") { return () => { if (track) { strokeCount++; } }; }
      if (k === "measureText") { return () => ({ width: 20 }); }
      if (k === "getImageData") { return () => ({ data: [] }); }
      if (k in t) { return t[k]; }
      return () => undefined;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}
function makeEl(id) {
  const el = {
    _id: id, value: "", checked: false, textContent: "", innerHTML: "", title: "",
    width: 800, height: 600, clientWidth: 800, clientHeight: 600,
    style: {}, dataset: {}, children: [], childNodes: [],
    parentNode: null, nextSibling: null,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    _ls: {},
    addEventListener(ev, fn) { (this._ls[ev] = this._ls[ev] || []).push(fn); },
    removeEventListener() {},
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.push(c); return c; },
    remove() {},
    setAttribute() {}, getAttribute() { return null; },
    getElementsByTagName() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; },
    getContext() { return makeCtx(id === "cv"); },
    click() { (this._ls.click || []).forEach((f) => f({ target: this, preventDefault() {} })); },
    dispatch(ev, obj) { (this._ls[ev] || []).forEach((f) => f(obj)); },
    focus() {}, blur() {},
  };
  return el;
}
const elCache = {};
globalThis.window = globalThis;
globalThis.document = {
  readyState: "complete", title: "",
  body: makeEl("body"),
  getElementById(id) { return elCache[id] || (elCache[id] = makeEl(id)); },
  createElement(tag) { return makeEl(tag); },
  querySelectorAll() { return []; },
  addEventListener() {}, removeEventListener() {},
};
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.devicePixelRatio = 1;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.alert = (m) => { throw new Error("unexpected alert: " + m); };
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};

function loadLib(rel) { (0, eval)(readFileSync(path.join(ROOT, rel), "utf8")); }
loadLib("design.js");
loadLib("load_cases.js");
loadLib("solver.js");
loadLib("xara.js");
loadLib("opensees_import.js");
{
  const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  (0, eval)(m[1]);
}
const { FrameSolver, FrameXara, FrameLoadCases, FrameOpenSees, FrameLab } = globalThis;
function $(id) { return elCache[id] || (elCache[id] = makeEl(id)); }

// ---- 1. 3D 竖向 XZ 墙：三向面荷载 qz + 应力字段 sz/txz + XZ 壳剖面切割 ----
console.log("## 1. 3D 竖向墙 qz 面荷载 + 应力字段 + XZ 壳剖面");
{
  const FALL = { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true };
  const state = {
    NSUB: 4, AMESH: 2,
    model: {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: FALL },
        { id: 2, x: 4, y: 0, z: 0, bc: FALL },
        { id: 3, x: 4, y: 0, z: 3, bc: {} },
        { id: 4, x: 0, y: 0, z: 3, bc: {} },
        { id: 5, x: 0, y: 3, z: 0, bc: FALL }, // 引入 y=3 强制走 3D
      ],
      members: [
        { id: 1, a: 1, b: 4, type: "col" },
        { id: 2, a: 2, b: 3, type: "col" },
        { id: 3, a: 4, b: 3, type: "beam" },
      ],
      areas: [{ id: 1, etype: "shell", nodes: [1, 2, 3, 4] }],
      cuts: [{ id: 1, x0: 0, z0: 1.5, x1: 4, z1: 1.5, cx: 2, cz: 1.5, cAuto: true, plane: "xz" }],
    },
    memStiff: {}, memMat: {}, memSec: {}, memLoads: {}, nodeLoads: {},
    areaMat: {}, areaSec: { 1: { kind: "shell-thin", t: 0.25 } },
    areaLoads: { 1: { qx: 0, qy: 0, qz: -50 } },
    memDiv: {}, areaDiv: {},
  };
  const ana = FrameSolver.solve(state);
  check("3D 竖向墙求解 ok", ana.ok === true && ana.is3D === true);
  const uz3 = ana.u[6 * ana.idx[3] + 2];
  check("竖向面荷载 qz=-50 产生向下位移 uz<0", uz3 < -1e-7, "uz3=" + uz3.toExponential(3));
  const ae0 = ana.areaElems[0];
  check("3D 面单元回填 sz/txz/nz/nxz", ae0 && ae0.s && isFinite(ae0.s.sz) && isFinite(ae0.s.txz) && Math.abs(ae0.s.sz - ae0.s.sy) < 1e-12);
  const cr = ana.cutResults && ana.cutResults[1];
  check("3D XZ 竖向墙壳剖面命中且法向力非零", cr && cr.hit === true && Math.abs(cr.Fn) > 1, "Fn=" + (cr ? cr.Fn.toFixed(2) : "null"));

  // xara true3d 导出应包含 fz 荷载
  const meta = FrameXara.exportMetaTrue3D(state, {});
  const totalFz = Object.values(meta.nodal || {}).reduce((acc, v) => acc + (v.fz || 0), 0);
  // 理论合力 qz * t * Area = -50 * 0.25 * (4*3) = -150 kN
  check("xara true3d 竖向墙 qz 导出合力=-150kN", Math.abs(totalFz + 150) < 1e-6, "totalFz=" + totalFz.toFixed(3));
}

// ---- 2. load_cases.js：3D Y 向梁相对挠度不再为 0 ----
console.log("## 2. load_cases.js 3D Y向梁相对挠度");
{
  const FALL = { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true };
  const state = {
    NSUB: 8, AMESH: 2,
    model: {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: FALL },
        { id: 2, x: 0, y: 6, z: 0, bc: FALL },
        { id: 3, x: 0, y: 0, z: 4, bc: {} },
        { id: 4, x: 0, y: 6, z: 4, bc: {} },
      ],
      members: [
        { id: 1, a: 1, b: 3, type: "col" },
        { id: 2, a: 2, b: 4, type: "col" },
        { id: 3, a: 3, b: 4, type: "beam" },
      ],
      areas: [], cuts: [],
    },
    memStiff: {}, memMat: {}, memSec: {},
    memLoads: { 3: [{ type: "udl", q: -20 }] },
    nodeLoads: {}, areaMat: {}, areaSec: {}, areaLoads: {}, memDiv: {}, areaDiv: {},
  };
  const ana = FrameSolver.solve(state);
  const nmap = Object.fromEntries(state.model.nodes.map((n) => [n.id, n]));
  const deflMm = FrameLoadCases.sampleMemberMaxRelDeflMm(ana, state.model.members[2], nmap);
  check("Y向梁相对挠度 > 0.1 mm", deflMm > 0.1, "defl=" + deflMm.toFixed(3) + "mm");
}

// ---- 3. opensees_import.js：3D Y向杆件不被判为零长 ----
console.log("## 3. opensees_import.js 3D Y向杆件导入");
{
  const src = [
    "model basic -ndm 3 -ndf 6",
    "node 1 0.0 0.0 4.0",
    "node 2 0.0 6.0 4.0",
    "fix 1 1 1 1 1 1 1",
    "geomTransf Linear 1 0 0 1",
    "element elasticBeamColumn 1 1 2 0.12 3.0e7 1.25e7 0.002 0.002 0.002 1",
  ].join("\n");
  const imp = FrameOpenSees.parse(src, "test.tcl");
  check("3D Y向杆件成功导入（非零长跳过）", imp.snapshot.model.members.length === 1, "members=" + imp.snapshot.model.members.length);
}

// ---- 4. 3D 物理分割（杆件 & 水平板）不再互换 y/z ----
console.log("## 4. 3D 物理分割 y/z 坐标正确性");
{
  const FALL = { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true };
  const snap = {
    app: "FrameLab", ver: 2,
    D: { dim: "3d", view: "model", NSUB: 4, AMESH: 2 },
    model: {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0, bc: FALL },
        { id: 2, x: 6, y: 0, z: 0, bc: FALL },
        { id: 3, x: 6, y: 5, z: 0, bc: FALL },
        { id: 4, x: 0, y: 5, z: 0, bc: FALL },
        { id: 5, x: 0, y: 0, z: 4, bc: {} },
        { id: 6, x: 6, y: 0, z: 4, bc: {} },
        { id: 7, x: 6, y: 5, z: 4, bc: {} },
        { id: 8, x: 0, y: 5, z: 4, bc: {} },
      ],
      members: [
        { id: 1, a: 1, b: 5, type: "col" }, { id: 2, a: 2, b: 6, type: "col" },
        { id: 3, a: 3, b: 7, type: "col" }, { id: 4, a: 4, b: 8, type: "col" },
        { id: 5, a: 5, b: 8, type: "beam" }, // Y向梁 z=4
      ],
      areas: [{ id: 1, etype: "shell", nodes: [5, 6, 7, 8] }], // XY顶板 z=4
      cuts: [], nextNode: 9, nextMember: 6, nextArea: 2, nextCut: 0,
    },
    memStiff: {}, memMat: {}, memSec: {}, memLoads: {}, nodeLoads: {},
    areaMat: {}, areaSec: {}, areaLoads: {}, memDiv: {}, areaDiv: {},
  };
  FrameLab.openDoc("phy3d", snap);
  FrameLab.physicalMeshMember(5);
  let st = FrameLab.state();
  const beamNodes = st.model.nodes.filter((n) => n.id >= 9);
  check("3D Y向梁物理分割新节点均位于 z=4, x=0", beamNodes.length === 3 && beamNodes.every((n) => Math.abs(n.x) < 1e-6 && Math.abs(n.z - 4) < 1e-6 && n.y > 0 && n.y < 5),
    JSON.stringify(beamNodes.map((n) => [n.x, n.y, n.z])));
  FrameLab.physicalMeshArea(1);
  st = FrameLab.state();
  const allTopNodes = st.model.nodes.filter((n) => n.id >= 5);
  check("3D 水平顶板物理分割所有新节点均保持 z=4", allTopNodes.every((n) => Math.abs(n.z - 4) < 1e-6),
    "zRange=" + Math.min(...allTopNodes.map((n) => n.z)) + ".." + Math.max(...allTopNodes.map((n) => n.z)));
}

// ---- 5. 2D 拉伸截面解锁 + op-move 统一 (Δx,Δy,Δz) + 3D station 含 V + 2D 方式多选 ----
console.log("## 5. 2D 渲染拉伸 & 交互统一");
{
  FrameLab.demo();
  let st = FrameLab.state();
  check("2D 下拉伸截面 UI 可见（未隐藏）", $("extrudeWrap").style.display !== "none" && $("rib-extrude").style.display !== "none");

  // 开启拉伸并重绘，验证实体面有实际填充输出
  st.D.view = "model";
  st.D.showExtrude = false;
  fillCount = 0; FrameLab.rebuild();
  const fillsWire = fillCount;
  st.D.showExtrude = true;
  fillCount = 0; FrameLab.rebuild();
  const fillsExt = fillCount;
  check("2D 开启 showExtrude 后绘制真实截面拉伸多边形", fillsExt > fillsWire, "wire=" + fillsWire + " extrude=" + fillsExt);

  // op-move 统一 Δz -> n.z（2D 不再把 Δy 当成 Z）
  st.D.dim = "2d";
  FrameLab.rebuild();
  const v0 = globalThis.__view3d && globalThis.__view3d.cv;
  check("2D 渲染已走 drawOneView（产出 __view3d.cv kind=secX）", v0 && v0.kind === "secX", v0 ? v0.kind : "missing");
  const m0 = st.model.members[0];
  const nA = st.model.nodes.find((n) => n.id === m0.a);
  const zBefore = nA.z, yBefore = nA.y;
  FrameLab.selectMember(m0.id);
  $("mv-dx").value = "0"; $("mv-dy").value = "0"; $("mv-dz").value = "1.5";
  $("op-move").click();
  check("2D op-move Δz=1.5 移动 z 坐标且保持 y 不变", Math.abs(nA.z - (zBefore + 1.5)) < 1e-6 && Math.abs(nA.y - yBefore) < 1e-6,
    "z: " + zBefore + " -> " + nA.z + ", y=" + nA.y);

  // 3D station 读数含剪力 V
  st.D.dim = "3d";
  FrameLab.selectMember(st.model.members[0].id);
  FrameLab.setStation(0.5);
  const stTxt = $("st-read").textContent;
  check("3D 定位点读数包含剪力 V", stTxt.includes("V ") && stTxt.includes("M3 ") && stTxt.includes("M2 "), stTxt);
}

if (nFail > 0) { console.log("\nRESULT: FAIL (" + nFail + ")"); process.exit(1); }
console.log("\nRESULT: ALL PASS");
