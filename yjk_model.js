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
      spaceLayer: createEmptySpaceLayer()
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
    var slab = {
      id: opts.id || nextId("S", sf.slabs),
      nodeIds: ids,
      t: Math.max(0.05, num(opts.t, 0.12)),
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      loadMode: opts.loadMode || "twoWay",
      diaphragm: opts.diaphragm || "inherit",
      loads: Object.assign({ D: -5.0, L: -2.0 }, opts.loads || {})
    };
    sf.slabs.push(slab);
    return slab;
  }

  // 自动识别由梁/墙围合的最小闭合平面房间（3/4 边形）并生成楼板
  function autoDetectSlabs(sf, opts) {
    opts = opts || {};
    var nMap = {};
    sf.nodes.forEach(function (n) { nMap[n.id] = n; });
    var adj = {};
    function link(u, v) {
      if (u === v || !nMap[u] || !nMap[v]) { return; }
      if (!adj[u]) { adj[u] = []; }
      if (!adj[v]) { adj[v] = []; }
      if (adj[u].indexOf(v) < 0) { adj[u].push(v); }
      if (adj[v].indexOf(u) < 0) { adj[v].push(u); }
    }
    (sf.beams || []).forEach(function (b) { link(b.a, b.b); });
    (sf.walls || []).forEach(function (w) { link(w.a, w.b); });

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
    var created = [];
    halfEdges.forEach(function (he) {
      if (visited[he]) { return; }
      var parts = he.split(">"), u0 = parts[0], v0 = parts[1];
      var face = [u0];
      var curU = u0, curV = v0, guard = 0;
      while (guard++ < 32) {
        var key = curU + ">" + curV;
        if (visited[key]) { break; }
        visited[key] = true;
        if (curV === u0) { break; }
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
      if (face.length === 3 || face.length === 4) {
        var pts = face.map(function (id) { return nMap[id]; });
        var area = polySignedArea2D(pts);
        if (area > 0.05) {
          var before = sf.slabs.length;
          var sl = addStdSlab(sf, face, opts);
          if (sl && sf.slabs.length > before) { created.push(sl); }
        }
      }
    });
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
    proj.stdFloors.push(cp);
    return cp;
  }

  function addSpaceNode(proj, x, y, z, bc, tol) {
    tol = num(tol, 1e-3);
    x = round6(num(x, 0)); y = round6(num(y, 0)); z = round6(num(z, 0));
    var nodes = proj.spaceLayer.nodes;
    for (var i = 0; i < nodes.length; i++) {
      if (Math.hypot(nodes[i].x - x, nodes[i].y - y, nodes[i].z - z) <= tol) {
        if (bc) { nodes[i].bc = mergeBC(nodes[i].bc, bc); }
        return nodes[i];
      }
    }
    var nd = { id: nextId("SPN", nodes), x: x, y: y, z: z, bc: normBC(bc) };
    nodes.push(nd);
    return nd;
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
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      sec: clone(opts.sec || { kind: "shell-thin", t: num(opts.t, 0.15) }),
      rebar: opts.rebar ? clone(opts.rebar) : null,
      loads: opts.loads ? clone(opts.loads) : {}
    };
    proj.spaceLayer.areas.push(a);
    return a;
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
      spaceLayer: createEmptySpaceLayer()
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
      members: {},
      areas: {},
      storyNodes: {},
      spaceNodes: {}
    };
    var nodeStoryMap = {};
    var memberStoryMap = {};
    var areaStoryMap = {};
    var storiesMeta = [];
    var diaphragms = [];

    // 空间哈希共节点器
    var buckets = {};
    var nodeById = {};
    function bKey(ix, iy, iz) { return ix + "," + iy + "," + iz; }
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
        if (bc) { ex.bc = mergeBC(ex.bc, bc); }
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
      if (meta) { compileMap.nodes[nd.id] = meta; }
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
    var totalSlabLoadD = 0, totalSlabLoadL = 0;

    // 5.1 逐自然层自下而上展开
    proj.storyAssembly.forEach(function (st, stIdx) {
      var sf = stdFloorById(proj, st.stdFloorId);
      if (!sf) { return; }
      var excl = st.exclusions || {};
      var isExcl = function (kind, id) { return Array.isArray(excl[kind]) && excl[kind].indexOf(id) >= 0; };

      var stdNodeMap = {};
      sf.nodes.forEach(function (n) { stdNodeMap[n.id] = n; });

      var topIds = {}, botIds = {};
      compileMap.storyNodes[st.id] = { top: topIds, bot: botIds };

      var storyNodeSet = {};
      var storyMemberIds = [];
      var storyAreaIds = [];
      var slabNodeSet = {};
      var slabWeightD = 0, slabWeightL = 0;

      function ensureTopNode(stdNodeId, dzExtra) {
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
      }

      function ensureBotNode(stdNodeId, dzExtra, defaultGroundFix, overrideBC) {
        var sn = stdNodeMap[stdNodeId];
        if (!sn) { return null; }
        var zBot = st.baseElev + num(dzExtra, 0);
        var isGround = (stIdx === 0 || Math.abs(zBot - minBaseElev) <= tol);
        var bcUse = overrideBC || (defaultGroundFix && isGround ? FIXED_BC : null);
        if (Math.abs(num(dzExtra, 0)) <= 1e-9 && botIds[stdNodeId]) {
          var existing = nodeById[botIds[stdNodeId]];
          if (bcUse) { existing.bc = mergeBC(existing.bc, bcUse); }
          return existing;
        }
        var nd = getOrCreateNode(sn.x, sn.y, zBot, bcUse, {
          source: isGround ? "storyBase" : "story", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, stdNodeId: stdNodeId, zEnd: "bot"
        });
        if (Math.abs(num(dzExtra, 0)) <= 1e-9) { botIds[stdNodeId] = nd.id; }
        if (!nodeStoryMap[nd.id]) {
          nodeStoryMap[nd.id] = { storyNo: isGround ? 0 : st.storyNo - 1, storyId: st.id, isSpace: false };
        }
        return nd;
      }

      // (a) 预先为标准层节点实例化顶标高节点（保证无柱梁孤点也能保留）
      sf.nodes.forEach(function (sn) { ensureTopNode(sn.id, 0); });

      // (b) 柱生成（自动复用下层柱顶节点；底层落地默认固接）
      (sf.columns || []).forEach(function (col) {
        if (isExcl("columns", col.id)) { return; }
        var nBot = ensureBotNode(col.nodeId, col.dzBot, true, col.overrideBaseBC);
        var nTop = ensureTopNode(col.nodeId, col.dzTop);
        if (!nBot || !nTop) { return; }
        var m = addCompiledMember(
          nBot.id, nTop.id, "col", "col",
          col.mat, col.sec, col.rebar, col.stiffFactor, col.loads,
          { source: "stdCol", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: col.id },
          { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "col" }
        );
        if (m) {
          storyMemberIds.push(m.id);
          if (col.releaseBot || col.releaseTop) {
            memReleases[m.id] = { startM: !!col.releaseBot, endM: !!col.releaseTop };
          }
          if (Math.abs(num(col.eccX, 0)) > 1e-6 || Math.abs(num(col.eccY, 0)) > 1e-6) {
            var ex = num(col.eccX, 0), ey = num(col.eccY, 0);
            memEcc[m.id] = { dxA: ex, dyA: ey, dzA: 0, dxB: ex, dyB: ey, dzB: 0 };
          }
        }
      });

      // (c) 梁生成 + 记录边到梁的映射（用于楼板导荷）
      var edgeBeamMap = {}; // "nMin|nMax" -> { mid, aId, bId, L }
      (sf.beams || []).forEach(function (bm) {
        if (isExcl("beams", bm.id)) { return; }
        var nA = ensureTopNode(bm.a, bm.dzA);
        var nB = ensureTopNode(bm.b, bm.dzB);
        if (!nA || !nB) { return; }
        var m = addCompiledMember(
          nA.id, nB.id, "beam", "beam",
          bm.mat, bm.sec, bm.rebar, null, bm.loads,
          { source: "stdBeam", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: bm.id },
          { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: bm.role === "sub" ? "subbeam" : "beam" }
        );
        if (m) {
          storyMemberIds.push(m.id);
          if (bm.releaseA || bm.releaseB) {
            memReleases[m.id] = { startM: !!bm.releaseA, endM: !!bm.releaseB };
          }
          if (bm.ecc && (bm.ecc.dxA || bm.ecc.dyA || bm.ecc.dzA || bm.ecc.dxB || bm.ecc.dyB || bm.ecc.dzB)) {
            memEcc[m.id] = clone(bm.ecc);
          }
          var ek = Math.min(nA.id, nB.id) + "|" + Math.max(nA.id, nB.id);
          edgeBeamMap[ek] = { mid: m.id, aId: nA.id, bId: nB.id, L: m.L };
        }
      });

      // (d) 剪力墙生成（竖向共面 6DOF shell；若墙身含门窗洞口，自动切分为墙肢 + 顶连梁 + 窗台墙）
      (sf.walls || []).forEach(function (wl) {
        if (isExcl("walls", wl.id)) { return; }
        var bA = ensureBotNode(wl.a, wl.dzBot, true, null);
        var bB = ensureBotNode(wl.b, wl.dzBot, true, null);
        var tB = ensureTopNode(wl.b, wl.dzTop);
        var tA = ensureTopNode(wl.a, wl.dzTop);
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
        var bcBaseW = isGroundW ? FIXED_BC : null;

        if (!validOps.length || Lw < 1.0) {
          var a = addCompiledArea(
            [bA.id, bB.id, tB.id, tA.id], wl.etype || "shell",
            wl.mat, { kind: "shell-thin", t: num(wl.t, 0.25) }, null, wl.loads,
            { source: "stdWall", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id },
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "wall" }
          );
          if (a) { storyAreaIds.push(a.id); }
          return;
        }

        // 含洞口剪力墙：沿墙长切分实墙肢 + 洞顶连梁（自动设置 isCouplingBeam 与刚度折减）+ 窗台墙
        var uxW = (bB.x - bA.x) / Lw, uyW = (bB.y - bA.y) / Lw;
        function wallPt(sDist, zRel, isBotBase) {
          var px = bA.x + uxW * sDist, py = bA.y + uyW * sDist, pz = bA.z + zRel;
          var ndW = getOrCreateNode(px, py, pz, isBotBase ? bcBaseW : null, {
            source: "story", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, wallId: wl.id
          });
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
          var ap = addCompiledArea(
            [p00.id, p10.id, p11.id, p01.id], wl.etype || "shell",
            wl.mat, { kind: "shell-thin", t: num(wl.t, 0.25) }, null, wl.loads,
            { source: "stdWall", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id, subKind: subKind },
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "wall" }
          );
          if (ap) { storyAreaIds.push(ap.id); }
          // 实墙肢顶部嵌入暗梁（与洞顶连梁连续，将连梁端弯矩可靠传递至墙肢壳单元平面内拉压应力）
          if (subKind === "pier" && Math.abs(z1 - Hw) <= tol) {
            var mEmb = addCompiledMember(
              p01.id, p11.id, "beam", null,
              wl.mat, { type: "rect", b: num(wl.t, 0.25), h: Math.min(0.6, Math.max(0.3, Hw * 0.15)) }, null, null, null,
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
          // 左侧实墙肢
          emitWallPanel(cursor, s0, 0, Hw, "pier");
          // 窗台下墙（若有）
          if (z0 > 0.15) { emitWallPanel(s0, s1, 0, z0, "sill"); }
          // 洞顶连梁（以框架连梁单元连接左右墙肢顶部节点，支持连梁刚度折减与规范连梁配筋）
          var hCpl = Math.max(0.25, Hw - z1);
          var nCL = wallPt(s0, Hw, false), nCR = wallPt(s1, Hw, false);
          var mCpl = addCompiledMember(
            nCL.id, nCR.id, "beam", "coupling",
            wl.mat, { type: "rect", b: num(wl.t, 0.25), h: round6(hCpl) }, null, null, null,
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
        // 末尾右侧实墙肢
        emitWallPanel(cursor, Lw, 0, Hw, "pier");
      });

      // (e) 层内斜撑
      (sf.braces || []).forEach(function (br) {
        if (isExcl("braces", br.id)) { return; }
        var nA = br.a.zEnd === "bot" ? ensureBotNode(br.a.nodeId, br.a.dz, false, null) : ensureTopNode(br.a.nodeId, br.a.dz);
        var nB = br.b.zEnd === "bot" ? ensureBotNode(br.b.nodeId, br.b.dz, false, null) : ensureTopNode(br.b.nodeId, br.b.dz);
        if (!nA || !nB) { return; }
        var m = addCompiledMember(
          nA.id, nB.id, "user", "brace",
          br.mat, br.sec, br.rebar, null, br.loads,
          { source: "stdBrace", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: br.id },
          { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "brace" }
        );
        if (m) { storyMemberIds.push(m.id); }
      });

      // (f) 楼板处理：导荷到周边梁（默认）或有限元壳 + 竖向重力导荷兜底
      (sf.slabs || []).forEach(function (slab) {
        if (isExcl("slabs", slab.id)) { return; }
        var cornerNodes = slab.nodeIds.map(function (snid) { return ensureTopNode(snid, 0); }).filter(Boolean);
        if (cornerNodes.length < 3) { return; }
        cornerNodes.forEach(function (cn) { slabNodeSet[cn.id] = true; });

        var pts2 = cornerNodes.map(function (cn) { return { x: cn.x, y: cn.y, nid: cn.id }; });
        var mode = slab.loadMode || "twoWay";

        if (mode === "femShell") {
          var shellLoads = {};
          var slLds = slab.loads || {};
          var polyA = Math.abs(polySignedArea2D(pts2));
          CASE_IDS.forEach(function (cid) {
            var qv = num(slLds[cid], 0);
            if (Math.abs(qv) > 1e-12) {
              shellLoads[cid] = { qx: 0, qy: 0, qz: qv, isSurface: true };
              if (cid === "D") { slabWeightD += Math.abs(qv * polyA); totalSlabLoadD += Math.abs(qv * polyA); }
              if (cid === "L") { slabWeightL += Math.abs(qv * polyA); totalSlabLoadL += Math.abs(qv * polyA); }
            }
          });
          var a = addCompiledArea(
            cornerNodes.map(function (cn) { return cn.id; }), "shell",
            slab.mat || DEFAULT_MAT_CONC, { kind: "shell-thin", t: num(slab.t, 0.12) }, null, shellLoads,
            { source: "stdSlab", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: slab.id },
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "slab" }
          );
          if (a) { storyAreaIds.push(a.id); }
          return;
        }

        // 将各工况楼面面荷载（D/L 等）导荷到周边梁（无梁边均分到端点节点，保证 100% 静力守恒）
        var distMode = mode;
        var slabLoads = slab.loads || {};
        CASE_IDS.forEach(function (cid) {
          var qv = num(slabLoads[cid], 0);
          if (Math.abs(qv) <= 1e-12) { return; }
          var dist = computeSlabEdgeSegments(pts2, qv, distMode);
          if (cid === "D") { slabWeightD += Math.abs(dist.totalF); totalSlabLoadD += Math.abs(dist.totalF); }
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
              // 无梁边（例如剪力墙顶或自由悬挑边）：把该边分担荷载等分到两端节点，避免竖向力丢失
              addNodeFz(loadCaseStore[cid], n1.id, 0.5 * e.force);
              addNodeFz(loadCaseStore[cid], n2.id, 0.5 * e.force);
            }
          });
        });
      });

      // (g) 标准层节点荷载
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
      var diagNodeIds = Object.keys(slabNodeSet).length >= 3
        ? Object.keys(slabNodeSet).map(Number)
        : storyNodeIds.slice();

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

      if ((st.slabAssumption || "rigid") === "rigid" && diagNodeIds.length >= 2) {
        diaphragms.push({
          storyId: st.id,
          storyNo: st.storyNo,
          name: st.name,
          z: st.topElev,
          mode: "rigid",
          nodeIds: diagNodeIds
        });
      }
    });

    // 5.2 空间层展开与语义锚定合并
    var spaceNodeIds = [];
    var spaceMemberIds = [];
    var spaceAreaIds = [];
    var sl = proj.spaceLayer || createEmptySpaceLayer();

    if (sl.visible !== false) {
      var spNodeLookup = {};
      (sl.nodes || []).forEach(function (sn) {
        spNodeLookup[sn.id] = sn;
        var nd = getOrCreateNode(sn.x, sn.y, sn.z, sn.bc, {
          source: "space", spaceNodeId: sn.id
        });
        compileMap.spaceNodes[sn.id] = nd.id;
        if (!nodeStoryMap[nd.id]) {
          nodeStoryMap[nd.id] = { storyNo: 0, storyId: null, isSpace: true };
          spaceNodeIds.push(nd.id);
        }
      });

      function resolveRef(ref) {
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
          var stMap = compileMap.storyNodes[ref.storyId];
          var zEnd = ref.zEnd === "bot" ? "bot" : "top";
          var dz = num(ref.dz, 0);
          if (stMap && stMap[zEnd] && stMap[zEnd][ref.stdNodeId]) {
            var baseNode = nodeById[stMap[zEnd][ref.stdNodeId]];
            if (Math.abs(dz) <= 1e-6) { return baseNode; }
            return getOrCreateNode(baseNode.x, baseNode.y, baseNode.z + dz, null, {
              source: "space", anchor: clone(ref)
            });
          }
          // 兜底：若目标自然层未生成该节点，从 storyAssembly + stdFloor 计算坐标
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
        var nA = resolveRef(sm.aRef);
        var nB = resolveRef(sm.bRef);
        if (!nA || !nB) { return; }
        var kind = sm.kind || "brace";
        var mType = kind === "col" ? "col" : (kind === "beam" ? "beam" : "user");
        var m = addCompiledMember(
          nA.id, nB.id, mType, kind,
          sm.mat, sm.sec, sm.rebar, null, sm.loads,
          { source: "space", spaceMemberId: sm.id },
          { storyNo: 0, storyId: null, isSpace: true, kind: kind }
        );
        if (m) { spaceMemberIds.push(m.id); }
      });

      (sl.areas || []).forEach(function (sa) {
        var cNodes = (sa.nodeRefs || []).map(resolveRef).filter(Boolean);
        if (cNodes.length < 3) { return; }
        if (sa.etype === "skin") {
          // 空间蒙皮：仅按面积均分面荷载到角点，不加刚度单元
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
        if (a) { spaceAreaIds.push(a.id); }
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
        slabLoadTotalL: round3(totalSlabLoadL)
      }
    };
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
        { kind: "col", mat: col.mat, sec: col.sec, rebar: col.rebar, loads: col.loads }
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

    // 统计每层水平梁数、支座数
    var candidateLevels = clusters.map(function (c, idx) {
      var nSet = {};
      c.nodeIds.forEach(function (id) { nSet[id] = true; });
      var hBeams = 0, supCount = 0;
      c.nodeIds.forEach(function (id) {
        var bc = nMap[id] && nMap[id].bc;
        if (bc && (bc.ux || bc.uy || bc.uz)) { supCount++; }
      });
      (model.members || []).forEach(function (m) {
        if (nSet[m.a] && nSet[m.b]) { hBeams++; }
      });
      var isBase = (idx === 0);
      // 自动选中规则：底层 或 存在水平梁 或 节点数 >= 4（排除网架孤立顶点等非楼层标高）
      var selected = isBase || hBeams > 0 || (c.nodeIds.length >= 4 && clusters.length <= 20);
      return {
        z: round6(c.z),
        nodeCount: c.nodeIds.length,
        horizBeamCount: hBeams,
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
      var edge = p1 < p2 ? (p1 + "-" + p2) : (p2 + "-" + p1);
      return edge + "|" + b.role + "|" + secKey(b.sec) + "|" + matKey(b.mat) + "|" + loadsKey(b.loads);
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
      return s.nodeIds.map(ptKey).sort().join("+") + "|" + round3(s.t) + "|" + s.loadMode + "|" + JSON.stringify(s.loads || {});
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

  function extractMemberLoadsByCase(mid, store, fallbackMemLoads) {
    var out = emptyCaseLoads();
    var found = false;
    if (store) {
      CASE_IDS.forEach(function (cid) {
        var arr = store[cid] && store[cid].memLoads && store[cid].memLoads[mid];
        if (Array.isArray(arr) && arr.length) {
          // 排除自重临时项
          out[cid] = clone(arr.filter(function (x) { return x && !x._selfWeight; }));
          if (out[cid].length) { found = true; }
        }
      });
    }
    if (!found && fallbackMemLoads && Array.isArray(fallbackMemLoads[mid]) && fallbackMemLoads[mid].length) {
      out.D = clone(fallbackMemLoads[mid].filter(function (x) { return x && !x._selfWeight; }));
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
    } else {
      levelZs = analysis.candidateLevels.filter(function (c) { return c.selected; }).map(function (c) { return c.z; });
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
    var areaMat = state.areaMat || {}, areaSec = state.areaSec || {}, areaRebar = state.areaRebar || {};
    var store = state.loadCaseStore || null;
    var fbMemLoads = state.memLoads || {}, fbNodeLoads = state.nodeLoads || {}, fbAreaLoads = state.areaLoads || {};

    var spaceMembersRaw = [];
    var spaceAreasRaw = [];
    var nFloorMembers = 0, nFloorAreas = 0;

    function registerFloorNode(storyIdx, origNode, zEnd) {
      var sf = rawStdFloors[storyIdx];
      var x = round6(origNode.x), y = round6(nodeYOf(origNode, hasZ));
      var sn = findOrAddStdNode(sf, x, y, { bc: zEnd === "top" ? origNode.bc : null }, xyTol);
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
      var mLoads = extractMemberLoadsByCase(m.id, store, fbMemLoads);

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
        // 若下节点是 0 层（地面），记住锚定为 ST1 bot
        if (Math.min(lA, lB) === 0) {
          assignedNodeIds[loN.id] = true;
          if (!nodeAnchorByOrigId[loN.id]) {
            nodeAnchorByOrigId[loN.id] = { storyIdx: 0, storyId: rawStories[0].id, stdNodeId: snTop.id, zEnd: "bot", x: snTop.x, y: snTop.y };
          }
        } else {
          registerFloorNode(sIdxC - 1, loN, "top");
        }
        addStdColumn(rawStdFloors[sIdxC], snTop.id, {
          mat: memMat[m.id] || DEFAULT_MAT_CONC,
          sec: memSec[m.id] || DEFAULT_COL_SEC,
          rebar: memRebar[m.id] || null,
          stiffFactor: memStiff[m.id] || null,
          overrideBaseBC: Math.min(lA, lB) === 0 ? loN.bc : null,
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
        var secA = areaSec[a.id] || { t: 0.12 };
        var slabLoads = {};
        CASE_IDS.forEach(function (cid) {
          if (aLoads[cid] && Math.abs(num(aLoads[cid].qz, 0)) > 1e-12) {
            slabLoads[cid] = num(aLoads[cid].qz, 0);
          }
        });
        addStdSlab(rawStdFloors[sIdxS], snIds, {
          t: num(secA.t, 0.12),
          mat: areaMat[a.id] || DEFAULT_MAT_CONC,
          loadMode: "femShell",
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

    // 若合并发生，更新锚点 stdNodeId
    Object.keys(nodeAnchorByOrigId).forEach(function (oid) {
      var anc = nodeAnchorByOrigId[oid];
      var remap = storyNodeRemap[anc.storyIdx];
      if (remap && remap[anc.stdNodeId]) {
        anc.stdNodeId = remap[anc.stdNodeId];
      }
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
      activeViewTarget: { kind: "std", id: finalStdFloors[0].id },
      activeStoryId: rawStories[0].id,
      grids: [inferredGrid],
      axisLines: [],
      stdFloors: finalStdFloors,
      storyAssembly: rawStories,
      spaceLayer: createEmptySpaceLayer()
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
      addSpaceMember(proj, aRef, bRef, {
        kind: dk,
        mat: memMat[m.id] || DEFAULT_MAT_CONC,
        sec: memSec[m.id] || DEFAULT_BEAM_SEC,
        rebar: memRebar[m.id] || null,
        loads: item.loads
      });
    });

    spaceAreasRaw.forEach(function (item) {
      var a = item.a;
      var refs = (a.nodes || []).map(makeRefForOrigNode).filter(Boolean);
      if (refs.length < 3) { return; }
      addSpaceArea(proj, refs, {
        etype: a.etype || "shell",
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
    addStdColumn: addStdColumn,
    addStdBeam: addStdBeam,
    addStdWall: addStdWall,
    addWallOpening: addWallOpening,
    addStdBrace: addStdBrace,
    addStdSlab: addStdSlab,
    autoDetectSlabs: autoDetectSlabs,
    populateStdFloorFromGrid: populateStdFloorFromGrid,

    addSpaceNode: addSpaceNode,
    addSpaceMember: addSpaceMember,
    addSpaceArea: addSpaceArea,
    detachMemberToSpace: detachMemberToSpace,

    computeSlabEdgeSegments: computeSlabEdgeSegments,
    compile: compile,
    analyzeModelForReverse: analyzeModelForReverse,
    fromFreeModel: fromFreeModel
  };

  global.FrameYJK = FrameYJK;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = FrameYJK;
  }
})(typeof window !== "undefined" ? window : globalThis);
