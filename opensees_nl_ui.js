/* FrameLab OpenSees 非线性前后端扩展模块 (opensees_nl_ui.js)
 * 零侵入设计：不修改原有线弹性建模/求解/配筋逻辑，仅通过增量钩子挂载三项功能：
 *   1. 选中构件后，在「细分」折叠栏下方新增默认折叠的「OpenSees 单元类型（默认弹性）」选择区；
 *   2. 分析菜单栏新增「⚙ OpenSees 非线性」按钮，切换侧边栏为 OpenSees 分析控制面板（参数较多项走弹窗）；
 *   3. 结果菜单栏新增「📈 多步曲线/裂缝」面板：多步时间轴动画、荷载-位移/滞回/包络曲线、积分点裂缝绘制接口。
 */
(function (global) {
  "use strict";

  var MEMBER_ELEM_TYPES = [
    { val: "elasticBeamColumn", label: "elasticBeamColumn（弹性梁柱 · 默认）" },
    { val: "forceBeamColumn",   label: "forceBeamColumn（力法分布塑性纤维梁柱 · 推荐）" },
    { val: "dispBeamColumn",    label: "dispBeamColumn（位移法纤维梁柱 · 配细分）" },
    { val: "beamWithHinges",    label: "beamWithHinges（两端塑性铰+中间弹性）" },
    { val: "corotTruss",        label: "corotTruss（大变形桁架/中心支撑/BRB）" },
    { val: "zeroLength:ENT",    label: "zeroLength · ENT（缝：只压不拉/提离）" },
    { val: "zeroLength:Hook",   label: "zeroLength · Hook（钩：只拉不压/拉杆）" },
    { val: "zeroLength:Gap",    label: "zeroLength · ImpactGap（防震缝碰撞）" },
    { val: "zeroLength:Friction", label: "zeroLength · Friction（滑移摩擦支座）" }
  ];

  var AREA_ELEM_TYPES = [
    { val: "ShellMITC4",         label: "ShellMITC4（弹性四节点壳 · 默认）" },
    { val: "ASDShellQ4",         label: "ASDShellQ4（高性能弹性壳）" },
    { val: "ShellNLDKGQ",        label: "ShellNLDKGQ（大变形非线性壳 + 分层壳开裂）" },
    { val: "ShellNLDKGQ:Layered", label: "ShellNLDKGQ + LayeredShell（混凝土下部微裂缝）" },
    { val: "quad",               label: "quad（2D 平面应力/应变连续体）" }
  ];

  var state = {
    overrides: { members: {}, areas: {}, groups: {} },
    activeCase: {
      id: "NL_PUSH_X",
      name: "静力弹塑性推覆 (+X)",
      analysisType: "pushover",
      direction: "X",
      controlNode: 0,
      targetDrift: 0.02,
      nSteps: 60,
      gravityEnabled: true,
      gravitySteps: 10,
      constraints: "Transformation",
      solver: "Mumps",
      tol: 1e-4,
      maxIter: 30,
      adaptiveFallback: true,
      rayleighZeta: 0.05,
      rayleighT1: 0,
      rayleighT2: 0,
      dt: 0.01,
      duration: 20.0,
      pgaGal: 220,
      waveName: "ElCentro_1940_NS",
      curveStride: 1,
      fieldStride: 5,
      extractCracks: true,
      crackEpsCr: 1.0e-4,
      shellLayers: 10
    },
    nlCases: [],
    currentCaseId: "",
    scalars: [],
    currentStep: 0,
    playing: false,
    playTimer: null,
    chartMode: "pushover",
    showCracks: true,
    crackMinWidthMm: 0.02,
    latestCracks: []
  };

  function $(id) { return document.getElementById(id); }

  function injectStyles() {
    if ($("osnl-style")) return;
    var css = [
      ".osnl-badge{display:inline-block;padding:1px 6px;border-radius:10px;font-size:10.5px;background:var(--accent-bg,rgba(59,130,246,.14));color:var(--accent-tx,#7db4ff);border:1px solid var(--accent-bd,rgba(59,130,246,.45));margin-left:6px;vertical-align:middle;}",
      ".osnl-panel{padding:10px;font-size:12px;color:var(--tx-1);}",
      ".osnl-panel h4{margin:0 0 8px;font-size:13px;color:var(--tx-1);display:flex;align-items:center;justify-content:space-between;}",
      ".osnl-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;}",
      ".osnl-grid2 label,.osnl-row label{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--tx-2);}",
      ".osnl-panel input,.osnl-panel select,.osnl-modal input,.osnl-modal select,.osnl-post-dock input,.osnl-post-dock select{background:var(--bg-input);color:var(--tx-1);border:1px solid var(--bd-ctrl);border-radius:4px;padding:5px 7px;font-size:12px;outline:none;}",
      ".osnl-panel input:focus,.osnl-panel select:focus,.osnl-modal input:focus,.osnl-modal select:focus{border-color:var(--accent);}",
      ".osnl-panel input[type=checkbox],.osnl-modal input[type=checkbox],.osnl-post-dock input[type=checkbox]{accent-color:var(--accent);width:auto;padding:0;border:none;background:transparent;}",
      ".osnl-modal-mask{position:fixed;inset:0;background:rgba(15,23,42,.48);backdrop-filter:blur(2px);z-index:9500;display:none;align-items:center;justify-content:center;}",
      ".osnl-modal-mask.open{display:flex;}",
      ".osnl-modal{width:min(680px,92vw);max-height:86vh;overflow:auto;background:var(--bg-panel);border:1px solid var(--bd-ctrl);border-radius:8px;padding:14px 16px;box-shadow:0 16px 40px rgba(0,0,0,.28);color:var(--tx-1);}",
      ".osnl-modal-head{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--bd-hair);padding-bottom:8px;margin-bottom:12px;color:var(--tx-1);}",
      ".osnl-post-dock{position:fixed;right:14px;bottom:14px;width:min(520px,92vw);background:var(--bg-panel);border:1px solid var(--bd-ctrl);border-radius:8px;box-shadow:0 12px 32px rgba(0,0,0,.24);z-index:8800;display:none;flex-direction:column;overflow:hidden;color:var(--tx-1);}",
      ".osnl-post-dock.open{display:flex;}",
      ".osnl-post-head{display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:var(--bg-sec-head);border-bottom:1px solid var(--bd-hair);font-size:12.5px;font-weight:600;color:var(--tx-head);}",
      ".osnl-post-body{padding:10px 12px;font-size:12px;color:var(--tx-1);}",
      ".osnl-chart-wrap{background:var(--bg-input);border:1px solid var(--bd-hair);border-radius:6px;padding:6px;margin:8px 0;}",
      ".osnl-legend{display:flex;gap:10px;font-size:11px;color:var(--tx-2);align-items:center;margin-top:6px;flex-wrap:wrap;}",
      ".osnl-dot{display:inline-block;width:10px;height:3px;border-radius:2px;margin-right:4px;}"
    ].join("\n");
    var st = document.createElement("style");
    st.id = "osnl-style";
    st.textContent = css;
    document.head.appendChild(st);
  }

  function getSelectedIds(kind) {
    var api = global.FrameLab;
    if (!api) return [];
    if (kind === "member" && api.getSelectedMembers) return api.getSelectedMembers() || [];
    if (kind === "area" && api.getSelectedAreas) return api.getSelectedAreas() || [];
    var host = $("host-model-prop");
    if (!host) return [];
    var m = host.textContent.match(kind === "member" ? /M(\d+)/ : /A(\d+)/);
    return m ? [parseInt(m[1], 10)] : [];
  }

  function injectPropertyFold() {
    var host = $("host-model-prop");
    if (!host || $("osnl-prop-fold")) return;
    var isMember = !!$("mui-sm-divapply");
    var isArea = !!$("mui-sa-divapply");
    if (!isMember && !isArea) return;

    var kind = isMember ? "member" : "area";
    var bucket = isMember ? state.overrides.members : state.overrides.areas;
    var ids = getSelectedIds(kind);
    var firstCfg = (ids.length && bucket[String(ids[0])]) || null;
    var defElem = isMember ? "elasticBeamColumn" : "ShellMITC4";
    var curElem = (firstCfg && firstCfg.elemType) || defElem;
    var curTransf = (firstCfg && firstCfg.geomTransf) || "PDelta";
    var curSec = (firstCfg && firstCfg.sectionMode) || (curElem === defElem ? "elastic" : "auto_from_design");
    var isCustom = curElem !== defElem;

    var optsHtml = (isMember ? MEMBER_ELEM_TYPES : AREA_ELEM_TYPES).map(function (it) {
      return '<option value="' + it.val + '"' + (it.val === curElem ? " selected" : "") + '>' + it.label + '</option>';
    }).join("");

    var det = document.createElement("details");
    det.id = "osnl-prop-fold";
    det.className = "mui-adv";
    det.open = false;
    det.innerHTML =
      '<summary>OpenSees 单元类型' +
        (isCustom ? '<span class="osnl-badge">' + curElem + '</span>' : '<span style="opacity:.65;margin-left:6px;font-size:11px">(默认弹性)</span>') +
      '</summary>' +
      '<div class="mui-adv-body">' +
        '<label class="mui-row-lab" style="margin-bottom:6px">OpenSees 单元类型' +
          '<select id="osnl-el-type">' + optsHtml + '</select>' +
        '</label>' +
        '<div class="pp-grid2" style="margin-bottom:6px">' +
          '<label>几何非线性<select id="osnl-el-transf">' +
            '<option value="Linear"' + (curTransf === "Linear" ? " selected" : "") + '>Linear (小变形)</option>' +
            '<option value="PDelta"' + (curTransf === "PDelta" ? " selected" : "") + '>PDelta (二阶效应)</option>' +
            '<option value="Corotational"' + (curTransf === "Corotational" ? " selected" : "") + '>Corotational (大转动)</option>' +
          '</select></label>' +
          '<label>截面/本构模式<select id="osnl-el-sec">' +
            '<option value="elastic"' + (curSec === "elastic" ? " selected" : "") + '>弹性截面</option>' +
            '<option value="auto_from_design"' + (curSec === "auto_from_design" ? " selected" : "") + '>自动继承配筋纤维/分层壳</option>' +
            '<option value="custom_fiber"' + (curSec === "custom_fiber" ? " selected" : "") + '>自定义非线性参数</option>' +
          '</select></label>' +
        '</div>' +
        '<div style="display:flex;gap:4px">' +
          '<button type="button" class="ibtn pri" id="osnl-el-apply" style="flex:1">应用到所选' + (ids.length ? ' (' + ids.length + ')' : '') + '</button>' +
          '<button type="button" class="ibtn ghost" id="osnl-el-reset">恢复默认弹性</button>' +
        '</div>' +
      '</div>';

    var anchorBtn = isMember ? $("mui-sm-divapply") : $("mui-sa-divapply");
    var anchorDetails = anchorBtn ? anchorBtn.closest("details") : null;
    if (anchorDetails && anchorDetails.parentNode) {
      anchorDetails.parentNode.insertBefore(det, anchorDetails.nextSibling);
    } else {
      host.appendChild(det);
    }

    $("osnl-el-apply").onclick = function () {
      var targetIds = getSelectedIds(kind);
      var cfg = {
        elemType: $("osnl-el-type").value,
        geomTransf: $("osnl-el-transf").value,
        sectionMode: $("osnl-el-sec").value,
        params: {}
      };
      if (!targetIds.length) {
        state.overrides.groups[isMember ? "all_members" : "all_areas"] = cfg;
      } else {
        targetIds.forEach(function (id) { bucket[String(id)] = cfg; });
      }
      var sum = det.querySelector("summary");
      if (sum) sum.innerHTML = 'OpenSees 单元类型<span class="osnl-badge">' + cfg.elemType + '</span>';
    };

    $("osnl-el-reset").onclick = function () {
      getSelectedIds(kind).forEach(function (id) { delete bucket[String(id)]; });
      $("osnl-el-type").value = defElem;
      $("osnl-el-sec").value = "elastic";
      var sum = det.querySelector("summary");
      if (sum) sum.innerHTML = 'OpenSees 单元类型<span style="opacity:.65;margin-left:6px;font-size:11px">(默认弹性)</span>';
    };
  }

  function ensureAdvModal() {
    if ($("osnl-adv-modal")) return;
    var mask = document.createElement("div");
    mask.id = "osnl-adv-modal";
    mask.className = "osnl-modal-mask";
    var c = state.activeCase;
    mask.innerHTML =
      '<div class="osnl-modal">' +
        '<div class="osnl-modal-head">' +
          '<strong style="font-size:14px">OpenSees 非线性高级分析控制参数</strong>' +
          '<button type="button" class="ibtn ghost" id="osnl-adv-close">✕ 关闭</button>' +
        '</div>' +
        '<div class="osnl-grid2">' +
          '<label>约束处理 (Constraints)<select id="osnl-m-cons">' +
            '<option value="Transformation">Transformation（推荐 · 兼容刚性隔板）</option>' +
            '<option value="Penalty">Penalty（罚函数）</option>' +
            '<option value="Plain">Plain</option>' +
          '</select></label>' +
          '<label>稀疏求解器 (System)<select id="osnl-m-solver">' +
            '<option value="Mumps">Mumps + AMD（推荐大模型）</option>' +
            '<option value="UmfPack">UmfPack + AMD</option>' +
          '</select></label>' +
          '<label>收敛容差 NormDispIncr<input type="number" id="osnl-m-tol" step="0.0001" value="' + c.tol + '" /></label>' +
          '<label>单步最大迭代次数<input type="number" id="osnl-m-maxiter" min="5" max="200" value="' + c.maxIter + '" /></label>' +
          '<label>瑞利阻尼比 ζ（时程）<input type="number" id="osnl-m-zeta" step="0.01" value="' + c.rayleighZeta + '" /></label>' +
          '<label>动力步长 dt (s)<input type="number" id="osnl-m-dt" step="0.005" value="' + c.dt + '" /></label>' +
          '<label>地震波峰值 PGA (gal)<input type="number" id="osnl-m-pga" step="10" value="' + c.pgaGal + '" /></label>' +
          '<label>地震波名称 / 路径<input type="text" id="osnl-m-wave" value="' + c.waveName + '" /></label>' +
          '<label>3D 帧抽样步距 (fieldStride)<input type="number" id="osnl-m-fstride" min="1" max="100" value="' + c.fieldStride + '" /></label>' +
          '<label>混凝土开裂应变阈值 ε_cr<input type="number" id="osnl-m-epscr" step="0.00002" value="' + c.crackEpsCr + '" /></label>' +
          '<label>分层壳混凝土层数<input type="number" id="osnl-m-layers" min="4" max="20" value="' + c.shellLayers + '" /></label>' +
          '<label>前置重力步数<input type="number" id="osnl-m-gsteps" min="1" max="50" value="' + c.gravitySteps + '" /></label>' +
        '</div>' +
        '<div style="display:flex;gap:14px;margin:8px 0 12px;font-size:12px;">' +
          '<label style="display:flex;align-items:center;gap:5px"><input type="checkbox" id="osnl-m-fb"' + (c.adaptiveFallback ? " checked" : "") + ' /> 启用自适应收敛回退（Krylov/Secant + 自动降步长）</label>' +
          '<label style="display:flex;align-items:center;gap:5px"><input type="checkbox" id="osnl-m-crack"' + (c.extractCracks ? " checked" : "") + ' /> 提取壳底面高斯点裂缝</label>' +
        '</div>' +
        '<div style="display:flex;justify-content:flex-end;gap:8px">' +
          '<button type="button" class="ibtn ghost" id="osnl-adv-cancel">取消</button>' +
          '<button type="button" class="ibtn pri" id="osnl-adv-save">保存高级参数</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);

    function close() { mask.classList.remove("open"); }
    $("osnl-adv-close").onclick = close;
    $("osnl-adv-cancel").onclick = close;
    $("osnl-adv-save").onclick = function () {
      c.constraints = $("osnl-m-cons").value;
      c.solver = $("osnl-m-solver").value;
      c.tol = parseFloat($("osnl-m-tol").value) || 1e-4;
      c.maxIter = parseInt($("osnl-m-maxiter").value, 10) || 30;
      c.rayleighZeta = parseFloat($("osnl-m-zeta").value) || 0.05;
      c.dt = parseFloat($("osnl-m-dt").value) || 0.01;
      c.pgaGal = parseFloat($("osnl-m-pga").value) || 220;
      c.waveName = $("osnl-m-wave").value.trim() || "ElCentro_1940_NS";
      c.fieldStride = Math.max(1, parseInt($("osnl-m-fstride").value, 10) || 5);
      c.crackEpsCr = parseFloat($("osnl-m-epscr").value) || 1e-4;
      c.shellLayers = Math.max(4, parseInt($("osnl-m-layers").value, 10) || 10);
      c.gravitySteps = Math.max(1, parseInt($("osnl-m-gsteps").value, 10) || 10);
      c.adaptiveFallback = $("osnl-m-fb").checked;
      c.extractCracks = $("osnl-m-crack").checked;
      close();
    };
  }

  function toggleAnalyzeControlPanel() {
    var host = $("host-analyze-xara") || $("xaraSection");
    if (!host) return;
    var existing = $("osnl-ctrl-panel");
    if (existing) {
      existing.style.display = existing.style.display === "none" ? "block" : "none";
      return;
    }
    var c = state.activeCase;
    var panel = document.createElement("div");
    panel.id = "osnl-ctrl-panel";
    panel.className = "prop-sec osnl-panel";
    panel.innerHTML =
      '<h4><span>OpenSees 非线性分析控制</span><button type="button" class="ibtn" id="osnl-btn-adv">⚙ 高级参数弹窗…</button></h4>' +
      '<div class="osnl-grid2">' +
        '<label>分析类型<select id="osnl-c-type">' +
          '<option value="pushover"' + (c.analysisType === "pushover" ? " selected" : "") + '>静力弹塑性 (Pushover)</option>' +
          '<option value="cyclic"' + (c.analysisType === "cyclic" ? " selected" : "") + '>拟静力往复 (Cyclic)</option>' +
          '<option value="transient"' + (c.analysisType === "transient" ? " selected" : "") + '>动力弹塑性时程 (Transient)</option>' +
        '</select></label>' +
        '<label>加载方向<select id="osnl-c-dir">' +
          '<option value="X">+X 主轴</option><option value="-X">-X 主轴</option>' +
          '<option value="Y">+Y 主轴</option><option value="-Y">-Y 主轴</option>' +
        '</select></label>' +
        '<label>目标位移角 (rad)<input type="number" id="osnl-c-drift" step="0.005" value="' + c.targetDrift + '" /></label>' +
        '<label>增量总步数<input type="number" id="osnl-c-steps" min="5" max="2000" value="' + c.nSteps + '" /></label>' +
      '</div>' +
      '<label style="display:flex;align-items:center;gap:6px;margin-bottom:8px;font-size:11.5px;">' +
        '<input type="checkbox" id="osnl-c-grav"' + (c.gravityEnabled ? " checked" : "") + ' /> 前置重力荷载预加载 (1.0D + 0.5L) 后锁定' +
      '</label>' +
      '<div style="display:flex;gap:6px">' +
        '<button type="button" class="ibtn pri" id="osnl-btn-run" style="flex:1">▶ 运行 OpenSees 非线性多步</button>' +
        '<button type="button" class="ibtn" id="osnl-btn-post">📈 曲线/裂缝</button>' +
      '</div>' +
      '<div id="osnl-run-status" style="margin-top:6px;font-size:11px;color:var(--tx-2,#94a3b8)">就绪 · 未覆盖构件默认保持弹性</div>';

    host.parentNode.insertBefore(panel, host);
    ensureAdvModal();

    $("osnl-btn-adv").onclick = function () { $("osnl-adv-modal").classList.add("open"); };
    $("osnl-btn-post").onclick = function () { openPostDock(); };
    $("osnl-btn-run").onclick = function () { runNonlinearJob(); };
  }

  function syncCaseFromPanel() {
    var c = state.activeCase;
    if ($("osnl-c-type")) c.analysisType = $("osnl-c-type").value;
    if ($("osnl-c-dir")) c.direction = $("osnl-c-dir").value;
    if ($("osnl-c-drift")) c.targetDrift = parseFloat($("osnl-c-drift").value) || 0.02;
    if ($("osnl-c-steps")) c.nSteps = Math.max(5, parseInt($("osnl-c-steps").value, 10) || 60);
    if ($("osnl-c-grav")) c.gravityEnabled = $("osnl-c-grav").checked;
    c.name = (c.analysisType === "pushover" ? "推覆 " : c.analysisType === "cyclic" ? "往复 " : "时程 ") + "(" + c.direction + ")";
    return c;
  }

  function runNonlinearJob() {
    var c = syncCaseFromPanel();
    var stEl = $("osnl-run-status");
    if (stEl) stEl.textContent = "正在提交 opensees_nl 多步求解作业…";
    var proj = (global.FrameLab && global.FrameLab.getProjectName && global.FrameLab.getProjectName()) || "current";
    fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project: proj,
        engine: "opensees_nl",
        opts: { osNlOverrides: state.overrides, osNlCases: [c] }
      })
    }).then(function (r) { return r.json(); }).then(function (res) {
      if (!res || !res.ok) {
        if (stEl) stEl.textContent = "提交失败：" + ((res && res.error) || "请确认 xara_server.py 已启动");
        return;
      }
      if (stEl) stEl.textContent = "作业已启动 (ID: " + res.jobId + ")，正在监听进度…";
      pollJobUntilDone(res.jobId, proj);
    }).catch(function () {
      if (stEl) stEl.textContent = "未检测到本地后端服务，可点「📈 曲线/裂缝」预览多步后处理界面。";
    });
  }

  function pollJobUntilDone(jobId, proj) {
    var stEl = $("osnl-run-status");
    var timer = setInterval(function () {
      fetch("/api/jobs/" + encodeURIComponent(jobId)).then(function (r) { return r.json(); }).then(function (j) {
        if (!j) return;
        if (stEl) stEl.textContent = (j.stage || "running") + " · " + (j.progress || 0) + "% · " + (j.message || "");
        if (j.state === "completed" || j.state === "failed" || j.state === "cancelled") {
          clearInterval(timer);
          if (j.state === "completed") loadNlCasesFromServer(proj);
        }
      }).catch(function () { clearInterval(timer); });
    }, 1000);
  }

  function ensurePostDock() {
    if ($("osnl-post-dock")) return;
    var dock = document.createElement("div");
    dock.id = "osnl-post-dock";
    dock.className = "osnl-post-dock";
    dock.innerHTML =
      '<div class="osnl-post-head">' +
        '<span>OpenSees 非线性多步后处理 · 曲线与裂缝</span>' +
        '<button type="button" class="ibtn ghost" id="osnl-post-close">✕</button>' +
      '</div>' +
      '<div class="osnl-post-body">' +
        '<div style="display:flex;gap:6px;align-items:center;margin-bottom:6px">' +
          '<select id="osnl-p-case" style="flex:1"><option value="">（无已算工况 · 点击右侧加载演示）</option></select>' +
          '<select id="osnl-p-chart">' +
            '<option value="pushover">荷载-位移 / 滞回曲线</option>' +
            '<option value="drift">层间位移角演化</option>' +
            '<option value="capacity">能力谱 (Sa - Sd)</option>' +
          '</select>' +
          '<button type="button" class="ibtn" id="osnl-p-demo" title="加载模拟多步曲线与裂缝演示">演示数据</button>' +
        '</div>' +
        '<div class="osnl-chart-wrap"><svg id="osnl-svg-chart" width="100%" height="210" viewBox="0 0 480 210"></svg></div>' +
        '<div style="display:flex;gap:8px;align-items:center;margin-top:6px">' +
          '<button type="button" class="ibtn pri" id="osnl-p-play">▶ 播放</button>' +
          '<input type="range" id="osnl-p-slider" min="0" max="0" value="0" style="flex:1" />' +
          '<span id="osnl-p-stepinfo" style="min-width:96px;text-align:right;font-variant-numeric:tabular-nums">Step 0 / 0</span>' +
        '</div>' +
        '<div class="osnl-legend">' +
          '<label style="display:flex;align-items:center;gap:4px"><input type="checkbox" id="osnl-p-crackchk" checked /> 显示积分点裂缝</label>' +
          '<label style="display:flex;align-items:center;gap:4px">最小缝宽(mm)<input type="number" id="osnl-p-wmin" step="0.01" value="0.02" style="width:54px" /></label>' +
          '<span><i class="osnl-dot" style="background:#facc15"></i>微裂 &lt;0.05</span>' +
          '<span><i class="osnl-dot" style="background:#fb923c"></i>0.05~0.2</span>' +
          '<span><i class="osnl-dot" style="background:#ef4444"></i>&gt;0.2mm</span>' +
        '</div>' +
      '</div>';
    document.body.appendChild(dock);

    $("osnl-post-close").onclick = function () { stopPlay(); dock.classList.remove("open"); };
    $("osnl-p-chart").onchange = function () { state.chartMode = this.value; renderCurveSvg(); };
    $("osnl-p-slider").oninput = function () { setCurrentStep(parseInt(this.value, 10) || 0); };
    $("osnl-p-play").onclick = function () { state.playing ? stopPlay() : startPlay(); };
    $("osnl-p-crackchk").onchange = function () { state.showCracks = this.checked; emitCrackOverlay(); };
    $("osnl-p-wmin").onchange = function () { state.crackMinWidthMm = parseFloat(this.value) || 0; emitCrackOverlay(); };
    $("osnl-p-demo").onclick = function () { loadDemoPushoverData(); };
  }

  function openPostDock() {
    ensurePostDock();
    $("osnl-post-dock").classList.add("open");
    renderCurveSvg();
  }

  function loadNlCasesFromServer(proj) {
    fetch("/api/db/result/nl/cases?name=" + encodeURIComponent(proj))
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res || !res.ok || !res.cases || !res.cases.length) return;
        state.nlCases = res.cases;
        openPostDock();
        var sel = $("osnl-p-case");
        sel.innerHTML = res.cases.map(function (c) {
          return '<option value="' + c.caseId + '">' + c.name + ' (' + c.totalSteps + '步)</option>';
        }).join("");
        state.currentCaseId = res.cases[0].caseId;
        fetch("/api/db/result/nl/scalars?name=" + encodeURIComponent(proj) + "&case=" + encodeURIComponent(state.currentCaseId))
          .then(function (r) { return r.json(); })
          .then(function (sc) {
            if (sc && sc.ok) {
              state.scalars = sc.steps || [];
              var sl = $("osnl-p-slider");
              sl.max = Math.max(0, state.scalars.length - 1);
              setCurrentStep(state.scalars.length - 1);
            }
          });
      }).catch(function () {});
  }

  function loadDemoPushoverData() {
    var steps = [];
    for (var i = 0; i <= 40; i++) {
      var u = i * 0.005;
      var vb = u < 0.02 ? (u / 0.02) * 1400
             : u < 0.08 ? 1400 + (u - 0.02) / 0.06 * 950
             : 2350 - (u - 0.08) * 1600;
      steps.push({
        step: i, time: i / 40, loadFactor: vb / 2350,
        baseShearX: vb, baseShearY: 0,
        roofDispX: u, roofDispY: 0,
        maxDriftX: u / 18.0, maxDriftY: 0, converged: true
      });
    }
    state.scalars = steps;
    var sl = $("osnl-p-slider");
    if (sl) sl.max = steps.length - 1;
    setCurrentStep(steps.length - 1);
  }

  function setCurrentStep(idx) {
    if (!state.scalars.length) return;
    state.currentStep = Math.max(0, Math.min(idx, state.scalars.length - 1));
    var sl = $("osnl-p-slider");
    if (sl) sl.value = state.currentStep;
    var info = $("osnl-p-stepinfo");
    if (info) info.textContent = "Step " + state.scalars[state.currentStep].step + " / " + state.scalars[state.scalars.length - 1].step;
    renderCurveSvg();
    emitCrackOverlay();
  }

  function startPlay() {
    if (!state.scalars.length) return;
    state.playing = true;
    if ($("osnl-p-play")) $("osnl-p-play").textContent = "⏸ 暂停";
    state.playTimer = setInterval(function () {
      setCurrentStep((state.currentStep + 1) % state.scalars.length);
    }, 120);
  }

  function stopPlay() {
    state.playing = false;
    if (state.playTimer) { clearInterval(state.playTimer); state.playTimer = null; }
    if ($("osnl-p-play")) $("osnl-p-play").textContent = "▶ 播放";
  }

  function renderCurveSvg() {
    var svg = $("osnl-svg-chart");
    if (!svg) return;
    var pts = state.scalars;
    if (!pts.length) {
      svg.innerHTML = '<text x="240" y="108" text-anchor="middle" fill="#64748b" font-size="12">尚无多步非线性数据 · 请运行求解或点击「演示数据」</text>';
      return;
    }
    var W = 480, H = 210, padL = 52, padR = 16, padT = 16, padB = 30;
    var xs = [], ys = [], xLab = "顶点位移 (mm)", yLab = "基底剪力 (kN)";
    pts.forEach(function (p) {
      if (state.chartMode === "drift") {
        xs.push(p.step); ys.push(Math.max(p.maxDriftX, p.maxDriftY) * 1000);
        xLab = "加载步号"; yLab = "最大位移角 (‰)";
      } else if (state.chartMode === "capacity") {
        xs.push(Math.hypot(p.roofDispX, p.roofDispY) * 1000 * 0.78);
        ys.push(Math.hypot(p.baseShearX, p.baseShearY) / 10000);
        xLab = "谱位移 Sd (mm)"; yLab = "谱加速度 Sa (g)";
      } else {
        xs.push(Math.hypot(p.roofDispX, p.roofDispY) * 1000);
        ys.push(Math.hypot(p.baseShearX, p.baseShearY));
      }
    });
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    if (Math.abs(maxX - minX) < 1e-9) maxX = minX + 1;
    if (Math.abs(maxY - minY) < 1e-9) maxY = minY + 1;
    function sx(v) { return padL + (v - minX) / (maxX - minX) * (W - padL - padR); }
    function sy(v) { return H - padB - (v - minY) / (maxY - minY) * (H - padT - padB); }

    var poly = xs.map(function (x, i) { return sx(x).toFixed(1) + "," + sy(ys[i]).toFixed(1); }).join(" ");
    var curI = Math.min(state.currentStep, xs.length - 1);
    var cx = sx(xs[curI]), cy = sy(ys[curI]);

    svg.innerHTML =
      '<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (H - padB) + '" stroke="var(--bd-strong,#4a5264)" />' +
      '<line x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '" stroke="var(--bd-strong,#4a5264)" />' +
      '<polyline fill="none" stroke="var(--accent,#3b82f6)" stroke-width="2" points="' + poly + '" />' +
      '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4.5" fill="var(--warn-tx,#d97706)" stroke="var(--bg-input,#ffffff)" stroke-width="1.2" />' +
      '<text x="' + ((padL + W - padR) / 2) + '" y="' + (H - 6) + '" text-anchor="middle" fill="var(--tx-2,#64748b)" font-size="11">' + xLab + ' · 当前: ' + xs[curI].toFixed(1) + '</text>' +
      '<text x="12" y="' + ((padT + H - padB) / 2) + '" transform="rotate(-90 12 ' + ((padT + H - padB) / 2) + ')" text-anchor="middle" fill="var(--tx-2,#64748b)" font-size="11">' + yLab + '</text>' +
      '<text x="' + (W - padR) + '" y="' + (padT + 10) + '" text-anchor="end" fill="var(--accent-tx,#2563eb)" font-size="11">当前 Y: ' + ys[curI].toFixed(2) + '</text>';
  }

  function emitCrackOverlay() {
    var filtered = state.showCracks
      ? state.latestCracks.filter(function (c) { return c.w >= state.crackMinWidthMm; })
      : [];
    global.dispatchEvent(new CustomEvent("framelab:nl-cracks", {
      detail: { show: state.showCracks, step: state.currentStep, cracks: filtered }
    }));
  }

  function mountRibbonButtons() {
    var anaRib = document.querySelector('.rib-strip[data-rib="analyze"]');
    if (anaRib && !$("btn-osnl-ctrl")) {
      var sep = document.createElement("span");
      sep.className = "rib-sep";
      var btn = document.createElement("button");
      btn.id = "btn-osnl-ctrl";
      btn.type = "button";
      btn.className = "rbtn";
      btn.title = "打开 OpenSees 非线性分析控制面板（Pushover / 往复 / 动力时程 / 高级收敛弹窗）";
      btn.textContent = "⚙ OpenSees 非线性";
      btn.onclick = toggleAnalyzeControlPanel;
      var spacer = anaRib.querySelector(".rib-spacer");
      if (spacer) { anaRib.insertBefore(sep, spacer); anaRib.insertBefore(btn, spacer); }
      else { anaRib.appendChild(sep); anaRib.appendChild(btn); }
    }

    var resRib = document.querySelector('.rib-strip[data-rib="result"]');
    if (resRib && !$("btn-osnl-post")) {
      var btn2 = document.createElement("button");
      btn2.id = "btn-osnl-post";
      btn2.type = "button";
      btn2.className = "rbtn";
      btn2.title = "打开 OpenSees 多步非线性后处理（荷载-位移曲线、时间轴动画与积分点裂缝）";
      btn2.textContent = "📈 非线性曲线/裂缝";
      btn2.onclick = openPostDock;
      var spacer2 = resRib.querySelector(".rib-spacer");
      if (spacer2) resRib.insertBefore(btn2, spacer2);
      else resRib.appendChild(btn2);
    }
  }

  function init() {
    injectStyles();
    mountRibbonButtons();
    var propHost = $("host-model-prop");
    if (propHost && typeof MutationObserver !== "undefined") {
      new MutationObserver(function () { injectPropertyFold(); }).observe(propHost, { childList: true });
      injectPropertyFold();
    }
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }

  global.FrameOpenSeesNL = {
    version: "1.0.0",
    MEMBER_ELEM_TYPES: MEMBER_ELEM_TYPES,
    AREA_ELEM_TYPES: AREA_ELEM_TYPES,
    getState: function () { return state; },
    exportSnapshotFields: function () {
      return { osNlOverrides: state.overrides, osNlCases: [syncCaseFromPanel()] };
    },
    importSnapshotFields: function (snap) {
      if (!snap) return;
      if (snap.osNlOverrides) state.overrides = snap.osNlOverrides;
      if (snap.osNlCases && snap.osNlCases.length) Object.assign(state.activeCase, snap.osNlCases[0]);
    },
    openControlPanel: toggleAnalyzeControlPanel,
    openPostDock: openPostDock
  };
})(typeof window !== "undefined" ? window : globalThis);
