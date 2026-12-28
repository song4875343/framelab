/**
 * FrameLab 一级菜单「预算」交互工作台控制器 (FrameBudgetUI)
 * 并列 raft_ui.js，负责专属 Ribbon、左侧构件导航树、双态舞台、三维画布复用联动、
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

  var host = null;
  var bound = false;
  var state = {
    view: "overview",          // "overview" | "gradeDia" | "byStory" | "details" | "compare"
    split3D: false,            // 👁 三维联动开关
    search: "",
    catFilter: "all",          // "all" | "beam" | "col" | "wall" | "slab" | "foundation"
    storyFilter: "all",
    diaFilter: null,           // e.g. 20
    selectedCompId: null,
    selectedBarNo: null,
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

  function getRT() {
    return (typeof globalThis !== "undefined" && globalThis.FrameRebarTakeoff) || null;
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
    state.takeoffRes = RT.computeBuildingTakeoff(ctx, getCfg(), getPriceCfg());
    state.lastFingerprint = fp;
    if (host.onTakeoffUpdated) { host.onTakeoffUpdated(state.takeoffRes); }
    if (!state.selectedCompId && state.takeoffRes.components.length) {
      state.selectedCompId = state.takeoffRes.components[0].compId;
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
      btn3d.classList.toggle("on", state.split3D || state.view === "details");
    }
    var btnLock = $("rib-bgt-lock");
    if (btnLock) {
      btnLock.textContent = state.baselineRes ? ("📌 已锁基准") : "📌 锁为基准";
    }
  }

  function syncSplitLayoutClass() {
    if (typeof document === "undefined") { return; }
    var useSplit = Boolean(state.takeoffRes && (state.view === "details" || state.split3D));
    document.body.classList.toggle("budget-3d-split", useSplit);
    if (useSplit && host && host.onResizeCanvas) {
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
      pane.innerHTML = '<div style="padding:16px;font-size:12px;color:var(--muted,#94a3b8)">请先运行规范配筋设计，或点击右侧「一键运行全过程并生成预算」。</div>';
      return;
    }
    var tot = state.takeoffRes.totals;
    var bud = state.takeoffRes.budget;
    var comps = getFilteredComponents();

    // 按楼层分组树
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
      + '<div class="bgt-tree" id="bgtCompTree">' + (treeHtml || '<div style="padding:12px;text-align:center;font-size:12px;color:var(--muted,#94a3b8)">无匹配构件</div>') + '</div>';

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

  function selectComponent(compId, switchToDetails) {
    state.selectedCompId = compId;
    state.selectedBarNo = null;
    if (switchToDetails && state.view !== "details") {
      state.view = "details";
      syncRibbonControls();
    }
    var comp = state.takeoffRes && state.takeoffRes.components.find(function (c) { return c.compId === compId; });
    if (comp && host && host.highlightComponent) {
      host.highlightComponent(comp);
    }
    renderAll();
  }

  function renderStage() {
    var stage = $("budgetStage");
    if (!stage) { return; }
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

      var svgHtml = comp ? RT.renderComponentLayoutSVG(comp) : '<div style="padding:20px;color:var(--muted)">无构件</div>';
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
        ? '<button type="button" class="bgt-btn" id="bgtBackDesignBtn">🔧 返回设计微调配筋/截面</button>'
        : '';

      stage.innerHTML = '<div class="bgt-svg-pane">'
        + '<div class="bgt-sec-head" style="margin-top:0"><h3>' + esc(comp ? (comp.storyLabel + ' · ' + comp.code + ' (' + comp.dimText + ', ' + comp.concGrade + ')') : '构件排布详图') + '</h3><div class="bgt-actions">' + backDesignBtn + '</div></div>'
        + (comp && comp.pingfaSummary ? ('<div style="font-size:11.5px;color:var(--muted,#94a3b8);margin-bottom:4px">平法：' + esc(comp.pingfaSummary) + '</div>') : '')
        + svgHtml
        + '</div>'
        + '<div class="bgt-table-pane">'
        + staleHtml
        + '<div class="bgt-sec-head" style="margin-top:0"><h3>构件钢筋拆分与计算式明细表（共 ' + (comp ? comp.bars.length : 0) + ' 号 · 合计 ' + fx(comp ? comp.rebarTotalKg : 0, 2) + ' kg · 砼净量 ' + fx(comp ? comp.concNetVolM3 : 0, 2) + ' m³）</h3></div>'
        + derivHtml
        + '<table class="rt-tbl"><thead><tr><th style="width:42px">编号</th><th>钢筋部位与中文计算式</th><th style="width:72px">规格</th><th style="width:134px">钢筋简图</th><th style="width:68px">单长(mm)</th><th style="width:52px">根数</th><th style="width:72px">重量(kg)</th><th style="width:74px">接头</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>'
        + '</div>';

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
        + '<label>钢筋损耗% <input type="number" step="0.5" min="0" max="10" style="width:52px" id="bgtInRLoss" value="' + pCfg.rebarLossPct + '"/></label>'
        + '<label>砼损耗% <input type="number" step="0.5" min="0" max="10" style="width:52px" id="bgtInCLoss" value="' + pCfg.concLossPct + '"/></label>'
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
