/* FrameLab YJK 平面标准层 + 楼层组装 + 空间层内核引擎
 * 零 DOM 依赖，可同时在浏览器 (window.FrameYJK) 与 Node (module.exports) 中使用。
 *
 * 核心能力：
 *   1. yjkProject 数据模型：轴网 (grids/axisLines)、标准层模板 (stdFloors)、
 *      楼层组装表 (storyAssembly)、空间层 (spaceLayer + AnchorRef 语义锚定)
 *   2. 正向编译管线 FrameYJK.compile(proj, opts)：
 *      - 按 storyAssembly 自下而上展开为统一 3D model + 全套属性字典 + loadCaseStore
 *      - 自动共节点（柱上下连续、梁柱/剪力墙交点、空间层 AnchorRef 锚定）
 *      - 楼板双向板 45° 塑性铰线导荷 / 单向板导荷 / 有限元壳 (femShell)，严格守恒总荷载
 *      - 输出 model.storyMeta（供 overall_report / design / solver 刚性隔板使用）与 compileMap
 *   3. 逆向识别与空间层收容 FrameYJK.analyzeModelForReverse / FrameYJK.fromFreeModel：
 *      - Z 标高聚类、水平梁/竖柱/剪力墙/楼板/层内斜撑归并、同构标准层指纹合并
 *      - 未通过平面组装规则的构件与节点全部收容进 spaceLayer，端点自动转为 AnchorRef
 *   4. 编辑辅助：轴网交点计算、闭合房间自动生成楼板、单构件脱离至空间层
 */
