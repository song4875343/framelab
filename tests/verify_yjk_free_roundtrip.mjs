/* 专项验证：YJK ⇄ 自由模式（模型模式）双向转换零丢失（楼板厚度/导荷模式/板荷载/自动板自重/梁端铰接/梁与节点荷载/原地脱壳再转回）
 * 运行：node tests/verify_yjk_free_roundtrip.mjs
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

// ---- 最小 DOM 仿真环境（复用 index.html 完整宿主桥接） ----
function makeCtx() {
  const store = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, globalAlpha: 1 };
  return new Proxy(store, {
    get(t, k) {
      if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
      if (k === "getImageData") return () => ({ data: [] });
      if (k === "createLinearGradient") return () => ({ addColorStop() {} });
      if (k in t) return t[k];
      return () => undefined;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}
function makeEl(id, tag = "div") {
  const cls = new Set(), attrs = {};
  const el = {
    _id: id, tagName: tag.toUpperCase(), value: "", checked: false, textContent: "", innerHTML: "", title: "",
    width: 900, height: 640, clientWidth: 900, clientHeight: 640, offsetWidth: 200, scrollTop: 0,
    style: {}, dataset: {}, children: [], childNodes: [], parentNode: null, nextSibling: null,
    classList: {
      add(...cs) { cs.forEach(c => cls.add(c)); },
      remove(...cs) { cs.forEach(c => cls.delete(c)); },
      toggle(c, f) { if (f === undefined) { if (cls.has(c)) cls.delete(c); else cls.add(c); } else if (f) cls.add(c); else cls.delete(c); },
      contains(c) { return cls.has(c); },
    },
    get className() { return [...cls].join(" "); },
    set className(v) { cls.clear(); String(v || "").split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); },
    _listeners: {},
    addEventListener(ev, fn) { (el._listeners[ev] ||= []).push(fn); },
    removeEventListener() {},
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    setAttribute(k, v) { attrs[k] = String(v); },
    removeAttribute(k) { delete attrs[k]; },
    hasAttribute(k) { return k in attrs; },
    appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
    insertBefore(c) { el.children.push(c); c.parentNode = el; return c; },
    removeChild(c) { const i = el.children.indexOf(c); if (i >= 0) el.children.splice(i, 1); return c; },
    remove() {},
    contains(t) { return t === el || el.children.some(c => c && c.contains && c.contains(t)); },
    closest() { return null; },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll() { return []; },
    getElementsByTagName() { return []; },
    getElementsByClassName() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: el.clientWidth, height: el.clientHeight, right: el.clientWidth, bottom: el.clientHeight }; },
    focus() {}, blur() {}, click() {},
    getContext() { return el._ctx || (el._ctx = makeCtx()); },
  };
  return el;
}

const byId = {};
for (const m of html.matchAll(/<([a-z0-9]+)\b[^>]*\bid="([^"]+)"[^>]*>/gi)) {
  const tag = m[1], id = m[2], raw = m[0];
  if (byId[id]) continue;
  const el = makeEl(id, tag);
  for (const am of raw.matchAll(/\s(data-[a-z0-9-]+|type|value|min|max|step)="([^"]*)"/gi)) el.setAttribute(am[1], am[2]);
  const cm = raw.match(/\bclass="([^"]*)"/i);
  if (cm) cm[1].split(/\s+/).filter(Boolean).forEach(c => el.classList.add(c));
  if (/\bchecked\b/i.test(raw)) el.checked = true;
  byId[id] = el;
}
if (byId["top-gscale"]) byId["top-gscale"].value = "1";
if (byId["s-mag"]) byId["s-mag"].value = "1";
if (byId["s-dsc"]) byId["s-dsc"].value = "1";
if (byId["s-lsc"]) byId["s-lsc"].value = "1";

globalThis.window = globalThis;
globalThis.devicePixelRatio = 1;
globalThis.innerWidth = 1440;
globalThis.innerHeight = 900;
globalThis.localStorage = { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.alert = () => {};
globalThis.confirm = () => true;
globalThis.prompt = () => "";
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
const bodyEl = makeEl("__body", "body");
globalThis.document = {
  body: bodyEl, documentElement: makeEl("__html", "html"), activeElement: bodyEl, title: "",
  getElementById(id) { return byId[id] || null; },
  createElement(tag) { return makeEl("", tag); },
  querySelector() { return null; },
  querySelectorAll() { return []; },
  addEventListener() {}, removeEventListener() {},
};

const scriptOrder = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)].map(m => m[1]);
for (const f of scriptOrder) {
  (0, eval)(readFileSync(path.join(ROOT, f), "utf8"));
}
const inlineScripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
  .filter(m => !/\bsrc=/.test(m[0]))
  .map(m => m[1]);
const mainSrc = inlineScripts.join("\n;\n").replace(/\}\)\(\);\s*$/, `
  globalThis.__RT__ = {
    getD: () => D,
    getModel: () => model,
    getMaps: () => ({ memMat, memSec, memReleases, areaMat, areaSec, loadCaseStore }),
    getYJKProj: () => yjkProject,
    enterYJK: (proj) => enterYJKWithProject(proj),
    bakeToFree: (opts) => bakeYJKToFree(opts),
    getFreeState: () => ({
      model, memMat, memSec, memRebar, memStiff, memReleases, memEcc, memDesignKind,
      areaMat, areaSec, areaRebar, loadCaseStore, memLoads, nodeLoads, areaLoads,
      autoSlabSelfWeight: effectiveAutoSlabSW()
    }),
    getDocCount: () => docs.length,
    switchToDocIdx: (i) => switchToDoc(docs[i].id),
    effectiveAutoSlabSW: () => effectiveAutoSlabSW(),
  };
})();
`);
(0, eval)(mainSrc);

const RT = globalThis.__RT__;
const YJK = globalThis.FrameYJK;
const LC = globalThis.FrameLoadCases;

function sumTotalFz(model, areaMat, areaSec, bucket, cid, autoSlabSW) {
  const b = LC.distributeFreeSlabsToBucket(bucket, cid, model, areaMat, areaSec, { autoSlabSelfWeight: autoSlabSW });
  const nMap = Object.fromEntries(model.nodes.map(n => [n.id, n]));
  let total = 0;
  for (const m of model.members) {
    const A = nMap[m.a], B = nMap[m.b];
    if (!A || !B) continue;
    const L = Math.hypot(B.x - A.x, (B.y || 0) - (A.y || 0), (B.z || 0) - (A.z || 0));
    for (const ld of (b.memLoads[m.id] || [])) {
      if (ld.type === "udl") total += ld.q * L;
      else if (ld.type === "point") total += ld.P;
      else if (ld.type === "trap") total += 0.5 * (ld.q1 + ld.q2) * (ld.d - ld.c);
    }
  }
  for (const nl of Object.values(b.nodeLoads || {})) total += (nl.fz || 0);
  // 有限元壳板面载积分
  for (const a of (model.areas || [])) {
    if (a.etype === "slab") continue;
    const al = b.areaLoads && b.areaLoads[a.id];
    if (!al || !al.qz) continue;
    const pts = a.nodes.map(id => nMap[id]).filter(Boolean);
    let area2 = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      area2 += p.x * (q.y || 0) - (q.x) * (p.y || 0);
    }
    total += al.qz * Math.abs(area2) * 0.5;
  }
  return total;
}

// ============================================================================
console.log("## 1. YJK → 自由模式（派生新标签页 & 原地脱壳）→ 再转回 YJK（含开启/关闭自动板自重）");
// ============================================================================
for (const autoSW of [true, false]) {
  const proj = YJK.createDefaultProject({ xSpacings: [6, 6], ySpacings: [6], stories: 2, autoSlabSelfWeight: autoSW });
  const sf = proj.stdFloors[0];
  // 第 1 块板：双向导荷，t=0.14，D=-3.5, L=-2.5
  sf.slabs[0].t = 0.14;
  sf.slabs[0].loadMode = "twoWay";
  sf.slabs[0].loads = { D: -3.5, L: -2.5 };
  // 第 2 块板：单向X导荷，t=0.16，D=-4.0, L=0（刻意测试 L=0 不被默认 -2 篡改！）
  sf.slabs[1].t = 0.16;
  sf.slabs[1].loadMode = "oneWayX";
  sf.slabs[1].loads = { D: -4.0, L: 0 };
  // 第 1 根梁：两端铰接释放 + 手工梁均布荷载
  sf.beams[0].releaseA = true;
  sf.beams[0].releaseB = true;
  sf.beams[0].loads = { D: [{ type: "udl", q: -8.0 }], L: [{ type: "udl", q: -1.5 }], Wx: [], Wy: [], Ex: [], Ey: [] };
  // 节点集中荷载
  sf.nodeLoads.D[sf.nodes[0].id] = { fx: 12, fy: 0, fz: -25, mx: 0, my: 0, mz: 0 };

  RT.enterYJK(proj);
  const origMaps = RT.getMaps();
  const origFzD = sumTotalFz(RT.getModel(), origMaps.areaMat, origMaps.areaSec, origMaps.loadCaseStore.D, "D", RT.effectiveAutoSlabSW());
  const origFzL = sumTotalFz(RT.getModel(), origMaps.areaMat, origMaps.areaSec, origMaps.loadCaseStore.L, "L", RT.effectiveAutoSlabSW());

  // A. YJK → Free（原地脱壳）
  RT.bakeToFree({ newTab: false });
  const freeModel = RT.getModel();
  const freeMaps = RT.getMaps();
  const freeSlabs = freeModel.areas.filter(a => a.etype === "slab");
  const freeFzD = sumTotalFz(freeModel, freeMaps.areaMat, freeMaps.areaSec, freeMaps.loadCaseStore.D, "D", RT.effectiveAutoSlabSW());
  const freeFzL = sumTotalFz(freeModel, freeMaps.areaMat, freeMaps.areaSec, freeMaps.loadCaseStore.L, "L", RT.effectiveAutoSlabSW());

  check(`[autoSW=${autoSW}] YJK→自由原地脱壳：保留全部 4 块导荷板且板厚/导荷模式/自动板自重开关一致`,
    freeSlabs.length === 4 &&
    RT.getYJKProj() === null &&
    RT.effectiveAutoSlabSW() === autoSW &&
    freeSlabs.some(a => a.loadMode === "twoWay" && Math.abs(freeMaps.areaSec[a.id].t - 0.14) < 1e-6) &&
    freeSlabs.some(a => a.loadMode === "oneWayX" && Math.abs(freeMaps.areaSec[a.id].t - 0.16) < 1e-6),
    `slabs=${freeSlabs.length}, yjkProj=${RT.getYJKProj()}, autoSW=${RT.effectiveAutoSlabSW()}`);

  check(`[autoSW=${autoSW}] YJK→自由原地脱壳：D/L 总竖向荷载严格守恒`,
    Math.abs(freeFzD - origFzD) < 1e-2 && Math.abs(freeFzL - origFzL) < 1e-2,
    `D: ${origFzD.toFixed(2)} -> ${freeFzD.toFixed(2)}, L: ${origFzL.toFixed(2)} -> ${freeFzL.toFixed(2)}`);

  // 在自由模式修改一块板的厚度和荷载，验证再转回 YJK 时保留自由模式的修改（不会被旧 yjkProject 覆盖）
  const editArea = freeSlabs.find(a => a.loadMode === "oneWayX");
  freeMaps.areaSec[editArea.id].t = 0.18;
  freeMaps.loadCaseStore.D.areaLoads[editArea.id] = { qx: 0, qy: 0, qz: -4.5, isSurface: true };
  // 校验修改后自由模式下的 D/L 荷载基准
  const editedFreeFzD = sumTotalFz(freeModel, freeMaps.areaMat, freeMaps.areaSec, freeMaps.loadCaseStore.D, "D", RT.effectiveAutoSlabSW());
  const editedFreeFzL = sumTotalFz(freeModel, freeMaps.areaMat, freeMaps.areaSec, freeMaps.loadCaseStore.L, "L", RT.effectiveAutoSlabSW());

  // B. 自由模式 → YJK（fromFreeModel）
  const freeSt = RT.getFreeState();
  const rev = YJK.fromFreeModel(freeSt, { autoSlabSelfWeight: freeSt.autoSlabSelfWeight });
  RT.enterYJK(rev.yjkProject);
  const backProj = RT.getYJKProj();
  const allBackSlabs = backProj.stdFloors.flatMap(s => s.slabs);
  const backMaps = RT.getMaps();
  const backFzD = sumTotalFz(RT.getModel(), backMaps.areaMat, backMaps.areaSec, backMaps.loadCaseStore.D, "D", RT.effectiveAutoSlabSW());
  const backFzL = sumTotalFz(RT.getModel(), backMaps.areaMat, backMaps.areaSec, backMaps.loadCaseStore.L, "L", RT.effectiveAutoSlabSW());

  const hasTwoWay = allBackSlabs.some(s => s.loadMode === "twoWay" && Math.abs(s.t - 0.14) < 1e-6 && Math.abs(s.loads.D - (-3.5)) < 1e-6 && Math.abs(s.loads.L - (-2.5)) < 1e-6);
  const hasOneWayEdited = allBackSlabs.some(s => s.loadMode === "oneWayX" && Math.abs(s.t - 0.18) < 1e-6 && Math.abs(s.loads.D - (-4.5)) < 1e-6 && Math.abs(s.loads.L) < 1e-6);
  const hasRelease = backProj.stdFloors.some(s => s.beams.some(b => b.releaseA && b.releaseB));

  check(`[autoSW=${autoSW}] 自由→YJK：精确还原导荷模式(twoWay/oneWayX)、自由模式改后的板厚(0.18)/荷载(D=-4.5,L=0)且无假默认荷载`,
    hasTwoWay && hasOneWayEdited && backProj.autoSlabSelfWeight === autoSW,
    `twoWay=${hasTwoWay}, oneWayEdited=${hasOneWayEdited}, autoSW=${backProj.autoSlabSelfWeight}`);

  check(`[autoSW=${autoSW}] 自由→YJK：保留梁端铰接释放 (releaseA/releaseB)`, hasRelease);

  check(`[autoSW=${autoSW}] 自由→YJK 再编译：D/L 总竖向荷载与修改后自由模型精确守恒`,
    Math.abs(backFzD - editedFreeFzD) < 1e-2 && Math.abs(backFzL - editedFreeFzL) < 1e-2,
    `D: ${editedFreeFzD.toFixed(2)} -> ${backFzD.toFixed(2)}, L: ${editedFreeFzL.toFixed(2)} -> ${backFzL.toFixed(2)}`);
}

// ============================================================================
console.log("\n## 2. YJK → 自由模式（派生新标签页）原标签页与新标签页均无损");
// ============================================================================
{
  const proj = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 2, autoSlabSelfWeight: true });
  proj.stdFloors[0].slabs[0].t = 0.15;
  proj.stdFloors[0].slabs[0].loads = { D: -2.5, L: -2.0 };
  RT.enterYJK(proj);
  const docsBefore = RT.getDocCount();
  RT.bakeToFree({ newTab: true });
  const sf2ExpD = proj.stdFloors[1].slabs[0].loads.D;
  const sf2ExpT = proj.stdFloors[1].slabs[0].t;
  const newSlabs = RT.getModel().areas.filter(a => a.etype === "slab");
  const newMaps = RT.getMaps();
  const hasSf1 = newSlabs.some(a => Math.abs(newMaps.areaSec[a.id].t - 0.15) < 1e-6 && Math.abs(newMaps.loadCaseStore.D.areaLoads[a.id].qz - (-2.5)) < 1e-6);
  const hasSf2 = newSlabs.some(a => Math.abs(newMaps.areaSec[a.id].t - sf2ExpT) < 1e-6 && Math.abs(newMaps.loadCaseStore.D.areaLoads[a.id].qz - sf2ExpD) < 1e-6);
  check("派生新标签页：新标签进入自由模式并保留 SF1 与 SF2 全部导荷板与荷载",
    RT.getDocCount() === docsBefore + 1 &&
    RT.getD().modelMode === "free" &&
    newSlabs.length === 2 && hasSf1 && hasSf2,
    `slabs=${newSlabs.length}, hasSf1=${hasSf1}, hasSf2=${hasSf2}`);
}

// ============================================================================
console.log("\n## 3. 有限元壳板 (femShell) 往返 + 单层纯平面楼盖（仅 1 个标高）转 YJK");
// ============================================================================
{
  // 3A. femShell 在 autoSlabSelfWeight=true 下往返不双计板自重
  const projSh = YJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1, autoSlabSelfWeight: true });
  projSh.stdFloors[0].slabs[0].t = 0.20;
  projSh.stdFloors[0].slabs[0].loadMode = "femShell";
  projSh.stdFloors[0].slabs[0].loads = { D: -2.0, L: -3.0 };
  RT.enterYJK(projSh);
  RT.bakeToFree({ newTab: false });
  const revSh = YJK.fromFreeModel(RT.getFreeState());
  const slSh = revSh.yjkProject.stdFloors[0].slabs[0];
  check("femShell 壳板开启自动板自重下往返：保持 femShell 且附加恒载 D=-2.0 不双计板自重",
    slSh && slSh.loadMode === "femShell" && Math.abs(slSh.loads.D - (-2.0)) < 1e-4 && Math.abs(slSh.loads.L - (-3.0)) < 1e-4,
    slSh ? `mode=${slSh.loadMode}, D=${slSh.loads.D}, L=${slSh.loads.L}` : "null");

  // 3B. 单层自由模型（仅 1 个 Z 标高平面的梁+导荷板）转 YJK：自动补底层使梁板全部落入标准层 SF1 而非空白
  const singleModel = {
    nodes: [
      { id: 1, x: 0, y: 0, z: 3.6, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } },
      { id: 2, x: 6, y: 0, z: 3.6, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } },
      { id: 3, x: 6, y: 6, z: 3.6, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } },
      { id: 4, x: 0, y: 6, z: 3.6, bc: { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false } },
    ],
    members: [
      { id: 1, a: 1, b: 2, type: "beam" }, { id: 2, a: 2, b: 3, type: "beam" },
      { id: 3, a: 3, b: 4, type: "beam" }, { id: 4, a: 4, b: 1, type: "beam" },
    ],
    areas: [{ id: 1, nodes: [1, 2, 3, 4], etype: "slab", loadMode: "twoWay" }],
  };
  const revSingle = YJK.fromFreeModel({
    model: singleModel,
    areaSec: { 1: { t: 0.14, kind: "slab-transfer" } },
    areaMat: { 1: { label: "C30", E: 3e7, nu: 0.2 } },
    loadCaseStore: {
      D: { memLoads: {}, nodeLoads: {}, areaLoads: { 1: { qx: 0, qy: 0, qz: -3.0, isSurface: true } } },
      L: { memLoads: {}, nodeLoads: {}, areaLoads: { 1: { qx: 0, qy: 0, qz: -2.0, isSurface: true } } },
    },
    autoSlabSelfWeight: true,
  });
  const sf1 = revSingle.yjkProject.stdFloors[0];
  check("单层水平自由模型（仅 1 个标高）转 YJK：全部 4 梁与 1 板归入标准层 SF1 且荷载完好",
    sf1.beams.length === 4 && sf1.slabs.length === 1 &&
    sf1.slabs[0].loadMode === "twoWay" && Math.abs(sf1.slabs[0].t - 0.14) < 1e-6 &&
    Math.abs(sf1.slabs[0].loads.D - (-3.0)) < 1e-6 && Math.abs(sf1.slabs[0].loads.L - (-2.0)) < 1e-6,
    `beams=${sf1.beams.length}, slabs=${sf1.slabs.length}, loads=${JSON.stringify(sf1.slabs[0]?.loads)}`);
}

console.log("\n========================================");
console.log(`结果：${nPass} PASS / ${nFail} FAIL`);
process.exit(nFail > 0 ? 1 : 0);
