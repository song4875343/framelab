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
  function normMatLabel(raw) {
    if (typeof raw === "string" && raw.trim()) { return raw.trim(); }
    if (raw && typeof raw === "object" && raw.label) { return String(raw.label).trim() || "C30"; }
    return "C30";
  }
  function matSpecFromLabel(label) {
    var k = normMatLabel(label).toUpperCase();
    if (k === "Q235" || k === "Q345" || k === "Q355") { return { label: k, E: 2.06e8, nu: 0.30 }; }
    if (k === "AL6061") { return { label: "AL6061", E: 6.9e7, nu: 0.33 }; }
    if (k === "C25") { return { label: "C25", E: 2.80e7, nu: 0.20 }; }
    if (k === "C35") { return { label: "C35", E: 3.15e7, nu: 0.20 }; }
    if (k === "C40") { return { label: "C40", E: 3.25e7, nu: 0.20 }; }
    if (k === "C45") { return { label: "C45", E: 3.35e7, nu: 0.20 }; }
    if (k === "C50") { return { label: "C50", E: 3.45e7, nu: 0.20 }; }
    if (k === "C55") { return { label: "C55", E: 3.55e7, nu: 0.20 }; }
    if (k === "C60") { return { label: "C60", E: 3.60e7, nu: 0.20 }; }
    return { label: "C30", E: 3.0e7, nu: 0.20 };
  }
  function isConcMatObj(mat) {
    var lbl = String((mat && mat.label) || "C30").toUpperCase();
    return /^C\d/.test(lbl) || lbl.indexOf("混凝土") >= 0 || lbl.indexOf("CONC") >= 0;
  }
  function resolveStoryMat(st, itemMat) {
    if (!st || !st.matOverride || !st.mat) { return itemMat; }
    var stMat = matSpecFromLabel(st.mat);
    if (isConcMatObj(stMat) && itemMat && !isConcMatObj(itemMat)) { return itemMat; }
    return stMat;
  }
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

  function round2(v) {
    return Math.round((v || 0) * 100) / 100;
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

  var DEFAULT_LOAD_TEMPLATES = {
    walls: [
      { id: "W200_EXT", name: "200厚加气块外墙", thicknessMm: 200, masonryGamma: 6.5, plasterMm: 20, plasterGamma: 20, openingRatio: 0.25 },
      { id: "W200_INT", name: "200厚加气块内墙", thicknessMm: 200, masonryGamma: 6.5, plasterMm: 20, plasterGamma: 20, openingRatio: 0.0 },
      { id: "W100_PRT", name: "100厚轻质隔墙",   thicknessMm: 100, masonryGamma: 6.0, plasterMm: 15, plasterGamma: 20, openingRatio: 0.0 },
      { id: "W240_BRK", name: "240厚烧结页岩砖", thicknessMm: 240, masonryGamma: 18.0, plasterMm: 20, plasterGamma: 20, openingRatio: 0.0 },
      { id: "W_GLASS",  name: "玻璃幕墙",       fixedQ: -1.8, isFixed: true },
      { id: "W_PARAPET",name: "女儿墙(1.2m高)", thicknessMm: 200, masonryGamma: 18.0, plasterMm: 20, plasterGamma: 20, fixedH: 1.2, openingRatio: 0.0 }
    ],
    slabs: [
      { id: "S_RES",    name: "住宅居室",     D: -2.0, L: -2.0, t: 0.12 },
      { id: "S_BATH",   name: "厨卫降板区",   D: -3.5, L: -2.0, t: 0.12 },
      { id: "S_OFFICE", name: "办公楼面",     D: -2.0, L: -2.5, t: 0.12 },
      { id: "S_CORR",   name: "走廊/疏散楼梯",D: -2.5, L: -3.5, t: 0.14 },
      { id: "S_ROOF_U", name: "不上人屋面",   D: -3.5, L: -0.5, t: 0.12 },
      { id: "S_ROOF_A", name: "上人屋面",     D: -4.0, L: -2.0, t: 0.14 },
      { id: "S_MECH",   name: "设备机房",     D: -2.5, L: -7.0, t: 0.16 },
      { id: "S_BALC",   name: "悬挑阳台",     D: -2.0, L: -2.5, t: 0.12 },
      { id: "S_OPEN",   name: "板洞(不导荷)", D: 0.0,  L: 0.0,  t: 0.0, isOpening: true }
    ]
  };

  function calcInfillWallLineLoad(cfg) {
    cfg = cfg || {};
    if (cfg.isFixed && isFiniteNum(cfg.fixedQ)) {
      var fq = round3(Number(cfg.fixedQ));
      return { q: fq, qAbs: Math.abs(fq), hNet: 0, areaWeight: 0, rawLineLoad: fq, openingRatio: 0 };
    }
    var thkM = Math.max(0, num(cfg.thicknessMm, 200)) / 1000;
    var mGam = Math.max(0, num(cfg.masonryGamma, 6.5));
    var pThkM = Math.max(0, num(cfg.plasterMm, 20)) / 1000;
    var pGam = Math.max(0, num(cfg.plasterGamma, 20));
    var sides = cfg.singleSidePlaster ? 1 : 2;
    var areaWeight = thkM * mGam + sides * pThkM * pGam;
    var hNet = isFiniteNum(cfg.fixedH)
      ? Math.max(0, Number(cfg.fixedH))
      : Math.max(0, num(cfg.wallHeight, 3.6) - num(cfg.beamHeight, 0.5));
    var openR = Math.max(0, Math.min(0.85, num(cfg.openingRatio, 0)));
    var rawLine = areaWeight * hNet;
    var effAbs = round3(rawLine * (1 - openR));
    return {
      q: -effAbs,
      qAbs: effAbs,
      hNet: round3(hNet),
      areaWeight: round3(areaWeight),
      rawLineLoad: round3(rawLine),
      openingRatio: openR
    };
  }

  function inspectSlabAspect(pts) {
    if (!pts || pts.length < 3) { return { lx: 0, ly: 0, ratio: 1, shortDir: "x", suggestedMode: "twoWay" }; }
    var xs = pts.map(function (p) { return num(p.x, 0); });
    var ys = pts.map(function (p) { return num(p.y, 0); });
    var lx = Math.max.apply(null, xs) - Math.min.apply(null, xs);
    var ly = Math.max.apply(null, ys) - Math.min.apply(null, ys);
    if (pts.length === 4) {
      var l0 = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      var l1 = Math.hypot(pts[2].x - pts[1].x, pts[2].y - pts[1].y);
      var l2 = Math.hypot(pts[3].x - pts[2].x, pts[3].y - pts[2].y);
      var l3 = Math.hypot(pts[0].x - pts[3].x, pts[0].y - pts[3].y);
      var dx0 = Math.abs(pts[1].x - pts[0].x), dy0 = Math.abs(pts[1].y - pts[0].y);
      if (dx0 >= dy0) { lx = 0.5 * (l0 + l2); ly = 0.5 * (l1 + l3); }
      else { ly = 0.5 * (l0 + l2); lx = 0.5 * (l1 + l3); }
    }
    var minL = Math.max(1e-6, Math.min(lx, ly));
    var maxL = Math.max(lx, ly);
    var ratio = maxL / minL;
    var shortDir = lx <= ly ? "x" : "y";
    var suggestedMode = ratio >= 2.0 ? (shortDir === "x" ? "oneWayX" : "oneWayY") : "twoWay";
    return { lx: round3(lx), ly: round3(ly), ratio: round3(ratio), shortDir: shortDir, suggestedMode: suggestedMode };
  }

  function slabSelfWeight(slab) {
    if (!slab || slab.isOpening) { return 0; }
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
      grids: Array.isArray(raw.grids)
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
          mat: normMatLabel(st.mat),
          matOverride: !!st.matOverride,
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
      loadTemplates: (raw.loadTemplates && typeof raw.loadTemplates === "object")
        ? {
            walls: Array.isArray(raw.loadTemplates.walls) && raw.loadTemplates.walls.length ? clone(raw.loadTemplates.walls) : clone(DEFAULT_LOAD_TEMPLATES.walls),
            slabs: Array.isArray(raw.loadTemplates.slabs) && raw.loadTemplates.slabs.length ? clone(raw.loadTemplates.slabs) : clone(DEFAULT_LOAD_TEMPLATES.slabs)
          }
        : clone(DEFAULT_LOAD_TEMPLATES),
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
        mat: "C30", matOverride: false,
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
        if (opts.offset != null) { b.offset = num(opts.offset, 0); }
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
      offset: num(opts.offset, 0),
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      sec: clone(opts.sec || defSec),
      rebar: opts.rebar ? clone(opts.rebar) : (isConcLabel((opts.mat || DEFAULT_MAT_CONC).label) ? clone(DEFAULT_REBAR) : null),
      releaseA: !!opts.releaseA,
      releaseB: !!opts.releaseB,
      loads: opts.loads ? clone(opts.loads) : emptyCaseLoads()
    };
    if (opts.stiffFactor != null) { bm.stiffFactor = num(opts.stiffFactor, 1); }
    if (opts.ecc) { bm.ecc = clone(opts.ecc); }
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
      releaseA: !!opts.releaseA,
      releaseB: !!opts.releaseB,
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
        if (opts.preserveExisting) { return ex; }
        if (opts.isOpening !== undefined) { ex.isOpening = !!opts.isOpening; }
        if (opts.isCantilever !== undefined) { ex.isCantilever = !!opts.isCantilever; }
        if (opts.t != null) { ex.t = ex.isOpening ? Math.max(0, num(opts.t, ex.t)) : Math.max(0.05, num(opts.t, ex.t)); }
        if (opts.mat) { ex.mat = clone(opts.mat); }
        if (opts.loadMode) { ex.loadMode = opts.loadMode; }
        if (opts.loads) { ex.loads = Object.assign({}, ex.loads || {}, opts.loads); }
        return ex;
      }
    }
    var isOp = !!opts.isOpening;
    var initLoads = opts.loads
      ? Object.assign({ D: 0, L: 0 }, clone(opts.loads))
      : (isOp ? { D: 0, L: 0 } : { D: -5.0, L: -2.0 });
    var slab = {
      id: opts.id || nextId("S", sf.slabs),
      nodeIds: ids,
      t: isOp ? Math.max(0, num(opts.t, 0)) : Math.max(0.05, num(opts.t, 0.12)),
      mat: clone(opts.mat || DEFAULT_MAT_CONC),
      loadMode: opts.loadMode || "twoWay",
      diaphragm: opts.diaphragm || "inherit",
      isOpening: isOp,
      isCantilever: !!opts.isCantilever,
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

  // 当标准层梁/墙/楼板因打断或次梁细分而替换为多段子图元时，同步迁移绑定在原 ID 上的 Layer 3 单层排除、属性覆写与荷载覆写
  function migrateSplitStdItemOverrides(proj, sfId, cat, oldItemId, childSegs) {
    if (!proj || !sfId || !oldItemId || !Array.isArray(childSegs) || !childSegs.length) { return; }
    (proj.storyAssembly || []).forEach(function (st) {
      if (!st || st.stdFloorId !== sfId) { return; }
      // 1. 单层排除列表迁移
      if (st.exclusions && Array.isArray(st.exclusions[cat])) {
        var exArr = st.exclusions[cat];
        var eIdx = exArr.indexOf(oldItemId);
        if (eIdx >= 0) {
          exArr.splice(eIdx, 1);
          childSegs.forEach(function (sg) {
            if (sg && sg.id && exArr.indexOf(sg.id) < 0) { exArr.push(sg.id); }
          });
        }
      }
      var oldKey = st.id + ":" + oldItemId;
      // 2. 构件属性覆写迁移
      if (cat === "beams" && proj.storyOverrides && proj.storyOverrides.members && proj.storyOverrides.members[oldKey]) {
        var oldMOv = proj.storyOverrides.members[oldKey];
        delete proj.storyOverrides.members[oldKey];
        childSegs.forEach(function (sg) {
          if (!sg || !sg.id) { return; }
          var cpOv = clone(oldMOv);
          if (!sg.isFirst && Object.prototype.hasOwnProperty.call(cpOv, "releaseA")) { delete cpOv.releaseA; }
          if (!sg.isLast && Object.prototype.hasOwnProperty.call(cpOv, "releaseB")) { delete cpOv.releaseB; }
          if (cpOv.ecc) {
            if (!sg.isFirst) { cpOv.ecc.dxA = 0; cpOv.ecc.dyA = 0; cpOv.ecc.dzA = 0; }
            if (!sg.isLast) { cpOv.ecc.dxB = 0; cpOv.ecc.dyB = 0; cpOv.ecc.dzB = 0; }
            if (!cpOv.ecc.dxA && !cpOv.ecc.dyA && !cpOv.ecc.dzA && !cpOv.ecc.dxB && !cpOv.ecc.dyB && !cpOv.ecc.dzB) {
              delete cpOv.ecc;
            }
          }
          if (Object.keys(cpOv).length) { proj.storyOverrides.members[st.id + ":" + sg.id] = cpOv; }
        });
      } else if (cat === "walls" && proj.storyOverrides && proj.storyOverrides.walls && proj.storyOverrides.walls[oldKey]) {
        var oldWOv = proj.storyOverrides.walls[oldKey];
        delete proj.storyOverrides.walls[oldKey];
        childSegs.forEach(function (sg) {
          if (sg && sg.id) { proj.storyOverrides.walls[st.id + ":" + sg.id] = clone(oldWOv); }
        });
      } else if (cat === "slabs" && proj.storyOverrides && proj.storyOverrides.slabs && proj.storyOverrides.slabs[oldKey]) {
        var oldSOv = proj.storyOverrides.slabs[oldKey];
        delete proj.storyOverrides.slabs[oldKey];
        childSegs.forEach(function (sg) {
          if (sg && sg.id) { proj.storyOverrides.slabs[st.id + ":" + sg.id] = clone(oldSOv); }
        });
      }
      // 3. 单层杆件荷载覆写按子段区间等效切分迁移
      if (cat === "beams" && proj.storyLoadOverrides && proj.storyLoadOverrides.memberLoads && proj.storyLoadOverrides.memberLoads[oldKey]) {
        var oldLOv = proj.storyLoadOverrides.memberLoads[oldKey];
        delete proj.storyLoadOverrides.memberLoads[oldKey];
        childSegs.forEach(function (sg) {
          if (!sg || !sg.id) { return; }
          var nextByCase = {};
          Object.keys(oldLOv).forEach(function (cid) {
            var sp = oldLOv[cid];
            if (!sp || typeof sp !== "object") { return; }
            var mode = sp.mode === "add" ? "add" : "replace";
            var segLoads = splitLoadListForInterval(sp.loads || [], num(sg.x0, 0), num(sg.x1, 0), !!sg.isLast);
            if (mode === "replace" || segLoads.length > 0) {
              nextByCase[cid] = { mode: mode, loads: segLoads };
            }
          });
          if (Object.keys(nextByCase).length) {
            proj.storyLoadOverrides.memberLoads[st.id + ":" + sg.id] = nextByCase;
          }
        });
      }
    });
  }

  // 将标准层梁/墙拓扑平面化：自动补全交叉次梁交点、按梁上已有 T 形节点打断梁与无洞墙，完整切分荷载并迁移 Layer 3 覆写
  function planarizeStdFloorEdges(sf, tol, proj) {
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

    // 2. 将内部落有中间节点（T 形次梁端或十字交点）的梁自动打断为共节点子梁（集中力/梯形载精确切分，保留偏轴与端偏心）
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
        var segMeta = [];
        for (var k = 0; k < chain.length - 1; k++) {
          var isFirst = (k === 0);
          var isLast = (k === chain.length - 2);
          var n1 = nMap[chain[k]], n2 = nMap[chain[k + 1]];
          var t1 = (pA && n1) ? Math.max(0, Math.min(1, Math.hypot(n1.x - pA.x, n1.y - pA.y) / Ltot)) : (k / (chain.length - 1));
          var t2 = (pA && n2) ? Math.max(0, Math.min(1, Math.hypot(n2.x - pA.x, n2.y - pA.y) / Ltot)) : ((k + 1) / (chain.length - 1));
          var x0 = t1 * Ltot, x1 = t2 * Ltot;
          var eSeg = bm.ecc ? {
            dxA: isFirst ? num(bm.ecc.dxA, 0) : 0, dyA: isFirst ? num(bm.ecc.dyA, 0) : 0, dzA: isFirst ? num(bm.ecc.dzA, 0) : 0,
            dxB: isLast ? num(bm.ecc.dxB, 0) : 0, dyB: isLast ? num(bm.ecc.dyB, 0) : 0, dzB: isLast ? num(bm.ecc.dzB, 0) : 0
          } : null;
          var hasEcc = !!(eSeg && (eSeg.dxA || eSeg.dyA || eSeg.dzA || eSeg.dxB || eSeg.dyB || eSeg.dzB));
          var nb = addStdBeam(sf, chain[k], chain[k + 1], {
            role: bm.role,
            dzA: round6(dzA0 + (dzB0 - dzA0) * t1),
            dzB: round6(dzA0 + (dzB0 - dzA0) * t2),
            offset: num(bm.offset, 0),
            stiffFactor: bm.stiffFactor,
            ecc: hasEcc ? eSeg : undefined,
            mat: bm.mat,
            sec: bm.sec,
            rebar: bm.rebar,
            loads: splitCaseLoadsForInterval(bm.loads, x0, x1, isLast),
            releaseA: isFirst ? !!bm.releaseA : false,
            releaseB: isLast ? !!bm.releaseB : false
          });
          if (nb) { segMeta.push({ id: nb.id, x0: x0, x1: x1, isFirst: isFirst, isLast: isLast }); }
        }
        migrateSplitStdItemOverrides(proj, sf.id, "beams", bm.id, segMeta);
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
        var wMeta = [];
        for (var k = 0; k < chain.length - 1; k++) {
          var nwl = addStdWall(sf, chain[k], chain[k + 1], {
            t: wl.t, mat: wl.mat, etype: wl.etype,
            dzBot: wl.dzBot, dzTop: wl.dzTop, loads: wl.loads
          });
          if (nwl) { wMeta.push({ id: nwl.id, isFirst: k === 0, isLast: k === chain.length - 2 }); }
        }
        migrateSplitStdItemOverrides(proj, sf.id, "walls", wl.id, wMeta);
        splitWalls++;
      });
    }
    return { addedNodes: addedNodes, splitBeams: splitBeams, splitWalls: splitWalls };
  }

  // 提取标准层由梁/墙围合的所有最小闭合多边形面（不修改楼板列表，仅做几何识别与已有板匹配）
  function detectClosedFaces(sf, opts) {
    opts = opts || {};
    if (!sf) { return { faces: [], byKey: {}, activeEdges: [], nMap: {} }; }
    var tol = num(opts.tol, 0.02);
    if (opts.planarize !== false) {
      planarizeStdFloorEdges(sf, tol, opts.proj);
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
    if (Array.isArray(opts.extraEdges)) {
      opts.extraEdges.forEach(function (ed) {
        if (ed && ed.length >= 2) { linkChain(ed[0], ed[1]); }
      });
    }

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
      while (guard++ < 128) {
        var key = curU + ">" + curV;
        if (visited[key]) { break; }
        visited[key] = true;
        if (curV === u0) { closed = true; break; }
        face.push(curV);
        var nbrs = adj[curV];
        if (!nbrs || nbrs.length < 2) { face = []; break; }
        var idx = nbrs.indexOf(curU);
        if (idx < 0) { face = []; break; }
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
      if (simplified.length < 3 || simplified.length > 24) { return; }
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
        existingSlab: null,
        inheritFrom: null
      };
      detectedByKey[fKey] = rec;
      detected.push(rec);
    });

    // 标记每个闭合面是否已存在对应楼板（含手动绘制带共线边中间节点的等价多边形）
    var exInfos = (sf.slabs || []).map(function (ex) {
      var eIds = ex.nodeIds || [];
      var ePts = eIds.map(function (id) { return nMap[id]; }).filter(Boolean);
      return {
        slab: ex,
        key: eIds.slice().sort().join("|"),
        pts: ePts,
        area: ePts.length >= 3 ? Math.abs(polySignedArea2D(ePts)) : 0
      };
    });
    detected.forEach(function (df) {
      for (var i = 0; i < exInfos.length; i++) {
        var ei = exInfos[i];
        if (ei.key === df.key) { df.existingSlab = ei.slab; break; }
        if (ei.pts.length >= 3 && Math.abs(ei.area - df.area) <= Math.max(0.05, df.area * 0.03) &&
            df.interiorPt && pointInPoly2D(df.interiorPt.x, df.interiorPt.y, ei.pts, 1e-3)) {
          df.existingSlab = ei.slab;
          break;
        }
      }
    });

    return { faces: detected, byKey: detectedByKey, activeEdges: activeEdges, nMap: nMap };
  }

  // 基础功能：新增梁/墙切过既有楼板（含导荷板、femShell壳板、板洞、带自由边悬挑板/手绘板）时，仅自动切分被细分的既有楼板并完整继承原板厚/荷载/板洞/L3覆写（绝不填补未设板空洞或改动其他板）
  function subdivideIntersectedSlabs(sf, opts) {
    opts = opts || {};
    var tol = num(opts.tol, 0.02);
    if (!sf || !Array.isArray(sf.slabs) || !sf.slabs.length) {
      if (sf && opts.planarize !== false) { planarizeStdFloorEdges(sf, tol, opts.proj); }
      return { splitCount: 0, createdSlabs: [] };
    }
    // 若梁/墙穿越既有楼板的无梁自由边界（如悬挑板自由边或手绘多边形板边），补建边界交点并纳入既有板边界边以便精确闭合切分
    var nMapPre = {};
    (sf.nodes || []).forEach(function (n) { nMapPre[n.id] = n; });
    var slabPerimEdges = [];
    (sf.slabs || []).forEach(function (sl) {
      var sIds = sl.nodeIds || [];
      for (var i = 0; i < sIds.length; i++) {
        var u = sIds[i], v = sIds[(i + 1) % sIds.length];
        if (u && v && u !== v) { slabPerimEdges.push([u, v]); }
      }
    });
    if (slabPerimEdges.length) {
      var cutSegs = [];
      (sf.beams || []).forEach(function (b) { cutSegs.push([b.a, b.b]); });
      (sf.walls || []).forEach(function (w) { cutSegs.push([w.a, w.b]); });
      cutSegs.forEach(function (cs) {
        var A = nMapPre[cs[0]], B = nMapPre[cs[1]];
        if (!A || !B) { return; }
        slabPerimEdges.forEach(function (pe) {
          if (cs[0] === pe[0] || cs[0] === pe[1] || cs[1] === pe[0] || cs[1] === pe[1]) { return; }
          var C = nMapPre[pe[0]], D = nMapPre[pe[1]];
          if (!C || !D) { return; }
          var ip = segProperIntersect2D(A, B, C, D, tol);
          if (ip) {
            var ndI = findOrAddStdNode(sf, ip.x, ip.y, {}, 1e-3);
            if (ndI) { nMapPre[ndI.id] = ndI; }
          }
        });
      });
    }
    var det = detectClosedFaces(sf, {
      tol: tol,
      planarize: opts.planarize !== false,
      proj: opts.proj,
      extraEdges: slabPerimEdges
    });
    var detected = det.faces, detectedByKey = det.byKey, activeEdges = det.activeEdges, nMap = det.nMap;
    if (!detected.length) { return { splitCount: 0, createdSlabs: [] }; }

    var toSplit = [];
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
      // 若仅命中 1 个与原板面积几乎一致的面（例如原板边上有共线中间点），说明并未被切开
      if (insideFaces.length === 1 && Math.abs(insideFaces[0].area - exArea) <= Math.max(0.05, exArea * 0.03)) {
        return;
      }
      var hasInteriorCut = false;
      for (var ei = 0; ei < activeEdges.length; ei++) {
        var ep1 = nMap[activeEdges[ei][0]], ep2 = nMap[activeEdges[ei][1]];
        if (ep1 && ep2 && pointInPoly2D(0.5 * (ep1.x + ep2.x), 0.5 * (ep1.y + ep2.y), exPts, 1e-3)) {
          hasInteriorCut = true;
          break;
        }
      }
      if ((insideFaces.length >= 2 && sumInsideArea >= exArea * 0.80 && sumInsideArea <= exArea * 1.05) ||
          (hasInteriorCut && insideFaces.length >= 1 && insideFaces.every(function (df) { return df.area < exArea * 0.96; }) && sumInsideArea >= exArea * 0.80)) {
        toSplit.push({ oldSlab: ex, faces: insideFaces });
      }
    });

    if (!toSplit.length) { return { splitCount: 0, createdSlabs: [] }; }
    var rmMap = {};
    toSplit.forEach(function (it) { rmMap[it.oldSlab.id] = true; });
    sf.slabs = (sf.slabs || []).filter(function (s) { return !rmMap[s.id]; });

    var createdSlabs = [];
    toSplit.forEach(function (it) {
      var par = it.oldSlab;
      var childMeta = [];
      it.faces.forEach(function (df) {
        var before = sf.slabs.length;
        var sl = addStdSlab(sf, df.ids, {
          t: par.t,
          mat: par.mat ? clone(par.mat) : null,
          loadMode: par.loadMode || "twoWay",
          diaphragm: par.diaphragm || "inherit",
          isOpening: !!par.isOpening,
          isCantilever: !!par.isCantilever,
          loads: par.loads ? clone(par.loads) : { D: 0, L: 0 },
          preserveExisting: true
        });
        if (sl) {
          childMeta.push({ id: sl.id });
          if (sf.slabs.length > before) { createdSlabs.push(sl); }
        }
      });
      migrateSplitStdItemOverrides(opts.proj, sf.id, "slabs", par.id, childMeta);
    });

    return { splitCount: toSplit.length, createdSlabs: createdSlabs };
  }

  // 选择生板：支持单点点击封闭房间生板（mode="point"）或框选范围自动查找封闭房间生板（mode="box"），绝不覆盖已有板厚或已设板洞
  function generateSlabsAtSelection(sf, selSpec, opts) {
    opts = opts || {};
    selSpec = selSpec || {};
    if (!sf) { return { created: [], existing: null, skippedExisting: 0, hitFace: null }; }
    subdivideIntersectedSlabs(sf, { tol: opts.tol, proj: opts.proj, planarize: true });
    var det = detectClosedFaces(sf, { tol: opts.tol, planarize: false, proj: opts.proj });
    var faces = det.faces;
    if (!faces.length) { return { created: [], existing: null, skippedExisting: 0, hitFace: null }; }

    function makeDefaultSlabOpts() {
      return {
        t: opts.t,
        mat: opts.mat,
        loadMode: opts.loadMode,
        diaphragm: opts.diaphragm,
        loads: opts.loads ? clone(opts.loads) : undefined,
        preserveExisting: true
      };
    }

    if (selSpec.mode === "point") {
      var px = num(selSpec.x, 0), py = num(selSpec.y, 0);
      var bestFace = null;
      faces.forEach(function (df) {
        if (pointInPoly2D(px, py, df.pts, 1e-3)) {
          if (!bestFace || df.area < bestFace.area) { bestFace = df; }
        }
      });
      if (!bestFace) { return { created: [], existing: null, skippedExisting: 0, hitFace: null }; }
      if (bestFace.existingSlab) {
        if (bestFace.existingSlab.isOpening && selSpec.convertOpening) {
          var exOp = bestFace.existingSlab;
          exOp.isOpening = false;
          exOp.t = Math.max(0.05, num(opts.t, 0.12));
          if (opts.mat) { exOp.mat = clone(opts.mat); }
          if (opts.loadMode) { exOp.loadMode = opts.loadMode; }
          if (opts.diaphragm) { exOp.diaphragm = opts.diaphragm; }
          exOp.loads = opts.loads ? Object.assign({ D: 0, L: 0 }, clone(opts.loads)) : { D: -5.0, L: -2.0 };
          return { created: [exOp], convertedOpening: true, existing: null, skippedExisting: 0, hitFace: bestFace };
        }
        return { created: [], existing: bestFace.existingSlab, skippedExisting: 1, hitFace: bestFace };
      }
      var slOne = addStdSlab(sf, bestFace.ids, makeDefaultSlabOpts());
      return { created: slOne ? [slOne] : [], existing: null, skippedExisting: 0, hitFace: bestFace };
    }

    // mode === "box"
    var minX = Math.min(num(selSpec.minX, 0), num(selSpec.maxX, 0));
    var maxX = Math.max(num(selSpec.minX, 0), num(selSpec.maxX, 0));
    var minY = Math.min(num(selSpec.minY, 0), num(selSpec.maxY, 0));
    var maxY = Math.max(num(selSpec.minY, 0), num(selSpec.maxY, 0));
    var isCrossing = !!selSpec.crossing;
    var pad = 0.05;
    function ptInPad(x, y) { return x >= minX - pad && x <= maxX + pad && y >= minY - pad && y <= maxY + pad; }
    function segHitsBox(x1, y1, x2, y2) {
      if (ptInPad(x1, y1) || ptInPad(x2, y2)) { return true; }
      var edges = [
        [{ x: minX, y: minY }, { x: maxX, y: minY }],
        [{ x: maxX, y: minY }, { x: maxX, y: maxY }],
        [{ x: maxX, y: maxY }, { x: minX, y: maxY }],
        [{ x: minX, y: maxY }, { x: minX, y: minY }]
      ];
      var pA = { x: x1, y: y1 }, pB = { x: x2, y: y2 };
      for (var i = 0; i < 4; i++) {
        if (segProperIntersect2D(pA, pB, edges[i][0], edges[i][1], 1e-4)) { return true; }
      }
      return false;
    }

    var createdList = [], skipped = 0;
    faces.forEach(function (df) {
      var hit = false;
      if (!isCrossing) {
        hit = df.pts.every(function (p) { return ptInPad(p.x, p.y); });
      } else {
        hit = (df.interiorPt && ptInPad(df.interiorPt.x, df.interiorPt.y)) ||
              df.pts.some(function (p) { return ptInPad(p.x, p.y); }) ||
              pointInPoly2D(0.5 * (minX + maxX), 0.5 * (minY + maxY), df.pts, 1e-3);
        if (!hit) {
          for (var ei = 0; ei < df.pts.length; ei++) {
            var q1 = df.pts[ei], q2 = df.pts[(ei + 1) % df.pts.length];
            if (segHitsBox(q1.x, q1.y, q2.x, q2.y)) { hit = true; break; }
          }
        }
      }
      if (!hit) { return; }
      if (df.existingSlab) { skipped++; return; }
      var before = sf.slabs.length;
      var slB = addStdSlab(sf, df.ids, makeDefaultSlabOpts());
      if (slB && sf.slabs.length > before) { createdList.push(slB); }
    });
    return { created: createdList, existing: null, skippedExisting: skipped, hitFace: null };
  }

  // 全楼重新生板：对工程中全部标准层清空旧板并按当前默认参数重新识别全部闭合梁/墙格生成楼板
  function regenerateAllFloorsSlabs(proj, opts) {
    opts = opts || {};
    if (!proj || !Array.isArray(proj.stdFloors)) { return { floorCount: 0, totalSlabs: 0 }; }
    var floorCount = 0, totalSlabs = 0;
    proj.stdFloors.forEach(function (sf) {
      if (!sf) { return; }
      // 清理归属该标准层的单层楼板排除与覆写（因全楼重新生板会重建板 ID）
      (proj.storyAssembly || []).forEach(function (st) {
        if (!st || st.stdFloorId !== sf.id) { return; }
        if (st.exclusions && Array.isArray(st.exclusions.slabs)) { st.exclusions.slabs = []; }
        if (proj.storyOverrides && proj.storyOverrides.slabs) {
          Object.keys(proj.storyOverrides.slabs).forEach(function (k) {
            if (k.indexOf(st.id + ":") === 0) { delete proj.storyOverrides.slabs[k]; }
          });
        }
      });
      sf.slabs = [];
      var added = autoDetectSlabs(sf, Object.assign({}, opts, { proj: proj, overwriteExisting: true }));
      floorCount++;
      totalSlabs += added.length;
    });
    return { floorCount: floorCount, totalSlabs: totalSlabs };
  }

  // 自动识别由梁/墙围合的最小闭合平面房间（支持先细分旧大板；默认不覆盖已有板厚，除非传 overwriteExisting: true）
  function autoDetectSlabs(sf, opts) {
    opts = opts || {};
    var splitRes = subdivideIntersectedSlabs(sf, { tol: opts.tol, planarize: opts.planarize !== false, proj: opts.proj });
    var det = detectClosedFaces(sf, { tol: opts.tol, planarize: false, proj: opts.proj });
    var created = (splitRes.createdSlabs || []).slice();
    det.faces.forEach(function (df) {
      var slOpts = Object.assign({}, opts, {
        preserveExisting: opts.overwriteExisting !== true
      });
      var before = sf.slabs.length;
      var sl = addStdSlab(sf, df.ids, slOpts);
      if (sl && sf.slabs.length > before) { created.push(sl); }
    });
    created.replacedCount = splitRes.splitCount || 0;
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
      var slabMatUse = opts.slabMat || (opts.mat && isConcLabel(opts.mat.label) ? opts.mat : DEFAULT_MAT_CONC);
      autoDetectSlabs(sf, {
        t: num(opts.slabT, 0.12),
        mat: slabMatUse,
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

  function clearStoryNodeLoadOverride(proj, storyId, stdNodeId, zEnd, caseId) {
    if (!proj || !proj.storyLoadOverrides || !proj.storyLoadOverrides.nodeLoads || !storyId || !stdNodeId) { return false; }
    var key = storyId + ":" + stdNodeId + ":" + (zEnd === "bot" ? "bot" : "top");
    if (!proj.storyLoadOverrides.nodeLoads[key]) { return false; }
    if (caseId) {
      delete proj.storyLoadOverrides.nodeLoads[key][caseId];
      if (!Object.keys(proj.storyLoadOverrides.nodeLoads[key]).length) {
        delete proj.storyLoadOverrides.nodeLoads[key];
      }
    } else {
      delete proj.storyLoadOverrides.nodeLoads[key];
    }
    return true;
  }

  // 第三层辅助：查找标准层原构件、字段等价判断与统一差异文案格式化
  function findStdItemWithCat(proj, storyId, itemId, cats) {
    var st = storyById(proj, storyId);
    var sf = st ? stdFloorById(proj, st.stdFloorId) : null;
    if (!sf) { return null; }
    for (var i = 0; i < cats.length; i++) {
      var cat = cats[i];
      var arr = sf[cat] || [];
      for (var j = 0; j < arr.length; j++) {
        if (arr[j] && arr[j].id === itemId) { return { item: arr[j], cat: cat, sf: sf, st: st }; }
      }
    }
    return null;
  }

  function l3SecEquals(a, b) {
    if (!a || !b) { return !a && !b; }
    var ta = String(a.type || "rect").toLowerCase();
    var tb = String(b.type || "rect").toLowerCase();
    if (ta !== tb) { return false; }
    var keys = (ta === "circle") ? ["d"]
      : (ta === "pipe") ? ["d", "t"]
      : (ta === "i" || ta === "h" || ta === "box") ? ["h", "b", "tw", "tf"]
      : ["b", "h"];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (Math.abs(num(a[k], 0) - num(b[k], 0)) > 1e-5) { return false; }
    }
    return true;
  }

  function l3MatEquals(a, b) {
    if (!a || !b) { return !a && !b; }
    if (String(a.label || "") !== String(b.label || "")) { return false; }
    var eA = num(a.E, 0), eB = num(b.E, 0);
    if (Math.abs(eA - eB) > Math.max(1, Math.abs(eB) * 1e-4)) { return false; }
    if (Math.abs(num(a.nu, 0.2) - num(b.nu, 0.2)) > 1e-4) { return false; }
    return true;
  }

  function fmtL3Num(v) {
    var n = num(v, 0);
    if (Math.abs(n) < 1e-9) { return "0"; }
    return String(Number(n.toFixed(2)));
  }

  function fmtL3Sec(s) {
    if (!s) { return "-"; }
    var t = String(s.type || "rect").toLowerCase();
    if (t === "circle") { return "圆D" + Math.round(num(s.d, 0) * 1000); }
    if (t === "pipe") { return "管Ø" + Math.round(num(s.d, 0) * 1000) + "×" + Math.round(num(s.t, 0) * 1000); }
    if (t === "i" || t === "h") { return "H" + Math.round(num(s.h, 0) * 1000) + "×" + Math.round(num(s.b, 0) * 1000); }
    if (t === "box") { return "箱" + Math.round(num(s.h, 0) * 1000) + "×" + Math.round(num(s.b, 0) * 1000); }
    return Math.round(num(s.b, 0) * 1000) + "×" + Math.round(num(s.h, 0) * 1000);
  }

  function fmtL3SlabMode(m) {
    var map = { twoWay: "双向", oneWayX: "单向X", oneWayY: "单向Y", femShell: "壳板", elasticMembrane: "弹性膜" };
    return map[m] || String(m || "双向");
  }

  function fmtL3MemLoads(byCase) {
    if (!byCase || typeof byCase !== "object") { return ""; }
    var parts = [];
    Object.keys(byCase).forEach(function (cid) {
      var sp = byCase[cid];
      if (!sp || !Array.isArray(sp.loads)) { return; }
      var mTag = sp.mode === "replace" ? "替" : "+";
      if (!sp.loads.length) {
        if (sp.mode === "replace") { parts.push("替" + cid + "=0"); }
        return;
      }
      var lStrs = sp.loads.slice(0, 2).map(function (ld) {
        if (!ld) { return ""; }
        if (ld.type === "point") { return "P=" + fmtL3Num(ld.P) + "@" + fmtL3Num(ld.a) + "m"; }
        if (ld.type === "trap") { return "梯" + fmtL3Num(ld.q1) + "~" + fmtL3Num(ld.q2); }
        return "q=" + fmtL3Num(ld.q);
      }).filter(Boolean);
      if (sp.loads.length > 2) { lStrs.push("+" + (sp.loads.length - 2) + "项"); }
      parts.push(mTag + cid + " " + lStrs.join(","));
    });
    return parts.join(" · ");
  }

  function fmtL3NodeLoads(byCase) {
    if (!byCase || typeof byCase !== "object") { return ""; }
    var parts = [];
    var dofLabels = [["fx", "Fx"], ["fy", "Fy"], ["fz", "Fz"], ["mx", "Mx"], ["my", "My"], ["mz", "Mz"]];
    Object.keys(byCase).forEach(function (cid) {
      var sp = byCase[cid];
      if (!sp || !sp.load) { return; }
      var mTag = sp.mode === "replace" ? "替" : "+";
      var comps = [];
      dofLabels.forEach(function (pair) {
        var v = num(sp.load[pair[0]], 0);
        if (Math.abs(v) > 1e-6) { comps.push(pair[1] + "=" + fmtL3Num(v)); }
      });
      parts.push(mTag + cid + (comps.length ? (" " + comps.slice(0, 2).join(",")) : "=0"));
    });
    return parts.join(" · ");
  }

  function fmtL3AreaLoads(byCase) {
    if (!byCase || typeof byCase !== "object") { return ""; }
    var parts = [];
    Object.keys(byCase).forEach(function (cid) {
      var ld = byCase[cid];
      if (!ld || typeof ld !== "object") { return; }
      var comps = [];
      if (Math.abs(num(ld.qx, 0)) > 1e-6) { comps.push("qx=" + fmtL3Num(ld.qx)); }
      if (Math.abs(num(ld.qy, 0)) > 1e-6) { comps.push("qy=" + fmtL3Num(ld.qy)); }
      if (Math.abs(num(ld.qz, 0)) > 1e-6) { comps.push("qz=" + fmtL3Num(ld.qz)); }
      if (comps.length) { parts.push(cid + " " + comps.join(",")); }
    });
    return parts.join(" · ");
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
    var found = findStdItemWithCat(proj, storyId, itemId, ["columns", "beams", "braces"]);
    var orig = found ? found.item : null;
    var origCat = found ? found.cat : null;
    var allowed = ["sec", "mat", "releaseA", "releaseB", "ecc", "stiffFactor", "role", "rebar"];
    allowed.forEach(function (f) {
      if (!Object.prototype.hasOwnProperty.call(patch, f)) { return; }
      if (patch[f] === null || patch[f] === undefined) {
        delete cur[f];
        return;
      }
      if (orig) {
        if (f === "sec" && orig.sec && l3SecEquals(patch.sec, orig.sec)) { delete cur.sec; return; }
        if (f === "mat" && orig.mat && l3MatEquals(patch.mat, orig.mat)) { delete cur.mat; return; }
        if (f === "releaseA") {
          var origRA = !!(origCat === "columns" ? orig.releaseBot : orig.releaseA);
          if (!!patch.releaseA === origRA) { delete cur.releaseA; return; }
        }
        if (f === "releaseB") {
          var origRB = !!(origCat === "columns" ? orig.releaseTop : orig.releaseB);
          if (!!patch.releaseB === origRB) { delete cur.releaseB; return; }
        }
        if (f === "role" && String(patch.role || "") === String(orig.role || "")) { delete cur.role; return; }
      }
      if (f === "releaseA" || f === "releaseB") {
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
    var foundS = findStdItemWithCat(proj, storyId, slabId, ["slabs"]);
    var origS = foundS ? foundS.item : null;
    if (Object.prototype.hasOwnProperty.call(patch, "t")) {
      if (patch.t === null || patch.t === undefined) { delete cur.t; }
      else {
        var nt = Math.max(0.04, num(patch.t, 0.12));
        if (origS && Math.abs(nt - num(origS.t, 0.12)) <= 1e-4) { delete cur.t; }
        else { cur.t = nt; }
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "mat")) {
      if (patch.mat === null || patch.mat === undefined) { delete cur.mat; }
      else if (origS && origS.mat && l3MatEquals(patch.mat, origS.mat)) { delete cur.mat; }
      else { cur.mat = clone(patch.mat); }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "loadMode")) {
      if (patch.loadMode === null || patch.loadMode === undefined) { delete cur.loadMode; }
      else {
        var nm = String(patch.loadMode);
        if (origS && nm === String(origS.loadMode || "twoWay")) { delete cur.loadMode; }
        else { cur.loadMode = nm; }
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "meshHmax")) {
      if (patch.meshHmax === null || patch.meshHmax === undefined || patch.meshHmax === "") { delete cur.meshHmax; }
      else {
        var nsh = Math.max(0, Math.min(20, num(patch.meshHmax, 0)));
        if (origS && Math.abs(nsh - num(origS.meshHmax, 0)) <= 1e-4) { delete cur.meshHmax; }
        else { cur.meshHmax = nsh; }
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "loads")) {
      if (patch.loads === null || patch.loads === undefined) {
        delete cur.loads;
      } else if (typeof patch.loads === "object") {
        var nextL = cur.loads ? clone(cur.loads) : {};
        Object.keys(patch.loads).forEach(function (cid) {
          var v = patch.loads[cid];
          if (v === null || v === undefined || v === "") { delete nextL[cid]; }
          else {
            var nv = round6(num(v, 0));
            var origV = (origS && origS.loads && isFiniteNum(origS.loads[cid])) ? num(origS.loads[cid], 0) : null;
            if (origV !== null && Math.abs(nv - origV) <= 1e-6) { delete nextL[cid]; }
            else { nextL[cid] = nv; }
          }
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
    var foundW = findStdItemWithCat(proj, storyId, wallId, ["walls"]);
    var origW = foundW ? foundW.item : null;
    if (Object.prototype.hasOwnProperty.call(patch, "t")) {
      if (patch.t === null || patch.t === undefined) { delete cur.t; }
      else {
        var nwt = Math.max(0.08, num(patch.t, 0.25));
        if (origW && Math.abs(nwt - num(origW.t, 0.25)) <= 1e-4) { delete cur.t; }
        else { cur.t = nwt; }
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "mat")) {
      if (patch.mat === null || patch.mat === undefined) { delete cur.mat; }
      else if (origW && origW.mat && l3MatEquals(patch.mat, origW.mat)) { delete cur.mat; }
      else { cur.mat = clone(patch.mat); }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "meshHmax")) {
      if (patch.meshHmax === null || patch.meshHmax === undefined || patch.meshHmax === "") { delete cur.meshHmax; }
      else {
        var nwh = Math.max(0, Math.min(20, num(patch.meshHmax, 0)));
        if (origW && Math.abs(nwh - num(origW.meshHmax, 0)) <= 1e-4) { delete cur.meshHmax; }
        else { cur.meshHmax = nwh; }
      }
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
      var resF = findStdItemWithCat(proj, stId, itemId, cats);
      return resF ? resF.item : null;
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
        var foundM = findStdItemWithCat(proj, p[0], p[1], ["columns", "beams", "braces"]);
        var orig = foundM ? foundM.item : null;
        var isColM = foundM && foundM.cat === "columns";
        var diffs = [];
        if (spec.sec) { diffs.push("截面 " + fmtL3Sec(orig && orig.sec) + "→" + fmtL3Sec(spec.sec)); }
        if (spec.mat) { diffs.push("材质 " + ((orig && orig.mat && orig.mat.label) || "-") + "→" + (spec.mat.label || "自定")); }
        if (spec.releaseA !== undefined) {
          var oRA = !!(orig && (isColM ? orig.releaseBot : orig.releaseA));
          diffs.push((isColM ? "柱底 " : "A端 ") + (oRA ? "铰" : "刚") + "→" + (spec.releaseA ? "铰" : "刚"));
        }
        if (spec.releaseB !== undefined) {
          var oRB = !!(orig && (isColM ? orig.releaseTop : orig.releaseB));
          diffs.push((isColM ? "柱顶 " : "B端 ") + (oRB ? "铰" : "刚") + "→" + (spec.releaseB ? "铰" : "刚"));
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
        items.push({
          kind: "memberLoad", scope: "load", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
          fields: ["loads"], label: "局部荷载", diffText: fmtL3MemLoads(byCase)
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
          fields: ["loads"], label: "节点荷载", diffText: fmtL3NodeLoads(byCase)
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
          if (isFiniteNum(spec.t)) { sDiffs.push("板厚 " + Math.round(num(origS && origS.t, 0.12) * 1000) + "→" + Math.round(spec.t * 1000)); }
          if (spec.loadMode) { sDiffs.push("模式 " + fmtL3SlabMode(origS && origS.loadMode) + "→" + fmtL3SlabMode(spec.loadMode)); }
          if (spec.mat) { sDiffs.push("材质 " + ((origS && origS.mat && origS.mat.label) || "-") + "→" + (spec.mat.label || "")); }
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
            lDiffs.push(cid + ":" + fmtL3Num(oV) + "→" + fmtL3Num(spec.loads[cid]));
          });
          items.push({
            kind: "slabLoad", scope: "load", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
            fields: ["loads"], label: "楼面荷载", diffText: lDiffs.join(" ")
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
          if (isFiniteNum(spec.t)) { wDiffs.push("墙厚 " + Math.round(num(origW && origW.t, 0.25) * 1000) + "→" + Math.round(spec.t * 1000)); }
          if (spec.mat) { wDiffs.push("材质 " + ((origW && origW.mat && origW.mat.label) || "-") + "→" + (spec.mat.label || "")); }
          items.push({
            kind: "wall", scope: "model", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
            fields: mFlds, label: mFlds.map(function (f) { return fieldNames[f] || f; }).join("/"),
            diffText: wDiffs.join(" · ")
          });
        }
        if (spec.loads && typeof spec.loads === "object" && Object.keys(spec.loads).length) {
          items.push({
            kind: "wallLoad", scope: "load", key: k, storyId: p[0], storyName: stName(p[0]), itemId: p[1],
            fields: ["loads"], label: "墙面荷载", diffText: fmtL3AreaLoads(spec.loads)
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
    // 统一正向法向：竖向/偏竖向轴线以向右 (+X) 为正，水平/偏水平轴线以向上 (+Y) 为正，避免负偏移跑反方向
    if (Math.abs(dx) <= Math.abs(dy)) {
      if (nx < 0) { nx = -nx; ny = -ny; }
    } else {
      if (ny < 0) { nx = -nx; ny = -ny; }
    }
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

  function mapCoord1D(v, oldArr, newArr, tol) {
    if (!oldArr.length || !newArr.length) { return v; }
    for (var i = 0; i < oldArr.length; i++) {
      if (Math.abs(v - oldArr[i]) <= tol) {
        return (i < newArr.length) ? newArr[i] : (newArr[newArr.length - 1] + (v - oldArr[newArr.length - 1]));
      }
    }
    for (var j = 0; j < oldArr.length - 1; j++) {
      if (v > oldArr[j] && v < oldArr[j + 1] && j + 1 < newArr.length) {
        var spanO = oldArr[j + 1] - oldArr[j];
        if (Math.abs(spanO) > 1e-6) {
          var t = (v - oldArr[j]) / spanO;
          return newArr[j] + (newArr[j + 1] - newArr[j]) * t;
        }
      }
    }
    if (v > oldArr[oldArr.length - 1]) {
      return newArr[newArr.length - 1] + (v - oldArr[oldArr.length - 1]);
    }
    return v;
  }

  function updateBaseGrid(proj, xSpacings, ySpacings, opts) {
    if (!proj) { return null; }
    opts = opts || {};
    var xs = (Array.isArray(xSpacings) ? xSpacings : []).map(function (v) { return round6(num(v, 0)); }).filter(function (v) { return isFinite(v) && v >= 0.2; });
    var ys = (Array.isArray(ySpacings) ? ySpacings : []).map(function (v) { return round6(num(v, 0)); }).filter(function (v) { return isFinite(v) && v >= 0.2; });
    if (!xs.length || !ys.length) { return null; }
    if (!Array.isArray(proj.grids)) { proj.grids = []; }
    if (!proj.grids.length) {
      var ng = createGrid({ id: "G1", name: "主轴网", xSpacings: xs, ySpacings: ys });
      proj.grids.push(ng);
      return { grid: ng, movedNodes: 0 };
    }
    var g0 = proj.grids[0];
    var oldCA = gridCoordArrays(g0);
    var oldXs = oldCA.xs.slice(), oldYs = oldCA.ys.slice();
    var ox = num(g0.origin && g0.origin.x, 0), oy = num(g0.origin && g0.origin.y, 0);
    var rad = num(g0.angleDeg, 0) * Math.PI / 180;
    var c = Math.cos(rad), s = Math.sin(rad);

    g0.xSpacings = xs;
    g0.ySpacings = ys;
    g0.xLabels = Array.from({ length: xs.length + 1 }, function (_, i) { return String(i + 1); });
    g0.yLabels = Array.from({ length: ys.length + 1 }, function (_, i) { return alphaLabel(i); });

    var newCA = gridCoordArrays(g0);
    var newXs = newCA.xs, newYs = newCA.ys;
    var movedNodes = 0;
    if (opts.moveMembers) {
      var tol = num(opts.tol, 0.02);
      var targets = (opts.stdFloor && opts.allFloors === false) ? [opts.stdFloor] : (proj.stdFloors || []);
      targets.forEach(function (sf) {
        (sf.nodes || []).forEach(function (nd) {
          var dx = nd.x - ox, dy = nd.y - oy;
          var lx = dx * c + dy * s;
          var ly = -dx * s + dy * c;
          var nlx = mapCoord1D(lx, oldXs, newXs, tol);
          var nly = mapCoord1D(ly, oldYs, newYs, tol);
          if (Math.abs(nlx - lx) > 1e-6 || Math.abs(nly - ly) > 1e-6) {
            var nw = newCA.toWorld(nlx, nly);
            nd.x = nw.x;
            nd.y = nw.y;
            movedNodes++;
          }
        });
      });
    }
    return { grid: g0, movedNodes: movedNodes };
  }

  function addSubGrid(proj, opts) {
    if (!proj) { return null; }
    opts = opts || {};
    if (!Array.isArray(proj.grids)) { proj.grids = []; }
    var xs = (Array.isArray(opts.xSpacings) ? opts.xSpacings : []).map(function (v) { return round6(num(v, 0)); }).filter(function (v) { return isFinite(v) && v >= 0.2; });
    var ys = (Array.isArray(opts.ySpacings) ? opts.ySpacings : []).map(function (v) { return round6(num(v, 0)); }).filter(function (v) { return isFinite(v) && v >= 0.2; });
    if (!xs.length && !ys.length) { return null; }
    var subIdx = proj.grids.length ? proj.grids.length : 1;
    var id = opts.id || nextId("G", proj.grids);
    var pfx = opts.labelPrefix || (subIdx + "-");
    var sg = {
      id: id,
      name: opts.name || ("附加轴网" + subIdx),
      isSubGrid: true,
      origin: { x: round6(num(opts.ox, 0)), y: round6(num(opts.oy, 0)) },
      angleDeg: round6(num(opts.angleDeg, 0)),
      xSpacings: xs,
      ySpacings: ys,
      xLabels: Array.from({ length: xs.length + 1 }, function (_, i) { return pfx + (i + 1); }),
      yLabels: Array.from({ length: ys.length + 1 }, function (_, i) { return pfx + alphaLabel(i); })
    };
    proj.grids.push(sg);
    return sg;
  }

  function deleteSubGrid(proj, gridId) {
    if (!proj || !Array.isArray(proj.grids) || proj.grids.length <= 1 || !gridId) { return false; }
    if (proj.grids[0].id === gridId) { return false; }
    var before = proj.grids.length;
    proj.grids = proj.grids.filter(function (g) { return g.id !== gridId; });
    return proj.grids.length < before;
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
  function splitExistingAtNewSegment(sf, aId, bId, tol, proj) {
    if (!sf || !aId || !bId || aId === bId) { return; }
    tol = num(tol, 0.02);
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var A = nMap[aId], B = nMap[bId];
    if (!A || !B) { return; }
    // 1. 寻找新线段与既有梁/墙及既有楼板自由边界的严格内交点，补建交点节点
    var checkSegs = [];
    (sf.beams || []).forEach(function (bm) { checkSegs.push({ a: bm.a, b: bm.b }); });
    (sf.walls || []).forEach(function (wl) { checkSegs.push({ a: wl.a, b: wl.b }); });
    (sf.slabs || []).forEach(function (sl) {
      var sIds = sl.nodeIds || [];
      for (var i = 0; i < sIds.length; i++) {
        var u = sIds[i], v = sIds[(i + 1) % sIds.length];
        if (u && v && u !== v) { checkSegs.push({ a: u, b: v }); }
      }
    });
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
    // 2. 将被端点或新交点穿过的既有梁/无洞墙打断（同步切分荷载与迁移 Layer 3 覆写）
    planarizeStdFloorEdges(sf, tol, proj);
  }

  function addStdBeamAutoSplit(sf, aId, bId, opts) {
    if (!sf || !aId || !bId || aId === bId) { return []; }
    opts = opts || {};
    var tol = num(opts.tol, 0.02);
    if (opts.autoSplit !== false) {
      splitExistingAtNewSegment(sf, aId, bId, tol, opts.proj);
    }
    var chain = (opts.autoSplit !== false) ? pointsOnSegmentNodes(sf, aId, bId, tol) : [aId, bId];
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var pA = nMap[aId], pB = nMap[bId];
    var Ltot = (pA && pB) ? (Math.hypot(pB.x - pA.x, pB.y - pA.y) || 1) : 1;
    var dzA0 = num(opts.dzA, 0), dzB0 = num(opts.dzB, 0);
    var out = [];
    var nSegs = chain.length - 1;
    for (var i = 0; i < nSegs; i++) {
      var isFirst = (i === 0);
      var isLast = (i === nSegs - 1);
      var n1 = nMap[chain[i]], n2 = nMap[chain[i + 1]];
      var t1 = (nSegs > 1 && pA && n1) ? Math.max(0, Math.min(1, Math.hypot(n1.x - pA.x, n1.y - pA.y) / Ltot)) : (i / Math.max(1, nSegs));
      var t2 = (nSegs > 1 && pA && n2) ? Math.max(0, Math.min(1, Math.hypot(n2.x - pA.x, n2.y - pA.y) / Ltot)) : ((i + 1) / Math.max(1, nSegs));
      var segEcc = opts.ecc;
      if (nSegs > 1 && opts.ecc) {
        var eSeg = {
          dxA: isFirst ? num(opts.ecc.dxA, 0) : 0, dyA: isFirst ? num(opts.ecc.dyA, 0) : 0, dzA: isFirst ? num(opts.ecc.dzA, 0) : 0,
          dxB: isLast ? num(opts.ecc.dxB, 0) : 0, dyB: isLast ? num(opts.ecc.dyB, 0) : 0, dzB: isLast ? num(opts.ecc.dzB, 0) : 0
        };
        segEcc = (eSeg.dxA || eSeg.dyA || eSeg.dzA || eSeg.dxB || eSeg.dyB || eSeg.dzB) ? eSeg : undefined;
      }
      var segLoads = (nSegs > 1 && opts.loads)
        ? splitCaseLoadsForInterval(opts.loads, t1 * Ltot, t2 * Ltot, isLast)
        : opts.loads;
      var segOpts = Object.assign({}, opts, {
        dzA: nSegs > 1 ? round6(dzA0 + (dzB0 - dzA0) * t1) : dzA0,
        dzB: nSegs > 1 ? round6(dzA0 + (dzB0 - dzA0) * t2) : dzB0,
        ecc: segEcc,
        loads: segLoads,
        releaseA: isFirst ? !!opts.releaseA : false,
        releaseB: isLast ? !!opts.releaseB : false
      });
      delete segOpts.id;
      if (nSegs === 1 && opts.id) { segOpts.id = opts.id; }
      var bm = addStdBeam(sf, chain[i], chain[i + 1], segOpts);
      if (bm) { out.push(bm); }
    }
    // 基础功能：新增梁形成闭合切分时，自动把被切穿的既有导荷板/壳板/板洞细分为子板并继承原属性（绝不在空洞生板）
    if (opts.autoSplit !== false && opts.autoSplitSlabs !== false && sf.slabs && sf.slabs.length) {
      subdivideIntersectedSlabs(sf, { tol: tol, proj: opts.proj, planarize: false });
    }
    return out;
  }

  function addStdWallAutoSplit(sf, aId, bId, opts) {
    if (!sf || !aId || !bId || aId === bId) { return []; }
    opts = opts || {};
    var tol = num(opts.tol, 0.02);
    if (opts.autoSplit !== false) {
      splitExistingAtNewSegment(sf, aId, bId, tol, opts.proj);
    }
    var chain = (opts.autoSplit !== false) ? pointsOnSegmentNodes(sf, aId, bId, tol) : [aId, bId];
    var out = [];
    for (var i = 0; i < chain.length - 1; i++) {
      var wlOpts = Object.assign({}, opts);
      if (chain.length - 1 > 1) { delete wlOpts.id; }
      var wl = addStdWall(sf, chain[i], chain[i + 1], wlOpts);
      if (wl) { out.push(wl); }
    }
    if (opts.autoSplit !== false && opts.autoSplitSlabs !== false && sf.slabs && sf.slabs.length) {
      subdivideIntersectedSlabs(sf, { tol: tol, proj: opts.proj, planarize: false });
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
    var segMeta = [];
    for (var s = 0; s < chain.length - 1; s++) {
      var t0 = chain[s].t, t1 = chain[s + 1].t;
      var isFirst = (s === 0);
      var isLast = (s === chain.length - 2);
      var seg = addStdBeam(sf, chain[s].id, chain[s + 1].id, {
        role: bm.role,
        dzA: round6(dzA0 + (dzB0 - dzA0) * t0),
        dzB: round6(dzA0 + (dzB0 - dzA0) * t1),
        offset: num(bm.offset, 0),
        stiffFactor: bm.stiffFactor,
        mat: bm.mat ? clone(bm.mat) : null,
        sec: bm.sec ? clone(bm.sec) : null,
        rebar: bm.rebar ? clone(bm.rebar) : null,
        releaseA: isFirst ? !!bm.releaseA : false,
        releaseB: isLast ? !!bm.releaseB : false,
        loads: splitCaseLoadsForInterval(bm.loads, t0 * L, t1 * L, isLast)
      });
      if (seg) {
        if (bm.ecc) {
          var eSeg = {
            dxA: isFirst ? num(bm.ecc.dxA, 0) : 0, dyA: isFirst ? num(bm.ecc.dyA, 0) : 0, dzA: isFirst ? num(bm.ecc.dzA, 0) : 0,
            dxB: isLast ? num(bm.ecc.dxB, 0) : 0, dyB: isLast ? num(bm.ecc.dyB, 0) : 0, dzB: isLast ? num(bm.ecc.dzB, 0) : 0
          };
          seg.ecc = (eSeg.dxA || eSeg.dyA || eSeg.dzA || eSeg.dxB || eSeg.dyB || eSeg.dzB) ? eSeg : null;
        }
        created.push(seg);
        segMeta.push({ id: seg.id, x0: t0 * L, x1: t1 * L, isFirst: isFirst, isLast: isLast });
      }
    }
    migrateSplitStdItemOverrides(opts.proj, sf.id, "beams", bm.id, segMeta);
    return created;
  }

  function subdivideStdBeam(sf, beamId, nSegs, opts) {
    opts = opts || {};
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
    var L = Math.hypot(B.x - A.x, B.y - A.y) || 1;
    var dzA0 = num(bm.dzA, 0), dzB0 = num(bm.dzB, 0);
    var chain = [bm.a];
    for (var k = 1; k < nSegs; k++) {
      var t = k / nSegs;
      var nd = findOrAddStdNode(sf, A.x + (B.x - A.x) * t, A.y + (B.y - A.y) * t, { dzTop: num(A.dzTop, 0) + (num(B.dzTop, 0) - num(A.dzTop, 0)) * t }, 1e-3);
      chain.push(nd.id);
    }
    chain.push(bm.b);
    sf.beams.splice(idx, 1);
    var created = [];
    var segMeta = [];
    for (var s = 0; s < chain.length - 1; s++) {
      var t0 = s / nSegs, t1 = (s + 1) / nSegs;
      var isFirst = (s === 0);
      var isLast = (s === chain.length - 2);
      var nb = addStdBeam(sf, chain[s], chain[s + 1], {
        role: bm.role,
        dzA: round6(dzA0 + (dzB0 - dzA0) * t0),
        dzB: round6(dzA0 + (dzB0 - dzA0) * t1),
        offset: num(bm.offset, 0),
        stiffFactor: bm.stiffFactor,
        mat: bm.mat, sec: bm.sec, rebar: bm.rebar,
        loads: splitCaseLoadsForInterval(bm.loads, t0 * L, t1 * L, isLast),
        releaseA: isFirst ? !!bm.releaseA : false,
        releaseB: isLast ? !!bm.releaseB : false
      });
      if (nb) {
        if (bm.ecc) {
          var eSegS = {
            dxA: isFirst ? num(bm.ecc.dxA, 0) : 0, dyA: isFirst ? num(bm.ecc.dyA, 0) : 0, dzA: isFirst ? num(bm.ecc.dzA, 0) : 0,
            dxB: isLast ? num(bm.ecc.dxB, 0) : 0, dyB: isLast ? num(bm.ecc.dyB, 0) : 0, dzB: isLast ? num(bm.ecc.dzB, 0) : 0
          };
          nb.ecc = (eSegS.dxA || eSegS.dyA || eSegS.dzA || eSegS.dxB || eSegS.dyB || eSegS.dzB) ? eSegS : null;
        }
        created.push(nb);
        segMeta.push({ id: nb.id, x0: t0 * L, x1: t1 * L, isFirst: isFirst, isLast: isLast });
      }
    }
    migrateSplitStdItemOverrides(opts.proj, sf.id, "beams", bm.id, segMeta);
    return created;
  }

  // 清理绑定在指定标准层已删构件/节点 ID 上的全部 Layer 3 单层排除、属性覆写、荷载覆写与支座覆写，防止 ID 复用后“串数据”
  function cleanupDeletedStdItemOverrides(proj, sfId, deletedByCat) {
    if (!proj || !sfId || !deletedByCat) { return; }
    var colSet = {}, bmSet = {}, wlSet = {}, brSet = {}, slSet = {}, ndSet = {};
    (deletedByCat.columns || []).forEach(function (id) { colSet[id] = true; });
    (deletedByCat.beams || []).forEach(function (id) { bmSet[id] = true; });
    (deletedByCat.walls || []).forEach(function (id) { wlSet[id] = true; });
    (deletedByCat.braces || []).forEach(function (id) { brSet[id] = true; });
    (deletedByCat.slabs || []).forEach(function (id) { slSet[id] = true; });
    (deletedByCat.nodes || []).forEach(function (id) { ndSet[id] = true; });
    var memSet = Object.assign({}, colSet, bmSet, brSet);

    (proj.storyAssembly || []).forEach(function (st) {
      if (!st || st.stdFloorId !== sfId) { return; }
      var pfx = st.id + ":";
      if (st.exclusions) {
        if (Array.isArray(st.exclusions.columns)) { st.exclusions.columns = st.exclusions.columns.filter(function (id) { return !colSet[id]; }); }
        if (Array.isArray(st.exclusions.beams)) { st.exclusions.beams = st.exclusions.beams.filter(function (id) { return !bmSet[id]; }); }
        if (Array.isArray(st.exclusions.walls)) { st.exclusions.walls = st.exclusions.walls.filter(function (id) { return !wlSet[id]; }); }
        if (Array.isArray(st.exclusions.braces)) { st.exclusions.braces = st.exclusions.braces.filter(function (id) { return !brSet[id]; }); }
        if (Array.isArray(st.exclusions.slabs)) { st.exclusions.slabs = st.exclusions.slabs.filter(function (id) { return !slSet[id]; }); }
      }
      if (proj.storyOverrides) {
        if (proj.storyOverrides.members) {
          Object.keys(memSet).forEach(function (id) { delete proj.storyOverrides.members[pfx + id]; });
        }
        if (proj.storyOverrides.walls) {
          Object.keys(wlSet).forEach(function (id) { delete proj.storyOverrides.walls[pfx + id]; });
        }
        if (proj.storyOverrides.slabs) {
          Object.keys(slSet).forEach(function (id) { delete proj.storyOverrides.slabs[pfx + id]; });
        }
      }
      if (proj.storyLoadOverrides) {
        if (proj.storyLoadOverrides.memberLoads) {
          Object.keys(memSet).forEach(function (id) { delete proj.storyLoadOverrides.memberLoads[pfx + id]; });
        }
        if (proj.storyLoadOverrides.nodeLoads && Object.keys(ndSet).length) {
          Object.keys(proj.storyLoadOverrides.nodeLoads).forEach(function (k) {
            if (k.indexOf(pfx) === 0) {
              var parts = k.split(":");
              if (parts.length >= 2 && ndSet[parts[1]]) { delete proj.storyLoadOverrides.nodeLoads[k]; }
            }
          });
        }
      }
      if (proj.nodeBcOverrides && Object.keys(ndSet).length) {
        var bcPfx = "story:" + st.id + ":";
        Object.keys(proj.nodeBcOverrides).forEach(function (k) {
          if (k.indexOf(bcPfx) === 0) {
            var parts = k.split(":");
            if (parts.length >= 3 && ndSet[parts[2]]) { delete proj.nodeBcOverrides[k]; }
          }
        });
      }
    });
  }

  // 清理指定自然层集合的全部 Layer 3 覆写、排除与荷载/支座覆写（用于删标准层换绑或清空标准层）
  function clearStoryOverridesForStories(proj, storyIdSet, opts) {
    if (!proj || !storyIdSet) { return; }
    opts = opts || {};
    var keepNodeOv = !!opts.keepNodeOverrides;
    (proj.storyAssembly || []).forEach(function (st) {
      if (!st || !storyIdSet[st.id]) { return; }
      st.exclusions = { columns: [], beams: [], walls: [], braces: [], slabs: [] };
    });
    function delByStoryPrefix(map) {
      if (!map || typeof map !== "object") { return; }
      Object.keys(map).forEach(function (k) {
        var stId = k.split(":")[0];
        if (storyIdSet[stId]) { delete map[k]; }
      });
    }
    if (proj.storyOverrides) {
      delByStoryPrefix(proj.storyOverrides.members);
      delByStoryPrefix(proj.storyOverrides.walls);
      delByStoryPrefix(proj.storyOverrides.slabs);
    }
    if (proj.storyLoadOverrides) {
      delByStoryPrefix(proj.storyLoadOverrides.memberLoads);
      if (!keepNodeOv) { delByStoryPrefix(proj.storyLoadOverrides.nodeLoads); }
    }
    if (!keepNodeOv && proj.nodeBcOverrides) {
      Object.keys(proj.nodeBcOverrides).forEach(function (k) {
        var parts = k.split(":");
        if (parts[0] === "story" && storyIdSet[parts[1]]) { delete proj.nodeBcOverrides[k]; }
      });
    }
  }

  // 删除标准层节点前，将锚定在被删节点上的空间层杆件/面/节点平滑降级为固定坐标空间节点（防静默丢失）
  function degradeSpaceAnchorsForDeletedStdNodes(proj, sf, deletedNodeSet) {
    if (!proj || !sf || !proj.spaceLayer || !deletedNodeSet || !Object.keys(deletedNodeSet).length) { return; }
    var storySet = {};
    (proj.storyAssembly || []).forEach(function (st) {
      if (st && st.stdFloorId === sf.id) { storySet[st.id] = true; }
    });
    if (!Object.keys(storySet).length) { return; }
    computeStoryElevations(proj);
    function fixRef(ref) {
      if (!ref || ref.kind !== "story" || !storySet[ref.storyId] || !deletedNodeSet[ref.stdNodeId]) { return ref; }
      var p3 = resolveStoryRefCoord(proj, ref);
      if (!p3) { return ref; }
      var spn = addSpaceNode(proj, p3.x, p3.y, p3.z, null, 1e-3);
      return { kind: "space", nodeId: spn.id };
    }
    (proj.spaceLayer.members || []).forEach(function (sm) {
      sm.aRef = fixRef(sm.aRef);
      sm.bRef = fixRef(sm.bRef);
    });
    (proj.spaceLayer.areas || []).forEach(function (sa) {
      sa.nodeRefs = (sa.nodeRefs || []).map(fixRef);
    });
    (proj.spaceLayer.nodes || []).forEach(function (spn) {
      if (spn && spn.anchor && spn.anchor.kind === "story" && storySet[spn.anchor.storyId] && deletedNodeSet[spn.anchor.stdNodeId]) {
        var p3a = resolveStoryRefCoord(proj, spn.anchor);
        if (p3a) { spn.x = p3a.x; spn.y = p3a.y; spn.z = p3a.z; }
        spn.anchor = null;
      }
    });
  }

  function deleteStdNodes(sf, nodeIds, proj) {
    if (!sf || !nodeIds || !nodeIds.length) { return 0; }
    var set = {};
    nodeIds.forEach(function (id) { set[id] = true; });
    degradeSpaceAnchorsForDeletedStdNodes(proj, sf, set);
    var before = (sf.nodes || []).length;
    var delCols = [], delBeams = [], delWalls = [], delBraces = [], delSlabs = [];
    sf.nodes = (sf.nodes || []).filter(function (n) { return !set[n.id]; });
    sf.columns = (sf.columns || []).filter(function (c) {
      if (set[c.nodeId]) { delCols.push(c.id); return false; }
      return true;
    });
    sf.beams = (sf.beams || []).filter(function (b) {
      if (set[b.a] || set[b.b]) { delBeams.push(b.id); return false; }
      return true;
    });
    sf.walls = (sf.walls || []).filter(function (w) {
      if (set[w.a] || set[w.b]) { delWalls.push(w.id); return false; }
      return true;
    });
    sf.braces = (sf.braces || []).filter(function (br) {
      if ((br.a && set[br.a.nodeId]) || (br.b && set[br.b.nodeId])) { delBraces.push(br.id); return false; }
      return true;
    });
    sf.slabs = (sf.slabs || []).filter(function (sl) {
      if ((sl.nodeIds || []).some(function (id) { return !!set[id]; })) { delSlabs.push(sl.id); return false; }
      return true;
    });
    if (sf.nodeLoads) {
      CASE_IDS.forEach(function (cid) {
        if (!sf.nodeLoads[cid]) { return; }
        Object.keys(set).forEach(function (id) { delete sf.nodeLoads[cid][id]; });
      });
    }
    cleanupDeletedStdItemOverrides(proj, sf.id, {
      nodes: Object.keys(set),
      columns: delCols,
      beams: delBeams,
      walls: delWalls,
      braces: delBraces,
      slabs: delSlabs
    });
    return before - sf.nodes.length;
  }

  function pruneOrphanStdNodes(sf, proj) {
    if (!sf) { return 0; }
    var used = {};
    (sf.columns || []).forEach(function (c) { used[c.nodeId] = true; });
    (sf.beams || []).forEach(function (b) { used[b.a] = true; used[b.b] = true; });
    (sf.walls || []).forEach(function (w) { used[w.a] = true; used[w.b] = true; });
    (sf.braces || []).forEach(function (br) { if (br.a) { used[br.a.nodeId] = true; } if (br.b) { used[br.b.nodeId] = true; } });
    (sf.slabs || []).forEach(function (sl) { (sl.nodeIds || []).forEach(function (id) { used[id] = true; }); });
    // 保护带有标准层节点约束、节点荷载的节点
    (sf.nodes || []).forEach(function (n) {
      if (n.bc && ["ux", "uy", "uz", "rx", "ry", "rz"].some(function (k) { return !!n.bc[k]; })) {
        used[n.id] = true;
      }
    });
    if (sf.nodeLoads) {
      CASE_IDS.forEach(function (cid) {
        var bucket = sf.nodeLoads[cid];
        if (!bucket) { return; }
        Object.keys(bucket).forEach(function (nid) {
          var ld = bucket[nid];
          if (ld && ["fx", "fy", "fz", "mx", "my", "mz"].some(function (k) { return Math.abs(num(ld[k], 0)) > 1e-12; })) {
            used[nid] = true;
          }
        });
      });
    }
    // 保护绑定了单层支座覆写、单层节点荷载覆写、或空间层 AnchorRef 锚定的节点
    if (proj) {
      var storySet = {};
      (proj.storyAssembly || []).forEach(function (st) {
        if (st && st.stdFloorId === sf.id) { storySet[st.id] = true; }
      });
      if (proj.nodeBcOverrides) {
        Object.keys(proj.nodeBcOverrides).forEach(function (k) {
          var p = k.split(":");
          if (p[0] === "story" && storySet[p[1]] && p[2]) { used[p[2]] = true; }
        });
      }
      if (proj.storyLoadOverrides && proj.storyLoadOverrides.nodeLoads) {
        Object.keys(proj.storyLoadOverrides.nodeLoads).forEach(function (k) {
          var p = k.split(":");
          if (storySet[p[0]] && p[1]) { used[p[1]] = true; }
        });
      }
      if (proj.spaceLayer) {
        var markRef = function (ref) {
          if (ref && ref.kind === "story" && storySet[ref.storyId] && ref.stdNodeId) { used[ref.stdNodeId] = true; }
        };
        (proj.spaceLayer.members || []).forEach(function (sm) { markRef(sm.aRef); markRef(sm.bRef); });
        (proj.spaceLayer.areas || []).forEach(function (sa) { (sa.nodeRefs || []).forEach(markRef); });
        (proj.spaceLayer.nodes || []).forEach(function (spn) { if (spn && spn.anchor) { markRef(spn.anchor); } });
      }
    }
    var orphans = (sf.nodes || []).filter(function (n) { return !used[n.id]; }).map(function (n) { return n.id; });
    return deleteStdNodes(sf, orphans, proj);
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
    var removedByCat = { columns: [], beams: [], walls: [], braces: [], slabs: [] };
    function filterOut(arr, ids, catKey) {
      if (!ids.length) { return arr; }
      var s = {}; ids.forEach(function (id) { s[id] = true; });
      var out = arr.filter(function (x) {
        if (s[x.id]) { removedByCat[catKey].push(x.id); return false; }
        return true;
      });
      count += arr.length - out.length;
      return out;
    }
    sf.columns = filterOut(sf.columns || [], sel.cols, "columns");
    sf.beams = filterOut(sf.beams || [], sel.beams, "beams");
    sf.walls = filterOut(sf.walls || [], sel.walls, "walls");
    sf.braces = filterOut(sf.braces || [], sel.braces, "braces");
    sf.slabs = filterOut(sf.slabs || [], sel.slabs, "slabs");
    cleanupDeletedStdItemOverrides(proj, sf.id, removedByCat);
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
        if (safeNodes.length) { count += deleteStdNodes(sf, safeNodes, proj); }
      } else {
        count += deleteStdNodes(sf, sel.nodes, proj);
      }
    }
    // 删除分界梁/墙后，若两侧相邻子板属性一致并围合成完整大闭合面，自动合并回整板以防中间悬空边导荷丢失
    if (removedByCat.beams.length || removedByCat.walls.length) {
      mergeAdjacentSlabsAfterEdgeRemoval(sf, proj);
    }
    return count;
  }

  // 删梁/删墙后自动合并共享被删边且属性一致的相邻子板（仅当合并后与新闭合梁/墙格面积一致且属性相同时才合并）
  function mergeAdjacentSlabsAfterEdgeRemoval(sf, proj) {
    if (!sf || !Array.isArray(sf.slabs) || sf.slabs.length < 2) { return 0; }
    var det = detectClosedFaces(sf, { planarize: false, proj: proj });
    if (!det || !det.faces || !det.faces.length) { return 0; }
    var nMap = det.nMap;
    var slabInfos = sf.slabs.map(function (sl) {
      var pts = (sl.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
      var area = pts.length >= 3 ? Math.abs(polySignedArea2D(pts)) : 0;
      return { slab: sl, pts: pts, area: area, interiorPt: pts.length >= 3 ? polyInteriorPoint2D(pts) : null };
    });
    var mergedCount = 0;
    var rmIds = {};
    var toAdd = [];
    det.faces.forEach(function (df) {
      if (df.existingSlab || !df.pts || df.pts.length < 3 || df.area <= 0.05) { return; }
      var inside = [];
      var sumA = 0;
      slabInfos.forEach(function (si) {
        if (rmIds[si.slab.id] || !si.interiorPt || si.area <= 0.05) { return; }
        if (pointInPoly2D(si.interiorPt.x, si.interiorPt.y, df.pts, 1e-3)) {
          inside.push(si);
          sumA += si.area;
        }
      });
      if (inside.length < 2) { return; }
      if (sumA < df.area * 0.90 || sumA > df.area * 1.05) { return; }
      var ref = inside[0].slab;
      var sameProps = inside.every(function (si) {
        var s = si.slab;
        return !!s.isOpening === !!ref.isOpening &&
               !!s.isCantilever === !!ref.isCantilever &&
               (s.loadMode || "twoWay") === (ref.loadMode || "twoWay") &&
               (s.diaphragm || "inherit") === (ref.diaphragm || "inherit") &&
               Math.abs(num(s.t, 0.12) - num(ref.t, 0.12)) <= 1e-4 &&
               Math.abs(num(s.loads && s.loads.D, 0) - num(ref.loads && ref.loads.D, 0)) <= 1e-4 &&
               Math.abs(num(s.loads && s.loads.L, 0) - num(ref.loads && ref.loads.L, 0)) <= 1e-4 &&
               ((s.mat && s.mat.label) || "") === ((ref.mat && ref.mat.label) || "");
      });
      if (!sameProps) { return; }
      var oldIds = inside.map(function (si) { rmIds[si.slab.id] = true; return si.slab.id; });
      toAdd.push({ ids: df.ids, ref: ref, oldIds: oldIds });
    });
    if (!toAdd.length) { return 0; }
    sf.slabs = sf.slabs.filter(function (s) { return !rmIds[s.id]; });
    toAdd.forEach(function (it) {
      var ref = it.ref;
      var mergedSl = addStdSlab(sf, it.ids, {
        t: ref.t,
        mat: ref.mat ? clone(ref.mat) : null,
        loadMode: ref.loadMode || "twoWay",
        diaphragm: ref.diaphragm || "inherit",
        isOpening: !!ref.isOpening,
        isCantilever: !!ref.isCantilever,
        loads: ref.loads ? clone(ref.loads) : { D: 0, L: 0 }
      });
      if (mergedSl && proj) {
        // 若所有被合并子板在某自然层均有相同的 L3 覆写，则保留迁移至合并后的大板
        (proj.storyAssembly || []).forEach(function (st) {
          if (!st || st.stdFloorId !== sf.id) { return; }
          if (proj.storyOverrides && proj.storyOverrides.slabs) {
            var ov0 = proj.storyOverrides.slabs[st.id + ":" + it.oldIds[0]];
            if (ov0) {
              var s0 = JSON.stringify(ov0);
              var allSameOv = it.oldIds.every(function (oid) {
                var o = proj.storyOverrides.slabs[st.id + ":" + oid];
                return o && JSON.stringify(o) === s0;
              });
              if (allSameOv) {
                proj.storyOverrides.slabs[st.id + ":" + mergedSl.id] = clone(ov0);
              }
            }
          }
        });
        cleanupDeletedStdItemOverrides(proj, sf.id, { slabs: it.oldIds });
      }
      if (mergedSl) { mergedCount++; }
    });
    return mergedCount;
  }

  // 移动节点缩短剪力墙后，自动裁剪/约束墙洞口避免越界
  function clampWallOpeningsToLength(sf) {
    if (!sf || !Array.isArray(sf.walls) || !sf.walls.length) { return; }
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    sf.walls.forEach(function (wl) {
      if (!wl || !Array.isArray(wl.openings) || !wl.openings.length) { return; }
      var A = nMap[wl.a], B = nMap[wl.b];
      if (!A || !B) { return; }
      var L = Math.hypot(B.x - A.x, B.y - A.y);
      if (L < 0.6) { wl.openings = []; return; }
      wl.openings = wl.openings.filter(function (op) { return op && typeof op === "object"; }).map(function (op) {
        var maxW = Math.max(0.4, L - 0.2);
        var w = Math.min(Math.max(0.4, num(op.width, 1.2)), maxW);
        var maxOff = Math.max(0.1, L - w - 0.1);
        var xOff = Math.max(0.1, Math.min(num(op.xOff, 0.2), maxOff));
        op.width = round6(w);
        op.xOff = round6(xOff);
        return op;
      });
    });
  }

  function remapStdNodeId(sf, oldId, newId, proj) {
    if (!sf || !oldId || !newId || oldId === newId) { return; }
    // 1. 合并节点支座约束与标准层节点荷载
    var oldN = (sf.nodes || []).filter(function (n) { return n.id === oldId; })[0];
    var newN = (sf.nodes || []).filter(function (n) { return n.id === newId; })[0];
    if (oldN && newN && oldN.bc) {
      newN.bc = newN.bc ? Object.assign({}, newN.bc) : { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false };
      ["ux", "uy", "uz", "rx", "ry", "rz"].forEach(function (k) { if (oldN.bc[k]) { newN.bc[k] = true; } });
    }
    if (sf.nodeLoads) {
      CASE_IDS.forEach(function (cid) {
        var b = sf.nodeLoads[cid];
        if (!b || !b[oldId]) { return; }
        if (!b[newId]) {
          b[newId] = clone(b[oldId]);
        } else {
          ["fx", "fy", "fz", "mx", "my", "mz"].forEach(function (k) {
            b[newId][k] = round6(num(b[newId][k], 0) + num(b[oldId][k], 0));
          });
        }
        delete b[oldId];
      });
    }
    // 2. 重映射构件几何引用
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
    // 3. 清理退化杆件并同步清理其 L3 覆写
    var degenBeams = [], degenWalls = [];
    sf.beams = (sf.beams || []).filter(function (b) {
      if (b.a === b.b) { degenBeams.push(b.id); return false; }
      return true;
    });
    sf.walls = (sf.walls || []).filter(function (w) {
      if (w.a === w.b) { degenWalls.push(w.id); return false; }
      return true;
    });
    if (degenBeams.length || degenWalls.length) {
      cleanupDeletedStdItemOverrides(proj, sf.id, { beams: degenBeams, walls: degenWalls });
    }
    // 4. 迁移该标准层关联自然层的节点支座覆写、单层节点荷载覆写及空间层 AnchorRef
    if (proj) {
      var storySet = {};
      (proj.storyAssembly || []).forEach(function (st) {
        if (st && st.stdFloorId === sf.id) { storySet[st.id] = true; }
      });
      if (proj.nodeBcOverrides) {
        Object.keys(proj.nodeBcOverrides).slice().forEach(function (k) {
          var p = k.split(":");
          if (p[0] === "story" && storySet[p[1]] && p[2] === oldId) {
            var dstK = "story:" + p[1] + ":" + newId + ":" + (p[3] || "top");
            var oldBc = proj.nodeBcOverrides[k];
            delete proj.nodeBcOverrides[k];
            if (!proj.nodeBcOverrides[dstK]) {
              proj.nodeBcOverrides[dstK] = oldBc;
            } else {
              ["ux", "uy", "uz", "rx", "ry", "rz"].forEach(function (d) {
                if (oldBc && oldBc[d]) { proj.nodeBcOverrides[dstK][d] = true; }
              });
            }
          }
        });
      }
      if (proj.storyLoadOverrides && proj.storyLoadOverrides.nodeLoads) {
        Object.keys(proj.storyLoadOverrides.nodeLoads).slice().forEach(function (k) {
          var p = k.split(":");
          if (storySet[p[0]] && p[1] === oldId) {
            var dstK = p[0] + ":" + newId + ":" + (p[2] || "top");
            var oldOv = proj.storyLoadOverrides.nodeLoads[k];
            delete proj.storyLoadOverrides.nodeLoads[k];
            if (!proj.storyLoadOverrides.nodeLoads[dstK]) {
              proj.storyLoadOverrides.nodeLoads[dstK] = oldOv;
            } else {
              Object.keys(oldOv || {}).forEach(function (cid) {
                if (!proj.storyLoadOverrides.nodeLoads[dstK][cid]) {
                  proj.storyLoadOverrides.nodeLoads[dstK][cid] = clone(oldOv[cid]);
                } else {
                  var dstC = proj.storyLoadOverrides.nodeLoads[dstK][cid];
                  var srcC = oldOv[cid];
                  if (dstC && srcC && dstC.load && srcC.load) {
                    ["fx", "fy", "fz", "mx", "my", "mz"].forEach(function (d) {
                      dstC.load[d] = round6(num(dstC.load[d], 0) + num(srcC.load[d], 0));
                    });
                  }
                }
              });
            }
          }
        });
      }
      if (proj.spaceLayer) {
        var remapRef = function (ref) {
          if (ref && ref.kind === "story" && storySet[ref.storyId] && ref.stdNodeId === oldId) {
            ref.stdNodeId = newId;
          }
        };
        (proj.spaceLayer.members || []).forEach(function (sm) { remapRef(sm.aRef); remapRef(sm.bRef); });
        (proj.spaceLayer.areas || []).forEach(function (sa) { (sa.nodeRefs || []).forEach(remapRef); });
        (proj.spaceLayer.nodes || []).forEach(function (spn) { if (spn && spn.anchor) { remapRef(spn.anchor); } });
      }
    }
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
        remapStdNodeId(sf, nid, hit.id, proj);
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
    if (sel.beams.length || sel.walls.length || sel.nodes.length) {
      clampWallOpeningsToLength(sf);
      subdivideIntersectedSlabs(sf, { proj: proj, planarize: true });
      if (rawSel) {
        if (Array.isArray(rawSel.beams) && rawSel.beams.length) {
          var liveB = {}; (sf.beams || []).forEach(function (b) { liveB[b.id] = true; });
          rawSel.beams = rawSel.beams.filter(function (id) { return !!liveB[id]; });
        }
        if (Array.isArray(rawSel.walls) && rawSel.walls.length) {
          var liveW = {}; (sf.walls || []).forEach(function (w) { liveW[w.id] = true; });
          rawSel.walls = rawSel.walls.filter(function (id) { return !!liveW[id]; });
        }
        if (Array.isArray(rawSel.slabs) && rawSel.slabs.length) {
          var liveS = {}; (sf.slabs || []).forEach(function (s) { liveS[s.id] = true; });
          rawSel.slabs = rawSel.slabs.filter(function (id) { return !!liveS[id]; });
        }
      }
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
          role: b.role, dzA: b.dzA, dzB: b.dzB, offset: b.offset, stiffFactor: b.stiffFactor, ecc: b.ecc,
          mat: b.mat, sec: b.sec, rebar: b.rebar,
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
        var nsl = addStdSlab(sf, nids, {
          t: sl.t, mat: sl.mat, loadMode: sl.loadMode, diaphragm: sl.diaphragm,
          isOpening: sl.isOpening, isCantilever: sl.isCantilever, loads: sl.loads
        });
        if (nsl) { created.slabs.push(nsl.id); }
      });
    }
    if (sf && (created.beams.length || created.walls.length)) {
      var preBeamIds = {}; (sf.beams || []).forEach(function (b) { if (created.beams.indexOf(b.id) < 0) { preBeamIds[b.id] = true; } });
      subdivideIntersectedSlabs(sf, { proj: proj, planarize: true });
      created.beams = (sf.beams || []).filter(function (b) { return !preBeamIds[b.id]; }).map(function (b) { return b.id; });
      var liveWC = {}; (sf.walls || []).forEach(function (w) { liveWC[w.id] = true; });
      created.walls = created.walls.filter(function (id) { return !!liveWC[id]; });
      var liveSC = {}; (sf.slabs || []).forEach(function (s) { liveSC[s.id] = true; });
      created.slabs = created.slabs.filter(function (id) { return !!liveSC[id]; });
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
          role: b.role, dzA: b.dzA, dzB: b.dzB, offset: b.offset, stiffFactor: b.stiffFactor, ecc: b.ecc,
          mat: b.mat, sec: b.sec, rebar: b.rebar,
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
        var nsl = addStdSlab(sf, nids, {
          t: sl.t, mat: sl.mat, loadMode: sl.loadMode, diaphragm: sl.diaphragm,
          isOpening: sl.isOpening, isCantilever: sl.isCantilever, loads: sl.loads
        });
        if (nsl) { created.slabs.push(nsl.id); }
      });
    }
    if (keepSource === false) {
      deleteStdSelection(proj, sf, sel);
    }
    if (sf && (created.beams.length || created.walls.length)) {
      var preBeamIdsM = {}; (sf.beams || []).forEach(function (b) { if (created.beams.indexOf(b.id) < 0) { preBeamIdsM[b.id] = true; } });
      subdivideIntersectedSlabs(sf, { proj: proj, planarize: true });
      created.beams = (sf.beams || []).filter(function (b) { return !preBeamIdsM[b.id]; }).map(function (b) { return b.id; });
      var liveWM = {}; (sf.walls || []).forEach(function (w) { liveWM[w.id] = true; });
      created.walls = created.walls.filter(function (id) { return !!liveWM[id]; });
      var liveSM = {}; (sf.slabs || []).forEach(function (s) { liveSM[s.id] = true; });
      created.slabs = created.slabs.filter(function (id) { return !!liveSM[id]; });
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

  function clearStdFloor(sf, keepNodes, proj) {
    if (!sf) { return false; }
    if (proj) {
      var storySet = {};
      (proj.storyAssembly || []).forEach(function (st) {
        if (st && st.stdFloorId === sf.id) { storySet[st.id] = true; }
      });
      if (!keepNodes) {
        var allNdSet = {};
        (sf.nodes || []).forEach(function (n) { allNdSet[n.id] = true; });
        degradeSpaceAnchorsForDeletedStdNodes(proj, sf, allNdSet);
      }
      clearStoryOverridesForStories(proj, storySet, { keepNodeOverrides: !!keepNodes });
    }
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
      (proj.spaceLayer.nodes || []).forEach(function (spn) {
        if (!spn || !spn.anchor || spn.anchor.kind !== "story" || !degradeStorySet[spn.anchor.storyId]) { return; }
        var p3n = resolveStoryRefCoord(proj, spn.anchor);
        if (!p3n) { spn.anchor = null; return; }
        if (!willDropStories && fallbackSf) {
          var matchNn = (fallbackSf.nodes || []).filter(function (n) {
            return Math.hypot(n.x - p3n.x, n.y - p3n.y) <= 1e-3;
          })[0];
          if (matchNn) {
            spn.anchor = { kind: "story", storyId: spn.anchor.storyId, stdNodeId: matchNn.id, zEnd: spn.anchor.zEnd || "top", dz: num(spn.anchor.dz, 0) };
            return;
          }
        }
        spn.x = p3n.x; spn.y = p3n.y; spn.z = p3n.z;
        spn.anchor = null;
      });
    }

    if (willDropStories) {
      usingStories.forEach(function (st) { removedStoryIds[st.id] = true; });
      clearStoryOverridesForStories(proj, removedStoryIds, { keepNodeOverrides: false });
      proj.storyAssembly = proj.storyAssembly.filter(function (st) { return !removedStoryIds[st.id]; });
    } else {
      // 改由 fallbackSfId 接管：先清空原标准层绑定在这些自然层上的全部 L3 覆写、荷载覆写与支座覆写，防止新旧同号构件串数据
      clearStoryOverridesForStories(proj, degradeStorySet, { keepNodeOverrides: false });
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

  // 楼层组装表统一应用入口：安全处理自然层删除与引用标准层切换（清理旧 L3 覆写防串数据，并平滑迁移/降级空间层锚点）
  function applyStoryAssembly(proj, nextAssembly) {
    if (!proj || !Array.isArray(nextAssembly) || !nextAssembly.length) { return false; }
    computeStoryElevations(proj);
    var oldById = {}, newById = {};
    (proj.storyAssembly || []).forEach(function (st) { if (st && st.id) { oldById[st.id] = st; } });
    nextAssembly.forEach(function (st) { if (st && st.id) { newById[st.id] = st; } });

    var removedSet = {}, reassignedSet = {};
    Object.keys(oldById).forEach(function (stId) {
      if (!newById[stId]) {
        removedSet[stId] = true;
      } else if (oldById[stId].stdFloorId !== newById[stId].stdFloorId) {
        reassignedSet[stId] = true;
      }
    });

    var hasRem = Object.keys(removedSet).length > 0;
    var hasReass = Object.keys(reassignedSet).length > 0;

    if ((hasRem || hasReass) && proj.spaceLayer) {
      var fixSpaceRef = function (ref) {
        if (!ref || ref.kind !== "story") { return ref; }
        if (!removedSet[ref.storyId] && !reassignedSet[ref.storyId]) { return ref; }
        var p3 = resolveStoryRefCoord(proj, ref);
        if (!p3) { return ref; }
        if (reassignedSet[ref.storyId]) {
          var targetSf = stdFloorById(proj, newById[ref.storyId].stdFloorId);
          if (targetSf) {
            var matchN = (targetSf.nodes || []).filter(function (n) {
              return Math.hypot(n.x - p3.x, n.y - p3.y) <= 1e-3;
            })[0];
            if (matchN) {
              return { kind: "story", storyId: ref.storyId, stdNodeId: matchN.id, zEnd: ref.zEnd || "top", dz: num(ref.dz, 0) };
            }
          }
        }
        var spn = addSpaceNode(proj, p3.x, p3.y, p3.z, null, 1e-3);
        return { kind: "space", nodeId: spn.id };
      };
      (proj.spaceLayer.members || []).forEach(function (sm) {
        sm.aRef = fixSpaceRef(sm.aRef);
        sm.bRef = fixSpaceRef(sm.bRef);
      });
      (proj.spaceLayer.areas || []).forEach(function (sa) {
        sa.nodeRefs = (sa.nodeRefs || []).map(fixSpaceRef);
      });
      (proj.spaceLayer.nodes || []).forEach(function (spn) {
        if (!spn || !spn.anchor || spn.anchor.kind !== "story") { return; }
        var stIdA = spn.anchor.storyId;
        if (!removedSet[stIdA] && !reassignedSet[stIdA]) { return; }
        var p3a = resolveStoryRefCoord(proj, spn.anchor);
        if (!p3a) { spn.anchor = null; return; }
        if (reassignedSet[stIdA]) {
          var targetSfA = stdFloorById(proj, newById[stIdA].stdFloorId);
          if (targetSfA) {
            var matchNa = (targetSfA.nodes || []).filter(function (n) {
              return Math.hypot(n.x - p3a.x, n.y - p3a.y) <= 1e-3;
            })[0];
            if (matchNa) {
              spn.anchor = { kind: "story", storyId: stIdA, stdNodeId: matchNa.id, zEnd: spn.anchor.zEnd || "top", dz: num(spn.anchor.dz, 0) };
              return;
            }
          }
        }
        spn.x = p3a.x; spn.y = p3a.y; spn.z = p3a.z;
        spn.anchor = null;
      });
    }

    if (hasRem) { clearStoryOverridesForStories(proj, removedSet, { keepNodeOverrides: false }); }
    if (hasReass) {
      clearStoryOverridesForStories(proj, reassignedSet, { keepNodeOverrides: false });
      nextAssembly.forEach(function (st) {
        if (st && reassignedSet[st.id]) {
          st.exclusions = { columns: [], beams: [], walls: [], braces: [], slabs: [] };
        }
      });
    }

    proj.storyAssembly = nextAssembly;
    cleanupOrphanStoryOverrides(proj);
    computeStoryElevations(proj);
    if (!storyById(proj, proj.activeStoryId) && proj.storyAssembly.length) {
      proj.activeStoryId = proj.storyAssembly[0].id;
    }
    return true;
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
      computeStoryElevations(proj);
      (sl.nodes || []).forEach(function (n) {
        if (!idSet[n.id]) { return; }
        if (n.anchor && n.anchor.kind === "story") {
          if (Math.abs(dx) <= 1e-9 && Math.abs(dy) <= 1e-9) {
            n.anchor.dz = round6(num(n.anchor.dz, 0) + dz);
            var p3v = resolveStoryRefCoord(proj, n.anchor);
            if (p3v) { n.x = p3v.x; n.y = p3v.y; n.z = p3v.z; }
            else { n.z = round6(n.z + dz); }
          } else {
            var p3h = resolveStoryRefCoord(proj, n.anchor);
            var bx = p3h ? p3h.x : n.x, by = p3h ? p3h.y : n.y, bz = p3h ? p3h.z : n.z;
            n.x = round6(bx + dx); n.y = round6(by + dy); n.z = round6(bz + dz);
            n.anchor = null;
          }
        } else {
          n.x = round6(n.x + dx); n.y = round6(n.y + dy); n.z = round6(n.z + dz);
        }
      });
      return spNodeIds.slice();
    }
    count = Math.max(1, Math.min(20, parseInt(count, 10) || 1));
    var origNodes = (sl.nodes || []).filter(function (n) { return idSet[n.id]; });
    var origMems = (sl.members || []).filter(function (m) {
      return m.aRef && m.aRef.kind === "space" && idSet[m.aRef.nodeId] &&
             m.bRef && m.bRef.kind === "space" && idSet[m.bRef.nodeId];
    });
    var origAreas = (sl.areas || []).filter(function (a) {
      return Array.isArray(a.nodeRefs) && a.nodeRefs.length >= 3 &&
             a.nodeRefs.every(function (r) { return r && r.kind === "space" && idSet[r.nodeId]; });
    });
    var createdIds = [];
    for (var k = 1; k <= count; k++) {
      var remap = {};
      origNodes.forEach(function (n) {
        var nn = addSpaceNode(proj, n.x + dx * k, n.y + dy * k, n.z + dz * k, n.bc, 1e-3);
        remap[n.id] = nn.id;
        createdIds.push(nn.id);
        if (sl.nodeLoads) {
          CASE_IDS.forEach(function (cid) {
            if (sl.nodeLoads[cid] && sl.nodeLoads[cid][n.id]) {
              sl.nodeLoads[cid][nn.id] = clone(sl.nodeLoads[cid][n.id]);
            }
          });
        }
      });
      origMems.forEach(function (m) {
        var na = remap[m.aRef.nodeId], nb = remap[m.bRef.nodeId];
        if (na && nb) {
          addSpaceMember(proj, { kind: "space", nodeId: na }, { kind: "space", nodeId: nb }, {
            kind: m.kind, mat: m.mat, sec: m.sec, rebar: m.rebar,
            releaseA: !!m.releaseA, releaseB: !!m.releaseB, loads: m.loads
          });
        }
      });
      origAreas.forEach(function (a) {
        var newRefs = a.nodeRefs.map(function (r) {
          var nid = remap[r.nodeId];
          return nid ? { kind: "space", nodeId: nid } : null;
        }).filter(Boolean);
        if (newRefs.length >= 3) {
          addSpaceArea(proj, newRefs, {
            etype: a.etype, loadMode: a.loadMode, mat: a.mat, sec: a.sec, rebar: a.rebar, loads: a.loads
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
        mat: normMatLabel(opts.mat || DEFAULT_MAT_CONC),
        matOverride: false,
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
      if (slab.isOpening) { return; }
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

  // 算前全楼逐层荷载分项统计表（类似 YJK/PKPM WMASS，严格计入 L3 覆写与排除）
  function sectionAreaSimple(sec, fbB, fbH) {
    if (!sec) { return fbB * fbH; }
    var tp = String(sec.type || "rect").toLowerCase();
    if (tp === "circle") { var d = num(sec.d, fbB); return Math.PI * d * d * 0.25; }
    if (tp === "pipe") {
      var dp = num(sec.d, 0.3), tpw = num(sec.t, 0.01);
      var di = Math.max(0, dp - 2 * tpw);
      return Math.PI * (dp * dp - di * di) * 0.25;
    }
    if (tp === "i" || tp === "h") {
      var h = num(sec.h, 0.4), b = num(sec.b, 0.2), tw = num(sec.tw, 0.008), tf = num(sec.tf, 0.012);
      return 2 * b * tf + Math.max(0, h - 2 * tf) * tw;
    }
    if (tp === "box") {
      var hb = num(sec.h, 0.3), bb = num(sec.b, 0.3), twb = num(sec.tw, 0.01), tfb = num(sec.tf, 0.01);
      return Math.max(0, hb * bb - Math.max(0, hb - 2 * tfb) * Math.max(0, bb - 2 * twb));
    }
    return Math.max(0, num(sec.b, fbB) * num(sec.h, fbH));
  }

  function concreteFcMpa(mat) {
    var lb = String((mat && mat.label) || "C30").toUpperCase();
    var mC = lb.match(/C(\d{2})/);
    var MAP = { 15: 7.2, 20: 9.6, 25: 11.9, 30: 14.3, 35: 16.7, 40: 19.1, 45: 21.1, 50: 23.1, 55: 25.3, 60: 27.5, 65: 29.7, 70: 31.8, 75: 33.8, 80: 35.9 };
    if (mC && MAP[mC[1]]) { return MAP[mC[1]]; }
    if (/^Q355|^Q345/.test(lb)) { return 305.0; }
    if (/^Q235/.test(lb)) { return 215.0; }
    if (/^Q390|^Q420/.test(lb)) { return 345.0; }
    return 14.3;
  }

  function gbLiveReductionByFloors(nAbove) {
    var n = Math.max(1, Math.round(num(nAbove, 1)));
    if (n <= 1) { return 1.0; }
    if (n === 2) { return 0.85; }
    if (n <= 5) { return 0.70; }
    if (n <= 8) { return 0.65; }
    if (n <= 20) { return 0.60; }
    return 0.55;
  }

  function effectiveStoryStdFloor(proj, st) {
    var sf = stdFloorById(proj, st.stdFloorId);
    if (!sf) { return null; }
    var ov = (proj.storyOverrides && typeof proj.storyOverrides === "object") ? proj.storyOverrides : { members: {}, slabs: {}, walls: {} };
    var ex = st.exclusions || {};
    var isEx = function (cat, id) { return Array.isArray(ex[cat]) && ex[cat].indexOf(id) >= 0; };
    var out = {
      id: sf.id,
      name: sf.name,
      nodes: (sf.nodes || []).slice(),
      columns: [],
      beams: [],
      walls: [],
      braces: [],
      slabs: [],
      nodeLoads: clone(sf.nodeLoads || emptyNodeLoads())
    };
    (sf.columns || []).forEach(function (c) {
      if (isEx("columns", c.id)) { return; }
      var o = clone(c);
      var mOv = ov.members && ov.members[st.id + ":" + c.id];
      if (mOv) {
        if (mOv.sec) { o.sec = clone(mOv.sec); }
        if (mOv.mat) { o.mat = clone(mOv.mat); }
      }
      out.columns.push(o);
    });
    (sf.beams || []).forEach(function (b) {
      if (isEx("beams", b.id)) { return; }
      var o = clone(b);
      var mOv = ov.members && ov.members[st.id + ":" + b.id];
      if (mOv) {
        if (mOv.sec) { o.sec = clone(mOv.sec); }
        if (mOv.mat) { o.mat = clone(mOv.mat); }
      }
      var lOvRoot = proj.storyLoadOverrides && proj.storyLoadOverrides.memberLoads;
      var lOv = lOvRoot && lOvRoot[st.id + ":" + b.id];
      if (lOv) {
        o.loads = o.loads || {};
        Object.keys(lOv).forEach(function (cid) {
          var spec = lOv[cid];
          if (!spec) { return; }
          if (spec.mode === "replace") { o.loads[cid] = clone(spec.loads || []); }
          else if (spec.mode === "add") { o.loads[cid] = (o.loads[cid] || []).concat(clone(spec.loads || [])); }
        });
      }
      out.beams.push(o);
    });
    (sf.walls || []).forEach(function (w) {
      if (isEx("walls", w.id)) { return; }
      var o = clone(w);
      var wOv = ov.walls && ov.walls[st.id + ":" + w.id];
      if (wOv) {
        if (isFiniteNum(wOv.t)) { o.t = Number(wOv.t); }
        if (wOv.mat) { o.mat = clone(wOv.mat); }
      }
      out.walls.push(o);
    });
    (sf.slabs || []).forEach(function (sl) {
      if (isEx("slabs", sl.id)) { return; }
      var o = clone(sl);
      var sOv = ov.slabs && ov.slabs[st.id + ":" + sl.id];
      if (sOv) {
        if (isFiniteNum(sOv.t)) { o.t = Number(sOv.t); }
        if (sOv.mat) { o.mat = clone(sOv.mat); }
        if (sOv.loadMode) { o.loadMode = String(sOv.loadMode); }
        if (sOv.loads) { o.loads = Object.assign({}, o.loads || {}, clone(sOv.loads)); }
      }
      out.slabs.push(o);
    });
    // 合并 Layer 3 单层节点荷载覆写 (key: "storyId:stdNodeId:top|bot")
    var nlOvRoot = proj.storyLoadOverrides && proj.storyLoadOverrides.nodeLoads;
    if (nlOvRoot && typeof nlOvRoot === "object") {
      var pfx = st.id + ":";
      Object.keys(nlOvRoot).forEach(function (k) {
        if (k.indexOf(pfx) !== 0) { return; }
        var parts = k.slice(pfx.length).split(":");
        var snId = parts[0];
        var zEnd = parts[1] || "top";
        if (zEnd !== "top" || !snId) { return; }
        var byC = nlOvRoot[k];
        if (!byC || typeof byC !== "object") { return; }
        Object.keys(byC).forEach(function (cid) {
          var sp = byC[cid];
          if (!sp || !sp.load) { return; }
          out.nodeLoads[cid] = out.nodeLoads[cid] || {};
          if (sp.mode === "replace") {
            out.nodeLoads[cid][snId] = clone(sp.load);
          } else {
            var prev = out.nodeLoads[cid][snId] || { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 };
            out.nodeLoads[cid][snId] = {
              fx: num(prev.fx, 0) + num(sp.load.fx, 0),
              fy: num(prev.fy, 0) + num(sp.load.fy, 0),
              fz: num(prev.fz, 0) + num(sp.load.fz, 0),
              mx: num(prev.mx, 0) + num(sp.load.mx, 0),
              my: num(prev.my, 0) + num(sp.load.my, 0),
              mz: num(prev.mz, 0) + num(sp.load.mz, 0)
            };
          }
        });
      });
    }
    return out;
  }

  function sumBeamDirectLoadsForStory(bm, L) {
    var dSum = 0, lSum = 0;
    function acc(arr) {
      var s = 0;
      (arr || []).forEach(function (ld) {
        if (!ld || ld._fromSlab || ld._selfWeight) { return; }
        if (ld.type === "point") { s += Math.abs(num(ld.P, 0)); }
        else if (ld.type === "trap") {
          var a = num(ld.c, 0), b = num(ld.d, L);
          s += 0.5 * Math.abs(num(ld.q1, 0) + num(ld.q2, 0)) * Math.max(0, b - a);
        } else {
          s += Math.abs(num(ld.q, 0)) * L;
        }
      });
      return s;
    }
    dSum = acc(bm.loads && bm.loads.D);
    lSum = acc(bm.loads && bm.loads.L);
    return { d: dSum, l: lSum };
  }

  function computeStoryLoadTable(rawProj, opts) {
    opts = opts || {};
    var proj = normalizeProject(rawProj);
    computeStoryElevations(proj);
    var autoSw = !!(opts.autoSlabSelfWeight != null ? opts.autoSlabSelfWeight : proj.autoSlabSelfWeight);
    var rows = [];
    var totArea = 0, totColSW = 0, totBeamSW = 0, totWallSW = 0, totSlabSW = 0;
    var totSlabAddD = 0, totBeamDirectD = 0, totNodeDirectD = 0, totD = 0, totL = 0;

    (proj.storyAssembly || []).forEach(function (st) {
      var sf = effectiveStoryStdFloor(proj, st);
      if (!sf) { return; }
      var nMap = {};
      (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
      var h = Math.max(0.5, num(st.height, 3.6));
      var areaM2 = 0, colSW = 0, beamSW = 0, wallSW = 0, slabSW = 0;
      var slabAddD = 0, slabL = 0, beamDirectD = 0, beamDirectL = 0, nodeDirectD = 0, nodeDirectL = 0;

      (sf.slabs || []).forEach(function (sl) {
        if (sl.isOpening) { return; }
        var pts = (sl.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
        if (pts.length < 3) { return; }
        var a = Math.abs(polySignedArea2D(pts));
        areaM2 += a;
        if (autoSw) { slabSW += a * Math.abs(slabSelfWeight(sl)); }
        slabAddD += a * Math.abs(num(sl.loads && sl.loads.D, 0));
        slabL += a * Math.abs(num(sl.loads && sl.loads.L, 0));
      });
      (sf.columns || []).forEach(function (c) {
        colSW += sectionAreaSimple(c.sec, 0.5, 0.5) * h * matUnitWeight(c.mat);
      });
      (sf.beams || []).forEach(function (b) {
        var A = nMap[b.a], B = nMap[b.b];
        if (!A || !B) { return; }
        var L = Math.hypot(B.x - A.x, B.y - A.y);
        beamSW += sectionAreaSimple(b.sec, 0.3, 0.6) * L * matUnitWeight(b.mat);
        var bd = sumBeamDirectLoadsForStory(b, L);
        beamDirectD += bd.d;
        beamDirectL += bd.l;
      });
      (sf.walls || []).forEach(function (w) {
        var A = nMap[w.a], B = nMap[w.b];
        if (!A || !B) { return; }
        var L = Math.hypot(B.x - A.x, B.y - A.y);
        var opArea = (w.openings || []).reduce(function (s, op) { return s + num(op.width, 0) * num(op.height, 0); }, 0);
        var wArea = Math.max(0, L * h - opArea);
        wallSW += wArea * Math.max(0.05, num(w.t, 0.25)) * matUnitWeight(w.mat);
      });
      var nlD = (sf.nodeLoads && sf.nodeLoads.D) || {};
      var nlL = (sf.nodeLoads && sf.nodeLoads.L) || {};
      Object.keys(nlD).forEach(function (nid) { nodeDirectD += Math.abs(num(nlD[nid] && nlD[nid].fz, 0)); });
      Object.keys(nlL).forEach(function (nid) { nodeDirectL += Math.abs(num(nlL[nid] && nlL[nid].fz, 0)); });

      var totalD = colSW + beamSW + wallSW + slabSW + slabAddD + beamDirectD + nodeDirectD;
      var totalL = slabL + beamDirectL + nodeDirectL;
      var unitD = areaM2 > 1e-3 ? totalD / areaM2 : 0;
      var unitL = areaM2 > 1e-3 ? totalL / areaM2 : 0;
      var unitTotal = unitD + unitL;
      rows.push({
        storyId: st.id, storyNo: st.storyNo, name: st.name,
        stdFloorId: sf.id, stdFloorName: sf.name, height: round3(h),
        baseElev: round3(st.baseElev), topElev: round3(st.topElev),
        areaM2: round2(areaM2),
        colSW: round2(colSW), beamSW: round2(beamSW), wallSW: round2(wallSW), slabSW: round2(slabSW),
        slabAddD: round2(slabAddD), beamDirectD: round2(beamDirectD), nodeDirectD: round2(nodeDirectD),
        slabL: round2(slabL), beamDirectL: round2(beamDirectL), nodeDirectL: round2(nodeDirectL),
        totalD: round2(totalD), totalL: round2(totalL), totalAll: round2(totalD + totalL),
        unitD: round2(unitD), unitL: round2(unitL), unitTotal: round2(unitTotal),
        ratioToPrev: null, isJump: false
      });

      totArea += areaM2; totColSW += colSW; totBeamSW += beamSW; totWallSW += wallSW; totSlabSW += slabSW;
      totSlabAddD += slabAddD; totBeamDirectD += beamDirectD; totNodeDirectD += nodeDirectD;
      totD += totalD; totL += totalL;
    });

    for (var i = 1; i < rows.length; i++) {
      var prev = rows[i - 1], cur = rows[i];
      if (prev.unitTotal > 0.5 && cur.unitTotal > 0.5) {
        cur.ratioToPrev = round2(cur.unitTotal / prev.unitTotal);
        if (cur.ratioToPrev > 1.45 || cur.ratioToPrev < 0.65) { cur.isJump = true; }
      }
    }

    return {
      autoSlabSelfWeight: autoSw,
      rows: rows,
      totals: {
        areaM2: round2(totArea),
        colSW: round2(totColSW), beamSW: round2(totBeamSW), wallSW: round2(totWallSW), slabSW: round2(totSlabSW),
        slabAddD: round2(totSlabAddD), beamDirectD: round2(totBeamDirectD), nodeDirectD: round2(totNodeDirectD),
        totalD: round2(totD), totalL: round2(totL), totalAll: round2(totD + totL),
        unitD: totArea > 1e-3 ? round2(totD / totArea) : 0,
        unitL: totArea > 1e-3 ? round2(totL / totArea) : 0,
        unitTotal: totArea > 1e-3 ? round2((totD + totL) / totArea) : 0
      }
    };
  }

  // 算前竖向几何导荷（从顶层向下按从属面积/梁端分配累加至各层柱底，无需有限元求解）
  function computeVerticalGravityTakedown(rawProj, opts) {
    opts = opts || {};
    var proj = normalizeProject(rawProj);
    computeStoryElevations(proj);
    var autoSw = !!(opts.autoSlabSelfWeight != null ? opts.autoSlabSelfWeight : proj.autoSlabSelfWeight);
    var useLiveRed = opts.applyLiveReduction !== false;
    var stories = proj.storyAssembly || [];
    var byStoryNode = {};
    var storiesOut = [];
    var colList = [];
    var carryByCoord = []; // [{ x, y, nD, nL, aTrib, floorsAbove }]

    function matchCarry(x, y) {
      var best = null, bd = 0.25;
      for (var i = 0; i < carryByCoord.length; i++) {
        var c = carryByCoord[i];
        var d = Math.hypot(c.x - x, c.y - y);
        if (d < bd) { bd = d; best = c; }
      }
      return best;
    }

    for (var si = stories.length - 1; si >= 0; si--) {
      var st = stories[si];
      var sf = effectiveStoryStdFloor(proj, st);
      if (!sf) { continue; }
      var h = Math.max(0.5, num(st.height, 3.6));
      var nMap = {};
      (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
      var xfer = computeStdFloorSlabTransfer(sf, { autoSlabSelfWeight: autoSw, proj: proj });

      var storyND = {}, storyNL = {}, storyATrib = {};
      var addN = function (nid, d, l, aT) {
        storyND[nid] = (storyND[nid] || 0) + (d || 0);
        storyNL[nid] = (storyNL[nid] || 0) + (l || 0);
        storyATrib[nid] = (storyATrib[nid] || 0) + (aT || 0);
      };

      // 估算板节点从属面积（用于柱墙受荷面积校核）
      (sf.slabs || []).forEach(function (sl) {
        if (sl.isOpening) { return; }
        var pts = (sl.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
        if (pts.length < 3) { return; }
        var ar = Math.abs(polySignedArea2D(pts));
        var perN = ar / pts.length;
        pts.forEach(function (p) { addN(p.id, 0, 0, perN); });
      });

      // 梁传递（板导荷 + 梁直接荷载 + 梁自重 → 对分至两端节点）
      (sf.beams || []).forEach(function (b) {
        var A = nMap[b.a], B = nMap[b.b];
        if (!A || !B) { return; }
        var L = Math.hypot(B.x - A.x, B.y - A.y);
        var tr = xfer[b.id] || { totalD: 0, totalL: 0 };
        var bd = sumBeamDirectLoadsForStory(b, L);
        var sw = sectionAreaSimple(b.sec, 0.3, 0.6) * L * matUnitWeight(b.mat);
        var fD = Math.abs(num(tr.totalD, 0)) + bd.d + sw;
        var fL = Math.abs(num(tr.totalL, 0)) + bd.l;
        addN(b.a, fD * 0.5, fL * 0.5, 0);
        addN(b.b, fD * 0.5, fL * 0.5, 0);
      });

      // 剪力墙自重对分至墙端节点
      (sf.walls || []).forEach(function (w) {
        var A = nMap[w.a], B = nMap[w.b];
        if (!A || !B) { return; }
        var L = Math.hypot(B.x - A.x, B.y - A.y);
        var opArea = (w.openings || []).reduce(function (s, op) { return s + num(op.width, 0) * num(op.height, 0); }, 0);
        var sw = Math.max(0, L * h - opArea) * Math.max(0.05, num(w.t, 0.25)) * matUnitWeight(w.mat);
        addN(w.a, sw * 0.5, 0, 0);
        addN(w.b, sw * 0.5, 0, 0);
      });

      // 节点直接竖向荷载
      var nlD = (sf.nodeLoads && sf.nodeLoads.D) || {};
      var nlL = (sf.nodeLoads && sf.nodeLoads.L) || {};
      Object.keys(nlD).forEach(function (nid) { addN(nid, Math.abs(num(nlD[nid] && nlD[nid].fz, 0)), 0, 0); });
      Object.keys(nlL).forEach(function (nid) { addN(nid, 0, Math.abs(num(nlL[nid] && nlL[nid].fz, 0)), 0); });

      // 汇总至本层柱，并与上层传递下来的轴力叠加
      var nextCarry = [];
      var stRows = [];
      (sf.columns || []).forEach(function (col) {
        var nd = nMap[col.nodeId];
        if (!nd) { return; }
        var aCol = sectionAreaSimple(col.sec, 0.5, 0.5);
        var colSw = aCol * h * matUnitWeight(col.mat);
        var above = matchCarry(nd.x, nd.y);
        var nDSt = (storyND[col.nodeId] || 0) + colSw;
        var nLSt = (storyNL[col.nodeId] || 0);
        var aTSt = (storyATrib[col.nodeId] || 0);
        var nDCum = nDSt + (above ? above.nD : 0);
        var nLCum = nLSt + (above ? above.nL : 0);
        var aTribCum = aTSt + (above ? above.aTrib : 0);
        var floorsAbove = 1 + (above ? above.floorsAbove : 0);
        var liveFac = useLiveRed ? gbLiveReductionByFloors(floorsAbove) : 1.0;
        var nLRed = nLCum * liveFac;
        var nDes = 1.3 * nDCum + 1.5 * nLRed;
        var fcMpa = concreteFcMpa(col.mat);
        var muN = (aCol > 1e-6 && fcMpa > 0) ? (nDes / (fcMpa * 1000 * aCol)) : 0;

        var rec = {
          storyId: st.id, storyNo: st.storyNo, storyName: st.name,
          stdFloorId: sf.id, colId: col.id, stdNodeId: col.nodeId,
          x: round3(nd.x), y: round3(nd.y),
          sec: clone(col.sec || { type: "rect", b: 0.5, h: 0.5 }),
          aCol: round3(aCol), fcMpa: fcMpa,
          nDStory: round2(nDSt), nLStory: round2(nLSt),
          nDCum: round2(nDCum), nLCum: round2(nLCum),
          liveFactor: liveFac, nLReduced: round2(nLRed),
          nStdCum: round2(nDCum + nLCum),
          nDes: round2(nDes),
          aTribCum: round2(aTribCum),
          floorsAbove: floorsAbove,
          muN: round3(muN)
        };
        byStoryNode[st.id + ":" + col.nodeId] = rec;
        stRows.push(rec);
        colList.push(rec);
        nextCarry.push({ x: nd.x, y: nd.y, nD: nDCum, nL: nLCum, aTrib: aTribCum, floorsAbove: floorsAbove });
      });

      // 把未被柱接走但有剪力墙支撑的节点也向下传递（避免下层柱落到墙下丢轴力）
      var colNodeSet = {};
      (sf.columns || []).forEach(function (c) { colNodeSet[c.nodeId] = true; });
      (sf.walls || []).forEach(function (w) {
        [w.a, w.b].forEach(function (nid) {
          if (colNodeSet[nid]) { return; }
          var nd = nMap[nid];
          if (!nd) { return; }
          var above = matchCarry(nd.x, nd.y);
          nextCarry.push({
            x: nd.x, y: nd.y,
            nD: (storyND[nid] || 0) + (above ? above.nD : 0),
            nL: (storyNL[nid] || 0) + (above ? above.nL : 0),
            aTrib: (storyATrib[nid] || 0) + (above ? above.aTrib : 0),
            floorsAbove: 1 + (above ? above.floorsAbove : 0)
          });
          colNodeSet[nid] = true;
        });
      });

      carryByCoord = nextCarry;
      storiesOut.unshift({ storyId: st.id, storyNo: st.storyNo, storyName: st.name, stdFloorId: sf.id, cols: stRows });
    }

    return { applyLiveReduction: useLiveRed, stories: storiesOut, byStoryNode: byStoryNode, colList: colList };
  }

  // 全楼/当前标准层截面查找与批量替换
  function secKeyOfItem(kind, it) {
    if (!it) { return ""; }
    if (kind === "wall" || kind === "slab") { return "t=" + Math.round(num(it.t, kind === "wall" ? 0.25 : 0.12) * 1000); }
    var s = it.sec || { type: "rect", b: kind === "col" ? 0.5 : 0.3, h: kind === "col" ? 0.5 : 0.6 };
    var tp = String(s.type || "rect").toLowerCase();
    if (tp === "circle") { return "D" + Math.round(num(s.d, 0.4) * 1000); }
    if (tp === "pipe") { return "P" + Math.round(num(s.d, 0.3) * 1000) + "x" + Math.round(num(s.t, 0.01) * 1000); }
    if (tp === "i" || tp === "h") { return "H" + Math.round(num(s.h, 0.4) * 1000) + "x" + Math.round(num(s.b, 0.2) * 1000); }
    if (tp === "box") { return "B" + Math.round(num(s.b, 0.3) * 1000) + "x" + Math.round(num(s.h, 0.3) * 1000) + "x" + Math.round(num(s.tw, 0.01) * 1000); }
    return Math.round(num(s.b, 0.3) * 1000) + "x" + Math.round(num(s.h, 0.6) * 1000);
  }

  function replaceSectionAcrossProject(proj, opts) {
    opts = opts || {};
    var kind = opts.kind || "beam";
    var cat = kind === "col" ? "columns" : (kind === "beam" ? "beams" : (kind === "brace" ? "braces" : (kind === "wall" ? "walls" : "slabs")));
    var fromKey = String(opts.fromKey || "");
    var targets = (opts.scope === "current" && opts.stdFloorId)
      ? (proj.stdFloors || []).filter(function (s) { return s.id === opts.stdFloorId; })
      : (proj.stdFloors || []);
    var changedCount = 0;
    var affectedFloors = [];
    targets.forEach(function (sf) {
      var hits = 0;
      (sf[cat] || []).forEach(function (it) {
        if (secKeyOfItem(kind, it) !== fromKey) { return; }
        hits++;
        if (opts.dryRun) { return; }
        if (kind === "wall" || kind === "slab") {
          it.t = Math.max(0.05, num(opts.newT, num(it.t, 0.2)));
        } else if (opts.newSec) {
          it.sec = clone(opts.newSec);
        }
      });
      if (hits > 0) { changedCount += hits; affectedFloors.push({ id: sf.id, name: sf.name, count: hits }); }
    });
    return { changedCount: changedCount, affectedFloors: affectedFloors };
  }

  /* ==================== 5. 正向编译器 FrameYJK.compile ==================== */

  function compile(rawProj, opts) {
    opts = opts || {};
    var proj = normalizeProject(rawProj);
    computeStoryElevations(proj);
    var tol = Math.max(1e-4, num(opts.tol, 1e-3));
    var globalWallHmax = (opts.wallMeshHmax != null && isFiniteNum(opts.wallMeshHmax)) ? Math.max(0, Number(opts.wallMeshHmax)) : null;
    var globalSlabHmax = (opts.slabMeshHmax != null && isFiniteNum(opts.slabMeshHmax)) ? Math.max(0, Number(opts.slabMeshHmax)) : null;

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
      if (meta) {
        compileMap.areas[aid] = meta;
        if (meta.source === "stdWall") { a.meta = meta; }
      }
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
          mat: resolveStoryMat(st, col.mat), sec: col.sec, rebar: col.rebar, stiffFactor: col.stiffFactor,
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
          mat: resolveStoryMat(st, bm.mat), sec: bm.sec, rebar: bm.rebar, stiffFactor: null,
          role: bm.role || "main",
          releaseA: !!bm.releaseA, releaseB: !!bm.releaseB,
          ecc: bm.ecc ? clone(bm.ecc) : null,
          offset: isFiniteNum(bm.offset) ? Number(bm.offset) : 0,
          loads: clone(bm.loads || emptyCaseLoads()),
          l3Override: null
        });
      });
      (sf.walls || []).forEach(function (wl) {
        ctxS.walls.push({
          raw: wl, excluded: false,
          mat: resolveStoryMat(st, wl.mat), t: num(wl.t, 0.25), loads: wl.loads ? clone(wl.loads) : null,
          l3Override: null
        });
      });
      (sf.braces || []).forEach(function (br) {
        ctxS.braces.push({
          raw: br, excluded: false,
          mat: resolveStoryMat(st, br.mat), sec: br.sec, rebar: br.rebar, stiffFactor: null,
          releaseA: !!br.releaseA, releaseB: !!br.releaseB,
          loads: clone(br.loads || emptyCaseLoads()),
          l3Override: null
        });
      });
      (sf.slabs || []).forEach(function (slab) {
        ctxS.slabs.push({
          raw: slab, excluded: false,
          t: num(slab.t, 0.12), mat: resolveStoryMat(st, slab.mat || DEFAULT_MAT_CONC),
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

    function applyL3MemberPatch(rec, st, sf, itemId, isCol) {
      var key = st.id + ":" + itemId;
      var mOv = l3MemOv[key] || null;
      var lOv = l3MemLoadOv[key] || null;
      var modelFields = [];
      var loadFields = [];
      var mDiffs = [];
      if (mOv) {
        if (mOv.sec && !l3SecEquals(mOv.sec, rec.sec)) {
          mDiffs.push("截面 " + fmtL3Sec(rec.sec) + "→" + fmtL3Sec(mOv.sec));
          rec.sec = mOv.sec; modelFields.push("sec");
        }
        if (mOv.mat && !l3MatEquals(mOv.mat, rec.mat)) {
          mDiffs.push("材质 " + ((rec.mat && rec.mat.label) || "-") + "→" + (mOv.mat.label || "自定"));
          rec.mat = mOv.mat; modelFields.push("mat");
        }
        if (mOv.rebar) { rec.rebar = mOv.rebar; modelFields.push("rebar"); mDiffs.push("配筋改"); }
        if (mOv.stiffFactor) { rec.stiffFactor = mOv.stiffFactor; modelFields.push("stiffFactor"); mDiffs.push("刚度改"); }
        if (mOv.role && mOv.role !== rec.role) {
          mDiffs.push("角色 " + (rec.role || "-") + "→" + mOv.role);
          rec.role = mOv.role; modelFields.push("role");
        }
        if (mOv.releaseA !== undefined && !!mOv.releaseA !== !!rec.releaseA) {
          mDiffs.push((isCol ? "柱底 " : "A端 ") + (rec.releaseA ? "铰" : "刚") + "→" + (mOv.releaseA ? "铰" : "刚"));
          rec.releaseA = !!mOv.releaseA; modelFields.push("releaseA");
        }
        if (mOv.releaseB !== undefined && !!mOv.releaseB !== !!rec.releaseB) {
          mDiffs.push((isCol ? "柱顶 " : "B端 ") + (rec.releaseB ? "铰" : "刚") + "→" + (mOv.releaseB ? "铰" : "刚"));
          rec.releaseB = !!mOv.releaseB; modelFields.push("releaseB");
        }
        if (mOv.ecc !== undefined) { rec.ecc = mOv.ecc ? clone(mOv.ecc) : null; modelFields.push("ecc"); mDiffs.push("偏心改"); }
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
          hasLoadOverride: loadFields.length > 0,
          modelDiffText: mDiffs.join(" · "),
          loadDiffText: loadFields.length ? fmtL3MemLoads(lOv) : ""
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
        applyL3MemberPatch(rec, st, sf, rec.raw.id, true);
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
        applyL3MemberPatch(rec, st, sf, rec.raw.id, false);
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
          var wMF = [], wLF = [], wMDiffs = [];
          if (isFiniteNum(wOv.t) && Math.abs(Number(wOv.t) - num(rec.t, 0.25)) > 1e-4) {
            var newWT = Math.max(0.08, Number(wOv.t));
            wMDiffs.push("墙厚 " + Math.round(num(rec.t, 0.25) * 1000) + "→" + Math.round(newWT * 1000));
            rec.t = newWT; wMF.push("t");
          }
          if (wOv.mat && !l3MatEquals(wOv.mat, rec.mat)) {
            wMDiffs.push("材质 " + ((rec.mat && rec.mat.label) || "-") + "→" + (wOv.mat.label || "自定"));
            rec.mat = wOv.mat; wMF.push("mat");
          }
          if (isFiniteNum(wOv.meshHmax) && Math.abs(Number(wOv.meshHmax) - num(rec.raw && rec.raw.meshHmax, 0)) > 1e-4) {
            var newWH = Math.max(0, Math.min(20, Number(wOv.meshHmax)));
            wMDiffs.push("细分 " + (num(rec.raw && rec.raw.meshHmax, 0) > 0 ? (num(rec.raw.meshHmax, 0) + "m") : "总信息") + "→" + (newWH > 0 ? (newWH + "m") : "总信息"));
            rec.meshHmax = newWH; wMF.push("meshHmax");
          }
          if (wOv.loads && Object.keys(wOv.loads).length) { rec.loads = clone(wOv.loads); wLF.push("loads"); }
          var wAll = wMF.concat(wLF);
          if (wAll.length) {
            rec.l3Override = {
              fields: wAll, modelFields: wMF, loadFields: wLF,
              hasModelOverride: wMF.length > 0, hasLoadOverride: wLF.length > 0,
              modelDiffText: wMDiffs.join(" · "),
              loadDiffText: wLF.length ? fmtL3AreaLoads(wOv.loads) : ""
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
          var sMF = [], sLF = [], sMDiffs = [], sLDiffs = [];
          if (isFiniteNum(slOv.t) && Math.abs(Number(slOv.t) - num(rec.t, 0.12)) > 1e-4) {
            var newST = Math.max(0.04, Number(slOv.t));
            sMDiffs.push("板厚 " + Math.round(num(rec.t, 0.12) * 1000) + "→" + Math.round(newST * 1000));
            rec.t = newST; sMF.push("t");
          }
          if (slOv.mat && !l3MatEquals(slOv.mat, rec.mat)) {
            sMDiffs.push("材质 " + ((rec.mat && rec.mat.label) || "-") + "→" + (slOv.mat.label || "自定"));
            rec.mat = slOv.mat; sMF.push("mat");
          }
          if (slOv.loadMode && String(slOv.loadMode) !== String(rec.loadMode || "twoWay")) {
            sMDiffs.push("模式 " + fmtL3SlabMode(rec.loadMode) + "→" + fmtL3SlabMode(slOv.loadMode));
            rec.loadMode = String(slOv.loadMode); sMF.push("loadMode");
          }
          if (isFiniteNum(slOv.meshHmax) && Math.abs(Number(slOv.meshHmax) - num(rec.raw && rec.raw.meshHmax, 0)) > 1e-4) {
            var newSH = Math.max(0, Math.min(20, Number(slOv.meshHmax)));
            sMDiffs.push("细分 " + (num(rec.raw && rec.raw.meshHmax, 0) > 0 ? (num(rec.raw.meshHmax, 0) + "m") : "总信息") + "→" + (newSH > 0 ? (newSH + "m") : "总信息"));
            rec.meshHmax = newSH; sMF.push("meshHmax");
          }
          if (slOv.loads && typeof slOv.loads === "object") {
            var anySlLd = false;
            Object.keys(slOv.loads).forEach(function (cid) {
              if (isFiniteNum(slOv.loads[cid])) {
                var oV = isFiniteNum(rec.loads[cid]) ? Number(rec.loads[cid]) : 0;
                var nV = Number(slOv.loads[cid]);
                if (Math.abs(nV - oV) > 1e-6) {
                  sLDiffs.push(cid + ":" + fmtL3Num(oV) + "→" + fmtL3Num(nV));
                  rec.loads[cid] = nV;
                  anySlLd = true;
                }
              }
            });
            if (anySlLd) { sLF.push("loads"); }
          }
          var sAll = sMF.concat(sLF);
          var hasSwChg = !!(proj.autoSlabSelfWeight && sMF.indexOf("t") >= 0);
          if (sAll.length) {
            if (!sLDiffs.length && hasSwChg) { sLDiffs.push("自重随厚变"); }
            rec.l3Override = {
              fields: sAll, modelFields: sMF, loadFields: sLF,
              hasModelOverride: sMF.length > 0,
              hasLoadOverride: sLF.length > 0 || hasSwChg,
              modelDiffText: sMDiffs.join(" · "),
              loadDiffText: sLDiffs.join(" ")
            };
          }
        }
      });
    });

    // =========================================================================
    // LAYER 4（其实叫第四层不妥，实为处理流程）· 次级影响处理兜底（唯一派生出口：实体化/墙洞拆分/45°导荷/接触打断/分岛隔板/支座判定）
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
          var bmEccObj = rec.ecc ? clone(rec.ecc) : null;
          if (Math.abs(num(rec.offset, 0)) > 1e-6) {
            var bLenOff = Math.hypot(nB.x - nA.x, nB.y - nA.y) || 1;
            var nxOff = -(nB.y - nA.y) / bLenOff, nyOff = (nB.x - nA.x) / bLenOff;
            var ox = round6(nxOff * Number(rec.offset)), oy = round6(nyOff * Number(rec.offset));
            bmEccObj = bmEccObj || { dxA: 0, dyA: 0, dzA: 0, dxB: 0, dyB: 0, dzB: 0 };
            bmEccObj.dxA = round6(num(bmEccObj.dxA, 0) + ox);
            bmEccObj.dyA = round6(num(bmEccObj.dyA, 0) + oy);
            bmEccObj.dxB = round6(num(bmEccObj.dxB, 0) + ox);
            bmEccObj.dyB = round6(num(bmEccObj.dyB, 0) + oy);
          }
          if (bmEccObj && (bmEccObj.dxA || bmEccObj.dyA || bmEccObj.dzA || bmEccObj.dxB || bmEccObj.dyB || bmEccObj.dzB)) {
            memEcc[m.id] = bmEccObj;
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
        var wLocH = isFiniteNum(rec.meshHmax) ? Math.max(0, Number(rec.meshHmax)) : Math.max(0, num(wl.meshHmax, 0));
        var wEffH = wLocH > 0 ? wLocH : (globalWallHmax != null && globalWallHmax > 0 ? globalWallHmax : 0);

        var uxW = Lw > 1e-9 ? (bB.x - bA.x) / Lw : 1;
        var uyW = Lw > 1e-9 ? (bB.y - bA.y) / Lw : 0;
        if (!validOps.length || Lw < 1.0) {
          var wMeta = {
            source: "stdWall", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id,
            subKind: "pier", s0: 0, s1: round6(Lw), Lw: round6(Lw),
            ux: round6(uxW), uy: round6(uyW), zBot: round6(bA.z), zTop: round6(tA.z),
            adjOpeningLeft: false, adjOpeningRight: false
          };
          if (rec.l3Override) { wMeta.l3Override = clone(rec.l3Override); }
          var a = addCompiledArea(
            [bA.id, bB.id, tB.id, tA.id], wl.etype || "shell",
            wMat, { kind: "shell-thin", t: wT }, null, wLoads,
            wMeta,
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "wall" }
          );
          if (a) {
            if (wEffH > 0) { areaDiv[a.id] = { nx: 0, ny: 0, hmax: wEffH }; }
            storyAreaIds.push(a.id);
          }
          return;
        }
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
        function emitWallPanel(s0, s1, z0, z1, subKind, opInfo) {
          if (s1 - s0 <= 0.1 || z1 - z0 <= 0.1) { return null; }
          var p00 = wallPt(s0, z0, Math.abs(z0) <= tol);
          var p10 = wallPt(s1, z0, Math.abs(z0) <= tol);
          var p11 = wallPt(s1, z1, false);
          var p01 = wallPt(s0, z1, false);
          var wpMeta = {
            source: "stdWall", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id,
            subKind: subKind, s0: round6(s0), s1: round6(s1), Lw: round6(Lw),
            ux: round6(uxW), uy: round6(uyW), zBot: round6(bA.z + z0), zTop: round6(bA.z + z1),
            adjOpeningLeft: !!(opInfo && opInfo.adjLeft),
            adjOpeningRight: !!(opInfo && opInfo.adjRight)
          };
          if (opInfo && opInfo.openingId != null) { wpMeta.openingId = opInfo.openingId; }
          if (rec.l3Override) { wpMeta.l3Override = clone(rec.l3Override); }
          var ap = addCompiledArea(
            [p00.id, p10.id, p11.id, p01.id], wl.etype || "shell",
            wMat, { kind: "shell-thin", t: wT }, null, wLoads,
            wpMeta,
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "wall" }
          );
          if (ap) {
            if (wEffH > 0) { areaDiv[ap.id] = { nx: 0, ny: 0, hmax: wEffH }; }
            storyAreaIds.push(ap.id);
          }
          if (subKind === "pier" && Math.abs(z1 - Hw) <= tol) {
            var mEmb = addCompiledMember(
              p01.id, p11.id, "beam", null,
              wMat, { type: "rect", b: wT, h: Math.min(0.6, Math.max(0.3, Hw * 0.15)) }, null, null, null,
              { source: "stdWallEmbed", storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: wl.id },
              { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "wallEmbed" }
            );
            if (mEmb) { mEmb.isWallEmbed = true; storyMemberIds.push(mEmb.id); }
          }
          return ap;
        }
        var cursor = 0, prevHadOp = false;
        validOps.forEach(function (op) {
          var s0 = Math.max(cursor + 0.2, Math.min(Lw - 0.6, num(op.xOff, 1.0)));
          var s1 = Math.min(Lw - 0.2, s0 + num(op.width, 1.5));
          if (s1 - s0 < 0.3) { return; }
          var z0 = Math.max(0, Math.min(Hw - 0.5, num(op.zBot, 0)));
          var z1 = Math.min(Hw - 0.2, z0 + num(op.height, 2.2));
          emitWallPanel(cursor, s0, 0, Hw, "pier", { adjLeft: prevHadOp, adjRight: true, openingId: op.id });
          if (z0 > 0.15) { emitWallPanel(s0, s1, 0, z0, "sill", { openingId: op.id }); }
          var hCpl = Math.max(0.25, Hw - z1);
          var useShellCpl = !!(op.shellCoupling || wl.shellCoupling || (opts && opts.shellCouplingMode === "all") || ((opts && opts.shellCouplingMode === "deep") && ((s1 - s0) / Math.max(hCpl, 0.25) <= 2.5)));
          if (useShellCpl && hCpl > 0.15) {
            emitWallPanel(s0, s1, z1, Hw, "spandrel", { openingId: op.id });
          } else {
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
          }
          cursor = s1;
          prevHadOp = true;
        });
        emitWallPanel(cursor, Lw, 0, Hw, "pier", { adjLeft: prevHadOp, adjRight: false });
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

        var slKey = st.id + ":" + slab.id;
        var effT = rec.t, effMat = rec.mat, mode = rec.loadMode, effLoads = rec.loads;
        if (slab.isOpening) {
          compileMap.slabs[slKey] = {
            storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: slab.id,
            t: 0, mat: clone(effMat), loadMode: "opening", isOpening: true, loads: {},
            l3Override: rec.l3Override ? clone(rec.l3Override) : null
          };
          return;
        }
        ctxS.activeSlabNodeGroups.push(cornerNodes.map(function (cn) { return cn.id; }));
        var effSlab = { t: effT, mat: effMat, loadMode: mode, loads: effLoads, isOpening: false, isCantilever: !!slab.isCantilever };
        compileMap.slabs[slKey] = {
          storyId: st.id, storyNo: st.storyNo, stdFloorId: sf.id, itemId: slab.id,
          t: effT, mat: clone(effMat), loadMode: mode, isCantilever: !!slab.isCantilever, loads: clone(effLoads),
          l3Override: rec.l3Override ? clone(rec.l3Override) : null
        };

        var pts2 = cornerNodes.map(function (cn) { return { x: cn.x, y: cn.y, nid: cn.id }; });

        if (mode === "femShell" || mode === "elasticMembrane" || opts.materializeTransferSlabs) {
          var isMembraneSlab = (mode === "elasticMembrane");
          var isMatTransfer = (mode !== "femShell" && !isMembraneSlab && !!opts.materializeTransferSlabs);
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
          var slLocH = isFiniteNum(rec.meshHmax) ? Math.max(0, Number(rec.meshHmax)) : Math.max(0, num(slab.meshHmax, 0));
          var slEffH = slLocH > 0 ? slLocH : (globalSlabHmax != null && globalSlabHmax > 0 ? globalSlabHmax : 0);
          var a = addCompiledArea(
            cornerNodes.map(function (cn) { return cn.id; }), isMatTransfer ? "slab" : "shell",
            effMat, { kind: isMatTransfer ? "slab-transfer" : (isMembraneSlab ? "membrane" : "shell-thin"), t: effT }, null, shellLoads,
            slMeta,
            { storyNo: st.storyNo, storyId: st.id, isSpace: false, kind: "slab" }
          );
          if (a) {
            if (isMembraneSlab) { a.elasticMembrane = true; a.shellMode = "membrane"; a.loadMode = "elasticMembrane"; }
            if (isMatTransfer) { a.loadMode = mode; }
            else if (slEffH > 0) { areaDiv[a.id] = { nx: 0, ny: 0, hmax: slEffH }; }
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
      if (anyN) { compileMap.nodeLoadOverrides[nid] = { diffText: fmtL3NodeLoads(byCase) }; }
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
        mat: "C30",
        matOverride: false,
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
        mat: "C30", matOverride: false,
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
        loadMode: opts.loadMode || "twoWay"
      });
      added.forEach(function (sl) {
        var nids = (sl.nodeIds || []).map(Number).filter(function (id) { return !!nMap[id]; });
        if (nids.length < 3) { return; }
        var k = nids.slice().sort(function (x, y) { return x - y; }).join(",");
        var alreadyHas = !!existKeys[k];
        if (alreadyHas && !opts.includeExisting) { return; }
        existKeys[k] = true;
        detected.push({ nodeIds: nids, zElev: zE, t: sl.t, loadMode: sl.loadMode || "twoWay", alreadyExists: alreadyHas });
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
    applyStoryAssembly: applyStoryAssembly,
    addAxisLine: addAxisLine,
    offsetAxisLine: offsetAxisLine,
    deleteAxisLines: deleteAxisLines,
    updateBaseGrid: updateBaseGrid,
    addSubGrid: addSubGrid,
    deleteSubGrid: deleteSubGrid,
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
    clearStoryNodeLoadOverride: clearStoryNodeLoadOverride,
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
    detectClosedFaces: detectClosedFaces,
    subdivideIntersectedSlabs: subdivideIntersectedSlabs,
    generateSlabsAtSelection: generateSlabsAtSelection,
    regenerateAllFloorsSlabs: regenerateAllFloorsSlabs,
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
    DEFAULT_LOAD_TEMPLATES: DEFAULT_LOAD_TEMPLATES,
    calcInfillWallLineLoad: calcInfillWallLineLoad,
    inspectSlabAspect: inspectSlabAspect,
    computeStoryLoadTable: computeStoryLoadTable,
    computeVerticalGravityTakedown: computeVerticalGravityTakedown,
    secKeyOfItem: secKeyOfItem,
    replaceSectionAcrossProject: replaceSectionAcrossProject,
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
