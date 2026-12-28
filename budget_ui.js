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

    // 若修正了楼层归属，同步重算 res.byStory 保证分层含钢表与左侧树完全一致
    if (storyChanged && Array.isArray(res.byStory)) {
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
    if (!state.selectedCompId && state.takeoffRes.components.length) {
      // 优先选中首根梁构件，便于打开构件分拆即看到平面图梁号高亮与梁立面拆解
      var firstBeam = state.takeoffRes.components.find(function (c) { return c.category === "beam"; });
      var firstComp = firstBeam || state.takeoffRes.components[0];
      state.selectedCompId = firstComp.compId;
      state.planStoryNo = firstComp.storyNo;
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

  function getFilteredComponents() {
    if (!state.takeoffRes) { return []; }
    var q = state.search.trim().toLowerCase();
    return (state.takeoffRes.components || []).filter(function (c) {
      if (state.catFilter !== "all" && c.category !== state.catFilter) { return false; }
      if (state.storyFilter !== "all" && String(c.storyNo) !== String(state.storyFilter)) { return false; }
      if (state.diaFilter != null) {
        var hasD = (c.bars || []).some(function (b) { return Number(b.dia) === Number(state.diaFilter); });
        if (!hasD) { return false; }
      }
      if (q) {
        var hay = (c.code + " " + c.storyLabel + " " + c.subType + " " + c.dimText).toLowerCase();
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

    var bySt = {};
    var stOrder = [];
    comps.forEach(function (c) {
      var k = String(c.storyNo);
      if (!bySt[k]) { bySt[k] = { storyNo: c.storyNo, label: c.storyLabel, wtKg: 0, items: [] }; stOrder.push(k); }
      bySt[k].wtKg += c.rebarTotalKg;
      bySt[k].items.push(c);
    });
    stOrder.sort(function (a, b) { return Number(b) - Number(a); });

    var treeHtml = stOrder.map(function (k) {
      var g = bySt[k];
      var col = !!state.collapsedStories[k];
      var itemsHtml = col ? "" : g.items.map(function (c) {
        var act = c.compId === state.selectedCompId;
        return '<div class="bgt-tree-item' + (act ? ' active' : '') + '" data-bgt-comp="' + esc(c.compId) + '">'
          + '<span>' + (act ? '● ' : '○ ') + esc(c.code) + ' <small style="opacity:.7">' + esc(c.dimText) + '</small></span>'
          + '<span class="bgt-tree-wt">' + fx(c.rebarTotalKg, 1) + ' kg</span></div>';
      }).join("");
      return '<div class="bgt-tree-story" data-bgt-story-toggle="' + esc(k) + '">'
        + '<span>' + (col ? '▶ ' : '▼ ') + esc(g.label) + ' (' + g.items.length + ')</span>'
        + '<span>' + fx(g.wtKg / 1000, 2) + ' t</span></div>' + itemsHtml;
    }).join("");

    var cats = [
      { id: "all", lbl: "全部" }, { id: "beam", lbl: "梁" }, { id: "col", lbl: "柱" },
      { id: "wall", lbl: "墙" }, { id: "slab", lbl: "板" }, { id: "foundation", lbl: "基础" }
    ];
    var chipsHtml = cats.map(function (c) {
      return '<button type="button" class="bgt-chip' + (state.catFilter === c.id ? ' active' : '') + '" data-bgt-cat="' + c.id + '">' + c.lbl + '</button>';
    }).join("") + (state.diaFilter != null ? ('<button type="button" class="bgt-chip active" data-bgt-clear-dia="1">C' + state.diaFilter + ' ✕</button>') : "");

    pane.innerHTML = '<div class="bgt-side-kpis">'
      + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">全楼钢筋</div><div class="bgt-skpi-val">' + fx(tot.rebarTotalTon, 2) + ' t</div><div class="bgt-skpi-sub">' + fx(tot.rebarKgPerM2, 1) + ' kg/m²</div></div>'
      + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">主体造价</div><div class="bgt-skpi-val">¥' + fx(bud.totalDirectWan, 1) + '万</div><div class="bgt-skpi-sub">' + fx(bud.costPerM2Yuan, 0) + ' 元/m²</div></div>'
      + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">混凝土净量</div><div class="bgt-skpi-val">' + fx(tot.concNetVolM3, 1) + ' m³</div><div class="bgt-skpi-sub">折算 ' + fx(tot.concM3PerM2 * 100, 1) + ' cm</div></div>'
      + '<div class="bgt-skpi"><div class="bgt-skpi-lbl">套筒 / 电渣焊</div><div class="bgt-skpi-val">' + fmtInt(tot.couplersTotal) + ' / ' + fmtInt(tot.weldsTotal) + '</div><div class="bgt-skpi-sub">定尺 ' + (getCfg().stockLengthHorizMm / 1000) + 'm</div></div>'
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
    var comp = state.takeoffRes && state.takeoffRes.components.find(function (c) { return c.compId === compId; });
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
      var slComp = (state.takeoffRes.components || []).find(function (c) {
        return c.category === "slab" && Number(c.storyNo) === Number(state.planStoryNo);
      });
      if (slComp) { cid = slComp.compId; }
    }
    if (!cid) { return null; }
    return (state.takeoffRes.components || []).find(function (c) { return c.compId === cid; }) || null;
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

    var selComp = state.takeoffRes && (state.takeoffRes.components || []).find(function (c) { return c.compId === state.selectedCompId; });
    var selMemSet = {};
    var selAreaSet = {};
    if (selComp) {
      (selComp.memberIds || []).forEach(function (id) { selMemSet[String(id)] = true; });
      (selComp.areaIds || []).forEach(function (id) { selAreaSet[String(id)] = true; });
    }
    var hovComp = state.planHoverCompId && state.takeoffRes && (state.takeoffRes.components || []).find(function (c) { return c.compId === state.planHoverCompId; });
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

    // 2. 楼板轮廓
    (scene.slabs || []).forEach(function (sl) {
      if (!sl.pts || sl.pts.length < 3) { return; }
      var isSel = (sl.areaId != null && selAreaSet[String(sl.areaId)]) || (selComp && selComp.category === "slab" && Number(selComp.storyNo) === Number(state.planStoryNo));
      var isHov = sl.areaId != null && hovAreaSet[String(sl.areaId)];
      g.beginPath();
      sl.pts.forEach(function (p, i) {
        var sx = tf.toX(p.x), sy = tf.toY(p.y);
        if (i === 0) { g.moveTo(sx, sy); } else { g.lineTo(sx, sy); }
      });
      g.closePath();
      g.fillStyle = isSel ? pal.selGlow : (isHov ? pal.hovGlow : pal.slabFill);
      g.fill();
      g.strokeStyle = isSel ? pal.selStroke : pal.slabStroke;
      g.lineWidth = isSel ? 1.5 : 0.8;
      g.stroke();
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

    // 5. 框架柱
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
    });

    // 6. 简化平法标注：仅显示梁号（连续梁按构件归并到代表跨居中显示，避免满屏重叠；选中梁置顶高亮）
    var idxMem = (state.takeoffRes && state.takeoffRes.indexByMemberId) || {};
    var compById = {};
    ((state.takeoffRes && state.takeoffRes.components) || []).forEach(function (c) { compById[c.compId] = c; });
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
      var comp = comps.find(function (c) { return c.compId === state.selectedCompId; }) || comps[0] || state.takeoffRes.components[0];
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

      var svgHtml = comp ? makeResponsiveSvg((comp.category === "beam" && comp.elevLayoutModel && comp.elevLayoutModel.spans && comp.elevLayoutModel.spans.length) ? renderBudgetBeamElevationSVG(comp) : RT.renderComponentLayoutSVG(comp)) : '<div style="padding:20px;color:var(--tx-3)">无构件</div>';
      var derivHtml = "";
      if (comp && state.selectedBarNo != null) {
        var bObj = (comp.bars || []).find(function (b) { return b.barNo === state.selectedBarNo; });
        if (bObj) { derivHtml = RT.renderBarDerivationHTML(bObj, comp, state.takeoffRes); }
      }

      var rowsHtml = comp ? (comp.bars || []).map(function (b) {
        return '<tr data-bgt-bar="' + b.barNo + '">'
          + '<td style="text-align:center">#' + b.barNo + '</td>'
          + '<td><b>' + esc(b.roleLabel) + '</b> <button type="button" class="bgt-btn" style="padding:1px 5px;font-size:10.5px;margin-left:4px" data-bgt-deriv="' + b.barNo + '">🔍 拆解</button>'
          + '<div class="rt-formula">↳ 计算式：' + esc(b.formula) + '</div>'
          + '<div class="rt-clause">↳ 依据：' + esc(b.clause) + '</div></td>'
          + '<td style="text-align:center">' + esc(b.specText) + '</td>'
          + '<td style="text-align:center">' + RT.renderBarShapeSVG(b) + '</td>'
          + '<td style="text-align:right">' + fmtInt(b.singleLenMm) + '</td>'
          + '<td style="text-align:right">' + fmtInt(b.count) + '</td>'
          + '<td style="text-align:right"><b>' + fx(b.weightKg, 2) + '</b></td>'
          + '<td style="text-align:center">' + (b.couplers ? ('套筒×' + b.couplers) : (b.welds ? ('电渣焊×' + b.welds) : '—')) + '</td>'
          + '</tr>';
      }).join("") : "";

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
        + '      <div class="bgt-plan-bar-left"><b>' + esc(comp ? (comp.storyLabel + ' · ' + comp.code + ' (' + comp.dimText + ', ' + comp.concGrade + ')') : '构件排布详图') + '</b></div>'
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
        + '<div class="bgt-sec-head" style="margin-top:0"><h3>构件钢筋拆分与计算式明细表（共 ' + (comp ? comp.bars.length : 0) + ' 号 · 合计 ' + fx(comp ? comp.rebarTotalKg : 0, 2) + ' kg · 砼净量 ' + fx(comp ? comp.concNetVolM3 : 0, 2) + ' m³）</h3></div>'
        + derivHtml
        + '<table class="rt-tbl"><thead><tr><th style="width:42px">编号</th><th>钢筋部位与中文计算式</th><th style="width:72px">规格</th><th style="width:134px">钢筋简图</th><th style="width:68px">单长(mm)</th><th style="width:52px">根数</th><th style="width:72px">重量(kg)</th><th style="width:74px">接头</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>'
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
      var bdBtn = $("bgtBackDesignBtn");
      if (bdBtn && comp && comp.memberIds && comp.memberIds.length) {
        bdBtn.onclick = function () {
          if (host && host.openDesignForMember) { host.openDesignForMember(comp.memberIds[0]); }
        };
      }
    } else if (state.view === "overview") {
      var priceRows = (bud.lineItems || []).map(function (it) {
        return '<tr' + (it.excluded ? ' style="opacity:.55"' : '') + '>'
          + '<td>' + esc(it.group) + '</td><td>' + esc(it.label) + '</td><td style="text-align:center">' + esc(it.unit) + '</td>'
          + '<td style="text-align:right">' + fx(it.netQty, it.unit === "个" ? 0 : 2) + '</td>'
          + '<td style="text-align:right">' + fx(it.billedQty, it.unit === "个" ? 0 : 2) + '</td>'
          + '<td style="text-align:right"><input type="number" step="any" class="rt-price-in" data-bgt-price="' + esc(it.key) + '" value="' + it.unitPrice + '"/></td>'
          + '<td style="text-align:right"><b>¥ ' + fmtInt(it.amountYuan) + '</b></td></tr>';
      }).join("");

      stage.innerHTML = staleHtml
        + '<div class="bgt-kpi-row">'
        + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">全楼钢筋净重 / 单方含钢量</div><div class="bgt-kpi-val">' + fx(tot.rebarTotalTon, 2) + ' t <small>(' + fx(tot.rebarKgPerM2, 1) + ' kg/m²)</small></div><div class="bgt-kpi-sub">梁' + fx(state.takeoffRes.byCategory.beam.pct, 0) + '% · 柱' + fx(state.takeoffRes.byCategory.col.pct, 0) + '% · 墙' + fx(state.takeoffRes.byCategory.wall.pct, 0) + '% · 板' + fx(state.takeoffRes.byCategory.slab.pct, 0) + '%</div></div>'
        + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">混凝土净体积 / 折算厚度</div><div class="bgt-kpi-val">' + fx(tot.concNetVolM3, 1) + ' m³ <small>(' + fx(tot.concM3PerM2 * 100, 1) + ' cm)</small></div><div class="bgt-kpi-sub">三维扣减节点重叠 ' + fx(Math.max(0, tot.concRawVolM3 - tot.concNetVolM3), 1) + ' m³</div></div>'
        + '<div class="bgt-kpi-card"><div class="bgt-kpi-lbl">模板接触面积 / 含模量</div><div class="bgt-kpi-val">' + fmtInt(tot.formworkAreaM2) + ' m² <small>(' + fx(tot.formworkCoeff, 2) + ' m²/m³)</small></div><div class="bgt-kpi-sub">套筒 ' + fmtInt(tot.couplersTotal) + ' 个 · 电渣焊 ' + fmtInt(tot.weldsTotal) + ' 个</div></div>'
        + '<div class="bgt-kpi-card accent"><div class="bgt-kpi-lbl">主体结构直接工程总造价</div><div class="bgt-kpi-val">¥ ' + fx(bud.totalDirectWan, 2) + ' 万元</div><div class="bgt-kpi-sub">单方 ' + fx(bud.costPerM2Yuan, 1) + ' 元/m²（钢筋' + bud.rebarSharePct + '% · 砼' + bud.concSharePct + '%）</div></div>'
        + '</div>'
        + '<div class="bgt-sec-head"><h3>主体结构直接工程费计价表（直接改单价 &lt;2ms 实时刷价）</h3><div class="bgt-actions">'
        + '<label><input type="checkbox" id="bgtChkFw"' + (pCfg.includeFormwork ? ' checked' : '') + '/> 计入模板参考费</label>'
        + '<label>钢筋损耗% <input type="number" step="0.5" min="0" max="10" style="width:52px" class="rt-price-in" id="bgtInRLoss" value="' + pCfg.rebarLossPct + '"/></label>'
        + '<label>砼损耗% <input type="number" step="0.5" min="0" max="10" style="width:52px" class="rt-price-in" id="bgtInCLoss" value="' + pCfg.concLossPct + '"/></label>'
        + '<button type="button" class="bgt-btn" data-bgt-preset="all_in">综合包干价</button>'
        + '<button type="button" class="bgt-btn" data-bgt-preset="material_only">纯主材价</button>'
        + '<button type="button" class="bgt-btn" id="bgtSavePriceTpl">💾 存为本地单价模板</button>'
        + '</div></div>'
        + '<table class="rt-tbl"><thead><tr><th>计价大类</th><th>定额分档子项</th><th>单位</th><th>净工程量</th><th>含损耗量</th><th style="width:108px">综合单价(元)</th><th style="width:120px">合价(元)</th></tr></thead><tbody>' + priceRows + '</tbody>'
        + '<tfoot><tr><td colspan="6" style="text-align:right"><b>主体结构直接工程费合计</b></td><td style="text-align:right"><b>¥ ' + fmtInt(bud.totalDirectYuan) + ' (' + fx(bud.totalDirectWan, 2) + ' 万元)</b></td></tr></tfoot></table>';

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

      stage.innerHTML = staleHtml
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

      stage.innerHTML = staleHtml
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
      var comp = state.takeoffRes && (state.takeoffRes.components || []).find(function (c) { return c.compId === state.selectedCompId; });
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
