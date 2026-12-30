/* ============================================================================
 * FrameLab 视口辅助面板模块 (viewport_panels.js)
 * - 结果位移面板与沿跨解析位移图
 * - 底部云图色标范围条与拖拽手柄
 * - 2D/3D 鼠标悬停坐标、云图数值与空间点捕捉
 * - 属性弹窗、支座预设与选中计数同步
 * 约定：对宿主 index.html 仅做只读访问（通过 FrameViewportPanels.init(H) 注入），零外部状态改写。
 * ============================================================================ */
(function (global) {
  "use strict";

  function init(_H) {
    var $ = function (id) { return document.getElementById(id); };
    var qAll = function (sel) { return (document && document.querySelectorAll) ? document.querySelectorAll(sel) : []; };

    /* ================= 结果位移面板（全局极值 + 节点 6DOF 明细 + 杆件沿跨解析位移图） ================= */
    function sampleMemberDispSeries(mid) {
      var m = _H.memberById(mid);
      if (!m || !_H.ana || !_H.ana.u || !_H.ana.byMember || !_H.ana.byMember[mid] || !_H.ana.byMember[mid].length) { return null; }
      var els = _H.ana.byMember[mid];
      var L = m.L || els.reduce(function (s, e) { return s + (e.Lsub || 0); }, 0);
      if (L <= 1e-9) { return null; }
      var userDispSegs = parseInt(_H.D.dispCurveSegs, 10) || 0;
      var nSamples = userDispSegs > 0 ? _H.clamp(userDispSegs, 1, 40) : 40;
      var pts = [];
      var hasAnalytic = !!(window.FrameSolver && typeof FrameSolver.evalElemDisp === "function");
      var st = (_H.ana.all && _H.ana.all.length && _H.ana.u.length >= _H.ana.all.length * 6 - 1e-9) ? 6 : 3;
      for (var k = 0; k <= nSamples; k++) {
        var x = L * (k / nSamples);
        var el = els[els.length - 1];
        for (var ei = 0; ei < els.length; ei++) {
          if (x >= (els[ei].xa || 0) - 1e-9 && x <= (els[ei].xa || 0) + (els[ei].Lsub || 0) + 1e-9) { el = els[ei]; break; }
        }
        var tLoc = _H.clamp(x - (el.xa || 0), 0, el.Lsub || 0);
        var dx = 0, dy = 0, dz = 0;
        if (hasAnalytic) {
          var dv = FrameSolver.evalElemDisp(_H.ana, el, tLoc);
          dx = dv[0]; dy = dv[1]; dz = dv[2];
        } else {
          var xi = el.Lsub > 1e-12 ? _H.clamp(tLoc / el.Lsub, 0, 1) : 0;
          var uxA = _H.ana.u[st * el.a] || 0, uxB = _H.ana.u[st * el.b] || 0;
          var uyA = st === 6 ? (_H.ana.u[st * el.a + 1] || 0) : 0, uyB = st === 6 ? (_H.ana.u[st * el.b + 1] || 0) : 0;
          var uzA = st === 6 ? (_H.ana.u[st * el.a + 2] || 0) : (_H.ana.u[st * el.a + 1] || 0);
          var uzB = st === 6 ? (_H.ana.u[st * el.b + 2] || 0) : (_H.ana.u[st * el.b + 1] || 0);
          dx = uxA + (uxB - uxA) * xi; dy = uyA + (uyB - uyA) * xi; dz = uzA + (uzB - uzA) * xi;
        }
        pts.push({ x: x, ux: dx * 1000, uy: dy * 1000, uz: dz * 1000, mag: Math.hypot(dx, dy, dz) * 1000 });
      }
      return { m: m, L: L, pts: pts };
    }

    function updateDispPanel() {
      var sumEl = $("res-disp-summary");
      var ndEl = $("res-disp-node");
      var hasU = !!(_H.ana && _H.ana.ok && _H.ana.u && _H.ana.all && _H.ana.all.length);
      var st = hasU ? ((_H.ana.u.length >= _H.ana.all.length * 6 - 1e-9) ? 6 : 3) : 3;
      var is3D = (_H.D.dim || "2d") === "3d" || st === 6;

      if (sumEl) {
        if (!hasU) {
          sumEl.textContent = _H.ana && _H.ana.deferred ? "模型已修改，点击「内置重算」后查看位移极值" : "尚无有效位移结果";
        } else {
          var maxMag = { v: 0, tag: "" }, maxUx = { v: 0, tag: "" }, maxUy = { v: 0, tag: "" }, maxUz = { v: 0, tag: "" };
          (_H.model.nodes || []).forEach(function (n) {
            var ai = _H.ana.idx ? _H.ana.idx[n.id] : undefined;
            if (ai === undefined) { return; }
            var ux = (_H.ana.u[st * ai] || 0) * 1000;
            var uy = st === 6 ? ((_H.ana.u[st * ai + 1] || 0) * 1000) : 0;
            var uz = (st === 6 ? (_H.ana.u[st * ai + 2] || 0) : (_H.ana.u[st * ai + 1] || 0)) * 1000;
            var mag = Math.hypot(ux, uy, uz);
            if (mag >= maxMag.v) { maxMag = { v: mag, tag: "N" + n.id }; }
            if (Math.abs(ux) >= Math.abs(maxUx.v)) { maxUx = { v: ux, tag: "N" + n.id }; }
            if (Math.abs(uy) >= Math.abs(maxUy.v)) { maxUy = { v: uy, tag: "N" + n.id }; }
            if (Math.abs(uz) >= Math.abs(maxUz.v)) { maxUz = { v: uz, tag: "N" + n.id }; }
          });
          // 纳入跨内解析挠度峰值
          if (_H.ana.elems && _H.ana.elems.length && window.FrameSolver && typeof FrameSolver.evalElemDisp === "function") {
            _H.ana.elems.forEach(function (el) {
              for (var k = 1; k <= 3; k++) {
                var dv = FrameSolver.evalElemDisp(_H.ana, el, el.Lsub * (k * 0.25));
                var ux = dv[0] * 1000, uy = dv[1] * 1000, uz = dv[2] * 1000, mag = Math.hypot(ux, uy, uz);
                var mTag = "M" + el.key + "跨内";
                if (mag > maxMag.v) { maxMag = { v: mag, tag: mTag }; }
                if (Math.abs(ux) > Math.abs(maxUx.v)) { maxUx = { v: ux, tag: mTag }; }
                if (Math.abs(uy) > Math.abs(maxUy.v)) { maxUy = { v: uy, tag: mTag }; }
                if (Math.abs(uz) > Math.abs(maxUz.v)) { maxUz = { v: uz, tag: mTag }; }
              }
            });
          }
          var lines = [
            "最大总位移：" + maxMag.v.toFixed(2) + " mm" + (maxMag.tag ? (" (" + maxMag.tag + ")") : ""),
            "Ux 极值：" + maxUx.v.toFixed(2) + " mm" + (maxUx.tag ? (" (" + maxUx.tag + ")") : ""),
            "Uz 极值：" + maxUz.v.toFixed(2) + " mm" + (maxUz.tag ? (" (" + maxUz.tag + ")") : "")
          ];
          if (is3D) {
            lines.splice(2, 0, "Uy 极值：" + maxUy.v.toFixed(2) + " mm" + (maxUy.tag ? (" (" + maxUy.tag + ")") : ""));
          }
          if (_H.ana.res && isFinite(_H.ana.res.roof)) {
            lines.push("顶点侧移：" + _H.ana.res.roof.toFixed(2) + " mm");
          }
          sumEl.innerHTML = lines.join("<br />");
        }
      }

      if (ndEl) {
        var nids = Object.keys(_H.selNodes);
        if (!hasU) {
          ndEl.textContent = "等待计算完成后显示节点位移";
        } else if (!nids.length) {
          ndEl.textContent = "点选节点可查看 6 自由度位移 (mm / mrad)";
        } else {
          var nid = +nids[0];
          var ai2 = _H.ana.idx ? _H.ana.idx[nid] : undefined;
          if (ai2 === undefined) {
            ndEl.textContent = "节点 #" + nid + " 无分析位移数据";
          } else {
            var ux2 = (_H.ana.u[st * ai2] || 0) * 1000;
            var uy2 = st === 6 ? ((_H.ana.u[st * ai2 + 1] || 0) * 1000) : 0;
            var uz2 = (st === 6 ? (_H.ana.u[st * ai2 + 2] || 0) : (_H.ana.u[st * ai2 + 1] || 0)) * 1000;
            var rx2 = st === 6 ? ((_H.ana.u[st * ai2 + 3] || 0) * 1000) : 0;
            var ry2 = (st === 6 ? (_H.ana.u[st * ai2 + 4] || 0) : (_H.ana.u[st * ai2 + 2] || 0)) * 1000;
            var rz2 = st === 6 ? ((_H.ana.u[st * ai2 + 5] || 0) * 1000) : 0;
            var mag2 = Math.hypot(ux2, uy2, uz2);
            ndEl.innerHTML =
              "<b>节点 #" + nid + "</b>（总位移 " + mag2.toFixed(3) + " mm）<br />" +
              "Ux=" + ux2.toFixed(3) + "  " + (is3D ? ("Uy=" + uy2.toFixed(3) + "  ") : "") + "Uz=" + uz2.toFixed(3) + " mm<br />" +
              (is3D ? ("Rx=" + rx2.toFixed(3) + "  Ry=" + ry2.toFixed(3) + "  Rz=" + rz2.toFixed(3) + " mrad") : ("Ry=" + ry2.toFixed(3) + " mrad"));
          }
        }
      }
      drawDispCharts();
    }

    function drawDispCharts() {
      var cv = $("dchart"), rd = $("dst-read"), sb = $("dst-pos");
      if (sb) { sb.value = Math.round(_H.clamp(_H.D.station, 0, 1) * 100); }
      if (!cv || !cv.getContext) { return; }
      var ctx = cv.getContext("2d");
      var is3Dch = (_H.D.dim || "2d") === "3d";
      var nChart = is3Dch ? 4 : 3;
      var W = Math.max(120, cv.clientWidth || 240), H = is3Dch ? 256 : 204;
      var dpr = window.devicePixelRatio || 1;
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
        cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.height = H + "px";
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = _H.TH().chartBg; ctx.fillRect(0, 0, W, H);

      var ids = Object.keys(_H.selMembers);
      if (!ids.length) {
        if (sb) { sb.disabled = true; }
        if (rd) { rd.textContent = "请选择一根杆件查看沿跨位移曲线"; }
        ctx.fillStyle = _H.TH().textDim; ctx.font = "11px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
        ctx.fillText("请选择一根杆件", W / 2, H / 2);
        return;
      }
      var mid = +ids[0];
      var ser = sampleMemberDispSeries(mid);
      if (!ser) {
        if (sb) { sb.disabled = true; }
        if (rd) { rd.textContent = "尚无杆件 M" + mid + " 的位移数据"; }
        return;
      }
      if (sb) { sb.disabled = false; }
      var L = ser.L, stationX = _H.clamp(_H.D.station, 0, 1) * L;
      var idxSt = Math.min(ser.pts.length - 1, Math.max(0, Math.round(_H.clamp(_H.D.station, 0, 1) * (ser.pts.length - 1))));
      var cur = ser.pts[idxSt];
      if (rd) {
        rd.textContent = "M" + mid + " x=" + _H.fmtLen(stationX, 2) + _H.D.lenUnit +
          " · |u|=" + cur.mag.toFixed(2) + "mm · Ux=" + cur.ux.toFixed(2) +
          (is3Dch ? (" · Uy=" + cur.uy.toFixed(2)) : "") + " · Uz=" + cur.uz.toFixed(2);
      }

      var gap = 5, chH = (H - gap * (nChart + 1)) / nChart, ypos = gap;
      function miniD(y0, title, pick, curVal, color) {
        var x0 = 0, w = W, h = chH, padL = 6, padR = 8, padT = 14, padB = 5;
        var ax0 = x0 + padL, ax1 = x0 + w - padR, ay0 = y0 + padT, ay1 = y0 + h - padB;
        ctx.fillStyle = _H.TH().chartPanel; ctx.fillRect(x0 + 1, y0, w - 2, h - 2);
        ctx.strokeStyle = _H.TH().chartBorder; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
        ctx.fillStyle = _H.TH().textMid; ctx.font = "600 10px Segoe UI, Microsoft YaHei"; ctx.textAlign = "left";
        ctx.fillText(title, x0 + 6, y0 + 11);
        var maxAbs = 0;
        ser.pts.forEach(function (p) { maxAbs = Math.max(maxAbs, Math.abs(pick(p))); });
        var zeroY = (ay0 + ay1) / 2, span = ay1 - zeroY, unitY = maxAbs > 1e-9 ? span / maxAbs : 0;
        ctx.strokeStyle = _H.TH().chartGrid; ctx.beginPath(); ctx.moveTo(ax0, zeroY); ctx.lineTo(ax1, zeroY); ctx.stroke();
        function sxOf(x) { return ax0 + (ax1 - ax0) * (x / L); }
        function syOf(v) { return zeroY - v * unitY; }
        ctx.beginPath(); ctx.moveTo(sxOf(ser.pts[0].x), zeroY);
        ser.pts.forEach(function (p) { ctx.lineTo(sxOf(p.x), syOf(pick(p))); });
        ctx.lineTo(sxOf(ser.pts[ser.pts.length - 1].x), zeroY); ctx.closePath();
        ctx.save(); ctx.globalAlpha = 0.2; ctx.fillStyle = color; ctx.fill(); ctx.restore();
        ctx.beginPath();
        ser.pts.forEach(function (p, i) { var X = sxOf(p.x), Y = syOf(pick(p)); if (i) { ctx.lineTo(X, Y); } else { ctx.moveTo(X, Y); } });
        ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke();
        var LX = sxOf(stationX);
        var stCol = _H.D.light ? "#c78a00" : "#f5d08a";
        ctx.strokeStyle = stCol; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(LX, ay0); ctx.lineTo(LX, ay1); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = stCol; ctx.beginPath(); ctx.arc(LX, syOf(curVal), 3, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = color; ctx.font = "600 10px Segoe UI, Microsoft YaHei"; ctx.textAlign = "right";
        ctx.fillText(curVal.toFixed(2) + " mm", ax1, y0 + 11);
        ctx.textAlign = "left";
      }
      miniD(ypos, "总位移 |u| (mm)", function (p) { return p.mag; }, cur.mag, "#ff8080"); ypos += chH + gap;
      miniD(ypos, "X向位移 Ux (mm)", function (p) { return p.ux; }, cur.ux, "#4fd1ff"); ypos += chH + gap;
      if (is3Dch) {
        miniD(ypos, "Y向位移 Uy (mm)", function (p) { return p.uy; }, cur.uy, "#ffa040"); ypos += chH + gap;
      }
      miniD(ypos, "Z向挠度 Uz (mm)", function (p) { return p.uz; }, cur.uz, "#63e06a");
    }

    function zoomAt(cx, cy, factor) {
      var z0 = _H.D.zoom, z1 = _H.clamp(z0 * factor, 0.15, 25);
      if (z1 === z0 || !_H.T.bs) { return; }
      var x = (cx - _H.T.ox) / _H.T.scale, y = (_H.T.oy - cy) / _H.T.scale;
      _H.D.zoom = z1;
      var B1 = _H.T.bs * z1;
      var ox1 = cx - x * B1, oy1 = cy + y * B1;
      _H.D.px = ox1 - _H.T.cw / 2 - (_H.T.bx - _H.T.cw / 2) * z1;
      _H.D.py = oy1 - _H.T.ch / 2 - (_H.T.by - _H.T.ch / 2) * z1;
      _H.draw();
    }

    function drawResults(ctx, cw, ch, small, res, ok, isDeferred) {
      var rows = ok ? [
        "计算结果",
        "顶点侧移　 " + res.roof.toFixed(2) + " mm",
        "最大总位移 " + res.maxDisp.toFixed(2) + " mm",
        (((_H.D.dim || "2d") === "3d") ? "最大弯矩 |M3/M2|  " : "最大弯矩 |M|  ") + _H.fO(res.maxM).toFixed(2) + " " + _H.momU(),
        "最大剪力 |V|  " + _H.fO(res.maxV).toFixed(2) + " " + _H.forceU(),
        "最大轴力 |N|  " + _H.fO(res.maxN).toFixed(2) + " " + _H.forceU()
      ] : (isDeferred
        ? ["计算结果", "模型超自动求解规模，尚未执行静力计算", "请点击「静力计算（内置）」或「⚡ 全过程」"]
        : ["计算结果", "模型奇异：结构为机构或约束不足"]);
      if (ok && res.nArea > 0) { rows.push("面 von Mises " + _H.sO(res.maxVM).toFixed(1) + " " + _H.stressU()); }
      if (ok) { rows.push("节点 " + res.nNode + " 个 · 杆件 " + res.nMember + " 根" + (res.nArea ? " · 面 " + res.nArea + " 个" : "")); }
      ctx.font = small + "px Segoe UI, Microsoft YaHei";
      var lh = small + 5, bx = 12, bottom = ch - 12;
      ctx.textAlign = "left";
      ctx.save();
      for (var i = 0; i < rows.length; i++) {
        var yy = bottom - (rows.length - 1 - i) * lh;
        ctx.fillStyle = i === 0 ? _H.TH().accent : (ok ? _H.TH().res : (isDeferred ? "#f59e0b" : "#e05555"));
        ctx.fillText(rows[i], bx, yy);
      }
      ctx.restore();
    }

    // 设计视图左下角总体信息卡片（与结果视图同样式：总构件数 / 已设计数 / 超限杆件 / 整体指标）
    function drawDesignResults(ctx, cw, ch, small) {
      var totalM = (_H.model && _H.model.members) ? _H.model.members.length : 0;
      var totalA = (_H.model && _H.model.areas) ? _H.model.areas.length : 0;
      var rows = []; // { text, color }
      var okCol = _H.D.light ? "#15803d" : "#63e06a";
      var failCol = "#e05555";
      var baseCol = _H.TH().res;
      var sysTag = (_H.overallRes && _H.overallRes.sys) ? (" · " + _H.overallRes.sys.short) : "";
      rows.push({ text: "设计总信息" + sysTag, color: _H.TH().accent });
      if (!_H.designRes) {
        rows.push({ text: "模型构件总数 " + totalM + " 根" + (totalA ? " · 面 " + totalA + " 个" : ""), color: baseCol });
        rows.push({ text: "已设计构件　 0 根（点击「开始设计」运行）", color: _H.TH().textMid });
      } else {
        var designedM = Object.keys(_H.designRes.members || {}).length;
        var failedM = _H.designRes.unsafe || 0;
        var passedM = Math.max(0, designedM - failedM);
        var passPct = designedM > 0 ? (passedM / designedM * 100).toFixed(1) : "0.0";
        var typeParts = [];
        if (_H.overallRes && _H.overallRes.memberStats) {
          var ms = _H.overallRes.memberStats;
          if (ms.beamCnt) { typeParts.push("梁" + ms.beamCnt); }
          if (ms.colCnt) { typeParts.push("柱" + ms.colCnt); }
          if (ms.braceCnt) { typeParts.push("撑" + ms.braceCnt); }
          if (ms.steelCnt) { typeParts.push("钢" + ms.steelCnt); }
        }
        rows.push({ text: "模型构件总数 " + totalM + " 根" + (totalA ? " · 面 " + totalA + " 个" : ""), color: baseCol });
        rows.push({ text: "已设计构件　 " + designedM + " 根" + (typeParts.length ? "（" + typeParts.join(" / ") + "）" : ""), color: baseCol });
        rows.push({ text: "超限杆件　　 " + failedM + " 根（通过 " + passedM + " 根 · " + passPct + "%）", color: failedM > 0 ? failCol : okCol });
        if (_H.overallRes && _H.overallRes.itemStats) {
          var ist = _H.overallRes.itemStats;
          rows.push({ text: "总体指标评判 共 " + ist.total + " 项 · 通过 " + ist.pass + " · 超限 " + ist.fail, color: ist.fail > 0 ? failCol : okCol });
        }
        var limDen = (_H.overallRes && _H.overallRes.keyMetrics && _H.overallRes.keyMetrics.driftLimDen) || (_H.D.overallCfg && _H.D.overallCfg.driftLimDen) || 550;
        var driftTxt = (_H.designRes.maxDrift > 1e-9) ? ("1/" + Math.round(1 / _H.designRes.maxDrift)) : "≈0";
        var driftOk = !(_H.designRes.maxDrift > 1 / Math.max(10, limDen) + 1e-9);
        rows.push({ text: "最大层间位移角 " + driftTxt + "（限值 1/" + Math.round(limDen) + "）", color: driftOk ? baseCol : failCol });
        rows.push({
          text: "材料用量　　 砼 " + (_H.designRes.concVol || 0).toFixed(2) + " m³ · 筋 " + ((_H.designRes.rebarWt || 0) / 1000).toFixed(2) + " t" +
            ((_H.designRes.steelWt || 0) > 1e-6 ? " · 钢 " + (_H.designRes.steelWt / 1000).toFixed(2) + " t" : ""),
          color: baseCol
        });
      }
      ctx.font = small + "px Segoe UI, Microsoft YaHei";
      var lh = small + 5, bx = 12, bottom = ch - 12;
      ctx.textAlign = "left";
      ctx.save();
      for (var i = 0; i < rows.length; i++) {
        var yy = bottom - (rows.length - 1 - i) * lh;
        ctx.fillStyle = rows[i].color;
        ctx.fillText(rows[i].text, bx, yy);
      }
      ctx.restore();
    }


    /* ================= 底部云图色标范围条（位移 / 应力共用） ================= */

    var SB_NAMES = { vm: "von Mises", sx: "σx", sy: "σz", sz: "σz", txy: "τxz", txz: "τxz", s1: "σ1", nx: "Nx" };

    function fmtCloudVal(v) { return _H.CB.kind === "disp" ? v.toFixed(2) : fmtSci(v); }

    function updateCloudBar() {
      var bar = $("cloudbar");
      if (!_H.CB.show || !_H.ana) { bar.classList.add("hidden"); return; }
      bar.classList.remove("hidden");
      $("cb-title").textContent = _H.CB.title;
      $("cb-lo-lab").textContent = fmtCloudVal(_H.CB.lo) + " " + (_H.CB.kind === "disp" ? "mm" : _H.stressU());
      $("cb-hi-lab").textContent = fmtCloudVal(_H.CB.hi) + " " + (_H.CB.kind === "disp" ? "mm" : _H.stressU());
      // 横向色带
      var cv = $("cb-canvas"), ctx = cv.getContext("2d");
      var W = Math.max(60, cv.clientWidth || 280), H = Math.max(6, cv.clientHeight || 14);
      var dpr = window.devicePixelRatio || 1;
      var pw = Math.round(W * dpr), phh = Math.round(H * dpr);
      var rng = _H.CB.rng, span = (rng.max - rng.min) || 1;
      var cbKey = pw + "|" + phh + "|" + rng.min + "|" + rng.max + "|" + _H.CB.lo + "|" + _H.CB.hi;
      if (cv.width !== pw || cv.height !== phh || cv._cbKey !== cbKey) {
        if (cv.width !== pw || cv.height !== phh) { cv.width = pw; cv.height = phh; }
        cv._cbKey = cbKey;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, W, H);
        for (var x = 0; x < W; x++) {
          var v = rng.min + (x + 0.5) / W * span;
          ctx.fillStyle = _H.rgb(_H.jet((v - _H.CB.lo) / (_H.CB.hi - _H.CB.lo)));
          ctx.fillRect(x, 0, 1, H);
        }
      }
      // 句柄位置（百分比）
      var lfrac = _H.clamp((_H.CB.lo - rng.min) / span, 0, 1), hfrac = _H.clamp((_H.CB.hi - rng.min) / span, 0, 1);
      $("cb-grip-lo").style.left = (lfrac * 100).toFixed(2) + "%";
      $("cb-grip-hi").style.left = (hfrac * 100).toFixed(2) + "%";
    }

    function initCloudDrag() {
      var track = $("cb-track");
      function valFromX(clientX) {
        var r = track.getBoundingClientRect(), span = (_H.CB.rng.max - _H.CB.rng.min) || 1;
        var t = _H.clamp((clientX - r.left) / (r.width || 1), 0, 1);
        return _H.CB.rng.min + t * span;
      }
      function bind(el, isHi) {
        el.addEventListener("mousedown", function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          var span = (_H.CB.rng.max - _H.CB.rng.min) || 1;
          function mv(e2) {
            var v = valFromX(e2.clientX);
            if (_H.CB.kind === "disp") {
              if (isHi) { var lo = (_H.D.dispLo == null) ? _H.CB.rng.min : _H.D.dispLo; _H.D.dispHi = _H.clamp(v, lo + span * 0.001, _H.CB.rng.max); }
              else { var hi = (_H.D.dispHi == null) ? _H.CB.rng.max : _H.D.dispHi; _H.D.dispLo = _H.clamp(v, _H.CB.rng.min, hi - span * 0.001); }
            } else {
              if (isHi) { var lo2 = (_H.D.cloudLo == null) ? _H.CB.rng.min : _H.D.cloudLo; _H.D.cloudHi = _H.clamp(v, lo2 + span * 0.001, _H.CB.rng.max); }
              else { var hi2 = (_H.D.cloudHi == null) ? _H.CB.rng.max : _H.D.cloudHi; _H.D.cloudLo = _H.clamp(v, _H.CB.rng.min, hi2 - span * 0.001); }
            }
            _H.draw();
          }
          function up() { window.removeEventListener("mousemove", mv); window.removeEventListener("mouseup", up); }
          window.addEventListener("mousemove", mv); window.addEventListener("mouseup", up);
        });
      }
      bind($("cb-grip-hi"), true);
      bind($("cb-grip-lo"), false);
      $("cb-fit").addEventListener("click", function () { _H.toggleAnim(); });
      var spWrap = $("cb-speed-wrap"), spInput = $("cb-speed"), spVal = $("cb-speed-val");
      if (spWrap) {
        spWrap.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });
        spWrap.addEventListener("click", function (ev) { ev.stopPropagation(); });
      }
      if (spInput) {
        spInput.addEventListener("input", function () {
          _H.anim.speed = _H.clamp(parseFloat(spInput.value) || 1, 0.25, 10);
          if (spVal) { spVal.textContent = _H.fmtAnimSpeed(_H.anim.speed); }
        });
      }
    }


    /* ================= 鼠标悬停：坐标 + 云图数值 ================= */

    function areaSubAt(px, py, sx, sy) {
      if (!_H.ana) { return null; }
      var aHit = null, i;
      for (i = 0; i < _H.hit.areas.length; i++) { if (_H.pointInPoly(px, py, _H.hit.areas[i].poly)) { aHit = _H.hit.areas[i].id; } }
      if (aHit === null) { return null; }
      var list = _H.ana.areaElems || [];
      for (i = list.length - 1; i >= 0; i--) {
        var ae = list[i];
        if (ae.aid !== aHit) { continue; }
        var poly = ae.g.map(function (gi) { return [sx[gi], sy[gi]]; });
        if (_H.pointInPoly(px, py, poly)) { return ae; }
      }
      return null;
    }

    function areaDispAt(ae) {
      var dsum = 0;
      for (var i = 0; i < ae.g.length; i++) { dsum += _H.DCV[ae.g[i]]; }
      return dsum / ae.g.length;
    }

    // 鼠标所在杆件的截面位置 x（投影到变形后弦线）
    function memberXAt(m, px, py) {
      var h = null, i;
      for (i = 0; i < _H.hit.members.length; i++) { if (_H.hit.members[i].id === m.id) { h = _H.hit.members[i]; break; } }
      if (!h) { return m.L / 2; }
      var dx = h.x2 - h.x1, dy = h.y2 - h.y1, L2 = dx * dx + dy * dy || 1;
      var t = _H.clamp(((px - h.x1) * dx + (py - h.y1) * dy) / L2, 0, 1);
      return t * (m.L || 0);
    }
    // 杆件某截面处的位移分量值（mm），优先采用单杆解析 Hermite + 荷载特解（NSUB=1 依然精确）
    function memDispAt(mid, x) {
      var els = _H.ana && _H.ana.byMember ? _H.ana.byMember[mid] : null;
      if (!els || !els.length) { return null; }
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (x >= el.xa - 1e-9 && x <= el.xa + el.Lsub + 1e-9) {
          var tLoc = _H.clamp(x - el.xa, 0, el.Lsub);
          if (window.FrameSolver && typeof FrameSolver.evalElemDisp === "function") {
            var dv = FrameSolver.evalElemDisp(_H.ana, el, tLoc);
            var v = _H.D.dispVar === "ux" ? dv[0] : _H.D.dispVar === "uy" ? dv[1] : _H.D.dispVar === "uz" ? dv[2] : Math.hypot(dv[0], dv[1], dv[2]);
            return v * 1000;
          }
          var t = el.Lsub > 1e-12 ? _H.clamp(tLoc / el.Lsub, 0, 1) : 0;
          var ma = _H.DCV[el.a], mb = _H.DCV[el.b];
          return ma + (mb - ma) * t;
        }
      }
      return null;
    }

    // 鼠标旁的数值提示：随视图显示不同结果（2D 与 3D 主窗统一启用；坐标放在状态栏右下角）
    function hoverContent(p) {
      if (!_H.ana) { return null; }
      var v = _H.D.view;
      if (v === "model") { return null; }
      if (v !== "disp" && v !== "force" && v !== "design") { return null; }
      var ae = (_H.gSX && _H.gSX.length) ? areaSubAt(p.x, p.y, _H.gSX, _H.gSY) : null;
      var mid = _H.pickMember(p.x, p.y);
      if (v === "design") {
        if (mid !== null && _H.designRes && _H.designRes.members[mid]) {
          var r = _H.designRes.members[mid];
          if (r.type === "steel") { var _pi = r.planInfo || {}; var _st = _pi.stabLabel || ("稳" + (r.yjkStabEta || r.yjkEta)); var _lm = _pi.lamLabel ? ("　<b>" + _pi.lamLabel + "</b>") : ""; var _sr = isFinite(_pi.etaStrength) ? ("　强" + _pi.etaStrength.toFixed(2)) : ""; return "M" + mid + " <b>" + _st + "</b>" + _lm + _sr + " " + (r.ok ? "✔" : "✘"); }
          return "M" + mid + " 上<b>" + r.yjkTop + "</b> 下<b>" + r.yjkBot + "</b> " + r.yjkG + " " + (r.ok ? "✔" : "✘");
        }
        return null;
      }
      if (v === "disp") {
        var dlab2 = _H.DISP_NAMES[_H.D.dispVar] || "位移";
        if (ae) { return dlab2 + " <b>" + areaDispAt(ae).toFixed(3) + "</b> mm"; }
        if (mid !== null) {
          var m = _H.memberById(mid);
          if (m) { var d = memDispAt(mid, memberXAt(m, p.x, p.y)); if (d != null) { return dlab2 + " <b>" + d.toFixed(3) + "</b> mm"; } }
        }
        return null;
      }
      // force 视图：杆件优先显示 N/V/M（3D 显示 M3/M2），其次壳梁/壳柱参考线，再次剖面与面应力
      if (mid !== null) {
        var m2 = _H.memberById(mid);
        if (m2) {
          var f = _H.sampleMember(mid, memberXAt(m2, p.x, p.y));
          if ((_H.D.dim || "2d") === "3d" || _H.ana.is3D) {
            var fm3 = (f.M3 != null ? f.M3 : f.M) || 0, fm2 = (f.M2 != null ? f.M2 : f.My) || 0;
            return "N <b>" + _H.fO(f.N).toFixed(1) + "</b>　V <b>" + _H.fO(f.V).toFixed(1) + "</b> " + _H.forceU() +
                   "　M3 <b>" + _H.momO(fm3).toFixed(1) + "</b>　M2 <b>" + _H.momO(fm2).toFixed(1) + "</b> " + _H.momU();
          }
          return "N <b>" + _H.fO(f.N).toFixed(1) + "</b>　V <b>" + _H.fO(f.V).toFixed(1) + "</b> " + _H.forceU() +
                 "　M <b>" + _H.momO(f.M).toFixed(1) + "</b> " + _H.momU();
        }
      }
      var sc = ((_H.D.dim || "2d") !== "3d" || _H.viewKindOf(0) === "secX") ? _H.shellCutAt(p.x, p.y) : null;
      if (sc) {
        return _H.shellCutName(sc.cut) + " N <b>" + _H.fO(sc.f.N).toFixed(1) + "</b>　V <b>" + _H.fO(sc.f.V).toFixed(1) + "</b> " + _H.forceU() +
               "　M <b>" + _H.momO(sc.f.M).toFixed(1) + "</b> " + _H.momU();
      }
      var cc = ((_H.D.dim || "2d") !== "3d" || _H.viewKindOf(0) === "secX") ? _H.pickCut(p.x, p.y) : null;
      if (cc !== null && _H.ana.cutResults && _H.ana.cutResults[cc] && _H.ana.cutResults[cc].hit) {
        var rr = _H.ana.cutResults[cc];
        return "剖面S" + cc + " Fn <b>" + _H.fO(rr.Fn).toFixed(1) + "</b>　Fs <b>" + _H.fO(rr.Fs).toFixed(1) + "</b> " + _H.forceU() +
               "　M <b>" + _H.momO(rr.M).toFixed(1) + "</b> " + _H.momU();
      }
      if (ae && _H.D.showAreaCloud && ae.s) {
        var val = _H.areaStressPick(ae.s, _H.D.cloudVar), isNx = (_H.D.cloudVar === "nx");
        return (SB_NAMES[_H.D.cloudVar] || _H.D.cloudVar) + " <b>" +
          (isNx ? _H.roundN(_H.lO(val), 3) : fmtSci(_H.sO(val))) + "</b> " + (isNx ? _H.lineU() : _H.stressU());
      }
      return null;
    }

    // 四窗口联动悬停点（模型坐标），各窗口投影为十字标记
    var hover3 = null;
    var hover3Raf = false;
    function queueHover3Draw() {
      if (hover3Raf) { return; }
      hover3Raf = true;
      requestAnimationFrame(function () {
        hover3Raf = false;
        try {
          if (typeof _H.drawOverlay === "function") { _H.drawOverlay(); }
          else { _H.draw(); }
        } catch (e) {}
      });
    }
    function updateSpaceHoverSnap3D(cvId, px, py) {
      if (!window.FrameYJKUI || !FrameYJKUI.setSpaceHoverNode) { return; }
      if (FrameYJKUI.isSpaceNodeSnapActive && FrameYJKUI.isSpaceNodeSnapActive()) {
        var spH = _H.pickInView3(cvId, px, py);
        FrameYJKUI.setSpaceHoverNode(spH ? spH.node : null);
      } else {
        FrameYJKUI.setSpaceHoverNode(null);
      }
    }
    function _findSnappedNode2D(px, py) {
      if (!_H.model || !_H.model.nodes) { return null; }
      var best = null, bd = 16;
      if (_H.hit && _H.hit.nodes && _H.hit.nodes.length) {
        for (var j = 0; j < _H.hit.nodes.length; j++) {
          var h = _H.hit.nodes[j];
          var dh = Math.hypot(px - h.x, py - h.y);
          if (dh <= bd) {
            var ndH = _H.nodeById(h.id);
            if (ndH) { bd = dh; best = { node: ndH, sx: h.x, sy: h.y }; }
          }
        }
        return best;
      }
      for (var i = 0; i < _H.model.nodes.length; i++) {
        var n = _H.model.nodes[i];
        var sx = _H.toX(n.x), sy = _H.toZ(_H.nv(n));
        var d = Math.hypot(px - sx, py - sy);
        if (d <= bd) { bd = d; best = { node: n, sx: sx, sy: sy }; }
      }
      return best;
    }
    function onCanvasMove3D(cvId, ev) {
      if (!_H.ana && !(_H.model && _H.model.nodes && _H.model.nodes.length)) { return; }
      var q = _H.canvasPosIn(cvId, ev);
      var snapNd = null;
      try {
        var hit3 = _H.pickInView3(cvId, q.x, q.y);
        if (hit3 && hit3.node != null) { snapNd = _H.nodeById(hit3.node); }
      } catch (e) { snapNd = null; }
      var mc = null;
      try { mc = _H.screenToModel3In(cvId, q.x, q.y); } catch (e) { mc = null; }
      if (snapNd) {
        _H.updateStatusCoord(snapNd.x, _H.nyo(snapNd), _H.nv(snapNd), "N" + snapNd.id);
        hover3 = { m: [snapNd.x, _H.nyo(snapNd), _H.nv(snapNd)], snapNode: snapNd.id, src: cvId };
      } else if (mc) {
        _H.updateStatusCoord(mc[0], mc[1], mc[2]);
        hover3 = { m: [mc[0], mc[1], mc[2]], snapNode: null, src: cvId };
      } else {
        hover3 = null;
      }
      updateSpaceHoverSnap3D(cvId, q.x, q.y);
      var box = $("hoverbox");
      if (box) { box.style.display = "none"; }
      queueHover3Draw();
    }
    function onCanvasLeave3D() {
      hover3 = null;
      if (window.FrameYJKUI && FrameYJKUI.setSpaceHoverNode) { FrameYJKUI.setSpaceHoverNode(null); }
      var box = $("hoverbox");
      if (box) { box.style.display = "none"; }
      _H.updateStatusCoord(null, null);
      try {
        if (typeof _H.drawOverlay === "function") { _H.drawOverlay(); }
        else { _H.draw(); }
      } catch (e) {}
    }

    function onCanvasMove(ev) {
      if (!_H.ana && !(_H.model && _H.model.nodes && _H.model.nodes.length)) { return; }
      var p = _H.canvasPos(ev);
      var mc0 = null;
      try { mc0 = _H.screenToModel3In("cv", p.x, p.y); } catch (e) { mc0 = null; }
      if ((_H.D.dim || "2d") === "3d") {
        var snapNd3 = null;
        try {
          var h3 = _H.pickInView3("cv", p.x, p.y);
          if (h3 && h3.node != null) { snapNd3 = _H.nodeById(h3.node); }
        } catch (e) { snapNd3 = null; }
        if (snapNd3) {
          _H.updateStatusCoord(snapNd3.x, _H.nyo(snapNd3), _H.nv(snapNd3), "N" + snapNd3.id);
          hover3 = { m: [snapNd3.x, _H.nyo(snapNd3), _H.nv(snapNd3)], snapNode: snapNd3.id, src: "cv" };
        } else if (mc0) {
          _H.updateStatusCoord(mc0[0], mc0[1], mc0[2]);
          hover3 = { m: [mc0[0], mc0[1], mc0[2]], snapNode: null, src: "cv" };
        } else {
          hover3 = null;
        }
        updateSpaceHoverSnap3D("cv", p.x, p.y);
        queueHover3Draw();
      } else {
        var snapNd2 = _findSnappedNode2D(p.x, p.y);
        if (snapNd2) {
          var n2 = snapNd2.node;
          _H.updateStatusCoord(n2.x, _H.nv(n2), null, "N" + n2.id);
          var prevId2 = hover3 && hover3.snapNode;
          hover3 = { m: [n2.x, _H.nyo(n2), _H.nv(n2)], sx: snapNd2.sx, sy: snapNd2.sy, snapNode: n2.id, src: "cv" };
          if (prevId2 !== n2.id) { queueHover3Draw(); }
        } else {
          if (hover3) { hover3 = null; queueHover3Draw(); }
          if (mc0) {
            _H.updateStatusCoord(mc0[0], mc0[2]);
          } else {
            _H.updateStatusCoord(_H.fromX(p.x), _H.fromZ(p.y));
          }
        }
      }
      var info = hoverContent(p);
      var box = $("hoverbox");
      if (!box) { return; }
      if (!info) { box.style.display = "none"; return; }
      box.innerHTML = info;
      box.style.display = "block";
      var wrap = $("mainwrap");
      var bw = box.offsetWidth, bh = box.offsetHeight;
      var lx = p.x + 14, ly = p.y + 14;
      if (lx + bw > wrap.clientWidth - 4) { lx = p.x - bw - 14; }
      if (ly + bh > wrap.clientHeight - 4) { ly = p.y - bh - 10; }
      box.style.left = Math.max(4, lx) + "px";
      box.style.top = Math.max(4, ly) + "px";
    }

    function onCanvasLeave() {
      $("hoverbox").style.display = "none";
      _H.updateStatusCoord(null, null);
      hover3 = null;
      if (window.FrameYJKUI && FrameYJKUI.setSpaceHoverNode) { FrameYJKUI.setSpaceHoverNode(null); }
      try {
        if (typeof _H.drawOverlay === "function") { _H.drawOverlay(); }
        else if ((_H.D.dim || "2d") === "3d") { _H.draw(); }
      } catch (e) {}
    }


    /* ================= 弹窗 ================= */

    var BC_PRESETS = {
      fixed:   { ux: true,  uy: false, uz: true,  rx: false, ry: true,  rz: false },
      fixed3d: { ux: true,  uy: true,  uz: true,  rx: true,  ry: true,  rz: true  },
      pin:     { ux: true,  uy: false, uz: true,  rx: false, ry: false, rz: false },
      pin3d:   { ux: true,  uy: true,  uz: true,  rx: false, ry: false, rz: false },
      rollerY: { ux: false, uy: false, uz: true,  rx: false, ry: false, rz: false },
      rollerZ: { ux: false, uy: false, uz: true,  rx: false, ry: false, rz: false },
      rollerX: { ux: true,  uy: false, uz: false, rx: false, ry: false, rz: false },
      clampZ:  { ux: true,  uy: true,  uz: true,  rx: false, ry: true,  rz: false },
      free:    { ux: false, uy: false, uz: false, rx: false, ry: false, rz: false }
    };

    function bcKeyOf(bc) {
      bc = bc || {};
      var ux = !!bc.ux, uy = !!bc.uy, uz = !!bc.uz, rx = !!bc.rx, ry = !!bc.ry, rz = !!bc.rz;
      if (!ux && !uy && !uz && !rx && !ry && !rz) { return "free"; }
      if (ux && uy && uz && rx && ry && rz) { return "fixed3d"; }
      if (ux && uy && uz && !rx && !ry && !rz) { return "pin3d"; }
      if (ux && uy && uz && !rx && ry && !rz) { return "clampZ"; }
      if (ux && !uy && uz && !rx && ry && !rz) { return "fixed"; }
      if (ux && !uy && uz && !rx && !ry && !rz) { return "pin"; }
      if (!ux && !uy && uz && !rx && !ry && !rz) { return "rollerZ"; }
      if (ux && !uy && !uz && !rx && !ry && !rz) { return "rollerX"; }
      return "custom";
    }

    function syncNodeBcControls(bc, nodeObj) {
      bc = bc || {};
      if ($("nd-bc")) { $("nd-bc").value = bcKeyOf(bc); }
      ["ux", "uy", "uz", "rx", "ry", "rz"].forEach(function (k) {
        var cb = $("nd-bc-" + k);
        if (cb) { cb.checked = !!bc[k]; }
      });
      var yRow = $("nd-bc-yjk-row");
      if (yRow) {
        var isY = (_H.D.modelMode === "yjk" && !!_H.yjkProject);
        yRow.classList.toggle("hidden", !isY);
        if (isY && $("nd-bc-src")) {
          var src = nodeObj && nodeObj._bcSource;
          $("nd-bc-src").textContent = src === "override" ? "当前：手动覆盖（已同步工程）"
            : (src === "autoStepped" ? "当前：自动分台阶落地支座"
            : (src === "autoBase" ? "当前：自动底层落地支座" : "修改后将自动同步写回 YJK 工程"));
        }
      }
    }

    function readNodeBcFromDofs() {
      return {
        ux: !!($("nd-bc-ux") && $("nd-bc-ux").checked),
        uy: !!($("nd-bc-uy") && $("nd-bc-uy").checked),
        uz: !!($("nd-bc-uz") && $("nd-bc-uz").checked),
        rx: !!($("nd-bc-rx") && $("nd-bc-rx").checked),
        ry: !!($("nd-bc-ry") && $("nd-bc-ry").checked),
        rz: !!($("nd-bc-rz") && $("nd-bc-rz").checked)
      };
    }
    function selCounts() { return { n: Object.keys(_H.selNodes).length, m: Object.keys(_H.selMembers).length, a: Object.keys(_H.selAreas).length }; }
    var curTab = "unit";

    function fmtSci(v) { return Math.abs(v) >= 1000 || (v !== 0 && Math.abs(v) < 0.01) ? v.toExponential(3) : (Math.round(v * 1000) / 1000).toString(); }

    function updatePopup() {
      var c = selCounts();
      var nc = Object.keys(_H.selCuts).length;
      if (_H.D.modelMode === "yjk" && _H.selYjkSlab && c.n === 0 && c.m === 0 && c.a === 0 && nc === 0) {
        var stLabP = (_H.yjkProject && window.FrameYJK && FrameYJK.storyById) ? FrameYJK.storyById(_H.yjkProject, _H.selYjkSlab.storyId) : null;
        $("pp-info").textContent = "已选楼板 · " + (stLabP ? stLabP.name : _H.selYjkSlab.storyId) + " · " + _H.selYjkSlab.slabId;
      } else {
        $("pp-info").textContent = _H._t("sel.summary", { n: c.n, m: c.m }) + (c.a ? _H._t("sel.areaPart", { a: c.a }) : "") + (nc ? _H._t("sel.cutPart", { c: nc }) : "");
      }
      _H.updateStation(); _H.updateAreaForce();
      try { updateDispPanel(); } catch (eDp) {}
      if (typeof _H.updateAnalyzeStats === "function") { _H.updateAnalyzeStats(); }
      if (typeof _H.updateCheckProbe === "function" && _H.D.menu === "check") { _H.updateCheckProbe(); }
      if (typeof _H.updateInspectorContext === "function") { _H.updateInspectorContext(c); }
      if (window.FrameModelUI && FrameModelUI.onSelectionChange) { FrameModelUI.onSelectionChange(); }
      if (_H.D.menu === "result" && nc > 0 && c.m === 0 && c.a === 0 && _H.D.resultSub !== "cut") { _H.setResultSub("cut"); }
      if (c.n === 0 && c.m === 0 && c.a === 0 && nc === 0) {
        $("popup").classList.add("hidden");
        try { _H.updateDesignBrief(); } catch (eDb) {}
        return;
      }
      $("popup").classList.remove("hidden");
      // 预填
      var nIdsAll = Object.keys(_H.selNodes).filter(function (k) { return _H.selNodes[k]; });
      var nid = nIdsAll[0];
      if (nid !== undefined) {
        var nObjsAll = nIdsAll.map(function (k) { return _H.nodeById(+k); }).filter(Boolean);
        var n = nObjsAll[0] || _H.nodeById(+nid);
        if (n) {
          var nxSameP = nObjsAll.length <= 1 || nObjsAll.every(function (o) { return Math.abs(_H.lenO(o.x) - _H.lenO(n.x)) < 1e-6; });
          var nySameP = nObjsAll.length <= 1 || nObjsAll.every(function (o) { return Math.abs(_H.lenO(_H.nyo(o)) - _H.lenO(_H.nyo(n))) < 1e-6; });
          var nzSameP = nObjsAll.length <= 1 || nObjsAll.every(function (o) { return Math.abs(_H.lenO(_H.nv(o)) - _H.lenO(_H.nv(n))) < 1e-6; });
          $("nd-x").value = nxSameP ? _H.roundN(_H.lenO(n.x), 3) : "";
          $("nd-x").placeholder = nxSameP ? "" : "混合(留空不变)";
          $("nd-y").value = nySameP ? _H.roundN(_H.lenO(_H.nyo(n)), 3) : "";
          $("nd-y").placeholder = nySameP ? "" : "混合(留空不变)";
          if ($("nd-z")) {
            $("nd-z").value = nzSameP ? _H.roundN(_H.lenO(_H.nv(n)), 3) : "";
            $("nd-z").placeholder = nzSameP ? "" : "混合(留空不变)";
          }
          syncNodeBcControls(n.bc, n);
        }
      }
      var mid = Object.keys(_H.selMembers)[0];
      var m = (mid !== undefined) ? _H.memberById(+mid) : null;
      if (m) {
        var st = _H.stiffOf(m);
        $("st-EA").value = Math.round(_H.fO(st.EA)); $("st-EI").value = Math.round(_H.fO(st.EI)); $("st-GA").value = Math.round(_H.fO(st.GA));
        var mm = _H.memMat[+mid];
        if (mm) { $("mt-key").value = (mm.label && _H.MATERIALS[mm.label]) ? mm.label : "CUSTOM"; $("mt-E").value = _H.sO(mm.E); $("mt-nu").value = mm.nu; }
        var ss = _H.memSec[+mid];
        if (ss) {
          $("sc-type").value = ss.type;
          if (ss.type === "rect") { $("sc-b").value = _H.roundN(_H.lenO(ss.b), 4); $("sc-h").value = _H.roundN(_H.lenO(ss.h), 4); }
          else if (ss.type === "circle") { $("sc-d").value = _H.roundN(_H.lenO(ss.d), 4); }
          else if (ss.type === "pipe") { $("sc-pd").value = _H.roundN(_H.lenO(ss.d), 4); $("sc-pt").value = _H.roundN(_H.lenO(ss.t || 0.008), 4); }
          else { $("sc-Ih").value = _H.roundN(_H.lenO(ss.h), 4); $("sc-Ib").value = _H.roundN(_H.lenO(ss.b), 4); $("sc-Itw").value = _H.roundN(_H.lenO(ss.tw || ss.t || 0.01), 4); $("sc-Itf").value = _H.roundN(_H.lenO(ss.tf || ss.t || ss.tw || 0.01), 4); }
          $("sc-rect").classList.toggle("hidden", ss.type !== "rect");
          $("sc-circle").classList.toggle("hidden", ss.type !== "circle");
          $("sc-I").classList.toggle("hidden", ss.type !== "I" && ss.type !== "box");
          if ($("sc-pipe")) { $("sc-pipe").classList.toggle("hidden", ss.type !== "pipe"); }
        }
        _H.updateSecInfo();
        // 杆件细分预填
        var mdv = _H.memDiv[+mid];
        $("dv-n").value = mdv ? (mdv.n != null ? mdv.n : _H.D.NSUB) : _H.D.NSUB;
        $("dv-lmax").value = mdv && mdv.lmax ? _H.roundN(_H.lenO(mdv.lmax), 4) : 0;
        $("dv-info").textContent = "全局默认：" + _H.D.NSUB + " 等分；当前有效 " + _H.effFrameDiv(m) + " 段（1 段长约 " + _H.fmtLen((m.L || 0) / _H.effFrameDiv(m)) + " " + _H.D.lenUnit + "）。⚙物理分割按本框参数执行，可重复加密。";
        // 杆件已有荷载明细（含 YJK 楼板导荷 _fromSlab 来源与汇总）
        var mlBox = $("ml-list");
        if (mlBox) {
          var qUnitM = _H.forceU() + "/" + _H.D.lenUnit;
          var selMemIdsAll = Object.keys(_H.selMembers).filter(function (k) { return _H.selMembers[k]; });
          var curArr = (_H.memLoads && _H.memLoads[+mid]) || [];
          var linesM = [];
          if (selMemIdsAll.length > 1) {
            linesM.push("已选 " + selMemIdsAll.length + " 根杆件（点击「添加/清」将批量作用于全部已选杆件；以下为首根 M" + mid + " 明细）：");
          }
          if (curArr.length) {
            var slabAgg = {}, directLines = [], totForceM = 0;
            curArr.forEach(function (ld) {
              if (!ld) { return; }
              if (ld.type === "point") {
                totForceM += (ld.P || 0);
                directLines.push("集中 P=" + _H.roundN(_H.fO(ld.P), 1) + _H.forceU() + " @ " + _H.roundN(_H.lenO(ld.a || 0), 2) + _H.D.lenUnit);
              } else if (ld.type === "udl") {
                totForceM += (ld.q || 0) * (m.L || 0);
                directLines.push("均布 q=" + _H.roundN(_H.lO(ld.q), 2) + qUnitM);
              } else if (ld.type === "trap") {
                var segF = 0.5 * ((ld.q1 || 0) + (ld.q2 || 0)) * ((ld.d || 0) - (ld.c || 0));
                totForceM += segF;
                if (ld._fromSlab) {
                  var sk = ld._fromSlab;
                  if (!slabAgg[sk]) { slabAgg[sk] = { f: 0, peak: 0, n: 0 }; }
                  slabAgg[sk].f += segF;
                  slabAgg[sk].n += 1;
                  if (Math.abs(ld.q1 || 0) > Math.abs(slabAgg[sk].peak)) { slabAgg[sk].peak = ld.q1 || 0; }
                  if (Math.abs(ld.q2 || 0) > Math.abs(slabAgg[sk].peak)) { slabAgg[sk].peak = ld.q2 || 0; }
                } else {
                  directLines.push("梯形 " + _H.roundN(_H.lenO(ld.c || 0), 2) + "~" + _H.roundN(_H.lenO(ld.d || 0), 2) + _H.D.lenUnit + ": " + _H.roundN(_H.lO(ld.q1 || 0), 1) + "→" + _H.roundN(_H.lO(ld.q2 || 0), 1) + qUnitM);
                }
              }
            });
            var profM = _H.buildSuperposedDistProfile(curArr, m.L || 1);
            linesM.push("当前工况 " + _H.activeEditCase + " 已施加荷载（共 " + curArr.length + " 项，总竖向力 " + _H.roundN(_H.fO(totForceM), 1) + _H.forceU() + (profM.maxAbsQ > 1e-9 ? ("，叠加峰 " + _H.roundN(_H.lO(profM.peakQ), 1) + qUnitM) : "") + "）：");
            Object.keys(slabAgg).forEach(function (sk) {
              var it = slabAgg[sk];
              linesM.push("• [板 " + sk + " 导荷] 峰 " + _H.roundN(_H.lO(it.peak), 1) + qUnitM + "，合力 " + _H.roundN(_H.fO(it.f), 1) + _H.forceU() + " (" + it.n + "段)");
            });
            directLines.forEach(function (s) { linesM.push("• " + s); });
          } else {
            var otherParts = [];
            var orderM = (window.FrameLoadCases && FrameLoadCases.CASE_ORDER) || ["D", "L", "Wx", "Wy", "Ex", "Ey"];
            orderM.forEach(function (cid) {
              if (cid === _H.activeEditCase) { return; }
              var arrO = _H.loadCaseStore && _H.loadCaseStore[cid] && _H.loadCaseStore[cid].memLoads && _H.loadCaseStore[cid].memLoads[+mid];
              if (arrO && arrO.length) { otherParts.push(cid + "(" + arrO.length + "项)"); }
            });
            linesM.push("当前工况 " + _H.activeEditCase + " 无杆件荷载" + (otherParts.length ? ("；其他工况含荷载：" + otherParts.join("、") + "，请点上方工况切换查看") : "。"));
          }
          mlBox.textContent = linesM.join("\n");
          mlBox.style.whiteSpace = "pre-line";
        }
      }
      var aid = Object.keys(_H.selAreas)[0];
      var a = (aid !== undefined) ? _H.areaById(+aid) : null;
      if (a) {
        var sec = _H.areaSecOf(+aid), mat = _H.areaMatOf(+aid);
        $("area-type").value = a.etype;
        $("area-t").value = _H.roundN(_H.lenO(sec.t), 4);
        $("th-t").value = _H.roundN(_H.lenO(sec.t), 4); $("th-kind").value = sec.kind;
        $("mt-key").value = (mat.label && _H.MATERIALS[mat.label]) ? mat.label : "CUSTOM";
        $("mt-E").value = _H.sO(mat.E); $("mt-nu").value = mat.nu;
        var adv = _H.areaDiv[+aid] || {};
        $("dv-nx").value = adv.nx != null ? adv.nx : 0;
        $("dv-ny").value = adv.ny != null ? adv.ny : 0;
        $("dv-hmax").value = adv.hmax ? _H.roundN(_H.lenO(adv.hmax), 4) : 0;
        var eff = _H.effAreaDiv(a);
        var solvedG = (_H.ana && _H.ana.areaGrid && _H.ana.areaGrid[+aid]) ? _H.ana.areaGrid[+aid] : null;
        var nxShow = solvedG ? solvedG.nx : eff.nx, nyShow = solvedG ? solvedG.ny : eff.ny;
        var modeTxt = (adv.hmax > 0) ? ("局部 hmax=" + _H.fmtLen(adv.hmax) + _H.D.lenUnit)
          : ((adv.nx > 0 || adv.ny > 0) ? ("手动 " + (adv.nx || _H.D.AMESH) + "×" + (adv.ny || _H.D.AMESH))
          : (_H.D.HMAX > 0 ? ("全局 hmax=" + _H.fmtLen(_H.D.HMAX) + _H.D.lenUnit) : ("全局 " + _H.D.AMESH + "×" + _H.D.AMESH)));
        $("dv-ainfo").textContent = "类型 " + (a.etype === "shell" ? "壳" : "平面") + "～" + (sec.kind) + "，t=" + _H.fmtLen(sec.t) +
          " " + _H.D.lenUnit + "，E=" + fmtSci(mat.E) + " kPa；实际网格 " + nxShow + "×" + nyShow + "（" + modeTxt + "）" +
          (a.nodes.length >= 4 ? "。" : "（三角形）。") + "⚙物理分割按本框参数执行，可重复加密。";
      }
      // 钢筋回填（杆件优先，否则面）
      (function fillRebar() {
        var rb = null, conc = false;
        var mk = Object.keys(_H.selMembers)[0];
        if (mk !== undefined) {
          var mlab = (_H.memMat[+mk] || {}).label || "";
          conc = _H.isConcLabel(mlab);
          rb = _H.memRebar[+mk] || (conc ? _H.defaultRebar() : null);
          if (conc && !_H.memRebar[+mk]) { _H.memRebar[+mk] = JSON.parse(JSON.stringify(rb)); }
        } else {
          var ak = Object.keys(_H.selAreas)[0];
          if (ak !== undefined) {
            var alab = (_H.areaMat[+ak] || _H.areaMatOf(+ak) || {}).label || "";
            conc = _H.isConcLabel(alab);
            rb = _H.areaRebar[+ak] || (conc ? _H.defaultRebar() : null);
            if (conc && !_H.areaRebar[+ak]) { _H.areaRebar[+ak] = JSON.parse(JSON.stringify(rb)); }
          }
        }
        if (rb) { $("rb-grade").value = rb.grade || "HRB400"; $("rb-fyk").value = rb.fyk; $("rb-fd").value = rb.fd; }
        _H.syncRebarBlock();
      })();
      _H.updateDesignBrief();
    }

    // 选中矩形壳的参考线内力摘要（端-中-端）：壳梁沿 X 向中线，壳柱沿 Y 向中线
    function shellCutText(aid) {
      if (!_H.ana || !_H.ana.shellCuts) { return ""; }
      var out = "";
      _H.ana.shellCuts.forEach(function (cut) {
        if (cut.aid !== aid) { return; }
        function f3(q) { return "N=" + _H.fO(q.N).toFixed(1) + " V=" + _H.fO(q.V).toFixed(1) + " M=" + _H.momO(q.M).toFixed(1); }
        out += "\n" + _H.shellCutName(cut) + "（长" + _H.fmtLen(cut.L) + _H.D.lenUnit + "，全截面积分）\n" +
          "起端 " + f3(cut.ends.a) + "\n跨中 " + f3(cut.ends.m) + "\n末端 " + f3(cut.ends.b) +
          "（" + _H.forceU() + " / " + _H.momU() + "）";
      });
      return out;
    }


    return {
      SB_NAMES: SB_NAMES,
      BC_PRESETS: BC_PRESETS,
      getHover3: function () { return hover3; },
      drawResults: drawResults,
      drawDesignResults: drawDesignResults,
      updateDispPanel: updateDispPanel,
      updateCloudBar: updateCloudBar,
      initCloudDrag: initCloudDrag,
      onCanvasMove: onCanvasMove,
      onCanvasMove3D: onCanvasMove3D,
      onCanvasLeave: onCanvasLeave,
      onCanvasLeave3D: onCanvasLeave3D,
      fmtSci: fmtSci,
      curTab: curTab,
      bcKeyOf: bcKeyOf,
      readNodeBcFromDofs: readNodeBcFromDofs,
      syncNodeBcControls: syncNodeBcControls,
      selCounts: selCounts,
      shellCutText: shellCutText,
      updatePopup: updatePopup
    };
  }

  global.FrameViewportPanels = { init: init };
})(typeof window !== 'undefined' ? window : globalThis);
