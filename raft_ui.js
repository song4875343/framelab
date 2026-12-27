/* FrameLab 筏板基础交互工作页（与 yjk_ui.js 并列）
 * ------------------------------------------------------------------
 * 布局严格对齐《筏板基础模块规划.md》§A0~A3 与 §B1~B4：
 *   - 顶部菜单「筏板」切换专属 Ribbon、左侧 6 步固定步骤条面板、专属 2D/3D 画布舞台
 *   - 完整撤销/重做栈、捕捉、状态栏命令提示、悬停读数、色带图例、剖切线曲线弹窗、冲切临界截面浮卡
 */
(function (global) {
  "use strict";

  var STEPS = [
    { id: 1, title: "参数",   short: "① 参数" },
    { id: 2, title: "荷载",   short: "② 荷载" },
    { id: 3, title: "布置",   short: "③ 布置" },
    { id: 4, title: "网格检查", short: "④ 网格" },
    { id: 5, title: "计算结果", short: "⑤ 结果" },
    { id: 6, title: "配筋出图", short: "⑥ 配筋" }
  ];

  var CONTOUR_META = {
    w:          { label: "竖向沉降 w",       unit: "mm",     note: "向下为正",    source: "combo" },
    pk:         { label: "基底反力 pk",      unit: "kPa",    note: "受压为正",    source: "combo" },
    kEff:       { label: "变基床系数 k",     unit: "kN/m³",  note: "分层总和试算", source: "combo" },
    mx:         { label: "板弯矩 Mx",        unit: "kN·m/m", note: "板底受拉为正", source: "combo" },
    my:        { label: "板弯矩 My",       unit: "kN·m/m", note: "板底受拉为正", source: "combo" },
    qx:        { label: "板剪力 Qx",       unit: "kN/m",  note: "面外剪力",    source: "combo" },
    qy:        { label: "板剪力 Qy",       unit: "kN/m",  note: "面外剪力",    source: "combo" },
    mxStarBot:  { label: "配筋弯矩 Mx*底",   unit: "kN·m/m", note: "Wood-Armer", source: "combo" },
    myStarBot:  { label: "配筋弯矩 My*底",   unit: "kN·m/m", note: "Wood-Armer", source: "combo" },
    mxStarTop:  { label: "配筋弯矩 Mx*顶",   unit: "kN·m/m", note: "Wood-Armer", source: "combo" },
    myStarTop:  { label: "配筋弯矩 My*顶",   unit: "kN·m/m", note: "Wood-Armer", source: "combo" },
    asXBot:     { label: "X向板底配筋 As",   unit: "mm²/m",  note: "基本组合包络", source: "rebar", provKey: "asProvXBot" },
    asYBot:     { label: "Y向板底配筋 As",   unit: "mm²/m",  note: "基本组合包络", source: "rebar", provKey: "asProvYBot" },
    asXTop:     { label: "X向板顶配筋 As",   unit: "mm²/m",  note: "基本组合包络", source: "rebar", provKey: "asProvXTop" },
    asYTop:     { label: "Y向板顶配筋 As",   unit: "mm²/m",  note: "基本组合包络", source: "rebar", provKey: "asProvYTop" },
    marginXBot: { label: "X底配筋富余/不足", unit: "mm²/m",  note: "实配-计算(<0红)", source: "rebar", diverging: true },
    marginYBot: { label: "Y底配筋富余/不足", unit: "mm²/m",  note: "实配-计算(<0红)", source: "rebar", diverging: true },
    marginXTop: { label: "X顶配筋富余/不足", unit: "mm²/m",  note: "实配-计算(<0红)", source: "rebar", diverging: true },
    marginYTop: { label: "Y顶配筋富余/不足", unit: "mm²/m",  note: "实配-计算(<0红)", source: "rebar", diverging: true },
    crack:      { label: "裂缝宽度 wmax",    unit: "mm",     note: "实配准永久",  source: "rebar" },
    wCracked:   { label: "长期开裂沉降 w",   unit: "mm",     note: "GB50010 §7.2", source: "rebar" }
  };

  var TOOL_HINTS = {
    select:      "选择模式：点选构件查看属性，拖拽筏板顶点可编辑轮廓，右键拖动平移",
    rect:        "矩形筏板：请点选第一角点 / Esc 退出",
    poly:        "多边形筏板：依次点选顶点，双击或按 Enter 闭合 / Esc 退出",
    hole:        "筏板开洞：请点选矩形洞口第一角点 / Esc 退出",
    offsetEdge:  "整边偏移：点击筏板任意边输入外挑偏移量 / Esc 退出",
    pier:        "布置柱墩：点选柱中心或任意位置放置柱墩 / Esc 退出",
    thicken:     "局部加厚区：请点选加厚区域第一角点 / Esc 退出",
    sump:        "布置集水坑：点选集水坑中心位置 / Esc 退出",
    strip:       "后浇带：请点选起点与终点 / Esc 退出",
    designStrip: "设计板带(SAFE)：请点选板带起点与终点，输入宽度后自动积分内力与配筋 / Esc 退出",
    addZone:     "手动附加筋：请框选第一角点与第二角点布置自定义附加筋区 / Esc 退出",
    kzone:       "分区基床系数：请点选区域第一角点 / Esc 退出",
    beam:        "地基梁：请点选起点与终点（自动捕捉柱中心）/ Esc 退出",
    pile:        "布置桩/锚杆：点选桩位（捕捉柱中心或网格）/ Esc 退出",
    extraPoint:  "附加点荷载：点选作用位置 / Esc 退出",
    extraLine:   "附加线荷载：请点选起点与终点 / Esc 退出",
    cut:         "剖切线：点选起点与终点，自动弹出沿线位移/反力/弯矩/配筋曲线 / Esc 退出"
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function createController() {
    var RF = global.FrameRaft;
    var host = null;
    var fnd = RF ? RF.createFoundation() : null;

    var ui = {
      activeStep: 1,
      tool: "select",
      view3d: false,
      extrude3d: false,
      showAxes: true,
      showMesh: true,
      showLoads: true,
      showLabels: true,
      showOverlay: true,
      showCellVals: false,
      showRebarPlan: false,
      showIsolines: false,
      rebarViewMode: "uniform", // "contour" | "strip" | "uniform"（三态互斥，避免时刻显示云图）
      stripDisplay: "X",        // "X" | "Y" | "X_col" | "X_mid" | "Y_col" | "Y_mid"
      stripContent: "moment",   // "moment" | "rebarCurve" | "actualRebar"（板带原位显示内容）
      stripFace: "both",        // "both" | "bot" | "top"
      uniformDir: "X",          // "X" | "Y"（均匀补强按 X/Y 向分开显示）
      uniformFace: "both",      // "bot" | "top" | "both"（顶底可一起或分开显示）
      contourMode: "smooth",    // "smooth" | "banded" | "flat"
      loadCase: "D",
      loadComboId: "",       // 第2步荷载组合预览（空串表示单工况）
      contourVar: "pk",
      comboId: "SLS",
      legendLo: null,
      legendHi: null,
      deformScale3d: 100,
      deformScaleManual: false,
      meshDisplay: "none",   // 第4步网格属性叠加："none" | "k" | "h"
      selectedCols: [],      // 第2步点选/框选的上部构件 ID 列表
      selectedMeshIds: [],   // 第4步点选/框选的网格单元 ID 列表
      boxSelect: null,       // { sx0, sy0, sx1, sy1, additive }
      newCompForm: {
        kind: "col", x: 0, y: 0, bx: 0.5, by: 0.5,
        x1: 0, y1: 0, x2: 4, y2: 0, t: 0.25,
        N: 1000, Mx: 0, My: 0, Vx: 0, Vy: 0
      },
      autoOutlineCfg: {
        mode: "concave",
        cantilever: 1.0,
        alphaFactor: 1.55,
        jogTol: 1.0,
        detectHoles: true,
        previewOn: false
      },
      cutVar: "pk",
      activeCut: null,
      activeStripId: null,
      activeAddZoneId: null,
      selected: null,        // { type, id }
      selectedPunchId: null,
      hoverWorld: null,
      snapPt: null,
      draftPts: [],
      dragVertex: null,
      panDrag: null,
      orbitDrag: null,
      cam2d: { cx: 10, cy: 10, scale: 22 },
      cam3d: { yaw: -0.65, pitch: 0.52, zoom: 1.0 },
      undoStack: [],
      redoStack: []
    };

    var canvas = null, ctx = null;
    var contourOffCanvas = null, contourOffCtx = null;
    var initialized = false;

    function shouldShowStrip(st, mode) {
      if (!st || !mode || mode === "none") { return false; }
      if (mode === "X") { return st.dir === "X"; }
      if (mode === "Y") { return st.dir === "Y"; }
      if (mode === "X_col") { return st.dir === "X" && st.kind === "column"; }
      if (mode === "X_mid") { return st.dir === "X" && st.kind === "middle"; }
      if (mode === "Y_col") { return st.dir === "Y" && st.kind === "column"; }
      if (mode === "Y_mid") { return st.dir === "Y" && st.kind === "middle"; }
      return false;
    }

    function isContourActive() {
      if (!fnd || !fnd.results || !fnd.mesh || !fnd.mesh.data) { return false; }
      if (ui.activeStep === 5) { return true; }
      if (ui.activeStep === 6) { return ui.rebarViewMode === "contour"; }
      return false;
    }

    function getAutoDeformScale() {
      var res = fnd && fnd.results;
      if (!res || !res.combos) { return 100; }
      var cb = res.combos[ui.comboId] || res.combos.SLS;
      var wArr = cb && cb.data && cb.data.wNodes;
      if (!wArr || !wArr.length) { return 100; }
      var maxW = 0;
      for (var i = 0; i < wArr.length; i++) {
        var a = Math.abs(wArr[i] || 0);
        if (a > maxW) { maxW = a; }
      }
      if (maxW < 1e-4) { return 100; }
      var raw = 1.8 / (maxW / 1000);
      var stepped = Math.round(raw / 5) * 5;
      return Math.max(10, Math.min(1000, stepped));
    }

    function getActiveLoadComboDef() {
      if (!ui.loadComboId || !RF || typeof RF.getFoundationComboDefs !== "function") { return null; }
      var defs = RF.getFoundationComboDefs(fnd);
      return defs.find(function (d) { return d.id === ui.loadComboId; }) || null;
    }

    function getSuperPointDisplayForce(sp) {
      if (!sp) { return { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0 }; }
      var cdef = getActiveLoadComboDef();
      if (cdef && RF && typeof RF.evalSuperPointCombo === "function") {
        return RF.evalSuperPointCombo(sp, cdef);
      }
      var c = (sp.cases && sp.cases[ui.loadCase]) || null;
      return c ? { N: Number(c.N) || 0, Mx: Number(c.Mx) || 0, My: Number(c.My) || 0, Vx: Number(c.Vx) || 0, Vy: Number(c.Vy) || 0 }
        : { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0 };
    }

    function isSuperPointModified(sp) {
      if (!sp || !sp.modifiedCases) { return false; }
      var cdef = getActiveLoadComboDef();
      if (cdef) {
        return (cdef.terms || []).some(function (tm) { return tm.caseId !== "BUOY" && !!sp.modifiedCases[tm.caseId]; });
      }
      return !!sp.modifiedCases[ui.loadCase];
    }

    function getMeshDisplayRange() {
      var md = fnd && fnd.mesh && fnd.mesh.data;
      if (!md || !md.elems || !md.elems.length || ui.meshDisplay === "none") { return null; }
      var lo = Infinity, hi = -Infinity;
      for (var i = 0; i < md.elems.length; i++) {
        var el = md.elems[i];
        var v = ui.meshDisplay === "k" ? Number(el.k || 0) : Math.round(Number(el.h || 0) * 1000);
        if (v < lo) { lo = v; }
        if (v > hi) { hi = v; }
      }
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      return { lo: lo, hi: hi };
    }

    function hitTestMeshElem(wx, wy) {
      var md = fnd && fnd.mesh && fnd.mesh.data;
      if (!md || !md.elems || !md.elems.length) { return -1; }
      var nodeMapH = null;
      for (var i = 0; i < md.elems.length; i++) {
        var el = md.elems[i];
        if (Math.abs(wx - el.cx) <= (el.dx || 1) * 0.55 && Math.abs(wy - el.cy) <= (el.dy || 1) * 0.55) {
          if (!md.unstructured) { return i; }
          if (!nodeMapH) {
            nodeMapH = {};
            md.nodes.forEach(function (nd) { nodeMapH[nd.id] = nd; });
          }
          var ePts = el.nodes.map(function (nid) { var nd = nodeMapH[nid]; return nd ? [nd.x, nd.y] : [0, 0]; });
          if (RF.pointInPoly(wx, wy, ePts, true)) { return i; }
        }
      }
      return -1;
    }

    function hitTestSuperPoint(sx, sy, wx, wy) {
      var pts = (fnd.loads && fnd.loads.superPoints) || [];
      for (var i = pts.length - 1; i >= 0; i--) {
        var sp = pts[i];
        if (sp.kind === "wall" && sp.x1 != null && sp.x2 != null) {
          var a = w2s(sp.x1, sp.y1), b = w2s(sp.x2, sp.y2);
          var dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
          var t = Math.max(0, Math.min(1, ((sx - a[0]) * dx + (sy - a[1]) * dy) / l2));
          var d = Math.hypot(sx - (a[0] + t * dx), sy - (a[1] + t * dy));
          var halfW = Math.max(8, (sp.t || 0.25) * ui.cam2d.scale * 0.5 + 4);
          if (d <= halfW) { return sp; }
        }
        var cp = w2s(sp.x, sp.y);
        var rad = Math.max(12, Math.max(sp.bx || 0.5, sp.by || 0.5) * ui.cam2d.scale * 0.5 + 4);
        if (Math.hypot(cp[0] - sx, cp[1] - sy) <= rad) { return sp; }
      }
      return null;
    }

    function setRebarViewMode(mode) {
      if (mode !== "contour" && mode !== "strip" && mode !== "uniform") { return; }
      ui.rebarViewMode = mode;
      ui.showRebarPlan = (mode === "uniform");
      if (mode === "strip") {
        if (!ui.stripDisplay || ui.stripDisplay === "none") { ui.stripDisplay = "X"; }
        if ((!fnd.strips || !fnd.strips.length) && fnd.rafts && fnd.rafts.length && RF) {
          RF.autoGenerateStrips(fnd, { keepCustom: true });
        }
        if (fnd.results && fnd.results.rebar && fnd.results.rebar.strips && !ui.activeStripId) {
          var firstVis = fnd.results.rebar.strips.find(function (s) { return shouldShowStrip(s, ui.stripDisplay); });
          if (firstVis) { ui.activeStripId = firstVis.id; }
        }
      } else {
        if (mode !== "contour") {
          ui.legendLo = null; ui.legendHi = null;
        }
      }
      refreshAll();
      if (mode === "strip" && (ui.activeStripId || ui.activeCut)) { drawCutPopup(); }
      else if (!ui.activeCut && $("raftCutPopup")) { $("raftCutPopup").classList.add("hidden"); }
    }

    function formatValShort(v) {
      if (!isFinite(v)) { return "0"; }
      var a = Math.abs(v);
      if (a >= 100) { return String(Math.round(v)); }
      if (a >= 10) { return v.toFixed(1).replace(/\.0$/, ""); }
      if (a >= 1) { return v.toFixed(1); }
      return v.toFixed(2);
    }

    function drawPillLabel(text, x, y, fg, bg, font, align) {
      ctx.save();
      ctx.font = font || "600 10px sans-serif";
      var tw = ctx.measureText(text).width;
      var padX = 3, h = 13;
      var bx = x;
      if (align === "center") { bx = x - tw * 0.5 - padX; }
      else if (align === "right") { bx = x - tw - padX * 2; }
      else { bx = x - padX; }
      var by = y - h * 0.5;
      ctx.fillStyle = bg;
      ctx.fillRect(bx, by, tw + padX * 2, h);
      ctx.fillStyle = fg;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(text, bx + padX, y + 0.5);
      ctx.restore();
    }

    function buildRebarModeSegHTML(extraCls) {
      var m = ui.rebarViewMode || "uniform";
      return '<div class="raft-mode-seg' + (extraCls ? " " + extraCls : "") + '" role="group" aria-label="配筋显示模式">' +
        '<button type="button" class="' + (m === "contour" ? "active" : "") + '" data-rmode="contour" title="仅显示配筋/富余/裂缝计算云图与色标">云图</button>' +
        '<button type="button" class="' + (m === "strip" ? "active" : "") + '" data-rmode="strip" title="仅显示 SAFE 设计板带及其原位弯矩/配筋曲线或实配钢筋">板带</button>' +
        '<button type="button" class="' + (m === "uniform" ? "active" : "") + '" data-rmode="uniform" title="仅显示双层双向均匀通长配筋与局部附加补强钢筋">均匀补强</button>' +
      '</div>';
    }

    function pushUndo() {
      if (!fnd || !RF) { return; }
      ui.undoStack.push(JSON.stringify(RF.serializeFoundation(fnd)));
      if (ui.undoStack.length > 40) { ui.undoStack.shift(); }
      ui.redoStack = [];
    }

    function undo() {
      if (!ui.undoStack.length || !RF) { return; }
      ui.redoStack.push(JSON.stringify(RF.serializeFoundation(fnd)));
      var prev = JSON.parse(ui.undoStack.pop());
      fnd = RF.createFoundation(prev);
      ui.selected = null;
      refreshAll();
    }

    function redo() {
      if (!ui.redoStack.length || !RF) { return; }
      ui.undoStack.push(JSON.stringify(RF.serializeFoundation(fnd)));
      var nxt = JSON.parse(ui.redoStack.pop());
      fnd = RF.createFoundation(nxt);
      ui.selected = null;
      refreshAll();
    }

    /* ---------- 颜色映射（与结果页 render3d.js jet 彩虹色带严格一致） ---------- */
    function clamp01(t) { return t < 0 ? 0 : (t > 1 ? 1 : t); }
    function jetColor(t) {
      t = clamp01(t);
      var r = Math.round(clamp01(1.5 - Math.abs(4 * t - 3)) * 255);
      var g = Math.round(clamp01(1.5 - Math.abs(4 * t - 2)) * 255);
      var b = Math.round(clamp01(1.5 - Math.abs(4 * t - 1)) * 255);
      return "rgb(" + r + "," + g + "," + b + ")";
    }
    function shadeHex(rgbArr, k) {
      var r = Math.max(0, Math.min(255, Math.round(rgbArr[0] * k)));
      var g = Math.max(0, Math.min(255, Math.round(rgbArr[1] * k)));
      var b = Math.max(0, Math.min(255, Math.round(rgbArr[2] * k)));
      return "rgb(" + r + "," + g + "," + b + ")";
    }
    function jetRGB(t) {
      t = clamp01(t);
      return [
        Math.round(clamp01(1.5 - Math.abs(4 * t - 3)) * 255),
        Math.round(clamp01(1.5 - Math.abs(4 * t - 2)) * 255),
        Math.round(clamp01(1.5 - Math.abs(4 * t - 1)) * 255)
      ];
    }
    function marginRGB(val, lo, hi) {
      if (val < -1e-3) {
        var frac = clamp01(Math.abs(val) / Math.max(50, Math.abs(lo)));
        return [
          220 + Math.round(35 * frac),
          Math.round(110 * (1 - frac)),
          Math.round(90 * (1 - frac))
        ];
      }
      var fracP = clamp01(val / Math.max(50, Math.abs(hi)));
      return [
        Math.round(30 + 35 * (1 - fracP)),
        165 + Math.round(45 * (1 - fracP)),
        110 + Math.round(115 * fracP)
      ];
    }
    function marginColor(val, lo, hi) {
      var c = marginRGB(val, lo, hi);
      return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")";
    }

    /* ---------- 坐标变换与捕捉 ---------- */
    function w2s(wx, wy) {
      if (!canvas) { return [0, 0]; }
      var cw = canvas.clientWidth || 800, ch = canvas.clientHeight || 600;
      return [
        cw * 0.5 + (wx - ui.cam2d.cx) * ui.cam2d.scale,
        ch * 0.5 - (wy - ui.cam2d.cy) * ui.cam2d.scale
      ];
    }

    function s2w(sx, sy) {
      if (!canvas) { return [0, 0]; }
      var cw = canvas.clientWidth || 800, ch = canvas.clientHeight || 600;
      return [
        ui.cam2d.cx + (sx - cw * 0.5) / ui.cam2d.scale,
        ui.cam2d.cy - (sy - ch * 0.5) / ui.cam2d.scale
      ];
    }

    function project3d(wx, wy, wz) {
      var cw = (canvas && canvas.clientWidth) || 800;
      var ch = (canvas && canvas.clientHeight) || 600;
      var x = wx - ui.cam2d.cx, y = wy - ui.cam2d.cy, z = wz;
      var cy = Math.cos(ui.cam3d.yaw), sy = Math.sin(ui.cam3d.yaw);
      var cp = Math.cos(ui.cam3d.pitch), sp = Math.sin(ui.cam3d.pitch);
      var x1 = x * cy - y * sy;
      var y1 = x * sy + y * cy;
      var y2 = y1 * cp - z * sp;
      var z2 = y1 * sp + z * cp;
      var sc = ui.cam2d.scale * 0.85 * ui.cam3d.zoom;
      return [cw * 0.5 + x1 * sc, ch * 0.54 - z2 * sc, y2];
    }

    function fitView() {
      var pts = [];
      (fnd.rafts || []).forEach(function (r) { pts = pts.concat(r.pts || []); });
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) { pts.push([sp.x, sp.y]); });
      if (!pts.length) {
        ui.cam2d = { cx: 10, cy: 10, scale: 22 };
        draw();
        return;
      }
      var bb = RF.polyBBox(pts);
      var cw = (canvas && canvas.clientWidth) || 800;
      var ch = (canvas && canvas.clientHeight) || 600;
      var spanX = Math.max(4, bb.w + 4);
      var spanY = Math.max(4, bb.h + 4);
      ui.cam2d.cx = 0.5 * (bb.minX + bb.maxX);
      ui.cam2d.cy = 0.5 * (bb.minY + bb.maxY);
      ui.cam2d.scale = Math.max(4, Math.min(120, Math.min((cw - 120) / spanX, (ch - 120) / spanY)));
      draw();
    }

    function snapWorld(wx, wy) {
      var tolW = 14 / Math.max(1, ui.cam2d.scale);
      var best = null, bestD = tolW;
      function tryPt(x, y, tag) {
        var d = Math.hypot(x - wx, y - wy);
        if (d < bestD) { bestD = d; best = { x: x, y: y, tag: tag }; }
      }
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) { tryPt(sp.x, sp.y, "柱心 " + sp.id); });
      (fnd.rafts || []).forEach(function (r) {
        var pts = r.pts || [];
        for (var i = 0; i < pts.length; i++) {
          tryPt(pts[i][0], pts[i][1], "顶点");
          var b = pts[(i + 1) % pts.length];
          tryPt(0.5 * (pts[i][0] + b[0]), 0.5 * (pts[i][1] + b[1]), "边中点");
        }
      });
      if (best) { return best; }
      // 0.5m 网格捕捉
      var gx = Math.round(wx * 2) / 2, gy = Math.round(wy * 2) / 2;
      if (Math.hypot(gx - wx, gy - wy) < tolW * 0.6) {
        return { x: gx, y: gy, tag: "网格" };
      }
      return { x: Math.round(wx * 100) / 100, y: Math.round(wy * 100) / 100, tag: "" };
    }

    /* ---------- 步骤状态与切换 ---------- */
    function getStepStatus(stepId) {
      if (stepId === ui.activeStep) { return { cls: "active", icon: "●" }; }
      if (stepId === 4 && fnd.checks && fnd.checks.nErr > 0) { return { cls: "st-err", icon: "✗" }; }
      if (fnd.stepState && fnd.stepState.dirtyFrom != null && stepId >= fnd.stepState.dirtyFrom) {
        return { cls: "st-dirty", icon: "!" };
      }
      if (fnd.stepState && fnd.stepState.completed && fnd.stepState.completed[stepId]) {
        return { cls: "st-done", icon: "✓" };
      }
      return { cls: "", icon: "○" };
    }

    function setStep(stepId) {
      ui.activeStep = Math.max(1, Math.min(6, stepId));
      if (fnd.stepState) { fnd.stepState.activeStep = ui.activeStep; }
      ui.draftPts = [];
      ui.tool = "select";
      if (ui.activeStep === 5) {
        if (!CONTOUR_META[ui.contourVar] || CONTOUR_META[ui.contourVar].source !== "combo") {
          ui.contourVar = "pk";
        }
      } else if (ui.activeStep === 6) {
        if (!CONTOUR_META[ui.contourVar] || CONTOUR_META[ui.contourVar].source !== "rebar") {
          ui.contourVar = "asXBot";
        }
      }
      refreshAll();
    }

    function setTool(t) {
      ui.tool = t || "select";
      ui.draftPts = [];
      renderRibbonDynamic();
      updateStatusBar();
      draw();
    }

    /* ---------- 顶部工具条动态命令组渲染 ---------- */
    function renderRibbonDynamic() {
      var box = $("raftRibDynamic");
      if (!box) { return; }
      var s = ui.activeStep;
      var html = [];
      function btn(id, label, toolName, tip, isPri) {
        var cls = "rbtn" + (toolName && ui.tool === toolName ? " active" : "") + (isPri ? " primary" : "");
        return '<button type="button" class="' + cls + '" data-raft-act="' + id + '" title="' + esc(tip || label) + '">' + label + '</button>';
      }

      if (s === 1) {
        html.push('<span class="raft-rib-label">土类快捷查表：</span>');
        html.push('<select id="raft-rib-soil" class="rib-select" title="选择土类预设并自动填充承载力修正参数与基床系数">');
        Object.keys(RF.SOIL_PRESETS).forEach(function (k) {
          var pr = RF.SOIL_PRESETS[k];
          html.push('<option value="' + esc(k) + '"' + (fnd.params.soilType === k ? " selected" : "") + '>' + esc(pr.label) + ' (k=' + pr.k + ')</option>');
        });
        html.push('</select>');
      } else if (s === 2) {
        html.push(btn("extractSuper", "⬇ 读取上部荷载", null, "从上部结构计算结果一键提取底层柱/墙反力", true));
        html.push('<select id="raft-rib-newcomp" class="rib-select" title="新建上部柱或墙构件并在图上放置">' +
          '<option value=""' + (ui.tool !== "addCol" && ui.tool !== "addWall" ? " selected" : "") + '>＋ 新建构件…</option>' +
          '<option value="addCol"' + (ui.tool === "addCol" ? " selected" : "") + '>▣ 新建柱 (点选放置)</option>' +
          '<option value="addWall"' + (ui.tool === "addWall" ? " selected" : "") + '>▬ 新建墙 (两点绘制)</option>' +
        '</select>');
        html.push(btn("tool:extraPoint", "● 附加点荷载", "extraPoint", "在筏板上点击添加附加集中力"));
        html.push(btn("tool:extraLine", "━ 附加线荷载", "extraLine", "两点绘制附加墙下/设备线荷载"));
        html.push(btn("addExtraArea", "▣ 附加面荷载", null, "为整板或区域添加附加面荷载"));
        html.push('<span class="rib-sep"></span>');
        var caseOpts = ["D", "L", "Wx", "Wy", "Ex", "Ey"];
        var caseSeen = {};
        caseOpts.forEach(function (c) { caseSeen[c] = true; });
        ((fnd.loads && fnd.loads.superPoints) || []).forEach(function (sp) {
          Object.keys(sp.cases || {}).forEach(function (c) {
            if (!caseSeen[c]) { caseSeen[c] = true; caseOpts.push(c); }
          });
        });
        ((fnd.loads && fnd.loads.extra) || []).forEach(function (ex) {
          if (ex && ex.caseId && !caseSeen[ex.caseId]) { caseSeen[ex.caseId] = true; caseOpts.push(ex.caseId); }
        });
        if (!caseSeen[ui.loadCase]) { ui.loadCase = caseOpts[0] || "D"; }
        html.push('<select id="raft-rib-case" class="rib-select" title="切换当前查看与编辑的单个工况">');
        caseOpts.forEach(function (c) {
          html.push('<option value="' + esc(c) + '"' + (ui.loadCase === c ? " selected" : "") + '>工况 ' + esc(c) + '</option>');
        });
        html.push('</select>');
        var fndCombos = (RF && typeof RF.getFoundationComboDefs === "function") ? RF.getFoundationComboDefs(fnd) : [];
        html.push('<select id="raft-rib-loadcombo" class="rib-select" title="切换基础计算荷载组合预览（涵盖所有基础计算组合）">');
        html.push('<option value=""' + (!ui.loadComboId ? " selected" : "") + '>组合: 单工况(' + esc(ui.loadCase) + ')</option>');
        fndCombos.forEach(function (cb) {
          html.push('<option value="' + esc(cb.id) + '"' + (ui.loadComboId === cb.id ? " selected" : "") + '>' + esc(cb.name) + '</option>');
        });
        html.push('</select>');
      } else if (s === 3) {
        html.push(btn("autoOutline", "⬚ 自动外包", null, "沿底层柱/墙自动外包生成筏板轮廓", true));
        html.push(btn("importDXF", "📥 导入DXF", null, "从 CAD DXF 文件导入筏板轮廓与板洞（自动识别 mm/m）"));
        html.push(btn("tool:rect", "▭ 矩形", "rect", "两点绘制矩形筏板"));
        html.push(btn("tool:poly", "⬠ 多边形", "poly", "逐点绘制多边形筏板（双击/Enter闭合）"));
        html.push(btn("tool:hole", "⊡ 开洞", "hole", "两点绘制电梯井/板洞"));
        html.push(btn("tool:offsetEdge", "⇔ 整边偏移", "offsetEdge", "点击筏板某条边修改外挑长度"));
        html.push('<span class="rib-sep"></span>');
        html.push(btn("tool:pier", "▣ 柱墩", "pier", "点击柱中心布置柱墩"));
        html.push(btn("batchPier", "⊞ 批量柱墩", null, "为全部柱一键布置柱墩"));
        html.push(btn("tool:thicken", "▤ 加厚区", "thicken", "两点绘制局部加厚/下沉区"));
        html.push(btn("tool:sump", "⌷ 集水坑", "sump", "点选放置集水坑"));
        html.push(btn("tool:strip", "┆ 后浇带", "strip", "两点绘制后浇带"));
        html.push(btn("tool:kzone", "▦ 分区k", "kzone", "两点绘制区域基床系数覆写区"));
        html.push(btn("tool:beam", "━ 地基梁", "beam", "沿轴线/柱间布置地基梁"));
        html.push(btn("tool:pile", "◎ 布桩", "pile", "点选布置桩或抗浮锚杆"));
      } else if (s === 4) {
        html.push(btn("genMesh", "▦ 划分网格", null, "按目标尺寸划分筏板有限元网格（强制柱底点为节点）", true));
        html.push(btn("runCheck", "✔ 模型检查", null, "执行筏板几何、荷载与构造规则检查"));
        html.push('<span class="rib-sep"></span>');
        html.push('<button type="button" class="rbtn toggle' + (ui.meshDisplay === "k" ? " on" : "") + '" data-raft-act="toggleMeshK" title="按单元基床系数 k 着色并在网格内标注数值">🎨 显示k</button>');
        html.push('<button type="button" class="rbtn toggle' + (ui.meshDisplay === "h" ? " on" : "") + '" data-raft-act="toggleMeshH" title="按单元板厚 h (mm) 着色并在网格内标注数值">📏 显示板厚</button>');
      } else if (s === 5) {
        html.push(btn("solveRaft", "⚡ 计算", null, "调用 3D Mindlin 壳+Winkler 弹簧求解器计算全组合", true));
        if (!CONTOUR_META[ui.contourVar] || CONTOUR_META[ui.contourVar].source !== "combo") {
          ui.contourVar = "pk";
        }
        html.push('<select id="raft-rib-contour" class="rib-select" title="切换结果云图显示物理量">');
        ["w", "pk", "kEff", "mx", "my", "qx", "qy", "mxStarBot", "myStarBot", "mxStarTop", "myStarTop"].forEach(function (k) {
          html.push('<option value="' + esc(k) + '"' + (ui.contourVar === k ? " selected" : "") + '>' + esc(CONTOUR_META[k].label) + '</option>');
        });
        html.push('</select>');
        var combos = (fnd.results && fnd.results.combos) || { SLS: { name: "标准组合" }, QP: { name: "准永久组合" }, ULS: { name: "基本组合" }, ENV_ULS: { name: "基本包络" } };
        var comboIds = Object.keys(combos);
        if (!combos[ui.comboId]) { ui.comboId = combos.SLS ? "SLS" : (comboIds[0] || "SLS"); }
        html.push('<select id="raft-rib-combo" class="rib-select" title="切换荷载组合">');
        comboIds.forEach(function (cid) {
          html.push('<option value="' + esc(cid) + '"' + (ui.comboId === cid ? " selected" : "") + '>' + esc(combos[cid].name) + '</option>');
        });
        html.push('</select>');
        html.push('<select id="raft-rib-cmode" class="rib-select" title="云图渲染插值方式（平滑插值 / 分段等值色带 / 原始单元色块）">' +
          '<option value="smooth"' + (ui.contourMode === "smooth" ? " selected" : "") + '>平滑云图</option>' +
          '<option value="banded"' + (ui.contourMode === "banded" ? " selected" : "") + '>等值色带</option>' +
          '<option value="flat"' + (ui.contourMode === "flat" ? " selected" : "") + '>单元色块</option>' +
        '</select>');
        html.push(btn("tool:cut", "✂ 剖切线", "cut", "画一条剖切线查看沿线沉降/反力/弯矩/配筋曲线"));
        html.push('<button type="button" class="rbtn toggle' + (ui.showCellVals ? " on" : "") + '" data-raft-act="toggleCellVals" title="在每个网格单元中心显示数值（对标 YJK）">🔢 网格数值</button>');
        html.push('<button type="button" class="rbtn toggle' + (ui.showIsolines ? " on" : "") + '" data-raft-act="toggleIsolines" title="叠加等值线与线上数值标注">〰 等值线</button>');
        html.push('<button type="button" class="rbtn toggle' + (ui.showOverlay ? " on" : "") + '" data-raft-act="toggleOverlay" title="叠加超限区与柱冲切利用比">⚑ 验算叠加</button>');
        html.push(btn("exportPNG", "📷 导出PNG", null, "导出当前结果云图为 PNG 图片"));
      } else if (s === 6) {
        if (!CONTOUR_META[ui.contourVar] || CONTOUR_META[ui.contourVar].source !== "rebar") {
          ui.contourVar = "asXBot";
        }
        var rm = ui.rebarViewMode || "uniform";
        html.push(buildRebarModeSegHTML(""));
        html.push('<span class="rib-sep"></span>');
        if (rm === "contour") {
          html.push('<select id="raft-rib-rebarvar" class="rib-select" title="切换配筋、富余差值、裂缝或长期开裂沉降云图">');
          ["asXBot", "asYBot", "asXTop", "asYTop", "marginXBot", "marginYBot", "marginXTop", "marginYTop", "crack", "wCracked"].forEach(function (k) {
            html.push('<option value="' + esc(k) + '"' + (ui.contourVar === k ? " selected" : "") + '>' + esc(CONTOUR_META[k].label) + '</option>');
          });
          html.push('</select>');
          html.push('<select id="raft-rib-cmode" class="rib-select" title="云图渲染插值方式（平滑插值 / 分段等值色带 / 原始单元色块）">' +
            '<option value="smooth"' + (ui.contourMode === "smooth" ? " selected" : "") + '>平滑云图</option>' +
            '<option value="banded"' + (ui.contourMode === "banded" ? " selected" : "") + '>等值色带</option>' +
            '<option value="flat"' + (ui.contourMode === "flat" ? " selected" : "") + '>单元色块</option>' +
          '</select>');
          html.push('<button type="button" class="rbtn toggle' + (ui.showCellVals ? " on" : "") + '" data-raft-act="toggleCellVals" title="在每个网格单元内直接标注当前云图对应的数值（与云图物理量一致）">🔢 网格配筋</button>');
          html.push('<button type="button" class="rbtn toggle' + (ui.showIsolines ? " on" : "") + '" data-raft-act="toggleIsolines" title="叠加等值线与线上数值标注">〰 等值线</button>');
        } else if (rm === "strip") {
          if (!ui.stripDisplay || ui.stripDisplay === "none") { ui.stripDisplay = "X"; }
          html.push('<select id="raft-rib-strip" class="rib-select" title="选择要显示的 SAFE 设计板带方向与类型">' +
            '<option value="X"' + (ui.stripDisplay === "X" ? " selected" : "") + '>▤ X向全部</option>' +
            '<option value="Y"' + (ui.stripDisplay === "Y" ? " selected" : "") + '>▤ Y向全部</option>' +
            '<option value="X_col"' + (ui.stripDisplay === "X_col" ? " selected" : "") + '>▤ X柱上</option>' +
            '<option value="X_mid"' + (ui.stripDisplay === "X_mid" ? " selected" : "") + '>▤ X跨中</option>' +
            '<option value="Y_col"' + (ui.stripDisplay === "Y_col" ? " selected" : "") + '>▤ Y柱上</option>' +
            '<option value="Y_mid"' + (ui.stripDisplay === "Y_mid" ? " selected" : "") + '>▤ Y跨中</option>' +
          '</select>');
          html.push('<select id="raft-rib-stripcontent" class="rib-select" title="板带原位显示内容：弯矩曲线 / 配筋曲线 / 实配钢筋">' +
            '<option value="moment"' + (ui.stripContent === "moment" ? " selected" : "") + '>原位: 弯矩曲线</option>' +
            '<option value="rebarCurve"' + (ui.stripContent === "rebarCurve" ? " selected" : "") + '>原位: 配筋曲线</option>' +
            '<option value="actualRebar"' + (ui.stripContent === "actualRebar" ? " selected" : "") + '>原位: 实配钢筋(通长/附加)</option>' +
          '</select>');
          html.push('<select id="raft-rib-stripface" class="rib-select" title="板带显示面：底+顶 / 仅板底 / 仅板顶">' +
            '<option value="both"' + (ui.stripFace === "both" ? " selected" : "") + '>底+顶</option>' +
            '<option value="bot"' + (ui.stripFace === "bot" ? " selected" : "") + '>仅板底</option>' +
            '<option value="top"' + (ui.stripFace === "top" ? " selected" : "") + '>仅板顶</option>' +
          '</select>');
          html.push(btn("autoStrips", "▤ 自动板带", null, "按柱列自动划分 SAFE 柱上板带与跨中板带并积分配筋", true));
          html.push(btn("tool:designStrip", "✎ 画板带", "designStrip", "手动两点绘制自定义设计板带"));
        } else {
          html.push('<select id="raft-rib-udir" class="rib-select" title="切换显示 X向 / Y向 均匀通长配筋与局部附加筋">' +
            '<option value="X"' + (ui.uniformDir === "X" ? " selected" : "") + '>▤ X向</option>' +
            '<option value="Y"' + (ui.uniformDir === "Y" ? " selected" : "") + '>▤ Y向</option>' +
          '</select>');
          html.push('<select id="raft-rib-uface" class="rib-select" title="切换显示 底+顶 / 仅板底 / 仅板顶">' +
            '<option value="both"' + (ui.uniformFace === "both" ? " selected" : "") + '>底+顶</option>' +
            '<option value="bot"' + (ui.uniformFace === "bot" ? " selected" : "") + '>仅板底</option>' +
            '<option value="top"' + (ui.uniformFace === "top" ? " selected" : "") + '>仅板顶</option>' +
          '</select>');
          html.push(btn("tool:addZone", "➕ 手动附加筋", "addZone", "两点框选添加自定义附加筋分区", true));
        }
        html.push(btn("tool:cut", "✂ 剖切配筋", "cut", "画剖切线查看沿线所需 As 与实配 As 包络"));
        html.push('<span class="rib-sep"></span>');
        html.push(btn("exportDXF", "📐 DXF", null, "导出分层 AutoCAD DXF 筏板施工图（mm单位）"));
        html.push(btn("exportSVG", "🖼 SVG", null, "导出筏板平面配筋图 SVG"));
        html.push(btn("exportCSV", "📊 CSV", null, "导出配筋明细、板带设计与钢筋用量统计表 (CSV/Excel)"));
        html.push(btn("calcBrief", "📄 简算书", null, "打开简洁版筏板计算书"));
        html.push(btn("calcDetail", "📑 详算书", null, "打开详细版逐项公式计算书"));
      }

      box.innerHTML = html.join("");
      syncFixedRibbonState();
      if (typeof global.__updateRibbonOverflowUI === "function") {
        global.__updateRibbonOverflowUI();
      }
    }

    function syncFixedRibbonState() {
      var bar = $("raftRibFixed");
      if (!bar) { return; }
      var btns = bar.querySelectorAll("[data-raft-fixed]");
      for (var i = 0; i < btns.length; i++) {
        var act = btns[i].getAttribute("data-raft-fixed");
        if (act === "view3d") { btns[i].classList.toggle("on", ui.view3d); }
        if (act === "extrude3d") { btns[i].classList.toggle("on", ui.view3d && ui.extrude3d); }
        if (act === "axes") { btns[i].classList.toggle("on", ui.showAxes); }
        if (act === "mesh") { btns[i].classList.toggle("on", ui.showMesh); }
        if (act === "loads") { btns[i].classList.toggle("on", ui.showLoads); }
        if (act === "labels") { btns[i].classList.toggle("on", ui.showLabels); }
      }
    }

    /* ---------- 左侧面板 6 步骤内容渲染 ---------- */
    function renderLeftPanel() {
      var stepper = $("raftStepper");
      if (stepper) {
        stepper.innerHTML = STEPS.map(function (st) {
          var stInfo = getStepStatus(st.id);
          return '<button type="button" class="raft-step-btn ' + stInfo.cls + '" data-rstep="' + st.id + '">' +
            '<span>' + st.short + '</span><span class="rs-badge">' + stInfo.icon + '</span></button>';
        }).join("");
      }
      var body = $("raftStepBody");
      if (!body) { return; }
      var s = ui.activeStep;
      if (s === 1) { body.innerHTML = buildStep1HTML(); }
      else if (s === 2) { body.innerHTML = buildStep2HTML(); }
      else if (s === 3) { body.innerHTML = buildStep3HTML(); }
      else if (s === 4) { body.innerHTML = buildStep4HTML(); }
      else if (s === 5) { body.innerHTML = buildStep5HTML(); }
      else if (s === 6) { body.innerHTML = buildStep6HTML(); }

      var prevBtn = $("raftBtnPrev"), nextBtn = $("raftBtnNext");
      if (prevBtn) { prevBtn.disabled = (s <= 1); }
      if (nextBtn) { nextBtn.disabled = (s >= 6); }
    }

    function buildStep1HTML() {
      var p = fnd.params;
      var faInfo = RF.computeBearingCapacity(p);
      p.fa = faInfo.fa;
      var concOpts = Object.keys(RF.CONC).map(function (c) {
        return '<option value="' + c + '"' + (p.conc === c ? " selected" : "") + '>' + c + '</option>';
      }).join("");
      var rebOpts = Object.keys(RF.REBAR).map(function (r) {
        return '<option value="' + r + '"' + (p.rebar === r ? " selected" : "") + '>' + r + '</option>';
      }).join("");
      return '' +
        '<div class="raft-card"><div class="raft-card-ttl">1. 材料与标高</div><div class="raft-form-grid">' +
          '<label>混凝土等级</label><select data-rp="conc">' + concOpts + '</select><span class="rf-unit"></span>' +
          '<label>钢筋级别</label><select data-rp="rebar">' + rebOpts + '</select><span class="rf-unit"></span>' +
          '<label>底/顶保护层</label><input type="number" data-rp="coverBottom" value="' + p.coverBottom + '" step="5"/><span class="rf-unit">mm</span>' +
          '<label>顶面保护层</label><input type="number" data-rp="coverTop" value="' + p.coverTop + '" step="5"/><span class="rf-unit">mm</span>' +
          '<label>基础埋深 d</label><input type="number" data-rp="embedDepth" value="' + p.embedDepth + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>筏板底标高</label><input type="number" data-rp="zBottom" value="' + p.zBottom + '" step="0.1"/><span class="rf-unit">m</span>' +
        '</div></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">2. 地质与承载力修正 (GB 50007)</div><div class="raft-form-grid">' +
          '<label>承载力 fak</label><input type="number" data-rp="fak" value="' + p.fak + '" step="10"/><span class="rf-unit">kPa</span>' +
          '<label>宽度修正 ηb</label><input type="number" data-rp="etaB" value="' + p.etaB + '" step="0.1"/><span class="rf-unit">—</span>' +
          '<label>深度修正 ηd</label><input type="number" data-rp="etaD" value="' + p.etaD + '" step="0.1"/><span class="rf-unit">—</span>' +
          '<label>底面下重度 γ</label><input type="number" data-rp="gamma" value="' + p.gamma + '" step="0.5"/><span class="rf-unit">kN/m³</span>' +
          '<label>底面上 γm</label><input type="number" data-rp="gammaM" value="' + p.gammaM + '" step="0.5"/><span class="rf-unit">kN/m³</span>' +
          '<label>修正宽度 b</label><input type="number" data-rp="bRef" value="' + p.bRef + '" step="0.5"/><span class="rf-unit">m</span>' +
          '<label>基床系数 k</label><input type="number" data-rp="k" value="' + p.k + '" step="1000"/><span class="rf-unit">kN/m³</span>' +
          '<label>压缩模量 Es</label><input type="number" data-rp="Es" value="' + (p.Es || 10) + '" step="1"/><span class="rf-unit">MPa</span>' +
          '<label>压缩层深度 zn</label><input type="number" data-rp="znDepth" value="' + (p.znDepth || 15) + '" step="1"/><span class="rf-unit">m</span>' +
        '</div><div class="raft-formula-box">' + esc(faInfo.formula) + '</div></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">3. 地下水位、覆土与组合</div><div class="raft-form-grid">' +
          '<label>抗浮水位标高</label><input type="number" data-rp="waterLevel" value="' + p.waterLevel + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>抗浮系数 Kw</label><input type="number" data-rp="kwMin" value="' + p.kwMin + '" step="0.05"/><span class="rf-unit">—</span>' +
          '<label>覆土/面层荷载</label><input type="number" data-rp="overburden" value="' + p.overburden + '" step="1"/><span class="rf-unit">kPa</span>' +
          '<label>裂缝限值</label><input type="number" data-rp="crackLimit" value="' + p.crackLimit + '" step="0.05"/><span class="rf-unit">mm</span>' +
        '</div>' +
        '<div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;font-size:11.5px">' +
          '<label><input type="checkbox" data-rpb="includeSelfWeight"' + (p.includeSelfWeight ? " checked" : "") + '/> 自动计入底板自重 (25 kN/m³)</label>' +
          '<label><input type="checkbox" data-rpb="includeBuoyancy"' + (p.includeBuoyancy ? " checked" : "") + '/> 计入水浮力工况 (含抗浮反向受弯包络)</label>' +
        '</div></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">4. 高级力学与非线性选项 (SAFE/YJK)</div>' +
        '<div style="display:flex;flex-direction:column;gap:4px;font-size:11.5px">' +
          '<label><input type="checkbox" data-rpb="noTensionSoil"' + (p.noTensionSoil ? " checked" : "") + '/> 基底只压不拉（受拉区土弹簧脱空迭代）</label>' +
          '<label><input type="checkbox" data-rpb="colRigidZone"' + (p.colRigidZone ? " checked" : "") + '/> 柱/墙下刚域与面分布荷载 (SAFE Stiff)</label>' +
          '<label><input type="checkbox" data-rpb="varSubgradeK"' + (p.varSubgradeK ? " checked" : "") + '/> 分层总和法沉降试算（变基床系数 k）</label>' +
          '<label><input type="checkbox" data-rpb="considerSuperStiff"' + (p.considerSuperStiff ? " checked" : "") + '/> 考虑上部结构刚度共同作用</label>' +
        '</div></div>';
    }

    function buildStep2HTML() {
      var pts = (fnd.loads && fnd.loads.superPoints) || [];
      var activePts = pts.filter(function (sp) { return !sp.deleted; });
      var delCnt = pts.length - activePts.length;
      var modCnt = pts.filter(function (sp) { return sp.modifiedCases && Object.keys(sp.modifiedCases).length > 0; }).length;
      var cdef = getActiveLoadComboDef();
      var dispTitle = cdef ? cdef.name : ("工况 " + ui.loadCase);
      var sumNDisp = 0;
      activePts.forEach(function (sp) { sumNDisp += getSuperPointDisplayForce(sp).N; });
      sumNDisp = Math.round(sumNDisp * 100) / 100;

      // 选中构件编辑卡（支持单选与框选批量编辑）
      var selCardHtml = "";
      var selIds = (ui.selectedCols || []).filter(function (id) { return pts.some(function (p) { return p.id === id; }); });
      if (selIds.length === 1) {
        var spSel = pts.find(function (p) { return p.id === selIds[0]; });
        if (spSel) {
          var fc = (spSel.cases && spSel.cases[ui.loadCase]) || { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0 };
          var isModCase = !!(spSel.modifiedCases && spSel.modifiedCases[ui.loadCase]);
          var badges = "";
          if (spSel.deleted) { badges += '<span class="raft-pill del">已删(置灰)</span> '; }
          if (isModCase) { badges += '<span class="raft-pill mod">已修改</span> '; }
          if (spSel.isCustom) { badges += '<span class="raft-pill new">新建</span> '; }
          var comboNote = cdef
            ? '<div style="font-size:10.5px;color:var(--accent-tx);margin-bottom:5px">组合 ' + esc(cdef.id) + ' 合力：N=' + getSuperPointDisplayForce(spSel).N + ' kN（下方编辑单工况 <b>' + esc(ui.loadCase) + '</b>）</div>'
            : '';
          var geomHtml = spSel.kind === "wall" && spSel.x1 != null
            ? '<div style="font-size:10.5px;color:var(--tx-2);margin-bottom:5px">墙段：(' + spSel.x1 + ',' + spSel.y1 + ')→(' + spSel.x2 + ',' + spSel.y2 + ') · t=' + (spSel.t || 0.25) + 'm</div>'
            : '<div style="font-size:10.5px;color:var(--tx-2);margin-bottom:5px">柱心：(' + spSel.x + ', ' + spSel.y + ')m · 截面 ' + (spSel.bx || 0.5) + '×' + (spSel.by || 0.5) + 'm</div>';
          selCardHtml = '' +
            '<div class="raft-card" style="border-color:var(--accent-bd)">' +
              '<div class="raft-card-ttl"><span>选中' + (spSel.kind === "wall" ? "墙" : "柱") + '：' + esc(spSel.id) + '</span><span>' + badges + '</span></div>' +
              geomHtml + comboNote +
              '<div class="raft-form-grid">' +
                '<label>轴力 N (' + esc(ui.loadCase) + ')</label><input type="number" data-spforce="N" value="' + fc.N + '" step="10"/><span class="rf-unit">kN</span>' +
                '<label>弯矩 Mx</label><input type="number" data-spforce="Mx" value="' + fc.Mx + '" step="5"/><span class="rf-unit">kN·m</span>' +
                '<label>弯矩 My</label><input type="number" data-spforce="My" value="' + fc.My + '" step="5"/><span class="rf-unit">kN·m</span>' +
                '<label>剪力 Vx</label><input type="number" data-spforce="Vx" value="' + (fc.Vx || 0) + '" step="5"/><span class="rf-unit">kN</span>' +
                '<label>剪力 Vy</label><input type="number" data-spforce="Vy" value="' + (fc.Vy || 0) + '" step="5"/><span class="rf-unit">kN</span>' +
              '</div>' +
              '<div class="raft-btn-row">' +
                (isModCase && spSel.origCases && spSel.origCases[ui.loadCase] ? '<button type="button" class="rbtn" data-raft-quick="resetSelColLoad">↺ 恢复原荷载</button>' : '') +
                (spSel.deleted
                  ? '<button type="button" class="rbtn primary" data-raft-quick="restoreSelCols">↺ 恢复构件</button>'
                  : '<button type="button" class="rbtn" data-raft-quick="deleteSelCols" style="color:var(--danger-tx)">✕ 删除(置灰)</button>') +
                (spSel.isCustom ? '<button type="button" class="rbtn" data-raft-quick="removeCustomCols">🗑 彻底移除</button>' : '') +
                '<button type="button" class="rbtn" data-raft-quick="clearSelCols">取消</button>' +
              '</div></div>';
        }
      } else if (selIds.length > 1) {
        var selObjs = pts.filter(function (p) { return selIds.indexOf(p.id) >= 0; });
        var hasDelSel = selObjs.some(function (p) { return p.deleted; });
        var hasActSel = selObjs.some(function (p) { return !p.deleted; });
        selCardHtml = '' +
          '<div class="raft-card" style="border-color:var(--accent-bd)">' +
            '<div class="raft-card-ttl"><span>已框选 ' + selIds.length + ' 个构件</span><span class="raft-pill new">批量编辑</span></div>' +
            '<div style="font-size:10.5px;color:var(--tx-2);margin-bottom:5px">' + esc(selIds.slice(0, 8).join(", ") + (selIds.length > 8 ? " 等" : "")) + '</div>' +
            '<div class="raft-form-grid">' +
              '<label>统一设 N (' + esc(ui.loadCase) + ')</label><input type="number" id="raft-batch-N" placeholder="留空不改" step="10"/><span class="rf-unit">kN</span>' +
              '<label>统一设 Mx</label><input type="number" id="raft-batch-Mx" placeholder="留空不改" step="5"/><span class="rf-unit">kN·m</span>' +
              '<label>统一设 My</label><input type="number" id="raft-batch-My" placeholder="留空不改" step="5"/><span class="rf-unit">kN·m</span>' +
              '<label>或按系数缩放</label><input type="number" id="raft-batch-scale" placeholder="如 1.1" step="0.05"/><span class="rf-unit">倍</span>' +
            '</div>' +
            '<div class="raft-btn-row">' +
              '<button type="button" class="rbtn primary" data-raft-quick="applyBatchColForce">✔ 应用批量修改</button>' +
              (hasActSel ? '<button type="button" class="rbtn" data-raft-quick="deleteSelCols" style="color:var(--danger-tx)">✕ 批量删除</button>' : '') +
              (hasDelSel ? '<button type="button" class="rbtn" data-raft-quick="restoreSelCols">↺ 批量恢复</button>' : '') +
              '<button type="button" class="rbtn" data-raft-quick="clearSelCols">取消</button>' +
            '</div></div>';
      }

      // 新建构件卡（下拉选柱/墙 + 输入荷载）
      var nc = ui.newCompForm || { kind: "col", x: 0, y: 0, bx: 0.5, by: 0.5, x1: 0, y1: 0, x2: 4, y2: 0, t: 0.25, N: 1000, Mx: 0, My: 0 };
      var ncGeom = nc.kind === "wall"
        ? '<label>起点 X1 / Y1</label><input type="number" data-newcomp="x1" value="' + nc.x1 + '" step="0.5"/><input type="number" data-newcomp="y1" value="' + nc.y1 + '" step="0.5"/>' +
          '<label>终点 X2 / Y2</label><input type="number" data-newcomp="x2" value="' + nc.x2 + '" step="0.5"/><input type="number" data-newcomp="y2" value="' + nc.y2 + '" step="0.5"/>' +
          '<label>墙厚 t</label><input type="number" data-newcomp="t" value="' + nc.t + '" step="0.05" min="0.15"/><span class="rf-unit">m</span>'
        : '<label>坐标 X / Y</label><input type="number" data-newcomp="x" value="' + nc.x + '" step="0.5"/><input type="number" data-newcomp="y" value="' + nc.y + '" step="0.5"/>' +
          '<label>截面 bx / by</label><input type="number" data-newcomp="bx" value="' + nc.bx + '" step="0.05" min="0.2"/><input type="number" data-newcomp="by" value="' + nc.by + '" step="0.05" min="0.2"/>';
      var newCompCardHtml = '' +
        '<div class="raft-card">' +
          '<div class="raft-card-ttl"><span>新建上部构件与荷载</span><span style="font-size:10px;color:var(--tx-3)">工况 ' + esc(ui.loadCase) + '</span></div>' +
          '<div class="raft-form-grid">' +
            '<label>构件类型</label><select data-newcomp="kind" style="grid-column:span 2">' +
              '<option value="col"' + (nc.kind !== "wall" ? " selected" : "") + '>柱 (Column)</option>' +
              '<option value="wall"' + (nc.kind === "wall" ? " selected" : "") + '>墙 (Wall)</option>' +
            '</select>' +
            ncGeom +
            '<label>竖向力 N</label><input type="number" data-newcomp="N" value="' + nc.N + '" step="50"/><span class="rf-unit">kN</span>' +
            '<label>弯矩 Mx / My</label><input type="number" data-newcomp="Mx" value="' + nc.Mx + '" step="10"/><input type="number" data-newcomp="My" value="' + nc.My + '" step="10"/>' +
          '</div>' +
          '<div class="raft-btn-row">' +
            '<button type="button" class="rbtn primary" data-raft-quick="createNewComp">＋ 按坐标创建</button>' +
            '<button type="button" class="rbtn" data-raft-quick="' + (nc.kind === "wall" ? "tool:addWall" : "tool:addCol") + '">⊕ 图上点选放置</button>' +
          '</div></div>';

      var diffPct = fnd.loads && fnd.loads.sumNDiffPct || 0;
      var warnHtml = diffPct > 1.0
        ? '<span class="raft-pill err">偏差 ' + diffPct + '%</span>'
        : '<span class="raft-pill ok">ΣN 校核一致</span>';
      var rows = pts.slice(0, 200).map(function (sp) {
        var c = getSuperPointDisplayForce(sp);
        var isSel = selIds.indexOf(sp.id) >= 0;
        var isMod = isSuperPointModified(sp);
        var cls = "clickable" + (isSel ? " selected" : "") + (sp.deleted ? " is-deleted" : "") + (isMod && !sp.deleted ? " is-modified" : "");
        var tag = "";
        if (sp.deleted) { tag += ' <span class="raft-pill del">删</span>'; }
        else if (isMod) { tag += ' <span class="raft-pill mod">改</span>'; }
        return '<tr class="' + cls + '" data-rsel="col:' + esc(sp.id) + '">' +
          '<td>' + esc(sp.id) + tag + '</td><td>' + sp.x + ',' + sp.y + '</td><td><b>' + c.N + '</b></td><td>' + c.Mx + '/' + c.My + '</td></tr>';
      }).join("");
      var extraRows = (fnd.loads.extra || []).map(function (ex, idx) {
        return '<div class="raft-item-row"><span>' + esc(ex.id + " (" + ex.type + ") " + (ex.N || ex.q || 0)) + '</span>' +
          '<button type="button" class="ibtn del" data-rdel="extra:' + idx + '">✕</button></div>';
      }).join("");
      return selCardHtml + newCompCardHtml +
        '<div class="raft-card"><div class="raft-card-ttl"><span>上部反力 (' + esc(dispTitle) + ')</span>' + warnHtml + '</div>' +
          '<div style="font-size:11px;color:var(--tx-2);margin-bottom:5px">有效：<b>' + activePts.length + '</b>' +
            (delCnt ? (' · 已删 <b>' + delCnt + '</b>') : '') +
            (modCnt ? (' · <span style="color:#f59e0b">已改 ' + modCnt + '</span>') : '') +
            ' ｜ ΣN = <b>' + sumNDisp + ' kN</b><br/><span style="font-size:10px;color:var(--tx-3)">提示：图上点选/框选构件可直接修改力或置灰删除</span></div>' +
          '<div style="max-height:220px;overflow:auto"><table class="raft-tbl"><thead><tr><th>编号</th><th>坐标</th><th>N(kN)</th><th>Mx/My</th></tr></thead><tbody>' +
          (rows || '<tr><td colspan="4" style="color:var(--tx-3)">尚未读取上部荷载，请点击工具条「读取上部荷载」或上方新建构件</td></tr>') +
          '</tbody></table></div></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">附加荷载 (' + (fnd.loads.extra || []).length + ')</div>' +
          (extraRows || '<div style="font-size:11px;color:var(--tx-3)">无附加荷载</div>') + '</div>';
    }

    function buildStep3HTML() {
      function listCard(title, type, arr, fmt) {
        var rows = (arr || []).map(function (it) {
          var sel = ui.selected && ui.selected.type === type && ui.selected.id === it.id ? " selected" : "";
          return '<div class="raft-item-row' + sel + '" data-rsel="' + type + ':' + esc(it.id) + '">' +
            '<span>' + esc(fmt(it)) + '</span>' +
            '<button type="button" class="ibtn del" data-rdel="' + type + ':' + esc(it.id) + '" title="删除">✕</button></div>';
        }).join("");
        return '<div class="raft-card"><div class="raft-card-ttl">' + title + ' (' + (arr || []).length + ')</div>' +
          (rows || '<div style="font-size:11px;color:var(--tx-3)">暂无</div>') + '</div>';
      }
      function buildAutoOutlineCardHTML() {
        var cfg = ui.autoOutlineCfg || { mode: "concave", cantilever: 1.0, alphaFactor: 1.55, jogTol: 1.0, detectHoles: true, previewOn: false };
        var showConcaveCtrl = (cfg.mode === "concave" || cfg.mode === "ortho");
        var prevTxt = "拖动拉杆可实时在图上预览轮廓";
        if (cfg.previewOn && RF && typeof RF.previewAutoOutline === "function") {
          var pv = RF.previewAutoOutline(fnd, cfg.cantilever, cfg);
          if (pv && pv.ok) {
            prevTxt = "预览：" + pv.stats.nRafts + " 块筏板 · " + pv.stats.nVerts + " 顶点" +
              (pv.stats.nHoles ? (" · " + pv.stats.nHoles + " 洞口") : "") +
              " · 面积 " + pv.stats.totalArea + " m²";
          } else {
            prevTxt = "请先在第 2 步读取上部荷载或新建柱/墙";
          }
        }
        return '' +
          '<div class="raft-card">' +
            '<div class="raft-card-ttl"><span>自动外包轮廓</span>' +
              (cfg.previewOn ? '<span class="raft-pill new">预览中</span>' : '<span style="font-size:10px;color:var(--tx-3)">沿柱/墙生成</span>') + '</div>' +
            '<div class="raft-form-grid" style="margin-bottom:4px">' +
              '<label>包络模式</label><select data-aout="mode" style="grid-column:span 2">' +
                '<option value="concave"' + (cfg.mode === "concave" ? " selected" : "") + '>智能凹包 (α-Shape)</option>' +
                '<option value="ortho"' + (cfg.mode === "ortho" ? " selected" : "") + '>正交阶梯 (90°折角)</option>' +
                '<option value="convex"' + (cfg.mode === "convex" ? " selected" : "") + '>凸包外扩 (Convex)</option>' +
                '<option value="obb"' + (cfg.mode === "obb" ? " selected" : "") + '>旋转外接矩形 (OBB)</option>' +
                '<option value="rect"' + (cfg.mode === "rect" ? " selected" : "") + '>轴对齐矩形 (AABB)</option>' +
              '</select>' +
            '</div>' +
            '<div class="raft-slider-row">' +
              '<span style="font-size:11px;color:var(--tx-2);min-width:56px">外挑宽度</span>' +
              '<input type="range" data-aout-range="cantilever" min="0" max="4" step="0.1" value="' + cfg.cantilever + '"/>' +
              '<span class="raft-slider-val" id="raft-aout-val-cantilever">' + Number(cfg.cantilever).toFixed(1) + 'm</span>' +
            '</div>' +
            (showConcaveCtrl ? (
              '<div class="raft-slider-row">' +
                '<span style="font-size:11px;color:var(--tx-2);min-width:56px">锯齿阈值</span>' +
                '<input type="range" data-aout-range="jogTol" min="0" max="3" step="0.1" value="' + cfg.jogTol + '"/>' +
                '<span class="raft-slider-val" id="raft-aout-val-jogTol">' + Number(cfg.jogTol).toFixed(1) + 'm</span>' +
              '</div>' +
              '<div class="raft-slider-row">' +
                '<span style="font-size:11px;color:var(--tx-2);min-width:56px">凹口贴合</span>' +
                '<input type="range" data-aout-range="alphaFactor" min="1.05" max="3.0" step="0.05" value="' + cfg.alphaFactor + '"/>' +
                '<span class="raft-slider-val" id="raft-aout-val-alphaFactor">' + Number(cfg.alphaFactor).toFixed(2) + '</span>' +
              '</div>'
            ) : '') +
            '<div style="display:flex;gap:10px;align-items:center;font-size:11px;color:var(--tx-2);margin-top:5px">' +
              (showConcaveCtrl ? '<label style="display:flex;align-items:center;gap:4px;cursor:pointer"><input type="checkbox" data-aout="detectHoles"' + (cfg.detectHoles ? " checked" : "") + '/> 识别中庭洞口</label>' : '') +
              '<label style="display:flex;align-items:center;gap:4px;cursor:pointer"><input type="checkbox" id="raft-aout-prevchk" data-aout="previewOn"' + (cfg.previewOn ? " checked" : "") + '/> 实时预览</label>' +
            '</div>' +
            '<div id="raft-aout-stats" style="font-size:10.5px;color:var(--accent-tx);margin-top:4px">' + esc(prevTxt) + '</div>' +
            '<div class="raft-btn-row">' +
              '<button type="button" class="rbtn primary" data-raft-quick="applyAutoOutline">✔ 应用生成筏板</button>' +
              '<button type="button" class="rbtn" data-raft-quick="toggleAutoOutlinePreview">' + (cfg.previewOn ? "隐藏预览" : "预览轮廓") + '</button>' +
            '</div>' +
          '</div>';
      }
      var propHtml = buildSelectedPropHTML();
      return propHtml + buildAutoOutlineCardHTML() +
        listCard("筏板轮廓", "raft", fnd.rafts, function (r) {
          return r.name + "  h=" + Math.round(r.h * 1000) + "mm" + (r.holes && r.holes.length ? " (" + r.holes.length + "洞)" : "");
        }) +
        listCard("柱墩", "pier", fnd.piers, function (d) { return d.name + "  " + d.bx + "×" + d.by + " hd=" + d.hd; }) +
        listCard("局部加厚/下沉区", "thicken", fnd.thickenZones, function (z) { return z.name + "  h=" + Math.round(z.h * 1000) + "mm"; }) +
        listCard("集水坑", "sump", fnd.sumps, function (s) { return s.name + "  " + s.lx + "×" + s.ly + "×" + s.depth; }) +
        listCard("后浇带 / 分区k / 梁 / 桩", "extraComp",
          (fnd.postPourStrips || []).concat(fnd.kZones || [], fnd.beams || [], fnd.piles || []),
          function (x) { return (x.name || x.id) + (x.k ? " k=" + x.k : (x.Ra ? " Ra=" + x.Ra : "")); });
    }

    function buildSelectedPropHTML() {
      if (!ui.selected) { return ""; }
      var t = ui.selected.type, id = ui.selected.id;
      if (t === "raft") {
        var r = (fnd.rafts || []).find(function (x) { return x.id === id; });
        if (!r) { return ""; }
        var warnH = r.h < 0.4 ? '<div style="color:var(--warn-tx);font-size:11px;margin-top:4px">⚠ h &lt; 400mm，建议加大板厚</div>' : "";
        return '<div class="raft-card" style="border-color:var(--accent-bd)"><div class="raft-card-ttl">选中属性：' + esc(r.name) + '</div><div class="raft-form-grid">' +
          '<label>名称</label><input type="text" data-selp="name" value="' + esc(r.name) + '"/><span class="rf-unit"></span>' +
          '<label>板厚 h</label><input type="number" data-selp="h" value="' + r.h + '" step="0.05"/><span class="rf-unit">m</span>' +
          '<label>底标高</label><input type="number" data-selp="zBottom" value="' + r.zBottom + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>覆写 k</label><input type="number" data-selp="k" value="' + (r.k == null ? "" : r.k) + '" placeholder="继承"/><span class="rf-unit">kN/m³</span>' +
        '</div>' + warnH + '</div>';
      }
      if (t === "pier") {
        var pd = (fnd.piers || []).find(function (x) { return x.id === id; });
        if (!pd) { return ""; }
        return '<div class="raft-card" style="border-color:var(--accent-bd)"><div class="raft-card-ttl">选中属性：' + esc(pd.name) + '</div><div class="raft-form-grid">' +
          '<label>墩宽 bx</label><input type="number" data-selp="bx" value="' + pd.bx + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>墩长 by</label><input type="number" data-selp="by" value="' + pd.by + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>墩高 hd</label><input type="number" data-selp="hd" value="' + pd.hd + '" step="0.05"/><span class="rf-unit">m</span>' +
        '</div></div>';
      }
      return "";
    }

    function buildStep4HTML() {
      var md = fnd.mesh && fnd.mesh.data;
      var chk = fnd.checks;
      var ovCnt = md ? md.elems.filter(function (e) { return !!e.customOverride; }).length : 0;
      var statHtml = md
        ? '<div style="font-size:11.5px;line-height:1.6">节点数：<b>' + md.stats.nNodes + '</b> ｜ 单元数：<b>' + md.stats.nElems + '</b><br/>筏板总面积：<b>' + md.stats.totalArea + ' m²</b> ｜ 最差长宽比：<b>' + md.stats.worstAspect + '</b>' +
          (ovCnt ? ('<br/><span style="color:#f59e0b">已局部修改单元：<b>' + ovCnt + '</b> 个</span>') : '') +
          '<div style="font-size:10px;color:var(--tx-3);margin-top:2px">提示：在图上点选或框选网格单元，可在下方查看与局部修改 k、板厚、附加荷载等属性</div></div>'
        : '<div style="font-size:11px;color:var(--tx-3)">尚未划分网格，点击工具条「划分网格」生成</div>';

      // 选中网格单元属性与局部修改卡
      var meshPropCard = "";
      if (md && ui.selectedMeshIds && ui.selectedMeshIds.length) {
        var selElems = md.elems.filter(function (el) { return ui.selectedMeshIds.indexOf(el.id) >= 0; });
        if (selElems.length === 1) {
          var el = selElems[0];
          var elType = (el.nodes && el.nodes.length === 3) ? "T3 三角形" : "Q4 四边形";
          var swKpa = Math.round(25.0 * (el.h || 1) * 10) / 10;
          var concOpts = Object.keys(RF.CONC).map(function (c) {
            return '<option value="' + c + '"' + ((el.conc || fnd.params.conc) === c ? " selected" : "") + '>' + c + '</option>';
          }).join("");
          var qCaseOpts = ["D", "L", "Wx", "Wy", "Ex", "Ey"].map(function (c) {
            return '<option value="' + c + '"' + ((el.qAddCase || "D") === c ? " selected" : "") + '>工况 ' + c + '</option>';
          }).join("");
          meshPropCard = '' +
            '<div class="raft-card" style="border-color:var(--accent-bd)">' +
              '<div class="raft-card-ttl"><span>网格单元 #' + el.id + ' (' + elType + ')</span>' +
                (el.customOverride ? '<span class="raft-pill mod">已局部修改</span>' : '<span class="raft-pill ok">默认继承</span>') + '</div>' +
              '<div class="raft-kv-grid">' +
                '<div>所属筏板：<b>' + esc(el.raftId || "R1") + '</b></div>' +
                '<div>面积：<b>' + el.area + ' m²</b></div>' +
                '<div>形心：<b>(' + el.cx + ', ' + el.cy + ')</b></div>' +
                '<div>尺寸：<b>' + el.dx + '×' + el.dy + ' m</b></div>' +
                '<div>长宽比：<b>' + (el.aspect || 1) + '</b></div>' +
                '<div>自重面载：<b>' + swKpa + ' kPa</b></div>' +
                '<div style="grid-column:span 2">节点编号：<b>' + (el.nodes || []).join(", ") + '</b></div>' +
              '</div>' +
              '<div class="raft-form-grid">' +
                '<label>基床系数 k</label><input type="number" id="raft-mel-k" value="' + el.k + '" step="1000" min="100"/><span class="rf-unit">kN/m³</span>' +
                '<label>板厚 h</label><input type="number" id="raft-mel-h" value="' + Math.round((el.h || 1) * 1000) + '" step="50" min="100"/><span class="rf-unit">mm</span>' +
                '<label>底标高 z</label><input type="number" id="raft-mel-z" value="' + el.zBottom + '" step="0.1"/><span class="rf-unit">m</span>' +
                '<label>附加面荷载 q</label><input type="number" id="raft-mel-q" value="' + (el.qAdd || 0) + '" step="5"/><span class="rf-unit">kPa</span>' +
                '<label>附加荷载工况</label><select id="raft-mel-qcase" style="grid-column:span 2">' + qCaseOpts + '</select>' +
                '<label>混凝土强度</label><select id="raft-mel-conc" style="grid-column:span 2">' + concOpts + '</select>' +
              '</div>' +
              '<div class="raft-btn-row">' +
                '<button type="button" class="rbtn primary" data-raft-quick="applyMeshProp">✔ 应用局部修改</button>' +
                (el.customOverride ? '<button type="button" class="rbtn" data-raft-quick="resetMeshProp">↺ 恢复默认</button>' : '') +
                '<button type="button" class="rbtn" data-raft-quick="clearSelMesh">取消</button>' +
              '</div></div>';
        } else if (selElems.length > 1) {
          var sumA = 0;
          selElems.forEach(function (e) { sumA += Number(e.area || 0); });
          var sameK = selElems.every(function (e) { return Math.abs(e.k - selElems[0].k) < 1e-3; });
          var sameH = selElems.every(function (e) { return Math.abs(e.h - selElems[0].h) < 1e-4; });
          var sameQ = selElems.every(function (e) { return Math.abs((e.qAdd || 0) - (selElems[0].qAdd || 0)) < 1e-3; });
          var concOptsM = '<option value="">保持不变</option>' + Object.keys(RF.CONC).map(function (c) {
            return '<option value="' + c + '">' + c + '</option>';
          }).join("");
          var qCaseOptsM = '<option value="">保持不变</option>' + ["D", "L", "Wx", "Wy", "Ex", "Ey"].map(function (c) {
            return '<option value="' + c + '">工况 ' + c + '</option>';
          }).join("");
          meshPropCard = '' +
            '<div class="raft-card" style="border-color:var(--accent-bd)">' +
              '<div class="raft-card-ttl"><span>已选中 ' + selElems.length + ' 个网格单元</span><span class="raft-pill new">总面积 ' + (Math.round(sumA * 100) / 100) + ' m²</span></div>' +
              '<div class="raft-form-grid">' +
                '<label>基床系数 k</label><input type="number" id="raft-mel-k" value="' + (sameK ? selElems[0].k : "") + '" placeholder="多种值" step="1000" min="100"/><span class="rf-unit">kN/m³</span>' +
                '<label>板厚 h</label><input type="number" id="raft-mel-h" value="' + (sameH ? Math.round(selElems[0].h * 1000) : "") + '" placeholder="多种值" step="50" min="100"/><span class="rf-unit">mm</span>' +
                '<label>底标高 z</label><input type="number" id="raft-mel-z" placeholder="留空不改" step="0.1"/><span class="rf-unit">m</span>' +
                '<label>附加面荷载 q</label><input type="number" id="raft-mel-q" value="' + (sameQ ? (selElems[0].qAdd || 0) : "") + '" placeholder="多种值" step="5"/><span class="rf-unit">kPa</span>' +
                '<label>附加荷载工况</label><select id="raft-mel-qcase" style="grid-column:span 2">' + qCaseOptsM + '</select>' +
                '<label>混凝土强度</label><select id="raft-mel-conc" style="grid-column:span 2">' + concOptsM + '</select>' +
              '</div>' +
              '<div class="raft-btn-row">' +
                '<button type="button" class="rbtn primary" data-raft-quick="applyMeshProp">✔ 批量应用修改</button>' +
                '<button type="button" class="rbtn" data-raft-quick="resetMeshProp">↺ 恢复默认</button>' +
                '<button type="button" class="rbtn" data-raft-quick="clearSelMesh">取消</button>' +
              '</div></div>';
        }
      }

      var chkRows = (chk && chk.items || []).map(function (it) {
        var pill = it.severity === "error" ? '<span class="raft-pill err">错误</span>' : '<span class="raft-pill warn">警告</span>';
        var locAttr = it.loc ? ' data-rloc="' + it.loc[0] + ',' + it.loc[1] + '"' : "";
        return '<div class="raft-item-row"' + locAttr + ' style="align-items:flex-start;flex-direction:column;gap:2px">' +
          '<div>' + pill + ' <b>' + esc(it.code + " " + it.title) + '</b></div>' +
          '<div style="font-size:10.5px;color:var(--tx-2)">' + esc(it.detail) + '</div></div>';
      }).join("");
      return '' +
        '<div class="raft-card"><div class="raft-card-ttl">网格参数与统计</div><div class="raft-form-grid">' +
          '<label>目标单元尺寸</label><input type="number" data-rmesh="size" value="' + (fnd.mesh.size || 1.0) + '" step="0.1" min="0.25" max="3"/><span class="rf-unit">m</span>' +
          '<label>网格划分模式</label><select data-rmesh="mode" style="grid-column:span 2">' +
            '<option value="auto"' + ((!fnd.mesh.mode || fnd.mesh.mode === "auto") ? " selected" : "") + '>自动 (矩形结构化 / 异形全四边形)</option>' +
            '<option value="all-quad"' + (fnd.mesh.mode === "all-quad" ? " selected" : "") + '>全四边形 (All-Quad)</option>' +
            '<option value="quad-dominant"' + (fnd.mesh.mode === "quad-dominant" ? " selected" : "") + '>四边形主导 (Quad+少量T3)</option>' +
            '<option value="tri"' + (fnd.mesh.mode === "tri" ? " selected" : "") + '>全三角形 (Tri)</option>' +
          '</select>' +
        '</div><div style="margin-top:6px">' + statHtml + '</div></div>' +
        meshPropCard +
        '<div class="raft-card"><div class="raft-card-ttl"><span>模型检查规则</span>' +
          (chk ? '<span class="raft-pill ' + (chk.nErr ? "err" : "ok") + '">' + chk.nErr + ' 错 / ' + chk.nWarn + ' 警</span>' : '') + '</div>' +
          (chkRows || '<div style="font-size:11px;color:var(--ok-dot)">✔ 未发现阻断错误或警告</div>') + '</div>';
    }

    function buildStep5HTML() {
      var res = fnd.results;
      if (!res || !res.verifications) {
        return '<div class="raft-card"><div class="raft-card-ttl">计算与结果验算</div>' +
          '<div style="font-size:11.5px;color:var(--tx-2)">点击上方工具条 <b>⚡ 计算</b> 执行弹性地基板有限元求解与规范验算。</div></div>';
      }
      var v = res.verifications;
      function pill(ok) { return '<span class="raft-pill ' + (ok ? "ok" : "err") + '">' + (ok ? "通过" : "超限") + '</span>'; }
      var punchRows = (v.punching.rows || []).map(function (r) {
        return '<tr class="clickable" data-rpunch="' + esc(r.id) + '"><td>' + esc(r.id) + '</td><td>' + r.tauMax + '</td><td>' + r.tauLim + '</td><td>' + pill(r.pass) + ' ' + r.ratio + '</td></tr>';
      }).join("");
      var extraCheckRows = "";
      if (v.groupPunching && v.groupPunching.rows.length) {
        extraCheckRows += '<tr><td>双柱联合冲切</td><td>' + v.groupPunching.rows.length + '组 比' + v.groupPunching.maxRatio + '</td><td>' + pill(v.groupPunching.pass) + '</td></tr>';
      }
      if (v.pierPunching && v.pierPunching.rows.length) {
        extraCheckRows += '<tr><td>柱墩二次冲切</td><td>最大比 ' + v.pierPunching.maxRatio + '</td><td>' + pill(v.pierPunching.pass) + '</td></tr>';
      }
      if (v.pilePunching && v.pilePunching.rows.length) {
        extraCheckRows += '<tr><td>桩对筏板冲切</td><td>最大比 ' + v.pilePunching.maxRatio + '</td><td>' + pill(v.pilePunching.pass) + '</td></tr>';
      }
      var crW = v.crackedDeflection ? v.crackedDeflection.maxWCracked : v.settlement.maxW;
      var beamCard = "";
      if (v.beamDesign && v.beamDesign.rows.length) {
        var bRows = v.beamDesign.rows.map(function (bm) {
          return '<tr><td>' + esc(bm.name) + '</td><td>' + bm.mPos + '/' + bm.mNeg + '</td><td>' + esc(bm.botSpec.split(" ")[0] + "/" + bm.topSpec.split(" ")[0]) + '</td><td>' + esc(bm.stirrupSpec) + '</td></tr>';
        }).join("");
        beamCard = '<div class="raft-card"><div class="raft-card-ttl">地基梁内力与配筋 (' + v.beamDesign.rows.length + ')</div>' +
          '<div style="max-height:140px;overflow:auto"><table class="raft-tbl"><thead><tr><th>梁</th><th>M+/M-</th><th>底/顶筋</th><th>箍筋</th></tr></thead><tbody>' + bRows + '</tbody></table></div></div>';
      }
      var nlNote = "";
      if (res.nonlinear) {
        var nl = res.nonlinear;
        var tags = [];
        if (nl.noTensionSoil) { tags.push("只压不拉(" + nl.upliftCombos.length + "脱空)"); }
        if (nl.colRigidZone) { tags.push("柱刚域"); }
        if (nl.varSubgradeK && nl.varSubgradeK.enabled) { tags.push("变k:" + Math.round(nl.varSubgradeK.kMin) + "~" + Math.round(nl.varSubgradeK.kMax)); }
        if (nl.considerSuperStiff) { tags.push("上部刚度"); }
        if (tags.length) { nlNote = '<div style="font-size:10.5px;color:var(--accent-tx);margin-bottom:4px">★ ' + esc(tags.join(" · ")) + '</div>'; }
      }
      var cbCur = (res.combos && (res.combos[ui.comboId] || res.combos.SLS)) || null;
      var wMaxCur = 0;
      if (cbCur && cbCur.data && cbCur.data.wNodes) {
        cbCur.data.wNodes.forEach(function (wv) { if (Math.abs(wv) > wMaxCur) { wMaxCur = Math.abs(wv); } });
      }
      var visDropM = ((wMaxCur / 1000) * ui.deformScale3d).toFixed(2);
      var deformCard = '' +
        '<div class="raft-card">' +
          '<div class="raft-card-ttl"><span>3D 真实变形与放大控制</span><span style="font-size:10px;color:var(--tx-3)">最大沉降 ' + wMaxCur.toFixed(2) + 'mm</span></div>' +
          '<div class="raft-slider-row">' +
            '<span style="font-size:11px;color:var(--tx-2);white-space:nowrap">放大系数</span>' +
            '<input type="range" id="raft-deform-slider" min="0" max="1000" step="5" value="' + Math.round(ui.deformScale3d) + '"/>' +
            '<span class="raft-slider-val" id="raft-deform-val">×' + Math.round(ui.deformScale3d) + '</span>' +
          '</div>' +
          '<div class="raft-btn-row">' +
            '<button type="button" class="rbtn toggle' + (ui.view3d && !ui.extrude3d ? " on" : "") + '" data-raft-quick="toggle3dView">3D视图</button>' +
            '<button type="button" class="rbtn toggle' + (ui.view3d && ui.extrude3d ? " on" : "") + '" data-raft-quick="toggle3dExtrude">3D拉伸</button>' +
            '<button type="button" class="rbtn" data-raft-quick="autoDeformScale">自动</button>' +
            '<button type="button" class="rbtn" data-raft-quick="zeroDeformScale">归零</button>' +
          '</div>' +
          '<div style="font-size:10px;color:var(--tx-3);margin-top:4px" id="raft-deform-hint">当前 3D 显示最大变形垂度 ≈ ' + visDropM + ' m（3D 与 3D拉伸同步生效）</div>' +
        '</div>';
      return deformCard +
        '<div class="raft-card"><div class="raft-card-ttl"><span>平衡与验算结论</span>' + pill(v.allPass) + '</div>' +
          nlNote +
          '<div style="font-size:11px;color:var(--tx-2);margin-bottom:5px">ΣN=' + res.summary.sumLoadSLS + ' kN ｜ ΣR=' + res.summary.sumRTotalSLS + ' kN（误差 ' + res.summary.eqErrPctSLS + '%）</div>' +
          '<table class="raft-tbl"><tbody>' +
            '<tr><td>地基承载力</td><td>' + v.bearing.pkAvg + ' / ' + v.bearing.pkMax + ' kPa' + (v.bearing.zeroStressPct > 0 ? (' (零应力' + v.bearing.zeroStressPct + '%)') : '') + '</td><td>' + pill(v.bearing.pass) + '</td></tr>' +
            '<tr><td>准永久偏心距</td><td>' + v.eccentricity.ex + ' / ' + v.eccentricity.ey + ' m</td><td>' + pill(v.eccentricity.pass) + '</td></tr>' +
            '<tr><td>柱/墙下冲切</td><td>最大比 ' + v.punching.maxRatio + '</td><td>' + pill(v.punching.pass) + '</td></tr>' +
            extraCheckRows +
            '<tr><td>h0 处受剪</td><td>最大比 ' + v.shear.maxRatio + '</td><td>' + pill(v.shear.pass) + '</td></tr>' +
            '<tr><td>整体/局部抗浮</td><td>Kw=' + v.antiFloat.Kw + (v.antiFloat.maxUpliftMm > 0 ? (' 浮' + v.antiFloat.maxUpliftMm + 'mm') : '') + '</td><td>' + pill(v.antiFloat.pass) + '</td></tr>' +
            '<tr><td>弹性/开裂沉降</td><td>' + v.settlement.maxW + ' / <b>' + crW + 'mm</b> (分层' + (v.settlement.maxLayeredW || 0) + ')</td><td>' + pill(v.settlement.pass) + '</td></tr>' +
          '</tbody></table></div>' +
        beamCard +
        '<div class="raft-card"><div class="raft-card-ttl">逐柱冲切明细（点击查看临界截面与配筋）</div>' +
          '<div style="max-height:190px;overflow:auto"><table class="raft-tbl"><thead><tr><th>柱</th><th>τmax</th><th>限值</th><th>利用比</th></tr></thead><tbody>' +
          (punchRows || '<tr><td colspan="4">—</td></tr>') + '</tbody></table></div></div>';
    }

    function buildStep6HTML() {
      var rb = fnd.results && fnd.results.rebar;
      var gr = rb && rb.grouped;
      if (!gr) {
        return '<div class="raft-card"><div class="raft-card-ttl">配筋设计与施工图</div>' +
          '<div style="font-size:11.5px;color:var(--tx-2)">请先在第 5 步完成计算，系统将自动生成通长筋+连通域附加筋归并方案、SAFE 板带设计与实配裂缝验算。</div></div>';
      }
      var rp = fnd.rebarPlan || {};
      var strategy = rp.strategy || "p70";
      var dias = RF.BAR_DIAS || [12, 14, 16, 18, 20, 22, 25, 28, 32];
      var sps = RF.BAR_SPACINGS || [100, 120, 150, 180, 200];

      var customHtml = "";
      if (strategy === "custom") {
        var cb = rp.customBase || { xBot: gr.base.xBot, yBot: gr.base.yBot, xTop: gr.base.xTop, yTop: gr.base.yTop };
        function specRow(key, lbl) {
          var cur = cb[key] || { dia: 16, spacing: 150 };
          var dOpts = dias.map(function (d) { return '<option value="' + d + '"' + (cur.dia === d ? " selected" : "") + '>Φ' + d + '</option>'; }).join("");
          var sOpts = sps.map(function (s) { return '<option value="' + s + '"' + (cur.spacing === s ? " selected" : "") + '>@' + s + '</option>'; }).join("");
          return '<label>' + lbl + '</label>' +
            '<select data-rbase="' + key + ':dia">' + dOpts + '</select>' +
            '<select data-rbase="' + key + ':spacing">' + sOpts + '</select>';
        }
        customHtml = '<div class="raft-form-grid" style="margin-top:6px">' +
          specRow("xBot", "X向板底") + specRow("yBot", "Y向板底") +
          specRow("xTop", "X向板顶") + specRow("yTop", "Y向板顶") + '</div>';
      }

      var strategyCard = '' +
        '<div class="raft-card"><div class="raft-card-ttl">配筋策略与参数</div>' +
          '<div class="raft-form-grid">' +
            '<label>通长筋策略</label>' +
            '<select data-rplan="strategy" style="grid-column:span 2">' +
              '<option value="p70"' + (strategy === "p70" ? " selected" : "") + '>70%分位经济通长</option>' +
              '<option value="optimal"' + (strategy === "optimal" ? " selected" : "") + '>总钢量最优寻优</option>' +
              '<option value="minRho"' + (strategy === "minRho" ? " selected" : "") + '>最小配筋率通长</option>' +
              '<option value="custom"' + (strategy === "custom" ? " selected" : "") + '>用户自定义通长</option>' +
            '</select>' +
          '</div>' + customHtml +
          '<div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;font-size:11px">' +
            '<label><input type="checkbox" data-rplanb="peakReduction"' + (rp.peakReduction ? " checked" : "") + '/> 柱/墙下峰值削峰平均 (bx+2h)</label>' +
            '<label><input type="checkbox" data-rplanb="crackAutoIterate"' + (rp.crackAutoIterate !== false ? " checked" : "") + '/> 实配裂缝超限自动迭代加筋</label>' +
          '</div></div>';

      var steelHtml = "";
      if (gr.steelSummary) {
        var ss = gr.steelSummary;
        var diaTags = Object.keys(ss.byDia || {}).sort(function (a, b) { return Number(a) - Number(b); })
          .map(function (d) { return gr.tag + d + ": " + Math.round(ss.byDia[d]) + "kg"; }).join(" · ");
        steelHtml = '<div style="margin-top:6px;padding-top:5px;border-top:1px dashed var(--bd-ctrl);font-size:11px;color:var(--tx-2);line-height:1.5">' +
          '总钢量：<b>' + ss.totalTon + ' t</b>（通长 ' + Math.round(ss.baseKg) + ' + 附加 ' + Math.round(ss.addKg) + ' kg）<br/>' +
          '单位含钢量：<b>' + ss.kgPerSqm + ' kg/m²</b>' +
          (diaTags ? '<br/><span style="font-size:10.5px">' + esc(diaTags) + '</span>' : '') + '</div>';
      }

      var strips = rb.strips || [];
      var stripRows = strips.map(function (st) {
        var sel = ui.activeStripId === st.id ? " selected" : "";
        var badge = st.pass ? '<span class="raft-pill ok">满足</span>' : '<span class="raft-pill err">不足</span>';
        return '<div class="raft-item-row' + sel + '" data-rstrip="' + esc(st.id) + '" style="flex-direction:column;align-items:stretch;gap:2px">' +
          '<div style="display:flex;justify-content:space-between;align-items:center">' +
            '<span><b>' + esc(st.name) + '</b> <span style="font-size:10px;color:var(--tx-3)">w=' + st.width + 'm</span></span>' +
            '<span>' + badge + ' <button type="button" class="ibtn del" data-rdel="designStrip:' + esc(st.id) + '" title="删除板带">✕</button></span>' +
          '</div>' +
          '<div style="font-size:10.5px;color:var(--tx-2)">底:' + esc(st.botSpec.text) + ' (As=' + Math.round(st.maxAsBot) + ') ｜ 顶:' + esc(st.topSpec.text) + ' (As=' + Math.round(st.maxAsTop) + ')</div>' +
        '</div>';
      }).join("");

      var activeAz = ui.activeAddZoneId ? (gr.addZones || []).find(function (z) { return z.id === ui.activeAddZoneId; }) : null;
      var azEditCard = "";
      if (activeAz) {
        var azDOpts = dias.map(function (d) { return '<option value="' + d + '"' + (activeAz.spec.dia === d ? " selected" : "") + '>Φ' + d + '</option>'; }).join("");
        var azSOpts = sps.map(function (s) { return '<option value="' + s + '"' + (activeAz.spec.spacing === s ? " selected" : "") + '>@' + s + '</option>'; }).join("");
        azEditCard = '<div class="raft-card" style="border-color:var(--accent-bd)"><div class="raft-card-ttl"><span>交互编辑：' + esc(activeAz.tag) + '</span>' +
          '<button type="button" class="ibtn del" data-rdel="addZone:' + esc(activeAz.id) + '" title="删除该附加筋分区">删除</button></div>' +
          '<div class="raft-form-grid">' +
            '<label>直径/间距</label><select data-azedit="' + esc(activeAz.id) + ':dia">' + azDOpts + '</select><select data-azedit="' + esc(activeAz.id) + ':spacing">' + azSOpts + '</select>' +
            '<label>下料长度 L</label><input type="number" data-azedit="' + esc(activeAz.id) + ':barLength" value="' + activeAz.barLength + '" step="0.2" min="0.5"/><span class="rf-unit">m</span>' +
            '<label>分布宽度 B</label><input type="number" data-azedit="' + esc(activeAz.id) + ':distWidth" value="' + activeAz.distWidth + '" step="0.2" min="0.5"/><span class="rf-unit">m</span>' +
          '</div></div>';
      }
      var hasUserEdits = (rp.userZoneEdits && Object.keys(rp.userZoneEdits).length > 0) || (rp.manualZones && rp.manualZones.length > 0);
      var addHtml = gr.addZones.length
        ? '<div style="max-height:165px;overflow:auto">' + gr.addZones.map(function (z) {
            var sel = ui.activeAddZoneId === z.id ? " selected" : "";
            var tagMark = z.userEdited ? ' <span style="color:var(--accent-tx);font-size:10px">[改]</span>' : "";
            return '<div class="raft-item-row' + sel + '" data-raz="' + esc(z.id) + '" style="flex-direction:column;align-items:flex-start;gap:1px">' +
              '<div><b>' + esc(z.tag) + '</b>' + tagMark + ' · ' + esc(z.label) + '</div>' +
              '<div style="font-size:10.5px;color:var(--tx-2)">缺口 ' + Math.round(z.maxDeficit) + ' ｜ L=' + z.barLength + 'm (la=' + z.la + 'm) ｜ ' + Math.round(z.weightKg) + 'kg</div>' +
            '</div>';
          }).join("") + '</div>'
        : '<div style="font-size:11px;color:var(--ok-dot)">✔ 通长筋已全板包络，无需局部附加筋</div>';

      var detHtml = gr.detailing.map(function (d) {
        return '<div style="font-size:11px;margin:3px 0"><span class="raft-pill ' + (d.ok ? "ok" : "err") + '">' + (d.ok ? "满足" : "超限") + '</span> ' + esc(d.item + "：" + d.note) + '</div>';
      }).join("");

      var viewModeCard = '' +
        '<div class="raft-card"><div class="raft-card-ttl">配筋视图模式（三选一互斥）</div>' +
          buildRebarModeSegHTML("full") +
          (ui.rebarViewMode === "strip"
            ? '<div class="raft-form-grid" style="margin-top:6px">' +
                '<label>板带原位内容</label>' +
                '<select data-rview="stripContent" style="grid-column:span 2">' +
                  '<option value="moment"' + (ui.stripContent === "moment" ? " selected" : "") + '>弯矩曲线（含数值）</option>' +
                  '<option value="rebarCurve"' + (ui.stripContent === "rebarCurve" ? " selected" : "") + '>配筋曲线 需/实（含数值）</option>' +
                  '<option value="actualRebar"' + (ui.stripContent === "actualRebar" ? " selected" : "") + '>实配钢筋（上/下通长+附加定位）</option>' +
                '</select>' +
                '<label>显示方向</label>' +
                '<select data-rview="stripDisplay" style="grid-column:span 2">' +
                  '<option value="X"' + (ui.stripDisplay === "X" ? " selected" : "") + '>X向全部</option>' +
                  '<option value="Y"' + (ui.stripDisplay === "Y" ? " selected" : "") + '>Y向全部</option>' +
                  '<option value="X_col"' + (ui.stripDisplay === "X_col" ? " selected" : "") + '>X向柱上板带</option>' +
                  '<option value="X_mid"' + (ui.stripDisplay === "X_mid" ? " selected" : "") + '>X向跨中板带</option>' +
                  '<option value="Y_col"' + (ui.stripDisplay === "Y_col" ? " selected" : "") + '>Y向柱上板带</option>' +
                  '<option value="Y_mid"' + (ui.stripDisplay === "Y_mid" ? " selected" : "") + '>Y向跨中板带</option>' +
                '</select>' +
                '<label>显示面</label>' +
                '<select data-rview="stripFace" style="grid-column:span 2">' +
                  '<option value="both"' + (ui.stripFace === "both" ? " selected" : "") + '>底筋 + 顶筋</option>' +
                  '<option value="bot"' + (ui.stripFace === "bot" ? " selected" : "") + '>仅板底</option>' +
                  '<option value="top"' + (ui.stripFace === "top" ? " selected" : "") + '>仅板顶</option>' +
                '</select>' +
              '</div>'
            : (ui.rebarViewMode === "uniform"
              ? '<div class="raft-form-grid" style="margin-top:6px">' +
                  '<label>显示方向</label>' +
                  '<select data-rview="uniformDir" style="grid-column:span 2">' +
                    '<option value="X"' + (ui.uniformDir === "X" ? " selected" : "") + '>X向</option>' +
                    '<option value="Y"' + (ui.uniformDir === "Y" ? " selected" : "") + '>Y向</option>' +
                  '</select>' +
                  '<label>显示面</label>' +
                  '<select data-rview="uniformFace" style="grid-column:span 2">' +
                    '<option value="both"' + (ui.uniformFace === "both" ? " selected" : "") + '>底筋 + 顶筋</option>' +
                    '<option value="bot"' + (ui.uniformFace === "bot" ? " selected" : "") + '>仅板底</option>' +
                    '<option value="top"' + (ui.uniformFace === "top" ? " selected" : "") + '>仅板顶</option>' +
                  '</select>' +
                '</div>'
              : '<div style="margin-top:5px;font-size:10.5px;color:var(--tx-3)">当前显示计算云图，板带与均匀补强钢筋已隐藏。</div>')) +
        '</div>';

      return viewModeCard + strategyCard +
        '<div class="raft-card"><div class="raft-card-ttl">通长筋与钢筋用量</div><table class="raft-tbl"><tbody>' +
          '<tr><td>X向板底通长</td><td><b>' + esc(gr.base.xBot.text) + '</b></td><td>' + gr.base.xBot.area + ' mm²/m</td></tr>' +
          '<tr><td>Y向板底通长</td><td><b>' + esc(gr.base.yBot.text) + '</b></td><td>' + gr.base.yBot.area + ' mm²/m</td></tr>' +
          '<tr><td>X向板顶通长</td><td><b>' + esc(gr.base.xTop.text) + '</b></td><td>' + gr.base.xTop.area + ' mm²/m</td></tr>' +
          '<tr><td>Y向板顶通长</td><td><b>' + esc(gr.base.yTop.text) + '</b></td><td>' + gr.base.yTop.area + ' mm²/m</td></tr>' +
        '</tbody></table>' + steelHtml + '</div>' +
        '<div class="raft-card"><div class="raft-card-ttl"><span>SAFE 设计板带 (' + strips.length + ')</span><button type="button" class="ibtn" data-raft-quick="autoStrips" title="按柱网自动划分柱上/跨中板带">自动划分</button></div>' +
          (strips.length ? '<div style="max-height:175px;overflow:auto">' + stripRows + '</div>'
            : '<div style="font-size:11px;color:var(--tx-3)">点击「自动划分」或工具条「画板带」查看沿程积分弯矩与配筋包络</div>') + '</div>' +
        azEditCard +
        '<div class="raft-card"><div class="raft-card-ttl"><span>局部附加筋分区 (' + gr.addZones.length + ' 区)</span>' +
          (hasUserEdits ? '<button type="button" class="ibtn" data-raft-quick="resetUserZones" title="清除手动编辑，恢复自动归并">↺ 重置</button>' : '') + '</div>' + addHtml + '</div>' +
        '<div class="raft-card"><div class="raft-card-ttl">构造与实配裂缝检查</div>' + detHtml + '</div>';
    }

    /* ---------- 云图取值与节点平均场（用于平滑双线性插值与等值色带） ---------- */
    function getElemScalar(idx) {
      var meta = CONTOUR_META[ui.contourVar];
      if (!meta || !fnd.results) { return null; }
      if (meta.source === "rebar") {
        var rArr = fnd.results.rebar && fnd.results.rebar.elems;
        return rArr && rArr[idx] ? rArr[idx][ui.contourVar] : null;
      }
      var cb = fnd.results.combos && fnd.results.combos[ui.comboId];
      if (!cb) { cb = fnd.results.combos && fnd.results.combos.SLS; }
      return cb && cb.data && cb.data.elems[idx] ? cb.data.elems[idx][ui.contourVar] : null;
    }

    function getNodalScalarMap() {
      var md = fnd.mesh && fnd.mesh.data;
      if (!md || !fnd.results) { return null; }
      var meta = CONTOUR_META[ui.contourVar];
      if (!meta) { return null; }
      var map = {};
      // 沉降 w 与基底反力 pk 直接取有限元精确节点值（无平均损失）
      if (meta.source === "combo" && (ui.contourVar === "w" || ui.contourVar === "pk")) {
        var cb = (fnd.results.combos && fnd.results.combos[ui.comboId]) || (fnd.results.combos && fnd.results.combos.SLS);
        var arr = cb && cb.data && (ui.contourVar === "w" ? cb.data.wNodes : cb.data.pNodes);
        if (arr && arr.length === md.nodes.length) {
          for (var ni = 0; ni < md.nodes.length; ni++) {
            map[md.nodes[ni].id] = arr[ni];
          }
          return map;
        }
      }
      // 弯矩、剪力、配筋、裂缝等单元量：按从属面积加权平均到共享节点（对标 SAFE Averaging at Joints）
      var sumV = {}, sumA = {};
      for (var i = 0; i < md.elems.length; i++) {
        var el = md.elems[i];
        var v = getElemScalar(i);
        if (v == null || !isFinite(v)) { continue; }
        var a = Math.max(1e-6, el.area || 1);
        var ns = el.nodes;
        for (var k = 0; k < ns.length; k++) {
          var nid = ns[k];
          sumV[nid] = (sumV[nid] || 0) + v * a;
          sumA[nid] = (sumA[nid] || 0) + a;
        }
      }
      for (var j = 0; j < md.nodes.length; j++) {
        var id = md.nodes[j].id;
        map[id] = sumA[id] ? (sumV[id] / sumA[id]) : 0;
      }
      return map;
    }

    function getContourRange() {
      var md = fnd.mesh && fnd.mesh.data;
      if (!md || !fnd.results) { return { lo: 0, hi: 1, maxIdx: -1, minIdx: -1 }; }
      var lo = Infinity, hi = -Infinity, maxIdx = -1, minIdx = -1;
      for (var i = 0; i < md.elems.length; i++) {
        var v = getElemScalar(i);
        if (v == null || !isFinite(v)) { continue; }
        if (v < lo) { lo = v; minIdx = i; }
        if (v > hi) { hi = v; maxIdx = i; }
      }
      if (ui.contourMode !== "flat") {
        var nmap = getNodalScalarMap();
        if (nmap) {
          for (var n = 0; n < md.nodes.length; n++) {
            var nv = nmap[md.nodes[n].id];
            if (nv != null && isFinite(nv)) {
              if (nv < lo) { lo = nv; }
              if (nv > hi) { hi = nv; }
            }
          }
        }
      }
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (Math.abs(hi - lo) < 1e-6) { hi = lo + 1; }
      return {
        lo: ui.legendLo != null ? ui.legendLo : lo,
        hi: ui.legendHi != null ? ui.legendHi : hi,
        rawLo: lo, rawHi: hi, maxIdx: maxIdx, minIdx: minIdx
      };
    }

    /* ---------- 像素级双线性插值云图（平滑云图 / 12色阶等值色带） ---------- */
    function drawInterpolatedContour2D(cw, ch, md, nodeById, nodeVal, rng, metaC) {
      var iw = Math.max(1, Math.round(cw)), ih = Math.max(1, Math.round(ch));
      if (!contourOffCanvas) {
        contourOffCanvas = document.createElement("canvas");
        contourOffCtx = contourOffCanvas.getContext("2d");
      }
      if (contourOffCanvas.width !== iw || contourOffCanvas.height !== ih) {
        contourOffCanvas.width = iw;
        contourOffCanvas.height = ih;
      }
      var img = contourOffCtx.createImageData(iw, ih);
      var data = img.data;
      var isBanded = (ui.contourMode === "banded");
      var nBands = 12;
      var isDiv = !!(metaC && metaC.diverging);
      var lo = rng.lo, hi = rng.hi;
      var invSpan = 1 / Math.max(1e-9, hi - lo);
      var checkPkExceed = (ui.contourVar === "pk" && ui.showOverlay && fnd.results && fnd.results.verifications && fnd.results.verifications.bearing);
      var faMax = checkPkExceed ? fnd.results.verifications.bearing.faMax : Infinity;

      function writeContourPixel(off, val) {
        if (checkPkExceed && val > faMax) {
          data[off] = 220; data[off + 1] = 38; data[off + 2] = 38; data[off + 3] = 224;
          return;
        }
        if (isDiv) {
          var qVal = val;
          if (isBanded) {
            var stepD = Math.max(50, Math.max(Math.abs(lo), Math.abs(hi)) / 6);
            qVal = Math.floor(val / stepD) * stepD;
          }
          var mc = marginRGB(qVal, lo, hi);
          data[off] = mc[0]; data[off + 1] = mc[1]; data[off + 2] = mc[2]; data[off + 3] = 204;
        } else {
          var t = clamp01((val - lo) * invSpan);
          if (isBanded) {
            t = Math.min(nBands - 1, Math.floor(t * nBands)) / (nBands - 1);
          }
          var r = clamp01(1.5 - Math.abs(4 * t - 3)) * 255;
          var g = clamp01(1.5 - Math.abs(4 * t - 2)) * 255;
          var b = clamp01(1.5 - Math.abs(4 * t - 1)) * 255;
          data[off] = r | 0; data[off + 1] = g | 0; data[off + 2] = b | 0; data[off + 3] = 204;
        }
      }
      function rasterTri(p0, p1, p2, v0, v1, v2) {
        var x0 = p0[0], y0 = p0[1], x1 = p1[0], y1 = p1[1], x2 = p2[0], y2 = p2[1];
        var minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
        var maxX = Math.min(iw - 1, Math.ceil(Math.max(x0, x1, x2)));
        var minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
        var maxY = Math.min(ih - 1, Math.ceil(Math.max(y0, y1, y2)));
        if (minX > maxX || minY > maxY) { return; }
        var den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        if (Math.abs(den) < 1e-6) { return; }
        var invDen = 1 / den;
        var a0 = y1 - y2, b0 = x2 - x1;
        var a1 = y2 - y0, b1 = x0 - x2;
        for (var py = minY; py <= maxY; py++) {
          var fy = py + 0.5 - y2;
          var rowBase = py * iw;
          for (var px = minX; px <= maxX; px++) {
            var fx = px + 0.5 - x2;
            var w0 = (a0 * fx + b0 * fy) * invDen;
            var w1 = (a1 * fx + b1 * fy) * invDen;
            var w2 = 1 - w0 - w1;
            if (w0 >= -1e-3 && w1 >= -1e-3 && w2 >= -1e-3) {
              writeContourPixel((rowBase + px) * 4, w0 * v0 + w1 * v1 + w2 * v2);
            }
          }
        }
      }
      for (var e = 0; e < md.elems.length; e++) {
        var el = md.elems[e];
        var nn = el.nodes ? el.nodes.length : 0;
        if (nn < 3) { continue; }
        var n0 = nodeById[el.nodes[0]], n1 = nodeById[el.nodes[1]], n2 = nodeById[el.nodes[2]];
        if (!n0 || !n1 || !n2) { continue; }
        var p0 = w2s(n0.x, n0.y), p1 = w2s(n1.x, n1.y), p2 = w2s(n2.x, n2.y);
        var v0 = nodeVal[n0.id], v1 = nodeVal[n1.id], v2 = nodeVal[n2.id];
        rasterTri(p0, p1, p2, v0, v1, v2);
        if (nn >= 4) {
          var n3 = nodeById[el.nodes[3]];
          if (n3) {
            rasterTri(p0, p2, w2s(n3.x, n3.y), v0, v2, nodeVal[n3.id]);
          }
        }
      }
      contourOffCtx.putImageData(img, 0, 0);
      ctx.drawImage(contourOffCanvas, 0, 0, cw, ch);
    }

    /* ---------- 2D / 3D 画布绘制 ---------- */
    function draw() {
      if (!canvas || !ctx) { return; }
      var cw = canvas.clientWidth || 800, ch = canvas.clientHeight || 600;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var isLight = document.body.classList.contains("light");
      ctx.fillStyle = isLight ? "#f4f6f9" : "#12151b";
      ctx.fillRect(0, 0, cw, ch);

      if (ui.view3d) {
        draw3D(cw, ch, isLight);
      } else {
        draw2D(cw, ch, isLight);
      }
      updateLegendUI();
      updateStatusBar();
    }

    function draw2D(cw, ch, isLight) {
      // 1. 背景坐标网格
      if (ui.showAxes) {
        var tl = s2w(0, 0), br = s2w(cw, ch);
        var step = ui.cam2d.scale > 40 ? 1 : (ui.cam2d.scale > 15 ? 2 : 5);
        ctx.strokeStyle = isLight ? "rgba(100,116,139,0.16)" : "rgba(148,163,184,0.10)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (var gx = Math.floor(tl[0] / step) * step; gx <= br[0]; gx += step) {
          var sx = w2s(gx, 0)[0];
          ctx.moveTo(sx, 0); ctx.lineTo(sx, ch);
        }
        for (var gy = Math.floor(br[1] / step) * step; gy <= tl[1]; gy += step) {
          var sy = w2s(0, gy)[1];
          ctx.moveTo(0, sy); ctx.lineTo(cw, sy);
        }
        ctx.stroke();
      }

      var showContour = isContourActive();
      var md = fnd.mesh && fnd.mesh.data;

      // 2. 筏板轮廓填充
      (fnd.rafts || []).forEach(function (r) {
        if (!r.pts || r.pts.length < 3) { return; }
        var isSel = ui.selected && ui.selected.type === "raft" && ui.selected.id === r.id;
        ctx.beginPath();
        r.pts.forEach(function (pt, idx) {
          var p = w2s(pt[0], pt[1]);
          if (idx === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); }
        });
        ctx.closePath();
        if (!showContour) {
          ctx.fillStyle = isSel ? "rgba(59,130,246,0.22)" : "rgba(59,130,246,0.10)";
          ctx.fill();
        }
        ctx.strokeStyle = isSel ? "#60a5fa" : (isLight ? "#1e40af" : "#60a5fa");
        ctx.lineWidth = isSel ? 2.5 : 1.8;
        ctx.stroke();

        // 板洞
        (r.holes || []).forEach(function (h) {
          ctx.beginPath();
          (h.pts || []).forEach(function (pt, idx) {
            var p = w2s(pt[0], pt[1]);
            if (idx === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); }
          });
          ctx.closePath();
          ctx.fillStyle = isLight ? "#f4f6f9" : "#12151b";
          ctx.fill();
          ctx.strokeStyle = "#ef4444";
          ctx.setLineDash([5, 3]);
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
        });

        // 拖拽顶点句柄
        if (ui.activeStep === 3 && isSel) {
          r.pts.forEach(function (pt) {
            var p = w2s(pt[0], pt[1]);
            ctx.fillStyle = "#3b82f6";
            ctx.fillRect(p[0] - 4, p[1] - 4, 8, 8);
          });
        }
      });

      // 3. 结果云图或有限元网格
      if (md && (showContour || ui.showMesh)) {
        var rng = showContour ? getContourRange() : null;
        var exceedSet = {};
        if (showContour && ui.showOverlay && fnd.results.verifications && fnd.results.verifications.bearing) {
          (fnd.results.verifications.bearing.exceedElems || []).forEach(function (id) { exceedSet[id] = true; });
        }
        var nodeById = {};
        md.nodes.forEach(function (n) { nodeById[n.id] = n; });
        var nodeVal = (showContour && (ui.contourMode !== "flat" || ui.showIsolines)) ? getNodalScalarMap() : null;
        var metaC = CONTOUR_META[ui.contourVar];

        if (showContour && ui.contourMode !== "flat" && nodeVal) {
          drawInterpolatedContour2D(cw, ch, md, nodeById, nodeVal, rng, metaC);
        }

        var meshPropMode = (ui.activeStep === 4 && ui.meshDisplay && ui.meshDisplay !== "none") ? ui.meshDisplay : null;
        var meshPropRng = meshPropMode ? getMeshDisplayRange() : null;
        var selMeshSet = {};
        if (ui.activeStep === 4 && ui.selectedMeshIds && ui.selectedMeshIds.length) {
          ui.selectedMeshIds.forEach(function (id) { selMeshSet[id] = true; });
        }
        if ((showContour && ui.contourMode === "flat") || ui.showMesh || meshPropMode || Object.keys(selMeshSet).length) {
          md.elems.forEach(function (el, idx) {
            ctx.beginPath();
            el.nodes.forEach(function (nid, k) {
              var nd = nodeById[nid];
              var p = w2s(nd.x, nd.y);
              if (k === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); }
            });
            ctx.closePath();
            if (showContour && ui.contourMode === "flat") {
              var val = getElemScalar(idx);
              if (metaC && metaC.diverging) {
                ctx.fillStyle = marginColor(val, rng.lo, rng.hi);
              } else {
                var t = (val - rng.lo) / Math.max(1e-9, rng.hi - rng.lo);
                ctx.fillStyle = (ui.contourVar === "pk" && exceedSet[el.id]) ? "rgba(220,38,38,0.88)" : jetColor(t);
              }
              ctx.globalAlpha = 0.78;
              ctx.fill();
              ctx.globalAlpha = 1.0;
            } else if (meshPropMode && meshPropRng) {
              var mv = meshPropMode === "k" ? Number(el.k || 0) : Math.round(Number(el.h || 0) * 1000);
              var span = meshPropRng.hi - meshPropRng.lo;
              var tm = span > 1e-6 ? ((mv - meshPropRng.lo) / span) : 0.35;
              ctx.fillStyle = jetColor(tm);
              ctx.globalAlpha = 0.50;
              ctx.fill();
              ctx.globalAlpha = 1.0;
            }
            if (selMeshSet[el.id]) {
              ctx.fillStyle = "rgba(56,189,248,0.34)";
              ctx.fill();
            }
            if (ui.showMesh || meshPropMode) {
              ctx.strokeStyle = selMeshSet[el.id] ? "#38bdf8"
                : (el.customOverride && ui.activeStep === 4 ? "rgba(245,158,11,0.75)" : (isLight ? "rgba(30,41,59,0.22)" : "rgba(226,232,240,0.16)"));
              ctx.lineWidth = selMeshSet[el.id] ? 2.2 : (el.customOverride && ui.activeStep === 4 ? 1.3 : 0.65);
              ctx.stroke();
            }
          });
          // 第4步显示 k 或板厚数值标注
          if (meshPropMode) {
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            md.elems.forEach(function (el) {
              var wPx = (el.dx || 1) * ui.cam2d.scale, hPx = (el.dy || 1) * ui.cam2d.scale;
              if (wPx < 22 || hPx < 14) { return; }
              var pc = w2s(el.cx, el.cy);
              var txt = meshPropMode === "k"
                ? (el.k >= 10000 && wPx < 38 ? (Math.round(el.k / 100) / 10) + "k" : String(Math.round(el.k)))
                : String(Math.round((el.h || 1) * 1000));
              var fSize = Math.max(8, Math.min(11, Math.floor(Math.min(wPx / 3.8, hPx / 1.8))));
              ctx.font = "600 " + fSize + "px sans-serif";
              ctx.fillStyle = el.customOverride ? "#f59e0b" : (isLight ? "#0f172a" : "#f8fafc");
              ctx.strokeStyle = isLight ? "rgba(255,255,255,0.82)" : "rgba(15,23,42,0.82)";
              ctx.lineWidth = 2.2;
              ctx.strokeText(txt, pc[0], pc[1]);
              ctx.fillText(txt, pc[0], pc[1]);
            });
            ctx.textAlign = "start";
            ctx.textBaseline = "alphabetic";
          }
        }

        // 3b. 等值线与线上数值标注（直接基于节点平均场做 Marching Squares，严格贴合平滑/色带云图与板边洞口）
        if (showContour && ui.showIsolines && nodeVal) {
          var nLevels = (ui.contourMode === "banded") ? 12 : 8;
          ctx.strokeStyle = isLight ? "rgba(15,23,42,0.55)" : "rgba(248,250,252,0.52)";
          ctx.lineWidth = 1.0;
          ctx.font = "9.5px sans-serif";
          for (var lv = 1; lv < nLevels; lv++) {
            var iso = rng.lo + (rng.hi - rng.lo) * (lv / nLevels);
            var labelCount = 0;
            for (var ei = 0; ei < md.elems.length; ei++) {
              var elI = md.elems[ei];
              var nnI = elI.nodes ? elI.nodes.length : 0;
              if (nnI < 3) { continue; }
              var cn = [], cv = [], okIso = true;
              for (var ci = 0; ci < nnI; ci++) {
                var ndI = nodeById[elI.nodes[ci]];
                if (!ndI) { okIso = false; break; }
                cn.push(ndI); cv.push(nodeVal[ndI.id]);
              }
              if (!okIso) { continue; }
              var ptsIso = [];
              for (var pi = 0; pi < nnI; pi++) {
                var pj = (pi + 1) % nnI;
                var va = cv[pi], vb = cv[pj];
                if ((va <= iso && vb > iso) || (vb <= iso && va > iso)) {
                  var f = (iso - va) / (vb - va);
                  ptsIso.push(w2s(cn[pi].x + (cn[pj].x - cn[pi].x) * f, cn[pi].y + (cn[pj].y - cn[pi].y) * f));
                }
              }
              if (ptsIso.length === 2) {
                ctx.beginPath();
                ctx.moveTo(ptsIso[0][0], ptsIso[0][1]);
                ctx.lineTo(ptsIso[1][0], ptsIso[1][1]);
                ctx.stroke();
                if (labelCount < 2 && (ei % 19 === (lv % 19))) {
                  labelCount++;
                  var mx = 0.5 * (ptsIso[0][0] + ptsIso[1][0]), my = 0.5 * (ptsIso[0][1] + ptsIso[1][1]);
                  var txt = Math.abs(iso) >= 100 ? String(Math.round(iso)) : iso.toFixed(1);
                  ctx.fillStyle = isLight ? "rgba(255,255,255,0.82)" : "rgba(15,23,42,0.82)";
                  ctx.fillRect(mx - 14, my - 6, 28, 12);
                  ctx.fillStyle = isLight ? "#0f172a" : "#f8fafc";
                  ctx.textAlign = "center";
                  ctx.fillText(txt, mx, my + 3);
                  ctx.textAlign = "start";
                }
              }
            }
          }
        }

        // 3c. 逐网格单元数值标注（严格与当前云图物理量一致，仅显示单行数值）
        if (showContour && ui.showCellVals) {
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          md.elems.forEach(function (el, idx) {
            var wPx = el.dx * ui.cam2d.scale, hPx = el.dy * ui.cam2d.scale;
            if (wPx < 22 || hPx < 16) { return; }
            var val = getElemScalar(idx);
            if (val == null || !isFinite(val)) { return; }
            var pc = w2s(el.cx, el.cy);
            var fSize = Math.max(8, Math.min(11, Math.floor(Math.min(wPx / 3.8, hPx / 1.9))));
            ctx.font = "600 " + fSize + "px sans-serif";
            var txt1 = (ui.contourVar === "crack") ? val.toFixed(2)
              : (Math.abs(val) >= 100 ? String(Math.round(val)) : val.toFixed(1));
            ctx.fillStyle = isLight ? "rgba(15,23,42,0.92)" : "rgba(255,255,255,0.95)";
            ctx.strokeStyle = isLight ? "rgba(255,255,255,0.75)" : "rgba(15,23,42,0.75)";
            ctx.lineWidth = 2.2;
            ctx.strokeText(txt1, pc[0], pc[1]);
            ctx.fillText(txt1, pc[0], pc[1]);
          });
          ctx.textAlign = "start";
          ctx.textBaseline = "alphabetic";
        }

        // 最大/最小值位置标注
        if (showContour && rng.maxIdx >= 0) {
          var maxEl = md.elems[rng.maxIdx], minEl = md.elems[rng.minIdx];
          var pMax = w2s(maxEl.cx, maxEl.cy), pMin = w2s(minEl.cx, minEl.cy);
          ctx.font = "bold 11px sans-serif";
          ctx.fillStyle = "#ef4444";
          ctx.fillText("MAX " + rng.rawHi.toFixed(2), pMax[0] + 6, pMax[1] - 4);
          ctx.fillStyle = "#38bdf8";
          ctx.fillText("MIN " + rng.rawLo.toFixed(2), pMin[0] + 6, pMin[1] + 12);
        }
      }

      // 3d. 互斥视图：SAFE 设计板带（原位弯矩/配筋曲线含数值 或 实配钢筋）
      if (ui.activeStep === 6 && ui.rebarViewMode === "strip") {
        drawStripsInSitu2D(isLight);
      }

      // 3e. 互斥视图：双层双向均匀配筋 + 局部附加补强（真实绘制钢筋）
      if (ui.activeStep === 6 && ui.rebarViewMode === "uniform") {
        drawUniformRebar2D(isLight);
      }

      // 4. 局部构件：加厚区、分区k、柱墩、集水坑、后浇带、地基梁、桩
      (fnd.thickenZones || []).forEach(function (tz) {
        ctx.beginPath();
        (tz.pts || []).forEach(function (pt, i) { var p = w2s(pt[0], pt[1]); if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
        ctx.closePath();
        ctx.fillStyle = "rgba(168,85,247,0.18)"; ctx.fill();
        ctx.strokeStyle = "#a855f7"; ctx.setLineDash([6, 3]); ctx.lineWidth = 1.4; ctx.stroke(); ctx.setLineDash([]);
      });
      (fnd.kZones || []).forEach(function (kz) {
        ctx.beginPath();
        (kz.pts || []).forEach(function (pt, i) { var p = w2s(pt[0], pt[1]); if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
        ctx.closePath();
        ctx.fillStyle = "rgba(20,184,166,0.14)"; ctx.fill();
        ctx.strokeStyle = "#14b8a6"; ctx.setLineDash([4, 4]); ctx.lineWidth = 1.3; ctx.stroke(); ctx.setLineDash([]);
      });
      (fnd.piers || []).forEach(function (pd) {
        var p1 = w2s(pd.x - pd.bx * 0.5, pd.y + pd.by * 0.5);
        var p2 = w2s(pd.x + pd.bx * 0.5, pd.y - pd.by * 0.5);
        ctx.fillStyle = "rgba(245,158,11,0.25)";
        ctx.fillRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
        ctx.strokeRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
        ctx.setLineDash([]);
      });
      (fnd.sumps || []).forEach(function (sp) {
        var p1 = w2s(sp.x - sp.lx * 0.5, sp.y + sp.ly * 0.5);
        var p2 = w2s(sp.x + sp.lx * 0.5, sp.y - sp.ly * 0.5);
        ctx.fillStyle = "rgba(6,182,212,0.28)";
        ctx.fillRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
        ctx.strokeStyle = "#06b6d4"; ctx.lineWidth = 1.6;
        ctx.strokeRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
      });
      (fnd.postPourStrips || []).forEach(function (st) {
        var a = w2s(st.x1, st.y1), b = w2s(st.x2, st.y2);
        ctx.strokeStyle = "#f43f5e"; ctx.lineWidth = Math.max(4, (st.width || 0.8) * ui.cam2d.scale * 0.5);
        ctx.setLineDash([8, 4]); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
      });
      (fnd.beams || []).forEach(function (bm) {
        var a = w2s(bm.x1, bm.y1), b = w2s(bm.x2, bm.y2);
        ctx.strokeStyle = "#fb923c"; ctx.lineWidth = Math.max(3, (bm.b || 0.5) * ui.cam2d.scale);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      });
      (fnd.piles || []).forEach(function (pl) {
        var p = w2s(pl.x, pl.y);
        var rad = Math.max(4, (pl.d || 0.6) * 0.5 * ui.cam2d.scale);
        ctx.beginPath(); ctx.arc(p[0], p[1], rad, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(16,185,129,0.35)"; ctx.fill();
        ctx.strokeStyle = "#10b981"; ctx.lineWidth = 1.5; ctx.stroke();
      });

      // 5. 柱/墙底截面 + 荷载圆点 + 冲切利用比叠加
      var punchById = {};
      if (fnd.results && fnd.results.verifications && fnd.results.verifications.punching) {
        fnd.results.verifications.punching.rows.forEach(function (r) { punchById[r.id] = r; });
      }
      var maxN = 1;
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
        var c = getSuperPointDisplayForce(sp);
        if (c && Math.abs(c.N) > maxN) { maxN = Math.abs(c.N); }
      });
      var selColSet = {};
      (ui.selectedCols || []).forEach(function (id) { selColSet[id] = true; });

      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
        var isDel = !!sp.deleted;
        var isSelC = !!selColSet[sp.id];
        var isModC = isSuperPointModified(sp);
        var p = w2s(sp.x, sp.y);
        var wpx = Math.max(6, (sp.bx || 0.5) * ui.cam2d.scale);
        var hpx = Math.max(6, (sp.by || 0.5) * ui.cam2d.scale);

        ctx.save();
        if (isDel) { ctx.globalAlpha = 0.25; }
        if (sp.kind === "wall" && sp.x1 != null && sp.x2 != null) {
          var wa = w2s(sp.x1, sp.y1), wb = w2s(sp.x2, sp.y2);
          ctx.strokeStyle = isLight ? "#1e293b" : "#e2e8f0";
          ctx.lineWidth = Math.max(5, (sp.t || 0.25) * ui.cam2d.scale);
          ctx.lineCap = "butt";
          ctx.beginPath(); ctx.moveTo(wa[0], wa[1]); ctx.lineTo(wb[0], wb[1]); ctx.stroke();
          if (isSelC) {
            ctx.globalAlpha = 1.0;
            ctx.strokeStyle = "#38bdf8";
            ctx.lineWidth = Math.max(8, (sp.t || 0.25) * ui.cam2d.scale + 4);
            ctx.setLineDash([5, 3]);
            ctx.beginPath(); ctx.moveTo(wa[0], wa[1]); ctx.lineTo(wb[0], wb[1]); ctx.stroke();
            ctx.setLineDash([]);
          }
        } else {
          ctx.fillStyle = isLight ? "#1e293b" : "#e2e8f0";
          ctx.fillRect(p[0] - wpx * 0.5, p[1] - hpx * 0.5, wpx, hpx);
          if (isDel) {
            ctx.strokeStyle = "#94a3b8"; ctx.lineWidth = 1.1; ctx.setLineDash([3, 2]);
            ctx.strokeRect(p[0] - wpx * 0.5, p[1] - hpx * 0.5, wpx, hpx);
            ctx.setLineDash([]);
          }
          if (isSelC) {
            ctx.globalAlpha = 1.0;
            ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 2.4;
            ctx.strokeRect(p[0] - wpx * 0.5 - 3, p[1] - hpx * 0.5 - 3, wpx + 6, hpx + 6);
          }
        }
        ctx.restore();

        if (ui.showLoads && ui.activeStep <= 4 && !showContour) {
          var c = getSuperPointDisplayForce(sp);
          var N = c ? c.N : 0;
          if (Math.abs(N) > 1e-3 || isDel) {
            var rad = 6 + 14 * Math.sqrt(Math.abs(N) / maxN);
            ctx.beginPath(); ctx.arc(p[0], p[1], rad, 0, Math.PI * 2);
            if (isDel) {
              ctx.fillStyle = "rgba(148,163,184,0.16)";
              ctx.fill();
              ctx.strokeStyle = "#94a3b8"; ctx.lineWidth = 1.1; ctx.setLineDash([3, 2]); ctx.stroke(); ctx.setLineDash([]);
            } else {
              ctx.fillStyle = isModC ? "rgba(245,158,11,0.22)" : (N >= 0 ? "rgba(239,68,68,0.22)" : "rgba(59,130,246,0.22)");
              ctx.fill();
              ctx.strokeStyle = isModC ? "#f59e0b" : (N >= 0 ? "#ef4444" : "#3b82f6");
              ctx.lineWidth = isModC ? 1.7 : 1.2;
              ctx.stroke();
              if (isModC) {
                ctx.beginPath(); ctx.arc(p[0], p[1], rad + 3, 0, Math.PI * 2);
                ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.0; ctx.setLineDash([3, 2]); ctx.stroke(); ctx.setLineDash([]);
              }
            }
            if (ui.showLabels) {
              ctx.font = (isModC && !isDel ? "bold " : "") + "10.5px sans-serif";
              ctx.fillStyle = isDel ? "#94a3b8" : (isModC ? "#f59e0b" : (isLight ? "#b91c1c" : "#fca5a5"));
              var lblN = Math.round(N) + "kN" + (isDel ? " (删)" : (isModC ? " [改]" : ""));
              ctx.fillText(lblN, p[0] + rad + 2, p[1] + 3);
            }
          }
        }

        // 冲切利用比叠加 + 选中柱临界截面虚线框
        var pr = punchById[sp.id];
        if (showContour && ui.showOverlay && pr) {
          ctx.font = "bold 10.5px sans-serif";
          ctx.fillStyle = pr.pass ? "#10b981" : "#ef4444";
          ctx.fillText("冲" + pr.ratio.toFixed(2), p[0] + wpx * 0.5 + 3, p[1] - 4);
          if (ui.selectedPunchId === sp.id) {
            var cp1 = w2s(sp.x - pr.cx1 * 0.5, sp.y + pr.cy1 * 0.5);
            var cp2 = w2s(sp.x + pr.cx1 * 0.5, sp.y - pr.cy1 * 0.5);
            ctx.strokeStyle = pr.pass ? "#38bdf8" : "#ef4444";
            ctx.lineWidth = 2; ctx.setLineDash([6, 3]);
            ctx.strokeRect(cp1[0], cp1[1], cp2[0] - cp1[0], cp2[1] - cp1[1]);
            ctx.setLineDash([]);
          }
        }
      });

      // 6. 偏心距合力点与形心标记
      if (showContour && ui.showOverlay && fnd.results.verifications && fnd.results.verifications.eccentricity) {
        var ec = fnd.results.verifications.eccentricity;
        var pc = w2s(ec.centroid[0], ec.centroid[1]);
        var pf = w2s(ec.forceCenter[0], ec.forceCenter[1]);
        ctx.strokeStyle = "#eab308"; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(pc[0] - 6, pc[1]); ctx.lineTo(pc[0] + 6, pc[1]);
        ctx.moveTo(pc[0], pc[1] - 6); ctx.lineTo(pc[0], pc[1] + 6); ctx.stroke();
        ctx.fillStyle = "#f97316"; ctx.beginPath(); ctx.arc(pf[0], pf[1], 4, 0, Math.PI * 2); ctx.fill();
      }

      // 7. 剖切线
      if (ui.activeCut) {
        var ca = w2s(ui.activeCut.x1, ui.activeCut.y1), cb = w2s(ui.activeCut.x2, ui.activeCut.y2);
        ctx.strokeStyle = "#f43f5e"; ctx.lineWidth = 2.2; ctx.setLineDash([8, 4]);
        ctx.beginPath(); ctx.moveTo(ca[0], ca[1]); ctx.lineTo(cb[0], cb[1]); ctx.stroke(); ctx.setLineDash([]);
      }

      // 8. 橡皮筋预览与捕捉点
      if (ui.draftPts.length && ui.snapPt) {
        var p0 = w2s(ui.draftPts[0][0], ui.draftPts[0][1]);
        var pm = w2s(ui.snapPt.x, ui.snapPt.y);
        ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 1.6; ctx.setLineDash([5, 3]);
        if (ui.tool === "rect" || ui.tool === "hole" || ui.tool === "thicken" || ui.tool === "kzone" || ui.tool === "addZone") {
          ctx.strokeRect(Math.min(p0[0], pm[0]), Math.min(p0[1], pm[1]), Math.abs(pm[0] - p0[0]), Math.abs(pm[1] - p0[1]));
        } else {
          ctx.beginPath();
          ui.draftPts.forEach(function (pt, idx) { var sp = w2s(pt[0], pt[1]); if (idx) { ctx.lineTo(sp[0], sp[1]); } else { ctx.moveTo(sp[0], sp[1]); } });
          ctx.lineTo(pm[0], pm[1]);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      if (ui.snapPt && ui.tool !== "select") {
        var sn = w2s(ui.snapPt.x, ui.snapPt.y);
        ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(sn[0], sn[1], 5, 0, Math.PI * 2); ctx.stroke();
      }

      // 8a. 第3步自动外包实时预览轮廓（拖动外挑/锯齿/凹口拉杆动态显示）
      if (ui.activeStep === 3 && ui.autoOutlineCfg && ui.autoOutlineCfg.previewOn && RF && typeof RF.previewAutoOutline === "function") {
        var pvDraw = RF.previewAutoOutline(fnd, ui.autoOutlineCfg.cantilever, ui.autoOutlineCfg);
        if (pvDraw && pvDraw.ok && pvDraw.items && pvDraw.items.length) {
          ctx.save();
          pvDraw.items.forEach(function (it) {
            if (!it.pts || it.pts.length < 3) { return; }
            ctx.beginPath();
            it.pts.forEach(function (pt, idx) {
              var sp = w2s(pt[0], pt[1]);
              if (idx) { ctx.lineTo(sp[0], sp[1]); } else { ctx.moveTo(sp[0], sp[1]); }
            });
            ctx.closePath();
            ctx.fillStyle = "rgba(6,182,212,0.14)";
            ctx.fill();
            ctx.strokeStyle = "#06b6d4";
            ctx.lineWidth = 2.2;
            ctx.setLineDash([7, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
            // 顶点圆点
            ctx.fillStyle = "#06b6d4";
            it.pts.forEach(function (pt) {
              var sp = w2s(pt[0], pt[1]);
              ctx.beginPath(); ctx.arc(sp[0], sp[1], 3.2, 0, Math.PI * 2); ctx.fill();
            });
            // 预览中庭洞口
            (it.holes || []).forEach(function (hp) {
              if (!hp || hp.length < 3) { return; }
              ctx.beginPath();
              hp.forEach(function (pt, idx) {
                var sp = w2s(pt[0], pt[1]);
                if (idx) { ctx.lineTo(sp[0], sp[1]); } else { ctx.moveTo(sp[0], sp[1]); }
              });
              ctx.closePath();
              ctx.fillStyle = "rgba(245,158,11,0.16)";
              ctx.fill();
              ctx.strokeStyle = "#f59e0b";
              ctx.lineWidth = 1.8;
              ctx.setLineDash([5, 3]);
              ctx.stroke();
              ctx.setLineDash([]);
            });
          });
          ctx.restore();
        }
      }

      // 8b. 框选虚线矩形（第2步框选上部构件 / 第4步框选网格单元）
      if (ui.boxSelect) {
        var bx0 = Math.min(ui.boxSelect.sx0, ui.boxSelect.sx1);
        var by0 = Math.min(ui.boxSelect.sy0, ui.boxSelect.sy1);
        var bw = Math.abs(ui.boxSelect.sx1 - ui.boxSelect.sx0);
        var bh = Math.abs(ui.boxSelect.sy1 - ui.boxSelect.sy0);
        if (bw > 3 || bh > 3) {
          ctx.fillStyle = "rgba(56,189,248,0.14)";
          ctx.fillRect(bx0, by0, bw, bh);
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 1.4;
          ctx.setLineDash([5, 3]);
          ctx.strokeRect(bx0, by0, bw, bh);
          ctx.setLineDash([]);
        }
      }

      // 9. 非云图配筋模式底部图例说明条
      if (ui.activeStep === 6 && ui.rebarViewMode !== "contour") {
        drawRebarModeCaption2D(cw, ch, isLight);
      }
    }

    /* ---------- 板带原位弯矩/配筋曲线（含数值标注）与真实钢筋绘制 ---------- */
    function pickKeyStations(vals, xs, ys, minGapPx) {
      var n = vals.length;
      if (!n) { return []; }
      var chosen = [];
      function canPlace(idx) {
        for (var c = 0; c < chosen.length; c++) {
          var j = chosen[c];
          if (Math.hypot(xs[idx] - xs[j], ys[idx] - ys[j]) < minGapPx) { return false; }
        }
        return true;
      }
      // 1. 全局最大点优先
      var maxIdx = 0;
      for (var i = 1; i < n; i++) {
        if (Math.abs(vals[i]) > Math.abs(vals[maxIdx])) { maxIdx = i; }
      }
      if (Math.abs(vals[maxIdx]) > 1e-4) { chosen.push(maxIdx); }
      // 2. 局部极大值点按幅值降序
      var peaks = [];
      for (var k = 1; k < n - 1; k++) {
        var a = Math.abs(vals[k]);
        if (a >= Math.abs(vals[k - 1]) && a >= Math.abs(vals[k + 1]) && a > 1e-4) {
          peaks.push({ idx: k, val: a });
        }
      }
      peaks.sort(function (p, q) { return q.val - p.val; });
      for (var p = 0; p < peaks.length; p++) {
        if (canPlace(peaks[p].idx)) { chosen.push(peaks[p].idx); }
      }
      // 3. 端点与等距补点（避免整条曲线只有 1 个数）
      if (canPlace(0) && Math.abs(vals[0]) > 1e-4) { chosen.push(0); }
      if (n > 1 && canPlace(n - 1) && Math.abs(vals[n - 1]) > 1e-4) { chosen.push(n - 1); }
      for (var m = 1; m < n - 1; m++) {
        if (canPlace(m) && Math.abs(vals[m]) > 1e-4) { chosen.push(m); }
      }
      return chosen;
    }

    function drawBarWithHooks(x1, y1, x2, y2, nx, ny, hookPx, lw, col, dash) {
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = lw;
      if (dash && dash.length) { ctx.setLineDash(dash); }
      ctx.beginPath();
      ctx.moveTo(x1 + nx * hookPx, y1 + ny * hookPx);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.lineTo(x2 + nx * hookPx, y2 + ny * hookPx);
      ctx.stroke();
      ctx.restore();
    }

    function drawDistLine(ax, ay, bx, by, ux, uy, col, labelTxt, bgPill) {
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      // 45° 建筑起止短斜线
      var tk = 5;
      var tx = (ux + (-(by - ay) / Math.max(1, Math.hypot(bx - ax, by - ay)))) * 0.7;
      var ty = (uy + ((bx - ax) / Math.max(1, Math.hypot(bx - ax, by - ay)))) * 0.7;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(ax - tx * tk, ay - ty * tk); ctx.lineTo(ax + tx * tk, ay + ty * tk);
      ctx.moveTo(bx - tx * tk, by - ty * tk); ctx.lineTo(bx + tx * tk, by + ty * tk);
      ctx.stroke();
      // 端点圆点
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(ax, ay, 2.2, 0, Math.PI * 2); ctx.arc(bx, by, 2.2, 0, Math.PI * 2); ctx.fill();
      if (labelTxt) {
        drawPillLabel(labelTxt, 0.5 * (ax + bx), 0.5 * (ay + by), col, bgPill, "600 9.5px sans-serif", "center");
      }
      ctx.restore();
    }

    function drawStripsInSitu2D(isLight) {
      var mode = ui.stripDisplay && ui.stripDisplay !== "none" ? ui.stripDisplay : "X";
      var stripResList = (fnd.results && fnd.results.rebar && fnd.results.rebar.strips) || [];
      var list = stripResList.length ? stripResList : (fnd.strips || []);
      var visible = list.filter(function (st) { return shouldShowStrip(st, mode); });
      if (!visible.length) {
        ctx.save();
        drawPillLabel("当前方向暂无板带，请点击顶部「自动板带」或「画板带」", (canvas.clientWidth || 800) * 0.5, 34,
          isLight ? "#1e293b" : "#f8fafc", isLight ? "rgba(255,255,255,0.9)" : "rgba(15,23,42,0.9)", "600 12px sans-serif", "center");
        ctx.restore();
        return;
      }

      var content = ui.stripContent || "moment"; // "moment" | "rebarCurve" | "actualRebar"
      var face = ui.stripFace || "both";         // "both" | "bot" | "top"
      var pillBg = isLight ? "rgba(255,255,255,0.90)" : "rgba(15,23,42,0.90)";
      var baseLineCol = isLight ? "rgba(30,41,59,0.55)" : "rgba(226,232,240,0.50)";

      // 统一幅值比例尺，使柱上/跨中板带弯矩与配筋曲线直观可比
      var globalMaxM = 1, globalMaxAs = 100;
      visible.forEach(function (st) {
        (st.stations || []).forEach(function (pt) {
          if (face !== "top") { globalMaxM = Math.max(globalMaxM, Math.abs(pt.mBot || 0)); globalMaxAs = Math.max(globalMaxAs, pt.asBot || 0, pt.asProvBot || 0); }
          if (face !== "bot") { globalMaxM = Math.max(globalMaxM, Math.abs(pt.mTop || 0)); globalMaxAs = Math.max(globalMaxAs, pt.asTop || 0, pt.asProvTop || 0); }
        });
      });

      var baseSpecAll = fnd.results && fnd.results.rebar && fnd.results.rebar.grouped && fnd.results.rebar.grouped.base;
      var rbTag = (fnd.results && fnd.results.rebar && fnd.results.rebar.grouped && fnd.results.rebar.grouped.tag) ||
        ((RF.REBAR && RF.REBAR[fnd.params && fnd.params.rebar]) || { tag: "C" }).tag;

      // 提取与当前板带方向垂直的柱网轴线，用于实配钢筋模式下的附加筋距轴线定位
      function getCrossAxes(dir) {
        var pts = (fnd.loads && fnd.loads.superPoints) || [];
        var coords = pts.map(function (sp) { return dir === "Y" ? sp.y : sp.x; });
        var sorted = coords.slice().sort(function (a, b) { return a - b; });
        var groups = [];
        sorted.forEach(function (v) {
          if (!groups.length || v - groups[groups.length - 1].avg > 0.45) {
            groups.push({ sum: v, cnt: 1, avg: v });
          } else {
            var g = groups[groups.length - 1];
            g.sum += v; g.cnt += 1; g.avg = g.sum / g.cnt;
          }
        });
        return groups.map(function (g, i) {
          var lbl = dir === "Y"
            ? (i < 26 ? String.fromCharCode(65 + i) : ("Y" + (i + 1)))
            : String(i + 1);
          return { coord: g.avg, label: lbl };
        });
      }

      function pickLocalBarSpec(asReq, minDia, preferSpacing) {
        var dias = RF.BAR_DIAS || [12, 14, 16, 18, 20, 22, 25, 28, 32];
        var sps = RF.BAR_SPACINGS || [100, 120, 150, 180, 200];
        // 优先匹配与通长筋相同的间距，便于施工间隔布置
        if (preferSpacing) {
          for (var pi = 0; pi < dias.length; pi++) {
            var pd = dias[pi];
            if (pd < (minDia || 12)) { continue; }
            var pArea = Math.PI * pd * pd * 0.25 * (1000 / preferSpacing);
            if (pArea >= asReq - 1e-3) {
              return { dia: pd, spacing: preferSpacing, area: Math.round(pArea * 10) / 10, text: rbTag + pd + "@" + preferSpacing };
            }
          }
        }
        var best = null;
        for (var i = 0; i < dias.length; i++) {
          var d = dias[i];
          if (d < (minDia || 12)) { continue; }
          for (var j = sps.length - 1; j >= 0; j--) {
            var s = sps[j];
            var area = Math.PI * d * d * 0.25 * (1000 / s);
            if (area >= asReq - 1e-3) {
              if (!best || area < best.area) {
                best = { dia: d, spacing: s, area: Math.round(area * 10) / 10, text: rbTag + d + "@" + s };
              }
            }
          }
        }
        if (best) { return best; }
        var dMax = dias[dias.length - 1], sMin = sps[0];
        return { dia: dMax, spacing: sMin, area: Math.round(Math.PI * dMax * dMax * 0.25 * (1000 / sMin) * 10) / 10, text: rbTag + dMax + "@" + sMin };
      }

      // 在板带实配钢筋模式下绘制贯穿全板的轴线与轴号圆圈，作为附加筋定位基准
      if (content === "actualRebar" && visible.length) {
        var axisDir = visible[0].dir === "Y" ? "Y" : "X";
        var crossAxes = getCrossAxes(axisDir);
        var raftPtsAll = (fnd.rafts || []).reduce(function (a, r) { return a.concat(r.pts || []); }, []);
        var raftBBAll = raftPtsAll.length ? RF.polyBBox(raftPtsAll) : { minX: 0, maxX: 10, minY: 0, maxY: 10 };
        ctx.save();
        crossAxes.forEach(function (ax) {
          var pA = axisDir === "X" ? w2s(ax.coord, raftBBAll.minY - 0.9) : w2s(raftBBAll.minX - 0.9, ax.coord);
          var pB = axisDir === "X" ? w2s(ax.coord, raftBBAll.maxY + 0.9) : w2s(raftBBAll.maxX + 0.9, ax.coord);
          ctx.strokeStyle = isLight ? "rgba(220,38,38,0.28)" : "rgba(248,113,113,0.24)";
          ctx.lineWidth = 0.85;
          ctx.setLineDash([10, 4, 2, 4]);
          ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.stroke();
          ctx.setLineDash([]);
          // 轴号圆圈气泡
          var rad = 9;
          var cxB = pA[0] + (axisDir === "Y" ? -rad : 0);
          var cyB = pA[1] + (axisDir === "X" ? rad : 0);
          ctx.fillStyle = isLight ? "#ffffff" : "#0f172a";
          ctx.strokeStyle = isLight ? "#dc2626" : "#f87171";
          ctx.lineWidth = 1.1;
          ctx.beginPath(); ctx.arc(cxB, cyB, rad, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.fillStyle = isLight ? "#dc2626" : "#f87171";
          ctx.font = "700 9.5px sans-serif";
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(ax.label, cxB, cyB + 0.5);
        });
        ctx.restore();
      }

      // 绘制 CAD 风格定位尺寸段（含延伸线、45°短斜线、毫米数值）
      function drawAxisDimSegment(xBar1, yBar1, xBar2, yBar2, offTrackPx, snx, sny, sux, suy, col, dimText, bgPill) {
        var d1x = xBar1 + snx * offTrackPx, d1y = yBar1 + sny * offTrackPx;
        var d2x = xBar2 + snx * offTrackPx, d2y = yBar2 + sny * offTrackPx;
        var sgn = offTrackPx >= 0 ? 1 : -1;
        var segLenPx = Math.hypot(d2x - d1x, d2y - d1y);
        if (segLenPx < 6) { return; }
        ctx.save();
        // 延伸线（从钢筋/轴线位置引至尺寸线，略超出 3px）
        ctx.strokeStyle = col; ctx.lineWidth = 0.75; ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.moveTo(xBar1, yBar1); ctx.lineTo(d1x + snx * sgn * 3, d1y + sny * sgn * 3);
        ctx.moveTo(xBar2, yBar2); ctx.lineTo(d2x + snx * sgn * 3, d2y + sny * sgn * 3);
        ctx.stroke();
        // 尺寸主线
        ctx.lineWidth = 0.95; ctx.globalAlpha = 1.0;
        ctx.beginPath(); ctx.moveTo(d1x, d1y); ctx.lineTo(d2x, d2y); ctx.stroke();
        // 45° 建筑起止短斜线
        var tk = 3.8;
        var tx = (sux + snx) * 0.707, ty = (suy + sny) * 0.707;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(d1x - tx * tk, d1y - ty * tk); ctx.lineTo(d1x + tx * tk, d1y + ty * tk);
        ctx.moveTo(d2x - tx * tk, d2y - ty * tk); ctx.lineTo(d2x + tx * tk, d2y + ty * tk);
        ctx.stroke();
        ctx.restore();
        drawPillLabel(dimText, 0.5 * (d1x + d2x), 0.5 * (d1y + d2y), col, bgPill, "600 9px sans-serif", "center");
      }

      // 从板带站点提取附加筋连续区段（相对通长筋缺口 > 10 mm²/m，并外延锚固长度 la）
      function extractStripExtraSegs(st, ux, uy, L, sts, reqKey, baseSpec) {
        if (!sts || sts.length < 2 || !baseSpec) { return []; }
        var baseArea = Number(baseSpec.area || 0);
        var raw = [];
        var start = -1, maxDef = 0;
        for (var i = 0; i <= sts.length; i++) {
          var def = i < sts.length ? (Number(sts[i][reqKey] || 0) - baseArea) : -1;
          if (def > 10) {
            if (start < 0) { start = i; maxDef = def; }
            else if (def > maxDef) { maxDef = def; }
          } else if (start >= 0) {
            var s0 = sts[start].s, s1 = sts[i - 1].s;
            var spec = pickLocalBarSpec(maxDef, 12, baseSpec.spacing);
            var la = Math.max(0.5, Math.round(35 * spec.dia / 1000 * 100) / 100);
            var e0 = Math.max(0, Math.round((s0 - la) * 20) / 20);
            var e1 = Math.min(L, Math.round((s1 + la) * 20) / 20);
            raw.push({ s0: e0, s1: e1, maxDef: maxDef, spec: spec, la: la });
            start = -1; maxDef = 0;
          }
        }
        if (!raw.length) { return []; }
        // 相邻间隔 < 0.5m 自动合并为一段附加筋，符合施工习惯
        var merged = [raw[0]];
        for (var k = 1; k < raw.length; k++) {
          var prev = merged[merged.length - 1], cur = raw[k];
          if (cur.s0 - prev.s1 < 0.5) {
            prev.s1 = Math.max(prev.s1, cur.s1);
            if (cur.maxDef > prev.maxDef) { prev.maxDef = cur.maxDef; prev.spec = cur.spec; prev.la = cur.la; }
          } else {
            merged.push(cur);
          }
        }
        return merged;
      }

      visible.forEach(function (st) {
        var dx = st.x2 - st.x1, dy = st.y2 - st.y1;
        var L = Math.hypot(dx, dy);
        if (L < 0.1) { return; }
        var ux = dx / L, uy = dy / L;
        var nx = -uy, ny = ux; // X向板带: (0,1) 朝上；Y向板带: (-1,0) 朝左
        var hw = (st.width || 2.0) * 0.5;
        var corners = [
          w2s(st.x1 + nx * hw, st.y1 + ny * hw), w2s(st.x2 + nx * hw, st.y2 + ny * hw),
          w2s(st.x2 - nx * hw, st.y2 - ny * hw), w2s(st.x1 - nx * hw, st.y1 - ny * hw)
        ];
        var isAct = ui.activeStripId === st.id;
        var kindCol = st.kind === "column" ? (isLight ? "#2563eb" : "#60a5fa") : (st.kind === "middle" ? (isLight ? "#059669" : "#34d399") : "#f59e0b");

        // 板带边界底色与虚线边框
        ctx.save();
        ctx.beginPath();
        corners.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
        ctx.closePath();
        ctx.fillStyle = isAct ? "rgba(250,204,21,0.16)" : (st.kind === "column" ? "rgba(59,130,246,0.06)" : (st.kind === "middle" ? "rgba(16,185,129,0.05)" : "rgba(245,158,11,0.07)"));
        ctx.fill();
        ctx.strokeStyle = isAct ? "#eab308" : kindCol;
        ctx.lineWidth = isAct ? 2.0 : 0.9;
        ctx.setLineDash(isAct ? [] : [5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        // 零基线（板带中心线）
        var a0 = w2s(st.x1, st.y1), b0 = w2s(st.x2, st.y2);
        if (content !== "actualRebar") {
          ctx.save();
          ctx.strokeStyle = baseLineCol;
          ctx.lineWidth = 1.0;
          ctx.beginPath(); ctx.moveTo(a0[0], a0[1]); ctx.lineTo(b0[0], b0[1]); ctx.stroke();
          ctx.restore();
        }

        // 屏幕法向单位向量（用于标签偏移和弯钩）
        var snx = nx, sny = -ny;
        var slen = Math.hypot(snx, sny) || 1;
        snx /= slen; sny /= slen;
        var sux = ux, suy = -uy;
        var sulen = Math.hypot(sux, suy) || 1;
        sux /= sulen; suy /= sulen;

        var sts = st.stations || [];
        var ampW = Math.max(0.45, hw * (face === "both" ? 0.80 : 0.92));

        // 板带名称标签置于起点外侧，不遮挡曲线数值
        var titleTag = (st.id || "") + " " + (st.kind === "column" ? "柱上" : (st.kind === "middle" ? "跨中" : "自定义")) + " " + Number(st.width || 0).toFixed(1) + "m";
        if (ui.showLabels) {
          var tAlign = st.dir === "Y" ? "center" : "right";
          var tx = a0[0] - sux * 8, ty = a0[1] - suy * 8;
          drawPillLabel(titleTag, tx, ty, isAct ? (isLight ? "#a16207" : "#facc15") : kindCol, pillBg, (isAct ? "700 " : "600 ") + "10px sans-serif", tAlign);
        }

        if (content === "moment" && sts.length >= 2) {
          // 弯矩曲线：底受拉(mBot)绘向 -n 侧（下/右），顶受拉(mTop)绘向 +n 侧（上/左）
          function plotMomentSide(field, signDir, strokeCol, fillCol, tagPrefix) {
            var basePts = [], curvePts = [], vals = [], cxArr = [], cyArr = [];
            sts.forEach(function (pt) {
              var v = Math.max(0, Number(pt[field] || 0));
              var offW = (v / globalMaxM) * ampW * signDir;
              var pb = w2s(pt.x, pt.y);
              var pc = w2s(pt.x + nx * offW, pt.y + ny * offW);
              basePts.push(pb); curvePts.push(pc); vals.push(v); cxArr.push(pc[0]); cyArr.push(pc[1]);
            });
            // 填充
            ctx.save();
            ctx.beginPath();
            basePts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
            for (var i = curvePts.length - 1; i >= 0; i--) { ctx.lineTo(curvePts[i][0], curvePts[i][1]); }
            ctx.closePath();
            ctx.fillStyle = fillCol; ctx.fill();
            // 曲线描边
            ctx.beginPath();
            curvePts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
            ctx.strokeStyle = strokeCol; ctx.lineWidth = isAct ? 2.4 : 1.75; ctx.stroke();
            ctx.restore();
            // 曲线关键点数值标注（防重叠）
            var pick = pickKeyStations(vals, cxArr, cyArr, 46);
            pick.forEach(function (idx) {
              var v = vals[idx];
              if (v < globalMaxM * 0.03) { return; }
              var px = cxArr[idx], py = cyArr[idx];
              ctx.fillStyle = strokeCol;
              ctx.beginPath(); ctx.arc(px, py, 2.3, 0, Math.PI * 2); ctx.fill();
              var lbl = (tagPrefix && idx === pick[0] ? tagPrefix : "") + formatValShort(v);
              var lx = px + snx * signDir * 9;
              var ly = py + sny * signDir * 9;
              drawPillLabel(lbl, lx, ly, strokeCol, pillBg, "600 9.5px sans-serif", "center");
            });
          }
          var botDir = (face === "bot") ? 1 : -1;
          if (face !== "top") {
            plotMomentSide("mBot", botDir, isLight ? "#1d4ed8" : "#60a5fa", isLight ? "rgba(37,99,235,0.20)" : "rgba(59,130,246,0.28)", "底");
          }
          if (face !== "bot") {
            plotMomentSide("mTop", 1, isLight ? "#b91c1c" : "#f87171", isLight ? "rgba(220,38,38,0.18)" : "rgba(239,68,68,0.24)", "顶");
          }
        } else if (content === "rebarCurve" && sts.length >= 2) {
          // 配筋曲线：所需 As (实线+填充) vs 实配 As (虚线)，缺口标红，并显示数值
          function plotRebarSide(reqKey, provKey, signDir, reqCol, reqFill, provCol, tagPrefix) {
            var basePts = [], reqPts = [], provPts = [], vals = [], cxArr = [], cyArr = [], pVals = [];
            sts.forEach(function (pt) {
              var vr = Math.max(0, Number(pt[reqKey] || 0));
              var vp = Math.max(0, Number(pt[provKey] || 0));
              var pb = w2s(pt.x, pt.y);
              var pr = w2s(pt.x + nx * (vr / globalMaxAs) * ampW * signDir, pt.y + ny * (vr / globalMaxAs) * ampW * signDir);
              var pp = w2s(pt.x + nx * (vp / globalMaxAs) * ampW * signDir, pt.y + ny * (vp / globalMaxAs) * ampW * signDir);
              basePts.push(pb); reqPts.push(pr); provPts.push(pp); vals.push(vr); pVals.push(vp); cxArr.push(pr[0]); cyArr.push(pr[1]);
            });
            ctx.save();
            // 所需 As 面积填充
            ctx.beginPath();
            basePts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
            for (var i = reqPts.length - 1; i >= 0; i--) { ctx.lineTo(reqPts[i][0], reqPts[i][1]); }
            ctx.closePath();
            ctx.fillStyle = reqFill; ctx.fill();
            // 缺口警示（所需 > 实配）
            for (var k = 0; k < sts.length - 1; k++) {
              if (vals[k] > pVals[k] + 5 || vals[k + 1] > pVals[k + 1] + 5) {
                ctx.beginPath();
                ctx.moveTo(provPts[k][0], provPts[k][1]); ctx.lineTo(reqPts[k][0], reqPts[k][1]);
                ctx.lineTo(reqPts[k + 1][0], reqPts[k + 1][1]); ctx.lineTo(provPts[k + 1][0], provPts[k + 1][1]);
                ctx.closePath();
                ctx.fillStyle = "rgba(239,68,68,0.42)"; ctx.fill();
              }
            }
            // 所需 As 实线
            ctx.beginPath();
            reqPts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
            ctx.strokeStyle = reqCol; ctx.lineWidth = isAct ? 2.2 : 1.65; ctx.stroke();
            // 实配 As 虚线
            ctx.beginPath();
            provPts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
            ctx.strokeStyle = provCol; ctx.lineWidth = 1.6; ctx.setLineDash([5, 3]); ctx.stroke(); ctx.setLineDash([]);
            ctx.restore();
            // 数值标注（所需 As 峰值与等距点）
            var pick = pickKeyStations(vals, cxArr, cyArr, 48);
            pick.forEach(function (idx) {
              var vr = vals[idx], vp = pVals[idx];
              var px = cxArr[idx], py = cyArr[idx];
              ctx.fillStyle = vr > vp + 5 ? "#ef4444" : reqCol;
              ctx.beginPath(); ctx.arc(px, py, 2.3, 0, Math.PI * 2); ctx.fill();
              var lbl = (tagPrefix && idx === pick[0] ? tagPrefix : "") + Math.round(vr) + (idx === pick[0] ? ("/" + Math.round(vp)) : "");
              drawPillLabel(lbl, px + snx * signDir * 9, py + sny * signDir * 9, vr > vp + 5 ? "#ef4444" : reqCol, pillBg, "600 9.5px sans-serif", "center");
            });
          }
          var botDirR = (face === "bot") ? 1 : -1;
          if (face !== "top") {
            plotRebarSide("asBot", "asProvBot", botDirR, isLight ? "#1d4ed8" : "#60a5fa", isLight ? "rgba(37,99,235,0.18)" : "rgba(59,130,246,0.24)", isLight ? "#059669" : "#34d399", "底");
          }
          if (face !== "bot") {
            plotRebarSide("asTop", "asProvTop", 1, isLight ? "#7e22ce" : "#c084fc", isLight ? "rgba(147,51,234,0.16)" : "rgba(168,85,247,0.22)", isLight ? "#0d9488" : "#2dd4bf", "顶");
          }
        } else if (content === "actualRebar") {
          // 实配钢筋：按工程板带施工图表达——上通长、上附加、下通长、下附加，附加筋绘出距轴线的定位尺寸(mm)
          var stAxesRaw = getCrossAxes(st.dir === "Y" ? "Y" : "X");
          var stripAxes = stAxesRaw.map(function (ax) {
            var axPt = st.dir === "Y" ? { x: st.x1, y: ax.coord } : { x: ax.coord, y: st.y1 };
            var sAx = (axPt.x - st.x1) * ux + (axPt.y - st.y1) * uy;
            return { label: ax.label, s: sAx, coord: ax.coord };
          }).filter(function (ax) { return ax.s >= -0.5 && ax.s <= L + 0.5; })
            .sort(function (a, b) { return a.s - b.s; });

          function drawStripLayerSpec(isTop, baseSpec, reqKey, contTrackFrac, extraTrackFrac, dimTrackOffPx) {
            var barCol = isTop ? (isLight ? "#7e22ce" : "#c084fc") : (isLight ? "#dc2626" : "#f87171");
            var extraCol = isTop ? (isLight ? "#9333ea" : "#e879f9") : (isLight ? "#b91c1c" : "#fb7185");
            var dimCol = isTop ? (isLight ? "#6b21a8" : "#d8b4fe") : (isLight ? "#991b1b" : "#fca5a5");
            var dash = isTop ? [8, 3] : null;
            var hookPx = isTop ? -7 : 7;
            var padEnd = 0.08;
            var contOff = contTrackFrac * hw;
            var extraOff = extraTrackFrac * hw;
            var roleTxt = isTop ? "上" : "下";

            // 1. 通长筋（仅绘制一条代表性主筋线 + 弯钩 + 规格标注）
            if (baseSpec) {
              var c1 = w2s(st.x1 + ux * padEnd + nx * contOff, st.y1 + uy * padEnd + ny * contOff);
              var c2 = w2s(st.x2 - ux * padEnd + nx * contOff, st.y2 - uy * padEnd + ny * contOff);
              var cLW = Math.max(1.5, Math.min(2.6, (baseSpec.dia || 16) / 8.5));
              drawBarWithHooks(c1[0], c1[1], c2[0], c2[1], snx, sny, hookPx, cLW, barCol, dash);
              var cMidFrac = isTop ? 0.18 : 0.82;
              var cmPt = w2s(st.x1 + ux * (L * cMidFrac) + nx * contOff, st.y1 + uy * (L * cMidFrac) + ny * contOff);
              var cTxt = roleTxt + "通长 " + (baseSpec.text || (rbTag + baseSpec.dia + "@" + baseSpec.spacing));
              drawPillLabel(cTxt, cmPt[0] + snx * (isTop ? 9 : -9), cmPt[1] + sny * (isTop ? 9 : -9), barCol, pillBg, "700 9.5px sans-serif", "center");
            }

            // 2. 附加筋（仅在所需配筋 > 通长筋区段绘制 + 弯钩 + 长度 + 距轴线定位尺寸）
            var extras = extractStripExtraSegs(st, ux, uy, L, sts, reqKey, baseSpec);
            extras.forEach(function (seg) {
              var e1 = w2s(st.x1 + ux * seg.s0 + nx * extraOff, st.y1 + uy * seg.s0 + ny * extraOff);
              var e2 = w2s(st.x1 + ux * seg.s1 + nx * extraOff, st.y1 + uy * seg.s1 + ny * extraOff);
              var eLW = Math.max(2.2, Math.min(3.5, (seg.spec.dia || 16) / 7.0));
              drawBarWithHooks(e1[0], e1[1], e2[0], e2[1], snx, sny, isTop ? -8.5 : 8.5, eLW, extraCol, dash);

              var lenMm = Math.round((seg.s1 - seg.s0) * 1000);
              var exTxt = roleTxt + "附加 " + seg.spec.text + " L=" + lenMm;
              var eMidX = 0.5 * (e1[0] + e2[0]), eMidY = 0.5 * (e1[1] + e2[1]);
              drawPillLabel(exTxt, eMidX + snx * (isTop ? 9 : -9), eMidY + sny * (isTop ? 9 : -9), extraCol, pillBg, "700 9.5px sans-serif", "center");

              // 计算并绘制距轴线定位尺寸 (mm)
              if (stripAxes.length) {
                var innerAxes = stripAxes.filter(function (ax) { return ax.s >= seg.s0 - 0.05 && ax.s <= seg.s1 + 0.05; });
                if (innerAxes.length === 1) {
                  // 单轴跨越：标注轴线两侧延伸距离 dL 与 dR
                  var ax0 = innerAxes[0];
                  var pa = w2s(st.x1 + ux * ax0.s + nx * extraOff, st.y1 + uy * ax0.s + ny * extraOff);
                  var dL = Math.round((ax0.s - seg.s0) * 1000);
                  var dR = Math.round((seg.s1 - ax0.s) * 1000);
                  if (dL >= 50) {
                    drawAxisDimSegment(e1[0], e1[1], pa[0], pa[1], dimTrackOffPx, snx, sny, sux, suy, dimCol, String(dL), pillBg);
                  }
                  if (dR >= 50) {
                    drawAxisDimSegment(pa[0], pa[1], e2[0], e2[1], dimTrackOffPx, snx, sny, sux, suy, dimCol, String(dR), pillBg);
                  }
                } else if (innerAxes.length >= 2) {
                  // 跨多轴：左端标注距左端内轴距离，右端标注距右端内轴距离
                  var axL = innerAxes[0], axR = innerAxes[innerAxes.length - 1];
                  var pAxL = w2s(st.x1 + ux * axL.s + nx * extraOff, st.y1 + uy * axL.s + ny * extraOff);
                  var pAxR = w2s(st.x1 + ux * axR.s + nx * extraOff, st.y1 + uy * axR.s + ny * extraOff);
                  var dlM = Math.round((axL.s - seg.s0) * 1000);
                  var drM = Math.round((seg.s1 - axR.s) * 1000);
                  if (dlM >= 50) {
                    drawAxisDimSegment(e1[0], e1[1], pAxL[0], pAxL[1], dimTrackOffPx, snx, sny, sux, suy, dimCol, String(dlM), pillBg);
                  }
                  if (drM >= 50) {
                    drawAxisDimSegment(pAxR[0], pAxR[1], e2[0], e2[1], dimTrackOffPx, snx, sny, sux, suy, dimCol, String(drM), pillBg);
                  }
                } else {
                  // 位于两轴跨中之间（不跨轴）：分别标注左端距左轴、右端距右轴距离
                  var prevAx = null, nextAx = null;
                  stripAxes.forEach(function (ax) {
                    if (ax.s < seg.s0) { prevAx = ax; }
                    if (!nextAx && ax.s > seg.s1) { nextAx = ax; }
                  });
                  if (prevAx) {
                    var pPrev = w2s(st.x1 + ux * prevAx.s + nx * extraOff, st.y1 + uy * prevAx.s + ny * extraOff);
                    var dPrev = Math.round((seg.s0 - prevAx.s) * 1000);
                    if (dPrev >= 50) {
                      drawAxisDimSegment(pPrev[0], pPrev[1], e1[0], e1[1], dimTrackOffPx, snx, sny, sux, suy, dimCol, String(dPrev), pillBg);
                    }
                  }
                  if (nextAx) {
                    var pNext = w2s(st.x1 + ux * nextAx.s + nx * extraOff, st.y1 + uy * nextAx.s + ny * extraOff);
                    var dNext = Math.round((nextAx.s - seg.s1) * 1000);
                    if (dNext >= 50) {
                      drawAxisDimSegment(e2[0], e2[1], pNext[0], pNext[1], dimTrackOffPx, snx, sny, sux, suy, dimCol, String(dNext), pillBg);
                    }
                  }
                }
              }
            });
          }

          var baseKeyBot = st.dir === "Y" ? "yBot" : "xBot";
          var baseKeyTop = st.dir === "Y" ? "yTop" : "xTop";
          var baseBotSpec = (baseSpecAll && baseSpecAll[baseKeyBot]) || st.botSpec;
          var baseTopSpec = (baseSpecAll && baseSpecAll[baseKeyTop]) || st.topSpec;
          if (face === "both") {
            drawStripLayerSpec(true, baseTopSpec, "asTop", 0.78, 0.42, -12);
            drawStripLayerSpec(false, baseBotSpec, "asBot", -0.78, -0.42, 12);
          } else if (face === "top") {
            drawStripLayerSpec(true, baseTopSpec, "asTop", 0.52, 0.02, -14);
          } else {
            drawStripLayerSpec(false, baseBotSpec, "asBot", -0.52, -0.02, 14);
          }
        }
      });
    }

    function drawUniformRebar2D(isLight) {
      var grouped = fnd.results && fnd.results.rebar && fnd.results.rebar.grouped;
      var uDir = ui.uniformDir === "Y" ? "Y" : "X";
      var face = ui.uniformFace || "both"; // "bot" | "top" | "both"
      var pillBg = isLight ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.92)";

      // 1. 通长均匀配筋（按 X / Y 分开显示，裁剪至筏板轮廓并避开板洞，顶底可一起或分开）
      if (grouped && grouped.base) {
        function drawBaseLayer(spec, isTop) {
          if (!spec) { return; }
          var meshCol = isTop ? (isLight ? "rgba(126,34,206,0.34)" : "rgba(192,132,252,0.30)") : (isLight ? "rgba(37,99,235,0.32)" : "rgba(96,165,250,0.28)");
          var dash = isTop ? [7, 4] : [];
          var hookOff = isTop ? -4 : 4;
          var shift = isTop && face === "both" ? 0.08 : 0;

          (fnd.rafts || []).forEach(function (r) {
            if (!r.pts || r.pts.length < 3) { return; }
            var bb = RF.polyBBox(r.pts);
            ctx.save();
            // 构造 evenodd 裁剪路径（外轮廓减去洞口）
            ctx.beginPath();
            r.pts.forEach(function (pt, i) { var p = w2s(pt[0], pt[1]); if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
            ctx.closePath();
            (r.holes || []).forEach(function (h) {
              (h.pts || []).forEach(function (pt, i) { var p = w2s(pt[0], pt[1]); if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
              ctx.closePath();
            });
            ctx.clip("evenodd");

            var spM = Math.max(0.10, (spec.spacing || 150) / 1000);
            var stepM = spM * Math.max(1, Math.ceil(11 / Math.max(0.5, spM * ui.cam2d.scale)));
            ctx.strokeStyle = meshCol; ctx.lineWidth = 1.1; ctx.setLineDash(dash);
            ctx.beginPath();
            if (uDir === "X") {
              for (var y = bb.minY + spM + shift; y < bb.maxY - 0.05; y += stepM) {
                var pL = w2s(bb.minX + 0.05, y), pR = w2s(bb.maxX - 0.05, y);
                ctx.moveTo(pL[0], pL[1]); ctx.lineTo(pR[0], pR[1]);
              }
            } else {
              for (var x = bb.minX + spM + shift; x < bb.maxX - 0.05; x += stepM) {
                var pB = w2s(x, bb.minY + 0.05), pT = w2s(x, bb.maxY - 0.05);
                ctx.moveTo(pB[0], pB[1]); ctx.lineTo(pT[0], pT[1]);
              }
            }
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();

            // 筏板中心通长配筋标注符号（屏幕像素偏移，顶底同时显示时自动错开）
            if (ui.showLabels) {
              var cxW = 0.5 * (bb.minX + bb.maxX), cyW = 0.5 * (bb.minY + bb.maxY);
              var pCenter = w2s(cxW, cyW);
              var tagCol = isTop ? (isLight ? "#7e22ce" : "#c084fc") : (isLight ? "#1d4ed8" : "#60a5fa");
              var roleLbl = uDir + (isTop ? "顶通长 " : "底通长 ") + spec.text;
              if (uDir === "X") {
                var yShift = face === "both" ? (isTop ? -22 : 22) : 0;
                var halfLen = Math.min(72, Math.max(36, bb.w * ui.cam2d.scale * 0.16));
                drawBarWithHooks(pCenter[0] - halfLen, pCenter[1] + yShift, pCenter[0] + halfLen, pCenter[1] + yShift, 0, 1, hookOff, 1.6, tagCol, dash);
                drawPillLabel(roleLbl, pCenter[0], pCenter[1] + yShift + (isTop ? -11 : 11), tagCol, pillBg, "700 10px sans-serif", "center");
              } else {
                var xShift = face === "both" ? (isTop ? 26 : -26) : 0;
                var halfLenY = Math.min(64, Math.max(32, bb.h * ui.cam2d.scale * 0.15));
                drawBarWithHooks(pCenter[0] + xShift, pCenter[1] - halfLenY, pCenter[0] + xShift, pCenter[1] + halfLenY, 1, 0, hookOff, 1.6, tagCol, dash);
                drawPillLabel(roleLbl, pCenter[0] + xShift + (isTop ? 52 : -52), pCenter[1], tagCol, pillBg, "700 10px sans-serif", "center");
              }
            }
          });
        }
        var specBot = uDir === "Y" ? grouped.base.yBot : grouped.base.xBot;
        var specTop = uDir === "Y" ? grouped.base.yTop : grouped.base.xTop;
        if (face !== "top") { drawBaseLayer(specBot, false); }
        if (face !== "bot") { drawBaseLayer(specTop, true); }
      }

      // 2. 局部附加补强区（按当前 X/Y 向及底/顶筛选；真实间距分布绘制，顶底同显时错开标注与位置）
      if (grouped && grouped.addZones && grouped.addZones.length) {
        grouped.addZones.forEach(function (az) {
          var isTop = az.key === "asXTop" || az.key === "asYTop";
          var azDir = (az.dir === "Y" || az.key === "asYBot" || az.key === "asYTop") ? "Y" : "X";
          if (azDir !== uDir) { return; }
          if (face === "bot" && isTop) { return; }
          if (face === "top" && !isTop) { return; }

          var eb = az.extBbox || az.bbox;
          var p1 = w2s(eb.minX, eb.maxY), p2 = w2s(eb.maxX, eb.minY);
          var rw = p2[0] - p1[0], rh = p2[1] - p1[1];
          var isAct = ui.activeAddZoneId === az.id;
          var col = isAct ? (isLight ? "#ca8a04" : "#facc15") : (isTop ? (isLight ? "#9333ea" : "#c084fc") : (isLight ? "#dc2626" : "#f87171"));
          var fill = isAct ? "rgba(250,204,21,0.18)" : (isTop ? "rgba(168,85,247,0.10)" : "rgba(239,68,68,0.11)");
          var dash = isTop ? [6, 3] : null;
          var dia = (az.spec && az.spec.dia) || 16;
          var spMm = (az.spec && az.spec.spacing) || 150;
          var spM = Math.max(0.08, spMm / 1000);
          var barLW = Math.max(1.4, Math.min(2.8, dia / 8.5));

          // 区域底色与虚线边框
          ctx.save();
          ctx.fillStyle = fill;
          ctx.fillRect(p1[0], p1[1], rw, rh);
          ctx.strokeStyle = col;
          ctx.lineWidth = isAct ? 2.2 : 1.0;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(p1[0], p1[1], rw, rh);
          ctx.setLineDash([]);
          ctx.restore();

          var barShift = (isTop && face === "both") ? spM * 0.35 : 0;
          if (azDir === "Y") {
            var spanW = Math.max(0.2, eb.maxX - eb.minX);
            var nReal = Math.max(2, Math.round(spanW / spM));
            var maxDraw = Math.max(3, Math.floor(Math.abs(rw) / 7.5) + 1);
            var stepN = Math.max(1, Math.ceil(nReal / maxDraw));
            var hookPx = isTop ? 5.5 : -5.5;
            for (var i = 0; i < nReal; i += stepN) {
              var bx = eb.minX + (i / Math.max(1, nReal - 1)) * spanW + barShift;
              if (bx > eb.maxX) { continue; }
              var q1 = w2s(bx, eb.maxY - 0.04), q2 = w2s(bx, eb.minY + 0.04);
              drawBarWithHooks(q1[0], q1[1], q2[0], q2[1], 1, 0, hookPx, barLW, col, dash);
            }
            var e1 = w2s(eb.maxX, eb.maxY - 0.04), e2 = w2s(eb.maxX, eb.minY + 0.04);
            drawBarWithHooks(e1[0], e1[1], e2[0], e2[1], 1, 0, hookPx, barLW, col, dash);
            // 分布范围线（水平），顶底同显时上下错开
            var my = p1[1] + rh * (face === "both" ? (isTop ? 0.38 : 0.62) : 0.5);
            drawDistLine(p1[0], my, p2[0], my, 0, -1, col, "B=" + Number(az.distWidth || spanW).toFixed(1) + "m", pillBg);
          } else {
            var spanH = Math.max(0.2, eb.maxY - eb.minY);
            var nRealX = Math.max(2, Math.round(spanH / spM));
            var maxDrawX = Math.max(3, Math.floor(Math.abs(rh) / 7.5) + 1);
            var stepNX = Math.max(1, Math.ceil(nRealX / maxDrawX));
            var hookPxX = isTop ? 5.5 : -5.5;
            for (var j = 0; j < nRealX; j += stepNX) {
              var by = eb.minY + (j / Math.max(1, nRealX - 1)) * spanH + barShift;
              if (by > eb.maxY) { continue; }
              var r1 = w2s(eb.minX + 0.04, by), r2 = w2s(eb.maxX - 0.04, by);
              drawBarWithHooks(r1[0], r1[1], r2[0], r2[1], 0, 1, hookPxX, barLW, col, dash);
            }
            var f1 = w2s(eb.minX + 0.04, eb.maxY), f2 = w2s(eb.maxX - 0.04, eb.maxY);
            drawBarWithHooks(f1[0], f1[1], f2[0], f2[1], 0, 1, hookPxX, barLW, col, dash);
            // 分布范围线（竖直），顶底同显时左右错开
            var mx = p1[0] + rw * (face === "both" ? (isTop ? 0.62 : 0.38) : 0.5);
            drawDistLine(mx, p1[1], mx, p2[1], 1, 0, col, "B=" + Number(az.distWidth || spanH).toFixed(1) + "m", pillBg);
          }

          var prefix = face === "both" ? (isTop ? "[顶] " : "[底] ") : "";
          var lbl = prefix + "附加 " + az.tag + " L=" + az.barLength + "m";
          var lblY = (face === "both" && !isTop) ? (p2[1] + 9) : (p1[1] - 9);
          drawPillLabel(lbl, p1[0] + 4, lblY, col, pillBg, (isAct ? "700 " : "600 ") + "10px sans-serif", "left");
        });
      }
    }

    function drawRebarModeCaption2D(cw, ch, isLight) {
      var text = "";
      if (ui.rebarViewMode === "strip") {
        if (ui.stripContent === "moment") {
          text = "板带弯矩曲线 (kN·m/m) ｜ 蓝=板底受拉(M底)　红=板顶受拉(M顶) ｜ 点击板带查看沿程详图";
        } else if (ui.stripContent === "rebarCurve") {
          text = "板带配筋曲线 (mm²/m) ｜ 实线=所需 As　虚线=实配 As　红fill=缺口 ｜ 点击板带查看详图";
        } else {
          text = "板带实配钢筋 ｜ 上通长/上附加(紫虚线)　下通长/下附加(红实线) ｜ 附加筋标距轴线定位(mm) ｜ 点击板带查看详图";
        }
      } else {
        var gr = fnd.results && fnd.results.rebar && fnd.results.rebar.grouped;
        var uDirC = ui.uniformDir === "Y" ? "Y" : "X";
        var uFaceC = ui.uniformFace || "both";
        var faceLbl = uFaceC === "both" ? "底+顶" : (uFaceC === "top" ? "仅板顶" : "仅板底");
        var baseTxt = "尚未计算配筋";
        if (gr && gr.base) {
          var bBot = uDirC === "Y" ? gr.base.yBot : gr.base.xBot;
          var bTop = uDirC === "Y" ? gr.base.yTop : gr.base.xTop;
          baseTxt = uFaceC === "both" ? (uDirC + "底" + bBot.text + " / " + uDirC + "顶" + bTop.text)
            : (uFaceC === "top" ? (uDirC + "顶" + bTop.text) : (uDirC + "底" + bBot.text));
        }
        text = "均匀补强 (" + uDirC + "向 · " + faceLbl + ") ｜ 实线=底筋　虚线=顶筋　红/紫粗筋=局部附加筋 ｜ " + baseTxt;
      }
      ctx.save();
      ctx.font = "600 11px sans-serif";
      var tw = ctx.measureText(text).width;
      var bx = Math.max(12, (cw - tw) * 0.5 - 10), by = ch - 30;
      ctx.fillStyle = isLight ? "rgba(255,255,255,0.92)" : "rgba(18,22,30,0.88)";
      ctx.strokeStyle = isLight ? "rgba(100,116,139,0.35)" : "rgba(148,163,184,0.30)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.rect(bx, by, tw + 20, 22);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = isLight ? "#1e293b" : "#e2e8f0";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, bx + (tw + 20) * 0.5, by + 11.5);
      ctx.restore();
    }

    function buildDeformHelper3D(md, showDeform, combo) {
      var wByNodeIdx = null;
      var nodeIdx = {};
      if (md && md.nodes) {
        md.nodes.forEach(function (n, idx) { nodeIdx[n.id] = idx; });
      }
      var active = showDeform && ui.deformScale3d > 0 && md && md.nodes && md.nodes.length;
      if (active) {
        if (ui.contourVar === "wCracked" && fnd.results && fnd.results.rebar && fnd.results.rebar.elems) {
          // 长期开裂沉降按节点平均场还原
          var sumW = new Array(md.nodes.length).fill(0);
          var cntW = new Array(md.nodes.length).fill(0);
          var rElems = fnd.results.rebar.elems;
          md.elems.forEach(function (el, ei) {
            var wc = rElems[ei] && rElems[ei].wCracked;
            if (wc == null || !isFinite(wc)) { return; }
            (el.nodes || []).forEach(function (nid) {
              var ni = nodeIdx[nid];
              if (ni != null) { sumW[ni] += wc; cntW[ni] += 1; }
            });
          });
          wByNodeIdx = sumW.map(function (s, idx) { return cntW[idx] ? (s / cntW[idx]) : 0; });
        } else if (combo && combo.data && combo.data.wNodes && combo.data.wNodes.length === md.nodes.length) {
          wByNodeIdx = combo.data.wNodes;
        }
      }
      function dzNode(nid) {
        if (!wByNodeIdx) { return 0; }
        var ni = nodeIdx[nid];
        if (ni == null) { return 0; }
        return -(Number(wByNodeIdx[ni] || 0) / 1000) * ui.deformScale3d;
      }
      function dzWorld(wx, wy) {
        if (!wByNodeIdx || !md || !md.nodes.length) { return 0; }
        var bestD = Infinity, bestI = 0;
        for (var i = 0; i < md.nodes.length; i++) {
          var nd = md.nodes[i];
          var d2 = (nd.x - wx) * (nd.x - wx) + (nd.y - wy) * (nd.y - wy);
          if (d2 < bestD) { bestD = d2; bestI = i; }
        }
        return -(Number(wByNodeIdx[bestI] || 0) / 1000) * ui.deformScale3d;
      }
      return { active: !!wByNodeIdx, nodeIdx: nodeIdx, dzNode: dzNode, dzWorld: dzWorld };
    }

    function drawUndeformedOutline3D(isLight) {
      ctx.save();
      ctx.strokeStyle = isLight ? "rgba(71,85,105,0.45)" : "rgba(148,163,184,0.38)";
      ctx.lineWidth = 1.1;
      ctx.setLineDash([5, 4]);
      (fnd.rafts || []).forEach(function (r) {
        var pts = (r.pts || []).map(function (pt) { return project3d(pt[0], pt[1], 0); });
        if (pts.length < 3) { return; }
        ctx.beginPath();
        pts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
        ctx.closePath();
        ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.restore();
    }

    function draw3D(cw, ch, isLight) {
      var md = fnd.mesh && fnd.mesh.data;
      var showDeform = isContourActive();
      var rng = showDeform ? getContourRange() : null;
      var combo = showDeform && (fnd.results.combos[ui.comboId] || fnd.results.combos.SLS);
      var baseH = (fnd.rafts && fnd.rafts[0] && fnd.rafts[0].h) ? fnd.rafts[0].h : 1.0;
      var defH = buildDeformHelper3D(md, showDeform, combo);

      if (ui.extrude3d) {
        draw3DExtruded(md, showDeform, rng, combo, baseH, isLight, defH);
        return;
      }

      if (defH.active) {
        drawUndeformedOutline3D(isLight);
      }

      var meshPropMode = (!showDeform && ui.activeStep === 4 && ui.meshDisplay !== "none") ? ui.meshDisplay : null;
      var meshPropRng = meshPropMode ? getMeshDisplayRange() : null;

      if (md && md.elems.length) {
        var nodeById = {};
        md.nodes.forEach(function (n) { nodeById[n.id] = n; });
        var faces = md.elems.map(function (el, idx) {
          var ptsTop = el.nodes.map(function (nid) {
            var n = nodeById[nid];
            return project3d(n.x, n.y, defH.dzNode(nid));
          });
          var avgD = 0;
          for (var di = 0; di < ptsTop.length; di++) { avgD += ptsTop[di][2]; }
          avgD /= Math.max(1, ptsTop.length);
          var val = showDeform ? getElemScalar(idx) : (meshPropMode === "k" ? el.k : el.h);
          return { el: el, pts: ptsTop, depth: avgD, val: val };
        });
        faces.sort(function (a, b) { return b.depth - a.depth; });
        faces.forEach(function (f) {
          ctx.beginPath();
          f.pts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
          ctx.closePath();
          if (showDeform) {
            var t = (f.val - rng.lo) / Math.max(1e-9, rng.hi - rng.lo);
            ctx.fillStyle = jetColor(t);
            ctx.globalAlpha = 0.88;
          } else if (meshPropMode && meshPropRng) {
            var mv = meshPropMode === "k" ? Number(f.el.k || 0) : Math.round(Number(f.el.h || 0) * 1000);
            var span = meshPropRng.hi - meshPropRng.lo;
            ctx.fillStyle = jetColor(span > 1e-6 ? (mv - meshPropRng.lo) / span : 0.35);
            ctx.globalAlpha = 0.72;
          } else {
            ctx.fillStyle = f.el.h > baseH + 0.05 ? "#d97706" : "#3b82f6";
            ctx.globalAlpha = 0.55;
          }
          ctx.fill();
          ctx.globalAlpha = 1.0;
          ctx.strokeStyle = isLight ? "rgba(15,23,42,0.28)" : "rgba(226,232,240,0.25)";
          ctx.lineWidth = 0.6;
          ctx.stroke();
        });
      } else {
        (fnd.rafts || []).forEach(function (r) {
          var pts = (r.pts || []).map(function (pt) { return project3d(pt[0], pt[1], 0); });
          var bot = (r.pts || []).map(function (pt) { return project3d(pt[0], pt[1], -r.h); });
          ctx.fillStyle = "rgba(59,130,246,0.35)"; ctx.strokeStyle = "#60a5fa"; ctx.lineWidth = 1.4;
          ctx.beginPath();
          pts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
          ctx.closePath(); ctx.fill(); ctx.stroke();
          ctx.beginPath();
          bot.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
          ctx.closePath(); ctx.stroke();
        });
      }

      // 3D 柱/墙底短段与桩体（严格随变形位移同步下沉/上浮）
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
        if (sp.deleted) { return; }
        if (sp.kind === "wall" && sp.x1 != null && sp.x2 != null) {
          var dz1 = defH.dzWorld(sp.x1, sp.y1), dz2 = defH.dzWorld(sp.x2, sp.y2);
          var p1 = project3d(sp.x1, sp.y1, dz1), p2 = project3d(sp.x2, sp.y2, dz2);
          var p3 = project3d(sp.x2, sp.y2, dz2 + 2.2), p4 = project3d(sp.x1, sp.y1, dz1 + 2.2);
          ctx.fillStyle = isLight ? "rgba(51,65,85,0.45)" : "rgba(203,213,225,0.38)";
          ctx.strokeStyle = isLight ? "#334155" : "#cbd5e1"; ctx.lineWidth = 1.8;
          ctx.beginPath(); ctx.moveTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.lineTo(p3[0], p3[1]); ctx.lineTo(p4[0], p4[1]); ctx.closePath();
          ctx.fill(); ctx.stroke();
        } else {
          var dzc = defH.dzWorld(sp.x, sp.y);
          var a = project3d(sp.x, sp.y, dzc), b = project3d(sp.x, sp.y, dzc + 2.2);
          ctx.strokeStyle = isLight ? "#334155" : "#cbd5e1"; ctx.lineWidth = 4;
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
        }
      });
      (fnd.piles || []).forEach(function (pl) {
        var dzp = defH.dzWorld(pl.x, pl.y);
        var a = project3d(pl.x, pl.y, -baseH + dzp), b = project3d(pl.x, pl.y, -Math.min(8, pl.L || 6));
        ctx.strokeStyle = "#10b981"; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      });
    }

    /* ---------- 3D 实际尺寸实体拉伸渲染（筏板、加厚区、柱墩、柱/墙截面、地基梁、桩；支持真实变形） ---------- */
    function draw3DExtruded(md, showDeform, rng, combo, baseH, isLight, defH) {
      defH = defH || buildDeformHelper3D(md, showDeform, combo);
      if (defH.active) {
        drawUndeformedOutline3D(isLight);
      }
      var faces = [];
      // layer: 0 = 筏板下方（桩/下返柱墩/下翻地基梁），1 = 筏板本体，2 = 筏板上方（上返柱墩/上翻地基梁/柱墙）
      function pushQuad(p3s, fill, stroke, lw, alpha, layer) {
        var pts = p3s.map(function (q) { return project3d(q[0], q[1], q[2]); });
        var d = 0;
        for (var i = 0; i < pts.length; i++) { d += pts[i][2]; }
        faces.push({ pts: pts, depth: d / pts.length, layer: layer == null ? 1 : layer, fill: fill, stroke: stroke, lw: lw || 0.7, alpha: alpha == null ? 0.94 : alpha });
      }
      function pushBox(cx, cy, bx, by, z0, z1, topCol, sideColA, sideColB, botCol, stroke, alpha, layer, skipBot) {
        var hx = bx * 0.5, hy = by * 0.5;
        var x0 = cx - hx, x1 = cx + hx, y0 = cy - hy, y1 = cy + hy;
        if (!skipBot) {
          pushQuad([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], botCol, stroke, 0.7, alpha, layer);
        }
        pushQuad([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], sideColA, stroke, 0.7, alpha, layer);
        pushQuad([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], sideColB, stroke, 0.7, alpha, layer);
        pushQuad([[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], sideColA, stroke, 0.7, alpha, layer);
        pushQuad([[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], sideColB, stroke, 0.7, alpha, layer);
        pushQuad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], topCol, stroke, 0.85, alpha, layer);
      }

      var raftEdge = isLight ? "rgba(30,41,59,0.42)" : "rgba(226,232,240,0.30)";
      var meshEdge = isLight ? "rgba(30,41,59,0.22)" : "rgba(226,232,240,0.18)";
      var raftRGB = isLight ? [96, 155, 240] : [59, 130, 246];
      var thickRGB = [217, 119, 6];
      var meshPropMode = (!showDeform && ui.activeStep === 4 && ui.meshDisplay !== "none") ? ui.meshDisplay : null;
      var meshPropRng = meshPropMode ? getMeshDisplayRange() : null;

      // 1. 筏板实体（按单元真实板厚 h 向下拉伸，节点跟随真实沉降变形 dz）
      if (md && md.elems.length) {
        var nodeById = {};
        md.nodes.forEach(function (n) { nodeById[n.id] = n; });

        var edgeInfo = {};
        function edgeKey(a, b) { return a < b ? (a + "_" + b) : (b + "_" + a); }
        md.elems.forEach(function (el) {
          var ns = el.nodes;
          for (var i = 0; i < ns.length; i++) {
            var k = edgeKey(ns[i], ns[(i + 1) % ns.length]);
            (edgeInfo[k] = edgeInfo[k] || []).push(el.h);
          }
        });

        md.elems.forEach(function (el, idx) {
          var ns = el.nodes;
          var top3 = ns.map(function (nid) {
            var n = nodeById[nid];
            return [n.x, n.y, defH.dzNode(nid)];
          });
          var bot3 = top3.map(function (q) { return [q[0], q[1], q[2] - el.h]; });

          var baseRGB;
          if (showDeform) {
            baseRGB = jetRGB((getElemScalar(idx) - rng.lo) / Math.max(1e-9, rng.hi - rng.lo));
          } else if (meshPropMode && meshPropRng) {
            var mv = meshPropMode === "k" ? Number(el.k || 0) : Math.round(Number(el.h || 0) * 1000);
            var span = meshPropRng.hi - meshPropRng.lo;
            baseRGB = jetRGB(span > 1e-6 ? (mv - meshPropRng.lo) / span : 0.35);
          } else {
            baseRGB = (el.h > baseH + 0.05 ? thickRGB : raftRGB);
          }
          var topFill = shadeHex(baseRGB, 1.0);
          var botFill = shadeHex(baseRGB, 0.58);
          var sideA = shadeHex(baseRGB, 0.80);
          var sideB = shadeHex(baseRGB, 0.68);
          var eCol = ui.showMesh ? meshEdge : "rgba(0,0,0,0)";

          pushQuad(bot3, botFill, eCol, 0.5, 0.90, 1);
          pushQuad(top3, topFill, eCol, 0.55, 0.96, 1);

          for (var i = 0; i < ns.length; i++) {
            var ni = (i + 1) % ns.length;
            var hs = edgeInfo[edgeKey(ns[i], ns[ni])];
            var isExposed = (hs.length === 1) || (hs.length === 2 && Math.abs(hs[0] - hs[1]) > 1e-3);
            if (isExposed) {
              var sCol = (i % 2 === 0) ? sideA : sideB;
              pushQuad([bot3[i], bot3[ni], top3[ni], top3[i]], sCol, raftEdge, 0.85, 0.96, 1);
            }
          }
        });
      } else {
        (fnd.rafts || []).forEach(function (r) {
          var pts = r.pts || [];
          if (pts.length < 3) { return; }
          var h = r.h || baseH;
          var top3 = pts.map(function (pt) { return [pt[0], pt[1], 0]; });
          var bot3 = pts.map(function (pt) { return [pt[0], pt[1], -h]; });
          pushQuad(bot3, shadeHex(raftRGB, 0.58), raftEdge, 0.9, 0.90, 1);
          pushQuad(top3, shadeHex(raftRGB, 1.0), raftEdge, 1.0, 0.96, 1);
          for (var i = 0; i < pts.length; i++) {
            var ni = (i + 1) % pts.length;
            pushQuad([bot3[i], bot3[ni], top3[ni], top3[i]], shadeHex(raftRGB, (i % 2 === 0) ? 0.82 : 0.68), raftEdge, 0.9, 0.96, 1);
          }
        });
      }

      // 2. 柱墩实体（随变形平移）
      (fnd.piers || []).forEach(function (pd) {
        var hd = pd.hd || 0.4;
        var isUp = pd.dir === "up";
        var dzPd = defH.dzWorld(pd.x, pd.y);
        var z0 = (isUp ? 0 : -baseH - hd) + dzPd;
        var z1 = (isUp ? hd : -baseH) + dzPd;
        pushBox(pd.x, pd.y, pd.bx || 2.0, pd.by || 2.0, z0, z1,
          "#f59e0b", "#d97706", "#b45309", "#92400e", isLight ? "#78350f" : "#fde68a", 0.96, isUp ? 2 : 0, isUp);
      });

      // 3. 地基梁实体（两端随变形下沉）
      (fnd.beams || []).forEach(function (bm) {
        var dx = bm.x2 - bm.x1, dy = bm.y2 - bm.y1;
        var L = Math.hypot(dx, dy);
        if (L < 1e-3) { return; }
        var hw = (bm.b || 0.5) * 0.5;
        var nx = -dy / L * hw, ny = dx / L * hw;
        var isDown = bm.dir === "down";
        var bLayer = isDown ? 0 : 2;
        var dz1 = defH.dzWorld(bm.x1, bm.y1), dz2 = defH.dzWorld(bm.x2, bm.y2);
        var z0a = (isDown ? -baseH - (bm.h || 1.2) : 0) + dz1;
        var z1a = (isDown ? -baseH : (bm.h || 1.2)) + dz1;
        var z0b = (isDown ? -baseH - (bm.h || 1.2) : 0) + dz2;
        var z1b = (isDown ? -baseH : (bm.h || 1.2)) + dz2;
        var bTop = [[bm.x1 + nx, bm.y1 + ny, z1a], [bm.x2 + nx, bm.y2 + ny, z1b], [bm.x2 - nx, bm.y2 - ny, z1b], [bm.x1 - nx, bm.y1 - ny, z1a]];
        var bBot = [[bm.x1 + nx, bm.y1 + ny, z0a], [bm.x2 + nx, bm.y2 + ny, z0b], [bm.x2 - nx, bm.y2 - ny, z0b], [bm.x1 - nx, bm.y1 - ny, z0a]];
        var bc = isLight ? "rgba(124,45,18,0.55)" : "rgba(254,215,170,0.45)";
        if (isDown) { pushQuad(bBot, "#9a3412", bc, 0.7, 0.95, bLayer); }
        for (var bi = 0; bi < 4; bi++) {
          var bni = (bi + 1) % 4;
          pushQuad([bBot[bi], bBot[bni], bTop[bni], bTop[bi]], (bi % 2 === 0) ? "#ea580c" : "#c2410c", bc, 0.7, 0.96, bLayer);
        }
        pushQuad(bTop, "#fb923c", bc, 0.85, 0.96, bLayer);
      });

      // 4. 柱/墙实体（按真实截面拉伸，底部跟随变形面）
      var pierUpByCol = {};
      (fnd.piers || []).forEach(function (pd) {
        if (pd.dir === "up" && pd.colId) { pierUpByCol[pd.colId] = pd.hd || 0.4; }
      });
      var colTopRGB = isLight ? [100, 116, 139] : [203, 213, 225];
      var colEdge = isLight ? "rgba(15,23,42,0.55)" : "rgba(15,23,42,0.45)";
      var colH = 2.6;
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
        if (sp.deleted) { return; }
        var zBase = pierUpByCol[sp.id] || 0;
        if (sp.kind === "wall" && sp.x1 != null && sp.x2 != null) {
          var wdx = sp.x2 - sp.x1, wdy = sp.y2 - sp.y1, wL = Math.hypot(wdx, wdy);
          if (wL > 0.1) {
            var whw = (sp.t || 0.25) * 0.5;
            var wnx = -wdy / wL * whw, wny = wdx / wL * whw;
            var wdz1 = defH.dzWorld(sp.x1, sp.y1), wdz2 = defH.dzWorld(sp.x2, sp.y2);
            var wBot = [[sp.x1 + wnx, sp.y1 + wny, zBase + wdz1], [sp.x2 + wnx, sp.y2 + wny, zBase + wdz2], [sp.x2 - wnx, sp.y2 - wny, zBase + wdz2], [sp.x1 - wnx, sp.y1 - wny, zBase + wdz1]];
            var wTop = wBot.map(function (q) { return [q[0], q[1], q[2] + colH]; });
            for (var wi = 0; wi < 4; wi++) {
              var wni = (wi + 1) % 4;
              pushQuad([wBot[wi], wBot[wni], wTop[wni], wTop[wi]], shadeHex(colTopRGB, wi % 2 === 0 ? 0.82 : 0.65), colEdge, 0.75, 0.96, 2);
            }
            pushQuad(wTop, shadeHex(colTopRGB, 1.05), colEdge, 0.85, 0.98, 2);
            return;
          }
        }
        var dz = defH.dzWorld(sp.x, sp.y);
        var z0 = zBase + dz;
        pushBox(sp.x, sp.y, sp.bx || 0.5, sp.by || 0.5, z0, z0 + colH,
          shadeHex(colTopRGB, 1.05), shadeHex(colTopRGB, 0.82), shadeHex(colTopRGB, 0.65), shadeHex(colTopRGB, 0.50),
          colEdge, 0.98, 2, true);
      });

      // 5. 桩体实体（桩顶跟随筏板底面变形）
      (fnd.piles || []).forEach(function (pl) {
        var rad = (pl.d || 0.6) * 0.5;
        var dzp = defH.dzWorld(pl.x, pl.y);
        var zTop = -baseH + dzp;
        var zBot = -baseH - Math.min(10, Math.max(1.5, pl.L || 6));
        var segs = 8;
        var pEdge = isLight ? "rgba(6,78,59,0.5)" : "rgba(167,243,208,0.35)";
        var topRing = [], botRing = [];
        for (var i = 0; i < segs; i++) {
          var ang = (i / segs) * Math.PI * 2;
          var px = pl.x + Math.cos(ang) * rad, py = pl.y + Math.sin(ang) * rad;
          topRing.push([px, py, zTop]);
          botRing.push([px, py, zBot]);
        }
        for (var j = 0; j < segs; j++) {
          var jn = (j + 1) % segs;
          pushQuad([botRing[j], botRing[jn], topRing[jn], topRing[j]], (j % 2 === 0) ? "#10b981" : "#059669", pEdge, 0.5, 0.94, 0);
        }
        pushQuad(botRing, "#047857", pEdge, 0.5, 0.94, 0);
      });

      // 统一按层序（下→板→上）及深度降序（远→近）绘制，保证俯视视角正确遮挡
      faces.sort(function (a, b) {
        if (a.layer !== b.layer) { return a.layer - b.layer; }
        return b.depth - a.depth;
      });
      for (var fi = 0; fi < faces.length; fi++) {
        var f = faces[fi];
        ctx.beginPath();
        for (var pi = 0; pi < f.pts.length; pi++) {
          if (pi === 0) { ctx.moveTo(f.pts[pi][0], f.pts[pi][1]); }
          else { ctx.lineTo(f.pts[pi][0], f.pts[pi][1]); }
        }
        ctx.closePath();
        ctx.globalAlpha = f.alpha;
        ctx.fillStyle = f.fill;
        ctx.fill();
        if (f.stroke && f.lw > 0) {
          ctx.globalAlpha = 1.0;
          ctx.strokeStyle = f.stroke;
          ctx.lineWidth = f.lw;
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1.0;
    }

    /* ---------- 底部彩虹色带图例（与结果页 #cloudbar 一致） & 复用全局状态栏 & 剖切曲线弹窗 ---------- */
    function updateLegendUI() {
      var el = $("raftLegend");
      if (!el) { return; }
      var meshPropMode = (ui.activeStep === 4 && fnd && fnd.mesh && fnd.mesh.data && ui.meshDisplay && ui.meshDisplay !== "none") ? ui.meshDisplay : null;
      var show = isContourActive() || !!meshPropMode;
      el.classList.toggle("hidden", !show);
      if (!show) { return; }
      if (meshPropMode && !isContourActive()) {
        var mRng = getMeshDisplayRange();
        if (!mRng) { el.classList.add("hidden"); return; }
        var tElM = $("rlTitle"), minElM = $("rlMin"), maxElM = $("rlMax"), cvM = $("rlCanvas");
        if (tElM) { tElM.textContent = meshPropMode === "k" ? "基床系数 k (kN/m³)" : "筏板单元板厚 h (mm)"; }
        if (minElM) { minElM.textContent = String(Math.round(mRng.lo)); }
        if (maxElM) { maxElM.textContent = String(Math.round(mRng.hi)); }
        if (cvM) {
          var wM = cvM.clientWidth || 240, hM = cvM.clientHeight || 13;
          cvM.width = wM; cvM.height = hM;
          var c2m = cvM.getContext("2d");
          for (var xm = 0; xm < wM; xm++) {
            c2m.fillStyle = jetColor(xm / Math.max(1, wM - 1));
            c2m.fillRect(xm, 0, 1, hM);
          }
        }
        return;
      }
      var meta = CONTOUR_META[ui.contourVar] || CONTOUR_META.pk;
      var rng = getContourRange();
      var rawLo = rng.rawLo != null ? rng.rawLo : rng.lo;
      var rawHi = rng.rawHi != null ? rng.rawHi : rng.hi;
      var span = (rawHi - rawLo) || 1;
      if ($("rlTitle")) { $("rlTitle").textContent = meta.label + " (" + meta.unit + ") · " + meta.note; }
      if ($("rlMin")) { $("rlMin").textContent = rng.lo.toFixed(2) + " " + meta.unit; }
      if ($("rlMax")) { $("rlMax").textContent = rng.hi.toFixed(2) + " " + meta.unit; }

      var cv = $("rlCanvas");
      if (cv && cv.getContext) {
        var c2 = cv.getContext("2d");
        var W = Math.max(60, cv.clientWidth || 240), H = Math.max(6, cv.clientHeight || 13);
        var dpr = window.devicePixelRatio || 1;
        var pw = Math.round(W * dpr), ph = Math.round(H * dpr);
        var cbKey = pw + "|" + ph + "|" + rawLo + "|" + rawHi + "|" + rng.lo + "|" + rng.hi + "|" + (meta.diverging ? "div" : "jet") + "|" + ui.contourMode;
        if (cv.width !== pw || cv.height !== ph || cv._cbKey !== cbKey) {
          if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
          cv._cbKey = cbKey;
          c2.setTransform(dpr, 0, 0, dpr, 0, 0);
          c2.clearRect(0, 0, W, H);
          var dispSpan = Math.max(1e-9, rng.hi - rng.lo);
          var isBandL = (ui.contourMode === "banded");
          var nBandsL = 12;
          for (var x = 0; x < W; x++) {
            var v = rawLo + (x + 0.5) / W * span;
            if (meta.diverging) {
              c2.fillStyle = marginColor(v, rng.lo, rng.hi);
            } else {
              var tv = clamp01((v - rng.lo) / dispSpan);
              if (isBandL) { tv = Math.min(nBandsL - 1, Math.floor(tv * nBandsL)) / (nBandsL - 1); }
              c2.fillStyle = jetColor(tv);
            }
            c2.fillRect(x, 0, 1, H);
          }
        }
      }
      var lfrac = clamp01((rng.lo - rawLo) / span);
      var hfrac = clamp01((rng.hi - rawLo) / span);
      if ($("rlGripLo")) { $("rlGripLo").style.left = (lfrac * 100).toFixed(2) + "%"; }
      if ($("rlGripHi")) { $("rlGripHi").style.left = (hfrac * 100).toFixed(2) + "%"; }
    }

    function initLegendDrag() {
      var track = $("rlTrack");
      if (!track) { return; }
      function valFromX(clientX) {
        var r = track.getBoundingClientRect();
        var rng = getContourRange();
        var rawLo = rng.rawLo != null ? rng.rawLo : rng.lo;
        var rawHi = rng.rawHi != null ? rng.rawHi : rng.hi;
        var span = (rawHi - rawLo) || 1;
        var t = clamp01((clientX - r.left) / (r.width || 1));
        return { v: rawLo + t * span, rawLo: rawLo, rawHi: rawHi, span: span };
      }
      function bind(el, isHi) {
        if (!el) { return; }
        el.addEventListener("mousedown", function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          function mv(e2) {
            var info = valFromX(e2.clientX);
            if (isHi) {
              var lo = (ui.legendLo == null) ? info.rawLo : ui.legendLo;
              ui.legendHi = Math.max(lo + info.span * 0.001, Math.min(info.rawHi, info.v));
            } else {
              var hi = (ui.legendHi == null) ? info.rawHi : ui.legendHi;
              ui.legendLo = Math.max(info.rawLo, Math.min(hi - info.span * 0.001, info.v));
            }
            draw();
          }
          function up() { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); }
          window.addEventListener("mousemove", mv); window.addEventListener("mouseup", up);
        });
      }
      bind($("rlGripLo"), false);
      bind($("rlGripHi"), true);
      track.addEventListener("dblclick", function () {
        ui.legendLo = null; ui.legendHi = null; draw();
      });
    }

    function updateStatusBar() {
      var hint = TOOL_HINTS[ui.tool] || TOOL_HINTS.select;
      if (host && typeof host.setStatusHelp === "function") {
        host.setStatusHelp(hint);
      } else {
        var helpEl = $("status-help");
        if (helpEl) { helpEl.textContent = hint; }
      }
      var pt = ui.snapPt || ui.hoverWorld;
      var zVal = fnd && fnd.params ? fnd.params.zBottom : 0;
      if (host && typeof host.updateStatusCoord === "function") {
        if (pt) { host.updateStatusCoord(pt.x, pt.y, zVal, pt.tag || ""); }
        else { host.updateStatusCoord(null); }
      } else {
        var snapEl = $("status-snap");
        if (snapEl) {
          if (pt && pt.tag) {
            snapEl.textContent = "⌖ " + pt.tag;
            snapEl.classList.remove("hidden");
          } else {
            snapEl.textContent = "";
            snapEl.classList.add("hidden");
          }
        }
        var coordEl = $("status-coord");
        if (coordEl) {
          if (pt) {
            coordEl.textContent = "X " + pt.x.toFixed(2) + " m　Y " + pt.y.toFixed(2) + " m　Z " + zVal.toFixed(2) + " m";
          } else {
            coordEl.textContent = "X —　Y —　Z —";
          }
        }
      }
    }

    function drawPopupAxesAndGrid(c2, W, H, padL, padR, padT, padB, minV, maxV, lenM, isLight) {
      var pw = W - padL - padR, ph = H - padT - padB;
      var gridCol = isLight ? "rgba(100,116,139,0.18)" : "rgba(148,163,184,0.14)";
      var axisCol = isLight ? "rgba(30,41,59,0.45)" : "rgba(226,232,240,0.40)";
      var txtCol = isLight ? "#475569" : "#94a3b8";
      c2.save();
      c2.font = "10px sans-serif";
      c2.strokeStyle = gridCol; c2.lineWidth = 1;
      // Y 轴 4 格网格 + 数值
      for (var i = 0; i <= 4; i++) {
        var frac = i / 4;
        var y = padT + ph * (1 - frac);
        var val = minV + (maxV - minV) * frac;
        c2.beginPath(); c2.moveTo(padL, y); c2.lineTo(W - padR, y); c2.stroke();
        c2.fillStyle = txtCol; c2.textAlign = "right"; c2.textBaseline = "middle";
        c2.fillText(formatValShort(val), padL - 5, y);
      }
      // 零基线加粗
      if (minV < 0 && maxV > 0) {
        var y0 = padT + ph * (1 - (0 - minV) / (maxV - minV));
        c2.strokeStyle = axisCol; c2.lineWidth = 1.2;
        c2.beginPath(); c2.moveTo(padL, y0); c2.lineTo(W - padR, y0); c2.stroke();
      }
      // X 轴长度刻度
      var nX = 4;
      c2.fillStyle = txtCol; c2.textAlign = "center"; c2.textBaseline = "top";
      for (var j = 0; j <= nX; j++) {
        var fx = j / nX;
        var x = padL + pw * fx;
        c2.beginPath(); c2.moveTo(x, padT + ph); c2.lineTo(x, padT + ph + 3); c2.strokeStyle = axisCol; c2.stroke();
        c2.fillText((lenM * fx).toFixed(1) + "m", x, padT + ph + 5);
      }
      c2.restore();
    }

    function drawPopupCurveLabels(c2, xs, ys, vals, col, pillBg, minGapPx, yDir) {
      var pick = pickKeyStations(vals, xs, ys, minGapPx || 44);
      c2.save();
      c2.font = "600 9.5px sans-serif";
      pick.forEach(function (idx) {
        var px = xs[idx], py = ys[idx], v = vals[idx];
        c2.fillStyle = col;
        c2.beginPath(); c2.arc(px, py, 2.5, 0, Math.PI * 2); c2.fill();
        var txt = formatValShort(v);
        var tw = c2.measureText(txt).width;
        var ly = py + (yDir || -10);
        c2.fillStyle = pillBg;
        c2.fillRect(px - tw * 0.5 - 2, ly - 6, tw + 4, 12);
        c2.fillStyle = col;
        c2.textAlign = "center"; c2.textBaseline = "middle";
        c2.fillText(txt, px, ly + 0.5);
      });
      c2.restore();
    }

    function drawCutPopup() {
      var pop = $("raftCutPopup"), cv = $("raftCutCanvas");
      if (!pop || !cv) { return; }
      var ttlEl = $("rcpTitle");
      var isLight = document.body.classList.contains("light");
      var pillBg = isLight ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.92)";
      var padL = 44, padR = 16, padT = 26, padB = 22;

      function setupCanvas() {
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var W = cv.clientWidth || 440, H = 195;
        cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
        var c2 = cv.getContext("2d");
        c2.setTransform(dpr, 0, 0, dpr, 0, 0);
        c2.clearRect(0, 0, W, H);
        return { c2: c2, W: W, H: H, pw: W - padL - padR, ph: H - padT - padB };
      }

      // 模式 A：SAFE 设计板带沿程内力与配筋包络图（带坐标刻度与曲线数值标注）
      if (ui.activeStripId && fnd.results && fnd.results.rebar && fnd.results.rebar.strips) {
        var st = fnd.results.rebar.strips.find(function (s) { return s.id === ui.activeStripId; });
        if (st && st.stations && st.stations.length) {
          pop.classList.remove("hidden");
          if (ttlEl) { ttlEl.textContent = "板带包络：" + st.name + " (w=" + st.width + "m)"; }
          var g = setupCanvas();
          var c2 = g.c2, W = g.W, H = g.H, pw = g.pw, ph = g.ph;
          var key = ui.cutVar || "asXBot";
          var showMoment = (key === "mx" || key === "my");
          var showTop = (key === "asXTop" || key === "asYTop");

          if (showMoment) {
            var mVals = st.stations.map(function (p) { return p.mSigned; });
            var loM = Math.min(0, Math.min.apply(null, mVals)), hiM = Math.max(0, Math.max.apply(null, mVals));
            if (Math.abs(hiM - loM) < 1e-6) { hiM = loM + 1; }
            var padM = (hiM - loM) * 0.14;
            loM = loM < 0 ? loM - padM : 0; hiM = hiM > 0 ? hiM + padM : 0;
            drawPopupAxesAndGrid(c2, W, H, padL, padR, padT, padB, loM, hiM, st.L, isLight);
            var xsM = [], ysM = [];
            c2.strokeStyle = isLight ? "#2563eb" : "#60a5fa"; c2.lineWidth = 2; c2.beginPath();
            st.stations.forEach(function (p, idx) {
              var px = padL + (p.s / Math.max(1e-6, st.L)) * pw;
              var py = padT + ph - ((p.mSigned - loM) / (hiM - loM)) * ph;
              xsM.push(px); ysM.push(py);
              if (idx === 0) { c2.moveTo(px, py); } else { c2.lineTo(px, py); }
            });
            c2.stroke();
            drawPopupCurveLabels(c2, xsM, ysM, mVals, isLight ? "#1d4ed8" : "#93c5fd", pillBg, 46, -10);
            c2.fillStyle = isLight ? "#334155" : "#cbd5e1"; c2.font = "10.5px sans-serif";
            c2.fillText("积分弯矩 M (kN·m/m)  M底max=" + st.maxMBot + "  M顶max=" + st.maxMTop, padL, 13);
          } else {
            var reqKey = showTop ? "asTop" : "asBot";
            var provKey = showTop ? "asProvTop" : "asProvBot";
            var reqArr = st.stations.map(function (p) { return p[reqKey]; });
            var provArr = st.stations.map(function (p) { return p[provKey]; });
            var maxA = Math.max(100, Math.max.apply(null, reqArr.concat(provArr)) * 1.18);
            drawPopupAxesAndGrid(c2, W, H, padL, padR, padT, padB, 0, maxA, st.L, isLight);
            var xsR = [], ysR = [], xsP = [], ysP = [];
            // 所需 As（蓝实线 + 浅填）
            c2.beginPath();
            st.stations.forEach(function (p, idx) {
              var px = padL + (p.s / Math.max(1e-6, st.L)) * pw;
              var py = padT + ph - (p[reqKey] / maxA) * ph;
              xsR.push(px); ysR.push(py);
              if (idx === 0) { c2.moveTo(px, py); } else { c2.lineTo(px, py); }
            });
            c2.strokeStyle = isLight ? "#2563eb" : "#60a5fa"; c2.lineWidth = 2; c2.stroke();
            // 实配 As（绿虚线）
            c2.beginPath();
            st.stations.forEach(function (p, idx) {
              var px = padL + (p.s / Math.max(1e-6, st.L)) * pw;
              var py = padT + ph - (p[provKey] / maxA) * ph;
              xsP.push(px); ysP.push(py);
              if (idx === 0) { c2.moveTo(px, py); } else { c2.lineTo(px, py); }
            });
            c2.strokeStyle = isLight ? "#059669" : "#34d399"; c2.lineWidth = 2; c2.setLineDash([6, 3]); c2.stroke(); c2.setLineDash([]);
            drawPopupCurveLabels(c2, xsR, ysR, reqArr, isLight ? "#1d4ed8" : "#93c5fd", pillBg, 46, -10);
            drawPopupCurveLabels(c2, xsP, ysP, provArr, isLight ? "#059669" : "#34d399", pillBg, 110, 11);
            c2.fillStyle = isLight ? "#334155" : "#cbd5e1"; c2.font = "10.5px sans-serif";
            c2.fillText((showTop ? "板顶" : "板底") + " 蓝=所需As 绿虚=实配As (mm²/m)  建议:" + (showTop ? st.topSpec.text : st.botSpec.text), padL, 13);
          }
          return;
        }
      }

      // 模式 B：剖切线沿程曲线（支持所需 As 与实配 As 双曲线叠加 + 曲线数值标注）
      if (!ui.activeCut || !fnd.results) { pop.classList.add("hidden"); return; }
      var prof = RF.sampleSectionCut(fnd, ui.activeCut.x1, ui.activeCut.y1, ui.activeCut.x2, ui.activeCut.y2, ui.comboId, 48);
      if (!prof || !prof.samples.length) { pop.classList.add("hidden"); return; }
      pop.classList.remove("hidden");
      if (ttlEl) { ttlEl.textContent = "剖切线结果曲线"; }
      var gb = setupCanvas();
      var c2b = gb.c2, Wb = gb.W, Hb = gb.H, pwb = gb.pw, phb = gb.ph;
      var keyB = ui.cutVar || "pk";
      var provMap = { asXBot: "asProvXBot", asYBot: "asProvYBot", asXTop: "asProvXTop", asYTop: "asProvYTop" };
      var provK = provMap[keyB];
      var vals = prof.samples.map(function (s) { return s[keyB]; });
      var allVals = provK ? vals.concat(prof.samples.map(function (s) { return s[provK]; })) : vals;
      var minV = provK ? 0 : Math.min.apply(null, allVals);
      var maxV = Math.max.apply(null, allVals);
      if (Math.abs(maxV - minV) < 1e-6) { maxV = minV + 1; }
      var padV = (maxV - minV) * 0.14;
      if (!provK) { minV -= padV * 0.4; }
      maxV += padV;
      drawPopupAxesAndGrid(c2b, Wb, Hb, padL, padR, padT, padB, minV, maxV, prof.L, isLight);

      var xsB = [], ysB = [];
      c2b.strokeStyle = isLight ? "#2563eb" : "#60a5fa"; c2b.lineWidth = 2; c2b.beginPath();
      prof.samples.forEach(function (s, idx) {
        var px = padL + (s.s / Math.max(1e-6, prof.L)) * pwb;
        var py = padT + phb - ((s[keyB] - minV) / (maxV - minV)) * phb;
        xsB.push(px); ysB.push(py);
        if (idx === 0) { c2b.moveTo(px, py); } else { c2b.lineTo(px, py); }
      });
      c2b.stroke();
      drawPopupCurveLabels(c2b, xsB, ysB, vals, isLight ? "#1d4ed8" : "#93c5fd", pillBg, 46, -10);

      if (provK) {
        var pVals = prof.samples.map(function (s) { return s[provK]; });
        var xsPB = [], ysPB = [];
        c2b.strokeStyle = isLight ? "#059669" : "#34d399"; c2b.lineWidth = 2; c2b.setLineDash([6, 3]); c2b.beginPath();
        prof.samples.forEach(function (s, idx) {
          var px = padL + (s.s / Math.max(1e-6, prof.L)) * pwb;
          var py = padT + phb - ((s[provK] - minV) / (maxV - minV)) * phb;
          xsPB.push(px); ysPB.push(py);
          if (idx === 0) { c2b.moveTo(px, py); } else { c2b.lineTo(px, py); }
        });
        c2b.stroke(); c2b.setLineDash([]);
        drawPopupCurveLabels(c2b, xsPB, ysPB, pVals, isLight ? "#059669" : "#34d399", pillBg, 110, 11);
        c2b.fillStyle = isLight ? "#334155" : "#cbd5e1"; c2b.font = "10.5px sans-serif";
        c2b.fillText("L=" + prof.L + "m  蓝=所需As(max " + Math.max.apply(null, vals).toFixed(0) + ")  绿虚=实配As", padL, 13);
      } else {
        c2b.fillStyle = isLight ? "#334155" : "#cbd5e1"; c2b.font = "10.5px sans-serif";
        c2b.fillText("L=" + prof.L + "m  min=" + Math.min.apply(null, vals).toFixed(2) + "  max=" + Math.max.apply(null, vals).toFixed(2), padL, 13);
      }
    }

    function showPunchCard(colId) {
      var card = $("raftPunchCard");
      if (!card) { return; }
      ui.selectedPunchId = colId;
      var row = colId && fnd.results && fnd.results.verifications &&
        fnd.results.verifications.punching.rows.find(function (r) { return r.id === colId; });
      if (!row) { card.classList.add("hidden"); return; }
      card.classList.remove("hidden");
      card.innerHTML = '<div style="display:flex;justify-content:space-between;margin-bottom:4px"><b>冲切验算：' + esc(row.label) + '</b><button type="button" class="ibtn ghost" id="raftPunchClose">✕</button></div>' +
        '<div>位置：' + row.posType + ' ｜ h0=' + row.h0 + 'm ｜ um=' + row.um + 'm' + (row.umHoleDeduct > 0 ? (' (扣洞-' + row.umHoleDeduct + 'm)') : '') + '</div>' +
        '<div>Nd=' + row.Nd + 'kN ｜ 净冲切力 Fl=' + row.Fl + 'kN</div>' +
        '<div>τv=' + row.tauV + ' + τM=' + row.tauM + ' = <b>' + row.tauMax + ' kPa</b></div>' +
        '<div>限值 0.7βhftη = <b>' + row.tauLim + ' kPa</b> ｜ 利用比 <b>' + row.ratio + '</b></div>' +
        (row.stirrup ? '<div style="margin-top:3px;color:' + (row.pass ? 'var(--ok-dot)' : '#f87171') + '">' + esc(row.stirrup.text) + '</div>' : '');
      var cl = $("raftPunchClose");
      if (cl) { cl.onclick = function () { ui.selectedPunchId = null; card.classList.add("hidden"); draw(); }; }
      draw();
    }

    /* ---------- 动作派发 ---------- */
    function handleAction(act) {
      if (!act) { return; }
      if (act.indexOf("tool:") === 0) {
        setTool(act.slice(5));
        return;
      }
      if (act === "extractSuper") {
        pushUndo();
        var sctx = host && host.getSuperContext ? host.getSuperContext() : null;
        var res = RF.extractSuperLoads(fnd, sctx);
        if (!res.ok) { alert(res.error); }
        else { fitView(); }
        refreshAll();
      } else if (act === "autoOutline" || act === "applyAutoOutline") {
        var cfgA = ui.autoOutlineCfg || { mode: "concave", cantilever: 1.0, alphaFactor: 1.55, jogTol: 1.0, detectHoles: true };
        pushUndo();
        var r = RF.autoOutlineFromLoads(fnd, cfgA.cantilever, {
          h: 1.0,
          mode: cfgA.mode,
          alphaFactor: cfgA.alphaFactor,
          jogTol: cfgA.jogTol,
          detectHoles: cfgA.detectHoles
        });
        if (!r) { alert("请先在第 2 步「读取上部荷载」或新建柱/墙，也可使用矩形/多边形手动绘制筏板。"); return; }
        if (ui.autoOutlineCfg) { ui.autoOutlineCfg.previewOn = false; }
        ui.selected = { type: "raft", id: r.id };
        if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[3] = true; }
        fitView();
        refreshAll();
      } else if (act === "toggleAutoOutlinePreview") {
        ui.autoOutlineCfg = ui.autoOutlineCfg || { mode: "concave", cantilever: 1.0, alphaFactor: 1.55, jogTol: 1.0, detectHoles: true, previewOn: false };
        ui.autoOutlineCfg.previewOn = !ui.autoOutlineCfg.previewOn;
        refreshAll();
      } else if (act === "batchPier") {
        pushUndo();
        (fnd.loads.superPoints || []).forEach(function (sp, idx) {
          fnd.piers.push({ id: "PD" + (fnd.piers.length + 1), name: "柱墩 " + sp.id, x: sp.x, y: sp.y, bx: 2.2, by: 2.2, hd: 0.4, dir: "down", slope: true, colId: sp.id });
        });
        RF.markDirty(fnd, 4);
        refreshAll();
      } else if (act === "addExtraArea") {
        var q = parseFloat(prompt("输入附加面荷载 q (kPa，向下为正)：", "20"));
        if (!isFinite(q)) { return; }
        pushUndo();
        fnd.loads.extra.push({ id: "EA" + (fnd.loads.extra.length + 1), type: "area", caseId: ui.loadCase, q: q, pts: null });
        RF.markDirty(fnd, 5);
        refreshAll();
      } else if (act === "genMesh") {
        var mr = RF.generateMesh(fnd);
        if (!mr.ok) { alert(mr.error); }
        RF.checkModel(fnd);
        refreshAll();
      } else if (act === "runCheck") {
        RF.checkModel(fnd);
        refreshAll();
      } else if (act === "solveRaft") {
        var sr = RF.solveRaft(fnd);
        if (!sr.ok) { alert(sr.error); }
        else {
          ui.legendLo = null; ui.legendHi = null;
          if (!ui.deformScaleManual) { ui.deformScale3d = getAutoDeformScale(); }
        }
        refreshAll();
      } else if (act === "toggleMeshK") {
        ui.meshDisplay = (ui.meshDisplay === "k") ? "none" : "k";
        refreshAll();
      } else if (act === "toggleMeshH") {
        ui.meshDisplay = (ui.meshDisplay === "h") ? "none" : "h";
        refreshAll();
      } else if (act === "toggle3dView") {
        ui.view3d = !(ui.view3d && !ui.extrude3d);
        ui.extrude3d = false;
        syncFixedRibbonState();
        refreshAll();
      } else if (act === "toggle3dExtrude") {
        if (ui.view3d && ui.extrude3d) { ui.extrude3d = false; }
        else { ui.view3d = true; ui.extrude3d = true; }
        syncFixedRibbonState();
        refreshAll();
      } else if (act === "autoDeformScale") {
        ui.deformScaleManual = false;
        ui.deformScale3d = getAutoDeformScale();
        refreshAll();
      } else if (act === "zeroDeformScale") {
        ui.deformScaleManual = true;
        ui.deformScale3d = 0;
        refreshAll();
      } else if (act === "createNewComp") {
        pushUndo();
        var nc = ui.newCompForm || {};
        var created = RF.addCustomSuperPoint(fnd, Object.assign({}, nc, { caseId: ui.loadCase }));
        if (created) {
          ui.selectedCols = [created.id];
          ui.selected = { type: "col", id: created.id };
        }
        refreshAll();
      } else if (act === "applyBatchColForce") {
        if (!ui.selectedCols || !ui.selectedCols.length) { return; }
        var bN = $("raft-batch-N") && $("raft-batch-N").value !== "" ? Number($("raft-batch-N").value) : null;
        var bMx = $("raft-batch-Mx") && $("raft-batch-Mx").value !== "" ? Number($("raft-batch-Mx").value) : null;
        var bMy = $("raft-batch-My") && $("raft-batch-My").value !== "" ? Number($("raft-batch-My").value) : null;
        var bSc = $("raft-batch-scale") && $("raft-batch-scale").value !== "" ? Number($("raft-batch-scale").value) : null;
        pushUndo();
        ui.selectedCols.forEach(function (cid) {
          var sp = (fnd.loads.superPoints || []).find(function (x) { return x.id === cid; });
          if (!sp) { return; }
          var cur = (sp.cases && sp.cases[ui.loadCase]) || { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0 };
          var patch = {};
          if (bSc != null && isFinite(bSc)) {
            patch.N = (cur.N || 0) * bSc;
            patch.Mx = (cur.Mx || 0) * bSc;
            patch.My = (cur.My || 0) * bSc;
            patch.Vx = (cur.Vx || 0) * bSc;
            patch.Vy = (cur.Vy || 0) * bSc;
          }
          if (bN != null && isFinite(bN)) { patch.N = bN; }
          if (bMx != null && isFinite(bMx)) { patch.Mx = bMx; }
          if (bMy != null && isFinite(bMy)) { patch.My = bMy; }
          if (Object.keys(patch).length) { RF.modifySuperPointLoad(fnd, cid, ui.loadCase, patch); }
        });
        refreshAll();
      } else if (act === "resetSelColLoad") {
        if (!ui.selectedCols || !ui.selectedCols.length) { return; }
        pushUndo();
        ui.selectedCols.forEach(function (cid) { RF.resetSuperPointLoad(fnd, cid, ui.loadCase); });
        refreshAll();
      } else if (act === "deleteSelCols") {
        if (!ui.selectedCols || !ui.selectedCols.length) { return; }
        pushUndo();
        RF.setSuperPointDeleted(fnd, ui.selectedCols, true);
        refreshAll();
      } else if (act === "restoreSelCols") {
        if (!ui.selectedCols || !ui.selectedCols.length) { return; }
        pushUndo();
        RF.setSuperPointDeleted(fnd, ui.selectedCols, false);
        refreshAll();
      } else if (act === "removeCustomCols") {
        if (!ui.selectedCols || !ui.selectedCols.length) { return; }
        pushUndo();
        fnd.loads.superPoints = (fnd.loads.superPoints || []).filter(function (sp) {
          return !(sp.isCustom && ui.selectedCols.indexOf(sp.id) >= 0);
        });
        ui.selectedCols = [];
        ui.selected = null;
        RF.recalcSuperSumN(fnd);
        RF.markDirty(fnd, 4);
        refreshAll();
      } else if (act === "clearSelCols") {
        ui.selectedCols = [];
        ui.selected = null;
        refreshAll();
      } else if (act === "applyMeshProp") {
        if (!ui.selectedMeshIds || !ui.selectedMeshIds.length) { return; }
        var mk = $("raft-mel-k") && $("raft-mel-k").value !== "" ? Number($("raft-mel-k").value) : null;
        var mh = $("raft-mel-h") && $("raft-mel-h").value !== "" ? (Number($("raft-mel-h").value) / 1000) : null;
        var mz = $("raft-mel-z") && $("raft-mel-z").value !== "" ? Number($("raft-mel-z").value) : null;
        var mq = $("raft-mel-q") && $("raft-mel-q").value !== "" ? Number($("raft-mel-q").value) : null;
        var mqc = $("raft-mel-qcase") && $("raft-mel-qcase").value ? $("raft-mel-qcase").value : null;
        var mcn = $("raft-mel-conc") && $("raft-mel-conc").value ? $("raft-mel-conc").value : null;
        var patch = {};
        if (mk != null && isFinite(mk) && mk > 0) { patch.k = mk; }
        if (mh != null && isFinite(mh) && mh > 0.05) { patch.h = mh; }
        if (mz != null && isFinite(mz)) { patch.zBottom = mz; }
        if (mq != null && isFinite(mq)) { patch.qAdd = mq; }
        if (mqc) { patch.qAddCase = mqc; }
        if (mcn) { patch.conc = mcn; }
        if (Object.keys(patch).length) {
          pushUndo();
          RF.applyMeshElemOverride(fnd, ui.selectedMeshIds, patch);
          refreshAll();
        }
      } else if (act === "resetMeshProp") {
        if (!ui.selectedMeshIds || !ui.selectedMeshIds.length) { return; }
        pushUndo();
        RF.resetMeshElemOverride(fnd, ui.selectedMeshIds);
        refreshAll();
      } else if (act === "clearSelMesh") {
        ui.selectedMeshIds = [];
        refreshAll();
      } else if (act === "toggleOverlay") {
        ui.showOverlay = !ui.showOverlay;
        renderRibbonDynamic();
        draw();
      } else if (act === "toggleCellVals") {
        ui.showCellVals = !ui.showCellVals;
        renderRibbonDynamic();
        draw();
      } else if (act === "toggleRebarPlan") {
        setRebarViewMode(ui.rebarViewMode === "uniform" ? "contour" : "uniform");
      } else if (act === "toggleIsolines") {
        ui.showIsolines = !ui.showIsolines;
        renderRibbonDynamic();
        draw();
      } else if (act === "autoStrips") {
        pushUndo();
        var sts = RF.autoGenerateStrips(fnd, { keepCustom: true });
        if (!sts.length) { alert("请先布置筏板轮廓。"); return; }
        ui.rebarViewMode = "strip";
        if (!ui.stripDisplay || ui.stripDisplay === "none") { ui.stripDisplay = "X"; }
        var firstSt = sts.find(function (s) { return shouldShowStrip(s, ui.stripDisplay); }) || sts[0];
        ui.activeStripId = firstSt.id;
        ui.activeCut = null;
        ui.cutVar = "asXBot";
        if ($("rcpVar")) { $("rcpVar").value = "asXBot"; }
        refreshAll();
        drawCutPopup();
      } else if (act === "importDXF") {
        var inp = document.createElement("input");
        inp.type = "file"; inp.accept = ".dxf";
        inp.onchange = function () {
          var f = inp.files && inp.files[0];
          if (!f) { return; }
          var reader = new FileReader();
          reader.onload = function () {
            pushUndo();
            var ir = RF.importOutlineFromDXF(fnd, String(reader.result || ""), { replace: true });
            if (!ir.ok) { alert(ir.error); return; }
            if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[3] = true; }
            fitView(); refreshAll();
          };
          reader.readAsText(f);
        };
        inp.click();
      } else if (act === "resetUserZones") {
        pushUndo();
        if (fnd.rebarPlan) { fnd.rebarPlan.userZoneEdits = {}; fnd.rebarPlan.manualZones = []; }
        ui.activeAddZoneId = null;
        RF.recomputeRebar(fnd);
        refreshAll();
      } else if (act === "exportDXF") {
        var dxf = RF.exportRebarDXF(fnd);
        var blobD = new Blob([dxf], { type: "application/dxf;charset=utf-8" });
        var urlD = URL.createObjectURL(blobD);
        var aD = document.createElement("a");
        aD.download = "framelab_raft_rebar.dxf";
        aD.href = urlD; aD.click();
        setTimeout(function () { URL.revokeObjectURL(urlD); }, 1000);
      } else if (act === "exportPNG") {
        if (!canvas) { return; }
        var a = document.createElement("a");
        var tagPng = (ui.activeStep === 6 && ui.rebarViewMode !== "contour") ? ui.rebarViewMode : ui.contourVar;
        a.download = "framelab_raft_" + tagPng + ".png";
        a.href = canvas.toDataURL("image/png");
        a.click();
      } else if (act === "exportSVG") {
        var svg = RF.exportRebarSVG(fnd, { light: true });
        var blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a2 = document.createElement("a");
        a2.download = "framelab_raft_rebar.svg";
        a2.href = url; a2.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      } else if (act === "exportCSV") {
        var csv = RF.exportRebarCSV(fnd);
        var blobC = new Blob([csv], { type: "text/csv;charset=utf-8" });
        var urlC = URL.createObjectURL(blobC);
        var a3 = document.createElement("a");
        a3.download = "framelab_raft_rebar.csv";
        a3.href = urlC; a3.click();
        setTimeout(function () { URL.revokeObjectURL(urlC); }, 1000);
      } else if (act === "calcBrief" || act === "calcDetail") {
        var html = RF.exportCalcBookHTML(fnd, act === "calcBrief" ? "brief" : "detail");
        var w = window.open("", "_blank");
        if (w) { w.document.write(html); w.document.close(); }
      }
    }

    /* ---------- 画布鼠标与键盘事件 ---------- */
    function bindCanvasEvents() {
      if (!canvas) { return; }
      canvas.addEventListener("contextmenu", function (e) { e.preventDefault(); });

      canvas.addEventListener("wheel", function (e) {
        e.preventDefault();
        var rect = canvas.getBoundingClientRect();
        var sx = e.clientX - rect.left, sy = e.clientY - rect.top;
        if (ui.view3d) {
          ui.cam3d.zoom = Math.max(0.25, Math.min(4.0, ui.cam3d.zoom * (e.deltaY < 0 ? 1.12 : 0.89)));
        } else {
          var before = s2w(sx, sy);
          ui.cam2d.scale = Math.max(2, Math.min(200, ui.cam2d.scale * (e.deltaY < 0 ? 1.15 : 0.87)));
          var after = s2w(sx, sy);
          ui.cam2d.cx += before[0] - after[0];
          ui.cam2d.cy += before[1] - after[1];
        }
        draw();
      }, { passive: false });

      canvas.addEventListener("mousedown", function (e) {
        var rect = canvas.getBoundingClientRect();
        var sx = e.clientX - rect.left, sy = e.clientY - rect.top;
        if (e.button === 1 || e.button === 2) {
          if (ui.view3d) { ui.orbitDrag = { x: sx, y: sy, yaw: ui.cam3d.yaw, pitch: ui.cam3d.pitch }; }
          else { ui.panDrag = { x: sx, y: sy, cx: ui.cam2d.cx, cy: ui.cam2d.cy }; }
          return;
        }
        if (ui.view3d) {
          ui.orbitDrag = { x: sx, y: sy, yaw: ui.cam3d.yaw, pitch: ui.cam3d.pitch };
          return;
        }
        var w = s2w(sx, sy);
        var sn = snapWorld(w[0], w[1]);

        if (ui.tool === "select") {
          // 0a. 第 2 步：点选/框选上部柱与墙构件
          if (ui.activeStep === 2) {
            var hitSp = hitTestSuperPoint(sx, sy, w[0], w[1]);
            if (hitSp) {
              if (e.shiftKey || e.ctrlKey || e.metaKey) {
                var idxC = ui.selectedCols.indexOf(hitSp.id);
                if (idxC >= 0) { ui.selectedCols.splice(idxC, 1); }
                else { ui.selectedCols.push(hitSp.id); }
              } else {
                ui.selectedCols = [hitSp.id];
              }
              ui.selected = ui.selectedCols.length ? { type: "col", id: ui.selectedCols[0] } : null;
              refreshAll();
              return;
            }
            // 空白处按下启动框选
            ui.boxSelect = { sx0: sx, sy0: sy, sx1: sx, sy1: sy, additive: !!(e.shiftKey || e.ctrlKey || e.metaKey) };
            return;
          }
          // 0b. 第 4 步：点选/框选有限元网格单元
          if (ui.activeStep === 4 && fnd.mesh && fnd.mesh.data) {
            var hitIdxM = hitTestMeshElem(w[0], w[1]);
            if (hitIdxM >= 0) {
              var hitEl = fnd.mesh.data.elems[hitIdxM];
              if (e.shiftKey || e.ctrlKey || e.metaKey) {
                var idxM = ui.selectedMeshIds.indexOf(hitEl.id);
                if (idxM >= 0) { ui.selectedMeshIds.splice(idxM, 1); }
                else { ui.selectedMeshIds.push(hitEl.id); }
                refreshAll();
                return;
              }
              // 同时支持拖拽框选多个网格（若松手位移<=5px则单选该网格）
              ui.boxSelect = { sx0: sx, sy0: sy, sx1: sx, sy1: sy, additive: false, clickElemId: hitEl.id };
              return;
            }
            ui.boxSelect = { sx0: sx, sy0: sy, sx1: sx, sy1: sy, additive: !!(e.shiftKey || e.ctrlKey || e.metaKey), clickElemId: null };
            return;
          }
          // 1. 拖拽选中筏板顶点
          if (ui.activeStep === 3 && ui.selected && ui.selected.type === "raft") {
            var sr = fnd.rafts.find(function (r) { return r.id === ui.selected.id; });
            if (sr) {
              for (var vi = 0; vi < sr.pts.length; vi++) {
                var vp = w2s(sr.pts[vi][0], sr.pts[vi][1]);
                if (Math.hypot(vp[0] - sx, vp[1] - sy) <= 9) {
                  pushUndo();
                  ui.dragVertex = { raft: sr, idx: vi };
                  return;
                }
              }
            }
          }
          // 2. 第 5 步点击柱显示冲切临界截面
          if (ui.activeStep === 5 && fnd.results) {
            var hitCol = (fnd.loads.superPoints || []).find(function (sp) {
              var cp = w2s(sp.x, sp.y);
              return Math.hypot(cp[0] - sx, cp[1] - sy) <= 14;
            });
            if (hitCol) { showPunchCard(hitCol.id); return; }
          }
          // 2b. 第 6 步板带模式：点选板带原位高亮并弹出详细弯矩/配筋曲线
          if (ui.activeStep === 6 && ui.rebarViewMode === "strip" && fnd.strips && fnd.strips.length) {
            var hitSt = (fnd.strips || []).find(function (st) {
              if (!shouldShowStrip(st, ui.stripDisplay)) { return false; }
              var dx = st.x2 - st.x1, dy = st.y2 - st.y1, L = Math.hypot(dx, dy);
              if (L < 0.1) { return false; }
              var ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
              var rx = w[0] - st.x1, ry = w[1] - st.y1;
              var pL = rx * ux + ry * uy, pT = rx * nx + ry * ny;
              return pL >= -0.2 && pL <= L + 0.2 && Math.abs(pT) <= (st.width || 2.0) * 0.5;
            });
            if (hitSt) {
              ui.activeStripId = hitSt.id;
              ui.activeCut = null;
              if (ui.stripContent === "moment") {
                ui.cutVar = hitSt.dir === "Y" ? "my" : "mx";
              } else {
                ui.cutVar = hitSt.dir === "Y" ? (ui.stripFace === "top" ? "asYTop" : "asYBot") : (ui.stripFace === "top" ? "asXTop" : "asXBot");
              }
              if ($("rcpVar")) { $("rcpVar").value = ui.cutVar; }
              refreshAll();
              drawCutPopup();
              return;
            }
          }
          // 2c. 第 6 步均匀补强模式：点选当前方向/面的局部附加筋区进入编辑
          if (ui.activeStep === 6 && ui.rebarViewMode === "uniform" && fnd.results && fnd.results.rebar && fnd.results.rebar.grouped) {
            var azHit = (fnd.results.rebar.grouped.addZones || []).find(function (az) {
              var isTop = az.key === "asXTop" || az.key === "asYTop";
              var azDir = (az.dir === "Y" || az.key === "asYBot" || az.key === "asYTop") ? "Y" : "X";
              if (azDir !== (ui.uniformDir === "Y" ? "Y" : "X")) { return false; }
              if (ui.uniformFace === "bot" && isTop) { return false; }
              if (ui.uniformFace === "top" && !isTop) { return false; }
              var eb = az.extBbox || az.bbox;
              return w[0] >= eb.minX && w[0] <= eb.maxX && w[1] >= eb.minY && w[1] <= eb.maxY;
            });
            if (azHit) {
              ui.activeAddZoneId = azHit.id;
              refreshAll();
              return;
            }
          }
          // 3. 点选柱墩/筏板
          var hitPier = (fnd.piers || []).find(function (pd) {
            return Math.abs(w[0] - pd.x) <= pd.bx * 0.5 && Math.abs(w[1] - pd.y) <= pd.by * 0.5;
          });
          if (hitPier) { ui.selected = { type: "pier", id: hitPier.id }; refreshAll(); return; }
          var hitRaft = (fnd.rafts || []).find(function (r) { return RF.pointInRaft(w[0], w[1], r); });
          ui.selected = hitRaft ? { type: "raft", id: hitRaft.id } : null;
          refreshAll();
          return;
        }

        // 单点放置工具
        if (ui.tool === "pier") {
          pushUndo();
          var id = "PD" + (fnd.piers.length + 1);
          fnd.piers.push({ id: id, name: "柱墩 " + id, x: sn.x, y: sn.y, bx: 2.2, by: 2.2, hd: 0.4, dir: "down", slope: true });
          RF.markDirty(fnd, 4);
          refreshAll();
          return;
        }
        if (ui.tool === "sump") {
          pushUndo();
          var sid = "JS" + (fnd.sumps.length + 1);
          fnd.sumps.push({ id: sid, name: "集水坑 " + sid, x: sn.x, y: sn.y, lx: 1.5, ly: 1.5, depth: 1.2, wallT: 0.3, slopeAngle: 45 });
          RF.markDirty(fnd, 4);
          refreshAll();
          return;
        }
        if (ui.tool === "pile") {
          pushUndo();
          var pid = "P" + (fnd.piles.length + 1);
          fnd.piles.push({ id: pid, name: "桩 " + pid, kind: "pile", x: sn.x, y: sn.y, d: 0.6, L: 18, Ra: 1800, Rta: 600, Kp: 80000 });
          RF.markDirty(fnd, 4);
          refreshAll();
          return;
        }
        if (ui.tool === "addCol") {
          pushUndo();
          var ncC = ui.newCompForm || {};
          var newC = RF.addCustomSuperPoint(fnd, {
            kind: "col", x: sn.x, y: sn.y,
            bx: ncC.bx || 0.5, by: ncC.by || 0.5,
            caseId: ui.loadCase, N: ncC.N != null ? ncC.N : 1000, Mx: ncC.Mx || 0, My: ncC.My || 0
          });
          if (newC) {
            ui.selectedCols = [newC.id];
            ui.selected = { type: "col", id: newC.id };
          }
          refreshAll();
          return;
        }
        if (ui.tool === "extraPoint") {
          var Nv = parseFloat(prompt("输入附加集中力 N (kN，向下为正)：", "200"));
          if (!isFinite(Nv)) { return; }
          pushUndo();
          fnd.loads.extra.push({ id: "EP" + (fnd.loads.extra.length + 1), type: "point", caseId: ui.loadCase, x: sn.x, y: sn.y, N: Nv, Mx: 0, My: 0 });
          RF.markDirty(fnd, 5);
          refreshAll();
          return;
        }
        if (ui.tool === "offsetEdge") {
          var hitR = null, hitE = -1, bestD = 12 / ui.cam2d.scale;
          (fnd.rafts || []).forEach(function (r) {
            var pts = r.pts || [];
            for (var i = 0; i < pts.length; i++) {
              var a = pts[i], b = pts[(i + 1) % pts.length];
              var dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
              var t = Math.max(0, Math.min(1, ((w[0] - a[0]) * dx + (w[1] - a[1]) * dy) / l2));
              var d = Math.hypot(w[0] - (a[0] + t * dx), w[1] - (a[1] + t * dy));
              if (d < bestD) { bestD = d; hitR = r; hitE = i; }
            }
          });
          if (hitR && hitE >= 0) {
            var dist = parseFloat(prompt("输入该边向外偏移距离 (m，正值外扩/负值内缩)：", "0.5"));
            if (isFinite(dist)) {
              pushUndo();
              hitR.pts = RF.offsetEdge(hitR.pts, hitE, dist);
              RF.markDirty(fnd, 4);
              refreshAll();
            }
          }
          return;
        }

        // 两点 / 多点绘制工具
        ui.draftPts.push([sn.x, sn.y]);
        if (ui.tool !== "poly" && ui.draftPts.length === 2) {
          var a = ui.draftPts[0], b = ui.draftPts[1];
          ui.draftPts = [];
          if (ui.tool === "rect") {
            pushUndo();
            var rid = "R" + (fnd.rafts.length + 1);
            fnd.rafts.push({ id: rid, name: "筏板 " + rid, pts: RF.rectPoly(a[0], a[1], b[0], b[1]), h: 1.0, zBottom: fnd.params.zBottom, conc: null, k: null, holes: [] });
            ui.selected = { type: "raft", id: rid };
            RF.markDirty(fnd, 4);
          } else if (ui.tool === "hole" && fnd.rafts.length) {
            pushUndo();
            var hostR = fnd.rafts[0];
            hostR.holes = hostR.holes || [];
            hostR.holes.push({ id: "H" + (hostR.holes.length + 1), pts: RF.rectPoly(a[0], a[1], b[0], b[1]) });
            RF.markDirty(fnd, 4);
          } else if (ui.tool === "thicken") {
            pushUndo();
            var tid = "TZ" + (fnd.thickenZones.length + 1);
            fnd.thickenZones.push({ id: tid, name: "加厚区 " + tid, pts: RF.rectPoly(a[0], a[1], b[0], b[1]), h: 1.4, dzBottom: -0.4, slopeAngle: 45 });
            RF.markDirty(fnd, 4);
          } else if (ui.tool === "kzone") {
            var kv = parseFloat(prompt("输入该区域基床系数 k (kN/m³)：", "35000"));
            if (isFinite(kv) && kv > 0) {
              pushUndo();
              var kid = "KZ" + (fnd.kZones.length + 1);
              fnd.kZones.push({ id: kid, name: "分区k " + kid, pts: RF.rectPoly(a[0], a[1], b[0], b[1]), k: kv });
              RF.markDirty(fnd, 4);
            }
          } else if (ui.tool === "strip") {
            pushUndo();
            var stid = "HJ" + (fnd.postPourStrips.length + 1);
            fnd.postPourStrips.push({ id: stid, name: "后浇带 " + stid, x1: a[0], y1: a[1], x2: b[0], y2: b[1], width: 0.8 });
          } else if (ui.tool === "beam") {
            pushUndo();
            var bid = "DL" + (fnd.beams.length + 1);
            fnd.beams.push({ id: bid, name: "地基梁 " + bid, x1: a[0], y1: a[1], x2: b[0], y2: b[1], b: 0.5, h: 1.2, dir: "up" });
            RF.markDirty(fnd, 4);
          } else if (ui.tool === "addWall") {
            pushUndo();
            var ncW = ui.newCompForm || {};
            var newW = RF.addCustomSuperPoint(fnd, {
              kind: "wall", x1: a[0], y1: a[1], x2: b[0], y2: b[1],
              t: ncW.t || 0.25,
              caseId: ui.loadCase, N: ncW.N != null ? ncW.N : 1500, Mx: ncW.Mx || 0, My: ncW.My || 0
            });
            if (newW) {
              ui.selectedCols = [newW.id];
              ui.selected = { type: "col", id: newW.id };
            }
          } else if (ui.tool === "extraLine") {
            var ql = parseFloat(prompt("输入附加线荷载 q (kN/m，向下为正)：", "50"));
            if (isFinite(ql)) {
              pushUndo();
              fnd.loads.extra.push({ id: "EL" + (fnd.loads.extra.length + 1), type: "line", caseId: ui.loadCase, x1: a[0], y1: a[1], x2: b[0], y2: b[1], q: ql });
              RF.markDirty(fnd, 5);
            }
          } else if (ui.tool === "designStrip") {
            var sw = parseFloat(prompt("输入设计板带宽度 (m，默认 2.5)：", "2.5"));
            if (isFinite(sw) && sw > 0.2) {
              pushUndo();
              fnd.strips = fnd.strips || [];
              var isX = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
              var dsid = "SC" + (fnd.strips.length + 1);
              fnd.strips.push({
                id: dsid, name: "自定义板带 " + dsid, dir: isX ? "X" : "Y", kind: "custom",
                x1: a[0], y1: a[1], x2: b[0], y2: b[1], width: sw, auto: false
              });
              RF.recomputeRebar(fnd);
              ui.rebarViewMode = "strip";
              ui.stripDisplay = isX ? "X" : "Y";
              ui.activeStripId = dsid;
              ui.activeCut = null;
              ui.cutVar = isX ? "asXBot" : "asYBot";
              if ($("rcpVar")) { $("rcpVar").value = ui.cutVar; }
              drawCutPopup();
            }
          } else if (ui.tool === "addZone") {
            pushUndo();
            fnd.rebarPlan = fnd.rebarPlan || {};
            fnd.rebarPlan.manualZones = fnd.rebarPlan.manualZones || [];
            var dirM = (ui.rebarViewMode === "uniform")
              ? (ui.uniformDir === "Y" ? "Y" : "X")
              : ((ui.contourVar === "asYBot" || ui.contourVar === "marginYBot" || ui.contourVar === "asYTop" || ui.contourVar === "marginYTop") ? "Y" : "X");
            var isTopM = (ui.rebarViewMode === "uniform")
              ? (ui.uniformFace === "top")
              : (ui.contourVar === "asXTop" || ui.contourVar === "marginXTop" || ui.contourVar === "asYTop" || ui.contourVar === "marginYTop");
            var keyM = "as" + dirM + (isTopM ? "Top" : "Bot");
            var mzid = "MZ" + (fnd.rebarPlan.manualZones.length + 1);
            var bbM = RF.polyBBox([a, b]);
            fnd.rebarPlan.manualZones.push({
              id: mzid, key: keyM, dir: dirM, label: "手动附加筋 " + mzid,
              dia: 16, spacing: 150, bbox: bbM
            });
            RF.recomputeRebar(fnd);
            ui.rebarViewMode = "uniform";
            ui.showRebarPlan = true;
            ui.activeAddZoneId = mzid;
          } else if (ui.tool === "cut") {
            ui.activeStripId = null;
            ui.activeCut = { x1: a[0], y1: a[1], x2: b[0], y2: b[1] };
            if (ui.activeStep === 6 && ui.contourVar.indexOf("as") === 0) {
              ui.cutVar = ui.contourVar;
              if ($("rcpVar")) { $("rcpVar").value = ui.cutVar; }
            }
            drawCutPopup();
          }
          refreshAll();
        } else {
          draw();
        }
      });

      canvas.addEventListener("dblclick", function () {
        if (ui.tool === "poly" && ui.draftPts.length >= 3) {
          pushUndo();
          var rid = "R" + (fnd.rafts.length + 1);
          fnd.rafts.push({ id: rid, name: "筏板 " + rid, pts: ui.draftPts.slice(), h: 1.0, zBottom: fnd.params.zBottom, conc: null, k: null, holes: [] });
          ui.draftPts = [];
          ui.selected = { type: "raft", id: rid };
          RF.markDirty(fnd, 4);
          setTool("select");
          refreshAll();
        }
      });

      window.addEventListener("mousemove", function (e) {
        if (!canvas || $("raftStage").classList.contains("hidden")) { return; }
        var rect = canvas.getBoundingClientRect();
        var sx = e.clientX - rect.left, sy = e.clientY - rect.top;
        if (ui.panDrag) {
          ui.cam2d.cx = ui.panDrag.cx - (sx - ui.panDrag.x) / ui.cam2d.scale;
          ui.cam2d.cy = ui.panDrag.cy + (sy - ui.panDrag.y) / ui.cam2d.scale;
          draw(); return;
        }
        if (ui.orbitDrag) {
          ui.cam3d.yaw = ui.orbitDrag.yaw + (sx - ui.orbitDrag.x) * 0.008;
          ui.cam3d.pitch = Math.max(0.1, Math.min(1.45, ui.orbitDrag.pitch + (sy - ui.orbitDrag.y) * 0.008));
          draw(); return;
        }
        if (ui.boxSelect) {
          ui.boxSelect.sx1 = sx;
          ui.boxSelect.sy1 = sy;
          draw(); return;
        }
        if (ui.dragVertex) {
          var wv = s2w(sx, sy);
          var snv = snapWorld(wv[0], wv[1]);
          ui.dragVertex.raft.pts[ui.dragVertex.idx] = [snv.x, snv.y];
          RF.markDirty(fnd, 4);
          draw(); return;
        }
        if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) {
          if ($("raftHoverBox")) { $("raftHoverBox").classList.add("hidden"); }
          if (ui.hoverWorld || ui.snapPt) {
            ui.hoverWorld = null;
            ui.snapPt = null;
            updateStatusBar();
          }
          return;
        }
        var w = s2w(sx, sy);
        ui.hoverWorld = { x: w[0], y: w[1] };
        ui.snapPt = snapWorld(w[0], w[1]);
        updateHoverBox(sx, sy, w[0], w[1]);
        updateStatusBar();
        if (ui.draftPts.length || ui.tool !== "select") { draw(); }
      });

      window.addEventListener("mouseup", function () {
        if (ui.boxSelect) {
          var bs = ui.boxSelect;
          ui.boxSelect = null;
          var distPx = Math.hypot(bs.sx1 - bs.sx0, bs.sy1 - bs.sy0);
          var xMin = Math.min(bs.sx0, bs.sx1), xMax = Math.max(bs.sx0, bs.sx1);
          var yMin = Math.min(bs.sy0, bs.sy1), yMax = Math.max(bs.sy0, bs.sy1);
          if (ui.activeStep === 2) {
            if (distPx > 5) {
              var picked = [];
              (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
                var p = w2s(sp.x, sp.y);
                var inside = (p[0] >= xMin && p[0] <= xMax && p[1] >= yMin && p[1] <= yMax);
                if (!inside && sp.kind === "wall" && sp.x1 != null && sp.x2 != null) {
                  var pa = w2s(sp.x1, sp.y1), pb = w2s(sp.x2, sp.y2);
                  inside = (pa[0] >= xMin && pa[0] <= xMax && pa[1] >= yMin && pa[1] <= yMax) ||
                           (pb[0] >= xMin && pb[0] <= xMax && pb[1] >= yMin && pb[1] <= yMax);
                }
                if (inside) { picked.push(sp.id); }
              });
              if (bs.additive) {
                picked.forEach(function (id) { if (ui.selectedCols.indexOf(id) < 0) { ui.selectedCols.push(id); } });
              } else {
                ui.selectedCols = picked;
              }
            } else if (!bs.additive) {
              ui.selectedCols = [];
            }
            ui.selected = ui.selectedCols.length ? { type: "col", id: ui.selectedCols[0] } : null;
            refreshAll();
          } else if (ui.activeStep === 4 && fnd.mesh && fnd.mesh.data) {
            if (distPx > 5) {
              var pickedM = [];
              fnd.mesh.data.elems.forEach(function (el) {
                var pc = w2s(el.cx, el.cy);
                if (pc[0] >= xMin && pc[0] <= xMax && pc[1] >= yMin && pc[1] <= yMax) {
                  pickedM.push(el.id);
                }
              });
              if (bs.additive) {
                pickedM.forEach(function (id) { if (ui.selectedMeshIds.indexOf(id) < 0) { ui.selectedMeshIds.push(id); } });
              } else {
                ui.selectedMeshIds = pickedM;
              }
            } else if (bs.clickElemId != null) {
              ui.selectedMeshIds = [bs.clickElemId];
            } else if (!bs.additive) {
              ui.selectedMeshIds = [];
            }
            refreshAll();
          }
        }
        if (ui.dragVertex) { ui.dragVertex = null; refreshAll(); }
        ui.panDrag = null;
        ui.orbitDrag = null;
      });

      document.addEventListener("keydown", function (e) {
        if ($("raftStage") && $("raftStage").classList.contains("hidden")) { return; }
        if (e.key === "Escape") { ui.draftPts = []; ui.boxSelect = null; setTool("select"); }
        if ((e.key === "Delete" || e.key === "Backspace") && ui.activeStep === 2 && ui.selectedCols.length && !/INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || "")) {
          e.preventDefault();
          handleAction("deleteSelCols");
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
      });
    }

    function updateHoverBox(sx, sy, wx, wy) {
      var hb = $("raftHoverBox");
      if (!hb) { return; }
      var md = fnd.mesh && fnd.mesh.data;
      if (!md || ui.view3d) { hb.classList.add("hidden"); return; }
      var hitIdx = -1;
      var nodeMapH = null;
      for (var i = 0; i < md.elems.length; i++) {
        var el = md.elems[i];
        if (Math.abs(wx - el.cx) <= el.dx * 0.52 && Math.abs(wy - el.cy) <= el.dy * 0.52) {
          if (!md.unstructured) { hitIdx = i; break; }
          if (!nodeMapH) {
            nodeMapH = {};
            md.nodes.forEach(function (nd) { nodeMapH[nd.id] = nd; });
          }
          var ePts = el.nodes.map(function (nid) { var nd = nodeMapH[nid]; return nd ? [nd.x, nd.y] : [0, 0]; });
          if (RF.pointInPoly(wx, wy, ePts, true)) { hitIdx = i; break; }
        }
      }
      if (hitIdx < 0) { hb.classList.add("hidden"); return; }
      var el = md.elems[hitIdx];
      var lines = ["单元 #" + el.id + " (" + wx.toFixed(2) + ", " + wy.toFixed(2) + ")", "h=" + Math.round(el.h * 1000) + "mm · k=" + el.k + (el.qAdd ? (" · q=" + el.qAdd + "kPa") : "") + (el.customOverride ? " [改]" : "")];
      if (fnd.results) {
        if (ui.activeStep === 6 && ui.rebarViewMode === "strip") {
          var stResList = (fnd.results.rebar && fnd.results.rebar.strips) || [];
          var hitStH = stResList.find(function (st) {
            if (!shouldShowStrip(st, ui.stripDisplay)) { return false; }
            var dx = st.x2 - st.x1, dy = st.y2 - st.y1, L = Math.hypot(dx, dy);
            if (L < 0.1) { return false; }
            var ux = dx / L, uy = dy / L, nx = -uy, ny = ux;
            var rx = wx - st.x1, ry = wy - st.y1;
            var pL = rx * ux + ry * uy, pT = rx * nx + ry * ny;
            return pL >= 0 && pL <= L && Math.abs(pT) <= (st.width || 2.0) * 0.5;
          });
          if (hitStH) {
            lines.push("<b>" + esc(hitStH.name) + "</b> (w=" + hitStH.width + "m)");
            lines.push("底配:" + esc(hitStH.botSpec.text) + " ｜ 顶配:" + esc(hitStH.topSpec.text));
            if (hitStH.stations && hitStH.stations.length) {
              var bestPt = hitStH.stations[0], bestD = Infinity;
              hitStH.stations.forEach(function (pt) {
                var d = Math.hypot(pt.x - wx, pt.y - wy);
                if (d < bestD) { bestD = d; bestPt = pt; }
              });
              lines.push("M底=" + bestPt.mBot + " / M顶=" + bestPt.mTop + " kN·m/m");
              lines.push("As底=" + Math.round(bestPt.asBot) + "/" + Math.round(bestPt.asProvBot) + " · 顶=" + Math.round(bestPt.asTop) + "/" + Math.round(bestPt.asProvTop));
            }
          }
        } else if (ui.activeStep === 6 && ui.rebarViewMode === "uniform") {
          var grH = fnd.results.rebar && fnd.results.rebar.grouped;
          if (grH && grH.base) {
            lines.push("基网底:" + esc(grH.base.xBot.text + "/" + grH.base.yBot.text) + " · 顶:" + esc(grH.base.xTop.text + "/" + grH.base.yTop.text));
          }
          var azH = grH && (grH.addZones || []).find(function (az) {
            var eb = az.extBbox || az.bbox;
            var isTop = az.key === "asXTop" || az.key === "asYTop";
            var azDir = (az.dir === "Y" || az.key === "asYBot" || az.key === "asYTop") ? "Y" : "X";
            if (azDir !== (ui.uniformDir === "Y" ? "Y" : "X")) { return false; }
            if (ui.uniformFace === "bot" && isTop) { return false; }
            if (ui.uniformFace === "top" && !isTop) { return false; }
            return wx >= eb.minX && wx <= eb.maxX && wy >= eb.minY && wy <= eb.maxY;
          });
          if (azH) {
            lines.push("<b>附加: " + esc(azH.tag) + "</b> (" + esc(azH.shortLabel || azH.key) + ")");
            lines.push("L=" + azH.barLength + "m · B=" + azH.distWidth + "m · 缺口" + Math.round(azH.maxDeficit));
          }
        } else {
          var val = getElemScalar(hitIdx);
          var meta = CONTOUR_META[ui.contourVar];
          if (val != null && meta) {
            lines.push("<b>" + meta.label + " = " + val.toFixed(2) + " " + meta.unit + "</b>");
          }
          if (ui.activeStep === 6 && fnd.results.rebar && fnd.results.rebar.elems && fnd.results.rebar.elems[hitIdx]) {
            var re = fnd.results.rebar.elems[hitIdx];
            if (meta && meta.provKey) {
              var prov = re[meta.provKey];
              var diff = prov - val;
              lines.push("实配 As = " + Math.round(prov) + " mm²/m (" + (diff >= 0 ? "+" : "") + Math.round(diff) + ")");
            }
            lines.push("实配裂缝 wmax = " + re.crack.toFixed(3) + " mm");
          }
        }
      }
      hb.innerHTML = lines.join("<br/>");
      hb.style.left = Math.min((canvas.clientWidth || 600) - 180, sx + 14) + "px";
      hb.style.top = Math.max(8, sy - 10) + "px";
      hb.classList.remove("hidden");
    }

    function refreshAll() {
      renderLeftPanel();
      renderRibbonDynamic();
      draw();
    }

    /* ---------- 面板与工具条事件绑定 ---------- */
    function init(hostApi) {
      host = hostApi || {};
      if (initialized) { refreshAll(); return; }
      initialized = true;
      canvas = $("raftCanvas");
      if (canvas) { ctx = canvas.getContext("2d"); }
      bindCanvasEvents();

      // 左侧步骤条
      if ($("raftStepper")) {
        $("raftStepper").addEventListener("click", function (e) {
          var b = e.target.closest("[data-rstep]");
          if (b) { setStep(Number(b.getAttribute("data-rstep"))); }
        });
      }
      if ($("raftBtnPrev")) { $("raftBtnPrev").addEventListener("click", function () { setStep(ui.activeStep - 1); }); }
      if ($("raftBtnNext")) { $("raftBtnNext").addEventListener("click", function () { setStep(ui.activeStep + 1); }); }

      // 左侧面板表单/列表委托
      if ($("raftStepBody")) {
        $("raftStepBody").addEventListener("input", function (e) {
          var t = e.target;
          if (t && t.id === "raft-deform-slider") {
            ui.deformScale3d = Number(t.value) || 0;
            ui.deformScaleManual = true;
            var vEl = $("raft-deform-val");
            if (vEl) { vEl.textContent = "×" + Math.round(ui.deformScale3d); }
            var hEl = $("raft-deform-hint");
            if (hEl && fnd.results && fnd.results.combos) {
              var cbH = fnd.results.combos[ui.comboId] || fnd.results.combos.SLS;
              var wM = 0;
              if (cbH && cbH.data && cbH.data.wNodes) {
                cbH.data.wNodes.forEach(function (wv) { if (Math.abs(wv) > wM) { wM = Math.abs(wv); } });
              }
              hEl.textContent = "当前 3D 显示最大变形垂度 ≈ " + ((wM / 1000) * ui.deformScale3d).toFixed(2) + " m（3D 与 3D拉伸同步生效）";
            }
            if (!ui.view3d) {
              ui.view3d = true;
              syncFixedRibbonState();
            }
            draw();
          } else if (t && t.getAttribute("data-aout-range")) {
            var ak = t.getAttribute("data-aout-range");
            var av = Number(t.value);
            if (isFinite(av)) {
              ui.autoOutlineCfg = ui.autoOutlineCfg || { mode: "concave", cantilever: 1.0, alphaFactor: 1.55, jogTol: 1.0, detectHoles: true, previewOn: true };
              ui.autoOutlineCfg[ak] = av;
              ui.autoOutlineCfg.previewOn = true;
              var chkP = $("raft-aout-prevchk");
              if (chkP) { chkP.checked = true; }
              var valEl = $("raft-aout-val-" + ak);
              if (valEl) { valEl.textContent = (ak === "alphaFactor") ? av.toFixed(2) : (av.toFixed(1) + "m"); }
              var stEl = $("raft-aout-stats");
              if (stEl && RF && typeof RF.previewAutoOutline === "function") {
                var pvLive = RF.previewAutoOutline(fnd, ui.autoOutlineCfg.cantilever, ui.autoOutlineCfg);
                stEl.textContent = (pvLive && pvLive.ok)
                  ? ("预览：" + pvLive.stats.nRafts + " 块筏板 · " + pvLive.stats.nVerts + " 顶点" + (pvLive.stats.nHoles ? (" · " + pvLive.stats.nHoles + " 洞口") : "") + " · 面积 " + pvLive.stats.totalArea + " m²")
                  : "请先在第 2 步读取上部荷载或新建柱/墙";
              }
              draw();
            }
          }
        });

        $("raftStepBody").addEventListener("change", function (e) {
          var t = e.target;
          var rp = t.getAttribute("data-rp");
          var rpb = t.getAttribute("data-rpb");
          var selp = t.getAttribute("data-selp");
          var rmesh = t.getAttribute("data-rmesh");
          if (rp) {
            pushUndo();
            fnd.params[rp] = (t.type === "number") ? Number(t.value) : t.value;
            fnd.params.fa = RF.computeBearingCapacity(fnd.params).fa;
            if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[1] = true; }
            RF.markDirty(fnd, 5);
            refreshAll();
          } else if (rpb) {
            pushUndo();
            fnd.params[rpb] = !!t.checked;
            RF.markDirty(fnd, 5);
            refreshAll();
          } else if (selp && ui.selected) {
            pushUndo();
            var arr = ui.selected.type === "raft" ? fnd.rafts : fnd.piers;
            var obj = arr.find(function (x) { return x.id === ui.selected.id; });
            if (obj) {
              obj[selp] = (t.type === "number") ? (t.value === "" ? null : Number(t.value)) : t.value;
              RF.markDirty(fnd, 4);
              refreshAll();
            }
          } else if (t.getAttribute("data-spforce")) {
            var fk = t.getAttribute("data-spforce");
            var fv = Number(t.value);
            if (isFinite(fv) && ui.selectedCols && ui.selectedCols.length === 1) {
              pushUndo();
              var patchF = {}; patchF[fk] = fv;
              RF.modifySuperPointLoad(fnd, ui.selectedCols[0], ui.loadCase, patchF);
              refreshAll();
            }
          } else if (t.getAttribute("data-newcomp")) {
            var nk = t.getAttribute("data-newcomp");
            ui.newCompForm = ui.newCompForm || {};
            ui.newCompForm[nk] = (nk === "kind") ? t.value : Number(t.value);
            if (nk === "kind") { renderLeftPanel(); }
          } else if (t.getAttribute("data-aout")) {
            var ok = t.getAttribute("data-aout");
            ui.autoOutlineCfg = ui.autoOutlineCfg || { mode: "concave", cantilever: 1.0, alphaFactor: 1.55, jogTol: 1.0, detectHoles: true, previewOn: false };
            if (ok === "detectHoles" || ok === "previewOn") {
              ui.autoOutlineCfg[ok] = !!t.checked;
              if (ok === "detectHoles") { ui.autoOutlineCfg.previewOn = true; }
            } else {
              ui.autoOutlineCfg[ok] = t.value;
              ui.autoOutlineCfg.previewOn = true;
            }
            refreshAll();
          } else if (rmesh) {
            fnd.mesh[rmesh] = (rmesh === "mode") ? t.value : (Number(t.value) || 1.0);
          } else if (t.getAttribute("data-rview")) {
            var vk = t.getAttribute("data-rview");
            ui[vk] = t.value;
            refreshAll();
            if (ui.rebarViewMode === "strip" && ui.activeStripId) { drawCutPopup(); }
          } else if (t.getAttribute("data-rplan")) {
            var pk = t.getAttribute("data-rplan");
            pushUndo();
            fnd.rebarPlan = fnd.rebarPlan || {};
            fnd.rebarPlan[pk] = t.value;
            RF.recomputeRebar(fnd);
            refreshAll();
            drawCutPopup();
          } else if (t.getAttribute("data-rplanb")) {
            var pbk = t.getAttribute("data-rplanb");
            pushUndo();
            fnd.rebarPlan = fnd.rebarPlan || {};
            fnd.rebarPlan[pbk] = !!t.checked;
            RF.recomputeRebar(fnd);
            refreshAll();
            drawCutPopup();
          } else if (t.getAttribute("data-rbase")) {
            var bParts = t.getAttribute("data-rbase").split(":");
            pushUndo();
            fnd.rebarPlan = fnd.rebarPlan || {};
            fnd.rebarPlan.customBase = fnd.rebarPlan.customBase || {
              xBot: { dia: 16, spacing: 150 }, yBot: { dia: 16, spacing: 150 },
              xTop: { dia: 14, spacing: 150 }, yTop: { dia: 14, spacing: 150 }
            };
            fnd.rebarPlan.customBase[bParts[0]] = fnd.rebarPlan.customBase[bParts[0]] || { dia: 16, spacing: 150 };
            fnd.rebarPlan.customBase[bParts[0]][bParts[1]] = Number(t.value);
            RF.recomputeRebar(fnd);
            refreshAll();
            drawCutPopup();
          } else if (t.getAttribute("data-azedit")) {
            var azParts = t.getAttribute("data-azedit").split(":");
            var azId = azParts[0], azField = azParts[1], azVal = Number(t.value);
            if (!isFinite(azVal) || azVal <= 0) { return; }
            pushUndo();
            fnd.rebarPlan = fnd.rebarPlan || {};
            var mObj = (fnd.rebarPlan.manualZones || []).find(function (m) { return m.id === azId; });
            if (mObj) {
              if (azField === "dia" || azField === "spacing") { mObj[azField] = azVal; }
              else if (mObj.bbox) {
                var cxM = 0.5 * (mObj.bbox.minX + mObj.bbox.maxX), cyM = 0.5 * (mObj.bbox.minY + mObj.bbox.maxY);
                var isX = mObj.dir !== "Y";
                var wNew = (azField === "barLength") ? (isX ? azVal : mObj.bbox.w) : (isX ? mObj.bbox.w : azVal);
                var hNew = (azField === "barLength") ? (isX ? mObj.bbox.h : azVal) : (isX ? azVal : mObj.bbox.h);
                mObj.bbox = { minX: cxM - wNew * 0.5, maxX: cxM + wNew * 0.5, minY: cyM - hNew * 0.5, maxY: cyM + hNew * 0.5, w: wNew, h: hNew };
              }
            } else {
              fnd.rebarPlan.userZoneEdits = fnd.rebarPlan.userZoneEdits || {};
              fnd.rebarPlan.userZoneEdits[azId] = fnd.rebarPlan.userZoneEdits[azId] || {};
              fnd.rebarPlan.userZoneEdits[azId][azField] = azVal;
            }
            RF.recomputeRebar(fnd);
            refreshAll();
            drawCutPopup();
          }
        });

        $("raftStepBody").addEventListener("click", function (e) {
          var mBtn = e.target.closest("[data-rmode]");
          if (mBtn) { setRebarViewMode(mBtn.getAttribute("data-rmode")); return; }
          var qAct = e.target.closest("[data-raft-quick]");
          if (qAct) { handleAction(qAct.getAttribute("data-raft-quick")); return; }
          var del = e.target.closest("[data-rdel]");
          if (del) {
            var parts = del.getAttribute("data-rdel").split(":");
            pushUndo();
            var tp = parts[0], id = parts[1];
            if (tp === "addZone") {
              fnd.rebarPlan = fnd.rebarPlan || {};
              var mIdx = (fnd.rebarPlan.manualZones || []).findIndex(function (m) { return m.id === id; });
              if (mIdx >= 0) { fnd.rebarPlan.manualZones.splice(mIdx, 1); }
              else {
                fnd.rebarPlan.userZoneEdits = fnd.rebarPlan.userZoneEdits || {};
                fnd.rebarPlan.userZoneEdits[id] = Object.assign({}, fnd.rebarPlan.userZoneEdits[id], { deleted: true });
              }
              if (ui.activeAddZoneId === id) { ui.activeAddZoneId = null; }
              RF.recomputeRebar(fnd);
              refreshAll();
              return;
            }
            if (tp === "designStrip") {
              fnd.strips = (fnd.strips || []).filter(function (x) { return x.id !== id; });
              if (ui.activeStripId === id) { ui.activeStripId = null; }
              RF.recomputeRebar(fnd);
              refreshAll();
              drawCutPopup();
              return;
            }
            if (tp === "extra") { fnd.loads.extra.splice(Number(id), 1); }
            else if (tp === "raft") { fnd.rafts = fnd.rafts.filter(function (x) { return x.id !== id; }); }
            else if (tp === "pier") { fnd.piers = fnd.piers.filter(function (x) { return x.id !== id; }); }
            else if (tp === "thicken") { fnd.thickenZones = fnd.thickenZones.filter(function (x) { return x.id !== id; }); }
            else if (tp === "sump") { fnd.sumps = fnd.sumps.filter(function (x) { return x.id !== id; }); }
            else if (tp === "extraComp") {
              fnd.postPourStrips = fnd.postPourStrips.filter(function (x) { return x.id !== id; });
              fnd.kZones = fnd.kZones.filter(function (x) { return x.id !== id; });
              fnd.beams = fnd.beams.filter(function (x) { return x.id !== id; });
              fnd.piles = fnd.piles.filter(function (x) { return x.id !== id; });
            }
            RF.markDirty(fnd, 4);
            refreshAll();
            return;
          }
          var stRow = e.target.closest("[data-rstrip]");
          if (stRow) {
            ui.activeStripId = stRow.getAttribute("data-rstrip");
            ui.activeCut = null;
            ui.rebarViewMode = "strip";
            var pickedSt = (fnd.strips || []).find(function (x) { return x.id === ui.activeStripId; });
            if (pickedSt && !shouldShowStrip(pickedSt, ui.stripDisplay)) {
              ui.stripDisplay = pickedSt.dir === "Y" ? "Y" : "X";
            }
            refreshAll();
            drawCutPopup();
            return;
          }
          var azRow = e.target.closest("[data-raz]");
          if (azRow) {
            ui.activeAddZoneId = azRow.getAttribute("data-raz");
            ui.rebarViewMode = "uniform";
            ui.showRebarPlan = true;
            var gr = fnd.results && fnd.results.rebar && fnd.results.rebar.grouped;
            var azObj = gr && (gr.addZones || []).find(function (z) { return z.id === ui.activeAddZoneId; });
            if (azObj) {
              var azDirP = (azObj.dir === "Y" || azObj.key === "asYBot" || azObj.key === "asYTop") ? "Y" : "X";
              var azTopP = (azObj.key === "asXTop" || azObj.key === "asYTop");
              ui.uniformDir = azDirP;
              if (ui.uniformFace === "bot" && azTopP) { ui.uniformFace = "both"; }
              if (ui.uniformFace === "top" && !azTopP) { ui.uniformFace = "both"; }
              if (azObj.bbox) {
                ui.cam2d.cx = 0.5 * (azObj.bbox.minX + azObj.bbox.maxX);
                ui.cam2d.cy = 0.5 * (azObj.bbox.minY + azObj.bbox.maxY);
              }
            }
            refreshAll();
            return;
          }
          var sel = e.target.closest("[data-rsel]");
          if (sel) {
            var sp = sel.getAttribute("data-rsel").split(":");
            if (sp[0] === "col") {
              if (e.shiftKey || e.ctrlKey || e.metaKey) {
                var ci = ui.selectedCols.indexOf(sp[1]);
                if (ci >= 0) { ui.selectedCols.splice(ci, 1); } else { ui.selectedCols.push(sp[1]); }
              } else {
                ui.selectedCols = [sp[1]];
              }
              ui.selected = ui.selectedCols.length ? { type: "col", id: ui.selectedCols[0] } : null;
            } else {
              ui.selected = { type: sp[0], id: sp[1] };
            }
            refreshAll();
            return;
          }
          var punch = e.target.closest("[data-rpunch]");
          if (punch) { showPunchCard(punch.getAttribute("data-rpunch")); return; }
          var loc = e.target.closest("[data-rloc]");
          if (loc) {
            var xy = loc.getAttribute("data-rloc").split(",").map(Number);
            ui.cam2d.cx = xy[0]; ui.cam2d.cy = xy[1]; draw();
          }
        });
      }

      // 工具条固定区（选择/适应/撤销重做已复用顶部全局工具栏与 Ctrl+Z/Y）
      if ($("raftRibFixed")) {
        $("raftRibFixed").addEventListener("click", function (e) {
          var b = e.target.closest("[data-raft-fixed]");
          if (!b) { return; }
          var act = b.getAttribute("data-raft-fixed");
          if (act === "view3d") {
            ui.view3d = !ui.view3d;
            if (!ui.view3d) { ui.extrude3d = false; }
            syncFixedRibbonState(); if (ui.activeStep === 5) { renderLeftPanel(); } draw();
          } else if (act === "extrude3d") {
            ui.extrude3d = !ui.extrude3d;
            if (ui.extrude3d) { ui.view3d = true; }
            syncFixedRibbonState(); if (ui.activeStep === 5) { renderLeftPanel(); } draw();
          } else if (act === "axes") { ui.showAxes = !ui.showAxes; syncFixedRibbonState(); draw(); }
          else if (act === "mesh") { ui.showMesh = !ui.showMesh; syncFixedRibbonState(); draw(); }
          else if (act === "loads") { ui.showLoads = !ui.showLoads; syncFixedRibbonState(); draw(); }
          else if (act === "labels") { ui.showLabels = !ui.showLabels; syncFixedRibbonState(); draw(); }
        });
      }

      // 工具条动态区
      if ($("raftRibDynamic")) {
        $("raftRibDynamic").addEventListener("click", function (e) {
          var mBtn = e.target.closest("[data-rmode]");
          if (mBtn) { setRebarViewMode(mBtn.getAttribute("data-rmode")); return; }
          var b = e.target.closest("[data-raft-act]");
          if (b) { handleAction(b.getAttribute("data-raft-act")); }
        });
        $("raftRibDynamic").addEventListener("change", function (e) {
          var t = e.target;
          if (t.id === "raft-rib-soil") {
            var pr = RF.SOIL_PRESETS[t.value];
            if (pr) {
              pushUndo();
              fnd.params.soilType = t.value;
              fnd.params.k = pr.k; fnd.params.fak = pr.fak;
              fnd.params.etaB = pr.etaB; fnd.params.etaD = pr.etaD;
              fnd.params.gamma = pr.gamma; fnd.params.gammaM = pr.gammaM;
              fnd.params.fa = RF.computeBearingCapacity(fnd.params).fa;
              RF.markDirty(fnd, 5);
              refreshAll();
            }
          } else if (t.id === "raft-rib-case") {
            ui.loadCase = t.value; ui.loadComboId = ""; refreshAll();
          } else if (t.id === "raft-rib-loadcombo") {
            ui.loadComboId = t.value; refreshAll();
          } else if (t.id === "raft-rib-newcomp") {
            if (t.value === "addCol" || t.value === "addWall") {
              ui.newCompForm = ui.newCompForm || {};
              ui.newCompForm.kind = (t.value === "addWall") ? "wall" : "col";
              setTool(t.value);
              renderLeftPanel();
            } else {
              setTool("select");
            }
          } else if (t.id === "raft-rib-contour" || t.id === "raft-rib-rebarvar") {
            if (t.id === "raft-rib-rebarvar") { ui.rebarViewMode = "contour"; }
            ui.contourVar = t.value; ui.legendLo = null; ui.legendHi = null; draw();
          } else if (t.id === "raft-rib-cmode") {
            ui.contourMode = t.value; ui.legendLo = null; ui.legendHi = null; draw();
          } else if (t.id === "raft-rib-strip") {
            ui.stripDisplay = t.value;
            renderLeftPanel();
            draw();
          } else if (t.id === "raft-rib-stripcontent") {
            ui.stripContent = t.value;
            renderLeftPanel();
            draw();
          } else if (t.id === "raft-rib-stripface") {
            ui.stripFace = t.value;
            renderLeftPanel();
            draw();
          } else if (t.id === "raft-rib-udir") {
            ui.uniformDir = t.value;
            renderLeftPanel();
            draw();
          } else if (t.id === "raft-rib-uface") {
            ui.uniformFace = t.value;
            renderLeftPanel();
            draw();
          } else if (t.id === "raft-rib-combo") {
            ui.comboId = t.value; ui.legendLo = null; ui.legendHi = null; draw(); drawCutPopup();
          }
        });
      }

      // 底部彩虹色带拖动与自动重置（与结果页 #cloudbar 交互一致）
      initLegendDrag();
      if ($("rlReset")) {
        $("rlReset").addEventListener("click", function () {
          ui.legendLo = null; ui.legendHi = null;
          draw();
        });
      }

      // 剖切/板带弹窗控件
      if ($("rcpClose")) { $("rcpClose").addEventListener("click", function () { ui.activeCut = null; ui.activeStripId = null; $("raftCutPopup").classList.add("hidden"); draw(); }); }
      if ($("rcpVar")) { $("rcpVar").addEventListener("change", function (e) { ui.cutVar = e.target.value; drawCutPopup(); }); }

      refreshAll();
    }

    function onActivate() {
      refreshAll();
      setTimeout(fitView, 30);
    }

    return {
      init: init,
      onActivate: onActivate,
      refreshAll: refreshAll,
      fitView: fitView,
      setStep: setStep,
      setTool: setTool,
      getData: function () { return RF ? RF.serializeFoundation(fnd) : null; },
      loadData: function (raw) {
        fnd = RF ? RF.createFoundation(raw) : null;
        ui.selected = null; ui.activeCut = null; ui.undoStack = []; ui.redoStack = [];
        if (initialized) { refreshAll(); }
      },
      getInstance: function () { return fnd; }
    };
  }

  global.FrameRaftUI = createController();
})(typeof window !== "undefined" ? window : globalThis);
