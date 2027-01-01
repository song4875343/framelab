/**
 * FrameLab 一级菜单「预算」交互工作台控制器 (FrameBudgetUI)
 * 并列 raft_ui.js，负责专属 Ribbon、左侧构件导航树、可拖拽三窗构件分拆工作台
 * （左上角简化平面布置图含梁号与选中高亮 + 右上角拆筋立面大样 + 下方 22G101 计算式明细）、
 * 综合单价内联编辑与本地模板库、方案对比及「设计 ↔ 预算」双向深链。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.FrameBudgetUI = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  "use strict";

  var PRICE_STORAGE_KEY = "framelab_budget_price_tpl_v1";
  var SPLIT_STORAGE_KEY = "framelab_budget_split_v1";

  var host = null;
  var bound = false;
  var themeObs = null;
  var planResizeObs = null;

  function loadSplitPrefs() {
    var def = { leftPct: 46, topPct: 50 };
    try {
      var raw = typeof localStorage !== "undefined" && localStorage.getItem(SPLIT_STORAGE_KEY);
      if (raw) {
        var o = JSON.parse(raw);
        if (o && isFinite(o.leftPct) && isFinite(o.topPct)) {
          return {
            leftPct: Math.max(20, Math.min(80, Number(o.leftPct))),
            topPct: Math.max(22, Math.min(78, Number(o.topPct)))
          };
        }
      }
    } catch (_e) { /* ignore */ }
    return def;
  }

  function saveSplitPrefs(leftPct, topPct) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(SPLIT_STORAGE_KEY, JSON.stringify({ leftPct: leftPct, topPct: topPct }));
      }
    } catch (_e) { /* ignore */ }
  }

  var initSplit = loadSplitPrefs();

  var state = {
    view: "overview",          // "overview" | "gradeDia" | "byStory" | "details" | "compare"
    split3D: false,            // 👁 三维联动开关（默认关闭，构件分拆左上角优先显示简化平面布置图）
    leftPct: initSplit.leftPct,
    topPct: initSplit.topPct,
    search: "",
    catFilter: "all",          // "all" | "beam" | "col" | "wall" | "slab" | "foundation"
    storyFilter: "all",
    diaFilter: null,
    selectedCompId: null,
    selectedBarNo: null,
    planStoryNo: null,         // 左上角平面布置图当前显示楼层号
    planHoverCompId: null,
    planCam: { scale: 1, panX: 0, panY: 0 },
    svgCam: { scale: 1, panX: 0, panY: 0 },
    planScene: null,
    planTf: null,
    collapsedStories: {},
    takeoffRes: null,
    baselineRes: null,
    baselineName: "",
    lastFingerprint: "",
    cfgModalTab: "rules"
  };

  function $(id) {
    return (typeof document !== "undefined") ? document.getElementById(id) : null;
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function fx(v, d) {
    var n = Number(v);
    return isFinite(n) ? n.toFixed(d == null ? 2 : d) : "0";
  }

  function fmtInt(v) {
    return Math.round(Number(v) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function isLightTheme() {
    return typeof document !== "undefined" && document.body && document.body.classList.contains("light");
  }

  function getRT() {
    return (typeof globalThis !== "undefined" && globalThis.FrameRebarTakeoff) || null;
  }

  function getRP() {
    return (typeof globalThis !== "undefined" && globalThis.FrameRebarPlan) || null;
  }

  function getCfg() {
    var RT = getRT();
    var D = (host && host.getD && host.getD()) || {};
    if (!D.takeoffCfg && RT) { D.takeoffCfg = RT.defaultConfig(); }
    return D.takeoffCfg || (RT ? RT.defaultConfig() : {});
  }

  function getPriceCfg() {
    var RT = getRT();
    var D = (host && host.getD && host.getD()) || {};
    if (!D.takeoffPriceCfg && RT) {
      var saved = null;
      try {
        var raw = typeof localStorage !== "undefined" && localStorage.getItem(PRICE_STORAGE_KEY);
        if (raw) { saved = JSON.parse(raw); }
      } catch (_e) { saved = null; }
      D.takeoffPriceCfg = RT.defaultPriceConfig(saved || undefined);
    }
    return D.takeoffPriceCfg || (RT ? RT.defaultPriceConfig() : {});
  }

  function computeFingerprint(ctx) {
    var dr = ctx && ctx.designRes;
    var nMem = (ctx && ctx.model && ctx.model.members) ? ctx.model.members.length : 0;
    var nArea = (ctx && ctx.model && ctx.model.areas) ? ctx.model.areas.length : 0;
    var nCh = (dr && dr.beamChains) ? dr.beamChains.length : 0;
    var cfg = getCfg();
    return [nMem, nArea, nCh, dr ? 1 : 0, JSON.stringify(cfg)].join("|");
  }


  /* =========================================================================
   * 楼板配筋拆分增强：复用设计模块真实四边连续性(fixedEdges)与配筋结果，
   * 将支座负筋与分布筋直接关联至单块板四边（公共支座按归属去重、邻板保留引用跳转），
   * 同步更新平面图负筋叠加数据、汇总工程量与直接费预算。
   * ========================================================================= */

  function normalizeSlabSpecObj(raw, defDia, defGap) {
    var dia = defDia || 8, gap = defGap || 200, grade = "HRB400", tag = "C";
    if (raw && typeof raw === "object") {
      if (isFinite(raw.dia) && raw.dia > 0) { dia = Math.round(Number(raw.dia)); }
      if (isFinite(raw.gap) && raw.gap > 0) { gap = Math.round(Number(raw.gap)); }
      else if (isFinite(raw.spacing) && raw.spacing > 0) { gap = Math.round(Number(raw.spacing)); }
      if (raw.grade) { grade = String(raw.grade); }
      if (raw.tag) { tag = String(raw.tag); }
      else if (typeof raw.text === "string") {
        var m0 = raw.text.match(/([A-Za-zΦφ])?\s*(\d+)\s*@\s*(\d+)/);
        if (m0) {
          dia = Number(m0[2]) || dia;
          gap = Number(m0[3]) || gap;
        }
      }
    } else if (typeof raw === "string") {
      var m = raw.match(/([A-Za-zΦφ])?\s*(\d+)\s*@\s*(\d+)/);
      if (m) {
        if (m[1] === "A" || m[1] === "a") { tag = "A"; grade = "HPB300"; }
        else if (m[1] === "B" || m[1] === "b") { tag = "B"; grade = "HRB335"; }
        else if (m[1] === "D" || m[1] === "d") { tag = "D"; grade = "HRB500"; }
        dia = Number(m[2]) || dia;
        gap = Number(m[3]) || gap;
      }
    }
    if (grade === "HPB300") { tag = "A"; }
    else if (grade === "HRB500") { tag = "D"; }
    else { grade = "HRB400"; tag = "C"; }
    return { dia: dia, spacing: gap, grade: grade, tag: tag, text: tag + dia + "@" + gap };
  }

  function makeBudgetBarItem(opts, cfg, RT) {
    var dia = Number(opts.dia) || 8;
    var grade = opts.grade || "HRB400";
    var count = Math.max(0, Math.round(Number(opts.count) || 0));
    var rawLen = Math.max(0, Math.round(Number(opts.rawLenMm) || 0));
    var bendDeduct = (cfg && cfg.caliber === "centerline_fabric") ? Math.round(Number(opts.bendDeductMm) || 0) : 0;
    var singleLen = Math.max(0, rawLen - bendDeduct);
    var unitW = (RT && RT.lookupUnitWeight) ? RT.lookupUnitWeight(dia) : (0.006165 * dia * dia);
    var weightKg = opts.isSharedDedup ? 0 : Number(((singleLen / 1000) * count * unitW).toFixed(3));
    return {
      barNo: opts.barNo || 1,
      role: opts.role || "rebar",
      roleLabel: opts.roleLabel || "钢筋",
      specText: opts.specText || ("C" + dia),
      grade: grade,
      dia: dia,
      count: count,
      rawLenMm: rawLen,
      bendDeductMm: bendDeduct,
      singleLenMm: singleLen,
      unitWeightKgM: Number(unitW.toFixed(4)),
      weightKg: weightKg,
      shapeCode: opts.shapeCode || "STRAIGHT",
      shapeSegsMm: opts.shapeSegsMm || null,
      couplers: 0,
      welds: 0,
      isMeasure: !!opts.isMeasure,
      isSharedDedup: !!opts.isSharedDedup,
      refCompId: opts.refCompId || null,
      refCode: opts.refCode || null,
      edgeSide: opts.edgeSide || null,
      clause: opts.clause || "",
      formula: opts.formula || ""
    };
  }

  function calcSlabBarCount(netSpanMm, spacingMm, startOffsetMm, cfg) {
    var s = Math.max(50, Number(spacingMm) || 200);
    var off = (startOffsetMm != null) ? Number(startOffsetMm) : 50;
    var avail = Math.max(0, Number(netSpanMm) - 2 * off);
    var nRaw = avail / s;
    var mode = (cfg && cfg.countRoundMode) || "ceil_plus_1";
    if (mode === "floor_plus_1") { return Math.max(1, Math.floor(nRaw) + 1); }
    if (mode === "round_plus_1") { return Math.max(1, Math.round(nRaw) + 1); }
    return Math.max(1, Math.ceil(nRaw) + 1);
  }

  function polyBBox2D(pts) {
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    (pts || []).forEach(function (p) {
      if (p.x < minX) { minX = p.x; }
      if (p.x > maxX) { maxX = p.x; }
      if (p.y < minY) { minY = p.y; }
      if (p.y > maxY) { maxY = p.y; }
    });
    if (!isFinite(minX)) { return { minX: 0, maxX: 4, minY: 0, maxY: 4, lx: 4, ly: 4, cx: 2, cy: 2 }; }
    return {
      minX: minX, maxX: maxX, minY: minY, maxY: maxY,
      lx: Math.max(0.2, maxX - minX),
      ly: Math.max(0.2, maxY - minY),
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2
    };
  }

  function polyArea2D(pts) {
    if (!pts || pts.length < 3) { return 0; }
    var a = 0;
    for (var i = 0; i < pts.length; i++) {
      var p1 = pts[i], p2 = pts[(i + 1) % pts.length];
      a += (p1.x * p2.y - p2.x * p1.y);
    }
    return Math.abs(a) * 0.5;
  }

  function rebuildSlabComponentsFromScenes(res, ctx) {
    var RT = getRT();
    var RP = getRP();
    if (!RT || !RP || !res || !Array.isArray(res.components) || !ctx || !ctx.model) { return false; }
    var stories = getPlanStories(ctx);
    if (!stories.length) { return false; }

    var cfg = getCfg();
    var codeEd = (cfg && cfg.codeEdition) || "22G101";
    var seismicId = (ctx && ctx.seismicId) || "g2";
    var ratioInt = Number((cfg && cfg.slabNegRatioInterior) || 0.25);
    var measureFrom = (cfg && cfg.slabNegMeasureFrom) || "beam_center";
    var startOff = (cfg && cfg.startOffsetMm != null) ? Number(cfg.startOffsetMm) : 50;

    var rebuiltStorySet = {};
    var newSlabComps = [];

    stories.forEach(function (stObj) {
      var sc = buildBudgetPlanScene(ctx, stObj);
      if (!sc || !Array.isArray(sc.slabs) || !sc.slabs.length) { return; }
      var validSlabs = sc.slabs.filter(function (sl) { return sl && !sl.isOpening && sl.pts && sl.pts.length >= 3; });
      if (!validSlabs.length) { return; }

      rebuiltStorySet[String(stObj.storyNo)] = true;
      var storyNo = Number(stObj.storyNo);
      var storyLabel = stObj.name || (storyNo + "F");

      // 估算支座梁宽（从本层梁中取典型梁宽，默认 300mm）
      var beamWidths = (sc.beams || []).map(function (b) { return Math.round(Number((b.sec && b.sec.b) || 0.3) * 1000); }).filter(function (w) { return w >= 150 && w <= 1200; });
      var defaultBSup = beamWidths.length ? beamWidths[Math.floor(beamWidths.length / 2)] : 300;

      // 第 1 步：整理每块板的几何与真实设计配筋
      var slabMetaList = validSlabs.map(function (sl, sIdx) {
        var bb = polyBBox2D(sl.pts);
        var lxMm = Math.round(bb.lx * 1000);
        var lyMm = Math.round(bb.ly * 1000);
        var tMm = Math.round(Number(sl.t || (sl.r && sl.r.t) || 0.12) * 1000);
        var cMm = Math.round(Number((sl.r && sl.r.env && sl.r.env.cSlab) || 15));
        var concGrade = (sl.mat && sl.mat.label) || (typeof sl.mat === "string" ? sl.mat : null) || (sl.r && sl.r.mat) || "C30";
        var r = sl.r || null;
        if (!r && typeof globalThis !== "undefined" && globalThis.FrameDesign && globalThis.FrameDesign.designClassicSlab) {
          try {
            r = globalThis.FrameDesign.designClassicSlab({
              pts: sl.pts, t: tMm / 1000, mat: concGrade,
              loads: sl.loads || { D: -(25 * (tMm / 1000) + 1.5), L: -2.0 },
              fixedEdges: sl.fixedEdges || { L: false, R: false, B: false, T: false }
            });
          } catch (_e) { r = null; }
        }
        var codeBase = sl.yjkSlabId || sl.label || ("LB" + storyNo + "_" + (sIdx + 1));
        var code = /^LB/i.test(codeBase) ? codeBase : ("LB-" + codeBase);
        var compId = "SLAB:" + storyLabel + ":" + code;
        return {
          idx: sIdx,
          sl: sl,
          yjkSlabId: sl.yjkSlabId || null,
          areaId: sl.areaId != null ? sl.areaId : null,
          code: code,
          shortLabel: sl.label || sl.yjkSlabId || code,
          compId: compId,
          pts: sl.pts,
          bb: bb,
          lxMm: lxMm,
          lyMm: lyMm,
          lnx: Math.max(200, lxMm - defaultBSup),
          lny: Math.max(200, lyMm - defaultBSup),
          tMm: tMm,
          cMm: cMm,
          bSup: defaultBSup,
          areaM2: polyArea2D(sl.pts),
          concGrade: concGrade,
          specX: normalizeSlabSpecObj(r && r.specX, 8, 200),
          specY: normalizeSlabSpecObj(r && r.specY, 8, 200),
          specTopL: normalizeSlabSpecObj(r && r.specTopL, 8, 200),
          specTopR: normalizeSlabSpecObj(r && r.specTopR, 8, 200),
          specTopB: normalizeSlabSpecObj(r && r.specTopB, 8, 200),
          specTopT: normalizeSlabSpecObj(r && r.specTopT, 8, 200),
          edges: { L: null, R: null, B: null, T: null }
        };
      });

      // 第 2 步：提取每块板四边并按几何位置匹配公共支座（合并去重）
      var rawEdges = [];
      slabMetaList.forEach(function (sm) {
        var shortSpanMm = Math.min(sm.lxMm, sm.lyMm);
        var shortNetMm = Math.min(sm.lnx, sm.lny);
        rawEdges.push(
          { slabIdx: sm.idx, side: "L", dir: "x", coord: Math.round(sm.bb.minX * 1000), segA: Math.round(sm.bb.minY * 1000), segB: Math.round(sm.bb.maxY * 1000), inward: 1, l0: shortSpanMm, ln0: shortNetMm, spec: sm.specTopL, x1: sm.bb.minX, y1: sm.bb.minY, x2: sm.bb.minX, y2: sm.bb.maxY },
          { slabIdx: sm.idx, side: "R", dir: "x", coord: Math.round(sm.bb.maxX * 1000), segA: Math.round(sm.bb.minY * 1000), segB: Math.round(sm.bb.maxY * 1000), inward: -1, l0: shortSpanMm, ln0: shortNetMm, spec: sm.specTopR, x1: sm.bb.maxX, y1: sm.bb.minY, x2: sm.bb.maxX, y2: sm.bb.maxY },
          { slabIdx: sm.idx, side: "B", dir: "y", coord: Math.round(sm.bb.minY * 1000), segA: Math.round(sm.bb.minX * 1000), segB: Math.round(sm.bb.maxX * 1000), inward: 1, l0: shortSpanMm, ln0: shortNetMm, spec: sm.specTopB, x1: sm.bb.minX, y1: sm.bb.minY, x2: sm.bb.maxX, y2: sm.bb.minY },
          { slabIdx: sm.idx, side: "T", dir: "y", coord: Math.round(sm.bb.maxY * 1000), segA: Math.round(sm.bb.minX * 1000), segB: Math.round(sm.bb.maxX * 1000), inward: -1, l0: shortSpanMm, ln0: shortNetMm, spec: sm.specTopT, x1: sm.bb.minX, y1: sm.bb.maxY, x2: sm.bb.maxX, y2: sm.bb.maxY }
        );
      });

      // 配对公共支座边（方向一致、轴线坐标差 <= 150mm、线段重叠 > 300mm 且法向相反）
      var paired = {};
      var mergedGroups = [];
      for (var i = 0; i < rawEdges.length; i++) {
        if (paired[i]) { continue; }
        var eA = rawEdges[i];
        var matchIdx = -1;
        for (var j = i + 1; j < rawEdges.length; j++) {
          if (paired[j]) { continue; }
          var eB = rawEdges[j];
          if (eA.dir !== eB.dir || eA.inward === eB.inward) { continue; }
          if (Math.abs(eA.coord - eB.coord) > 150) { continue; }
          var ov = Math.min(eA.segB, eB.segB) - Math.max(eA.segA, eB.segA);
          if (ov > 300) { matchIdx = j; break; }
        }
        if (matchIdx >= 0) {
          paired[i] = true;
          paired[matchIdx] = true;
          var e2 = rawEdges[matchIdx];
          // 归属权固定给索引更小的板，避免重复计重
          var ownerE = (eA.slabIdx <= e2.slabIdx) ? eA : e2;
          var peerE = (eA.slabIdx <= e2.slabIdx) ? e2 : eA;
          var areaA = (ownerE.spec.dia * ownerE.spec.dia) / ownerE.spec.spacing;
          var areaB = (peerE.spec.dia * peerE.spec.dia) / peerE.spec.spacing;
          var winSpec = (areaB > areaA) ? peerE.spec : ownerE.spec;
          var posE = (ownerE.inward > 0) ? ownerE : peerE;
          var negE = (ownerE.inward < 0) ? ownerE : peerE;
          mergedGroups.push({
            isShared: true,
            ownerE: ownerE,
            peerE: peerE,
            spec: winSpec,
            dir: ownerE.dir,
            segA: Math.min(ownerE.segA, peerE.segA),
            segB: Math.max(ownerE.segB, peerE.segB),
            posL0: posE.l0, negL0: negE.l0,
            posLn0: posE.ln0, negLn0: negE.ln0,
            x1: ownerE.x1, y1: ownerE.y1, x2: ownerE.x2, y2: ownerE.y2
          });
        } else {
          paired[i] = true;
          mergedGroups.push({
            isShared: false,
            ownerE: eA,
            peerE: null,
            spec: eA.spec,
            dir: eA.dir,
            segA: eA.segA,
            segB: eA.segB,
            posL0: eA.inward > 0 ? eA.l0 : 0,
            negL0: eA.inward < 0 ? eA.l0 : 0,
            posLn0: eA.inward > 0 ? eA.ln0 : 0,
            negLn0: eA.inward < 0 ? eA.ln0 : 0,
            x1: eA.x1, y1: eA.y1, x2: eA.x2, y2: eA.y2
          });
        }
      }

      var sideLabelMap = { L: "左支座(-X)", R: "右支座(+X)", B: "下支座(-Y)", T: "上支座(+Y)" };

      // 第 3 步：计算每道支座负筋及其分布筋，挂载到对应板四边
      mergedGroups.forEach(function (mg) {
        var ownerSm = slabMetaList[mg.ownerE.slabIdx];
        var peerSm = mg.peerE ? slabMetaList[mg.peerE.slabIdx] : null;
        var Wseg = Math.max(300, mg.segB - mg.segA);
        var sp = mg.spec;
        var hookDown = Math.max(40, ownerSm.tMm - 2 * ownerSm.cMm);
        var nNeg = calcSlabBarCount(Wseg, sp.spacing, startOff, cfg);
        var dDist = (ownerSm.tMm <= 120) ? 6 : 8;
        var sDist = 250;

        if (mg.isShared && peerSm) {
          var ext1, ext2, flatLen;
          if (measureFrom === "beam_face") {
            ext1 = Math.ceil(ratioInt * mg.posLn0);
            ext2 = Math.ceil(ratioInt * mg.negLn0);
            flatLen = ext1 + ownerSm.bSup + ext2;
          } else {
            ext1 = Math.ceil(ratioInt * mg.posL0);
            ext2 = Math.ceil(ratioInt * mg.negL0);
            flatLen = ext1 + ext2;
          }
          var totalNegLen = flatLen + 2 * hookDown;
          var wing1 = Math.max(200, ext1 - (measureFrom === "beam_center" ? ownerSm.bSup / 2 : 0));
          var wing2 = Math.max(200, ext2 - (measureFrom === "beam_center" ? ownerSm.bSup / 2 : 0));
          var rowsDist = Math.max(1, Math.floor((wing1 - 50) / sDist) + 1) + Math.max(1, Math.floor((wing2 - 50) / sDist) + 1);
          var lenDist = Math.max(300, Wseg - 2 * Math.round(ratioInt * Wseg) + 300);

          var edgeObjOwner = {
            side: mg.ownerE.side,
            dir: mg.dir,
            isShared: true,
            isOwner: true,
            ownerCode: ownerSm.code,
            ownerCompId: ownerSm.compId,
            peerCode: peerSm.code,
            peerCompId: peerSm.compId,
            spec: sp,
            specText: sp.text,
            ext1Mm: ext1,
            ext2Mm: ext2,
            flatLenMm: flatLen,
            hookDownMm: hookDown,
            totalLenMm: totalNegLen,
            count: nNeg,
            distSpecText: "A" + dDist + "@" + sDist,
            distDia: dDist,
            distCount: rowsDist,
            distLenMm: lenDist,
            x1: mg.x1, y1: mg.y1, x2: mg.x2, y2: mg.y2,
            inward: mg.ownerE.inward,
            bSup: ownerSm.bSup,
            formula: "跨梁两侧延伸(" + ext1 + "+" + ext2 + (measureFrom === "beam_face" ? ("+" + ownerSm.bSup) : "") + ") + 2×弯折(" + ownerSm.tMm + "-2×" + ownerSm.cMm + ") = " + totalNegLen + "mm；根数 " + nNeg + "（" + ownerSm.shortLabel + "/" + peerSm.shortLabel + " 公共支座去重仅计1次）",
            clause: codeEd + "-1 P103 公共支座跨梁负筋(两侧延伸取邻跨短向" + Math.round(ratioInt * 100) + "%)",
            distFormula: "双侧翼缘分布筋共 " + rowsDist + " 根 × 单长 " + lenDist + "mm",
            distClause: codeEd + "-1 P103 板负筋分布筋(与正交负筋搭接150mm)"
          };
          ownerSm.edges[mg.ownerE.side] = edgeObjOwner;

          peerSm.edges[mg.peerE.side] = Object.assign({}, edgeObjOwner, {
            side: mg.peerE.side,
            isOwner: false,
            inward: mg.peerE.inward,
            formula: "与 " + ownerSm.code + " 共用跨梁负筋（" + sp.text + "，单长 " + totalNegLen + "mm × " + nNeg + " 根），已归入 " + ownerSm.code + " 计重，本板不重复计入"
          });
        } else {
          var l0Side = Math.max(mg.posL0, mg.negL0);
          var ln0Side = Math.max(mg.posLn0, mg.negLn0);
          var extSide = Math.ceil(ratioInt * (measureFrom === "beam_face" ? ln0Side : l0Side));
          var ancSide = RT.lookupAnchorage(ownerSm.concGrade, sp.grade, sp.dia, seismicId, cfg);
          var availEdge = Math.max(50, ownerSm.bSup - 20);
          var aEdge = (availEdge >= ancSide.la) ? ancSide.la : (availEdge + 15 * sp.dia);
          var lenEdge = aEdge + extSide + hookDown;
          var wingE = Math.max(200, extSide - (measureFrom === "beam_center" ? ownerSm.bSup / 2 : 0));
          var rowsDistE = Math.max(1, Math.floor((wingE - 50) / sDist) + 1);
          var lenDistE = Math.max(300, Wseg - 2 * Math.round(ratioInt * Wseg) + 300);

          ownerSm.edges[mg.ownerE.side] = {
            side: mg.ownerE.side,
            dir: mg.dir,
            isShared: false,
            isOwner: true,
            ownerCode: ownerSm.code,
            ownerCompId: ownerSm.compId,
            peerCode: null,
            peerCompId: null,
            spec: sp,
            specText: sp.text,
            ext1Mm: extSide,
            ext2Mm: 0,
            flatLenMm: extSide,
            aEdgeMm: aEdge,
            hookDownMm: hookDown,
            totalLenMm: lenEdge,
            count: nNeg,
            distSpecText: "A" + dDist + "@" + sDist,
            distDia: dDist,
            distCount: rowsDistE,
            distLenMm: lenDistE,
            x1: mg.x1, y1: mg.y1, x2: mg.x2, y2: mg.y2,
            inward: mg.ownerE.inward,
            bSup: ownerSm.bSup,
            formula: "外边梁锚固(" + aEdge + ") + 板内延伸(" + extSide + ") + 端钩(" + hookDown + ") = " + lenEdge + "mm；根数 " + nNeg,
            clause: codeEd + "-1 P103 外边梁端支座负筋",
            distFormula: rowsDistE + " 根 × 单长 " + lenDistE + "mm",
            distClause: codeEd + "-1 P103 边支座负筋分布筋"
          };
        }
      });

      // 第 4 步：组装每块板的完整 bars（底筋 + 四边支座负筋 + 分布筋 + 马凳筋）
      slabMetaList.forEach(function (sm) {
        var bars = [];
        var seq = 1;
        function pushB(o) {
          o.barNo = seq++;
          var it = makeBudgetBarItem(o, cfg, RT);
          if (it.count > 0 || it.isSharedDedup) { bars.push(it); }
        }

        // 板底 X 向
        var sx = sm.specX;
        var ancX = Math.max(5 * sx.dia, Math.round(sm.bSup / 2));
        var lenBotX = sm.lnx + 2 * ancX;
        var nBotX = calcSlabBarCount(sm.lny, sx.spacing, startOff, cfg);
        pushB({
          role: "slab_bot_x", roleLabel: "板底X向受力筋",
          specText: sx.text, grade: sx.grade, dia: sx.dia, count: nBotX,
          rawLenMm: lenBotX, shapeCode: "STRAIGHT",
          clause: codeEd + "-1 P103 板底筋伸入支座 max(5d, b/2)",
          formula: "净跨(" + sm.lnx + ") + 2×max(5×" + sx.dia + "," + (sm.bSup / 2) + ") = " + lenBotX + "mm；根数 " + nBotX
        });

        // 板底 Y 向
        var sy = sm.specY;
        var ancY = Math.max(5 * sy.dia, Math.round(sm.bSup / 2));
        var lenBotY = sm.lny + 2 * ancY;
        var nBotY = calcSlabBarCount(sm.lnx, sy.spacing, startOff, cfg);
        pushB({
          role: "slab_bot_y", roleLabel: "板底Y向受力筋",
          specText: sy.text, grade: sy.grade, dia: sy.dia, count: nBotY,
          rawLenMm: lenBotY, shapeCode: "STRAIGHT",
          clause: codeEd + "-1 P103 板底筋伸入支座 max(5d, b/2)",
          formula: "净跨(" + sm.lny + ") + 2×max(5×" + sy.dia + "," + (sm.bSup / 2) + ") = " + lenBotY + "mm；根数 " + nBotY
        });

        // 四边支座负筋 + 分布筋（顺序：左 L / 右 R / 下 B / 上 T）
        ["L", "R", "B", "T"].forEach(function (sdKey) {
          var eg = sm.edges[sdKey];
          if (!eg) { return; }
          var sLbl = sideLabelMap[sdKey] || sdKey;
          if (eg.isShared && !eg.isOwner) {
            // 公共支座已归入邻板：显示去重引用行，重量为 0，支持一键跳转核对
            pushB({
              role: "slab_top_neg_shared_ref",
              roleLabel: sLbl + "跨梁负筋（与 " + eg.ownerCode + " 公共·已去重）",
              specText: eg.specText,
              grade: eg.spec.grade, dia: eg.spec.dia,
              count: 0, rawLenMm: eg.totalLenMm,
              shapeCode: "BEND_BOTH_90",
              shapeSegsMm: [
                { type: "v_down", len: eg.hookDownMm, label: String(eg.hookDownMm) },
                { type: "h", len: eg.flatLenMm, label: String(eg.flatLenMm) },
                { type: "v_down", len: eg.hookDownMm, label: String(eg.hookDownMm) }
              ],
              isSharedDedup: true,
              refCompId: eg.ownerCompId,
              refCode: eg.ownerCode,
              edgeSide: sdKey,
              clause: eg.clause,
              formula: eg.formula
            });
            return;
          }
          var bendD = RT.calcBendDeductMm ? (2 * RT.calcBendDeductMm(90, eg.spec.dia, eg.spec.grade, cfg)) : 0;
          pushB({
            role: eg.isShared ? "slab_top_neg_shared" : "slab_top_neg_edge",
            roleLabel: eg.isShared
              ? (sLbl + "跨梁负筋（" + sm.shortLabel + "/" + (eg.peerCode ? eg.peerCode.replace(/^LB-/, "") : "") + " 公共）")
              : (sLbl + "外边梁负筋"),
            specText: eg.specText,
            grade: eg.spec.grade, dia: eg.spec.dia,
            count: eg.count, rawLenMm: eg.totalLenMm,
            bendDeductMm: bendD,
            shapeCode: "BEND_BOTH_90",
            shapeSegsMm: eg.isShared ? [
              { type: "v_down", len: eg.hookDownMm, label: String(eg.hookDownMm) },
              { type: "h", len: eg.flatLenMm, label: String(eg.flatLenMm) },
              { type: "v_down", len: eg.hookDownMm, label: String(eg.hookDownMm) }
            ] : null,
            edgeSide: sdKey,
            clause: eg.clause,
            formula: eg.formula
          });
          pushB({
            role: "slab_dist",
            roleLabel: sLbl + "负筋分布筋",
            specText: eg.distSpecText,
            grade: "HPB300", dia: eg.distDia,
            count: eg.distCount, rawLenMm: eg.distLenMm,
            shapeCode: "STRAIGHT",
            edgeSide: sdKey,
            clause: eg.distClause,
            formula: eg.distFormula
          });
        });

        // 楼板措施马凳筋
        if (!cfg || cfg.includeMeasureBars !== false) {
          var dCh = (sm.tMm <= 140) ? 8 : 10;
          var sChM = Number((cfg && cfg.slabChairSpacingMm) || 1000) / 1000;
          var Hm = Math.max(40, sm.tMm - 2 * sm.cMm - 2 * Math.max(sx.dia, sy.dia));
          var lChair = 200 + 2 * Hm + 200;
          var nChair = Math.max(1, Math.ceil(sm.areaM2 / (sChM * sChM)));
          pushB({
            role: "slab_chair", roleLabel: "楼板措施马凳筋",
            specText: "C" + dCh + "@" + Math.round(sChM * 1000),
            grade: "HRB400", dia: dCh, count: nChair,
            rawLenMm: lChair, shapeCode: "CHAIR", isMeasure: true,
            clause: "施工措施筋 Ⅰ型几字马凳",
            formula: "L=200+2×" + Hm + "+2×100=" + lChair + "mm；面积 " + sm.areaM2.toFixed(1) + "m² → " + nChair + " 个"
          });
        }

        var concNet = sm.areaM2 * (sm.tMm / 1000);
        var rebarKg = bars.reduce(function (s, b) { return s + (Number(b.weightKg) || 0); }, 0);
        var negSummary = ["L", "R", "B", "T"].map(function (k) {
          var e = sm.edges[k];
          return e ? (k + ":" + e.specText) : "";
        }).filter(Boolean).join(" ");

        newSlabComps.push({
          compId: sm.compId,
          category: "slab",
          subType: "LB",
          code: sm.code,
          yjkSlabId: sm.yjkSlabId,
          dimText: "h=" + sm.tMm + " (" + sm.bb.lx.toFixed(1) + "×" + sm.bb.ly.toFixed(1) + "m)",
          storyNo: storyNo,
          storyLabel: storyLabel,
          concGrade: sm.concGrade,
          seismicId: seismicId,
          memberIds: [],
          areaIds: sm.areaId != null ? [sm.areaId] : [],
          concNetVolM3: Number(concNet.toFixed(3)),
          concRawVolM3: Number(concNet.toFixed(3)),
          formworkM2: Number(sm.areaM2.toFixed(2)),
          rebarTotalKg: Number(rebarKg.toFixed(3)),
          couplersTotal: 0,
          weldsTotal: 0,
          pingfaSummary: sm.code + " h=" + sm.tMm + " 底筋 X:" + sx.text + " Y:" + sy.text + " | 支座负筋 " + negSummary,
          bars: bars,
          slabLayoutModel: {
            code: sm.code,
            shortLabel: sm.shortLabel,
            lxMm: sm.lxMm,
            lyMm: sm.lyMm,
            lnxMm: sm.lnx,
            lnyMm: sm.lny,
            tMm: sm.tMm,
            bSupMm: sm.bSup,
            pts: sm.pts,
            bb: sm.bb,
            botX: sx.text,
            botY: sy.text,
            edges: sm.edges
          }
        });
      });
    });

    if (!newSlabComps.length) { return false; }

    // 替换已重建楼层的旧楼板构件（含旧 SLAB_NEG 黑盒汇总项），保留其他构件与未重建楼层
    var kept = res.components.filter(function (c) {
      if (c.category === "slab" && rebuiltStorySet[String(c.storyNo)]) { return false; }
      return true;
    });
    res.components = kept.concat(newSlabComps);

    recalcTakeoffSummaries(res);
    return true;
  }

  function recalcTakeoffSummaries(res) {
    var RT = getRT();
    if (!res || !Array.isArray(res.components)) { return; }
    // 同步重算全楼汇总指标（byCategory / byGradeDia / byStory / totals / budget）
    var catKeys = ["beam", "col", "wall", "slab", "foundation", "measure"];
    var byCat = {
      beam:       { label: "梁系 (KL/L/LL)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      col:        { label: "框架柱 (KZ)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      wall:       { label: "剪力墙 (含暗柱)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      slab:       { label: "现浇楼板 (底筋+负筋+分布)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      foundation: { label: "基础工程 (筏板/独基/承台)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 },
      measure:    { label: "施工措施筋 (马凳/拉钩)", rebarKg: 0, pct: 0, concM3: 0, couplers: 0, welds: 0 }
    };
    var gdMap = {};
    var totRbKg = 0, totConcNet = 0, totConcRaw = 0, totFw = 0, totCoup = 0, totWeld = 0;

    res.components.forEach(function (comp) {
      var cat = byCat[comp.category] ? comp.category : "slab";
      byCat[cat].concM3 += Number(comp.concNetVolM3 || 0);
      totConcNet += Number(comp.concNetVolM3 || 0);
      totConcRaw += Number(comp.concRawVolM3 || comp.concNetVolM3 || 0);
      totFw += Number(comp.formworkM2 || 0);
      totCoup += Number(comp.couplersTotal || 0);
      totWeld += Number(comp.weldsTotal || 0);
      byCat[cat].couplers += Number(comp.couplersTotal || 0);
      byCat[cat].welds += Number(comp.weldsTotal || 0);

      (comp.bars || []).forEach(function (b) {
        if (b.isSharedDedup) { return; }
        var wt = Number(b.weightKg || 0);
        var bCat = b.isMeasure ? "measure" : cat;
        byCat[bCat].rebarKg += wt;
        totRbKg += wt;
        var gk = (b.grade || "HRB400") + ":" + (b.dia || 8);
        if (!gdMap[gk]) {
          var grd = b.grade || "HRB400";
          var gTag = (grd === "HPB300") ? "A" : (grd === "HRB500" ? "D" : (grd === "HRB335" ? "B" : "C"));
          gdMap[gk] = {
            grade: grd,
            tag: gTag,
            dia: Number(b.dia || 8),
            totalLenM: 0, totalKg: 0, weightKg: 0, totalTon: 0, pct: 0,
            beamKg: 0, colKg: 0, wallKg: 0, slabKg: 0, fndMeasureKg: 0
          };
        }
        var g = gdMap[gk];
        g.totalLenM += ((Number(b.singleLenMm || 0) / 1000) * Number(b.count || 0));
        g.totalKg += wt;
        g.weightKg += wt;
        if (bCat === "beam") { g.beamKg += wt; }
        else if (bCat === "col") { g.colKg += wt; }
        else if (bCat === "wall") { g.wallKg += wt; }
        else if (bCat === "slab") { g.slabKg += wt; }
        else { g.fndMeasureKg += wt; }
      });
    });

    catKeys.forEach(function (k) {
      byCat[k].rebarKg = Number(byCat[k].rebarKg.toFixed(2));
      byCat[k].concM3 = Number(byCat[k].concM3.toFixed(2));
      byCat[k].pct = totRbKg > 0 ? Number(((byCat[k].rebarKg / totRbKg) * 100).toFixed(1)) : 0;
    });
    res.byCategory = byCat;
    res.byGradeDia = Object.keys(gdMap).map(function (k) {
      var g = gdMap[k];
      g.totalLenM = Number(g.totalLenM.toFixed(1));
      g.totalKg = Number(g.totalKg.toFixed(2));
      g.weightKg = g.totalKg;
      g.totalTon = Number((g.totalKg / 1000).toFixed(3));
      g.pct = totRbKg > 0 ? Number(((g.weightKg / totRbKg) * 100).toFixed(1)) : 0;
      g.beamKg = Number(g.beamKg.toFixed(2));
      g.colKg = Number(g.colKg.toFixed(2));
      g.wallKg = Number(g.wallKg.toFixed(2));
      g.slabKg = Number(g.slabKg.toFixed(2));
      g.fndMeasureKg = Number(g.fndMeasureKg.toFixed(2));
      return g;
    }).sort(function (a, b) {
      if (a.grade !== b.grade) { return a.grade < b.grade ? -1 : 1; }
      return a.dia - b.dia;
    });

    // 同步重算清单定额分档小计 byQuotaBand
    var qb = [
      { key: "hpb300_le10", label: "HPB300 光圆钢筋 Φ≤10", weightKg: 0, weightTon: 0, pct: 0 },
      { key: "hrb400_le10", label: "HRB400 盘螺/箍筋/板筋 d≤10", weightKg: 0, weightTon: 0, pct: 0 },
      { key: "hrb400_12_25", label: "HRB400 螺纹主筋 12≤d≤25", weightKg: 0, weightTon: 0, pct: 0 },
      { key: "hrb400_gt25", label: "HRB400 粗直径螺纹 d>25", weightKg: 0, weightTon: 0, pct: 0 },
      { key: "hrb500", label: "HRB500 高强钢筋", weightKg: 0, weightTon: 0, pct: 0 }
    ];
    res.byGradeDia.forEach(function (g) {
      if (g.grade === "HPB300") { qb[0].weightKg += g.weightKg; }
      else if (g.grade === "HRB500") { qb[4].weightKg += g.weightKg; }
      else if (g.dia <= 10) { qb[1].weightKg += g.weightKg; }
      else if (g.dia <= 25) { qb[2].weightKg += g.weightKg; }
      else { qb[3].weightKg += g.weightKg; }
    });
    res.byQuotaBand = qb.filter(function (q) { return q.weightKg > 0; }).map(function (q) {
      q.weightKg = Number(q.weightKg.toFixed(2));
      q.weightTon = Number((q.weightKg / 1000).toFixed(3));
      q.pct = totRbKg > 0 ? Number(((q.weightKg / totRbKg) * 100).toFixed(1)) : 0;
      return q;
    });

    var floorArea = Number((res.totals && res.totals.floorAreaM2) || 0);
    res.totals = Object.assign({}, res.totals || {}, {
      rebarTotalKg: Number(totRbKg.toFixed(2)),
      rebarTotalTon: Number((totRbKg / 1000).toFixed(3)),
      rebarKgPerM2: floorArea > 0 ? Number((totRbKg / floorArea).toFixed(2)) : 0,
      concNetVolM3: Number(totConcNet.toFixed(2)),
      concRawVolM3: Number(totConcRaw.toFixed(2)),
      concM3PerM2: floorArea > 0 ? Number((totConcNet / floorArea).toFixed(4)) : 0,
      formworkAreaM2: Number(totFw.toFixed(1)),
      formworkCoeff: totConcNet > 0 ? Number((totFw / totConcNet).toFixed(2)) : 0,
      couplersTotal: totCoup,
      weldsTotal: totWeld
    });

    if (RT.computeBudgetCost) {
      try {
        res.budget = RT.computeBudgetCost(res, getPriceCfg());
      } catch (_e) { /* keep existing budget */ }
    }
  }

  /* =========================================================================
   * 框架柱深度拆分增强（对标 YJK / 广联达 GTJ）：
   * 1) 纵筋按平法截面注写拆分：角筋(4根) / B边中部筋 / H边中部筋，按真实角/边径分别算量；
   * 2) 严格按 22G101-1 P68 / 22G101-3 P66 执行 50% 错开接头（第1批/第2批单长白盒可核对）；
   * 3) 箍筋按 4 分区（底加密 / 顶加密 / 梁柱节点核心区 / 中非加密）+ 双向肢数 m×n 复合内箍拆解；
   * 4) 生成 colLayoutModel 供右上角双视图矢量详图与平面图柱号高亮联动使用。
   * ========================================================================= */

  function rebuildColumnComponentsFromModel(res, ctx) {
    var RT = getRT();
    if (!RT || !RT.buildTopologyContext || !res || !Array.isArray(res.components) || !ctx || !ctx.model) {
      return false;
    }
    var cfg = getCfg();
    var topo = null;
    try {
      topo = RT.buildTopologyContext(ctx, cfg);
    } catch (_e) { topo = null; }
    if (!topo || !Array.isArray(topo.colStacks) || !topo.colStacks.length) { return false; }

    var model = ctx.model;
    var stories = (model.storyMeta && Array.isArray(model.storyMeta.stories)) ? model.storyMeta.stories : [];
    var memStory = {};
    var storyByNo = {};
    stories.forEach(function (st, idx) {
      var sn = Number(st.storyNo != null ? st.storyNo : (idx + 1));
      var info = {
        storyNo: sn,
        label: st.name || (sn + "F"),
        zBot: Number(st.baseElev != null ? st.baseElev : (st.zBot != null ? st.zBot : 0)),
        zTop: Number(st.topElev != null ? st.topElev : (st.zTop != null ? st.zTop : (sn * 3.6)))
      };
      storyByNo[sn] = info;
      (st.memberIds || []).forEach(function (mid) { memStory[String(mid)] = info; });
    });
    function resolveColStory(seg) {
      if (memStory[String(seg.memberId)]) { return memStory[String(seg.memberId)]; }
      if (stories.length) {
        var midZ = (seg.zBot + seg.zTop) / 2;
        var best = null, bestD = Infinity;
        Object.keys(storyByNo).forEach(function (k) {
          var st = storyByNo[k];
          var d = Math.abs(midZ - (st.zBot + st.zTop) / 2);
          if (d < bestD) { bestD = d; best = st; }
        });
        if (best) { return best; }
      }
      return {
        storyNo: (seg.story && seg.story.storyNo != null) ? Number(seg.story.storyNo) : 1,
        label: (seg.story && seg.story.label) ? seg.story.label : "1F"
      };
    }

    var memSec = ctx.memSec || {};
    var fnd = ctx.foundation || null;
    var codeEd = (cfg && cfg.codeEdition) || "22G101";
    var fndThickMm = Number((cfg && cfg.virtualFndThickMm) || 800);
    var fndCoverMm = Number((cfg && cfg.virtualFndCoverMm) || 40);
    if (fnd && fnd.params) {
      if (isFinite(fnd.params.thick)) { fndThickMm = Math.round(Number(fnd.params.thick) * 1000); }
      if (isFinite(fnd.params.cover)) { fndCoverMm = Math.round(Number(fnd.params.cover) * 1000); }
    }

    function gradeTag(g) {
      if (g === "HPB300") { return "A"; }
      if (g === "HRB335") { return "B"; }
      if (g === "HRB500") { return "D"; }
      return "C";
    }
    function normGrade(raw, dia) {
      var s = String(raw || "").toUpperCase();
      if (s.indexOf("300") >= 0 || s === "A") { return "HPB300"; }
      if (s.indexOf("335") >= 0 || s === "B") { return "HRB335"; }
      if (s.indexOf("500") >= 0 || s === "D") { return "HRB500"; }
      if (s.indexOf("400") >= 0 || s === "C") { return "HRB400"; }
      return (Number(dia) <= 6) ? "HPB300" : "HRB400";
    }
    function normConc(raw) {
      var m = String(raw || "C30").toUpperCase().match(/C\d+/);
      return m ? m[0] : "C30";
    }
    function spliceLabel(m) {
      if (m === "coupler") { return "直螺纹套筒"; }
      if (m === "esw") { return "电渣压力焊"; }
      return "绑扎搭接";
    }
    function makeColBar(o) {
      var dia = Number(o.dia) || 18;
      var grade = o.grade || "HRB400";
      var count = Math.max(0, Math.round(Number(o.count) || 0));
      var rawLen = Math.max(0, Math.round(Number(o.rawLenMm) || 0));
      var bendDeduct = (cfg && cfg.lengthMode === "shop_centerline") ? Math.round(Number(o.bendDeductMm) || 0) : 0;
      var singleLen = Math.max(0, rawLen - bendDeduct);
      var unitW = (RT.lookupUnitWeight) ? RT.lookupUnitWeight(dia) : (0.006165 * dia * dia);
      var weightKg = Number(((singleLen / 1000) * count * unitW).toFixed(3));
      var spPerBar = Math.max(0, Math.round(Number(o.splicesPerBar) || 0));
      var couplers = (o.spliceMethod === "coupler") ? (spPerBar * count) : 0;
      var welds = (o.spliceMethod === "esw") ? (spPerBar * count) : 0;
      return {
        barNo: o.barNo || 1,
        role: o.role || "col_vert",
        roleLabel: o.roleLabel || "柱纵筋",
        specText: o.specText || (gradeTag(grade) + dia),
        grade: grade,
        dia: dia,
        count: count,
        rawLenMm: rawLen,
        bendDeductMm: bendDeduct,
        singleLenMm: singleLen,
        unitWeightKgM: Number(unitW.toFixed(4)),
        weightKg: weightKg,
        shapeCode: o.shapeCode || "STRAIGHT",
        shapeSegsMm: o.shapeSegsMm || null,
        couplers: couplers,
        welds: welds,
        isMeasure: !!o.isMeasure,
        colZone: o.colZone || null,
        clause: o.clause || "",
        formula: o.formula || ""
      };
    }

    var newColComps = [];

    topo.colStacks.forEach(function (stack) {
      var K = stack.segments.length;
      for (var k = 0; k < K; k++) {
        var seg = stack.segments[k];
        var ce = seg.ce || {};
        var dr = ce.dr || {};
        var sec = ce.sec || memSec[seg.memberId] || { type: "rect", b: 0.5, h: 0.5 };
        var isCirc = (sec.type === "circ" || sec.type === "circle");
        var bxMm = Math.round(Number((dr.geom && dr.geom.b) || ((sec.b || sec.d || 0.5) * 1000)));
        var hyMm = Math.round(Number((dr.geom && dr.geom.h) || ((sec.h || sec.d || sec.b || 0.5) * 1000)));
        var cMm = Math.round(Number((dr.geom && dr.geom.c) || (dr.env && dr.env.cCol) || 20));
        var concGrade = normConc((ce.mat && ce.mat.label) || dr.mat || "C30");
        var seismicId = (dr.seismic && dr.seismic.id) || ctx.seismicId || "g2";
        var stInfo = resolveColStory(seg);

        var isFirst = (k === 0);
        var isTop = (k === K - 1);
        var hasDowels = (isFirst && (!cfg || cfg.foundationScope !== "superOnly"));

        // 读取真实纵筋骨架 cage（角筋 / B边中部筋 / H边中部筋）
        var cage = dr.cage || {};
        var nx = Math.max(2, Math.round(Number(cage.nx || 3)));
        var ny = Math.max(2, Math.round(Number(cage.ny || 3)));
        var nTotal = Math.max(4, Math.round(Number(cage.nTotal || (isCirc ? 8 : (2 * nx + 2 * ny - 4)))));
        var dCor = Math.round(Number(cage.cornerDia || (dr.colBars && dr.colBars.corner && dr.colBars.corner.d) || 20));
        var dSide = Math.round(Number(cage.sideDia || (dr.colBars && dr.colBars.side && dr.colBars.side.d) || dCor));
        var gBar = normGrade(cage.grade, dCor);
        var tBar = gradeTag(gBar);

        var nCorner = isCirc ? nTotal : 4;
        var nSideB = isCirc ? 0 : Math.max(0, 2 * (nx - 2));
        var nSideH = isCirc ? 0 : Math.max(0, 2 * (ny - 2));

        // 柱高、梁高、净高与上下加密/非连接区参数
        var HstoryMm = Math.max(500, Math.round(Number(seg.HstoryMm) || 3600));
        var hBeamMaxMm = Math.max(0, Math.round(Number(seg.hBeamMaxMm) || 0));
        var HnMm = Math.max(400, HstoryMm - hBeamMaxMm);
        var hcMax = Math.max(bxMm, hyMm);
        var hnc = Math.round(HnMm / 3);
        var hnb = isFirst ? Math.max(hnc, hcMax, 500) : Math.max(Math.round(HnMm / 6), hcMax, 500);
        var hnt = Math.max(Math.round(HnMm / 6), hcMax, 500);
        var hCore = hBeamMaxMm;
        var isShortCol = (HnMm / Math.max(100, hcMax)) <= 4.0;

        // 检查上层截面与非连接区
        var upSeg = !isTop ? stack.segments[k + 1] : null;
        var upBxMm = bxMm, upHyMm = hyMm, upHnb = 0;
        if (upSeg) {
          var upCe = upSeg.ce || {};
          var upDr = upCe.dr || {};
          var upSec = upCe.sec || memSec[upSeg.memberId] || sec;
          upBxMm = Math.round(Number((upDr.geom && upDr.geom.b) || ((upSec.b || upSec.d || bxMm / 1000) * 1000)));
          upHyMm = Math.round(Number((upDr.geom && upDr.geom.h) || ((upSec.h || upSec.d || upSec.b || hyMm / 1000) * 1000)));
          var upHc = Math.max(upBxMm, upHyMm);
          upHnb = Math.max(Math.round((Number(upSeg.HnMm) || 3000) / 6), upHc, 500);
        }
        var deltaB = Math.max(0, Math.round((bxMm - upBxMm) / 2));
        var deltaH = Math.max(0, Math.round((hyMm - upHyMm) / 2));

        var ancCor = RT.lookupAnchorage(concGrade, gBar, dCor, seismicId, Object.assign({}, cfg, { lapRatioPct: cfg.vertLapRatioPct }));
        var ancSide = (dSide === dCor) ? ancCor : RT.lookupAnchorage(concGrade, gBar, dSide, seismicId, Object.assign({}, cfg, { lapRatioPct: cfg.vertLapRatioPct }));
        var spMethodCor = RT.resolveSpliceMethod(dCor, "vert", cfg);

        var bars = [];
        var seq = 1;
        function pushB(o) {
          o.barNo = seq++;
          var it = makeColBar(o);
          if (it.count > 0) { bars.push(it); }
        }

        // 工具函数：按 50% 错开生成基础插筋（第1批 / 第2批）
        function emitDowelGroup(grpName, nBars, dia, ancObj) {
          if (nBars <= 0) { return; }
          var spM = RT.resolveSpliceMethod(dia, "vert", cfg);
          var stag = (spM === "lap") ? Math.round(1.3 * ancObj.llE) : Math.max(35 * dia, 500);
          var bendFoot = (fndThickMm - fndCoverMm >= ancObj.laE) ? Math.max(6 * dia, 150) : (15 * dia);
          var inFnd = (fndThickMm - fndCoverMm) + bendFoot;
          var bendDed = RT.calcBendDeductMm ? RT.calcBendDeductMm(90, dia, gBar, cfg) : 0;
          var out1 = (spM === "lap") ? (hnc + ancObj.llE) : hnc;
          var out2 = out1 + stag;
          var n1 = Math.ceil(nBars / 2);
          var n2 = nBars - n1;

          pushB({
            role: "col_dowel", roleLabel: "基础插筋·" + grpName + "（第1批）",
            specText: n1 + tBar + dia, grade: gBar, dia: dia, count: n1,
            rawLenMm: inFnd + out1, bendDeductMm: bendDed,
            shapeCode: "BEND_LEFT_90",
            shapeSegsMm: [
              { type: "h", len: bendFoot, label: String(bendFoot) },
              { type: "v_up", len: (fndThickMm - fndCoverMm) + out1, label: String((fndThickMm - fndCoverMm) + out1) }
            ],
            colZone: "dowel",
            clause: codeEd + "-3 P66 柱基础插筋(50%错开第1批·" + spliceLabel(spM) + ")",
            formula: "基础弯脚(" + bendFoot + ") + 竖直入基础(" + fndThickMm + "-" + fndCoverMm + ") + 首层伸出(" + (spM === "lap" ? ("Hn/3=" + hnc + "+llE=" + ancObj.llE) : ("Hn/3=" + hnc)) + ") = " + (inFnd + out1) + "mm"
          });
          if (n2 > 0) {
            pushB({
              role: "col_dowel", roleLabel: "基础插筋·" + grpName + "（第2批错开）",
              specText: n2 + tBar + dia, grade: gBar, dia: dia, count: n2,
              rawLenMm: inFnd + out2, bendDeductMm: bendDed,
              shapeCode: "BEND_LEFT_90",
              shapeSegsMm: [
                { type: "h", len: bendFoot, label: String(bendFoot) },
                { type: "v_up", len: (fndThickMm - fndCoverMm) + out2, label: String((fndThickMm - fndCoverMm) + out2) }
              ],
              colZone: "dowel",
              clause: codeEd + "-3 P66 柱基础插筋(第2批错开+" + stag + "mm)",
              formula: "基础内(" + inFnd + ") + 伸出(" + out1 + ") + 错开距(" + (spM === "lap" ? ("1.3llE=" + stag) : ("max(35d,500)=" + stag)) + ") = " + (inFnd + out2) + "mm"
            });
          }
        }

        // 工具函数：按 50% 错开生成中间层柱身纵筋（广联达 GTJ 标准白盒公式：层高 - 本层露出 + 上层露出）
        function emitMidVertGroup(grpName, nBars, dia, ancObj, deltaStepMm, zoneKey) {
          if (nBars <= 0) { return; }
          var spM = RT.resolveSpliceMethod(dia, "vert", cfg);
          var stag = (spM === "lap") ? Math.round(1.3 * ancObj.llE) : Math.max(35 * dia, 500);
          var hbEff = Math.max(300, hBeamMaxMm || 600);
          var hasSlope = (deltaStepMm > 5 && deltaStepMm / hbEff <= 1 / 6);
          var hasCut = (deltaStepMm > 5 && deltaStepMm / hbEff > 1 / 6);
          var slopeAdd = hasSlope ? Math.round(Math.hypot(hbEff, deltaStepMm) - hbEff) : 0;
          var lapAdd = (spM === "lap") ? ancObj.llE : 0;
          var spPerBar = (spM === "coupler" || spM === "esw") ? 1 : 0;

          var bot1 = hasDowels ? hnc : (isFirst ? 0 : hnb);
          var bot2 = (isFirst && !hasDowels) ? 0 : (bot1 + stag);
          var top1 = hasCut ? (12 * dia - cMm) : upHnb;
          var top2 = hasCut ? (12 * dia - cMm) : (upHnb + stag);

          var n1 = (isFirst && !hasDowels) ? nBars : Math.ceil(nBars / 2);
          var n2 = nBars - n1;

          function pushBatch(batchTag, cnt, bOff, tOff) {
            if (cnt <= 0) { return; }
            var lenB = Math.max(500, HstoryMm - bOff + tOff + slopeAdd + lapAdd);
            var fParts = ["层高(" + HstoryMm + ")"];
            if (bOff > 0) { fParts.push("- 本层露出(" + bOff + ")"); }
            if (hasCut) { fParts.push("- 保护层(" + cMm + ") + 变截面封头弯折(12d=" + (12 * dia) + ")"); }
            else if (tOff > 0) { fParts.push("+ 上层露出(" + tOff + ")"); }
            if (slopeAdd > 0) { fParts.push("+ 变截面斜弯c=" + deltaStepMm + "(+" + slopeAdd + ")"); }
            if (lapAdd > 0) { fParts.push("+ 搭接llE(" + lapAdd + ")"); }
            pushB({
              role: "col_vert",
              roleLabel: grpName + (n2 > 0 ? ("（" + batchTag + "）") : ""),
              specText: cnt + tBar + dia, grade: gBar, dia: dia, count: cnt,
              rawLenMm: lenB,
              spliceMethod: (bOff > 0 || !isFirst) ? spM : "none",
              splicesPerBar: (bOff > 0 || !isFirst) ? spPerBar : 0,
              shapeCode: hasCut ? "BEND_RIGHT_90" : "STRAIGHT",
              colZone: zoneKey || "vert",
              clause: codeEd + "-1 P68 柱纵筋连接(" + spliceLabel(spM) + (n2 > 0 ? "·50%错开" : "") + ")",
              formula: fParts.join(" ") + " = " + lenB + "mm"
            });
          }
          pushBatch("第1批", n1, bot1, top1);
          pushBatch("第2批错开", n2, bot2, top2);
        }

        // 工具函数：生成顶层柱封顶纵筋（区分外侧 1.5labE 与内侧直锚/12d弯折，同样按 50% 错开扣减下层露出）
        function emitTopVertGroup(grpName, nBars, dia, ancObj, isOuter) {
          if (nBars <= 0) { return; }
          var spM = RT.resolveSpliceMethod(dia, "vert", cfg);
          var stag = (spM === "lap") ? Math.round(1.3 * ancObj.llE) : Math.max(35 * dia, 500);
          var lapAdd = (!isFirst && spM === "lap") ? ancObj.llE : 0;
          var spPerBar = ((!isFirst || hasDowels) && (spM === "coupler" || spM === "esw")) ? 1 : 0;
          var bot1 = hasDowels ? hnc : (isFirst ? 0 : hnb);
          var bot2 = (isFirst && !hasDowels) ? 0 : (bot1 + stag);
          var n1 = (isFirst && !hasDowels) ? nBars : Math.ceil(nBars / 2);
          var n2 = nBars - n1;
          var hbTop = hBeamMaxMm || 600;
          var needBendInner = (hbTop - cMm) < ancObj.laE;
          var innerBend = needBendInner ? (12 * dia) : 0;
          var outerAnc = Math.round(1.5 * ancObj.labE);
          var outerHoriz = Math.max(0, outerAnc - (hbTop - cMm));
          var bendDed = RT.calcBendDeductMm ? RT.calcBendDeductMm(90, dia, gBar, cfg) : 0;

          function pushTopBatch(batchTag, cnt, bOff) {
            if (cnt <= 0) { return; }
            if (isOuter) {
              var lOut = Math.max(500, (HstoryMm - hbTop - bOff) + outerAnc + lapAdd);
              pushB({
                role: "col_top_outer",
                roleLabel: "顶层" + (stack.topRole === "corner" ? "角柱" : "边柱") + "外侧·" + grpName + (n2 > 0 ? ("（" + batchTag + "）") : ""),
                specText: cnt + tBar + dia, grade: gBar, dia: dia, count: cnt,
                rawLenMm: lOut, bendDeductMm: outerHoriz > 0 ? bendDed : 0,
                spliceMethod: (!isFirst || hasDowels) ? spM : "none",
                splicesPerBar: spPerBar,
                shapeCode: "BEND_RIGHT_90",
                shapeSegsMm: [
                  { type: "v_up", len: Math.max(200, HstoryMm - cMm - bOff), label: String(Math.max(200, HstoryMm - cMm - bOff)) },
                  { type: "h", len: outerHoriz, label: "弯入梁" + outerHoriz }
                ],
                colZone: "top_outer",
                clause: codeEd + "-1 P69 顶层边角柱外侧纵筋(自梁底1.5labE=" + outerAnc + "mm)",
                formula: "净高(" + (HstoryMm - hbTop) + ")" + (bOff ? " - 本层露出(" + bOff + ")" : "") + " + 1.5labE(" + outerAnc + ")" + (lapAdd ? " + 搭接(" + lapAdd + ")" : "") + " = " + lOut + "mm"
              });
            } else {
              var lIn = Math.max(500, (HstoryMm - cMm - bOff) + innerBend + lapAdd);
              pushB({
                role: "col_top_inner",
                roleLabel: "顶层" + (stack.topRole === "interior" ? "中柱" : "内侧") + "·" + grpName + (n2 > 0 ? ("（" + batchTag + "）") : ""),
                specText: cnt + tBar + dia, grade: gBar, dia: dia, count: cnt,
                rawLenMm: lIn, bendDeductMm: innerBend > 0 ? bendDed : 0,
                spliceMethod: (!isFirst || hasDowels) ? spM : "none",
                splicesPerBar: spPerBar,
                shapeCode: innerBend > 0 ? "BEND_RIGHT_90" : "STRAIGHT",
                colZone: "top_inner",
                clause: codeEd + "-1 P70 顶层中柱/内侧纵筋(" + (innerBend > 0 ? ("hb-c<laE, 柱顶弯折12d=" + innerBend + "mm") : "hb-c≥laE, 直锚至柱顶") + ")",
                formula: "层高(" + HstoryMm + ") - 保护层(" + cMm + ")" + (bOff ? " - 本层露出(" + bOff + ")" : "") + (innerBend > 0 ? " + 12d(" + innerBend + ")" : "") + (lapAdd ? " + 搭接(" + lapAdd + ")" : "") + " = " + lIn + "mm"
              });
            }
          }
          pushTopBatch("第1批", n1, bot1);
          pushTopBatch("第2批错开", n2, bot2);
        }

        // ---- 第 1 部分：基础插筋 + 基础内稳固箍筋 ----
        var stir = RT.parseStirrupExpr ? RT.parseStirrupExpr((dr.stirrup && (dr.stirrup.text || dr.stirrup.tag)) || "C8@100/200")
          : { raw: "C8@100/200", tag: "C", grade: "HRB400", dia: 8, sEnc: 100, sMid: 200, hasEnc: true };

        if (hasDowels) {
          if (isCirc || dSide === dCor) {
            emitDowelGroup(isCirc ? "环向纵筋" : "全部纵筋", nTotal, dCor, ancCor);
          } else {
            emitDowelGroup("角筋", nCorner, dCor, ancCor);
            if (nSideB + nSideH > 0) {
              emitDowelGroup("中部筋", nSideB + nSideH, dSide, ancSide);
            }
          }
          var fndPerim = RT.calcStirrupPerimeter(bxMm, hyMm, cMm, stir.dia, 2, 2, dCor, cfg, seismicId, stir.grade);
          var nFndStir = Math.max(2, Math.ceil(Math.max(100, fndThickMm - 100) / 500));
          pushB({
            role: "col_fnd_stirrup", roleLabel: "基础内柱稳固箍筋",
            specText: stir.tag + stir.dia + "@500",
            grade: stir.grade, dia: stir.dia, count: nFndStir,
            rawLenMm: fndPerim.outerLenMm,
            shapeCode: "STIRRUP_CLOSED",
            colZone: "dowel",
            clause: codeEd + "-3 P66 基础内柱箍筋(≤500且≥2道)",
            formula: "max(2, ⌈(" + fndThickMm + "-100)/500⌉) = " + nFndStir + "道 × 外箍单长 " + fndPerim.outerLenMm + "mm"
          });
        }

        // ---- 第 2 部分：本层柱身纵筋（按 角筋 / B边中部筋 / H边中部筋 拆分）----
        if (!isTop) {
          if (isCirc) {
            emitMidVertGroup("柱身环向纵筋", nTotal, dCor, ancCor, Math.max(deltaB, deltaH), "vert");
          } else {
            emitMidVertGroup("柱身角筋", nCorner, dCor, ancCor, Math.max(deltaB, deltaH), "corner");
            if (nSideB > 0) { emitMidVertGroup("柱身B边中部筋", nSideB, dSide, ancSide, deltaH, "side_b"); }
            if (nSideH > 0) { emitMidVertGroup("柱身H边中部筋", nSideH, dSide, ancSide, deltaB, "side_h"); }
          }
        } else {
          // 顶层按角柱 / 边柱 / 中柱拆出外侧与内侧
          if (isCirc) {
            var nOutC = (stack.topRole === "corner") ? Math.round(nTotal / 2) : (stack.topRole === "interior" ? 0 : Math.round(nTotal / 3));
            if (nOutC > 0) { emitTopVertGroup("环向纵筋", nOutC, dCor, ancCor, true); }
            if (nTotal - nOutC > 0) { emitTopVertGroup("环向纵筋", nTotal - nOutC, dCor, ancCor, false); }
          } else if (stack.topRole === "interior") {
            emitTopVertGroup("角筋", nCorner, dCor, ancCor, false);
            if (nSideB > 0) { emitTopVertGroup("B边中部筋", nSideB, dSide, ancSide, false); }
            if (nSideH > 0) { emitTopVertGroup("H边中部筋", nSideH, dSide, ancSide, false); }
          } else if (stack.topRole === "corner") {
            // 角柱外侧两邻边：3根角筋 + (nx-2)根B边 + (ny-2)根H边；内侧：1根角筋 + (nx-2)根B边 + (ny-2)根H边
            emitTopVertGroup("角筋", 3, dCor, ancCor, true);
            if ((nx - 2) + (ny - 2) > 0) { emitTopVertGroup("外侧中部筋", (nx - 2) + (ny - 2), dSide, ancSide, true); }
            emitTopVertGroup("内角筋", 1, dCor, ancCor, false);
            if ((nx - 2) + (ny - 2) > 0) { emitTopVertGroup("内侧中部筋", (nx - 2) + (ny - 2), dSide, ancSide, false); }
          } else if (stack.topRole === "edge_x") {
            // X外边柱：外侧1个H边 = 2根角筋 + (ny-2)根H边中部筋
            emitTopVertGroup("外侧角筋", 2, dCor, ancCor, true);
            if (ny - 2 > 0) { emitTopVertGroup("外侧H边中部筋", ny - 2, dSide, ancSide, true); }
            emitTopVertGroup("内侧角筋", 2, dCor, ancCor, false);
            if (nSideB + Math.max(0, ny - 2) > 0) { emitTopVertGroup("内侧及B边中部筋", nSideB + Math.max(0, ny - 2), dSide, ancSide, false); }
          } else {
            // Y外边柱：外侧1个B边 = 2根角筋 + (nx-2)根B边中部筋
            emitTopVertGroup("外侧角筋", 2, dCor, ancCor, true);
            if (nx - 2 > 0) { emitTopVertGroup("外侧B边中部筋", nx - 2, dSide, ancSide, true); }
            emitTopVertGroup("内侧角筋", 2, dCor, ancCor, false);
            if (nSideH + Math.max(0, nx - 2) > 0) { emitTopVertGroup("内侧及H边中部筋", nSideH + Math.max(0, nx - 2), dSide, ancSide, false); }
          }
        }

        // ---- 第 3 部分：柱箍筋（4 分区独立白盒 + 双向 m×n 复合内箍/拉筋）----
        var legsX = isCirc ? 2 : Math.max(2, Math.min(nx, Number((dr.stirrup && (dr.stirrup.legsX || dr.stirrup.legs)) || nx)));
        var legsY = isCirc ? 2 : Math.max(2, Math.min(ny, Number((dr.stirrup && (dr.stirrup.legsY || dr.stirrup.legs)) || ny)));
        var s0 = (cfg && cfg.startOffsetMm === "half_s") ? (stir.sEnc / 2) : Number((cfg && cfg.startOffsetMm != null) ? cfg.startOffsetMm : 50);

        var nBot = 0, nTop = 0, nCore = 0, nMid = 0, hMid = 0;
        var fullEnc = isShortCol || !stir.hasEnc || (hnb + hnt >= HnMm - 2 * s0);
        if (fullEnc) {
          nBot = Math.max(1, Math.ceil((HnMm - 2 * s0) / stir.sEnc - 1e-9) + 1);
          nCore = hCore > 0 ? Math.max(1, Math.ceil((hCore - 2 * s0) / stir.sEnc - 1e-9) + 1) : 0;
        } else {
          nBot = Math.max(1, Math.ceil((hnb - s0) / stir.sEnc - 1e-9) + 1);
          nTop = Math.max(1, Math.ceil((hnt - s0) / stir.sEnc - 1e-9) + 1);
          hMid = Math.max(0, HnMm - hnb - hnt);
          nMid = hMid > stir.sMid ? Math.max(0, Math.ceil(hMid / stir.sMid - 1e-9) - 1) : 0;
          nCore = hCore > 0 ? Math.max(1, Math.ceil((hCore - 2 * s0) / stir.sEnc - 1e-9) + 1) : 0;
        }
        var nStirTotal = nBot + nTop + nMid + nCore;

        if (isCirc) {
          var hookC = RT.calcHook135AddMm ? RT.calcHook135AddMm(stir.dia, stir.grade, seismicId, cfg) : (12.89 * stir.dia);
          var lCirc = Math.round(Math.PI * Math.max(50, bxMm - 2 * cMm) + 2 * hookC);
          if (fullEnc) {
            pushB({
              role: "col_stirrup_outer", roleLabel: isShortCol ? "圆形短柱全高加密箍筋" : "圆形柱柱身加密箍筋",
              specText: stir.tag + stir.dia + "@" + stir.sEnc, grade: stir.grade, dia: stir.dia, count: nBot,
              rawLenMm: lCirc, shapeCode: "STIRRUP_CIRC", colZone: "enc_bot",
              clause: codeEd + "-1 P71 圆形柱箍筋",
              formula: "π×(" + bxMm + "-2×" + cMm + ")+2×" + hookC.toFixed(1) + "=" + lCirc + "mm；净高" + HnMm + "@" + stir.sEnc + " → " + nBot + "道"
            });
          } else {
            pushB({
              role: "col_stirrup_outer", roleLabel: "底部加密区圆箍",
              specText: stir.tag + stir.dia + "@" + stir.sEnc, grade: stir.grade, dia: stir.dia, count: nBot,
              rawLenMm: lCirc, shapeCode: "STIRRUP_CIRC", colZone: "enc_bot",
              clause: codeEd + "-1 P71 柱底加密区(" + (isFirst ? "Hn/3" : "max(Hn/6,hc,500)") + ")",
              formula: "加密高 " + hnb + "mm：⌈(" + hnb + "-" + s0 + ")/" + stir.sEnc + "⌉+1 = " + nBot + "道 × " + lCirc + "mm"
            });
            pushB({
              role: "col_stirrup_outer", roleLabel: "顶部加密区圆箍",
              specText: stir.tag + stir.dia + "@" + stir.sEnc, grade: stir.grade, dia: stir.dia, count: nTop,
              rawLenMm: lCirc, shapeCode: "STIRRUP_CIRC", colZone: "enc_top",
              clause: codeEd + "-1 P71 柱顶加密区 max(Hn/6,hc,500)",
              formula: "加密高 " + hnt + "mm：⌈(" + hnt + "-" + s0 + ")/" + stir.sEnc + "⌉+1 = " + nTop + "道 × " + lCirc + "mm"
            });
            if (nMid > 0) {
              pushB({
                role: "col_stirrup_outer", roleLabel: "中间非加密区圆箍",
                specText: stir.tag + stir.dia + "@" + stir.sMid, grade: stir.grade, dia: stir.dia, count: nMid,
                rawLenMm: lCirc, shapeCode: "STIRRUP_CIRC", colZone: "mid_zone",
                clause: codeEd + "-1 P71 柱身非加密区箍筋",
                formula: "非加密高 " + hMid + "mm：⌈" + hMid + "/" + stir.sMid + "⌉-1 = " + nMid + "道 × " + lCirc + "mm"
              });
            }
          }
          if (nCore > 0) {
            pushB({
              role: "col_stirrup_outer", roleLabel: "梁柱节点核心区圆箍",
              specText: stir.tag + stir.dia + "@" + stir.sEnc, grade: stir.grade, dia: stir.dia, count: nCore,
              rawLenMm: lCirc, shapeCode: "STIRRUP_CIRC", colZone: "core_zone",
              clause: codeEd + "-1 P71 梁柱节点核心区箍筋加密",
              formula: "核心区梁高 " + hCore + "mm：⌈(" + hCore + "-2×" + s0 + ")/" + stir.sEnc + "⌉+1 = " + nCore + "道 × " + lCirc + "mm"
            });
          }
        } else {
          // 矩形柱：外封闭大箍（按 4 分区独立输出）+ X向内箍/拉筋 + Y向内箍/拉筋
          var perimX = RT.calcStirrupPerimeter(bxMm, hyMm, cMm, stir.dia, legsX, nx, dCor, cfg, seismicId, stir.grade);
          var perimY = RT.calcStirrupPerimeter(hyMm, bxMm, cMm, stir.dia, legsY, ny, dCor, cfg, seismicId, stir.grade);
          var outerLen = perimX.outerLenMm;
          var outerSeg = [{ type: "rect", w: perimX.B0, h: perimX.H0, label: perimX.B0 + "×" + perimX.H0 }];

          if (fullEnc) {
            pushB({
              role: "col_stirrup_outer", roleLabel: isShortCol ? "短柱全高加密外封闭大箍" : "柱身全高加密外封闭大箍",
              specText: stir.tag + stir.dia + "@" + stir.sEnc, grade: stir.grade, dia: stir.dia, count: nBot,
              rawLenMm: outerLen, shapeCode: "STIRRUP_CLOSED", shapeSegsMm: outerSeg, colZone: "enc_bot",
              clause: codeEd + "-1 P71 " + (isShortCol ? "剪跨比≤2(Hn/hc≤4)短柱全高加密" : "加密区覆盖柱净高"),
              formula: "单长 " + outerLen + "mm（外皮" + perimX.B0 + "×" + perimX.H0 + "+2×135°钩）；净高 " + HnMm + "@" + stir.sEnc + " → " + nBot + "道"
            });
          } else {
            pushB({
              role: "col_stirrup_outer", roleLabel: "底部加密区·外封闭大箍",
              specText: stir.tag + stir.dia + "@" + stir.sEnc, grade: stir.grade, dia: stir.dia, count: nBot,
              rawLenMm: outerLen, shapeCode: "STIRRUP_CLOSED", shapeSegsMm: outerSeg, colZone: "enc_bot",
              clause: codeEd + "-1 P71 柱底加密区(" + (isFirst ? "首层Hn/3" : "max(Hn/6,hc,500)") + ")",
              formula: "加密高 h_nb=" + hnb + "mm：⌈(" + hnb + "-" + s0 + ")/" + stir.sEnc + "⌉+1 = " + nBot + "道 × 单长 " + outerLen + "mm"
            });
            pushB({
              role: "col_stirrup_outer", roleLabel: "顶部加密区·外封闭大箍",
              specText: stir.tag + stir.dia + "@" + stir.sEnc, grade: stir.grade, dia: stir.dia, count: nTop,
              rawLenMm: outerLen, shapeCode: "STIRRUP_CLOSED", shapeSegsMm: outerSeg, colZone: "enc_top",
              clause: codeEd + "-1 P71 柱顶加密区 max(Hn/6,hc,500)",
              formula: "加密高 h_nt=" + hnt + "mm：⌈(" + hnt + "-" + s0 + ")/" + stir.sEnc + "⌉+1 = " + nTop + "道 × 单长 " + outerLen + "mm"
            });
            if (nMid > 0) {
              pushB({
                role: "col_stirrup_outer", roleLabel: "中间非加密区·外封闭大箍",
                specText: stir.tag + stir.dia + "@" + stir.sMid, grade: stir.grade, dia: stir.dia, count: nMid,
                rawLenMm: outerLen, shapeCode: "STIRRUP_CLOSED", shapeSegsMm: outerSeg, colZone: "mid_zone",
                clause: codeEd + "-1 P71 柱身非加密区箍筋",
                formula: "非加密高 h_mid=" + hMid + "mm：⌈" + hMid + "/" + stir.sMid + "⌉-1 = " + nMid + "道 × 单长 " + outerLen + "mm"
              });
            }
          }
          if (nCore > 0) {
            pushB({
              role: "col_stirrup_outer", roleLabel: "梁柱节点核心区·外封闭大箍",
              specText: stir.tag + stir.dia + "@" + stir.sEnc, grade: stir.grade, dia: stir.dia, count: nCore,
              rawLenMm: outerLen, shapeCode: "STIRRUP_CLOSED", shapeSegsMm: outerSeg, colZone: "core_zone",
              clause: codeEd + "-1 P71 梁柱节点核心区箍筋加密",
              formula: "核心区梁高 hb=" + hCore + "mm：⌈(" + hCore + "-2×" + s0 + ")/" + stir.sEnc + "⌉+1 = " + nCore + "道 × 单长 " + outerLen + "mm"
            });
          }

          // X向复合内箍 / 单肢拉筋
          (perimX.innerItems || []).forEach(function (inn) {
            pushB({
              role: "col_stirrup_inner",
              roleLabel: "B边(X向)" + inn.roleLabel + "（" + legsX + "×" + legsY + "肢）",
              specText: stir.tag + stir.dia, grade: stir.grade, dia: stir.dia,
              count: nStirTotal * inn.countPerSec, rawLenMm: inn.lenMm,
              shapeCode: inn.shapeCode, colZone: "inner_x",
              clause: codeEd + "-1 P71 柱" + legsX + "×" + legsY + "复合箍(X向内肢)",
              formula: "随全柱" + nStirTotal + "道(底" + nBot + "+中" + nMid + "+顶" + nTop + "+核" + nCore + ") × " + inn.countPerSec + "个/道 × 单长 " + inn.lenMm + "mm"
            });
          });
          // Y向复合内箍 / 单肢拉筋
          (perimY.innerItems || []).forEach(function (inn) {
            pushB({
              role: "col_stirrup_inner",
              roleLabel: "H边(Y向)" + inn.roleLabel + "（" + legsX + "×" + legsY + "肢）",
              specText: stir.tag + stir.dia, grade: stir.grade, dia: stir.dia,
              count: nStirTotal * inn.countPerSec, rawLenMm: inn.lenMm,
              shapeCode: inn.shapeCode, colZone: "inner_y",
              clause: codeEd + "-1 P71 柱" + legsX + "×" + legsY + "复合箍(Y向内肢)",
              formula: "随全柱" + nStirTotal + "道(底" + nBot + "+中" + nMid + "+顶" + nTop + "+核" + nCore + ") × " + inn.countPerSec + "个/道 × 单长 " + inn.lenMm + "mm"
            });
          });
        }

        var secAreaM2 = isCirc ? (Math.PI * Math.pow(bxMm / 2000, 2)) : ((bxMm / 1000) * (hyMm / 1000));
        var concNet = secAreaM2 * (HstoryMm / 1000);
        var fwPerim = isCirc ? (Math.PI * bxMm / 1000) : (2 * (bxMm + hyMm) / 1000);
        var fwM2 = fwPerim * (HnMm / 1000);

        var rebarTotalKg = 0, couplersTotal = 0, weldsTotal = 0;
        bars.forEach(function (b) { rebarTotalKg += b.weightKg; couplersTotal += b.couplers; weldsTotal += b.welds; });

        var subType = isTop ? (stack.topRole === "corner" ? "JZ" : (stack.topRole.indexOf("edge") === 0 ? "BZ" : "KZ")) : "KZ";
        var codeStr = "KZ" + seg.memberId;
        var posTag = isTop
          ? (stack.topRole === "corner" ? "顶层角柱" : (stack.topRole === "interior" ? "顶层中柱" : "顶层边柱"))
          : (hasDowels ? "首层含基础插筋" : (isFirst ? "首层" : "中间层"));
        var longDesc = isCirc
          ? (nTotal + tBar + dCor)
          : ("角筋 " + nCorner + tBar + dCor + (nSideB > 0 ? (" · B边 " + nSideB + tBar + dSide) : "") + (nSideH > 0 ? (" · H边 " + nSideH + tBar + dSide) : ""));

        var hbTopRef = hBeamMaxMm || 600;
        var outerAncRef = Math.round(1.5 * ancCor.labE);

        newColComps.push({
          compId: "COL:" + stInfo.label + ":" + codeStr,
          category: "col",
          subType: subType,
          topRole: stack.topRole,
          code: codeStr,
          dimText: isCirc ? ("D=" + bxMm) : (bxMm + "×" + hyMm),
          storyNo: stInfo.storyNo,
          storyLabel: stInfo.label,
          concGrade: concGrade,
          seismicId: seismicId,
          memberIds: [seg.memberId],
          areaIds: [],
          concNetVolM3: Number(concNet.toFixed(3)),
          concRawVolM3: Number(concNet.toFixed(3)),
          formworkM2: Number(fwM2.toFixed(2)),
          rebarTotalKg: Number(rebarTotalKg.toFixed(3)),
          couplersTotal: couplersTotal,
          weldsTotal: weldsTotal,
          pingfaSummary: codeStr + " " + (isCirc ? ("D" + bxMm) : (bxMm + "×" + hyMm)) + " | " + longDesc + " | 箍筋 " + stir.raw + (isCirc ? "" : (" (" + legsX + "×" + legsY + "肢)")) + " | H=" + HstoryMm + " Hn=" + HnMm + " hb=" + hBeamMaxMm + " [" + posTag + "]",
          bars: bars,
          colLayoutModel: {
            code: codeStr,
            storyLabel: stInfo.label,
            isFirst: isFirst,
            isTop: isTop,
            hasDowels: hasDowels,
            topRole: stack.topRole,
            posTag: posTag,
            isCirc: isCirc,
            bxMm: bxMm,
            hyMm: hyMm,
            cMm: cMm,
            HstoryMm: HstoryMm,
            HnMm: HnMm,
            hBeamMaxMm: hBeamMaxMm,
            fndThickMm: fndThickMm,
            fndCoverMm: fndCoverMm,
            nx: nx,
            ny: ny,
            nTotal: nTotal,
            dCor: dCor,
            dSide: dSide,
            tagBar: tBar,
            legsX: legsX,
            legsY: legsY,
            stirRaw: stir.raw,
            sEnc: stir.sEnc,
            sMid: stir.sMid,
            hnb: hnb,
            hnt: hnt,
            hCore: hCore,
            hMid: hMid,
            nBot: nBot,
            nTop: nTop,
            nCore: nCore,
            nMid: nMid,
            nStirTotal: nStirTotal,
            fullEnc: fullEnc,
            isShortCol: isShortCol,
            hnc: hnc,
            staggerMm: (spMethodCor === "lap") ? Math.round(1.3 * ancCor.llE) : Math.max(35 * dCor, 500),
            spliceMethod: spMethodCor,
            spliceLabel: spliceLabel(spMethodCor),
            deltaB: deltaB,
            deltaH: deltaH,
            laE: ancCor.laE,
            labE: ancCor.labE,
            llE: ancCor.llE,
            needInnerBend: (hbTopRef - cMm) < ancCor.laE,
            outerAncMm: outerAncRef,
            outerBendHoriz: Math.max(0, outerAncRef - (hbTopRef - cMm))
          }
        });
      }
    });

    if (!newColComps.length) { return false; }

    var kept = res.components.filter(function (c) { return c.category !== "col"; });
    res.components = kept.concat(newColComps);
    recalcTakeoffSummaries(res);
    return true;
  }

  function normalizeTakeoffStoriesAndIds(res, ctx) {
    if (!res || !Array.isArray(res.components)) { return res; }
    var model = ctx && ctx.model;
    var stories = (model && model.storyMeta && Array.isArray(model.storyMeta.stories)) ? model.storyMeta.stories : [];
    var memStory = {};
    var areaStory = {};
    var storyByNo = {};
    stories.forEach(function (st, idx) {
      var sn = Number(st.storyNo != null ? st.storyNo : (idx + 1));
      var info = {
        storyNo: sn,
        label: st.name || (sn + "F"),
        zBot: Number(st.baseElev != null ? st.baseElev : (st.zBot != null ? st.zBot : 0)),
        zTop: Number(st.topElev != null ? st.topElev : (st.zTop != null ? st.zTop : (sn * 3.6)))
      };
      storyByNo[sn] = info;
      (st.memberIds || []).forEach(function (mid) { memStory[String(mid)] = info; });
      (st.areaIds || []).forEach(function (aid) { areaStory[String(aid)] = info; });
    });

    // 若未在 storyMeta.memberIds 中命中，再按真实节点 Z 标高对比 baseElev/topElev 精确反查
    var nodeZMap = {};
    if (model && Array.isArray(model.nodes)) {
      model.nodes.forEach(function (nd) {
        nodeZMap[String(nd.id)] = Number(nd.z != null ? nd.z : (nd.y != null ? nd.y : 0));
      });
    }
    var memMap = {};
    if (model && Array.isArray(model.members)) {
      model.members.forEach(function (m) { memMap[String(m.id)] = m; });
    }
    function findStoryByRealZ(zVal, isVert) {
      if (!stories.length) { return null; }
      var best = null, bestD = Infinity;
      Object.keys(storyByNo).forEach(function (k) {
        var st = storyByNo[k];
        if (isVert) {
          var midZ = (st.zBot + st.zTop) / 2;
          var dV = Math.abs(zVal - midZ);
          if (dV < bestD) { bestD = dV; best = st; }
        } else {
          var dH = Math.abs(zVal - st.zTop);
          if (dH < bestD) { bestD = dH; best = st; }
        }
      });
      return best;
    }

    var seenIds = {};
    var storyChanged = false;
    res.components.forEach(function (c, idx) {
      // 1) 精确修正 storyNo / storyLabel（修复 storyMeta 字段 baseElev/topElev 未读导致全楼梁归到顶层的缺陷）
      if (c.category !== "foundation" && stories.length) {
        var stInfo = null;
        if (c.memberIds && c.memberIds.length) {
          stInfo = memStory[String(c.memberIds[0])] || null;
          if (!stInfo) {
            var m0 = memMap[String(c.memberIds[0])];
            if (m0 && nodeZMap[String(m0.a)] != null && nodeZMap[String(m0.b)] != null) {
              var zA = nodeZMap[String(m0.a)], zB = nodeZMap[String(m0.b)];
              stInfo = findStoryByRealZ((zA + zB) / 2, Math.abs(zA - zB) > 0.3);
            }
          }
        } else if (c.areaIds && c.areaIds.length) {
          stInfo = areaStory[String(c.areaIds[0])] || null;
        }
        if (stInfo && (Number(c.storyNo) !== stInfo.storyNo || c.storyLabel !== stInfo.label)) {
          c.storyNo = stInfo.storyNo;
          c.storyLabel = stInfo.label;
          storyChanged = true;
        }
      }

      // 2) 保证每个构件 compId 严格唯一（修复同编号归并梁如多根 KL2(3) 共用 compId 导致双高亮与错跳）
      var baseId = String(c.compId || (c.category + ":" + c.storyLabel + ":" + c.code));
      if (storyChanged && baseId.indexOf(":") >= 0) {
        var parts = baseId.split(":");
        if (parts.length >= 3) { parts[1] = c.storyLabel; baseId = parts.join(":"); }
      }
      if (seenIds[baseId]) {
        var suf = (c.memberIds && c.memberIds.length) ? ("#M" + c.memberIds[0]) : ("#" + idx);
        c.compId = baseId + suf;
      } else {
        c.compId = baseId;
      }
      seenIds[c.compId] = true;
    });

    // 重建 indexByMemberId / indexByAreaId
    var newIdxMem = {};
    var newIdxArea = {};
    res.components.forEach(function (c) {
      (c.memberIds || []).forEach(function (mid, si) {
        newIdxMem[String(mid)] = { compId: c.compId, spanIndex: si, code: c.code };
      });
      (c.areaIds || []).forEach(function (aid) {
        newIdxArea[String(aid)] = { compId: c.compId, code: c.code };
      });
    });
    res.indexByMemberId = newIdxMem;
    res.indexByAreaId = newIdxArea;

    var colsRebuilt = rebuildColumnComponentsFromModel(res, ctx);
    var slabsRebuilt = rebuildSlabComponentsFromScenes(res, ctx);
    if (colsRebuilt || slabsRebuilt) {
      // 重建索引以确保新柱 memberId 与新楼板 areaId 同步生效
      newIdxMem = {};
      newIdxArea = {};
      res.components.forEach(function (c) {
        (c.memberIds || []).forEach(function (mid, si) {
          newIdxMem[String(mid)] = { compId: c.compId, spanIndex: si, code: c.code };
        });
        (c.areaIds || []).forEach(function (aid) {
          newIdxArea[String(aid)] = { compId: c.compId, code: c.code };
        });
      });
      res.indexByMemberId = newIdxMem;
      res.indexByAreaId = newIdxArea;
    }

    // 若修正了楼层归属或重建了柱/板拆分，同步重算 res.byStory 保证分层含钢表与左侧树完全一致
    if ((storyChanged || colsRebuilt || slabsRebuilt) && Array.isArray(res.byStory)) {
      var oldArea = {};
      res.byStory.forEach(function (s) { oldArea[String(s.storyNo)] = Number(s.areaM2 || 0); });
      var map = {};
      res.components.forEach(function (c) {
        var sn = Number(c.storyNo != null ? c.storyNo : 0);
        if (!map[sn]) {
          map[sn] = {
            storyNo: sn,
            label: c.storyLabel || (sn > 0 ? (sn + "F") : "基础"),
            areaM2: oldArea[String(sn)] || (res.totals && res.totals.floorAreaM2 && stories.length ? res.totals.floorAreaM2 / stories.length : 0),
            beamKg: 0, colKg: 0, wallKg: 0, slabKg: 0, fndKg: 0, measureKg: 0,
            totalRebarKg: 0, rebarKgPerM2: 0,
            beamConcM3: 0, colConcM3: 0, wallConcM3: 0, slabConcM3: 0, fndConcM3: 0, totalConcM3: 0,
            couplers: 0, welds: 0, estCostWan: 0
          };
        }
        var b = map[sn];
        var wt = Number(c.rebarTotalKg || 0);
        var cv = Number(c.concNetVolM3 || 0);
        if (c.category === "beam") { b.beamKg += wt; b.beamConcM3 += cv; }
        else if (c.category === "col") { b.colKg += wt; b.colConcM3 += cv; }
        else if (c.category === "wall") { b.wallKg += wt; b.wallConcM3 += cv; }
        else if (c.category === "slab") { b.slabKg += wt; b.slabConcM3 += cv; }
        else if (c.category === "foundation") { b.fndKg += wt; b.fndConcM3 += cv; }
        else { b.measureKg += wt; }
        b.totalRebarKg += wt;
        b.totalConcM3 += cv;
        b.couplers += Number(c.couplersTotal || 0);
        b.welds += Number(c.weldsTotal || 0);
      });
      var totRb = Number((res.totals && res.totals.rebarTotalKg) || 0);
      var totWan = Number((res.budget && res.budget.totalDirectWan) || 0);
      res.byStory = Object.keys(map).map(function (k) {
        var b = map[k];
        b.rebarKgPerM2 = b.areaM2 > 0 ? Number((b.totalRebarKg / b.areaM2).toFixed(2)) : 0;
        b.estCostWan = totRb > 0 ? Number(((b.totalRebarKg / totRb) * totWan).toFixed(2)) : 0;
        return b;
      }).sort(function (a, b) { return a.storyNo - b.storyNo; });
    }
    return res;
  }

  function recompute(force) {
    var RT = getRT();
    if (!RT || !host || !host.getContext) { return null; }
    var ctx = host.getContext();
    if (!ctx || !ctx.designRes) {
      state.takeoffRes = null;
      updateRibbonBadge();
      return null;
    }
    var fp = computeFingerprint(ctx);
    if (!force && state.takeoffRes && state.lastFingerprint === fp) {
      return state.takeoffRes;
    }
    state.takeoffRes = normalizeTakeoffStoriesAndIds(RT.computeBuildingTakeoff(ctx, getCfg(), getPriceCfg()), ctx);
    state.lastFingerprint = fp;
    if (host.onTakeoffUpdated) { host.onTakeoffUpdated(state.takeoffRes); }
    if (!state.selectedCompId) {
      var stListInit = (state.takeoffRes.steelTakeoff && state.takeoffRes.steelTakeoff.hasSteel && Array.isArray(state.takeoffRes.steelTakeoff.steelComponents))
        ? state.takeoffRes.steelTakeoff.steelComponents : [];
      if (stListInit.length) {
        var firstStBeam = stListInit.find(function (c) { return c.category === "steel_beam"; }) || stListInit[0];
        state.selectedCompId = firstStBeam.compId;
        state.planStoryNo = firstStBeam.storyNo;
      } else if (state.takeoffRes.components.length) {
        // 优先选中首根梁构件，便于打开构件分拆即看到平面图梁号高亮与梁立面拆解
        var firstBeam = state.takeoffRes.components.find(function (c) { return c.category === "beam"; });
        var firstComp = firstBeam || state.takeoffRes.components[0];
        state.selectedCompId = firstComp.compId;
        state.planStoryNo = firstComp.storyNo;
      }
    }
    updateRibbonBadge();
    return state.takeoffRes;
  }

  function updateRibbonBadge() {
    var badge = $("rib-bgt-badge");
    if (!badge) { return; }
    if (!state.takeoffRes) {
      badge.textContent = "待运行设计";
      return;
    }
    var tot = state.takeoffRes.totals;
    var bud = state.takeoffRes.budget;
    badge.textContent = "✔ " + fx(tot.rebarTotalTon, 1) + "t · ¥" + fx(bud.totalDirectWan, 1) + "万";
  }

  function syncRibbonControls() {
    var cfg = getCfg();
    var sc = $("rib-bgt-scope");
    if (sc) { sc.value = cfg.foundationScope || "withDowels"; }
    var lm = $("rib-bgt-lenmode");
    if (lm) { lm.value = cfg.lengthMode || "budget_outer"; }
    var st = $("rib-bgt-stock");
    if (st) { st.value = String(cfg.stockLengthHorizMm != null ? cfg.stockLengthHorizMm : 9000); }

    var seg = $("rib-bgt-views");
    if (seg) {
      Array.prototype.forEach.call(seg.querySelectorAll("button[data-bgt-view]"), function (b) {
        b.classList.toggle("active", b.getAttribute("data-bgt-view") === state.view);
      });
    }
    var btn3d = $("rib-bgt-3dlink");
    if (btn3d) {
      btn3d.classList.toggle("on", !!state.split3D);
    }
    var btnLock = $("rib-bgt-lock");
    if (btnLock) {
      btnLock.textContent = state.baselineRes ? "📌 已锁基准" : "📌 锁为基准";
    }
  }

  function applySplitCssVars() {
    if (typeof document === "undefined") { return; }
    var sp = $("stagePanel");
    if (sp) {
      sp.style.setProperty("--bgt-left-pct", state.leftPct + "%");
      sp.style.setProperty("--bgt-top-pct", state.topPct + "%");
    }
    var wrap = $("bgtDetailsWrap");
    if (wrap) {
      wrap.style.setProperty("--bgt-left-pct", state.leftPct + "%");
      wrap.style.setProperty("--bgt-top-pct", state.topPct + "%");
    }
  }

  function syncSplitLayoutClass() {
    if (typeof document === "undefined") { return; }
    var use3DSplit = Boolean(state.takeoffRes && state.split3D);
    document.body.classList.toggle("budget-3d-split", use3DSplit);
    var stage = $("budgetStage");
    if (stage) {
      var isDetails = Boolean(state.takeoffRes && (state.view === "details" || state.split3D));
      stage.classList.toggle("bgt-details-mode", isDetails);
    }
    applySplitCssVars();
    if (use3DSplit && host && host.onResizeCanvas) {
      setTimeout(function () { host.onResizeCanvas(); }, 40);
    }
  }

  function getAllDisplayComponents() {
    if (!state.takeoffRes) { return []; }
    var stTk = state.takeoffRes.steelTakeoff;
    if (stTk && stTk.hasSteel && Array.isArray(stTk.steelComponents) && stTk.steelComponents.length) {
      return stTk.steelComponents.concat(state.takeoffRes.components || []);
    }
    return state.takeoffRes.components || [];
  }

  function renderSteelCompSVG(comp) {
    if (!comp) { return ""; }
    var _g = typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : {});
    var sm = _g.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
    if (comp.isConn) {
      if (comp.connMode === "bolt_weld" && comp.bwRes && sm && typeof sm.renderBoltWeldSVG === "function") {
        return sm.renderBoltWeldSVG(comp.bwRes);
      }
      var titleMap = { bolt_weld: "梁柱栓焊混合刚接节点", sub_pin: "主次梁剪切板铰接节点", brace_gusset: "中心支撑节点板与夹板", col_base: "钢柱外露式柱脚节点", col_splice: "钢柱现场拼接节点" };
      var subRows = (comp.rows || []).map(function (r, idx) {
        return '<text x="26" y="' + (126 + idx * 28) + '" fill="#e2e8f0" font-size="11.5">• ' + esc(r.role) + '：' + esc(r.spec) + '（' + fx(r.weightKg, 2) + ' kg）</text>';
      }).join("");
      return '<svg viewBox="0 0 540 270" width="100%" style="max-width:560px;background:#0f172a;border-radius:8px;border:1px solid #334155">' +
        '<rect x="16" y="16" width="508" height="238" rx="6" fill="none" stroke="#334155" stroke-width="1.2"/>' +
        '<text x="26" y="46" fill="#38bdf8" font-size="14" font-weight="700">' + esc(comp.code) + ' · ' + esc(titleMap[comp.connMode] || comp.dimText) + '</text>' +
        '<text x="26" y="70" fill="#94a3b8" font-size="11.5">构件规格：' + esc(comp.secStr) + '（' + esc(comp.grade) + '） · 实算板重 ' + fx(comp.weightKg, 2) + ' kg</text>' +
        '<text x="26" y="92" fill="#fbbf24" font-size="11.5">紧固件：' + (comp.boltCount ? ('高强螺栓 ' + comp.boltCount + ' 套 ') : '') + (comp.anchorCount ? ('地脚锚栓 ' + comp.anchorCount + ' 套') : '') + '</text>' +
        '<line x1="26" y1="104" x2="514" y2="104" stroke="#334155"/>' +
        subRows +
        '<text x="26" y="240" fill="#22c55e" font-size="10.5">口径：外接矩形计重，不扣螺栓孔/过焊孔，不另加焊缝重（YJK / 广联达 GJG）</text>' +
        '</svg>';
    }
    // 钢构件本体净长扣减 CAD 示意图
    var LclMm = Math.round((comp.LclM || 0) * 1000);
    var dedAMm = Math.round((comp.dedAM || 0) * 1000);
    var dedBMm = Math.round((comp.dedBM || 0) * 1000);
    var LnetMm = Math.round((comp.LnetM || 0) * 1000);
    var x0 = 60, x1 = 480, yMid = 132;
    var dedPxA = LclMm > 0 ? Math.min(72, Math.max(dedAMm > 0 ? 28 : 0, (dedAMm / LclMm) * (x1 - x0))) : 0;
    var dedPxB = LclMm > 0 ? Math.min(72, Math.max(dedBMm > 0 ? 28 : 0, (dedBMm / LclMm) * (x1 - x0))) : 0;
    return '<svg viewBox="0 0 540 270" width="100%" style="max-width:560px;background:#0f172a;border-radius:8px;border:1px solid #334155">' +
      '<text x="20" y="28" fill="#e2e8f0" font-size="13.5" font-weight="700">' + esc(comp.code) + ' · ' + esc(comp.secStr) + '（' + esc(comp.grade) + '）净长扣减示意图</text>' +
      '<text x="20" y="48" fill="#94a3b8" font-size="11">理论米重 ' + fx(comp.unitWtKgM, 2) + ' kg/m · 净重 ' + fx(comp.weightKg, 2) + ' kg（轴线毛重 ' + fx(comp.clWeightKg, 2) + ' kg，扣减省 ' + fx(comp.savedKg, 2) + ' kg）</text>' +
      // 轴线总长标注
      '<line x1="' + x0 + '" y1="78" x2="' + x1 + '" y2="78" stroke="#64748b" stroke-width="1.2"/>' +
      '<line x1="' + x0 + '" y1="70" x2="' + x0 + '" y2="178" stroke="#64748b" stroke-dasharray="4,3"/>' +
      '<line x1="' + x1 + '" y1="70" x2="' + x1 + '" y2="178" stroke="#64748b" stroke-dasharray="4,3"/>' +
      '<text x="270" y="72" text-anchor="middle" fill="#cbd5e1" font-size="11">轴线总长 L轴线 = ' + LclMm + ' mm</text>' +
      // 左右扣减区（红橙） + 净长本体（蓝青）
      (dedPxA > 0 ? '<rect x="' + x0 + '" y="' + (yMid - 18) + '" width="' + dedPxA.toFixed(1) + '" height="36" fill="#dc2626" opacity="0.45" stroke="#f87171"/>' : '') +
      (dedPxB > 0 ? '<rect x="' + (x1 - dedPxB).toFixed(1) + '" y="' + (yMid - 18) + '" width="' + dedPxB.toFixed(1) + '" height="36" fill="#dc2626" opacity="0.45" stroke="#f87171"/>' : '') +
      '<rect x="' + (x0 + dedPxA).toFixed(1) + '" y="' + (yMid - 18) + '" width="' + (x1 - x0 - dedPxA - dedPxB).toFixed(1) + '" height="36" fill="#0284c7" opacity="0.7" stroke="#38bdf8" stroke-width="1.8"/>' +
      '<text x="270" y="' + (yMid + 4) + '" text-anchor="middle" fill="#f8fafc" font-size="12" font-weight="700">L净 = ' + LnetMm + ' mm</text>' +
      '<text x="' + x0 + '" y="196" fill="#fca5a5" font-size="10.2">' + esc(comp.dedDescA || "无扣减") + '</text>' +
      '<text x="' + x1 + '" y="196" text-anchor="end" fill="#fca5a5" font-size="10.2">' + esc(comp.dedDescB || "无扣减") + '</text>' +
      '<text x="20" y="226" fill="#7dd3fc" font-size="11">防火面积：' + fx(comp.fireAreaM2, 2) + ' m²（防锈全周 ' + fx(comp.rustAreaM2, 2) + ' m²）' + (comp.studCount ? (' · 栓钉 ' + comp.studCount + ' 个') : '') + '</text>' +
      '<text x="20" y="248" fill="#22c55e" font-size="10.5">口径：' + (comp.catCode === "GZ" ? "钢柱通算不扣梁高" : (comp.catCode === "GL" ? "主梁扣两端柱半宽" : (comp.catCode === "GCL" ? "次梁扣主梁腹板半厚+10mm间隙" : "支撑扣两端节点区与节点板"))) + '（GB/T 50854-2024）</text>' +
      '</svg>';
  }

  function getFilteredComponents() {
    if (!state.takeoffRes) { return []; }
    var q = state.search.trim().toLowerCase();
    return getAllDisplayComponents().filter(function (c) {
      if (state.catFilter !== "all" && c.category !== state.catFilter) { return false; }
      if (state.storyFilter !== "all" && String(c.storyNo) !== String(state.storyFilter)) { return false; }
      if (state.diaFilter != null && !c.isSteel) {
        var hasD = (c.bars || []).some(function (b) { return Number(b.dia) === Number(state.diaFilter); });
        if (!hasD) { return false; }
      }
      if (q) {
        var hay = (c.code + " " + c.storyLabel + " " + (c.subType || c.catCode || "") + " " + c.dimText).toLowerCase();
        if (hay.indexOf(q) < 0) { return false; }
      }
      return true;
    });
  }

  function renderSidePane() {
    var pane = $("pane-budget");
    if (!pane) { return; }
    if (!state.takeoffRes) {
      pane.innerHTML = '<div style="padding:16px;font-size:12px;color:var(--tx-2)">请先运行规范配筋设计，或点击右侧「一键运行全过程并生成预算」。</div>';
      return;
    }
    var tot = state.takeoffRes.totals;
    var bud = state.takeoffRes.budget;
    var comps = getFilteredComponents();

    var stTkSide = state.takeoffRes.steelTakeoff;
    var hasSteelSide = !!(stTkSide && stTkSide.hasSteel);
    var bySt = {};
    var stOrder = [];
    comps.forEach(function (c) {
      var k = String(c.storyNo);
      if (!bySt[k]) { bySt[k] = { storyNo: c.storyNo, label: c.storyLabel, wtKg: 0, items: [] }; stOrder.push(k); }
      bySt[k].wtKg += (c.isSteel ? (c.weightKg || 0) : (c.rebarTotalKg || 0));
      bySt[k].items.push(c);
    });
    stOrder.sort(function (a, b) { return Number(b) - Number(a); });

    var treeHtml = stOrder.map(function (k) {
      var g = bySt[k];
      var col = !!state.collapsedStories[k];
      var itemsHtml = col ? "" : g.items.map(function (c) {
        var act = c.compId === state.selectedCompId;
        var wtNum = c.isSteel ? (c.weightKg || 0) : (c.rebarTotalKg || 0);
        return '<div class="bgt-tree-item' + (act ? ' active' : '') + '" data-bgt-comp="' + esc(c.compId) + '">'
          + '<span>' + (act ? '● ' : '○ ') + esc(c.code) + ' <small style="opacity:.7">' + esc(c.dimText) + '</small></span>'
          + '<span class="bgt-tree-wt">' + fx(wtNum, 1) + ' kg</span></div>';
      }).join("");
      return '<div class="bgt-tree-story" data-bgt-story-toggle="' + esc(k) + '">'
        + '<span>' + (col ? '▶ ' : '▼ ') + esc(g.label) + ' (' + g.items.length + ')</span>'
        + '<span>' + fx(g.wtKg / 1000, 2) + ' t</span></div>' + itemsHtml;
    }).join("");

    var cats = hasSteelSide
      ? [
          { id: "all", lbl: "全部" }, { id: "steel_col", lbl: "钢柱" }, { id: "steel_beam", lbl: "主梁" },
          { id: "steel_sub", lbl: "次梁" }, { id: "steel_brace", lbl: "支撑" }, { id: "steel_conn", lbl: "节点" },
          { id: "slab", lbl: "组合板" }
        ]
      : [
          { id: "all", lbl: "全部" }, { id: "beam", lbl: "梁" }, { id: "col", lbl: "柱" },
          { id: "wall", lbl: "墙" }, { id: "slab", lbl: "板" }, { id: "foundation", lbl: "基础" }
        ];
    var chipsHtml = cats.map(function (c) {
      return '<button type="button" class="bgt-chip' + (state.catFilter === c.id ? ' active' : '') + '" data-bgt-cat="' + c.id + '">' + c.lbl + '</button>';
    }).join("") + (state.diaFilter != null ? ('<button type="button" class="bgt-chip active" data-bgt-clear-dia="1">C' + state.diaFilter + ' ✕</button>') : "");
    pane.innerHTML = '<div class="bgt-side-kpis">'
      + (hasSteelSide
        ? ('<div class="bgt-skpi"><div class="bgt-skpi-lbl">全楼总用钢</div><div class="bgt-skpi-val">' + fx(stTkSide.grossSteelTon, 2) + ' t</div><div class="bgt-skpi-sub">' + fx(stTkSide.kgPerM2, 1) + ' kg/m²</div></div>'
          + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">主体造价</div><div class="bgt-skpi-val">¥' + fx(bud.totalDirectWan, 1) + '万</div><div class="bgt-skpi-sub">' + fx(bud.costPerM2Yuan, 0) + ' 元/m²</div></div>'
          + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">节点用钢实算</div><div class="bgt-skpi-val">' + fx(stTkSide.connAllowanceTon, 2) + ' t</div><div class="bgt-skpi-sub">占比 ' + fx(stTkSide.connFactor * 100, 1) + '%</div></div>'
          + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">高强螺栓/锚栓</div><div class="bgt-skpi-val">' + fmtInt(stTkSide.bolts ? stTkSide.bolts.hsTotal : 0) + ' / ' + fmtInt(stTkSide.bolts ? stTkSide.bolts.anchorTotal : 0) + '</div><div class="bgt-skpi-sub">栓钉 ' + fmtInt(stTkSide.studCount) + ' 个</div></div>')
        : ('<div class="bgt-skpi"><div class="bgt-skpi-lbl">全楼钢筋</div><div class="bgt-skpi-val">' + fx(tot.rebarTotalTon, 2) + ' t</div><div class="bgt-skpi-sub">' + fx(tot.rebarKgPerM2, 1) + ' kg/m²</div></div>'
          + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">主体造价</div><div class="bgt-skpi-val">¥' + fx(bud.totalDirectWan, 1) + '万</div><div class="bgt-skpi-sub">' + fx(bud.costPerM2Yuan, 0) + ' 元/m²</div></div>'
          + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">混凝土净量</div><div class="bgt-skpi-val">' + fx(tot.concNetVolM3, 1) + ' m³</div><div class="bgt-skpi-sub">折算 ' + fx(tot.concM3PerM2 * 100, 1) + ' cm</div></div>'
          + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">套筒 / 电渣焊</div><div class="bgt-skpi-val">' + fmtInt(tot.couplersTotal) + ' / ' + fmtInt(tot.weldsTotal) + '</div><div class="bgt-skpi-sub">定尺 ' + (getCfg().stockLengthHorizMm / 1000) + 'm</div></div>'))
      + '</div>'
      + '<input type="text" class="bgt-search" id="bgtSearchInput" placeholder="🔍 搜构件号 (如 KL1, KZ2)..." value="' + esc(state.search) + '"/>'
      + '<div class="bgt-chips">' + chipsHtml + '</div>'
      + '<div class="bgt-tree" id="bgtCompTree">' + (treeHtml || '<div style="padding:12px;text-align:center;font-size:12px;color:var(--tx-3)">无匹配构件</div>') + '</div>';

    var sIn = $("bgtSearchInput");
    if (sIn) {
      sIn.oninput = function () {
        state.search = sIn.value;
        renderSidePane();
      };
    }
    Array.prototype.forEach.call(pane.querySelectorAll("[data-bgt-cat]"), function (b) {
      b.onclick = function () {
        state.catFilter = b.getAttribute("data-bgt-cat");
        renderSidePane();
      };
    });
    var clrDia = pane.querySelector("[data-bgt-clear-dia]");
    if (clrDia) {
      clrDia.onclick = function () { state.diaFilter = null; renderAll(); };
    }
    Array.prototype.forEach.call(pane.querySelectorAll("[data-bgt-story-toggle]"), function (el) {
      el.onclick = function () {
        var sk = el.getAttribute("data-bgt-story-toggle");
        state.collapsedStories[sk] = !state.collapsedStories[sk];
        renderSidePane();
      };
    });
    Array.prototype.forEach.call(pane.querySelectorAll("[data-bgt-comp]"), function (el) {
      el.onclick = function () {
        selectComponent(el.getAttribute("data-bgt-comp"), true);
      };
    });
  }

  function selectComponent(compId, switchToDetails, opts) {
    opts = opts || {};
    state.selectedCompId = compId;
    state.selectedBarNo = null;
    state.svgCam = { scale: 1, panX: 0, panY: 0 };
    if (switchToDetails && state.view !== "details") {
      state.view = "details";
      syncRibbonControls();
    }
    var comp = state.takeoffRes && getAllDisplayComponents().find(function (c) { return c.compId === compId; });
    if (comp) {
      if (!opts.keepPlanStory && comp.storyNo != null && Number(comp.storyNo) > 0 && Number(state.planStoryNo) !== Number(comp.storyNo)) {
        state.planStoryNo = comp.storyNo;
        state.planCam = { scale: 1, panX: 0, panY: 0 };
      }
      if (host && host.highlightComponent) {
        host.highlightComponent(comp);
      }
    }
    renderAll();
  }

  /* =========================================================================
   * 左上角：简化平法楼层平面布置图（仅显示结构轮廓 + 梁号 + 选中高亮 + 切换平面）
   * ========================================================================= */

  function getPlanStories(ctx) {
    var RP = getRP();
    var list = [];
    if (ctx && ctx.yjkProject && ctx.yjkProject.storyAssembly && ctx.yjkProject.storyAssembly.length) {
      ctx.yjkProject.storyAssembly.forEach(function (st, idx) {
        var sn = st.storyNo != null ? st.storyNo : (idx + 1);
        list.push({
          storyNo: sn,
          storyId: st.id || ("ST" + sn),
          name: st.name || (sn + "F"),
          zElev: Number(st.topElev != null ? st.topElev : (Number(st.baseElev || 0) + Number(st.height || 3.6)))
        });
      });
    } else if (RP && RP.listModelStories && ctx && ctx.model) {
      list = (RP.listModelStories(ctx.model) || []).map(function (s, idx) {
        var sn = s.storyNo != null ? s.storyNo : (idx + 1);
        return {
          storyNo: sn,
          storyId: s.storyId || ("L" + sn),
          name: s.name || (sn + "F"),
          zElev: Number(s.zElev != null ? s.zElev : (s.topElev || 0))
        };
      });
    }
    if (!list.length && state.takeoffRes && state.takeoffRes.byStory) {
      state.takeoffRes.byStory.forEach(function (s) {
        if (s.storyNo > 0) {
          list.push({ storyNo: s.storyNo, storyId: "L" + s.storyNo, name: s.label || (s.storyNo + "F"), zElev: 0 });
        }
      });
    }
    list.sort(function (a, b) { return b.storyNo - a.storyNo; });
    return list;
  }

  function buildBudgetPlanScene(ctx, storyObj) {
    var RP = getRP();
    if (!RP || !ctx || !ctx.model || !storyObj) { return null; }
    try {
      if (ctx.yjkProject && ctx.compileMap && RP.buildFloorRebarSceneFromYJK) {
        return RP.buildFloorRebarSceneFromYJK(
          ctx.yjkProject, ctx.compileMap, ctx.model, ctx.designRes,
          { kind: "story", storyId: storyObj.storyId },
          { memSec: ctx.memSec, areaSec: ctx.areaSec }
        );
      }
      if (RP.buildFloorRebarSceneFromModel) {
        return RP.buildFloorRebarSceneFromModel(
          ctx.model, ctx.designRes, storyObj.zElev,
          { memSec: ctx.memSec, areaSec: ctx.areaSec, storyObj: storyObj }
        );
      }
    } catch (_e) { /* fallback null */ }
    return null;
  }

  function resolveCompForSceneItem(kind, item) {
    if (!state.takeoffRes || !item) { return null; }
    var idxMem = state.takeoffRes.indexByMemberId || {};
    var idxArea = state.takeoffRes.indexByAreaId || {};
    var cid = null;
    if (item.memberId != null && idxMem[String(item.memberId)]) {
      cid = idxMem[String(item.memberId)].compId;
    } else if (item.areaId != null && idxArea[String(item.areaId)]) {
      cid = idxArea[String(item.areaId)].compId;
    }
    if (!cid && kind === "slab" && state.planStoryNo != null) {
      var storySlabs = (state.takeoffRes.components || []).filter(function (c) {
        return c.category === "slab" && Number(c.storyNo) === Number(state.planStoryNo);
      });
      var slComp = null;
      if (item.yjkSlabId) {
        slComp = storySlabs.find(function (c) { return c.yjkSlabId === item.yjkSlabId; });
      }
      if (!slComp && item.pts && item.pts.length >= 3) {
        var bbItem = polyBBox2D(item.pts);
        var bestDist = Infinity;
        storySlabs.forEach(function (c) {
          if (c.slabLayoutModel && c.slabLayoutModel.bb) {
            var d = Math.hypot(c.slabLayoutModel.bb.cx - bbItem.cx, c.slabLayoutModel.bb.cy - bbItem.cy);
            if (d < bestDist && d < 1.0) { bestDist = d; slComp = c; }
          }
        });
      }
      if (!slComp) { slComp = storySlabs[0] || null; }
      if (slComp) { cid = slComp.compId; }
    }
    if (!cid) { return null; }
    return getAllDisplayComponents().find(function (c) { return c.compId === cid; }) || null;
  }

  function computePlanTransform(scene, cssW, cssH) {
    var bd = (scene && scene.bounds) || { minX: 0, maxX: 12, minY: 0, maxY: 12 };
    var spanX = Math.max(0.5, bd.maxX - bd.minX);
    var spanY = Math.max(0.5, bd.maxY - bd.minY);
    var pad = 34;
    var availW = Math.max(40, cssW - pad * 2);
    var availH = Math.max(40, cssH - pad * 2);
    var baseScale = Math.min(availW / spanX, availH / spanY);
    var sc = baseScale * (state.planCam.scale || 1);
    var cx = (bd.minX + bd.maxX) / 2;
    var cy = (bd.minY + bd.maxY) / 2;
    var ox = cssW / 2 + (state.planCam.panX || 0);
    var oy = cssH / 2 + (state.planCam.panY || 0);
    return {
      scale: sc,
      toX: function (wx) { return ox + (wx - cx) * sc; },
      toY: function (wy) { return oy - (wy - cy) * sc; }
    };
  }

  function pointSegDist(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    var len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) { return Math.hypot(px - x1, py - y1); }
    var t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function pointInPoly(px, py, pts) {
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      var inter = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-9) + xi);
      if (inter) { inside = !inside; }
    }
    return inside;
  }

  function hitTestBudgetPlan(scene, tf, px, py) {
    if (!scene || !tf) { return null; }
    // 1. 优先命中梁（核心对象）
    var bestBeam = null, bestBD = 11;
    (scene.beams || []).forEach(function (b) {
      var x1 = tf.toX(b.x1), y1 = tf.toY(b.y1), x2 = tf.toX(b.x2), y2 = tf.toY(b.y2);
      var d = pointSegDist(px, py, x1, y1, x2, y2);
      if (d < bestBD) { bestBD = d; bestBeam = b; }
    });
    if (bestBeam) {
      var bc = resolveCompForSceneItem("beam", bestBeam);
      if (bc) { return { kind: "beam", item: bestBeam, comp: bc }; }
    }
    // 2. 命中柱
    var cols = scene.columns || [];
    for (var ci = 0; ci < cols.length; ci++) {
      var c = cols[ci];
      var cx = tf.toX(c.x), cy = tf.toY(c.y);
      var hw = Math.max(7, (Number((c.sec && c.sec.b) || c.b || 0.5) * tf.scale) / 2 + 4);
      var hh = Math.max(7, (Number((c.sec && c.sec.h) || c.h || 0.5) * tf.scale) / 2 + 4);
      if (Math.abs(px - cx) <= hw && Math.abs(py - cy) <= hh) {
        var cc = resolveCompForSceneItem("col", c);
        if (cc) { return { kind: "col", item: c, comp: cc }; }
      }
    }
    // 3. 命中剪力墙
    var walls = scene.walls || [];
    for (var wi = 0; wi < walls.length; wi++) {
      var w = walls[wi];
      if (w.x1 != null && w.x2 != null) {
        var wd = pointSegDist(px, py, tf.toX(w.x1), tf.toY(w.y1), tf.toX(w.x2), tf.toY(w.y2));
        if (wd < 9) {
          var wc = resolveCompForSceneItem("wall", w);
          if (wc) { return { kind: "wall", item: w, comp: wc }; }
        }
      }
    }
    // 4. 命中楼板
    var slabs = scene.slabs || [];
    for (var si = 0; si < slabs.length; si++) {
      var sl = slabs[si];
      if (sl.pts && sl.pts.length >= 3) {
        var sPts = sl.pts.map(function (p) { return { x: tf.toX(p.x), y: tf.toY(p.y) }; });
        if (pointInPoly(px, py, sPts)) {
          var sc = resolveCompForSceneItem("slab", sl);
          if (sc) { return { kind: "slab", item: sl, comp: sc }; }
        }
      }
    }
    return null;
  }

  function drawBudgetFloorPlan() {
    var cv = $("bgtPlanCanvas");
    var wrap = $("bgtPlanCanvasWrap");
    if (!cv || !wrap) { return; }
    var rect = wrap.getBoundingClientRect();
    var cssW = Math.max(120, Math.floor(rect.width));
    var cssH = Math.max(100, Math.floor(rect.height));
    var dpr = (typeof window !== "undefined" && window.devicePixelRatio) ? window.devicePixelRatio : 1;
    if (cv.width !== Math.round(cssW * dpr) || cv.height !== Math.round(cssH * dpr)) {
      cv.width = Math.round(cssW * dpr);
      cv.height = Math.round(cssH * dpr);
    }
    var g = cv.getContext("2d");
    if (!g) { return; }
    g.save();
    g.scale(dpr, dpr);

    var light = isLightTheme();
    var pal = light ? {
      bg: "#f8f9fb",
      grid: "rgba(148, 163, 184, 0.38)",
      gridBubbleBg: "#ffffff",
      gridBubbleBd: "#94a3b8",
      gridTxt: "#475569",
      slabFill: "rgba(37, 99, 235, 0.04)",
      slabStroke: "rgba(148, 163, 184, 0.35)",
      wallStroke: "#64748b",
      colFill: "#334155",
      colStroke: "#0f172a",
      beamStroke: "#475569",
      beamCodeTxt: "#1e293b",
      beamCodeBg: "rgba(248, 249, 251, 0.92)",
      beamCodeBd: "rgba(148, 163, 184, 0.55)",
      selStroke: "#2563eb",
      selGlow: "rgba(37, 99, 235, 0.22)",
      selBadgeBg: "#2563eb",
      selBadgeTxt: "#ffffff",
      hovStroke: "#0284c7",
      hovGlow: "rgba(2, 132, 199, 0.18)",
      emptyTxt: "#64748b"
    } : {
      bg: "#121418",
      grid: "rgba(148, 163, 184, 0.16)",
      gridBubbleBg: "#1a1d23",
      gridBubbleBd: "#4a5264",
      gridTxt: "#9ba3b4",
      slabFill: "rgba(59, 130, 246, 0.06)",
      slabStroke: "rgba(148, 163, 184, 0.20)",
      wallStroke: "#7d899c",
      colFill: "#94a3b8",
      colStroke: "#cbd5e1",
      beamStroke: "#6e7c91",
      beamCodeTxt: "#e4e7ee",
      beamCodeBg: "rgba(20, 22, 26, 0.90)",
      beamCodeBd: "rgba(100, 116, 139, 0.45)",
      selStroke: "#3b82f6",
      selGlow: "rgba(59, 130, 246, 0.32)",
      selBadgeBg: "#2563eb",
      selBadgeTxt: "#ffffff",
      hovStroke: "#38bdf8",
      hovGlow: "rgba(56, 189, 248, 0.22)",
      emptyTxt: "#9ba3b4"
    };

    g.fillStyle = pal.bg;
    g.fillRect(0, 0, cssW, cssH);

    var scene = state.planScene;
    if (!scene || (!(scene.beams && scene.beams.length) && !(scene.columns && scene.columns.length) && !(scene.walls && scene.walls.length))) {
      g.fillStyle = pal.emptyTxt;
      g.font = "12px 'Segoe UI','Microsoft YaHei',sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("当前楼层无可展示的平面结构布置", cssW / 2, cssH / 2);
      g.restore();
      return;
    }

    var tf = computePlanTransform(scene, cssW, cssH);
    state.planTf = tf;

    var selComp = state.takeoffRes && getAllDisplayComponents().find(function (c) { return c.compId === state.selectedCompId; });
    var selMemSet = {};
    var selAreaSet = {};
    if (selComp) {
      (selComp.memberIds || []).forEach(function (id) { selMemSet[String(id)] = true; });
      (selComp.areaIds || []).forEach(function (id) { selAreaSet[String(id)] = true; });
    }
    var hovComp = state.planHoverCompId && state.takeoffRes && getAllDisplayComponents().find(function (c) { return c.compId === state.planHoverCompId; });
    var hovMemSet = {};
    var hovAreaSet = {};
    if (hovComp) {
      (hovComp.memberIds || []).forEach(function (id) { hovMemSet[String(id)] = true; });
      (hovComp.areaIds || []).forEach(function (id) { hovAreaSet[String(id)] = true; });
    }

    // 1. 轴网线与轴号圆圈
    (scene.gridLines || []).forEach(function (gl) {
      var x1 = tf.toX(gl.x1), y1 = tf.toY(gl.y1), x2 = tf.toX(gl.x2), y2 = tf.toY(gl.y2);
      g.save();
      g.strokeStyle = pal.grid;
      g.lineWidth = 1;
      g.setLineDash([5, 4]);
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x2, y2);
      g.stroke();
      g.restore();
      if (gl.label) {
        var r = 9;
        var dx = x2 - x1, dy = y2 - y1;
        var len = Math.hypot(dx, dy) || 1;
        var bx = x1 - (dx / len) * 12;
        var by = y1 - (dy / len) * 12;
        g.beginPath();
        g.arc(bx, by, r, 0, Math.PI * 2);
        g.fillStyle = pal.gridBubbleBg;
        g.fill();
        g.strokeStyle = pal.gridBubbleBd;
        g.lineWidth = 1;
        g.stroke();
        g.fillStyle = pal.gridTxt;
        g.font = "10px 'Segoe UI',sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(String(gl.label), bx, by + 0.5);
      }
    });

    // 2. 楼板轮廓（精准高亮当前选中板块，支持板号显示）
    var showSlabOverlay = (selComp && selComp.category === "slab") || state.catFilter === "slab";
    (scene.slabs || []).forEach(function (sl) {
      if (!sl.pts || sl.pts.length < 3) { return; }
      var slCompMatch = resolveCompForSceneItem("slab", sl);
      var isSel = !!(slCompMatch && selComp && slCompMatch.compId === selComp.compId);
      var isHov = !!(slCompMatch && state.planHoverCompId && slCompMatch.compId === state.planHoverCompId);
      g.beginPath();
      sl.pts.forEach(function (p, i) {
        var sx = tf.toX(p.x), sy = tf.toY(p.y);
        if (i === 0) { g.moveTo(sx, sy); } else { g.lineTo(sx, sy); }
      });
      g.closePath();
      g.fillStyle = isSel ? pal.selGlow : (isHov ? pal.hovGlow : pal.slabFill);
      g.fill();
      g.strokeStyle = isSel ? pal.selStroke : (isHov ? pal.hovStroke : pal.slabStroke);
      g.lineWidth = isSel ? 1.8 : 0.8;
      g.stroke();
      if (showSlabOverlay && slCompMatch) {
        var bbS = polyBBox2D(sl.pts);
        var cxS = tf.toX(bbS.cx), cyS = tf.toY(bbS.cy);
        g.save();
        g.font = (isSel ? "700 11px" : "600 10px") + " 'Segoe UI','Microsoft YaHei',sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillStyle = isSel ? pal.selStroke : pal.gridTxt;
        g.fillText(slCompMatch.code, cxS, cyS);
        g.restore();
      }
    });

    // 3. 剪力墙
    (scene.walls || []).forEach(function (w) {
      if (w.x1 == null || w.x2 == null) { return; }
      var isSel = w.areaId != null && selAreaSet[String(w.areaId)];
      var isHov = w.areaId != null && hovAreaSet[String(w.areaId)];
      var x1 = tf.toX(w.x1), y1 = tf.toY(w.y1), x2 = tf.toX(w.x2), y2 = tf.toY(w.y2);
      var thickPx = Math.max(4, Number(w.t || 0.25) * tf.scale);
      if (isSel || isHov) {
        g.strokeStyle = isSel ? pal.selGlow : pal.hovGlow;
        g.lineWidth = thickPx + 6;
        g.lineCap = "round";
        g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      }
      g.strokeStyle = isSel ? pal.selStroke : (isHov ? pal.hovStroke : pal.wallStroke);
      g.lineWidth = thickPx;
      g.lineCap = "butt";
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    });

    // 4. 梁骨架（普通梁先画，悬停/选中梁后画置顶）
    var beams = scene.beams || [];
    var drawBeamLine = function (b, mode) {
      var x1 = tf.toX(b.x1), y1 = tf.toY(b.y1), x2 = tf.toX(b.x2), y2 = tf.toY(b.y2);
      var bw = Math.max(2.2, Math.min(8, Number((b.sec && b.sec.b) || 0.3) * tf.scale));
      if (mode === "sel") {
        g.strokeStyle = pal.selGlow;
        g.lineWidth = bw + 8;
        g.lineCap = "round";
        g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
        g.strokeStyle = pal.selStroke;
        g.lineWidth = Math.max(3.5, bw + 1.5);
        g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      } else if (mode === "hov") {
        g.strokeStyle = pal.hovGlow;
        g.lineWidth = bw + 6;
        g.lineCap = "round";
        g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
        g.strokeStyle = pal.hovStroke;
        g.lineWidth = Math.max(3, bw + 1);
        g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      } else {
        g.strokeStyle = pal.beamStroke;
        g.lineWidth = bw;
        g.lineCap = "butt";
        g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
      }
    };

    beams.forEach(function (b) {
      var mid = String(b.memberId);
      if (!selMemSet[mid] && !hovMemSet[mid]) { drawBeamLine(b, "norm"); }
    });
    beams.forEach(function (b) {
      var mid = String(b.memberId);
      if (hovMemSet[mid] && !selMemSet[mid]) { drawBeamLine(b, "hov"); }
    });
    beams.forEach(function (b) {
      var mid = String(b.memberId);
      if (selMemSet[mid]) { drawBeamLine(b, "sel"); }
    });

    // 5. 框架柱（查看柱构件或筛选柱时，同步标注柱号胶囊并高亮选中柱）
    var showColBadges = (selComp && selComp.category === "col") || state.catFilter === "col";
    var colBadgeQueue = [];
    (scene.columns || []).forEach(function (c) {
      var isSel = c.memberId != null && selMemSet[String(c.memberId)];
      var isHov = c.memberId != null && hovMemSet[String(c.memberId)];
      var cx = tf.toX(c.x), cy = tf.toY(c.y);
      var w = Math.max(6, Number((c.sec && c.sec.b) || c.b || 0.5) * tf.scale);
      var h = Math.max(6, Number((c.sec && c.sec.h) || c.h || 0.5) * tf.scale);
      if (isSel || isHov) {
        g.fillStyle = isSel ? pal.selGlow : pal.hovGlow;
        g.fillRect(cx - w / 2 - 4, cy - h / 2 - 4, w + 8, h + 8);
      }
      g.fillStyle = isSel ? pal.selStroke : (isHov ? pal.hovStroke : pal.colFill);
      g.fillRect(cx - w / 2, cy - h / 2, w, h);
      g.strokeStyle = isSel ? pal.selBadgeTxt : pal.colStroke;
      g.lineWidth = 1;
      g.strokeRect(cx - w / 2, cy - h / 2, w, h);
      if (showColBadges) {
        var colCompMatch = resolveCompForSceneItem("col", c);
        var cCode = (colCompMatch && colCompMatch.code) || c.code || ("KZ" + c.memberId);
        colBadgeQueue.push({ cx: cx, cy: cy, w: w, h: h, code: cCode, isSel: isSel, isHov: isHov });
      }
    });
    if (colBadgeQueue.length) {
      colBadgeQueue.sort(function (a, b) { return (a.isSel ? 2 : (a.isHov ? 1 : 0)) - (b.isSel ? 2 : (b.isHov ? 1 : 0)); });
      colBadgeQueue.forEach(function (cb) {
        g.save();
        g.font = (cb.isSel ? "700 " : "600 ") + "10px 'Segoe UI','Microsoft YaHei',sans-serif";
        var tw = g.measureText(cb.code).width;
        var bw = tw + 8, bh = 14;
        var bx = cb.cx + cb.w / 2 + 4;
        var by = cb.cy - cb.h / 2 - bh - 2;
        g.beginPath();
        if (g.roundRect) { g.roundRect(bx, by, bw, bh, 3); } else { g.rect(bx, by, bw, bh); }
        g.fillStyle = cb.isSel ? pal.selBadgeBg : pal.beamCodeBg;
        g.fill();
        g.strokeStyle = cb.isSel ? pal.selBadgeBg : (cb.isHov ? pal.hovStroke : pal.beamCodeBd);
        g.lineWidth = cb.isSel ? 1.2 : 0.8;
        g.stroke();
        g.fillStyle = cb.isSel ? pal.selBadgeTxt : (cb.isHov ? pal.hovStroke : pal.beamCodeTxt);
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(cb.code, bx + bw / 2, by + bh / 2 + 0.5);
        g.restore();
      });
    }

    // 6. 简化平法标注：仅显示梁号（连续梁按构件归并到代表跨居中显示，避免满屏重叠；选中梁置顶高亮）
    var idxMem = (state.takeoffRes && state.takeoffRes.indexByMemberId) || {};
    var compById = {};
    getAllDisplayComponents().forEach(function (c) { compById[c.compId] = c; });
    var chainGroups = {};
    var groupOrder = [];
    beams.forEach(function (b) {
      var info = idxMem[String(b.memberId)];
      var compObj = info ? compById[info.compId] : null;
      var key = info ? info.compId : ("M_" + b.memberId);
      var code = (compObj && compObj.code) || b.code || b.label || ("L" + b.memberId);
      if (!chainGroups[key]) {
        chainGroups[key] = { compId: info ? info.compId : null, code: code, spans: [] };
        groupOrder.push(key);
      }
      chainGroups[key].spans.push(b);
    });

    var drawBeamBadge = function (grp, isSel, isHov) {
      // 连续多跨梁取中跨（若跨数>=3可取中跨，保证梁号清晰不扎堆）
      var sp = grp.spans[Math.floor(grp.spans.length / 2)];
      if (!sp) { return; }
      var x1 = tf.toX(sp.x1), y1 = tf.toY(sp.y1), x2 = tf.toX(sp.x2), y2 = tf.toY(sp.y2);
      var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      var ang = Math.atan2(y2 - y1, x2 - x1);
      if (ang > Math.PI / 2) { ang -= Math.PI; }
      if (ang <= -Math.PI / 2) { ang += Math.PI; }

      g.save();
      g.translate(mx, my);
      g.rotate(ang);
      g.font = (isSel ? "700 " : "600 ") + "11px 'Segoe UI','Microsoft YaHei',sans-serif";
      var tw = g.measureText(grp.code).width;
      var padX = 4, bh = 15, bw = tw + padX * 2;
      var offY = -11;

      g.beginPath();
      if (g.roundRect) {
        g.roundRect(-bw / 2, offY - bh / 2, bw, bh, 3);
      } else {
        g.rect(-bw / 2, offY - bh / 2, bw, bh);
      }
      g.fillStyle = isSel ? pal.selBadgeBg : pal.beamCodeBg;
      g.fill();
      g.strokeStyle = isSel ? pal.selBadgeBg : (isHov ? pal.hovStroke : pal.beamCodeBd);
      g.lineWidth = isSel ? 1.2 : 0.8;
      g.stroke();

      g.fillStyle = isSel ? pal.selBadgeTxt : (isHov ? pal.hovStroke : pal.beamCodeTxt);
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(grp.code, 0, offY + 0.5);
      g.restore();
    };

    groupOrder.forEach(function (k) {
      var grp = chainGroups[k];
      var isSel = grp.compId && grp.compId === state.selectedCompId;
      var isHov = grp.compId && grp.compId === state.planHoverCompId;
      if (!isSel && !isHov) { drawBeamBadge(grp, false, false); }
    });
    groupOrder.forEach(function (k) {
      var grp = chainGroups[k];
      var isSel = grp.compId && grp.compId === state.selectedCompId;
      var isHov = grp.compId && grp.compId === state.planHoverCompId;
      if (isHov && !isSel) { drawBeamBadge(grp, false, true); }
    });
    groupOrder.forEach(function (k) {
      var grp = chainGroups[k];
      var isSel = grp.compId && grp.compId === state.selectedCompId;
      if (isSel) { drawBeamBadge(grp, true, false); }
    });

    // 7. 楼板支座负筋叠加层（选中楼板时，在平面图对应支座梁上直接绘出四边负筋线与伸出标注）
    if (selComp && selComp.category === "slab" && selComp.slabLayoutModel && Number(selComp.storyNo) === Number(state.planStoryNo)) {
      var edgesObj = selComp.slabLayoutModel.edges || {};
      var selBarObj = (state.selectedBarNo != null)
        ? (selComp.bars || []).find(function (b) { return b.barNo === state.selectedBarNo; })
        : null;
      var activeEdgeSide = selBarObj && selBarObj.edgeSide ? selBarObj.edgeSide : null;
      ["L", "R", "B", "T"].forEach(function (sdKey) {
        var eg = edgesObj[sdKey];
        if (!eg) { return; }
        var isFocus = (activeEdgeSide === sdKey);
        var mxW = (eg.x1 + eg.x2) / 2;
        var myW = (eg.y1 + eg.y2) / 2;
        var mxP = tf.toX(mxW), myP = tf.toY(myW);
        var extM1 = Math.max(0.5, (eg.ext1Mm || 1000) / 1000);
        var extM2 = eg.isShared ? Math.max(0.5, (eg.ext2Mm || 1000) / 1000) : 0;

        var ax1, ay1, ax2, ay2;
        if (eg.dir === "x") {
          var wxLeft = eg.isShared ? (mxW - extM2) : (eg.inward > 0 ? mxW : mxW - extM1);
          var wxRight = eg.isShared ? (mxW + extM1) : (eg.inward > 0 ? mxW + extM1 : mxW);
          ax1 = tf.toX(wxLeft); ay1 = myP;
          ax2 = tf.toX(wxRight); ay2 = myP;
        } else {
          var wyBot = eg.isShared ? (myW - extM2) : (eg.inward > 0 ? myW : myW - extM1);
          var wyTop = eg.isShared ? (myW + extM1) : (eg.inward > 0 ? myW + extM1 : myW);
          ax1 = mxP; ay1 = tf.toY(wyBot);
          ax2 = mxP; ay2 = tf.toY(wyTop);
        }

        g.save();
        var negCol = eg.isOwner ? (light ? "#dc2626" : "#f87171") : (light ? "#d97706" : "#fbbf24");
        if (isFocus) {
          g.strokeStyle = eg.isOwner ? "rgba(220,38,38,0.28)" : "rgba(217,119,6,0.28)";
          g.lineWidth = 8;
          g.beginPath(); g.moveTo(ax1, ay1); g.lineTo(ax2, ay2); g.stroke();
        }
        g.strokeStyle = negCol;
        g.lineWidth = isFocus ? 3 : 2.2;
        if (!eg.isOwner) { g.setLineDash([5, 3]); }
        g.beginPath();
        g.moveTo(ax1, ay1);
        g.lineTo(ax2, ay2);
        g.stroke();
        // 端弯钩短竖线
        g.setLineDash([]);
        var tick = 5;
        g.beginPath();
        if (eg.dir === "x") {
          g.moveTo(ax1, ay1); g.lineTo(ax1, ay1 + tick);
          g.moveTo(ax2, ay2); g.lineTo(ax2, ay2 + tick);
        } else {
          g.moveTo(ax1, ay1); g.lineTo(ax1 + tick, ay1);
          g.moveTo(ax2, ay2); g.lineTo(ax2 + tick, ay2);
        }
        g.stroke();

        // 负筋规格胶囊标注
        var lblTxt = eg.specText + (eg.isOwner ? "" : " (已去重)");
        g.font = "600 9.5px 'Segoe UI','Microsoft YaHei',sans-serif";
        var twN = g.measureText(lblTxt).width;
        var lxP = (ax1 + ax2) / 2;
        var lyP = (ay1 + ay2) / 2 + (eg.dir === "x" ? -9 : 0);
        if (eg.dir === "y") { lxP += 12 + twN / 2; }
        g.fillStyle = light ? "rgba(255,255,255,0.92)" : "rgba(20,22,26,0.90)";
        g.fillRect(lxP - twN / 2 - 3, lyP - 7, twN + 6, 13);
        g.strokeStyle = negCol;
        g.lineWidth = 0.7;
        g.strokeRect(lxP - twN / 2 - 3, lyP - 7, twN + 6, 13);
        g.fillStyle = negCol;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(lblTxt, lxP, lyP);
        g.restore();
      });
    }

    g.restore();
  }

  function bindPlanInteractions(ctx, stories) {
    var cv = $("bgtPlanCanvas");
    var wrap = $("bgtPlanCanvasWrap");
    var sel = $("bgtPlanStorySel");
    var btnReset = $("bgtPlanResetBtn");
    var tip = $("bgtPlanTip");

    if (sel) {
      sel.onchange = function () {
        state.planStoryNo = Number(sel.value);
        state.planCam = { scale: 1, panX: 0, panY: 0 };
        state.planHoverCompId = null;
        var stObj = stories.find(function (s) { return Number(s.storyNo) === Number(state.planStoryNo); }) || stories[0];
        state.planScene = buildBudgetPlanScene(ctx, stObj);
        drawBudgetFloorPlan();
      };
    }

    if (btnReset) {
      btnReset.onclick = function () {
        state.planCam = { scale: 1, panX: 0, panY: 0 };
        drawBudgetFloorPlan();
      };
    }

    if (planResizeObs) {
      try { planResizeObs.disconnect(); } catch (_e) { /* ignore */ }
      planResizeObs = null;
    }
    if (wrap && typeof ResizeObserver !== "undefined") {
      planResizeObs = new ResizeObserver(function () { drawBudgetFloorPlan(); });
      planResizeObs.observe(wrap);
    }

    if (!cv) { return; }
    var dragging = false;
    var downX = 0, downY = 0, startPanX = 0, startPanY = 0, moved = false;

    cv.onmousedown = function (ev) {
      if (ev.button !== 0 && ev.button !== 1) { return; }
      dragging = true;
      moved = false;
      downX = ev.clientX;
      downY = ev.clientY;
      startPanX = state.planCam.panX || 0;
      startPanY = state.planCam.panY || 0;
      cv.classList.add("dragging");
    };

    var onWinMove = function (ev) {
      if (!dragging) { return; }
      var dx = ev.clientX - downX;
      var dy = ev.clientY - downY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) { moved = true; }
      if (moved) {
        state.planCam.panX = startPanX + dx;
        state.planCam.panY = startPanY + dy;
        drawBudgetFloorPlan();
      }
    };

    var onWinUp = function (ev) {
      if (!dragging) { return; }
      dragging = false;
      cv.classList.remove("dragging");
      if (!moved) {
        var r = cv.getBoundingClientRect();
        var hit = hitTestBudgetPlan(state.planScene, state.planTf, ev.clientX - r.left, ev.clientY - r.top);
        if (hit && hit.comp) {
          selectComponent(hit.comp.compId, false, { keepPlanStory: true });
        }
      }
    };

    window.addEventListener("mousemove", onWinMove);
    window.addEventListener("mouseup", onWinUp);
    cv._bgtCleanup = function () {
      window.removeEventListener("mousemove", onWinMove);
      window.removeEventListener("mouseup", onWinUp);
    };

    cv.onmousemove = function (ev) {
      if (dragging) { return; }
      var r = cv.getBoundingClientRect();
      var hit = hitTestBudgetPlan(state.planScene, state.planTf, ev.clientX - r.left, ev.clientY - r.top);
      var nextId = (hit && hit.comp) ? hit.comp.compId : null;
      cv.classList.toggle("hovering", !!nextId);
      if (tip) {
        tip.textContent = (hit && hit.comp)
          ? (hit.comp.storyLabel + " · " + hit.comp.code + " (" + hit.comp.dimText + ") · " + fx(hit.comp.rebarTotalKg, 1) + " kg — 点击联动查看分拆")
          : "滚轮缩放 · 拖拽平移 · 点击梁/柱/墙/板联动分拆";
      }
      if (nextId !== state.planHoverCompId) {
        state.planHoverCompId = nextId;
        drawBudgetFloorPlan();
      }
    };

    cv.onmouseleave = function () {
      cv.classList.remove("hovering");
      if (state.planHoverCompId != null) {
        state.planHoverCompId = null;
        drawBudgetFloorPlan();
      }
    };

    cv.onwheel = function (ev) {
      ev.preventDefault();
      var r = cv.getBoundingClientRect();
      var mx = ev.clientX - r.left - r.width / 2;
      var my = ev.clientY - r.top - r.height / 2;
      var oldSc = state.planCam.scale || 1;
      var factor = ev.deltaY < 0 ? 1.15 : (1 / 1.15);
      var newSc = Math.max(0.45, Math.min(6, oldSc * factor));
      var ratio = newSc / oldSc;
      state.planCam.panX = mx - (mx - (state.planCam.panX || 0)) * ratio;
      state.planCam.panY = my - (my - (state.planCam.panY || 0)) * ratio;
      state.planCam.scale = newSc;
      drawBudgetFloorPlan();
    };
  }

  /* =========================================================================
   * 三窗可拖拽分隔条控制器（水平 + 垂直自由调节窗口大小）
   * ========================================================================= */

  function renderBudgetBeamElevationSVG(comp) {
    if (!comp || !comp.elevLayoutModel || !comp.elevLayoutModel.spans || !comp.elevLayoutModel.spans.length) {
      return "";
    }
    var W = 820, H = 228;
    var padX = 32, topY = 44, beamH = 82, botY = topY + beamH;
    var model = comp.elevLayoutModel;
    var spans = model.spans;
    var sups = model.supports || [];

    var totalLenMm = 0;
    sups.forEach(function (s) { totalLenMm += Math.max(200, (s && s.hc) || 300); });
    spans.forEach(function (sp) { totalLenMm += sp.lnMm; });
    if (totalLenMm <= 0) { return ""; }

    var scale = (W - 2 * padX) / totalLenMm;
    var parts = [];
    parts.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="6" fill="var(--rt-svg-bg, #f8fafc)" stroke="var(--rt-border, #cbd5e1)" stroke-width="1"/>');

    var supX = [], spanX = [];
    var curX = padX;
    for (var i = 0; i < spans.length; i++) {
      var sw = Math.max(200, (sups[i] && sups[i].hc) || 300) * scale;
      supX.push({ x1: curX, x2: curX + sw, w: sw, hc: (sups[i] && sups[i].hc) || 0 });
      curX += sw;
      var lw = spans[i].lnMm * scale;
      spanX.push({ x1: curX, x2: curX + lw, w: lw, ln: spans[i].lnMm });
      curX += lw;
    }
    var lastSup = sups[spans.length] || {};
    var lastSw = Math.max(200, lastSup.hc || 300) * scale;
    supX.push({ x1: curX, x2: curX + lastSw, w: lastSw, hc: lastSup.hc || 0 });

    // 1. 梁轮廓与支座柱
    parts.push('<rect x="' + supX[0].x1.toFixed(1) + '" y="' + topY + '" width="' + (supX[supX.length - 1].x2 - supX[0].x1).toFixed(1) + '" height="' + beamH + '" fill="rgba(148,163,184,0.12)" stroke="#64748b" stroke-width="1.2"/>');
    supX.forEach(function (sx, idx) {
      if (sx.hc > 0) {
        parts.push('<rect x="' + sx.x1.toFixed(1) + '" y="' + (topY - 16) + '" width="' + sx.w.toFixed(1) + '" height="' + (beamH + 46) + '" fill="rgba(100,116,139,0.20)" stroke="#475569" stroke-width="1"/>');
        parts.push('<text class="bgt-svg-halo" x="' + (sx.x1 + sx.w / 2).toFixed(1) + '" y="' + (botY + 46) + '" font-size="10" text-anchor="middle" fill="#64748b">支座' + (idx + 1) + '(' + sx.hc + ')</text>');
      }
    });

    // 2. 各跨加密区阴影与净跨标注
    spanX.forEach(function (sp, idx) {
      var lnePx = Math.min(sp.w * 0.4, (Math.max(1.5 * spans[idx].hMm, 500)) * scale);
      parts.push('<rect x="' + sp.x1.toFixed(1) + '" y="' + topY + '" width="' + lnePx.toFixed(1) + '" height="' + beamH + '" fill="rgba(245,158,11,0.12)"/>');
      parts.push('<rect x="' + (sp.x2 - lnePx).toFixed(1) + '" y="' + topY + '" width="' + lnePx.toFixed(1) + '" height="' + beamH + '" fill="rgba(245,158,11,0.12)"/>');
      parts.push('<text class="bgt-svg-halo" x="' + (sp.x1 + sp.w / 2).toFixed(1) + '" y="' + (botY + 20) + '" font-size="10.5" text-anchor="middle" fill="#334155">ln=' + sp.ln + 'mm</text>');
    });

    // 3. 纵筋分组去重防重叠（特别是同跨多排/双规格底筋）
    var botBySpan = {};
    var otherBars = [];
    (model.bars || []).forEach(function (b) {
      if (b.role === "bot_span") {
        var sk = String(b.spanIdx);
        if (!botBySpan[sk]) { botBySpan[sk] = []; }
        botBySpan[sk].push(b);
      } else {
        otherBars.push(b);
      }
    });

    otherBars.forEach(function (b) {
      if (b.role === "top_through") {
        var xA = supX[b.sA].x1 + 3, xB = supX[b.sB + 1].x2 - 3;
        var yT = topY + 10;
        var dPath = (b.bendL ? ("M" + xA.toFixed(1) + "," + (yT + 16) + " L" + xA.toFixed(1) + "," + yT) : ("M" + xA.toFixed(1) + "," + yT))
          + " L" + xB.toFixed(1) + "," + yT
          + (b.bendR ? (" L" + xB.toFixed(1) + "," + (yT + 16)) : "");
        parts.push('<path d="' + dPath + '" fill="none" stroke="#2563eb" stroke-width="2.2"/>');
        parts.push('<text class="bgt-svg-halo" x="' + ((xA + xB) / 2).toFixed(1) + '" y="' + (topY - 10) + '" font-size="10.5" font-weight="600" text-anchor="middle" fill="#2563eb">通长 ' + esc(b.label) + '</text>');
      } else if (b.role === "end_neg") {
        var sp = spanX[b.spanIdx];
        if (!sp) { return; }
        var row = Number(b.row || 0);
        var yN = topY + 24 + row * 15;
        if (b.side === "L") {
          var xEnd = sp.x1 + sp.w * b.extRatio;
          parts.push('<path d="M' + (supX[0].x1 + 6).toFixed(1) + ',' + (yN + 11) + ' L' + (supX[0].x1 + 6).toFixed(1) + ',' + yN + ' L' + xEnd.toFixed(1) + ',' + yN + '" fill="none" stroke="#dc2626" stroke-width="1.8"/>');
          parts.push('<text class="bgt-svg-halo" x="' + (xEnd + 4).toFixed(1) + '" y="' + (yN + 3.5).toFixed(1) + '" font-size="9.5" fill="#dc2626">ln/' + Math.round(1 / b.extRatio) + ' ' + esc(b.label) + '</text>');
        } else {
          var xStart = sp.x2 - sp.w * b.extRatio;
          parts.push('<path d="M' + xStart.toFixed(1) + ',' + yN + ' L' + (supX[supX.length - 1].x2 - 6).toFixed(1) + ',' + yN + ' L' + (supX[supX.length - 1].x2 - 6).toFixed(1) + ',' + (yN + 11) + '" fill="none" stroke="#dc2626" stroke-width="1.8"/>');
          parts.push('<text class="bgt-svg-halo" x="' + (xStart - 4).toFixed(1) + '" y="' + (yN + 3.5).toFixed(1) + '" font-size="9.5" text-anchor="end" fill="#dc2626">' + esc(b.label) + ' ln/' + Math.round(1 / b.extRatio) + '</text>');
        }
      } else if (b.role === "mid_neg") {
        var sx = supX[b.supIdx];
        var spL = spanX[b.supIdx - 1], spR = spanX[b.supIdx];
        if (!sx || !spL || !spR) { return; }
        var extPx = Math.max(spL.w, spR.w) * b.extRatio;
        var rowM = Number(b.row || 0);
        var yM = topY + 24 + rowM * 15;
        parts.push('<line x1="' + (sx.x1 - extPx).toFixed(1) + '" y1="' + yM + '" x2="' + (sx.x2 + extPx).toFixed(1) + '" y2="' + yM + '" stroke="#dc2626" stroke-width="1.8"/>');
        // 标注置于负筋下方并带微描边，彻底避开上方蓝色通长筋与柱边线
        parts.push('<text class="bgt-svg-halo" x="' + (sx.x1 + sx.w / 2).toFixed(1) + '" y="' + (yM + 11).toFixed(1) + '" font-size="9.5" text-anchor="middle" fill="#dc2626">' + esc(b.label) + ' (ln/' + Math.round(1 / b.extRatio) + ')</text>');
      }
    });

    // 同跨底筋：多排/双规格分线绘制并合并为单行清晰标注，杜绝文字叠压
    Object.keys(botBySpan).forEach(function (sk) {
      var list = botBySpan[sk];
      var spB = spanX[Number(sk)];
      if (!spB || !list.length) { return; }
      var labels = [];
      list.forEach(function (b, idx) {
        var yB = botY - 9 - idx * 7;
        parts.push('<line x1="' + (spB.x1 - 7).toFixed(1) + '" y1="' + yB + '" x2="' + (spB.x2 + 7).toFixed(1) + '" y2="' + yB + '" stroke="#059669" stroke-width="2"/>');
        if (b.label) { labels.push(b.label); }
      });
      var topBotY = botY - 9 - (list.length - 1) * 7;
      parts.push('<text class="bgt-svg-halo" x="' + (spB.x1 + spB.w / 2).toFixed(1) + '" y="' + (topBotY - 6).toFixed(1) + '" font-size="10" font-weight="600" text-anchor="middle" fill="#059669">底筋 ' + esc(labels.join(" + ")) + '</text>');
    });

    // 底部图例留足边距，避免与工具栏或视口边缘重叠
    parts.push('<text x="' + padX + '" y="' + (H - 12) + '" font-size="9.5" fill="#64748b">图例：蓝色=上部通长筋 · 红色=支座负筋截断(ln/3,ln/4) · 绿色=跨内底筋 · 橙色底纹=箍筋加密区</text>');

    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" data-base-vb="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' + parts.join("") + '</svg>';
  }


  function renderBudgetSlabLayoutSVG(comp) {
    if (!comp || !comp.slabLayoutModel) { return ""; }
    var m = comp.slabLayoutModel;
    var W = 820, H = 264;
    var parts = [];
    parts.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="6" fill="var(--rt-svg-bg, #f8fafc)" stroke="var(--rt-border, #cbd5e1)" stroke-width="1"/>');

    // 按真实长宽比居中绘制板块（四周留足负筋伸出与文字空间）
    var maxW = 360, maxH = 136;
    var ratio = Math.max(0.35, Math.min(2.6, m.lxMm / Math.max(1, m.lyMm)));
    var rectW, rectH;
    if (maxW / maxH > ratio) {
      rectH = maxH;
      rectW = Math.max(130, Math.round(rectH * ratio));
    } else {
      rectW = maxW;
      rectH = Math.max(84, Math.round(rectW / ratio));
    }
    var x0 = Math.round((W - rectW) / 2);
    var y0 = Math.round((H - 22 - rectH) / 2) + 6;
    var x1 = x0 + rectW, y1 = y0 + rectH;
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;

    // 四周支座梁底纹
    var bw = 10;
    parts.push('<rect x="' + (x0 - bw) + '" y="' + (y0 - bw) + '" width="' + (rectW + 2 * bw) + '" height="' + (rectH + 2 * bw) + '" fill="rgba(100,116,139,0.14)" stroke="#64748b" stroke-width="1"/>');
    // 楼板净区
    parts.push('<rect x="' + x0 + '" y="' + y0 + '" width="' + rectW + '" height="' + rectH + '" fill="rgba(59,130,246,0.06)" stroke="#475569" stroke-width="1.4"/>');

    // 板底双向正筋（绿色）
    parts.push('<line x1="' + (x0 + 10) + '" y1="' + (cy + 14) + '" x2="' + (x1 - 10) + '" y2="' + (cy + 14) + '" stroke="#059669" stroke-width="2.2"/>');
    parts.push('<line x1="' + (cx - 18) + '" y1="' + (y0 + 10) + '" x2="' + (cx - 18) + '" y2="' + (y1 - 10) + '" stroke="#059669" stroke-width="2.2"/>');
    parts.push('<text class="bgt-svg-halo" x="' + cx + '" y="' + (cy + 29) + '" font-size="10.5" font-weight="600" text-anchor="middle" fill="#059669">底筋X: ' + esc(m.botX) + ' (lnx=' + m.lnxMm + 'mm)</text>');
    parts.push('<text class="bgt-svg-halo" x="' + (cx - 24) + '" y="' + (cy - 4) + '" font-size="10.5" font-weight="600" text-anchor="end" fill="#059669">底筋Y: ' + esc(m.botY) + '</text>');

    // 四边支座负筋（实线红=本板计重，虚线橙=公共支座已归邻板去重）
    var edges = m.edges || {};
    var extPxX = Math.min(rectW * 0.30, 74);
    var extPxY = Math.min(rectH * 0.32, 42);

    function drawNegEdge(eg, side) {
      if (!eg) { return; }
      var col = eg.isOwner ? "#dc2626" : "#d97706";
      var dash = eg.isOwner ? "" : ' stroke-dasharray="5,3"';
      var tag = eg.isShared
        ? (eg.isOwner ? ("跨梁公共·计入本板") : ("已归 " + eg.ownerCode + " 去重"))
        : "外边梁";
      var extTxt = eg.isShared ? (eg.ext1Mm + "+" + eg.ext2Mm) : ("锚" + (eg.aEdgeMm || 0) + "+伸" + eg.ext1Mm);

      if (side === "L") {
        var lxA = eg.isShared ? (x0 - 38) : (x0 - bw + 3);
        var lxB = x0 + extPxX;
        var ly = y0 + rectH * 0.34;
        parts.push('<path d="M' + lxA + ',' + (ly + 7) + ' L' + lxA + ',' + ly + ' L' + lxB + ',' + ly + ' L' + lxB + ',' + (ly + 7) + '" fill="none" stroke="' + col + '" stroke-width="2.2"' + dash + '/>');
        parts.push('<text class="bgt-svg-halo" x="' + (lxA - 8) + '" y="' + (ly - 4) + '" font-size="10" font-weight="600" text-anchor="end" fill="' + col + '">左支座 ' + esc(eg.specText) + '</text>');
        parts.push('<text class="bgt-svg-halo" x="' + (lxA - 8) + '" y="' + (ly + 10) + '" font-size="9" text-anchor="end" fill="' + col + '">' + esc(extTxt + " · " + tag) + '</text>');
      } else if (side === "R") {
        var rxA = x1 - extPxX;
        var rxB = eg.isShared ? (x1 + 38) : (x1 + bw - 3);
        var ry = y0 + rectH * 0.34;
        parts.push('<path d="M' + rxA + ',' + (ry + 7) + ' L' + rxA + ',' + ry + ' L' + rxB + ',' + ry + ' L' + rxB + ',' + (ry + 7) + '" fill="none" stroke="' + col + '" stroke-width="2.2"' + dash + '/>');
        parts.push('<text class="bgt-svg-halo" x="' + (rxB + 8) + '" y="' + (ry - 4) + '" font-size="10" font-weight="600" text-anchor="start" fill="' + col + '">右支座 ' + esc(eg.specText) + '</text>');
        parts.push('<text class="bgt-svg-halo" x="' + (rxB + 8) + '" y="' + (ry + 10) + '" font-size="9" text-anchor="start" fill="' + col + '">' + esc(extTxt + " · " + tag) + '</text>');
      } else if (side === "T") {
        var tx = cx + 24;
        var tyA = eg.isShared ? (y0 - 26) : (y0 - bw + 3);
        var tyB = y0 + extPxY;
        parts.push('<path d="M' + (tx + 7) + ',' + tyA + ' L' + tx + ',' + tyA + ' L' + tx + ',' + tyB + ' L' + (tx + 7) + ',' + tyB + '" fill="none" stroke="' + col + '" stroke-width="2.2"' + dash + '/>');
        parts.push('<text class="bgt-svg-halo" x="' + (tx + 12) + '" y="' + (y0 - 17) + '" font-size="10" font-weight="600" text-anchor="start" fill="' + col + '">上支座 ' + esc(eg.specText) + ' (' + esc(extTxt + " · " + tag) + ')</text>');
      } else if (side === "B") {
        var bx = cx + 24;
        var byA = y1 - extPxY;
        var byB = eg.isShared ? (y1 + 26) : (y1 + bw - 3);
        parts.push('<path d="M' + (bx + 7) + ',' + byA + ' L' + bx + ',' + byA + ' L' + bx + ',' + byB + ' L' + (bx + 7) + ',' + byB + '" fill="none" stroke="' + col + '" stroke-width="2.2"' + dash + '/>');
        parts.push('<text class="bgt-svg-halo" x="' + (bx + 12) + '" y="' + (y1 + 24) + '" font-size="10" font-weight="600" text-anchor="start" fill="' + col + '">下支座 ' + esc(eg.specText) + ' (' + esc(extTxt + " · " + tag) + ')</text>');
      }
    }
    ["L", "R", "T", "B"].forEach(function (k) { drawNegEdge(edges[k], k); });

    parts.push('<text x="20" y="20" font-size="10.5" font-weight="600" fill="#334155">' + esc(comp.storyLabel + " · " + comp.code) + ' 板底双向正筋与四边支座负筋排布图 (h=' + m.tMm + 'mm, ' + m.lxMm + '×' + m.lyMm + 'mm)</text>');
    parts.push('<text x="20" y="' + (H - 10) + '" font-size="9.5" fill="#64748b">图例：绿线=板底X/Y正筋 · 实线红=本板计重支座负筋 · 虚线橙=公共支座负筋(已归入邻板去重，不重复计重)</text>');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" data-base-vb="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' + parts.join("") + '</svg>';
  }

  function renderBudgetColumnLayoutSVG(comp) {
    if (!comp || !comp.colLayoutModel) { return ""; }
    var m = comp.colLayoutModel;
    var W = 820, H = 276;
    var parts = [];
    var selBar = (state.selectedBarNo != null)
      ? (comp.bars || []).find(function (b) { return b.barNo === state.selectedBarNo; })
      : null;
    var activeZone = (selBar && selBar.colZone) ? selBar.colZone : null;

    parts.push('<rect x="0.5" y="0.5" width="' + (W - 1) + '" height="' + (H - 1) + '" rx="6" fill="var(--rt-svg-bg, #f8fafc)" stroke="var(--rt-border, #cbd5e1)" stroke-width="1"/>');
    // 中间竖向分割线
    parts.push('<line x1="422" y1="16" x2="422" y2="' + (H - 22) + '" stroke="var(--rt-border, #cbd5e1)" stroke-width="1" stroke-dasharray="4,3"/>');

    /* ========== 左半区：真实柱立面钢筋与加密区分段大样 ========== */
    var colX = 112, colW = 68;
    var topY = 42, botY = m.hasDowels ? 202 : 226;
    var totalPx = botY - topY;
    var scaleY = totalPx / Math.max(1000, m.HstoryMm);
    var corePx = Math.min(totalPx * 0.28, Math.max(m.hCore > 0 ? 18 : 0, m.hCore * scaleY));
    var netTopY = topY + corePx;
    var netPx = botY - netTopY;

    // 梁柱节点区（顶部相交梁轮廓）
    if (m.hCore > 0) {
      var isCoreFoc = (activeZone === "core_zone");
      var bmLeft = (m.isTop && (m.topRole === "corner" || m.topRole === "edge_x")) ? colX : (colX - 66);
      var bmRight = colX + colW + 68;
      parts.push('<rect x="' + bmLeft + '" y="' + topY + '" width="' + (bmRight - bmLeft) + '" height="' + corePx.toFixed(1) + '" fill="rgba(100,116,139,0.16)" stroke="#64748b" stroke-width="1"/>');
      parts.push('<rect x="' + colX + '" y="' + topY + '" width="' + colW + '" height="' + corePx.toFixed(1) + '" fill="' + (isCoreFoc ? 'rgba(234,88,12,0.34)' : 'rgba(245,158,11,0.22)') + '"/>');
    }

    // 柱净高混凝土轮廓
    parts.push('<rect x="' + colX + '" y="' + topY + '" width="' + colW + '" height="' + totalPx + '" fill="rgba(148,163,184,0.10)" stroke="#475569" stroke-width="1.4"/>');

    // 加密区阴影（底加密 / 顶加密）
    if (m.fullEnc) {
      parts.push('<rect x="' + colX + '" y="' + netTopY.toFixed(1) + '" width="' + colW + '" height="' + netPx.toFixed(1) + '" fill="' + (activeZone === "enc_bot" ? 'rgba(234,88,12,0.30)' : 'rgba(245,158,11,0.16)') + '"/>');
    } else {
      var encBotPx = Math.min(netPx * 0.42, Math.max(22, (m.hnb / Math.max(1, m.HnMm)) * netPx));
      var encTopPx = Math.min(netPx * 0.38, Math.max(20, (m.hnt / Math.max(1, m.HnMm)) * netPx));
      parts.push('<rect x="' + colX + '" y="' + (botY - encBotPx).toFixed(1) + '" width="' + colW + '" height="' + encBotPx.toFixed(1) + '" fill="' + (activeZone === "enc_bot" ? 'rgba(234,88,12,0.34)' : 'rgba(245,158,11,0.18)') + '"/>');
      parts.push('<rect x="' + colX + '" y="' + netTopY.toFixed(1) + '" width="' + colW + '" height="' + encTopPx.toFixed(1) + '" fill="' + (activeZone === "enc_top" ? 'rgba(234,88,12,0.34)' : 'rgba(245,158,11,0.18)') + '"/>');
      // 柱身横箍示意短线
      for (var gy = botY - 5; gy > botY - encBotPx + 2; gy -= 6) {
        parts.push('<line x1="' + (colX + 4) + '" y1="' + gy.toFixed(1) + '" x2="' + (colX + colW - 4) + '" y2="' + gy.toFixed(1) + '" stroke="#2563eb" stroke-width="0.9" opacity="0.65"/>');
      }
      for (var gy2 = netTopY + 5; gy2 < netTopY + encTopPx - 2; gy2 += 6) {
        parts.push('<line x1="' + (colX + 4) + '" y1="' + gy2.toFixed(1) + '" x2="' + (colX + colW - 4) + '" y2="' + gy2.toFixed(1) + '" stroke="#2563eb" stroke-width="0.9" opacity="0.65"/>');
      }
      for (var gy3 = netTopY + encTopPx + 10; gy3 < botY - encBotPx - 6; gy3 += 13) {
        parts.push('<line x1="' + (colX + 4) + '" y1="' + gy3.toFixed(1) + '" x2="' + (colX + colW - 4) + '" y2="' + gy3.toFixed(1) + '" stroke="#64748b" stroke-width="0.8" opacity="0.5"/>');
      }
    }

    // 底部基础或下层楼板
    if (m.hasDowels) {
      var fndH = 38;
      parts.push('<rect x="' + (colX - 46) + '" y="' + botY + '" width="' + (colW + 92) + '" height="' + fndH + '" fill="rgba(100,116,139,0.20)" stroke="#475569" stroke-width="1.2"/>');
      parts.push('<text class="bgt-svg-halo" x="' + (colX - 42) + '" y="' + (botY + 23) + '" font-size="9" fill="#475569">基础 hf=' + m.fndThickMm + '</text>');
      // 基础插筋第1/2批弯脚与错开示意
      var dCol = (activeZone === "dowel") ? "#ea580c" : "#dc2626";
      var dW = (activeZone === "dowel") ? 2.8 : 2.0;
      var ySp1 = botY - Math.min(netPx * 0.34, Math.max(24, (m.hnc / Math.max(1, m.HnMm)) * netPx));
      var ySp2 = Math.max(netTopY + 12, ySp1 - 24);
      parts.push('<path d="M' + (colX - 6) + ',' + (botY + fndH - 6) + ' L' + (colX + 10) + ',' + (botY + fndH - 6) + ' L' + (colX + 10) + ',' + ySp1.toFixed(1) + '" fill="none" stroke="' + dCol + '" stroke-width="' + dW + '"/>');
      parts.push('<path d="M' + (colX + colW + 6) + ',' + (botY + fndH - 6) + ' L' + (colX + colW - 10) + ',' + (botY + fndH - 6) + ' L' + (colX + colW - 10) + ',' + ySp2.toFixed(1) + '" fill="none" stroke="' + dCol + '" stroke-width="' + dW + '"/>');
      // 接头节点圆点
      parts.push('<circle cx="' + (colX + 10) + '" cy="' + ySp1.toFixed(1) + '" r="3.2" fill="#0f172a" stroke="#ffffff" stroke-width="1"/>');
      parts.push('<circle cx="' + (colX + colW - 10) + '" cy="' + ySp2.toFixed(1) + '" r="3.2" fill="#0f172a" stroke="#ffffff" stroke-width="1"/>');
      parts.push('<text class="bgt-svg-halo" x="' + (colX - 8) + '" y="' + (ySp1 + 3).toFixed(1) + '" font-size="8.8" text-anchor="end" fill="' + dCol + '">第1批 Hn/3=' + m.hnc + '</text>');
      parts.push('<text class="bgt-svg-halo" x="' + (colX - 8) + '" y="' + (ySp2 + 3).toFixed(1) + '" font-size="8.8" text-anchor="end" fill="' + dCol + '">第2批 +' + m.staggerMm + '</text>');
    } else {
      parts.push('<line x1="' + (colX - 42) + '" y1="' + botY + '" x2="' + (colX + colW + 42) + '" y2="' + botY + '" stroke="#475569" stroke-width="1.6"/>');
      parts.push('<text class="bgt-svg-halo" x="' + (colX - 8) + '" y="' + (botY + 12) + '" font-size="9" text-anchor="end" fill="#64748b">本层楼面</text>');
      if (!m.isFirst) {
        var yMidSp1 = botY - Math.min(netPx * 0.30, 30);
        var yMidSp2 = Math.max(netTopY + 14, yMidSp1 - 22);
        parts.push('<circle cx="' + (colX + 10) + '" cy="' + yMidSp1.toFixed(1) + '" r="3.2" fill="#0f172a" stroke="#ffffff" stroke-width="1"/>');
        parts.push('<circle cx="' + (colX + colW - 10) + '" cy="' + yMidSp2.toFixed(1) + '" r="3.2" fill="#0f172a" stroke="#ffffff" stroke-width="1"/>');
        parts.push('<text class="bgt-svg-halo" x="' + (colX - 8) + '" y="' + (yMidSp1 + 3).toFixed(1) + '" font-size="8.8" text-anchor="end" fill="#dc2626">错开接头(' + esc(m.spliceLabel) + ')</text>');
      }
    }

    // 柱身主纵筋线（顶层按边/角/中柱分别画锚固弯折，中间层伸入上层非连接区）
    var yBarBot = m.hasDowels ? (botY - Math.min(netPx * 0.34, Math.max(24, (m.hnc / Math.max(1, m.HnMm)) * netPx))) : botY;
    var isOutTop = m.isTop && (m.topRole === "corner" || m.topRole === "edge_x" || m.topRole === "edge_y");
    if (m.isTop) {
      if (isOutTop) {
        parts.push('<path d="M' + (colX + 10) + ',' + yBarBot.toFixed(1) + ' L' + (colX + 10) + ',' + (topY + 5) + ' L' + (colX + colW + 58) + ',' + (topY + 5) + '" fill="none" stroke="#dc2626" stroke-width="' + (activeZone === "top_outer" ? 3 : 2.1) + '"/>');
        parts.push('<text class="bgt-svg-halo" x="' + (colX + colW + 60) + '" y="' + (topY + 9) + '" font-size="9" font-weight="600" fill="#dc2626">外侧 1.5labE=' + m.outerAncMm + '</text>');
      } else {
        parts.push('<path d="M' + (colX + 10) + ',' + yBarBot.toFixed(1) + ' L' + (colX + 10) + ',' + (topY + 6) + (m.needInnerBend ? (' L' + (colX + 28) + ',' + (topY + 6)) : '') + '" fill="none" stroke="#2563eb" stroke-width="2.1"/>');
      }
      parts.push('<path d="M' + (colX + colW - 10) + ',' + (m.hasDowels ? Math.max(netTopY + 12, yBarBot - 24) : botY).toFixed(1) + ' L' + (colX + colW - 10) + ',' + (topY + 9) + (m.needInnerBend ? (' L' + (colX + colW - 28) + ',' + (topY + 9)) : '') + '" fill="none" stroke="#2563eb" stroke-width="' + (activeZone === "top_inner" ? 3 : 2.1) + '"/>');
      parts.push('<text class="bgt-svg-halo" x="' + (colX + colW / 2) + '" y="' + (topY - 6) + '" font-size="9" text-anchor="middle" fill="#2563eb">' + (m.needInnerBend ? ('内侧弯折12d=' + (12 * m.dCor)) : '内侧直锚至柱顶') + '</text>');
    } else {
      // 中间层向上伸出至上层非连接区
      parts.push('<line x1="' + (colX + 10) + '" y1="' + yBarBot.toFixed(1) + '" x2="' + (colX + 10) + '" y2="' + (topY - 12) + '" stroke="#dc2626" stroke-width="2.1"/>');
      parts.push('<line x1="' + (colX + colW - 10) + '" y1="' + (m.hasDowels ? Math.max(netTopY + 12, yBarBot - 24) : botY).toFixed(1) + '" x2="' + (colX + colW - 10) + '" y2="' + (topY - 12) + '" stroke="#dc2626" stroke-width="2.1"/>');
      if (m.deltaB > 5 || m.deltaH > 5) {
        parts.push('<text class="bgt-svg-halo" x="' + (colX + colW / 2) + '" y="' + (topY - 15) + '" font-size="9" text-anchor="middle" fill="#d97706">上层收进 Δ=' + Math.max(m.deltaB, m.deltaH) + 'mm</text>');
      }
    }

    // 右侧四分区尺寸与道数标注链（白盒核对）
    var dimX = colX + colW + 80;
    if (m.hCore > 0) {
      parts.push('<text class="bgt-svg-halo" x="' + dimX + '" y="' + (topY + corePx / 2 + 3).toFixed(1) + '" font-size="9.2" fill="#b45309">核心区 hb=' + m.hCore + ' (' + m.nCore + '道)</text>');
    }
    if (m.fullEnc) {
      parts.push('<text class="bgt-svg-halo" x="' + dimX + '" y="' + (netTopY + netPx / 2 + 3).toFixed(1) + '" font-size="9.5" font-weight="600" fill="#d97706">' + (m.isShortCol ? '短柱全高加密' : '全高加密') + ' Hn=' + m.HnMm + ' (' + m.nBot + '道)</text>');
    } else {
      var eBotP = Math.min(netPx * 0.42, Math.max(22, (m.hnb / Math.max(1, m.HnMm)) * netPx));
      var eTopP = Math.min(netPx * 0.38, Math.max(20, (m.hnt / Math.max(1, m.HnMm)) * netPx));
      parts.push('<text class="bgt-svg-halo" x="' + dimX + '" y="' + (netTopY + eTopP / 2 + 3).toFixed(1) + '" font-size="9.2" fill="#d97706">顶加密 h_nt=' + m.hnt + ' (' + m.nTop + '道)</text>');
      parts.push('<text class="bgt-svg-halo" x="' + dimX + '" y="' + ((netTopY + eTopP + botY - eBotP) / 2 + 3).toFixed(1) + '" font-size="9.2" fill="#475569">非加密 h_mid=' + m.hMid + ' (' + m.nMid + '道)</text>');
      parts.push('<text class="bgt-svg-halo" x="' + dimX + '" y="' + (botY - eBotP / 2 + 3).toFixed(1) + '" font-size="9.2" fill="#d97706">底加密 h_nb=' + m.hnb + ' (' + m.nBot + '道)</text>');
    }
    parts.push('<text x="16" y="20" font-size="10.5" font-weight="600" fill="#334155">' + esc(m.storyLabel + " · " + m.code) + ' 立面纵筋与箍筋分区 (' + esc(m.posTag) + ' · H=' + m.HstoryMm + ')</text>');

    /* ========== 右半区：真实柱截面与双向复合箍详图 ========== */
    var secCx = 616, secCy = 138;
    parts.push('<text x="440" y="20" font-size="10.5" font-weight="600" fill="#334155">截面配筋与 ' + (m.isCirc ? '螺旋/圆箍' : (m.legsX + '×' + m.legsY + ' 复合箍')) + ' (' + esc(comp.dimText) + ', c=' + m.cMm + ')</text>');

    if (m.isCirc) {
      var rOut = 64, rIn = 54;
      parts.push('<circle cx="' + secCx + '" cy="' + secCy + '" r="' + rOut + '" fill="rgba(148,163,184,0.12)" stroke="#475569" stroke-width="1.4"/>');
      parts.push('<circle cx="' + secCx + '" cy="' + secCy + '" r="' + rIn + '" fill="none" stroke="#2563eb" stroke-width="2"/>');
      for (var ci = 0; ci < m.nTotal; ci++) {
        var ang = (2 * Math.PI * ci) / m.nTotal;
        parts.push('<circle cx="' + (secCx + (rIn - 4) * Math.cos(ang)).toFixed(1) + '" cy="' + (secCy + (rIn - 4) * Math.sin(ang)).toFixed(1) + '" r="3.6" fill="#dc2626"/>');
      }
      parts.push('<text class="bgt-svg-halo" x="' + secCx + '" y="' + (secCy + rOut + 18) + '" font-size="9.5" text-anchor="middle" fill="#334155">D=' + m.bxMm + 'mm · ' + m.nTotal + m.tagBar + m.dCor + ' · ' + esc(m.stirRaw) + '</text>');
    } else {
      var maxBox = 128;
      var ar = Math.max(0.45, Math.min(2.2, m.bxMm / Math.max(1, m.hyMm)));
      var sw = ar >= 1 ? maxBox : Math.max(66, Math.round(maxBox * ar));
      var sh = ar >= 1 ? Math.max(66, Math.round(maxBox / ar)) : maxBox;
      var sx0 = Math.round(secCx - sw / 2), sy0 = Math.round(secCy - sh / 2);
      var padC = 11;
      var ix0 = sx0 + padC, iy0 = sy0 + padC, iw = sw - 2 * padC, ih = sh - 2 * padC;

      // 混凝土截面外框
      parts.push('<rect x="' + sx0 + '" y="' + sy0 + '" width="' + sw + '" height="' + sh + '" fill="rgba(148,163,184,0.12)" stroke="#475569" stroke-width="1.4"/>');
      // 蓝色外封闭大箍
      parts.push('<rect x="' + ix0 + '" y="' + iy0 + '" width="' + iw + '" height="' + ih + '" rx="4" fill="none" stroke="#2563eb" stroke-width="2.2"/>');

      // 纵筋网格坐标
      var xs = [], ys = [];
      for (var xi = 0; xi < m.nx; xi++) { xs.push(ix0 + 5 + (iw - 10) * (xi / Math.max(1, m.nx - 1))); }
      for (var yi = 0; yi < m.ny; yi++) { ys.push(iy0 + 5 + (ih - 10) * (yi / Math.max(1, m.ny - 1))); }

      // 绿色 X向内箍 / 拉筋（竖向箍筋肢，垂直于B边）
      var xCol = (activeZone === "inner_x") ? "#047857" : "#059669";
      var xW = (activeZone === "inner_x") ? 2.6 : 1.6;
      if (m.legsX === 3 && xs.length >= 3) {
        var mxX = xs[Math.floor(xs.length / 2)];
        parts.push('<line x1="' + mxX.toFixed(1) + '" y1="' + iy0 + '" x2="' + mxX.toFixed(1) + '" y2="' + (iy0 + ih) + '" stroke="' + xCol + '" stroke-width="' + xW + '" stroke-dasharray="4,2"/>');
      } else if (m.legsX >= 4 && xs.length >= 4) {
        var xL = xs[1] - 4, xR = xs[xs.length - 2] + 4;
        parts.push('<rect x="' + xL.toFixed(1) + '" y="' + iy0 + '" width="' + (xR - xL).toFixed(1) + '" height="' + ih + '" rx="3" fill="none" stroke="' + xCol + '" stroke-width="' + xW + '"/>');
        if (m.legsX % 2 === 1 && xs.length >= 5) {
          var mxX2 = xs[Math.floor(xs.length / 2)];
          parts.push('<line x1="' + mxX2.toFixed(1) + '" y1="' + iy0 + '" x2="' + mxX2.toFixed(1) + '" y2="' + (iy0 + ih) + '" stroke="' + xCol + '" stroke-width="' + xW + '" stroke-dasharray="4,2"/>');
        }
      }

      // 青色 Y向内箍 / 拉筋（水平箍筋肢，垂直于H边）
      var yCol = (activeZone === "inner_y") ? "#0f766e" : "#0d9488";
      var yW = (activeZone === "inner_y") ? 2.6 : 1.6;
      if (m.legsY === 3 && ys.length >= 3) {
        var myY = ys[Math.floor(ys.length / 2)];
        parts.push('<line x1="' + ix0 + '" y1="' + myY.toFixed(1) + '" x2="' + (ix0 + iw) + '" y2="' + myY.toFixed(1) + '" stroke="' + yCol + '" stroke-width="' + yW + '" stroke-dasharray="4,2"/>');
      } else if (m.legsY >= 4 && ys.length >= 4) {
        var yT = ys[1] - 4, yB = ys[ys.length - 2] + 4;
        parts.push('<rect x="' + ix0 + '" y="' + yT.toFixed(1) + '" width="' + iw + '" height="' + (yB - yT).toFixed(1) + '" rx="3" fill="none" stroke="' + yCol + '" stroke-width="' + yW + '"/>');
        if (m.legsY % 2 === 1 && ys.length >= 5) {
          var myY2 = ys[Math.floor(ys.length / 2)];
          parts.push('<line x1="' + ix0 + '" y1="' + myY2.toFixed(1) + '" x2="' + (ix0 + iw) + '" y2="' + myY2.toFixed(1) + '" stroke="' + yCol + '" stroke-width="' + yW + '" stroke-dasharray="4,2"/>');
        }
      }

      // 绘制所有真实纵筋点（4角筋深红，中部筋橙红）
      for (var r = 0; r < m.ny; r++) {
        for (var c = 0; c < m.nx; c++) {
          if (r > 0 && r < m.ny - 1 && c > 0 && c < m.nx - 1) { continue; }
          var isCor = (r === 0 || r === m.ny - 1) && (c === 0 || c === m.nx - 1);
          parts.push('<circle cx="' + xs[c].toFixed(1) + '" cy="' + ys[r].toFixed(1) + '" r="' + (isCor ? 4.0 : 3.2) + '" fill="' + (isCor ? '#dc2626' : '#ea580c') + '"/>');
        }
      }

      // 截面尺寸与平法配筋标注
      parts.push('<text class="bgt-svg-halo" x="' + secCx + '" y="' + (sy0 - 10) + '" font-size="9.5" font-weight="600" text-anchor="middle" fill="#334155">B=' + m.bxMm + 'mm' + (m.nx > 2 ? (' (B边 ' + (2 * (m.nx - 2)) + m.tagBar + m.dSide + ')') : '') + '</text>');
      parts.push('<text class="bgt-svg-halo" x="' + (sx0 + sw + 10) + '" y="' + (secCy + 3) + '" font-size="9.5" font-weight="600" text-anchor="start" fill="#334155">H=' + m.hyMm + 'mm</text>');
      if (m.ny > 2) {
        parts.push('<text class="bgt-svg-halo" x="' + (sx0 + sw + 10) + '" y="' + (secCy + 17) + '" font-size="9" text-anchor="start" fill="#ea580c">H边 ' + (2 * (m.ny - 2)) + m.tagBar + m.dSide + '</text>');
      }
      parts.push('<text class="bgt-svg-halo" x="' + (sx0 - 10) + '" y="' + (sy0 + 16) + '" font-size="9.2" font-weight="600" text-anchor="end" fill="#dc2626">角筋 4' + m.tagBar + m.dCor + '</text>');
      parts.push('<text class="bgt-svg-halo" x="' + secCx + '" y="' + (sy0 + sh + 18) + '" font-size="9.5" text-anchor="middle" fill="#2563eb">箍筋 ' + esc(m.stirRaw) + ' · ' + m.legsX + '×' + m.legsY + '肢 · 共' + m.nStirTotal + '道</text>');
    }

    parts.push('<text x="16" y="' + (H - 8) + '" font-size="9.2" fill="#64748b">图例：深红点=角筋 · 橙红点=B/H边中部筋 · 蓝框=外封闭大箍 · 绿/青=双向复合内箍/拉筋 · 橙底=抗震加密区与核心区</text>');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" data-base-vb="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' + parts.join("") + '</svg>';
  }

  function makeResponsiveSvg(svgStr) {
    if (!svgStr) { return ""; }
    return String(svgStr).replace(/<svg\b([^>]*)>/i, function (_m, attrs) {
      var vbMatch = attrs.match(/viewBox="([^"]+)"/i);
      var baseVb = vbMatch ? vbMatch[1].trim() : "0 0 760 175";
      var cleaned = attrs
        .replace(/\s+width="[^"]*"/gi, "")
        .replace(/\s+height="[^"]*"/gi, "")
        .replace(/\s+style="[^"]*"/gi, "")
        .replace(/\s+data-base-vb="[^"]*"/gi, "")
        .replace(/\s+preserveAspectRatio="[^"]*"/gi, "");
      if (!vbMatch) {
        cleaned += ' viewBox="' + baseVb + '"';
      }
      return '<svg' + cleaned + ' data-base-vb="' + baseVb + '" preserveAspectRatio="xMidYMid meet">';
    });
  }

  function getSvgBaseViewBox(svgEl) {
    if (!svgEl) { return [0, 0, 760, 175]; }
    var raw = svgEl.getAttribute("data-base-vb") || svgEl.getAttribute("viewBox") || "0 0 760 175";
    var nums = raw.trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums.every(isFinite) && nums[2] > 0 && nums[3] > 0) {
      return nums;
    }
    return [0, 0, 760, 175];
  }

  function applySvgTransform() {
    var inner = $("bgtSvgInner");
    var svg = inner && inner.querySelector("svg");
    if (!svg) { return; }
    var vb = getSvgBaseViewBox(svg);
    var sc = Math.max(0.5, Math.min(8, Number(state.svgCam.scale) || 1));
    var curW = vb[2] / sc;
    var curH = vb[3] / sc;
    var curX = vb[0] + (vb[2] - curW) / 2 - (Number(state.svgCam.panX) || 0);
    var curY = vb[1] + (vb[3] - curH) / 2 - (Number(state.svgCam.panY) || 0);
    // 直接修改矢量 viewBox 而非 CSS transform，保证任意倍率下线条与文字 100% 锐利不模糊
    svg.setAttribute("viewBox", curX.toFixed(2) + " " + curY.toFixed(2) + " " + curW.toFixed(2) + " " + curH.toFixed(2));
  }

  function bindSvgViewportInteractions() {
    var vp = $("bgtSvgViewport");
    var btnReset = $("bgtSvgResetBtn");
    if (btnReset) {
      btnReset.onclick = function () {
        state.svgCam = { scale: 1, panX: 0, panY: 0 };
        applySvgTransform();
      };
    }
    if (!vp) { return; }
    applySvgTransform();

    function getSvgUnitsPerPx() {
      var svg = vp.querySelector("svg");
      if (!svg) { return 1; }
      var vb = getSvgBaseViewBox(svg);
      var sc = Math.max(0.5, Math.min(8, Number(state.svgCam.scale) || 1));
      var curW = vb[2] / sc;
      var curH = vb[3] / sc;
      var r = vp.getBoundingClientRect();
      var w = Math.max(1, r.width - 24);
      var h = Math.max(1, r.height - 20);
      return Math.max(curW / w, curH / h);
    }

    var dragging = false, downX = 0, downY = 0, startX = 0, startY = 0, startUnits = 1;
    vp.onmousedown = function (ev) {
      if (ev.button !== 0 && ev.button !== 1) { return; }
      dragging = true;
      downX = ev.clientX;
      downY = ev.clientY;
      startX = state.svgCam.panX || 0;
      startY = state.svgCam.panY || 0;
      startUnits = getSvgUnitsPerPx();
      vp.classList.add("dragging");
      ev.preventDefault();
    };
    var onMove = function (ev) {
      if (!dragging) { return; }
      state.svgCam.panX = startX + (ev.clientX - downX) * startUnits;
      state.svgCam.panY = startY + (ev.clientY - downY) * startUnits;
      applySvgTransform();
    };
    var onUp = function () {
      if (!dragging) { return; }
      dragging = false;
      vp.classList.remove("dragging");
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    vp._bgtCleanup = function () {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    vp.onwheel = function (ev) {
      ev.preventDefault();
      var r = vp.getBoundingClientRect();
      var mxPx = ev.clientX - r.left - r.width / 2;
      var myPx = ev.clientY - r.top - r.height / 2;
      var unitsBefore = getSvgUnitsPerPx();
      var oldSc = Math.max(0.5, Math.min(8, Number(state.svgCam.scale) || 1));
      var factor = ev.deltaY < 0 ? 1.18 : (1 / 1.18);
      var newSc = Math.max(0.5, Math.min(8, oldSc * factor));
      var ratio = newSc / oldSc;
      // 保持鼠标指针所在的矢量坐标点不动
      var cursorSvgOffX = mxPx * unitsBefore;
      var cursorSvgOffY = myPx * unitsBefore;
      state.svgCam.panX = (state.svgCam.panX || 0) - cursorSvgOffX * (1 - 1 / ratio);
      state.svgCam.panY = (state.svgCam.panY || 0) - cursorSvgOffY * (1 - 1 / ratio);
      state.svgCam.scale = newSc;
      applySvgTransform();
    };
  }

  function bindSplitters() {
    var wrap = $("bgtDetailsWrap");
    var topRow = $("bgtTopRow");
    var splitV = $("bgtSplitV");
    var splitH = $("bgtSplitH");
    if (!wrap) { return; }

    if (splitV && topRow) {
      splitV.onmousedown = function (ev) {
        ev.preventDefault();
        splitV.classList.add("active");
        document.body.classList.add("bgt-resizing");
        var rowRect = topRow.getBoundingClientRect();
        var onMove = function (mv) {
          var pct = ((mv.clientX - rowRect.left) / Math.max(1, rowRect.width)) * 100;
          state.leftPct = Math.max(20, Math.min(80, Math.round(pct * 10) / 10));
          applySplitCssVars();
          drawBudgetFloorPlan();
        };
        var onUp = function () {
          splitV.classList.remove("active");
          document.body.classList.remove("bgt-resizing");
          saveSplitPrefs(state.leftPct, state.topPct);
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      };
    }

    if (splitH) {
      splitH.onmousedown = function (ev) {
        ev.preventDefault();
        splitH.classList.add("active");
        document.body.classList.add("bgt-resizing");
        var wrapRect = wrap.getBoundingClientRect();
        var onMove = function (mv) {
          var pct = ((mv.clientY - wrapRect.top) / Math.max(1, wrapRect.height)) * 100;
          state.topPct = Math.max(22, Math.min(78, Math.round(pct * 10) / 10));
          applySplitCssVars();
          drawBudgetFloorPlan();
        };
        var onUp = function () {
          splitH.classList.remove("active");
          document.body.classList.remove("bgt-resizing");
          saveSplitPrefs(state.leftPct, state.topPct);
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      };
    }
  }

  function renderStage() {
    var stage = $("budgetStage");
    if (!stage) { return; }
    // 清理上一次画布全局事件监听，防止内存泄漏
    var prevCv = $("bgtPlanCanvas");
    if (prevCv && prevCv._bgtCleanup) { prevCv._bgtCleanup(); }
    var prevVp = $("bgtSvgViewport");
    if (prevVp && prevVp._bgtCleanup) { prevVp._bgtCleanup(); }

    var RT = getRT();
    syncSplitLayoutClass();

    if (!state.takeoffRes) {
      stage.innerHTML = '<div class="bgt-empty-card">'
        + '<h2>📊 钢筋精细化算量与主体预算工作台</h2>'
        + '<p>当前工程尚未执行规范配筋设计，无法按 22G101 图集拆分平法钢筋与锚固长度。</p>'
        + '<div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap">'
        + '<button type="button" class="bgt-btn primary" id="bgtBtnRunFull">⚡ 一键运行全过程并生成预算</button>'
        + '</div></div>';
      var btnRun = $("bgtBtnRunFull");
      if (btnRun) {
        btnRun.onclick = function () {
          if (host && host.runFullProcess) { host.runFullProcess(); }
        };
      }
      return;
    }

    var ctx = (host && host.getContext && host.getContext()) || {};
    var staleHtml = (ctx.isDirty)
      ? '<div class="bgt-stale-bar"><span>⚠ 模型几何或荷载已修改，当前展示为上一轮设计配筋的预算快照。</span><button type="button" class="bgt-btn primary" id="bgtBtnStaleRun">⚡ 重新分析设计并刷新预算</button></div>'
      : '';

    var tot = state.takeoffRes.totals;
    var bud = state.takeoffRes.budget;
    var pCfg = bud.priceCfg;

    if (state.view === "details" || state.split3D) {
      var comps = getFilteredComponents();
      var allCompsDisp = getAllDisplayComponents();
      var comp = comps.find(function (c) { return c.compId === state.selectedCompId; }) || comps[0] || allCompsDisp[0];
      if (comp) { state.selectedCompId = comp.compId; }

      var stories = getPlanStories(ctx);
      if (state.planStoryNo == null && comp && comp.storyNo > 0) {
        state.planStoryNo = comp.storyNo;
      }
      if (!stories.some(function (s) { return Number(s.storyNo) === Number(state.planStoryNo); }) && stories.length) {
        state.planStoryNo = stories[0].storyNo;
      }
      var activeStory = stories.find(function (s) { return Number(s.storyNo) === Number(state.planStoryNo); }) || stories[0] || null;
      state.planScene = activeStory ? buildBudgetPlanScene(ctx, activeStory) : null;

      var storyOptsHtml = stories.map(function (s) {
        return '<option value="' + s.storyNo + '"' + (Number(s.storyNo) === Number(state.planStoryNo) ? ' selected' : '') + '>' + esc(s.name) + '</option>';
      }).join("");

      var isSteelComp = !!(comp && comp.isSteel);
      var rawCompSvg = "";
      if (comp) {
        if (isSteelComp) {
          rawCompSvg = renderSteelCompSVG(comp);
        } else if (comp.category === "beam" && comp.elevLayoutModel && comp.elevLayoutModel.spans && comp.elevLayoutModel.spans.length) {
          rawCompSvg = renderBudgetBeamElevationSVG(comp);
        } else if (comp.category === "col" && comp.colLayoutModel) {
          rawCompSvg = renderBudgetColumnLayoutSVG(comp);
        } else if (comp.category === "slab" && comp.slabLayoutModel) {
          rawCompSvg = renderBudgetSlabLayoutSVG(comp);
        } else {
          rawCompSvg = RT.renderComponentLayoutSVG(comp);
        }
      }
      var svgHtml = comp ? makeResponsiveSvg(rawCompSvg) : '<div style="padding:20px;color:var(--tx-3)">无构件</div>';
      var derivHtml = "";
      if (comp && !isSteelComp && state.selectedBarNo != null) {
        var bObj = (comp.bars || []).find(function (b) { return b.barNo === state.selectedBarNo; });
        if (bObj) { derivHtml = RT.renderBarDerivationHTML(bObj, comp, state.takeoffRes); }
      }

      var tblHeadTitle = "";
      var tblHeaderCols = "";
      var rowsHtml = "";
      if (isSteelComp) {
        var showAllSteel = !!state.showAllSteelAudit;
        var stAuditToggle = '<button type="button" class="bgt-btn" id="bgtSteelAuditToggle" style="padding:2px 8px;font-size:11px;margin-left:8px">'
          + (showAllSteel ? '↩ 仅看当前构件/节点' : '📋 展开全楼钢构/节点核准总表') + '</button>';
        if (showAllSteel) {
          var stAllList = (state.takeoffRes.steelTakeoff && state.takeoffRes.steelTakeoff.steelComponents) || [];
          tblHeadTitle = '<h3>全楼钢构件净长扣减与节点板件逐项核准总表（共 ' + stAllList.length + ' 项 · 净钢 ' + fx(state.takeoffRes.steelTakeoff.netSteelTon, 2) + 't + 节点 ' + fx(state.takeoffRes.steelTakeoff.connAllowanceTon, 2) + 't = ' + fx(state.takeoffRes.steelTakeoff.grossSteelTon, 2) + 't）' + stAuditToggle + '</h3>';
          tblHeaderCols = '<tr><th style="width:86px">编号</th><th style="width:52px">楼层</th><th>类别与计算口径</th><th style="width:150px">规格/材质</th><th style="width:74px">轴线长(mm)</th><th style="width:68px">扣减(mm)</th><th style="width:74px">净长(mm)</th><th style="width:76px">净重(kg)</th><th style="width:76px">毛重(kg)</th><th style="width:94px">紧固件/栓钉</th></tr>';
          rowsHtml = stAllList.map(function (sc) {
            var act = sc.compId === comp.compId ? ' style="background:rgba(56,189,248,0.12)"' : '';
            var fastTxt = sc.boltCount ? ('螺栓×' + sc.boltCount) : (sc.anchorCount ? ('锚栓×' + sc.anchorCount) : (sc.studCount ? ('栓钉×' + sc.studCount) : '—'));
            return '<tr' + act + ' data-bgt-stjump="' + esc(sc.compId) + '" style="cursor:pointer">'
              + '<td><b>' + esc(sc.code) + '</b></td>'
              + '<td style="text-align:center">' + esc(sc.storyLabel) + '</td>'
              + '<td>' + esc(sc.dimText) + '<div class="rt-clause">' + (sc.isConn ? '节点外接矩形计重（不扣孔）' : (esc(sc.dedDescA) + ' · ' + esc(sc.dedDescB))) + '</div></td>'
              + '<td style="text-align:center">' + esc(sc.secStr) + ' / ' + esc(sc.grade) + '</td>'
              + '<td style="text-align:right">' + (sc.LclM > 0 ? Math.round(sc.LclM * 1000) : '—') + '</td>'
              + '<td style="text-align:right">' + (sc.dedAM + sc.dedBM > 0 ? Math.round((sc.dedAM + sc.dedBM) * 1000) : '—') + '</td>'
              + '<td style="text-align:right">' + (sc.LnetM > 0 ? Math.round(sc.LnetM * 1000) : '—') + '</td>'
              + '<td style="text-align:right"><b>' + fx(sc.weightKg, 2) + '</b></td>'
              + '<td style="text-align:right">' + fx(sc.clWeightKg, 2) + '</td>'
              + '<td style="text-align:center">' + esc(fastTxt) + '</td></tr>';
          }).join("");
        } else {
          tblHeadTitle = '<h3>' + (comp.isConn ? '钢结构节点板件与紧固件拆解核准表' : '钢构件净长扣减与计量核准明细表')
            + '（' + esc(comp.code) + ' · 净重 ' + fx(comp.weightKg, 2) + ' kg'
            + (!comp.isConn ? (' · 扣减省 ' + fx(comp.savedKg, 2) + ' kg') : '') + '）' + stAuditToggle + '</h3>';
          tblHeaderCols = '<tr><th style="width:42px">编号</th><th>部位与中文计算式（YJK / 广联达 GJG 口径）</th><th style="width:140px">规格/尺寸</th><th style="width:74px">轴线长(mm)</th><th style="width:68px">扣减(mm)</th><th style="width:74px">净长/量</th><th style="width:76px">净重(kg)</th><th style="width:76px">毛重(kg)</th><th style="width:98px">紧固件/备注</th></tr>';
          rowsHtml = (comp.rows || []).map(function (r) {
            return '<tr>'
              + '<td style="text-align:center">#' + r.no + '</td>'
              + '<td><b>' + esc(r.role) + '</b>'
              + '<div class="rt-formula">↳ 计算式：' + esc(r.formula) + '</div>'
              + '<div class="rt-clause">↳ 依据：' + esc(r.clause) + '</div></td>'
              + '<td style="text-align:center">' + esc(r.spec) + '</td>'
              + '<td style="text-align:right">' + (r.clLenMm > 0 ? r.clLenMm : '—') + '</td>'
              + '<td style="text-align:right">' + (r.dedMm > 0 ? r.dedMm : '—') + '</td>'
              + '<td style="text-align:right">' + (r.unitLenMm > 0 ? (r.clLenMm > 0 ? r.unitLenMm : r.qty) : r.qty) + '</td>'
              + '<td style="text-align:right"><b>' + fx(r.weightKg, 2) + '</b></td>'
              + '<td style="text-align:right">' + fx(r.clWeightKg, 2) + '</td>'
              + '<td style="text-align:center">' + esc(r.fasteners || '—') + '</td></tr>';
          }).join("");
        }
      } else {
        tblHeadTitle = '<h3>构件钢筋拆分与计算式明细表（共 ' + (comp ? comp.bars.length : 0) + ' 号 · 合计 ' + fx(comp ? comp.rebarTotalKg : 0, 2) + ' kg · 砼净量 ' + fx(comp ? comp.concNetVolM3 : 0, 2) + ' m³）</h3>';
        tblHeaderCols = '<tr><th style="width:42px">编号</th><th>钢筋部位与中文计算式</th><th style="width:72px">规格</th><th style="width:134px">钢筋简图</th><th style="width:68px">单长(mm)</th><th style="width:52px">根数</th><th style="width:72px">重量(kg)</th><th style="width:74px">接头</th></tr>';
        rowsHtml = comp ? (comp.bars || []).map(function (b) {
          var rowCls = b.isSharedDedup ? ' class="bgt-row-dedup"' : '';
          var jumpBtn = (b.isSharedDedup && b.refCompId)
            ? (' <button type="button" class="bgt-btn" style="padding:1px 6px;font-size:10.5px;margin-left:4px" data-bgt-jump-comp="' + esc(b.refCompId) + '">→ 定位 ' + esc(b.refCode || "归属板") + '</button>')
            : '';
          var wtCell = b.isSharedDedup ? '<span class="bgt-dedup-tag">0.00 (已去重)</span>' : ('<b>' + fx(b.weightKg, 2) + '</b>');
          var cntCell = b.isSharedDedup ? '—' : fmtInt(b.count);
          return '<tr' + rowCls + ' data-bgt-bar="' + b.barNo + '">'
            + '<td style="text-align:center">#' + b.barNo + '</td>'
            + '<td><b>' + esc(b.roleLabel) + '</b> <button type="button" class="bgt-btn" style="padding:1px 5px;font-size:10.5px;margin-left:4px" data-bgt-deriv="' + b.barNo + '">🔍 拆解</button>' + jumpBtn
            + '<div class="rt-formula">↳ 计算式：' + esc(b.formula) + '</div>'
            + '<div class="rt-clause">↳ 依据：' + esc(b.clause) + '</div></td>'
            + '<td style="text-align:center">' + esc(b.specText) + '</td>'
            + '<td style="text-align:center">' + RT.renderBarShapeSVG(b) + '</td>'
            + '<td style="text-align:right">' + fmtInt(b.singleLenMm) + '</td>'
            + '<td style="text-align:right">' + cntCell + '</td>'
            + '<td style="text-align:right">' + wtCell + '</td>'
            + '<td style="text-align:center">' + (b.couplers ? ('套筒×' + b.couplers) : (b.welds ? ('电渣焊×' + b.welds) : '—')) + '</td>'
            + '</tr>';
        }).join("") : "";
      }

      var backDesignBtn = (comp && comp.memberIds && comp.memberIds.length)
        ? '<button type="button" class="bgt-btn" id="bgtBackDesignBtn" style="padding:2px 7px;font-size:11px">🔧 返回设计</button>'
        : '';

      stage.innerHTML = '<div class="bgt-details-wrap" id="bgtDetailsWrap">'
        + '<div class="bgt-top-row" id="bgtTopRow">'
        + '  <div class="bgt-plan-pane" id="bgtPlanPane">'
        + '    <div class="bgt-plan-bar">'
        + '      <div class="bgt-plan-bar-left"><b>楼层平面布置（梁号）</b>'
        + (storyOptsHtml ? ('<select class="bgt-plan-sel" id="bgtPlanStorySel" title="切换平面楼层">' + storyOptsHtml + '</select>') : '')
        + '      </div>'
        + '      <div class="bgt-plan-bar-right">'
        + '        <button type="button" class="bgt-btn" id="bgtPlanResetBtn" style="padding:2px 7px;font-size:11px" title="复位缩放与平移">复位</button>'
        + '      </div>'
        + '    </div>'
        + '    <div class="bgt-plan-canvas-wrap" id="bgtPlanCanvasWrap">'
        + '      <canvas class="bgt-plan-canvas" id="bgtPlanCanvas"></canvas>'
        + '      <div class="bgt-plan-tip" id="bgtPlanTip">滚轮缩放 · 拖拽平移 · 点击梁/柱/墙/板联动分拆</div>'
        + '    </div>'
        + '  </div>'
        + '  <div class="bgt-split-v" id="bgtSplitV" title="拖动调节左右窗口宽度"></div>'
        + '  <div class="bgt-svg-pane" id="bgtSvgPane">'
        + '    <div class="bgt-plan-bar">'
        + '      <div class="bgt-plan-bar-left"><b>' + esc(comp ? (comp.storyLabel + ' · ' + comp.code + ' (' + comp.dimText + ', ' + (comp.isSteel ? comp.grade : comp.concGrade) + ')') : '构件排布详图') + '</b></div>'
        + '      <div class="bgt-plan-bar-right">'
        + '        <button type="button" class="bgt-btn" id="bgtSvgResetBtn" style="padding:2px 7px;font-size:11px" title="复位拆筋详图缩放与平移">复位</button>'
        + backDesignBtn
        + '      </div>'
        + '    </div>'
        + (comp && comp.pingfaSummary ? ('<div class="bgt-svg-subbar" title="' + esc(comp.pingfaSummary) + '">平法：' + esc(comp.pingfaSummary) + '</div>') : '')
        + '    <div class="bgt-svg-viewport" id="bgtSvgViewport">'
        + '      <div class="bgt-svg-inner" id="bgtSvgInner">' + svgHtml + '</div>'

        + '    </div>'
        + '  </div>'
        + '</div>'
        + '<div class="bgt-split-h" id="bgtSplitH" title="拖动调节上下窗口高度"></div>'
        + '<div class="bgt-table-pane" id="bgtTablePane">'
        + staleHtml
        + '<div class="bgt-sec-head" style="margin-top:0">' + tblHeadTitle + '</div>'
        + derivHtml
        + '<table class="rt-tbl"><thead>' + tblHeaderCols + '</thead><tbody>' + rowsHtml + '</tbody></table>'
        + '</div>'
        + '</div>';

      applySplitCssVars();
      bindSplitters();
      bindPlanInteractions(ctx, stories);
      drawBudgetFloorPlan();
      bindSvgViewportInteractions();

      Array.prototype.forEach.call(stage.querySelectorAll("[data-bgt-deriv]"), function (btn) {
        btn.onclick = function () {
          var bn = Number(btn.getAttribute("data-bgt-deriv"));
          state.selectedBarNo = (state.selectedBarNo === bn) ? null : bn;
          renderStage();
        };
      });
      Array.prototype.forEach.call(stage.querySelectorAll("[data-bgt-jump-comp]"), function (btn) {
        btn.onclick = function () {
          var targetCid = btn.getAttribute("data-bgt-jump-comp");
          if (targetCid) { selectComponent(targetCid, false, { keepPlanStory: true }); }
        };
      });
      var stTog = $("bgtSteelAuditToggle");
      if (stTog) {
        stTog.onclick = function () {
          state.showAllSteelAudit = !state.showAllSteelAudit;
          renderStage();
        };
      }
      Array.prototype.forEach.call(stage.querySelectorAll("[data-bgt-stjump]"), function (tr) {
        tr.onclick = function () {
          var tcid = tr.getAttribute("data-bgt-stjump");
          if (tcid) { state.showAllSteelAudit = false; selectComponent(tcid, false, { keepPlanStory: true }); }
        };
      });
      var bdBtn = $("bgtBackDesignBtn");
      if (bdBtn && comp && comp.memberIds && comp.memberIds.length) {
        bdBtn.onclick = function () {
          if (host && host.openDesignForMember) { host.openDesignForMember(comp.memberIds[0]); }
        };
      }
    } else if (state.view === "overview") {
      var stTk = state.takeoffRes.steelTakeoff;
      var hasSteel = !!(stTk && stTk.hasSteel);
      var priceRows = (bud.lineItems || []).map(function (it) {
        var isIntU = (it.unit === "个" || it.unit === "套");
        return '<tr' + (it.excluded ? ' style="opacity:.55"' : '') + '>'
          + '<td>' + esc(it.group) + '</td><td>' + esc(it.label) + '</td><td style="text-align:center">' + esc(it.unit) + '</td>'
          + '<td style="text-align:right">' + fx(it.netQty, isIntU ? 0 : 2) + '</td>'
          + '<td style="text-align:right">' + fx(it.billedQty, isIntU ? 0 : 2) + '</td>'
          + '<td style="text-align:right"><input type="number" step="any" class="rt-price-in" data-bgt-price="' + esc(it.key) + '" value="' + it.unitPrice + '"/></td>'
          + '<td style="text-align:right"><b>¥ ' + fmtInt(it.amountYuan) + '</b></td></tr>';
      }).join("");

      var kpiHtml = hasSteel
        ? ('<div class="bgt-kpi-row">'
          + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">全楼总用钢量 / 单方含钢量</div><div class="bgt-kpi-val">' + fx(stTk.grossSteelTon, 2) + ' t <small>(' + fx(stTk.kgPerM2, 1) + ' kg/m²)</small></div><div class="bgt-kpi-sub">本体净重 ' + fx(stTk.netSteelTon, 2) + 't · 柱梁净跨扣减 ' + fx(stTk.deductionSavedKg / 1000, 2) + 't</div></div>'
          + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">钢节点用钢量实算 / 占比</div><div class="bgt-kpi-val">' + fx(stTk.connAllowanceTon, 2) + ' t <small>(' + fx(stTk.connFactor * 100, 1) + '%)</small></div><div class="bgt-kpi-sub">栓焊JD ' + fx(stTk.connBreakdown.beamCol.weightKg / 1000, 2) + 't · 柱脚 ' + fx(stTk.connBreakdown.colBase.weightKg / 1000, 2) + 't · 支撑/次梁 ' + fx((stTk.connBreakdown.braceGusset.weightKg + stTk.connBreakdown.subPin.weightKg) / 1000, 2) + 't</div></div>'
          + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">高强螺栓 / 锚栓 / 栓钉</div><div class="bgt-kpi-val">' + fmtInt(stTk.bolts.hsTotal) + ' 套 <small>(锚栓 ' + fmtInt(stTk.bolts.anchorTotal) + ')</small></div><div class="bgt-kpi-sub">Φ19栓钉 ' + fmtInt(stTk.studCount) + ' 个 · 防火 ' + fmtInt(stTk.fireAreaM2) + ' m² · 楼承板 ' + fmtInt(stTk.deckAreaM2) + ' m²</div></div>'
          + '<div class="bgt-kpi-card accent"><div class="bgt-kpi-lbl">主体结构直接工程总造价</div><div class="bgt-kpi-val">¥ ' + fx(bud.totalDirectWan, 2) + ' 万元</div><div class="bgt-kpi-sub">单方 ' + fx(bud.costPerM2Yuan, 1) + ' 元/m²（钢构' + (bud.steelSharePct || 0) + '% · 砼/筋' + fx((bud.concSharePct || 0) + (bud.rebarSharePct || 0), 1) + '%）</div></div>'
          + '</div>')
        : ('<div class="bgt-kpi-row">'
          + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">全楼钢筋净重 / 单方含钢量</div><div class="bgt-kpi-val">' + fx(tot.rebarTotalTon, 2) + ' t <small>(' + fx(tot.rebarKgPerM2, 1) + ' kg/m²)</small></div><div class="bgt-kpi-sub">梁' + fx(state.takeoffRes.byCategory.beam.pct, 0) + '% · 柱' + fx(state.takeoffRes.byCategory.col.pct, 0) + '% · 墙' + fx(state.takeoffRes.byCategory.wall.pct, 0) + '% · 板' + fx(state.takeoffRes.byCategory.slab.pct, 0) + '%</div></div>'
          + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">混凝土净体积 / 折算厚度</div><div class="bgt-kpi-val">' + fx(tot.concNetVolM3, 1) + ' m³ <small>(' + fx(tot.concM3PerM2 * 100, 1) + ' cm)</small></div><div class="bgt-kpi-sub">三维扣减节点重叠 ' + fx(Math.max(0, tot.concRawVolM3 - tot.concNetVolM3), 1) + ' m³</div></div>'
          + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">模板接触面积 / 含模量</div><div class="bgt-kpi-val">' + fmtInt(tot.formworkAreaM2) + ' m² <small>(' + fx(tot.formworkCoeff, 2) + ' m²/m³)</small></div><div class="bgt-kpi-sub">套筒 ' + fmtInt(tot.couplersTotal) + ' 个 · 电渣焊 ' + fmtInt(tot.weldsTotal) + ' 个</div></div>'
          + '<div class="bgt-kpi-card accent"><div class="bgt-kpi-lbl">主体结构直接工程总造价</div><div class="bgt-kpi-val">¥ ' + fx(bud.totalDirectWan, 2) + ' 万元</div><div class="bgt-kpi-sub">单方 ' + fx(bud.costPerM2Yuan, 1) + ' 元/m²（钢筋' + bud.rebarSharePct + '% · 砼' + bud.concSharePct + '%）</div></div>'
          + '</div>');

      var steelExtraHtml = "";
      if (hasSteel) {
        var cb = stTk.connBreakdown || {};
        var connRows = ["beamCol", "subPin", "braceGusset", "colBase", "colSplice"].map(function (ck) {
          var r = cb[ck];
          if (!r || (r.count <= 0 && r.weightKg <= 0)) { return ""; }
          var pct = stTk.netSteelTon > 0 ? ((r.weightKg / 1000) / stTk.netSteelTon * 100) : 0;
          var note = ck === "beamCol"
            ? ("单剪 " + r.singleShearCnt + " 端 / 双剪双劲板 " + r.doubleShearCnt + " 端")
            : (ck === "colBase" ? ("锚栓本体钢重 " + fx(r.anchorSteelKg, 1) + " kg") : "按GB/T 50854-2024外接矩形不扣孔");
          return '<tr><td style="text-align:center"><b>' + esc(r.code) + '</b></td><td>' + esc(r.name) + '</td>'
            + '<td style="text-align:right">' + fmtInt(r.count) + '</td>'
            + '<td style="text-align:right">' + fmtInt(r.boltCount || r.anchorCount || 0) + '</td>'
            + '<td style="text-align:right">' + fx(r.weightKg, 1) + '</td>'
            + '<td style="text-align:right"><b>' + fx(r.weightKg / 1000, 3) + '</b></td>'
            + '<td style="text-align:right">' + fx(pct, 2) + '%</td>'
            + '<td style="font-size:11px;color:var(--tx-2)">' + esc(note) + '</td></tr>';
        }).join("");

        var boltRows = (stTk.bolts.hsByDia || []).map(function (b) {
          return '<tr><td><b>' + esc(b.label) + '</b></td>'
            + '<td style="text-align:right">' + fmtInt(b.beamCol) + '</td>'
            + '<td style="text-align:right">' + fmtInt(b.subPin) + '</td>'
            + '<td style="text-align:right">' + fmtInt(b.brace) + '</td>'
            + '<td style="text-align:right">' + fmtInt(b.colSplice) + '</td>'
            + '<td style="text-align:right"><b>' + fmtInt(b.total) + '</b></td>'
            + '<td style="text-align:right">' + fmtInt(Math.ceil(b.total * (1 + (pCfg.boltLossPct || 2) / 100))) + '</td></tr>';
        }).join("");
        var ancRows = (stTk.bolts.anchorByDia || []).map(function (a) {
          return '<tr><td><b>' + esc(a.label) + '</b></td><td colspan="4" style="color:var(--tx-2)">首层柱脚锚栓（埋深25d+露头150mm，折算钢重 ' + fx(a.weightKg, 1) + ' kg）</td>'
            + '<td style="text-align:right"><b>' + fmtInt(a.count) + '</b></td><td style="text-align:right">' + fmtInt(a.count) + '</td></tr>';
        }).join("");

        steelExtraHtml =
          '<div class="bgt-sec-head"><h3>钢结构节点用钢量实算明细表（对齐 YJK / 广联达 GJG · GB/T 50854-2024）</h3></div>'
          + '<table class="rt-tbl"><thead><tr><th>代号</th><th>节点类别与组成板件</th><th>节点/端数</th><th>螺栓/锚栓(套)</th><th>节点钢重(kg)</th><th>节点钢重(t)</th><th>占主体比</th><th>构造/计量说明</th></tr></thead><tbody>' + connRows + '</tbody>'
          + '<tfoot><tr><td colspan="4" style="text-align:right"><b>全楼节点实算合计</b></td><td style="text-align:right"><b>' + fx(stTk.connActualKg, 1) + '</b></td><td style="text-align:right"><b>' + fx(stTk.connAllowanceTon, 3) + '</b></td><td style="text-align:right"><b>' + fx(stTk.connFactor * 100, 2) + '%</b></td><td style="font-size:11px">外接矩形不扣孔 · 焊缝不另计重</td></tr></tfoot></table>'
          + '<div class="bgt-sec-head"><h3>高强螺栓与柱脚地脚锚栓分规格统计表</h3></div>'
          + '<table class="rt-tbl"><thead><tr><th>规格型号</th><th>梁柱栓焊(套)</th><th>主次梁铰接(套)</th><th>中心支撑(套)</th><th>柱拼接(套)</th><th>净总数(套)</th><th>含损耗计价(套)</th></tr></thead><tbody>' + boltRows + ancRows + '</tbody>'
          + '<tfoot><tr><td colspan="5" style="text-align:right"><b>高强螺栓合计 / 地脚锚栓合计</b></td><td style="text-align:right"><b>' + fmtInt(stTk.bolts.hsTotal) + ' / ' + fmtInt(stTk.bolts.anchorTotal) + '</b></td><td style="text-align:right"><b>' + fmtInt(Math.ceil(stTk.bolts.hsTotal * (1 + (pCfg.boltLossPct || 2) / 100))) + ' / ' + fmtInt(stTk.bolts.anchorTotal) + '</b></td></tr></tfoot></table>';
      }

      stage.innerHTML = staleHtml
        + kpiHtml
        + '<div class="bgt-sec-head"><h3>主体结构直接工程费计价表（直接改单价 &lt;2ms 实时刷价）</h3><div class="bgt-actions">'
        + (hasSteel
          ? ('<label>钢材损耗% <input type="number" step="0.5" min="0" max="10" style="width:52px" class="rt-price-in" id="bgtInSLoss" value="' + (pCfg.steelLossPct != null ? pCfg.steelLossPct : 3.0) + '"/></label>'
            + '<label>螺栓损耗% <input type="number" step="0.5" min="0" max="10" style="width:52px" class="rt-price-in" id="bgtInBLoss" value="' + (pCfg.boltLossPct != null ? pCfg.boltLossPct : 2.0) + '"/></label>')
          : ('<label><input type="checkbox" id="bgtChkFw"' + (pCfg.includeFormwork ? ' checked' : '') + '/> 计入模板参考费</label>'
            + '<label>钢筋损耗% <input type="number" step="0.5" min="0" max="10" style="width:52px" class="rt-price-in" id="bgtInRLoss" value="' + pCfg.rebarLossPct + '"/></label>'
            + '<label>砼损耗% <input type="number" step="0.5" min="0" max="10" style="width:52px" class="rt-price-in" id="bgtInCLoss" value="' + pCfg.concLossPct + '"/></label>'))
        + '<button type="button" class="bgt-btn" data-bgt-preset="all_in">综合包干价</button>'
        + '<button type="button" class="bgt-btn" data-bgt-preset="material_only">纯主材价</button>'
        + '<button type="button" class="bgt-btn" id="bgtSavePriceTpl">💾 存为本地单价模板</button>'
        + '</div></div>'
        + '<table class="rt-tbl"><thead><tr><th>计价大类</th><th>定额分档子项</th><th>单位</th><th>净工程量</th><th>含损耗量</th><th style="width:108px">综合单价(元)</th><th style="width:120px">合价(元)</th></tr></thead><tbody>' + priceRows + '</tbody>'
        + '<tfoot><tr><td colspan="6" style="text-align:right"><b>主体结构直接工程费合计</b></td><td style="text-align:right"><b>¥ ' + fmtInt(bud.totalDirectYuan) + ' (' + fx(bud.totalDirectWan, 2) + ' 万元)</b></td></tr></tfoot></table>'
        + steelExtraHtml;

      bindPriceInputs(stage);
    } else if (state.view === "gradeDia") {
      var gdRows = (state.takeoffRes.byGradeDia || []).map(function (g) {
        return '<tr style="cursor:pointer" data-bgt-dia-pick="' + g.dia + '" title="点击筛选全楼使用 ' + g.tag + g.dia + ' 的构件">'
          + '<td><b>' + esc(g.grade) + '</b></td><td style="text-align:center"><b>' + g.tag + g.dia + '</b></td>'
          + '<td style="text-align:right">' + fx(g.beamKg, 1) + '</td><td style="text-align:right">' + fx(g.colKg, 1) + '</td>'
          + '<td style="text-align:right">' + fx(g.wallKg, 1) + '</td><td style="text-align:right">' + fx(g.slabKg, 1) + '</td>'
          + '<td style="text-align:right">' + fx(g.fndMeasureKg, 1) + '</td><td style="text-align:right">' + fx(g.totalLenM, 1) + '</td>'
          + '<td style="text-align:right"><b>' + fx(g.weightKg, 1) + '</b></td><td style="text-align:right"><b>' + fx(g.weightKg / 1000, 3) + '</b></td>'
          + '<td style="text-align:right">' + fx(g.pct, 1) + '%</td></tr>';
      }).join("");
      var qRows = (state.takeoffRes.byQuotaBand || []).map(function (q) {
        return '<tr><td>' + esc(q.label) + '</td><td style="text-align:right">' + fx(q.weightKg, 1) + '</td><td style="text-align:right"><b>' + fx(q.weightTon, 3) + '</b></td><td style="text-align:right">' + fx(q.pct, 1) + '%</td></tr>';
      }).join("");

      var stTkGd = state.takeoffRes.steelTakeoff;
      var steelSecHtml = "";
      if (stTkGd && stTkGd.hasSteel) {
        var secRows = (stTkGd.bySection || []).map(function (sc) {
          return '<tr><td><b>' + esc(sc.catName) + ' (' + esc(sc.cat) + ')</b></td><td style="text-align:center">' + esc(sc.grade) + '</td>'
            + '<td><b>' + esc(sc.secStr) + '</b></td><td style="text-align:right">' + fmtInt(sc.count) + '</td>'
            + '<td style="text-align:right">' + fx(sc.unitWtKgM, 1) + '</td>'
            + '<td style="text-align:right">' + fx(sc.totalClLenM, 1) + '</td>'
            + '<td style="text-align:right">' + fx(sc.totalNetLenM, 1) + '</td>'
            + '<td style="text-align:right"><b>' + fx(sc.netWeightKg / 1000, 3) + '</b></td>'
            + '<td style="text-align:right">' + fx(sc.fireAreaM2, 1) + '</td></tr>';
        }).join("");
        steelSecHtml = '<div class="bgt-sec-head"><h3>钢结构构件牌号 × 截面规格汇总表（按 GB/T 50854-2024 扣柱外皮净跨）</h3></div>'
          + '<table class="rt-tbl"><thead><tr><th>构件类别</th><th>牌号</th><th>截面规格</th><th>根数</th><th>线重(kg/m)</th><th>轴线长(m)</th><th>扣减净长(m)</th><th>净重(t)</th><th>防火面积(m²)</th></tr></thead><tbody>' + secRows + '</tbody>'
          + '<tfoot><tr><td colspan="7"><b>主体钢构净重合计（另计节点实算 ' + fx(stTkGd.connAllowanceTon, 3) + ' t，总重 ' + fx(stTkGd.grossSteelTon, 3) + ' t）</b></td><td style="text-align:right"><b>' + fx(stTkGd.netSteelTon, 3) + '</b></td><td style="text-align:right"><b>' + fx(stTkGd.fireAreaM2, 1) + '</b></td></tr></tfoot></table>';
      }
      stage.innerHTML = staleHtml + steelSecHtml
        + '<div class="bgt-sec-head"><h3>表 A：全楼钢筋牌号 × 直径汇总表（点击任意规格行反向追踪大户构件）</h3></div>'
        + '<table class="rt-tbl"><thead><tr><th>牌号</th><th>规格</th><th>梁(kg)</th><th>柱(kg)</th><th>墙(kg)</th><th>板(kg)</th><th>基础/措施</th><th>总长(m)</th><th>总重(kg)</th><th>总重(t)</th><th>占比</th></tr></thead><tbody>' + gdRows + '</tbody>'
        + '<tfoot><tr><td colspan="8"><b>全楼合计</b></td><td style="text-align:right"><b>' + fx(tot.rebarTotalKg, 1) + '</b></td><td style="text-align:right"><b>' + fx(tot.rebarTotalTon, 3) + '</b></td><td style="text-align:right"><b>100%</b></td></tr></tfoot></table>'
        + '<div class="bgt-sec-head"><h3>表 B：清单造价定额分档小计</h3></div>'
        + '<table class="rt-tbl"><thead><tr><th>定额分档</th><th>总重(kg)</th><th>总重(t)</th><th>占比</th></tr></thead><tbody>' + qRows + '</tbody></table>';

      Array.prototype.forEach.call(stage.querySelectorAll("[data-bgt-dia-pick]"), function (tr) {
        tr.onclick = function () {
          state.diaFilter = Number(tr.getAttribute("data-bgt-dia-pick"));
          state.view = "details";
          syncRibbonControls();
          renderAll();
        };
      });
    } else if (state.view === "byStory") {
      var avgKgM2 = tot.rebarKgPerM2 || 0;
      var stRows = (state.takeoffRes.byStory || []).slice().reverse().map(function (s) {
        var heat = (avgKgM2 > 0 && s.rebarKgPerM2 > avgKgM2 * 1.25);
        return '<tr class="' + (heat ? 'bgt-row-heat' : '') + '">'
          + '<td style="text-align:center"><b>' + esc(s.label) + '</b></td>'
          + '<td style="text-align:right">' + fx(s.areaM2, 1) + '</td>'
          + '<td style="text-align:right;cursor:pointer" data-bgt-jump="' + s.storyNo + ':beam">' + fx(s.beamKg, 1) + '</td>'
          + '<td style="text-align:right;cursor:pointer" data-bgt-jump="' + s.storyNo + ':col">' + fx(s.colKg, 1) + '</td>'
          + '<td style="text-align:right;cursor:pointer" data-bgt-jump="' + s.storyNo + ':wall">' + fx(s.wallKg, 1) + '</td>'
          + '<td style="text-align:right;cursor:pointer" data-bgt-jump="' + s.storyNo + ':slab">' + fx(s.slabKg, 1) + '</td>'
          + '<td style="text-align:right">' + fx(s.measureKg, 1) + '</td>'
          + '<td style="text-align:right"><b>' + fx(s.totalRebarKg, 1) + '</b></td>'
          + '<td style="text-align:right"><b>' + fx(s.rebarKgPerM2, 2) + (heat ? ' ⚠' : '') + '</b></td>'
          + '<td style="text-align:right">' + fx(s.totalConcM3, 2) + '</td>'
          + '<td style="text-align:right">¥' + fx(s.estCostWan || 0, 2) + '万</td></tr>';
      }).join("");

      var stTkSt = state.takeoffRes.steelTakeoff;
      var steelStoryHtml = "";
      if (stTkSt && stTkSt.hasSteel) {
        var stStRows = (stTkSt.storyList || []).slice().reverse().map(function (s) {
          return '<tr><td style="text-align:center"><b>' + esc(s.name) + '</b></td>'
            + '<td style="text-align:right">' + fx(s.areaM2, 1) + '</td>'
            + '<td style="text-align:right">' + fx(s.colKg / 1000, 3) + '</td>'
            + '<td style="text-align:right">' + fx((s.mainBeamKg || 0) / 1000, 3) + '</td>'
            + '<td style="text-align:right">' + fx((s.subBeamKg || 0) / 1000, 3) + '</td>'
            + '<td style="text-align:right">' + fx(s.braceKg / 1000, 3) + '</td>'
            + '<td style="text-align:right">' + fx((s.connKg || 0) / 1000, 3) + '</td>'
            + '<td style="text-align:right"><b>' + fx(s.totalKg / 1000, 3) + '</b></td>'
            + '<td style="text-align:right"><b>' + fx(s.kgPerM2, 1) + '</b></td>'
            + '<td style="text-align:right">' + fmtInt(s.boltCount || 0) + '</td>'
            + '<td style="text-align:right">' + fx(s.fireAreaM2 || 0, 1) + '</td></tr>';
        }).join("");
        steelStoryHtml = '<div class="bgt-sec-head"><h3>多高层钢结构 · 分层用钢量（含节点板）与螺栓汇总表</h3></div>'
          + '<table class="rt-tbl"><thead><tr><th>楼层</th><th>面积(m²)</th><th>钢柱(t)</th><th>主梁(t)</th><th>次梁(t)</th><th>支撑(t)</th><th>节点板(t)</th><th>层总重(t)</th><th>含钢量(kg/m²)</th><th>高强螺栓(套)</th><th>防火面积(m²)</th></tr></thead><tbody>' + stStRows + '</tbody></table>';
      }
      stage.innerHTML = staleHtml + steelStoryHtml
        + '<div class="bgt-sec-head"><h3>分层 · 分构件工程量与单方含钢量热力表（点击任意梁/柱/墙/板单元格直接钻取构件）</h3></div>'
        + '<table class="rt-tbl"><thead><tr><th>楼层</th><th>面积(m²)</th><th>梁(kg)</th><th>柱(kg)</th><th>墙(kg)</th><th>板(kg)</th><th>措施(kg)</th><th>总钢筋(kg)</th><th>单方含钢(kg/m²)</th><th>砼净量(m³)</th><th>参考造价</th></tr></thead><tbody>' + stRows + '</tbody></table>';

      Array.prototype.forEach.call(stage.querySelectorAll("[data-bgt-jump]"), function (td) {
        td.onclick = function () {
          var p = td.getAttribute("data-bgt-jump").split(":");
          state.storyFilter = p[0];
          state.planStoryNo = Number(p[0]);
          state.catFilter = p[1];
          state.view = "details";
          syncRibbonControls();
          renderAll();
        };
      });
    } else if (state.view === "compare") {
      if (!state.baselineRes) {
        stage.innerHTML = '<div class="bgt-empty-card"><h2>📌 方案用钢量与造价对比</h2><p>点击顶栏 <b>「📌 锁为基准」</b> 记录当前方案，随后在建模/设计中调整截面或配筋，再切回此视图即可逐项查看降本增效对比结果。</p></div>';
      } else {
        var cmp = RT.compareTakeoffSchemes(state.baselineRes, state.takeoffRes);
        function cRow(lbl, dObj, unit) {
          var cls = dObj.diff > 0 ? "rt-diff-up" : (dObj.diff < 0 ? "rt-diff-dn" : "");
          var sg = dObj.diff > 0 ? "+" : "";
          return '<tr><td>' + esc(lbl) + '</td><td style="text-align:right">' + fx(dObj.base, 2) + ' ' + unit + '</td><td style="text-align:right">' + fx(dObj.curr, 2) + ' ' + unit + '</td><td style="text-align:right" class="' + cls + '"><b>' + sg + fx(dObj.diff, 2) + ' ' + unit + ' (' + sg + fx(dObj.pct, 1) + '%)</b></td></tr>';
        }
        stage.innerHTML = staleHtml
          + '<div class="bgt-sec-head"><h3>方案对比：当前方案 vs. 基准方案（' + esc(state.baselineName || "已锁定基准") + '）</h3></div>'
          + '<table class="rt-tbl"><thead><tr><th>对比指标</th><th>基准方案</th><th>当前方案</th><th>增减变化</th></tr></thead><tbody>'
          + (cmp.steelGrossTon && (cmp.steelGrossTon.base > 0 || cmp.steelGrossTon.curr > 0)
            ? (cRow("全楼总用钢量(含节点)", cmp.steelGrossTon, "t")
              + cRow("钢结构单方含钢量", cmp.steelKgPerM2, "kg/m²")
              + cRow("钢节点用钢量实算", cmp.steelConnTon, "t")
              + cRow("10.9级高强螺栓总数", cmp.hsBoltsTotal, "套"))
            : '')
          + cRow("全楼钢筋总净重", cmp.rebarTotalTon, "t")
          + cRow("单方含钢量", cmp.rebarKgPerM2, "kg/m²")
          + cRow("混凝土净体积", cmp.concNetVolM3, "m³")
          + cRow("直螺纹套筒总数", cmp.couplersTotal, "个")
          + cRow("主体直接工程总造价", cmp.totalDirectWan, "万元")
          + cRow("主体单方直接造价", cmp.costPerM2Yuan, "元/m²")
          + '</tbody></table>';
      }
    }

    var staleBtn = $("bgtBtnStaleRun");
    if (staleBtn) {
      staleBtn.onclick = function () { if (host && host.runFullProcess) { host.runFullProcess(); } };
    }
  }

  function bindPriceInputs(stage) {
    var RT = getRT();
    function refreshBudgetFast() {
      if (!state.takeoffRes || !RT) { return; }
      state.takeoffRes.budget = RT.computeBudgetCost(state.takeoffRes, getPriceCfg());
      updateRibbonBadge();
      renderSidePane();
      renderStage();
    }
    Array.prototype.forEach.call(stage.querySelectorAll("[data-bgt-price]"), function (inp) {
      inp.onchange = function () {
        var key = inp.getAttribute("data-bgt-price");
        var val = Number(inp.value);
        if (!isFinite(val) || val < 0) { return; }
        var pc = getPriceCfg();
        var parts = key.split(".");
        if (parts.length === 2 && pc[parts[0]]) { pc[parts[0]][parts[1]] = val; }
        else { pc[key] = val; }
        refreshBudgetFast();
      };
    });
    var chkFw = $("bgtChkFw");
    if (chkFw) { chkFw.onchange = function () { getPriceCfg().includeFormwork = chkFw.checked; refreshBudgetFast(); }; }
    var inRL = $("bgtInRLoss");
    if (inRL) { inRL.onchange = function () { getPriceCfg().rebarLossPct = Number(inRL.value) || 0; refreshBudgetFast(); }; }
    var inCL = $("bgtInCLoss");
    if (inCL) { inCL.onchange = function () { getPriceCfg().concLossPct = Number(inCL.value) || 0; refreshBudgetFast(); }; }
    var inSL = $("bgtInSLoss");
    if (inSL) { inSL.onchange = function () { getPriceCfg().steelLossPct = Number(inSL.value) || 0; refreshBudgetFast(); }; }
    var inBL = $("bgtInBLoss");
    if (inBL) { inBL.onchange = function () { getPriceCfg().boltLossPct = Number(inBL.value) || 0; refreshBudgetFast(); }; }

    Array.prototype.forEach.call(stage.querySelectorAll("[data-bgt-preset]"), function (btn) {
      btn.onclick = function () {
        var D = (host && host.getD && host.getD()) || {};
        D.takeoffPriceCfg = RT.defaultPriceConfig({ preset: btn.getAttribute("data-bgt-preset") });
        refreshBudgetFast();
      };
    });
    var saveBtn = $("bgtSavePriceTpl");
    if (saveBtn) {
      saveBtn.onclick = function () {
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(PRICE_STORAGE_KEY, JSON.stringify(getPriceCfg()));
            saveBtn.textContent = "✔ 已保存本地模板";
            setTimeout(function () { saveBtn.textContent = "💾 存为本地单价模板"; }, 1800);
          }
        } catch (_e) { /* ignore */ }
      };
    }
  }

  function openConfigModal() {
    if (typeof document === "undefined") { return; }
    var RT = getRT();
    var cfg = getCfg();
    var old = $("bgtCfgModalMask");
    if (old) { old.remove(); }

    var mask = document.createElement("div");
    mask.id = "bgtCfgModalMask";
    mask.className = "bgt-modal-mask";
    mask.innerHTML = '<div class="bgt-modal">'
      + '<div class="bgt-modal-head"><span>⚙ 22G101 算量规则与对量参数设置</span><button type="button" class="bgt-btn" id="bgtCfgClose">✕</button></div>'
      + '<div class="bgt-modal-body">'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">'
      + '<button type="button" class="bgt-btn" data-bgt-rpreset="gtj">一键预设：广联达 GTJ 预算外皮</button>'
      + '<button type="button" class="bgt-btn" data-bgt-rpreset="shop">一键预设：施工翻样下料中心线</button>'
      + '<button type="button" class="bgt-btn" data-bgt-rpreset="super">一键预设：仅 ±0.000 以上上部结构</button>'
      + '</div>'
      + '<div class="bgt-cfg-grid">'
      + '<div class="bgt-field"><label>图集版本</label><select data-rcfg="codeEdition"><option value="22G101"' + (cfg.codeEdition === "22G101" ? " selected" : "") + '>22G101 系列</option><option value="16G101"' + (cfg.codeEdition === "16G101" ? " selected" : "") + '>16G101 系列</option></select></div>'
      + '<div class="bgt-field"><label>长度计算口径</label><select data-rcfg="lengthMode"><option value="budget_outer"' + (cfg.lengthMode === "budget_outer" ? " selected" : "") + '>预算外皮长度 (广联达默认)</option><option value="shop_centerline"' + (cfg.lengthMode === "shop_centerline" ? " selected" : "") + '>翻样下料中心线 (扣弯曲调整值)</option></select></div>'
      + '<div class="bgt-field"><label>基础与插筋范围</label><select data-rcfg="foundationScope"><option value="superOnly"' + (cfg.foundationScope === "superOnly" ? " selected" : "") + '>仅 ±0.000 以上上部结构</option><option value="withDowels"' + (cfg.foundationScope === "withDowels" ? " selected" : "") + '>上部 + 首层柱墙基础插筋</option><option value="fullBuilding"' + (cfg.foundationScope === "fullBuilding" ? " selected" : "") + '>全楼含实体基础网片</option></select></div>'
      + '<div class="bgt-field"><label>虚拟基础厚度 (mm)</label><input type="number" data-rcfg="virtualFndThickMm" value="' + cfg.virtualFndThickMm + '"/></div>'
      + '<div class="bgt-field"><label>水平筋定尺长度 (mm)</label><input type="number" data-rcfg="stockLengthHorizMm" value="' + cfg.stockLengthHorizMm + '"/></div>'
      + '<div class="bgt-field"><label>水平筋套筒最小直径 (mm)</label><input type="number" data-rcfg="horizMechMinDia" value="' + cfg.horizMechMinDia + '"/></div>'
      + '<div class="bgt-field"><label>竖向筋电渣焊最小直径 (mm)</label><input type="number" data-rcfg="vertWeldMinDia" value="' + cfg.vertWeldMinDia + '"/></div>'
      + '<div class="bgt-field"><label>竖向筋套筒最小直径 (mm)</label><input type="number" data-rcfg="vertMechMinDia" value="' + cfg.vertMechMinDia + '"/></div>'
      + '<div class="bgt-field"><label>箍筋 135° 弯钩口径</label><select data-rcfg="stirrupHookMode"><option value="gtj_exact"' + (cfg.stirrupHookMode === "gtj_exact" ? " selected" : "") + '>GTJ2021+ 精确 (12.89d / 11.90d)</option><option value="classic_11_9d"' + (cfg.stirrupHookMode === "classic_11_9d" ? " selected" : "") + '>经典定额 11.9d</option></select></div>'
      + '<div class="bgt-field"><label>墙身拉筋布置方式</label><select data-rcfg="wallTieLayout"><option value="plum"' + (cfg.wallTieLayout === "plum" ? " selected" : "") + '>梅花双向错位 (广联达默认)</option><option value="rect"' + (cfg.wallTieLayout === "rect" ? " selected" : "") + '>矩形布置</option></select></div>'
      + '<div class="bgt-field"><label>有梁板梁高混凝土扣减</label><select data-rcfg="concBeamSlabRule"><option value="beam_to_slab_bot"' + (cfg.concBeamSlabRule === "beam_to_slab_bot" ? " selected" : "") + '>梁高算至板底 (GB 50854 默认)</option><option value="beam_full_h"' + (cfg.concBeamSlabRule === "beam_full_h" ? " selected" : "") + '>梁按全高计</option></select></div>'
      + '<div class="bgt-field"><label>计入板/基础措施马凳筋</label><select data-rcfg="includeMeasureBars"><option value="true"' + (cfg.includeMeasureBars ? " selected" : "") + '>是（含措施筋）</option><option value="false"' + (!cfg.includeMeasureBars ? " selected" : "") + '>否（仅对设计筋）</option></select></div>'
      + '</div></div></div>';

    document.body.appendChild(mask);
    mask.onclick = function (ev) { if (ev.target === mask) { mask.remove(); } };
    $("bgtCfgClose").onclick = function () { mask.remove(); };

    Array.prototype.forEach.call(mask.querySelectorAll("[data-rcfg]"), function (el) {
      el.onchange = function () {
        var k = el.getAttribute("data-rcfg");
        var v = el.value;
        if (v === "true" || v === "false") { cfg[k] = (v === "true"); }
        else if (el.type === "number") { cfg[k] = Number(v) || 0; }
        else { cfg[k] = v; }
        recompute(true);
        syncRibbonControls();
        renderAll();
      };
    });

    Array.prototype.forEach.call(mask.querySelectorAll("[data-bgt-rpreset]"), function (b) {
      b.onclick = function () {
        var pr = b.getAttribute("data-bgt-rpreset");
        var D = (host && host.getD && host.getD()) || {};
        if (pr === "gtj") { D.takeoffCfg = RT.defaultConfig({ lengthMode: "budget_outer", foundationScope: "withDowels" }); }
        else if (pr === "shop") { D.takeoffCfg = RT.defaultConfig({ lengthMode: "shop_centerline" }); }
        else if (pr === "super") { D.takeoffCfg = RT.defaultConfig({ foundationScope: "superOnly" }); }
        mask.remove();
        recompute(true);
        syncRibbonControls();
        renderAll();
      };
    });
  }

  function downloadBlob(content, filename, mime) {
    if (typeof document === "undefined" || typeof Blob === "undefined") { return; }
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 200);
  }

  function bindRibbonOnce() {
    if (bound || typeof document === "undefined") { return; }
    bound = true;

    // 监听全局暗色 / 浅色主题切换，实时重绘左上角平面布置图画布
    if (typeof MutationObserver !== "undefined" && document.body && !themeObs) {
      themeObs = new MutationObserver(function () {
        if (document.body.classList.contains("budget-mode") && state.view === "details" && !state.split3D) {
          drawBudgetFloorPlan();
        }
      });
      themeObs.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    }

    var btnRun = $("rib-bgt-run");
    if (btnRun) { btnRun.onclick = function () { recompute(true); renderAll(); }; }

    var seg = $("rib-bgt-views");
    if (seg) {
      Array.prototype.forEach.call(seg.querySelectorAll("button[data-bgt-view]"), function (b) {
        b.onclick = function () {
          state.view = b.getAttribute("data-bgt-view");
          if (state.view !== "details") { state.split3D = false; }
          syncRibbonControls();
          renderAll();
        };
      });
    }

    var sc = $("rib-bgt-scope");
    if (sc) { sc.onchange = function () { getCfg().foundationScope = sc.value; recompute(true); renderAll(); }; }
    var lm = $("rib-bgt-lenmode");
    if (lm) { lm.onchange = function () { getCfg().lengthMode = lm.value; recompute(true); renderAll(); }; }
    var st = $("rib-bgt-stock");
    if (st) { st.onchange = function () { getCfg().stockLengthHorizMm = Number(st.value) || 0; recompute(true); renderAll(); }; }

    var btn3d = $("rib-bgt-3dlink");
    if (btn3d) {
      btn3d.onclick = function () {
        state.split3D = !state.split3D;
        if (state.split3D) { state.view = "details"; }
        syncRibbonControls();
        renderAll();
      };
    }

    var btnCfg = $("rib-bgt-cfg");
    if (btnCfg) { btnCfg.onclick = openConfigModal; }

    var btnLock = $("rib-bgt-lock");
    if (btnLock) {
      btnLock.onclick = function () {
        if (!state.takeoffRes) { return; }
        state.baselineRes = JSON.parse(JSON.stringify(state.takeoffRes));
        state.baselineName = "基准 (" + fx(state.takeoffRes.totals.rebarTotalTon, 1) + "t · ¥" + fx(state.takeoffRes.budget.totalDirectWan, 1) + "万)";
        syncRibbonControls();
        renderAll();
      };
    }

    var btnXls = $("rib-bgt-xls");
    if (btnXls) {
      btnXls.onclick = function () {
        var RT = getRT();
        if (!state.takeoffRes || !RT) { return; }
        downloadBlob(RT.exportExcelXML(state.takeoffRes), "FrameLab_钢筋算量与预算清单.xls", "application/vnd.ms-excel;charset=utf-8");
      };
    }

    var btnHtml = $("rib-bgt-html");
    if (btnHtml) {
      btnHtml.onclick = function () {
        var RT = getRT();
        if (!state.takeoffRes || !RT) { return; }
        var html = RT.exportStandaloneReportHTML(state.takeoffRes);
        var w = window.open("", "_blank");
        if (w) { w.document.write(html); w.document.close(); }
        else { downloadBlob(html, "FrameLab_预算与计算式手册.html", "text/html;charset=utf-8"); }
      };
    }

    // 键盘 ↑/↓ 巡检构件
    document.addEventListener("keydown", function (ev) {
      if (!document.body.classList.contains("budget-mode") || state.view !== "details") { return; }
      if (ev.target && (ev.target.tagName === "INPUT" || ev.target.tagName === "SELECT")) { return; }
      if (ev.key !== "ArrowUp" && ev.key !== "ArrowDown") { return; }
      var comps = getFilteredComponents();
      if (!comps.length) { return; }
      var idx = comps.findIndex(function (c) { return c.compId === state.selectedCompId; });
      if (ev.key === "ArrowDown") { idx = (idx + 1) % comps.length; }
      else { idx = (idx - 1 + comps.length) % comps.length; }
      ev.preventDefault();
      selectComponent(comps[idx].compId, false);
    });
  }

  function renderAll() {
    renderSidePane();
    renderStage();
  }

  return {
    mount: function (h) {
      host = h;
      bindRibbonOnce();
    },
    onActivate: function () {
      bindRibbonOnce();
      recompute(false);
      syncRibbonControls();
      renderAll();
    },
    refresh: function (force) {
      recompute(force !== false);
      syncRibbonControls();
      renderAll();
    },
    getTakeoffRes: function () {
      return state.takeoffRes;
    },
    openWorkspace: function (view) {
      if (view) { state.view = view; }
      if (host && host.setMenu) { host.setMenu("budget"); }
      else { this.onActivate(); }
    },
    openForComponent: function (compId, memberId) {
      state.view = "details";
      state.selectedCompId = compId || state.selectedCompId;
      if (!compId && memberId != null && state.takeoffRes && state.takeoffRes.indexByMemberId) {
        var idx = state.takeoffRes.indexByMemberId[String(memberId)];
        if (idx) { state.selectedCompId = idx.compId; }
      }
      var comp = state.takeoffRes && getAllDisplayComponents().find(function (c) { return c.compId === state.selectedCompId; });
      if (comp && comp.storyNo > 0) { state.planStoryNo = comp.storyNo; }
      if (host && host.setMenu) { host.setMenu("budget"); }
      else { this.onActivate(); }
    },
    onCanvasSelectMember: function (memberId) {
      if (!state.takeoffRes || !state.takeoffRes.indexByMemberId) { return; }
      var idx = state.takeoffRes.indexByMemberId[String(memberId)];
      if (idx) { selectComponent(idx.compId, true); }
    }
  };
});
