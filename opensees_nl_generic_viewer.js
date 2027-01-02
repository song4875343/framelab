/* FrameLab 拓扑无关通用非线性后处理引擎 (opensees_nl_generic_viewer.js v1.0.0)
 * 设计目标：零构件硬编码、零模型假设，同一套 WebGL 1.0 + 2D HUD 管线通用展示任意结构的：
 *   - 3D/2D 壳单元（Quad/Tri）变形 + 等效应力/损伤/屈曲失稳云图（WebGL 硬件 24-bit Z-Buffer）
 *   - 1D 杆件（Frame/Beam/Column/Brace）变形与塑性状态
 *   - 任意 3D/2D 高斯点空间裂缝（位置 + 主拉方向 + 缝宽分级着色）与混凝土压碎/屈服高亮
 *   - 基于峰值场量/最大缝宽自动定位的「局部关键区放大视口」（无需人工标记单元分组）
 *   - 100% 由数据字段动态生成的 KPI 指标卡与 3 张双向联动可拖拽 SVG 曲线
 *   - 优先直连当前工程 SQLite result.db（/api/db/result/nl/cases + /v2），严格遵循 app.css 亮/暗双主题
 */
(function (global) {
  "use strict";

  var FALLBACK_JSON_CASES = [
    { id: "JSON_STEEL_COL_BUCKLING", name: "本地结果对比：H300 钢柱三维壳压屈", url: "data/demo_steel_col_buckling.json" },
    { id: "JSON_RC_BEAM_C30",        name: "本地结果对比：C30 适筋梁开裂",     url: "data/demo_rc_beam_nl.json" }
  ];

  var KEY_META = {
    N:         { label: "轴压力 N",       unit: "kN",  digits: 1, tone: "accent" },
    P:         { label: "总荷载 P",       unit: "kN",  digits: 1, tone: "accent" },
    Vb:        { label: "基底剪力 Vb",    unit: "kN",  digits: 1, tone: "accent" },
    u:         { label: "控制位移 Δ",     unit: "mm",  digits: 2 },
    uz:        { label: "轴向压缩 Δz",    unit: "mm",  digits: 2 },
    dy:        { label: "侧向位移 δy",    unit: "mm",  digits: 2, warn_at: 10 },
    dx_f:      { label: "局部鼓曲 |Δx|",  unit: "mm",  digits: 2, warn_at: 3 },
    w:         { label: "最大缝宽 w_max", unit: "mm",  digits: 3, warn_at: 0.20, danger_at: 0.30 },
    nc:        { label: "开裂点数",       unit: "",    digits: 0 },
    fs:        { label: "纵筋应力 σs",    unit: "MPa", digits: 1, warn_at: 395 },
    ec:        { label: "受压应变 |εc|",  unit: "‰",   digits: 2, warn_at: 2.0, danger_at: 3.3 },
    sig_max:   { label: "峰值应力 σ_eq",  unit: "MPa", digits: 1, warn_at: 305, danger_at: 355 },
    yield_pct: { label: "屈服占比",       unit: "%",   digits: 1, warn_at: 10, danger_at: 25 }
  };

  var st = {
    cases: [],
    activeCaseId: "",
    scene: null,
    localDatasets: {},
    stepIdx: 0,
    playing: false,
    playTimer: null,
    speed: 1.0,
    loop: true,
    boardOpen: false,
    // 通用渲染选项
    showShells: true,
    showMeshEdges: true,
    showFrames: true,
    showCracks: true,
    showDamage: true,
    showRefOutline: true,
    showCriticalZoom: true,
    minCrackMm: 0.02,
    defScale: 3.5,
    // 通用 3D 相机（自动由包围盒初始化，支持拖拽旋转 + 滚轮缩放）
    camAzim: -38,
    camElev: 18,
    camZoom: 1.0,
    defaultAzim: -38,
    defaultElev: 18,
    dragging3D: false,
    draggingChart: false,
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
        meshFill: "#eef1f5",
        meshStroke: "#64748b",
        softGrid: "rgba(100,116,139,0.16)",
        supportFill: "#cbd5e1",
        supportStroke: "#475569",
        loadArrow: "#b45309",
        refDash: "#c2c9d5",
        frameColor: "#2563eb",
        frameYield: "#d97706",
        crushFill: "rgba(197,48,48,0.84)",
        crushStroke: "#7f1d1d",
        yieldFill: "rgba(217,119,6,0.44)",
        meshEdge: "rgba(30,41,59,0.28)",
        ghostCurve: "#cbd5e1",
        curve1: "#2563eb",
        curve2: "#d97706",
        curve3: "#0d9488",
        curve4: "#c53030",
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
      meshFill: "#1f232b",
      meshStroke: "#6e7788",
      softGrid: "rgba(155,163,180,0.14)",
      supportFill: "#383e4c",
      supportStroke: "#9ba3b4",
      loadArrow: "#f4cf86",
      refDash: "#383e4c",
      frameColor: "#60a5fa",
      frameYield: "#f4cf86",
      crushFill: "rgba(223,107,115,0.86)",
      crushStroke: "#fecaca",
      yieldFill: "rgba(217,154,43,0.46)",
      meshEdge: "rgba(15,18,24,0.52)",
      ghostCurve: "#2a2f3a",
      curve1: "#3b82f6",
      curve2: "#d99a2b",
      curve3: "#34d399",
      curve4: "#df6b73",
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
    if ($("osnl-gen-style")) return;
    var s = document.createElement("style");
    s.id = "osnl-gen-style";
    s.textContent = [
      "#resultSubTabs { flex-wrap:wrap; height:auto !important; min-height:26px; padding:2px 4px; row-gap:2px; }", "#host-res-nl-gen { font-size:12px; color:var(--tx-1); }",
      ".osnlg-kpi-grid { display:grid; grid-template-columns:1fr 1fr; gap:5px; margin:6px 0; }",
      ".osnlg-kpi { background:var(--bg-input); border:1px solid var(--bd-hair); border-radius:4px; padding:5px 7px; }",
      ".osnlg-kpi .k { font-size:10.5px; color:var(--tx-3); display:block; line-height:1.25; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }",
      ".osnlg-kpi .v { font-size:12.5px; font-weight:700; color:var(--tx-1); font-variant-numeric:tabular-nums; }",
      ".osnlg-kpi .v.accent { color:var(--accent-tx); }",
      ".osnlg-kpi .v.warn { color:var(--warn-tx); }",
      ".osnlg-kpi .v.danger { color:var(--danger-tx); }",
      ".osnlg-kpi .v.ok { color:var(--ok-dot); }",
      ".osnlg-pill { display:inline-block; padding:2px 8px; border-radius:4px; font-size:11px; font-weight:600; margin:6px 0 2px; border:1px solid var(--bd-hair); background:var(--bg-surface); color:var(--tx-2); }",
      ".osnlg-pill.st-accent { background:var(--accent-bg); border-color:var(--accent-bd); color:var(--accent-tx); }",
      ".osnlg-pill.st-warn { background:var(--warn-bg); border-color:var(--warn-bd); color:var(--warn-tx); }",
      ".osnlg-pill.st-danger { background:var(--danger-bg); border-color:var(--danger-bd); color:var(--danger-tx); }",
      ".osnlg-btn { background:var(--bg-btn); color:var(--tx-1); border:1px solid var(--bd-ctrl); border-radius:4px; padding:4px 8px; font-size:11.5px; cursor:pointer; }",
      ".osnlg-btn:hover { background:var(--bg-btn-hover); border-color:var(--bd-strong); }",
      ".osnlg-btn.primary { background:var(--accent-solid); border-color:var(--accent-solid); color:#ffffff; font-weight:600; }",
      ".osnlg-btn.primary:hover { background:var(--accent-solid-h); border-color:var(--accent-solid-h); }",
      ".osnlg-row { display:flex; align-items:center; justify-content:space-between; gap:6px; margin:5px 0; }",
      ".osnlg-row label { font-size:11.5px; color:var(--tx-2); }",
      ".osnlg-row select, .osnlg-row input[type=number] { background:var(--bg-input); color:var(--tx-1); border:1px solid var(--bd-ctrl); border-radius:4px; padding:3px 6px; font-size:11.5px; }",
      ".osnlg-info { font-size:11px; color:var(--tx-2); line-height:1.55; margin-top:6px; padding:6px 8px; background:var(--bg-surface); border:1px solid var(--bd-hair); border-radius:4px; }",
      ".osnlg-info b { color:var(--tx-1); }",
      ".osnlg-tag { display:inline-block; padding:1px 6px; border-radius:3px; font-size:10px; font-weight:600; background:var(--accent-bg); border:1px solid var(--accent-bd); color:var(--accent-tx); }",
      "#osnl-gen-board { position:fixed; top:86px; left:284px; right:12px; bottom:28px; z-index:2420; background:var(--bg-panel); border:1px solid var(--bd-ctrl); border-radius:6px; box-shadow:0 12px 32px rgba(0,0,0,.22); display:none; flex-direction:column; overflow:hidden; font-family:'Segoe UI','Microsoft YaHei',system-ui,sans-serif; color:var(--tx-1); }",
      "#osnl-gen-board.open { display:flex; }",
      "#osnl-gen-board.fullscreen { top:8px; left:8px; right:8px; bottom:8px; z-index:2820; }",
      ".osnlg-head { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:7px 12px; background:var(--bg-bar); border-bottom:1px solid var(--bd-hair); flex-shrink:0; flex-wrap:wrap; }",
      ".osnlg-title { font-size:12.5px; font-weight:700; color:var(--tx-1); display:flex; align-items:center; gap:8px; min-width:0; }",
      ".osnlg-body { flex:1; min-height:0; display:grid; grid-template-rows:minmax(240px, 1.24fr) minmax(200px, 1fr); gap:8px; padding:8px; overflow:hidden; background:var(--bg-app); }",
      ".osnlg-top { background:var(--bg-panel); border:1px solid var(--bd-hair); border-radius:5px; position:relative; display:flex; flex-direction:column; min-height:0; overflow:hidden; }",
      ".osnlg-top-hdr { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 10px; border-bottom:1px solid var(--bd-hair); font-size:11.5px; font-weight:600; color:var(--tx-head); background:var(--bg-sec-head); flex-shrink:0; }",
      ".osnlg-metrics { font-weight:600; font-size:11px; color:var(--accent-tx); font-variant-numeric:tabular-nums; white-space:nowrap; }",
      ".osnlg-canvas-wrap { flex:1; min-height:0; position:relative; }",
      "#osnlg-gl-canvas { position:absolute; inset:0; width:100%; height:100%; display:none; pointer-events:none; }",
      "#osnlg-hud-canvas { position:relative; z-index:1; width:100%; height:100%; display:block; }",
      ".osnlg-charts { display:grid; grid-template-columns:1fr 1fr 1fr; gap:8px; min-height:0; }",
      ".osnlg-card { background:var(--bg-panel); border:1px solid var(--bd-hair); border-radius:5px; display:flex; flex-direction:column; min-height:0; overflow:hidden; }",
      ".osnlg-card-hdr { padding:5px 9px; border-bottom:1px solid var(--bd-hair); font-size:11.5px; font-weight:600; color:var(--tx-head); display:flex; justify-content:space-between; align-items:center; gap:6px; background:var(--bg-sec-head); flex-shrink:0; }",
      ".osnlg-card-hdr span.sub { font-weight:500; font-size:10.5px; color:var(--tx-2); font-variant-numeric:tabular-nums; white-space:nowrap; }",
      ".osnlg-svg { flex:1; width:100%; height:100%; display:block; cursor:crosshair; user-select:none; background:var(--bg-input); }",
      ".osnlg-foot { display:flex; align-items:center; gap:8px; padding:6px 12px; background:var(--bg-bar); border-top:1px solid var(--bd-hair); flex-shrink:0; }",
      ".osnlg-foot input[type=range], #osnlg-side-slider, #osnlg-def-scale { accent-color:var(--accent); cursor:pointer; }",
      ".osnlg-foot input[type=range] { flex:1; }",
      ".osnlg-foot .step-txt { font-size:11.5px; color:var(--tx-1); min-width:170px; text-align:right; font-variant-numeric:tabular-nums; font-weight:600; }",
      "@media (max-width:1100px) { #osnl-gen-board { left:10px; } .osnlg-charts { grid-template-columns:1fr; overflow-y:auto; } }"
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

  function sampleColorRGB01(val, vmin, vmax, stops, shade, out, off) {
    var t = Math.max(0, Math.min(1, (val - vmin) / Math.max(1e-6, vmax - vmin)));
    var pos = t * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(pos));
    var f = pos - i;
    var sh = shade == null ? 1.0 : shade;
    out[off]     = Math.min(1, Math.max(0, (stops[i][0] + (stops[i + 1][0] - stops[i][0]) * f) * sh / 255));
    out[off + 1] = Math.min(1, Math.max(0, (stops[i][1] + (stops[i + 1][1] - stops[i][1]) * f) * sh / 255));
    out[off + 2] = Math.min(1, Math.max(0, (stops[i][2] + (stops[i + 1][2] - stops[i][2]) * f) * sh / 255));
  }

  function hexToRgb01(hex) {
    var h = String(hex || "#121418").replace("#", "");
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16) || 0;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  function fmtVal(v, digits) {
    var num = Number(v || 0);
    return digits > 0 ? num.toFixed(digits) : String(Math.round(num));
  }

  /* =========================================================================
   * 拓扑无关场景归一化器（ingestAnyDataset）
   * 无论输入是 3D 壳体、2D 裂缝连续体、杆系框架还是混合模型，统一归一化为：
   *   { id, name, nodes[[x,y,z]], shells[[i0,i1,i2,i3]], lineElems[[a,b]],
   *     bbox, isPlanarXZ, fieldMeta, kpis, charts, frames[{ s, stage, stage_cls,
   *     values, disp, field, cracks[[x,y,z,w_mm,ang_rad]], damage[[x,y,z,sev]] }] }
   * ========================================================================= */
  function computeBBox(nodes, cracks) {
    var xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity, zmin = Infinity, zmax = -Infinity;
    function add(x, y, z) {
      if (x < xmin) xmin = x; if (x > xmax) xmax = x;
      if (y < ymin) ymin = y; if (y > ymax) ymax = y;
      if (z < zmin) zmin = z; if (z > zmax) zmax = z;
    }
    for (var i = 0; i < nodes.length; i++) add(nodes[i][0], nodes[i][1], nodes[i][2]);
    if (nodes.length === 0 && cracks && cracks.length) {
      for (var j = 0; j < cracks.length; j++) add(cracks[j][0], cracks[j][1], cracks[j][2]);
    }
    if (!isFinite(xmin)) { xmin = 0; xmax = 1000; ymin = 0; ymax = 1000; zmin = 0; zmax = 1000; }
    var dx = Math.max(1e-3, xmax - xmin);
    var dy = Math.max(1e-3, ymax - ymin);
    var dz = Math.max(1e-3, zmax - zmin);
    var maxSpan = Math.max(dx, dy, dz);
    return {
      xmin: xmin, xmax: xmax, ymin: ymin, ymax: ymax, zmin: zmin, zmax: zmax,
      cx: 0.5 * (xmin + xmax), cy: 0.5 * (ymin + ymax), cz: 0.5 * (zmin + zmax),
      dx: dx, dy: dy, dz: dz, maxSpan: maxSpan,
      diag: Math.hypot(dx, dy, dz),
      isPlanarXZ: dy < maxSpan * 0.02
    };
  }

  function decodeDisp10(d10) {
    var arr = [];
    for (var j = 0; j < d10.length; j += 3) {
      arr.push([d10[j] * 0.1, d10[j + 1] * 0.1, d10[j + 2] * 0.1]);
    }
    return arr;
  }

  function interpolateMissingDispField(frames) {
    var kf = [];
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].disp && frames[i].disp.length) kf.push(i);
    }
    for (var k = 0; k < kf.length - 1; k++) {
      var a = kf[k], b = kf[k + 1];
      var fa = frames[a], fb = frames[b];
      for (var m = a + 1; m < b; m++) {
        var t = (m - a) / (b - a);
        var dM = new Array(fa.disp.length);
        for (var ni = 0; ni < fa.disp.length; ni++) {
          dM[ni] = [
            fa.disp[ni][0] + (fb.disp[ni][0] - fa.disp[ni][0]) * t,
            fa.disp[ni][1] + (fb.disp[ni][1] - fa.disp[ni][1]) * t,
            fa.disp[ni][2] + (fb.disp[ni][2] - fa.disp[ni][2]) * t
          ];
        }
        frames[m].disp = dM;
        if (fa.field && fb.field && fa.field.length === fb.field.length && fa.field.length) {
          var fM = new Array(fa.field.length);
          for (var ei = 0; ei < fa.field.length; ei++) {
            fM[ei] = fa.field[ei] + (fb.field[ei] - fa.field[ei]) * t;
          }
          frames[m].field = fM;
        }
      }
    }
  }

  function synthesizePlanarMeshFromDomain(xmin, xmax, zmin, zmax, nx, nz) {
    var nodes = [];
    var shells = [];
    for (var iz = 0; iz <= nz; iz++) {
      var z = zmin + (iz / nz) * (zmax - zmin);
      for (var ix = 0; ix <= nx; ix++) {
        var x = xmin + (ix / nx) * (xmax - xmin);
        nodes.push([x, 0, z]);
      }
    }
    var stride = nx + 1;
    for (var ez = 0; ez < nz; ez++) {
      for (var ex = 0; ex < nx; ex++) {
        var n0 = ez * stride + ex;
        shells.push([n0, n0 + 1, n0 + stride + 1, n0 + stride]);
      }
    }
    return { nodes: nodes, shells: shells };
  }

  function buildAutoKpisAndCharts(frames, rawKpis, rawCharts) {
    var keys = [];
    if (frames.length && frames[0].values) {
      keys = Object.keys(frames[0].values).filter(function (k) {
        return typeof frames[0].values[k] === "number" && isFinite(frames[0].values[k]);
      });
    }
    var kpis = Array.isArray(rawKpis) && rawKpis.length ? rawKpis : keys.slice(0, 6).map(function (k) {
      var km = KEY_META[k] || { label: k, unit: "", digits: 2 };
      return { key: k, label: km.label, unit: km.unit, digits: km.digits, tone: km.tone, warn_at: km.warn_at, danger_at: km.danger_at };
    });

    if (Array.isArray(rawCharts) && rawCharts.length) {
      return { kpis: kpis, charts: rawCharts };
    }

    // 根据可用标量列自动构建 3 张联动曲线（零硬编码）
    var xKey = keys.indexOf("u") >= 0 ? "u" : (keys.indexOf("uz") >= 0 ? "uz" : (keys[0] || "s"));
    var y1Key = keys.indexOf("P") >= 0 ? "P" : (keys.indexOf("N") >= 0 ? "N" : (keys.indexOf("Vb") >= 0 ? "Vb" : (keys[1] || xKey)));
    var y2Key = keys.indexOf("w") >= 0 ? "w" : (keys.indexOf("dy") >= 0 ? "dy" : (keys[2] || y1Key));
    var y3Key = keys.indexOf("sig_max") >= 0 ? "sig_max" : (keys.indexOf("fs") >= 0 ? "fs" : (keys[3] || y2Key));
    var y3bKey = keys.indexOf("yield_pct") >= 0 ? "yield_pct" : (keys.indexOf("ec") >= 0 ? "ec" : null);

    function lbl(k) { var km = KEY_META[k]; return km ? (km.label + (km.unit ? " (" + km.unit + ")" : "")) : k; }
    function dig(k) { return KEY_META[k] ? KEY_META[k].digits : 2; }

    var charts = [
      { title: "主响应曲线 (" + y1Key + " - " + xKey + ")", x_key: xKey, x_label: lbl(xKey), x_digits: dig(xKey), y_key: y1Key, y_label: lbl(y1Key), y_digits: dig(y1Key), color: "curve1", ref_lines: [] },
      { title: "损伤/变形演化 (" + y2Key + " - " + xKey + ")", x_key: xKey, x_label: lbl(xKey), x_digits: dig(xKey), y_key: y2Key, y_label: lbl(y2Key), y_digits: dig(y2Key), y_is_dec: dig(y2Key) >= 2, color: "curve2", ref_lines: [] },
      { title: y3bKey ? ("关键状态 (" + y3Key + " & " + y3bKey + ")") : ("状态演化 (" + y3Key + ")"), x_key: xKey, x_label: lbl(xKey), x_digits: dig(xKey), y_key: y3Key, y_label: lbl(y3Key), y_digits: dig(y3Key), y2_key: y3bKey, y2_label: y3bKey ? lbl(y3bKey) : "", y2_digits: y3bKey ? dig(y3bKey) : 1, y2_unit: (y3bKey && KEY_META[y3bKey]) ? KEY_META[y3bKey].unit : "", color: "curve1", color2: "curve4", ref_lines: [] }
    ];
    return { kpis: kpis, charts: charts };
  }

  function ingestAnyDataset(raw) {
    if (!raw) return null;
    var isV2 = raw.schema === "framelab.nl_results.v2";
    var nodes = [];
    var shells = [];
    var lineElems = [];
    var fieldMeta = { label: "场量", min: 0, max: 1, yield: null, unit: "" };

    // 1. 提取已有网格几何
    if (raw.mesh && Array.isArray(raw.mesh.nodes) && raw.mesh.nodes.length) {
      nodes = raw.mesh.nodes.map(function (p) { return [Number(p[0] || 0), Number(p[1] || 0), Number(p[2] || 0)]; });
      if (Array.isArray(raw.mesh.elements)) {
        shells = raw.mesh.elements.map(function (e) {
          return e.length >= 4 ? [e[0], e[1], e[2], e[3]] : [e[0], e[1], e[2]];
        });
      }
      if (Array.isArray(raw.mesh.frames)) {
        lineElems = raw.mesh.frames.map(function (f) { return [f[0], f[1]]; });
      }
      fieldMeta = {
        label: raw.mesh.field_label || "σ_eq (MPa)",
        min: raw.mesh.field_min != null ? Number(raw.mesh.field_min) : 0,
        max: raw.mesh.field_max != null ? Number(raw.mesh.field_max) : 420,
        yield: raw.mesh.field_yield != null ? Number(raw.mesh.field_yield) : null
      };
    }

    // 2. 归一化每步数据（统一提取 values / disp / field / cracks / damage）
    var rawFrames = Array.isArray(raw.frames) ? raw.frames : [];
    var activeLegacyCracks = {};
    var normFrames = rawFrames.map(function (fr, idx) {
      var vals = isV2 && fr.values ? Object.assign({}, fr.values) : {
        P: Number(fr.P || 0), u: Number(fr.u || 0), w: Number(fr.w || 0),
        nc: Number(fr.nc || 0), fs: Number(fr.fs || 0), ec: Number(fr.ec || 0)
      };

      var disp = null;
      if (Array.isArray(fr.disp) && fr.disp.length) {
        disp = fr.disp;
      } else if (Array.isArray(fr.disp10) && fr.disp10.length) {
        disp = decodeDisp10(fr.disp10);
      }

      // 统一裂缝为 3D 空间格式 [x, y, z, w_mm, angle_rad]
      // 注意：2D 平面模型放在 X-Z 平面（y=0，z 为竖向高度），从而与 3D 竖向 Z 轴坐标系完全一致
      var cracks = [];
      if (Array.isArray(fr.cr) && fr.cr.length) {
        for (var ci = 0; ci < fr.cr.length; ci++) {
          var c = fr.cr[ci];
          if (c.length >= 5) {
            cracks.push([Number(c[0]), Number(c[1]), Number(c[2]), Number(c[3]), Number(c[4])]);
          } else {
            // [x_mm, y_height_mm, w_um, deg] -> X-Z 平面 [x, 0, z, w_mm, rad]
            cracks.push([Number(c[0]), 0, Number(c[1]), Number(c[2]) / 1000.0, (Number(c[3]) * Math.PI) / 180.0]);
          }
        }
      } else if (Array.isArray(fr.dc) && Array.isArray(raw.gps)) {
        for (var dj = 0; dj < fr.dc.length; dj++) {
          activeLegacyCracks[fr.dc[dj][0]] = fr.dc[dj][1];
        }
        Object.keys(activeLegacyCracks).forEach(function (gk) {
          var gp = raw.gps[Number(gk)];
          if (gp) {
            cracks.push([Number(gp[0]), 0, Number(gp[1]), Number(activeLegacyCracks[gk]) / 1000.0, (Number(gp[2]) * Math.PI) / 180.0]);
          }
        });
      }

      var damage = [];
      if (Array.isArray(fr.cu)) {
        for (var di = 0; di < fr.cu.length; di++) {
          var dm = fr.cu[di];
          if (dm.length >= 4) damage.push([Number(dm[0]), Number(dm[1]), Number(dm[2]), Number(dm[3])]);
          else damage.push([Number(dm[0]), 0, Number(dm[1]), Number(dm[2] || 1)]);
        }
      }

      return {
        s: fr.s != null ? fr.s : idx,
        stage: fr.stage || ("Step " + (fr.s != null ? fr.s : idx)),
        stage_cls: fr.stage_cls || "",
        values: vals,
        disp: disp,
        field: Array.isArray(fr.field) ? fr.field : null,
        cracks: cracks,
        damage: damage
      };
    });

    interpolateMissingDispField(normFrames);

    // 3. 若数据集仅含 2D 裂缝/损伤而无显式网格，根据真实坐标范围自动合成通用连续体网格（零构件硬编码）
    var hasCracks = normFrames.some(function (f) { return f.cracks.length > 0; });
    if (nodes.length === 0) {
      var allCr = [];
      normFrames.forEach(function (f) { for (var i = 0; i < f.cracks.length; i++) allCr.push(f.cracks[i]); });
      var meta = raw.meta || {};
      var xmin = 0, xmax = Number(meta.L_tot || 0), zmin = 0, zmax = Number(meta.h || 0);
      if (!(xmax > xmin && zmax > zmin) && allCr.length) {
        var cb = computeBBox([], allCr);
        xmin = cb.xmin - cb.dx * 0.05; xmax = cb.xmax + cb.dx * 0.05;
        zmin = Math.min(0, cb.zmin - cb.dz * 0.05); zmax = cb.zmax + cb.dz * 0.15;
      }
      if (!(xmax > xmin)) { xmin = 0; xmax = 4000; }
      if (!(zmax > zmin)) { zmin = 0; zmax = 600; }
      var synthNx = 36, synthNz = 4;
      var synth = synthesizePlanarMeshFromDomain(xmin, xmax, zmin, zmax, synthNx, synthNz);
      nodes = synth.nodes;
      shells = synth.shells;
      fieldMeta = { label: "w (mm)", min: 0.02, max: 0.85, yield: 0.30, isCrack: true };

      // 按支座区间（若有）或全域为合成平面连续体生成平滑挠曲位移场
      var supL = meta.x_sup_L != null ? Number(meta.x_sup_L) : xmin;
      var supR = meta.x_sup_R != null ? Number(meta.x_sup_R) : xmax;
      var spanSup = Math.max(1e-3, supR - supL);
      var spanX = Math.max(1e-3, xmax - xmin);
      normFrames.forEach(function (fr) {
        if (!fr.disp) {
          var uMid = Number(fr.values.u || 0);
          fr.disp = nodes.map(function (n) {
            var t = (n[0] - supL) / spanSup;
            var wDef = (t > 0 && t < 1) ? (-uMid * Math.sin(Math.PI * t)) : 0;
            return [0, 0, wDef];
          });
        }
        if (!fr.field) {
          fr.field = shells.map(function (e) {
            var ecx = 0.25 * (nodes[e[0]][0] + nodes[e[1]][0] + nodes[e[2]][0] + nodes[e[3]][0]);
            var ecz = 0.25 * (nodes[e[0]][2] + nodes[e[1]][2] + nodes[e[2]][2] + nodes[e[3]][2]);
            var maxW = 0;
            for (var ci = 0; ci < fr.cracks.length; ci++) {
              var cr = fr.cracks[ci];
              if (Math.abs(cr[0] - ecx) < spanX / 24 && Math.abs(cr[2] - ecz) < (zmax - zmin) / 3) {
                if (cr[3] > maxW) maxW = cr[3];
              }
            }
            return maxW;
          });
        }
      });
      var synthGrid = { xmin: xmin, xmax: xmax, zmin: zmin, zmax: zmax, nx: synthNx, nz: synthNz };
    }

    var bbox = computeBBox(nodes, []);
    var kc = buildAutoKpisAndCharts(normFrames, raw.kpis, raw.charts);
    var defaultScale = raw.default_def_scale != null ? Number(raw.default_def_scale) : (bbox.isPlanarXZ ? 8 : 3.5);

    return {
      id: raw.id || "GENERIC_NL",
      name: raw.name || "通用非线性分析结果",
      subtitle: raw.subtitle || (shells.length + " 壳单元 · " + lineElems.length + " 杆单元 · " + (hasCracks ? "含空间裂缝场" : "含壳体场量")),
      nodes: nodes,
      shells: shells,
      lineElems: lineElems,
      bbox: bbox,
      meta: raw.meta || null,
      synthGrid: typeof synthGrid !== "undefined" ? synthGrid : null,
      hasCracks: hasCracks,
      fieldMeta: fieldMeta,
      kpis: kc.kpis,
      headerMetrics: Array.isArray(raw.header_metrics) ? raw.header_metrics : null,
      charts: kc.charts,
      codeSummary: raw.code_summary || null,
      defaultDefScale: defaultScale,
      defScaleRange: raw.def_scale_range || [1, 30, 0.5],
      defaultStepIdx: raw.default_step_idx != null ? raw.default_step_idx : Math.floor(normFrames.length * 0.6),
      frames: normFrames
    };
  }

  /* =========================================================================
   * 数据源加载（优先直连 SQLite result.db，再提供本地 JSON 对比）
   * ========================================================================= */
  function getActiveProjectName() {
    try {
      if (global.FrameLab && typeof global.FrameLab.getProjectName === "function") {
        var n = global.FrameLab.getProjectName();
        if (n) return String(n);
      }
    } catch (e) {}
    return "current";
  }

  async function refreshCaseList() {
    var list = [];
    try {
      var proj = getActiveProjectName();
      var r = await fetch("/api/db/result/nl/cases?name=" + encodeURIComponent(proj));
      if (r.ok) {
        var j = await r.json();
        (j.cases || []).forEach(function (c) {
          var cid = c.caseId || c.case_id;
          var steps = c.totalSteps != null ? c.totalSteps : (c.n_steps || 0);
          if (cid) {
            list.push({ id: cid, name: "[DB] " + (c.name || cid) + "（" + steps + "步）", fromDb: true });
          }
        });
      }
    } catch (e) {}

    Object.keys(st.localDatasets).forEach(function (k) {
      list.unshift({ id: k, name: "[导入] " + (st.localDatasets[k].name || k), isLocal: true });
    });

    FALLBACK_JSON_CASES.forEach(function (c) {
      list.push({ id: c.id, name: c.name, url: c.url, fromDb: false });
    });

    st.cases = list;
    var sel = $("osnlg-case-sel");
    if (sel) {
      sel.innerHTML = list.map(function (c) {
        return '<option value="' + c.id + '">' + c.name + '</option>';
      }).join("");
      if (!list.some(function (c) { return c.id === st.activeCaseId; })) {
        st.activeCaseId = list.length ? list[0].id : "";
      }
      sel.value = st.activeCaseId;
    }
    if (st.activeCaseId) await loadCaseDataset(st.activeCaseId);
  }

  async function loadCaseDataset(caseId) {
    stopPlay();
    st.activeCaseId = caseId;
    var sel = $("osnlg-case-sel");
    if (sel && sel.value !== caseId) sel.value = caseId;

    var raw = null;
    if (st.localDatasets[caseId]) {
      raw = st.localDatasets[caseId];
    } else {
      var item = st.cases.find(function (c) { return c.id === caseId; });
      if (item && item.url) {
        try {
          var r = await fetch(item.url);
          if (r.ok) raw = await r.json();
        } catch (e) {}
      } else {
        try {
          var proj = getActiveProjectName();
          var v2r = await fetch("/api/db/result/nl/v2?name=" + encodeURIComponent(proj) + "&case=" + encodeURIComponent(caseId));
          if (v2r.ok) {
            var v2j = await v2r.json();
            if (v2j && v2j.ok && v2j.dataset) raw = v2j.dataset;
          }
        } catch (e) {}
      }
    }

    if (!raw) return;
    st.scene = ingestAnyDataset(raw);
    applySceneDefaults();
    rebuildDynamicPanels();
    syncAllViews();
  }

  function applySceneDefaults() {
    var sc = st.scene;
    if (!sc) return;
    st.defScale = sc.defaultDefScale;
    st.camZoom = 1.0;
    if (sc.bbox.isPlanarXZ) {
      st.defaultAzim = 0;
      st.defaultElev = 0;
    } else {
      st.defaultAzim = -38;
      st.defaultElev = 18;
    }
    st.camAzim = st.defaultAzim;
    st.camElev = st.defaultElev;

    var rng = sc.defScaleRange || [1, 30, 0.5];
    var inp = $("osnlg-def-scale");
    if (inp) {
      inp.min = String(rng[0]);
      inp.max = String(rng[1]);
      inp.step = String(rng[2] || 0.5);
      inp.value = String(st.defScale);
    }
    if ($("osnlg-def-val")) $("osnlg-def-val").textContent = st.defScale + "×";
    st.stepIdx = Math.max(0, Math.min(sc.frames.length - 1, sc.defaultStepIdx));
  }

  /* =========================================================================
   * 原生 WebGL 1.0 硬件 24-bit Z-Buffer 通用渲染器（支持任意 Quad/Tri 壳 + 线框 + 杆件）
   * ========================================================================= */
  var glCtx = {
    inited: false, available: false, gl: null, prog: null,
    aPos: -1, aCol: -1, vboPos: null, vboCol: null,
    triPos: null, triCol: null, linePos: null, lineCol: null, capElems: 0
  };

  function ensureWebGL() {
    if (glCtx.inited) return glCtx.available;
    glCtx.inited = true;
    var c = $("osnlg-gl-canvas");
    if (!c) return false;
    try {
      var opts = { antialias: true, alpha: false, depth: true, preserveDrawingBuffer: true };
      var gl = c.getContext("webgl", opts) || c.getContext("experimental-webgl", opts);
      if (!gl) return false;
      var vs = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(vs, "attribute vec3 aPos; attribute vec3 aCol; varying vec3 vCol; void main(){ gl_Position=vec4(aPos,1.0); vCol=aCol; }");
      gl.compileShader(vs);
      var fs = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(fs, "precision mediump float; varying vec3 vCol; void main(){ gl_FragColor=vec4(vCol,1.0); }");
      gl.compileShader(fs);
      if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS) || !gl.getShaderParameter(fs, gl.COMPILE_STATUS)) return false;
      var prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
      glCtx.gl = gl;
      glCtx.prog = prog;
      glCtx.aPos = gl.getAttribLocation(prog, "aPos");
      glCtx.aCol = gl.getAttribLocation(prog, "aCol");
      glCtx.vboPos = gl.createBuffer();
      glCtx.vboCol = gl.createBuffer();
      glCtx.available = true;
      return true;
    } catch (e) {
      glCtx.available = false;
      return false;
    }
  }

  function ensureGlBuffers(nElems) {
    if (glCtx.capElems >= nElems) return;
    var cap = Math.max(256, nElems);
    glCtx.triPos = new Float32Array(cap * 6 * 3);
    glCtx.triCol = new Float32Array(cap * 6 * 3);
    glCtx.linePos = new Float32Array(cap * 8 * 3);
    glCtx.lineCol = new Float32Array(cap * 8 * 3);
    glCtx.capElems = cap;
  }

  // 通用空间位移插值器：任意 3D/2D 裂缝点、压碎点、荷载点均精确附着在变形后网格上
  function evalDispAt(sc, disp, pt) {
    if (!disp || !disp.length) return [0, 0, 0];
    if (sc.synthGrid) {
      var g = sc.synthGrid;
      var fx = Math.max(0, Math.min(1, (pt[0] - g.xmin) / Math.max(1e-6, g.xmax - g.xmin))) * g.nx;
      var fz = Math.max(0, Math.min(1, (pt[2] - g.zmin) / Math.max(1e-6, g.zmax - g.zmin))) * g.nz;
      var ix = Math.min(g.nx - 1, Math.floor(fx)), iz = Math.min(g.nz - 1, Math.floor(fz));
      var tx = fx - ix, tz = fz - iz;
      var stp = g.nx + 1;
      var i00 = iz * stp + ix, i10 = i00 + 1, i01 = i00 + stp, i11 = i01 + 1;
      var d00 = disp[i00] || [0, 0, 0], d10 = disp[i10] || [0, 0, 0], d01 = disp[i01] || [0, 0, 0], d11 = disp[i11] || [0, 0, 0];
      var w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz;
      return [
        d00[0] * w00 + d10[0] * w10 + d01[0] * w01 + d11[0] * w11,
        d00[1] * w00 + d10[1] * w10 + d01[1] * w01 + d11[1] * w11,
        d00[2] * w00 + d10[2] * w10 + d01[2] * w01 + d11[2] * w11
      ];
    }
    // 任意非结构化 3D 网格：取最近 4 节点反距离加权插值
    var nodes = sc.nodes;
    var best = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var d2 = (n[0] - pt[0]) * (n[0] - pt[0]) + (n[1] - pt[1]) * (n[1] - pt[1]) + (n[2] - pt[2]) * (n[2] - pt[2]);
      if (d2 < 1e-6) return disp[i] || [0, 0, 0];
      if (best.length < 4) {
        best.push([d2, i]);
        best.sort(function (a, b) { return a[0] - b[0]; });
      } else if (d2 < best[3][0]) {
        best[3] = [d2, i];
        best.sort(function (a, b) { return a[0] - b[0]; });
      }
    }
    var sw = 0, ux = 0, uy = 0, uz = 0;
    for (var k = 0; k < best.length; k++) {
      var w = 1.0 / best[k][0];
      var dk = disp[best[k][1]] || [0, 0, 0];
      sw += w; ux += dk[0] * w; uy += dk[1] * w; uz += dk[2] * w;
    }
    return sw > 0 ? [ux / sw, uy / sw, uz / sw] : [0, 0, 0];
  }

  function findCriticalCentroid(scene, defNodes, fr) {
    // 1. 若有裂缝，取最宽前 15% 裂缝的变形后空间重心
    if (fr.cracks && fr.cracks.length) {
      var sortedC = fr.cracks.slice().sort(function (a, b) { return b[3] - a[3]; });
      var takeC = Math.max(1, Math.ceil(sortedC.length * 0.15));
      var sx = 0, sy = 0, sz = 0;
      for (var i = 0; i < takeC; i++) { sx += sortedC[i][0]; sy += sortedC[i][1]; sz += sortedC[i][2]; }
      var rawPt = [sx / takeC, sy / takeC, sz / takeC];
      var d = evalDispAt(scene, fr.disp, rawPt);
      return {
        pt: [rawPt[0] + d[0] * st.defScale, rawPt[1] + d[1] * st.defScale, rawPt[2] + d[2] * st.defScale],
        rawPt: rawPt,
        reason: "最大裂缝集中区 (w=" + sortedC[0][3].toFixed(2) + "mm)"
      };
    }
    // 2. 否则按壳单元场量峰值取前 10% 单元重心
    if (scene.shells.length && fr.field && fr.field.length) {
      var pairs = [];
      for (var ei = 0; ei < scene.shells.length; ei++) {
        pairs.push({ ei: ei, v: Number(fr.field[ei] || 0) });
      }
      pairs.sort(function (a, b) { return b.v - a.v; });
      var takeE = Math.max(1, Math.ceil(pairs.length * 0.12));
      var ex = 0, ey = 0, ez = 0, cnt = 0;
      for (var k = 0; k < takeE; k++) {
        var e = scene.shells[pairs[k].ei];
        for (var m = 0; m < e.length; m++) {
          var p = defNodes[e[m]];
          if (p) { ex += p[0]; ey += p[1]; ez += p[2]; cnt++; }
        }
      }
      if (cnt > 0) {
        var cpt = [ex / cnt, ey / cnt, ez / cnt];
        var vLab = pairs[0].v.toFixed(1) + (scene.fieldMeta && scene.fieldMeta.label && scene.fieldMeta.label.indexOf("MPa") >= 0 ? " MPa" : "");
        return { pt: cpt, rawPt: cpt, reason: "峰值场量局部放大 (" + vLab + ")" };
      }
    }
    var c0 = [scene.bbox.cx, scene.bbox.cy, scene.bbox.cz];
    return { pt: c0, rawPt: c0, reason: "结构中心区" };
  }

  function renderViewportCanvas() {
    var hud = $("osnlg-hud-canvas");
    var glC = $("osnlg-gl-canvas");
    var sc = st.scene;
    if (!hud || !sc) return;
    var wrap = hud.parentElement;
    var dpr = Math.min(2, global.devicePixelRatio || 1);
    var W = Math.max(320, wrap.clientWidth);
    var H = Math.max(200, wrap.clientHeight);
    var pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (hud.width !== pw || hud.height !== ph) { hud.width = pw; hud.height = ph; }
    var ctx = hud.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var T = getThemePalette();

    // 对纯 3D 壳体启用 WebGL 24-bit Z-Buffer；对 2D 平面裂缝连续体用高精度 2D Canvas 保证线条锐利
    var wantGL = !sc.bbox.isPlanarXZ && sc.shells.length > 0;
    var useGL = wantGL && ensureWebGL();
    if (useGL && glC) {
      glC.style.display = "block";
      if (glC.width !== pw || glC.height !== ph) { glC.width = pw; glC.height = ph; }
      var gl = glCtx.gl;
      var bg = hexToRgb01(T.canvasBg);
      gl.disable(gl.SCISSOR_TEST);
      gl.viewport(0, 0, pw, ph);
      gl.clearColor(bg[0], bg[1], bg[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      ctx.clearRect(0, 0, W, H);
    } else {
      if (glC) glC.style.display = "none";
      ctx.fillStyle = T.canvasBg;
      ctx.fillRect(0, 0, W, H);
    }

    hud.style.cursor = sc.bbox.isPlanarXZ ? "default" : (st.dragging3D ? "grabbing" : "grab");
    renderGenericScene(ctx, W, H, T, useGL, dpr);
  }

  function renderGenericScene(ctx, W, H, T, useGL, dpr) {
    var sc = st.scene;
    var fr = sc.frames[st.stepIdx];
    if (!fr) return;

    var nodes = sc.nodes;
    var shells = sc.shells;
    var disp = fr.disp || [];
    var field = fr.field || [];
    var dsc = st.defScale;
    var fm = sc.fieldMeta;
    var fMin = fm.min, fMax = fm.max, fYield = fm.yield;
    var bb = sc.bbox;
    var isVertical = bb.dz > Math.max(bb.dx, bb.dy) * 2.2;
    var isHoriz = bb.dx > Math.max(bb.dy, bb.dz) * 2.2;

    // 变形后节点坐标（通用 3D）与最大位移节点（用于自动峰值位移标注）
    var defNodes = new Array(nodes.length);
    var maxDispMag = 0, maxDispIdx = -1, maxLatMag = 0, maxLatIdx = -1;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i], d = disp[i] || [0, 0, 0];
      defNodes[i] = [n[0] + d[0] * dsc, n[1] + d[1] * dsc, n[2] + d[2] * dsc];
      var mag = Math.hypot(d[0], d[1], d[2]);
      if (mag > maxDispMag) { maxDispMag = mag; maxDispIdx = i; }
      var lat = isVertical ? Math.hypot(d[0], d[1]) : Math.abs(d[2]);
      if (lat > maxLatMag) { maxLatMag = lat; maxLatIdx = i; }
    }

    var az = (st.camAzim * Math.PI) / 180;
    var el = (st.camElev * Math.PI) / 180;
    var cosA = Math.cos(az), sinA = Math.sin(az);
    var cosE = Math.cos(el), sinE = Math.sin(el);

    var center0 = [bb.cx, bb.cy, bb.cz];
    function rotRel(p, cen) {
      var x = p[0] - cen[0], y = p[1] - cen[1], z = p[2] - cen[2];
      var x1 = x * cosA - y * sinA;
      var y1 = x * sinA + y * cosA;
      var sy = z * cosE - y1 * sinE;
      var depth = y1 * cosE + z * sinE;
      return [x1, sy, depth];
    }

    function computeProjSpan(nodeList, cen) {
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (var k = 0; k < nodeList.length; k++) {
        var rp = rotRel(nodeList[k], cen);
        if (rp[0] < minX) minX = rp[0]; if (rp[0] > maxX) maxX = rp[0];
        if (rp[1] < minY) minY = rp[1]; if (rp[1] > maxY) maxY = rp[1];
      }
      return {
        spanX: Math.max(1e-3, maxX - minX),
        spanY: Math.max(1e-3, maxY - minY),
        midX: 0.5 * (minX + maxX),
        midY: 0.5 * (minY + maxY)
      };
    }

    var fullSpan = computeProjSpan(defNodes, center0);
    var maxDepth = Math.max(2000, bb.diag * 2.5);

    // 通用空间 ROI 过滤器（让右侧局部放大框精准裁剪并留出呼吸边距，不顶边不拥挤）
    function buildRoiFilter(critPt) {
      if (isVertical) {
        var halfZ = bb.dz * 0.24;
        var z0 = Math.max(bb.zmin, Math.min(bb.zmax - halfZ * 2, critPt[2] - halfZ));
        var z1 = z0 + halfZ * 2;
        var roiCenter = [critPt[0], critPt[1], 0.5 * (z0 + z1)];
        return {
          center: roiCenter,
          keepElem: function (e) {
            var p = defNodes[e[0]], p2 = defNodes[e[2] != null ? e[2] : e[1]];
            if (!p || !p2) return false;
            var zm = 0.5 * (p[2] + p2[2]);
            return zm >= z0 && zm <= z1;
          },
          keepPt: function (p) { return p[2] >= z0 - halfZ * 0.1 && p[2] <= z1 + halfZ * 0.1; },
          axisEnds: [[bb.cx, bb.cy, z0 - bb.dz * 0.04], [bb.cx, bb.cy, z1 + bb.dz * 0.04]]
        };
      }
      if (isHoriz) {
        var halfX = bb.dx * 0.26;
        var x0 = Math.max(bb.xmin, Math.min(bb.xmax - halfX * 2, critPt[0] - halfX));
        var x1 = x0 + halfX * 2;
        return {
          center: [0.5 * (x0 + x1), critPt[1], critPt[2]],
          keepElem: function (e) {
            var p = defNodes[e[0]], p2 = defNodes[e[2] != null ? e[2] : e[1]];
            if (!p || !p2) return false;
            var xm = 0.5 * (p[0] + p2[0]);
            return xm >= x0 && xm <= x1;
          },
          keepPt: function (p) { return p[0] >= x0 && p[0] <= x1; },
          axisEnds: null
        };
      }
      var rad = bb.maxSpan * 0.30;
      return {
        center: critPt,
        keepElem: function (e) {
          var p = defNodes[e[0]];
          return p && Math.hypot(p[0] - critPt[0], p[1] - critPt[1], p[2] - critPt[2]) <= rad;
        },
        keepPt: function (p) { return Math.hypot(p[0] - critPt[0], p[1] - critPt[1], p[2] - critPt[2]) <= rad; },
        axisEnds: null
      };
    }

    function drawViewport(rect, focusCenter, roi, titleText) {
      var vx = rect.x, vy = rect.y, vw = rect.w, vh = rect.h;
      var cx = vx + vw * 0.50;
      var cy = vy + vh * 0.52;

      var activeElems = [];
      var roiNodes = [];
      for (var ei0 = 0; ei0 < shells.length; ei0++) {
        if (!roi || roi.keepElem(shells[ei0])) {
          activeElems.push(ei0);
          var ee = shells[ei0];
          for (var vi0 = 0; vi0 < ee.length; vi0++) {
            if (defNodes[ee[vi0]]) roiNodes.push(defNodes[ee[vi0]]);
          }
        }
      }
      var sp = (roi && roiNodes.length >= 4) ? computeProjSpan(roiNodes, focusCenter) : fullSpan;
      var padX = rect.framed ? 48 : (bb.isPlanarXZ ? 52 : 44);
      var padY = rect.framed ? 56 : (bb.isPlanarXZ ? 78 : 66);
      var fillRatio = rect.framed ? 0.84 : (bb.isPlanarXZ ? 0.92 : 0.88);
      var fitScale = Math.min((vw - padX) / sp.spanX, (vh - padY) / sp.spanY) * fillRatio * st.camZoom;

      // 让局部 ROI 居中对齐
      var offX = -sp.midX * fitScale;
      var offY = sp.midY * fitScale;

      function proj(p) {
        var r = rotRel(p, focusCenter);
        return [cx + offX + r[0] * fitScale, cy + offY - r[1] * fitScale, r[2]];
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(vx, vy, vw, vh);
      ctx.clip();

      if (rect.framed && !useGL) {
        ctx.fillStyle = T.insetBg;
        ctx.fillRect(vx, vy, vw, vh);
      }

      // 1) 未变形参考轮廓/轴线（平面结构画原始外包轮廓，细长3D结构画主轴虚线+底端基准线）
      if (st.showRefOutline) {
        ctx.strokeStyle = T.refDash;
        ctx.lineWidth = 1.15;
        ctx.setLineDash([5, 3]);
        if (bb.isPlanarXZ && !rect.framed) {
          var r0 = proj([bb.xmin, 0, bb.zmax]), r1 = proj([bb.xmax, 0, bb.zmax]);
          var r2 = proj([bb.xmax, 0, bb.zmin]), r3 = proj([bb.xmin, 0, bb.zmin]);
          ctx.beginPath();
          ctx.moveTo(r0[0], r0[1]); ctx.lineTo(r1[0], r1[1]);
          ctx.lineTo(r2[0], r2[1]); ctx.lineTo(r3[0], r3[1]);
          ctx.closePath();
          ctx.stroke();
        } else if (isVertical) {
          var ends = (roi && roi.axisEnds) ? roi.axisEnds : [[bb.cx, bb.cy, bb.zmin], [bb.cx, bb.cy, bb.zmax]];
          var a0 = proj(ends[0]), a1 = proj(ends[1]);
          ctx.beginPath();
          ctx.moveTo(a0[0], a0[1]); ctx.lineTo(a1[0], a1[1]);
          ctx.stroke();
          if (!rect.framed) {
            ctx.setLineDash([]);
            var bL = proj([bb.cx - bb.dx * 0.72, bb.cy - bb.dy * 0.72, bb.zmin]);
            var bR = proj([bb.cx + bb.dx * 0.72, bb.cy + bb.dy * 0.72, bb.zmin]);
            ctx.strokeStyle = T.supportStroke;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(bL[0], bL[1]); ctx.lineTo(bR[0], bR[1]);
            ctx.stroke();
          }
        }
        ctx.setLineDash([]);
      }

      // 2) 壳单元 / 连续体渲染
      if (st.showShells && activeElems.length) {
        if (useGL) {
          drawShellsWebGL(
            W, H, dpr, rect, defNodes, shells, activeElems, field,
            focusCenter, fitScale, offX, offY, cosA, sinA, cosE, sinE, maxDepth,
            fMin, fMax, fYield, T, sc.hasCracks
          );
        } else if (sc.hasCracks && sc.synthGrid) {
          // 含裂缝的平面连续体：先画干净中性混凝土底色与清晰外轮廓，避免彩色色块淹没裂缝线条
          var g = sc.synthGrid, stp = g.nx + 1;
          ctx.beginPath();
          for (var ix1 = 0; ix1 <= g.nx; ix1++) {
            var ptT = proj(defNodes[g.nz * stp + ix1]);
            if (ix1 === 0) ctx.moveTo(ptT[0], ptT[1]); else ctx.lineTo(ptT[0], ptT[1]);
          }
          for (var ix2 = g.nx; ix2 >= 0; ix2--) {
            var ptB = proj(defNodes[ix2]);
            ctx.lineTo(ptB[0], ptB[1]);
          }
          ctx.closePath();
          ctx.fillStyle = T.meshFill;
          ctx.fill();

          // 轻柔内部网格线（仅作空间标尺，不喧宾夺主）
          if (st.showMeshEdges) {
            ctx.strokeStyle = T.softGrid;
            ctx.lineWidth = 0.7;
            for (var k0 = 0; k0 < activeElems.length; k0++) {
              var eg = shells[activeElems[k0]];
              var g0 = proj(defNodes[eg[0]]), g1 = proj(defNodes[eg[1]]), g2 = proj(defNodes[eg[2]]), g3 = proj(defNodes[eg[3]]);
              ctx.beginPath();
              ctx.moveTo(g0[0], g0[1]); ctx.lineTo(g1[0], g1[1]);
              ctx.lineTo(g2[0], g2[1]); ctx.lineTo(g3[0], g3[1]);
              ctx.closePath();
              ctx.stroke();
            }
          }
          // 清晰变形外轮廓线
          ctx.beginPath();
          for (var ox1 = 0; ox1 <= g.nx; ox1++) {
            var opT = proj(defNodes[g.nz * stp + ox1]);
            if (ox1 === 0) ctx.moveTo(opT[0], opT[1]); else ctx.lineTo(opT[0], opT[1]);
          }
          for (var ox2 = g.nx; ox2 >= 0; ox2--) {
            var opB = proj(defNodes[ox2]);
            ctx.lineTo(opB[0], opB[1]);
          }
          ctx.closePath();
          ctx.strokeStyle = T.meshStroke;
          ctx.lineWidth = 1.45;
          ctx.stroke();
        } else {
          // 通用 2D Painter 回退渲染器
          var quads = [];
          for (var qi0 = 0; qi0 < activeElems.length; qi0++) {
            var ei = activeElems[qi0];
            var e = shells[ei];
            var p0 = defNodes[e[0]], p1 = defNodes[e[1]], p2 = defNodes[e[2]], p3 = defNodes[e[3] != null ? e[3] : e[2]];
            if (!p0 || !p1 || !p2 || !p3) continue;
            var q0 = proj(p0), q1 = proj(p1), q2 = proj(p2), q3 = proj(p3);
            var ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
            var vx2 = p3[0] - p0[0], vy2 = p3[1] - p0[1], vz2 = p3[2] - p0[2];
            var nx = uy * vz2 - uz * vy2, ny = uz * vx2 - ux * vz2, nz = ux * vy2 - uy * vx2;
            var nl = Math.hypot(nx, ny, nz) || 1;
            var shade = bb.isPlanarXZ ? 1.0 : (0.78 + 0.28 * Math.abs((nx * 0.45 + ny * 0.72 + nz * 0.52) / nl));
            quads.push({ pts: [q0, q1, q2, q3], d: (q0[2] + q1[2] + q2[2] + q3[2]) * 0.25, val: field[ei] || 0, shade: shade });
          }
          quads.sort(function (a, b) { return a.d - b.d; });
          for (var qi = 0; qi < quads.length; qi++) {
            var q = quads[qi];
            ctx.beginPath();
            ctx.moveTo(q.pts[0][0], q.pts[0][1]);
            ctx.lineTo(q.pts[1][0], q.pts[1][1]);
            ctx.lineTo(q.pts[2][0], q.pts[2][1]);
            ctx.lineTo(q.pts[3][0], q.pts[3][1]);
            ctx.closePath();
            ctx.fillStyle = sc.hasCracks ? T.meshFill : sampleColorRGB(q.val, fMin, fMax, T.cbStops, q.shade);
            ctx.fill();
            if (st.showMeshEdges) {
              ctx.strokeStyle = (!sc.hasCracks && fYield != null && q.val >= fYield) ? T.refDanger : T.meshEdge;
              ctx.lineWidth = (!sc.hasCracks && fYield != null && q.val >= fYield) ? 0.85 : 0.5;
              ctx.stroke();
            }
          }
        }
      }

      // 3) 1D 杆件单元（Frame）
      if (st.showFrames && sc.lineElems.length) {
        ctx.strokeStyle = T.frameColor;
        ctx.lineWidth = 2.2;
        for (var fi = 0; fi < sc.lineElems.length; fi++) {
          var fe = sc.lineElems[fi];
          var pa = defNodes[fe[0]], pb = defNodes[fe[1]];
          if (!pa || !pb) continue;
          var qa = proj(pa), qb = proj(pb);
          ctx.beginPath();
          ctx.moveTo(qa[0], qa[1]); ctx.lineTo(qb[0], qb[1]);
          ctx.stroke();
        }
      }

      // 4) 压碎/屈服损伤区（精确叠加变形位移场，绝不悬浮脱离构件）
      if (st.showDamage && fr.damage && fr.damage.length) {
        var bwPx = Math.max(5, 82 * fitScale);
        var bhPx = Math.max(4, 56 * fitScale);
        for (var di = 0; di < fr.damage.length; di++) {
          var dm = fr.damage[di];
          var dOff = evalDispAt(sc, disp, [dm[0], dm[1], dm[2]]);
          var dPt = [dm[0] + dOff[0] * dsc, dm[1] + dOff[1] * dsc, dm[2] + dOff[2] * dsc];
          if (roi && !roi.keepPt(dPt)) continue;
          var dp = proj(dPt);
          ctx.fillStyle = dm[3] >= 2 ? T.crushFill : T.yieldFill;
          ctx.fillRect(dp[0] - bwPx * 0.5, dp[1] - bhPx * 0.5, bwPx, bhPx);
          if (dm[3] >= 2) {
            ctx.strokeStyle = T.crushStroke;
            ctx.lineWidth = 0.85;
            ctx.strokeRect(dp[0] - bwPx * 0.5, dp[1] - bhPx * 0.5, bwPx, bhPx);
          }
        }
      }

      // 5) 空间裂缝线段（精确叠加变形位移场，线条清晰锐利）
      if (st.showCracks && fr.cracks && fr.cracks.length) {
        var minW = st.minCrackMm;
        for (var ci = 0; ci < fr.cracks.length; ci++) {
          var cr = fr.cracks[ci];
          var wMm = cr[3];
          if (wMm < minW) continue;
          var cOff = evalDispAt(sc, disp, [cr[0], cr[1], cr[2]]);
          var cBase = [cr[0] + cOff[0] * dsc, cr[1] + cOff[1] * dsc, cr[2] + cOff[2] * dsc];
          if (roi && !roi.keepPt(cBase)) continue;
          var ang = cr[4];
          var halfL = Math.min(54, 18 + 28 * Math.min(1, wMm / 0.6)) * 0.9;
          var dx = Math.cos(ang) * halfL;
          var dz = Math.sin(ang) * halfL;
          var cp1 = proj([cBase[0] - dx, cBase[1], cBase[2] - dz]);
          var cp2 = proj([cBase[0] + dx, cBase[1], cBase[2] + dz]);
          ctx.strokeStyle = sampleColorRGB(wMm, 0.02, 0.85, T.cbStops, 1.0);
          ctx.lineWidth = Math.max(1.15, Math.min(3.5, 1.05 + wMm * 3.1));
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(cp1[0], cp1[1]); ctx.lineTo(cp2[0], cp2[1]);
          ctx.stroke();
        }
      }

      // 6) 通用数据驱动工程标注（仅主视图：支座、荷载箭头、最大位移引导线）
      if (!rect.framed) {
        var m = sc.meta;
        // 6a. 2D 支座与加载点箭头（由 meta 坐标驱动）
        if (m && m.x_sup_L != null && m.x_sup_R != null && bb.isPlanarXZ) {
          [Number(m.x_sup_L), Number(m.x_sup_R)].forEach(function (xs) {
            var spPt = proj([xs, 0, bb.zmin]);
            ctx.fillStyle = T.supportFill;
            ctx.strokeStyle = T.supportStroke;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(spPt[0], spPt[1]);
            ctx.lineTo(spPt[0] - 7, spPt[1] + 13);
            ctx.lineTo(spPt[0] + 7, spPt[1] + 13);
            ctx.closePath();
            ctx.fill(); ctx.stroke();
          });
        }
        if (m && m.x_load_L != null && m.x_load_R != null && bb.isPlanarXZ && (fr.values.P || 0) > 0.1) {
          var halfP = ((fr.values.P || 0) * 0.5).toFixed(1) + " kN";
          [Number(m.x_load_L), Number(m.x_load_R)].forEach(function (xl) {
            var lOff = evalDispAt(sc, disp, [xl, 0, bb.zmax]);
            var lp = proj([xl + lOff[0] * dsc, 0, bb.zmax + lOff[2] * dsc]);
            ctx.strokeStyle = T.loadArrow;
            ctx.fillStyle = T.loadArrow;
            ctx.lineWidth = 2.0;
            ctx.beginPath();
            ctx.moveTo(lp[0], lp[1] - 24); ctx.lineTo(lp[0], lp[1] - 3);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(lp[0], lp[1] - 2);
            ctx.lineTo(lp[0] - 4.5, lp[1] - 9);
            ctx.lineTo(lp[0] + 4.5, lp[1] - 9);
            ctx.closePath();
            ctx.fill();
            ctx.font = "bold 10.5px 'Segoe UI',sans-serif";
            ctx.textAlign = "center";
            ctx.fillText("P/2=" + halfP, lp[0], lp[1] - 28);
          });
        }
        // 6b. 3D 竖向构件顶部轴压力箭头（由 values.N 驱动）
        if (isVertical && (fr.values.N || 0) > 0.1) {
          var uzVal = Number(fr.values.uz || 0);
          var pTopDef = proj([bb.cx, bb.cy, bb.zmax - uzVal * dsc]);
          var arrY0 = Math.max(vy + 22, pTopDef[1] - 32);
          var arrY1 = pTopDef[1] - 4;
          ctx.strokeStyle = T.loadArrow;
          ctx.fillStyle = T.loadArrow;
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.moveTo(pTopDef[0], arrY0); ctx.lineTo(pTopDef[0], arrY1);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(pTopDef[0], arrY1);
          ctx.lineTo(pTopDef[0] - 4.5, arrY1 - 7);
          ctx.lineTo(pTopDef[0] + 4.5, arrY1 - 7);
          ctx.closePath();
          ctx.fill();
          ctx.font = "bold 11px 'Segoe UI','Microsoft YaHei',sans-serif";
          ctx.textAlign = "left";
          ctx.fillText("N = " + Number(fr.values.N).toFixed(1) + " kN", pTopDef[0] + 8, arrY0 + 10);
        }
        // 6c. 自动最大位移引导线（拓扑无关，自动寻找最大侧移/挠度节点）
        var pickIdx = maxLatIdx >= 0 ? maxLatIdx : maxDispIdx;
        var pickVal = maxLatIdx >= 0 ? maxLatMag : maxDispMag;
        if (pickIdx >= 0 && pickVal > 0.5) {
          var qOrig = proj(nodes[pickIdx]);
          var qDef = proj(defNodes[pickIdx]);
          ctx.strokeStyle = T.refDanger;
          ctx.lineWidth = 1.35;
          ctx.setLineDash([3, 2]);
          ctx.beginPath();
          ctx.moveTo(qOrig[0], qOrig[1]); ctx.lineTo(qDef[0], qDef[1]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = T.refDanger;
          ctx.font = "bold 10.5px 'Segoe UI',sans-serif";
          if (isVertical) {
            var zPick = nodes[pickIdx][2], zBand = Math.max(bb.dz * 0.12, 1e-3);
            var rightEdgeX = Math.max(qOrig[0], qDef[0]);
            for (var rj = 0; rj < defNodes.length; rj++) {
              if (Math.abs(nodes[rj][2] - zPick) <= zBand) {
                var rp = proj(defNodes[rj]);
                if (rp[0] > rightEdgeX) rightEdgeX = rp[0];
              }
            }
            ctx.textAlign = "left";
            var dLab = fr.values.dy != null ? ("δy = " + Number(fr.values.dy).toFixed(1) + " mm") : ("δ = " + pickVal.toFixed(1) + " mm");
            ctx.fillText(dLab, rightEdgeX + 8, (qOrig[1] + qDef[1]) * 0.5 + 3);
          } else {
            ctx.textAlign = "center";
            var uLab = fr.values.u != null ? ("Δ = " + Number(fr.values.u).toFixed(2) + " mm") : ("Δ = " + pickVal.toFixed(2) + " mm");
            ctx.fillText(uLab, qDef[0], Math.max(qOrig[1], qDef[1]) + 14);
          }
        }
      }

      // 7) 视图标题
      if (titleText) {
        ctx.fillStyle = T.tx2;
        ctx.font = "600 10.5px 'Segoe UI','Microsoft YaHei',sans-serif";
        ctx.textAlign = "left";
        ctx.fillText(titleText, vx + 10, vy + 16);
      }

      // 8) 左下角 3D 坐标轴 Triad（仅 3D 非平面主视图）
      if (!rect.framed && !bb.isPlanarXZ) {
        var tx0 = vx + 26, ty0 = vy + vh - 24, tLen = 18;
        var axes = [
          { v: [1, 0, 0], c: "#ef4444", l: "X" },
          { v: [0, 1, 0], c: "#22c55e", l: "Y" },
          { v: [0, 0, 1], c: "#3b82f6", l: "Z" }
        ];
        axes.forEach(function (ax) {
          var r = rotRel(ax.v, [0, 0, 0]);
          ctx.strokeStyle = ax.c; ctx.fillStyle = ax.c; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(tx0, ty0); ctx.lineTo(tx0 + r[0] * tLen, ty0 - r[1] * tLen); ctx.stroke();
          ctx.font = "bold 9px 'Segoe UI',sans-serif";
          ctx.fillText(ax.l, tx0 + r[0] * (tLen + 7) - 3, ty0 - r[1] * (tLen + 7) + 3);
        });
      }

      ctx.restore();
      if (rect.framed) {
        ctx.strokeStyle = T.plotBd;
        ctx.lineWidth = 1;
        ctx.strokeRect(vx, vy, vw, vh);
      }
    }

    var cbZoneW = 68;
    var availW = W - cbZoneW - 16;
    if (st.showCriticalZoom && availW > 520) {
      var leftW = Math.round(availW * 0.58);
      var rightW = availW - leftW - 10;
      var crit = findCriticalCentroid(sc, defNodes, fr);
      var roi = buildRoiFilter(crit.pt);
      drawViewport(
        { x: 8, y: 6, w: leftW, h: H - 28, framed: false },
        center0, null,
        "整体视图（" + sc.nodes.length + " 节点 · " + sc.shells.length + " 单元 · 放大 " + st.defScale + "×）"
      );
      drawViewport(
        { x: 8 + leftW + 10, y: 10, w: rightW, h: H - 34, framed: true },
        roi.center, roi,
        "自动关键区放大：" + crit.reason
      );
    } else {
      drawViewport(
        { x: 8, y: 6, w: availW, h: H - 28, framed: false },
        center0, null,
        "整体视图（" + sc.nodes.length + " 节点 · " + sc.shells.length + " 单元 · 放大 " + st.defScale + "×）"
      );
    }

    // 右侧通用色标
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

    if (fYield != null && fYield >= fMin && fYield <= fMax) {
      var yFy = cbY + cbH * (1 - (fYield - fMin) / Math.max(1e-6, fMax - fMin));
      ctx.strokeStyle = T.tx1;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cbX - 3, yFy); ctx.lineTo(cbX + cbW + 3, yFy);
      ctx.stroke();
      ctx.fillStyle = T.refDanger;
      ctx.font = "bold 9.5px 'Segoe UI',sans-serif";
      ctx.textAlign = "left";
      var yTag = fm.isCrack ? ("lim=" + fYield.toFixed(2)) : ("fy=" + Math.round(fYield));
      ctx.fillText(yTag, cbX + 15, yFy + 3);
    }

    ctx.fillStyle = T.tx2;
    ctx.font = "9.5px 'Segoe UI',sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(fMax >= 10 ? String(Math.round(fMax)) : fMax.toFixed(2), cbX + 15, cbY + 6);
    ctx.fillText(fMin === 0 ? "0" : (fMin >= 10 ? String(Math.round(fMin)) : fMin.toFixed(2)), cbX + 15, cbY + cbH);
    ctx.textAlign = "center";
    ctx.fillText(fm.label || "场量", cbX + 6, cbY - 8);

    // 底部状态行 / 图例
    ctx.textAlign = "left";
    ctx.font = "10px 'Segoe UI','Microsoft YaHei',sans-serif";
    if (sc.hasCracks) {
      ctx.fillStyle = T.crushFill; ctx.fillRect(14, H - 17, 9, 9);
      ctx.fillStyle = T.tx2; ctx.fillText("混凝土压碎 (εc≤-3.3‰)", 27, H - 9);
      ctx.fillStyle = T.yieldFill; ctx.fillRect(156, H - 17, 9, 9);
      ctx.fillStyle = T.tx2; ctx.fillText("受压屈服", 169, H - 9);
      ctx.fillStyle = T.tx3;
      ctx.fillText("· 通用渲染（变形放大 " + st.defScale + "× · 滚轮缩放）", 222, H - 9);
    } else {
      ctx.fillStyle = T.tx3;
      ctx.fillText(
        "通用渲染：" + (useGL ? "WebGL GPU 24-bit Z-Buffer" : "2D Canvas 回退") +
        " · 拖拽旋转 / 滚轮缩放（方位 " + Math.round(st.camAzim) + "° / 仰角 " + Math.round(st.camElev) + "° / 缩放 " + st.camZoom.toFixed(1) + "×）",
        14, H - 8
      );
    }
  }

  function drawShellsWebGL(W, H, dpr, rect, defNodes, shells, activeElems, field, focusCenter, fitScale, offX, offY, cosA, sinA, cosE, sinE, maxDepth, fMin, fMax, fYield, T, hasCracks) {
    var gl = glCtx.gl;
    var vx = rect.x, vy = rect.y, vw = rect.w, vh = rect.h;
    var gx = Math.round(vx * dpr), gy = Math.round((H - vy - vh) * dpr);
    var gw = Math.max(1, Math.round(vw * dpr)), gh = Math.max(1, Math.round(vh * dpr));

    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(gx, gy, gw, gh);
    gl.viewport(gx, gy, gw, gh);
    if (rect.framed) {
      var bg = hexToRgb01(T.insetBg);
      gl.clearColor(bg[0], bg[1], bg[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    } else {
      gl.clear(gl.DEPTH_BUFFER_BIT);
    }

    ensureGlBuffers(activeElems.length);
    var triPos = glCtx.triPos, triCol = glCtx.triCol;
    var linePos = glCtx.linePos, lineCol = glCtx.lineCol;
    var tIdx = 0, lIdx = 0;

    var invHalfW = 2.0 / Math.max(1, vw);
    var invHalfH = 2.0 / Math.max(1, vh);
    var invDepth = 1.0 / maxDepth;
    var xBias = offX * invHalfW;
    var yBias = -0.04 - offY * invHalfH;
    var baseRgb = hexToRgb01(T.meshFill);
    var edgeNorm = T.light ? [0.16, 0.22, 0.30] : [0.10, 0.12, 0.16];
    var edgeYield = T.light ? [0.55, 0.12, 0.12] : [0.96, 0.76, 0.76];
    var rgbTmp = [0, 0, 0];
    var q0 = [0, 0, 0], q1 = [0, 0, 0], q2 = [0, 0, 0], q3 = [0, 0, 0];
    var isPlanar = st.scene && st.scene.bbox && st.scene.bbox.isPlanarXZ;

    function toNdc(p, out) {
      var x = p[0] - focusCenter[0], y = p[1] - focusCenter[1], z = p[2] - focusCenter[2];
      var x1 = x * cosA - y * sinA;
      var y1 = x * sinA + y * cosA;
      var sy = z * cosE - y1 * sinE;
      var depth = y1 * cosE + z * sinE;
      out[0] = (x1 * fitScale) * invHalfW + xBias;
      out[1] = (sy * fitScale) * invHalfH + yBias;
      out[2] = Math.max(-0.98, Math.min(0.98, -depth * invDepth));
    }

    for (var ai = 0; ai < activeElems.length; ai++) {
      var ei = activeElems[ai];
      var e = shells[ei];
      var p0 = defNodes[e[0]], p1 = defNodes[e[1]], p2 = defNodes[e[2]], p3 = defNodes[e[3] != null ? e[3] : e[2]];
      if (!p0 || !p1 || !p2 || !p3) continue;

      var shade = 1.0;
      if (!isPlanar) {
        var ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
        var vx2 = p3[0] - p0[0], vy2 = p3[1] - p0[1], vz2 = p3[2] - p0[2];
        var nx = uy * vz2 - uz * vy2, ny = uz * vx2 - ux * vz2, nz = ux * vy2 - uy * vx2;
        var nl = Math.hypot(nx, ny, nz) || 1;
        shade = 0.78 + 0.28 * Math.abs((nx * 0.45 + ny * 0.72 + nz * 0.52) / nl);
      }

      var val = field[ei] != null ? field[ei] : 0;
      if (hasCracks) {
        rgbTmp[0] = baseRgb[0]; rgbTmp[1] = baseRgb[1]; rgbTmp[2] = baseRgb[2];
      } else {
        sampleColorRGB01(val, fMin, fMax, T.cbStops, shade, rgbTmp, 0);
      }

      toNdc(p0, q0); toNdc(p1, q1); toNdc(p2, q2); toNdc(p3, q3);
      var verts = e.length >= 4 ? [q0, q1, q2, q0, q2, q3] : [q0, q1, q2];
      for (var vi = 0; vi < verts.length; vi++) {
        var v = verts[vi];
        triPos[tIdx] = v[0]; triPos[tIdx + 1] = v[1]; triPos[tIdx + 2] = v[2];
        triCol[tIdx] = rgbTmp[0]; triCol[tIdx + 1] = rgbTmp[1]; triCol[tIdx + 2] = rgbTmp[2];
        tIdx += 3;
      }

      if (st.showMeshEdges) {
        var ec = (!hasCracks && fYield != null && val >= fYield) ? edgeYield : edgeNorm;
        var ev = e.length >= 4 ? [q0, q1, q1, q2, q2, q3, q3, q0] : [q0, q1, q1, q2, q2, q0];
        for (var li = 0; li < ev.length; li++) {
          var lv = ev[li];
          linePos[lIdx] = lv[0]; linePos[lIdx + 1] = lv[1]; linePos[lIdx + 2] = lv[2];
          lineCol[lIdx] = ec[0]; lineCol[lIdx + 1] = ec[1]; lineCol[lIdx + 2] = ec[2];
          lIdx += 3;
        }
      }
    }

    gl.useProgram(glCtx.prog);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);

    if (tIdx > 0) {
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1.0, 1.0);
      gl.bindBuffer(gl.ARRAY_BUFFER, glCtx.vboPos);
      gl.bufferData(gl.ARRAY_BUFFER, triPos.subarray(0, tIdx), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(glCtx.aPos);
      gl.vertexAttribPointer(glCtx.aPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, glCtx.vboCol);
      gl.bufferData(gl.ARRAY_BUFFER, triCol.subarray(0, tIdx), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(glCtx.aCol);
      gl.vertexAttribPointer(glCtx.aCol, 3, gl.FLOAT, false, 0, 0);

      gl.drawArrays(gl.TRIANGLES, 0, tIdx / 3);
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }

    if (st.showMeshEdges && lIdx > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, glCtx.vboPos);
      gl.bufferData(gl.ARRAY_BUFFER, linePos.subarray(0, lIdx), gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(glCtx.aPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, glCtx.vboCol);
      gl.bufferData(gl.ARRAY_BUFFER, lineCol.subarray(0, lIdx), gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(glCtx.aCol, 3, gl.FLOAT, false, 0, 0);

      gl.drawArrays(gl.LINES, 0, lIdx / 3);
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  /* =========================================================================
   * 通用 SVG 联动曲线渲染器
   * ========================================================================= */
  function renderChart(idx) {
    var svg = $("osnlg-svg-c" + idx);
    var sc = st.scene;
    if (!svg || !sc || !sc.charts || !sc.charts[idx]) return;
    var spec = sc.charts[idx];
    var T = getThemePalette();
    var frames = sc.frames;
    var isDual = !!spec.y2_key;
    var B = { W: 360, H: 210, pL: 44, pR: isDual ? 38 : 16, pT: 16, pB: 30 };

    function fv(fr, k) { return Number((fr.values && fr.values[k]) || 0); }
    var maxX = spec.x_max || Math.max(1e-3, Math.max.apply(null, frames.map(function (f) { return fv(f, spec.x_key); })) * 1.06);
    var maxY = spec.y_max || Math.max(1e-3, Math.max.apply(null, frames.map(function (f) { return fv(f, spec.y_key); })) * 1.12);
    (spec.ref_lines || []).forEach(function (rl) { if ((rl.axis || 1) === 1 && rl.v > maxY * 0.96) maxY = rl.v * 1.08; });
    var maxY2 = isDual ? (spec.y2_max || Math.max(1e-3, Math.max.apply(null, frames.map(function (f) { return fv(f, spec.y2_key); })) * 1.15)) : 1;

    var sx = function (v) { return B.pL + (Math.max(0, v) / maxX) * (B.W - B.pL - B.pR); };
    var sy1 = function (v) { return B.H - B.pB - (Math.min(maxY, Math.max(0, v)) / maxY) * (B.H - B.pT - B.pB); };
    var sy2 = function (v) { return B.H - B.pB - (Math.min(maxY2, Math.max(0, v)) / maxY2) * (B.H - B.pT - B.pB); };

    var cMap = { curvePD: T.curve1, curvePW: T.curve2, curveFs: T.curve1, curveEc: T.curve4, curve1: T.curve1, curve2: T.curve2, curve3: T.curve3, curve4: T.curve4 };
    var c1 = cMap[spec.color] || T.curve1;
    var c2 = cMap[spec.color2] || T.curve4;

    var all1 = frames.map(function (f) { return sx(fv(f, spec.x_key)).toFixed(1) + "," + sy1(fv(f, spec.y_key)).toFixed(1); }).join(" ");
    var cur1 = frames.slice(0, st.stepIdx + 1).map(function (f) { return sx(fv(f, spec.x_key)).toFixed(1) + "," + sy1(fv(f, spec.y_key)).toFixed(1); }).join(" ");
    var cur = frames[st.stepIdx];
    var cx = sx(fv(cur, spec.x_key)), cy1 = sy1(fv(cur, spec.y_key));

    var readEl = $("osnlg-c" + idx + "-read");
    if (readEl) {
      readEl.textContent = isDual
        ? (fmtVal(fv(cur, spec.y_key), spec.y_digits || 1) + " · " + fmtVal(fv(cur, spec.y2_key), spec.y2_digits || 1) + (spec.y2_unit || ""))
        : (fmtVal(fv(cur, spec.x_key), spec.x_digits || 2) + " · " + fmtVal(fv(cur, spec.y_key), spec.y_digits || 1));
    }

    var s = '<rect x="' + B.pL + '" y="' + B.pT + '" width="' + (B.W - B.pL - B.pR) + '" height="' + (B.H - B.pT - B.pB) + '" fill="' + T.plotBg + '" stroke="' + T.plotBd + '"/>';
    for (var gi = 1; gi <= 3; gi++) {
      var gy = B.H - B.pB - (gi / 4) * (B.H - B.pT - B.pB);
      s += '<line x1="' + B.pL + '" y1="' + gy.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + gy.toFixed(1) + '" stroke="' + T.grid + '" stroke-width="0.9"/>';
    }
    s += '<line x1="' + B.pL + '" y1="' + B.pT + '" x2="' + B.pL + '" y2="' + (B.H - B.pB) + '" stroke="' + T.axis + '"/>' +
         '<line x1="' + B.pL + '" y1="' + (B.H - B.pB) + '" x2="' + (B.W - B.pR) + '" y2="' + (B.H - B.pB) + '" stroke="' + T.axis + '"/>' +
         '<text x="' + (B.pL - 5) + '" y="' + (B.pT + 6) + '" text-anchor="end" fill="' + T.tx3 + '" font-size="9">' + (spec.y_is_dec ? maxY.toFixed(2) : maxY.toFixed(0)) + '</text>' +
         '<text x="' + (B.pL - 5) + '" y="' + (B.H - B.pB) + '" text-anchor="end" fill="' + T.tx3 + '" font-size="9">0</text>' +
         '<text x="' + (B.W - B.pR) + '" y="' + (B.H - B.pB + 12) + '" text-anchor="end" fill="' + T.tx3 + '" font-size="9">' + maxX.toFixed(1) + '</text>' +
         '<text x="' + ((B.pL + B.W - B.pR) / 2).toFixed(1) + '" y="' + (B.H - 5) + '" text-anchor="middle" fill="' + T.tx2 + '" font-size="10">' + (spec.x_label || "") + '</text>' +
         '<text x="11" y="' + ((B.pT + B.H - B.pB) / 2).toFixed(1) + '" transform="rotate(-90 11 ' + ((B.pT + B.H - B.pB) / 2).toFixed(1) + ')" text-anchor="middle" fill="' + T.tx2 + '" font-size="10">' + (spec.y_label || "") + '</text>';

    if (isDual) {
      var u2 = spec.y2_unit || "";
      s += '<line x1="' + (B.W - B.pR) + '" y1="' + B.pT + '" x2="' + (B.W - B.pR) + '" y2="' + (B.H - B.pB) + '" stroke="' + T.axis + '"/>' +
           '<text x="' + (B.W - 3) + '" y="' + (B.pT + 6) + '" text-anchor="end" fill="' + c2 + '" font-size="9">' + maxY2.toFixed(0) + u2 + '</text>' +
           '<text x="' + (B.W - 3) + '" y="' + (B.H - B.pB) + '" text-anchor="end" fill="' + c2 + '" font-size="9">0' + u2 + '</text>';
    }

    (spec.ref_lines || []).forEach(function (rl) {
      var ry = (rl.axis || 1) === 2 ? sy2(rl.v) : sy1(rl.v);
      if (ry < B.pT - 2 || ry > B.H - B.pB + 2) return;
      var rc = T[rl.color] || cMap[rl.color] || T.refSecondary;
      var isR = rl.align === "right";
      s += '<line x1="' + B.pL + '" y1="' + ry.toFixed(1) + '" x2="' + (B.W - B.pR) + '" y2="' + ry.toFixed(1) + '" stroke="' + rc + '" stroke-dasharray="4 3" stroke-opacity="0.72"/>' +
           '<text x="' + (isR ? B.W - B.pR - 4 : B.pL + 4) + '" y="' + (ry - 3).toFixed(1) + '" text-anchor="' + (isR ? "end" : "start") + '" fill="' + rc + '" font-size="8.8">' + rl.label + '</text>';
    });

    s += '<polyline fill="none" stroke="' + T.ghostCurve + '" stroke-width="1.6" points="' + all1 + '"/>';
    if (isDual) {
      var all2 = frames.map(function (f) { return sx(fv(f, spec.x_key)).toFixed(1) + "," + sy2(fv(f, spec.y2_key)).toFixed(1); }).join(" ");
      var cur2 = frames.slice(0, st.stepIdx + 1).map(function (f) { return sx(fv(f, spec.x_key)).toFixed(1) + "," + sy2(fv(f, spec.y2_key)).toFixed(1); }).join(" ");
      var cy2 = sy2(fv(cur, spec.y2_key));
      s += '<polyline fill="none" stroke="' + T.ghostCurve + '" stroke-width="1.4" points="' + all2 + '"/>' +
           '<polyline fill="none" stroke="' + c1 + '" stroke-width="2.2" points="' + cur1 + '"/>' +
           '<polyline fill="none" stroke="' + c2 + '" stroke-width="2.2" points="' + cur2 + '"/>' +
           '<line x1="' + cx.toFixed(1) + '" y1="' + B.pT + '" x2="' + cx.toFixed(1) + '" y2="' + (B.H - B.pB) + '" stroke="' + T.cursorLine + '" stroke-dasharray="2 2" stroke-opacity="0.65"/>' +
           '<circle cx="' + cx.toFixed(1) + '" cy="' + cy1.toFixed(1) + '" r="4.4" fill="' + c1 + '" stroke="' + T.dotStroke + '" stroke-width="1.4"/>' +
           '<circle cx="' + cx.toFixed(1) + '" cy="' + cy2.toFixed(1) + '" r="4.4" fill="' + c2 + '" stroke="' + T.dotStroke + '" stroke-width="1.4"/>';
    } else {
      s += '<polyline fill="none" stroke="' + c1 + '" stroke-width="2.3" points="' + cur1 + '"/>' +
           '<line x1="' + cx.toFixed(1) + '" y1="' + B.pT + '" x2="' + cx.toFixed(1) + '" y2="' + (B.H - B.pB) + '" stroke="' + T.cursorLine + '" stroke-dasharray="2 2" stroke-opacity="0.65"/>' +
           '<circle cx="' + cx.toFixed(1) + '" cy="' + cy1.toFixed(1) + '" r="4.8" fill="' + c1 + '" stroke="' + T.dotStroke + '" stroke-width="1.6"/>';
    }
    svg.innerHTML = s;
  }

  /* =========================================================================
   * UI 挂载与交互联动（独立子分页「通用非线性」，与示例分页「非线性结果」并列对比）
   * ========================================================================= */
  function mountSubTab() {
    var tabBar = $("resultSubTabs");
    var pane = $("pane-result");
    if (!tabBar || !pane) return;

    if (!tabBar.querySelector('button[data-rsubtab="nl-gen"]')) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("data-rsubtab", "nl-gen");
      btn.textContent = "通用非线性";
      btn.title = "拓扑无关通用非线性后处理（直连 result.db · 任意壳/杆/裂缝/屈曲）";
      tabBar.appendChild(btn);

      tabBar.addEventListener("click", function (ev) {
        var b = ev.target && ev.target.closest ? ev.target.closest("button[data-rsubtab]") : null;
        if (!b) return;
        if (b.getAttribute("data-rsubtab") === "nl-gen") activateTab(true);
        else deactivateTab();
      });
    }

    if (!$("host-res-nl-gen")) {
      var host = document.createElement("div");
      host.id = "host-res-nl-gen";
      host.className = "hidden";
      host.innerHTML = [
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl">通用非线性结果（直连 DB）</span></div>',
        '  <div class="sec-body">',
        '    <div class="osnlg-row">',
        '      <label>工况</label>',
        '      <select id="osnlg-case-sel" style="flex:1;max-width:190px"></select>',
        '    </div>',
        '    <div style="display:flex;gap:5px;margin-top:6px">',
        '      <button type="button" class="osnlg-btn primary" id="osnlg-btn-board" style="flex:1">打开通用后处理看板</button>',
        '      <button type="button" class="osnlg-btn" id="osnlg-btn-import" title="导入任意非线性结果 JSON">导入</button>',
        '      <button type="button" class="osnlg-btn" id="osnlg-btn-refresh" title="刷新数据库工况">↻</button>',
        '      <input type="file" id="osnlg-file-input" accept=".json" style="display:none" />',
        '    </div>',
        '    <div id="osnlg-stage-badge" class="osnlg-pill">待加载</div>',
        '  </div>',
        '</div>',
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl">时间步动画控制</span></div>',
        '  <div class="sec-body">',
        '    <div style="display:flex;align-items:center;gap:4px;margin:4px 0 6px">',
        '      <button type="button" class="osnlg-btn" id="osnlg-first">⏮</button>',
        '      <button type="button" class="osnlg-btn" id="osnlg-prev">◀</button>',
        '      <button type="button" class="osnlg-btn primary" id="osnlg-play" style="flex:1">▶ 播放动画</button>',
        '      <button type="button" class="osnlg-btn" id="osnlg-next">▶</button>',
        '      <button type="button" class="osnlg-btn" id="osnlg-last">⏭</button>',
        '    </div>',
        '    <input type="range" id="osnlg-side-slider" min="0" max="20" value="0" style="width:100%" />',
        '    <div class="osnlg-row">',
        '      <span id="osnlg-side-step" style="font-size:11px;color:var(--tx-2)">Step 0 / 0</span>',
        '      <div style="display:flex;align-items:center;gap:6px">',
        '        <select id="osnlg-speed"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select>',
        '        <label style="display:flex;align-items:center;gap:3px;cursor:pointer"><input type="checkbox" id="osnlg-loop" checked />循环</label>',
        '      </div>',
        '    </div>',
        '  </div>',
        '</div>',
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl">实时响应指标</span></div>',
        '  <div class="sec-body">',
        '    <div id="osnlg-kpi-grid" class="osnlg-kpi-grid"></div>',
        '    <div id="osnlg-info-box" class="osnlg-info"></div>',
        '  </div>',
        '</div>',
        '<div class="prop-sec">',
        '  <div class="sec-head"><span class="sec-ttl">通用图层与视角</span></div>',
        '  <div class="sec-body">',
        '    <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:6px">',
        '      <label class="chk"><input type="checkbox" id="osnlg-chk-shells" checked /> 壳云图</label>',
        '      <label class="chk"><input type="checkbox" id="osnlg-chk-edges" checked /> 单元网格</label>',
        '      <label class="chk"><input type="checkbox" id="osnlg-chk-cracks" checked /> 空间裂缝</label>',
        '      <label class="chk"><input type="checkbox" id="osnlg-chk-damage" checked /> 压碎/屈服</label>',
        '      <label class="chk"><input type="checkbox" id="osnlg-chk-zoom" checked /> 关键区放大</label>',
        '      <button type="button" class="osnlg-btn" id="osnlg-reset-cam" style="padding:2px 6px;font-size:11px">重置视角</button>',
        '    </div>',
        '    <div class="osnlg-row">',
        '      <label>最小缝宽过滤 (mm)</label>',
        '      <input type="number" id="osnlg-min-w" value="0.02" step="0.02" min="0" max="1" style="width:68px" />',
        '    </div>',
        '    <div class="osnlg-row">',
        '      <label>变形放大 <b id="osnlg-def-val" style="color:var(--tx-1)">3.5×</b></label>',
        '      <input type="range" id="osnlg-def-scale" min="1" max="30" step="0.5" value="3.5" style="width:120px" />',
        '    </div>',
        '  </div>',
        '</div>'
      ].join("\n");
      pane.appendChild(host);
      bindSidebarEvents();
    }
  }

  function ensureBoard() {
    if ($("osnl-gen-board")) return;
    var bd = document.createElement("div");
    bd.id = "osnl-gen-board";
    bd.innerHTML = [
      '<div class="osnlg-head">',
      '  <div class="osnlg-title">',
      '    <span class="osnlg-tag">拓扑无关通用引擎</span>',
      '    <span id="osnlg-bd-name">通用非线性多步后处理</span>',
      '    <span id="osnlg-bd-stage" class="osnlg-pill" style="margin:0">—</span>',
      '  </div>',
      '  <div style="display:flex;align-items:center;gap:6px">',
      '    <button type="button" class="osnlg-btn" id="osnlg-bd-fs">全屏</button>',
      '    <button type="button" class="osnlg-btn" id="osnlg-bd-close">收起</button>',
      '  </div>',
      '</div>',
      '<div class="osnlg-body">',
      '  <div class="osnlg-top">',
      '    <div class="osnlg-top-hdr">',
      '      <span id="osnlg-canvas-title">通用 3D/2D 变形、屈曲云图与空间裂缝视图</span>',
      '      <span id="osnlg-canvas-metrics" class="osnlg-metrics"></span>',
      '    </div>',
      '    <div class="osnlg-canvas-wrap"><canvas id="osnlg-gl-canvas"></canvas><canvas id="osnlg-hud-canvas"></canvas></div>',
      '  </div>',
      '  <div class="osnlg-charts">',
      '    <div class="osnlg-card"><div class="osnlg-card-hdr"><span id="osnlg-c0-title">曲线 1</span><span class="sub" id="osnlg-c0-read"></span></div><svg id="osnlg-svg-c0" class="osnlg-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg></div>',
      '    <div class="osnlg-card"><div class="osnlg-card-hdr"><span id="osnlg-c1-title">曲线 2</span><span class="sub" id="osnlg-c1-read"></span></div><svg id="osnlg-svg-c1" class="osnlg-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg></div>',
      '    <div class="osnlg-card"><div class="osnlg-card-hdr"><span id="osnlg-c2-title">曲线 3</span><span class="sub" id="osnlg-c2-read"></span></div><svg id="osnlg-svg-c2" class="osnlg-svg" viewBox="0 0 360 210" preserveAspectRatio="none"></svg></div>',
      '  </div>',
      '</div>',
      '<div class="osnlg-foot">',
      '  <button type="button" class="osnlg-btn" id="osnlg-bd-prev">◀</button>',
      '  <button type="button" class="osnlg-btn primary" id="osnlg-bd-play" style="min-width:74px">▶ 播放</button>',
      '  <button type="button" class="osnlg-btn" id="osnlg-bd-next">▶</button>',
      '  <input type="range" id="osnlg-bd-slider" min="0" max="20" value="0" />',
      '  <span class="step-txt" id="osnlg-bd-step">Step 0 / 0</span>',
      '</div>'
    ].join("\n");
    document.body.appendChild(bd);

    $("osnlg-bd-close").onclick = closeBoard;
    $("osnlg-bd-fs").onclick = function () {
      bd.classList.toggle("fullscreen");
      this.textContent = bd.classList.contains("fullscreen") ? "还原" : "全屏";
      setTimeout(renderViewportCanvas, 40);
    };
    $("osnlg-bd-play").onclick = togglePlay;
    $("osnlg-bd-prev").onclick = function () { stopPlay(); setStep(st.stepIdx - 1); };
    $("osnlg-bd-next").onclick = function () { stopPlay(); setStep(st.stepIdx + 1); };
    $("osnlg-bd-slider").oninput = function () { stopPlay(); setStep(Number(this.value)); };

    bindSvgScrub(0); bindSvgScrub(1); bindSvgScrub(2);
    bindCanvasOrbit();
    global.addEventListener("resize", function () { if (st.boardOpen) renderViewportCanvas(); });
  }

  function bindCanvasOrbit() {
    var c = $("osnlg-hud-canvas");
    if (!c) return;
    c.addEventListener("pointerdown", function (ev) {
      st.dragging3D = true;
      st.dragStartX = ev.clientX; st.dragStartY = ev.clientY;
      st.dragStartAzim = st.camAzim; st.dragStartElev = st.camElev;
      c.setPointerCapture && c.setPointerCapture(ev.pointerId);
    });
    c.addEventListener("pointermove", function (ev) {
      if (!st.dragging3D) return;
      st.camAzim = st.dragStartAzim + (ev.clientX - st.dragStartX) * 0.45;
      st.camElev = Math.max(-80, Math.min(80, st.dragStartElev + (ev.clientY - st.dragStartY) * 0.35));
      renderViewportCanvas();
    });
    c.addEventListener("pointerup", function () { st.dragging3D = false; });
    c.addEventListener("pointercancel", function () { st.dragging3D = false; });
    c.addEventListener("wheel", function (ev) {
      ev.preventDefault();
      var f = ev.deltaY < 0 ? 1.12 : 0.89;
      st.camZoom = Math.max(0.4, Math.min(4.0, st.camZoom * f));
      renderViewportCanvas();
    }, { passive: false });
  }

  function bindSvgScrub(idx) {
    var svg = $("osnlg-svg-c" + idx);
    if (!svg) return;
    function pick(ev) {
      var sc = st.scene;
      if (!sc || !sc.frames.length || !sc.charts[idx]) return;
      var spec = sc.charts[idx];
      var rect = svg.getBoundingClientRect();
      var relX = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 360;
      var pL = 44, pR = spec.y2_key ? 38 : 16;
      var frac = Math.max(0, Math.min(1, (relX - pL) / (360 - pL - pR)));
      var maxX = spec.x_max || Math.max(1e-3, Math.max.apply(null, sc.frames.map(function (f) { return Number((f.values && f.values[spec.x_key]) || 0); })) * 1.06);
      var target = frac * maxX, bestI = 0, bestD = Infinity;
      for (var i = 0; i < sc.frames.length; i++) {
        var d = Math.abs(Number((sc.frames[i].values && sc.frames[i].values[spec.x_key]) || 0) - target);
        if (d < bestD) { bestD = d; bestI = i; }
      }
      stopPlay();
      setStep(bestI);
    }
    svg.addEventListener("pointerdown", function (ev) { st.draggingChart = true; svg.setPointerCapture && svg.setPointerCapture(ev.pointerId); pick(ev); });
    svg.addEventListener("pointermove", function (ev) { if (st.draggingChart) pick(ev); });
    svg.addEventListener("pointerup", function () { st.draggingChart = false; });
    svg.addEventListener("pointercancel", function () { st.draggingChart = false; });
  }

  function bindSidebarEvents() {
    $("osnlg-case-sel").onchange = function () { loadCaseDataset(this.value); };
    $("osnlg-btn-refresh").onclick = refreshCaseList;
    $("osnlg-btn-import").onclick = function () { $("osnlg-file-input").click(); };
    $("osnlg-file-input").onchange = function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var r = new FileReader();
      r.onload = function () {
        try {
          var parsed = JSON.parse(String(r.result || "{}"));
          var id = parsed.id || ("LOCAL_" + Date.now());
          parsed.id = id;
          if (!parsed.name) parsed.name = f.name.replace(/\.json$/i, "");
          st.localDatasets[id] = parsed;
          st.activeCaseId = id;
          refreshCaseList();
        } catch (err) { alert("JSON 解析失败：" + err.message); }
      };
      r.readAsText(f);
      this.value = "";
    };
    $("osnlg-btn-board").onclick = function () { if (st.boardOpen) closeBoard(); else openBoard(); };
    $("osnlg-first").onclick = function () { stopPlay(); setStep(0); };
    $("osnlg-prev").onclick = function () { stopPlay(); setStep(st.stepIdx - 1); };
    $("osnlg-next").onclick = function () { stopPlay(); setStep(st.stepIdx + 1); };
    $("osnlg-last").onclick = function () { stopPlay(); setStep(st.scene ? st.scene.frames.length - 1 : 0); };
    $("osnlg-play").onclick = togglePlay;
    $("osnlg-side-slider").oninput = function () { stopPlay(); setStep(Number(this.value)); };
    $("osnlg-speed").onchange = function () { st.speed = Number(this.value) || 1; if (st.playing) { stopPlay(); startPlay(); } };
    $("osnlg-loop").onchange = function () { st.loop = this.checked; };
    $("osnlg-chk-shells").onchange = function () { st.showShells = this.checked; syncAllViews(); };
    $("osnlg-chk-edges").onchange = function () { st.showMeshEdges = this.checked; syncAllViews(); };
    $("osnlg-chk-cracks").onchange = function () { st.showCracks = this.checked; syncAllViews(); };
    $("osnlg-chk-damage").onchange = function () { st.showDamage = this.checked; syncAllViews(); };
    $("osnlg-chk-zoom").onchange = function () { st.showCriticalZoom = this.checked; syncAllViews(); };
    $("osnlg-min-w").onchange = function () { st.minCrackMm = Math.max(0, Number(this.value) || 0); syncAllViews(); };
    $("osnlg-reset-cam").onclick = function () { st.camAzim = st.defaultAzim; st.camElev = st.defaultElev; st.camZoom = 1.0; renderViewportCanvas(); };
    $("osnlg-def-scale").oninput = function () {
      st.defScale = Number(this.value) || 1;
      $("osnlg-def-val").textContent = st.defScale + "×";
      syncAllViews();
    };
  }

  function rebuildDynamicPanels() {
    var sc = st.scene;
    if (!sc) return;
    var grid = $("osnlg-kpi-grid");
    if (grid) {
      grid.innerHTML = (sc.kpis || []).map(function (k, idx) {
        return '<div class="osnlg-kpi"><span class="k">' + k.label + '</span><span class="v" id="osnlg-kv-' + idx + '">—</span></div>';
      }).join("");
    }
    if ($("osnlg-bd-name")) $("osnlg-bd-name").textContent = sc.name;
    if ($("osnlg-canvas-title")) $("osnlg-canvas-title").textContent = "通用 3D/2D 视图 · " + sc.subtitle;
    (sc.charts || []).forEach(function (ch, idx) {
      var el = $("osnlg-c" + idx + "-title");
      if (el) el.textContent = ch.title || ("曲线 " + (idx + 1));
    });
  }

  function syncAllViews() {
    var sc = st.scene;
    if (!sc || !sc.frames.length) return;
    var maxI = sc.frames.length - 1;
    if (st.stepIdx > maxI) st.stepIdx = maxI;
    var fr = sc.frames[st.stepIdx];
    var vals = fr.values || {};
    var lastS = sc.frames[maxI].s;

    ["osnlg-side-slider", "osnlg-bd-slider"].forEach(function (id) {
      var el = $(id);
      if (el) { el.max = String(maxI); el.value = String(st.stepIdx); }
    });
    if ($("osnlg-side-step")) $("osnlg-side-step").textContent = "Step " + fr.s + " / " + lastS;
    if ($("osnlg-bd-step")) $("osnlg-bd-step").textContent = "Step " + fr.s + " / " + lastS + "（" + (st.stepIdx + 1) + "/" + sc.frames.length + " 帧）";

    ["osnlg-stage-badge", "osnlg-bd-stage"].forEach(function (id) {
      var el = $(id);
      if (el) { el.textContent = fr.stage; el.className = "osnlg-pill " + (fr.stage_cls || ""); }
    });

    (sc.kpis || []).forEach(function (k, idx) {
      var el = $("osnlg-kv-" + idx);
      if (!el) return;
      var v = k.abs ? Math.abs(Number(vals[k.key] || 0)) : Number(vals[k.key] || 0);
      el.textContent = fmtVal(v, k.digits != null ? k.digits : 1) + (k.unit ? " " + k.unit : "");
      var cls = "v";
      if (k.danger_at != null && v >= k.danger_at) cls += " danger";
      else if (k.warn_at != null && v >= k.warn_at) cls += " warn";
      else if (k.tone) cls += " " + k.tone;
      el.className = cls;
    });

    var ib = $("osnlg-info-box");
    if (ib) {
      var lines = [];
      var cs = sc.codeSummary;
      if (cs) {
        lines.push("<b>" + cs.title + "</b>");
        (cs.lines || []).forEach(function (ln) { lines.push(ln); });
        if (cs.ratio && cs.ratio.ref) {
          var rv = Number(vals[cs.ratio.key] || 0);
          lines.push(cs.ratio.label + " = <b>" + ((rv / cs.ratio.ref) * 100).toFixed(0) + "%</b>");
        }
        if (cs.limit_check) {
          var lv = Number(vals[cs.limit_check.key] || 0);
          var ex = lv >= cs.limit_check.threshold;
          lines.push('<span style="color:var(' + (ex ? "--danger-tx" : "--ok-dot") + ');font-weight:600">' + (ex ? cs.limit_check.fail_text : cs.limit_check.ok_text) + "</span>");
        }
      } else {
        lines.push("<b>拓扑统计</b>：" + sc.nodes.length + " 节点 · " + sc.shells.length + " 壳 · " + sc.lineElems.length + " 杆");
      }
      ib.innerHTML = lines.join("<br>");
    }

    if ($("osnlg-canvas-metrics")) {
      if (sc.headerMetrics && sc.headerMetrics.length) {
        $("osnlg-canvas-metrics").textContent = sc.headerMetrics.map(function (hm) {
          return hm.prefix + fmtVal(vals[hm.key], hm.digits) + (hm.unit || "");
        }).join(" · ");
      } else {
        $("osnlg-canvas-metrics").textContent = (sc.kpis || []).slice(0, 4).map(function (k) {
          return k.key + "=" + fmtVal(vals[k.key], k.digits || 1) + (k.unit || "");
        }).join(" · ");
      }
    }

    if (st.boardOpen) {
      renderViewportCanvas();
      renderChart(0); renderChart(1); renderChart(2);
    }
  }

  function activateTab(autoOpen) {
    var tabBar = $("resultSubTabs");
    if (tabBar) {
      var btns = tabBar.querySelectorAll("button[data-rsubtab]");
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle("active", btns[i].getAttribute("data-rsubtab") === "nl-gen");
      }
    }
    ["disp", "force", "cut", "display", "nl"].forEach(function (k) {
      var el = $("host-res-" + k);
      if (el) el.classList.add("hidden");
    });
    if ($("host-res-nl-gen")) $("host-res-nl-gen").classList.remove("hidden");
    if (!st.scene) refreshCaseList();
    if (autoOpen) openBoard();
  }

  function deactivateTab() {
    if ($("host-res-nl-gen")) $("host-res-nl-gen").classList.add("hidden");
    var btn = document.querySelector('#resultSubTabs button[data-rsubtab="nl-gen"]');
    if (btn) btn.classList.remove("active");
  }

  function openBoard() {
    ensureBoard();
    // 若示例看板开着，先收起避免重叠
    if (global.FrameOpenSeesNLResultsTab && typeof global.FrameOpenSeesNLResultsTab.closeBoard === "function") {
      global.FrameOpenSeesNLResultsTab.closeBoard();
    }
    st.boardOpen = true;
    $("osnl-gen-board").classList.add("open");
    if ($("osnlg-btn-board")) $("osnlg-btn-board").textContent = "收起通用后处理看板";
    rebuildDynamicPanels();
    syncAllViews();
  }

  function closeBoard() {
    st.boardOpen = false;
    if ($("osnl-gen-board")) $("osnl-gen-board").classList.remove("open");
    if ($("osnlg-btn-board")) $("osnlg-btn-board").textContent = "打开通用后处理看板";
  }

  function setStep(idx) {
    if (!st.scene || !st.scene.frames.length) return;
    st.stepIdx = Math.max(0, Math.min(st.scene.frames.length - 1, Math.round(idx)));
    syncAllViews();
  }

  function startPlay() {
    if (!st.scene || !st.scene.frames.length) return;
    if (st.stepIdx >= st.scene.frames.length - 1) st.stepIdx = 0;
    st.playing = true;
    updatePlayLabels();
    st.playTimer = setInterval(function () {
      var maxI = st.scene.frames.length - 1;
      if (st.stepIdx >= maxI) {
        if (st.loop) st.stepIdx = 0;
        else { stopPlay(); return; }
      } else st.stepIdx += 1;
      syncAllViews();
    }, Math.max(70, Math.round(320 / st.speed)));
  }

  function stopPlay() {
    st.playing = false;
    if (st.playTimer) { clearInterval(st.playTimer); st.playTimer = null; }
    updatePlayLabels();
  }

  function togglePlay() { if (st.playing) stopPlay(); else startPlay(); }
  function updatePlayLabels() {
    if ($("osnlg-play")) $("osnlg-play").textContent = st.playing ? "⏸ 暂停" : "▶ 播放动画";
    if ($("osnlg-bd-play")) $("osnlg-bd-play").textContent = st.playing ? "⏸ 暂停" : "▶ 播放";
  }

  function observeThemeChanges() {
    if (typeof MutationObserver === "undefined" || !document.body) return;
    new MutationObserver(function () {
      if (st.boardOpen && st.scene) {
        renderViewportCanvas();
        renderChart(0); renderChart(1); renderChart(2);
      }
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  function init() {
    injectStyles();
    mountSubTab();
    observeThemeChanges();
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }

  global.FrameOpenSeesNLGenericViewer = {
    version: "1.0.0",
    open: function () { activateTab(true); },
    closeBoard: closeBoard,
    setStep: setStep,
    selectCase: loadCaseDataset,
    loadDatasetObject: function (raw) {
      if (!raw) return;
      var id = raw.id || ("LIVE_" + Date.now());
      raw.id = id;
      st.localDatasets[id] = raw;
      st.activeCaseId = id;
      refreshCaseList();
    },
    getRendererMode: function () { return glCtx.available ? "webgl" : "canvas2d"; },
    refresh: refreshCaseList
  };
})(typeof window !== "undefined" ? window : globalThis);
