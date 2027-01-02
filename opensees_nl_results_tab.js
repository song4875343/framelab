/* FrameLab 结果面板「非线性/裂缝」分页 + 多图联动动画工作台 (opensees_nl_results_tab.js)
 * 零侵入挂载到 #resultSubTabs 与 #pane-result：
 *   - 新增「非线性/裂缝」分页按钮与侧边控制面板（不改动 index.html 与原有 disp/force/cut/display 分页）
 *   - 支持读取后端 /api/db/result/nl/* 真实计算结果，并内置 OpenSees C30 适筋梁 36 步全过程示例（懒加载）
 *   - 四图实时联动动画：
 *       1. 裂缝开展与混凝土压屈/压碎损伤动态图（高精 Canvas，变形放大 + 高斯点裂缝方向/宽度映射）
 *       2. 荷载-位移曲线 (P - Δ)（含 GB 50010 开裂/设计/标准承载力参考线，支持点击/拖动反向联动）
 *       3. 荷载-裂缝宽度曲线 (P - w_max)（含 GB 50010 0.20 / 0.30 mm 限值线，支持点击/拖动反向联动）
 *       4. 纵筋应力与受压损伤应变演化图 (σs & |εc|)（含 fyk=400 MPa / εcu=3.3‰，支持点击/拖动反向联动）
 */
