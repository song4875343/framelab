/* FrameLab 筏板基础交互工作页（与 yjk_ui.js 并列）
 * ------------------------------------------------------------------
 * 布局严格对齐《筏板基础模块规划.md》§A0~A3 与 §B1~B4：
 *   - 顶部菜单「筏板」切换专属 Ribbon、左侧 6 步固定步骤条面板、专属 2D/3D 画布舞台
 *   - 完整撤销/重做栈、捕捉、状态栏命令提示、悬停读数、色带图例、剖切线曲线弹窗、冲切临界截面浮卡
 */
(function (global) {
  "use strict";

  var STEPS = [
    { id: 1, title: "参数",   short: "① 参数" },
    { id: 2, title: "荷载",   short: "② 荷载" },
    { id: 3, title: "布置",   short: "③ 布置" },
    { id: 4, title: "网格检查", short: "④ 网格" },
    { id: 5, title: "计算结果", short: "⑤ 结果" },
    { id: 6, title: "配筋出图", short: "⑥ 配筋" }
  ];

  var CONTOUR_META = {
    w:         { label: "竖向沉降 w",      unit: "mm",    note: "向下为正",    source: "combo" },
    pk:        { label: "基底反力 pk",     unit: "kPa",   note: "受压为正",    source: "combo" },
    mx:        { label: "板弯矩 Mx",       unit: "kN·m/m", note: "板底受拉为正", source: "combo" },
    my:        { label: "板弯矩 My",       unit: "kN·m/m", note: "板底受拉为正", source: "combo" },
    qx:        { label: "板剪力 Qx",       unit: "kN/m",  note: "面外剪力",    source: "combo" },
    qy:        { label: "板剪力 Qy",       unit: "kN/m",  note: "面外剪力",    source: "combo" },
    mxStarBot: { label: "配筋弯矩 Mx*底",  unit: "kN·m/m", note: "Wood-Armer", source: "combo" },
    myStarBot: { label: "配筋弯矩 My*底",  unit: "kN·m/m", note: "Wood-Armer", source: "combo" },
    asXBot:    { label: "X向板底配筋 As",  unit: "mm²/m", note: "基本组合包络", source: "rebar" },
    asYBot:    { label: "Y向板底配筋 As",  unit: "mm²/m", note: "基本组合包络", source: "rebar" },
    asXTop:    { label: "X向板顶配筋 As",  unit: "mm²/m", note: "基本组合包络", source: "rebar" },
    asYTop:    { label: "Y向板顶配筋 As",  unit: "mm²/m", note: "基本组合包络", source: "rebar" },
    crack:     { label: "裂缝宽度 wmax",   unit: "mm",    note: "准永久组合",  source: "rebar" }
  };

  var TOOL_HINTS = {
    select:     "选择模式：点选构件查看属性，拖拽筏板顶点可编辑轮廓，右键拖动平移",
    rect:       "矩形筏板：请点选第一角点 / Esc 退出",
    poly:       "多边形筏板：依次点选顶点，双击或按 Enter 闭合 / Esc 退出",
    hole:       "筏板开洞：请点选矩形洞口第一角点 / Esc 退出",
    offsetEdge: "整边偏移：点击筏板任意边输入外挑偏移量 / Esc 退出",
    pier:       "布置柱墩：点选柱中心或任意位置放置柱墩 / Esc 退出",
    thicken:    "局部加厚区：请点选加厚区域第一角点 / Esc 退出",
    sump:       "布置集水坑：点选集水坑中心位置 / Esc 退出",
    strip:      "后浇带：请点选起点与终点 / Esc 退出",
    kzone:      "分区基床系数：请点选区域第一角点 / Esc 退出",
    beam:       "地基梁：请点选起点与终点（自动捕捉柱中心）/ Esc 退出",
    pile:       "布置桩/锚杆：点选桩位（捕捉柱中心或网格）/ Esc 退出",
    extraPoint: "附加点荷载：点选作用位置 / Esc 退出",
    extraLine:  "附加线荷载：请点选起点与终点 / Esc 退出",
    cut:        "剖切线：点选起点与终点，自动弹出沿线位移/反力/弯矩曲线 / Esc 退出"
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function createController() {
    var RF = global.FrameRaft;
    var host = null;
    var fnd = RF ? RF.createFoundation() : null;

    var ui = {
      activeStep: 1,
      tool: "select",
      view3d: false,
      showAxes: true,
      showMesh: true,
      showLoads: true,
      showLabels: true,
      showOverlay: true,
      loadCase: "D",
      contourVar: "pk",
      comboId: "SLS",
      legendLo: null,
      legendHi: null,
      deformScale3d: 25,
      cutVar: "pk",
      activeCut: null,
      selected: null,        // { type, id }
      selectedPunchId: null,
      hoverWorld: null,
      snapPt: null,
      draftPts: [],
      dragVertex: null,
      panDrag: null,
      orbitDrag: null,
      cam2d: { cx: 10, cy: 10, scale: 22 },
      cam3d: { yaw: -0.65, pitch: 0.52, zoom: 1.0 },
      undoStack: [],
      redoStack: []
    };

    var canvas = null, ctx = null;
    var initialized = false;

    function pushUndo() {
      if (!fnd || !RF) { return; }
      ui.undoStack.push(JSON.stringify(RF.serializeFoundation(fnd)));
      if (ui.undoStack.length > 40) { ui.undoStack.shift(); }
      ui.redoStack = [];
    }

    function undo() {
      if (!ui.undoStack.length || !RF) { return; }
      ui.redoStack.push(JSON.stringify(RF.serializeFoundation(fnd)));
      var prev = JSON.parse(ui.undoStack.pop());
      fnd = RF.createFoundation(prev);
      ui.selected = null;
      refreshAll();
    }

    function redo() {
      if (!ui.redoStack.length || !RF) { return; }
      ui.undoStack.push(JSON.stringify(RF.serializeFoundation(fnd)));
      var nxt = JSON.parse(ui.redoStack.pop());
      fnd = RF.createFoundation(nxt);
      ui.selected = null;
      refreshAll();
    }

    /* ---------- 颜色映射（与 docs/08-shell-stress 蓝-青-绿-黄-红工程色带一致） ---------- */
    function jetColor(t) {
      t = Math.max(0, Math.min(1, t));
      var stops = [
        [0.00, 29, 78, 216],
        [0.25, 6, 182, 212],
        [0.50, 34, 197, 94],
        [0.75, 234, 179, 8],
        [1.00, 239, 68, 68]
      ];
      for (var i = 0; i < stops.length - 1; i++) {
        var a = stops[i], b = stops[i + 1];
        if (t >= a[0] && t <= b[0]) {
          var f = (t - a[0]) / (b[0] - a[0]);
          var r = Math.round(a[1] + (b[1] - a[1]) * f);
          var g = Math.round(a[2] + (b[2] - a[2]) * f);
          var bl = Math.round(a[3] + (b[3] - a[3]) * f);
          return "rgb(" + r + "," + g + "," + bl + ")";
        }
      }
      return "rgb(239,68,68)";
    }

    /* ---------- 坐标变换与捕捉 ---------- */
    function w2s(wx, wy) {
      if (!canvas) { return [0, 0]; }
      var cw = canvas.clientWidth || 800, ch = canvas.clientHeight || 600;
      return [
        cw * 0.5 + (wx - ui.cam2d.cx) * ui.cam2d.scale,
        ch * 0.5 - (wy - ui.cam2d.cy) * ui.cam2d.scale
      ];
    }

    function s2w(sx, sy) {
      if (!canvas) { return [0, 0]; }
      var cw = canvas.clientWidth || 800, ch = canvas.clientHeight || 600;
      return [
        ui.cam2d.cx + (sx - cw * 0.5) / ui.cam2d.scale,
        ui.cam2d.cy - (sy - ch * 0.5) / ui.cam2d.scale
      ];
    }

    function project3d(wx, wy, wz) {
      var cw = (canvas && canvas.clientWidth) || 800;
      var ch = (canvas && canvas.clientHeight) || 600;
      var x = wx - ui.cam2d.cx, y = wy - ui.cam2d.cy, z = wz;
      var cy = Math.cos(ui.cam3d.yaw), sy = Math.sin(ui.cam3d.yaw);
      var cp = Math.cos(ui.cam3d.pitch), sp = Math.sin(ui.cam3d.pitch);
      var x1 = x * cy - y * sy;
      var y1 = x * sy + y * cy;
      var y2 = y1 * cp - z * sp;
      var z2 = y1 * sp + z * cp;
      var sc = ui.cam2d.scale * 0.85 * ui.cam3d.zoom;
      return [cw * 0.5 + x1 * sc, ch * 0.54 - z2 * sc, y2];
    }

    function fitView() {
      var pts = [];
      (fnd.rafts || []).forEach(function (r) { pts = pts.concat(r.pts || []); });
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) { pts.push([sp.x, sp.y]); });
      if (!pts.length) {
        ui.cam2d = { cx: 10, cy: 10, scale: 22 };
        draw();
        return;
      }
      var bb = RF.polyBBox(pts);
      var cw = (canvas && canvas.clientWidth) || 800;
      var ch = (canvas && canvas.clientHeight) || 600;
      var spanX = Math.max(4, bb.w + 4);
      var spanY = Math.max(4, bb.h + 4);
      ui.cam2d.cx = 0.5 * (bb.minX + bb.maxX);
      ui.cam2d.cy = 0.5 * (bb.minY + bb.maxY);
      ui.cam2d.scale = Math.max(4, Math.min(120, Math.min((cw - 120) / spanX, (ch - 120) / spanY)));
      draw();
    }

    function snapWorld(wx, wy) {
      var tolW = 14 / Math.max(1, ui.cam2d.scale);
      var best = null, bestD = tolW;
      function tryPt(x, y, tag) {
        var d = Math.hypot(x - wx, y - wy);
        if (d < bestD) { bestD = d; best = { x: x, y: y, tag: tag }; }
      }
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) { tryPt(sp.x, sp.y, "柱心 " + sp.id); });
      (fnd.rafts || []).forEach(function (r) {
        var pts = r.pts || [];
        for (var i = 0; i < pts.length; i++) {
          tryPt(pts[i][0], pts[i][1], "顶点");
          var b = pts[(i + 1) % pts.length];
          tryPt(0.5 * (pts[i][0] + b[0]), 0.5 * (pts[i][1] + b[1]), "边中点");
        }
      });
      if (best) { return best; }
      // 0.5m 网格捕捉
      var gx = Math.round(wx * 2) / 2, gy = Math.round(wy * 2) / 2;
      if (Math.hypot(gx - wx, gy - wy) < tolW * 0.6) {
        return { x: gx, y: gy, tag: "网格" };
      }
      return { x: Math.round(wx * 100) / 100, y: Math.round(wy * 100) / 100, tag: "" };
    }

    /* ---------- 步骤状态与切换 ---------- */
    function getStepStatus(stepId) {
      if (stepId === ui.activeStep) { return { cls: "active", icon: "●" }; }
      if (stepId === 4 && fnd.checks && fnd.checks.nErr > 0) { return { cls: "st-err", icon: "✗" }; }
      if (fnd.stepState && fnd.stepState.dirtyFrom != null && stepId >= fnd.stepState.dirtyFrom) {
        return { cls: "st-dirty", icon: "!" };
      }
      if (fnd.stepState && fnd.stepState.completed && fnd.stepState.completed[stepId]) {
        return { cls: "st-done", icon: "✓" };
      }
      return { cls: "", icon: "○" };
    }

    function setStep(stepId) {
      ui.activeStep = Math.max(1, Math.min(6, stepId));
      if (fnd.stepState) { fnd.stepState.activeStep = ui.activeStep; }
      ui.draftPts = [];
      ui.tool = "select";
      if (ui.activeStep === 5) {
        if (!CONTOUR_META[ui.contourVar] || CONTOUR_META[ui.contourVar].source !== "combo") {
          ui.contourVar = "pk";
        }
      } else if (ui.activeStep === 6) {
        if (!CONTOUR_META[ui.contourVar] || CONTOUR_META[ui.contourVar].source !== "rebar") {
          ui.contourVar = "asXBot";
        }
      }
      refreshAll();
    }

    function setTool(t) {
      ui.tool = t || "select";
      ui.draftPts = [];
      renderRibbonDynamic();
      updateStatusBar();
      draw();
    }

    /* ---------- 顶部工具条动态命令组渲染 ---------- */
    function renderRibbonDynamic() {
      var box = $("raftRibDynamic");
      if (!box) { return; }
      var s = ui.activeStep;
      var html = [];
      function btn(id, label, toolName, tip, isPri) {
        var cls = "rbtn" + (toolName && ui.tool === toolName ? " active" : "") + (isPri ? " primary" : "");
        return '<button type="button" class="' + cls + '" data-raft-act="' + id + '" title="' + esc(tip || label) + '">' + label + '</button>';
      }

      if (s === 1) {
        html.push('<span class="raft-rib-label">土类快捷查表：</span>');
        html.push('<select id="raft-rib-soil" class="rib-select" title="选择土类预设并自动填充承载力修正参数与基床系数">');
        Object.keys(RF.SOIL_PRESETS).forEach(function (k) {
          var pr = RF.SOIL_PRESETS[k];
          html.push('<option value="' + esc(k) + '"' + (fnd.params.soilType === k ? " selected" : "") + '>' + esc(pr.label) + ' (k=' + pr.k + ')</option>');
        });
        html.push('</select>');
      } else if (s === 2) {
        html.push(btn("extractSuper", "⬇ 读取上部荷载", null, "从上部结构计算结果一键提取底层柱/墙反力", true));
        html.push(btn("tool:extraPoint", "● 附加点荷载", "extraPoint", "在筏板上点击添加附加集中力"));
        html.push(btn("tool:extraLine", "━ 附加线荷载", "extraLine", "两点绘制附加墙下/设备线荷载"));
        html.push(btn("addExtraArea", "▣ 附加面荷载", null, "为整板或区域添加附加面荷载"));
        var caseOpts = ["D", "L", "Wx", "Wy", "Ex", "Ey"];
        var caseSeen = {};
        caseOpts.forEach(function (c) { caseSeen[c] = true; });
        ((fnd.loads && fnd.loads.superPoints) || []).forEach(function (sp) {
          Object.keys(sp.cases || {}).forEach(function (c) {
            if (!caseSeen[c]) { caseSeen[c] = true; caseOpts.push(c); }
          });
        });
        ((fnd.loads && fnd.loads.extra) || []).forEach(function (ex) {
          if (ex && ex.caseId && !caseSeen[ex.caseId]) { caseSeen[ex.caseId] = true; caseOpts.push(ex.caseId); }
        });
        if (!caseSeen[ui.loadCase]) { ui.loadCase = caseOpts[0] || "D"; }
        html.push('<select id="raft-rib-case" class="rib-select" title="切换当前查看与新增附加荷载的工况">');
        caseOpts.forEach(function (c) {
          html.push('<option value="' + esc(c) + '"' + (ui.loadCase === c ? " selected" : "") + '>工况 ' + esc(c) + '</option>');
        });
        html.push('</select>');
      } else if (s === 3) {
        html.push(btn("autoOutline", "⬚ 自动外包", null, "沿底层柱/墙自动外包生成筏板轮廓", true));
        html.push(btn("tool:rect", "▭ 矩形", "rect", "两点绘制矩形筏板"));
        html.push(btn("tool:poly", "⬠ 多边形", "poly", "逐点绘制多边形筏板（双击/Enter闭合）"));
        html.push(btn("tool:hole", "⊡ 开洞", "hole", "两点绘制电梯井/板洞"));
        html.push(btn("tool:offsetEdge", "⇔ 整边偏移", "offsetEdge", "点击筏板某条边修改外挑长度"));
        html.push('<span class="rib-sep"></span>');
        html.push(btn("tool:pier", "▣ 柱墩", "pier", "点击柱中心布置柱墩"));
        html.push(btn("batchPier", "⊞ 批量柱墩", null, "为全部柱一键布置柱墩"));
        html.push(btn("tool:thicken", "▤ 加厚区", "thicken", "两点绘制局部加厚/下沉区"));
        html.push(btn("tool:sump", "⌷ 集水坑", "sump", "点选放置集水坑"));
        html.push(btn("tool:strip", "┆ 后浇带", "strip", "两点绘制后浇带"));
        html.push(btn("tool:kzone", "▦ 分区k", "kzone", "两点绘制区域基床系数覆写区"));
        html.push(btn("tool:beam", "━ 地基梁", "beam", "沿轴线/柱间布置地基梁"));
        html.push(btn("tool:pile", "◎ 布桩", "pile", "点选布置桩或抗浮锚杆"));
      } else if (s === 4) {
        html.push(btn("genMesh", "▦ 划分网格", null, "按目标尺寸划分筏板有限元网格（强制柱底点为节点）", true));
        html.push(btn("runCheck", "✔ 模型检查", null, "执行筏板几何、荷载与构造规则检查"));
      } else if (s === 5) {
        html.push(btn("solveRaft", "⚡ 计算", null, "调用 3D Mindlin 壳+Winkler 弹簧求解器计算全组合", true));
        if (!CONTOUR_META[ui.contourVar] || CONTOUR_META[ui.contourVar].source !== "combo") {
          ui.contourVar = "pk";
        }
        html.push('<select id="raft-rib-contour" class="rib-select" title="切换结果云图显示物理量">');
        ["w", "pk", "mx", "my", "qx", "qy", "mxStarBot", "myStarBot"].forEach(function (k) {
          html.push('<option value="' + esc(k) + '"' + (ui.contourVar === k ? " selected" : "") + '>' + esc(CONTOUR_META[k].label) + '</option>');
        });
        html.push('</select>');
        var combos = (fnd.results && fnd.results.combos) || { SLS: { name: "标准组合" }, QP: { name: "准永久组合" }, ULS: { name: "基本组合" }, ENV_ULS: { name: "基本包络" } };
        var comboIds = Object.keys(combos);
        if (!combos[ui.comboId]) { ui.comboId = combos.SLS ? "SLS" : (comboIds[0] || "SLS"); }
        html.push('<select id="raft-rib-combo" class="rib-select" title="切换荷载组合">');
        comboIds.forEach(function (cid) {
          html.push('<option value="' + esc(cid) + '"' + (ui.comboId === cid ? " selected" : "") + '>' + esc(combos[cid].name) + '</option>');
        });
        html.push('</select>');
        html.push(btn("tool:cut", "✂ 剖切线", "cut", "画一条剖切线查看沿线沉降/反力/弯矩曲线"));
        html.push('<button type="button" class="rbtn toggle' + (ui.showOverlay ? " on" : "") + '" data-raft-act="toggleOverlay" title="叠加超限区与柱冲切利用比">⚑ 验算叠加</button>');
        html.push(btn("exportPNG", "📷 导出PNG", null, "导出当前结果云图为 PNG 图片"));
      } else if (s === 6) {
        if (!CONTOUR_META[ui.contourVar] || CONTOUR_META[ui.contourVar].source !== "rebar") {
          ui.contourVar = "asXBot";
        }
        html.push('<select id="raft-rib-rebarvar" class="rib-select" title="切换配筋或裂缝云图物理量">');
        ["asXBot", "asYBot", "asXTop", "asYTop", "crack"].forEach(function (k) {
          html.push('<option value="' + esc(k) + '"' + (ui.contourVar === k ? " selected" : "") + '>' + esc(CONTOUR_META[k].label) + '</option>');
        });
        html.push('</select>');
        html.push(btn("exportSVG", "📐 配筋平面图(SVG)", null, "导出筏板平面配筋图 SVG", true));
        html.push(btn("calcBrief", "📄 简洁计算书", null, "打开简洁版筏板计算书"));
        html.push(btn("calcDetail", "📑 详细计算书", null, "打开详细版逐项公式计算书"));
      }

      box.innerHTML = html.join("");
      syncFixedRibbonState();
      if (typeof global.__updateRibbonOverflowUI === "function") {
        global.__updateRibbonOverflowUI();
      }
    }

    function syncFixedRibbonState() {
      var bar = $("raftRibFixed");
      if (!bar) { return; }
      var btns = bar.querySelectorAll("[data-raft-fixed]");
      for (var i = 0; i < btns.length; i++) {
        var act = btns[i].getAttribute("data-raft-fixed");
        if (act === "select") { btns[i].classList.toggle("active", ui.tool === "select"); }
        if (act === "view3d") { btns[i].classList.toggle("on", ui.view3d); }
        if (act === "axes") { btns[i].classList.toggle("on", ui.showAxes); }
        if (act === "mesh") { btns[i].classList.toggle("on", ui.showMesh); }
        if (act === "loads") { btns[i].classList.toggle("on", ui.showLoads); }
        if (act === "labels") { btns[i].classList.toggle("on", ui.showLabels); }
      }
    }

    /* ---------- 左侧面板 6 步骤内容渲染 ---------- */
    function renderLeftPanel() {
      var stepper = $("raftStepper");
      if (stepper) {
        stepper.innerHTML = STEPS.map(function (st) {
          var stInfo = getStepStatus(st.id);
          return '<button type="button" class="raft-step-btn ' + stInfo.cls + '" data-rstep="' + st.id + '">' +
            '<span>' + st.short + '</span><span class="rs-badge">' + stInfo.icon + '</span></button>';
        }).join("");
      }
      var body = $("raftStepBody");
      if (!body) { return; }
      var s = ui.activeStep;
      if (s === 1) { body.innerHTML = buildStep1HTML(); }
      else if (s === 2) { body.innerHTML = buildStep2HTML(); }
      else if (s === 3) { body.innerHTML = buildStep3HTML(); }
      else if (s === 4) { body.innerHTML = buildStep4HTML(); }
      else if (s === 5) { body.innerHTML = buildStep5HTML(); }
      else if (s === 6) { body.innerHTML = buildStep6HTML(); }

      var prevBtn = $("raftBtnPrev"), nextBtn = $("raftBtnNext");
      if (prevBtn) { prevBtn.disabled = (s <= 1); }
      if (nextBtn) { nextBtn.disabled = (s >= 6); }
    }

    function buildStep1HTML() {
      var p = fnd.params;
      var faInfo = RF.computeBearingCapacity(p);
      p.fa = faInfo.fa;
      var concOpts = Object.keys(RF.CONC).map(function (c) {
        return '<option value="' + c + '"' + (p.conc === c ? " selected" : "") + '>' + c + '</option>';
      }).join("");
      var rebOpts = Object.keys(RF.REBAR).map(function (r) {
        return '<option value="' + r + '"' + (p.rebar === r ? " selected" : "") + '>' + r + '</option>';
      }).join("");
      return '' +
        '<div class="raft-card"><div class="raft-card-ttl">1. 材料与标高</div><div class="raft-form-grid">' +
          '<label>混凝土等级</label><select data-rp="conc">' + concOpts + '</select><span class="rf-unit"></span>' +
          '<label>钢筋级别</label><select data-rp="rebar">' + rebOpts + '</select><span class="rf-unit"></span>' +
          '<label>底/顶保护层</label><input type="number" data-rp="coverBottom" value="' + p.coverBottom + '" step="5"/><span class="rf-unit">mm</span>' +
          '<label>顶面保护层</label><input type="number" data-rp="coverTop" value="' + p.coverTop + '" step="5"/><span class="rf-unit">mm</span>' +
          '<label>基础埋深 d</label><input type="number" data-rp="embedDepth" value="' + p.embedDepth + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>筏板底标高</label><input type="number" data-rp="zBottom" value="' + p.zBottom + '" step="0.1"/><span class="rf-unit">m</span>' +
        '</div></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">2. 地质与承载力修正 (GB 50007)</div><div class="raft-form-grid">' +
          '<label>承载力 fak</label><input type="number" data-rp="fak" value="' + p.fak + '" step="10"/><span class="rf-unit">kPa</span>' +
          '<label>宽度修正 ηb</label><input type="number" data-rp="etaB" value="' + p.etaB + '" step="0.1"/><span class="rf-unit">—</span>' +
          '<label>深度修正 ηd</label><input type="number" data-rp="etaD" value="' + p.etaD + '" step="0.1"/><span class="rf-unit">—</span>' +
          '<label>底面下重度 γ</label><input type="number" data-rp="gamma" value="' + p.gamma + '" step="0.5"/><span class="rf-unit">kN/m³</span>' +
          '<label>底面上 γm</label><input type="number" data-rp="gammaM" value="' + p.gammaM + '" step="0.5"/><span class="rf-unit">kN/m³</span>' +
          '<label>修正宽度 b</label><input type="number" data-rp="bRef" value="' + p.bRef + '" step="0.5"/><span class="rf-unit">m</span>' +
          '<label>基床系数 k</label><input type="number" data-rp="k" value="' + p.k + '" step="1000"/><span class="rf-unit">kN/m³</span>' +
        '</div><div class="raft-formula-box">' + esc(faInfo.formula) + '</div></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">3. 地下水位、覆土与组合</div><div class="raft-form-grid">' +
          '<label>抗浮水位标高</label><input type="number" data-rp="waterLevel" value="' + p.waterLevel + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>抗浮系数 Kw</label><input type="number" data-rp="kwMin" value="' + p.kwMin + '" step="0.05"/><span class="rf-unit">—</span>' +
          '<label>覆土/面层荷载</label><input type="number" data-rp="overburden" value="' + p.overburden + '" step="1"/><span class="rf-unit">kPa</span>' +
          '<label>裂缝限值</label><input type="number" data-rp="crackLimit" value="' + p.crackLimit + '" step="0.05"/><span class="rf-unit">mm</span>' +
        '</div>' +
        '<div style="margin-top:6px;display:flex;flex-direction:column;gap:4px;font-size:11.5px">' +
          '<label><input type="checkbox" data-rpb="includeSelfWeight"' + (p.includeSelfWeight ? " checked" : "") + '/> 自动计入底板自重 (25 kN/m³)</label>' +
          '<label><input type="checkbox" data-rpb="includeBuoyancy"' + (p.includeBuoyancy ? " checked" : "") + '/> 计入水浮力工况</label>' +
        '</div></div>';
    }

    function buildStep2HTML() {
      var pts = (fnd.loads && fnd.loads.superPoints) || [];
      var diffPct = fnd.loads && fnd.loads.sumNDiffPct || 0;
      var warnHtml = diffPct > 1.0
        ? '<span class="raft-pill err">偏差 ' + diffPct + '% > 1%</span>'
        : '<span class="raft-pill ok">ΣN 校核一致 (' + diffPct + '%)</span>';
      var rows = pts.slice(0, 60).map(function (sp) {
        var c = (sp.cases && sp.cases[ui.loadCase]) || { N: 0, Mx: 0, My: 0 };
        var sel = ui.selected && ui.selected.type === "col" && ui.selected.id === sp.id ? " selected" : "";
        return '<tr class="clickable' + sel + '" data-rsel="col:' + esc(sp.id) + '">' +
          '<td>' + esc(sp.id) + '</td><td>' + sp.x + ',' + sp.y + '</td><td><b>' + c.N + '</b></td><td>' + c.Mx + '/' + c.My + '</td></tr>';
      }).join("");
      var extraRows = (fnd.loads.extra || []).map(function (ex, idx) {
        return '<div class="raft-item-row"><span>' + esc(ex.id + " (" + ex.type + ") " + (ex.N || ex.q || 0)) + '</span>' +
          '<button type="button" class="ibtn del" data-rdel="extra:' + idx + '">✕</button></div>';
      }).join("");
      return '' +
        '<div class="raft-card"><div class="raft-card-ttl"><span>上部反力汇总 (' + ui.loadCase + ')</span>' + warnHtml + '</div>' +
          '<div style="font-size:11.5px;color:var(--tx-2);margin-bottom:6px">提取柱/墙底点：<b>' + pts.length + '</b> 个 ｜ ΣN = <b>' + (fnd.loads.extractedSumN || 0) + ' kN</b></div>' +
          '<div style="max-height:240px;overflow:auto"><table class="raft-tbl"><thead><tr><th>编号</th><th>坐标</th><th>N(kN)</th><th>Mx/My</th></tr></thead><tbody>' +
          (rows || '<tr><td colspan="4" style="color:var(--tx-3)">尚未读取上部荷载，请点击工具条「读取上部荷载」</td></tr>') +
          '</tbody></table></div></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">附加荷载 (' + (fnd.loads.extra || []).length + ')</div>' +
          (extraRows || '<div style="font-size:11px;color:var(--tx-3)">无附加荷载</div>') + '</div>';
    }

    function buildStep3HTML() {
      function listCard(title, type, arr, fmt) {
        var rows = (arr || []).map(function (it) {
          var sel = ui.selected && ui.selected.type === type && ui.selected.id === it.id ? " selected" : "";
          return '<div class="raft-item-row' + sel + '" data-rsel="' + type + ':' + esc(it.id) + '">' +
            '<span>' + esc(fmt(it)) + '</span>' +
            '<button type="button" class="ibtn del" data-rdel="' + type + ':' + esc(it.id) + '" title="删除">✕</button></div>';
        }).join("");
        return '<div class="raft-card"><div class="raft-card-ttl">' + title + ' (' + (arr || []).length + ')</div>' +
          (rows || '<div style="font-size:11px;color:var(--tx-3)">暂无</div>') + '</div>';
      }
      var propHtml = buildSelectedPropHTML();
      return propHtml +
        listCard("筏板轮廓", "raft", fnd.rafts, function (r) {
          return r.name + "  h=" + Math.round(r.h * 1000) + "mm" + (r.holes && r.holes.length ? " (" + r.holes.length + "洞)" : "");
        }) +
        listCard("柱墩", "pier", fnd.piers, function (d) { return d.name + "  " + d.bx + "×" + d.by + " hd=" + d.hd; }) +
        listCard("局部加厚/下沉区", "thicken", fnd.thickenZones, function (z) { return z.name + "  h=" + Math.round(z.h * 1000) + "mm"; }) +
        listCard("集水坑", "sump", fnd.sumps, function (s) { return s.name + "  " + s.lx + "×" + s.ly + "×" + s.depth; }) +
        listCard("后浇带 / 分区k / 梁 / 桩", "extraComp",
          (fnd.postPourStrips || []).concat(fnd.kZones || [], fnd.beams || [], fnd.piles || []),
          function (x) { return (x.name || x.id) + (x.k ? " k=" + x.k : (x.Ra ? " Ra=" + x.Ra : "")); });
    }

    function buildSelectedPropHTML() {
      if (!ui.selected) { return ""; }
      var t = ui.selected.type, id = ui.selected.id;
      if (t === "raft") {
        var r = (fnd.rafts || []).find(function (x) { return x.id === id; });
        if (!r) { return ""; }
        var warnH = r.h < 0.4 ? '<div style="color:var(--warn-tx);font-size:11px;margin-top:4px">⚠ h &lt; 400mm，建议加大板厚</div>' : "";
        return '<div class="raft-card" style="border-color:var(--accent-bd)"><div class="raft-card-ttl">选中属性：' + esc(r.name) + '</div><div class="raft-form-grid">' +
          '<label>名称</label><input type="text" data-selp="name" value="' + esc(r.name) + '"/><span class="rf-unit"></span>' +
          '<label>板厚 h</label><input type="number" data-selp="h" value="' + r.h + '" step="0.05"/><span class="rf-unit">m</span>' +
          '<label>底标高</label><input type="number" data-selp="zBottom" value="' + r.zBottom + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>覆写 k</label><input type="number" data-selp="k" value="' + (r.k == null ? "" : r.k) + '" placeholder="继承"/><span class="rf-unit">kN/m³</span>' +
        '</div>' + warnH + '</div>';
      }
      if (t === "pier") {
        var pd = (fnd.piers || []).find(function (x) { return x.id === id; });
        if (!pd) { return ""; }
        return '<div class="raft-card" style="border-color:var(--accent-bd)"><div class="raft-card-ttl">选中属性：' + esc(pd.name) + '</div><div class="raft-form-grid">' +
          '<label>墩宽 bx</label><input type="number" data-selp="bx" value="' + pd.bx + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>墩长 by</label><input type="number" data-selp="by" value="' + pd.by + '" step="0.1"/><span class="rf-unit">m</span>' +
          '<label>墩高 hd</label><input type="number" data-selp="hd" value="' + pd.hd + '" step="0.05"/><span class="rf-unit">m</span>' +
        '</div></div>';
      }
      return "";
    }

    function buildStep4HTML() {
      var md = fnd.mesh && fnd.mesh.data;
      var chk = fnd.checks;
      var statHtml = md
        ? '<div style="font-size:11.5px;line-height:1.6">节点数：<b>' + md.stats.nNodes + '</b> ｜ 单元数：<b>' + md.stats.nElems + '</b><br/>筏板总面积：<b>' + md.stats.totalArea + ' m²</b> ｜ 最差长宽比：<b>' + md.stats.worstAspect + '</b></div>'
        : '<div style="font-size:11px;color:var(--tx-3)">尚未划分网格，点击工具条「划分网格」生成</div>';
      var chkRows = (chk && chk.items || []).map(function (it) {
        var pill = it.severity === "error" ? '<span class="raft-pill err">错误</span>' : '<span class="raft-pill warn">警告</span>';
        var locAttr = it.loc ? ' data-rloc="' + it.loc[0] + ',' + it.loc[1] + '"' : "";
        return '<div class="raft-item-row"' + locAttr + ' style="align-items:flex-start;flex-direction:column;gap:2px">' +
          '<div>' + pill + ' <b>' + esc(it.code + " " + it.title) + '</b></div>' +
          '<div style="font-size:10.5px;color:var(--tx-2)">' + esc(it.detail) + '</div></div>';
      }).join("");
      return '' +
        '<div class="raft-card"><div class="raft-card-ttl">网格参数与统计</div><div class="raft-form-grid">' +
          '<label>目标单元尺寸</label><input type="number" data-rmesh="size" value="' + (fnd.mesh.size || 1.0) + '" step="0.1" min="0.25" max="3"/><span class="rf-unit">m</span>' +
        '</div><div style="margin-top:6px">' + statHtml + '</div></div>' +
        '<div class="raft-card"><div class="raft-card-ttl"><span>模型检查规则</span>' +
          (chk ? '<span class="raft-pill ' + (chk.nErr ? "err" : "ok") + '">' + chk.nErr + ' 错 / ' + chk.nWarn + ' 警</span>' : '') + '</div>' +
          (chkRows || '<div style="font-size:11px;color:var(--ok-dot)">✔ 未发现阻断错误或警告</div>') + '</div>';
    }

    function buildStep5HTML() {
      var res = fnd.results;
      if (!res || !res.verifications) {
        return '<div class="raft-card"><div class="raft-card-ttl">计算与结果验算</div>' +
          '<div style="font-size:11.5px;color:var(--tx-2)">点击上方工具条 <b>⚡ 计算</b> 执行弹性地基板有限元求解与规范验算。</div></div>';
      }
      var v = res.verifications;
      function pill(ok) { return '<span class="raft-pill ' + (ok ? "ok" : "err") + '">' + (ok ? "通过" : "超限") + '</span>'; }
      var punchRows = (v.punching.rows || []).map(function (r) {
        return '<tr class="clickable" data-rpunch="' + esc(r.id) + '"><td>' + esc(r.id) + '</td><td>' + r.tauMax + '</td><td>' + r.tauLim + '</td><td>' + pill(r.pass) + ' ' + r.ratio + '</td></tr>';
      }).join("");
      return '' +
        '<div class="raft-card"><div class="raft-card-ttl"><span>平衡与验算结论</span>' + pill(v.allPass) + '</div>' +
          '<div style="font-size:11px;color:var(--tx-2);margin-bottom:5px">ΣN=' + res.summary.sumLoadSLS + ' kN ｜ ΣR=' + res.summary.sumRTotalSLS + ' kN（误差 ' + res.summary.eqErrPctSLS + '%）</div>' +
          '<table class="raft-tbl"><tbody>' +
            '<tr><td>地基承载力</td><td>' + v.bearing.pkAvg + ' / ' + v.bearing.pkMax + ' kPa</td><td>' + pill(v.bearing.pass) + '</td></tr>' +
            '<tr><td>准永久偏心距</td><td>' + v.eccentricity.ex + ' / ' + v.eccentricity.ey + ' m</td><td>' + pill(v.eccentricity.pass) + '</td></tr>' +
            '<tr><td>柱下冲切</td><td>最大比 ' + v.punching.maxRatio + '</td><td>' + pill(v.punching.pass) + '</td></tr>' +
            '<tr><td>h0 处受剪</td><td>最大比 ' + v.shear.maxRatio + '</td><td>' + pill(v.shear.pass) + '</td></tr>' +
            '<tr><td>抗浮稳定 Kw</td><td>' + v.antiFloat.Kw + ' (≥' + v.antiFloat.KwLim + ')</td><td>' + pill(v.antiFloat.pass) + '</td></tr>' +
            '<tr><td>沉降 / 倾斜</td><td>' + v.settlement.maxW + 'mm / ' + v.settlement.tilt + '</td><td>' + pill(v.settlement.pass) + '</td></tr>' +
          '</tbody></table></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">逐柱冲切明细（点击定位临界截面）</div>' +
          '<div style="max-height:200px;overflow:auto"><table class="raft-tbl"><thead><tr><th>柱</th><th>τmax</th><th>限值</th><th>利用比</th></tr></thead><tbody>' +
          (punchRows || '<tr><td colspan="4">—</td></tr>') + '</tbody></table></div></div>';
    }

    function buildStep6HTML() {
      var gr = fnd.results && fnd.results.rebar && fnd.results.rebar.grouped;
      if (!gr) {
        return '<div class="raft-card"><div class="raft-card-ttl">配筋设计与施工图</div>' +
          '<div style="font-size:11.5px;color:var(--tx-2)">请先在第 5 步完成计算，系统将自动生成通长筋+附加筋归并方案与裂缝验算。</div></div>';
      }
      var addHtml = gr.addZones.length
        ? gr.addZones.map(function (z) {
            return '<div style="font-size:11.5px;margin:3px 0">• ' + esc(z.label) + '：<b>' + esc(z.tag) + '</b>（' + z.elemCount + ' 单元）</div>';
          }).join("")
        : '<div style="font-size:11px;color:var(--ok-dot)">✔ 通长筋已全板包络，无需局部附加筋</div>';
      var detHtml = gr.detailing.map(function (d) {
        return '<div style="font-size:11px;margin:3px 0"><span class="raft-pill ' + (d.ok ? "ok" : "err") + '">' + (d.ok ? "满足" : "超限") + '</span> ' + esc(d.item + "：" + d.note) + '</div>';
      }).join("");
      return '' +
        '<div class="raft-card"><div class="raft-card-ttl">通长筋归并方案</div><table class="raft-tbl"><tbody>' +
          '<tr><td>X向板底通长</td><td><b>' + esc(gr.base.xBot.text) + '</b></td><td>' + gr.base.xBot.area + ' mm²/m</td></tr>' +
          '<tr><td>Y向板底通长</td><td><b>' + esc(gr.base.yBot.text) + '</b></td><td>' + gr.base.yBot.area + ' mm²/m</td></tr>' +
          '<tr><td>X向板顶通长</td><td><b>' + esc(gr.base.xTop.text) + '</b></td><td>' + gr.base.xTop.area + ' mm²/m</td></tr>' +
          '<tr><td>Y向板顶通长</td><td><b>' + esc(gr.base.yTop.text) + '</b></td><td>' + gr.base.yTop.area + ' mm²/m</td></tr>' +
        '</tbody></table></div>' +
        '<div class="raft-card"><div class="raft-card-ttl">局部附加筋区域</div>' + addHtml + '</div>' +
        '<div class="raft-card"><div class="raft-card-ttl">构造与裂缝检查</div>' + detHtml + '</div>';
    }

    /* ---------- 云图取值 ---------- */
    function getElemScalar(idx) {
      var meta = CONTOUR_META[ui.contourVar];
      if (!meta || !fnd.results) { return null; }
      if (meta.source === "rebar") {
        var rArr = fnd.results.rebar && fnd.results.rebar.elems;
        return rArr && rArr[idx] ? rArr[idx][ui.contourVar] : null;
      }
      var cb = fnd.results.combos && fnd.results.combos[ui.comboId];
      if (!cb) { cb = fnd.results.combos && fnd.results.combos.SLS; }
      return cb && cb.data && cb.data.elems[idx] ? cb.data.elems[idx][ui.contourVar] : null;
    }

    function getContourRange() {
      var md = fnd.mesh && fnd.mesh.data;
      if (!md || !fnd.results) { return { lo: 0, hi: 1, maxIdx: -1, minIdx: -1 }; }
      var lo = Infinity, hi = -Infinity, maxIdx = -1, minIdx = -1;
      for (var i = 0; i < md.elems.length; i++) {
        var v = getElemScalar(i);
        if (v == null || !isFinite(v)) { continue; }
        if (v < lo) { lo = v; minIdx = i; }
        if (v > hi) { hi = v; maxIdx = i; }
      }
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (Math.abs(hi - lo) < 1e-6) { hi = lo + 1; }
      return {
        lo: ui.legendLo != null ? ui.legendLo : lo,
        hi: ui.legendHi != null ? ui.legendHi : hi,
        rawLo: lo, rawHi: hi, maxIdx: maxIdx, minIdx: minIdx
      };
    }

    /* ---------- 2D / 3D 画布绘制 ---------- */
    function draw() {
      if (!canvas || !ctx) { return; }
      var cw = canvas.clientWidth || 800, ch = canvas.clientHeight || 600;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var isLight = document.body.classList.contains("light");
      ctx.fillStyle = isLight ? "#f4f6f9" : "#12151b";
      ctx.fillRect(0, 0, cw, ch);

      if (ui.view3d) {
        draw3D(cw, ch, isLight);
      } else {
        draw2D(cw, ch, isLight);
      }
      updateLegendUI();
      updateStatusBar();
    }

    function draw2D(cw, ch, isLight) {
      // 1. 背景坐标网格
      if (ui.showAxes) {
        var tl = s2w(0, 0), br = s2w(cw, ch);
        var step = ui.cam2d.scale > 40 ? 1 : (ui.cam2d.scale > 15 ? 2 : 5);
        ctx.strokeStyle = isLight ? "rgba(100,116,139,0.16)" : "rgba(148,163,184,0.10)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (var gx = Math.floor(tl[0] / step) * step; gx <= br[0]; gx += step) {
          var sx = w2s(gx, 0)[0];
          ctx.moveTo(sx, 0); ctx.lineTo(sx, ch);
        }
        for (var gy = Math.floor(br[1] / step) * step; gy <= tl[1]; gy += step) {
          var sy = w2s(0, gy)[1];
          ctx.moveTo(0, sy); ctx.lineTo(cw, sy);
        }
        ctx.stroke();
      }

      var showContour = (ui.activeStep === 5 || ui.activeStep === 6) && fnd.results && fnd.mesh && fnd.mesh.data;
      var md = fnd.mesh && fnd.mesh.data;

      // 2. 筏板轮廓填充
      (fnd.rafts || []).forEach(function (r) {
        if (!r.pts || r.pts.length < 3) { return; }
        var isSel = ui.selected && ui.selected.type === "raft" && ui.selected.id === r.id;
        ctx.beginPath();
        r.pts.forEach(function (pt, idx) {
          var p = w2s(pt[0], pt[1]);
          if (idx === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); }
        });
        ctx.closePath();
        if (!showContour) {
          ctx.fillStyle = isSel ? "rgba(59,130,246,0.22)" : "rgba(59,130,246,0.10)";
          ctx.fill();
        }
        ctx.strokeStyle = isSel ? "#60a5fa" : (isLight ? "#1e40af" : "#60a5fa");
        ctx.lineWidth = isSel ? 2.5 : 1.8;
        ctx.stroke();

        // 板洞
        (r.holes || []).forEach(function (h) {
          ctx.beginPath();
          (h.pts || []).forEach(function (pt, idx) {
            var p = w2s(pt[0], pt[1]);
            if (idx === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); }
          });
          ctx.closePath();
          ctx.fillStyle = isLight ? "#f4f6f9" : "#12151b";
          ctx.fill();
          ctx.strokeStyle = "#ef4444";
          ctx.setLineDash([5, 3]);
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.setLineDash([]);
        });

        // 拖拽顶点句柄
        if (ui.activeStep === 3 && isSel) {
          r.pts.forEach(function (pt) {
            var p = w2s(pt[0], pt[1]);
            ctx.fillStyle = "#3b82f6";
            ctx.fillRect(p[0] - 4, p[1] - 4, 8, 8);
          });
        }
      });

      // 3. 结果云图或有限元网格
      if (md && (showContour || ui.showMesh)) {
        var rng = showContour ? getContourRange() : null;
        var exceedSet = {};
        if (showContour && ui.showOverlay && fnd.results.verifications && fnd.results.verifications.bearing) {
          (fnd.results.verifications.bearing.exceedElems || []).forEach(function (id) { exceedSet[id] = true; });
        }
        var nodeById = {};
        md.nodes.forEach(function (n) { nodeById[n.id] = n; });
        md.elems.forEach(function (el, idx) {
          ctx.beginPath();
          el.nodes.forEach(function (nid, k) {
            var nd = nodeById[nid];
            var p = w2s(nd.x, nd.y);
            if (k === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); }
          });
          ctx.closePath();
          if (showContour) {
            var val = getElemScalar(idx);
            var t = (val - rng.lo) / Math.max(1e-9, rng.hi - rng.lo);
            ctx.fillStyle = (ui.contourVar === "pk" && exceedSet[el.id]) ? "rgba(220,38,38,0.88)" : jetColor(t);
            ctx.globalAlpha = 0.78;
            ctx.fill();
            ctx.globalAlpha = 1.0;
          }
          if (ui.showMesh) {
            ctx.strokeStyle = isLight ? "rgba(30,41,59,0.22)" : "rgba(226,232,240,0.16)";
            ctx.lineWidth = 0.7;
            ctx.stroke();
          }
        });

        // 最大/最小值位置标注
        if (showContour && rng.maxIdx >= 0) {
          var maxEl = md.elems[rng.maxIdx], minEl = md.elems[rng.minIdx];
          var pMax = w2s(maxEl.cx, maxEl.cy), pMin = w2s(minEl.cx, minEl.cy);
          ctx.font = "bold 11px sans-serif";
          ctx.fillStyle = "#ef4444";
          ctx.fillText("MAX " + rng.rawHi.toFixed(2), pMax[0] + 6, pMax[1] - 4);
          ctx.fillStyle = "#38bdf8";
          ctx.fillText("MIN " + rng.rawLo.toFixed(2), pMin[0] + 6, pMin[1] + 12);
        }
      }

      // 4. 局部构件：加厚区、分区k、柱墩、集水坑、后浇带、地基梁、桩
      (fnd.thickenZones || []).forEach(function (tz) {
        ctx.beginPath();
        (tz.pts || []).forEach(function (pt, i) { var p = w2s(pt[0], pt[1]); if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
        ctx.closePath();
        ctx.fillStyle = "rgba(168,85,247,0.18)"; ctx.fill();
        ctx.strokeStyle = "#a855f7"; ctx.setLineDash([6, 3]); ctx.lineWidth = 1.4; ctx.stroke(); ctx.setLineDash([]);
      });
      (fnd.kZones || []).forEach(function (kz) {
        ctx.beginPath();
        (kz.pts || []).forEach(function (pt, i) { var p = w2s(pt[0], pt[1]); if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
        ctx.closePath();
        ctx.fillStyle = "rgba(20,184,166,0.14)"; ctx.fill();
        ctx.strokeStyle = "#14b8a6"; ctx.setLineDash([4, 4]); ctx.lineWidth = 1.3; ctx.stroke(); ctx.setLineDash([]);
      });
      (fnd.piers || []).forEach(function (pd) {
        var p1 = w2s(pd.x - pd.bx * 0.5, pd.y + pd.by * 0.5);
        var p2 = w2s(pd.x + pd.bx * 0.5, pd.y - pd.by * 0.5);
        ctx.fillStyle = "rgba(245,158,11,0.25)";
        ctx.fillRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
        ctx.strokeRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
        ctx.setLineDash([]);
      });
      (fnd.sumps || []).forEach(function (sp) {
        var p1 = w2s(sp.x - sp.lx * 0.5, sp.y + sp.ly * 0.5);
        var p2 = w2s(sp.x + sp.lx * 0.5, sp.y - sp.ly * 0.5);
        ctx.fillStyle = "rgba(6,182,212,0.28)";
        ctx.fillRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
        ctx.strokeStyle = "#06b6d4"; ctx.lineWidth = 1.6;
        ctx.strokeRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
      });
      (fnd.postPourStrips || []).forEach(function (st) {
        var a = w2s(st.x1, st.y1), b = w2s(st.x2, st.y2);
        ctx.strokeStyle = "#f43f5e"; ctx.lineWidth = Math.max(4, (st.width || 0.8) * ui.cam2d.scale * 0.5);
        ctx.setLineDash([8, 4]); ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
      });
      (fnd.beams || []).forEach(function (bm) {
        var a = w2s(bm.x1, bm.y1), b = w2s(bm.x2, bm.y2);
        ctx.strokeStyle = "#fb923c"; ctx.lineWidth = Math.max(3, (bm.b || 0.5) * ui.cam2d.scale);
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      });
      (fnd.piles || []).forEach(function (pl) {
        var p = w2s(pl.x, pl.y);
        var rad = Math.max(4, (pl.d || 0.6) * 0.5 * ui.cam2d.scale);
        ctx.beginPath(); ctx.arc(p[0], p[1], rad, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(16,185,129,0.35)"; ctx.fill();
        ctx.strokeStyle = "#10b981"; ctx.lineWidth = 1.5; ctx.stroke();
      });

      // 5. 柱/墙底截面 + 荷载圆点 + 冲切利用比叠加
      var punchById = {};
      if (fnd.results && fnd.results.verifications && fnd.results.verifications.punching) {
        fnd.results.verifications.punching.rows.forEach(function (r) { punchById[r.id] = r; });
      }
      var maxN = 1;
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
        var c = sp.cases && sp.cases[ui.loadCase];
        if (c && Math.abs(c.N) > maxN) { maxN = Math.abs(c.N); }
      });

      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
        var p = w2s(sp.x, sp.y);
        var wpx = Math.max(6, (sp.bx || 0.5) * ui.cam2d.scale);
        var hpx = Math.max(6, (sp.by || 0.5) * ui.cam2d.scale);
        ctx.fillStyle = isLight ? "#1e293b" : "#e2e8f0";
        ctx.fillRect(p[0] - wpx * 0.5, p[1] - hpx * 0.5, wpx, hpx);

        if (ui.showLoads && (ui.activeStep === 2 || !showContour)) {
          var c = sp.cases && sp.cases[ui.loadCase];
          var N = c ? c.N : 0;
          if (Math.abs(N) > 1e-3) {
            var rad = 6 + 14 * Math.sqrt(Math.abs(N) / maxN);
            ctx.beginPath(); ctx.arc(p[0], p[1], rad, 0, Math.PI * 2);
            ctx.fillStyle = N >= 0 ? "rgba(239,68,68,0.22)" : "rgba(59,130,246,0.22)";
            ctx.fill();
            ctx.strokeStyle = N >= 0 ? "#ef4444" : "#3b82f6"; ctx.lineWidth = 1.2; ctx.stroke();
            if (ui.showLabels) {
              ctx.font = "10.5px sans-serif";
              ctx.fillStyle = isLight ? "#b91c1c" : "#fca5a5";
              ctx.fillText(Math.round(N) + "kN", p[0] + rad + 2, p[1] + 3);
            }
          }
        }

        // 冲切利用比叠加 + 选中柱临界截面虚线框
        var pr = punchById[sp.id];
        if (showContour && ui.showOverlay && pr) {
          ctx.font = "bold 10.5px sans-serif";
          ctx.fillStyle = pr.pass ? "#10b981" : "#ef4444";
          ctx.fillText("冲" + pr.ratio.toFixed(2), p[0] + wpx * 0.5 + 3, p[1] - 4);
          if (ui.selectedPunchId === sp.id) {
            var cp1 = w2s(sp.x - pr.cx1 * 0.5, sp.y + pr.cy1 * 0.5);
            var cp2 = w2s(sp.x + pr.cx1 * 0.5, sp.y - pr.cy1 * 0.5);
            ctx.strokeStyle = pr.pass ? "#38bdf8" : "#ef4444";
            ctx.lineWidth = 2; ctx.setLineDash([6, 3]);
            ctx.strokeRect(cp1[0], cp1[1], cp2[0] - cp1[0], cp2[1] - cp1[1]);
            ctx.setLineDash([]);
          }
        }
      });

      // 6. 偏心距合力点与形心标记
      if (showContour && ui.showOverlay && fnd.results.verifications && fnd.results.verifications.eccentricity) {
        var ec = fnd.results.verifications.eccentricity;
        var pc = w2s(ec.centroid[0], ec.centroid[1]);
        var pf = w2s(ec.forceCenter[0], ec.forceCenter[1]);
        ctx.strokeStyle = "#eab308"; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(pc[0] - 6, pc[1]); ctx.lineTo(pc[0] + 6, pc[1]);
        ctx.moveTo(pc[0], pc[1] - 6); ctx.lineTo(pc[0], pc[1] + 6); ctx.stroke();
        ctx.fillStyle = "#f97316"; ctx.beginPath(); ctx.arc(pf[0], pf[1], 4, 0, Math.PI * 2); ctx.fill();
      }

      // 7. 剖切线
      if (ui.activeCut) {
        var ca = w2s(ui.activeCut.x1, ui.activeCut.y1), cb = w2s(ui.activeCut.x2, ui.activeCut.y2);
        ctx.strokeStyle = "#f43f5e"; ctx.lineWidth = 2.2; ctx.setLineDash([8, 4]);
        ctx.beginPath(); ctx.moveTo(ca[0], ca[1]); ctx.lineTo(cb[0], cb[1]); ctx.stroke(); ctx.setLineDash([]);
      }

      // 8. 橡皮筋预览与捕捉点
      if (ui.draftPts.length && ui.snapPt) {
        var p0 = w2s(ui.draftPts[0][0], ui.draftPts[0][1]);
        var pm = w2s(ui.snapPt.x, ui.snapPt.y);
        ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 1.6; ctx.setLineDash([5, 3]);
        if (ui.tool === "rect" || ui.tool === "hole" || ui.tool === "thicken" || ui.tool === "kzone") {
          ctx.strokeRect(Math.min(p0[0], pm[0]), Math.min(p0[1], pm[1]), Math.abs(pm[0] - p0[0]), Math.abs(pm[1] - p0[1]));
        } else {
          ctx.beginPath();
          ui.draftPts.forEach(function (pt, idx) { var sp = w2s(pt[0], pt[1]); if (idx) { ctx.lineTo(sp[0], sp[1]); } else { ctx.moveTo(sp[0], sp[1]); } });
          ctx.lineTo(pm[0], pm[1]);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      if (ui.snapPt && ui.tool !== "select") {
        var sn = w2s(ui.snapPt.x, ui.snapPt.y);
        ctx.strokeStyle = "#38bdf8"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(sn[0], sn[1], 5, 0, Math.PI * 2); ctx.stroke();
      }
    }

    function draw3D(cw, ch, isLight) {
      var md = fnd.mesh && fnd.mesh.data;
      var showDeform = (ui.activeStep === 5 || ui.activeStep === 6) && fnd.results && md;
      var rng = showDeform ? getContourRange() : null;
      var combo = showDeform && (fnd.results.combos[ui.comboId] || fnd.results.combos.SLS);

      if (md && md.elems.length) {
        var nodeById = {};
        var nodeIdx = {};
        md.nodes.forEach(function (n, idx) { nodeById[n.id] = n; nodeIdx[n.id] = idx; });
        var faces = md.elems.map(function (el, idx) {
          var ptsTop = el.nodes.map(function (nid) {
            var n = nodeById[nid];
            var dz = showDeform ? -(combo.data.wNodes[nodeIdx[nid]] / 1000) * ui.deformScale3d : 0;
            return project3d(n.x, n.y, dz);
          });
          var avgD = (ptsTop[0][2] + ptsTop[1][2] + ptsTop[2][2] + ptsTop[3][2]) * 0.25;
          var val = showDeform ? getElemScalar(idx) : el.h;
          return { el: el, pts: ptsTop, depth: avgD, val: val };
        });
        faces.sort(function (a, b) { return a.depth - b.depth; });
        faces.forEach(function (f) {
          ctx.beginPath();
          f.pts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
          ctx.closePath();
          if (showDeform) {
            var t = (f.val - rng.lo) / Math.max(1e-9, rng.hi - rng.lo);
            ctx.fillStyle = jetColor(t);
            ctx.globalAlpha = 0.85;
          } else {
            ctx.fillStyle = f.el.h > (fnd.rafts[0] ? fnd.rafts[0].h + 0.05 : 1.05) ? "#d97706" : "#3b82f6";
            ctx.globalAlpha = 0.55;
          }
          ctx.fill();
          ctx.globalAlpha = 1.0;
          ctx.strokeStyle = isLight ? "rgba(15,23,42,0.28)" : "rgba(226,232,240,0.25)";
          ctx.lineWidth = 0.6;
          ctx.stroke();
        });
      } else {
        (fnd.rafts || []).forEach(function (r) {
          var pts = (r.pts || []).map(function (pt) { return project3d(pt[0], pt[1], 0); });
          var bot = (r.pts || []).map(function (pt) { return project3d(pt[0], pt[1], -r.h); });
          ctx.fillStyle = "rgba(59,130,246,0.35)"; ctx.strokeStyle = "#60a5fa"; ctx.lineWidth = 1.4;
          ctx.beginPath();
          pts.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
          ctx.closePath(); ctx.fill(); ctx.stroke();
          ctx.beginPath();
          bot.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
          ctx.closePath(); ctx.stroke();
        });
      }

      // 3D 柱底短段与桩体
      (fnd.loads && fnd.loads.superPoints || []).forEach(function (sp) {
        var a = project3d(sp.x, sp.y, 0), b = project3d(sp.x, sp.y, 2.2);
        ctx.strokeStyle = isLight ? "#334155" : "#cbd5e1"; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      });
      (fnd.piles || []).forEach(function (pl) {
        var a = project3d(pl.x, pl.y, -1.0), b = project3d(pl.x, pl.y, -Math.min(8, pl.L || 6));
        ctx.strokeStyle = "#10b981"; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      });
    }

    /* ---------- 色带图例 & 状态栏 & 剖切曲线弹窗 ---------- */
    function updateLegendUI() {
      var el = $("raftLegend");
      if (!el) { return; }
      var show = (ui.activeStep === 5 || ui.activeStep === 6) && fnd.results && fnd.mesh && fnd.mesh.data;
      el.classList.toggle("hidden", !show);
      if (!show) { return; }
      var meta = CONTOUR_META[ui.contourVar] || CONTOUR_META.pk;
      var rng = getContourRange();
      $("rlTitle").textContent = meta.label + " (" + meta.unit + ") · " + meta.note;
      $("rlMin").textContent = rng.lo.toFixed(2);
      $("rlMax").textContent = rng.hi.toFixed(2);
    }

    function updateStatusBar() {
      var cmdEl = $("raftStatusCmd"), coordEl = $("raftStatusCoord");
      if (cmdEl) { cmdEl.textContent = TOOL_HINTS[ui.tool] || TOOL_HINTS.select; }
      if (coordEl) {
        var pt = ui.snapPt || ui.hoverWorld;
        coordEl.textContent = pt ? ("X=" + pt.x.toFixed(2) + "m, Y=" + pt.y.toFixed(2) + "m" + (pt.tag ? " [" + pt.tag + "]" : "")) : "就绪";
      }
    }

    function drawCutPopup() {
      var pop = $("raftCutPopup"), cv = $("raftCutCanvas");
      if (!pop || !cv) { return; }
      if (!ui.activeCut || !fnd.results) { pop.classList.add("hidden"); return; }
      var prof = RF.sampleSectionCut(fnd, ui.activeCut.x1, ui.activeCut.y1, ui.activeCut.x2, ui.activeCut.y2, ui.comboId, 48);
      if (!prof || !prof.samples.length) { pop.classList.add("hidden"); return; }
      pop.classList.remove("hidden");
      var c2 = cv.getContext("2d");
      var W = cv.width = cv.clientWidth || 420, H = cv.height = 180;
      c2.clearRect(0, 0, W, H);
      var key = ui.cutVar || "pk";
      var vals = prof.samples.map(function (s) { return s[key]; });
      var minV = Math.min.apply(null, vals), maxV = Math.max.apply(null, vals);
      if (Math.abs(maxV - minV) < 1e-6) { maxV = minV + 1; }
      var pad = 28;
      c2.strokeStyle = "#3b82f6"; c2.lineWidth = 2; c2.beginPath();
      prof.samples.forEach(function (s, idx) {
        var px = pad + (s.s / Math.max(1e-6, prof.L)) * (W - 2 * pad);
        var py = H - pad - ((s[key] - minV) / (maxV - minV)) * (H - 2 * pad);
        if (idx === 0) { c2.moveTo(px, py); } else { c2.lineTo(px, py); }
      });
      c2.stroke();
      c2.fillStyle = "#94a3b8"; c2.font = "11px sans-serif";
      c2.fillText("L=" + prof.L + "m  min=" + minV.toFixed(2) + "  max=" + maxV.toFixed(2), pad, 15);
    }

    function showPunchCard(colId) {
      var card = $("raftPunchCard");
      if (!card) { return; }
      ui.selectedPunchId = colId;
      var row = colId && fnd.results && fnd.results.verifications &&
        fnd.results.verifications.punching.rows.find(function (r) { return r.id === colId; });
      if (!row) { card.classList.add("hidden"); return; }
      card.classList.remove("hidden");
      card.innerHTML = '<div style="display:flex;justify-content:space-between;margin-bottom:4px"><b>冲切验算：' + esc(row.label) + '</b><button type="button" class="ibtn ghost" id="raftPunchClose">✕</button></div>' +
        '<div>位置：' + row.posType + ' ｜ h0=' + row.h0 + 'm ｜ um=' + row.um + 'm</div>' +
        '<div>Nd=' + row.Nd + 'kN ｜ 净冲切力 Fl=' + row.Fl + 'kN</div>' +
        '<div>τv=' + row.tauV + ' + τM=' + row.tauM + ' = <b>' + row.tauMax + ' kPa</b></div>' +
        '<div>限值 0.7βhftη = <b>' + row.tauLim + ' kPa</b> ｜ 利用比 <b>' + row.ratio + '</b></div>';
      var cl = $("raftPunchClose");
      if (cl) { cl.onclick = function () { ui.selectedPunchId = null; card.classList.add("hidden"); draw(); }; }
      draw();
    }

    /* ---------- 动作派发 ---------- */
    function handleAction(act) {
      if (!act) { return; }
      if (act.indexOf("tool:") === 0) {
        setTool(act.slice(5));
        return;
      }
      if (act === "extractSuper") {
        pushUndo();
        var sctx = host && host.getSuperContext ? host.getSuperContext() : null;
        var res = RF.extractSuperLoads(fnd, sctx);
        if (!res.ok) { alert(res.error); }
        else { fitView(); }
        refreshAll();
      } else if (act === "autoOutline") {
        var cant = parseFloat(prompt("输入外挑长度 (m，默认 1.0)：", "1.0"));
        if (!isFinite(cant) || cant < 0) { return; }
        pushUndo();
        var r = RF.autoOutlineFromLoads(fnd, cant, { h: 1.0 });
        if (!r) { alert("请先在第 2 步「读取上部荷载」，或使用矩形/多边形手动绘制筏板。"); return; }
        ui.selected = { type: "raft", id: r.id };
        if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[3] = true; }
        fitView();
        refreshAll();
      } else if (act === "batchPier") {
        pushUndo();
        (fnd.loads.superPoints || []).forEach(function (sp, idx) {
          fnd.piers.push({ id: "PD" + (fnd.piers.length + 1), name: "柱墩 " + sp.id, x: sp.x, y: sp.y, bx: 2.2, by: 2.2, hd: 0.4, dir: "down", slope: true, colId: sp.id });
        });
        RF.markDirty(fnd, 4);
        refreshAll();
      } else if (act === "addExtraArea") {
        var q = parseFloat(prompt("输入附加面荷载 q (kPa，向下为正)：", "20"));
        if (!isFinite(q)) { return; }
        pushUndo();
        fnd.loads.extra.push({ id: "EA" + (fnd.loads.extra.length + 1), type: "area", caseId: ui.loadCase, q: q, pts: null });
        RF.markDirty(fnd, 5);
        refreshAll();
      } else if (act === "genMesh") {
        var mr = RF.generateMesh(fnd);
        if (!mr.ok) { alert(mr.error); }
        RF.checkModel(fnd);
        refreshAll();
      } else if (act === "runCheck") {
        RF.checkModel(fnd);
        refreshAll();
      } else if (act === "solveRaft") {
        var sr = RF.solveRaft(fnd);
        if (!sr.ok) { alert(sr.error); }
        else { ui.legendLo = null; ui.legendHi = null; }
        refreshAll();
      } else if (act === "toggleOverlay") {
        ui.showOverlay = !ui.showOverlay;
        renderRibbonDynamic();
        draw();
      } else if (act === "exportPNG") {
        if (!canvas) { return; }
        var a = document.createElement("a");
        a.download = "framelab_raft_" + ui.contourVar + ".png";
        a.href = canvas.toDataURL("image/png");
        a.click();
      } else if (act === "exportSVG") {
        var svg = RF.exportRebarSVG(fnd, { light: true });
        var blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a2 = document.createElement("a");
        a2.download = "framelab_raft_rebar.svg";
        a2.href = url; a2.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      } else if (act === "calcBrief" || act === "calcDetail") {
        var html = RF.exportCalcBookHTML(fnd, act === "calcBrief" ? "brief" : "detail");
        var w = window.open("", "_blank");
        if (w) { w.document.write(html); w.document.close(); }
      }
    }

    /* ---------- 画布鼠标与键盘事件 ---------- */
    function bindCanvasEvents() {
      if (!canvas) { return; }
      canvas.addEventListener("contextmenu", function (e) { e.preventDefault(); });

      canvas.addEventListener("wheel", function (e) {
        e.preventDefault();
        var rect = canvas.getBoundingClientRect();
        var sx = e.clientX - rect.left, sy = e.clientY - rect.top;
        if (ui.view3d) {
          ui.cam3d.zoom = Math.max(0.25, Math.min(4.0, ui.cam3d.zoom * (e.deltaY < 0 ? 1.12 : 0.89)));
        } else {
          var before = s2w(sx, sy);
          ui.cam2d.scale = Math.max(2, Math.min(200, ui.cam2d.scale * (e.deltaY < 0 ? 1.15 : 0.87)));
          var after = s2w(sx, sy);
          ui.cam2d.cx += before[0] - after[0];
          ui.cam2d.cy += before[1] - after[1];
        }
        draw();
      }, { passive: false });

      canvas.addEventListener("mousedown", function (e) {
        var rect = canvas.getBoundingClientRect();
        var sx = e.clientX - rect.left, sy = e.clientY - rect.top;
        if (e.button === 1 || e.button === 2) {
          if (ui.view3d) { ui.orbitDrag = { x: sx, y: sy, yaw: ui.cam3d.yaw, pitch: ui.cam3d.pitch }; }
          else { ui.panDrag = { x: sx, y: sy, cx: ui.cam2d.cx, cy: ui.cam2d.cy }; }
          return;
        }
        if (ui.view3d) {
          ui.orbitDrag = { x: sx, y: sy, yaw: ui.cam3d.yaw, pitch: ui.cam3d.pitch };
          return;
        }
        var w = s2w(sx, sy);
        var sn = snapWorld(w[0], w[1]);

        if (ui.tool === "select") {
          // 1. 拖拽选中筏板顶点
          if (ui.activeStep === 3 && ui.selected && ui.selected.type === "raft") {
            var sr = fnd.rafts.find(function (r) { return r.id === ui.selected.id; });
            if (sr) {
              for (var vi = 0; vi < sr.pts.length; vi++) {
                var vp = w2s(sr.pts[vi][0], sr.pts[vi][1]);
                if (Math.hypot(vp[0] - sx, vp[1] - sy) <= 9) {
                  pushUndo();
                  ui.dragVertex = { raft: sr, idx: vi };
                  return;
                }
              }
            }
          }
          // 2. 第 5 步点击柱显示冲切临界截面
          if (ui.activeStep === 5 && fnd.results) {
            var hitCol = (fnd.loads.superPoints || []).find(function (sp) {
              var cp = w2s(sp.x, sp.y);
              return Math.hypot(cp[0] - sx, cp[1] - sy) <= 14;
            });
            if (hitCol) { showPunchCard(hitCol.id); return; }
          }
          // 3. 点选柱墩/筏板
          var hitPier = (fnd.piers || []).find(function (pd) {
            return Math.abs(w[0] - pd.x) <= pd.bx * 0.5 && Math.abs(w[1] - pd.y) <= pd.by * 0.5;
          });
          if (hitPier) { ui.selected = { type: "pier", id: hitPier.id }; refreshAll(); return; }
          var hitRaft = (fnd.rafts || []).find(function (r) { return RF.pointInRaft(w[0], w[1], r); });
          ui.selected = hitRaft ? { type: "raft", id: hitRaft.id } : null;
          refreshAll();
          return;
        }

        // 单点放置工具
        if (ui.tool === "pier") {
          pushUndo();
          var id = "PD" + (fnd.piers.length + 1);
          fnd.piers.push({ id: id, name: "柱墩 " + id, x: sn.x, y: sn.y, bx: 2.2, by: 2.2, hd: 0.4, dir: "down", slope: true });
          RF.markDirty(fnd, 4);
          refreshAll();
          return;
        }
        if (ui.tool === "sump") {
          pushUndo();
          var sid = "JS" + (fnd.sumps.length + 1);
          fnd.sumps.push({ id: sid, name: "集水坑 " + sid, x: sn.x, y: sn.y, lx: 1.5, ly: 1.5, depth: 1.2, wallT: 0.3, slopeAngle: 45 });
          RF.markDirty(fnd, 4);
          refreshAll();
          return;
        }
        if (ui.tool === "pile") {
          pushUndo();
          var pid = "P" + (fnd.piles.length + 1);
          fnd.piles.push({ id: pid, name: "桩 " + pid, kind: "pile", x: sn.x, y: sn.y, d: 0.6, L: 18, Ra: 1800, Rta: 600, Kp: 80000 });
          RF.markDirty(fnd, 4);
          refreshAll();
          return;
        }
        if (ui.tool === "extraPoint") {
          var Nv = parseFloat(prompt("输入附加集中力 N (kN，向下为正)：", "200"));
          if (!isFinite(Nv)) { return; }
          pushUndo();
          fnd.loads.extra.push({ id: "EP" + (fnd.loads.extra.length + 1), type: "point", caseId: ui.loadCase, x: sn.x, y: sn.y, N: Nv, Mx: 0, My: 0 });
          RF.markDirty(fnd, 5);
          refreshAll();
          return;
        }
        if (ui.tool === "offsetEdge") {
          var hitR = null, hitE = -1, bestD = 12 / ui.cam2d.scale;
          (fnd.rafts || []).forEach(function (r) {
            var pts = r.pts || [];
            for (var i = 0; i < pts.length; i++) {
              var a = pts[i], b = pts[(i + 1) % pts.length];
              var dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
              var t = Math.max(0, Math.min(1, ((w[0] - a[0]) * dx + (w[1] - a[1]) * dy) / l2));
              var d = Math.hypot(w[0] - (a[0] + t * dx), w[1] - (a[1] + t * dy));
              if (d < bestD) { bestD = d; hitR = r; hitE = i; }
            }
          });
          if (hitR && hitE >= 0) {
            var dist = parseFloat(prompt("输入该边向外偏移距离 (m，正值外扩/负值内缩)：", "0.5"));
            if (isFinite(dist)) {
              pushUndo();
              hitR.pts = RF.offsetEdge(hitR.pts, hitE, dist);
              RF.markDirty(fnd, 4);
              refreshAll();
            }
          }
          return;
        }

        // 两点 / 多点绘制工具
        ui.draftPts.push([sn.x, sn.y]);
        if (ui.tool !== "poly" && ui.draftPts.length === 2) {
          var a = ui.draftPts[0], b = ui.draftPts[1];
          ui.draftPts = [];
          if (ui.tool === "rect") {
            pushUndo();
            var rid = "R" + (fnd.rafts.length + 1);
            fnd.rafts.push({ id: rid, name: "筏板 " + rid, pts: RF.rectPoly(a[0], a[1], b[0], b[1]), h: 1.0, zBottom: fnd.params.zBottom, conc: null, k: null, holes: [] });
            ui.selected = { type: "raft", id: rid };
            RF.markDirty(fnd, 4);
          } else if (ui.tool === "hole" && fnd.rafts.length) {
            pushUndo();
            var hostR = fnd.rafts[0];
            hostR.holes = hostR.holes || [];
            hostR.holes.push({ id: "H" + (hostR.holes.length + 1), pts: RF.rectPoly(a[0], a[1], b[0], b[1]) });
            RF.markDirty(fnd, 4);
          } else if (ui.tool === "thicken") {
            pushUndo();
            var tid = "TZ" + (fnd.thickenZones.length + 1);
            fnd.thickenZones.push({ id: tid, name: "加厚区 " + tid, pts: RF.rectPoly(a[0], a[1], b[0], b[1]), h: 1.4, dzBottom: -0.4, slopeAngle: 45 });
            RF.markDirty(fnd, 4);
          } else if (ui.tool === "kzone") {
            var kv = parseFloat(prompt("输入该区域基床系数 k (kN/m³)：", "35000"));
            if (isFinite(kv) && kv > 0) {
              pushUndo();
              var kid = "KZ" + (fnd.kZones.length + 1);
              fnd.kZones.push({ id: kid, name: "分区k " + kid, pts: RF.rectPoly(a[0], a[1], b[0], b[1]), k: kv });
              RF.markDirty(fnd, 4);
            }
          } else if (ui.tool === "strip") {
            pushUndo();
            var stid = "HJ" + (fnd.postPourStrips.length + 1);
            fnd.postPourStrips.push({ id: stid, name: "后浇带 " + stid, x1: a[0], y1: a[1], x2: b[0], y2: b[1], width: 0.8 });
          } else if (ui.tool === "beam") {
            pushUndo();
            var bid = "DL" + (fnd.beams.length + 1);
            fnd.beams.push({ id: bid, name: "地基梁 " + bid, x1: a[0], y1: a[1], x2: b[0], y2: b[1], b: 0.5, h: 1.2, dir: "up" });
            RF.markDirty(fnd, 4);
          } else if (ui.tool === "extraLine") {
            var ql = parseFloat(prompt("输入附加线荷载 q (kN/m，向下为正)：", "50"));
            if (isFinite(ql)) {
              pushUndo();
              fnd.loads.extra.push({ id: "EL" + (fnd.loads.extra.length + 1), type: "line", caseId: ui.loadCase, x1: a[0], y1: a[1], x2: b[0], y2: b[1], q: ql });
              RF.markDirty(fnd, 5);
            }
          } else if (ui.tool === "cut") {
            ui.activeCut = { x1: a[0], y1: a[1], x2: b[0], y2: b[1] };
            drawCutPopup();
          }
          refreshAll();
        } else {
          draw();
        }
      });

      canvas.addEventListener("dblclick", function () {
        if (ui.tool === "poly" && ui.draftPts.length >= 3) {
          pushUndo();
          var rid = "R" + (fnd.rafts.length + 1);
          fnd.rafts.push({ id: rid, name: "筏板 " + rid, pts: ui.draftPts.slice(), h: 1.0, zBottom: fnd.params.zBottom, conc: null, k: null, holes: [] });
          ui.draftPts = [];
          ui.selected = { type: "raft", id: rid };
          RF.markDirty(fnd, 4);
          setTool("select");
          refreshAll();
        }
      });

      window.addEventListener("mousemove", function (e) {
        if (!canvas || $("raftStage").classList.contains("hidden")) { return; }
        var rect = canvas.getBoundingClientRect();
        var sx = e.clientX - rect.left, sy = e.clientY - rect.top;
        if (ui.panDrag) {
          ui.cam2d.cx = ui.panDrag.cx - (sx - ui.panDrag.x) / ui.cam2d.scale;
          ui.cam2d.cy = ui.panDrag.cy + (sy - ui.panDrag.y) / ui.cam2d.scale;
          draw(); return;
        }
        if (ui.orbitDrag) {
          ui.cam3d.yaw = ui.orbitDrag.yaw + (sx - ui.orbitDrag.x) * 0.008;
          ui.cam3d.pitch = Math.max(0.1, Math.min(1.45, ui.orbitDrag.pitch + (sy - ui.orbitDrag.y) * 0.008));
          draw(); return;
        }
        if (ui.dragVertex) {
          var wv = s2w(sx, sy);
          var snv = snapWorld(wv[0], wv[1]);
          ui.dragVertex.raft.pts[ui.dragVertex.idx] = [snv.x, snv.y];
          RF.markDirty(fnd, 4);
          draw(); return;
        }
        if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) {
          if ($("raftHoverBox")) { $("raftHoverBox").classList.add("hidden"); }
          return;
        }
        var w = s2w(sx, sy);
        ui.hoverWorld = { x: w[0], y: w[1] };
        ui.snapPt = snapWorld(w[0], w[1]);
        updateHoverBox(sx, sy, w[0], w[1]);
        updateStatusBar();
        if (ui.draftPts.length || ui.tool !== "select") { draw(); }
      });

      window.addEventListener("mouseup", function () {
        if (ui.dragVertex) { ui.dragVertex = null; refreshAll(); }
        ui.panDrag = null;
        ui.orbitDrag = null;
      });

      document.addEventListener("keydown", function (e) {
        if ($("raftStage") && $("raftStage").classList.contains("hidden")) { return; }
        if (e.key === "Escape") { ui.draftPts = []; setTool("select"); }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
      });
    }

    function updateHoverBox(sx, sy, wx, wy) {
      var hb = $("raftHoverBox");
      if (!hb) { return; }
      var md = fnd.mesh && fnd.mesh.data;
      if (!md || ui.view3d) { hb.classList.add("hidden"); return; }
      var hitIdx = -1;
      for (var i = 0; i < md.elems.length; i++) {
        var el = md.elems[i];
        if (Math.abs(wx - el.cx) <= el.dx * 0.5 && Math.abs(wy - el.cy) <= el.dy * 0.5) { hitIdx = i; break; }
      }
      if (hitIdx < 0) { hb.classList.add("hidden"); return; }
      var el = md.elems[hitIdx];
      var lines = ["单元 #" + el.id + " (" + wx.toFixed(2) + ", " + wy.toFixed(2) + ")", "h=" + Math.round(el.h * 1000) + "mm · k=" + el.k];
      if (fnd.results) {
        var val = getElemScalar(hitIdx);
        var meta = CONTOUR_META[ui.contourVar];
        if (val != null && meta) {
          lines.push("<b>" + meta.label + " = " + val.toFixed(2) + " " + meta.unit + "</b>");
        }
      }
      hb.innerHTML = lines.join("<br/>");
      hb.style.left = Math.min((canvas.clientWidth || 600) - 180, sx + 14) + "px";
      hb.style.top = Math.max(8, sy - 10) + "px";
      hb.classList.remove("hidden");
    }

    function refreshAll() {
      renderLeftPanel();
      renderRibbonDynamic();
      draw();
    }

    /* ---------- 面板与工具条事件绑定 ---------- */
    function init(hostApi) {
      host = hostApi || {};
      if (initialized) { refreshAll(); return; }
      initialized = true;
      canvas = $("raftCanvas");
      if (canvas) { ctx = canvas.getContext("2d"); }
      bindCanvasEvents();

      // 左侧步骤条
      if ($("raftStepper")) {
        $("raftStepper").addEventListener("click", function (e) {
          var b = e.target.closest("[data-rstep]");
          if (b) { setStep(Number(b.getAttribute("data-rstep"))); }
        });
      }
      if ($("raftBtnPrev")) { $("raftBtnPrev").addEventListener("click", function () { setStep(ui.activeStep - 1); }); }
      if ($("raftBtnNext")) { $("raftBtnNext").addEventListener("click", function () { setStep(ui.activeStep + 1); }); }

      // 左侧面板表单/列表委托
      if ($("raftStepBody")) {
        $("raftStepBody").addEventListener("change", function (e) {
          var t = e.target;
          var rp = t.getAttribute("data-rp");
          var rpb = t.getAttribute("data-rpb");
          var selp = t.getAttribute("data-selp");
          var rmesh = t.getAttribute("data-rmesh");
          if (rp) {
            pushUndo();
            fnd.params[rp] = (t.type === "number") ? Number(t.value) : t.value;
            fnd.params.fa = RF.computeBearingCapacity(fnd.params).fa;
            if (fnd.stepState && fnd.stepState.completed) { fnd.stepState.completed[1] = true; }
            RF.markDirty(fnd, 5);
            refreshAll();
          } else if (rpb) {
            pushUndo();
            fnd.params[rpb] = !!t.checked;
            RF.markDirty(fnd, 5);
            refreshAll();
          } else if (selp && ui.selected) {
            pushUndo();
            var arr = ui.selected.type === "raft" ? fnd.rafts : fnd.piers;
            var obj = arr.find(function (x) { return x.id === ui.selected.id; });
            if (obj) {
              obj[selp] = (t.type === "number") ? (t.value === "" ? null : Number(t.value)) : t.value;
              RF.markDirty(fnd, 4);
              refreshAll();
            }
          } else if (rmesh) {
            fnd.mesh[rmesh] = Number(t.value) || 1.0;
          }
        });

        $("raftStepBody").addEventListener("click", function (e) {
          var del = e.target.closest("[data-rdel]");
          if (del) {
            var parts = del.getAttribute("data-rdel").split(":");
            pushUndo();
            var tp = parts[0], id = parts[1];
            if (tp === "extra") { fnd.loads.extra.splice(Number(id), 1); }
            else if (tp === "raft") { fnd.rafts = fnd.rafts.filter(function (x) { return x.id !== id; }); }
            else if (tp === "pier") { fnd.piers = fnd.piers.filter(function (x) { return x.id !== id; }); }
            else if (tp === "thicken") { fnd.thickenZones = fnd.thickenZones.filter(function (x) { return x.id !== id; }); }
            else if (tp === "sump") { fnd.sumps = fnd.sumps.filter(function (x) { return x.id !== id; }); }
            else if (tp === "extraComp") {
              fnd.postPourStrips = fnd.postPourStrips.filter(function (x) { return x.id !== id; });
              fnd.kZones = fnd.kZones.filter(function (x) { return x.id !== id; });
              fnd.beams = fnd.beams.filter(function (x) { return x.id !== id; });
              fnd.piles = fnd.piles.filter(function (x) { return x.id !== id; });
            }
            RF.markDirty(fnd, 4);
            refreshAll();
            return;
          }
          var sel = e.target.closest("[data-rsel]");
          if (sel) {
            var sp = sel.getAttribute("data-rsel").split(":");
            ui.selected = { type: sp[0], id: sp[1] };
            refreshAll();
            return;
          }
          var punch = e.target.closest("[data-rpunch]");
          if (punch) { showPunchCard(punch.getAttribute("data-rpunch")); return; }
          var loc = e.target.closest("[data-rloc]");
          if (loc) {
            var xy = loc.getAttribute("data-rloc").split(",").map(Number);
            ui.cam2d.cx = xy[0]; ui.cam2d.cy = xy[1]; draw();
          }
        });
      }

      // 工具条固定区
      if ($("raftRibFixed")) {
        $("raftRibFixed").addEventListener("click", function (e) {
          var b = e.target.closest("[data-raft-fixed]");
          if (!b) { return; }
          var act = b.getAttribute("data-raft-fixed");
          if (act === "select") { setTool("select"); }
          else if (act === "undo") { undo(); }
          else if (act === "redo") { redo(); }
          else if (act === "fit") { fitView(); }
          else if (act === "view3d") { ui.view3d = !ui.view3d; syncFixedRibbonState(); draw(); }
          else if (act === "axes") { ui.showAxes = !ui.showAxes; syncFixedRibbonState(); draw(); }
          else if (act === "mesh") { ui.showMesh = !ui.showMesh; syncFixedRibbonState(); draw(); }
          else if (act === "loads") { ui.showLoads = !ui.showLoads; syncFixedRibbonState(); draw(); }
          else if (act === "labels") { ui.showLabels = !ui.showLabels; syncFixedRibbonState(); draw(); }
        });
      }

      // 工具条动态区
      if ($("raftRibDynamic")) {
        $("raftRibDynamic").addEventListener("click", function (e) {
          var b = e.target.closest("[data-raft-act]");
          if (b) { handleAction(b.getAttribute("data-raft-act")); }
        });
        $("raftRibDynamic").addEventListener("change", function (e) {
          var t = e.target;
          if (t.id === "raft-rib-soil") {
            var pr = RF.SOIL_PRESETS[t.value];
            if (pr) {
              pushUndo();
              fnd.params.soilType = t.value;
              fnd.params.k = pr.k; fnd.params.fak = pr.fak;
              fnd.params.etaB = pr.etaB; fnd.params.etaD = pr.etaD;
              fnd.params.gamma = pr.gamma; fnd.params.gammaM = pr.gammaM;
              fnd.params.fa = RF.computeBearingCapacity(fnd.params).fa;
              RF.markDirty(fnd, 5);
              refreshAll();
            }
          } else if (t.id === "raft-rib-case") {
            ui.loadCase = t.value; refreshAll();
          } else if (t.id === "raft-rib-contour" || t.id === "raft-rib-rebarvar") {
            ui.contourVar = t.value; ui.legendLo = null; ui.legendHi = null; draw();
          } else if (t.id === "raft-rib-combo") {
            ui.comboId = t.value; ui.legendLo = null; ui.legendHi = null; draw(); drawCutPopup();
          }
        });
      }

      // 色带上下限调节
      if ($("rlApply")) {
        $("rlApply").addEventListener("click", function () {
          var lo = parseFloat($("rlInLo").value), hi = parseFloat($("rlInHi").value);
          ui.legendLo = isFinite(lo) ? lo : null;
          ui.legendHi = isFinite(hi) ? hi : null;
          draw();
        });
      }
      if ($("rlReset")) {
        $("rlReset").addEventListener("click", function () {
          ui.legendLo = null; ui.legendHi = null;
          if ($("rlInLo")) { $("rlInLo").value = ""; }
          if ($("rlInHi")) { $("rlInHi").value = ""; }
          draw();
        });
      }

      // 剖切弹窗控件
      if ($("rcpClose")) { $("rcpClose").addEventListener("click", function () { ui.activeCut = null; $("raftCutPopup").classList.add("hidden"); draw(); }); }
      if ($("rcpVar")) { $("rcpVar").addEventListener("change", function (e) { ui.cutVar = e.target.value; drawCutPopup(); }); }

      refreshAll();
    }

    function onActivate() {
      refreshAll();
      setTimeout(fitView, 30);
    }

    return {
      init: init,
      onActivate: onActivate,
      refreshAll: refreshAll,
      fitView: fitView,
      setStep: setStep,
      getData: function () { return RF ? RF.serializeFoundation(fnd) : null; },
      loadData: function (raw) {
        fnd = RF ? RF.createFoundation(raw) : null;
        ui.selected = null; ui.activeCut = null; ui.undoStack = []; ui.redoStack = [];
        if (initialized) { refreshAll(); }
      },
      getInstance: function () { return fnd; }
    };
  }

  global.FrameRaftUI = createController();
})(typeof window !== "undefined" ? window : globalThis);
