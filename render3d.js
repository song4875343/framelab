/* ============================================================================
 * FrameLab 2D/3D 视口渲染核心模块 (render3d.js)
 * - drawOneView 主渲染管线（面/网格/杆件/内力图/支座/荷载/编号/设计视图/图例）
 * - 绘制调度、变形动画与色彩映射
 * - 壳梁 / 壳柱参考线绘制与内力图
 * 通过 FrameRender3D.init(_H) 注入宿主桥接对象。
 * ============================================================================ */
(function (global) {
  "use strict";

  function init(_H) {
    var $ = function (id) { return document.getElementById(id); };
    var qAll = function (sel) { return (document && document.querySelectorAll) ? document.querySelectorAll(sel) : []; };
    var _glWireFailed3 = false;

    // 钢结构项目判定（门刚 / 多高层钢框架 / 空间钢构等 structMat=steel 的总信息体系）
    function isSteelDesignProject() {
      var c = (_H.D && _H.D.overallCfg) || {};
      return c.structMat === "steel" ||
        c.structSys === "portal_frame" || c.structSys === "steel_frame" || c.structSys === "steel_brace";
    }

    function drawOneView(cvId, kind, isMain) {
      var cv = $(cvId);
      if (!cv) { return; }
      var win = _H.winOfCv(cvId);
      var cam = _H.cam3Of(win);
      var host = (cv.parentNode && cv.parentNode.getBoundingClientRect) ? cv.parentNode : cv;
      var r = (host.getBoundingClientRect ? host.getBoundingClientRect() : { width: 800, height: 600 });
      var cw = Math.max(120, r.width), ch = Math.max(90, r.height);
      var dpr = window.devicePixelRatio || 1;
      var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
      if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
      var ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cw, ch);
      if (window.FrameWebGL3D && typeof FrameWebGL3D.hide === "function") {
        FrameWebGL3D.hide(cvId);
      }
      var _glSupported3 = !!(window.FrameWebGL3D && FrameWebGL3D.isSupported && FrameWebGL3D.isSupported());
      var _glExtrude3 = !!(_glSupported3 && _H.D.showExtrude);
      var _glWire3 = !!(_glSupported3 && !_glWireFailed3 && !_H.D.showExtrude && kind === "persp");
      var _glCanUse3 = _glExtrude3 || _glWire3;
      var _glFastDrag3 = !!(_glWire3 && _H._isInteracting3d);
      var _glWireDrawn3 = false;
      var supportsDepthSorted3 = false;
      var nodesDepthSorted3 = false;
      var hingesDepthSorted3 = false;
      var _glExtrudeDrawn3 = false;
      if (!_glCanUse3) {
        ctx.fillStyle = _H.TH().cvbg;
        ctx.fillRect(0, 0, cw, ch);
      }
      if (!_H.model || !_H.model.nodes.length) {
        if (_glCanUse3) { ctx.fillStyle = _H.TH().cvbg; ctx.fillRect(0, 0, cw, ch); }
        return;
      }
      var basePts = _H.model.nodes.map(function (n) { return _H.proj3(kind, n.x, n.y, _H.nz(n)); });
      var pts = basePts;
      // 3D 变形显示：按位移视图放大系数叠加 ana 位移（6 自由度 stride 自适应，2D 结果 stride=3）
      try {
        var defAmp3 = (_H.D.view === "model" || _H.D.view === "design") ? 0 : effMag();
        if (defAmp3 && _H.ana && _H.ana.u && _H.ana.idx) {
          var st3 = (_H.ana.all && _H.ana.all.length && _H.ana.u.length >= _H.ana.all.length * 6 - 1e-9) ? 6 : 3;
          pts = _H.model.nodes.map(function (n) {
            var ai = _H.ana.idx[n.id];
            if (ai === undefined) { return _H.proj3(kind, n.x, n.y, _H.nz(n)); }
            // 2D 结果 stride=3，分量为 (Ux, Uz, Ry)，竖向 Uz 位于模型 Z（X-Z 平面）；3D 结果 stride=6 为 (Ux, Uy, Uz)
            var dx, dy, dz;
            if (st3 === 6) { dx = _H.ana.u[st3 * ai] || 0; dy = _H.ana.u[st3 * ai + 1] || 0; dz = _H.ana.u[st3 * ai + 2] || 0; }
            else { dx = _H.ana.u[st3 * ai] || 0; dy = 0; dz = _H.ana.u[st3 * ai + 1] || 0; }
            return _H.proj3(kind, n.x + dx * defAmp3, n.y + dy * defAmp3, _H.nz(n) + dz * defAmp3);
          });
        }
      } catch (e3) { /* 变形叠加失败则显示原形 */ }
      // 视图自适应基于“未变形”模型：否则拖动变形放大时，自适应范围随变形变化，导致支座/整体看似漂移（2D 亦用未变形节点，保持一致）
      // 透视窗始终按“旋转不变量”3D 包围球确定适配范围：起转与旋转全程基准缩放恒定，零跳变
      var fitPts = (kind === "persp") ? _H.perspFitPts() : basePts;
      var ft = _H.fitTransformCam(fitPts, cw, ch, cam, kind === "persp");
      // 每窗视图参数（含相机），供缩放/平移/反算共用
      window.__view3d = window.__view3d || {};
      window.__view3d[cvId] = { kind: kind, X0: ft.X0, X1: ft.X1, Y0: ft.Y0, Y1: ft.Y1, bs0: ft.bs0, cw: cw, ch: ch, win: win };
      function PX(i) { return ft.X(pts[i][0]); }
      function PY(i) { return ft.Y(pts[i][1]); }
      var id2i = {};
      _H.model.nodes.forEach(function (n, i) { id2i[n.id] = i; });
      // —— 3D 公共量提前初始化（面/壳细分与切片过滤在此之前使用，对照 2D：ana.elems/areaElems 自带 NSUB/memDiv/nx×ny 细分）——
      // 注意：此前 hasAna3/defAmpB/isSlice3/hiddenAid3 在函数后半段才赋值（var 提升后为 undefined），
      // 导致面细分网格块 `if (hasAna3 && ...)` 恒为假（壳细分永不显示）、切片面过滤失效。此处提前定义，后文不再重复初始化。
      var hasAna3 = !!(_H.ana && _H.ana.u && _H.ana.idx && _H.ana.all && _H.ana.all.length);
      var st3b = 6;
      try { if (hasAna3) { st3b = (_H.ana.u.length >= _H.ana.all.length * 6 - 1e-9) ? 6 : 3; } } catch (eSt3) {}
      var defAmpB = (_H.D.view === "model" || _H.D.view === "design") ? 0 : effMag();
      var is3dDim = ((_H.D.dim || "2d") === "3d");
      var isSlice3 = is3dDim && (kind === "plan" || kind === "secX" || kind === "secY");
      var gScale = _H.D.displayScale || 1;
      var dotK3 = _H.clamp(gScale, 0.55, 2.2);
      var idFont3 = +(_H.clamp((isMain ? 9 : 8) * gScale * _H.symScale("nodeId"), 5, 36)).toFixed(1);
      var hiddenAid3 = {};   // 切片外隐藏的面 id（面荷载/子网格同步隐藏）
      if (isMain) {
        // 同步全局变换 T 与分析节点屏幕表 gSX/gSY（供标签钳制、剖面交互、悬停数值浮框共用）
        _H.T.cw = cw; _H.T.ch = ch; _H.T.scale = ft.bs; _H.T.bs = ft.bs0;
        _H.T.ox = ft.X(0); _H.T.oy = ft.Y(0);
        _H.T.bx = ft.Xb(0); _H.T.by = ft.Yb(0);
      }
      // 自由 3D 模型模式 / YJK 全楼模式：平面切片 + 设计视图 → 支座层优先交由支座平面渲染，否则交由统一平面配筋简图引擎 FrameRebarPlan 渲染
      if (is3dDim && kind === "plan" && _H.D.view === "design" && _H.D.modelMode === "yjk" && window.FrameYJKUI && FrameYJKUI.drawSupportPlanView) {
        var stSupDesign = _H.activeStoryMetaAtZ(_H.D.planeZ || 0);
        if (stSupDesign && stSupDesign.isSupportLayer) {
          if (isMain) { window.__lastPlanRebar = null; }
          var drawnSupD = FrameYJKUI.drawSupportPlanView(cvId, {
            toX: ft.X, toY: ft.Y, bs: ft.bs,
            cw: cw, ch: ch, ctx: ctx, isMain: isMain,
            targetZ: stSupDesign.baseElev,
            selNodes: _H.selNodes,
            compileMap: _H.yjkCompileMap
          });
          if (drawnSupD) { return; }
        }
      }
      if (is3dDim && kind === "plan" && _H.D.view === "design" && window.FrameRebarPlan) {
        var zSliceRP = Number(_H.D.planeZ) || 0;
        var rpLayers = _H.getRebarPlanLayers();
        var rpScene = FrameRebarPlan.buildFloorRebarSceneFromModel(_H.model, _H.designRes, zSliceRP, {
          memSec: _H.memSec, areaSec: _H.areaSec,
          title: "平面配筋简图 · Z=" + zSliceRP.toFixed(2) + "m"
        });
        if (!isMain && Math.abs(zSliceRP) < 1e-6 && (!rpScene.beams || !rpScene.beams.length)) {
          var _rpSts = FrameRebarPlan.listModelStories(_H.model);
          if (_rpSts && _rpSts.length && _rpSts[0].topElev > 0.1) {
            zSliceRP = _rpSts[0].topElev;
            rpScene = FrameRebarPlan.buildFloorRebarSceneFromModel(_H.model, _H.designRes, zSliceRP, {
              memSec: _H.memSec, areaSec: _H.areaSec,
              title: "平面配筋简图 · Z=" + zSliceRP.toFixed(2) + "m"
            });
          }
        }
        var rpTf = { toX: ft.X, toY: ft.Y, bs: ft.bs };
        var rpSelM = null, rpSelA = null;
        var _smKeys = Object.keys(_H.selMembers || {}).filter(function (k) { return _H.selMembers[k]; });
        if (_smKeys.length) { rpSelM = +_smKeys[0]; }
        var _saKeys = Object.keys(_H.selAreas || {}).filter(function (k) { return _H.selAreas[k]; });
        if (_saKeys.length) { rpSelA = +_saKeys[0]; }
        FrameRebarPlan.drawFloorRebarPlan(ctx, rpScene, rpTf, {
          mode: _H.D.designMode || "rebar",
          effLenMode: isSteelDesignProject(),
          light: !!_H.D.light,
          displayScale: (isMain ? (_H.D.displayScale || 1) : Math.max(0.58, (_H.D.displayScale || 1) * 0.68)) * _H.symScale("rebarPlan"),
          layers: rpLayers,
          beamDir: (rpLayers && rpLayers.beamDir) || "both",
          compactMergedDup: !(_H.D.overallCfg && _H.D.overallCfg.pingfaMergeCompactDup === false),
          selMemberId: rpSelM,
          selAreaId: rpSelA,
          cw: cw, ch: ch,
          showTitle: isMain,
          forceLod: isMain ? null : 1
        });
        if (isMain) {
          window.__lastPlanRebar = { scene: rpScene, tf: rpTf };
          if (!_H.designRes) {
            ctx.save();
            ctx.fillStyle = _H.D.light ? "rgba(255,255,255,0.92)" : "rgba(22,28,39,0.90)";
            ctx.strokeStyle = _H.D.light ? "#cbd5e1" : "#334155";
            var msgRP = "尚未设计 · 点击左侧「开始设计」以生成本层全楼配筋简图";
            ctx.font = "600 12px Segoe UI, Microsoft YaHei";
            var mwRP = ctx.measureText(msgRP).width + 24;
            ctx.fillRect((cw - mwRP) / 2, 46, mwRP, 28);
            ctx.strokeRect((cw - mwRP) / 2, 46, mwRP, 28);
            ctx.fillStyle = _H.D.light ? "#b45309" : "#fbbf24";
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillText(msgRP, cw / 2, 60);
            ctx.restore();
          }
          var resSmRP = _H.clamp(Math.max(9, Math.min(cw, ch) * 0.017) * _H.clamp(gScale, 0.6, 2.0), 7, 24);
          _H.drawDesignResults(ctx, cw, ch, resSmRP);
        }
        return;
      }
      if (isMain) { window.__lastPlanRebar = null; }
      // YJK 全楼模式下的楼层平面窗（建模 / 荷载视图）→ 复用 FrameYJKUI 同一套完善平面渲染管线（合并 L3 覆写与排除，显示方式与标准层完全一致）
      if (_H.D.modelMode === "yjk" && is3dDim && kind === "plan" && _H.D.view !== "design" && _H.D.menu !== "check" && _H.D.menu !== "result" && (_H.D.view === "model" || _H.D.menu === "model" || _H.D.menu === "load") && window.FrameYJKUI && FrameYJKUI.drawStoryPlanView) {
        var stPlanMeta = _H.activeStoryMetaAtZ(_H.D.planeZ || 0);
        if (stPlanMeta && stPlanMeta.isSupportLayer && FrameYJKUI.drawSupportPlanView) {
          var drawnSup = FrameYJKUI.drawSupportPlanView(cvId, {
            toX: ft.X, toY: ft.Y, bs: ft.bs,
            cw: cw, ch: ch, ctx: ctx, isMain: isMain,
            targetZ: stPlanMeta.baseElev,
            selNodes: _H.selNodes,
            compileMap: _H.yjkCompileMap
          });
          if (drawnSup) { return; }
        }
        var stPlanId = (stPlanMeta && stPlanMeta.storyId)
          ? stPlanMeta.storyId
          : (_H.yjkProject && _H.yjkProject.storyAssembly && _H.yjkProject.storyAssembly[0] ? _H.yjkProject.storyAssembly[0].id : null);
        if (stPlanId) {
          var drawnStory = FrameYJKUI.drawStoryPlanView(cvId, stPlanId, {
            toX: ft.X, toY: ft.Y, bs: ft.bs,
            cw: cw, ch: ch, ctx: ctx, isMain: isMain,
            selMembers: _H.selMembers, selNodes: _H.selNodes, selAreas: _H.selAreas, selYjkSlab: _H.selYjkSlab,
            compileMap: _H.yjkCompileMap
          });
          if (drawnStory) { return; }
        }
      }
      function sliceEps3() { try { return Math.max(_H.nodeTol(), 1e-6) + 1e-9; } catch (eS3) { return 1e-6; } }
      var isoStoryRange3 = null;
      if (_H.D.isolateStory3d && !isSlice3 && is3dDim) {
        var stIso3 = _H.activeStoryMetaAtZ(_H.D.planeZ || 0);
        if (stIso3) {
          var epsIso3 = sliceEps3();
          isoStoryRange3 = {
            storyId: stIso3.storyId,
            name: stIso3.name,
            baseElev: stIso3.baseElev,
            topElev: stIso3.topElev,
            isFirstStory: !!stIso3.isFirstStory,
            zMin: stIso3.baseElev - epsIso3,
            zMax: stIso3.topElev + epsIso3
          };
        }
      }
      function sliceState3(ax, ay, az, bx, by, bz) {
        if (isoStoryRange3) {
          var epsI = sliceEps3();
          if (Math.abs(az - bz) <= epsI) {
            if (az > isoStoryRange3.baseElev + epsI && az <= isoStoryRange3.zMax) { return 2; }
            if (isoStoryRange3.isFirstStory && Math.abs(az - isoStoryRange3.baseElev) <= epsI) { return 2; }
            return 0;
          }
          return (az >= isoStoryRange3.zMin && az <= isoStoryRange3.zMax && bz >= isoStoryRange3.zMin && bz <= isoStoryRange3.zMax) ? 2 : 0;
        }
        if (!isSlice3) { return 2; }
        var eps = sliceEps3(), ca, cb, pv;
        if (kind === "plan") { ca = az; cb = bz; pv = _H.D.planeZ || 0; }
        else if (kind === "secX") { ca = ay; cb = by; pv = _H.D.secY0 || 0; }
        else { ca = ax; cb = bx; pv = _H.D.secX0 || 0; }
        var da = ca - pv, db = cb - pv;
        if (Math.abs(da) <= eps && Math.abs(db) <= eps) { return 2; }
        if (da * db < 0 || Math.abs(da) <= eps || Math.abs(db) <= eps) { return 1; }
        return 0;
      }
      function nodeVis3(x, y, z) {
        if (isoStoryRange3) {
          return z >= isoStoryRange3.zMin && z <= isoStoryRange3.zMax;
        }
        if (!isSlice3) { return true; }
        var pv = kind === "plan" ? (_H.D.planeZ || 0) : kind === "secX" ? (_H.D.secY0 || 0) : (_H.D.secX0 || 0);
        var c = kind === "plan" ? z : kind === "secX" ? y : x;
        return Math.abs(c - pv) <= sliceEps3();
      }
      function anaP3(gi, amp) {
        var b;
        if (_H.ana.all3 && _H.ana.all3[gi]) { b = _H.ana.all3[gi]; }
        else if (_H.ana.all[gi]) { var _p = _H.ana.all[gi]; b = (_p.length >= 3) ? [_p[0], _p[1], _p[2] || 0] : [_p[0], 0, _p[1]]; }
        else { return null; }
        var bz = b[2] || 0;
        if (!amp) { return [b[0], b[1], bz]; }
        // 2D 结果 stride=3：(Ux, Uz, Ry)，竖向 Uz 应叠加到模型 Z（X-Z 平面），此前误加到 Y 导致变形显示方向错误；
        // 3D 结果 stride=6：(Ux, Uy, Uz) → 分别叠加 X/Y/Z
        var du2 = _H.ana.u[st3b * gi] || 0;
        var dv2 = st3b === 6 ? (_H.ana.u[st3b * gi + 1] || 0) : 0;
        var dw2 = st3b === 6 ? (_H.ana.u[st3b * gi + 2] || 0) : (_H.ana.u[st3b * gi + 1] || 0);
        return [b[0] + du2 * amp, b[1] + dv2 * amp, bz + dw2 * amp];
      }
      var _scMb = (kind === "persp") ? _H.modelBounds3() : null;
      var _scCb = (kind === "persp") ? _H.perspCamBasis() : null;
      var _scX0 = ft.X(0), _scY0 = ft.Y(0), _scBs = ft.bs;
      var _scCx = _scMb ? _scMb.cx : 0, _scCy = _scMb ? _scMb.cy : 0, _scCz = _scMb ? _scMb.cz : 0;
      var _scCosY = _scCb ? _scCb.cy : 1, _scSinY = _scCb ? _scCb.sy : 0;
      var _scCosP = _scCb ? _scCb.cp : 1, _scSinP = _scCb ? _scCb.sp : 0;
      var _scKindCode = kind === "persp" ? 0 : (kind === "plan" ? 1 : (kind === "secX" ? 2 : 3));
      function scr3(p) {
        if (_scKindCode === 0) {
          var dx = p[0] - _scCx, dy = p[1] - _scCy, dz = p[2] - _scCz;
          var u = dx * _scCosY + dy * _scSinY;
          var v = dz * _scCosP + (-dx * _scSinY + dy * _scCosY) * _scSinP;
          return [_scX0 + u * _scBs, _scY0 - v * _scBs];
        }
        if (_scKindCode === 1) { return [_scX0 + p[0] * _scBs, _scY0 - p[1] * _scBs]; }
        if (_scKindCode === 2) { return [_scX0 + p[0] * _scBs, _scY0 - p[2] * _scBs]; }
        return [_scX0 + p[1] * _scBs, _scY0 - p[2] * _scBs];
      }
      if (isMain && hasAna3) {
        _H.gSX = new Array(_H.ana.all.length);
        _H.gSY = new Array(_H.ana.all.length);
        for (var _giS = 0; _giS < _H.ana.all.length; _giS++) {
          var _pS = anaP3(_giS, defAmpB);
          var _qS = _pS ? scr3(_pS) : [0, 0];
          _H.gSX[_giS] = _qS[0]; _H.gSY[_giS] = _qS[1];
        }
      }
      // 原始未变形虚线轮廓（位移 / 内力视图，2D 与 3D 统一；WebGL 线框拖拽期暂跳过以保持丝滑）
      if ((_H.D.view === "disp" || _H.D.view === "force") && defAmpB > 0 && !_glFastDrag3) {
        ctx.save(); ctx.setLineDash([5, 5]); ctx.lineWidth = isMain ? 1.05 : 0.8; ctx.strokeStyle = _H.TH().ghost;
        (_H.model.members || []).forEach(function (m) {
          var A = _H.nodeById(m.a), B = _H.nodeById(m.b);
          if (!A || !B) { return; }
          if (isSlice3 && sliceState3(A.x, _H.nyo(A), _H.nv(A), B.x, _H.nyo(B), _H.nv(B)) !== 2) { return; }
          var pA0 = scr3([A.x, _H.nyo(A), _H.nv(A)]), pB0 = scr3([B.x, _H.nyo(B), _H.nv(B)]);
          ctx.beginPath(); ctx.moveTo(pA0[0], pA0[1]); ctx.lineTo(pB0[0], pB0[1]); ctx.stroke();
        });
        (_H.model.areas || []).forEach(function (a) {
          if (!a.nodes || a.nodes.length < 3) { return; }
          var pts0 = [], ok0 = true;
          for (var ai0 = 0; ai0 < a.nodes.length; ai0++) {
            var nd0 = _H.nodeById(a.nodes[ai0]);
            if (!nd0) { ok0 = false; break; }
            if (isSlice3 && !nodeVis3(nd0.x, _H.nyo(nd0), _H.nv(nd0))) { ok0 = false; break; }
            pts0.push(scr3([nd0.x, _H.nyo(nd0), _H.nv(nd0)]));
          }
          if (!ok0 || pts0.length < 3) { return; }
          ctx.beginPath();
          pts0.forEach(function (q, k) { if (k) { ctx.lineTo(q[0], q[1]); } else { ctx.moveTo(q[0], q[1]); } });
          ctx.closePath(); ctx.stroke();
        });
        ctx.restore();
      }
      // —— 母单元级收缩（SAP2000 风格）：仅收缩杆件/面母单元（向母单元自身形心收缩），内部细分严格保持无缝共节点、不拆分 ——
      var areaCenter3 = {}, memCenter3 = {};
      if (_H.D.showAreaShrink) {
        (_H.model.areas || []).forEach(function (a) {
          var ns = a.nodes || [];
          if (ns.length < 3) { return; }
          var cx = 0, cy = 0, cz = 0, cnt = 0;
          for (var ci = 0; ci < ns.length; ci++) {
            var p3c = (hasAna3 && _H.ana.idx && _H.ana.idx[ns[ci]] !== undefined) ? anaP3(_H.ana.idx[ns[ci]], defAmpB) : null;
            if (!p3c) {
              var ndc = _H.nodeById(ns[ci]);
              if (ndc) { p3c = [ndc.x, ndc.y, _H.nz(ndc)]; }
            }
            if (p3c) { cx += p3c[0]; cy += p3c[1]; cz += p3c[2]; cnt++; }
          }
          if (cnt >= 3) { areaCenter3[a.id] = [cx / cnt, cy / cnt, cz / cnt]; }
        });
        (_H.model.members || []).forEach(function (m) {
          var pAc = (hasAna3 && _H.ana.idx && _H.ana.idx[m.a] !== undefined) ? anaP3(_H.ana.idx[m.a], defAmpB) : null;
          var pBc = (hasAna3 && _H.ana.idx && _H.ana.idx[m.b] !== undefined) ? anaP3(_H.ana.idx[m.b], defAmpB) : null;
          if (!pAc) { var nAc = _H.nodeById(m.a); if (nAc) { pAc = [nAc.x, nAc.y, _H.nz(nAc)]; } }
          if (!pBc) { var nBc = _H.nodeById(m.b); if (nBc) { pBc = [nBc.x, nBc.y, _H.nz(nBc)]; } }
          if (pAc && pBc) {
            memCenter3[m.id] = [(pAc[0] + pBc[0]) * 0.5, (pAc[1] + pBc[1]) * 0.5, (pAc[2] + pBc[2]) * 0.5];
          }
        });
      }
      function shrinkAreaPt3(p3, aid) {
        if (!_H.D.showAreaShrink || !p3 || aid == null) { return p3; }
        var c = areaCenter3[aid];
        if (!c) { return p3; }
        var f = 0.88;
        return [c[0] + (p3[0] - c[0]) * f, c[1] + (p3[1] - c[1]) * f, c[2] + (p3[2] - c[2]) * f];
      }
      function shrinkMemPt3(p3, mid) {
        if (!_H.D.showAreaShrink || !p3 || mid == null) { return p3; }
        var c = memCenter3[mid];
        if (!c) { return p3; }
        var f = 0.86;
        return [c[0] + (p3[0] - c[0]) * f, c[1] + (p3[1] - c[1]) * f, c[2] + (p3[2] - c[2]) * f];
      }
      // YJK 空间层编辑模式：主体楼层降透明度锁定淡显，凸显空间层构件（类 CAD 锁定图层）
      var spaceLock3 = !!(window.FrameYJKUI && ((FrameYJKUI.isSpaceEditActive && FrameYJKUI.isSpaceEditActive()) || (FrameYJKUI.isDimMainActive && FrameYJKUI.isDimMainActive())) && _H.yjkCompileMap);
      var SPACE_DIM_AREA = 0.12;
      var SPACE_DIM_MEM = 0.25;
      var SPACE_DIM_NODE = 0.42;
      function isSpaceArea3(aid) { return !!(spaceLock3 && _H.yjkCompileMap.areas && _H.yjkCompileMap.areas[aid] && _H.yjkCompileMap.areas[aid].source === "space"); }
      function isSpaceMem3(mid) { return !!(spaceLock3 && _H.yjkCompileMap.members && _H.yjkCompileMap.members[mid] && _H.yjkCompileMap.members[mid].source === "space"); }
      function isSpaceNode3(nid) { return !!(spaceLock3 && _H.yjkCompileMap.nodes && _H.yjkCompileMap.nodes[nid] && _H.yjkCompileMap.nodes[nid].source === "space"); }

      // 持久显色模式（SAP2000 风格：按类型/截面/材料/特殊构件）与检查模式着色上下文
      var _pColorMode3 = _H.getEffectiveColorMode();
      var _pStats3 = _pColorMode3 ? _H.getPersistentColorStats() : null;
      var pColMap3 = (_pColorMode3 && _pStats3 && _pStats3.colors && _pStats3.colors[_pColorMode3]) ? _pStats3.colors[_pColorMode3] : null;
      var pColorPersist3 = !!(_H.D.colorMode && _H.D.colorMode !== "default" && pColMap3);
      function specialMemInfo3(mid) {
        var tags = [], col = null;
        var rl = (typeof _H.memReleases !== "undefined" && _H.memReleases) ? _H.memReleases[mid] : null;
        if (rl && (rl.startM || rl.endM)) {
          tags.push(rl.startM && rl.endM ? "双铰" : (rl.startM ? "A铰" : "B铰"));
          col = "#f59e0b";
        }
        var ec = (typeof _H.memEcc !== "undefined" && _H.memEcc) ? _H.memEcc[mid] : null;
        if (ec && (Math.abs(ec.dxA || 0) + Math.abs(ec.dyA || 0) + Math.abs(ec.dzA || 0) +
            Math.abs(ec.dxB || 0) + Math.abs(ec.dyB || 0) + Math.abs(ec.dzB || 0) > 1e-6)) {
          tags.push("偏心");
          if (!col) { col = "#a855f7"; }
        }
        var sf = (typeof _H.memStiff !== "undefined" && _H.memStiff) ? _H.memStiff[mid] : null;
        if (sf && ((sf.ea != null && Math.abs(sf.ea - 1) > 1e-6) || (sf.ei != null && Math.abs(sf.ei - 1) > 1e-6) ||
            (sf.eiz != null && Math.abs(sf.eiz - 1) > 1e-6) || (sf.gj != null && Math.abs(sf.gj - 1) > 1e-6) ||
            (sf.ga != null && Math.abs(sf.ga - 1) > 1e-6))) {
          tags.push("刚度");
          if (!col) { col = "#06b6d4"; }
        }
        return tags.length ? { tag: tags.join("/"), color: col } : null;
      }

      // 检查模式着色上下文（供 2D/3D 拉伸实体直接按检查模式着色与聚焦隔离，避免在 3D 拉伸体内叠画彩色线）
      var chk3 = (function () {
        if (_H.D.menu !== "check" || !_H.lastCheckReport) { return null; }
        var viz = _H.D.checkViz || "issues";
        var ms = _H.lastCheckReport.modelStats || _pStats3 || {};
        var colMap = (viz === "sec" || viz === "mat" || viz === "role") ? (ms.colors && ms.colors[viz]) : null;
        var hl = (typeof _H.resolveEffectiveCheckHighlight === "function") ? _H.resolveEffectiveCheckHighlight() : _H.checkHighlight;
        var hasHl = !!(hl && (hl._emptyFocus || (hl.nodeIds && hl.nodeIds.length) || (hl.memberIds && hl.memberIds.length) || (hl.areaIds && hl.areaIds.length) || (hl.yjkTargets && hl.yjkTargets.length)));
        var hlN = {}, hlM = {}, hlA = {};
        if (hasHl) {
          (hl.nodeIds || []).forEach(function (id) { hlN[id] = true; });
          (hl.memberIds || []).forEach(function (id) { hlM[id] = true; });
          (hl.areaIds || []).forEach(function (id) { hlA[id] = true; });
          if (hl.yjkTargets && hl.yjkTargets.length && typeof _H.expandYjkTargetsToIds === "function") {
            _H.expandYjkTargetsToIds(hl.yjkTargets, hlN, hlM, hlA);
          }
        }
        var hlCol = hl ? (hl.severity === "error" ? "#ef4444" : (hl.severity === "warning" ? "#f59e0b" : "#38bdf8")) : null;
        var issueMemCol = {}, issueAreaCol = {};
        // 「问题」视图下不再一股脑标红所有问题，仅在用户点击「定位」后高亮当前单个问题
        var eccMem = {};
        if (viz === "conn") {
          (_H.model.members || []).forEach(function (m) {
            var ecc = _H.memEcc[m.id];
            if (ecc && (Math.abs(ecc.dxA || 0) + Math.abs(ecc.dyA || 0) + Math.abs(ecc.dzA || 0) +
                Math.abs(ecc.dxB || 0) + Math.abs(ecc.dyB || 0) + Math.abs(ecc.dzB || 0) > 1e-6)) {
              eccMem[m.id] = true;
            }
          });
        }
        return {
          active: true,
          viz: viz,
          colMap: colMap,
          isolate: !!_H.D.checkIsolate,
          hasHl: hasHl,
          hlN: hlN, hlM: hlM, hlA: hlA,
          hlYjkTargets: (hl && hl.yjkTargets && hl.yjkTargets.length) ? hl.yjkTargets : null,
          hlCol: hlCol,
          issueMemCol: issueMemCol,
          issueAreaCol: issueAreaCol,
          eccMem: eccMem
        };
      })();
      // 建模/荷载/检查视图开启 3D 拉伸时，跳过底层 2D 扁平面与非切片穿刺杆线，防止聚焦半透明或边缘露底线；
      // WebGL 硬件 Z-Buffer 激活时同样跳过重复的 2D 扁平面底图，防止不透明 2D 面盖住真 3D 实体
      var hideWireForExtrude3 = !!(_H.D.showExtrude && (_H.D.view === "model" || _glCanUse3));

      // YJK 四层差异可视化高亮开关（注：第四层其实叫法不妥，实为处理流程；全楼 3D 建模/荷载分场 + 检查「四层差异透视」：未改动主体半透明灰显，仅高亮当前场景局部修改）
      var l4CheckViz3 = !!(_H.D.menu === "check" && _H.D.checkViz === "l4diff");
      var showLayerDiff3 = !!(_H.D.modelMode === "yjk" && _H.yjkCompileMap && (
        l4CheckViz3 ||
        ((_H.D.menu === "model" || _H.D.menu === "load") && _H.D.view === "model" &&
          (!window.FrameYJKUI || !FrameYJKUI.isLayerDiffHighlightActive || FrameYJKUI.isLayerDiffHighlightActive()))
      ));
      var l4Scope3 = (_H.D.menu === "load") ? "load" : "model";
      var l4Dim3 = !!(showLayerDiff3 && !spaceLock3);
      var specialMode3 = !!(_pColorMode3 === "special" && !l4Dim3 && !spaceLock3 && !(chk3 && chk3.active));
      var L4_GHOST_COL = _H.D.light ? "#cbd5e1" : "#475569";
      var L4_GHOST_LOAD_TXT = _H.D.light ? "#94a3b8" : "#64748b";
      var L4_DIM_MEM = 0.22;
      var L4_DIM_AREA = 0.14;
      var L4_DIM_NODE = 0.28;
      var L4_DIM_LOAD = 0.22;
      var l4ActiveLoads3 = (l4Scope3 === "load" && typeof _H.getDisplayLoadBuckets === "function") ? _H.getDisplayLoadBuckets() : null;
      function isL4ModMem3(mid) {
        if (!showLayerDiff3 || !_H.yjkCompileMap || !_H.yjkCompileMap.members) { return false; }
        var ci = _H.yjkCompileMap.members[mid];
        if (!ci) { return false; }
        if (l4Scope3 === "load") {
          if (ci.l3Override && ci.l3Override.hasLoadOverride) { return true; }
          if (ci.source === "space" && l4ActiveLoads3 && l4ActiveLoads3.memLoads && l4ActiveLoads3.memLoads[mid] && l4ActiveLoads3.memLoads[mid].length) { return true; }
          return false;
        }
        return ci.source === "space" || !!(ci.l3Override && ci.l3Override.hasModelOverride);
      }
      function isL4ModArea3(aid) {
        if (!showLayerDiff3 || !_H.yjkCompileMap || !_H.yjkCompileMap.areas) { return false; }
        var ci = _H.yjkCompileMap.areas[aid];
        if (!ci) { return false; }
        if (l4Scope3 === "load") {
          if (ci.l3Override && ci.l3Override.hasLoadOverride) { return true; }
          if (ci.source === "space" && l4ActiveLoads3 && l4ActiveLoads3.areaLoads && l4ActiveLoads3.areaLoads[aid]) { return true; }
          return false;
        }
        return ci.source === "space" || !!(ci.l3Override && ci.l3Override.hasModelOverride);
      }
      function isL4ModSlab3(ys) {
        if (!showLayerDiff3 || !ys || !ys.l3Override) { return false; }
        return l4Scope3 === "load" ? !!ys.l3Override.hasLoadOverride : !!ys.l3Override.hasModelOverride;
      }
      function isL4ModNode3(nid) {
        if (!showLayerDiff3 || !_H.yjkCompileMap) { return false; }
        var ci = _H.yjkCompileMap.nodes && _H.yjkCompileMap.nodes[nid];
        if (l4Scope3 === "load") {
          if (_H.yjkCompileMap.nodeLoadOverrides && _H.yjkCompileMap.nodeLoadOverrides[nid]) { return true; }
          if (ci && ci.source === "space" && l4ActiveLoads3 && l4ActiveLoads3.nodeLoads && l4ActiveLoads3.nodeLoads[nid]) { return true; }
          return false;
        }
        return !!((ci && ci.source === "space") || (_H.yjkCompileMap.nodeBcOverrideIds && _H.yjkCompileMap.nodeBcOverrideIds[nid]) || (_H.yjkCompileMap.splitNodes && _H.yjkCompileMap.splitNodes[nid]));
      }

      // 预采集 YJK 模式全楼 3D 导荷楼板（非 femShell，不参与拉伸，统一以浅色半透明面片展示；支持 Layer 3 覆写与 3D 点选）
      var yjkSlabs3 = [];
      if (_H.D.modelMode === "yjk" && typeof _H.yjkProject !== "undefined" && _H.yjkProject && window.FrameYJK) {
        var yjkCoordIdx3 = null;
        if (hasAna3 && defAmpB > 0 && _H.ana && _H.ana.idx) {
          yjkCoordIdx3 = {};
          (_H.model.nodes || []).forEach(function (nd) {
            var k3 = Math.round(nd.x * 100) + "," + Math.round((nd.y || 0) * 100) + "," + Math.round(_H.nz(nd) * 100);
            var gi3 = _H.ana.idx[nd.id];
            if (gi3 !== undefined) { yjkCoordIdx3[k3] = gi3; }
          });
        }
        var yEps3 = isSlice3 ? sliceEps3() : 0;
        var yPv3 = kind === "plan" ? (_H.D.planeZ || 0) : kind === "secX" ? (_H.D.secY0 || 0) : (_H.D.secX0 || 0);
        (_H.yjkProject.storyAssembly || []).forEach(function (st) {
          var zTop = isFinite(st.topElev) ? st.topElev : (Number(st.baseElev || 0) + Number(st.height || 3.6));
          if (isoStoryRange3 && Math.abs(zTop - isoStoryRange3.topElev) > sliceEps3()) { return; }
          if (isSlice3 && kind === "plan" && Math.abs(zTop - yPv3) > yEps3) { return; }
          var sf = FrameYJK.stdFloorById(_H.yjkProject, st.stdFloorId);
          if (!sf || !sf.slabs || !sf.slabs.length) { return; }
          var exclS = (st.exclusions && st.exclusions.slabs) || [];
          var snMap = {};
          (sf.nodes || []).forEach(function (n) { snMap[n.id] = n; });
          sf.slabs.forEach(function (sl) {
            if (exclS.indexOf(sl.id) >= 0) { return; }
            if (sl.isOpening) { return; }
            var slKey = st.id + ":" + sl.id;
            var slComp = (_H.yjkCompileMap && _H.yjkCompileMap.slabs) ? _H.yjkCompileMap.slabs[slKey] : null;
            var effMode = (slComp && slComp.loadMode) ? slComp.loadMode : (sl.loadMode || "twoWay");
            if (effMode === "femShell") { return; }
            var pts3 = [];
            (sl.nodeIds || []).forEach(function (nid) {
              var p = snMap[nid];
              if (!p) { return; }
              var pt = [p.x, p.y, zTop];
              if (yjkCoordIdx3) {
                var k3 = Math.round(p.x * 100) + "," + Math.round(p.y * 100) + "," + Math.round(zTop * 100);
                var gi3 = yjkCoordIdx3[k3];
                if (gi3 !== undefined) {
                  var pd3 = anaP3(gi3, defAmpB);
                  if (pd3) { pt = pd3; }
                }
              }
              pts3.push(pt);
            });
            if (pts3.length < 3) { return; }
            if (isSlice3 && kind !== "plan") {
              var allP = true, allN = true;
              for (var yi = 0; yi < pts3.length; yi++) {
                var cc = kind === "secX" ? pts3[yi][1] : pts3[yi][0];
                var dd = cc - yPv3;
                if (Math.abs(dd) <= yEps3) { allP = allN = false; break; }
                if (dd > 0) { allN = false; } else { allP = false; }
              }
              if (allP || allN) { return; }
            }
            var isSelS = !!(_H.selYjkSlab && _H.selYjkSlab.storyId === st.id && _H.selYjkSlab.slabId === sl.id);
            yjkSlabs3.push({
              storyId: st.id, storyName: st.name, stdFloorId: sf.id, slabId: sl.id,
              t: (slComp && slComp.t) ? slComp.t : (sl.t || 0.12),
              mat: (slComp && slComp.mat) ? slComp.mat : (sl.mat || null),
              loadMode: effMode,
              loads: (slComp && slComp.loads) ? slComp.loads : (sl.loads || {}),
              l3Override: (slComp && slComp.l3Override) ? slComp.l3Override : null,
              isSel: isSelS,
              pts3: pts3
            });
          });
        });
      }

      function drawFlatSlabTint3(ptsScr, aid, isSpace, fillOverride, extraOpts) {
        if (!ptsScr || ptsScr.length < 3) { return; }
        extraOpts = extraOpts || {};
        var isSelSlab = !!(extraOpts.isSel || (aid != null && _H.selAreas[aid]));
        var isL3Slab = !!extraOpts.isL3;
        ctx.save();
        ctx.beginPath();
        for (var fi = 0; fi < ptsScr.length; fi++) {
          if (fi === 0) { ctx.moveTo(ptsScr[fi][0], ptsScr[fi][1]); } else { ctx.lineTo(ptsScr[fi][0], ptsScr[fi][1]); }
        }
        ctx.closePath();
        var dimS = (spaceLock3 && !isSpace) || (l4Dim3 && !isL3Slab && !isSelSlab) || (specialMode3 && !isSelSlab);
        var dimAlpha = (spaceLock3 && !isSpace) ? SPACE_DIM_AREA : L4_DIM_AREA;
        if (dimS) { ctx.globalAlpha = dimAlpha; }
        if (isL3Slab && showLayerDiff3) {
          ctx.fillStyle = l4Scope3 === "load"
            ? (_H.D.light ? "rgba(16,185,129,0.28)" : "rgba(52,211,153,0.28)")
            : (_H.D.light ? "rgba(245,158,11,0.28)" : "rgba(251,191,36,0.28)");
          ctx.fill();
        } else if ((l4Dim3 || specialMode3) && !isSelSlab) {
          ctx.fillStyle = L4_GHOST_COL;
          ctx.fill();
        } else if (fillOverride) {
          ctx.fillStyle = fillOverride;
          ctx.globalAlpha = dimS ? (0.36 * dimAlpha) : 0.36;
          ctx.fill();
          ctx.globalAlpha = dimS ? dimAlpha : 1;
        } else {
          ctx.fillStyle = _H.TH().modelSlab;
          ctx.fill();
        }
        if (isSelSlab) {
          ctx.fillStyle = "rgba(255,159,67,0.22)";
          ctx.fill();
        }
        if (isL3Slab && showLayerDiff3 && !isSelSlab) {
          ctx.setLineDash([5, 3]);
          ctx.strokeStyle = l4Scope3 === "load" ? "#10b981" : "#f59e0b";
          ctx.lineWidth = 2.0;
        } else {
          ctx.strokeStyle = isSelSlab ? "#ff9f43" : _H.TH().modelSlabEdge;
          ctx.lineWidth = isSelSlab ? 2.0 : 0.9;
        }
        ctx.stroke();
        ctx.restore();
      }

      // 非显示修改态下的 3D 荷载分色：
      // 1) 楼板按「恒载|活载|导荷方式」分组赋色（与 2D 标准层完全同色系，不同板荷载或不同导荷方式颜色不同）
      // 2) 梁/杆件按「直接线荷载/集中荷载（剔除 _fromSlab 板导荷）」同荷载同色（YJK 风格）
      var slabLoadCol3 = null, beamLoadCol3 = null, hasAnyBeamLoadCol3 = false;
      if (_H.isLoadDisplayScene() && !l4Dim3 && !specialMode3 && !(chk3 && chk3.active) && !pColorPersist3 && window.FrameLoadColors) {
        var flc3 = window.FrameLoadColors;
        var slItems3 = [];
        (yjkSlabs3 || []).forEach(function (ys) {
          var qd = Number(ys.loads && ys.loads.D) || 0;
          var ql = Number(ys.loads && ys.loads.L) || 0;
          slItems3.push({ k: "yjk:" + ys.storyId + ":" + ys.slabId, key: flc3.slabKey(qd, ql, ys.loadMode || "twoWay") });
        });
        (_H.model.areas || []).forEach(function (a) {
          if (!a) { return; }
          var isYjkStdSl = !!(_H.yjkCompileMap && _H.yjkCompileMap.areas && _H.yjkCompileMap.areas[a.id] && _H.yjkCompileMap.areas[a.id].source === "stdSlab");
          if (a.etype !== "slab" && !isYjkStdSl) { return; }
          var alD = _H.loadCaseStore && _H.loadCaseStore.D && _H.loadCaseStore.D.areaLoads && _H.loadCaseStore.D.areaLoads[a.id];
          var alL = _H.loadCaseStore && _H.loadCaseStore.L && _H.loadCaseStore.L.areaLoads && _H.loadCaseStore.L.areaLoads[a.id];
          var qd = (alD && isFinite(alD.qz)) ? alD.qz : 0;
          var ql = (alL && isFinite(alL.qz)) ? alL.qz : 0;
          var md = a.etype === "shell" ? "femShell" : (a.loadMode || "twoWay");
          slItems3.push({ k: "area:" + a.id, key: flc3.slabKey(qd, ql, md) });
        });
        if (slItems3.length) {
          var slGroups3 = flc3.buildGroups(slItems3, function (x) { return x.key; });
          slabLoadCol3 = {};
          (slGroups3.list || []).forEach(function (g) {
            var colG = flc3.SLAB_SWATCH[g.colorIdx % flc3.SLAB_SWATCH.length];
            g.items.forEach(function (it) { slabLoadCol3[it.k] = colG; });
          });
        }
        if (_H.isLoadTypeOn("nodeBeam")) {
          var bmItems3 = [];
          var dispB3 = (typeof _H.getDisplayLoadBuckets === "function") ? _H.getDisplayLoadBuckets() : null;
          var dMems3 = (_H.loadCaseStore && _H.loadCaseStore.D && _H.loadCaseStore.D.memLoads) || {};
          var lMems3 = (_H.loadCaseStore && _H.loadCaseStore.L && _H.loadCaseStore.L.memLoads) || {};
          var curMems3 = (dispB3 && dispB3.memLoads) || {};
          function sumDirectMemQ(arr) {
            var q = 0, hasPt = false;
            (arr || []).forEach(function (ld) {
              if (!ld || ld._fromSlab) { return; }
              if (ld.type === "point") {
                if (Math.abs(Number(ld.P) || 0) > 1e-6) { hasPt = true; }
              } else {
                var q1 = isFinite(ld.q1) ? Number(ld.q1) : (isFinite(ld.q) ? Number(ld.q) : 0);
                var q2 = isFinite(ld.q2) ? Number(ld.q2) : q1;
                q += 0.5 * (q1 + q2);
              }
            });
            return { q: q, hasPt: hasPt };
          }
          (_H.model.members || []).forEach(function (m) {
            var sD = sumDirectMemQ(dMems3[m.id]);
            var sL = sumDirectMemQ(lMems3[m.id]);
            var sC = (Math.abs(sD.q) < 1e-6 && Math.abs(sL.q) < 1e-6 && !sD.hasPt && !sL.hasPt) ? sumDirectMemQ(curMems3[m.id]) : { q: 0, hasPt: false };
            var qD = sD.q || sC.q, qL = sL.q, hasPt = sD.hasPt || sL.hasPt || sC.hasPt;
            if (Math.abs(qD) > 1e-6 || Math.abs(qL) > 1e-6 || hasPt) {
              bmItems3.push({ id: m.id, key: flc3.beamKey(qD, qL, hasPt) });
            }
          });
          if (bmItems3.length) {
            var bmGroups3 = flc3.buildGroups(bmItems3, function (x) { return x.key; });
            var bmPal3 = _H.D.light ? flc3.BEAM_PAL_LIGHT : flc3.BEAM_PAL_DARK;
            beamLoadCol3 = {};
            (bmGroups3.list || []).forEach(function (g) {
              var colB = bmPal3[g.colorIdx % bmPal3.length];
              g.items.forEach(function (it) { beamLoadCol3[it.id] = colB; });
            });
            hasAnyBeamLoadCol3 = true;
          }
        }
      }

      // 面（切片可见性过滤；无分析结果时按母单元绘制，支持母单元收缩）
      (_H.model.areas || []).forEach(function (a) {
        var idxs = a.nodes.map(function (nid) { return id2i[nid]; }).filter(function (v) { return v !== undefined; });
        if (idxs.length < 3) { return; }
        if (isoStoryRange3) {
          var epsIA = sliceEps3(), minZA = Infinity, maxZA = -Infinity;
          for (var cia = 0; cia < a.nodes.length; cia++) {
            var ndIA = _H.nodeById(a.nodes[cia]);
            if (!ndIA) { continue; }
            var zIA = _H.nz(ndIA);
            if (zIA < minZA) { minZA = zIA; }
            if (zIA > maxZA) { maxZA = zIA; }
          }
          var okIA = true;
          if (!isFinite(minZA) || !isFinite(maxZA)) { okIA = false; }
          else if (maxZA - minZA <= epsIA) {
            okIA = (minZA > isoStoryRange3.baseElev + epsIA && maxZA <= isoStoryRange3.zMax) ||
              (isoStoryRange3.isFirstStory && Math.abs(minZA - isoStoryRange3.baseElev) <= epsIA);
          } else {
            okIA = (minZA >= isoStoryRange3.zMin && maxZA <= isoStoryRange3.zMax);
          }
          if (!okIA) { hiddenAid3[a.id] = true; return; }
        }
        if (isSlice3) {
          // 切片外的面整体隐藏（顶层平面不再看到其它标高的面）
          var epsA = sliceEps3();
          var pvA = kind === "plan" ? (_H.D.planeZ || 0) : kind === "secX" ? (_H.D.secY0 || 0) : (_H.D.secX0 || 0);
          var allPos = true, allNeg = true;
          for (var ci = 0; ci < a.nodes.length; ci++) {
            var nd = _H.nodeById(a.nodes[ci]);
            if (!nd) { allPos = allNeg = false; break; }
            var cc = kind === "plan" ? _H.nz(nd) : kind === "secX" ? nd.y : nd.x;
            var dd = cc - pvA;
            if (Math.abs(dd) <= epsA) { allPos = allNeg = false; break; }
            if (dd > 0) { allNeg = false; } else { allPos = false; }
          }
          if (allPos || allNeg) { hiddenAid3[a.id] = true; return; }
        }
        if (hasAna3 || hideWireForExtrude3 || _glWire3) { return; }
        if (a.etype === "slab" && _H.D.showExtrude) { return; }
        var onPlane = idxs.every(function (ii) { var n = _H.model.nodes[ii]; return _H.inPlane(kind, n.x, n.y, _H.nz(n)); });
        var ptsScr0 = idxs.map(function (ii) {
          var ndm = _H.model.nodes[ii];
          return _H.D.showAreaShrink ? scr3(shrinkAreaPt3([ndm.x, ndm.y, _H.nz(ndm)], a.id)) : [PX(ii), PY(ii)];
        });
        if (a.etype === "slab") {
          var slabFill0 = (slabLoadCol3 && slabLoadCol3["area:" + a.id])
            ? slabLoadCol3["area:" + a.id]
            : ((pColMap3 && pColMap3.area && pColMap3.area[a.id]) ? pColMap3.area[a.id] : null);
          drawFlatSlabTint3(ptsScr0, a.id, isSpaceArea3(a.id), slabFill0);
          return;
        }
        ctx.beginPath();
        ptsScr0.forEach(function (qp, k) {
          if (k === 0) { ctx.moveTo(qp[0], qp[1]); } else { ctx.lineTo(qp[0], qp[1]); }
        });
        ctx.closePath();
        var dimA0 = (spaceLock3 && !isSpaceArea3(a.id)) || (l4Dim3 && !isL4ModArea3(a.id) && !_H.selAreas[a.id]) || (specialMode3 && !_H.selAreas[a.id]);
        if (dimA0) { ctx.save(); ctx.globalAlpha = (spaceLock3 && !isSpaceArea3(a.id)) ? SPACE_DIM_AREA : L4_DIM_AREA; }
        var pAreaC0 = (slabLoadCol3 && slabLoadCol3["area:" + a.id])
          ? slabLoadCol3["area:" + a.id]
          : ((pColMap3 && pColMap3.area && pColMap3.area[a.id]) ? pColMap3.area[a.id] : null);
        ctx.fillStyle = (specialMode3 && !_H.selAreas[a.id]) ? L4_GHOST_COL : (pAreaC0 ? (pAreaC0 + "44") : (onPlane ? _H.modelAreaFillOf(a.etype) : (a.etype === "shell" ? "rgba(20,184,166,0.14)" : "rgba(120,140,180,0.12)")));
        ctx.fill();
        ctx.strokeStyle = (specialMode3 && !_H.selAreas[a.id]) ? L4_GHOST_COL : (pAreaC0 || (onPlane ? _H.modelAreaEdgeOf(a.etype) : (a.etype === "shell" ? "rgba(45,212,191,0.42)" : "rgba(120,140,180,0.35)")));
        ctx.lineWidth = onPlane ? 1.4 : 0.7;
        ctx.stroke();
        if (_H.selAreas[a.id]) { ctx.fillStyle = "rgba(4,7,16,0.18)"; ctx.fill(); }
        if (dimA0) { ctx.restore(); }
      });
      // 非拉伸状态下绘制 YJK 全楼 3D 导荷楼板浅色涂色（拉伸状态与 persp WebGL 线框交由 GPU 管线绘制）
      if (!_H.D.showExtrude && !_glWire3 && yjkSlabs3.length) {
        var yjkSlabOverride3 = (_pColorMode3 === "role") ? "#2dd4bf" : null;
        yjkSlabs3.forEach(function (ys) {
          var slOv = (slabLoadCol3 && slabLoadCol3["yjk:" + ys.storyId + ":" + ys.slabId]) || yjkSlabOverride3;
          drawFlatSlabTint3(ys.pts3.map(function (pt) { return scr3(pt); }), null, false, slOv, {
            isSel: ys.isSel,
            isL3: isL4ModSlab3(ys)
          });
        });
      }
      // 面细分网格（与 2D 同逻辑：model 按平面/壳/导荷板分色 / disp 位移云图 / force 应力云图 + 母单元收缩 + 细分显示开关）
      if (hasAna3 && !hideWireForExtrude3 && !_glWire3) {
        // 与 2D drawAreas 同配色：model 分色 / disp 位移云图 / force 应力云图（无应力回退 areaS/areaP）+ alpha 0.85 + 网格线
        function paintAreaCell3(sp, aid, etype, gIdx, sObj, cornerDcv) {
          var view = _H.D.view, col = null;
          if (pColorPersist3 && pColMap3.area && pColMap3.area[aid] && (view === "model" || (view === "force" && !_H.D.showAreaCloud) || view === "disp")) {
            col = pColMap3.area[aid];
          } else if (view === "model") {
            col = (pColMap3 && pColMap3.area && pColMap3.area[aid]) ? pColMap3.area[aid] : _H.modelAreaFillOf(etype);
          } else if (view === "design" && _H.designRes && _H.designRes.areas && _H.designRes.areas[aid] && window.FrameRebarPlan) {
            var _arD = _H.designRes.areas[aid];
            var _arEta = (_arD.planInfo && isFinite(_arD.planInfo.maxEta)) ? _arD.planInfo.maxEta : (_arD.ok ? 0.5 : 1.2);
            col = FrameRebarPlan.etaColor(_arEta, _arD.ok, !!_H.D.light);
          } else if (view === "disp" && _H.DCV && _H.DCV.length) {
            var s = 0, c = 0, k;
            if (gIdx) {
              for (k = 0; k < gIdx.length; k++) { if (isFinite(_H.DCV[gIdx[k]])) { s += _H.DCV[gIdx[k]]; c++; } }
            } else if (isFinite(cornerDcv)) { s = cornerDcv; c = 1; }
            if (c) { col = cloudColor(s / c); }
            if (!col) { col = etype === "shell" ? _H.TH().areaS : _H.TH().areaP; }
          } else if (_H.D.showAreaCloud && sObj) {
            col = cloudColor(_H.areaStressPick(sObj, _H.D.cloudVar));
            if (!col) { col = etype === "shell" ? _H.TH().areaS : _H.TH().areaP; }
          } else {
            col = etype === "shell" ? _H.TH().areaS : _H.TH().areaP;
          }
          ctx.beginPath();
          sp.forEach(function (q, k2) { if (k2 === 0) { ctx.moveTo(q[0], q[1]); } else { ctx.lineTo(q[0], q[1]); } });
          ctx.closePath();
          var dimAC = (spaceLock3 && !isSpaceArea3(aid)) || (l4Dim3 && !isL4ModArea3(aid) && !_H.selAreas[aid]) || (specialMode3 && !_H.selAreas[aid]);
          var dimACAlpha = (spaceLock3 && !isSpaceArea3(aid)) ? SPACE_DIM_AREA : L4_DIM_AREA;
          var slLoadC = (slabLoadCol3 && slabLoadCol3["area:" + aid]) ? slabLoadCol3["area:" + aid] : null;
          ctx.fillStyle = ((l4Dim3 && !isL4ModArea3(aid) && !_H.selAreas[aid]) || (specialMode3 && !_H.selAreas[aid])) ? L4_GHOST_COL : (slLoadC || col);
          ctx.globalAlpha = dimAC ? (0.85 * dimACAlpha) : 0.85; ctx.fill();
          ctx.globalAlpha = dimAC ? dimACAlpha : 1;
          if (_H.selAreas[aid]) { ctx.fillStyle = "rgba(4,7,16,0.18)"; ctx.fill(); }
          if (_H.D.showAreaMesh !== false) {
            ctx.strokeStyle = view === "model" ? _H.modelAreaEdgeOf(etype) : (view === "disp" ? _H.TH().meshDisp : _H.TH().mesh);
            ctx.lineWidth = view === "model" ? 1.4 : 1;
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }
        var singleParentArea3 = (_H.D.showAreaMesh === false) && (_H.D.view === "model" || _H.D.view === "design");
        if (!singleParentArea3) {
          (_H.ana.areaElems || []).forEach(function (ae) {
            if (hiddenAid3[ae.aid]) { return; }
            var g = ae.g || [];
            if (g.length < 3) { return; }
            var sp = [], bad = false, k;
            for (k = 0; k < g.length; k++) {
              var p3 = anaP3(g[k], defAmpB);
              if (!p3) { bad = true; break; }
              sp.push(scr3(shrinkAreaPt3(p3, ae.aid)));
            }
            if (bad) { return; }
            paintAreaCell3(sp, ae.aid, ae.etype, g, ae.s, null);
          });
        }
        // 自由模型导荷板（a.etype === "slab"）：非拉伸状态下始终按整块浅色半透明涂色绘制，不做虚假有限元网格细分
        if (!_H.D.showExtrude) {
          (_H.model.areas || []).forEach(function (a) {
            if (!a || a.etype !== "slab" || hiddenAid3[a.id]) { return; }
            var cnsS = a.nodes || [];
            if (cnsS.length < 3) { return; }
            var spS = [];
            for (var si0 = 0; si0 < cnsS.length; si0++) {
              var giS = (_H.ana && _H.ana.idx) ? _H.ana.idx[cnsS[si0]] : undefined;
              var ps0 = giS !== undefined ? anaP3(giS, defAmpB) : null;
              if (!ps0) {
                var ndS = _H.nodeById(cnsS[si0]);
                if (ndS) { ps0 = [ndS.x, ndS.y, _H.nz(ndS)]; }
              }
              if (ps0) { spS.push(scr3(shrinkAreaPt3(ps0, a.id))); }
            }
            if (spS.length < 3) { return; }
            var desFillS = null;
            if (_H.D.view === "design" && _H.designRes && _H.designRes.areas && _H.designRes.areas[a.id] && window.FrameRebarPlan) {
              var _arS = _H.designRes.areas[a.id];
              var _etaS = (_arS.planInfo && isFinite(_arS.planInfo.maxEta)) ? _arS.planInfo.maxEta : (_arS.ok ? 0.5 : 1.2);
              desFillS = FrameRebarPlan.etaColor(_etaS, _arS.ok, !!_H.D.light);
            } else if (slabLoadCol3 && slabLoadCol3["area:" + a.id]) {
              desFillS = slabLoadCol3["area:" + a.id];
            } else if (pColMap3 && pColMap3.area && pColMap3.area[a.id]) {
              desFillS = pColMap3.area[a.id];
            }
            drawFlatSlabTint3(spS, a.id, isSpaceArea3(a.id), desFillS);
          });
        }
        // 关闭「细分显示」时仅隐藏内部细分线，仍绘制每片墙/板的精确外轮廓（含变形边节点与母单元收缩）；
        // 建模/设计视图颜色整片统一，直接按母单元整片填充+描边，彻底消除子单元抗锯齿接缝
        if (_H.D.showAreaMesh === false) {
          ctx.lineWidth = _H.D.view === "model" ? 1.5 : 1.1;
          (_H.model.areas || []).forEach(function (a) {
            if (hiddenAid3[a.id] || a.etype === "slab") { return; }
            var ag = (_H.ana && _H.ana.areaGrid) ? _H.ana.areaGrid[a.id] : null;
            var outerIds = (ag && ag.outerG && ag.outerG.length >= 3) ? ag.outerG : null;
            var spO = [];
            if (outerIds) {
              for (var oi = 0; oi < outerIds.length; oi++) {
                var po = anaP3(outerIds[oi], defAmpB);
                if (po) { spO.push(scr3(shrinkAreaPt3(po, a.id))); }
              }
            } else {
              var cns = a.nodes || [];
              for (var ci = 0; ci < cns.length; ci++) {
                var giO = (_H.ana && _H.ana.idx) ? _H.ana.idx[cns[ci]] : undefined;
                var po2 = giO !== undefined ? anaP3(giO, defAmpB) : null;
                if (!po2) {
                  var ndO = _H.nodeById(cns[ci]);
                  if (ndO) { po2 = [ndO.x, ndO.y, _H.nz(ndO)]; }
                }
                if (po2) { spO.push(scr3(shrinkAreaPt3(po2, a.id))); }
              }
            }
            if (spO.length >= 3) {
              ctx.beginPath();
              for (var si = 0; si < spO.length; si++) {
                if (si === 0) { ctx.moveTo(spO[si][0], spO[si][1]); } else { ctx.lineTo(spO[si][0], spO[si][1]); }
              }
              ctx.closePath();
              if (singleParentArea3) {
                var colO = (pColMap3 && pColMap3.area && pColMap3.area[a.id]) ? pColMap3.area[a.id] : _H.modelAreaFillOf(a.etype);
                if (_H.D.view === "design" && !pColorPersist3) {
                  if (_H.designRes && _H.designRes.areas && _H.designRes.areas[a.id] && window.FrameRebarPlan) {
                    var _arO = _H.designRes.areas[a.id];
                    var _etaO = (_arO.planInfo && isFinite(_arO.planInfo.maxEta)) ? _arO.planInfo.maxEta : (_arO.ok ? 0.5 : 1.2);
                    colO = FrameRebarPlan.etaColor(_etaO, _arO.ok, !!_H.D.light);
                  } else {
                    colO = a.etype === "shell" ? _H.TH().areaS : _H.TH().areaP;
                  }
                }
                var dimAO = spaceLock3 && !isSpaceArea3(a.id);
                ctx.fillStyle = colO; ctx.globalAlpha = dimAO ? (0.85 * SPACE_DIM_AREA) : 0.85; ctx.fill();
                ctx.globalAlpha = dimAO ? SPACE_DIM_AREA : 1;
                if (_H.selAreas[a.id]) { ctx.fillStyle = "rgba(4,7,16,0.18)"; ctx.fill(); }
              }
              ctx.strokeStyle = _H.D.view === "model" ? _H.modelAreaEdgeOf(a.etype) : (_H.D.view === "disp" ? _H.TH().meshDisp : _H.TH().mesh);
              if (spaceLock3 && !isSpaceArea3(a.id)) { ctx.globalAlpha = SPACE_DIM_AREA; }
              ctx.stroke();
              ctx.globalAlpha = 1;
            }
          });
        }
        // 未进入 ana.areaElems 的面单元（如求解跳过或未划分网格的面）：严禁构造虚假显示细分，直接按真实母单元整片绘制
        if (!singleParentArea3) try {
          var covered3 = {};
          (_H.ana.areaElems || []).forEach(function (ae) { covered3[ae.aid] = true; });
          (_H.model.areas || []).forEach(function (a) {
            if (covered3[a.id] || hiddenAid3[a.id] || a.etype === "slab") { return; }
            var cn = (a.nodes || []).length;
            if (cn < 3) { return; }
            var sp = [], sD = 0, cD = 0, ok = true, ni;
            for (ni = 0; ni < cn; ni++) {
              var _ai = (_H.ana.idx || {})[a.nodes[ni]], _pp = (_ai !== undefined) ? anaP3(_ai, defAmpB) : null;
              if (!_pp) {
                var _nd = (typeof _H.nodeById === "function") ? _H.nodeById(a.nodes[ni]) : null;
                if (!_nd) { ok = false; break; }
                _pp = [_nd.x, _nd.y, _H.nz(_nd)];
              }
              sp.push(scr3(shrinkAreaPt3(_pp, a.id)));
              if (_ai !== undefined && _H.DCV && isFinite(_H.DCV[_ai])) { sD += _H.DCV[_ai]; cD++; }
            }
            if (!ok || sp.length < 3) { return; }
            paintAreaCell3(sp, a.id, a.etype, null, null, cD ? (sD / cD) : null);
          });
        } catch (eGhost3) {}
        // 面/墙编号 P/S（由编号分对象开关「墙」控制；字号随全局显示比例缩放）
        if (_H.isIdTypeOn("wall")) {
          ctx.fillStyle = _H.D.light ? "#1b4fb0" : "#f2f3f7"; ctx.font = idFont3 + "px Segoe UI"; ctx.textAlign = "center";
          (_H.model.areas || []).forEach(function (a) {
            if (hiddenAid3[a.id]) { return; }
            var cx = 0, cy = 0, n = 0, ok = true;
            a.nodes.forEach(function (nid) {
              var ai = (_H.ana.idx || {})[nid];
              var pp = (ai !== undefined) ? anaP3(ai, defAmpB) : null;
              if (!pp) { ok = false; return; }
              var ss = scr3(pp); cx += ss[0]; cy += ss[1]; n++;
            });
            if (!ok || !n) { return; }
            ctx.fillText((a.etype === "plane" ? "P" : "S") + a.id, cx / n, cy / n);
          });
        }
      }
      // —— 3D 杆系绘制（与 2D 同源数据：ana.elems / byMember / all3 / u）——
      // 细分显示：遍历 ana.elems 折线（自带 NSUB / memDiv 细分，不是整杆直线）；
      // 内力图：沿线 13 站 + 局部 Y 向投影偏移（与 2D diagram 同配色，N/V/M 受同开关控制）；
      // 支座 / 荷载 / 选中 / 编号 / 极值：与 2D 同开关（showLoads / showIds / showExtreme / showForceVals）。
      // 注：hasAna3/st3b/defAmpB/anaP3/scr3/isSlice3/hiddenAid3/切片函数已在本函数前半段提前初始化（面细分块需用），此处不再重复定义。
      // 3D 梁局部坐标架（与 solver beamAxes3D 同式：非竖杆 y 取竖向平面内横向，竖杆取水平横向）
      function axes3(ax, ay, az, bx, by, bz) {
        var ex = bx - ax, ey = by - ay, ez = bz - az;
        var L = Math.hypot(ex, ey, ez) || 1; ex /= L; ey /= L; ez /= L;
        var yx, yy, yz;
        if (Math.abs(ez) <= 0.99) { var s = ez; yx = -s * ex; yy = -s * ey; yz = 1 - s * ez; }
        else {
          var ux = 0, uy = 1, uz = 0;
          if (Math.abs(ey) > 0.99) { ux = 1; uy = 0; }
          yx = uy * ez - uz * ey; yy = uz * ex - ux * ez; yz = ux * ey - uy * ex;
          // 行业习惯统一：竖柱无论下→上或上→下建模，局部 +y 始终指向整体 +X
          if (ez < 0) { yx = -yx; yy = -yy; yz = -yz; }
        }
        var yl = Math.hypot(yx, yy, yz) || 1;
        yx /= yl; yy /= yl; yz /= yl;
        var zx = ey * yz - ez * yy, zy = ez * yx - ex * yz, zz = ex * yy - ey * yx;
        return { x: [ex, ey, ez], y: [yx, yy, yz], z: [zx, zy, zz], L: L };
      }
      var _res3 = (_H.ana && _H.ana.res) || {};
      var _mMax = Math.max(_res3.maxM || 0, 1e-9), _nMax = Math.max(_res3.maxN || 0, 1e-9), _vMax = Math.max(_res3.maxV || 0, 1e-9);
      var isForce3 = (_H.D.view === "force") && hasAna3;
      var _dim3 = Math.min(cw, ch);
      var _fdK3 = _H.symScale("forceDiag");
      var dscM3 = (0.11 * _dim3) / _mMax * (_H.D.dscale || 1) * _fdK3;
      var dscV3 = (0.11 * _dim3) / _vMax * (_H.D.dscale || 1) * _fdK3;
      var dscN3 = (0.11 * _dim3) / _nMax * (_H.D.dscale || 1) * _fdK3;
      var selSegs3 = [];   // 选中杆覆盖段 {x1,y1,x2,y2}
      var peakM3 = null, peakV3 = null, peakN3 = null, peakMy3 = null;  // 极值 {v,x,y}：Mz/V/N + 面外 My
      function diaPoly3(ptsChord, ptsOff, fill, stroke) {
        if (!ptsChord || ptsChord.length < 2 || !ptsOff || ptsOff.length < 2) { return; }
        ctx.beginPath();
        ctx.moveTo(ptsChord[0][0], ptsChord[0][1]);
        var i;
        for (i = 1; i < ptsChord.length; i++) { ctx.lineTo(ptsChord[i][0], ptsChord[i][1]); }
        for (i = ptsOff.length - 1; i >= 0; i--) { ctx.lineTo(ptsOff[i][0], ptsOff[i][1]); }
        ctx.closePath();
        ctx.fillStyle = fill; ctx.fill();
        ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke();
      }
      // 切片视图严格过滤（plan/secX/secY）：只显示对应标高/剖面位置的构件。
      // vis=0 完全在外（隐藏，含支座/荷载/内力/编号/极值/拾取），1 穿过切片（只画变形后交点，不画整杆、
      // 不画内力图/杆荷载/内力数值），2 在位平面内（全画）。persp 透视窗不过滤。
      // 注：isSlice3/hiddenAid3/sliceEps3/sliceState3/nodeVis3 见本函数前半段提前定义（含面过滤写入的 hiddenAid3，此处不再重置）。
      // 骨架 + 内力图：优先走分析单元折线（体现 NSUB / memDiv 细分与变形曲线），无分析结果时退化为模型杆件
      var elems3 = (hasAna3 && _H.ana.elems && _H.ana.elems.length) ? _H.ana.elems : null;
      function visMember3(m) {
        var A = _H.nodeById(m.a), B = _H.nodeById(m.b);
        if (!A || !B) { return 0; }
        return sliceState3(A.x, A.y, _H.nz(A), B.x, B.y, _H.nz(B));
      }
      function skelCol3(on, m) {
        if (!on) { return "rgba(150,170,210,0.4)"; }
        if (chk3 && chk3.active && m) {
          var isHlS = !!(chk3.hasHl && chk3.hlM[m.id]);
          if (chk3.isolate && chk3.hasHl && !isHlS) { return _H.D.light ? "#cbd5e1" : "#475569"; }
          if (chk3.colMap && chk3.colMap.member[m.id]) { return chk3.colMap.member[m.id]; }
          if (chk3.viz === "issues") {
            if (isHlS && chk3.hlCol) { return chk3.hlCol; }
            if (chk3.issueMemCol[m.id]) { return chk3.issueMemCol[m.id]; }
          } else if (chk3.viz === "conn") {
            if (isHlS && chk3.hlCol) { return chk3.hlCol; }
            if (chk3.eccMem[m.id]) { return "#a78bfa"; }
          } else if (isHlS && chk3.hlCol) {
            return chk3.hlCol;
          }
        }
        if (pColorPersist3 && m && pColMap3.member && pColMap3.member[m.id]) {
          return pColMap3.member[m.id];
        }
        if (specialMode3 && m) {
          var spM3 = specialMemInfo3(m.id);
          return spM3 ? spM3.color : L4_GHOST_COL;
        }
        if (hasAnyBeamLoadCol3 && m && _H.D.view === "model" && !l4Dim3) {
          return beamLoadCol3[m.id] || (_H.D.light ? "#94a3b8" : "#475569");
        }
        if (_H.D.view === "design" && m && _H.designRes && _H.designRes.members && _H.designRes.members[m.id] && window.FrameRebarPlan) {
          var _rd = _H.designRes.members[m.id];
          var _etaD = (_rd.planInfo && isFinite(_rd.planInfo.maxEta)) ? _rd.planInfo.maxEta : (_rd.ok ? 0.5 : 1.2);
          return FrameRebarPlan.etaColor(_etaD, _rd.ok, !!_H.D.light);
        }
        if (hasAna3 && _H.ana && _H.D.view === "disp" && _H.DCV && _H.DCV.length) {
          var aa = _H.ana.idx ? _H.ana.idx[m.a] : undefined, bb = _H.ana.idx ? _H.ana.idx[m.b] : undefined;
          if (aa !== undefined && bb !== undefined && isFinite(_H.DCV[aa]) && isFinite(_H.DCV[bb])) {
            return cloudColor((_H.DCV[aa] + _H.DCV[bb]) / 2);
          }
        }
        return _H.TH().modelMem;
      }
      // 模型节点对应的分析节点索引集（细分中间点不在其中，用于画分割点）
      var isModelAi3 = {};
      try { Object.keys((_H.ana && _H.ana.idx) || {}).forEach(function (mid) { isModelAi3[_H.ana.idx[mid]] = true; }); } catch (eIx) {}
      // 统一收集细分内部分割点（去重，在实体拉伸面与支座绘制后统一叠加，确保 2D/3D、拉伸/线框、设计视图均可清晰看见）
      var subNodeDone3 = {}, subNodeList3 = [];
      function collectSubNodes3(el, m, A3, B3, dimM3) {
        if (!isMain || !hasAna3 || _H.D.showAreaMesh === false || _H.D.showNodes === false || !el) { return; }
        var mid3S = m ? m.id : null;
        var alphaS = dimM3 ? ((spaceLock3 && m && !isSpaceMem3(m.id)) ? SPACE_DIM_MEM : L4_DIM_MEM) : 1;
        var pairs = [[el.a, A3], [el.b, B3]];
        for (var spi = 0; spi < 2; spi++) {
          var aiS = pairs[spi][0], pt3S = pairs[spi][1];
          if (aiS == null || isModelAi3[aiS] || subNodeDone3[aiS] || !pt3S) { continue; }
          subNodeDone3[aiS] = true;
          subNodeList3.push({ p: scr3(shrinkMemPt3(pt3S, mid3S)), alpha: alphaS });
        }
      }
      function segCol3(el, m) {
        // 持续显色模式开启时，杆件颜色始终按选定模式显示
        if (pColorPersist3 && m && pColMap3.member && pColMap3.member[m.id]) {
          return pColMap3.member[m.id];
        }
        // 位移云图按子段两端分析节点值着色（与 2D 同逻辑），细分中间节点的位移参与显示；
        // 非位移视图或无数据时退化为整杆颜色
        if (_H.D.view === "disp" && hasAna3 && _H.DCV && _H.DCV.length) {
          var va = _H.DCV[el.a], vb = _H.DCV[el.b];
          if (isFinite(va) && isFinite(vb)) { return cloudColor((va + vb) / 2); }
        }
        return m ? skelCol3(true, m) : _H.TH().modelMem;
      }
      function memEccOf3(m) {
        var e = (m && typeof _H.memEcc !== "undefined" && _H.memEcc && _H.memEcc[m.id]) || (m && m.ecc) || null;
        if (!e) { return { eA: [0, 0, 0], eB: [0, 0, 0], hasA: false, hasB: false }; }
        var ax = Number(e.dxA != null ? e.dxA : e.ax) || 0;
        var ay = Number(e.dyA != null ? e.dyA : e.ay) || 0;
        var az = Number(e.dzA != null ? e.dzA : e.az) || 0;
        var bx = Number(e.dxB != null ? e.dxB : e.bx) || 0;
        var by = Number(e.dyB != null ? e.dyB : e.by) || 0;
        var bz = Number(e.dzB != null ? e.dzB : e.bz) || 0;
        return {
          eA: [ax, ay, az], eB: [bx, by, bz],
          hasA: Math.abs(ax) + Math.abs(ay) + Math.abs(az) > 1e-6,
          hasB: Math.abs(bx) + Math.abs(by) + Math.abs(bz) > 1e-6
        };
      }
      function elEcc3(el, m) {
        if (el && (el.eccA || el.eccB)) {
          var eA = el.eccA || [0, 0, 0], eB = el.eccB || [0, 0, 0];
          return {
            eA: eA, eB: eB,
            hasA: Math.abs(eA[0]) + Math.abs(eA[1]) + Math.abs(eA[2]) > 1e-6,
            hasB: Math.abs(eB[0]) + Math.abs(eB[1]) + Math.abs(eB[2]) > 1e-6
          };
        }
        var me = memEccOf3(m);
        var useA = me.hasA && (!el || el.isFirst !== false);
        var useB = me.hasB && (!el || el.isLast !== false);
        return {
          eA: useA ? me.eA : [0, 0, 0],
          eB: useB ? me.eB : [0, 0, 0],
          hasA: useA, hasB: useB
        };
      }
      var rigidArms3 = [], rigidArmSeen3 = {}, rigidArmsDepthSorted3 = false;
      function addRigidArm3(key, pNode3, pOff3, alpha) {
        if (!pNode3 || !pOff3 || rigidArmSeen3[key]) { return; }
        if (Math.hypot(pOff3[0] - pNode3[0], pOff3[1] - pNode3[1], pOff3[2] - pNode3[2]) < 1e-6) { return; }
        rigidArmSeen3[key] = true;
        rigidArms3.push({ p0: pNode3, p1: pOff3, alpha: alpha != null ? alpha : 1 });
      }
      function drawRigidArm3(p0, p1) {
        var s0 = scr3(p0), s1 = scr3(p1);
        var armCol = _H.D.light ? "#dc2626" : "#f87171";
        var haloCol = _H.D.light ? "rgba(255,255,255,0.85)" : "rgba(15,23,42,0.85)";
        ctx.save();
        ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(s0[0], s0[1]); ctx.lineTo(s1[0], s1[1]);
        ctx.strokeStyle = haloCol; ctx.lineWidth = isMain ? 5.2 : 3.4; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(s0[0], s0[1]); ctx.lineTo(s1[0], s1[1]);
        ctx.strokeStyle = armCol; ctx.lineWidth = isMain ? 3.0 : 1.8; ctx.stroke();
        var rCap = isMain ? 2.6 : 1.8;
        ctx.fillStyle = armCol;
        ctx.beginPath(); ctx.arc(s1[0], s1[1], rCap, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      // —— persp 非拉伸线框/结果模式 WebGL GPU VBO 管线（仅针对 kind === "persp"，面云图/网格线/渐变变形杆线/支座/节点一次性上传缓存，拖拽缩放仅更新 uMVP）——
      if (_glWire3 && window.FrameWebGL3D && typeof FrameWebGL3D.renderExtrude === "function") {
        var _wCb = _scCb || _H.perspCamBasis();
        var _wVdX = _wCb.viewDir[0], _wVdY = _wCb.viewDir[1], _wVdZ = _wCb.viewDir[2];
        var _wLightDir = (function () {
          var lx = -0.25 * _wCb.eu[0] + 0.52 * _wCb.ev[0] + 0.82 * _wVdX;
          var ly = -0.25 * _wCb.eu[1] + 0.52 * _wCb.ev[1] + 0.82 * _wVdY;
          var lz = -0.25 * _wCb.eu[2] + 0.52 * _wCb.ev[2] + 0.82 * _wVdZ;
          var ll = Math.sqrt(lx * lx + ly * ly + lz * lz) || 1;
          return [lx / ll, ly / ll, lz / ll];
        })();
        var _wViewParam = {
          kindCode: _scKindCode,
          cw: cw, ch: ch,
          dpr: dpr,
          X0: _scX0, Y0: _scY0, bs: _scBs,
          cx: _scCx, cy: _scCy, cz: _scCz,
          cosY: _scCosY, sinY: _scSinY,
          cosP: _scCosP, sinP: _scSinP
        };
        var _wMbR = (_scMb && _scMb.r) ? _scMb.r : (_H.modelBounds3().r || 10);
        var _wOpts = {
          supColFill: _H.TH().support || "#4f8ef7",
          supColStroke: _H.D.light ? "#1e293b" : "#e2e8f0",
          supWorldSize: _H.clamp(_wMbR * 0.016 * gScale, 0.22, 0.85),
          nodeWorldR: _H.clamp(_wMbR * 0.0038 * gScale, 0.05, 0.20),
          hingeWorldR: _H.clamp(_wMbR * 0.007 * gScale, 0.09, 0.30),
          rigidCol: _H.D.light ? "#dc2626" : "#f87171",
          subSeamCol: _H.D.light ? "rgba(180,83,9,0.72)" : "rgba(251,191,36,0.78)"
        };
        var _wCbKey = (_H.CB && _H.CB.show) ? (Math.round(_H.CB.lo * 100) + "," + Math.round(_H.CB.hi * 100)) : "";
        var _wAnimKey = (_H.anim && _H.anim.on) ? Math.round(_H.anim.k * 1000) : 1000;
        var _wSelSlabKey = _H.selYjkSlab ? (_H.selYjkSlab.storyId + ":" + _H.selYjkSlab.slabId) : "";
        var _wSceneKey = "wire|" + _H._sceneVer + "|" + kind + "|" + (isMain ? 1 : 0) + "|" + _wCbKey + "|" + _wAnimKey + "|" + _wSelSlabKey;
        var _wOk = FrameWebGL3D.renderExtrude(cvId, _wViewParam, _wSceneKey, _H.TH().cvbg, _wLightDir, function () {
          var wRaw = [];
          var wView = _H.D.view;
          var wShowMesh = _H.D.showAreaMesh !== false;
          var wMeshStroke = wView === "model" ? _H.modelAreaEdgeOf("shell") : (wView === "disp" ? _H.TH().meshDisp : _H.TH().mesh);
          var wSingleParent = (!wShowMesh) && (wView === "model" || wView === "design");
          var wHasAnalytic = !!(hasAna3 && window.FrameSolver && typeof FrameSolver.evalElemDisp === "function");
          function wDispCompMm(dv) {
            if (!dv) { return 0; }
            var v = _H.D.dispVar === "ux" ? dv[0] : _H.D.dispVar === "uy" ? dv[1] : _H.D.dispVar === "uz" ? dv[2] : Math.hypot(dv[0], dv[1], dv[2]);
            return v * 1000;
          }
          function wEvalPos(el, AU, BU, tLoc, amp) {
            var xi = el.Lsub > 1e-12 ? _H.clamp(tLoc / el.Lsub, 0, 1) : 0;
            var px = AU[0] + (BU[0] - AU[0]) * xi;
            var py = AU[1] + (BU[1] - AU[1]) * xi;
            var pz = AU[2] + (BU[2] - AU[2]) * xi;
            if (!amp) { return [px, py, pz]; }
            if (wHasAnalytic) {
              var dv = FrameSolver.evalElemDisp(_H.ana, el, tLoc);
              return [px + dv[0] * amp, py + dv[1] * amp, pz + dv[2] * amp];
            }
            var A3t = anaP3(el.a, amp), B3t = anaP3(el.b, amp);
            if (A3t && B3t) { return [A3t[0] + (B3t[0] - A3t[0]) * xi, A3t[1] + (B3t[1] - A3t[1]) * xi, A3t[2] + (B3t[2] - A3t[2]) * xi]; }
            return [px, py, pz];
          }
          function wPushFlatSlab(pts3, aid, isSpace, fillOverride, extraOpts) {
            if (!pts3 || pts3.length < 3) { return; }
            extraOpts = extraOpts || {};
            var isSelS = !!(extraOpts.isSel || (aid != null && _H.selAreas[aid]));
            var isL3S = !!extraOpts.isL3;
            var dimS = (spaceLock3 && !isSpace) || (l4Dim3 && !isL3S && !isSelS) || (specialMode3 && !isSelS);
            var dimA = (spaceLock3 && !isSpace) ? SPACE_DIM_AREA : L4_DIM_AREA;
            var fillS = _H.TH().modelSlab;
            var aS = dimS ? dimA : 1.0;
            if (isL3S && showLayerDiff3) {
              fillS = l4Scope3 === "load"
                ? (_H.D.light ? "rgba(16,185,129,0.28)" : "rgba(52,211,153,0.28)")
                : (_H.D.light ? "rgba(245,158,11,0.28)" : "rgba(251,191,36,0.28)");
            } else if ((l4Dim3 || specialMode3) && !isSelS) {
              fillS = L4_GHOST_COL;
            } else if (fillOverride) {
              fillS = fillOverride;
              aS = dimS ? (0.36 * dimA) : 0.36;
            }
            if (isSelS) { fillS = "rgba(255,159,67,0.28)"; }
            var stS = isSelS ? "#ff9f43" : ((isL3S && showLayerDiff3) ? (l4Scope3 === "load" ? "#10b981" : "#f59e0b") : _H.TH().modelSlabEdge);
            wRaw.push({ t: 2, pts: pts3, fill: fillS, stroke: stS, alpha: aS });
          }
          function wAreaCellFill(aid, etype, gIdx, sObj, cornerDcv) {
            var col = null;
            if (pColorPersist3 && pColMap3.area && pColMap3.area[aid] && (wView === "model" || (wView === "force" && !_H.D.showAreaCloud) || wView === "disp")) {
              col = pColMap3.area[aid];
            } else if (wView === "model") {
              col = (pColMap3 && pColMap3.area && pColMap3.area[aid]) ? pColMap3.area[aid] : _H.modelAreaFillOf(etype);
            } else if (wView === "design" && _H.designRes && _H.designRes.areas && _H.designRes.areas[aid] && window.FrameRebarPlan) {
              var arD = _H.designRes.areas[aid];
              var arEta = (arD.planInfo && isFinite(arD.planInfo.maxEta)) ? arD.planInfo.maxEta : (arD.ok ? 0.5 : 1.2);
              col = FrameRebarPlan.etaColor(arEta, arD.ok, !!_H.D.light);
            } else if (wView === "disp" && _H.DCV && _H.DCV.length) {
              var s = 0, c = 0, k;
              if (gIdx) {
                for (k = 0; k < gIdx.length; k++) { if (isFinite(_H.DCV[gIdx[k]])) { s += _H.DCV[gIdx[k]]; c++; } }
              } else if (isFinite(cornerDcv)) { s = cornerDcv; c = 1; }
              if (c) { col = cloudColor(s / c); }
              if (!col) { col = etype === "shell" ? _H.TH().areaS : _H.TH().areaP; }
            } else if (_H.D.showAreaCloud && sObj) {
              col = cloudColor(_H.areaStressPick(sObj, _H.D.cloudVar));
              if (!col) { col = etype === "shell" ? _H.TH().areaS : _H.TH().areaP; }
            } else {
              col = etype === "shell" ? _H.TH().areaS : _H.TH().areaP;
            }
            var dimAC = (spaceLock3 && !isSpaceArea3(aid)) || (l4Dim3 && !isL4ModArea3(aid) && !_H.selAreas[aid]) || (specialMode3 && !_H.selAreas[aid]);
            var dimACAlpha = (spaceLock3 && !isSpaceArea3(aid)) ? SPACE_DIM_AREA : L4_DIM_AREA;
            var slLoadC = (slabLoadCol3 && slabLoadCol3["area:" + aid]) ? slabLoadCol3["area:" + aid] : null;
            var fillC = ((l4Dim3 && !isL4ModArea3(aid) && !_H.selAreas[aid]) || (specialMode3 && !_H.selAreas[aid])) ? L4_GHOST_COL : (slLoadC || col);
            // 未淡化墙/壳用不透明 alpha=1.0 参与 24-bit 硬件 Z-Buffer 遮挡消隐，避免后墙透穿前墙
            var alphaC = dimAC ? dimACAlpha : 1.0;
            var stC = wShowMesh ? (_H.selAreas[aid] ? "#ff9f43" : (wView === "model" ? _H.modelAreaEdgeOf(etype) : wMeshStroke)) : (_H.selAreas[aid] ? "#ff9f43" : null);
            return { fill: fillC, alpha: alphaC, stroke: stC };
          }
          // 1) YJK 导荷楼板
          if (yjkSlabs3 && yjkSlabs3.length) {
            var yjkSlabOvW = (_pColorMode3 === "role") ? "#2dd4bf" : null;
            for (var ysi = 0; ysi < yjkSlabs3.length; ysi++) {
              var ysW = yjkSlabs3[ysi];
              var slOvW = (slabLoadCol3 && slabLoadCol3["yjk:" + ysW.storyId + ":" + ysW.slabId]) || yjkSlabOvW;
              wPushFlatSlab(ysW.pts3, null, false, slOvW, { isSel: ysW.isSel, isL3: isL4ModSlab3(ysW) });
            }
          }
          // 2) 面单元（有分析结果：真实细分 areaElems 云图/网格；无分析结果：母单元）
          if (hasAna3) {
            var wCovered = {};
            if (!wSingleParent) {
              var wAeList = _H.ana.areaElems || [];
              for (var aei = 0; aei < wAeList.length; aei++) {
                var ae = wAeList[aei];
                if (hiddenAid3[ae.aid]) { continue; }
                wCovered[ae.aid] = true;
                var gg = ae.g || [];
                if (gg.length < 3) { continue; }
                var ptsW = [], badW = false;
                for (var gk = 0; gk < gg.length; gk++) {
                  var pw3 = anaP3(gg[gk], defAmpB);
                  if (!pw3) { badW = true; break; }
                  ptsW.push(shrinkAreaPt3(pw3, ae.aid));
                }
                if (badW) { continue; }
                var cf = wAreaCellFill(ae.aid, ae.etype, gg, ae.s, null);
                wRaw.push({ t: 2, pts: ptsW, fill: cf.fill, stroke: cf.stroke, alpha: cf.alpha });
              }
            }
            var wAreas = _H.model.areas || [];
            for (var aiW = 0; aiW < wAreas.length; aiW++) {
              var aW = wAreas[aiW];
              if (!aW || hiddenAid3[aW.id]) { continue; }
              if (aW.etype === "slab") {
                var cnsS = aW.nodes || [];
                if (cnsS.length < 3) { continue; }
                var ptsS = [];
                for (var si0 = 0; si0 < cnsS.length; si0++) {
                  var giS = (_H.ana && _H.ana.idx) ? _H.ana.idx[cnsS[si0]] : undefined;
                  var ps0 = giS !== undefined ? anaP3(giS, defAmpB) : null;
                  if (!ps0) { var ndS = _H.nodeById(cnsS[si0]); if (ndS) { ps0 = [ndS.x, ndS.y, _H.nz(ndS)]; } }
                  if (ps0) { ptsS.push(shrinkAreaPt3(ps0, aW.id)); }
                }
                if (ptsS.length >= 3) {
                  var desFillS = null;
                  if (wView === "design" && _H.designRes && _H.designRes.areas && _H.designRes.areas[aW.id] && window.FrameRebarPlan) {
                    var arS = _H.designRes.areas[aW.id];
                    var etaS = (arS.planInfo && isFinite(arS.planInfo.maxEta)) ? arS.planInfo.maxEta : (arS.ok ? 0.5 : 1.2);
                    desFillS = FrameRebarPlan.etaColor(etaS, arS.ok, !!_H.D.light);
                  } else if (slabLoadCol3 && slabLoadCol3["area:" + aW.id]) {
                    desFillS = slabLoadCol3["area:" + aW.id];
                  } else if (pColMap3 && pColMap3.area && pColMap3.area[aW.id]) {
                    desFillS = pColMap3.area[aW.id];
                  }
                  wPushFlatSlab(ptsS, aW.id, isSpaceArea3(aW.id), desFillS);
                }
                continue;
              }
              if (!wShowMesh) {
                var agW = (_H.ana && _H.ana.areaGrid) ? _H.ana.areaGrid[aW.id] : null;
                var outerIdsW = (agW && agW.outerG && agW.outerG.length >= 3) ? agW.outerG : null;
                var ptsO = [];
                if (outerIdsW) {
                  for (var oiW = 0; oiW < outerIdsW.length; oiW++) {
                    var poW = anaP3(outerIdsW[oiW], defAmpB);
                    if (poW) { ptsO.push(shrinkAreaPt3(poW, aW.id)); }
                  }
                } else {
                  var cnsO = aW.nodes || [];
                  for (var ciO = 0; ciO < cnsO.length; ciO++) {
                    var giO = (_H.ana && _H.ana.idx) ? _H.ana.idx[cnsO[ciO]] : undefined;
                    var po2 = giO !== undefined ? anaP3(giO, defAmpB) : null;
                    if (!po2) { var ndO = _H.nodeById(cnsO[ciO]); if (ndO) { po2 = [ndO.x, ndO.y, _H.nz(ndO)]; } }
                    if (po2) { ptsO.push(shrinkAreaPt3(po2, aW.id)); }
                  }
                }
                if (ptsO.length >= 3) {
                  var dimAO = spaceLock3 && !isSpaceArea3(aW.id);
                  var edgeAO = _H.selAreas[aW.id] ? "#ff9f43" : (wView === "model" ? _H.modelAreaEdgeOf(aW.etype) : wMeshStroke);
                  if (wSingleParent) {
                    var colO = (pColMap3 && pColMap3.area && pColMap3.area[aW.id]) ? pColMap3.area[aW.id] : _H.modelAreaFillOf(aW.etype);
                    if (wView === "design" && !pColorPersist3) {
                      if (_H.designRes && _H.designRes.areas && _H.designRes.areas[aW.id] && window.FrameRebarPlan) {
                        var arO = _H.designRes.areas[aW.id];
                        var etaO = (arO.planInfo && isFinite(arO.planInfo.maxEta)) ? arO.planInfo.maxEta : (arO.ok ? 0.5 : 1.2);
                        colO = FrameRebarPlan.etaColor(etaO, arO.ok, !!_H.D.light);
                      } else {
                        colO = aW.etype === "shell" ? _H.TH().areaS : _H.TH().areaP;
                      }
                    }
                    wRaw.push({ t: 2, pts: ptsO, fill: colO, stroke: edgeAO, alpha: dimAO ? SPACE_DIM_AREA : 1.0 });
                  } else {
                    for (var eo = 0; eo < ptsO.length; eo++) {
                      wRaw.push({ t: 7, p0: ptsO[eo], p1: ptsO[(eo + 1) % ptsO.length], col0: edgeAO, alpha: dimAO ? SPACE_DIM_AREA : 1.0 });
                    }
                  }
                }
              } else if (!wCovered[aW.id]) {
                var cnsU = aW.nodes || [];
                if (cnsU.length < 3) { continue; }
                var ptsU = [], sD = 0, cD = 0, okU = true;
                for (var ui = 0; ui < cnsU.length; ui++) {
                  var aiU = (_H.ana.idx || {})[cnsU[ui]];
                  var ppU = (aiU !== undefined) ? anaP3(aiU, defAmpB) : null;
                  if (!ppU) { var ndU = _H.nodeById(cnsU[ui]); if (!ndU) { okU = false; break; } ppU = [ndU.x, ndU.y, _H.nz(ndU)]; }
                  ptsU.push(shrinkAreaPt3(ppU, aW.id));
                  if (aiU !== undefined && _H.DCV && isFinite(_H.DCV[aiU])) { sD += _H.DCV[aiU]; cD++; }
                }
                if (okU && ptsU.length >= 3) {
                  var cfU = wAreaCellFill(aW.id, aW.etype, null, null, cD ? (sD / cD) : null);
                  wRaw.push({ t: 2, pts: ptsU, fill: cfU.fill, stroke: cfU.stroke, alpha: cfU.alpha });
                }
              }
            }
          } else {
            var mAreasW = _H.model.areas || [];
            for (var mai = 0; mai < mAreasW.length; mai++) {
              var ma = mAreasW[mai];
              if (!ma || hiddenAid3[ma.id]) { continue; }
              var ptsM = [];
              for (var mni = 0; mni < (ma.nodes || []).length; mni++) {
                var iiM = id2i[ma.nodes[mni]];
                if (iiM === undefined) { continue; }
                var ndM = _H.model.nodes[iiM];
                ptsM.push(shrinkAreaPt3([ndM.x, ndM.y, _H.nz(ndM)], ma.id));
              }
              if (ptsM.length < 3) { continue; }
              if (ma.etype === "slab") {
                var sFill0 = (slabLoadCol3 && slabLoadCol3["area:" + ma.id]) ? slabLoadCol3["area:" + ma.id] : ((pColMap3 && pColMap3.area && pColMap3.area[ma.id]) ? pColMap3.area[ma.id] : null);
                wPushFlatSlab(ptsM, ma.id, isSpaceArea3(ma.id), sFill0);
                continue;
              }
              var dimA0 = (spaceLock3 && !isSpaceArea3(ma.id)) || (l4Dim3 && !isL4ModArea3(ma.id) && !_H.selAreas[ma.id]) || (specialMode3 && !_H.selAreas[ma.id]);
              var pAreaC0 = (slabLoadCol3 && slabLoadCol3["area:" + ma.id]) ? slabLoadCol3["area:" + ma.id] : ((pColMap3 && pColMap3.area && pColMap3.area[ma.id]) ? pColMap3.area[ma.id] : null);
              var fill0 = (specialMode3 && !_H.selAreas[ma.id]) ? L4_GHOST_COL : (pAreaC0 || _H.modelAreaFillOf(ma.etype));
              var edge0 = _H.selAreas[ma.id] ? "#ff9f43" : ((specialMode3 && !_H.selAreas[ma.id]) ? L4_GHOST_COL : (pAreaC0 || _H.modelAreaEdgeOf(ma.etype)));
              wRaw.push({ t: 2, pts: ptsM, fill: fill0, stroke: edge0, alpha: dimA0 ? ((spaceLock3 && !isSpaceArea3(ma.id)) ? SPACE_DIM_AREA : L4_DIM_AREA) : 1.0 });
            }
          }
          // 3) 杆件线框 / 变形渐变曲线（rt === 7，GPU 原生顶点色插值，替代逐段 createLinearGradient）+ 刚臂（rt === 6）
          var wArmSeen = {};
          if (elems3) {
            var wUserSegs = parseInt(_H.D.dispCurveSegs, 10) || 0;
            var wBaseSegs = wUserSegs > 0 ? _H.clamp(wUserSegs, 1, 32) : (isMain ? 12 : 6);
            var wWantCurve = wHasAnalytic && (wView === "disp" || (wView === "force" && Math.abs(defAmpB) > 1e-12));
            for (var eiW = 0; eiW < elems3.length; eiW++) {
              var elW = elems3[eiW];
              var mW = elW.member || _H.memberById(elW.key);
              var A3n = anaP3(elW.a, defAmpB), B3n = anaP3(elW.b, defAmpB);
              if (!A3n || !B3n) { continue; }
              var AUn = anaP3(elW.a, 0), BUn = anaP3(elW.b, 0);
              if (!AUn || !BUn) { continue; }
              var visW = mW ? visMember3(mW) : 2;
              if (!visW) { continue; }
              var ecW = elEcc3(elW, mW);
              var AU = ecW.hasA ? [AUn[0] + ecW.eA[0], AUn[1] + ecW.eA[1], AUn[2] + ecW.eA[2]] : AUn;
              var BU = ecW.hasB ? [BUn[0] + ecW.eB[0], BUn[1] + ecW.eB[1], BUn[2] + ecW.eB[2]] : BUn;
              var A3 = (ecW.hasA && wHasAnalytic && Math.abs(defAmpB) > 1e-12) ? wEvalPos(elW, AU, BU, 0, defAmpB) : (ecW.hasA ? [A3n[0] + ecW.eA[0], A3n[1] + ecW.eA[1], A3n[2] + ecW.eA[2]] : A3n);
              var B3 = (ecW.hasB && wHasAnalytic && Math.abs(defAmpB) > 1e-12) ? wEvalPos(elW, AU, BU, elW.Lsub, defAmpB) : (ecW.hasB ? [B3n[0] + ecW.eB[0], B3n[1] + ecW.eB[1], B3n[2] + ecW.eB[2]] : B3n);
              var dimMW = (spaceLock3 && mW && !isSpaceMem3(mW.id)) || (l4Dim3 && mW && !isL4ModMem3(mW.id) && !_H.selMembers[mW.id]) || (specialMode3 && mW && !specialMemInfo3(mW.id) && !_H.selMembers[mW.id]);
              var alphaMW = dimMW ? ((spaceLock3 && mW && !isSpaceMem3(mW.id)) ? SPACE_DIM_MEM : L4_DIM_MEM) : 1.0;
              var armKeyBase = mW ? mW.id : elW.key;
              if (ecW.hasA && !wArmSeen[armKeyBase + ":A"]) { wArmSeen[armKeyBase + ":A"] = true; wRaw.push({ t: 6, p0: A3n, p1: A3, alpha: alphaMW }); }
              if (ecW.hasB && !wArmSeen[armKeyBase + ":B"]) { wArmSeen[armKeyBase + ":B"] = true; wRaw.push({ t: 6, p0: B3n, p1: B3, alpha: alphaMW }); }
              var midW = mW ? mW.id : null;
              var scolW = segCol3(elW, mW);
              var isSelM = !!(mW && _H.selMembers[mW.id]);
              var mLenW = (mW && mW.L > 1e-6) ? mW.L : (elW.Lsub || 1);
              var nVisW = wWantCurve ? _H.clamp(Math.round((elW.Lsub / mLenW) * wBaseSegs), 1, wBaseSegs) : 1;
              if (nVisW <= 1) {
                wRaw.push({ t: 7, p0: shrinkMemPt3(A3, midW), p1: shrinkMemPt3(B3, midW), col0: isSelM ? "#ff9f43" : scolW, alpha: alphaMW });
              } else {
                var prevP = shrinkMemPt3(A3, midW);
                var prevVal = (wView === "disp") ? wDispCompMm(FrameSolver.evalElemDisp(_H.ana, elW, 0)) : 0;
                var useGrad = (wView === "disp" && !isSelM && !(pColorPersist3 && mW && pColMap3.member && pColMap3.member[mW.id]));
                for (var cs = 1; cs <= nVisW; cs++) {
                  var t1c = elW.Lsub * (cs / nVisW);
                  var curP = (cs === nVisW) ? shrinkMemPt3(B3, midW) : shrinkMemPt3(wEvalPos(elW, AU, BU, t1c, defAmpB), midW);
                  if (useGrad) {
                    var curVal = wDispCompMm(FrameSolver.evalElemDisp(_H.ana, elW, t1c));
                    if (wUserSegs <= 0) {
                      wRaw.push({ t: 7, p0: prevP, p1: curP, col0: cloudColor(prevVal), col1: cloudColor(curVal), alpha: alphaMW });
                    } else {
                      var tMid = elW.Lsub * ((cs - 0.5) / nVisW);
                      wRaw.push({ t: 7, p0: prevP, p1: curP, col0: cloudColor(wDispCompMm(FrameSolver.evalElemDisp(_H.ana, elW, tMid))), alpha: alphaMW });
                    }
                    prevVal = curVal;
                  } else {
                    wRaw.push({ t: 7, p0: prevP, p1: curP, col0: isSelM ? "#ff9f43" : scolW, alpha: alphaMW });
                  }
                  prevP = curP;
                }
              }
            }
          } else {
            var wMems = _H.model.members || [];
            for (var miW = 0; miW < wMems.length; miW++) {
              var mU = wMems[miW];
              if (!visMember3(mU)) { continue; }
              var nAU = _H.nodeById(mU.a), nBU = _H.nodeById(mU.b);
              if (!nAU || !nBU) { continue; }
              var pAU0 = [nAU.x, _H.nyo(nAU), _H.nv(nAU)];
              var pBU0 = [nBU.x, _H.nyo(nBU), _H.nv(nBU)];
              var ecU = memEccOf3(mU);
              var pAUOff = ecU.hasA ? [pAU0[0] + ecU.eA[0], pAU0[1] + ecU.eA[1], pAU0[2] + ecU.eA[2]] : pAU0;
              var pBUOff = ecU.hasB ? [pBU0[0] + ecU.eB[0], pBU0[1] + ecU.eB[1], pBU0[2] + ecU.eB[2]] : pBU0;
              var dimMU = (spaceLock3 && !isSpaceMem3(mU.id)) || (l4Dim3 && !isL4ModMem3(mU.id) && !_H.selMembers[mU.id]) || (specialMode3 && !specialMemInfo3(mU.id) && !_H.selMembers[mU.id]);
              var alphaMU = dimMU ? ((spaceLock3 && !isSpaceMem3(mU.id)) ? SPACE_DIM_MEM : L4_DIM_MEM) : 1.0;
              if (ecU.hasA) { wRaw.push({ t: 6, p0: pAU0, p1: pAUOff, alpha: alphaMU }); }
              if (ecU.hasB) { wRaw.push({ t: 6, p0: pBU0, p1: pBUOff, alpha: alphaMU }); }
              var qM1 = _H.D.showAreaShrink ? shrinkMemPt3(pAUOff, mU.id) : pAUOff;
              var qM2 = _H.D.showAreaShrink ? shrinkMemPt3(pBUOff, mU.id) : pBUOff;
              wRaw.push({ t: 7, p0: qM1, p1: qM2, col0: _H.selMembers[mU.id] ? "#ff9f43" : skelCol3(true, mU), alpha: alphaMU });
            }
          }
          // 4) 支座（rt === 3）与节点（rt === 4）直接交由 GPU 渲染并参与深度遮挡
          var wNodes = _H.model.nodes || [];
          for (var niW = 0; niW < wNodes.length; niW++) {
            var ndW = wNodes[niW];
            var giNW = (hasAna3 && _H.ana.idx) ? _H.ana.idx[ndW.id] : undefined;
            var pNW = (giNW !== undefined) ? (anaP3(giNW, defAmpB) || [ndW.x, ndW.y, _H.nz(ndW)]) : [ndW.x, ndW.y, _H.nz(ndW)];
            var bcW = ndW.bc || {};
            if (bcW.ux || bcW.uy || bcW.uz || bcW.rx || bcW.ry || bcW.rz) {
              var dimSupW = (spaceLock3 && !isSpaceNode3(ndW.id)) || specialMode3;
              wRaw.push({ t: 3, p3: pNW, bc: bcW, hl: !!_H.selNodes[ndW.id], alpha: dimSupW ? ((spaceLock3 && !isSpaceNode3(ndW.id)) ? SPACE_DIM_MEM : L4_DIM_NODE) : 1.0 });
            }
            if (_H.D.showNodes !== false && !_H.selNodes[ndW.id]) {
              var dimNW = (spaceLock3 && !isSpaceNode3(ndW.id)) || specialMode3;
              wRaw.push({ t: 4, p3: pNW, on: true, alpha: dimNW ? ((spaceLock3 && !isSpaceNode3(ndW.id)) ? SPACE_DIM_NODE : L4_DIM_NODE) : 1.0 });
            }
          }
          return wRaw;
        }, _wOpts);
        if (_wOk) {
          _glWireDrawn3 = true;
          supportsDepthSorted3 = true;
          nodesDepthSorted3 = true;
          rigidArmsDepthSorted3 = true;
        } else {
          _glWireFailed3 = true;
          return drawOneView(cvId, kind, isMain);
        }
      }
      if (elems3 && !(_glWireDrawn3 && (_glFastDrag3 || !isForce3))) {
        var hasAnalyticDisp3 = !!(hasAna3 && window.FrameSolver && typeof FrameSolver.evalElemDisp === "function");
        function dispCompMm3(dv) {
          if (!dv) { return 0; }
          var v = _H.D.dispVar === "ux" ? dv[0] : _H.D.dispVar === "uy" ? dv[1] : _H.D.dispVar === "uz" ? dv[2] : Math.hypot(dv[0], dv[1], dv[2]);
          return v * 1000;
        }
        function evalPosOnEl3(el, AU, BU, tLoc, amp) {
          var xi = el.Lsub > 1e-12 ? _H.clamp(tLoc / el.Lsub, 0, 1) : 0;
          var px = AU[0] + (BU[0] - AU[0]) * xi;
          var py = AU[1] + (BU[1] - AU[1]) * xi;
          var pz = AU[2] + (BU[2] - AU[2]) * xi;
          if (!amp) { return [px, py, pz]; }
          if (hasAnalyticDisp3) {
            var dv = FrameSolver.evalElemDisp(_H.ana, el, tLoc);
            return [px + dv[0] * amp, py + dv[1] * amp, pz + dv[2] * amp];
          }
          var A3t = anaP3(el.a, amp), B3t = anaP3(el.b, amp);
          if (A3t && B3t) { return [A3t[0] + (B3t[0] - A3t[0]) * xi, A3t[1] + (B3t[1] - A3t[1]) * xi, A3t[2] + (B3t[2] - A3t[2]) * xi]; }
          return [px, py, pz];
        }
        elems3.forEach(function (el) {
          var m = el.member || _H.memberById(el.key);
          var A3n = anaP3(el.a, defAmpB), B3n = anaP3(el.b, defAmpB);
          if (!A3n || !B3n) { return; }
          var AUn = anaP3(el.a, 0), BUn = anaP3(el.b, 0);
          if (!AUn || !BUn) { return; }
          var ecE = elEcc3(el, m);
          var AU = ecE.hasA ? [AUn[0] + ecE.eA[0], AUn[1] + ecE.eA[1], AUn[2] + ecE.eA[2]] : AUn;
          var BU = ecE.hasB ? [BUn[0] + ecE.eB[0], BUn[1] + ecE.eB[1], BUn[2] + ecE.eB[2]] : BUn;
          var A3 = (ecE.hasA && hasAnalyticDisp3 && Math.abs(defAmpB) > 1e-12)
            ? evalPosOnEl3(el, AU, BU, 0, defAmpB)
            : (ecE.hasA ? [A3n[0] + ecE.eA[0], A3n[1] + ecE.eA[1], A3n[2] + ecE.eA[2]] : A3n);
          var B3 = (ecE.hasB && hasAnalyticDisp3 && Math.abs(defAmpB) > 1e-12)
            ? evalPosOnEl3(el, AU, BU, el.Lsub, defAmpB)
            : (ecE.hasB ? [B3n[0] + ecE.eB[0], B3n[1] + ecE.eB[1], B3n[2] + ecE.eB[2]] : B3n);
          var vis = m ? visMember3(m) : 2;
          if (!vis) { return; }
          var dimM3 = (spaceLock3 && m && !isSpaceMem3(m.id)) || (l4Dim3 && m && !isL4ModMem3(m.id) && !_H.selMembers[m.id]) || (specialMode3 && m && !specialMemInfo3(m.id) && !_H.selMembers[m.id]);
          var armAlpha3 = dimM3 ? ((spaceLock3 && m && !isSpaceMem3(m.id)) ? SPACE_DIM_MEM : L4_DIM_MEM) : 1;
          if (!isSlice3 || vis === 2) {
            var armId3 = m ? m.id : el.key;
            if (ecE.hasA) { addRigidArm3(armId3 + ":A", A3n, A3, armAlpha3); }
            if (ecE.hasB) { addRigidArm3(armId3 + ":B", B3n, B3, armAlpha3); }
          }
          if (dimM3) { ctx.save(); ctx.globalAlpha = armAlpha3; }
          try {
          if (isSlice3 && vis === 1) {
            // 切片窗：穿过/点触切片的杆只画变形后交点，不画整杆——否则后面/下面杆件会以变形短线显露
            var pv1 = kind === "plan" ? (_H.D.planeZ || 0) : kind === "secX" ? (_H.D.secY0 || 0) : (_H.D.secX0 || 0);
            var cA3 = kind === "plan" ? A3[2] : kind === "secX" ? A3[1] : A3[0];
            var cB3 = kind === "plan" ? B3[2] : kind === "secX" ? B3[1] : B3[0];
            var dA1 = cA3 - pv1, dB1 = cB3 - pv1, dot3 = null;
            if (dA1 * dB1 <= 0 && (Math.abs(dA1) + Math.abs(dB1)) > 1e-12) {
              var t1 = Math.abs(dA1) / (Math.abs(dA1) + Math.abs(dB1));
              dot3 = [A3[0] + (B3[0] - A3[0]) * t1, A3[1] + (B3[1] - A3[1]) * t1, A3[2] + (B3[2] - A3[2]) * t1];
            } else {
              var cAU = kind === "plan" ? AU[2] : kind === "secX" ? AU[1] : AU[0];
              var cBU = kind === "plan" ? BU[2] : kind === "secX" ? BU[1] : BU[0];
              if (Math.abs(cAU - pv1) <= sliceEps3()) { dot3 = A3; }
              else if (Math.abs(cBU - pv1) <= sliceEps3()) { dot3 = B3; }
              else { return; }
            }
            var sd = scr3(dot3);
            ctx.beginPath(); ctx.arc(sd[0], sd[1], (isMain ? 3 : 2.4) * dotK3, 0, Math.PI * 2);
            ctx.fillStyle = m ? skelCol3(true, m) : _H.TH().modelMem; ctx.fill();
            if (m && _H.selMembers[m.id]) { selSegs3.push({ dot: 1, x: sd[0], y: sd[1] }); }
            return;
          }
          if (!_glWireDrawn3) { collectSubNodes3(el, m, A3, B3, dimM3); }
          if (hideWireForExtrude3) { return; }
          var mid3 = m ? m.id : null;
          var sA = scr3(shrinkMemPt3(A3, mid3)), sB = scr3(shrinkMemPt3(B3, mid3));
          var chordLen = Math.hypot(sB[0] - sA[0], sB[1] - sA[1]);
          var scol = segCol3(el, m);
          if (chordLen < 2 && !_glWireDrawn3) {
            // 纵柱穿过切片投影成点：画成圆点以便看见
            ctx.beginPath(); ctx.arc((sA[0] + sB[0]) / 2, (sA[1] + sB[1]) / 2, (isMain ? 3 : 2.4) * dotK3, 0, Math.PI * 2);
            ctx.fillStyle = scol; ctx.fill();
            if (m && _H.selMembers[m.id]) { selSegs3.push({ dot: 1, x: (sA[0] + sB[0]) / 2, y: (sA[1] + sB[1]) / 2 }); }
            return;
          }
          if (!_glWireDrawn3) {
          // 解析 Hermite 弯曲变形曲线：自动光滑采用连续渐变，手动分段采用逐段单色以清楚显示分段边界
          var mLen3 = (m && m.L > 1e-6) ? m.L : (el.Lsub || 1);
          var wantCurve3 = hasAnalyticDisp3 && (_H.D.view === "disp" || (_H.D.view === "force" && Math.abs(defAmpB) > 1e-12));
          var userSegs3 = parseInt(_H.D.dispCurveSegs, 10) || 0;
          var baseSegs3 = userSegs3 > 0 ? _H.clamp(userSegs3, 1, 32) : (isMain ? 12 : 6);
          var nVis3 = wantCurve3 ? _H.clamp(Math.round((el.Lsub / mLen3) * baseSegs3), 1, baseSegs3) : 1;
          ctx.lineWidth = isMain ? 2.4 : 1.2;
          if (nVis3 <= 1) {
            ctx.beginPath(); ctx.moveTo(sA[0], sA[1]); ctx.lineTo(sB[0], sB[1]);
            ctx.strokeStyle = scol;
            ctx.stroke();
            if (m && _H.selMembers[m.id]) { selSegs3.push({ x1: sA[0], y1: sA[1], x2: sB[0], y2: sB[1] }); }
          } else {
            var prevS = sA;
            var prevVal3 = (_H.D.view === "disp") ? dispCompMm3(FrameSolver.evalElemDisp(_H.ana, el, 0)) : 0;
            for (var cs = 1; cs <= nVis3; cs++) {
              var t1c = el.Lsub * (cs / nVis3);
              var curS = (cs === nVis3) ? sB : scr3(shrinkMemPt3(evalPosOnEl3(el, AU, BU, t1c, defAmpB), mid3));
              var cSegCol = scol;
              if (_H.D.view === "disp" && !(pColorPersist3 && m && pColMap3.member && pColMap3.member[m.id])) {
                var curVal3 = dispCompMm3(FrameSolver.evalElemDisp(_H.ana, el, t1c));
                var tMid = el.Lsub * ((cs - 0.5) / nVis3);
                cSegCol = cloudColor(dispCompMm3(FrameSolver.evalElemDisp(_H.ana, el, tMid)));
                if (userSegs3 <= 0 && typeof ctx.createLinearGradient === "function" && Math.hypot(curS[0] - prevS[0], curS[1] - prevS[1]) > 1) {
                  var lgLine = ctx.createLinearGradient(prevS[0], prevS[1], curS[0], curS[1]);
                  if (lgLine && typeof lgLine.addColorStop === "function") {
                    lgLine.addColorStop(0, cloudColor(prevVal3));
                    lgLine.addColorStop(1, cloudColor(curVal3));
                    cSegCol = lgLine;
                  }
                }
                prevVal3 = curVal3;
              }
              ctx.beginPath(); ctx.moveTo(prevS[0], prevS[1]); ctx.lineTo(curS[0], curS[1]);
              ctx.strokeStyle = cSegCol;
              ctx.stroke();
              if (m && _H.selMembers[m.id]) { selSegs3.push({ x1: prevS[0], y1: prevS[1], x2: curS[0], y2: curS[1] }); }
              prevS = curS;
            }
          }
          } // --- END if (!_glWireDrawn3) ---
          // 内力图（3D 局部坐标：1=杆轴, 2=局部y, 3=局部z；M3=绕3轴/红, M2=绕2轴/橙；
          // 与 SAP2000 一致：非竖杆 2 轴取竖向平面内方向，竖杆 2 轴取整体 X（柱 h 沿 X，即主轴与 X 一致）；
          // Mx/My/Mz 仅为节点荷载的世界坐标，杆件弯矩一律用 M2/M3，不得混用。
          // 弯矩画在受拉侧：M3>0 即局部 -Y 侧受拉，红色沿局部 -Y 投影；M2>0 即局部 +Z 侧受拉，橙色沿 +Z 投影。
          // 剖面窗（secX/secY）不借用方向：面内/面外弯矩各画各的，退化即不画——
          // X 向剖面（X-Z）在面杆为 M3（柱 M3/梁 M3），Y 向剖面（Y-Z）在面杆：梁仍为 M3、柱为 M2；
          // 若借用会把面外 M3 量级画到面内并压制真正的面内 M2。仅 plan/persp 允许借用显示量级。）
          if (isForce3 && el.forces && el.forces.length && chordLen >= 3) {
            var ax = axes3(AU[0], AU[1], AU[2], BU[0], BU[1], BU[2]);
            // 2D/3D/OpenSees 已按行业习惯统一局部 +y（非竖杆始终向上 +Z，竖杆始终向右 +X），M>0 始终为 -y 侧受拉
            var yVec = ax.y;
            var r0 = scr3(AU), rY = scr3([AU[0] + yVec[0], AU[1] + yVec[1], AU[2] + yVec[2]]);
            var dx = rY[0] - r0[0], dy = rY[1] - r0[1];
            var dl = Math.hypot(dx, dy), hasY = dl > 1e-6;
            if (hasY) { dx /= dl; dy /= dl; }
            // M2 沿局部 Z 投影方向（有限元常规画法：绕哪轴的弯矩画在与之垂直的平面方向上）
            var rZ = scr3([AU[0] + ax.z[0], AU[1] + ax.z[1], AU[2] + ax.z[2]]);
            var ezx = rZ[0] - r0[0], ezy = rZ[1] - r0[1];
            var zl = Math.hypot(ezx, ezy), hasZ = zl > 1e-6;
            if (hasZ) { ezx /= zl; ezy /= zl; }
            var F = el.forces, chord = [], offM = null, offV = null, offN = null, offMy = null;
            var needM = !!_H.D.showMoment, needV = !!_H.D.showShear, needN = !!_H.D.showAxial;
            var mDirX = dx, mDirY = dy, mBorrowZ = false;
            var canBorrow = (kind === "plan" || kind === "persp");
            if (needM) {
              if (hasY) { offM = []; }
              else if (canBorrow && hasZ) { offM = []; mDirX = ezx; mDirY = ezy; mBorrowZ = true; }
            }
            if (needM && hasZ && !mBorrowZ) { offMy = []; }
            if (needV && hasY) { offV = []; }
            if (needN && hasY) { offN = []; }
            function fM3(ff) { return (ff.M3 != null) ? ff.M3 : ((ff.Mz != null) ? ff.Mz : (ff.M || 0)); }
            function fM2(ff) { return (ff.M2 != null) ? ff.M2 : ((ff.My != null) ? ff.My : 0); }
            var k, f;
            for (k = 0; k < F.length; k++) {
              f = F[k];
              var tfk = (f.t != null) ? f.t : (el.Lsub * k / Math.max(1, F.length - 1));
              var sc = scr3(shrinkMemPt3(evalPosOnEl3(el, AU, BU, tfk, defAmpB), mid3));
              chord.push(sc);
              if (offM) { var vm = fM3(f); offM.push(mBorrowZ ? [sc[0] + mDirX * vm * dscM3, sc[1] + mDirY * vm * dscM3] : [sc[0] - mDirX * vm * dscM3, sc[1] - mDirY * vm * dscM3]); }
              if (offMy) { var vmy = fM2(f); offMy.push([sc[0] + ezx * vmy * dscM3, sc[1] + ezy * vmy * dscM3]); }
              if (offV) { var vv = (f.S !== undefined ? f.S : f.Vy) || 0; offV.push([sc[0] + dx * vv * dscV3, sc[1] + dy * vv * dscV3]); }
              if (offN) { var vn = el.axial || 0; offN.push([sc[0] + dx * vn * dscN3, sc[1] + dy * vn * dscN3]); }
            }
            if (offN) { diaPoly3(chord, offN, "rgba(130,240,140,0.20)", "#63e06a"); }
            if (offV) { diaPoly3(chord, offV, "rgba(80,210,255,0.22)", "#4fd1ff"); }
            if (offMy) { diaPoly3(chord, offMy, "rgba(255,160,64,0.22)", "#ffa040"); }
            if (offM) { diaPoly3(chord, offM, "rgba(255,120,120,0.24)", "#ff8080"); }
            // 极值跟踪只跟值有关（位置取弦上点），方向退化不影响
            for (k = 0; k < F.length; k++) {
              f = F[k];
              var am = Math.abs(fM3(f));
              if (!peakM3 || am > peakM3.v) { peakM3 = { v: am, x: chord[k][0], y: chord[k][1] }; }
              var amy = Math.abs(fM2(f));
              if (!peakMy3 || amy > peakMy3.v) { peakMy3 = { v: amy, x: chord[k][0], y: chord[k][1] }; }
              var av = Math.abs((f.S !== undefined ? f.S : f.Vy) || 0);
              if (!peakV3 || av > peakV3.v) { peakV3 = { v: av, x: chord[k][0], y: chord[k][1] }; }
            }
            var an = Math.abs(el.axial || 0);
            if (!peakN3 || an > peakN3.v) { var mid = chord[Math.floor(chord.length / 2)]; peakN3 = { v: an, x: mid[0], y: mid[1] }; }
          }
          } finally { if (dimM3) { ctx.restore(); } }
        });
        // 内力数值（主窗，SAP2000 式：标在各杆峰值图位置，沿杆法向偏置 + 碰撞避让；字号与间距随全局显示比例缩放；WebGL 线框拖拽期跳过避让）
        if (isMain && isForce3 && _H.D.showForceVals && _H.ana.byMember && !_glFastDrag3) {
          var fvFont = +(_H.clamp(9 * gScale * _H.symScale("forceVal"), 5, 38)).toFixed(1);
          var fvGap = Math.max(12, Math.round(fvFont * 1.35));
          var fvOffK = Math.max(1, gScale * 0.85);
          var pendingTags3 = [];
          Object.keys(_H.ana.byMember).forEach(function (mid) {
            var els = _H.ana.byMember[mid];
            if (!els || !els.length) { return; }
            var mb = _H.memberById(+mid);
            if (mb) { var _vb = visMember3(mb); if (isSlice3 ? _vb !== 2 : !_vb) { return; } }
            var eF = els[0], eL = els[els.length - 1];
            var pF = anaP3(eF.a, defAmpB), pL = anaP3(eL.b, defAmpB);
            if (!pF || !pL) { return; }
            var mbId3 = mb ? mb.id : null;
            var sF = scr3(shrinkMemPt3(pF, mbId3)), sL = scr3(shrinkMemPt3(pL, mbId3));
            var chx = sL[0] - sF[0], chy = sL[1] - sF[1];
            var chLen = Math.hypot(chx, chy);
            if (chLen < 3) { return; }
            chx /= chLen; chy /= chLen;
            var nnx = -chy, nny = chx;
            var midX = (sF[0] + sL[0]) / 2, midY = (sF[1] + sL[1]) / 2;
            var bM = 0, bMs = 0, bV = 0, bVs = 0, bMy = 0, bMys = 0, bx = 0, by = 0, vx = 0, vy = 0, myx = 0, myy = 0;
            els.forEach(function (el) {
              var AUe = anaP3(el.a, 0), BUe = anaP3(el.b, 0);
              if (!AUe || !BUe) { return; }
              (el.forces || []).forEach(function (f, fi) {
                var tf = (f.t != null) ? f.t : (el.Lsub * fi / Math.max(1, el.forces.length - 1));
                var sc = scr3(shrinkMemPt3(evalPosOnEl3(el, AUe, BUe, tf, defAmpB), mbId3));
                var vM3 = (f.M3 != null) ? f.M3 : ((f.Mz != null) ? f.Mz : (f.M || 0));
                var vM2 = (f.M2 != null) ? f.M2 : ((f.My != null) ? f.My : 0);
                if (Math.abs(vM3) > bM) { bM = Math.abs(vM3); bMs = vM3; bx = sc[0]; by = sc[1]; }
                if (Math.abs(vM2) > bMy) { bMy = Math.abs(vM2); bMys = vM2; myx = sc[0]; myy = sc[1]; }
                var sv = (f.S !== undefined ? f.S : f.Vy) || 0;
                if (Math.abs(sv) > bV) { bV = Math.abs(sv); bVs = sv; vx = sc[0]; vy = sc[1]; }
              });
            });
            function towardMid(px, py) {
              var dx = midX - px, dy = midY - py, l = Math.hypot(dx, dy);
              if (l < 1e-9) { return [px, py]; }
              var sh = Math.min(12, l * 0.25);
              return [px + dx / l * sh, py + dy / l * sh];
            }
            var bN = els.length ? Math.abs(els[0].axial || 0) : 0;
            if (_H.D.showMoment && bM > 0) {
              var sgnM = bMs >= 0 ? 1 : -1, pm = towardMid(bx, by);
              pendingTags3.push({ x: pm[0] + nnx * 16 * fvOffK * sgnM, y: pm[1] + nny * 16 * fvOffK * sgnM, txt: "M3 " + _H.momO(bM).toFixed(1), color: "#ff8080" });
            }
            if (_H.D.showMoment && bMy > 0) {
              var sgnMy = bMys >= 0 ? 1 : -1, qm = towardMid(myx, myy);
              pendingTags3.push({ x: qm[0] + nnx * 30 * fvOffK * sgnMy, y: qm[1] + nny * 30 * fvOffK * sgnMy, txt: "M2 " + _H.momO(bMy).toFixed(1), color: "#ffa040" });
            }
            if (_H.D.showShear && bV > 0) {
              var sgnV = bVs >= 0 ? 1 : -1, pv = towardMid(vx, vy);
              pendingTags3.push({ x: pv[0] + nnx * 44 * fvOffK * sgnV, y: pv[1] + nny * 44 * fvOffK * sgnV, txt: "V" + _H.fO(bV).toFixed(1), color: "#4fd1ff" });
            }
            if (_H.D.showAxial && bN > 0) {
              var e0 = els[Math.floor(els.length / 2)], A0 = anaP3(e0.a, defAmpB), B0 = anaP3(e0.b, defAmpB);
              if (A0 && B0) { var s0 = scr3([(A0[0] + B0[0]) / 2, (A0[1] + B0[1]) / 2, (A0[2] + B0[2]) / 2]); pendingTags3.push({ x: s0[0], y: s0[1] - 8 * fvOffK, txt: "N" + _H.fO(bN).toFixed(1), color: "#63e06a" }); }
            }
          });
          // 碰撞避让：按 y 排序，仅 x 方向重叠的标签才做最小间距避让（否则多杆 y 相近会级联把标签顶到结构下方）；
          // 最后钳制 y 不出画布，避免被顶飞
          try { ctx.font = "600 " + fvFont + "px Segoe UI, Microsoft YaHei"; } catch (eF3) {}
          pendingTags3.forEach(function (tg) {
            try { tg._w = ctx.measureText(tg.txt).width; } catch (eM3) { tg._w = String(tg.txt || "").length * (fvFont * 0.65); }
          });
          pendingTags3.sort(function (a, b) { return a.y - b.y; });
          var _placed3 = [];
          pendingTags3.forEach(function (tg) {
            var guard = 0;
            while (guard++ < 24) {
              var bestHit = null, hy = -1e9;
              for (var _pj = 0; _pj < _placed3.length; _pj++) {
                var q = _placed3[_pj];
                if (Math.abs(tg.y - q.y) < fvGap && Math.abs(tg.x - q.x) < (tg._w + q._w) / 2 + 6) {
                  if (q.y > hy) { hy = q.y; bestHit = q; }
                }
              }
              if (!bestHit) { break; }
              tg.y = bestHit.y + fvGap;
            }
            tg.y = _H.clamp(tg.y, Math.max(10, fvFont), ch - 8);
            _placed3.push(tg);
          });
          pendingTags3.forEach(function (tg) { tag(ctx, tg.txt, tg.x, tg.y, fvFont, tg.color); });
        }
      } else if (!_glWireDrawn3) {
        // 无分析结果：退化为模型杆件直线
        (_H.model.members || []).forEach(function (m) {
          var ia = id2i[m.a], ib = id2i[m.b];
          if (ia === undefined || ib === undefined) { return; }
          var v0 = visMember3(m);
          if (!v0) { return; }
          var dimMU = (spaceLock3 && !isSpaceMem3(m.id)) || (l4Dim3 && !isL4ModMem3(m.id) && !_H.selMembers[m.id]) || (specialMode3 && !specialMemInfo3(m.id) && !_H.selMembers[m.id]);
          if (dimMU) { ctx.save(); ctx.globalAlpha = (spaceLock3 && !isSpaceMem3(m.id)) ? SPACE_DIM_MEM : L4_DIM_MEM; }
          try {
          var ecU = memEccOf3(m);
          var nAU0 = _H.nodeById(m.a), nBU0 = _H.nodeById(m.b);
          var pAU0 = nAU0 ? [nAU0.x, _H.nyo(nAU0), _H.nv(nAU0)] : null;
          var pBU0 = nBU0 ? [nBU0.x, _H.nyo(nBU0), _H.nv(nBU0)] : null;
          var pAUOff = (pAU0 && ecU.hasA) ? [pAU0[0] + ecU.eA[0], pAU0[1] + ecU.eA[1], pAU0[2] + ecU.eA[2]] : pAU0;
          var pBUOff = (pBU0 && ecU.hasB) ? [pBU0[0] + ecU.eB[0], pBU0[1] + ecU.eB[1], pBU0[2] + ecU.eB[2]] : pBU0;
          var armAlphaU = dimMU ? ((spaceLock3 && !isSpaceMem3(m.id)) ? SPACE_DIM_MEM : L4_DIM_MEM) : 1;
          if (!isSlice3 || v0 === 2) {
            if (ecU.hasA && pAU0 && pAUOff) { addRigidArm3(m.id + ":A", pAU0, pAUOff, armAlphaU); }
            if (ecU.hasB && pBU0 && pBUOff) { addRigidArm3(m.id + ":B", pBU0, pBUOff, armAlphaU); }
          }
          var scU1 = (ecU.hasA && pAUOff) ? scr3(pAUOff) : [PX(ia), PY(ia)];
          var scU2 = (ecU.hasB && pBUOff) ? scr3(pBUOff) : [PX(ib), PY(ib)];
          var mx1 = scU1[0], my1 = scU1[1], mx2 = scU2[0], my2 = scU2[1];
          if (isSlice3 && v0 === 1) {
            // 无分析结果：用未变形坐标求切片交点画点，不画整杆
            var nA = _H.nodeById(m.a), nB = _H.nodeById(m.b);
            if (!nA || !nB) { return; }
            var pv2 = kind === "plan" ? (_H.D.planeZ || 0) : kind === "secX" ? (_H.D.secY0 || 0) : (_H.D.secX0 || 0);
            var cA2 = kind === "plan" ? _H.nz(nA) : kind === "secX" ? nA.y : nA.x;
            var cB2 = kind === "plan" ? _H.nz(nB) : kind === "secX" ? nB.y : nB.x;
            var dA2 = cA2 - pv2, dB2 = cB2 - pv2, tt2 = -1;
            if (dA2 * dB2 <= 0 && (Math.abs(dA2) + Math.abs(dB2)) > 1e-12) { tt2 = Math.abs(dA2) / (Math.abs(dA2) + Math.abs(dB2)); }
            else if (Math.abs(dA2) <= sliceEps3()) { tt2 = 0; }
            else if (Math.abs(dB2) <= sliceEps3()) { tt2 = 1; }
            else { return; }
            var qx = mx1 + (mx2 - mx1) * tt2, qy = my1 + (my2 - my1) * tt2;
            ctx.beginPath(); ctx.arc(qx, qy, (isMain ? 3 : 2.4) * dotK3, 0, Math.PI * 2);
            ctx.fillStyle = skelCol3(true, m); ctx.fill();
            if (_H.selMembers[m.id]) { selSegs3.push({ dot: 1, x: qx, y: qy }); }
            return;
          }
          if (hideWireForExtrude3) { return; }
          if (Math.hypot(mx2 - mx1, my2 - my1) < 2) {
            ctx.beginPath(); ctx.arc((mx1 + mx2) / 2, (my1 + my2) / 2, (isMain ? 3 : 2.4) * dotK3, 0, Math.PI * 2);
            ctx.fillStyle = skelCol3(true, m); ctx.fill();
            if (_H.selMembers[m.id]) { selSegs3.push({ dot: 1, x: (mx1 + mx2) / 2, y: (my1 + my2) / 2 }); }
            return;
          }
          var sx1 = mx1, sy1 = my1, sx2 = mx2, sy2 = my2;
          if (_H.D.showAreaShrink && pAUOff && pBUOff) {
            var qM1 = scr3(shrinkMemPt3(pAUOff, m.id));
            var qM2 = scr3(shrinkMemPt3(pBUOff, m.id));
            sx1 = qM1[0]; sy1 = qM1[1]; sx2 = qM2[0]; sy2 = qM2[1];
          }
          ctx.beginPath(); ctx.moveTo(sx1, sy1); ctx.lineTo(sx2, sy2);
          ctx.strokeStyle = skelCol3(true, m);
          ctx.lineWidth = isMain ? 2.4 : 1.2;
          ctx.stroke();
          if (_H.selMembers[m.id]) { selSegs3.push({ x1: sx1, y1: sy1, x2: sx2, y2: sy2 }); }
          } finally { if (dimMU) { ctx.restore(); } }
        });
      }
      // —— 杆端铰接释放空心圆 ○ 统一计算（2D/3D 线框与拉伸实体共用：按相连柱/主梁真实截面精确外推至柱边，绝不被柱遮挡） ——
      function collectMemberHinges3() {
        if (typeof _H.memReleases === "undefined" || !_H.memReleases) { return []; }
        var relKeys = Object.keys(_H.memReleases);
        if (!relKeys.length) { return []; }
        var memList = (_H.model && _H.model.members) || [];
        if (!memList.length) { return []; }
        var relNodeNeeds = {};
        var relMems = [];
        for (var ri = 0; ri < memList.length; ri++) {
          var rm = memList[ri];
          var rl = _H.memReleases[rm.id];
          if (!rl || (!rl.startM && !rl.endM)) { continue; }
          var visR = visMember3(rm);
          if (isSlice3 ? (visR !== 2) : !visR) { continue; }
          relMems.push({ m: rm, rel: rl });
          if (rl.startM) { relNodeNeeds[rm.a] = true; }
          if (rl.endM) { relNodeNeeds[rm.b] = true; }
        }
        if (!relMems.length) { return []; }
        var incMap = {};
        for (var mi = 0; mi < memList.length; mi++) {
          var om = memList[mi];
          if (relNodeNeeds[om.a]) { (incMap[om.a] || (incMap[om.a] = [])).push(om); }
          if (relNodeNeeds[om.b]) { (incMap[om.b] || (incMap[om.b] = [])).push(om); }
        }
        function nodeP3H(nid) {
          if (hasAna3 && _H.ana && _H.ana.idx && _H.ana.idx[nid] !== undefined) {
            var q = anaP3(_H.ana.idx[nid], defAmpB);
            if (q) { return q; }
          }
          var nd = _H.nodeById(nid);
          return nd ? [nd.x, _H.nyo(nd), _H.nv(nd)] : null;
        }
        function secHalfDimsH(sec, mtype) {
          function pnum(v, d) { v = parseFloat(v); return (isFinite(v) && v > 1e-6) ? v : d; }
          if (sec && (sec.type === "circle" || sec.type === "pipe")) {
            var rd = 0.5 * pnum(sec.d, 0.4);
            return { hy: rd, hz: rd, round: true };
          }
          var hh = 0.5 * pnum(sec && sec.h, mtype === "col" ? 0.4 : 0.5);
          var bb = 0.5 * pnum(sec && sec.b, mtype === "col" ? 0.4 : 0.3);
          return { hy: hh, hz: bb, round: false };
        }
        function endFaceClearanceH(m, nid, dir3) {
          var list = incMap[nid];
          if (!list || !list.length) { return 0; }
          var maxDist = 0;
          for (var ii = 0; ii < list.length; ii++) {
            var other = list[ii];
            if (other.id === m.id) { continue; }
            var oA = nodeP3H(other.a), oB = nodeP3H(other.b);
            if (!oA || !oB) { continue; }
            var axO = axes3(oA[0], oA[1], oA[2], oB[0], oB[1], oB[2]);
            if (!axO || !axO.L || axO.L < 1e-6) { continue; }
            var ca = Math.abs(dir3[0] * axO.x[0] + dir3[1] * axO.x[1] + dir3[2] * axO.x[2]);
            if (ca > 0.82) { continue; }
            var hd = secHalfDimsH(_H.memSec && _H.memSec[other.id], other.type);
            var cy = Math.abs(dir3[0] * axO.y[0] + dir3[1] * axO.y[1] + dir3[2] * axO.y[2]);
            var cz = Math.abs(dir3[0] * axO.z[0] + dir3[1] * axO.z[1] + dir3[2] * axO.z[2]);
            var cLen = Math.hypot(cy, cz);
            if (cLen < 1e-4) { continue; }
            var dist;
            if (hd.round) {
              dist = Math.min(hd.hy / cLen, hd.hy * 1.45);
            } else {
              var tY = cy > 1e-6 ? (hd.hy / cy) : 1e9;
              var tZ = cz > 1e-6 ? (hd.hz / cz) : 1e9;
              dist = Math.min(tY, tZ, Math.hypot(hd.hy, hd.hz) * 1.15);
            }
            if (dist > maxDist) { maxDist = dist; }
          }
          return maxDist;
        }
        var out = [];
        var hingeR = _H.clamp((isMain ? 4.4 : 3.4) * dotK3, 2.3, 11);
        var extOn = !!_H.D.showExtrude;
        for (var k = 0; k < relMems.length; k++) {
          var m = relMems[k].m, rel = relMems[k].rel;
          var pA = nodeP3H(m.a), pB = nodeP3H(m.b);
          if (!pA || !pB) { continue; }
          var ecH = memEccOf3(m);
          if (ecH.hasA) { pA = [pA[0] + ecH.eA[0], pA[1] + ecH.eA[1], pA[2] + ecH.eA[2]]; }
          if (ecH.hasB) { pB = [pB[0] + ecH.eB[0], pB[1] + ecH.eB[1], pB[2] + ecH.eB[2]]; }
          var pAs = _H.D.showAreaShrink ? shrinkMemPt3(pA, m.id) : pA;
          var pBs = _H.D.showAreaShrink ? shrinkMemPt3(pB, m.id) : pB;
          var dx = pBs[0] - pAs[0], dy = pBs[1] - pAs[1], dz = pBs[2] - pAs[2];
          var L3 = Math.hypot(dx, dy, dz);
          if (L3 < 1e-6) { continue; }
          var dirAB = [dx / L3, dy / L3, dz / L3];
          var dirBA = [-dirAB[0], -dirAB[1], -dirAB[2]];
          var sA = scr3(pAs), sB = scr3(pBs);
          var scrLen = Math.hypot(sB[0] - sA[0], sB[1] - sA[1]);
          if (scrLen < 12) { continue; }
          var pxPerM = scrLen / L3;
          var mHd = secHalfDimsH(_H.memSec && _H.memSec[m.id], m.type);
          var surfaceBias = 0.58 * Math.hypot(mHd.hy, mHd.hz) + 0.04;
          var memAlpha = (spaceLock3 && !isSpaceMem3(m.id)) ? SPACE_DIM_MEM : 1;
          var pxGap = (hingeR + (extOn ? 3.2 : 5.5)) / Math.max(pxPerM, 1e-3);
          var minScrWorld = Math.min(13 * dotK3, scrLen * 0.22) / Math.max(pxPerM, 1e-3);
          if (rel.startM) {
            var faceA = _H.D.showAreaShrink ? 0 : endFaceClearanceH(m, m.a, dirAB);
            var offA = faceA > 0 ? (faceA + pxGap) : Math.max(pxGap, minScrWorld);
            offA = Math.min(offA, L3 * 0.42);
            var pHA = [pAs[0] + dirAB[0] * offA, pAs[1] + dirAB[1] * offA, pAs[2] + dirAB[2] * offA];
            var scHA = scr3(pHA);
            out.push({ p3: pHA, x: scHA[0], y: scHA[1], r: hingeR, bias: surfaceBias, alpha: memAlpha, mid: m.id, end: "A" });
          }
          if (rel.endM) {
            var faceB = _H.D.showAreaShrink ? 0 : endFaceClearanceH(m, m.b, dirBA);
            var offB = faceB > 0 ? (faceB + pxGap) : Math.max(pxGap, minScrWorld);
            offB = Math.min(offB, L3 * 0.42);
            var pHB = [pBs[0] + dirBA[0] * offB, pBs[1] + dirBA[1] * offB, pBs[2] + dirBA[2] * offB];
            var scHB = scr3(pHB);
            out.push({ p3: pHB, x: scHB[0], y: scHB[1], r: hingeR, bias: surfaceBias, alpha: memAlpha, mid: m.id, end: "B" });
          }
        }
        return out;
      }
      function drawHingeCircle3(x, y, r) {
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = _H.D.light ? "#ffffff" : "#14171d";
        ctx.fill();
        ctx.strokeStyle = "#f59e0b";
        ctx.lineWidth = isMain ? 1.9 : 1.5;
        ctx.stroke();
      }
      var memberHinges3 = _glFastDrag3 ? [] : collectMemberHinges3();
      // —— 拉伸截面 3D 实体显示（SAP2000 风格，2D 立面与 3D 四窗统一）：杆件按真实截面拉伸成实体，壳按真实厚度显示 ——
      (function () {
        try {
          var extrudeOn = !!_H.D.showExtrude;
          if (!extrudeOn) { return; }
          var _cb;
          if (kind === "persp") { _cb = _scCb || _H.perspCamBasis(); }
          else if (kind === "secX") { _cb = { eu: [1, 0, 0], ev: [0, 0, 1], viewDir: [0, -1, 0] }; }
          else if (kind === "plan") { _cb = { eu: [1, 0, 0], ev: [0, 1, 0], viewDir: [0, 0, 1] }; }
          else { _cb = { eu: [0, 1, 0], ev: [0, 0, 1], viewDir: [1, 0, 0] }; } // secY
          var viewDir = _cb.viewDir;
          var vdX = viewDir[0], vdY = viewDir[1], vdZ = viewDir[2];
          function closeOf(p) { return p[0] * vdX + p[1] * vdY + p[2] * vdZ; }
          function vSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
          function vCross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
          function vDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
          function vLen(a) { return Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]) || 1; }
          function vNorm(a) { var l = vLen(a); return [a[0] / l, a[1] / l, a[2] / l]; }
          // 跟随相机的头灯光照（观察者左上方），任意旋转方位与俯仰角均能看清棱面层次
          var lightDir = vNorm([
            -0.25 * _cb.eu[0] + 0.52 * _cb.ev[0] + 0.82 * vdX,
            -0.25 * _cb.eu[1] + 0.52 * _cb.ev[1] + 0.82 * vdY,
            -0.25 * _cb.eu[2] + 0.52 * _cb.ev[2] + 0.82 * vdZ
          ]);
          var ldX = lightDir[0], ldY = lightDir[1], ldZ = lightDir[2];
          function shadeAny(col, f) { return _H.shadeFast(col, f); }

          // 二级几何缓存：L1 缓存世界坐标原始面片（旋转/平移/缩放均免重建），L2 缓存已剔除+着色+排序队列（平移/缩放免排序）
          var _extL1Key = _H._sceneVer + "|" + kind + "|" + (isMain ? 1 : 0);
          var _extViewKey = (kind === "persp") ? (_cb.yaw.toFixed(5) + "," + _cb.pitch.toFixed(5)) : "ortho";
          var _extEntry = _H._extCacheByCv[cvId];
          var _extL1Hit = !!(_extEntry && _extEntry.l1Key === _extL1Key);
          var _extL2Hit = !!(_extL1Hit && _extEntry.viewKey === _extViewKey);
          var rawFaces = _extL1Hit ? _extEntry.rawFaces : [];
          var extraMeshLines = _extL1Hit ? (_extEntry.extraMeshLines || []) : [];
          var faces = _extL2Hit ? _extEntry.sortedFaces : [];
          if (_extL1Hit) {
            supportsDepthSorted3 = _extEntry.hasSup;
            nodesDepthSorted3 = _extEntry.hasNod;
            hingesDepthSorted3 = _extEntry.hasHng;
            rigidArmsDepthSorted3 = _extEntry.hasRig;
          }
          function buildRawFaces3D() {
          rawFaces = [];
          extraMeshLines = [];
          // 截面外轮廓（局部 y-z 平面，单位 m，中心为原点，CCW）
          function secOutline(sec, mtype) {
            function num(v, d) { v = parseFloat(v); return (isFinite(v) && v > 1e-6) ? v : d; }
            if (!sec || sec.type === "rect" || sec.type === "box") {
              var b = num(sec && sec.b, mtype === "col" ? 0.4 : 0.3), h = num(sec && sec.h, mtype === "col" ? 0.4 : 0.5);
              return [[-h / 2, -b / 2], [h / 2, -b / 2], [h / 2, b / 2], [-h / 2, b / 2]];
            }
            if (sec.type === "circle" || sec.type === "pipe") {
              var d = num(sec.d, 0.4), r = d / 2, out = [], k, nSeg = 16;
              for (k = 0; k < nSeg; k++) { var a = k * 2 * Math.PI / nSeg; out.push([r * Math.cos(a), r * Math.sin(a)]); }
              return out;
            }
            if (sec.type === "I") {
              var hh = num(sec.h, 0.4), bb = num(sec.b, 0.2), tw = Math.min(num(sec.tw, 0.01), bb * 0.9), tf = Math.min(num(sec.tf, 0.015), hh * 0.45);
              return [[hh / 2, -bb / 2], [hh / 2, bb / 2], [hh / 2 - tf, bb / 2], [hh / 2 - tf, tw / 2],
                      [-hh / 2 + tf, tw / 2], [-hh / 2 + tf, bb / 2], [-hh / 2, bb / 2], [-hh / 2, -bb / 2],
                      [-hh / 2 + tf, -bb / 2], [-hh / 2 + tf, -tw / 2], [hh / 2 - tf, -tw / 2], [hh / 2 - tf, -bb / 2]];
            }
            return [[-0.25, -0.15], [0.25, -0.15], [0.25, 0.15], [-0.25, 0.15]];
          }
          // 空心管件内腔轮廓（仅矩形钢管 box 与圆钢管 pipe 返回与外轮廓等顶点数、同序 CCW 内环）
          function secInnerOutline(sec, mtype) {
            if (!sec || (sec.type !== "box" && sec.type !== "pipe")) { return null; }
            function num(v, d) { v = parseFloat(v); return (isFinite(v) && v > 1e-6) ? v : d; }
            if (sec.type === "box") {
              var b = num(sec.b, 0.3), h = num(sec.h, 0.3);
              var tw = Math.min(num(sec.tw || sec.t, 0.01), b * 0.42);
              var tf = Math.min(num(sec.tf || sec.t || sec.tw, 0.01), h * 0.42);
              var bi = Math.max(b * 0.15, b - 2 * tw), hi = Math.max(h * 0.15, h - 2 * tf);
              return [[-hi / 2, -bi / 2], [hi / 2, -bi / 2], [hi / 2, bi / 2], [-hi / 2, bi / 2]];
            }
            var d = num(sec.d, 0.299), t = Math.min(num(sec.t, 0.01), d * 0.42);
            var ri = Math.max(d * 0.1, (d - 2 * t) / 2), inn = [], k, nSeg = 16;
            for (k = 0; k < nSeg; k++) { var a = k * 2 * Math.PI / nSeg; inn.push([ri * Math.cos(a), ri * Math.sin(a)]); }
            return inn;
          }
          function p3OfNode(nid) {
            var nd = (typeof _H.nodeById === "function") ? _H.nodeById(nid) : null;
            if (hasAna3 && _H.ana && _H.ana.idx && _H.ana.idx[nid] !== undefined) {
              var q = anaP3(_H.ana.idx[nid], defAmpB);
              if (q) { return q; }
            }
            if (nd) { return [nd.x, nd.y, (typeof _H.nz === "function") ? _H.nz(nd) : (nd.z || 0)]; }
            return null;
          }
          var faces = [];
          // 杆件实体：Hermite 解析曲线 + Bishop 平行输运连续断面扫掠；自动光滑沿轴渐变，手动分段逐段单色；
          // 修复原 segsX 中间点 ia/ib=-1 导致全杆回退单一纯色的问题，同时取消中间环向断缝线，使弯曲与云图连续光滑。
          var hasAnalyticExt = !!(hasAna3 && window.FrameSolver && typeof FrameSolver.evalElemDisp === "function");
          var userExtSegs = parseInt(_H.D.dispCurveSegs, 10) || 0;
          var capDoneX = {};

          function extDispScalarMm(dv) {
            if (!dv) { return NaN; }
            var v = _H.D.dispVar === "ux" ? dv[0] : _H.D.dispVar === "uy" ? dv[1] : _H.D.dispVar === "uz" ? dv[2] : Math.hypot(dv[0], dv[1], dv[2]);
            return v * 1000;
          }

          function emitSweptMember(m, Plist, Vlist, AU0, BU0, needStartCap, needEndCap, tRange, subSeamEnd) {
            if (!m || !Plist || Plist.length < 2) { return; }
            if (typeof visMember3 === "function") { try { if (visMember3(m) === 0) { return; } } catch (eV) {} }
            var ax0 = axes3(AU0[0], AU0[1], AU0[2], BU0[0], BU0[1], BU0[2]);
            if (!ax0 || !ax0.L || ax0.L < 1e-9) { return; }
            var sec = (typeof _H.memSec !== "undefined") ? _H.memSec[m.id] : null;
            if (!sec) { sec = (m.type === "col") ? { type: "rect", b: 0.4, h: 0.4 } : { type: "rect", b: 0.25, h: 0.5 }; }
            var out = secOutline(sec, m.type);
            if (!out || out.length < 3) { return; }
            var inOut = secInnerOutline(sec, m.type);

            var nPts = Plist.length;
            // 1) 计算每个站点的平滑切线 T[k]（中心差分）
            var Tlist = [];
            for (var k = 0; k < nPts; k++) {
              var pPrev = Plist[Math.max(0, k - 1)], pNext = Plist[Math.min(nPts - 1, k + 1)];
              var d = vSub(pNext, pPrev);
              var dl = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
              Tlist.push(dl > 1e-9 ? [d[0] / dl, d[1] / dl, d[2] / dl] : ax0.x);
            }
            // 2) Bishop 平行输运架（最小旋转架），保证相邻段共享同一断面顶点，无缝贴合且不斜切畸变
            var Ylist = [], Zlist = [];
            var yCur = ax0.y;
            for (var k2 = 0; k2 < nPts; k2++) {
              var tk = Tlist[k2];
              var projY = vDot(yCur, tk);
              var yOrth = [yCur[0] - projY * tk[0], yCur[1] - projY * tk[1], yCur[2] - projY * tk[2]];
              var yl = Math.sqrt(yOrth[0] * yOrth[0] + yOrth[1] * yOrth[1] + yOrth[2] * yOrth[2]);
              if (yl < 1e-6) {
                var zFallback = ax0.z;
                var pz = vDot(zFallback, tk);
                var zO = vNorm([zFallback[0] - pz * tk[0], zFallback[1] - pz * tk[1], zFallback[2] - pz * tk[2]]);
                yOrth = vNorm(vCross(zO, tk));
              } else {
                yOrth = [yOrth[0] / yl, yOrth[1] / yl, yOrth[2] / yl];
              }
              var zOrth = vNorm(vCross(tk, yOrth));
              Ylist.push(yOrth);
              Zlist.push(zOrth);
              yCur = yOrth;
            }
            // 3) 构建所有断面外环（及空心管件内腔环）顶点（原生支持变截面 hEnd/bEnd 按子单元区间 tRange=[t0,t1] 自动线性插值，避免锯齿且不污染截面库）
            var isTapExt = (sec.type === "I" || sec.type === "rect" || sec.type === "box") &&
              ((isFinite(Number(sec.hEnd)) && Number(sec.hEnd) > 1e-6 && Math.abs(Number(sec.hEnd) - Number(sec.h)) > 1e-4) ||
               (isFinite(Number(sec.bEnd)) && Number(sec.bEnd) > 1e-6 && Math.abs(Number(sec.bEnd) - Number(sec.b)) > 1e-4));
            var t0Tap = (tRange && isFinite(tRange[0])) ? _H.clamp(tRange[0], 0, 1) : 0;
            var t1Tap = (tRange && isFinite(tRange[1])) ? _H.clamp(tRange[1], 0, 1) : 1;
            var rings = [], inRings = inOut ? [] : null;
            for (var kr = 0; kr < nPts; kr++) {
              var Pk = Plist[kr], Yk = Ylist[kr], Zk = Zlist[kr], ring = [], inRing = inOut ? [] : null;
              var outK = out, inOutK = inOut;
              if (isTapExt) {
                var fracTap = nPts > 1 ? (kr / (nPts - 1)) : 0;
                var tkTap = t0Tap + (t1Tap - t0Tap) * fracTap;
                var secK = Object.assign({}, sec);
                delete secK.hEnd;
                delete secK.bEnd;
                if (isFinite(Number(sec.hEnd)) && Number(sec.hEnd) > 1e-6) { secK.h = Number(sec.h) + (Number(sec.hEnd) - Number(sec.h)) * tkTap; }
                if (isFinite(Number(sec.bEnd)) && Number(sec.bEnd) > 1e-6) { secK.b = Number(sec.b) + (Number(sec.bEnd) - Number(sec.b)) * tkTap; }
                outK = secOutline(secK, m.type);
                inOutK = secInnerOutline(secK, m.type);
              }
              for (var oi = 0; oi < outK.length; oi++) {
                var yy = outK[oi][0], zz = outK[oi][1];
                ring.push([Pk[0] + Yk[0] * yy + Zk[0] * zz, Pk[1] + Yk[1] * yy + Zk[1] * zz, Pk[2] + Yk[2] * yy + Zk[2] * zz]);
                if (inOutK) {
                  var iyy = inOutK[oi][0], izz = inOutK[oi][1];
                  inRing.push([Pk[0] + Yk[0] * iyy + Zk[0] * izz, Pk[1] + Yk[1] * iyy + Zk[1] * izz, Pk[2] + Yk[2] * iyy + Zk[2] * izz]);
                }
              }
              rings.push(ring);
              if (inRings) { inRings.push(inRing); }
            }

            var sel = !!(typeof _H.selMembers !== "undefined" && _H.selMembers[m.id]);
            var isHlM = !!(chk3 && chk3.active && chk3.hasHl && chk3.hlM[m.id]);
            var isIsoDimM = !!(chk3 && chk3.active && chk3.isolate && chk3.hasHl && !isHlM);
            var chkColM = null;
            if (chk3 && chk3.active) {
              if (chk3.colMap && chk3.colMap.member[m.id]) {
                chkColM = chk3.colMap.member[m.id];
              } else if (chk3.viz === "issues") {
                chkColM = isHlM ? chk3.hlCol : (chk3.issueMemCol[m.id] || null);
              } else if (chk3.viz === "conn") {
                chkColM = isHlM ? chk3.hlCol : (chk3.eccMem[m.id] ? "#a78bfa" : null);
              } else if (isHlM && chk3.hlCol) {
                chkColM = chk3.hlCol;
              }
            }
            if (!chkColM && pColorPersist3 && pColMap3.member && pColMap3.member[m.id]) {
              chkColM = pColMap3.member[m.id];
            }
            var spInfoX = specialMode3 ? specialMemInfo3(m.id) : null;
            var spGhostM = !!(specialMode3 && !spInfoX && !sel);
            var l4GhostM = !!(l4Dim3 && !isL4ModMem3(m.id) && !sel);
            var l4FillM = null;
            if (l4Dim3 && !l4GhostM && !sel && _H.yjkCompileMap && _H.yjkCompileMap.members && _H.yjkCompileMap.members[m.id]) {
              var ciM4 = _H.yjkCompileMap.members[m.id];
              if (l4Scope3 === "load") { l4FillM = "#10b981"; }
              else if (ciM4.l3Override && ciM4.l3Override.hasModelOverride) { l4FillM = "#f59e0b"; }
              else if (ciM4.source === "space") { l4FillM = "#0ea5e9"; }
            }
            var ghostBaseCol = _H.D.light ? "#cbd5e1" : "#475569";
            var fallbackCol = (isIsoDimM || l4GhostM || spGhostM)
              ? ghostBaseCol
              : (l4FillM || (spInfoX ? spInfoX.color : null) || chkColM || (typeof skelCol3 === "function" && skelCol3(true, m)) || _H.TH().modelMem);
            var useSelFill = !!(sel && !isIsoDimM && !l4GhostM && !spGhostM && !isHlM && !chkColM);
            var isDispCloud = !!(_H.D.view === "disp" && !pColorPersist3 && hasAna3 && typeof cloudColor === "function" && Vlist && Vlist.length === nPts);
            var edgeCol = (isIsoDimM || l4GhostM || spGhostM)
              ? "rgba(100,116,139,0.22)"
              : (isHlM ? (_H.D.light ? "#0f172a" : "#ffffff") : (sel ? "#ff9f43" : "rgba(46,52,72,0.48)"));
            var edgeW = (isHlM || sel) && !isIsoDimM && !l4GhostM && !spGhostM ? (isMain ? 1.45 : 0.95) : (isMain ? 0.65 : 0.45);
            var capStrokeW = (isHlM || sel) && !isIsoDimM && !l4GhostM && !spGhostM ? (isMain ? 1.5 : 1.0) : (isMain ? 0.8 : 0.6);
            var memAlpha = ((spaceLock3 && !isSpaceMem3(m.id)) ? SPACE_DIM_MEM : 1) * (isIsoDimM ? 0.16 : 1) * ((l4GhostM || spGhostM) ? L4_DIM_MEM : 1);

            function pushSolidFace(pts, nOut, colA, colB, pGradA, pGradB, capStroke, longEdges, subSeamEdges) {
              var n = vNorm(nOut);
              var hasGrad = (!useSelFill && userExtSegs <= 0 && colB && colB !== colA && pGradA && pGradB);
              rawFaces.push({
                t: 0,
                pts: pts,
                nx: n[0], ny: n[1], nz: n[2],
                colA: useSelFill ? "#f5d08a" : colA,
                colB: hasGrad ? colB : null,
                pGradA: hasGrad ? pGradA : null,
                pGradB: hasGrad ? pGradB : null,
                stroke: capStroke || null,
                strokeW: capStroke ? capStrokeW : null,
                longEdges: longEdges || null,
                subSeamEdges: subSeamEdges || null,
                edgeCol: edgeCol,
                edgeW: edgeW,
                seamSeal: !capStroke,
                alpha: memAlpha,
                prio: isHlM ? 3 : ((chk3 && chk3.active && chk3.viz === "issues" && chk3.issueMemCol[m.id]) ? 2 : (isIsoDimM ? -1 : 0))
              });
            }

            var ck = m.id;
            if (needStartCap && !capDoneX[ck + ":s"]) {
              var cS = (isDispCloud && isFinite(Vlist[0])) ? cloudColor(Vlist[0]) : fallbackCol;
              var nS = [-Tlist[0][0], -Tlist[0][1], -Tlist[0][2]];
              if (inRings) {
                // 空心管端面：按环形壁厚片绘制（露出中空内腔）
                var rOutS = rings[0], rInS = inRings[0], nSegS = out.length;
                for (var cs = 0; cs < nSegS; cs++) {
                  var cs2 = (cs + 1) % nSegS;
                  pushSolidFace([rOutS[cs2], rOutS[cs], rInS[cs], rInS[cs2]], nS, cS, null, null, null, null, [[rOutS[cs], rOutS[cs2]], [rInS[cs], rInS[cs2]]]);
                }
              } else {
                pushSolidFace(rings[0].slice().reverse(), nS, cS, null, null, null, edgeCol, null);
              }
              capDoneX[ck + ":s"] = true;
            }
            if (needEndCap && !capDoneX[ck + ":e"]) {
              var cE = (isDispCloud && isFinite(Vlist[nPts - 1])) ? cloudColor(Vlist[nPts - 1]) : fallbackCol;
              var nE = Tlist[nPts - 1];
              if (inRings) {
                var rOutE = rings[nPts - 1], rInE = inRings[nPts - 1], nSegE = out.length;
                for (var ce = 0; ce < nSegE; ce++) {
                  var ce2 = (ce + 1) % nSegE;
                  pushSolidFace([rOutE[ce], rOutE[ce2], rInE[ce2], rInE[ce]], nE, cE, null, null, null, null, [[rOutE[ce], rOutE[ce2]], [rInE[ce], rInE[ce2]]]);
                }
              } else {
                pushSolidFace(rings[nPts - 1].slice(), nE, cE, null, null, null, edgeCol, null);
              }
              capDoneX[ck + ":e"] = true;
            }

            for (var ks = 0; ks < nPts - 1; ks++) {
              var Ac = rings[ks], Bc = rings[ks + 1];
              var Ai = inRings ? inRings[ks] : null, Bi = inRings ? inRings[ks + 1] : null;
              var pA = Plist[ks], pB = Plist[ks + 1];
              var colA = fallbackCol, colB = null;
              if (isDispCloud && isFinite(Vlist[ks]) && isFinite(Vlist[ks + 1])) {
                colA = cloudColor(Vlist[ks]);
                colB = cloudColor(Vlist[ks + 1]);
                if (userExtSegs > 0) {
                  colA = cloudColor((Vlist[ks] + Vlist[ks + 1]) * 0.5);
                  colB = colA;
                }
              }
              var inColA = inRings ? shadeAny(colA, 0.62) : null;
              var inColB = (inRings && colB) ? shadeAny(colB, 0.62) : null;
              for (var i = 0; i < out.length; i++) {
                var j = (i + 1) % out.length;
                var quad = [Ac[i], Bc[i], Bc[j], Ac[j]];
                var e1 = vSub(Bc[i], Ac[i]), e2 = vSub(Ac[j], Ac[i]);
                var nn = vCross(e1, e2);
                nn = [-nn[0], -nn[1], -nn[2]];
                // 侧面仅描纵向棱边；开启「细分显示」时在真实内部分割节点截面绘制环向细分隔线
                var seamEndSeg = (subSeamEnd && _H.D.showAreaMesh !== false && ks === nPts - 2) ? [[Bc[i], Bc[j]]] : null;
                pushSolidFace(quad, nn, colA, colB, pA, pB, null, [[Ac[i], Bc[i]], [Ac[j], Bc[j]]], seamEndSeg);
                // 空心管内壁面（法向朝管内，俯视/仰视开口时可见真实深色管腔内壁）
                if (Ai && Bi) {
                  var inQuad = [Ai[j], Bi[j], Bi[i], Ai[i]];
                  var nnIn = [-nn[0], -nn[1], -nn[2]];
                  pushSolidFace(inQuad, nnIn, inColA, inColB, pA, pB, null, [[Ai[i], Bi[i]]]);
                }
              }
            }
          }

          var sweptMemIds = {};
          try {
            if (typeof elems3 !== "undefined" && elems3 && elems3.length && hasAna3 && _H.ana && _H.ana.idx && typeof anaP3 === "function") {
              elems3.forEach(function (el) {
                var pm = el.member || ((typeof _H.memberById === "function") ? _H.memberById(el.key) : null);
                if (!pm) { return; }
                var vv = 2;
                try { vv = visMember3(pm); } catch (eVV) { vv = 2; }
                if (!vv || vv === 1) { return; }
                var An = anaP3(el.a, defAmpB), Bn = anaP3(el.b, defAmpB);
                var AUn = anaP3(el.a, 0), BUn = anaP3(el.b, 0);
                if (!An || !Bn || !AUn || !BUn) { return; }
                var ecX = elEcc3(el, pm);
                var AU = ecX.hasA ? [AUn[0] + ecX.eA[0], AUn[1] + ecX.eA[1], AUn[2] + ecX.eA[2]] : AUn;
                var BU = ecX.hasB ? [BUn[0] + ecX.eB[0], BUn[1] + ecX.eB[1], BUn[2] + ecX.eB[2]] : BUn;
                var A = An, B = Bn;
                if (ecX.hasA) {
                  if (hasAnalyticExt && Math.abs(defAmpB) > 1e-12) {
                    var dvAX = FrameSolver.evalElemDisp(_H.ana, el, 0);
                    A = [AU[0] + dvAX[0] * defAmpB, AU[1] + dvAX[1] * defAmpB, AU[2] + dvAX[2] * defAmpB];
                  } else {
                    A = [An[0] + ecX.eA[0], An[1] + ecX.eA[1], An[2] + ecX.eA[2]];
                  }
                  addRigidArm3(pm.id + ":A", An, A, 1);
                }
                if (ecX.hasB) {
                  if (hasAnalyticExt && Math.abs(defAmpB) > 1e-12) {
                    var dvBX = FrameSolver.evalElemDisp(_H.ana, el, el.Lsub);
                    B = [BU[0] + dvBX[0] * defAmpB, BU[1] + dvBX[1] * defAmpB, BU[2] + dvBX[2] * defAmpB];
                  } else {
                    B = [Bn[0] + ecX.eB[0], Bn[1] + ecX.eB[1], Bn[2] + ecX.eB[2]];
                  }
                  addRigidArm3(pm.id + ":B", Bn, B, 1);
                }
                sweptMemIds[pm.id] = true;

                var mLenE = Math.max(pm.L || el.Lsub || 1, 1e-6);
                var wantSmooth = hasAnalyticExt && (_H.D.view === "disp" || Math.abs(defAmpB) > 1e-12);
                var nExt = 1;
                if (wantSmooth) {
                  if (userExtSegs > 0) {
                    nExt = _H.clamp(Math.round((el.Lsub / mLenE) * _H.clamp(userExtSegs, 1, 32)), 1, 32);
                  } else {
                    // 曲率自适应：比较跨中与直弦的屏幕偏移量，平直杆自动少分段、弯曲杆自动加密到 10~16 段
                    var maxAuto = isMain ? 14 : 6;
                    var minAuto = (_H.D.view === "disp") ? (isMain ? 8 : 4) : 1;
                    var dvMid = FrameSolver.evalElemDisp(_H.ana, el, el.Lsub * 0.5);
                    var midU = [(AU[0] + BU[0]) * 0.5, (AU[1] + BU[1]) * 0.5, (AU[2] + BU[2]) * 0.5];
                    var midDef = [midU[0] + dvMid[0] * defAmpB, midU[1] + dvMid[1] * defAmpB, midU[2] + dvMid[2] * defAmpB];
                    var midCh = [(A[0] + B[0]) * 0.5, (A[1] + B[1]) * 0.5, (A[2] + B[2]) * 0.5];
                    var sMidD = scr3(midDef), sMidC = scr3(midCh);
                    var sagPx = Math.hypot(sMidD[0] - sMidC[0], sMidD[1] - sMidC[1]);
                    var adaptiveTarget = sagPx > 12 ? maxAuto : (sagPx > 3 ? Math.round((minAuto + maxAuto) * 0.5) : minAuto);
                    nExt = _H.clamp(Math.round((el.Lsub / mLenE) * adaptiveTarget), 1, maxAuto);
                  }
                }

                var Plist = [A], Vlist = [];
                if (_H.D.view === "disp") {
                  var v0 = hasAnalyticExt ? extDispScalarMm(FrameSolver.evalElemDisp(_H.ana, el, 0)) : ((_H.DCV && isFinite(_H.DCV[el.a])) ? _H.DCV[el.a] : NaN);
                  Vlist.push(v0);
                }
                for (var ke = 1; ke <= nExt; ke++) {
                  var xiE = ke / nExt;
                  var uCur = [AU[0] + (BU[0] - AU[0]) * xiE, AU[1] + (BU[1] - AU[1]) * xiE, AU[2] + (BU[2] - AU[2]) * xiE];
                  var pCur = B, dvE = null;
                  if (ke < nExt && hasAnalyticExt) {
                    dvE = FrameSolver.evalElemDisp(_H.ana, el, el.Lsub * xiE);
                    pCur = [uCur[0] + dvE[0] * defAmpB, uCur[1] + dvE[1] * defAmpB, uCur[2] + dvE[2] * defAmpB];
                  } else if (ke < nExt) {
                    pCur = [A[0] + (B[0] - A[0]) * xiE, A[1] + (B[1] - A[1]) * xiE, A[2] + (B[2] - A[2]) * xiE];
                  }
                  Plist.push(pCur);
                  if (_H.D.view === "disp") {
                    var vk;
                    if (hasAnalyticExt) {
                      vk = extDispScalarMm(dvE || FrameSolver.evalElemDisp(_H.ana, el, el.Lsub * xiE));
                    } else {
                      var va0 = (_H.DCV && isFinite(_H.DCV[el.a])) ? _H.DCV[el.a] : NaN;
                      var vb0 = (_H.DCV && isFinite(_H.DCV[el.b])) ? _H.DCV[el.b] : NaN;
                      vk = (isFinite(va0) && isFinite(vb0)) ? (va0 + (vb0 - va0) * xiE) : NaN;
                    }
                    Vlist.push(vk);
                  }
                }
                var sAi = _H.ana.idx[pm.a], eAi = _H.ana.idx[pm.b];
                var needS = (el.a === sAi || el.b === sAi);
                var needE = (el.a === eAi || el.b === eAi);
                if (_H.D.showAreaShrink) {
                  Plist = Plist.map(function (pt) { return shrinkMemPt3(pt, pm.id); });
                }
                var t0E = 0, t1E = 1;
                if (mLenE > 1e-6 && el.xa != null && el.Lsub != null && isFinite(Number(el.xa)) && isFinite(Number(el.Lsub))) {
                  t0E = _H.clamp(Number(el.xa) / mLenE, 0, 1);
                  t1E = _H.clamp((Number(el.xa) + Number(el.Lsub)) / mLenE, 0, 1);
                }
                emitSweptMember(pm, Plist, Vlist, AU, BU, needS, needE, [t0E, t1E], (!needE && !isModelAi3[el.b]));
              });
            }
          } catch (eSX) {}
          (_H.model.members || []).forEach(function (m) {
            if (sweptMemIds[m.id]) { return; }
            var vvM = 2;
            try { vvM = visMember3(m); } catch (eVM) { vvM = 2; }
            if (!vvM || (isSlice3 && vvM === 1)) { return; }
            var A0n = p3OfNode(m.a), B0n = p3OfNode(m.b);
            if (!A0n || !B0n) { return; }
            var ecM0 = memEccOf3(m);
            var A0 = ecM0.hasA ? [A0n[0] + ecM0.eA[0], A0n[1] + ecM0.eA[1], A0n[2] + ecM0.eA[2]] : A0n;
            var B0 = ecM0.hasB ? [B0n[0] + ecM0.eB[0], B0n[1] + ecM0.eB[1], B0n[2] + ecM0.eB[2]] : B0n;
            if (ecM0.hasA) { addRigidArm3(m.id + ":A", A0n, A0, 1); }
            if (ecM0.hasB) { addRigidArm3(m.id + ":B", B0n, B0, 1); }
            emitSweptMember(m, [shrinkMemPt3(A0, m.id), shrinkMemPt3(B0, m.id)], null, A0, B0, true, true);
          });
          // 面厚度实体：已求解面严格按真实 ana.areaElems 子单元拉伸，未求解/跳过面按真实母单元整片拉伸（不造假网格）
          function pushShell(pts, nOut, baseCol, alpha, strokeCol, strokeW) {
            var nn2 = vNorm(nOut);
            var st = strokeCol !== undefined ? strokeCol : ((_H.D.showAreaMesh !== false) ? "rgba(46,52,72,0.55)" : null);
            rawFaces.push({
              t: 1,
              pts: pts,
              nx: nn2[0], ny: nn2[1], nz: nn2[2],
              baseCol: baseCol,
              stroke: st,
              strokeW: strokeW || null,
              seamSeal: !st,
              alpha: alpha != null ? alpha : 1,
              prio: 0
            });
          }
          function cellBaseX(vals, sObj, etype, aid) {
            try {
              if (pColorPersist3 && aid != null && pColMap3.area && pColMap3.area[aid] && (_H.D.view === "model" || _H.D.view === "disp" || (_H.D.view === "force" && !_H.D.showAreaCloud))) {
                return pColMap3.area[aid];
              }
              if (_H.D.view === "disp" && vals && vals.length && typeof cloudColor === "function") {
                var s = 0, c = 0, ii;
                for (ii = 0; ii < vals.length; ii++) { if (isFinite(vals[ii])) { s += vals[ii]; c++; } }
                if (c) { var cc = cloudColor(s / c); if (cc) { return cc; } }
              } else if (_H.D.view === "force" && _H.D.showAreaCloud && sObj && typeof cloudColor === "function" && typeof _H.areaStressPick === "function") {
                var cc2 = cloudColor(_H.areaStressPick(sObj, _H.D.cloudVar)); if (cc2) { return cc2; } }
              else if (_H.D.view === "design") {
                if (aid != null && _H.designRes && _H.designRes.areas && _H.designRes.areas[aid] && window.FrameRebarPlan) {
                  var _arX = _H.designRes.areas[aid];
                  var _etaX = (_arX.planInfo && isFinite(_arX.planInfo.maxEta)) ? _arX.planInfo.maxEta : (_arX.ok ? 0.5 : 1.2);
                  return FrameRebarPlan.etaColor(_etaX, _arX.ok, !!_H.D.light);
                }
                return "rgba(150,170,200,0.9)";
              }
              else if (_H.D.view === "model") {
                if (chk3 && chk3.active && aid != null) {
                  var isHlA0 = !!(chk3.hasHl && chk3.hlA[aid]);
                  if (chk3.isolate && chk3.hasHl && !isHlA0) { return _H.D.light ? "#cbd5e1" : "#475569"; }
                  if (chk3.colMap && chk3.colMap.area[aid]) { return chk3.colMap.area[aid]; }
                  if (chk3.viz === "issues") {
                    if (isHlA0 && chk3.hlCol) { return chk3.hlCol; }
                    if (chk3.issueAreaCol[aid]) { return chk3.issueAreaCol[aid]; }
                  } else if (isHlA0 && chk3.hlCol) {
                    return chk3.hlCol;
                  }
                }
                if (slabLoadCol3 && aid != null && slabLoadCol3["area:" + aid]) {
                  return slabLoadCol3["area:" + aid];
                }
                if (pColMap3 && aid != null && pColMap3.area && pColMap3.area[aid]) {
                  return pColMap3.area[aid];
                }
                return _H.modelAreaFillOf(etype);
              }
            } catch (eCB) {}
            return etype === "shell" ? _H.TH().modelShell : "rgba(226,90,70,0.92)";
          }
          // 导荷板专用：不进行 3D 厚度拉伸，以零厚度双面浅色半透明面片参与深度排序（与 YJK / 自由模式一致）
          function pushFlatSlabFaceX(pts3, aid, isSpace, fillOverride, extraOpts) {
            if (!pts3 || pts3.length < 3) { return; }
            extraOpts = extraOpts || {};
            var P = (_H.D.showAreaShrink && aid != null)
              ? pts3.map(function (pt) { return shrinkAreaPt3(pt, aid); })
              : pts3;
            var isHlA = !!(extraOpts.isHl || (chk3 && chk3.active && chk3.hasHl && aid != null && chk3.hlA[aid]));
            var isIsoDimA = !!(chk3 && chk3.active && chk3.isolate && chk3.hasHl && !isHlA);
            var selA = !!(extraOpts.isSel || (aid != null && typeof _H.selAreas !== "undefined" && _H.selAreas[aid]));
            var isL3S = !!(extraOpts.isL3 && showLayerDiff3);
            var l4GhostS = !!((l4Dim3 && !isL3S && !selA) || (specialMode3 && !selA));
            var dimSp = ((spaceLock3 && !isSpace) ? SPACE_DIM_AREA : 1) * (isIsoDimA ? 0.25 : 1) * (l4GhostS ? L4_DIM_AREA : 1);
            var l3FillCol = l4Scope3 === "load"
              ? (_H.D.light ? "rgba(16,185,129,0.36)" : "rgba(52,211,153,0.36)")
              : (_H.D.light ? "rgba(245,158,11,0.36)" : "rgba(251,191,36,0.36)");
            var useFill = isL3S ? l3FillCol : ((l4GhostS || isIsoDimA) ? L4_GHOST_COL : (fillOverride || _H.TH().modelSlab));
            var useAlpha = isL3S ? dimSp : (l4GhostS ? dimSp : (fillOverride ? (0.36 * dimSp) : dimSp));
            var useStroke = isHlA
              ? (_H.D.light ? "#0f172a" : "#ffffff")
              : (selA ? "#ff9f43" : (isL3S ? (l4Scope3 === "load" ? "#10b981" : "#f59e0b") : _H.TH().modelSlabEdge));
            rawFaces.push({
              t: 2,
              pts: P, prio: -1,
              fill: useFill,
              stroke: useStroke,
              strokeW: (isHlA || selA || isL3S) ? (isMain ? 1.8 : 1.2) : 0.85,
              seamSeal: false,
              alpha: useAlpha
            });
          }
          function pushCellX(P, V, sObj, aid, etype) {
            if (etype === "slab") { return; }
            if (!P || P.length < 3) { return; }
            if (_H.D.showAreaShrink && aid != null) {
              P = P.map(function (pt) { return shrinkAreaPt3(pt, aid); });
            }
            var n = [0, 0, 0], k2;
            for (k2 = 0; k2 < P.length; k2++) {
              var p0 = P[k2], p1 = P[(k2 + 1) % P.length];
              n[0] += (p0[1] - p1[1]) * (p0[2] + p1[2]);
              n[1] += (p0[2] - p1[2]) * (p0[0] + p1[0]);
              n[2] += (p0[0] - p1[0]) * (p0[1] + p1[1]);
            }
            if (vLen(n) < 1e-12) { return; }
            n = vNorm(n);
            var secA = (typeof _H.areaSecOf === "function") ? _H.areaSecOf(aid) : null;
            var t = (secA && isFinite(secA.t) && secA.t > 1e-6) ? secA.t : 0.2;
            t = Math.min(Math.max(t, 0.02), 2);
            var Top = P.map(function (p) { return [p[0] + n[0] * t / 2, p[1] + n[1] * t / 2, p[2] + n[2] * t / 2]; });
            var Bot = P.map(function (p) { return [p[0] - n[0] * t / 2, p[1] - n[1] * t / 2, p[2] - n[2] * t / 2]; });
            var base = cellBaseX(V, sObj, etype, aid);
            var isHlA = !!(chk3 && chk3.active && chk3.hasHl && aid != null && chk3.hlA[aid]);
            var isIsoDimA = !!(chk3 && chk3.active && chk3.isolate && chk3.hasHl && !isHlA);
            var selA = !!(aid != null && typeof _H.selAreas !== "undefined" && _H.selAreas[aid]);
            var l4GhostA = !!((l4Dim3 && aid != null && !isL4ModArea3(aid) && !selA) || (specialMode3 && !selA));
            if (l4GhostA) { base = L4_GHOST_COL; }
            else if (l4Dim3 && aid != null && isL4ModArea3(aid) && !selA) {
              var ciA4 = _H.yjkCompileMap && _H.yjkCompileMap.areas && _H.yjkCompileMap.areas[aid];
              base = (l4Scope3 === "load") ? "#10b981" : ((ciA4 && ciA4.source === "space") ? "#0ea5e9" : "#f59e0b");
            }
            var shAlpha = ((spaceLock3 && !isSpaceArea3(aid)) ? SPACE_DIM_AREA : 1) * (isIsoDimA ? 0.14 : 1) * (l4GhostA ? L4_DIM_AREA : 1);
            var shStroke = (isIsoDimA || l4GhostA)
              ? ((_H.D.showAreaMesh !== false) ? "rgba(100,116,139,0.22)" : null)
              : (isHlA
                  ? (_H.D.light ? "#0f172a" : "#ffffff")
                  : (selA ? "#ff9f43" : ((_H.D.showAreaMesh !== false) ? "rgba(46,52,72,0.55)" : null)));
            var shStrokeW = (isHlA || selA) && !isIsoDimA ? (isMain ? 1.3 : 0.9) : null;
            pushShell(Top.slice(), n, base, shAlpha, shStroke, shStrokeW);
            pushShell(Bot.slice().reverse(), [-n[0], -n[1], -n[2]], base, shAlpha, shStroke, shStrokeW);
            for (var e = 0; e < P.length; e++) {
              var f2 = (e + 1) % P.length;
              var quad2 = [Top[e], Top[f2], Bot[f2], Bot[e]];
              var se = vSub(Top[f2], Top[e]), ve = vSub(Bot[e], Top[e]);
              var nn3 = vCross(se, ve);
              if (vLen(nn3) < 1e-12) { continue; }
              pushShell(quad2, nn3, base, shAlpha, shStroke, shStrokeW);
            }
          }
          try {
            var coveredX = {};
            // 根治性合并优化：无逐单元云图且未变形时，剪力墙/壳板按母单元整片拉伸为单个 6 面体
            // （彻底消除子单元内部共面穿插黑缝，并使高层框剪拉伸面片数骤降 10~25 倍）；
            // 开启细分网格显示时，内部子单元网格线单独作为 LINES 叠加在表面。
            var mergeUniformShells3 = !!(
              (!defAmpB || Math.abs(defAmpB) < 1e-12) &&
              (_H.D.view === "model" || (_H.D.view === "force" && !_H.D.showAreaCloud))
            );
            // 参与计算的面（平面单元 & 弹性壳）：按真实厚度拉伸（导荷板不参与有限元刚度，也不会出现在 areaElems 中）
            ((_H.ana && _H.ana.areaElems) || []).forEach(function (ae) {
              if (ae.etype === "slab") { return; }
              if (typeof hiddenAid3 !== "undefined" && hiddenAid3[ae.aid]) { return; }
              if (mergeUniformShells3) {
                if (_H.D.showAreaMesh !== false && ae.g && ae.g.length >= 3) {
                  var mPts = [];
                  for (var mk = 0; mk < ae.g.length; mk++) {
                    var mp = anaP3(ae.g[mk], 0);
                    if (mp) { mPts.push(_H.D.showAreaShrink ? shrinkAreaPt3(mp, ae.aid) : mp); }
                  }
                  if (mPts.length >= 3) {
                    var mLineCol = (l4Dim3 && !isL4ModArea3(ae.aid)) ? "rgba(100,116,139,0.20)" : "rgba(46,52,72,0.42)";
                    var mLineAlpha = ((spaceLock3 && !isSpaceArea3(ae.aid)) ? SPACE_DIM_AREA : 1) * ((l4Dim3 && !isL4ModArea3(ae.aid)) ? L4_DIM_AREA : 1);
                    for (var me = 0; me < mPts.length; me++) {
                      extraMeshLines.push({ p0: mPts[me], p1: mPts[(me + 1) % mPts.length], color: mLineCol, alpha: mLineAlpha });
                    }
                  }
                }
                return;
              }
              coveredX[ae.aid] = true;
              var P = [], V = [], ok = true, k;
              for (k = 0; k < (ae.g || []).length; k++) {
                var pp = anaP3(ae.g[k], defAmpB); if (!pp) { ok = false; break; }
                P.push(pp);
                V.push(((typeof _H.DCV !== "undefined") && _H.DCV && isFinite(_H.DCV[ae.g[k]])) ? _H.DCV[ae.g[k]] : null);
              }
              if (ok && P.length >= 3) { pushCellX(P, V, ae.s || null, ae.aid, ae.etype); }
            });
            // 未进入 ana.areaElems 的面：导荷板（slab）不拉伸、以浅色半透明涂色加入 faces；
            // 未划分/跳过的平面与壳面严禁构造虚假显示网格，直接按真实母单元整片厚度拉伸
            (_H.model.areas || []).forEach(function (a) {
              if (coveredX[a.id]) { return; }
              if (typeof hiddenAid3 !== "undefined" && hiddenAid3[a.id]) { return; }
              var cn = (a.nodes || []).length;
              if (cn < 3) { return; }
              var cd = [], cv = [], ok = true, ni;
              for (ni = 0; ni < cn; ni++) {
                var qp = p3OfNode(a.nodes[ni]);
                if (!qp) { ok = false; break; }
                cd.push(qp);
                var _gi = (_H.ana && _H.ana.idx) ? _H.ana.idx[a.nodes[ni]] : undefined;
                cv.push((_gi !== undefined && (typeof _H.DCV !== "undefined") && _H.DCV && isFinite(_H.DCV[_gi])) ? _H.DCV[_gi] : null);
              }
              if (!ok) { return; }
              if (a.etype === "slab") {
                var slabFillX = null;
                if (_H.D.view === "design" && !pColorPersist3 && _H.designRes && _H.designRes.areas && _H.designRes.areas[a.id] && window.FrameRebarPlan) {
                  var _arSX = _H.designRes.areas[a.id];
                  var _etaSX = (_arSX.planInfo && isFinite(_arSX.planInfo.maxEta)) ? _arSX.planInfo.maxEta : (_arSX.ok ? 0.5 : 1.2);
                  slabFillX = FrameRebarPlan.etaColor(_etaSX, _arSX.ok, !!_H.D.light);
                } else if (slabLoadCol3 && slabLoadCol3["area:" + a.id]) {
                  slabFillX = slabLoadCol3["area:" + a.id];
                } else if (pColMap3 && pColMap3.area && pColMap3.area[a.id]) {
                  slabFillX = pColMap3.area[a.id];
                }
                pushFlatSlabFaceX(cd, a.id, isSpaceArea3(a.id), slabFillX);
                return;
              }
              pushCellX(cd, cv, null, a.id, a.etype);
            });
            // YJK 模式全楼 3D 导荷楼板（非 femShell）：不拉伸，统一以浅色半透明涂色参与 3D 深度排序
            if (yjkSlabs3 && yjkSlabs3.length) {
              var yjkSlabFillX = (_pColorMode3 === "role") ? "#2dd4bf" : null;
              yjkSlabs3.forEach(function (ys) {
                var slFillX = (slabLoadCol3 && slabLoadCol3["yjk:" + ys.storyId + ":" + ys.slabId]) || yjkSlabFillX;
                var ysHlX = !!(chk3 && chk3.active && chk3.hasHl && chk3.hlYjkTargets && typeof _H.matchYjkSlabTargets === "function" && _H.matchYjkSlabTargets(ys, chk3.hlYjkTargets));
                if (ysHlX && chk3.hlCol) { slFillX = chk3.hlCol; }
                pushFlatSlabFaceX(ys.pts3, null, false, slFillX, {
                  isSel: ys.isSel,
                  isHl: ysHlX,
                  isL3: isL4ModSlab3(ys)
                });
              });
            }
            // 支座与未选中节点圆点同步并入 3D 画家算法深度队列：使后方柱底支座与节点被前方梁/柱/板真实遮挡，彻底消除“支座浮挂在前方梁下”的视觉错觉
            var supListX = (_H.model && _H.model.nodes && _H.model.nodes.length) ? _H.model.nodes : ((hasAna3 && _H.ana.nodes) ? _H.ana.nodes : []);
            var supWdtX = _H.clamp(Math.max(4.2, cw * 0.0072) * gScale * _H.symScale("support"), 3, 28);
            supListX.forEach(function (n) {
              var bc = n.bc || {};
              if (!(bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz)) { return; }
              if ((isSlice3 || isoStoryRange3) && !nodeVis3(n.x, n.y, _H.nz(n))) { return; }
              var p3s = p3OfNode(n.id);
              var ii = id2i[n.id];
              if (!p3s || ii === undefined) { return; }
              rawFaces.push({
                t: 3,
                p3: p3s,
                prio: 1,
                bc: bc, wdt: supWdtX,
                hl: !!_H.selNodes[n.id],
                alpha: ((spaceLock3 && !isSpaceNode3(n.id)) ? SPACE_DIM_MEM : 1) * ((l4Dim3 && !isL4ModNode3(n.id)) ? L4_DIM_NODE : 1) * (specialMode3 ? L4_DIM_NODE : 1)
              });
            });
            supportsDepthSorted3 = true;
            var ndROnX = _H.clamp(3 * dotK3, 1.8, 7.5);
            var ndROffX = _H.clamp(2 * dotK3, 1.2, 5.5);
            if (_H.D.showNodes !== false) {
              (_H.model.nodes || []).forEach(function (n) {
                var on = nodeVis3(n.x, n.y, _H.nz(n));
                if (!on && (isSlice3 || isoStoryRange3)) { return; }
                if (_H.selNodes[n.id]) { return; }
                var p3n = p3OfNode(n.id);
                if (!p3n) { return; }
                rawFaces.push({
                  t: 4,
                  p3: p3n,
                  prio: 2,
                  r: on ? ndROnX : ndROffX,
                  on: on,
                  alpha: ((spaceLock3 && !isSpaceNode3(n.id)) ? SPACE_DIM_NODE : 1) * ((l4Dim3 && !isL4ModNode3(n.id)) ? L4_DIM_NODE : 1) * (specialMode3 ? L4_DIM_NODE : 1)
                });
              });
            }
            nodesDepthSorted3 = true;
            if (memberHinges3 && memberHinges3.length) {
              memberHinges3.forEach(function (hg) {
                rawFaces.push({
                  t: 5,
                  p3: hg.p3,
                  bias: hg.bias,
                  prio: 3,
                  r: hg.r,
                  alpha: hg.alpha
                });
              });
              hingesDepthSorted3 = true;
            }
            if (rigidArms3 && rigidArms3.length) {
              rigidArms3.forEach(function (ra) {
                var midR = [(ra.p0[0] + ra.p1[0]) * 0.5, (ra.p0[1] + ra.p1[1]) * 0.5, (ra.p0[2] + ra.p1[2]) * 0.5];
                rawFaces.push({
                  t: 6,
                  midR: midR,
                  prio: 2.5,
                  p0: ra.p0, p1: ra.p1,
                  alpha: ra.alpha
                });
              });
              rigidArmsDepthSorted3 = true;
            }
          } catch (eCX) {}
          } // --- END buildRawFaces3D ---

          // 优先使用 WebGL 硬件 Z-Buffer 渲染管线（像素级精确遮挡消隐，零 JS 排序，旋转/平移/缩放仅更新 uniform 矩阵）
          if (_glCanUse3 && window.FrameWebGL3D && typeof FrameWebGL3D.renderExtrude === "function") {
            var _glViewParam = {
              kindCode: _scKindCode,
              cw: cw, ch: ch,
              dpr: dpr,
              X0: _scX0, Y0: _scY0, bs: _scBs,
              cx: _scCx, cy: _scCy, cz: _scCz,
              cosY: _scCosY, sinY: _scSinY,
              cosP: _scCosP, sinP: _scSinP
            };
            var _mbR = (_scMb && _scMb.r) ? _scMb.r : (_H.modelBounds3().r || 10);
            var _glOpts = {
              supColFill: _H.TH().support || "#4f8ef7",
              supColStroke: _H.D.light ? "#1e293b" : "#e2e8f0",
              supWorldSize: _H.clamp(_mbR * 0.016 * gScale, 0.22, 0.85),
              nodeWorldR: _H.clamp(_mbR * 0.004 * gScale, 0.055, 0.22),
              hingeWorldR: _H.clamp(_mbR * 0.007 * gScale, 0.09, 0.30),
              rigidCol: _H.D.light ? "#7c3aed" : "#c084fc",
              subSeamCol: _H.D.light ? "rgba(180,83,9,0.72)" : "rgba(251,191,36,0.78)"
            };
            var _glDidBuild = false;
            var _glOk = FrameWebGL3D.renderExtrude(cvId, _glViewParam, _extL1Key, _H.TH().cvbg, lightDir, function () {
              _glDidBuild = true;
              buildRawFaces3D();
              _glOpts.extraLines = extraMeshLines;
              return rawFaces;
            }, _glOpts);
            if (_glOk) {
              _glExtrudeDrawn3 = true;
              supportsDepthSorted3 = true;
              nodesDepthSorted3 = true;
              hingesDepthSorted3 = true;
              rigidArmsDepthSorted3 = true;
              return;
            }
          }

          if (!_extL1Hit) {
            buildRawFaces3D();
          }

          if (!_extL2Hit) {
            faces = [];
            for (var ri = 0, rlen = rawFaces.length; ri < rlen; ri++) {
              var rf = rawFaces[ri];
              var rt = rf.t;
              if (rt === 0 || rt === 1) {
                if (rf.nx * vdX + rf.ny * vdY + rf.nz * vdZ <= 1e-6) { continue; }
                var ndl = rf.nx * ldX + rf.ny * ldY + rf.nz * ldZ;
                var lf = 0.62 + 0.48 * (ndl > 0 ? ndl : 0);
                var rpts = rf.pts, rplen = rpts.length, rd = 0;
                for (var rp = 0; rp < rplen; rp++) {
                  var rpt = rpts[rp];
                  rd += rpt[0] * vdX + rpt[1] * vdY + rpt[2] * vdZ;
                }
                rd /= rplen;
                if (rt === 0) {
                  var gObj = null;
                  if (rf.colB) {
                    gObj = { pA: rf.pGradA, pB: rf.pGradB, colA: _H.shadeFast(rf.colA, lf), colB: _H.shadeFast(rf.colB, lf) };
                  }
                  faces.push({
                    t: 0, pts: rpts, d: rd,
                    fill: _H.shadeFast(rf.colA, lf),
                    grad: gObj,
                    stroke: rf.stroke, strokeW: rf.strokeW,
                    longEdges: rf.longEdges, subSeamEdges: rf.subSeamEdges,
                    edgeCol: rf.edgeCol, edgeW: rf.edgeW,
                    seamSeal: rf.seamSeal, alpha: rf.alpha, prio: rf.prio
                  });
                } else {
                  faces.push({
                    t: 1, pts: rpts, d: rd,
                    fill: _H.shadeFast(rf.baseCol, lf),
                    stroke: rf.stroke, strokeW: rf.strokeW,
                    seamSeal: rf.seamSeal, alpha: rf.alpha, prio: 0
                  });
                }
              } else if (rt === 2) {
                var spts = rf.pts, splen = spts.length, sd = 0;
                for (var sp = 0; sp < splen; sp++) {
                  var spt = spts[sp];
                  sd += spt[0] * vdX + spt[1] * vdY + spt[2] * vdZ;
                }
                faces.push({
                  t: 2, pts: spts, d: sd / splen,
                  fill: rf.fill, stroke: rf.stroke, strokeW: rf.strokeW,
                  seamSeal: false, alpha: rf.alpha, prio: rf.prio
                });
              } else if (rt === 3 || rt === 4 || rt === 5) {
                var p3v = rf.p3;
                var dd0 = p3v[0] * vdX + p3v[1] * vdY + p3v[2] * vdZ + (rt === 5 ? rf.bias : 0);
                faces.push({
                  t: rt, p3: p3v, d: dd0, prio: rf.prio, alpha: rf.alpha,
                  bc: rf.bc, wdt: rf.wdt, hl: rf.hl, r: rf.r, on: rf.on
                });
              } else if (rt === 6) {
                var mr = rf.midR;
                faces.push({
                  t: 6, p0: rf.p0, p1: rf.p1,
                  d: mr[0] * vdX + mr[1] * vdY + mr[2] * vdZ + 0.5,
                  prio: rf.prio, alpha: rf.alpha
                });
              }
            }
            faces.sort(function (p, q) {
              var dd = p.d - q.d;
              return (dd > 1e-6 || dd < -1e-6) ? dd : ((p.prio || 0) - (q.prio || 0));
            });
            _H._extCacheByCv[cvId] = {
              l1Key: _extL1Key,
              viewKey: _extViewKey,
              rawFaces: rawFaces,
              extraMeshLines: extraMeshLines,
              sortedFaces: faces,
              hasSup: supportsDepthSorted3,
              hasNod: nodesDepthSorted3,
              hasHng: hingesDepthSorted3,
              hasRig: rigidArmsDepthSorted3
            };
          }

          // Canvas 2D 回退下绘制母墙合并后的内部细分网格线
          if (extraMeshLines && extraMeshLines.length && _H.D.showAreaMesh !== false) {
            ctx.save();
            ctx.strokeStyle = _H.D.light ? "rgba(46,52,72,0.42)" : "rgba(180,196,225,0.28)";
            ctx.lineWidth = isMain ? 0.8 : 0.6;
            ctx.beginPath();
            for (var xmi = 0; xmi < extraMeshLines.length; xmi++) {
              var xln = extraMeshLines[xmi];
              var xp0 = scr3(xln.p0), xp1 = scr3(xln.p1);
              ctx.moveTo(xp0[0], xp0[1]);
              ctx.lineTo(xp1[0], xp1[1]);
            }
            ctx.stroke();
            ctx.restore();
          }

          // 高速光栅绘制循环：零数组分配内联投影 + 状态追踪替代逐面片 ctx.save/restore + 拖拽自适应降载
          var curAlpha = 1;
          var fastDrag = !!_H._isInteracting3d;
          var supCol = _H.TH().support;
          var subSeamCol = _H.D.light ? "rgba(180,83,9,0.72)" : "rgba(251,191,36,0.78)";
          var defStrokeW = isMain ? 0.8 : 0.6;
          var defEdgeW = isMain ? 0.65 : 0.45;
          var defSubW = isMain ? 1.0 : 0.7;
          for (var fi = 0, flen = faces.length; fi < flen; fi++) {
            var f = faces[fi];
            var targAlpha = (f.alpha != null && f.alpha < 1) ? f.alpha : 1;
            if (targAlpha !== curAlpha) { ctx.globalAlpha = targAlpha; curAlpha = targAlpha; }
            var ftKind = f.t;
            if (ftKind === 3 || ftKind === 4 || ftKind === 5) {
              var fp = f.p3, fx, fy;
              if (_scKindCode === 0) {
                var fdx = fp[0] - _scCx, fdy = fp[1] - _scCy, fdz = fp[2] - _scCz;
                fx = _scX0 + (fdx * _scCosY + fdy * _scSinY) * _scBs;
                fy = _scY0 - (fdz * _scCosP + (-fdx * _scSinY + fdy * _scCosY) * _scSinP) * _scBs;
              } else if (_scKindCode === 1) {
                fx = _scX0 + fp[0] * _scBs; fy = _scY0 - fp[1] * _scBs;
              } else if (_scKindCode === 2) {
                fx = _scX0 + fp[0] * _scBs; fy = _scY0 - fp[2] * _scBs;
              } else {
                fx = _scX0 + fp[1] * _scBs; fy = _scY0 - fp[2] * _scBs;
              }
              if (ftKind === 3) {
                drawSupport(ctx, fx, fy, f.bc, f.wdt, f.hl);
              } else if (ftKind === 4) {
                ctx.beginPath(); ctx.arc(fx, fy, f.r, 0, Math.PI * 2);
                ctx.fillStyle = f.on ? "#ffffff" : "rgba(200,212,238,0.5)";
                ctx.fill();
                ctx.strokeStyle = f.on ? supCol : "rgba(120,140,180,0.4)";
                ctx.lineWidth = 1;
                ctx.stroke();
              } else {
                drawHingeCircle3(fx, fy, f.r);
              }
              continue;
            }
            if (ftKind === 6) {
              drawRigidArm3(f.p0, f.p1);
              continue;
            }
            var fpts = f.pts, nfp = fpts.length;
            ctx.beginPath();
            for (var i = 0; i < nfp; i++) {
              var pt = fpts[i], sx, sy;
              if (_scKindCode === 0) {
                var pdx = pt[0] - _scCx, pdy = pt[1] - _scCy, pdz = pt[2] - _scCz;
                sx = _scX0 + (pdx * _scCosY + pdy * _scSinY) * _scBs;
                sy = _scY0 - (pdz * _scCosP + (-pdx * _scSinY + pdy * _scCosY) * _scSinP) * _scBs;
              } else if (_scKindCode === 1) {
                sx = _scX0 + pt[0] * _scBs; sy = _scY0 - pt[1] * _scBs;
              } else if (_scKindCode === 2) {
                sx = _scX0 + pt[0] * _scBs; sy = _scY0 - pt[2] * _scBs;
              } else {
                sx = _scX0 + pt[1] * _scBs; sy = _scY0 - pt[2] * _scBs;
              }
              if (i === 0) { ctx.moveTo(sx, sy); } else { ctx.lineTo(sx, sy); }
            }
            ctx.closePath();
            var fillUse = f.fill;
            if (!fastDrag && f.grad && typeof ctx.createLinearGradient === "function") {
              var gA = scr3(f.grad.pA), gB = scr3(f.grad.pB);
              var gdx = gB[0] - gA[0], gdy = gB[1] - gA[1];
              if (gdx * gdx + gdy * gdy > 0.25) {
                var gr = ctx.createLinearGradient(gA[0], gA[1], gB[0], gB[1]);
                if (gr && typeof gr.addColorStop === "function") {
                  gr.addColorStop(0, f.grad.colA);
                  gr.addColorStop(1, f.grad.colB);
                  fillUse = gr;
                }
              }
            }
            ctx.fillStyle = fillUse;
            ctx.fill();
            // 消除相邻渐变四边形间 Canvas 抗锯齿细缝（拖拽期间跳过以减半描边调用，松手即恢复）
            if (!fastDrag && f.seamSeal) {
              ctx.strokeStyle = fillUse;
              ctx.lineWidth = 0.6;
              ctx.stroke();
            }
            if (f.stroke) {
              ctx.strokeStyle = f.stroke;
              ctx.lineWidth = f.strokeW || defStrokeW;
              ctx.stroke();
            }
            if (f.longEdges && f.longEdges.length) {
              ctx.strokeStyle = f.edgeCol || "rgba(46,52,72,0.45)";
              ctx.lineWidth = f.edgeW || defEdgeW;
              ctx.beginPath();
              for (var le = 0, nle = f.longEdges.length; le < nle; le++) {
                var e0 = f.longEdges[le][0], e1 = f.longEdges[le][1], x0, y0, x1, y1;
                if (_scKindCode === 0) {
                  var dx0 = e0[0] - _scCx, dy0 = e0[1] - _scCy, dz0 = e0[2] - _scCz;
                  x0 = _scX0 + (dx0 * _scCosY + dy0 * _scSinY) * _scBs;
                  y0 = _scY0 - (dz0 * _scCosP + (-dx0 * _scSinY + dy0 * _scCosY) * _scSinP) * _scBs;
                  var dx1 = e1[0] - _scCx, dy1 = e1[1] - _scCy, dz1 = e1[2] - _scCz;
                  x1 = _scX0 + (dx1 * _scCosY + dy1 * _scSinY) * _scBs;
                  y1 = _scY0 - (dz1 * _scCosP + (-dx1 * _scSinY + dy1 * _scCosY) * _scSinP) * _scBs;
                } else if (_scKindCode === 1) {
                  x0 = _scX0 + e0[0] * _scBs; y0 = _scY0 - e0[1] * _scBs;
                  x1 = _scX0 + e1[0] * _scBs; y1 = _scY0 - e1[1] * _scBs;
                } else if (_scKindCode === 2) {
                  x0 = _scX0 + e0[0] * _scBs; y0 = _scY0 - e0[2] * _scBs;
                  x1 = _scX0 + e1[0] * _scBs; y1 = _scY0 - e1[2] * _scBs;
                } else {
                  x0 = _scX0 + e0[1] * _scBs; y0 = _scY0 - e0[2] * _scBs;
                  x1 = _scX0 + e1[1] * _scBs; y1 = _scY0 - e1[2] * _scBs;
                }
                ctx.moveTo(x0, y0);
                ctx.lineTo(x1, y1);
              }
              ctx.stroke();
            }
            if (f.subSeamEdges && f.subSeamEdges.length) {
              ctx.strokeStyle = subSeamCol;
              ctx.lineWidth = defSubW;
              ctx.beginPath();
              for (var se = 0, nse = f.subSeamEdges.length; se < nse; se++) {
                var s0p = scr3(f.subSeamEdges[se][0]), s1p = scr3(f.subSeamEdges[se][1]);
                ctx.moveTo(s0p[0], s0p[1]);
                ctx.lineTo(s1p[0], s1p[1]);
              }
              ctx.stroke();
            }
          }
          if (curAlpha !== 1) { ctx.globalAlpha = 1; }
        } catch (eX) {}
      })();
      if (_glCanUse3 && !_glExtrudeDrawn3 && !_glWireDrawn3) {
        try {
          ctx.save();
          ctx.globalCompositeOperation = "destination-over";
          ctx.fillStyle = _H.TH().cvbg;
          ctx.fillRect(0, 0, cw, ch);
          ctx.restore();
        } catch (eBgFallback) {}
      }
      if (!rigidArmsDepthSorted3 && rigidArms3 && rigidArms3.length) {
        rigidArms3.forEach(function (ra) {
          var dimRA = (ra.alpha != null && ra.alpha < 1);
          if (dimRA) { ctx.save(); ctx.globalAlpha = ra.alpha; }
          drawRigidArm3(ra.p0, ra.p1);
          if (dimRA) { ctx.restore(); }
        });
      }
      if (!hingesDepthSorted3 && memberHinges3 && memberHinges3.length) {
        memberHinges3.forEach(function (hg) {
          var dimH = (hg.alpha != null && hg.alpha < 1);
          if (dimH) { ctx.save(); ctx.globalAlpha = hg.alpha; }
          drawHingeCircle3(hg.x, hg.y, hg.r);
          if (dimH) { ctx.restore(); }
        });
      }
      if (!supportsDepthSorted3) (function () {
        // 支座始终以模型权威边界条件 model.nodes 为准（避免占位分析对象或延迟求解时支座消失/不同步）；尺寸随全局显示比例缩放
        var list = (_H.model && _H.model.nodes && _H.model.nodes.length) ? _H.model.nodes : ((hasAna3 && _H.ana.nodes) ? _H.ana.nodes : []);
        var wdt = _H.clamp(Math.max(4.2, cw * 0.0072) * gScale * _H.symScale("support"), 3, 28);
        list.forEach(function (n) {
          var bc = n.bc || {};
          if (!(bc.ux || bc.uy || bc.uz || bc.rx || bc.ry || bc.rz)) { return; }
          if ((isSlice3 || isoStoryRange3) && !nodeVis3(n.x, n.y, _H.nz(n))) { return; }
          var ii = id2i[n.id];
          if (ii === undefined) { return; }
          var dimSup = (spaceLock3 && !isSpaceNode3(n.id)) || specialMode3;
          if (dimSup) { ctx.save(); ctx.globalAlpha = (spaceLock3 && !isSpaceNode3(n.id)) ? SPACE_DIM_MEM : L4_DIM_NODE; }
          drawSupport(ctx, PX(ii), PY(ii), bc, wdt, !!_H.selNodes[n.id]);
          if (dimSup) { ctx.restore(); }
        });
      })();
      // 细分内部分割点统一叠加层（放在实体拉伸面与支座之后；当用户关闭「显示节点」时一并隐藏）
      if (isMain && hasAna3 && _H.D.showAreaMesh !== false && _H.D.showNodes !== false && subNodeList3.length) {
        var snR3 = _H.clamp(2.6 * dotK3, 1.8, 5.5);
        ctx.save();
        ctx.fillStyle = _H.D.light ? "#f59e0b" : "#fbbf24";
        ctx.strokeStyle = _H.D.light ? "#78350f" : "#0f172a";
        ctx.lineWidth = 1.05;
        for (var sni = 0; sni < subNodeList3.length; sni++) {
          var snItem = subNodeList3[sni];
          ctx.globalAlpha = snItem.alpha != null ? snItem.alpha : 1;
          ctx.beginPath();
          ctx.arc(snItem.p[0], snItem.p[1], snR3, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }
      // YJK 四层差异高亮叠层（注：L4 实为处理流程；建模/荷载严格分场）：建模下凸显 L3 属性覆写/红虚线排除幽灵/L2 空间层/L4 打断点；荷载下仅凸显 L3/L2 局部荷载
      if (showLayerDiff3 && !spaceLock3) (function () {
        var l3FieldShort = {
          sec: "截面", mat: "材质", releaseA: "A铰", releaseB: "B铰",
          ecc: "偏心", stiffFactor: "刚度", role: "主次", rebar: "配筋",
          t: "厚", loadMode: "模式", loads: "载"
        };
        var badgeFont = +(_H.clamp((isMain ? 9.5 : 8) * gScale, 7, 16)).toFixed(1);
        function drawDiffPill(cx, cy, text, bg, fg, bd) {
          ctx.save();
          ctx.font = "600 " + badgeFont + "px system-ui,sans-serif";
          var tw = ctx.measureText(text).width;
          var padX = 4, ph = badgeFont + 5;
          var bx = cx - tw * 0.5 - padX, by = cy - ph * 0.5;
          ctx.fillStyle = bg;
          ctx.strokeStyle = bd;
          ctx.lineWidth = 1;
          ctx.beginPath();
          if (ctx.roundRect) { ctx.roundRect(bx, by, tw + padX * 2, ph, 3); }
          else { ctx.rect(bx, by, tw + padX * 2, ph); }
          ctx.fill(); ctx.stroke();
          ctx.fillStyle = fg;
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(text, cx, cy + 0.5);
          ctx.restore();
        }
        var l3Col = l4Scope3 === "load" ? (_H.D.light ? "#059669" : "#34d399") : (_H.D.light ? "#d97706" : "#fbbf24");
        var l3Bg = l4Scope3 === "load"
          ? (_H.D.light ? "rgba(236,253,245,0.92)" : "rgba(4,47,36,0.90)")
          : (_H.D.light ? "rgba(255,251,235,0.92)" : "rgba(45,28,4,0.88)");
        var l2Col = _H.D.light ? "#0284c7" : "#38bdf8";
        var l4Col = _H.D.light ? "#7c3aed" : "#c084fc";
        var exCol = _H.D.light ? "#dc2626" : "#f87171";
        var exBg = _H.D.light ? "rgba(254,242,242,0.92)" : "rgba(69,10,10,0.88)";

        // 1) 杆件高亮（按建模/荷载分场过滤）
        (_H.model.members || []).forEach(function (m) {
          var ci = _H.yjkCompileMap.members && _H.yjkCompileMap.members[m.id];
          if (!ci) { return; }
          var isL3M = l4Scope3 === "load"
            ? !!(ci.l3Override && ci.l3Override.hasLoadOverride)
            : !!(ci.l3Override && ci.l3Override.hasModelOverride);
          var isL2M = (ci.source === "space") && (l4Scope3 === "model" || isL4ModMem3(m.id));
          if (!isL3M && !isL2M) { return; }
          var visM = visMember3(m);
          if (visM === 0) { return; }
          var iA = id2i[m.a], iB = id2i[m.b];
          if (iA === undefined || iB === undefined) { return; }
          var x1 = PX(iA), y1 = PY(iA), x2 = PX(iB), y2 = PY(iB);
          ctx.save();
          if (isL3M) {
            ctx.strokeStyle = l3Col;
            ctx.lineWidth = isMain ? 3.2 : 2.2;
            ctx.globalAlpha = 0.92;
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
            if (isMain && (!isSlice3 || visM === 2)) {
              var diffTxtM = l4Scope3 === "load" ? ci.l3Override.loadDiffText : ci.l3Override.modelDiffText;
              var fList = l4Scope3 === "load" ? ["loads"] : (ci.l3Override.modelFields || ci.l3Override.fields);
              var lbl = diffTxtM
                ? ("✎ " + diffTxtM)
                : (l4Scope3 === "load" ? "✎ 局载" : ("✎ " + fList.map(function (f) { return l3FieldShort[f] || f; }).join("/")));
              drawDiffPill(0.5 * (x1 + x2), 0.5 * (y1 + y2) - 8, lbl, l3Bg, l3Col, l3Col);
            }
          } else if (isL2M) {
            ctx.strokeStyle = l4Scope3 === "load" ? l3Col : l2Col;
            ctx.lineWidth = isMain ? 2.4 : 1.6;
            ctx.setLineDash([6, 3]);
            ctx.globalAlpha = 0.88;
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          }
          ctx.restore();
        });

        // 2) 导荷楼板（yjkSlabs3）中心徽章（按建模/荷载分场过滤，直接展示「原值→新值」）
        if (isMain && yjkSlabs3 && yjkSlabs3.length) {
          yjkSlabs3.forEach(function (ys) {
            if (!isL4ModSlab3(ys)) { return; }
            var cx = 0, cy = 0;
            ys.pts3.forEach(function (pt) { var sp = scr3(pt); cx += sp[0]; cy += sp[1]; });
            cx /= ys.pts3.length; cy /= ys.pts3.length;
            var diffTxtS = l4Scope3 === "load" ? ys.l3Override.loadDiffText : ys.l3Override.modelDiffText;
            var fallbackS = "";
            if (!diffTxtS) {
              var parts = [];
              if (l4Scope3 === "load") {
                if (ys.loads && ys.loads.D != null) { parts.push("D" + ys.loads.D); }
                if (ys.loads && ys.loads.L != null) { parts.push("L" + ys.loads.L); }
                if (ys.l3Override.modelFields && ys.l3Override.modelFields.indexOf("t") >= 0) { parts.push("自重变"); }
              } else {
                if (ys.l3Override.modelFields && ys.l3Override.modelFields.indexOf("t") >= 0) { parts.push("板厚 " + Math.round(ys.t * 1000)); }
                if (ys.l3Override.modelFields && ys.l3Override.modelFields.indexOf("loadMode") >= 0) { parts.push(ys.loadMode); }
                if (ys.l3Override.modelFields && ys.l3Override.modelFields.indexOf("mat") >= 0) { parts.push("材质"); }
              }
              fallbackS = parts.join(" ");
            }
            drawDiffPill(cx, cy, "✎ " + (diffTxtS || ("板 " + (fallbackS || "L3"))), l3Bg, l3Col, l3Col);
          });
        }

        // 3) 编译面（femShell 楼板 & 剪力墙）高亮边框与徽章（按建模/荷载分场过滤）
        (_H.model.areas || []).forEach(function (a) {
          if (hiddenAid3[a.id]) { return; }
          var ciA = _H.yjkCompileMap.areas && _H.yjkCompileMap.areas[a.id];
          if (!ciA || !ciA.l3Override) { return; }
          var matchA = l4Scope3 === "load" ? !!ciA.l3Override.hasLoadOverride : !!ciA.l3Override.hasModelOverride;
          if (!matchA) { return; }
          var ptsS = [];
          var cxA = 0, cyA = 0;
          for (var ai = 0; ai < a.nodes.length; ai++) {
            var idxA = id2i[a.nodes[ai]];
            if (idxA === undefined) { return; }
            var pxA = PX(idxA), pyA = PY(idxA);
            ptsS.push([pxA, pyA]); cxA += pxA; cyA += pyA;
          }
          if (ptsS.length < 3) { return; }
          cxA /= ptsS.length; cyA /= ptsS.length;
          ctx.save();
          ctx.strokeStyle = l3Col;
          ctx.lineWidth = isMain ? 2.2 : 1.4;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ptsS.forEach(function (pt, idxP) { if (idxP === 0) { ctx.moveTo(pt[0], pt[1]); } else { ctx.lineTo(pt[0], pt[1]); } });
          ctx.closePath();
          ctx.stroke();
          ctx.restore();
          if (isMain) {
            var kindTag = ciA.source === "stdSlab" ? "壳板" : "墙";
            var diffTxtA = l4Scope3 === "load" ? ciA.l3Override.loadDiffText : ciA.l3Override.modelDiffText;
            if (diffTxtA) {
              drawDiffPill(cxA, cyA, "✎ " + diffTxtA, l3Bg, l3Col, l3Col);
            } else {
              var fListA = l4Scope3 === "load" ? ["loads"] : (ciA.l3Override.modelFields || ciA.l3Override.fields);
              var fTxt = fListA.map(function (f) { return l3FieldShort[f] || f; }).join("/");
              drawDiffPill(cxA, cyA, "✎ " + kindTag + " " + fTxt, l3Bg, l3Col, l3Col);
            }
          }
        });

        // 4) 建模场景专属：Layer 3 单层排除（删柱/删梁/删墙/开洞板）红色虚线幽灵轮廓 + Layer 4（其实叫第四层不妥，实为处理流程）自动打断紫菱
        if (l4Scope3 === "model") {
          var exclList = _H.yjkCompileMap.excludedItems || [];
          if (exclList.length) {
            var exEps = isSlice3 ? sliceEps3() : 0;
            var exPv = kind === "plan" ? (_H.D.planeZ || 0) : kind === "secX" ? (_H.D.secY0 || 0) : (_H.D.secX0 || 0);
            exclList.forEach(function (ex) {
              if (!ex.pts3 || ex.pts3.length < 2) { return; }
              if (isSlice3) {
                var anyOn = false;
                for (var ei = 0; ei < ex.pts3.length; ei++) {
                  var cc = kind === "plan" ? ex.pts3[ei][2] : kind === "secX" ? ex.pts3[ei][1] : ex.pts3[ei][0];
                  if (Math.abs(cc - exPv) <= Math.max(exEps, 0.08)) { anyOn = true; break; }
                }
                if (!anyOn) { return; }
              }
              var spPts = ex.pts3.map(function (pt) { return scr3(pt); });
              var gx = 0, gy = 0;
              spPts.forEach(function (p) { gx += p[0]; gy += p[1]; });
              gx /= spPts.length; gy /= spPts.length;
              ctx.save();
              ctx.strokeStyle = exCol;
              ctx.lineWidth = isMain ? 2.0 : 1.3;
              ctx.setLineDash([5, 4]);
              ctx.beginPath();
              spPts.forEach(function (p, i) { if (i === 0) { ctx.moveTo(p[0], p[1]); } else { ctx.lineTo(p[0], p[1]); } });
              if (spPts.length >= 3) {
                ctx.closePath();
                ctx.fillStyle = _H.D.light ? "rgba(239,68,68,0.12)" : "rgba(248,113,113,0.14)";
                ctx.fill();
              }
              ctx.stroke();
              ctx.restore();
              if (isMain) {
                var catLbl = ex.category === "slabs" ? "开洞" : "排除";
                drawDiffPill(gx, gy, "⊘ " + ex.itemId + " " + catLbl, exBg, exCol, exCol);
              }
            });
          }
          if (_H.yjkCompileMap.splitNodes) {
            var spNKeys = Object.keys(_H.yjkCompileMap.splitNodes);
            if (spNKeys.length) {
              ctx.save();
              ctx.fillStyle = l4Col;
              ctx.strokeStyle = _H.D.light ? "#ffffff" : "#0f172a";
              ctx.lineWidth = 1.2;
              spNKeys.forEach(function (nidStr) {
                var nd = _H.nodeById(+nidStr);
                if (!nd) { return; }
                if (isSlice3 && !nodeVis3(nd.x, nd.y, _H.nz(nd))) { return; }
                var ii = id2i[nd.id];
                if (ii === undefined) { return; }
                var sx = PX(ii), sy = PY(ii), r = isMain ? 5 : 3.5;
                ctx.beginPath();
                ctx.moveTo(sx, sy - r); ctx.lineTo(sx + r, sy); ctx.lineTo(sx, sy + r); ctx.lineTo(sx - r, sy);
                ctx.closePath();
                ctx.fill(); ctx.stroke();
              });
              ctx.restore();
            }
          }
        }
        // 5) 荷载场景专属：Layer 3 局部节点荷载徽章（直接展示变更数值）
        if (l4Scope3 === "load" && _H.yjkCompileMap.nodeLoadOverrides) {
          Object.keys(_H.yjkCompileMap.nodeLoadOverrides).forEach(function (nidStr) {
            var nd = _H.nodeById(+nidStr);
            if (!nd) { return; }
            if (isSlice3 && !nodeVis3(nd.x, nd.y, _H.nz(nd))) { return; }
            var ii = id2i[nd.id];
            if (ii === undefined) { return; }
            var sx = PX(ii), sy = PY(ii);
            ctx.save();
            ctx.fillStyle = l3Col;
            ctx.beginPath(); ctx.arc(sx, sy, isMain ? 5 : 3.5, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
            if (isMain) {
              var ovN = _H.yjkCompileMap.nodeLoadOverrides[nidStr];
              var txtN = (ovN && typeof ovN === "object" && ovN.diffText) ? ovN.diffText : "节点局载";
              drawDiffPill(sx, sy - 11, "✎ " + txtN, l3Bg, l3Col, l3Col);
            }
          });
        }
      })();
      // 荷载（仅在荷载菜单或检查-导荷视图且「符号」开关开启时显示，按四类子项 nodeBeam / slabTransfer / slab / trib 与数值开关精细控制）
      if (_H.isLoadDisplayScene() && _H.D.showLoads) {
        var showNodeBeamSym3 = _H.isLoadTypeOn("nodeBeam"), showNodeBeamVal3 = _H.isLoadValsOn("nodeBeam");
        var showSlabTransferSym3 = _H.isLoadTypeOn("slabTransfer"), showSlabTransferVal3 = _H.isLoadValsOn("slabTransfer");
        var showSlabSym3 = _H.isLoadTypeOn("slab"), showSlabVal3 = _H.isLoadValsOn("slab");
        var dispLoads3 = _H.getDisplayLoadBuckets();
        var nodeLoads3 = dispLoads3.nodeLoads || {};
        var memLoads3 = dispLoads3.memLoads || {};
        var areaLoads3 = dispLoads3.areaLoads || {};
        var colNodeF3 = _H.D.light ? "#c2410c" : "#ff9f43";
        var colNodeZ3 = _H.D.light ? "#6d28d9" : "#c59bff";
        var colNodeTxt3 = _H.D.light ? "#9a3412" : "#ffc98a";
        var colPoint3 = _H.D.light ? "#b45309" : "#ffd166";
        var colDist3 = _H.D.light ? "#047857" : "#7bf7c9";
        var colDistFill3 = _H.D.light ? "rgba(4,120,87,0.13)" : "rgba(123,247,201,0.14)";
        var colDistTxt3 = _H.D.light ? "#065f46" : "#7bf7c9";
        var colXfer3 = _H.D.light ? "#0284c7" : "#38bdf8";
        var colXferFill3 = _H.D.light ? "rgba(2,132,199,0.14)" : "rgba(56,189,248,0.16)";
        var colXferTxt3 = _H.D.light ? "#0369a1" : "#7dd3fc";
        var ldScale = (_H.D.loadScale || 1) * _H.symScale("loadSym");
        var ldValScale = (_H.D.loadScale || 1) * _H.symScale("loadVal");
        var ldBase = Math.max(14, Math.min(cw, ch) * 0.06) * ldScale;
        var ldFont = +(_H.clamp((isMain ? 9 : 8) * ldValScale, 5, 42)).toFixed(1);
        var ldPad = Math.max(4, ldFont * 0.5);
        function arrow3(x1, y1, x2, y2, color) {
          ctx.strokeStyle = color; ctx.lineWidth = _H.clamp(1.6 * Math.sqrt(ldScale), 1.1, 3.0);
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          var a = Math.atan2(y2 - y1, x2 - x1), s = _H.clamp(6 * ldScale, 3.5, 16);
          ctx.fillStyle = color; ctx.beginPath();
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - s * Math.cos(a - 0.42), y2 - s * Math.sin(a - 0.42));
          ctx.lineTo(x2 - s * Math.cos(a + 0.42), y2 - s * Math.sin(a + 0.42));
          ctx.closePath(); ctx.fill();
        }
        var isL4LoadDiff3 = !!(l4Dim3 && l4Scope3 === "load");
        function drawMemDistProfiles3(profMap, qMaxG, showSym, showVal, colorFn, fillFn, txtColFn, valPrefix, ghostFn) {
          (_H.model.members || []).forEach(function (m) {
            if (spaceLock3 && !isSpaceMem3(m.id)) { return; }
            var prof = profMap[m.id];
            if (!prof || !prof.segs.length) { return; }
            var A = _H.nodeById(m.a), B = _H.nodeById(m.b);
            if (!A || !B) { return; }
            if (isSlice3 ? visMember3(m) !== 2 : visMember3(m) === 0) { return; }
            var ia = id2i[m.a], ib = id2i[m.b];
            if (ia === undefined || ib === undefined) { return; }
            var AU, BU;
            if (hasAna3 && _H.ana.idx && _H.ana.idx[m.a] !== undefined && _H.ana.idx[m.b] !== undefined) {
              AU = anaP3(_H.ana.idx[m.a], defAmpB) || [A.x, A.y, _H.nz(A)];
              BU = anaP3(_H.ana.idx[m.b], defAmpB) || [B.x, B.y, _H.nz(B)];
            } else { AU = [A.x, A.y, _H.nz(A)]; BU = [B.x, B.y, _H.nz(B)]; }
            var ax = axes3(AU[0], AU[1], AU[2], BU[0], BU[1], BU[2]);
            var yLd = ax.y;
            var r0 = scr3(AU), rY = scr3([AU[0] + yLd[0], AU[1] + yLd[1], AU[2] + yLd[2]]);
            var dx = rY[0] - r0[0], dy = rY[1] - r0[1], dl = Math.hypot(dx, dy);
            if (dl < 1e-6) { return; }
            dx /= dl; dy /= dl;
            var L3 = ax.L || 1;
            function baseAt(s) {
              var t = _H.clamp(s / L3, 0, 1);
              return [PX(ia) + (PX(ib) - PX(ia)) * t, PY(ia) + (PY(ib) - PY(ia)) * t];
            }
            var qDen = Math.max(qMaxG, prof.maxAbsQ, 1e-9);
            var al2 = Math.max(14, Math.min(cw, ch) * 0.055) * ldScale;
            var ghostM = !!(ghostFn && ghostFn(m));
            var cLine = ghostM ? L4_GHOST_COL : colorFn(m);
            var cFill = ghostM ? (_H.D.light ? "rgba(148,163,184,0.12)" : "rgba(100,116,139,0.14)") : fillFn(m, cLine);
            var cTxt = ghostM ? L4_GHOST_LOAD_TXT : txtColFn(m, cLine);
            if (ghostM) { ctx.save(); ctx.globalAlpha = L4_DIM_LOAD; }
            if (showSym) {
              prof.segs.forEach(function (sg) {
                var bA = baseAt(sg.c), bB = baseAt(sg.d);
                var hA = al2 * sg.q1 / qDen, hB = al2 * sg.q2 / qDen;
                var tA = [bA[0] + dx * hA, bA[1] + dy * hA];
                var tB = [bB[0] + dx * hB, bB[1] + dy * hB];
                ctx.fillStyle = cFill;
                ctx.beginPath();
                ctx.moveTo(bA[0], bA[1]); ctx.lineTo(tA[0], tA[1]); ctx.lineTo(tB[0], tB[1]); ctx.lineTo(bB[0], bB[1]);
                ctx.closePath(); ctx.fill();
                ctx.strokeStyle = cLine; ctx.lineWidth = 1.4;
                ctx.beginPath(); ctx.moveTo(tA[0], tA[1]); ctx.lineTo(tB[0], tB[1]); ctx.stroke();
                var nArr = Math.max(2, Math.min(5, Math.round(5 * (sg.d - sg.c) / L3) || 2));
                for (var k = 0; k < nArr; k++) {
                  var frac = (k + 0.5) / nArr;
                  var s = sg.c + (sg.d - sg.c) * frac;
                  var qq = sg.q1 + (sg.q2 - sg.q1) * frac;
                  if (Math.abs(qq) <= 1e-9) { continue; }
                  var b2 = baseAt(s), L2 = al2 * Math.abs(qq) / qDen, sgDir = qq > 0 ? 1 : -1;
                  arrow3(b2[0], b2[1], b2[0] + dx * L2 * sgDir, b2[1] + dy * L2 * sgDir, cLine);
                }
              });
            }
            if (showVal) {
              var lblS = prof.peakS, lblQ = prof.peakQ, qTxt = "";
              if (prof.segs.length === 1) {
                var sOnly = prof.segs[0];
                lblS = 0.5 * (sOnly.c + sOnly.d);
                lblQ = 0.5 * (sOnly.q1 + sOnly.q2);
                if (Math.abs(sOnly.q1 - sOnly.q2) <= 1e-3) {
                  qTxt = valPrefix + _H.roundN(_H.lO(sOnly.q1), 2);
                } else {
                  qTxt = valPrefix + _H.roundN(_H.lO(sOnly.q1), 1) + "→" + _H.roundN(_H.lO(sOnly.q2), 1);
                }
              } else {
                qTxt = valPrefix + _H.roundN(_H.lO(prof.peakQ), 1);
              }
              var bm = baseAt(lblS);
              var sgM = lblQ >= 0 ? 1 : -1;
              var hTip = showSym ? (al2 * Math.abs(lblQ) / qDen) : 0;
              var offM = hTip + ldPad;
              tag(ctx, qTxt, bm[0] + dx * offM * sgM, bm[1] + dy * offM * sgM + Math.max(0, dy * sgM) * ldFont * 0.45, ldFont, cTxt);
            }
            if (ghostM) { ctx.restore(); }
          });
        }
        // 1) 节点荷载与梁/杆直接荷载（严格剔除 _fromSlab 板导荷，与板导荷彻底解耦；梁直接荷载按 YJK 同荷载同色）
        //    在「👁 荷载修改」差分态下：Layer 1 未改荷载统一半透明灰显，仅高亮 Layer 2 空间构件荷载与 Layer 3 单层覆写荷载
        if (showNodeBeamSym3 || showNodeBeamVal3) {
          (_H.model.nodes || []).forEach(function (n) {
            if (spaceLock3 && !isSpaceNode3(n.id)) { return; }
            var nl = nodeLoads3[n.id];
            if (!nl) { return; }
            if ((isSlice3 || isoStoryRange3) && !nodeVis3(n.x, n.y, _H.nz(n))) { return; }
            var ii = id2i[n.id];
            if (ii === undefined) { return; }
            var ai3 = (hasAna3 && _H.ana.idx) ? _H.ana.idx[n.id] : undefined;
            var p0 = (ai3 !== undefined) ? (anaP3(ai3, defAmpB) || [n.x, n.y, _H.nz(n)]) : [n.x, n.y, _H.nz(n)];
            var bs = scr3(p0), sx = bs[0], sy = bs[1];
            var ghostN = isL4LoadDiff3 && !isL4ModNode3(n.id);
            if (ghostN) { ctx.save(); ctx.globalAlpha = L4_DIM_LOAD; }
            if (showNodeBeamSym3) {
              [["fx", [1, 0, 0], ghostN ? L4_GHOST_COL : colNodeF3], ["fy", [0, 1, 0], ghostN ? L4_GHOST_COL : colNodeF3], ["fz", [0, 0, 1], ghostN ? L4_GHOST_COL : colNodeZ3]].forEach(function (cfg) {
                var v = nl[cfg[0]] || 0;
                if (!v) { return; }
                var q = scr3([p0[0] + cfg[1][0], p0[1] + cfg[1][1], p0[2] + cfg[1][2]]);
                var dx = q[0] - sx, dy = q[1] - sy, dl = Math.hypot(dx, dy);
                if (dl < 1e-6) { return; }
                var ex = sx + dx / dl * ldBase * (v > 0 ? 1 : -1), ey = sy + dy / dl * ldBase * (v > 0 ? 1 : -1);
                arrow3(sx, sy, ex, ey, cfg[2]);
              });
              if (nl.mx || nl.my || nl.mz) {
                ctx.strokeStyle = ghostN ? L4_GHOST_COL : colNodeF3; ctx.lineWidth = _H.clamp(1.4 * Math.sqrt(ldScale), 1.0, 2.8);
                ctx.beginPath(); ctx.arc(sx, sy, _H.clamp(8 * ldScale, 4.5, 22), -0.6, Math.PI * 1.2); ctx.stroke();
              }
            }
            if (showNodeBeamVal3) {
              var parts = [];
              if (nl.fx) { parts.push("Fx" + _H.fO(nl.fx).toFixed(1)); }
              if (nl.fy) { parts.push("Fy" + _H.fO(nl.fy).toFixed(1)); }
              if (nl.fz) { parts.push("Fz" + _H.fO(nl.fz).toFixed(1)); }
              if (nl.mx) { parts.push("Mx" + _H.momO(nl.mx).toFixed(1)); }
              if (nl.my) { parts.push("My" + _H.momO(nl.my).toFixed(1)); }
              if (nl.mz) { parts.push("Mz" + _H.momO(nl.mz).toFixed(1)); }
              if (parts.length) { tag(ctx, parts.join(" "), sx + 8, sy + Math.round(ldFont + 3), ldFont, ghostN ? L4_GHOST_LOAD_TXT : colNodeTxt3); }
            }
            if (ghostN) { ctx.restore(); }
          });
          var qMaxGlobal3 = 0;
          var distProfiles3 = {};
          (_H.model.members || []).forEach(function (m) {
            var rawL = memLoads3[m.id];
            if (!rawL || !rawL.length) { return; }
            if (isSlice3 ? visMember3(m) !== 2 : visMember3(m) === 0) { return; }
            var directL = rawL.filter(function (ld) { return ld && !ld._fromSlab; });
            if (!directL.length) { return; }
            var prof = _H.buildSuperposedDistProfile(directL, m.L || 1);
            if (prof.segs.length) {
              distProfiles3[m.id] = prof;
              if (prof.maxAbsQ > qMaxGlobal3) { qMaxGlobal3 = prof.maxAbsQ; }
            }
          });
          // (1a) 杆件直接集中荷载
          (_H.model.members || []).forEach(function (m) {
            if (spaceLock3 && !isSpaceMem3(m.id)) { return; }
            var rawL = memLoads3[m.id];
            if (!rawL || !rawL.length) { return; }
            var ptLoads = rawL.filter(function (ld) { return ld && !ld._fromSlab && ld.type === "point"; });
            if (!ptLoads.length) { return; }
            var A = _H.nodeById(m.a), B = _H.nodeById(m.b);
            if (!A || !B) { return; }
            if (isSlice3 ? visMember3(m) !== 2 : visMember3(m) === 0) { return; }
            var ia = id2i[m.a], ib = id2i[m.b];
            if (ia === undefined || ib === undefined) { return; }
            var AU, BU;
            if (hasAna3 && _H.ana.idx && _H.ana.idx[m.a] !== undefined && _H.ana.idx[m.b] !== undefined) {
              AU = anaP3(_H.ana.idx[m.a], defAmpB) || [A.x, A.y, _H.nz(A)];
              BU = anaP3(_H.ana.idx[m.b], defAmpB) || [B.x, B.y, _H.nz(B)];
            } else { AU = [A.x, A.y, _H.nz(A)]; BU = [B.x, B.y, _H.nz(B)]; }
            var ax = axes3(AU[0], AU[1], AU[2], BU[0], BU[1], BU[2]);
            var yLd = ax.y;
            var r0 = scr3(AU), rY = scr3([AU[0] + yLd[0], AU[1] + yLd[1], AU[2] + yLd[2]]);
            var dx = rY[0] - r0[0], dy = rY[1] - r0[1], dl = Math.hypot(dx, dy);
            if (dl < 1e-6) { return; }
            dx /= dl; dy /= dl;
            var L3 = ax.L || 1;
            function baseAtP(s) {
              var t = _H.clamp(s / L3, 0, 1);
              return [PX(ia) + (PX(ib) - PX(ia)) * t, PY(ia) + (PY(ib) - PY(ia)) * t];
            }
            var ghostPtM = isL4LoadDiff3 && !isL4ModMem3(m.id);
            if (ghostPtM) { ctx.save(); ctx.globalAlpha = L4_DIM_LOAD; }
            ptLoads.forEach(function (ld) {
              var bp = baseAtP(ld.a || 0), al = Math.max(16, Math.min(cw, ch) * 0.07) * ldScale;
              var sgP = (ld.P || 0) >= 0 ? 1 : -1;
              if (showNodeBeamSym3) { arrow3(bp[0], bp[1], bp[0] + dx * al * sgP, bp[1] + dy * al * sgP, ghostPtM ? L4_GHOST_COL : colPoint3); }
              if (showNodeBeamVal3) {
                var offP = (showNodeBeamSym3 ? al : 0) + ldPad;
                tag(ctx, "P=" + _H.fO(ld.P).toFixed(1), bp[0] + dx * offP * sgP, bp[1] + dy * offP * sgP + Math.max(0, dy * sgP) * ldFont * 0.45, ldFont, ghostPtM ? L4_GHOST_LOAD_TXT : colPoint3);
              }
            });
            if (ghostPtM) { ctx.restore(); }
          });
          // (1b) 杆件直接分布荷载（墙线荷载等，使用同荷载同色）
          drawMemDistProfiles3(
            distProfiles3, qMaxGlobal3, showNodeBeamSym3, showNodeBeamVal3,
            function (m) { return (beamLoadCol3 && beamLoadCol3[m.id]) ? beamLoadCol3[m.id] : colDist3; },
            function (m, c) { return (c && c.charAt(0) === "#" && c.length === 7) ? (c + "24") : colDistFill3; },
            function (m, c) { return (beamLoadCol3 && beamLoadCol3[m.id]) ? c : colDistTxt3; },
            "q=",
            function (m) { return isL4LoadDiff3 && !isL4ModMem3(m.id); }
          );
        }
        // 1c) 板导荷到梁（独立开关 slabTransfer，专显 _fromSlab 梯形/三角形导算线荷载，蓝青色区分）
        if (showSlabTransferSym3 || showSlabTransferVal3) {
          var qMaxXfer3 = 0;
          var xferProfiles3 = {};
          (_H.model.members || []).forEach(function (m) {
            var rawL = memLoads3[m.id];
            if (!rawL || !rawL.length) { return; }
            if (isSlice3 ? visMember3(m) !== 2 : visMember3(m) === 0) { return; }
            var xferL = rawL.filter(function (ld) { return ld && !!ld._fromSlab; });
            if (!xferL.length) { return; }
            var profX = _H.buildSuperposedDistProfile(xferL, m.L || 1);
            if (profX.segs.length) {
              xferProfiles3[m.id] = profX;
              if (profX.maxAbsQ > qMaxXfer3) { qMaxXfer3 = profX.maxAbsQ; }
            }
          });
          drawMemDistProfiles3(
            xferProfiles3, qMaxXfer3, showSlabTransferSym3, showSlabTransferVal3,
            function () { return colXfer3; },
            function () { return colXferFill3; },
            function () { return colXferTxt3; },
            "导q=",
            function () { return isL4LoadDiff3; }
          );
        }
        // 2) 面荷载（壳板/面单元 & 自由导荷板）：自由导荷板按实际支承边格局绘制导荷线与自重/附D/L 标注，其余面单元画形心三向箭头
        var showTrib3 = _H.isLoadTypeOn("trib");
        var freeSlabSup3 = (showTrib3 && window.FrameLoadCases && FrameLoadCases.inspectFreeSlabSupports)
          ? FrameLoadCases.inspectFreeSlabSupports(_H.model).byId : null;
        if (showSlabSym3 || showSlabVal3 || showTrib3) {
          (_H.model.areas || []).forEach(function (a) {
            if (spaceLock3 && !isSpaceArea3(a.id)) { return; }
            if (hiddenAid3[a.id]) { return; }
            if (a.etype === "slab") {
              var sPts3 = [], okS = true;
              (a.nodes || []).forEach(function (nid) {
                var nd = _H.nodeById(nid); if (!nd) { okS = false; return; }
                sPts3.push([nd.x, _H.nyo(nd), _H.nv(nd)]);
              });
              if (!okS || sPts3.length < 3) { return; }
              var sScr = sPts3.map(function (p3) { return scr3(p3); });
              var sx = 0, sy = 0;
              sScr.forEach(function (q) { sx += q[0]; sy += q[1]; });
              sx /= sScr.length; sy /= sScr.length;
              var ghostA3 = isL4LoadDiff3 && !isL4ModArea3(a.id);
              if (ghostA3) { ctx.save(); ctx.globalAlpha = L4_DIM_LOAD; }
              // 导荷分区线（适配闭合四边、三边支承、对边支承、单边悬挑、点支承与无支承）
              if (showTrib3) {
                var sInf3 = freeSlabSup3 ? freeSlabSup3[a.id] : null;
                var pat3 = sInf3 ? sInf3.pattern : "closed";
                ctx.save();
                ctx.strokeStyle = ghostA3 ? L4_GHOST_COL : (pat3 === "unsupported"
                  ? (_H.D.light ? "rgba(220,38,38,0.75)" : "rgba(248,113,113,0.8)")
                  : (_H.D.light ? "rgba(37,99,235,0.48)" : "rgba(96,165,250,0.52)"));
                ctx.lineWidth = pat3 === "unsupported" ? 1.4 : 1.0;
                ctx.setLineDash([4, 3]);
                if (pat3 === "cantilever" && sInf3.cantilever) {
                  var ceIdx = sInf3.cantilever.edgeIdx;
                  var cA = sScr[ceIdx], cB = sScr[(ceIdx + 1) % sScr.length];
                  var cMid = [(cA[0] + cB[0]) * 0.5, (cA[1] + cB[1]) * 0.5];
                  ctx.beginPath();
                  ctx.moveTo(sx, sy); ctx.lineTo(cMid[0], cMid[1]);
                  ctx.stroke();
                  // 悬挑指向支承根部的小箭头
                  var adx = cMid[0] - sx, ady = cMid[1] - sy, alen = Math.hypot(adx, ady) || 1;
                  var uxA = adx / alen, uyA = ady / alen;
                  var cArrL = _H.clamp(7 * dotK3, 4, 16), cArrW = _H.clamp(4 * dotK3, 2.5, 9);
                  ctx.setLineDash([]);
                  ctx.beginPath();
                  ctx.moveTo(cMid[0], cMid[1]);
                  ctx.lineTo(cMid[0] - uxA * cArrL - uyA * cArrW, cMid[1] - uyA * cArrL + uxA * cArrW);
                  ctx.moveTo(cMid[0], cMid[1]);
                  ctx.lineTo(cMid[0] - uxA * cArrL + uyA * cArrW, cMid[1] - uyA * cArrL - uxA * cArrW);
                  ctx.stroke();
                } else if (pat3 === "threeSided" && sScr.length === 4) {
                  var fI = sInf3.freeEdgeIndices[0];
                  var oppI = (fI + 2) % 4;
                  var bk1 = sScr[oppI], bk2 = sScr[(oppI + 1) % 4];
                  var fr1 = sScr[fI], fr2 = sScr[(fI + 1) % 4];
                  var frMid = [(fr1[0] + fr2[0]) * 0.5, (fr1[1] + fr2[1]) * 0.5];
                  ctx.beginPath();
                  ctx.moveTo(bk1[0], bk1[1]); ctx.lineTo(sx, sy);
                  ctx.moveTo(bk2[0], bk2[1]); ctx.lineTo(sx, sy);
                  ctx.moveTo(sx, sy); ctx.lineTo(frMid[0], frMid[1]);
                  ctx.stroke();
                } else if (pat3 === "twoOpposite" && sScr.length === 4) {
                  var s0 = sInf3.supportedEdgeIndices[0];
                  var fE1 = (s0 + 1) % 4, fE2 = (s0 + 3) % 4;
                  var mF1 = [(sScr[fE1][0] + sScr[(fE1 + 1) % 4][0]) * 0.5, (sScr[fE1][1] + sScr[(fE1 + 1) % 4][1]) * 0.5];
                  var mF2 = [(sScr[fE2][0] + sScr[(fE2 + 1) % 4][0]) * 0.5, (sScr[fE2][1] + sScr[(fE2 + 1) % 4][1]) * 0.5];
                  ctx.beginPath();
                  ctx.moveTo(mF1[0], mF1[1]); ctx.lineTo(mF2[0], mF2[1]);
                  ctx.stroke();
                } else if (pat3 === "unsupported" && sScr.length >= 3) {
                  ctx.beginPath();
                  ctx.moveTo(sScr[0][0], sScr[0][1]); ctx.lineTo(sScr[Math.floor(sScr.length / 2)][0], sScr[Math.floor(sScr.length / 2)][1]);
                  if (sScr.length >= 4) { ctx.moveTo(sScr[1][0], sScr[1][1]); ctx.lineTo(sScr[3][0], sScr[3][1]); }
                  ctx.stroke();
                } else if (sScr.length === 4) {
                  var lModeS = a.loadMode || "twoWay";
                  if (lModeS === "oneWayX" || lModeS === "oneWayY") {
                    var m01 = [(sScr[0][0] + sScr[1][0]) * 0.5, (sScr[0][1] + sScr[1][1]) * 0.5];
                    var m23 = [(sScr[2][0] + sScr[3][0]) * 0.5, (sScr[2][1] + sScr[3][1]) * 0.5];
                    var m12 = [(sScr[1][0] + sScr[2][0]) * 0.5, (sScr[1][1] + sScr[2][1]) * 0.5];
                    var m30 = [(sScr[3][0] + sScr[0][0]) * 0.5, (sScr[3][1] + sScr[0][1]) * 0.5];
                    ctx.beginPath();
                    if (lModeS === "oneWayX") { ctx.moveTo(m01[0], m01[1]); ctx.lineTo(m23[0], m23[1]); }
                    else { ctx.moveTo(m12[0], m12[1]); ctx.lineTo(m30[0], m30[1]); }
                    ctx.stroke();
                  } else {
                    ctx.beginPath();
                    for (var ti = 0; ti < 4; ti++) { ctx.moveTo(sScr[ti][0], sScr[ti][1]); ctx.lineTo(sx, sy); }
                    ctx.stroke();
                  }
                }
                ctx.restore();
              }
              if (showSlabSym3 || showSlabVal3) {
                var aSecS = _H.areaSec[a.id] || { t: a.t || 0.12 };
                var aMatS = _H.areaMat[a.id] || { label: "C30" };
                var gS = (aMatS && aMatS.label && /^Q/i.test(aMatS.label)) ? 78.5 : 25.0;
                var swAbsS = Math.abs(gS * (aSecS.t || 0.12));
                var alDS = _H.loadCaseStore && _H.loadCaseStore.D && _H.loadCaseStore.D.areaLoads && _H.loadCaseStore.D.areaLoads[a.id];
                var alLS = _H.loadCaseStore && _H.loadCaseStore.L && _H.loadCaseStore.L.areaLoads && _H.loadCaseStore.L.areaLoads[a.id];
                var qDS = Math.abs((alDS && alDS.qz) || 0);
                var qLS = Math.abs((alLS && alLS.qz) || 0);
                var autoSlOn = _H.effectiveAutoSlabSW();
                var lns = [];
                if (autoSlOn) { lns.push("自重=" + _H.roundN(_H.aO(swAbsS), 1)); }
                if (qDS > 1e-6 || qLS > 1e-6) {
                  lns.push((autoSlOn ? "附D=" : "总D=") + _H.roundN(_H.aO(qDS), 1) + " L=" + _H.roundN(_H.aO(qLS), 1));
                }
                if (lns.length) {
                  var slCol = ghostA3 ? L4_GHOST_LOAD_TXT : (_H.D.light ? "#1e40af" : "#93c5fd");
                  lns.forEach(function (ln, li) {
                    tag(ctx, ln, sx, sy + (li - (lns.length - 1) * 0.5) * (ldFont + 3), ldFont, slCol);
                  });
                }
              }
              if (ghostA3) { ctx.restore(); }
              return;
            }
            if (!showSlabSym3 && !showSlabVal3) { return; }
            var ld = areaLoads3[a.id];
            if (!ld || (!ld.qx && !ld.qy && !ld.qz)) { return; }
            var cx = 0, cy = 0, cz = 0, n = 0, ok = true;
            a.nodes.forEach(function (nid) {
              var nd = _H.nodeById(nid); if (!nd) { ok = false; return; }
              var ai3 = (hasAna3 && _H.ana.idx) ? _H.ana.idx[nid] : undefined;
              var pp = (ai3 !== undefined) ? anaP3(ai3, defAmpB) : null;
              if (pp) { cx += pp[0]; cy += pp[1]; cz += pp[2]; }
              else { cx += nd.x; cy += _H.nyo(nd); cz += _H.nv(nd); }
              n++;
            });
            if (!ok || !n) { return; }
            var lqx = ld.qx || 0, lqy = ld.qy || 0, lqz = ld.qz || 0;
            var c3 = [cx / n, cy / n, cz / n];
            var gs = scr3(c3);
            var ghostSh3 = isL4LoadDiff3 && !isL4ModArea3(a.id);
            if (ghostSh3) { ctx.save(); ctx.globalAlpha = L4_DIM_LOAD; }
            if (showSlabSym3) {
              var q = scr3([c3[0] + lqx, c3[1] + lqy, c3[2] + lqz]);
              var dx = q[0] - gs[0], dy = q[1] - gs[1], dl = Math.hypot(dx, dy);
              if (dl >= 1e-6) {
                var al = Math.max(14, Math.min(cw, ch) * 0.06) * ldScale;
                arrow3(gs[0], gs[1], gs[0] + dx / dl * al, gs[1] + dy / dl * al, ghostSh3 ? L4_GHOST_COL : colDist3);
              }
            }
            if (showSlabVal3) {
              var qlab = ((_H.D.dim || "2d") === "3d" && Math.abs(lqy) > 1e-9)
                ? ("q=(" + _H.aO(lqx).toFixed(1) + "," + _H.aO(lqy).toFixed(1) + "," + _H.aO(lqz).toFixed(1) + ")")
                : ("q=(" + _H.aO(lqx).toFixed(1) + "," + _H.aO(lqz).toFixed(1) + ")");
              tag(ctx, qlab, gs[0] + 8, gs[1] + Math.round(ldFont + 3), ldFont, ghostSh3 ? L4_GHOST_LOAD_TXT : (_H.D.light ? "#7a5100" : "#f2f3f7"));
            }
            if (ghostSh3) { ctx.restore(); }
          });
          // 2b) YJK 全楼 3D 导荷楼板（yjkSlabs3）：在「荷载修改」态下未改板灰显透明，Layer 3 覆写板高亮翠绿
          if (_H.D.modelMode === "yjk" && yjkSlabs3 && yjkSlabs3.length && (!isSlice3 || kind === "plan")) {
            var autoSlOnY = _H.effectiveAutoSlabSW();
            var slColY = _H.D.light ? "#1e40af" : "#93c5fd";
            yjkSlabs3.forEach(function (ys) {
              if (spaceLock3) { return; }
              var yScr = ys.pts3.map(function (p3) { return scr3(p3); });
              if (yScr.length < 3) { return; }
              var yx = 0, yy = 0;
              yScr.forEach(function (q) { yx += q[0]; yy += q[1]; });
              yx /= yScr.length; yy /= yScr.length;
              var ghostYS = isL4LoadDiff3 && !isL4ModSlab3(ys);
              if (ghostYS) { ctx.save(); ctx.globalAlpha = L4_DIM_LOAD; }
              if (showTrib3 && yScr.length === 4) {
                ctx.save();
                ctx.strokeStyle = ghostYS ? L4_GHOST_COL : (isL4LoadDiff3 ? (_H.D.light ? "rgba(5,150,105,0.68)" : "rgba(52,211,153,0.72)") : (_H.D.light ? "rgba(37,99,235,0.45)" : "rgba(96,165,250,0.48)"));
                ctx.lineWidth = 1.0;
                ctx.setLineDash([4, 3]);
                var lModeY = ys.loadMode || "twoWay";
                if (lModeY === "oneWayX" || lModeY === "oneWayY") {
                  var m01 = [(yScr[0][0] + yScr[1][0]) * 0.5, (yScr[0][1] + yScr[1][1]) * 0.5];
                  var m23 = [(yScr[2][0] + yScr[3][0]) * 0.5, (yScr[2][1] + yScr[3][1]) * 0.5];
                  var m12 = [(yScr[1][0] + yScr[2][0]) * 0.5, (yScr[1][1] + yScr[2][1]) * 0.5];
                  var m30 = [(yScr[3][0] + yScr[0][0]) * 0.5, (yScr[3][1] + yScr[0][1]) * 0.5];
                  ctx.beginPath();
                  if (lModeY === "oneWayX") { ctx.moveTo(m01[0], m01[1]); ctx.lineTo(m23[0], m23[1]); }
                  else { ctx.moveTo(m12[0], m12[1]); ctx.lineTo(m30[0], m30[1]); }
                  ctx.stroke();
                } else {
                  ctx.beginPath();
                  for (var tiY = 0; tiY < 4; tiY++) { ctx.moveTo(yScr[tiY][0], yScr[tiY][1]); ctx.lineTo(yx, yy); }
                  ctx.stroke();
                }
                ctx.restore();
              }
              if (isMain && (showSlabSym3 || showSlabVal3)) {
                var gY = (ys.mat && ys.mat.label && /^Q/i.test(ys.mat.label)) ? 78.5 : 25.0;
                var swAbsY = Math.abs(gY * (ys.t || 0.12));
                var qDY = Math.abs(Number(ys.loads && ys.loads.D) || 0);
                var qLY = Math.abs(Number(ys.loads && ys.loads.L) || 0);
                var lnsY = [];
                if (autoSlOnY) { lnsY.push("自重=" + _H.roundN(_H.aO(swAbsY), 1)); }
                if (qDY > 1e-6 || qLY > 1e-6) {
                  lnsY.push((autoSlOnY ? "附D=" : "总D=") + _H.roundN(_H.aO(qDY), 1) + " L=" + _H.roundN(_H.aO(qLY), 1));
                }
                if (lnsY.length) {
                  var txtColY = ghostYS ? L4_GHOST_LOAD_TXT : (isL4LoadDiff3 ? (_H.D.light ? "#059669" : "#34d399") : slColY);
                  lnsY.forEach(function (ln, li) {
                    tag(ctx, ln, yx, yy + (li - (lnsY.length - 1) * 0.5) * (ldFont + 3), ldFont, txtColY);
                  });
                }
              }
              if (ghostYS) { ctx.restore(); }
            });
          }
        }
      }
      // 节点（选中黄填 + 橙圈；编号 N 与节点圆点均随全局显示比例缩放）
      var nodeROn3 = _H.clamp(3 * dotK3, 1.8, 7.5);
      var nodeROff3 = _H.clamp(2 * dotK3, 1.2, 5.5);
      var nodeSelR3 = _H.clamp((isMain ? 6 : 5) * dotK3, 3.5, 14);
      var idOff3 = Math.max(4, Math.round(nodeROn3 + 2));
      _H.model.nodes.forEach(function (n, i) {
        var on = nodeVis3(n.x, n.y, _H.nz(n));
        if (!on && (isSlice3 || isoStoryRange3)) { return; }
        var sel = !!_H.selNodes[n.id];
        var dimN3 = (spaceLock3 && !isSpaceNode3(n.id)) || (specialMode3 && !sel);
        if (dimN3) { ctx.save(); ctx.globalAlpha = (spaceLock3 && !isSpaceNode3(n.id)) ? SPACE_DIM_NODE : L4_DIM_NODE; }
        if ((!nodesDepthSorted3 && _H.D.showNodes !== false) || sel) {
          ctx.beginPath(); ctx.arc(PX(i), PY(i), on ? nodeROn3 : nodeROff3, 0, Math.PI * 2);
          ctx.fillStyle = sel ? "#f5d08a" : (on ? "#ffffff" : "rgba(200,212,238,0.5)");
          ctx.fill();
          ctx.strokeStyle = sel ? "#ff9f43" : (on ? _H.TH().support : "rgba(120,140,180,0.4)");
          ctx.lineWidth = sel ? 1.6 : 1;
          ctx.stroke();
        }
        if (sel) {
          ctx.strokeStyle = "#ff9f43"; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(PX(i), PY(i), nodeSelR3, 0, Math.PI * 2); ctx.stroke();
        }
        if (_H.isIdTypeOn("node") && !dimN3) {
          ctx.fillStyle = _H.TH().idText; ctx.font = idFont3 + "px Segoe UI"; ctx.textAlign = "left";
          ctx.fillText("N" + n.id, PX(i) + idOff3, PY(i) - idOff3);
        }
        if (dimN3) { ctx.restore(); }
      });
      // 待创建杆件起点 / 待创建面多边形预览（2D 与 3D 统一）
      if (_H.pendingMember !== null && id2i[_H.pendingMember] !== undefined) {
        var pmi = id2i[_H.pendingMember];
        ctx.save();
        ctx.strokeStyle = "#ff9f43"; ctx.lineWidth = 2.2;
        ctx.beginPath(); ctx.arc(PX(pmi), PY(pmi), _H.clamp((isMain ? 8 : 6) * dotK3, 4.5, 18), 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
      if (_H.pendingArea && _H.pendingArea.length) {
        ctx.save();
        ctx.strokeStyle = "#ff9f43"; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
        ctx.beginPath();
        var paStarted = false;
        _H.pendingArea.forEach(function (nid) {
          var pi = id2i[nid]; if (pi === undefined) { return; }
          var px = PX(pi), py = PY(pi);
          if (paStarted) { ctx.lineTo(px, py); } else { ctx.moveTo(px, py); paStarted = true; }
          ctx.fillStyle = "#ff9f43"; ctx.fillRect(px - 3, py - 3, 6, 6);
        });
        if (paStarted) { ctx.stroke(); }
        ctx.setLineDash([]);
        ctx.restore();
      }
      // 杆件编号 M（按梁/柱编号开关过滤；切片窗只标本平面杆件）
      if (_H.isIdTypeOn("beam") || _H.isIdTypeOn("col")) {
        ctx.fillStyle = _H.TH().memId || _H.TH().idText; ctx.font = idFont3 + "px Segoe UI"; ctx.textAlign = "center";
        (_H.model.members || []).forEach(function (m) {
          var mkId = (_H.secKindOfMember(m) === "col") ? "col" : "beam";
          if (!_H.isIdTypeOn(mkId)) { return; }
          if (spaceLock3 && !isSpaceMem3(m.id)) { return; }
          var ia = id2i[m.a], ib = id2i[m.b];
          if (ia === undefined || ib === undefined) { return; }
          var lx = (PX(ia) + PX(ib)) / 2, ly = (PY(ia) + PY(ib)) / 2 - 4;
          if (isSlice3) {
            var vv = visMember3(m);
            if (vv === 0) { return; }
            if (vv === 1) {
              var pvL = kind === "plan" ? (_H.D.planeZ || 0) : kind === "secX" ? (_H.D.secY0 || 0) : (_H.D.secX0 || 0);
              var gA = (hasAna3 && _H.ana.idx && _H.ana.idx[m.a] !== undefined) ? anaP3(_H.ana.idx[m.a], defAmpB) : null;
              var gB = (hasAna3 && _H.ana.idx && _H.ana.idx[m.b] !== undefined) ? anaP3(_H.ana.idx[m.b], defAmpB) : null;
              var nAm = _H.nodeById(m.a), nBm = _H.nodeById(m.b);
              if (gA && gB) {
                var c3A = kind === "plan" ? gA[2] : kind === "secX" ? gA[1] : gA[0];
                var c3B = kind === "plan" ? gB[2] : kind === "secX" ? gB[1] : gB[0];
                var ddA = c3A - pvL, ddB = c3B - pvL, cut = null;
                if (ddA * ddB <= 0 && (Math.abs(ddA) + Math.abs(ddB)) > 1e-12) {
                  var tL = Math.abs(ddA) / (Math.abs(ddA) + Math.abs(ddB));
                  cut = [gA[0] + (gB[0] - gA[0]) * tL, gA[1] + (gB[1] - gA[1]) * tL, gA[2] + (gB[2] - gA[2]) * tL];
                } else if (nAm && nBm) {
                  var c0A = kind === "plan" ? _H.nz(nAm) : kind === "secX" ? nAm.y : nAm.x;
                  var c0B = kind === "plan" ? _H.nz(nBm) : kind === "secX" ? nBm.y : nBm.x;
                  if (Math.abs(c0A - pvL) <= sliceEps3()) { cut = gA; }
                  else if (Math.abs(c0B - pvL) <= sliceEps3()) { cut = gB; }
                }
                if (!cut) { return; }
                var sc = scr3(cut); lx = sc[0]; ly = sc[1] - 4;
              }
            }
          }
          ctx.fillText("M" + m.id, lx, ly);
        });
      }
      // 选中杆件深色覆盖（与 2D 同色，四个窗口都画 —— 3D 拉伸开启时已由拉伸体自身边色/填色高亮，不再叠画中心线）
      if (selSegs3.length) {
        ctx.strokeStyle = "rgba(4,7,16,0.18)";
        ctx.fillStyle = "rgba(4,7,16,0.18)";
        ctx.lineWidth = isMain ? 5 : 3.5;
        if (!_H.D.showExtrude) {
          ctx.beginPath();
          selSegs3.forEach(function (s) { if (!s.dot) { ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); } });
          ctx.stroke();
        }
        selSegs3.forEach(function (s) {
          if (s.dot) { ctx.beginPath(); ctx.arc(s.x, s.y, isMain ? 5 : 4, 0, Math.PI * 2); ctx.fill(); }
        });
      }
      // 极值标记（与 2D 同开关 showExtreme、同配色；位移极值用 DCV；圆点与字号随全局显示比例缩放）
      var exFont3 = +(_H.clamp(9 * gScale, 5.5, 32)).toFixed(1);
      var exDotR3 = _H.clamp(4 * dotK3, 2.5, 11);
      if (_H.D.showExtreme && _H.D.view !== "model" && _H.D.view !== "design" && !_glFastDrag3) {
        function marker3(x, y, color, label) {
          ctx.fillStyle = color;
          ctx.beginPath(); ctx.arc(x, y, exDotR3, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.2; ctx.stroke();
          if (label && isMain) { tag(ctx, label, x + Math.round(exDotR3 + 3), y - Math.round(exFont3 * 0.65), exFont3, color); }
        }
        if (isForce3) {
          var m3Lab = (is3dDim || st3b === 6) ? "M3 " : "M ";
          if (_H.D.showMoment && peakM3 && peakM3.v > 0) { marker3(peakM3.x, peakM3.y, "#ff8080", m3Lab + _H.momO(peakM3.v).toFixed(1)); }
          if (_H.D.showMoment && peakMy3 && peakMy3.v > 0) { marker3(peakMy3.x, peakMy3.y, "#ffa040", "M2 " + _H.momO(peakMy3.v).toFixed(1)); }
          if (_H.D.showShear && peakV3 && peakV3.v > 0) { marker3(peakV3.x, peakV3.y, "#4fd1ff", "V" + _H.fO(peakV3.v).toFixed(1)); }
          if (_H.D.showAxial && peakN3 && peakN3.v > 0) { marker3(peakN3.x, peakN3.y, "#63e06a", "N" + _H.fO(peakN3.v).toFixed(1)); }
        }
        if (_H.DCV && _H.DCV.length && hasAna3) {
          var maxD3 = null, minD3 = null, gi;
          for (gi = 0; gi < _H.DCV.length; gi++) {
            if (isSlice3) {
              var pb = anaP3(gi, 0);
              if (!pb || !nodeVis3(pb[0], pb[1], pb[2])) { continue; }
            }
            var vgi = _H.DCV[gi];
            if (!isFinite(vgi)) { continue; }
            if (!maxD3 || vgi > maxD3.v) { maxD3 = { v: vgi, p: anaP3(gi, defAmpB) }; }
            if (!minD3 || vgi < minD3.v) { minD3 = { v: vgi, p: anaP3(gi, defAmpB) }; }
          }
          // 纳入杆件跨内解析位移极值（NSUB=1 时精准标出跨中最大挠度位置）
          if (_H.D.view === "disp" && elems3 && elems3.length && window.FrameSolver && typeof FrameSolver.evalElemDisp === "function") {
            elems3.forEach(function (el) {
              var mE = el.member || _H.memberById(el.key);
              if (mE && visMember3(mE) !== 2) { return; }
              var AUe = anaP3(el.a, 0), BUe = anaP3(el.b, 0);
              if (!AUe || !BUe) { return; }
              for (var sk = 1; sk <= 3; sk++) {
                var xiK = sk * 0.25;
                var dvK = FrameSolver.evalElemDisp(_H.ana, el, el.Lsub * xiK);
                var vK = (_H.D.dispVar === "ux" ? dvK[0] : _H.D.dispVar === "uy" ? dvK[1] : _H.D.dispVar === "uz" ? dvK[2] : Math.hypot(dvK[0], dvK[1], dvK[2])) * 1000;
                var pK = [
                  AUe[0] + (BUe[0] - AUe[0]) * xiK + dvK[0] * defAmpB,
                  AUe[1] + (BUe[1] - AUe[1]) * xiK + dvK[1] * defAmpB,
                  AUe[2] + (BUe[2] - AUe[2]) * xiK + dvK[2] * defAmpB
                ];
                if (!maxD3 || vK > maxD3.v) { maxD3 = { v: vK, p: pK }; }
                if (!minD3 || vK < minD3.v) { minD3 = { v: vK, p: pK }; }
              }
            });
          }
          if (maxD3 && maxD3.p) { var sM = scr3(maxD3.p); marker3(sM[0], sM[1], "#ff5252", maxD3.v.toFixed(2) + "mm"); }
          if (minD3 && minD3.p && (!maxD3 || Math.abs(minD3.v - maxD3.v) > 1e-6)) { var sm = scr3(minD3.p); marker3(sm[0], sm[1], "#3aa0ff", minD3.v.toFixed(2) + "mm"); }
        }
      }
      // 位移数值标注（主窗，与内力值同理支持碰撞避让；显示节点与跨中峰值 mm 值）
      if (isMain && _H.D.view === "disp" && _H.D.showDispVals && hasAna3 && _H.DCV && _H.DCV.length && !_glFastDrag3) {
        var dvFont = +(_H.clamp(9 * gScale, 6, 30)).toFixed(1);
        var dvGap = Math.max(12, Math.round(dvFont * 1.32));
        var dvPrefix = _H.D.dispVar === "ux" ? "Ux " : _H.D.dispVar === "uy" ? "Uy " : _H.D.dispVar === "uz" ? "Uz " : "";
        var dispTags = [];
        (_H.model.nodes || []).forEach(function (n) {
          if (isSlice3 && !nodeVis3(n.x, n.y, _H.nz(n))) { return; }
          var ai = _H.ana.idx ? _H.ana.idx[n.id] : undefined;
          if (ai === undefined || !isFinite(_H.DCV[ai])) { return; }
          var val = _H.DCV[ai];
          if (Math.abs(val) < 1e-4) { return; }
          var pD = anaP3(ai, defAmpB);
          if (!pD) { return; }
          var scD = scr3(pD);
          dispTags.push({ x: scD[0], y: scD[1] - Math.max(8, dvFont * 0.9), txt: dvPrefix + val.toFixed(2), prio: Math.abs(val), color: _H.D.light ? "#0f4c81" : "#e6f2ff" });
        });
        // 若杆件跨中挠度明显大于两端节点，也补标跨中峰值
        if (elems3 && elems3.length && window.FrameSolver && typeof FrameSolver.evalElemDisp === "function") {
          elems3.forEach(function (el) {
            var mE = el.member || _H.memberById(el.key);
            if (mE && visMember3(mE) !== 2) { return; }
            var AUe = anaP3(el.a, 0), BUe = anaP3(el.b, 0);
            if (!AUe || !BUe) { return; }
            var dvMid = FrameSolver.evalElemDisp(_H.ana, el, el.Lsub * 0.5);
            var vMid = (_H.D.dispVar === "ux" ? dvMid[0] : _H.D.dispVar === "uy" ? dvMid[1] : _H.D.dispVar === "uz" ? dvMid[2] : Math.hypot(dvMid[0], dvMid[1], dvMid[2])) * 1000;
            var endMax = Math.max(Math.abs(_H.DCV[el.a] || 0), Math.abs(_H.DCV[el.b] || 0));
            if (Math.abs(vMid) > Math.max(0.01, endMax * 1.12)) {
              var pM = [
                (AUe[0] + BUe[0]) * 0.5 + dvMid[0] * defAmpB,
                (AUe[1] + BUe[1]) * 0.5 + dvMid[1] * defAmpB,
                (AUe[2] + BUe[2]) * 0.5 + dvMid[2] * defAmpB
              ];
              var scM = scr3(pM);
              dispTags.push({ x: scM[0], y: scM[1] - Math.max(8, dvFont * 0.9), txt: dvPrefix + vMid.toFixed(2), prio: Math.abs(vMid) * 1.1, color: _H.D.light ? "#9a3412" : "#ffd166" });
            }
          });
        }
        // 按绝对值从大到小优先保留，碰撞避让并限制单屏最多 80 条防遮挡
        try { ctx.font = "600 " + dvFont + "px Segoe UI, Microsoft YaHei"; } catch (eFd) {}
        dispTags.sort(function (a, b) { return b.prio - a.prio; });
        if (dispTags.length > 80) { dispTags.length = 80; }
        dispTags.forEach(function (tg) {
          try { tg._w = ctx.measureText(tg.txt).width; } catch (eMd) { tg._w = tg.txt.length * dvFont * 0.62; }
        });
        var placedD = [];
        dispTags.forEach(function (tg) {
          var overlap = false;
          for (var pi = 0; pi < placedD.length; pi++) {
            var q = placedD[pi];
            if (Math.abs(tg.y - q.y) < dvGap && Math.abs(tg.x - q.x) < (tg._w + q._w) / 2 + 5) {
              overlap = true;
              break;
            }
          }
          if (!overlap && tg.x > 12 && tg.x < cw - 12 && tg.y > 10 && tg.y < ch - 8) {
            placedD.push(tg);
            tag(ctx, tg.txt, tg.x, tg.y, dvFont, tg.color);
          }
        });
      }
      // —— 3D 补充显示（与 2D 同开关）：材料/截面、壳梁柱、剖面、定位点、设计、面应力极值 ——
      (function () {
        function mid3Of(m) {
          var A = _H.nodeById(m.a), B = _H.nodeById(m.b);
          if (!A || !B) { return null; }
          var ai = (hasAna3 && _H.ana.idx) ? _H.ana.idx[m.a] : undefined;
          var bi = (hasAna3 && _H.ana.idx) ? _H.ana.idx[m.b] : undefined;
          var pA = (ai !== undefined) ? (anaP3(ai, defAmpB) || [A.x, A.y, _H.nz(A)]) : [A.x, A.y, _H.nz(A)];
          var pB = (bi !== undefined) ? (anaP3(bi, defAmpB) || [B.x, B.y, _H.nz(B)]) : [B.x, B.y, _H.nz(B)];
          var sA = scr3(pA), sB = scr3(pB);
          var dx = sB[0] - sA[0], dy = sB[1] - sA[1];
          return { x: (sA[0] + sB[0]) / 2, y: (sA[1] + sB[1]) / 2, ax: sA[0], ay: sA[1], bx: sB[0], by: sB[1], dx: dx, dy: dy, len: Math.hypot(dx, dy) };
        }
        // 设计视图（主窗与各小窗均显示设计信息：钢构件稳定应力比/长细比 + 混凝土配筋/轴压比/挠度裂缝）
        if (_H.D.view === "design" && typeof _H.designRes !== "undefined" && _H.designRes) {
          ctx.save();
          var dsFont3 = isMain
            ? +(_H.clamp(10 * gScale * _H.symScale("designText"), 5, 38)).toFixed(1)
            : +(_H.clamp(8 * gScale * _H.symScale("designText"), 4.5, 26)).toFixed(1);
          var dsFontSm = isMain
            ? +(_H.clamp(dsFont3 * 0.88, 4.5, 34)).toFixed(1)
            : +(_H.clamp(dsFont3 * 0.85, 4.0, 22)).toFixed(1);
          var isPerspD = is3dDim && kind === "persp";
          var dMode3 = _H.D.designMode || "rebar";
          // 钢结构项目（门刚/多高层钢框架/空间钢构）：第二显示模式「实配钢筋」语义切换为「计算长度」
          var steelProj3 = isSteelDesignProject();
          var lenMode3 = (dMode3 === "real" && steelProj3);
          // 面内/面外计算长度文本：l0 单位 m，括号内为计算长度系数 μ
          function steelLenPair3(r) {
            var e = r && r.effLen;
            if (!e || !isFinite(e.l0x) || e.l0x <= 0) { return null; }
            var lx = Number(e.l0x), ly = Number(e.l0y);
            var mx = isFinite(e.muX) ? Number(e.muX) : 1;
            var my = isFinite(e.muY) ? Number(e.muY) : (isFinite(ly) && lx > 0 ? ly / lx : 1);
            var inTxt = "面内 " + lx.toFixed(2) + "m(" + mx.toFixed(2) + ")";
            var outTxt = (isFinite(ly) && ly > 0) ? ("面外 " + ly.toFixed(2) + "m(" + my.toFixed(2) + ")") : "面外 —";
            return [inTxt, outTxt];
          }
          var okC3 = _H.D.light ? "#15803d" : "#63e06a";
          var gC3 = _H.D.light ? "#0369a1" : "#60a5fa";
          var warnC3 = _H.D.light ? "#b45309" : "#ffd166";
          var failC3 = "#ef4444";
          outlineForText(ctx);
          (_H.model.members || []).forEach(function (m) {
            if (m.isWallEmbed) { return; }
            var mid = mid3Of(m);
            if (!mid || mid.len < 2) { return; }
            if (isSlice3 && visMember3(m) === 0) { return; }
            var r = _H.designRes.members[m.id];
            if (!r) { return; }
            var isSelM = !!(_H.selMembers && _H.selMembers[m.id]);
            var isSteelM = r.type === "steel";
            if (!isMain && r.ok && !isSelM && mid.len < (isPerspD ? 16 : 14)) { return; }
            if (isPerspD && isSteelM && r.ok && !isSelM && mid.len < (isMain ? 10 : 16)) { return; }
            if (isPerspD && !isSteelM && r.ok && !isSelM && mid.len < (isMain ? 24 : 34)) { return; }
            var pi = r.planInfo || null;
            var colMain = r.ok ? okC3 : failC3;
            var cww = cw || 800;

            if (isPerspD) {
              if (isSteelM) {
                // 3D 空间钢构件（钢柱 4 值：强度/面内稳定/面外稳定/长细比；钢梁 3 值：强度/面内稳定/面外稳定），分项独立着色
                var eStr3 = (pi && isFinite(pi.etaStrength)) ? pi.etaStrength : (Number(r.etaStrength || r.ratio) || 0);
                var stEta3 = (pi && isFinite(pi.etaStab)) ? pi.etaStab : (Number(r.etaStab || r.ratio) || 0);
                var strOk3 = pi && pi.strengthOk !== undefined ? !!pi.strengthOk : (eStr3 <= 1.0 + 1e-6);
                var stabOk3 = pi && pi.stabOk !== undefined ? !!pi.stabOk : (stEta3 <= 1.0 + 1e-6);
                var lamOk3 = !(pi && pi.lamOk === false);
                var strLn3 = (strOk3 ? "" : "✘") + ((pi && pi.strLabel) || ("强" + eStr3.toFixed(2)));
                var sLn1 = (stabOk3 ? "" : "✘") + ((pi && pi.stabLabel) || ((pi && pi.stabShort) || ("稳" + stEta3.toFixed(2))));
                var sLn2 = (isMain || mid.len >= 30) ? ((pi && pi.lamLabel) ? ((lamOk3 ? "" : "✘") + pi.lamLabel) : "") : "";
                var strCol3 = !strOk3 ? failC3 : (eStr3 > 0.90 ? warnC3 : (isSelM ? (_H.D.light ? "#1d4ed8" : "#93c5fd") : okC3));
                var stCol = !stabOk3 ? failC3 : (stEta3 > 0.90 ? warnC3 : (isSelM ? (_H.D.light ? "#1d4ed8" : "#93c5fd") : okC3));
                var lamCol = !lamOk3 ? failC3 : gC3;
                var lenPairP = lenMode3 ? steelLenPair3(r) : null;
                if (lenPairP) {
                  strLn3 = lenPairP[0]; sLn1 = lenPairP[1]; sLn2 = "";
                  strCol3 = stCol = lamCol = r.ok ? (_H.D.light ? "#1d4ed8" : "#93c5fd") : failC3;
                }
                var lhS3 = dsFontSm + 2;
                ctx.textAlign = "center"; ctx.textBaseline = "middle";
                ctx.font = "700 " + dsFont3 + "px Segoe UI, Microsoft YaHei";
                var twS1 = Math.max(ctx.measureText(strLn3).width, ctx.measureText(sLn1).width);
                var pxS = _H.clamp(mid.x, twS1 / 2 + 4, cww - twS1 / 2 - 4);
                var pyStr = mid.y - (sLn2 ? lhS3 : Math.round(dsFont3 * 0.6));
                ctx.fillStyle = strCol3;
                ctx.strokeText(strLn3, pxS, pyStr); ctx.fillText(strLn3, pxS, pyStr);
                ctx.fillStyle = stCol;
                ctx.strokeText(sLn1, pxS, pyStr + lhS3); ctx.fillText(sLn1, pxS, pyStr + lhS3);
                if (sLn2) {
                  ctx.font = "600 " + dsFontSm + "px Segoe UI, Microsoft YaHei";
                  ctx.fillStyle = lamCol;
                  ctx.strokeText(sLn2, pxS, pyStr + lhS3 * 2); ctx.fillText(sLn2, pxS, pyStr + lhS3 * 2);
                }
                return;
              }
              // 3D 透视混凝土构件：与 PKPM/YJK 统一的紧凑格式（梁：上 xx-xx-xx / 下 xx-xx-xx / 箍 G加密-非加密；柱：Uc As / G加密-非加密）
              var colP = r.ok ? (isSelM ? (_H.D.light ? "#1d4ed8" : "#93c5fd") : okC3) : failC3;
              var colPSub = r.ok ? gC3 : failC3;
              var fmt3P = function (arr) { return arr.map(function (v) { return Number(v || 0).toFixed(1); }).join("-"); };
              var pLn1 = "", pLn2 = "", pLn3 = "";
              var pCol1 = colP, pCol2 = colP, pCol3 = colPSub;
              var failPref = !r.ok ? "✘" : "";
              if (dMode3 === "info") {
                var briefP = (!r.ok && window.FrameOverallReport) ? FrameOverallReport.memberFailBrief(r) : "";
                pLn1 = (r.ok ? "✔" : "✘") + "M" + m.id + (briefP ? " " + briefP : (pi && isFinite(pi.maxEta) ? (" η=" + pi.maxEta.toFixed(2)) : ""));
                if (r.kind === "col" || r.kind === "brace") {
                  if (pi && isFinite(pi.muN)) { pLn2 = "Uc=" + pi.muN.toFixed(2) + "/" + pi.muNLim.toFixed(2); pCol2 = (pi.muN > pi.muNLim ? failC3 : gC3); }
                }
              } else if (r.kind === "col" || r.kind === "brace") {
                if (dMode3 === "real") {
                  pLn1 = failPref + ((pi && pi.cornerText) ? ("角" + pi.cornerText + (pi.sideText ? " " + pi.sideText : "")) : ((r.cage && r.cage.text) || ("M" + m.id)));
                  pLn2 = (pi && pi.stirrupText) || "";
                  pCol1 = r.ok ? (isSelM ? (_H.D.light ? "#1d4ed8" : "#93c5fd") : (_H.D.light ? "#1b4fb0" : "#f2f3f7")) : failC3;
                  pCol2 = colPSub;
                } else if (dMode3 === "crack") {
                  pLn1 = failPref + "Uc=" + ((pi && isFinite(pi.muN)) ? pi.muN.toFixed(2) : "—");
                  if (pi && isFinite(pi.etaPmm)) { pLn2 = "η=" + pi.etaPmm.toFixed(2); pCol2 = (pi.etaPmm > 1 ? failC3 : warnC3); }
                } else {
                  var u3 = (pi && isFinite(pi.muN)) ? ("Uc=" + pi.muN.toFixed(2)) : "";
                  var a3 = (pi && isFinite(pi.asTotCm2)) ? ("As=" + pi.asTotCm2.toFixed(1)) : (r.yjkTop || "");
                  pLn1 = failPref + ((u3 && a3) ? (u3 + " " + a3) : (u3 || a3 || ("M" + m.id)));
                  pLn2 = (pi && pi.gText) || r.yjkG || "";
                  pCol2 = colPSub;
                }
              } else {
                if (dMode3 === "real") {
                  var pf3 = (pi && pi.pingfa) || r.pingfa || null;
                  if (pf3) {
                    pLn1 = failPref + pf3.contLine;
                    var pf3In = [];
                    if (pf3.leftTop) { pf3In.push("左" + pf3.leftTop); }
                    if (pf3.midTop) { pf3In.push("上" + pf3.midTop); }
                    if (pf3.midBot) { pf3In.push("下" + pf3.midBot); }
                    if (pf3.rightTop) { pf3In.push("右" + pf3.rightTop); }
                    pLn2 = pf3In.join(" ");
                    pLn3 = [pf3.stirrup, pf3.extraLine].filter(Boolean).join(" ");
                  } else {
                    pLn1 = failPref + ((pi && Array.isArray(pi.topBars3) && pi.topBars3.length) ? pi.topBars3.filter(Boolean).join("/") : (r.asRealTop ? (r.asRealTop.shortText || r.asRealTop.text) : "—"));
                    pLn2 = (pi && Array.isArray(pi.botBars3) && pi.botBars3.length) ? pi.botBars3.filter(Boolean).join("/") : (r.asRealBot ? (r.asRealBot.shortText || r.asRealBot.text) : "—");
                    pLn3 = [(pi && pi.stirrupText) || "", (pi && pi.waistText) || ""].filter(Boolean).join(" ");
                  }
                  pCol1 = r.ok ? (isSelM ? (_H.D.light ? "#1d4ed8" : "#93c5fd") : (_H.D.light ? "#1b4fb0" : "#f2f3f7")) : failC3;
                  pCol2 = r.ok ? (_H.D.light ? "#0f766e" : "#5eead4") : failC3;
                } else if (dMode3 === "crack") {
                  pLn1 = failPref + "f=" + (isFinite(r.defl) ? r.defl.toFixed(1) : "—") + "/" + (isFinite(r.deflAllow) ? r.deflAllow.toFixed(1) : "—");
                  pLn2 = "w=" + (isFinite(r.crack) ? r.crack.toFixed(2) : "—") + "/" + (isFinite(r.crackAllow) ? r.crackAllow.toFixed(2) : "—");
                  pCol1 = r.ok ? warnC3 : failC3; pCol2 = pCol1;
                } else {
                  var pref3 = failPref + ((pi && pi.isCoupling) ? "LL " : "");
                  pLn1 = pref3 + ((pi && Array.isArray(pi.asTop3Cm2)) ? fmt3P(pi.asTop3Cm2) : (r.yjkTop || ("M" + m.id)));
                  pLn2 = (pi && Array.isArray(pi.asBot3Cm2)) ? fmt3P(pi.asBot3Cm2) : (r.yjkBot || "");
                  var pAux = [];
                  if (pi && pi.gText) { pAux.push(pi.gText); }
                  else if (r.yjkG) { pAux.push(r.yjkG); }
                  if (pi && pi.torsionCm2 > 0.05) { pAux.push(pi.waistText || ("N" + pi.torsionCm2.toFixed(1))); }
                  pLn3 = pAux.join(" ");
                }
              }
              ctx.textAlign = "center"; ctx.textBaseline = "middle";
              var pxP = _H.clamp(mid.x, 36, cww - 36);
              var lhP = dsFont3 + 1.5;
              if (pLn1) {
                ctx.font = "700 " + dsFont3 + "px Segoe UI, Microsoft YaHei";
                ctx.fillStyle = pCol1;
                ctx.strokeText(pLn1, pxP, mid.y - Math.round(dsFont3 * 0.85));
                ctx.fillText(pLn1, pxP, mid.y - Math.round(dsFont3 * 0.85));
              }
              if (pLn2 && (isMain || mid.len >= 22 || !r.ok || isSelM)) {
                ctx.font = "600 " + ((r.kind === "col" || r.kind === "brace") ? dsFontSm : dsFont3) + "px Segoe UI, Microsoft YaHei";
                ctx.fillStyle = pCol2;
                ctx.strokeText(pLn2, pxP, mid.y + Math.round(dsFont3 * 0.85));
                ctx.fillText(pLn2, pxP, mid.y + Math.round(dsFont3 * 0.85));
              }
              if (pLn3 && (isMain || mid.len >= 28 || !r.ok || isSelM)) {
                ctx.font = "600 " + dsFontSm + "px Segoe UI, Microsoft YaHei";
                ctx.fillStyle = pCol3;
                ctx.strokeText(pLn3, pxP, mid.y + Math.round(dsFont3 * 0.85 + lhP));
                ctx.fillText(pLn3, pxP, mid.y + Math.round(dsFont3 * 0.85 + lhP));
              }
              return;
            }

            var steep = Math.abs(mid.dy) > Math.abs(mid.dx) * 1.2;
            if (r.type === "steel") {
              // PKPM 风格分项独立着色：钢柱 4 个值（强度、面内稳定、面外稳定、长细比 λx/λy），钢梁 3 个值（强度、面内稳定、面外稳定）
              var eStrO = (pi && isFinite(pi.etaStrength)) ? pi.etaStrength : (Number(r.etaStrength || r.ratio) || 0);
              var eStabO = (pi && isFinite(pi.etaStab)) ? pi.etaStab : (Number(r.etaStab || r.ratio) || 0);
              var strOkO = (pi && pi.strengthOk !== undefined) ? !!pi.strengthOk : (eStrO <= 1.0 + 1e-6);
              var stabOkO = (pi && pi.stabOk !== undefined) ? !!pi.stabOk : (eStabO <= 1.0 + 1e-6);
              var lamOkO = !(pi && pi.lamOk === false);
              var strLblO = (strOkO ? "" : "✘") + ((pi && pi.strLabel) || ("强" + eStrO.toFixed(2)));
              var stabLblO = (stabOkO ? "" : "✘") + ((pi && pi.stabLabel) || ("稳" + eStabO.toFixed(2)));
              var sHeadO = (dMode3 === "info") ? ((r.ok ? "✔" : "✘") + "M" + m.id + " " + strLblO) : strLblO;
              var sBotO = (pi && pi.lamLabel) ? ((lamOkO ? "" : "✘") + pi.lamLabel) : "";
              var strColO = !strOkO ? failC3 : (eStrO > 0.90 ? warnC3 : okC3);
              var sColO = !stabOkO ? failC3 : (eStabO > 0.90 ? warnC3 : okC3);
              var lColO = !lamOkO ? failC3 : gC3;
              var lenPairO = lenMode3 ? steelLenPair3(r) : null;
              if (lenPairO) {
                sHeadO = lenPairO[0]; stabLblO = lenPairO[1]; sBotO = "";
                strColO = sColO = lColO = r.ok ? (_H.D.light ? "#1d4ed8" : "#93c5fd") : failC3;
              }
              var lhO = dsFontSm + 2;
              ctx.textAlign = steep ? "left" : "center"; ctx.textBaseline = "middle";
              var sx0 = steep ? _H.clamp(mid.x + 8, 4, cww - 100) : _H.clamp(mid.x, 42, cww - 42);
              var showLamO = !!(sBotO && (isMain || mid.len >= 28));
              var syTopO = steep ? (mid.y - (showLamO ? lhO : lhO * 0.5)) : (mid.y - Math.round(dsFont3 * 1.1) - (showLamO ? lhO * 0.5 : 0));
              ctx.font = "700 " + dsFont3 + "px Segoe UI, Microsoft YaHei";
              ctx.fillStyle = strColO;
              ctx.strokeText(sHeadO, sx0, syTopO); ctx.fillText(sHeadO, sx0, syTopO);
              ctx.fillStyle = sColO;
              ctx.strokeText(stabLblO, sx0, syTopO + lhO); ctx.fillText(stabLblO, sx0, syTopO + lhO);
              if (showLamO) {
                ctx.font = "600 " + dsFontSm + "px Segoe UI, Microsoft YaHei";
                ctx.fillStyle = lColO;
                ctx.strokeText(sBotO, sx0, syTopO + lhO * 2); ctx.fillText(sBotO, sx0, syTopO + lhO * 2);
              }
              return;
            }

            if (steep || r.kind === "col" || r.kind === "brace") {
              // 立面柱/斜撑：右向叠放多行（轴压比 Uc / 纵筋 As 或角边实配 / 箍筋）
              var cLines = [];
              if (dMode3 === "info") {
                var bCol = (!r.ok && window.FrameOverallReport) ? FrameOverallReport.memberFailBrief(r) : "";
                cLines.push({ t: (r.ok ? "✔" : "✘") + "M" + m.id + (bCol ? " " + bCol : ""), c: colMain });
                if (pi && isFinite(pi.muN)) { cLines.push({ t: "Uc=" + pi.muN.toFixed(2) + "/" + pi.muNLim.toFixed(2), c: (pi.muN > pi.muNLim ? failC3 : gC3) }); }
              } else if (dMode3 === "real") {
                if (pi && pi.cornerText) { cLines.push({ t: "角" + pi.cornerText + (pi.sideText ? " " + pi.sideText : ""), c: r.ok ? (_H.D.light ? "#1b4fb0" : "#f2f3f7") : failC3 }); }
                else if (r.cage && r.cage.text) { cLines.push({ t: r.cage.text, c: r.ok ? (_H.D.light ? "#1b4fb0" : "#f2f3f7") : failC3 }); }
                if (pi && pi.stirrupText) { cLines.push({ t: pi.stirrupText, c: gC3 }); }
              } else if (dMode3 === "crack") {
                cLines.push({ t: "Uc=" + ((pi && isFinite(pi.muN)) ? pi.muN.toFixed(2) : "—"), c: colMain });
                if (pi && isFinite(pi.etaPmm)) { cLines.push({ t: "η=" + pi.etaPmm.toFixed(2), c: (pi.etaPmm > 1 ? failC3 : warnC3) }); }
              } else {
                var ucTxt = (pi && isFinite(pi.muN)) ? ("Uc=" + pi.muN.toFixed(2)) : "";
                var asTxt = (pi && isFinite(pi.asTotCm2)) ? ("As=" + pi.asTotCm2.toFixed(1)) : (r.yjkTop || "");
                if (ucTxt) { cLines.push({ t: ucTxt + (asTxt ? " " + asTxt : ""), c: colMain }); }
                else if (asTxt) { cLines.push({ t: asTxt, c: colMain }); }
                if (pi && pi.gText) { cLines.push({ t: pi.gText, c: gC3 }); }
              }
              ctx.textAlign = "left"; ctx.textBaseline = "middle";
              var lhC = dsFontSm + 2;
              var startYC = mid.y - ((cLines.length - 1) * lhC) / 2;
              var baseXC = _H.clamp(mid.x + 7, 4, cww - 84);
              cLines.forEach(function (ln, li) {
                ctx.font = (li === 0 ? "700 " : "600 ") + (li === 0 ? dsFont3 : dsFontSm) + "px Segoe UI, Microsoft YaHei";
                ctx.fillStyle = ln.c;
                ctx.strokeText(ln.t, baseXC, startYC + li * lhC);
                ctx.fillText(ln.t, baseXC, startYC + li * lhC);
              });
              return;
            }

            // 立面水平/斜梁（含连梁）：上铁（梁上）、下铁（梁下）、箍筋+抗扭腰筋/连梁对角斜筋（外行）
            var topTxt = "", botTxt = "", auxTxt = "";
            var topCol = colMain, botCol = colMain, auxCol = gC3;
            if (dMode3 === "info") {
              var bBm = (!r.ok && window.FrameOverallReport) ? FrameOverallReport.memberFailBrief(r) : "";
              topTxt = (r.ok ? "✔" : "✘") + (pi && pi.isCoupling ? "LL" : "M") + m.id + (bBm ? " " + bBm : "");
              botTxt = (pi && isFinite(pi.maxEta)) ? ("ηmax=" + pi.maxEta.toFixed(2)) : "";
            } else if (dMode3 === "crack") {
              topTxt = "f=" + (isFinite(r.defl) ? r.defl.toFixed(1) : "—") + "/" + (isFinite(r.deflAllow) ? r.deflAllow.toFixed(1) : "—");
              botTxt = "w=" + (isFinite(r.crack) ? r.crack.toFixed(2) : "—") + "/" + (isFinite(r.crackAllow) ? r.crackAllow.toFixed(2) : "—");
              topCol = r.ok ? warnC3 : failC3; botCol = topCol;
            } else if (dMode3 === "real") {
              var pfB3 = (pi && pi.pingfa) || r.pingfa || null;
              if (pfB3) {
                var inSitu3 = [];
                if (pfB3.leftTop) { inSitu3.push("左" + pfB3.leftTop); }
                if (pfB3.midTop) { inSitu3.push("上" + pfB3.midTop); }
                if (pfB3.midBot) { inSitu3.push("下" + pfB3.midBot); }
                if (pfB3.rightTop) { inSitu3.push("右" + pfB3.rightTop); }
                topTxt = pfB3.contLine;
                botTxt = inSitu3.join(" ");
                auxTxt = [pfB3.stirrup, pfB3.extraLine].filter(Boolean).join(" ");
                topCol = r.ok ? (_H.D.light ? "#1b4fb0" : "#f2f3f7") : failC3;
                botCol = r.ok ? (_H.D.light ? "#0f766e" : "#5eead4") : failC3;
              } else {
                topTxt = (pi && Array.isArray(pi.topBars3) && pi.topBars3.length) ? pi.topBars3.filter(Boolean).join("/") : (r.asRealTop ? r.asRealTop.text : "—");
                botTxt = (pi && Array.isArray(pi.botBars3) && pi.botBars3.length) ? pi.botBars3.filter(Boolean).join("/") : (r.asRealBot ? r.asRealBot.text : "—");
                auxTxt = [(pi && pi.stirrupText) || "", (pi && pi.waistText) || ""].filter(Boolean).join(" ");
                topCol = r.ok ? (_H.D.light ? "#1b4fb0" : "#f2f3f7") : failC3;
                botCol = topCol;
              }
            } else {
              var prefB = (pi && pi.isCoupling) ? "LL " : "";
              var fmt3 = function (arr) { return arr.map(function (v) { return Number(v || 0).toFixed(1); }).join("-"); };
              topTxt = prefB + ((pi && Array.isArray(pi.asTop3Cm2)) ? fmt3(pi.asTop3Cm2) : (r.yjkTop || ""));
              botTxt = (pi && Array.isArray(pi.asBot3Cm2)) ? fmt3(pi.asBot3Cm2) : (r.yjkBot || "");
              var auxParts = [];
              if (pi && pi.gText) { auxParts.push(pi.gText); }
              else if (r.yjkG) { auxParts.push(r.yjkG); }
              if (pi && pi.torsionCm2 > 0.05) { auxParts.push(pi.waistText || ("N" + pi.torsionCm2.toFixed(1))); }
              if (pi && pi.couplingDiag) { auxParts.push(pi.couplingDiag); }
              auxTxt = auxParts.join(" ");
            }
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            var pxB = _H.clamp(mid.x, 42, cww - 42);
            if (topTxt) {
              ctx.font = "700 " + dsFont3 + "px Segoe UI, Microsoft YaHei";
              ctx.fillStyle = topCol;
              ctx.strokeText(topTxt, pxB, mid.y - Math.round(dsFont3 * 0.95));
              ctx.fillText(topTxt, pxB, mid.y - Math.round(dsFont3 * 0.95));
            }
            if (botTxt) {
              ctx.font = "600 " + dsFont3 + "px Segoe UI, Microsoft YaHei";
              ctx.fillStyle = botCol;
              ctx.strokeText(botTxt, pxB, mid.y + Math.round(dsFont3 * 0.95));
              ctx.fillText(botTxt, pxB, mid.y + Math.round(dsFont3 * 0.95));
            }
            if (auxTxt && (isMain || mid.len >= 20)) {
              ctx.font = "600 " + dsFontSm + "px Segoe UI, Microsoft YaHei";
              ctx.fillStyle = r.ok ? auxCol : failC3;
              ctx.strokeText(auxTxt, pxB, mid.y + Math.round(dsFont3 * 2.0));
              ctx.fillText(auxTxt, pxB, mid.y + Math.round(dsFont3 * 2.0));
            }
          });
          // 立面/透视面单元（剪力墙/楼板）配筋简标
          if (_H.designRes.areas && _H.model.areas && _H.model.areas.length) {
            ctx.font = "600 " + dsFontSm + "px Segoe UI, Microsoft YaHei";
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            _H.model.areas.forEach(function (a) {
              if (hiddenAid3[a.id]) { return; }
              var ar = _H.designRes.areas[a.id];
              if (!ar) { return; }
              var isSelA = !!(_H.selAreas && _H.selAreas[a.id]);
              if (isPerspD && ar.ok && !isSelA) { return; }
              var cxA = 0, cyA = 0, cntA = 0;
              (a.nodes || []).forEach(function (nid) {
                var nd = _H.nodeById(nid); if (!nd) { return; }
                var sp = scr3([nd.x, nd.y, _H.nz(nd)]);
                cxA += sp[0]; cyA += sp[1]; cntA++;
              });
              if (!cntA) { return; }
              cxA /= cntA; cyA /= cntA;
              var api = ar.planInfo || {};
              var aTxt = (ar.kind === "wall")
                ? ((ar.ok ? "" : "✘") + (api.edgeTag || "Q") + " " + (api.horizText || "") + (isFinite(api.muN) ? (" Uc=" + api.muN.toFixed(2)) : ""))
                : ((ar.ok ? "" : "✘") + "B " + (api.specXText || (isFinite(api.asXcm2m) ? api.asXcm2m.toFixed(1) : "")));
              if (!aTxt.trim()) { return; }
              ctx.fillStyle = ar.ok ? (_H.D.light ? "#1e3a8a" : "#93c5fd") : failC3;
              ctx.strokeText(aTxt, _H.clamp(cxA, 40, (cw || 800) - 40), cyA);
              ctx.fillText(aTxt, _H.clamp(cxA, 40, (cw || 800) - 40), cyA);
            });
          }
          ctx.restore();
          ctx.textBaseline = "alphabetic";
        }
        // 材料 / 截面标注（与 2D drawMatSec 同内容，按柱/梁/墙/板/撑分项过滤；展示最终 L1⊕L2⊕L3⊕L4 合并结果，注：L4 实为处理流程）
        // 当开启「👁 构件修改」差分视图时跳过常规静态标注，避免与橙色「原值→新值」修改徽章重叠；关掉后即清晰显示最终模型
        if (_H.isModelAnnotScene() && (_H.D.showMat || _H.D.showSec) && isMain && !(l4Dim3 && l4Scope3 === "model")) {
          ctx.save();
          var fs2 = +(_H.clamp(10 * gScale * _H.symScale("designText"), 6, 38)).toFixed(1);
          ctx.font = "600 " + fs2 + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          outlineForText(ctx);
          ctx.fillStyle = _H.D.light ? "#1f3a6b" : "#ffffff";
          var cw3 = cw || 800;
          (_H.model.members || []).forEach(function (m) {
            if (m.isWallEmbed) { return; }
            if (spaceLock3 && !isSpaceMem3(m.id)) { return; }
            var parts = [];
            var mat = (typeof _H.memMat !== "undefined") ? _H.memMat[m.id] : null;
            var sec = (typeof _H.memSec !== "undefined") ? _H.memSec[m.id] : null;
            if (_H.isMatDisplayOn() && mat) {
              try {
                parts.push((typeof _H.MATERIALS !== "undefined" && _H.MATERIALS[mat.label]) ? _H.MATERIALS[mat.label].short : (mat.label || "自定义"));
                if (/^C\d/i.test(String(mat.label || ""))) {
                  var rb0 = (typeof _H.memRebar !== "undefined") ? _H.memRebar[m.id] : null;
                  parts.push((rb0 && rb0.grade) ? rb0.grade : "HRB400");
                }
              } catch (eM) {}
            }
            if (sec && _H.isSecTypeOn(_H.secKindOfMember(m))) {
              try { parts.push(typeof secShort !== "undefined" ? secShort(sec) : "截面"); } catch (eS) {}
            }
            if (!parts.length) { return; }
            var mid = mid3Of(m);
            if (!mid || mid.len < 2) { return; }
            if (isSlice3 && visMember3(m) === 0) { return; }
            var t3 = parts.join(" ");
            var tw3 = ctx.measureText(t3).width;
            var px3 = _H.clamp(mid.x, tw3 / 2 + 4, cw3 - tw3 / 2 - 4);
            var py3 = mid.y + Math.round(fs2 * 1.1);
            ctx.strokeText(t3, px3, py3);
            ctx.fillText(t3, px3, py3);
          });
          // 面单元（剪力墙 / 有限元壳楼板）材料与厚度标注
          (_H.model.areas || []).forEach(function (a) {
            if (hiddenAid3[a.id]) { return; }
            if (spaceLock3 && !isSpaceArea3(a.id)) { return; }
            var aKind = _H.secKindOfArea(a);
            var aParts = [];
            var matA = (typeof _H.areaMat !== "undefined") ? _H.areaMat[a.id] : null;
            var secA = (typeof _H.areaSec !== "undefined") ? _H.areaSec[a.id] : null;
            if (_H.isMatDisplayOn() && matA) {
              try {
                aParts.push((typeof _H.MATERIALS !== "undefined" && _H.MATERIALS[matA.label]) ? _H.MATERIALS[matA.label].short : (matA.label || "自定义"));
              } catch (eMA) {}
            }
            if (_H.isSecTypeOn(aKind)) {
              var tVal = (secA && isFinite(secA.t) && secA.t > 1e-6) ? secA.t : (aKind === "slab" ? 0.12 : 0.25);
              aParts.push((aKind === "slab" ? "h=" : "墙 t=") + Math.round(tVal * 1000));
            }
            if (!aParts.length) { return; }
            var acx = 0, acy = 0, acz = 0, an = 0;
            (a.nodes || []).forEach(function (nid) {
              var nd = _H.nodeById(nid);
              if (!nd) { return; }
              var ai3 = (hasAna3 && _H.ana.idx) ? _H.ana.idx[nid] : undefined;
              var pp = (ai3 !== undefined) ? anaP3(ai3, defAmpB) : null;
              if (pp) { acx += pp[0]; acy += pp[1]; acz += pp[2]; }
              else { acx += nd.x; acy += _H.nyo(nd); acz += _H.nv(nd); }
              an++;
            });
            if (!an) { return; }
            var ascr = scr3([acx / an, acy / an, acz / an]);
            var ta = aParts.join(" ");
            var twa = ctx.measureText(ta).width;
            var pxa = _H.clamp(ascr[0], twa / 2 + 4, cw3 - twa / 2 - 4);
            ctx.fillStyle = aKind === "wall" ? (_H.D.light ? "#9f1239" : "#fda4af") : (_H.D.light ? "#1e40af" : "#93c5fd");
            ctx.strokeText(ta, pxa, ascr[1]);
            ctx.fillText(ta, pxa, ascr[1]);
          });
          // YJK 导荷楼板（非有限元壳）在 3D 视图下的最终板厚/材质/模式标注（严格读取 L1⊕L3 编译后的 yjkSlabs3）
          if (_H.D.modelMode === "yjk" && yjkSlabs3 && yjkSlabs3.length && !spaceLock3 && (_H.isMatDisplayOn() || _H.isSecTypeOn("slab")) && (!isSlice3 || kind === "plan")) {
            ctx.fillStyle = _H.D.light ? "#1e40af" : "#93c5fd";
            var modeShort3 = { oneWayX: "[单X]", oneWayY: "[单Y]" };
            yjkSlabs3.forEach(function (ys) {
              var sParts = [];
              if (_H.isMatDisplayOn() && ys.mat) {
                try {
                  sParts.push((typeof _H.MATERIALS !== "undefined" && _H.MATERIALS[ys.mat.label]) ? _H.MATERIALS[ys.mat.label].short : (ys.mat.label || "C30"));
                } catch (eSM) {}
              }
              if (_H.isSecTypeOn("slab")) {
                var mTag = modeShort3[ys.loadMode] ? (" " + modeShort3[ys.loadMode]) : "";
                sParts.push("h=" + Math.round((ys.t || 0.12) * 1000) + mTag);
              }
              if (!sParts.length) { return; }
              var cxS = 0, cyS = 0;
              ys.pts3.forEach(function (pt) { var sp = scr3(pt); cxS += sp[0]; cyS += sp[1]; });
              cxS /= ys.pts3.length; cyS /= ys.pts3.length;
              var stxt = sParts.join(" ");
              var stw = ctx.measureText(stxt).width;
              var spx = _H.clamp(cxS, stw / 2 + 4, cw3 - stw / 2 - 4);
              ctx.strokeText(stxt, spx, cyS);
              ctx.fillText(stxt, spx, cyS);
            });
          }
          ctx.restore();
          ctx.textBaseline = "alphabetic";
        }
        // 壳梁 / 壳柱参考线（几何开关常显，内力开关在 force 视图画内力色带；投影母单元中线）
        try {
          var showB = !!_H.D.showShellBeam, showC = !!_H.D.showShellCol;
          var showBF = !!_H.D.showShellBeamF, showCF = !!_H.D.showShellColF;
          var cuts3 = (hasAna3 && _H.ana.shellCuts) || [];
          if (cuts3.length && (showB || showC || showBF || showCF)) {
            function cutOn(c) { return (c.kind === "beam") ? (showB || (_H.D.view === "force" && showBF)) : (showC || (_H.D.view === "force" && showCF)); }
            // 峰值比例：所有壳梁/壳柱参考线共用同一峰值（含框架），与 2D drawShellCutDiagrams 一致；
            // 否则各条参考线按自身 maxM 归一化会出现锯齿状弯矩
            var _scM = 0, _scV = 0, _scN = 0;
            cuts3.forEach(function (c) {
              if (!cutOn(c)) { return; }
              _scM = Math.max(_scM, c.maxM || 0); _scV = Math.max(_scV, c.maxV || 0); _scN = Math.max(_scN, c.maxN || 0);
            });
            var _scDim = Math.min(cw, ch);
            var scPeakM = Math.max(_mMax || 0, _scM, 1e-9);
            var scPeakV = Math.max(_vMax || 0, _scV, 1e-9);
            var scPeakN = Math.max(_nMax || 0, _scN, 1e-9);
            var scDscM = (0.11 * _scDim) / scPeakM * (_H.D.dscale || 1);
            var scDscV = (0.11 * _scDim) / scPeakV * (_H.D.dscale || 1);
            var scDscN = (0.11 * _scDim) / scPeakN * (_H.D.dscale || 1);
            cuts3.forEach(function (cut) {
              var on = cutOn(cut);
              if (!on) { return; }
              var a = null;
              (_H.model.areas || []).forEach(function (aa) { if (aa.id === cut.aid) { a = aa; } });
              if (!a || !a.nodes || a.nodes.length !== 4) { return; }
              if (hiddenAid3[a.id]) { return; }
              var pp = a.nodes.map(function (nid) {
                var ai = (_H.ana.idx || {})[nid];
                var q = (ai !== undefined) ? anaP3(ai, defAmpB) : null;
                if (!q) { var nd = _H.nodeById(nid); q = nd ? [nd.x, nd.y, _H.nz(nd)] : null; }
                return q ? scr3(q) : null;
              });
              if (pp.some(function (p) { return !p; })) { return; }
              var e0 = cut.kind === "beam" ? [(pp[0][0] + pp[3][0]) / 2, (pp[0][1] + pp[3][1]) / 2] : [(pp[0][0] + pp[1][0]) / 2, (pp[0][1] + pp[1][1]) / 2];
              var e1 = cut.kind === "beam" ? [(pp[1][0] + pp[2][0]) / 2, (pp[1][1] + pp[2][1]) / 2] : [(pp[3][0] + pp[2][0]) / 2, (pp[3][1] + pp[2][1]) / 2];
              ctx.save();
              ctx.strokeStyle = cut.kind === "beam" ? "#ff9f43" : "#38e1ff";
              ctx.lineWidth = isMain ? 1.8 : 1.2;
              ctx.beginPath(); ctx.moveTo(e0[0], e0[1]); ctx.lineTo(e1[0], e1[1]); ctx.stroke();
              var shFont3 = +(_H.clamp(9 * gScale, 6, 32)).toFixed(1);
              var shValFont3 = +(_H.clamp(10 * gScale, 6, 32)).toFixed(1);
              var shOffK3 = Math.max(1, gScale * 0.85);
              if (isMain) { tag(ctx, (cut.kind === "beam" ? "壳梁S" : "壳柱S") + cut.aid, (e0[0] + e1[0]) / 2, (e0[1] + e1[1]) / 2 - Math.round(shFont3 * 0.9), shFont3, ctx.strokeStyle); }
              // 内力视图：沿线画 N/V/M 色带（与 2D drawShellCutDiagrams 同一套逻辑、配色与峰值比例；
              // 投影退化为点时不画，避免出现错误图形）
              if (_H.D.view === "force" && ((cut.kind === "beam" && showBF) || (cut.kind === "col" && showCF))) {
                var pts = cut.pts || [], n = pts.length;
                var ex = e1[0] - e0[0], ey = e1[1] - e0[1], LL = Math.hypot(ex, ey);
                if (n >= 2 && LL > 1.5) {
                  var nx = -ey / LL, ny = ex / LL;
                  var bandCut = function (getV, dsc, fill, stroke) {
                    ctx.beginPath(); ctx.moveTo(e0[0], e0[1]);
                    for (var i = 0; i < n; i++) { ctx.lineTo(e0[0] + ex * i / (n - 1), e0[1] + ey * i / (n - 1)); }
                    for (var j = n - 1; j >= 0; j--) {
                      var vv2 = getV(pts[j]);
                      ctx.lineTo(e0[0] + ex * j / (n - 1) + nx * vv2 * dsc, e0[1] + ey * j / (n - 1) + ny * vv2 * dsc);
                    }
                    ctx.closePath();
                    ctx.fillStyle = fill; ctx.fill();
                    ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke();
                  };
                  if (_H.D.showAxial) { bandCut(function (p) { return p.N || 0; }, scDscN, "rgba(130,240,140,0.20)", "#63e06a"); }
                  if (_H.D.showMoment) { bandCut(function (p) { return p.M || 0; }, scDscM, "rgba(255,120,120,0.24)", "#ff8080"); }
                  if (_H.D.showShear) { bandCut(function (p) { return (p.S !== undefined ? p.S : p.V) || 0; }, scDscV, "rgba(80,210,255,0.22)", "#4fd1ff"); }
                  // 内力数值标注（与 2D drawShellCutValues 一致，仅主窗；字号与偏移随全局显示比例缩放）
                  if (isMain && _H.D.showForceVals) {
                    var placeVal = function (getV, color, off, label) {
                      var bi = 0, bv = -1, q;
                      for (q = 0; q < n; q++) { var av = Math.abs(getV(pts[q])); if (av > bv) { bv = av; bi = q; } }
                      var t = bi / (n - 1);
                      tag(ctx, (cut.kind === "beam" ? "壳梁S" : "壳柱S") + cut.aid + label + "=" + _H.fO(bv).toFixed(1),
                          e0[0] + ex * t + nx * off * shOffK3, e0[1] + ey * t + ny * off * shOffK3, shValFont3, color);
                    };
                    if (_H.D.showMoment) { placeVal(function (p) { return p.M || 0; }, "#ff8080", 16, "M"); }
                    if (_H.D.showShear) { placeVal(function (p) { return (p.S !== undefined ? p.S : p.V) || 0; }, "#4fd1ff", 34, "V"); }
                    if (_H.D.showAxial) { placeVal(function (p) { return p.N || 0; }, "#63e06a", 52, "N"); }
                  }
                }
              }
              ctx.restore();
            });
          }
        } catch (eSh) {}
        // 壳剖面符号（2D 与 3D 统一：secX 主窗复用完整剖面绘制含有效段/手柄/探针/橡皮筋；其它窗按投影显示）
        try {
          var cutFont3 = +(_H.clamp(10 * gScale, 6, 32)).toFixed(1);
          if (isMain && kind === "secX") {
            drawCuts(ctx, cutFont3);
          } else if (_H.D.showCuts !== false && (_H.model.cuts || []).length && isMain) {
            (_H.model.cuts || []).forEach(function (c) {
              var sel = !!(typeof _H.selCuts !== "undefined" && _H.selCuts[c.id]);
              var col = (_H.D.light ? (sel ? "#1b4fb0" : "#2f7bff") : (sel ? "#f5d08a" : "#e5b567"));
              var pl = c.plane || "xz";
              var pA3 = pl === "xy" ? [c.x0, _H.cutZ0(c), _H.D.planeZ || 0] : (pl === "yz" ? [_H.D.secX0 || 0, c.x0, _H.cutZ0(c)] : [c.x0, _H.D.secY0 || 0, _H.cutZ0(c)]);
              var pB3 = pl === "xy" ? [c.x1, _H.cutZ1(c), _H.D.planeZ || 0] : (pl === "yz" ? [_H.D.secX0 || 0, c.x1, _H.cutZ1(c)] : [c.x1, _H.D.secY0 || 0, _H.cutZ1(c)]);
              var qa = scr3(pA3), qb = scr3(pB3);
              ctx.save();
              ctx.strokeStyle = col; ctx.lineWidth = sel ? 2 : 1.4;
              ctx.beginPath(); ctx.moveTo(qa[0], qa[1]); ctx.lineTo(qb[0], qb[1]); ctx.stroke();
              ctx.restore();
              tag(ctx, "S" + c.id, (qa[0] + qb[0]) / 2, (qa[1] + qb[1]) / 2 - Math.round(exFont3), exFont3, col);
            });
          }
        } catch (eCut) {}
        // 定位点 station（内力视图，与 2D 同开关逻辑；投影到杆中点附近）
        try {
          if (_H.D.view === "force" && isMain && typeof _H.stationM !== "undefined" && _H.stationM !== null && typeof sampleMember === "function") {
            var mm = (typeof _H.memberById === "function") ? _H.memberById(_H.stationM) : null;
            if (mm && mm.L != null && visMember3(mm) !== 0) {
              var xx = _H.clamp(_H.D.station, 0, 1) * mm.L;
              var vv3 = sampleMember(_H.stationM, xx);
              var A3m = _H.nodeById(mm.a), B3m = _H.nodeById(mm.b);
              if (A3m && B3m) {
                var ai3m = (_H.ana.idx || {})[mm.a], bi3m = (_H.ana.idx || {})[mm.b];
                var pAm = (ai3m !== undefined) ? anaP3(ai3m, defAmpB) : [A3m.x, A3m.y, _H.nz(A3m)];
                var pBm = (bi3m !== undefined) ? anaP3(bi3m, defAmpB) : [B3m.x, B3m.y, _H.nz(B3m)];
                var sAm = scr3(pAm), sBm = scr3(pBm), tt = _H.clamp(xx / (mm.L || 1), 0, 1);
                var pxm = sAm[0] + (sBm[0] - sAm[0]) * tt, pym = sAm[1] + (sBm[1] - sAm[1]) * tt;
                ctx.save();
                ctx.fillStyle = "#f5d08a"; ctx.strokeStyle = "#ff9f43"; ctx.lineWidth = 1.5;
                ctx.beginPath(); ctx.arc(pxm, pym, _H.clamp(4.5 * dotK3, 2.8, 12), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                var stTag = (is3dDim || st3b === 6)
                  ? ("x=" + xx.toFixed(2) + " N=" + _H.fO(vv3.N || 0).toFixed(1) + " V=" + _H.fO(vv3.V || 0).toFixed(1) + " M3=" + _H.momO((vv3.M3 != null ? vv3.M3 : vv3.M) || 0).toFixed(1) + " M2=" + _H.momO((vv3.M2 != null ? vv3.M2 : vv3.My) || 0).toFixed(1))
                  : ("x=" + xx.toFixed(2) + " N=" + _H.fO(vv3.N || 0).toFixed(1) + " V=" + _H.fO(vv3.V || 0).toFixed(1) + " M=" + _H.momO(vv3.M || 0).toFixed(1));
                tag(ctx, stTag, pxm + Math.round(exDotR3 + 4), pym - Math.round(exFont3 * 1.1), exFont3, _H.D.light ? "#7a5100" : "#f2f3f7");
                ctx.restore();
              }
            }
          }
        } catch (eSt) {}
        // 面应力极值（内力视图 + showExtreme + showAreaCloud，与 2D 同配色）
        try {
          if (isMain && _H.D.view === "force" && _H.D.showExtreme && _H.D.showAreaCloud && hasAna3 && _H.ana.areaElems) {
            var cvx = _H.D.cloudVar, mnx = Infinity, mxx = -Infinity, aeMin = null, aeMax = null;
            _H.ana.areaElems.forEach(function (ae) {
              if (!ae.s || hiddenAid3[ae.aid]) { return; }
              var vvx = _H.areaStressPick(ae.s, cvx);
              if (!isFinite(vvx)) { return; }
              if (vvx < mnx) { mnx = vvx; aeMin = ae; }
              if (vvx > mxx) { mxx = vvx; aeMax = ae; }
            });
            function cen3(ae) {
              var cx = 0, cy = 0, n = 0;
              (ae.g || []).forEach(function (gi) { var p = anaP3(gi, defAmpB); if (p) { var s = scr3(p); cx += s[0]; cy += s[1]; n++; } });
              return n ? [cx / n, cy / n] : null;
            }
            function vtxt(vv4) { return (cvx === "nx") ? (vv4).toFixed(1) : (vv4).toFixed(1); }
            if (aeMax) { var p1x = cen3(aeMax); if (p1x) { ctx.save(); ctx.fillStyle = "#ff5252"; ctx.beginPath(); ctx.arc(p1x[0], p1x[1], exDotR3, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.2; ctx.stroke(); tag(ctx, "max " + vtxt(mxx), p1x[0] + Math.round(exDotR3 + 3), p1x[1] - Math.round(exFont3 * 0.65), exFont3, "#ff5252"); ctx.restore(); } }
            if (aeMin && aeMin !== aeMax) { var p2x = cen3(aeMin); if (p2x) { ctx.save(); ctx.fillStyle = "#3aa0ff"; ctx.beginPath(); ctx.arc(p2x[0], p2x[1], exDotR3, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.2; ctx.stroke(); tag(ctx, "min " + vtxt(mnx), p2x[0] + Math.round(exDotR3 + 3), p2x[1] - Math.round(exFont3 * 0.65), exFont3, "#3aa0ff"); ctx.restore(); } }
          }
        } catch (eEx) {}
        // 图例与左下角结果/设计总信息统计卡片（主窗，2D 与 3D 统一）
        if (isMain) {
          try {
            ctx.save();
            var legFont3 = +(_H.clamp(10 * _H.clamp(gScale, 0.7, 1.8), 7, 20)).toFixed(1);
            ctx.font = "600 " + legFont3 + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
            ctx.fillStyle = _H.TH().textMid;
            var ww = cw || 800, hh = ch || 600;
            var msg = "";
            if (_H.D.view === "model") {
              msg = "几何视图 · 无变形";
              if (_H.D.showShellBeam) { msg += " · 壳梁(橙)"; }
              if (_H.D.showShellCol) { msg += " · 壳柱(青)"; }
            } else if (_H.D.view === "disp") {
              // 位移云图标题已在底部色标条（cb-title）显示，此处不再重复绘制
            } else if (_H.D.view === "force") {
              var nms = [];
              if (_H.D.showAxial) { nms.push("轴力 N"); }
              if (_H.D.showMoment) { nms.push((is3dDim || st3b === 6) ? "弯矩 M3(红)·M2(橙)" : "弯矩 M"); }
              if (_H.D.showShear) { nms.push("剪力 V"); }
              if (_H.D.showShellBeamF) { nms.push("壳梁"); }
              if (_H.D.showShellColF) { nms.push("壳柱"); }
              if (_H.D.showAreaCloud && hasAna3 && _H.ana.areaElems && _H.ana.areaElems.length) { nms.push("面" + ((typeof _H.SB_NAMES !== "undefined" && _H.SB_NAMES[_H.D.cloudVar]) || _H.D.cloudVar)); }
              msg = "内力图：" + (nms.length ? nms.join(" · ") : "未选择分量");
            } else if (_H.D.view === "design") {
              var dmMap = { rebar: "配筋简图", real: isSteelDesignProject() ? "计算长度（面内/面外 l0·括号μ）" : "实配钢筋", crack: "挠度裂缝", info: "总信息" };
              msg = "设计：" + (dmMap[_H.D.designMode] || _H.D.designMode || "") + (typeof _H.designRes !== "undefined" && _H.designRes ? "" : "（未设计）");
            }
            if (msg) {
              var twm = ctx.measureText(msg).width;
              var pxm2 = _H.clamp(ww / 2, twm / 2 + 4, ww - twm / 2 - 4);
              var legY = (_H.D.view === "force" && _H.CB && _H.CB.show) ? (hh - 76) : (hh - 10);
              ctx.fillText(msg, pxm2, legY);
            }
            ctx.restore();
            var resSm = _H.clamp(Math.max(9, Math.min(ww, hh) * 0.017) * _H.clamp(gScale, 0.6, 2.0), 7, 24);
            if (_H.D.view === "design") {
              _H.drawDesignResults(ctx, ww, hh, resSm);
            } else if (_H.D.view !== "model" && _H.ana && _H.ana.res) {
              _H.drawResults(ctx, ww, hh, resSm, _H.ana.res, _H.ana.ok, !!_H.ana.deferred);
            }
          } catch (eLg) {}
        }
      })();
      // —— 0号切片在小窗中的位置指示（SAP2000 式篮筐线框）——
      // 仅 3D 多窗、仅小窗、仅当 0 号为平面/剖面（非 persp）时绘制：
      // persp 小窗画半透明切片面；正交小窗画交线（同类窗恒同面，描边提示）。
      (function () {
        try {
          if ((_H.D.dim || "2d") !== "3d" || isMain) { return; }
          var a0 = _H.D.winAssign || ["plan", "secX", "secY", "persp"];
          var mainKind = a0[0] || "persp";
          if (mainKind === "persp") { return; }
          if (!_H.model || !_H.model.nodes || !_H.model.nodes.length) { return; }
          var pZ = _H.D.planeZ || 0, sY = _H.D.secY0 || 0, sX = _H.D.secX0 || 0;
          // 模型包络（未变形坐标，保持稳定）
          var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
          _H.model.nodes.forEach(function (n) {
            if (n.x < x0) { x0 = n.x; } if (n.x > x1) { x1 = n.x; }
            if (n.y < y0) { y0 = n.y; } if (n.y > y1) { y1 = n.y; }
            var zz = _H.nz(n);
            if (zz < z0) { z0 = zz; } if (zz > z1) { z1 = zz; }
          });
          if (!isFinite(x0)) { return; }
          if (x1 - x0 < 1e-9) { x0 -= 0.5; x1 += 0.5; }
          if (y1 - y0 < 1e-9) { y0 -= 0.5; y1 += 0.5; }
          if (z1 - z0 < 1e-9) { z0 -= 0.5; z1 += 0.5; }
          // 篮筐比结构本身大一圈：每轴向外各扩 12%（SAP2000 式篮筐线框）
          var pdx = (x1 - x0) * 0.12, pdy = (y1 - y0) * 0.12, pdz = (z1 - z0) * 0.12;
          x0 -= pdx; x1 += pdx; y0 -= pdy; y1 += pdy; z0 -= pdz; z1 += pdz;
          var STROKE = "#e5b567", FILL = "rgba(255,207,51,0.16)";
          function toScr(u, v) { return [ft.X(u), ft.Y(v)]; }
          function line(u1, v1, u2, v2, label) {
            var p1 = toScr(u1, v1), p2 = toScr(u2, v2);
            ctx.save();
            ctx.strokeStyle = STROKE; ctx.lineWidth = 1.6;
            ctx.setLineDash([6, 4]);
            ctx.beginPath(); ctx.moveTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.stroke();
            ctx.setLineDash([]);
            // 端点短 tick（篮筐感）
            var dx = p2[0] - p1[0], dy = p2[1] - p1[1], L = Math.hypot(dx, dy) || 1;
            var nx = -dy / L * 5, ny = dx / L * 5;
            ctx.beginPath();
            ctx.moveTo(p1[0] - nx, p1[1] - ny); ctx.lineTo(p1[0] + nx, p1[1] + ny);
            ctx.moveTo(p2[0] - nx, p2[1] - ny); ctx.lineTo(p2[0] + nx, p2[1] + ny);
            ctx.stroke();
            if (label) {
              var slLabFont = +(_H.clamp(9 * _H.clamp(gScale, 0.7, 1.8), 6.5, 18)).toFixed(1);
              ctx.font = "600 " + slLabFont + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
              outlineForText(ctx);
              var mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
              ctx.strokeText(label, mx, my - 7); ctx.fillStyle = STROKE; ctx.fillText(label, mx, my - 7);
            }
            ctx.restore();
          }
          function borderHi(label) {
            ctx.save();
            ctx.strokeStyle = STROKE; ctx.lineWidth = 2.5; ctx.setLineDash([8, 5]);
            ctx.strokeRect(3, 3, cw - 6, ch - 6);
            ctx.setLineDash([]);
            if (label) {
              var slLabFont2 = +(_H.clamp(10 * _H.clamp(gScale, 0.7, 1.8), 7, 19)).toFixed(1);
              ctx.font = "600 " + slLabFont2 + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
              outlineForText(ctx);
              ctx.strokeText(label, cw / 2, Math.round(slLabFont2 + 6)); ctx.fillStyle = STROKE; ctx.fillText(label, cw / 2, Math.round(slLabFont2 + 6));
            }
            ctx.restore();
          }
          function quad(cell, label) {
            // cell: [[x,y,z] x 4] 模型坐标
            var sp = cell.map(function (p) { return scr3(p); });
            ctx.save();
            ctx.beginPath();
            sp.forEach(function (q, i) { if (i === 0) { ctx.moveTo(q[0], q[1]); } else { ctx.lineTo(q[0], q[1]); } });
            ctx.closePath();
            ctx.fillStyle = FILL; ctx.fill();
            ctx.strokeStyle = STROKE; ctx.lineWidth = 1.6; ctx.setLineDash([7, 4]); ctx.stroke(); ctx.setLineDash([]);
            if (label) {
              var cx = (sp[0][0] + sp[2][0]) / 2, cy = (sp[0][1] + sp[2][1]) / 2;
              var slLabFont3 = +(_H.clamp(9 * _H.clamp(gScale, 0.7, 1.8), 6.5, 18)).toFixed(1);
              ctx.font = "600 " + slLabFont3 + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
              outlineForText(ctx);
              ctx.strokeText(label, cx, cy - 7); ctx.fillStyle = STROKE; ctx.fillText(label, cx, cy - 7);
            }
            ctx.restore();
          }
          // YJK 标准层平面编辑态：高亮映射该标准层的全部自然层标高面，不再停留在固定的 0号层 Z=0；
          // 非标准层态（自由模式 / YJK 按自然层配筋 / 剖面切片）：参考平面随 D.planeZ / secY0 / secX0 实时移动联动。
          var yjkStdStories = null;
          if (mainKind === "plan" && _H.isYjkStdPlanNav() && typeof _H.yjkProject !== "undefined" && _H.yjkProject && _H.yjkProject.activeViewTarget && _H.yjkProject.activeViewTarget.kind === "std") {
            var actSfId = _H.yjkProject.activeViewTarget.id;
            var actSf = (_H.yjkProject.stdFloors || []).filter(function (f) { return f.id === actSfId; })[0];
            var stsMatch = (_H.yjkProject.storyAssembly || []).filter(function (st) { return st && st.stdFloorId === actSfId; });
            if (stsMatch.length) {
              yjkStdStories = stsMatch.map(function (st) {
                var zT = isFinite(st.topElev) ? st.topElev : (Number(st.baseElev || 0) + Number(st.height || 3.6));
                return { z: zT, lab: (actSf ? actSf.name : actSfId) + " · " + (st.name || "") + " Z=" + _H.fmtLen(zT) };
              });
            }
          }
          if (yjkStdStories && yjkStdStories.length) {
            if (kind === "persp") {
              yjkStdStories.forEach(function (stI) {
                quad([[x0, y0, stI.z], [x1, y0, stI.z], [x1, y1, stI.z], [x0, y1, stI.z]], stI.lab);
              });
              return;
            }
            if (kind === "secX") {
              yjkStdStories.forEach(function (stI) { line(x0, stI.z, x1, stI.z, stI.lab); });
              return;
            }
            if (kind === "secY") {
              yjkStdStories.forEach(function (stI) { line(y0, stI.z, y1, stI.z, stI.lab); });
              return;
            }
          }
          var mainLab = mainKind === "plan" ? ("0号层 Z=" + _H.fmtLen(pZ)) : mainKind === "secX" ? ("0号X剖 Y=" + _H.fmtLen(sY)) : ("0号Y剖 X=" + _H.fmtLen(sX));
          if (kind === "persp") {
            if (mainKind === "plan") { quad([[x0, y0, pZ], [x1, y0, pZ], [x1, y1, pZ], [x0, y1, pZ]], mainLab); }
            else if (mainKind === "secX") { quad([[x0, sY, z0], [x1, sY, z0], [x1, sY, z1], [x0, sY, z1]], mainLab); }
            else { quad([[sX, y0, z0], [sX, y1, z0], [sX, y1, z1], [sX, y0, z1]], mainLab); }
            return;
          }
          if (kind === mainKind) {
            // 同类正交窗共享同一全局切片值，恒为同一平面 → 描边提示“与0号同面”
            borderHi(mainLab + "（与0号同面）");
            return;
          }
          if (kind === "plan") {
            if (mainKind === "secX") { line(x0, sY, x1, sY, mainLab); }
            else if (mainKind === "secY") { line(sX, y0, sX, y1, mainLab); }
          } else if (kind === "secX") {
            // secX 投影 (u=x, v=z)，toScr 直接用模型 x/z
            if (mainKind === "plan") { line(x0, pZ, x1, pZ, mainLab); }
            else if (mainKind === "secY") { line(sX, z0, sX, z1, mainLab); }
          } else if (kind === "secY") {
            // secY 投影 (u=y, v=z)
            if (mainKind === "plan") { line(y0, pZ, y1, pZ, mainLab); }
            else if (mainKind === "secX") { line(sY, z0, sY, z1, mainLab); }
          }
        } catch (eInd) {}
      })();
      // （内置 3D 跳过提示已移除：仅真斜面跳过，竖向共面墙已按膜刚度参与计算）
      // 四窗口联动：其它窗口悬停点在本窗的投影十字标记（有独立顶层 overlay 时交由顶层绘制，避免主画布重复绘）
      if (typeof _H.drawOverlay !== "function" && typeof _H.hover3 !== "undefined" && _H.hover3 && _H.hover3.m) {
        try {
          var _hx = _H.hover3.m[0], _hy = _H.hover3.m[1], _hz = _H.hover3.m[2];
          var _hp = scr3([_hx, _hy, _hz]);
          var _onS = true;
          if (isSlice3) {
            var _pv = kind === "plan" ? (_H.D.planeZ || 0) : kind === "secX" ? (_H.D.secY0 || 0) : (_H.D.secX0 || 0);
            var _cc = kind === "plan" ? _hz : kind === "secX" ? _hy : _hx;
            var _ee = 1e-6;
            try { _ee = Math.max(_H.nodeTol(), 1e-6) + 1e-9; } catch (_e2) {}
            _onS = Math.abs(_cc - _pv) <= _ee;
          }
          ctx.save();
          ctx.strokeStyle = _onS ? "#e5b567" : "rgba(255,207,51,0.45)";
          ctx.lineWidth = 1.2;
          if (!_onS) { ctx.setLineDash([4, 3]); }
          ctx.beginPath(); ctx.arc(_hp[0], _hp[1], isMain ? 7 : 6, 0, Math.PI * 2); ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(_hp[0] - 11, _hp[1]); ctx.lineTo(_hp[0] + 11, _hp[1]);
          ctx.moveTo(_hp[0], _hp[1] - 11); ctx.lineTo(_hp[0], _hp[1] + 11);
          ctx.stroke();
          ctx.restore();
        } catch (eHv) {}
      }
      // 特殊构件显色模式标注（铰接 / 偏心 / 刚度折减）与单层 3D 隔离徽标
      if (isMain && specialMode3) {
        (_H.model.members || []).forEach(function (m) {
          var spM = specialMemInfo3(m.id);
          if (!spM) { return; }
          if (isSlice3 ? visMember3(m) !== 2 : visMember3(m) === 0) { return; }
          var ia = id2i[m.a], ib = id2i[m.b];
          if (ia === undefined || ib === undefined) { return; }
          var mx = (PX(ia) + PX(ib)) * 0.5, my = (PY(ia) + PY(ib)) * 0.5;
          ctx.save();
          ctx.font = "700 9.5px Segoe UI, Microsoft YaHei";
          var tw = ctx.measureText(spM.tag).width;
          var pw = tw + 8, ph = 15;
          ctx.fillStyle = _H.D.light ? "rgba(255,255,255,0.92)" : "rgba(15,23,42,0.88)";
          ctx.strokeStyle = spM.color;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          if (ctx.roundRect) { ctx.roundRect(mx - pw * 0.5, my - ph * 0.5, pw, ph, 4); }
          else { ctx.rect(mx - pw * 0.5, my - ph * 0.5, pw, ph); }
          ctx.fill(); ctx.stroke();
          ctx.fillStyle = spM.color;
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(spM.tag, mx, my + 0.5);
          ctx.restore();
        });
      }
      if (isMain && isoStoryRange3) {
        ctx.save();
        var isoTxt = "单层 3D · " + isoStoryRange3.name + " (" + _H.fmtLen(isoStoryRange3.baseElev) + " ~ " + _H.fmtLen(isoStoryRange3.topElev) + ")";
        ctx.font = "600 11px Segoe UI, Microsoft YaHei";
        var itw = ctx.measureText(isoTxt).width + 20;
        var ix0 = Math.round((cw - itw) * 0.5), iy0 = 10;
        ctx.fillStyle = _H.D.light ? "rgba(239,246,255,0.92)" : "rgba(15,23,42,0.86)";
        ctx.strokeStyle = _H.D.light ? "#2563eb" : "#38bdf8";
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        if (ctx.roundRect) { ctx.roundRect(ix0, iy0, itw, 22, 11); }
        else { ctx.rect(ix0, iy0, itw, 22); }
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = _H.D.light ? "#1d4ed8" : "#7dd3fc";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(isoTxt, cw * 0.5, iy0 + 11.5);
        ctx.restore();
      }
      // 主窗命中表（供选择 / 新建节点反算）
      if (isMain) {
        _H.hit.nodes = _H.model.nodes.map(function (n, i) {
          if (isoStoryRange3 && !nodeVis3(n.x, n.y, _H.nz(n))) { return null; }
          return { id: n.id, x: PX(i), y: PY(i) };
        }).filter(function (h) { return !!h; });
        _H.hit.members = (_H.model.members || []).filter(function (m) { return id2i[m.a] !== undefined && id2i[m.b] !== undefined && (!(isSlice3 || isoStoryRange3) || visMember3(m) !== 0); })
          .map(function (m) {
            var ecHit = memEccOf3(m);
            if (ecHit.hasA || ecHit.hasB) {
              var nHA = _H.nodeById(m.a), nHB = _H.nodeById(m.b);
              if (nHA && nHB) {
                var sHA = scr3([nHA.x + ecHit.eA[0], _H.nyo(nHA) + ecHit.eA[1], _H.nv(nHA) + ecHit.eA[2]]);
                var sHB = scr3([nHB.x + ecHit.eB[0], _H.nyo(nHB) + ecHit.eB[1], _H.nv(nHB) + ecHit.eB[2]]);
                return { id: m.id, x1: sHA[0], y1: sHA[1], x2: sHB[0], y2: sHB[1] };
              }
            }
            return { id: m.id, x1: PX(id2i[m.a]), y1: PY(id2i[m.a]), x2: PX(id2i[m.b]), y2: PY(id2i[m.b]) };
          });
        // 3D 主窗面拾取：按变形后角点投影多边形（切片窗过滤掉片外整面，与绘制一致），否则壳永远选不中
        _H.hit.areas = (_H.model.areas || []).map(function (a) {
          if (hiddenAid3[a.id]) { return null; }
          var poly = [];
          for (var _ai = 0; _ai < a.nodes.length; _ai++) {
            var _nid = a.nodes[_ai], _a3 = (hasAna3 && _H.ana.idx) ? _H.ana.idx[_nid] : undefined;
            var _pp = (_a3 !== undefined) ? anaP3(_a3, defAmpB) : null;
            if (!_pp) { var _nd = _H.nodeById(_nid); if (!_nd) { return null; } _pp = [_nd.x, _nd.y, _H.nz(_nd)]; }
            poly.push(scr3(_pp));
          }
          return poly.length >= 3 ? { id: a.id, poly: poly } : null;
        }).filter(function (h) { return !!h; });
        // 反算：屏幕 -> 投影坐标（线性逆变换，含本窗相机，供新增节点用）
        var xs0 = pts.map(function (p) { return p[0]; }), ys0 = pts.map(function (p) { return p[1]; });
        var mnx = Math.min.apply(null, xs0.concat([0])), mxx = Math.max.apply(null, xs0.concat([1]));
        var mny = Math.min.apply(null, ys0.concat([0])), mxy = Math.max.apply(null, ys0.concat([1]));
        var exx = (mxx - mnx) * 0.15 || 1, eyy = (mxy - mny) * 0.15 || 1;
        var Xa = mnx - exx, Xb = mxx + exx, Ya = mny - eyy, Yb = mxy + eyy;
        var bsz = Math.min((cw * 0.86) / ((Xb - Xa) || 1), (ch * 0.82) / ((Yb - Ya) || 1)) || 40;
        window.__view3 = { kind: kind, Xa: Xa, Xb: Xb, Ya: Ya, Yb: Yb, bs: bsz, cw: cw, ch: ch, cam: { z: cam.z, px: cam.px, py: cam.py }, ft: { X0: ft.X0, X1: ft.X1, Y0: ft.Y0, Y1: ft.Y1, bs0: ft.bs0 } };
      }
      // 旋转过程中在透视窗绘制虚拟旋转球、球面轨迹弧线、当前轴向模式提示与轴心准星，松手后消失
      if (kind === "persp" && typeof _H.rot3 !== "undefined" && _H.rot3 && _H.rot3.pivot) {
        try {
          var pvS = scr3([_H.rot3.pivot.x, _H.rot3.pivot.y, _H.rot3.pivot.z]);
          var lightMode = !!_H.D.light;
          var modeS = _H.rot3.mode || "yaw";
          var cbS = _H.perspCamBasis();
          var prtS = _H.prot3Of();
          var scx = cw / 2, scy = ch / 2;
          var R = _H.clamp(Math.min(cw, ch) * 0.34, 46, 200);
          function sphPt(px, py, pz) {
            var u = px * cbS.cy + py * cbS.sy;
            var v = (-px * cbS.sy + py * cbS.cy) * cbS.sp + pz * cbS.cp;
            var w = (px * cbS.sy - py * cbS.cy) * cbS.cp + pz * cbS.sp;
            return [scx + u * R, scy - v * R, w];
          }
          function drawSphCurve(pts, colF, lwF, colB, lwB) {
            if (pts.length < 2) { return; }
            for (var pass = 0; pass < 2; pass++) {
              var wantFront = (pass === 1);
              ctx.save();
              ctx.strokeStyle = wantFront ? colF : colB;
              ctx.lineWidth = wantFront ? lwF : lwB;
              if (!wantFront) { ctx.setLineDash([4, 4]); }
              ctx.beginPath();
              var drawing = false;
              for (var i = 0; i < pts.length - 1; i++) {
                var a = pts[i], b = pts[i + 1];
                var isF = (a[2] + b[2]) >= 0;
                if (isF === wantFront) {
                  if (!drawing) { ctx.moveTo(a[0], a[1]); drawing = true; }
                  ctx.lineTo(b[0], b[1]);
                } else { drawing = false; }
              }
              ctx.stroke();
              ctx.restore();
            }
          }
          function sampleCircle(fn, segs) {
            var arr = [], i;
            for (i = 0; i <= segs; i++) {
              var p = fn((i / segs) * Math.PI * 2);
              arr.push(sphPt(p[0], p[1], p[2]));
            }
            return arr;
          }
          var colYaw = lightMode ? "#0284c7" : "#38bdf8";
          var colYawBack = lightMode ? "rgba(2,132,199,0.28)" : "rgba(56,189,248,0.3)";
          var colPitch = lightMode ? "#d97706" : "#fbbf24";
          var colPitchBack = lightMode ? "rgba(217,119,6,0.28)" : "rgba(251,191,36,0.3)";
          var colFree = lightMode ? "#7c3aed" : "#a78bfa";
          var colFreeBack = lightMode ? "rgba(124,58,237,0.28)" : "rgba(167,139,250,0.3)";
          var colDimF = lightMode ? "rgba(70,90,120,0.24)" : "rgba(180,205,240,0.2)";
          var colDimB = lightMode ? "rgba(70,90,120,0.1)" : "rgba(180,205,240,0.08)";
          var colFaintF = lightMode ? "rgba(70,90,120,0.14)" : "rgba(180,205,240,0.11)";
          var colFaintB = lightMode ? "rgba(70,90,120,0.06)" : "rgba(180,205,240,0.05)";

          // 1) 虚拟球外轮廓
          ctx.save();
          ctx.beginPath(); ctx.arc(scx, scy, R, 0, Math.PI * 2);
          ctx.fillStyle = lightMode ? "rgba(15,23,42,0.025)" : "rgba(148,163,184,0.035)";
          ctx.fill();
          ctx.strokeStyle = lightMode ? "rgba(51,65,85,0.3)" : "rgba(186,210,245,0.26)";
          ctx.lineWidth = 1.2;
          ctx.stroke();
          ctx.restore();

          // 2) 世界 XZ / YZ 参考经圈（提供球体空间立体感）
          drawSphCurve(sampleCircle(function (a) { return [Math.cos(a), 0, Math.sin(a)]; }, 48), colFaintF, 0.9, colFaintB, 0.8);
          drawSphCurve(sampleCircle(function (a) { return [0, Math.cos(a), Math.sin(a)]; }, 48), colFaintF, 0.9, colFaintB, 0.8);

          // 3) 世界赤道圈（z=0）：水平环视时高亮
          var eqPts = sampleCircle(function (a) { return [Math.cos(a), Math.sin(a), 0]; }, 64);
          if (modeS === "yaw") {
            drawSphCurve(eqPts, colYaw, 1.5, colYawBack, 1.0);
            // 当前俯仰高度的水平纬圈（直观显示“保持俯角水平转”）
            if (Math.abs(cbS.sp) > 0.06) {
              var latPts = sampleCircle(function (a) { return [Math.cos(a) * cbS.cp, Math.sin(a) * cbS.cp, cbS.sp]; }, 64);
              drawSphCurve(latPts, lightMode ? "rgba(2,132,199,0.5)" : "rgba(56,189,248,0.45)", 1.1, colYawBack, 0.8);
            }
          } else {
            drawSphCurve(eqPts, colDimF, 1.0, colDimB, 0.8);
          }

          // 4) 当前相机竖向子午圈：俯仰调整时高亮并画 15° 球面刻度
          var merPts = sampleCircle(function (a) { return [cbS.sy * Math.cos(a), -cbS.cy * Math.cos(a), Math.sin(a)]; }, 64);
          if (modeS === "pitch") {
            drawSphCurve(merPts, colPitch, 1.6, colPitchBack, 1.0);
            ctx.save();
            ctx.strokeStyle = colPitch; ctx.lineWidth = 1.1;
            for (var deg = -75; deg <= 75; deg += 15) {
              var rad = deg * Math.PI / 180;
              var tp = sphPt(cbS.sy * Math.cos(rad), -cbS.cy * Math.cos(rad), Math.sin(rad));
              if (tp[2] >= 0) {
                var tk = (deg % 30 === 0) ? 5 : 3;
                ctx.beginPath(); ctx.moveTo(tp[0] - tk, tp[1]); ctx.lineTo(tp[0] + tk, tp[1]); ctx.stroke();
              }
            }
            ctx.restore();
          } else {
            drawSphCurve(merPts, colDimF, 1.0, colDimB, 0.8);
          }

          // 5) 球面 +X / +Y / +Z 方向标识点
          var axesS = [
            { p: [1, 0, 0], lab: "X", col: "#ef4444" },
            { p: [0, 1, 0], lab: "Y", col: "#22c55e" },
            { p: [0, 0, 1], lab: "Z", col: "#3b82f6" }
          ];
          ctx.save();
          ctx.font = "600 10px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          axesS.forEach(function (ax) {
            var q = sphPt(ax.p[0], ax.p[1], ax.p[2]);
            ctx.globalAlpha = q[2] >= 0 ? 0.9 : 0.32;
            ctx.fillStyle = ax.col;
            ctx.beginPath(); ctx.arc(q[0], q[1], q[2] >= 0 ? 2.8 : 2.0, 0, Math.PI * 2); ctx.fill();
            if (R >= 70) {
              var lx = scx + (q[0] - scx) * 1.11, ly = scy + (q[1] - scy) * 1.11;
              ctx.fillText(ax.lab, lx, ly);
            }
          });
          ctx.restore();

          // 6) 球面移动轨迹弧线：从当前视角中心指向起始抓取点在球面上的当前位置（随鼠标方向自然延伸）
          var dYawV = _H.clamp(prtS.yaw - _H.rot3.yaw0, -Math.PI * 1.85, Math.PI * 1.85);
          var dPitchV = prtS.pitch - _H.rot3.pitch0;
          var trailCol = modeS === "yaw" ? colYaw : (modeS === "pitch" ? colPitch : colFree);
          var trailBack = modeS === "yaw" ? colYawBack : (modeS === "pitch" ? colPitchBack : colFreeBack);
          if (Math.hypot(dYawV, dPitchV) > 1e-4) {
            var trPts = [], trN = 48, ti;
            for (ti = 0; ti <= trN; ti++) {
              var tt = ti / trN;
              var yw = prtS.yaw - dYawV * tt;
              var pt = prtS.pitch - dPitchV * tt;
              var cp2 = Math.cos(pt), sp2 = Math.sin(pt);
              trPts.push(sphPt(Math.sin(yw) * cp2, -Math.cos(yw) * cp2, sp2));
            }
            drawSphCurve(trPts, trailCol, 2.6, trailBack, 1.5);
            // 起点圆点（球心）与末端箭头（沿球面切向）
            ctx.save();
            ctx.fillStyle = trailCol;
            ctx.beginPath(); ctx.arc(trPts[0][0], trPts[0][1], 3.2, 0, Math.PI * 2); ctx.fill();
            var tip = trPts[trN], prev = trPts[trN - 1];
            var adx = tip[0] - prev[0], ady = tip[1] - prev[1], alen = Math.hypot(adx, ady);
            if (alen > 0.5 && Math.hypot(tip[0] - trPts[0][0], tip[1] - trPts[0][1]) > 6) {
              var ux = adx / alen, uy = ady / alen, aw = 8, ah = 4.2;
              ctx.globalAlpha = tip[2] >= 0 ? 1 : 0.45;
              ctx.beginPath();
              ctx.moveTo(tip[0], tip[1]);
              ctx.lineTo(tip[0] - ux * aw - uy * ah, tip[1] - uy * aw + ux * ah);
              ctx.lineTo(tip[0] - ux * aw + uy * ah, tip[1] - uy * aw - ux * ah);
              ctx.closePath(); ctx.fill();
            }
            ctx.restore();
          }

          // 7) 实际 3D 旋转轴心准星
          ctx.save();
          ctx.strokeStyle = "rgba(255, 180, 70, 0.92)";
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(pvS[0], pvS[1], 4.5, 0, Math.PI * 2); ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(pvS[0] - 7, pvS[1]); ctx.lineTo(pvS[0] + 7, pvS[1]);
          ctx.moveTo(pvS[0], pvS[1] - 7); ctx.lineTo(pvS[0], pvS[1] + 7);
          ctx.stroke();
          ctx.restore();

          // 8) 底部轻量模式/角度标签
          if (cw >= 210) {
            var modeLab = modeS === "yaw" ? "水平环视" : (modeS === "pitch" ? "俯仰视角" : "自由旋转");
            var yDeg = Math.round(((((prtS.yaw * 180 / Math.PI) % 360) + 540) % 360) - 180);
            var pDeg = Math.round(prtS.pitch * 180 / Math.PI);
            var hudTxt = modeLab + "  方位 " + yDeg + "° · 俯仰 " + pDeg + "°";
            ctx.save();
            ctx.font = "600 11px Segoe UI, Microsoft YaHei";
            var tw = ctx.measureText(hudTxt).width + 18, th = 22;
            var bx = scx - tw / 2, by = Math.min(ch - th - 8, scy + R + 10);
            ctx.fillStyle = lightMode ? "rgba(255,255,255,0.88)" : "rgba(15,23,42,0.82)";
            ctx.strokeStyle = trailCol; ctx.lineWidth = 1.1;
            ctx.beginPath();
            if (ctx.roundRect) { ctx.roundRect(bx, by, tw, th, 11); } else { ctx.rect(bx, by, tw, th); }
            ctx.fill(); ctx.stroke();
            ctx.fillStyle = lightMode ? "#0f172a" : "#e2e8f0";
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.fillText(hudTxt, scx, by + th / 2);
            ctx.restore();
          }
        } catch (ePv) {}
      }
      if (window.FrameYJKUI && FrameYJKUI.draw3DOverlay) {
        try {
          FrameYJKUI.draw3DOverlay(ctx, {
            cvId: cvId, kind: kind, isMain: isMain, model: _H.model,
            isSlice: isSlice3,
            visMember: visMember3,
            pColMap: pColMap3,
            extrudeOn: !!_H.D.showExtrude,
            nodeScreen: function (nid) {
              var ii = id2i[nid];
              return ii !== undefined ? [PX(ii), PY(ii)] : null;
            }
          });
        } catch (eYjkO) {}
      }
      if (typeof _H.drawCheckOverlay3D === "function" && _H.D.menu === "check") {
        try {
          _H.drawCheckOverlay3D(ctx, {
            cvId: cvId, kind: kind, isMain: isMain, cw: cw, ch: ch,
            extrudeOn: !!_H.D.showExtrude,
            isSlice: isSlice3,
            visMember: visMember3,
            hiddenAid: hiddenAid3,
            nodeVis: nodeVis3,
            nodeScreen: function (nid) {
              var ii = id2i[nid];
              return ii !== undefined ? [PX(ii), PY(ii)] : null;
            },
            yjkSlabs: yjkSlabs3,
            scr3: scr3
          });
        } catch (eChkO) {}
      }
    }

    /* ================= 绘制 ================= */

    function jet(t) { t = _H.clamp(t, 0, 1); return [_H.clamp(1.5 - Math.abs(4 * t - 3), 0, 1), _H.clamp(1.5 - Math.abs(4 * t - 2), 0, 1), _H.clamp(1.5 - Math.abs(4 * t - 1), 0, 1)]; }
    function rgb(c) { return "rgb(" + Math.round(c[0] * 255) + "," + Math.round(c[1] * 255) + "," + Math.round(c[2] * 255) + ")"; }

    // (shared state kept in index.html: T)
    // (shared state kept in index.html: CB)
    // (shared state kept in index.html: gSX, gSY)
    // (shared state kept in index.html: DCV)
    // (shared state kept in index.html: DISP_NAMES)
    // 变形动画：按真实时间差 dt × 倍速推进。1.0× 下总循环 = 变形加载 5 秒（0→1）+ 峰值停顿 1 秒，不因掉帧变慢动作
    // (shared state kept in index.html: anim)
    var ANIM_PERIOD = 5, ANIM_HOLD_SEC = 1, ANIM_CYCLE = ANIM_PERIOD + ANIM_HOLD_SEC;
    function effMag() { return (_H.D.mag || 0) * (_H.anim.on ? _H.anim.k : 1); }
    function fmtAnimSpeed(s) {
      var v = _H.clamp(parseFloat(s) || 1, 0.25, 10);
      return (Math.abs(v - Math.round(v * 2) / 2) < 1e-6 ? v.toFixed(1) : v.toFixed(2)) + "×";
    }
    function syncAnimUI() {
      var b = $("cb-fit");
      if (b) {
        b.textContent = _H.anim.on ? "停止" : "动画";
        b.classList.toggle("active", !!_H.anim.on);
      }
      var sw = $("cb-speed-wrap");
      if (sw) { sw.classList.toggle("hidden", !_H.anim.on); }
      var sl = $("cb-speed"), sv = $("cb-speed-val");
      if (sl) { sl.value = String(_H.anim.speed); }
      if (sv) { sv.textContent = fmtAnimSpeed(_H.anim.speed); }
    }
    function animTick(ts) {
      if (!_H.anim.on) { return; }
      if (!_H.anim.last) { _H.anim.last = ts; }
      var dt = Math.min(0.1, Math.max(0, (ts - _H.anim.last) / 1000));
      _H.anim.last = ts;
      _H.anim.phase = (_H.anim.phase + dt * _H.anim.speed) % ANIM_CYCLE;
      _H.anim.k = _H.anim.phase < ANIM_PERIOD ? (_H.anim.phase / ANIM_PERIOD) : 1;   // 0→1 加载，随后停在峰值，周期尾复原到 0
      draw();
      _H.anim.raf = requestAnimationFrame(animTick);
    }
    function startAnim() {
      if (_H.anim.on) { return; }
      _H.anim.on = true; _H.anim.last = 0; _H.anim.k = 0; _H.anim.phase = 0;
      syncAnimUI();
      _H.anim.raf = requestAnimationFrame(animTick);
    }
    function stopAnim() {
      if (!_H.anim.on) { return; }
      _H.anim.on = false; _H.anim.k = 1;
      if (_H.anim.raf) { cancelAnimationFrame(_H.anim.raf); }
      _H.anim.raf = null;
      syncAnimUI();
      draw();
    }
    function toggleAnim() { if (_H.anim.on) { stopAnim(); } else { startAnim(); } }
    function dofStride() { return (_H.ana && _H.ana.all && _H.ana.all.length && _H.ana.u && _H.ana.u.length >= _H.ana.all.length * 6 - 1e-9) ? 6 : 3; }
    /* 2D 画布平面坐标：X-Z 统一。ana.all 恒为平面二元组 [x,z]（3D 时 all3 另存三元组）；
     * 位移按 stride 取：ux=u[st*i]，uz=u[st*i+(st==6?2:1)] */
    function anaPlaneY(p) { return p[1]; }
    function anaPlaneU(i) { var st = dofStride(); return (_H.ana.u[st * i] || 0); }
    function anaPlaneW(i) { var st = dofStride(); return (_H.ana.u[st * i + (st === 6 ? 2 : 1)] || 0); }
    function planeAll() { return (_H.ana.all || []).map(function (p) { return [p[0], anaPlaneY(p)]; }); }
    function dispNodeVal(i) {
      var st = dofStride();
      var ux = _H.ana.u[st * i];
      var vY = _H.ana.u[st * i + 1];              // 2D：竖向 Uz；3D：面外 Uy
      var vZ = (st === 6) ? _H.ana.u[st * i + 2] : vY;  // 3D：竖向 Uz；2D：同 vY
      var mag = (st === 6) ? Math.hypot(ux, vY, vZ) : Math.hypot(ux, vY);
      var v = _H.D.dispVar === "ux" ? ux : _H.D.dispVar === "uy" ? vY : _H.D.dispVar === "uz" ? vZ : mag;
      return v * 1000;
    }
    function dispTitle() { return _H.D.dispVar === "ux" ? "X向位移云图" : _H.D.dispVar === "uy" ? "Y向位移云图" : _H.D.dispVar === "uz" ? "Z向位移云图" : "位移幅值云图"; }

    // 面云图数据范围（按当前分量取 min/max）
    function cloudRange() {
      var list = (_H.ana && _H.ana.areaElems) || [], cv = _H.D.cloudVar, mn = Infinity, mx = -Infinity;
      list.forEach(function (ae) {
        if (!ae.s) { return; }
        var v = _H.areaStressPick(ae.s, cv);
        if (!isFinite(v)) { return; }
        if (v < mn) { mn = v; } if (v > mx) { mx = v; }
      });
      if (!isFinite(mn) || !isFinite(mx)) { mn = 0; mx = 1; }
      if (cv === "vm" || cv === "nx") { if (mn > 0) { mn = 0; } }
      if (mx - mn < 1e-9) { mx = mn + Math.max(1e-9, Math.abs(mn) * 1e-3); }
      return { min: mn, max: mx };
    }
    // 计算底部色标条当前范围（位移 / 应力共用）
    function computeCloudBar(view, vmax, vmin) {
      _H.CB.show = false;
      if (view === "disp") {
        _H.CB.kind = "disp";
        if (_H.D.dispVar === "mag") {
          if (!(vmax > 0)) { return; }
          _H.CB.rng = { min: 0, max: vmax };
        } else {
          if (!isFinite(vmin) || !isFinite(vmax)) { return; }
          _H.CB.rng = { min: vmin, max: vmax };
          if (_H.CB.rng.max - _H.CB.rng.min < 1e-9) { _H.CB.rng.max = _H.CB.rng.min + Math.max(1e-9, Math.abs(_H.CB.rng.min) * 1e-3); }
        }
        _H.CB.lo = (_H.D.dispLo == null) ? _H.CB.rng.min : _H.clamp(_H.D.dispLo, _H.CB.rng.min, _H.CB.rng.max);
        _H.CB.hi = (_H.D.dispHi == null) ? _H.CB.rng.max : _H.clamp(_H.D.dispHi, _H.CB.rng.min, _H.CB.rng.max);
        _H.CB.title = dispTitle() + " (mm)";
        _H.CB.show = true;
      } else if (view === "force" && _H.D.showAreaCloud && _H.ana.areaElems && _H.ana.areaElems.length) {
        var rng = cloudRange();
        _H.CB.kind = "stress"; _H.CB.rng = rng;
        _H.CB.lo = (_H.D.cloudLo == null) ? rng.min : _H.clamp(_H.D.cloudLo, rng.min, rng.max);
        _H.CB.hi = (_H.D.cloudHi == null) ? rng.max : _H.clamp(_H.D.cloudHi, rng.min, rng.max);
        _H.CB.title = (_H.SB_NAMES[_H.D.cloudVar] || _H.D.cloudVar) + " (" + _H.stressU() + ")";
        _H.CB.show = true;
      }
      if (_H.CB.hi - _H.CB.lo < 1e-9) { _H.CB.hi = _H.CB.lo + Math.max(1e-9, Math.abs(_H.CB.lo) * 1e-3); }
    }
    // 云图着色：低于下限取最深蓝、高于上限取最深红（jet 自动截断），范围内按 jet 映射
    function cloudColor(v) {
      if (!_H.CB.show) { return rgb(jet(0)); }
      // 动画中按“虚拟位移/内力”（当前帧变形量占最大变形量的比例 k）缩放云图数值，
      // 色标范围 CB.lo/CB.hi 保持满量程不变，从而呈现由蓝到红的动态加载效果
      var vv = _H.anim.on ? v * _H.anim.k : v;
      return rgb(jet((vv - _H.CB.lo) / (_H.CB.hi - _H.CB.lo)));
    }
    function toX(x) { return _H.T.ox + x * _H.T.scale; }
    function toZ(z) { return _H.T.oy - z * _H.T.scale; }
    function toY(y) { return toZ(y); } // 旧名兼容（y 即竖向 z）
    function fromX(px) { return (px - _H.T.ox) / _H.T.scale; }
    function fromZ(pz) { return (_H.T.oy - pz) / _H.T.scale; }
    function fromY(py) { return fromZ(py); } // 旧名兼容

    // 杆件上某个截面位置（杆件坐标 x，单位 m）在“变形后”图面上的屏幕坐标
    function memScreenPoint(m, x) {
      x = _H.clamp(x, 0, m.L);
      var els = _H.ana && _H.ana.byMember ? _H.ana.byMember[m.id] : null;
      if (els && _H.gSX) {
        var ampM = (_H.D.view === "model" || _H.D.view === "design") ? 0 : effMag();
        for (var i = 0; i < els.length; i++) {
          var el = els[i];
          if (x >= el.xa - 1e-9 && x <= el.xa + el.Lsub + 1e-9) {
            var tLoc = _H.clamp(x - el.xa, 0, el.Lsub);
            var t = el.Lsub > 1e-12 ? _H.clamp(tLoc / el.Lsub, 0, 1) : 0;
            if (ampM && (_H.D.dim || "2d") !== "3d" && window.FrameSolver && typeof FrameSolver.evalElemDisp === "function" && _H.ana.all && _H.ana.all[el.a] && _H.ana.all[el.b]) {
              var pA = _H.ana.all[el.a], pB = _H.ana.all[el.b];
              var dv = FrameSolver.evalElemDisp(_H.ana, el, tLoc);
              return [toX(pA[0] + (pB[0] - pA[0]) * t + dv[0] * ampM), toZ(pA[1] + (pB[1] - pA[1]) * t + dv[2] * ampM)];
            }
            return [_H.gSX[el.a] + (_H.gSX[el.b] - _H.gSX[el.a]) * t, _H.gSY[el.a] + (_H.gSY[el.b] - _H.gSY[el.a]) * t];
          }
        }
      }
      var _z1 = (m.z1 != null ? m.z1 : m.y1), _uz = (m.uz != null ? m.uz : m.uy);
      return [toX(m.x1 + m.ux * x), toZ(_z1 + _uz * x)];
    }
    // 杆件变形后弦向的屏幕法向（即局部 -z 的荷载正方向）
    function memDirNormal(m) {
      var ia = _H.ana ? _H.ana.idx[m.a] : null, ib = _H.ana ? _H.ana.idx[m.b] : null;
      var ax, ay, bx, by;
      if (_H.gSX && ia != null) {
        ax = _H.gSX[ia]; ay = _H.gSY[ia]; bx = _H.gSX[ib]; by = _H.gSY[ib];
      } else {
        var _z1b = (m.z1 != null ? m.z1 : m.y1), _uzb = (m.uz != null ? m.uz : m.uy);
        ax = toX(m.x1); ay = toZ(_z1b); bx = toX(m.x1 + m.ux * m.L); by = toZ(_z1b + _uzb * m.L);
      }
      var ex = bx - ax, ey = by - ay, Ls = Math.hypot(ex, ey) || 1;
      return { x: -ey / Ls, y: ex / Ls };
    }

    // 面角点变形后屏幕多边形（拾取 / 高亮 / 标注用）
    function areaDeformedPoly(a) {
      return a.nodes.map(function (nid) { var gi = _H.ana.idx[nid]; return [_H.gSX[gi], _H.gSY[gi]]; });
    }
    function pointInPoly(px, py, poly) {
      var inside = false, i, j;
      for (i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
        if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-12) + xi)) { inside = !inside; }
      }
      return inside;
    }
    function pickArea(mx, my) {
      var best = null;
      (_H.model.areas || []).forEach(function (a) {
        if (pointInPoly(mx, my, areaDeformedPoly(a))) { best = a.id; }
      });
      return best;
    }

    // 面单元云图 + 网格 + 选中高亮 + 待建橡皮筋（位移视图按位移着色，内力视图按应力分量着色）
    // 母单元级收缩：仅向母面单元形心收缩（内部细分不拆分、保持共节点无缝连接）
    function shrinkToCenter2(pts, c, f) {
      if (!c || f === 1) { return pts; }
      return pts.map(function (p) { return [c[0] + (p[0] - c[0]) * f, c[1] + (p[1] - c[1]) * f]; });
    }
    function drawAreas(ctx, sx, sy, small) {
      var list = (_H.ana && _H.ana.areaElems) || [];
      var view = _H.D.view, cv = _H.D.cloudVar, shrink = _H.D.showAreaShrink ? 0.88 : 1;
      var areaCenter2 = {};
      if (_H.D.showAreaShrink) {
        (_H.model.areas || []).forEach(function (a) {
          var poly = areaDeformedPoly(a);
          if (!poly || poly.length < 3) { return; }
          var cx = 0, cy = 0;
          poly.forEach(function (p) { cx += p[0]; cy += p[1]; });
          areaCenter2[a.id] = [cx / poly.length, cy / poly.length];
        });
      }
      if (list.length) {
        var i;
        list.forEach(function (ae) {
          var pts = shrinkToCenter2(ae.g.map(function (gi) { return [sx[gi], sy[gi]]; }), areaCenter2[ae.aid], shrink);
          var col;
          if (view === "model") {
            col = _H.modelAreaFillOf(ae.etype);
          } else if (view === "disp") {
            var dsum = 0;
            for (i = 0; i < ae.g.length; i++) { dsum += _H.DCV[ae.g[i]]; }
            col = cloudColor(dsum / ae.g.length);
          } else if (_H.D.showAreaCloud && ae.s) {
            col = cloudColor(_H.areaStressPick(ae.s, cv));
          } else {
            col = ae.etype === "shell" ? _H.TH().areaS : _H.TH().areaP;
          }
          ctx.beginPath();
          pts.forEach(function (p, k) { if (k) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
          ctx.closePath(); ctx.fillStyle = col; ctx.globalAlpha = 0.85; ctx.fill();
          // 选中面单元：颜色加深（不用黄框）
          if (_H.selAreas[ae.aid]) { ctx.globalAlpha = 1; ctx.fillStyle = "rgba(4, 7, 16, 0.18)"; ctx.fill(); }
          ctx.globalAlpha = 1;
        });
        if (_H.D.showAreaMesh) {
          ctx.lineWidth = view === "model" ? 1.4 : 1;
          list.forEach(function (ae) {
            ctx.strokeStyle = view === "model" ? _H.modelAreaEdgeOf(ae.etype) : (view === "disp" ? _H.TH().meshDisp : _H.TH().mesh);
            var pts = shrinkToCenter2(ae.g.map(function (gi) { return [sx[gi], sy[gi]]; }), areaCenter2[ae.aid], shrink);
            ctx.beginPath();
            pts.forEach(function (p, k) { if (k) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
            ctx.closePath(); ctx.stroke();
          });
        } else {
          // 关闭「细分显示」时仅隐藏内部细分线，保留每片墙/板的精确外轮廓（含母单元收缩）
          ctx.lineWidth = view === "model" ? 1.5 : 1.1;
          (_H.model.areas || []).forEach(function (a) {
            if (a.etype === "slab") { return; }
            ctx.strokeStyle = view === "model" ? _H.modelAreaEdgeOf(a.etype) : (view === "disp" ? _H.TH().meshDisp : _H.TH().mesh);
            var ag = (_H.ana && _H.ana.areaGrid) ? _H.ana.areaGrid[a.id] : null;
            var poly = (ag && ag.outerG && ag.outerG.length >= 3)
              ? ag.outerG.map(function (gi) { return [sx[gi], sy[gi]]; })
              : areaDeformedPoly(a);
            if (poly && poly.length >= 3) {
              poly = shrinkToCenter2(poly, areaCenter2[a.id], shrink);
              ctx.beginPath();
              poly.forEach(function (p, k) { if (k) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
              ctx.closePath(); ctx.stroke();
            }
          });
        }
      }
      // 2D 视图下也以浅色半透明涂色绘制导荷板（不参与有限元网格细分）
      (_H.model.areas || []).forEach(function (a) {
        if (a.etype !== "slab") { return; }
        var polyS = areaDeformedPoly(a);
        if (!polyS || polyS.length < 3) { return; }
        polyS = shrinkToCenter2(polyS, areaCenter2[a.id], shrink);
        ctx.beginPath();
        polyS.forEach(function (p, k) { if (k) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
        ctx.closePath();
        ctx.fillStyle = _H.TH().modelSlab; ctx.fill();
        if (_H.selAreas[a.id]) { ctx.fillStyle = "rgba(4, 7, 16, 0.16)"; ctx.fill(); }
        ctx.strokeStyle = _H.selAreas[a.id] ? "#ff9f43" : _H.TH().modelSlabEdge;
        ctx.lineWidth = _H.selAreas[a.id] ? 1.4 : 0.9;
        ctx.stroke();
      });
      (_H.model.areas || []).forEach(function (a) {
        var poly = areaDeformedPoly(a);
        if (_H.isIdTypeOn("wall")) {
          var cx = 0, cy = 0;
          poly.forEach(function (p) { cx += p[0]; cy += p[1]; }); cx /= poly.length; cy /= poly.length;
          ctx.fillStyle = _H.D.light ? "#1b4fb0" : "#f2f3f7"; ctx.font = (small - 1) + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
          ctx.fillText((a.etype === "shell" ? "S" : "P") + a.id, cx, cy);
        }
      });
      if (_H.pendingArea.length) {
        ctx.strokeStyle = "#ff9f43"; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
        ctx.beginPath();
        _H.pendingArea.forEach(function (nid, k) {
          var gi = _H.ana.idx[nid];
          if (gi === undefined) { return; }
          var x = sx[gi], y = sy[gi];
          if (k) { ctx.lineTo(x, y); } else { ctx.moveTo(x, y); }
          ctx.fillStyle = "#ff9f43"; ctx.fillRect(x - 3, y - 3, 6, 6);
        });
        ctx.stroke(); ctx.setLineDash([]);
      }
    }

    function drawAreaLoads(ctx, small) {
      if (!_H.isLoadTypeOn("slab") && !_H.isLoadValsOn("slab")) { return; }
      var qmax = 0;
      Object.keys(_H.areaLoads).forEach(function (k) { var l = _H.areaLoads[k]; qmax = Math.max(qmax, Math.hypot(l.qx || 0, (l.qz != null ? l.qz : l.qy) || 0)); });
      if (!qmax) { return; }
      var ldScale = _H.D.loadScale || 1;
      var ldFont = +(_H.clamp(small * ldScale, 6, 40)).toFixed(1);
      var base = Math.max(36, Math.min(_H.T.cw || 800, _H.T.ch || 600) * 0.09) * ldScale;
      ctx.strokeStyle = "#7bf7c9"; ctx.fillStyle = "#7bf7c9"; ctx.lineWidth = 2;
      Object.keys(_H.areaLoads).forEach(function (k) {
        var a = _H.areaById(+k); if (!a) { return; }
        var l = _H.areaLoads[k], qx = l.qx || 0, qy = ((l.qz != null ? l.qz : l.qy) || 0), m = Math.hypot(qx, qy);
        if (!m) { return; }
        var poly = areaDeformedPoly(a), cx = 0, cy = 0;
        poly.forEach(function (p) { cx += p[0]; cy += p[1]; }); cx /= poly.length; cy /= poly.length;
        var ux = qx / m, uy = -qy / m, len = base * (0.4 + 0.6 * m / qmax);
        var tx = cx + ux * len, ty = cy + uy * len;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(tx, ty); ctx.stroke();
        arrowHead(ctx, cx, cy, tx, ty, 10);
        if (_H.isLoadValsOn("slab")) { tag(ctx, "q=(" + _H.roundN(_H.aO(qx), 3) + "," + _H.roundN(_H.aO(qy), 3) + ")", tx + ux * 12, ty + uy * 12, ldFont, _H.D.light ? "#7a5100" : "#f2f3f7"); }
      });
    }

    var _lastDrawGeomSig = "";
    var _lastModelRef = null, _lastAnaRef = null, _lastDesRef = null, _lastChkRef = null, _lastYjkMapRef = null;
    var _lastRefStamp = 0;
    var _dcvCache = { ana: null, dispVar: null, view: null, dcv: null, vvx: 1e-9, vvn: -1e-9 };
    function countTrueKeys(obj) {
      if (!obj) { return 0; }
      var c = 0, h = 0;
      for (var k in obj) {
        if (obj[k]) {
          c++;
          var n = +k;
          if (isFinite(n)) { h = (h * 31 + n) | 0; }
        }
      }
      return c + ":" + h;
    }
    function computeDrawGeomSig() {
      if (_H.model !== _lastModelRef || _H.ana !== _lastAnaRef || _H.designRes !== _lastDesRef ||
          _H.lastCheckReport !== _lastChkRef || _H.yjkCompileMap !== _lastYjkMapRef) {
        _lastModelRef = _H.model; _lastAnaRef = _H.ana; _lastDesRef = _H.designRes;
        _lastChkRef = _H.lastCheckReport; _lastYjkMapRef = _H.yjkCompileMap;
        _lastRefStamp++;
      }
      var D = _H.D || {};
      var m = _H.model || {};
      var defA = (D.view === "model" || D.view === "design") ? 0 : effMag();
      return [
        _lastRefStamp,
        (m.nodes && m.nodes.length) || 0,
        (m.members && m.members.length) || 0,
        (m.areas && m.areas.length) || 0,
        D.dim || "2d", D.menu || "", D.view || "", D.light ? 1 : 0,
        D.showExtrude ? 1 : 0, D.showAreaMesh === false ? 0 : 1,
        D.showAreaShrink ? 1 : 0, D.showNodes === false ? 0 : 1,
        D.showAreaCloud ? 1 : 0, D.colorMode || "default",
        D.dispVar || "", D.cloudVar || "", D.designMode || "",
        D.checkViz || "", D.checkIsolate ? 1 : 0,
        D.isolateStory3d ? 1 : 0,
        D.planeZ || 0, D.secY0 || 0, D.secX0 || 0,
        Math.round(defA * 1000) / 1000,
        D.dispCurveSegs || 0,
        Math.round((D.displayScale || 1) * 10) / 10,
        countTrueKeys(_H.selNodes),
        countTrueKeys(_H.selMembers),
        countTrueKeys(_H.selAreas),
        (_H.checkHighlight ? 1 : 0)
      ].join("|");
    }

    function draw() {
      var _curGeomSig = computeDrawGeomSig();
      var _geomChanged = (_curGeomSig !== _lastDrawGeomSig);
      if (_geomChanged) {
        _lastDrawGeomSig = _curGeomSig;
        _H._sceneVer++;
        _H._pColorStatsFrameCache = null;
      }
      if (_H._interRaf) { cancelAnimationFrame(_H._interRaf); _H._interRaf = 0; _H._interWin = -1; }
      if (_H._wheelFlushTimer) { clearTimeout(_H._wheelFlushTimer); _H._wheelFlushTimer = 0; }
      var _wasInter = !!_H._isInteracting3d;
      if (!_wasInter) { _H._isInteracting3d = false; }
      // 几何 / 设计视图无变形动画：进入时自动停止
      if (_H.anim && _H.anim.on && (_H.D.view === "model" || _H.D.view === "design")) {
        _H.anim.on = false; _H.anim.k = 1;
        if (_H.anim.raf) { cancelAnimationFrame(_H.anim.raf); }
        _H.anim.raf = null;
        syncAnimUI();
      }
      // 2D 与 3D 统一采用 drawOneView 渲染管线（2D = 单主窗 secX 正立面，3D = 四窗口）
      try {
        if (_H.ana && _H.ana.u && _H.ana.all) {
          var vvx, vvn;
          if (_dcvCache.ana === _H.ana && _dcvCache.dispVar === _H.D.dispVar && _dcvCache.view === _H.D.view && _dcvCache.dcv) {
            _H.DCV = _dcvCache.dcv;
            vvx = _dcvCache.vvx;
            vvn = _dcvCache.vvn;
          } else {
            var st0 = (_H.ana.all.length && _H.ana.u.length >= _H.ana.all.length * 6 - 1e-9) ? 6 : 3;
            _H.DCV = _H.ana.all.map(function (p, i) {
              var ux = _H.ana.u[st0 * i] || 0;
              var uy = st0 === 6 ? (_H.ana.u[st0 * i + 1] || 0) : 0;
              var uz = st0 === 6 ? (_H.ana.u[st0 * i + 2] || 0) : (_H.ana.u[st0 * i + 1] || 0);
              var v = _H.D.dispVar === "ux" ? ux : _H.D.dispVar === "uy" ? uy : _H.D.dispVar === "uz" ? uz : Math.hypot(ux, uy, uz);
              return v * 1000;
            });
            var vv = _H.DCV;
            vvx = 1e-9; vvn = -1e-9;
            for (var ivR = 0; ivR < vv.length; ivR++) {
              if (vv[ivR] > vvx) { vvx = vv[ivR]; }
              if (vv[ivR] < vvn) { vvn = vv[ivR]; }
            }
            // 纳入单杆跨中解析位移极值，确保 NSUB=1 时位移云图色标量程精确涵盖跨中挠度
            if (_H.D.view === "disp" && _H.ana.elems && _H.ana.elems.length && window.FrameSolver && typeof FrameSolver.evalElemDisp === "function") {
              for (var ieR = 0; ieR < _H.ana.elems.length; ieR++) {
                var elR = _H.ana.elems[ieR];
                for (var sR = 1; sR <= 3; sR++) {
                  var dvR = FrameSolver.evalElemDisp(_H.ana, elR, elR.Lsub * (sR * 0.25));
                  var vR = (_H.D.dispVar === "ux" ? dvR[0] : _H.D.dispVar === "uy" ? dvR[1] : _H.D.dispVar === "uz" ? dvR[2] : Math.hypot(dvR[0], dvR[1], dvR[2])) * 1000;
                  if (vR > vvx) { vvx = vR; }
                  if (vR < vvn) { vvn = vR; }
                }
              }
            }
            _dcvCache = { ana: _H.ana, dispVar: _H.D.dispVar, view: _H.D.view, dcv: _H.DCV, vvx: vvx, vvn: vvn };
          }
          if (_H.D.view === "force" && _H.D.showAreaCloud && _H.ana.areaElems && _H.ana.areaElems.length) {
            var rng3 = cloudRange();
            _H.CB.kind = "stress"; _H.CB.rng = rng3;
            _H.CB.lo = (_H.D.cloudLo == null) ? rng3.min : _H.clamp(_H.D.cloudLo, rng3.min, rng3.max);
            _H.CB.hi = (_H.D.cloudHi == null) ? rng3.max : _H.clamp(_H.D.cloudHi, rng3.min, rng3.max);
            if (_H.CB.hi - _H.CB.lo < 1e-9) { _H.CB.hi = _H.CB.lo + Math.max(1e-9, Math.abs(_H.CB.lo) * 1e-3); }
            _H.CB.title = (_H.SB_NAMES[_H.D.cloudVar] || _H.D.cloudVar) + " (" + _H.stressU() + ")";
            _H.CB.show = true;
          } else {
            computeCloudBar(_H.D.view, vvx, vvn);
          }
        }
      } catch (e0) {}
      if ((_H.D.dim || "2d") === "3d") {
        _H.drawMulti();
      } else {
        _H._mb3Cached = null;
        _H._mb3Cached = _H.modelBounds3();
        try {
          drawOneView("cv", "secX", true);
        } finally {
          _H._mb3Cached = null;
        }
      }
      if (typeof _H.drawOverlay === "function") { _H.drawOverlay(); }
      else if (typeof _H.drawBoxSelOverlay === "function") { _H.drawBoxSelOverlay(); }
      if (!_wasInter) {
        _H.updateCloudBar();
        _H.updateStatusHelp();
        if (typeof _H.updateCheckLegend === "function") { _H.updateCheckLegend(); }
        if (typeof _H.syncRebarPlanBar === "function") { _H.syncRebarPlanBar(); }
      }
    }

    function drawSupport(ctx, bx, by, bc, wdt, isHL) {
      bc = bc || {};
      var _ux = !!bc.ux, _uy = !!bc.uy, _uz = !!(bc.uz != null ? bc.uz : bc.uy);
      var _rx = !!bc.rx, _ry = !!(bc.ry != null ? bc.ry : bc.rz), _rz = !!bc.rz;
      var isFix3D = _ux && _uy && _uz && _rx && _ry && _rz;
      var isFix2D = _ux && _uz && _ry && !isFix3D;
      var isPin3D = _ux && _uy && _uz && !_rx && !_ry && !_rz;
      var isPin2D = _ux && _uz && !_uy && !_rx && !_ry && !_rz;
      var isRoller = ((_uz && !_ux && !_uy) || (_ux && !_uz && !_uy)) && !_rx && !_ry && !_rz;
      if (isHL) {
        ctx.save();
        ctx.strokeStyle = "#ff6b35";
        ctx.fillStyle = "rgba(255, 107, 53, 0.24)";
        ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.arc(bx, by + wdt * 0.45, wdt * 1.65, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = isHL ? "rgba(255, 107, 53, 0.36)" : (_H.D.light ? "rgba(11, 127, 168, 0.18)" : "rgba(229, 181, 103, 0.24)");
      ctx.strokeStyle = isHL ? "#ff6b35" : _H.TH().support;
      ctx.lineWidth = isHL ? 2.1 : 1.45;
      if (isFix3D || isFix2D) {
        // 刚接（固定端）：经典矩形实心块 + 底线与斜线（与铰接三角形一眼区分；3D 6DOF 底边加厚）
        var fw = wdt * 1.0, fh = wdt * 0.72;
        ctx.fillRect(bx - fw, by, fw * 2, fh);
        ctx.strokeRect(bx - fw, by, fw * 2, fh);
        ctx.beginPath(); ctx.moveTo(bx - wdt * 1.35, by + fh); ctx.lineTo(bx + wdt * 1.35, by + fh); ctx.stroke();
        if (isFix3D) {
          ctx.fillStyle = isHL ? "#ff6b35" : _H.TH().support;
          ctx.fillRect(bx - wdt * 1.15, by + fh, wdt * 2.3, Math.max(2.5, wdt * 0.24));
        } else {
          for (var hi = -2; hi <= 2; hi++) {
            var hx = bx + hi * wdt * 0.48;
            ctx.beginPath(); ctx.moveTo(hx, by + fh); ctx.lineTo(hx - wdt * 0.28, by + fh + wdt * 0.36); ctx.stroke();
          }
        }
        return;
      }
      if (isPin3D || isPin2D) {
        ctx.beginPath(); ctx.moveTo(bx - wdt, by + wdt); ctx.lineTo(bx, by); ctx.lineTo(bx + wdt, by + wdt); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(bx - wdt * 1.3, by + wdt); ctx.lineTo(bx + wdt * 1.3, by + wdt); ctx.stroke();
        ctx.beginPath(); ctx.arc(bx, by, wdt * 0.42, 0, Math.PI * 2);
        ctx.fillStyle = _H.D.light ? "#ffffff" : "#181d2a"; ctx.fill(); ctx.stroke();
        if (isPin3D) {
          ctx.beginPath(); ctx.arc(bx, by, wdt * 0.16, 0, Math.PI * 2); ctx.fillStyle = _H.TH().support; ctx.fill();
        }
        return;
      }
      if (isRoller) {
        ctx.beginPath(); ctx.moveTo(bx - wdt, by + wdt); ctx.lineTo(bx, by); ctx.lineTo(bx + wdt, by + wdt); ctx.closePath();
        ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.arc(bx - wdt * 0.45, by + wdt * 1.28, wdt * 0.24, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(bx + wdt * 0.45, by + wdt * 1.28, wdt * 0.24, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(bx - wdt * 1.2, by + wdt * 1.56); ctx.lineTo(bx + wdt * 1.2, by + wdt * 1.56); ctx.stroke();
        return;
      }
      // 自定义部分自由度约束：菱形 + 紧凑自由度文字标识
      var r = wdt * 0.72;
      ctx.beginPath(); ctx.moveTo(bx, by - r); ctx.lineTo(bx + r, by); ctx.lineTo(bx, by + r); ctx.lineTo(bx - r, by); ctx.closePath();
      ctx.fill(); ctx.stroke();
      var dofTags = [];
      if (_ux) { dofTags.push("x"); } if (_uy) { dofTags.push("y"); } if (_uz) { dofTags.push("z"); }
      if (_rx) { dofTags.push("rx"); } if (_ry) { dofTags.push("ry"); } if (_rz) { dofTags.push("rz"); }
      if (dofTags.length) {
        ctx.save();
        ctx.font = "600 " + Math.max(6, Math.round(wdt * 0.9)) + "px Segoe UI, Microsoft YaHei";
        ctx.fillStyle = _H.TH().support; ctx.textAlign = "center";
        ctx.fillText(dofTags.join(""), bx, by + r + Math.max(7, wdt * 0.95));
        ctx.restore();
      }
    }

    function arrowHead(ctx, x0, y0, x1, y1, size) {
      var a = Math.atan2(y1 - y0, x1 - x0);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - size * Math.cos(a - 0.4), y1 - size * Math.sin(a - 0.4));
      ctx.lineTo(x1 - size * Math.cos(a + 0.4), y1 - size * Math.sin(a + 0.4));
      ctx.closePath(); ctx.fill();
    }
    /* 文字锐化：全画布取消阴影/光晕；压在图形上的文字改用无模糊细描边保证可读 */
    function outlineForText(ctx) {
      ctx.lineWidth = 3; ctx.lineJoin = "round";
      ctx.strokeStyle = _H.D.light ? "rgba(255,255,255,0.85)" : "rgba(46,52,72,0.85)";
    }
    function tag(ctx, txt, x, y, small, color) {
      ctx.save();
      ctx.font = "600 " + small + "px Segoe UI, Microsoft YaHei";
      ctx.textAlign = "center";
      var w = ctx.measureText(txt).width, cw = _H.T.cw || 800;
      var px = _H.clamp(x, w / 2 + 4, cw - w / 2 - 4);
      outlineForText(ctx); ctx.strokeText(txt, px, y);
      ctx.fillStyle = color; ctx.fillText(txt, px, y);
      ctx.restore();
    }

    function drawNodeLoads(ctx, nodes, idx, sx, sy, small) {
      if (!_H.isLoadTypeOn("nodeBeam") && !_H.isLoadValsOn("nodeBeam")) { return; }
      var dispL = _H.getDisplayLoadBuckets();
      var nlMap = dispL.nodeLoads || {};
      var colNF = _H.D.light ? "#c2410c" : "#ff9f43";
      var colNZ = _H.D.light ? "#6d28d9" : "#c59bff";
      var colNT = _H.D.light ? "#9a3412" : "#ffc98a";
      var ldScale = (_H.D.loadScale || 1) * _H.symScale("loadSym");
      var ldFont = +(_H.clamp(small * (_H.D.loadScale || 1) * _H.symScale("loadVal"), 5, 42)).toFixed(1);
      ctx.strokeStyle = colNF; ctx.fillStyle = colNF; ctx.lineWidth = 2;
      nodes.forEach(function (n) {
        var nl = nlMap[n.id]; if (!nl) { return; }
        var i = idx[n.id], x = sx[i], y = sy[i], fx = nl.fx || 0;
        var fy = ((nl.fz != null ? nl.fz : nl.fy) || 0), mz = ((nl.my != null ? nl.my : nl.mz) || 0);
        var base = Math.max(32, _H.T.scale * 0.7) * ldScale;
        if (fx) {
          var ex = x + Math.sign(fx) * base;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ex, y); ctx.stroke();
          arrowHead(ctx, x, y, ex, y, 10);
        }
        if (fy) {
          var ey = y - Math.sign(fy) * base;
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, ey); ctx.stroke();
          arrowHead(ctx, x, y, x, ey, 10);
        }
        if (mz) { ctx.beginPath(); ctx.arc(x, y, base * 0.5, 0.4, 5.5); ctx.stroke(); }
        // Fz（3D/面外）：以 ⊗ 符号表示，数值随荷载数值开关显示（2D 下 fz 为面内竖向，不画此符号）
        if (nl.fz && (_H.D.dim || "2d") === "3d") {
          ctx.save(); ctx.font = "600 " + ldFont + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
          ctx.fillStyle = colNZ;
          ctx.fillText("⊗" + (_H.D.showLoadVals ? _H.roundN(_H.fO(nl.fz), 2) : ""), x, y + base * 0.55 + Math.round(ldFont));
          ctx.restore();
        }
        if (_H.D.showLoadVals && (fx || fy || mz || nl.fz)) {
          var s = [];
          if (fx) { s.push("Fx=" + _H.roundN(_H.fO(fx), 3)); }
          if (fy) { s.push("Fz=" + _H.roundN(_H.fO(fy), 3)); }
          if (nl.fz && (_H.D.dim || "2d") === "3d") { s.push("Fz=" + _H.roundN(_H.fO(nl.fz), 3)); }
          if (mz) { s.push("My=" + _H.roundN(_H.momO(mz), 3)); }
          ctx.save(); ctx.font = "600 " + ldFont + "px Segoe UI, Microsoft YaHei"; ctx.textAlign = "left";
          var _lt = s.join("  ");
          outlineForText(ctx); ctx.strokeText(_lt, x + 8, y - 9);
          ctx.fillStyle = colNT; ctx.fillText(_lt, x + 8, y - 9);
          ctx.restore();
        }
      });
    }

    function memberLoadValue(ld, x) {
      if (ld.type === "udl") { return ld.q; }
      if (ld.type === "trap") {
        if (x < ld.c || x > ld.d) { return 0; }
        var dd = ld.d - ld.c;
        return dd === 0 ? ld.q1 : ld.q1 + (ld.q2 - ld.q1) * (x - ld.c) / dd;
      }
      return 0;
    }

    function drawMemberLoads(ctx, small) {
      var showDirect2 = _H.isLoadTypeOn("nodeBeam") || _H.isLoadValsOn("nodeBeam");
      var showXfer2 = _H.isLoadTypeOn("slabTransfer") || _H.isLoadValsOn("slabTransfer");
      if (!showDirect2 && !showXfer2) { return; }
      var dispL = _H.getDisplayLoadBuckets();
      var mlMap = dispL.memLoads || {};
      var colDist2 = _H.D.light ? "#047857" : "#7bf7c9";
      var colXfer2 = _H.D.light ? "#0284c7" : "#38bdf8";
      var colPoint2 = _H.D.light ? "#b45309" : "#ffd166";
      var ldScale = (_H.D.loadScale || 1) * _H.symScale("loadSym");
      var ldFont = +(_H.clamp(small * (_H.D.loadScale || 1) * _H.symScale("loadVal"), 5, 42)).toFixed(1);
      var qmaxAll = 0;
      _H.model.members.forEach(function (m) {
        var loads = mlMap[m.id]; if (!loads) { return; }
        loads.forEach(function (ld) {
          if (!ld || ld.type === "point") { return; }
          if (ld._fromSlab ? !showXfer2 : !showDirect2) { return; }
          qmaxAll = Math.max(qmaxAll, Math.abs(ld.q || 0), Math.abs(ld.q1 || 0), Math.abs(ld.q2 || 0));
        });
      });
      var dim = Math.min(_H.T.cw || 800, _H.T.ch || 600);
      var pxU = qmaxAll > 0 ? (0.065 * dim) / qmaxAll * ldScale : 0;

      _H.model.members.forEach(function (m) {
        var loads = mlMap[m.id]; if (!loads || !loads.length) { return; }
        var _uzM = (m.uz != null ? m.uz : m.uy) || 0, _uxM = m.ux || 0;
        var _sgn2 = Math.abs(_uzM) <= 0.99 ? (_uxM >= 0 ? 1 : -1) : -1;
        var nd = memDirNormal(m), dx = -nd.x * _sgn2, dy = -nd.y * _sgn2; // 与 solver.js 2D/3D 统一后的荷载正方向
        function P(x) { return memScreenPoint(m, x); }

        loads.forEach(function (ld) {
          if (!ld) { return; }
          var isXfer = !!ld._fromSlab;
          if (isXfer ? !showXfer2 : !showDirect2) { return; }
          var symOn = isXfer ? _H.isLoadTypeOn("slabTransfer") : _H.isLoadTypeOn("nodeBeam");
          var valOn = isXfer ? _H.isLoadValsOn("slabTransfer") : _H.isLoadValsOn("nodeBeam");
          if (ld.type === "point") {
            var a = _H.clamp(ld.a, 0, m.L), p0 = P(a);
            var sgn = ld.P >= 0 ? 1 : -1;
            var len = Math.max(42, 0.14 * dim) * ldScale * sgn;
            var tx = p0[0] + dx * len, ty = p0[1] + dy * len;
            if (symOn) {
              ctx.strokeStyle = colPoint2; ctx.fillStyle = colPoint2; ctx.lineWidth = 2;
              ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(tx, ty); ctx.stroke();
              arrowHead(ctx, p0[0], p0[1], tx, ty, 10);
            }
            if (valOn) { tag(ctx, "P=" + _H.roundN(_H.fO(ld.P), 3), tx + dx * 12 * sgn, ty + dy * 12 * sgn, ldFont, colPoint2); }
            return;
          }
          // 分布荷载：箭头 + 外轮廓线
          var stations = [];
          if (ld.type === "udl") { for (var i = 0; i <= 6; i++) { stations.push(m.L * i / 6); } }
          else {
            var c = _H.clamp(ld.c, 0, m.L), d = _H.clamp(ld.d, 0, m.L);
            for (var k = 0; k <= 6; k++) { stations.push(c + (d - c) * k / 6); }
          }
          var tips = stations.map(function (x) {
            var p = P(x), v = memberLoadValue(ld, x);
            return [p[0] + dx * v * pxU, p[1] + dy * v * pxU];
          });
          var useC = isXfer ? colXfer2 : colDist2;
          if (symOn) {
            ctx.strokeStyle = useC; ctx.fillStyle = useC; ctx.lineWidth = 1.5;
            ctx.beginPath();
            for (var t = 0; t < tips.length; t++) { if (t === 0) { ctx.moveTo(tips[t][0], tips[t][1]); } else { ctx.lineTo(tips[t][0], tips[t][1]); } }
            ctx.stroke();
            stations.forEach(function (x, sidx) {
              var p = P(x), tip = tips[sidx];
              ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(tip[0], tip[1]); ctx.stroke();
              arrowHead(ctx, p[0], p[1], tip[0], tip[1], 6.5);
            });
          }
          if (valOn) {
            var xm = ld.type === "udl" ? m.L / 2 : (_H.clamp(ld.c, 0, m.L) + _H.clamp(ld.d, 0, m.L)) / 2;
            var pl = P(xm), vv = memberLoadValue(ld, xm);
            var pfx = isXfer ? "导q=" : "q=";
            var txt = ld.type === "udl" ? (pfx + _H.roundN(_H.lO(ld.q), 3)) : (pfx + _H.roundN(_H.lO(ld.q1), 3) + "→" + _H.roundN(_H.lO(ld.q2), 3));
            tag(ctx, txt, pl[0] + dx * vv * pxU + dx * 13, pl[1] + dy * vv * pxU + dy * 13, ldFont, isXfer ? (_H.D.light ? "#0369a1" : "#7dd3fc") : (_H.D.light ? "#065f46" : "#f2f3f7"));
          }
        });
      });
    }

    function sampleMember(mid, x) {
      var els = _H.ana && _H.ana.byMember ? _H.ana.byMember[mid] : null;
      if (!els) { return { N: 0, V: 0, M: 0, Vy: 0, Vz: 0, My: 0, Mz: 0, T: 0 }; }
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (x >= el.xa - 1e-9 && x <= el.xa + el.Lsub + 1e-9) {
          var t = _H.clamp(x - el.xa, 0, el.Lsub), f = el.forces || [];
          if (!f.length) { return { N: el.axial || 0, V: 0, M: 0, Vy: 0, Vz: 0, My: 0, Mz: 0, T: 0 }; }
          var i0 = 0, i1 = 0, fr = 0;
          if (f.length > 1) {
            if (t <= (f[0].t || 0)) { i0 = 0; i1 = 0; fr = 0; }
            else if (t >= (f[f.length - 1].t || el.Lsub || 0)) { i0 = f.length - 1; i1 = i0; fr = 0; }
            else {
              var lo = 0, hi = f.length - 1;
              while (hi - lo > 1) {
                var md = (lo + hi) >> 1;
                if ((f[md].t || 0) <= t) { lo = md; } else { hi = md; }
              }
              i0 = lo; i1 = hi;
              var dt = (f[i1].t || 0) - (f[i0].t || 0);
              fr = dt > 1e-12 ? _H.clamp((t - (f[i0].t || 0)) / dt, 0, 1) : 0;
            }
          }
          function lin(g) { return (f[i0][g] || 0) + ((f[i1][g] || 0) - (f[i0][g] || 0)) * fr; }
          var Mz = (f[i0].Mz != null) ? lin("Mz") : ((f[i0].M3 != null) ? lin("M3") : lin("M"));
          var My = (f[i0].My != null) ? lin("My") : ((f[i0].M2 != null) ? lin("M2") : lin("M"));
          var M2v = (f[i0].M2 != null) ? lin("M2") : My;
          var M3v = (f[i0].M3 != null) ? lin("M3") : Mz;
          return { N: el.axial, V: lin("S"), M: Mz, Vy: lin("S"), Vz: (f[i0].Vz != null) ? lin("Vz") : 0, My: My, Mz: Mz, T: (f[i0].T != null) ? lin("T") : 0, M2: M2v, M3: M3v };
        }
      }
      return { N: 0, V: 0, M: 0, Vy: 0, Vz: 0, My: 0, Mz: 0, T: 0 };
    }

    function drawStation(ctx) {
      if (_H.stationM === null) { return; }
      var m = _H.memberById(_H.stationM); if (!m || m.L == null) { return; }
      var x = _H.clamp(_H.D.station, 0, 1) * m.L;
      var ps = memScreenPoint(m, x), px = ps[0], py = ps[1];
      var v = sampleMember(_H.stationM, x);
      ctx.fillStyle = "#f5d08a"; ctx.strokeStyle = "#ff9f43"; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      var txt = "x=" + _H.fmtLen(x, 3) + _H.D.lenUnit + "  N=" + _H.fO(v.N).toFixed(1) + "  V=" + _H.fO(v.V).toFixed(1) + "  M=" + _H.momO(v.M).toFixed(1);
      ctx.font = "11px Segoe UI, Microsoft YaHei";
      var w = ctx.measureText(txt).width;
      ctx.fillStyle = _H.TH().stationBg; ctx.fillRect(px + 8, py - 20, w + 12, 18);
      ctx.strokeStyle = "rgba(255, 224, 102, 0.6)"; ctx.lineWidth = 1; ctx.strokeRect(px + 8, py - 20, w + 12, 18);
      ctx.fillStyle = _H.D.light ? "#7a5100" : "#f2f3f7"; ctx.textAlign = "left"; ctx.fillText(txt, px + 14, py - 7);
    }

    function drawForceValues(ctx, small) {
      var pending = [];
      _H.model.members.forEach(function (m) {
        var els = _H.ana.byMember[m.id];
        if (!els || !els.length || m.L == null) { return; }
        var nd = memDirNormal(m), nX = nd.x, nY = nd.y;
        function place(xm, val, label, color, off) {
          var ps = memScreenPoint(m, xm), px = ps[0], py = ps[1];
          pending.push({ x: px + nX * off, y: py + nY * off, txt: label + "=" + _H.fO(val).toFixed(1), color: color });
        }
        if (_H.D.showMoment) {
          var bM = 0, xM = 0;
          els.forEach(function (el) { el.forces.forEach(function (p) { if (Math.abs(p.M) > bM) { bM = Math.abs(p.M); xM = el.xa + p.t; } }); });
          place(xM, bM, "M", "#ff8080", 16);
        }
        if (_H.D.showShear) {
          var bV = 0, xV = 0;
          els.forEach(function (el) { el.forces.forEach(function (p) { if (Math.abs(p.S) > bV) { bV = Math.abs(p.S); xV = el.xa + p.t; } }); });
          place(xV, bV, "V", "#4fd1ff", 34);
        }
        if (_H.D.showAxial) { place(m.L / 2, Math.abs(els[0].axial), "N", "#63e06a", 52); }
      });
      // 交汇节点多杆标签防重叠：按 y 排序，仅 x 重叠才避让（否则会级联下移），y 钳制不出画布
      try { ctx.font = "600 " + +(_H.clamp(small * _H.symScale("forceVal"), 5, 38)).toFixed(1) + "px Segoe UI, Microsoft YaHei"; } catch (eF2) {}
      pending.forEach(function (tg) {
        try { tg._w = ctx.measureText(tg.txt).width; } catch (eM2) { tg._w = String(tg.txt || "").length * small * 0.6; }
      });
      pending.sort(function (a, b) { return a.y - b.y; });
      var _placed2 = [], _ch2 = (typeof _H.T !== "undefined" && _H.T.ch) ? _H.T.ch : 600;
      var _gap2 = small + 3;
      pending.forEach(function (tg) {
        var guard = 0;
        while (guard++ < 24) {
          var bestHit2 = null, hy = -1e9, _pj;
          for (_pj = 0; _pj < _placed2.length; _pj++) {
            var q = _placed2[_pj];
            if (Math.abs(tg.y - q.y) < _gap2 && Math.abs(tg.x - q.x) < (tg._w + q._w) / 2 + 6) {
              if (q.y > hy) { hy = q.y; bestHit2 = q; }
            }
          }
          if (!bestHit2) { break; }
          tg.y = bestHit2.y + _gap2;
        }
        tg.y = _H.clamp(tg.y, 10, _ch2 - 8);
        _placed2.push(tg);
      });
      pending.forEach(function (tg) { tag(ctx, tg.txt, tg.x, tg.y, small, tg.color); });
    }

    // 内力极值：在极值所在截面画标记点并标注数值（M / V / N）
    function drawExtremes(ctx, small) {
      _H.model.members.forEach(function (m) {
        var els = _H.ana.byMember[m.id];
        if (!els || !els.length || m.L == null) { return; }
        var nd = memDirNormal(m);
        function marker(x, val, label, color, off) {
          var ps = memScreenPoint(m, _H.clamp(x, 0, m.L)), px = ps[0], py = ps[1];
          ctx.fillStyle = color; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.arc(px, py, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + nd.x * off, py + nd.y * off);
          ctx.strokeStyle = color; ctx.lineWidth = 1.2; ctx.stroke();
          tag(ctx, label + "=" + _H.fO(val).toFixed(1), px + nd.x * off + nd.x * 8, py + nd.y * off + nd.y * 8, small, color);
        }
        if (_H.D.showMoment) {
          var bM = 0, xM = 0;
          els.forEach(function (el) { el.forces.forEach(function (p) { if (Math.abs(p.M) > bM) { bM = Math.abs(p.M); xM = el.xa + p.t; } }); });
          marker(xM, bM, "|M|max", "#ff8080", 18);
        }
        if (_H.D.showShear) {
          var bV = 0, xV = 0;
          els.forEach(function (el) { el.forces.forEach(function (p) { if (Math.abs(p.S) > bV) { bV = Math.abs(p.S); xV = el.xa + p.t; } }); });
          marker(xV, bV, "|V|max", "#4fd1ff", -20);
        }
        if (_H.D.showAxial) { marker(m.L / 2, Math.abs(els[0].axial), "|N|max", "#63e06a", 38); }
      });
    }


    /* ================= 壳梁 / 壳柱参考线绘制与内力图 ================= */
    // 参考线（含变形）的屏幕折线：端点按母单元四角变形后位置双线性插值
    function shellCutScreen(cut) {
      if (!cut || !_H.ana || !_H.gSX) { return null; }
      var a = null;
      (_H.model.areas || []).forEach(function (aa) { if (aa.id === cut.aid) { a = aa; } });
      if (!a || !a.nodes || a.nodes.length !== 4) { return null; }
      var D00 = null, D10 = null, D11 = null, D01 = null;
      var ids = [a.nodes[0], a.nodes[1], a.nodes[2], a.nodes[3]];
      var pts = ids.map(function (nid) { var gi = _H.ana.idx[nid]; return (gi == null) ? null : [_H.gSX[gi], _H.gSY[gi]]; });
      if (pts.some(function (p) { return !p; })) { return null; }
      D00 = pts[0]; D10 = pts[1]; D11 = pts[2]; D01 = pts[3];
      function edgeMid(p, q) { return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; }
      var e0, e1;
      if (cut.kind === "beam") { e0 = edgeMid(D00, D01); e1 = edgeMid(D10, D11); }
      else { e0 = edgeMid(D00, D10); e1 = edgeMid(D01, D11); }
      return cut.pts.map(function (p) {
        var t = _H.clamp(p.x / (cut.L || 1), 0, 1);
        return [e0[0] + (e1[0] - e0[0]) * t, e0[1] + (e1[1] - e0[1]) * t];
      });
    }
    function shellCutColor(cut) { return cut.kind === "beam" ? _H.SHELL_BEAM_COL : _H.SHELL_COL_COL; }
    function shellCutName(cut) { return (cut.kind === "beam" ? "壳梁S" : "壳柱S") + cut.aid; }
    function enabledShellCuts(forForce) {
      if (!_H.ana || !_H.ana.shellCuts) { return []; }
      return _H.ana.shellCuts.filter(function (c) {
        return forForce ? (c.kind === "beam" ? _H.D.showShellBeamF : _H.D.showShellColF)
                        : (c.kind === "beam" ? (_H.D.showShellBeam || _H.D.showShellBeamF) : (_H.D.showShellCol || _H.D.showShellColF));
      });
    }
    // 参考线细线（不同方向不同颜色：梁橙 / 柱青）
    function drawShellRefs(ctx) {
      var list = enabledShellCuts(false);
      if (!list.length) { return; }
      ctx.save();
      ctx.lineWidth = 1.6; ctx.setLineDash([]);
      list.forEach(function (cut) {
        var sp = shellCutScreen(cut);
        if (!sp || !sp.length) { return; }
        ctx.strokeStyle = shellCutColor(cut);
        ctx.beginPath();
        sp.forEach(function (p, i) { if (i) { ctx.lineTo(p[0], p[1]); } else { ctx.moveTo(p[0], p[1]); } });
        ctx.stroke();
        // 端点小圆点 + 编号
        sp.forEach(function (p, i) {
          if (i !== 0 && i !== sp.length - 1) { return; }
          ctx.fillStyle = shellCutColor(cut);
          ctx.beginPath(); ctx.arc(p[0], p[1], 3, 0, Math.PI * 2); ctx.fill();
        });
        var mid = sp[Math.floor(sp.length / 2)];
        tag(ctx, shellCutName(cut), mid[0], mid[1] - 8, 10, shellCutColor(cut));
      });
      ctx.restore();
    }
    // 参考线内力图：当成框架构件，沿线画 M / V / N（受 showMoment/showShear/showAxial 控制）
    function drawShellCutDiagrams(ctx, cw, ch, peakM, peakV, peakN) {
      var list = enabledShellCuts(true);
      if (!list.length) { return; }
      var _fdK2 = _H.symScale("forceDiag");
      var dscM = (0.11 * Math.min(cw, ch)) / (peakM || 1) * _H.D.dscale * _fdK2;
      var dscV = (0.11 * Math.min(cw, ch)) / (peakV || 1) * _H.D.dscale * _fdK2;
      var dscN = (0.11 * Math.min(cw, ch)) / (peakN || 1) * _H.D.dscale * _fdK2;
      ctx.save(); ctx.lineJoin = "round";
      function one(cut, getV, dsc, fill, stroke) {
        var sp = shellCutScreen(cut);
        if (!sp || sp.length < 2) { return; }
        var n = sp.length, i;
        var ex = sp[n - 1][0] - sp[0][0], ey = sp[n - 1][1] - sp[0][1], L = Math.hypot(ex, ey) || 1;
        var nX = -ey / L, nY = ex / L;
        ctx.beginPath(); ctx.moveTo(sp[0][0], sp[0][1]);
        for (i = 1; i < n; i++) { ctx.lineTo(sp[i][0], sp[i][1]); }
        for (i = n - 1; i >= 0; i--) {
          var v = getV(cut.pts[i]);
          ctx.lineTo(sp[i][0] + nX * v * dsc, sp[i][1] + nY * v * dsc);
        }
        ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = stroke; ctx.lineWidth = 1.4; ctx.stroke();
      }
      list.forEach(function (cut) {
        if (_H.D.showAxial) { one(cut, function (p) { return p.N; }, dscN, "rgba(130, 240, 140, 0.20)", "#63e06a"); }
        if (_H.D.showMoment) { one(cut, function (p) { return p.M; }, dscM, "rgba(255, 120, 120, 0.24)", "#ff8080"); }
        if (_H.D.showShear) { one(cut, function (p) { return p.S !== undefined ? p.S : p.V; }, dscV, "rgba(80, 210, 255, 0.22)", "#4fd1ff"); }
      });
      ctx.restore();
    }
    // 参考线内力数值标注（最大值位置）
    function drawShellCutValues(ctx, small) {
      var list = enabledShellCuts(true);
      if (!list.length || !_H.D.showForceVals) { return; }
      list.forEach(function (cut) {
        var sp = shellCutScreen(cut);
        if (!sp || !sp.length) { return; }
        var n = sp.length;
        var ex = sp[n - 1][0] - sp[0][0], ey = sp[n - 1][1] - sp[0][1], L = Math.hypot(ex, ey) || 1;
        var nX = -ey / L, nY = ex / L;
        function place(idx, val, label, color, off) {
          tag(ctx, shellCutName(cut) + label + "=" + _H.fO(val).toFixed(1), sp[idx][0] + nX * off, sp[idx][1] + nY * off, small, color);
        }
        function argmax(key) {
          var bi = 0, bv = 0, i;
          for (i = 0; i < cut.pts.length; i++) { if (Math.abs(cut.pts[i][key]) > bv) { bv = Math.abs(cut.pts[i][key]); bi = i; } }
          return { i: Math.round(bi / (cut.pts.length - 1) * (n - 1)), v: bv };
        }
        if (_H.D.showMoment) { var a = argmax("M"); place(a.i, a.v, "M", "#ff8080", 16); }
        if (_H.D.showShear) { var b = argmax("V"); place(b.i, b.v, "V", "#4fd1ff", 34); }
        if (_H.D.showAxial) { var c = argmax("N"); place(c.i, c.v, "N", "#63e06a", 52); }
      });
    }
    // 悬停/命中：返回最近参考线上的插值内力
    function shellCutAt(px, py) {
      var list = enabledShellCuts(true).length ? enabledShellCuts(true) : enabledShellCuts(false);
      var best = null, bd = 10, bi = 0;
      list.forEach(function (cut) {
        var sp = shellCutScreen(cut);
        if (!sp) { return; }
        for (var i = 0; i + 1 < sp.length; i++) {
          var d = _H.distSeg(px, py, sp[i][0], sp[i][1], sp[i + 1][0], sp[i + 1][1]);
          if (d < bd) { bd = d; best = cut; bi = i; }
        }
      });
      if (!best) { return null; }
      var si = _H.clamp(bi, 0, best.pts.length - 1);
      return { cut: best, f: best.pts[si] || { N: 0, V: 0, M: 0 } };
    }

    /* ================= 壳剖面绘制 =================
     * 主题色：暗色选中用黄（#f5d08a），亮色用蓝（#1b4fb0）保证可见。
     * 起点/终点只保留线（无实心点，可拖拽手柄为空心小圈）；有意义的
     * 边缘实心点画在绘制线与壳的交点（壳内有效段端部）上。
     * 剖面线跟随变形显示：位移/内力视图按 D.mag 对剖面点做位移插值；
     * 存储坐标仍为未变形值（分析基准），交互时经 undeformPt 换算。
     */
    function cutThemeCol(sel) {
      if (_H.D.light) { return sel ? "#1b4fb0" : "#2f7bff"; }
      return sel ? "#f5d08a" : "#e5b567";
    }
    // 任意未变形点 (x,y) 的位移（已乘放大系数，模型单位 m）：近邻 K 点反距离加权
    function dispAt(x, y) {
      var amp = (_H.D.view === "model" || _H.D.view === "design") ? 0 : effMag();
      if (!_H.ana || !_H.ana.all || !_H.ana.u || !amp) { return [0, 0]; }
      var all = _H.ana.all, u = _H.ana.u, n = all.length, i;
      var _st = (n && u.length >= n * 6 - 1e-9) ? 6 : 3;
      var _w = (_st === 6 ? 2 : 1);
      var K = 6, bd = [], bv = [], m = 0;
      for (i = 0; i < n; i++) {
        var dx = x - all[i][0], dy = y - all[i][1], d2 = dx * dx + dy * dy;
        if (d2 < 1e-18) { return [u[_st * i] * amp, u[_st * i + _w] * amp]; }
        if (m < K) { bd.push(d2); bv.push(i); m++; }
        else {
          var mi = 0, k;
          for (k = 1; k < K; k++) { if (bd[k] > bd[mi]) { mi = k; } }
          if (d2 < bd[mi]) { bd[mi] = d2; bv[mi] = i; }
        }
      }
      var sx = 0, sy = 0, sw = 0, k2;
      for (k2 = 0; k2 < m; k2++) { var w = 1 / (bd[k2] + 1e-12); sx += u[_st * bv[k2]] * w; sy += u[_st * bv[k2] + _w] * w; sw += w; }
      if (!(sw > 0)) { return [0, 0]; }
      return [sx / sw * amp, sy / sw * amp];
    }
    function deformPt(x, y) { var d = dispAt(x, y); return [x + d[0], y + d[1]]; }
    // 变形空间坐标 → 未变形存储坐标（阻尼不动点迭代 8 次，大放大系数下也稳定）
    function undeformPt(x, y) {
      var ux = x, uy = y, k;
      for (k = 0; k < 8; k++) {
        var d = dispAt(ux, uy);
        ux += 0.5 * ((x - d[0]) - ux); uy += 0.5 * ((y - d[1]) - uy);
      }
      return [ux, uy];
    }
    // 未变形剖面点 → 变形后屏幕坐标
    function cutDefPt(x, y) { var d = deformPt(x, y); return [toX(d[0]), toZ(d[1])]; }
    // 剖面探针在主图上的屏幕坐标（壳内有效段内插值，随变形移动），无命中返回 null
    function cutProbeScreen(c) {
      var res = (_H.ana && _H.ana.cutResults) ? _H.ana.cutResults[c.id] : null;
      var g = _H.cutGeom(c);
      if (!res || !res.hit || !g) { return null; }
      var hr = _H.cutHitRange(res);
      var x = hr[0] + _H.clamp(_H.D.cutPos == null ? 0.5 : _H.D.cutPos, 0, 1) * (hr[1] - hr[0]);
      var p = cutDefPt(c.x0 + g.sx * x, _H.cutZ0(c) + g.sy * x);
      return [p[0], p[1], x];
    }
    function drawCuts(ctx, small) {
      // 隐藏剖面符号时跳过已有剖面绘制（画线橡皮筋仍显示，保证能新建剖面）
      var list = (_H.D.showCuts === false) ? [] : (_H.model.cuts || []);
      if (!list.length && !(_H.D.mode === "cut" && _H.pendingCut)) { return; }
      var cutK = _H.clamp((small || 10) / 10, 0.55, 2.4);
      ctx.save();
      list.forEach(function (c) {
        var sel = !!_H.selCuts[c.id];
        var col = cutThemeCol(sel);
        // 端点随变形显示
        var pa = cutDefPt(c.x0, _H.cutZ0(c)), pb = cutDefPt(c.x1, _H.cutZ1(c));
        var ax = pa[0], ay = pa[1], bx = pb[0], by = pb[1];
        // 变形后屏幕方向及法向（中轴短 tick 用）
        var ddx = bx - ax, ddy = by - ay, ddl = Math.hypot(ddx, ddy) || 1;
        var dnx = ddy / ddl, dny = -ddx / ddl;
        // 画线全程（细线，起点终点无实心点）
        ctx.strokeStyle = col;
        ctx.lineWidth = sel ? 2 : 1.4;
        ctx.globalAlpha = sel ? 1 : 0.85;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        ctx.globalAlpha = 1;
        var g = _H.cutGeom(c);
        var res = (_H.ana && _H.ana.cutResults) ? _H.ana.cutResults[c.id] : null;
        function cutPtAt(x) { return cutDefPt(c.x0 + g.sx * x, _H.cutZ0(c) + g.sy * x); }
        // 壳内有效段加粗覆盖
        if (g && res && res.hit) {
          ctx.lineWidth = sel ? 4 : 3;
          _H.cutBlocks(res).forEach(function (bl) {
            var qa = cutPtAt(bl.a), qb = cutPtAt(bl.b);
            ctx.beginPath();
            ctx.moveTo(qa[0], qa[1]);
            ctx.lineTo(qb[0], qb[1]);
            ctx.stroke();
          });
          // 边缘实心点：绘制线与壳的交点（每块有效段端部）
          ctx.fillStyle = col;
          ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1;
          _H.cutBlocks(res).forEach(function (bl) {
            [[bl.a], [bl.b]].forEach(function (q) {
              var pe = cutPtAt(q[0]);
              ctx.beginPath(); ctx.arc(pe[0], pe[1], 4.2 * cutK, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            });
          });
        }
        var mc = cutDefPt(c.cx, _H.cutCZ(c)), tl = 7 * cutK;
        ctx.strokeStyle = col; ctx.lineWidth = sel ? 2 : 1.4;
        ctx.beginPath(); ctx.moveTo(mc[0] - dnx * tl, mc[1] - dny * tl); ctx.lineTo(mc[0] + dnx * tl, mc[1] + dny * tl); ctx.stroke();
        if (sel) {
          // 选中时：起点/终点为空心小圈（可拖拽），中轴为实心点
          ctx.strokeStyle = col; ctx.lineWidth = 1.4;
          [[ax, ay], [bx, by]].forEach(function (p) {
            ctx.beginPath(); ctx.arc(p[0], p[1], 3.2 * cutK, 0, Math.PI * 2); ctx.stroke();
          });
          ctx.fillStyle = col;
          ctx.beginPath(); ctx.arc(mc[0], mc[1], 4.2 * cutK, 0, Math.PI * 2); ctx.fill();
          // 同步探针点（与应力图滑点联动，主图可拖）
          var ps = cutProbeScreen(c);
          if (ps) {
            ctx.fillStyle = col;
            ctx.beginPath(); ctx.arc(ps[0], ps[1], 5 * cutK, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.6; ctx.stroke();
            ctx.strokeStyle = col; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.arc(ps[0], ps[1], 7.5 * cutK, 0, Math.PI * 2); ctx.stroke();
          }
        }
        tag(ctx, "S" + c.id, (ax + bx) / 2, (ay + by) / 2 - Math.round((small || 10) * 0.9), small || 10, col);
      });
      // 画线橡皮筋（第二点经节点吸附/15°磁吸，均随变形显示）
      if (_H.D.mode === "cut" && _H.pendingCut && _H.cutHover) {
        var sp0 = cutDefPt(_H.pendingCut.x, _H.pendingCut.z);
        var sx0 = sp0[0], sy0 = sp0[1];
        var ex = _H.cutHover.x, ey = _H.cutHover.y;
        var hn = _H.pickNode(ex, ey);
        if (hn !== null) { var hnn = _H.nodeById(hn); var hp = cutDefPt(hnn.x, _H.nv(hnn)); ex = hp[0]; ey = hp[1]; }
        else if (_H.D.cutSnap) {
          var wxy = undeformPt(fromX(ex), fromZ(ey));
          var sn2 = _H.snapCutAngle(_H.pendingCut.x, _H.pendingCut.z, wxy[0], wxy[1]);
          var spp = cutDefPt(sn2[0], sn2[1]); ex = spp[0]; ey = spp[1];
        }
        ctx.strokeStyle = cutThemeCol(false); ctx.lineWidth = 1.6; ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(sx0, sy0); ctx.lineTo(ex, ey); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = cutThemeCol(false);
        ctx.beginPath(); ctx.arc(sx0, sy0, 4, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }

    // 云图极值标记（SAP2000 风格：在极值位置画标记 + 数值）
    function extremeMarker(ctx, x, y, label, color, small) {
      ctx.save();
      ctx.fillStyle = color; ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, y - 6); ctx.lineTo(x + 6, y); ctx.lineTo(x, y + 6); ctx.lineTo(x - 6, y);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.font = "600 " + small + "px Segoe UI, Microsoft YaHei";
      var w = ctx.measureText(label).width, cw = _H.T.cw || 800, ch = _H.T.ch || 600;
      var bx = _H.clamp(x + 9, 4, cw - w - 12), by = y - small - 6;
      if (by < small + 2) { by = y + small + 8; }
      ctx.fillStyle = _H.TH().stationBg;
      ctx.fillRect(bx, by - small - 2, w + 10, small + 6);
      ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.strokeRect(bx, by - small - 2, w + 10, small + 6);
      ctx.fillStyle = color; ctx.textAlign = "left";
      ctx.fillText(label, bx + 5, by + 1);
      ctx.restore();
      void ch;
    }

    function drawCloudExtremes(ctx, small, view) {
      if (view === "disp") {
        var i, best = -1, bm = -Infinity, worst = -1, wm = Infinity;
        for (i = 0; i < _H.ana.all.length; i++) {
          var dv = _H.DCV[i];
          if (dv > bm) { bm = dv; best = i; }
          if (dv < wm) { wm = dv; worst = i; }
        }
        var dlab = _H.DISP_NAMES[_H.D.dispVar] || "位移";
        if (_H.D.dispVar === "mag") {
          if (best >= 0 && bm > 0) {
            extremeMarker(ctx, _H.gSX[best], _H.gSY[best], "位移max " + bm.toFixed(2) + " mm", "#ff5252", small);
          }
        } else {
          if (best >= 0) { extremeMarker(ctx, _H.gSX[best], _H.gSY[best], dlab + " max " + bm.toFixed(2) + " mm", "#ff5252", small); }
          if (worst >= 0 && worst !== best) { extremeMarker(ctx, _H.gSX[worst], _H.gSY[worst], dlab + " min " + wm.toFixed(2) + " mm", "#3aa0ff", small); }
        }
      } else if (view === "force" && _H.D.showAreaCloud && _H.ana.areaElems && _H.ana.areaElems.length) {
        var cv = _H.D.cloudVar, mn = Infinity, mx = -Infinity, imin = null, imax = null;
        _H.ana.areaElems.forEach(function (ae) {
          if (!ae.s) { return; }
          var v = _H.areaStressPick(ae.s, cv);
          if (!isFinite(v)) { return; }
          if (v < mn) { mn = v; imin = ae; }
          if (v > mx) { mx = v; imax = ae; }
        });
        function centroid(ae) {
          var x = 0, y = 0, k;
          for (k = 0; k < ae.g.length; k++) { x += _H.gSX[ae.g[k]]; y += _H.gSY[ae.g[k]]; }
          return [x / ae.g.length, y / ae.g.length];
        }
        var isNx = (cv === "nx");
        function valTxt(v) { return isNx ? (_H.roundN(_H.lO(v), 3) + " " + _H.lineU()) : (_H.fmtSci(_H.sO(v)) + " " + _H.stressU()); }
        var nm = (_H.SB_NAMES[cv] || cv);
        if (imax) { var p1 = centroid(imax); extremeMarker(ctx, p1[0], p1[1], nm + " max " + valTxt(mx), "#ff5252", small); }
        if (imin && imin !== imax) { var p2 = centroid(imin); extremeMarker(ctx, p2[0], p2[1], nm + " min " + valTxt(mn), "#3aa0ff", small); }
      }
    }

    function fmtDim(v) { return _H.roundN(_H.lenO(v), 3).toString(); }
    function secShort(sec) {
      if (!sec) { return ""; }
      if (sec.type === "rect") { return "矩" + fmtDim(sec.b) + "x" + fmtDim(sec.h); }
      if (sec.type === "circle") { return "圆φ" + fmtDim(sec.d); }
      if (sec.type === "box") { return "□" + fmtDim(sec.h) + "x" + fmtDim(sec.b) + "x" + fmtDim(sec.tw || sec.t || 0.01); }
      if (sec.type === "pipe") { return "Ø" + fmtDim(sec.d) + "x" + fmtDim(sec.t || 0.008); }
      return "工" + fmtDim(sec.h) + "x" + fmtDim(sec.b);
    }
    function drawMatSec(ctx, small) {
      if (!_H.isModelAnnotScene()) { return; }
      var fs2 = _H.clamp(small * _H.D.loadScale, 7, 40);
      ctx.save();
      ctx.font = "600 " + fs2 + "px Segoe UI, Microsoft YaHei";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      outlineForText(ctx);
      ctx.fillStyle = _H.D.light ? "#1f3a6b" : "#ffffff";
      _H.model.members.forEach(function (m) {
        if (m.L == null) { return; }
        var parts = [];
        var mat = _H.memMat[m.id], sec = _H.memSec[m.id];
        if (_H.isMatDisplayOn() && mat) {
          parts.push(_H.MATERIALS[mat.label] ? _H.MATERIALS[mat.label].short : (mat.label || "自定义"));
          if (_H.isConcLabel(mat.label)) {
            var rb0 = _H.memRebar[m.id];
            parts.push(rb0 && rb0.grade ? rb0.grade : "HRB400");
          }
        }
        if (sec && _H.isSecTypeOn(_H.secKindOfMember(m))) { parts.push(secShort(sec)); }
        if (!parts.length) { return; }
        var mid = memScreenPoint(m, m.L / 2), nd = memDirNormal(m), off = fs2 * 1.3;
        var _mt = parts.join(" ");
        ctx.strokeText(_mt, mid[0] + nd.x * off, mid[1] + nd.y * off);
        ctx.fillText(_mt, mid[0] + nd.x * off, mid[1] + nd.y * off);
      });
      ctx.restore();
      ctx.textBaseline = "alphabetic";
    }

    function memberSeries(mid) {
      var els = _H.ana && _H.ana.byMember ? _H.ana.byMember[mid] : null;
      if (!els || !els.length) { return null; }
      var L = els[0].member.L, pts = [], lastX = -1e9;
      els.forEach(function (el) {
        el.forces.forEach(function (p) {
          var x = el.xa + p.t;
          if (x - lastX < 1e-6) { return; }
          lastX = x; pts.push({ x: x, N: el.axial, V: p.S, M: p.M, Vy: p.S, Vz: p.Vz != null ? p.Vz : 0, My: p.My != null ? p.My : p.M, Mz: p.Mz != null ? p.Mz : p.M, T: p.T || 0, M2: (p.M2 != null ? p.M2 : (p.My != null ? p.My : p.M)), M3: (p.M3 != null ? p.M3 : (p.Mz != null ? p.Mz : p.M)) });
        });
      });
      var loads = _H.memLoads[mid] || [], loadPts = [], nn = 60;
      for (var i = 0; i <= nn; i++) {
        var x = L * i / nn, q = 0;
        loads.forEach(function (ld) { if (ld.type !== "point") { q += memberLoadValue(ld, x); } });
        loadPts.push({ x: x, q: q });
      }
      // 两端节点荷载（用于荷载小图显示）
      var mem = els[0].member, endLoads = [];
      var mux = mem.ux, muy = (mem.uz != null ? mem.uz : mem.uy);
      if (mux == null) { mux = 1; muy = 0; }
      [[mem.a, 0], [mem.b, L]].forEach(function (e) {
        var nl = _H.nodeLoads[e[0]]; if (!nl) { return; }
        var fx = nl.fx || 0, fy = ((nl.fz != null ? nl.fz : nl.fy) || 0), mz = ((nl.my != null ? nl.my : nl.mz) || 0);
        if (Math.abs(fx) < 1e-9 && Math.abs(fy) < 1e-9 && Math.abs(mz) < 1e-9 && Math.abs(nl.fz || 0) < 1e-9 && Math.abs(nl.mx || 0) < 1e-9 && Math.abs(nl.my || 0) < 1e-9) { return; }
              var trans = fx * (-muy) + fy * mux;   // local +z
        endLoads.push({ x: e[1], fx: fx, fy: fy, mz: mz, val: trans });
      });
      return { L: L, pts: pts, loadPts: loadPts, loads: loads, member: mem, endLoads: endLoads };
    }

    function drawForceCharts() {
      var cv = $("fchart"); if (!cv || !cv.getContext) { return; }
      var ctx = cv.getContext("2d");
      var is3Dch = (_H.D.dim || "2d") === "3d";
      var nChart = is3Dch ? 5 : 4;
      var W = Math.max(120, cv.clientWidth || 240), H = is3Dch ? 376 : 304;
      var dpr = window.devicePixelRatio || 1;
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
        cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.height = H + "px";
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = _H.TH().chartBg; ctx.fillRect(0, 0, W, H);
      var ids = Object.keys(_H.selMembers);
      if (!ids.length) {
        ctx.fillStyle = _H.TH().textDim; ctx.font = "11px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
        ctx.fillText("请选择一根杆件", W / 2, H / 2);
        return;
      }
      var mid = +ids[0], ser = memberSeries(mid);
      if (!ser) { return; }
      var L = ser.L, stationX = _H.clamp(_H.D.station, 0, 1) * L, st = sampleMember(mid, stationX);
      var loadVal = 0;
      (ser.loads || []).forEach(function (ld) { if (ld.type !== "point") { loadVal += memberLoadValue(ld, stationX); } });
      var gap = 6, chH = (H - gap * (nChart + 1)) / nChart, ypos = gap;

      function mini(y0, title, series, Yv, value, color, isLoad, dispFactor, flip) {
        var x0 = 0, w = W, h = chH;
        var padL = 6, padR = 8, padT = 15, padB = 6;
        var ax0 = x0 + padL, ax1 = x0 + w - padR, ay0 = y0 + padT, ay1 = y0 + h - padB;
        ctx.fillStyle = _H.TH().chartPanel; ctx.fillRect(x0 + 1, y0, w - 2, h - 2);
        ctx.strokeStyle = _H.TH().chartBorder; ctx.lineWidth = 1; ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
        ctx.fillStyle = _H.TH().textMid; ctx.font = "600 10px Segoe UI, Microsoft YaHei"; ctx.textAlign = "left";
        ctx.fillText(title, x0 + 6, y0 + 11);

        var maxAbs = 0;
        series.forEach(function (s) { maxAbs = Math.max(maxAbs, Math.abs(Yv(s))); });
        if (isLoad) {
          (ser.loads || []).forEach(function (ld) { if (ld.type === "point") { maxAbs = Math.max(maxAbs, Math.abs(ld.P)); } });
          (ser.endLoads || []).forEach(function (nl) { maxAbs = Math.max(maxAbs, Math.abs(nl.val)); });
        }
        var zeroY = (ay0 + ay1) / 2;
        var span = ay1 - zeroY;
        var unitY = maxAbs > 0 ? span / maxAbs : 0;

        ctx.strokeStyle = _H.TH().chartGrid; ctx.beginPath(); ctx.moveTo(ax0, zeroY); ctx.lineTo(ax1, zeroY); ctx.stroke();
        function sxOf(x) { return ax0 + (ax1 - ax0) * (x / L); }
        function syOf(v) { return zeroY - (flip ? -v : v) * unitY; }

        ctx.beginPath(); ctx.moveTo(sxOf(series[0].x), zeroY);
        series.forEach(function (s) { ctx.lineTo(sxOf(s.x), syOf(Yv(s))); });
        ctx.lineTo(sxOf(series[series.length - 1].x), zeroY); ctx.closePath();
        ctx.save(); ctx.globalAlpha = 0.2; ctx.fillStyle = color; ctx.fill(); ctx.restore();

        ctx.beginPath();
        series.forEach(function (s, i) { var X = sxOf(s.x), Y = syOf(Yv(s)); if (i) { ctx.lineTo(X, Y); } else { ctx.moveTo(X, Y); } });
        ctx.strokeStyle = color; ctx.lineWidth = 1.4; ctx.stroke();

        if (isLoad) {
          // 杆间集中荷载
          (ser.loads || []).forEach(function (ld) {
            if (ld.type !== "point") { return; }
            var X = sxOf(_H.clamp(ld.a, 0, L)), Y = syOf(ld.P);
            ctx.strokeStyle = "#ffd166"; ctx.beginPath(); ctx.moveTo(X, zeroY); ctx.lineTo(X, Y); ctx.stroke();
            ctx.fillStyle = "#ffd166"; ctx.beginPath(); ctx.arc(X, Y, 2.4, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = "#ffd166"; ctx.font = "600 9px Segoe UI, Microsoft YaHei"; ctx.textAlign = "center";
            ctx.fillText(_H.roundN(_H.fO(ld.P), 2) + "", X, Y - 4);
          });
          // 两端节点荷载（Fx / Fy / M）
          (ser.endLoads || []).forEach(function (nl) {
            var X = sxOf(nl.x), Y = syOf(nl.val);
            ctx.strokeStyle = "#ff9f43"; ctx.lineWidth = 1.4;
            ctx.beginPath(); ctx.moveTo(X, zeroY); ctx.lineTo(X, Y); ctx.stroke();
            ctx.fillStyle = "#ff9f43"; ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X - 3, Y + (nl.val >= 0 ? 6 : -6)); ctx.lineTo(X + 3, Y + (nl.val >= 0 ? 6 : -6)); ctx.closePath(); ctx.fill();
            var parts = [];
            if (Math.abs(nl.fx) > 1e-9) { parts.push("Fx=" + _H.roundN(_H.fO(nl.fx), 2)); }
            if (Math.abs(nl.fy) > 1e-9) { parts.push("Fz=" + _H.roundN(_H.fO(nl.fy), 2)); }
            if (Math.abs(nl.mz) > 1e-9) { parts.push("My=" + _H.roundN(_H.momO(nl.mz), 2)); }
            if (parts.length) {
              var left = nl.x <= L / 2;
              ctx.fillStyle = "#ff9f43"; ctx.font = "600 9px Segoe UI, Microsoft YaHei";
              ctx.textAlign = left ? "left" : "right";
              ctx.fillText("节点 " + parts.join(" "), left ? ax0 + 1 : ax1 - 1, ay0 + 9);
            }
          });
        }

        var LX = sxOf(_H.clamp(stationX, 0, L));
        var stationCol = _H.D.light ? "#c78a00" : "#f5d08a";
        ctx.strokeStyle = stationCol; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(LX, ay0); ctx.lineTo(LX, ay1); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = stationCol; ctx.beginPath(); ctx.arc(LX, syOf(value), 3, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = color; ctx.font = "600 10px Segoe UI, Microsoft YaHei"; ctx.textAlign = "right";
        ctx.fillText((value * (dispFactor || 1)).toFixed(2), ax1, y0 + 11);
        ctx.textAlign = "left";
      }

      mini(ypos, "荷载 (" + _H.lineU() + ")", ser.loadPts, function (p) { return p.q; }, loadVal, "#7bf7c9", true, _H.FU() / _H.LU()); ypos += chH + gap;
      mini(ypos, "轴力 N (" + _H.forceU() + ")", ser.pts, function (p) { return p.N; }, st.N, "#63e06a", false, _H.FU()); ypos += chH + gap;
      mini(ypos, "剪力 V (" + _H.forceU() + ")", ser.pts, function (p) { return p.V; }, st.V, "#4fd1ff", false, _H.FU()); ypos += chH + gap;
      if (is3Dch) {
        mini(ypos, "弯矩 M3 (" + _H.momU() + ")", ser.pts, function (p) { return (p.M3 != null ? p.M3 : p.M); }, (st.M3 != null ? st.M3 : st.M), "#ff8080", false, _H.FU(), true); ypos += chH + gap;
        mini(ypos, "弯矩 M2 (" + _H.momU() + ")", ser.pts, function (p) { return (p.M2 != null ? p.M2 : 0); }, (st.M2 != null ? st.M2 : 0), "#ffa040", false, _H.FU(), true);
      } else {
        mini(ypos, "弯矩 M (" + _H.momU() + ")", ser.pts, function (p) { return p.M; }, st.M, "#ff8080", false, _H.FU(), true);
      }
    }


    return {
      cutDefPt: cutDefPt,
      cutProbeScreen: cutProbeScreen,
      draw: draw,
      drawForceCharts: drawForceCharts,
      drawOneView: drawOneView,
      effMag: effMag,
      fmtAnimSpeed: fmtAnimSpeed,
      fromX: fromX,
      fromZ: fromZ,
      jet: jet,
      memDirNormal: memDirNormal,
      memScreenPoint: memScreenPoint,
      outlineForText: outlineForText,
      planeAll: planeAll,
      pointInPoly: pointInPoly,
      rgb: rgb,
      sampleMember: sampleMember,
      secShort: secShort,
      shellCutAt: shellCutAt,
      shellCutName: shellCutName,
      tag: tag,
      toX: toX,
      toZ: toZ,
      toggleAnim: toggleAnim,
      undeformPt: undeformPt
    };
  }

  global.FrameRender3D = { init: init };
})(typeof window !== 'undefined' ? window : globalThis);
