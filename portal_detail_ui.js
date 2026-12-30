/* FrameLab 单榀门式刚架设计详图 UI 控制器
 * 挂载点：
 *   - 左侧 4 步固定流程条面板：#host-design-portal-detail（复用 raft.css .raft-stepper）
 *   - 中央交互详图画布：#portalDetailStage（滚轮缩放 / 拖拽平移 / 悬停高亮 / 单击节点弹窗）
 *   - 节点详细设置双栏模态弹窗：#portalJointModal（顶栏切节点 / 随类型自适应表单 / <15ms 实时联动 / 拆出归并）
 */
(function (global) {
  "use strict";

  var STEPS = [
    { id: 0, tag: "①", name: "参数" },
    { id: 1, tag: "②", name: "节点" },
    { id: 2, tag: "③", name: "加劲肋" },
    { id: 3, tag: "④", name: "出图" }
  ];

  var state = {
    active: false,
    step: 0,                  // 0:参数 1:节点 2:加劲肋 3:出图
    config: null,             // FramePortalJoint.defaultConfig()
    userTouchedAlign: false,  // 用户是否在绘图端手动改过边柱定位（默认 false = 自动与建模定位保持一致）
    jointOverrides: {},       // { [code]: params }
    splitNodeIds: {},         // { [nodeId]: true }
    spliceNodeModes: {},      // { [nodeId]: "welded_kink" | "bolt_splice" }
    result: null,             // designPortalFrame() 结果
    scene: null,              // buildDetailSheetScene() 场景树
    highlightCode: "",
    // 画布 viewBox 缩放平移状态（支持 20% ~ 10000% 矢量无损缩放）
    zoom: 1,
    vbX: 0,
    vbY: 0,
    // 弹窗临时状态（含弹窗 SVG 独立缩放平移状态）
    modalOpen: false,
    modalCode: "",
    modalTab: "svg",          // 'svg' | 'checks' | 'calc'
    modalDraftParams: null,
    modalSplitOne: false,
    modalSplitNodeId: null,
    modalZoom: 1,
    modalVbX: 0,
    modalVbY: 0,
    // 材料复核拆分校核弹窗状态 (#portalBomModal)
    selectedBomKey: "",
    selectedBomPartIdx: -1,
    bomModalOpen: false,
    bomModalKey: "",
    bomModalTab: "parts",     // 'parts' | 'joint'
    bomModalZoom: 1,
    bomModalVbX: 0,
    bomModalVbY: 0
  };

  var hostApi = null; // 由 index.html 注入 { getContext, setStatusHelp }

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function fx(v, d) { return isFinite(Number(v)) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }

  function ensureConfig() {
    if (!state.config) {
      state.config = (global.FramePortalJoint && global.FramePortalJoint.defaultConfig)
        ? global.FramePortalJoint.defaultConfig()
        : { frameIdx: 0, steelGrade: "Q355B", eaveConnType: "vertical", colAlignMode: "outer_flush", colOuterOffsetMm: 0, boltGrade: "10.9S", boltWorkType: "friction", muFriction: 0.45, boltDiaMode: "auto", fixedBaseStyle: "plate", weldGrade: "grade2", enableKinkStiffener: true, kinkStiffThick: 0, webStiffMode: "off", webStiffSpacingMm: 1800, webStiffThick: 8, webStiffCutbackMm: 0, sheetSize: "A1", sheetLayoutMode: "two_sheet", activeSheet: "design", elevScale: "auto", detailScale: 10, showElev: true, showDetails: true, showBom: true, showNotes: false, showCraneEnvelope: true, theme: "dark" };
    }
    return state.config;
  }

  function syncFromModelMeta(pm) {
    if (!pm || !pm.modelColAlignMode) { return; }
    var cfg = ensureConfig();
    if (!state.userTouchedAlign) {
      cfg.colAlignMode = pm.modelColAlignMode;
      cfg.colOuterOffsetMm = pm.modelColAlignMode === "outer_offset" ? (Number(pm.modelColOuterOffsetMm) || 200) : 0;
    }
  }

  function runCompute() {
    if (!global.FramePortalJoint || !global.FramePortalDetailScene) { return null; }
    var ctx = hostApi && hostApi.getContext ? hostApi.getContext() : {};
    var cfg = ensureConfig();
    if (!state.userTouchedAlign && ctx && ctx.portalMeta && ctx.portalMeta.modelColAlignMode) {
      cfg.colAlignMode = ctx.portalMeta.modelColAlignMode;
      cfg.colOuterOffsetMm = ctx.portalMeta.modelColAlignMode === "outer_offset" ? (Number(ctx.portalMeta.modelColOuterOffsetMm) || 200) : 0;
    }
    state.result = global.FramePortalJoint.designPortalFrame(ctx, {
      config: cfg,
      jointOverrides: state.jointOverrides,
      splitNodeIds: state.splitNodeIds,
      spliceNodeModes: state.spliceNodeModes
    });
    state.scene = global.FramePortalDetailScene.buildDetailSheetScene(state.result, cfg);
    return state.result;
  }

  function alignModeLabel(m, offMm) {
    if (m === "bot_center") { return "柱脚截面中心"; }
    if (m === "outer_offset") { return "距离外柱皮 " + Math.round(Number(offMm) || 0) + "mm"; }
    return "外柱皮";
  }

  function renderCraneClearanceCardHTML(cc) {
    if (!cc || !cc.enabled || cc.isSuspended) { return ""; }
    var h = [];
    h.push('<div style="margin:6px 0 8px;padding:7px 8px;border-radius:5px;border:1px solid ' + (cc.ok ? 'rgba(34,197,94,0.38)' : 'rgba(239,68,68,0.45)') + ';background:' + (cc.ok ? 'rgba(22,163,74,0.09)' : 'rgba(220,38,38,0.11)') + '">');
    h.push('<div style="font-size:11px;font-weight:700;display:flex;justify-content:space-between;align-items:center;color:' + (cc.ok ? '#22c55e' : '#f87171') + '">' +
      '<span>' + (cc.ok ? '✔ 吊车轮廓安全净距复核通过' : '⚠ 吊车安全净距超限（请调整！）') + '</span>' +
      '<span style="font-size:10px;opacity:0.85">' + esc(cc.craneModel || (cc.Q + 't')) + '</span></div>');
    if (cc.mismatch) {
      h.push('<div style="font-size:10px;color:#fbbf24;margin-top:3px">⚡ 建模定位（' + esc(alignModeLabel(cc.modelMode, cc.modelOffMm)) + '）与绘图定位（' + esc(alignModeLabel(cc.drawMode, cc.drawOffMm)) + '）不一致，已按绘图实际柱皮重新校核！</div>');
    }
    (cc.spans || []).forEach(function (sp) {
      var fmt = function (lbl, it) {
        var c = it.ok ? "#22c55e" : "#f87171";
        return '<span style="color:' + c + '">' + lbl + ' <b>' + it.actual + '</b>/≥' + it.req + (it.ok ? '✔' : '✘') + '</span>';
      };
      h.push('<div style="font-size:10.3px;margin-top:4px;line-height:1.45">' +
        '<b>' + esc(sp.spanLabel) + '</b>(Lk=' + sp.craneSpanMm + '): ' +
        fmt("左", sp.left) + ' · ' + fmt("右", sp.right) + ' · ' + fmt("上", sp.top) + ' (mm)</div>');
    });
    h.push('</div>');
    return h.join("");
  }

  function stepStatusBadge(stepId) {
    if (stepId === state.step) { return { ch: "●", cls: "cur" }; }
    if (!state.result) { return { ch: "○", cls: "idle" }; }
    if (stepId === 1 && state.result.summary.failCount > 0) { return { ch: "✗", cls: "err" }; }
    return { ch: "✓", cls: "done" };
  }

  // =========================================================================
  // 渲染左侧 4 步固定流程面板 (#host-design-portal-detail)
  // =========================================================================
  function renderSidebar() {
    var host = $("host-design-portal-detail");
    if (!host) { return; }
    var cfg = ensureConfig();
    var res = state.result;

    var h = [];
    // 1. 顶部固定 4 步条（复用 raft-stepper）
    h.push('<div class="raft-stepper">');
    STEPS.forEach(function (st) {
      var bd = stepStatusBadge(st.id);
      var act = st.id === state.step ? " active" : "";
      h.push('<button type="button" class="raft-step-btn' + act + '" data-pd-step="' + st.id + '"><span>' + st.tag + st.name + '</span><i class="raft-st-dot ' + bd.cls + '">' + bd.ch + '</i></button>');
    });
    h.push('</div>');

    // 2. 步骤内容区
    h.push('<div class="raft-step-body" style="padding:10px;overflow-y:auto;flex:1 1 auto">');

    if (state.step === 0) {
      // ── ① 参数 ──
      var topo = res && res.topo;
      var elevDesc = (topo && Math.abs(Number(topo.baseElev) || 0) > 0.001)
        ? ("底板 " + fx(topo.baseElev, 2) + "m / 檐口 " + (Number(topo.eaveElev) >= 0 ? "+" : "") + fx(topo.eaveElev, 2) + "m (柱高 " + fx(topo.eaveH, 2) + "m)")
        : (topo ? ("檐高 " + fx(topo.eaveH, 2) + "m") : "");
      var frameDesc = topo
        ? (res.frameTag + " (跨度 " + topo.spans.join("+") + "m / " + elevDesc + " / 坡度 1:" + fx(1 / Math.max(0.01, topo.slope), 1) + ")")
        : "GJ-1（点击下方按钮自动提取本榀）";

      h.push('<div style="font-size:11.5px;font-weight:700;margin-bottom:6px">1 基本设计参数（单榀设计详图）</div>');
      h.push('<div style="font-size:11px;color:var(--tx-2);margin-bottom:8px;padding:6px 8px;background:var(--bg-card);border:1px solid var(--bd-soft);border-radius:4px">目标刚架：<b>' + esc(frameDesc) + '</b></div>');

      if (topo && topo.frameCount > 1) {
        h.push('<div class="pd-field" style="margin-bottom:8px"><label>3D 门刚提取单榀</label><select id="pd-cfg-frameIdx">');
        for (var fi = 0; fi < topo.frameCount; fi++) {
          h.push('<option value="' + fi + '"' + (cfg.frameIdx === fi ? ' selected' : '') + '>第 ' + (fi + 1) + ' 榀 (Y=' + fx(topo.yPlanes[fi], 2) + 'm)</option>');
        }
        h.push('</select></div>');
      }

      h.push('<div class="pd-grid2">');
      h.push('<div class="pd-field"><label>节点板材牌号</label><select id="pd-cfg-steel">' +
        ["Q355B", "Q235B", "Q390B"].map(function (g) { return '<option value="' + g + '"' + (cfg.steelGrade === g ? ' selected' : '') + '>' + g + '</option>'; }).join("") + '</select></div>');
      h.push('<div class="pd-field"><label>梁柱默认连接</label><select id="pd-cfg-eave">' +
        '<option value="vertical"' + (cfg.eaveConnType !== "horizontal" ? ' selected' : '') + '>端板竖接(默认)</option>' +
        '<option value="horizontal"' + (cfg.eaveConnType === "horizontal" ? ' selected' : '') + '>端板平接(柱顶)</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>高强螺栓级别</label><select id="pd-cfg-bgrade">' +
        '<option value="10.9S"' + (cfg.boltGrade !== "8.8S" ? ' selected' : '') + '>10.9S 摩擦/承压</option>' +
        '<option value="8.8S"' + (cfg.boltGrade === "8.8S" ? ' selected' : '') + '>8.8S</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>螺栓受力型式</label><select id="pd-cfg-bwork">' +
        '<option value="friction"' + (cfg.boltWorkType !== "bearing" ? ' selected' : '') + '>摩擦型(μ=' + cfg.muFriction + ')</option>' +
        '<option value="bearing"' + (cfg.boltWorkType === "bearing" ? ' selected' : '') + '>承压型</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>初选螺栓直径</label><select id="pd-cfg-bdia">' +
        '<option value="auto"' + (cfg.boltDiaMode === "auto" ? ' selected' : '') + '>自动优选</option>' +
        [20, 22, 24, 27].map(function (d) { return '<option value="' + d + '"' + (Number(cfg.boltDiaMode) === d ? ' selected' : '') + '>M' + d + '</option>'; }).join("") +
        '</select></div>');
      h.push('<div class="pd-field"><label>刚接柱脚构造</label><select id="pd-cfg-bstyle">' +
        '<option value="plate"' + (cfg.fixedBaseStyle !== "boot" ? ' selected' : '') + '>平板加劲肋式(默认)</option>' +
        '<option value="boot"' + (cfg.fixedBaseStyle === "boot" ? ' selected' : '') + '>靴梁式</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>翼缘对接焊缝</label><select id="pd-cfg-weld">' +
        '<option value="grade2"' + (cfg.weldGrade !== "grade1" ? ' selected' : '') + '>二级全熔透</option>' +
        '<option value="grade1"' + (cfg.weldGrade === "grade1" ? ' selected' : '') + '>一级全熔透</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>摩擦面系数 μ</label><input type="number" step="0.05" min="0.30" max="0.55" id="pd-cfg-mu" value="' + cfg.muFriction + '"/></div>');
      h.push('<div class="pd-field"><label>边柱轴线定位</label><select id="pd-cfg-colalign">' +
        '<option value="outer_flush"' + (cfg.colAlignMode !== "outer_offset" && cfg.colAlignMode !== "bot_center" ? ' selected' : '') + '>1.外柱皮(默认)</option>' +
        '<option value="bot_center"' + (cfg.colAlignMode === "bot_center" ? ' selected' : '') + '>2.柱脚截面中心</option>' +
        '<option value="outer_offset"' + (cfg.colAlignMode === "outer_offset" ? ' selected' : '') + '>3.距离外柱皮xx</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>距外柱皮 (mm，100/200..)</label><input type="number" step="50" min="0" max="500" id="pd-cfg-coloff" value="' + (cfg.colOuterOffsetMm || (cfg.colAlignMode === "outer_offset" ? 200 : 0)) + '"' + (cfg.colAlignMode !== "outer_offset" ? ' disabled' : '') + '/></div>');
      h.push('<div class="pd-field"><label>檐口构造方式</label><select id="pd-cfg-eavecap">' +
        '<option value="standard_top_ext"' + (cfg.eaveCapMode !== "flush_top" && cfg.eaveCapMode !== "flush_roof" ? ' selected' : '') + '>双端板外伸+顺坡斜封板(PKPM默认)</option>' +
        '<option value="flush_top"' + (cfg.eaveCapMode === "flush_top" || cfg.eaveCapMode === "flush_roof" ? ' selected' : '') + '>屋面齐平无上外伸(斜封板)</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>单段最大运输长 (m)</label><input type="number" step="0.5" min="6" max="18" id="pd-cfg-maxlen" value="' + (cfg.maxTransportLenM || 12.0) + '"/></div>');
      h.push('</div>');

      if (res && res.topo && res.topo.portalMeta && res.topo.portalMeta.modelColAlignMode) {
        var pmA = res.topo.portalMeta;
        var sameAlign = (pmA.modelColAlignMode === cfg.colAlignMode) && (cfg.colAlignMode !== "outer_offset" || Math.abs((pmA.modelColOuterOffsetMm || 0) - (cfg.colOuterOffsetMm || 0)) < 1);
        h.push('<div style="font-size:10.3px;margin:0 0 6px;padding:5px 7px;border-radius:4px;background:var(--bg-card);border:1px solid var(--bd-soft);display:flex;justify-content:space-between;align-items:center;gap:6px">' +
          '<span>建模定位：<b>' + esc(alignModeLabel(pmA.modelColAlignMode, pmA.modelColOuterOffsetMm)) + '</b>' + (sameAlign ? '（与绘图一致）' : '（绘图已独立调整）') + '</span>' +
          (!sameAlign ? '<button type="button" class="ibtn" id="pd-btn-sync-align" style="height:20px;font-size:10px;padding:0 5px">同步建模</button>' : '') +
          '</div>');
      }
      if (res && res.craneClearance && res.craneClearance.enabled) {
        h.push(renderCraneClearanceCardHTML(res.craneClearance));
      }

      h.push('<button type="button" class="pd-btn-primary" id="pd-btn-autogen">⚡ 一键自动生成本榀节点与详图</button>');
      h.push('<div style="font-size:10.5px;color:var(--tx-2);margin-top:6px;line-height:1.45">说明：输出 2 张图纸——「01 设计图」（上立面 + 下节点详图[立面放大+节点板]，无设计说明）与「02 材料复核图」（左宽幅立面 + 右紧凑材料复核索引表）。</div>');

    } else if (state.step === 1) {
      // ── ② 节点归并与概览 ──
      h.push('<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px"><b style="font-size:11.5px">2 节点归并与概览</b><button type="button" class="ibtn" id="pd-btn-reauto" style="height:22px;font-size:11px;padding:0 6px">⚡重新自动设计</button></div>');
      if (res) {
        var okCls = res.ok ? "ok" : "fail";
        var banTxt = res.ok
          ? ("✔ " + res.summary.totalGroups + " 类主节点全部通过 (最大 η=" + fx(res.summary.maxRatio, 2) + ")")
          : ("✘ " + res.summary.failCount + "/" + res.summary.totalGroups + " 类节点超限 (最大 η=" + fx(res.summary.maxRatio, 2) + ")");
        h.push('<div class="pd-banner ' + okCls + '"><span>' + banTxt + '</span></div>');
        if (res.craneClearance && res.craneClearance.enabled) {
          h.push(renderCraneClearanceCardHTML(res.craneClearance));
        }

        res.groups.forEach(function (g) {
          var c = g.calc || {};
          var pct = Math.min(100, Math.round(g.maxRatio * 100));
          var barCol = g.ok ? (g.maxRatio > 0.85 ? "#f59e0b" : "#22c55e") : "#ef4444";
          var subTxt = "";
          if (g.kind === "ZJ") {
            subTxt = (c.isFixed ? (c.baseStyle === "boot" ? "靴梁刚接" : "平板刚接") : "铰接平板") + " · 底板" + c.params.Lbase + "×" + c.params.Bbase + "×" + c.params.tBase + " · " + c.nAnchors + "-Ø" + (c.holeD || (c.anchorD + 12)) + "孔";
          } else if (g.kind === "J-C") {
            subTxt = "实腹钢牛腿 · " + c.plateSpec + " · D=" + fx(c.params.Dmax, 0) + "kN";
          } else if (c.isRocker) {
            subTxt = "封头板铰接 · t=" + c.params.capT + " · " + c.nBoltsTotal + "M" + c.params.boltD;
          } else if (c.params) {
            var cType = c.isHorizontal ? "平接" : "竖接";
            var s3Tag = c.params.useS3Actual ? " · 含斜肋S3" : "";
            var s4Tag = c.params.useS4Actual ? " · 外伸肋S4" : "";
            subTxt = cType + " · 端板t" + c.params.tep + " · " + c.nBoltsTotal + "M" + c.boltSpec.d + s3Tag + s4Tag;
          }
          var hlCls = state.highlightCode === g.code ? " hl" : "";
          h.push('<div class="pd-jcard' + hlCls + '" data-pd-jcard="' + esc(g.code) + '">');
          h.push('<div class="pd-jcard-top"><span>▸ [' + esc(g.code) + '] ' + esc(g.title) + ' (×' + g.count + ')</span><span style="color:' + (g.ok ? '#22c55e' : '#ef4444') + '">η=' + fx(g.maxRatio, 2) + ' ' + (g.ok ? '✔' : '✘') + '</span></div>');
          h.push('<div class="pd-jcard-sub"><span>' + esc(subTxt) + '</span><span style="color:var(--accent);font-weight:600">[设置]</span></div>');
          h.push('<div class="pd-eta-bar"><div class="pd-eta-fill" style="width:' + pct + '%;background:' + barCol + '"></div></div>');
          h.push('</div>');
        });

        var splitNodes = (res.topo && res.topo.rafterSplitNodes) || [];
        if (splitNodes.length) {
          h.push('<div style="margin-top:8px;padding:7px 8px;border:1px solid var(--bd-soft);border-radius:5px;background:var(--bg-card)">');
          h.push('<div style="font-size:11px;font-weight:700;margin-bottom:5px">屋面梁变截面处构造选择（垂直上翼缘加劲肋 S6 / 拼接节点 J-S）</div>');
          splitNodes.forEach(function (sn) {
            var curM = sn.mode || "welded_kink";
            h.push('<div style="display:flex;justify-content:space-between;align-items:center;font-size:10.5px;margin-bottom:4px;gap:6px">' +
              '<span>X=' + fx(sn.x, 2) + 'm</span>' +
              '<select data-pd-splice-sel="' + sn.nodeId + '" style="height:22px;font-size:10.5px;padding:0 5px;background:var(--bg-input);color:var(--tx-1);border:1px solid var(--bd-ctrl);border-radius:3px">' +
              '<option value="welded_kink"' + (curM === "welded_kink" ? ' selected' : '') + '>垂直上翼缘加劲肋 (S6)</option>' +
              '<option value="bolt_splice"' + (curM === "bolt_splice" ? ' selected' : '') + '>高强螺栓拼接节点 (J-S)</option>' +
              '<option value="none"' + (curM === "none" ? ' selected' : '') + '>直接焊接不设肋</option>' +
              '</select></div>');
          });
          h.push('</div>');
        }
      }

    } else if (state.step === 2) {
      // ── ③ 构件本体加劲肋（S6 变截面折角横肋 + S7 腹板均匀垂直中间肋） ──
      var nS6 = res && res.bodyStiffeners ? res.bodyStiffeners.s6.length : 0;
      var nS7 = res && res.bodyStiffeners ? res.bodyStiffeners.s7.reduce(function (a, b) { return a + b.nPositions; }, 0) : 0;
      var splitNodes3 = (res && res.topo && res.topo.rafterSplitNodes) || [];
      h.push('<div style="font-size:11.5px;font-weight:700;margin-bottom:8px">3 构件本体加劲肋设置（S6 变截面 / S7 腹板）</div>');

      h.push('<div style="padding:8px;border:1px solid var(--bd-soft);border-radius:5px;margin-bottom:8px;background:var(--bg-card)">');
      h.push('<div class="pd-chk-row"><label><input type="checkbox" id="pd-s6-en"' + (cfg.enableKinkStiffener !== false ? ' checked' : '') + '/><b>S6 变截面处垂直上翼缘加劲肋</b></label><span style="font-size:10.5px;color:var(--tx-2)">当前 ' + nS6 + ' 处</span></div>');
      h.push('<div class="pd-field" style="margin-bottom:6px"><label>折角肋板厚 (mm，0=自动匹配 8~12mm)</label><input type="number" id="pd-s6-t" min="0" max="24" step="2" value="' + cfg.kinkStiffThick + '"/></div>');
      if (splitNodes3.length) {
        h.push('<div style="font-size:10.5px;color:var(--tx-2);margin-bottom:4px">各变截面处构造（可逐点切换为螺栓拼接 J-S 或垂直上翼缘加劲肋 S6）：</div>');
        splitNodes3.forEach(function (sn) {
          var curM = sn.mode || "welded_kink";
          h.push('<div style="display:flex;justify-content:space-between;align-items:center;font-size:10.5px;margin-bottom:4px;gap:6px">' +
            '<span>X=' + fx(sn.x, 2) + 'm</span>' +
            '<select data-pd-splice-sel="' + sn.nodeId + '" style="height:22px;font-size:10.5px;padding:0 5px;background:var(--bg-input);color:var(--tx-1);border:1px solid var(--bd-ctrl);border-radius:3px">' +
            '<option value="welded_kink"' + (curM === "welded_kink" ? ' selected' : '') + '>垂直上翼缘加劲肋 (S6)</option>' +
            '<option value="bolt_splice"' + (curM === "bolt_splice" ? ' selected' : '') + '>高强螺栓拼接节点 (J-S)</option>' +
            '<option value="none"' + (curM === "none" ? ' selected' : '') + '>不设加劲肋</option>' +
            '</select></div>');
        });
      }
      h.push('</div>');

      h.push('<div style="padding:8px;border:1px solid var(--bd-soft);border-radius:5px;margin-bottom:8px;background:var(--bg-card)">');
      h.push('<div style="font-size:11.5px;font-weight:600;margin-bottom:6px">S7 截面中间腹板加劲肋 (当前 ' + nS7 + ' 道)</div>');
      h.push('<div class="pd-grid2">');
      h.push('<div class="pd-field"><label>布置方式</label><select id="pd-s7-mode">' +
        '<option value="off"' + ((cfg.webStiffMode || "off") === "off" ? ' selected' : '') + '>不设置（门刚默认）</option>' +
        '<option value="manual"' + (cfg.webStiffMode === "manual" ? ' selected' : '') + '>按均匀间距设置</option>' +
        '<option value="auto"' + (cfg.webStiffMode === "auto" ? ' selected' : '') + '>按高厚比自动判别</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>均匀间距 (mm)</label><input type="number" id="pd-s7-sp" min="600" max="4000" step="100" value="' + cfg.webStiffSpacingMm + '"/></div>');
      h.push('<div class="pd-field"><label>肋板厚 ts (mm)</label><input type="number" id="pd-s7-t" min="6" max="16" step="2" value="' + cfg.webStiffThick + '"/></div>');
      h.push('<div class="pd-field"><label>下端断开 (0=顶紧下翼缘)</label><input type="number" id="pd-s7-cut" min="0" max="100" step="10" value="' + (cfg.webStiffCutbackMm || 0) + '"/></div>');
      h.push('</div><div style="font-size:10px;color:var(--tx-2)">注：开启后每道加劲肋均垂直上翼缘、沿构件均匀排布并顶紧下翼缘。</div></div>');

    } else {
      // ── ④ 出图与导出（两张图：01 设计图 + 02 材料复核图） ──
      var isMatSheet = (cfg.activeSheet === "material" || cfg.activeSheet === "bom");
      h.push('<div style="font-size:11.5px;font-weight:700;margin-bottom:8px">4 双图排版与施工图导出</div>');
      h.push('<div class="pd-grid2">');
      h.push('<div class="pd-field"><label>当前图纸页</label><select id="pd-out-sheet">' +
        '<option value="design"' + (!isMatSheet ? ' selected' : '') + '>01 设计图(立面+节点)</option>' +
        '<option value="material"' + (isMatSheet ? ' selected' : '') + '>02 材料复核图(立面+材料表)</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>标准图幅(横版)</label><select id="pd-out-size">' +
        '<option value="A1"' + (cfg.sheetSize !== "A2" && cfg.sheetSize !== "A0" ? ' selected' : '') + '>A1 (841×594)</option>' +
        '<option value="A0"' + (cfg.sheetSize === "A0" ? ' selected' : '') + '>A0 (1189×841)</option>' +
        '<option value="A2"' + (cfg.sheetSize === "A2" ? ' selected' : '') + '>A2 (594×420)</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>刚架立面比例(模数)</label><select id="pd-out-escale">' +
        '<option value="auto"' + (cfg.elevScale === "auto" ? ' selected' : '') + '>自动模数</option>' +
        [25, 30, 40, 50, 60, 75, 80, 100, 120, 150].map(function (sc) { return '<option value="' + sc + '"' + (Number(cfg.elevScale) === sc ? ' selected' : '') + '>1:' + sc + '</option>'; }).join("") +
        '</select></div>');
      h.push('<div class="pd-field"><label>节点大样比例(模数)</label><select id="pd-out-dscale">' +
        [10, 15, 20, 25, 30].map(function (sc) { return '<option value="' + sc + '"' + (Number(cfg.detailScale || 10) === sc ? ' selected' : '') + '>1:' + sc + '</option>'; }).join("") +
        '</select></div>');
      h.push('<div class="pd-field"><label>画布底色主题</label><select id="pd-out-theme">' +
        '<option value="dark"' + (cfg.theme !== "light" ? ' selected' : '') + '>深色 CAD 看图</option>' +
        '<option value="light"' + (cfg.theme === "light" ? ' selected' : '') + '>白底蓝图打印</option>' +
        '</select></div>');
      h.push('<div class="pd-field"><label>边柱轴线定位</label><select id="pd-out-colalign">' +
        '<option value="outer_flush"' + (cfg.colAlignMode !== "outer_offset" && cfg.colAlignMode !== "bot_center" ? ' selected' : '') + '>外柱皮</option>' +
        '<option value="bot_center"' + (cfg.colAlignMode === "bot_center" ? ' selected' : '') + '>柱脚中心</option>' +
        '<option value="outer_offset"' + (cfg.colAlignMode === "outer_offset" ? ' selected' : '') + '>距外皮' + (cfg.colOuterOffsetMm || 200) + '</option>' +
        '</select></div>');
      h.push('</div>');

      h.push('<div style="padding:7px 8px;border:1px solid var(--bd-soft);border-radius:5px;margin-bottom:8px;background:var(--bg-card)">');
      h.push('<div class="pd-chk-row"><label><input type="checkbox" id="pd-blk-elev"' + (cfg.showElev !== false ? ' checked' : '') + '/>刚架立面图</label></div>');
      h.push('<div class="pd-chk-row"><label><input type="checkbox" id="pd-blk-det"' + (cfg.showDetails !== false ? ' checked' : '') + '/>设计图主节点大样（立面放大 + 节点板）</label></div>');
      h.push('<div class="pd-chk-row"><label><input type="checkbox" id="pd-blk-crane"' + (cfg.showCraneEnvelope !== false ? ' checked' : '') + '/>立面显示吊车虚线轮廓及左右上净距标注</label></div>');
      h.push('</div>');

      if (res && res.craneClearance && res.craneClearance.enabled) {
        h.push(renderCraneClearanceCardHTML(res.craneClearance));
      }

      h.push('<div class="pd-grid2">');
      h.push('<button type="button" class="pd-btn-primary" id="pd-exp-dxf" style="margin:0">📐 导出当前图 DXF</button>');
      h.push('<button type="button" class="ibtn" id="pd-exp-svg" style="height:32px">🖼 导出当前图 SVG</button>');
      h.push('<button type="button" class="ibtn" id="pd-exp-html" style="height:32px">🖨 打印版(双图)</button>');
      h.push('<button type="button" class="ibtn" id="pd-exp-calc" style="height:32px">📄 全榀节点计算书</button>');
      h.push('</div>');
      h.push('<div style="font-size:10px;color:var(--tx-2);margin-top:6px;line-height:1.45">说明：导出 DXF 采用 <b>1:100 模型空间基准</b>（A1 图框 84100×59400，1:40 立面为真实尺寸 2.5 倍，1:30 节点为真实尺寸 3.33 倍），常规标注文字一律 <b>300</b> 高。</div>');
    }

    h.push('</div>');

    // 3. 底部固定 [← 上一步] [下一步 →]
    h.push('<div class="raft-step-foot" style="display:flex;justify-content:space-between;padding:8px 10px;border-top:1px solid var(--bd-soft)">');
    h.push('<button type="button" class="ibtn" id="pd-prev-step"' + (state.step <= 0 ? ' disabled' : '') + '>← 上一步</button>');
    h.push('<button type="button" class="ibtn" id="pd-next-step"' + (state.step >= 3 ? ' disabled' : '') + '>下一步 →</button>');
    h.push('</div>');

    host.innerHTML = h.join("");
    bindSidebarEvents(host);
  }

  function bindSidebarEvents(host) {
    host.querySelectorAll("[data-pd-step]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.step = Number(btn.getAttribute("data-pd-step")) || 0;
        if (!state.result) { runCompute(); }
        renderSidebar();
        renderStage();
      });
    });
    var prevBtn = $("pd-prev-step"), nextBtn = $("pd-next-step");
    if (prevBtn) { prevBtn.addEventListener("click", function () { if (state.step > 0) { state.step--; renderSidebar(); } }); }
    if (nextBtn) { nextBtn.addEventListener("click", function () { if (state.step < 3) { state.step++; if (!state.result) { runCompute(); renderStage(); } renderSidebar(); } }); }

    // ① 参数绑定
    var cfg = ensureConfig();
    function bindCfg(id, key, parseFn, immediateRecompute) {
      var el = $(id);
      if (!el) { return; }
      el.addEventListener("change", function () {
        cfg[key] = parseFn ? parseFn(el) : el.value;
        if (immediateRecompute) { runCompute(); renderSidebar(); renderStage(); }
      });
    }
    bindCfg("pd-cfg-frameIdx", "frameIdx", function (e) { return Number(e.value) || 0; }, true);
    bindCfg("pd-cfg-steel", "steelGrade", null, false);
    bindCfg("pd-cfg-eave", "eaveConnType", null, false);
    bindCfg("pd-cfg-bgrade", "boltGrade", null, false);
    bindCfg("pd-cfg-bwork", "boltWorkType", null, false);
    bindCfg("pd-cfg-bdia", "boltDiaMode", function (e) { return e.value === "auto" ? "auto" : Number(e.value); }, false);
    bindCfg("pd-cfg-bstyle", "fixedBaseStyle", null, false);
    bindCfg("pd-cfg-weld", "weldGrade", null, false);
    bindCfg("pd-cfg-mu", "muFriction", function (e) { return Number(e.value) || 0.45; }, false);
    var elAlign = $("pd-cfg-colalign");
    if (elAlign) {
      elAlign.addEventListener("change", function () {
        state.userTouchedAlign = true;
        cfg.colAlignMode = elAlign.value;
        if (cfg.colAlignMode === "outer_offset" && !(Number(cfg.colOuterOffsetMm) > 0)) {
          cfg.colOuterOffsetMm = 200;
        }
        runCompute(); renderSidebar(); renderStage();
      });
    }
    var elOff = $("pd-cfg-coloff");
    if (elOff) {
      elOff.addEventListener("change", function () {
        state.userTouchedAlign = true;
        cfg.colOuterOffsetMm = Math.max(0, Number(elOff.value) || 0);
        runCompute(); renderSidebar(); renderStage();
      });
    }
    var syncAlignBtn = $("pd-btn-sync-align");
    if (syncAlignBtn) {
      syncAlignBtn.addEventListener("click", function () {
        state.userTouchedAlign = false;
        runCompute(); renderSidebar(); renderStage();
      });
    }
    bindCfg("pd-cfg-eavecap", "eaveCapMode", null, true);
    bindCfg("pd-cfg-maxlen", "maxTransportLenM", function (e) { return Math.max(6, Number(e.value) || 12); }, true);

    var autoBtn = $("pd-btn-autogen");
    if (autoBtn) {
      autoBtn.addEventListener("click", function () {
        state.jointOverrides = {};
        runCompute();
        state.step = 1;
        resetView();
        renderSidebar();
        renderStage();
      });
    }

    // ② 节点列表绑定
    var reAuto = $("pd-btn-reauto");
    if (reAuto) {
      reAuto.addEventListener("click", function () {
        state.jointOverrides = {};
        runCompute();
        renderSidebar();
        renderStage();
      });
    }
    host.querySelectorAll("[data-pd-jcard]").forEach(function (card) {
      var code = card.getAttribute("data-pd-jcard");
      card.addEventListener("mouseenter", function () {
        if (state.highlightCode !== code) {
          state.highlightCode = code;
          renderStageSVGOnly();
        }
      });
      card.addEventListener("mouseleave", function () {
        if (state.highlightCode === code) {
          state.highlightCode = "";
          renderStageSVGOnly();
        }
      });
      card.addEventListener("click", function () { openJointModal(code); });
    });
    host.querySelectorAll("[data-pd-splice-sel]").forEach(function (sel) {
      sel.addEventListener("change", function () {
        var nid = sel.getAttribute("data-pd-splice-sel");
        if (nid) {
          state.spliceNodeModes[nid] = sel.value;
          runCompute();
          renderSidebar();
          renderStage();
        }
      });
    });

    // ③ 加劲肋绑定（实时重画立面图）
    bindCfg("pd-s6-en", "enableKinkStiffener", function (e) { return !!e.checked; }, true);
    bindCfg("pd-s6-t", "kinkStiffThick", function (e) { return Number(e.value) || 0; }, true);
    bindCfg("pd-s7-mode", "webStiffMode", null, true);
    bindCfg("pd-s7-sp", "webStiffSpacingMm", function (e) { return Number(e.value) || 1800; }, true);
    bindCfg("pd-s7-t", "webStiffThick", function (e) { return Number(e.value) || 8; }, true);
    bindCfg("pd-s7-cut", "webStiffCutbackMm", function (e) { return Math.max(0, Number(e.value) || 0); }, true);

    // ④ 出图绑定
    var outSheetEl = $("pd-out-sheet");
    if (outSheetEl) {
      outSheetEl.addEventListener("change", function () {
        var cfg = ensureConfig();
        cfg.activeSheet = outSheetEl.value;
        state.selectedBomKey = "";
        runCompute(); resetView(); renderSidebar(); renderStage();
      });
    }
    bindCfg("pd-out-size", "sheetSize", null, true);
    bindCfg("pd-out-escale", "elevScale", function (e) { return e.value === "auto" ? "auto" : Number(e.value); }, true);
    bindCfg("pd-out-dscale", "detailScale", function (e) { return Number(e.value) || 10; }, true);
    bindCfg("pd-out-theme", "theme", null, true);
    bindCfg("pd-blk-elev", "showElev", function (e) { return !!e.checked; }, true);
    bindCfg("pd-blk-det", "showDetails", function (e) { return !!e.checked; }, true);
    bindCfg("pd-blk-crane", "showCraneEnvelope", function (e) { return !!e.checked; }, true);
    var outAlign = $("pd-out-colalign");
    if (outAlign) {
      outAlign.addEventListener("change", function () {
        state.userTouchedAlign = true;
        cfg.colAlignMode = outAlign.value;
        if (cfg.colAlignMode === "outer_offset" && !(Number(cfg.colOuterOffsetMm) > 0)) { cfg.colOuterOffsetMm = 200; }
        runCompute(); renderSidebar(); renderStage();
      });
    }

    if ($("pd-exp-dxf")) { $("pd-exp-dxf").addEventListener("click", exportDXF); }
    if ($("pd-exp-svg")) { $("pd-exp-svg").addEventListener("click", exportSVG); }
    if ($("pd-exp-html")) { $("pd-exp-html").addEventListener("click", exportPrintableHTML); }
    if ($("pd-exp-calc")) { $("pd-exp-calc").addEventListener("click", exportCalcBookHTML); }
  }

  // =========================================================================
  // 通用 CAD 矢量 SVG viewBox 无限无损缩放/拖拽引擎（支持主图框 & 节点设置弹窗）
  // =========================================================================
  function getSvgBaseDims(svg) {
    if (!svg) { return { w: 841, h: 594 }; }
    var bw = Number(svg.getAttribute("data-base-w"));
    var bh = Number(svg.getAttribute("data-base-h"));
    if (isFinite(bw) && bw > 0 && isFinite(bh) && bh > 0) { return { w: bw, h: bh }; }
    var vb = (svg.getAttribute("viewBox") || "0 0 841 594").trim().split(/\s+/).map(Number);
    return { w: (vb[2] > 0 ? vb[2] : 841), h: (vb[3] > 0 ? vb[3] : 594) };
  }

  function clientToSvgPoint(svg, clientX, clientY) {
    if (!svg) { return { x: 0, y: 0 }; }
    if (svg.getScreenCTM) {
      var ctm = svg.getScreenCTM();
      if (ctm && ctm.inverse) {
        var pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        var out = pt.matrixTransform(ctm.inverse());
        return { x: out.x, y: out.y };
      }
    }
    var r = svg.getBoundingClientRect();
    var vb = (svg.getAttribute("viewBox") || "0 0 841 594").trim().split(/\s+/).map(Number);
    return {
      x: vb[0] + ((clientX - r.left) / Math.max(1, r.width)) * vb[2],
      y: vb[1] + ((clientY - r.top) / Math.max(1, r.height)) * vb[3]
    };
  }

  function applySvgViewBox(svg, cam, labelEl) {
    if (!svg) { return; }
    var base = getSvgBaseDims(svg);
    var vw = base.w / cam.zoom;
    var vh = base.h / cam.zoom;
    svg.setAttribute("viewBox", cam.vbX.toFixed(3) + " " + cam.vbY.toFixed(3) + " " + vw.toFixed(3) + " " + vh.toFixed(3));
    if (labelEl) { labelEl.textContent = Math.round(cam.zoom * 100) + "%"; }
  }

  function resetCameraObj(cam, svg, labelEl) {
    cam.zoom = 1;
    cam.vbX = 0;
    cam.vbY = 0;
    applySvgViewBox(svg, cam, labelEl);
  }

  function bindSvgPanZoom(containerEl, getSvgFn, cam, getLabelFn, onClickFn) {
    if (!containerEl || containerEl._pdPanZoomBound) { return; }
    containerEl._pdPanZoomBound = true;
    var dragging = false, moved = false, startClientX = 0, startClientY = 0, startSvgPt = null, startVbX = 0, startVbY = 0;
    var lastMidDownTime = 0, lastMidDownX = 0, lastMidDownY = 0;

    containerEl.addEventListener("wheel", function (ev) {
      var svg = getSvgFn();
      if (!svg) { return; }
      ev.preventDefault();
      var base = getSvgBaseDims(svg);
      var beforePt = clientToSvgPoint(svg, ev.clientX, ev.clientY);
      var fac = ev.deltaY < 0 ? 1.22 : (1 / 1.22);
      var oldZ = cam.zoom;
      var newZ = Math.max(0.2, Math.min(100, oldZ * fac));
      if (Math.abs(newZ - oldZ) < 1e-6) { return; }
      var oldW = base.w / oldZ, oldH = base.h / oldZ;
      var newW = base.w / newZ, newH = base.h / newZ;
      var rx = (beforePt.x - cam.vbX) / Math.max(1e-6, oldW);
      var ry = (beforePt.y - cam.vbY) / Math.max(1e-6, oldH);
      cam.zoom = newZ;
      cam.vbX = beforePt.x - rx * newW;
      cam.vbY = beforePt.y - ry * newH;
      applySvgViewBox(svg, cam, getLabelFn ? getLabelFn() : null);
    }, { passive: false });

    // 仅中键（滚轮按下 button===1）拖拽平移，双击中键复位（与 CAD 及主画布操作习惯一致）
    containerEl.addEventListener("mousedown", function (ev) {
      if (ev.button !== 1) { return; }
      if (ev.target && ev.target.closest && ev.target.closest(".pd-modal-svg-tools")) { return; }
      var svg = getSvgFn();
      if (!svg) { return; }
      ev.preventDefault();
      var now = Date.now();
      if (now - lastMidDownTime < 350 && Math.hypot(ev.clientX - lastMidDownX, ev.clientY - lastMidDownY) < 6) {
        lastMidDownTime = 0;
        dragging = false;
        containerEl.classList.remove("dragging");
        resetCameraObj(cam, svg, getLabelFn ? getLabelFn() : null);
        return;
      }
      lastMidDownTime = now;
      lastMidDownX = ev.clientX;
      lastMidDownY = ev.clientY;
      dragging = true;
      moved = false;
      startClientX = ev.clientX;
      startClientY = ev.clientY;
      startSvgPt = clientToSvgPoint(svg, ev.clientX, ev.clientY);
      startVbX = cam.vbX;
      startVbY = cam.vbY;
      containerEl.classList.add("dragging");
    });

    containerEl.addEventListener("auxclick", function (ev) {
      if (ev.button === 1) { ev.preventDefault(); }
    });

    window.addEventListener("mousemove", function (ev) {
      if (!dragging) { return; }
      if (!containerEl.isConnected) { dragging = false; return; }
      var svg = getSvgFn();
      if (!svg || !startSvgPt) { return; }
      if (Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) > 4) { moved = true; }
      // 用起始 viewBox 计算像素→SVG 坐标换算比例，拖拽手势 1:1 跟手无抖动
      var r = svg.getBoundingClientRect();
      var base = getSvgBaseDims(svg);
      var vw = base.w / cam.zoom, vh = base.h / cam.zoom;
      var scale = Math.max(vw / Math.max(1, r.width), vh / Math.max(1, r.height));
      cam.vbX = startVbX - (ev.clientX - startClientX) * scale;
      cam.vbY = startVbY - (ev.clientY - startClientY) * scale;
      applySvgViewBox(svg, cam, getLabelFn ? getLabelFn() : null);
    });

    window.addEventListener("mouseup", function (ev) {
      if (!dragging) { return; }
      if (!containerEl.isConnected) { dragging = false; return; }
      if (ev.button != null && ev.button !== 1) { return; }
      dragging = false;
      containerEl.classList.remove("dragging");
    });

    containerEl.addEventListener("dblclick", function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest(".pd-modal-svg-tools")) { return; }
      if (ev.target && ev.target.closest && ev.target.closest("[data-joint-code]")) { return; }
      if (ev.target && ev.target.closest && ev.target.closest("[data-bom-key]")) { return; }
      resetCameraObj(cam, getSvgFn(), getLabelFn ? getLabelFn() : null);
    });

    if (onClickFn) {
      containerEl.addEventListener("click", function (ev) {
        if (ev.button !== 0) { return; }
        onClickFn(ev);
      });
    }
  }

  // =========================================================================
  // 中央交互详图画布 (#portalDetailStage)
  // =========================================================================
  function getStageCam() {
    return {
      get zoom() { return state.zoom; }, set zoom(v) { state.zoom = v; },
      get vbX() { return state.vbX; }, set vbX(v) { state.vbX = v; },
      get vbY() { return state.vbY; }, set vbY(v) { state.vbY = v; }
    };
  }
  function getModalCam() {
    return {
      get zoom() { return state.modalZoom; }, set zoom(v) { state.modalZoom = v; },
      get vbX() { return state.modalVbX; }, set vbX(v) { state.modalVbX = v; },
      get vbY() { return state.modalVbY; }, set vbY(v) { state.modalVbY = v; }
    };
  }
  function getBomModalCam() {
    return {
      get zoom() { return state.bomModalZoom; }, set zoom(v) { state.bomModalZoom = v; },
      get vbX() { return state.bomModalVbX; }, set vbX(v) { state.bomModalVbX = v; },
      get vbY() { return state.bomModalVbY; }, set vbY(v) { state.bomModalVbY = v; }
    };
  }
  function getStageSvg() {
    var cv = $("pd-stage-canvas");
    return cv ? cv.querySelector("svg") : null;
  }
  function resetView() { resetCameraObj(getStageCam(), getStageSvg(), $("pd-zoom-lbl")); }
  function applyTransform() { applySvgViewBox(getStageSvg(), getStageCam(), $("pd-zoom-lbl")); }

  function renderStage() {
    var stg = $("portalDetailStage");
    if (!stg) { return; }
    var cfg = ensureConfig();
    stg.classList.toggle("light", cfg.theme === "light");
    if (!state.scene) { runCompute(); }
    if (!stg.querySelector(".pd-stage-bar")) {
      stg.innerHTML =
        '<div class="pd-stage-bar">' +
          '<div class="pd-stage-bar-grp"><b id="pd-stage-title">门式刚架设计详图</b><span id="pd-stage-hint" style="color:var(--tx-2)">滚轮缩放(20%~10000%) · 中键拖拽平移 · 双击中键复位 · 左键单击节点弹窗设置</span></div>' +
          '<div class="pd-stage-bar-grp">' +
            '<div id="pd-sheet-tabs" style="display:inline-flex;gap:3px;margin-right:6px">' +
              '<button type="button" class="ibtn" id="pd-tab-design" style="height:22px;padding:0 8px">01 设计图</button>' +
              '<button type="button" class="ibtn" id="pd-tab-material" style="height:22px;padding:0 8px">02 材料复核图</button>' +
            '</div>' +
            '<span id="pd-zoom-lbl" style="font-family:monospace;min-width:48px;text-align:right">100%</span>' +
            '<button type="button" class="ibtn" id="pd-btn-fit" style="height:22px;padding:0 7px">适应画布</button>' +
            '<button type="button" class="ibtn" id="pd-btn-theme" style="height:22px;padding:0 7px">深/浅底色</button>' +
            '<button type="button" class="ibtn" id="pd-btn-quick-dxf" style="height:22px;padding:0 7px">导出 DXF</button>' +
          '</div>' +
        '</div>' +
        '<div class="pd-stage-viewport" id="pd-stage-vp"><div class="pd-stage-canvas" id="pd-stage-canvas"></div></div>';
      bindStageInteractions();
    }
    var ttl = $("pd-stage-title");
    if (ttl && state.result) {
      var ccInfo = state.result.craneClearance;
      var ccSuffix = (ccInfo && ccInfo.enabled && !ccInfo.isSuspended)
        ? (ccInfo.ok ? " · 吊车净距✔" : " · ⚠吊车净距超限")
        : "";
      ttl.textContent = state.result.frameTag + " 单榀设计详图 · " + state.result.summary.passCount + "/" + state.result.summary.totalGroups + " 节点通过" + ccSuffix;
    }
    var isMatActive = (cfg.activeSheet === "material" || cfg.activeSheet === "bom");
    var hintEl = $("pd-stage-hint");
    if (hintEl) {
      hintEl.textContent = isMatActive
        ? "滚轮缩放 · 中键拖拽平移 · 单击右侧材料表项高亮(Esc/点空白取消) · 双击弹出板件详图与重量校核"
        : "滚轮缩放(20%~10000%) · 中键拖拽平移 · 双击中键复位 · 左键单击节点弹窗设置";
    }
    var tabDes = $("pd-tab-design"), tabMat = $("pd-tab-material");
    if (tabDes) {
      tabDes.style.borderColor = !isMatActive ? "var(--accent)" : "";
      tabDes.style.fontWeight = !isMatActive ? "700" : "";
    }
    if (tabMat) {
      tabMat.style.borderColor = isMatActive ? "var(--accent)" : "";
      tabMat.style.fontWeight = isMatActive ? "700" : "";
    }
    renderStageSVGOnly();
    applyTransform();
  }

  function renderStageSVGOnly() {
    var cv = $("pd-stage-canvas");
    if (!cv || !state.scene || !global.FramePortalDetailScene) { return; }
    var cfg = ensureConfig();
    var isMatActive = (cfg.activeSheet === "material" || cfg.activeSheet === "bom");
    cv.innerHTML = global.FramePortalDetailScene.renderSheetSVG(state.scene, {
      theme: cfg.theme,
      highlightCode: state.highlightCode,
      highlightBomKey: isMatActive ? state.selectedBomKey : "",
      screenCad: true
    });
    applyTransform();
  }

  function clearStageBomHighlight() {
    if (!state.selectedBomKey) { return; }
    state.selectedBomKey = "";
    updateStageBomHighlight("");
  }

  // 原地更新材料复核选中行与图面高亮叠加层（不重建 SVG DOM，确保双击 dblclick 稳定触发且零闪烁）
  function updateStageBomHighlight(bomKey) {
    var svg = getStageSvg();
    var sc = state.scene;
    if (!svg || !sc) { return; }
    var cfg = ensureConfig();
    var isLight = cfg.theme === "light";
    var hlStroke = isLight ? "#ea580c" : "#facc15";
    var hlFill = isLight ? "rgba(234,88,12,0.22)" : "rgba(250,204,21,0.26)";
    var selFill = isLight ? "rgba(234,88,12,0.16)" : "rgba(250,204,21,0.20)";
    var H = Number(sc.height) || Number(svg.getAttribute("data-base-h")) || 0;
    var ns = "http://www.w3.org/2000/svg";

    // 1. 更新表格行选中样式（不替换 <rect> 节点本身）
    svg.querySelectorAll("[data-bom-key]").forEach(function (rect) {
      var match = !!bomKey && rect.getAttribute("data-bom-key") === bomKey;
      rect.classList.toggle("pd-bom-selected", match);
      rect.setAttribute("fill", match ? selFill : "transparent");
      rect.setAttribute("stroke", match ? hlStroke : "transparent");
      if (match) { rect.setAttribute("stroke-width", "1.2"); }
      else { rect.removeAttribute("stroke-width"); }
    });

    // 2. 原地刷新图面对应位置高亮叠加层
    var overlay = svg.querySelector("g.pd-bom-hl-overlay");
    if (!overlay) {
      overlay = document.createElementNS(ns, "g");
      overlay.setAttribute("class", "pd-bom-hl-overlay");
      overlay.setAttribute("pointer-events", "none");
      var firstHit = svg.querySelector(".pd-hitbox");
      if (firstHit) { svg.insertBefore(overlay, firstHit); }
      else { svg.appendChild(overlay); }
    }
    while (overlay.firstChild) { overlay.removeChild(overlay.firstChild); }

    var targets = (bomKey && sc.bomTargets && sc.bomTargets[bomKey]) || [];
    targets.forEach(function (sh) {
      var el = null;
      if (sh.type === "poly" && sh.pts && sh.pts.length >= 2) {
        el = document.createElementNS(ns, "polygon");
        el.setAttribute("points", sh.pts.map(function (pt) {
          return fx(pt[0], 2) + "," + fx(H - pt[1], 2);
        }).join(" "));
        el.setAttribute("stroke-linejoin", "round");
      } else if (sh.type === "rect") {
        el = document.createElementNS(ns, "rect");
        el.setAttribute("x", fx(sh.x, 2));
        el.setAttribute("y", fx(H - (sh.y + sh.h), 2));
        el.setAttribute("width", fx(sh.w, 2));
        el.setAttribute("height", fx(sh.h, 2));
        el.setAttribute("rx", "1.6");
      } else if (sh.type === "circle") {
        el = document.createElementNS(ns, "circle");
        el.setAttribute("cx", fx(sh.cx, 2));
        el.setAttribute("cy", fx(H - sh.cy, 2));
        el.setAttribute("r", fx(sh.r, 2));
      }
      if (el) {
        el.setAttribute("fill", hlFill);
        el.setAttribute("stroke", hlStroke);
        el.setAttribute("stroke-width", "2.4");
        el.setAttribute("vector-effect", "non-scaling-stroke");
        overlay.appendChild(el);
      }
    });
  }

  function bindStageInteractions() {
    var vp = $("pd-stage-vp");
    if (!vp) { return; }
    bindSvgPanZoom(vp, getStageSvg, getStageCam(), function () { return $("pd-zoom-lbl"); }, function (ev) {
      var bomEl = ev.target && ev.target.closest ? ev.target.closest("[data-bom-key]") : null;
      if (bomEl) {
        var bKey = bomEl.getAttribute("data-bom-key");
        if (bKey) {
          state.selectedBomKey = bKey;
          updateStageBomHighlight(bKey);
          return;
        }
      }
      var t = ev.target && ev.target.closest ? ev.target.closest("[data-joint-code]") : null;
      if (t) {
        clearStageBomHighlight();
        var code = t.getAttribute("data-joint-code");
        if (code) { openJointModal(code); }
        return;
      }
      // 点击图纸空白处解除材料复核高亮
      clearStageBomHighlight();
    });
    if (!global._pdBomEscBound) {
      global._pdBomEscBound = true;
      window.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape" && state.active && !state.modalOpen && !state.bomModalOpen && state.selectedBomKey) {
          clearStageBomHighlight();
        }
      });
    }
    vp.addEventListener("dblclick", function (ev) {
      var bomEl = ev.target && ev.target.closest ? ev.target.closest("[data-bom-key]") : null;
      if (!bomEl) { return; }
      var bKey = bomEl.getAttribute("data-bom-key");
      if (bKey) {
        ev.preventDefault();
        ev.stopPropagation();
        state.selectedBomKey = bKey;
        updateStageBomHighlight(bKey);
        openBomModal(bKey);
      }
    });

    if ($("pd-tab-design")) {
      $("pd-tab-design").addEventListener("click", function () {
        var cfg = ensureConfig();
        cfg.activeSheet = "design";
        state.selectedBomKey = "";
        runCompute(); resetView(); renderStage();
        if (state.step === 3) { renderSidebar(); }
      });
    }
    if ($("pd-tab-material")) {
      $("pd-tab-material").addEventListener("click", function () {
        var cfg = ensureConfig();
        cfg.activeSheet = "material";
        state.selectedBomKey = "";
        runCompute(); resetView(); renderStage();
        if (state.step === 3) { renderSidebar(); }
      });
    }
    if ($("pd-btn-fit")) { $("pd-btn-fit").addEventListener("click", resetView); }
    if ($("pd-btn-theme")) {
      $("pd-btn-theme").addEventListener("click", function () {
        var cfg = ensureConfig();
        cfg.theme = cfg.theme === "light" ? "dark" : "light";
        renderStage();
        if (state.step === 3) { renderSidebar(); }
      });
    }
    if ($("pd-btn-quick-dxf")) { $("pd-btn-quick-dxf").addEventListener("click", exportDXF); }
  }

  // =========================================================================
  // 节点详细设置双栏实时模态弹窗 (#portalJointModal)
  // =========================================================================
  function ensureModalEl() {
    var el = $("portalJointModal");
    if (!el) {
      el = document.createElement("div");
      el.id = "portalJointModal";
      el.className = "hidden";
      document.body.appendChild(el);
      el.addEventListener("click", function (ev) {
        if (ev.target === el) { closeJointModal(); }
      });
      window.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape" && state.modalOpen) { closeJointModal(); }
      });
    }
    return el;
  }

  function findGroup(code) {
    if (!state.result || !state.result.groups) { return null; }
    for (var i = 0; i < state.result.groups.length; i++) {
      if (state.result.groups[i].code === code) { return state.result.groups[i]; }
    }
    return state.result.groups[0] || null;
  }

  function openJointModal(code) {
    var g = findGroup(code);
    if (!g) { return; }
    state.modalOpen = true;
    state.modalCode = g.code;
    state.modalTab = "svg";
    state.modalDraftParams = JSON.parse(JSON.stringify((g.calc && g.calc.params) || {}));
    state.modalSplitOne = false;
    state.modalSplitNodeId = (g.instances && g.instances[0]) ? g.instances[0].nodeId : null;
    state.modalZoom = 1;
    state.modalVbX = 0;
    state.modalVbY = 0;
    renderJointModal();
  }

  function closeJointModal() {
    state.modalOpen = false;
    var el = $("portalJointModal");
    if (el) { el.classList.add("hidden"); }
  }

  function renderJointModal() {
    var el = ensureModalEl();
    var g = findGroup(state.modalCode);
    if (!g) { closeJointModal(); return; }
    var cfg = ensureConfig();
    var liveCalc = global.FramePortalJoint.recalcSingleGroup(g, state.modalDraftParams, cfg) || g.calc;
    var liveGroup = Object.assign({}, g, { calc: liveCalc, ok: liveCalc.ok, maxRatio: liveCalc.maxRatio });

    var groups = state.result.groups;
    var idx = groups.findIndex(function (x) { return x.code === g.code; });

    var h = [];
    h.push('<div class="pd-modal-box">');
    // 顶栏：[◀] 下拉选择节点 [▶] + 状态 + [✕]
    h.push('<div class="pd-modal-head">');
    h.push('<div class="pd-modal-nav"><span>⚙ 节点详细设置 ·</span>' +
      '<button type="button" class="ibtn" id="pd-m-prev"' + (idx <= 0 ? ' disabled' : '') + '>◀</button>' +
      '<select id="pd-m-sel">' + groups.map(function (gr) {
        return '<option value="' + esc(gr.code) + '"' + (gr.code === g.code ? ' selected' : '') + '>[' + esc(gr.code) + '] ' + esc(gr.title) + ' (×' + gr.count + ')</option>';
      }).join("") + '</select>' +
      '<button type="button" class="ibtn" id="pd-m-next"' + (idx >= groups.length - 1 ? ' disabled' : '') + '>▶</button></div>');
    h.push('<div style="display:flex;align-items:center;gap:10px">' +
      '<span id="pd-m-status" style="font-size:12px;font-weight:700;color:' + (liveCalc.ok ? '#22c55e' : '#ef4444') + '">' + (liveCalc.ok ? '✔ 全部满足' : '✘ 存在超限') + ' (η=' + fx(liveCalc.maxRatio, 2) + ')</span>' +
      '<button type="button" class="ibtn" id="pd-m-close">✕</button></div>');
    h.push('</div>');

    // 双栏主体
    h.push('<div class="pd-modal-body">');

    // 左栏：大样图 / 验算表 / 计算书 + KPI 卡
    h.push('<div class="pd-modal-left">');
    h.push('<div class="pd-tabs">' +
      '<button type="button" class="pd-tab-btn' + (state.modalTab === "svg" ? ' active' : '') + '" data-pd-mtab="svg">节点大样详图</button>' +
      '<button type="button" class="pd-tab-btn' + (state.modalTab === "checks" ? ' active' : '') + '" data-pd-mtab="checks">验算项目表</button>' +
      '<button type="button" class="pd-tab-btn' + (state.modalTab === "calc" ? ' active' : '') + '" data-pd-mtab="calc">详细计算书</button>' +
      '</div>');
    h.push('<div id="pd-m-left-view">' + buildModalLeftContent(liveGroup, cfg) + '</div>');
    h.push('</div>');

    // 右栏：随节点类型自适应参数表单
    h.push('<div class="pd-modal-right" id="pd-m-form">');
    h.push(buildModalFormHTML(g, state.modalDraftParams, liveCalc));
    h.push('</div>');

    h.push('</div>');

    // 底栏：恢复自动默认 + 拆出归并 + 取消 + 确定并更新详图
    h.push('<div class="pd-modal-foot">');
    h.push('<div style="display:flex;align-items:center;gap:12px">' +
      '<button type="button" class="ibtn" id="pd-m-reset">↺ 恢复自动默认</button>' +
      (g.count > 1 ? ('<label style="font-size:11.5px;display:flex;align-items:center;gap:5px;cursor:pointer"><input type="checkbox" id="pd-m-split"' + (state.modalSplitOne ? ' checked' : '') + '/>拆出归并（仅修改第 1 处单点）</label>') : '') +
      '</div>');
    h.push('<div style="display:flex;align-items:center;gap:8px">' +
      '<button type="button" class="ibtn" id="pd-m-cancel">取消</button>' +
      '<button type="button" class="pd-btn-primary" id="pd-m-apply" style="width:auto;padding:0 16px;margin:0">✔ 确定并更新详图</button>' +
      '</div>');
    h.push('</div>');
    h.push('</div>');

    el.innerHTML = h.join("");
    el.classList.remove("hidden");
    bindModalEvents(el, g, groups, idx);
  }

  function buildModalLeftContent(liveGroup, cfg) {
    var c = liveGroup.calc;
    var h = [];
    if (state.modalTab === "svg") {
      h.push('<div class="pd-modal-svg-box" id="pd-m-svg-box">' +
        '<div class="pd-modal-svg-tools">' +
          '<span style="opacity:0.75">滚轮缩放·中键拖拽</span>' +
          '<span id="pd-m-zoom-lbl" style="font-family:monospace;min-width:38px;text-align:right">' + Math.round(state.modalZoom * 100) + '%</span>' +
          '<button type="button" id="pd-m-svg-fit">适应</button>' +
        '</div>' +
        global.FramePortalDetailScene.renderJointDetailSVG(liveGroup, cfg, { theme: cfg.theme, screenCad: true }) +
      '</div>');
      // 底部 4 张 KPI 卡片
      var kpis = (c.checks || []).slice(0, 4);
      h.push('<div class="pd-kpi-row">');
      kpis.forEach(function (ck) {
        h.push('<div class="pd-kpi"><div class="pd-kpi-lbl">' + esc(ck.name.slice(0, 10)) + '</div>' +
          '<div class="pd-kpi-val">' + esc(String(ck.val).slice(0, 16)) + '</div>' +
          '<div class="pd-kpi-eta" style="color:' + (ck.ok ? '#22c55e' : '#ef4444') + '">η=' + fx(ck.ratio, 2) + ' ' + (ck.ok ? '✔' : '✘') + '</div></div>');
      });
      h.push('</div>');
      if (c.forces && c.forces.MnegCombo) {
        h.push('<div style="font-size:10.8px;color:var(--tx-2);margin-top:6px">💡 控制组合：' + esc(c.forces.MnegCombo) + ' (M-=-' + fx(c.forces.Mneg, 1) + ') & ' + esc(c.forces.MposCombo || "—") + ' (M+=+' + fx(c.forces.Mpos, 1) + ' kN·m)</div>');
      }
      if (c.clearances && !c.clearances.ok) {
        h.push('<div style="font-size:11px;color:#f87171;margin-top:4px;font-weight:600">⚠ 碰撞告警：' + esc(c.clearances.collisions.map(function (x) { return x.msg; }).join("；")) + '</div>');
      }
    } else if (state.modalTab === "checks") {
      h.push('<table class="pd-calc-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th>η</th><th>结论</th></tr></thead><tbody>');
      (c.checks || []).forEach(function (ck) {
        h.push('<tr><td>' + esc(ck.name) + '</td><td>' + esc(ck.val) + '</td><td>' + esc(ck.lim) + '</td><td>' + fx(ck.ratio, 3) + '</td><td style="color:' + (ck.ok ? '#22c55e' : '#ef4444') + '">' + (ck.ok ? '✔' : '✘') + '</td></tr>');
      });
      h.push('</tbody></table>');
    } else {
      h.push('<div style="font-size:11.5px;line-height:1.55">' + global.FramePortalJoint.renderJointCalcHTML(liveGroup, cfg) + '</div>');
    }
    return h.join("");
  }

  function buildModalFormHTML(g, dp, liveCalc) {
    var h = [];
    if (g.kind === "ZJ") {
      h.push('<div class="pd-sec-hdr"><span>1. 柱脚构造与底板尺寸</span></div>');
      h.push('<div class="pd-grid2">');
      if (g.rep.isFixed) {
        h.push('<div class="pd-field"><label>刚接柱脚型式</label><select data-pf="baseStyle">' +
          '<option value="plate"' + (dp.baseStyle !== "boot" ? ' selected' : '') + '>平板加劲肋式刚接(默认)</option>' +
          '<option value="boot"' + (dp.baseStyle === "boot" ? ' selected' : '') + '>靴梁式刚接</option></select></div>');
      }
      h.push('<div class="pd-field"><label>底板长 L (mm)</label><input type="number" step="10" data-pf="Lbase" value="' + (dp.Lbase || 560) + '"/></div>');
      h.push('<div class="pd-field"><label>底板宽 B (mm)</label><input type="number" step="10" data-pf="Bbase" value="' + (dp.Bbase || 360) + '"/></div>');
      h.push('<div class="pd-field"><label>底板厚 t (mm)</label><input type="number" step="2" data-pf="tBase" value="' + (dp.tBase || 22) + '"/></div>');
      h.push('<div class="pd-field"><label>锚栓直径 (mm)</label><select data-pf="anchorD">' +
        [20, 24, 27, 30, 36].map(function (d) { return '<option value="' + d + '"' + (Number(dp.anchorD) === d ? ' selected' : '') + '>M' + d + '</option>'; }).join("") + '</select></div>');
      h.push('<div class="pd-field"><label>每侧锚栓数</label><input type="number" min="1" max="4" data-pf="nAnchorSide" value="' + (dp.nAnchorSide || 2) + '"/></div>');
      h.push('</div>');
      h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="useShearKey"' + (dp.useShearKey ? ' checked' : '') + '/>柱底设置抗剪键</label></div>');
    } else if (g.kind === "J-C") {
      h.push('<div class="pd-sec-hdr"><span>1. 吊车实腹钢牛腿与吊车梁尺寸</span></div>');
      h.push('<div class="pd-grid2">');
      h.push('<div class="pd-field"><label>最大轮压 Dmax (kN)</label><input type="number" step="5" data-pf="Dmax" value="' + (dp.Dmax || 180) + '"/></div>');
      h.push('<div class="pd-field"><label>下柱面至轨中 e (mm)</label><input type="number" step="10" data-pf="eccMm" value="' + (dp.eccMm || 450) + '"/></div>');
      h.push('<div class="pd-field"><label>悬臂总长 L (mm)</label><input type="number" step="10" data-pf="cantL" value="' + (dp.cantL || 650) + '"/></div>');
      h.push('<div class="pd-field"><label>根部高度 hRoot (mm)</label><input type="number" step="10" data-pf="hRoot" value="' + (dp.hRoot || 500) + '"/></div>');
      h.push('<div class="pd-field"><label>端部高度 hTip (mm)</label><input type="number" step="10" data-pf="hTip" value="' + (dp.hTip || 280) + '"/></div>');
      h.push('<div class="pd-field"><label>翼缘厚 tf (mm)</label><input type="number" step="2" data-pf="tfCorbel" value="' + (dp.tfCorbel || 14) + '"/></div>');
      h.push('<div class="pd-field"><label>腹板厚 tw (mm)</label><input type="number" step="2" data-pf="twCorbel" value="' + (dp.twCorbel || 10) + '"/></div>');
      h.push('<div class="pd-field"><label>吊车梁高 H (mm · 图集估算)</label><input type="number" step="10" data-pf="craneBeamH" value="' + (dp.craneBeamH || 624) + '"/></div>');
      h.push('<div class="pd-field"><label>钢轨高度 hRail (mm)</label><input type="number" step="2" data-pf="railH" value="' + (dp.railH || 120) + '"/></div>');
      h.push('<div class="pd-field"><label>支承肋厚 (mm)</label><input type="number" step="2" data-pf="bearRibT" value="' + (dp.bearRibT || 12) + '"/></div>');
      h.push('<div class="pd-field"><label>制动连接板厚 (mm)</label><input type="number" step="2" data-pf="tiePlateT" value="' + (dp.tiePlateT || 12) + '"/></div>');
      h.push('</div>');
    } else if (g.kind === "J-M" && g.rep.isRocker) {
      h.push('<div class="pd-sec-hdr"><span>1. 摇摆中柱顶封头铰接参数</span></div>');
      h.push('<div class="pd-grid2">');
      h.push('<div class="pd-field"><label>封头板厚 t (mm)</label><input type="number" step="2" data-pf="capT" value="' + (dp.capT || 20) + '"/></div>');
      h.push('<div class="pd-field"><label>定位螺栓直径</label><select data-pf="boltD">' +
        [16, 20, 22, 24].map(function (d) { return '<option value="' + d + '"' + (Number(dp.boltD) === d ? ' selected' : '') + '>M' + d + '</option>'; }).join("") + '</select></div>');
      h.push('<div class="pd-field"><label>螺栓数量</label><input type="number" min="2" max="4" step="2" data-pf="nBolts" value="' + (dp.nBolts || 4) + '"/></div>');
      h.push('<div class="pd-field"><label>承压竖肋厚 (mm)</label><input type="number" step="2" data-pf="stiffT" value="' + (dp.stiffT || 10) + '"/></div>');
      h.push('</div>');
    } else {
      // 端板刚接（J-E / J-R / J-S / J-M 刚接）
      h.push('<div class="pd-sec-hdr"><span>1. 连接方式与端板尺寸</span><button type="button" class="ibtn" id="pd-m-autoopt" style="height:20px;font-size:10.5px;padding:0 6px">⚡自动优选</button></div>');
      if (g.kind === "J-S") {
        var curSpliceMode = dp._spliceNodeMode || "bolt_splice";
        h.push('<div class="pd-field" style="margin-bottom:6px"><label>变截面节点构造（梁法兰拼接 / 垂直上翼缘加劲板二选一）</label><select data-pf="_spliceNodeMode">' +
          '<option value="bolt_splice"' + (curSpliceMode === "bolt_splice" ? ' selected' : '') + '>梁法兰(端板)拼接节点（默认·上伸带栓）</option>' +
          '<option value="welded_kink"' + (curSpliceMode === "welded_kink" ? ' selected' : '') + '>改为工厂焊接 + 垂直上翼缘加劲板 (S6)</option>' +
          '<option value="none"' + (curSpliceMode === "none" ? ' selected' : '') + '>改为直接焊接不设加劲板</option>' +
          '</select></div>');
      }
      h.push('<div class="pd-grid2">');
      if (g.kind === "J-E" || g.kind === "J-M") {
        var isFlushM = (dp.eaveCapMode === "flush_top" || dp.eaveCapMode === "flush_roof");
        h.push('<div class="pd-field"><label>梁柱连接方式</label><select data-pf="connType">' +
          '<option value="vertical"' + (dp.connType !== "horizontal" ? ' selected' : '') + '>竖接（端板竖放）</option>' +
          '<option value="horizontal"' + (dp.connType === "horizontal" ? ' selected' : '') + '>平接（柱顶水平端板）</option></select></div>');
        if (dp.connType !== "horizontal") {
          h.push('<div class="pd-field"><label>檐口顶部构造</label><select data-pf="eaveCapMode">' +
            '<option value="standard_top_ext"' + (!isFlushM ? ' selected' : '') + '>双端板外伸+顺坡斜封板</option>' +
            '<option value="flush_top"' + (isFlushM ? ' selected' : '') + '>屋面齐平无上外伸(斜封板)</option></select></div>');
        }
        h.push('<div class="pd-field"><label>柱翼缘连接区</label><select data-pf="colFlangeMatch">' +
          '<option value="match_ep"' + (dp.colFlangeMatch !== "keep_col" ? ' selected' : '') + '>局部换等厚板(同端板)</option>' +
          '<option value="keep_col"' + (dp.colFlangeMatch === "keep_col" ? ' selected' : '') + '>保持原柱翼缘厚</option></select></div>');
        h.push('<div class="pd-field"><label>节点域抗剪构造</label><select data-pf="panelShearMode">' +
          '<option value="diag_rib"' + (dp.panelShearMode !== "thick_web" ? ' selected' : '') + '>自动设 S3 对角斜肋</option>' +
          '<option value="thick_web"' + (dp.panelShearMode === "thick_web" ? ' selected' : '') + '>局部加厚柱腹板(免斜肋)</option></select></div>');
      }
      h.push('<div class="pd-field"><label>端板宽 Bep (mm)</label><input type="number" step="10" data-pf="Bep" value="' + (dp.Bep || 240) + '"/></div>');
      h.push('<div class="pd-field"><label>端板厚 tep (mm)</label><input type="number" step="2" data-pf="tep" value="' + (dp.tep || 22) + '"/></div>');
      h.push('</div>');

      h.push('<div class="pd-sec-hdr"><span>2. 高强螺栓排布</span></div>');
      h.push('<div class="pd-grid2">');
      h.push('<div class="pd-field"><label>螺栓直径</label><select data-pf="boltD">' +
        [16, 20, 22, 24, 27, 30].map(function (d) { return '<option value="' + d + '"' + (Number(dp.boltD) === d ? ' selected' : '') + '>M' + d + '</option>'; }).join("") + '</select></div>');
      h.push('<div class="pd-field"><label>等级与类型</label><select data-pf="boltWorkType">' +
        '<option value="friction"' + (dp.boltWorkType !== "bearing" ? ' selected' : '') + '>' + (dp.boltGrade || "10.9S") + ' 摩擦型</option>' +
        '<option value="bearing"' + (dp.boltWorkType === "bearing" ? ' selected' : '') + '>' + (dp.boltGrade || "10.9S") + ' 承压型</option></select></div>');
      h.push('<div class="pd-field"><label>列距 sb (mm)</label><input type="number" step="5" data-pf="sb" value="' + (dp.sb || 120) + '"/></div>');
      h.push('<div class="pd-field"><label>翼缘孔距 ef (mm)</label><input type="number" step="5" data-pf="ef" value="' + (dp.ef || 55) + '"/></div>');
      h.push('<div class="pd-field"><label>上外伸排 / 上内排</label><div style="display:flex;gap:4px"><input type="number" min="0" max="2" data-pf="nTopExt" value="' + (dp.nTopExt || 0) + '" style="width:50%"/><input type="number" min="1" max="4" data-pf="nTopIn" value="' + (dp.nTopIn || 2) + '" style="width:50%"/></div></div>');
      h.push('<div class="pd-field"><label>下外伸排 / 下内排</label><div style="display:flex;gap:4px"><input type="number" min="0" max="2" data-pf="nBotExt" value="' + (dp.nBotExt || 0) + '" style="width:50%"/><input type="number" min="1" max="4" data-pf="nBotIn" value="' + (dp.nBotIn || 2) + '" style="width:50%"/></div></div>');
      h.push('</div>');
      h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="autoMidBolt"' + (dp.autoMidBolt !== false ? ' checked' : '') + '/>腹板空白距 > 400mm 自动加防翘曲对栓</label></div>');

      h.push('<div class="pd-sec-hdr"><span>3. 设计级加劲板与焊缝（实时联动）</span></div>');
      if (g.kind === "J-E" || g.kind === "J-M") {
        if (dp.connType !== "horizontal") {
          h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="useS1ColHoriz"' + (dp.useS1ColHoriz !== false ? ' checked' : '') + '/>S1 柱腹板下水平加劲肋</label><input type="number" step="2" data-pf="s1T" value="' + (dp.s1T || 12) + '" title="板厚 mm"/></div>');
          h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="useS2CapOrBoot"' + (dp.useS2CapOrBoot !== false ? ' checked' : '') + '/>S2 柱顶顺坡斜封板</label><input type="number" step="2" data-pf="s2T" value="' + (dp.s2T || 12) + '"/></div>');
        } else {
          h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="useS2CapOrBoot"' + (dp.useS2CapOrBoot !== false ? ' checked' : '') + '/>S2 平接竖靴板+承压竖肋</label><input type="number" step="2" data-pf="s2T" value="' + (dp.s2T || 12) + '"/></div>');
        }
        h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="useS3DiagRib"' + (liveCalc.params && liveCalc.params.useS3Actual ? ' checked' : '') + '/>S3 节点域对角斜加劲肋</label><input type="number" step="2" data-pf="s3T" value="' + (dp.s3T || 10) + '"/></div>');
        if (dp.connType !== "horizontal") {
          h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="useErectionLug"' + (dp.useErectionLug === true ? ' checked' : '') + '/>S_lug 柱侧施工定位托块(可选)</label><input type="number" step="10" min="40" data-pf="hazClearMm" value="' + (dp.hazClearMm || 60) + '" title="柱侧端板下伸对接余量 (mm)"/></div>');
        }
      }
      h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="useS4ExtRib"' + (liveCalc.params && liveCalc.params.useS4Actual ? ' checked' : '') + '/>S4 端板外伸对称小三角肋</label><input type="number" step="2" data-pf="s4T" value="' + (dp.s4T || 10) + '"/></div>');
      h.push('<div class="pd-chk-row"><label><input type="checkbox" data-pf="useS5InnerRib"' + (liveCalc.params && liveCalc.params.useS5Actual ? ' checked' : '') + '/>S5 端板内排栓间双侧横肋</label><input type="number" step="2" data-pf="s5T" value="' + (dp.s5T || 10) + '"/></div>');
      h.push('<div class="pd-grid2"><div class="pd-field"><label>腹板角焊缝 hf (mm)</label><input type="number" min="4" max="14" step="1" data-pf="hfWeb" value="' + (dp.hfWeb || 8) + '"/></div>' +
        '<div class="pd-field"><label>肋板角焊缝 hf (mm)</label><input type="number" min="4" max="12" step="1" data-pf="hfRib" value="' + (dp.hfRib || 6) + '"/></div></div>');
    }
    return h.join("");
  }

  function initModalSvgInteraction() {
    var box = $("pd-m-svg-box");
    if (!box) { return; }
    var getModalSvg = function () { return box.querySelector("svg"); };
    var getModalLbl = function () { return $("pd-m-zoom-lbl"); };
    applySvgViewBox(getModalSvg(), getModalCam(), getModalLbl());
    bindSvgPanZoom(box, getModalSvg, getModalCam(), getModalLbl, null);
    var fitBtn = $("pd-m-svg-fit");
    if (fitBtn) {
      fitBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        resetCameraObj(getModalCam(), getModalSvg(), getModalLbl());
      });
    }
  }

  function refreshModalLiveOnly(g) {
    var cfg = ensureConfig();
    var liveCalc = global.FramePortalJoint.recalcSingleGroup(g, state.modalDraftParams, cfg) || g.calc;
    var liveGroup = Object.assign({}, g, { calc: liveCalc, ok: liveCalc.ok, maxRatio: liveCalc.maxRatio });
    var lv = $("pd-m-left-view");
    if (lv) {
      lv.innerHTML = buildModalLeftContent(liveGroup, cfg);
      initModalSvgInteraction();
    }
    var st = $("pd-m-status");
    if (st) {
      st.style.color = liveCalc.ok ? "#22c55e" : "#ef4444";
      st.textContent = (liveCalc.ok ? "✔ 全部满足" : "✘ 存在超限") + " (η=" + fx(liveCalc.maxRatio, 2) + ")";
    }
  }

  function bindModalEvents(el, g, groups, idx) {
    initModalSvgInteraction();
    if ($("pd-m-close")) { $("pd-m-close").addEventListener("click", closeJointModal); }
    if ($("pd-m-cancel")) { $("pd-m-cancel").addEventListener("click", closeJointModal); }
    if ($("pd-m-prev")) { $("pd-m-prev").addEventListener("click", function () { if (idx > 0) { openJointModal(groups[idx - 1].code); } }); }
    if ($("pd-m-next")) { $("pd-m-next").addEventListener("click", function () { if (idx < groups.length - 1) { openJointModal(groups[idx + 1].code); } }); }
    if ($("pd-m-sel")) { $("pd-m-sel").addEventListener("change", function () { openJointModal($("pd-m-sel").value); }); }

    el.querySelectorAll("[data-pd-mtab]").forEach(function (tb) {
      tb.addEventListener("click", function () {
        state.modalTab = tb.getAttribute("data-pd-mtab");
        el.querySelectorAll("[data-pd-mtab]").forEach(function (b) { b.classList.toggle("active", b === tb); });
        refreshModalLiveOnly(g);
      });
    });

    // 右侧表单所有字段实时联动 (< 15ms)
    el.querySelectorAll("[data-pf]").forEach(function (inp) {
      var key = inp.getAttribute("data-pf");
      var handler = function () {
        if (inp.type === "checkbox") {
          state.modalDraftParams[key] = !!inp.checked;
        } else if (inp.type === "number" || key === "boltD" || key === "anchorD") {
          state.modalDraftParams[key] = Number(inp.value);
        } else {
          state.modalDraftParams[key] = inp.value;
        }
        if (key === "eaveCapMode") {
          if (state.modalDraftParams.eaveCapMode === "flush_top") {
            state.modalDraftParams.nTopExt = 0;
          } else if (!state.modalDraftParams.nTopExt) {
            state.modalDraftParams.nTopExt = 1;
          }
        }
        // 若切换了竖接/平接/檐口模式/抗剪模式，重建右侧自适应表单
        if (key === "connType" || key === "baseStyle" || key === "eaveCapMode" || key === "panelShearMode") {
          renderJointModal();
        } else {
          refreshModalLiveOnly(g);
        }
      };
      inp.addEventListener("input", handler);
      inp.addEventListener("change", handler);
    });

    if ($("pd-m-autoopt")) {
      $("pd-m-autoopt").addEventListener("click", function () {
        var opt = global.FramePortalJoint.autoDesignEndplateJoint(g.rep, ensureConfig(), { connType: state.modalDraftParams.connType });
        if (opt && opt.params) {
          state.modalDraftParams = JSON.parse(JSON.stringify(opt.params));
          renderJointModal();
        }
      });
    }

    if ($("pd-m-reset")) {
      $("pd-m-reset").addEventListener("click", function () {
        delete state.jointOverrides[g.code];
        runCompute();
        openJointModal(g.code);
      });
    }

    if ($("pd-m-split")) {
      $("pd-m-split").addEventListener("change", function () {
        state.modalSplitOne = !!$("pd-m-split").checked;
      });
    }

    if ($("pd-m-apply")) {
      $("pd-m-apply").addEventListener("click", function () {
        if (g.kind === "J-S" && state.modalDraftParams && state.modalDraftParams._spliceNodeMode && state.modalDraftParams._spliceNodeMode !== "bolt_splice") {
          var targetMode = state.modalDraftParams._spliceNodeMode;
          if (state.modalSplitOne && state.modalSplitNodeId != null) {
            state.spliceNodeModes[state.modalSplitNodeId] = targetMode;
          } else {
            (g.instances || []).forEach(function (inst) { state.spliceNodeModes[inst.nodeId] = targetMode; });
          }
          runCompute();
          closeJointModal();
          renderSidebar();
          renderStage();
          return;
        }
        var cleanParams = JSON.parse(JSON.stringify(state.modalDraftParams || {}));
        delete cleanParams._spliceNodeMode;
        if (state.modalSplitOne && state.modalSplitNodeId != null) {
          state.splitNodeIds[state.modalSplitNodeId] = true;
          var splitKey = g.kind + "__SPLIT_" + state.modalSplitNodeId;
          state.jointOverrides[splitKey] = cleanParams;
        } else {
          state.jointOverrides[g.code] = cleanParams;
        }
        runCompute();
        closeJointModal();
        renderSidebar();
        renderStage();
      });
    }
  }

  // =========================================================================
  // 材料复核拆分校核弹窗 (#portalBomModal：拆分图 + 逐板件重量公式核对，便于人工手动复核)
  // =========================================================================
  function ensureBomModalEl() {
    var el = $("portalBomModal");
    if (!el) {
      el = document.createElement("div");
      el.id = "portalBomModal";
      el.className = "hidden";
      document.body.appendChild(el);
      el.addEventListener("click", function (ev) {
        if (ev.target === el) { closeBomModal(); }
      });
      window.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape" && state.bomModalOpen) { closeBomModal(); }
      });
    }
    return el;
  }

  function findBomRow(key) {
    var rows = (state.result && state.result.bom && state.result.bom.reviewRows) || [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].key === key) { return rows[i]; }
    }
    return rows[0] || null;
  }

  function openBomModal(key) {
    var row = findBomRow(key);
    if (!row) { return; }
    state.selectedBomKey = row.key;
    state.selectedBomPartIdx = -1;
    state.bomModalOpen = true;
    state.bomModalKey = row.key;
    state.bomModalTab = "parts";
    state.bomModalZoom = 1;
    state.bomModalVbX = 0;
    state.bomModalVbY = 0;
    renderBomModal();
  }

  function closeBomModal() {
    state.bomModalOpen = false;
    var el = $("portalBomModal");
    if (el) { el.classList.add("hidden"); }
  }

  var BOM_CIRCLED_NUMS = ["①","②","③","④","⑤","⑥","⑦","⑧","⑨","⑩","⑪","⑫","⑬","⑭","⑮","⑯","⑰","⑱","⑲","⑳"];
  function fmtBomCircle(n) {
    var k = Math.round(Number(n) || 1);
    return (k >= 1 && k <= BOM_CIRCLED_NUMS.length) ? BOM_CIRCLED_NUMS[k - 1] : ("[" + k + "]");
  }

  function renderBomModal() {
    var el = ensureBomModalEl();
    var rows = (state.result && state.result.bom && state.result.bom.reviewRows) || [];
    var row = findBomRow(state.bomModalKey);
    if (!row) { closeBomModal(); return; }
    var cfg = ensureConfig();
    var bd = row.breakdown || {};
    var parts = Array.isArray(bd.parts) ? bd.parts : [];
    var idx = rows.findIndex(function (r) { return r.key === row.key; });
    var jointGrp = row.groupCode ? findGroup(row.groupCode) : null;
    var canShowJointTab = (row.kind === "joint" && !!jointGrp);
    if (!canShowJointTab && state.bomModalTab === "joint") { state.bomModalTab = "parts"; }

    var badgeTxt = row.weightKg > 0
      ? ("合重 " + fx(row.weightKg, 1) + " kg")
      : (row.qtyCol || "数量核对");

    var h = [];
    h.push('<div class="pd-modal-box pd-bom-modal-box">');
    h.push('<div class="pd-modal-head">');
    h.push('<div class="pd-modal-nav"><span>📐 材料重量拆分校核 ·</span>' +
      '<button type="button" class="ibtn" id="pd-bm-prev"' + (idx <= 0 ? ' disabled' : '') + '>◀</button>' +
      '<select id="pd-bm-sel">' + rows.map(function (r) {
        var rLbl = r.idxCol + " · " + (r.qtyCol || "") + (r.weightKg > 0 ? (" · " + fx(r.weightKg, 1) + "kg") : (" · " + (r.shortTotalCol || "")));
        return '<option value="' + esc(r.key) + '"' + (r.key === row.key ? ' selected' : '') + '>' + esc(rLbl) + '</option>';
      }).join("") + '</select>' +
      '<button type="button" class="ibtn" id="pd-bm-next"' + (idx >= rows.length - 1 ? ' disabled' : '') + '>▶</button></div>');
    h.push('<div style="display:flex;align-items:center;gap:8px">' +
      '<span style="font-size:12px;font-weight:700;color:#38bdf8">' + esc(badgeTxt) + '</span>' +
      (canShowJointTab ? '<button type="button" class="ibtn" id="pd-bm-edit-joint" style="height:24px;padding:0 8px">⚙ 编辑节点参数</button>' : '') +
      '<button type="button" class="ibtn" id="pd-bm-close">✕</button></div>');
    h.push('</div>');

    h.push('<div class="pd-modal-body" style="grid-template-columns:56% 44%">');

    // 左栏：板件详图校核（第一项：对应节点及各板件编号；后面：每个板件的详图）
    h.push('<div class="pd-modal-left">');
    h.push('<div class="pd-tabs">' +
      '<button type="button" class="pd-tab-btn' + (state.bomModalTab === "parts" ? ' active' : '') + '" data-pd-bmtab="parts">板件详图校核' + (parts.length ? (' (1+' + parts.length + ')') : '') + '</button>' +
      (canShowJointTab ? ('<button type="button" class="pd-tab-btn' + (state.bomModalTab === "joint" ? ' active' : '') + '" data-pd-bmtab="joint">节点装配详图</button>') : '') +
      '</div>');
    if (state.bomModalTab === "joint" && jointGrp) {
      var jSvgHtml = global.FramePortalDetailScene.renderJointDetailSVG(jointGrp, cfg, { theme: cfg.theme, screenCad: true });
      h.push('<div class="pd-modal-svg-box" id="pd-bm-svg-box" style="flex:1 1 auto;min-height:360px">' +
        '<div class="pd-modal-svg-tools">' +
          '<span style="opacity:0.75">滚轮缩放·中键拖拽</span>' +
          '<span id="pd-bm-zoom-lbl" style="font-family:monospace;min-width:38px;text-align:right">' + Math.round(state.bomModalZoom * 100) + '%</span>' +
          '<button type="button" id="pd-bm-svg-fit">适应</button>' +
        '</div>' +
        jSvgHtml +
      '</div>');
    } else {
      var overviewTitle = bd.kind === "joint"
        ? "第 1 项 · 对应节点及各个板件编号"
        : (bd.kind === "member" ? "第 1 项 · 构件整体轮廓与板件编号"
          : (bd.kind === "stiff" ? "第 1 项 · 加劲肋布置与编号"
            : (bd.kind === "summary" ? "第 1 项 · 重量构成比例总览" : "第 1 项 · 对应节点与紧固件信息")));
      var overviewSvg = global.FramePortalDetailScene.renderBomNodeOverviewSVG
        ? global.FramePortalDetailScene.renderBomNodeOverviewSVG(row, state.result, cfg, { theme: cfg.theme, screenCad: true })
        : global.FramePortalDetailScene.renderBomBreakdownSVG(row, state.result, cfg, { theme: cfg.theme, screenCad: true });

      h.push('<div class="pd-bom-scroll-list" id="pd-bm-scroll-list">');
      var mkCardSvgTools = function (cardId) {
        return '<div class="pd-modal-svg-tools pd-bom-card-tools">' +
          '<span style="opacity:0.75">滚轮缩放·中键拖拽</span>' +
          '<span class="pd-bom-card-zoom-lbl" data-card-zoom-for="' + cardId + '" style="font-family:monospace;min-width:34px;text-align:right">100%</span>' +
          '<button type="button" class="pd-bom-card-fit" data-card-fit-for="' + cardId + '">适应</button>' +
        '</div>';
      };
      // ── 卡片 #1：对应节点与板件编号 ──
      h.push('<div class="pd-bom-card pd-bom-card-overview">');
      h.push('<div class="pd-bom-card-head"><b>' + esc(overviewTitle) + '</b><span class="pd-bom-card-sub">' + esc(row.idxCol || "") + (parts.length ? (' · 共 ' + parts.length + ' 项板件') : '') + '</span></div>');
      h.push('<div class="pd-bom-card-svg" data-bom-svg-card="overview">' + mkCardSvgTools("overview") + overviewSvg + '</div>');
      if (parts.length) {
        h.push('<div class="pd-bom-chips">');
        parts.forEach(function (pt, pi) {
          var pNum = pt.idx || (pi + 1);
          var pCode = pt.displayCode || pt.code || ("P" + pNum);
          var isAct = state.selectedBomPartIdx === pi;
          h.push('<button type="button" class="pd-bom-chip' + (isAct ? ' active' : '') + '" data-bom-part-jump="' + pi + '">' + esc(fmtBomCircle(pNum) + " " + pCode) + '</button>');
        });
        h.push('</div>');
      }
      h.push('</div>');

      // ── 卡片 #2..N：逐块板件详图 ──
      if (parts.length && global.FramePortalDetailScene.renderBomPartDetailSVG) {
        parts.forEach(function (pt, pi) {
          var pNum = pt.idx || (pi + 1);
          var pCode = pt.displayCode || pt.code || ("P" + pNum);
          var isAct = state.selectedBomPartIdx === pi;
          var cardId = "part-" + pi;
          var pSvg = global.FramePortalDetailScene.renderBomPartDetailSVG(pt, cfg, { theme: cfg.theme, screenCad: true });
          h.push('<div class="pd-bom-card' + (isAct ? ' active' : '') + '" data-bom-part-idx="' + pi + '">');
          h.push('<div class="pd-bom-card-head">' +
            '<b>' + esc(fmtBomCircle(pNum) + " [" + pCode + "] " + (pt.name || "钢板")) + '</b>' +
            '<span class="pd-bom-card-sub">×' + esc(pt.qtyTotal || 1) + ' 件 · 合重 ' + fx(pt.totalKg, 1) + ' kg</span>' +
          '</div>');
          h.push('<div class="pd-bom-card-svg" data-bom-svg-card="' + cardId + '">' + mkCardSvgTools(cardId) + pSvg + '</div>');
          h.push('<div class="pd-bom-card-foot">' +
            '<span>规格 <code>' + esc(pt.spec || "—") + '</code></span>' +
            '<span class="pd-bom-formula">' + esc(pt.formula || "—") + '</span>' +
            '<span>单 <b>' + fx(pt.unitKg, 2) + '</b> / 合 <b>' + fx(pt.totalKg, 1) + '</b> kg</span>' +
          '</div>');
          h.push('</div>');
        });
      } else if (bd.kind === "bolt" || bd.kind === "anchor") {
        h.push('<div class="pd-bom-card">');
        h.push('<div class="pd-bom-card-head"><b>紧固件数量校核详图</b><span class="pd-bom-card-sub">总计 ' + esc(bd.totalCount) + ' ' + esc(bd.unitLabel || "件") + '</span></div>');
        h.push('<div class="pd-bom-card-svg" data-bom-svg-card="fastener">' + mkCardSvgTools("fastener") + global.FramePortalDetailScene.renderBomBreakdownSVG(row, state.result, cfg, { theme: cfg.theme, screenCad: true }) + '</div>');
        h.push('<div class="pd-bom-card-foot"><span>规格 <code>' + esc(bd.spec || "—") + '</code></span><span class="pd-bom-formula">' + esc(bd.formula || "—") + '</span><span>孔径 Ø' + esc(bd.holeD || (bd.d + 2)) + 'mm</span></div>');
        h.push('</div>');
      }
      h.push('</div>');
    }
    h.push('</div>');

    // 右栏：重量手算核对表
    h.push('<div class="pd-modal-right">');
    h.push('<div class="pd-sec-hdr"><span>' + esc(row.title || row.codeCol || row.idxCol) + '</span><span style="font-size:10.5px;color:var(--tx-2)">ρ = 7.85×10⁻⁶ kg/mm³</span></div>');

    // KPI 摘要行
    h.push('<div class="pd-kpi-row" style="margin-top:0;margin-bottom:8px">');
    h.push('<div class="pd-kpi"><div class="pd-kpi-lbl">编号</div><div class="pd-kpi-val">' + esc(row.idxCol || "—") + '</div></div>');
    h.push('<div class="pd-kpi"><div class="pd-kpi-lbl">数量</div><div class="pd-kpi-val">' + esc(row.qtyCol || "—") + '</div></div>');
    h.push('<div class="pd-kpi"><div class="pd-kpi-lbl">单重(kg)</div><div class="pd-kpi-val">' + esc(row.unitCol || "—") + '</div></div>');
    h.push('<div class="pd-kpi"><div class="pd-kpi-lbl">合计(kg)</div><div class="pd-kpi-val" style="color:#38bdf8">' + (row.weightKg > 0 ? fx(row.weightKg, 1) : esc(row.shortTotalCol || "—")) + '</div></div>');
    h.push('</div>');

    if (parts.length) {
      var partsSum = 0;
      h.push('<div style="font-size:10.3px;color:var(--tx-2);margin-bottom:4px">点击下方任意行可高亮并定位至左侧对应板件详图：</div>');
      h.push('<table class="pd-calc-tbl"><thead><tr><th>序号/编号</th><th>零件名称</th><th>规格(mm)</th><th>总件数</th><th>单重(kg)</th><th>合重(kg)</th></tr></thead><tbody>');
      parts.forEach(function (pt, pi) {
        partsSum += Number(pt.totalKg) || 0;
        var pNum = pt.idx || (pi + 1);
        var pCode = pt.displayCode || pt.code || ("P" + pNum);
        var isAct = state.selectedBomPartIdx === pi;
        h.push('<tr class="pd-bom-part-row' + (isAct ? ' active' : '') + '" data-bom-part-idx="' + pi + '" style="cursor:pointer">' +
          '<td style="white-space:nowrap"><b>' + esc(fmtBomCircle(pNum) + " " + pCode) + '</b></td>' +
          '<td>' + esc(pt.name || "") + '<div style="font-size:9.8px;color:var(--tx-2);font-family:monospace">' + esc(pt.formula || "") + '</div></td>' +
          '<td style="font-family:monospace;white-space:nowrap">' + esc(pt.spec || "") + '</td>' +
          '<td style="text-align:center">×' + esc(pt.qtyTotal || 1) + '</td>' +
          '<td style="text-align:right;font-family:monospace">' + fx(pt.unitKg, 2) + '</td>' +
          '<td style="text-align:right;font-family:monospace;font-weight:700">' + fx(pt.totalKg, 1) + '</td>' +
        '</tr>');
      });
      partsSum = Math.round(partsSum * 10) / 10;
      var diff = Math.abs(partsSum - (row.weightKg || 0));
      h.push('<tr style="background:var(--bg-card);font-weight:700"><td colspan="5">拆分板件累加核对（与表列 ' + fx(row.weightKg, 1) + ' kg 差值 ' + fx(diff, 1) + ' kg）</td><td style="text-align:right;color:#22c55e;font-family:monospace">' + fx(partsSum, 1) + '</td></tr>');
      h.push('</tbody></table>');
      if (bd.boltsTotal > 0) {
        h.push('<div style="margin-top:8px;padding:6px 8px;border:1px solid var(--bd-soft);border-radius:4px;font-size:11px;background:var(--bg-card)">配套高强螺栓：<b>' + esc(bd.boltSpec) + '</b> · 单节点 ' + bd.boltsPerJoint + ' 套 × ' + bd.qty + ' 处 = <b>' + bd.boltsTotal + ' 套</b>（不计入钢板重）</div>');
      }
      if (bd.anchorsTotal > 0) {
        h.push('<div style="margin-top:8px;padding:6px 8px;border:1px solid var(--bd-soft);border-radius:4px;font-size:11px;background:var(--bg-card)">配套地脚锚栓：<b>' + esc(bd.anchorSpec) + '</b> · 单柱脚 ' + bd.anchorsPerJoint + ' 根 × ' + bd.qty + ' 处 = <b>' + bd.anchorsTotal + ' 根</b>（归属基础图）</div>');
      }
    } else if (bd.kind === "bolt" || bd.kind === "anchor") {
      h.push('<table class="pd-calc-tbl"><tbody>' +
        '<tr><th>归属节点</th><td>' + esc(bd.groupCode || "—") + '</td></tr>' +
        '<tr><th>规格材质</th><td><b>' + esc(bd.spec || "—") + '</b></td></tr>' +
        '<tr><th>配套孔径</th><td>Ø' + esc(bd.holeD || (bd.d + 2)) + ' mm</td></tr>' +
        '<tr><th>单处数量</th><td>' + esc(bd.perJoint) + ' ' + esc(bd.unitLabel) + ' × ' + esc(bd.jointQty) + ' 处</td></tr>' +
        '<tr><th>校核公式</th><td style="font-family:monospace">' + esc(bd.formula || "") + '</td></tr>' +
        '<tr><th>总计数量</th><td><b style="color:#38bdf8">' + esc(bd.totalCount) + ' ' + esc(bd.unitLabel) + '</b></td></tr>' +
        '</tbody></table>');
    } else if (bd.kind === "summary" && Array.isArray(bd.items)) {
      h.push('<div style="font-size:10.5px;color:var(--tx-2);margin-bottom:5px">点击下方任意分项可直接跳转查看其板件级拆分图与手算公式：</div>');
      h.push('<table class="pd-calc-tbl"><thead><tr><th>分项</th><th>规格/明细</th><th>数量</th><th>重量(kg)</th></tr></thead><tbody>');
      bd.items.forEach(function (it) {
        h.push('<tr class="pd-bom-jump-row" data-bom-jump="' + esc(it.key || "") + '" style="cursor:pointer">' +
          '<td><b style="color:var(--accent)">' + esc(it.label || "") + '</b></td>' +
          '<td>' + esc(it.spec || "") + '</td>' +
          '<td style="text-align:center">' + esc(it.qty || "") + '</td>' +
          '<td style="text-align:right;font-family:monospace;font-weight:600">' + (it.weightKg > 0 ? fx(it.weightKg, 1) : "—") + '</td>' +
        '</tr>');
      });
      if (row.weightKg > 0) {
        h.push('<tr style="background:var(--bg-card);font-weight:700"><td colspan="3">合计理论钢重</td><td style="text-align:right;color:#22c55e;font-family:monospace">' + fx(row.weightKg, 1) + '</td></tr>');
      }
      h.push('</tbody></table>');
    }
    h.push('</div>');
    h.push('</div>');

    h.push('<div class="pd-modal-foot">' +
      '<span style="font-size:11px;color:var(--tx-2)">提示：每块钢板均按 理论重量 = 厚度t × 宽度b × 长度L × 7.85×10⁻⁶ (kg) 独立校核，可直接用计算器复算。</span>' +
      '<button type="button" class="ibtn" id="pd-bm-done">关闭</button>' +
      '</div>');
    h.push('</div>');

    el.innerHTML = h.join("");
    el.classList.remove("hidden");
    bindBomModalEvents(el, row, rows, idx);
  }

  function highlightBomPartInModal(el, pi, scrollCard) {
    state.selectedBomPartIdx = pi;
    el.querySelectorAll(".pd-bom-card[data-bom-part-idx]").forEach(function (card) {
      var match = Number(card.getAttribute("data-bom-part-idx")) === pi;
      card.classList.toggle("active", match);
      if (match && scrollCard && card.scrollIntoView) {
        card.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
    el.querySelectorAll(".pd-bom-chip[data-bom-part-jump]").forEach(function (chip) {
      chip.classList.toggle("active", Number(chip.getAttribute("data-bom-part-jump")) === pi);
    });
    el.querySelectorAll(".pd-bom-part-row[data-bom-part-idx]").forEach(function (tr) {
      var match = Number(tr.getAttribute("data-bom-part-idx")) === pi;
      tr.classList.toggle("active", match);
      if (match && !scrollCard && tr.scrollIntoView) {
        tr.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    });
  }

  function bindBomModalEvents(el, row, rows, idx) {
    var box = $("pd-bm-svg-box");
    if (box) {
      var getSvg = function () { return box.querySelector("svg"); };
      var getLbl = function () { return $("pd-bm-zoom-lbl"); };
      applySvgViewBox(getSvg(), getBomModalCam(), getLbl());
      bindSvgPanZoom(box, getSvg, getBomModalCam(), getLbl, null);
      var fitBtn = $("pd-bm-svg-fit");
      if (fitBtn) {
        fitBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          resetCameraObj(getBomModalCam(), getSvg(), getLbl());
        });
      }
    }
    // 为板件详图校核列表中的每张 SVG 卡片绑定独立缩放与中键拖拽平移
    el.querySelectorAll(".pd-bom-card-svg[data-bom-svg-card]").forEach(function (cardBox) {
      var cardId = cardBox.getAttribute("data-bom-svg-card");
      var cardCam = { zoom: 1, vbX: 0, vbY: 0 };
      var getCardSvg = function () { return cardBox.querySelector("svg"); };
      var getCardLbl = function () { return cardBox.querySelector('[data-card-zoom-for="' + cardId + '"]'); };
      applySvgViewBox(getCardSvg(), cardCam, getCardLbl());
      bindSvgPanZoom(cardBox, getCardSvg, cardCam, getCardLbl, null);
      var cFitBtn = cardBox.querySelector('[data-card-fit-for="' + cardId + '"]');
      if (cFitBtn) {
        cFitBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          resetCameraObj(cardCam, getCardSvg(), getCardLbl());
        });
      }
    });
    if ($("pd-bm-close")) { $("pd-bm-close").addEventListener("click", closeBomModal); }
    if ($("pd-bm-done")) { $("pd-bm-done").addEventListener("click", closeBomModal); }
    if ($("pd-bm-prev")) { $("pd-bm-prev").addEventListener("click", function () { if (idx > 0) { openBomModal(rows[idx - 1].key); } }); }
    if ($("pd-bm-next")) { $("pd-bm-next").addEventListener("click", function () { if (idx < rows.length - 1) { openBomModal(rows[idx + 1].key); } }); }
    if ($("pd-bm-sel")) { $("pd-bm-sel").addEventListener("change", function () { openBomModal($("pd-bm-sel").value); }); }
    if ($("pd-bm-edit-joint") && row.groupCode) {
      $("pd-bm-edit-joint").addEventListener("click", function () {
        var gc = row.groupCode;
        closeBomModal();
        openJointModal(gc);
      });
    }
    el.querySelectorAll("[data-pd-bmtab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.bomModalTab = btn.getAttribute("data-pd-bmtab");
        state.bomModalZoom = 1;
        state.bomModalVbX = 0;
        state.bomModalVbY = 0;
        renderBomModal();
      });
    });
    el.querySelectorAll("[data-bom-jump]").forEach(function (tr) {
      tr.addEventListener("click", function () {
        var targetKey = tr.getAttribute("data-bom-jump");
        if (targetKey) { openBomModal(targetKey); }
      });
    });
    el.querySelectorAll(".pd-bom-chip[data-bom-part-jump]").forEach(function (chip) {
      chip.addEventListener("click", function () {
        var pi = Number(chip.getAttribute("data-bom-part-jump"));
        highlightBomPartInModal(el, pi, true);
      });
    });
    el.querySelectorAll(".pd-bom-card[data-bom-part-idx]").forEach(function (card) {
      card.addEventListener("click", function () {
        var pi = Number(card.getAttribute("data-bom-part-idx"));
        highlightBomPartInModal(el, pi, false);
      });
    });
    el.querySelectorAll(".pd-bom-part-row[data-bom-part-idx]").forEach(function (tr) {
      tr.addEventListener("click", function () {
        var pi = Number(tr.getAttribute("data-bom-part-idx"));
        if (state.bomModalTab !== "parts") {
          state.bomModalTab = "parts";
          state.selectedBomPartIdx = pi;
          renderBomModal();
          var targetCard = el.querySelector('.pd-bom-card[data-bom-part-idx="' + pi + '"]');
          if (targetCard && targetCard.scrollIntoView) { targetCard.scrollIntoView({ behavior: "smooth", block: "nearest" }); }
          return;
        }
        highlightBomPartInModal(el, pi, true);
      });
    });
  }

  // =========================================================================
  // 导出工具（DXF / SVG / 打印版 HTML / 全榀计算书）
  // =========================================================================
  function downloadText(filename, text, mime) {
    if (global.FrameDXF && global.FrameDXF.downloadTextFile && filename.endsWith(".dxf")) {
      global.FrameDXF.downloadTextFile(filename, text);
      return;
    }
    var blob = new Blob([text], { type: mime || "text/plain;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
  }

  function exportDXF() {
    if (!state.scene) { runCompute(); }
    if (!global.FrameDXF || !global.FrameDXF.exportPortalDetailDXF) { return; }
    var dxf = global.FrameDXF.exportPortalDetailDXF(state.scene);
    var cfg = ensureConfig();
    var suffix = (cfg.activeSheet === "material" || cfg.activeSheet === "bom") ? "_02材料复核图.dxf" : "_01设计图.dxf";
    downloadText((state.result ? state.result.frameTag : "GJ-1") + suffix, dxf, "application/dxf");
  }
  function exportSVG() {
    if (!state.scene) { runCompute(); }
    var cfg = ensureConfig();
    var svg = global.FramePortalDetailScene.renderSheetSVG(state.scene, { theme: cfg.theme });
    var suffix = (cfg.activeSheet === "material" || cfg.activeSheet === "bom") ? "_02材料复核图.svg" : "_01设计图.svg";
    downloadText((state.result ? state.result.frameTag : "GJ-1") + suffix, svg, "image/svg+xml;charset=utf-8");
  }
  function exportPrintableHTML() {
    if (!state.result) { runCompute(); }
    var cfg = ensureConfig();
    var sc1 = global.FramePortalDetailScene.buildDetailSheetScene(state.result, Object.assign({}, cfg, { activeSheet: "design", theme: "light" }));
    var sc2 = global.FramePortalDetailScene.buildDetailSheetScene(state.result, Object.assign({}, cfg, { activeSheet: "material", theme: "light" }));
    var svg1 = global.FramePortalDetailScene.renderSheetSVG(sc1, { interactive: false, theme: "light" });
    var svg2 = global.FramePortalDetailScene.renderSheetSVG(sc2, { interactive: false, theme: "light" });
    var tag = state.result ? state.result.frameTag : "GJ-1";
    var html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>' + esc(tag) + ' 门式刚架设计详图（双图）</title>' +
      '<style>@page{size:A1 landscape;margin:6mm}body{margin:0;padding:8px;background:#fff}.sheet{page-break-after:always;margin-bottom:16px}svg{width:100%;height:auto;max-height:96vh;display:block}</style></head><body>' +
      '<div class="sheet">' + svg1 + '</div><div class="sheet">' + svg2 + '</div></body></html>';
    downloadText(tag + "_门刚双图_打印版.html", html, "text/html;charset=utf-8");
  }
  function exportCalcBookHTML() {
    if (!state.result) { runCompute(); }
    var html = global.FramePortalJoint.renderFullCalcBookHTML(state.result);
    downloadText((state.result ? state.result.frameTag : "GJ-1") + "_门刚节点设计计算书.html", html, "text/html;charset=utf-8");
  }

  // =========================================================================
  // 生命周期与工程存档持久化（.framelab.json 无损读写）
  // =========================================================================
  function activate(api) {
    if (api) { hostApi = api; }
    state.active = true;
    runCompute();
    renderSidebar();
    renderStage();
  }

  function deactivate() {
    state.active = false;
    closeJointModal();
    closeBomModal();
  }

  function getData() {
    if (!state.config && !Object.keys(state.jointOverrides).length && !Object.keys(state.splitNodeIds).length) {
      return null;
    }
    return {
      step: state.step,
      userTouchedAlign: !!state.userTouchedAlign,
      config: state.config ? JSON.parse(JSON.stringify(state.config)) : null,
      jointOverrides: JSON.parse(JSON.stringify(state.jointOverrides || {})),
      splitNodeIds: JSON.parse(JSON.stringify(state.splitNodeIds || {})),
      spliceNodeModes: JSON.parse(JSON.stringify(state.spliceNodeModes || {}))
    };
  }

  function setData(saved) {
    closeJointModal();
    closeBomModal();
    if (!saved || typeof saved !== "object") {
      state.step = 0;
      state.selectedBomKey = "";
      state.selectedBomPartIdx = -1;
      state.userTouchedAlign = false;
      state.config = null;
      state.jointOverrides = {};
      state.splitNodeIds = {};
      state.spliceNodeModes = {};
      state.result = null;
      state.scene = null;
      return;
    }
    state.step = Number(saved.step) || 0;
    state.selectedBomKey = "";
    state.selectedBomPartIdx = -1;
    state.userTouchedAlign = !!saved.userTouchedAlign;
    state.config = saved.config ? JSON.parse(JSON.stringify(saved.config)) : null;
    state.jointOverrides = saved.jointOverrides ? JSON.parse(JSON.stringify(saved.jointOverrides)) : {};
    state.splitNodeIds = saved.splitNodeIds ? JSON.parse(JSON.stringify(saved.splitNodeIds)) : {};
    state.spliceNodeModes = saved.spliceNodeModes ? JSON.parse(JSON.stringify(saved.spliceNodeModes)) : {};
    state.result = null;
    state.scene = null;
    if (state.active) {
      runCompute();
      renderSidebar();
      renderStage();
    }
  }

  var api = {
    activate: activate,
    deactivate: deactivate,
    syncFromModelMeta: syncFromModelMeta,
    refresh: function () { if (state.active) { runCompute(); renderSidebar(); renderStage(); } },
    openJointModal: openJointModal,
    closeJointModal: closeJointModal,
    openBomModal: openBomModal,
    closeBomModal: closeBomModal,
    getData: getData,
    setData: setData,
    getState: function () { return state; }
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FramePortalDetailUI = api;
})(typeof window !== "undefined" ? window : globalThis);
