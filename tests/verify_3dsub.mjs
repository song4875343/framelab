/* FrameLab 3D 细分显示回归测试（Node 运行）。
 *
 * 运行（仓库根目录）：
 *   node tests/verify_3dsub.mjs
 *
 * 方法：用最小 DOM 桩加载真实的 index.html 内联脚本（与 solver.js 一起 eval，
 * 同 verify_phymesh.mjs），搭单柱悬臂 3D 模型 + 顶层楼面壳，驱动真实 rebuild/draw。
 * 画布 ctx 换成记录式桩，按“主窗 cv 上的绘制操作”断言。
 *
 * 覆盖的 bug：
 *  1. 位移云图按整杆两端模型节点均值着色，细分中间节点位移不参与显示
 *     （3D 只读端点，2D 按子段两端分析节点着色）→ 现按子段逐段着色；
 *  2. 3D 下杆件细分分割点无任何标记 → 现主窗画暗色小点（与白色模型节点区分）；
 *  3. 3D 下壳永远选不中（hit.areas恒空、pickInView3无面拾取、选择分支无面）
 *     → 现面多边形拾取（含切片窗过滤）；
 *  4. 壳细分线/面收缩：共面壳 areaElems 存在即绘制（含收缩），此处断言数量链路。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// ---------- 记录式 DOM 桩 ----------
const drawOps = []; // {el, op, ...}
function makeCtx(elId) {
  const store = {};
  let curPath = [];
  return new Proxy(store, {
    get(t, k) {
      if (k === "measureText") { return () => ({ width: 10 }); }
      if (k === "getImageData") { return () => ({ data: [] }); }
      if (k === "beginPath") { return () => { curPath = []; }; }
      if (k === "moveTo") { return (x, y) => { curPath.push([x, y]); }; }
      if (k === "lineTo") { return (x, y) => { curPath.push([x, y]); }; }
      if (k === "closePath") { return () => { curPath.closed = true; }; }
      if (k === "stroke") {
        return () => {
          if (curPath.length >= 2) {
            drawOps.push({
              el: elId, op: "stroke",
              pts: curPath.slice(), closed: !!curPath.closed,
              stroke: String(t.strokeStyle || ""), lw: t.lineWidth || 0
            });
          }
        };
      }
      if (k === "fill") {
        return () => {
          if (curPath.length >= 3) {
            drawOps.push({
              el: elId, op: "fill",
              pts: curPath.slice(), closed: !!curPath.closed,
              fill: String(t.fillStyle || "")
            });
          }
        };
      }
      if (k === "arc") {
        return (x, y, r) => { drawOps.push({ el: elId, op: "arc", x, y, r, fill: t.fillStyle, stroke: t.strokeStyle }); };
      }
      if (k in t) { return t[k]; }
      return () => undefined; // 吸收一切绘图调用
    },
    set(t, k, v) {
      t[k] = v;
      if (k === "strokeStyle" || k === "fillStyle") { drawOps.push({ el: elId, op: "style", k, v: String(v) }); }
      return true;
    },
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
    getContext() { return makeCtx(id); },
    click() { (this._ls.click || []).forEach((f) => f({ target: this, preventDefault() {} })); },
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

// ---------- 加载真实脚本 ----------
function loadLib(rel) { (0, eval)(readFileSync(path.join(ROOT, rel), "utf8")); }
loadLib("design.js");
loadLib("solver.js");
{
  const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!m) { console.error("FAIL: 内联脚本未找到"); process.exit(2); }
  (0, eval)(m[1]);
}
const FL = globalThis.window.FrameLab;
if (!FL) { console.error("FAIL: FrameLab 未加载"); process.exit(2); }
if (!FL.pick3D) { console.error("FAIL: FrameLab.pick3D 未暴露"); process.exit(2); }

let nFail = 0;
function check(name, cond, detail) {
  if (cond) { console.log("  PASS " + name + (detail ? "  [" + detail + "]" : "")); }
  else { nFail++; console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : "")); }
}

// ---------- 搭 3D 单柱悬臂（NSUB=5，顶端侧向荷载 → 三次挠度曲线） ----------
let st = FL.state();
st.model.nodes.length = 0; st.model.members.length = 0;
st.model.areas.length = 0; st.model.cuts.length = 0;
st.model.nextNode = 0; st.model.nextMember = 0; st.model.nextArea = 0;
[st.memDiv, st.areaDiv, st.memLoads, st.nodeLoads, st.memStiff, st.memMat,
  st.memSec, st.areaMat, st.areaSec, st.areaLoads].forEach((o) => {
  Object.keys(o).forEach((k) => delete o[k]);
});
st.D.dim = "3d"; st.D.NSUB = 5; st.D.AMESH = 2;
st.D.view = "disp"; st.D.mag = 0; st.D.dispVar = "mag";
st.D.winAssign = ["persp", "plan", "secX", "secY"];
st.D.planeZ = 4; st.D.secY0 = 0; st.D.secX0 = 0;
st.D.showAreaShrink = false;
const FALL = { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true };
const FREE = { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false };
function addN(x, y, z, bc) { const n = { id: st.model.nextNode++, x, y, z, bc }; st.model.nodes.push(n); return n; }
const nBase = addN(0, 0, 0, FALL), nTop = addN(0, 0, 4, FREE);
st.model.members.push({ id: st.model.nextMember++, a: nBase.id, b: nTop.id, type: "col" });
st.nodeLoads[nTop.id] = { fx: 50, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
drawOps.length = 0;
FL.rebuild();
st = FL.state();

console.log("## Case 1 杆位移云图读入细分数据（逐子段着色）");
check("内置 3D 求解", st.ana && st.ana.is3D === true && st.ana.ok === true,
  "elems=" + ((st.ana && st.ana.elems) || []).length);
check("单杆按 NSUB=5 切为 5 子段",
  st.ana && st.ana.byMember && st.ana.byMember[0] && st.ana.byMember[0].length === 5,
  "segs=" + ((st.ana.byMember || {})[0] || []).length);
const rgbStrokes = new Set(
  drawOps.filter((o) => o.el === "cv" && o.op === "style" && o.k === "strokeStyle" && /^rgb\(/.test(o.v)).map((o) => o.v)
);
check("主窗云图出现 ≥3 种杆段颜色（旧逻辑恒为 1 种整杆色）",
  rgbStrokes.size >= 3, "distinct=" + rgbStrokes.size);

console.log("## Case 2 细分分割点（暗黄色小点，建模/位移/内力视图统一受「细分显示」控制）");
st.D.view = "model";
st.D.showAreaMesh = true;
drawOps.length = 0;
FL.rebuild();
st = FL.state();
const DOTFILL = "rgba(140,110,0,0.92)";
const dotCount = () => drawOps.filter((o) => o.el === "cv" && o.op === "arc" && o.r === 2 && o.fill === DOTFILL).length;
check("几何视图开启「细分显示」时 4 个中间细分点各绘制（共 8 个圆）",
  dotCount() === 8, "dotArcs=" + dotCount());
drawOps.length = 0;
st.D.showAreaMesh = false;
FL.rebuild();
st = FL.state();
check("几何视图关闭「细分显示」后杆内部分段点隐藏",
  dotCount() === 0, "dotArcs=" + dotCount());
st.D.showAreaMesh = true;
drawOps.length = 0;
st.D.view = "disp";
FL.rebuild();
st = FL.state();
check("位移结果视图开启「细分显示」时同步绘制杆内部分段点",
  dotCount() === 8, "dotArcs=" + dotCount());
drawOps.length = 0;
st.D.showAreaMesh = false;
FL.draw();
check("位移结果视图关闭「细分显示」后立即隐藏杆内部分段点",
  dotCount() === 0, "dotArcs=" + dotCount());
st.D.showAreaMesh = true;
drawOps.length = 0;
st.D.view = "force";
FL.draw();
check("内力结果视图开启「细分显示」时同步绘制杆内部分段点",
  dotCount() === 8, "dotArcs=" + dotCount());
drawOps.length = 0;
st.D.showAreaMesh = false;
FL.draw();
check("内力结果视图关闭「细分显示」后立即隐藏杆内部分段点",
  dotCount() === 0, "dotArcs=" + dotCount());
st.D.showAreaMesh = true;

console.log("## Case 2b 杆件母单元收缩（端部收缩 0.86，内部细分无缝连接）");
st.D.view = "model";
st.D.showAreaShrink = false;
drawOps.length = 0;
FL.draw();
const memSegsNoShrink = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && !o.closed && o.lw === 2.4 && o.pts.length === 2);
const spanLen = (segs) => {
  if (!segs.length) { return 0; }
  const p0 = segs[0].pts[0], p1 = segs[segs.length - 1].pts[1];
  return Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
};
const maxInternalGap = (segs) => {
  let mg = 0;
  for (let i = 0; i + 1 < segs.length; i++) {
    const a = segs[i].pts[1], b = segs[i + 1].pts[0];
    mg = Math.max(mg, Math.hypot(a[0] - b[0], a[1] - b[1]));
  }
  return mg;
};
const lenFull = spanLen(memSegsNoShrink);
st.D.showAreaShrink = true;
drawOps.length = 0;
FL.draw();
const memSegsShrink = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && !o.closed && o.lw === 2.4 && o.pts.length === 2);
const lenShrink = spanLen(memSegsShrink);
const memRatio = lenFull > 1e-6 ? lenShrink / lenFull : 0;
const memGap = maxInternalGap(memSegsShrink);
check("杆件收缩绘制 5 段且总长度缩至母杆 86%",
  memSegsShrink.length === 5 && Math.abs(memRatio - 0.86) < 0.01,
  "segs=" + memSegsShrink.length + " ratio=" + memRatio.toFixed(4));
check("杆件收缩后内部细分节点无缝衔接（gap=0）",
  memGap < 1e-6, "maxGap=" + memGap.toExponential(2));
st.D.showAreaShrink = false;
st.D.view = "disp";

// ---------- 加顶层楼面壳（共面 XY@z=4，参与内置 3D） + areaDiv 3x2 ----------
console.log("## Case 3/4 壳选中与细分线");
const n1 = addN(6, 0, 4, FREE), n2 = addN(6, 6, 4, FREE), n3 = addN(0, 6, 4, FREE);
st.model.areas.push({ id: st.model.nextArea++, nodes: [nTop.id, n1.id, n2.id, n3.id], etype: "shell" });
const shellId = st.model.areas[0].id;
st.areaDiv[shellId] = { nx: 3, ny: 2, hmax: 0 };
drawOps.length = 0;
FL.rebuild();
st = FL.state();
check("楼面壳 3x2 剖分为 6 子单元",
  st.ana && st.ana.areaElems && st.ana.areaElems.length === 6,
  "areaElems=" + ((st.ana && st.ana.areaElems) || []).length);
// 壳形心投影到主窗像素，调真实拾取函数
const v = globalThis.window.__view3d && globalThis.window.__view3d.cv;
check("主窗视图参数已生成", !!v, v ? v.kind : "none");
if (v) {
  const cam = (st.D.cam3 || {})[v.win] || { z: 1, px: 0, py: 0 };
  const z = Math.min(25, Math.max(0.15, cam.z || 1));
  const xb0 = (v.cw - (v.X1 - v.X0) * v.bs0) / 2, yb0 = (v.ch - (v.Y1 - v.Y0) * v.bs0) / 2;
  const SX = (u) => v.cw / 2 + (xb0 + (u - v.X0) * v.bs0 - v.cw / 2) * z + (cam.px || 0);
  const SY = (w) => v.ch / 2 + (yb0 + (v.Y1 - w) * v.bs0 - v.ch / 2) * z + (cam.py || 0);
  const pr = FL.proj3(v.kind, 3, 3, 4);
  const hit = FL.pick3D("cv", SX(pr[0]), SY(pr[1]));
  check("壳形心点中壳（真实 pickInView3）", hit && hit.area === shellId, JSON.stringify(hit));
  const miss = FL.pick3D("cv", -1000, -1000);
  check("空白处点空", miss && miss.area == null && miss.node == null && miss.member == null, JSON.stringify(miss));
  check("selectArea 链路", FL.selectArea(shellId) === shellId);
}
// 辅助：计算闭合多边形集合的外包围盒宽度
function bboxWidth(polys) {
  let minX = Infinity, maxX = -Infinity;
  polys.forEach((p) => p.pts.forEach((q) => { if (q[0] < minX) minX = q[0]; if (q[0] > maxX) maxX = q[0]; }));
  return maxX - minX;
}

console.log("## Case 5 母面级收缩（不收缩内部细分，关闭细分显示时仅显 1 片整面收缩）");
// 先取未收缩建模视图下壳外框宽度
st.D.view = "model";
st.D.showAreaShrink = false;
st.D.showAreaMesh = false;
drawOps.length = 0;
FL.draw();
const areaPolysBase = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.closed && o.pts.length >= 4 && Math.abs(o.lw - 1.5) < 0.05);
const wBase = bboxWidth(areaPolysBase);
check("建模视图关闭「细分显示」且未收缩：仅描 1 片母面外框",
  areaPolysBase.length === 1, "polys=" + areaPolysBase.length);

// 建模视图：关闭「细分显示」+ 开启「收缩」→ 仍是 1 片整面收缩（绝不拆成 6 片子面！）
st.D.showAreaShrink = true;
st.D.showAreaMesh = false;
drawOps.length = 0;
FL.draw();
const areaFillsNoMeshShrink = drawOps.filter((o) => o.el === "cv" && o.op === "fill" && o.closed && o.pts.length >= 4 && /59,130,246|37,99,235/.test(o.fill));
const areaStrokesNoMeshShrink = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.closed && o.pts.length >= 4 && Math.abs(o.lw - 1.5) < 0.05);
const wShrinkNoMesh = bboxWidth(areaStrokesNoMeshShrink);
const areaRatioNoMesh = wBase > 1e-6 ? wShrinkNoMesh / wBase : 0;
check("建模视图关闭「细分显示」+ 开启「收缩」：仅 1 片母面填充与描边，绝不出现子面拆分",
  areaFillsNoMeshShrink.length === 1 && areaStrokesNoMeshShrink.length === 1,
  "fills=" + areaFillsNoMeshShrink.length + " strokes=" + areaStrokesNoMeshShrink.length);
check("母面收缩尺寸比例严格等于 0.88",
  Math.abs(areaRatioNoMesh - 0.88) < 0.01, "ratio=" + areaRatioNoMesh.toFixed(4));

// 建模视图：开启「细分显示」+ 开启「收缩」→ 6 子单元无缝贴合在 0.88 母面内（唯一顶点数应为 (3+1)*(2+1)=12，而非 6*4=24 拆分点！）
st.D.showAreaShrink = true;
st.D.showAreaMesh = true;
drawOps.length = 0;
FL.draw();
const cellStrokesMeshShrink = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.closed && o.pts.length === 4 && Math.abs(o.lw - 1.4) < 0.05);
const uniqVerts = new Set();
cellStrokesMeshShrink.forEach((p) => p.pts.forEach((q) => uniqVerts.add(Math.round(q[0] * 100) + "," + Math.round(q[1] * 100))));
const wShrinkMesh = bboxWidth(cellStrokesMeshShrink);
const areaRatioMesh = wBase > 1e-6 ? wShrinkMesh / wBase : 0;
check("开启「细分显示」+「收缩」：6 子单元保持无缝共节点（12 个唯一顶点，非 24 个分裂点）",
  cellStrokesMeshShrink.length === 6 && uniqVerts.size === 12,
  "cells=" + cellStrokesMeshShrink.length + " uniqVerts=" + uniqVerts.size);
check("开启「细分显示」+「收缩」：整体外框仍按 0.88 收缩",
  Math.abs(areaRatioMesh - 0.88) < 0.01, "ratio=" + areaRatioMesh.toFixed(4));

// 结果位移视图：开启/关闭「细分显示」真正切换子网格描边（6 个子格描边 ↔ 1 个母面外轮廓）
st.D.view = "disp";
st.D.showAreaShrink = false;
st.D.showAreaMesh = true;
drawOps.length = 0;
FL.draw();
const dispMeshOn = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.closed && o.pts.length === 4 && Math.abs(o.lw - 1.0) < 0.05);
st.D.showAreaMesh = false;
drawOps.length = 0;
FL.draw();
const dispMeshOffCells = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.closed && o.pts.length === 4 && Math.abs(o.lw - 1.0) < 0.05);
const dispMeshOffOuter = drawOps.filter((o) => o.el === "cv" && o.op === "stroke" && o.closed && o.pts.length >= 4 && Math.abs(o.lw - 1.1) < 0.05);
check("位移结果视图「细分显示」开启→6 个内部子网格线，关闭→0 内部线 + 1 条外轮廓",
  dispMeshOn.length === 6 && dispMeshOffCells.length === 0 && dispMeshOffOuter.length === 1,
  "on=" + dispMeshOn.length + " offCells=" + dispMeshOffCells.length + " offOuter=" + dispMeshOffOuter.length);
st.D.showAreaMesh = true;

if (nFail > 0) { console.log("\nRESULT: FAIL (" + nFail + ")"); process.exit(1); }
console.log("\nRESULT: ALL PASS");
