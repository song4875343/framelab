/* FrameLab 全楼平面配筋简图统一渲染与矢量 SVG 导出引擎（纯前端、零依赖）
 * ==========================================================================
 * 统一服务双模式：
 *   1. YJK 平面组装模式（yjk_ui.js）：按自然层（1F/2F/..）或标准层包络映射 compileMap -> designRes
 *   2. 自由 3D 模型模式（index.html plan 切片）：按 model.storyMeta 或 Z 标高聚类提取本层全部
 *      梁 / 连梁 / 柱(顶在 z_k) / 剪力墙(顶在 z_k) / 楼板 / 梁柱节点核心区 / 钢构件
 *
 * 对外接口（window.FrameRebarPlan）：
 *   listModelStories(model)
 *   buildFloorRebarSceneFromModel(model, designRes, zElev, opts)
 *   buildFloorRebarSceneFromYJK(proj, compileMap, model, designRes, target, opts)
 *   drawFloorRebarPlan(ctx, scene, tf, opts)
 *   hitTestRebarPlan(scene, tf, px, py)
 *   etaColor(eta, ok, light)
 *   exportFloorRebarSVG(scene, opts)
 *   exportAllFloorsRebarHTML(scenes, opts)
 */
(function (global) {
  "use strict";

  var VERSION = "1.0.0";

  function num(v, d) { var x = Number(v); return isFinite(x) ? x : (d || 0); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d != null ? d : 1) : "—"; }
  function escXml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function nodeZ(n) { return (n && isFinite(n.z)) ? n.z : ((n && isFinite(n.y)) ? n.y : 0); }
  function nodeY(n) { return (n && isFinite(n.z)) ? (n.y || 0) : 0; }

  /* ---------------- 1. 应力比与超筋热力色板 ---------------- */

  function etaColor(eta, ok, light) {
    if (ok === false || eta > 1.0 + 1e-4) { return "#ef4444"; }
    if (eta >= 0.85) { return light ? "#d97706" : "#fbbf24"; }
    if (eta >= 0.70) { return light ? "#2563eb" : "#60a5fa"; }
    return light ? "#15803d" : "#4ade80";
  }

  /* ---------------- 2. 楼层列表提取（兼容 YJK storyMeta 与自由 3D 聚类） ---------------- */

  function listModelStories(model) {
    if (!model) { return []; }
    if (model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length) {
      return model.storyMeta.stories.map(function (st) {
        return {
          storyNo: st.storyNo,
          storyId: st.id || ("ST" + st.storyNo),
          name: st.name || (st.storyNo + "F"),
          baseElev: num(st.baseElev, 0),
          topElev: num(st.topElev, 3.6),
          stdFloorId: st.stdFloorId || null,
          isBasement: !!st.isBasement
        };
      });
    }
    var nodes = model.nodes || [];
    if (!nodes.length) { return []; }
    var zs = nodes.map(nodeZ).sort(function (a, b) { return a - b; });
    var levels = [];
    zs.forEach(function (z) {
      if (!levels.length || z - levels[levels.length - 1] > 0.08) { levels.push(z); }
    });
    if (levels.length < 2) {
      return [{
        storyNo: 1, storyId: "L1", name: "平面 Z=" + fx(levels[0] || 0, 2) + "m",
        baseElev: (levels[0] || 0) - 3.6, topElev: levels[0] || 0, stdFloorId: null, isBasement: false
      }];
    }
    var out = [];
    for (var i = 1; i < levels.length; i++) {
      out.push({
        storyNo: i, storyId: "L" + i, name: i + "F",
        baseElev: levels[i - 1], topElev: levels[i], stdFloorId: null, isBasement: levels[i] <= 0.05
      });
    }
    return out;
  }

  /* ---------------- 3. 辅助：从旧/新 designRes 统一抽取 planInfo ---------------- */

  function planInfoOfMember(r) {
    if (!r) { return null; }
    if (r.planInfo) { return r.planInfo; }
    // 兜底兼容未附带 planInfo 的历史 designRes
    if (r.type === "steel") {
      var et = num(r.ratio, 0);
      return { kind: "steel", eta: et, label: "η=" + (r.yjkEta || fx(et, 2)), maxEta: et, failTags: r.ok ? [] : ["钢超限"] };
    }
    if (r.kind === "col" || r.kind === "brace") {
      var wz = r.worstZone || {};
      var muN = num(wz.muN, 0), muLim = num(wz.muNLim, 1), etaPmm = num(wz.etaPMM, 0);
      var cg = r.cage || {};
      return {
        kind: r.kind, muN: muN, muNLim: muLim, etaPmm: etaPmm,
        asTotCm2: +(((cg.asTotal || (r.asReal && r.asReal.area) || 0)) / 100).toFixed(1),
        asCornerCm2: +((((r.colBars && r.colBars.corner && r.colBars.corner.area) || 0)) / 100).toFixed(1),
        asSideCm2: +((cg.asSideX || 0) / 100).toFixed(1),
        cornerText: (r.colBars && r.colBars.corner && r.colBars.corner.text) || "",
        sideText: (r.colBars && r.colBars.side && r.colBars.side.text) || "",
        stirrupText: (r.stirrup && r.stirrup.text) || "",
        gText: r.yjkG || "",
        maxEta: Math.max(etaPmm, muLim > 1e-6 ? muN / muLim : 0),
        failTags: r.ok ? [] : ["柱超限"]
      };
    }
    var t3 = (r.top3 || [0, 0, 0]).map(function (v) { return +(v / 100).toFixed(1); });
    var b3 = (r.bot3 || [0, 0, 0]).map(function (v) { return +(v / 100).toFixed(1); });
    return {
      kind: r.isCouplingBeam ? "coupling" : "beam",
      isCoupling: !!r.isCouplingBeam,
      asTop3Cm2: t3, asBot3Cm2: b3,
      topBars3: (r.topBars3 || []).map(function (x) { return (x && (x.shortText || x.text)) || ""; }),
      botBars3: (r.botBars3 || []).map(function (x) { return (x && (x.shortText || x.text)) || ""; }),
      gText: r.yjkG || "",
      stirrupText: (r.stirrup && r.stirrup.text) || "",
      torsionCm2: (r.torsion && !r.torsion.isMinor) ? +(r.torsion.Astl / 100).toFixed(1) : 0,
      waistText: (r.torsion && !r.torsion.isMinor) ? (r.torsion.waistText || "") : "",
      couplingRatio: r.couplingInfo ? r.couplingInfo.vRatio : 0,
      couplingDiag: (r.couplingInfo && r.couplingInfo.needDiagRebar) ? r.couplingInfo.diagText : "",
      defl: r.defl || 0, deflAllow: r.deflAllow || 0,
      crack: r.crack || 0, crackAllow: r.crackAllow || 0,
      maxEta: r.ok ? 0.6 : 1.15, failTags: r.ok ? [] : ["梁超限"]
    };
  }

  function planInfoOfWall(w) {
    if (!w) { return null; }
    if (w.planInfo) { return w.planInfo; }
    return {
      muN: num(w.muN, 0), muNLim: num(w.muNLim, 0.6),
      edgeTag: w.isConstrainedEdge ? "YBZ" : "GBZ",
      edgeAsCm2: +(num(w.asEdgeReq, 0) / 100).toFixed(1),
      edgeBarText: (w.edgeText || "").replace(/^.*,\s*/, "") || "6Φ16",
      horizText: (w.horizSpec && w.horizSpec.text || "").replace(/^双排/, ""),
      vertText: (w.vertSpec && w.vertSpec.text || "").replace(/^双排/, ""),
      rhoShPct: +(num(w.rhoSh, 0.0025) * 100).toFixed(2),
      rhoSvPct: +(num(w.rhoSv, 0.0025) * 100).toFixed(2),
      maxEta: w.ok ? (w.muNLim > 1e-6 ? num(w.muN, 0) / w.muNLim : 0.5) : 1.15,
      failTags: w.ok ? [] : ["墙超限"]
    };
  }

  function planInfoOfSlab(s) {
    if (!s) { return null; }
    if (s.planInfo) { return s.planInfo; }
    return {
      asXcm2m: +(num(s.asX, 0) / 100).toFixed(1),
      asYcm2m: +(num(s.asY, 0) / 100).toFixed(1),
      specXText: (s.specX && s.specX.text) || "Φ8@150",
      specYText: (s.specY && s.specY.text) || "Φ8@150",
      punchRatio: num(s.punchRatio, 0),
      maxEta: s.ok ? Math.max(0.4, num(s.punchRatio, 0)) : 1.15,
      failTags: s.ok ? [] : ["板超限"]
    };
  }

  /* ---------------- 4. 四象限自动避让（柱配筋绝不压梁端） ---------------- */

  var QUADRANTS = [
    { id: "NE", dx: 1, dy: -1, ang: -Math.PI / 4, align: "left", base: "bottom" },    // 屏幕右上（世界 +X,+Y）
    { id: "NW", dx: -1, dy: -1, ang: -3 * Math.PI / 4, align: "right", base: "bottom" }, // 屏幕左上
    { id: "SE", dx: 1, dy: 1, ang: Math.PI / 4, align: "left", base: "top" },         // 屏幕右下
    { id: "SW", dx: -1, dy: 1, ang: 3 * Math.PI / 4, align: "right", base: "top" }    // 屏幕左下
  ];

  function angleDist(a, b) {
    var d = Math.abs(a - b) % (2 * Math.PI);
    return d > Math.PI ? (2 * Math.PI - d) : d;
  }

  function pickColumnQuadrant(col, incidentWorldAngles) {
    if (!incidentWorldAngles || !incidentWorldAngles.length) { return QUADRANTS[0]; }
    // 世界角度 -> 屏幕角度（屏幕 Y 向下，故 screenAng = -worldAng）
    var scrAngs = incidentWorldAngles.map(function (a) { return -a; });
    var best = QUADRANTS[0], bestScore = -1;
    QUADRANTS.forEach(function (q, idx) {
      var minClr = Math.PI;
      scrAngs.forEach(function (sa) {
        var d = angleDist(q.ang, sa);
        if (d < minClr) { minClr = d; }
      });
      // 略微优先 NE > NW > SE > SW（保持图纸一致性）
      var score = minClr - idx * 0.015;
      if (score > bestScore) { bestScore = score; best = q; }
    });
    return best;
  }

  function computeIncidentAngles(scene) {
    var map = {};
    function pushSeg(x1, y1, x2, y2) {
      var k1 = Math.round(x1 * 100) + "," + Math.round(y1 * 100);
      var k2 = Math.round(x2 * 100) + "," + Math.round(y2 * 100);
      var ang12 = Math.atan2(y2 - y1, x2 - x1);
      var ang21 = Math.atan2(y1 - y2, x1 - x2);
      (map[k1] = map[k1] || []).push(ang12);
      (map[k2] = map[k2] || []).push(ang21);
    }
    (scene.beams || []).forEach(function (b) { pushSeg(b.x1, b.y1, b.x2, b.y2); });
    (scene.walls || []).forEach(function (w) { pushSeg(w.x1, w.y1, w.x2, w.y2); });
    (scene.columns || []).forEach(function (c) {
      var k = Math.round(c.x * 100) + "," + Math.round(c.y * 100);
      c.quadrant = pickColumnQuadrant(c, map[k] || []);
    });
  }

  /* ---------------- 5. 适配器 A：从自由 3D 模型构造本层平面配筋场景 ---------------- */

  function buildFloorRebarSceneFromModel(model, designRes, zElev, opts) {
    opts = opts || {};
    var tol = opts.tol || 0.12;
    var nodes = (model && model.nodes) || [];
    var members = (model && model.members) || [];
    var areas = (model && model.areas) || [];
    var memSec = opts.memSec || {};
    var areaSec = opts.areaSec || {};
    var nMap = {};
    nodes.forEach(function (n) { nMap[n.id] = n; });

    var stories = listModelStories(model);
    var storyObj = null;
    for (var si = 0; si < stories.length; si++) {
      if (Math.abs(stories[si].topElev - zElev) <= tol) { storyObj = stories[si]; break; }
    }
    var storyName = opts.storyName || (storyObj ? storyObj.name : ("Z=" + fx(zElev, 2) + "m"));

    var beams = [], columns = [], walls = [], slabs = [], joints = [];
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    function touchXY(x, y) {
      if (x < minX) { minX = x; } if (x > maxX) { maxX = x; }
      if (y < minY) { minY = y; } if (y > maxY) { maxY = y; }
    }

    var dMem = (designRes && designRes.members) || {};
    var dArea = (designRes && designRes.areas) || {};
    var dJoints = (designRes && designRes.joints) || [];

    // 1) 杆件：区分水平梁（含连梁）与本层竖柱
    members.forEach(function (m) {
      if (m.isWallEmbed) { return; }
      var A = nMap[m.a], B = nMap[m.b];
      if (!A || !B) { return; }
      var zA = nodeZ(A), zB = nodeZ(B);
      var yA = nodeY(A), yB = nodeY(B);
      var r = dMem[m.id] || null;
      var pi = planInfoOfMember(r);
      var sec = (r && r.sec) || memSec[m.id] || { type: "rect", b: 0.3, h: 0.6 };

      var dz = Math.abs(zA - zB);
      var dxy = Math.hypot(B.x - A.x, yB - yA);

      if (dz <= tol && Math.abs(0.5 * (zA + zB) - zElev) <= tol && dxy > 0.05) {
        // 本层水平梁 / 连梁
        touchXY(A.x, yA); touchXY(B.x, yB);
        beams.push({
          memberId: m.id,
          label: (m.isCouplingBeam || (r && r.isCouplingBeam)) ? ("LL" + m.id) : ("M" + m.id),
          x1: A.x, y1: yA, x2: B.x, y2: yB, L: dxy,
          sec: sec, isCoupling: !!(m.isCouplingBeam || (r && r.isCouplingBeam)),
          releaseA: !!(m.releaseA || (m.releases && (m.releases.startM || m.releases.releaseA))),
          releaseB: !!(m.releaseB || (m.releases && (m.releases.endM || m.releases.releaseB))),
          r: r, pi: pi, ok: r ? !!r.ok : true,
          ctrlStory: storyName
        });
      } else if (dz > 0.25 && Math.abs(Math.max(zA, zB) - zElev) <= tol) {
        // 本层竖柱 / 斜撑（柱顶位于本层标高 zElev）
        var topN = zA >= zB ? A : B;
        var ty = nodeY(topN);
        touchXY(topN.x, ty);
        columns.push({
          memberId: m.id,
          label: "C" + m.id,
          x: topN.x, y: ty,
          sec: sec, r: r, pi: pi, ok: r ? !!r.ok : true,
          ctrlStory: storyName
        });
      }
    });

    // 2) 面单元：区分本层竖向剪力墙与本层水平楼板
    areas.forEach(function (a) {
      var pts = (a.nodes || []).map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var zs = pts.map(nodeZ);
      var zMin = Math.min.apply(null, zs), zMax = Math.max.apply(null, zs);
      var dz = zMax - zMin;
      var ar = dArea[a.id] || null;
      var aSec = areaSec[a.id] || {};

      if (dz <= tol && Math.abs(zMax - zElev) <= tol) {
        // 本层水平楼板
        var poly = pts.map(function (p) {
          var py = nodeY(p); touchXY(p.x, py);
          return { x: p.x, y: py };
        });
        var cx = 0, cy = 0;
        poly.forEach(function (p) { cx += p.x; cy += p.y; });
        cx /= poly.length; cy /= poly.length;
        slabs.push({
          areaId: a.id, label: "S" + a.id,
          pts: poly, cx: cx, cy: cy,
          t: (ar && ar.t) || aSec.t || 0.12,
          loadMode: "femShell",
          r: ar, pi: planInfoOfSlab(ar), ok: ar ? !!ar.ok : true,
          ctrlStory: storyName
        });
      } else if (dz > 0.25 && Math.abs(zMax - zElev) <= tol) {
        // 本层竖向剪力墙（投影至顶边线段）
        var topPts = pts.filter(function (p) { return Math.abs(nodeZ(p) - zMax) <= tol; });
        if (topPts.length < 2) { topPts = pts; }
        // 取水平投影距离最远的两点作为墙端
        var pA = topPts[0], pB = topPts[1], bestD = -1;
        for (var i = 0; i < topPts.length; i++) {
          for (var j = i + 1; j < topPts.length; j++) {
            var dd = Math.hypot(topPts[j].x - topPts[i].x, nodeY(topPts[j]) - nodeY(topPts[i]));
            if (dd > bestD) { bestD = dd; pA = topPts[i]; pB = topPts[j]; }
          }
        }
        if (bestD < 0.05) { return; }
        var y1 = nodeY(pA), y2 = nodeY(pB);
        touchXY(pA.x, y1); touchXY(pB.x, y2);
        walls.push({
          areaId: a.id, label: "W" + a.id,
          x1: pA.x, y1: y1, x2: pB.x, y2: y2, L: bestD,
          t: (ar && ar.t) || aSec.t || 0.25,
          r: ar, pi: planInfoOfWall(ar), ok: ar ? !!ar.ok : true,
          ctrlStory: storyName
        });
      }
    });

    // 3) 梁柱节点核心区（位于 zElev 的节点）
    dJoints.forEach(function (j) {
      var nd = nMap[j.nid];
      if (!nd || Math.abs(nodeZ(nd) - zElev) > tol) { return; }
      var jy = nodeY(nd);
      touchXY(nd.x, jy);
      joints.push({
        nid: j.nid, x: nd.x, y: jy,
        is4Side: !!j.is4Side, etaJ: j.etaJ, etaJb: j.etaJb,
        Vj: j.Vj, VjLim: j.VjLim, etaSec: j.etaSec,
        hoopText: j.hoopText || "", ok: (j.ok !== undefined ? !!j.ok : (j.secOk !== undefined ? !!j.secOk : true)),
        ctrlStory: storyName
      });
    });

    if (!isFinite(minX)) { minX = 0; maxX = 12; minY = 0; maxY = 12; }
    var unsafeCount = 0;
    beams.forEach(function (x) { if (!x.ok) { unsafeCount++; } });
    columns.forEach(function (x) { if (!x.ok) { unsafeCount++; } });
    walls.forEach(function (x) { if (!x.ok) { unsafeCount++; } });
    slabs.forEach(function (x) { if (!x.ok) { unsafeCount++; } });
    joints.forEach(function (x) { if (!x.ok) { unsafeCount++; } });

    var scene = {
      source: "model",
      storyNo: storyObj ? storyObj.storyNo : 1,
      storyId: storyObj ? storyObj.storyId : "L1",
      storyName: storyName,
      zElev: zElev,
      isEnvelope: false,
      gridLines: opts.gridLines || [],
      beams: beams, columns: columns, walls: walls, slabs: slabs, joints: joints,
      bounds: { minX: minX, maxX: maxX, minY: minY, maxY: maxY },
      stats: {
        beams: beams.length,
        coupling: beams.filter(function (b) { return b.isCoupling; }).length,
        columns: columns.length,
        walls: walls.length,
        slabs: slabs.length,
        joints: joints.length,
        unsafeCount: unsafeCount
      }
    };
    computeIncidentAngles(scene);
    return scene;
  }

  /* ---------------- 6. 适配器 B：从 YJK 工程构造自然层 / 标准层包络场景 ---------------- */

  function posKey2(x1, y1, x2, y2) {
    var a = Math.round(x1 * 100) + "," + Math.round(y1 * 100);
    var b = Math.round(x2 * 100) + "," + Math.round(y2 * 100);
    return a < b ? (a + "|" + b) : (b + "|" + a);
  }
  function ptKey1(x, y) { return Math.round(x * 100) + "," + Math.round(y * 100); }

  function mergeBeamEnv(dst, src) {
    if (!dst) { return Object.assign({}, src); }
    var dPi = dst.pi || {}, sPi = src.pi || {};
    var sWorse = (!src.ok && dst.ok) || ((sPi.maxEta || 0) > (dPi.maxEta || 0));
    var out = Object.assign({}, sWorse ? src : dst);
    out.ok = dst.ok && src.ok;
    if (dPi.asTop3Cm2 && sPi.asTop3Cm2) {
      var pi = Object.assign({}, out.pi || {});
      pi.asTop3Cm2 = [0, 1, 2].map(function (i) { return Math.max(dPi.asTop3Cm2[i] || 0, sPi.asTop3Cm2[i] || 0); });
      pi.asBot3Cm2 = [0, 1, 2].map(function (i) { return Math.max(dPi.asBot3Cm2[i] || 0, sPi.asBot3Cm2[i] || 0); });
      pi.torsionCm2 = Math.max(dPi.torsionCm2 || 0, sPi.torsionCm2 || 0);
      pi.couplingRatio = Math.max(dPi.couplingRatio || 0, sPi.couplingRatio || 0);
      pi.maxEta = Math.max(dPi.maxEta || 0, sPi.maxEta || 0);
      var fSet = {};
      (dPi.failTags || []).concat(sPi.failTags || []).forEach(function (t) { fSet[t] = true; });
      pi.failTags = Object.keys(fSet);
      out.pi = pi;
    }
    return out;
  }

  function mergeColEnv(dst, src) {
    if (!dst) { return Object.assign({}, src); }
    var dPi = dst.pi || {}, sPi = src.pi || {};
    var dScore = (dPi.asTotCm2 || 0) * 10 + (dPi.muN || 0) * 100 + (dPi.maxEta || 0);
    var sScore = (sPi.asTotCm2 || 0) * 10 + (sPi.muN || 0) * 100 + (sPi.maxEta || 0);
    var sWorse = (!src.ok && dst.ok) || (src.ok === dst.ok && sScore > dScore);
    var out = Object.assign({}, sWorse ? src : dst);
    out.ok = dst.ok && src.ok;
    var pi = Object.assign({}, out.pi || {});
    pi.muN = Math.max(dPi.muN || 0, sPi.muN || 0);
    pi.muNLim = Math.min(dPi.muNLim || 1, sPi.muNLim || 1);
    pi.etaPmm = Math.max(dPi.etaPmm || 0, sPi.etaPmm || 0);
    pi.asTotCm2 = Math.max(dPi.asTotCm2 || 0, sPi.asTotCm2 || 0);
    pi.asCornerCm2 = Math.max(dPi.asCornerCm2 || 0, sPi.asCornerCm2 || 0);
    pi.asSideCm2 = Math.max(dPi.asSideCm2 || 0, sPi.asSideCm2 || 0);
    pi.maxEta = Math.max(dPi.maxEta || 0, sPi.maxEta || 0);
    var fSet = {};
    (dPi.failTags || []).concat(sPi.failTags || []).forEach(function (t) { fSet[t] = true; });
    pi.failTags = Object.keys(fSet);
    out.pi = pi;
    return out;
  }

  function mergeWallEnv(dst, src) {
    if (!dst) { return Object.assign({}, src); }
    var dPi = dst.pi || {}, sPi = src.pi || {};
    var dScore = (dPi.edgeAsCm2 || 0) * 5 + (dPi.muN || 0) * 100 + (dPi.maxEta || 0);
    var sScore = (sPi.edgeAsCm2 || 0) * 5 + (sPi.muN || 0) * 100 + (sPi.maxEta || 0);
    var sWorse = (!src.ok && dst.ok) || (src.ok === dst.ok && sScore > dScore);
    var out = Object.assign({}, sWorse ? src : dst);
    out.ok = dst.ok && src.ok;
    var pi = Object.assign({}, out.pi || {});
    pi.muN = Math.max(dPi.muN || 0, sPi.muN || 0);
    pi.edgeAsCm2 = Math.max(dPi.edgeAsCm2 || 0, sPi.edgeAsCm2 || 0);
    if (dPi.edgeTag === "YBZ" || sPi.edgeTag === "YBZ") { pi.edgeTag = "YBZ"; }
    pi.rhoShPct = Math.max(dPi.rhoShPct || 0, sPi.rhoShPct || 0);
    pi.rhoSvPct = Math.max(dPi.rhoSvPct || 0, sPi.rhoSvPct || 0);
    pi.maxEta = Math.max(dPi.maxEta || 0, sPi.maxEta || 0);
    var fSet = {};
    (dPi.failTags || []).concat(sPi.failTags || []).forEach(function (t) { fSet[t] = true; });
    pi.failTags = Object.keys(fSet);
    out.pi = pi;
    return out;
  }

  function mergeSimpleEnv(dst, src) {
    if (!dst) { return Object.assign({}, src); }
    var dEta = (dst.pi && dst.pi.maxEta) || dst.etaSec || 0;
    var sEta = (src.pi && src.pi.maxEta) || src.etaSec || 0;
    var sWorse = (!src.ok && dst.ok) || (sEta > dEta);
    var out = Object.assign({}, sWorse ? src : dst);
    out.ok = dst.ok && src.ok;
    return out;
  }

  function appendClassicYjkSlabs(scene, sf) {
    if (!sf || !Array.isArray(sf.slabs)) { return; }
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    // 已有 femShell 板的中心集合，避免重复绘制
    var existSet = {};
    (scene.slabs || []).forEach(function (sl) { existSet[ptKey1(sl.cx, sl.cy)] = true; });
    sf.slabs.forEach(function (sl) {
      var pts = (sl.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var cx = 0, cy = 0;
      pts.forEach(function (p) { cx += p.x; cy += p.y; });
      cx /= pts.length; cy /= pts.length;
      if (existSet[ptKey1(cx, cy)]) { return; }
      scene.slabs.push({
        areaId: null, yjkSlabId: sl.id, label: sl.id,
        pts: pts.map(function (p) { return { x: p.x, y: p.y }; }),
        cx: cx, cy: cy, t: num(sl.t, 0.12),
        loadMode: sl.loadMode || "twoWay",
        loads: sl.loads || { D: -5, L: -2 },
        r: null, pi: null, ok: true,
        ctrlStory: scene.storyName
      });
    });
    scene.stats.slabs = scene.slabs.length;
  }

  function buildFloorRebarSceneFromYJK(proj, compileMap, model, designRes, target, opts) {
    opts = opts || {};
    var gridLines = (global.FrameYJK && proj) ? global.FrameYJK.gridLinesOf(proj) : [];
    var stories = listModelStories(model);
    if (!stories.length) {
      return buildFloorRebarSceneFromModel(model, designRes, 3.6, Object.assign({}, opts, { gridLines: gridLines }));
    }

    target = target || { kind: "story", storyId: stories[0].storyId };

    if (target.kind === "envelope") {
      var sfId = target.stdFloorId;
      var matched = stories.filter(function (s) { return !sfId || s.stdFloorId === sfId; });
      if (!matched.length) { matched = [stories[0]]; }
      var bMap = {}, cMap = {}, wMap = {}, sMap = {}, jMap = {};
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      matched.forEach(function (st) {
        var sub = buildFloorRebarSceneFromModel(model, designRes, st.topElev, Object.assign({}, opts, {
          storyName: st.name, gridLines: gridLines
        }));
        if (sub.bounds.minX < minX) { minX = sub.bounds.minX; }
        if (sub.bounds.maxX > maxX) { maxX = sub.bounds.maxX; }
        if (sub.bounds.minY < minY) { minY = sub.bounds.minY; }
        if (sub.bounds.maxY > maxY) { maxY = sub.bounds.maxY; }
        sub.beams.forEach(function (b) {
          var k = posKey2(b.x1, b.y1, b.x2, b.y2) + (b.isCoupling ? "#LL" : "");
          bMap[k] = mergeBeamEnv(bMap[k], b);
        });
        sub.columns.forEach(function (c) { var k = ptKey1(c.x, c.y); cMap[k] = mergeColEnv(cMap[k], c); });
        sub.walls.forEach(function (w) { var k = posKey2(w.x1, w.y1, w.x2, w.y2); wMap[k] = mergeWallEnv(wMap[k], w); });
        sub.slabs.forEach(function (s) { var k = ptKey1(s.cx, s.cy); sMap[k] = mergeSimpleEnv(sMap[k], s); });
        sub.joints.forEach(function (j) { var k = ptKey1(j.x, j.y); jMap[k] = mergeSimpleEnv(jMap[k], j); });
      });
      var sfObj = (proj && proj.stdFloors || []).filter(function (f) { return f.id === sfId; })[0] || (proj && proj.stdFloors && proj.stdFloors[0]);
      var beams = Object.keys(bMap).map(function (k) { return bMap[k]; });
      var columns = Object.keys(cMap).map(function (k) { return cMap[k]; });
      var walls = Object.keys(wMap).map(function (k) { return wMap[k]; });
      var slabs = Object.keys(sMap).map(function (k) { return sMap[k]; });
      var joints = Object.keys(jMap).map(function (k) { return jMap[k]; });
      var unsafe = 0;
      beams.concat(columns, walls, slabs, joints).forEach(function (x) { if (!x.ok) { unsafe++; } });
      var envScene = {
        source: "yjk",
        storyNo: 0, storyId: "ENV:" + (sfId || "ALL"),
        storyName: (sfObj ? sfObj.name : "标准层") + "（" + matched.map(function (s) { return s.name; }).join("/") + " 包络）",
        zElev: matched[0].topElev,
        isEnvelope: true,
        gridLines: gridLines,
        beams: beams, columns: columns, walls: walls, slabs: slabs, joints: joints,
        bounds: isFinite(minX) ? { minX: minX, maxX: maxX, minY: minY, maxY: maxY } : { minX: 0, maxX: 12, minY: 0, maxY: 12 },
        stats: {
          beams: beams.length, coupling: beams.filter(function (b) { return b.isCoupling; }).length,
          columns: columns.length, walls: walls.length, slabs: slabs.length, joints: joints.length, unsafeCount: unsafe
        }
      };
      appendClassicYjkSlabs(envScene, sfObj);
      computeIncidentAngles(envScene);
      return envScene;
    }

    // 指定自然层
    var stMatch = stories.filter(function (s) {
      return (target.storyId && s.storyId === target.storyId) || (target.storyNo != null && s.storyNo === target.storyNo);
    })[0] || stories[0];
    var sc = buildFloorRebarSceneFromModel(model, designRes, stMatch.topElev, Object.assign({}, opts, {
      storyName: stMatch.name + "（标高 " + fx(stMatch.topElev, 2) + "m）",
      gridLines: gridLines
    }));
    sc.source = "yjk";
    sc.storyId = stMatch.storyId;
    sc.storyNo = stMatch.storyNo;
    var sfForSt = (proj && proj.stdFloors || []).filter(function (f) { return f.id === stMatch.stdFloorId; })[0];
    appendClassicYjkSlabs(sc, sfForSt);
    return sc;
  }

  /* ---------------- 7. 文本格式化（覆盖 rebar / real / crack / info 四模式） ---------------- */

  function formatBeamTexts(b, mode, isEnv) {
    var pi = b.pi, r = b.r;
    var suf = (isEnv && b.ctrlStory) ? ("@" + b.ctrlStory) : "";
    if (!r || !pi) { return { top: [b.label + "（未设计）"], bot: [], outer: "" }; }
    if (pi.kind === "steel") {
      return { top: [pi.label + suf], bot: [], outer: "" };
    }
    if (mode === "info") {
      var tag = b.ok ? ("✔ η=" + fx(pi.maxEta, 2)) : ("✘ " + ((pi.failTags && pi.failTags.length) ? pi.failTags.join("/") : "超限"));
      return { top: [(pi.isCoupling ? "LL " : "") + tag + suf], bot: [], outer: "" };
    }
    if (mode === "crack") {
      return {
        top: ["f=" + fx(pi.defl, 1) + "/" + fx(pi.deflAllow, 1) + " w=" + fx(pi.crack, 2)],
        bot: [], outer: ""
      };
    }
    if (mode === "real") {
      var tb = pi.topBars3 || [], bb = pi.botBars3 || [];
      var topArr = tb.length === 3 ? tb : [(r.asRealTop && r.asRealTop.text) || "—"];
      var sameBot = bb.length === 3 && bb[0] === bb[1] && bb[1] === bb[2];
      var botArr = (sameBot || bb.length < 3) ? [(r.asRealBot && (r.asRealBot.shortText || r.asRealBot.text)) || "—"] : bb;
      var outParts = [];
      if (pi.isCoupling) { outParts.push("LL"); }
      if (pi.stirrupText) { outParts.push(pi.stirrupText); }
      if (pi.waistText) { outParts.push(pi.waistText); }
      if (pi.couplingDiag) { outParts.push(pi.couplingDiag); }
      return { top: topArr, bot: botArr, outer: outParts.join(" ") + suf };
    }
    // 默认 rebar（计算配筋简图 cm²）
    var t3 = pi.asTop3Cm2 || [0, 0, 0], b3 = pi.asBot3Cm2 || [0, 0, 0];
    var topVals = t3.map(function (v) { return fx(v, 1); });
    var sameB = Math.abs(b3[0] - b3[1]) < 0.15 && Math.abs(b3[1] - b3[2]) < 0.15;
    var botVals = sameB ? [fx(b3[1], 1)] : b3.map(function (v) { return fx(v, 1); });
    var oParts = [];
    if (pi.isCoupling) { oParts.push("LL v=" + fx(pi.couplingRatio, 2)); }
    if (pi.gText) { oParts.push(pi.gText); }
    if (pi.torsionCm2 > 0) { oParts.push("N" + fx(pi.torsionCm2, 1)); }
    if (pi.couplingDiag) { oParts.push("斜筋"); }
    return { top: topVals, bot: botVals, outer: oParts.join(" ") + suf };
  }

  function formatColumnLines(c, mode, isEnv) {
    var pi = c.pi, r = c.r;
    var suf = (isEnv && c.ctrlStory) ? ("@" + c.ctrlStory) : "";
    if (!r || !pi) { return [c.label + "（未设计）"]; }
    if (pi.kind === "steel") { return [pi.label + suf]; }
    if (mode === "info") {
      if (!c.ok) { return ["✘ " + ((pi.failTags && pi.failTags.length) ? pi.failTags.join("/") : "超限") + suf, "Uc=" + fx(pi.muN, 2) + " η=" + fx(pi.etaPmm, 2)]; }
      return ["Uc=" + fx(pi.muN, 2) + " η=" + fx(pi.etaPmm, 2) + suf];
    }
    if (mode === "crack") { return ["Uc=" + fx(pi.muN, 2) + "/" + fx(pi.muNLim, 2)]; }
    if (mode === "real") {
      return [
        "角" + (pi.cornerText || "—") + " 边" + (pi.sideText || "—") + suf,
        (pi.stirrupText || "") + " Uc=" + fx(pi.muN, 2)
      ];
    }
    // rebar (cm²)：保持紧凑双行，避免遮挡相邻梁端支座上铁标注
    var line1 = "Uc=" + fx(pi.muN, 2) + " As=" + fx(pi.asTotCm2, 1) + suf;
    var line2 = pi.gText ? pi.gText : ("角" + fx(pi.asCornerCm2, 1) + "/边" + fx(pi.asSideCm2, 1));
    return [line1, line2];
  }

  function formatWallTexts(w, mode) {
    var pi = w.pi;
    if (!pi) { return { mid: "墙 t=" + Math.round(w.t * 1000), edge: "" }; }
    if (mode === "info") {
      return {
        mid: w.ok ? ("墙 Uc=" + fx(pi.muN, 2) + " " + pi.edgeTag) : ("✘ " + (pi.failTags.join("/") || "墙超限")),
        edge: pi.edgeTag
      };
    }
    if (mode === "real") {
      return {
        mid: "H:" + pi.horizText + " V:" + pi.vertText,
        edge: pi.edgeTag + " " + pi.edgeBarText
      };
    }
    return {
      mid: "Q " + fx(pi.rhoShPct, 2) + "%/" + fx(pi.rhoSvPct, 2) + "% Uc=" + fx(pi.muN, 2),
      edge: pi.edgeTag + " Az=" + fx(pi.edgeAsCm2, 1)
    };
  }

  function formatSlabLines(sl, mode) {
    var pi = sl.pi;
    if (!pi) {
      var modeTag = sl.loadMode === "oneWayX" ? "单向X导荷" : (sl.loadMode === "oneWayY" ? "单向Y导荷" : "双向导荷");
      return ["h=" + Math.round(sl.t * 1000) + " [" + modeTag + "]"];
    }
    if (mode === "info") {
      return [sl.ok ? ("板✔ η=" + fx(pi.maxEta, 2)) : ("✘ " + (pi.failTags.join("/") || "板超限"))];
    }
    if (mode === "real") {
      return ["X:" + pi.specXText, "Y:" + pi.specYText];
    }
    return ["X:" + fx(pi.asXcm2m, 1) + " cm²/m", "Y:" + fx(pi.asYcm2m, 1) + " cm²/m"];
  }

  /* ---------------- 8. 共享 Canvas2D 平面配筋简图绘制器 ---------------- */

  function drawOutlinedText(ctx, text, x, y, fillStyle, haloStyle) {
    ctx.lineJoin = "round";
    ctx.strokeStyle = haloStyle;
    ctx.lineWidth = 3.2;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fillStyle;
    ctx.fillText(text, x, y);
  }

  function normalizeLayers(raw) {
    raw = raw || {};
    function pick(a, b) {
      if (raw[a] !== undefined) { return raw[a]; }
      if (raw[b] !== undefined) { return raw[b]; }
      return true;
    }
    return {
      grid: pick("grid", "grids"),
      slab: pick("slab", "slabs"),
      wall: pick("wall", "walls"),
      beam: pick("beam", "beams"),
      col: pick("col", "columns"),
      joint: pick("joint", "joints")
    };
  }

  function drawFloorRebarPlan(ctx, scene, tf, opts) {
    if (!ctx || !scene || !tf) { return; }
    opts = opts || {};
    var mode = opts.mode || "rebar";
    var light = opts.light !== false;
    var gScale = num(opts.displayScale, 1.0);
    var layers = normalizeLayers(opts.layers);
    var toX = tf.toX, toY = tf.toY, bs = num(tf.bs, 40);
    var halo = light ? "rgba(255,255,255,0.92)" : "rgba(18,22,30,0.90)";
    var fs = Math.max(8, Math.min(24, +(10.5 * gScale).toFixed(1)));
    var fsSm = Math.max(7.5, Math.min(20, +(9.2 * gScale).toFixed(1)));
    // LOD 缩放分级：0=极简热力+超筋, 1=标准配筋数字, 2=全量细节
    var lod = (bs * gScale < 14) ? 0 : ((bs * gScale < 28) ? 1 : 2);
    if (opts.forceLod != null) { lod = opts.forceLod; }

    // 1) 轴网（若有，YJK 模式下自带）
    if (layers.grid && scene.gridLines && scene.gridLines.length) {
      ctx.save();
      scene.gridLines.forEach(function (ln) {
        var x1 = toX(ln.x1), y1 = toY(ln.y1), x2 = toX(ln.x2), y2 = toY(ln.y2);
        var dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
        var ux = dx / len, uy = dy / len, ext = 20;
        ctx.strokeStyle = light ? "rgba(100,116,139,0.34)" : "rgba(148,163,184,0.22)";
        ctx.lineWidth = 1; ctx.setLineDash([8, 4, 2, 4]);
        ctx.beginPath(); ctx.moveTo(x1 - ux * ext, y1 - uy * ext); ctx.lineTo(x2 + ux * ext, y2 + uy * ext); ctx.stroke();
        ctx.setLineDash([]);
        var bx = x1 - ux * (ext + 12), by = y1 - uy * (ext + 12);
        ctx.fillStyle = light ? "#ffffff" : "#1e2430";
        ctx.strokeStyle = light ? "#94a3b8" : "#64748b";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(bx, by, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = light ? "#475569" : "#cbd5e1";
        ctx.font = "600 10px Segoe UI, Microsoft YaHei";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(ln.label, bx, by);
      });
      ctx.restore();
    }

    // 2) 楼板（底色 + 双向板配筋标注）
    if (layers.slab) {
      (scene.slabs || []).forEach(function (sl) {
        if (!sl.pts || sl.pts.length < 3) { return; }
        var isSel = opts.selAreaId != null && sl.areaId === opts.selAreaId;
        ctx.save();
        ctx.beginPath();
        sl.pts.forEach(function (p, i) { if (i === 0) { ctx.moveTo(toX(p.x), toY(p.y)); } else { ctx.lineTo(toX(p.x), toY(p.y)); } });
        ctx.closePath();
        if (!sl.ok) { ctx.fillStyle = "rgba(239,68,68,0.18)"; }
        else if (sl.pi && mode === "info") { ctx.fillStyle = light ? "rgba(22,163,74,0.10)" : "rgba(74,222,128,0.10)"; }
        else if (sl.pi) { ctx.fillStyle = light ? "rgba(16,185,129,0.08)" : "rgba(52,211,153,0.08)"; }
        else { ctx.fillStyle = light ? "rgba(148,163,184,0.06)" : "rgba(148,163,184,0.05)"; }
        ctx.fill();
        if (isSel || !sl.ok) {
          ctx.strokeStyle = !sl.ok ? "#ef4444" : "#2563eb";
          ctx.lineWidth = isSel ? 2 : 1.5; ctx.stroke();
        }
        if (lod >= 1 || !sl.ok) {
          var sLines = formatSlabLines(sl, mode);
          ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          var colS = !sl.ok ? "#ef4444" : (sl.pi ? (light ? "#0f766e" : "#5eead4") : (light ? "#64748b" : "#94a3b8"));
          var cx = toX(sl.cx), cy = toY(sl.cy), lh = fsSm + 3;
          sLines.forEach(function (ln, idx) {
            drawOutlinedText(ctx, ln, cx, cy + (idx - (sLines.length - 1) / 2) * lh, colS, halo);
          });
        }
        ctx.restore();
      });
    }

    // 3) 剪力墙（粗墙线 + 分布筋 + 端部 YBZ/GBZ 暗柱标注）
    if (layers.wall) {
      (scene.walls || []).forEach(function (w) {
        var x1 = toX(w.x1), y1 = toY(w.y1), x2 = toX(w.x2), y2 = toY(w.y2);
        var len = Math.hypot(x2 - x1, y2 - y1);
        if (len < 3) { return; }
        var isSel = opts.selAreaId != null && w.areaId === opts.selAreaId;
        var etaW = (w.pi && w.pi.maxEta) || 0;
        var wCol = !w.ok ? "#ef4444" : (mode === "info" ? etaColor(etaW, w.ok, light) : (light ? "#be123c" : "#fb7185"));
        ctx.save();
        ctx.strokeStyle = isSel ? "#2563eb" : wCol;
        ctx.lineWidth = Math.max(4.5, Math.min(12, w.t * bs * 0.72));
        ctx.lineCap = "butt";
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();

        // 墙两端暗柱端头方块示意
        var ang = Math.atan2(y2 - y1, x2 - x1);
        var ux = Math.cos(ang), uy = Math.sin(ang);
        ctx.fillStyle = !w.ok ? "#ef4444" : (w.pi && w.pi.edgeTag === "YBZ" ? "#f59e0b" : wCol);
        [[x1, y1], [x2, y2]].forEach(function (ep) {
          ctx.beginPath(); ctx.arc(ep[0], ep[1], 3.5, 0, Math.PI * 2); ctx.fill();
        });

        if (lod >= 1 || !w.ok) {
          var wt = formatWallTexts(w, mode);
          var drawAng = ang;
          if (drawAng > Math.PI / 2 || drawAng < -Math.PI / 2) { drawAng += Math.PI; }
          var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          ctx.translate(mx, my);
          ctx.rotate(drawAng);
          ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
          ctx.textAlign = "center"; ctx.textBaseline = "bottom";
          drawOutlinedText(ctx, wt.mid, 0, -6, !w.ok ? "#ef4444" : (light ? "#9f1239" : "#fda4af"), halo);
          if (wt.edge && len > 56 && lod >= 1) {
            ctx.textBaseline = "top";
            drawOutlinedText(ctx, wt.edge, 0, 6, !w.ok ? "#ef4444" : (light ? "#b45309" : "#fcd34d"), halo);
          }
        }
        ctx.restore();
      });
    }

    // 4) 框架梁与连梁（顺向旋转 + 三区段上铁/下铁/箍筋/扭矩腰筋/连梁交叉斜筋）
    if (layers.beam) {
      (scene.beams || []).forEach(function (b) {
        var x1 = toX(b.x1), y1 = toY(b.y1), x2 = toX(b.x2), y2 = toY(b.y2);
        var len = Math.hypot(x2 - x1, y2 - y1);
        if (len < 4) { return; }
        var isSel = opts.selMemberId != null && b.memberId === opts.selMemberId;
        var etaB = (b.pi && b.pi.maxEta) || 0;
        var strokeCol = !b.ok ? "#ef4444"
          : (isSel ? "#2563eb"
            : (mode === "info" ? etaColor(etaB, b.ok, light)
              : (b.isCoupling ? (light ? "#d97706" : "#fbbf24") : (light ? "#334155" : "#94a3b8"))));
        ctx.save();
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = !b.ok ? 3.5 : (isSel ? 4.2 : (b.isCoupling ? 3.0 : 2.2));
        if (b.isCoupling) { ctx.setLineDash([6, 3]); }
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.setLineDash([]);

        // 杆端铰接释放 ○ 符号
        var ang = Math.atan2(y2 - y1, x2 - x1);
        var ux = Math.cos(ang), uy = Math.sin(ang);
        if (b.releaseA && len > 22) {
          ctx.fillStyle = light ? "#ffffff" : "#14171d";
          ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(x1 + ux * 12, y1 + uy * 12, 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
        if (b.releaseB && len > 22) {
          ctx.fillStyle = light ? "#ffffff" : "#14171d";
          ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(x2 - ux * 12, y2 - uy * 12, 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }

        if (lod === 0 && b.ok && !isSel) { ctx.restore(); return; }

        var bt = formatBeamTexts(b, mode, scene.isEnvelope);
        // 顺向旋转并翻转超过 90° 的文字以保持从左到右 / 从下到上可读
        var drawAng = ang, flipped = false;
        if (drawAng > Math.PI / 2 || drawAng < -Math.PI / 2) { drawAng += Math.PI; flipped = true; }
        var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        ctx.translate(mx, my);
        ctx.rotate(drawAng);

        var colTop = !b.ok ? "#ef4444" : (mode === "real" ? (light ? "#1d4ed8" : "#93c5fd") : (mode === "crack" ? (light ? "#b45309" : "#ffd166") : (light ? "#15803d" : "#4ade80")));
        var colBot = !b.ok ? "#ef4444" : (mode === "real" ? (light ? "#0f766e" : "#5eead4") : (light ? "#15803d" : "#4ade80"));
        var colOut = !b.ok ? "#ef4444" : (b.isCoupling ? (light ? "#b45309" : "#fbbf24") : (light ? "#7c2d12" : "#e2e8f0"));
        ctx.font = "600 " + fs + "px Consolas, Segoe UI, Microsoft YaHei";

        var offNear = Math.max(5, fs * 0.55);
        var offFar = offNear + fs + 3;
        var spanHalf = Math.max(12, len * 0.34);

        // 上铁（若翻转 180°，左/右支座对调，保证物理位置与支座一一对应）
        ctx.textBaseline = "bottom";
        if (bt.top.length === 3 && len >= 75) {
          var tL = flipped ? bt.top[2] : bt.top[0];
          var tM = bt.top[1];
          var tR = flipped ? bt.top[0] : bt.top[2];
          ctx.textAlign = "left"; drawOutlinedText(ctx, tL, -spanHalf, -offNear, colTop, halo);
          ctx.textAlign = "center"; drawOutlinedText(ctx, tM, 0, -offNear, colTop, halo);
          ctx.textAlign = "right"; drawOutlinedText(ctx, tR, spanHalf, -offNear, colTop, halo);
        } else if (bt.top.length) {
          ctx.textAlign = "center";
          drawOutlinedText(ctx, bt.top.join(" "), 0, -offNear, colTop, halo);
        }

        // 下铁
        ctx.textBaseline = "top";
        if (bt.bot.length === 3 && len >= 85) {
          var bL = flipped ? bt.bot[2] : bt.bot[0];
          var bM = bt.bot[1];
          var bR = flipped ? bt.bot[0] : bt.bot[2];
          ctx.textAlign = "left"; drawOutlinedText(ctx, bL, -spanHalf, offNear, colBot, halo);
          ctx.textAlign = "center"; drawOutlinedText(ctx, bM, 0, offNear, colBot, halo);
          ctx.textAlign = "right"; drawOutlinedText(ctx, bR, spanHalf, offNear, colBot, halo);
        } else if (bt.bot.length) {
          ctx.textAlign = "center";
          drawOutlinedText(ctx, bt.bot.join(" "), 0, offNear, colBot, halo);
        }

        // 外排箍筋 + 扭腰筋 + 连梁斜筋
        if (bt.outer && (lod >= 2 || b.isCoupling || !b.ok || isSel)) {
          ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
          ctx.textAlign = "center"; ctx.textBaseline = "bottom";
          drawOutlinedText(ctx, bt.outer, 0, -offFar, colOut, halo);
        }
        ctx.restore();
      });
    }

    // 5) 柱（实心截面 + 四象限智能避让引出标注）
    if (layers.col) {
      (scene.columns || []).forEach(function (c) {
        var cx = toX(c.x), cy = toY(c.y);
        var isSel = opts.selMemberId != null && c.memberId === opts.selMemberId;
        var bw = Math.max(9, Math.min(28, num(c.sec && (c.sec.b || c.sec.d), 0.5) * bs));
        var bh = Math.max(9, Math.min(28, num(c.sec && (c.sec.h || c.sec.d), 0.5) * bs));
        var etaC = (c.pi && c.pi.maxEta) || 0;
        var fillC = !c.ok ? "#ef4444" : (isSel ? "#2563eb" : (mode === "info" ? etaColor(etaC, c.ok, light) : (light ? "#0f172a" : "#e2e8f0")));

        ctx.save();
        ctx.fillStyle = fillC;
        ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
        if (!c.ok || isSel) {
          ctx.strokeStyle = !c.ok ? "#b91c1c" : "#60a5fa";
          ctx.lineWidth = 2;
          ctx.strokeRect(cx - bw / 2 - 2, cy - bh / 2 - 2, bw + 4, bh + 4);
        }

        if (lod >= 1 || !c.ok || isSel) {
          var q = c.quadrant || QUADRANTS[0];
          var lead = Math.max(22, Math.max(bw, bh) * 0.5 + 14);
          var tx = cx + q.dx * lead, ty = cy + q.dy * lead;
          // 细引出线
          ctx.strokeStyle = !c.ok ? "rgba(239,68,68,0.7)" : (light ? "rgba(71,85,105,0.45)" : "rgba(148,163,184,0.45)");
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(cx + q.dx * (bw * 0.45), cy + q.dy * (bh * 0.45)); ctx.lineTo(tx, ty); ctx.stroke();

          var cLines = formatColumnLines(c, mode, scene.isEnvelope);
          var colTxt = !c.ok ? "#ef4444" : (mode === "info" ? etaColor(etaC, c.ok, light) : (light ? "#7c2d12" : "#fde68a"));
          ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
          ctx.textAlign = q.align; ctx.textBaseline = q.base;
          var lh = fsSm + 2.5;
          cLines.forEach(function (ln, idx) {
            var yLine = q.dy < 0 ? (ty - (cLines.length - 1 - idx) * lh) : (ty + idx * lh);
            drawOutlinedText(ctx, ln, tx + q.dx * 2, yLine, colTxt, halo);
          });
        }
        ctx.restore();
      });
    }

    // 6) 梁柱节点核心区抗剪标识（GB 50011 附录 D）
    if (layers.joint) {
      (scene.joints || []).forEach(function (j) {
        // 默认只显高应力(>=0.85)或超限节点，或在 lod>=2 / 强制全显时全绘，避免遮挡柱截面
        var showAll = (layers.joint === "all") || (lod >= 2 && mode === "real");
        if (j.ok && j.etaSec < 0.85 && !showAll) { return; }
        var jx = toX(j.x), jy = toY(j.y);
        ctx.save();
        ctx.strokeStyle = !j.ok ? "#ef4444" : "#f59e0b";
        ctx.lineWidth = !j.ok ? 2.2 : 1.4;
        ctx.setLineDash([3, 2]);
        ctx.strokeRect(jx - 11, jy - 11, 22, 22);
        ctx.setLineDash([]);
        ctx.font = "700 " + Math.max(8, fsSm - 0.5) + "px Consolas, Segoe UI";
        ctx.textAlign = "center"; ctx.textBaseline = "top";
        var jTxt = !j.ok ? ("核✘" + fx(j.etaSec, 2)) : (mode === "real" ? ("核" + j.hoopText) : ("核" + fx(j.etaSec, 2)));
        drawOutlinedText(ctx, jTxt, jx, jy + 13, !j.ok ? "#ef4444" : (light ? "#b45309" : "#fbbf24"), halo);
        ctx.restore();
      });
    }

    // 7) 左上角图题（避开 #wtag0 视口标牌，置 y=32）与右上角超筋状态徽章
    if (opts.showTitle !== false && opts.cw && opts.ch) {
      ctx.save();
      var modeNames = { rebar: "计算配筋简图 (cm²)", real: "实配钢筋简图", crack: "挠度裂缝简图", info: "应力比与超筋体检" };
      var titleStr = (scene.storyName || "") + " · " + (modeNames[mode] || "配筋简图");
      ctx.font = "600 11.5px Segoe UI, Microsoft YaHei";
      var tw = ctx.measureText(titleStr).width;
      ctx.fillStyle = light ? "rgba(255,255,255,0.90)" : "rgba(20,24,33,0.88)";
      ctx.strokeStyle = light ? "rgba(148,163,184,0.45)" : "rgba(71,85,105,0.5)";
      ctx.lineWidth = 1;
      ctx.fillRect(10, 32, tw + 18, 24);
      ctx.strokeRect(10, 32, tw + 18, 24);
      ctx.fillStyle = light ? "#0f172a" : "#f1f5f9";
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillText(titleStr, 19, 44);

      var st = scene.stats || {};
      var badge = st.unsafeCount > 0
        ? ("✘ 本层超限 " + st.unsafeCount + " 处（梁" + st.beams + " 柱" + st.columns + " 墙" + st.walls + " 板" + st.slabs + "）")
        : ("✔ 本层全部通过（梁" + st.beams + " 柱" + st.columns + " 墙" + st.walls + " 板" + st.slabs + "）");
      ctx.font = "600 11px Segoe UI, Microsoft YaHei";
      var bw2 = ctx.measureText(badge).width;
      var bx2 = opts.cw - bw2 - 24;
      if (bx2 > 180) {
        ctx.fillStyle = st.unsafeCount > 0 ? "rgba(239,68,68,0.14)" : "rgba(22,163,74,0.12)";
        ctx.strokeStyle = st.unsafeCount > 0 ? "#ef4444" : "#16a34a";
        ctx.fillRect(bx2, 8, bw2 + 16, 24);
        ctx.strokeRect(bx2, 8, bw2 + 16, 24);
        ctx.fillStyle = st.unsafeCount > 0 ? "#dc2626" : (light ? "#15803d" : "#4ade80");
        ctx.fillText(badge, bx2 + 8, 20);
      }
      ctx.restore();
    }
  }

  /* ---------------- 9. 点选命中测试（平面图点击直达计算书） ---------------- */

  function distSeg2D(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) { return Math.hypot(px - x1, py - y1); }
    var t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function ptInPoly2D(px, py, pts) {
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      var hit = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-12) + xi);
      if (hit) { inside = !inside; }
    }
    return inside;
  }

  function hitTestRebarPlan(scene, tf, px, py) {
    if (!scene || !tf) { return null; }
    var toX = tf.toX, toY = tf.toY, i;
    // 1. 柱优先
    for (i = 0; i < (scene.columns || []).length; i++) {
      var c = scene.columns[i];
      if (Math.hypot(toX(c.x) - px, toY(c.y) - py) <= 13) {
        return { kind: "col", memberId: c.memberId, item: c };
      }
    }
    // 2. 梁与连梁
    for (i = 0; i < (scene.beams || []).length; i++) {
      var b = scene.beams[i];
      if (distSeg2D(px, py, toX(b.x1), toY(b.y1), toX(b.x2), toY(b.y2)) <= 9) {
        return { kind: b.isCoupling ? "coupling" : "beam", memberId: b.memberId, item: b };
      }
    }
    // 3. 剪力墙
    for (i = 0; i < (scene.walls || []).length; i++) {
      var w = scene.walls[i];
      if (distSeg2D(px, py, toX(w.x1), toY(w.y1), toX(w.x2), toY(w.y2)) <= 10) {
        return { kind: "wall", areaId: w.areaId, item: w };
      }
    }
    // 4. 楼板
    for (i = 0; i < (scene.slabs || []).length; i++) {
      var sl = scene.slabs[i];
      if (!sl.pts || sl.pts.length < 3) { continue; }
      var sPts = sl.pts.map(function (p) { return { x: toX(p.x), y: toY(p.y) }; });
      if (ptInPoly2D(px, py, sPts)) {
        return { kind: "slab", areaId: sl.areaId, item: sl };
      }
    }
    return null;
  }

  /* ---------------- 10. 纯矢量 SVG 导出 & 全楼多页可打印 HTML ---------------- */

  function exportFloorRebarSVG(scene, opts) {
    opts = opts || {};
    var W = opts.width || 1000, H = opts.height || 740;
    var mode = opts.mode || "rebar";
    var layers = normalizeLayers(opts.layers);
    var pad = 90;
    var bnd = (scene && scene.bounds) || { minX: 0, maxX: 12, minY: 0, maxY: 12 };
    var spanX = Math.max(1, bnd.maxX - bnd.minX);
    var spanY = Math.max(1, bnd.maxY - bnd.minY);
    var bs = Math.min((W - 2 * pad) / spanX, (H - 2 * pad - 46) / spanY);
    var cxW = (bnd.minX + bnd.maxX) / 2, cyW = (bnd.minY + bnd.maxY) / 2;
    var toX = function (x) { return W / 2 + (x - cxW) * bs; };
    var toY = function (y) { return (H + 24) / 2 - (y - cyW) * bs; };

    var S = [];
    S.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="background:#ffffff;font-family:\'Segoe UI\',\'Microsoft YaHei\',Consolas,sans-serif">');
    S.push('<defs><style>.lbl{paint-order:stroke;stroke:#ffffff;stroke-width:3px;stroke-linejoin:round;font-weight:600}</style></defs>');

    // 标题框
    var modeNames = { rebar: "计算配筋简图 (cm²)", real: "实配钢筋简图", crack: "挠度裂缝简图", info: "应力比与超筋体检" };
    var st = (scene && scene.stats) || {};
    S.push('<rect x="14" y="10" width="' + (W - 28) + '" height="34" rx="4" fill="#f8fafc" stroke="#cbd5e1"/>');
    S.push('<text x="26" y="31" font-size="14" font-weight="700" fill="#0f172a">' + escXml((scene.storyName || "楼层") + " · " + (modeNames[mode] || "配筋简图")) + '</text>');
    S.push('<text x="' + (W - 26) + '" y="31" text-anchor="end" font-size="12" font-weight="600" fill="' + (st.unsafeCount > 0 ? '#dc2626' : '#15803d') + '">' +
      escXml((st.unsafeCount > 0 ? ("✘ 超限 " + st.unsafeCount + " 处") : "✔ 全部通过") + " · 梁" + (st.beams || 0) + " 柱" + (st.columns || 0) + " 墙" + (st.walls || 0) + " 板" + (st.slabs || 0)) + '</text>');

    // 1. 轴网
    if (layers.grid) (scene.gridLines || []).forEach(function (ln) {
      var x1 = toX(ln.x1), y1 = toY(ln.y1), x2 = toX(ln.x2), y2 = toY(ln.y2);
      var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
      var ux = dx / L, uy = dy / L, ext = 24;
      S.push('<line x1="' + fx(x1 - ux * ext, 1) + '" y1="' + fx(y1 - uy * ext, 1) + '" x2="' + fx(x2 + ux * ext, 1) + '" y2="' + fx(y2 + uy * ext, 1) + '" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="8 4 2 4"/>');
      var bx = x1 - ux * (ext + 13), by = y1 - uy * (ext + 13);
      S.push('<circle cx="' + fx(bx, 1) + '" cy="' + fx(by, 1) + '" r="10.5" fill="#fff" stroke="#64748b"/>');
      S.push('<text x="' + fx(bx, 1) + '" y="' + fx(by + 3.5, 1) + '" text-anchor="middle" font-size="10" font-weight="600" fill="#334155">' + escXml(ln.label) + '</text>');
    });

    // 2. 楼板
    if (layers.slab) (scene.slabs || []).forEach(function (sl) {
      if (!sl.pts || sl.pts.length < 3) { return; }
      var pStr = sl.pts.map(function (p) { return fx(toX(p.x), 1) + "," + fx(toY(p.y), 1); }).join(" ");
      S.push('<polygon points="' + pStr + '" fill="' + (!sl.ok ? 'rgba(239,68,68,0.16)' : (sl.pi ? 'rgba(16,185,129,0.08)' : 'rgba(148,163,184,0.06)')) + '" stroke="' + (!sl.ok ? '#ef4444' : '#e2e8f0') + '" stroke-width="1"/>');
      var sLines = formatSlabLines(sl, mode);
      var cx = toX(sl.cx), cy = toY(sl.cy);
      sLines.forEach(function (ln, idx) {
        S.push('<text class="lbl" x="' + fx(cx, 1) + '" y="' + fx(cy + (idx - (sLines.length - 1) / 2) * 13 + 3, 1) + '" text-anchor="middle" font-size="10" fill="' + (!sl.ok ? '#dc2626' : (sl.pi ? '#0f766e' : '#64748b')) + '">' + escXml(ln) + '</text>');
      });
    });

    // 3. 剪力墙
    if (layers.wall) (scene.walls || []).forEach(function (w) {
      var x1 = toX(w.x1), y1 = toY(w.y1), x2 = toX(w.x2), y2 = toY(w.y2);
      var ang = Math.atan2(y2 - y1, x2 - x1), drawDeg = ang * 180 / Math.PI;
      if (drawDeg > 90 || drawDeg < -90) { drawDeg += 180; }
      var colW = !w.ok ? "#dc2626" : "#be123c";
      S.push('<line x1="' + fx(x1, 1) + '" y1="' + fx(y1, 1) + '" x2="' + fx(x2, 1) + '" y2="' + fx(y2, 1) + '" stroke="' + colW + '" stroke-width="' + fx(Math.max(5, Math.min(12, w.t * bs * 0.72)), 1) + '"/>');
      var wt = formatWallTexts(w, mode);
      var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      S.push('<g transform="translate(' + fx(mx, 1) + ',' + fx(my, 1) + ') rotate(' + fx(drawDeg, 1) + ')">');
      S.push('<text class="lbl" x="0" y="-7" text-anchor="middle" font-size="9.5" fill="' + colW + '">' + escXml(wt.mid) + '</text>');
      if (wt.edge) { S.push('<text class="lbl" x="0" y="14" text-anchor="middle" font-size="9.5" fill="' + (!w.ok ? '#dc2626' : '#b45309') + '">' + escXml(wt.edge) + '</text>'); }
      S.push('</g>');
    });

    // 4. 梁与连梁
    if (layers.beam) (scene.beams || []).forEach(function (b) {
      var x1 = toX(b.x1), y1 = toY(b.y1), x2 = toX(b.x2), y2 = toY(b.y2);
      var len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 4) { return; }
      var ang = Math.atan2(y2 - y1, x2 - x1), drawDeg = ang * 180 / Math.PI, flipped = false;
      if (drawDeg > 90 || drawDeg < -90) { drawDeg += 180; flipped = true; }
      var sc = !b.ok ? "#dc2626" : (b.isCoupling ? "#d97706" : "#334155");
      S.push('<line x1="' + fx(x1, 1) + '" y1="' + fx(y1, 1) + '" x2="' + fx(x2, 1) + '" y2="' + fx(y2, 1) + '" stroke="' + sc + '" stroke-width="' + (b.ok ? (b.isCoupling ? "3" : "2") : "3.5") + '"' + (b.isCoupling ? ' stroke-dasharray="6 3"' : '') + '/>');
      var bt = formatBeamTexts(b, mode, scene.isEnvelope);
      var mx = (x1 + x2) / 2, my = (y1 + y2) / 2, sh = Math.max(12, len * 0.34);
      var colTop = !b.ok ? "#dc2626" : (mode === "real" ? "#1d4ed8" : "#15803d");
      var colBot = !b.ok ? "#dc2626" : (mode === "real" ? "#0f766e" : "#15803d");
      S.push('<g transform="translate(' + fx(mx, 1) + ',' + fx(my, 1) + ') rotate(' + fx(drawDeg, 1) + ')">');
      if (bt.top.length === 3 && len >= 75) {
        S.push('<text class="lbl" x="' + fx(-sh, 1) + '" y="-6" text-anchor="start" font-size="10" fill="' + colTop + '">' + escXml(flipped ? bt.top[2] : bt.top[0]) + '</text>');
        S.push('<text class="lbl" x="0" y="-6" text-anchor="middle" font-size="10" fill="' + colTop + '">' + escXml(bt.top[1]) + '</text>');
        S.push('<text class="lbl" x="' + fx(sh, 1) + '" y="-6" text-anchor="end" font-size="10" fill="' + colTop + '">' + escXml(flipped ? bt.top[0] : bt.top[2]) + '</text>');
      } else if (bt.top.length) {
        S.push('<text class="lbl" x="0" y="-6" text-anchor="middle" font-size="10" fill="' + colTop + '">' + escXml(bt.top.join(" ")) + '</text>');
      }
      if (bt.bot.length === 3 && len >= 85) {
        S.push('<text class="lbl" x="' + fx(-sh, 1) + '" y="14" text-anchor="start" font-size="10" fill="' + colBot + '">' + escXml(flipped ? bt.bot[2] : bt.bot[0]) + '</text>');
        S.push('<text class="lbl" x="0" y="14" text-anchor="middle" font-size="10" fill="' + colBot + '">' + escXml(bt.bot[1]) + '</text>');
        S.push('<text class="lbl" x="' + fx(sh, 1) + '" y="14" text-anchor="end" font-size="10" fill="' + colBot + '">' + escXml(flipped ? bt.bot[0] : bt.bot[2]) + '</text>');
      } else if (bt.bot.length) {
        S.push('<text class="lbl" x="0" y="14" text-anchor="middle" font-size="10" fill="' + colBot + '">' + escXml(bt.bot.join(" ")) + '</text>');
      }
      if (bt.outer) {
        S.push('<text class="lbl" x="0" y="-19" text-anchor="middle" font-size="9" fill="' + (!b.ok ? '#dc2626' : (b.isCoupling ? '#b45309' : '#7c2d12')) + '">' + escXml(bt.outer) + '</text>');
      }
      S.push('</g>');
    });

    // 5. 柱
    if (layers.col) (scene.columns || []).forEach(function (c) {
      var cx = toX(c.x), cy = toY(c.y);
      var bw = Math.max(9, Math.min(26, num(c.sec && (c.sec.b || c.sec.d), 0.5) * bs));
      var bh = Math.max(9, Math.min(26, num(c.sec && (c.sec.h || c.sec.d), 0.5) * bs));
      S.push('<rect x="' + fx(cx - bw / 2, 1) + '" y="' + fx(cy - bh / 2, 1) + '" width="' + fx(bw, 1) + '" height="' + fx(bh, 1) + '" fill="' + (!c.ok ? '#dc2626' : '#0f172a') + '"/>');
      var q = c.quadrant || QUADRANTS[0];
      var lead = Math.max(22, Math.max(bw, bh) * 0.5 + 14);
      var tx = cx + q.dx * lead, ty = cy + q.dy * lead;
      S.push('<line x1="' + fx(cx + q.dx * bw * 0.45, 1) + '" y1="' + fx(cy + q.dy * bh * 0.45, 1) + '" x2="' + fx(tx, 1) + '" y2="' + fx(ty, 1) + '" stroke="#94a3b8" stroke-width="0.9"/>');
      var anchor = q.align === "right" ? "end" : "start";
      var cLines = formatColumnLines(c, mode, scene.isEnvelope);
      cLines.forEach(function (ln, idx) {
        var yl = q.dy < 0 ? (ty - (cLines.length - 1 - idx) * 12) : (ty + (idx + 1) * 11);
        S.push('<text class="lbl" x="' + fx(tx + q.dx * 2, 1) + '" y="' + fx(yl, 1) + '" text-anchor="' + anchor + '" font-size="9.5" fill="' + (!c.ok ? '#dc2626' : '#7c2d12') + '">' + escXml(ln) + '</text>');
      });
    });

    // 6. 节点核心区超限或高应力标识
    if (layers.joint) (scene.joints || []).forEach(function (j) {
      if (j.ok && j.etaSec < 0.85) { return; }
      var jx = toX(j.x), jy = toY(j.y);
      S.push('<rect x="' + fx(jx - 11, 1) + '" y="' + fx(jy - 11, 1) + '" width="22" height="22" fill="none" stroke="' + (!j.ok ? '#dc2626' : '#d97706') + '" stroke-width="1.8" stroke-dasharray="3 2"/>');
      S.push('<text class="lbl" x="' + fx(jx, 1) + '" y="' + fx(jy + 22, 1) + '" text-anchor="middle" font-size="8.5" fill="' + (!j.ok ? '#dc2626' : '#b45309') + '">' + escXml((!j.ok ? "核✘" : "核") + fx(j.etaSec, 2)) + '</text>');
    });

    // 底部图例
    S.push('<text x="20" y="' + (H - 12) + '" font-size="10" fill="#64748b">图例：梁上排=左/中/右支座及跨中上铁 · 下排=底筋 · 外排=箍筋G/扭腰筋N/连梁LL斜筋 · 柱旁=轴压比Uc/纵筋 · 墙=分布筋/边缘构件(YBZ/GBZ) · 红字=超限（FrameLab 矢量导出）</text>');
    S.push('</svg>');
    return S.join("\n");
  }

  function exportAllFloorsRebarHTML(scenes, opts) {
    opts = opts || {};
    var title = opts.title || "FrameLab 全楼平面配筋简图";
    var pages = (scenes || []).map(function (sc) {
      return '<section class="fp-page">' + exportFloorRebarSVG(sc, opts) + '</section>';
    }).join("\n");
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + escXml(title) + '</title>' +
      '<style>body{margin:0;padding:16px;background:#f1f5f9;font-family:"Segoe UI","Microsoft YaHei",sans-serif}' +
      '.fp-bar{max-width:1020px;margin:0 auto 12px;display:flex;justify-content:space-between;align-items:center;background:#fff;padding:10px 14px;border-radius:6px;border:1px solid #cbd5e1}' +
      '.fp-btn{padding:6px 14px;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;font-weight:600}' +
      '.fp-page{max-width:1020px;margin:0 auto 16px;background:#fff;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.06)}' +
      '.fp-page svg{display:block;width:100%;height:auto}' +
      '@media print{body{background:#fff;padding:0}.fp-bar{display:none}.fp-page{border:none;box-shadow:none;margin:0;page-break-after:always}.fp-page:last-child{page-break-after:auto}}</style></head>' +
      '<body><div class="fp-bar"><b>' + escXml(title) + '（共 ' + (scenes || []).length + ' 层）</b>' +
      '<button class="fp-btn" onclick="window.print()">🖨 打印 / 另存 PDF</button></div>' + pages + '</body></html>';
  }

  var FrameRebarPlan = {
    version: VERSION,
    etaColor: etaColor,
    pickColumnQuadrant: pickColumnQuadrant,
    listModelStories: listModelStories,
    buildFloorRebarSceneFromModel: buildFloorRebarSceneFromModel,
    buildFloorRebarSceneFromYJK: buildFloorRebarSceneFromYJK,
    drawFloorRebarPlan: drawFloorRebarPlan,
    hitTestRebarPlan: hitTestRebarPlan,
    exportFloorRebarSVG: exportFloorRebarSVG,
    exportAllFloorsRebarHTML: exportAllFloorsRebarHTML
  };

  global.FrameRebarPlan = FrameRebarPlan;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = FrameRebarPlan;
  }
})(typeof window !== "undefined" ? window : globalThis);
