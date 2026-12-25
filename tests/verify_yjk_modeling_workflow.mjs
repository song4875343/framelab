/* FrameLab YJK 建模体系与增删改查专项验证（纯 Node 运行）：
 *   1. 辅助轴线（两点绘制、平行多距/双向偏移、轴交点捕捉、移动/拷贝/删除）
 *   2. 节点工具（轴交点一键生点、自由放点、梁等分插点、节点移位拉动相连梁、删点级联、孤立点清理）
 *   3. 构件遇中间节点自动打断（梁/墙）、通用移动（不撕裂未选中杆件）、线性拷贝阵列、镜像拷贝
 *   4. 标准层重命名、清空、安全删除（≥1层保护、改由他层接管、连同删自然层 + 空间层 AnchorRef 平滑降级）
 *   5. 空间层增删改查（更新点/杆、删点级联、删杆/面、3D 移动与拷贝阵列、一键清空）
 *   6. UI 集成：#yjkSubTabs 三页签、#yjkRibStrip 工具组、自动切换、Undo/Redo、标准层/空间层面板渲染
 * 运行：node tests/verify_yjk_modeling_workflow.mjs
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

// ==================== 最小无头 DOM/Canvas 环境 ====================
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

function makeEl(id, tagName) {
  const cls = new Set();
  const attrs = {};
  const el = {
    _id: id, tagName: (tagName || "DIV").toUpperCase(), type: "",
    value: "", checked: false, disabled: false, textContent: "", innerHTML: "", title: "",
    width: 900, height: 640, clientWidth: 900, clientHeight: 640, scrollTop: 0,
    style: {}, dataset: {}, children: [], childNodes: [], parentNode: null, nextSibling: null,
    get firstChild() { return this.children[0] || null; },
    classList: {
      add(c) { cls.add(c); }, remove(c) { cls.delete(c); },
      toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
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
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
    },
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 640 }; },
    getContext() { return makeCtx(); },
    getAttribute(k) { return (k in attrs) ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    removeAttribute(k) { delete attrs[k]; },
    querySelector(sel) { return findAll(this, sel)[0] || null; },
    querySelectorAll(sel) { return findAll(this, sel); },
    getElementsByTagName(tag) { return findAll(this, tag); },
    dispatchEvent(evt) { this.dispatch(evt && evt.type || evt, evt); },
    closest() { return null; },
    focus() {},
    click() { this.dispatch("click"); },
    dispatch(ev, extra) {
      const fns = this._ls[ev] || [];
      const evt = Object.assign({
        target: this, currentTarget: this,
        preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}
      }, extra || {});
      for (const fn of fns) { fn.call(this, evt); }
    }
  };
  return el;
}

function matchSel(el, sel) {
  if (!el || typeof el.getAttribute !== "function") return false;
  sel = sel.trim();
  if (sel.startsWith("#")) return el._id === sel.slice(1);
  if (sel.startsWith(".")) return el.classList && el.classList.contains(sel.slice(1));
  const m = sel.match(/^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
  if (m) {
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    const v = el.getAttribute(m[2]);
    return m[3] !== undefined ? v === m[3] : v !== null;
  }
  const mc = sel.match(/^([a-zA-Z0-9_-]*)\.([a-zA-Z0-9_-]+)$/);
  if (mc) {
    if (mc[1] && el.tagName !== mc[1].toUpperCase()) return false;
    return el.classList && el.classList.contains(mc[2]);
  }
  return el.tagName === sel.toUpperCase();
}

function findAll(root, sel) {
  const parts = sel.trim().split(/\s+/);
  if (parts.length > 1) {
    let cur = [root];
    for (const p of parts) {
      const next = [];
      for (const r of cur) {
        if (p.startsWith("#")) {
          const byId = elements.get(p.slice(1));
          if (byId) next.push(byId);
        } else {
          next.push(...findAll(r, p));
        }
      }
      cur = next;
    }
    return cur;
  }
  const out = [];
  function walk(node) {
    for (const c of (node.children || [])) {
      if (matchSel(c, sel)) out.push(c);
      walk(c);
    }
  }
  walk(root);
  return out;
}

const elements = new Map();
const docBody = makeEl("body", "BODY");
function getEl(id, tag) {
  if (!elements.has(id)) {
    const e = makeEl(id, tag);
    elements.set(id, e);
    docBody.appendChild(e);
  }
  return elements.get(id);
}

// 预构建关键按钮容器，便于测试 click 事件与子元素查询
const yjkSubTabs = getEl("yjkSubTabs", "DIV");
["define", "floors", "prop", "edit"].forEach((k) => {
  const b = makeEl("ytab-" + k, "BUTTON");
  b.setAttribute("data-ytab", k);
  yjkSubTabs.appendChild(b);
});
const yjkRibStrip = getEl("yjkRibStrip", "DIV");
["axis", "node", "col", "beam", "wall", "brace", "move", "copy", "mirror"].forEach((t) => {
  const b = makeEl("ytool-" + t, "BUTTON");
  b.setAttribute("data-ytool", t);
  yjkRibStrip.appendChild(b);
});
yjkRibStrip.appendChild(getEl("yjk-undo", "BUTTON"));
yjkRibStrip.appendChild(getEl("yjk-redo", "BUTTON"));
yjkRibStrip.appendChild(getEl("yjk-rib-autoslab", "BUTTON"));
getEl("noticePopover", "DIV").classList.add("hidden");

const winListeners = {};
globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
globalThis.innerWidth = 1440;
globalThis.innerHeight = 900;
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.localStorage = { _d: {}, getItem(k) { return this._d[k] ?? null; }, setItem(k, v) { this._d[k] = String(v); }, removeItem(k) { delete this._d[k]; } };
globalThis.URL = { createObjectURL: () => "", revokeObjectURL: () => {} };
globalThis.Blob = class { constructor(p) { this.p = p; } };
globalThis.alert = () => {};
globalThis.confirm = () => true;
globalThis.prompt = () => null;
globalThis.addEventListener = (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); };
globalThis.removeEventListener = () => {};
globalThis.document = {
  body: docBody,
  documentElement: { style: {}, dataset: {} },
  activeElement: null,
  getElementById: (id) => getEl(id),
  createElement: (tag) => makeEl("dyn_" + Math.random().toString(36).slice(2, 7), tag),
  querySelector: (sel) => {
    if (sel.startsWith("#") && !sel.includes(" ")) return getEl(sel.slice(1));
    return findAll(docBody, sel)[0] || null;
  },
  querySelectorAll: (sel) => findAll(docBody, sel),
  addEventListener: (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); }
};

// 加载全部脚本
for (const f of ["load_cases.js", "column_pmm.js", "steel_toolbox.js", "design.js", "overall_report.js", "calcbook.js", "toolbox.js", "solver.js", "response_spectrum.js", "yjk_model.js", "rebar_plan.js", "yjk_ui.js", "app_io.js", "viewport_panels.js", "analysis_ui.js", "render3d.js"]) {
  new Function(readFileSync(path.join(ROOT, f), "utf8"))();
}
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainJs = scripts.map((m) => m[1]).sort((a, b) => b.length - a.length)[0];
new Function(mainJs)();

const YJK = globalThis.FrameYJK;
const YUI = globalThis.FrameYJKUI;
const FEM = globalThis.FrameSolver;
const FL = globalThis.FrameLab;

console.log("FrameLab YJK 建模体系与增删改查专项验证\n");

// ============================================================================
console.log("## 1. 辅助轴线：绘制、平行多距/双向偏移、交点捕捉、移动/拷贝/删除");
{
  const proj = YJK.createDefaultProject({ xSpacings: [6, 6], ySpacings: [6, 6], stories: 2 });
  const baseCount = YJK.gridLinesOf(proj).length; // 3 + 3 = 6
  const baseInts = YJK.gridIntersections(proj).length; // 9

  const ax1 = YJK.addAxisLine(proj, 0, 3, 12, 3, { label: "AX1" });
  check("addAxisLine 成功创建水平辅助轴线并自动进入 gridLinesOf",
    !!ax1 && proj.axisLines.length === 1 && YJK.gridLinesOf(proj).length === baseCount + 1,
    `axes=${proj.axisLines.length}, lines=${YJK.gridLinesOf(proj).length}`);

  const intsAfter = YJK.gridIntersections(proj);
  check("gridIntersections 自动包含主轴线与辅助轴线的新交点 (+3 个)",
    intsAfter.length === baseInts + 3 && intsAfter.some((p) => Math.abs(p.x - 6) < 1e-3 && Math.abs(p.y - 3) < 1e-3),
    `ints=${intsAfter.length} (was ${baseInts})`);

  // 平行偏移：从 X=0 竖轴向两侧偏移 2.5m
  const x0Line = YJK.gridLinesOf(proj).find((l) => Math.abs(l.x1) < 1e-6 && Math.abs(l.x2) < 1e-6 && Math.abs(l.y2 - l.y1) > 1);
  const offAxes = YJK.offsetAxisLine(proj, x0Line, 2.5, { count: 1, bothSides: true });
  check("offsetAxisLine 双向偏移生成 2 条平行辅助轴线 (x=±2.5m)",
    offAxes.length === 2 &&
    offAxes.some((a) => Math.abs(a.x1 - 2.5) < 1e-3) &&
    offAxes.some((a) => Math.abs(a.x1 + 2.5) < 1e-3),
    `created=${offAxes.map((a) => a.x1.toFixed(1)).join(",")}`);

  // 移动与拷贝辅助轴线
  YJK.moveStdSelection(proj, proj.stdFloors[0], { axes: [ax1.id] }, 0, 1.0);
  check("moveStdSelection 精确平移辅助轴线 (y=3 -> y=4)",
    Math.abs(ax1.y1 - 4.0) < 1e-6 && Math.abs(ax1.y2 - 4.0) < 1e-6,
    `y=${ax1.y1}`);

  const cpAx = YJK.copyStdSelection(proj, proj.stdFloors[0], { axes: [ax1.id] }, 0, 1.5, 2);
  check("copyStdSelection 拷贝阵列辅助轴线 (count=2 生成 y=5.5, 7.0)",
    cpAx.axes.length === 2 && proj.axisLines.length === 5,
    `copied=${cpAx.axes.join(",")}`);

  const nDelAx = YJK.deleteAxisLines(proj, cpAx.axes);
  check("deleteAxisLines 精确删除指定辅助轴线",
    nDelAx === 2 && proj.axisLines.length === 3,
    `deleted=${nDelAx}, left=${proj.axisLines.length}`);
}

// ============================================================================
console.log("\n## 2. 节点工具：轴交点生点、梁等分插点、移点拉梁、删点级联、清理孤立点");
{
  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 2 });
  const sf = proj.stdFloors[0];
  YJK.clearStdFloor(sf, false); // 清空所有构件与节点
  YJK.addAxisLine(proj, 0, 3, 6, 3); // 辅助轴线，增加 2 个交点 -> 共 6 个交点

  const genNodes = YJK.generateNodesFromGridIntersections(proj, sf);
  check("generateNodesFromGridIntersections 在主轴+辅助轴交点一键生成 6 个节点",
    genNodes.length === 6 && sf.nodes.length === 6,
    `nodes=${sf.nodes.length}`);

  // 放置一条从 (0,0) 到 (6,0) 的梁并等分 3 段
  const n00 = YJK.findOrAddStdNode(sf, 0, 0);
  const n60 = YJK.findOrAddStdNode(sf, 6, 0);
  const bm = YJK.addStdBeam(sf, n00.id, n60.id);
  const parts = YJK.subdivideStdBeam(sf, bm.id, 3);
  check("subdivideStdBeam 将 6m 梁等分为 3 段并自动插入 2 个中间节点 (x=2, x=4)",
    parts.length === 3 && sf.beams.length === 3 &&
    sf.nodes.some((n) => Math.abs(n.x - 2) < 1e-3 && Math.abs(n.y) < 1e-3) &&
    sf.nodes.some((n) => Math.abs(n.x - 4) < 1e-3 && Math.abs(n.y) < 1e-3),
    `segs=${parts.length}, totalNodes=${sf.nodes.length}`);

  // 移动节点直接拉动相连梁
  const midN = sf.nodes.find((n) => Math.abs(n.x - 2) < 1e-3 && Math.abs(n.y) < 1e-3);
  YJK.moveStdSelection(proj, sf, { nodes: [midN.id] }, 0.5, 0);
  check("moveStdSelection 移动节点时原地更新坐标并拉动相连梁",
    Math.abs(midN.x - 2.5) < 1e-6 && sf.beams.some((b) => b.a === midN.id || b.b === midN.id),
    `midN.x=${midN.x}`);

  // 删除该中间节点 -> 相连的 2 根梁应级联删除，剩 1 根梁
  const delN = YJK.deleteStdNodes(sf, [midN.id]);
  check("deleteStdNodes 删除节点并级联清理其相连 2 根梁",
    delN === 1 && sf.beams.length === 1,
    `deleted=${delN}, remainingBeams=${sf.beams.length}`);

  // 清理孤立节点（当前仅剩 (4,0)-(6,0) 这 1 根梁的 2 个端点被使用，其余 5 个孤立点应全被清理）
  const pruned = YJK.pruneOrphanStdNodes(sf);
  check("pruneOrphanStdNodes 仅清理孤立节点、完整保留有梁连接的端点",
    pruned === 5 && sf.nodes.length === 2,
    `pruned=${pruned}, leftNodes=${sf.nodes.length}`);
}

// ============================================================================
console.log("\n## 3. 自动打断、安全移动（不撕裂未选构件）、拷贝阵列与镜像");
{
  const proj = YJK.createDefaultProject({ xSpacings: [6, 6], ySpacings: [6], stories: 2 });
  const sf = proj.stdFloors[0];
  YJK.clearStdFloor(sf, false);
  const n0 = YJK.findOrAddStdNode(sf, 0, 0);
  const n1 = YJK.findOrAddStdNode(sf, 6, 0);
  const n2 = YJK.findOrAddStdNode(sf, 12, 0);

  // 从 n0 直接布梁到 n2，中间有 n1 -> 自动打断为 2 根梁
  const autoBms = YJK.addStdBeamAutoSplit(sf, n0.id, n2.id, { autoSplit: true });
  check("addStdBeamAutoSplit 跨越中间节点 n1 自动打断为 2 段共节点梁",
    autoBms.length === 2 && sf.beams.length === 2 &&
    autoBms[0].a === n0.id && autoBms[0].b === n1.id && autoBms[1].a === n1.id && autoBms[1].b === n2.id,
    `segs=${autoBms.length}`);

  // 同样验证墙自动打断
  const n0y = YJK.findOrAddStdNode(sf, 0, 6);
  const n1y = YJK.findOrAddStdNode(sf, 6, 6);
  const n2y = YJK.findOrAddStdNode(sf, 12, 6);
  const autoWls = YJK.addStdWallAutoSplit(sf, n0y.id, n2y.id, { autoSplit: true, t: 0.25 });
  check("addStdWallAutoSplit 跨越中间节点自动打断为 2 片剪力墙",
    autoWls.length === 2 && sf.walls.length === 2,
    `walls=${autoWls.length}`);

  // 仅选中第二段梁 autoBms[1] 向上移动 Δy=2m：不能撕裂未选中的 autoBms[0]（n1 应保持 y=0）
  YJK.moveStdSelection(proj, sf, { beams: [autoBms[1].id] }, 0, 2);
  const n1After = sf.nodes.find((n) => n.id === n1.id);
  const bm1EndA = sf.nodes.find((n) => n.id === autoBms[1].a);
  check("仅选中一根梁移动时自动分离共用节点，不撕裂相邻未选中梁",
    Math.abs(n1After.y - 0) < 1e-6 && Math.abs(bm1EndA.y - 2) < 1e-6 && autoBms[0].b === n1.id,
    `unselected n1.y=${n1After.y}, moved bm.a.y=${bm1EndA.y}`);

  // 拷贝阵列：把 autoBms[0] + 两根柱拷贝 2 份 (Δy=3m)
  const c0 = YJK.addStdColumn(sf, n0.id);
  const c1 = YJK.addStdColumn(sf, n1.id);
  const cp = YJK.copyStdSelection(proj, sf, { cols: [c0.id, c1.id], beams: [autoBms[0].id] }, 0, 3, 2);
  check("copyStdSelection 阵列 2 份生成 4 根柱 + 2 根梁且坐标精确",
    cp.cols.length === 4 && cp.beams.length === 2 &&
    sf.nodes.some((n) => Math.abs(n.x - 6) < 1e-3 && Math.abs(n.y - 6) < 1e-3),
    `copied cols=${cp.cols.length}, beams=${cp.beams.length}`);

  // 镜像拷贝：将 c0 (0,0) 沿 X=6 镜像 -> (12,0)，保留原件
  const mir = YJK.mirrorStdSelection(proj, sf, { cols: [c0.id] }, { x: 6, y: 0 }, { x: 6, y: 10 }, true);
  const mirCol = sf.columns.find((c) => c.id === mir.cols[0]);
  const mirN = mirCol && sf.nodes.find((n) => n.id === mirCol.nodeId);
  check("mirrorStdSelection 沿对称轴 X=6 精确镜像柱至 (12,0) 并保留原柱",
    mir.cols.length === 1 && mirN && Math.abs(mirN.x - 12) < 1e-3 && Math.abs(mirN.y) < 1e-3 &&
    sf.columns.some((c) => c.id === c0.id),
    `mirCol node=(${mirN && mirN.x},${mirN && mirN.y})`);
}

// ============================================================================
console.log("\n## 4. 标准层生命周期：重命名、清空、删除（接管 / 删层 + AnchorRef 降级）");
{
  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 3 });
  // createDefaultProject 默认可能生成 1 或 2 个标准层；删到只剩 1 个标准层后验证拒绝删除保护
  while (proj.stdFloors.length > 1) {
    YJK.deleteStdFloor(proj, proj.stdFloors[proj.stdFloors.length - 1].id, { mode: "reassign", targetStdFloorId: proj.stdFloors[0].id });
  }
  const blocked = YJK.deleteStdFloor(proj, proj.stdFloors[0].id);
  check("仅剩 1 个标准层时 deleteStdFloor 安全拒绝",
    blocked.ok === false && proj.stdFloors.length === 1,
    `reason=${blocked.reason}`);

  // 复制出第 2 个标准层并重命名，指定给 3F
  const sf2 = YJK.cloneStdFloor(proj, proj.stdFloors[0].id, "屋面层模板");
  YJK.renameStdFloor(proj, sf2.id, "3F屋面标准层", 4.0);
  check("renameStdFloor 同步修改名称与默认层高",
    sf2.name === "3F屋面标准层" && sf2.defaultHeight === 4.0,
    `name=${sf2.name}, h=${sf2.defaultHeight}`);

  proj.storyAssembly[2].stdFloorId = sf2.id;
  YJK.computeStoryElevations(proj);

  // 在 3F 顶部挂一个锚定空间屋盖节点和 4 根 AnchorRef 杆件
  const topSt = proj.storyAssembly[2];
  const apex = YJK.addSpaceNode(proj, 3, 3, topSt.topElev + 2.5, null);
  sf2.nodes.forEach((n) => {
    YJK.addSpaceMember(proj,
      { kind: "story", storyId: topSt.id, stdNodeId: n.id, zEnd: "top", dz: 0 },
      { kind: "space", nodeId: apex.id },
      { kind: "brace" }
    );
  });

  // 模式 A：removeStories 删除 sf2 及关联的 3F -> 空间层 4 根锚定杆应全部降级为固定 space 节点，零悬空且可编译
  const resDrop = YJK.deleteStdFloor(proj, sf2.id, { mode: "removeStories" });
  const allDegradedToSpace = proj.spaceLayer.members.every((m) => m.aRef.kind === "space" && m.bRef.kind === "space");
  const compAfterDrop = YJK.compile(proj);
  check("deleteStdFloor(removeStories) 移除标准层与自然层，空间层 AnchorRef 自动降级为 space 节点不悬空",
    resDrop.ok === true && resDrop.removedStories === 1 && proj.stdFloors.length === 1 &&
    proj.storyAssembly.length === 2 && allDegradedToSpace && compAfterDrop.model.members.length > 0,
    `stories=${proj.storyAssembly.length}, spaceNodes=${proj.spaceLayer.nodes.length}, compiledM=${compAfterDrop.model.members.length}`);

  // 模式 B：reassign 删除标准层 -> 关联自然层平滑改由另一标准层接管（清理前述悬空空间屋盖后可正常静力求解）
  YJK.clearSpaceLayer(proj);
  const sf3 = YJK.cloneStdFloor(proj, proj.stdFloors[0].id, "临时层");
  proj.storyAssembly[1].stdFloorId = sf3.id;
  // 顺便验证 reassign 模式下锚定到 2F 的空间屋盖可自动重映射继续联动不悬空
  const st2 = proj.storyAssembly[1];
  const apex2 = YJK.addSpaceNode(proj, 3, 3, st2.topElev + 2.0, null);
  sf3.nodes.forEach((n) => {
    YJK.addSpaceMember(proj,
      { kind: "story", storyId: st2.id, stdNodeId: n.id, zEnd: "top", dz: 0 },
      { kind: "space", nodeId: apex2.id },
      { kind: "brace" }
    );
  });
  const resRe = YJK.deleteStdFloor(proj, sf3.id, { mode: "reassign", targetStdFloorId: proj.stdFloors[0].id });
  const stillAnchored = proj.spaceLayer.members.every((m) => m.aRef.kind === "story" && m.aRef.storyId === st2.id);
  const compRe = YJK.compile(proj);
  const bktD = compRe.loadCaseStore.D || { memLoads: {}, nodeLoads: {}, areaLoads: {} };
  const anaRe = FEM.solve({
    model: compRe.model, NSUB: 1, AMESH: 2,
    memMat: compRe.memMat, memSec: compRe.memSec, memStiff: compRe.memStiff, memDiv: compRe.memDiv,
    memLoads: bktD.memLoads, nodeLoads: bktD.nodeLoads,
    areaMat: compRe.areaMat, areaSec: compRe.areaSec, areaDiv: compRe.areaDiv, areaLoads: bktD.areaLoads
  });
  const maxDispMm = anaRe && anaRe.res ? anaRe.res.maxDisp : NaN;
  check("deleteStdFloor(reassign) 将关联自然层改由目标标准层接管、保留空间层同位锚定且求解成功",
    resRe.ok === true && proj.storyAssembly.length === 2 && stillAnchored &&
    proj.storyAssembly[1].stdFloorId === proj.stdFloors[0].id && anaRe && anaRe.ok && isFinite(maxDispMm) && maxDispMm > 0,
    `stories=${proj.storyAssembly.length}, anchored=${stillAnchored}, maxDisp=${(maxDispMm || 0).toFixed(3)}mm`);
}

// ============================================================================
console.log("\n## 5. 空间层增删改查：点/杆编辑、删点级联、3D 移动拷贝、一键清空");
{
  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 2 });
  const sp1 = YJK.addSpaceNode(proj, 0, 0, 10);
  const sp2 = YJK.addSpaceNode(proj, 6, 0, 10);
  const sp3 = YJK.addSpaceNode(proj, 6, 6, 10);
  const spm1 = YJK.addSpaceMember(proj, { kind: "space", nodeId: sp1.id }, { kind: "space", nodeId: sp2.id });
  const spa1 = YJK.addSpaceArea(proj, [{ kind: "space", nodeId: sp1.id }, { kind: "space", nodeId: sp2.id }, { kind: "space", nodeId: sp3.id }]);

  YJK.updateSpaceNode(proj, sp1.id, { x: 1, z: 11 });
  YJK.updateSpaceMember(proj, spm1.id, { kind: "beam" });
  check("updateSpaceNode / updateSpaceMember 精确更新坐标与类型",
    sp1.x === 1 && sp1.z === 11 && spm1.kind === "beam",
    `sp1=(${sp1.x},${sp1.y},${sp1.z}), kind=${spm1.kind}`);

  // 3D 拷贝阵列 [sp1, sp2] + spm1
  const cpSp = YJK.transformSpaceNodes(proj, [sp1.id, sp2.id], 0, 0, 2.5, true, 2);
  check("transformSpaceNodes 3D 拷贝 2 份自动复制节点与内部相连空间杆",
    cpSp.length === 4 && proj.spaceLayer.nodes.length === 7 && proj.spaceLayer.members.length === 3,
    `nodes=${proj.spaceLayer.nodes.length}, members=${proj.spaceLayer.members.length}`);

  // 删除 sp1 -> 级联删除关联的 spm1 和 spa1
  YJK.deleteSpaceNode(proj, sp1.id);
  check("deleteSpaceNode 级联清理相连空间杆与空间面",
    !proj.spaceLayer.nodes.some((n) => n.id === sp1.id) &&
    !proj.spaceLayer.members.some((m) => m.id === spm1.id) &&
    !proj.spaceLayer.areas.some((a) => a.id === spa1.id),
    `left nodes=${proj.spaceLayer.nodes.length}, mems=${proj.spaceLayer.members.length}, areas=${proj.spaceLayer.areas.length}`);

  // 一键清空空间层
  YJK.clearSpaceLayer(proj);
  check("clearSpaceLayer 一键清空空间层全部节点/杆件/面",
    proj.spaceLayer.nodes.length === 0 && proj.spaceLayer.members.length === 0 && proj.spaceLayer.areas.length === 0,
    "spaceLayer empty");
}

// ============================================================================
console.log("\n## 6. index.html + yjk_ui.js 界面集成（三页签、工具栏、撤销重做、删除与编辑）");
{
  const hasSubTabsHtml = html.includes('id="yjkSubTabs"') && html.includes('data-ytab="define"') && html.includes('data-ytab="floors"') && html.includes('data-ytab="prop"') && html.includes('data-ytab="edit"');
  const hasRibToolsHtml = html.includes('data-ytool="axis"') && html.includes('data-ytool="node"') &&
    html.includes('data-ytool="col"') && html.includes('data-ytool="beam"') && html.includes('data-ytool="wall"') &&
    html.includes('data-ytool="brace"') && html.includes('data-ytool="loadCopy"');
  check("index.html 完整包含 #yjkSubTabs 四页签与 #yjkRibStrip 建模工具按钮",
    hasSubTabsHtml && hasRibToolsHtml);

  // 进入 YJK 模式
  const proj = YJK.createDefaultProject({ xSpacings: [6, 6], ySpacings: [6], stories: 2 });
  while (proj.stdFloors.length > 1) {
    YJK.deleteStdFloor(proj, proj.stdFloors[proj.stdFloors.length - 1].id, { mode: "reassign", targetStdFloorId: proj.stdFloors[0].id });
  }
  YJK.cloneStdFloor(proj, proj.stdFloors[0].id, "屋面层");
  FL.state().D.menu = "model";
  FL.yjk.enterWithProject(proj, "test");

  // 1) 楼层页渲染：包含标准层行内操作（重命名/复制/清空/删除）与空间层清空按钮
  YUI.setPanelTab("floors");
  const mgr = getEl("yjkManagerCard");
  check("「楼层」页签渲染标准层行内操作（✎/❐/清/✕）与空间层子列表",
    mgr.innerHTML.includes("yjk-sf-ren") && mgr.innerHTML.includes("yjk-sf-clr") &&
    mgr.innerHTML.includes("yjk-sf-del") && mgr.innerHTML.includes("yjk-clear-space"));

  // 2) 点击辅助轴线工具自动切换到「属性」页签并渲染两点/偏移面板
  YUI.setTool("axis");
  const propTabBtn = yjkSubTabs.querySelector('[data-ytab="prop"]');
  check("选择辅助轴线工具自动切换左侧至「属性」页并渲染两点/偏移面板",
    propTabBtn && propTabBtn.classList.contains("active") &&
    mgr.innerHTML.includes("两点绘轴") && mgr.innerHTML.includes("平行偏移"));

  // 3) 切换至节点工具并验证一键轴交点生点 + 孤立点清理按钮
  YUI.setTool("node");
  check("选择节点工具在「布置」页渲染节点坐标输入、轴交点生点与清理孤立点",
    mgr.innerHTML.includes("ynd-gen-grid") && mgr.innerHTML.includes("ynd-prune"));

  // 4) 编辑页空选与多选渲染
  const sf0 = proj.stdFloors[0];
  YUI.setPanelTab("edit");
  check("未选中对象时「编辑」页渲染快捷选择胶囊（全选本层/选全部柱/梁/点/轴）",
    mgr.innerHTML.includes('data-qsel="all"') && mgr.innerHTML.includes('data-qsel="cols"'));

  const selSet = YUI.getSelSet();
  selSet.cols = [sf0.columns[0].id, sf0.columns[1].id];
  YUI.setTool("select");
  selSet.cols = [sf0.columns[0].id, sf0.columns[1].id];
  YUI.setPanelTab("edit");
  const editHtml = mgr.innerHTML;
  YUI.setPanelTab("prop");
  const propHtml = mgr.innerHTML;
  check("多选柱时「属性/编辑」页渲染批量柱属性与移动/拷贝/镜像/删除区",
    propHtml.includes("yp-apply-bcol") && editHtml.includes("yx-move") &&
    editHtml.includes("yx-copy") && editHtml.includes("yx-mir-x") &&
    editHtml.includes("yp-del-sel"));

  // 5) 在楼层页删除未组装标准层后验证 Undo / Redo 精确恢复与重做
  const curProj = FL.yjk.getProject();
  const sfExtra = curProj.stdFloors[1];
  const sfCountBefore = curProj.stdFloors.length;
  YUI.openDeleteStdFloorModal(sfExtra.id);
  const sfCountAfterDel = FL.yjk.getProject().stdFloors.length;
  YUI.undo();
  const sfCountAfterUndo = FL.yjk.getProject().stdFloors.length;
  YUI.redo();
  const sfCountAfterRedo = FL.yjk.getProject().stdFloors.length;
  check("openDeleteStdFloorModal 删除未组装标准层后，Undo/Redo 精确恢复与重做",
    sfCountBefore === 2 && sfCountAfterDel === 1 && sfCountAfterUndo === 2 && sfCountAfterRedo === 1,
    `before=${sfCountBefore} -> del=${sfCountAfterDel} -> undo=${sfCountAfterUndo} -> redo=${sfCountAfterRedo}`);

  // 6) 验证 YJK 平面状态下主图右侧中间标准层上下切换按钮 (#slicenav)
  YUI.undo(); // 恢复至 2 个标准层
  const sliceNav = getEl("slicenav");
  const sliceUp = getEl("slice-up");
  const sliceDn = getEl("slice-dn");
  const slicePk = getEl("slice-pick");
  const sfId0 = FL.yjk.getProject().stdFloors[0].id;
  const sfId1 = FL.yjk.getProject().stdFloors[1].id;
  YUI.setViewTarget("std", sfId0);
  check("YJK 建模平面状态下右侧标准层导航 #slicenav 显示且显示 1/2，底/顶按钮支持下切支座层",
    sliceNav.style.display === "flex" && slicePk.textContent === "1/2" &&
    sliceDn.disabled === false && sliceUp.disabled === false,
    `display=${sliceNav.style.display}, idx=${slicePk.textContent}, dnDis=${sliceDn.disabled}, upDis=${sliceUp.disabled}`);
  sliceDn.click();
  check("点击主图右侧 ▼ 按钮从 1/2 切至支座层，指示显示「基」且底部禁用",
    FL.yjk.getProject().activeViewTarget.kind === "support" && slicePk.textContent === "基" &&
    sliceDn.disabled === true && sliceUp.disabled === false,
    `kind=${FL.yjk.getProject().activeViewTarget.kind}, idx=${slicePk.textContent}, dnDis=${sliceDn.disabled}`);
  sliceUp.click();
  check("点击主图右侧 ▲ 按钮从支座层返回 1/2 标准层",
    FL.yjk.getProject().activeViewTarget.id === sfId0 && slicePk.textContent === "1/2",
    `active=${FL.yjk.getProject().activeViewTarget.id}, idx=${slicePk.textContent}`);
  sliceUp.click();
  check("点击主图右侧 ▲ 按钮切换至上一标准层，按钮状态与指示更新为 2/2",
    FL.yjk.getProject().activeViewTarget.id === sfId1 && slicePk.textContent === "2/2" &&
    sliceUp.disabled === true && sliceDn.disabled === false,
    `active=${FL.yjk.getProject().activeViewTarget.id}, idx=${slicePk.textContent}`);
  sliceDn.click();
  check("点击主图右侧 ▼ 按钮切回下一标准层，指示恢复 1/2",
    FL.yjk.getProject().activeViewTarget.id === sfId0 && slicePk.textContent === "1/2",
    `active=${FL.yjk.getProject().activeViewTarget.id}`);

  // 7) 验证 YJK 平面配筋图层复数 key 归一化、板与梁柱墙核互斥 & #rebarPlanBar CSS 防溢出
  YUI.setRebarLayer("beams", false);
  YUI.setRebarLayer("columns", false);
  const yjkLayers = YUI.getRebarLayers();
  check("FrameYJKUI.setRebarLayer 正确归一化复数 key（beams/columns -> beam/col，默认板互斥关闭）",
    yjkLayers.beam === false && yjkLayers.beams === false &&
    yjkLayers.col === false && yjkLayers.columns === false &&
    yjkLayers.wall === true && yjkLayers.slab === false && yjkLayers.slabs === false);
  YUI.setRebarLayer("beams", true);
  YUI.setRebarLayer("columns", true);
  const yjkSlabOn = YUI.toggleRebarLayer("slabs");
  const yjkSlabOff = YUI.toggleRebarLayer("slabs");
  check("FrameYJKUI.toggleRebarLayer 严格执行板与梁柱墙核互斥并可一键恢复",
    yjkSlabOn.slabs === true && yjkSlabOn.beams === false && yjkSlabOn.columns === false && yjkSlabOn.walls === false && yjkSlabOn.joints === false &&
    yjkSlabOff.slabs === false && yjkSlabOff.beams === true && yjkSlabOff.columns === true && yjkSlabOff.walls === true);

  const appCss = readFileSync(path.join(ROOT, "app.css"), "utf8");
  const rpCssBlock = appCss.slice(appCss.indexOf("#rebarPlanBar {"), appCss.indexOf("#rebarPlanBar button {"));
  check("#rebarPlanBar 与内部 select 已修复宽度自适应（width: max-content + select width: auto），不再出现按钮溢出工具条",
    rpCssBlock.includes("width: max-content") && rpCssBlock.includes("width: auto") &&
    !appCss.includes("body.yjk-plan2d #slicenav { display: none !important; }"));

  // 验证 2D 平面绘制不抛异常
  let drawErr = null;
  try { YUI.drawPlanView("cv"); } catch (e) { drawErr = e; }
  check("YJK 2D 标准层平面渲染器（含辅助轴线/多选/框选/捕捉）运行零异常", !drawErr, drawErr ? String(drawErr) : "ok");
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