(function (global) {
  "use strict";

  var DEMO_CASE_ID = "DEMO_RC_BEAM_C30";
  var DEMO_URL = "data/demo_rc_beam_nl.json";

  var st = {
    cases: [],
    activeCaseId: DEMO_CASE_ID,
    dataset: null,
    stepIdx: 0,
    playing: false,
    playTimer: null,
    speed: 1.0,
    loop: true,
    boardOpen: false,
    showCracks: true,
    showDamage: true,
    showRebar: true,
    defScale: 10,
    minCrackMm: 0.02,
    draggingChart: false
  };

  function $(id) { return document.getElementById(id); }

  function injectStyles() {
    if ($("osnl-rtab-style")) return;
    var s = document.createElement("style");
    s.id = "osnl-rtab-style";
    s.textContent = [
      "#host-res-nl { font-size:12px; color:#e2e8f0; }",
      ".osnl-kpi-grid { display:grid; grid-template-columns:1fr 1fr; gap:6px; margin:6px 0; }",
      ".osnl-kpi { background:rgba(15,23,42,.72); border:1px solid #334155; border-radius:6px; padding:6px 8px; }",
      ".osnl-kpi .k { font-size:10px; color:#94a3b8; display:block; }",
      ".osnl-kpi .v { font-size:13px; font-weight:700; color:#f8fafc; font-variant-numeric:tabular-nums; }",
      ".osnl-kpi .v.blue { color:#38bdf8; } .osnl-kpi .v.gold { color:#fbbf24; }",
      ".osnl-kpi .v.orange { color:#fb923c; } .osnl-kpi .v.red { color:#f87171; }",
      ".osnl-kpi .v.green { color:#34d399; }",
      ".osnl-stage-pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700; margin:4px 0 6px; }",
      ".osnl-play-bar { display:flex; align-items:center; gap:4px; margin:6px 0; flex-wrap:wrap; }",
      ".osnl-pbtn { background:#1e293b; color:#e2e8f0; border:1px solid #475569; border-radius:5px; padding:4px 8px; font-size:11px; cursor:pointer; }",
      ".osnl-pbtn:hover { background:#334155; border-color:#38bdf8; }",
      ".osnl-pbtn.primary { background:#2563eb; border-color:#3b82f6; color:#fff; font-weight:600; }",
      ".osnl-pbtn.primary:hover { background:#1d4ed8; }",
      ".osnl-ctrl-row { display:flex; align-items:center; justify-content:space-between; gap:6px; margin:5px 0; }",
      ".osnl-ctrl-row label { font-size:11px; color:#cbd5e1; }",
      ".osnl-ctrl-row select, .osnl-ctrl-row input[type=number] { background:#0f172a; color:#f1f5f9; border:1px solid #334155; border-radius:4px; padding:3px 6px; font-size:11px; }",
      "#osnl-linked-board { position:fixed; top:86px; left:284px; right:12px; bottom:12px; z-index:2400; background:#0b1120; border:1px solid #334155; border-radius:10px; box-shadow:0 18px 48px rgba(0,0,0,.65); display:none; flex-direction:column; overflow:hidden; font-family:system-ui,-apple-system,'Segoe UI',sans-serif; }",
      "#osnl-linked-board.open { display:flex; }",
      "#osnl-linked-board.fullscreen { top:10px; left:10px; right:10px; bottom:10px; z-index:2800; }",
      ".osnl-bd-head { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 14px; background:#0f172a; border-bottom:1px solid #1e293b; flex-shrink:0; flex-wrap:wrap; }",
      ".osnl-bd-title { font-size:13px; font-weight:700; color:#f8fafc; display:flex; align-items:center; gap:8px; }",
      ".osnl-bd-tools { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }",
      ".osnl-bd-body { flex:1; min-height:0; display:grid; grid-template-rows:minmax(230px, 1.18fr) minmax(200px, 1fr); gap:8px; padding:8px 10px 6px; overflow:hidden; }",
      ".osnl-bd-top { background:#111827; border:1px solid #1e293b; border-radius:8px; position:relative; display:flex; flex-direction:column; min-height:0; overflow:hidden; }",
      ".osnl-bd-top-hdr { display:flex; align-items:center; justify-content:space-between; padding:5px 10px; border-bottom:1px solid #1e293b; font-size:11px; color:#cbd5e1; background:rgba(15,23,42,.6); flex-shrink:0; }",
      ".osnl-bd-canvas-wrap { flex:1; min-height:0; position:relative; }",
      "#osnl-crack-canvas { width:100%; height:100%; display:block; }",
      ".osnl-bd-charts { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; min-height:0; }",
      ".osnl-chart-card { background:#111827; border:1px solid #1e293b; border-radius:8px; display:flex; flex-direction:column; min-height:0; overflow:hidden; }",
      ".osnl-chart-hdr { padding:5px 9px; border-bottom:1px solid #1e293b; font-size:11px; font-weight:600; color:#e2e8f0; display:flex; justify-content:space-between; align-items:center; background:rgba(15,23,42,.55); flex-shrink:0; }",
      ".osnl-chart-hdr span.sub { font-weight:400; font-size:10px; color:#94a3b8; }",
      ".osnl-chart-svg { flex:1; width:100%; height:100%; display:block; cursor:crosshair; user-select:none; }",
      ".osnl-bd-foot { display:flex; align-items:center; gap:10px; padding:7px 14px; background:#0f172a; border-top:1px solid #1e293b; flex-shrink:0; }",
      ".osnl-bd-foot input[type=range] { flex:1; accent-color:#38bdf8; cursor:pointer; }",
      ".osnl-bd-foot .step-txt { font-size:11px; color:#e2e8f0; min-width:165px; text-align:right; font-variant-numeric:tabular-nums; }",
      "@media (max-width:1100px) { #osnl-linked-board { left:12px; } .osnl-bd-charts { grid-template-columns:1fr; overflow-y:auto; } }"
    ].join("\n");
    document.head.appendChild(s);
  }

  function getStageInfo(fr, code) {
    if (!fr || fr.s === 0 || fr.P <= 0.1) return { label: "0 初始未加载", bg: "#1e293b", fg: "#94a3b8" };
    if (fr.nc === 0 && fr.w < 0.015) return { label: "I 弹性未裂阶段", bg: "rgba(56,189,248,.18)", fg: "#38bdf8" };
    if (fr.ec >= 3.3 && fr.fs >= 395) {
      if (st.dataset && fr.s >= st.dataset.frames[st.dataset.frames.length - 1].s - 3) {
        return { label: "IV 混凝土压碎下降段", bg: "rgba(248,113,113,.22)", fg: "#f87171" };
      }
      return { label: "III 纵筋屈服 / 峰值极限", bg: "rgba(251,146,60,.22)", fg: "#fb923c" };
    }
    if (fr.fs >= 395) return { label: "III 受拉纵筋屈服强化", bg: "rgba(52,211,153,.20)", fg: "#34d399" };
    if (code && fr.P >= code.Pu_des_kN * 0.96) return { label: "II 达规范设计承载力", bg: "rgba(192,132,252,.22)", fg: "#c084fc" };
    if (fr.w <= 0.12) return { label: "II 初裂与应力重分布", bg: "rgba(56,189,248,.22)", fg: "#7dd3fc" };
    return { label: "II 带裂缝工作阶段", bg: "rgba(251,191,36,.18)", fg: "#fbbf24" };
  }

  function crackColor(w, vmax) {
    var t = Math.max(0, Math.min(1, (w - 0.02) / Math.max(0.05, vmax - 0.02)));
    var stops = [
      [56, 189, 248],
      [253, 224, 71],
      [251, 146, 60],
      [239, 68, 68],
      [232, 121, 249]
    ];
    var pos = t * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(pos));
    var f = pos - i;
    var r = Math.round(stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f);
    var g = Math.round(stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f);
    var b = Math.round(stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f);
    return "rgb(" + r + "," + g + "," + b + ")";
  }

  async function refreshCaseList() {
    var list = [{ id: DEMO_CASE_ID, name: "示例：C30 适筋梁全过程加载（OpenSees）", isDemo: true }];
    try {
      var r = await fetch("/api/db/result/nl/cases");
      if (r.ok) {
        var j = await r.json();
        (j.cases || []).forEach(function (c) {
          list.unshift({ id: c.case_id, name: (c.name || c.case_id) + "（" + (c.n_steps || 0) + "步）", isDemo: false });
        });
      }
    } catch (e) {}
    st.cases = list;
    var sel = $("osnl-tab-case");
    if (sel) {
      sel.innerHTML = list.map(function (c) {
        return '<option value="' + c.id + '">' + c.name + '</option>';
      }).join("");
      if (!list.some(function (c) { return c.id === st.activeCaseId; })) {
        st.activeCaseId = list[0].id;
      }
      sel.value = st.activeCaseId;
    }
    await loadCaseDataset(st.activeCaseId);
  }

  async function loadCaseDataset(caseId) {
    stopPlay();
    st.activeCaseId = caseId;
    if (caseId === DEMO_CASE_ID) {
      try {
        var r = await fetch(DEMO_URL);
        if (r.ok) {
          st.dataset = await r.json();
          st.stepIdx = Math.min(8, st.dataset.frames.length - 1);
          syncAllViews();
          return;
        }
      } catch (e) {}
    }
    try {
      var sr = await fetch("/api/db/result/nl/scalars?case=" + encodeURIComponent(caseId));
      if (sr.ok) {
        var sj = await sr.json();
        var rows = sj.scalars || [];
        var frames = rows.map(function (row, idx) {
          return {
            s: row.step != null ? row.step : idx,
            u: Math.abs(Number(row.disp_mm || 0)),
            P: Math.abs(Number(row.base_shear_kN || row.load_kN || 0)),
            fs: Number(row.max_rebar_MPa || 0),
            ec: Math.abs(Number(row.min_conc_eps || 0)) * 1000,
            w: Number(row.max_crack_w_mm || 0),
            nc: Number(row.num_cracks || 0),
            sof: [],
            cr: [],
            cu: [],
            _lazyBackend: true
          };
        });
        st.dataset = {
          id: caseId,
          name: caseId,
          meta: { L_tot: 3900, L_clear: 3600, L_over: 150, h: 500, b: 250, x_sup_L: 150, x_sup_R: 3750, x_load_L: 1350, x_load_R: 2550 },
          code: null,
          frames: frames.length ? frames : [{ s: 0, u: 0, P: 0, fs: 0, ec: 0, w: 0, nc: 0, sof: [], cr: [], cu: [] }]
        };
        st.stepIdx = 0;
        syncAllViews();
        return;
      }
    } catch (e) {}
  }

  async function ensureBackendFrameLoaded(idx) {
    if (!st.dataset || !st.dataset.frames[idx] || !st.dataset.frames[idx]._lazyBackend) return;
    var fr = st.dataset.frames[idx];
    if (fr._loaded) return;
    fr._loaded = true;
    try {
      var r = await fetch("/api/db/result/nl/frame?case=" + encodeURIComponent(st.activeCaseId) + "&step=" + fr.s);
      if (r.ok) {
        var j = await r.json();
        if (Array.isArray(j.cracks)) {
          fr.cr = j.cracks.map(function (c) {
            return [c.x || 0, c.y || 0, Math.round((c.w || 0) * 1000), Math.round(((c.theta || 0) * 180) / Math.PI)];
          });
          fr.nc = fr.cr.length;
        }
        syncAllViews();
      }
    } catch (e) {}
  }

  function mountResultSubTab() {
    var tabBar = $("resultSubTabs");
    var pane = $("pane-result");
    if (!tabBar || !pane) return;

    if (!tabBar.querySelector('button[data-rsubtab="nl"]')) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-rsubtab", "nl");
      btn.textContent = "非线性/裂缝";
      btn.title = "OpenSees 多步非线性动画、裂缝与损伤演化及多图联动";
      tabBar.appendChild(btn);

      tabBar.addEventListener("click", function (ev) {
        var b = ev.target && ev.target.closest ? ev.target.closest("button[data-rsubtab]") : null;
        if (!b) return;
        var sub = b.getAttribute("data-rsubtab");
        if (sub === "nl") activateNlTab(true);
        else deactivateNlTab();
      });
    }

    if (!$("host-res-nl")) {
      var host = document.createElement("div");
      host.id = "host-res-nl";
      host.className = "hidden";
      host.innerHTML = [
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl">非线性工况与多图联动</span></div>',
        '  <div class="sec-body">',
        '    <div class="osnl-ctrl-row">',
        '      <label>工况</label>',
        '      <select id="osnl-tab-case" style="flex:1;max-width:190px"></select>',
        '    </div>',
        '    <div style="display:flex;gap:6px;margin-top:6px">',
        '      <button type="button" class="osnl-pbtn primary" id="osnl-btn-board" style="flex:1">📊 打开多图联动大屏</button>',
        '      <button type="button" class="osnl-pbtn" id="osnl-btn-refresh" title="刷新非线性结果">↻</button>',
        '    </div>',
        '    <div id="osnl-stage-badge" class="osnl-stage-pill" style="background:#1e293b;color:#94a3b8">加载中…</div>',
        '  </div>',
        '</div>',
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl">多步加载动画控制</span></div>',
        '  <div class="sec-body">',
        '    <div class="osnl-play-bar">',
        '      <button type="button" class="osnl-pbtn" id="osnl-first" title="首步">⏮</button>',
        '      <button type="button" class="osnl-pbtn" id="osnl-prev" title="上一步">◀</button>',
        '      <button type="button" class="osnl-pbtn primary" id="osnl-play" style="flex:1">▶ 播放动画</button>',
        '      <button type="button" class="osnl-pbtn" id="osnl-next" title="下一步">▶</button>',
        '      <button type="button" class="osnl-pbtn" id="osnl-last" title="末步">⏭</button>',
        '    </div>',
        '    <input type="range" id="osnl-side-slider" min="0" max="20" value="0" style="width:100%;accent-color:#38bdf8" />',
        '    <div class="osnl-ctrl-row">',
        '      <span id="osnl-side-step" style="font-size:11px;color:#cbd5e1">Step 0 / 36</span>',
        '      <div style="display:flex;align-items:center;gap:6px">',
        '        <select id="osnl-speed" title="播放倍速">',
        '          <option value="0.5">0.5×</option>',
        '          <option value="1" selected>1×</option>',
        '          <option value="2">2×</option>',
        '          <option value="4">4×</option>',
        '        </select>',
        '        <label style="display:flex;align-items:center;gap:3px;cursor:pointer"><input type="checkbox" id="osnl-loop" checked />循环</label>',
        '      </div>',
        '    </div>',
        '  </div>',
        '</div>',
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl">当前步实时指标与规范对照</span></div>',
        '  <div class="sec-body">',
        '    <div class="osnl-kpi-grid">',
        '      <div class="osnl-kpi"><span class="k">总荷载 P</span><span class="v gold" id="osnl-k-p">0.0 kN</span></div>',
        '      <div class="osnl-kpi"><span class="k">跨中挠度 Δ</span><span class="v blue" id="osnl-k-u">0.00 mm</span></div>',
        '      <div class="osnl-kpi"><span class="k">最大裂缝宽 w_max</span><span class="v orange" id="osnl-k-w">0.000 mm</span></div>',
        '      <div class="osnl-kpi"><span class="k">开裂积分点数</span><span class="v" id="osnl-k-nc">0</span></div>',
        '      <div class="osnl-kpi"><span class="k">纵筋最大应力 σs</span><span class="v green" id="osnl-k-fs">0.0 MPa</span></div>',
        '      <div class="osnl-kpi"><span class="k">受压最大应变 |εc|</span><span class="v red" id="osnl-k-ec">0.00 ‰</span></div>',
        '    </div>',
        '    <div id="osnl-code-box" style="font-size:11px;color:#94a3b8;line-height:1.55;margin-top:4px"></div>',
        '  </div>',
        '</div>',
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl">裂缝 / 损伤显示过滤</span></div>',
        '  <div class="sec-body">',
        '    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:6px">',
        '      <label class="chk"><input type="checkbox" id="osnl-chk-cracks" checked /> 显示裂缝</label>',
        '      <label class="chk"><input type="checkbox" id="osnl-chk-damage" checked /> 压碎损伤</label>',
        '      <label class="chk"><input type="checkbox" id="osnl-chk-rebar" checked /> 钢筋骨架</label>',
        '    </div>',
        '    <div class="osnl-ctrl-row">',
        '      <label>变形放大 <b id="osnl-def-val">10×</b></label>',
        '      <input type="range" id="osnl-def-scale" min="1" max="30" value="10" style="width:120px;accent-color:#38bdf8" />',
        '    </div>',
        '    <div class="osnl-ctrl-row">',
        '      <label>最小裂缝过滤 (mm)</label>',
        '      <input type="number" id="osnl-min-w" value="0.02" step="0.02" min="0" max="1" style="width:68px" />',
        '    </div>',
        '  </div>',
        '</div>'
      ].join("\n");
      pane.appendChild(host);
      bindSidebarEvents();
    }
  }

  function activateNlTab(autoOpenBoard) {
    var tabBar = $("resultSubTabs");
    if (tabBar) {
      var btns = tabBar.querySelectorAll("button[data-rsubtab]");
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle("active", btns[i].getAttribute("data-rsubtab") === "nl");
      }
    }
    ["disp", "force", "cut", "display"].forEach(function (k) {
      var el = $("host-res-" + k);
      if (el) el.classList.add("hidden");
    });
    var nlHost = $("host-res-nl");
    if (nlHost) nlHost.classList.remove("hidden");

    if (!st.dataset) refreshCaseList();
    if (autoOpenBoard) openLinkedBoard();
  }

  function deactivateNlTab() {
    var nlHost = $("host-res-nl");
    if (nlHost) nlHost.classList.add("hidden");
    var nlBtn = document.querySelector('#resultSubTabs button[data-rsubtab="nl"]');
    if (nlBtn) nlBtn.classList.remove("active");
  }

  function bindSidebarEvents() {
    $("osnl-tab-case").onchange = function () { loadCaseDataset(this.value); };
    $("osnl-btn-refresh").onclick = refreshCaseList;
    $("osnl-btn-board").onclick = function () {
      if (st.boardOpen) closeLinkedBoard();
      else openLinkedBoard();
    };
    $("osnl-first").onclick = function () { stopPlay(); setStep(0); };
    $("osnl-prev").onclick = function () { stopPlay(); setStep(st.stepIdx - 1); };
    $("osnl-next").onclick = function () { stopPlay(); setStep(st.stepIdx + 1); };
    $("osnl-last").onclick = function () { stopPlay(); setStep((st.dataset ? st.dataset.frames.length - 1 : 0)); };
    $("osnl-play").onclick = togglePlay;
    $("osnl-side-slider").oninput = function () { stopPlay(); setStep(Number(this.value)); };
    $("osnl-speed").onchange = function () {
      st.speed = Number(this.value) || 1;
      if (st.playing) { stopPlay(); startPlay(); }
    };
    $("osnl-loop").onchange = function () { st.loop = this.checked; };
    $("osnl-chk-cracks").onchange = function () { st.showCracks = this.checked; syncAllViews(); };
    $("osnl-chk-damage").onchange = function () { st.showDamage = this.checked; syncAllViews(); };
    $("osnl-chk-rebar").onchange = function () { st.showRebar = this.checked; syncAllViews(); };
    $("osnl-def-scale").oninput = function () {
      st.defScale = Number(this.value) || 10;
      $("osnl-def-val").textContent = st.defScale + "×";
      syncAllViews();
    };
    $("osnl-min-w").onchange = function () {
      st.minCrackMm = Math.max(0, Number(this.value) || 0);
      syncAllViews();
    };
  }

  function ensureLinkedBoard() {
    if ($("osnl-linked-board")) return;
    var bd = document.createElement("div");
    bd.id = "osnl-linked-board";
    bd.innerHTML = [
      '<div class="osnl-bd-head">',
      '  <div class="osnl-bd-title">',
      '    <span>📈 非线性多步全过程联动工作台</span>',
      '    <span id="osnl-bd-stage" class="osnl-stage-pill" style="margin:0;background:#1e293b;color:#94a3b8">—</span>',
      '  </div>',
      '  <div class="osnl-bd-tools">',
      '    <span style="font-size:11px;color:#94a3b8">提示：点击或拖动任意下方曲线可反向联动定位步数</span>',
      '    <button type="button" class="osnl-pbtn" id="osnl-bd-fs" title="全屏/还原">⛶ 全屏</button>',
      '    <button type="button" class="osnl-pbtn" id="osnl-bd-close" title="收起大屏回到3D视口">✕ 收起</button>',
      '  </div>',
      '</div>',
      '<div class="osnl-bd-body">',
      '  <div class="osnl-bd-top">',
      '    <div class="osnl-bd-top-hdr">',
      '      <span id="osnl-canvas-title">裂缝开展与混凝土压屈/压碎损伤动态视图（高斯点主应变法）</span>',
      '      <span id="osnl-canvas-metrics" style="color:#38bdf8;font-variant-numeric:tabular-nums"></span>',
      '    </div>',
      '    <div class="osnl-bd-canvas-wrap"><canvas id="osnl-crack-canvas"></canvas></div>',
      '  </div>',
      '  <div class="osnl-bd-charts">',
      '    <div class="osnl-chart-card">',
      '      <div class="osnl-chart-hdr"><span>荷载-位移曲线 (P - Δ)</span><span class="sub" id="osnl-c1-read"></span></div>',
      '      <svg id="osnl-svg-pd" class="osnl-chart-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg>',
      '    </div>',
      '    <div class="osnl-chart-card">',
      '      <div class="osnl-chart-hdr"><span>荷载-裂缝宽度曲线 (P - w_max)</span><span class="sub" id="osnl-c2-read"></span></div>',
      '      <svg id="osnl-svg-pw" class="osnl-chart-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg>',
      '    </div>',
      '    <div class="osnl-chart-card">',
      '      <div class="osnl-chart-hdr"><span>纵筋应力 σs & 受压损伤应变 |εc|</span><span class="sub" id="osnl-c3-read"></span></div>',
      '      <svg id="osnl-svg-se" class="osnl-chart-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg>',
      '    </div>',
      '  </div>',
      '</div>',
      '<div class="osnl-bd-foot">',
      '  <button type="button" class="osnl-pbtn" id="osnl-bd-prev">◀</button>',
      '  <button type="button" class="osnl-pbtn primary" id="osnl-bd-play" style="min-width:78px">▶ 播放</button>',
      '  <button type="button" class="osnl-pbtn" id="osnl-bd-next">▶</button>',
      '  <input type="range" id="osnl-bd-slider" min="0" max="20" value="0" />',
      '  <span class="step-txt" id="osnl-bd-step">Step 0 / 36</span>',
      '</div>'
    ].join("\n");
    document.body.appendChild(bd);

    $("osnl-bd-close").onclick = closeLinkedBoard;
    $("osnl-bd-fs").onclick = function () {
      bd.classList.toggle("fullscreen");
      this.textContent = bd.classList.contains("fullscreen") ? "❐ 还原" : "⛶ 全屏";
      setTimeout(renderCrackCanvas, 40);
    };
    $("osnl-bd-play").onclick = togglePlay;
    $("osnl-bd-prev").onclick = function () { stopPlay(); setStep(st.stepIdx - 1); };
    $("osnl-bd-next").onclick = function () { stopPlay(); setStep(st.stepIdx + 1); };
    $("osnl-bd-slider").oninput = function () { stopPlay(); setStep(Number(this.value)); };

    bindSvgScrub("osnl-svg-pd", "u");
    bindSvgScrub("osnl-svg-pw", "P");
    bindSvgScrub("osnl-svg-se", "u");

    global.addEventListener("resize", function () {
      if (st.boardOpen) renderCrackCanvas();
    });
  }

  function openLinkedBoard() {
    ensureLinkedBoard();
    st.boardOpen = true;
    $("osnl-linked-board").classList.add("open");
    if ($("osnl-btn-board")) $("osnl-btn-board").textContent = "📊 收起多图联动大屏";
    syncAllViews();
  }

  function closeLinkedBoard() {
    st.boardOpen = false;
    var bd = $("osnl-linked-board");
    if (bd) bd.classList.remove("open");
    if ($("osnl-btn-board")) $("osnl-btn-board").textContent = "📊 打开多图联动大屏";
  }

  function setStep(idx) {
    if (!st.dataset || !st.dataset.frames.length) return;
    var maxI = st.dataset.frames.length - 1;
    st.stepIdx = Math.max(0, Math.min(maxI, Math.round(idx)));
    ensureBackendFrameLoaded(st.stepIdx);
    syncAllViews();
  }

  function startPlay() {
    if (!st.dataset || !st.dataset.frames.length) return;
    if (st.stepIdx >= st.dataset.frames.length - 1) st.stepIdx = 0;
    st.playing = true;
    updatePlayBtnLabels();
    var intervalMs = Math.max(70, Math.round(320 / st.speed));
    st.playTimer = setInterval(function () {
      var maxI = st.dataset.frames.length - 1;
      if (st.stepIdx >= maxI) {
        if (st.loop) st.stepIdx = 0;
        else { stopPlay(); return; }
      } else {
        st.stepIdx += 1;
      }
      ensureBackendFrameLoaded(st.stepIdx);
      syncAllViews();
    }, intervalMs);
  }

  function stopPlay() {
    st.playing = false;
    if (st.playTimer) { clearInterval(st.playTimer); st.playTimer = null; }
    updatePlayBtnLabels();
  }

  function togglePlay() {
    if (st.playing) stopPlay();
    else startPlay();
  }

  function updatePlayBtnLabels() {
    if ($("osnl-play")) $("osnl-play").textContent = st.playing ? "⏸ 暂停" : "▶ 播放动画";
    if ($("osnl-bd-play")) $("osnl-bd-play").textContent = st.playing ? "⏸ 暂停" : "▶ 播放";
  }

  function syncAllViews() {
    if (!st.dataset || !st.dataset.frames.length) return;
    var frames = st.dataset.frames;
    var maxI = frames.length - 1;
    var fr = frames[Math.min(st.stepIdx, maxI)];
    var code = st.dataset.code;
    var stg = getStageInfo(fr, code);

    if ($("osnl-side-slider")) { $("osnl-side-slider").max = maxI; $("osnl-side-slider").value = st.stepIdx; }
    if ($("osnl-side-step")) $("osnl-side-step").textContent = "Step " + fr.s + " / " + frames[maxI].s;
    if ($("osnl-bd-slider")) { $("osnl-bd-slider").max = maxI; $("osnl-bd-slider").value = st.stepIdx; }
    if ($("osnl-bd-step")) $("osnl-bd-step").textContent = "Step " + fr.s + " / " + frames[maxI].s + "  (Δ=" + fr.u.toFixed(2) + "mm)";

    ["osnl-stage-badge", "osnl-bd-stage"].forEach(function (id) {
      var el = $(id);
      if (el) { el.textContent = stg.label; el.style.background = stg.bg; el.style.color = stg.fg; }
    });

    if ($("osnl-k-p")) $("osnl-k-p").textContent = fr.P.toFixed(1) + " kN";
    if ($("osnl-k-u")) $("osnl-k-u").textContent = fr.u.toFixed(2) + " mm";
    if ($("osnl-k-w")) $("osnl-k-w").textContent = fr.w.toFixed(3) + " mm";
    if ($("osnl-k-nc")) $("osnl-k-nc").textContent = String(fr.nc);
    if ($("osnl-k-fs")) $("osnl-k-fs").textContent = fr.fs.toFixed(1) + " MPa";
    if ($("osnl-k-ec")) $("osnl-k-ec").textContent = fr.ec.toFixed(2) + " ‰";

    if ($("osnl-code-box")) {
      if (code) {
        $("osnl-code-box").innerHTML =
          "<b>GB 50010 规范基准：</b><br>" +
          "开裂 Pcr=" + code.Pcr_code_kN + " kN · 设计 Pu=" + code.Pu_des_kN + " kN · 标准 Puk=" + code.Puk_kN + " kN<br>" +
          "当前荷载比 P/Pu,设计 = <b>" + ((fr.P / code.Pu_des_kN) * 100).toFixed(0) + "%</b>" +
          (fr.w >= 0.30 ? ' · <span style="color:#f87171">超0.30mm裂缝限值</span>' : ' · <span style="color:#34d399">裂缝满足0.30mm</span>');
      } else {
        $("osnl-code-box").textContent = "已连接后端非线性数据库工况。";
      }
    }

    if (st.boardOpen) {
      if ($("osnl-canvas-metrics")) {
        $("osnl-canvas-metrics").textContent =
          "P=" + fr.P.toFixed(1) + " kN | Δ=" + fr.u.toFixed(2) + " mm | w_max=" + fr.w.toFixed(3) +
          " mm | σs=" + fr.fs.toFixed(1) + " MPa | |εc|=" + fr.ec.toFixed(2) + "‰";
      }
      renderCrackCanvas();
      renderChartPD();
      renderChartPW();
      renderChartSE();
    }

    var filtered = st.showCracks
      ? (fr.cr || []).filter(function (c) { return (c[2] / 1000) >= st.minCrackMm; }).map(function (c) {
          return { x: c[0], y: c[1], z: 0, w: c[2] / 1000, theta: (c[3] * Math.PI) / 180 };
        })
      : [];
    global.dispatchEvent(new CustomEvent("framelab:nl-cracks", {
      detail: { show: st.showCracks, step: fr.s, cracks: filtered }
    }));
  }

  function renderCrackCanvas() {
    var cv = $("osnl-crack-canvas");
    if (!cv || !st.dataset) return;
    var rect = cv.parentElement.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    var dpr = Math.min(2, global.devicePixelRatio || 1);
    cv.width = Math.round(rect.width * dpr);
    cv.height = Math.round(rect.height * dpr);
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var W = rect.width, H = rect.height;
    ctx.fillStyle = "#0d1424";
    ctx.fillRect(0, 0, W, H);

    var frames = st.dataset.frames;
    var fr = frames[st.stepIdx];
    var m = st.dataset.meta || { L_tot: 3900, h: 500, x_sup_L: 150, x_sup_R: 3750, x_load_L: 1350, x_load_R: 2550 };
    var L = m.L_tot || 3900, BH = m.h || 500;

    var padL = 46, padR = 76, padT = 46, padB = 34;
    var availW = W - padL - padR;
    var availH = H - padT - padB;
    var maxDefPix = Math.max(0, fr.u) * st.defScale;
    var worldH = BH + maxDefPix + 160;
    var scale = Math.min(availW / L, availH / worldH);
    var ox = padL + (availW - L * scale) * 0.5;
    var oyBottom = padT + (availH - (BH + maxDefPix) * scale) * 0.42 + BH * scale;

    function toX(x) { return ox + x * scale; }
    function toY(y) { return oyBottom - y * scale; }

    var sof = fr.sof && fr.sof.length >= 2 ? fr.sof : [0, 0];
    function interpDef(x) {
      var t = Math.max(0, Math.min(1, x / L)) * (sof.length - 1);
      var i = Math.min(sof.length - 2, Math.floor(t));
      var f = t - i;
      return (sof[i] + (sof[i + 1] - sof[i]) * f) * st.defScale;
    }

    ctx.save();
    ctx.strokeStyle = "#334155";
    ctx.setLineDash([5, 4]);
    ctx.lineWidth = 1;
    ctx.strokeRect(toX(0), toY(BH), L * scale, BH * scale);
    ctx.restore();

    [m.x_load_L, m.x_load_R].forEach(function (xl) {
      ctx.save();
      ctx.strokeStyle = "#1e293b";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(toX(xl), padT - 12);
      ctx.lineTo(toX(xl), H - padB + 8);
      ctx.stroke();
      ctx.restore();
    });

    ctx.beginPath();
    var nSeg = 48;
    for (var i = 0; i <= nSeg; i++) {
      var x = (L * i) / nSeg;
      var dy = interpDef(x);
      if (i === 0) ctx.moveTo(toX(x), toY(0 + dy));
      else ctx.lineTo(toX(x), toY(0 + dy));
    }
    for (var j = nSeg; j >= 0; j--) {
      var x2 = (L * j) / nSeg;
      var dy2 = interpDef(x2);
      ctx.lineTo(toX(x2), toY(BH + dy2));
    }
    ctx.closePath();
    ctx.fillStyle = "#1e293b";
    ctx.fill();
    ctx.strokeStyle = "#64748b";
    ctx.lineWidth = 1.3;
    ctx.stroke();

    if (st.showRebar) {
      ctx.save();
      ctx.strokeStyle = "rgba(100,116,139,0.4)";
      ctx.lineWidth = 0.8;
      for (var sx = m.x_sup_L; sx <= m.x_sup_R; sx += 150) {
        var ds = interpDef(sx);
        ctx.beginPath();
        ctx.moveTo(toX(sx), toY(50 + ds));
        ctx.lineTo(toX(sx), toY(BH - 50 + ds));
        ctx.stroke();
      }
      ctx.strokeStyle = fr.fs >= 395 ? "#34d399" : "#38bdf8";
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      for (var k = 1; k < nSeg; k++) {
        var xb = (L * k) / nSeg;
        var db = interpDef(xb);
        if (k === 1) ctx.moveTo(toX(xb), toY(50 + db));
        else ctx.lineTo(toX(xb), toY(50 + db));
      }
      ctx.stroke();
      ctx.strokeStyle = "rgba(147,197,253,0.55)";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (var k2 = 1; k2 < nSeg; k2++) {
        var xt = (L * k2) / nSeg;
        var dt = interpDef(xt);
        if (k2 === 1) ctx.moveTo(toX(xt), toY(BH - 50 + dt));
        else ctx.lineTo(toX(xt), toY(BH - 50 + dt));
      }
      ctx.stroke();
      ctx.restore();
    }

    if (st.showDamage && fr.cu && fr.cu.length) {
      var boxSz = Math.max(4, 24 * scale);
      for (var ci = 0; ci < fr.cu.length; ci++) {
        var c = fr.cu[ci];
        var ecVal = c[2] / 10000;
        var cx = toX(c[0]);
        var cy = toY(c[1] + interpDef(c[0]));
        if (ecVal >= 0.0033) {
          ctx.fillStyle = "rgba(239,68,68,0.88)";
          ctx.strokeStyle = "#fecaca";
          ctx.lineWidth = 0.7;
          ctx.fillRect(cx - boxSz * 0.5, cy - boxSz * 0.5, boxSz, boxSz);
          ctx.strokeRect(cx - boxSz * 0.5, cy - boxSz * 0.5, boxSz, boxSz);
        } else {
          ctx.fillStyle = "rgba(245,158,11,0.50)";
          ctx.fillRect(cx - boxSz * 0.45, cy - boxSz * 0.45, boxSz * 0.9, boxSz * 0.9);
        }
      }
    }

    var vmaxW = 0.85;
    if (st.showCracks && fr.cr && fr.cr.length) {
      ctx.lineCap = "round";
      for (var ri = 0; ri < fr.cr.length; ri++) {
        var r = fr.cr[ri];
        var wMm = r[2] / 1000;
        if (wMm < st.minCrackMm) continue;
        var gx = r[0], gy = r[1] + interpDef(r[0]);
        var rad = (r[3] * Math.PI) / 180;
        var halfL = Math.min(24, 9 + 26 * Math.min(1, wMm / vmaxW));
        var dx = halfL * Math.cos(rad), dy = halfL * Math.sin(rad);
        ctx.strokeStyle = crackColor(wMm, vmaxW);
        ctx.lineWidth = 1.0 + 2.5 * Math.min(1, wMm / vmaxW);
        ctx.beginPath();
        ctx.moveTo(toX(gx - dx), toY(gy - dy));
        ctx.lineTo(toX(gx + dx), toY(gy + dy));
        ctx.stroke();
      }
    }

    [m.x_sup_L, m.x_sup_R].forEach(function (xs, idx) {
      var sy = toY(0 + interpDef(xs));
      var sx = toX(xs);
      ctx.fillStyle = "#475569";
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx - 9, sy + 15);
      ctx.lineTo(sx + 9, sy + 15);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      if (idx === 1) {
        ctx.beginPath();
        ctx.moveTo(sx - 11, sy + 18);
        ctx.lineTo(sx + 11, sy + 18);
        ctx.stroke();
      }
    });

    [m.x_load_L, m.x_load_R].forEach(function (xl) {
      var lx = toX(xl);
      var ly = toY(BH + interpDef(xl));
      ctx.strokeStyle = "#fbbf24";
      ctx.fillStyle = "#fbbf24";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(lx, ly - 32);
      ctx.lineTo(lx, ly - 4);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(lx, ly - 2);
      ctx.lineTo(lx - 5, ly - 10);
      ctx.lineTo(lx + 5, ly - 10);
      ctx.closePath();
      ctx.fill();
      ctx.font = "bold 11px system-ui,sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("P/2=" + (fr.P / 2).toFixed(1) + " kN", lx, ly - 36);
    });

    ctx.fillStyle = "#94a3b8";
    ctx.font = "10.5px system-ui,sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("左剪跨段", toX(0.5 * (m.x_sup_L + m.x_load_L)), toY(BH) - 10);
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText("纯弯段", toX(0.5 * (m.x_load_L + m.x_load_R)), toY(BH) - 10);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText("右剪跨段", toX(0.5 * (m.x_load_R + m.x_sup_R)), toY(BH) - 10);

    var cbX = W - 52, cbY = 24, cbW = 11, cbH = Math.max(70, H - 56);
    var grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
    grad.addColorStop(0.0, "#38bdf8");
    grad.addColorStop(0.25, "#fde047");
    grad.addColorStop(0.5, "#fb923c");
    grad.addColorStop(0.75, "#ef4444");
    grad.addColorStop(1.0, "#e879f9");
    ctx.fillStyle = grad;
    ctx.fillRect(cbX, cbY, cbW, cbH);
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 0.8;
    ctx.strokeRect(cbX, cbY, cbW, cbH);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "9.5px system-ui,sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("0.85", cbX + 14, cbY + 6);
    ctx.fillText("0.40", cbX + 14, cbY + cbH * 0.52);
    ctx.fillText("0.02", cbX + 14, cbY + cbH);
    ctx.textAlign = "center";
    ctx.fillText("w(mm)", cbX + 6, cbY - 8);

    ctx.textAlign = "left";
    ctx.font = "10px system-ui,sans-serif";
    ctx.fillStyle = "#ef4444";
    ctx.fillRect(14, H - 18, 9, 9);
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText("混凝土压碎 (εc≤-3.3‰)", 27, H - 10);
    ctx.fillStyle = "#f59e0b";
    ctx.fillRect(156, H - 18, 9, 9);
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText("受压屈服", 169, H - 10);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText("变形放大: " + st.defScale + "×", 230, H - 10);
  }

  var CHART_BOX = { W: 360, H: 210, pL: 44, pR: 16, pT: 16, pB: 30 };

  function renderChartPD() {
    var svg = $("osnl-svg-pd");
    if (!svg || !st.dataset) return;
    var frames = st.dataset.frames;
    var code = st.dataset.code;
    var B = CHART_BOX;
    var maxX = Math.max(1, Math.max.apply(null, frames.map(function (f) { return f.u; })) * 1.06);
    var maxY = Math.max(10, Math.max.apply(null, frames.map(function (f) { return f.P; })) * 1.12);
    var sx = function (v) { return B.pL + (v / maxX) * (B.W - B.pL - B.pR); };
    var sy = function (v) { return B.H - B.pB - (v / maxY) * (B.H - B.pT - B.pB); };

    var allPts = frames.map(function (f) { return sx(f.u).toFixed(1) + "," + sy(f.P).toFixed(1); }).join(" ");
    var curPts = frames.slice(0, st.stepIdx + 1).map(function (f) { return sx(f.u).toFixed(1) + "," + sy(f.P).toFixed(1); }).join(" ");
    var cur = frames[st.stepIdx];
    var cx = sx(cur.u), cy = sy(cur.P);

    if ($("osnl-c1-read")) $("osnl-c1-read").textContent = "Δ=" + cur.u.toFixed(2) + "mm · P=" + cur.P.toFixed(1) + "kN";

    var refs = "";
    if (code) {
      [
        { v: code.Pcr_code_kN, col: "#38bdf8", txt: "Pcr=" + code.Pcr_code_kN.toFixed(0) },
        { v: code.Pu_des_kN,   col: "#c084fc", txt: "Pu,设计=" + code.Pu_des_kN.toFixed(0) },
        { v: code.Puk_kN,      col: "#34d399", txt: "Puk=" + code.Puk_kN.toFixed(0) }
      ].forEach(function (r) {
        var ry = sy(r.v);
        refs += '<line x1="' + B.pL + '" y1="' + ry.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + ry.toFixed(1) + '" stroke="' + r.col + '" stroke-dasharray="4 3" stroke-opacity="0.7" stroke-width="1"/>' +
                '<text x="' + (B.pL + 4) + '" y="' + (ry - 3).toFixed(1) + '" fill="' + r.col + '" font-size="9">' + r.txt + '</text>';
      });
    }

    svg.innerHTML =
      buildAxesSvg(B, maxX, maxY, "挠度 Δ (mm)", "荷载 P (kN)") +
      refs +
      '<polyline fill="none" stroke="#334155" stroke-width="1.8" points="' + allPts + '"/>' +
      '<polyline fill="none" stroke="#38bdf8" stroke-width="2.4" points="' + curPts + '"/>' +
      '<line x1="' + cx.toFixed(1) + '" y1="' + B.pT + '" x2="' + cx.toFixed(1) + '" y2="' + (B.H - B.pB) + '" stroke="#fbbf24" stroke-dasharray="2 2" stroke-opacity="0.6"/>' +
      '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="5" fill="#fbbf24" stroke="#0f172a" stroke-width="1.6"/>';
  }

  function renderChartPW() {
    var svg = $("osnl-svg-pw");
    if (!svg || !st.dataset) return;
    var frames = st.dataset.frames;
    var B = CHART_BOX;
    var maxX = Math.max(10, Math.max.apply(null, frames.map(function (f) { return f.P; })) * 1.08);
    var maxY = Math.max(0.4, Math.max.apply(null, frames.map(function (f) { return f.w; })) * 1.12);
    var sx = function (v) { return B.pL + (v / maxX) * (B.W - B.pL - B.pR); };
    var sy = function (v) { return B.H - B.pB - (v / maxY) * (B.H - B.pT - B.pB); };

    var allPts = frames.map(function (f) { return sx(f.P).toFixed(1) + "," + sy(f.w).toFixed(1); }).join(" ");
    var curPts = frames.slice(0, st.stepIdx + 1).map(function (f) { return sx(f.P).toFixed(1) + "," + sy(f.w).toFixed(1); }).join(" ");
    var cur = frames[st.stepIdx];
    var cx = sx(cur.P), cy = sy(cur.w);

    if ($("osnl-c2-read")) $("osnl-c2-read").textContent = "P=" + cur.P.toFixed(1) + "kN · w=" + cur.w.toFixed(3) + "mm";

    var refs = "";
    [
      { v: 0.20, col: "#38bdf8", txt: "限值 0.20mm" },
      { v: 0.30, col: "#fde047", txt: "限值 0.30mm" }
    ].forEach(function (r) {
      if (r.v <= maxY) {
        var ry = sy(r.v);
        refs += '<line x1="' + B.pL + '" y1="' + ry.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + ry.toFixed(1) + '" stroke="' + r.col + '" stroke-dasharray="4 3" stroke-opacity="0.75" stroke-width="1"/>' +
                '<text x="' + (B.W - B.pR - 4) + '" y="' + (ry - 3).toFixed(1) + '" text-anchor="end" fill="' + r.col + '" font-size="9">' + r.txt + '</text>';
      }
    });

    svg.innerHTML =
      buildAxesSvg(B, maxX, maxY, "总荷载 P (kN)", "裂缝宽 w (mm)", true) +
      refs +
      '<polyline fill="none" stroke="#334155" stroke-width="1.8" points="' + allPts + '"/>' +
      '<polyline fill="none" stroke="#fb923c" stroke-width="2.4" points="' + curPts + '"/>' +
      '<line x1="' + cx.toFixed(1) + '" y1="' + B.pT + '" x2="' + cx.toFixed(1) + '" y2="' + (B.H - B.pB) + '" stroke="#fb923c" stroke-dasharray="2 2" stroke-opacity="0.6"/>' +
      '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="5" fill="#fb923c" stroke="#0f172a" stroke-width="1.6"/>';
  }

  function renderChartSE() {
    var svg = $("osnl-svg-se");
    if (!svg || !st.dataset) return;
    var frames = st.dataset.frames;
    var B = { W: 360, H: 210, pL: 44, pR: 38, pT: 16, pB: 30 };
    var maxX = Math.max(1, Math.max.apply(null, frames.map(function (f) { return f.u; })) * 1.06);
    var maxFs = 460;
    var maxEc = 12.0;
    var sx = function (v) { return B.pL + (v / maxX) * (B.W - B.pL - B.pR); };
    var sy1 = function (v) { return B.H - B.pB - (Math.min(maxFs, v) / maxFs) * (B.H - B.pT - B.pB); };
    var sy2 = function (v) { return B.H - B.pB - (Math.min(maxEc, v) / maxEc) * (B.H - B.pT - B.pB); };

    var allFs = frames.map(function (f) { return sx(f.u).toFixed(1) + "," + sy1(f.fs).toFixed(1); }).join(" ");
    var curFs = frames.slice(0, st.stepIdx + 1).map(function (f) { return sx(f.u).toFixed(1) + "," + sy1(f.fs).toFixed(1); }).join(" ");
    var allEc = frames.map(function (f) { return sx(f.u).toFixed(1) + "," + sy2(f.ec).toFixed(1); }).join(" ");
    var curEc = frames.slice(0, st.stepIdx + 1).map(function (f) { return sx(f.u).toFixed(1) + "," + sy2(f.ec).toFixed(1); }).join(" ");
    var cur = frames[st.stepIdx];
    var cx = sx(cur.u), cy1 = sy1(cur.fs), cy2 = sy2(cur.ec);

    if ($("osnl-c3-read")) $("osnl-c3-read").textContent = "σs=" + cur.fs.toFixed(0) + "MPa · |εc|=" + cur.ec.toFixed(2) + "‰";

    var yFy = sy1(400), yCu = sy2(3.3);
    svg.innerHTML =
      buildAxesSvg(B, maxX, maxFs, "挠度 Δ (mm)", "σs (MPa)") +
      '<line x1="' + (B.W - B.pR) + '" y1="' + B.pT + '" x2="' + (B.W - B.pR) + '" y2="' + (B.H - B.pB) + '" stroke="#475569" stroke-width="1"/>' +
      '<text x="' + (B.W - 4) + '" y="' + (B.pT + 6) + '" text-anchor="end" fill="#f87171" font-size="9">12‰</text>' +
      '<text x="' + (B.W - 4) + '" y="' + (B.H - B.pB) + '" text-anchor="end" fill="#f87171" font-size="9">0‰</text>' +
      '<line x1="' + B.pL + '" y1="' + yFy.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + yFy.toFixed(1) + '" stroke="#38bdf8" stroke-dasharray="4 3" stroke-opacity="0.65"/>' +
      '<text x="' + (B.pL + 4) + '" y="' + (yFy - 3).toFixed(1) + '" fill="#38bdf8" font-size="8.5">fy=400MPa</text>' +
      '<line x1="' + B.pL + '" y1="' + yCu.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + yCu.toFixed(1) + '" stroke="#f87171" stroke-dasharray="3 3" stroke-opacity="0.75"/>' +
      '<text x="' + (B.W - B.pR - 4) + '" y="' + (yCu - 3).toFixed(1) + '" text-anchor="end" fill="#f87171" font-size="8.5">εcu=3.3‰</text>' +
      '<polyline fill="none" stroke="#334155" stroke-width="1.5" points="' + allFs + '"/>' +
      '<polyline fill="none" stroke="#334155" stroke-width="1.5" points="' + allEc + '"/>' +
      '<polyline fill="none" stroke="#38bdf8" stroke-width="2.2" points="' + curFs + '"/>' +
      '<polyline fill="none" stroke="#f87171" stroke-width="2.2" points="' + curEc + '"/>' +
      '<line x1="' + cx.toFixed(1) + '" y1="' + B.pT + '" x2="' + cx.toFixed(1) + '" y2="' + (B.H - B.pB) + '" stroke="#94a3b8" stroke-dasharray="2 2" stroke-opacity="0.6"/>' +
      '<circle cx="' + cx.toFixed(1) + '" cy="' + cy1.toFixed(1) + '" r="4.5" fill="#38bdf8" stroke="#0f172a" stroke-width="1.4"/>' +
      '<circle cx="' + cx.toFixed(1) + '" cy="' + cy2.toFixed(1) + '" r="4.5" fill="#f87171" stroke="#0f172a" stroke-width="1.4"/>';
  }

  function buildAxesSvg(B, maxX, maxY, xLab, yLab, isDecY) {
    var s = '<rect x="' + B.pL + '" y="' + B.pT + '" width="' + (B.W - B.pL - B.pR) + '" height="' + (B.H - B.pT - B.pB) + '" fill="#0f172a" stroke="#1e293b"/>';
    for (var i = 1; i <= 3; i++) {
      var gy = B.H - B.pB - (i / 4) * (B.H - B.pT - B.pB);
      s += '<line x1="' + B.pL + '" y1="' + gy.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + gy.toFixed(1) + '" stroke="#1e293b" stroke-width="0.9"/>';
    }
    s += '<line x1="' + B.pL + '" y1="' + B.pT + '" x2="' + B.pL + '" y2="' + (B.H - B.pB) + '" stroke="#475569"/>' +
         '<line x1="' + B.pL + '" y1="' + (B.H - B.pB) + '" x2="' + (B.W - B.pR) + '" y2="' + (B.H - B.pB) + '" stroke="#475569"/>' +
         '<text x="' + (B.pL - 5) + '" y="' + (B.pT + 6) + '" text-anchor="end" fill="#94a3b8" font-size="9">' + (isDecY ? maxY.toFixed(2) : maxY.toFixed(0)) + '</text>' +
         '<text x="' + (B.pL - 5) + '" y="' + (B.H - B.pB) + '" text-anchor="end" fill="#94a3b8" font-size="9">0</text>' +
         '<text x="' + (B.W - B.pR) + '" y="' + (B.H - B.pB + 12) + '" text-anchor="end" fill="#94a3b8" font-size="9">' + maxX.toFixed(1) + '</text>' +
         '<text x="' + ((B.pL + B.W - B.pR) / 2).toFixed(1) + '" y="' + (B.H - 5) + '" text-anchor="middle" fill="#cbd5e1" font-size="10">' + xLab + '</text>' +
         '<text x="11" y="' + ((B.pT + B.H - B.pB) / 2).toFixed(1) + '" transform="rotate(-90 11 ' + ((B.pT + B.H - B.pB) / 2).toFixed(1) + ')" text-anchor="middle" fill="#cbd5e1" font-size="10">' + yLab + '</text>';
    return s;
  }

  function bindSvgScrub(svgId, xKey) {
    var svg = $(svgId);
    if (!svg) return;
    function pickFromEvent(ev) {
      if (!st.dataset || !st.dataset.frames.length) return;
      var rect = svg.getBoundingClientRect();
      var relX = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 360;
      var B = svgId === "osnl-svg-se" ? { pL: 44, pR: 38, W: 360 } : CHART_BOX;
      var frac = Math.max(0, Math.min(1, (relX - B.pL) / (B.W - B.pL - B.pR)));
      var frames = st.dataset.frames;
      var maxX = Math.max(1, Math.max.apply(null, frames.map(function (f) { return f[xKey]; })) * 1.06);
      var targetX = frac * maxX;
      var bestI = 0, bestD = Infinity;
      for (var i = 0; i < frames.length; i++) {
        var d = Math.abs(frames[i][xKey] - targetX);
        if (d < bestD) { bestD = d; bestI = i; }
      }
      stopPlay();
      setStep(bestI);
    }
    svg.addEventListener("pointerdown", function (ev) {
      st.draggingChart = true;
      svg.setPointerCapture && svg.setPointerCapture(ev.pointerId);
      pickFromEvent(ev);
    });
    svg.addEventListener("pointermove", function (ev) {
      if (st.draggingChart) pickFromEvent(ev);
    });
    svg.addEventListener("pointerup", function () { st.draggingChart = false; });
    svg.addEventListener("pointercancel", function () { st.draggingChart = false; });
  }

  function hookRibbonButton() {
    var btn = $("btn-osnl-post");
    if (btn && !btn.dataset.nlTabHooked) {
      btn.dataset.nlTabHooked = "1";
      btn.onclick = function () {
        activateNlTab(true);
      };
    }
  }

  function init() {
    injectStyles();
    mountResultSubTab();
    hookRibbonButton();
    setTimeout(hookRibbonButton, 600);
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }

  global.FrameOpenSeesNLResultsTab = {
    version: "1.0.0",
    open: function () { activateNlTab(true); },
    closeBoard: closeLinkedBoard,
    setStep: setStep,
    togglePlay: togglePlay,
    refresh: refreshCaseList
  };
})(typeof window !== "undefined" ? window : globalThis);
