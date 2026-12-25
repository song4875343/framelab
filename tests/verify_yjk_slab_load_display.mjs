/* FrameLab YJK 楼板导荷修复专项验证（修复项 2 / 3 / 4，纯 Node 运行）：
 *   1. 修复项 4：先建板后等分打断梁 / 先打断梁再识别板 / 缺半边梁时的共线子梁导荷与 100% 静力守恒
 *   2. 修复项 3：3D 视图 trap 荷载叠加包络、浅色主题高对比配色、峰值标注（无 q=0.0）与查看/编辑工况双向联动
 *   3. 修复项 2：YJK 梁属性面板（建模 & 荷载菜单）楼板导荷明细 + 3D 选中梁 #ml-list 荷载明细
 * 运行：node tests/verify_yjk_slab_load_display.mjs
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

function sumCaseVerticalForce(compiled, cid) {
  const bucket = compiled.loadCaseStore[cid] || { memLoads: {}, nodeLoads: {}, areaLoads: {} };
  let fMem = 0, fNode = 0;
  for (const mid of Object.keys(bucket.memLoads || {})) {
    for (const ld of bucket.memLoads[mid] || []) {
      if (ld.type === "trap") fMem += 0.5 * ((ld.q1 || 0) + (ld.q2 || 0)) * ((ld.d || 0) - (ld.c || 0));
      else if (ld.type === "udl") {
        const m = compiled.model.members.find((x) => x.id === +mid);
        fMem += (ld.q || 0) * (m ? m.L : 0);
      } else if (ld.type === "point") fMem += (ld.P || 0);
    }
  }
  for (const nid of Object.keys(bucket.nodeLoads || {})) {
    fNode += (bucket.nodeLoads[nid] && bucket.nodeLoads[nid].fz) || 0;
  }
  return { fMem, fNode, total: fMem + fNode };
}

// ==================== 无头 DOM/Canvas 环境 ====================
const html = readFileSync(path.join(ROOT, "index.html"), "utf8");
const drawLog = { texts: [], strokes: [], fills: [] };

function makeCtx() {
  const store = { font: "", fillStyle: "", strokeStyle: "", lineWidth: 1, textAlign: "left", textBaseline: "alphabetic", globalAlpha: 1 };
  return new Proxy(store, {
    get(t, k) {
      if (k === "measureText") return (s) => ({ width: String(s || "").length * 6 });
      if (k === "getImageData") return () => ({ data: [] });
      if (k === "createLinearGradient") return () => ({ addColorStop() {} });
      if (k === "fillText") return (txt) => { drawLog.texts.push({ txt: String(txt), color: t.fillStyle }); };
      if (k === "stroke") return () => { drawLog.strokes.push(t.strokeStyle); };
      if (k === "fill") return () => { drawLog.fills.push(t.fillStyle); };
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
  const out = [];
  for (const part of sel.split(",")) {
    const seq = part.trim().split(/\s+/);
    let cur = [root];
    for (const p of seq) {
      const next = [];
      for (const r of cur) {
        const walk = (node) => {
          for (const c of node.children || []) {
            if (matchSel(c, p)) next.push(c);
            walk(c);
          }
        };
        walk(r);
      }
      cur = next;
    }
    for (const n of cur) if (!out.includes(n)) out.push(n);
  }
  return out;
}

const byId = new Map();
const bodyEl = makeEl("__body", "BODY");
const docEl = makeEl("__html", "HTML");
docEl.appendChild(bodyEl);

// 解析 index.html 中带 id / data-lc 等节点骨架
const tagRe = /<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
let tm;
while ((tm = tagRe.exec(html)) !== null) {
  const tag = tm[1], attrStr = tm[2];
  const idM = attrStr.match(/\bid="([^"]+)"/);
  if (idM) {
    const el = makeEl(idM[1], tag);
    if (/\bchecked\b/.test(attrStr)) el.checked = true;
    const valM = attrStr.match(/\bvalue="([^"]*)"/);
    if (valM) el.value = valM[1];
    const clsM = attrStr.match(/\bclass="([^"]*)"/);
    if (clsM) clsM[1].split(/\s+/).filter(Boolean).forEach((c) => el.classList.add(c));
    byId.set(idM[1], el);
    bodyEl.appendChild(el);
  }
}

const winListeners = {};
globalThis.window = globalThis;
globalThis.addEventListener = (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); };
globalThis.removeEventListener = () => {};
function dispatchWin(ev, extra) {
  for (const fn of winListeners[ev] || []) {
    fn(Object.assign({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} }, extra || {}));
  }
}
globalThis.document = {
  body: bodyEl,
  documentElement: docEl,
  getElementById(id) {
    if (!byId.has(id)) {
      const el = makeEl(id, "DIV");
      byId.set(id, el);
      bodyEl.appendChild(el);
    }
    return byId.get(id);
  },
  createElement(tag) { return makeEl("", tag); },
  querySelector(sel) { return findAll(docEl, sel)[0] || null; },
  querySelectorAll(sel) { return findAll(docEl, sel); },
  addEventListener() {},
  removeEventListener() {}
};
globalThis.devicePixelRatio = 1;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = () => {};
globalThis.alert = () => {};
globalThis.confirm = () => true;
globalThis.prompt = () => "";
globalThis.localStorage = { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = String(v); }, removeItem(k) { delete this._m[k]; } };
globalThis.URL = { createObjectURL: () => "blob:mock", revokeObjectURL() {} };

// 按 index.html 顺序加载模块
for (const jsFile of [
  "i18n.js", "solver.js", "load_cases.js", "response_spectrum.js",
  "design.js", "column_pmm.js", "rebar_plan.js", "overall_report.js",
  "calcbook.js", "yjk_model.js", "yjk_ui.js"
]) {
  (0, eval)(readFileSync(path.join(ROOT, jsFile), "utf8"));
}

// 执行 index.html 内联脚本
const scriptBlocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
for (const m of scriptBlocks) {
  (0, eval)(m[1]);
}

const FrameYJK = globalThis.FrameYJK;
const FrameYJKUI = globalThis.FrameYJKUI;
const FrameLab = globalThis.FrameLab;

console.log("## 1. 修复项 4：打断梁 / 共线子梁楼板导荷与静力守恒");
{
  // Case 4A：先建 1x1 (6m x 6m) 楼板（D=-5, L=-2），再等分打断其中一条边梁为 2 段
  const projA = FrameYJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1, slabD: -5, slabL: -2 });
  const sfA = projA.stdFloors[0];
  const origBeam = sfA.beams[0];
  const subBeams = FrameYJK.subdivideStdBeam(sfA, origBeam.id, 2);
  const compA = FrameYJK.compile(projA);
  const balD = sumCaseVerticalForce(compA, "D");
  const balL = sumCaseVerticalForce(compA, "L");
  const subMids = Object.keys(compA.compileMap.members)
    .filter((mid) => subBeams.some((sb) => sb.id === compA.compileMap.members[mid].itemId))
    .map(Number);
  const subHaveTrap = subMids.length === 2 && subMids.every((mid) => {
    const arr = compA.loadCaseStore.D.memLoads[mid] || [];
    return arr.length > 0 && arr.every((ld) => ld.type === "trap" && ld._fromSlab === "S1");
  });
  check("4A 先建板后等分打断梁：2 根子梁均获得 _fromSlab 梯形/三角形荷载", subHaveTrap,
    `subMids=${JSON.stringify(subMids)} loads=${subMids.map((m) => (compA.loadCaseStore.D.memLoads[m] || []).length).join(",")}`);
  check("4A 打断后不再退化为节点集中力 (nodeLoads.fz=0)", Math.abs(balD.fNode) < 1e-6, `fNode=${balD.fNode}`);
  check("4A D/L 总导荷精确静力守恒 (D=-180kN, L=-72kN)",
    Math.abs(balD.total - (-180)) < 1e-3 && Math.abs(balL.total - (-72)) < 1e-3,
    `D=${balD.total.toFixed(3)} L=${balL.total.toFixed(3)}`);

  // computeStdFloorSlabTransfer 一致性验证
  const xferA = FrameYJK.computeStdFloorSlabTransfer(sfA);
  const subTransferOk = subBeams.every((sb) => xferA[sb.id] && xferA[sb.id].items.length === 1 && Math.abs(xferA[sb.id].peakD - (-15)) < 1e-3 && Math.abs(xferA[sb.id].totalD - (-22.5)) < 1e-3);
  check("4A computeStdFloorSlabTransfer 对打断子梁峰值 (-15) 与合力 (-22.5kN) 精确匹配", subTransferOk,
    subBeams.map((sb) => `${sb.id}:peakD=${xferA[sb.id]?.peakD},totD=${xferA[sb.id]?.totalD}`).join(" | "));

  // Case 4B：先打断梁为 3 段，再清空楼板调用 autoDetectSlabs
  const projB = FrameYJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1, slabD: -5, slabL: -2 });
  const sfB = projB.stdFloors[0];
  sfB.slabs = [];
  const sub3 = FrameYJK.subdivideStdBeam(sfB, sfB.beams[0].id, 3);
  const detected = FrameYJK.autoDetectSlabs(sfB, { loads: { D: -5, L: -2 }, loadMode: "twoWay" });
  const compB = FrameYJK.compile(projB);
  const balB = sumCaseVerticalForce(compB, "D");
  const sub3Mids = Object.keys(compB.compileMap.members)
    .filter((mid) => sub3.some((sb) => sb.id === compB.compileMap.members[mid].itemId))
    .map(Number);
  const all3HaveLoads = sub3Mids.length === 3 && sub3Mids.every((mid) => (compB.loadCaseStore.D.memLoads[mid] || []).length > 0);
  check("4B 先打断梁再自动识别板：剔除共线点识别为 4 角板", detected.length === 1 && detected[0].nodeIds.length === 4,
    `detected=${detected.length} corners=${detected[0]?.nodeIds.length}`);
  check("4B 全部 3 段共线子梁均收到裁剪后板导荷且总力守恒 (-180kN)", all3HaveLoads && Math.abs(balB.fNode) < 1e-6 && Math.abs(balB.total - (-180)) < 1e-3,
    `sub3Mids=${sub3Mids.length} fMem=${balB.fMem.toFixed(3)} fNode=${balB.fNode.toFixed(3)}`);

  // Case 4C：删除其中一段子梁（半边悬空无梁），验证剩余子梁收半边导荷、空隙静力等效分配到端点节点，总力仍 100% 守恒
  const projC = FrameYJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1, slabD: -5, slabL: -2 });
  const sfC = projC.stdFloors[0];
  const subC = FrameYJK.subdivideStdBeam(sfC, sfC.beams[0].id, 2);
  sfC.beams = sfC.beams.filter((b) => b.id !== subC[1].id); // 删掉后半段梁
  const compC = FrameYJK.compile(projC);
  const balC = sumCaseVerticalForce(compC, "D");
  check("4C 半边缺梁场景：已覆盖子梁收分布荷载、缺失段回退节点力且总竖向力精确守恒 (-180kN)",
    Math.abs(balC.fMem - (-157.5)) < 1e-3 && Math.abs(balC.fNode - (-22.5)) < 1e-3 && Math.abs(balC.total - (-180)) < 1e-3,
    `fMem=${balC.fMem.toFixed(3)} fNode=${balC.fNode.toFixed(3)} total=${balC.total.toFixed(3)}`);
}

console.log("\n## 2. 修复项 3：3D 梯形荷载配色、叠加峰值标注（无 q=0.0）与工况联动");
{
  const exPath = path.join(ROOT, "example", "framelab-2026-12-10T08-33-47.json");
  const snap = JSON.parse(readFileSync(exPath, "utf8"));
  FrameLab.openDoc("示例YJK", snap);

  // 示例文件中 D.view="model", D.viewCase="SPEC:Ex", activeEditCase="Ey", D.light=true
  const dispB = FrameLab.getDisplayLoadBuckets();
  const nDisplayedBeams = Object.keys(dispB.memLoads || {}).length;
  check("3A 示例文件虽停留在空的 Ey 编辑工况 + SPEC:Ex，模型视图仍自动回退显示 D 工况 53 根梁导荷",
    dispB.caseLabel === "D" && nDisplayedBeams === 53,
    `caseLabel=${dispB.caseLabel} memLoads=${nDisplayedBeams}`);

  // 切入「检查 → 导荷」3D 视图并开启数值标注后重绘，捕获绘制颜色与文字
  const D = FrameLab.state().D;
  D.menu = "check";
  D.checkViz = "load";
  D.winAssign = ["persp", "plan", "secX", "secY"];
  D.showLoads = true;
  D.showLoadVals = true;
  D.light = true;
  drawLog.texts.length = 0;
  drawLog.strokes.length = 0;
  drawLog.fills.length = 0;
  FrameLab.draw();

  const qTexts = drawLog.texts.filter((x) => x.txt.startsWith("q=")).map((x) => x.txt);
  const hasQZeroBug = qTexts.some((t) => t === "q=0.0" || t === "q=0");
  const hasExpectedPeak = qTexts.some((t) => t === "q=-15" || t === "q=-15.0" || t === "q=-30" || t === "q=-30.0");
  const usesDarkEmeraldOnLight = drawLog.strokes.includes("#047857");
  const usesPaleMintOnLight = drawLog.strokes.includes("#7bf7c9");

  check("3B 浅色主题 3D 视图使用高对比深绿 #047857（不再使用白底看不清的 #7bf7c9）",
    usesDarkEmeraldOnLight && !usesPaleMintOnLight,
    `has#047857=${usesDarkEmeraldOnLight} has#7bf7c9=${usesPaleMintOnLight}`);
  check("3C 3D 梯形/三角形荷载数值正确标注峰值（含 -15/-30 且无 q=0.0 错误标注）",
    qTexts.length > 0 && hasExpectedPeak && !hasQZeroBug,
    `sampleLabels=${JSON.stringify(qTexts.slice(0, 6))}`);

  // 测试 buildSuperposedDistProfile 叠加：两条相同三角形 [0..3]:0->-15 + [3..6]:-15->0 叠加应峰值 -30 @ x=3
  const prof = FrameLab.buildSuperposedDistProfile([
    { type: "trap", c: 0, d: 3, q1: 0, q2: -15 },
    { type: "trap", c: 3, d: 6, q1: -15, q2: 0 },
    { type: "trap", c: 0, d: 3, q1: 0, q2: -15 },
    { type: "trap", c: 3, d: 6, q1: -15, q2: 0 }
  ], 6);
  check("3D 中梁双侧板导荷精确叠加为峰值 -30 @ x=3m",
    Math.abs(prof.peakQ - (-30)) < 1e-6 && Math.abs(prof.peakS - 3) < 1e-6,
    `peakQ=${prof.peakQ} peakS=${prof.peakS}`);

  // 测试查看工况下拉框 view-lc-rib 切到 CASE:L 时联动同步编辑工况与 3D 显示
  D.menu = "result";
  D.view = "disp";
  const vSel = document.getElementById("view-lc-rib");
  vSel.value = "CASE:L";
  vSel.dispatch("change");
  const dispL = FrameLab.getDisplayLoadBuckets();
  const sampleBeamId = Object.keys(dispL.memLoads)[0];
  const profL = FrameLab.buildSuperposedDistProfile(dispL.memLoads[sampleBeamId], 6);
  check("3E 查看工况切到 CASE:L 时，3D 荷载同步切到活载 L（峰值 -6 或 -12）",
    dispL.caseLabel === "L" && (Math.abs(profL.peakQ - (-6)) < 0.2 || Math.abs(profL.peakQ - (-12)) < 0.2),
    `caseLabel=${dispL.caseLabel} samplePeak=${profL.peakQ}`);
}

console.log("\n## 3. 修复项 2：YJK 梁属性面板（建模 & 荷载菜单）与 3D 梁荷载明细");
{
  const proj2 = FrameYJK.createDefaultProject({ baysX: 2, baysY: 2, WX: 6, WY: 6, stories: 2, slabD: -5, slabL: -2 });
  FrameLab.yjk.enterWithProject(proj2);
  const sf = proj2.stdFloors[0];
  // 找一根中梁（两端点都在中间轴上，被 2 块板共享）
  const xfer = FrameYJK.computeStdFloorSlabTransfer(sf);
  const midBeam = sf.beams.find((b) => xfer[b.id] && xfer[b.id].items.length === 2);
  const edgeBeam = sf.beams.find((b) => xfer[b.id] && xfer[b.id].items.length === 1);
  check("2A 2x2 标准层中梁识别到 2 块相邻板、边梁识别到 1 块相邻板", !!(midBeam && edgeBeam),
    `midBeam=${midBeam?.id}(${xfer[midBeam?.id]?.items.length} slabs, peakD=${xfer[midBeam?.id]?.peakD}) edgeBeam=${edgeBeam?.id}(${xfer[edgeBeam?.id]?.items.length} slab)`);

  // 验证建模菜单 & 荷载菜单下在 2D 平面中点击中梁，左侧 #yjkManagerCard 正确渲染楼板导荷明细
  const D = FrameLab.state().D;
  D.menu = "model";
  FrameYJKUI.setTool("select");
  FrameYJKUI.fitPlanView();
  FrameYJKUI.drawPlanView("cv");
  // 按 computePlanTransform 精确坐标计算中梁中点并派发 mousedown + mouseup 选中该梁
  const nA = sf.nodes.find((n) => n.id === midBeam.a);
  const nB = sf.nodes.find((n) => n.id === midBeam.b);
  const xs = sf.nodes.map((n) => n.x), ys = sf.nodes.map((n) => n.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const padX = Math.max(2, maxX - minX) * 0.22 + 1.2, padY = Math.max(2, maxY - minY) * 0.22 + 1.2;
  const X0 = minX - padX, X1 = maxX + padX, Y0 = minY - padY, Y1 = maxY + padY;
  const cw = 900, ch = 640;
  const bs0 = Math.min((cw * 0.86) / (X1 - X0), (ch * 0.84) / (Y1 - Y0));
  const xb0 = (cw - (X1 - X0) * bs0) / 2, yb0 = (ch - (Y1 - Y0) * bs0) / 2;
  const mx = (nA.x + nB.x) / 2, my = (nA.y + nB.y) / 2;
  const sx = xb0 + (mx - X0) * bs0, sy = yb0 + (Y1 - my) * bs0;
  const cv = document.getElementById("cv");
  cv.dispatch("mousedown", { button: 0, clientX: sx, clientY: sy });
  dispatchWin("mouseup", { button: 0, clientX: sx, clientY: sy });
  const mgrModelHtml = document.getElementById("yjkManagerCard").innerHTML || "";
  check("2D 建模菜单点选 YJK 中梁：左侧属性栏展示「楼板导荷明细」及恒/活载峰值与总力",
    mgrModelHtml.includes("楼板导荷明细") && mgrModelHtml.includes("2 块板") && mgrModelHtml.includes("-30.0") && mgrModelHtml.includes("-90.0"),
    `hasDetail=${mgrModelHtml.includes("楼板导荷明细")} hasPeak30=${mgrModelHtml.includes("-30.0")}`);

  D.menu = "load";
  FrameYJKUI.renderManagerPanel();
  const mgrLoadHtml = document.getElementById("yjkManagerCard").innerHTML || "";
  check("2E 荷载菜单点选 YJK 中梁：左侧面板展示「已选梁荷载」+ 附加荷载编辑 + 楼板导荷明细",
    mgrLoadHtml.includes("已选梁荷载") && mgrLoadHtml.includes("yp-apply-bm-load") && mgrLoadHtml.includes("楼板导荷明细") && mgrLoadHtml.includes("-90.0"),
    `hasBeamLoadCard=${mgrLoadHtml.includes("已选梁荷载")} hasDetail=${mgrLoadHtml.includes("楼板导荷明细")}`);

  // 检验 3D 选中编译梁时 #ml-list 输出的楼板导荷明细（L 工况与切换回 D 工况）
  const cmap = FrameLab.yjk.getCompileMap();
  const compiledMid = Object.keys(cmap.members).map(Number).find((mid) => cmap.members[mid].itemId === midBeam.id);
  FrameLab.selectMember(compiledMid);
  const mlListL = document.getElementById("ml-list").textContent || "";
  check("2B-L 3D 选中编译梁时（当前工况 L），#ml-list 展示活载板导荷来源、峰值(-12)与总力(-36)",
    mlListL.includes("导荷") && mlListL.includes("-12") && mlListL.includes("-36"),
    `mlListL="${mlListL.replace(/\n/g, " | ")}"`);

  const vSel2 = document.getElementById("view-lc-rib");
  vSel2.value = "CASE:D";
  vSel2.dispatch("change");
  const mlListD = document.getElementById("ml-list").textContent || "";
  check("2B-D 切换查看工况到 CASE:D 后，#ml-list 联动刷新为恒载板导荷峰值(-30)与总力(-90)",
    mlListD.includes("导荷") && mlListD.includes("-30") && mlListD.includes("-90"),
    `mlListD="${mlListD.replace(/\n/g, " | ")}"`);

  // 验证 femShell 壳板相邻梁提示
  const projShell = FrameYJK.createDefaultProject({ xSpacings: [6], ySpacings: [6], stories: 1, slabLoadMode: "femShell" });
  const xferShell = FrameYJK.computeStdFloorSlabTransfer(projShell.stdFloors[0]);
  const bShell = projShell.stdFloors[0].beams[0];
  check("2C 有限元壳板 (femShell) 相邻梁正确记录 femShellSlabs 提示而非虚假 0 导荷",
    xferShell[bShell.id] && xferShell[bShell.id].items.length === 0 && xferShell[bShell.id].femShellSlabs.includes("S1"),
    `femShellSlabs=${JSON.stringify(xferShell[bShell.id]?.femShellSlabs)}`);
}

console.log(`\n汇总：${nPass} PASS / ${nFail} FAIL`);
if (nFail > 0) process.exit(1);