(function (global) {
  "use strict";

  var CASE_IDS = ["D", "L", "Wx", "Wy", "Ex", "Ey"];
  var STD_COLORS = ["#60a5fa", "#34d399", "#fbbf24", "#f472b6", "#a78bfa", "#38bdf8", "#fb923c", "#4ade80"];

  var DEFAULT_MAT_CONC = { label: "C30", E: 3.0e7, nu: 0.20 };
  var DEFAULT_MAT_STEEL = { label: "Q345", E: 2.06e8, nu: 0.30 };
  var DEFAULT_COL_SEC = { type: "rect", b: 0.5, h: 0.5 };
  var DEFAULT_BEAM_SEC = { type: "rect", b: 0.3, h: 0.6 };
  var DEFAULT_SUBBEAM_SEC = { type: "rect", b: 0.25, h: 0.45 };
  var DEFAULT_BRACE_SEC = { type: "I", h: 0.25, b: 0.25, tw: 0.009, tf: 0.014 };
  var DEFAULT_REBAR = { grade: "HRB400", fyk: 400, fd: 360 };
  var FIXED_BC = { ux: true, uy: true, uz: true, rx: true, ry: true, rz: true };

  function clone(obj) {
    return obj == null ? obj : JSON.parse(JSON.stringify(obj));
  }

  function isFiniteNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : fallback;
  }

  function round6(v) {
    return Math.round((v || 0) * 1e6) / 1e6;
  }

  function round3(v) {
    return Math.round((v || 0) * 1e3) / 1e3;
  }

  function nextId(prefix, list) {
    var maxN = 0;
    (list || []).forEach(function (it) {
      if (!it || !it.id) { return; }
      var m = String(it.id).match(/(\d+)$/);
      if (m) { maxN = Math.max(maxN, parseInt(m[1], 10)); }
    });
    return prefix + (maxN + 1);
  }

  function emptyCaseLoads() {
    var o = {};
    CASE_IDS.forEach(function (c) { o[c] = []; });
    return o;
  }

  function emptyNodeLoads() {
    var o = {};
    CASE_IDS.forEach(function (c) { o[c] = {}; });
    return o;
  }

  function emptyStore() {
    var s = {};
    CASE_IDS.forEach(function (c) {
      s[c] = { memLoads: {}, nodeLoads: {}, areaLoads: {} };
    });
    return s;
  }

  function normBC(bc) {
    if (!bc || typeof bc !== "object") { return null; }
    var out = {
      ux: !!bc.ux, uy: !!bc.uy, uz: !!bc.uz,
      rx: !!bc.rx, ry: !!bc.ry, rz: !!bc.rz
    };
    return (out.ux || out.uy || out.uz || out.rx || out.ry || out.rz) ? out : null;
  }

  function normBCFull(bc) {
    bc = bc || {};
    return {
      ux: !!bc.ux, uy: !!bc.uy, uz: !!bc.uz,
      rx: !!bc.rx, ry: !!bc.ry, rz: !!bc.rz
    };
  }

  function hasAnyBC(bc) {
    return !!(bc && (bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz));
  }

  function bcEquals(a, b) {
    var A = normBCFull(a), B = normBCFull(b);
    return A.ux === B.ux && A.uy === B.uy && A.uz === B.uz &&
           A.rx === B.rx && A.ry === B.ry && A.rz === B.rz;
  }

  function nodeOverrideKey(meta) {
    if (!meta || typeof meta !== "object") { return null; }
    if ((meta.source === "story" || meta.source === "storyBase") && meta.storyId && meta.stdNodeId) {
      return "story:" + meta.storyId + ":" + meta.stdNodeId + ":" + (meta.zEnd === "bot" ? "bot" : "top");
    }
    if (meta.source === "space" && meta.spaceNodeId) {
      return "space:" + meta.spaceNodeId;
    }
    if (meta.source === "story" && meta.storyId && meta.wallId) {
      return "wall:" + meta.storyId + ":" + meta.wallId + ":" + round3(num(meta.sDist, 0)) + ":" + round3(num(meta.zRel, 0));
    }
    return null;
  }

  function mergeBC(a, b) {
    if (!a) { return normBC(b); }
    if (!b) { return normBC(a); }
    return normBC({
      ux: a.ux || b.ux, uy: a.uy || b.uy, uz: a.uz || b.uz,
      rx: a.rx || b.rx, ry: a.ry || b.ry, rz: a.rz || b.rz
    });
  }

  function isConcLabel(lbl) {
    return !!lbl && /^C\d/i.test(String(lbl));
  }

  function matUnitWeight(mat) {
    var lbl = String((mat && mat.label) || "C30").toUpperCase();
    if (/^Q\d|STEEL|钢/.test(lbl)) { return 78.5; }
    if (/^AL|铝/.test(lbl)) { return 27.0; }
    return 25.0;
  }

  // 现浇楼板自重面荷载 (kN/m²，竖直向下为负)
  function slabSelfWeight(slab) {
    if (!slab) { return 0; }
    var t = Math.max(0, num(slab.t, 0.12));
    var gamma = matUnitWeight(slab.mat || DEFAULT_MAT_CONC);
    return -round3(gamma * t);
  }

  // 楼板有效恒载 D (kN/m²)：开启 autoSlabSelfWeight 时 = 附加恒载 + 板自重；老模型/关闭时 = 输入恒载（已含自重）
  function effectiveSlabD(proj, slab) {
    var qAdd = num(slab && slab.loads && slab.loads.D, 0);
    var sw = (proj && proj.autoSlabSelfWeight) ? slabSelfWeight(slab) : 0;
    return round6(qAdd + sw);
  }

  function alphaLabel(idx) {
    var s = "", n = idx;
    do {
      s = String.fromCharCode(65 + (n % 26)) + s;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return s;
  }

  /* ==================== 1. 项目创建与规范化 ==================== */

  function createEmptyStdFloor(id, name, defaultHeight, color) {
    return {
      id: id || "SF1",
      name: name || "标准层1",
      defaultHeight: num(defaultHeight, 3.6),
      color: color || STD_COLORS[0],
      nodes: [],
      columns: [],
      beams: [],
      walls: [],
      braces: [],
      slabs: [],
      nodeLoads: emptyNodeLoads()
    };
  }

  function normalizeStoryOverrides(raw) {
    var out = { members: {}, slabs: {}, walls: {} };
    if (!raw || typeof raw !== "object") { return out; }
    if (raw.members && typeof raw.members === "object") { out.members = clone(raw.members); }
    if (raw.slabs && typeof raw.slabs === "object") { out.slabs = clone(raw.slabs); }
    if (raw.walls && typeof raw.walls === "object") { out.walls = clone(raw.walls); }
    return out;
  }

  function createEmptySpaceLayer() {
    return {
      visible: true,
      locked: false,
      nodes: [],
      members: [],
      areas: [],
      nodeLoads: emptyNodeLoads()
    };
  }

  function createGrid(opts) {
    opts = opts || {};
    var xs = Array.isArray(opts.xSpacings) && opts.xSpacings.length ? opts.xSpacings.map(function (v) { return Math.max(0.5, num(v, 6)); }) : [6, 6];
    var ys = Array.isArray(opts.ySpacings) && opts.ySpacings.length ? opts.ySpacings.map(function (v) { return Math.max(0.5, num(v, 6)); }) : [6, 6];
    var xLabels = Array.isArray(opts.xLabels) && opts.xLabels.length === xs.length + 1
      ? opts.xLabels.slice()
      : Array.from({ length: xs.length + 1 }, function (_, i) { return String(i + 1); });
    var yLabels = Array.isArray(opts.yLabels) && opts.yLabels.length === ys.length + 1
      ? opts.yLabels.slice()
      : Array.from({ length: ys.length + 1 }, function (_, i) { return alphaLabel(i); });
    return {
      id: opts.id || "G1",
      name: opts.name || "主轴网",
      origin: {
        x: num(opts.origin && opts.origin.x, 0),
        y: num(opts.origin && opts.origin.y, 0)
      },
      angleDeg: num(opts.angleDeg, 0),
      xSpacings: xs,
      ySpacings: ys,
      xLabels: xLabels,
      yLabels: yLabels
    };
  }

  function computeStoryElevations(proj) {
    if (!proj || !Array.isArray(proj.storyAssembly)) { return proj; }
    var cur = 0;
    proj.storyAssembly.forEach(function (st, idx) {
      st.storyNo = idx + 1;
      if (!st.name) { st.name = st.storyNo + "F"; }
      st.height = Math.max(0.5, num(st.height, 3.6));
      if (st.manualBaseElev && isFiniteNum(st.baseElev)) {
        cur = st.baseElev;
      } else {
        st.baseElev = round6(cur);
      }
      st.topElev = round6(st.baseElev + st.height);
      cur = st.topElev;
    });
    return proj;
  }

  function normalizeProject(raw) {
    if (!raw || typeof raw !== "object") { return createDefaultProject(); }
    var proj = {
      ver: 1,
      activeViewTarget: raw.activeViewTarget && typeof raw.activeViewTarget === "object"
        ? { kind: raw.activeViewTarget.kind || "std", id: raw.activeViewTarget.id || null }
        : { kind: "std", id: null },
      activeStoryId: raw.activeStoryId || null,
      grids: Array.isArray(raw.grids) && raw.grids.length
        ? raw.grids.map(function (g, i) { return createGrid(Object.assign({ id: "G" + (i + 1) }, g)); })
        : [createGrid({ id: "G1" })],
      axisLines: Array.isArray(raw.axisLines) ? clone(raw.axisLines) : [],
      stdFloors: Array.isArray(raw.stdFloors) && raw.stdFloors.length
        ? raw.stdFloors.map(function (sf, i) {
          var o = createEmptyStdFloor(sf.id || ("SF" + (i + 1)), sf.name || ("标准层" + (i + 1)), sf.defaultHeight, sf.color || STD_COLORS[i % STD_COLORS.length]);
          o.nodes = Array.isArray(sf.nodes) ? clone(sf.nodes) : [];
          o.columns = Array.isArray(sf.columns) ? clone(sf.columns) : [];
          o.beams = Array.isArray(sf.beams) ? clone(sf.beams) : [];
          o.walls = Array.isArray(sf.walls) ? clone(sf.walls) : [];
          o.braces = Array.isArray(sf.braces) ? clone(sf.braces) : [];
          o.slabs = Array.isArray(sf.slabs) ? clone(sf.slabs) : [];
          o.nodeLoads = emptyNodeLoads();
          if (sf.nodeLoads && typeof sf.nodeLoads === "object") {
            CASE_IDS.forEach(function (cid) {
              if (sf.nodeLoads[cid] && typeof sf.nodeLoads[cid] === "object") {
                o.nodeLoads[cid] = clone(sf.nodeLoads[cid]);
              }
            });
          }
          return o;
        })
        : [createEmptyStdFloor("SF1", "标准层1", 3.6, STD_COLORS[0])],
      storyAssembly: Array.isArray(raw.storyAssembly) ? raw.storyAssembly.map(function (st, i) {
        return {
          id: st.id || ("ST" + (i + 1)),
          storyNo: i + 1,
          name: st.name || ((i + 1) + "F"),
          stdFloorId: st.stdFloorId || "SF1",
          height: Math.max(0.5, num(st.height, 3.6)),
          baseElev: num(st.baseElev, 0),
          topElev: num(st.topElev, 3.6),
          manualBaseElev: !!st.manualBaseElev,
          isBasement: !!st.isBasement,
          slabAssumption: st.slabAssumption || "rigid",
          seismicGrade: st.seismicGrade || "inherit",
          exclusions: st.exclusions ? clone(st.exclusions) : { columns: [], beams: [], walls: [], braces: [], slabs: [] }
        };
      }) : [],
      spaceLayer: createEmptySpaceLayer(),
      autoSlabSelfWeight: raw.autoSlabSelfWeight === true,
      nodeBcOverrides: (raw.nodeBcOverrides && typeof raw.nodeBcOverrides === "object") ? clone(raw.nodeBcOverrides) : {},
      storyLoadOverrides: (raw.storyLoadOverrides && typeof raw.storyLoadOverrides === "object")
        ? {
            memberLoads: (raw.storyLoadOverrides.memberLoads && typeof raw.storyLoadOverrides.memberLoads === "object") ? clone(raw.storyLoadOverrides.memberLoads) : {},
            nodeLoads: (raw.storyLoadOverrides.nodeLoads && typeof raw.storyLoadOverrides.nodeLoads === "object") ? clone(raw.storyLoadOverrides.nodeLoads) : {}
          }
        : { memberLoads: {}, nodeLoads: {} },
      storyOverrides: normalizeStoryOverrides(raw.storyOverrides),
      acknowledgedNotices: (raw.acknowledgedNotices && typeof raw.acknowledgedNotices === "object") ? clone(raw.acknowledgedNotices) : {},
      windAutoCfg: (raw.windAutoCfg && typeof raw.windAutoCfg === "object") ? {
        enabled: raw.windAutoCfg.enabled !== false,
        w0: Math.max(0.05, num(raw.windAutoCfg.w0, 0.45)),
        roughness: String(raw.windAutoCfg.roughness || "B").toUpperCase(),
        muS: Math.max(0.1, num(raw.windAutoCfg.muS, 1.3)),
        betaZ: Math.max(0.1, num(raw.windAutoCfg.betaZ, 1.0))
      } : null
    };
    if (raw.spaceLayer && typeof raw.spaceLayer === "object") {
      proj.spaceLayer.visible = raw.spaceLayer.visible !== false;
      proj.spaceLayer.locked = !!raw.spaceLayer.locked;
      proj.spaceLayer.nodes = Array.isArray(raw.spaceLayer.nodes) ? clone(raw.spaceLayer.nodes) : [];
      proj.spaceLayer.members = Array.isArray(raw.spaceLayer.members) ? clone(raw.spaceLayer.members) : [];
      proj.spaceLayer.areas = Array.isArray(raw.spaceLayer.areas) ? clone(raw.spaceLayer.areas) : [];
      if (raw.spaceLayer.nodeLoads && typeof raw.spaceLayer.nodeLoads === "object") {
        CASE_IDS.forEach(function (cid) {
          if (raw.spaceLayer.nodeLoads[cid]) {
            proj.spaceLayer.nodeLoads[cid] = clone(raw.spaceLayer.nodeLoads[cid]);
          }
        });
      }
    }
    if (!proj.storyAssembly.length) {
      proj.storyAssembly.push({
        id: "ST1", storyNo: 1, name: "1F", stdFloorId: proj.stdFloors[0].id,
        height: proj.stdFloors[0].defaultHeight, baseElev: 0, topElev: proj.stdFloors[0].defaultHeight,
        manualBaseElev: false, isBasement: false, slabAssumption: "rigid", seismicGrade: "inherit",
        exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] }
      });
    }
    if (!proj.activeViewTarget.id && proj.activeViewTarget.kind === "std") {
      proj.activeViewTarget.id = proj.stdFloors[0].id;
    }
    if (!proj.activeStoryId && proj.storyAssembly.length) {
      proj.activeStoryId = proj.storyAssembly[0].id;
    }
    computeStoryElevations(proj);
    return proj;
  }

  /* ==================== 2. 轴网几何辅助 ==================== */

  function gridCoordArrays(grid) {
    var xs = [0], ys = [0], i;
    (grid.xSpacings || []).forEach(function (s) { xs.push(round6(xs[xs.length - 1] + num(s, 6))); });
    (grid.ySpacings || []).forEach(function (s) { ys.push(round6(ys[ys.length - 1] + num(s, 6))); });
    var ox = num(grid.origin && grid.origin.x, 0);
    var oy = num(grid.origin && grid.origin.y, 0);
    var rad = num(grid.angleDeg, 0) * Math.PI / 180;
    var c = Math.cos(rad), s = Math.sin(rad);
    function toWorld(lx, ly) {
      return { x: round6(ox + lx * c - ly * s), y: round6(oy + lx * s + ly * c) };
    }
    return { xs: xs, ys: ys, toWorld: toWorld };
  }

  function gridLinesOf(proj) {
    var lines = [];
    (proj && proj.grids || []).forEach(function (g) {
      var ca = gridCoordArrays(g);
      var xMin = ca.xs[0], xMax = ca.xs[ca.xs.length - 1];
      var yMin = ca.ys[0], yMax = ca.ys[ca.ys.length - 1];
      ca.xs.forEach(function (lx, ix) {
        var p1 = ca.toWorld(lx, yMin), p2 = ca.toWorld(lx, yMax);
        lines.push({
          id: g.id + "_X" + ix, gridId: g.id, dir: "X", index: ix,
          label: (g.xLabels && g.xLabels[ix]) || String(ix + 1),
          x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y
        });
      });
      ca.ys.forEach(function (ly, iy) {
        var p1 = ca.toWorld(xMin, ly), p2 = ca.toWorld(xMax, ly);
        lines.push({
          id: g.id + "_Y" + iy, gridId: g.id, dir: "Y", index: iy,
          label: (g.yLabels && g.yLabels[iy]) || alphaLabel(iy),
          x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y
        });
      });
    });
    (proj && proj.axisLines || []).forEach(function (ax) {
      lines.push({
        id: ax.id, gridId: "AXIS", dir: "A", index: -1,
        label: ax.label || ax.id,
        x1: num(ax.x1, 0), y1: num(ax.y1, 0), x2: num(ax.x2, 0), y2: num(ax.y2, 0)
      });
    });
    return lines;
  }

  function segIntersection2D(a1, a2, b1, b2) {
    var dax = a2.x - a1.x, day = a2.y - a1.y;
    var dbx = b2.x - b1.x, dby = b2.y - b1.y;
    var denom = dax * dby - day * dbx;
    if (Math.abs(denom) < 1e-10) { return null; }
    var t = ((b1.x - a1.x) * dby - (b1.y - a1.y) * dbx) / denom;
    var u = ((b1.x - a1.x) * day - (b1.y - a1.y) * dax) / denom;
    if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) { return null; }
    return { x: round6(a1.x + t * dax), y: round6(a1.y + t * day) };
  }

  function gridIntersections(proj, tol) {
    tol = num(tol, 1e-3);
    var pts = [];
    function pushPt(x, y, labelX, labelY, gridId) {
      for (var i = 0; i < pts.length; i++) {
        if (Math.hypot(pts[i].x - x, pts[i].y - y) <= tol) { return; }
      }
      pts.push({ x: round6(x), y: round6(y), labelX: labelX || "", labelY: labelY || "", gridId: gridId || "" });
    }
    (proj && proj.grids || []).forEach(function (g) {
      var ca = gridCoordArrays(g);
      ca.xs.forEach(function (lx, ix) {
        ca.ys.forEach(function (ly, iy) {
          var p = ca.toWorld(lx, ly);
          pushPt(p.x, p.y, (g.xLabels && g.xLabels[ix]) || String(ix + 1), (g.yLabels && g.yLabels[iy]) || alphaLabel(iy), g.id);
        });
      });
    });
    // 辅助斜交轴线与主轴网交点
    var lines = gridLinesOf(proj);
    for (var i = 0; i < lines.length; i++) {
      for (var j = i + 1; j < lines.length; j++) {
        if (lines[i].gridId === lines[j].gridId && lines[i].gridId !== "AXIS") { continue; }
        var p = segIntersection2D(
          { x: lines[i].x1, y: lines[i].y1 }, { x: lines[i].x2, y: lines[i].y2 },
          { x: lines[j].x1, y: lines[j].y1 }, { x: lines[j].x2, y: lines[j].y2 }
        );
        if (p) { pushPt(p.x, p.y, lines[i].label, lines[j].label, "CROSS"); }
      }
    }
    return pts;
  }

  /* ==================== 3. 标准层 & 空间层编辑辅助 ==================== */

  function stdFloorById(proj, sfId) {
    if (!proj || !proj.stdFloors) { return null; }
    for (var i = 0; i < proj.stdFloors.length; i++) {
      if (proj.stdFloors[i].id === sfId) { return proj.stdFloors[i]; }
    }
    return null;
  }

  function storyById(proj, stId) {
    if (!proj || !proj.storyAssembly) { return null; }
    for (var i = 0; i < proj.storyAssembly.length; i++) {
      if (proj.storyAssembly[i].id === stId) { return proj.storyAssembly[i]; }
    }
    return null;
  }

  function findOrAddStdNode(sf, x, y, opts, tol) {
    tol = num(tol, 1e-3);
    x = round6(num(x, 0));
    y = round6(num(y, 0));
    var dzTop = num(opts && opts.dzTop, 0);
    for (var i = 0; i < sf.nodes.length; i++) {
      var n = sf.nodes[i];
      if (Math.hypot(n.x - x, n.y - y) <= tol && Math.abs(num(n.dzTop, 0) - dzTop) <= tol) {
        return n;
      }
    }
    var nd = {
      id: nextId("N", sf.nodes),
      x: x,
      y: y,
      dzTop: dzTop,
      bc: normBC(opts && opts.bc)
    };
    sf.nodes.push(nd);
    return nd;
  }

  function addStdColumn(sf, nodeId, opts) {
    opts = opts || {};
    for (var i = 0; i < sf.columns.length; i++) {
      if (sf.columns[i].nodeId === nodeId && Math.abs(num(sf.columns[i].dzBot, 0) - num(opts.dzBot, 0)) < 1e-4 &&
          Math.abs(num(sf.columns[i].dzTop, 0) - num(opts.dzTop, 0)) < 1e-4) {
        // 更新现有柱
        var c = sf.columns[i];
        if (opts.mat) { c.mat = clone(opts.mat); }
        if (opts.sec) { c.sec = clone(opts.sec); }
        return c;
      }
    }
    var col = {
      id: opts.id || nextId("C", sf.columns),
      nodeId: nodeId,
      dzBot: num(opts.dzBot, 0),
      dzTop: num(opts.dzTop, 0),
      eccX: num(opts.eccX, 0),
      eccY: num(opts.eccY, 0),
      angleDeg: num(opts.angleDeg, 0),
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      sec: clone(opts.sec || DEFAULT_COL_SEC),
      rebar: opts.rebar ? clone(opts.rebar) : (isConcLabel((opts.mat || DEFAULT_MAT_CONC).label) ? clone(DEFAULT_REBAR) : null),
      stiffFactor: opts.stiffFactor || null,
      releaseBot: !!opts.releaseBot,
      releaseTop: !!opts.releaseTop,
      overrideBaseBC: normBC(opts.overrideBaseBC),
      loads: opts.loads ? clone(opts.loads) : emptyCaseLoads()
    };
    sf.columns.push(col);
    return col;
  }

  function addStdBeam(sf, aId, bId, opts) {
    opts = opts || {};
    if (!aId || !bId || aId === bId) { return null; }
    for (var i = 0; i < sf.beams.length; i++) {
      var b = sf.beams[i];
      if ((b.a === aId && b.b === bId) || (b.a === bId && b.b === aId)) {
        if (opts.mat) { b.mat = clone(opts.mat); }
        if (opts.sec) { b.sec = clone(opts.sec); }
        if (opts.role) { b.role = opts.role; }
        return b;
      }
    }
    var role = opts.role || "main";
    var defSec = role === "sub" ? DEFAULT_SUBBEAM_SEC : DEFAULT_BEAM_SEC;
    var bm = {
      id: opts.id || nextId("B", sf.beams),
      a: aId,
      b: bId,
      role: role,
      dzA: num(opts.dzA, 0),
      dzB: num(opts.dzB, 0),
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      sec: clone(opts.sec || defSec),
      rebar: opts.rebar ? clone(opts.rebar) : (isConcLabel((opts.mat || DEFAULT_MAT_CONC).label) ? clone(DEFAULT_REBAR) : null),
      releaseA: !!opts.releaseA,
      releaseB: !!opts.releaseB,
      loads: opts.loads ? clone(opts.loads) : emptyCaseLoads()
    };
    sf.beams.push(bm);
    return bm;
  }

  function addStdWall(sf, aId, bId, opts) {
    opts = opts || {};
    if (!aId || !bId || aId === bId) { return null; }
    for (var i = 0; i < sf.walls.length; i++) {
      var w = sf.walls[i];
      if ((w.a === aId && w.b === bId) || (w.a === bId && w.b === aId)) {
        if (opts.t) { w.t = num(opts.t, 0.25); }
        if (opts.mat) { w.mat = clone(opts.mat); }
        return w;
      }
    }
    var wl = {
      id: opts.id || nextId("W", sf.walls),
      a: aId,
      b: bId,
      t: Math.max(0.05, num(opts.t, 0.25)),
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      etype: opts.etype || "shell",
      dzBot: num(opts.dzBot, 0),
      dzTop: num(opts.dzTop, 0),
      openings: Array.isArray(opts.openings) ? clone(opts.openings) : [],
      loads: opts.loads ? clone(opts.loads) : {}
    };
    sf.walls.push(wl);
    return wl;
  }

  function addWallOpening(sf, wallId, opts) {
    opts = opts || {};
    var wl = (sf && sf.walls || []).filter(function (w) { return w.id === wallId; })[0];
    if (!wl) { return null; }
    if (!Array.isArray(wl.openings)) { wl.openings = []; }
    var op = {
      id: opts.id || nextId("OP", wl.openings),
      xOff: Math.max(0.2, num(opts.xOff, 1.5)),
      zBot: Math.max(0, num(opts.zBot, 0)),
      width: Math.max(0.4, num(opts.width, 1.8)),
      height: Math.max(0.5, num(opts.height, 2.2)),
      couplingFactor: opts.couplingFactor != null ? Math.max(0.2, Math.min(1.0, num(opts.couplingFactor, 0.6))) : null
    };
    wl.openings.push(op);
    return op;
  }

  function addStdBrace(sf, aSpec, bSpec, opts) {
    opts = opts || {};
    var a = typeof aSpec === "string" ? { nodeId: aSpec, zEnd: "bot", dz: 0 } : {
      nodeId: aSpec.nodeId, zEnd: aSpec.zEnd || "bot", dz: num(aSpec.dz, 0)
    };
    var b = typeof bSpec === "string" ? { nodeId: bSpec, zEnd: "top", dz: 0 } : {
      nodeId: bSpec.nodeId, zEnd: bSpec.zEnd || "top", dz: num(bSpec.dz, 0)
    };
    if (!a.nodeId || !b.nodeId) { return null; }
    var br = {
      id: opts.id || nextId("BR", sf.braces),
      a: a,
      b: b,
      mat: clone(opts.mat || DEFAULT_MAT_STEEL),
      sec: clone(opts.sec || DEFAULT_BRACE_SEC),
      rebar: opts.rebar ? clone(opts.rebar) : null,
      loads: opts.loads ? clone(opts.loads) : emptyCaseLoads()
    };
    sf.braces.push(br);
    return br;
  }

  function polySignedArea2D(pts) {
    var s = 0, n = pts.length;
    for (var i = 0; i < n; i++) {
      var p = pts[i], q = pts[(i + 1) % n];
      s += p.x * q.y - q.x * p.y;
    }
    return 0.5 * s;
  }

  function addStdSlab(sf, nodeIds, opts) {
    opts = opts || {};
    if (!Array.isArray(nodeIds) || nodeIds.length < 3) { return null; }
    var ids = nodeIds.slice();
    // 保证逆时针排序
    var nMap = {};
    sf.nodes.forEach(function (n) { nMap[n.id] = n; });
    var pts = ids.map(function (id) { return nMap[id]; }).filter(Boolean);
    if (pts.length !== ids.length) { return null; }
    if (polySignedArea2D(pts) < 0) { ids.reverse(); }
    var key = ids.slice().sort().join("|");
    for (var i = 0; i < sf.slabs.length; i++) {
      if (sf.slabs[i].nodeIds.slice().sort().join("|") === key) {
        var ex = sf.slabs[i];
        if (opts.t != null) { ex.t = num(opts.t, ex.t); }
        if (opts.loadMode) { ex.loadMode = opts.loadMode; }
        if (opts.loads) { ex.loads = Object.assign({}, ex.loads || {}, opts.loads); }
        return ex;
      }
    }
    var initLoads = opts.loads
      ? Object.assign({ D: 0, L: 0 }, clone(opts.loads))
      : { D: -5.0, L: -2.0 };
    var slab = {
      id: opts.id || nextId("S", sf.slabs),
      nodeIds: ids,
      t: Math.max(0.05, num(opts.t, 0.12)),
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      loadMode: opts.loadMode || "twoWay",
      diaphragm: opts.diaphragm || "inherit",
      loads: initLoads
    };
    sf.slabs.push(slab);
    return slab;
  }

  // 2D 两线段严格内交点（不含端点接触）
  function segProperIntersect2D(A, B, C, D, tol) {
    tol = num(tol, 0.02);
    var dx1 = B.x - A.x, dy1 = B.y - A.y;
    var dx2 = D.x - C.x, dy2 = D.y - C.y;
    var L1 = Math.hypot(dx1, dy1), L2 = Math.hypot(dx2, dy2);
    if (L1 < 1e-6 || L2 < 1e-6) { return null; }
    var denom = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(denom) <= 1e-9 * L1 * L2) { return null; }
    var rx = C.x - A.x, ry = C.y - A.y;
    var t = (rx * dy2 - ry * dx2) / denom;
    var u = (rx * dy1 - ry * dx1) / denom;
    var epsT = tol / L1, epsU = tol / L2;
    if (t > epsT && t < 1 - epsT && u > epsU && u < 1 - epsU) {
      return { x: round3(A.x + t * dx1), y: round3(A.y + t * dy1) };
    }
    return null;
  }

  // 2D 点是否严格在简单多边形内部（排除边界 eps 容差内）
  function pointInPoly2D(px, py, pts, eps) {
    eps = num(eps, 1e-3);
    var n = pts.length;
    if (n < 3) { return false; }
    var inside = false;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var xi = pts[i].x, yi = pts[i].y;
      var xj = pts[j].x, yj = pts[j].y;
      var dx = xi - xj, dy = yi - yj, l2 = dx * dx + dy * dy;
      if (l2 > 1e-12) {
        var tt = Math.max(0, Math.min(1, ((px - xj) * dx + (py - yj) * dy) / l2));
        if (Math.hypot(px - (xj + tt * dx), py - (yj + tt * dy)) <= eps) { return false; }
      }
      var intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-15) + xi);
      if (intersect) { inside = !inside; }
    }
    return inside;
  }

  // 获取简单多边形（CCW）的严格内点（凸多边形取形心，凹多边形如 L 形取凸耳内点）
  function polyInteriorPoint2D(pts) {
    var n = pts.length;
    if (n < 3) { return null; }
    var cx = 0, cy = 0;
    for (var i = 0; i < n; i++) { cx += pts[i].x; cy += pts[i].y; }
    cx /= n; cy /= n;
    if (pointInPoly2D(cx, cy, pts, 1e-4)) { return { x: cx, y: cy }; }
    for (var k = 0; k < n; k++) {
      var pPrev = pts[(k - 1 + n) % n], pCur = pts[k], pNext = pts[(k + 1) % n];
      var cr = (pCur.x - pPrev.x) * (pNext.y - pCur.y) - (pCur.y - pPrev.y) * (pNext.x - pCur.x);
      if (cr > 1e-6) {
        var mx = (pPrev.x + pCur.x + pNext.x) / 3;
        var my = (pPrev.y + pCur.y + pNext.y) / 3;
        if (pointInPoly2D(mx, my, pts, 1e-4)) { return { x: mx, y: my }; }
        var shrinkX = pCur.x + (mx - pCur.x) * 0.25;
        var shrinkY = pCur.y + (my - pCur.y) * 0.25;
        if (pointInPoly2D(shrinkX, shrinkY, pts, 1e-4)) { return { x: shrinkX, y: shrinkY }; }
      }
    }
    return { x: cx, y: cy };
  }

  // 将标准层梁/墙拓扑平面化：自动补全交叉次梁交点、按梁上已有 T 形节点打断梁与无洞墙，保证半边识别与结构编译拓扑严格连通
  function planarizeStdFloorEdges(sf, tol) {
    if (!sf) { return { addedNodes: 0, splitBeams: 0, splitWalls: 0 }; }
    tol = num(tol, 0.02);
    var addedNodes = 0, splitBeams = 0, splitWalls = 0;
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });

    // 1. 识别所有梁/墙的严格内交点（如十字交叉次梁未先放交点时）并补建标准层节点
    var segs = [];
    (sf.beams || []).forEach(function (b) {
      if (nMap[b.a] && nMap[b.b] && b.a !== b.b) { segs.push({ a: b.a, b: b.b }); }
    });
    (sf.walls || []).forEach(function (w) {
      if (nMap[w.a] && nMap[w.b] && w.a !== w.b) { segs.push({ a: w.a, b: w.b }); }
    });
    for (var i = 0; i < segs.length; i++) {
      var s1 = segs[i], A = nMap[s1.a], B = nMap[s1.b];
      for (var j = i + 1; j < segs.length; j++) {
        var s2 = segs[j];
        if (s1.a === s2.a || s1.a === s2.b || s1.b === s2.a || s1.b === s2.b) { continue; }
        var C = nMap[s2.a], D = nMap[s2.b];
        var ip = segProperIntersect2D(A, B, C, D, tol);
        if (ip) {
          var beforeN = (sf.nodes || []).length;
          var ndI = findOrAddStdNode(sf, ip.x, ip.y, {}, 1e-3);
          if (ndI) {
            nMap[ndI.id] = ndI;
            if ((sf.nodes || []).length > beforeN) { addedNodes++; }
          }
        }
      }
    }

    // 2. 将内部落有中间节点（T 形次梁端或十字交点）的梁自动打断为共节点子梁
    var beamsOrig = (sf.beams || []).slice();
    var toReplaceBeams = [];
    beamsOrig.forEach(function (bm) {
      var chain = pointsOnSegmentNodes(sf, bm.a, bm.b, tol);
      if (chain.length > 2) {
        toReplaceBeams.push({ bm: bm, chain: chain });
      }
    });
    if (toReplaceBeams.length) {
      var rmB = {};
      toReplaceBeams.forEach(function (it) { rmB[it.bm.id] = true; });
      sf.beams = (sf.beams || []).filter(function (b) { return !rmB[b.id]; });
      toReplaceBeams.forEach(function (it) {
        var bm = it.bm, chain = it.chain;
        var pA = nMap[bm.a], pB = nMap[bm.b];
        var Ltot = (pA && pB) ? (Math.hypot(pB.x - pA.x, pB.y - pA.y) || 1) : 1;
        var dzA0 = num(bm.dzA, 0), dzB0 = num(bm.dzB, 0);
        for (var k = 0; k < chain.length - 1; k++) {
          var n1 = nMap[chain[k]], n2 = nMap[chain[k + 1]];
          var t1 = (pA && n1) ? Math.max(0, Math.min(1, Math.hypot(n1.x - pA.x, n1.y - pA.y) / Ltot)) : (k / (chain.length - 1));
          var t2 = (pA && n2) ? Math.max(0, Math.min(1, Math.hypot(n2.x - pA.x, n2.y - pA.y) / Ltot)) : ((k + 1) / (chain.length - 1));
          addStdBeam(sf, chain[k], chain[k + 1], {
            role: bm.role,
            dzA: round3(dzA0 + (dzB0 - dzA0) * t1),
            dzB: round3(dzA0 + (dzB0 - dzA0) * t2),
            mat: bm.mat,
            sec: bm.sec,
            rebar: bm.rebar,
            loads: bm.loads,
            releaseA: k === 0 ? !!bm.releaseA : false,
            releaseB: k === chain.length - 2 ? !!bm.releaseB : false
          });
        }
        splitBeams++;
      });
    }

    // 3. 将内部落有中间节点的无洞口剪力墙自动打断（带洞口剪力墙保留原对象，生板时在临时拓扑图中分段）
    var wallsOrig = (sf.walls || []).slice();
    var toReplaceWalls = [];
    wallsOrig.forEach(function (wl) {
      if (wl.openings && wl.openings.length) { return; }
      var chain = pointsOnSegmentNodes(sf, wl.a, wl.b, tol);
      if (chain.length > 2) {
        toReplaceWalls.push({ wl: wl, chain: chain });
      }
    });
    if (toReplaceWalls.length) {
      var rmW = {};
      toReplaceWalls.forEach(function (it) { rmW[it.wl.id] = true; });
      sf.walls = (sf.walls || []).filter(function (w) { return !rmW[w.id]; });
      toReplaceWalls.forEach(function (it) {
        var wl = it.wl, chain = it.chain;
        for (var k = 0; k < chain.length - 1; k++) {
          addStdWall(sf, chain[k], chain[k + 1], {
            t: wl.t, mat: wl.mat, etype: wl.etype,
            dzBot: wl.dzBot, dzTop: wl.dzTop, loads: wl.loads
          });
        }
        splitWalls++;
      });
    }
    return { addedNodes: addedNodes, splitBeams: splitBeams, splitWalls: splitWalls };
  }

  // 自动识别由梁/墙围合的最小闭合平面房间（支持先自动打断 T 形/十字交叉次梁、剔除悬挑死端、替换被次梁细分的旧大板）
  function autoDetectSlabs(sf, opts) {
    opts = opts || {};
    var tol = num(opts.tol, 0.02);
    if (opts.planarize !== false) {
      planarizeStdFloorEdges(sf, tol);
    }
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var adj = {};
    var activeEdges = [];
    function link(u, v) {
      if (u === v || !nMap[u] || !nMap[v]) { return; }
      if (!adj[u]) { adj[u] = []; }
      if (!adj[v]) { adj[v] = []; }
      if (adj[u].indexOf(v) < 0) {
        adj[u].push(v);
        activeEdges.push([u, v]);
      }
      if (adj[v].indexOf(u) < 0) { adj[v].push(u); }
    }
    function linkChain(aId, bId) {
      var chain = pointsOnSegmentNodes(sf, aId, bId, tol);
      for (var k = 0; k < chain.length - 1; k++) {
        link(chain[k], chain[k + 1]);
      }
    }
    (sf.beams || []).forEach(function (b) { linkChain(b.a, b.b); });
    (sf.walls || []).forEach(function (w) { linkChain(w.a, w.b); });

    // 迭代剥离度为 1 的悬挑/死端顶点（仅在临时识别图上剥离，不删模型构件），避免悬挑次梁干扰相邻闭合房间识别
    var pruned = true;
    while (pruned) {
      pruned = false;
      Object.keys(adj).forEach(function (u) {
        if (adj[u] && adj[u].length === 1) {
          var v = adj[u][0];
          delete adj[u];
          if (adj[v]) {
            var ix = adj[v].indexOf(u);
            if (ix >= 0) { adj[v].splice(ix, 1); }
          }
          pruned = true;
        } else if (adj[u] && adj[u].length === 0) {
          delete adj[u];
        }
      });
    }

    // 平面图的半边左手面追踪算法（最小逆时针内面）
    var halfEdges = [];
    Object.keys(adj).forEach(function (u) {
      var pu = nMap[u];
      adj[u].sort(function (v1, v2) {
        var a1 = Math.atan2(nMap[v1].y - pu.y, nMap[v1].x - pu.x);
        var a2 = Math.atan2(nMap[v2].y - pu.y, nMap[v2].x - pu.x);
        return a1 - a2;
      });
      adj[u].forEach(function (v) { halfEdges.push(u + ">" + v); });
    });

    var visited = {};
    var detected = [];
    var detectedByKey = {};
    halfEdges.forEach(function (he) {
      if (visited[he]) { return; }
      var parts = he.split(">"), u0 = parts[0], v0 = parts[1];
      var face = [u0];
      var curU = u0, curV = v0, guard = 0;
      var closed = false;
      while (guard++ < 64) {
        var key = curU + ">" + curV;
        if (visited[key]) { break; }
        visited[key] = true;
        if (curV === u0) { closed = true; break; }
        face.push(curV);
        var nbrs = adj[curV];
        if (!nbrs || nbrs.length < 2) { face = []; break; }
        var idx = nbrs.indexOf(curU);
        if (idx < 0) { face = []; break; }
        // 顺时针取下一条边对应最小逆时针内面
        var nextV = nbrs[(idx - 1 + nbrs.length) % nbrs.length];
        curU = curV;
        curV = nextV;
      }
      if (!closed || face.length < 3) { return; }
      // 剔除直线边上的共线中间节点（如先打断梁再识别板时，矩形房间的 5+ 节点环可还原为 4 角点）
      var simplified = face.slice();
      var changedCol = true;
      while (changedCol && simplified.length > 3) {
        changedCol = false;
        for (var si = 0; si < simplified.length; si++) {
          var pPrev = nMap[simplified[(si - 1 + simplified.length) % simplified.length]];
          var pCur = nMap[simplified[si]];
          var pNext = nMap[simplified[(si + 1) % simplified.length]];
          if (!pPrev || !pCur || !pNext) { continue; }
          var vx1 = pCur.x - pPrev.x, vy1 = pCur.y - pPrev.y;
          var vx2 = pNext.x - pCur.x, vy2 = pNext.y - pCur.y;
          var l1 = Math.hypot(vx1, vy1), l2 = Math.hypot(vx2, vy2);
          if (l1 > 1e-6 && l2 > 1e-6) {
            var cross = Math.abs(vx1 * vy2 - vy1 * vx2) / (l1 * l2);
            var dot = (vx1 * vx2 + vy1 * vy2) / (l1 * l2);
            if (cross <= 1e-3 && dot > 0) {
              simplified.splice(si, 1);
              changedCol = true;
              break;
            }
          }
        }
      }
      // 校验简单多边形：无重复顶点、边数 3~12、逆时针面积 > 0.05 m²（外围无限面面积为负，自动剔除）
      if (simplified.length < 3 || simplified.length > 12) { return; }
      var uniq = {};
      for (var ui = 0; ui < simplified.length; ui++) {
        if (uniq[simplified[ui]]) { return; }
        uniq[simplified[ui]] = true;
      }
      var pts = simplified.map(function (id) { return nMap[id]; });
      var area = polySignedArea2D(pts);
      if (area <= 0.05) { return; }
      var fKey = simplified.slice().sort().join("|");
      if (detectedByKey[fKey]) { return; }
      var rec = {
        ids: simplified,
        pts: pts,
        area: area,
        key: fKey,
        interiorPt: polyInteriorPoint2D(pts),
        inheritFrom: null
      };
      detectedByKey[fKey] = rec;
      detected.push(rec);
    });

    // 若原楼板已被新增次梁/内墙严格细分为多块最小子板，则自动移除过时的外包旧大板，并将原板厚/荷载属性继承给新子板
    var supersededIds = {};
    var replacedCount = 0;
    if (opts.replaceSubdivided !== false && detected.length) {
      (sf.slabs || []).forEach(function (ex) {
        var exIds = ex.nodeIds || [];
        var exKey = exIds.slice().sort().join("|");
        if (detectedByKey[exKey]) { return; }
        var exPts = exIds.map(function (id) { return nMap[id]; }).filter(Boolean);
        if (exPts.length < 3) { return; }
        var exArea = Math.abs(polySignedArea2D(exPts));
        if (exArea <= 0.05) { return; }
        var insideFaces = [];
        var sumInsideArea = 0;
        for (var fi = 0; fi < detected.length; fi++) {
          var df = detected[fi];
          if (df.interiorPt && pointInPoly2D(df.interiorPt.x, df.interiorPt.y, exPts, 1e-3)) {
            insideFaces.push(df);
            sumInsideArea += df.area;
          }
        }
        var hasInteriorCut = false;
        for (var ei = 0; ei < activeEdges.length; ei++) {
          var ep1 = nMap[activeEdges[ei][0]], ep2 = nMap[activeEdges[ei][1]];
          if (ep1 && ep2 && pointInPoly2D(0.5 * (ep1.x + ep2.x), 0.5 * (ep1.y + ep2.y), exPts, 1e-3)) {
            hasInteriorCut = true;
            break;
          }
        }
        if (insideFaces.length >= 2 && sumInsideArea >= exArea * 0.80 && sumInsideArea <= exArea * 1.05) {
          supersededIds[ex.id] = true;
          replacedCount++;
          insideFaces.forEach(function (df) { if (!df.inheritFrom) { df.inheritFrom = ex; } });
        } else if (hasInteriorCut && insideFaces.length >= 1 && insideFaces.every(function (df) { return df.area < exArea * 0.98; }) && sumInsideArea >= exArea * 0.80) {
          supersededIds[ex.id] = true;
          replacedCount++;
          insideFaces.forEach(function (df) { if (!df.inheritFrom) { df.inheritFrom = ex; } });
        }
      });
      if (replacedCount > 0) {
        sf.slabs = (sf.slabs || []).filter(function (s) { return !supersededIds[s.id]; });
      }
    }

    var created = [];
    detected.forEach(function (df) {
      var slOpts = opts;
      if (df.inheritFrom && !opts.overrideInherited) {
        var par = df.inheritFrom;
        slOpts = Object.assign({}, opts, {
          t: par.t,
          mat: par.mat,
          loadMode: par.loadMode,
          diaphragm: par.diaphragm,
          loads: par.loads ? clone(par.loads) : opts.loads
        });
      }
      var before = sf.slabs.length;
      var sl = addStdSlab(sf, df.ids, slOpts);
      if (sl && sf.slabs.length > before) { created.push(sl); }
    });
    created.replacedCount = replacedCount;
    return created;
  }

  function populateStdFloorFromGrid(proj, sfId, opts) {
    opts = opts || {};
    var sf = stdFloorById(proj, sfId);
    if (!sf) { return null; }
    var grid = (proj.grids || [])[0];
    if (!grid) { return sf; }
    var ca = gridCoordArrays(grid);
    var nx = ca.xs.length, ny = ca.ys.length;
    var nodeGrid = [];
    for (var ix = 0; ix < nx; ix++) {
      nodeGrid[ix] = [];
      for (var iy = 0; iy < ny; iy++) {
        var p = ca.toWorld(ca.xs[ix], ca.ys[iy]);
        var nd = findOrAddStdNode(sf, p.x, p.y);
        nodeGrid[ix][iy] = nd.id;
        if (opts.columns !== false) {
          addStdColumn(sf, nd.id, { mat: opts.mat, sec: opts.colSec });
        }
      }
    }
    if (opts.beams !== false) {
      for (var ix2 = 0; ix2 < nx - 1; ix2++) {
        for (var iy2 = 0; iy2 < ny; iy2++) {
          addStdBeam(sf, nodeGrid[ix2][iy2], nodeGrid[ix2 + 1][iy2], { role: "main", mat: opts.mat, sec: opts.beamSec });
        }
      }
      for (var ix3 = 0; ix3 < nx; ix3++) {
        for (var iy3 = 0; iy3 < ny - 1; iy3++) {
          addStdBeam(sf, nodeGrid[ix3][iy3], nodeGrid[ix3][iy3 + 1], { role: "main", mat: opts.mat, sec: opts.beamSec });
        }
      }
    }
    if (opts.slabs !== false) {
      autoDetectSlabs(sf, {
        t: num(opts.slabT, 0.12),
        mat: opts.mat || DEFAULT_MAT_CONC,
        loadMode: opts.slabLoadMode || "twoWay",
        loads: { D: num(opts.slabD, -5.0), L: num(opts.slabL, -2.0) }
      });
    }
    return sf;
  }

  function addStdFloor(proj, opts) {
    opts = opts || {};
    var idx = proj.stdFloors.length;
    var sf = createEmptyStdFloor(
      opts.id || nextId("SF", proj.stdFloors),
      opts.name || ("标准层" + (idx + 1)),
      num(opts.defaultHeight, 3.6),
      opts.color || STD_COLORS[idx % STD_COLORS.length]
    );
    proj.stdFloors.push(sf);
    if (opts.fromGrid) {
      populateStdFloorFromGrid(proj, sf.id, opts);
    }
    return sf;
  }

  function cloneStdFloor(proj, sfId, newName) {
    var src = stdFloorById(proj, sfId);
    if (!src) { return null; }
    var cp = clone(src);
    cp.id = nextId("SF", proj.stdFloors);
    cp.name = newName || (src.name + " 副本");
    cp.color = STD_COLORS[proj.stdFloors.length % STD_COLORS.length];
    // 复制标准层不携带底层支座覆盖与节点约束，防止克隆首层后上层误带支座
    (cp.columns || []).forEach(function (c) { if (c) { c.overrideBaseBC = null; } });
    (cp.nodes || []).forEach(function (n) { if (n) { n.bc = null; } });
    proj.stdFloors.push(cp);
    return cp;
  }

  function moveStdFloor(proj, sfId, delta) {
    if (!proj || !Array.isArray(proj.stdFloors) || proj.stdFloors.length < 2) { return false; }
    var idx = -1;
    for (var i = 0; i < proj.stdFloors.length; i++) {
      if (proj.stdFloors[i].id === sfId) { idx = i; break; }
    }
    if (idx < 0) { return false; }
    var target = idx + (delta > 0 ? 1 : -1);
    if (target < 0 || target >= proj.stdFloors.length) { return false; }
    var tmp = proj.stdFloors[idx];
    proj.stdFloors[idx] = proj.stdFloors[target];
    proj.stdFloors[target] = tmp;
    return true;
  }

  function reorderStdFloor(proj, fromId, toId) {
    if (!proj || !Array.isArray(proj.stdFloors) || fromId === toId) { return false; }
    var fromIdx = -1, toIdx = -1;
    for (var i = 0; i < proj.stdFloors.length; i++) {
      if (proj.stdFloors[i].id === fromId) { fromIdx = i; }
      if (proj.stdFloors[i].id === toId) { toIdx = i; }
    }
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) { return false; }
    var item = proj.stdFloors.splice(fromIdx, 1)[0];
    proj.stdFloors.splice(toIdx, 0, item);
    return true;
  }

  function sortStdFloorsByElevation(proj) {
    if (!proj || !Array.isArray(proj.stdFloors) || proj.stdFloors.length < 2) { return false; }
    var minElev = {};
    var minStory = {};
    (proj.storyAssembly || []).forEach(function (st, idx) {
      if (!st || !st.stdFloorId) { return; }
      var z = isFinite(st.baseElev) ? Number(st.baseElev) : idx;
      var sn = isFinite(st.storyNo) ? Number(st.storyNo) : (idx + 1);
      if (minElev[st.stdFloorId] === undefined || z < minElev[st.stdFloorId]) { minElev[st.stdFloorId] = z; }
      if (minStory[st.stdFloorId] === undefined || sn < minStory[st.stdFloorId]) { minStory[st.stdFloorId] = sn; }
    });
    var origIdx = {};
    proj.stdFloors.forEach(function (sf, i) { origIdx[sf.id] = i; });
    var before = proj.stdFloors.map(function (sf) { return sf.id; }).join(",");
    proj.stdFloors.sort(function (a, b) {
      var hasA = minElev[a.id] !== undefined;
      var hasB = minElev[b.id] !== undefined;
      if (hasA && !hasB) { return -1; }
      if (!hasA && hasB) { return 1; }
      if (hasA && hasB) {
        if (Math.abs(minElev[a.id] - minElev[b.id]) > 1e-6) { return minElev[a.id] - minElev[b.id]; }
        if (minStory[a.id] !== minStory[b.id]) { return minStory[a.id] - minStory[b.id]; }
      }
      return origIdx[a.id] - origIdx[b.id];
    });
    var after = proj.stdFloors.map(function (sf) { return sf.id; }).join(",");
    return before !== after;
  }

  function addSpaceNode(proj, x, y, z, bc, tol, anchor) {
    tol = num(tol, 1e-3);
    x = round6(num(x, 0)); y = round6(num(y, 0)); z = round6(num(z, 0));
    var nodes = proj.spaceLayer.nodes;
    if (!anchor) {
      for (var i = 0; i < nodes.length; i++) {
        if (!nodes[i].anchor && Math.hypot(nodes[i].x - x, nodes[i].y - y, nodes[i].z - z) <= tol) {
          if (bc) { nodes[i].bc = mergeBC(nodes[i].bc, bc); }
          return nodes[i];
        }
      }
    }
    var nd = { id: nextId("SPN", nodes), x: x, y: y, z: z, bc: normBC(bc) };
    if (anchor && typeof anchor === "object") { nd.anchor = clone(anchor); }
    nodes.push(nd);
    return nd;
  }

  // 第三层：针对组装后局部自然层的单层荷载覆盖/附加（不污染共享标准层）
  function ensureStoryLoadOverrides(proj) {
    if (!proj.storyLoadOverrides || typeof proj.storyLoadOverrides !== "object") {
      proj.storyLoadOverrides = { memberLoads: {}, nodeLoads: {} };
    }
    if (!proj.storyLoadOverrides.memberLoads) { proj.storyLoadOverrides.memberLoads = {}; }
    if (!proj.storyLoadOverrides.nodeLoads) { proj.storyLoadOverrides.nodeLoads = {}; }
    return proj.storyLoadOverrides;
  }

  function setStoryMemberLoadOverride(proj, storyId, itemId, caseId, loads, mode) {
    if (!proj || !storyId || !itemId || !caseId) { return false; }
    var ov = ensureStoryLoadOverrides(proj);
    var key = storyId + ":" + itemId;
    if (!ov.memberLoads[key]) { ov.memberLoads[key] = {}; }
    ov.memberLoads[key][caseId] = { mode: mode === "replace" ? "replace" : "add", loads: clone(loads || []) };
    return true;
  }

  function clearStoryMemberLoadOverride(proj, storyId, itemId, caseId) {
    if (!proj || !proj.storyLoadOverrides || !proj.storyLoadOverrides.memberLoads) { return false; }
    var key = storyId + ":" + itemId;
    if (!proj.storyLoadOverrides.memberLoads[key]) { return false; }
    if (caseId) {
      delete proj.storyLoadOverrides.memberLoads[key][caseId];
      if (!Object.keys(proj.storyLoadOverrides.memberLoads[key]).length) { delete proj.storyLoadOverrides.memberLoads[key]; }
    } else {
      delete proj.storyLoadOverrides.memberLoads[key];
    }
    return true;
  }

  function setStoryNodeLoadOverride(proj, storyId, stdNodeId, zEnd, caseId, loadObj, mode) {
    if (!proj || !storyId || !stdNodeId || !caseId) { return false; }
    var ov = ensureStoryLoadOverrides(proj);
    var key = storyId + ":" + stdNodeId + ":" + (zEnd === "bot" ? "bot" : "top");
    if (!ov.nodeLoads[key]) { ov.nodeLoads[key] = {}; }
    ov.nodeLoads[key][caseId] = { mode: mode === "replace" ? "replace" : "add", load: clone(loadObj || {}) };
    return true;
  }

  // 第三层（泛化）：自然层实例级稀疏覆写（杆件截面/材质/释放/偏心/刚度、楼板厚度/材质/导荷模式/面荷载、剪力墙厚度/材质/荷载）
  function ensureStoryOverrides(proj) {
    if (!proj.storyOverrides || typeof proj.storyOverrides !== "object") {
      proj.storyOverrides = { members: {}, slabs: {}, walls: {} };
    }
    if (!proj.storyOverrides.members) { proj.storyOverrides.members = {}; }
    if (!proj.storyOverrides.slabs) { proj.storyOverrides.slabs = {}; }
    if (!proj.storyOverrides.walls) { proj.storyOverrides.walls = {}; }
    return proj.storyOverrides;
  }

  function getStoryMemberOverride(proj, storyId, itemId) {
    if (!proj || !proj.storyOverrides || !proj.storyOverrides.members || !storyId || !itemId) { return null; }
    return proj.storyOverrides.members[storyId + ":" + itemId] || null;
  }

  function setStoryMemberOverride(proj, storyId, itemId, patch) {
    if (!proj || !storyId || !itemId || !patch || typeof patch !== "object") { return false; }
    var ov = ensureStoryOverrides(proj);
    var key = storyId + ":" + itemId;
    var cur = ov.members[key] ? clone(ov.members[key]) : {};
    var allowed = ["sec", "mat", "releaseA", "releaseB", "ecc", "stiffFactor", "role", "rebar"];
    allowed.forEach(function (f) {
      if (!Object.prototype.hasOwnProperty.call(patch, f)) { return; }
      if (patch[f] === null || patch[f] === undefined) {
        delete cur[f];
      } else if (f === "releaseA" || f === "releaseB") {
        cur[f] = !!patch[f];
      } else {
        cur[f] = clone(patch[f]);
      }
    });
    if (Object.keys(cur).length) { ov.members[key] = cur; }
    else { delete ov.members[key]; }
    return true;
  }

  function clearStoryMemberOverride(proj, storyId, itemId, field, opts) {
    if (!proj || !storyId || !itemId) { return false; }
    var key = storyId + ":" + itemId;
    var changed = false;
    if (proj.storyOverrides && proj.storyOverrides.members && proj.storyOverrides.members[key]) {
      if (field) {
        if (Object.prototype.hasOwnProperty.call(proj.storyOverrides.members[key], field)) {
          delete proj.storyOverrides.members[key][field];
          changed = true;
        }
        if (!Object.keys(proj.storyOverrides.members[key]).length) {
          delete proj.storyOverrides.members[key];
        }
      } else {
        delete proj.storyOverrides.members[key];
        changed = true;
      }
    }
    if (!field && opts && opts.includeLoads) {
      if (clearStoryMemberLoadOverride(proj, storyId, itemId)) { changed = true; }
    }
    return changed;
  }

  function getStorySlabOverride(proj, storyId, slabId) {
    if (!proj || !proj.storyOverrides || !proj.storyOverrides.slabs || !storyId || !slabId) { return null; }
    return proj.storyOverrides.slabs[storyId + ":" + slabId] || null;
  }

  function setStorySlabOverride(proj, storyId, slabId, patch) {
    if (!proj || !storyId || !slabId || !patch || typeof patch !== "object") { return false; }
    var ov = ensureStoryOverrides(proj);
    var key = storyId + ":" + slabId;
    var cur = ov.slabs[key] ? clone(ov.slabs[key]) : {};
    if (Object.prototype.hasOwnProperty.call(patch, "t")) {
      if (patch.t === null || patch.t === undefined) { delete cur.t; }
      else { cur.t = Math.max(0.04, num(patch.t, 0.12)); }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "mat")) {
      if (patch.mat === null || patch.mat === undefined) { delete cur.mat; }
      else { cur.mat = clone(patch.mat); }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "loadMode")) {
      if (patch.loadMode === null || patch.loadMode === undefined) { delete cur.loadMode; }
      else { cur.loadMode = String(patch.loadMode); }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "loads")) {
      if (patch.loads === null || patch.loads === undefined) {
        delete cur.loads;
      } else if (typeof patch.loads === "object") {
        var nextL = cur.loads ? clone(cur.loads) : {};
        Object.keys(patch.loads).forEach(function (cid) {
          var v = patch.loads[cid];
          if (v === null || v === undefined || v === "") { delete nextL[cid]; }
          else { nextL[cid] = round6(num(v, 0)); }
        });
        if (Object.keys(nextL).length) { cur.loads = nextL; }
        else { delete cur.loads; }
      }
    }
    if (Object.keys(cur).length) { ov.slabs[key] = cur; }
    else { delete ov.slabs[key]; }
    return true;
  }

  function clearStorySlabOverride(proj, storyId, slabId, field) {
    if (!proj || !proj.storyOverrides || !proj.storyOverrides.slabs || !storyId || !slabId) { return false; }
    var key = storyId + ":" + slabId;
    if (!proj.storyOverrides.slabs[key]) { return false; }
    if (field) {
      delete proj.storyOverrides.slabs[key][field];
      if (!Object.keys(proj.storyOverrides.slabs[key]).length) { delete proj.storyOverrides.slabs[key]; }
    } else {
      delete proj.storyOverrides.slabs[key];
    }
    return true;
  }

  function getStoryWallOverride(proj, storyId, wallId) {
    if (!proj || !proj.storyOverrides || !proj.storyOverrides.walls || !storyId || !wallId) { return null; }
    return proj.storyOverrides.walls[storyId + ":" + wallId] || null;
  }

  function setStoryWallOverride(proj, storyId, wallId, patch) {
    if (!proj || !storyId || !wallId || !patch || typeof patch !== "object") { return false; }
    var ov = ensureStoryOverrides(proj);
    var key = storyId + ":" + wallId;
    var cur = ov.walls[key] ? clone(ov.walls[key]) : {};
    if (Object.prototype.hasOwnProperty.call(patch, "t")) {
      if (patch.t === null || patch.t === undefined) { delete cur.t; }
      else { cur.t = Math.max(0.08, num(patch.t, 0.25)); }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "mat")) {
      if (patch.mat === null || patch.mat === undefined) { delete cur.mat; }
      else { cur.mat = clone(patch.mat); }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "loads")) {
      if (patch.loads === null || patch.loads === undefined) { delete cur.loads; }
      else { cur.loads = clone(patch.loads); }
    }
    if (Object.keys(cur).length) { ov.walls[key] = cur; }
    else { delete ov.walls[key]; }
    return true;
  }

  function clearStoryWallOverride(proj, storyId, wallId, field) {
    if (!proj || !proj.storyOverrides || !proj.storyOverrides.walls || !storyId || !wallId) { return false; }
    var key = storyId + ":" + wallId;
    if (!proj.storyOverrides.walls[key]) { return false; }
    if (field) {
      delete proj.storyOverrides.walls[key][field];
      if (!Object.keys(proj.storyOverrides.walls[key]).length) { delete proj.storyOverrides.walls[key]; }
    } else {
      delete proj.storyOverrides.walls[key];
    }
    return true;
  }

  function toggleStoryItemExclusion(proj, storyId, category, itemId, exclude) {
    if (!proj || !storyId || !category || !itemId) { return false; }
    var st = storyById(proj, storyId);
    if (!st) { return false; }
    if (!st.exclusions || typeof st.exclusions !== "object") {
      st.exclusions = { columns: [], beams: [], walls: [], braces: [], slabs: [] };
    }
    if (!Array.isArray(st.exclusions[category])) { st.exclusions[category] = []; }
    var arr = st.exclusions[category];
    var idx = arr.indexOf(itemId);
    if (exclude) {
      if (idx < 0) { arr.push(itemId); }
    } else {
      if (idx >= 0) { arr.splice(idx, 1); }
    }
    return true;
  }

  function cleanupOrphanStoryOverrides(proj) {
    if (!proj) { return 0; }
    var removed = 0;
    var storyMap = {};
    (proj.storyAssembly || []).forEach(function (st) { storyMap[st.id] = st; });
    function itemExistsInStory(storyId, itemId, cats) {
      var st = storyMap[storyId];
      if (!st) { return false; }
      var sf = stdFloorById(proj, st.stdFloorId);
      if (!sf) { return false; }
      for (var i = 0; i < cats.length; i++) {
        var list = sf[cats[i]] || [];
        for (var j = 0; j < list.length; j++) {
          if (list[j] && list[j].id === itemId) { return true; }
        }
      }
      return false;
    }
    if (proj.storyOverrides && typeof proj.storyOverrides === "object") {
      var ov = proj.storyOverrides;
      if (ov.members) {
        Object.keys(ov.members).forEach(function (k) {
          var p = k.split(":");
          if (p.length < 2 || !itemExistsInStory(p[0], p[1], ["columns", "beams", "braces"])) {
            delete ov.members[k]; removed++;
          }
        });
      }
      if (ov.slabs) {
        Object.keys(ov.slabs).forEach(function (k) {
          var p = k.split(":");
          if (p.length < 2 || !itemExistsInStory(p[0], p[1], ["slabs"])) {
            delete ov.slabs[k]; removed++;
          }
        });
      }
      if (ov.walls) {
        Object.keys(ov.walls).forEach(function (k) {
          var p = k.split(":");
          if (p.length < 2 || !itemExistsInStory(p[0], p[1], ["walls"])) {
            delete ov.walls[k]; removed++;
          }
        });
      }
    }
    if (proj.storyLoadOverrides && typeof proj.storyLoadOverrides === "object") {
      var lov = proj.storyLoadOverrides;
      if (lov.memberLoads) {
        Object.keys(lov.memberLoads).forEach(function (k) {
          var p = k.split(":");
          if (p.length < 2 || !itemExistsInStory(p[0], p[1], ["columns", "beams", "braces"])) {
            delete lov.memberLoads[k]; removed++;
          }
        });
      }
      if (lov.nodeLoads) {
        Object.keys(lov.nodeLoads).forEach(function (k) {
          var p = k.split(":");
          if (p.length < 3 || !itemExistsInStory(p[0], p[1], ["nodes"])) {
            delete lov.nodeLoads[k]; removed++;
          }
        });
      }
    }
    return removed;
  }

  function getStoryOverridesSummary(proj) {
    var items = [];
    if (!proj) { return { total: 0, modelCount: 0, loadCount: 0, items: items }; }
    var stName = function (stId) {
      var st = storyById(proj, stId);
      return st ? st.name : stId;
    };
    var findStdItem = function (stId, itemId, cats) {
      var st = storyById(proj, stId);
      var sf = st ? stdFloorById(proj, st.stdFloorId) : null;
      if (!sf) { return null; }
      for (var i = 0; i < cats.length; i++) {
        var arr = sf[cats[i]] || [];
        for (var j = 0; j < arr.length; j++) {
          if (arr[j] && arr[j].id === itemId) { return arr[j]; }
        }
      }
      return null;
    };
    var fmtSec = function (s) {
      if (!s) { return "-"; }
      if (s.type === "circle") { return "圆D" + Math.round(num(s.d, 0) * 1000); }
      if (s.type === "i" || s.type === "h") { return "H" + Math.round(num(s.h, 0) * 1000) + "×" + Math.round(num(s.b, 0) * 1000); }
      return Math.round(num(s.b, 0) * 1000) + "×" + Math.round(num(s.h, 0) * 1000);
    };
    var fieldNames = {
      sec: "截面", mat: "材质", releaseA: "A铰", releaseB: "B铰",
      ecc: "偏心", stiffFactor: "刚度", role: "主次", rebar: "配筋",
      t: "厚度", loadMode: "导荷模式", loads: "荷载"
    };
    var ov = proj.storyOverrides || {};
    var lov = proj.storyLoadOverrides || {};
    // 1) 杆件建模覆写（scope: "model"）
    if (ov.members) {
      Object.keys(ov.members).forEach(function (k) {
        var p = k.split(":"); if (p.length < 2) { return; }
        var spec = ov.members[k]; if (!spec || typeof spec !== "object") { return; }
        var flds = Object.keys(spec).filter(function (f) { return f !== "loads"; });
        if (!flds.length) { return; }
        var orig = findStdItem(p[0], p[1], ["columns", "beams", "braces"]);
        var diffs = [];
        if (spec.sec) { diffs.push(fmtSec(orig && orig.sec) + "→" + fmtSec(spec.sec)); }
        if (spec.mat) { diffs.push(((orig && orig.mat && orig.mat.label) || "-") + "→" + (spec.mat.label || "自定")); }
        if (spec.releaseA !== undefined || spec.releaseB !== undefined) {
          diffs.push("铰(" + (spec.releaseA ? "A" : "-") + "/" + (spec.releaseB ? "B" : "-") + ")");
        }
        items.push({
          kind: "member", scope: "model", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
          fields: flds, label: flds.map(function (f) { return fieldNames[f] || f; }).join("/"),
          diffText: diffs.join(" · ")
        });
      });
    }
    // 2) 杆件荷载覆写（scope: "load"）
    if (lov.memberLoads) {
      Object.keys(lov.memberLoads).forEach(function (k) {
        var p = k.split(":"); if (p.length < 2) { return; }
        var byCase = lov.memberLoads[k];
        if (!byCase || !Object.keys(byCase).length) { return; }
        var desc = [];
        Object.keys(byCase).forEach(function (cid) {
          var sp = byCase[cid];
          if (!sp) { return; }
          var mTag = sp.mode === "replace" ? "替" : "+";
          var nL = Array.isArray(sp.loads) ? sp.loads.length : 0;
          desc.push(mTag + cid + "(" + nL + "项)");
        });
        items.push({
          kind: "memberLoad", scope: "load", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
          fields: ["loads"], label: "局部荷载", diffText: desc.join(" ")
        });
      });
    }
    // 3) 节点局部荷载覆写（scope: "load"）
    if (lov.nodeLoads) {
      Object.keys(lov.nodeLoads).forEach(function (k) {
        var p = k.split(":"); if (p.length < 3) { return; }
        var byCase = lov.nodeLoads[k];
        if (!byCase || !Object.keys(byCase).length) { return; }
        items.push({
          kind: "nodeLoad", scope: "load", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
          fields: ["loads"], label: "节点荷载", diffText: Object.keys(byCase).join("/")
        });
      });
    }
    // 4) 楼板覆写（按建模字段 vs 荷载字段分别归入 model / load，互不混淆）
    if (ov.slabs) {
      Object.keys(ov.slabs).forEach(function (k) {
        var p = k.split(":"); if (p.length < 2) { return; }
        var spec = ov.slabs[k]; if (!spec || typeof spec !== "object") { return; }
        var origS = findStdItem(p[0], p[1], ["slabs"]);
        var mFlds = Object.keys(spec).filter(function (f) { return f !== "loads"; });
        if (mFlds.length) {
          var sDiffs = [];
          if (isFiniteNum(spec.t)) { sDiffs.push("h:" + Math.round(num(origS && origS.t, 0.12) * 1000) + "→" + Math.round(spec.t * 1000)); }
          if (spec.loadMode) { sDiffs.push(((origS && origS.loadMode) || "twoWay") + "→" + spec.loadMode); }
          if (spec.mat) { sDiffs.push(((origS && origS.mat && origS.mat.label) || "-") + "→" + (spec.mat.label || "")); }
          items.push({
            kind: "slab", scope: "model", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
            fields: mFlds, label: mFlds.map(function (f) { return fieldNames[f] || f; }).join("/"),
            diffText: sDiffs.join(" · ")
          });
        }
        if (spec.loads && typeof spec.loads === "object" && Object.keys(spec.loads).length) {
          var lDiffs = [];
          Object.keys(spec.loads).forEach(function (cid) {
            var oV = (origS && origS.loads && isFiniteNum(origS.loads[cid])) ? origS.loads[cid] : 0;
            lDiffs.push(cid + ":" + oV + "→" + spec.loads[cid]);
          });
          items.push({
            kind: "slabLoad", scope: "load", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
            fields: ["loads"], label: "楼面荷载", diffText: lDiffs.join(" · ")
          });
        }
      });
    }
    // 5) 剪力墙覆写
    if (ov.walls) {
      Object.keys(ov.walls).forEach(function (k) {
        var p = k.split(":"); if (p.length < 2) { return; }
        var spec = ov.walls[k]; if (!spec || typeof spec !== "object") { return; }
        var origW = findStdItem(p[0], p[1], ["walls"]);
        var mFlds = Object.keys(spec).filter(function (f) { return f !== "loads"; });
        if (mFlds.length) {
          var wDiffs = [];
          if (isFiniteNum(spec.t)) { wDiffs.push("t:" + Math.round(num(origW && origW.t, 0.25) * 1000) + "→" + Math.round(spec.t * 1000)); }
          if (spec.mat) { wDiffs.push(((origW && origW.mat && origW.mat.label) || "-") + "→" + (spec.mat.label || "")); }
          items.push({
            kind: "wall", scope: "model", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
            fields: mFlds, label: mFlds.map(function (f) { return fieldNames[f] || f; }).join("/"),
            diffText: wDiffs.join(" · ")
          });
        }
        if (spec.loads && typeof spec.loads === "object" && Object.keys(spec.loads).length) {
          items.push({
            kind: "wallLoad", scope: "load", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
            fields: ["loads"], label: "墙面荷载", diffText: Object.keys(spec.loads).join("/")
          });
        }
      });
    }
    // 6) 单层排除（scope: "model"）
    (proj.storyAssembly || []).forEach(function (st) {
      if (!st.exclusions) { return; }
      [["columns", "柱"], ["beams", "梁"], ["walls", "墙"], ["braces", "撑"], ["slabs", "板"]].forEach(function (pair) {
        (st.exclusions[pair[0]] || []).forEach(function (id) {
          items.push({
            kind: "exclusion", scope: "model", category: pair[0], key: st.id + ":" + pair[0] + ":" + id,
            storyId: st.id, storyName: st.name, itemId: id,
            fields: ["excluded"], label: "本层排除(" + pair[1] + ")", diffText: "仅本层移除"
          });
        });
      });
    });
    // 7) 节点支座覆写（scope: "model"）
    if (proj.nodeBcOverrides) {
      Object.keys(proj.nodeBcOverrides).forEach(function (k) {
        if (k.indexOf("story:") === 0) {
          var p = k.split(":");
          items.push({
            kind: "nodeBC", scope: "model", key: k, storyId: p[1], storyName: stName(p[1]), itemId: p[2] || "",
            fields: ["bc"], label: "支座约束", diffText: "实例支座覆写"
          });
        }
      });
    }
    var modelCount = items.filter(function (x) { return x.scope === "model"; }).length;
    var loadCount = items.filter(function (x) { return x.scope === "load"; }).length;
    return { total: items.length, modelCount: modelCount, loadCount: loadCount, items: items };
  }

  function addSpaceMember(proj, aRef, bRef, opts) {
    opts = opts || {};
    var m = {
      id: opts.id || nextId("SPM", proj.spaceLayer.members),
      aRef: clone(aRef),
      bRef: clone(bRef),
      kind: opts.kind || "brace",
      mat: clone(opts.mat || DEFAULT_MAT_STEEL),
      sec: clone(opts.sec || DEFAULT_BRACE_SEC),
      rebar: opts.rebar ? clone(opts.rebar) : null,
      releaseA: !!opts.releaseA,
      releaseB: !!opts.releaseB,
      loads: opts.loads ? clone(opts.loads) : emptyCaseLoads()
    };
    proj.spaceLayer.members.push(m);
    return m;
  }

  function addSpaceArea(proj, nodeRefs, opts) {
    opts = opts || {};
    if (!Array.isArray(nodeRefs) || nodeRefs.length < 3) { return null; }
    var a = {
      id: opts.id || nextId("SPA", proj.spaceLayer.areas),
      nodeRefs: clone(nodeRefs),
      etype: opts.etype || "shell",
      loadMode: opts.loadMode || null,
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      sec: clone(opts.sec || { kind: "shell-thin", t: num(opts.t, 0.15) }),
      rebar: opts.rebar ? clone(opts.rebar) : null,
      loads: opts.loads ? clone(opts.loads) : {}
    };
    proj.spaceLayer.areas.push(a);
    return a;
  }

  /* ==================== 3.2 辅助轴线、节点生成、标准层/空间层增删改查与几何变换 ==================== */

  function addAxisLine(proj, x1, y1, x2, y2, opts) {
    if (!proj) { return null; }
    opts = opts || {};
    if (!Array.isArray(proj.axisLines)) { proj.axisLines = []; }
    x1 = round6(num(x1, 0)); y1 = round6(num(y1, 0));
    x2 = round6(num(x2, 0)); y2 = round6(num(y2, 0));
    if (Math.hypot(x2 - x1, y2 - y1) < 1e-4) { return null; }
    var tol = num(opts.tol, 1e-3);
    for (var i = 0; i < proj.axisLines.length; i++) {
      var ex = proj.axisLines[i];
      var same = (Math.hypot(ex.x1 - x1, ex.y1 - y1) <= tol && Math.hypot(ex.x2 - x2, ex.y2 - y2) <= tol) ||
                 (Math.hypot(ex.x1 - x2, ex.y1 - y2) <= tol && Math.hypot(ex.x2 - x1, ex.y2 - y1) <= tol);
      if (same) { return ex; }
    }
    var id = opts.id || nextId("AX", proj.axisLines);
    var ax = {
      id: id,
      label: opts.label || id,
      x1: x1, y1: y1, x2: x2, y2: y2,
      kind: opts.kind || "aux"
    };
    proj.axisLines.push(ax);
    return ax;
  }

  function offsetAxisLine(proj, baseLine, distances, opts) {
    if (!proj || !baseLine) { return []; }
    opts = opts || {};
    var dx = num(baseLine.x2, 0) - num(baseLine.x1, 0);
    var dy = num(baseLine.y2, 0) - num(baseLine.y1, 0);
    var L = Math.hypot(dx, dy);
    if (L < 1e-6) { return []; }
    var nx = -dy / L, ny = dx / L;
    var dists = [];
    if (Array.isArray(distances)) {
      distances.forEach(function (d) { if (isFiniteNum(d) && Math.abs(d) > 1e-6) { dists.push(d); } });
    } else {
      var step = num(distances, 0);
      var cnt = Math.max(1, parseInt(opts.count, 10) || 1);
      if (Math.abs(step) > 1e-6) {
        for (var k = 1; k <= cnt; k++) { dists.push(step * k); }
      }
    }
    if (opts.bothSides) {
      var neg = dists.map(function (d) { return -d; });
      dists = dists.concat(neg);
    }
    var created = [];
    dists.forEach(function (d) {
      var ax = addAxisLine(proj,
        baseLine.x1 + nx * d, baseLine.y1 + ny * d,
        baseLine.x2 + nx * d, baseLine.y2 + ny * d,
        { label: opts.labelPrefix ? (opts.labelPrefix + round3(d)) : undefined }
      );
      if (ax) { created.push(ax); }
    });
    return created;
  }

  function deleteAxisLines(proj, ids) {
    if (!proj || !Array.isArray(proj.axisLines) || !ids || !ids.length) { return 0; }
    var set = {};
    ids.forEach(function (id) { set[id] = true; });
    var before = proj.axisLines.length;
    proj.axisLines = proj.axisLines.filter(function (a) { return !set[a.id]; });
    return before - proj.axisLines.length;
  }

  function generateNodesFromGridIntersections(proj, sf, opts) {
    if (!proj || !sf) { return []; }
    opts = opts || {};
    var pts = gridIntersections(proj, num(opts.tol, 1e-3));
    var bounds = opts.bounds || null;
    var created = [];
    pts.forEach(function (p) {
      if (bounds && (p.x < bounds.minX - 1e-4 || p.x > bounds.maxX + 1e-4 || p.y < bounds.minY - 1e-4 || p.y > bounds.maxY + 1e-4)) {
        return;
      }
      var before = sf.nodes.length;
      var nd = findOrAddStdNode(sf, p.x, p.y, {}, 1e-3);
      if (sf.nodes.length > before) { created.push(nd); }
    });
    return created;
  }

  function pointsOnSegmentNodes(sf, aId, bId, tol) {
    tol = num(tol, 0.02);
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var A = nMap[aId], B = nMap[bId];
    if (!A || !B) { return [aId, bId]; }
    var dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy);
    if (L < 1e-6) { return [aId]; }
    var hits = [{ id: aId, t: 0 }, { id: bId, t: 1 }];
    (sf.nodes || []).forEach(function (n) {
      if (n.id === aId || n.id === bId) { return; }
      var t = ((n.x - A.x) * dx + (n.y - A.y) * dy) / (L * L);
      if (t <= 1e-4 || t >= 1 - 1e-4) { return; }
      var px = A.x + dx * t, py = A.y + dy * t;
      if (Math.hypot(n.x - px, n.y - py) <= tol) {
        hits.push({ id: n.id, t: t });
      }
    });
    hits.sort(function (u, v) { return u.t - v.t; });
    return hits.map(function (h) { return h.id; });
  }

  // 在新加线段 (aId, bId) 时双向处理交叉与 T 形打断：自动补建交叉节点并打断被其落点/穿越的既有梁与无洞墙
  function splitExistingAtNewSegment(sf, aId, bId, tol) {
    if (!sf || !aId || !bId || aId === bId) { return; }
    tol = num(tol, 0.02);
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var A = nMap[aId], B = nMap[bId];
    if (!A || !B) { return; }
    // 1. 寻找新线段与既有梁/墙的严格内交点，补建交点节点
    var checkSegs = [];
    (sf.beams || []).forEach(function (bm) { checkSegs.push(bm); });
    (sf.walls || []).forEach(function (wl) { checkSegs.push(wl); });
    checkSegs.forEach(function (sg) {
      if (sg.a === aId || sg.a === bId || sg.b === aId || sg.b === bId) { return; }
      var C = nMap[sg.a], D = nMap[sg.b];
      if (!C || !D) { return; }
      var ip = segProperIntersect2D(A, B, C, D, tol);
      if (ip) {
        var ndI = findOrAddStdNode(sf, ip.x, ip.y, {}, 1e-3);
        if (ndI) { nMap[ndI.id] = ndI; }
      }
    });
    // 2. 将被端点或新交点穿过的既有梁/无洞墙打断
    planarizeStdFloorEdges(sf, tol);
  }

  function addStdBeamAutoSplit(sf, aId, bId, opts) {
    if (!sf || !aId || !bId || aId === bId) { return []; }
    opts = opts || {};
    var tol = num(opts.tol, 0.02);
    if (opts.autoSplit !== false) {
      splitExistingAtNewSegment(sf, aId, bId, tol);
    }
    var chain = (opts.autoSplit !== false) ? pointsOnSegmentNodes(sf, aId, bId, tol) : [aId, bId];
    var out = [];
    for (var i = 0; i < chain.length - 1; i++) {
      var segOpts = Object.assign({}, opts, {
        releaseA: i === 0 ? !!opts.releaseA : false,
        releaseB: i === chain.length - 2 ? !!opts.releaseB : false
      });
      var bm = addStdBeam(sf, chain[i], chain[i + 1], segOpts);
      if (bm) { out.push(bm); }
    }
    return out;
  }

  function addStdWallAutoSplit(sf, aId, bId, opts) {
    if (!sf || !aId || !bId || aId === bId) { return []; }
    opts = opts || {};
    var tol = num(opts.tol, 0.02);
    if (opts.autoSplit !== false) {
      splitExistingAtNewSegment(sf, aId, bId, tol);
    }
    var chain = (opts.autoSplit !== false) ? pointsOnSegmentNodes(sf, aId, bId, tol) : [aId, bId];
    var out = [];
    for (var i = 0; i < chain.length - 1; i++) {
      var wl = addStdWall(sf, chain[i], chain[i + 1], opts);
      if (wl) { out.push(wl); }
    }
    return out;
  }

  // 按局部区间 [x0, x1] 等效拆分杆件荷载列表：均布延续、梯形线性插值、集中力按真实位置唯一归属（绝不翻倍或偏移）
  function splitLoadListForInterval(list, x0, x1, isLast) {
    if (!Array.isArray(list) || !list.length) { return []; }
    var segL = Math.max(0, x1 - x0);
    if (segL <= 1e-9) { return []; }
    var out = [];
    list.forEach(function (ld) {
      if (!ld || typeof ld !== "object") { return; }
      if (ld.type === "udl") {
        out.push(clone(ld));
        return;
      }
      if (ld.type === "point") {
        var a = num(ld.a, 0);
        var inSeg = isLast ? (a >= x0 - 1e-9 && a <= x1 + 1e-9) : (a >= x0 - 1e-9 && a < x1 - 1e-9);
        if (inSeg) {
          var cp = clone(ld);
          cp.a = round6(Math.max(0, Math.min(segL, a - x0)));
          out.push(cp);
        }
        return;
      }
      if (ld.type === "trap") {
        var lc = num(ld.c, 0), ldEnd = num(ld.d, 0);
        var c = Math.max(lc, x0), d = Math.min(ldEnd, x1);
        if (d <= c + 1e-9) { return; }
        var span = ldEnd - lc;
        var q1 = num(ld.q1, 0), q2 = num(ld.q2, 0);
        var qAt = function (x) { return Math.abs(span) <= 1e-9 ? q1 : (q1 + (q2 - q1) * (x - lc) / span); };
        var cpT = clone(ld);
        cpT.q1 = round6(qAt(c));
        cpT.q2 = round6(qAt(d));
        cpT.c = round6(Math.max(0, c - x0));
        cpT.d = round6(Math.min(segL, d - x0));
        out.push(cpT);
      }
    });
    return out;
  }

  function splitCaseLoadsForInterval(loadsByCase, x0, x1, isLast) {
    var res = {};
    if (!loadsByCase || typeof loadsByCase !== "object") { return res; }
    Object.keys(loadsByCase).forEach(function (cid) {
      var arr = splitLoadListForInterval(loadsByCase[cid], x0, x1, isLast);
      if (arr.length) { res[cid] = arr; }
    });
    return res;
  }

  // SAP2000 风格：按指定节点集合打断标准层梁，完整保留属性、斜梁标高、外端释放与全工况等效荷载
  function splitStdBeamAtNodes(sf, beamId, candidateNodeIds, opts) {
    opts = opts || {};
    var splitTol = num(opts.tol, 5e-3);
    if (!sf || !beamId || !Array.isArray(candidateNodeIds) || !candidateNodeIds.length) { return null; }
    var idx = -1;
    for (var i = 0; i < (sf.beams || []).length; i++) {
      if (sf.beams[i].id === beamId) { idx = i; break; }
    }
    if (idx < 0) { return null; }
    var bm = sf.beams[idx];
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var nA = nMap[bm.a], nB = nMap[bm.b];
    if (!nA || !nB) { return null; }
    var dx = nB.x - nA.x, dy = nB.y - nA.y;
    var L = Math.hypot(dx, dy);
    if (L <= 1e-6) { return null; }
    var L2 = L * L;

    var hits = [];
    var seen = {};
    candidateNodeIds.forEach(function (nid) {
      if (!nid || nid === bm.a || nid === bm.b || seen[nid]) { return; }
      seen[nid] = true;
      var nd = nMap[nid];
      if (!nd) { return; }
      var px = nd.x - nA.x, py = nd.y - nA.y;
      var t = (px * dx + py * dy) / L2;
      if (t <= 1e-5 || t >= 1 - 1e-5) { return; }
      var dA = Math.hypot(nd.x - nA.x, nd.y - nA.y);
      var dB = Math.hypot(nd.x - nB.x, nd.y - nB.y);
      if (dA <= splitTol || dB <= splitTol) { return; }
      var dist = Math.hypot(nd.x - (nA.x + dx * t), nd.y - (nA.y + dy * t));
      if (dist <= splitTol) { hits.push({ id: nid, t: t }); }
    });
    if (!hits.length) { return null; }
    hits.sort(function (u, v) { return u.t - v.t; });
    var chain = [{ id: bm.a, t: 0 }];
    hits.forEach(function (h) {
      if (h.id !== chain[chain.length - 1].id && h.t - chain[chain.length - 1].t > 1e-5) { chain.push(h); }
    });
    chain.push({ id: bm.b, t: 1 });
    if (chain.length < 3) { return null; }

    sf.beams.splice(idx, 1);
    var dzA0 = num(bm.dzA, 0), dzB0 = num(bm.dzB, 0);
    var created = [];
    for (var s = 0; s < chain.length - 1; s++) {
      var t0 = chain[s].t, t1 = chain[s + 1].t;
      var isLast = (s === chain.length - 2);
      var seg = addStdBeam(sf, chain[s].id, chain[s + 1].id, {
        role: bm.role,
        dzA: round6(dzA0 + (dzB0 - dzA0) * t0),
        dzB: round6(dzA0 + (dzB0 - dzA0) * t1),
        mat: bm.mat ? clone(bm.mat) : null,
        sec: bm.sec ? clone(bm.sec) : null,
        rebar: bm.rebar ? clone(bm.rebar) : null,
        releaseA: s === 0 ? !!bm.releaseA : false,
        releaseB: isLast ? !!bm.releaseB : false,
        loads: splitCaseLoadsForInterval(bm.loads, t0 * L, t1 * L, isLast)
      });
      if (seg) {
        if (bm.ecc) {
          var eSeg = {
            dxA: s === 0 ? num(bm.ecc.dxA, 0) : 0, dyA: s === 0 ? num(bm.ecc.dyA, 0) : 0, dzA: s === 0 ? num(bm.ecc.dzA, 0) : 0,
            dxB: isLast ? num(bm.ecc.dxB, 0) : 0, dyB: isLast ? num(bm.ecc.dyB, 0) : 0, dzB: isLast ? num(bm.ecc.dzB, 0) : 0
          };
          seg.ecc = (eSeg.dxA || eSeg.dyA || eSeg.dzA || eSeg.dxB || eSeg.dyB || eSeg.dzB) ? eSeg : null;
        }
        created.push(seg);
      }
    }
    return created;
  }

  function subdivideStdBeam(sf, beamId, nSegs) {
    if (!sf) { return []; }
    nSegs = Math.max(2, Math.min(20, parseInt(nSegs, 10) || 2));
    var idx = -1;
    for (var i = 0; i < (sf.beams || []).length; i++) {
      if (sf.beams[i].id === beamId) { idx = i; break; }
    }
    if (idx < 0) { return []; }
    var bm = sf.beams[idx];
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var A = nMap[bm.a], B = nMap[bm.b];
    if (!A || !B) { return []; }
    var chain = [bm.a];
    for (var k = 1; k < nSegs; k++) {
      var t = k / nSegs;
      var nd = findOrAddStdNode(sf, A.x + (B.x - A.x) * t, A.y + (B.y - A.y) * t, { dzTop: num(A.dzTop, 0) + (num(B.dzTop, 0) - num(A.dzTop, 0)) * t }, 1e-3);
      chain.push(nd.id);
    }
    chain.push(bm.b);
    sf.beams.splice(idx, 1);
    var created = [];
    for (var s = 0; s < chain.length - 1; s++) {
      var nb = addStdBeam(sf, chain[s], chain[s + 1], {
        role: bm.role, mat: bm.mat, sec: bm.sec, rebar: bm.rebar, loads: bm.loads,
        releaseA: s === 0 ? !!bm.releaseA : false,
        releaseB: s === chain.length - 2 ? !!bm.releaseB : false
      });
      if (nb) { created.push(nb); }
    }
    return created;
  }

  function deleteStdNodes(sf, nodeIds) {
    if (!sf || !nodeIds || !nodeIds.length) { return 0; }
    var set = {};
    nodeIds.forEach(function (id) { set[id] = true; });
    var before = (sf.nodes || []).length;
    sf.nodes = (sf.nodes || []).filter(function (n) { return !set[n.id]; });
    sf.columns = (sf.columns || []).filter(function (c) { return !set[c.nodeId]; });
    sf.beams = (sf.beams || []).filter(function (b) { return !set[b.a] && !set[b.b]; });
    sf.walls = (sf.walls || []).filter(function (w) { return !set[w.a] && !set[w.b]; });
    sf.braces = (sf.braces || []).filter(function (br) {
      return !(br.a && set[br.a.nodeId]) && !(br.b && set[br.b.nodeId]);
    });
    sf.slabs = (sf.slabs || []).filter(function (sl) {
      return !(sl.nodeIds || []).some(function (id) { return !!set[id]; });
    });
    if (sf.nodeLoads) {
      CASE_IDS.forEach(function (cid) {
        if (!sf.nodeLoads[cid]) { return; }
        Object.keys(set).forEach(function (id) { delete sf.nodeLoads[cid][id]; });
      });
    }
    return before - sf.nodes.length;
  }

  function pruneOrphanStdNodes(sf) {
    if (!sf) { return 0; }
    var used = {};
    (sf.columns || []).forEach(function (c) { used[c.nodeId] = true; });
    (sf.beams || []).forEach(function (b) { used[b.a] = true; used[b.b] = true; });
    (sf.walls || []).forEach(function (w) { used[w.a] = true; used[w.b] = true; });
    (sf.braces || []).forEach(function (br) { if (br.a) { used[br.a.nodeId] = true; } if (br.b) { used[br.b.nodeId] = true; } });
    (sf.slabs || []).forEach(function (sl) { (sl.nodeIds || []).forEach(function (id) { used[id] = true; }); });
    var orphans = (sf.nodes || []).filter(function (n) { return !used[n.id]; }).map(function (n) { return n.id; });
    return deleteStdNodes(sf, orphans);
  }

  function normSelObj(sel) {
    sel = sel || {};
    return {
      axes: Array.isArray(sel.axes) ? sel.axes.slice() : [],
      nodes: Array.isArray(sel.nodes) ? sel.nodes.slice() : [],
      cols: Array.isArray(sel.cols) ? sel.cols.slice() : [],
      beams: Array.isArray(sel.beams) ? sel.beams.slice() : [],
      walls: Array.isArray(sel.walls) ? sel.walls.slice() : [],
      braces: Array.isArray(sel.braces) ? sel.braces.slice() : [],
      slabs: Array.isArray(sel.slabs) ? sel.slabs.slice() : []
    };
  }

  function deleteStdSelection(proj, sf, rawSel) {
    var sel = normSelObj(rawSel);
    var count = 0;
    if (sel.axes.length && proj) { count += deleteAxisLines(proj, sel.axes); }
    if (!sf) { return count; }
    function filterOut(arr, ids) {
      if (!ids.length) { return arr; }
      var s = {}; ids.forEach(function (id) { s[id] = true; });
      var out = arr.filter(function (x) { return !s[x.id]; });
      count += arr.length - out.length;
      return out;
    }
    sf.columns = filterOut(sf.columns || [], sel.cols);
    sf.beams = filterOut(sf.beams || [], sel.beams);
    sf.walls = filterOut(sf.walls || [], sel.walls);
    sf.braces = filterOut(sf.braces || [], sel.braces);
    sf.slabs = filterOut(sf.slabs || [], sel.slabs);
    if (sel.nodes.length) {
      var hasMemberSel = (sel.cols.length + sel.beams.length + sel.walls.length + sel.braces.length + sel.slabs.length) > 0;
      if (hasMemberSel) {
        // 混合框选（同时选了构件与节点）删除时，仅删除不再被未选中构件引用的节点，避免误删框外相连构件
        var stillUsed = {};
        (sf.columns || []).forEach(function (c) { stillUsed[c.nodeId] = true; });
        (sf.beams || []).forEach(function (b) { stillUsed[b.a] = true; stillUsed[b.b] = true; });
        (sf.walls || []).forEach(function (w) { stillUsed[w.a] = true; stillUsed[w.b] = true; });
        (sf.braces || []).forEach(function (br) {
          if (br.a) { stillUsed[br.a.nodeId] = true; }
          if (br.b) { stillUsed[br.b.nodeId] = true; }
        });
        (sf.slabs || []).forEach(function (sl) { (sl.nodeIds || []).forEach(function (id) { stillUsed[id] = true; }); });
        var safeNodes = sel.nodes.filter(function (id) { return !stillUsed[id]; });
        if (safeNodes.length) { count += deleteStdNodes(sf, safeNodes); }
      } else {
        count += deleteStdNodes(sf, sel.nodes);
      }
    }
    return count;
  }

  function remapStdNodeId(sf, oldId, newId) {
    if (!sf || !oldId || !newId || oldId === newId) { return; }
    (sf.columns || []).forEach(function (c) { if (c.nodeId === oldId) { c.nodeId = newId; } });
    (sf.beams || []).forEach(function (b) { if (b.a === oldId) { b.a = newId; } if (b.b === oldId) { b.b = newId; } });
    (sf.walls || []).forEach(function (w) { if (w.a === oldId) { w.a = newId; } if (w.b === oldId) { w.b = newId; } });
    (sf.braces || []).forEach(function (br) {
      if (br.a && br.a.nodeId === oldId) { br.a.nodeId = newId; }
      if (br.b && br.b.nodeId === oldId) { br.b.nodeId = newId; }
    });
    (sf.slabs || []).forEach(function (sl) {
      sl.nodeIds = (sl.nodeIds || []).map(function (id) { return id === oldId ? newId : id; });
    });
    // 清理退化杆件
    sf.beams = (sf.beams || []).filter(function (b) { return b.a !== b.b; });
    sf.walls = (sf.walls || []).filter(function (w) { return w.a !== w.b; });
  }

  function moveStdSelection(proj, sf, rawSel, dx, dy) {
    var sel = normSelObj(rawSel);
    dx = round6(num(dx, 0)); dy = round6(num(dy, 0));
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) { return false; }

    // 1) 移动辅助轴线
    if (sel.axes.length && proj && Array.isArray(proj.axisLines)) {
      var axSet = {}; sel.axes.forEach(function (id) { axSet[id] = true; });
      proj.axisLines.forEach(function (ax) {
        if (axSet[ax.id]) {
          ax.x1 = round6(ax.x1 + dx); ax.y1 = round6(ax.y1 + dy);
          ax.x2 = round6(ax.x2 + dx); ax.y2 = round6(ax.y2 + dy);
        }
      });
    }
    if (!sf) { return true; }

    var colSet = {}, bmSet = {}, wlSet = {}, brSet = {}, slSet = {}, ndSet = {};
    sel.cols.forEach(function (id) { colSet[id] = true; });
    sel.beams.forEach(function (id) { bmSet[id] = true; });
    sel.walls.forEach(function (id) { wlSet[id] = true; });
    sel.braces.forEach(function (id) { brSet[id] = true; });
    sel.slabs.forEach(function (id) { slSet[id] = true; });
    sel.nodes.forEach(function (id) { ndSet[id] = true; });

    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });

    // 统计哪些节点被“未选中构件”使用（若仅选构件而不直接选节点，不撕裂未选中构件）
    var usedByUnselected = {};
    (sf.columns || []).forEach(function (c) { if (!colSet[c.id]) { usedByUnselected[c.nodeId] = true; } });
    (sf.beams || []).forEach(function (b) { if (!bmSet[b.id]) { usedByUnselected[b.a] = true; usedByUnselected[b.b] = true; } });
    (sf.walls || []).forEach(function (w) { if (!wlSet[w.id]) { usedByUnselected[w.a] = true; usedByUnselected[w.b] = true; } });
    (sf.braces || []).forEach(function (br) {
      if (!brSet[br.id]) { if (br.a) { usedByUnselected[br.a.nodeId] = true; } if (br.b) { usedByUnselected[br.b.nodeId] = true; } }
    });
    (sf.slabs || []).forEach(function (sl) { if (!slSet[sl.id]) { (sl.nodeIds || []).forEach(function (id) { usedByUnselected[id] = true; }); } });

    var movedNodeIds = {};
    Object.keys(ndSet).forEach(function (id) { movedNodeIds[id] = true; });
    (sf.columns || []).forEach(function (c) { if (colSet[c.id]) { movedNodeIds[c.nodeId] = true; } });
    (sf.beams || []).forEach(function (b) { if (bmSet[b.id]) { movedNodeIds[b.a] = true; movedNodeIds[b.b] = true; } });
    (sf.walls || []).forEach(function (w) { if (wlSet[w.id]) { movedNodeIds[w.a] = true; movedNodeIds[w.b] = true; } });
    (sf.braces || []).forEach(function (br) {
      if (brSet[br.id]) { if (br.a) { movedNodeIds[br.a.nodeId] = true; } if (br.b) { movedNodeIds[br.b.nodeId] = true; } }
    });
    (sf.slabs || []).forEach(function (sl) { if (slSet[sl.id]) { (sl.nodeIds || []).forEach(function (id) { movedNodeIds[id] = true; }); } });

    var detachRemap = {}; // 原节点仍需留给未选中构件 -> 选中构件改连到新节点
    var inPlaceIds = [];
    Object.keys(movedNodeIds).forEach(function (nid) {
      var n = nMap[nid];
      if (!n) { return; }
      if (!ndSet[nid] && usedByUnselected[nid]) {
        var dup = findOrAddStdNode(sf, n.x + dx, n.y + dy, { dzTop: n.dzTop }, 1e-3);
        detachRemap[nid] = dup.id;
      } else {
        inPlaceIds.push(nid);
      }
    });

    // 先同步平移全部原地移动节点（避免按开间等距平移时与同批尚未移动的相邻节点发生误合并），再与静止节点查重合并
    var inPlaceSet = {};
    inPlaceIds.forEach(function (nid) {
      inPlaceSet[nid] = true;
      var n = nMap[nid];
      if (!n) { return; }
      n.x = round6(n.x + dx);
      n.y = round6(n.y + dy);
    });
    var mergedAway = [];
    var mergeMap = {};
    inPlaceIds.forEach(function (nid) {
      var n = nMap[nid];
      if (!n) { return; }
      var hit = null;
      for (var i = 0; i < sf.nodes.length; i++) {
        var o = sf.nodes[i];
        if (o.id !== nid && !inPlaceSet[o.id] && Math.hypot(o.x - n.x, o.y - n.y) <= 1e-3 && Math.abs(num(o.dzTop, 0) - num(n.dzTop, 0)) <= 1e-3) {
          hit = o; break;
        }
      }
      if (hit) {
        remapStdNodeId(sf, nid, hit.id);
        mergedAway.push(nid);
        mergeMap[nid] = hit.id;
      }
    });
    if (mergedAway.length) {
      var maSet = {}; mergedAway.forEach(function (id) { maSet[id] = true; });
      sf.nodes = sf.nodes.filter(function (n) { return !maSet[n.id]; });
      if (rawSel && Array.isArray(rawSel.nodes) && rawSel.nodes.length) {
        var nextN = [], seenN = {};
        rawSel.nodes.forEach(function (id) {
          var mapped = mergeMap[id] || id;
          if (!seenN[mapped]) { seenN[mapped] = true; nextN.push(mapped); }
        });
        rawSel.nodes = nextN;
      }
    }

    // 把被分离节点的选中构件指向新节点
    if (Object.keys(detachRemap).length) {
      var mId = function (id) { return detachRemap[id] || id; };
      (sf.columns || []).forEach(function (c) { if (colSet[c.id]) { c.nodeId = mId(c.nodeId); } });
      (sf.beams || []).forEach(function (b) { if (bmSet[b.id]) { b.a = mId(b.a); b.b = mId(b.b); } });
      (sf.walls || []).forEach(function (w) { if (wlSet[w.id]) { w.a = mId(w.a); w.b = mId(w.b); } });
      (sf.braces || []).forEach(function (br) {
        if (brSet[br.id]) {
          if (br.a) { br.a.nodeId = mId(br.a.nodeId); }
          if (br.b) { br.b.nodeId = mId(br.b.nodeId); }
        }
      });
      (sf.slabs || []).forEach(function (sl) { if (slSet[sl.id]) { sl.nodeIds = (sl.nodeIds || []).map(mId); } });
    }
    return true;
  }

  function copyStdSelection(proj, sf, rawSel, dx, dy, count) {
    var sel = normSelObj(rawSel);
    dx = round6(num(dx, 0)); dy = round6(num(dy, 0));
    count = Math.max(1, Math.min(50, parseInt(count, 10) || 1));
    var created = { axes: [], nodes: [], cols: [], beams: [], walls: [], braces: [], slabs: [] };
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) { return created; }

    var axOrig = (proj && proj.axisLines || []).filter(function (a) { return sel.axes.indexOf(a.id) >= 0; });
    var nMap = {};
    if (sf) { (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; }); }
    var ndOrig = sf ? (sf.nodes || []).filter(function (n) { return sel.nodes.indexOf(n.id) >= 0; }) : [];
    var colOrig = sf ? (sf.columns || []).filter(function (c) { return sel.cols.indexOf(c.id) >= 0; }) : [];
    var bmOrig = sf ? (sf.beams || []).filter(function (b) { return sel.beams.indexOf(b.id) >= 0; }) : [];
    var wlOrig = sf ? (sf.walls || []).filter(function (w) { return sel.walls.indexOf(w.id) >= 0; }) : [];
    var brOrig = sf ? (sf.braces || []).filter(function (br) { return sel.braces.indexOf(br.id) >= 0; }) : [];
    var slOrig = sf ? (sf.slabs || []).filter(function (sl) { return sel.slabs.indexOf(sl.id) >= 0; }) : [];

    for (var k = 1; k <= count; k++) {
      var ox = dx * k, oy = dy * k;
      axOrig.forEach(function (a) {
        var na = addAxisLine(proj, a.x1 + ox, a.y1 + oy, a.x2 + ox, a.y2 + oy);
        if (na) { created.axes.push(na.id); }
      });
      if (!sf) { continue; }
      var mapPt = function (origNid) {
        var on = nMap[origNid];
        if (!on) { return null; }
        return findOrAddStdNode(sf, on.x + ox, on.y + oy, { dzTop: on.dzTop }, 1e-3).id;
      };
      ndOrig.forEach(function (n) {
        var nn = findOrAddStdNode(sf, n.x + ox, n.y + oy, { dzTop: n.dzTop }, 1e-3);
        if (nn) { created.nodes.push(nn.id); }
      });
      colOrig.forEach(function (c) {
        var nid = mapPt(c.nodeId);
        if (!nid) { return; }
        var nc = addStdColumn(sf, nid, {
          dzBot: c.dzBot, dzTop: c.dzTop, eccX: c.eccX, eccY: c.eccY, angleDeg: c.angleDeg,
          mat: c.mat, sec: c.sec, rebar: c.rebar, stiffFactor: c.stiffFactor,
          releaseBot: c.releaseBot, releaseTop: c.releaseTop, loads: c.loads
        });
        if (nc) { created.cols.push(nc.id); }
      });
      bmOrig.forEach(function (b) {
        var na = mapPt(b.a), nb = mapPt(b.b);
        if (!na || !nb) { return; }
        var nbm = addStdBeam(sf, na, nb, {
          role: b.role, dzA: b.dzA, dzB: b.dzB, mat: b.mat, sec: b.sec, rebar: b.rebar,
          releaseA: b.releaseA, releaseB: b.releaseB, loads: b.loads
        });
        if (nbm) { created.beams.push(nbm.id); }
      });
      wlOrig.forEach(function (w) {
        var na = mapPt(w.a), nb = mapPt(w.b);
        if (!na || !nb) { return; }
        var nwl = addStdWall(sf, na, nb, {
          t: w.t, mat: w.mat, etype: w.etype, dzBot: w.dzBot, dzTop: w.dzTop,
          openings: w.openings, loads: w.loads
        });
        if (nwl) { created.walls.push(nwl.id); }
      });
      brOrig.forEach(function (br) {
        var na = br.a ? mapPt(br.a.nodeId) : null, nb = br.b ? mapPt(br.b.nodeId) : null;
        if (!na || !nb) { return; }
        var nbr = addStdBrace(sf,
          { nodeId: na, zEnd: br.a.zEnd, dz: br.a.dz },
          { nodeId: nb, zEnd: br.b.zEnd, dz: br.b.dz },
          { mat: br.mat, sec: br.sec, rebar: br.rebar, loads: br.loads }
        );
        if (nbr) { created.braces.push(nbr.id); }
      });
      slOrig.forEach(function (sl) {
        var nids = (sl.nodeIds || []).map(mapPt).filter(Boolean);
        if (nids.length < 3) { return; }
        var nsl = addStdSlab(sf, nids, { t: sl.t, mat: sl.mat, loadMode: sl.loadMode, diaphragm: sl.diaphragm, loads: sl.loads });
        if (nsl) { created.slabs.push(nsl.id); }
      });
    }
    return created;
  }

  function mirrorStdSelection(proj, sf, rawSel, p1, p2, keepSource) {
    var sel = normSelObj(rawSel);
    var created = { axes: [], nodes: [], cols: [], beams: [], walls: [], braces: [], slabs: [] };
    if (!p1 || !p2) { return created; }
    var lx = num(p2.x, 0) - num(p1.x, 0), ly = num(p2.y, 0) - num(p1.y, 0);
    var L2 = lx * lx + ly * ly;
    if (L2 < 1e-10) { return created; }
    function reflectPt(x, y) {
      var rx = x - p1.x, ry = y - p1.y;
      var t = (rx * lx + ry * ly) / L2;
      var px = p1.x + t * lx, py = p1.y + t * ly;
      return { x: round6(2 * px - x), y: round6(2 * py - y) };
    }
    var axOrig = (proj && proj.axisLines || []).filter(function (a) { return sel.axes.indexOf(a.id) >= 0; });
    axOrig.forEach(function (a) {
      var r1 = reflectPt(a.x1, a.y1), r2 = reflectPt(a.x2, a.y2);
      var na = addAxisLine(proj, r1.x, r1.y, r2.x, r2.y);
      if (na) { created.axes.push(na.id); }
    });
    if (sf) {
      var nMap = {};
      (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
      var mapPt = function (origNid) {
        var on = nMap[origNid];
        if (!on) { return null; }
        var rp = reflectPt(on.x, on.y);
        return findOrAddStdNode(sf, rp.x, rp.y, { dzTop: on.dzTop }, 1e-3).id;
      };
      (sf.nodes || []).filter(function (n) { return sel.nodes.indexOf(n.id) >= 0; }).forEach(function (n) {
        var rp = reflectPt(n.x, n.y);
        var nn = findOrAddStdNode(sf, rp.x, rp.y, { dzTop: n.dzTop }, 1e-3);
        if (nn) { created.nodes.push(nn.id); }
      });
      (sf.columns || []).filter(function (c) { return sel.cols.indexOf(c.id) >= 0; }).forEach(function (c) {
        var nid = mapPt(c.nodeId); if (!nid) { return; }
        var nc = addStdColumn(sf, nid, {
          dzBot: c.dzBot, dzTop: c.dzTop, eccX: c.eccX, eccY: c.eccY, angleDeg: c.angleDeg,
          mat: c.mat, sec: c.sec, rebar: c.rebar, stiffFactor: c.stiffFactor,
          releaseBot: c.releaseBot, releaseTop: c.releaseTop, loads: c.loads
        });
        if (nc) { created.cols.push(nc.id); }
      });
      (sf.beams || []).filter(function (b) { return sel.beams.indexOf(b.id) >= 0; }).forEach(function (b) {
        var na = mapPt(b.a), nb = mapPt(b.b); if (!na || !nb) { return; }
        var nbm = addStdBeam(sf, na, nb, {
          role: b.role, dzA: b.dzA, dzB: b.dzB, mat: b.mat, sec: b.sec, rebar: b.rebar,
          releaseA: b.releaseA, releaseB: b.releaseB, loads: b.loads
        });
        if (nbm) { created.beams.push(nbm.id); }
      });
      (sf.walls || []).filter(function (w) { return sel.walls.indexOf(w.id) >= 0; }).forEach(function (w) {
        var na = mapPt(w.a), nb = mapPt(w.b); if (!na || !nb) { return; }
        var nwl = addStdWall(sf, na, nb, {
          t: w.t, mat: w.mat, etype: w.etype, dzBot: w.dzBot, dzTop: w.dzTop,
          openings: w.openings, loads: w.loads
        });
        if (nwl) { created.walls.push(nwl.id); }
      });
      (sf.braces || []).filter(function (br) { return sel.braces.indexOf(br.id) >= 0; }).forEach(function (br) {
        var na = br.a ? mapPt(br.a.nodeId) : null, nb = br.b ? mapPt(br.b.nodeId) : null;
        if (!na || !nb) { return; }
        var nbr = addStdBrace(sf,
          { nodeId: na, zEnd: br.a.zEnd, dz: br.a.dz },
          { nodeId: nb, zEnd: br.b.zEnd, dz: br.b.dz },
          { mat: br.mat, sec: br.sec, rebar: br.rebar, loads: br.loads }
        );
        if (nbr) { created.braces.push(nbr.id); }
      });
      (sf.slabs || []).filter(function (sl) { return sel.slabs.indexOf(sl.id) >= 0; }).forEach(function (sl) {
        var nids = (sl.nodeIds || []).map(mapPt).filter(Boolean);
        if (nids.length < 3) { return; }
        var nsl = addStdSlab(sf, nids, { t: sl.t, mat: sl.mat, loadMode: sl.loadMode, diaphragm: sl.diaphragm, loads: sl.loads });
        if (nsl) { created.slabs.push(nsl.id); }
      });
    }
    if (keepSource === false) {
      deleteStdSelection(proj, sf, sel);
    }
    return created;
  }

  function renameStdFloor(proj, sfId, newName, newDefaultHeight) {
    var sf = stdFloorById(proj, sfId);
    if (!sf) { return false; }
    if (newName && String(newName).trim()) { sf.name = String(newName).trim(); }
    if (isFiniteNum(newDefaultHeight) && newDefaultHeight >= 0.5) { sf.defaultHeight = round6(newDefaultHeight); }
    return true;
  }

  function clearStdFloor(sf, keepNodes) {
    if (!sf) { return false; }
    sf.columns = [];
    sf.beams = [];
    sf.walls = [];
    sf.braces = [];
    sf.slabs = [];
    sf.nodeLoads = emptyNodeLoads();
    if (!keepNodes) { sf.nodes = []; }
    return true;
  }

  function resolveStoryRefCoord(proj, ref) {
    if (!ref || ref.kind !== "story") { return null; }
    var st = storyById(proj, ref.storyId);
    var sf = st ? stdFloorById(proj, st.stdFloorId) : null;
    if (!st || !sf) { return null; }
    var sn = (sf.nodes || []).filter(function (n) { return n.id === ref.stdNodeId; })[0];
    if (!sn) { return null; }
    var z0 = (ref.zEnd === "bot" ? st.baseElev : (st.topElev + num(sn.dzTop, 0))) + num(ref.dz, 0);
    return { x: sn.x, y: sn.y, z: round6(z0) };
  }

  function deleteStdFloor(proj, sfId, opts) {
    opts = opts || {};
    if (!proj || !Array.isArray(proj.stdFloors) || proj.stdFloors.length <= 1) {
      return { ok: false, reason: "至少需保留 1 个标准层。" };
    }
    var idx = -1;
    for (var i = 0; i < proj.stdFloors.length; i++) {
      if (proj.stdFloors[i].id === sfId) { idx = i; break; }
    }
    if (idx < 0) { return { ok: false, reason: "未找到目标标准层。" }; }

    computeStoryElevations(proj);
    var remainingSfs = proj.stdFloors.filter(function (s) { return s.id !== sfId; });
    var fallbackSfId = (opts.targetStdFloorId && remainingSfs.some(function (s) { return s.id === opts.targetStdFloorId; }))
      ? opts.targetStdFloorId : remainingSfs[0].id;

    var usingStories = (proj.storyAssembly || []).filter(function (st) { return st.stdFloorId === sfId; });
    var removedStoryIds = {};

    // 在删除/转移前，处理引用了受影响楼层节点的空间层 AnchorRef：
    // - 若改由目标标准层接管(reassign)且目标标准层在同 (x,y) 有节点，则自动重映射到目标标准层节点保持联动；
    // - 若连同删除自然层(removeStories)或目标标准层无同位节点，则平滑降级为固定坐标 space 节点（零丢失）。
    var willDropStories = (opts.mode === "removeStories") && usingStories.length < (proj.storyAssembly || []).length;
    var fallbackSf = stdFloorById(proj, fallbackSfId);
    var degradeStorySet = {};
    usingStories.forEach(function (st) { degradeStorySet[st.id] = true; });
    if (proj.spaceLayer) {
      var fixRef = function (ref) {
        if (!ref || ref.kind !== "story" || !degradeStorySet[ref.storyId]) { return ref; }
        var p3 = resolveStoryRefCoord(proj, ref);
        if (!p3) { return ref; }
        if (!willDropStories && fallbackSf) {
          var matchN = (fallbackSf.nodes || []).filter(function (n) {
            return Math.hypot(n.x - p3.x, n.y - p3.y) <= 1e-3;
          })[0];
          if (matchN) {
            return { kind: "story", storyId: ref.storyId, stdNodeId: matchN.id, zEnd: ref.zEnd || "top", dz: num(ref.dz, 0) };
          }
        }
        var spn = addSpaceNode(proj, p3.x, p3.y, p3.z, null, 1e-3);
        return { kind: "space", nodeId: spn.id };
      };
      (proj.spaceLayer.members || []).forEach(function (sm) {
        sm.aRef = fixRef(sm.aRef);
        sm.bRef = fixRef(sm.bRef);
      });
      (proj.spaceLayer.areas || []).forEach(function (sa) {
        sa.nodeRefs = (sa.nodeRefs || []).map(fixRef);
      });
    }

    if (willDropStories) {
      usingStories.forEach(function (st) { removedStoryIds[st.id] = true; });
      proj.storyAssembly = proj.storyAssembly.filter(function (st) { return !removedStoryIds[st.id]; });
    } else {
      // 改由 fallbackSfId 接管
      usingStories.forEach(function (st) {
        st.stdFloorId = fallbackSfId;
        st.exclusions = { columns: [], beams: [], walls: [], braces: [], slabs: [] };
      });
    }

    // 清理已删自然层对应的 nodeBcOverrides 与孤儿 Layer 3 覆写
    if (proj.nodeBcOverrides && Object.keys(removedStoryIds).length) {
      Object.keys(proj.nodeBcOverrides).forEach(function (k) {
        var parts = k.split(":");
        if (parts[0] === "story" && removedStoryIds[parts[1]]) { delete proj.nodeBcOverrides[k]; }
      });
    }

    proj.stdFloors.splice(idx, 1);
    cleanupOrphanStoryOverrides(proj);
    computeStoryElevations(proj);
    if (proj.activeViewTarget && proj.activeViewTarget.kind === "std" && proj.activeViewTarget.id === sfId) {
      proj.activeViewTarget.id = fallbackSfId;
    }
    if (!storyById(proj, proj.activeStoryId) && proj.storyAssembly.length) {
      proj.activeStoryId = proj.storyAssembly[0].id;
    }
    return { ok: true, fallbackStdFloorId: fallbackSfId, removedStories: Object.keys(removedStoryIds).length };
  }

  function updateSpaceNode(proj, spNodeId, patch) {
    if (!proj || !proj.spaceLayer || !patch) { return null; }
    var nd = (proj.spaceLayer.nodes || []).filter(function (n) { return n.id === spNodeId; })[0];
    if (!nd) { return null; }
    if (isFiniteNum(patch.x)) { nd.x = round6(patch.x); }
    if (isFiniteNum(patch.y)) { nd.y = round6(patch.y); }
    if (isFiniteNum(patch.z)) { nd.z = round6(patch.z); }
    if (patch.bc !== undefined) { nd.bc = normBC(patch.bc); }
    return nd;
  }

  function updateSpaceMember(proj, spMemberId, patch) {
    if (!proj || !proj.spaceLayer || !patch) { return null; }
    var sm = (proj.spaceLayer.members || []).filter(function (m) { return m.id === spMemberId; })[0];
    if (!sm) { return null; }
    if (patch.kind) { sm.kind = patch.kind; }
    if (patch.mat) { sm.mat = clone(patch.mat); }
    if (patch.sec) { sm.sec = clone(patch.sec); }
    return sm;
  }

  function deleteSpaceNode(proj, spNodeId) {
    if (!proj || !proj.spaceLayer) { return false; }
    var sl = proj.spaceLayer;
    var before = (sl.nodes || []).length;
    sl.nodes = (sl.nodes || []).filter(function (n) { return n.id !== spNodeId; });
    sl.members = (sl.members || []).filter(function (m) {
      return !(m.aRef && m.aRef.kind === "space" && m.aRef.nodeId === spNodeId) &&
             !(m.bRef && m.bRef.kind === "space" && m.bRef.nodeId === spNodeId);
    });
    sl.areas = (sl.areas || []).filter(function (a) {
      return !(a.nodeRefs || []).some(function (r) { return r && r.kind === "space" && r.nodeId === spNodeId; });
    });
    if (sl.nodeLoads) {
      CASE_IDS.forEach(function (cid) { if (sl.nodeLoads[cid]) { delete sl.nodeLoads[cid][spNodeId]; } });
    }
    if (proj.nodeBcOverrides) { delete proj.nodeBcOverrides["space:" + spNodeId]; }
    return sl.nodes.length < before;
  }

  function deleteSpaceMember(proj, spMemberId) {
    if (!proj || !proj.spaceLayer) { return false; }
    var sl = proj.spaceLayer;
    var before = (sl.members || []).length;
    sl.members = (sl.members || []).filter(function (m) { return m.id !== spMemberId; });
    return sl.members.length < before;
  }

  function deleteSpaceArea(proj, spAreaId) {
    if (!proj || !proj.spaceLayer) { return false; }
    var sl = proj.spaceLayer;
    var before = (sl.areas || []).length;
    sl.areas = (sl.areas || []).filter(function (a) { return a.id !== spAreaId; });
    return sl.areas.length < before;
  }

  function transformSpaceNodes(proj, spNodeIds, dx, dy, dz, isCopy, count) {
    if (!proj || !proj.spaceLayer || !spNodeIds || !spNodeIds.length) { return []; }
    dx = round6(num(dx, 0)); dy = round6(num(dy, 0)); dz = round6(num(dz, 0));
    var sl = proj.spaceLayer;
    var idSet = {}; spNodeIds.forEach(function (id) { idSet[id] = true; });
    if (!isCopy) {
      (sl.nodes || []).forEach(function (n) {
        if (idSet[n.id]) { n.x = round6(n.x + dx); n.y = round6(n.y + dy); n.z = round6(n.z + dz); }
      });
      return spNodeIds.slice();
    }
    count = Math.max(1, Math.min(20, parseInt(count, 10) || 1));
    var origNodes = (sl.nodes || []).filter(function (n) { return idSet[n.id]; });
    var origMems = (sl.members || []).filter(function (m) {
      return m.aRef && m.aRef.kind === "space" && idSet[m.aRef.nodeId] &&
             m.bRef && m.bRef.kind === "space" && idSet[m.bRef.nodeId];
    });
    var createdIds = [];
    for (var k = 1; k <= count; k++) {
      var remap = {};
      origNodes.forEach(function (n) {
        var nn = addSpaceNode(proj, n.x + dx * k, n.y + dy * k, n.z + dz * k, n.bc, 1e-3);
        remap[n.id] = nn.id;
        createdIds.push(nn.id);
      });
      origMems.forEach(function (m) {
        var na = remap[m.aRef.nodeId], nb = remap[m.bRef.nodeId];
        if (na && nb) {
          addSpaceMember(proj, { kind: "space", nodeId: na }, { kind: "space", nodeId: nb }, {
            kind: m.kind, mat: m.mat, sec: m.sec, rebar: m.rebar, loads: m.loads
          });
        }
      });
    }
    return createdIds;
  }

  function clearSpaceLayer(proj) {
    if (!proj) { return false; }
    var vis = proj.spaceLayer ? proj.spaceLayer.visible : true;
    proj.spaceLayer = createEmptySpaceLayer();
    proj.spaceLayer.visible = vis;
    if (proj.nodeBcOverrides) {
      Object.keys(proj.nodeBcOverrides).forEach(function (k) {
        if (k.indexOf("space:") === 0) { delete proj.nodeBcOverrides[k]; }
      });
    }
    return true;
  }

  function createDefaultProject(opts) {
    opts = opts || {};
    var xSpacings = Array.isArray(opts.xSpacings) && opts.xSpacings.length ? opts.xSpacings : [6, 6];
    var ySpacings = Array.isArray(opts.ySpacings) && opts.ySpacings.length ? opts.ySpacings : [6, 6];
    var nStories = Math.max(1, parseInt(opts.stories, 10) || 3);
    var h1 = num(opts.firstHeight, 4.2);
    var hTyp = num(opts.typicalHeight, 3.6);

    var proj = {
      ver: 1,
      activeViewTarget: { kind: "std", id: "SF1" },
      activeStoryId: "ST1",
      grids: [createGrid({ id: "G1", name: "主轴网", xSpacings: xSpacings, ySpacings: ySpacings })],
      axisLines: [],
      stdFloors: [],
      storyAssembly: [],
      spaceLayer: createEmptySpaceLayer(),
      autoSlabSelfWeight: opts.autoSlabSelfWeight === true,
      nodeBcOverrides: {},
      acknowledgedNotices: {}
    };

    var sf1 = addStdFloor(proj, {
      id: "SF1", name: "标准层1 · 首层", defaultHeight: h1, fromGrid: true,
      mat: opts.mat || DEFAULT_MAT_CONC, colSec: opts.colSec || DEFAULT_COL_SEC, beamSec: opts.beamSec || DEFAULT_BEAM_SEC,
      slabT: num(opts.slabT, 0.12), slabD: num(opts.slabD, -5.0), slabL: num(opts.slabL, -2.0),
      slabLoadMode: opts.slabLoadMode || "twoWay"
    });

    var sf2 = null;
    if (nStories >= 2) {
      sf2 = cloneStdFloor(proj, sf1.id, "标准层2 · 标准层");
      sf2.defaultHeight = hTyp;
    }

    for (var s = 1; s <= nStories; s++) {
      var useSf = (s === 1 || !sf2) ? sf1 : sf2;
      proj.storyAssembly.push({
        id: "ST" + s,
        storyNo: s,
        name: s + "F",
        stdFloorId: useSf.id,
        height: s === 1 ? h1 : hTyp,
        baseElev: 0,
        topElev: 0,
        manualBaseElev: false,
        isBasement: false,
        slabAssumption: opts.slabAssumption || "rigid",
        seismicGrade: "inherit",
        exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] }
      });
    }

    computeStoryElevations(proj);
    return proj;
  }

  /* ==================== 4. 楼板导荷算法（严格静力守恒） ==================== */

  // 生成一条边上 [0..L] 的梯形/三角形荷载段，并依据反向标志翻转到目标杆方向
  function emitTrapToBeam(bucket, mid, L, segs, reversed, slabId) {
    if (!bucket.memLoads[mid]) { bucket.memLoads[mid] = []; }
    segs.forEach(function (sg) {
      var c = reversed ? (L - sg.d) : sg.c;
      var d = reversed ? (L - sg.c) : sg.d;
      var q1 = reversed ? sg.q2 : sg.q1;
      var q2 = reversed ? sg.q1 : sg.q2;
      if (d - c <= 1e-6) { return; }
      if (Math.abs(q1) <= 1e-9 && Math.abs(q2) <= 1e-9) { return; }
      bucket.memLoads[mid].push({
        type: "trap",
        c: round6(Math.max(0, c)),
        d: round6(Math.min(L, d)),
        q1: round6(q1),
        q2: round6(q2),
        _fromSlab: slabId
      });
    });
  }

  function addNodeFz(bucket, nid, fz) {
    if (Math.abs(fz) <= 1e-9) { return; }
    var nl = bucket.nodeLoads[nid];
    if (!nl) { nl = bucket.nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 }; }
    nl.fz = round6((nl.fz || 0) + fz);
  }

  // 计算楼板单工况导荷：返回每个边分担的梯形段与总竖向荷载
  function computeSlabEdgeSegments(pts, qArea, loadMode) {
    var n = pts.length;
    var area = Math.abs(polySignedArea2D(pts));
    if (area <= 1e-9 || Math.abs(qArea) <= 1e-12) { return { area: area, totalF: 0, edges: [] }; }
    var totalF = qArea * area;
    var edges = [];
    var i;
    for (i = 0; i < n; i++) {
      var p1 = pts[i], p2 = pts[(i + 1) % n];
      var dx = p2.x - p1.x, dy = p2.y - p1.y;
      var L = Math.hypot(dx, dy);
      edges.push({ idx: i, L: L, dx: dx, dy: dy, segs: [], force: 0 });
    }

    if (loadMode === "oneWayX" || loadMode === "oneWayY") {
      // oneWayX：板跨沿 X，传给平行于 Y 的边；oneWayY：板跨沿 Y，传给平行于 X 的边
      var targetEdges = edges.filter(function (e) {
        if (e.L < 1e-6) { return false; }
        var isYEdge = Math.abs(e.dy) >= Math.abs(e.dx);
        return loadMode === "oneWayX" ? isYEdge : !isYEdge;
      });
      if (!targetEdges.length) { targetEdges = edges.filter(function (e) { return e.L >= 1e-6; }); }
      var sumL = targetEdges.reduce(function (s, e) { return s + e.L; }, 0);
      if (sumL > 1e-9) {
        var qEq = totalF / sumL;
        targetEdges.forEach(function (e) {
          e.segs.push({ c: 0, d: e.L, q1: qEq, q2: qEq });
          e.force = qEq * e.L;
        });
      }
      return { area: area, totalF: totalF, edges: edges };
    }

    // 默认 twoWay：矩形/近矩形按经典 45° 塑性铰线法；三角形按内切圆心分块
    if (n === 4) {
      var L0 = edges[0].L, L1 = edges[1].L, L2 = edges[2].L, L3 = edges[3].L;
      var avgA = 0.5 * (L0 + L2), avgB = 0.5 * (L1 + L3);
      var Ls = Math.min(avgA, avgB);
      var h = 0.5 * Ls;
      // 计算各边名义导荷面积，再按真实多边形面积做精确守恒修正系数 scale（矩形时 scale === 1.0）
      var rawTotal = 0;
      edges.forEach(function (e) {
        if (e.L <= 1e-6) { return; }
        if (e.L <= Ls + 1e-5) {
          // 短边：三角形，峰值 qMax = qArea * (e.L / 2)
          var peakS = qArea * 0.5 * e.L;
          e._raw = [
            { c: 0, d: 0.5 * e.L, q1: 0, q2: peakS },
            { c: 0.5 * e.L, d: e.L, q1: peakS, q2: 0 }
          ];
          e._rawF = 0.25 * qArea * e.L * e.L;
        } else {
          // 长边：梯形，坡段长 h = Ls / 2，峰值 qMax = qArea * h
          var peakL = qArea * h;
          e._raw = [
            { c: 0, d: h, q1: 0, q2: peakL },
            { c: h, d: e.L - h, q1: peakL, q2: peakL },
            { c: e.L - h, d: e.L, q1: peakL, q2: 0 }
          ];
          e._rawF = qArea * h * (e.L - h);
        }
        rawTotal += e._rawF;
      });
      var scale = Math.abs(rawTotal) > 1e-12 ? (totalF / rawTotal) : 1;
      edges.forEach(function (e) {
        if (!e._raw) { return; }
        e.segs = e._raw.map(function (sg) {
          return { c: sg.c, d: sg.d, q1: sg.q1 * scale, q2: sg.q2 * scale };
        });
        e.force = e._rawF * scale;
      });
      return { area: area, totalF: totalF, edges: edges };
    }

    // 三角形板：按内切圆半径 r = 2A / P，各边三角形荷载，峰值 2 * q * A / P 严格守恒
    var perim = edges.reduce(function (s, e) { return s + e.L; }, 0);
    if (perim > 1e-9) {
      var rIn = 2 * area / perim;
      var peak = qArea * rIn; // 面积 = 0.5 * L_i * rIn => 总力 = 0.5 * sum(L_i) * rIn * q = A * q
      edges.forEach(function (e) {
        if (e.L <= 1e-6) { return; }
        e.segs.push({ c: 0, d: 0.5 * e.L, q1: 0, q2: peak });
        e.segs.push({ c: 0.5 * e.L, d: e.L, q1: peak, q2: 0 });
        e.force = 0.5 * e.L * peak;
      });
    }
    return { area: area, totalF: totalF, edges: edges };
  }

  // 在楼板单边 p1->p2 上查找所有共线子梁（处理先建板后打断梁或次梁T接形成的分段梁）
  // beamEntries: [{ id/mid, ax, ay, az?, bx, by, bz?, L }]
  function findCollinearSubBeamsOnEdge(p1, p2, beamEntries, tolLine) {
    var dx = p2.x - p1.x, dy = p2.y - p1.y;
    var Le = Math.hypot(dx, dy);
    if (Le <= 1e-6) { return { Le: 0, matches: [], gaps: [] }; }
    var ux = dx / Le, uy = dy / Le;
    var tol = Math.max(1e-3, num(tolLine, 0.02));
    var hasZ = isFinite(p1.z) && isFinite(p2.z);
    var tolZ = Math.max(tol, 0.05);
    var raw = [];
    (beamEntries || []).forEach(function (bm) {
      var d1 = Math.abs((bm.ax - p1.x) * uy - (bm.ay - p1.y) * ux);
      var d2 = Math.abs((bm.bx - p1.x) * uy - (bm.by - p1.y) * ux);
      if (d1 > tol || d2 > tol) { return; }
      var sA = (bm.ax - p1.x) * ux + (bm.ay - p1.y) * uy;
      var sB = (bm.bx - p1.x) * ux + (bm.by - p1.y) * uy;
      var lo = Math.max(0, Math.min(sA, sB));
      var hi = Math.min(Le, Math.max(sA, sB));
      if (hi - lo <= 1e-4) { return; }
      if (hasZ && isFinite(bm.az) && isFinite(bm.bz)) {
        var zAExp = p1.z + (p2.z - p1.z) * (sA / Le);
        var zBExp = p1.z + (p2.z - p1.z) * (sB / Le);
        if (Math.abs(bm.az - zAExp) > tolZ || Math.abs(bm.bz - zBExp) > tolZ) { return; }
      }
      raw.push({ beam: bm, lo: lo, hi: hi, sA: sA, sB: sB });
    });
    raw.sort(function (u, v) { return (u.lo - v.lo) || (v.hi - u.hi); });
    // 去重/不重叠分配覆盖区间，并收集未覆盖间隙（保证 100% 静力守恒）
    var matches = [];
    var gaps = [];
    var cursor = 0;
    raw.forEach(function (item) {
      var effLo = Math.max(cursor, item.lo);
      var effHi = item.hi;
      if (effHi - effLo <= 1e-4) { return; }
      if (effLo - cursor > 1e-4) {
        gaps.push({ lo: cursor, hi: effLo });
      }
      matches.push({ beam: item.beam, lo: effLo, hi: effHi, sA: item.sA, sB: item.sB });
      cursor = effHi;
    });
    if (Le - cursor > 1e-4) {
      gaps.push({ lo: cursor, hi: Le });
    }
    return { Le: Le, matches: matches, gaps: gaps };
  }

  // 将板边局部 [0..Le] 上的荷载段裁剪并映射到某根共线子梁的局部 [0..beamL] 坐标上
  function clipEdgeSegmentsToBeam(segs, lo, hi, sA, sB, beamL) {
    var spanXY = Math.abs(sB - sA);
    if (spanXY <= 1e-9 || beamL <= 1e-9 || hi - lo <= 1e-6) { return []; }
    var rev = sB < sA;
    var slopeScale = spanXY / beamL; // 水平梁为 1.0；斜梁保证竖向总力守恒
    var out = [];
    (segs || []).forEach(function (sg) {
      var sc0 = Math.max(sg.c, lo);
      var sc1 = Math.min(sg.d, hi);
      if (sc1 - sc0 <= 1e-6) { return; }
      var denom = (sg.d - sg.c) || 1;
      var qAt0 = (sg.q1 + (sg.q2 - sg.q1) * (sc0 - sg.c) / denom) * slopeScale;
      var qAt1 = (sg.q1 + (sg.q2 - sg.q1) * (sc1 - sg.c) / denom) * slopeScale;
      var cLoc, dLoc, q1Loc, q2Loc;
      if (!rev) {
        cLoc = ((sc0 - sA) / spanXY) * beamL;
        dLoc = ((sc1 - sA) / spanXY) * beamL;
        q1Loc = qAt0;
        q2Loc = qAt1;
      } else {
        cLoc = ((sA - sc1) / spanXY) * beamL;
        dLoc = ((sA - sc0) / spanXY) * beamL;
        q1Loc = qAt1;
        q2Loc = qAt0;
      }
      if (dLoc - cLoc <= 1e-6) { return; }
      if (Math.abs(q1Loc) <= 1e-9 && Math.abs(q2Loc) <= 1e-9) { return; }
      out.push({
        c: round6(Math.max(0, cLoc)),
        d: round6(Math.min(beamL, dLoc)),
        q1: round6(q1Loc),
        q2: round6(q2Loc)
      });
    });
    return out;
  }

  // 计算板边荷载段在子区间 [g0, g1] 上的精确合力与合力矩（用于未覆盖间隙的静力等效节点分配）
  function integrateEdgeSegmentsInterval(segs, g0, g1) {
    var F = 0, M = 0;
    (segs || []).forEach(function (sg) {
      var a = Math.max(sg.c, g0), b = Math.min(sg.d, g1);
      if (b - a <= 1e-9) { return; }
      var denom = (sg.d - sg.c) || 1;
      var qa = sg.q1 + (sg.q2 - sg.q1) * (a - sg.c) / denom;
      var qb = sg.q1 + (sg.q2 - sg.q1) * (b - sg.c) / denom;
      var len = b - a;
      var fSeg = 0.5 * (qa + qb) * len;
      // 线性分布荷载在 [a, b] 上对原点 0 的一阶矩 ∫_a^b s * q(s) ds
      var mSeg = (len / 6) * (qa * (2 * a + b) + qb * (a + 2 * b));
      F += fSeg;
      M += mSeg;
    });
    return { force: F, moment: M };
  }

  // 计算标准层内每根梁的楼板导荷明细（与 compile 共用完全相同的导荷与共线子梁匹配算法）
  function computeStdFloorSlabTransfer(sf, opts) {
    var result = {};
    if (!sf) { return result; }
    var tol = Math.max(1e-3, num(opts && opts.tol, 0.02));
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var beamEntries = [];
    var edgeBeamMap = {};
    (sf.beams || []).forEach(function (bm) {
      var A = nMap[bm.a], B = nMap[bm.b];
      if (!A || !B) { return; }
      var L = Math.hypot(B.x - A.x, B.y - A.y);
      if (L <= 1e-6) { return; }
      var entry = { id: bm.id, aId: bm.a, bId: bm.b, ax: A.x, ay: A.y, bx: B.x, by: B.y, L: L };
      beamEntries.push(entry);
      var ek = (bm.a < bm.b) ? (bm.a + "|" + bm.b) : (bm.b + "|" + bm.a);
      edgeBeamMap[ek] = entry;
      result[bm.id] = {
        beamId: bm.id,
        L: round3(L),
        items: [],
        femShellSlabs: [],
        totalD: 0,
        peakD: 0,
        totalL: 0,
        peakL: 0,
        segsD: [],
        segsL: []
      };
    });

    function peakOfSegs(segs) {
      var pk = 0;
      (segs || []).forEach(function (sg) {
        if (Math.abs(sg.q1) > Math.abs(pk)) { pk = sg.q1; }
        if (Math.abs(sg.q2) > Math.abs(pk)) { pk = sg.q2; }
      });
      return pk;
    }
    function forceOfSegs(segs) {
      var f = 0;
      (segs || []).forEach(function (sg) { f += 0.5 * (sg.q1 + sg.q2) * (sg.d - sg.c); });
      return f;
    }
    function superposedPeak(segs) {
      if (!segs || !segs.length) { return 0; }
      var xs = [];
      segs.forEach(function (sg) { xs.push(sg.c, sg.d); });
      xs.sort(function (a, b) { return a - b; });
      var pk = 0;
      for (var i = 0; i < xs.length; i++) {
        var x = xs[i];
        if (i > 0 && Math.abs(x - xs[i - 1]) <= 1e-7) { continue; }
        // 同时检查左极限与右极限（处理分段不连续情况）
        var qL = 0, qR = 0;
        segs.forEach(function (sg) {
          var dd = (sg.d - sg.c) || 1;
          if (x >= sg.c - 1e-7 && x <= sg.d + 1e-7) {
            var qv = sg.q1 + (sg.q2 - sg.q1) * Math.max(0, Math.min(1, (x - sg.c) / dd));
            if (x > sg.c + 1e-7 || Math.abs(sg.d - sg.c) <= 1e-7) { qL += qv; }
            if (x < sg.d - 1e-7 || Math.abs(sg.d - sg.c) <= 1e-7) { qR += qv; }
          }
        });
        if (Math.abs(qL) > Math.abs(pk)) { pk = qL; }
        if (Math.abs(qR) > Math.abs(pk)) { pk = qR; }
      }
      return pk;
    }

    var autoSw = !!(opts && (opts.autoSlabSelfWeight === true || (opts.proj && opts.proj.autoSlabSelfWeight)));
    (sf.slabs || []).forEach(function (slab) {
      var pts = (slab.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var mode = slab.loadMode || "twoWay";
      var qDAdd = num(slab.loads && slab.loads.D, 0);
      var qDSw = autoSw ? slabSelfWeight(slab) : 0;
      var qD = round6(qDAdd + qDSw);
      var qL = num(slab.loads && slab.loads.L, 0);

      if (mode === "femShell") {
        // 记录相邻有限元壳板提示（不转化为梁线荷载）
        for (var fi = 0; fi < pts.length; fi++) {
          var fp1 = pts[fi], fp2 = pts[(fi + 1) % pts.length];
          var fek = (fp1.id < fp2.id) ? (fp1.id + "|" + fp2.id) : (fp2.id + "|" + fp1.id);
          var fbm = edgeBeamMap[fek];
          var matchedIds = [];
          if (fbm) { matchedIds.push(fbm.id); }
          else {
            var colF = findCollinearSubBeamsOnEdge(fp1, fp2, beamEntries, tol);
            colF.matches.forEach(function (mt) { matchedIds.push(mt.beam.id); });
          }
          matchedIds.forEach(function (bid) {
            if (result[bid] && result[bid].femShellSlabs.indexOf(slab.id) < 0) {
              result[bid].femShellSlabs.push(slab.id);
            }
          });
        }
        return;
      }

      var distD = Math.abs(qD) > 1e-12 ? computeSlabEdgeSegments(pts, qD, mode) : null;
      var distL = Math.abs(qL) > 1e-12 ? computeSlabEdgeSegments(pts, qL, mode) : null;

      for (var ei = 0; ei < pts.length; ei++) {
        var n1 = pts[ei], n2 = pts[(ei + 1) % pts.length];
        var segsEdgeD = (distD && distD.edges[ei]) ? distD.edges[ei].segs : [];
        var segsEdgeL = (distL && distL.edges[ei]) ? distL.edges[ei].segs : [];
        if (!segsEdgeD.length && !segsEdgeL.length) { continue; }
        var ek = (n1.id < n2.id) ? (n1.id + "|" + n2.id) : (n2.id + "|" + n1.id);
        var direct = edgeBeamMap[ek];
        var targets = [];
        if (direct) {
          var rev0 = (direct.aId === n2.id && direct.bId === n1.id);
          targets.push({ beam: direct, lo: 0, hi: direct.L, sA: rev0 ? direct.L : 0, sB: rev0 ? 0 : direct.L });
        } else {
          var colRes = findCollinearSubBeamsOnEdge(n1, n2, beamEntries, tol);
          targets = colRes.matches;
        }
        targets.forEach(function (tg) {
          var bInfo = result[tg.beam.id];
          if (!bInfo) { return; }
          var bSegsD = clipEdgeSegmentsToBeam(segsEdgeD, tg.lo, tg.hi, tg.sA, tg.sB, tg.beam.L);
          var bSegsL = clipEdgeSegmentsToBeam(segsEdgeL, tg.lo, tg.hi, tg.sA, tg.sB, tg.beam.L);
          if (!bSegsD.length && !bSegsL.length) { return; }
          var fD = forceOfSegs(bSegsD), pD = peakOfSegs(bSegsD);
          var fL = forceOfSegs(bSegsL), pL = peakOfSegs(bSegsL);
          bInfo.items.push({
            slabId: slab.id,
            mode: mode,
            qAreaD: qD,
            qAreaL: qL,
            peakD: round3(pD),
            totalD: round3(fD),
            peakL: round3(pL),
            totalL: round3(fL),
            segsD: bSegsD,
            segsL: bSegsL
          });
          bInfo.totalD = round3(bInfo.totalD + fD);
          bInfo.totalL = round3(bInfo.totalL + fL);
          bSegsD.forEach(function (sg) { bInfo.segsD.push(sg); });
          bSegsL.forEach(function (sg) { bInfo.segsL.push(sg); });
        });
      }
    });

    Object.keys(result).forEach(function (bid) {
      var info = result[bid];
      info.peakD = round3(superposedPeak(info.segsD));
      info.peakL = round3(superposedPeak(info.segsL));
    });
    return result;
  }

  /* ==================== 5. 正向编译器 FrameYJK.compile ==================== */

  function compile(rawProj, opts) {
    opts = opts || {};
    var proj = normalizeProject(rawProj);
    computeStoryElevations(proj);
    var tol = Math.max(1e-4, num(opts.tol, 1e-3));

    var nodes = [], members = [], areas = [];
    var nextNodeId = 1, nextMemberId = 1, nextAreaId = 1;
    var memMat = {}, memSec = {}, memRebar = {}, memStiff = {}, memDiv = {}, memDesignKind = {};
    var memReleases = {}, memEcc = {};
    var areaMat = {}, areaSec = {}, areaRebar = {}, areaDiv = {};
    var loadCaseStore = emptyStore();

    var compileMap = {
      nodes: {},
      nodeAliases: {},
      members: {},
      areas: {},
      slabs: {},
      splitNodes: {},
      excludedItems: [],
      storyDiaphragmIslands: {},
      lostSlabSupportEdges: [],
      nodeLoadOverrides: {},
      nodeBcOverrideIds: {},
      spaceAnchorDeps: [],
      storyNodes: {},
      spaceNodes: {}
    };
    var l3Ov = (proj.storyOverrides && typeof proj.storyOverrides === "object") ? proj.storyOverrides : { members: {}, slabs: {}, walls: {} };
    var l3MemOv = l3Ov.members || {};
    var l3SlabOv = l3Ov.slabs || {};
    var l3WallOv = l3Ov.walls || {};
    var nodeStoryMap = {};
    var memberStoryMap = {};
    var areaStoryMap = {};
    var storiesMeta = [];
    var diaphragms = [];
    var vertBotInfo = {};    // nodeId -> { storyId, storyNo, kind, itemId, legacyBC }
    var explicitSpaceBC = {}; // nodeId -> bc (from spaceLayer.nodes)

    // 空间哈希共节点器
    var buckets = {};
    var nodeById = {};
    function bKey(ix, iy, iz) { return ix + "," + iy + "," + iz; }
    function recordNodeAlias(nid, meta) {
      if (!meta) { return; }
      var ak = nodeOverrideKey(meta);
      if (!ak) { return; }
      if (!compileMap.nodeAliases[nid]) { compileMap.nodeAliases[nid] = []; }
      if (compileMap.nodeAliases[nid].indexOf(ak) < 0) {
        compileMap.nodeAliases[nid].push(ak);
      }
    }
    function findExistingNode(x, y, z) {
      var bx = Math.round(x / tol), by = Math.round(y / tol), bz = Math.round(z / tol);
      for (var dx = -1; dx <= 1; dx++) {
        for (var dy = -1; dy <= 1; dy++) {
          for (var dz = -1; dz <= 1; dz++) {
            var arr = buckets[bKey(bx + dx, by + dy, bz + dz)];
            if (!arr) { continue; }
            for (var i = 0; i < arr.length; i++) {
              var n = arr[i];
              if (Math.hypot(n.x - x, n.y - y, n.z - z) <= tol) { return n; }
            }
          }
        }
      }
      return null;
    }

    function getOrCreateNode(x, y, z, bc, meta) {
      x = round6(x); y = round6(y); z = round6(z);
      var ex = findExistingNode(x, y, z);
      if (ex) {
        if (hasAnyBC(bc)) { ex.bc = mergeBC(ex.bc, bc); }
        recordNodeAlias(ex.id, meta);
        return ex;
      }
      var nd = {
        id: nextNodeId++,
        x: x, y: y, z: z,
        bc: normBC(bc) || { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false }
      };
      nodes.push(nd);
      nodeById[nd.id] = nd;
      var k = bKey(Math.round(x / tol), Math.round(y / tol), Math.round(z / tol));
      if (!buckets[k]) { buckets[k] = []; }
      buckets[k].push(nd);
      if (meta) {
        compileMap.nodes[nd.id] = meta;
        recordNodeAlias(nd.id, meta);
      }
      return nd;
    }

    function addCompiledMember(aId, bId, type, designKind, mat, sec, rebar, stiff, loadsByCase, meta, storyInfo) {
      if (aId === bId) { return null; }
      var A = nodeById[aId], B = nodeById[bId];
      if (!A || !B) { return null; }
      var L = Math.hypot(B.x - A.x, B.y - A.y, B.z - A.z);
      if (L < 1e-6) { return null; }
      var mid = nextMemberId++;
      var m = { id: mid, a: aId, b: bId, type: type || "user", L: round6(L) };
      members.push(m);
      memMat[mid] = clone(mat || DEFAULT_MAT_CONC);
      memSec[mid] = clone(sec || (type === "col" ? DEFAULT_COL_SEC : DEFAULT_BEAM_SEC));
      if (rebar) { memRebar[mid] = clone(rebar); }
      else if (isConcLabel(memMat[mid].label)) { memRebar[mid] = clone(DEFAULT_REBAR); }
      if (stiff) { memStiff[mid] = clone(stiff); }
      if (designKind) { memDesignKind[mid] = designKind; }
      if (loadsByCase && typeof loadsByCase === "object") {
        CASE_IDS.forEach(function (cid) {
          var arr = loadsByCase[cid];
          if (Array.isArray(arr) && arr.length) {
            loadCaseStore[cid].memLoads[mid] = clone(arr);
          }
        });
      }
      if (meta) { compileMap.members[mid] = meta; }
      if (storyInfo) { memberStoryMap[mid] = storyInfo; }
      return m;
    }

    function addCompiledArea(nodeIds, etype, mat, sec, rebar, loadsByCase, meta, storyInfo) {
      if (!Array.isArray(nodeIds) || nodeIds.length < 3) { return null; }
      var aid = nextAreaId++;
      var a = { id: aid, nodes: nodeIds.slice(), etype: etype || "shell" };
      areas.push(a);
      areaMat[aid] = clone(mat || DEFAULT_MAT_CONC);
      areaSec[aid] = clone(sec || { kind: "shell-thin", t: 0.2 });
      if (rebar) { areaRebar[aid] = clone(rebar); }
      else if (isConcLabel(areaMat[aid].label)) { areaRebar[aid] = clone(DEFAULT_REBAR); }
      if (loadsByCase && typeof loadsByCase === "object") {
        CASE_IDS.forEach(function (cid) {
          var ld = loadsByCase[cid];
          if (ld && (Math.abs(ld.qx || 0) > 1e-12 || Math.abs(ld.qy || 0) > 1e-12 || Math.abs(ld.qz || 0) > 1e-12)) {
            loadCaseStore[cid].areaLoads[aid] = clone(ld);
          }
        });
      }
      if (meta) { compileMap.areas[aid] = meta; }
      if (storyInfo) { areaStoryMap[aid] = storyInfo; }
      return a;
    }

    var minBaseElev = proj.storyAssembly.length ? proj.storyAssembly[0].baseElev : 0;
    var totalSlabLoadD = 0, totalSlabLoadL = 0, totalSlabSwD = 0;

    // =========================================================================
    // LAYER 1 · 标准层语义实例展开（纯粗雕：仅展开自然层节点骨架与语义实例，零派生计算）
    // =========================================================================
    var storyCtxs = [];
    proj.storyAssembly.forEach(function (st, stIdx) {
      var sf = stdFloorById(proj, st.stdFloorId);
      if (!sf) { return; }

      var stdNodeMap = {};
      sf.nodes.forEach(function (n) { stdNodeMap[n.id] = n; });

      var topIds = {}, botIds = {};
      compileMap.storyNodes[st.id] = { top: topIds, bot: botIds };

      var storyNodeSet = {};
      var ctxS = {
        st: st, stIdx: stIdx, sf: sf, stdNodeMap: stdNodeMap,
        topIds: topIds, botIds: botIds, storyNodeSet: storyNodeSet,
        storyMemberIds: [], storyAreaIds: [],
        cols: [], beams: [], walls: [], braces: [], slabs: [],
        ensureTopNode: null, ensureBotNode: null
      };

      ctxS.ensureTopNode = function (stdNodeId, dzExtra) {
        var sn = stdNodeMap[stdNodeId];
        if (!sn) { return null; }
        var dz = num(sn.dzTop, 0) + num(dzExtra, 0);
        if (Math.abs(num(dzExtra, 0)) <= 1e-9 && topIds[stdNodeId]) {
          return nodeById[topIds[stdNodeId]];
        }
        var nd = getOrCreateNode(sn.x, sn.y, st.topElev + dz, sn.bc, {
          source: "story", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, stdNodeId: stdNodeId, zEnd: "top"
        });
        if (Math.abs(num(dzExtra, 0)) <= 1e-9) { topIds[stdNodeId] = nd.id; }
        storyNodeSet[nd.id] = true;
        if (!nodeStoryMap[nd.id]) {
          nodeStoryMap[nd.id] = { storyNo: st.storyNo, storyId: st.id, isSpace: false };
        }
        return nd;
      };

      ctxS.ensureBotNode = function (stdNodeId, dzExtra, defaultGroundFix, overrideBC) {
        var sn = stdNodeMap[stdNodeId];
        if (!sn) { return null; }
        var zBot = st.baseElev + num(dzExtra, 0);
        var isGround = (stIdx === 0 || Math.abs(zBot - minBaseElev) <= tol);
        var legacyBC = (stIdx === 0 && hasAnyBC(overrideBC)) ? normBC(overrideBC) : null;
        var metaBot = {
          source: isGround ? "storyBase" : "story", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, stdNodeId: stdNodeId, zEnd: "bot"
        };
        var nd;
        if (Math.abs(num(dzExtra, 0)) <= 1e-9 && botIds[stdNodeId]) {
          nd = nodeById[botIds[stdNodeId]];
          recordNodeAlias(nd.id, metaBot);
        } else {
          nd = getOrCreateNode(sn.x, sn.y, zBot, null, metaBot);
          if (Math.abs(num(dzExtra, 0)) <= 1e-9) { botIds[stdNodeId] = nd.id; }
          if (!nodeStoryMap[nd.id]) {
            nodeStoryMap[nd.id] = { storyNo: isGround ? 0 : st.storyNo - 1, storyId: st.id, isSpace: false };
          }
        }
        if (defaultGroundFix) {
          if (!vertBotInfo[nd.id]) {
            vertBotInfo[nd.id] = { storyId: st.id, storyNo: st.storyNo, kind: "col", legacyBC: legacyBC };
          } else if (legacyBC && !vertBotInfo[nd.id].legacyBC) {
            vertBotInfo[nd.id].legacyBC = legacyBC;
          }
        }
        return nd;
      };

      // (a) 仅展开本自然层标准层顶标高节点骨架（供 Layer 2 空间层 AnchorRef 确定性锚定）
      sf.nodes.forEach(function (sn) { ctxS.ensureTopNode(sn.id, 0); });

      // (b) 展开原始自然层语义实例（柱/梁/墙/撑/板，暂不执行排除、覆写、墙洞拆分或 45° 导荷）
      (sf.columns || []).forEach(function (col) {
        ctxS.cols.push({
          raw: col, excluded: false,
          mat: col.mat, sec: col.sec, rebar: col.rebar, stiffFactor: col.stiffFactor,
          releaseA: !!col.releaseBot, releaseB: !!col.releaseTop,
          ecc: (Math.abs(num(col.eccX, 0)) > 1e-6 || Math.abs(num(col.eccY, 0)) > 1e-6)
            ? { dxA: num(col.eccX, 0), dyA: num(col.eccY, 0), dzA: 0, dxB: num(col.eccX, 0), dyB: num(col.eccY, 0), dzB: 0 }
            : null,
          loads: clone(col.loads || emptyCaseLoads()),
          l3Override: null
        });
      });
      (sf.beams || []).forEach(function (bm) {
        ctxS.beams.push({
          raw: bm, excluded: false,
          mat: bm.mat, sec: bm.sec, rebar: bm.rebar, stiffFactor: null,
          role: bm.role || "main",
          releaseA: !!bm.releaseA, releaseB: !!bm.releaseB,
          ecc: bm.ecc ? clone(bm.ecc) : null,
          loads: clone(bm.loads || emptyCaseLoads()),
          l3Override: null
        });
      });
      (sf.walls || []).forEach(function (wl) {
        ctxS.walls.push({
          raw: wl, excluded: false,
          mat: wl.mat, t: num(wl.t, 0.25), loads: wl.loads ? clone(wl.loads) : null,
          l3Override: null
        });
      });
      (sf.braces || []).forEach(function (br) {
        ctxS.braces.push({
          raw: br, excluded: false,
          mat: br.mat, sec: br.sec, rebar: br.rebar, stiffFactor: null,
          releaseA: false, releaseB: false,
          loads: clone(br.loads || emptyCaseLoads()),
          l3Override: null
        });
      });
      (sf.slabs || []).forEach(function (slab) {
        ctxS.slabs.push({
          raw: slab, excluded: false,
          t: num(slab.t, 0.12), mat: slab.mat || DEFAULT_MAT_CONC,
          loadMode: slab.loadMode || "twoWay",
          loads: clone(slab.loads || {}),
          l3Override: null
        });
      });

      storyCtxs.push(ctxS);
    });

    // =========================================================================
    // LAYER 2 · 空间层几何补充（纯增量叠加：仅添加空间节点/杆件/面与空间荷载，不修改 L1）
    // =========================================================================
    var spaceNodeIds = [];
    var spaceMemberIds = [];
    var spaceAreaIds = [];
    var sl = proj.spaceLayer || createEmptySpaceLayer();

    if (sl.visible !== false) {
      var spNodeLookup = {};
      (sl.nodes || []).forEach(function (sn) {
        spNodeLookup[sn.id] = sn;
        var sx = sn.x, sy = sn.y, sz = sn.z;
        if (sn.anchor && sn.anchor.storyId && sn.anchor.stdNodeId) {
          var anc = sn.anchor;
          compileMap.spaceAnchorDeps.push({
            ownerKind: "spaceNode", ownerId: sn.id,
            storyId: anc.storyId, stdNodeId: anc.stdNodeId, zEnd: anc.zEnd === "bot" ? "bot" : "top",
            dx: num(anc.dx, 0), dy: num(anc.dy, 0), dz: num(anc.dz, 0)
          });
          var stMapA = compileMap.storyNodes[anc.storyId];
          var zEndA = anc.zEnd === "bot" ? "bot" : "top";
          var baseNd = (stMapA && stMapA[zEndA] && stMapA[zEndA][anc.stdNodeId]) ? nodeById[stMapA[zEndA][anc.stdNodeId]] : null;
          if (baseNd) {
            sx = round6(baseNd.x + num(anc.dx, 0));
            sy = round6(baseNd.y + num(anc.dy, 0));
            sz = round6(baseNd.z + num(anc.dz, 0));
          } else {
            var stA = storyById(proj, anc.storyId);
            var sfA = stA ? stdFloorById(proj, stA.stdFloorId) : null;
            var sNdA = sfA ? (sfA.nodes || []).filter(function (x) { return x.id === anc.stdNodeId; })[0] : null;
            if (stA && sNdA) {
              sx = round6(sNdA.x + num(anc.dx, 0));
              sy = round6(sNdA.y + num(anc.dy, 0));
              sz = round6((zEndA === "bot" ? stA.baseElev : (stA.topElev + num(sNdA.dzTop, 0))) + num(anc.dz, 0));
            }
          }
          sn.x = sx; sn.y = sy; sn.z = sz;
        }
        var nd = getOrCreateNode(sx, sy, sz, sn.bc, {
          source: "space", spaceNodeId: sn.id, anchor: sn.anchor ? clone(sn.anchor) : undefined
        });
        compileMap.spaceNodes[sn.id] = nd.id;
        if (!nodeStoryMap[nd.id]) {
          nodeStoryMap[nd.id] = { storyNo: 0, storyId: null, isSpace: true };
          spaceNodeIds.push(nd.id);
        }
      });

      function resolveRef(ref, ownerKind, ownerId) {
        if (!ref || typeof ref !== "object") { return null; }
        if (ref.kind === "space") {
          if (compileMap.spaceNodes[ref.nodeId]) { return nodeById[compileMap.spaceNodes[ref.nodeId]]; }
          var sn = spNodeLookup[ref.nodeId];
          if (!sn) { return null; }
          var nd = getOrCreateNode(sn.x, sn.y, sn.z, sn.bc, { source: "space", spaceNodeId: sn.id });
          compileMap.spaceNodes[sn.id] = nd.id;
          return nd;
        }
        if (ref.kind === "story") {
          if (ownerKind && ownerId) {
            compileMap.spaceAnchorDeps.push({
              ownerKind: ownerKind, ownerId: ownerId,
              storyId: ref.storyId, stdNodeId: ref.stdNodeId,
              zEnd: (ref.zEnd === "bot" || ref.zEnd === "bottom") ? "bot" : "top",
              zRatio: isFiniteNum(ref.zRatio) ? Number(ref.zRatio) : null,
              dz: num(ref.dz, 0)
            });
          }
          var stMap = compileMap.storyNodes[ref.storyId];
          var zEnd = (ref.zEnd === "bot" || ref.zEnd === "bottom") ? "bot" : "top";
          var dz = num(ref.dz, 0);
          var stR = storyById(proj, ref.storyId);
          if (isFiniteNum(ref.zRatio) && stR) {
            var sfR = stdFloorById(proj, stR.stdFloorId);
            var sNdR = sfR ? (sfR.nodes || []).filter(function (x) { return x.id === ref.stdNodeId; })[0] : null;
            var refBot = stMap && stMap.bot && stMap.bot[ref.stdNodeId] ? nodeById[stMap.bot[ref.stdNodeId]] : null;
            var refTop = stMap && stMap.top && stMap.top[ref.stdNodeId] ? nodeById[stMap.top[ref.stdNodeId]] : null;
            var rr = Math.max(0, Math.min(1, Number(ref.zRatio)));
            if (refBot && refTop) {
              return getOrCreateNode(
                refBot.x + (refTop.x - refBot.x) * rr,
                refBot.y + (refTop.y - refBot.y) * rr,
                refBot.z + (refTop.z - refBot.z) * rr + dz,
                null,
                { source: "space", anchor: clone(ref) }
              );
            } else if (sNdR) {
              return getOrCreateNode(
                sNdR.x, sNdR.y,
                stR.baseElev + (stR.topElev + num(sNdR.dzTop, 0) - stR.baseElev) * rr + dz,
                null,
                { source: "space", anchor: clone(ref) }
              );
            }
          }
          if (stMap && stMap[zEnd] && stMap[zEnd][ref.stdNodeId]) {
            var baseNode = nodeById[stMap[zEnd][ref.stdNodeId]];
            if (Math.abs(dz) <= 1e-6) { return baseNode; }
            return getOrCreateNode(baseNode.x, baseNode.y, baseNode.z + dz, null, {
              source: "space", anchor: clone(ref)
            });
          }
          var st = storyById(proj, ref.storyId);
          var sf = st ? stdFloorById(proj, st.stdFloorId) : null;
          if (st && sf) {
            var sNode = sf.nodes.filter(function (x) { return x.id === ref.stdNodeId; })[0];
            if (sNode) {
              var z0 = (zEnd === "bot" ? st.baseElev : (st.topElev + num(sNode.dzTop, 0))) + dz;
              return getOrCreateNode(sNode.x, sNode.y, z0, sNode.bc, { source: "space", anchor: clone(ref) });
            }
          }
        }
        return null;
      }

      (sl.members || []).forEach(function (sm) {
        var nA = resolveRef(sm.aRef, "spaceMember", sm.id);
        var nB = resolveRef(sm.bRef, "spaceMember", sm.id);
        if (!nA || !nB) { return; }
        var kind = sm.kind || "brace";
        var mType = kind === "col" ? "col" : (kind === "beam" ? "beam" : "user");
        var m = addCompiledMember(
          nA.id, nB.id, mType, kind,
          sm.mat, sm.sec, sm.rebar, null, sm.loads,
          { source: "space", spaceMemberId: sm.id },
          { storyNo: 0, storyId: null, isSpace: true, kind: kind }
        );
        if (m) {
          if (sm.releaseA || sm.releaseB) {
            memReleases[m.id] = { startM: !!sm.releaseA, endM: !!sm.releaseB };
          }
          spaceMemberIds.push(m.id);
        }
      });

      (sl.areas || []).forEach(function (sa) {
        var cNodes = (sa.nodeRefs || []).map(function (r) { return resolveRef(r, "spaceArea", sa.id); }).filter(Boolean);
        if (cNodes.length < 3) { return; }
        if (sa.etype === "skin") {
          var p0 = cNodes[0], p1 = cNodes[1], p2 = cNodes[2];
          var v1 = [p1.x - p0.x, p1.y - p0.y, p1.z - p0.z];
          var v2 = [p2.x - p0.x, p2.y - p0.y, p2.z - p0.z];
          var cx = v1[1] * v2[2] - v1[2] * v2[1];
          var cy = v1[2] * v2[0] - v1[0] * v2[2];
          var cz = v1[0] * v2[1] - v1[1] * v2[0];
          var area3 = 0.5 * Math.hypot(cx, cy, cz);
          if (cNodes.length >= 4) {
            var p3 = cNodes[3];
            var u1 = [p2.x - p0.x, p2.y - p0.y, p2.z - p0.z];
            var u2 = [p3.x - p0.x, p3.y - p0.y, p3.z - p0.z];
            area3 += 0.5 * Math.hypot(u1[1] * u2[2] - u1[2] * u2[1], u1[2] * u2[0] - u1[0] * u2[2], u1[0] * u2[1] - u1[1] * u2[0]);
          }
          CASE_IDS.forEach(function (cid) {
            var ld = sa.loads && sa.loads[cid];
            if (!ld) { return; }
            var fx = num(ld.qx, 0) * area3 / cNodes.length;
            var fy = num(ld.qy, 0) * area3 / cNodes.length;
            var fz = num(ld.qz, 0) * area3 / cNodes.length;
            cNodes.forEach(function (cn) {
              var dst = loadCaseStore[cid].nodeLoads[cn.id] || (loadCaseStore[cid].nodeLoads[cn.id] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
              dst.fx = round6((dst.fx || 0) + fx);
              dst.fy = round6((dst.fy || 0) + fy);
              dst.fz = round6((dst.fz || 0) + fz);
            });
          });
          return;
        }
        var a = addCompiledArea(
          cNodes.map(function (cn) { return cn.id; }), sa.etype || "shell",
          sa.mat, sa.sec, sa.rebar, sa.loads,
          { source: "space", spaceAreaId: sa.id },
          { storyNo: 0, storyId: null, isSpace: true, kind: "spaceArea" }
        );
        if (a) {
          if (sa.loadMode) { a.loadMode = sa.loadMode; }
          spaceAreaIds.push(a.id);
        }
      });

      CASE_IDS.forEach(function (cid) {
        var nls = (sl.nodeLoads && sl.nodeLoads[cid]) || {};
        Object.keys(nls).forEach(function (spNid) {
          var nl = nls[spNid];
          var nid = compileMap.spaceNodes[spNid];
          if (!nl || !nid) { return; }
          var dst = loadCaseStore[cid].nodeLoads[nid] || (loadCaseStore[cid].nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          ["fx", "fy", "fz", "mx", "my", "mz"].forEach(function (k) {
            dst[k] = round6((dst[k] || 0) + num(nl[k], 0));
          });
        });
      });
    }

    // =========================================================================
    // LAYER 3 · 原层实例局部稀疏覆写与排除（纯补丁：不修改几何拓扑、不触碰 Layer 2、在一切派生前完成）
    // =========================================================================
    var l3LoadOv = (proj.storyLoadOverrides && typeof proj.storyLoadOverrides === "object") ? proj.storyLoadOverrides : { memberLoads: {}, nodeLoads: {} };
    var l3MemLoadOv = l3LoadOv.memberLoads || {};
    var l3NodeLoadOv = l3LoadOv.nodeLoads || {};

    function applyL3MemberPatch(rec, st, sf, itemId) {
      var key = st.id + ":" + itemId;
      var mOv = l3MemOv[key] || null;
      var lOv = l3MemLoadOv[key] || null;
      var modelFields = [];
      var loadFields = [];
      if (mOv) {
        if (mOv.mat) { rec.mat = mOv.mat; modelFields.push("mat"); }
        if (mOv.sec) { rec.sec = mOv.sec; modelFields.push("sec"); }
        if (mOv.rebar) { rec.rebar = mOv.rebar; modelFields.push("rebar"); }
        if (mOv.stiffFactor) { rec.stiffFactor = mOv.stiffFactor; modelFields.push("stiffFactor"); }
        if (mOv.role) { rec.role = mOv.role; modelFields.push("role"); }
        if (mOv.releaseA !== undefined) { rec.releaseA = !!mOv.releaseA; modelFields.push("releaseA"); }
        if (mOv.releaseB !== undefined) { rec.releaseB = !!mOv.releaseB; modelFields.push("releaseB"); }
        if (mOv.ecc !== undefined) { rec.ecc = mOv.ecc ? clone(mOv.ecc) : null; modelFields.push("ecc"); }
      }
      if (lOv && typeof lOv === "object") {
        CASE_IDS.forEach(function (cid) {
          var spec = lOv[cid];
          if (!spec || !Array.isArray(spec.loads)) { return; }
          if (spec.mode === "replace") {
            rec.loads[cid] = clone(spec.loads);
            if (loadFields.indexOf("loads") < 0) { loadFields.push("loads"); }
          } else if (spec.loads.length) {
            rec.loads[cid] = (rec.loads[cid] || []).concat(clone(spec.loads));
            if (loadFields.indexOf("loads") < 0) { loadFields.push("loads"); }
          }
        });
      }
      var allFields = modelFields.concat(loadFields);
      if (allFields.length) {
        rec.l3Override = {
          fields: allFields,
          modelFields: modelFields,
          loadFields: loadFields,
          hasModelOverride: modelFields.length > 0,
          hasLoadOverride: loadFields.length > 0
        };
      }
    }

    storyCtxs.forEach(function (ctxS) {
      var st = ctxS.st, sf = ctxS.sf, snMap = ctxS.stdNodeMap;
      var excl = st.exclusions || {};
      var isExcl = function (kind, id) { return Array.isArray(excl[kind]) && excl[kind].indexOf(id) >= 0; };

      // 柱 L3 排除 + 属性/荷载覆写
      ctxS.cols.forEach(function (rec) {
        if (isExcl("columns", rec.raw.id)) {
          rec.excluded = true;
          var sn = snMap[rec.raw.nodeId];
          if (sn) {
            compileMap.excludedItems.push({
              storyId: st.id, storyNo: st.storyNo, storyName: st.name, stdFloorId: sf.id,
              category: "columns", itemId: rec.raw.id, stdNodeIds: [rec.raw.nodeId],
              pts3: [[sn.x, sn.y, st.baseElev + num(rec.raw.dzBot, 0)], [sn.x, sn.y, st.topElev + num(sn.dzTop, 0) + num(rec.raw.dzTop, 0)]]
            });
          }
          return;
        }
        applyL3MemberPatch(rec, st, sf, rec.raw.id);
      });

      // 梁 L3 排除 + 属性/荷载覆写
      ctxS.beams.forEach(function (rec) {
        if (isExcl("beams", rec.raw.id)) {
          rec.excluded = true;
          var snA = snMap[rec.raw.a], snB = snMap[rec.raw.b];
          if (snA && snB) {
            compileMap.excludedItems.push({
              storyId: st.id, storyNo: st.storyNo, storyName: st.name, stdFloorId: sf.id,
              category: "beams", itemId: rec.raw.id, stdNodeIds: [rec.raw.a, rec.raw.b],
              pts3: [[snA.x, snA.y, st.topElev + num(snA.dzTop, 0) + num(rec.raw.dzA, 0)], [snB.x, snB.y, st.topElev + num(snB.dzTop, 0) + num(rec.raw.dzB, 0)]]
            });
          }
          return;
        }
        applyL3MemberPatch(rec, st, sf, rec.raw.id);
      });

      // 剪力墙 L3 排除 + 厚度/材质/荷载覆写
      ctxS.walls.forEach(function (rec) {
        if (isExcl("walls", rec.raw.id)) {
          rec.excluded = true;
          var snA = snMap[rec.raw.a], snB = snMap[rec.raw.b];
          if (snA && snB) {
            var zB = st.baseElev + num(rec.raw.dzBot, 0), zT = st.topElev + num(rec.raw.dzTop, 0);
            compileMap.excludedItems.push({
              storyId: st.id, storyNo: st.storyNo, storyName: st.name, stdFloorId: sf.id,
              category: "walls", itemId: rec.raw.id, stdNodeIds: [rec.raw.a, rec.raw.b],
              pts3: [[snA.x, snA.y, zB], [snB.x, snB.y, zB], [snB.x, snB.y, zT], [snA.x, snA.y, zT]]
            });
          }
          return;
        }
        var wOv = l3WallOv[st.id + ":" + rec.raw.id] || null;
        if (wOv) {
          var wMF = [], wLF = [];
          if (wOv.mat) { rec.mat = wOv.mat; wMF.push("mat"); }
          if (isFiniteNum(wOv.t)) { rec.t = Math.max(0.08, Number(wOv.t)); wMF.push("t"); }
          if (wOv.loads) { rec.loads = clone(wOv.loads); wLF.push("loads"); }
          var wAll = wMF.concat(wLF);
          if (wAll.length) {
            rec.l3Override = {
              fields: wAll, modelFields: wMF, loadFields: wLF,
              hasModelOverride: wMF.length > 0, hasLoadOverride: wLF.length > 0
            };
          }
        }
      });

      // 层内斜撑 L3 排除 + 属性/荷载覆写
      ctxS.braces.forEach(function (rec) {
        if (isExcl("braces", rec.raw.id)) {
          rec.excluded = true;
          var snA = snMap[rec.raw.a.nodeId], snB = snMap[rec.raw.b.nodeId];
          if (snA && snB) {
            var zA = (rec.raw.a.zEnd === "bot" ? st.baseElev : st.topElev) + num(rec.raw.a.dz, 0);
            var zB = (rec.raw.b.zEnd === "bot" ? st.baseElev : st.topElev) + num(rec.raw.b.dz, 0);
            compileMap.excludedItems.push({
              storyId: st.id, storyNo: st.storyNo, storyName: st.name, stdFloorId: sf.id,
              category: "braces", itemId: rec.raw.id, stdNodeIds: [rec.raw.a.nodeId, rec.raw.b.nodeId],
              pts3: [[snA.x, snA.y, zA], [snB.x, snB.y, zB]]
            });
          }
          return;
        }
        applyL3MemberPatch(rec, st, sf, rec.raw.id);
      });

      // 楼板 L3 排除 + 板厚/材质/导荷模式/楼面荷载覆写
      ctxS.slabs.forEach(function (rec) {
        if (isExcl("slabs", rec.raw.id)) {
          rec.excluded = true;
          var p3s = [];
          (rec.raw.nodeIds || []).forEach(function (snid) {
            var sn = snMap[snid];
            if (sn) { p3s.push([sn.x, sn.y, st.topElev + num(sn.dzTop, 0)]); }
          });
          if (p3s.length >= 3) {
            compileMap.excludedItems.push({
              storyId: st.id, storyNo: st.storyNo, storyName: st.name, stdFloorId: sf.id,
              category: "slabs", itemId: rec.raw.id, stdNodeIds: (rec.raw.nodeIds || []).slice(),
              pts3: p3s
            });
          }
          return;
        }
        var slOv = l3SlabOv[st.id + ":" + rec.raw.id] || null;
        if (slOv) {
          var sMF = [], sLF = [];
          if (isFiniteNum(slOv.t)) { rec.t = Math.max(0.04, Number(slOv.t)); sMF.push("t"); }
          if (slOv.mat) { rec.mat = slOv.mat; sMF.push("mat"); }
          if (slOv.loadMode) { rec.loadMode = String(slOv.loadMode); sMF.push("loadMode"); }
          if (slOv.loads && typeof slOv.loads === "object") {
            var anySlLd = false;
            Object.keys(slOv.loads).forEach(function (cid) {
              if (isFiniteNum(slOv.loads[cid])) {
                rec.loads[cid] = Number(slOv.loads[cid]);
                anySlLd = true;
              }
            });
            if (anySlLd) { sLF.push("loads"); }
          }
          var sAll = sMF.concat(sLF);
          if (sAll.length) {
            rec.l3Override = {
              fields: sAll, modelFields: sMF, loadFields: sLF,
              hasModelOverride: sMF.length > 0,
              hasLoadOverride: sLF.length > 0 || (!!proj.autoSlabSelfWeight && sMF.indexOf("t") >= 0)
            };
          }
        }
      });
    });

    // =========================================================================
    // LAYER 4 · 次级影响处理兜底（唯一派生出口：实体化/墙洞拆分/45°导荷/接触打断/分岛隔板/支座判定）
    // =========================================================================

    // 4.1 实体化 L1⊕L3 活跃构件、剪力墙洞口拆分、楼板壳化与 45° 导荷（严格基于最终存留梁）
    storyCtxs.forEach(function (ctxS) {
      var st = ctxS.st, stIdx = ctxS.stIdx, sf = ctxS.sf;
      var topIds = ctxS.topIds, storyNodeSet = ctxS.storyNodeSet;
      var storyMemberIds = ctxS.storyMemberIds, storyAreaIds = ctxS.storyAreaIds;
      var slabWeightD = 0, slabWeightL = 0;

      // (a) 实体化柱
      ctxS.cols.forEach(function (rec) {
        if (rec.excluded) { return; }
        var col = rec.raw;
        var nBot = ctxS.ensureBotNode(col.nodeId, col.dzBot, true, col.overrideBaseBC);
        var nTop = ctxS.ensureTopNode(col.nodeId, col.dzTop);
        if (!nBot || !nTop) { return; }
        var cMeta = { source: "stdCol", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: col.id, stdNodeId: col.nodeId };
        if (rec.l3Override) { cMeta.l3Override = clone(rec.l3Override); }
        var m = addCompiledMember(
          nBot.id, nTop.id, "col", "col",
          rec.mat, rec.sec, rec.rebar, rec.stiffFactor, rec.loads,
          cMeta,
          { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "col" }
        );
        if (m) {
          storyMemberIds.push(m.id);
          if (rec.releaseA || rec.releaseB) { memReleases[m.id] = { startM: rec.releaseA, endM: rec.releaseB }; }
          if (rec.ecc && (rec.ecc.dxA || rec.ecc.dyA || rec.ecc.dzA || rec.ecc.dxB || rec.ecc.dyB || rec.ecc.dzB)) {
            memEcc[m.id] = clone(rec.ecc);
          }
        }
      });

      // (b) 实体化梁并建立本层最终存留梁导荷索引
      var edgeBeamMap = {};
      var storyBeams = [];
      ctxS.beams.forEach(function (rec) {
        if (rec.excluded) { return; }
        var bm = rec.raw;
        var nA = ctxS.ensureTopNode(bm.a, bm.dzA);
        var nB = ctxS.ensureTopNode(bm.b, bm.dzB);
        if (!nA || !nB) { return; }
        var bMeta = { source: "stdBeam", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: bm.id };
        if (rec.l3Override) { bMeta.l3Override = clone(rec.l3Override); }
        var m = addCompiledMember(
          nA.id, nB.id, "beam", "beam",
          rec.mat, rec.sec, rec.rebar, rec.stiffFactor, rec.loads,
          bMeta,
          { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: rec.role === "sub" ? "subbeam" : "beam" }
        );
        if (m) {
          storyMemberIds.push(m.id);
          if (rec.releaseA || rec.releaseB) { memReleases[m.id] = { startM: rec.releaseA, endM: rec.releaseB }; }
          if (rec.ecc && (rec.ecc.dxA || rec.ecc.dyA || rec.ecc.dzA || rec.ecc.dxB || rec.ecc.dyB || rec.ecc.dzB)) {
            memEcc[m.id] = clone(rec.ecc);
          }
          var ek = Math.min(nA.id, nB.id) + "|" + Math.max(nA.id, nB.id);
          var bRec = { mid: m.id, aId: nA.id, bId: nB.id, ax: nA.x, ay: nA.y, az: nA.z, bx: nB.x, by: nB.y, bz: nB.z, L: m.L };
          edgeBeamMap[ek] = bRec;
          storyBeams.push(bRec);
        }
      });

      // (c) 实体化剪力墙与洞口自动连梁拆分（按 L3 覆写后的墙厚/材质生成）
      ctxS.walls.forEach(function (rec) {
        if (rec.excluded) { return; }
        var wl = rec.raw;
        var bA = ctxS.ensureBotNode(wl.a, wl.dzBot, true, null);
        var bB = ctxS.ensureBotNode(wl.b, wl.dzBot, true, null);
        var tB = ctxS.ensureTopNode(wl.b, wl.dzTop);
        var tA = ctxS.ensureTopNode(wl.a, wl.dzTop);
        if (!bA || !bB || !tB || !tA) { return; }
        if (bA.x > bB.x + 1e-6 || (Math.abs(bA.x - bB.x) <= 1e-6 && bA.y > bB.y + 1e-6)) {
          var tmpB = bA; bA = bB; bB = tmpB;
          var tmpT = tA; tA = tB; tB = tmpT;
        }
        var validOps = (wl.openings || []).filter(function (op) {
          return op && num(op.width, 0) > 0.2 && num(op.height, 0) > 0.2;
        }).sort(function (u, v) { return num(u.xOff, 0) - num(v.xOff, 0); });
        var Lw = Math.hypot(bB.x - bA.x, bB.y - bA.y);
        var Hw = Math.max(0.5, tA.z - bA.z);
        var isGroundW = (stIdx === 0 || Math.abs(bA.z - minBaseElev) <= tol);
        var wMat = rec.mat, wT = rec.t, wLoads = rec.loads;

        if (!validOps.length || Lw < 1.0) {
          var wMeta = { source: "stdWall", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id };
          if (rec.l3Override) { wMeta.l3Override = clone(rec.l3Override); }
          var a = addCompiledArea(
            [bA.id, bB.id, tB.id, tA.id], wl.etype || "shell",
            wMat, { kind: "shell-thin", t: wT }, null, wLoads,
            wMeta,
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "wall" }
          );
          if (a) { storyAreaIds.push(a.id); }
          return;
        }
        var uxW = (bB.x - bA.x) / Lw, uyW = (bB.y - bA.y) / Lw;
        function wallPt(sDist, zRel, isBotBase) {
          var px = bA.x + uxW * sDist, py = bA.y + uyW * sDist, pz = bA.z + zRel;
          var ndW = getOrCreateNode(px, py, pz, null, {
            source: "story", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, wallId: wl.id, sDist: round3(sDist), zRel: round3(zRel)
          });
          if (isBotBase && !vertBotInfo[ndW.id]) {
            vertBotInfo[ndW.id] = { storyId: st.id, storyNo: st.storyNo, kind: "wall", legacyBC: null };
          }
          if (Math.abs(zRel - Hw) <= tol) { storyNodeSet[ndW.id] = true; }
          if (!nodeStoryMap[ndW.id]) {
            nodeStoryMap[ndW.id] = { storyNo: isBotBase && isGroundW ? 0 : st.storyNo, storyId: st.id, isSpace: false };
          }
          return ndW;
        }
        function emitWallPanel(s0, s1, z0, z1, subKind) {
          if (s1 - s0 <= 0.1 || z1 - z0 <= 0.1) { return; }
          var p00 = wallPt(s0, z0, Math.abs(z0) <= tol);
          var p10 = wallPt(s1, z0, Math.abs(z0) <= tol);
          var p11 = wallPt(s1, z1, false);
          var p01 = wallPt(s0, z1, false);
          var wpMeta = { source: "stdWall", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id, subKind: subKind };
          if (rec.l3Override) { wpMeta.l3Override = clone(rec.l3Override); }
          var ap = addCompiledArea(
            [p00.id, p10.id, p11.id, p01.id], wl.etype || "shell",
            wMat, { kind: "shell-thin", t: wT }, null, wLoads,
            wpMeta,
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "wall" }
          );
          if (ap) { storyAreaIds.push(ap.id); }
          if (subKind === "pier" && Math.abs(z1 - Hw) <= tol) {
            var mEmb = addCompiledMember(
              p01.id, p11.id, "beam", null,
              wMat, { type: "rect", b: wT, h: Math.min(0.6, Math.max(0.3, Hw * 0.15)) }, null, null, null,
              { source: "stdWallEmbed", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id },
              { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "wallEmbed" }
            );
            if (mEmb) { mEmb.isWallEmbed = true; storyMemberIds.push(mEmb.id); }
          }
        }
        var cursor = 0;
        validOps.forEach(function (op) {
          var s0 = Math.max(cursor + 0.2, Math.min(Lw - 0.6, num(op.xOff, 1.0)));
          var s1 = Math.min(Lw - 0.2, s0 + num(op.width, 1.5));
          if (s1 - s0 < 0.3) { return; }
          var z0 = Math.max(0, Math.min(Hw - 0.5, num(op.zBot, 0)));
          var z1 = Math.min(Hw - 0.2, z0 + num(op.height, 2.2));
          emitWallPanel(cursor, s0, 0, Hw, "pier");
          if (z0 > 0.15) { emitWallPanel(s0, s1, 0, z0, "sill"); }
          var hCpl = Math.max(0.25, Hw - z1);
          var nCL = wallPt(s0, Hw, false), nCR = wallPt(s1, Hw, false);
          var mCpl = addCompiledMember(
            nCL.id, nCR.id, "beam", "coupling",
            wMat, { type: "rect", b: wT, h: round6(hCpl) }, null, null, null,
            { source: "stdWallCoupling", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id, openingId: op.id },
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "coupling" }
          );
          if (mCpl) {
            mCpl.isCouplingBeam = true;
            mCpl.kind = "coupling";
            if (op.couplingFactor != null) { mCpl.couplingFactor = num(op.couplingFactor, 0.6); }
            storyMemberIds.push(mCpl.id);
          }
          cursor = s1;
        });
        emitWallPanel(cursor, Lw, 0, Hw, "pier");
      });

      // (d) 实体化层内斜撑
      ctxS.braces.forEach(function (rec) {
        if (rec.excluded) { return; }
        var br = rec.raw;
        var nA = br.a.zEnd === "bot" ? ctxS.ensureBotNode(br.a.nodeId, br.a.dz, false, null) : ctxS.ensureTopNode(br.a.nodeId, br.a.dz);
        var nB = br.b.zEnd === "bot" ? ctxS.ensureBotNode(br.b.nodeId, br.b.dz, false, null) : ctxS.ensureTopNode(br.b.nodeId, br.b.dz);
        if (!nA || !nB) { return; }
        var brMeta = { source: "stdBrace", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: br.id };
        if (rec.l3Override) { brMeta.l3Override = clone(rec.l3Override); }
        var m = addCompiledMember(
          nA.id, nB.id, "user", "brace",
          rec.mat, rec.sec, rec.rebar, rec.stiffFactor, rec.loads,
          brMeta,
          { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "brace" }
        );
        if (m) {
          if (rec.releaseA || rec.releaseB) { memReleases[m.id] = { startM: rec.releaseA, endM: rec.releaseB }; }
          storyMemberIds.push(m.id);
        }
      });

      // (e) 实体化楼板与 45° 导荷（严格在 L3 排除/覆写之后执行，零漏算、零重算）
      ctxS.activeSlabNodeGroups = [];
      ctxS.slabs.forEach(function (rec) {
        if (rec.excluded) { return; }
        var slab = rec.raw;
        var cornerNodes = slab.nodeIds.map(function (snid) { return ctxS.ensureTopNode(snid, 0); }).filter(Boolean);
        if (cornerNodes.length < 3) { return; }
        ctxS.activeSlabNodeGroups.push(cornerNodes.map(function (cn) { return cn.id; }));

        var slKey = st.id + ":" + slab.id;
        var effT = rec.t, effMat = rec.mat, mode = rec.loadMode, effLoads = rec.loads;
        var effSlab = { t: effT, mat: effMat, loadMode: mode, loads: effLoads };
        compileMap.slabs[slKey] = {
          storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: slab.id,
          t: effT, mat: clone(effMat), loadMode: mode, loads: clone(effLoads),
          l3Override: rec.l3Override ? clone(rec.l3Override) : null
        };

        var pts2 = cornerNodes.map(function (cn) { return { x: cn.x, y: cn.y, nid: cn.id }; });

        if (mode === "femShell" || opts.materializeTransferSlabs) {
          var isMatTransfer = (mode !== "femShell" && !!opts.materializeTransferSlabs);
          var shellLoads = {};
          var slLds = effLoads;
          var polyA = Math.abs(polySignedArea2D(pts2));
          var swShell = (!isMatTransfer && proj.autoSlabSelfWeight) ? slabSelfWeight(effSlab) : 0;
          CASE_IDS.forEach(function (cid) {
            var qv = cid === "D" ? round6(num(slLds[cid], 0) + swShell) : num(slLds[cid], 0);
            if (Math.abs(qv) > 1e-12) {
              shellLoads[cid] = { qx: 0, qy: 0, qz: qv, isSurface: true };
              if (!isMatTransfer && cid === "D" && proj.autoSlabSelfWeight) { shellLoads[cid]._includesSlabSW = true; }
              if (cid === "D") {
                var effD = isMatTransfer && proj.autoSlabSelfWeight ? (qv + slabSelfWeight(effSlab)) : qv;
                slabWeightD += Math.abs(effD * polyA);
                totalSlabLoadD += Math.abs(effD * polyA);
                if (proj.autoSlabSelfWeight) { totalSlabSwD += Math.abs(slabSelfWeight(effSlab) * polyA); }
              }
              if (cid === "L") { slabWeightL += Math.abs(qv * polyA); totalSlabLoadL += Math.abs(qv * polyA); }
            }
          });
          var slMeta = { source: "stdSlab", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: slab.id };
          if (rec.l3Override) { slMeta.l3Override = clone(rec.l3Override); }
          var a = addCompiledArea(
            cornerNodes.map(function (cn) { return cn.id; }), isMatTransfer ? "slab" : "shell",
            effMat, { kind: isMatTransfer ? "slab-transfer" : "shell-thin", t: effT }, null, shellLoads,
            slMeta,
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "slab" }
          );
          if (a) {
            if (isMatTransfer) { a.loadMode = mode; }
            storyAreaIds.push(a.id);
          }
          return;
        }

        var distMode = mode;
        var slabLoads = effLoads;
        var swDist = proj.autoSlabSelfWeight ? slabSelfWeight(effSlab) : 0;
        var polyADist = proj.autoSlabSelfWeight ? Math.abs(polySignedArea2D(pts2)) : 0;
        var lostEdgeMap = {};
        CASE_IDS.forEach(function (cid) {
          var qv = cid === "D" ? round6(num(slabLoads[cid], 0) + swDist) : num(slabLoads[cid], 0);
          if (Math.abs(qv) <= 1e-12) { return; }
          var dist = computeSlabEdgeSegments(pts2, qv, distMode);
          if (cid === "D") {
            slabWeightD += Math.abs(dist.totalF);
            totalSlabLoadD += Math.abs(dist.totalF);
            if (proj.autoSlabSelfWeight) { totalSlabSwD += Math.abs(swDist * polyADist); }
          }
          if (cid === "L") { slabWeightL += Math.abs(dist.totalF); totalSlabLoadL += Math.abs(dist.totalF); }
          dist.edges.forEach(function (e) {
            if (!e.segs.length) { return; }
            var n1 = cornerNodes[e.idx], n2 = cornerNodes[(e.idx + 1) % cornerNodes.length];
            var ek = Math.min(n1.id, n2.id) + "|" + Math.max(n1.id, n2.id);
            var bmInfo = edgeBeamMap[ek];
            if (bmInfo) {
              var rev = (bmInfo.aId === n2.id && bmInfo.bId === n1.id);
              emitTrapToBeam(loadCaseStore[cid], bmInfo.mid, bmInfo.L, e.segs, rev, slab.id);
            } else {
              var colSub = findCollinearSubBeamsOnEdge(n1, n2, storyBeams, Math.max(tol, 0.02));
              if (colSub.matches.length) {
                colSub.matches.forEach(function (mt) {
                  var clipped = clipEdgeSegmentsToBeam(e.segs, mt.lo, mt.hi, mt.sA, mt.sB, mt.beam.L);
                  if (clipped.length) {
                    emitTrapToBeam(loadCaseStore[cid], mt.beam.mid, mt.beam.L, clipped, false, slab.id);
                  }
                });
                colSub.gaps.forEach(function (gp) {
                  var gInt = integrateEdgeSegmentsInterval(e.segs, gp.lo, gp.hi);
                  if (Math.abs(gInt.force) <= 1e-12) { return; }
                  var sBar = (colSub.Le > 1e-9) ? (gInt.moment / gInt.force) : (0.5 * colSub.Le);
                  var r2 = Math.max(0, Math.min(1, colSub.Le > 1e-9 ? (sBar / colSub.Le) : 0.5));
                  addNodeFz(loadCaseStore[cid], n1.id, (1 - r2) * gInt.force);
                  addNodeFz(loadCaseStore[cid], n2.id, r2 * gInt.force);
                });
              } else {
                addNodeFz(loadCaseStore[cid], n1.id, 0.5 * e.force);
                addNodeFz(loadCaseStore[cid], n2.id, 0.5 * e.force);
                if (!lostEdgeMap[e.idx]) {
                  lostEdgeMap[e.idx] = { storyId: st.id, storyName: st.name, slabId: slab.id, edgeIdx: e.idx, n1: n1.id, n2: n2.id, forceD: 0, forceL: 0 };
                }
                if (cid === "D") { lostEdgeMap[e.idx].forceD = round3(Math.abs(e.force)); }
                if (cid === "L") { lostEdgeMap[e.idx].forceL = round3(Math.abs(e.force)); }
              }
            }
          });
        });
        Object.keys(lostEdgeMap).forEach(function (ei) {
          compileMap.lostSlabSupportEdges.push(lostEdgeMap[ei]);
        });
      });

      // (f) 标准层节点荷载 + Layer 3 节点局部荷载覆写
      CASE_IDS.forEach(function (cid) {
        var nls = (sf.nodeLoads && sf.nodeLoads[cid]) || {};
        Object.keys(nls).forEach(function (snid) {
          var nl = nls[snid];
          var nid = topIds[snid];
          if (!nl || !nid) { return; }
          var dst = loadCaseStore[cid].nodeLoads[nid] || (loadCaseStore[cid].nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          ["fx", "fy", "fz", "mx", "my", "mz"].forEach(function (k) {
            dst[k] = round6((dst[k] || 0) + num(nl[k], 0));
          });
        });
      });

      var storyNodeIds = Object.keys(storyNodeSet).map(Number);
      ctxS.storyNodeIds = storyNodeIds;

      storiesMeta.push({
        storyId: st.id,
        storyNo: st.storyNo,
        name: st.name,
        baseElev: st.baseElev,
        topElev: st.topElev,
        h: st.height,
        stdFloorId: sf.id,
        stdFloorName: sf.name,
        isBasement: !!st.isBasement,
        slabAssumption: st.slabAssumption || "rigid",
        seismicGrade: st.seismicGrade || "inherit",
        nodeIds: storyNodeIds,
        memberIds: storyMemberIds,
        areaIds: storyAreaIds,
        slabWeightD: round3(slabWeightD),
        slabWeightL: round3(slabWeightL)
      });
    });

    // 4.1b 应用 Layer 3 节点局部荷载覆写（按自然层节点解析）
    Object.keys(l3NodeLoadOv).forEach(function (key) {
      var parts = key.split(":");
      if (parts.length < 3) { return; }
      var stId = parts[0], snId = parts[1], zEnd = parts[2] === "bot" ? "bot" : "top";
      var stMapL = compileMap.storyNodes[stId];
      var nid = stMapL && stMapL[zEnd] ? stMapL[zEnd][snId] : null;
      if (!nid) { return; }
      var byCase = l3NodeLoadOv[key];
      var anyN = false;
      CASE_IDS.forEach(function (cid) {
        var spec = byCase[cid];
        if (!spec || !spec.load) { return; }
        anyN = true;
        var nl = spec.load;
        if (spec.mode === "replace") {
          loadCaseStore[cid].nodeLoads[nid] = {
            fx: round6(num(nl.fx, 0)), fy: round6(num(nl.fy, 0)), fz: round6(num(nl.fz, 0)),
            mx: round6(num(nl.mx, 0)), my: round6(num(nl.my, 0)), mz: round6(num(nl.mz, 0))
          };
        } else {
          var dst = loadCaseStore[cid].nodeLoads[nid] || (loadCaseStore[cid].nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          ["fx", "fy", "fz", "mx", "my", "mz"].forEach(function (k) {
            dst[k] = round6((dst[k] || 0) + num(nl[k], 0));
          });
        }
      });
      if (anyN) { compileMap.nodeLoadOverrides[nid] = true; }
    });

    // 4.3 高级次级影响②：按本层剩余有效楼板的连通分量分别生成刚性隔板（杜绝开洞/删板后跨空气虚假刚性连桥）
    storyCtxs.forEach(function (ctxS) {
      var st = ctxS.st, sf = ctxS.sf;
      var groups = ctxS.activeSlabNodeGroups || [];
      var totalStdSlabs = (sf.slabs || []).length;
      if ((st.slabAssumption || "rigid") !== "rigid") {
        compileMap.storyDiaphragmIslands[st.id] = {
          count: 0, islandSizes: [], totalSlabs: totalStdSlabs, activeSlabs: groups.length, excludedSlabs: totalStdSlabs - groups.length
        };
        return;
      }
      if (groups.length > 0) {
        // 以共享节点为边，对本层有效楼板做 BFS 求连通板岛
        var n2s = {};
        groups.forEach(function (g, gi) {
          g.forEach(function (nid) {
            if (!n2s[nid]) { n2s[nid] = []; }
            n2s[nid].push(gi);
          });
        });
        var vis = new Array(groups.length);
        var islands = [];
        for (var gi = 0; gi < groups.length; gi++) {
          if (vis[gi]) { continue; }
          vis[gi] = true;
          var q = [gi];
          var islandNSet = {};
          while (q.length) {
            var cur = q.shift();
            groups[cur].forEach(function (nid) {
              islandNSet[nid] = true;
              (n2s[nid] || []).forEach(function (nb) {
                if (!vis[nb]) { vis[nb] = true; q.push(nb); }
              });
            });
          }
          var islandNIds = Object.keys(islandNSet).map(Number);
          if (islandNIds.length >= 2) { islands.push(islandNIds); }
        }
        islands.forEach(function (nids, idxI) {
          diaphragms.push({
            storyId: st.id,
            storyNo: st.storyNo,
            name: islands.length > 1 ? (st.name + "#岛" + (idxI + 1)) : st.name,
            z: st.topElev,
            mode: "rigid",
            nodeIds: nids
          });
        });
        compileMap.storyDiaphragmIslands[st.id] = {
          count: islands.length,
          islandSizes: islands.map(function (a) { return a.length; }),
          totalSlabs: totalStdSlabs,
          activeSlabs: groups.length,
          excludedSlabs: totalStdSlabs - groups.length
        };
      } else if (totalStdSlabs === 0 && ctxS.storyNodeIds && ctxS.storyNodeIds.length >= 2) {
        // 标准层本身未建楼板（纯框架模式）：沿用全层节点刚性隔板
        diaphragms.push({
          storyId: st.id, storyNo: st.storyNo, name: st.name,
          z: st.topElev, mode: "rigid", nodeIds: ctxS.storyNodeIds.slice()
        });
        compileMap.storyDiaphragmIslands[st.id] = {
          count: 1, islandSizes: [ctxS.storyNodeIds.length], totalSlabs: 0, activeSlabs: 0, excludedSlabs: 0
        };
      } else {
        // 本层所有楼板均被 Layer 3 排除（全开洞中庭层）：不生成虚假刚性隔板
        compileMap.storyDiaphragmIslands[st.id] = {
          count: 0, islandSizes: [], totalSlabs: totalStdSlabs, activeSlabs: 0, excludedSlabs: totalStdSlabs
        };
      }
    });

    // 4.2 接触自动打断：空间节点 / 空间梁柱交叉 / 梁上柱自动打断柱与梁，所有荷载（含 L3 局部荷载与 45° 板导荷）严格等效拆分
    (function autoSplitTouchingCompiledMembers() {
      var splitTol = (opts && isFiniteNum(opts.splitTol) && opts.splitTol >= 0) ? Number(opts.splitTol) : Math.max(tol || 1e-3, 1e-2);
      // 先检测空间杆件与既有柱/梁的 3D 空间相交（无现成交点时自动补建交点），再统一按节点打断
      var spMemSet0 = {};
      spaceMemberIds.forEach(function (id) { spMemSet0[id] = true; });
      if (spaceMemberIds.length > 0 && members.length >= 2) {
        function segClosest3D(p1, p2, p3, p4) {
          var u = [p2.x - p1.x, p2.y - p1.y, p2.z - p1.z];
          var v = [p4.x - p3.x, p4.y - p3.y, p4.z - p3.z];
          var w = [p1.x - p3.x, p1.y - p3.y, p1.z - p3.z];
          var a = u[0]*u[0] + u[1]*u[1] + u[2]*u[2];
          var b = u[0]*v[0] + u[1]*v[1] + u[2]*v[2];
          var c = v[0]*v[0] + v[1]*v[1] + v[2]*v[2];
          var d = u[0]*w[0] + u[1]*w[1] + u[2]*w[2];
          var e = v[0]*w[0] + v[1]*w[1] + v[2]*w[2];
          var D = a * c - b * b;
          if (a < 1e-10 || c < 1e-10 || D < 1e-10) { return null; }
          var s = (b * e - c * d) / D;
          var t = (a * e - b * d) / D;
          if (s <= 1e-4 || s >= 1 - 1e-4 || t <= 1e-4 || t >= 1 - 1e-4) { return null; }
          var q1 = [p1.x + s * u[0], p1.y + s * u[1], p1.z + s * u[2]];
          var q2 = [p3.x + t * v[0], p3.y + t * v[1], p3.z + t * v[2]];
          var dist = Math.hypot(q1[0] - q2[0], q1[1] - q2[1], q1[2] - q2[2]);
          return { dist: dist, x: 0.5 * (q1[0] + q2[0]), y: 0.5 * (q1[1] + q2[1]), z: 0.5 * (q1[2] + q2[2]) };
        }
        for (var si = 0; si < members.length; si++) {
          var sm = members[si];
          if (!sm || !spMemSet0[sm.id] || sm.isWallEmbed) { continue; }
          var sA = nodeById[sm.a], sB = nodeById[sm.b];
          if (!sA || !sB) { continue; }
          for (var oj = 0; oj < members.length; oj++) {
            if (oj === si) { continue; }
            var om = members[oj];
            if (!om || om.isWallEmbed) { continue; }
            if (om.a === sm.a || om.a === sm.b || om.b === sm.a || om.b === sm.b) { continue; }
            var oA = nodeById[om.a], oB = nodeById[om.b];
            if (!oA || !oB) { continue; }
            var cl = segClosest3D(sA, sB, oA, oB);
            if (cl && cl.dist <= splitTol) {
              var spNd = getOrCreateNode(cl.x, cl.y, cl.z, null, { source: "space" });
              if (spNd) { compileMap.splitNodes[spNd.id] = true; }
            }
          }
        }
      }
      var allNodesSnapshot = nodes.slice();
      if (allNodesSnapshot.length < 3 || !members.length) { return; }
      var origMembers = members.slice();
      var nextMembers = [];
      var spMemSet = {};
      spaceMemberIds.forEach(function (id) { spMemSet[id] = true; });
      var nextSpaceMemberIds = [];

      origMembers.forEach(function (m) {
        if (!m || m.isWallEmbed) {
          nextMembers.push(m);
          if (spMemSet[m.id]) { nextSpaceMemberIds.push(m.id); }
          return;
        }
        var nA = nodeById[m.a], nB = nodeById[m.b];
        if (!nA || !nB) { nextMembers.push(m); return; }
        var dx = nB.x - nA.x, dy = nB.y - nA.y, dz = nB.z - nA.z;
        var L = Math.hypot(dx, dy, dz);
        if (L <= 1e-6) { nextMembers.push(m); return; }
        var L2 = L * L;
        var minX = Math.min(nA.x, nB.x) - splitTol, maxX = Math.max(nA.x, nB.x) + splitTol;
        var minY = Math.min(nA.y, nB.y) - splitTol, maxY = Math.max(nA.y, nB.y) + splitTol;
        var minZ = Math.min(nA.z, nB.z) - splitTol, maxZ = Math.max(nA.z, nB.z) + splitTol;

        var hits = [];
        for (var i = 0; i < allNodesSnapshot.length; i++) {
          var nd = allNodesSnapshot[i];
          if (!nd || nd.id === m.a || nd.id === m.b) { continue; }
          if (nd.x < minX || nd.x > maxX || nd.y < minY || nd.y > maxY || nd.z < minZ || nd.z > maxZ) { continue; }
          var t = ((nd.x - nA.x) * dx + (nd.y - nA.y) * dy + (nd.z - nA.z) * dz) / L2;
          if (t <= 1e-5 || t >= 1 - 1e-5) { continue; }
          var dA = Math.hypot(nd.x - nA.x, nd.y - nA.y, nd.z - nA.z);
          var dB = Math.hypot(nd.x - nB.x, nd.y - nB.y, nd.z - nB.z);
          if (dA <= splitTol || dB <= splitTol) { continue; }
          var px = nA.x + dx * t, py = nA.y + dy * t, pz = nA.z + dz * t;
          if (Math.hypot(nd.x - px, nd.y - py, nd.z - pz) <= splitTol) {
            hits.push({ id: nd.id, t: t });
          }
        }
        if (!hits.length) {
          nextMembers.push(m);
          if (spMemSet[m.id]) { nextSpaceMemberIds.push(m.id); }
          return;
        }
        hits.sort(function (u, v) { return u.t - v.t; });
        var chain = [{ id: m.a, t: 0 }];
        hits.forEach(function (h) {
          if (h.id !== chain[chain.length - 1].id && h.t - chain[chain.length - 1].t > 1e-5) { chain.push(h); }
        });
        chain.push({ id: m.b, t: 1 });
        if (chain.length < 3) {
          nextMembers.push(m);
          if (spMemSet[m.id]) { nextSpaceMemberIds.push(m.id); }
          return;
        }

        var oldId = m.id;
        var oMat = memMat[oldId], oSec = memSec[oldId], oRbr = memRebar[oldId];
        var oStf = memStiff[oldId], oDiv = memDiv[oldId], oDK = memDesignKind[oldId];
        var oRel = memReleases[oldId], oEcc = memEcc[oldId];
        var oCInfo = compileMap.members[oldId], oStoryMeta = memberStoryMap[oldId];
        var oLoadsByCase = {};
        CASE_IDS.forEach(function (cid) {
          if (loadCaseStore[cid] && loadCaseStore[cid].memLoads && loadCaseStore[cid].memLoads[oldId]) {
            oLoadsByCase[cid] = loadCaseStore[cid].memLoads[oldId];
            delete loadCaseStore[cid].memLoads[oldId];
          }
        });
        delete memMat[oldId]; delete memSec[oldId]; delete memRebar[oldId];
        delete memStiff[oldId]; delete memDiv[oldId]; delete memDesignKind[oldId];
        delete memReleases[oldId]; delete memEcc[oldId];
        delete compileMap.members[oldId]; delete memberStoryMap[oldId];

        for (var s = 0; s < chain.length - 1; s++) {
          var t0 = chain[s].t, t1 = chain[s + 1].t;
          var isLast = (s === chain.length - 2);
          var nid = nextMemberId++;
          var segM = { id: nid, a: chain[s].id, b: chain[s + 1].id, type: m.type };
          if (m.yjkRole) { segM.yjkRole = m.yjkRole; }
          nextMembers.push(segM);
          if (oMat) { memMat[nid] = clone(oMat); }
          if (oSec) { memSec[nid] = clone(oSec); }
          if (oRbr) { memRebar[nid] = clone(oRbr); }
          if (oStf) { memStiff[nid] = clone(oStf); }
          if (oDiv) { memDiv[nid] = clone(oDiv); }
          if (oDK) { memDesignKind[nid] = oDK; }
          if (oEcc) {
            var eSeg = {
              dxA: s === 0 ? num(oEcc.dxA, 0) : 0, dyA: s === 0 ? num(oEcc.dyA, 0) : 0, dzA: s === 0 ? num(oEcc.dzA, 0) : 0,
              dxB: isLast ? num(oEcc.dxB, 0) : 0, dyB: isLast ? num(oEcc.dyB, 0) : 0, dzB: isLast ? num(oEcc.dzB, 0) : 0
            };
            if (eSeg.dxA || eSeg.dyA || eSeg.dzA || eSeg.dxB || eSeg.dyB || eSeg.dzB) { memEcc[nid] = eSeg; }
          }
          if (oRel) {
            var segRel = {};
            if (s === 0 && oRel.startM) { segRel.startM = true; }
            if (isLast && oRel.endM) { segRel.endM = true; }
            if (segRel.startM || segRel.endM) { memReleases[nid] = segRel; }
          }
          if (oCInfo) {
            compileMap.members[nid] = clone(oCInfo);
            compileMap.members[nid].l4Split = true;
          }
          if (s > 0) { compileMap.splitNodes[chain[s].id] = true; }
          if (oStoryMeta) { memberStoryMap[nid] = clone(oStoryMeta); }
          if (spMemSet[oldId]) { nextSpaceMemberIds.push(nid); }
          CASE_IDS.forEach(function (cid) {
            if (oLoadsByCase[cid]) {
              var segLds = splitLoadListForInterval(oLoadsByCase[cid], t0 * L, t1 * L, isLast);
              if (segLds.length) { loadCaseStore[cid].memLoads[nid] = segLds; }
            }
          });
        }
      });

      members = nextMembers;
      spaceMemberIds = nextSpaceMemberIds;
    })();

    // 5.3 Pass 2：拓扑支座自动判定 + 实例级用户约束覆盖（修复多层污染，并自动识别分台阶落地柱）
    var hasBelowVertical = {}; // nodeId -> true（下方已有下层柱或剪力墙连接至此节点）
    var hasConnectedBeam = {}; // nodeId -> true（该节点处有梁或水平楼板支承）
    members.forEach(function (m) {
      var nA = nodeById[m.a], nB = nodeById[m.b];
      if (!nA || !nB) { return; }
      var dz = nB.z - nA.z;
      if (m.type === "col") {
        if (dz > tol) { hasBelowVertical[nB.id] = true; }
        else if (dz < -tol) { hasBelowVertical[nA.id] = true; }
      } else if (m.type === "beam" && !m.isWallEmbed) {
        hasConnectedBeam[nA.id] = true;
        hasConnectedBeam[nB.id] = true;
      } else if (Math.abs(dz) > tol) {
        // 空间斜撑/斜柱等若从下往上接入，视为下方有支承
        if (dz > tol) { hasBelowVertical[nB.id] = true; }
        else if (dz < -tol) { hasBelowVertical[nA.id] = true; }
      }
    });
    areas.forEach(function (a) {
      var aInfo = areaStoryMap[a.id];
      var aNodes = (a.nodes || []).map(function (id) { return nodeById[id]; }).filter(Boolean);
      if (aNodes.length < 3) { return; }
      if (aInfo && aInfo.kind === "wall") {
        var zMinW = Infinity, zMaxW = -Infinity;
        aNodes.forEach(function (n) { if (n.z < zMinW) { zMinW = n.z; } if (n.z > zMaxW) { zMaxW = n.z; } });
        if (zMaxW - zMinW > tol) {
          aNodes.forEach(function (n) {
            if (Math.abs(n.z - zMaxW) <= tol) { hasBelowVertical[n.id] = true; }
          });
        }
      } else if (aInfo && aInfo.kind === "slab") {
        aNodes.forEach(function (n) { hasConnectedBeam[n.id] = true; });
        var zSlab = 0;
        aNodes.forEach(function (n) { zSlab += n.z; });
        zSlab /= aNodes.length;
        nodes.forEach(function (cand) {
          if (hasConnectedBeam[cand.id] || Math.abs(cand.z - zSlab) > tol) { return; }
          var inside = false;
          for (var pi = 0, pj = aNodes.length - 1; pi < aNodes.length; pj = pi++) {
            var xi = aNodes[pi].x, yi = aNodes[pi].y, xj = aNodes[pj].x, yj = aNodes[pj].y;
            if (((yi > cand.y) !== (yj > cand.y)) && (cand.x < (xj - xi) * (cand.y - yi) / ((yj - yi) || 1e-12) + xi)) {
              inside = !inside;
            }
          }
          if (inside) { hasConnectedBeam[cand.id] = true; }
        });
      }
    });

    // 重新确认所有柱/墙底节点的最低标高（支持手动调整底标高或地下室）
    var actualMinVertZ = Infinity;
    Object.keys(vertBotInfo).forEach(function (nidStr) {
      var nd = nodeById[+nidStr];
      if (nd && nd.z < actualMinVertZ) { actualMinVertZ = nd.z; }
    });
    if (!isFinite(actualMinVertZ)) { actualMinVertZ = minBaseElev; }

    var bcOverrides = (proj.nodeBcOverrides && typeof proj.nodeBcOverrides === "object") ? proj.nodeBcOverrides : {};
    nodes.forEach(function (nd) {
      var aliases = compileMap.nodeAliases[nd.id] || [];
      var matchedOverride = null;
      var matchedKey = null;
      for (var ai = 0; ai < aliases.length; ai++) {
        if (Object.prototype.hasOwnProperty.call(bcOverrides, aliases[ai]) && bcOverrides[aliases[ai]] != null) {
          matchedOverride = bcOverrides[aliases[ai]];
          matchedKey = aliases[ai];
          break;
        }
      }
      if (matchedOverride !== null) {
        nd.bc = normBCFull(matchedOverride);
        nd._bcSource = "override";
        nd._bcOverrideKey = matchedKey;
        compileMap.nodeBcOverrideIds[nd.id] = true;
        return;
      }
      var vbi = vertBotInfo[nd.id];
      if (vbi) {
        var atLowest = Math.abs(nd.z - actualMinVertZ) <= tol;
        if (atLowest && !hasBelowVertical[nd.id]) {
          nd.bc = normBCFull(vbi.legacyBC || FIXED_BC);
          nd._bcSource = "autoBase";
        } else if (!hasBelowVertical[nd.id] && !hasConnectedBeam[nd.id]) {
          // 柱/墙下端下方无下层柱墙且没有任何梁/板连接：自动判定为分台阶落地支座
          nd.bc = normBCFull(FIXED_BC);
          nd._bcSource = "autoStepped";
        }
      }
    });

    var storyMeta = {
      source: "yjk",
      stories: storiesMeta,
      nodeStoryMap: nodeStoryMap,
      memberStoryMap: memberStoryMap,
      areaStoryMap: areaStoryMap,
      diaphragms: diaphragms,
      spaceNodeIds: spaceNodeIds,
      spaceMemberIds: spaceMemberIds,
      spaceAreaIds: spaceAreaIds
    };

    var model = {
      nodes: nodes,
      members: members,
      areas: areas,
      cuts: [],
      nextNode: nextNodeId,
      nextMember: nextMemberId,
      nextArea: nextAreaId,
      nextCut: 1,
      storyMeta: storyMeta
    };

    var diagnostics = diagnoseModel(model, compileMap);

    return {
      model: model,
      memMat: memMat,
      memSec: memSec,
      memRebar: memRebar,
      memStiff: memStiff,
      memDiv: memDiv,
      memDesignKind: memDesignKind,
      memReleases: memReleases,
      memEcc: memEcc,
      areaMat: areaMat,
      areaSec: areaSec,
      areaRebar: areaRebar,
      areaDiv: areaDiv,
      loadCaseStore: loadCaseStore,
      compileMap: compileMap,
      storyMeta: storyMeta,
      diagnostics: diagnostics,
      stats: {
        nStories: storiesMeta.length,
        nStdFloors: proj.stdFloors.length,
        nNodes: nodes.length,
        nMembers: members.length,
        nAreas: areas.length,
        nSpaceNodes: spaceNodeIds.length,
        nSpaceMembers: spaceMemberIds.length,
        nSpaceAreas: spaceAreaIds.length,
        slabLoadTotalD: round3(totalSlabLoadD),
        slabLoadTotalL: round3(totalSlabLoadL),
        slabSelfWeightTotalD: round3(totalSlabSwD)
      }
    };
  }

  /* ==================== 5.4 模型支座诊断与节点约束持久化写回 ==================== */

  function diagnoseModel(model, compileMap) {
    var out = [];
    if (!model || !Array.isArray(model.nodes) || !model.nodes.length) { return out; }
    var tol = 1e-3;
    var supNodes = [];
    model.nodes.forEach(function (n) {
      if (hasAnyBC(n && n.bc)) {
        var zVal = isFiniteNum(n.z) ? n.z : (isFiniteNum(n.y) ? n.y : 0);
        supNodes.push({ id: n.id, x: n.x, y: n.y || 0, z: zVal, bcSource: n._bcSource || "manual" });
      }
    });
    if (supNodes.length >= 2) {
      var sorted = supNodes.slice().sort(function (a, b) { return a.z - b.z; });
      var clusters = [];
      sorted.forEach(function (sn) {
        var last = clusters[clusters.length - 1];
        if (!last || Math.abs(sn.z - last.z) > tol) {
          clusters.push({ zSum: sn.z, z: sn.z, nodes: [sn] });
        } else {
          last.zSum += sn.z;
          last.nodes.push(sn);
          last.z = last.zSum / last.nodes.length;
        }
      });
      if (clusters.length > 1) {
        var zMin = clusters[0].z, zMax = clusters[clusters.length - 1].z;
        var details = clusters.map(function (c) {
          var steppedCnt = c.nodes.filter(function (x) { return x.bcSource === "autoStepped"; }).length;
          return {
            z: round3(c.z),
            count: c.nodes.length,
            autoSteppedCount: steppedCnt,
            nodeIds: c.nodes.map(function (x) { return x.id; })
          };
        });
        var zListTxt = details.map(function (d) { return d.z.toFixed(2) + "m(" + d.count + "点)"; }).join(" / ");
        var fp = "multi_base:" + details.map(function (d) { return d.z.toFixed(3) + ":" + d.count; }).join("|");
        out.push({
          id: "multi_base_elev",
          severity: "warning",
          title: "基础/支座不在同一标高（" + clusters.length + " 个标高）",
          summary: "共 " + supNodes.length + " 个支座分布在 " + clusters.length + " 个标高：" + zListTxt + "，最大高差 " + (zMax - zMin).toFixed(2) + "m。请核实是否为分台阶/错层基础或误设支座。",
          fingerprint: fp,
          nodeIds: supNodes.map(function (x) { return x.id; }),
          details: details
        });
      }
    }
    return out;
  }

  function setNodeBcOverride(proj, compileMap, compiledNodeId, bc) {
    if (!proj || !compileMap) { return false; }
    if (!proj.nodeBcOverrides || typeof proj.nodeBcOverrides !== "object") { proj.nodeBcOverrides = {}; }
    var aliases = (compileMap.nodeAliases && compileMap.nodeAliases[compiledNodeId]) || [];
    var meta = compileMap.nodes && compileMap.nodes[compiledNodeId];
    var primaryKey = aliases[0] || nodeOverrideKey(meta);
    if (!primaryKey) { return false; }
    var full = normBCFull(bc);
    // 清理该合并节点所有别名上的旧覆盖，再写入主键（保证覆盖值唯一生效）
    aliases.forEach(function (ak) { delete proj.nodeBcOverrides[ak]; });
    proj.nodeBcOverrides[primaryKey] = full;
    // 若对应空间层节点，同步更新 spaceLayer.nodes 里的 bc
    if (meta && meta.source === "space" && meta.spaceNodeId && proj.spaceLayer && Array.isArray(proj.spaceLayer.nodes)) {
      proj.spaceLayer.nodes.forEach(function (sn) {
        if (sn.id === meta.spaceNodeId) { sn.bc = normBC(full); }
      });
    }
    return true;
  }

  function clearNodeBcOverride(proj, compileMap, compiledNodeId) {
    if (!proj || !compileMap || !proj.nodeBcOverrides) { return false; }
    var aliases = (compileMap.nodeAliases && compileMap.nodeAliases[compiledNodeId]) || [];
    var meta = compileMap.nodes && compileMap.nodes[compiledNodeId];
    var k0 = nodeOverrideKey(meta);
    var changed = false;
    aliases.forEach(function (ak) {
      if (Object.prototype.hasOwnProperty.call(proj.nodeBcOverrides, ak)) {
        delete proj.nodeBcOverrides[ak];
        changed = true;
      }
    });
    if (k0 && Object.prototype.hasOwnProperty.call(proj.nodeBcOverrides, k0)) {
      delete proj.nodeBcOverrides[k0];
      changed = true;
    }
    return changed;
  }

  /* ==================== 6. 单构件从标准层脱离到空间层 ==================== */

  function detachMemberToSpace(proj, compileMap, compiledMemberId) {
    if (!proj || !compileMap || !compileMap.members) { return null; }
    var info = compileMap.members[compiledMemberId];
    if (!info || info.source === "space") { return null; }
    var st = storyById(proj, info.storyId);
    var sf = stdFloorById(proj, info.stdFloorId);
    if (!st || !sf) { return null; }
    st.exclusions = st.exclusions || { columns: [], beams: [], walls: [], braces: [], slabs: [] };

    if (info.source === "stdBeam") {
      var bm = sf.beams.filter(function (x) { return x.id === info.itemId; })[0];
      if (!bm) { return null; }
      if (st.exclusions.beams.indexOf(bm.id) < 0) { st.exclusions.beams.push(bm.id); }
      return addSpaceMember(proj,
        { kind: "story", storyId: st.id, stdNodeId: bm.a, zEnd: "top", dz: num(bm.dzA, 0) },
        { kind: "story", storyId: st.id, stdNodeId: bm.b, zEnd: "top", dz: num(bm.dzB, 0) },
        { kind: "beam", mat: bm.mat, sec: bm.sec, rebar: bm.rebar, loads: bm.loads }
      );
    }
    if (info.source === "stdCol") {
      var col = sf.columns.filter(function (x) { return x.id === info.itemId; })[0];
      if (!col) { return null; }
      if (st.exclusions.columns.indexOf(col.id) < 0) { st.exclusions.columns.push(col.id); }
      return addSpaceMember(proj,
        { kind: "story", storyId: st.id, stdNodeId: col.nodeId, zEnd: "bot", dz: num(col.dzBot, 0) },
        { kind: "story", storyId: st.id, stdNodeId: col.nodeId, zEnd: "top", dz: num(col.dzTop, 0) },
        { kind: "column", mat: col.mat, sec: col.sec, rebar: col.rebar, loads: col.loads }
      );
    }
    if (info.source === "stdBrace") {
      var br = sf.braces.filter(function (x) { return x.id === info.itemId; })[0];
      if (!br) { return null; }
      if (st.exclusions.braces.indexOf(br.id) < 0) { st.exclusions.braces.push(br.id); }
      return addSpaceMember(proj,
        { kind: "story", storyId: st.id, stdNodeId: br.a.nodeId, zEnd: br.a.zEnd, dz: num(br.a.dz, 0) },
        { kind: "story", storyId: st.id, stdNodeId: br.b.nodeId, zEnd: br.b.zEnd, dz: num(br.b.dz, 0) },
        { kind: "brace", mat: br.mat, sec: br.sec, rebar: br.rebar, loads: br.loads }
      );
    }
    return null;
  }

  /* ==================== 7. 逆向识别：自由 3D 模型 → YJK 模式（未入层入空间层） ==================== */

  function nodeZOf(n, hasZ) {
    return hasZ ? num(n.z, 0) : num(n.y, 0);
  }
  function nodeYOf(n, hasZ) {
    return hasZ ? num(n.y, 0) : 0;
  }

  function analyzeModelForReverse(state, opts) {
    opts = opts || {};
    var zTol = num(opts.zTol, 0.05);
    var model = state && state.model;
    if (!model || !Array.isArray(model.nodes) || !model.nodes.length) {
      return { candidateLevels: [], hasZ: true };
    }
    var hasZ = model.nodes.some(function (n) { return Math.abs(num(n.z, 0)) > 1e-9; });
    var nMap = {};
    model.nodes.forEach(function (n) { nMap[n.id] = n; });

    var sorted = model.nodes.map(function (n) { return { id: n.id, z: nodeZOf(n, hasZ) }; })
      .sort(function (a, b) { return a.z - b.z; });
    var clusters = [];
    sorted.forEach(function (it) {
      if (!clusters.length || Math.abs(it.z - clusters[clusters.length - 1].z) > zTol) {
        clusters.push({ zSum: it.z, z: it.z, nodeIds: [it.id] });
      } else {
        var c = clusters[clusters.length - 1];
        c.zSum += it.z;
        c.nodeIds.push(it.id);
        c.z = c.zSum / c.nodeIds.length;
      }
    });

    // 统计每层水平梁数、水平楼板数、支座数
    var candidateLevels = clusters.map(function (c, idx) {
      var nSet = {};
      c.nodeIds.forEach(function (id) { nSet[id] = true; });
      var hBeams = 0, hSlabs = 0, supCount = 0;
      c.nodeIds.forEach(function (id) {
        var bc = nMap[id] && nMap[id].bc;
        if (bc && (bc.ux || bc.uy || bc.uz)) { supCount++; }
      });
      (model.members || []).forEach(function (m) {
        if (nSet[m.a] && nSet[m.b]) { hBeams++; }
      });
      (model.areas || []).forEach(function (a) {
        if (Array.isArray(a.nodes) && a.nodes.length >= 3 && a.nodes.every(function (nid) { return !!nSet[nid]; })) {
          hSlabs++;
        }
      });
      var isBase = (idx === 0);
      // 自动选中规则：底层 或 存在水平梁/水平楼板 或 节点数 >= 4（排除网架孤立顶点等非楼层标高）
      var selected = isBase || hBeams > 0 || hSlabs > 0 || (c.nodeIds.length >= 4 && clusters.length <= 20);
      return {
        z: round6(c.z),
        nodeCount: c.nodeIds.length,
        horizBeamCount: hBeams,
        horizSlabCount: hSlabs,
        supportCount: supCount,
        isBase: isBase,
        selected: selected
      };
    });

    return { candidateLevels: candidateLevels, hasZ: hasZ };
  }

  // 计算单自然层标准层归一化指纹（用于自动合并同构标准层）
  function stdFloorFingerprint(sf) {
    var nMap = {};
    sf.nodes.forEach(function (n) { nMap[n.id] = n; });
    function ptKey(id) {
      var n = nMap[id];
      return n ? (round3(n.x) + "," + round3(n.y) + "," + round3(n.dzTop || 0)) : "?";
    }
    function secKey(s) {
      if (!s) { return ""; }
      if (s.type === "rect") { return "R:" + round3(s.b) + "x" + round3(s.h); }
      if (s.type === "circle") { return "C:" + round3(s.d); }
      if (s.type === "I") { return "I:" + round3(s.h) + "x" + round3(s.b) + "x" + round3(s.tw) + "x" + round3(s.tf); }
      if (s.type === "box") { return "BOX:" + round3(s.h) + "x" + round3(s.b) + "x" + round3(s.tw || s.t) + "x" + round3(s.tf || s.t || s.tw); }
      if (s.type === "pipe") { return "PIPE:" + round3(s.d) + "x" + round3(s.t); }
      return JSON.stringify(s);
    }
    function matKey(m) { return m ? (m.label || "") + "@" + Math.round(m.E || 0) : ""; }
    function loadsKey(lds) {
      if (!lds) { return ""; }
      return CASE_IDS.map(function (c) {
        var a = lds[c];
        return (Array.isArray(a) && a.length) ? (c + ":" + JSON.stringify(a)) : "";
      }).filter(Boolean).join(";");
    }

    var cols = sf.columns.map(function (c) {
      return ptKey(c.nodeId) + "|" + secKey(c.sec) + "|" + matKey(c.mat) + "|" + loadsKey(c.loads);
    }).sort();
    var beams = sf.beams.map(function (b) {
      var p1 = ptKey(b.a), p2 = ptKey(b.b);
      var flip = !(p1 < p2);
      var edge = flip ? (p2 + "-" + p1) : (p1 + "-" + p2);
      var relSig = flip ? ((b.releaseB ? "1" : "0") + (b.releaseA ? "1" : "0")) : ((b.releaseA ? "1" : "0") + (b.releaseB ? "1" : "0"));
      return edge + "|" + b.role + "|" + secKey(b.sec) + "|" + matKey(b.mat) + "|" + relSig + "|" + loadsKey(b.loads);
    }).sort();
    var walls = sf.walls.map(function (w) {
      var p1 = ptKey(w.a), p2 = ptKey(w.b);
      var edge = p1 < p2 ? (p1 + "-" + p2) : (p2 + "-" + p1);
      return edge + "|" + round3(w.t) + "|" + matKey(w.mat);
    }).sort();
    var braces = sf.braces.map(function (br) {
      return ptKey(br.a.nodeId) + ":" + br.a.zEnd + "-" + ptKey(br.b.nodeId) + ":" + br.b.zEnd + "|" + secKey(br.sec) + "|" + matKey(br.mat);
    }).sort();
    var slabs = sf.slabs.map(function (s) {
      return s.nodeIds.map(ptKey).sort().join("+") + "|" + round3(s.t) + "|" + matKey(s.mat) + "|" + s.loadMode + "|" + JSON.stringify(s.loads || {});
    }).sort();
    var nloads = [];
    CASE_IDS.forEach(function (c) {
      var m = (sf.nodeLoads && sf.nodeLoads[c]) || {};
      Object.keys(m).forEach(function (nid) {
        nloads.push(c + ":" + ptKey(nid) + ":" + JSON.stringify(m[nid]));
      });
    });
    nloads.sort();

    return JSON.stringify({
      cols: cols, beams: beams, walls: walls, braces: braces, slabs: slabs, nloads: nloads
    });
  }

  function extractMemberLoadsByCase(mid, store, fallbackMemLoads, skipFromSlab) {
    var out = emptyCaseLoads();
    var found = false;
    function keepLoad(x) { return x && !x._selfWeight && !(skipFromSlab && x._fromSlab); }
    if (store) {
      CASE_IDS.forEach(function (cid) {
        var arr = store[cid] && store[cid].memLoads && store[cid].memLoads[mid];
        if (Array.isArray(arr) && arr.length) {
          // 排除自重临时项（当模型已带导荷板对象时同时排除冗余的 _fromSlab 导出项，避免二次导荷叠加）
          out[cid] = clone(arr.filter(keepLoad));
          if (out[cid].length) { found = true; }
        }
      });
    }
    if (!found && fallbackMemLoads && Array.isArray(fallbackMemLoads[mid]) && fallbackMemLoads[mid].length) {
      out.D = clone(fallbackMemLoads[mid].filter(keepLoad));
    }
    return out;
  }

  function extractAreaLoadsByCase(aid, store, fallbackAreaLoads) {
    var out = {};
    var found = false;
    if (store) {
      CASE_IDS.forEach(function (cid) {
        var ld = store[cid] && store[cid].areaLoads && store[cid].areaLoads[aid];
        if (ld) { out[cid] = clone(ld); found = true; }
      });
    }
    if (!found && fallbackAreaLoads && fallbackAreaLoads[aid]) {
      out.D = clone(fallbackAreaLoads[aid]);
    }
    return out;
  }

  function extractNodeLoadsByCase(nid, store, fallbackNodeLoads) {
    var out = {};
    var found = false;
    if (store) {
      CASE_IDS.forEach(function (cid) {
        var nl = store[cid] && store[cid].nodeLoads && store[cid].nodeLoads[nid];
        if (nl && (Math.abs(nl.fx || 0) > 1e-12 || Math.abs(nl.fy || 0) > 1e-12 || Math.abs(nl.fz || 0) > 1e-12 ||
                   Math.abs(nl.mx || 0) > 1e-12 || Math.abs(nl.my || 0) > 1e-12 || Math.abs(nl.mz || 0) > 1e-12)) {
          out[cid] = clone(nl);
          found = true;
        }
      });
    }
    if (!found && fallbackNodeLoads && fallbackNodeLoads[nid]) {
      var fl = fallbackNodeLoads[nid];
      if (Math.abs(fl.fx || 0) > 1e-12 || Math.abs(fl.fy || 0) > 1e-12 || Math.abs(fl.fz || 0) > 1e-12 ||
          Math.abs(fl.mx || 0) > 1e-12 || Math.abs(fl.my || 0) > 1e-12 || Math.abs(fl.mz || 0) > 1e-12) {
        out.D = clone(fl);
      }
    }
    return out;
  }

  function inferGridFromPoints(pts, tol) {
    tol = num(tol, 0.05);
    function uniqSorted(vals) {
      var arr = vals.slice().sort(function (a, b) { return a - b; });
      var out = [];
      arr.forEach(function (v) {
        if (!out.length || Math.abs(v - out[out.length - 1]) > tol) { out.push(round6(v)); }
      });
      return out;
    }
    var xs = uniqSorted(pts.map(function (p) { return p.x; }));
    var ys = uniqSorted(pts.map(function (p) { return p.y; }));
    if (xs.length < 2) { xs = [xs.length ? xs[0] : 0, (xs.length ? xs[0] : 0) + 6]; }
    if (ys.length < 2) { ys = [ys.length ? ys[0] : 0, (ys.length ? ys[0] : 0) + 6]; }
    var xSp = [], ySp = [], i;
    for (i = 1; i < xs.length; i++) { xSp.push(round6(xs[i] - xs[i - 1])); }
    for (i = 1; i < ys.length; i++) { ySp.push(round6(ys[i] - ys[i - 1])); }
    return createGrid({
      id: "G1",
      name: "识别轴网",
      origin: { x: xs[0], y: ys[0] },
      angleDeg: 0,
      xSpacings: xSp,
      ySpacings: ySp
    });
  }

  function fromFreeModel(state, opts) {
    opts = opts || {};
    var zTol = num(opts.zTol, 0.05);
    var xyTol = num(opts.xyTol, 0.02);
    var mergeStd = opts.mergeStdFloors !== false;
    var model = state && state.model;
    if (!model || !Array.isArray(model.nodes) || !model.nodes.length) {
      return { yjkProject: createDefaultProject(), summary: { nStdFloors: 0, nStories: 0, nFloorMembers: 0, nFloorAreas: 0, nSpaceNodes: 0, nSpaceMembers: 0, nSpaceAreas: 0, levels: [] } };
    }

    var analysis = analyzeModelForReverse(state, { zTol: zTol });
    var hasZ = analysis.hasZ;
    var levelZs;
    if (Array.isArray(opts.selectedZs) && opts.selectedZs.length >= 2) {
      levelZs = opts.selectedZs.map(Number).filter(isFinite).sort(function (a, b) { return a - b; });
    } else if (Array.isArray(opts.selectedZs) && opts.selectedZs.length === 1 && isFinite(Number(opts.selectedZs[0]))) {
      levelZs = [Number(opts.selectedZs[0])];
    } else {
      levelZs = analysis.candidateLevels.filter(function (c) { return c.selected; }).map(function (c) { return c.z; });
    }
    // 单层水平模型（仅 1 个标高平面，如单层楼盖/纯平面板梁格）：在其下方补建默认 3.6m 底层标高，避免所有梁板被丢进空间层导致标准层空白
    if (levelZs.length === 1) {
      var hasHorizAt0 = analysis.candidateLevels.some(function (c) {
        return Math.abs(c.z - levelZs[0]) <= zTol && (c.horizBeamCount > 0 || c.horizSlabCount > 0);
      });
      if (hasHorizAt0) {
        levelZs = [round6(levelZs[0] - 3.6), levelZs[0]];
      }
    }

    var nMap = {};
    model.nodes.forEach(function (n) { nMap[n.id] = n; });

    function levelIndexOf(z) {
      for (var i = 0; i < levelZs.length; i++) {
        if (Math.abs(z - levelZs[i]) <= zTol) { return i; }
      }
      return -1;
    }

    var nStories = Math.max(0, levelZs.length - 1);
    var rawStories = [];
    var rawStdFloors = [];
    var nodeAnchorByOrigId = {}; // origNodeId -> { storyIdx, storyId, stdNodeId, zEnd }
    var assignedNodeIds = {};

    for (var s = 0; s < nStories; s++) {
      var stId = "ST" + (s + 1);
      var sf = createEmptyStdFloor("SF_RAW_" + (s + 1), "楼层" + (s + 1), round6(levelZs[s + 1] - levelZs[s]), STD_COLORS[s % STD_COLORS.length]);
      rawStdFloors.push(sf);
      rawStories.push({
        id: stId,
        storyNo: s + 1,
        name: (s + 1) + "F",
        stdFloorId: sf.id,
        height: round6(levelZs[s + 1] - levelZs[s]),
        baseElev: round6(levelZs[s]),
        topElev: round6(levelZs[s + 1]),
        manualBaseElev: false,
        isBasement: levelZs[s + 1] <= 1e-6,
        slabAssumption: opts.slabAssumption || "rigid",
        seismicGrade: "inherit",
        exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] }
      });
    }

    var memMat = state.memMat || {}, memSec = state.memSec || {}, memRebar = state.memRebar || {}, memStiff = state.memStiff || {};
    var memReleases = state.memReleases || {};
    var areaMat = state.areaMat || {}, areaSec = state.areaSec || {}, areaRebar = state.areaRebar || {};
    var store = state.loadCaseStore || null;
    var fbMemLoads = state.memLoads || {}, fbNodeLoads = state.nodeLoads || {}, fbAreaLoads = state.areaLoads || {};
    var hasFreeTransferSlabs = (model.areas || []).some(function (a) { return a && a.etype === "slab"; });
    var projAutoSlabSW = (opts.autoSlabSelfWeight !== undefined)
      ? !!opts.autoSlabSelfWeight
      : (state.autoSlabSelfWeight !== undefined ? !!state.autoSlabSelfWeight : hasFreeTransferSlabs);

    var spaceMembersRaw = [];
    var spaceAreasRaw = [];
    var nFloorMembers = 0, nFloorAreas = 0;
    var rawBcOverrides = []; // { storyIdx, storyId, stdNodeId, zEnd, bc }

    function registerFloorNode(storyIdx, origNode, zEnd) {
      var sf = rawStdFloors[storyIdx];
      var x = round6(origNode.x), y = round6(nodeYOf(origNode, hasZ));
      // 标准层节点不直接写入支座，防止同构合并后把某一层的支座扩散到所有共用该标准层的楼层
      var sn = findOrAddStdNode(sf, x, y, { bc: null }, xyTol);
      if (zEnd === "top" && hasAnyBC(origNode.bc)) {
        rawBcOverrides.push({ storyIdx: storyIdx, storyId: rawStories[storyIdx].id, stdNodeId: sn.id, zEnd: "top", bc: normBCFull(origNode.bc) });
      }
      assignedNodeIds[origNode.id] = true;
      // 优先记录 top 锚定（作为该层楼面节点）；底层记录 bot 锚定
      if (!nodeAnchorByOrigId[origNode.id] || zEnd === "top") {
        nodeAnchorByOrigId[origNode.id] = {
          storyIdx: storyIdx,
          storyId: rawStories[storyIdx].id,
          stdNodeId: sn.id,
          zEnd: zEnd,
          x: x, y: y
        };
      }
      return sn;
    }

    // 7.1 分类杆件
    (model.members || []).forEach(function (m) {
      var A = nMap[m.a], B = nMap[m.b];
      if (!A || !B) { return; }
      var zA = nodeZOf(A, hasZ), zB = nodeZOf(B, hasZ);
      var yA = nodeYOf(A, hasZ), yB = nodeYOf(B, hasZ);
      var lA = levelIndexOf(zA), lB = levelIndexOf(zB);
      var mLoads = extractMemberLoadsByCase(m.id, store, fbMemLoads, hasFreeTransferSlabs);
      var mRel = memReleases[m.id] || null;

      // (1) 水平梁：两端在同一自然层顶标高 (lA === lB >= 1)
      if (lA >= 1 && lA === lB && nStories > 0) {
        var sIdx = lA - 1;
        var snA = registerFloorNode(sIdx, A, "top");
        var snB = registerFloorNode(sIdx, B, "top");
        addStdBeam(rawStdFloors[sIdx], snA.id, snB.id, {
          role: "main",
          mat: memMat[m.id] || DEFAULT_MAT_CONC,
          sec: memSec[m.id] || DEFAULT_BEAM_SEC,
          rebar: memRebar[m.id] || null,
          releaseA: !!(mRel && mRel.startM),
          releaseB: !!(mRel && mRel.endM),
          loads: mLoads
        });
        nFloorMembers++;
        return;
      }

      // (2) 竖向柱：两端 (x,y) 重合，且跨相邻标高 |lB - lA| === 1
      if (lA >= 0 && lB >= 0 && Math.abs(lA - lB) === 1 && Math.hypot(A.x - B.x, yA - yB) <= xyTol) {
        var loN = lA < lB ? A : B;
        var hiN = lA < lB ? B : A;
        var sIdxC = Math.max(lA, lB) - 1;
        var snTop = registerFloorNode(sIdxC, hiN, "top");
        // 若下节点是 0 层（地面），记住锚定为 ST1 bot；非默认固接的支座记入实例级覆盖表（绝不写进共享标准层）
        if (Math.min(lA, lB) === 0) {
          assignedNodeIds[loN.id] = true;
          if (!nodeAnchorByOrigId[loN.id]) {
            nodeAnchorByOrigId[loN.id] = { storyIdx: 0, storyId: rawStories[0].id, stdNodeId: snTop.id, zEnd: "bot", x: snTop.x, y: snTop.y };
          }
          if (!bcEquals(loN.bc, FIXED_BC)) {
            rawBcOverrides.push({ storyIdx: 0, storyId: rawStories[0].id, stdNodeId: snTop.id, zEnd: "bot", bc: normBCFull(loN.bc) });
          }
        } else {
          registerFloorNode(sIdxC - 1, loN, "top");
        }
        addStdColumn(rawStdFloors[sIdxC], snTop.id, {
          mat: memMat[m.id] || DEFAULT_MAT_CONC,
          sec: memSec[m.id] || DEFAULT_COL_SEC,
          rebar: memRebar[m.id] || null,
          stiffFactor: memStiff[m.id] || null,
          overrideBaseBC: null,
          loads: mLoads
        });
        nFloorMembers++;
        return;
      }

      // (3) 同层斜撑：两端分属相邻两层标高（且未强制入空间层）
      if (opts.bracesInFloor !== false && lA >= 0 && lB >= 0 && Math.abs(lA - lB) === 1) {
        var loB = lA < lB ? A : B;
        var hiB = lA < lB ? B : A;
        var sIdxB = Math.max(lA, lB) - 1;
        var snLo = registerFloorNode(sIdxB, loB, "bot");
        var snHi = registerFloorNode(sIdxB, hiB, "top");
        addStdBrace(rawStdFloors[sIdxB],
          { nodeId: snLo.id, zEnd: "bot", dz: 0 },
          { nodeId: snHi.id, zEnd: "top", dz: 0 },
          { mat: memMat[m.id] || DEFAULT_MAT_STEEL, sec: memSec[m.id] || DEFAULT_BRACE_SEC, rebar: memRebar[m.id] || null, loads: mLoads }
        );
        nFloorMembers++;
        return;
      }

      // (4) 其余全部收容至空间层（斜柱、跨层斜撑、屋顶网架、层间梁、任意自由三维杆）
      spaceMembersRaw.push({ m: m, loads: mLoads });
    });

    // 7.2 分类面/壳单元
    (model.areas || []).forEach(function (a) {
      var cNodes = (a.nodes || []).map(function (id) { return nMap[id]; }).filter(Boolean);
      if (cNodes.length < 3) { return; }
      var aLoads = extractAreaLoadsByCase(a.id, store, fbAreaLoads);
      var lvls = cNodes.map(function (n) { return levelIndexOf(nodeZOf(n, hasZ)); });

      // (1) 水平楼板：所有角点落在同一层顶标高 >= 1
      if (lvls.every(function (lv) { return lv >= 1 && lv === lvls[0]; })) {
        var sIdxS = lvls[0] - 1;
        var snIds = cNodes.map(function (n) { return registerFloorNode(sIdxS, n, "top").id; });
        var secA = areaSec[a.id] || { t: num(a.t, 0.12) };
        var matA = areaMat[a.id] || DEFAULT_MAT_CONC;
        var tSlab = Math.max(0.05, num(secA.t, 0.12));
        // 严格保留导荷模式（自由模式导荷板 etype==="slab" 保留 twoWay/oneWayX/oneWayY，壳板保留 femShell）
        var slLoadMode = (a.etype === "slab") ? (a.loadMode || "twoWay") : "femShell";
        // 严格保留各工况荷载（含显式 0，避免被默认 -5/-2 篡改；若源面载已含板自重且开启自动板自重，剥离板自重避免双计）
        var slabLoads = { D: 0, L: 0 };
        CASE_IDS.forEach(function (cid) {
          var alC = aLoads[cid];
          if (!alC) { return; }
          var qRaw = (alC.qz != null && isFinite(Number(alC.qz))) ? Number(alC.qz) : (alC.qy != null && isFinite(Number(alC.qy)) ? Number(alC.qy) : 0);
          if (cid === "D" && projAutoSlabSW && alC._includesSlabSW) {
            qRaw = round6(qRaw - slabSelfWeight({ t: tSlab, mat: matA }));
          }
          if (cid === "D" || cid === "L" || Math.abs(qRaw) > 1e-12) {
            slabLoads[cid] = round6(qRaw);
          }
        });
        addStdSlab(rawStdFloors[sIdxS], snIds, {
          t: tSlab,
          mat: matA,
          loadMode: slLoadMode,
          loads: slabLoads
        });
        nFloorAreas++;
        return;
      }

      // (2) 竖向剪力墙：4 节点，2 点在 l-1 层，2 点在 l 层，且平面 (x,y) 上下对齐
      if (cNodes.length === 4 && lvls.every(function (lv) { return lv >= 0; })) {
        var minL = Math.min.apply(null, lvls), maxL = Math.max.apply(null, lvls);
        if (maxL - minL === 1) {
          var bots = cNodes.filter(function (_, i) { return lvls[i] === minL; });
          var tops = cNodes.filter(function (_, i) { return lvls[i] === maxL; });
          if (bots.length === 2 && tops.length === 2) {
            var aligned = (Math.hypot(bots[0].x - tops[0].x, nodeYOf(bots[0], hasZ) - nodeYOf(tops[0], hasZ)) <= xyTol &&
                           Math.hypot(bots[1].x - tops[1].x, nodeYOf(bots[1], hasZ) - nodeYOf(tops[1], hasZ)) <= xyTol) ||
                          (Math.hypot(bots[0].x - tops[1].x, nodeYOf(bots[0], hasZ) - nodeYOf(tops[1], hasZ)) <= xyTol &&
                           Math.hypot(bots[1].x - tops[0].x, nodeYOf(bots[1], hasZ) - nodeYOf(tops[0], hasZ)) <= xyTol);
            if (aligned) {
              var sIdxW = maxL - 1;
              var sn1 = registerFloorNode(sIdxW, tops[0], "top");
              var sn2 = registerFloorNode(sIdxW, tops[1], "top");
              if (minL === 0) {
                bots.forEach(function (bn) {
                  assignedNodeIds[bn.id] = true;
                  var matchSn = Math.hypot(bn.x - sn1.x, nodeYOf(bn, hasZ) - sn1.y) <= xyTol ? sn1 : sn2;
                  if (!nodeAnchorByOrigId[bn.id]) {
                    nodeAnchorByOrigId[bn.id] = { storyIdx: 0, storyId: rawStories[0].id, stdNodeId: matchSn.id, zEnd: "bot", x: matchSn.x, y: matchSn.y };
                  }
                });
              }
              addStdWall(rawStdFloors[sIdxW], sn1.id, sn2.id, {
                t: num((areaSec[a.id] || {}).t, 0.25),
                mat: areaMat[a.id] || DEFAULT_MAT_CONC,
                etype: a.etype || "shell",
                loads: aLoads
              });
              nFloorAreas++;
              return;
            }
          }
        }
      }

      // (3) 其余面/壳全部进入空间层
      spaceAreasRaw.push({ a: a, loads: aLoads });
    });

    // 7.3 节点荷载归入对应标准层或空间层
    var spaceNodeLoadsRaw = {};
    model.nodes.forEach(function (n) {
      var nls = extractNodeLoadsByCase(n.id, store, fbNodeLoads);
      var cids = Object.keys(nls);
      if (!cids.length) { return; }
      var anc = nodeAnchorByOrigId[n.id];
      if (anc && anc.zEnd === "top") {
        var sf = rawStdFloors[anc.storyIdx];
        cids.forEach(function (cid) {
          sf.nodeLoads[cid][anc.stdNodeId] = clone(nls[cid]);
        });
      } else {
        spaceNodeLoadsRaw[n.id] = nls;
      }
    });

    // 7.4 标准层同构指纹合并（并同步更新 nodeAnchorByOrigId 中的 stdNodeId 映射）
    var finalStdFloors = [];
    var fpToStdFloor = {};
    var storyNodeRemap = {}; // storyIdx -> { oldStdNodeId: newStdNodeId }

    rawStdFloors.forEach(function (sf, sIdx) {
      var fp = mergeStd ? stdFloorFingerprint(sf) : ("UNIQUE_" + sIdx);
      if (mergeStd && fpToStdFloor[fp]) {
        var targetSf = fpToStdFloor[fp];
        rawStories[sIdx].stdFloorId = targetSf.id;
        // 按 (x, y) 匹配旧 stdNodeId 到目标标准层的 stdNodeId
        var remap = {};
        sf.nodes.forEach(function (on) {
          for (var j = 0; j < targetSf.nodes.length; j++) {
            var tn = targetSf.nodes[j];
            if (Math.hypot(on.x - tn.x, on.y - tn.y) <= xyTol) {
              remap[on.id] = tn.id;
              break;
            }
          }
        });
        storyNodeRemap[sIdx] = remap;
      } else {
        sf.id = "SF" + (finalStdFloors.length + 1);
        sf.name = "标准层" + (finalStdFloors.length + 1);
        sf.color = STD_COLORS[finalStdFloors.length % STD_COLORS.length];
        finalStdFloors.push(sf);
        fpToStdFloor[fp] = sf;
        rawStories[sIdx].stdFloorId = sf.id;
      }
    });

    // 若合并发生，更新锚点与实例级节点约束覆盖表的 stdNodeId
    Object.keys(nodeAnchorByOrigId).forEach(function (oid) {
      var anc = nodeAnchorByOrigId[oid];
      var remap = storyNodeRemap[anc.storyIdx];
      if (remap && remap[anc.stdNodeId]) {
        anc.stdNodeId = remap[anc.stdNodeId];
      }
    });
    var nodeBcOverrides = {};
    rawBcOverrides.forEach(function (item) {
      var remap = storyNodeRemap[item.storyIdx];
      var snId = (remap && remap[item.stdNodeId]) ? remap[item.stdNodeId] : item.stdNodeId;
      var k = "story:" + item.storyId + ":" + snId + ":" + item.zEnd;
      nodeBcOverrides[k] = clone(item.bc);
    });

    // 若未识别出任何楼层，保底建 1 个空标准层 + 1F（所有构件都安全落入 spaceLayer）
    if (!finalStdFloors.length) {
      var emptySf = createEmptyStdFloor("SF1", "标准层1", 3.6, STD_COLORS[0]);
      finalStdFloors.push(emptySf);
      rawStories.push({
        id: "ST1", storyNo: 1, name: "1F", stdFloorId: "SF1",
        height: 3.6, baseElev: 0, topElev: 3.6, manualBaseElev: false,
        isBasement: false, slabAssumption: "rigid", seismicGrade: "inherit",
        exclusions: { columns: [], beams: [], walls: [], braces: [], slabs: [] }
      });
    }

    // 7.5 识别轴网
    var planPts = [];
    finalStdFloors.forEach(function (sf) {
      sf.nodes.forEach(function (n) { planPts.push({ x: n.x, y: n.y }); });
    });
    if (!planPts.length) {
      model.nodes.forEach(function (n) { planPts.push({ x: n.x, y: nodeYOf(n, hasZ) }); });
    }
    var inferredGrid = inferGridFromPoints(planPts, 0.05);

    var proj = {
      ver: 1,
      autoSlabSelfWeight: projAutoSlabSW,
      activeViewTarget: { kind: "std", id: finalStdFloors[0].id },
      activeStoryId: rawStories[0].id,
      grids: [inferredGrid],
      axisLines: [],
      stdFloors: finalStdFloors,
      storyAssembly: rawStories,
      spaceLayer: createEmptySpaceLayer(),
      nodeBcOverrides: nodeBcOverrides,
      acknowledgedNotices: {}
    };
    computeStoryElevations(proj);

    // 7.6 将全部未归入楼层的节点、杆件、面收容入 spaceLayer（优先锚定楼层节点）
    var origToSpaceNodeId = {};
    function makeRefForOrigNode(origId) {
      var anc = nodeAnchorByOrigId[origId];
      if (anc) {
        return { kind: "story", storyId: anc.storyId, stdNodeId: anc.stdNodeId, zEnd: anc.zEnd, dz: 0 };
      }
      if (!origToSpaceNodeId[origId]) {
        var on = nMap[origId];
        if (!on) { return null; }
        var spn = addSpaceNode(proj, on.x, nodeYOf(on, hasZ), nodeZOf(on, hasZ), on.bc, 1e-4);
        origToSpaceNodeId[origId] = spn.id;
      }
      return { kind: "space", nodeId: origToSpaceNodeId[origId] };
    }

    spaceMembersRaw.forEach(function (item) {
      var m = item.m;
      var aRef = makeRefForOrigNode(m.a);
      var bRef = makeRefForOrigNode(m.b);
      if (!aRef || !bRef) { return; }
      var dk = (state.memDesignKind && state.memDesignKind[m.id]) || (m.type === "col" ? "col" : (m.type === "beam" ? "beam" : "brace"));
      var spRel = memReleases[m.id] || null;
      addSpaceMember(proj, aRef, bRef, {
        kind: dk,
        mat: memMat[m.id] || DEFAULT_MAT_CONC,
        sec: memSec[m.id] || DEFAULT_BEAM_SEC,
        rebar: memRebar[m.id] || null,
        releaseA: !!(spRel && spRel.startM),
        releaseB: !!(spRel && spRel.endM),
        loads: item.loads
      });
    });

    spaceAreasRaw.forEach(function (item) {
      var a = item.a;
      var refs = (a.nodes || []).map(makeRefForOrigNode).filter(Boolean);
      if (refs.length < 3) { return; }
      addSpaceArea(proj, refs, {
        etype: a.etype || "shell",
        loadMode: a.loadMode || null,
        mat: areaMat[a.id] || DEFAULT_MAT_CONC,
        sec: areaSec[a.id] || { kind: "shell-thin", t: 0.2 },
        rebar: areaRebar[a.id] || null,
        loads: item.loads
      });
    });

    // 孤立自由节点（既不在任何平面层、也没被空间杆面引用）也收容进 spaceLayer，做到零丢失
    model.nodes.forEach(function (n) {
      if (!assignedNodeIds[n.id] && !origToSpaceNodeId[n.id]) {
        var spn = addSpaceNode(proj, n.x, nodeYOf(n, hasZ), nodeZOf(n, hasZ), n.bc, 1e-4);
        origToSpaceNodeId[n.id] = spn.id;
      }
    });

    // 归入空间层的节点荷载
    Object.keys(spaceNodeLoadsRaw).forEach(function (oid) {
      var nls = spaceNodeLoadsRaw[oid];
      var spId = origToSpaceNodeId[oid];
      if (!spId) {
        var on = nMap[+oid];
        if (on) {
          var spn = addSpaceNode(proj, on.x, nodeYOf(on, hasZ), nodeZOf(on, hasZ), on.bc, 1e-4);
          spId = spn.id;
          origToSpaceNodeId[oid] = spId;
        }
      }
      if (!spId) { return; }
      Object.keys(nls).forEach(function (cid) {
        proj.spaceLayer.nodeLoads[cid][spId] = clone(nls[cid]);
      });
    });

    return {
      yjkProject: proj,
      summary: {
        nStdFloors: proj.stdFloors.length,
        nStories: proj.storyAssembly.length,
        nFloorMembers: nFloorMembers,
        nFloorAreas: nFloorAreas,
        nSpaceNodes: proj.spaceLayer.nodes.length,
        nSpaceMembers: proj.spaceLayer.members.length,
        nSpaceAreas: proj.spaceLayer.areas.length,
        levels: levelZs
      }
    };
  }

  /* ==================== 导出 API ==================== */

  /**
   * 自由 3D 模型闭合梁格自动识别导荷板（按标高层平面提取最小闭合多边形，自动跳过已有面/板）
   */
  function autoDetectFreeSlabs(model, opts) {
    opts = opts || {};
    if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.members)) { return []; }
    var tol = Math.max(0.02, num(opts.tol, 0.08));
    var nMap = {};
    model.nodes.forEach(function (n) { nMap[n.id] = n; });
    function nZ(n) { return isFinite(n.z) ? Number(n.z) : (isFinite(n.y) ? Number(n.y) : 0); }
    function nY(n) { return isFinite(n.z) ? Number(n.y || 0) : 0; }

    // 收集目标标高列表（指定 elevZ 则仅检测该层，否则扫描全部含水平梁的楼层标高）
    var targetZs = [];
    if (opts.elevZ != null && isFinite(Number(opts.elevZ))) {
      targetZs.push(Number(opts.elevZ));
    } else {
      model.members.forEach(function (m) {
        if (m.isWallEmbed) { return; }
        var A = nMap[m.a], B = nMap[m.b];
        if (!A || !B) { return; }
        var zA = nZ(A), zB = nZ(B);
        if (Math.abs(zA - zB) > tol) { return; }
        if (Math.hypot(B.x - A.x, nY(B) - nY(A)) < 0.2) { return; }
        var zMid = 0.5 * (zA + zB);
        if (zMid < 0.05 && opts.includeGround !== true) { return; }
        if (!targetZs.some(function (z0) { return Math.abs(z0 - zMid) <= tol; })) {
          targetZs.push(zMid);
        }
      });
      targetZs.sort(function (a, b) { return a - b; });
    }

    // 已有面单元节点集合签名（防重复生板）
    var existKeys = {};
    (model.areas || []).forEach(function (a) {
      if (!a || !a.nodes || a.nodes.length < 3) { return; }
      var k = a.nodes.slice().sort(function (x, y) { return x - y; }).join(",");
      existKeys[k] = true;
    });

    var detected = [];
    targetZs.forEach(function (zE) {
      var sfFake = { nodes: [], beams: [], walls: [], slabs: [] };
      var idUsed = {};
      model.members.forEach(function (m) {
        if (m.isWallEmbed) { return; }
        var A = nMap[m.a], B = nMap[m.b];
        if (!A || !B) { return; }
        var zA = nZ(A), zB = nZ(B);
        if (Math.abs(zA - zE) > tol || Math.abs(zB - zE) > tol) { return; }
        if (Math.hypot(B.x - A.x, nY(B) - nY(A)) < 0.15) { return; }
        if (!idUsed[A.id]) { idUsed[A.id] = true; sfFake.nodes.push({ id: String(A.id), x: A.x, y: nY(A) }); }
        if (!idUsed[B.id]) { idUsed[B.id] = true; sfFake.nodes.push({ id: String(B.id), x: B.x, y: nY(B) }); }
        sfFake.beams.push({ id: "M" + m.id, a: String(A.id), b: String(B.id) });
      });
      if (sfFake.beams.length < 3) { return; }
      var added = autoDetectSlabs(sfFake, {
        t: num(opts.t, 0.12),
        slabLoadMode: opts.loadMode || "twoWay"
      });
      added.forEach(function (sl) {
        var nids = (sl.nodeIds || []).map(Number).filter(function (id) { return !!nMap[id]; });
        if (nids.length < 3) { return; }
        var k = nids.slice().sort(function (x, y) { return x - y; }).join(",");
        if (existKeys[k]) { return; }
        existKeys[k] = true;
        detected.push({ nodeIds: nids, zElev: zE, t: sl.t, loadMode: sl.loadMode || "twoWay" });
      });
    });
    return detected;
  }

  var FrameYJK = {
    version: "1.0.0",
    CASE_IDS: CASE_IDS,
    STD_COLORS: STD_COLORS,
    DEFAULT_MAT_CONC: DEFAULT_MAT_CONC,
    DEFAULT_MAT_STEEL: DEFAULT_MAT_STEEL,
    DEFAULT_COL_SEC: DEFAULT_COL_SEC,
    DEFAULT_BEAM_SEC: DEFAULT_BEAM_SEC,
    DEFAULT_SUBBEAM_SEC: DEFAULT_SUBBEAM_SEC,
    DEFAULT_BRACE_SEC: DEFAULT_BRACE_SEC,
    DEFAULT_REBAR: DEFAULT_REBAR,

    createGrid: createGrid,
    createEmptyStdFloor: createEmptyStdFloor,
    createEmptySpaceLayer: createEmptySpaceLayer,
    createDefaultProject: createDefaultProject,
    normalizeProject: normalizeProject,
    computeStoryElevations: computeStoryElevations,

    gridLinesOf: gridLinesOf,
    gridIntersections: gridIntersections,

    stdFloorById: stdFloorById,
    storyById: storyById,
    findOrAddStdNode: findOrAddStdNode,
    addStdFloor: addStdFloor,
    cloneStdFloor: cloneStdFloor,
    moveStdFloor: moveStdFloor,
    reorderStdFloor: reorderStdFloor,
    sortStdFloorsByElevation: sortStdFloorsByElevation,
    renameStdFloor: renameStdFloor,
    clearStdFloor: clearStdFloor,
    deleteStdFloor: deleteStdFloor,
    addAxisLine: addAxisLine,
    offsetAxisLine: offsetAxisLine,
    deleteAxisLines: deleteAxisLines,
    generateNodesFromGridIntersections: generateNodesFromGridIntersections,
    addStdColumn: addStdColumn,
    addStdBeam: addStdBeam,
    addStdBeamAutoSplit: addStdBeamAutoSplit,
    subdivideStdBeam: subdivideStdBeam,
    splitStdBeamAtNodes: splitStdBeamAtNodes,
    splitLoadListForInterval: splitLoadListForInterval,
    setStoryMemberLoadOverride: setStoryMemberLoadOverride,
    clearStoryMemberLoadOverride: clearStoryMemberLoadOverride,
    setStoryNodeLoadOverride: setStoryNodeLoadOverride,
    getStoryMemberOverride: getStoryMemberOverride,
    setStoryMemberOverride: setStoryMemberOverride,
    clearStoryMemberOverride: clearStoryMemberOverride,
    getStorySlabOverride: getStorySlabOverride,
    setStorySlabOverride: setStorySlabOverride,
    clearStorySlabOverride: clearStorySlabOverride,
    getStoryWallOverride: getStoryWallOverride,
    setStoryWallOverride: setStoryWallOverride,
    clearStoryWallOverride: clearStoryWallOverride,
    toggleStoryItemExclusion: toggleStoryItemExclusion,
    cleanupOrphanStoryOverrides: cleanupOrphanStoryOverrides,
    getStoryOverridesSummary: getStoryOverridesSummary,
    addStdWall: addStdWall,
    addStdWallAutoSplit: addStdWallAutoSplit,
    addWallOpening: addWallOpening,
    addStdBrace: addStdBrace,
    addStdSlab: addStdSlab,
    planarizeStdFloorEdges: planarizeStdFloorEdges,
    autoDetectSlabs: autoDetectSlabs,
    populateStdFloorFromGrid: populateStdFloorFromGrid,
    deleteStdNodes: deleteStdNodes,
    pruneOrphanStdNodes: pruneOrphanStdNodes,
    deleteStdSelection: deleteStdSelection,
    moveStdSelection: moveStdSelection,
    copyStdSelection: copyStdSelection,
    mirrorStdSelection: mirrorStdSelection,

    addSpaceNode: addSpaceNode,
    addSpaceMember: addSpaceMember,
    addSpaceArea: addSpaceArea,
    updateSpaceNode: updateSpaceNode,
    updateSpaceMember: updateSpaceMember,
    deleteSpaceNode: deleteSpaceNode,
    deleteSpaceMember: deleteSpaceMember,
    deleteSpaceArea: deleteSpaceArea,
    transformSpaceNodes: transformSpaceNodes,
    clearSpaceLayer: clearSpaceLayer,
    detachMemberToSpace: detachMemberToSpace,

    computeSlabEdgeSegments: computeSlabEdgeSegments,
    findCollinearSubBeamsOnEdge: findCollinearSubBeamsOnEdge,
    clipEdgeSegmentsToBeam: clipEdgeSegmentsToBeam,
    integrateEdgeSegmentsInterval: integrateEdgeSegmentsInterval,
    computeStdFloorSlabTransfer: computeStdFloorSlabTransfer,
    autoDetectFreeSlabs: autoDetectFreeSlabs,
    slabSelfWeight: slabSelfWeight,
    effectiveSlabD: effectiveSlabD,
    compile: compile,
    diagnoseModel: diagnoseModel,
    nodeOverrideKey: nodeOverrideKey,
    setNodeBcOverride: setNodeBcOverride,
    clearNodeBcOverride: clearNodeBcOverride,
    analyzeModelForReverse: analyzeModelForReverse,
    fromFreeModel: fromFreeModel
  };

  global.FrameYJK = FrameYJK;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = FrameYJK;
  }
})(typeof window !== "undefined" ? window : globalThis);
