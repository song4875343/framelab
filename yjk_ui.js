/* FrameLab YJK 模式 UI 控制器、2D 标准层平面画布与双向转换向导
 * 依赖：window.FrameYJK (yjk_model.js) 及 index.html 暴露的宿主回调 host API。
 */
(function (global) {
  "use strict";

  var host = null; // 由 index.html 通过 FrameYJKUI.init(hostApi) 注入

  function emptySelSet() {
    return { axes: [], nodes: [], cols: [], beams: [], walls: [], braces: [], slabs: [] };
  }

  var ui = {
    tool: "select",           // "select" | "axis" | "node" | "col" | "beam" | "wall" | "brace" | "slab" | "slabDraw" | "loadCopy" | "move" | "copy" | "mirror" | "spaceNode" | "spaceMember"
    loadCopySample: null,     // 荷载复制样本：{ kind: "slab"|"beam", id, loads, summary }
    panelTab: "floors",       // "define" | "floors" | "prop" | "edit"
    spaceSubTab: "nodes",     // "nodes" | "members" | "areas"
    selSpace: null,           // { kind: "node"|"member"|"area", id }
    spaceHoverNid: null,      // 空间层 3D 捕捉悬停的编译节点 ID
    showLayerDiffIn3D: "auto",   // 全楼 3D 四层差分模式（注：第四层实为处理流程）："auto"（有修改时自动灰底凸显）| true | false
    spaceNodeMode: "abs",     // "abs" | "rel"
    spaceNodeAnchor: true,    // 相对模式下是否绑定参考楼层标高 (AnchorRef)
    spaceNodeRef: null,       // { nid, x, y, z, label, storyRef }
    spaceNodeRel: { dx: 0, dy: 0, dz: 1.8 },
    sel: null,                // 兼容单选焦点 { kind, id, sfId }
    selSet: emptySelSet(),    // 多选/框选集合
    boxSel: null,             // 左键框选 { sx, sy, cx, cy, wx0, wy0, wx1, wy1, mode }
    pendingPt: null,          // 两点工具起点 { stdNodeId, x, y } 或 空间层 { ref, nid }
    pendingSlabPts: [],       // 手动添板待闭合角点列表 [{ x, y, stdNodeId }]
    hoverPt: null,            // 当前鼠标捕捉点 { x, y, snapKind, stdNodeId, label }
    cam: { zoom: 1, px: 0, py: 0 },
    pan: null,                // 拖拽平移状态
    viewTf: null,             // 最近一帧 2D 平面视图坐标变换
    axisMode: "grid",         // "grid" | "subgrid" | "twoPt" | "offset"
    axisMoveMembers: false,   // 修改基本轴网时是否带动轴网上构件（默认不勾选）
    axisSubGrid: { xs: "6, 6", ys: "6", ox: 0, oy: 0, angleDeg: 0, pickingOrigin: false },
    axisOffsetDists: "3.0",
    axisOffsetCount: 1,
    axisOffsetBoth: false,
    autoSplit: true,
    xform: { dx: 6.0, dy: 0.0, dz: 0.0, count: 1, keepSource: true },
    undoStack: [],
    redoStack: [],
    defaults: {
      colB: 0.5, colH: 0.5,
      colSec: { type: "rect", b: 0.5, h: 0.5 },
      beamB: 0.3, beamH: 0.6,
      beamSec: { type: "rect", b: 0.3, h: 0.6 },
      braceSec: { type: "I", h: 0.30, b: 0.15, tw: 0.008, tf: 0.012 },
      spaceSec: { type: "circle", d: 0.14 },
      subB: 0.25, subH: 0.45,
      wallT: 0.25,
      slabT: 0.12, slabD: -5.0, slabL: -2.0, slabMode: "twoWay",
      matKey: "C30",
      spaceZ: 14.0,
      spaceKind: "beam",
      spaceMatKey: "C30",
      spaceSnapMode: "node",
      spaceSnapDz: 1.8,
      spaceSnapRatio: 0.5
    },
    rebarTarget: null,        // { kind: "story", storyId } | { kind: "envelope", stdFloorId }
    rebarLayers: { grid: true, slab: false, wall: true, beam: true, col: true, joint: true, beamDir: "both" },
    rebarPrevFrameLayers: { beams: true, columns: true, walls: true, joints: true },
    lastRebarScene: null,
    selRebarMemberId: null,
    selRebarAreaId: null,
    selRebarSlabId: null,
    selFilter: "all",         // "all" | "col" | "beam" | "wall" | "brace" | "slab" | "node"
    onionSkin: "off",         // "off" | "below" | "above"
    showDims: true,           // 轴网两道外包尺寸线（开间间距 + 总尺寸）
    showBeamDouble: false,    // 梁真实宽度双线与偏轴轮廓显示
    showVertTakedown: false,  // 算前竖向几何导荷柱底轴力/轴压比叠加显示
    applyLiveReduction: true, // 竖向导荷是否启用 GB 活荷载楼层数折减
    hoverElem: null,          // 鼠标悬停构件浮框 { kind, id, px, py }
    wallCalc: { tplId: "W200_EXT", thicknessMm: 200, masonryGamma: 6.5, wallHeight: 3.6, beamHeight: 0.6, plasterMm: 20, plasterGamma: 20, openingRatio: 0.2 },
    secReplace: { kind: "beam", fromKey: "", toB: 0.3, toH: 0.65, toT: 0.14, scope: "all" },
    lastSummaryMsg: ""
  };

  var SEL_KIND_TO_KEY = {
    axis: "axes", axes: "axes",
    node: "nodes", nodes: "nodes",
    col: "cols", cols: "cols",
    beam: "beams", beams: "beams",
    wall: "walls", walls: "walls",
    brace: "braces", braces: "braces",
    slab: "slabs", slabs: "slabs"
  };
  var SEL_KEY_TO_KIND = {
    axes: "axis", nodes: "node", cols: "col", beams: "beam", walls: "wall", braces: "brace", slabs: "slab"
  };

  function syncLegacySel() {
    var sf = getActiveStdFloor();
    var sfId = sf ? sf.id : null;
    var order = ["cols", "beams", "walls", "braces", "slabs", "nodes", "axes"];
    for (var i = 0; i < order.length; i++) {
      var k = order[i];
      if (ui.selSet[k] && ui.selSet[k].length) {
        ui.sel = { kind: SEL_KEY_TO_KIND[k], id: ui.selSet[k][0], sfId: sfId };
        return;
      }
    }
    ui.sel = null;
  }

  function emptySpaceSelSet() {
    return { nodes: [], members: [], areas: [] };
  }
  ui.selSpaceSet = emptySpaceSelSet();
  ui._secTouched = {};

  function spKeyForKind(kind) {
    if (kind === "node" || kind === "nodes") { return "nodes"; }
    if (kind === "member" || kind === "members") { return "members"; }
    if (kind === "area" || kind === "areas") { return "areas"; }
    return null;
  }
  function syncLegacySpaceSel() {
    var ss = ui.selSpaceSet || (ui.selSpaceSet = emptySpaceSelSet());
    if (ss.members.length) { ui.selSpace = { kind: "member", id: ss.members[0] }; return; }
    if (ss.nodes.length) { ui.selSpace = { kind: "node", id: ss.nodes[0] }; return; }
    if (ss.areas.length) { ui.selSpace = { kind: "area", id: ss.areas[0] }; return; }
    ui.selSpace = null;
  }
  function clearSpaceSel() {
    ui.selSpaceSet = emptySpaceSelSet();
    ui.selSpace = null;
  }
  function setSpaceSelSingle(kind, id) {
    ui.selSpaceSet = emptySpaceSelSet();
    var k = spKeyForKind(kind);
    if (k && id) { ui.selSpaceSet[k].push(id); }
    syncLegacySpaceSel();
  }
  function toggleSpaceSel(kind, id) {
    var k = spKeyForKind(kind);
    if (!k || !id) { return; }
    var arr = ui.selSpaceSet[k];
    var idx = arr.indexOf(id);
    if (idx >= 0) { arr.splice(idx, 1); }
    else { arr.push(id); }
    syncLegacySpaceSel();
  }
  function spaceSelIds(kind) {
    var k = spKeyForKind(kind);
    var arr = (k && ui.selSpaceSet && ui.selSpaceSet[k]) ? ui.selSpaceSet[k].slice() : [];
    if (!arr.length && ui.selSpace && ui.selSpace.kind === kind && ui.selSpace.id) {
      arr.push(ui.selSpace.id);
    }
    return arr;
  }
  function spaceSelCount() {
    var ss = ui.selSpaceSet || emptySpaceSelSet();
    var n = ss.nodes.length + ss.members.length + ss.areas.length;
    if (!n && ui.selSpace && ui.selSpace.id) { return 1; }
    return n;
  }
  function allNumSame(arr, fn) {
    if (!arr || arr.length <= 1) { return true; }
    var v0 = num(fn(arr[0]), 0);
    return arr.every(function (x) { return Math.abs(num(fn(x), 0) - v0) < 1e-6; });
  }
  function allStrSame(arr, fn) {
    if (!arr || arr.length <= 1) { return true; }
    var v0 = fn(arr[0]);
    return arr.every(function (x) { return fn(x) === v0; });
  }
  function allSecSame(arr) {
    if (!arr || arr.length <= 1) { return true; }
    var s0 = JSON.stringify(arr[0].sec || null);
    return arr.every(function (x) { return JSON.stringify(x.sec || null) === s0; });
  }
  function triSelectHTML(id, same, curBool, trueTxt, falseTxt) {
    return '<select id="' + id + '">' +
      (same ? '' : '<option value="__mixed__" selected>（混合·不变）</option>') +
      '<option value="0"' + (same && !curBool ? ' selected' : '') + '>' + falseTxt + '</option>' +
      '<option value="1"' + (same && curBool ? ' selected' : '') + '>' + trueTxt + '</option>' +
      '</select>';
  }
  function colBcInfo(proj, sf, col) {
    var colStories = (proj.storyAssembly || []).filter(function (st) { return st.stdFloorId === sf.id; });
    var repSt = colStories.filter(function (st) { return st.id === proj.activeStoryId; })[0] || colStories[0] || null;
    var bcOvKey = repSt ? ("story:" + repSt.id + ":" + col.nodeId + ":bot") : null;
    var curOv = (bcOvKey && proj.nodeBcOverrides && Object.prototype.hasOwnProperty.call(proj.nodeBcOverrides, bcOvKey))
      ? proj.nodeBcOverrides[bcOvKey] : null;
    var bcVal = "auto";
    if (curOv) {
      var a6 = curOv.ux && curOv.uy && curOv.uz && curOv.rx && curOv.ry && curOv.rz;
      var p3 = curOv.ux && curOv.uy && curOv.uz && !curOv.rx && !curOv.ry && !curOv.rz;
      var any = curOv.ux || curOv.uy || curOv.uz || curOv.rx || curOv.ry || curOv.rz;
      bcVal = a6 ? "fixed3d" : (p3 ? "pin3d" : (!any ? "free" : "custom"));
    }
    return { repSt: repSt, bcOvKey: bcOvKey, bcVal: bcVal };
  }

  function clearSelSet() {
    ui.selSet = emptySelSet();
    ui.sel = null;
    clearSpaceSel();
    ui.pendingPt = null;
    syncSelBar();
  }

  function totalSelCount() {
    var s = ui.selSet;
    return s.axes.length + s.nodes.length + s.cols.length + s.beams.length + s.walls.length + s.braces.length + s.slabs.length;
  }

  function hasAnySel() { return totalSelCount() > 0; }

  function isSelected(kind, id) {
    var k = SEL_KIND_TO_KEY[kind];
    return !!(k && ui.selSet[k] && ui.selSet[k].indexOf(id) >= 0);
  }

  function addSelItem(kind, id) {
    var k = SEL_KIND_TO_KEY[kind];
    if (!k || !id) { return; }
    if (ui.selSet[k].indexOf(id) < 0) { ui.selSet[k].push(id); }
    syncLegacySel();
  }

  function toggleSelItem(kind, id, multi) {
    var k = SEL_KIND_TO_KEY[kind];
    if (!k || !id) { return; }
    if (!multi) {
      ui.selSet = emptySelSet();
      ui.selSet[k].push(id);
    } else {
      var idx = ui.selSet[k].indexOf(id);
      if (idx >= 0) { ui.selSet[k].splice(idx, 1); }
      else { ui.selSet[k].push(id); }
    }
    syncLegacySel();
    syncSelBar();
  }

  function setSingleSel(kind, id) {
    ui.selSet = emptySelSet();
    if (kind && id) { addSelItem(kind, id); }
    else { ui.sel = null; }
    syncSelBar();
  }

  function filterSelKind(key) {
    if (!key || key === "all") { return; }
    var keep = (ui.selSet[key] || []).slice();
    ui.selSet = emptySelSet();
    ui.selSet[key] = keep;
    syncLegacySel();
    syncSelBar();
    renderManagerPanel();
    if (host) { host.draw(); }
  }

  function syncSelBar() {
    if (!isPlan2DActive()) { return; }
    var info = $("pp-info");
    var s = ui.selSet;
    var parts = [];
    if (s.axes.length) { parts.push(s.axes.length + " 轴线"); }
    if (s.nodes.length) { parts.push(s.nodes.length + " 节点"); }
    if (s.cols.length) { parts.push(s.cols.length + " 柱"); }
    if (s.beams.length) { parts.push(s.beams.length + " 梁"); }
    if (s.walls.length) { parts.push(s.walls.length + " 墙"); }
    if (s.braces.length) { parts.push(s.braces.length + " 撑"); }
    if (s.slabs.length) { parts.push(s.slabs.length + " 板"); }
    if (info) { info.textContent = parts.length ? parts.join(" / ") : "0 节点 / 0 构件"; }
    var has = parts.length > 0;
    var delBtn = $("pp-del"), clrBtn = $("pp-clear");
    if (delBtn) { delBtn.style.opacity = has ? "1" : "0.4"; }
    if (clrBtn) { clrBtn.style.opacity = has ? "1" : "0.4"; }
  }

  function pushUndo() {
    var proj = getProj();
    if (!proj) { return; }
    try {
      ui.undoStack.push(JSON.stringify(proj));
      if (ui.undoStack.length > 30) { ui.undoStack.shift(); }
      ui.redoStack = [];
      syncUndoButtons();
    } catch (eU) {}
  }

  function syncUndoButtons() {
    // 撤销/重做统一使用标准快捷键（Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z），不占用工具条按钮位
  }

  function performUndo() {
    if (!ui.undoStack.length || !host) { return false; }
    var cur = getProj();
    if (cur) {
      try { ui.redoStack.push(JSON.stringify(cur)); } catch (eR) {}
    }
    var prevStr = ui.undoStack.pop();
    try {
      host.setProject(JSON.parse(prevStr));
      clearSelSet();
      ui.pendingPt = null;
      ui.pendingSlabPts = [];
      ui.lastSummaryMsg = "已撤销上一步操作。";
      syncUndoButtons();
      recompileAndSync();
      return true;
    } catch (eP) { return false; }
  }

  function performRedo() {
    if (!ui.redoStack.length || !host) { return false; }
    var cur = getProj();
    if (cur) {
      try { ui.undoStack.push(JSON.stringify(cur)); } catch (eU2) {}
    }
    var nextStr = ui.redoStack.pop();
    try {
      host.setProject(JSON.parse(nextStr));
      clearSelSet();
      ui.pendingPt = null;
      ui.pendingSlabPts = [];
      ui.lastSummaryMsg = "已重做操作。";
      syncUndoButtons();
      recompileAndSync();
      return true;
    } catch (eP2) { return false; }
  }

  function $(id) { return document.getElementById(id); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function round3(v) { return Math.round(num(v, 0) * 1000) / 1000; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function getProj() { return host && host.getProject ? host.getProject() : null; }
  function isYJK() { return !!(host && host.isYJKMode && host.isYJKMode()); }
  function getActiveTarget() {
    var p = getProj();
    return (p && p.activeViewTarget) || { kind: "std", id: p && p.stdFloors && p.stdFloors[0] && p.stdFloors[0].id };
  }
  function getActiveStdFloor() {
    var p = getProj();
    if (!p) { return null; }
    var tgt = getActiveTarget();
    if (tgt.kind === "std" && tgt.id) {
      var sf = FrameYJK.stdFloorById(p, tgt.id);
      if (sf) { return sf; }
    }
    return p.stdFloors[0] || null;
  }

  function isNodeSupportObj(n) {
    if (!n) { return false; }
    var sup = n.sup || n.support;
    if (sup && sup !== "free" && sup !== "none") { return true; }
    var bc = n.bc || n.fix || null;
    return !!(bc && (bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz || bc.z || bc.y));
  }

  function getSupportLayerInfo() {
    var proj = getProj();
    var freeSt = (host && host.getFreeState) ? host.getFreeState() : null;
    var mdl = freeSt && freeSt.model;
    var nodes = [];
    var minZ = Infinity, maxZ = -Infinity;
    if (mdl && Array.isArray(mdl.nodes)) {
      mdl.nodes.forEach(function (n) {
        if (!isNodeSupportObj(n)) { return; }
        nodes.push(n);
        var z = num(n.z, 0);
        if (z < minZ) { minZ = z; }
        if (z > maxZ) { maxZ = z; }
      });
    }
    if (!nodes.length && proj && Array.isArray(proj.storyAssembly) && proj.storyAssembly.length) {
      proj.storyAssembly.forEach(function (st) {
        var zb = isFinite(st.baseElev) ? Number(st.baseElev) : 0;
        if (zb < minZ) { minZ = zb; }
        if (zb > maxZ) { maxZ = zb; }
      });
    }
    if (!isFinite(minZ)) { minZ = 0; maxZ = 0; }
    return {
      nodes: nodes,
      count: nodes.length,
      minZ: minZ,
      maxZ: maxZ,
      isStepped: Math.abs(maxZ - minZ) > 0.05
    };
  }

  function isDesignPlanActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    var wk0 = (D.winAssign && D.winAssign[0]) || "plan";
    return wk0 === "plan" && (tgt.kind === "std" || tgt.kind === "support") && (D.view === "design" || D.menu === "design");
  }

  function isSupportPlanActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    var wk0 = (D.winAssign && D.winAssign[0]) || "plan";
    if (wk0 !== "plan") { return false; }
    if (tgt.kind === "support") { return true; }
    return isDesignPlanActive() && !!(ui.rebarTarget && ui.rebarTarget.kind === "support");
  }

  function isPlan2DActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    var wk0 = (D.winAssign && D.winAssign[0]) || "plan";
    return wk0 === "plan" && (tgt.kind === "std" || tgt.kind === "support") && (D.menu === "model" || D.menu === "load" || D.menu === "check" || D.menu === "design" || D.view === "design");
  }

  function isSpaceEditActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    return tgt.kind === "space" && (D.menu === "model" || D.menu === "load");
  }

  function isDimMainActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    var in3d = (tgt.kind === "assembly3d" || tgt.kind === "space") && (D.menu === "model" || D.menu === "load");
    // 仅在 3D 绘制空间点/空间杆时临时自动灰显主体便于捕捉；切回选择后恢复「显式修改」状态
    return in3d && (ui.tool === "spaceNode" || ui.tool === "spaceMember");
  }

  function hasAnyDiffInScope(proj, scope) {
    if (!proj) { return false; }
    var ovSum = FrameYJK.getStoryOverridesSummary ? FrameYJK.getStoryOverridesSummary(proj) : null;
    if (scope === "load") {
      if (ovSum && ovSum.loadCount > 0) { return true; }
      var sl = proj.spaceLayer;
      if (sl && (sl.members || []).some(function (m) {
        return m && m.loads && Object.keys(m.loads).some(function (c) { return Array.isArray(m.loads[c]) && m.loads[c].length > 0; });
      })) { return true; }
      if (sl && sl.nodeLoads && Object.keys(sl.nodeLoads).some(function (c) { return sl.nodeLoads[c] && Object.keys(sl.nodeLoads[c]).length > 0; })) { return true; }
      return false;
    }
    if (ovSum && ovSum.modelCount > 0) { return true; }
    var slM = proj.spaceLayer;
    return !!(slM && ((slM.nodes && slM.nodes.length) || (slM.members && slM.members.length) || (slM.areas && slM.areas.length)));
  }

  function isLayerDiffHighlightActive() {
    if (!isYJK() || !host) { return false; }
    if (ui.showLayerDiffIn3D === false) { return false; }
    if (ui.showLayerDiffIn3D === true) { return true; }
    var D = host.getD();
    var scope = (D && D.menu === "load") ? "load" : "model";
    return hasAnyDiffInScope(getProj(), scope);
  }

  function isSpaceNodeSnapActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    var in3d = (tgt.kind === "space" || tgt.kind === "assembly3d") && (D.menu === "model" || D.menu === "load");
    return in3d && (ui.tool === "spaceMember" || ui.tool === "spaceNode");
  }

  function getSpaceTool() {
    return ui.tool;
  }

  function setSpaceHoverNode(nid) {
    var next = (nid === undefined || nid === null) ? null : nid;
    if (ui.spaceHoverNid === next) { return false; }
    ui.spaceHoverNid = next;
    return true;
  }

  function cloneSecObj(s, fbB, fbH) {
    if (!s || typeof s !== "object") { return { type: "rect", b: fbB || 0.4, h: fbH || 0.4 }; }
    var out = { type: s.type || "rect" };
    if (out.type === "rect") { out.b = num(s.b, fbB || 0.4); out.h = num(s.h, fbH || 0.4); }
    else if (out.type === "circle") { out.d = num(s.d, fbB || 0.4); }
    else if (out.type === "pipe") { out.d = num(s.d, fbB || 0.299); out.t = num(s.t, 0.010); }
    else if (out.type === "box") {
      out.h = num(s.h, fbH || 0.30); out.b = num(s.b, fbB || 0.30);
      out.tw = num(s.tw || s.t, 0.010); out.tf = num(s.tf || s.t || out.tw, 0.010);
    }
    else { out.h = num(s.h, 0.4); out.b = num(s.b, 0.2); out.tw = num(s.tw, 0.008); out.tf = num(s.tf, 0.012); }
    if (s.libId) { out.libId = s.libId; }
    return out;
  }
  function planSecLabel(s, fbB, fbH) {
    if (!s) { return Math.round((fbB || 0.4) * 1000) + "×" + Math.round((fbH || 0.4) * 1000); }
    if (s.type === "circle") { return "Ø" + Math.round(num(s.d, fbB || 0.4) * 1000); }
    if (s.type === "pipe") { return "Ø" + Math.round(num(s.d, 0.299) * 1000) + "×" + Math.round(num(s.t, 0.010) * 1000); }
    if (s.type === "box") {
      var twB = Math.round(num(s.tw || s.t, 0.010) * 1000), tfB = Math.round(num(s.tf || s.t || s.tw, 0.010) * 1000);
      return "□" + Math.round(num(s.h, 0.3) * 1000) + "×" + Math.round(num(s.b, 0.3) * 1000) + "×" + (twB === tfB ? twB : (twB + "×" + tfB));
    }
    if (s.type === "I") {
      return "H" + Math.round(num(s.h, 0.4) * 1000) + "×" + Math.round(num(s.b, 0.2) * 1000) + "×" + Math.round(num(s.tw, 0.008) * 1000) + "×" + Math.round(num(s.tf, 0.012) * 1000);
    }
    return Math.round(num(s.b, fbB || 0.4) * 1000) + "×" + Math.round(num(s.h, fbH || 0.4) * 1000);
  }

  // 楼板分色半透明色板（索引 0 固定柔和浅蓝，用于最多块数的常规楼板；其余组合/板厚自动区分高辨识半透明色）
  var SLAB_PAL_LIGHT = [
    "rgba(59,130,246,0.14)",
    "rgba(245,158,11,0.22)",
    "rgba(16,185,129,0.20)",
    "rgba(168,85,247,0.20)",
    "rgba(244,63,94,0.20)",
    "rgba(6,182,212,0.21)",
    "rgba(234,88,12,0.21)",
    "rgba(132,204,22,0.22)"
  ];
  var SLAB_PAL_DARK = [
    "rgba(96,165,250,0.18)",
    "rgba(251,191,36,0.24)",
    "rgba(52,211,153,0.22)",
    "rgba(192,132,252,0.23)",
    "rgba(251,113,133,0.23)",
    "rgba(34,211,238,0.22)",
    "rgba(251,146,60,0.23)",
    "rgba(163,230,53,0.23)"
  ];
  var SLAB_SWATCH = ["#3b82f6", "#f59e0b", "#10b981", "#a855f7", "#f43f5e", "#06b6d4", "#ea580c", "#84cc16"];
  var BEAM_LOAD_PAL_LIGHT = ["#d97706", "#dc2626", "#059669", "#7c3aed", "#0284c7", "#db2777", "#65a30d", "#ea580c"];
  var BEAM_LOAD_PAL_DARK = ["#fbbf24", "#f87171", "#34d399", "#c084fc", "#38bdf8", "#f472b6", "#a3e635", "#fb923c"];
  var SLAB_MODE_TAG = { twoWay: "", oneWayX: "[单X]", oneWayY: "[单Y]", femShell: "[壳]" };

  function fmtLoadNum(v) {
    var a = Math.abs(num(v, 0));
    if (a < 1e-6) { return "0"; }
    return String(Number(a.toFixed(2)));
  }
  function slabLoadComboKey(slab) {
    var d = Math.abs(num(slab && slab.loads && slab.loads.D, 0));
    var l = Math.abs(num(slab && slab.loads && slab.loads.L, 0));
    var m = String((slab && slab.loadMode) || "twoWay");
    return Number(d.toFixed(2)) + "|" + Number(l.toFixed(2)) + "|" + m;
  }
  // 按（附加恒载 D, 活载 L, 导荷方式）对本层楼板分组（不同板荷载或导荷方式颜色不同）
  function buildSlabLoadGroups(sf) {
    var map = {}, list = [];
    ((sf && sf.slabs) || []).forEach(function (sl) {
      if (sl && sl.isOpening) { return; }
      var k = slabLoadComboKey(sl);
      var mode = String((sl && sl.loadMode) || "twoWay");
      if (!map[k]) {
        map[k] = {
          key: k,
          rawD: num(sl.loads && sl.loads.D, 0),
          rawL: num(sl.loads && sl.loads.L, 0),
          absD: Math.abs(num(sl.loads && sl.loads.D, 0)),
          absL: Math.abs(num(sl.loads && sl.loads.L, 0)),
          loadMode: mode,
          modeTag: SLAB_MODE_TAG[mode] || "",
          slabIds: [],
          colorIdx: 0
        };
        list.push(map[k]);
      }
      map[k].slabIds.push(sl.id);
    });
    // 块数最多的常规组合排第 0 位（柔和浅蓝），其余按 D/L/mode 稳定分配颜色
    list.sort(function (a, b) {
      if (b.slabIds.length !== a.slabIds.length) { return b.slabIds.length - a.slabIds.length; }
      if (a.absD !== b.absD) { return a.absD - b.absD; }
      if (a.absL !== b.absL) { return a.absL - b.absL; }
      return a.loadMode < b.loadMode ? -1 : (a.loadMode > b.loadMode ? 1 : 0);
    });
    list.forEach(function (g, idx) { g.colorIdx = idx % SLAB_SWATCH.length; });
    return { map: map, list: list };
  }
  // 提取梁上直接荷载（填充墙线荷载/集中/梯形，不含板导荷）并按同值同色分组
  function beamDirectLoadInfo(bm) {
    var qD = 0, qL = 0, hasPt = false, hasTrap = false;
    ((bm && bm.loads && bm.loads.D) || []).forEach(function (ld) {
      if (!ld || ld._fromSlab) { return; }
      if (ld.type === "udl") { qD += num(ld.q, 0); }
      else if (ld.type === "point" && Math.abs(num(ld.P, 0)) > 1e-6) { hasPt = true; }
      else if (ld.type === "trap" && (Math.abs(num(ld.q1, 0)) > 1e-6 || Math.abs(num(ld.q2, 0)) > 1e-6)) { hasTrap = true; }
    });
    ((bm && bm.loads && bm.loads.L) || []).forEach(function (ld) {
      if (!ld || ld._fromSlab) { return; }
      if (ld.type === "udl") { qL += num(ld.q, 0); }
      else if (ld.type === "point" && Math.abs(num(ld.P, 0)) > 1e-6) { hasPt = true; }
      else if (ld.type === "trap" && (Math.abs(num(ld.q1, 0)) > 1e-6 || Math.abs(num(ld.q2, 0)) > 1e-6)) { hasTrap = true; }
    });
    var aD = Number(Math.abs(qD).toFixed(2));
    var aL = Number(Math.abs(qL).toFixed(2));
    var hasAny = (aD > 1e-6 || aL > 1e-6 || hasPt || hasTrap);
    var key = hasAny ? (aD + "|" + aL + (hasPt ? "|P" : "") + (hasTrap ? "|T" : "")) : "";
    return { rawD: qD, rawL: qL, absD: aD, absL: aL, hasPt: hasPt, hasTrap: hasTrap, hasAny: hasAny, key: key };
  }
  function buildBeamLoadGroups(sf) {
    var map = {}, list = [];
    ((sf && sf.beams) || []).forEach(function (bm) {
      var info = beamDirectLoadInfo(bm);
      if (!info.hasAny) { return; }
      if (!map[info.key]) {
        map[info.key] = {
          key: info.key,
          rawD: info.rawD, rawL: info.rawL,
          absD: info.absD, absL: info.absL,
          hasPt: info.hasPt, hasTrap: info.hasTrap,
          sampleBeamId: bm.id,
          beamIds: [],
          colorIdx: 0
        };
        list.push(map[info.key]);
      }
      map[info.key].beamIds.push(bm.id);
    });
    list.sort(function (a, b) {
      if (b.beamIds.length !== a.beamIds.length) { return b.beamIds.length - a.beamIds.length; }
      if (b.absD !== a.absD) { return b.absD - a.absD; }
      return b.absL - a.absL;
    });
    list.forEach(function (g, idx) { g.colorIdx = idx % BEAM_LOAD_PAL_LIGHT.length; });
    return { map: map, list: list };
  }
  // 统计当前标准层单位面积恒/活载（类似 PKPM/YJK WMASS 算前自检）
  function computeStdFloorLoadSummary(proj, sf) {
    if (!sf) { return null; }
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var repSt = (proj && proj.storyAssembly || []).filter(function (s) { return s.stdFloorId === sf.id; })[0];
    var storyH = repSt ? num(repSt.height, 3.6) : 3.6;
    var autoSw = !!(proj && proj.autoSlabSelfWeight);
    var matGamma = function (m) {
      var lb = String((m && m.label) || "C30");
      return /^Q/i.test(lb) ? 78.5 : 25.0;
    };
    var secArea = function (sec, fbB, fbH) {
      if (!sec) { return fbB * fbH; }
      if (sec.type === "circle") { var d = num(sec.d, fbB); return Math.PI * d * d * 0.25; }
      if (sec.type === "pipe") { var dp = num(sec.d, 0.3), tp = num(sec.t, 0.01); return Math.PI * Math.max(0, dp * dp - Math.pow(Math.max(0, dp - 2 * tp), 2)) * 0.25; }
      if (sec.type === "I" || sec.type === "H") { var h = num(sec.h, 0.4), b = num(sec.b, 0.2), tw = num(sec.tw, 0.008), tf = num(sec.tf, 0.012); return 2 * b * tf + Math.max(0, h - 2 * tf) * tw; }
      if (sec.type === "box") { var hb = num(sec.h, 0.3), bb = num(sec.b, 0.3), twb = num(sec.tw, 0.01), tfb = num(sec.tf, 0.01); return hb * bb - Math.max(0, hb - 2 * tfb) * Math.max(0, bb - 2 * twb); }
      return num(sec.b, fbB) * num(sec.h, fbH);
    };
    var areaTot = 0, swSlab = 0, slabAddD = 0, slabL = 0, swStruct = 0, beamAddD = 0, beamL = 0;
    (sf.slabs || []).forEach(function (sl) {
      if (sl && sl.isOpening) { return; }
      var pts = (sl.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var a2 = 0;
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i], q = pts[(i + 1) % pts.length];
        a2 += p.x * q.y - q.x * p.y;
      }
      var area = Math.abs(a2) * 0.5;
      areaTot += area;
      var sw = autoSw ? (matGamma(sl.mat) * num(sl.t, 0.12)) : 0;
      swSlab += sw * area;
      slabAddD += Math.abs(num(sl.loads && sl.loads.D, 0)) * area;
      slabL += Math.abs(num(sl.loads && sl.loads.L, 0)) * area;
    });
    (sf.columns || []).forEach(function (c) {
      swStruct += secArea(c.sec, 0.5, 0.5) * storyH * matGamma(c.mat);
    });
    (sf.walls || []).forEach(function (w) {
      var A = nMap[w.a], B = nMap[w.b];
      if (!A || !B) { return; }
      var L = Math.hypot(B.x - A.x, B.y - A.y);
      swStruct += L * storyH * num(w.t, 0.25) * matGamma(w.mat);
    });
    (sf.beams || []).forEach(function (bm) {
      var A = nMap[bm.a], B = nMap[bm.b];
      if (!A || !B) { return; }
      var L = Math.hypot(B.x - A.x, B.y - A.y);
      swStruct += secArea(bm.sec, 0.3, 0.6) * L * matGamma(bm.mat);
      var info = beamDirectLoadInfo(bm);
      beamAddD += info.absD * L;
      beamL += info.absL * L;
      ((bm.loads && bm.loads.D) || []).forEach(function (ld) {
        if (ld && !ld._fromSlab && ld.type === "point") { beamAddD += Math.abs(num(ld.P, 0)); }
      });
      ((bm.loads && bm.loads.L) || []).forEach(function (ld) {
        if (ld && !ld._fromSlab && ld.type === "point") { beamL += Math.abs(num(ld.P, 0)); }
      });
    });
    var totD = swStruct + swSlab + slabAddD + beamAddD;
    var totL = slabL + beamL;
    return {
      area: areaTot,
      swTot: swStruct + swSlab,
      slabAddD: slabAddD,
      beamAddD: beamAddD,
      totD: totD,
      totL: totL,
      unitD: areaTot > 0.1 ? (totD / areaTot) : 0,
      unitL: areaTot > 0.1 ? (totL / areaTot) : 0
    };
  }
  // 按板厚（mm）对本层楼板分组（显示板截面时不同板厚涂不同色）
  function buildSlabThickGroups(sf) {
    var map = {}, list = [];
    ((sf && sf.slabs) || []).forEach(function (sl) {
      var tMm = Math.round(num(sl.t, 0.12) * 1000);
      var k = String(tMm);
      if (!map[k]) {
        map[k] = { key: k, tMm: tMm, slabIds: [], colorIdx: 0 };
        list.push(map[k]);
      }
      map[k].slabIds.push(sl.id);
    });
    list.sort(function (a, b) {
      if (b.slabIds.length !== a.slabIds.length) { return b.slabIds.length - a.slabIds.length; }
      return a.tMm - b.tMm;
    });
    list.forEach(function (g, idx) { g.colorIdx = idx % SLAB_SWATCH.length; });
    return { map: map, list: list };
  }
  // YJK 2D 平面真实截面形状绘制（支持 实心矩形 / 实心圆 / H型钢 / 空心矩形钢管 / 空心圆钢管）
  function drawPlanColShape(ctx, cx, cy, sec, bs, fillCol, strokeCol, lw, bgCol) {
    var st = (sec && sec.type) || "rect";
    var dimW = (st === "circle" || st === "pipe") ? num(sec && sec.d, 0.4) : num(sec && sec.b, 0.5);
    var dimH = (st === "circle" || st === "pipe") ? num(sec && sec.d, 0.4) : num(sec && sec.h, 0.5);
    var bw = Math.max(3, dimW * bs);
    var bh = Math.max(3, dimH * bs);
    ctx.fillStyle = fillCol;
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = lw;
    if (st === "circle") {
      var r = Math.max(bw, bh) / 2;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (st === "pipe") {
      var ro = Math.max(bw, bh) / 2;
      var tRatio = Math.max(0.16, Math.min(0.38, num(sec && sec.t, 0.010) / Math.max(dimW, 0.05) * 2.2));
      var ri = Math.max(2.2, ro * (1 - tRatio));
      ctx.beginPath(); ctx.arc(cx, cy, ro, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = bgCol;
      ctx.beginPath(); ctx.arc(cx, cy, ri, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (st === "box") {
      var x0 = cx - bw / 2, y0 = cy - bh / 2;
      var twPx = Math.max(2.0, Math.min(bw * 0.30, (num(sec && (sec.tw || sec.t), 0.010) / Math.max(dimW, 0.05)) * bw * 2.2));
      var tfPx = Math.max(2.0, Math.min(bh * 0.30, (num(sec && (sec.tf || sec.t || sec.tw), 0.010) / Math.max(dimH, 0.05)) * bh * 2.2));
      ctx.fillRect(x0, y0, bw, bh);
      ctx.strokeRect(x0, y0, bw, bh);
      ctx.fillStyle = bgCol;
      ctx.fillRect(x0 + twPx, y0 + tfPx, Math.max(2, bw - 2 * twPx), Math.max(2, bh - 2 * tfPx));
      ctx.strokeRect(x0 + twPx, y0 + tfPx, Math.max(2, bw - 2 * twPx), Math.max(2, bh - 2 * tfPx));
    } else if (st === "I") {
      var xL = cx - bw / 2, xR = cx + bw / 2, yT = cy - bh / 2, yB = cy + bh / 2;
      var twI = Math.max(2.2, Math.min(bw * 0.32, (num(sec && sec.tw, 0.010) / Math.max(dimW, 0.05)) * bw * 2.4));
      var tfI = Math.max(2.4, Math.min(bh * 0.28, (num(sec && sec.tf, 0.014) / Math.max(dimH, 0.05)) * bh * 2.4));
      ctx.beginPath();
      ctx.moveTo(xL, yT); ctx.lineTo(xR, yT); ctx.lineTo(xR, yT + tfI);
      ctx.lineTo(cx + twI / 2, yT + tfI); ctx.lineTo(cx + twI / 2, yB - tfI);
      ctx.lineTo(xR, yB - tfI); ctx.lineTo(xR, yB); ctx.lineTo(xL, yB);
      ctx.lineTo(xL, yB - tfI); ctx.lineTo(cx - twI / 2, yB - tfI);
      ctx.lineTo(cx - twI / 2, yT + tfI); ctx.lineTo(xL, yT + tfI);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
    } else {
      ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
      ctx.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh);
    }
    return { bw: bw, bh: bh };
  }

  function matFromKey(key) {
    if (global.FrameModelUI && typeof global.FrameModelUI.findMat === "function") {
      var fm = global.FrameModelUI.findMat(key);
      if (fm) {
        var outM = { label: fm.name || fm.id || key, E: fm.E, nu: fm.nu, isConc: !!fm.isConc };
        if (Number(fm.fc) > 0) { outM.fc = Number(fm.fc); }
        if (Number(fm.ft) > 0) { outM.ft = Number(fm.ft); }
        if (Number(fm.ftk) > 0) { outM.ftk = Number(fm.ftk); }
        if (Number(fm.f) > 0) { outM.f = Number(fm.f); }
        return outM;
      }
    }
    var mats = (host && host.getMaterials && host.getMaterials()) || {};
    var m = mats[key];
    if (m) { return { label: key, E: m.E, nu: m.nu }; }
    if (key === "Q355" || key === "Q345" || key === "Q235") { return { label: key, E: 2.06e8, nu: 0.30 }; }
    if (key === "C25") { return { label: "C25", E: 2.80e7, nu: 0.20 }; }
    if (key === "C35") { return { label: "C35", E: 3.15e7, nu: 0.20 }; }
    if (key === "C40") { return { label: "C40", E: 3.25e7, nu: 0.20 }; }
    if (key === "C45") { return { label: "C45", E: 3.35e7, nu: 0.20 }; }
    if (key === "C50") { return { label: "C50", E: 3.45e7, nu: 0.20 }; }
    return { label: "C30", E: 3.0e7, nu: 0.20 };
  }

  function recompileAndSync(opts) {
    if (!host) { return; }
    host.compileYJK(opts);
    renderManagerPanel();
    syncYJKChrome();
  }

  /* ==================== 1. 顶部模式切换与 Ribbon 同步 ==================== */

  function syncYJKChrome() {
    if (!host) { return; }
    var yjk = isYJK();
    var D = host.getD();
    var plan2d = isPlan2DActive();
    document.body.classList.toggle("yjk-mode", yjk);
    document.body.classList.toggle("yjk-plan2d", plan2d);
    var seg = $("modelModeSeg");
    if (seg) {
      var btns = seg.querySelectorAll("button[data-mmode]");
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle("active", btns[i].getAttribute("data-mmode") === (yjk ? "yjk" : "free"));
      }
    }
    var yjkRib = $("yjkRibStrip");
    var yjkLoad = $("yjkLoadStrip");
    var freeModelRib = document.querySelector('#ribbonBar .rib-strip[data-rib="model"]');
    var freeLoadRib = document.querySelector('#ribbonBar .rib-strip[data-rib="load"]');
    var showYjkModelRib = yjk && D.menu === "model";
    var showYjkLoadRib = yjk && D.menu === "load" && plan2d;
    if (yjkRib) {
      yjkRib.classList.toggle("hidden", !showYjkModelRib);
      if (showYjkModelRib) { refreshYjkRibbonState(); }
    }
    if (yjkLoad) {
      yjkLoad.classList.toggle("hidden", !showYjkLoadRib);
      if (showYjkLoadRib) { refreshYjkRibbonState(); }
    }
    if (freeModelRib) {
      freeModelRib.classList.toggle("yjk-hidden", showYjkModelRib);
    }
    if (freeLoadRib) {
      freeLoadRib.classList.toggle("yjk-hidden", showYjkLoadRib);
    }
    var mgr = $("yjkManagerCard");
    var showMgr = yjk && (D.menu === "model" || (D.menu === "load" && plan2d));
    if (mgr) {
      mgr.classList.toggle("hidden", !showMgr);
      if (showMgr) { renderManagerPanel(); }
    }
    var hLoad = $("host-load");
    if (hLoad && D.menu === "load") {
      // YJK 标准层平面荷载下仅展示上方「YJK 楼面荷载」卡片，避免与下方 3D 荷载面板割裂
      hLoad.classList.toggle("hidden", !!(yjk && plan2d));
    }
    var loadScope3d = $("yjkLoadScope3d");
    var loadScope3dSep = $("yjkLoadScope3dSep");
    var loadDiffBtn = $("yjk-load-layer-diff");
    var show3dSwitch = !!(yjk && D.menu === "load" && !plan2d);
    if (loadScope3d) { loadScope3d.classList.toggle("hidden", !show3dSwitch); }
    if (loadDiffBtn) { loadDiffBtn.classList.toggle("hidden", !show3dSwitch); }
    if (loadScope3dSep) { loadScope3dSep.classList.toggle("hidden", !show3dSwitch); }
    if (show3dSwitch) {
      refreshYjkRibbonState();
      if (host && host.updateLoadContext) { host.updateLoadContext(); }
    }
    var slSwWrap = $("chk-slab-selfweight-wrap");
    var slSwChk = $("chk-slab-selfweight");
    var projSync = getProj();
    if (slSwWrap) {
      slSwWrap.classList.remove("hidden");
      if (slSwChk) {
        slSwChk.checked = (yjk && projSync) ? !!projSync.autoSlabSelfWeight : (D.autoSlabSelfWeight !== false);
      }
    }
    // YJK 建模阶段统一显示 4 子页（定义 / 楼层 / 属性 / 编辑），隐藏自由模式子面板避免重叠
    var tgtCur = getActiveTarget();
    var showYjkTabs = yjk && D.menu === "model";
    var ySub = $("yjkSubTabs");
    if (ySub) {
      ySub.classList.toggle("hidden", !showYjkTabs);
      if (showYjkTabs) {
        var yBtns = ySub.querySelectorAll("button[data-ytab]");
        for (var yi = 0; yi < yBtns.length; yi++) {
          yBtns[yi].classList.toggle("active", yBtns[yi].getAttribute("data-ytab") === ui.panelTab);
        }
      }
    }
    var mSub = $("modelSubTabs");
    if (mSub && D.menu === "model") { mSub.classList.toggle("hidden", showYjkTabs); }
    var pMod = $("pane-model");
    if (pMod && D.menu === "model") { pMod.classList.toggle("hidden", showYjkTabs); }
    if (!yjk && D.menu === "model" && global.FrameModelUI && typeof global.FrameModelUI.renderAll === "function") {
      var hDef = $("host-model-define");
      if (hDef && !hDef.innerHTML) { global.FrameModelUI.renderAll(); }
    }
    syncSelBar();
    syncUndoButtons();
    // 顶部全局「选择」按钮同步高亮状态
    var selBtn = document.querySelector('#ribbonBar button[data-rmode="select"]');
    if (selBtn) {
      var yjkToolSel = yjk && ((D.menu === "model" && (tgtCur.kind !== "assembly3d" || ui.tool === "spaceNode" || ui.tool === "spaceMember")) || (D.menu === "load" && plan2d));
      selBtn.classList.toggle("active", yjkToolSel ? (ui.tool === "select") : (D.mode === "select"));
    }
    // 将 0号窗 标牌准确同步为当前视图内容
    var w0 = $("wtag0");
    if (w0 && yjk) {
      var tgt = tgtCur;
      if (plan2d) {
        if (isSupportPlanActive()) {
          w0.textContent = "YJK 支座层 · 基础平面";
        } else if (isDesignPlanActive()) {
          w0.textContent = "YJK 平面配筋简图";
        } else if (D.menu === "check") {
          var sfC = getActiveStdFloor();
          w0.textContent = "YJK 核查 · " + (sfC ? sfC.name : "标准层");
        } else {
          var sf = getActiveStdFloor();
          w0.textContent = "YJK 平面 · " + (sf ? sf.name : "标准层");
        }
      } else {
        var wk0 = (D.winAssign && D.winAssign[0]) || "persp";
        if (wk0 === "plan") { w0.textContent = "0号 平面 Z=" + Number(D.planeZ || 0).toFixed(1) + "m"; }
        else if (wk0 === "secX") { w0.textContent = "0号 X向剖面 Y=" + Number(D.secY0 || 0).toFixed(1); }
        else if (wk0 === "secY") { w0.textContent = "0号 Y向剖面 X=" + Number(D.secX0 || 0).toFixed(1); }
        else if (tgt.kind === "space") { w0.textContent = "YJK 空间层 (3D)"; }
        else { w0.textContent = "YJK 全楼 3D"; }
      }
    }
    if (host && host.updateSliceNav) { host.updateSliceNav(); }
    if (typeof window !== "undefined" && typeof window.__updateRibbonOverflowUI === "function") {
      window.__updateRibbonOverflowUI();
    }
  }

  function setAutoSlabSelfWeight(enabled) {
    var proj = getProj();
    if (!proj) { return; }
    pushUndo();
    proj.autoSlabSelfWeight = !!enabled;
    if (proj.autoSlabSelfWeight && Math.abs(ui.defaults.slabD - (-5)) < 1e-6) {
      ui.defaults.slabD = -2.0;
    } else if (!proj.autoSlabSelfWeight && Math.abs(ui.defaults.slabD - (-2)) < 1e-6) {
      ui.defaults.slabD = -5.0;
    }
    var c1 = $("yjk-auto-slab-sw");
    if (c1) { c1.checked = !!proj.autoSlabSelfWeight; }
    var c2 = $("chk-slab-selfweight");
    if (c2) { c2.checked = !!proj.autoSlabSelfWeight; }
    recompileAndSync();
    if (host) { host.draw(); }
  }

  function refreshYjkRibbonState() {
    var tgt = getActiveTarget();
    var is3dScope = (tgt.kind === "assembly3d" || tgt.kind === "space");
    var isSupScope = (tgt.kind === "support");
    var scopeBtns = document.querySelectorAll("#yjkViewScope button[data-yscope]");
    for (var i = 0; i < scopeBtns.length; i++) {
      var sc = scopeBtns[i].getAttribute("data-yscope");
      scopeBtns[i].classList.toggle("active", is3dScope ? (sc === "assembly3d") : (sc === "std"));
    }
    var planTools = $("yjkPlanTools");
    var tools3d = $("yjk3dTools");
    if (planTools) {
      var hidePlanT = is3dScope || isSupScope;
      planTools.style.display = hidePlanT ? "none" : "inline-flex";
      planTools.classList.toggle("hidden", hidePlanT);
    }
    if (tools3d) { tools3d.style.display = is3dScope ? "inline-flex" : "none"; }
    var bVtChk = $("chk-btn-vt-toggle");
    if (bVtChk) { bVtChk.classList.toggle("active", !!ui.showVertTakedown); bVtChk.classList.toggle("pri", !!ui.showVertTakedown); }
    var cmDims = $("cmShowDimsChk");
    if (cmDims) { cmDims.checked = (ui.showDims !== false); }
    var cmDbl = $("cmShowBeamDoubleChk");
    if (cmDbl) { cmDbl.checked = !!ui.showBeamDouble; }
    var cmOnBtns = document.querySelectorAll("#cmOnionSeg button[data-onion]");
    for (var oi = 0; oi < cmOnBtns.length; oi++) {
      cmOnBtns[oi].classList.toggle("active", cmOnBtns[oi].getAttribute("data-onion") === (ui.onionSkin || "off"));
    }
    var modelDiffBtn = $("yjk-rib-layer-diff");
    if (modelDiffBtn) { modelDiffBtn.classList.toggle("hidden", !is3dScope); }
    var curP = getProj();
    var activeDiff = isLayerDiffHighlightActive();
    var ovSum = (curP && FrameYJK.getStoryOverridesSummary) ? FrameYJK.getStoryOverridesSummary(curP) : null;
    ["yjk-rib-layer-diff", "yjk-load-layer-diff"].forEach(function (bid) {
      var btn = $(bid);
      if (!btn) { return; }
      var isLoadBtn = (bid === "yjk-load-layer-diff");
      var nScope = ovSum ? (isLoadBtn ? ovSum.loadCount : ovSum.modelCount) : 0;
      var lblBase = isLoadBtn ? "👁 荷载修改" : "👁 构件修改";
      btn.classList.toggle("active", activeDiff);
      btn.textContent = nScope > 0 ? (lblBase + "(" + nScope + ")") : lblBase;
    });

    var isSpaceMode = (tgt.kind === "space");
    var nodeBtn = document.querySelector('#yjkRibStrip button[data-yflyout="node"]');
    if (nodeBtn) {
      var showSpaceNode = (ui.tool === "spaceNode") || (isSpaceMode && ui.tool !== "node");
      var nLbl = nodeBtn.querySelector(".yjk-fl-lbl");
      if (nLbl) { nLbl.textContent = showSpaceNode ? "🌐 空间点" : "● 节点"; }
    }
    var braceBtn = document.querySelector('#yjkRibStrip button[data-yflyout="brace"]');
    if (braceBtn) {
      var showSpaceMem = (ui.tool === "spaceMember") || (isSpaceMode && ui.tool !== "brace");
      var bLbl = braceBtn.querySelector(".yjk-fl-lbl");
      if (bLbl) { bLbl.textContent = showSpaceMem ? "🌐 空间杆" : "╱ 撑"; }
    }
    var slabBtn = $("yjk-rib-autoslab");
    if (slabBtn) {
      var sLbl = slabBtn.querySelector(".yjk-fl-lbl");
      if (sLbl) { sLbl.textContent = (ui.tool === "slabDraw") ? "⬠ 添板" : (ui.tool === "slab" ? "▣ 选生板" : "▣ 板"); }
      slabBtn.classList.toggle("active", ui.tool === "slab" || ui.tool === "slabDraw");
    }

    var tBtns = document.querySelectorAll("#yjkRibStrip button[data-ytool], #yjkLoadStrip button[data-ytool], #yjkManagerCard button[data-ytool]");
    for (var j = 0; j < tBtns.length; j++) {
      var tk = tBtns[j].getAttribute("data-ytool");
      var isAct = (tk === ui.tool) || (tk === "node" && ui.tool === "spaceNode") || (tk === "brace" && ui.tool === "spaceMember");
      tBtns[j].classList.toggle("active", isAct);
    }
    var selBtn = document.querySelector('#ribbonBar button[data-rmode="select"]');
    if (selBtn && isYJK() && host && host.getD) {
      var D2 = host.getD();
      var yjkToolSel2 = (D2.menu === "model" && (tgt.kind !== "assembly3d" || ui.tool === "spaceNode" || ui.tool === "spaceMember")) || (D2.menu === "load" && tgt.kind === "std");
      selBtn.classList.toggle("active", yjkToolSel2 ? (ui.tool === "select") : (D2.mode === "select"));
      selBtn.classList.remove("has-filter");
      selBtn.setAttribute("title", "选择模式（左键多选 / 右键取消）");
    } else if (selBtn) {
      selBtn.classList.remove("has-filter");
    }
    syncUndoButtons();
  }

  function setPanelTab(tab) {
    if (tab === "layout") { tab = "prop"; }
    ui.panelTab = (tab === "define" || tab === "floors" || tab === "prop" || tab === "edit") ? tab : "floors";
    var ySub = $("yjkSubTabs");
    if (ySub) {
      var btns = ySub.querySelectorAll("button[data-ytab]");
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle("active", btns[i].getAttribute("data-ytab") === ui.panelTab);
      }
    }
    renderManagerPanel();
  }

  function getBeamUdlVal(bm, cid) {
    var arr = bm && bm.loads && bm.loads[cid];
    if (!Array.isArray(arr)) { return 0; }
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].type === "udl") { return num(arr[i].q, 0); }
    }
    return 0;
  }

  function makeLoadCopySampleFromSlab(sl, autoSw) {
    if (!sl) { return null; }
    var defD = autoSw ? -2 : -5;
    var qD = num(sl.loads && sl.loads.D, defD);
    var qL = num(sl.loads && sl.loads.L, -2);
    return {
      kind: "slab",
      id: sl.id || "图例",
      loads: { D: qD, L: qL },
      summary: (sl.id ? ("板 " + sl.id + " · ") : "") + (autoSw ? "附D=" : "D=") + fmtLoadNum(qD) + ", L=" + fmtLoadNum(qL) + " kN/m²"
    };
  }

  function makeLoadCopySampleFromBeam(bm) {
    if (!bm) { return null; }
    var loadsCopy = JSON.parse(JSON.stringify(bm.loads || {}));
    var qD = getBeamUdlVal(bm, "D");
    var qL = getBeamUdlVal(bm, "L");
    var extraCnt = 0;
    Object.keys(loadsCopy).forEach(function (cid) {
      var arr = loadsCopy[cid];
      if (Array.isArray(arr)) {
        arr.forEach(function (it) {
          if (it && !(it.type === "udl" && (cid === "D" || cid === "L"))) { extraCnt++; }
        });
      }
    });
    return {
      kind: "beam",
      id: bm.id,
      loads: loadsCopy,
      summary: "梁 " + bm.id + " · qD=" + fmtLoadNum(qD) + ", qL=" + fmtLoadNum(qL) + " kN/m" + (extraCnt ? (" (+" + extraCnt + "项)") : "")
    };
  }

  function captureLoadCopySampleFromSelection() {
    var proj = getProj(), sf = getActiveStdFloor();
    if (!sf) { return null; }
    var autoSw = !!(proj && proj.autoSlabSelfWeight);
    var selSlabs = (ui.selSet && ui.selSet.slabs && ui.selSet.slabs.length) ? ui.selSet.slabs : ((ui.sel && ui.sel.kind === "slab") ? [ui.sel.id] : []);
    var selBeams = (ui.selSet && ui.selSet.beams && ui.selSet.beams.length) ? ui.selSet.beams : ((ui.sel && ui.sel.kind === "beam") ? [ui.sel.id] : []);
    if (selSlabs.length && (!selBeams.length || (ui.sel && ui.sel.kind === "slab"))) {
      var sl = sf.slabs.filter(function (s) { return s.id === selSlabs[0]; })[0];
      if (sl) { return makeLoadCopySampleFromSlab(sl, autoSw); }
    }
    if (selBeams.length) {
      var bm = sf.beams.filter(function (b) { return b.id === selBeams[0]; })[0];
      if (bm) { return makeLoadCopySampleFromBeam(bm); }
    }
    return null;
  }

  function setTool(tool) {
    var nextTool = tool || "select";
    if (nextTool === "slabLoad") { nextTool = "loadCopy"; }
    if (nextTool === "slabSelect") { nextTool = "slab"; }
    // 再次点击「荷载复制」时直接退出回选择模式
    if (nextTool === "loadCopy" && ui.tool === "loadCopy" && !ui._keepLoadCopySampleOnSetTool) {
      nextTool = "select";
    }
    var proj = getProj();
    var tgt = getActiveTarget();
    var planToolsList = ["axis", "node", "col", "beam", "wall", "brace", "slab", "slabDraw", "loadCopy"];
    var editToolsList = ["move", "copy", "mirror"];
    var spaceToolsList = ["spaceNode", "spaceMember"];

    // 支座层为只读基础视图：禁止在支座层激活构件绘建工具
    if (tgt.kind === "support" && (planToolsList.indexOf(nextTool) >= 0 || editToolsList.indexOf(nextTool) >= 0)) {
      if (host && host.showToast) { host.showToast("支座层为只读基础平面，请切换到标准层编辑构件"); }
      nextTool = "select";
    }
    // 全楼/空间模式下点击标准层平面工具或平面编辑工具：自动切至当前激活标准层平面并激活该工具
    if (proj && (tgt.kind === "assembly3d" || tgt.kind === "space") && (planToolsList.indexOf(nextTool) >= 0 || editToolsList.indexOf(nextTool) >= 0)) {
      var sfCur = getActiveStdFloor();
      if (sfCur) {
        proj.activeViewTarget = { kind: "std", id: sfCur.id };
        if (host && host.getD) {
          var Dp = host.getD();
          Dp.winAssign = ["plan", "persp", "secX", "secY"];
        }
        fitPlanView();
        ui.lastSummaryMsg = "已切至「" + sfCur.name + "」平面进行" + (editToolsList.indexOf(nextTool) >= 0 ? "编辑" : "绘建") + "（Ctrl+Z 撤销）。";
      }
    } else if (proj && tgt.kind === "std" && spaceToolsList.indexOf(nextTool) >= 0) {
      // 从平面点空间工具时切到全楼 3D 直接绘制空间构件
      proj.activeViewTarget = { kind: "assembly3d", id: "all" };
      if (host && host.getD) {
        var Ds = host.getD();
        Ds.winAssign = ["persp", "plan", "secX", "secY"];
      }
    }

    if (nextTool === "loadCopy") {
      if (!ui._keepLoadCopySampleOnSetTool) {
        ui.loadCopySample = captureLoadCopySampleFromSelection();
      }
      ui._keepLoadCopySampleOnSetTool = false;
    } else {
      ui.loadCopySample = null;
    }

    ui.tool = nextTool;
    if (nextTool !== "select") { ui.selFilter = "all"; }
    else if (!ui._keepSelFilterOnce) { /* 保持调用方在进入 select 时显式设定的临时过滤 */ }
    ui._keepSelFilterOnce = false;
    ui.pendingPt = null;
    ui.pendingSlabPts = [];
    ui.hoverSlabFace = null;
    ui.boxSel = null;
    ui.spaceHoverNid = null;
    ui.selSpace = null;
    if (isSpaceEditActive()) { syncSpaceCompiledSelection(null); }
    // 上下文自动切页：点绘建工具自动切到「属性」页，点移动/拷贝/镜像自动切到「编辑」页
    if (["axis", "node", "col", "beam", "wall", "brace", "slab", "slabDraw", "loadCopy", "spaceNode", "spaceMember"].indexOf(ui.tool) >= 0) {
      ui.panelTab = "prop";
    } else if (["move", "copy", "mirror"].indexOf(ui.tool) >= 0) {
      ui.panelTab = "edit";
    }
    refreshYjkRibbonState();
    syncYJKChrome();
    renderManagerPanel();
    updateStatusTip();
    if (host) { host.draw(); }
  }

  function setViewTarget(kind, id, opts) {
    var proj = getProj();
    if (!proj) { return; }
    var prevKind = proj.activeViewTarget && proj.activeViewTarget.kind;
    if (kind === "support") {
      proj.activeViewTarget = { kind: "support", id: "support" };
      ui.tool = "select";
      if (ui.rebarTarget && ui.rebarTarget.kind !== "support") { ui.rebarTarget = { kind: "support" }; }
    } else if (kind === "std") {
      var sfId = id || (proj.stdFloors[0] && proj.stdFloors[0].id);
      proj.activeViewTarget = { kind: "std", id: sfId };
      if (ui.tool.indexOf("space") === 0) { ui.tool = "select"; }
      if (ui.rebarTarget && ui.rebarTarget.kind === "support") { ui.rebarTarget = null; }
    } else if (kind === "space") {
      proj.activeViewTarget = { kind: "assembly3d", id: "all" };
      if (ui.tool !== "select" && ui.tool.indexOf("space") !== 0) { ui.tool = "select"; }
      var D = host.getD();
      D.winAssign = ["persp", "plan", "secX", "secY"];
    } else {
      proj.activeViewTarget = { kind: "assembly3d", id: "all" };
      ui.tool = "select";
      var D2 = host.getD();
      D2.winAssign = ["persp", "plan", "secX", "secY"];
    }
    ui.pendingPt = null;
    ui.pendingSlabPts = [];
    ui.boxSel = null;
    ui.spaceHoverNid = null;
    ui.selFilter = "all";
    if (!(opts && opts.keepSelection)) { clearSelSet(); }
    if (kind === "support") {
      var DsSup = host.getD();
      DsSup.winAssign = ["plan", "persp", "secX", "secY"];
      try {
        var supInfo = getSupportLayerInfo();
        DsSup.planeZ = Number(supInfo.minZ.toFixed(3));
        var inpZSup = $("in-planeZ");
        if (inpZSup) { inpZSup.value = String(DsSup.planeZ); }
      } catch (eSupZ) {}
      if (!(opts && opts.keepCam && (prevKind === "std" || prevKind === "support"))) {
        fitPlanView();
      }
    } else if (kind === "std") {
      // 标准层平面编辑：0号大窗为 2D 平面，1号小窗为全楼 3D 透视联动，2/3号为立面
      var D3 = host.getD();
      D3.winAssign = ["plan", "persp", "secX", "secY"];
      // 同步 planeZ 至该标准层对应的首个自然层顶标高，使状态栏及切片参考联动一致
      try {
        var matchSt = (proj.storyAssembly || []).filter(function (st) { return st && st.stdFloorId === proj.activeViewTarget.id; })[0];
        if (matchSt) {
          var zTopS = isFinite(matchSt.topElev) ? matchSt.topElev : (Number(matchSt.baseElev || 0) + Number(matchSt.height || 3.6));
          D3.planeZ = Number(zTopS.toFixed(3));
          var inpZ = $("in-planeZ");
          if (inpZ) { inpZ.value = String(D3.planeZ); }
        }
      } catch (ePz) {}
      if (!(opts && opts.keepCam && (prevKind === "std" || prevKind === "support"))) {
        fitPlanView();
      }
    }
    syncYJKChrome();
    if (host) { host.draw(); }
  }

  function getStdFloorNavInfo() {
    var proj = getProj();
    var list = (proj && proj.stdFloors) || [];
    if (!list.length) { return { count: 0, idx: -1, current: null, prev: null, next: null, isSupport: false }; }
    var tgt = getActiveTarget();
    var supEntry = { id: "__support__", name: "支座层 (基础)", isSupport: true };
    if (tgt && tgt.kind === "support") {
      return {
        count: list.length,
        idx: -1,
        current: supEntry,
        prev: null,
        next: list[0],
        isSupport: true
      };
    }
    var cur = getActiveStdFloor();
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (cur && list[i].id === cur.id) { idx = i; break; }
    }
    if (idx < 0) { idx = 0; cur = list[0]; }
    return {
      count: list.length,
      idx: idx,
      current: list[idx],
      prev: idx > 0 ? list[idx - 1] : supEntry,
      next: idx < list.length - 1 ? list[idx + 1] : null,
      isSupport: false
    };
  }

  function stepStdFloor(dir) {
    var info = getStdFloorNavInfo();
    if (!info.count) { return false; }
    var target = dir > 0 ? info.next : info.prev;
    if (!target) { return false; }
    if (target.isSupport) {
      setViewTarget("support", "support", { keepCam: true });
    } else {
      setViewTarget("std", target.id, { keepCam: true });
    }
    return true;
  }

  function pickStdFloorByCompiledNode(compiledNodeId) {
    var proj = getProj();
    if (!proj || !proj.stdFloors || !proj.stdFloors.length || compiledNodeId == null) { return false; }
    var cmap = host && host.getCompileMap ? host.getCompileMap() : null;
    var sfId = null;
    if (cmap && cmap.nodes && cmap.nodes[compiledNodeId]) {
      var meta = cmap.nodes[compiledNodeId];
      if (meta.stdFloorId && FrameYJK.stdFloorById(proj, meta.stdFloorId)) {
        sfId = meta.stdFloorId;
      } else if (meta.storyId && proj.storyAssembly) {
        var stMatch = proj.storyAssembly.filter(function (s) { return s.id === meta.storyId; })[0];
        if (stMatch && FrameYJK.stdFloorById(proj, stMatch.stdFloorId)) { sfId = stMatch.stdFloorId; }
      }
    }
    if (!sfId && host && host.getFreeState && proj.storyAssembly && proj.storyAssembly.length) {
      var fs = host.getFreeState();
      var nd = fs && fs.model && fs.model.nodes
        ? fs.model.nodes.filter(function (n) { return n.id === compiledNodeId; })[0]
        : null;
      if (nd) {
        var nzVal = isFinite(nd.z) ? nd.z : 0;
        var bestSt = null, bestD = Infinity;
        proj.storyAssembly.forEach(function (st) {
          var d = Math.abs((st.topElev != null ? st.topElev : 0) - nzVal);
          if (d < bestD) { bestD = d; bestSt = st; }
        });
        if (bestSt && FrameYJK.stdFloorById(proj, bestSt.stdFloorId)) { sfId = bestSt.stdFloorId; }
      }
    }
    if (!sfId) { return false; }
    setViewTarget("std", sfId, { keepCam: true });
    return true;
  }

  function updateStatusTip() {
    var el = $("status-help");
    if (!el || !isYJK()) { return; }
    var tips = {
      select: "YJK 选择：左键单选、Shift加选、拖拉框选（右拉蓝框全包 / 左拉绿框碰触）；Del 删除，Ctrl+Z 撤销",
      axis: ui.axisMode === "offset"
        ? "平行偏移轴线：点击画布中任意主轴线或辅助轴线，按左侧偏移距 d 生成平行辅助线"
        : "两点绘辅助轴线：依次点击两点生成正交/斜交辅助轴线（按住 Shift 锁定水平/竖直）",
      node: "节点工具：点击画布捕捉点放置节点；或在左侧一键按轴线交点生成全部节点",
      col: "布柱：点击节点/轴交点单布柱，或按住左键拉框在框内所有节点批量布柱",
      beam: "布梁：依次点击两节点连续布梁（遇中间节点自动打断；按住 Alt 点击轴线可整轴批量布梁；右键或 Esc 结束当前链）",
      wall: "布剪力墙：依次点击两点生成全层高剪力墙（真 6DOF 壳，遇中间节点自动打断）",
      brace: "布层内斜撑：点击起点(层底)与终点(层顶)生成斜撑",
      slab: "选择生板：点击封闭梁/墙区域单块生板，或按住左键拉框（右拉全包 / 左拉碰触）自动查找封闭范围生板（不覆盖已有板厚与板洞）",
      slabDraw: "手动添板：依次点击 3+ 个角点（已点 " + (ui.pendingSlabPts ? ui.pendingSlabPts.length : 0) + " 点），点击起点 / 双击 / 右键 / Enter 闭合生成楼板；Backspace 撤回一点，Esc 取消",
      loadCopy: ui.loadCopySample
        ? ("荷载复制：样本「" + ui.loadCopySample.summary + "」→ 点击其他" + (ui.loadCopySample.kind === "slab" ? "楼板" : "梁") + "应用相同荷载（右键 / Esc 退出）")
        : "荷载复制：请先在平面点击一块楼板或一根梁作为荷载样本（右键 / Esc 退出）",
      move: "移动选中对象：在画布点击基点→目标点（或在左侧「编辑」页输入 Δx, Δy 精确移动）",
      copy: "拷贝/阵列选中对象：在画布点击基点→目标点（可在左侧设置份数 N 连续阵列）",
      mirror: "镜像拷贝选中对象：在画布点击两点定义对称轴（或在左侧点水平/竖直镜像）",
      spaceNode: "空间层节点：在 3D 视图点击放置空间节点（可捕捉主体节点对齐 X/Y，标高取空间标高 Z）",
      spaceMember: "空间层杆件：点击主体楼层节点（自动建立 AnchorRef 随层高联动）或空间节点连杆"
    };
    if (isSpaceEditActive() && ui.tool === "select") {
      el.textContent = "空间层选择：主体楼层已锁定淡显（构件不可选），仅空间层节点/杆件/面可选，按 Delete 删除";
    } else {
      el.textContent = tips[ui.tool] || tips.select;
    }
  }

  /* ==================== 2. 左侧停靠面板：楼层与空间管理器 ==================== */

  function renderManagerPanel() {
    var box = $("yjkManagerCard");
    if (!box) { return; }
    var D = host && host.getD ? host.getD() : {};
    if (!isYJK() || (D.menu !== "model" && D.menu !== "load")) {
      box.classList.add("hidden");
      return;
    }
    var proj = getProj();
    if (!proj) { return; }
    box.classList.remove("hidden");

    var tgt = getActiveTarget();

    // 荷载菜单下：展示紧凑的「标准层荷载」面板（支持选中板/梁就地改载、恒活分色图例与荷载复制格式刷）
    if (D.menu === "load") {
      var sfCur = getActiveStdFloor();
      var autoSw = !!(proj && proj.autoSlabSelfWeight);
      var hl = [];
      hl.push('<div class="sec-head"><span class="sec-ttl">YJK 标准层荷载</span>');
      hl.push('<span class="sec-acts"><button type="button" class="ibtn' + (ui.tool === "loadCopy" ? " active" : "") + '" data-ytool="loadCopy" title="先选一块板或一根梁，点击后依次点击其他同类板/梁复制相同荷载">📋 荷载复制</button></span></div>');
      hl.push('<div class="sec-body">');
      hl.push('<div class="inline-row" style="gap:6px;margin-bottom:5px"><span style="font-size:11px;color:var(--tx-2);white-space:nowrap">标准层</span>');
      hl.push('<select id="yjk-load-sf" style="flex:1;height:24px;font-size:11.5px">');
      (proj.stdFloors || []).forEach(function (sf) {
        hl.push('<option value="' + esc(sf.id) + '"' + (sfCur && sfCur.id === sf.id ? " selected" : "") + '>' + esc(sf.name) + '</option>');
      });
      hl.push('</select></div>');
      hl.push('<label class="chk" style="margin:3px 0 5px;font-size:11.5px" title="开启后按每块板厚×材料容重自动计入板自重（D工况），楼面恒载仅填面层/附加恒载；关闭时按总恒载计">' +
        '<input type="checkbox" id="yjk-auto-slab-sw"' + (autoSw ? ' checked' : '') + ' /> 自动考虑板自重（按板厚×容重单列计入 D）</label>');
      if (ui.tool === "loadCopy") {
        hl.push('<div class="yjk-ctx-box" style="margin:5px 0;border-color:#10b981;background:rgba(16,185,129,0.08)">');
        if (ui.loadCopySample) {
          hl.push('<div class="yjk-ctx-ttl" style="color:#10b981">📋 正在复制荷载（' + (ui.loadCopySample.kind === "slab" ? '楼板' : '梁') + '）</div>');
          hl.push('<div class="yjk-ctx-sub" style="margin-bottom:5px">样本：<b>' + esc(ui.loadCopySample.summary) + '</b><br>点击画布中其他' + (ui.loadCopySample.kind === "slab" ? '楼板' : '梁') + '即可套用相同荷载（右键 / Esc 退出）</div>');
          hl.push('<div class="inline-row" style="gap:4px">' +
            '<button type="button" class="ibtn" id="yjk-lc-repick" style="flex:1">重选样本</button>' +
            '<button type="button" class="ibtn" id="yjk-lc-exit">退出</button>' +
            '</div>');
        } else {
          hl.push('<div class="yjk-ctx-ttl" style="color:#10b981">📋 荷载复制 · 请选择样本</div>');
          hl.push('<div class="yjk-ctx-sub" style="margin-bottom:5px">请在平面点击一块 <b>楼板</b> 或一根 <b>梁</b> 作为荷载样本，随后点击其他同类构件复制其荷载。</div>');
          hl.push('<button type="button" class="ibtn" id="yjk-lc-exit" style="width:100%">退出复制</button>');
        }
        hl.push('</div>');
      }
      var sfSum = sfCur ? computeStdFloorLoadSummary(proj, sfCur) : null;
      if (sfSum && sfSum.area > 0.1) {
        hl.push('<div class="yjk-ctx-box" style="margin:4px 0 5px;padding:5px 7px;background:rgba(56,189,248,0.06)">' +
          '<div style="display:flex;justify-content:space-between;align-items:baseline;font-size:11px;font-weight:600;color:var(--tx-1)">' +
          '<span>本层荷载校核 (' + sfSum.area.toFixed(0) + 'm²)</span>' +
          '<span style="color:#0284c7">恒 ' + sfSum.unitD.toFixed(1) + ' · 活 ' + sfSum.unitL.toFixed(1) + ' kN/m²</span></div>' +
          '<div style="font-size:10px;color:var(--tx-2);margin-top:2px">总恒 <b>' + sfSum.totD.toFixed(0) + '</b>kN（自重 ' + sfSum.swTot.toFixed(0) + ' + 板面 ' + sfSum.slabAddD.toFixed(0) + ' + 梁墙 ' + sfSum.beamAddD.toFixed(0) + '）· 总活 <b>' + sfSum.totL.toFixed(0) + '</b>kN</div>' +
          '</div>');
      }
      if (sfCur && ((sfCur.slabs && sfCur.slabs.length > 0) || (sfCur.beams && sfCur.beams.length > 0))) {
        hl.push('<div class="yjk-pill-row" style="margin-top:4px">' +
          (sfCur.slabs && sfCur.slabs.length > 0 ? '<button type="button" class="yjk-pill ysel-quick" data-qsel="slabs">选本层全部板 (' + sfCur.slabs.length + ')</button>' : '') +
          (sfCur.beams && sfCur.beams.length > 0 ? '<button type="button" class="yjk-pill ysel-quick" data-qsel="beams">选本层全部梁 (' + sfCur.beams.length + ')</button>' : '') +
          '<span class="yjk-ctx-sub" style="margin-left:4px">点选/框选构件后下方直接编辑</span>' +
        '</div>');
      }
      if (sfCur && sfCur.slabs && sfCur.slabs.length > 0) {
        // 恒活组合+导荷方式分色图例（点整行选同组，点 📋 复制到其他板）
        var grpInfo = buildSlabLoadGroups(sfCur);
        if (grpInfo.list.length) {
          hl.push('<div class="yjk-ctx-box" style="margin-top:6px"><div class="yjk-ctx-ttl">楼面荷载分色图例（按' + (autoSw ? '附加D+L' : '总D+L') + '与导荷方式）</div>');
          hl.push('<div style="display:flex;flex-direction:column;gap:3px">');
          grpInfo.list.forEach(function (g, gi) {
            var swCol = SLAB_SWATCH[g.colorIdx % SLAB_SWATCH.length];
            hl.push('<div style="display:flex;align-items:center;gap:5px;font-size:11px">' +
              '<button type="button" class="yjk-pill yjk-lg-sel" data-lgi="' + gi + '" ' +
              'style="flex:1;justify-content:flex-start;text-align:left;gap:6px;padding:2px 6px" title="点击一键选中本层该荷载组合的全部楼板">' +
              '<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:' + swCol + ';opacity:0.75;flex:0 0 auto"></span>' +
              '<span>' + (autoSw ? '附D=' : '总D=') + fmtLoadNum(g.absD) + ' · L=' + fmtLoadNum(g.absL) + (g.modeTag ? (' ' + g.modeTag) : '') + '</span>' +
              '<span style="margin-left:auto;color:var(--tx-2)">' + g.slabIds.length + '块</span>' +
              '</button>' +
              '<button type="button" class="yjk-pill yjk-lg-copy" data-lgi="' + gi + '" data-d="' + g.rawD + '" data-l="' + g.rawL + '" title="以此组荷载为样本，点击其他楼板复制">📋</button>' +
              '</div>');
          });
          hl.push('</div></div>');
        }
      }
      if (sfCur && sfCur.beams && sfCur.beams.length > 0) {
        var bmGrpInfo = buildBeamLoadGroups(sfCur);
        if (bmGrpInfo.list.length) {
          var bmPalLg = (D && D.light) ? BEAM_LOAD_PAL_LIGHT : BEAM_LOAD_PAL_DARK;
          hl.push('<div class="yjk-ctx-box" style="margin-top:6px"><div class="yjk-ctx-ttl">梁荷载分色图例（填充墙等直接荷载 · 同载同色）</div>');
          hl.push('<div style="display:flex;flex-direction:column;gap:3px">');
          bmGrpInfo.list.forEach(function (g, gi) {
            var bCol = bmPalLg[g.colorIdx % bmPalLg.length];
            var bDesc = [];
            if (g.absD > 1e-6) { bDesc.push("恒" + fmtLoadNum(g.absD)); }
            if (g.absL > 1e-6) { bDesc.push("活" + fmtLoadNum(g.absL)); }
            if (g.hasPt) { bDesc.push("集中"); }
            if (g.hasTrap) { bDesc.push("梯形"); }
            hl.push('<div style="display:flex;align-items:center;gap:5px;font-size:11px">' +
              '<button type="button" class="yjk-pill yjk-bg-sel" data-bgi="' + gi + '" ' +
              'style="flex:1;justify-content:flex-start;text-align:left;gap:6px;padding:2px 6px" title="点击一键选中本层相同荷载的全部梁">' +
              '<span style="display:inline-block;width:12px;height:4px;border-radius:2px;background:' + bCol + ';flex:0 0 auto"></span>' +
              '<span>' + (bDesc.join(" · ") || "附加载") + ' kN/m</span>' +
              '<span style="margin-left:auto;color:var(--tx-2)">' + g.beamIds.length + '根</span>' +
              '</button>' +
              '<button type="button" class="yjk-pill yjk-bg-copy" data-bgi="' + gi + '" data-bid="' + esc(g.sampleBeamId) + '" title="以此组梁荷载为样本，点击其他梁复制">📋</button>' +
              '</div>');
          });
          hl.push('</div></div>');
        }
      }
      // 若平面已选中一块或多块楼板，以及/或一根或多根梁，允许就地批量修改其荷载或一键复制给其他构件
      var selSlabIdsL = (sfCur && ui.selSet && ui.selSet.slabs && ui.selSet.slabs.length)
        ? ui.selSet.slabs
        : ((ui.sel && sfCur && ui.sel.kind === "slab") ? [ui.sel.id] : []);
      var selBeamIdsL = (sfCur && ui.selSet && ui.selSet.beams && ui.selSet.beams.length)
        ? ui.selSet.beams
        : ((ui.sel && sfCur && ui.sel.kind === "beam") ? [ui.sel.id] : []);
      if (selSlabIdsL.length > 0 && sfCur) {
        var selSlsL = sfCur.slabs.filter(function (s) { return selSlabIdsL.indexOf(s.id) >= 0; });
        var slL = selSlsL[0];
        if (slL) {
          var isMultiSl = selSlsL.length > 1;
          var defD = autoSw ? -2 : -5;
          var dSameL = allNumSame(selSlsL, function (s) { return num(s.loads && s.loads.D, defD); });
          var lSameL = allNumSame(selSlsL, function (s) { return num(s.loads && s.loads.L, -2); });
          var tSameL = allNumSame(selSlsL, function (s) { return num(s.t, 0.12); });
          var mSameL = allStrSame(selSlsL, function (s) { return s.loadMode || "twoWay"; });
          var swVal = FrameYJK.slabSelfWeight ? FrameYJK.slabSelfWeight(slL) : (-25 * num(slL.t, 0.12));
          var addDVal = num(slL.loads && slL.loads.D, defD);
          hl.push('<div class="yjk-ctx-box" style="margin-top:6px"><div class="yjk-ctx-ttl">' +
            (isMultiSl ? ('批量楼板荷载（已选 ' + selSlsL.length + ' 块）') : ('已选楼板 · ' + esc(slL.id))) + '</div>');
          var slTpls = (proj && proj.loadTemplates && proj.loadTemplates.slabs) || (FrameYJK.DEFAULT_LOAD_TEMPLATES && FrameYJK.DEFAULT_LOAD_TEMPLATES.slabs) || [];
          if (slTpls.length) {
            hl.push('<label class="mui-row-lab" style="margin-bottom:4px;font-size:10.5px">功能模板<select id="yp-sl-tpl" style="flex:1"><option value="">— 套用房间/楼面荷载模板 —</option>' +
              slTpls.map(function (tp) {
                return '<option value="' + esc(tp.id) + '">' + esc(tp.name) + (tp.isOpening ? ' [板洞]' : (' (D=' + Math.abs(tp.D) + ' L=' + Math.abs(tp.L) + ')')) + '</option>';
              }).join("") + '</select></label>');
          }
          if (!isMultiSl && FrameYJK.inspectSlabAspect && !slL.isOpening) {
            var nMapA = {}; (sfCur.nodes || []).forEach(function (n) { nMapA[n.id] = n; });
            var ptsA = (slL.nodeIds || []).map(function (id) { return nMapA[id]; }).filter(Boolean);
            var aspA = FrameYJK.inspectSlabAspect(ptsA);
            if (aspA.ratio >= 2.0 && (slL.loadMode || "twoWay") === "twoWay") {
              hl.push('<div style="margin-bottom:4px;padding:3px 6px;border-radius:4px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);font-size:10.5px;display:flex;align-items:center;justify-content:space-between;gap:4px">' +
                '<span>⚠ 长宽比 ' + aspA.ratio.toFixed(2) + ' ≥ 2.0</span>' +
                '<button type="button" class="yjk-pill" id="yp-sl-fix-oneway" data-mode="' + aspA.suggestedMode + '">改' + (aspA.suggestedMode === "oneWayX" ? "单向X" : "单向Y") + '</button></div>');
            }
          }
          if (autoSw && !slL.isOpening) {
            if (isMultiSl && (!tSameL || !dSameL)) {
              hl.push('<div style="font-size:10.5px;color:var(--tx-2);margin-bottom:4px">各板板厚/附加恒载不同，按各自板厚计自重；留空项保持原值</div>');
            } else {
              hl.push('<div style="font-size:10.5px;color:var(--tx-2);margin-bottom:4px">板厚 ' + Math.round(num(slL.t, 0.12) * 1000) + 'mm · 自重 <b>' + swVal.toFixed(2) + '</b> + 附加D <b>' + addDVal.toFixed(2) + '</b> = 合计D <b>' + (swVal + addDVal).toFixed(2) + '</b> kN/m²</div>');
            }
          }
          hl.push('<div class="grid2">');
          hl.push('<label>' + (autoSw ? '附加恒 D' : '总恒载 D') + '<input type="number" step="0.5" id="yp-sl-d" value="' + (dSameL ? addDVal : '') + '"' + (dSameL ? '' : ' placeholder="混合"') + '></label>');
          hl.push('<label>活载 L<input type="number" step="0.5" id="yp-sl-l" value="' + (lSameL ? num(slL.loads && slL.loads.L, -2) : '') + '"' + (lSameL ? '' : ' placeholder="混合"') + '></label>');
          hl.push('<label style="grid-column:1/-1">导荷方式<select id="yp-sl-mode">' +
            (mSameL ? '' : '<option value="__mixed__" selected>（混合·不变）</option>') +
            '<option value="twoWay"' + (mSameL && (slL.loadMode || "twoWay") === "twoWay" ? " selected" : "") + '>双向45°</option>' +
            '<option value="oneWayX"' + (mSameL && slL.loadMode === "oneWayX" ? " selected" : "") + '>单向X</option>' +
            '<option value="oneWayY"' + (mSameL && slL.loadMode === "oneWayY" ? " selected" : "") + '>单向Y</option>' +
            '<option value="femShell"' + (mSameL && slL.loadMode === "femShell" ? " selected" : "") + '>壳板</option>' +
            '</select></label>');
          hl.push('</div><div class="inline-row" style="margin-top:4px;gap:10px">' +
            '<label class="chk" style="font-size:10.5px"><input type="checkbox" id="yp-sl-open"' + (slL.isOpening ? ' checked' : '') + '> 板洞(不导荷)</label>' +
            '<label class="chk" style="font-size:10.5px"><input type="checkbox" id="yp-sl-cant"' + (slL.isCantilever ? ' checked' : '') + '> 悬挑板</label>' +
            '</div><div class="inline-row" style="margin-top:5px;gap:4px">');
          hl.push('<button type="button" class="ibtn pri" id="yp-apply-sl" style="flex:1">' +
            (isMultiSl ? ('批量应用 (' + selSlsL.length + ' 块)') : '应用楼板荷载') + '</button>');
          if (!isMultiSl || (dSameL && lSameL)) {
            hl.push('<button type="button" class="ibtn" id="yp-copy-sl-load" title="以当前楼板荷载为样本，点击其他楼板快速复制">📋 复制</button>');
          }
          hl.push('</div></div>');
        }
      }
      if (selBeamIdsL.length > 0 && sfCur) {
        var selBmsL = sfCur.beams.filter(function (b) { return selBeamIdsL.indexOf(b.id) >= 0; });
        var bmL = selBmsL[0];
        if (bmL) {
          var isMultiBm = selBmsL.length > 1;
          var qDbm = getBeamUdlVal(bmL, "D");
          var qLbm = getBeamUdlVal(bmL, "L");
          var qDSameBm = !isMultiBm || selBmsL.every(function (b) { return Math.abs(getBeamUdlVal(b, "D") - qDbm) <= 1e-6; });
          var qLSameBm = !isMultiBm || selBmsL.every(function (b) { return Math.abs(getBeamUdlVal(b, "L") - qLbm) <= 1e-6; });
          hl.push('<div class="yjk-ctx-box" style="margin-top:6px"><div class="yjk-ctx-ttl">' +
            (isMultiBm ? ('批量梁附加荷载（已选 ' + selBmsL.length + ' 根）') : ('已选梁荷载 · ' + esc(bmL.id))) + '</div>');
          if (!qDSameBm || !qLSameBm) {
            hl.push('<div style="font-size:10.5px;color:var(--tx-2);margin-bottom:4px">所选梁荷载不一致：留空项保持原值，仅覆写填写项。</div>');
          }
          hl.push('<div class="grid2">');
          hl.push('<label>附加恒载 qD(kN/m)<input type="number" step="1" id="yp-bml-qd" value="' + (qDSameBm ? num(qDbm, 0) : '') + '"' + (qDSameBm ? '' : ' placeholder="混合"') + '></label>');
          hl.push('<label>附加活载 qL(kN/m)<input type="number" step="1" id="yp-bml-ql" value="' + (qLSameBm ? num(qLbm, 0) : '') + '"' + (qLSameBm ? '' : ' placeholder="混合"') + '></label>');
          hl.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
          hl.push('<button type="button" class="ibtn pri" id="yp-apply-bm-load" style="flex:1">' +
            (isMultiBm ? ('批量应用 (' + selBmsL.length + ' 根)') : '应用梁附加荷载') + '</button>');
          if (!isMultiBm || (qDSameBm && qLSameBm)) {
            hl.push('<button type="button" class="ibtn" id="yp-copy-bm-load" title="以当前梁荷载为样本，点击其他梁快速复制">📋 复制</button>');
          }
          hl.push('</div>');
          // 填充墙线荷载计算器 & 墙体模板库
          var wlTpls = (proj && proj.loadTemplates && proj.loadTemplates.walls) || (FrameYJK.DEFAULT_LOAD_TEMPLATES && FrameYJK.DEFAULT_LOAD_TEMPLATES.walls) || [];
          var wc = ui.wallCalc || {};
          var repStWC = (proj && proj.storyAssembly || []).filter(function (s) { return s.stdFloorId === sfCur.id; })[0];
          var defWallH = repStWC ? num(repStWC.height, sfCur.defaultHeight || 3.6) : num(sfCur.defaultHeight, 3.6);
          var defBeamH = bmL.sec && bmL.sec.h ? num(bmL.sec.h, 0.6) : 0.6;
          var wcRes = FrameYJK.calcInfillWallLineLoad ? FrameYJK.calcInfillWallLineLoad({
            thicknessMm: wc.thicknessMm, masonryGamma: wc.masonryGamma,
            wallHeight: defWallH, beamHeight: defBeamH,
            plasterMm: wc.plasterMm, plasterGamma: wc.plasterGamma, openingRatio: wc.openingRatio
          }) : { q: 0, hNet: 0, areaWeight: 0 };
          hl.push('<div style="margin-top:6px;padding:5px 6px;border-radius:4px;border:1px solid var(--bd-hair);background:rgba(245,158,11,0.06)">' +
            '<div style="font-size:10.5px;font-weight:600;color:var(--tx-1);margin-bottom:3px">填充墙线荷载计算器（自动扣梁高）</div>' +
            '<select id="yp-wc-tpl" style="width:100%;height:22px;font-size:10.5px;margin-bottom:4px">' +
            '<option value="">— 选择墙体做法模板 —</option>' +
            wlTpls.map(function (t) { return '<option value="' + esc(t.id) + '"' + (wc.tplId === t.id ? ' selected' : '') + '>' + esc(t.name) + '</option>'; }).join("") +
            '</select>' +
            '<div class="grid2" style="gap:3px">' +
            '<label style="font-size:10px">墙厚(mm)<input type="number" step="20" id="yp-wc-thk" value="' + num(wc.thicknessMm, 200) + '"></label>' +
            '<label style="font-size:10px">容重(kN/m³)<input type="number" step="0.5" id="yp-wc-gam" value="' + num(wc.masonryGamma, 6.5) + '"></label>' +
            '<label style="font-size:10px">双面抹灰(mm)<input type="number" step="5" id="yp-wc-pls" value="' + num(wc.plasterMm, 20) + '"></label>' +
            '<label style="font-size:10px">开洞率(%)<input type="number" step="5" min="0" max="80" id="yp-wc-op" value="' + Math.round(num(wc.openingRatio, 0) * 100) + '"></label>' +
            '</div>' +
            '<div class="inline-row" style="margin-top:4px;justify-content:space-between;align-items:center;font-size:10.5px">' +
            '<span id="yp-wc-out">净高 ' + wcRes.hNet.toFixed(2) + 'm → <b>' + wcRes.q.toFixed(2) + '</b> kN/m</span>' +
            '<button type="button" class="ibtn" id="yp-wc-fill" style="padding:1px 6px;font-size:10.5px" data-q="' + wcRes.q + '">填入并应用</button>' +
            '</div></div>');
          if (!isMultiBm) {
            hl.push(renderBeamSlabTransferHTML(sfCur, bmL));
          }
          hl.push('</div>');
        }
      }
      hl.push('</div>');
      box.innerHTML = hl.join("");
      var sfSel = $("yjk-load-sf");
      if (sfSel) {
        sfSel.addEventListener("change", function () { setViewTarget("std", this.value); });
      }
      var swChk = $("yjk-auto-slab-sw");
      if (swChk) {
        swChk.addEventListener("change", function () {
          setAutoSlabSelfWeight(!!this.checked);
        });
      }
      var slTplSel = $("yp-sl-tpl");
      if (slTplSel) {
        slTplSel.addEventListener("change", function () {
          var tid = this.value; if (!tid) { return; }
          var tpls = (proj && proj.loadTemplates && proj.loadTemplates.slabs) || (FrameYJK.DEFAULT_LOAD_TEMPLATES && FrameYJK.DEFAULT_LOAD_TEMPLATES.slabs) || [];
          var tp = tpls.filter(function (x) { return x.id === tid; })[0];
          if (!tp) { return; }
          if ($("yp-sl-d")) { $("yp-sl-d").value = tp.D; }
          if ($("yp-sl-l")) { $("yp-sl-l").value = tp.L; }
          if ($("yp-sl-open")) { $("yp-sl-open").checked = !!tp.isOpening; }
          if (tp.id === "S_BALC" && $("yp-sl-cant")) { $("yp-sl-cant").checked = true; }
          var appBtn = $("yp-apply-sl");
          if (appBtn) { appBtn.click(); }
        });
      }
      var bFixOW = $("yp-sl-fix-oneway");
      if (bFixOW) {
        bFixOW.addEventListener("click", function () {
          var md = this.getAttribute("data-mode");
          if ($("yp-sl-mode") && md) { $("yp-sl-mode").value = md; }
          var appBtn = $("yp-apply-sl");
          if (appBtn) { appBtn.click(); }
        });
      }
      function updateWallCalcPreview() {
        if (!sfCur || !selBeamIdsL.length || !FrameYJK.calcInfillWallLineLoad) { return; }
        var bm0 = sfCur.beams.filter(function (b) { return b.id === selBeamIdsL[0]; })[0];
        var repStW = (proj && proj.storyAssembly || []).filter(function (s) { return s.stdFloorId === sfCur.id; })[0];
        var wh = repStW ? num(repStW.height, sfCur.defaultHeight || 3.6) : num(sfCur.defaultHeight, 3.6);
        var bh = (bm0 && bm0.sec && bm0.sec.h) ? num(bm0.sec.h, 0.6) : 0.6;
        var res = FrameYJK.calcInfillWallLineLoad({
          thicknessMm: ui.wallCalc.thicknessMm, masonryGamma: ui.wallCalc.masonryGamma,
          wallHeight: wh, beamHeight: bh,
          plasterMm: ui.wallCalc.plasterMm, plasterGamma: ui.wallCalc.plasterGamma, openingRatio: ui.wallCalc.openingRatio
        });
        var tplList = (proj && proj.loadTemplates && proj.loadTemplates.walls) || (FrameYJK.DEFAULT_LOAD_TEMPLATES && FrameYJK.DEFAULT_LOAD_TEMPLATES.walls) || [];
        var tplCur = tplList.filter(function (x) { return x.id === ui.wallCalc.tplId; })[0];
        if (tplCur && tplCur.isFixed) { res = FrameYJK.calcInfillWallLineLoad(tplCur); }
        else if (tplCur && tplCur.fixedH != null) {
          res = FrameYJK.calcInfillWallLineLoad(Object.assign({}, ui.wallCalc, { fixedH: tplCur.fixedH }));
        }
        var outEl = $("yp-wc-out");
        if (outEl) { outEl.innerHTML = '净高 ' + res.hNet.toFixed(2) + 'm → <b>' + res.q.toFixed(2) + '</b> kN/m'; }
        var fillBtn = $("yp-wc-fill");
        if (fillBtn) { fillBtn.setAttribute("data-q", String(res.q)); }
      }
      var wcTpl = $("yp-wc-tpl");
      if (wcTpl) {
        wcTpl.addEventListener("change", function () {
          var tid = this.value;
          ui.wallCalc.tplId = tid;
          var tplList = (proj && proj.loadTemplates && proj.loadTemplates.walls) || (FrameYJK.DEFAULT_LOAD_TEMPLATES && FrameYJK.DEFAULT_LOAD_TEMPLATES.walls) || [];
          var tp = tplList.filter(function (x) { return x.id === tid; })[0];
          if (tp && !tp.isFixed) {
            ui.wallCalc.thicknessMm = num(tp.thicknessMm, 200);
            ui.wallCalc.masonryGamma = num(tp.masonryGamma, 6.5);
            ui.wallCalc.plasterMm = num(tp.plasterMm, 20);
            ui.wallCalc.openingRatio = num(tp.openingRatio, 0);
            if ($("yp-wc-thk")) { $("yp-wc-thk").value = ui.wallCalc.thicknessMm; }
            if ($("yp-wc-gam")) { $("yp-wc-gam").value = ui.wallCalc.masonryGamma; }
            if ($("yp-wc-pls")) { $("yp-wc-pls").value = ui.wallCalc.plasterMm; }
            if ($("yp-wc-op")) { $("yp-wc-op").value = Math.round(ui.wallCalc.openingRatio * 100); }
          }
          updateWallCalcPreview();
        });
      }
      [["yp-wc-thk", "thicknessMm", 1], ["yp-wc-gam", "masonryGamma", 1], ["yp-wc-pls", "plasterMm", 1], ["yp-wc-op", "openingRatio", 0.01]].forEach(function (cfg) {
        var el = $(cfg[0]);
        if (el) {
          el.addEventListener("input", function () {
            ui.wallCalc[cfg[1]] = Math.max(0, num(this.value, 0) * cfg[2]);
            ui.wallCalc.tplId = "";
            updateWallCalcPreview();
          });
        }
      });
      var bWcFill = $("yp-wc-fill");
      if (bWcFill) {
        bWcFill.addEventListener("click", function () {
          var q = parseFloat(this.getAttribute("data-q"));
          if (!isFinite(q)) { return; }
          if ($("yp-bml-qd")) { $("yp-bml-qd").value = q.toFixed(2); }
          var appB = $("yp-apply-bm-load");
          if (appB) { appB.click(); }
        });
      }
      var bLcExit = $("yjk-lc-exit");
      if (bLcExit) { bLcExit.addEventListener("click", function () { setTool("select"); }); }
      var bLcRepick = $("yjk-lc-repick");
      if (bLcRepick) {
        bLcRepick.addEventListener("click", function () {
          ui.loadCopySample = null;
          ui._keepLoadCopySampleOnSetTool = true;
          setTool("loadCopy");
        });
      }
      var bCopySl = $("yp-copy-sl-load");
      if (bCopySl && sfCur && selSlabIdsL.length) {
        bCopySl.addEventListener("click", function () {
          var slSrc = sfCur.slabs.filter(function (s) { return s.id === selSlabIdsL[0]; })[0];
          if (!slSrc) { return; }
          ui.loadCopySample = makeLoadCopySampleFromSlab(slSrc, autoSw);
          ui._keepLoadCopySampleOnSetTool = true;
          setTool("loadCopy");
        });
      }
      var bCopyBm = $("yp-copy-bm-load");
      if (bCopyBm && sfCur && selBeamIdsL.length) {
        bCopyBm.addEventListener("click", function () {
          var bmSrc = sfCur.beams.filter(function (b) { return b.id === selBeamIdsL[0]; })[0];
          if (!bmSrc) { return; }
          ui.loadCopySample = makeLoadCopySampleFromBeam(bmSrc);
          ui._keepLoadCopySampleOnSetTool = true;
          setTool("loadCopy");
        });
      }
      if (sfCur && sfCur.slabs && sfCur.slabs.length) {
        var grpNow = buildSlabLoadGroups(sfCur);
        box.querySelectorAll(".yjk-lg-sel").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var gi = parseInt(this.getAttribute("data-lgi"), 10);
            var g = grpNow.list[gi];
            if (!g || !g.slabIds.length) { return; }
            clearSelSet();
            ui.selSet.slabs = g.slabIds.slice();
            ui.sel = { kind: "slab", id: g.slabIds[0] };
            syncSelBar();
            renderManagerPanel();
            if (host) { host.draw(); }
          });
        });
        box.querySelectorAll(".yjk-lg-copy").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var qD = num(this.getAttribute("data-d"), autoSw ? -2 : -5);
            var qL = num(this.getAttribute("data-l"), -2);
            ui.loadCopySample = makeLoadCopySampleFromSlab({ id: "", loads: { D: qD, L: qL } }, autoSw);
            ui._keepLoadCopySampleOnSetTool = true;
            setTool("loadCopy");
          });
        });
      }
      if (sfCur && sfCur.beams && sfCur.beams.length) {
        var bmGrpNow = buildBeamLoadGroups(sfCur);
        box.querySelectorAll(".yjk-bg-sel").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var gi = parseInt(this.getAttribute("data-bgi"), 10);
            var g = bmGrpNow.list[gi];
            if (!g || !g.beamIds.length) { return; }
            clearSelSet();
            ui.selSet.beams = g.beamIds.slice();
            ui.sel = { kind: "beam", id: g.beamIds[0] };
            syncSelBar();
            renderManagerPanel();
            if (host) { host.draw(); }
          });
        });
        box.querySelectorAll(".yjk-bg-copy").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var bid = this.getAttribute("data-bid");
            var bmSrc = sfCur.beams.filter(function (b) { return b.id === bid; })[0];
            if (!bmSrc) { return; }
            ui.loadCopySample = makeLoadCopySampleFromBeam(bmSrc);
            ui._keepLoadCopySampleOnSetTool = true;
            setTool("loadCopy");
          });
        });
      }
      bindManagerEvents();
      return;
    }

    var cStats = (host && host.getCompileStats && host.getCompileStats()) || null;
    syncSelBar();
    syncUndoButtons();

    var h = [];
    if (ui.panelTab === "define") {
      h.push('<div id="yjkDefineHost"></div>');
      box.innerHTML = h.join("");
      if (global.FrameModelUI && typeof global.FrameModelUI.renderDefineInto === "function") {
        global.FrameModelUI.renderDefineInto($("yjkDefineHost"));
      }
      return;
    } else if (ui.panelTab === "prop" || ui.panelTab === "layout") {
      h.push(renderPropTabHTML(proj, tgt));
    } else if (ui.panelTab === "edit") {
      h.push(renderEditTabHTML(proj, tgt));
    } else {
      h.push(renderFloorsTabHTML(proj, tgt, cStats));
    }
    box.innerHTML = h.join("");
    bindManagerEvents();
  }

  function renderFloorsTabHTML(proj, tgt, cStats) {
    var sfUsage = {};
    (proj.storyAssembly || []).forEach(function (st) {
      if (!sfUsage[st.stdFloorId]) { sfUsage[st.stdFloorId] = []; }
      sfUsage[st.stdFloorId].push(st.name);
    });
    function fmtUsage(arr) {
      if (!arr || !arr.length) { return "未组装"; }
      if (arr.length <= 3) { return arr.join(","); }
      return arr[0] + "~" + arr[arr.length - 1] + "(" + arr.length + "层)";
    }

    var h = [];
    h.push('<div class="sec-head"><span class="sec-ttl">标准层管理</span>');
    h.push('<span class="sec-acts" style="display:inline-flex;gap:4px">' +
      '<button type="button" class="ibtn" id="yjk-sort-sf-elev" title="按组装表中的楼层标高从低到高自动排列标准层顺序">⇅ 按标高</button>' +
      '<button type="button" class="ibtn pri" id="yjk-btn-assembly" title="编辑自然层组装表与层高">⚙ 组装表</button></span></div>');
    h.push('<div class="sec-body">');

    var sfList = proj.stdFloors || [];
    var canDelSf = sfList.length > 1;
    var supInfoList = getSupportLayerInfo();
    var supElevTxt = supInfoList.isStepped
      ? (supInfoList.minZ.toFixed(2) + "~" + supInfoList.maxZ.toFixed(2) + "m")
      : ("Z=" + supInfoList.minZ.toFixed(2) + "m");
    h.push('<div class="yjk-floor-list">');
    h.push('<div class="yjk-floor-item yjk-support-item' + (tgt.kind === "support" ? ' active' : '') + '" data-ysupport="1" title="点击切换到支座层（基础平面），可点选支座并与独基设计列表双向联动">');
    h.push('<span class="yjk-dot" style="background:#f59e0b"></span>');
    h.push('<div class="yjk-fi-main"><div class="yjk-fi-name">支座层 (基础) <span class="yjk-fi-badge" title="支座标高">' + esc(supElevTxt) + '</span></div>');
    h.push('<div class="yjk-fi-sub">' + supInfoList.count + ' 个支座' + (supInfoList.isStepped ? '（含分台阶）' : '') + ' · 只读基础平面</div></div>');
    h.push('</div>');
    sfList.forEach(function (sf, sIdx) {
      var active = tgt.kind === "std" && tgt.id === sf.id;
      var used = fmtUsage(sfUsage[sf.id]);
      h.push('<div class="yjk-floor-item' + (active ? ' active' : '') + '" data-ysf="' + esc(sf.id) + '" draggable="true" title="点击切换到此标准层，可拖拽或点击 ↑/↓ 调整顺序">');
      h.push('<span class="yjk-dot" style="background:' + esc(sf.color || "#60a5fa") + '"></span>');
      h.push('<div class="yjk-fi-main"><div class="yjk-fi-name">' + esc(sf.name) + ' <span class="yjk-fi-badge" title="关联自然层">' + esc(used) + '</span></div>');
      h.push('<div class="yjk-fi-sub">' + sf.nodes.length + '点 · ' + sf.columns.length + '柱 · ' + sf.beams.length + '梁 · ' + sf.walls.length + '墙 · ' + sf.slabs.length + '板</div></div>');
      h.push('<span class="yjk-fi-acts">');
      if (sfList.length > 1) {
        h.push('<button type="button" class="yjk-icbtn yjk-sf-up" data-sfid="' + esc(sf.id) + '"' + (sIdx === 0 ? ' disabled' : '') + ' title="上移（靠低楼层方向）">↑</button>');
        h.push('<button type="button" class="yjk-icbtn yjk-sf-dn" data-sfid="' + esc(sf.id) + '"' + (sIdx === sfList.length - 1 ? ' disabled' : '') + ' title="下移（靠高楼层方向）">↓</button>');
      }
      h.push('<button type="button" class="yjk-icbtn yjk-sf-ren" data-sfid="' + esc(sf.id) + '" title="重命名/修改默认层高">✎</button>');
      h.push('<button type="button" class="yjk-icbtn yjk-sf-dup" data-sfid="' + esc(sf.id) + '" title="复制此标准层">❐</button>');
      h.push('<button type="button" class="yjk-icbtn yjk-sf-clr" data-sfid="' + esc(sf.id) + '" title="清空此标准层构件（保留节点）">清</button>');
      h.push('<button type="button" class="yjk-icbtn del yjk-sf-del" data-sfid="' + esc(sf.id) + '"' + (canDelSf ? '' : ' disabled') + ' title="' + (canDelSf ? '删除此标准层' : '至少需保留 1 个标准层') + '">✕</button>');
      h.push('</span></div>');
    });
    h.push('</div>');

    h.push('<div class="inline-row" style="margin-top:6px;gap:4px">');
    h.push('<button type="button" class="ibtn" id="yjk-add-sf" style="flex:1">+ 新标准层</button>');
    h.push('<button type="button" class="ibtn" id="yjk-grid-wiz" style="flex:1">⊞ 轴网向导</button>');
    h.push('</div>');
    h.push('<div class="inline-row" style="margin-top:4px;gap:4px">');
    h.push('<button type="button" class="ibtn" id="yjk-fill-grid" style="flex:1" title="在当前标准层按主轴网一键生成柱、主梁与楼板">⚡ 轴网一键布图</button>');
    h.push('<button type="button" class="ibtn pri" id="yjk-to-free" style="flex:1" title="将当前工程烘焙为自由三维模型以做细致微调">⇄ 转模型模式</button>');
    h.push('</div>');

    if (cStats) {
      h.push('<div class="yjk-stats-row">自然层 <b>' + cStats.nStories + '</b> · 总节点 <b>' + cStats.nNodes +
        '</b> · 杆 <b>' + cStats.nMembers + '</b> · 面 <b>' + cStats.nAreas + '</b>' +
        (cStats.slabLoadTotalD > 0 ? (' · 板恒载 <b>' + cStats.slabLoadTotalD.toFixed(0) + 'kN</b>') : '') + '</div>');
    }

    // 空间层管理卡片（显隐、清空、实体列表增删改）
    var sp = proj.spaceLayer || { visible: true, nodes: [], members: [], areas: [] };
    var spNodes = sp.nodes || [], spMems = sp.members || [], spAreas = sp.areas || [];
    var spActive = tgt.kind === "space";
    h.push('<div class="yjk-ctx-box" style="margin-top:8px">');
    h.push('<div class="yjk-floor-item yjk-space-item' + (spActive ? ' active' : '') + '" data-yspace="1" style="margin:0 0 6px;padding:4px 6px">');
    h.push('<span class="yjk-dot" style="background:#f59e0b"></span>');
    h.push('<div class="yjk-fi-main"><div class="yjk-fi-name">🌐 空间层 (自由3D/锚定)</div>');
    h.push('<div class="yjk-fi-sub">' + spNodes.length + '点 · ' + spMems.length + '杆 · ' + spAreas.length + '面</div></div>');
    h.push('<span class="yjk-fi-acts">');
    h.push('<button type="button" class="yjk-icbtn" id="yjk-toggle-space" title="显示/隐藏空间层">' + (sp.visible !== false ? "显" : "隐") + '</button>');
    h.push('<button type="button" class="yjk-icbtn del" id="yjk-clear-space" title="清空空间层全部节点、杆件与面"' + ((spNodes.length + spMems.length + spAreas.length) ? '' : ' disabled') + '>清空</button>');
    h.push('</span></div>');

    h.push('<div class="yjk-sub-seg">');
    h.push('<button type="button" class="ysp-tab' + (ui.spaceSubTab === "nodes" ? " active" : "") + '" data-sptab="nodes">节点(' + spNodes.length + ')</button>');
    h.push('<button type="button" class="ysp-tab' + (ui.spaceSubTab === "members" ? " active" : "") + '" data-sptab="members">杆件(' + spMems.length + ')</button>');
    h.push('<button type="button" class="ysp-tab' + (ui.spaceSubTab === "areas" ? " active" : "") + '" data-sptab="areas">面(' + spAreas.length + ')</button>');
    h.push('</div>');

    h.push('<div class="yjk-ent-list">');
    if (ui.spaceSubTab === "nodes") {
      if (!spNodes.length) {
        h.push('<div style="padding:8px;font-size:11px;color:var(--tx-3);text-align:center">暂无空间节点</div>');
      } else {
        spNodes.forEach(function (n) {
          var sel = ui.selSpace && ui.selSpace.kind === "node" && ui.selSpace.id === n.id;
          h.push('<div class="yjk-ent-row' + (sel ? ' active' : '') + '" data-spkind="node" data-spid="' + esc(n.id) + '">' +
            '<span><b>' + esc(n.id) + '</b> (' + n.x.toFixed(2) + ', ' + n.y.toFixed(2) + ', ' + n.z.toFixed(2) + ')</span>' +
            '<button type="button" class="yjk-icbtn del ysp-del-ent" data-spkind="node" data-spid="' + esc(n.id) + '" title="删除此空间节点及相连杆件">×</button></div>');
        });
      }
    } else if (ui.spaceSubTab === "members") {
      if (!spMems.length) {
        h.push('<div style="padding:8px;font-size:11px;color:var(--tx-3);text-align:center">暂无空间杆件</div>');
      } else {
        spMems.forEach(function (m) {
          var sel = ui.selSpace && ui.selSpace.kind === "member" && ui.selSpace.id === m.id;
          var aLbl = m.aRef && m.aRef.kind === "story" ? (m.aRef.storyId + "." + m.aRef.stdNodeId) : (m.aRef && m.aRef.nodeId || "?");
          var bLbl = m.bRef && m.bRef.kind === "story" ? (m.bRef.storyId + "." + m.bRef.stdNodeId) : (m.bRef && m.bRef.nodeId || "?");
          h.push('<div class="yjk-ent-row' + (sel ? ' active' : '') + '" data-spkind="member" data-spid="' + esc(m.id) + '">' +
            '<span><b>' + esc(m.id) + '</b> ' + esc(aLbl) + '→' + esc(bLbl) + '</span>' +
            '<button type="button" class="yjk-icbtn del ysp-del-ent" data-spkind="member" data-spid="' + esc(m.id) + '" title="删除此空间杆件">×</button></div>');
        });
      }
    } else {
      if (!spAreas.length) {
        h.push('<div style="padding:8px;font-size:11px;color:var(--tx-3);text-align:center">暂无空间面单元</div>');
      } else {
        spAreas.forEach(function (a) {
          var sel = ui.selSpace && ui.selSpace.kind === "area" && ui.selSpace.id === a.id;
          h.push('<div class="yjk-ent-row' + (sel ? ' active' : '') + '" data-spkind="area" data-spid="' + esc(a.id) + '">' +
            '<span><b>' + esc(a.id) + '</b> (' + (a.nodeRefs || []).length + '角 · t=' + Math.round(num(a.sec && a.sec.t, 0.15) * 1000) + ')</span>' +
            '<button type="button" class="yjk-icbtn del ysp-del-ent" data-spkind="area" data-spid="' + esc(a.id) + '" title="删除此空间面">×</button></div>');
        });
      }
    }
    h.push('</div>');

    // 选中的空间节点/杆件就地编辑
    var spSelNIds = spaceSelIds("node");
    var spSelMIds = spaceSelIds("member");
    var spSelAIds = spaceSelIds("area");
    if (spSelNIds.length > 0 && spSelMIds.length === 0) {
      var snList = spNodes.filter(function (n) { return spSelNIds.indexOf(n.id) >= 0; });
      var sn = snList[0];
      if (sn) {
        var sxSame = allNumSame(snList, function (n) { return n.x; });
        var sySame = allNumSame(snList, function (n) { return n.y; });
        var szSame = allNumSame(snList, function (n) { return n.z; });
        h.push('<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--bd)">');
        h.push('<div class="yjk-ctx-ttl">' + (snList.length > 1 ? ('批量空间节点 (' + snList.length + ' 个)') : ('编辑空间节点 · ' + esc(sn.id))) + '</div>');
        h.push('<div class="grid3" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px">');
        h.push('<label>X<input type="number" step="0.2" id="ysp-ed-x" value="' + (sxSame ? sn.x : '') + '"' + (sxSame ? '' : ' placeholder="混合"') + '></label>');
        h.push('<label>Y<input type="number" step="0.2" id="ysp-ed-y" value="' + (sySame ? sn.y : '') + '"' + (sySame ? '' : ' placeholder="混合"') + '></label>');
        h.push('<label>Z<input type="number" step="0.2" id="ysp-ed-z" value="' + (szSame ? sn.z : '') + '"' + (szSame ? '' : ' placeholder="混合"') + '></label>');
        h.push('</div>');
        h.push('<div class="inline-row" style="margin-top:4px;gap:4px">');
        h.push('<button type="button" class="ibtn pri" id="ysp-save-nd" style="flex:1">' + (snList.length > 1 ? '批量应用坐标' : '保存坐标') + '</button>');
        h.push('<button type="button" class="ibtn del" id="ysp-del-sel">删除</button>');
        h.push('</div>');
        h.push('<div class="grid2" style="margin-top:5px">');
        h.push('<label>Δx(m)<input type="number" step="0.5" id="ysp-dx" value="' + ui.xform.dx + '"></label>');
        h.push('<label>Δy(m)<input type="number" step="0.5" id="ysp-dy" value="' + ui.xform.dy + '"></label>');
        h.push('<label>Δz(m)<input type="number" step="0.5" id="ysp-dz" value="' + ui.xform.dz + '"></label>');
        h.push('<label>份数 N<input type="number" min="1" max="20" id="ysp-cnt" value="' + ui.xform.count + '"></label>');
        h.push('</div><div class="inline-row" style="margin-top:4px;gap:4px">');
        h.push('<button type="button" class="ibtn" id="ysp-mv-nd" style="flex:1">✥ 移动</button>');
        h.push('<button type="button" class="ibtn" id="ysp-cp-nd" style="flex:1">❐ 3D拷贝</button>');
        h.push('</div></div>');
      }
    } else if (spSelMIds.length > 0) {
      var smList = spMems.filter(function (m) { return spSelMIds.indexOf(m.id) >= 0; });
      var sm = smList[0];
      if (sm) {
        var normKind = function (k) { return k === "col" ? "column" : (k || "brace"); };
        var smMatSame = allStrSame(smList, function (m) { return (m.mat && m.mat.label) || ""; });
        var smKindSame = allStrSame(smList, function (m) { return normKind(m.kind); });
        var smK0 = normKind(sm.kind);
        h.push('<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--bd)">');
        h.push('<div class="yjk-ctx-ttl">' + (smList.length > 1 ? ('批量空间杆件 (' + smList.length + ' 根)') : ('编辑空间杆件 · ' + esc(sm.id))) + '</div>');
        h.push('<div class="grid2">');
        h.push('<label>材料<select id="ysp-ed-mat">' + matOptionsHTML(smMatSame ? (sm.mat && sm.mat.label) : "__mixed__", !smMatSame) + '</select></label>');
        h.push('<label>类型<select id="ysp-ed-kind">' +
          (smKindSame ? '' : '<option value="__mixed__" selected>（混合·不变）</option>') +
          '<option value="brace"' + (smKindSame && smK0 === "brace" ? " selected" : "") + '>斜撑/网架</option>' +
          '<option value="beam"' + (smKindSame && smK0 === "beam" ? " selected" : "") + '>空间梁</option>' +
          '<option value="column"' + (smKindSame && smK0 === "column" ? " selected" : "") + '>斜柱</option>' +
          '</select></label>');
        h.push('</div><div class="inline-row" style="margin-top:4px;gap:4px">');
        h.push('<button type="button" class="ibtn pri" id="ysp-save-mem" style="flex:1">' + (smList.length > 1 ? ('批量应用(' + smList.length + ')') : '应用修改') + '</button>');
        h.push('<button type="button" class="ibtn del" id="ysp-del-sel">删除</button>');
        h.push('</div></div>');
      }
    } else if (spSelAIds.length > 0) {
      h.push('<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--bd)">');
      h.push('<div class="yjk-ctx-ttl">已选空间面 (' + spSelAIds.length + ' 块)</div>');
      h.push('<button type="button" class="ibtn del" id="ysp-del-sel" style="width:100%;margin-top:4px">删除所选空间面</button></div>');
    }

    h.push('<div class="inline-row" style="margin-top:6px;gap:4px">');
    h.push('<button type="button" class="ibtn" id="ysp-quick-add" style="flex:1">+ 添加空间点</button>');
    h.push('<button type="button" class="ibtn" id="ysp-roof-demo" style="flex:1" title="在顶层柱顶上方生成示例空间屋盖网架">▲ 顶层屋盖</button>');
    h.push('</div></div>');

    h.push('</div>');
    return h.join("");
  }

  function yjkCompactSecHTML(prefix, secObj, opts) {
    if (global.FrameModelUI && typeof global.FrameModelUI.renderCompactSecHTML === "function") {
      return global.FrameModelUI.renderCompactSecHTML(prefix, secObj, opts);
    }
    var s = secObj || { type: "rect", b: 0.4, h: 0.5 };
    return '<div class="grid2"><label>b(m)<input type="number" step="0.05" id="' + prefix + '-sb" value="' + num(s.b, 0.4) + '"></label>' +
      '<label>h(m)<input type="number" step="0.05" id="' + prefix + '-sh" value="' + num(s.h, 0.5) + '"></label></div>';
  }

  function renderPropTabHTML(proj, tgt) {
    var sf = getActiveStdFloor();
    var h = [];

    // ===== 分支 A：新建 / 布置工具激活 -> 直接显示当前工具参数面板 =====
    var createTools = ["axis", "node", "col", "beam", "wall", "brace", "slab", "spaceNode", "spaceMember"];
    if (createTools.indexOf(ui.tool) >= 0) {
      if (ui.tool === "axis") {
        h.push('<div class="sec-body"><div class="yjk-ctx-box">');
        h.push('<div class="yjk-sub-seg" style="display:grid;grid-template-columns:1fr 1fr;gap:4px">');
        h.push('<button type="button" class="yax-mode' + (ui.axisMode === "grid" ? " active" : "") + '" data-axm="grid">基本轴网</button>');
        h.push('<button type="button" class="yax-mode' + (ui.axisMode === "subgrid" ? " active" : "") + '" data-axm="subgrid">附加轴网</button>');
        h.push('<button type="button" class="yax-mode' + (ui.axisMode === "twoPt" ? " active" : "") + '" data-axm="twoPt">两点绘轴</button>');
        h.push('<button type="button" class="yax-mode' + (ui.axisMode === "offset" ? " active" : "") + '" data-axm="offset">平行偏移</button>');
        h.push('</div>');
        var g0P = (proj.grids && proj.grids[0]) || { xSpacings: [6, 6], ySpacings: [6, 6] };
        if (ui.axisMode === "grid") {
          var curXsStr = (g0P.xSpacings || []).map(function (v) { return round3(v); }).join(", ");
          var curYsStr = (g0P.ySpacings || []).map(function (v) { return round3(v); }).join(", ");
          h.push('<div class="grid2" style="margin-top:4px">');
          h.push('<label style="grid-column:1 / -1">开间 X (m，逗号分隔)<input type="text" id="yax-grid-xs" value="' + esc(curXsStr) + '"></label>');
          h.push('<label style="grid-column:1 / -1">进深 Y (m，逗号分隔)<input type="text" id="yax-grid-ys" value="' + esc(curYsStr) + '"></label>');
          h.push('</div>');
          h.push('<label class="chk" style="margin-top:5px"><input type="checkbox" id="yax-grid-move"' + (ui.axisMoveMembers ? " checked" : "") + '> 轴网上构件随轴网改动而改动</label>');
          h.push('<button type="button" class="ibtn pri" id="yax-grid-apply" style="width:100%;margin-top:5px">✓ 修改基本轴网</button>');
          h.push('<div class="yjk-ctx-sub" style="margin-top:4px">修改后更新当前工程基本轴网；默认仅改轴线，勾选上方选项则同步带动轴网上节点与构件。</div>');
        } else if (ui.axisMode === "subgrid") {
          var sgSt = ui.axisSubGrid || (ui.axisSubGrid = { xs: "6, 6", ys: "6", ox: 0, oy: 0, angleDeg: 0, pickingOrigin: false });
          h.push('<div class="grid2" style="margin-top:4px">');
          h.push('<label style="grid-column:1 / -1">开间 X (m，逗号分隔)<input type="text" id="yax-sg-xs" value="' + esc(sgSt.xs) + '"></label>');
          h.push('<label style="grid-column:1 / -1">进深 Y (m，逗号分隔)<input type="text" id="yax-sg-ys" value="' + esc(sgSt.ys) + '"></label>');
          h.push('<label>插入点 X (m)<input type="number" step="0.5" id="yax-sg-ox" value="' + round3(num(sgSt.ox, 0)) + '"></label>');
          h.push('<label>插入点 Y (m)<input type="number" step="0.5" id="yax-sg-oy" value="' + round3(num(sgSt.oy, 0)) + '"></label>');
          h.push('<label style="grid-column:1 / -1">旋转角 (°)<input type="number" step="5" id="yax-sg-ang" value="' + round3(num(sgSt.angleDeg, 0)) + '"></label>');
          h.push('</div>');
          h.push('<div style="display:flex;gap:5px;margin-top:5px">');
          h.push('<button type="button" class="ibtn' + (sgSt.pickingOrigin ? " solid" : "") + '" id="yax-sg-pick" style="flex:1;min-width:0;white-space:nowrap">' + (sgSt.pickingOrigin ? "点选画布…" : "插入点") + '</button>');
          h.push('<button type="button" class="ibtn pri" id="yax-sg-add" style="flex:1;min-width:0;white-space:nowrap">插入</button>');
          h.push('</div>');
          var subGrids = (proj.grids || []).slice(1);
          h.push('<div style="margin-top:7px;font-size:10.5px;color:var(--tx-2)">已建附加轴网 (' + subGrids.length + ')</div>');
          h.push('<div class="yjk-ent-list" style="margin-top:3px">');
          if (!subGrids.length) {
            h.push('<div style="padding:6px;font-size:11px;color:var(--tx-3);text-align:center">暂无附加轴网</div>');
          } else {
            subGrids.forEach(function (sg) {
              h.push('<div class="yjk-ent-row"><span><b>' + esc(sg.name || sg.id) + '</b> @(' + num(sg.origin && sg.origin.x, 0).toFixed(1) + ',' + num(sg.origin && sg.origin.y, 0).toFixed(1) + ')' +
                (Math.abs(num(sg.angleDeg, 0)) > 0.1 ? (' ' + num(sg.angleDeg, 0).toFixed(0) + '°') : '') + '</span>' +
                '<button type="button" class="yjk-icbtn del yax-sg-del" data-gid="' + esc(sg.id) + '" title="删除此附加轴网">×</button></div>');
            });
          }
          h.push('</div>');
        } else if (ui.axisMode === "offset") {
          h.push('<div class="grid2">');
          h.push('<label>偏移距 d(m,逗号分隔)<input type="text" id="yax-dists" value="' + esc(ui.axisOffsetDists) + '"></label>');
          h.push('<label>重复份数 N<input type="number" min="1" max="20" id="yax-cnt" value="' + ui.axisOffsetCount + '"></label>');
          h.push('</div>');
          h.push('<label class="chk" style="margin-top:4px"><input type="checkbox" id="yax-both"' + (ui.axisOffsetBoth ? " checked" : "") + '> 两侧同时偏移 (±d)</label>');
          h.push('<div class="yjk-ctx-sub" style="margin-top:4px">点击任意主轴线或辅助轴线：正值按点击侧偏移；负值（如 -3）固定向左(-X)/向下(-Y)偏移。</div>');
        } else {
          h.push('<div class="grid2">');
          h.push('<label>X1 (m)<input type="number" step="0.5" id="yax-x1" value="0"></label>');
          h.push('<label>Y1 (m)<input type="number" step="0.5" id="yax-y1" value="3"></label>');
          h.push('<label>X2 (m)<input type="number" step="0.5" id="yax-x2" value="12"></label>');
          h.push('<label>Y2 (m)<input type="number" step="0.5" id="yax-y2" value="3"></label>');
          h.push('</div>');
          h.push('<button type="button" class="ibtn pri" id="yax-add-num" style="width:100%;margin-top:5px">+ 按坐标添加辅助轴线</button>');
        }
        if (ui.axisMode === "twoPt" || ui.axisMode === "offset") {
          var auxList = proj.axisLines || [];
          h.push('<div style="margin-top:7px;font-size:10.5px;color:var(--tx-2);display:flex;justify-content:space-between"><span>已建辅助轴线 (' + auxList.length + ')</span>' +
            (auxList.length ? '<button type="button" class="yjk-icbtn del" id="yax-clr-all" title="清空全部辅助轴线">清空</button>' : '') + '</div>');
          h.push('<div class="yjk-ent-list" style="margin-top:3px">');
          if (!auxList.length) {
            h.push('<div style="padding:6px;font-size:11px;color:var(--tx-3);text-align:center">暂无辅助轴线</div>');
          } else {
            auxList.forEach(function (a) {
              var sel = isSelected("axes", a.id);
              h.push('<div class="yjk-ent-row' + (sel ? ' active' : '') + '" data-axid="' + esc(a.id) + '">' +
                '<span><b>' + esc(a.label || a.id) + '</b> (' + a.x1.toFixed(1) + ',' + a.y1.toFixed(1) + ')→(' + a.x2.toFixed(1) + ',' + a.y2.toFixed(1) + ')</span>' +
                '<button type="button" class="yjk-icbtn del yax-del-one" data-axid="' + esc(a.id) + '" title="删除此辅助轴线">×</button></div>');
            });
          }
          h.push('</div>');
        }
        h.push('</div></div>');
      } else if (ui.tool === "node") {
        h.push('<div class="sec-body"><div class="yjk-ctx-box"><div class="yjk-ctx-ttl">节点生成与清理</div>');
        h.push('<div class="grid2">');
        h.push('<label>X (m)<input type="number" step="0.5" id="ynd-x" value="3"></label>');
        h.push('<label>Y (m)<input type="number" step="0.5" id="ynd-y" value="3"></label>');
        h.push('</div>');
        h.push('<button type="button" class="ibtn pri" id="ynd-add-num" style="width:100%;margin-top:5px">+ 按坐标放置节点</button>');
        h.push('<div class="inline-row" style="margin-top:5px;gap:4px">');
        h.push('<button type="button" class="ibtn" id="ynd-gen-grid" style="flex:1">⚡ 轴交点生点</button>');
        h.push('<button type="button" class="ibtn" id="ynd-prune" style="flex:1">🧹 清理孤立点</button>');
        h.push('</div></div></div>');
      } else if (ui.tool === "col") {
        h.push('<div class="sec-body"><div class="yjk-ctx-box"><div class="yjk-ctx-ttl">布柱截面与材料</div>');
        h.push(yjkCompactSecHTML("yd-col", ui.defaults.colSec, { label: "柱截面" }));
        h.push('<label class="mui-row-lab" style="margin-top:4px">材料<select id="yd-mat">' + matOptionsHTML(ui.defaults.matKey) + '</select></label>');
        h.push('<div class="yjk-ctx-sub" style="margin-top:5px">左键单击布柱，拖拉框选可在框内所有节点/轴交点批量布柱。</div>');
        h.push('</div></div>');
      } else if (ui.tool === "beam") {
        h.push('<div class="sec-body"><div class="yjk-ctx-box"><div class="yjk-ctx-ttl">布梁截面与材料</div>');
        h.push(yjkCompactSecHTML("yd-beam", ui.defaults.beamSec, { label: "梁截面" }));
        h.push('<label class="mui-row-lab" style="margin-top:4px">材料<select id="yd-mat">' + matOptionsHTML(ui.defaults.matKey) + '</select></label>');
        h.push('<label class="chk" style="margin-top:5px"><input type="checkbox" id="yd-autosplit"' + (ui.autoSplit ? " checked" : "") + '> 遇中间节点自动打断</label>');
        h.push('</div></div>');
      } else if (ui.tool === "brace") {
        h.push('<div class="sec-body"><div class="yjk-ctx-box"><div class="yjk-ctx-ttl">层内斜撑截面与材料</div>');
        h.push(yjkCompactSecHTML("yd-brace", ui.defaults.braceSec, { label: "斜撑截面" }));
        h.push('<label class="mui-row-lab" style="margin-top:4px">材料<select id="yd-mat">' + matOptionsHTML(ui.defaults.matKey) + '</select></label>');
        h.push('</div></div>');
      } else if (ui.tool === "wall") {
        h.push('<div class="sec-body"><div class="yjk-ctx-box"><div class="yjk-ctx-ttl">剪力墙默认参数</div>');
        h.push('<div class="grid2">');
        h.push('<label>墙厚 t (m)<input type="number" step="0.05" id="yd-wallt" value="' + ui.defaults.wallT + '"></label>');
        h.push('<label>材料<select id="yd-mat">' + matOptionsHTML(ui.defaults.matKey) + '</select></label>');
        h.push('</div>');
        h.push('<label class="chk" style="margin-top:5px"><input type="checkbox" id="yd-autosplit"' + (ui.autoSplit ? " checked" : "") + '> 遇中间节点自动打断</label>');
        h.push('</div></div>');
      } else if (ui.tool === "slab" || ui.tool === "slabDraw") {
        h.push('<div class="sec-body"><div class="yjk-ctx-box"><div class="yjk-ctx-ttl">' + (ui.tool === "slabDraw" ? "⬠ 手动添板与导荷默认参数" : "▣ 选择生板与导荷默认参数") + '</div>');
        h.push('<div class="grid2">');
        h.push('<label>板厚 t (m)<input type="number" step="0.01" id="yd-slabt" value="' + ui.defaults.slabT + '"></label>');
        h.push('<label>导荷模式<select id="yd-slabm">' +
          '<option value="twoWay"' + (ui.defaults.slabMode === "twoWay" ? " selected" : "") + '>双向45°</option>' +
          '<option value="oneWayX"' + (ui.defaults.slabMode === "oneWayX" ? " selected" : "") + '>单向X</option>' +
          '<option value="oneWayY"' + (ui.defaults.slabMode === "oneWayY" ? " selected" : "") + '>单向Y</option>' +
          '<option value="femShell"' + (ui.defaults.slabMode === "femShell" ? " selected" : "") + '>壳板</option>' +
          '</select></label>');
        h.push('<label>板恒 D(kN/m²)<input type="number" step="0.5" id="yd-slabd" value="' + ui.defaults.slabD + '"></label>');
        h.push('<label>板活 L(kN/m²)<input type="number" step="0.5" id="yd-slabl" value="' + ui.defaults.slabL + '"></label>');
        h.push('</div>');
        if (ui.tool === "slab") {
          h.push('<div class="yjk-ctx-sub" style="margin-top:5px">在平面<b>点击</b>封闭区域单块生板，或按住左键<b>拉框</b>（右拉全包 / 左拉碰触）自动查找封闭范围批量生板（既有楼板与板洞自动保留，不覆盖原板厚）。</div>');
        } else if (ui.tool === "slabDraw") {
          var nPtsS = (ui.pendingSlabPts || []).length;
          h.push('<div class="yjk-ctx-sub" style="margin-top:5px">在平面依次点击 3 个以上角点（已点 <b>' + nPtsS + '</b> 点），点击起点 / 双击 / 右键 / Enter 闭合生成楼板；Backspace 撤回一点，Esc 取消。</div>');
          h.push('<div class="inline-row" style="margin-top:5px;gap:4px">');
          h.push('<button type="button" class="ibtn pri" id="yl-commit-slab" style="flex:1"' + (nPtsS < 3 ? ' disabled' : '') + '>✓ 闭合生成楼板 (' + nPtsS + '点)</button>');
          h.push('<button type="button" class="ibtn" id="yl-clear-slab-pts"' + (nPtsS === 0 ? ' disabled' : '') + '>清空</button>');
          h.push('</div>');
        }
        h.push('<div class="inline-row" style="margin-top:6px;gap:4px">');
        h.push('<button type="button" class="ibtn' + (ui.tool === "slab" ? ' pri' : '') + '" id="yl-selectslab" style="flex:1">▣ 选择生板</button>');
        h.push('<button type="button" class="ibtn' + (ui.tool === "slabDraw" ? ' pri' : '') + '" id="yl-manualslab" style="flex:1">⬠ 手动添板</button>');
        h.push('</div>');
        h.push('<div class="inline-row" style="margin-top:4px;gap:4px">');
        h.push('<button type="button" class="ibtn" id="yl-autoslab" style="flex:1" title="清空全楼各标准层旧板并按上方默认参数重新识别全部闭合区域生板（Ctrl+Z 可撤销）">🔄 全楼重新生板</button>');
        h.push('</div>');
        h.push('</div></div>');
      } else if (ui.tool === "spaceNode" || ui.tool === "spaceMember") {
        h.push('<div class="sec-body"><div class="yjk-ctx-box"><div class="yjk-ctx-ttl">🌐 空间层' + (ui.tool === "spaceNode" ? "节点" : "梁 / 斜撑") + '参数</div>');
        if (ui.tool === "spaceNode") {
          var isRel = (ui.spaceNodeMode === "rel");
          h.push('<div class="inline-row" style="gap:4px;margin-bottom:6px">');
          h.push('<button type="button" class="ibtn' + (!isRel ? ' pri' : '') + '" data-yspmode="abs" style="flex:1">绝对 (X,Y,Z)</button>');
          h.push('<button type="button" class="ibtn' + (isRel ? ' pri' : '') + '" data-yspmode="rel" style="flex:1">相对 (ΔX,ΔY,ΔZ)</button>');
          h.push('</div>');
          if (!isRel) {
            h.push('<div class="grid3" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px">');
            h.push('<label>X(m)<input type="number" step="0.5" id="ysp-x" value="6"></label>');
            h.push('<label>Y(m)<input type="number" step="0.5" id="ysp-y" value="6"></label>');
            h.push('<label>Z(m)<input type="number" step="0.5" id="ysp-z" value="' + ui.defaults.spaceZ + '"></label>');
            h.push('</div>');
          } else {
            var rf = ui.spaceNodeRef;
            h.push('<div class="yjk-ctx-sub" style="margin-bottom:5px">' +
              (rf ? ('参考基点：<b>' + esc(rf.label) + '</b> (' + rf.x.toFixed(2) + ', ' + rf.y.toFixed(2) + ', ' + rf.z.toFixed(2) + ')')
                  : '请在全楼 3D 中点击任意节点设为参考基点') + '</div>');
            h.push('<div class="grid3" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px">');
            h.push('<label>ΔX(m)<input type="text" inputmode="decimal" id="ysp-rel-dx" value="' + esc(String(ui.spaceNodeRel.dx != null ? ui.spaceNodeRel.dx : 0)) + '" placeholder="可填负值"></label>');
            h.push('<label>ΔY(m)<input type="text" inputmode="decimal" id="ysp-rel-dy" value="' + esc(String(ui.spaceNodeRel.dy != null ? ui.spaceNodeRel.dy : 0)) + '" placeholder="可填负值"></label>');
            h.push('<label>ΔZ(m)<input type="text" inputmode="decimal" id="ysp-rel-dz" value="' + esc(String(ui.spaceNodeRel.dz != null ? ui.spaceNodeRel.dz : 1.8)) + '" placeholder="可填负值"></label>');
            h.push('</div>');
            h.push('<label class="chk" style="margin-top:5px;display:flex;align-items:center;gap:4px"><input type="checkbox" id="ysp-anchor"' + (ui.spaceNodeAnchor ? ' checked' : '') + '> 绑定参考楼层标高 (AnchorRef，层高变化时自动联动)</label>');
          }
          h.push('<button type="button" class="ibtn pri" id="ysp-add-node" style="width:100%;margin-top:6px">+ 添加空间节点</button>');
        } else {
          var spKind = ui.defaults.spaceKind || "beam";
          var spSnap = ui.defaults.spaceSnapMode || "node";
          h.push('<label class="mui-row-lab" style="margin-bottom:4px">构件类型<select id="ysp-kind">' +
            '<option value="beam"' + (spKind === "beam" ? " selected" : "") + '>空间梁 / 半层连梁</option>' +
            '<option value="brace"' + (spKind === "brace" ? " selected" : "") + '>空间斜撑 / 空间杆</option>' +
            '</select></label>');
          h.push(yjkCompactSecHTML("yd-spmem", ui.defaults.spaceSec, { label: "截面" }));
          h.push('<label class="mui-row-lab" style="margin-top:4px">材料<select id="ysp-mat">' + matOptionsHTML(ui.defaults.spaceMatKey || "C30") + '</select></label>');
          h.push('<label class="mui-row-lab" style="margin-top:4px">3D 点选定位<select id="ysp-snap-mode">' +
            '<option value="node"' + (spSnap === "node" ? " selected" : "") + '>直连已捕捉节点</option>' +
            '<option value="mid"' + (spSnap === "mid" ? " selected" : "") + '>柱/梁中点 (0.5H 半层高)</option>' +
            '<option value="dz"' + (spSnap === "dz" ? " selected" : "") + '>距柱底高差 Δz (m)</option>' +
            '<option value="ratio"' + (spSnap === "ratio" ? " selected" : "") + '>按柱/梁比例 t (0~1)</option>' +
            '</select></label>');
          if (spSnap === "dz") {
            h.push('<label class="mui-row-lab" style="margin-top:4px">高差 Δz(m)<input type="number" step="0.1" id="ysp-snap-val" value="' + num(ui.defaults.spaceSnapDz, 1.8) + '"></label>');
          } else if (spSnap === "ratio") {
            h.push('<label class="mui-row-lab" style="margin-top:4px">比例 t<input type="number" step="0.05" min="0.05" max="0.95" id="ysp-snap-val" value="' + num(ui.defaults.spaceSnapRatio, 0.5) + '"></label>');
          }
          h.push('<div class="yjk-ctx-sub" style="margin-top:4px">在全楼 3D 依次点击节点或柱/梁端点；接触已有柱/梁时自动打断并保持原有荷载等效。</div>');
        }
        h.push('<button type="button" class="ibtn" id="ysp-roof-demo" style="width:100%;margin-top:5px">▲ 生成顶层示例空间屋盖</button>');
        h.push('</div></div>');
      }
      return h.join("");
    }

    // ===== 分支 B：选择模式 -> 随选中对象动态呈现对应属性 =====
    h.push('<div class="sec-head"><span class="sec-ttl">属性检查器</span>');
    h.push('<span class="sec-acts" style="display:inline-flex;align-items:center;gap:4px">');
    var nSel = totalSelCount();
    if (tgt.kind === "std" && nSel > 0) {
      h.push('<span class="yjk-fi-badge">已选 ' + nSel + ' 项</span>');
    } else if (sf && tgt.kind === "std") {
      h.push('<span class="yjk-fi-badge">' + esc(sf.name) + '</span>');
    }
    h.push('<button type="button" class="ibtn" id="yp-btn-secreplace" title="全楼/当前标准层截面查找与批量替换" style="padding:1px 6px;font-size:10.5px">⇄ 换截面</button>');
    h.push('</span></div><div class="sec-body">');

    // 1) 3D 视图或支座层平面中选中已编译节点 -> 复用自由模式边界条件卡片 + 删除空间节点 / 跳转标准层
    var allowCompiledNodeCard = (!isPlan2DActive() || isSupportPlanActive());
    var sel3Ns = (allowCompiledNodeCard && host && host.getSelectedCompiledNodes) ? host.getSelectedCompiledNodes() : [];
    if (allowCompiledNodeCard && sel3Ns.length > 0) {
      var sn0 = sel3Ns[0];
      var nd0 = sn0.node;
      var ciN0 = sn0.compileInfo;
      var allSpN = sel3Ns.every(function (x) { return x.compileInfo && x.compileInfo.source === "space"; });
      var bcOvKey0 = (ciN0 && ciN0.source !== "space" && ciN0.storyId && ciN0.stdNodeId)
        ? ("story:" + ciN0.storyId + ":" + ciN0.stdNodeId + ":" + (ciN0.zEnd || "top")) : null;
      var hasBcOv = !!(bcOvKey0 && proj.nodeBcOverrides && Object.prototype.hasOwnProperty.call(proj.nodeBcOverrides, bcOvKey0));
      h.push('<div class="yjk-ctx-box" style="margin-bottom:6px">');
      if (sel3Ns.length === 1) {
        var nTitle = (ciN0 && ciN0.source === "space")
          ? ('🌐 空间节点 ' + esc(ciN0.spaceNodeId || ("N" + sn0.nid)))
          : ('楼层节点 N' + sn0.nid + ' (' + esc(ciN0.storyId || "") + ' · ' + esc(ciN0.stdNodeId || "") + ')');
        h.push('<div class="yjk-ctx-ttl">' + nTitle + '</div>');
        h.push('<div class="yjk-ctx-sub">X ' + Number(nd0.x).toFixed(2) + ' · Y ' + Number(nd0.y).toFixed(2) + ' · Z ' + Number(nd0.z).toFixed(2) + ' m</div>');
      } else {
        h.push('<div class="yjk-ctx-ttl">已选 ' + sel3Ns.length + ' 个 3D 节点</div>');
      }
      if (window.FrameModelUI && FrameModelUI.renderNodeBcCardHTML) {
        h.push(FrameModelUI.renderNodeBcCardHTML("yjk-3d-bc", nd0 && nd0.bc ? nd0.bc : {}, {
          title: "边界条件 (支座约束)",
          resetText: hasBcOv ? "恢复自动" : ""
        }));
      }
      if (allSpN) {
        h.push('<button type="button" class="ibtn" id="yjk-del-spnode" style="width:100%;margin-top:5px;color:#ef4444;border-color:rgba(239,68,68,0.35)">✕ 删除已选 ' + sel3Ns.length + ' 个空间节点</button>');
      } else if (sel3Ns.length === 1 && ciN0 && ciN0.stdFloorId) {
        h.push('<button type="button" class="ibtn" id="yjk-jump-sf" data-sfid="' + esc(ciN0.stdFloorId) + '" style="width:100%;margin-top:5px">↗ 跳至所属标准层平面</button>');
      }
      h.push('</div>');
    }

    // 1b) 3D 视图中选中已编译杆件（支持单选与多选） -> 泛化 Layer 3 单层属性/荷载/释放覆写 + 脱离到空间层
    var sel3Ms = (host && host.getSelectedCompiledMembers)
      ? host.getSelectedCompiledMembers()
      : ((host && host.getSelectedCompiledMember && host.getSelectedCompiledMember()) ? [host.getSelectedCompiledMember()] : []);
    var sel3M = sel3Ms.length ? sel3Ms[0] : null;
    var sel3As = (host && host.getSelectedCompiledAreas) ? host.getSelectedCompiledAreas() : [];
    var sel3SlabObj = (host && host.getSelectedYjkSlab) ? host.getSelectedYjkSlab() : null;
    var sel3A = sel3As.length ? sel3As[0] : null;

    if (!isPlan2DActive() && sel3Ms.length > 0) {
      var detachable = sel3Ms.filter(function (x) { return x.compileInfo && x.compileInfo.source !== "space"; });
      var l3Targets = detachable.filter(function (x) { return x.compileInfo && x.compileInfo.storyId && x.compileInfo.itemId; });
      h.push('<div class="yjk-ctx-box" style="margin-bottom:6px">');
      if (sel3Ms.length === 1 && sel3M.compileInfo && sel3M.compileInfo.source === "space") {
        h.push('<div class="yjk-ctx-ttl">已选：🌐 空间层杆件 ' + esc(sel3M.compileInfo.spaceMemberId) + '</div>');
        h.push('<div class="yjk-ctx-sub">Layer 2 独立三维构件，不随普通标准层联动。</div>');
      } else if (l3Targets.length > 0) {
        var ci0 = l3Targets[0].compileInfo;
        var sfRef = FrameYJK.stdFloorById(proj, ci0.stdFloorId);
        var stObj = (proj.storyAssembly || []).filter(function (s) { return s.id === ci0.storyId; })[0];
        var usedStories = proj.storyAssembly.filter(function (s) { return s.stdFloorId === ci0.stdFloorId; }).map(function (s) { return s.name; }).join(",");
        var srcCat = ci0.source === "stdCol" ? "columns" : (ci0.source === "stdBrace" ? "braces" : "beams");
        var srcItem = sfRef ? (sfRef[srcCat] || []).filter(function (it) { return it.id === ci0.itemId; })[0] : null;
        var curOv = FrameYJK.getStoryMemberOverride ? FrameYJK.getStoryMemberOverride(proj, ci0.storyId, ci0.itemId) : null;
        var effSec = (curOv && curOv.sec) ? curOv.sec : (srcItem ? srcItem.sec : ui.defaults.beamSec);
        var effMat = (curOv && curOv.mat) ? curOv.mat : (srcItem ? srcItem.mat : matFromKey("C30"));
        var effRelA = (curOv && curOv.releaseA !== undefined) ? !!curOv.releaseA : !!(srcItem && (srcCat === "columns" ? srcItem.releaseBot : srcItem.releaseA));
        var effRelB = (curOv && curOv.releaseB !== undefined) ? !!curOv.releaseB : !!(srcItem && (srcCat === "columns" ? srcItem.releaseTop : srcItem.releaseB));
        var hasModelOv = !!curOv;
        var targetPairsJson = l3Targets.map(function (x) { return x.compileInfo.storyId + ":" + x.compileInfo.itemId + ":" + x.compileInfo.source; }).join(",");

        if (l3Targets.length === 1) {
          h.push('<div class="yjk-ctx-ttl">已选：[' + esc(stObj ? stObj.name : ci0.storyId) + ' · ' + esc(sfRef ? sfRef.name : ci0.stdFloorId) + ' · ' + esc(ci0.itemId) + ']' +
            (hasModelOv ? ' <span style="color:#f59e0b;font-size:10px">✎ 已覆写</span>' : '') + '</div>');
          h.push('<div class="yjk-ctx-sub">同标准层自然层：<b>' + esc(usedStories) + '</b>（Layer 3 仅修改本层属性，不污染其他层）</div>');
        } else {
          h.push('<div class="yjk-ctx-ttl">批量选中 ' + l3Targets.length + ' 根自然层杆件 (Layer 3)</div>');
          h.push('<div class="yjk-ctx-sub">修改仅作用于当前选中的自然层实例，保持标准层联动。</div>');
        }

        // 属性覆写（截面 / 材质 / 杆端铰接释放；荷载请切到顶栏「荷载」页施加）
        h.push('<div style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--bd-1)">');
        h.push('<div style="font-size:11px;font-weight:600;color:var(--tx-1);margin-bottom:4px">本层属性覆写 (Layer 3 · 截面/材质/释放)</div>');
        h.push(yjkCompactSecHTML("yjk-l3-m", effSec, { label: "截面", isMixed: l3Targets.length > 1 }));
        h.push('<div class="grid2" style="gap:4px;margin-top:4px">');
        h.push('<label>材料<select id="yjk-l3-m-mat">' + matOptionsHTML(l3Targets.length > 1 ? "__mixed__" : (effMat && effMat.label), l3Targets.length > 1) + '</select></label>');
        h.push('<div style="display:flex;flex-direction:column;justify-content:center;gap:2px;font-size:11px">');
        h.push('<label class="chk"><input type="checkbox" id="yjk-l3-m-rela"' + (effRelA ? ' checked' : '') + '> ' + (srcCat === "columns" ? '柱底铰接' : 'A端铰接') + '</label>');
        h.push('<label class="chk"><input type="checkbox" id="yjk-l3-m-relb"' + (effRelB ? ' checked' : '') + '> ' + (srcCat === "columns" ? '柱顶铰接' : 'B端铰接') + '</label>');
        h.push('</div></div>');
        h.push('<div class="inline-row" style="margin-top:5px;gap:4px">');
        h.push('<button type="button" class="ibtn pri" id="yjk-l3-m-apply" data-targets="' + esc(targetPairsJson) + '" style="flex:1">应用本层覆写</button>');
        if (hasModelOv || l3Targets.length > 1) {
          h.push('<button type="button" class="ibtn" id="yjk-l3-m-reset" data-targets="' + esc(targetPairsJson) + '" title="恢复为标准层默认截面/材质/释放（不影响局部荷载）">恢复默认</button>');
        }
        h.push('<button type="button" class="ibtn del" id="yjk-l3-m-excl" data-targets="' + esc(targetPairsJson) + '" title="仅在本自然层排除(删除)该构件，不影响同标准层其他楼层">本层排除</button>');
        h.push('</div></div>');

        // 仅当需要改变空间拓扑/端点几何时才脱离到 Layer 2 空间层
        h.push('<button type="button" class="ibtn ghost" id="yjk-detach-mem" data-mids="' + detachable.map(function (x) { return x.mid; }).join(",") + '" style="width:100%;margin-top:6px;font-size:10.5px" title="若只需改截面/材质/释放请直接用上方 Layer 3 覆写；仅当需要改空间斜度或跨层拓扑时再分离到空间层">↗ 改空间几何：分离到空间层 (Layer 2)</button>');
      } else {
        h.push('<div class="yjk-ctx-ttl">已选 ' + sel3Ms.length + ' 根空间层杆件 (Layer 2)</div>');
        h.push('<div class="yjk-ctx-sub">所选构件均已位于空间层，可在空间层直接编辑。</div>');
      }
      h.push('</div>');
    }

    // 1c) 3D 视图中选中楼板（支持导荷楼板 yjkSlabs3 与 femShell 编译板） -> Layer 3 单层楼板厚/材质/模式/面荷载覆写
    var activeSlabSel = null;
    if (!isPlan2DActive()) {
      if (sel3SlabObj && sel3SlabObj.storyId && sel3SlabObj.slabId) {
        activeSlabSel = { storyId: sel3SlabObj.storyId, slabId: sel3SlabObj.slabId };
      } else if (sel3A && sel3A.compileInfo && sel3A.compileInfo.source === "stdSlab") {
        activeSlabSel = { storyId: sel3A.compileInfo.storyId, slabId: sel3A.compileInfo.itemId };
      }
    }
    if (activeSlabSel) {
      var stSl = FrameYJK.storyById(proj, activeSlabSel.storyId);
      var sfSl = stSl ? FrameYJK.stdFloorById(proj, stSl.stdFloorId) : null;
      var rawSl = sfSl ? (sfSl.slabs || []).filter(function (s) { return s.id === activeSlabSel.slabId; })[0] : null;
      if (stSl && rawSl) {
        var slOv = FrameYJK.getStorySlabOverride ? FrameYJK.getStorySlabOverride(proj, stSl.id, rawSl.id) : null;
        var hasSlModelOv = !!(slOv && (isFinite(slOv.t) || slOv.mat || slOv.loadMode));
        var effSlT = (slOv && isFinite(slOv.t)) ? slOv.t : (rawSl.t || 0.12);
        var effSlMat = (slOv && slOv.mat) ? slOv.mat : (rawSl.mat || matFromKey("C30"));
        var effSlMode = (slOv && slOv.loadMode) ? slOv.loadMode : (rawSl.loadMode || "twoWay");
        var usedSlStories = proj.storyAssembly.filter(function (s) { return s.stdFloorId === sfSl.id; }).map(function (s) { return s.name; }).join(",");
        h.push('<div class="yjk-ctx-box" style="margin-bottom:6px">');
        h.push('<div class="yjk-ctx-ttl">已选楼板：[' + esc(stSl.name) + ' · ' + esc(sfSl.name) + ' · ' + esc(rawSl.id) + ']' +
          (hasSlModelOv ? ' <span style="color:#f59e0b;font-size:10px">✎ 已覆写</span>' : '') + '</div>');
        h.push('<div class="yjk-ctx-sub">同标准层：<b>' + esc(usedSlStories) + '</b>（Layer 3 仅修改本自然层板厚/材质/模式；楼面荷载请在顶栏「荷载」页施加）</div>');
        h.push('<div class="grid2" style="gap:4px;margin-top:6px">');
        h.push('<label>板厚 h(mm)<input type="number" step="10" min="40" max="1000" id="yjk-l3-sl-t" value="' + Math.round(effSlT * 1000) + '"></label>');
        h.push('<label>材料<select id="yjk-l3-sl-mat">' + matOptionsHTML(effSlMat && effSlMat.label, false) + '</select></label>');
        h.push('<label style="grid-column:1/-1">导荷 / 单元模式<select id="yjk-l3-sl-mode">' +
          '<option value="twoWay"' + (effSlMode === "twoWay" ? ' selected' : '') + '>双向板 45° 自动导荷</option>' +
          '<option value="oneWayX"' + (effSlMode === "oneWayX" ? ' selected' : '') + '>单向板（沿 X 传力）</option>' +
          '<option value="oneWayY"' + (effSlMode === "oneWayY" ? ' selected' : '') + '>单向板（沿 Y 传力）</option>' +
          '<option value="femShell"' + (effSlMode === "femShell" ? ' selected' : '') + '>真 3D 有限元壳 (femShell)</option>' +
          '</select></label>');
        var effSlHmax = (slOv && isFinite(Number(slOv.meshHmax))) ? Number(slOv.meshHmax) : num(rawSl.meshHmax, 0);
        h.push('<label style="grid-column:1/-1" title="有限元壳板局部最大细分尺寸(m)；0=沿用总信息「弹性板细分最大控制边长」">壳板细分尺寸 (m, 0=总信息)<input type="number" step="0.1" min="0" max="20" id="yjk-l3-sl-hmax" value="' + effSlHmax + '"></label>');
        h.push('</div>');
        h.push('<div class="inline-row" style="margin-top:6px;gap:4px">');
        h.push('<button type="button" class="ibtn pri" id="yjk-l3-sl-apply" data-stid="' + esc(stSl.id) + '" data-slid="' + esc(rawSl.id) + '" style="flex:1">应用本层板覆写</button>');
        if (hasSlModelOv) {
          h.push('<button type="button" class="ibtn" id="yjk-l3-sl-reset" data-stid="' + esc(stSl.id) + '" data-slid="' + esc(rawSl.id) + '" title="恢复为标准层默认板厚/材质/模式（不影响局部荷载）">恢复默认</button>');
        }
        h.push('<button type="button" class="ibtn del" id="yjk-l3-sl-excl" data-stid="' + esc(stSl.id) + '" data-slid="' + esc(rawSl.id) + '" title="仅在本层开洞/删除此楼板">本层开洞</button>');
        h.push('</div></div>');
      }
    }

    // 1d) 3D 视图中选中剪力墙 -> Layer 3 单层墙厚/材质覆写
    if (!isPlan2DActive() && sel3A && sel3A.compileInfo && sel3A.compileInfo.source === "stdWall") {
      var ciW = sel3A.compileInfo;
      var stW = FrameYJK.storyById(proj, ciW.storyId);
      var sfW = stW ? FrameYJK.stdFloorById(proj, stW.stdFloorId) : null;
      var rawW = sfW ? (sfW.walls || []).filter(function (w) { return w.id === ciW.itemId; })[0] : null;
      if (stW && rawW) {
        var wlOv = FrameYJK.getStoryWallOverride ? FrameYJK.getStoryWallOverride(proj, stW.id, rawW.id) : null;
        var hasWlModelOv = !!(wlOv && (isFinite(wlOv.t) || wlOv.mat));
        var effWT = (wlOv && isFinite(wlOv.t)) ? wlOv.t : (rawW.t || 0.25);
        var effWMat = (wlOv && wlOv.mat) ? wlOv.mat : (rawW.mat || matFromKey("C30"));
        h.push('<div class="yjk-ctx-box" style="margin-bottom:6px">');
        h.push('<div class="yjk-ctx-ttl">已选剪力墙：[' + esc(stW.name) + ' · ' + esc(sfW.name) + ' · ' + esc(rawW.id) + ']' +
          (hasWlModelOv ? ' <span style="color:#f59e0b;font-size:10px">✎ 已覆写</span>' : '') + '</div>');
        h.push('<div class="yjk-ctx-sub">Layer 3 单层剪力墙属性覆写，不影响同标准层其他楼层。</div>');
        h.push('<div class="grid2" style="gap:4px;margin-top:6px">');
        h.push('<label>墙厚 t(mm)<input type="number" step="20" min="80" max="1500" id="yjk-l3-wl-t" value="' + Math.round(effWT * 1000) + '"></label>');
        h.push('<label>材料<select id="yjk-l3-wl-mat">' + matOptionsHTML(effWMat && effWMat.label, false) + '</select></label>');
        var effWHmax = (wOv && isFinite(Number(wOv.meshHmax))) ? Number(wOv.meshHmax) : num(rawW.meshHmax, 0);
        h.push('<label style="grid-column:1/-1" title="剪力墙局部最大细分尺寸(m)；0=沿用总信息「墙元细分最大控制边长」">墙元细分尺寸 (m, 0=总信息)<input type="number" step="0.1" min="0" max="20" id="yjk-l3-wl-hmax" value="' + effWHmax + '"></label>');
        h.push('</div>');
        h.push('<div class="inline-row" style="margin-top:6px;gap:4px">');
        h.push('<button type="button" class="ibtn pri" id="yjk-l3-wl-apply" data-stid="' + esc(stW.id) + '" data-wlid="' + esc(rawW.id) + '" style="flex:1">应用本层墙覆写</button>');
        if (hasWlModelOv) {
          h.push('<button type="button" class="ibtn" id="yjk-l3-wl-reset" data-stid="' + esc(stW.id) + '" data-wlid="' + esc(rawW.id) + '" title="恢复为标准层默认墙厚/材质">恢复默认</button>');
        }
        h.push('<button type="button" class="ibtn del" id="yjk-l3-wl-excl" data-stid="' + esc(stW.id) + '" data-wlid="' + esc(rawW.id) + '">本层排除</button>');
        h.push('</div></div>');
      }
    }

    // 2) 空间层选中空间节点或空间杆件（支持单选与多选）
    if (tgt.kind === "space") {
      var sp = proj.spaceLayer || { nodes: [], members: [], areas: [] };
      var pSpNIds = spaceSelIds("node");
      var pSpMIds = spaceSelIds("member");
      var pSpAIds = spaceSelIds("area");
      if (pSpNIds.length > 0 && pSpMIds.length === 0) {
        var pSnList = (sp.nodes || []).filter(function (n) { return pSpNIds.indexOf(n.id) >= 0; });
        var sn = pSnList[0];
        if (sn) {
          var pxSame = allNumSame(pSnList, function (n) { return n.x; });
          var pySame = allNumSame(pSnList, function (n) { return n.y; });
          var pzSame = allNumSame(pSnList, function (n) { return n.z; });
          h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">' + (pSnList.length > 1 ? ('批量空间节点 (' + pSnList.length + ' 个)') : ('空间节点 · ' + esc(sn.id))) + '</div>');
          h.push('<div class="grid3" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px">');
          h.push('<label>X<input type="number" step="0.2" id="ysp-ed-x" value="' + (pxSame ? sn.x : '') + '"' + (pxSame ? '' : ' placeholder="混合"') + '></label>');
          h.push('<label>Y<input type="number" step="0.2" id="ysp-ed-y" value="' + (pySame ? sn.y : '') + '"' + (pySame ? '' : ' placeholder="混合"') + '></label>');
          h.push('<label>Z<input type="number" step="0.2" id="ysp-ed-z" value="' + (pzSame ? sn.z : '') + '"' + (pzSame ? '' : ' placeholder="混合"') + '></label>');
          h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
          h.push('<button type="button" class="ibtn pri" id="ysp-save-nd" style="flex:1">' + (pSnList.length > 1 ? '批量应用坐标' : '保存坐标') + '</button>');
          h.push('<button type="button" class="ibtn del" id="ysp-del-sel">删除</button>');
          h.push('</div></div>');
        }
      } else if (pSpMIds.length > 0) {
        var pSmList = (sp.members || []).filter(function (m) { return pSpMIds.indexOf(m.id) >= 0; });
        var sm = pSmList[0];
        if (sm) {
          var normKindP = function (k) { return k === "col" ? "column" : (k || "brace"); };
          var pSmSecSame = allSecSame(pSmList);
          var pSmMatSame = allStrSame(pSmList, function (m) { return (m.mat && m.mat.label) || ""; });
          var pSmKindSame = allStrSame(pSmList, function (m) { return normKindP(m.kind); });
          var pSmK0 = normKindP(sm.kind);
          h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">' + (pSmList.length > 1 ? ('批量空间杆件 (' + pSmList.length + ' 根)') : ('空间杆件 · ' + esc(sm.id))) + '</div>');
          h.push(yjkCompactSecHTML("ysp-ed", sm.sec || ui.defaults.spaceSec, { label: "截面", isMixed: !pSmSecSame }));
          h.push('<div class="grid2" style="margin-top:4px">');
          h.push('<label>材料<select id="ysp-ed-mat">' + matOptionsHTML(pSmMatSame ? (sm.mat && sm.mat.label) : "__mixed__", !pSmMatSame) + '</select></label>');
          h.push('<label>类型<select id="ysp-ed-kind">' +
            (pSmKindSame ? '' : '<option value="__mixed__" selected>（混合·不变）</option>') +
            '<option value="brace"' + (pSmKindSame && pSmK0 === "brace" ? " selected" : "") + '>斜撑/网架</option>' +
            '<option value="beam"' + (pSmKindSame && pSmK0 === "beam" ? " selected" : "") + '>空间梁</option>' +
            '<option value="column"' + (pSmKindSame && pSmK0 === "column" ? " selected" : "") + '>斜柱</option>' +
            '</select></label>');
          h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
          h.push('<button type="button" class="ibtn pri" id="ysp-save-mem" style="flex:1">' + (pSmList.length > 1 ? ('批量应用(' + pSmList.length + ')') : '应用修改') + '</button>');
          h.push('<button type="button" class="ibtn del" id="ysp-del-sel">删除</button>');
          h.push('</div></div>');
        }
      } else if (pSpAIds.length > 0) {
        h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">已选空间面 (' + pSpAIds.length + ' 块)</div>');
        h.push('<button type="button" class="ibtn del" id="ysp-del-sel" style="width:100%;margin-top:5px">删除所选空间面</button></div>');
      } else {
        h.push('<div class="mui-empty-box"><div style="font-weight:600;color:var(--tx-1);margin-bottom:4px">空间层 · 未选中对象</div>' +
          '<div>• 点顶栏 <b>空间点 / 空间杆</b> 设置新建默认参数</div>' +
          '<div>• 在「楼层」页列表点击或画布 Shift+点选空间实体即可单选/多选编辑</div></div>');
      }
      h.push('</div>');
      return h.join("");
    }

    if (tgt.kind === "support") {
      var supMetaP = getSupportLayerInfo();
      var supZTxtP = supMetaP.isStepped
        ? (supMetaP.minZ.toFixed(2) + " ~ " + supMetaP.maxZ.toFixed(2) + " m（含分台阶）")
        : ("Z = " + supMetaP.minZ.toFixed(2) + " m");
      if (!sel3Ns.length) {
        h.push('<div class="mui-empty-box"><div style="font-weight:600;color:var(--tx-1);margin-bottom:4px">支座层（基础平面 · 只读）</div>' +
          '<div>• 共 <b>' + supMetaP.count + '</b> 个支座节点，标高 <b>' + esc(supZTxtP) + '</b></div>' +
          '<div>• 点击平面中任意支座节点可高亮并联动「独基设计」基础列表对应项</div>' +
          '<div>• 点击基础列表项将自动高亮对应柱脚；如需增删构件请切换至标准层</div></div>');
      }
      h.push('</div>');
      return h.join("");
    }

    if (tgt.kind !== "std" || !sf) {
      if (!sel3M && !sel3Ns.length && !activeSlabSel && !(sel3A && sel3A.compileInfo && sel3A.compileInfo.source === "stdWall")) {
        h.push('<div class="mui-empty-box"><div style="font-weight:600;color:var(--tx-1);margin-bottom:4px">全楼 3D 视图 · 四层架构（第四层实为处理流程）</div>' +
          '<div>• 点选 <b>梁 / 柱 / 撑 / 楼板 / 剪力墙</b> 可在 Layer 3 单独覆写本自然层的截面、材质、释放、板厚、导荷模式或本层排除</div>' +
          '<div>• 点选节点可编辑 6DOF 支座约束，或删除空间节点；单层局部荷载请切至顶栏「荷载」页点选构件施加</div>' +
          '<div>• 顶栏「👁 构件修改」高亮全楼四层差异（琥珀=L3 覆写 · 青蓝=L2 空间 · 紫菱=L4 自动打断，L4 实为处理流程）</div></div>');
      }
      var Dmenu3 = host && host.getD ? host.getD() : null;
      var curScope3 = (Dmenu3 && Dmenu3.menu === "load") ? "load" : "model";
      var l3Sum = FrameYJK.getStoryOverridesSummary ? FrameYJK.getStoryOverridesSummary(proj) : { total: 0, modelCount: 0, loadCount: 0, items: [] };
      var scopedItems = (l3Sum.items || []).filter(function (it) { return it.scope === curScope3; });
      if (scopedItems.length > 0) {
        var accentCol = curScope3 === "load" ? "#10b981" : "#f59e0b";
        var scopeTitle = curScope3 === "load" ? "✎ 全楼 Layer 3 荷载局部修改" : "✎ 全楼 Layer 3 建模局部修改";
        h.push('<div class="yjk-ctx-box" style="margin-top:6px">');
        h.push('<div class="yjk-ctx-ttl" style="display:flex;justify-content:space-between;align-items:center">' +
          '<span>' + scopeTitle + ' (' + scopedItems.length + ')</span>' +
          '<span style="font-size:10px;color:' + accentCol + ';font-weight:500">未改主体灰显 · 点击定位</span></div>');
        h.push('<div class="yjk-ent-list" style="margin-top:4px;max-height:195px;overflow-y:auto">');
        scopedItems.forEach(function (it) {
          var icon = (it.kind === "slab" || it.kind === "slabLoad") ? "▢" : ((it.kind === "wall" || it.kind === "wallLoad") ? "▭" : (it.kind === "exclusion" ? "⊘" : ((it.kind === "nodeBC" || it.kind === "nodeLoad") ? "▲" : "━")));
          var tagCol = it.kind === "exclusion" ? "#ef4444" : accentCol;
          h.push('<div class="yjk-ent-row yjk-l3-jump" data-kind="' + esc(it.kind) + '" data-stid="' + esc(it.storyId) + '" data-itemid="' + esc(it.itemId) + '" data-cat="' + esc(it.category || "") + '" style="cursor:pointer">' +
            '<span style="font-size:11px">' + icon + ' <b>' + esc(it.storyName) + '</b> · ' + esc(it.itemId) + ' <span style="color:' + tagCol + '">[' + esc(it.label) + (it.diffText ? (' ' + esc(it.diffText)) : '') + ']</span></span>' +
            '<button type="button" class="yjk-icbtn yjk-l3-revert-one" data-kind="' + esc(it.kind) + '" data-stid="' + esc(it.storyId) + '" data-itemid="' + esc(it.itemId) + '" data-cat="' + esc(it.category || "") + '" title="恢复该项为标准层默认">↺</button>' +
            '</div>');
        });
        h.push('</div></div>');
      }
      h.push('</div>');
      return h.join("");
    }

    if (!nSel) {
      h.push('<div class="mui-empty-box">' +
        '<div style="font-weight:600;color:var(--tx-1);margin-bottom:4px">未选中任何构件</div>' +
        '<div>• 在平面点选或框选 <b>柱 / 梁 / 墙 / 撑 / 板 / 节点 / 轴线</b> 查看并修改属性</div>' +
        '<div>• 点顶栏 <b>柱 / 梁 / 墙 / 撑 / 节点 / 轴线</b> 设新建默认参数</div>' +
        '<div class="yjk-pill-row" style="margin-top:7px">' +
          '<button type="button" class="yjk-pill ysel-quick" data-qsel="all">全选本层</button>' +
          '<button type="button" class="yjk-pill ysel-quick" data-qsel="cols">选全部柱</button>' +
          '<button type="button" class="yjk-pill ysel-quick" data-qsel="beams">选全部梁</button>' +
          '<button type="button" class="yjk-pill ysel-quick" data-qsel="slabs">选全部板</button>' +
          '<button type="button" class="yjk-pill ysel-quick" data-qsel="nodes">选全部点</button>' +
        '</div></div></div>');
      return h.join("");
    }

    // 类型过滤胶囊
    var s = ui.selSet;
    var pills = [
      ["axes", "轴"], ["nodes", "点"], ["cols", "柱"],
      ["beams", "梁"], ["walls", "墙"], ["braces", "撑"], ["slabs", "板"]
    ];
    h.push('<div class="yjk-pill-row" style="margin-bottom:6px">');
    h.push('<span class="yjk-pill active">共 ' + nSel + ' 项</span>');
    pills.forEach(function (kv) {
      var cnt = s[kv[0]].length;
      if (cnt > 0) {
        h.push('<button type="button" class="yjk-pill ysel-flt" data-flt="' + kv[0] + '" title="仅保留选中此类对象">' + kv[1] + ' ' + cnt + '</button>');
      }
    });
    h.push('</div>');

    if (s.beams.length > 0 && s.nodes.length > 0) {
      h.push('<div class="yjk-ctx-box" style="margin-bottom:6px;border-color:rgba(16,185,129,0.45);background:rgba(16,185,129,0.06)">' +
        '<div class="yjk-ctx-sub" style="margin-bottom:4px">已同时选中 <b>' + s.beams.length + '</b> 根梁与 <b>' + s.nodes.length + '</b> 个节点</div>' +
        '<button type="button" class="ibtn pri" id="yp-ctx-split-beams" style="width:100%">✂ 按已选节点打断梁（保留截面与荷载）</button></div>');
    }

    var nPrimary = s.cols.length + s.beams.length + s.walls.length + s.braces.length + s.slabs.length;
    var primarySingleSel = null;
    if (nPrimary === 1) {
      if (s.cols.length === 1) { primarySingleSel = { kind: "col", id: s.cols[0], sfId: sf.id }; }
      else if (s.beams.length === 1) { primarySingleSel = { kind: "beam", id: s.beams[0], sfId: sf.id }; }
      else if (s.walls.length === 1) { primarySingleSel = { kind: "wall", id: s.walls[0], sfId: sf.id }; }
      else if (s.braces.length === 1) { primarySingleSel = { kind: "brace", id: s.braces[0], sfId: sf.id }; }
      else if (s.slabs.length === 1) { primarySingleSel = { kind: "slab", id: s.slabs[0], sfId: sf.id }; }
    }
    if ((nSel === 1 && ui.sel) || primarySingleSel) {
      if (primarySingleSel) { ui.sel = primarySingleSel; }
      h.push(renderSingleItemInspectorHTML(proj, sf, primarySingleSel || ui.sel));
    } else if (s.cols.length > 0 && s.beams.length === 0 && s.walls.length === 0 && s.braces.length === 0 && s.slabs.length === 0) {
      var selCols = sf.columns.filter(function (c) { return s.cols.indexOf(c.id) >= 0; });
      var c0 = selCols[0];
      var cSecSame = allSecSame(selCols);
      var cMatSame = allStrSame(selCols, function (c) { return (c.mat && c.mat.label) || ui.defaults.matKey; });
      var cDztSame = allNumSame(selCols, function (c) { return num(c.dzTop, 0); });
      var cExSame = allNumSame(selCols, function (c) { return num(c.eccX, 0); });
      var cEySame = allNumSame(selCols, function (c) { return num(c.eccY, 0); });
      var cRbSame = allStrSame(selCols, function (c) { return !!c.releaseBot; });
      var cRtSame = allStrSame(selCols, function (c) { return !!c.releaseTop; });
      var cBcInfos = selCols.map(function (c) { return colBcInfo(proj, sf, c); });
      var cBc0 = cBcInfos[0] || { repSt: null, bcVal: "auto" };
      var cBcSame = allStrSame(cBcInfos, function (x) { return x.bcVal; });
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">批量柱属性 (' + selCols.length + ' 根)</div>');
      h.push(yjkCompactSecHTML("yp-bcol", (c0 && c0.sec) || ui.defaults.colSec, { label: "截面", isMixed: !cSecSame }));
      h.push('<div class="grid2" style="margin-top:4px">');
      h.push('<label>材料<select id="yp-bmat">' + matOptionsHTML(cMatSame ? ((c0 && c0.mat && c0.mat.label) || ui.defaults.matKey) : "__mixed__", !cMatSame) + '</select></label>');
      h.push('<label>顶高差 dzTop<input type="number" step="0.1" id="yp-bcol-dzt" value="' + (cDztSame ? num(c0 && c0.dzTop, 0) : '') + '"' + (cDztSame ? '' : ' placeholder="混合"') + '></label>');
      h.push('<label>偏心 eccX(m)<input type="number" step="0.05" id="yp-bcol-ex" value="' + (cExSame ? num(c0 && c0.eccX, 0) : '') + '"' + (cExSame ? '' : ' placeholder="混合"') + '></label>');
      h.push('<label>偏心 eccY(m)<input type="number" step="0.05" id="yp-bcol-ey" value="' + (cEySame ? num(c0 && c0.eccY, 0) : '') + '"' + (cEySame ? '' : ' placeholder="混合"') + '></label>');
      h.push('</div>');
      if (cBc0.repSt) {
        h.push('<div class="inline-row" style="margin-top:4px"><span class="row-lab">' + esc(cBc0.repSt.name) + '柱底支座</span>');
        h.push('<select id="yp-bcol-bc" style="flex:1">' +
          '<option value="__mixed__"' + (!cBcSame ? ' selected' : '') + '>（保持不变）</option>' +
          '<option value="auto"' + (cBcSame && cBc0.bcVal === "auto" ? ' selected' : '') + '>自动判定（默认）</option>' +
          '<option value="fixed3d"' + (cBcSame && cBc0.bcVal === "fixed3d" ? ' selected' : '') + '>3D固定 (6DOF)</option>' +
          '<option value="pin3d"' + (cBcSame && cBc0.bcVal === "pin3d" ? ' selected' : '') + '>3D铰支 (UxUyUz)</option>' +
          '<option value="free"' + (cBcSame && cBc0.bcVal === "free" ? ' selected' : '') + '>自由（取消支座）</option>' +
          '</select></div>');
      }
      h.push('<div class="grid2" style="margin-top:4px">');
      h.push('<label>底端铰接' + triSelectHTML("yp-bcol-rb", cRbSame, !!(c0 && c0.releaseBot), "铰接", "刚接") + '</label>');
      h.push('<label>顶端铰接' + triSelectHTML("yp-bcol-rt", cRtSame, !!(c0 && c0.releaseTop), "铰接", "刚接") + '</label>');
      h.push('</div><button type="button" class="ibtn pri" id="yp-apply-bcol" style="width:100%;margin-top:6px">批量应用到 ' + selCols.length + ' 根柱</button></div>');
    } else if (s.beams.length > 0 && s.cols.length === 0 && s.walls.length === 0 && s.braces.length === 0 && s.slabs.length === 0) {
      var selBms = sf.beams.filter(function (b) { return s.beams.indexOf(b.id) >= 0; });
      var b0 = selBms[0];
      var bSecSame = allSecSame(selBms);
      var bMatSame = allStrSame(selBms, function (b) { return (b.mat && b.mat.label) || ui.defaults.matKey; });
      var bRaSame = allStrSame(selBms, function (b) { return !!b.releaseA; });
      var bRbSame = allStrSame(selBms, function (b) { return !!b.releaseB; });
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">批量梁属性 (' + selBms.length + ' 根)</div>');
      h.push(yjkCompactSecHTML("yp-bbm", (b0 && b0.sec) || ui.defaults.beamSec, { label: "截面", isMixed: !bSecSame }));
      h.push('<label class="mui-row-lab" style="margin-top:4px">材料<select id="yp-bmat">' + matOptionsHTML(bMatSame ? ((b0 && b0.mat && b0.mat.label) || ui.defaults.matKey) : "__mixed__", !bMatSame) + '</select></label>');
      h.push('<div class="grid2" style="margin-top:4px">');
      h.push('<label>A端铰接' + triSelectHTML("yp-bbm-ra", bRaSame, !!(b0 && b0.releaseA), "铰接", "刚接") + '</label>');
      h.push('<label>B端铰接' + triSelectHTML("yp-bbm-rb", bRbSame, !!(b0 && b0.releaseB), "铰接", "刚接") + '</label>');
      h.push('</div><button type="button" class="ibtn pri" id="yp-apply-bbm" style="width:100%;margin-top:6px">批量应用到 ' + selBms.length + ' 根梁</button>');
      h.push('<div class="inline-row" style="margin-top:5px;gap:4px">' +
        '<span class="row-lab">等分打断</span>' +
        '<input type="number" min="2" max="12" step="1" id="yp-bm-nsub" value="2" style="width:46px">' +
        '<button type="button" class="ibtn" id="yp-bm-subdiv" style="flex:1">批量插点打断 ' + selBms.length + ' 根梁</button>' +
        '</div></div>');
    } else if (s.walls.length > 0 && s.cols.length === 0 && s.beams.length === 0 && s.braces.length === 0 && s.slabs.length === 0) {
      var selWls = sf.walls.filter(function (w) { return s.walls.indexOf(w.id) >= 0; });
      var w0 = selWls[0];
      var wTSame = allNumSame(selWls, function (w) { return num(w.t, 0.25); });
      var wMatSame = allStrSame(selWls, function (w) { return (w.mat && w.mat.label) || ui.defaults.matKey; });
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">批量剪力墙属性 (' + selWls.length + ' 片)</div>');
      h.push('<div class="grid2">');
      var wHmaxSame = allNumSame(selWls, function (w) { return num(w.meshHmax, 0); });
      h.push('<label>墙厚 t(m)<input type="number" step="0.02" id="yp-wl-t" value="' + (wTSame ? num(w0 && w0.t, 0.25) : '') + '"' + (wTSame ? '' : ' placeholder="混合"') + '></label>');
      h.push('<label>材料<select id="yp-mat">' + matOptionsHTML(wMatSame ? ((w0 && w0.mat && w0.mat.label) || ui.defaults.matKey) : "__mixed__", !wMatSame) + '</select></label>');
      h.push('<label style="grid-column:1/-1" title="局部墙元细分最大控制边长(m)；0=沿用总信息默认">墙元细分尺寸(m, 0=总信息)<input type="number" step="0.1" min="0" max="20" id="yp-wl-hmax" value="' + (wHmaxSame ? num(w0 && w0.meshHmax, 0) : '') + '"' + (wHmaxSame ? '' : ' placeholder="混合"') + '></label>');
      h.push('</div><button type="button" class="ibtn pri" id="yp-apply-wl" style="width:100%;margin-top:6px">批量应用到 ' + selWls.length + ' 片剪力墙</button></div>');
    } else if (s.braces.length > 0 && s.cols.length === 0 && s.beams.length === 0 && s.walls.length === 0 && s.slabs.length === 0) {
      var selBrs = sf.braces.filter(function (b) { return s.braces.indexOf(b.id) >= 0; });
      var br0 = selBrs[0];
      var brSecSame = allSecSame(selBrs);
      var brMatSame = allStrSame(selBrs, function (b) { return (b.mat && b.mat.label) || ui.defaults.matKey; });
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">批量层内斜撑属性 (' + selBrs.length + ' 根)</div>');
      h.push(yjkCompactSecHTML("yp-br", (br0 && br0.sec) || ui.defaults.braceSec, { label: "截面", isMixed: !brSecSame }));
      h.push('<label class="mui-row-lab" style="margin-top:4px">材料<select id="yp-mat">' + matOptionsHTML(brMatSame ? ((br0 && br0.mat && br0.mat.label) || ui.defaults.matKey) : "__mixed__", !brMatSame) + '</select></label>');
      h.push('<button type="button" class="ibtn pri" id="yp-apply-br" style="width:100%;margin-top:6px">批量应用到 ' + selBrs.length + ' 根斜撑</button></div>');
    } else if (s.slabs.length > 0 && s.cols.length === 0 && s.beams.length === 0 && s.walls.length === 0 && s.braces.length === 0) {
      var selSls = sf.slabs.filter(function (x) { return s.slabs.indexOf(x.id) >= 0; });
      var sl0 = selSls[0];
      var slTSame = allNumSame(selSls, function (x) { return num(x.t, 0.12); });
      var slMSame = allStrSame(selSls, function (x) { return x.loadMode || "twoWay"; });
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">批量楼板属性 (' + selSls.length + ' 块)</div>');
      h.push('<div class="grid2">');
      h.push('<label>板厚 t(m)<input type="number" step="0.01" id="yp-sl-t" value="' + (slTSame ? num(sl0 && sl0.t, 0.12) : '') + '"' + (slTSame ? '' : ' placeholder="混合"') + '></label>');
      h.push('<label>导荷/模式<select id="yp-sl-mode">' +
        (slMSame ? '' : '<option value="__mixed__" selected>（混合·不变）</option>') +
        '<option value="twoWay"' + (slMSame && ((sl0 && sl0.loadMode) || "twoWay") === "twoWay" ? " selected" : "") + '>双向45°</option>' +
        '<option value="oneWayX"' + (slMSame && (sl0 && sl0.loadMode) === "oneWayX" ? " selected" : "") + '>单向X</option>' +
        '<option value="oneWayY"' + (slMSame && (sl0 && sl0.loadMode) === "oneWayY" ? " selected" : "") + '>单向Y</option>' +
        '<option value="femShell"' + (slMSame && (sl0 && sl0.loadMode) === "femShell" ? " selected" : "") + '>壳板</option>' +
        '</select></label>');
      var slHmaxSame = allNumSame(selSls, function (x) { return num(x.meshHmax, 0); });
      h.push('<label style="grid-column:1/-1" title="有限元壳板局部细分最大边长(m)；0=沿用总信息默认">壳板细分尺寸(m, 0=总信息)<input type="number" step="0.1" min="0" max="20" id="yp-sl-hmax" value="' + (slHmaxSame ? num(sl0 && sl0.meshHmax, 0) : '') + '"' + (slHmaxSame ? '' : ' placeholder="混合"') + '></label>');
      h.push('</div><button type="button" class="ibtn pri" id="yp-apply-sl" style="width:100%;margin-top:6px">批量应用到 ' + selSls.length + ' 块楼板</button></div>');
    } else if (s.nodes.length > 1 && nPrimary === 0) {
      var selNds = sf.nodes.filter(function (n) { return s.nodes.indexOf(n.id) >= 0; });
      var nd0 = selNds[0];
      var ndDzSame = allNumSame(selNds, function (n) { return num(n.dzTop, 0); });
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">批量标准层节点 (' + selNds.length + ' 个)</div>');
      h.push('<label class="mui-row-lab">顶高差 dzTop(m)<input type="number" step="0.1" id="yp-nd-dzt" value="' + (ndDzSame ? num(nd0 && nd0.dzTop, 0) : '') + '"' + (ndDzSame ? '' : ' placeholder="混合(留空不变)"') + '></label>');
      h.push('<button type="button" class="ibtn pri" id="yp-apply-nd" style="width:100%;margin-top:6px">批量应用顶高差到 ' + selNds.length + ' 个节点</button>' +
        '<button type="button" class="ibtn" id="yp-del-nd" style="width:100%;margin-top:5px;color:#ef4444;border-color:rgba(239,68,68,0.35)">✕ 删除已选 ' + selNds.length + ' 个节点</button></div>');
    } else {
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-sub">当前为混合多选，点击上方类型胶囊（如「柱 / 梁 / 墙 / 撑 / 板 / 点」）可聚焦单项批量修改属性与荷载，或切换到「编辑」页执行整体移动 / 拷贝 / 镜像。</div></div>');
    }

    h.push('</div>');
    return h.join("");
  }

  function renderEditTabHTML(proj, tgt) {
    var h = [];
    var nSel = totalSelCount();
    h.push('<div class="sec-head"><span class="sec-ttl">几何变换与编辑</span>');
    if (tgt.kind === "std" && nSel > 0) {
      h.push('<span class="yjk-fi-badge">已选 ' + nSel + ' 项</span>');
    }
    h.push('</div><div class="sec-body">');

    // 变换模式快捷切换（与顶栏 移动 / 拷贝 / 镜像 联动）
    h.push('<div class="yjk-sub-seg" style="margin-bottom:7px">' +
      '<button type="button" data-ytool="move"' + (ui.tool === "move" ? " class=\"active\"" : "") + '>✥ 移动</button>' +
      '<button type="button" data-ytool="copy"' + (ui.tool === "copy" ? " class=\"active\"" : "") + '>❐ 拷贝</button>' +
      '<button type="button" data-ytool="mirror"' + (ui.tool === "mirror" ? " class=\"active\"" : "") + '>⇄ 镜像</button>' +
    '</div>');

    if (tgt.kind === "space") {
      if (ui.selSpace && ui.selSpace.kind === "node") {
        h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">空间节点 3D 变换 · ' + esc(ui.selSpace.id) + '</div>');
        h.push('<div class="grid2">');
        h.push('<label>Δx(m)<input type="number" step="0.5" id="ysp-dx" value="' + ui.xform.dx + '"></label>');
        h.push('<label>Δy(m)<input type="number" step="0.5" id="ysp-dy" value="' + ui.xform.dy + '"></label>');
        h.push('<label>Δz(m)<input type="number" step="0.5" id="ysp-dz" value="' + ui.xform.dz + '"></label>');
        h.push('<label>份数 N<input type="number" min="1" max="20" id="ysp-cnt" value="' + ui.xform.count + '"></label>');
        h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
        h.push('<button type="button" class="ibtn pri" id="ysp-mv-nd" style="flex:1">✥ 移动</button>');
        h.push('<button type="button" class="ibtn pri" id="ysp-cp-nd" style="flex:1">❐ 3D拷贝</button>');
        h.push('</div></div>');
      } else {
        h.push('<div class="mui-empty-box">在「楼层」页点击空间节点后，即可在此执行 3D 平移或阵列拷贝。</div>');
      }
      h.push('</div>');
      return h.join("");
    }

    if (tgt.kind !== "std") {
      h.push('<div class="mui-empty-box">当前为全楼 3D 视图，请切换到「平面」或「空间」视图执行移动、拷贝或镜像变换。</div></div>');
      return h.join("");
    }

    if (!nSel) {
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">先选择要变换的对象</div>');
      h.push('<div class="yjk-ctx-sub">在平面点选、Shift 加选或框选对象，或使用下方快捷选择：</div>');
      h.push('<div class="yjk-pill-row" style="margin-top:6px">');
      h.push('<button type="button" class="yjk-pill ysel-quick" data-qsel="all">全选本层</button>');
      h.push('<button type="button" class="yjk-pill ysel-quick" data-qsel="cols">选全部柱</button>');
      h.push('<button type="button" class="yjk-pill ysel-quick" data-qsel="beams">选全部梁</button>');
      h.push('<button type="button" class="yjk-pill ysel-quick" data-qsel="nodes">选全部点</button>');
      h.push('<button type="button" class="yjk-pill ysel-quick" data-qsel="axes">选辅助轴</button>');
      h.push('</div></div>');
    } else {
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">相对坐标变换（已选 ' + nSel + ' 项）</div>');
      h.push('<div class="grid2">');
      h.push('<label>Δx (m)<input type="number" step="0.5" id="yx-dx" value="' + ui.xform.dx + '"></label>');
      h.push('<label>Δy (m)<input type="number" step="0.5" id="yx-dy" value="' + ui.xform.dy + '"></label>');
      h.push('<label>阵列份数 N<input type="number" min="1" max="50" id="yx-cnt" value="' + ui.xform.count + '"></label>');
      h.push('<label class="chk" style="align-self:end;padding-bottom:3px"><input type="checkbox" id="yx-keep"' + (ui.xform.keepSource !== false ? " checked" : "") + '> 镜像保留原件</label>');
      h.push('</div>');
      h.push('<div class="inline-row" style="margin-top:6px;gap:4px">');
      h.push('<button type="button" class="ibtn pri" id="yx-move" style="flex:1">✥ 执行移动</button>');
      h.push('<button type="button" class="ibtn pri" id="yx-copy" style="flex:1">❐ 拷贝/阵列</button>');
      h.push('</div>');
      h.push('<div class="inline-row" style="margin-top:4px;gap:4px">');
      h.push('<button type="button" class="ibtn" id="yx-mir-x" style="flex:1" title="沿选区中心竖轴左右镜像">⇄ 左右镜像</button>');
      h.push('<button type="button" class="ibtn" id="yx-mir-y" style="flex:1" title="沿选区中心横轴上下镜像">⇅ 上下镜像</button>');
      h.push('</div>');
      h.push('<div class="inline-row" style="margin-top:4px;gap:4px">');
      h.push('<button type="button" class="ibtn del" id="yp-del-sel" style="flex:1">✕ 删除所选 (' + nSel + ')</button>');
      h.push('<button type="button" class="ibtn" id="yp-clr-sel">取消选中</button>');
      h.push('</div>');
      h.push('<div class="yjk-ctx-sub" style="margin-top:4px">也可在画布直接点击两点交互指定位移向量或镜像对称轴。</div>');
      h.push('</div>');
    }

    // 底部拓扑清理工具卡
    h.push('<div class="yjk-ctx-box" style="margin-top:7px"><div class="yjk-ctx-ttl">拓扑与楼板工具</div>');
    h.push('<div class="inline-row" style="gap:4px">');
    h.push('<button type="button" class="ibtn" id="ynd-gen-grid" style="flex:1">⚡ 轴交点生点</button>');
    h.push('<button type="button" class="ibtn" id="ynd-prune" style="flex:1">🧹 清理孤立点</button>');
    h.push('</div>');
    h.push('<div class="inline-row" style="gap:4px;margin-top:4px">');
    h.push('<button type="button" class="ibtn" id="yl-selectslab" style="flex:1">▣ 选择生板</button>');
    h.push('<button type="button" class="ibtn" id="yl-manualslab" style="flex:1">⬠ 手动添板</button>');
    h.push('</div>');
    h.push('<div class="inline-row" style="gap:4px;margin-top:4px">');
    h.push('<button type="button" class="ibtn" id="yl-autoslab" style="flex:1" title="清空全楼各标准层旧板并按默认参数重新识别全部闭合区域生板（Ctrl+Z 可撤销）">🔄 全楼重新生板</button>');
    h.push('</div>');
    h.push('</div>');

    h.push('</div>');
    return h.join("");
  }

  function renderSingleItemInspectorHTML(proj, sf, sel) {
    var h = [];
    if (sel.kind === "node") {
      var nd = sf.nodes.filter(function (n) { return n.id === sel.id; })[0];
      if (!nd) { return ""; }
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">节点属性 · ' + esc(nd.id) + ' (' + esc(sf.name) + ')</div>');
      h.push('<div class="grid2">');
      h.push('<label>X (m)<input type="number" step="0.1" id="yp-nd-x" value="' + nd.x + '"></label>');
      h.push('<label>Y (m)<input type="number" step="0.1" id="yp-nd-y" value="' + nd.y + '"></label>');
      h.push('<label>顶高差 dzTop(m)<input type="number" step="0.1" id="yp-nd-dzt" value="' + num(nd.dzTop, 0) + '"></label>');
      h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
      h.push('<button type="button" class="ibtn pri" id="yp-apply-nd" style="flex:1">应用节点坐标</button>');
      h.push('<button type="button" class="ibtn" id="yp-del-nd" style="color:#ef4444;border-color:rgba(239,68,68,0.35)">✕ 删除</button>');
      h.push('</div></div>');
      return h.join("");
    }
    if (sel.kind === "axis") {
      var ax = (proj.axisLines || []).filter(function (a) { return a.id === sel.id; })[0];
      if (!ax) { return ""; }
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">辅助轴线 · ' + esc(ax.id) + '</div>');
      h.push('<div class="grid2">');
      h.push('<label>轴号<input type="text" id="yp-ax-lbl" value="' + esc(ax.label || ax.id) + '"></label>');
      h.push('<label>类型<input type="text" value="辅助轴线" disabled></label>');
      h.push('<label>X1<input type="number" step="0.5" id="yp-ax-x1" value="' + ax.x1 + '"></label>');
      h.push('<label>Y1<input type="number" step="0.5" id="yp-ax-y1" value="' + ax.y1 + '"></label>');
      h.push('<label>X2<input type="number" step="0.5" id="yp-ax-x2" value="' + ax.x2 + '"></label>');
      h.push('<label>Y2<input type="number" step="0.5" id="yp-ax-y2" value="' + ax.y2 + '"></label>');
      h.push('</div><button type="button" class="ibtn pri" id="yp-apply-ax" style="width:100%;margin-top:5px">应用轴线修改</button></div>');
      return h.join("");
    }
    if (sel.kind === "col") {
      var col = sf.columns.filter(function (c) { return c.id === sel.id; })[0];
      if (!col) { return ""; }
      var colStories = (proj.storyAssembly || []).filter(function (s) { return s.stdFloorId === sf.id; });
      var repSt = colStories.filter(function (s) { return s.id === proj.activeStoryId; })[0] || colStories[0] || null;
      var bcOvKey = repSt ? ("story:" + repSt.id + ":" + col.nodeId + ":bot") : null;
      var curOv = (bcOvKey && proj.nodeBcOverrides && Object.prototype.hasOwnProperty.call(proj.nodeBcOverrides, bcOvKey))
        ? proj.nodeBcOverrides[bcOvKey] : null;
      var bcVal = "auto";
      if (curOv) {
        var a6 = curOv.ux && curOv.uy && curOv.uz && curOv.rx && curOv.ry && curOv.rz;
        var p3 = curOv.ux && curOv.uy && curOv.uz && !curOv.rx && !curOv.ry && !curOv.rz;
        var any = curOv.ux || curOv.uy || curOv.uz || curOv.rx || curOv.ry || curOv.rz;
        bcVal = a6 ? "fixed3d" : (p3 ? "pin3d" : (!any ? "free" : "custom"));
      }
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">柱属性 · ' + esc(col.id) + ' (' + esc(sf.name) + ')</div>');
      h.push(yjkCompactSecHTML("yp-col", col.sec || ui.defaults.colSec, { label: "截面" }));
      h.push('<div class="grid2" style="margin-top:4px">');
      h.push('<label>材料<select id="yp-mat">' + matOptionsHTML(col.mat && col.mat.label) + '</select></label>');
      h.push('<label>顶高差 dzTop<input type="number" step="0.1" id="yp-col-dzt" value="' + num(col.dzTop, 0) + '"></label>');
      h.push('<label>偏心 eccX(m)<input type="number" step="0.05" id="yp-col-ex" value="' + num(col.eccX, 0) + '"></label>');
      h.push('<label>偏心 eccY(m)<input type="number" step="0.05" id="yp-col-ey" value="' + num(col.eccY, 0) + '"></label>');
      h.push('</div>');
      if (repSt) {
        h.push('<div class="inline-row" style="margin-top:4px"><span class="row-lab" title="仅作用于自然层 ' + esc(repSt.name) + '">' + esc(repSt.name) + '柱底支座</span>');
        h.push('<select id="yp-col-bc" data-bckey="' + esc(bcOvKey) + '" style="flex:1">' +
          '<option value="auto"' + (bcVal === "auto" ? " selected" : "") + '>自动判定（默认）</option>' +
          '<option value="fixed3d"' + (bcVal === "fixed3d" ? " selected" : "") + '>3D固定 (6DOF)</option>' +
          '<option value="pin3d"' + (bcVal === "pin3d" ? " selected" : "") + '>3D铰支 (UxUyUz)</option>' +
          '<option value="free"' + (bcVal === "free" ? " selected" : "") + '>自由（取消支座）</option>' +
          (bcVal === "custom" ? '<option value="custom" selected>自定义 (6DOF)</option>' : '') +
          '</select></div>');
      }
      h.push('<div class="inline-row" style="margin-top:4px;gap:10px">');
      h.push('<label class="chk"><input type="checkbox" id="yp-col-rb"' + (col.releaseBot ? " checked" : "") + '> 底端铰接</label>');
      h.push('<label class="chk"><input type="checkbox" id="yp-col-rt"' + (col.releaseTop ? " checked" : "") + '> 顶端铰接</label>');
      h.push('</div><button type="button" class="ibtn pri" id="yp-apply-col" style="width:100%;margin-top:5px">应用修改</button></div>');
      return h.join("");
    }
    if (sel.kind === "beam") {
      var bm = sf.beams.filter(function (b) { return b.id === sel.id; })[0];
      if (!bm) { return ""; }
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">梁属性 · ' + esc(bm.id) + ' (' + esc(sf.name) + ')</div>');
      h.push(yjkCompactSecHTML("yp-bm", bm.sec || ui.defaults.beamSec, { label: "截面" }));
      h.push('<label class="mui-row-lab" style="margin-top:4px">材料<select id="yp-mat">' + matOptionsHTML(bm.mat && bm.mat.label) + '</select></label>');
      h.push('<div class="inline-row" style="margin-top:4px;gap:4px;align-items:center">' +
        '<span style="font-size:10.5px;color:var(--tx-2);white-space:nowrap">偏轴(m)</span>' +
        '<input type="number" step="0.05" id="yp-bm-off" value="' + num(bm.offset, 0) + '" style="width:58px;height:22px;font-size:11px" title="梁中心线相对轴线垂直偏移（正左负右）">' +
        '<button type="button" class="yjk-pill yp-bm-align" data-al="left" title="左齐柱边">左齐</button>' +
        '<button type="button" class="yjk-pill yp-bm-align" data-al="mid" title="居中">中</button>' +
        '<button type="button" class="yjk-pill yp-bm-align" data-al="right" title="右齐柱边">右齐</button>' +
        '</div>');
      h.push('<div class="inline-row" style="margin-top:4px;gap:10px">');
      h.push('<label class="chk"><input type="checkbox" id="yp-bm-ra"' + (bm.releaseA ? " checked" : "") + '> A端铰接</label>');
      h.push('<label class="chk"><input type="checkbox" id="yp-bm-rb"' + (bm.releaseB ? " checked" : "") + '> B端铰接</label>');
      h.push('</div><button type="button" class="ibtn pri" id="yp-apply-bm" style="width:100%;margin-top:5px">应用修改</button>');
      h.push('<div class="inline-row" style="margin-top:5px;gap:4px">');
      h.push('<span style="font-size:11px;color:var(--tx-2);white-space:nowrap">等分插点</span>');
      h.push('<input type="number" min="2" max="12" id="yp-bm-nsub" value="2" style="width:48px;height:22px;font-size:11px">');
      h.push('<button type="button" class="ibtn" id="yp-bm-subdiv" style="flex:1">⚡ 等分打断梁</button>');
      h.push('<button type="button" class="ibtn" id="yp-bm-split-at" title="输入距A端距离(@1.5)或比例(0.5)在指定位置插点打断">✂ 按点打断</button>');
      h.push('</div></div>');
      return h.join("");
    }
    if (sel.kind === "wall") {
      var wl = sf.walls.filter(function (w) { return w.id === sel.id; })[0];
      if (!wl) { return ""; }
      var ops = wl.openings || [];
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">剪力墙与开洞连梁 · ' + esc(wl.id) + '</div>');
      h.push('<div class="grid2">');
      h.push('<label>墙厚 t (m)<input type="number" step="0.05" id="yp-wl-t" value="' + num(wl.t, 0.25) + '"></label>');
      h.push('<label>材料<select id="yp-mat">' + matOptionsHTML(wl.mat && wl.mat.label) + '</select></label>');
      h.push('<label style="grid-column:1/-1" title="局部墙元细分最大控制边长(m)；0=沿用总信息「墙元细分最大控制边长」">墙元细分尺寸 (m, 0=总信息)<input type="number" step="0.1" min="0" max="20" id="yp-wl-hmax" value="' + num(wl.meshHmax, 0) + '"></label>');
      h.push('</div>');
      if (ops.length) {
        h.push('<div style="margin-top:5px;font-size:10.5px;color:var(--tx-2)">已开洞口 (' + ops.length + '，自动生成连梁)：</div>');
        ops.forEach(function (op, oi) {
          h.push('<div class="inline-row" style="justify-content:space-between;margin-top:2px;font-size:10.5px">' +
            '<span>' + esc(op.id) + ': 宽' + op.width + '×高' + op.height + 'm (左' + op.xOff + '/台' + op.zBot + ')</span>' +
            '<button type="button" class="ibtn del yp-del-op" data-oi="' + oi + '" style="padding:0 5px">×</button></div>');
        });
      }
      h.push('<div class="grid2" style="margin-top:5px">');
      h.push('<label>洞宽(m)<input type="number" step="0.1" id="yp-op-w" value="1.8"></label>');
      h.push('<label>洞高(m)<input type="number" step="0.1" id="yp-op-h" value="2.2"></label>');
      h.push('<label>左距(m)<input type="number" step="0.1" id="yp-op-x" value="2.0"></label>');
      h.push('<label>窗台高(m)<input type="number" step="0.1" id="yp-op-z" value="0.0"></label>');
      h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
      h.push('<button type="button" class="ibtn" id="yp-add-op" style="flex:1">+ 开洞/连梁</button>');
      h.push('<button type="button" class="ibtn pri" id="yp-apply-wl" style="flex:1">应用</button>');
      h.push('</div></div>');
      return h.join("");
    }
    if (sel.kind === "brace") {
      var br = sf.braces.filter(function (b) { return b.id === sel.id; })[0];
      if (!br) { return ""; }
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">层内斜撑 · ' + esc(br.id) + '</div>');
      h.push(yjkCompactSecHTML("yp-br", br.sec || ui.defaults.braceSec, { label: "截面" }));
      h.push('<label class="mui-row-lab" style="margin-top:4px">材料<select id="yp-mat">' + matOptionsHTML(br.mat && br.mat.label) + '</select></label>');
      h.push('<button type="button" class="ibtn pri" id="yp-apply-br" style="width:100%;margin-top:5px">应用修改</button></div>');
      return h.join("");
    }
    if (sel.kind === "slab") {
      var sl = sf.slabs.filter(function (s) { return s.id === sel.id; })[0];
      if (!sl) { return ""; }
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">楼板属性 · ' + esc(sl.id) + '</div>');
      h.push('<div class="grid2">');
      h.push('<label>板厚 t (m)<input type="number" step="0.01" id="yp-sl-t" value="' + num(sl.t, 0.12) + '"></label>');
      h.push('<label>导荷/计算模式<select id="yp-sl-mode">' +
        '<option value="twoWay"' + (sl.loadMode === "twoWay" ? " selected" : "") + '>双向板 45° 导荷</option>' +
        '<option value="oneWayX"' + (sl.loadMode === "oneWayX" ? " selected" : "") + '>单向板 (沿X跨)</option>' +
        '<option value="oneWayY"' + (sl.loadMode === "oneWayY" ? " selected" : "") + '>单向板 (沿Y跨)</option>' +
        '<option value="femShell"' + (sl.loadMode === "femShell" ? " selected" : "") + '>有限元壳板 (shell)</option>' +
        '</select></label>');
      h.push('<label style="grid-column:1/-1" title="有限元壳板局部细分最大控制边长(m)；0=沿用总信息「弹性板细分最大控制边长」">壳板细分尺寸 (m, 0=总信息)<input type="number" step="0.1" min="0" max="20" id="yp-sl-hmax" value="' + num(sl.meshHmax, 0) + '"></label>');
      h.push('</div>');
      h.push('<div class="inline-row" style="margin-top:4px;gap:10px">' +
        '<label class="chk" style="font-size:10.5px"><input type="checkbox" id="yp-sl-open"' + (sl.isOpening ? ' checked' : '') + '> 板洞(不导荷)</label>' +
        '<label class="chk" style="font-size:10.5px"><input type="checkbox" id="yp-sl-cant"' + (sl.isCantilever ? ' checked' : '') + '> 悬挑板</label>' +
        '</div>');
      h.push('<div class="yjk-ctx-sub" style="margin-top:4px">楼面恒/活载请在顶栏「荷载」页统一编辑。</div>');
      h.push('<button type="button" class="ibtn pri" id="yp-apply-sl" style="width:100%;margin-top:5px">应用修改</button></div>');
      return h.join("");
    }
    return "";
  }

  function renderBeamSlabTransferHTML(sf, bm) {
    if (!sf || !bm || !global.FrameYJK || typeof FrameYJK.computeStdFloorSlabTransfer !== "function") { return ""; }
    var xferMap = FrameYJK.computeStdFloorSlabTransfer(sf, { proj: getProj() });
    var tr = xferMap && xferMap[bm.id];
    var modeMap = { twoWay: "双向45°", oneWayX: "单向X", oneWayY: "单向Y", femShell: "壳板" };
    var out = [];
    out.push('<div class="yjk-slab-xfer" style="margin-top:6px;padding:5px 7px;border-radius:4px;border:1px solid var(--bd-hair);background:var(--bg-sub,rgba(148,163,184,0.08));font-size:10.5px;line-height:1.45">');
    if (tr && tr.items && tr.items.length) {
      out.push('<div style="font-weight:600;color:var(--tx-1);margin-bottom:2px">楼板导荷明细（' + tr.items.length + ' 块板 → 本梁）</div>');
      tr.items.forEach(function (it) {
        var mLbl = modeMap[it.mode] || it.mode;
        out.push('<div style="color:var(--tx-2)">• 板 <b>' + esc(it.slabId) + '</b>(' + mLbl + ')：恒峰 <b>' + it.peakD.toFixed(1) + '</b> kN/m (' + it.totalD.toFixed(1) + 'kN) · 活峰 <b>' + it.peakL.toFixed(1) + '</b> kN/m (' + it.totalL.toFixed(1) + 'kN)</div>');
      });
      out.push('<div style="margin-top:3px;padding-top:3px;border-top:1px dashed var(--bd-hair);color:var(--tx-1)">导荷合计：恒 <b>' + tr.totalD.toFixed(1) + ' kN</b>(叠加峰 ' + tr.peakD.toFixed(1) + ' kN/m) · 活 <b>' + tr.totalL.toFixed(1) + ' kN</b>(叠加峰 ' + tr.peakL.toFixed(1) + ' kN/m)</div>');
    } else if (tr && tr.femShellSlabs && tr.femShellSlabs.length) {
      out.push('<div style="color:var(--tx-2)">相邻楼板 <b>' + esc(tr.femShellSlabs.join("、")) + '</b> 为有限元壳板（由壳单元直接传力，不转化为梁线荷载）。</div>');
    } else {
      out.push('<div style="color:var(--tx-2)">楼板导荷：无（仅承受梁自身附加荷载）</div>');
    }
    out.push('</div>');
    return out.join("");
  }

  function computeSelectionBBox(proj, sf, sel) {
    var xs = [], ys = [];
    var nMap = {};
    if (sf) { (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; }); }
    function addN(id) { var n = nMap[id]; if (n) { xs.push(n.x); ys.push(n.y); } }
    (sel.axes || []).forEach(function (id) {
      var a = (proj && proj.axisLines || []).filter(function (x) { return x.id === id; })[0];
      if (a) { xs.push(a.x1, a.x2); ys.push(a.y1, a.y2); }
    });
    (sel.nodes || []).forEach(addN);
    (sel.cols || []).forEach(function (id) {
      var c = sf && sf.columns.filter(function (x) { return x.id === id; })[0];
      if (c) { addN(c.nodeId); }
    });
    (sel.beams || []).forEach(function (id) {
      var b = sf && sf.beams.filter(function (x) { return x.id === id; })[0];
      if (b) { addN(b.a); addN(b.b); }
    });
    (sel.walls || []).forEach(function (id) {
      var w = sf && sf.walls.filter(function (x) { return x.id === id; })[0];
      if (w) { addN(w.a); addN(w.b); }
    });
    (sel.braces || []).forEach(function (id) {
      var br = sf && sf.braces.filter(function (x) { return x.id === id; })[0];
      if (br) { if (br.a) { addN(br.a.nodeId); } if (br.b) { addN(br.b.nodeId); } }
    });
    (sel.slabs || []).forEach(function (id) {
      var sl = sf && sf.slabs.filter(function (x) { return x.id === id; })[0];
      if (sl) { (sl.nodeIds || []).forEach(addN); }
    });
    if (!xs.length) { return null; }
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    return { minX: minX, maxX: maxX, minY: minY, maxY: maxY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  }

  function matOptionsHTML(cur, allowMixed) {
    if (global.FrameModelUI && typeof global.FrameModelUI.matOptionsHTML === "function") {
      global.FrameModelUI.ensureLibraries();
      return global.FrameModelUI.matOptionsHTML(cur || (allowMixed ? "__mixed__" : "C30"), !!allowMixed);
    }
    var list = ["C25", "C30", "C35", "C40", "C45", "C50", "Q235", "Q345", "Q355", "AL6061"];
    var pre = allowMixed ? ('<option value="__mixed__"' + (cur === "__mixed__" ? " selected" : "") + '>（混合·不变）</option>') : "";
    return pre + list.map(function (k) {
      return '<option value="' + k + '"' + (cur === k ? " selected" : "") + '>' + k + '</option>';
    }).join("");
  }

  function parseBxH(str, fbB, fbH) {
    var m = String(str || "").match(/([\d.]+)\s*[xX×,*]\s*([\d.]+)/);
    if (!m) { return { b: fbB, h: fbH }; }
    return { b: Math.max(0.05, num(m[1], fbB)), h: Math.max(0.05, num(m[2], fbH)) };
  }

  function openRenameStdFloorModal(sfId) {
    var proj = getProj();
    var sf = proj && FrameYJK.stdFloorById(proj, sfId);
    if (!sf) { return; }
    var body =
      '<div class="grid2" style="gap:10px">' +
      '<label>标准层名称<input type="text" id="yrn-name" value="' + esc(sf.name) + '"></label>' +
      '<label>默认层高 (m)<input type="number" step="0.1" min="0.5" id="yrn-h" value="' + num(sf.defaultHeight, 3.6) + '"></label>' +
      '</div>';
    var foot = '<button type="button" class="ibtn" data-mclose="1">取消</button><button type="button" class="ibtn solid" id="yrn-ok">✓ 保存修改</button>';
    var mask = ensureModal("yjkRenameSfModal", "编辑标准层 · " + sf.id, body, foot, 400);
    mask.querySelector("#yrn-ok").addEventListener("click", function () {
      pushUndo();
      FrameYJK.renameStdFloor(proj, sfId, mask.querySelector("#yrn-name").value, num(mask.querySelector("#yrn-h").value, sf.defaultHeight));
      ui.lastSummaryMsg = "已更新标准层「" + sf.name + "」。";
      mask.remove();
      recompileAndSync();
    });
  }

  function openDeleteStdFloorModal(sfId) {
    var proj = getProj();
    var sf = proj && FrameYJK.stdFloorById(proj, sfId);
    if (!sf) { return; }
    if ((proj.stdFloors || []).length <= 1) {
      ui.lastSummaryMsg = "至少需保留 1 个标准层，无法删除。";
      renderManagerPanel();
      return;
    }
    var using = (proj.storyAssembly || []).filter(function (st) { return st.stdFloorId === sfId; });
    if (!using.length) {
      pushUndo();
      var res0 = FrameYJK.deleteStdFloor(proj, sfId, { mode: "reassign" });
      if (res0 && res0.ok) {
        clearSelSet();
        ui.lastSummaryMsg = "已删除未组装标准层「" + sf.name + "」。";
        recompileAndSync();
      }
      return;
    }
    var others = proj.stdFloors.filter(function (s) { return s.id !== sfId; });
    var optHtml = others.map(function (o) {
      return '<option value="' + esc(o.id) + '">' + esc(o.name) + ' (' + o.id + ')</option>';
    }).join("");
    var canDropStories = using.length < (proj.storyAssembly || []).length;
    var body =
      '<div style="font-size:12.5px;line-height:1.6">' +
      '<p style="margin:0 0 8px">标准层 <b>' + esc(sf.name) + '</b> 正被 <b>' + using.length + '</b> 个自然层引用（' +
      esc(using.map(function (s) { return s.name; }).join(", ")) + '）。请选择处理方式：</p>' +
      '<label class="yjk-choice-card" style="display:block;cursor:pointer">' +
      '<input type="radio" name="ydel-mode" value="reassign" checked> <b>改由其他标准层接管（推荐）</b>' +
      '<div style="margin-top:5px">目标标准层：<select id="ydel-target">' + optHtml + '</select></div></label>' +
      '<label class="yjk-choice-card" style="display:block;cursor:pointer' + (canDropStories ? '' : ';opacity:.45') + '">' +
      '<input type="radio" name="ydel-mode" value="removeStories"' + (canDropStories ? '' : ' disabled') + '> <b>连同删除这 ' + using.length + ' 个自然层</b>' +
      '<div style="font-size:11px;color:var(--tx-2)">' + (canDropStories ? '引用这些楼层的空间层锚定将自动转为固定空间节点，零丢失。' : '全部自然层均引用此标准层，请改选“改由其他标准层接管”。') + '</div></label>' +
      '</div>';
    var foot = '<button type="button" class="ibtn" data-mclose="1">取消</button><button type="button" class="ibtn del" id="ydel-ok">确认删除标准层</button>';
    var mask = ensureModal("yjkDelSfModal", "删除标准层 · " + sf.name, body, foot, 460);
    mask.querySelector("#ydel-ok").addEventListener("click", function () {
      var modeEl = mask.querySelector('input[name="ydel-mode"]:checked');
      var mode = modeEl ? modeEl.value : "reassign";
      var targetId = mask.querySelector("#ydel-target") ? mask.querySelector("#ydel-target").value : others[0].id;
      pushUndo();
      var res = FrameYJK.deleteStdFloor(proj, sfId, { mode: mode, targetStdFloorId: targetId });
      mask.remove();
      if (res && res.ok) {
        clearSelSet();
        ui.lastSummaryMsg = "已删除标准层「" + sf.name + "」" + (res.removedStories ? ("，并移除 " + res.removedStories + " 个关联自然层。") : "，关联自然层已重新指向。");
        recompileAndSync();
      } else {
        ui.lastSummaryMsg = (res && res.reason) || "删除标准层失败。";
        renderManagerPanel();
      }
    });
  }

  function bindManagerEvents() {
    var proj = getProj();
    if (!proj) { return; }

    // 0) 支座层（基础平面）切换
    var supFloorEl = document.querySelector("#yjkManagerCard .yjk-floor-item[data-ysupport]");
    if (supFloorEl) {
      supFloorEl.addEventListener("click", function () {
        setViewTarget("support", "support");
      });
    }
    // 1) 标准层行切换与行内操作
    var sfItems = document.querySelectorAll("#yjkManagerCard .yjk-floor-item[data-ysf]");
    for (var i = 0; i < sfItems.length; i++) {
      sfItems[i].addEventListener("click", function () {
        setViewTarget("std", this.getAttribute("data-ysf"));
      });
    }
    var bSortSf = $("yjk-sort-sf-elev");
    if (bSortSf) {
      bSortSf.addEventListener("click", function () {
        if (!FrameYJK.sortStdFloorsByElevation) { return; }
        pushUndo();
        var changed = FrameYJK.sortStdFloorsByElevation(proj);
        ui.lastSummaryMsg = changed ? "已按组装表标高从低到高重排标准层顺序。" : "标准层已处于标高顺序，无需调整。";
        renderManagerPanel();
        if (host && host.updateSliceNav) { host.updateSliceNav(); }
        if (host) { host.draw(); }
      });
    }
    var dragSfId = null;
    document.querySelectorAll("#yjkManagerCard .yjk-floor-item[data-ysf]").forEach(function (el) {
      el.addEventListener("dragstart", function (ev) {
        dragSfId = this.getAttribute("data-ysf");
        if (ev.dataTransfer) { ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", dragSfId || ""); }
        this.style.opacity = "0.55";
      });
      el.addEventListener("dragend", function () {
        dragSfId = null;
        this.style.opacity = "";
        document.querySelectorAll("#yjkManagerCard .yjk-floor-item[data-ysf]").forEach(function (r) { r.style.outline = ""; });
      });
      el.addEventListener("dragover", function (ev) {
        if (!dragSfId || dragSfId === this.getAttribute("data-ysf")) { return; }
        ev.preventDefault();
        if (ev.dataTransfer) { ev.dataTransfer.dropEffect = "move"; }
        this.style.outline = "1px dashed var(--accent)";
      });
      el.addEventListener("dragleave", function () {
        this.style.outline = "";
      });
      el.addEventListener("drop", function (ev) {
        ev.preventDefault();
        this.style.outline = "";
        var toId = this.getAttribute("data-ysf");
        if (dragSfId && toId && dragSfId !== toId && FrameYJK.reorderStdFloor) {
          pushUndo();
          if (FrameYJK.reorderStdFloor(proj, dragSfId, toId)) {
            ui.lastSummaryMsg = "已调整标准层显示与翻层顺序。";
            renderManagerPanel();
            if (host && host.updateSliceNav) { host.updateSliceNav(); }
            if (host) { host.draw(); }
          }
        }
        dragSfId = null;
      });
    });
    document.querySelectorAll("#yjkManagerCard .yjk-sf-up").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (!FrameYJK.moveStdFloor) { return; }
        pushUndo();
        if (FrameYJK.moveStdFloor(proj, this.getAttribute("data-sfid"), -1)) {
          renderManagerPanel();
          if (host && host.updateSliceNav) { host.updateSliceNav(); }
          if (host) { host.draw(); }
        }
      });
    });
    document.querySelectorAll("#yjkManagerCard .yjk-sf-dn").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (!FrameYJK.moveStdFloor) { return; }
        pushUndo();
        if (FrameYJK.moveStdFloor(proj, this.getAttribute("data-sfid"), 1)) {
          renderManagerPanel();
          if (host && host.updateSliceNav) { host.updateSliceNav(); }
          if (host) { host.draw(); }
        }
      });
    });
    document.querySelectorAll("#yjkManagerCard .yjk-sf-ren").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        openRenameStdFloorModal(this.getAttribute("data-sfid"));
      });
    });
    document.querySelectorAll("#yjkManagerCard .yjk-sf-dup").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        pushUndo();
        var cp = FrameYJK.cloneStdFloor(proj, this.getAttribute("data-sfid"));
        if (cp) { setViewTarget("std", cp.id); ui.lastSummaryMsg = "已复制标准层「" + cp.name + "」。"; recompileAndSync(); }
      });
    });
    document.querySelectorAll("#yjkManagerCard .yjk-sf-clr").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var sf = FrameYJK.stdFloorById(proj, this.getAttribute("data-sfid"));
        if (!sf) { return; }
        pushUndo();
        FrameYJK.clearStdFloor(sf, true, proj);
        clearSelSet();
        ui.lastSummaryMsg = "已清空「" + sf.name + "」全部构件（保留节点，Ctrl+Z 可撤销）。";
        recompileAndSync();
      });
    });
    document.querySelectorAll("#yjkManagerCard .yjk-sf-del").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        openDeleteStdFloorModal(this.getAttribute("data-sfid"));
      });
    });

    // 2) 空间层管理与实体列表
    var spItem = document.querySelector("#yjkManagerCard .yjk-floor-item[data-yspace]");
    if (spItem) {
      spItem.addEventListener("click", function (ev) {
        if (ev.target && (ev.target.id === "yjk-toggle-space" || ev.target.id === "yjk-clear-space")) { return; }
        setViewTarget("space", "space");
      });
    }
    var tglSp = $("yjk-toggle-space");
    if (tglSp) {
      tglSp.addEventListener("click", function (ev) {
        ev.stopPropagation();
        proj.spaceLayer.visible = !(proj.spaceLayer.visible !== false);
        recompileAndSync();
      });
    }
    var clrSp = $("yjk-clear-space");
    if (clrSp) {
      clrSp.addEventListener("click", function (ev) {
        ev.stopPropagation();
        pushUndo();
        FrameYJK.clearSpaceLayer(proj);
        ui.selSpace = null;
        ui.lastSummaryMsg = "已清空空间层全部节点、杆件与面（Ctrl+Z 可撤销）。";
        recompileAndSync();
      });
    }
    document.querySelectorAll("#yjkManagerCard .ysp-tab").forEach(function (btn) {
      btn.addEventListener("click", function () {
        ui.spaceSubTab = this.getAttribute("data-sptab") || "nodes";
        renderManagerPanel();
      });
    });
    document.querySelectorAll("#yjkManagerCard .yjk-ent-row[data-spkind]").forEach(function (row) {
      row.addEventListener("click", function (ev) {
        if (ev.target && ev.target.classList && ev.target.classList.contains("ysp-del-ent")) { return; }
        var spk = this.getAttribute("data-spkind"), spid = this.getAttribute("data-spid");
        if (ev && (ev.shiftKey || ev.ctrlKey || ev.metaKey)) { toggleSpaceSel(spk, spid); }
        else { setSpaceSelSingle(spk, spid); }
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    });
    document.querySelectorAll("#yjkManagerCard .ysp-del-ent").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var k = this.getAttribute("data-spkind"), id = this.getAttribute("data-spid");
        pushUndo();
        if (k === "node") { FrameYJK.deleteSpaceNode(proj, id); }
        else if (k === "member") { FrameYJK.deleteSpaceMember(proj, id); }
        else if (k === "area") { FrameYJK.deleteSpaceArea(proj, id); }
        var sk = spKeyForKind(k);
        if (sk && ui.selSpaceSet && ui.selSpaceSet[sk]) {
          ui.selSpaceSet[sk] = ui.selSpaceSet[sk].filter(function (x) { return x !== id; });
        }
        syncLegacySpaceSel();
        ui.lastSummaryMsg = "已删除空间层对象 " + id + "。";
        recompileAndSync();
      });
    });
    var bSpSaveNd = $("ysp-save-nd");
    if (bSpSaveNd) {
      bSpSaveNd.addEventListener("click", function () {
        var nids = spaceSelIds("node");
        if (!nids.length) { return; }
        var rawX = String($("ysp-ed-x").value || "").trim();
        var rawY = String($("ysp-ed-y").value || "").trim();
        var rawZ = String($("ysp-ed-z").value || "").trim();
        var patch = {};
        if (rawX !== "" && isFinite(parseFloat(rawX))) { patch.x = parseFloat(rawX); }
        if (rawY !== "" && isFinite(parseFloat(rawY))) { patch.y = parseFloat(rawY); }
        if (rawZ !== "" && isFinite(parseFloat(rawZ))) { patch.z = parseFloat(rawZ); }
        if (!Object.keys(patch).length) { return; }
        pushUndo();
        nids.forEach(function (nid) { FrameYJK.updateSpaceNode(proj, nid, patch); });
        recompileAndSync();
      });
    }
    var bSpMv = $("ysp-mv-nd");
    if (bSpMv) {
      bSpMv.addEventListener("click", function () {
        var nids = spaceSelIds("node");
        if (!nids.length) { return; }
        ui.xform.dx = num($("ysp-dx").value, 0); ui.xform.dy = num($("ysp-dy").value, 0); ui.xform.dz = num($("ysp-dz").value, 0);
        pushUndo();
        FrameYJK.transformSpaceNodes(proj, nids, ui.xform.dx, ui.xform.dy, ui.xform.dz, false, 1);
        recompileAndSync();
      });
    }
    var bSpCp = $("ysp-cp-nd");
    if (bSpCp) {
      bSpCp.addEventListener("click", function () {
        var nids = spaceSelIds("node");
        if (!nids.length) { return; }
        ui.xform.dx = num($("ysp-dx").value, 0); ui.xform.dy = num($("ysp-dy").value, 0); ui.xform.dz = num($("ysp-dz").value, 0);
        ui.xform.count = Math.max(1, parseInt($("ysp-cnt").value, 10) || 1);
        pushUndo();
        var ids = FrameYJK.transformSpaceNodes(proj, nids, ui.xform.dx, ui.xform.dy, ui.xform.dz, true, ui.xform.count);
        if (ids.length) {
          ui.selSpaceSet = emptySpaceSelSet();
          ui.selSpaceSet.nodes = ids.slice();
          syncLegacySpaceSel();
        }
        ui.lastSummaryMsg = "已 3D 拷贝生成 " + ids.length + " 个空间节点。";
        recompileAndSync();
      });
    }
    if ($("yjk-exit-create")) {
      $("yjk-exit-create").addEventListener("click", function () { setTool("select"); });
    }
    var bSecRepProp = $("yp-btn-secreplace");
    if (bSecRepProp) {
      bSecRepProp.addEventListener("click", function () { openSectionReplaceModal(); });
    }
    function autoSyncSteelMat(sec, selId, syncDefault) {
      if (!sec || (sec.type !== "I" && sec.type !== "box" && sec.type !== "pipe")) { return; }
      var sel = $(selId);
      if (!sel) { return; }
      if (/(?:^|[^A-Z0-9])C\d{2}|混凝土/i.test(String(sel.value || ""))) {
        var targetMat = Array.prototype.some.call(sel.options || [], function (o) { return o.value === "Q355"; }) ? "Q355" : "Q345";
        sel.value = targetMat;
        if (syncDefault) { ui.defaults.matKey = targetMat; }
      }
    }
    if (global.FrameModelUI && typeof global.FrameModelUI.bindCompactSecEvents === "function") {
      if ($("yd-col-sec")) {
        global.FrameModelUI.bindCompactSecEvents("yd-col", {
          onChange: function (sec) {
            ui.defaults.colSec = cloneSecObj(sec, 0.5, 0.5);
            if (sec.type === "rect") { ui.defaults.colB = sec.b; ui.defaults.colH = sec.h; }
            autoSyncSteelMat(sec, "yd-mat", true);
          }
        });
      }
      if ($("yd-beam-sec")) {
        global.FrameModelUI.bindCompactSecEvents("yd-beam", {
          onChange: function (sec) {
            ui.defaults.beamSec = cloneSecObj(sec, 0.3, 0.6);
            if (sec.type === "rect") { ui.defaults.beamB = sec.b; ui.defaults.beamH = sec.h; }
            autoSyncSteelMat(sec, "yd-mat", true);
          }
        });
      }
      if ($("yd-brace-sec")) {
        global.FrameModelUI.bindCompactSecEvents("yd-brace", {
          onChange: function (sec) {
            ui.defaults.braceSec = cloneSecObj(sec, 0.2, 0.3);
            autoSyncSteelMat(sec, "yd-mat", true);
          }
        });
      }
      if ($("yd-spmem-sec")) {
        global.FrameModelUI.bindCompactSecEvents("yd-spmem", {
          onChange: function (sec) {
            ui.defaults.spaceSec = cloneSecObj(sec, 0.14, 0.14);
            autoSyncSteelMat(sec, "yd-mat", false);
          }
        });
      }
      ui._secTouched = {};
      if ($("yp-col-sec")) { global.FrameModelUI.bindCompactSecEvents("yp-col", { onChange: function (sec) { ui._secTouched["yp-col"] = true; autoSyncSteelMat(sec, "yp-mat", false); } }); }
      if ($("yp-bm-sec")) { global.FrameModelUI.bindCompactSecEvents("yp-bm", { onChange: function (sec) { ui._secTouched["yp-bm"] = true; autoSyncSteelMat(sec, "yp-mat", false); } }); }
      if ($("yp-br-sec")) { global.FrameModelUI.bindCompactSecEvents("yp-br", { onChange: function (sec) { ui._secTouched["yp-br"] = true; autoSyncSteelMat(sec, "yp-mat", false); } }); }
      if ($("yp-bcol-sec")) { global.FrameModelUI.bindCompactSecEvents("yp-bcol", { onChange: function (sec) { ui._secTouched["yp-bcol"] = true; autoSyncSteelMat(sec, "yp-bmat", false); } }); }
      if ($("yp-bbm-sec")) { global.FrameModelUI.bindCompactSecEvents("yp-bbm", { onChange: function (sec) { ui._secTouched["yp-bbm"] = true; autoSyncSteelMat(sec, "yp-bmat", false); } }); }
      if ($("ysp-ed-sec")) { global.FrameModelUI.bindCompactSecEvents("ysp-ed", { onChange: function (sec) { ui._secTouched["ysp-ed"] = true; autoSyncSteelMat(sec, "ysp-ed-mat", false); } }); }
    }
    var bSpSaveMem = $("ysp-save-mem");
    if (bSpSaveMem) {
      bSpSaveMem.addEventListener("click", function () {
        var mids = spaceSelIds("member");
        if (!mids.length) { return; }
        var spSecSel = $("ysp-ed-sec");
        var spSecVal = spSecSel ? spSecSel.value : "";
        var shouldSec = !!$("ysp-ed-stype") && (spSecVal !== "__mixed__" || !!ui._secTouched["ysp-ed"]);
        var spSec = (shouldSec && global.FrameModelUI && global.FrameModelUI.readCompactSec) ? global.FrameModelUI.readCompactSec("ysp-ed") : null;
        var mv = $("ysp-ed-mat") ? $("ysp-ed-mat").value : "__mixed__";
        var kv = $("ysp-ed-kind") ? $("ysp-ed-kind").value : "__mixed__";
        pushUndo();
        mids.forEach(function (mid) {
          var patch = {};
          if (spSec) { patch.sec = cloneSecObj(spSec, 0.14, 0.14); }
          if (mv && mv !== "__mixed__") { patch.mat = matFromKey(mv); }
          if (kv && kv !== "__mixed__") { patch.kind = kv; }
          if (Object.keys(patch).length) { FrameYJK.updateSpaceMember(proj, mid, patch); }
        });
        recompileAndSync();
      });
    }
    var bSpDelSel = $("ysp-del-sel");
    if (bSpDelSel) {
      bSpDelSel.addEventListener("click", function () {
        if (!spaceSelCount()) { return; }
        pushUndo();
        spaceSelIds("area").forEach(function (id) { FrameYJK.deleteSpaceArea(proj, id); });
        spaceSelIds("member").forEach(function (id) { FrameYJK.deleteSpaceMember(proj, id); });
        spaceSelIds("node").forEach(function (id) { FrameYJK.deleteSpaceNode(proj, id); });
        clearSpaceSel();
        syncSpaceCompiledSelection(null);
        recompileAndSync();
      });
    }
    var bSpQuickAdd = $("ysp-quick-add");
    if (bSpQuickAdd) {
      bSpQuickAdd.addEventListener("click", function () {
        setViewTarget("space", "space");
        setTool("spaceNode");
      });
    }

    // 3) 楼层页全局操作
    var bAs = $("yjk-btn-assembly");
    if (bAs) { bAs.addEventListener("click", openAssemblyModal); }
    var bAddSf = $("yjk-add-sf");
    if (bAddSf) {
      bAddSf.addEventListener("click", function () {
        pushUndo();
        var sf = FrameYJK.addStdFloor(proj, { defaultHeight: 3.6 });
        setViewTarget("std", sf.id);
        recompileAndSync();
      });
    }
    function openAxisGridEditor() {
      ui.axisMode = "grid";
      ui.panelTab = "prop";
      setTool("axis");
    }
    var bWiz = $("yjk-grid-wiz");
    if (bWiz) { bWiz.addEventListener("click", openAxisGridEditor); }
    var bFill = $("yjk-fill-grid");
    if (bFill) {
      bFill.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        pushUndo();
        FrameYJK.populateStdFloorFromGrid(proj, sf.id, {
          mat: matFromKey(ui.defaults.matKey),
          colSec: cloneSecObj(ui.defaults.colSec, ui.defaults.colB, ui.defaults.colH),
          beamSec: cloneSecObj(ui.defaults.beamSec, ui.defaults.beamB, ui.defaults.beamH),
          slabT: ui.defaults.slabT, slabD: ui.defaults.slabD, slabL: ui.defaults.slabL, slabLoadMode: ui.defaults.slabMode
        });
        recompileAndSync();
      });
    }
    var bFree = $("yjk-to-free");
    if (bFree) { bFree.addEventListener("click", openBakeModal); }
    document.querySelectorAll("#yjkManagerCard button[data-ytool]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var t = this.getAttribute("data-ytool");
        setTool(ui.tool === t ? "select" : t);
      });
    });

    // 4) 布置页：辅助轴线与节点操作
    document.querySelectorAll("#yjkManagerCard .yax-mode").forEach(function (btn) {
      btn.addEventListener("click", function () {
        ui.axisMode = this.getAttribute("data-axm") || "twoPt";
        ui.pendingPt = null;
        updateStatusTip();
        renderManagerPanel();
      });
    });
    var axDists = $("yax-dists"), axCnt = $("yax-cnt"), axBoth = $("yax-both");
    if (axDists) { axDists.addEventListener("change", function () { ui.axisOffsetDists = this.value; }); }
    if (axCnt) { axCnt.addEventListener("change", function () { ui.axisOffsetCount = Math.max(1, parseInt(this.value, 10) || 1); }); }
    if (axBoth) { axBoth.addEventListener("change", function () { ui.axisOffsetBoth = !!this.checked; }); }
    var parseSpStr = function (s) {
      return String(s || "").split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v >= 0.2; });
    };
    var chkGridMv = $("yax-grid-move");
    if (chkGridMv) { chkGridMv.addEventListener("change", function () { ui.axisMoveMembers = !!this.checked; }); }
    var bGridApply = $("yax-grid-apply");
    if (bGridApply) {
      bGridApply.addEventListener("click", function () {
        var xsA = parseSpStr($("yax-grid-xs") ? $("yax-grid-xs").value : "");
        var ysA = parseSpStr($("yax-grid-ys") ? $("yax-grid-ys").value : "");
        if (!xsA.length || !ysA.length) {
          ui.lastSummaryMsg = "请输入有效的开间和进深序列（单位 m，逗号分隔，单跨 ≥ 0.2）。";
          renderManagerPanel();
          return;
        }
        pushUndo();
        var rG = FrameYJK.updateBaseGrid ? FrameYJK.updateBaseGrid(proj, xsA, ysA, { moveMembers: !!ui.axisMoveMembers }) : null;
        if (rG) {
          ui.lastSummaryMsg = "已更新基本轴网：开间[" + xsA.join(",") + "] · 进深[" + ysA.join(",") + "]" +
            (ui.axisMoveMembers ? ("（同步移动 " + rG.movedNodes + " 个节点）") : "（未移动构件）") + "。";
          renderManagerPanel();
          if (ui.axisMoveMembers) { recompileAndSync(); } else if (host) { host.draw(); }
        }
      });
    }
    var sgState = ui.axisSubGrid || (ui.axisSubGrid = { xs: "6, 6", ys: "6", ox: 0, oy: 0, angleDeg: 0, pickingOrigin: false });
    var sgXs = $("yax-sg-xs"), sgYs = $("yax-sg-ys"), sgOx = $("yax-sg-ox"), sgOy = $("yax-sg-oy"), sgAng = $("yax-sg-ang");
    if (sgXs) { sgXs.addEventListener("change", function () { sgState.xs = this.value; }); }
    if (sgYs) { sgYs.addEventListener("change", function () { sgState.ys = this.value; }); }
    if (sgOx) { sgOx.addEventListener("change", function () { sgState.ox = num(this.value, 0); }); }
    if (sgOy) { sgOy.addEventListener("change", function () { sgState.oy = num(this.value, 0); }); }
    if (sgAng) { sgAng.addEventListener("change", function () { sgState.angleDeg = num(this.value, 0); }); }
    var bSgPick = $("yax-sg-pick");
    if (bSgPick) {
      bSgPick.addEventListener("click", function () {
        if (sgXs) { sgState.xs = sgXs.value; }
        if (sgYs) { sgState.ys = sgYs.value; }
        if (sgOx) { sgState.ox = num(sgOx.value, 0); }
        if (sgOy) { sgState.oy = num(sgOy.value, 0); }
        if (sgAng) { sgState.angleDeg = num(sgAng.value, 0); }
        sgState.pickingOrigin = !sgState.pickingOrigin;
        ui.lastSummaryMsg = sgState.pickingOrigin ? "请在画布上点击附加轴网的插入点（自动捕捉轴网交点/节点）。" : "已取消点选插入点。";
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    }
    var bSgAdd = $("yax-sg-add");
    if (bSgAdd) {
      bSgAdd.addEventListener("click", function () {
        var xsS = parseSpStr(sgXs ? sgXs.value : sgState.xs);
        var ysS = parseSpStr(sgYs ? sgYs.value : sgState.ys);
        if (!xsS.length && !ysS.length) {
          ui.lastSummaryMsg = "请至少输入一个有效的开间或进深值（≥ 0.2m）。";
          renderManagerPanel();
          return;
        }
        var oxV = sgOx ? num(sgOx.value, 0) : num(sgState.ox, 0);
        var oyV = sgOy ? num(sgOy.value, 0) : num(sgState.oy, 0);
        var angV = sgAng ? num(sgAng.value, 0) : num(sgState.angleDeg, 0);
        sgState.xs = xsS.join(", "); sgState.ys = ysS.join(", "); sgState.ox = oxV; sgState.oy = oyV; sgState.angleDeg = angV; sgState.pickingOrigin = false;
        pushUndo();
        var sgNew = FrameYJK.addSubGrid ? FrameYJK.addSubGrid(proj, { xSpacings: xsS, ySpacings: ysS, ox: oxV, oy: oyV, angleDeg: angV }) : null;
        if (sgNew) {
          ui.lastSummaryMsg = "已添加 " + sgNew.name + " @(" + oxV.toFixed(1) + ", " + oyV.toFixed(1) + ")。";
          renderManagerPanel();
          if (host) { host.draw(); }
        }
      });
    }
    document.querySelectorAll("#yjkManagerCard .yax-sg-del").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var gid = this.getAttribute("data-gid");
        pushUndo();
        if (FrameYJK.deleteSubGrid) { FrameYJK.deleteSubGrid(proj, gid); }
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    });
    var bAxNum = $("yax-add-num");
    if (bAxNum) {
      bAxNum.addEventListener("click", function () {
        pushUndo();
        var ax = FrameYJK.addAxisLine(proj, num($("yax-x1").value, 0), num($("yax-y1").value, 0), num($("yax-x2").value, 12), num($("yax-y2").value, 0));
        if (ax) {
          setSingleSel("axes", ax.id);
          ui.lastSummaryMsg = "已添加辅助轴线 " + ax.label + "。";
          renderManagerPanel();
          if (host) { host.draw(); }
        }
      });
    }
    var bAxClr = $("yax-clr-all");
    if (bAxClr) {
      bAxClr.addEventListener("click", function () {
        pushUndo();
        proj.axisLines = [];
        ui.selSet.axes = [];
        syncLegacySel(); syncSelBar();
        ui.lastSummaryMsg = "已清空全部辅助轴线。";
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    }
    document.querySelectorAll("#yjkManagerCard .yjk-ent-row[data-axid]").forEach(function (row) {
      row.addEventListener("click", function (ev) {
        if (ev.target && ev.target.classList && ev.target.classList.contains("yax-del-one")) { return; }
        setSingleSel("axes", this.getAttribute("data-axid"));
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    });
    document.querySelectorAll("#yjkManagerCard .yax-del-one").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var id = this.getAttribute("data-axid");
        pushUndo();
        FrameYJK.deleteAxisLines(proj, [id]);
        ui.selSet.axes = ui.selSet.axes.filter(function (x) { return x !== id; });
        syncLegacySel(); syncSelBar();
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    });

    var bNdNum = $("ynd-add-num");
    if (bNdNum) {
      bNdNum.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        pushUndo();
        var nd = FrameYJK.findOrAddStdNode(sf, num($("ynd-x").value, 0), num($("ynd-y").value, 0));
        if (nd) {
          setSingleSel("nodes", nd.id);
          ui.lastSummaryMsg = "已放置节点 " + nd.id + " (" + nd.x + ", " + nd.y + ")。";
          recompileAndSync();
        }
      });
    }
    var bNdGen = $("ynd-gen-grid");
    if (bNdGen) {
      bNdGen.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        pushUndo();
        var added = FrameYJK.generateNodesFromGridIntersections(proj, sf);
        ui.lastSummaryMsg = added.length ? ("已在轴线/辅助轴交点生成 " + added.length + " 个新节点。") : "全部轴线交点均已有节点。";
        recompileAndSync();
      });
    }
    var bNdPrune = $("ynd-prune");
    if (bNdPrune) {
      bNdPrune.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        pushUndo();
        var nDel = FrameYJK.pruneOrphanStdNodes(sf, proj);
        clearSelSet();
        ui.lastSummaryMsg = nDel ? ("已清理 " + nDel + " 个孤立节点。") : "当前标准层没有孤立节点。";
        recompileAndSync();
      });
    }
    var bSelSl = $("yl-selectslab");
    if (bSelSl) {
      bSelSl.addEventListener("click", function () {
        setTool("slab");
      });
    }
    var bAutoSl = $("yl-autoslab");
    if (bAutoSl) {
      bAutoSl.addEventListener("click", function () {
        runRegenerateAllFloorsSlabs();
      });
    }
    var bManSl = $("yl-manualslab");
    if (bManSl) {
      bManSl.addEventListener("click", function () {
        setTool("slabDraw");
      });
    }
    var bCommitSl = $("yl-commit-slab");
    if (bCommitSl) {
      bCommitSl.addEventListener("click", function () {
        commitPendingSlab(getProj(), getActiveStdFloor());
      });
    }
    var bClearSlPts = $("yl-clear-slab-pts");
    if (bClearSlPts) {
      bClearSlPts.addEventListener("click", function () {
        ui.pendingSlabPts = [];
        updateStatusTip();
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    }

    // 5) 脱离单/多构件到空间层
    var bDet = $("yjk-detach-mem");
    if (bDet) {
      bDet.addEventListener("click", function () {
        var rawMids = this.getAttribute("data-mids") || this.getAttribute("data-mid") || "";
        var mids = rawMids.split(",").map(function (s) { return parseInt(s, 10); }).filter(function (v) { return isFinite(v); });
        if (!mids.length) { return; }
        var cmap = host.getCompileMap && host.getCompileMap();
        pushUndo();
        var detached = [];
        mids.forEach(function (mid) {
          var spm = FrameYJK.detachMemberToSpace(proj, cmap, mid);
          if (spm) { detached.push(spm); }
        });
        if (detached.length) {
          ui.lastSummaryMsg = detached.length === 1
            ? ("已将构件脱离至空间层 (" + detached[0].id + ")，同标准层其他楼层不受影响。")
            : ("已将 " + detached.length + " 根构件批量脱离至空间层，同标准层其他楼层不受影响。");
          recompileAndSync();
        }
      });
    }

    // 6) 默认参数输入同步
    var dCol = $("yd-col"), dBm = $("yd-beam"), dWt = $("yd-wallt"), dMat = $("yd-mat");
    var dSt = $("yd-slabt"), dSm = $("yd-slabm"), dSd = $("yd-slabd"), dSl = $("yd-slabl"), dAs = $("yd-autosplit");
    if (dCol) { dCol.addEventListener("change", function () { var p = parseBxH(this.value, ui.defaults.colB, ui.defaults.colH); ui.defaults.colB = p.b; ui.defaults.colH = p.h; }); }
    if (dBm) { dBm.addEventListener("change", function () { var p = parseBxH(this.value, ui.defaults.beamB, ui.defaults.beamH); ui.defaults.beamB = p.b; ui.defaults.beamH = p.h; }); }
    if (dWt) { dWt.addEventListener("change", function () { ui.defaults.wallT = Math.max(0.05, num(this.value, 0.25)); }); }
    if (dMat) { dMat.addEventListener("change", function () { ui.defaults.matKey = this.value; }); }
    if (dSt) { dSt.addEventListener("change", function () { ui.defaults.slabT = Math.max(0.05, num(this.value, 0.12)); }); }
    if (dSm) { dSm.addEventListener("change", function () { ui.defaults.slabMode = this.value; }); }
    if (dSd) { dSd.addEventListener("change", function () { ui.defaults.slabD = num(this.value, -5); }); }
    if (dSl) { dSl.addEventListener("change", function () { ui.defaults.slabL = num(this.value, -2); }); }
    if (dAs) { dAs.addEventListener("change", function () { ui.autoSplit = !!this.checked; }); }

    // 7) 空间层绝对/相对节点、空间杆参数、3D 节点支座与删除、Layer 3 单层荷载
    var mgrBox = $("yjkManagerCard") || document;
    mgrBox.querySelectorAll("button[data-yspmode]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        ui.spaceNodeMode = this.getAttribute("data-yspmode") === "rel" ? "rel" : "abs";
        renderManagerPanel();
      });
    });
    var chkSpAnc = $("ysp-anchor");
    if (chkSpAnc) {
      chkSpAnc.addEventListener("change", function () { ui.spaceNodeAnchor = !!this.checked; });
    }
    [["ysp-rel-dx", "dx"], ["ysp-rel-dy", "dy"], ["ysp-rel-dz", "dz"]].forEach(function (pair) {
      var relEl = $(pair[0]);
      if (!relEl) { return; }
      relEl.addEventListener("input", function () {
        var raw = String(this.value == null ? "" : this.value).trim().replace(/[－—–]/g, "-").replace(/[＋]/g, "+");
        var v = parseFloat(raw);
        if (isFinite(v)) { ui.spaceNodeRel[pair[1]] = v; }
      });
    });
    var selSpKind = $("ysp-kind");
    if (selSpKind) { selSpKind.addEventListener("change", function () { ui.defaults.spaceKind = this.value || "beam"; }); }
    var selSpMat = $("ysp-mat");
    if (selSpMat) { selSpMat.addEventListener("change", function () { ui.defaults.spaceMatKey = this.value || "C30"; }); }
    var selSpSnap = $("ysp-snap-mode");
    if (selSpSnap) {
      selSpSnap.addEventListener("change", function () {
        ui.defaults.spaceSnapMode = this.value || "node";
        renderManagerPanel();
      });
    }
    var inpSpSnapV = $("ysp-snap-val");
    if (inpSpSnapV) {
      inpSpSnapV.addEventListener("change", function () {
        if (ui.defaults.spaceSnapMode === "dz") { ui.defaults.spaceSnapDz = num(this.value, 1.8); }
        else if (ui.defaults.spaceSnapMode === "ratio") { ui.defaults.spaceSnapRatio = Math.max(0.05, Math.min(0.95, num(this.value, 0.5))); }
      });
    }
    var bSpAdd = $("ysp-add-node");
    if (bSpAdd) {
      bSpAdd.addEventListener("click", function () {
        if (ui.spaceNodeMode === "rel") {
          if (!ui.spaceNodeRef) {
            if (host && host.showToast) { host.showToast("请先在全楼 3D 中点击任意节点设为参考基点。"); }
            return;
          }
          function _parseSignedNum(el, fb) {
            if (!el) { return fb; }
            var raw = String(el.value == null ? "" : el.value).trim().replace(/[－—–]/g, "-").replace(/[＋]/g, "+");
            if (!raw || raw === "-" || raw === "+") { return fb; }
            var v = parseFloat(raw);
            return isFinite(v) ? v : fb;
          }
          var dx = _parseSignedNum($("ysp-rel-dx"), num(ui.spaceNodeRel.dx, 0));
          var dy = _parseSignedNum($("ysp-rel-dy"), num(ui.spaceNodeRel.dy, 0));
          var dz = _parseSignedNum($("ysp-rel-dz"), num(ui.spaceNodeRel.dz, 0));
          ui.spaceNodeRel = { dx: dx, dy: dy, dz: dz };
          var xR = ui.spaceNodeRef.x + dx;
          var yR = ui.spaceNodeRef.y + dy;
          var zR = ui.spaceNodeRef.z + dz;
          var anchorObj = (ui.spaceNodeAnchor && ui.spaceNodeRef.storyRef)
            ? Object.assign({}, ui.spaceNodeRef.storyRef, { dx: dx, dy: dy, dz: dz })
            : null;
          pushUndo();
          var nnR = FrameYJK.addSpaceNode(proj, xR, yR, zR, null, 1e-3, anchorObj);
          if (nnR) { ui.selSpace = { kind: "node", id: nnR.id }; }
          ui.lastSummaryMsg = "已基于 " + ui.spaceNodeRef.label + " 相对偏移 (" + dx + ", " + dy + ", " + dz + ") 生成空间节点" + (anchorObj ? "（已绑定楼层标高）" : "") + "。";
          recompileAndSync();
          return;
        }
        var x = num($("ysp-x") && $("ysp-x").value, 0), y = num($("ysp-y") && $("ysp-y").value, 0), z = num($("ysp-z") && $("ysp-z").value, 14);
        ui.defaults.spaceZ = z;
        pushUndo();
        var nn = FrameYJK.addSpaceNode(proj, x, y, z, null);
        if (nn) { ui.selSpace = { kind: "node", id: nn.id }; }
        recompileAndSync();
      });
    }
    if (window.FrameModelUI && FrameModelUI.bindNodeBcCardEvents && $("yjk-3d-bc-bcapply")) {
      var curSel3Ns = (host && host.getSelectedCompiledNodes) ? host.getSelectedCompiledNodes() : [];
      FrameModelUI.bindNodeBcCardEvents("yjk-3d-bc", mgrBox, {
        onApply: function (bc) {
          if (!curSel3Ns.length) { return; }
          pushUndo();
          if (!proj.nodeBcOverrides) { proj.nodeBcOverrides = {}; }
          curSel3Ns.forEach(function (item) {
            var ciN = item.compileInfo;
            if (!ciN) { return; }
            if (ciN.source === "space" && ciN.spaceNodeId) {
              var spn = (proj.spaceLayer && proj.spaceLayer.nodes || []).filter(function (n) { return n.id === ciN.spaceNodeId; })[0];
              if (spn) { spn.bc = Object.assign({}, bc); }
            } else if (ciN.storyId && ciN.stdNodeId) {
              var k = "story:" + ciN.storyId + ":" + ciN.stdNodeId + ":" + (ciN.zEnd || "top");
              proj.nodeBcOverrides[k] = Object.assign({}, bc);
            }
          });
          ui.lastSummaryMsg = "已更新 " + curSel3Ns.length + " 个 3D 节点的支座约束。";
          recompileAndSync();
        },
        onReset: function () {
          if (!curSel3Ns.length || !proj.nodeBcOverrides) { return; }
          pushUndo();
          curSel3Ns.forEach(function (item) {
            var ciN = item.compileInfo;
            if (ciN && ciN.storyId && ciN.stdNodeId) {
              delete proj.nodeBcOverrides["story:" + ciN.storyId + ":" + ciN.stdNodeId + ":" + (ciN.zEnd || "top")];
            }
          });
          ui.lastSummaryMsg = "已恢复所选 3D 节点的自动支座判定。";
          recompileAndSync();
        }
      });
    }
    var bDelSpN = $("yjk-del-spnode");
    if (bDelSpN) {
      bDelSpN.addEventListener("click", function () {
        var curSel3Ns = (host && host.getSelectedCompiledNodes) ? host.getSelectedCompiledNodes() : [];
        var spIds = curSel3Ns.filter(function (x) { return x.compileInfo && x.compileInfo.source === "space" && x.compileInfo.spaceNodeId; })
          .map(function (x) { return x.compileInfo.spaceNodeId; });
        if (!spIds.length || !proj.spaceLayer) { return; }
        pushUndo();
        proj.spaceLayer.nodes = (proj.spaceLayer.nodes || []).filter(function (n) { return spIds.indexOf(n.id) < 0; });
        proj.spaceLayer.members = (proj.spaceLayer.members || []).filter(function (m) {
          var dropA = m.a && m.a.kind === "space" && spIds.indexOf(m.a.nodeId) >= 0;
          var dropB = m.b && m.b.kind === "space" && spIds.indexOf(m.b.nodeId) >= 0;
          return !dropA && !dropB;
        });
        if (host && host.setCompiledSelection) { host.setCompiledSelection(null); }
        ui.lastSummaryMsg = "已删除 " + spIds.length + " 个空间节点及相连空间杆。";
        recompileAndSync();
      });
    }
    var bJumpSf = $("yjk-jump-sf");
    if (bJumpSf) {
      bJumpSf.addEventListener("click", function () {
        var sfId = this.getAttribute("data-sfid");
        if (sfId) { setViewTarget("std", sfId); }
      });
    }
    // 泛化 Layer 3：杆件截面/材质/释放覆写、荷载覆写、本层排除、楼板覆写、剪力墙覆写与全楼差异清单联动
    if (global.FrameModelUI && global.FrameModelUI.bindCompactSecEvents && $("yjk-l3-m-sec")) {
      global.FrameModelUI.bindCompactSecEvents("yjk-l3-m", {
        onChange: function (sec) { ui._secTouched["yjk-l3-m"] = true; autoSyncSteelMat(sec, "yjk-l3-m-mat", false); }
      });
    }
    function parseL3Targets(str) {
      return String(str || "").split(",").filter(Boolean).map(function (tok) {
        var p = tok.split(":");
        return { storyId: p[0], itemId: p[1], source: p[2] || "" };
      }).filter(function (x) { return x.storyId && x.itemId; });
    }
    var bL3MemApply = $("yjk-l3-m-apply");
    if (bL3MemApply) {
      bL3MemApply.addEventListener("click", function () {
        var targets = parseL3Targets(this.getAttribute("data-targets"));
        if (!targets.length || !FrameYJK.setStoryMemberOverride) { return; }
        var secSel = $("yjk-l3-m-sec");
        var shouldSec = !!$("yjk-l3-m-stype") && ((secSel && secSel.value !== "__mixed__") || !!ui._secTouched["yjk-l3-m"]);
        var secObj = (shouldSec && global.FrameModelUI && global.FrameModelUI.readCompactSec) ? global.FrameModelUI.readCompactSec("yjk-l3-m") : null;
        var matVal = $("yjk-l3-m-mat") ? $("yjk-l3-m-mat").value : "__mixed__";
        var relA = $("yjk-l3-m-rela") ? !!$("yjk-l3-m-rela").checked : undefined;
        var relB = $("yjk-l3-m-relb") ? !!$("yjk-l3-m-relb").checked : undefined;
        pushUndo();
        targets.forEach(function (t) {
          var patch = {};
          if (secObj) { patch.sec = cloneSecObj(secObj, 0.3, 0.5); }
          if (matVal && matVal !== "__mixed__") { patch.mat = matFromKey(matVal); }
          if (relA !== undefined) { patch.releaseA = relA; }
          if (relB !== undefined) { patch.releaseB = relB; }
          FrameYJK.setStoryMemberOverride(proj, t.storyId, t.itemId, patch);
        });
        ui._secTouched["yjk-l3-m"] = false;
        ui.lastSummaryMsg = "已在 Layer 3 覆写 " + targets.length + " 根自然层杆件属性（不影响同标准层其他楼层）。";
        recompileAndSync({ preserveSelection: true });
      });
    }
    var bL3MemReset = $("yjk-l3-m-reset");
    if (bL3MemReset) {
      bL3MemReset.addEventListener("click", function () {
        var targets = parseL3Targets(this.getAttribute("data-targets"));
        if (!targets.length || !FrameYJK.clearStoryMemberOverride) { return; }
        pushUndo();
        targets.forEach(function (t) {
          FrameYJK.clearStoryMemberOverride(proj, t.storyId, t.itemId, null, { includeLoads: false });
        });
        ui.lastSummaryMsg = "已将 " + targets.length + " 根杆件恢复为标准层默认截面/材质/释放（保留已有局部荷载）。";
        recompileAndSync({ preserveSelection: true });
      });
    }
    var bL3MemExcl = $("yjk-l3-m-excl");
    if (bL3MemExcl) {
      bL3MemExcl.addEventListener("click", function () {
        var targets = parseL3Targets(this.getAttribute("data-targets"));
        if (!targets.length || !FrameYJK.toggleStoryItemExclusion) { return; }
        pushUndo();
        targets.forEach(function (t) {
          var cat = t.source === "stdCol" ? "columns" : (t.source === "stdBrace" ? "braces" : "beams");
          FrameYJK.toggleStoryItemExclusion(proj, t.storyId, cat, t.itemId, true);
        });
        ui.lastSummaryMsg = "已仅在对应自然层排除 " + targets.length + " 根构件（标准层保留，可在清单中一键恢复）。";
        recompileAndSync();
      });
    }
    var bL3SlApply = $("yjk-l3-sl-apply");
    if (bL3SlApply) {
      bL3SlApply.addEventListener("click", function () {
        var stId = this.getAttribute("data-stid"), slId = this.getAttribute("data-slid");
        if (!stId || !slId || !FrameYJK.setStorySlabOverride) { return; }
        var tMm = num($("yjk-l3-sl-t") && $("yjk-l3-sl-t").value, 120);
        var matKey = $("yjk-l3-sl-mat") ? $("yjk-l3-sl-mat").value : "";
        var lMode = $("yjk-l3-sl-mode") ? $("yjk-l3-sl-mode").value : "twoWay";
        var slHmax = Math.max(0, Math.min(20, num($("yjk-l3-sl-hmax") && $("yjk-l3-sl-hmax").value, 0)));
        pushUndo();
        var patch = { t: Math.max(0.04, tMm / 1000), loadMode: lMode, meshHmax: slHmax };
        if (matKey) { patch.mat = matFromKey(matKey); }
        FrameYJK.setStorySlabOverride(proj, stId, slId, patch);
        ui.lastSummaryMsg = "已在 Layer 3 覆写楼板 " + slId + "（h=" + Math.round(tMm) + "mm, " + lMode + "），自动联动自重与导荷。";
        recompileAndSync({ preserveSelection: true });
      });
    }
    var bL3SlReset = $("yjk-l3-sl-reset");
    if (bL3SlReset) {
      bL3SlReset.addEventListener("click", function () {
        var stId = this.getAttribute("data-stid"), slId = this.getAttribute("data-slid");
        if (!stId || !slId || !FrameYJK.clearStorySlabOverride) { return; }
        pushUndo();
        ["t", "mat", "loadMode", "meshHmax"].forEach(function (f) { FrameYJK.clearStorySlabOverride(proj, stId, slId, f); });
        ui.lastSummaryMsg = "已恢复楼板 " + slId + " 为标准层默认厚度/材质/模式。";
        recompileAndSync({ preserveSelection: true });
      });
    }
    var bL3SlExcl = $("yjk-l3-sl-excl");
    if (bL3SlExcl) {
      bL3SlExcl.addEventListener("click", function () {
        var stId = this.getAttribute("data-stid"), slId = this.getAttribute("data-slid");
        if (!stId || !slId || !FrameYJK.toggleStoryItemExclusion) { return; }
        pushUndo();
        FrameYJK.toggleStoryItemExclusion(proj, stId, "slabs", slId, true);
        ui.lastSummaryMsg = "已仅在本自然层开洞/排除楼板 " + slId + "（不影响其他楼层）。";
        recompileAndSync();
      });
    }
    var bL3WlApply = $("yjk-l3-wl-apply");
    if (bL3WlApply) {
      bL3WlApply.addEventListener("click", function () {
        var stId = this.getAttribute("data-stid"), wlId = this.getAttribute("data-wlid");
        if (!stId || !wlId || !FrameYJK.setStoryWallOverride) { return; }
        var tMm = num($("yjk-l3-wl-t") && $("yjk-l3-wl-t").value, 250);
        var matKey = $("yjk-l3-wl-mat") ? $("yjk-l3-wl-mat").value : "";
        var wlHmax = Math.max(0, Math.min(20, num($("yjk-l3-wl-hmax") && $("yjk-l3-wl-hmax").value, 0)));
        pushUndo();
        var patch = { t: Math.max(0.08, tMm / 1000), meshHmax: wlHmax };
        if (matKey) { patch.mat = matFromKey(matKey); }
        FrameYJK.setStoryWallOverride(proj, stId, wlId, patch);
        ui.lastSummaryMsg = "已在 Layer 3 覆写剪力墙 " + wlId + "（t=" + Math.round(tMm) + "mm）。";
        recompileAndSync({ preserveSelection: true });
      });
    }
    var bL3WlReset = $("yjk-l3-wl-reset");
    if (bL3WlReset) {
      bL3WlReset.addEventListener("click", function () {
        var stId = this.getAttribute("data-stid"), wlId = this.getAttribute("data-wlid");
        if (!stId || !wlId || !FrameYJK.clearStoryWallOverride) { return; }
        pushUndo();
        ["t", "mat", "meshHmax"].forEach(function (f) { FrameYJK.clearStoryWallOverride(proj, stId, wlId, f); });
        ui.lastSummaryMsg = "已恢复剪力墙 " + wlId + " 为标准层默认厚度与材质。";
        recompileAndSync({ preserveSelection: true });
      });
    }
    var bL3WlExcl = $("yjk-l3-wl-excl");
    if (bL3WlExcl) {
      bL3WlExcl.addEventListener("click", function () {
        var stId = this.getAttribute("data-stid"), wlId = this.getAttribute("data-wlid");
        if (!stId || !wlId || !FrameYJK.toggleStoryItemExclusion) { return; }
        pushUndo();
        FrameYJK.toggleStoryItemExclusion(proj, stId, "walls", wlId, true);
        ui.lastSummaryMsg = "已仅在本自然层排除剪力墙 " + wlId + "。";
        recompileAndSync();
      });
    }
    document.querySelectorAll(".yjk-l3-jump").forEach(function (row) {
      row.addEventListener("click", function (ev) {
        if (ev.target && ev.target.classList && ev.target.classList.contains("yjk-l3-revert-one")) { return; }
        var knd = this.getAttribute("data-kind");
        var stId = this.getAttribute("data-stid");
        var itemId = this.getAttribute("data-itemid");
        var mapKind = (knd === "member" || knd === "memberLoad") ? "member"
          : ((knd === "slab" || knd === "slabLoad") ? "slab"
          : ((knd === "wall" || knd === "wallLoad") ? "wall" : null));
        if (host && host.selectCompiledByStoryItem && mapKind) {
          host.selectCompiledByStoryItem(stId, itemId, mapKind);
        }
      });
    });
    document.querySelectorAll(".yjk-l3-revert-one").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var knd = this.getAttribute("data-kind");
        var stId = this.getAttribute("data-stid");
        var itemId = this.getAttribute("data-itemid");
        var cat = this.getAttribute("data-cat");
        pushUndo();
        if (knd === "member") {
          FrameYJK.clearStoryMemberOverride(proj, stId, itemId, null, { includeLoads: false });
        } else if (knd === "memberLoad") {
          FrameYJK.clearStoryMemberLoadOverride(proj, stId, itemId);
        } else if (knd === "nodeLoad" && proj.storyLoadOverrides && proj.storyLoadOverrides.nodeLoads) {
          Object.keys(proj.storyLoadOverrides.nodeLoads).forEach(function (k) {
            if (k.indexOf(stId + ":" + itemId + ":") === 0) { delete proj.storyLoadOverrides.nodeLoads[k]; }
          });
        } else if (knd === "slab") {
          ["t", "mat", "loadMode"].forEach(function (f) { FrameYJK.clearStorySlabOverride(proj, stId, itemId, f); });
        } else if (knd === "slabLoad") {
          FrameYJK.clearStorySlabOverride(proj, stId, itemId, "loads");
        } else if (knd === "wall") {
          ["t", "mat"].forEach(function (f) { FrameYJK.clearStoryWallOverride(proj, stId, itemId, f); });
        } else if (knd === "wallLoad") {
          FrameYJK.clearStoryWallOverride(proj, stId, itemId, "loads");
        } else if (knd === "exclusion" && cat) {
          FrameYJK.toggleStoryItemExclusion(proj, stId, cat, itemId, false);
        } else if (knd === "nodeBC" && proj.nodeBcOverrides) {
          Object.keys(proj.nodeBcOverrides).forEach(function (k) {
            if (k.indexOf("story:" + stId + ":" + itemId) === 0) { delete proj.nodeBcOverrides[k]; }
          });
        }
        ui.lastSummaryMsg = "已恢复 " + stId + " · " + itemId + " 为标准层默认。";
        recompileAndSync();
      });
    });
    var bSpRoof = $("ysp-roof-demo");
    if (bSpRoof) {
      bSpRoof.addEventListener("click", function () {
        var topSt = proj.storyAssembly[proj.storyAssembly.length - 1];
        if (!topSt) { return; }
        var sfTop = FrameYJK.stdFloorById(proj, topSt.stdFloorId);
        if (!sfTop || !sfTop.nodes.length) { return; }
        pushUndo();
        var cx = 0, cy = 0;
        sfTop.nodes.forEach(function (n) { cx += n.x; cy += n.y; });
        cx /= sfTop.nodes.length; cy /= sfTop.nodes.length;
        var apex = FrameYJK.addSpaceNode(proj, cx, cy, topSt.topElev + 3.0, null);
        sfTop.nodes.forEach(function (n) {
          FrameYJK.addSpaceMember(proj,
            { kind: "story", storyId: topSt.id, stdNodeId: n.id, zEnd: "top", dz: 0 },
            { kind: "space", nodeId: apex.id },
            { kind: "brace", mat: matFromKey("Q345"), sec: FrameYJK.DEFAULT_BRACE_SEC }
          );
        });
        proj.spaceLayer.nodeLoads.D[apex.id] = { fx: 0, fy: 0, fz: -30, mx: 0, my: 0, mz: 0 };
        ui.lastSummaryMsg = "已在 " + topSt.name + " 顶部生成锚定空间屋盖 (" + sfTop.nodes.length + " 杆)，层高调整时自动联动。";
        recompileAndSync();
      });
    }

    // 8) 编辑页：快捷全选、类型过滤胶囊
    document.querySelectorAll("#yjkManagerCard .ysel-quick").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var q = this.getAttribute("data-qsel");
        ui.selSet = emptySelSet();
        if (q === "all" || q === "cols") { ui.selSet.cols = sf.columns.map(function (c) { return c.id; }); }
        if (q === "all" || q === "beams") { ui.selSet.beams = sf.beams.map(function (b) { return b.id; }); }
        if (q === "all" || q === "slabs") {
          ui.selSet.slabs = sf.slabs.map(function (s) { return s.id; });
        }
        if (q === "all") {
          ui.selSet.walls = sf.walls.map(function (w) { return w.id; });
          ui.selSet.braces = sf.braces.map(function (b) { return b.id; });
          ui.selSet.nodes = sf.nodes.map(function (n) { return n.id; });
        }
        if (q === "nodes") { ui.selSet.nodes = sf.nodes.map(function (n) { return n.id; }); }
        if (q === "axes") { ui.selSet.axes = (proj.axisLines || []).map(function (a) { return a.id; }); }
        syncLegacySel(); syncSelBar();
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    });
    document.querySelectorAll("#yjkManagerCard .ysel-flt").forEach(function (btn) {
      btn.addEventListener("click", function () {
        filterSelKind(this.getAttribute("data-flt"));
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    });

    // 9) 编辑页：单选与批量属性应用
    var bAppNd = $("yp-apply-nd");
    if (bAppNd) {
      bAppNd.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var targetIds = (ui.selSet && ui.selSet.nodes && ui.selSet.nodes.length > 1 && !$("yp-nd-x"))
          ? ui.selSet.nodes.slice()
          : ((ui.sel && ui.sel.kind === "node") ? [ui.sel.id] : (ui.selSet && ui.selSet.nodes ? ui.selSet.nodes.slice() : []));
        var targets = sf.nodes.filter(function (n) { return targetIds.indexOf(n.id) >= 0; });
        if (!targets.length) { return; }
        var rawDz = $("yp-nd-dzt") ? String($("yp-nd-dzt").value || "").trim() : "";
        var hasDz = rawDz !== "" && isFinite(parseFloat(rawDz));
        var ndz = hasDz ? parseFloat(rawDz) : 0;
        if (targets.length > 1 || !$("yp-nd-x")) {
          if (!hasDz) { return; }
          pushUndo();
          targets.forEach(function (n) { n.dzTop = ndz; });
          ui.lastSummaryMsg = "已批量修改 " + targets.length + " 个标准层节点的顶高差 (dzTop=" + ndz + "m)。";
          recompileAndSync();
          return;
        }
        var nd = targets[0];
        var nx = num($("yp-nd-x").value, nd.x), ny = num($("yp-nd-y").value, nd.y);
        pushUndo();
        if (hasDz) { nd.dzTop = ndz; }
        if (Math.hypot(nx - nd.x, ny - nd.y) > 1e-6) {
          FrameYJK.moveStdSelection(proj, sf, { nodes: [nd.id] }, nx - nd.x, ny - nd.y);
        }
        recompileAndSync();
      });
    }
    var bAppAx = $("yp-apply-ax");
    if (bAppAx) {
      bAppAx.addEventListener("click", function () {
        var ax = ui.sel && (proj.axisLines || []).filter(function (a) { return a.id === ui.sel.id; })[0];
        if (!ax) { return; }
        pushUndo();
        ax.label = String($("yp-ax-lbl").value || ax.id).trim() || ax.id;
        ax.x1 = num($("yp-ax-x1").value, ax.x1); ax.y1 = num($("yp-ax-y1").value, ax.y1);
        ax.x2 = num($("yp-ax-x2").value, ax.x2); ax.y2 = num($("yp-ax-y2").value, ax.y2);
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    }
    var bAppCol = $("yp-apply-col");
    if (bAppCol) {
      bAppCol.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var col = sf && ui.sel && sf.columns.filter(function (c) { return c.id === ui.sel.id; })[0];
        if (!col) { return; }
        pushUndo();
        col.sec = (global.FrameModelUI && global.FrameModelUI.readCompactSec && $("yp-col-stype")) ? global.FrameModelUI.readCompactSec("yp-col") : { type: "rect", b: Math.max(0.1, num($("yp-col-sb") && $("yp-col-sb").value, 0.5)), h: Math.max(0.1, num($("yp-col-sh") && $("yp-col-sh").value, 0.5)) };
        col.eccX = num($("yp-col-ex") && $("yp-col-ex").value, 0);
        col.eccY = num($("yp-col-ey") && $("yp-col-ey").value, 0);
        col.mat = matFromKey($("yp-mat").value);
        col.dzTop = num($("yp-col-dzt").value, 0);
        col.releaseBot = !!($("yp-col-rb") && $("yp-col-rb").checked);
        col.releaseTop = !!($("yp-col-rt") && $("yp-col-rt").checked);
        var bcSel = $("yp-col-bc");
        var curProj = getProj();
        if (bcSel && curProj) {
          var ovKey = bcSel.getAttribute("data-bckey");
          var bv = bcSel.value;
          if (!curProj.nodeBcOverrides || typeof curProj.nodeBcOverrides !== "object") { curProj.nodeBcOverrides = {}; }
          if (ovKey && bv !== "custom") {
            if (bv === "auto") { delete curProj.nodeBcOverrides[ovKey]; }
            else if (bv === "fixed3d") { curProj.nodeBcOverrides[ovKey] = { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true }; }
            else if (bv === "pin3d") { curProj.nodeBcOverrides[ovKey] = { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false }; }
            else if (bv === "free") { curProj.nodeBcOverrides[ovKey] = { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false }; }
          }
        }
        recompileAndSync();
      });
    }
    var bAppBm = $("yp-apply-bm");
    if (bAppBm) {
      bAppBm.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var bm = sf && ui.sel && sf.beams.filter(function (b) { return b.id === ui.sel.id; })[0];
        if (!bm) { return; }
        pushUndo();
        bm.sec = (global.FrameModelUI && global.FrameModelUI.readCompactSec && $("yp-bm-stype")) ? global.FrameModelUI.readCompactSec("yp-bm") : { type: "rect", b: Math.max(0.1, num($("yp-bm-sb") && $("yp-bm-sb").value, 0.3)), h: Math.max(0.1, num($("yp-bm-sh") && $("yp-bm-sh").value, 0.6)) };
        bm.mat = matFromKey($("yp-mat").value);
        bm.releaseA = !!($("yp-bm-ra") && $("yp-bm-ra").checked);
        bm.releaseB = !!($("yp-bm-rb") && $("yp-bm-rb").checked);
        if ($("yp-bm-off")) {
          var offV = num($("yp-bm-off").value, 0);
          bm.offset = Math.abs(offV) > 1e-5 ? offV : 0;
        }
        if ($("yp-bm-qd")) {
          var qd = num($("yp-bm-qd").value, 0);
          bm.loads = bm.loads || {};
          var nonUdlBmD = Array.isArray(bm.loads.D) ? bm.loads.D.filter(function (ld) { return ld && ld.type !== "udl"; }) : [];
          bm.loads.D = (Math.abs(qd) > 1e-9 ? [{ type: "udl", q: qd }] : []).concat(nonUdlBmD);
        }
        recompileAndSync();
      });
    }
    var bAppBmLoad = $("yp-apply-bm-load");
    if (bAppBmLoad) {
      bAppBmLoad.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var targetIds = (ui.selSet && ui.selSet.beams && ui.selSet.beams.length)
          ? ui.selSet.beams.slice()
          : ((ui.sel && ui.sel.kind === "beam") ? [ui.sel.id] : []);
        var targets = sf.beams.filter(function (b) { return targetIds.indexOf(b.id) >= 0; });
        if (!targets.length) { return; }
        var rawQd = $("yp-bml-qd") ? String($("yp-bml-qd").value || "").trim() : "";
        var rawQl = $("yp-bml-ql") ? String($("yp-bml-ql").value || "").trim() : "";
        var hasQd = rawQd !== "" && isFinite(parseFloat(rawQd));
        var hasQl = rawQl !== "" && isFinite(parseFloat(rawQl));
        if (!hasQd && !hasQl) { return; }
        var qd = hasQd ? parseFloat(rawQd) : 0;
        var ql = hasQl ? parseFloat(rawQl) : 0;
        pushUndo();
        targets.forEach(function (bm) {
          bm.loads = bm.loads || {};
          if (hasQd) {
            var nonUdlD = Array.isArray(bm.loads.D) ? bm.loads.D.filter(function (ld) { return ld && ld.type !== "udl"; }) : [];
            bm.loads.D = (Math.abs(qd) > 1e-9 ? [{ type: "udl", q: qd }] : []).concat(nonUdlD);
          }
          if (hasQl) {
            var nonUdlL = Array.isArray(bm.loads.L) ? bm.loads.L.filter(function (ld) { return ld && ld.type !== "udl"; }) : [];
            bm.loads.L = (Math.abs(ql) > 1e-9 ? [{ type: "udl", q: ql }] : []).concat(nonUdlL);
          }
        });
        if (targets.length > 1) {
          ui.lastSummaryMsg = "已批量修改 " + targets.length + " 根梁附加荷载。";
        }
        recompileAndSync();
        if (host && host.ensureGravityEditCase) { host.ensureGravityEditCase({ forceIfNotDL: true }); }
        if (host) { host.draw(); }
      });
    }
    document.querySelectorAll("#yjkManagerCard .yp-bm-align").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var bm = sf && ui.sel && sf.beams.filter(function (b) { return b.id === ui.sel.id; })[0];
        if (!bm) { return; }
        var al = this.getAttribute("data-al");
        var bBeam = num(bm.sec && (bm.sec.b || bm.sec.d), 0.3);
        var nA0 = (sf.nodes || []).filter(function (n) { return n.id === bm.a; })[0];
        var nB0 = (sf.nodes || []).filter(function (n) { return n.id === bm.b; })[0];
        var isHorizX = (nA0 && nB0) ? (Math.abs(nB0.x - nA0.x) >= Math.abs(nB0.y - nA0.y)) : true;
        var colAtEnd = (sf.columns || []).filter(function (c) { return c.nodeId === bm.a || c.nodeId === bm.b; })[0];
        var colDim = 0.5;
        if (colAtEnd && colAtEnd.sec) {
          colDim = (colAtEnd.sec.type === "circle" || colAtEnd.sec.type === "pipe")
            ? num(colAtEnd.sec.d, 0.5)
            : (isHorizX ? num(colAtEnd.sec.h, num(colAtEnd.sec.b, 0.5)) : num(colAtEnd.sec.b, 0.5));
        }
        var flushOff = Math.max(0, (colDim - bBeam) * 0.5);
        var offVal = al === "left" ? flushOff : (al === "right" ? -flushOff : 0);
        if ($("yp-bm-off")) { $("yp-bm-off").value = offVal.toFixed(3); }
        pushUndo();
        bm.offset = Math.abs(offVal) > 1e-5 ? Number(offVal.toFixed(4)) : 0;
        recompileAndSync();
      });
    });
    var bSubdiv = $("yp-bm-subdiv");
    if (bSubdiv) {
      bSubdiv.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var targetIds = (ui.selSet && ui.selSet.beams && ui.selSet.beams.length)
          ? ui.selSet.beams.slice()
          : ((ui.sel && ui.sel.kind === "beam") ? [ui.sel.id] : []);
        if (!targetIds.length) { return; }
        var nSeg = Math.max(2, parseInt($("yp-bm-nsub").value, 10) || 2);
        pushUndo();
        var allCreated = [];
        targetIds.forEach(function (bid) {
          var created = FrameYJK.subdivideStdBeam(sf, bid, nSeg, { proj: proj });
          if (Array.isArray(created)) { created.forEach(function (b) { allCreated.push(b); }); }
        });
        ui.selSet = emptySelSet();
        allCreated.forEach(function (b) { ui.selSet.beams.push(b.id); });
        syncLegacySel(); syncSelBar();
        ui.lastSummaryMsg = targetIds.length > 1
          ? ("已将 " + targetIds.length + " 根梁批量等分打断为 " + allCreated.length + " 段。")
          : ("已将该梁等分打断为 " + allCreated.length + " 段。");
        recompileAndSync();
      });
    }
    var bDelNd = $("yp-del-nd");
    if (bDelNd) {
      bDelNd.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var targetIds = (ui.selSet && ui.selSet.nodes && ui.selSet.nodes.length)
          ? ui.selSet.nodes.slice()
          : ((ui.sel && ui.sel.kind === "node") ? [ui.sel.id] : []);
        if (!targetIds.length) { return; }
        pushUndo();
        FrameYJK.deleteStdSelection(proj, sf, { nodes: targetIds });
        clearSelSet();
        ui.lastSummaryMsg = "已删除 " + targetIds.length + " 个标准层节点及相连构件。";
        recompileAndSync();
      });
    }
    var bCtxSplitBm = $("yp-ctx-split-beams");
    if (bCtxSplitBm) {
      bCtxSplitBm.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf || !ui.selSet || !ui.selSet.beams.length || !ui.selSet.nodes.length) { return; }
        pushUndo();
        var totalCreated = [], splitCnt = 0;
        ui.selSet.beams.slice().forEach(function (bid) {
          var created = FrameYJK.splitStdBeamAtNodes(sf, bid, ui.selSet.nodes, { proj: proj });
          if (created && created.length > 1) {
            splitCnt++;
            created.forEach(function (b) { totalCreated.push(b.id); });
          }
        });
        if (splitCnt > 0) {
          ui.selSet = emptySelSet();
          ui.selSet.beams = totalCreated;
          syncLegacySel(); syncSelBar();
          ui.lastSummaryMsg = "已按已选节点打断 " + splitCnt + " 根梁为 " + totalCreated.length + " 段（截面与荷载已等效保留）。";
          recompileAndSync();
        } else if (host && host.showToast) {
          host.showToast("已选节点未落在已选梁内部（容差 10 mm），未执行打断。");
        }
      });
    }
    var bSplitAt = $("yp-bm-split-at");
    if (bSplitAt) {
      bSplitAt.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var bid = (ui.sel && ui.sel.kind === "beam") ? ui.sel.id : (ui.selSet && ui.selSet.beams[0]);
        var bm = sf.beams.filter(function (b) { return b.id === bid; })[0];
        if (!bm) { return; }
        var na = sf.nodes.filter(function (n) { return n.id === bm.a; })[0];
        var nb = sf.nodes.filter(function (n) { return n.id === bm.b; })[0];
        if (!na || !nb) { return; }
        var L = Math.hypot(nb.x - na.x, nb.y - na.y);
        if (L < 1e-4) { return; }
        var ans = window.prompt("在梁 " + bm.id + " (长 " + L.toFixed(2) + "m) 指定位置插点打断：\n• 输入 0~1 小数表示距 A 端比例（如 0.5）\n• 输入 @距离(m) 表示距 A 端绝对距离（如 @2.0）", "0.5");
        if (ans == null) { return; }
        ans = String(ans).trim();
        var isAbs = ans.charAt(0) === "@";
        var v = parseFloat(isAbs ? ans.slice(1) : ans);
        if (!isFinite(v) || v <= 0) { return; }
        var t = isAbs ? (v / L) : v;
        if (t <= 1e-3 || t >= 1 - 1e-3) { return; }
        pushUndo();
        var newNd = FrameYJK.findOrAddStdNode(sf, na.x + (nb.x - na.x) * t, na.y + (nb.y - na.y) * t);
        var created = FrameYJK.splitStdBeamAtNodes(sf, bm.id, [newNd.id], { proj: proj });
        if (created && created.length > 1) {
          ui.selSet = emptySelSet();
          created.forEach(function (b) { ui.selSet.beams.push(b.id); });
          syncLegacySel(); syncSelBar();
          ui.lastSummaryMsg = "已在距 A 端 " + (t * L).toFixed(2) + "m 处插点 " + newNd.id + " 并打断梁（荷载等效保留）。";
          recompileAndSync();
        }
      });
    }
    var bAppWl = $("yp-apply-wl");
    if (bAppWl) {
      bAppWl.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var targetIds = (ui.selSet && ui.selSet.walls && ui.selSet.walls.length)
          ? ui.selSet.walls.slice()
          : ((ui.sel && ui.sel.kind === "wall") ? [ui.sel.id] : []);
        var targets = sf.walls.filter(function (w) { return targetIds.indexOf(w.id) >= 0; });
        if (!targets.length) { return; }
        var rawT = $("yp-wl-t") ? String($("yp-wl-t").value || "").trim() : "";
        var hasT = rawT !== "" && isFinite(parseFloat(rawT));
        var newT = hasT ? Math.max(0.05, parseFloat(rawT)) : null;
        var rawH = $("yp-wl-hmax") ? String($("yp-wl-hmax").value || "").trim() : "";
        var hasH = rawH !== "" && isFinite(parseFloat(rawH));
        var newH = hasH ? Math.max(0, Math.min(20, parseFloat(rawH))) : null;
        var mv = $("yp-mat") ? $("yp-mat").value : "__mixed__";
        var newMat = (mv && mv !== "__mixed__") ? matFromKey(mv) : null;
        if (!hasT && !newMat && !hasH) { return; }
        pushUndo();
        targets.forEach(function (wl) {
          if (hasT) { wl.t = newT; }
          if (newMat) { wl.mat = newMat; }
          if (hasH) { wl.meshHmax = newH; }
        });
        if (targets.length > 1) { ui.lastSummaryMsg = "已批量修改 " + targets.length + " 片剪力墙属性。"; }
        recompileAndSync();
      });
    }
    var bAddOp = $("yp-add-op");
    if (bAddOp) {
      bAddOp.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf || !ui.sel) { return; }
        pushUndo();
        FrameYJK.addWallOpening(sf, ui.sel.id, {
          width: num($("yp-op-w") && $("yp-op-w").value, 1.8),
          height: num($("yp-op-h") && $("yp-op-h").value, 2.2),
          xOff: num($("yp-op-x") && $("yp-op-x").value, 2.0),
          zBot: num($("yp-op-z") && $("yp-op-z").value, 0.0)
        });
        recompileAndSync();
      });
    }
    document.querySelectorAll("#yjkManagerCard .yp-del-op").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var wl = sf && ui.sel && sf.walls.filter(function (w) { return w.id === ui.sel.id; })[0];
        if (!wl || !Array.isArray(wl.openings)) { return; }
        pushUndo();
        wl.openings.splice(parseInt(this.getAttribute("data-oi"), 10), 1);
        recompileAndSync();
      });
    });
    var bAppBr = $("yp-apply-br");
    if (bAppBr) {
      bAppBr.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var targetIds = (ui.selSet && ui.selSet.braces && ui.selSet.braces.length)
          ? ui.selSet.braces.slice()
          : ((ui.sel && ui.sel.kind === "brace") ? [ui.sel.id] : []);
        var targets = sf.braces.filter(function (b) { return targetIds.indexOf(b.id) >= 0; });
        if (!targets.length) { return; }
        var brSecSel = $("yp-br-sec");
        var shouldSec = (targets.length === 1) || (brSecSel ? (brSecSel.value !== "__mixed__" || !!ui._secTouched["yp-br"]) : true);
        var brSec = (shouldSec && global.FrameModelUI && global.FrameModelUI.readCompactSec && $("yp-br-stype"))
          ? global.FrameModelUI.readCompactSec("yp-br") : null;
        var mv = $("yp-mat") ? $("yp-mat").value : "__mixed__";
        var newMat = (mv && mv !== "__mixed__") ? matFromKey(mv) : null;
        if (!brSec && !newMat) { return; }
        pushUndo();
        targets.forEach(function (br) {
          if (brSec) { br.sec = cloneSecObj(brSec, 0.2, 0.3); }
          if (newMat) { br.mat = newMat; }
        });
        if (targets.length > 1) { ui.lastSummaryMsg = "已批量修改 " + targets.length + " 根层内斜撑属性。"; }
        recompileAndSync();
      });
    }
    var bAppSl = $("yp-apply-sl");
    if (bAppSl) {
      bAppSl.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var targetIds = (ui.selSet && ui.selSet.slabs && ui.selSet.slabs.length)
          ? ui.selSet.slabs.slice()
          : ((ui.sel && ui.sel.kind === "slab") ? [ui.sel.id] : []);
        var targets = sf.slabs.filter(function (s) { return targetIds.indexOf(s.id) >= 0; });
        if (!targets.length) { return; }
        var rawT = $("yp-sl-t") ? String($("yp-sl-t").value || "").trim() : "";
        var rawH = $("yp-sl-hmax") ? String($("yp-sl-hmax").value || "").trim() : "";
        var rawD = $("yp-sl-d") ? String($("yp-sl-d").value || "").trim() : "";
        var rawL = $("yp-sl-l") ? String($("yp-sl-l").value || "").trim() : "";
        var hasT = rawT !== "" && isFinite(parseFloat(rawT));
        var hasH = rawH !== "" && isFinite(parseFloat(rawH));
        var hasD = rawD !== "" && isFinite(parseFloat(rawD));
        var hasL = rawL !== "" && isFinite(parseFloat(rawL));
        var newMode = $("yp-sl-mode") ? $("yp-sl-mode").value : "";
        var hasMode = !!(newMode && newMode !== "__mixed__");
        var hasOpenEl = !!$("yp-sl-open");
        var hasCantEl = !!$("yp-sl-cant");
        if (!hasT && !hasH && !hasD && !hasL && !hasMode && !hasOpenEl && !hasCantEl) { return; }
        var newT = hasT ? Math.max(0.05, parseFloat(rawT)) : null;
        var newH = hasH ? Math.max(0, Math.min(20, parseFloat(rawH))) : null;
        var newD = hasD ? parseFloat(rawD) : null;
        var newL = hasL ? parseFloat(rawL) : null;
        var newOpen = hasOpenEl ? !!$("yp-sl-open").checked : null;
        var newCant = hasCantEl ? !!$("yp-sl-cant").checked : null;
        pushUndo();
        targets.forEach(function (sl) {
          if (hasT) { sl.t = newT; }
          if (hasH) { sl.meshHmax = newH; }
          if (hasMode) { sl.loadMode = newMode; }
          if (newOpen !== null) { sl.isOpening = newOpen; }
          if (newCant !== null) { sl.isCantilever = newCant; }
          sl.loads = sl.loads || {};
          if (hasD) { sl.loads.D = newD; }
          if (hasL) { sl.loads.L = newL; }
        });
        if (targets.length > 1) {
          ui.lastSummaryMsg = "已批量修改 " + targets.length + " 块楼板荷载与属性。";
        }
        recompileAndSync();
        if (host && host.ensureGravityEditCase) { host.ensureGravityEditCase({ forceIfNotDL: true }); }
        if (host) { host.draw(); }
      });
    }
    var bAppBCol = $("yp-apply-bcol");
    if (bAppBCol) {
      bAppBCol.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var selCols = sf.columns.filter(function (c) { return isSelected("cols", c.id); });
        if (!selCols.length) { return; }
        var secSel = $("yp-bcol-sec");
        var shouldSec = secSel ? (secSel.value !== "__mixed__" || !!ui._secTouched["yp-bcol"]) : !!ui._secTouched["yp-bcol"];
        var sec = (shouldSec && global.FrameModelUI && global.FrameModelUI.readCompactSec && $("yp-bcol-stype"))
          ? global.FrameModelUI.readCompactSec("yp-bcol") : null;
        var mv = $("yp-bmat") ? $("yp-bmat").value : "__mixed__";
        var mat = (mv && mv !== "__mixed__") ? matFromKey(mv) : null;
        var rawDzt = $("yp-bcol-dzt") ? String($("yp-bcol-dzt").value || "").trim() : "";
        var rawEx = $("yp-bcol-ex") ? String($("yp-bcol-ex").value || "").trim() : "";
        var rawEy = $("yp-bcol-ey") ? String($("yp-bcol-ey").value || "").trim() : "";
        var hasDzt = rawDzt !== "" && isFinite(parseFloat(rawDzt));
        var hasEx = rawEx !== "" && isFinite(parseFloat(rawEx));
        var hasEy = rawEy !== "" && isFinite(parseFloat(rawEy));
        var bcVal = $("yp-bcol-bc") ? $("yp-bcol-bc").value : "__mixed__";
        var hasBc = !!(bcVal && bcVal !== "__mixed__");
        var rbVal = $("yp-bcol-rb") ? $("yp-bcol-rb").value : "__mixed__";
        var rtVal = $("yp-bcol-rt") ? $("yp-bcol-rt").value : "__mixed__";
        var curProj = getProj();
        pushUndo();
        selCols.forEach(function (c) {
          if (sec) { c.sec = cloneSecObj(sec, 0.5, 0.5); }
          if (mat) { c.mat = mat; }
          if (hasDzt) { c.dzTop = parseFloat(rawDzt); }
          if (hasEx) { c.eccX = parseFloat(rawEx); }
          if (hasEy) { c.eccY = parseFloat(rawEy); }
          if (rbVal === "1" || rbVal === "0") { c.releaseBot = (rbVal === "1"); }
          if (rtVal === "1" || rtVal === "0") { c.releaseTop = (rtVal === "1"); }
          if (hasBc && curProj) {
            var bi = colBcInfo(curProj, sf, c);
            if (bi.bcOvKey) {
              if (!curProj.nodeBcOverrides || typeof curProj.nodeBcOverrides !== "object") { curProj.nodeBcOverrides = {}; }
              if (bcVal === "auto") { delete curProj.nodeBcOverrides[bi.bcOvKey]; }
              else if (bcVal === "fixed3d") { curProj.nodeBcOverrides[bi.bcOvKey] = { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true }; }
              else if (bcVal === "pin3d") { curProj.nodeBcOverrides[bi.bcOvKey] = { ux: true, uy: true, uz: true, rx: false, ry: false, rz: false }; }
              else if (bcVal === "free") { curProj.nodeBcOverrides[bi.bcOvKey] = { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false }; }
            }
          }
        });
        ui.lastSummaryMsg = "已批量修改 " + selCols.length + " 根柱属性。";
        recompileAndSync();
      });
    }
    var bAppBBm = $("yp-apply-bbm");
    if (bAppBBm) {
      bAppBBm.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        var selBms = sf.beams.filter(function (bm) { return isSelected("beams", bm.id); });
        if (!selBms.length) { return; }
        var secSel = $("yp-bbm-sec");
        var shouldSec = secSel ? (secSel.value !== "__mixed__" || !!ui._secTouched["yp-bbm"]) : !!ui._secTouched["yp-bbm"];
        var sec = (shouldSec && global.FrameModelUI && global.FrameModelUI.readCompactSec && $("yp-bbm-stype"))
          ? global.FrameModelUI.readCompactSec("yp-bbm") : null;
        var mv = $("yp-bmat") ? $("yp-bmat").value : "__mixed__";
        var mat = (mv && mv !== "__mixed__") ? matFromKey(mv) : null;
        var raVal = $("yp-bbm-ra") ? $("yp-bbm-ra").value : "__mixed__";
        var rbVal = $("yp-bbm-rb") ? $("yp-bbm-rb").value : "__mixed__";
        pushUndo();
        selBms.forEach(function (bm) {
          if (sec) { bm.sec = cloneSecObj(sec, 0.3, 0.6); }
          if (mat) { bm.mat = mat; }
          if (raVal === "1" || raVal === "0") { bm.releaseA = (raVal === "1"); }
          if (rbVal === "1" || rbVal === "0") { bm.releaseB = (rbVal === "1"); }
        });
        ui.lastSummaryMsg = "已批量修改 " + selBms.length + " 根梁属性。";
        recompileAndSync();
      });
    }

    // 10) 编辑页：通用变换按钮（移动 / 拷贝阵列 / 镜像 / 删除 / 取消选中）
    function syncXformInputs() {
      if ($("yx-dx")) { ui.xform.dx = num($("yx-dx").value, 0); }
      if ($("yx-dy")) { ui.xform.dy = num($("yx-dy").value, 0); }
      if ($("yx-cnt")) { ui.xform.count = Math.max(1, parseInt($("yx-cnt").value, 10) || 1); }
      if ($("yx-keep")) { ui.xform.keepSource = !!$("yx-keep").checked; }
    }
    var bXMove = $("yx-move");
    if (bXMove) {
      bXMove.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf || !hasAnySel()) { return; }
        syncXformInputs();
        if (Math.hypot(ui.xform.dx, ui.xform.dy) < 1e-6) { return; }
        pushUndo();
        FrameYJK.moveStdSelection(proj, sf, ui.selSet, ui.xform.dx, ui.xform.dy);
        ui.lastSummaryMsg = "已移动所选对象 (Δx=" + ui.xform.dx + "m, Δy=" + ui.xform.dy + "m)。";
        recompileAndSync();
      });
    }
    var bXCopy = $("yx-copy");
    if (bXCopy) {
      bXCopy.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf || !hasAnySel()) { return; }
        syncXformInputs();
        if (Math.hypot(ui.xform.dx, ui.xform.dy) < 1e-6) { return; }
        pushUndo();
        var created = FrameYJK.copyStdSelection(proj, sf, ui.selSet, ui.xform.dx, ui.xform.dy, ui.xform.count);
        ui.selSet = created;
        syncLegacySel(); syncSelBar();
        ui.lastSummaryMsg = "已拷贝/阵列 " + ui.xform.count + " 份（新增 " + totalSelCount() + " 项）。";
        recompileAndSync();
      });
    }
    var bXMirX = $("yx-mir-x");
    if (bXMirX) {
      bXMirX.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var bb = computeSelectionBBox(proj, sf, ui.selSet);
        if (!sf || !bb) { return; }
        syncXformInputs();
        var axisX = Math.abs(bb.maxX - bb.minX) > 1e-4 ? bb.maxX : (bb.cx + (ui.xform.dx || 3) / 2);
        pushUndo();
        var created = FrameYJK.mirrorStdSelection(proj, sf, ui.selSet, { x: axisX, y: bb.cy - 1 }, { x: axisX, y: bb.cy + 1 }, ui.xform.keepSource);
        ui.selSet = created;
        syncLegacySel(); syncSelBar();
        ui.lastSummaryMsg = "已沿 X=" + axisX.toFixed(2) + "m 左右镜像。";
        recompileAndSync();
      });
    }
    var bXMirY = $("yx-mir-y");
    if (bXMirY) {
      bXMirY.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var bb = computeSelectionBBox(proj, sf, ui.selSet);
        if (!sf || !bb) { return; }
        syncXformInputs();
        var axisY = Math.abs(bb.maxY - bb.minY) > 1e-4 ? bb.maxY : (bb.cy + (ui.xform.dy || 3) / 2);
        pushUndo();
        var created = FrameYJK.mirrorStdSelection(proj, sf, ui.selSet, { x: bb.cx - 1, y: axisY }, { x: bb.cx + 1, y: axisY }, ui.xform.keepSource);
        ui.selSet = created;
        syncLegacySel(); syncSelBar();
        ui.lastSummaryMsg = "已沿 Y=" + axisY.toFixed(2) + "m 上下镜像。";
        recompileAndSync();
      });
    }
    var bDel = $("yp-del-sel");
    if (bDel) { bDel.addEventListener("click", deleteSelectedPlanItem); }
    var bClrSel = $("yp-clr-sel");
    if (bClrSel) {
      bClrSel.addEventListener("click", function () {
        clearSelSet();
        renderManagerPanel();
        if (host) { host.draw(); }
      });
    }
  }

  function deleteSelectedPlanItem() {
    var proj = getProj();
    var sf = getActiveStdFloor();
    if (!proj || !sf || !hasAnySel()) { return; }
    pushUndo();
    var nDel = FrameYJK.deleteStdSelection(proj, sf, ui.selSet);
    clearSelSet();
    ui.lastSummaryMsg = "已删除 " + nDel + " 个对象（Ctrl+Z 可撤销）。";
    recompileAndSync();
  }

  /* ==================== 3. 0号大窗：YJK 2D 标准层平面渲染器 ==================== */

  function fitPlanView() {
    ui.cam = { zoom: 1, px: 0, py: 0 };
  }

  function computePlanTransform(proj, sf, cw, ch) {
    var xs = [], ys = [];
    FrameYJK.gridLinesOf(proj).forEach(function (ln) {
      xs.push(ln.x1, ln.x2); ys.push(ln.y1, ln.y2);
    });
    (sf && sf.nodes || []).forEach(function (n) { xs.push(n.x); ys.push(n.y); });
    if (!xs.length) { xs = [0, 12]; ys = [0, 12]; }
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    var spanX = Math.max(2, maxX - minX), spanY = Math.max(2, maxY - minY);
    var padX = spanX * 0.26 + 1.6, padY = spanY * 0.26 + 1.6;
    var X0 = minX - padX, X1 = maxX + padX, Y0 = minY - padY, Y1 = maxY + padY;
    var bs0 = Math.min((cw * 0.86) / (X1 - X0), (ch * 0.84) / (Y1 - Y0));
    if (!isFinite(bs0) || bs0 <= 0) { bs0 = 30; }
    var z = Math.max(0.2, Math.min(20, ui.cam.zoom || 1));
    var ox = ui.cam.px || 0, oy = ui.cam.py || 0;
    var bs = bs0 * z;
    var xb0 = (cw - (X1 - X0) * bs0) / 2, yb0 = (ch - (Y1 - Y0) * bs0) / 2;
    function toX(x) { return cw / 2 + (xb0 + (x - X0) * bs0 - cw / 2) * z + ox; }
    function toY(y) { return ch / 2 + (yb0 + (Y1 - y) * bs0 - ch / 2) * z + oy; }
    function fromX(px) { return X0 + ((px - ox - cw / 2) / z + cw / 2 - xb0) / bs0; }
    function fromY(py) { return Y1 - ((py - oy - ch / 2) / z + ch / 2 - yb0) / bs0; }
    return { toX: toX, toY: toY, fromX: fromX, fromY: fromY, bs: bs, bs0: bs0, cw: cw, ch: ch, X0: X0, X1: X1, Y0: Y0, Y1: Y1 };
  }

  function drawSlabYieldLines(ctx, pts, mode, toX, toY, strokeCol) {
    if (pts.length !== 4 || mode === "femShell" || mode === "none") { return; }
    ctx.save();
    ctx.strokeStyle = strokeCol;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    if (mode === "oneWayX" || mode === "oneWayY") {
      // 单向板双箭头指示
      var cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
      var cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
      var dx = mode === "oneWayX" ? 0.8 : 0;
      var dy = mode === "oneWayY" ? 0.8 : 0;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(toX(cx - dx), toY(cy - dy));
      ctx.lineTo(toX(cx + dx), toY(cy + dy));
      ctx.stroke();
    } else {
      // 双向板 45° 塑性铰线示意
      var L0 = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      var L1 = Math.hypot(pts[2].x - pts[1].x, pts[2].y - pts[1].y);
      var p0 = pts[0], p1 = pts[1], p2 = pts[2], p3 = pts[3];
      var m1, m2;
      if (L0 >= L1) {
        var r = Math.min(0.48, 0.5 * L1 / (L0 || 1));
        m1 = { x: p0.x + (p1.x - p0.x) * r + (p3.x - p0.x) * 0.5, y: p0.y + (p1.y - p0.y) * r + (p3.y - p0.y) * 0.5 };
        m2 = { x: p0.x + (p1.x - p0.x) * (1 - r) + (p3.x - p0.x) * 0.5, y: p0.y + (p1.y - p0.y) * (1 - r) + (p3.y - p0.y) * 0.5 };
        ctx.beginPath();
        ctx.moveTo(toX(p0.x), toY(p0.y)); ctx.lineTo(toX(m1.x), toY(m1.y));
        ctx.moveTo(toX(p3.x), toY(p3.y)); ctx.lineTo(toX(m1.x), toY(m1.y));
        ctx.moveTo(toX(m1.x), toY(m1.y)); ctx.lineTo(toX(m2.x), toY(m2.y));
        ctx.moveTo(toX(p1.x), toY(p1.y)); ctx.lineTo(toX(m2.x), toY(m2.y));
        ctx.moveTo(toX(p2.x), toY(p2.y)); ctx.lineTo(toX(m2.x), toY(m2.y));
        ctx.stroke();
      } else {
        var r2 = Math.min(0.48, 0.5 * L0 / (L1 || 1));
        m1 = { x: p0.x + (p1.x - p0.x) * 0.5 + (p3.x - p0.x) * r2, y: p0.y + (p1.y - p0.y) * 0.5 + (p3.y - p0.y) * r2 };
        m2 = { x: p0.x + (p1.x - p0.x) * 0.5 + (p3.x - p0.x) * (1 - r2), y: p0.y + (p1.y - p0.y) * 0.5 + (p3.y - p0.y) * (1 - r2) };
        ctx.beginPath();
        ctx.moveTo(toX(p0.x), toY(p0.y)); ctx.lineTo(toX(m1.x), toY(m1.y));
        ctx.moveTo(toX(p1.x), toY(p1.y)); ctx.lineTo(toX(m1.x), toY(m1.y));
        ctx.moveTo(toX(m1.x), toY(m1.y)); ctx.lineTo(toX(m2.x), toY(m2.y));
        ctx.moveTo(toX(p3.x), toY(p3.y)); ctx.lineTo(toX(m2.x), toY(m2.y));
        ctx.moveTo(toX(p2.x), toY(p2.y)); ctx.lineTo(toX(m2.x), toY(m2.y));
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 为全楼模式下的指定自然层构建有效楼层视图（合并 Layer 3 构件/板/墙/荷载覆写与排除，不污染标准层原数据）
  function buildEffectiveStoryFloor(proj, st) {
    if (!proj || !st) { return null; }
    var baseSf = FrameYJK.stdFloorById ? FrameYJK.stdFloorById(proj, st.stdFloorId) : null;
    if (!baseSf) { return null; }
    var ex = st.exclusions || {};
    var exCols = ex.columns || [], exBeams = ex.beams || [], exWalls = ex.walls || [], exBraces = ex.braces || [], exSlabs = ex.slabs || [];
    var ovM = (proj.storyOverrides && proj.storyOverrides.members) || {};
    var ovS = (proj.storyOverrides && proj.storyOverrides.slabs) || {};
    var ovW = (proj.storyOverrides && proj.storyOverrides.walls) || {};
    var ovML = (proj.storyLoadOverrides && proj.storyLoadOverrides.memberLoads) || {};
    var ovNL = (proj.storyLoadOverrides && proj.storyLoadOverrides.nodeLoads) || {};

    var cols = [];
    (baseSf.columns || []).forEach(function (c) {
      if (exCols.indexOf(c.id) >= 0) { return; }
      var o = ovM[st.id + ":" + c.id];
      if (!o) { cols.push(c); return; }
      var cc = Object.assign({}, c);
      if (o.sec) { cc.sec = o.sec; }
      if (o.mat) { cc.mat = o.mat; }
      if (o.releaseA !== undefined) { cc.releaseBot = !!o.releaseA; }
      if (o.releaseB !== undefined) { cc.releaseTop = !!o.releaseB; }
      cc._isL3Ov = true;
      cols.push(cc);
    });

    var beams = [];
    (baseSf.beams || []).forEach(function (b) {
      if (exBeams.indexOf(b.id) >= 0) { return; }
      var o = ovM[st.id + ":" + b.id];
      var ol = ovML[st.id + ":" + b.id];
      if (!o && !ol) { beams.push(b); return; }
      var bb = Object.assign({}, b);
      if (o) {
        if (o.sec) { bb.sec = o.sec; }
        if (o.mat) { bb.mat = o.mat; }
        if (o.releaseA !== undefined) { bb.releaseA = !!o.releaseA; }
        if (o.releaseB !== undefined) { bb.releaseB = !!o.releaseB; }
        bb._isL3Ov = true;
      }
      if (ol && typeof ol === "object") {
        var nextL = Object.assign({}, b.loads || {});
        Object.keys(ol).forEach(function (cid) { nextL[cid] = ol[cid]; });
        bb.loads = nextL;
        bb._isL3LoadOv = true;
      }
      beams.push(bb);
    });

    var walls = [];
    (baseSf.walls || []).forEach(function (w) {
      if (exWalls.indexOf(w.id) >= 0) { return; }
      var o = ovW[st.id + ":" + w.id];
      if (!o) { walls.push(w); return; }
      var ww = Object.assign({}, w);
      if (isFinite(o.t)) { ww.t = o.t; }
      if (o.mat) { ww.mat = o.mat; }
      ww._isL3Ov = true;
      walls.push(ww);
    });

    var braces = [];
    (baseSf.braces || []).forEach(function (br) {
      if (exBraces.indexOf(br.id) >= 0) { return; }
      var o = ovM[st.id + ":" + br.id];
      if (!o) { braces.push(br); return; }
      var r2 = Object.assign({}, br);
      if (o.sec) { r2.sec = o.sec; }
      if (o.mat) { r2.mat = o.mat; }
      r2._isL3Ov = true;
      braces.push(r2);
    });

    var slabs = [];
    (baseSf.slabs || []).forEach(function (sl) {
      if (exSlabs.indexOf(sl.id) >= 0) { return; }
      var o = ovS[st.id + ":" + sl.id];
      if (!o) { slabs.push(sl); return; }
      var ss = Object.assign({}, sl);
      if (isFinite(o.t)) { ss.t = o.t; }
      if (o.mat) { ss.mat = o.mat; }
      if (o.loadMode) { ss.loadMode = o.loadMode; }
      if (o.loads && typeof o.loads === "object") {
        ss.loads = Object.assign({}, sl.loads || {}, o.loads);
      }
      ss._isL3Ov = true;
      ss._isL3LoadOv = !!(o.loads && typeof o.loads === "object") || (isFinite(o.t) && o.t !== sl.t && !!(proj && proj.autoSlabSelfWeight)) || !!o.loadMode;
      slabs.push(ss);
    });

    var nlMerged = {};
    var nlOvIds = {};
    if (baseSf.nodeLoads && typeof baseSf.nodeLoads === "object") {
      Object.keys(baseSf.nodeLoads).forEach(function (cid) {
        nlMerged[cid] = Object.assign({}, baseSf.nodeLoads[cid]);
      });
    }
    var pfxNL = st.id + ":";
    Object.keys(ovNL).forEach(function (k) {
      if (k.indexOf(pfxNL) !== 0) { return; }
      var parts = k.split(":");
      var ndId = parts[1];
      if (!ndId || (parts[2] && parts[2] !== "top")) { return; }
      var byCase = ovNL[k] || {};
      var hasAnyOv = false;
      Object.keys(byCase).forEach(function (cid) {
        if (!nlMerged[cid]) { nlMerged[cid] = {}; }
        nlMerged[cid][ndId] = byCase[cid];
        hasAnyOv = true;
      });
      if (hasAnyOv) { nlOvIds[ndId] = true; }
    });

    return {
      id: baseSf.id,
      name: baseSf.name,
      defaultHeight: st.height || baseSf.defaultHeight,
      nodes: baseSf.nodes || [],
      columns: cols,
      beams: beams,
      walls: walls,
      braces: braces,
      slabs: slabs,
      nodeLoads: nlMerged,
      _l3NodeLoadOvIds: nlOvIds,
      _storyMeta: st
    };
  }

  function buildStorySelMatcher(storyId, storyOpts) {
    var selM = {}, selC = {}, selB = {}, selW = {}, selS = {}, selN = {};
    var cmap = storyOpts && storyOpts.compileMap;
    if (cmap) {
      var mSel = storyOpts.selMembers || {};
      Object.keys(mSel).forEach(function (mid) {
        if (!mSel[mid]) { return; }
        var ci = cmap.members && cmap.members[mid];
        if (!ci || ci.storyId !== storyId || !ci.itemId) { return; }
        if (ci.source === "stdCol") { selC[ci.itemId] = true; }
        else if (ci.source === "stdBrace") { selB[ci.itemId] = true; }
        else { selM[ci.itemId] = true; }
      });
      var aSel = storyOpts.selAreas || {};
      Object.keys(aSel).forEach(function (aid) {
        if (!aSel[aid]) { return; }
        var ciA = cmap.areas && cmap.areas[aid];
        if (!ciA || ciA.storyId !== storyId || !ciA.itemId) { return; }
        if (ciA.source === "stdWall") { selW[ciA.itemId] = true; }
        else if (ciA.source === "stdSlab") { selS[ciA.itemId] = true; }
      });
      var nSel = storyOpts.selNodes || {};
      Object.keys(nSel).forEach(function (nid) {
        if (!nSel[nid]) { return; }
        var ciN = cmap.nodes && cmap.nodes[nid];
        if (!ciN || ciN.storyId !== storyId || !ciN.stdNodeId) { return; }
        selN[ciN.stdNodeId] = true;
      });
    }
    var ySl = storyOpts && storyOpts.selYjkSlab;
    if (ySl && ySl.storyId === storyId && ySl.slabId) { selS[ySl.slabId] = true; }
    return function (kind, id) {
      if (kind === "cols") { return !!selC[id]; }
      if (kind === "beams") { return !!selM[id]; }
      if (kind === "braces") { return !!selB[id]; }
      if (kind === "walls") { return !!selW[id]; }
      if (kind === "slabs") { return !!selS[id]; }
      if (kind === "nodes") { return !!selN[id]; }
      return false;
    };
  }

  function drawStoryPlanView(cvId, storyId, storyOpts) {
    var proj = getProj();
    if (!proj || !host) { return false; }
    var sa = proj.storyAssembly || [];
    if (!sa.length) { return false; }
    var st = storyId ? sa.filter(function (s) { return s.id === storyId; })[0] : sa[0];
    if (!st) { st = sa[0]; }
    var effSf = buildEffectiveStoryFloor(proj, st);
    if (!effSf) { return false; }
    drawPlanView(cvId, Object.assign({ story: st, effSf: effSf }, storyOpts || {}));
    return true;
  }

  function drawPlanGridAndDims(ctx, proj, toX, toY, gScale, light, isSelFn) {
    var axR = clamp(11 * gScale, 6, 28);
    var axFont = +(clamp(10.5 * gScale, 6, 28)).toFixed(1);
    var g0Dim = (ui.showDims !== false && proj.grids && proj.grids.length && Math.abs(num(proj.grids[0].angleDeg, 0)) < 1e-2) ? proj.grids[0] : null;
    var dimFont = +(clamp(9.5 * gScale, 7, 16)).toFixed(1);
    var dimOff1 = Math.max(18, Math.round(22 * gScale));
    var dimGap2 = Math.max(19, Math.round(dimFont + 9));
    var dimOff2 = dimOff1 + dimGap2;
    var dimTick = clamp(3.5 * gScale, 2.5, 6);
    var baseGridExt = g0Dim ? (dimOff2 + Math.ceil(dimFont) + 8) : 22;
    var lines = FrameYJK.gridLinesOf(proj);
    ctx.save();
    if (g0Dim) {
      var ox0 = num(g0Dim.origin && g0Dim.origin.x, 0), oy0 = num(g0Dim.origin && g0Dim.origin.y, 0);
      var xsD = [ox0], ysD = [oy0];
      (g0Dim.xSpacings || []).forEach(function (sp) { xsD.push(xsD[xsD.length - 1] + num(sp, 0)); });
      (g0Dim.ySpacings || []).forEach(function (sp) { ysD.push(ysD[ysD.length - 1] + num(sp, 0)); });
      var dimCol = light ? "rgba(71,85,105,0.78)" : "rgba(148,163,184,0.68)";
      var extCol = light ? "rgba(100,116,139,0.40)" : "rgba(148,163,184,0.32)";
      ctx.setLineDash([]);
      ctx.font = "500 " + dimFont + "px Consolas, Segoe UI";
      ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      if (xsD.length >= 2) {
        var yEdgeB = toY(ysD[0]);
        var yBotScr = yEdgeB + dimOff1;
        var yTotScr = yEdgeB + dimOff2;
        ctx.strokeStyle = extCol; ctx.lineWidth = 0.75;
        for (var xeI = 0; xeI < xsD.length; xeI++) {
          var sxe = toX(xsD[xeI]);
          var endExtY = (xeI === 0 || xeI === xsD.length - 1) ? (yTotScr + 4) : (yBotScr + 4);
          ctx.beginPath(); ctx.moveTo(sxe, yEdgeB + 6); ctx.lineTo(sxe, endExtY); ctx.stroke();
        }
        ctx.strokeStyle = dimCol; ctx.fillStyle = dimCol; ctx.lineWidth = 0.9;
        ctx.beginPath(); ctx.moveTo(toX(xsD[0]), yBotScr); ctx.lineTo(toX(xsD[xsD.length - 1]), yBotScr); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(toX(xsD[0]), yTotScr); ctx.lineTo(toX(xsD[xsD.length - 1]), yTotScr); ctx.stroke();
        for (var xiD = 0; xiD < xsD.length; xiD++) {
          var sxD = toX(xsD[xiD]);
          ctx.beginPath(); ctx.moveTo(sxD - dimTick, yBotScr + dimTick); ctx.lineTo(sxD + dimTick, yBotScr - dimTick); ctx.stroke();
          if (xiD === 0 || xiD === xsD.length - 1) {
            ctx.beginPath(); ctx.moveTo(sxD - dimTick, yTotScr + dimTick); ctx.lineTo(sxD + dimTick, yTotScr - dimTick); ctx.stroke();
          }
          if (xiD < xsD.length - 1) {
            var spanX = xsD[xiD + 1] - xsD[xiD];
            ctx.fillText(Math.round(spanX * 1000) + "", 0.5 * (sxD + toX(xsD[xiD + 1])), yBotScr - 2.5);
          }
        }
        ctx.fillText(Math.round((xsD[xsD.length - 1] - xsD[0]) * 1000) + "", 0.5 * (toX(xsD[0]) + toX(xsD[xsD.length - 1])), yTotScr - 2.5);
      }
      if (ysD.length >= 2) {
        var xEdgeL = toX(xsD[0]);
        var xLftScr = xEdgeL - dimOff1;
        var xTotScr = xEdgeL - dimOff2;
        ctx.strokeStyle = extCol; ctx.lineWidth = 0.75;
        for (var yeI = 0; yeI < ysD.length; yeI++) {
          var sye = toY(ysD[yeI]);
          var endExtX = (yeI === 0 || yeI === ysD.length - 1) ? (xTotScr - 4) : (xLftScr - 4);
          ctx.beginPath(); ctx.moveTo(xEdgeL - 6, sye); ctx.lineTo(endExtX, sye); ctx.stroke();
        }
        ctx.strokeStyle = dimCol; ctx.fillStyle = dimCol; ctx.lineWidth = 0.9;
        ctx.beginPath(); ctx.moveTo(xLftScr, toY(ysD[0])); ctx.lineTo(xLftScr, toY(ysD[ysD.length - 1])); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(xTotScr, toY(ysD[0])); ctx.lineTo(xTotScr, toY(ysD[ysD.length - 1])); ctx.stroke();
        for (var yiD = 0; yiD < ysD.length; yiD++) {
          var syD = toY(ysD[yiD]);
          ctx.beginPath(); ctx.moveTo(xLftScr - dimTick, syD + dimTick); ctx.lineTo(xLftScr + dimTick, syD - dimTick); ctx.stroke();
          if (yiD === 0 || yiD === ysD.length - 1) {
            ctx.beginPath(); ctx.moveTo(xTotScr - dimTick, syD + dimTick); ctx.lineTo(xTotScr + dimTick, syD - dimTick); ctx.stroke();
          }
          if (yiD < ysD.length - 1) {
            var spanY = ysD[yiD + 1] - ysD[yiD];
            ctx.save();
            ctx.translate(xLftScr - 3, 0.5 * (syD + toY(ysD[yiD + 1])));
            ctx.rotate(-Math.PI / 2);
            ctx.fillText(Math.round(spanY * 1000) + "", 0, 0);
            ctx.restore();
          }
        }
        ctx.save();
        ctx.translate(xTotScr - 3, 0.5 * (toY(ysD[0]) + toY(ysD[ysD.length - 1])));
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(Math.round((ysD[ysD.length - 1] - ysD[0]) * 1000) + "", 0, 0);
        ctx.restore();
      }
    }
    lines.forEach(function (ln) {
      var isAux = ln.gridId === "AXIS";
      var isBaseG = !isAux && g0Dim && ln.gridId === g0Dim.id;
      var isSelAx = isAux && isSelFn && isSelFn("axes", ln.id);
      var x1 = toX(ln.x1), y1 = toY(ln.y1), x2 = toX(ln.x2), y2 = toY(ln.y2);
      var dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      var ux = dx / len, uy = dy / len;
      var extStart = isBaseG ? baseGridExt : (isAux ? 14 : 22);
      var extEnd = isAux ? 14 : 22;
      if (isSelAx) {
        ctx.strokeStyle = "#ef4444"; ctx.lineWidth = 2.4; ctx.setLineDash([8, 4]);
      } else if (isAux) {
        ctx.strokeStyle = light ? "rgba(217,119,6,0.72)" : "rgba(251,191,36,0.68)";
        ctx.lineWidth = 1.4; ctx.setLineDash([6, 3, 2, 3]);
      } else {
        ctx.strokeStyle = light ? "rgba(100,116,139,0.42)" : "rgba(148,163,184,0.28)";
        ctx.lineWidth = 1; ctx.setLineDash([8, 4, 2, 4]);
      }
      ctx.beginPath();
      ctx.moveTo(x1 - ux * extStart, y1 - uy * extStart);
      ctx.lineTo(x2 + ux * extEnd, y2 + uy * extEnd);
      ctx.stroke();
      ctx.setLineDash([]);
      var bx = x1 - ux * (extStart + axR + 2), by = y1 - uy * (extStart + axR + 2);
      ctx.fillStyle = isSelAx ? "#ef4444" : (light ? "#ffffff" : "#1e2430");
      ctx.strokeStyle = isSelAx ? "#fca5a5" : (isAux ? "#f59e0b" : (light ? "#64748b" : "#94a3b8"));
      ctx.lineWidth = isAux ? 1.4 : 1.2;
      ctx.beginPath(); ctx.arc(bx, by, axR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = isSelAx ? "#ffffff" : (isAux ? (light ? "#b45309" : "#fcd34d") : (light ? "#334155" : "#e2e8f0"));
      ctx.font = "600 " + axFont + "px Segoe UI, Microsoft YaHei";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(ln.label, bx, by);
    });
    ctx.restore();
  }

  function drawSupportPlanView(cvId, opts) {
    opts = opts || {};
    var cv = $(cvId || "cv");
    if (!cv || !host) { return false; }
    var proj = getProj();
    if (!proj) { return false; }
    var D = host.getD();
    var light = !!D.light;
    var freeSt = host.getFreeState ? host.getFreeState() : {};
    var mdl = freeSt.model || null;
    var memSec = freeSt.memSec || {};
    var supInfo = getSupportLayerInfo();
    var supNodes = supInfo.nodes || [];
    var isEmbedded = !!(opts.ctx && opts.toX && opts.toY);
    var isMainPlan = opts.isMain !== false;
    var ctx, cw, ch, toX, toY, bs;

    if (isEmbedded) {
      ctx = opts.ctx;
      cw = opts.cw || 800;
      ch = opts.ch || 600;
      toX = opts.toX;
      toY = opts.toY;
      bs = opts.bs || 30;
    } else {
      var box = (cv.parentNode && cv.parentNode.getBoundingClientRect) ? cv.parentNode : cv;
      var rect = box.getBoundingClientRect ? box.getBoundingClientRect() : { width: 800, height: 600 };
      cw = Math.max(160, rect.width); ch = Math.max(120, rect.height);
      var dpr = window.devicePixelRatio || 1;
      var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
      if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
      ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = light ? "#f8fafc" : "#14171d";
      ctx.fillRect(0, 0, cw, ch);
      var refPts = supNodes.length ? supNodes : ((proj.stdFloors && proj.stdFloors[0] && proj.stdFloors[0].nodes) || []);
      var tf = opts.tf || computePlanTransform(proj, { nodes: refPts }, cw, ch);
      ui.viewTf = tf;
      toX = tf.toX; toY = tf.toY; bs = tf.bs;
    }

    var gScale = +(D.displayScale || 1) * (isMainPlan ? 1 : 0.72);
    var symK = clamp(gScale, 0.55, 2.4);
    var planBgCol = light ? "#f8fafc" : "#14171d";
    var bmFont = +(clamp(10 * gScale, 6, 26)).toFixed(1);

    // 1. 轴网与两道尺寸线
    if (D.showAxes !== false) {
      drawPlanGridAndDims(ctx, proj, toX, toY, gScale, light, null);
    }

    // 2. 收集各支座所承托的柱截面及基础设计结果（如已计算独基）
    var colSecByNid = {};
    var nodeMapM = {};
    if (mdl && Array.isArray(mdl.nodes)) {
      mdl.nodes.forEach(function (n) { nodeMapM[n.id] = n; });
    }
    if (mdl && Array.isArray(mdl.members)) {
      mdl.members.forEach(function (m) {
        var s = memSec[m.id];
        if (!s) { return; }
        var na = m.a != null ? m.a : m.i;
        var nb = m.b != null ? m.b : m.j;
        var A = nodeMapM[na], B = nodeMapM[nb];
        var isVert = !!(A && B && Math.abs(num(A.z, 0) - num(B.z, 0)) > Math.hypot(num(A.x, 0) - num(B.x, 0), num(A.y, 0) - num(B.y, 0)) * 0.5);
        [na, nb].forEach(function (nid) {
          if (nid == null) { return; }
          if (!colSecByNid[nid] || (isVert && !colSecByNid[nid].isVert)) {
            colSecByNid[nid] = { sec: s, isVert: isVert };
          }
        });
      });
    }
    var fndMap = {};
    if (global.FrameProTools && typeof global.FrameProTools.getLastFoundationRes === "function") {
      var fRes = global.FrameProTools.getLastFoundationRes();
      if (fRes && Array.isArray(fRes.items)) {
        fRes.items.forEach(function (it) { if (it && it.nodeId != null) { fndMap[String(it.nodeId)] = it; } });
      }
    }
    var selNodes = opts.selNodes || (host.getSelNodes ? host.getSelNodes() : null) || {};
    var selectedIds = {};
    if (host.getSelectedCompiledNodes) {
      host.getSelectedCompiledNodes().forEach(function (x) { if (x && x.nid != null) { selectedIds[x.nid] = true; } });
    }
    Object.keys(selNodes).forEach(function (k) { if (selNodes[k]) { selectedIds[k] = true; } });

    // 3. 可选参考底图：首层墙/梁淡虚线轮廓（辅助识别基础位置）
    var sa0 = (proj.storyAssembly || [])[0];
    var sf0 = sa0 && FrameYJK.stdFloorById ? FrameYJK.stdFloorById(proj, sa0.stdFloorId) : ((proj.stdFloors || [])[0] || null);
    if (sf0 && sf0.nodes) {
      var nMap0 = {};
      sf0.nodes.forEach(function (n) { nMap0[n.id] = n; });
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.strokeStyle = light ? "#475569" : "#94a3b8";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      (sf0.beams || []).forEach(function (bm) {
        var A = nMap0[bm.a], B = nMap0[bm.b];
        if (!A || !B) { return; }
        ctx.beginPath(); ctx.moveTo(toX(A.x), toY(A.y)); ctx.lineTo(toX(B.x), toY(B.y)); ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = light ? "#e11d48" : "#fb7185";
      (sf0.walls || []).forEach(function (wl) {
        var A = nMap0[wl.a], B = nMap0[wl.b];
        if (!A || !B) { return; }
        ctx.beginPath(); ctx.moveTo(toX(A.x), toY(A.y)); ctx.lineTo(toX(B.x), toY(B.y)); ctx.stroke();
      });
      ctx.restore();
    }

    // 4. 绘制各支座节点（独基轮廓 + 柱截面 + 支座符号 + 编号/标高/基础尺寸）
    var hits = [];
    var padBaseR = clamp(9.5 * symK, 7, 22);
    var selCount = 0;

    supNodes.forEach(function (n) {
      var cx = toX(num(n.x, 0)), cy = toY(num(n.y, 0));
      var bc = n.bc || {};
      var isFix = !!(bc.rx || bc.ry || bc.rz);
      var isPin = !isFix && !!(bc.ux && bc.uy && bc.uz);
      var isSel = !!(selectedIds[n.id] || selectedIds[String(n.id)]);
      if (isSel) { selCount++; }
      var fIt = fndMap[String(n.id)] || null;
      var colInfo = colSecByNid[n.id] || null;
      var hitR = padBaseR;

      // 4a. 若已计算独立基础，绘制虚线基础轮廓 B×L
      if (fIt && isFinite(fIt.B) && isFinite(fIt.L)) {
        var fw = Math.max(14, fIt.B * bs);
        var fh = Math.max(14, fIt.L * bs);
        ctx.save();
        ctx.fillStyle = isSel
          ? "rgba(255, 107, 53, 0.22)"
          : (!fIt.ok ? "rgba(239, 68, 68, 0.14)" : (light ? "rgba(14, 165, 233, 0.10)" : "rgba(56, 189, 248, 0.12)"));
        ctx.strokeStyle = isSel ? "#ff6b35" : (!fIt.ok ? "#ef4444" : (light ? "#0284c7" : "#38bdf8"));
        ctx.lineWidth = isSel ? 2.4 : 1.3;
        if (!isSel) { ctx.setLineDash([5, 3]); }
        ctx.fillRect(cx - fw * 0.5, cy - fh * 0.5, fw, fh);
        ctx.strokeRect(cx - fw * 0.5, cy - fh * 0.5, fw, fh);
        ctx.setLineDash([]);
        ctx.restore();
        hitR = Math.max(hitR, Math.min(36, Math.max(fw, fh) * 0.5));
      }

      // 4b. 选中光晕（与 render3d.js drawSupport 高亮风格统一）
      if (isSel) {
        ctx.save();
        ctx.fillStyle = "rgba(255, 107, 53, 0.26)";
        ctx.strokeStyle = "#ff6b35";
        ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.arc(cx, cy, padBaseR * 1.65, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.restore();
      }

      // 4c. 支座平面符号（刚接：双框矩形垫块；铰接：圆圈+三角十字；部分约束：菱形）
      ctx.save();
      var supStroke = isSel ? "#ff6b35" : (light ? "#d97706" : "#f59e0b");
      var supFill = isSel ? "rgba(255,107,53,0.34)" : (light ? "rgba(245,158,11,0.16)" : "rgba(245,158,11,0.20)");
      if (isFix) {
        var rS = padBaseR;
        ctx.fillStyle = supFill;
        ctx.strokeStyle = supStroke;
        ctx.lineWidth = isSel ? 2.2 : 1.4;
        ctx.fillRect(cx - rS, cy - rS, rS * 2, rS * 2);
        ctx.strokeRect(cx - rS, cy - rS, rS * 2, rS * 2);
        ctx.beginPath();
        ctx.moveTo(cx - rS, cy - rS); ctx.lineTo(cx + rS, cy + rS);
        ctx.moveTo(cx + rS, cy - rS); ctx.lineTo(cx - rS, cy + rS);
        ctx.stroke();
      } else if (isPin) {
        ctx.fillStyle = supFill;
        ctx.strokeStyle = supStroke;
        ctx.lineWidth = isSel ? 2.2 : 1.5;
        ctx.beginPath(); ctx.arc(cx, cy, padBaseR * 0.92, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx - padBaseR * 0.72, cy + padBaseR * 0.45);
        ctx.lineTo(cx, cy - padBaseR * 0.72);
        ctx.lineTo(cx + padBaseR * 0.72, cy + padBaseR * 0.45);
        ctx.closePath();
        ctx.stroke();
      } else {
        var rD = padBaseR * 1.05;
        ctx.fillStyle = supFill;
        ctx.strokeStyle = supStroke;
        ctx.lineWidth = isSel ? 2.2 : 1.4;
        ctx.beginPath();
        ctx.moveTo(cx, cy - rD); ctx.lineTo(cx + rD, cy); ctx.lineTo(cx, cy + rD); ctx.lineTo(cx - rD, cy);
        ctx.closePath();
        ctx.fill(); ctx.stroke();
      }
      ctx.restore();

      // 4d. 柱脚真实截面示意（若该支座承托柱构件）
      if (colInfo && colInfo.sec) {
        ctx.save();
        var colFill = isSel ? "#ff6b35" : (light ? "#0f172a" : "#e2e8f0");
        var colStrk = isSel ? "#fef08a" : (light ? "#3b82f6" : "#38bdf8");
        drawPlanColShape(ctx, cx, cy, colInfo.sec, bs, colFill, colStrk, isSel ? 2.0 : 1.1, planBgCol);
        ctx.restore();
      }

      // 4e. 节点编号、分台阶标高、独基尺寸标注
      ctx.save();
      ctx.font = (isSel ? "700 " : "600 ") + bmFont + "px Consolas, Segoe UI";
      ctx.textAlign = "left"; ctx.textBaseline = "bottom";
      var tx = cx + padBaseR + 4, ty = cy - 2;
      var idTxt = "N" + n.id + (isFix ? " 刚" : (isPin ? " 铰" : ""));
      ctx.fillStyle = isSel ? "#ff6b35" : (light ? "#0f172a" : "#f8fafc");
      ctx.fillText(idTxt, tx, ty);
      var subLine = [];
      if (supInfo.isStepped && Math.abs(num(n.z, 0) - supInfo.minZ) > 0.05) {
        subLine.push("Z=" + num(n.z, 0).toFixed(2) + "m");
      }
      if (fIt) {
        subLine.push(fIt.B.toFixed(1) + "×" + fIt.L.toFixed(1) + (fIt.ok ? "" : " ✘"));
      }
      if (subLine.length) {
        ctx.textBaseline = "top";
        ctx.font = "600 " + Math.max(7.5, bmFont - 0.8) + "px Consolas, Segoe UI";
        ctx.fillStyle = isSel ? "#ff6b35" : ((fIt && !fIt.ok) ? "#ef4444" : (light ? "#0369a1" : "#7dd3fc"));
        ctx.fillText(subLine.join(" "), tx, cy + 2);
      }
      ctx.restore();

      hits.push({ id: n.id, x: cx, y: cy, r: hitR });
    });

    if (!isEmbedded || opts.recordHits) { ui._lastSupportHits = hits; }

    // 5. 空提示
    if (!supNodes.length && isMainPlan) {
      ctx.save();
      ctx.font = "600 13px Segoe UI, Microsoft YaHei";
      ctx.fillStyle = light ? "#64748b" : "#94a3b8";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("当前模型暂无支座节点（请确认首层柱/墙底标高或边界条件）", cw / 2, ch / 2);
      ctx.restore();
    }

    // 6. 左下角角标
    if (isMainPlan) {
      ctx.save();
      ctx.fillStyle = light ? "rgba(255,255,255,0.88)" : "rgba(20,23,29,0.84)";
      ctx.strokeStyle = light ? "#cbd5e1" : "#334155";
      ctx.lineWidth = 1;
      var zLbl = supInfo.isStepped
        ? (supInfo.minZ.toFixed(2) + "~" + supInfo.maxZ.toFixed(2) + "m (含分台阶)")
        : (supInfo.minZ.toFixed(2) + "m");
      var badgeTxt = "支座层 (基础平面)  |  标高 " + zLbl + "  |  支座 " + supNodes.length + " 个" +
        (selCount ? ("  |  已选 " + selCount + " 项") : "  |  点击支座联动独基列表");
      ctx.font = "12px Segoe UI, Microsoft YaHei";
      var tw = ctx.measureText(badgeTxt).width + 20;
      ctx.fillRect(12, ch - 36, tw, 24);
      ctx.strokeRect(12, ch - 36, tw, 24);
      ctx.fillStyle = light ? "#1e293b" : "#e2e8f0";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeTxt, 22, ch - 24);
      ctx.restore();
    }
    return true;
  }

  function drawPlanView(cvId, storyOpts) {
    var cv = $(cvId || "cv");
    if (!cv || !host) { return; }
    var proj = getProj();
    var isStoryView = !!(storyOpts && storyOpts.effSf && storyOpts.story);
    var sf = isStoryView ? storyOpts.effSf : getActiveStdFloor();
    if (!proj || !sf) { return; }
    var isSelFn = isStoryView ? buildStorySelMatcher(storyOpts.story.id, storyOpts) : isSelected;
    var isMainPlan = !isStoryView || storyOpts.isMain !== false;

    var D = host.getD();
    var light = !!D.light;
    var ctx, cw, ch, toX, toY, bs;
    if (isStoryView && storyOpts.ctx && storyOpts.toX && storyOpts.toY) {
      ctx = storyOpts.ctx;
      cw = storyOpts.cw || 800;
      ch = storyOpts.ch || 600;
      toX = storyOpts.toX;
      toY = storyOpts.toY;
      bs = storyOpts.bs || 30;
    } else {
      var box = (cv.parentNode && cv.parentNode.getBoundingClientRect) ? cv.parentNode : cv;
      var rect = box.getBoundingClientRect ? box.getBoundingClientRect() : { width: 800, height: 600 };
      cw = Math.max(160, rect.width); ch = Math.max(120, rect.height);
      var dpr = window.devicePixelRatio || 1;
      var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
      if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }

      ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = light ? "#f8fafc" : "#14171d";
      ctx.fillRect(0, 0, cw, ch);

      var tf = computePlanTransform(proj, sf, cw, ch);
      ui.viewTf = tf;
      toX = tf.toX; toY = tf.toY; bs = tf.bs;
    }

    // 空模型且无轴网/辅助轴线时保持干净空白画布（不绘制虚假轴网、占位提示与角标）
    var hasGridOrAxis = !!((proj.grids && proj.grids.length) || (proj.axisLines && proj.axisLines.length));
    var hasFloorEnt = !!(sf && (
      (sf.nodes && sf.nodes.length) ||
      (sf.columns && sf.columns.length) ||
      (sf.beams && sf.beams.length) ||
      (sf.walls && sf.walls.length) ||
      (sf.braces && sf.braces.length) ||
      (sf.slabs && sf.slabs.length)
    ));
    if (!hasGridOrAxis && !hasFloorEnt && (isStoryView || (!isDesignPlanActive() && !isSupportPlanActive()))) {
      return;
    }

    // 支座层（基础平面）视图：标准层模式与设计模式下直接渲染支座与基础轮廓
    if (!isStoryView && isSupportPlanActive()) {
      drawSupportPlanView(cvId, { ctx: ctx, cw: cw, ch: ch, toX: toX, toY: toY, bs: bs, isMain: true, tf: tf, recordHits: true });
      return;
    }

    // 若处于设计视图（D.view === "design" 或 D.menu === "design"），切换为共享 YJK 平面配筋简图引擎
    if (!isStoryView && isDesignPlanActive() && global.FrameRebarPlan) {
      var freeSt = host.getFreeState ? host.getFreeState() : {};
      var dRes = host.getDesignRes ? host.getDesignRes() : null;
      var stories = global.FrameRebarPlan.listModelStories(freeSt.model);
      var rTarget = ui.rebarTarget;
      if (!rTarget && stories.length) {
        var matchSt = stories.filter(function (s) { return s.stdFloorId === sf.id; })[0] || stories[0];
        rTarget = { kind: "story", storyId: matchSt.storyId };
        ui.rebarTarget = rTarget;
      }
      var scene = global.FrameRebarPlan.buildFloorRebarSceneFromYJK(
        proj, host.getCompileMap ? host.getCompileMap() : null,
        freeSt.model, dRes, rTarget, { memSec: freeSt.memSec, areaSec: freeSt.areaSec }
      );
      ui.lastRebarScene = scene;
      global.FrameRebarPlan.drawFloorRebarPlan(ctx, scene, tf, {
        mode: D.designMode || "rebar",
        effLenMode: (function () { var c = D.overallCfg || {}; return c.structMat === "steel" || c.structSys === "portal_frame" || c.structSys === "steel_frame" || c.structSys === "steel_brace"; })(),
        light: light,
        displayScale: D.displayScale || 1,
        layers: Object.assign({}, ui.rebarLayers, { grid: (ui.rebarLayers.grid !== false) && (D.showAxes !== false) }),
        beamDir: ui.rebarLayers.beamDir || "both",
        compactMergedDup: !(D.overallCfg && D.overallCfg.pingfaMergeCompactDup === false),
        selMemberId: ui.selRebarMemberId,
        selAreaId: ui.selRebarAreaId,
        selSlabId: ui.selRebarSlabId,
        cw: cw, ch: ch,
        showTitle: true
      });
      if (!dRes) {
        ctx.save();
        ctx.fillStyle = light ? "rgba(255,255,255,0.92)" : "rgba(20,23,29,0.88)";
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.5;
        var tip = "尚未运行配筋设计，请点击顶部「▶ 开始设计」生成本层全量平面配筋简图。";
        ctx.font = "600 13px Segoe UI, Microsoft YaHei";
        var tw0 = ctx.measureText(tip).width + 28;
        ctx.fillRect((cw - tw0) / 2, ch / 2 - 20, tw0, 40);
        ctx.strokeRect((cw - tw0) / 2, ch / 2 - 20, tw0, 40);
        ctx.fillStyle = light ? "#b45309" : "#fbbf24";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(tip, cw / 2, ch / 2);
        ctx.restore();
      }
      return;
    }

    // 1. 轴网线 + 辅助轴线 + 气泡标注（随全局显示比例缩放）
    var gScale = +(D.displayScale || 1) * (isMainPlan ? 1 : 0.72);
    var ldScale = +(D.loadScale || (D.displayScale || 1)) * (isMainPlan ? 1 : 0.72);
    var symK = clamp(gScale, 0.55, 2.4);
    var axFont = +(clamp(10.5 * gScale, 6, 28)).toFixed(1);
    var slTitleFont = +(clamp(11 * gScale, 6, 30)).toFixed(1);
    var slLoadFont = +(clamp(10 * ldScale, 6, 30)).toFixed(1);
    var bmFont = +(clamp(10 * gScale, 5.5, 30)).toFixed(1);
    var bmLdFont = +(clamp(10 * ldScale, 5.5, 30)).toFixed(1);
    if (D.showAxes !== false) {
      drawPlanGridAndDims(ctx, proj, toX, toY, gScale, light, isSelFn);
    }

    // 1c. 相邻层淡显参照（Onion Skin：自动跨过同标准层的多层区间，寻址相邻不同标准层，并反映偏心/偏轴）
    var onionRefLabel = "";
    if (ui.onionSkin && ui.onionSkin !== "off") {
      var saList = proj.storyAssembly || [];
      var firstStIdx = -1, lastStIdx = -1;
      for (var osi = 0; osi < saList.length; osi++) {
        if (saList[osi].stdFloorId === sf.id) {
          if (firstStIdx < 0) { firstStIdx = osi; }
          lastStIdx = osi;
        }
      }
      var refSt = null, refSf = null;
      if (ui.onionSkin === "below" && firstStIdx > 0) {
        for (var biO = firstStIdx - 1; biO >= 0; biO--) {
          if (saList[biO].stdFloorId !== sf.id) { refSt = saList[biO]; break; }
        }
      } else if (ui.onionSkin === "above" && lastStIdx >= 0 && lastStIdx < saList.length - 1) {
        for (var aiO = lastStIdx + 1; aiO < saList.length; aiO++) {
          if (saList[aiO].stdFloorId !== sf.id) { refSt = saList[aiO]; break; }
        }
      }
      if (refSt && FrameYJK.stdFloorById) {
        refSf = FrameYJK.stdFloorById(proj, refSt.stdFloorId);
      } else if (Array.isArray(proj.stdFloors)) {
        var curSfIdx = proj.stdFloors.findIndex(function (x) { return x.id === sf.id; });
        var fbIdx = ui.onionSkin === "below" ? (curSfIdx - 1) : (curSfIdx + 1);
        if (curSfIdx >= 0 && fbIdx >= 0 && fbIdx < proj.stdFloors.length) { refSf = proj.stdFloors[fbIdx]; }
      }
      if (refSf && refSf.id !== sf.id) {
        onionRefLabel = "  |  参照" + (ui.onionSkin === "below" ? "下层:" : "上层:") + (refSt ? (refSt.name + "(" + refSf.name + ")") : refSf.name);
        var rNMap = {};
        (refSf.nodes || []).forEach(function (n) { rNMap[n.id] = n; });
        ctx.save();
        ctx.globalAlpha = 0.28;
        ctx.strokeStyle = ui.onionSkin === "below" ? "#8b5cf6" : "#0ea5e9";
        ctx.fillStyle = ui.onionSkin === "below" ? "rgba(139,92,246,0.22)" : "rgba(14,165,233,0.22)";
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 2;
        (refSf.beams || []).forEach(function (b) {
          var A = rNMap[b.a], B = rNMap[b.b];
          if (!A || !B) { return; }
          var rx1 = toX(A.x), ry1 = toY(A.y), rx2 = toX(B.x), ry2 = toY(B.y);
          var rOff = num(b.offset, 0) * bs;
          if (Math.abs(rOff) > 0.2) {
            var rl = Math.hypot(rx2 - rx1, ry2 - ry1) || 1;
            var rnx = -(ry2 - ry1) / rl, rny = (rx2 - rx1) / rl;
            rx1 += rnx * rOff; ry1 += rny * rOff; rx2 += rnx * rOff; ry2 += rny * rOff;
          }
          ctx.beginPath(); ctx.moveTo(rx1, ry1); ctx.lineTo(rx2, ry2); ctx.stroke();
        });
        ctx.setLineDash([]);
        ctx.lineWidth = 5;
        (refSf.walls || []).forEach(function (w) {
          var A = rNMap[w.a], B = rNMap[w.b];
          if (A && B) { ctx.beginPath(); ctx.moveTo(toX(A.x), toY(A.y)); ctx.lineTo(toX(B.x), toY(B.y)); ctx.stroke(); }
        });
        (refSf.columns || []).forEach(function (c) {
          var nd = rNMap[c.nodeId];
          if (!nd) { return; }
          var bw = num(c.sec && (c.sec.b || c.sec.d), 0.5) * bs;
          var bh = num(c.sec && (c.sec.h || c.sec.d), 0.5) * bs;
          var ccx = toX(nd.x + num(c.eccX, 0)), ccy = toY(nd.y + num(c.eccY, 0));
          ctx.fillRect(ccx - bw * 0.5, ccy - bh * 0.5, bw, bh);
          ctx.strokeRect(ccx - bw * 0.5, ccy - bh * 0.5, bw, bh);
        });
        ctx.restore();
      }
    }

    var nMap = {};
    sf.nodes.forEach(function (n) { nMap[n.id] = n; });
    var isModelScene = (D.menu === "model");
    var isIdScene = (D.menu === "model" || D.menu === "check");
    var isLoadScene = (D.menu === "load") || (D.menu === "check" && D.checkViz === "load");
    var isStoryLoadDiff = !!(isStoryView && D.menu === "load" && isLayerDiffHighlightActive());
    var l4GhostCol = light ? "#cbd5e1" : "#475569";
    var l4GhostTxt = light ? "#94a3b8" : "#64748b";
    var l4DimAlpha = 0.22;
    var l4LoadHiCol = light ? "#059669" : "#34d399";
    function isSecOn(kind) {
      if (!isModelScene || !D.showSec) { return false; }
      if (!kind) { return true; }
      var sfF = D.secFilter;
      return !sfF || sfF[kind] !== false;
    }
    function isIdOn(kind) {
      if (!isIdScene || !D.showIds) { return false; }
      if (!kind) { return true; }
      var idF = D.idFilter;
      return !idF || idF[kind] !== false;
    }
    function isLoadOn(kind) {
      if (!isLoadScene || !D.showLoads) { return false; }
      var lf = D.loadFilter;
      return kind === "slabTransfer" ? !!(lf && lf[kind]) : (!lf || lf[kind] !== false);
    }
    function isLoadValOn(kind) {
      if (!isLoadScene || !D.showLoads || !D.showLoadVals) { return false; }
      var lf = D.loadFilter;
      return kind === "slabTransfer" ? !!(lf && lf[kind]) : (!lf || lf[kind] !== false);
    }
    var slabPal = light ? SLAB_PAL_LIGHT : SLAB_PAL_DARK;
    var slabLoadGroups = (isLoadScene && !isStoryLoadDiff && isLoadOn("slab")) ? buildSlabLoadGroups(sf) : null;
    var beamLoadGroups = (isLoadScene && !isStoryLoadDiff && (isLoadOn("nodeBeam") || isLoadValOn("nodeBeam"))) ? buildBeamLoadGroups(sf) : null;
    var beamLoadPal = light ? BEAM_LOAD_PAL_LIGHT : BEAM_LOAD_PAL_DARK;
    var showPlanSlabTransfer = isLoadScene && (isLoadOn("slabTransfer") || isLoadValOn("slabTransfer"));
    var planSlabXferMap = (showPlanSlabTransfer && global.FrameYJK && FrameYJK.computeStdFloorSlabTransfer)
      ? FrameYJK.computeStdFloorSlabTransfer(sf, { proj: proj }) : null;
    var qMaxPlanSlabXfer = 0;
    if (planSlabXferMap) {
      Object.keys(planSlabXferMap).forEach(function (bid) {
        var tr0 = planSlabXferMap[bid];
        if (tr0) { qMaxPlanSlabXfer = Math.max(qMaxPlanSlabXfer, Math.abs(tr0.peakD || 0), Math.abs(tr0.peakL || 0)); }
      });
    }
    var slabThickGroups = (!slabLoadGroups && isSecOn("slab")) ? buildSlabThickGroups(sf) : null;
    var autoSlabSW = !!(proj && proj.autoSlabSelfWeight);
    var effColorMode = (D.menu === "check" && (D.checkViz === "sec" || D.checkViz === "mat" || D.checkViz === "role"))
      ? D.checkViz
      : ((D.colorMode === "sec" || D.colorMode === "mat" || D.colorMode === "role" || D.colorMode === "special") ? D.colorMode : null);
    var cmPal = (global.FrameModelCheck && global.FrameModelCheck.PALETTE) || ["#38bdf8", "#f59e0b", "#34d399", "#a78bfa", "#fb7185", "#2dd4bf", "#facc15", "#60a5fa"];
    var cmRoleMeta = (global.FrameModelCheck && global.FrameModelCheck.ROLE_META) || {
      col: { color: "#f59e0b" }, beam: { color: "#38bdf8" }, brace: { color: "#a78bfa" },
      wall: { color: "#34d399" }, slab: { color: "#2dd4bf" }, plane: { color: "#fb7185" }
    };
    var cmKeyMap = {}, cmKeyIdx = 0;
    function planSecKey(kind, obj) {
      if (kind === "wall" || kind === "slab") {
        return kind + ":t" + Math.round(num(obj && obj.t, kind === "wall" ? 0.25 : 0.12) * 1000);
      }
      var secObj = obj && obj.sec;
      var sl = (global.FrameModelCheck && typeof global.FrameModelCheck.sectionLabel === "function")
        ? global.FrameModelCheck.sectionLabel(secObj)
        : planSecLabel(secObj, kind === "col" ? 0.5 : (kind === "brace" ? 0.2 : 0.3), kind === "col" ? 0.5 : (kind === "brace" ? 0.2 : 0.6));
      return kind + ":" + sl;
    }
    function planMatColor(label) {
      if (global.FrameModelCheck && typeof global.FrameModelCheck.materialColor === "function") {
        var mc = global.FrameModelCheck.materialColor(label);
        if (mc) { return mc; }
      }
      return null;
    }
    // 预注入全楼统一显色映射（优先与 3D modelStats 保持 1:1 一致，并遍历全工程所有标准层避免换层后颜色跳回色板 0 号）
    if (effColorMode === "sec" || effColorMode === "mat") {
      try {
        var gStats = host && host.getPersistentColorStats ? host.getPersistentColorStats() : null;
        if (gStats) {
          var gList = effColorMode === "mat" ? gStats.materials : gStats.sections;
          (gList || []).forEach(function (g) {
            if (g && g.key && g.color && !cmKeyMap[g.key]) {
              cmKeyMap[g.key] = g.color;
              cmKeyIdx++;
            }
          });
        }
      } catch (eCs) {}
      (proj.stdFloors || []).forEach(function (sfAll) {
        var seed = function (kind, list) {
          (list || []).forEach(function (it) {
            var k = effColorMode === "mat"
              ? ((it && it.mat && it.mat.label) ? String(it.mat.label) : "C30")
              : planSecKey(kind, it);
            if (!cmKeyMap[k]) {
              cmKeyMap[k] = (effColorMode === "mat" ? planMatColor(k) : null) || cmPal[(cmKeyIdx++) % cmPal.length];
            }
          });
        };
        seed("col", sfAll.columns);
        seed("beam", sfAll.beams);
        seed("brace", sfAll.braces);
        seed("wall", sfAll.walls);
        seed("slab", sfAll.slabs);
      });
    }
    function colorForPlanElem(kind, obj) {
      if (!effColorMode) { return null; }
      if (effColorMode === "special") {
        if (kind === "beam" && obj && (obj.releaseA || obj.releaseB)) { return "#f59e0b"; }
        if (kind === "beam" && obj && (Math.abs(num(obj.offset, 0)) > 1e-4 || obj.ecc)) { return "#a855f7"; }
        if (kind === "col" && obj && (obj.releaseBot || obj.releaseTop)) { return "#f59e0b"; }
        if (kind === "col" && obj && (Math.abs(num(obj.eccX, 0)) > 1e-4 || Math.abs(num(obj.eccY, 0)) > 1e-4)) { return "#a855f7"; }
        return light ? "#cbd5e1" : "#475569";
      }
      if (effColorMode === "role") {
        return (cmRoleMeta[kind] && cmRoleMeta[kind].color) || cmPal[0];
      }
      var k = effColorMode === "mat"
        ? ((obj && obj.mat && obj.mat.label) ? String(obj.mat.label) : "C30")
        : planSecKey(kind, obj);
      if (!cmKeyMap[k]) {
        cmKeyMap[k] = (effColorMode === "mat" ? planMatColor(k) : null) || cmPal[(cmKeyIdx++) % cmPal.length];
      }
      return cmKeyMap[k];
    }

    // 2. 楼板填充（荷载面板按附加D+L组合分色；非荷载面板显示板截面时按板厚分色，不显示板截面时统一浅蓝）+ 导荷线 + 板厚/荷载标注
    (sf.slabs || []).forEach(function (slab) {
      var pts = slab.nodeIds.map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var isSel = isSelFn("slabs", slab.id);
      var ghostSl = isStoryLoadDiff && !slab._isL3LoadOv && !isSel;
      ctx.save();
      if (ghostSl) { ctx.globalAlpha = l4DimAlpha; }
      ctx.beginPath();
      pts.forEach(function (p, idx) {
        if (idx === 0) { ctx.moveTo(toX(p.x), toY(p.y)); } else { ctx.lineTo(toX(p.x), toY(p.y)); }
      });
      ctx.closePath();
      var fillSlab;
      var cmSlabCol = colorForPlanElem("slab", slab);
      if (isStoryLoadDiff && !slab.isOpening) {
        fillSlab = slab._isL3LoadOv ? (light ? "rgba(16,185,129,0.28)" : "rgba(52,211,153,0.30)") : (light ? "rgba(203,213,225,0.25)" : "rgba(71,85,105,0.22)");
      } else if (slab.isOpening) {
        fillSlab = light ? "rgba(148,163,184,0.16)" : "rgba(100,116,139,0.18)";
      } else if (cmSlabCol && !slabLoadGroups) {
        fillSlab = cmSlabCol + "33";
      } else if (slabLoadGroups) {
        var lg = slabLoadGroups.map[slabLoadComboKey(slab)];
        fillSlab = slabPal[(lg ? lg.colorIdx : 0) % slabPal.length];
      } else if (slabThickGroups) {
        var tg = slabThickGroups.map[String(Math.round(num(slab.t, 0.12) * 1000))];
        fillSlab = slabPal[(tg ? tg.colorIdx : 0) % slabPal.length];
      } else if (slab.loadMode === "femShell") {
        fillSlab = light ? "rgba(13,148,136,0.22)" : "rgba(20,184,166,0.26)";
      } else {
        fillSlab = light ? "rgba(59,130,246,0.12)" : "rgba(96,165,250,0.14)";
      }
      ctx.fillStyle = fillSlab;
      ctx.fill();
      if (isStoryLoadDiff && slab._isL3LoadOv && !slab.isOpening && !isSel) {
        ctx.strokeStyle = "#10b981"; ctx.lineWidth = 1.8; ctx.stroke();
      } else if (slab.isOpening) {
        ctx.strokeStyle = light ? "#64748b" : "#94a3b8";
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(toX(pts[0].x), toY(pts[0].y));
        ctx.lineTo(toX(pts[Math.floor(pts.length / 2)].x), toY(pts[Math.floor(pts.length / 2)].y));
        if (pts.length >= 4) {
          ctx.moveTo(toX(pts[1].x), toY(pts[1].y));
          ctx.lineTo(toX(pts[3].x), toY(pts[3].y));
        }
        ctx.stroke();
      } else if (cmSlabCol && !isSel && !slabLoadGroups) {
        ctx.strokeStyle = cmSlabCol; ctx.lineWidth = 1.2; ctx.stroke();
      }
      if (isSel) {
        ctx.fillStyle = light ? "rgba(37,99,235,0.12)" : "rgba(96,165,250,0.16)";
        ctx.fill();
        ctx.strokeStyle = "#2563eb"; ctx.lineWidth = 2; ctx.stroke();
      }
      ctx.restore();

      if (slab.isOpening) {
        var ocx = pts.reduce(function (s, p) { return s + p.x; }, 0) / pts.length;
        var ocy = pts.reduce(function (s, p) { return s + p.y; }, 0) / pts.length;
        ctx.save();
        ctx.fillStyle = light ? "#475569" : "#cbd5e1";
        ctx.font = "600 " + slTitleFont + "px Segoe UI, Microsoft YaHei";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("板洞", toX(ocx), toY(ocy));
        ctx.restore();
        return;
      }

      // 导荷线仅在荷载面板 / 检查-导荷视图 且开启「板导荷线」时绘制
      if (isLoadOn("trib")) {
        var tribCol = ghostSl
          ? l4GhostCol
          : (isStoryLoadDiff && slab._isL3LoadOv
            ? (light ? "rgba(5,150,105,0.68)" : "rgba(52,211,153,0.72)")
            : ((D.menu === "check" && D.checkViz === "load")
              ? (light ? "rgba(2,132,199,0.72)" : "rgba(56,189,248,0.72)")
              : (light ? "rgba(37,99,235,0.42)" : "rgba(147,197,253,0.38)")));
        if (ghostSl) { ctx.save(); ctx.globalAlpha = l4DimAlpha; }
        drawSlabYieldLines(ctx, pts, slab.loadMode, toX, toY, tribCol);
        if (ghostSl) { ctx.restore(); }
      }

      var showSlabSec = isSecOn("slab") || (!isLoadScene && isSel);
      var showSlabId = false;
      var showSlabLoadTxt = isLoadScene && (isLoadValOn("slab") || (isSel && isLoadOn("slab")));
      var linesTxt = [];
      if (showSlabId || showSlabSec) {
        var topParts = [];
        if (showSlabId) { topParts.push(slab.id); }
        if (showSlabSec) { topParts.push("h=" + Math.round((slab.t || 0.12) * 1000) + (slab.isCantilever ? " [挑]" : "") + (slab.loadMode === "femShell" ? " [壳]" : "")); }
        linesTxt.push({
          text: topParts.join(" "),
          color: light ? "#1e40af" : "#93c5fd",
          font: "600 " + slTitleFont + "px Segoe UI, Microsoft YaHei"
        });
      }
      if (isLoadScene && (isLoadOn("slab") || isLoadOn("trib")) && (slab.loadMode || "twoWay") === "twoWay" && FrameYJK.inspectSlabAspect) {
        var aspDraw = FrameYJK.inspectSlabAspect(pts);
        if (aspDraw.ratio >= 2.0) {
          linesTxt.push({
            text: "长/宽=" + aspDraw.ratio.toFixed(1) + "→宜单向",
            color: "#d97706",
            font: "600 " + Math.max(8, slLoadFont - 1) + "px Segoe UI, Microsoft YaHei"
          });
        }
      }
      if (showSlabLoadTxt) {
        var qD = num(slab.loads && slab.loads.D, 0), qL = num(slab.loads && slab.loads.L, 0);
        if (autoSlabSW) {
          var swAbs = Math.abs(FrameYJK.slabSelfWeight ? FrameYJK.slabSelfWeight(slab) : (25 * num(slab.t, 0.12)));
          linesTxt.push({
            text: "自重=" + fmtLoadNum(swAbs),
            color: light ? "#4338ca" : "#a5b4fc",
            font: "600 " + slLoadFont + "px Segoe UI, Microsoft YaHei"
          });
          linesTxt.push({
            text: "附D=" + fmtLoadNum(qD) + " L=" + fmtLoadNum(qL),
            color: light ? "#1e293b" : "#f1f5f9",
            font: "600 " + slLoadFont + "px Segoe UI, Microsoft YaHei"
          });
        } else {
          linesTxt.push({
            text: "总D=" + fmtLoadNum(qD) + " L=" + fmtLoadNum(qL),
            color: light ? "#334155" : "#e2e8f0",
            font: "600 " + slLoadFont + "px Segoe UI, Microsoft YaHei"
          });
        }
      }
      if (linesTxt.length) {
        var cx = 0, cy = 0;
        pts.forEach(function (p) { cx += p.x; cy += p.y; });
        cx /= pts.length; cy /= pts.length;
        var sx0 = toX(cx), sy0 = toY(cy);
        var lineH = Math.max(9, Math.round(Math.max(slTitleFont, slLoadFont) * 1.25));
        var startY = sy0 - (linesTxt.length - 1) * lineH * 0.5;
        ctx.save();
        if (ghostSl) { ctx.globalAlpha = l4DimAlpha; }
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        linesTxt.forEach(function (ln, li) {
          ctx.fillStyle = ghostSl ? l4GhostTxt : ((isStoryLoadDiff && slab._isL3LoadOv) ? l4LoadHiCol : ln.color);
          ctx.font = ln.font;
          ctx.fillText(ln.text, sx0, startY + li * lineH);
        });
        ctx.restore();
      }
    });

    // 3. 梁（含端部铰接释放空心圆符号 ○ + YJK 风格梁荷载同载同色 + 可选板导荷到梁示意）
    (sf.beams || []).forEach(function (bm) {
      var A = nMap[bm.a], B = nMap[bm.b];
      if (!A || !B) { return; }
      var isSel = isSelFn("beams", bm.id);
      var ghostBm = isStoryLoadDiff && !bm._isL3LoadOv && !isSel;
      var x1 = toX(A.x), y1 = toY(A.y), x2 = toX(B.x), y2 = toY(B.y);
      ctx.save();
      if (ghostBm) { ctx.globalAlpha = l4DimAlpha; }
      var cmBmCol = colorForPlanElem("beam", bm);
      var bmLdInfo = beamDirectLoadInfo(bm);
      var bmLdGrp = (beamLoadGroups && bmLdInfo.hasAny) ? beamLoadGroups.map[bmLdInfo.key] : null;
      var bmLdCol = bmLdGrp ? beamLoadPal[bmLdGrp.colorIdx % beamLoadPal.length] : null;
      var useBeamLoadStyle = !!(isLoadScene && !isStoryLoadDiff && isLoadOn("nodeBeam") && !cmBmCol);
      if (isSel) {
        ctx.strokeStyle = "#ef4444";
      } else if (isStoryLoadDiff) {
        ctx.strokeStyle = bm._isL3LoadOv ? "#10b981" : l4GhostCol;
      } else if (useBeamLoadStyle) {
        ctx.strokeStyle = bmLdCol || (light ? "rgba(100,116,139,0.55)" : "rgba(148,163,184,0.45)");
      } else {
        ctx.strokeStyle = cmBmCol || (light ? "#1d4ed8" : "#60a5fa");
      }
      var blen = Math.hypot(x2 - x1, y2 - y1) || 1;
      var uxB = (x2 - x1) / blen, uyB = (y2 - y1) / blen;
      var nxB = -uyB, nyB = uxB;
      var bmOffM = num(bm.offset, 0);
      var bmOffPx = bmOffM * bs;
      var drawDouble = !!(ui.showBeamDouble || Math.abs(bmOffM) > 1e-4);
      if (drawDouble) {
        var hwPx = Math.max(0.75, num(bm.sec && (bm.sec.b || bm.sec.d), 0.3) * bs * 0.5);
        var ox1 = x1 + nxB * bmOffPx, oy1 = y1 + nyB * bmOffPx;
        var ox2 = x2 + nxB * bmOffPx, oy2 = y2 + nyB * bmOffPx;
        ctx.fillStyle = isSel ? "rgba(239,68,68,0.22)" : (useBeamLoadStyle && bmLdCol ? (bmLdCol + "28") : (light ? "rgba(29,78,216,0.12)" : "rgba(96,165,250,0.14)"));
        ctx.beginPath();
        ctx.moveTo(ox1 + nxB * hwPx, oy1 + nyB * hwPx);
        ctx.lineTo(ox2 + nxB * hwPx, oy2 + nyB * hwPx);
        ctx.lineTo(ox2 - nxB * hwPx, oy2 - nyB * hwPx);
        ctx.lineTo(ox1 - nxB * hwPx, oy1 - nyB * hwPx);
        ctx.closePath();
        ctx.fill();
        ctx.lineWidth = isSel ? 1.8 : 1.1;
        ctx.stroke();
      } else {
        ctx.lineWidth = isSel ? 5 : (useBeamLoadStyle && bmLdCol ? Math.max(3.6, Math.min(7.5, (bm.sec && (bm.sec.b || bm.sec.d) || 0.3) * bs * 0.5)) : Math.max(cmBmCol ? 3.2 : 2.2, Math.min(7, (bm.sec && (bm.sec.b || bm.sec.d) || 0.3) * bs * 0.45)));
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }

      // 端部铰接释放空心圆统一延后至步骤 6b（柱绘制之后）按柱边净距绘制，避免被柱截面遮挡
      var mxB = (x1 + x2) / 2, myB = (y1 + y2) / 2;
      var angB = Math.atan2(y2 - y1, x2 - x1);
      if (angB >= Math.PI / 3) { angB -= Math.PI; } else if (angB < -2 * Math.PI / 3) { angB += Math.PI; }

      // 梁截面 / 编号标注（严格受截面-梁开关控制；非荷载态选中时兜底显示）
      var showBmSec = isSecOn("beam") || (!isLoadScene && isSel);
      var showBmId = isIdOn("beam");
      if (showBmSec || showBmId) {
        var bmParts = [];
        if (showBmId) { bmParts.push(bm.id); }
        if (showBmSec) { bmParts.push(planSecLabel(bm.sec, 0.3, 0.6)); }
        ctx.save();
        ctx.translate(mxB, myB);
        ctx.rotate(angB);
        ctx.fillStyle = isSel ? "#dc2626" : (light ? "#1e3a8a" : "#bfdbfe");
        ctx.font = bmFont + "px Consolas, Segoe UI";
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.fillText(bmParts.join(" "), 0, -Math.max(4, Math.round(bmFont * 0.4)));
        ctx.restore();
      }

      // 统一按规范化梁角 angB 确定正法向 (dnx, dny)：水平梁恒朝屏幕下方(+Y)，竖直梁恒朝右侧(+X)
      var dnxB = -Math.sin(angB), dnyB = Math.cos(angB);
      // 梁上直接荷载（填充墙线荷载等，不含板导荷；位于梁上侧 -dnx/-dny，避免与下方板导荷三角/梯形包络重叠）
      if ((isLoadOn("nodeBeam") || isLoadValOn("nodeBeam")) && bmLdInfo.hasAny) {
        var offL = clamp(7 * ldScale, 4, 20);
        var drawCol = ghostBm ? l4GhostCol : ((isStoryLoadDiff && bm._isL3LoadOv) ? l4LoadHiCol : (bmLdCol || (light ? "#d97706" : "#fbbf24")));
        if (isLoadOn("nodeBeam")) {
          ctx.save();
          if (ghostBm) { ctx.globalAlpha = l4DimAlpha; }
          ctx.strokeStyle = drawCol;
          ctx.lineWidth = 1.6;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(x1 - dnxB * offL, y1 - dnyB * offL);
          ctx.lineTo(x2 - dnxB * offL, y2 - dnyB * offL);
          ctx.stroke();
          ctx.setLineDash([]);
          var nTick = Math.max(2, Math.min(7, Math.floor(blen / 28)));
          for (var ti = 1; ti <= nTick; ti++) {
            var tr = ti / (nTick + 1);
            var tx0 = x1 + (x2 - x1) * tr, ty0 = y1 + (y2 - y1) * tr;
            ctx.beginPath();
            ctx.moveTo(tx0 - dnxB * offL, ty0 - dnyB * offL);
            ctx.lineTo(tx0 - dnxB * 2.5, ty0 - dnyB * 2.5);
            ctx.stroke();
          }
          ctx.restore();
        }
        if (isLoadValOn("nodeBeam")) {
          var qParts = [];
          if (bmLdInfo.absD > 1e-6) { qParts.push("恒" + fmtLoadNum(bmLdInfo.absD)); }
          if (bmLdInfo.absL > 1e-6) { qParts.push("活" + fmtLoadNum(bmLdInfo.absL)); }
          if (bmLdInfo.hasPt && !qParts.length) { qParts.push("集中载"); }
          if (bmLdInfo.hasTrap && !qParts.length) { qParts.push("梯形载"); }
          ctx.save();
          if (ghostBm) { ctx.globalAlpha = l4DimAlpha; }
          ctx.translate(mxB, myB);
          ctx.rotate(angB);
          ctx.fillStyle = ghostBm ? l4GhostTxt : drawCol;
          ctx.font = "700 " + bmLdFont + "px Consolas, Segoe UI";
          ctx.textAlign = "center"; ctx.textBaseline = "bottom";
          ctx.fillText(qParts.join(" "), 0, -Math.round(offL + 2));
          ctx.restore();
        }
      }

      // 板导荷到梁（仿 YJK：按真实 segsD / segsL 叠加绘制三角形/梯形/矩形导荷包络与竖向导引线，蓝青色绘于梁另一侧）
      if (showPlanSlabTransfer && planSlabXferMap && planSlabXferMap[bm.id]) {
        var trBm = planSlabXferMap[bm.id];
        if (trBm && (Math.abs(trBm.peakD || 0) > 1e-4 || Math.abs(trBm.peakL || 0) > 1e-4)) {
          var trCol = isStoryLoadDiff ? l4GhostCol : (light ? "#0284c7" : "#38bdf8");
          var trFill = isStoryLoadDiff ? (light ? "rgba(148,163,184,0.10)" : "rgba(100,116,139,0.12)") : (light ? "rgba(2,132,199,0.14)" : "rgba(56,189,248,0.18)");
          var bmLReal = Math.max(1e-6, num(trBm.L, Math.hypot(B.x - A.x, B.y - A.y)));
          var maxOffTr = clamp(24 * ldScale, 12, 44);
          var minOffTr = clamp(6 * ldScale, 4, 14);
          var useSegs = (trBm.segsD && trBm.segsD.length) ? trBm.segsD : (trBm.segsL || []);
          var peakRef = qMaxPlanSlabXfer > 1e-6 ? qMaxPlanSlabXfer : Math.max(Math.abs(trBm.peakD || 0), Math.abs(trBm.peakL || 0), 1);
          // 采样真实叠加包络曲线（支持三角形/梯形/矩形及分段次梁不连续跳变）
          var evalSegsAt = function (segs, x, fromLeft) {
            var sum = 0;
            for (var si = 0; si < segs.length; si++) {
              var sg = segs[si];
              var sc = num(sg.c, 0), sd = num(sg.d, bmLReal);
              var lenS = sd - sc;
              if (lenS <= 1e-7) { continue; }
              var inLeft = (x > sc + 1e-6 && x <= sd + 1e-6);
              var inRight = (x >= sc - 1e-6 && x < sd - 1e-6);
              if (fromLeft ? inLeft : inRight) {
                var tt = Math.max(0, Math.min(1, (x - sc) / lenS));
                sum += Math.abs(num(sg.q1, 0) + (num(sg.q2, 0) - num(sg.q1, 0)) * tt);
              }
            }
            return sum;
          };
          var envPts = [];
          if (useSegs.length) {
            var xCuts = [0, bmLReal];
            useSegs.forEach(function (sg) {
              var c0 = Math.max(0, Math.min(bmLReal, num(sg.c, 0)));
              var d0 = Math.max(0, Math.min(bmLReal, num(sg.d, bmLReal)));
              xCuts.push(c0, d0);
            });
            xCuts.sort(function (a, b) { return a - b; });
            var uX = [];
            xCuts.forEach(function (xv) {
              if (!uX.length || Math.abs(xv - uX[uX.length - 1]) > 1e-5) { uX.push(xv); }
            });
            for (var xi = 0; xi < uX.length; xi++) {
              var xv = uX[xi];
              var qL = evalSegsAt(useSegs, xv, true);
              var qR = evalSegsAt(useSegs, xv, false);
              if (xi > 0 && Math.abs(qL - qR) > 1e-4) {
                envPts.push({ u: xv / bmLReal, q: qL });
                envPts.push({ u: xv / bmLReal, q: qR });
              } else {
                envPts.push({ u: xv / bmLReal, q: Math.max(qL, qR) });
              }
            }
          }
          var localMaxQ = 0;
          envPts.forEach(function (ep) { if (ep.q > localMaxQ) { localMaxQ = ep.q; } });
          var peakOffPx = Math.max(minOffTr, (localMaxQ / peakRef) * maxOffTr);
          if (isLoadOn("slabTransfer")) {
            ctx.save();
            if (isStoryLoadDiff) { ctx.globalAlpha = l4DimAlpha; }
            ctx.fillStyle = trFill;
            ctx.strokeStyle = trCol;
            ctx.lineWidth = 1.35;
            if (envPts.length >= 2) {
              ctx.beginPath();
              ctx.moveTo(x1, y1);
              for (var ei = 0; ei < envPts.length; ei++) {
                var ep = envPts[ei];
                var offE = (ep.q / peakRef) * maxOffTr;
                ctx.lineTo(x1 + (x2 - x1) * ep.u + dnxB * offE, y1 + (y2 - y1) * ep.u + dnyB * offE);
              }
              ctx.lineTo(x2, y2);
              ctx.closePath();
              ctx.fill(); ctx.stroke();
              // YJK 风格包络内等距竖向导引线（使用与包络一致的左右极限求值，避免顶点处双倍累加突刺）
              var nTickTr = Math.max(3, Math.min(9, Math.floor(blen / 24)));
              ctx.lineWidth = 0.85;
              ctx.globalAlpha = 0.72;
              for (var kTr = 1; kTr < nTickTr; kTr++) {
                var uK = kTr / nTickTr;
                var xk = uK * bmLReal;
                var qK = Math.max(evalSegsAt(useSegs, xk, true), evalSegsAt(useSegs, xk, false));
                if (qK > 1e-4) {
                  var offK = (qK / peakRef) * maxOffTr;
                  var bxK = x1 + (x2 - x1) * uK, byK = y1 + (y2 - y1) * uK;
                  ctx.beginPath();
                  ctx.moveTo(bxK, byK);
                  ctx.lineTo(bxK + dnxB * offK, byK + dnyB * offK);
                  ctx.stroke();
                }
              }
            }
            ctx.restore();
          }
          if (isLoadValOn("slabTransfer")) {
            var trTxts = [];
            if (Math.abs(trBm.peakD || 0) > 1e-4) { trTxts.push("恒" + Math.abs(trBm.peakD).toFixed(1)); }
            if (Math.abs(trBm.peakL || 0) > 1e-4) { trTxts.push("活" + Math.abs(trBm.peakL).toFixed(1)); }
            var totSum = Math.abs(trBm.totalD || 0) + Math.abs(trBm.totalL || 0);
            var trLbl = "导 " + trTxts.join("/") + (totSum > 0.1 ? (" (" + Math.abs(trBm.totalD || 0).toFixed(0) + "kN)") : "");
            ctx.save();
            if (isStoryLoadDiff) { ctx.globalAlpha = l4DimAlpha; }
            ctx.translate(mxB, myB);
            ctx.rotate(angB);
            ctx.fillStyle = isStoryLoadDiff ? l4GhostTxt : trCol;
            ctx.font = "600 " + Math.max(8, bmLdFont - 0.5) + "px Consolas, Segoe UI";
            ctx.textAlign = "center"; ctx.textBaseline = "top";
            ctx.fillText(trLbl, 0, Math.round(Math.max(peakOffPx, minOffTr) + 2));
            ctx.restore();
          }
        }
      }
      ctx.restore();
    });

    // 4. 剪力墙（粗实体线；若有门窗洞口，在洞口段绘制连梁 LL 标识）
    (sf.walls || []).forEach(function (wl) {
      var A = nMap[wl.a], B = nMap[wl.b];
      if (!A || !B) { return; }
      var isSel = isSelFn("walls", wl.id);
      var x1 = toX(A.x), y1 = toY(A.y), x2 = toX(B.x), y2 = toY(B.y);
      ctx.save();
      if (isStoryLoadDiff && !isSel) { ctx.globalAlpha = l4DimAlpha; }
      var cmWlCol = colorForPlanElem("wall", wl);
      ctx.strokeStyle = isSel ? "#ef4444" : (isStoryLoadDiff ? l4GhostCol : (cmWlCol || (light ? "#e11d48" : "#fb7185")));
      ctx.lineWidth = Math.max(5, Math.min(14, (wl.t || 0.25) * bs * 0.8));
      ctx.lineCap = "butt";
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      // 洞口与连梁示意
      var LwW = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      (wl.openings || []).forEach(function (op) {
        var t0 = Math.max(0, Math.min(1, num(op.xOff, 0) / LwW));
        var t1 = Math.max(t0, Math.min(1, (num(op.xOff, 0) + num(op.width, 0)) / LwW));
        var ox1 = x1 + (x2 - x1) * t0, oy1 = y1 + (y2 - y1) * t0;
        var ox2 = x1 + (x2 - x1) * t1, oy2 = y1 + (y2 - y1) * t1;
        ctx.strokeStyle = light ? "#fff7ed" : "#1e293b";
        ctx.lineWidth = Math.max(4, Math.min(11, (wl.t || 0.25) * bs * 0.65));
        ctx.beginPath(); ctx.moveTo(ox1, oy1); ctx.lineTo(ox2, oy2); ctx.stroke();
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 2; ctx.setLineDash([4, 2]);
        ctx.beginPath(); ctx.moveTo(ox1, oy1); ctx.lineTo(ox2, oy2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "#d97706"; ctx.font = "600 " + bmFont + "px Consolas"; ctx.textAlign = "center";
        ctx.fillText("LL", (ox1 + ox2) / 2, (oy1 + oy2) / 2 - Math.max(6, Math.round(bmFont * 0.7)));
      });
      var showWlSec = isSecOn("wall") || (!isLoadScene && isSel);
      var showWlId = isIdOn("wall");
      if (showWlSec || showWlId) {
        var wlParts = [];
        if (showWlId) { wlParts.push(wl.id); }
        if (showWlSec) { wlParts.push("墙 t=" + Math.round((wl.t || 0.25) * 1000)); }
        ctx.fillStyle = light ? "#9f1239" : "#fda4af";
        ctx.font = "600 " + bmFont + "px Consolas"; ctx.textAlign = "center";
        ctx.fillText(wlParts.join(" "), (x1 + x2) / 2, (y1 + y2) / 2 + Math.max(10, Math.round(bmFont * 1.15)));
      }
      ctx.restore();
    });

    // 5. 层内斜撑
    (sf.braces || []).forEach(function (br) {
      var A = nMap[br.a && br.a.nodeId], B = nMap[br.b && br.b.nodeId];
      if (!A || !B) { return; }
      var isSel = isSelFn("braces", br.id);
      var bx1 = toX(A.x), by1 = toY(A.y), bx2 = toX(B.x), by2 = toY(B.y);
      ctx.save();
      if (isStoryLoadDiff && !isSel) { ctx.globalAlpha = l4DimAlpha; }
      var cmBrCol = colorForPlanElem("brace", br);
      ctx.strokeStyle = isSel ? "#ef4444" : (isStoryLoadDiff ? l4GhostCol : (cmBrCol || "#10b981"));
      ctx.lineWidth = isSel ? 3.5 : (cmBrCol ? 2.8 : 2);
      ctx.setLineDash([5, 3]);
      ctx.beginPath(); ctx.moveTo(bx1, by1); ctx.lineTo(bx2, by2); ctx.stroke();
      ctx.setLineDash([]);
      var showBrSec = isSecOn("brace") || (!isLoadScene && isSel);
      var showBrId = isIdOn("beam");
      if (showBrSec || showBrId) {
        var brParts = [];
        if (showBrId) { brParts.push(br.id); }
        if (showBrSec) { brParts.push(planSecLabel(br.sec, 0.2, 0.2)); }
        var bmx = (bx1 + bx2) / 2, bmy = (by1 + by2) / 2;
        var bang = Math.atan2(by2 - by1, bx2 - bx1);
        if (bang >= Math.PI / 3) { bang -= Math.PI; } else if (bang < -2 * Math.PI / 3) { bang += Math.PI; }
        ctx.translate(bmx, bmy);
        ctx.rotate(bang);
        ctx.fillStyle = isSel ? "#dc2626" : (light ? "#047857" : "#6ee7b7");
        ctx.font = bmFont + "px Consolas, Segoe UI";
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        ctx.fillText(brParts.join(" "), 0, -Math.max(4, Math.round(bmFont * 0.4)));
      }
      ctx.restore();
    });

    // 6. 柱（按真实截面类型绘制：实心矩/实心圆/H型钢/空心矩形钢管/空心圆钢管）
    var planBgCol = light ? "#f8fafc" : "#14171d";
    var colBoxByNodeId = {};
    (sf.columns || []).forEach(function (col) {
      var N = nMap[col.nodeId];
      if (!N) { return; }
      var isSel = isSelFn("cols", col.id);
      var cx = toX(N.x), cy = toY(N.y);
      ctx.save();
      if (isStoryLoadDiff && !isSel) { ctx.globalAlpha = l4DimAlpha; }
      var cmColC = colorForPlanElem("col", col);
      var fillC = isSel ? "#ef4444" : (isStoryLoadDiff ? l4GhostCol : (cmColC || (light ? "#0f172a" : "#f8fafc")));
      var strokeC = isSel ? "#fca5a5" : (isStoryLoadDiff ? l4GhostCol : (cmColC || (light ? "#3b82f6" : "#38bdf8")));
      var dimBox = drawPlanColShape(ctx, cx, cy, col.sec, bs, fillC, strokeC, isSel ? 2.2 : 1.2, planBgCol);
      var colSt = (col.sec && col.sec.type) || "rect";
      var isRoundCol = (colSt === "circle" || colSt === "pipe");
      var prevBox = colBoxByNodeId[col.nodeId];
      if (!prevBox || (dimBox.bw * dimBox.bh > prevBox.bw * prevBox.bh)) {
        colBoxByNodeId[col.nodeId] = { bw: dimBox.bw, bh: dimBox.bh, isRound: isRoundCol };
      }
      var showColSec = isSecOn("col") || (!isLoadScene && isSel);
      var showColId = isIdOn("col");
      if (showColSec || showColId) {
        var colParts = [];
        if (showColId || (!isLoadScene && isSel)) { colParts.push(col.id); }
        if (showColSec) { colParts.push(planSecLabel(col.sec, 0.5, 0.5)); }
        ctx.fillStyle = light ? "#0f172a" : "#f1f5f9";
        ctx.font = bmFont + "px Consolas"; ctx.textAlign = "left";
        ctx.fillText(colParts.join(" "), cx + dimBox.bw / 2 + 4, cy - dimBox.bh / 2);
      }
      ctx.restore();
    });

    // 6a. 算前竖向几何导荷柱底轴力 / 估算轴压比覆盖层（类似 YJK 竖向导荷简图）
    if (ui.showVertTakedown && FrameYJK.computeVerticalGravityTakedown) {
      var repStVT = isStoryView ? storyOpts.story : (proj.storyAssembly || []).filter(function (s) { return s.stdFloorId === sf.id; })[0];
      if (repStVT) {
        var vtRes = FrameYJK.computeVerticalGravityTakedown(proj, { applyLiveReduction: ui.applyLiveReduction !== false });
        var vtFont = +(clamp(9.2 * gScale, 7, 15)).toFixed(1);
        (sf.columns || []).forEach(function (col) {
          var N = nMap[col.nodeId];
          var rec = vtRes.byStoryNode[repStVT.id + ":" + col.nodeId];
          if (!N || !rec) { return; }
          var cxV = toX(N.x), cyV = toY(N.y);
          var muCol = rec.muN > 0.85 ? "#ef4444" : (rec.muN > 0.65 ? "#f59e0b" : "#10b981");
          var ln1 = "D:" + rec.nDCum.toFixed(0) + " L:" + rec.nLReduced.toFixed(0);
          var ln2 = "μ=" + rec.muN.toFixed(2) + (rec.liveFactor < 0.99 ? (" (折" + rec.liveFactor.toFixed(2) + ")") : "");
          ctx.save();
          ctx.font = "600 " + vtFont + "px Consolas, Segoe UI";
          var pw = Math.max(ctx.measureText(ln1).width, ctx.measureText(ln2).width) + 8;
          var ph = vtFont * 2.4 + 4;
          var bxV = cxV + 10, byV = cyV + 6;
          ctx.fillStyle = light ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.90)";
          ctx.strokeStyle = muCol;
          ctx.lineWidth = 1.2;
          ctx.fillRect(bxV, byV, pw, ph);
          ctx.strokeRect(bxV, byV, pw, ph);
          ctx.textAlign = "left"; ctx.textBaseline = "top";
          ctx.fillStyle = light ? "#0f172a" : "#e2e8f0";
          ctx.fillText(ln1, bxV + 4, byV + 2);
          ctx.fillStyle = muCol;
          ctx.fillText(ln2, bxV + 4, byV + vtFont + 4);
          ctx.restore();
        });
      }
    }

    // 6b. 梁端铰接释放空心圆 ○（绘制于柱之上，并按柱截面边界精确外推至柱边，绝不被柱子遮挡）
    function colEdgeDistPx(box, ux, uy) {
      if (!box) { return 0; }
      if (box.isRound) { return Math.max(box.bw, box.bh) * 0.5; }
      var hw = box.bw * 0.5, hh = box.bh * 0.5;
      var dX = Math.abs(ux) > 1e-6 ? (hw / Math.abs(ux)) : 1e9;
      var dY = Math.abs(uy) > 1e-6 ? (hh / Math.abs(uy)) : 1e9;
      return Math.min(dX, dY);
    }
    var relR2 = clamp(4.2 * symK, 2.5, 11);
    var relBaseOff2 = 10 * clamp(symK, 0.7, 1.8);
    (sf.beams || []).forEach(function (bm) {
      if (!bm.releaseA && !bm.releaseB) { return; }
      var A = nMap[bm.a], B = nMap[bm.b];
      if (!A || !B) { return; }
      var x1 = toX(A.x), y1 = toY(A.y), x2 = toX(B.x), y2 = toY(B.y);
      var blen = Math.hypot(x2 - x1, y2 - y1);
      if (blen < 14) { return; }
      var uxB = (x2 - x1) / blen, uyB = (y2 - y1) / blen;
      ctx.save();
      ctx.fillStyle = light ? "#ffffff" : "#14171d";
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 1.8;
      if (bm.releaseA) {
        var edgeA = colEdgeDistPx(colBoxByNodeId[bm.a], uxB, uyB);
        var offA = edgeA > 0 ? (edgeA + relR2 + 2.5) : relBaseOff2;
        offA = Math.min(offA, blen * 0.42);
        ctx.beginPath();
        ctx.arc(x1 + uxB * offA, y1 + uyB * offA, relR2, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
      }
      if (bm.releaseB) {
        var edgeB = colEdgeDistPx(colBoxByNodeId[bm.b], -uxB, -uyB);
        var offB = edgeB > 0 ? (edgeB + relR2 + 2.5) : relBaseOff2;
        offB = Math.min(offB, blen * 0.42);
        ctx.beginPath();
        ctx.arc(x2 - uxB * offB, y2 - uyB * offB, relR2, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    });

    // 7. 节点小点（选中节点高亮显示外环；圆点、编号与节点荷载标记均随全局显示比例缩放）
    var ndSelR = clamp(5.5 * symK, 3.5, 13);
    var ndR = clamp((ui.tool === "node" ? 3.5 : 2.6) * symK, 1.8, 8);
    var ndLdR = clamp(7.5 * ldScale, 4.5, 22);
    sf.nodes.forEach(function (n) {
      var isSelN = isSelFn("nodes", n.id);
      var isL3NodeLd = !!(sf._l3NodeLoadOvIds && sf._l3NodeLoadOvIds[n.id]);
      var ghostNPlan = isStoryLoadDiff && !isL3NodeLd && !isSelN;
      var nx = toX(n.x), ny = toY(n.y);
      ctx.save();
      if (ghostNPlan) { ctx.globalAlpha = l4DimAlpha; }
      if (isSelN) {
        ctx.fillStyle = "#ef4444";
        ctx.strokeStyle = "#fef08a";
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(nx, ny, ndSelR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      } else if (D.showNodes !== false) {
        ctx.fillStyle = (isStoryLoadDiff && isL3NodeLd) ? l4LoadHiCol : (ui.tool === "node" ? "#f59e0b" : (ghostNPlan ? l4GhostCol : (light ? "#64748b" : "#94a3b8")));
        ctx.beginPath(); ctx.arc(nx, ny, ndR, 0, Math.PI * 2); ctx.fill();
      }
      if (isIdOn("node") || (!isLoadScene && isSelN)) {
        ctx.fillStyle = isSelN ? "#ef4444" : (light ? "#475569" : "#cbd5e1");
        ctx.font = bmFont + "px Consolas";
        ctx.fillText(n.id, nx + Math.max(5, Math.round(ndR + 3)), ny + Math.max(9, Math.round(bmFont * 1.1)));
      }
      // 节点荷载（仅荷载面板 / 检查-导荷视图且开启「节点/梁荷载」时显示）
      if (isLoadOn("nodeBeam") || isLoadValOn("nodeBeam")) {
        var nFz = 0, nFx = 0, nFy = 0;
        var nlCases = (sf.nodeLoads && typeof sf.nodeLoads === "object") ? sf.nodeLoads : null;
        if (nlCases) {
          ["D", "L", "Wx", "Wy"].forEach(function (cid) {
            var ndl = nlCases[cid] && nlCases[cid][n.id];
            if (ndl) {
              nFx += num(ndl.fx, 0); nFy += num(ndl.fy, 0); nFz += num(ndl.fz, 0);
            }
          });
        }
        if (Math.abs(nFx) > 1e-6 || Math.abs(nFy) > 1e-6 || Math.abs(nFz) > 1e-6) {
          if (isLoadOn("nodeBeam")) {
            ctx.strokeStyle = ghostNPlan ? l4GhostCol : ((isStoryLoadDiff && isL3NodeLd) ? l4LoadHiCol : (light ? "#ea580c" : "#fb923c"));
            ctx.lineWidth = 1.8;
            ctx.beginPath(); ctx.arc(nx, ny, ndLdR, 0, Math.PI * 2); ctx.stroke();
          }
          if (isLoadValOn("nodeBeam")) {
            var np = [];
            if (Math.abs(nFz) > 1e-6) { np.push("Fz=" + fmtLoadNum(nFz)); }
            if (Math.abs(nFx) > 1e-6) { np.push("Fx=" + fmtLoadNum(nFx)); }
            if (Math.abs(nFy) > 1e-6) { np.push("Fy=" + fmtLoadNum(nFy)); }
            ctx.fillStyle = ghostNPlan ? l4GhostTxt : ((isStoryLoadDiff && isL3NodeLd) ? l4LoadHiCol : (light ? "#c2410c" : "#fdba74"));
            ctx.font = "600 " + bmLdFont + "px Consolas";
            ctx.fillText(np.join(" "), nx + Math.round(ndLdR + 2), ny - Math.max(5, Math.round(bmLdFont * 0.55)));
          }
        }
      }
      ctx.restore();
    });

    // 7.5 检查模式 YJK 平面覆盖层（漏载楼板标红、截面/材料/角色着色、问题气泡）
    if (D.menu === "check") {
      var chkViz = D.checkViz || "issues";
      var pal = (global.FrameModelCheck && global.FrameModelCheck.PALETTE) || ["#38bdf8", "#f59e0b", "#34d399", "#a78bfa", "#fb7185", "#2dd4bf"];
      ctx.save();
      // 楼板漏载标红（仅在「导荷」视图统一展示，避免在「问题」视图一股脑叠画）
      if (chkViz === "load") {
        (sf.slabs || []).forEach(function (slab) {
          if (slab && slab.isOpening) { return; }
          var ptsS = (slab.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
          if (ptsS.length < 3) { return; }
          var qD0 = Math.abs(num(slab.loads && slab.loads.D, 0));
          var qL0 = Math.abs(num(slab.loads && slab.loads.L, 0));
          var isMissing = (qD0 <= 1e-6 && qL0 <= 1e-6);
          if (isMissing) {
            ctx.beginPath();
            ptsS.forEach(function (p, idx) { if (idx === 0) { ctx.moveTo(toX(p.x), toY(p.y)); } else { ctx.lineTo(toX(p.x), toY(p.y)); } });
            ctx.closePath();
            ctx.fillStyle = "rgba(239,68,68,0.18)";
            ctx.strokeStyle = "#ef4444";
            ctx.lineWidth = 2;
            ctx.setLineDash([5, 3]);
            ctx.fill(); ctx.stroke();
            ctx.setLineDash([]);
            var cxM = ptsS.reduce(function (s, p) { return s + p.x; }, 0) / ptsS.length;
            var cyM = ptsS.reduce(function (s, p) { return s + p.y; }, 0) / ptsS.length;
            ctx.fillStyle = "#ef4444";
            ctx.font = "700 " + axFont + "px Segoe UI, Microsoft YaHei";
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillText("⚠ 漏输板载", toX(cxM), toY(cyM) + Math.max(14, Math.round(slTitleFont * 1.8)));
          }
        });
      }
      // 截面 / 材料 / 角色着色已直接融合于步骤 2~6（楼板/梁/墙/撑/柱）中，避免盖住铰接圆、墙洞口与节点标注
      // 检查高亮与聚焦隔离：点击「定位」始终高亮标识目标构件；开启「聚焦」时额外叠加半透明灰罩并显示顶部浮标
      if (host && host.getCheckHighlight) {
        var effChkHl = host.getCheckHighlight();
        var hasChkHl = !!(effChkHl && (
          (D.checkIsolate && effChkHl._emptyFocus) ||
          (effChkHl.nodeIds && effChkHl.nodeIds.length) ||
          (effChkHl.memberIds && effChkHl.memberIds.length) ||
          (effChkHl.areaIds && effChkHl.areaIds.length) ||
          (effChkHl.yjkTargets && effChkHl.yjkTargets.length)
        ));
        if (hasChkHl) {
          var cmapH = host.getCompileMap ? host.getCompileMap() : null;
          var hlNIds = {}, hlCIds = {}, hlBIds = {}, hlWIds = {}, hlBrIds = {}, hlSIds = {};
          if (effChkHl.yjkTargets && effChkHl.yjkTargets.length) {
            effChkHl.yjkTargets.forEach(function (yt) {
              if (!yt || (yt.stdFloorId && yt.stdFloorId !== sf.id)) { return; }
              if (isStoryView && storyOpts.story && yt.storyId && yt.storyId !== storyOpts.story.id) { return; }
              var nk = String(yt.kind || "").toLowerCase();
              if ((nk === "node" || nk === "nodes" || nk === "stdnode") && yt.itemId) { hlNIds[yt.itemId] = true; }
              else if ((nk === "col" || nk === "cols" || nk === "column" || nk === "columns" || nk === "stdcol") && yt.itemId) { hlCIds[yt.itemId] = true; }
              else if ((nk === "beam" || nk === "beams" || nk === "stdbeam") && yt.itemId) { hlBIds[yt.itemId] = true; }
              else if ((nk === "wall" || nk === "walls" || nk === "stdwall") && yt.itemId) { hlWIds[yt.itemId] = true; }
              else if ((nk === "brace" || nk === "braces" || nk === "stdbrace") && yt.itemId) { hlBrIds[yt.itemId] = true; }
              else if ((nk === "slab" || nk === "slabs" || nk === "stdslab") && yt.itemId) { hlSIds[yt.itemId] = true; }
            });
          }
          if (cmapH) {
            var stIdMatch = isStoryView && storyOpts.story ? storyOpts.story.id : null;
            var matchStoryOf = function (ci) {
              if (!ci) { return false; }
              if (stIdMatch) { return ci.storyId === stIdMatch; }
              return ci.stdFloorId === sf.id;
            };
            (effChkHl.memberIds || []).forEach(function (mid) {
              var ci = cmapH.members && cmapH.members[mid];
              if (!matchStoryOf(ci) || !ci.itemId) { return; }
              if (ci.source === "stdCol") { hlCIds[ci.itemId] = true; }
              else if (ci.source === "stdBeam") { hlBIds[ci.itemId] = true; }
              else if (ci.source === "stdBrace") { hlBrIds[ci.itemId] = true; }
            });
            (effChkHl.areaIds || []).forEach(function (aid) {
              var ci = cmapH.areas && cmapH.areas[aid];
              if (!matchStoryOf(ci) || !ci.itemId) { return; }
              if (ci.source === "stdWall") { hlWIds[ci.itemId] = true; }
              else if (ci.source === "stdSlab") { hlSIds[ci.itemId] = true; }
            });
            if (cmapH.storyNodes) {
              var hlNSet = {};
              (effChkHl.nodeIds || []).forEach(function (nid) { hlNSet[nid] = true; });
              Object.keys(cmapH.storyNodes).forEach(function (sid) {
                if (stIdMatch && sid !== stIdMatch) { return; }
                var stObj = (proj.storyAssembly || []).filter(function (s) { return s.id === sid; })[0];
                if (!stIdMatch && (!stObj || stObj.stdFloorId !== sf.id)) { return; }
                var sn = cmapH.storyNodes[sid];
                ["top", "bot"].forEach(function (tb) {
                  if (!sn || !sn[tb]) { return; }
                  Object.keys(sn[tb]).forEach(function (sfNid) {
                    if (hlNSet[sn[tb][sfNid]]) { hlNIds[sfNid] = true; }
                  });
                });
              });
            }
          }
          var hlColP = effChkHl.severity === "error" ? "#ef4444" : (effChkHl.severity === "warning" ? "#f59e0b" : "#38bdf8");
          if (D.checkIsolate) {
            ctx.fillStyle = light ? "rgba(248,250,252,0.74)" : "rgba(18,20,26,0.74)";
            ctx.fillRect(0, 0, cw, ch);
          }
          // 重绘匹配到的楼板 / 墙 / 梁 / 撑 / 柱 / 节点
          (sf.slabs || []).forEach(function (sl) {
            if (!hlSIds[sl.id]) { return; }
            var pts = (sl.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
            if (pts.length < 3) { return; }
            ctx.beginPath();
            pts.forEach(function (p, i) { if (i === 0) { ctx.moveTo(toX(p.x), toY(p.y)); } else { ctx.lineTo(toX(p.x), toY(p.y)); } });
            ctx.closePath();
            ctx.fillStyle = hlColP + "38"; ctx.strokeStyle = hlColP; ctx.lineWidth = 2.4;
            ctx.fill(); ctx.stroke();
          });
          (sf.walls || []).forEach(function (wl) {
            if (!hlWIds[wl.id]) { return; }
            var A = nMap[wl.a], B = nMap[wl.b]; if (!A || !B) { return; }
            ctx.strokeStyle = hlColP; ctx.lineWidth = Math.max(4, num(wl.t, 0.25) * bs);
            ctx.beginPath(); ctx.moveTo(toX(A.x), toY(A.y)); ctx.lineTo(toX(B.x), toY(B.y)); ctx.stroke();
          });
          (sf.beams || []).forEach(function (bm) {
            if (!hlBIds[bm.id]) { return; }
            var A = nMap[bm.a], B = nMap[bm.b]; if (!A || !B) { return; }
            ctx.strokeStyle = hlColP; ctx.lineWidth = 5; ctx.lineCap = "round";
            ctx.beginPath(); ctx.moveTo(toX(A.x), toY(A.y)); ctx.lineTo(toX(B.x), toY(B.y)); ctx.stroke();
          });
          (sf.braces || []).forEach(function (br) {
            if (!hlBrIds[br.id]) { return; }
            var A = nMap[br.a], B = nMap[br.b]; if (!A || !B) { return; }
            ctx.strokeStyle = hlColP; ctx.lineWidth = 4; ctx.setLineDash([6, 3]);
            ctx.beginPath(); ctx.moveTo(toX(A.x), toY(A.y)); ctx.lineTo(toX(B.x), toY(B.y)); ctx.stroke();
            ctx.setLineDash([]);
          });
          (sf.columns || []).forEach(function (col) {
            if (!hlCIds[col.id]) { return; }
            var N = nMap[col.nodeId]; if (!N) { return; }
            drawPlanColShape(ctx, toX(N.x), toY(N.y), col.sec, bs, hlColP, light ? "#0f172a" : "#ffffff", 2, planBgCol);
          });
          (sf.nodes || []).forEach(function (n) {
            if (!hlNIds[n.id]) { return; }
            var nxH = toX(n.x), nyH = toY(n.y);
            ctx.fillStyle = hlColP + "44"; ctx.strokeStyle = hlColP; ctx.lineWidth = 2.4;
            ctx.beginPath(); ctx.arc(nxH, nyH, clamp(10 * symK, 6, 22), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          });
          if (D.checkIsolate && isMainPlan && effChkHl.label) {
            var isoTxtP = "已聚焦 · " + effChkHl.label;
            ctx.font = "600 12px Segoe UI, Microsoft YaHei";
            var isoWP = ctx.measureText(isoTxtP).width + 24;
            var isoXP = (cw - isoWP) / 2, isoYP = 14;
            ctx.fillStyle = light ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.90)";
            ctx.strokeStyle = effChkHl._emptyFocus ? "#f59e0b" : hlColP;
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            if (ctx.roundRect) { ctx.roundRect(isoXP, isoYP, isoWP, 26, 13); } else { ctx.rect(isoXP, isoYP, isoWP, 26); }
            ctx.fill(); ctx.stroke();
            ctx.fillStyle = effChkHl._emptyFocus ? (light ? "#b45309" : "#fbbf24") : (light ? "#0f172a" : "#f8fafc");
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillText(isoTxtP, cw / 2, isoYP + 13);
          }
        }
      }
      ctx.restore();
    }

    // 8. 框选/批量布柱矩形橡皮筋
    if (!isStoryView && ui.boxSel && Math.hypot(ui.boxSel.cx - ui.boxSel.sx, ui.boxSel.cy - ui.boxSel.sy) > 4) {
      var bx0 = Math.min(ui.boxSel.sx, ui.boxSel.cx), by0 = Math.min(ui.boxSel.sy, ui.boxSel.cy);
      var bw0 = Math.abs(ui.boxSel.cx - ui.boxSel.sx), bh0 = Math.abs(ui.boxSel.cy - ui.boxSel.sy);
      var isCross = ui.boxSel.cx < ui.boxSel.sx;
      ctx.save();
      if (ui.boxSel.mode === "col") {
        ctx.fillStyle = "rgba(245,158,11,0.14)";
        ctx.strokeStyle = "#f59e0b";
        ctx.setLineDash([5, 3]);
      } else if (isCross) {
        ctx.fillStyle = "rgba(16,185,129,0.14)";
        ctx.strokeStyle = "#10b981";
        ctx.setLineDash([5, 3]);
      } else {
        ctx.fillStyle = "rgba(59,130,246,0.14)";
        ctx.strokeStyle = "#3b82f6";
        ctx.setLineDash([]);
      }
      ctx.lineWidth = 1.5;
      ctx.fillRect(bx0, by0, bw0, bh0);
      ctx.strokeRect(bx0, by0, bw0, bh0);
      ctx.restore();
    }

    // 9. 两点交互橡皮筋（绘轴/布梁/墙/撑/移动/拷贝/镜像）与捕捉十字丝
    if (!isStoryView && ui.pendingPt && ui.hoverPt) {
      ctx.save();
      var pCol = (ui.tool === "move" || ui.tool === "copy") ? "#22c55e" : (ui.tool === "mirror" ? "#a855f7" : "#f59e0b");
      ctx.strokeStyle = pCol;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(toX(ui.pendingPt.x), toY(ui.pendingPt.y));
      ctx.lineTo(toX(ui.hoverPt.x), toY(ui.hoverPt.y));
      ctx.stroke();
      var ddx = ui.hoverPt.x - ui.pendingPt.x, ddy = ui.hoverPt.y - ui.pendingPt.y;
      var dlen = Math.hypot(ddx, ddy);
      if (dlen > 0.05) {
        var mxL = (toX(ui.pendingPt.x) + toX(ui.hoverPt.x)) / 2;
        var myL = (toY(ui.pendingPt.y) + toY(ui.hoverPt.y)) / 2;
        var rbFont = +(clamp(10.5 * clamp(gScale, 0.75, 2.0), 7, 22)).toFixed(1);
        var rbH = Math.round(rbFont * 1.55);
        ctx.setLineDash([]);
        ctx.fillStyle = light ? "rgba(255,255,255,0.9)" : "rgba(15,23,42,0.88)";
        ctx.font = "600 " + rbFont + "px Consolas";
        var lblL = "L=" + dlen.toFixed(2) + "m (Δ" + ddx.toFixed(1) + "," + ddy.toFixed(1) + ")";
        var lw = ctx.measureText(lblL).width + 10;
        ctx.fillRect(mxL - lw / 2, myL - rbH - 2, lw, rbH);
        ctx.fillStyle = pCol;
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(lblL, mxL, myL - rbH / 2 - 2);
      }
      ctx.restore();
    }
    // 9b. 手动添板（slabDraw）多边形预览与闭合高亮
    if (!isStoryView && ui.tool === "slabDraw" && ui.pendingSlabPts && ui.pendingSlabPts.length) {
      var sPts = ui.pendingSlabPts;
      var canClose = sPts.length >= 3 && ui.hoverPt && Math.hypot(ui.hoverPt.x - sPts[0].x, ui.hoverPt.y - sPts[0].y) < 0.25;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(toX(sPts[0].x), toY(sPts[0].y));
      for (var siP = 1; siP < sPts.length; siP++) {
        ctx.lineTo(toX(sPts[siP].x), toY(sPts[siP].y));
      }
      if (ui.hoverPt && !canClose) {
        ctx.lineTo(toX(ui.hoverPt.x), toY(ui.hoverPt.y));
      }
      if (sPts.length >= 2) {
        ctx.closePath();
        ctx.fillStyle = canClose
          ? (light ? "rgba(16,185,129,0.22)" : "rgba(52,211,153,0.22)")
          : (light ? "rgba(37,99,235,0.16)" : "rgba(56,189,248,0.18)");
        ctx.fill();
      }
      ctx.strokeStyle = canClose ? "#10b981" : (light ? "#2563eb" : "#38bdf8");
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      var ptR = clamp(4.2 * symK, 2.8, 10);
      for (var vi = 0; vi < sPts.length; vi++) {
        var vx = toX(sPts[vi].x), vy = toY(sPts[vi].y);
        ctx.beginPath();
        ctx.arc(vx, vy, vi === 0 && canClose ? ptR * 1.45 : ptR, 0, Math.PI * 2);
        ctx.fillStyle = vi === 0 ? "#10b981" : "#2563eb";
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (canClose) {
        var cFont = +(clamp(10.5 * clamp(gScale, 0.75, 2.0), 7, 20)).toFixed(1);
        ctx.font = "600 " + cFont + "px Segoe UI, Microsoft YaHei";
        ctx.fillStyle = "#10b981";
        ctx.textAlign = "left"; ctx.textBaseline = "bottom";
        ctx.fillText("点击闭合生成板", toX(sPts[0].x) + ptR + 5, toY(sPts[0].y) - 4);
      }
      ctx.restore();
    }
    // 9c. 选择生板（slab）悬停封闭房间高亮预览
    if (!isStoryView && ui.tool === "slab" && !ui.boxSel && ui.hoverSlabFace && ui.hoverSlabFace.pts && ui.hoverSlabFace.pts.length >= 3) {
      var hf = ui.hoverSlabFace;
      var hfEx = hf.existingSlab;
      var isOpHf = !!(hfEx && hfEx.isOpening);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(toX(hf.pts[0].x), toY(hf.pts[0].y));
      for (var hfi = 1; hfi < hf.pts.length; hfi++) {
        ctx.lineTo(toX(hf.pts[hfi].x), toY(hf.pts[hfi].y));
      }
      ctx.closePath();
      if (!hfEx) {
        ctx.fillStyle = light ? "rgba(16,185,129,0.20)" : "rgba(52,211,153,0.22)";
        ctx.strokeStyle = "#10b981";
      } else if (isOpHf) {
        ctx.fillStyle = light ? "rgba(245,158,11,0.18)" : "rgba(251,191,36,0.20)";
        ctx.strokeStyle = "#f59e0b";
      } else {
        ctx.fillStyle = light ? "rgba(100,116,139,0.10)" : "rgba(148,163,184,0.12)";
        ctx.strokeStyle = light ? "#64748b" : "#94a3b8";
      }
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (hf.interiorPt) {
        var hLbl = !hfEx
          ? ("+ 点击生板 h=" + Math.round(num(ui.defaults.slabT, 0.12) * 1000) + "mm")
          : (isOpHf ? ("板洞 " + hfEx.id + " · 点击恢复为楼板") : ("已有 " + hfEx.id + " (h=" + Math.round(num(hfEx.t, 0.12) * 1000) + "mm，不覆盖)"));
        var hfFont = +(clamp(10.5 * clamp(gScale, 0.75, 2.0), 8, 18)).toFixed(1);
        ctx.font = "600 " + hfFont + "px Segoe UI, Microsoft YaHei";
        var hTw = ctx.measureText(hLbl).width + 12, hTh = Math.round(hfFont * 1.6);
        var hCx = toX(hf.interiorPt.x), hCy = toY(hf.interiorPt.y);
        ctx.fillStyle = light ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.90)";
        ctx.fillRect(hCx - hTw / 2, hCy - hTh / 2, hTw, hTh);
        ctx.strokeStyle = ctx.strokeStyle;
        ctx.lineWidth = 1;
        ctx.strokeRect(hCx - hTw / 2, hCy - hTh / 2, hTw, hTh);
        ctx.fillStyle = !hfEx ? "#059669" : (isOpHf ? "#d97706" : (light ? "#475569" : "#cbd5e1"));
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(hLbl, hCx, hCy);
      }
      ctx.restore();
    }
    if (!isStoryView && ui.hoverPt && ui.tool !== "slab" && (ui.tool !== "select" || ui.hoverPt.snapKind === "node")) {
      var hx = toX(ui.hoverPt.x), hy = toY(ui.hoverPt.y);
      var snR = clamp(7 * symK, 4.5, 16), snArm = Math.round(snR * 1.55);
      ctx.save();
      ctx.strokeStyle = ui.hoverPt.snapKind === "node" ? "#22c55e" : (ui.hoverPt.snapKind === "grid" ? "#f59e0b" : "#38bdf8");
      ctx.lineWidth = ui.hoverPt.snapKind === "node" ? 1.8 : 1.5;
      ctx.beginPath(); ctx.arc(hx, hy, snR, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(hx - snArm, hy); ctx.lineTo(hx + snArm, hy); ctx.moveTo(hx, hy - snArm); ctx.lineTo(hx, hy + snArm); ctx.stroke();
      if (ui.hoverPt.snapKind && ui.hoverPt.snapKind !== "free") {
        var sTxt = ui.hoverPt.snapKind === "node"
          ? (ui.hoverPt.stdNodeId ? (ui.hoverPt.stdNodeId + " 节点") : "节点")
          : (ui.hoverPt.snapKind === "grid" ? "轴交点" : (ui.hoverPt.snapKind === "mid" ? "中点" : "轴线"));
        var snFont = +(clamp(10 * clamp(gScale, 0.75, 2.0), 7, 20)).toFixed(1);
        var snH = Math.round(snFont * 1.5);
        ctx.fillStyle = light ? "rgba(255,255,255,0.9)" : "rgba(15,23,42,0.85)";
        ctx.font = snFont + "px Segoe UI, Microsoft YaHei";
        ctx.fillRect(hx + snR + 3, hy - snH - 1, ctx.measureText(sTxt).width + 8, snH);
        ctx.fillStyle = ctx.strokeStyle;
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillText(sTxt, hx + snR + 7, hy - snH / 2 - 1);
      }
      ctx.restore();
    }

    // 10. 鼠标悬停构件信息浮框（免点选快速核查截面/偏心/荷载）
    if (!isStoryView && ui.hoverElem && ui.tool === "select" && !ui.boxSel && !ui.pan) {
      var hv = ui.hoverElem, hLines = [];
      if (hv.kind === "beam") {
        var hb = sf.beams.filter(function (x) { return x.id === hv.id; })[0];
        if (hb) {
          var hInfo = beamDirectLoadInfo(hb);
          hLines.push("梁 " + hb.id + " · " + planSecLabel(hb.sec, 0.3, 0.6) + " · " + ((hb.mat && hb.mat.label) || "C30"));
          if (Math.abs(num(hb.offset, 0)) > 1e-4) { hLines.push("偏轴: " + num(hb.offset, 0).toFixed(3) + " m"); }
          if (hb.releaseA || hb.releaseB) { hLines.push("释放: " + (hb.releaseA ? "A铰 " : "") + (hb.releaseB ? "B铰" : "")); }
          if (hInfo.hasAny) { hLines.push("墙载: 恒" + fmtLoadNum(hInfo.absD) + " / 活" + fmtLoadNum(hInfo.absL) + " kN/m"); }
        }
      } else if (hv.kind === "col") {
        var hc = sf.columns.filter(function (x) { return x.id === hv.id; })[0];
        if (hc) {
          hLines.push("柱 " + hc.id + " · " + planSecLabel(hc.sec, 0.5, 0.5) + " · " + ((hc.mat && hc.mat.label) || "C30"));
          if (Math.abs(num(hc.eccX, 0)) > 1e-4 || Math.abs(num(hc.eccY, 0)) > 1e-4) {
            hLines.push("偏心: (" + num(hc.eccX, 0).toFixed(2) + ", " + num(hc.eccY, 0).toFixed(2) + ")m");
          }
        }
      } else if (hv.kind === "slab") {
        var hs = sf.slabs.filter(function (x) { return x.id === hv.id; })[0];
        if (hs) {
          if (hs.isOpening) {
            hLines.push("板洞 " + hs.id + "（不计自重与导荷）");
          } else {
            hLines.push("楼板 " + hs.id + " · h=" + Math.round(num(hs.t, 0.12) * 1000) + "mm · " + (hs.loadMode || "twoWay"));
            hLines.push((autoSlabSW ? "附D=" : "总D=") + fmtLoadNum(hs.loads && hs.loads.D) + " / L=" + fmtLoadNum(hs.loads && hs.loads.L) + " kN/m²");
          }
        }
      } else if (hv.kind === "wall") {
        var hw = sf.walls.filter(function (x) { return x.id === hv.id; })[0];
        if (hw) {
          hLines.push("剪力墙 " + hw.id + " · t=" + Math.round(num(hw.t, 0.25) * 1000) + "mm · " + ((hw.mat && hw.mat.label) || "C30"));
        }
      }
      if (hLines.length) {
        ctx.save();
        ctx.font = "11px Segoe UI, Microsoft YaHei";
        var hMaxW = 0;
        hLines.forEach(function (l) { hMaxW = Math.max(hMaxW, ctx.measureText(l).width); });
        var boxW = hMaxW + 16, boxH = hLines.length * 16 + 10;
        var tx = Math.min(cw - boxW - 10, hv.px + 14);
        var ty = Math.min(ch - boxH - 10, Math.max(10, hv.py + 14));
        ctx.fillStyle = light ? "rgba(255,255,255,0.95)" : "rgba(15,23,42,0.94)";
        ctx.strokeStyle = light ? "#cbd5e1" : "#475569";
        ctx.lineWidth = 1;
        ctx.fillRect(tx, ty, boxW, boxH);
        ctx.strokeRect(tx, ty, boxW, boxH);
        ctx.fillStyle = light ? "#0f172a" : "#f1f5f9";
        ctx.textAlign = "left"; ctx.textBaseline = "top";
        hLines.forEach(function (l, i) { ctx.fillText(l, tx + 8, ty + 6 + i * 16); });
        ctx.restore();
      }
    }

    // 左下角图例与当前标准层/楼层角标（小窗缩略图不绘制角标以免遮挡）
    if (isMainPlan) {
      ctx.save();
      ctx.fillStyle = light ? "rgba(255,255,255,0.88)" : "rgba(20,23,29,0.84)";
      ctx.strokeStyle = light ? "#cbd5e1" : "#334155";
      ctx.lineWidth = 1;
      var badgeTxt;
      if (isStoryView) {
        var stB = storyOpts.story;
        var zTopB = isFinite(stB.topElev) ? stB.topElev : (num(stB.baseElev, 0) + num(stB.height, 3.6));
        badgeTxt = "楼层平面 · " + (stB.name || stB.id) + " (" + sf.name + ")  |  标高 " + zTopB.toFixed(2) + "m  |  层高 " + num(stB.height, sf.defaultHeight || 3.6) + "m" + onionRefLabel;
      } else {
        badgeTxt = sf.name + "  |  默认层高 " + sf.defaultHeight + "m  |  工具：" + ui.tool +
          (ui.selFilter && ui.selFilter !== "all" ? ("  |  过滤:" + ui.selFilter) : "") +
          onionRefLabel +
          (hasAnySel() ? ("  |  已选 " + totalSelCount() + " 项") : "");
      }
      ctx.font = "12px Segoe UI, Microsoft YaHei";
      var tw = ctx.measureText(badgeTxt).width + 20;
      ctx.fillRect(12, ch - 36, tw, 24);
      ctx.strokeRect(12, ch - 36, tw, 24);
      ctx.fillStyle = light ? "#1e293b" : "#e2e8f0";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeTxt, 22, ch - 24);
      ctx.restore();
    }
  }

  /* ==================== 4. 2D 平面鼠标捕捉、框选与交互 ==================== */

  function snapPlanPoint(proj, sf, wx, wy, orthoFrom) {
    if (orthoFrom) {
      if (Math.abs(wx - orthoFrom.x) >= Math.abs(wy - orthoFrom.y)) { wy = orthoFrom.y; }
      else { wx = orthoFrom.x; }
    }
    var pxScale = (ui.viewTf && typeof ui.viewTf.toX === "function") ? Math.abs(ui.viewTf.toX(1) - ui.viewTf.toX(0)) : 0;
    var nodeTolW = pxScale > 1e-6 ? Math.min(1.5, Math.max(0.02, 16 / pxScale)) : 0.60;
    var gridTolW = pxScale > 1e-6 ? Math.min(1.5, Math.max(0.02, 14 / pxScale)) : 0.60;
    var midTolW = pxScale > 1e-6 ? Math.min(1.2, Math.max(0.02, 12 / pxScale)) : 0.45;
    var axisTolW = pxScale > 1e-6 ? Math.min(1.0, Math.max(0.02, 10 / pxScale)) : 0.35;
    var best = null, bd = nodeTolW;
    // 1. 已有标准层节点
    (sf.nodes || []).forEach(function (n) {
      var d = Math.hypot(n.x - wx, n.y - wy);
      if (d < bd) { bd = d; best = { x: n.x, y: n.y, stdNodeId: n.id, snapKind: "node" }; }
    });
    // 2. 主轴网与辅助轴线交点
    if (!best) {
      bd = gridTolW;
      FrameYJK.gridIntersections(proj).forEach(function (p) {
        var d = Math.hypot(p.x - wx, p.y - wy);
        if (d < bd) { bd = d; best = { x: p.x, y: p.y, stdNodeId: null, snapKind: "grid", label: p.labelX + "/" + p.labelY }; }
      });
    }
    // 3. 梁中点捕捉
    if (!best) {
      bd = midTolW;
      var nMap = {};
      (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
      (sf.beams || []).forEach(function (b) {
        var A = nMap[b.a], B = nMap[b.b];
        if (!A || !B) { return; }
        var mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
        var d = Math.hypot(mx - wx, my - wy);
        if (d < bd) { bd = d; best = { x: Math.round(mx * 1000) / 1000, y: Math.round(my * 1000) / 1000, stdNodeId: null, snapKind: "mid" }; }
      });
    }
    // 4. 轴线/辅助轴线上垂足投影
    if (!best) {
      var lBd = axisTolW;
      FrameYJK.gridLinesOf(proj).forEach(function (ln) {
        var dx = ln.x2 - ln.x1, dy = ln.y2 - ln.y1, l2 = dx * dx + dy * dy;
        if (l2 < 1e-8) { return; }
        var t = Math.max(0, Math.min(1, ((wx - ln.x1) * dx + (wy - ln.y1) * dy) / l2));
        var px = ln.x1 + t * dx, py = ln.y1 + t * dy;
        var d = Math.hypot(px - wx, py - wy);
        if (d < lBd) {
          lBd = d;
          best = { x: Math.round(px * 20) / 20, y: Math.round(py * 20) / 20, stdNodeId: null, snapKind: "axis", label: ln.label };
        }
      });
    }
    if (!best) {
      best = { x: Math.round(wx * 2) / 2, y: Math.round(wy * 2) / 2, stdNodeId: null, snapKind: "free" };
    }
    return best;
  }

  function distSeg2D(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) { return Math.hypot(px - x1, py - y1); }
    var t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function ptInPoly2D(x, y, pts) {
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      var hit = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi);
      if (hit) { inside = !inside; }
    }
    return inside;
  }

  function segIntersectsRect(x1, y1, x2, y2, minX, minY, maxX, maxY) {
    var in1 = (x1 >= minX && x1 <= maxX && y1 >= minY && y1 <= maxY);
    var in2 = (x2 >= minX && x2 <= maxX && y2 >= minY && y2 <= maxY);
    if (in1 || in2) { return true; }
    if (Math.max(x1, x2) < minX || Math.min(x1, x2) > maxX || Math.max(y1, y2) < minY || Math.min(y1, y2) > maxY) { return false; }
    var edges = [
      [minX, minY, maxX, minY], [maxX, minY, maxX, maxY],
      [maxX, maxY, minX, maxY], [minX, maxY, minX, minY]
    ];
    function ccw(ax, ay, bx, by, cx, cy) { return (cy - ay) * (bx - ax) > (by - ay) * (cx - ax); }
    for (var i = 0; i < 4; i++) {
      var e = edges[i];
      if (ccw(x1, y1, e[0], e[1], e[2], e[3]) !== ccw(x2, y2, e[0], e[1], e[2], e[3]) &&
          ccw(x1, y1, x2, y2, e[0], e[1]) !== ccw(x1, y1, x2, y2, e[2], e[3])) {
        return true;
      }
    }
    return false;
  }

  function pickAnyGridOrAxisLine(proj, px, py) {
    var tf = ui.viewTf;
    if (!tf || !proj) { return null; }
    var lines = FrameYJK.gridLinesOf(proj);
    var best = null, bd = 12;
    lines.forEach(function (ln) {
      var d = distSeg2D(px, py, tf.toX(ln.x1), tf.toY(ln.y1), tf.toX(ln.x2), tf.toY(ln.y2));
      if (d < bd) { bd = d; best = ln; }
    });
    return best;
  }

  function pickPlanItem(proj, sf, px, py) {
    var tf = ui.viewTf;
    if (!tf || !sf) { return null; }
    var nMap = {};
    sf.nodes.forEach(function (n) { nMap[n.id] = n; });
    var colNodeSet = {};
    sf.columns.forEach(function (c) { colNodeSet[c.nodeId] = true; });
    var i;
    var sfFlt = ui.selFilter || "all";
    var allowPick = function (k) { return sfFlt === "all" || sfFlt === k; };
    // 0. 节点模式下优先拾取任意节点
    if (ui.tool === "node" || sfFlt === "node") {
      for (i = 0; i < sf.nodes.length; i++) {
        var nn = sf.nodes[i];
        if (Math.hypot(tf.toX(nn.x) - px, tf.toY(nn.y) - py) <= 10) { return { kind: "node", id: nn.id, sfId: sf.id }; }
      }
    }
    // 1. 柱
    if (allowPick("col")) {
      for (i = 0; i < sf.columns.length; i++) {
        var c = sf.columns[i], N = nMap[c.nodeId];
        if (!N) { continue; }
        if (Math.hypot(tf.toX(N.x) - px, tf.toY(N.y) - py) <= 13) { return { kind: "col", id: c.id, sfId: sf.id }; }
      }
    }
    // 1b. 无柱节点（可直接点击选中编辑坐标/删除）
    if (allowPick("node")) {
      for (i = 0; i < sf.nodes.length; i++) {
        var nd = sf.nodes[i];
        if (colNodeSet[nd.id]) { continue; }
        if (Math.hypot(tf.toX(nd.x) - px, tf.toY(nd.y) - py) <= 9) { return { kind: "node", id: nd.id, sfId: sf.id }; }
      }
    }
    // 2. 墙
    if (allowPick("wall")) {
      for (i = 0; i < sf.walls.length; i++) {
        var w = sf.walls[i], A = nMap[w.a], B = nMap[w.b];
        if (!A || !B) { continue; }
        if (distSeg2D(px, py, tf.toX(A.x), tf.toY(A.y), tf.toX(B.x), tf.toY(B.y)) <= 9) { return { kind: "wall", id: w.id, sfId: sf.id }; }
      }
    }
    // 3. 梁
    if (allowPick("beam")) {
      for (i = 0; i < sf.beams.length; i++) {
        var b = sf.beams[i], BA = nMap[b.a], BB = nMap[b.b];
        if (!BA || !BB) { continue; }
        if (distSeg2D(px, py, tf.toX(BA.x), tf.toY(BA.y), tf.toX(BB.x), tf.toY(BB.y)) <= 8) { return { kind: "beam", id: b.id, sfId: sf.id }; }
      }
    }
    // 4. 斜撑
    if (allowPick("brace")) {
      for (i = 0; i < sf.braces.length; i++) {
        var br = sf.braces[i], RA = nMap[br.a && br.a.nodeId], RB = nMap[br.b && br.b.nodeId];
        if (!RA || !RB) { continue; }
        if (distSeg2D(px, py, tf.toX(RA.x), tf.toY(RA.y), tf.toX(RB.x), tf.toY(RB.y)) <= 8) { return { kind: "brace", id: br.id, sfId: sf.id }; }
      }
    }
    // 5. 辅助轴线
    if (sfFlt === "all") {
      var auxs = (proj && proj.axisLines) || [];
      for (i = 0; i < auxs.length; i++) {
        var ax = auxs[i];
        if (distSeg2D(px, py, tf.toX(ax.x1), tf.toY(ax.y1), tf.toX(ax.x2), tf.toY(ax.y2)) <= 8) { return { kind: "axis", id: ax.id, sfId: sf.id }; }
      }
    }
    // 6. 楼板
    if (allowPick("slab")) {
      var wx = tf.fromX(px), wy = tf.fromY(py);
      for (i = 0; i < sf.slabs.length; i++) {
        var sl = sf.slabs[i];
        var pts = sl.nodeIds.map(function (id) { return nMap[id]; }).filter(Boolean);
        if (pts.length >= 3 && ptInPoly2D(wx, wy, pts)) { return { kind: "slab", id: sl.id, sfId: sf.id }; }
      }
    }
    return null;
  }

  function selectByBox(proj, sf, wx0, wy0, wx1, wy1, isCrossing, append) {
    var minX = Math.min(wx0, wx1), maxX = Math.max(wx0, wx1);
    var minY = Math.min(wy0, wy1), maxY = Math.max(wy0, wy1);
    if (!append) { ui.selSet = emptySelSet(); }
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    function ptIn(x, y) { return x >= minX && x <= maxX && y >= minY && y <= maxY; }
    function segHit(x1, y1, x2, y2) {
      return isCrossing ? segIntersectsRect(x1, y1, x2, y2, minX, minY, maxX, maxY) : (ptIn(x1, y1) && ptIn(x2, y2));
    }

    var boxFlt = ui.selFilter || "all";
    var boxOk = function (k) { return boxFlt === "all" || boxFlt === k; };
    if (boxFlt === "all") {
      (proj.axisLines || []).forEach(function (ax) {
        if (segHit(ax.x1, ax.y1, ax.x2, ax.y2)) { addSelItem("axes", ax.id); }
      });
    }
    if (boxOk("col")) {
      (sf.columns || []).forEach(function (c) {
        var n = nMap[c.nodeId];
        if (n && ptIn(n.x, n.y)) { addSelItem("cols", c.id); }
      });
    }
    if (boxOk("beam")) {
      (sf.beams || []).forEach(function (b) {
        var A = nMap[b.a], B = nMap[b.b];
        if (A && B && segHit(A.x, A.y, B.x, B.y)) { addSelItem("beams", b.id); }
      });
    }
    if (boxOk("wall")) {
      (sf.walls || []).forEach(function (w) {
        var A = nMap[w.a], B = nMap[w.b];
        if (A && B && segHit(A.x, A.y, B.x, B.y)) { addSelItem("walls", w.id); }
      });
    }
    if (boxOk("brace")) {
      (sf.braces || []).forEach(function (br) {
        var A = nMap[br.a && br.a.nodeId], B = nMap[br.b && br.b.nodeId];
        if (A && B && segHit(A.x, A.y, B.x, B.y)) { addSelItem("braces", br.id); }
      });
    }
    if (boxOk("slab")) {
      (sf.slabs || []).forEach(function (sl) {
        var pts = (sl.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
        if (pts.length < 3) { return; }
        var allIn = pts.every(function (p) { return ptIn(p.x, p.y); });
        var hitCross = false;
        if (isCrossing) {
          hitCross = pts.some(function (p) { return ptIn(p.x, p.y); }) ||
            ptInPoly2D((minX + maxX) * 0.5, (minY + maxY) * 0.5, pts);
          if (!hitCross) {
            for (var ei = 0; ei < pts.length; ei++) {
              var p1 = pts[ei], p2 = pts[(ei + 1) % pts.length];
              if (segIntersectsRect(p1.x, p1.y, p2.x, p2.y, minX, minY, maxX, maxY)) { hitCross = true; break; }
            }
          }
        }
        if (isCrossing ? hitCross : allIn) { addSelItem("slabs", sl.id); }
      });
    }
    if (boxOk("node")) {
      (sf.nodes || []).forEach(function (n) {
        if (ptIn(n.x, n.y)) { addSelItem("nodes", n.id); }
      });
    }
    syncLegacySel();
    syncSelBar();
    if (hasAnySel()) { if (ui.panelTab !== "edit" && ui.panelTab !== "loads") { ui.panelTab = "prop"; } syncYJKChrome(); }
    else { renderManagerPanel(); }
  }

  function runRegenerateAllFloorsSlabs() {
    var proj = getProj();
    if (!proj || !Array.isArray(proj.stdFloors) || !proj.stdFloors.length) { return { floorCount: 0, totalSlabs: 0 }; }
    pushUndo();
    var res = FrameYJK.regenerateAllFloorsSlabs(proj, {
      t: ui.defaults.slabT,
      mat: matFromKey(ui.defaults.matKey),
      loadMode: ui.defaults.slabMode,
      loads: { D: ui.defaults.slabD, L: ui.defaults.slabL }
    });
    clearSelSet();
    var msg = res.totalSlabs > 0
      ? ("全楼重新生板完成：已按默认参数 (h=" + Math.round(num(ui.defaults.slabT, 0.12) * 1000) + "mm) 对 " + res.floorCount + " 个标准层重新生成 " + res.totalSlabs + " 块楼板（Ctrl+Z 可撤销）。")
      : "未识别到由梁/墙围合的闭合区域（悬挑等非闭合区请用「手动添板」）。";
    ui.lastSummaryMsg = msg;
    if (host && host.showToast) { host.showToast(msg); }
    recompileAndSync();
    return res;
  }

  function commitPendingSlab(proj, sf) {
    if (!sf || !ui.pendingSlabPts || ui.pendingSlabPts.length < 3) { return null; }
    pushUndo();
    var ids = [];
    ui.pendingSlabPts.forEach(function (pt) {
      var nd = FrameYJK.findOrAddStdNode(sf, pt.x, pt.y);
      if (nd && (!ids.length || ids[ids.length - 1] !== nd.id)) {
        ids.push(nd.id);
      }
    });
    if (ids.length > 1 && ids[ids.length - 1] === ids[0]) { ids.pop(); }
    // 去重非连续重复顶点并校验面积
    var uniqIds = [];
    ids.forEach(function (id) { if (uniqIds.indexOf(id) < 0) { uniqIds.push(id); } });
    if (uniqIds.length < 3) {
      ui.lastSummaryMsg = "手动添板至少需要 3 个不重合角点。";
      ui.pendingSlabPts = [];
      updateStatusTip();
      renderManagerPanel();
      if (host) { host.draw(); }
      return null;
    }
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var pts = uniqIds.map(function (id) { return nMap[id]; }).filter(Boolean);
    var area2 = 0;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i], q = pts[(i + 1) % pts.length];
      area2 += p.x * q.y - q.x * p.y;
    }
    if (Math.abs(area2) * 0.5 <= 0.05) {
      ui.lastSummaryMsg = "所点角点共线或面积过小，未生成楼板。";
      ui.pendingSlabPts = [];
      updateStatusTip();
      renderManagerPanel();
      if (host) { host.draw(); }
      return null;
    }
    var sl = FrameYJK.addStdSlab(sf, uniqIds, {
      t: ui.defaults.slabT,
      mat: matFromKey(ui.defaults.matKey),
      loadMode: ui.defaults.slabMode,
      loads: { D: ui.defaults.slabD, L: ui.defaults.slabL }
    });
    ui.pendingSlabPts = [];
    if (sl) {
      setSingleSel("slabs", sl.id);
      ui.lastSummaryMsg = "已手动添加楼板 " + sl.id + "（" + uniqIds.length + " 边形，h=" + Math.round((sl.t || 0.12) * 1000) + "mm）。";
    }
    updateStatusTip();
    recompileAndSync();
    return sl;
  }

  function hitSupportAt(px, py) {
    var hitsS = ui._lastSupportHits || [];
    var bestS = null, bestDS = Infinity;
    for (var hiS = 0; hiS < hitsS.length; hiS++) {
      var hsI = hitsS[hiS];
      var dS = Math.hypot(px - hsI.x, py - hsI.y);
      var tolS = Math.max(14, (hsI.r || 10) + 6);
      if (dS <= tolS && dS < bestDS) { bestDS = dS; bestS = hsI; }
    }
    return bestS;
  }

  function handlePlanMouseDown(ev) {
    if (!isPlan2DActive() || !ui.viewTf) { return false; }
    var cv = $("cv");
    var r = cv.getBoundingClientRect();
    var px = ev.clientX - r.left, py = ev.clientY - r.top;

    // 中键或右键：平移或取消/结束当前绘建工具
    if (ev.button === 1 || ev.button === 2) {
      if (ev.button === 2 && ui.tool === "slabDraw" && ui.pendingSlabPts && ui.pendingSlabPts.length) {
        if (ui.pendingSlabPts.length >= 3) {
          commitPendingSlab(getProj(), getActiveStdFloor());
        } else {
          ui.pendingSlabPts = [];
          updateStatusTip();
          renderManagerPanel();
          host.draw();
        }
        return true;
      }
      if (ev.button === 2 && ui.tool === "loadCopy") {
        setTool("select");
        return true;
      }
      if (ev.button === 2 && ui.pendingPt) {
        ui.pendingPt = null;
        host.draw();
        return true;
      }
      ui.pan = { sx: ev.clientX, sy: ev.clientY, px0: ui.cam.px, py0: ui.cam.py };
      return true;
    }
    if (ev.button !== 0) { return false; }

    // 支座层（基础平面）：工具箱导入拾取优先回填；否则左键点选支座并双向联动独基设计列表
    if (isSupportPlanActive()) {
      var bestS = hitSupportAt(px, py);
      if (host.isToolboxPickMode && host.isToolboxPickMode()) {
        if (bestS) {
          if (host.finishToolboxPickBySupportNode) { host.finishToolboxPickBySupportNode(bestS.id); }
        } else if (host.showToast) {
          host.showToast("未选中支座节点，请点击支座进行导入（Esc 取消）");
        }
        return true;
      }
      if (bestS) {
        if (host.setCompiledSelection) { host.setCompiledSelection({ nodes: [bestS.id] }); }
        if (global.FrameProTools && typeof global.FrameProTools.syncFoundationSelection === "function") {
          global.FrameProTools.syncFoundationSelection(bestS.id);
        }
      } else {
        if (host.setCompiledSelection) { host.setCompiledSelection(null); }
        if (global.FrameProTools && typeof global.FrameProTools.syncFoundationSelection === "function") {
          global.FrameProTools.syncFoundationSelection(null);
        }
      }
      renderManagerPanel();
      host.draw();
      return true;
    }

    // 设计平面配筋简图模式（图层感知：楼板模式下优先精确命中楼板）
    if (isDesignPlanActive() && global.FrameRebarPlan && ui.lastRebarScene) {
      var hitR = global.FrameRebarPlan.hitTestRebarPlan(ui.lastRebarScene, ui.viewTf, px, py, ui.rebarLayers);
      if (host.isToolboxPickMode && host.isToolboxPickMode()) {
        if (hitR && host.finishToolboxPickByRebarHit && host.finishToolboxPickByRebarHit(hitR)) {
          return true;
        }
        if (host.showToast) {
          host.showToast("未选中构件，请点击梁 / 板 / 柱 或切至支座层点击支座导入（Esc 取消）");
        }
        return true;
      }
      if (hitR && hitR.memberId != null) {
        ui.selRebarMemberId = hitR.memberId;
        ui.selRebarAreaId = null;
        ui.selRebarSlabId = null;
        if (host.selectCompiledMemberAndOpenBook) { host.selectCompiledMemberAndOpenBook(hitR.memberId); }
      } else if (hitR && hitR.areaId != null) {
        ui.selRebarAreaId = hitR.areaId;
        ui.selRebarMemberId = null;
        ui.selRebarSlabId = null;
        if (host.selectCompiledArea) { host.selectCompiledArea(hitR.areaId, hitR.item); }
      } else if (hitR && hitR.kind === "slab" && hitR.yjkSlabId != null) {
        ui.selRebarSlabId = hitR.yjkSlabId;
        ui.selRebarMemberId = null;
        ui.selRebarAreaId = null;
        if (host.selectClassicSlab) { host.selectClassicSlab(hitR.item); }
      } else {
        ui.selRebarMemberId = null;
        ui.selRebarAreaId = null;
        ui.selRebarSlabId = null;
        if (host.selectClassicSlab) { host.selectClassicSlab(null); }
      }
      host.draw();
      return true;
    }

    var proj = getProj(), sf = getActiveStdFloor();
    if (!proj || !sf) { return false; }

    var wx = ui.viewTf.fromX(px), wy = ui.viewTf.fromY(py);

    // 1. 选择/框选模式
    if (ui.tool === "select") {
      ui.boxSel = { sx: px, sy: py, cx: px, cy: py, wx0: wx, wy0: wy, wx1: wx, wy1: wy, mode: "select", shift: !!ev.shiftKey };
      return true;
    }

    // 2. 荷载复制（格式刷：吸取样本板/梁的荷载后，依次点击其他同类板/梁应用相同荷载）
    if (ui.tool === "loadCopy") {
      var hitLC = pickPlanItem(proj, sf, px, py);
      var autoSwLC = !!(proj && proj.autoSlabSelfWeight);
      if (!ui.loadCopySample) {
        if (hitLC && hitLC.kind === "slab") {
          var slSmp = sf.slabs.filter(function (s) { return s.id === hitLC.id; })[0];
          if (slSmp) {
            ui.loadCopySample = makeLoadCopySampleFromSlab(slSmp, autoSwLC);
            setSingleSel("slabs", slSmp.id);
            updateStatusTip();
            renderManagerPanel();
            if (host) { host.draw(); }
          }
        } else if (hitLC && hitLC.kind === "beam") {
          var bmSmp = sf.beams.filter(function (b) { return b.id === hitLC.id; })[0];
          if (bmSmp) {
            ui.loadCopySample = makeLoadCopySampleFromBeam(bmSmp);
            setSingleSel("beams", bmSmp.id);
            updateStatusTip();
            renderManagerPanel();
            if (host) { host.draw(); }
          }
        } else if (host && host.showToast) {
          host.showToast("请点击一块楼板或一根梁作为荷载样本（右键 / Esc 退出）");
        }
        return true;
      }
      if (ui.loadCopySample.kind === "slab") {
        if (hitLC && hitLC.kind === "slab") {
          var slDst = sf.slabs.filter(function (s) { return s.id === hitLC.id; })[0];
          if (slDst) {
            pushUndo();
            slDst.loads = { D: ui.loadCopySample.loads.D, L: ui.loadCopySample.loads.L };
            setSingleSel("slabs", slDst.id);
            recompileAndSync();
            if (host && host.ensureGravityEditCase) { host.ensureGravityEditCase({ forceIfNotDL: true }); }
            if (host && host.showToast) { host.showToast("已将「" + ui.loadCopySample.summary + "」复制到楼板 " + slDst.id); }
            if (host) { host.draw(); }
          }
        } else if (host && host.showToast) {
          host.showToast("当前正在复制楼板荷载，请点击其他楼板（右键 / Esc 退出，或点击「重选样本」）");
        }
      } else if (ui.loadCopySample.kind === "beam") {
        if (hitLC && hitLC.kind === "beam") {
          var bmDst = sf.beams.filter(function (b) { return b.id === hitLC.id; })[0];
          if (bmDst) {
            pushUndo();
            bmDst.loads = JSON.parse(JSON.stringify(ui.loadCopySample.loads || {}));
            setSingleSel("beams", bmDst.id);
            recompileAndSync();
            if (host && host.ensureGravityEditCase) { host.ensureGravityEditCase({ forceIfNotDL: true }); }
            if (host && host.showToast) { host.showToast("已将「" + ui.loadCopySample.summary + "」复制到梁 " + bmDst.id); }
            if (host) { host.draw(); }
          }
        } else if (host && host.showToast) {
          host.showToast("当前正在复制梁荷载，请点击其他梁（右键 / Esc 退出，或点击「重选样本」）");
        }
      }
      return true;
    }

    // 3. 选择生板（支持点击封闭区域单块生成，或按住左键拉框自动查找范围内封闭区域生成）
    if (ui.tool === "slab") {
      ui.boxSel = { sx: px, sy: py, cx: px, cy: py, wx0: wx, wy0: wy, wx1: wx, wy1: wy, mode: "slab", shift: !!ev.shiftKey };
      return true;
    }

    // 3b. 手动添板（逐点点击角点形成多边形楼板，类似自由模式添面）
    if (ui.tool === "slabDraw") {
      var lastSlPt = ui.pendingSlabPts.length ? ui.pendingSlabPts[ui.pendingSlabPts.length - 1] : null;
      var spSl = snapPlanPoint(proj, sf, wx, wy, ev.shiftKey ? lastSlPt : null);
      if (ui.pendingSlabPts.length >= 3) {
        var firstSlPt = ui.pendingSlabPts[0];
        if (Math.hypot(spSl.x - firstSlPt.x, spSl.y - firstSlPt.y) < 0.25) {
          commitPendingSlab(proj, sf);
          return true;
        }
      }
      if (!lastSlPt || Math.hypot(spSl.x - lastSlPt.x, spSl.y - lastSlPt.y) >= 0.05) {
        ui.pendingSlabPts.push({ x: spSl.x, y: spSl.y, stdNodeId: spSl.stdNodeId || null });
        updateStatusTip();
        renderManagerPanel();
        host.draw();
      }
      return true;
    }

    // 4. 轴网与辅助轴线工具（基本轴网 / 附加轴网 / 两点绘轴 / 平行偏移）
    if (ui.tool === "axis") {
      if (ui.axisMode === "subgrid" && ui.axisSubGrid && ui.axisSubGrid.pickingOrigin) {
        var spOrig = snapPlanPoint(proj, sf, wx, wy, null);
        ui.axisSubGrid.ox = round3(spOrig.x);
        ui.axisSubGrid.oy = round3(spOrig.y);
        ui.axisSubGrid.pickingOrigin = false;
        ui.lastSummaryMsg = "已选取附加轴网插入点 (" + ui.axisSubGrid.ox.toFixed(2) + ", " + ui.axisSubGrid.oy.toFixed(2) + ")，请点击「+ 添加附加轴网」。";
        renderManagerPanel();
        host.draw();
        return true;
      }
      if (ui.axisMode === "grid" || ui.axisMode === "subgrid") {
        return true;
      }
      if (ui.axisMode === "offset") {
        var ln = pickAnyGridOrAxisLine(proj, px, py);
        if (!ln) {
          ui.lastSummaryMsg = "请点击画布中的一条主轴线或辅助轴线作为偏移基准。";
          renderManagerPanel();
          return true;
        }
        var dxL = ln.x2 - ln.x1, dyL = ln.y2 - ln.y1;
        var lenL = Math.hypot(dxL, dyL) || 1;
        var nxL = -dyL / lenL, nyL = dxL / lenL;
        // 与 offsetAxisLine 统一正向法向：竖向轴线向右(+X)为正，水平轴线向上(+Y)为正
        if (Math.abs(dxL) <= Math.abs(dyL)) {
          if (nxL < 0) { nxL = -nxL; nyL = -nyL; }
        } else {
          if (nyL < 0) { nxL = -nxL; nyL = -nyL; }
        }
        var rawText = String(ui.axisOffsetDists || "3.0").trim();
        var rawParts = rawText.split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && Math.abs(v) > 1e-4; });
        var hasExplicitSign = /(^|[,，\s])[+-]/.test(rawText);
        var side = (wx - ln.x1) * nxL + (wy - ln.y1) * nyL;
        // 若用户显式输入了正/负号（如 -3 或 +3），严格按 +X/+Y 坐标方向执行，不被点击侧翻转；
        // 若输入无符号正值（如 3.0），则按点击侧偏移（压在轴线上时默认向 +X/+Y）。
        var sgn = hasExplicitSign ? 1 : (side >= -0.05 ? 1 : -1);
        var createdAx;
        pushUndo();
        if (rawParts.length > 1) {
          var signedArr = rawParts.map(function (v) { return v * sgn; });
          createdAx = FrameYJK.offsetAxisLine(proj, ln, signedArr, { bothSides: ui.axisOffsetBoth });
        } else {
          var stepD = (rawParts[0] || 3.0) * sgn;
          createdAx = FrameYJK.offsetAxisLine(proj, ln, stepD, { count: ui.axisOffsetCount, bothSides: ui.axisOffsetBoth });
        }
        if (createdAx.length) {
          ui.selSet = emptySelSet();
          createdAx.forEach(function (a) { ui.selSet.axes.push(a.id); });
          syncLegacySel(); syncSelBar();
          ui.lastSummaryMsg = "已从轴线 " + ln.label + " 偏移生成 " + createdAx.length + " 条辅助轴线。";
        }
        renderManagerPanel();
        host.draw();
        return true;
      }
      var spAx = snapPlanPoint(proj, sf, wx, wy, ev.shiftKey ? ui.pendingPt : null);
      if (!ui.pendingPt) {
        ui.pendingPt = { x: spAx.x, y: spAx.y };
        host.draw();
        return true;
      }
      if (Math.hypot(spAx.x - ui.pendingPt.x, spAx.y - ui.pendingPt.y) > 0.05) {
        pushUndo();
        var newAx = FrameYJK.addAxisLine(proj, ui.pendingPt.x, ui.pendingPt.y, spAx.x, spAx.y);
        if (newAx) {
          setSingleSel("axes", newAx.id);
          ui.lastSummaryMsg = "已绘制辅助轴线 " + newAx.label + "。";
        }
        ui.pendingPt = null;
        renderManagerPanel();
        host.draw();
      }
      return true;
    }

    // 5. 画布两点变换：移动 / 拷贝阵列 / 镜像
    if (ui.tool === "move" || ui.tool === "copy" || ui.tool === "mirror") {
      if (!hasAnySel()) {
        ui.lastSummaryMsg = "请先在「选择」状态下点选或框选要操作的对象，再执行移动/拷贝/镜像。";
        renderManagerPanel();
        return true;
      }
      var spX = snapPlanPoint(proj, sf, wx, wy, ev.shiftKey ? ui.pendingPt : null);
      if (!ui.pendingPt) {
        ui.pendingPt = { x: spX.x, y: spX.y };
        host.draw();
        return true;
      }
      var dxM = spX.x - ui.pendingPt.x, dyM = spX.y - ui.pendingPt.y;
      if (Math.hypot(dxM, dyM) > 1e-4) {
        pushUndo();
        if (ui.tool === "move") {
          FrameYJK.moveStdSelection(proj, sf, ui.selSet, dxM, dyM);
          ui.lastSummaryMsg = "已移动所选对象 (Δx=" + dxM.toFixed(2) + "m, Δy=" + dyM.toFixed(2) + "m)。";
        } else if (ui.tool === "copy") {
          var crC = FrameYJK.copyStdSelection(proj, sf, ui.selSet, dxM, dyM, ui.xform.count);
          ui.selSet = crC;
          syncLegacySel(); syncSelBar();
          ui.lastSummaryMsg = "已拷贝/阵列 " + ui.xform.count + " 份 (Δx=" + dxM.toFixed(2) + "m, Δy=" + dyM.toFixed(2) + "m)。";
        } else if (ui.tool === "mirror") {
          var crM = FrameYJK.mirrorStdSelection(proj, sf, ui.selSet, ui.pendingPt, spX, ui.xform.keepSource);
          ui.selSet = crM;
          syncLegacySel(); syncSelBar();
          ui.lastSummaryMsg = "已沿两点对称轴镜像所选对象。";
        }
        ui.pendingPt = null;
        recompileAndSync();
      }
      return true;
    }

    // 6. 布柱支持单点点击或拉框批量布柱
    if (ui.tool === "col") {
      ui.boxSel = { sx: px, sy: py, cx: px, cy: py, wx0: wx, wy0: wy, wx1: wx, wy1: wy, mode: "col", shift: !!ev.shiftKey };
      return true;
    }

    var sp = snapPlanPoint(proj, sf, wx, wy, ev.shiftKey ? ui.pendingPt : null);

    // 7. 节点工具
    if (ui.tool === "node") {
      pushUndo();
      var ndNew = FrameYJK.findOrAddStdNode(sf, sp.x, sp.y);
      setSingleSel("nodes", ndNew.id);
      ui.lastSummaryMsg = "已放置节点 " + ndNew.id + " (" + ndNew.x.toFixed(2) + ", " + ndNew.y.toFixed(2) + ")。";
      recompileAndSync();
      return true;
    }

    // 8. 梁 / 剪力墙 / 斜撑（支持遇中间节点自动打断；在梁模式下按住 Alt 点轴线可整轴批量布梁，自动生成轴交点）
    if (ui.tool === "beam" && ev.altKey && !ui.pendingPt) {
      var axLinesB = FrameYJK.gridLinesOf(proj);
      var hitAx = null, bestAxD = 0.45;
      axLinesB.forEach(function (ln) {
        var d = distSeg2D(wx, wy, ln.x1, ln.y1, ln.x2, ln.y2);
        if (d < bestAxD) { bestAxD = d; hitAx = ln; }
      });
      if (hitAx) {
        var dxA = hitAx.x2 - hitAx.x1, dyA = hitAx.y2 - hitAx.y1;
        var LA = Math.hypot(dxA, dyA) || 1;
        var uxA = dxA / LA, uyA = dyA / LA;
        var rawPtsA = [];
        (sf.nodes || []).forEach(function (n) { rawPtsA.push({ x: n.x, y: n.y }); });
        (FrameYJK.gridIntersections ? FrameYJK.gridIntersections(proj) : []).forEach(function (p) { rawPtsA.push({ x: p.x, y: p.y }); });
        var candA = rawPtsA.filter(function (pt) {
          var pxA = pt.x - hitAx.x1, pyA = pt.y - hitAx.y1;
          var perp = Math.abs(pxA * (-uyA) + pyA * uxA);
          var projT = pxA * uxA + pyA * uyA;
          return perp <= 0.12 && projT >= -0.15 && projT <= LA + 0.15;
        }).map(function (pt) {
          return { x: pt.x, y: pt.y, t: (pt.x - hitAx.x1) * uxA + (pt.y - hitAx.y1) * uyA };
        }).sort(function (a, b) { return a.t - b.t; });
        var uniqPtsA = [];
        candA.forEach(function (pt) {
          if (!uniqPtsA.length || Math.abs(pt.t - uniqPtsA[uniqPtsA.length - 1].t) > 0.08) {
            uniqPtsA.push(pt);
          }
        });
        if (uniqPtsA.length >= 2) {
          pushUndo();
          var axNds = uniqPtsA.map(function (pt) { return FrameYJK.findOrAddStdNode(sf, pt.x, pt.y); });
          var addedAll = [];
          for (var bi = 0; bi < axNds.length - 1; bi++) {
            var resB = FrameYJK.addStdBeamAutoSplit(sf, axNds[bi].id, axNds[bi + 1].id, {
              role: "main",
              mat: matFromKey(ui.defaults.matKey),
              sec: cloneSecObj(ui.defaults.beamSec, ui.defaults.beamB, ui.defaults.beamH),
              autoSplit: ui.autoSplit,
              proj: proj
            });
            (resB || []).forEach(function (b) { if (addedAll.indexOf(b.id) < 0) { addedAll.push(b.id); } });
          }
          ui.selSet = emptySelSet();
          ui.selSet.beams = addedAll;
          syncLegacySel(); syncSelBar();
          ui.lastSummaryMsg = "沿轴线「" + hitAx.label + "」批量布置 " + addedAll.length + " 段梁。";
          recompileAndSync();
          return true;
        }
      }
    }
    var nd = FrameYJK.findOrAddStdNode(sf, sp.x, sp.y);
    if (ui.tool === "beam" || ui.tool === "wall" || ui.tool === "brace") {
      if (!ui.pendingPt) {
        ui.pendingPt = { stdNodeId: nd.id, x: nd.x, y: nd.y };
        host.draw();
        return true;
      }
      if (ui.pendingPt.stdNodeId !== nd.id) {
        pushUndo();
        if (ui.tool === "beam") {
          var prevSlCnt = (sf.slabs || []).length;
          var bms = FrameYJK.addStdBeamAutoSplit(sf, ui.pendingPt.stdNodeId, nd.id, {
            role: "main",
            mat: matFromKey(ui.defaults.matKey),
            sec: cloneSecObj(ui.defaults.beamSec, ui.defaults.beamB, ui.defaults.beamH),
            autoSplit: ui.autoSplit,
            proj: proj
          });
          if (bms.length) {
            ui.selSet = emptySelSet();
            bms.forEach(function (b) { ui.selSet.beams.push(b.id); });
            syncLegacySel(); syncSelBar();
            var newSlCnt = (sf.slabs || []).length;
            if (newSlCnt > prevSlCnt) {
              ui.lastSummaryMsg = "已新增梁并自动切分被穿过的楼板（新增 " + (newSlCnt - prevSlCnt) + " 块子板，原板厚与荷载保留）。";
            } else if (bms.length > 1) {
              ui.lastSummaryMsg = "遇中间节点已自动打断为 " + bms.length + " 段梁。";
            }
          }
        } else if (ui.tool === "wall") {
          var wls = FrameYJK.addStdWallAutoSplit(sf, ui.pendingPt.stdNodeId, nd.id, {
            t: ui.defaults.wallT, mat: matFromKey(ui.defaults.matKey), autoSplit: ui.autoSplit, proj: proj
          });
          if (wls.length) {
            ui.selSet = emptySelSet();
            wls.forEach(function (w) { ui.selSet.walls.push(w.id); });
            syncLegacySel(); syncSelBar();
          }
        } else if (ui.tool === "brace") {
          var br = FrameYJK.addStdBrace(sf,
            { nodeId: ui.pendingPt.stdNodeId, zEnd: "bot", dz: 0 },
            { nodeId: nd.id, zEnd: "top", dz: 0 },
            { mat: matFromKey("Q345"), sec: FrameYJK.DEFAULT_BRACE_SEC }
          );
          if (ui.autoSplit !== false && FrameYJK.planarizeStdFloorEdges) {
            FrameYJK.planarizeStdFloorEdges(sf, 0.02, proj);
          }
          if (br) { setSingleSel("braces", br.id); }
        }
        ui.pendingPt = { stdNodeId: nd.id, x: nd.x, y: nd.y };
        recompileAndSync();
      }
      return true;
    }
    return false;
  }

  function handlePlanMouseMove(ev) {
    if (!isPlan2DActive() || !ui.viewTf) { return false; }
    if (ui.pan) {
      ui.cam.px = ui.pan.px0 + (ev.clientX - ui.pan.sx);
      ui.cam.py = ui.pan.py0 + (ev.clientY - ui.pan.sy);
      host.draw();
      return true;
    }
    var cv = $("cv");
    var r = cv.getBoundingClientRect();
    var px = ev.clientX - r.left, py = ev.clientY - r.top;
    var wx = ui.viewTf.fromX(px), wy = ui.viewTf.fromY(py);
    if (ui.boxSel) {
      ui.boxSel.cx = px; ui.boxSel.cy = py;
      ui.boxSel.wx1 = wx; ui.boxSel.wy1 = wy;
      host.draw();
      return true;
    }
    var proj = getProj(), sf = getActiveStdFloor();
    if (!proj || !sf) { return false; }
    var orthoBase = (ui.tool === "slabDraw" && ui.pendingSlabPts && ui.pendingSlabPts.length)
      ? ui.pendingSlabPts[ui.pendingSlabPts.length - 1]
      : ui.pendingPt;
    var prevHp = ui.hoverPt;
    ui.hoverPt = snapPlanPoint(proj, sf, wx, wy, ev.shiftKey ? orthoBase : null);
    var nodeSnapChanged = (!!(prevHp && prevHp.snapKind === "node") !== !!(ui.hoverPt && ui.hoverPt.snapKind === "node")) ||
      (prevHp && ui.hoverPt && ui.hoverPt.snapKind === "node" && prevHp.stdNodeId !== ui.hoverPt.stdNodeId);
    if (host && typeof host.updateStatusCoord === "function") {
      var snapTag = "";
      if (ui.hoverPt.snapKind === "node" && ui.hoverPt.stdNodeId) {
        snapTag = ui.hoverPt.stdNodeId + " 节点";
      } else {
        var tagMap = { grid: "轴交点", node: "节点", mid: "中点", axis: "轴线" };
        snapTag = tagMap[ui.hoverPt.snapKind] || "";
      }
      host.updateStatusCoord(ui.hoverPt.x, ui.hoverPt.y, null, snapTag);
    }
    if (ui.tool === "select") {
      ui.hoverSlabFace = null;
      var prevHv = ui.hoverElem;
      var hPick = pickPlanItem(proj, sf, px, py);
      ui.hoverElem = (hPick && hPick.kind !== "node" && hPick.kind !== "axis") ? { kind: hPick.kind, id: hPick.id, px: px, py: py } : null;
      var hvChanged = (!!prevHv !== !!ui.hoverElem) || (prevHv && ui.hoverElem && (prevHv.kind !== ui.hoverElem.kind || prevHv.id !== ui.hoverElem.id));
      if (hvChanged || nodeSnapChanged || ui.hoverElem || ui.pendingPt || (ui.pendingSlabPts && ui.pendingSlabPts.length)) { host.draw(); }
    } else if (ui.tool === "slab") {
      ui.hoverElem = null;
      var bestFaceH = null;
      if (FrameYJK.detectClosedFaces) {
        var detH = FrameYJK.detectClosedFaces(sf, { planarize: false, proj: proj });
        (detH.faces || []).forEach(function (df) {
          if (df.pts && df.pts.length >= 3) {
            var inF = false;
            for (var i = 0, j = df.pts.length - 1; i < df.pts.length; j = i++) {
              var xi = df.pts[i].x, yi = df.pts[i].y, xj = df.pts[j].x, yj = df.pts[j].y;
              if (((yi > wy) !== (yj > wy)) && (wx < (xj - xi) * (wy - yi) / ((yj - yi) || 1e-15) + xi)) { inF = !inF; }
            }
            if (inF && (!bestFaceH || df.area < bestFaceH.area)) { bestFaceH = df; }
          }
        });
      }
      ui.hoverSlabFace = bestFaceH;
      host.draw();
    } else {
      ui.hoverSlabFace = null;
      ui.hoverElem = null;
      host.draw();
    }
    return true;
  }

  function handlePlanMouseUp() {
    if (ui.pan) { ui.pan = null; return true; }
    if (ui.boxSel) {
      var bs = ui.boxSel;
      ui.boxSel = null;
      var proj = getProj(), sf = getActiveStdFloor();
      if (!proj || !sf || !ui.viewTf) { return true; }
      var dragged = Math.hypot(bs.cx - bs.sx, bs.cy - bs.sy) > 6;

      if (bs.mode === "select") {
        if (dragged) {
          var isCross = bs.cx < bs.sx;
          selectByBox(proj, sf, bs.wx0, bs.wy0, bs.wx1, bs.wy1, isCross, bs.shift);
        } else {
          var hit = pickPlanItem(proj, sf, bs.sx, bs.sy);
          if (hit) {
            toggleSelItem(hit.kind, hit.id, bs.shift);
            if (hasAnySel()) { if (ui.panelTab !== "edit" && ui.panelTab !== "loads") { ui.panelTab = "prop"; } syncYJKChrome(); }
            else { renderManagerPanel(); }
          } else if (!bs.shift) {
            clearSelSet();
            renderManagerPanel();
          }
        }
        host.draw();
        return true;
      }

      if (bs.mode === "col") {
        pushUndo();
        if (dragged) {
          var minX = Math.min(bs.wx0, bs.wx1), maxX = Math.max(bs.wx0, bs.wx1);
          var minY = Math.min(bs.wy0, bs.wy1), maxY = Math.max(bs.wy0, bs.wy1);
          var candPts = [];
          (sf.nodes || []).forEach(function (n) {
            if (n.x >= minX && n.x <= maxX && n.y >= minY && n.y <= maxY) { candPts.push({ x: n.x, y: n.y }); }
          });
          FrameYJK.gridIntersections(proj).forEach(function (p) {
            if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY) { candPts.push({ x: p.x, y: p.y }); }
          });
          var newColIds = [];
          candPts.forEach(function (pt) {
            var ndB = FrameYJK.findOrAddStdNode(sf, pt.x, pt.y);
            var cB = FrameYJK.addStdColumn(sf, ndB.id, {
              mat: matFromKey(ui.defaults.matKey),
              sec: cloneSecObj(ui.defaults.colSec, ui.defaults.colB, ui.defaults.colH)
            });
            if (cB && newColIds.indexOf(cB.id) < 0) { newColIds.push(cB.id); }
          });
          ui.selSet = emptySelSet();
          ui.selSet.cols = newColIds;
          syncLegacySel(); syncSelBar();
          ui.lastSummaryMsg = newColIds.length ? ("已框选批量布置 " + newColIds.length + " 根柱。") : "框内未找到节点或轴线交点。";
        } else {
          var spC = snapPlanPoint(proj, sf, bs.wx0, bs.wy0);
          var ndC = FrameYJK.findOrAddStdNode(sf, spC.x, spC.y);
          var cOne = FrameYJK.addStdColumn(sf, ndC.id, {
            mat: matFromKey(ui.defaults.matKey),
            sec: cloneSecObj(ui.defaults.colSec, ui.defaults.colB, ui.defaults.colH)
          });
          if (cOne) { setSingleSel("cols", cOne.id); }
        }
        if (ui.autoSplit !== false && FrameYJK.planarizeStdFloorEdges) {
          var plResCol = FrameYJK.planarizeStdFloorEdges(sf, 0.02, proj);
          if (plResCol && plResCol.splitBeams > 0) {
            ui.lastSummaryMsg = (ui.lastSummaryMsg ? (ui.lastSummaryMsg + " ") : "") + "已自动打断柱位处穿过的 " + plResCol.splitBeams + " 根梁。";
          }
        }
        recompileAndSync();
        return true;
      }

      if (bs.mode === "slab") {
        var slDefOpts = {
          t: ui.defaults.slabT,
          mat: matFromKey(ui.defaults.matKey),
          loadMode: ui.defaults.slabMode,
          loads: { D: ui.defaults.slabD, L: ui.defaults.slabL },
          proj: proj
        };
        if (dragged) {
          var isCrossSl = bs.cx < bs.sx;
          pushUndo();
          var boxRes = FrameYJK.generateSlabsAtSelection(sf, {
            mode: "box",
            minX: bs.wx0, maxX: bs.wx1,
            minY: bs.wy0, maxY: bs.wy1,
            crossing: isCrossSl
          }, slDefOpts);
          if (boxRes.created && boxRes.created.length) {
            ui.selSet = emptySelSet();
            ui.selSet.slabs = boxRes.created.map(function (s) { return s.id; });
            syncLegacySel(); syncSelBar();
            var bMsg = "框选已生成 " + boxRes.created.length + " 块楼板（h=" + Math.round(num(ui.defaults.slabT, 0.12) * 1000) + "mm）" +
              (boxRes.skippedExisting ? "，已自动跳过 " + boxRes.skippedExisting + " 块既有楼板/板洞（原板厚保留）。" : "。");
            ui.lastSummaryMsg = bMsg;
            if (host && host.showToast) { host.showToast(bMsg); }
            recompileAndSync();
          } else {
            if (ui.undoStack && ui.undoStack.length) { ui.undoStack.pop(); syncUndoButtons(); }
            var bEmptyMsg = boxRes.skippedExisting
              ? ("框选范围内 " + boxRes.skippedExisting + " 个封闭区域均已有楼板或板洞（未覆盖原板厚）。")
              : "框选范围内未找到完整闭合区域（向右蓝框需包住房间角点，向左绿框碰触即识别）。";
            ui.lastSummaryMsg = bEmptyMsg;
            if (host && host.showToast) { host.showToast(bEmptyMsg); }
            renderManagerPanel();
            host.draw();
          }
        } else {
          pushUndo();
          var ptRes = FrameYJK.generateSlabsAtSelection(sf, {
            mode: "point",
            x: bs.wx0,
            y: bs.wy0,
            convertOpening: true
          }, slDefOpts);
          if (ptRes.created && ptRes.created.length) {
            var slNew = ptRes.created[0];
            setSingleSel("slabs", slNew.id);
            var pMsg = ptRes.convertedOpening
              ? ("已将板洞恢复生成楼板 " + slNew.id + "（h=" + Math.round(num(slNew.t, 0.12) * 1000) + "mm）。")
              : ("已在所点封闭区域生成楼板 " + slNew.id + "（h=" + Math.round(num(slNew.t, 0.12) * 1000) + "mm）。");
            ui.lastSummaryMsg = pMsg;
            if (host && host.showToast) { host.showToast(pMsg); }
            recompileAndSync();
          } else {
            if (ui.undoStack && ui.undoStack.length) { ui.undoStack.pop(); syncUndoButtons(); }
            if (ptRes.existing) {
              setSingleSel("slabs", ptRes.existing.id);
              var exMsg = "该封闭区域已有楼板 " + ptRes.existing.id + "（h=" + Math.round(num(ptRes.existing.t, 0.12) * 1000) + "mm，未覆盖原板厚），已为您选中。";
              ui.lastSummaryMsg = exMsg;
              if (host && host.showToast) { host.showToast(exMsg); }
            } else {
              var missMsg = "所点位置未找到由梁/墙围合的封闭区域（悬挑等非闭合区请用「手动添板」）。";
              ui.lastSummaryMsg = missMsg;
              if (host && host.showToast) { host.showToast(missMsg); }
            }
            renderManagerPanel();
            host.draw();
          }
        }
        return true;
      }
      return true;
    }
    return false;
  }

  function handlePlanWheel(ev) {
    if (!isPlan2DActive() || !ui.viewTf) { return false; }
    ev.preventDefault();
    var factor = ev.deltaY < 0 ? 1.15 : (1 / 1.15);
    ui.cam.zoom = Math.max(0.2, Math.min(20, (ui.cam.zoom || 1) * factor));
    host.draw();
    return true;
  }

  /* ==================== 5. 空间层 3D 点击捕捉（支持 AnchorRef 自动锚定） ==================== */

  function syncSpaceCompiledSelection(hit) {
    if (!host || !host.setCompiledSelection) { return; }
    if (!hit) { host.setCompiledSelection(null); return; }
    host.setCompiledSelection(hit);
  }

  function syncSpaceSelectionHighlight(cmap) {
    if (!cmap) { syncSpaceCompiledSelection(null); return; }
    var ns = [], ms = [], as = [];
    var ss = ui.selSpaceSet || emptySpaceSelSet();
    if (cmap.nodes && ss.nodes.length) {
      Object.keys(cmap.nodes).forEach(function (cid) {
        var meta = cmap.nodes[cid];
        if (meta && meta.source === "space" && ss.nodes.indexOf(meta.spaceNodeId) >= 0) { ns.push(+cid); }
      });
    }
    if (cmap.members && ss.members.length) {
      Object.keys(cmap.members).forEach(function (cid) {
        var meta = cmap.members[cid];
        if (meta && meta.source === "space" && ss.members.indexOf(meta.spaceMemberId) >= 0) { ms.push(+cid); }
      });
    }
    if (cmap.areas && ss.areas.length) {
      Object.keys(cmap.areas).forEach(function (cid) {
        var meta = cmap.areas[cid];
        if (meta && meta.source === "space" && ss.areas.indexOf(meta.spaceAreaId) >= 0) { as.push(+cid); }
      });
    }
    syncSpaceCompiledSelection({ nodes: ns, members: ms, areas: as });
  }

  function handleSpaceClick3D(cvId, hitArg, worldPt, mod) {
    var inSpaceLayer = isSpaceEditActive();
    var inSpaceDraw = isSpaceNodeSnapActive();
    if (!inSpaceLayer && !inSpaceDraw) { return false; }
    var proj = getProj();
    if (!proj) { return false; }
    var cmap = host.getCompileMap && host.getCompileMap();
    var hit = (hitArg && typeof hitArg === "object") ? hitArg : { node: hitArg, member: null, area: null };
    var hitNodeId = hit.node != null ? hit.node : null;

    if (ui.tool === "spaceNode") {
      var fs0 = host && host.getFreeState ? host.getFreeState() : null;
      var ndSnap0 = (hitNodeId != null && fs0 && fs0.model && fs0.model.nodes)
        ? fs0.model.nodes.filter(function (x) { return x.id === hitNodeId; })[0] : null;
      if (ui.spaceNodeMode === "rel") {
        if (!ndSnap0) {
          if (host && host.showToast) { host.showToast("相对坐标模式：请点击 3D 中已有节点作为参考基点。"); }
          return true;
        }
        var nMetaR = cmap && cmap.nodes && cmap.nodes[hitNodeId];
        var storyRefR = (nMetaR && (nMetaR.source === "story" || nMetaR.source === "storyBase"))
          ? { kind: "story", storyId: nMetaR.storyId, stdNodeId: nMetaR.stdNodeId, zEnd: nMetaR.zEnd || "top" }
          : null;
        ui.spaceNodeRef = {
          nid: hitNodeId,
          x: Number(ndSnap0.x),
          y: Number(ndSnap0.y),
          z: Number(ndSnap0.z),
          label: storyRefR ? (storyRefR.storyId + "." + storyRefR.stdNodeId + "(N" + hitNodeId + ")") : ("N" + hitNodeId),
          storyRef: storyRefR
        };
        if (host && host.showToast) { host.showToast("已设参考基点：" + ui.spaceNodeRef.label + "，请在左侧输入 ΔX/ΔY/ΔZ 并点击「+ 添加空间节点」。"); }
        renderManagerPanel();
        return true;
      }
      var pt = worldPt;
      var zUse = ui.defaults.spaceZ;
      if (ndSnap0) { pt = [ndSnap0.x, ndSnap0.y, ndSnap0.z]; zUse = ndSnap0.z; }
      if (!pt) { return true; }
      pushUndo();
      var spn = FrameYJK.addSpaceNode(proj, Math.round(pt[0] * 100) / 100, Math.round(pt[1] * 100) / 100, zUse, null);
      if (spn) {
        ui.selSpace = null;
        ui.spaceSubTab = "nodes";
      }
      recompileAndSync();
      return true;
    }

    if (ui.tool === "spaceMember") {
      var ref = null, refKey = null;
      var snapMode = ui.defaults.spaceSnapMode || "node";
      // 1) 若启用了柱/梁中点、高差或比例定位，且点击到了柱或梁构件
      if (snapMode !== "node" && hit.member != null && cmap && cmap.members && cmap.members[hit.member]) {
        var mMeta = cmap.members[hit.member];
        if ((mMeta.source === "stdCol" || mMeta.source === "column") && mMeta.storyId) {
          var colStdNodeId = mMeta.stdNodeId || null;
          if (!colStdNodeId && mMeta.stdFloorId && mMeta.itemId) {
            var sfC = FrameYJK.stdFloorById(proj, mMeta.stdFloorId);
            var colObj = sfC && (sfC.columns || []).filter(function (c) { return c.id === mMeta.itemId; })[0];
            if (colObj) { colStdNodeId = colObj.nodeId; }
          }
          if (colStdNodeId) {
            if (snapMode === "mid") {
              ref = { kind: "story", storyId: mMeta.storyId, stdNodeId: colStdNodeId, zRatio: 0.5, dz: 0 };
              refKey = "col:" + mMeta.storyId + ":" + colStdNodeId + ":0.5";
            } else if (snapMode === "ratio") {
              var rr = Math.max(0.05, Math.min(0.95, num(ui.defaults.spaceSnapRatio, 0.5)));
              ref = { kind: "story", storyId: mMeta.storyId, stdNodeId: colStdNodeId, zRatio: rr, dz: 0 };
              refKey = "col:" + mMeta.storyId + ":" + colStdNodeId + ":" + rr;
            } else if (snapMode === "dz") {
              var dzv = num(ui.defaults.spaceSnapDz, 1.8);
              ref = { kind: "story", storyId: mMeta.storyId, stdNodeId: colStdNodeId, zEnd: "bot", dz: dzv };
              refKey = "col:" + mMeta.storyId + ":" + colStdNodeId + ":dz" + dzv;
            }
          }
        } else if ((mMeta.source === "stdBeam" || mMeta.source === "beam") && host && host.getFreeState) {
          var fsB = host.getFreeState();
          var mObjB = fsB && fsB.model && (fsB.model.members || []).filter(function (x) { return x.id === hit.member; })[0];
          var nAB = mObjB && (fsB.model.nodes || []).filter(function (x) { return x.id === mObjB.a; })[0];
          var nBB = mObjB && (fsB.model.nodes || []).filter(function (x) { return x.id === mObjB.b; })[0];
          if (nAB && nBB) {
            var tB = (snapMode === "ratio") ? Math.max(0.05, Math.min(0.95, num(ui.defaults.spaceSnapRatio, 0.5))) : 0.5;
            var spBmNd = FrameYJK.addSpaceNode(proj, nAB.x + (nBB.x - nAB.x) * tB, nAB.y + (nBB.y - nAB.y) * tB, nAB.z + (nBB.z - nAB.z) * tB, null);
            if (spBmNd) {
              ref = { kind: "space", nodeId: spBmNd.id };
              refKey = "sp:" + spBmNd.id;
            }
          }
        }
      }
      // 2) 回退到点击节点
      if (!ref && hitNodeId != null) {
        var nMeta = cmap && cmap.nodes && cmap.nodes[hitNodeId];
        if (nMeta && (nMeta.source === "story" || nMeta.source === "storyBase")) {
          ref = { kind: "story", storyId: nMeta.storyId, stdNodeId: nMeta.stdNodeId, zEnd: nMeta.zEnd || "top", dz: 0 };
          refKey = "nid:" + hitNodeId;
        } else if (nMeta && nMeta.source === "space" && nMeta.spaceNodeId) {
          ref = { kind: "space", nodeId: nMeta.spaceNodeId };
          refKey = "nid:" + hitNodeId;
        }
      }
      if (!ref) { return true; }
      if (!ui.pendingPt) {
        ui.pendingPt = { ref: ref, nid: hitNodeId, refKey: refKey };
        var el = $("status-help");
        if (el) {
          el.textContent = "空间杆起点已选 (" + (ref.kind === "story" ? ("锚定 " + ref.storyId + "." + ref.stdNodeId + (ref.zRatio != null ? (" @" + ref.zRatio + "H") : "")) : ref.nodeId) + ")，请点击终点…";
        }
        if (host && host.draw) { host.draw(); }
        return true;
      }
      if (ui.pendingPt.refKey !== refKey) {
        pushUndo();
        var spSec = cloneSecObj(ui.defaults.spaceSec, 0.25, 0.45);
        var spm = FrameYJK.addSpaceMember(proj, ui.pendingPt.ref, ref, {
          kind: ui.defaults.spaceKind || "beam",
          mat: matFromKey(ui.defaults.spaceMatKey || "C30"),
          sec: spSec
        });
        if (spm) {
          ui.selSpace = null;
          ui.spaceSubTab = "members";
        }
        ui.pendingPt = null;
        recompileAndSync();
      }
      return true;
    }

    if (!inSpaceLayer) { return false; }
    // 空间层选择态（类 CAD 锁定图层）：仅空间层节点/杆件/面可选，主体楼层构件不可选
    var nMetaSel = (hitNodeId != null && cmap && cmap.nodes) ? cmap.nodes[hitNodeId] : null;
    var mMetaSel = (hit.member != null && cmap && cmap.members) ? cmap.members[hit.member] : null;
    var aMetaSel = (hit.area != null && cmap && cmap.areas) ? cmap.areas[hit.area] : null;
    var isMultiSp = !!(mod && (mod.shift || mod.ctrl || mod.meta));
    if (nMetaSel && nMetaSel.source === "space" && nMetaSel.spaceNodeId) {
      if (isMultiSp) { toggleSpaceSel("node", nMetaSel.spaceNodeId); }
      else { setSpaceSelSingle("node", nMetaSel.spaceNodeId); }
      ui.spaceSubTab = "nodes";
      syncSpaceSelectionHighlight(cmap);
    } else if (mMetaSel && mMetaSel.source === "space" && mMetaSel.spaceMemberId) {
      if (isMultiSp) { toggleSpaceSel("member", mMetaSel.spaceMemberId); }
      else { setSpaceSelSingle("member", mMetaSel.spaceMemberId); }
      ui.spaceSubTab = "members";
      syncSpaceSelectionHighlight(cmap);
    } else if (aMetaSel && aMetaSel.source === "space" && aMetaSel.spaceAreaId) {
      if (isMultiSp) { toggleSpaceSel("area", aMetaSel.spaceAreaId); }
      else { setSpaceSelSingle("area", aMetaSel.spaceAreaId); }
      ui.spaceSubTab = "areas";
      syncSpaceSelectionHighlight(cmap);
    } else if (!isMultiSp) {
      clearSpaceSel();
      syncSpaceCompiledSelection(null);
    }
    renderManagerPanel();
    if (host && host.draw) { host.draw(); }
    return true;
  }

  /* ==================== 6. 3D 小窗联动高亮叠层 ==================== */

  function draw3DOverlay(ctx, info) {
    if (!isYJK() || !info || !info.model) { return; }
    var D = host && host.getD ? host.getD() : {};
    // 检查模式下 3D 窗由检查着色/3D 拉伸实体统一表达，不叠加标准层/空间层彩色线以免串色
    if (D.menu === "check") { return; }
    var proj = getProj();
    var cmap = host && host.getCompileMap && host.getCompileMap();
    if (!proj || !cmap) { return; }
    var tgt = getActiveTarget();

    // 在侧栏 3 个小窗（透视 + X/Y立面）中，联动高亮当前编辑标准层映射到的全部自然层杆件：
    // 默认显色：用标准层主题色加粗高亮；按类型/截面/材料显色：先绘金色外发光高亮环，再叠绘杆件原色，既保持联动高亮又不丢材质/截面/类型分色！
    if (tgt.kind === "std" && !info.isMain && !isDesignPlanActive()) {
      var sfId = tgt.id;
      var sf = FrameYJK.stdFloorById(proj, sfId);
      var hiCol = (sf && sf.color) || "#60a5fa";
      var hasPersistColor = !!(D.colorMode && D.colorMode !== "default");
      var pMemCols = info.pColMap && info.pColMap.member;
      var extrudeOn3 = !!info.extrudeOn;
      ctx.save();
      ctx.lineCap = "round";
      var hiSegs = [];
      (info.model.members || []).forEach(function (m) {
        var cm = cmap.members[m.id];
        if (!cm || cm.stdFloorId !== sfId) { return; }
        if (info.isSlice && typeof info.visMember === "function") {
          try { if (info.visMember(m) !== 2) { return; } } catch (eVm) {}
        }
        var pA = info.nodeScreen(m.a), pB = info.nodeScreen(m.b);
        if (!pA || !pB) { return; }
        hiSegs.push({ m: m, pA: pA, pB: pB });
      });
      if (hiSegs.length) {
        if (hasPersistColor) {
          // 持续显色模式：金色外发光高亮 + 中心保真原色，清晰区分当前标准层与构件显色
          ctx.strokeStyle = "rgba(250, 204, 21, 0.58)";
          ctx.lineWidth = extrudeOn3 ? 7.5 : 6.4;
          ctx.globalAlpha = 1;
          ctx.beginPath();
          hiSegs.forEach(function (s) { ctx.moveTo(s.pA[0], s.pA[1]); ctx.lineTo(s.pB[0], s.pB[1]); });
          ctx.stroke();
          if (!extrudeOn3 && pMemCols) {
            ctx.lineWidth = 2.2;
            hiSegs.forEach(function (s) {
              var mc = pMemCols[s.m.id];
              if (!mc) { return; }
              ctx.strokeStyle = mc;
              ctx.beginPath(); ctx.moveTo(s.pA[0], s.pA[1]); ctx.lineTo(s.pB[0], s.pB[1]); ctx.stroke();
            });
          }
        } else {
          ctx.strokeStyle = hiCol;
          ctx.lineWidth = 3.2;
          ctx.globalAlpha = 0.85;
          ctx.beginPath();
          hiSegs.forEach(function (s) { ctx.moveTo(s.pA[0], s.pA[1]); ctx.lineTo(s.pB[0], s.pB[1]); });
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 空间层编辑模式：凸显空间层面/杆件/节点；捕捉态绘制类 CAD OSNAP 靶心与锚定提示
    if (tgt.kind === "space" || ui.selSpace || isSpaceNodeSnapActive()) {
      ctx.save();
      // 空间层面轮廓高亮
      (info.model.areas || []).forEach(function (a) {
        var ca = cmap.areas && cmap.areas[a.id];
        if (!ca || ca.source !== "space") { return; }
        var isSelA = ui.selSpace && ui.selSpace.kind === "area" && ca.spaceAreaId === ui.selSpace.id;
        if (tgt.kind !== "space" && !isSelA) { return; }
        var ptsA = [];
        for (var ai = 0; ai < (a.nodes || []).length; ai++) {
          var pa = info.nodeScreen(a.nodes[ai]);
          if (pa) { ptsA.push(pa); }
        }
        if (ptsA.length < 3) { return; }
        ctx.beginPath();
        for (var pi = 0; pi < ptsA.length; pi++) {
          if (pi === 0) { ctx.moveTo(ptsA[pi][0], ptsA[pi][1]); } else { ctx.lineTo(ptsA[pi][0], ptsA[pi][1]); }
        }
        ctx.closePath();
        ctx.fillStyle = isSelA ? "rgba(239,68,68,0.22)" : "rgba(245,158,11,0.16)";
        ctx.strokeStyle = isSelA ? "#ef4444" : "#f59e0b";
        ctx.lineWidth = isSelA ? 2.6 : 1.6;
        ctx.fill();
        ctx.stroke();
      });
      // 空间层杆件高亮
      (info.model.members || []).forEach(function (m) {
        var cm = cmap.members[m.id];
        if (!cm || cm.source !== "space") { return; }
        var pA = info.nodeScreen(m.a), pB = info.nodeScreen(m.b);
        if (!pA || !pB) { return; }
        var isSelM = ui.selSpace && ui.selSpace.kind === "member" && cm.spaceMemberId === ui.selSpace.id;
        if (tgt.kind !== "space" && !isSelM) { return; }
        ctx.strokeStyle = isSelM ? "#ef4444" : "#f59e0b";
        ctx.lineWidth = isSelM ? 5 : 3.4;
        ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.stroke();
      });
      // 空间层节点高亮（在空间模式下全部空间节点凸显，选中节点红圈加大）
      (info.model.nodes || []).forEach(function (n) {
        var cn = cmap.nodes && cmap.nodes[n.id];
        if (!cn || cn.source !== "space") { return; }
        var isSelN = ui.selSpace && ui.selSpace.kind === "node" && cn.spaceNodeId === ui.selSpace.id;
        if (tgt.kind !== "space" && !isSelN) { return; }
        var pN = info.nodeScreen(n.id);
        if (!pN) { return; }
        ctx.fillStyle = isSelN ? "#ef4444" : "#f59e0b";
        ctx.strokeStyle = isSelN ? "#fef08a" : "#ffffff";
        ctx.lineWidth = isSelN ? 2.2 : 1.5;
        var symK3 = clamp(+(D.displayScale || 1), 0.55, 2.2);
        ctx.beginPath(); ctx.arc(pN[0], pN[1], (isSelN ? 6.5 : 4.2) * symK3, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      });
      // 空间杆起点标记与橡皮筋预览
      if ((tgt.kind === "space" || tgt.kind === "assembly3d") && ui.tool === "spaceMember" && ui.pendingPt && ui.pendingPt.nid != null) {
        var pStart = info.nodeScreen(ui.pendingPt.nid);
        if (pStart) {
          ctx.strokeStyle = "#f59e0b";
          ctx.lineWidth = 2.2;
          ctx.beginPath(); ctx.arc(pStart[0], pStart[1], 7.5, 0, Math.PI * 2); ctx.stroke();
          if (ui.spaceHoverNid != null && ui.spaceHoverNid !== ui.pendingPt.nid) {
            var pEnd = info.nodeScreen(ui.spaceHoverNid);
            if (pEnd) {
              ctx.save();
              ctx.strokeStyle = "#f59e0b";
              ctx.lineWidth = 2.2;
              ctx.setLineDash([6, 4]);
              ctx.beginPath(); ctx.moveTo(pStart[0], pStart[1]); ctx.lineTo(pEnd[0], pEnd[1]); ctx.stroke();
              ctx.restore();
            }
          }
        }
      }
      // 类 CAD OSNAP 节点捕捉靶心（空间点/空间杆绘制时，对锁定的主体节点也提供清晰捕捉反馈）
      if (isSpaceNodeSnapActive() && ui.spaceHoverNid != null) {
        var pH = info.nodeScreen(ui.spaceHoverNid);
        if (pH) {
          var hMeta = cmap.nodes && cmap.nodes[ui.spaceHoverNid];
          var isSpH = !!(hMeta && hMeta.source === "space");
          var snapCol = isSpH ? "#f59e0b" : "#06b6d4";
          var gS3 = +(D.displayScale || 1);
          var rSq = clamp(6 * clamp(gS3, 0.65, 2.0), 4, 14);
          ctx.strokeStyle = snapCol;
          ctx.lineWidth = 2;
          ctx.strokeRect(pH[0] - rSq, pH[1] - rSq, rSq * 2, rSq * 2);
          ctx.beginPath();
          ctx.moveTo(pH[0] - rSq - 4, pH[1]); ctx.lineTo(pH[0] - rSq, pH[1]);
          ctx.moveTo(pH[0] + rSq, pH[1]); ctx.lineTo(pH[0] + rSq + 4, pH[1]);
          ctx.moveTo(pH[0], pH[1] - rSq - 4); ctx.lineTo(pH[0], pH[1] - rSq);
          ctx.moveTo(pH[0], pH[1] + rSq); ctx.lineTo(pH[0], pH[1] + rSq + 4);
          ctx.stroke();
          if (info.isMain) {
            var snapTxt = "";
            if (isSpH && hMeta.spaceNodeId) {
              snapTxt = "捕捉空间点 " + hMeta.spaceNodeId;
            } else if (hMeta && (hMeta.source === "story" || hMeta.source === "storyBase")) {
              var stObj = (proj.storyAssembly || []).filter(function (s) { return s.id === hMeta.storyId; })[0];
              var stLab = stObj ? stObj.name : hMeta.storyId;
              snapTxt = "锚定 " + stLab + "·" + hMeta.stdNodeId + (hMeta.zEnd === "bot" ? "(底)" : "(顶)");
            }
            if (snapTxt) {
              var snFont3 = +(clamp(10.5 * clamp(gS3, 0.75, 2.0), 7, 22)).toFixed(1);
              ctx.font = "600 " + snFont3 + "px Segoe UI, Microsoft YaHei";
              var twS = ctx.measureText(snapTxt).width + 12, thS = Math.round(snFont3 * 1.9);
              var bxS = pH[0] + rSq + 4, byS = pH[1] - thS - 6;
              ctx.fillStyle = "rgba(15,23,42,0.86)";
              ctx.strokeStyle = snapCol;
              ctx.lineWidth = 1.1;
              ctx.beginPath();
              if (ctx.roundRect) { ctx.roundRect(bxS, byS, twS, thS, 5); } else { ctx.rect(bxS, byS, twS, thS); }
              ctx.fill(); ctx.stroke();
              ctx.fillStyle = "#f8fafc";
              ctx.textAlign = "left"; ctx.textBaseline = "middle";
              ctx.fillText(snapTxt, bxS + 6, byS + thS / 2);
            }
          }
        }
      }
      ctx.restore();
    }
  }

  /* ==================== 7. 弹窗：楼层组装表 / 轴网向导 / 双向转换 ==================== */

  function ensureModal(id, title, bodyHTML, footerHTML, maxWidth) {
    var old = $(id);
    if (old) { old.remove(); }
    var mask = document.createElement("div");
    mask.id = id;
    mask.className = "modal-mask";
    mask.innerHTML =
      '<div class="modal-box" style="max-width:' + (maxWidth || 720) + 'px;width:92vw">' +
      '<div class="modal-head"><span>' + esc(title) + '</span><button type="button" class="ibtn" data-mclose="1">关闭</button></div>' +
      '<div class="modal-body">' + bodyHTML + '</div>' +
      (footerHTML ? ('<div class="yjk-modal-foot">' + footerHTML + '</div>') : '') +
      '</div>';
    document.body.appendChild(mask);
    mask.addEventListener("click", function (ev) {
      if (ev.target === mask || (ev.target && ev.target.getAttribute("data-mclose"))) { mask.remove(); }
    });
    return mask;
  }

  // (a) 楼层组装表弹窗
  function openAssemblyModal() {
    var proj = getProj();
    if (!proj) { return; }
    var draft = JSON.parse(JSON.stringify(proj.storyAssembly || []));
    var sfOpts = (proj.stdFloors || []);

    function renderTable(mask) {
      FrameYJK.computeStoryElevations({ storyAssembly: draft });
      var rows = draft.map(function (st, i) {
        var selHtml = sfOpts.map(function (sf) {
          return '<option value="' + esc(sf.id) + '"' + (sf.id === st.stdFloorId ? " selected" : "") + '>' + esc(sf.name) + '</option>';
        }).join("");
        return '<tr>' +
          '<td><b>' + (i + 1) + '</b></td>' +
          '<td><input type="text" class="ya-name" data-i="' + i + '" value="' + esc(st.name) + '" style="width:54px"></td>' +
          '<td><select class="ya-sf" data-i="' + i + '">' + selHtml + '</select></td>' +
          '<td><select class="ya-mat" data-i="' + i + '" style="min-width:68px">' + matOptionsHTML(st.mat || "C30") + '</select></td>' +
          '<td><input type="number" step="0.1" min="0.5" class="ya-h" data-i="' + i + '" value="' + st.height + '" style="width:62px"></td>' +
          '<td>' + st.baseElev.toFixed(2) + '</td>' +
          '<td>' + st.topElev.toFixed(2) + '</td>' +
          '<td><select class="ya-slab" data-i="' + i + '">' +
            '<option value="rigid"' + (st.slabAssumption === "rigid" ? " selected" : "") + '>刚性楼板</option>' +
            '<option value="elastic"' + (st.slabAssumption === "elastic" ? " selected" : "") + '>弹性楼板</option>' +
            '<option value="none"' + (st.slabAssumption === "none" ? " selected" : "") + '>不设隔板</option>' +
          '</select></td>' +
          '<td style="text-align:center"><input type="checkbox" class="ya-bsmt" data-i="' + i + '"' + (st.isBasement ? " checked" : "") + '></td>' +
          '<td><button type="button" class="ibtn ya-del" data-i="' + i + '">删</button></td>' +
          '</tr>';
      }).join("");
      var wrap = mask.querySelector("#yaTableWrap");
      wrap.innerHTML =
        '<table class="yjk-tbl"><thead><tr>' +
        '<th>层号</th><th>层名</th><th>引用标准层</th><th>材料</th><th>层高(m)</th><th>底标高</th><th>顶标高</th><th>楼板假定</th><th>地下室</th><th>操作</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table>';

      wrap.querySelectorAll(".ya-name").forEach(function (el) { el.addEventListener("change", function () { draft[+this.dataset.i].name = this.value; }); });
      wrap.querySelectorAll(".ya-sf").forEach(function (el) { el.addEventListener("change", function () { draft[+this.dataset.i].stdFloorId = this.value; }); });
      wrap.querySelectorAll(".ya-mat").forEach(function (el) {
        el.addEventListener("change", function () {
          var row = draft[+this.dataset.i];
          if (row) { row.mat = this.value || "C30"; row.matOverride = true; }
        });
      });
      wrap.querySelectorAll(".ya-h").forEach(function (el) { el.addEventListener("change", function () { draft[+this.dataset.i].height = Math.max(0.5, num(this.value, 3.6)); renderTable(mask); }); });
      wrap.querySelectorAll(".ya-slab").forEach(function (el) { el.addEventListener("change", function () { draft[+this.dataset.i].slabAssumption = this.value; }); });
      wrap.querySelectorAll(".ya-bsmt").forEach(function (el) { el.addEventListener("change", function () { draft[+this.dataset.i].isBasement = this.checked; }); });
      wrap.querySelectorAll(".ya-del").forEach(function (el) {
        el.addEventListener("click", function () {
          if (draft.length <= 1) { return; }
          draft.splice(+this.dataset.i, 1);
          renderTable(mask);
        });
      });
    }

    var body =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap">' +
      '<span style="font-size:12px;color:var(--tx-2)">自下而上组装自然层；修改标准层或层高后，空间层锚定支座自动跟随更新。</span>' +
      '<div style="display:flex;gap:6px"><button type="button" class="ibtn" id="ya-add-one">+ 顶部加1层</button>' +
      '<button type="button" class="ibtn" id="ya-add-three">+ 顶部加3层</button></div></div>' +
      '<div id="yaTableWrap" style="max-height:52vh;overflow:auto"></div>';
    var foot = '<button type="button" class="ibtn" data-mclose="1">取消</button><button type="button" class="ibtn solid" id="ya-ok">✓ 应用并重编译全楼</button>';
    var mask = ensureModal("yjkAssemblyModal", "楼层组装表（YJK 标准层 → 自然层）", body, foot, 860);
    renderTable(mask);

    function addTopStories(cnt) {
      for (var k = 0; k < cnt; k++) {
        var last = draft[draft.length - 1] || { stdFloorId: sfOpts[0].id, mat: "C30", height: 3.6, slabAssumption: "rigid" };
        var n = draft.length + 1;
        draft.push({
          id: "ST" + (Date.now() % 100000 + n + k),
          storyNo: n, name: n + "F", stdFloorId: last.stdFloorId,
          mat: last.mat || "C30", matOverride: !!last.matOverride,
          height: last.height, baseElev: 0, topElev: 0,
          manualBaseElev: false, isBasement: false, slabAssumption: last.slabAssumption || "rigid",
          seismicGrade: "inherit", exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] }
        });
      }
      renderTable(mask);
    }
    mask.querySelector("#ya-add-one").addEventListener("click", function () { addTopStories(1); });
    mask.querySelector("#ya-add-three").addEventListener("click", function () { addTopStories(3); });
    mask.querySelector("#ya-ok").addEventListener("click", function () {
      pushUndo();
      if (FrameYJK.applyStoryAssembly) {
        FrameYJK.applyStoryAssembly(proj, draft);
      } else {
        proj.storyAssembly = draft;
        FrameYJK.computeStoryElevations(proj);
      }
      ui.lastSummaryMsg = "已按楼层组装表更新 " + proj.storyAssembly.length + " 个自然层。";
      mask.remove();
      recompileAndSync();
    });
  }

  // (b) 轴网向导按钮统一跳转至「属性 → 轴线（基本轴网）」面板（新建完整工程参数已合入「模板 → 3D 框架」）
  function openGridWizardModal() {
    ui.axisMode = "grid";
    ui.panelTab = "prop";
    setTool("axis");
  }

  // (c) YJK 模式 → 模型模式（SAP2000 自由 3D）
  function openBakeModal() {
    if (!host) { return; }
    var body =
      '<div style="font-size:12.5px;line-height:1.6;color:var(--tx-1)">' +
      '<p style="margin:0 0 8px">将当前 YJK 标准层与空间层编译结果烘焙为 <b>模型模式（SAP2000 自由 3D）</b>，此后可自由拖拽任意节点、物理分割杆件/壳、增删斜杆并做局部精细验算。</p>' +
      '<div class="yjk-choice-card"><b>方式 1：派生为新标签页（推荐，零风险）</b><div>原标签页完整保留 YJK 标准层与组装表，新标签页进入自由 3D 模型模式。</div></div>' +
      '<div class="yjk-choice-card"><b>方式 2：当前文档原地脱壳（In-place Bake）</b><div>保留当前全部节点、杆件、荷载及楼层统计元数据（storyMeta），解除标准层绑定进入自由编辑。</div></div>' +
      '</div>';
    var foot =
      '<button type="button" class="ibtn" data-mclose="1">取消</button>' +
      '<button type="button" class="ibtn" id="yb-inplace">当前文档原地脱壳</button>' +
      '<button type="button" class="ibtn solid" id="yb-clone">❐ 派生为新标签页</button>';
    var mask = ensureModal("yjkBakeModal", "转到模型模式（自由 3D 微调）", body, foot, 540);
    mask.querySelector("#yb-clone").addEventListener("click", function () {
      mask.remove();
      host.bakeToFreeMode({ newTab: true });
    });
    mask.querySelector("#yb-inplace").addEventListener("click", function () {
      mask.remove();
      host.bakeToFreeMode({ newTab: false });
    });
  }

  // (d) 模型模式 → YJK 模式（逆向归并与空间层收容向导）
  function openReverseModal() {
    if (!host) { return; }
    var freeState = host.getFreeState();
    var an = FrameYJK.analyzeModelForReverse(freeState);
    var lvls = an.candidateLevels || [];

    var rows = lvls.map(function (lv, i) {
      return '<tr>' +
        '<td style="text-align:center"><input type="checkbox" class="yr-chk" data-z="' + lv.z + '"' + (lv.selected ? " checked" : "") + '></td>' +
        '<td><b>' + lv.z.toFixed(2) + ' m</b>' + (lv.isBase ? ' <span class="yjk-fi-badge">底层</span>' : '') + '</td>' +
        '<td>' + lv.nodeCount + '</td>' +
        '<td>' + lv.horizBeamCount + '</td>' +
        '<td>' + (lv.selected ? "归入自然层标高" : "非楼层标高 → 收入空间层") + '</td>' +
        '</tr>';
    }).join("");

    var body =
      '<div style="font-size:12px;color:var(--tx-2);margin-bottom:8px">' +
      '系统已对当前模型进行 Z 标高聚类。勾选作为自然层的标高；<b>所有斜柱、跨层斜撑、屋顶网架及未归入平面层的构件/节点将自动收入【空间层】并建立 AnchorRef 锚定，零丢失。</b></div>' +
      (lvls.length
        ? ('<div style="max-height:42vh;overflow:auto"><table class="yjk-tbl"><thead><tr><th>采用</th><th>标高 Z</th><th>节点数</th><th>水平梁数</th><th>归类说明</th></tr></thead><tbody>' + rows + '</tbody></table></div>')
        : '<div class="yjk-banner">当前模型为空或不含多层节点，建议直接使用全新 YJK 模板。</div>') +
      '<div style="margin-top:8px;display:flex;gap:14px;flex-wrap:wrap">' +
      '<label class="chk"><input type="checkbox" id="yr-merge" checked> 同构自然层自动合并为共享标准层</label>' +
      '<label class="chk"><input type="checkbox" id="yr-braces" checked> 同层斜撑归入标准层（不勾则全入空间层）</label>' +
      '</div>';

    var foot =
      '<button type="button" class="ibtn" data-mclose="1">取消</button>' +
      '<button type="button" class="ibtn" id="yr-fresh">⊞ 改用全新 YJK 模板</button>' +
      '<button type="button" class="ibtn solid" id="yr-ok">✓ 识别归并并进入 YJK 模式</button>';
    var mask = ensureModal("yjkReverseModal", "切换到 YJK 模式 · 楼层识别与空间层归类", body, foot, 620);

    mask.querySelector("#yr-fresh").addEventListener("click", function () {
      mask.remove();
      host.enterYJKWithProject(FrameYJK.createDefaultProject(), "已创建默认 3 层 YJK 标准层工程。");
      openGridWizardModal();
    });
    mask.querySelector("#yr-ok").addEventListener("click", function () {
      var selZs = [];
      mask.querySelectorAll(".yr-chk:checked").forEach(function (el) { selZs.push(Number(el.getAttribute("data-z"))); });
      var rev = FrameYJK.fromFreeModel(freeState, {
        selectedZs: selZs,
        mergeStdFloors: mask.querySelector("#yr-merge").checked,
        bracesInFloor: mask.querySelector("#yr-braces").checked,
        autoSlabSelfWeight: freeState.autoSlabSelfWeight
      });
      var sm = rev.summary;
      var msg = "已识别 " + sm.nStdFloors + " 个标准层并组装为 " + sm.nStories + " 个自然层；" +
        (sm.nSpaceMembers || sm.nSpaceAreas || sm.nSpaceNodes
          ? ("另有 " + sm.nSpaceMembers + " 杆 / " + sm.nSpaceAreas + " 面 / " + sm.nSpaceNodes + " 点自动收入【空间层】。")
          : "全部构件均已归入平面楼层。");
      mask.remove();
      host.enterYJKWithProject(rev.yjkProject, msg);
    });
  }

  /* ==================== 8. Ribbon 与全局键盘事件绑定 ==================== */

  function isFreeModelEmpty() {
    var fs = host && host.getFreeState ? host.getFreeState() : null;
    var m = fs && fs.model;
    return !m || (!((m.nodes || []).length) && !((m.members || []).length) && !((m.areas || []).length));
  }
  function isYjkModelEmpty(proj) {
    if (!proj) { return true; }
    var sp = proj.spaceLayer;
    if (sp && ((sp.members || []).length || (sp.areas || []).length || (sp.nodes || []).length)) { return false; }
    var sfs = proj.stdFloors || [];
    for (var i = 0; i < sfs.length; i++) {
      var sf = sfs[i];
      if ((sf.columns || []).length || (sf.beams || []).length || (sf.walls || []).length || (sf.braces || []).length || (sf.slabs || []).length) {
        return false;
      }
    }
    return true;
  }

  function wireStaticUI() {
    var seg = $("modelModeSeg");
    if (seg && !seg._wired) {
      seg._wired = true;
      seg.querySelectorAll("button[data-mmode]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var targetMode = this.getAttribute("data-mmode");
          if (targetMode === "yjk" && !isYJK()) {
            var existing = getProj();
            if (existing) {
              host.resumeYJKMode();
            } else if (isFreeModelEmpty() && global.FrameYJK && host.enterYJKWithProject) {
              var ep = FrameYJK.normalizeProject({
                grids: [],
                stdFloors: [{ id: "SF1", name: "标准层1", defaultHeight: 3.6, nodes: [], columns: [], beams: [], walls: [], braces: [], slabs: [] }],
                storyAssembly: [{ id: "ST1", storyNo: 1, name: "1F", stdFloorId: "SF1", mat: "C30", height: 3.6, baseElev: 0, topElev: 3.6, isBasement: false, slabAssumption: "rigid", seismicGrade: "inherit" }],
                autoSlabSelfWeight: true
              });
              host.enterYJKWithProject(ep);
            } else {
              openReverseModal();
            }
          } else if (targetMode === "free" && isYJK()) {
            if (isYjkModelEmpty(getProj())) {
              host.bakeToFreeMode({ newTab: false });
            } else {
              openBakeModal();
            }
          }
        });
      });
    }

    var scopeSeg = $("yjkViewScope");
    if (scopeSeg && !scopeSeg._wired) {
      scopeSeg._wired = true;
      scopeSeg.querySelectorAll("button[data-yscope]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          setViewTarget(this.getAttribute("data-yscope"));
        });
      });
    }

    ["yjk-rib-layer-diff", "yjk-load-layer-diff"].forEach(function (bid) {
      var btn = $(bid);
      if (btn && !btn._wired) {
        btn._wired = true;
        btn.addEventListener("click", function () {
          var nextOn = !isLayerDiffHighlightActive();
          ui.showLayerDiffIn3D = nextOn;
          var isLoadBtn = (bid === "yjk-load-layer-diff");
          refreshYjkRibbonState();
          if (host && host.showToast) {
            host.showToast(nextOn
              ? (isLoadBtn ? "已开启「荷载修改」差分视图（高亮 Layer 3/2 局部荷载变更）" : "已开启「构件修改」差分视图（高亮 Layer 3 覆写、Layer 2 空间与 Layer 4 自动打断，L4 实为处理流程）")
              : (isLoadBtn ? "已切至四层合并最终荷载视图（展示全楼最终生效荷载与板导荷）" : "已切至四层合并最终模型视图（展示全楼最终截面、板厚、墙厚与铰接）"));
          }
          if (host && host.draw) { host.draw(); }
        });
      }
    });

    var subTabs = $("yjkSubTabs");
    if (subTabs && !subTabs._wired) {
      subTabs._wired = true;
      subTabs.querySelectorAll("button[data-ytab]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          setPanelTab(this.getAttribute("data-ytab"));
        });
      });
    }

    var FLYOUT_DEFS = {
      node: [
        { tool: "node", icon: "●", label: "平面节点", desc: "标准层自由节点 / 梁上插点" },
        { tool: "spaceNode", icon: "🌐", label: "空间点", desc: "空间层自由节点（支持 3D 捕捉）" }
      ],
      brace: [
        { tool: "brace", icon: "╱", label: "层内斜撑", desc: "标准层柱间/梁间斜撑" },
        { tool: "spaceMember", icon: "🌐", label: "空间杆", desc: "空间层连杆（锚定主体节点联动）" }
      ],
      slab: [
        { tool: "slab", icon: "▣", label: "选择生板", desc: "点击封闭区域单块生板，或拉框自动查找封闭范围生板（不覆盖已有板）" },
        { tool: "slabDraw", icon: "⬠", label: "手动添板", desc: "逐点点击 3+ 个角点手动画板（闭合/双击/右键/Enter完成）" },
        { tool: "regenAllSlabs", icon: "🔄", label: "全楼重新生板", desc: "清空旧板并按默认参数重新识别全楼各标准层全部闭合梁格生板" }
      ]
    };
    var _flyoutHideTimer = null;
    function closeToolFlyout() {
      if (_flyoutHideTimer) { clearTimeout(_flyoutHideTimer); _flyoutHideTimer = null; }
      var fl = $("yjkToolFlyout");
      if (fl) { fl.classList.add("hidden"); fl.removeAttribute("data-kind"); }
    }
    function scheduleCloseFlyout() {
      if (_flyoutHideTimer) { clearTimeout(_flyoutHideTimer); }
      _flyoutHideTimer = setTimeout(closeToolFlyout, 150);
    }
    function openToolFlyout(kind, anchorBtn) {
      var fl = $("yjkToolFlyout");
      var items = FLYOUT_DEFS[kind];
      if (!fl || !items || !anchorBtn) { return; }
      if (_flyoutHideTimer) { clearTimeout(_flyoutHideTimer); _flyoutHideTimer = null; }
      fl.setAttribute("data-kind", kind);
      fl.innerHTML = items.map(function (it) {
        var act = (ui.tool === it.tool) ? " active" : "";
        return '<button type="button" class="yjk-fl-item' + act + '" data-fltool="' + it.tool + '">' +
          '<span class="yjk-fl-ico">' + it.icon + '</span>' +
          '<span class="yjk-fl-txt"><b>' + it.label + '</b><small>' + it.desc + '</small></span>' +
        '</button>';
      }).join("");
      fl.classList.remove("hidden");
      var rect = anchorBtn.getBoundingClientRect();
      var vw = window.innerWidth || 1280;
      var fw = fl.offsetWidth || 200;
      var left = Math.max(6, Math.min(rect.left, vw - fw - 8));
      fl.style.left = Math.round(left) + "px";
      fl.style.top = Math.round(rect.bottom + 3) + "px";
      fl.querySelectorAll("button[data-fltool]").forEach(function (b) {
        b.addEventListener("click", function (ev) {
          ev.stopPropagation();
          var tl = this.getAttribute("data-fltool");
          closeToolFlyout();
          if (tl === "regenAllSlabs" || tl === "autoSlab") {
            runRegenerateAllFloorsSlabs();
          } else {
            setTool(tl);
          }
        });
      });
    }
    var flEl = $("yjkToolFlyout");
    if (flEl && !flEl._wired) {
      flEl._wired = true;
      flEl.addEventListener("mouseenter", function () {
        if (_flyoutHideTimer) { clearTimeout(_flyoutHideTimer); _flyoutHideTimer = null; }
      });
      flEl.addEventListener("mouseleave", scheduleCloseFlyout);
      document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape") { closeToolFlyout(); }
      });
      document.addEventListener("click", function (ev) {
        var t = ev.target;
        if (flEl && !flEl.classList.contains("hidden") && !flEl.contains(t) && !(t && t.closest && t.closest("[data-yflyout]"))) {
          closeToolFlyout();
        }
      });
    }
    ui._closeToolFlyout = closeToolFlyout;

    var rib = $("yjkRibStrip");
    if (rib && !rib._wired) {
      rib._wired = true;
      rib.querySelectorAll("button[data-ytool]").forEach(function (btn) {
        var fk = btn.getAttribute("data-yflyout");
        if (fk && FLYOUT_DEFS[fk]) {
          btn.addEventListener("mouseenter", function () { openToolFlyout(fk, btn); });
          btn.addEventListener("mouseleave", scheduleCloseFlyout);
          btn.addEventListener("click", function () {
            closeToolFlyout();
            var tgtNow = getActiveTarget();
            if (fk === "node") {
              setTool((tgtNow.kind === "space" || ui.tool === "spaceNode") ? "spaceNode" : "node");
            } else if (fk === "brace") {
              setTool((tgtNow.kind === "space" || ui.tool === "spaceMember") ? "spaceMember" : "brace");
            } else {
              setTool(this.getAttribute("data-ytool"));
            }
          });
        } else {
          btn.addEventListener("click", function () {
            closeToolFlyout();
            setTool(this.getAttribute("data-ytool"));
          });
        }
      });
      var bAutoSlab = $("yjk-rib-autoslab");
      if (bAutoSlab) {
        bAutoSlab.addEventListener("mouseenter", function () { openToolFlyout("slab", bAutoSlab); });
        bAutoSlab.addEventListener("mouseleave", scheduleCloseFlyout);
        bAutoSlab.addEventListener("click", function () {
          closeToolFlyout();
          if (ui.tool === "slabDraw") {
            setTool("slabDraw");
          } else {
            setTool(ui.tool === "slab" ? "select" : "slab");
          }
        });
      }
      // 撤销/重做统一使用 Ctrl+Z / Ctrl+Y 快捷键，已移除工具条按钮
    }

    function wireLoadScopeGroup(containerId) {
      var seg = $(containerId);
      if (!seg || seg._wired) { return; }
      seg._wired = true;
      seg.querySelectorAll("button[data-yloadscope]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var sc = this.getAttribute("data-yloadscope");
          if (sc === "plan") {
            var sfCur = getActiveStdFloor();
            setViewTarget("std", sfCur ? sfCur.id : null);
          } else if (sc === "3d") {
            if (host && host.ensureGravityEditCase) { host.ensureGravityEditCase({ onlyIfEmpty: true }); }
            setViewTarget("assembly3d");
          }
        });
      });
    }
    wireLoadScopeGroup("yjkLoadScopePlan");
    wireLoadScopeGroup("yjkLoadScope3d");

    var loadRib = $("yjkLoadStrip");
    if (loadRib && !loadRib._wired) {
      loadRib._wired = true;
      loadRib.querySelectorAll("button[data-ytool]").forEach(function (btn) {
        btn.addEventListener("click", function () { setTool(this.getAttribute("data-ytool")); });
      });
    }

    // 复用顶栏全局「选择」「适应」「删除」「清空选择」按钮
    var globSel = document.querySelector('#ribbonBar button[data-rmode="select"]');
    if (globSel && !globSel._yjkWired) {
      globSel._yjkWired = true;
      globSel.addEventListener("click", function () {
        if (isYJK()) {
          ui.selFilter = "all";
          setTool("select");
        }
      });
    }
    var globFit = $("fitview");
    if (globFit && !globFit._yjkWired) {
      globFit._yjkWired = true;
      globFit.addEventListener("click", function () {
        if (isPlan2DActive()) { fitPlanView(); host.draw(); }
      });
    }
    var globDel = $("pp-del");
    if (globDel && !globDel._yjkWired) {
      globDel._yjkWired = true;
      globDel.addEventListener("click", function () {
        if (isPlan2DActive() && hasAnySel()) { deleteSelectedPlanItem(); }
      });
    }
    var globClr = $("pp-clear");
    if (globClr && !globClr._yjkWired) {
      globClr._yjkWired = true;
      globClr.addEventListener("click", function () {
        if (isPlan2DActive() && hasAnySel()) {
          clearSelSet();
          renderManagerPanel();
          if (host) { host.draw(); }
        }
      });
    }

    // 绑定 0号大窗在 YJK 2D 平面下的指针与滚轮事件（捕获阶段优先拦截）
    var cv = $("cv");
    if (cv && !cv._yjkWired) {
      cv._yjkWired = true;
      cv.addEventListener("mousedown", function (ev) {
        if (handlePlanMouseDown(ev)) { ev.stopImmediatePropagation(); ev.preventDefault(); }
      }, true);
      cv.addEventListener("mousemove", function (ev) {
        if (handlePlanMouseMove(ev)) { ev.stopImmediatePropagation(); }
      }, true);
      window.addEventListener("mouseup", function () { handlePlanMouseUp(); }, true);
      cv.addEventListener("wheel", function (ev) {
        if (handlePlanWheel(ev)) { ev.stopImmediatePropagation(); }
      }, { capture: true, passive: false });
      cv.addEventListener("contextmenu", function (ev) {
        if (isPlan2DActive()) { ev.preventDefault(); }
      }, true);
      cv.addEventListener("dblclick", function (ev) {
        if (!isPlan2DActive()) { return; }
        if (isSupportPlanActive()) {
          var rectD = cv.getBoundingClientRect();
          var bestD = hitSupportAt(ev.clientX - rectD.left, ev.clientY - rectD.top);
          if (bestD) {
            if (host.setCompiledSelection) { host.setCompiledSelection({ nodes: [bestD.id] }); }
            var openedD = !!(global.FrameProTools && typeof global.FrameProTools.syncFoundationSelection === "function" &&
              global.FrameProTools.syncFoundationSelection(bestD.id, { openCalc: true }));
            if (!openedD && host.openFoundationForNode) {
              host.openFoundationForNode(bestD.id);
            }
            renderManagerPanel();
            host.draw();
            ev.stopImmediatePropagation();
            ev.preventDefault();
            return;
          }
        }
        if (ui.tool === "slabDraw" && ui.pendingSlabPts && ui.pendingSlabPts.length >= 3) {
          commitPendingSlab(getProj(), getActiveStdFloor());
          ev.stopImmediatePropagation();
          return;
        }
        fitPlanView(); host.draw(); ev.stopImmediatePropagation();
      }, true);
    }

    window.addEventListener("keydown", function (ev) {
      if (!isYJK()) { return; }
      var inInput = /INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || "");
      if (ev.key === "Escape") {
        if (ui.boxSel) { ui.boxSel = null; host.draw(); }
        else if (ui.pendingSlabPts && ui.pendingSlabPts.length) { ui.pendingSlabPts = []; updateStatusTip(); renderManagerPanel(); host.draw(); }
        else if (ui.pendingPt) { ui.pendingPt = null; updateStatusTip(); host.draw(); }
        else if (ui.tool !== "select") { setTool("select"); }
        else if (isSpaceEditActive() && ui.selSpace) { ui.selSpace = null; syncSpaceCompiledSelection(null); renderManagerPanel(); host.draw(); }
        else if (hasAnySel()) { clearSelSet(); renderManagerPanel(); host.draw(); }
        return;
      }
      if (inInput) { return; }
      if (ev.key === "Enter" && isPlan2DActive() && ui.tool === "slabDraw" && ui.pendingSlabPts && ui.pendingSlabPts.length >= 3) {
        ev.preventDefault();
        commitPendingSlab(getProj(), getActiveStdFloor());
        return;
      }
      if (ev.key === "Backspace" && isPlan2DActive() && ui.tool === "slabDraw" && ui.pendingSlabPts && ui.pendingSlabPts.length) {
        ev.preventDefault();
        ui.pendingSlabPts.pop();
        updateStatusTip();
        renderManagerPanel();
        host.draw();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
        var lk = (ev.key || "").toLowerCase();
        if (lk === "z" && !ev.shiftKey) { ev.preventDefault(); performUndo(); return; }
        if (lk === "y" || (lk === "z" && ev.shiftKey)) { ev.preventDefault(); performRedo(); return; }
      }
      if ((ev.key === "Delete" || ev.key === "Backspace") && isSpaceEditActive() && spaceSelCount() > 0) {
        var projDelSp = getProj();
        if (projDelSp) {
          ev.preventDefault();
          pushUndo();
          spaceSelIds("area").forEach(function (id) { FrameYJK.deleteSpaceArea(projDelSp, id); });
          spaceSelIds("member").forEach(function (id) { FrameYJK.deleteSpaceMember(projDelSp, id); });
          spaceSelIds("node").forEach(function (id) { FrameYJK.deleteSpaceNode(projDelSp, id); });
          clearSpaceSel();
          syncSpaceCompiledSelection(null);
          recompileAndSync();
          return;
        }
      }
      if ((ev.key === "Delete" || ev.key === "Backspace") && isPlan2DActive() && hasAnySel()) {
        ev.preventDefault();
        deleteSelectedPlanItem();
        return;
      }
      if (isPlan2DActive() && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        var k = (ev.key || "").toLowerCase();
        if (k === "m" && hasAnySel()) { setTool("move"); }
        else if (k === "c" && hasAnySel()) { setTool("copy"); }
      }
    });
  }

  function init(hostApi) {
    host = hostApi;
    wireStaticUI();
    syncYJKChrome();
  }

  var REBAR_LAYER_ALIAS = {
    grids: "grid", grid: "grid",
    slabs: "slab", slab: "slab",
    walls: "wall", wall: "wall",
    beams: "beam", beam: "beam",
    columns: "col", cols: "col", col: "col",
    joints: "joint", joint: "joint"
  };

  function getRebarLayersSnapshot() {
    var l = ui.rebarLayers;
    return {
      grid: l.grid !== false, grids: l.grid !== false,
      slab: l.slab !== false, slabs: l.slab !== false,
      wall: l.wall !== false, walls: l.wall !== false,
      beam: l.beam !== false, beams: l.beam !== false,
      col: l.col !== false, columns: l.col !== false,
      joint: l.joint !== false, joints: l.joint !== false,
      beamDir: l.beamDir || "both"
    };
  }

  function applyRebarLayersFromNext(next) {
    ui.rebarLayers.grid = next.grid !== false;
    ui.rebarLayers.beam = !!next.beams;
    ui.rebarLayers.col = !!next.columns;
    ui.rebarLayers.wall = !!next.walls;
    ui.rebarLayers.joint = !!next.joints;
    ui.rebarLayers.slab = !!next.slabs;
    if (next.beamDir) { ui.rebarLayers.beamDir = next.beamDir; }
  }

  function setRebarBeamDir(dir) {
    var d = String(dir || "both").toLowerCase();
    ui.rebarLayers.beamDir = (d === "x" || d === "y") ? d : "both";
    if (host) { host.draw(); }
    return getRebarLayersSnapshot();
  }

  function setRebarLayer(k, v) {
    var canon = REBAR_LAYER_ALIAS[k] || k;
    var on = !!v;
    if (canon === "slab") {
      if (on) {
        ui.rebarPrevFrameLayers = {
          beams: !!ui.rebarLayers.beam,
          columns: !!ui.rebarLayers.col,
          walls: !!ui.rebarLayers.wall,
          joints: !!ui.rebarLayers.joint
        };
        ui.rebarLayers.slab = true;
        ui.rebarLayers.beam = false;
        ui.rebarLayers.col = false;
        ui.rebarLayers.wall = false;
        ui.rebarLayers.joint = false;
      } else {
        ui.rebarLayers.slab = false;
      }
    } else {
      if (on && ui.rebarLayers.slab) {
        ui.rebarLayers.slab = false;
      }
      ui.rebarLayers[canon] = on;
      if (!ui.rebarLayers.slab) {
        ui.rebarPrevFrameLayers = {
          beams: !!ui.rebarLayers.beam,
          columns: !!ui.rebarLayers.col,
          walls: !!ui.rebarLayers.wall,
          joints: !!ui.rebarLayers.joint
        };
      }
    }
    if (host) { host.draw(); }
  }

  function toggleRebarLayer(k) {
    if (global.FrameRebarPlan && global.FrameRebarPlan.toggleRebarLayer) {
      var next = global.FrameRebarPlan.toggleRebarLayer(getRebarLayersSnapshot(), k, ui.rebarPrevFrameLayers);
      applyRebarLayersFromNext(next);
    } else {
      setRebarLayer(k, !ui.rebarLayers[REBAR_LAYER_ALIAS[k] || k]);
    }
    if (host) { host.draw(); }
    return getRebarLayersSnapshot();
  }

  /* ==================== 8. P0/P1/P2 荷载校核弹窗、截面替换与 DXF 导出 ==================== */

  function ensureYjkSimpleModal(id, title, maxW) {
    var mask = document.getElementById(id);
    if (!mask) {
      mask = document.createElement("div");
      mask.id = id;
      mask.className = "modal-mask";
      mask.innerHTML =
        '<div class="modal-box" style="width:min(' + (maxW || 920) + 'px, 95vw);max-height:84vh">' +
        '<div class="modal-head"><span class="ym-ttl"></span><button type="button" class="ibtn ym-x">×</button></div>' +
        '<div class="modal-body ym-body" style="gap:8px"></div>' +
        '<div class="modal-foot ym-foot"><button type="button" class="ibtn ym-x">关闭</button></div>' +
        '</div>';
      document.body.appendChild(mask);
      mask.querySelectorAll(".ym-x").forEach(function (b) {
        b.addEventListener("click", function () { mask.classList.add("hidden"); });
      });
      mask.addEventListener("click", function (ev) { if (ev.target === mask) { mask.classList.add("hidden"); } });
    }
    mask.querySelector(".ym-ttl").textContent = title;
    mask.classList.remove("hidden");
    return mask;
  }

  function openStoryLoadTableModal() {
    var proj = getProj();
    if (!proj || !FrameYJK.computeStoryLoadTable) { return; }
    var res = FrameYJK.computeStoryLoadTable(proj);
    var mask = ensureYjkSimpleModal("yjkStoryLoadModal", "全楼逐层荷载分项统计表（算前 WMASS 自检）", 1040);
    var body = mask.querySelector(".ym-body");
    var rows = res.rows || [];
    var tot = res.totals || {};
    var h = '<div style="font-size:11.5px;color:var(--tx-2)">自动板自重：<b>' + (res.autoSlabSelfWeight ? '已开启' : '未开启') + '</b> ｜ 含 Layer 3 单层覆写与排除 ｜ 标红行表示相邻层单位面积荷载比值超出 0.65~1.45。</div>';
    h += '<div class="cb-tbl-wrap"><table class="cb-tbl" style="font-size:11px"><thead><tr>' +
      '<th>层号</th><th>标准层</th><th>面积(m²)</th><th>柱重</th><th>梁重</th><th>墙重</th><th>板重</th><th>板附D</th><th>梁墙点D</th><th>总恒D</th><th>总活L</th><th>恒/m²</th><th>活/m²</th><th>合计/m²</th><th>层比</th>' +
      '</tr></thead><tbody>';
    rows.slice().reverse().forEach(function (r) {
      var st = r.isJump ? ' style="background:rgba(239,68,68,0.12)"' : '';
      var bwnD = (r.beamDirectD || 0) + (r.nodeDirectD || 0);
      h += '<tr' + st + '>' +
        '<td><b>' + esc(r.name) + '</b></td><td>' + esc(r.stdFloorName) + '</td>' +
        '<td class="r">' + r.areaM2.toFixed(1) + '</td>' +
        '<td class="r">' + r.colSW.toFixed(0) + '</td><td class="r">' + r.beamSW.toFixed(0) + '</td>' +
        '<td class="r">' + r.wallSW.toFixed(0) + '</td><td class="r">' + r.slabSW.toFixed(0) + '</td>' +
        '<td class="r">' + r.slabAddD.toFixed(0) + '</td><td class="r">' + bwnD.toFixed(0) + '</td>' +
        '<td class="r"><b>' + r.totalD.toFixed(0) + '</b></td><td class="r"><b>' + r.totalL.toFixed(0) + '</b></td>' +
        '<td class="r">' + r.unitD.toFixed(2) + '</td><td class="r">' + r.unitL.toFixed(2) + '</td>' +
        '<td class="r"><b>' + r.unitTotal.toFixed(2) + '</b></td>' +
        '<td class="r">' + (r.ratioToPrev != null ? (r.isJump ? ('<b style="color:#ef4444">' + r.ratioToPrev.toFixed(2) + '⚠</b>') : r.ratioToPrev.toFixed(2)) : '—') + '</td>' +
        '</tr>';
    });
    var totBwnD = (tot.beamDirectD || 0) + (tot.nodeDirectD || 0);
    h += '<tr style="font-weight:700;border-top:2px solid var(--bd-strong)">' +
      '<td colspan="2">全楼合计/均值</td><td class="r">' + (tot.areaM2 || 0).toFixed(1) + '</td>' +
      '<td class="r">' + (tot.colSW || 0).toFixed(0) + '</td><td class="r">' + (tot.beamSW || 0).toFixed(0) + '</td>' +
      '<td class="r">' + (tot.wallSW || 0).toFixed(0) + '</td><td class="r">' + (tot.slabSW || 0).toFixed(0) + '</td>' +
      '<td class="r">' + (tot.slabAddD || 0).toFixed(0) + '</td><td class="r">' + totBwnD.toFixed(0) + '</td>' +
      '<td class="r">' + (tot.totalD || 0).toFixed(0) + '</td><td class="r">' + (tot.totalL || 0).toFixed(0) + '</td>' +
      '<td class="r">' + (tot.unitD || 0).toFixed(2) + '</td><td class="r">' + (tot.unitL || 0).toFixed(2) + '</td>' +
      '<td class="r">' + (tot.unitTotal || 0).toFixed(2) + '</td><td class="r">—</td></tr>';
    h += '</tbody></table></div>';
    body.innerHTML = h;
  }

  function openVertTakedownModal() {
    var proj = getProj();
    if (!proj || !FrameYJK.computeVerticalGravityTakedown) { return; }
    var res = FrameYJK.computeVerticalGravityTakedown(proj, { applyLiveReduction: ui.applyLiveReduction !== false });
    var freeSt = (host && host.getFreeState) ? host.getFreeState() : {};
    var ana = freeSt.ana || null;
    var cAnas = freeSt.caseAnas || null;
    var cm = (host && host.getCompileMap) ? host.getCompileMap() : null;
    // 优先从单工况求解缓存 caseAnas.D + caseAnas.L 提取柱底真实竖向压力（不受当前查看工况 Wx/组合系数污染）
    var femByStoryNode = {}, femLabel = "FEM(D+L)";
    function maxColBaseAxial(anaObj, mid) {
      var els = anaObj && anaObj.byMember && anaObj.byMember[mid];
      if (!els || !els.length) { return null; }
      return Math.max(Math.abs(num(els[0].axial, 0)), Math.abs(num(els[els.length - 1].axial, 0)));
    }
    var useDL = !!(cAnas && ((cAnas.D && cAnas.D.ok && cAnas.D.byMember) || (cAnas.L && cAnas.L.ok && cAnas.L.byMember)));
    if (cm && cm.members && (useDL || (ana && ana.byMember))) {
      if (!useDL) { femLabel = "FEM当前工况"; }
      Object.keys(cm.members).forEach(function (mid) {
        var ci = cm.members[mid];
        if (!ci || ci.source !== "stdCol" || !ci.storyId || !ci.stdNodeId) { return; }
        var v = null;
        if (useDL) {
          var vD = (cAnas.D && cAnas.D.ok) ? (maxColBaseAxial(cAnas.D, mid) || 0) : 0;
          var vL = (cAnas.L && cAnas.L.ok) ? (maxColBaseAxial(cAnas.L, mid) || 0) : 0;
          v = vD + vL;
        } else {
          v = maxColBaseAxial(ana, mid);
        }
        if (v != null) {
          var keySN = ci.storyId + ":" + ci.stdNodeId;
          femByStoryNode[keySN] = Math.max(femByStoryNode[keySN] || 0, v);
        }
      });
    }
    var hasFem = Object.keys(femByStoryNode).length > 0;
    var mask = ensureYjkSimpleModal("yjkVertTakedownModal", "算前竖向几何导荷 & 柱底轴力/轴压比校核（对比 FEM）", 1020);
    var body = mask.querySelector(".ym-body");
    var sfCur = getActiveStdFloor();
    var repSt = sfCur ? (proj.storyAssembly || []).filter(function (s) { return s.stdFloorId === sfCur.id; })[0] : null;
    var filterStory = ui._vtStoryFilter || "all";
    if (filterStory !== "all" && !(proj.storyAssembly || []).some(function (s) { return s.id === filterStory; })) { filterStory = "all"; }
    var h = '<div class="inline-row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px">' +
      '<div class="inline-row" style="gap:8px;align-items:center">' +
      '<label class="chk" style="font-size:11.5px"><input type="checkbox" id="yjk-vt-redchk"' + (ui.applyLiveReduction !== false ? ' checked' : '') + '> 按楼层数折减活荷载 (GB 55001)</label>' +
      '<select id="yjk-vt-stsel" style="height:22px;font-size:11px"><option value="all"' + (filterStory === "all" ? ' selected' : '') + '>全部楼层</option>' +
      (proj.storyAssembly || []).map(function (st) {
        return '<option value="' + esc(st.id) + '"' + (filterStory === st.id ? ' selected' : '') + '>仅 ' + esc(st.name) + (repSt && repSt.id === st.id ? ' (当前标准层)' : '') + '</option>';
      }).join("") + '</select></div>' +
      '<span style="font-size:11px;color:var(--tx-2)">' + (hasFem ? ('已对比未折减几何 (ND+NL) 与 ' + femLabel + ' 柱底轴力偏差%') : '未求解 FEM，当前展示纯几何竖向导荷估算值（N设=1.3D+1.5·r·L）') + '</span></div>';
    h += '<div class="cb-tbl-wrap"><table class="cb-tbl" style="font-size:11px"><thead><tr>' +
      '<th>楼层</th><th>柱</th><th>截面</th><th>受荷(m²)</th><th>折减</th><th>几何ND</th><th>折减NL</th><th>未折(D+L)</th><th>估算N设</th><th>轴压比μN</th>' +
      (hasFem ? ('<th>' + femLabel + '</th><th>偏差%</th>') : '') +
      '</tr></thead><tbody>';
    var showRows = (res.colList || []).filter(function (r) { return filterStory === "all" || r.storyId === filterStory; });
    showRows.slice(0, 240).forEach(function (r) {
      var k = r.storyId + ":" + r.stdNodeId;
      var femN = femByStoryNode[k];
      var diffPct = (hasFem && femN != null && r.nStdCum > 1.0) ? ((femN - r.nStdCum) / r.nStdCum * 100) : null;
      var muCol = r.muN > 0.85 ? '#ef4444' : (r.muN > 0.65 ? '#f59e0b' : '#10b981');
      h += '<tr>' +
        '<td>' + esc(r.storyName) + '</td><td><b>' + esc(r.colId) + '</b></td>' +
        '<td>' + esc(planSecLabel(r.sec, 0.5, 0.5)) + '</td>' +
        '<td class="r">' + r.aTribCum.toFixed(1) + '</td>' +
        '<td class="r">' + r.liveFactor.toFixed(2) + '</td>' +
        '<td class="r">' + r.nDCum.toFixed(0) + '</td>' +
        '<td class="r">' + r.nLReduced.toFixed(0) + '</td>' +
        '<td class="r">' + r.nStdCum.toFixed(0) + '</td>' +
        '<td class="r"><b>' + r.nDes.toFixed(0) + '</b></td>' +
        '<td class="r" style="color:' + muCol + ';font-weight:700">' + r.muN.toFixed(2) + '</td>' +
        (hasFem ? ('<td class="r">' + (femN != null ? femN.toFixed(0) : '—') + '</td>' +
          '<td class="r">' + (diffPct != null ? ('<span style="color:' + (Math.abs(diffPct) > 25 ? '#ef4444' : 'inherit') + '">' + (diffPct >= 0 ? '+' : '') + diffPct.toFixed(1) + '%</span>') : '—') + '</td>') : '') +
        '</tr>';
    });
    h += '</tbody></table></div>';
    body.innerHTML = h;
    var chk = $("yjk-vt-redchk");
    if (chk) {
      chk.addEventListener("change", function () {
        ui.applyLiveReduction = !!this.checked;
        if (host) { host.draw(); }
        openVertTakedownModal();
      });
    }
    var stSel = $("yjk-vt-stsel");
    if (stSel) {
      stSel.addEventListener("change", function () {
        ui._vtStoryFilter = this.value;
        openVertTakedownModal();
      });
    }
  }

  function openSectionReplaceModal() {
    var proj = getProj();
    if (!proj || !FrameYJK.secKeyOfItem || !FrameYJK.replaceSectionAcrossProject) { return; }
    var sfCur = getActiveStdFloor();
    var mask = ensureYjkSimpleModal("yjkSecReplaceModal", "全楼截面查找与批量替换", 520);
    var body = mask.querySelector(".ym-body");
    var sr = ui.secReplace || { kind: "beam", fromKey: "", toB: 0.3, toH: 0.65, toT: 0.14, scope: "all" };
    function renderBody() {
      var cat = sr.kind === "col" ? "columns" : (sr.kind === "beam" ? "beams" : (sr.kind === "brace" ? "braces" : (sr.kind === "wall" ? "walls" : "slabs")));
      var targets = (sr.scope === "current" && sfCur) ? [sfCur] : (proj.stdFloors || []);
      var counts = {};
      targets.forEach(function (s) {
        (s[cat] || []).forEach(function (it) {
          var k = FrameYJK.secKeyOfItem(sr.kind, it);
          counts[k] = (counts[k] || 0) + 1;
        });
      });
      var keys = Object.keys(counts).sort();
      if (!sr.fromKey || !counts[sr.fromKey]) { sr.fromKey = keys[0] || ""; }
      var isThick = (sr.kind === "wall" || sr.kind === "slab");
      body.innerHTML =
        '<div class="grid2">' +
        '<label>构件类型<select id="ysr-kind">' +
          '<option value="beam"' + (sr.kind === "beam" ? ' selected' : '') + '>梁</option>' +
          '<option value="col"' + (sr.kind === "col" ? ' selected' : '') + '>柱</option>' +
          '<option value="brace"' + (sr.kind === "brace" ? ' selected' : '') + '>斜撑</option>' +
          '<option value="wall"' + (sr.kind === "wall" ? ' selected' : '') + '>剪力墙</option>' +
          '<option value="slab"' + (sr.kind === "slab" ? ' selected' : '') + '>楼板</option>' +
        '</select></label>' +
        '<label>作用范围<select id="ysr-scope">' +
          '<option value="all"' + (sr.scope === "all" ? ' selected' : '') + '>全楼全部标准层</option>' +
          '<option value="current"' + (sr.scope === "current" ? ' selected' : '') + '>仅当前标准层</option>' +
        '</select></label>' +
        '<label style="grid-column:1/-1">查找原截面<select id="ysr-from">' +
          (keys.length ? keys.map(function (k) { return '<option value="' + esc(k) + '"' + (sr.fromKey === k ? ' selected' : '') + '>' + esc(k) + '（共 ' + counts[k] + ' 个）</option>'; }).join("") : '<option value="">（无匹配构件）</option>') +
        '</select></label>' +
        (isThick
          ? '<label style="grid-column:1/-1">替换为新厚度 t(m)<input type="number" step="0.01" id="ysr-t" value="' + num(sr.toT, 0.14) + '"></label>'
          : '<label>新宽 b(m)<input type="number" step="0.05" id="ysr-b" value="' + num(sr.toB, 0.3) + '"></label>' +
            '<label>新高 h(m)<input type="number" step="0.05" id="ysr-h" value="' + num(sr.toH, 0.65) + '"></label>') +
        '</div>' +
        '<button type="button" class="ibtn pri" id="ysr-run" style="width:100%;margin-top:6px"' + (keys.length ? '' : ' disabled') + '>执行批量替换（支持 Ctrl+Z 撤销）</button>';
      $("ysr-kind").addEventListener("change", function () { sr.kind = this.value; sr.fromKey = ""; renderBody(); });
      $("ysr-scope").addEventListener("change", function () { sr.scope = this.value; renderBody(); });
      if ($("ysr-from")) { $("ysr-from").addEventListener("change", function () { sr.fromKey = this.value; }); }
      if ($("ysr-run")) {
        $("ysr-run").addEventListener("click", function () {
          if (!sr.fromKey) { return; }
          pushUndo();
          var optsR = { kind: sr.kind, fromKey: sr.fromKey, scope: sr.scope, stdFloorId: sfCur ? sfCur.id : null };
          if (isThick) {
            sr.toT = Math.max(0.05, num($("ysr-t").value, 0.14));
            optsR.newT = sr.toT;
          } else {
            sr.toB = Math.max(0.1, num($("ysr-b").value, 0.3));
            sr.toH = Math.max(0.1, num($("ysr-h").value, 0.65));
            optsR.newSec = { type: "rect", b: sr.toB, h: sr.toH };
          }
          var rr = FrameYJK.replaceSectionAcrossProject(proj, optsR);
          ui.lastSummaryMsg = "截面查找替换完成：共修改 " + rr.changedCount + " 个构件（涉及 " + rr.affectedFloors.length + " 个标准层）。";
          mask.classList.add("hidden");
          recompileAndSync();
        });
      }
    }
    renderBody();
  }

  function exportCurrentLoadPlanDXF() {
    var proj = getProj(), sf = getActiveStdFloor();
    if (!proj || !sf || !global.FrameDXF || !FrameDXF.exportLoadPlanDXF) {
      alert("当前环境不支持导出荷载平面图 DXF");
      return;
    }
    var vtMap = null;
    if (ui.showVertTakedown && FrameYJK.computeVerticalGravityTakedown) {
      var repSt = (proj.storyAssembly || []).filter(function (s) { return s.stdFloorId === sf.id; })[0];
      if (repSt) {
        var vt = FrameYJK.computeVerticalGravityTakedown(proj, { applyLiveReduction: ui.applyLiveReduction !== false });
        vtMap = {};
        (sf.columns || []).forEach(function (c) {
          var r = vt.byStoryNode[repSt.id + ":" + c.nodeId];
          if (r) { vtMap[c.nodeId] = r; }
        });
      }
    }
    var dxf = FrameDXF.exportLoadPlanDXF(proj, sf, { takedownByNode: vtMap });
    FrameDXF.downloadTextFile("FrameLab_" + (sf.name || sf.id) + "_荷载平面图.dxf", dxf);
    ui.lastSummaryMsg = "已导出 " + sf.name + " 荷载平面图 DXF。";
    renderManagerPanel();
  }

  function getPlanSelectionHighlight() {
    var sf = getActiveStdFloor();
    var cmap = host && host.getCompileMap ? host.getCompileMap() : null;
    if (!sf || !hasAnySel()) { return null; }
    var s = ui.selSet || emptySelSet();
    var yjkTargets = [];
    var nSet = {}, mSet = {}, aSet = {};
    var addY = function (kind, arr) {
      (arr || []).forEach(function (id) { yjkTargets.push({ stdFloorId: sf.id, kind: kind, itemId: id }); });
    };
    addY("node", s.nodes); addY("col", s.cols); addY("beam", s.beams);
    addY("wall", s.walls); addY("brace", s.braces); addY("slab", s.slabs);
    if (!yjkTargets.length) { return null; }
    if (cmap) {
      var colSet = {}, bmSet = {}, brSet = {}, wlSet = {}, slSet = {}, ndSet = {};
      (s.cols || []).forEach(function (id) { colSet[id] = true; });
      (s.beams || []).forEach(function (id) { bmSet[id] = true; });
      (s.braces || []).forEach(function (id) { brSet[id] = true; });
      (s.walls || []).forEach(function (id) { wlSet[id] = true; });
      (s.slabs || []).forEach(function (id) { slSet[id] = true; });
      (s.nodes || []).forEach(function (id) { ndSet[id] = true; });
      if (cmap.members) {
        Object.keys(cmap.members).forEach(function (mid) {
          var ci = cmap.members[mid];
          if (!ci || ci.stdFloorId !== sf.id) { return; }
          if ((ci.source === "stdCol" && colSet[ci.itemId]) ||
              (ci.source === "stdBeam" && bmSet[ci.itemId]) ||
              (ci.source === "stdBrace" && brSet[ci.itemId])) {
            mSet[mid] = true;
          }
        });
      }
      if (cmap.areas) {
        Object.keys(cmap.areas).forEach(function (aid) {
          var ci = cmap.areas[aid];
          if (!ci || ci.stdFloorId !== sf.id) { return; }
          if ((ci.source === "stdWall" && wlSet[ci.itemId]) ||
              (ci.source === "stdSlab" && slSet[ci.itemId])) {
            aSet[aid] = true;
          }
        });
      }
      if (cmap.storyNodes && Object.keys(ndSet).length) {
        var proj = getProj();
        (proj && proj.storyAssembly || []).forEach(function (st) {
          if (st.stdFloorId !== sf.id) { return; }
          var sn = cmap.storyNodes[st.id];
          if (!sn) { return; }
          ["top", "bot"].forEach(function (tb) {
            if (!sn[tb]) { return; }
            Object.keys(ndSet).forEach(function (sfNid) {
              if (sn[tb][sfNid] != null) { nSet[sn[tb][sfNid]] = true; }
            });
          });
        });
      }
    }
    return {
      nodeIds: Object.keys(nSet).map(Number),
      memberIds: Object.keys(mSet).map(Number),
      areaIds: Object.keys(aSet).map(Number),
      yjkTargets: yjkTargets,
      label: "当前选中 (" + yjkTargets.length + " 项)",
      severity: "info",
      _auto: true
    };
  }

  global.FrameYJKUI = {
    init: init,
    getPlanSelectionHighlight: getPlanSelectionHighlight,
    isPlan2DActive: isPlan2DActive,
    isDesignPlanActive: isDesignPlanActive,
    isSupportPlanActive: isSupportPlanActive,
    getSupportLayerInfo: getSupportLayerInfo,
    isSpaceEditActive: isSpaceEditActive,
    isDimMainActive: isDimMainActive,
    isLayerDiffHighlightActive: isLayerDiffHighlightActive,
    isSpaceNodeSnapActive: isSpaceNodeSnapActive,
    getSpaceTool: getSpaceTool,
    setSpaceHoverNode: setSpaceHoverNode,
    syncChrome: syncYJKChrome,
    refreshRibbonState: refreshYjkRibbonState,
    renderManagerPanel: renderManagerPanel,
    drawPlanView: drawPlanView,
    drawStoryPlanView: drawStoryPlanView,
    drawSupportPlanView: drawSupportPlanView,
    draw3DOverlay: draw3DOverlay,
    handleSpaceClick3D: handleSpaceClick3D,
    setTool: setTool,
    setPanelTab: setPanelTab,
    setViewTarget: setViewTarget,
    setAutoSlabSelfWeight: setAutoSlabSelfWeight,
    closeToolFlyout: function () { if (ui._closeToolFlyout) { ui._closeToolFlyout(); } },
    getStdFloorNavInfo: getStdFloorNavInfo,
    stepStdFloor: stepStdFloor,
    pickStdFloorByCompiledNode: pickStdFloorByCompiledNode,
    fitPlanView: fitPlanView,
    getSelSet: function () { return ui.selSet; },
    clearSelSet: clearSelSet,
    pushUndo: pushUndo,
    undo: performUndo,
    redo: performRedo,
    openRenameStdFloorModal: openRenameStdFloorModal,
    openDeleteStdFloorModal: openDeleteStdFloorModal,
    openAssemblyModal: openAssemblyModal,
    openGridWizardModal: openGridWizardModal,
    openBakeModal: openBakeModal,
    openReverseModal: openReverseModal,
    getRebarTarget: function () { return ui.rebarTarget; },
    setRebarTarget: function (t) {
      ui.rebarTarget = t;
      var projRT = getProj();
      if (projRT && t) {
        if (t.kind === "support") {
          projRT.activeViewTarget = { kind: "support", id: "support" };
        } else if (projRT.activeViewTarget && projRT.activeViewTarget.kind === "support") {
          var backSfId = t.stdFloorId || null;
          if (!backSfId && t.storyId && projRT.storyAssembly) {
            var stRT = projRT.storyAssembly.filter(function (s) { return s.id === t.storyId; })[0];
            if (stRT) { backSfId = stRT.stdFloorId; }
          }
          if (!backSfId && projRT.stdFloors && projRT.stdFloors[0]) { backSfId = projRT.stdFloors[0].id; }
          if (backSfId) { projRT.activeViewTarget = { kind: "std", id: backSfId }; }
        }
      }
      syncYJKChrome();
      if (host) { host.draw(); }
    },
    getRebarLayers: getRebarLayersSnapshot,
    setRebarLayer: setRebarLayer,
    setRebarBeamDir: setRebarBeamDir,
    toggleRebarLayer: toggleRebarLayer,
    getLastRebarScene: function () { return ui.lastRebarScene; },
    setSelFilter: function (f) { ui.selFilter = f || "all"; refreshYjkRibbonState(); if (host) { host.draw(); } },
    getSelFilter: function () { return ui.selFilter || "all"; },
    setOnionSkin: function (m) { ui.onionSkin = m || "off"; refreshYjkRibbonState(); if (host) { host.draw(); } },
    getOnionSkin: function () { return ui.onionSkin || "off"; },
    setShowDims: function (v) { ui.showDims = (v !== false); refreshYjkRibbonState(); if (host) { host.draw(); } return ui.showDims; },
    getShowDims: function () { return ui.showDims !== false; },
    setBeamDouble: function (v) { ui.showBeamDouble = !!v; refreshYjkRibbonState(); if (host) { host.draw(); } return ui.showBeamDouble; },
    getShowBeamDouble: function () { return !!ui.showBeamDouble; },
    toggleDims: function () { ui.showDims = (ui.showDims === false); refreshYjkRibbonState(); if (host) { host.draw(); } return ui.showDims; },
    toggleBeamDouble: function () { ui.showBeamDouble = !ui.showBeamDouble; refreshYjkRibbonState(); if (host) { host.draw(); } return ui.showBeamDouble; },
    toggleVertTakedown: function () { ui.showVertTakedown = !ui.showVertTakedown; refreshYjkRibbonState(); renderManagerPanel(); if (host) { host.draw(); } return ui.showVertTakedown; },
    openStoryLoadTableModal: openStoryLoadTableModal,
    openVertTakedownModal: openVertTakedownModal,
    openSectionReplaceModal: openSectionReplaceModal,
    exportCurrentLoadPlanDXF: exportCurrentLoadPlanDXF,
    setBanner: function (msg) { ui.lastSummaryMsg = msg || ""; renderManagerPanel(); }
  };
})(typeof window !== "undefined" ? window : globalThis);
