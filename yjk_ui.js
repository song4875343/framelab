/* FrameLab YJK 模式 UI 控制器、2D 标准层平面画布与双向转换向导
 * 依赖：window.FrameYJK (yjk_model.js) 及 index.html 暴露的宿主回调 host API。
 */
(function (global) {
  "use strict";

  var host = null; // 由 index.html 通过 FrameYJKUI.init(hostApi) 注入

  var ui = {
    tool: "select",           // "select" | "col" | "beam" | "subbeam" | "wall" | "brace" | "slab" | "slabLoad" | "spaceNode" | "spaceMember" | "spaceArea"
    sel: null,                // { kind: "node"|"col"|"beam"|"wall"|"brace"|"slab"|"spaceNode"|"spaceMember", id, sfId }
    pendingPt: null,          // 两点工具起点 { stdNodeId, x, y } 或 空间层 { ref, x, y, z }
    hoverPt: null,            // 当前鼠标捕捉点 { x, y, snapKind, stdNodeId, label }
    cam: { zoom: 1, px: 0, py: 0 },
    pan: null,                // 拖拽平移状态
    viewTf: null,             // 最近一帧 2D 平面视图坐标变换
    defaults: {
      colB: 0.5, colH: 0.5,
      beamB: 0.3, beamH: 0.6,
      subB: 0.25, subH: 0.45,
      wallT: 0.25,
      slabT: 0.12, slabD: -5.0, slabL: -2.0, slabMode: "twoWay",
      matKey: "C30",
      spaceZ: 14.0
    },
    rebarTarget: null,        // { kind: "story", storyId } | { kind: "envelope", stdFloorId }
    rebarLayers: { grid: true, slab: true, wall: true, beam: true, col: true, joint: true },
    lastRebarScene: null,
    selRebarMemberId: null,
    selRebarAreaId: null,
    lastSummaryMsg: ""
  };

  function $(id) { return document.getElementById(id); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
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

  function isDesignPlanActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    return tgt.kind === "std" && (D.view === "design" || D.menu === "design");
  }

  function isPlan2DActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    return tgt.kind === "std" && (D.menu === "model" || D.menu === "load" || D.menu === "design" || D.view === "design");
  }

  function isSpaceEditActive() {
    if (!isYJK() || !host) { return false; }
    var D = host.getD();
    var tgt = getActiveTarget();
    return tgt.kind === "space" && (D.menu === "model" || D.menu === "load");
  }

  function matFromKey(key) {
    var mats = (host && host.getMaterials && host.getMaterials()) || {};
    var m = mats[key];
    if (m) { return { label: key, E: m.E, nu: m.nu }; }
    if (key === "Q345" || key === "Q235") { return { label: key, E: 2.06e8, nu: 0.30 }; }
    if (key === "C40") { return { label: "C40", E: 3.25e7, nu: 0.20 }; }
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
    var showMgr = yjk && (D.menu === "model" || D.menu === "load");
    if (mgr) {
      mgr.classList.toggle("hidden", !showMgr);
      if (showMgr) { renderManagerPanel(); }
    }
    // YJK 标准层平面建模时，隐藏底部冗余的自由模式节点/杆件面板与子标签，避免误操作与重复堆叠
    var tgtCur = getActiveTarget();
    var hideFreeModelPane = yjk && D.menu === "model" && tgtCur.kind === "std";
    var mSub = $("modelSubTabs");
    if (mSub && D.menu === "model") { mSub.classList.toggle("hidden", hideFreeModelPane); }
    var pMod = $("pane-model");
    if (pMod && D.menu === "model") { pMod.classList.toggle("hidden", hideFreeModelPane); }
    // 顶部全局「选择」按钮同步高亮状态
    var selBtn = document.querySelector('#ribbonBar button[data-rmode="select"]');
    if (selBtn && yjk && (D.menu === "model" || D.menu === "load")) {
      selBtn.classList.toggle("active", ui.tool === "select");
    }
    // 将 0号窗 标牌准确同步为当前视图内容
    var w0 = $("wtag0");
    if (w0 && yjk) {
      var tgt = tgtCur;
      if (plan2d) {
        if (isDesignPlanActive()) {
          w0.textContent = "YJK 平面配筋简图";
        } else {
          var sf = getActiveStdFloor();
          w0.textContent = "YJK 平面 · " + (sf ? sf.name : "标准层");
        }
      } else if (tgt.kind === "space") {
        w0.textContent = "YJK 空间层 (3D)";
      } else {
        var wk0 = (D.winAssign && D.winAssign[0]) || "persp";
        if (wk0 === "plan") { w0.textContent = "0号 平面 Z=" + Number(D.planeZ || 0).toFixed(1) + "m"; }
        else if (wk0 === "secX") { w0.textContent = "0号 X向剖面 Y=" + Number(D.secY0 || 0).toFixed(1); }
        else if (wk0 === "secY") { w0.textContent = "0号 Y向剖面 X=" + Number(D.secX0 || 0).toFixed(1); }
        else { w0.textContent = "YJK 全楼 3D"; }
      }
    }
  }

  function refreshYjkRibbonState() {
    var tgt = getActiveTarget();
    var scopeBtns = document.querySelectorAll("#yjkViewScope button[data-yscope]");
    for (var i = 0; i < scopeBtns.length; i++) {
      scopeBtns[i].classList.toggle("active", scopeBtns[i].getAttribute("data-yscope") === tgt.kind);
    }
    var planTools = $("yjkPlanTools");
    var spaceTools = $("yjkSpaceTools");
    if (planTools) { planTools.classList.toggle("hidden", tgt.kind !== "std"); }
    if (spaceTools) { spaceTools.classList.toggle("hidden", tgt.kind !== "space"); }

    var tBtns = document.querySelectorAll("#yjkRibStrip button[data-ytool], #yjkLoadStrip button[data-ytool], #yjkManagerCard button[data-ytool]");
    for (var j = 0; j < tBtns.length; j++) {
      tBtns[j].classList.toggle("active", tBtns[j].getAttribute("data-ytool") === ui.tool);
    }
    var selBtn = document.querySelector('#ribbonBar button[data-rmode="select"]');
    if (selBtn && isYJK()) {
      selBtn.classList.toggle("active", ui.tool === "select");
    }
  }

  function setTool(tool) {
    ui.tool = tool || "select";
    ui.pendingPt = null;
    refreshYjkRibbonState();
    updateStatusTip();
    if (host) { host.draw(); }
  }

  function setViewTarget(kind, id) {
    var proj = getProj();
    if (!proj) { return; }
    if (kind === "std") {
      var sfId = id || (proj.stdFloors[0] && proj.stdFloors[0].id);
      proj.activeViewTarget = { kind: "std", id: sfId };
      if (ui.tool.indexOf("space") === 0) { ui.tool = "select"; }
    } else if (kind === "space") {
      proj.activeViewTarget = { kind: "space", id: "space" };
      if (ui.tool !== "select" && ui.tool.indexOf("space") !== 0) { ui.tool = "select"; }
      // 切到空间层时把 0号主窗设为 persp 便于 3D 捕捉
      var D = host.getD();
      D.winAssign = ["persp", "plan", "secX", "secY"];
    } else {
      proj.activeViewTarget = { kind: "assembly3d", id: "all" };
      ui.tool = "select";
      var D2 = host.getD();
      D2.winAssign = ["persp", "plan", "secX", "secY"];
    }
    ui.pendingPt = null;
    ui.sel = null;
    if (kind === "std") {
      // 标准层平面编辑：0号大窗为 2D 平面，1号小窗为全楼 3D 透视联动，2/3号为立面
      var D3 = host.getD();
      D3.winAssign = ["plan", "persp", "secX", "secY"];
      fitPlanView();
    }
    syncYJKChrome();
    if (host) { host.draw(); }
  }

  function updateStatusTip() {
    var el = $("status-help");
    if (!el || !isYJK()) { return; }
    var tips = {
      select: "YJK 模式：点击选择柱/梁/墙/板查看或修改属性（含端部铰接释放与偏心）；滚轮缩放，中键/右键拖拽平移",
      col: "布柱：点击轴网交点或任意点放置柱（再次点击更新截面）",
      beam: "布梁：依次点击两个节点/轴网交点生成梁（右键或 Esc 结束；选中后可设端部铰接释放）",
      wall: "布剪力墙：依次点击两点生成全层高剪力墙（真 6DOF 壳）",
      brace: "布层内斜撑：点击起点(层底)与终点(层顶)生成斜撑",
      slab: "生成楼板：点击梁/墙围合房间内部自动识别生成楼板，或点顶部「楼板」",
      slabLoad: "楼面荷载：点击楼板施加当前恒/活载（自动按 45°/单向板导荷到梁，或选有限元壳板）",
      spaceNode: "空间层节点：在 3D 视图点击放置空间节点（标高取下方空间标高 Z）",
      spaceMember: "空间层杆件：点击任意楼层节点（自动建立 AnchorRef 随层高联动）或空间节点连杆"
    };
    el.textContent = tips[ui.tool] || tips.select;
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

    // 荷载菜单下：仅展示紧凑的「标准层楼面荷载」速控条（不显示建模布置工具、默认截面与楼层管理）
    if (D.menu === "load") {
      var sfCur = getActiveStdFloor();
      var hl = [];
      hl.push('<div class="sec-head"><span class="sec-ttl">YJK 楼面荷载</span>');
      hl.push('<span class="sec-acts"><button type="button" class="ibtn' + (ui.tool === "slabLoad" ? " active" : "") + '" data-ytool="slabLoad" title="点击楼板施加恒/活载">↓ 点板布载</button></span></div>');
      hl.push('<div class="sec-body">');
      hl.push('<div class="inline-row" style="gap:6px;margin-bottom:5px"><span style="font-size:11px;color:var(--tx-2);white-space:nowrap">标准层</span>');
      hl.push('<select id="yjk-load-sf" style="flex:1;height:24px;font-size:11.5px">');
      (proj.stdFloors || []).forEach(function (sf) {
        hl.push('<option value="' + esc(sf.id) + '"' + (sfCur && sfCur.id === sf.id ? " selected" : "") + '>' + esc(sf.name) + '</option>');
      });
      hl.push('</select></div>');
      hl.push('<div class="grid2">');
      hl.push('<label>板恒 D(kN/m²)<input type="number" step="0.5" id="yd-slabd" value="' + ui.defaults.slabD + '"></label>');
      hl.push('<label>板活 L(kN/m²)<input type="number" step="0.5" id="yd-slabl" value="' + ui.defaults.slabL + '"></label>');
      hl.push('</div>');
      // 若平面已选中某块楼板或某根梁，允许就地修改其荷载
      if (ui.sel && sfCur && ui.sel.kind === "slab") {
        var slL = sfCur.slabs.filter(function (s) { return s.id === ui.sel.id; })[0];
        if (slL) {
          hl.push('<div class="yjk-ctx-box" style="margin-top:6px"><div class="yjk-ctx-ttl">已选楼板 · ' + esc(slL.id) + '</div>');
          hl.push('<div class="grid2">');
          hl.push('<label>恒载 D<input type="number" step="0.5" id="yp-sl-d" value="' + num(slL.loads && slL.loads.D, -5) + '"></label>');
          hl.push('<label>活载 L<input type="number" step="0.5" id="yp-sl-l" value="' + num(slL.loads && slL.loads.L, -2) + '"></label>');
          hl.push('<label>板厚 t<input type="number" step="0.01" id="yp-sl-t" value="' + num(slL.t, 0.12) + '"></label>');
          hl.push('<label>导荷<select id="yp-sl-mode">' +
            '<option value="twoWay"' + (slL.loadMode === "twoWay" ? " selected" : "") + '>双向45°</option>' +
            '<option value="oneWayX"' + (slL.loadMode === "oneWayX" ? " selected" : "") + '>单向X</option>' +
            '<option value="oneWayY"' + (slL.loadMode === "oneWayY" ? " selected" : "") + '>单向Y</option>' +
            '<option value="femShell"' + (slL.loadMode === "femShell" ? " selected" : "") + '>壳板</option>' +
            '</select></label>');
          hl.push('</div><button type="button" class="ibtn pri" id="yp-apply-sl" style="width:100%;margin-top:5px">应用楼板荷载</button></div>');
        }
      }
      hl.push('</div>');
      box.innerHTML = hl.join("");
      var sfSel = $("yjk-load-sf");
      if (sfSel) {
        sfSel.addEventListener("change", function () { setViewTarget("std", this.value); });
      }
      bindManagerEvents();
      return;
    }

    var cStats = (host && host.getCompileStats && host.getCompileStats()) || null;

    // 统计每个标准层被哪些自然层引用
    var sfUsage = {};
    (proj.storyAssembly || []).forEach(function (st) {
      if (!sfUsage[st.stdFloorId]) { sfUsage[st.stdFloorId] = []; }
      sfUsage[st.stdFloorId].push(st.name);
    });

    function fmtUsage(arr) {
      if (!arr || !arr.length) { return "未组装"; }
      if (arr.length <= 3) { return arr.join(","); }
      return arr[0] + "~" + arr[arr.length - 1] + " (" + arr.length + "层)";
    }

    var h = [];
    h.push('<div class="sec-head"><span class="sec-ttl">YJK 楼层与空间管理</span>');
    h.push('<span class="sec-acts"><button type="button" class="ibtn pri" id="yjk-btn-assembly" title="编辑自然层组装表与层高">⚙ 组装表</button></span></div>');
    h.push('<div class="sec-body">');

    if (ui.lastSummaryMsg) {
      h.push('<div class="yjk-banner">' + esc(ui.lastSummaryMsg) + '</div>');
    }

    // 标准层列表
    h.push('<div class="yjk-list-ttl">标准层模板（点击切入 2D 平面）</div>');
    h.push('<div class="yjk-floor-list">');
    (proj.stdFloors || []).forEach(function (sf) {
      var active = tgt.kind === "std" && tgt.id === sf.id;
      var used = fmtUsage(sfUsage[sf.id]);
      h.push('<div class="yjk-floor-item' + (active ? ' active' : '') + '" data-ysf="' + esc(sf.id) + '">');
      h.push('<span class="yjk-dot" style="background:' + esc(sf.color || "#60a5fa") + '"></span>');
      h.push('<div class="yjk-fi-main"><div class="yjk-fi-name">' + esc(sf.name) + '</div>');
      h.push('<div class="yjk-fi-sub">' + sf.columns.length + '柱 · ' + sf.beams.length + '梁 · ' + sf.walls.length + '墙 · ' + sf.slabs.length + '板</div></div>');
      h.push('<span class="yjk-fi-badge" title="关联自然层">' + esc(used) + '</span>');
      h.push('</div>');
    });

    // 空间层入口
    var sp = proj.spaceLayer || { visible: true, nodes: [], members: [], areas: [] };
    var spActive = tgt.kind === "space";
    h.push('<div class="yjk-floor-item yjk-space-item' + (spActive ? ' active' : '') + '" data-yspace="1">');
    h.push('<span class="yjk-dot" style="background:#f59e0b"></span>');
    h.push('<div class="yjk-fi-main"><div class="yjk-fi-name">🌐 空间层 (自由3D/锚定)</div>');
    h.push('<div class="yjk-fi-sub">' + (sp.nodes || []).length + '点 · ' + (sp.members || []).length + '杆 · ' + (sp.areas || []).length + '面</div></div>');
    h.push('<button type="button" class="ibtn ghost yjk-eye" id="yjk-toggle-space" title="显示/隐藏空间层">' + (sp.visible !== false ? "显" : "隐") + '</button>');
    h.push('</div>');
    h.push('</div>');

    // 标准层快捷操作
    h.push('<div class="inline-row" style="margin-top:6px;gap:4px">');
    h.push('<button type="button" class="ibtn" id="yjk-add-sf" style="flex:1">+ 新标准层</button>');
    h.push('<button type="button" class="ibtn" id="yjk-clone-sf" style="flex:1">❐ 复制层</button>');
    h.push('<button type="button" class="ibtn" id="yjk-grid-wiz" style="flex:1">⊞ 轴网向导</button>');
    h.push('</div>');
    h.push('<div class="inline-row" style="margin-top:4px;gap:4px">');
    h.push('<button type="button" class="ibtn" id="yjk-fill-grid" style="flex:1" title="在当前标准层按主轴网一键生成柱、主梁与楼板">⚡ 轴网一键布图</button>');
    h.push('<button type="button" class="ibtn pri" id="yjk-to-free" style="flex:1" title="将当前工程烘焙为自由三维模型以做细致微调">⇄ 转模型模式</button>');
    h.push('</div>');

    // 汇总信息
    if (cStats) {
      h.push('<div class="yjk-stats-row">自然层 <b>' + cStats.nStories + '</b> · 总节点 <b>' + cStats.nNodes +
        '</b> · 杆 <b>' + cStats.nMembers + '</b> · 面 <b>' + cStats.nAreas + '</b>' +
        (cStats.slabLoadTotalD > 0 ? (' · 板恒载 <b>' + cStats.slabLoadTotalD.toFixed(0) + 'kN</b>') : '') + '</div>');
    }

    // 上下文属性编辑器（选中的标准层构件 / 3D 编译构件联动 / 当前绘制默认参数）
    h.push(renderInspectorHTML(proj));

    h.push('</div>');
    box.innerHTML = h.join("");
    bindManagerEvents();
  }

  function renderInspectorHTML(proj) {
    var tgt = getActiveTarget();
    var h = [];

    // 1) 若在 3D 视图中选中了已编译的杆件，显示“标准层联动提示 + 脱离到空间层”
    var sel3M = host && host.getSelectedCompiledMember ? host.getSelectedCompiledMember() : null;
    if (!isPlan2DActive() && sel3M && sel3M.compileInfo) {
      var ci = sel3M.compileInfo;
      h.push('<div class="yjk-ctx-box">');
      if (ci.source === "space") {
        h.push('<div class="yjk-ctx-ttl">已选：🌐 空间层杆件 ' + esc(ci.spaceMemberId) + '</div>');
        h.push('<div class="yjk-ctx-sub">独立三维构件，不随普通标准层联动。</div>');
      } else {
        var sfRef = FrameYJK.stdFloorById(proj, ci.stdFloorId);
        var usedStories = proj.storyAssembly.filter(function (s) { return s.stdFloorId === ci.stdFloorId; }).map(function (s) { return s.name; }).join(",");
        h.push('<div class="yjk-ctx-ttl">已选：[' + esc(sfRef ? sfRef.name : ci.stdFloorId) + ' · ' + esc(ci.itemId) + ']</div>');
        h.push('<div class="yjk-ctx-sub">关联自然层：<b>' + esc(usedStories) + '</b>（修改标准层将同步更新）</div>');
        h.push('<button type="button" class="ibtn" id="yjk-detach-mem" data-mid="' + sel3M.mid + '" style="width:100%;margin-top:5px">↗ 仅将此构件分离到空间层</button>');
      }
      h.push('</div>');
    }

    // 2) 2D 平面中选中构件的属性编辑
    if (ui.sel && tgt.kind === "std") {
      var sf = getActiveStdFloor();
      if (sf) {
        if (ui.sel.kind === "col") {
          var col = sf.columns.filter(function (c) { return c.id === ui.sel.id; })[0];
          if (col) {
            h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">柱属性 · ' + esc(col.id) + ' (' + esc(sf.name) + ')</div>');
            h.push('<div class="grid2">');
            h.push('<label>b (m)<input type="number" step="0.05" id="yp-col-b" value="' + num(col.sec && col.sec.b, 0.5) + '"></label>');
            h.push('<label>h (m)<input type="number" step="0.05" id="yp-col-h" value="' + num(col.sec && col.sec.h, 0.5) + '"></label>');
            h.push('<label>偏心 eccX(m)<input type="number" step="0.05" id="yp-col-ex" value="' + num(col.eccX, 0) + '"></label>');
            h.push('<label>偏心 eccY(m)<input type="number" step="0.05" id="yp-col-ey" value="' + num(col.eccY, 0) + '"></label>');
            h.push('<label>材料<select id="yp-mat">' + matOptionsHTML(col.mat && col.mat.label) + '</select></label>');
            h.push('<label>顶高差 dzTop<input type="number" step="0.1" id="yp-col-dzt" value="' + num(col.dzTop, 0) + '"></label>');
            h.push('</div><div class="inline-row" style="margin-top:4px;gap:10px">');
            h.push('<label class="chk"><input type="checkbox" id="yp-col-rb"' + (col.releaseBot ? " checked" : "") + '> 底端铰接</label>');
            h.push('<label class="chk"><input type="checkbox" id="yp-col-rt"' + (col.releaseTop ? " checked" : "") + '> 顶端铰接</label>');
            h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
            h.push('<button type="button" class="ibtn pri" id="yp-apply-col" style="flex:1">应用修改</button>');
            h.push('<button type="button" class="ibtn del" id="yp-del-sel">删除</button></div></div>');
            return h.join("");
          }
        } else if (ui.sel.kind === "beam") {
          var bm = sf.beams.filter(function (b) { return b.id === ui.sel.id; })[0];
          if (bm) {
            var qD = (bm.loads && bm.loads.D && bm.loads.D[0] && bm.loads.D[0].type === "udl") ? bm.loads.D[0].q : 0;
            h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">梁属性 · ' + esc(bm.id) + ' (' + esc(sf.name) + ')</div>');
            h.push('<div class="grid2">');
            h.push('<label>b (m)<input type="number" step="0.05" id="yp-bm-b" value="' + num(bm.sec && bm.sec.b, 0.3) + '"></label>');
            h.push('<label>h (m)<input type="number" step="0.05" id="yp-bm-h" value="' + num(bm.sec && bm.sec.h, 0.6) + '"></label>');
            h.push('<label>材料<select id="yp-mat">' + matOptionsHTML(bm.mat && bm.mat.label) + '</select></label>');
            h.push('<label>梁恒载 qD(kN/m)<input type="number" step="1" id="yp-bm-qd" value="' + num(qD, 0) + '"></label>');
            h.push('</div><div class="inline-row" style="margin-top:4px;gap:10px">');
            h.push('<label class="chk"><input type="checkbox" id="yp-bm-ra"' + (bm.releaseA ? " checked" : "") + '> A端铰接释放</label>');
            h.push('<label class="chk"><input type="checkbox" id="yp-bm-rb"' + (bm.releaseB ? " checked" : "") + '> B端铰接释放</label>');
            h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
            h.push('<button type="button" class="ibtn pri" id="yp-apply-bm" style="flex:1">应用修改</button>');
            h.push('<button type="button" class="ibtn del" id="yp-del-sel">删除</button></div></div>');
            return h.join("");
          }
        } else if (ui.sel.kind === "wall") {
          var wl = sf.walls.filter(function (w) { return w.id === ui.sel.id; })[0];
          if (wl) {
            var ops = wl.openings || [];
            h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">剪力墙与开洞连梁 · ' + esc(wl.id) + '</div>');
            h.push('<div class="grid2">');
            h.push('<label>墙厚 t (m)<input type="number" step="0.05" id="yp-wl-t" value="' + num(wl.t, 0.25) + '"></label>');
            h.push('<label>材料<select id="yp-mat">' + matOptionsHTML(wl.mat && wl.mat.label) + '</select></label>');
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
            h.push('<button type="button" class="ibtn del" id="yp-del-sel">删</button></div></div>');
            return h.join("");
          }
        } else if (ui.sel.kind === "slab") {
          var sl = sf.slabs.filter(function (s) { return s.id === ui.sel.id; })[0];
          if (sl) {
            h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">楼板与导荷 · ' + esc(sl.id) + '</div>');
            h.push('<div class="grid2">');
            h.push('<label>板厚 t (m)<input type="number" step="0.01" id="yp-sl-t" value="' + num(sl.t, 0.12) + '"></label>');
            h.push('<label>导荷/计算模式<select id="yp-sl-mode">' +
              '<option value="twoWay"' + (sl.loadMode === "twoWay" ? " selected" : "") + '>双向板 45° 导荷</option>' +
              '<option value="oneWayX"' + (sl.loadMode === "oneWayX" ? " selected" : "") + '>单向板 (沿X跨)</option>' +
              '<option value="oneWayY"' + (sl.loadMode === "oneWayY" ? " selected" : "") + '>单向板 (沿Y跨)</option>' +
              '<option value="femShell"' + (sl.loadMode === "femShell" ? " selected" : "") + '>有限元壳板 (shell)</option>' +
              '</select></label>');
            h.push('<label>恒载 D (kN/m²)<input type="number" step="0.5" id="yp-sl-d" value="' + num(sl.loads && sl.loads.D, -5) + '"></label>');
            h.push('<label>活载 L (kN/m²)<input type="number" step="0.5" id="yp-sl-l" value="' + num(sl.loads && sl.loads.L, -2) + '"></label>');
            h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
            h.push('<button type="button" class="ibtn pri" id="yp-apply-sl" style="flex:1">应用修改</button>');
            h.push('<button type="button" class="ibtn del" id="yp-del-sel">删除</button></div></div>');
            return h.join("");
          }
        }
      }
    }

    // 3) 默认布置参数栏 + 快捷辅助工具（斜撑 / 楼面荷载）
    if (tgt.kind === "std") {
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">布置工具与默认参数</div>');
      h.push('<div class="yjk-mini-tools">');
      h.push('<button type="button" class="ibtn' + (ui.tool === "brace" ? " active" : "") + '" data-ytool="brace" style="flex:1">╱ 斜撑</button>');
      h.push('<button type="button" class="ibtn' + (ui.tool === "slabLoad" ? " active" : "") + '" data-ytool="slabLoad" style="flex:1">↓ 板荷载</button>');
      h.push('</div>');
      h.push('<div class="grid2" style="margin-top:6px">');
      h.push('<label>柱 b×h<input type="text" id="yd-col" value="' + ui.defaults.colB + 'x' + ui.defaults.colH + '"></label>');
      h.push('<label>梁 b×h<input type="text" id="yd-beam" value="' + ui.defaults.beamB + 'x' + ui.defaults.beamH + '"></label>');
      h.push('<label>墙厚 t (m)<input type="number" step="0.05" id="yd-wallt" value="' + ui.defaults.wallT + '"></label>');
      h.push('<label>材料<select id="yd-mat">' + matOptionsHTML(ui.defaults.matKey) + '</select></label>');
      h.push('<label>板恒 D(kN/m²)<input type="number" step="0.5" id="yd-slabd" value="' + ui.defaults.slabD + '"></label>');
      h.push('<label>板活 L(kN/m²)<input type="number" step="0.5" id="yd-slabl" value="' + ui.defaults.slabL + '"></label>');
      h.push('</div></div>');
    } else if (tgt.kind === "space") {
      h.push('<div class="yjk-ctx-box"><div class="yjk-ctx-ttl">🌐 空间层快速添加</div>');
      h.push('<div class="grid2">');
      h.push('<label>节点 X (m)<input type="number" step="0.5" id="ysp-x" value="6"></label>');
      h.push('<label>节点 Y (m)<input type="number" step="0.5" id="ysp-y" value="6"></label>');
      h.push('<label>节点 Z (m)<input type="number" step="0.5" id="ysp-z" value="' + ui.defaults.spaceZ + '"></label>');
      h.push('<label>空间杆材料<select id="yd-mat">' + matOptionsHTML("Q345") + '</select></label>');
      h.push('</div><div class="inline-row" style="margin-top:5px;gap:4px">');
      h.push('<button type="button" class="ibtn pri" id="ysp-add-node" style="flex:1">+ 添加空间节点</button>');
      h.push('<button type="button" class="ibtn" id="ysp-roof-demo" style="flex:1" title="在顶层柱顶上方生成示例空间屋盖网架">▲ 顶层空间屋盖</button>');
      h.push('</div></div>');
    }
    return h.join("");
  }

  function matOptionsHTML(cur) {
    var list = ["C30", "C40", "Q235", "Q345", "AL6061"];
    return list.map(function (k) {
      return '<option value="' + k + '"' + (cur === k ? " selected" : "") + '>' + k + '</option>';
    }).join("");
  }

  function parseBxH(str, fbB, fbH) {
    var m = String(str || "").match(/([\d.]+)\s*[xX×,*]\s*([\d.]+)/);
    if (!m) { return { b: fbB, h: fbH }; }
    return { b: Math.max(0.05, num(m[1], fbB)), h: Math.max(0.05, num(m[2], fbH)) };
  }

  function bindManagerEvents() {
    var proj = getProj();
    if (!proj) { return; }

    var sfItems = document.querySelectorAll("#yjkManagerCard .yjk-floor-item[data-ysf]");
    for (var i = 0; i < sfItems.length; i++) {
      sfItems[i].addEventListener("click", function () {
        setViewTarget("std", this.getAttribute("data-ysf"));
      });
    }
    var spItem = document.querySelector("#yjkManagerCard .yjk-floor-item[data-yspace]");
    if (spItem) {
      spItem.addEventListener("click", function (ev) {
        if (ev.target && ev.target.id === "yjk-toggle-space") { return; }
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
    var bAs = $("yjk-btn-assembly");
    if (bAs) { bAs.addEventListener("click", openAssemblyModal); }
    var bAddSf = $("yjk-add-sf");
    if (bAddSf) {
      bAddSf.addEventListener("click", function () {
        var sf = FrameYJK.addStdFloor(proj, { defaultHeight: 3.6 });
        setViewTarget("std", sf.id);
        recompileAndSync();
      });
    }
    var bCloneSf = $("yjk-clone-sf");
    if (bCloneSf) {
      bCloneSf.addEventListener("click", function () {
        var cur = getActiveStdFloor();
        if (!cur) { return; }
        var cp = FrameYJK.cloneStdFloor(proj, cur.id);
        if (cp) { setViewTarget("std", cp.id); recompileAndSync(); }
      });
    }
    var bWiz = $("yjk-grid-wiz");
    if (bWiz) { bWiz.addEventListener("click", openGridWizardModal); }
    var bFill = $("yjk-fill-grid");
    if (bFill) {
      bFill.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf) { return; }
        FrameYJK.populateStdFloorFromGrid(proj, sf.id, {
          mat: matFromKey(ui.defaults.matKey),
          colSec: { type: "rect", b: ui.defaults.colB, h: ui.defaults.colH },
          beamSec: { type: "rect", b: ui.defaults.beamB, h: ui.defaults.beamH },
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

    // 脱离单构件到空间层
    var bDet = $("yjk-detach-mem");
    if (bDet) {
      bDet.addEventListener("click", function () {
        var mid = parseInt(this.getAttribute("data-mid"), 10);
        var cmap = host.getCompileMap && host.getCompileMap();
        var spm = FrameYJK.detachMemberToSpace(proj, cmap, mid);
        if (spm) {
          ui.lastSummaryMsg = "已将构件脱离至空间层 (" + spm.id + ")，同标准层其他楼层不受影响。";
          recompileAndSync();
        }
      });
    }

    // 同步默认参数输入
    var dCol = $("yd-col"), dBm = $("yd-beam"), dWt = $("yd-wallt"), dMat = $("yd-mat"), dSd = $("yd-slabd"), dSl = $("yd-slabl");
    if (dCol) { dCol.addEventListener("change", function () { var p = parseBxH(this.value, ui.defaults.colB, ui.defaults.colH); ui.defaults.colB = p.b; ui.defaults.colH = p.h; }); }
    if (dBm) { dBm.addEventListener("change", function () { var p = parseBxH(this.value, ui.defaults.beamB, ui.defaults.beamH); ui.defaults.beamB = p.b; ui.defaults.beamH = p.h; }); }
    if (dWt) { dWt.addEventListener("change", function () { ui.defaults.wallT = Math.max(0.05, num(this.value, 0.25)); }); }
    if (dMat) { dMat.addEventListener("change", function () { ui.defaults.matKey = this.value; }); }
    if (dSd) { dSd.addEventListener("change", function () { ui.defaults.slabD = num(this.value, -5); }); }
    if (dSl) { dSl.addEventListener("change", function () { ui.defaults.slabL = num(this.value, -2); }); }

    // 空间层快速添加节点与屋盖示例
    var bSpAdd = $("ysp-add-node");
    if (bSpAdd) {
      bSpAdd.addEventListener("click", function () {
        var x = num($("ysp-x").value, 0), y = num($("ysp-y").value, 0), z = num($("ysp-z").value, 14);
        ui.defaults.spaceZ = z;
        FrameYJK.addSpaceNode(proj, x, y, z, null);
        recompileAndSync();
      });
    }
    var bSpRoof = $("ysp-roof-demo");
    if (bSpRoof) {
      bSpRoof.addEventListener("click", function () {
        var topSt = proj.storyAssembly[proj.storyAssembly.length - 1];
        if (!topSt) { return; }
        var sfTop = FrameYJK.stdFloorById(proj, topSt.stdFloorId);
        if (!sfTop || !sfTop.nodes.length) { return; }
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

    // 属性应用与删除
    var bAppCol = $("yp-apply-col");
    if (bAppCol) {
      bAppCol.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var col = sf && sf.columns.filter(function (c) { return c.id === ui.sel.id; })[0];
        if (!col) { return; }
        col.sec = { type: "rect", b: Math.max(0.1, num($("yp-col-b").value, 0.5)), h: Math.max(0.1, num($("yp-col-h").value, 0.5)) };
        col.eccX = num($("yp-col-ex") && $("yp-col-ex").value, 0);
        col.eccY = num($("yp-col-ey") && $("yp-col-ey").value, 0);
        col.mat = matFromKey($("yp-mat").value);
        col.dzTop = num($("yp-col-dzt").value, 0);
        col.releaseBot = !!($("yp-col-rb") && $("yp-col-rb").checked);
        col.releaseTop = !!($("yp-col-rt") && $("yp-col-rt").checked);
        recompileAndSync();
      });
    }
    var bAppBm = $("yp-apply-bm");
    if (bAppBm) {
      bAppBm.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var bm = sf && sf.beams.filter(function (b) { return b.id === ui.sel.id; })[0];
        if (!bm) { return; }
        bm.sec = { type: "rect", b: Math.max(0.1, num($("yp-bm-b").value, 0.3)), h: Math.max(0.1, num($("yp-bm-h").value, 0.6)) };
        bm.mat = matFromKey($("yp-mat").value);
        bm.releaseA = !!($("yp-bm-ra") && $("yp-bm-ra").checked);
        bm.releaseB = !!($("yp-bm-rb") && $("yp-bm-rb").checked);
        var qd = num($("yp-bm-qd").value, 0);
        bm.loads = bm.loads || {};
        bm.loads.D = Math.abs(qd) > 1e-9 ? [{ type: "udl", q: qd }] : [];
        recompileAndSync();
      });
    }
    var bAppWl = $("yp-apply-wl");
    if (bAppWl) {
      bAppWl.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var wl = sf && sf.walls.filter(function (w) { return w.id === ui.sel.id; })[0];
        if (!wl) { return; }
        wl.t = Math.max(0.05, num($("yp-wl-t").value, 0.25));
        wl.mat = matFromKey($("yp-mat").value);
        recompileAndSync();
      });
    }
    var bAddOp = $("yp-add-op");
    if (bAddOp) {
      bAddOp.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        if (!sf || !ui.sel) { return; }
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
        var wl = sf && sf.walls.filter(function (w) { return w.id === ui.sel.id; })[0];
        if (!wl || !Array.isArray(wl.openings)) { return; }
        wl.openings.splice(parseInt(this.getAttribute("data-oi"), 10), 1);
        recompileAndSync();
      });
    });
    var bAppSl = $("yp-apply-sl");
    if (bAppSl) {
      bAppSl.addEventListener("click", function () {
        var sf = getActiveStdFloor();
        var sl = sf && sf.slabs.filter(function (s) { return s.id === ui.sel.id; })[0];
        if (!sl) { return; }
        sl.t = Math.max(0.05, num($("yp-sl-t").value, 0.12));
        sl.loadMode = $("yp-sl-mode").value;
        sl.loads = sl.loads || {};
        sl.loads.D = num($("yp-sl-d").value, -5);
        sl.loads.L = num($("yp-sl-l").value, -2);
        recompileAndSync();
      });
    }
    var bDel = $("yp-del-sel");
    if (bDel) { bDel.addEventListener("click", deleteSelectedPlanItem); }
  }

  function deleteSelectedPlanItem() {
    var sf = getActiveStdFloor();
    if (!sf || !ui.sel) { return; }
    var k = ui.sel.kind, id = ui.sel.id;
    if (k === "col") { sf.columns = sf.columns.filter(function (c) { return c.id !== id; }); }
    else if (k === "beam") { sf.beams = sf.beams.filter(function (b) { return b.id !== id; }); }
    else if (k === "wall") { sf.walls = sf.walls.filter(function (w) { return w.id !== id; }); }
    else if (k === "brace") { sf.braces = sf.braces.filter(function (b) { return b.id !== id; }); }
    else if (k === "slab") { sf.slabs = sf.slabs.filter(function (s) { return s.id !== id; }); }
    ui.sel = null;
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
    var padX = spanX * 0.22 + 1.2, padY = spanY * 0.22 + 1.2;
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
    if (pts.length !== 4) { return; }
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

  function drawPlanView(cvId) {
    var cv = $(cvId || "cv");
    if (!cv || !host) { return; }
    var proj = getProj();
    var sf = getActiveStdFloor();
    if (!proj || !sf) { return; }

    var D = host.getD();
    var light = !!D.light;
    var box = (cv.parentNode && cv.parentNode.getBoundingClientRect) ? cv.parentNode : cv;
    var rect = box.getBoundingClientRect ? box.getBoundingClientRect() : { width: 800, height: 600 };
    var cw = Math.max(160, rect.width), ch = Math.max(120, rect.height);
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }

    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = light ? "#f8fafc" : "#14171d";
    ctx.fillRect(0, 0, cw, ch);

    var tf = computePlanTransform(proj, sf, cw, ch);
    ui.viewTf = tf;
    var toX = tf.toX, toY = tf.toY, bs = tf.bs;

    // 若处于设计视图（D.view === "design" 或 D.menu === "design"），切换为共享 YJK 平面配筋简图引擎
    if (isDesignPlanActive() && global.FrameRebarPlan) {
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
        light: light,
        displayScale: D.displayScale || 1,
        layers: ui.rebarLayers,
        selMemberId: ui.selRebarMemberId,
        selAreaId: ui.selRebarAreaId,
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

    // 1. 轴网线 + 气泡标注
    var lines = FrameYJK.gridLinesOf(proj);
    ctx.save();
    lines.forEach(function (ln) {
      var x1 = toX(ln.x1), y1 = toY(ln.y1), x2 = toX(ln.x2), y2 = toY(ln.y2);
      var dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      var ux = dx / len, uy = dy / len;
      var ext = 22;
      ctx.strokeStyle = light ? "rgba(100,116,139,0.42)" : "rgba(148,163,184,0.28)";
      ctx.lineWidth = 1;
      ctx.setLineDash([8, 4, 2, 4]);
      ctx.beginPath();
      ctx.moveTo(x1 - ux * ext, y1 - uy * ext);
      ctx.lineTo(x2 + ux * ext, y2 + uy * ext);
      ctx.stroke();

      // 轴号圆气泡
      ctx.setLineDash([]);
      var bx = x1 - ux * (ext + 13), by = y1 - uy * (ext + 13);
      ctx.fillStyle = light ? "#ffffff" : "#1e2430";
      ctx.strokeStyle = light ? "#64748b" : "#94a3b8";
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(bx, by, 11, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = light ? "#334155" : "#e2e8f0";
      ctx.font = "600 11px Segoe UI, Microsoft YaHei";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(ln.label, bx, by);
    });
    ctx.restore();

    var nMap = {};
    sf.nodes.forEach(function (n) { nMap[n.id] = n; });

    // 2. 楼板填充 + 45° 导荷线 + 板厚与 D/L 荷载标注
    (sf.slabs || []).forEach(function (slab) {
      var pts = slab.nodeIds.map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var isSel = ui.sel && ui.sel.kind === "slab" && ui.sel.id === slab.id;
      ctx.save();
      ctx.beginPath();
      pts.forEach(function (p, idx) {
        if (idx === 0) { ctx.moveTo(toX(p.x), toY(p.y)); } else { ctx.lineTo(toX(p.x), toY(p.y)); }
      });
      ctx.closePath();
      ctx.fillStyle = isSel
        ? (light ? "rgba(37,99,235,0.20)" : "rgba(96,165,250,0.26)")
        : (slab.loadMode === "femShell"
          ? (light ? "rgba(16,185,129,0.12)" : "rgba(52,211,153,0.14)")
          : (light ? "rgba(59,130,246,0.08)" : "rgba(96,165,250,0.09)"));
      ctx.fill();
      if (isSel) {
        ctx.strokeStyle = "#2563eb"; ctx.lineWidth = 2; ctx.stroke();
      }
      ctx.restore();

      drawSlabYieldLines(ctx, pts, slab.loadMode, toX, toY,
        light ? "rgba(59,130,246,0.34)" : "rgba(147,197,253,0.30)");

      var cx = 0, cy = 0;
      pts.forEach(function (p) { cx += p.x; cy += p.y; });
      cx /= pts.length; cy /= pts.length;
      ctx.save();
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillStyle = light ? "#1e40af" : "#93c5fd";
      ctx.font = "600 11px Segoe UI, Microsoft YaHei";
      ctx.fillText("h=" + Math.round((slab.t || 0.12) * 1000) + (slab.loadMode === "femShell" ? " [壳]" : ""), toX(cx), toY(cy) - 7);
      ctx.fillStyle = light ? "#475569" : "#94a3b8";
      ctx.font = "10px Segoe UI, Microsoft YaHei";
      var qD = num(slab.loads && slab.loads.D, 0), qL = num(slab.loads && slab.loads.L, 0);
      ctx.fillText("D=" + Math.abs(qD) + " L=" + Math.abs(qL), toX(cx), toY(cy) + 7);
      ctx.restore();
    });

    // 3. 梁（含端部铰接释放空心圆符号 ○）
    (sf.beams || []).forEach(function (bm) {
      var A = nMap[bm.a], B = nMap[bm.b];
      if (!A || !B) { return; }
      var isSel = ui.sel && ui.sel.kind === "beam" && ui.sel.id === bm.id;
      var x1 = toX(A.x), y1 = toY(A.y), x2 = toX(B.x), y2 = toY(B.y);
      ctx.save();
      ctx.strokeStyle = isSel ? "#ef4444" : (light ? "#1d4ed8" : "#60a5fa");
      ctx.lineWidth = isSel ? 5 : Math.max(2.2, Math.min(7, (bm.sec && bm.sec.b || 0.3) * bs * 0.45));
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();

      // 端部铰接释放空心圆指示
      var blen = Math.hypot(x2 - x1, y2 - y1) || 1;
      var uxB = (x2 - x1) / blen, uyB = (y2 - y1) / blen;
      if (bm.releaseA && blen > 24) {
        ctx.fillStyle = light ? "#ffffff" : "#14171d";
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(x1 + uxB * 14, y1 + uyB * 14, 4.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      if (bm.releaseB && blen > 24) {
        ctx.fillStyle = light ? "#ffffff" : "#14171d";
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(x2 - uxB * 14, y2 - uyB * 14, 4.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }

      // 梁截面标注
      if (D.showSec || bs >= 28 || isSel) {
        var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        var ang = Math.atan2(y2 - y1, x2 - x1);
        if (ang > Math.PI / 2 || ang < -Math.PI / 2) { ang += Math.PI; }
        ctx.translate(mx, my);
        ctx.rotate(ang);
        ctx.fillStyle = isSel ? "#dc2626" : (light ? "#1e3a8a" : "#bfdbfe");
        ctx.font = "10px Consolas, Segoe UI";
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        var bmm = Math.round(num(bm.sec && bm.sec.b, 0.3) * 1000);
        var hmm = Math.round(num(bm.sec && bm.sec.h, 0.6) * 1000);
        ctx.fillText((D.showIds ? (bm.id + " ") : "") + bmm + "×" + hmm, 0, -4);
      }
      ctx.restore();
    });

    // 4. 剪力墙（粗实体线；若有门窗洞口，在洞口段绘制连梁 LL 标识）
    (sf.walls || []).forEach(function (wl) {
      var A = nMap[wl.a], B = nMap[wl.b];
      if (!A || !B) { return; }
      var isSel = ui.sel && ui.sel.kind === "wall" && ui.sel.id === wl.id;
      var x1 = toX(A.x), y1 = toY(A.y), x2 = toX(B.x), y2 = toY(B.y);
      ctx.save();
      ctx.strokeStyle = isSel ? "#ef4444" : (light ? "#e11d48" : "#fb7185");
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
        ctx.fillStyle = "#d97706"; ctx.font = "600 10px Consolas"; ctx.textAlign = "center";
        ctx.fillText("LL", (ox1 + ox2) / 2, (oy1 + oy2) / 2 - 7);
      });
      ctx.fillStyle = light ? "#9f1239" : "#fda4af";
      ctx.font = "600 10px Consolas"; ctx.textAlign = "center";
      ctx.fillText("墙 t=" + Math.round((wl.t || 0.25) * 1000), (x1 + x2) / 2, (y1 + y2) / 2 + 12);
      ctx.restore();
    });

    // 5. 层内斜撑
    (sf.braces || []).forEach(function (br) {
      var A = nMap[br.a && br.a.nodeId], B = nMap[br.b && br.b.nodeId];
      if (!A || !B) { return; }
      var isSel = ui.sel && ui.sel.kind === "brace" && ui.sel.id === br.id;
      ctx.save();
      ctx.strokeStyle = isSel ? "#ef4444" : "#10b981";
      ctx.lineWidth = isSel ? 3.5 : 2;
      ctx.setLineDash([5, 3]);
      ctx.beginPath(); ctx.moveTo(toX(A.x), toY(A.y)); ctx.lineTo(toX(B.x), toY(B.y)); ctx.stroke();
      ctx.restore();
    });

    // 6. 柱（实心矩形截面）
    (sf.columns || []).forEach(function (col) {
      var N = nMap[col.nodeId];
      if (!N) { return; }
      var isSel = ui.sel && ui.sel.kind === "col" && ui.sel.id === col.id;
      var cx = toX(N.x), cy = toY(N.y);
      var bw = Math.max(8, Math.min(26, num(col.sec && col.sec.b, 0.5) * bs * 0.65));
      var bh = Math.max(8, Math.min(26, num(col.sec && col.sec.h, 0.5) * bs * 0.65));
      ctx.save();
      ctx.fillStyle = isSel ? "#ef4444" : (light ? "#0f172a" : "#f8fafc");
      ctx.strokeStyle = isSel ? "#fca5a5" : (light ? "#3b82f6" : "#38bdf8");
      ctx.lineWidth = isSel ? 2.2 : 1.2;
      ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
      ctx.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh);
      if (D.showSec || isSel) {
        ctx.fillStyle = light ? "#0f172a" : "#f1f5f9";
        ctx.font = "10px Consolas"; ctx.textAlign = "left";
        ctx.fillText(col.id + " " + Math.round(num(col.sec && col.sec.b, 0.5) * 1000) + "×" + Math.round(num(col.sec && col.sec.h, 0.5) * 1000), cx + bw / 2 + 4, cy - bh / 2);
      }
      ctx.restore();
    });

    // 7. 节点小点
    sf.nodes.forEach(function (n) {
      ctx.save();
      ctx.fillStyle = light ? "#64748b" : "#94a3b8";
      ctx.beginPath(); ctx.arc(toX(n.x), toY(n.y), 2.5, 0, Math.PI * 2); ctx.fill();
      if (D.showIds) {
        ctx.fillStyle = light ? "#475569" : "#cbd5e1";
        ctx.font = "10px Consolas";
        ctx.fillText(n.id, toX(n.x) + 5, toY(n.y) + 12);
      }
      ctx.restore();
    });

    // 8. 橡皮筋与捕捉十字丝
    if (ui.pendingPt && ui.hoverPt) {
      ctx.save();
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(toX(ui.pendingPt.x), toY(ui.pendingPt.y));
      ctx.lineTo(toX(ui.hoverPt.x), toY(ui.hoverPt.y));
      ctx.stroke();
      ctx.restore();
    }
    if (ui.hoverPt && ui.tool !== "select") {
      var hx = toX(ui.hoverPt.x), hy = toY(ui.hoverPt.y);
      ctx.save();
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(hx, hy, 7, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(hx - 11, hy); ctx.lineTo(hx + 11, hy); ctx.moveTo(hx, hy - 11); ctx.lineTo(hx, hy + 11); ctx.stroke();
      ctx.restore();
    }

    // 左下角图例与当前标准层角标
    ctx.save();
    ctx.fillStyle = light ? "rgba(255,255,255,0.88)" : "rgba(20,23,29,0.84)";
    ctx.strokeStyle = light ? "#cbd5e1" : "#334155";
    ctx.lineWidth = 1;
    var badgeTxt = sf.name + "  |  默认层高 " + sf.defaultHeight + "m  |  工具：" + ui.tool;
    ctx.font = "12px Segoe UI, Microsoft YaHei";
    var tw = ctx.measureText(badgeTxt).width + 20;
    ctx.fillRect(12, ch - 36, tw, 24);
    ctx.strokeRect(12, ch - 36, tw, 24);
    ctx.fillStyle = light ? "#1e293b" : "#e2e8f0";
    ctx.textBaseline = "middle";
    ctx.fillText(badgeTxt, 22, ch - 24);
    ctx.restore();
  }

  /* ==================== 4. 2D 平面鼠标捕捉与交互 ==================== */

  function snapPlanPoint(proj, sf, wx, wy) {
    var best = null, bd = 0.65;
    (sf.nodes || []).forEach(function (n) {
      var d = Math.hypot(n.x - wx, n.y - wy);
      if (d < bd) { bd = d; best = { x: n.x, y: n.y, stdNodeId: n.id, snapKind: "node" }; }
    });
    if (!best) {
      FrameYJK.gridIntersections(proj).forEach(function (p) {
        var d = Math.hypot(p.x - wx, p.y - wy);
        if (d < bd) { bd = d; best = { x: p.x, y: p.y, stdNodeId: null, snapKind: "grid", label: p.labelX + "/" + p.labelY }; }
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

  function pickPlanItem(sf, px, py) {
    var tf = ui.viewTf;
    if (!tf || !sf) { return null; }
    var nMap = {};
    sf.nodes.forEach(function (n) { nMap[n.id] = n; });
    var i;
    // 1. 柱
    for (i = 0; i < sf.columns.length; i++) {
      var c = sf.columns[i], N = nMap[c.nodeId];
      if (!N) { continue; }
      if (Math.hypot(tf.toX(N.x) - px, tf.toY(N.y) - py) <= 13) { return { kind: "col", id: c.id, sfId: sf.id }; }
    }
    // 2. 墙
    for (i = 0; i < sf.walls.length; i++) {
      var w = sf.walls[i], A = nMap[w.a], B = nMap[w.b];
      if (!A || !B) { continue; }
      if (distSeg2D(px, py, tf.toX(A.x), tf.toY(A.y), tf.toX(B.x), tf.toY(B.y)) <= 9) { return { kind: "wall", id: w.id, sfId: sf.id }; }
    }
    // 3. 梁
    for (i = 0; i < sf.beams.length; i++) {
      var b = sf.beams[i], BA = nMap[b.a], BB = nMap[b.b];
      if (!BA || !BB) { continue; }
      if (distSeg2D(px, py, tf.toX(BA.x), tf.toY(BA.y), tf.toX(BB.x), tf.toY(BB.y)) <= 8) { return { kind: "beam", id: b.id, sfId: sf.id }; }
    }
    // 4. 斜撑
    for (i = 0; i < sf.braces.length; i++) {
      var br = sf.braces[i], RA = nMap[br.a && br.a.nodeId], RB = nMap[br.b && br.b.nodeId];
      if (!RA || !RB) { continue; }
      if (distSeg2D(px, py, tf.toX(RA.x), tf.toY(RA.y), tf.toX(RB.x), tf.toY(RB.y)) <= 8) { return { kind: "brace", id: br.id, sfId: sf.id }; }
    }
    // 5. 楼板
    var wx = tf.fromX(px), wy = tf.fromY(py);
    for (i = 0; i < sf.slabs.length; i++) {
      var sl = sf.slabs[i];
      var pts = sl.nodeIds.map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length >= 3 && ptInPoly2D(wx, wy, pts)) { return { kind: "slab", id: sl.id, sfId: sf.id }; }
    }
    return null;
  }

  function handlePlanMouseDown(ev) {
    if (!isPlan2DActive() || !ui.viewTf) { return false; }
    var cv = $("cv");
    var r = cv.getBoundingClientRect();
    var px = ev.clientX - r.left, py = ev.clientY - r.top;

    // 中键或右键：平移或取消绘制
    if (ev.button === 1 || ev.button === 2) {
      if (ev.button === 2 && ui.pendingPt) {
        ui.pendingPt = null;
        host.draw();
        return true;
      }
      ui.pan = { sx: ev.clientX, sy: ev.clientY, px0: ui.cam.px, py0: ui.cam.py };
      return true;
    }
    if (ev.button !== 0) { return false; }

    // 设计平面配筋简图模式：左键点击任意梁/连梁/柱/墙/板直接选中并打开图文计算书
    if (isDesignPlanActive() && global.FrameRebarPlan && ui.lastRebarScene) {
      var hitR = global.FrameRebarPlan.hitTestRebarPlan(ui.lastRebarScene, ui.viewTf, px, py);
      if (hitR && hitR.memberId != null) {
        ui.selRebarMemberId = hitR.memberId;
        ui.selRebarAreaId = null;
        if (host.selectCompiledMemberAndOpenBook) { host.selectCompiledMemberAndOpenBook(hitR.memberId); }
      } else if (hitR && hitR.areaId != null) {
        ui.selRebarAreaId = hitR.areaId;
        ui.selRebarMemberId = null;
        if (host.selectCompiledArea) { host.selectCompiledArea(hitR.areaId); }
      } else {
        ui.selRebarMemberId = null;
        ui.selRebarAreaId = null;
      }
      host.draw();
      return true;
    }

    var proj = getProj(), sf = getActiveStdFloor();
    if (!proj || !sf) { return false; }

    var wx = ui.viewTf.fromX(px), wy = ui.viewTf.fromY(py);

    if (ui.tool === "select") {
      ui.sel = pickPlanItem(sf, px, py);
      renderManagerPanel();
      host.draw();
      return true;
    }

    if (ui.tool === "slabLoad") {
      var hitS = pickPlanItem(sf, px, py);
      if (hitS && hitS.kind === "slab") {
        var sl = sf.slabs.filter(function (s) { return s.id === hitS.id; })[0];
        if (sl) {
          sl.loads = { D: ui.defaults.slabD, L: ui.defaults.slabL };
          sl.loadMode = ui.defaults.slabMode;
          ui.sel = hitS;
          recompileAndSync();
        }
      }
      return true;
    }

    if (ui.tool === "slab") {
      var added = FrameYJK.autoDetectSlabs(sf, {
        t: ui.defaults.slabT,
        mat: matFromKey(ui.defaults.matKey),
        loadMode: ui.defaults.slabMode,
        loads: { D: ui.defaults.slabD, L: ui.defaults.slabL }
      });
      if (added.length) {
        ui.lastSummaryMsg = "自动识别并新增 " + added.length + " 块楼板。";
        recompileAndSync();
      } else {
        ui.sel = pickPlanItem(sf, px, py);
        renderManagerPanel();
        host.draw();
      }
      return true;
    }

    var sp = snapPlanPoint(proj, sf, wx, wy);
    var nd = FrameYJK.findOrAddStdNode(sf, sp.x, sp.y);

    if (ui.tool === "col") {
      var c = FrameYJK.addStdColumn(sf, nd.id, {
        mat: matFromKey(ui.defaults.matKey),
        sec: { type: "rect", b: ui.defaults.colB, h: ui.defaults.colH }
      });
      ui.sel = { kind: "col", id: c.id, sfId: sf.id };
      recompileAndSync();
      return true;
    }

    if (ui.tool === "beam" || ui.tool === "wall" || ui.tool === "brace") {
      if (!ui.pendingPt) {
        ui.pendingPt = { stdNodeId: nd.id, x: nd.x, y: nd.y };
        host.draw();
        return true;
      }
      if (ui.pendingPt.stdNodeId !== nd.id) {
        if (ui.tool === "beam") {
          var bm = FrameYJK.addStdBeam(sf, ui.pendingPt.stdNodeId, nd.id, {
            role: "main",
            mat: matFromKey(ui.defaults.matKey),
            sec: { type: "rect", b: ui.defaults.beamB, h: ui.defaults.beamH }
          });
          if (bm) { ui.sel = { kind: "beam", id: bm.id, sfId: sf.id }; }
        } else if (ui.tool === "wall") {
          var wl = FrameYJK.addStdWall(sf, ui.pendingPt.stdNodeId, nd.id, {
            t: ui.defaults.wallT, mat: matFromKey(ui.defaults.matKey)
          });
          if (wl) { ui.sel = { kind: "wall", id: wl.id, sfId: sf.id }; }
        } else if (ui.tool === "brace") {
          var br = FrameYJK.addStdBrace(sf,
            { nodeId: ui.pendingPt.stdNodeId, zEnd: "bot", dz: 0 },
            { nodeId: nd.id, zEnd: "top", dz: 0 },
            { mat: matFromKey("Q345"), sec: FrameYJK.DEFAULT_BRACE_SEC }
          );
          if (br) { ui.sel = { kind: "brace", id: br.id, sfId: sf.id }; }
        }
        ui.pendingPt = { stdNodeId: nd.id, x: nd.x, y: nd.y }; // 连续绘制，右键停止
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
    var proj = getProj(), sf = getActiveStdFloor();
    if (!proj || !sf) { return false; }
    ui.hoverPt = snapPlanPoint(proj, sf, wx, wy);
    var coord = $("status-coord");
    if (coord) {
      coord.textContent = "X " + ui.hoverPt.x.toFixed(2) + "m　Y " + ui.hoverPt.y.toFixed(2) + "m" +
        (ui.hoverPt.snapKind === "grid" ? " [轴网]" : ui.hoverPt.snapKind === "node" ? " [节点]" : "");
    }
    if (ui.tool !== "select" || ui.pendingPt) { host.draw(); }
    return true;
  }

  function handlePlanMouseUp() {
    if (ui.pan) { ui.pan = null; return true; }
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

  function handleSpaceClick3D(cvId, hitNodeId, worldPt) {
    if (!isSpaceEditActive()) { return false; }
    var proj = getProj();
    if (!proj) { return false; }
    var cmap = host.getCompileMap && host.getCompileMap();

    if (ui.tool === "spaceNode" && worldPt) {
      FrameYJK.addSpaceNode(proj, Math.round(worldPt[0] * 10) / 10, Math.round(worldPt[1] * 10) / 10, ui.defaults.spaceZ, null);
      recompileAndSync();
      return true;
    }

    if (ui.tool === "spaceMember" && hitNodeId != null) {
      var nMeta = cmap && cmap.nodes && cmap.nodes[hitNodeId];
      var ref = null;
      if (nMeta && (nMeta.source === "story" || nMeta.source === "storyBase")) {
        ref = { kind: "story", storyId: nMeta.storyId, stdNodeId: nMeta.stdNodeId, zEnd: nMeta.zEnd || "top", dz: 0 };
      } else if (nMeta && nMeta.source === "space" && nMeta.spaceNodeId) {
        ref = { kind: "space", nodeId: nMeta.spaceNodeId };
      }
      if (!ref) { return false; }
      if (!ui.pendingPt) {
        ui.pendingPt = { ref: ref, nid: hitNodeId };
        var el = $("status-help");
        if (el) {
          el.textContent = "空间杆起点已选 (" + (ref.kind === "story" ? ("锚定 " + ref.storyId + "." + ref.stdNodeId) : ref.nodeId) + ")，请点击终点节点…";
        }
        return true;
      }
      if (ui.pendingPt.nid !== hitNodeId) {
        FrameYJK.addSpaceMember(proj, ui.pendingPt.ref, ref, {
          kind: "brace", mat: matFromKey("Q345"), sec: FrameYJK.DEFAULT_BRACE_SEC
        });
        ui.pendingPt = null;
        recompileAndSync();
      }
      return true;
    }
    return false;
  }

  /* ==================== 6. 3D 小窗联动高亮叠层 ==================== */

  function draw3DOverlay(ctx, info) {
    if (!isYJK() || !info || !info.model) { return; }
    var proj = getProj();
    var cmap = host && host.getCompileMap && host.getCompileMap();
    if (!proj || !cmap) { return; }
    var tgt = getActiveTarget();

    // 在 1号透视小窗中，高亮当前编辑的标准层映射到的全部自然层杆件！
    if (tgt.kind === "std" && info.kind === "persp") {
      var sfId = tgt.id;
      var sf = FrameYJK.stdFloorById(proj, sfId);
      var hiCol = (sf && sf.color) || "#60a5fa";
      ctx.save();
      ctx.strokeStyle = hiCol;
      ctx.lineWidth = 3.2;
      ctx.globalAlpha = 0.85;
      (info.model.members || []).forEach(function (m) {
        var cm = cmap.members[m.id];
        if (!cm || cm.stdFloorId !== sfId) { return; }
        var pA = info.nodeScreen(m.a), pB = info.nodeScreen(m.b);
        if (!pA || !pB) { return; }
        ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.stroke();
      });
      ctx.restore();
    }

    // 空间层编辑模式：空间层杆件亮琥珀色高亮
    if (tgt.kind === "space") {
      ctx.save();
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 3.4;
      (info.model.members || []).forEach(function (m) {
        var cm = cmap.members[m.id];
        if (!cm || cm.source !== "space") { return; }
        var pA = info.nodeScreen(m.a), pB = info.nodeScreen(m.b);
        if (!pA || !pB) { return; }
        ctx.beginPath(); ctx.moveTo(pA[0], pA[1]); ctx.lineTo(pB[0], pB[1]); ctx.stroke();
      });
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
        '<th>层号</th><th>层名</th><th>引用标准层</th><th>层高(m)</th><th>底标高</th><th>顶标高</th><th>楼板假定</th><th>地下室</th><th>操作</th>' +
        '</tr></thead><tbody>' + rows + '</tbody></table>';

      wrap.querySelectorAll(".ya-name").forEach(function (el) { el.addEventListener("change", function () { draft[+this.dataset.i].name = this.value; }); });
      wrap.querySelectorAll(".ya-sf").forEach(function (el) { el.addEventListener("change", function () { draft[+this.dataset.i].stdFloorId = this.value; }); });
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
    var mask = ensureModal("yjkAssemblyModal", "楼层组装表（YJK 标准层 → 自然层）", body, foot, 780);
    renderTable(mask);

    function addTopStories(cnt) {
      for (var k = 0; k < cnt; k++) {
        var last = draft[draft.length - 1] || { stdFloorId: sfOpts[0].id, height: 3.6, slabAssumption: "rigid" };
        var n = draft.length + 1;
        draft.push({
          id: "ST" + (Date.now() % 100000 + n + k),
          storyNo: n, name: n + "F", stdFloorId: last.stdFloorId,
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
      proj.storyAssembly = draft;
      FrameYJK.computeStoryElevations(proj);
      ui.lastSummaryMsg = "已按楼层组装表更新 " + proj.storyAssembly.length + " 个自然层。";
      mask.remove();
      recompileAndSync();
    });
  }

  // (b) 轴网与新建工程向导
  function openGridWizardModal() {
    var body =
      '<div class="grid2" style="gap:10px">' +
      '<label>X 向开间序列 (m，逗号分隔)<input type="text" id="yw-xs" value="6, 6, 6"></label>' +
      '<label>Y 向进深序列 (m，逗号分隔)<input type="text" id="yw-ys" value="6, 4.5, 6"></label>' +
      '<label>自然层数<input type="number" id="yw-st" min="1" max="30" value="4"></label>' +
      '<label>首层层高 (m)<input type="number" id="yw-h1" step="0.1" value="4.2"></label>' +
      '<label>标准层层高 (m)<input type="number" id="yw-ht" step="0.1" value="3.6"></label>' +
      '<label>楼板假定<select id="yw-diaph"><option value="rigid" selected>刚性楼板 (Diaphragm)</option><option value="elastic">弹性楼板</option><option value="none">不设隔板</option></select></label>' +
      '<label>柱截面 b×h (m)<input type="text" id="yw-col" value="0.5x0.5"></label>' +
      '<label>主梁截面 b×h (m)<input type="text" id="yw-bm" value="0.3x0.6"></label>' +
      '<label>楼面恒载 D (kN/m²)<input type="number" step="0.5" id="yw-sd" value="-5.0"></label>' +
      '<label>楼面活载 L (kN/m²)<input type="number" step="0.5" id="yw-sl" value="-2.0"></label>' +
      '<label>楼板导荷策略<select id="yw-smode"><option value="twoWay" selected>双向板 45° 导荷 (推荐)</option><option value="oneWayX">单向板 X</option><option value="oneWayY">单向板 Y</option><option value="femShell">有限元壳板 (shell)</option></select></label>' +
      '<label>主体材料<select id="yw-mat">' + matOptionsHTML("C30") + '</select></label>' +
      '</div>';
    var foot = '<button type="button" class="ibtn" data-mclose="1">取消</button><button type="button" class="ibtn solid" id="yw-ok">⚡ 生成 YJK 工程</button>';
    var mask = ensureModal("yjkGridModal", "YJK 轴网与标准层快速生成向导", body, foot, 560);
    mask.querySelector("#yw-ok").addEventListener("click", function () {
      function parseList(s, fb) {
        var a = String(s || "").split(/[,，\s]+/).map(Number).filter(function (v) { return isFinite(v) && v >= 0.5; });
        return a.length ? a : fb;
      }
      var colS = parseBxH(mask.querySelector("#yw-col").value, 0.5, 0.5);
      var bmS = parseBxH(mask.querySelector("#yw-bm").value, 0.3, 0.6);
      var np = FrameYJK.createDefaultProject({
        xSpacings: parseList(mask.querySelector("#yw-xs").value, [6, 6]),
        ySpacings: parseList(mask.querySelector("#yw-ys").value, [6, 6]),
        stories: Math.max(1, parseInt(mask.querySelector("#yw-st").value, 10) || 4),
        firstHeight: Math.max(0.5, num(mask.querySelector("#yw-h1").value, 4.2)),
        typicalHeight: Math.max(0.5, num(mask.querySelector("#yw-ht").value, 3.6)),
        colSec: { type: "rect", b: colS.b, h: colS.h },
        beamSec: { type: "rect", b: bmS.b, h: bmS.h },
        mat: matFromKey(mask.querySelector("#yw-mat").value),
        slabD: num(mask.querySelector("#yw-sd").value, -5.0),
        slabL: num(mask.querySelector("#yw-sl").value, -2.0),
        slabLoadMode: mask.querySelector("#yw-smode").value,
        slabAssumption: mask.querySelector("#yw-diaph").value
      });
      host.setProject(np);
      ui.sel = null;
      ui.lastSummaryMsg = "已生成 " + np.storyAssembly.length + " 层 YJK 模型（" + np.stdFloors.length + " 个标准层）。";
      fitPlanView();
      mask.remove();
      recompileAndSync();
    });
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
        bracesInFloor: mask.querySelector("#yr-braces").checked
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
            } else {
              openReverseModal();
            }
          } else if (targetMode === "free" && isYJK()) {
            openBakeModal();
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

    var rib = $("yjkRibStrip");
    if (rib && !rib._wired) {
      rib._wired = true;
      rib.querySelectorAll("button[data-ytool]").forEach(function (btn) {
        btn.addEventListener("click", function () { setTool(this.getAttribute("data-ytool")); });
      });
      var bAutoSlab = $("yjk-rib-autoslab");
      if (bAutoSlab) {
        bAutoSlab.addEventListener("click", function () {
          var sf = getActiveStdFloor();
          if (!sf) { return; }
          var added = FrameYJK.autoDetectSlabs(sf, {
            t: ui.defaults.slabT, mat: matFromKey(ui.defaults.matKey),
            loadMode: ui.defaults.slabMode, loads: { D: ui.defaults.slabD, L: ui.defaults.slabL }
          });
          ui.lastSummaryMsg = added.length ? ("已自动识别生成 " + added.length + " 块楼板。") : "当前闭合梁格均已有楼板。";
          recompileAndSync();
        });
      }
    }

    var loadRib = $("yjkLoadStrip");
    if (loadRib && !loadRib._wired) {
      loadRib._wired = true;
      loadRib.querySelectorAll("button[data-ytool]").forEach(function (btn) {
        btn.addEventListener("click", function () { setTool(this.getAttribute("data-ytool")); });
      });
      var bTo3d = $("yjk-load-to3d");
      if (bTo3d) {
        bTo3d.addEventListener("click", function () { setViewTarget("assembly3d"); });
      }
    }

    // 复用顶栏全局「选择」「适应」「删除」按钮，避免在 YJK 工具条中重复放置
    var globSel = document.querySelector('#ribbonBar button[data-rmode="select"]');
    if (globSel && !globSel._yjkWired) {
      globSel._yjkWired = true;
      globSel.addEventListener("click", function () {
        if (isYJK()) { setTool("select"); }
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
        if (isPlan2DActive() && ui.sel) { deleteSelectedPlanItem(); }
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
        if (isPlan2DActive()) { fitPlanView(); host.draw(); ev.stopImmediatePropagation(); }
      }, true);
    }

    window.addEventListener("keydown", function (ev) {
      if (!isYJK()) { return; }
      if (ev.key === "Escape") {
        if (ui.pendingPt) { ui.pendingPt = null; host.draw(); }
        else if (ui.tool !== "select") { setTool("select"); }
      } else if ((ev.key === "Delete" || ev.key === "Backspace") && isPlan2DActive() && ui.sel &&
                 !/INPUT|TEXTAREA|SELECT/.test((document.activeElement && document.activeElement.tagName) || "")) {
        deleteSelectedPlanItem();
      }
    });
  }

  function init(hostApi) {
    host = hostApi;
    wireStaticUI();
    syncYJKChrome();
  }

  global.FrameYJKUI = {
    init: init,
    isPlan2DActive: isPlan2DActive,
    isDesignPlanActive: isDesignPlanActive,
    isSpaceEditActive: isSpaceEditActive,
    syncChrome: syncYJKChrome,
    renderManagerPanel: renderManagerPanel,
    drawPlanView: drawPlanView,
    draw3DOverlay: draw3DOverlay,
    handleSpaceClick3D: handleSpaceClick3D,
    setTool: setTool,
    setViewTarget: setViewTarget,
    fitPlanView: fitPlanView,
    openAssemblyModal: openAssemblyModal,
    openGridWizardModal: openGridWizardModal,
    openBakeModal: openBakeModal,
    openReverseModal: openReverseModal,
    getRebarTarget: function () { return ui.rebarTarget; },
    setRebarTarget: function (t) { ui.rebarTarget = t; if (host) { host.draw(); } },
    getRebarLayers: function () { return ui.rebarLayers; },
    setRebarLayer: function (k, v) { ui.rebarLayers[k] = v; if (host) { host.draw(); } },
    getLastRebarScene: function () { return ui.lastRebarScene; },
    setBanner: function (msg) { ui.lastSummaryMsg = msg || ""; renderManagerPanel(); }
  };
})(typeof window !== "undefined" ? window : globalThis);
