/* FrameLab 通用非线性结果分页 + 多图联动动画工作台 (opensees_nl_results_tab.js v2.0.0)
 * 架构原则：100% Schema 驱动（framelab.nl_results.v2），零模型硬编码
 *   - 同一套 UI 同时支持：2D 裂缝/损伤演化（view_mode="2d_crack"）、3D 壳单元屈曲/屈服（view_mode="3d_shell"）及任意自定义非线性 JSON
 *   - KPI 指标卡、规范对照框、阶段徽章、3 张可拖拽联动 SVG 曲线全部由数据集描述字段动态驱动
 *   - 严格遵循 app.css 的工业级双主题配色体系（Dark Graphite 暗色 / body.light 亮色），实时监听主题切换自动重绘
 *   - 向下 100% 兼容旧版 v1 数据集（demo_rc_beam_nl.json）与后端 /api/db/result/nl/* 接口
 */
(function (global) {
  "use strict";

  var BUILTIN_CASES = [
    {
      id: "DEMO_STEEL_COL_BUCKLING",
      name: "示例：H型钢柱三维壳压屈（OpenSees）",
      url: "data/demo_steel_col_buckling.json",
      isDemo: true
    },
    {
      id: "DEMO_RC_BEAM_C30",
      name: "示例：C30 适筋梁全过程开裂（OpenSees）",
      url: "data/demo_rc_beam_nl.json",
      isDemo: true
    }
  ];

  var st = {
    cases: [],
    activeCaseId: BUILTIN_CASES[0].id,
    dataset: null,
    localDatasets: {},
    stepIdx: 0,
    playing: false,
    playTimer: null,
    speed: 1.0,
    loop: true,
    boardOpen: false,
    showCracks: true,
    showDamage: true,
    showRebar: true,
    minCrackMm: 0.02,
    showMeshEdges: true,
    showMidZoom: true,
    showRefAxis: true,
    camAzim: -38,
    camElev: 18,
    defScale: 3.5,
    draggingChart: false,
    dragging3D: false,
    dragStartX: 0,
    dragStartY: 0,
    dragStartAzim: -38,
    dragStartElev: 18
  };

  function $(id) { return document.getElementById(id); }

  function isLightTheme() {
    return typeof document !== "undefined" && document.body && document.body.classList.contains("light");
  }

  function getThemePalette() {
    if (isLightTheme()) {
      return {
        light: true,
        canvasBg: "#ffffff",
        plotBg: "#ffffff",
        plotBd: "#d4d9e2",
        insetBg: "#f8fafc",
        grid: "#e5e9f0",
        axis: "#94a3b8",
        tx1: "#1a202c",
        tx2: "#4b5563",
        tx3: "#717c8e",
        beamFill: "#eef1f5",
        beamStroke: "#64748b",
        beamDash: "#c2c9d5",
        zoneLine: "#d4d9e2",
        stirrup: "rgba(100,116,139,0.34)",
        rebarElastic: "#2563eb",
        rebarYield: "#0d9488",
        rebarTop: "rgba(37,99,235,0.45)",
        supportFill: "#cbd5e1",
        supportStroke: "#475569",
        loadArrow: "#b45309",
        crushFill: "rgba(197,48,48,0.86)",
        crushStroke: "#7f1d1d",
        yieldFill: "rgba(217,119,6,0.45)",
        meshEdge: "rgba(30,41,59,0.32)",
        ghostCurve: "#cbd5e1",
        curvePD: "#2563eb",
        curvePW: "#d97706",
        curveFs: "#2563eb",
        curveEc: "#c53030",
        refPrimary: "#2563eb",
        refSecondary: "#64748b",
        refOk: "#0d9488",
        refWarn: "#d97706",
        refDanger: "#c53030",
        cursorLine: "#64748b",
        dotStroke: "#ffffff",
        cbStops: [
          [37, 99, 235],
          [13, 148, 136],
          [217, 119, 6],
          [220, 38, 38],
          [127, 29, 29]
        ]
      };
    }
    return {
      light: false,
      canvasBg: "#121418",
      plotBg: "#121418",
      plotBd: "#2a2f3a",
      insetBg: "#171a21",
      grid: "#1f232b",
      axis: "#4a5264",
      tx1: "#e4e7ee",
      tx2: "#9ba3b4",
      tx3: "#6e7788",
      beamFill: "#1f232b",
      beamStroke: "#6e7788",
      beamDash: "#383e4c",
      zoneLine: "#2a2f3a",
      stirrup: "rgba(155,163,180,0.26)",
      rebarElastic: "#60a5fa",
      rebarYield: "#34d399",
      rebarTop: "rgba(125,180,255,0.45)",
      supportFill: "#383e4c",
      supportStroke: "#9ba3b4",
      loadArrow: "#f4cf86",
      crushFill: "rgba(223,107,115,0.88)",
      crushStroke: "#fecaca",
      yieldFill: "rgba(217,154,43,0.48)",
      meshEdge: "rgba(15,18,24,0.55)",
      ghostCurve: "#2a2f3a",
      curvePD: "#3b82f6",
      curvePW: "#d99a2b",
      curveFs: "#7db4ff",
      curveEc: "#df6b73",
      refPrimary: "#7db4ff",
      refSecondary: "#9ba3b4",
      refOk: "#34d399",
      refWarn: "#f4cf86",
      refDanger: "#df6b73",
      cursorLine: "#9ba3b4",
      dotStroke: "#121418",
      cbStops: [
        [59, 130, 246],
        [20, 184, 166],
        [234, 179, 8],
        [239, 68, 68],
        [153, 27, 27]
      ]
    };
  }

  function injectStyles() {
    if ($("osnl-rtab-style")) return;
    var s = document.createElement("style");
    s.id = "osnl-rtab-style";
    s.textContent = [
      "#host-res-nl { font-size:12px; color:var(--tx-1); }",
      ".osnl-kpi-grid { display:grid; grid-template-columns:1fr 1fr; gap:5px; margin:6px 0; }",
      ".osnl-kpi { background:var(--bg-input); border:1px solid var(--bd-hair); border-radius:4px; padding:5px 7px; }",
      ".osnl-kpi .k { font-size:10.5px; color:var(--tx-3); display:block; line-height:1.25; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }",
      ".osnl-kpi .v { font-size:12.5px; font-weight:700; color:var(--tx-1); font-variant-numeric:tabular-nums; }",
      ".osnl-kpi .v.accent { color:var(--accent-tx); }",
      ".osnl-kpi .v.warn { color:var(--warn-tx); }",
      ".osnl-kpi .v.danger { color:var(--danger-tx); }",
      ".osnl-kpi .v.ok { color:var(--ok-dot); }",
      ".osnl-stage-pill { display:inline-block; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600; margin:6px 0 2px; border:1px solid var(--bd-hair); background:var(--bg-surface); color:var(--tx-2); }",
      ".osnl-stage-pill.st-accent { background:var(--accent-bg); border-color:var(--accent-bd); color:var(--accent-tx); }",
      ".osnl-stage-pill.st-warn { background:var(--warn-bg); border-color:var(--warn-bd); color:var(--warn-tx); }",
      ".osnl-stage-pill.st-danger { background:var(--danger-bg); border-color:var(--danger-bd); color:var(--danger-tx); }",
      ".osnl-play-bar { display:flex; align-items:center; gap:4px; margin:4px 0 6px; flex-wrap:wrap; }",
      ".osnl-pbtn { background:var(--bg-btn); color:var(--tx-1); border:1px solid var(--bd-ctrl); border-radius:4px; padding:4px 8px; font-size:11.5px; cursor:pointer; transition:background .12s,border-color .12s; }",
      ".osnl-pbtn:hover { background:var(--bg-btn-hover); border-color:var(--bd-strong); }",
      ".osnl-pbtn.primary { background:var(--accent-solid); border-color:var(--accent-solid); color:#ffffff; font-weight:600; }",
      ".osnl-pbtn.primary:hover { background:var(--accent-solid-h); border-color:var(--accent-solid-h); }",
      ".osnl-ctrl-row { display:flex; align-items:center; justify-content:space-between; gap:6px; margin:5px 0; }",
      ".osnl-ctrl-row label { font-size:11.5px; color:var(--tx-2); }",
      ".osnl-ctrl-row select, .osnl-ctrl-row input[type=number] { background:var(--bg-input); color:var(--tx-1); border:1px solid var(--bd-ctrl); border-radius:4px; padding:3px 6px; font-size:11.5px; }",
      ".osnl-code-box { font-size:11px; color:var(--tx-2); line-height:1.55; margin-top:6px; padding:6px 8px; background:var(--bg-surface); border:1px solid var(--bd-hair); border-radius:4px; }",
      ".osnl-code-box b { color:var(--tx-1); }",
      ".osnl-mode-tag { display:inline-block; padding:1px 6px; border-radius:3px; font-size:10px; font-weight:600; background:var(--bg-surface); border:1px solid var(--bd-ctrl); color:var(--tx-2); }",
      "#osnl-linked-board { position:fixed; top:86px; left:284px; right:12px; bottom:28px; z-index:2400; background:var(--bg-panel); border:1px solid var(--bd-ctrl); border-radius:6px; box-shadow:0 12px 32px rgba(0,0,0,.22); display:none; flex-direction:column; overflow:hidden; font-family:'Segoe UI','Microsoft YaHei',system-ui,sans-serif; color:var(--tx-1); }",
      "#osnl-linked-board.open { display:flex; }",
      "#osnl-linked-board.fullscreen { top:8px; left:8px; right:8px; bottom:8px; z-index:2800; }",
      ".osnl-bd-head { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:7px 12px; background:var(--bg-bar); border-bottom:1px solid var(--bd-hair); flex-shrink:0; flex-wrap:wrap; }",
      ".osnl-bd-title { font-size:12.5px; font-weight:700; color:var(--tx-1); display:flex; align-items:center; gap:8px; min-width:0; }",
      ".osnl-bd-tools { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }",
      ".osnl-bd-hint { font-size:11px; color:var(--tx-3); }",
      ".osnl-bd-body { flex:1; min-height:0; display:grid; grid-template-rows:minmax(240px, 1.24fr) minmax(200px, 1fr); gap:8px; padding:8px; overflow:hidden; background:var(--bg-app); }",
      ".osnl-bd-top { background:var(--bg-panel); border:1px solid var(--bd-hair); border-radius:5px; position:relative; display:flex; flex-direction:column; min-height:0; overflow:hidden; }",
      ".osnl-bd-top-hdr { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 10px; border-bottom:1px solid var(--bd-hair); font-size:11.5px; font-weight:600; color:var(--tx-head); background:var(--bg-sec-head); flex-shrink:0; }",
      ".osnl-bd-metrics { font-weight:600; font-size:11px; color:var(--accent-tx); font-variant-numeric:tabular-nums; white-space:nowrap; }",
      ".osnl-bd-canvas-wrap { flex:1; min-height:0; position:relative; }",
      "#osnl-crack-canvas { width:100%; height:100%; display:block; }",
      ".osnl-bd-charts { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; min-height:0; }",
      ".osnl-chart-card { background:var(--bg-panel); border:1px solid var(--bd-hair); border-radius:5px; display:flex; flex-direction:column; min-height:0; overflow:hidden; }",
      ".osnl-chart-hdr { padding:5px 9px; border-bottom:1px solid var(--bd-hair); font-size:11.5px; font-weight:600; color:var(--tx-head); display:flex; justify-content:space-between; align-items:center; gap:6px; background:var(--bg-sec-head); flex-shrink:0; }",
      ".osnl-chart-hdr span.sub { font-weight:500; font-size:10.5px; color:var(--tx-2); font-variant-numeric:tabular-nums; white-space:nowrap; }",
      ".osnl-chart-svg { flex:1; width:100%; height:100%; display:block; cursor:crosshair; user-select:none; background:var(--bg-input); }",
      ".osnl-bd-foot { display:flex; align-items:center; gap:8px; padding:6px 12px; background:var(--bg-bar); border-top:1px solid var(--bd-hair); flex-shrink:0; }",
      ".osnl-bd-foot input[type=range], #osnl-side-slider, #osnl-def-scale { accent-color:var(--accent); cursor:pointer; }",
      ".osnl-bd-foot input[type=range] { flex:1; }",
      ".osnl-bd-foot .step-txt { font-size:11.5px; color:var(--tx-1); min-width:170px; text-align:right; font-variant-numeric:tabular-nums; font-weight:600; }",
      "@media (max-width:1100px) { #osnl-linked-board { left:10px; } .osnl-bd-charts { grid-template-columns:1fr; overflow-y:auto; } }"
    ].join("\n");
    document.head.appendChild(s);
  }

  function sampleColorRGB(val, vmin, vmax, stops, shade) {
    var t = Math.max(0, Math.min(1, (val - vmin) / Math.max(1e-6, vmax - vmin)));
    var pos = t * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(pos));
    var f = pos - i;
    var sh = shade == null ? 1.0 : shade;
    var r = Math.min(255, Math.max(0, Math.round((stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f) * sh)));
    var g = Math.min(255, Math.max(0, Math.round((stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f) * sh)));
    var b = Math.min(255, Math.max(0, Math.round((stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f) * sh)));
    return "rgb(" + r + "," + g + "," + b + ")";
  }

  function expandLegacyCracks(ds) {
    if (!ds || !Array.isArray(ds.gps) || !Array.isArray(ds.frames)) return ds;
    var active = {};
    for (var i = 0; i < ds.frames.length; i++) {
      var fr = ds.frames[i];
      if (Array.isArray(fr.dc)) {
        for (var j = 0; j < fr.dc.length; j++) {
          var pair = fr.dc[j];
          active[pair[0]] = pair[1];
        }
        var cr = [];
        var keys = Object.keys(active);
        for (var k = 0; k < keys.length; k++) {
          var gid = Number(keys[k]);
          var gp = ds.gps[gid];
          if (gp) cr.push([gp[0], gp[1], active[gid], gp[2]]);
        }
        fr.cr = cr;
      }
    }
    return ds;
  }

  function legacyRcStage(fr, code, lastStep) {
    if (!fr || fr.s === 0 || fr.P <= 0.1) return { label: "0 初始未加载", cls: "" };
    if (fr.nc === 0 && fr.w < 0.015) return { label: "I 弹性未裂阶段", cls: "st-accent" };
    if (fr.ec >= 3.3 && fr.fs >= 395) {
      if (fr.s >= lastStep - 3) return { label: "IV 混凝土压碎下降段", cls: "st-danger" };
      return { label: "III 纵筋屈服 / 峰值极限", cls: "st-warn" };
    }
    if (fr.fs >= 395) return { label: "III 受拉纵筋屈服强化", cls: "st-warn" };
    if (code && fr.P >= code.Pu_des_kN * 0.96) return { label: "II 达规范设计承载力", cls: "st-accent" };
    if (fr.w <= 0.12) return { label: "II 初裂与应力重分布", cls: "st-accent" };
    return { label: "II 带裂缝工作阶段", cls: "st-warn" };
  }

  function expandShell3DFrames(ds) {
    if (!ds || ds.view_mode !== "3d_shell" || !Array.isArray(ds.frames)) return ds;
    var frames = ds.frames;
    var kfIdx = [];
    for (var i = 0; i < frames.length; i++) {
      var fr = frames[i];
      if (!fr.disp && Array.isArray(fr.disp10)) {
        var arr = [], d10 = fr.disp10;
        for (var j = 0; j < d10.length; j += 3) {
          arr.push([d10[j] * 0.1, d10[j + 1] * 0.1, d10[j + 2] * 0.1]);
        }
        fr.disp = arr;
      }
      if (Array.isArray(fr.disp) && Array.isArray(fr.field)) kfIdx.push(i);
    }
    if (kfIdx.length >= 2) {
      for (var k = 0; k < kfIdx.length - 1; k++) {
        var a = kfIdx[k], b = kfIdx[k + 1];
        var fa = frames[a], fb = frames[b];
        for (var m = a + 1; m < b; m++) {
          var t = (m - a) / (b - a);
          var dispM = new Array(fa.disp.length);
          for (var ni = 0; ni < fa.disp.length; ni++) {
            dispM[ni] = [
              fa.disp[ni][0] + (fb.disp[ni][0] - fa.disp[ni][0]) * t,
              fa.disp[ni][1] + (fb.disp[ni][1] - fa.disp[ni][1]) * t,
              fa.disp[ni][2] + (fb.disp[ni][2] - fa.disp[ni][2]) * t
            ];
          }
          var fldM = new Array(fa.field.length);
          for (var ei = 0; ei < fa.field.length; ei++) {
            fldM[ei] = fa.field[ei] + (fb.field[ei] - fa.field[ei]) * t;
          }
          frames[m].disp = dispM;
          frames[m].field = fldM;
        }
      }
    }
    return ds;
  }

  function normalizeDataset(raw) {
    if (!raw) return null;
    if (raw.schema === "framelab.nl_results.v2") {
      return expandShell3DFrames(raw);
    }
    expandLegacyCracks(raw);
    var frames = Array.isArray(raw.frames) ? raw.frames : [];
    var lastStep = frames.length ? frames[frames.length - 1].s : 0;
    var code = raw.code || null;

    var normFrames = frames.map(function (fr) {
      var stg = legacyRcStage(fr, code, lastStep);
      return {
        s: fr.s,
        stage: stg.label,
        stage_cls: stg.cls,
        values: {
          P: Number(fr.P || 0),
          u: Number(fr.u || 0),
          w: Number(fr.w || 0),
          nc: Number(fr.nc || 0),
          fs: Number(fr.fs || 0),
          ec: Number(fr.ec || 0)
        },
        sof: fr.sof || [],
        cr: fr.cr || [],
        cu: fr.cu || [],
        _lazyBackend: !!fr._lazyBackend,
        _loaded: !!fr._loaded
      };
    });

    var codeSummary = null;
    if (code) {
      codeSummary = {
        title: "GB 50010-2010 规范基准",
        lines: [
          "P_cr = " + Number(code.Pcr_code_kN || 0).toFixed(1) + " kN · P_u,设计 = " + Number(code.Pu_des_kN || 0).toFixed(1) + " kN",
          "P_u,k = " + Number(code.Puk_kN || 0).toFixed(1) + " kN · 限值 w_lim = " + Number(code.wlim_1_mm || 0.3).toFixed(2) + " mm"
        ],
        ratio: { label: "当前 P / P_u,设计", key: "P", ref: Number(code.Pu_des_kN || 1) },
        limit_check: {
          key: "w",
          threshold: Number(code.wlim_1_mm || 0.3),
          ok_text: "✓ 满足一级环境裂缝限值 (≤0.30 mm)",
          fail_text: "⚠ 超出一级环境裂缝限值 (>0.30 mm)"
        }
      };
    }

    var pdRefs = [];
    if (code) {
      pdRefs = [
        { v: code.Pcr_code_kN, color: "refSecondary", label: "Pcr=" + Number(code.Pcr_code_kN).toFixed(0), align: "left" },
        { v: code.Pu_des_kN,   color: "refWarn",      label: "Pu,设计=" + Number(code.Pu_des_kN).toFixed(0), align: "left" },
        { v: code.Puk_kN,      color: "refOk",        label: "Puk=" + Number(code.Puk_kN).toFixed(0), align: "left" }
      ];
    }

    return {
      schema: "framelab.nl_results.v2",
      id: raw.id || "LEGACY_RC_CASE",
      name: raw.name || "C30 适筋梁全过程开裂（OpenSees）",
      subtitle: "2D 混凝土损伤塑性 + 高斯点主应变裂缝追踪",
      view_mode: "2d_crack",
      canvas_title: "裂缝开展与混凝土压屈/压碎损伤动态视图（高斯点主应变法）",
      default_def_scale: 10,
      def_scale_range: [1, 30, 1],
      default_step_idx: Math.min(17, Math.max(0, normFrames.length - 1)),
      meta: raw.meta || { L_tot: 3900, L_clear: 3600, L_over: 150, h: 500, b: 250, x_sup_L: 150, x_sup_R: 3750, x_load_L: 1350, x_load_R: 2550 },
      kpis: [
        { key: "P",  label: "总荷载 P",         unit: "kN",  digits: 1, tone: "accent" },
        { key: "u",  label: "跨中挠度 Δ",       unit: "mm",  digits: 2 },
        { key: "w",  label: "最大裂缝宽 w_max", unit: "mm",  digits: 3, warn_at: 0.20, danger_at: 0.30 },
        { key: "nc", label: "开裂积分点数",     unit: "",    digits: 0 },
        { key: "fs", label: "纵筋最大应力 σs",  unit: "MPa", digits: 1, warn_at: 395 },
        { key: "ec", label: "受压最大应变 |εc|", unit: "‰",   digits: 2, warn_at: 2.0, danger_at: 3.3 }
      ],
      header_metrics: [
        { key: "P",  prefix: "P=",   unit: "kN",  digits: 1 },
        { key: "u",  prefix: "Δ=",   unit: "mm",  digits: 2 },
        { key: "w",  prefix: "w=",   unit: "mm",  digits: 3 },
        { key: "fs", prefix: "σs=",  unit: "MPa", digits: 0 },
        { key: "ec", prefix: "|εc|=", unit: "‰",  digits: 2 }
      ],
      code_summary: codeSummary,
      charts: [
        {
          title: "荷载-位移曲线 (P - Δ)",
          x_key: "u", x_label: "挠度 Δ (mm)", x_digits: 2,
          y_key: "P", y_label: "荷载 P (kN)", y_digits: 1,
          color: "curvePD",
          ref_lines: pdRefs
        },
        {
          title: "荷载-裂缝宽度曲线 (P - w_max)",
          x_key: "P", x_label: "总荷载 P (kN)", x_digits: 1,
          y_key: "w", y_label: "裂缝宽 w (mm)", y_digits: 3, y_is_dec: true,
          color: "curvePW",
          ref_lines: [
            { v: 0.20, color: "refPrimary", label: "限值 0.20mm", align: "right" },
            { v: 0.30, color: "refDanger",  label: "限值 0.30mm", align: "right" }
          ]
        },
        {
          title: "纵筋应力 σs & 受压损伤应变 |εc|",
          x_key: "u",   x_label: "挠度 Δ (mm)", x_digits: 2,
          y_key: "fs",  y_label: "σs (MPa)",    y_digits: 0, y_max: 460,
          y2_key: "ec", y2_label: "|εc| (‰)",   y2_digits: 2, y2_max: 12.0, y2_unit: "‰",
          color: "curveFs", color2: "curveEc",
          ref_lines: [
            { v: 400, axis: 1, color: "curveFs", label: "fy=400MPa",  align: "left" },
            { v: 3.3, axis: 2, color: "curveEc", label: "εcu=3.3‰",   align: "right" }
          ]
        }
      ],
      frames: normFrames
    };
  }

  async function refreshCaseList() {
    var list = BUILTIN_CASES.map(function (c) {
      return { id: c.id, name: c.name, url: c.url, isDemo: true };
    });
    Object.keys(st.localDatasets).forEach(function (k) {
      var ds = st.localDatasets[k];
      list.unshift({ id: k, name: "本地：" + (ds.name || k), isLocal: true });
    });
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
    var sel = $("osnl-tab-case");
    if (sel && sel.value !== caseId) sel.value = caseId;

    var raw = null;
    if (st.localDatasets[caseId]) {
      raw = st.localDatasets[caseId];
    } else {
      var builtin = BUILTIN_CASES.find(function (c) { return c.id === caseId; });
      if (builtin) {
        try {
          var r = await fetch(builtin.url);
          if (r.ok) raw = await r.json();
        } catch (e) {}
      }
    }

    if (!raw) {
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
              sof: [], cr: [], cu: [], _lazyBackend: true
            };
          });
          raw = {
            id: caseId,
            name: caseId,
            meta: { L_tot: 3900, L_clear: 3600, L_over: 150, h: 500, b: 250, x_sup_L: 150, x_sup_R: 3750, x_load_L: 1350, x_load_R: 2550 },
            code: null,
            frames: frames.length ? frames : [{ s: 0, u: 0, P: 0, fs: 0, ec: 0, w: 0, nc: 0, sof: [], cr: [], cu: [] }]
          };
        }
      } catch (e) {}
    }

    if (!raw) return;
    st.dataset = normalizeDataset(raw);
    applyDatasetDefaults();
    rebuildDynamicPanels();
    syncAllViews();
  }

  function applyDatasetDefaults() {
    var ds = st.dataset;
    if (!ds) return;
    var rng = ds.def_scale_range || [1, 20, 1];
    st.defScale = ds.default_def_scale != null ? ds.default_def_scale : rng[0];
    var scaleInp = $("osnl-def-scale");
    if (scaleInp) {
      scaleInp.min = String(rng[0]);
      scaleInp.max = String(rng[1]);
      scaleInp.step = String(rng[2] || 1);
      scaleInp.value = String(st.defScale);
    }
    if ($("osnl-def-val")) $("osnl-def-val").textContent = st.defScale + "×";
    var defIdx = ds.default_step_idx != null ? ds.default_step_idx : Math.min(8, ds.frames.length - 1);
    st.stepIdx = Math.max(0, Math.min(ds.frames.length - 1, defIdx));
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
          fr.values.nc = fr.cr.length;
        }
        syncAllViews();
      }
    } catch (e) {}
  }

  function handleJsonImport(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(String(reader.result || "{}"));
        var id = parsed.id || ("LOCAL_" + Date.now());
        parsed.id = id;
        if (!parsed.name) parsed.name = file.name.replace(/\.json$/i, "");
        st.localDatasets[id] = parsed;
        st.activeCaseId = id;
        refreshCaseList();
      } catch (err) {
        alert("JSON 解析失败：" + err.message);
      }
    };
    reader.readAsText(file);
  }

  function mountResultSubTab() {
    var tabBar = $("resultSubTabs");
    var pane = $("pane-result");
    if (!tabBar || !pane) return;

    if (!tabBar.querySelector('button[data-rsubtab="nl"]')) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-rsubtab", "nl");
      btn.textContent = "非线性结果";
      btn.title = "OpenSees 通用非线性全过程动画（裂缝 / 屈曲 / 屈服与多图联动）";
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
        '  <div class="sec-head"><span class="sec-ttl">通用非线性工况与多图联动</span></div>',
        '  <div class="sec-body">',
        '    <div class="osnl-ctrl-row">',
        '      <label>工况</label>',
        '      <select id="osnl-tab-case" style="flex:1;max-width:190px"></select>',
        '    </div>',
        '    <div style="display:flex;gap:5px;margin-top:6px">',
        '      <button type="button" class="osnl-pbtn primary" id="osnl-btn-board" style="flex:1">打开多图联动看板</button>',
        '      <button type="button" class="osnl-pbtn" id="osnl-btn-import" title="导入通用非线性结果 JSON">导入</button>',
        '      <button type="button" class="osnl-pbtn" id="osnl-btn-refresh" title="刷新工况列表">↻</button>',
        '      <input type="file" id="osnl-file-input" accept=".json" style="display:none" />',
        '    </div>',
        '    <div id="osnl-stage-badge" class="osnl-stage-pill">加载中…</div>',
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
        '    <input type="range" id="osnl-side-slider" min="0" max="20" value="0" style="width:100%" />',
        '    <div class="osnl-ctrl-row">',
        '      <span id="osnl-side-step" style="font-size:11px;color:var(--tx-2);font-variant-numeric:tabular-nums">Step 0 / 0</span>',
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
        '    <div id="osnl-kpi-grid" class="osnl-kpi-grid"></div>',
        '    <div id="osnl-code-box" class="osnl-code-box"></div>',
        '  </div>',
        '</div>',
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl" id="osnl-opt-title">视图显示选项</span></div>',
        '  <div class="sec-body">',
        '    <div id="osnl-mode-opts-2d" style="display:none">',
        '      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:6px">',
        '        <label class="chk"><input type="checkbox" id="osnl-chk-cracks" checked /> 显示裂缝</label>',
        '        <label class="chk"><input type="checkbox" id="osnl-chk-damage" checked /> 压碎损伤</label>',
        '        <label class="chk"><input type="checkbox" id="osnl-chk-rebar" checked /> 钢筋骨架</label>',
        '      </div>',
        '      <div class="osnl-ctrl-row">',
        '        <label>最小裂缝过滤 (mm)</label>',
        '        <input type="number" id="osnl-min-w" value="0.02" step="0.02" min="0" max="1" style="width:68px" />',
        '      </div>',
        '    </div>',
        '    <div id="osnl-mode-opts-3d" style="display:none">',
        '      <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:6px">',
        '        <label class="chk"><input type="checkbox" id="osnl-chk-edges" checked /> 壳网格线</label>',
        '        <label class="chk"><input type="checkbox" id="osnl-chk-zoom" checked /> 中段放大</label>',
        '        <label class="chk"><input type="checkbox" id="osnl-chk-refaxis" checked /> 初始轴线</label>',
        '        <button type="button" class="osnl-pbtn" id="osnl-btn-reset-cam" style="padding:2px 6px;font-size:11px">重置视角</button>',
        '      </div>',
        '    </div>',
        '    <div class="osnl-ctrl-row">',
        '      <label>变形放大 <b id="osnl-def-val" style="color:var(--tx-1)">3.5×</b></label>',
        '      <input type="range" id="osnl-def-scale" min="1" max="10" step="0.5" value="3.5" style="width:120px" />',
        '    </div>',
        '  </div>',
        '</div>'
      ].join("\n");
      pane.appendChild(host);
      bindSidebarEvents();
    }
  }

  function rebuildDynamicPanels() {
    var ds = st.dataset;
    if (!ds) return;
    var grid = $("osnl-kpi-grid");
    if (grid) {
      grid.innerHTML = (ds.kpis || []).map(function (k, idx) {
        return '<div class="osnl-kpi"><span class="k">' + k.label + '</span><span class="v" id="osnl-kv-' + idx + '">—</span></div>';
      }).join("");
    }
    var is3D = ds.view_mode === "3d_shell";
    if ($("osnl-mode-opts-2d")) $("osnl-mode-opts-2d").style.display = is3D ? "none" : "block";
    if ($("osnl-mode-opts-3d")) $("osnl-mode-opts-3d").style.display = is3D ? "block" : "none";
    if ($("osnl-opt-title")) $("osnl-opt-title").textContent = is3D ? "3D 壳体屈曲显示选项" : "2D 裂缝 / 损伤显示过滤";

    if ($("osnl-bd-mode-tag")) {
      $("osnl-bd-mode-tag").textContent = is3D ? "3D 壳体压屈" : "2D 裂缝损伤";
    }
    if ($("osnl-bd-case-name")) {
      $("osnl-bd-case-name").textContent = ds.name || "非线性多步全过程联动工作台";
    }
    if ($("osnl-canvas-title")) {
      $("osnl-canvas-title").textContent = ds.canvas_title || "非线性变形与场量演化视图";
    }
    (ds.charts || []).forEach(function (ch, idx) {
      var tEl = $("osnl-c" + idx + "-title");
      if (tEl) tEl.textContent = ch.title || ("曲线 " + (idx + 1));
    });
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
    $("osnl-btn-import").onclick = function () { $("osnl-file-input").click(); };
    $("osnl-file-input").onchange = function () {
      if (this.files && this.files[0]) handleJsonImport(this.files[0]);
      this.value = "";
    };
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
    $("osnl-min-w").onchange = function () { st.minCrackMm = Math.max(0, Number(this.value) || 0); syncAllViews(); };
    $("osnl-chk-edges").onchange = function () { st.showMeshEdges = this.checked; syncAllViews(); };
    $("osnl-chk-zoom").onchange = function () { st.showMidZoom = this.checked; syncAllViews(); };
    $("osnl-chk-refaxis").onchange = function () { st.showRefAxis = this.checked; syncAllViews(); };
    $("osnl-btn-reset-cam").onclick = function () { st.camAzim = -38; st.camElev = 18; renderViewportCanvas(); };
    $("osnl-def-scale").oninput = function () {
      st.defScale = Number(this.value) || 1;
      $("osnl-def-val").textContent = st.defScale + "×";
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
      '    <span id="osnl-bd-mode-tag" class="osnl-mode-tag">通用非线性</span>',
      '    <span id="osnl-bd-case-name">非线性多步全过程联动工作台</span>',
      '    <span id="osnl-bd-stage" class="osnl-stage-pill" style="margin:0">—</span>',
      '  </div>',
      '  <div class="osnl-bd-tools">',
      '    <span class="osnl-bd-hint">点击或拖动下方任意曲线可反向联动定位步数</span>',
      '    <button type="button" class="osnl-pbtn" id="osnl-bd-fs" title="全屏/还原">全屏</button>',
      '    <button type="button" class="osnl-pbtn" id="osnl-bd-close" title="收起看板回到主视口">收起</button>',
      '  </div>',
      '</div>',
      '<div class="osnl-bd-body">',
      '  <div class="osnl-bd-top">',
      '    <div class="osnl-bd-top-hdr">',
      '      <span id="osnl-canvas-title">非线性场量与变形演化动态视图</span>',
      '      <span id="osnl-canvas-metrics" class="osnl-bd-metrics"></span>',
      '    </div>',
      '    <div class="osnl-bd-canvas-wrap"><canvas id="osnl-crack-canvas"></canvas></div>',
      '  </div>',
      '  <div class="osnl-bd-charts">',
      '    <div class="osnl-chart-card">',
      '      <div class="osnl-chart-hdr"><span id="osnl-c0-title">曲线 1</span><span class="sub" id="osnl-c0-read"></span></div>',
      '      <svg id="osnl-svg-c0" class="osnl-chart-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg>',
      '    </div>',
      '    <div class="osnl-chart-card">',
      '      <div class="osnl-chart-hdr"><span id="osnl-c1-title">曲线 2</span><span class="sub" id="osnl-c1-read"></span></div>',
      '      <svg id="osnl-svg-c1" class="osnl-chart-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg>',
      '    </div>',
      '    <div class="osnl-chart-card">',
      '      <div class="osnl-chart-hdr"><span id="osnl-c2-title">曲线 3</span><span class="sub" id="osnl-c2-read"></span></div>',
      '      <svg id="osnl-svg-c2" class="osnl-chart-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg>',
      '    </div>',
      '  </div>',
      '</div>',
      '<div class="osnl-bd-foot">',
      '  <button type="button" class="osnl-pbtn" id="osnl-bd-prev">◀</button>',
      '  <button type="button" class="osnl-pbtn primary" id="osnl-bd-play" style="min-width:74px">▶ 播放</button>',
      '  <button type="button" class="osnl-pbtn" id="osnl-bd-next">▶</button>',
      '  <input type="range" id="osnl-bd-slider" min="0" max="20" value="0" />',
      '  <span class="step-txt" id="osnl-bd-step">Step 0 / 0</span>',
      '</div>'
    ].join("\n");
    document.body.appendChild(bd);

    $("osnl-bd-close").onclick = closeLinkedBoard;
    $("osnl-bd-fs").onclick = function () {
      bd.classList.toggle("fullscreen");
      this.textContent = bd.classList.contains("fullscreen") ? "还原" : "全屏";
      setTimeout(renderViewportCanvas, 40);
    };
    $("osnl-bd-play").onclick = togglePlay;
    $("osnl-bd-prev").onclick = function () { stopPlay(); setStep(st.stepIdx - 1); };
    $("osnl-bd-next").onclick = function () { stopPlay(); setStep(st.stepIdx + 1); };
    $("osnl-bd-slider").oninput = function () { stopPlay(); setStep(Number(this.value)); };

    bindSvgScrub(0);
    bindSvgScrub(1);
    bindSvgScrub(2);
    bindCanvas3DOrbit();

    global.addEventListener("resize", function () {
      if (st.boardOpen) renderViewportCanvas();
    });
  }

  function bindCanvas3DOrbit() {
    var canvas = $("osnl-crack-canvas");
    if (!canvas) return;
    canvas.addEventListener("pointerdown", function (ev) {
      if (!st.dataset || st.dataset.view_mode !== "3d_shell") return;
      st.dragging3D = true;
      st.dragStartX = ev.clientX;
      st.dragStartY = ev.clientY;
      st.dragStartAzim = st.camAzim;
      st.dragStartElev = st.camElev;
      canvas.setPointerCapture && canvas.setPointerCapture(ev.pointerId);
    });
    canvas.addEventListener("pointermove", function (ev) {
      if (!st.dragging3D) return;
      st.camAzim = st.dragStartAzim + (ev.clientX - st.dragStartX) * 0.45;
      st.camElev = Math.max(-75, Math.min(75, st.dragStartElev + (ev.clientY - st.dragStartY) * 0.35));
      renderViewportCanvas();
    });
    canvas.addEventListener("pointerup", function () { st.dragging3D = false; });
    canvas.addEventListener("pointercancel", function () { st.dragging3D = false; });
  }

  function openLinkedBoard() {
    ensureLinkedBoard();
    st.boardOpen = true;
    $("osnl-linked-board").classList.add("open");
    if ($("osnl-btn-board")) $("osnl-btn-board").textContent = "收起多图联动看板";
    rebuildDynamicPanels();
    syncAllViews();
  }

  function closeLinkedBoard() {
    st.boardOpen = false;
    var bd = $("osnl-linked-board");
    if (bd) bd.classList.remove("open");
    if ($("osnl-btn-board")) $("osnl-btn-board").textContent = "打开多图联动看板";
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
    if (st.playTimer) {
      clearInterval(st.playTimer);
      st.playTimer = null;
    }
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

  function fmtVal(v, digits) {
    var num = Number(v || 0);
    return digits > 0 ? num.toFixed(digits) : String(Math.round(num));
  }

  function syncAllViews() {
    var ds = st.dataset;
    if (!ds || !ds.frames.length) return;
    var frames = ds.frames;
    var maxI = frames.length - 1;
    if (st.stepIdx > maxI) st.stepIdx = maxI;
    var fr = frames[st.stepIdx];
    var vals = fr.values || {};
    var lastS = frames[maxI].s;

    ["osnl-side-slider", "osnl-bd-slider"].forEach(function (id) {
      var el = $(id);
      if (el) { el.max = String(maxI); el.value = String(st.stepIdx); }
    });
    var stepTxt = "Step " + fr.s + " / " + lastS + "（" + (st.stepIdx + 1) + "/" + frames.length + " 帧）";
    if ($("osnl-side-step")) $("osnl-side-step").textContent = "Step " + fr.s + " / " + lastS;
    if ($("osnl-bd-step")) $("osnl-bd-step").textContent = stepTxt;

    var stageLabel = fr.stage || ("Step " + fr.s);
    var stageCls = fr.stage_cls || "";
    ["osnl-stage-badge", "osnl-bd-stage"].forEach(function (id) {
      var el = $(id);
      if (el) {
        el.textContent = stageLabel;
        el.className = "osnl-stage-pill " + stageCls;
      }
    });

    (ds.kpis || []).forEach(function (k, idx) {
      var el = $("osnl-kv-" + idx);
      if (!el) return;
      var rawVal = Number(vals[k.key] || 0);
      var dispVal = k.abs ? Math.abs(rawVal) : rawVal;
      el.textContent = fmtVal(dispVal, k.digits != null ? k.digits : 1) + (k.unit ? " " + k.unit : "");
      var cls = "v";
      if (k.danger_at != null && dispVal >= k.danger_at) cls += " danger";
      else if (k.warn_at != null && dispVal >= k.warn_at) cls += " warn";
      else if (k.tone) cls += " " + k.tone;
      el.className = cls;
    });

    var cb = $("osnl-code-box");
    var cs = ds.code_summary;
    if (cb) {
      if (cs) {
        var html = [];
        html.push("<b>" + cs.title + "</b>");
        (cs.lines || []).forEach(function (ln) { html.push(ln); });
        if (cs.ratio && cs.ratio.ref) {
          var rv = Number(vals[cs.ratio.key] || 0);
          var ratio = rv / cs.ratio.ref;
          html.push(cs.ratio.label + " = <b>" + (ratio * 100).toFixed(0) + "%</b>");
        }
        if (cs.limit_check) {
          var lv = Number(vals[cs.limit_check.key] || 0);
          var exceeded = lv >= cs.limit_check.threshold;
          html.push(
            '<span style="color:var(' + (exceeded ? "--danger-tx" : "--ok-dot") + ');font-weight:600">' +
            (exceeded ? cs.limit_check.fail_text : cs.limit_check.ok_text) +
            "</span>"
          );
        }
        cb.innerHTML = html.join("<br>");
      } else {
        cb.innerHTML = "OpenSees 实时数据库结果（未附带规范对照基准）";
      }
    }

    if ($("osnl-canvas-metrics")) {
      var parts = (ds.header_metrics || []).map(function (hm) {
        return hm.prefix + fmtVal(vals[hm.key], hm.digits) + (hm.unit || "");
      });
      $("osnl-canvas-metrics").textContent = parts.join(" · ");
    }

    if (st.boardOpen) {
      renderViewportCanvas();
      renderGenericChart(0);
      renderGenericChart(1);
      renderGenericChart(2);
    }
  }

  function renderViewportCanvas() {
    var canvas = $("osnl-crack-canvas");
    if (!canvas || !st.dataset) return;
    var wrap = canvas.parentElement;
    var dpr = Math.min(2, global.devicePixelRatio || 1);
    var W = Math.max(320, wrap.clientWidth);
    var H = Math.max(200, wrap.clientHeight);
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var T = getThemePalette();

    ctx.fillStyle = T.canvasBg;
    ctx.fillRect(0, 0, W, H);

    if (st.dataset.view_mode === "3d_shell") {
      canvas.style.cursor = st.dragging3D ? "grabbing" : "grab";
      renderShell3DScene(ctx, W, H, T);
    } else {
      canvas.style.cursor = "default";
      renderCrack2DScene(ctx, W, H, T);
    }
  }

  function renderShell3DScene(ctx, W, H, T) {
    var ds = st.dataset;
    var mesh = ds.mesh;
    var fr = ds.frames[st.stepIdx];
    if (!mesh || !mesh.nodes || !mesh.elements || !fr) return;

    var nodes = mesh.nodes;
    var elems = mesh.elements;
    var disp = fr.disp || [];
    var field = fr.field || [];
    var L = mesh.L_mm || 3600;
    var fMin = mesh.field_min != null ? mesh.field_min : 0;
    var fMax = mesh.field_max != null ? mesh.field_max : 420;
    var fYield = mesh.field_yield != null ? mesh.field_yield : 355;
    var sc = st.defScale;

    var defNodes = new Array(nodes.length);
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var d = disp[i] || [0, 0, 0];
      defNodes[i] = [n[0] + d[0] * sc, n[1] + d[1] * sc, n[2] + d[2] * sc];
    }

    var az = (st.camAzim * Math.PI) / 180;
    var el = (st.camElev * Math.PI) / 180;
    var cosA = Math.cos(az), sinA = Math.sin(az);
    var cosE = Math.cos(el), sinE = Math.sin(el);

    function projectPt(p, cx, cy, scale, zCenter) {
      var x = p[0], y = p[1], z = p[2] - zCenter;
      var x1 = x * cosA - y * sinA;
      var y1 = x * sinA + y * cosA;
      var sx = x1;
      var sy = z * cosE - y1 * sinE;
      var depth = y1 * cosE + z * sinE;
      return [cx + sx * scale, cy - sy * scale, depth];
    }

    function drawShellPatch(viewRect, elemFilter, zCenter, zoomMul, titleText) {
      var vx = viewRect.x, vy = viewRect.y, vw = viewRect.w, vh = viewRect.h;
      ctx.save();
      ctx.beginPath();
      ctx.rect(vx, vy, vw, vh);
      ctx.clip();

      if (viewRect.framed) {
        ctx.fillStyle = T.insetBg;
        ctx.fillRect(vx, vy, vw, vh);
      }

      var cx = vx + vw * 0.50;
      var cy = vy + vh * 0.52;
      var baseScale = Math.min(vw / 1600, (vh - 44) / (L * 1.10)) * zoomMul;

      if (st.showRefAxis) {
        var pBot = projectPt([0, 0, 0], cx, cy, baseScale, zCenter);
        var pTop = projectPt([0, 0, L], cx, cy, baseScale, zCenter);
        ctx.strokeStyle = T.beamDash;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(pBot[0], pBot[1]);
        ctx.lineTo(pTop[0], pTop[1]);
        ctx.stroke();
        ctx.setLineDash([]);

        if (!viewRect.framed) {
          var pL = projectPt([-220, -220, 0], cx, cy, baseScale, zCenter);
          var pR = projectPt([220, 220, 0], cx, cy, baseScale, zCenter);
          ctx.strokeStyle = T.supportStroke;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(pL[0], pL[1]);
          ctx.lineTo(pR[0], pR[1]);
          ctx.stroke();

          var pTopDef = projectPt([0, 0, L - (fr.values.uz || 0) * sc], cx, cy, baseScale, zCenter);
          var arrY0 = Math.max(vy + 22, pTopDef[1] - 32);
          var arrY1 = pTopDef[1] - 4;
          ctx.strokeStyle = T.loadArrow;
          ctx.fillStyle = T.loadArrow;
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(pTopDef[0], arrY0);
          ctx.lineTo(pTopDef[0], arrY1);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(pTopDef[0], arrY1);
          ctx.lineTo(pTopDef[0] - 4.5, arrY1 - 7);
          ctx.lineTo(pTopDef[0] + 4.5, arrY1 - 7);
          ctx.closePath();
          ctx.fill();
          ctx.font = "bold 11px 'Segoe UI','Microsoft YaHei',sans-serif";
          ctx.textAlign = "left";
          ctx.fillText("N = " + (fr.values.N || 0).toFixed(1) + " kN", pTopDef[0] + 8, arrY0 + 10);
        }
      }

      var quads = [];
      for (var ei = 0; ei < elems.length; ei++) {
        var e = elems[ei];
        if (elemFilter && !elemFilter(e)) continue;
        var p0 = defNodes[e[0]], p1 = defNodes[e[1]], p2 = defNodes[e[2]], p3 = defNodes[e[3]];
        var q0 = projectPt(p0, cx, cy, baseScale, zCenter);
        var q1 = projectPt(p1, cx, cy, baseScale, zCenter);
        var q2 = projectPt(p2, cx, cy, baseScale, zCenter);
        var q3 = projectPt(p3, cx, cy, baseScale, zCenter);
        var avgD = (q0[2] + q1[2] + q2[2] + q3[2]) * 0.25;

        var ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
        var vx2 = p3[0] - p0[0], vy2 = p3[1] - p0[1], vz2 = p3[2] - p0[2];
        var nx = uy * vz2 - uz * vy2;
        var ny = uz * vx2 - ux * vz2;
        var nz = ux * vy2 - uy * vx2;
        var nlen = Math.hypot(nx, ny, nz) || 1;
        var ndotl = Math.abs((nx * 0.45 + ny * 0.72 + nz * 0.52) / nlen);
        var shade = 0.78 + 0.28 * ndotl;

        quads.push({
          pts: [q0, q1, q2, q3],
          depth: avgD,
          val: field[ei] != null ? field[ei] : 0,
          shade: shade
        });
      }

      quads.sort(function (a, b) { return a.depth - b.depth; });

      for (var qi = 0; qi < quads.length; qi++) {
        var q = quads[qi];
        ctx.beginPath();
        ctx.moveTo(q.pts[0][0], q.pts[0][1]);
        ctx.lineTo(q.pts[1][0], q.pts[1][1]);
        ctx.lineTo(q.pts[2][0], q.pts[2][1]);
        ctx.lineTo(q.pts[3][0], q.pts[3][1]);
        ctx.closePath();
        ctx.fillStyle = sampleColorRGB(q.val, fMin, fMax, T.cbStops, q.shade);
        ctx.fill();
        if (st.showMeshEdges) {
          ctx.strokeStyle = q.val >= fYield ? (T.light ? "rgba(127,29,29,0.55)" : "rgba(254,202,202,0.45)") : T.meshEdge;
          ctx.lineWidth = q.val >= fYield ? 0.85 : 0.55;
          ctx.stroke();
        }
      }

      if (!viewRect.framed && (fr.values.dy || 0) > 0.5) {
        var pMid0 = projectPt([0, 0, L * 0.5], cx, cy, baseScale, zCenter);
        var pMid1 = projectPt([0, (fr.values.dy || 0) * sc, L * 0.5], cx, cy, baseScale, zCenter);
        ctx.strokeStyle = T.refDanger;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.moveTo(pMid0[0], pMid0[1]);
        ctx.lineTo(pMid1[0], pMid1[1]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = T.refDanger;
        ctx.font = "bold 10.5px 'Segoe UI',sans-serif";
        ctx.textAlign = "left";
        ctx.fillText("δy = " + (fr.values.dy || 0).toFixed(1) + " mm", Math.max(pMid0[0], pMid1[0]) + 10, (pMid0[1] + pMid1[1]) * 0.5 + 3);
      }

      if (titleText) {
        ctx.fillStyle = T.tx2;
        ctx.font = "600 10.5px 'Segoe UI','Microsoft YaHei',sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(titleText, vx + 10, vy + 16);
      }
      ctx.restore();

      if (viewRect.framed) {
        ctx.strokeStyle = T.plotBd;
        ctx.lineWidth = 1;
        ctx.strokeRect(vx, vy, vw, vh);
      }
    }

    var cbZoneW = 68;
    var availW = W - cbZoneW - 16;
    if (st.showMidZoom && availW > 520) {
      var leftW = Math.round(availW * 0.58);
      var rightW = availW - leftW - 10;
      drawShellPatch(
        { x: 8, y: 6, w: leftW, h: H - 28, framed: false },
        null, L * 0.5, 1.0,
        "全柱三维壳变形（H300×250×8×10 · L=" + L + "mm · 放大 " + st.defScale + "×）"
      );
      drawShellPatch(
        { x: 8 + leftW + 10, y: 10, w: rightW, h: H - 34, framed: true },
        function (e) { return e[5] === 1; }, L * 0.5, 2.25,
        "柱中塑性铰局部放大（翼缘鼓曲 Δx=" + (fr.values.dx_f || 0).toFixed(1) + "mm）"
      );
    } else {
      drawShellPatch(
        { x: 8, y: 6, w: availW, h: H - 28, framed: false },
        null, L * 0.5, 1.0,
        "全柱三维壳变形（H300×250×8×10 · L=" + L + "mm · 放大 " + st.defScale + "×）"
      );
    }

    var cbX = W - 56, cbY = 26, cbW = 11, cbH = Math.max(80, H - 58);
    var grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
    for (var si = 0; si < T.cbStops.length; si++) {
      var stp = T.cbStops[si];
      grad.addColorStop(si / (T.cbStops.length - 1), "rgb(" + stp[0] + "," + stp[1] + "," + stp[2] + ")");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(cbX, cbY, cbW, cbH);
    ctx.strokeStyle = T.axis;
    ctx.lineWidth = 0.8;
    ctx.strokeRect(cbX, cbY, cbW, cbH);

    var yFy = cbY + cbH * (1 - Math.min(1, (fYield - fMin) / Math.max(1, fMax - fMin)));
    ctx.strokeStyle = T.tx1;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cbX - 3, yFy);
    ctx.lineTo(cbX + cbW + 3, yFy);
    ctx.stroke();

    ctx.fillStyle = T.tx2;
    ctx.font = "9.5px 'Segoe UI',sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(String(fMax), cbX + 15, cbY + 6);
    ctx.fillStyle = T.refDanger;
    ctx.font = "bold 9.5px 'Segoe UI',sans-serif";
    ctx.fillText("fy=" + fYield, cbX + 15, yFy + 3);
    ctx.fillStyle = T.tx2;
    ctx.font = "9.5px 'Segoe UI',sans-serif";
    ctx.fillText(String(fMin), cbX + 15, cbY + cbH);
    ctx.textAlign = "center";
    ctx.fillText(mesh.field_label || "σ_eq", cbX + 6, cbY - 8);

    ctx.textAlign = "left";
    ctx.font = "10px 'Segoe UI','Microsoft YaHei',sans-serif";
    ctx.fillStyle = T.tx3;
    ctx.fillText(
      "单元：ASDShellQ4 + 9层弹塑性分层壳 · 拖拽画布可旋转3D视角（方位 " + Math.round(st.camAzim) + "° / 仰角 " + Math.round(st.camElev) + "°）",
      14, H - 8
    );
  }

  function renderCrack2DScene(ctx, W, H, T) {
    var ds = st.dataset;
    var m = ds.meta || { L_tot: 3900, L_clear: 3600, L_over: 150, h: 500, b: 250, x_sup_L: 150, x_sup_R: 3750, x_load_L: 1350, x_load_R: 2550 };
    var fr = ds.frames[st.stepIdx];
    var vals = fr.values || {};

    var padL = 44, padR = 76, padT = 32, padB = 38;
    var availW = W - padL - padR;
    var availH = H - padT - padB;
    var L = m.L_tot || 3900;
    var BH = m.h || 500;
    var scale = Math.min(availW / L, availH / (BH * 2.15));
    var beamPxW = L * scale;
    var ox = padL + (availW - beamPxW) * 0.5;
    var oy = padT + availH * 0.58;

    var toX = function (xMm) { return ox + xMm * scale; };
    var toY = function (yMm) { return oy - yMm * scale; };

    function beamDefl(xMm) {
      var uMid = vals.u || 0;
      if (uMid <= 0) return 0;
      var xl = m.x_sup_L || 150, xr = m.x_sup_R || 3750;
      var t = (xMm - xl) / (xr - xl);
      if (t <= 0 || t >= 1) return 0;
      return -uMid * Math.sin(Math.PI * t) * st.defScale;
    }

    ctx.strokeStyle = T.beamDash;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(toX(0), toY(BH), beamPxW, BH * scale);
    ctx.setLineDash([]);

    var nSeg = 48;
    ctx.beginPath();
    for (var i = 0; i <= nSeg; i++) {
      var xm = (i / nSeg) * L;
      var py = toY(BH + beamDefl(xm));
      if (i === 0) ctx.moveTo(toX(xm), py);
      else ctx.lineTo(toX(xm), py);
    }
    for (var j = nSeg; j >= 0; j--) {
      var xm2 = (j / nSeg) * L;
      ctx.lineTo(toX(xm2), toY(0 + beamDefl(xm2)));
    }
    ctx.closePath();
    ctx.fillStyle = T.beamFill;
    ctx.fill();
    ctx.strokeStyle = T.beamStroke;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    [m.x_load_L, m.x_load_R].forEach(function (xl) {
      ctx.strokeStyle = T.zoneLine;
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(toX(xl), toY(BH + 45));
      ctx.lineTo(toX(xl), toY(-60));
      ctx.stroke();
      ctx.setLineDash([]);
    });

    if (st.showRebar) {
      ctx.strokeStyle = T.stirrup;
      ctx.lineWidth = 0.8;
      for (var sx = 150; sx <= L - 150; sx += 150) {
        var dyS = beamDefl(sx);
        ctx.beginPath();
        ctx.moveTo(toX(sx), toY(38 + dyS));
        ctx.lineTo(toX(sx), toY(BH - 38 + dyS));
        ctx.stroke();
      }
      var rebarColor = (vals.fs || 0) >= 395 ? T.rebarYield : T.rebarElastic;
      ctx.strokeStyle = rebarColor;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      for (var r1 = 0; r1 <= nSeg; r1++) {
        var xr1 = 40 + (r1 / nSeg) * (L - 80);
        var yr1 = toY(45 + beamDefl(xr1));
        if (r1 === 0) ctx.moveTo(toX(xr1), yr1);
        else ctx.lineTo(toX(xr1), yr1);
      }
      ctx.stroke();

      ctx.strokeStyle = T.rebarTop;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (var r2 = 0; r2 <= nSeg; r2++) {
        var xr2 = 40 + (r2 / nSeg) * (L - 80);
        var yr2 = toY(BH - 38 + beamDefl(xr2));
        if (r2 === 0) ctx.moveTo(toX(xr2), yr2);
        else ctx.lineTo(toX(xr2), yr2);
      }
      ctx.stroke();
    }

    if (st.showDamage && Array.isArray(fr.cu)) {
      fr.cu.forEach(function (c) {
        var cx = c[0], cy = c[1], sev = c[2];
        var dY = beamDefl(cx);
        var bw = 82 * scale, bh = 56 * scale;
        ctx.fillStyle = sev >= 2 ? T.crushFill : T.yieldFill;
        ctx.fillRect(toX(cx) - bw * 0.5, toY(cy + dY) - bh * 0.5, bw, bh);
        if (sev >= 2) {
          ctx.strokeStyle = T.crushStroke;
          ctx.lineWidth = 0.8;
          ctx.strokeRect(toX(cx) - bw * 0.5, toY(cy + dY) - bh * 0.5, bw, bh);
        }
      });
    }

    if (st.showCracks && Array.isArray(fr.cr)) {
      var minW = st.minCrackMm;
      var vmax = 0.85;
      for (var ci = 0; ci < fr.cr.length; ci++) {
        var cr = fr.cr[ci];
        var xMm = cr[0], yMm = cr[1], wMm = cr[2] / 1000.0, angDeg = cr[3];
        if (wMm < minW) continue;
        var dYc = beamDefl(xMm);
        var cxp = toX(xMm), cyp = toY(yMm + dYc);
        var rad = (angDeg * Math.PI) / 180.0;
        var halfLen = Math.min(54, 18 + 28 * Math.min(1, wMm / 0.6)) * scale * 0.9;
        var dx = Math.cos(rad) * halfLen;
        var dy = -Math.sin(rad) * halfLen;
        ctx.strokeStyle = sampleColorRGB(wMm, 0.02, vmax, T.cbStops, 1.0);
        ctx.lineWidth = Math.max(1.1, Math.min(3.4, 1.0 + wMm * 3.1));
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(cxp - dx, cyp - dy);
        ctx.lineTo(cxp + dx, cyp + dy);
        ctx.stroke();
      }
    }

    [m.x_sup_L, m.x_sup_R].forEach(function (xs) {
      var px = toX(xs), py = toY(0);
      ctx.fillStyle = T.supportFill;
      ctx.strokeStyle = T.supportStroke;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px - 8, py + 14);
      ctx.lineTo(px + 8, py + 14);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    });
    [m.x_load_L, m.x_load_R].forEach(function (xl) {
      var px = toX(xl);
      var pyTop = toY(BH + beamDefl(xl));
      ctx.strokeStyle = T.loadArrow;
      ctx.fillStyle = T.loadArrow;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(px, pyTop - 24);
      ctx.lineTo(px, pyTop - 3);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px, pyTop - 2);
      ctx.lineTo(px - 4.5, pyTop - 9);
      ctx.lineTo(px + 4.5, pyTop - 9);
      ctx.closePath();
      ctx.fill();
    });

    ctx.fillStyle = T.loadArrow;
    ctx.font = "bold 10.5px 'Segoe UI',sans-serif";
    ctx.textAlign = "center";
    var halfP = ((vals.P || 0) * 0.5).toFixed(1) + " kN";
    ctx.fillText("P/2=" + halfP, toX(m.x_load_L), toY(BH + beamDefl(m.x_load_L)) - 28);
    ctx.fillText("P/2=" + halfP, toX(m.x_load_R), toY(BH + beamDefl(m.x_load_R)) - 28);

    ctx.fillStyle = T.tx3;
    ctx.font = "10.5px 'Segoe UI','Microsoft YaHei',sans-serif";
    ctx.fillText("左剪跨段", toX(0.5 * (m.x_sup_L + m.x_load_L)), toY(BH) - 10);
    ctx.fillStyle = T.tx1;
    ctx.fillText("纯弯段", toX(0.5 * (m.x_load_L + m.x_load_R)), toY(BH) - 10);
    ctx.fillStyle = T.tx3;
    ctx.fillText("右剪跨段", toX(0.5 * (m.x_load_R + m.x_sup_R)), toY(BH) - 10);

    var cbX = W - 52, cbY = 24, cbW = 10, cbH = Math.max(70, H - 56);
    var grad = ctx.createLinearGradient(0, cbY + cbH, 0, cbY);
    for (var si = 0; si < T.cbStops.length; si++) {
      var stp = T.cbStops[si];
      grad.addColorStop(si / (T.cbStops.length - 1), "rgb(" + stp[0] + "," + stp[1] + "," + stp[2] + ")");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(cbX, cbY, cbW, cbH);
    ctx.strokeStyle = T.axis;
    ctx.lineWidth = 0.8;
    ctx.strokeRect(cbX, cbY, cbW, cbH);
    ctx.fillStyle = T.tx2;
    ctx.font = "9.5px 'Segoe UI',sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("0.85", cbX + 14, cbY + 6);
    ctx.fillText("0.40", cbX + 14, cbY + cbH * 0.52);
    ctx.fillText("0.02", cbX + 14, cbY + cbH);
    ctx.textAlign = "center";
    ctx.fillText("w(mm)", cbX + 5, cbY - 8);

    ctx.textAlign = "left";
    ctx.font = "10px 'Segoe UI','Microsoft YaHei',sans-serif";
    ctx.fillStyle = T.crushFill;
    ctx.fillRect(14, H - 18, 9, 9);
    ctx.fillStyle = T.tx2;
    ctx.fillText("混凝土压碎 (εc≤-3.3‰)", 27, H - 10);
    ctx.fillStyle = T.yieldFill;
    ctx.fillRect(156, H - 18, 9, 9);
    ctx.fillStyle = T.tx2;
    ctx.fillText("受压屈服", 169, H - 10);
    ctx.fillStyle = T.tx3;
    ctx.fillText("变形放大: " + st.defScale + "×", 230, H - 10);
  }

  function renderGenericChart(idx) {
    var svg = $("osnl-svg-c" + idx);
    var ds = st.dataset;
    if (!svg || !ds || !ds.charts || !ds.charts[idx]) return;
    var spec = ds.charts[idx];
    var T = getThemePalette();
    var frames = ds.frames;
    var isDual = !!spec.y2_key;
    var B = { W: 360, H: 210, pL: 44, pR: isDual ? 38 : 16, pT: 16, pB: 30 };

    function fval(fr, key) { return Number((fr.values && fr.values[key]) || 0); }

    var maxX = spec.x_max || Math.max(1e-3, Math.max.apply(null, frames.map(function (f) { return fval(f, spec.x_key); })) * 1.06);
    var maxY = spec.y_max || Math.max(1e-3, Math.max.apply(null, frames.map(function (f) { return fval(f, spec.y_key); })) * 1.12);
    (spec.ref_lines || []).forEach(function (rl) {
      if ((rl.axis || 1) === 1 && rl.v > maxY * 0.96) maxY = rl.v * 1.08;
    });
    var maxY2 = isDual
      ? (spec.y2_max || Math.max(1e-3, Math.max.apply(null, frames.map(function (f) { return fval(f, spec.y2_key); })) * 1.15))
      : 1;

    var sx = function (v) { return B.pL + (Math.max(0, v) / maxX) * (B.W - B.pL - B.pR); };
    var sy1 = function (v) { return B.H - B.pB - (Math.min(maxY, Math.max(0, v)) / maxY) * (B.H - B.pT - B.pB); };
    var sy2 = function (v) { return B.H - B.pB - (Math.min(maxY2, Math.max(0, v)) / maxY2) * (B.H - B.pT - B.pB); };

    var c1 = T[spec.color] || T.curvePD;
    var c2 = T[spec.color2] || T.curveEc;

    var allPts1 = frames.map(function (f) { return sx(fval(f, spec.x_key)).toFixed(1) + "," + sy1(fval(f, spec.y_key)).toFixed(1); }).join(" ");
    var curPts1 = frames.slice(0, st.stepIdx + 1).map(function (f) { return sx(fval(f, spec.x_key)).toFixed(1) + "," + sy1(fval(f, spec.y_key)).toFixed(1); }).join(" ");

    var cur = frames[st.stepIdx];
    var cx = sx(fval(cur, spec.x_key));
    var cy1 = sy1(fval(cur, spec.y_key));

    var readEl = $("osnl-c" + idx + "-read");
    if (readEl) {
      if (isDual) {
        readEl.textContent =
          fmtVal(fval(cur, spec.y_key), spec.y_digits != null ? spec.y_digits : 1) + " · " +
          fmtVal(fval(cur, spec.y2_key), spec.y2_digits != null ? spec.y2_digits : 1) + (spec.y2_unit || "");
      } else {
        readEl.textContent =
          fmtVal(fval(cur, spec.x_key), spec.x_digits != null ? spec.x_digits : 2) + " · " +
          fmtVal(fval(cur, spec.y_key), spec.y_digits != null ? spec.y_digits : 1);
      }
    }

    var extra = "";
    if (isDual) {
      var u2 = spec.y2_unit || "";
      extra +=
        '<line x1="' + (B.W - B.pR) + '" y1="' + B.pT + '" x2="' + (B.W - B.pR) + '" y2="' + (B.H - B.pB) + '" stroke="' + T.axis + '" stroke-width="1"/>' +
        '<text x="' + (B.W - 3) + '" y="' + (B.pT + 6) + '" text-anchor="end" fill="' + c2 + '" font-size="9">' + maxY2.toFixed(0) + u2 + '</text>' +
        '<text x="' + (B.W - 3) + '" y="' + (B.H - B.pB) + '" text-anchor="end" fill="' + c2 + '" font-size="9">0' + u2 + '</text>';
    }

    var refs = "";
    (spec.ref_lines || []).forEach(function (rl) {
      var axis = rl.axis || 1;
      var ry = axis === 2 ? sy2(rl.v) : sy1(rl.v);
      if (ry < B.pT - 2 || ry > B.H - B.pB + 2) return;
      var rcol = T[rl.color] || T.refSecondary;
      var isRight = rl.align === "right";
      var tx = isRight ? (B.W - B.pR - 4) : (B.pL + 4);
      var anchor = isRight ? "end" : "start";
      refs +=
        '<line x1="' + B.pL + '" y1="' + ry.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + ry.toFixed(1) + '" stroke="' + rcol + '" stroke-dasharray="4 3" stroke-opacity="0.72" stroke-width="1"/>' +
        '<text x="' + tx + '" y="' + (ry - 3).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + rcol + '" font-size="8.8">' + rl.label + '</text>';
    });

    var curves = '<polyline fill="none" stroke="' + T.ghostCurve + '" stroke-width="1.6" points="' + allPts1 + '"/>';
    if (isDual) {
      var allPts2 = frames.map(function (f) { return sx(fval(f, spec.x_key)).toFixed(1) + "," + sy2(fval(f, spec.y2_key)).toFixed(1); }).join(" ");
      var curPts2 = frames.slice(0, st.stepIdx + 1).map(function (f) { return sx(fval(f, spec.x_key)).toFixed(1) + "," + sy2(fval(f, spec.y2_key)).toFixed(1); }).join(" ");
      var cy2 = sy2(fval(cur, spec.y2_key));
      curves +=
        '<polyline fill="none" stroke="' + T.ghostCurve + '" stroke-width="1.4" points="' + allPts2 + '"/>' +
        '<polyline fill="none" stroke="' + c1 + '" stroke-width="2.2" points="' + curPts1 + '"/>' +
        '<polyline fill="none" stroke="' + c2 + '" stroke-width="2.2" points="' + curPts2 + '"/>' +
        '<line x1="' + cx.toFixed(1) + '" y1="' + B.pT + '" x2="' + cx.toFixed(1) + '" y2="' + (B.H - B.pB) + '" stroke="' + T.cursorLine + '" stroke-dasharray="2 2" stroke-opacity="0.65"/>' +
        '<circle cx="' + cx.toFixed(1) + '" cy="' + cy1.toFixed(1) + '" r="4.4" fill="' + c1 + '" stroke="' + T.dotStroke + '" stroke-width="1.4"/>' +
        '<circle cx="' + cx.toFixed(1) + '" cy="' + cy2.toFixed(1) + '" r="4.4" fill="' + c2 + '" stroke="' + T.dotStroke + '" stroke-width="1.4"/>';
    } else {
      curves +=
        '<polyline fill="none" stroke="' + c1 + '" stroke-width="2.3" points="' + curPts1 + '"/>' +
        '<line x1="' + cx.toFixed(1) + '" y1="' + B.pT + '" x2="' + cx.toFixed(1) + '" y2="' + (B.H - B.pB) + '" stroke="' + T.cursorLine + '" stroke-dasharray="2 2" stroke-opacity="0.65"/>' +
        '<circle cx="' + cx.toFixed(1) + '" cy="' + cy1.toFixed(1) + '" r="4.8" fill="' + c1 + '" stroke="' + T.dotStroke + '" stroke-width="1.6"/>';
    }

    svg.innerHTML =
      buildAxesSvg(B, maxX, maxY, spec.x_label || "", spec.y_label || "", !!spec.y_is_dec, T) +
      extra + refs + curves;
  }

  function buildAxesSvg(B, maxX, maxY, xLab, yLab, isDecY, T) {
    var s = '<rect x="' + B.pL + '" y="' + B.pT + '" width="' + (B.W - B.pL - B.pR) + '" height="' + (B.H - B.pT - B.pB) + '" fill="' + T.plotBg + '" stroke="' + T.plotBd + '"/>';
    for (var i = 1; i <= 3; i++) {
      var gy = B.H - B.pB - (i / 4) * (B.H - B.pT - B.pB);
      s += '<line x1="' + B.pL + '" y1="' + gy.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + gy.toFixed(1) + '" stroke="' + T.grid + '" stroke-width="0.9"/>';
    }
    s += '<line x1="' + B.pL + '" y1="' + B.pT + '" x2="' + B.pL + '" y2="' + (B.H - B.pB) + '" stroke="' + T.axis + '"/>' +
         '<line x1="' + B.pL + '" y1="' + (B.H - B.pB) + '" x2="' + (B.W - B.pR) + '" y2="' + (B.H - B.pB) + '" stroke="' + T.axis + '"/>' +
         '<text x="' + (B.pL - 5) + '" y="' + (B.pT + 6) + '" text-anchor="end" fill="' + T.tx3 + '" font-size="9">' + (isDecY ? maxY.toFixed(2) : maxY.toFixed(0)) + '</text>' +
         '<text x="' + (B.pL - 5) + '" y="' + (B.H - B.pB) + '" text-anchor="end" fill="' + T.tx3 + '" font-size="9">0</text>' +
         '<text x="' + (B.W - B.pR) + '" y="' + (B.H - B.pB + 12) + '" text-anchor="end" fill="' + T.tx3 + '" font-size="9">' + maxX.toFixed(1) + '</text>' +
         '<text x="' + ((B.pL + B.W - B.pR) / 2).toFixed(1) + '" y="' + (B.H - 5) + '" text-anchor="middle" fill="' + T.tx2 + '" font-size="10">' + xLab + '</text>' +
         '<text x="11" y="' + ((B.pT + B.H - B.pB) / 2).toFixed(1) + '" transform="rotate(-90 11 ' + ((B.pT + B.H - B.pB) / 2).toFixed(1) + ')" text-anchor="middle" fill="' + T.tx2 + '" font-size="10">' + yLab + '</text>';
    return s;
  }

  function bindSvgScrub(chartIdx) {
    var svg = $("osnl-svg-c" + chartIdx);
    if (!svg) return;
    function pickFromEvent(ev) {
      var ds = st.dataset;
      if (!ds || !ds.frames.length || !ds.charts || !ds.charts[chartIdx]) return;
      var spec = ds.charts[chartIdx];
      var rect = svg.getBoundingClientRect();
      var relX = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 360;
      var pL = 44, pR = spec.y2_key ? 38 : 16, W = 360;
      var frac = Math.max(0, Math.min(1, (relX - pL) / (W - pL - pR)));
      var frames = ds.frames;
      var maxX = spec.x_max || Math.max(1e-3, Math.max.apply(null, frames.map(function (f) { return Number((f.values && f.values[spec.x_key]) || 0); })) * 1.06);
      var targetX = frac * maxX;
      var bestI = 0, bestD = Infinity;
      for (var i = 0; i < frames.length; i++) {
        var xv = Number((frames[i].values && frames[i].values[spec.x_key]) || 0);
        var d = Math.abs(xv - targetX);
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
      btn.onclick = function () { activateNlTab(true); };
    }
  }

  function observeThemeChanges() {
    if (typeof MutationObserver === "undefined" || !document.body) return;
    var obs = new MutationObserver(function () {
      if (st.boardOpen && st.dataset) {
        renderViewportCanvas();
        renderGenericChart(0);
        renderGenericChart(1);
        renderGenericChart(2);
      }
    });
    obs.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  function init() {
    injectStyles();
    mountResultSubTab();
    hookRibbonButton();
    observeThemeChanges();
    setTimeout(hookRibbonButton, 600);
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }

  global.FrameOpenSeesNLResultsTab = {
    version: "2.0.0",
    open: function () { activateNlTab(true); },
    closeBoard: closeLinkedBoard,
    setStep: setStep,
    selectCase: function (id) { return loadCaseDataset(id); },
    setViewAngle: function (azim, elev) { st.camAzim = azim; st.camElev = elev; renderViewportCanvas(); },
    togglePlay: togglePlay,
    refresh: refreshCaseList
  };
})(typeof window !== "undefined" ? window : globalThis);
