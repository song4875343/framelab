/* FrameLab 全楼平面配筋简图统一渲染与矢量 SVG 导出引擎（纯前端、零依赖）
 * ==========================================================================
 * 完全遵循 YJK（盈建科）平面配筋简图习惯：
 *   1. 梁：
 *      - 水平梁从左向右读（0°），竖向梁统一从下向上读（-90°，字头一律朝左）
 *      - 上排（梁上/左）：上部纵筋【左支座  跨中  右支座】完整 3 个数（cm²）
 *      - 下排第 1 行（梁下/右）：下部纵筋【左支座  跨中  右支座】完整 3 个数（cm²），绝不折叠省略
 *      - 下排第 2 行（居中）：箍筋 G加密-非加密（cm²/100mm，所有梁常态显示）+ 抗扭纵筋 N + 连梁 LL
 *   2. 柱：四象限净空避让（优先外侧开放象限）+ YJK 紧凑标注（Uc 轴压比、B/H 单边纵筋、角筋、箍筋 G）
 *   3. 剪力墙：墙身分布筋 + 端部 YBZ/GBZ 边缘构件，竖向墙统一字头朝左
 *   4. 楼板（与梁柱墙核互斥）：
 *      - 支持弹性壳板（femShell）与经典导荷板（twoWay / oneWayX / oneWayY）全量计算配筋
 *      - 跨中双向底筋（带 45° 底筋弯钩，Y 向文字字头朝左）+ 四边支座负筋（跨梁带 90° 弯钩，相邻板公共支座自动取大合并去重）
 *      - 进入楼板配筋模式时隐藏梁/柱/墙/核配筋文字，仅保留淡灰结构轮廓作为支承参考
 *
 * 对外接口（window.FrameRebarPlan）：
 *   createDefaultLayers()
 *   toggleRebarLayer(curLayers, key, prevFrameRef)
 *   canonicalLineAngle(x1, y1, x2, y2)
 *   listModelStories(model)
 *   buildFloorRebarSceneFromModel(model, designRes, zElev, opts)
 *   buildFloorRebarSceneFromYJK(proj, compileMap, model, designRes, target, opts)
 *   drawFloorRebarPlan(ctx, scene, tf, opts)
 *   hitTestRebarPlan(scene, tf, px, py, layers)
 *   etaColor(eta, ok, light)
 *   exportFloorRebarSVG(scene, opts)
 *   exportAllFloorsRebarHTML(scenes, opts)
 */
(function (global) {
  "use strict";

  var VERSION = "2.0.0";

  function num(v, d) { var x = Number(v); return isFinite(x) ? x : (d || 0); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d != null ? d : 1) : "—"; }
  function escXml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function nodeZ(n) { return (n && isFinite(n.z)) ? n.z : ((n && isFinite(n.y)) ? n.y : 0); }
  function nodeY(n) { return (n && isFinite(n.z)) ? (n.y || 0) : 0; }

  /* ---------------- 1. 应力比与超筋热力色板 & 统一文字旋转规范 ---------------- */

  function etaColor(eta, ok, light) {
    if (ok === false || eta > 1.0 + 1e-4) { return "#ef4444"; }
    if (eta >= 0.85) { return light ? "#d97706" : "#fbbf24"; }
    if (eta >= 0.70) { return light ? "#2563eb" : "#60a5fa"; }
    return light ? "#15803d" : "#4ade80";
  }

  /**
   * 工程制图统一文字方向（GB/T 50001 & YJK 习惯）：
   * - 屏幕坐标系（+X 向右，+Y 向下）中，返回角度严格落在 [-π/2, +π/2)
   * - 水平构件（0°/180°）一律为 0°（从左向右读，字头朝上）
   * - 竖向构件（±90°）一律为 -90°（从下向上读，字头朝左；左侧=上铁，右侧=下铁与箍筋）
   * - 若起点→终点被翻转 180°，返回 flipped=true 供左右支座对调，确保物理位置严格对应
   */
  function canonicalLineAngle(x1, y1, x2, y2) {
    var ang = Math.atan2(y2 - y1, x2 - x1);
    var flipped = false;
    // 屏幕坐标系 (+X右, +Y下)：统一落入 [-120°, +60°)
    // - 水平及平缓斜梁 (-60° ~ +60°)：字头朝上（从左向右读）
    // - 竖向及陡斜梁（含 ±30° 内的微倾竖梁，如 -90.36° / +89.64°）：一律落在 [-120°, -60°]，字头朝左（从下向上读），绝不出现朝右
    var limPos = Math.PI / 3;       // +60°
    var limNeg = -2 * Math.PI / 3;  // -120°
    if (ang >= limPos) {
      ang -= Math.PI;
      flipped = true;
    } else if (ang < limNeg) {
      ang += Math.PI;
      flipped = true;
    }
    // 消除 -0 与极小角度抖动，保证水平=0、竖向=-π/2 精确一致
    if (Math.abs(ang) < 1e-5) { ang = 0; }
    else if (Math.abs(ang + Math.PI / 2) < 1e-4) { ang = -Math.PI / 2; }
    return { ang: ang, flipped: flipped };
  }

  /* ---------------- 1B. 图层状态与板/梁柱墙核互斥逻辑 ---------------- */

  function normalizeBeamDir(v) {
    var s = String(v || "both").toLowerCase();
    return (s === "x" || s === "y") ? s : "both";
  }

  function matchesBeamDir(x1, y1, x2, y2, dir) {
    var d = normalizeBeamDir(dir);
    if (d === "both") { return true; }
    var isX = Math.abs(x2 - x1) >= Math.abs(y2 - y1) - 1e-6;
    return d === "x" ? isX : !isX;
  }

  function beamDirSuffix(dir) {
    var d = normalizeBeamDir(dir);
    return d === "x" ? " · 仅X向梁" : (d === "y" ? " · 仅Y向梁" : "");
  }

  function createDefaultLayers() {
    return { grid: true, beams: true, columns: true, walls: true, edges: true, joints: true, slabs: false, beamDir: "both" };
  }

  function normalizeLayers(raw) {
    raw = raw || {};
    function pick(plural, singular, defVal) {
      if (raw[plural] !== undefined) { return raw[plural]; }
      if (raw[singular] !== undefined) { return raw[singular]; }
      return defVal;
    }
    return {
      grid: pick("grids", "grid", true),
      slab: pick("slabs", "slab", false),
      wall: pick("walls", "wall", true),
      edge: pick("edges", "edge", true),
      beam: pick("beams", "beam", true),
      col: pick("columns", "col", true),
      joint: pick("joints", "joint", true),
      beamDir: normalizeBeamDir(raw.beamDir)
    };
  }

  /**
   * 切换配筋简图图层（严格落实「板」与「梁/柱/墙/核」互斥）：
   * - 点击「板」（原未激活）：记录当前梁柱墙核开关状态 -> 开启板、关闭梁柱墙核
   * - 再次点击「板」（原已激活）：关闭板 -> 恢复进入板视图前的梁柱墙核开关状态（防止全空白）
   * - 在板模式下点击「梁/柱/墙/核」任一按钮：自动关闭「板」，点亮被点击的构件图层
   * - 在非板模式下点击「梁/柱/墙/核」：常规独立切换，并更新记忆状态
   */
  function toggleRebarLayer(curLayers, key, prevFrameRef) {
    var n = normalizeLayers(curLayers);
    var next = {
      grid: n.grid !== false,
      beams: !!n.beam,
      columns: !!n.col,
      walls: !!n.wall,
      edges: n.edge !== false,
      joints: !!n.joint,
      slabs: !!n.slab,
      beamDir: n.beamDir
    };
    var alias = { beam: "beams", col: "columns", wall: "walls", edge: "edges", slab: "slabs", joint: "joints" };
    var k = alias[key] || key;

    if (k === "slabs") {
      if (!next.slabs) {
        if (prevFrameRef) {
          prevFrameRef.beams = next.beams;
          prevFrameRef.columns = next.columns;
          prevFrameRef.walls = next.walls;
          prevFrameRef.edges = next.edges;
          prevFrameRef.joints = next.joints;
        }
        next.slabs = true;
        next.beams = false;
        next.columns = false;
        next.walls = false;
        next.edges = false;
        next.joints = false;
      } else {
        next.slabs = false;
        var hasPrev = !!(prevFrameRef && (prevFrameRef.beams || prevFrameRef.columns || prevFrameRef.walls || prevFrameRef.joints));
        next.beams = hasPrev ? !!prevFrameRef.beams : true;
        next.columns = hasPrev ? !!prevFrameRef.columns : true;
        next.walls = hasPrev ? !!prevFrameRef.walls : true;
        next.edges = (prevFrameRef && prevFrameRef.edges !== undefined) ? !!prevFrameRef.edges : true;
        next.joints = hasPrev ? !!prevFrameRef.joints : true;
      }
    } else if (k === "beams" || k === "columns" || k === "walls" || k === "edges" || k === "joints") {
      if (next.slabs) {
        next.slabs = false;
        next.beams = false;
        next.columns = false;
        next.walls = false;
        next.edges = false;
        next.joints = false;
        next[k] = true;
      } else {
        next[k] = !next[k];
      }
      if (prevFrameRef) {
        prevFrameRef.beams = next.beams;
        prevFrameRef.columns = next.columns;
        prevFrameRef.walls = next.walls;
        prevFrameRef.edges = next.edges;
        prevFrameRef.joints = next.joints;
      }
    }
    return next;
  }

  function isSlabOnlyMode(layers) {
    return !!(layers && layers.slab && !layers.beam && !layers.col && !layers.wall);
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
    if (r.type === "steel") {
      var et = num(r.ratio, 0);
      var eStab = num(r.etaStab, et);
      var eStabIn = num(r.etaStabIn, eStab);
      var eStabOut = num(r.etaStabOut, eStab);
      var eStr = num(r.etaStrength, et);
      var sl = r.slender || null;
      var lamX = sl ? num(sl.lamX, 0) : 0;
      var lamY = sl ? num(sl.lamY, 0) : 0;
      var lamYZ = sl ? num(sl.lamYZ, lamY) : lamY;
      var lamMax = sl ? num(sl.lamMax, 0) : 0;
      var lamLim = sl ? num(sl.lamLim, 150) : num(r.lamLim, 150);
      var lamOk = sl ? (sl.ok !== false) : true;
      var strOk = eStr <= 1.0 + 1e-6;
      var stabOk = (eStabIn <= 1.0 + 1e-6) && (eStabOut <= 1.0 + 1e-6);
      var isColS = (r.kind === "col" || r.kind === "brace");
      var strLbl = "强" + fx(eStr, 2);
      var stabPair = "稳" + fx(eStabIn, 2) + "/" + fx(eStabOut, 2);
      var stabLbl = stabPair;
      var lamLbl = isColS
        ? ((lamMax > 0 && lamLim > 0) ? ("λ=" + Math.round(lamX) + "/" + Math.round(lamYZ) + "(" + Math.round(lamLim) + ")") : "")
        : ((!lamOk && lamMax > 0 && lamLim > 0) ? ("λ=" + Math.round(lamMax) + "/" + Math.round(lamLim)) : "");
      return {
        kind: "steel", memberKind: r.kind || "beam",
        eta: et, maxEta: Math.max(et, eStab, lamLim > 0 ? lamMax / lamLim : 0),
        etaStab: eStab, etaStabIn: eStabIn, etaStabOut: eStabOut, etaStrength: eStr,
        strengthOk: strOk, stabOk: stabOk,
        yjkStabEta: r.yjkStabEta || r.yjkEta || fx(eStab, 2),
        lamX: lamX, lamY: lamY, lamYZ: lamYZ, lamMax: lamMax, lamLim: lamLim, lamOk: lamOk,
        strLabel: strLbl, stabLabel: stabLbl, stabShort: stabPair, lamLabel: lamLbl,
        label: strLbl + " " + stabLbl + (lamLbl ? (" " + lamLbl) : ""),
        failTags: r.ok ? [] : ["钢超限"]
      };
    }
    if (r.kind === "col" || r.kind === "brace") {
      var wz = r.worstZone || {};
      var muN = num(wz.muN, 0), muLim = num(wz.muNLim, 1), etaPmm = num(wz.etaPMM, 0);
      var cg = r.cage || {};
      var asCor = +((((r.colBars && r.colBars.corner && r.colBars.corner.area) || 0)) / 100).toFixed(1);
      var asSideX = +((cg.asSideX || 0) / 100).toFixed(1);
      var asSideY = +((cg.asSideY || cg.asSideX || 0) / 100).toFixed(1);
      return {
        kind: r.kind, muN: muN, muNLim: muLim, etaPmm: etaPmm,
        asTotCm2: +(((cg.asTotal || (r.asReal && r.asReal.area) || 0)) / 100).toFixed(1),
        asCornerCm2: asCor,
        asCorner1Cm2: +(asCor / 4).toFixed(1),
        asSideCm2: asSideX,
        asSideXCm2: asSideX,
        asSideYCm2: asSideY,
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
      pingfa: r.pingfa || null,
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
      edgeCode: "",
      edgeAsCm2: +(num(w.asEdgeReq, 0) / 100).toFixed(1),
      edgeBarText: (w.edgeText || "").replace(/^.*,\s*/, "") || "6Φ16",
      yjkLine1: "", yjkLine2: "",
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
    var asX = +(num(s.asX, 0) / 100).toFixed(1);
    var asY = +(num(s.asY, 0) / 100).toFixed(1);
    var spX = (s.specX && s.specX.text) || "Φ8@150";
    var spY = (s.specY && s.specY.text) || "Φ8@150";
    return {
      asXcm2m: asX, asYcm2m: asY,
      asBotXcm2m: asX, asBotYcm2m: asY,
      specXText: spX, specYText: spY,
      specBotXText: spX, specBotYText: spY,
      asTopLcm2m: asX, asTopRcm2m: asX, asTopBcm2m: asY, asTopTcm2m: asY,
      specTopLText: spX, specTopRText: spX, specTopBText: spY, specTopTText: spY,
      hMm: Math.round(num(s.t, 0.12) * 1000),
      punchRatio: num(s.punchRatio, 0),
      maxEta: s.ok ? Math.max(0.4, num(s.punchRatio, 0)) : 1.15,
      failTags: s.ok ? [] : ["板超限"]
    };
  }

  /* ---------------- 4. 四象限自动避让（优先外侧开放象限，柱配筋绝不压梁端） ---------------- */

  var QUADRANTS = [
    { id: "NE", dx: 1, dy: -1, ang: -Math.PI / 4, align: "left", base: "bottom" },       // 屏幕右上
    { id: "NW", dx: -1, dy: -1, ang: -3 * Math.PI / 4, align: "right", base: "bottom" }, // 屏幕左上
    { id: "SE", dx: 1, dy: 1, ang: Math.PI / 4, align: "left", base: "top" },            // 屏幕右下
    { id: "SW", dx: -1, dy: 1, ang: 3 * Math.PI / 4, align: "right", base: "top" }       // 屏幕左下
  ];

  function angleDist(a, b) {
    var d = Math.abs(a - b) % (2 * Math.PI);
    return d > Math.PI ? (2 * Math.PI - d) : d;
  }

  function pickColumnQuadrant(col, incidentWorldAngles) {
    if (!incidentWorldAngles || !incidentWorldAngles.length) { return QUADRANTS[0]; }
    // 世界角度 -> 屏幕角度（屏幕 Y 向下，故 screenAng = -worldAng）
    var scrAngs = incidentWorldAngles.map(function (a) { return -a; });
    var best = QUADRANTS[0], bestScore = -1e9;
    QUADRANTS.forEach(function (q, idx) {
      var minClr = Math.PI;
      var sumClr = 0;
      var blockedAxes = 0;
      var ax1 = q.ang - Math.PI / 4;
      var ax2 = q.ang + Math.PI / 4;
      var hit1 = false, hit2 = false;
      scrAngs.forEach(function (sa) {
        var d = angleDist(q.ang, sa);
        if (d < minClr) { minClr = d; }
        sumClr += d;
        if (angleDist(ax1, sa) < 0.28) { hit1 = true; }
        if (angleDist(ax2, sa) < 0.28) { hit2 = true; }
      });
      if (hit1) { blockedAxes++; }
      if (hit2) { blockedAxes++; }
      // 优先最大最小净空角，其次优先相邻轴无梁的外侧开放象限（避免边柱把文字塞进建筑内部压梁端），最后按 NE>NW>SE>SW
      var score = minClr * 10 - blockedAxes * 3.0 + (sumClr / scrAngs.length) * 0.4 - idx * 0.015;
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

  /* ---------------- 4B. 楼板边界连续性检测与公共支座负筋合并 ---------------- */

  function slabBBox(pts) {
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    (pts || []).forEach(function (p) {
      if (p.x < minX) { minX = p.x; } if (p.x > maxX) { maxX = p.x; }
      if (p.y < minY) { minY = p.y; } if (p.y > maxY) { maxY = p.y; }
    });
    return { minX: minX, maxX: maxX, minY: minY, maxY: maxY, lx: Math.max(0.1, maxX - minX), ly: Math.max(0.1, maxY - minY) };
  }

  /**
   * 检测本层每块楼板的四边连续性（是否有相邻楼板共边），确定连续支座 vs 外围边支座
   */
  function detectSlabFixedEdges(slabs) {
    var boxes = (slabs || []).map(function (sl) { return slabBBox(sl.pts); });
    var tol = 0.16;
    return (slabs || []).map(function (sl, i) {
      var a = boxes[i];
      var fe = { L: false, R: false, B: false, T: false };
      for (var j = 0; j < boxes.length; j++) {
        if (j === i) { continue; }
        var b = boxes[j];
        var ovY = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
        var ovX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
        if (ovY > 0.35 * Math.min(a.ly, b.ly)) {
          if (Math.abs(a.minX - b.maxX) <= tol) { fe.L = true; }
          if (Math.abs(a.maxX - b.minX) <= tol) { fe.R = true; }
        }
        if (ovX > 0.35 * Math.min(a.lx, b.lx)) {
          if (Math.abs(a.minY - b.maxY) <= tol) { fe.B = true; }
          if (Math.abs(a.maxY - b.minY) <= tol) { fe.T = true; }
        }
      }
      return fe;
    });
  }

  /**
   * 汇总本层所有楼板的支座负筋，自动合并相邻两板共享的公共梁支座（取大包络，避免重叠画两次）
   */
  function collectMergedSlabSupports(slabs) {
    var map = {};
    var order = [];
    (slabs || []).forEach(function (sl) {
      if (!sl || !sl.pi || !sl.pts || sl.pts.length < 3) { return; }
      var bb = slabBBox(sl.pts);
      var pi = sl.pi;
      var cx = 0.5 * (bb.minX + bb.maxX);
      var cy = 0.5 * (bb.minY + bb.maxY);
      var edges = [
        // 跨越竖向支座梁的水平负筋（dir="x"）：左支座在 minX 向 +X 伸入，右支座在 maxX 向 -X 伸入
        { side: "L", dir: "x", x: bb.minX, y: cy, inward: 1, span: bb.lx, asCm2m: num(pi.asTopLcm2m, pi.asXcm2m), spec: pi.specTopLText || pi.specXText || "Φ8@200" },
        { side: "R", dir: "x", x: bb.maxX, y: cy, inward: -1, span: bb.lx, asCm2m: num(pi.asTopRcm2m, pi.asXcm2m), spec: pi.specTopRText || pi.specXText || "Φ8@200" },
        // 跨越水平支座梁的竖向负筋（dir="y"）：下支座在 minY 向 +Y 伸入，上支座在 maxY 向 -Y 伸入
        { side: "B", dir: "y", x: cx, y: bb.minY, inward: 1, span: bb.ly, asCm2m: num(pi.asTopBcm2m, pi.asYcm2m), spec: pi.specTopBText || pi.specYText || "Φ8@200" },
        { side: "T", dir: "y", x: cx, y: bb.maxY, inward: -1, span: bb.ly, asCm2m: num(pi.asTopTcm2m, pi.asYcm2m), spec: pi.specTopTText || pi.specYText || "Φ8@200" }
      ];
      edges.forEach(function (e) {
        var key = e.dir + ":" + Math.round(e.x * 5) + "," + Math.round(e.y * 5);
        var cur = map[key];
        if (!cur) {
          cur = {
            dir: e.dir, x: e.x, y: e.y,
            posSpan: e.inward > 0 ? e.span : 0,
            negSpan: e.inward < 0 ? e.span : 0,
            asCm2m: e.asCm2m,
            spec: e.spec,
            ok: sl.ok !== false
          };
          map[key] = cur;
          order.push(cur);
        } else {
          if (e.inward > 0) { cur.posSpan = Math.max(cur.posSpan, e.span); }
          else { cur.negSpan = Math.max(cur.negSpan, e.span); }
          if (e.asCm2m > cur.asCm2m) {
            cur.asCm2m = e.asCm2m;
            cur.spec = e.spec;
          }
          cur.ok = cur.ok && (sl.ok !== false);
        }
      });
    });
    return order;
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
    // 若当前切片在底层（例如基础顶 Z=0），无向上终结于此的柱，则补充显示从此标高起柱的柱信息
    if (!columns.length) {
      members.forEach(function (m) {
        if (m.isWallEmbed) { return; }
        var A = nMap[m.a], B = nMap[m.b];
        if (!A || !B) { return; }
        var zA = nodeZ(A), zB = nodeZ(B);
        var dz = Math.abs(zA - zB);
        if (dz > 0.25 && Math.abs(Math.min(zA, zB) - zElev) <= tol) {
          var botN = zA <= zB ? A : B;
          var by = nodeY(botN);
          var r = dMem[m.id] || null;
          var pi = planInfoOfMember(r);
          var sec = (r && r.sec) || memSec[m.id] || { type: "rect", b: 0.3, h: 0.6 };
          touchXY(botN.x, by);
          columns.push({
            memberId: m.id,
            label: "C" + m.id,
            x: botN.x, y: by,
            sec: sec, r: r, pi: pi, ok: r ? !!r.ok : true,
            ctrlStory: storyName
          });
        }
      });
    }

    // 1B) 梁上柱 / 转换柱（从当前楼层标高向上起柱，且同平面位置无下层柱托承，避免1F等托梁平面图上误以为漏柱）
    var upperColumns = [];
    if (columns.length > 0) {
      members.forEach(function (m) {
        if (m.isWallEmbed) { return; }
        var A = nMap[m.a], B = nMap[m.b];
        if (!A || !B) { return; }
        var zA = nodeZ(A), zB = nodeZ(B);
        var dz = Math.abs(zA - zB);
        if (dz > 0.25 && Math.abs(Math.min(zA, zB) - zElev) <= tol) {
          var botN = zA <= zB ? A : B;
          var by = nodeY(botN);
          var hasLowerCol = columns.some(function (c) {
            return Math.hypot(c.x - botN.x, c.y - by) <= 0.08;
          });
          if (hasLowerCol) { return; }
          var r = dMem[m.id] || null;
          var pi = planInfoOfMember(r);
          var sec = (r && r.sec) || memSec[m.id] || { type: "rect", b: 0.3, h: 0.6 };
          touchXY(botN.x, by);
          upperColumns.push({
            memberId: m.id,
            label: "C" + m.id,
            x: botN.x, y: by,
            sec: sec, r: r, pi: pi, ok: r ? !!r.ok : true,
            isUpper: true,
            ctrlStory: storyName
          });
        }
      });
    }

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
        var poly = pts.map(function (p) {
          var py = nodeY(p); touchXY(p.x, py);
          return { x: p.x, y: py };
        });
        var cx = 0, cy = 0;
        poly.forEach(function (p) { cx += p.x; cy += p.y; });
        cx /= poly.length; cy /= poly.length;
        var slLoadMode = (a.etype === "slab") ? (a.loadMode || "twoWay") : "femShell";
        slabs.push({
          areaId: a.id, label: "S" + a.id,
          pts: poly, cx: cx, cy: cy,
          t: (ar && ar.t) || aSec.t || a.t || 0.12,
          loadMode: (ar && ar.loadMode) || slLoadMode,
          loads: (ar && ar.loads) || null,
          fixedEdges: (ar && ar.fixedEdges) || null,
          r: ar, pi: planInfoOfSlab(ar), ok: ar ? !!ar.ok : true,
          ctrlStory: storyName
        });
      } else if (dz > 0.25 && Math.abs(zMax - zElev) <= tol) {
        var topPts = pts.filter(function (p) { return Math.abs(nodeZ(p) - zMax) <= tol; });
        if (topPts.length < 2) { topPts = pts; }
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
    var unsafeCount = 0, unsafeSlabCount = 0;
    beams.forEach(function (x) { if (!x.ok) { unsafeCount++; } });
    columns.forEach(function (x) { if (!x.ok) { unsafeCount++; } });
    walls.forEach(function (x) { if (!x.ok) { unsafeCount++; } });
    slabs.forEach(function (x) { if (!x.ok) { unsafeCount++; unsafeSlabCount++; } });
    joints.forEach(function (x) { if (!x.ok) { unsafeCount++; } });

    var edgeMembersScene = [];
    if (designRes && Array.isArray(designRes.edgeMembers)) {
      designRes.edgeMembers.forEach(function (em) {
        if (!em || Math.abs(num(em.zTop, zElev) - zElev) > tol) { return; }
        edgeMembersScene.push(em);
      });
    }
    var piersScene = [];
    if (designRes && Array.isArray(designRes.wallPiers)) {
      designRes.wallPiers.forEach(function (wp) {
        if (!wp || Math.abs(num(wp.zTop != null ? wp.zTop : zElev, zElev) - zElev) > tol) { return; }
        piersScene.push(wp);
      });
    }

    var compositeGroupsScene = [];
    if (designRes && Array.isArray(designRes.compositeGroups)) {
      designRes.compositeGroups.forEach(function (cg) {
        if (!cg || !storyObj || cg.storyNo !== storyObj.storyNo) { return; }
        compositeGroupsScene.push(cg);
      });
    }

    var scene = {
      source: "model",
      hasDesign: !!designRes,
      storyNo: storyObj ? storyObj.storyNo : 1,
      storyId: storyObj ? storyObj.storyId : "L1",
      storyName: storyName,
      zElev: zElev,
      isEnvelope: false,
      gridLines: opts.gridLines || [],
      beams: beams, columns: columns, upperColumns: upperColumns, walls: walls,
      edgeMembers: edgeMembersScene, piers: piersScene, compositeGroups: compositeGroupsScene,
      slabs: slabs, joints: joints,
      bounds: { minX: minX, maxX: maxX, minY: minY, maxY: maxY },
      stats: {
        beams: beams.length,
        coupling: beams.filter(function (b) { return b.isCoupling; }).length,
        columns: columns.length,
        upperColumns: upperColumns.length,
        walls: walls.length,
        slabs: slabs.length,
        joints: joints.length,
        unsafeCount: unsafeCount,
        unsafeSlabCount: unsafeSlabCount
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
    pi.asCorner1Cm2 = Math.max(dPi.asCorner1Cm2 || 0, sPi.asCorner1Cm2 || 0);
    pi.asSideCm2 = Math.max(dPi.asSideCm2 || 0, sPi.asSideCm2 || 0);
    pi.asSideXCm2 = Math.max(dPi.asSideXCm2 || 0, sPi.asSideXCm2 || 0);
    pi.asSideYCm2 = Math.max(dPi.asSideYCm2 || 0, sPi.asSideYCm2 || 0);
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

  function mergeSlabEnv(dst, src) {
    if (!dst) { return Object.assign({}, src); }
    var dPi = dst.pi || {}, sPi = src.pi || {};
    var dEta = dPi.maxEta || 0, sEta = sPi.maxEta || 0;
    var sWorse = (!src.ok && dst.ok) || (sEta > dEta);
    var out = Object.assign({}, sWorse ? src : dst);
    out.ok = dst.ok && src.ok;
    if (dst.pi && src.pi) {
      var pi = Object.assign({}, out.pi);
      ["asXcm2m", "asYcm2m", "asBotXcm2m", "asBotYcm2m", "asTopLcm2m", "asTopRcm2m", "asTopBcm2m", "asTopTcm2m", "punchRatio", "maxEta"].forEach(function (k) {
        pi[k] = Math.max(num(dPi[k], 0), num(sPi[k], 0));
      });
      out.pi = pi;
    }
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

  function appendClassicYjkSlabs(scene, sf, hasDesignRes) {
    if (!sf || !Array.isArray(sf.slabs)) { return; }
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var existSet = {};
    (scene.slabs || []).forEach(function (sl) { existSet[ptKey1(sl.cx, sl.cy)] = true; });
    var addedStart = scene.slabs.length;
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
        mat: sl.mat || { label: "C30" },
        loadMode: sl.loadMode || "twoWay",
        isOpening: !!sl.isOpening,
        loads: sl.loads || { D: -5, L: -2 },
        r: null, pi: null, ok: true,
        ctrlStory: scene.storyName
      });
    });

    // 全层所有楼板统一判定四边连续性，并为经典导荷板执行 GB 50010 双向/单向板全量配筋设计
    var fixedList = detectSlabFixedEdges(scene.slabs);
    var canDesign = !!(hasDesignRes && global.FrameDesign && typeof global.FrameDesign.designClassicSlab === "function");
    for (var i = 0; i < scene.slabs.length; i++) {
      var item = scene.slabs[i];
      item.fixedEdges = fixedList[i];
      if (i >= addedStart && canDesign) {
        var sRes = global.FrameDesign.designClassicSlab({
          pts: item.pts, t: item.t, mat: item.mat,
          loadMode: item.loadMode, loads: item.loads,
          fixedEdges: item.fixedEdges
        });
        item.r = sRes;
        item.pi = sRes ? sRes.planInfo : null;
        item.ok = sRes ? !!sRes.ok : true;
        if (!item.ok) {
          scene.stats.unsafeCount = (scene.stats.unsafeCount || 0) + 1;
          scene.stats.unsafeSlabCount = (scene.stats.unsafeSlabCount || 0) + 1;
        }
      }
    }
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
      var bMap = {}, cMap = {}, ucMap = {}, wMap = {}, sMap = {}, jMap = {};
      var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      var envEdgeMap = {};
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
        (sub.upperColumns || []).forEach(function (c) { var k = ptKey1(c.x, c.y); ucMap[k] = mergeColEnv(ucMap[k], c); });
        sub.walls.forEach(function (w) { var k = posKey2(w.x1, w.y1, w.x2, w.y2); wMap[k] = mergeWallEnv(wMap[k], w); });
        (sub.edgeMembers || []).forEach(function (em) {
          var k = ptKey1(em.x, em.y);
          if (!envEdgeMap[k] || (em.asNeedCm2 || 0) > (envEdgeMap[k].asNeedCm2 || 0)) { envEdgeMap[k] = em; }
        });
        sub.slabs.forEach(function (s) { var k = ptKey1(s.cx, s.cy); sMap[k] = mergeSlabEnv(sMap[k], s); });
        sub.joints.forEach(function (j) { var k = ptKey1(j.x, j.y); jMap[k] = mergeSimpleEnv(jMap[k], j); });
      });
      var sfObj = (proj && proj.stdFloors || []).filter(function (f) { return f.id === sfId; })[0] || (proj && proj.stdFloors && proj.stdFloors[0]);
      var beams = Object.keys(bMap).map(function (k) { return bMap[k]; });
      var columns = Object.keys(cMap).map(function (k) { return cMap[k]; });
      var upperColumns = Object.keys(ucMap).map(function (k) { return ucMap[k]; });
      var walls = Object.keys(wMap).map(function (k) { return wMap[k]; });
      var slabs = Object.keys(sMap).map(function (k) { return sMap[k]; });
      var joints = Object.keys(jMap).map(function (k) { return jMap[k]; });
      var unsafe = 0, unsafeSlabs = 0;
      beams.concat(columns, walls, slabs, joints).forEach(function (x) { if (!x.ok) { unsafe++; } });
      slabs.forEach(function (x) { if (!x.ok) { unsafeSlabs++; } });
      var envScene = {
        source: "yjk",
        hasDesign: !!designRes,
        storyNo: 0, storyId: "ENV:" + (sfId || "ALL"),
        storyName: (sfObj ? sfObj.name : "标准层") + "（" + matched.map(function (s) { return s.name; }).join("/") + " 包络）",
        zElev: matched[0].topElev,
        isEnvelope: true,
        gridLines: gridLines,
        beams: beams, columns: columns, upperColumns: upperColumns, walls: walls,
        edgeMembers: Object.keys(envEdgeMap).map(function (k) { return envEdgeMap[k]; }),
        slabs: slabs, joints: joints,
        bounds: isFinite(minX) ? { minX: minX, maxX: maxX, minY: minY, maxY: maxY } : { minX: 0, maxX: 12, minY: 0, maxY: 12 },
        stats: {
          beams: beams.length, coupling: beams.filter(function (b) { return b.isCoupling; }).length,
          columns: columns.length, upperColumns: upperColumns.length, walls: walls.length, slabs: slabs.length, joints: joints.length,
          unsafeCount: unsafe, unsafeSlabCount: unsafeSlabs
        }
      };
      appendClassicYjkSlabs(envScene, sfObj, !!designRes);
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
    appendClassicYjkSlabs(sc, sfForSt, !!designRes);
    return sc;
  }

  /* ---------------- 7. YJK 标准文本格式化（覆盖 rebar / real / crack / info 四模式） ---------------- */

  function secDimLabel(sec, defB, defH) {
    var s = sec || {};
    var t = s.type || "rect";
    if (t === "pipe") { return "D" + Math.round(num(s.d, 0.219) * 1000) + "×" + Math.round(num(s.t, 0.008) * 1000); }
    if (t === "box") { return "□" + Math.round(num(s.h, defH || 0.4) * 1000) + "×" + Math.round(num(s.b, defB || 0.4) * 1000) + "×" + Math.round(num(s.tw || s.t, 0.01) * 1000); }
    if (t === "I") { return "H" + Math.round(num(s.h, defH || 0.4) * 1000) + "×" + Math.round(num(s.b, defB || 0.2) * 1000); }
    if (t === "circle") { return "D" + Math.round(num(s.d, defB || 0.4) * 1000); }
    return Math.round(num(s.b, defB || 0.25) * 1000) + "×" + Math.round(num(s.h, defH || 0.5) * 1000);
  }

  // 钢构件「计算长度」模式文本（面内/面外 l0，括号内 μ）；仅 effLenMode（钢结构项目）下 mode==="real" 生效
  function steelEffLenPair(pi) {
    if (!pi || !isFinite(pi.effLenIn)) { return null; }
    var inTxt = "面内 " + fx(pi.effLenIn, 2) + "m(" + fx(num(pi.effLenMuX, 1), 2) + ")";
    var outTxt = isFinite(pi.effLenOut) && pi.effLenOut > 0
      ? ("面外 " + fx(pi.effLenOut, 2) + "m(" + fx(num(pi.effLenMuY, 1), 2) + ")")
      : "面外 —";
    return [inTxt, outTxt];
  }

  function resolveBeamPingfa(b, isEnv) {
    var pi = b.pi || {}, r = b.r || {};
    var suf = (isEnv && b.ctrlStory) ? ("@" + b.ctrlStory) : "";
    var isCpl = !!(b.isCoupling || pi.isCoupling);
    var dim = secDimLabel(b.sec, 0.25, 0.5);
    var code = (isCpl ? "LL" : "KL") + (b.memberId != null ? b.memberId : "");
    var pf = pi.pingfa || r.pingfa || null;
    if (pf) {
      var waistEff = (pi.waistText != null && pi.waistText !== "") ? pi.waistText : (pf.waist || "");
      var diagEff = (pi.couplingDiag != null && pi.couplingDiag !== "") ? pi.couplingDiag : (pf.diag || "");
      var stirEff = (pi.stirrupText != null && pi.stirrupText !== "" && (!pf.stirrup || pi.stirrupText !== pf.stirrup))
        ? pi.stirrupText : (pf.stirrup || pi.stirrupText || "");
      var extraEff = [waistEff, diagEff].filter(Boolean).join(" ");
      return {
        chainId: pf.chainId || null,
        chainSpanIndex: pf.chainSpanIndex,
        chainSpanCount: pf.chainSpanCount || 0,
        chainRev: !!pf.chainRev,
        chain: pf.chain || null,
        prefix: pf.prefix || (isCpl ? "LL" : "KL"),
        code: pf.code || code,
        dim: pf.dim || dim,
        head: pf.head || (code + " " + dim),
        stirrup: stirEff,
        topCont: pf.topCont || "",
        topContMain: pf.topContMain || pf.topCont || "",
        topErect: pf.topErect || "",
        botCont: pf.botCont || "",
        contLine: pf.contLine || ([pf.topCont, pf.botCont].filter(Boolean).join("; ") || "—"),
        leftTop: pf.leftTop || "",
        midTop: pf.midTop || "",
        rightTop: pf.rightTop || "",
        midBot: pf.midBot || "",
        leftBot: pf.leftBot || "",
        rightBot: pf.rightBot || "",
        waist: waistEff,
        waistOverridden: !!(pi.waistText && pf.waist !== pi.waistText),
        diag: diagEff,
        extraLine: extraEff,
        isCoupling: isCpl,
        checks: pf.checks || null,
        suf: suf
      };
    }
    // 兼容旧快照：从 topBars3 / botBars3 推导平法集中/原位标注
    var tb = pi.topBars3 || [], bb = pi.botBars3 || [];
    var tL = tb[0] || "", tM = tb[1] || tb[0] || "", tR = tb[2] || tb[0] || "";
    var bL = bb[0] || "", bM = bb[1] || bb[0] || "", bR = bb[2] || bb[0] || "";
    var tCont = tM || (r.asRealTop && (r.asRealTop.shortText || r.asRealTop.text)) || "";
    var bCont = bL || (r.asRealBot && (r.asRealBot.shortText || r.asRealBot.text)) || "";
    var leftTop = (tL && tCont && tL !== tCont) ? tL : "";
    var rightTop = (tR && tCont && tR !== tCont) ? tR : "";
    var midBot = (bM && bCont && bM !== bCont) ? bM : "";
    var leftBot = (bL && bCont && bL !== bCont) ? bL : "";
    var rightBot = (bR && bCont && bR !== bCont) ? bR : "";
    var waist = pi.waistText || "";
    var diag = pi.couplingDiag || "";
    return {
      code: code,
      dim: dim,
      head: code + " " + dim,
      stirrup: pi.stirrupText || "",
      topCont: tCont,
      botCont: bCont,
      contLine: (tCont && bCont) ? (tCont + "; " + bCont) : (tCont || bCont || "—"),
      leftTop: leftTop,
      midTop: "",
      rightTop: rightTop,
      midBot: midBot,
      leftBot: leftBot,
      rightBot: rightBot,
      waist: waist,
      diag: diag,
      extraLine: [waist, diag].filter(Boolean).join(" "),
      isCoupling: isCpl,
      suf: suf
    };
  }

  /* ---------------- 7A. 22G101-1 连续梁跨数识别与完整平法表示算法 ---------------- */

  function parseBarAreaMm2(txt) {
    if (!txt) { return 0; }
    if (global.FrameDesign && typeof global.FrameDesign.parsePingfaBarExpr === "function") {
      return global.FrameDesign.parsePingfaBarExpr(txt).mainArea;
    }
    var s = String(txt).replace(/\(\s*\d+\s*[ΦφCcAaBbDd]\s*\d+\s*\)/g, "").replace(/\(\s*-\s*\d+\s*\)/g, "").replace(/\s+\d+(?:\/\d+)+\s*$/, "");
    var re = /(\d+)\s*[ΦφCcAaBbDd]\s*(\d+)/g, m, area = 0;
    while ((m = re.exec(s)) !== null) {
      var n = Number(m[1]), d = Number(m[2]);
      if (isFinite(n) && isFinite(d) && n > 0 && d > 0) { area += n * Math.PI * d * d * 0.25; }
    }
    return area;
  }

  function ptToSegDist2D(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) { return Math.hypot(px - ax, py - ay); }
    var t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function modeString(arr) {
    var cnt = {}, best = "", bestC = 0;
    for (var i = 0; i < arr.length; i++) {
      var s = arr[i];
      if (!s) { continue; }
      cnt[s] = (cnt[s] || 0) + 1;
      if (cnt[s] > bestC) { bestC = cnt[s]; best = s; }
    }
    return best;
  }

  function beamSecWH(b) {
    var s = b && b.sec || {};
    return {
      b: num(s.b || s.d, 0.3),
      h: num(s.h || s.d, 0.5)
    };
  }

  function groupContinuousBeams(scene) {
    var rawBeams = (scene && scene.beams) || [];
    var cols = (scene && scene.columns) || [];
    var walls = (scene && scene.walls) || [];
    var isEnv = !!(scene && scene.isEnvelope);

    var rcBeams = [];
    rawBeams.forEach(function (b, idx) {
      if (!b || (b.pi && b.pi.kind === "steel")) { return; }
      var dx = b.x2 - b.x1, dy = b.y2 - b.y1;
      var L = Math.hypot(dx, dy);
      if (L < 0.05) { return; }
      rcBeams.push({
        idx: idx, beam: b,
        x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2,
        ux: dx / L, uy: dy / L, lenM: L,
        wh: beamSecWH(b),
        isCoupling: !!(b.isCoupling || (b.pi && b.pi.isCoupling)),
        pf: resolveBeamPingfa(b, isEnv)
      });
    });

    var END_TOL = 0.18;
    var COS_COLLINEAR = Math.cos(8 * Math.PI / 180); // 共线容差 8°
    var COS_CROSS = Math.cos(25 * Math.PI / 180);    // 交叉次梁支座最小夹角 25°

    function hasPrimarySupport(px, py) {
      for (var i = 0; i < cols.length; i++) {
        var c = cols[i];
        var cs = c.sec || {};
        var rad = Math.max(0.45, Math.max(num(cs.b || cs.d, 0.5), num(cs.h || cs.d, 0.5)) * 0.65);
        if (Math.hypot(px - c.x, py - c.y) <= rad) { return true; }
      }
      for (var j = 0; j < walls.length; j++) {
        var w = walls[j];
        var wTol = Math.max(0.35, num(w.t, 0.25) * 0.8 + 0.15);
        if (ptToSegDist2D(px, py, w.x1, w.y1, w.x2, w.y2) <= wTol) { return true; }
      }
      return false;
    }

    function hasBeamSupport(px, py, ux, uy, memberIdsSet) {
      for (var i = 0; i < rcBeams.length; i++) {
        var ob = rcBeams[i];
        if (memberIdsSet[ob.idx]) { continue; }
        var dot = Math.abs(ux * ob.ux + uy * ob.uy);
        if (dot > COS_CROSS) { continue; } // 近似平行的不算交叉支座
        if (ptToSegDist2D(px, py, ob.x1, ob.y1, ob.x2, ob.y2) <= END_TOL) { return true; }
      }
      return false;
    }

    // 1. 共线同截面连跨归并
    var used = {};
    var chains = [];

    function findNextNeighbor(px, py, dirX, dirY, refRec) {
      var best = null, bestDot = COS_COLLINEAR;
      for (var i = 0; i < rcBeams.length; i++) {
        var cand = rcBeams[i];
        if (used[cand.idx]) { continue; }
        if (cand.isCoupling !== refRec.isCoupling) { continue; }
        if (Math.abs(cand.wh.b - refRec.wh.b) > 0.055 || Math.abs(cand.wh.h - refRec.wh.h) > 0.155) { continue; }
        var d1 = Math.hypot(cand.x1 - px, cand.y1 - py);
        var d2 = Math.hypot(cand.x2 - px, cand.y2 - py);
        if (d1 <= END_TOL) {
          var dot1 = dirX * cand.ux + dirY * cand.uy;
          if (dot1 >= bestDot) { bestDot = dot1; best = { rec: cand, rev: false }; }
        } else if (d2 <= END_TOL) {
          var dot2 = dirX * (-cand.ux) + dirY * (-cand.uy);
          if (dot2 >= bestDot) { bestDot = dot2; best = { rec: cand, rev: true }; }
        }
      }
      return best;
    }

    for (var ri = 0; ri < rcBeams.length; ri++) {
      var seed = rcBeams[ri];
      if (used[seed.idx]) { continue; }
      used[seed.idx] = true;
      var run = [{ rec: seed, rev: false }];

      // 正向延伸
      while (true) {
        var tail = run[run.length - 1];
        var tx = tail.rev ? tail.rec.x1 : tail.rec.x2;
        var ty = tail.rev ? tail.rec.y1 : tail.rec.y2;
        var tdx = tail.rev ? -tail.rec.ux : tail.rec.ux;
        var tdy = tail.rev ? -tail.rec.uy : tail.rec.uy;
        var nxt = findNextNeighbor(tx, ty, tdx, tdy, seed);
        if (!nxt) { break; }
        used[nxt.rec.idx] = true;
        run.push(nxt);
      }
      // 反向延伸
      while (true) {
        var head = run[0];
        var hx = head.rev ? head.rec.x2 : head.rec.x1;
        var hy = head.rev ? head.rec.y2 : head.rec.y1;
        var hdx = head.rev ? tailOrHeadUx(head) : -head.rec.ux;
        var hdy = head.rev ? tailOrHeadUy(head) : -head.rec.uy;
        var prv = findNextNeighbor(hx, hy, hdx, hdy, seed);
        if (!prv) { break; }
        used[prv.rec.idx] = true;
        // 反向找到的段朝反向延伸，需要翻转使其沿正向排列
        run.unshift({ rec: prv.rec, rev: !prv.rev });
      }

      // 统一按平法阅读方向排序：水平左→右，竖直下→上
      var sx0 = run[0].rev ? run[0].rec.x2 : run[0].rec.x1;
      var sy0 = run[0].rev ? run[0].rec.y2 : run[0].rec.y1;
      var ex0 = run[run.length - 1].rev ? run[run.length - 1].rec.x1 : run[run.length - 1].rec.x2;
      var ey0 = run[run.length - 1].rev ? run[run.length - 1].rec.y1 : run[run.length - 1].rec.y2;
      var isHoriz = Math.abs(ex0 - sx0) >= Math.abs(ey0 - sy0);
      var shouldReverse = isHoriz ? (ex0 < sx0 - 1e-4) : (ey0 < sy0 - 1e-4);
      if (shouldReverse) {
        run.reverse();
        run = run.map(function (it) { return { rec: it.rec, rev: !it.rev }; });
      }

      var spans = run.map(function (it) {
        return {
          idx: it.rec.idx,
          beam: it.rec.beam,
          x1: it.rev ? it.rec.x2 : it.rec.x1,
          y1: it.rev ? it.rec.y2 : it.rec.y1,
          x2: it.rev ? it.rec.x1 : it.rec.x2,
          y2: it.rev ? it.rec.y1 : it.rec.y2,
          lenM: it.rec.lenM,
          rev: it.rev,
          pf: it.rec.pf
        };
      });

      var cx1 = spans[0].x1, cy1 = spans[0].y1;
      var cx2 = spans[spans.length - 1].x2, cy2 = spans[spans.length - 1].y2;
      var cLen = Math.hypot(cx2 - cx1, cy2 - cy1) || 1;
      var cux = (cx2 - cx1) / cLen, cuy = (cy2 - cy1) / cLen;
      var idSet = {};
      spans.forEach(function (sp) { idSet[sp.idx] = true; });

      // 2. 支座节点识别（柱/墙主支座 + 交叉梁次支座）与悬挑判定
      var verts = [{ x: spans[0].x1, y: spans[0].y1 }];
      for (var si = 0; si < spans.length; si++) {
        verts.push({ x: spans[si].x2, y: spans[si].y2 });
      }
      var hasPri = verts.map(function (v) { return hasPrimarySupport(v.x, v.y); });
      var hasAny = verts.map(function (v, vi) { return hasPri[vi] || hasBeamSupport(v.x, v.y, cux, cuy, idSet); });
      var nSpans = spans.length;
      var leftCant = (nSpans >= 2 && !hasAny[0] && hasAny[1]);
      var rightCant = (nSpans >= 2 && !hasAny[nSpans] && hasAny[nSpans - 1]);
      var singleCant = (nSpans === 1 && hasAny[0] !== hasAny[1]);
      var nPri = hasPri.filter(Boolean).length;
      var prefix = seed.isCoupling ? "LL" : (singleCant ? "XL" : (nPri >= 2 ? "KL" : "L"));
      var nCant = (leftCant ? 1 : 0) + (rightCant ? 1 : 0) + (singleCant ? 1 : 0);
      var nMain = Math.max(0, nSpans - nCant);
      var cantSuffix = nCant === 1 ? "A" : (nCant >= 2 ? "B" : "");
      var spanTag = (prefix === "XL") ? "" : ("(" + nMain + cantSuffix + ")");

      chains.push({
        prefix: prefix,
        spanTag: spanTag,
        nMain: nMain,
        nCant: nCant,
        leftCant: leftCant,
        rightCant: rightCant,
        singleCant: singleCant,
        isHoriz: isHoriz,
        isCoupling: seed.isCoupling,
        dim: spans[0].pf.dim || secDimLabel(seed.beam.sec, 0.3, 0.5),
        x1: cx1, y1: cy1, x2: cx2, y2: cy2,
        totalLenM: cLen,
        spans: spans,
        verts: verts,
        hasPri: hasPri,
        hasAny: hasAny
      });
    }

    function tailOrHeadUx(h) { return h.rec.ux; }
    function tailOrHeadUy(h) { return h.rec.uy; }

    // 3. 按规范习惯稳定编号：KL → L → XL → LL；水平先于竖直，由上至下/由左至右
    var typeRank = { KL: 0, L: 1, XL: 2, LL: 3 };
    chains.sort(function (a, b) {
      if (typeRank[a.prefix] !== typeRank[b.prefix]) { return typeRank[a.prefix] - typeRank[b.prefix]; }
      if (a.isHoriz !== b.isHoriz) { return a.isHoriz ? -1 : 1; }
      if (a.isHoriz) {
        if (Math.abs(a.y1 - b.y1) > 0.2) { return b.y1 - a.y1; }
        return a.x1 - b.x1;
      }
      if (Math.abs(a.x1 - b.x1) > 0.2) { return a.x1 - b.x1; }
      return a.y1 - b.y1;
    });

    var seqByType = { WKL: 0, KL: 0, L: 0, XL: 0, LL: 0 };
    var pathBMergeBucket = [];
    chains.forEach(function (ch) {
      // 检查该连续梁是否已由 design.js 完成全链平法协调选筋（单层模型直接复用精确结果）
      var firstPf = ch.spans[0] && ch.spans[0].pf;
      var samePreChain = !!(firstPf && firstPf.chainId && firstPf.chain &&
        firstPf.chainSpanCount === ch.spans.length &&
        ch.spans.every(function (sp) { return sp.pf && sp.pf.chainId === firstPf.chainId; }));

      // 若为屋面框架梁（design.js 已识别 WKL），沿用 WKL 前缀
      if (samePreChain && firstPf.prefix === "WKL" && ch.prefix === "KL") {
        ch.prefix = "WKL";
      } else if (!samePreChain && ch.prefix === "KL" && ch.spans.every(function (sp) { return sp.pf && sp.pf.prefix === "WKL"; })) {
        ch.prefix = "WKL";
      }

      seqByType[ch.prefix] = (seqByType[ch.prefix] || 0) + 1;
      ch.code = (samePreChain && firstPf.chain.code) ? firstPf.chain.code : (ch.prefix + seqByType[ch.prefix] + ch.spanTag);
      ch.allOk = ch.spans.every(function (sp) { return sp.beam.ok !== false; });

      var envSuf = "";
      if (isEnv) {
        var ctrlSet = ch.spans.map(function (sp) { return sp.beam.ctrlStory || ""; }).filter(Boolean);
        if (ctrlSet.length) { envSuf = "@" + modeString(ctrlSet); }
      }

      // 优先路径 A：直接复用 design.js 全链协调结果（含架立筋、同排搭配、构造腰筋 G/N、支座归并/分侧）
      if (samePreChain) {
        var pre = firstPf.chain;
        var hasWaistOverride = ch.spans.some(function (sp) { return sp.pf && sp.pf.waistOverridden; });
        var cenWaistA = pre.cenWaist || "";
        var spanInSituA = pre.spanInSitu.map(function (x) { return Object.assign({}, x); });
        if (hasWaistOverride) {
          var wArrA = ch.spans.map(function (sp) { return (sp.pf && sp.pf.waist) || ""; }).filter(Boolean);
          cenWaistA = wArrA.length >= Math.max(1, Math.ceil(ch.spans.length * 0.5)) ? modeString(wArrA) : "";
          ch.spans.forEach(function (sp, si) {
            var ovW = (sp.pf && sp.pf.waist && sp.pf.waist !== cenWaistA) ? sp.pf.waist : "";
            spanInSituA[si].waist = ovW;
            spanInSituA[si].extra = [spanInSituA[si].dim, spanInSituA[si].stirrup, ovW].filter(Boolean).join(" ");
          });
        }
        var cenExtraA = [cenWaistA, pre.cenDiag || ""].filter(Boolean).join(" ");
        var centralLinesA = [{ text: ch.code + " " + ch.dim + envSuf, role: "head" }];
        if (pre.cenStirrup) { centralLinesA.push({ text: pre.cenStirrup, role: "stir" }); }
        centralLinesA.push({ text: pre.contLine, role: "cont" });
        if (cenExtraA) { centralLinesA.push({ text: cenExtraA, role: "extra" }); }
        if (pre.cenElev) { centralLinesA.push({ text: pre.cenElev, role: "elev" }); }

        ch.centralLines = centralLinesA;
        ch.cenStirrup = pre.cenStirrup;
        ch.topCont = pre.topCont;
        ch.botCont = pre.botCont;
        ch.contLine = pre.contLine;
        ch.cenExtra = cenExtraA;
        ch.cenElev = pre.cenElev || "";
        ch.supportTops = pre.supportTops.slice();
        ch.supportDetails = (pre.supportDetails || []).map(function (d) { return Object.assign({}, d); });
        ch.spanInSitu = spanInSituA;
        ch.intersections = (pre.intersections || []).slice();
        ch.detailing = pre.detailing || null;
        ch.checks = pre.checks || null;
        ch.mergeGroupId = pre.mergeGroupId || pre.chainId || ch.code;
        ch.mergeCount = pre.mergeCount || 1;
        ch.mergeIndex = pre.mergeIndex || 0;
        ch.isMergedDup = !!pre.isMergedDup;
        ch.mergeMaxDiffPct = pre.mergeMaxDiffPct || 0;
        ch.mergeFactor = pre.mergeFactor != null ? pre.mergeFactor : 0.15;
        ch.mergeEnveloped = !!pre.mergeEnveloped;
        var pfOptsA = (ch.spans[0] && ch.spans[0].beam && ch.spans[0].beam.r && ch.spans[0].beam.r._pingfaOpts) || {};
        ch.compactDup = pfOptsA.mergeCompactDup !== false;
        ch.summary = centralLinesA.map(function (x) { return x.text; }).join("  ");
        return;
      }

      // 优先路径 B：标准层多楼层包络或未预先归并的连续梁，调用 FrameDesign.coordinateBeamChainPingfa 在轻量副本上现场协调选筋
      if (global.FrameDesign && typeof global.FrameDesign.coordinateBeamChainPingfa === "function" &&
          ch.spans.every(function (sp) { return sp.beam && sp.beam.r && Array.isArray(sp.beam.r.zones) && sp.beam.r.zones.length >= 3 && sp.beam.r.geom && sp.beam.r.cc && sp.beam.r.rb; })) {
        try {
          var cloneItems = ch.spans.map(function (sp, si) {
            var srcR = sp.beam.r;
            var rCopy = Object.assign({}, srcR, {
              zones: srcR.zones.map(function (z) {
                return Object.assign({}, z, {
                  top: Object.assign({}, z.top),
                  bot: Object.assign({}, z.bot),
                  shear: Object.assign({}, z.shear)
                });
              })
            });
            var isCantSp = ch.singleCant || (ch.leftCant && si === 0) || (ch.rightCant && si === ch.spans.length - 1);
            var freeTipSide = "";
            if (ch.singleCant) { freeTipSide = !ch.hasAny[0] ? "start" : (!ch.hasAny[1] ? "end" : ""); }
            else if (ch.leftCant && si === 0) { freeTipSide = "start"; }
            else if (ch.rightCant && si === ch.spans.length - 1) { freeTipSide = "end"; }
            return {
              mid: sp.beam.memberId,
              r: rCopy,
              rev: sp.rev,
              lenM: sp.lenM,
              isCantilever: isCantSp,
              freeTipSide: freeTipSide,
              isCoupling: ch.isCoupling,
              isNonFrame: (ch.prefix === "L" || ch.prefix === "XL"),
              hSlab: (srcR.waist && srcR.waist.hw != null) ? Math.max(0, srcR.geom.h - srcR.waist.hw) : 120
            };
          });
          var pfOptsB = (ch.spans[0].beam.r._pingfaOpts) || {};
          var metaB = {
            chainId: "ENV_" + ch.code,
            prefix: ch.prefix,
            code: ch.code,
            spanTag: ch.spanTag,
            leftCant: ch.leftCant,
            rightCant: ch.rightCant,
            singleCant: ch.singleCant,
            isNonFrame: (ch.prefix === "L" || ch.prefix === "XL"),
            pingfaOpts: pfOptsB
          };
          var coordRes = global.FrameDesign.coordinateBeamChainPingfa(cloneItems, metaB);
          if (coordRes) {
            var cenWaistB = coordRes.cenWaist || "";
            var spanInSituB = coordRes.spanInSitu.map(function (x) { return Object.assign({}, x); });
            if (ch.spans.some(function (sp) { return sp.pf && sp.pf.waistOverridden; })) {
              var wArrB = ch.spans.map(function (sp, si) { return (sp.pf && sp.pf.waistOverridden) ? sp.pf.waist : (cloneItems[si].r.waist && cloneItems[si].r.waist.text) || ""; }).filter(Boolean);
              cenWaistB = wArrB.length >= Math.max(1, Math.ceil(ch.spans.length * 0.5)) ? modeString(wArrB) : "";
              ch.spans.forEach(function (sp, si) {
                var wSp = (sp.pf && sp.pf.waistOverridden) ? sp.pf.waist : ((cloneItems[si].r.waist && cloneItems[si].r.waist.text) || "");
                var ovWB = (wSp && wSp !== cenWaistB) ? wSp : "";
                spanInSituB[si].waist = ovWB;
                spanInSituB[si].extra = [spanInSituB[si].dim, spanInSituB[si].stirrup, ovWB].filter(Boolean).join(" ");
              });
            }
            var cenExtraB = [cenWaistB, coordRes.cenDiag || ""].filter(Boolean).join(" ");
            var centralLinesB = [{ text: ch.code + " " + ch.dim + envSuf, role: "head" }];
            if (coordRes.cenStirrup) { centralLinesB.push({ text: coordRes.cenStirrup, role: "stir" }); }
            centralLinesB.push({ text: coordRes.contLine, role: "cont" });
            if (cenExtraB) { centralLinesB.push({ text: cenExtraB, role: "extra" }); }
            if (coordRes.cenElev) { centralLinesB.push({ text: coordRes.cenElev, role: "elev" }); }
            ch.centralLines = centralLinesB;
            ch.cenStirrup = coordRes.cenStirrup;
            ch.topCont = coordRes.topCont;
            ch.botCont = coordRes.botCont;
            ch.contLine = coordRes.contLine;
            ch.cenExtra = cenExtraB;
            ch.cenElev = coordRes.cenElev || "";
            ch.supportTops = coordRes.supportTops;
            ch.supportDetails = coordRes.supportDetails;
            ch.spanInSitu = spanInSituB;
            ch.intersections = coordRes.intersections || [];
            ch.detailing = coordRes.detailing || null;
            ch.checks = coordRes.checks;
            ch.compactDup = pfOptsB.mergeCompactDup !== false;
            ch.summary = centralLinesB.map(function (x) { return x.text; }).join("  ");
            pathBMergeBucket.push({ ch: ch, envSuf: envSuf, items: cloneItems, meta: metaB, chRes: coordRes, pfOpts: pfOptsB });
            return;
          }
        } catch (eCoord) {}
      }

      // 兜底路径 C（旧版无 zones 快照兼容）：众数箍筋、通长上下铁、公共腰筋
      var cenStir = modeString(ch.spans.map(function (sp) { return sp.pf.stirrup; }));
      var topCont = "", topContArea = Infinity;
      var botCont = "", botContArea = Infinity;
      ch.spans.forEach(function (sp) {
        var ta = parseBarAreaMm2(sp.pf.topCont);
        if (sp.pf.topCont && ta < topContArea - 1e-3) { topContArea = ta; topCont = sp.pf.topCont; }
        var ba = parseBarAreaMm2(sp.pf.botCont);
        if (sp.pf.botCont && ba < botContArea - 1e-3) { botContArea = ba; botCont = sp.pf.botCont; }
      });
      if (!isFinite(topContArea)) { topContArea = 0; }
      if (!isFinite(botContArea)) { botContArea = 0; }

      var waistList = ch.spans.map(function (sp) { return sp.pf.waist; }).filter(Boolean);
      var cenWaist = waistList.length >= Math.max(1, Math.ceil(ch.spans.length * 0.5)) ? modeString(waistList) : "";
      var diagList = ch.spans.map(function (sp) { return sp.pf.diag; }).filter(Boolean);
      var cenDiag = diagList.length ? modeString(diagList) : "";
      var cenExtra = [cenWaist, cenDiag].filter(Boolean).join(" ");

      var contLine = (topCont && botCont) ? (topCont + "; " + botCont) : (topCont || botCont || "—");
      var centralLines = [];
      centralLines.push({ text: ch.code + " " + ch.dim + envSuf, role: "head" });
      if (cenStir) { centralLines.push({ text: cenStir, role: "stir" }); }
      centralLines.push({ text: contLine, role: "cont" });
      if (cenExtra) { centralLines.push({ text: cenExtra, role: "extra" }); }

      function getSpanTopAt(sp, side) {
        var rawStart = sp.pf.leftTop || sp.pf.topCont || "";
        var rawEnd = sp.pf.rightTop || sp.pf.topCont || "";
        return (side === "start") ? (sp.rev ? rawEnd : rawStart) : (sp.rev ? rawStart : rawEnd);
      }

      var supportTops = [];
      var supportDetails = [];
      for (var vi = 0; vi <= ch.spans.length; vi++) {
        var lBar = vi > 0 ? getSpanTopAt(ch.spans[vi - 1], "end") : "";
        var rBar = vi < ch.spans.length ? getSpanTopAt(ch.spans[vi], "start") : "";
        var lA = parseBarAreaMm2(lBar), rA = parseBarAreaMm2(rBar);
        var lExtra = lBar && lA > topContArea + 1;
        var rExtra = rBar && rA > topContArea + 1;
        var txt = "";
        if (vi === 0) {
          txt = rExtra ? rBar : "";
        } else if (vi === ch.spans.length) {
          txt = lExtra ? lBar : "";
        } else if (lExtra || rExtra) {
          if (lBar === rBar) { txt = lBar; }
          else if (lExtra && rExtra) { txt = lA >= rA ? lBar : rBar; }
          else { txt = lExtra ? lBar : rBar; }
        }
        supportTops.push(txt);
        supportDetails.push({ merged: true, text: txt, left: txt, right: txt });
      }

      var spanInSitu = ch.spans.map(function (sp) {
        var mt = sp.pf.midTop || "";
        var mtA = parseBarAreaMm2(mt);
        var midTop = (mt && mtA > topContArea + 1) ? mt : "";
        var mb = sp.pf.midBot || sp.pf.botCont || "";
        var mbA = parseBarAreaMm2(mb);
        var midBot = (mb && mbA > botContArea + 1) ? mb : "";
        var ovStir = (sp.pf.stirrup && sp.pf.stirrup !== cenStir) ? sp.pf.stirrup : "";
        var ovWaist = (sp.pf.waist && sp.pf.waist !== cenWaist) ? sp.pf.waist : "";
        return {
          midTop: midTop,
          midBot: midBot,
          extra: [ovStir, ovWaist].filter(Boolean).join(" ")
        };
      });

      ch.centralLines = centralLines;
      ch.cenStirrup = cenStir;
      ch.topCont = topCont;
      ch.botCont = botCont;
      ch.contLine = contLine;
      ch.cenExtra = cenExtra;
      ch.supportTops = supportTops;
      ch.supportDetails = supportDetails;
      ch.spanInSitu = spanInSitu;
      ch.summary = centralLines.map(function (x) { return x.text; }).join("  ");
    });

    // 标准层多楼层包络路径 B：执行同层 YJK 梁归并编号与归并系数包络重选筋
    if (pathBMergeBucket.length && pathBMergeBucket.length === chains.length &&
        global.FrameDesign && typeof global.FrameDesign.mergeBeamChainEntries === "function") {
      try {
        var pfOptsEnv = pathBMergeBucket[0].pfOpts || {};
        var mergedB = global.FrameDesign.mergeBeamChainEntries(pathBMergeBucket, pfOptsEnv, "ENV");
        if (mergedB && mergedB.length === pathBMergeBucket.length) {
          pathBMergeBucket.forEach(function (bk, bi) {
            var ch = bk.ch, mRes = mergedB[bi];
            if (!mRes) { return; }
            ch.code = mRes.code;
            ch.cenStirrup = mRes.cenStirrup;
            ch.topCont = mRes.topCont;
            ch.botCont = mRes.botCont;
            ch.contLine = mRes.contLine;
            ch.cenExtra = mRes.cenExtra;
            ch.cenElev = mRes.cenElev || "";
            ch.supportTops = mRes.supportTops;
            ch.supportDetails = mRes.supportDetails;
            ch.spanInSitu = mRes.spanInSitu;
            ch.detailing = mRes.detailing || ch.detailing;
            ch.checks = mRes.checks || ch.checks;
            ch.mergeGroupId = mRes.mergeGroupId;
            ch.mergeCount = mRes.mergeCount || 1;
            ch.mergeIndex = mRes.mergeIndex || 0;
            ch.isMergedDup = !!mRes.isMergedDup;
            ch.mergeMaxDiffPct = mRes.mergeMaxDiffPct || 0;
            ch.mergeFactor = mRes.mergeFactor;
            ch.mergeEnveloped = !!mRes.mergeEnveloped;
            var clM = [{ text: ch.code + " " + ch.dim + bk.envSuf, role: "head" }];
            if (mRes.cenStirrup) { clM.push({ text: mRes.cenStirrup, role: "stir" }); }
            clM.push({ text: mRes.contLine, role: "cont" });
            if (mRes.cenExtra) { clM.push({ text: mRes.cenExtra, role: "extra" }); }
            if (mRes.cenElev) { clM.push({ text: mRes.cenElev, role: "elev" }); }
            ch.centralLines = clM;
            ch.summary = clM.map(function (x) { return x.text; }).join("  ");
          });
        }
      } catch (eMergeB) {}
    }

    return chains;
  }

  function formatBeamTexts(b, mode, isEnv, lenMode) {
    var pi = b.pi, r = b.r;
    var suf = (isEnv && b.ctrlStory) ? ("@" + b.ctrlStory) : "";
    if (mode === "section") {
      return { top: [secDimLabel(b.sec, 0.25, 0.5)], bot: [], outer: "" };
    }
    if (mode === "uc") {
      return { top: [], bot: [], outer: "" };
    }
    if (mode === "crack_only") {
      if (!r || !pi || pi.kind === "steel") { return { top: [], bot: [], outer: "" }; }
      return { top: ["w=" + fx(pi.crack, 2) + "/" + fx(pi.crackAllow, 2)], bot: [], outer: "" };
    }
    if (mode === "defl") {
      if (!r || !pi || pi.kind === "steel") { return { top: [], bot: [], outer: "" }; }
      return { top: ["f=" + fx(pi.defl, 1) + "/" + fx(pi.deflAllow, 1)], bot: [], outer: "" };
    }
    if (!r || !pi) { return { top: [b.label + "（未设计）"], bot: [], outer: "" }; }
    if (pi.kind === "steel") {
      var lenPairB = (mode === "real" && lenMode) ? steelEffLenPair(pi) : null;
      if (lenPairB) {
        return { top: [lenPairB[0]], bot: [lenPairB[1]], outer: "" };
      }
      var sStr = pi.strLabel || ("强" + fx(num(pi.etaStrength, pi.eta), 2));
      var sTop = pi.stabLabel || pi.label || ("稳" + fx(num(pi.etaStab, pi.eta), 2));
      var sBot = pi.lamLabel || "";
      if (mode === "info") {
        var stTag = b.ok ? ("✔ " + sStr + " " + sTop) : ("✘ " + ((pi.failTags && pi.failTags.length) ? pi.failTags.join("/") : "超限") + " " + sStr + " " + (pi.stabShort || sTop));
        return { top: [stTag + suf], bot: sBot ? [sBot] : [], outer: "" };
      }
      return { top: [sStr + " " + sTop + suf], bot: sBot ? [sBot] : [], outer: "" };
    }
    if (mode === "info") {
      var tag = b.ok ? ("✔ η=" + fx(pi.maxEta, 2)) : ("✘ " + ((pi.failTags && pi.failTags.length) ? pi.failTags.join("/") : "超限"));
      return { top: [(pi.isCoupling ? "LL " : "") + tag + suf], bot: [], outer: "" };
    }
    if (mode === "crack") {
      return {
        top: ["f=" + fx(pi.defl, 1) + "/" + fx(pi.deflAllow, 1)],
        bot: ["w=" + fx(pi.crack, 2) + "/" + fx(pi.crackAllow, 2)],
        outer: ""
      };
    }
    if (mode === "real") {
      var tb = pi.topBars3 || [], bb = pi.botBars3 || [];
      var topArr = tb.length === 3 ? tb : [(r.asRealTop && r.asRealTop.text) || "—"];
      var botArr = bb.length === 3 ? bb : [(r.asRealBot && (r.asRealBot.shortText || r.asRealBot.text)) || "—"];
      var outParts = [];
      if (pi.isCoupling) { outParts.push("LL"); }
      if (pi.stirrupText) { outParts.push(pi.stirrupText); }
      if (pi.waistText) { outParts.push(pi.waistText); }
      if (pi.couplingDiag) { outParts.push(pi.couplingDiag); }
      return { top: topArr, bot: botArr, outer: outParts.join(" ") + suf };
    }
    // 默认 rebar（YJK 计算配筋简图 cm²）：
    // 上排（梁上/左）始终完整 3 个数：左支座、跨中、右支座
    // 下排第 1 行（梁下/右）始终完整 3 个数：左支座、跨中、右支座（绝不折叠省略）
    // 下排第 2 行（梁下/右外侧居中）：箍筋 G加密-非加密 + 受扭纵筋 N + 连梁 LL
    var t3 = pi.asTop3Cm2 || [0, 0, 0], b3 = pi.asBot3Cm2 || [0, 0, 0];
    var topVals = t3.map(function (v) { return fx(v, 1); });
    var botVals = b3.map(function (v) { return fx(v, 1); });
    var oParts = [];
    if (pi.isCoupling) { oParts.push("LL v=" + fx(pi.couplingRatio, 2)); }
    if (pi.gText) { oParts.push(pi.gText); }
    if (pi.torsionCm2 > 0) { oParts.push("N" + fx(pi.torsionCm2, 1)); }
    if (pi.couplingDiag) { oParts.push("斜筋"); }
    return { top: topVals, bot: botVals, outer: oParts.join(" ") + suf };
  }

  function formatColumnLines(c, mode, isEnv, lenMode) {
    var pi = c.pi, r = c.r;
    var suf = (isEnv && c.ctrlStory) ? ("@" + c.ctrlStory) : "";
    if (mode === "section") { return [secDimLabel(c.sec, 0.4, 0.4)]; }
    if (mode === "crack_only" || mode === "defl") { return []; }
    if (!r || !pi) { return [c.label + "（未设计）"]; }
    if (pi.kind === "steel") {
      var lenPairC = (mode === "real" && lenMode) ? steelEffLenPair(pi) : null;
      if (lenPairC) { return [lenPairC[0], lenPairC[1]]; }
      var cStr = pi.strLabel || ("强" + fx(num(pi.etaStrength, pi.eta), 2));
      var cStab = pi.stabLabel || pi.stabShort || pi.label || ("稳" + fx(num(pi.etaStab, pi.eta), 2));
      var cLam = pi.lamLabel || "";
      if (mode === "info") {
        var l1 = c.ok ? (cStr + " " + cStab + suf) : ("✘ " + ((pi.failTags && pi.failTags.length) ? pi.failTags.join("/") : "超限") + suf);
        var l2 = (c.ok ? "" : (cStr + " " + cStab + " ")) + cLam;
        return l2.trim() ? [l1, l2.trim()] : [l1];
      }
      return cLam ? [cStr + " " + cStab + suf, cLam] : [cStr + " " + cStab + suf];
    }
    if (mode === "info") {
      if (!c.ok) { return ["✘ " + ((pi.failTags && pi.failTags.length) ? pi.failTags.join("/") : "超限") + suf, "Uc=" + fx(pi.muN, 2) + " η=" + fx(pi.etaPmm, 2)]; }
      return ["Uc=" + fx(pi.muN, 2) + " η=" + fx(pi.etaPmm, 2) + suf];
    }
    if (mode === "uc") { return ["Uc=" + fx(pi.muN, 2)]; }
    if (mode === "crack") { return ["Uc=" + fx(pi.muN, 2) + "/" + fx(pi.muNLim, 2)]; }
    if (mode === "real") {
      return [
        "角" + (pi.cornerText || "—") + " 边" + (pi.sideText || "—") + suf,
        (pi.stirrupText || "") + " Uc=" + fx(pi.muN, 2)
      ];
    }
    // YJK 柱配筋简图标准紧凑双行：
    // 第 1 行：Uc=轴压比 + B/H 单边纵筋（或总纵筋 As）
    // 第 2 行：角=单根角筋面积 + G加密-非加密（cm²/100mm）
    var hasBH = (pi.asSideXCm2 > 0 || pi.asSideCm2 > 0);
    var bx = num(pi.asSideXCm2, pi.asSideCm2), hy = num(pi.asSideYCm2, bx);
    var sideStr = hasBH ? ("B" + fx(bx, 1) + "/H" + fx(hy, 1)) : ("As=" + fx(pi.asTotCm2, 1));
    var line1 = "Uc=" + fx(pi.muN, 2) + " " + sideStr + suf;
    var cor1 = num(pi.asCorner1Cm2, num(pi.asCornerCm2, 0) / 4);
    var parts2 = [];
    if (cor1 > 0) { parts2.push("角" + fx(cor1, 1)); }
    if (pi.gText) { parts2.push(pi.gText); }
    var line2 = parts2.length ? parts2.join(" ") : ("As=" + fx(pi.asTotCm2, 1));
    return [line1, line2];
  }

  function formatWallTexts(w, mode, hasEdgeMembers) {
    var pi = w.pi;
    if (mode === "section") { return { mid: "t=" + Math.round(num(w.t, 0.25) * 1000), edge: "" }; }
    if (mode === "crack_only" || mode === "defl") { return { mid: "", edge: "" }; }
    if (!pi) { return { mid: "墙 t=" + Math.round(w.t * 1000), edge: "" }; }
    if (mode === "uc") {
      var lim = num(pi.muNLim, 0.6);
      var overU = num(pi.muN, 0) > lim + 1e-6;
      return {
        mid: (overU ? "✘" : "") + "Uc=" + fx(pi.muN, 2) + (overU ? (">" + fx(lim, 2)) : (" (t=" + Math.round(num(w.t, 0.25) * 1000) + ")")),
        edge: ""
      };
    }
    if (mode === "info") {
      var etaW = num(pi.maxEta, 0);
      return {
        mid: w.ok ? ("✔ η=" + fx(etaW, 2) + " Uc=" + fx(pi.muN, 2)) : ("✘ " + ((pi.failTags && pi.failTags.join("/")) || "墙超限")),
        edge: pi.edgeCode || pi.edgeTag || ""
      };
    }
    if (mode === "real") {
      return {
        mid: "H " + (pi.horizText || "—"),
        edge: "V " + (pi.vertText || "—")
      };
    }
    // YJK 剪力墙配筋简图：线上 AsL-H Ash-AsR（构造控制时标 0-H Ash），线下 V Asv (ρsv%)
    var lineTop = pi.yjkLine1 || ("Q " + fx(pi.rhoShPct, 2) + "%");
    if (pi.compositeCode && mode === "rebar") { lineTop = "[" + pi.compositeCode + "] " + lineTop; }
    var lineBot = pi.yjkLine2 || ("V " + fx(pi.rhoSvPct, 2) + "%");
    if (!hasEdgeMembers && (pi.edgeCode || pi.edgeTag)) {
      lineBot += " " + (pi.edgeCode || pi.edgeTag);
    }
    return { mid: lineTop, edge: lineBot };
  }

  function formatSlabBriefText(sl) {
    if (!sl) { return ""; }
    var hMm = Math.round(num(sl.t, 0.12) * 1000);
    var modeMap = { femShell: "弹性壳板", twoWay: "双向板", oneWayX: "X向单向板", oneWayY: "Y向单向板" };
    var L = ["楼板 " + (sl.label || "") + "（h=" + hMm + "mm，" + (modeMap[sl.loadMode] || "双向板") + "）"];
    var pi = sl.pi;
    if (!pi) {
      L.push("尚未设计：请点击「开始设计」计算楼板配筋。");
      return L.join("\n");
    }
    if (pi.lx && pi.ly) { L.push("跨度：" + fx(pi.lx, 2) + "m × " + fx(pi.ly, 2) + "m（跨厚比 " + fx(pi.spanThickRatio, 1) + "/" + (pi.spanThickLim || 40) + "）"); }
    if (pi.qUls > 0) { L.push("基本组合面荷载：q = " + fx(pi.qUls, 2) + " kN/m²"); }
    L.push("板底 X 向正筋：" + fx(num(pi.asBotXcm2m, pi.asXcm2m), 1) + " cm²/m → " + (pi.specBotXText || pi.specXText || "—"));
    L.push("板底 Y 向正筋：" + fx(num(pi.asBotYcm2m, pi.asYcm2m), 1) + " cm²/m → " + (pi.specBotYText || pi.specYText || "—"));
    L.push("左/右支座负筋：" + fx(pi.asTopLcm2m, 1) + " / " + fx(pi.asTopRcm2m, 1) + " cm²/m（" + (pi.specTopLText || "—") + " / " + (pi.specTopRText || "—") + "）");
    L.push("下/上支座负筋：" + fx(pi.asTopBcm2m, 1) + " / " + fx(pi.asTopTcm2m, 1) + " cm²/m（" + (pi.specTopBText || "—") + " / " + (pi.specTopTText || "—") + "）");
    L.push("结论：" + (sl.ok ? "✔ 满足要求" : ("✘ " + ((pi.failTags && pi.failTags.join("、")) || "板超限"))));
    return L.join("\n");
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

  /**
   * 绘制楼板几何底面；当 showRebar=true 时绘制 YJK 标准楼板配筋简图：
   *   - 板底跨中双向正筋（绿/青色带 45° 底筋弯钩，Y 向文字字头朝左 -90°）
   *   - 跨梁支座负筋（蓝/靛色带 90° 弯钩，自动合并相邻板公共支座边并取大包络）
   */
  function drawSlabRebarsCanvas(ctx, scene, tf, opts, style, showRebar) {
    var toX = tf.toX, toY = tf.toY;
    var mode = opts.mode || "rebar";
    var light = opts.light !== false;
    var halo = style.halo, fsSm = style.fsSm, lod = style.lod, gScale = num(style.gScale, 1.0);
    var hookK = Math.max(0.55, Math.min(2.2, gScale));
    var slabs = scene.slabs || [];

    var colBot = light ? "#15803d" : "#4ade80";
    var colTop = light ? "#1d4ed8" : "#60a5fa";
    var colFail = "#ef4444";
    var colMuted = light ? "#64748b" : "#94a3b8";

    // 1) 板面底色（始终保留几何面）+ 当 showRebar=true 时绘制板厚与跨中底筋（X/Y 双向带 45° 弯钩）
    slabs.forEach(function (sl) {
      if (!sl.pts || sl.pts.length < 3) { return; }
      var isSel = showRebar && (
        (opts.selAreaId != null && sl.areaId != null && sl.areaId === opts.selAreaId) ||
        (opts.selSlabId != null && sl.yjkSlabId != null && sl.yjkSlabId === opts.selSlabId)
      );
      ctx.save();
      ctx.beginPath();
      sl.pts.forEach(function (p, i) { if (i === 0) { ctx.moveTo(toX(p.x), toY(p.y)); } else { ctx.lineTo(toX(p.x), toY(p.y)); } });
      ctx.closePath();
      if (!showRebar) {
        ctx.fillStyle = light ? "rgba(148,163,184,0.035)" : "rgba(148,163,184,0.03)";
      } else if (isSel) {
        // 选中态优先于超限底色：无论是否超限均以醒目蓝色高亮底纹+蓝框标识选中（超限板保留红字配筋与内虚红框以维持警示）
        ctx.fillStyle = light ? "rgba(37,99,235,0.18)" : "rgba(96,165,250,0.22)";
      } else if (!sl.ok) {
        ctx.fillStyle = "rgba(239,68,68,0.16)";
      } else if (sl.pi) {
        ctx.fillStyle = light ? "rgba(16,185,129,0.06)" : "rgba(52,211,153,0.06)";
      } else {
        ctx.fillStyle = light ? "rgba(148,163,184,0.06)" : "rgba(148,163,184,0.05)";
      }
      ctx.fill();
      if (showRebar && (isSel || !sl.ok)) {
        if (isSel) {
          ctx.strokeStyle = light ? "#2563eb" : "#60a5fa";
          ctx.lineWidth = 2.8;
          ctx.stroke();
          if (!sl.ok) {
            // 超限板被选中时叠加红色虚线警示边，同时清晰传达「已选中 + 超限」双重状态
            ctx.strokeStyle = colFail;
            ctx.lineWidth = 1.4;
            ctx.setLineDash([6, 4]);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        } else {
          ctx.strokeStyle = colFail;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }
      if (!showRebar) { ctx.restore(); return; }

      var bb = slabBBox(sl.pts);
      var sx1 = toX(bb.minX), sx2 = toX(bb.maxX);
      var sy1 = toY(bb.maxY), sy2 = toY(bb.minY); // 屏幕 Y 向下，故 sy1 < sy2
      var pw = Math.abs(sx2 - sx1), ph = Math.abs(sy2 - sy1);
      var cx = 0.5 * (sx1 + sx2), cy = 0.5 * (sy1 + sy2);
      var pi = sl.pi;

      if (lod === 0 && sl.ok && !isSel) { ctx.restore(); return; }

      if (!pi) {
        var modeTag = sl.loadMode === "oneWayX" ? "单向X" : (sl.loadMode === "oneWayY" ? "单向Y" : "双向导荷");
        ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        drawOutlinedText(ctx, "h=" + Math.round(sl.t * 1000) + " [" + modeTag + "]", cx, cy, colMuted, halo);
        ctx.restore();
        return;
      }

      if (mode === "info") {
        ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        var infTxt = sl.ok ? ("板✔ η=" + fx(pi.maxEta, 2)) : ("✘ " + ((pi.failTags && pi.failTags.join("/")) || "板超限"));
        drawOutlinedText(ctx, infTxt, cx, cy - fsSm * 0.55, !sl.ok ? colFail : colBot, halo);
        drawOutlinedText(ctx, "h=" + (pi.hMm || Math.round(sl.t * 1000)), cx, cy + fsSm * 0.65, colMuted, halo);
        ctx.restore();
        return;
      }

      if (mode === "crack") {
        ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        drawOutlinedText(ctx, "h=" + (pi.hMm || Math.round(sl.t * 1000)), cx, cy - fsSm * 0.55, colMuted, halo);
        if (pi.spanThickRatio) {
          var stOk = pi.spanThickRatio <= (pi.spanThickLim || 40) + 1e-6;
          drawOutlinedText(ctx, "l/h=" + fx(pi.spanThickRatio, 1) + "/" + (pi.spanThickLim || 40), cx, cy + fsSm * 0.65, stOk ? (light ? "#b45309" : "#ffd166") : colFail, halo);
        }
        ctx.restore();
        return;
      }

      // rebar / real：YJK 标准板配筋图（跨中双向底筋符号 + 板厚标牌）
      var cBar = !sl.ok ? colFail : colBot;
      var txtX = mode === "real" ? (pi.specBotXText || pi.specXText || "Φ8@200") : fx(num(pi.asBotXcm2m, pi.asXcm2m), 1);
      var txtY = mode === "real" ? (pi.specBotYText || pi.specYText || "Φ8@200") : fx(num(pi.asBotYcm2m, pi.asYcm2m), 1);

      var yLineY = cy + Math.min(12, ph * 0.10);
      var xLineX = cx - Math.min(14, pw * 0.12);
      var halfLenX = Math.max(12, Math.min(pw * 0.24, pw * 0.5 - 24));
      var halfLenY = Math.max(12, Math.min(ph * 0.24, ph * 0.5 - 24));
      var hook = +(5.5 * hookK).toFixed(1);

      // X 向底筋线（水平，两端 45° 向上斜钩，GB/T 50105 底筋图例）
      if (pw >= 44) {
        ctx.strokeStyle = cBar;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(cx - halfLenX + hook, yLineY - hook);
        ctx.lineTo(cx - halfLenX, yLineY);
        ctx.lineTo(cx + halfLenX, yLineY);
        ctx.lineTo(cx + halfLenX - hook, yLineY - hook);
        ctx.stroke();
      }
      ctx.font = "700 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
      ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      drawOutlinedText(ctx, txtX, cx + Math.min(8, pw * 0.06), yLineY - 3, cBar, halo);

      // Y 向底筋线（竖向，两端 45° 向左斜钩，文字旋转 -90° 字头朝左）
      if (ph >= 44) {
        ctx.strokeStyle = cBar;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(xLineX - hook, cy + halfLenY - hook);
        ctx.lineTo(xLineX, cy + halfLenY);
        ctx.lineTo(xLineX, cy - halfLenY);
        ctx.lineTo(xLineX - hook, cy - halfLenY + hook);
        ctx.stroke();
      }
      ctx.save();
      ctx.translate(xLineX - 3, cy - Math.min(6, ph * 0.05));
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = "center"; ctx.textBaseline = "bottom";
      drawOutlinedText(ctx, txtY, 0, 0, cBar, halo);
      ctx.restore();

      // 右下角淡标板厚 h=120
      if (pw >= 62 && ph >= 52) {
        ctx.font = "600 " + Math.max(5, +(fsSm - 1.2).toFixed(1)) + "px Consolas, Segoe UI";
        ctx.textAlign = "right"; ctx.textBaseline = "bottom";
        drawOutlinedText(ctx, "h=" + (pi.hMm || Math.round(sl.t * 1000)), Math.max(sx1, sx2) - 8, Math.max(sy1, sy2) - 6, colMuted, halo);
      }
      ctx.restore();
    });

    // 2) 跨梁支座负筋（仅 showRebar 且 rebar / real 模式，公共支座自动合并去重并取大包络）
    if (showRebar && (mode === "rebar" || mode === "real") && lod >= 1) {
      var supports = collectMergedSlabSupports(slabs);
      ctx.save();
      ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
      supports.forEach(function (sup) {
        var sx = toX(sup.x), sy = toY(sup.y);
        var cSup = !sup.ok ? colFail : colTop;
        var label = mode === "real" ? sup.spec : fx(sup.asCm2m, 1);
        var hk = +(5 * hookK).toFixed(1);
        ctx.strokeStyle = cSup;
        ctx.lineWidth = 1.6;

        if (sup.dir === "x") {
          var armL = sup.negSpan > 0 ? Math.max(12, Math.min(34, sup.negSpan * tf.bs * 0.20)) : 0;
          var armR = sup.posSpan > 0 ? Math.max(12, Math.min(34, sup.posSpan * tf.bs * 0.20)) : 0;
          var xA = sx - armL, xB = sx + armR;
          ctx.beginPath();
          ctx.moveTo(xA, sy + hk);
          ctx.lineTo(xA, sy);
          ctx.lineTo(xB, sy);
          ctx.lineTo(xB, sy + hk);
          ctx.stroke();
          ctx.textAlign = "center"; ctx.textBaseline = "bottom";
          drawOutlinedText(ctx, label, 0.5 * (xA + xB), sy - 3, cSup, halo);
        } else {
          var armT = sup.posSpan > 0 ? Math.max(12, Math.min(34, sup.posSpan * tf.bs * 0.20)) : 0;
          var armB = sup.negSpan > 0 ? Math.max(12, Math.min(34, sup.negSpan * tf.bs * 0.20)) : 0;
          var yA = sy - armT, yB = sy + armB;
          ctx.beginPath();
          ctx.moveTo(sx + hk, yA);
          ctx.lineTo(sx, yA);
          ctx.lineTo(sx, yB);
          ctx.lineTo(sx + hk, yB);
          ctx.stroke();
          ctx.save();
          ctx.translate(sx - 3, 0.5 * (yA + yB));
          ctx.rotate(-Math.PI / 2);
          ctx.textAlign = "center"; ctx.textBaseline = "bottom";
          drawOutlinedText(ctx, label, 0, 0, cSup, halo);
          ctx.restore();
        }
      });
      ctx.restore();
    }
  }

  function drawFloorRebarPlan(ctx, scene, tf, opts) {
    if (!ctx || !scene || !tf) { return; }
    opts = opts || {};
    var mode = opts.mode || "rebar";
    var lenMode = (mode === "real" && opts.effLenMode === true);
    var light = opts.light !== false;
    var gScale = num(opts.displayScale, 1.0);
    var layers = normalizeLayers(opts.layers);
    var beamDir = normalizeBeamDir(opts.beamDir || layers.beamDir);
    var slabOnly = isSlabOnlyMode(layers);
    var toX = tf.toX, toY = tf.toY, bs = num(tf.bs, 40);
    var halo = light ? "rgba(255,255,255,0.94)" : "rgba(18,22,30,0.92)";
    var fs = Math.max(5.5, Math.min(32, +(10.5 * gScale).toFixed(1)));
    var fsSm = Math.max(5, Math.min(28, +(9.2 * gScale).toFixed(1)));
    var symK = Math.max(0.55, Math.min(2.4, gScale));
    // LOD 缩放分级：0=极简热力+超筋, 1=标准 YJK 全量配筋（含箍筋）, 2=特写细节
    var lod = (bs * gScale < 14) ? 0 : ((bs * gScale < 28) ? 1 : 2);
    if (opts.forceLod != null) { lod = opts.forceLod; }

    // 1) 轴网（若有，YJK 模式下自带；气泡与字号随全局显示比例缩放）
    if (layers.grid && scene.gridLines && scene.gridLines.length) {
      var axR = Math.max(6, Math.min(26, +(10 * gScale).toFixed(1)));
      var axFs = Math.max(5.5, Math.min(26, +(10 * gScale).toFixed(1)));
      ctx.save();
      scene.gridLines.forEach(function (ln) {
        var x1 = toX(ln.x1), y1 = toY(ln.y1), x2 = toX(ln.x2), y2 = toY(ln.y2);
        var dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
        var ux = dx / len, uy = dy / len, ext = 20;
        ctx.strokeStyle = light ? "rgba(100,116,139,0.34)" : "rgba(148,163,184,0.22)";
        ctx.lineWidth = 1; ctx.setLineDash([8, 4, 2, 4]);
        ctx.beginPath(); ctx.moveTo(x1 - ux * ext, y1 - uy * ext); ctx.lineTo(x2 + ux * ext, y2 + uy * ext); ctx.stroke();
        ctx.setLineDash([]);
        var bx = x1 - ux * (ext + axR + 2), by = y1 - uy * (ext + axR + 2);
        ctx.fillStyle = light ? "#ffffff" : "#1e2430";
        ctx.strokeStyle = light ? "#94a3b8" : "#64748b";
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(bx, by, axR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = light ? "#475569" : "#cbd5e1";
        ctx.font = "600 " + axFs + "px Segoe UI, Microsoft YaHei";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(ln.label, bx, by);
      });
      ctx.restore();
    }

    // 2) 楼板（几何底面始终保留；layers.slab=true 时绘制板底双向正筋 + 跨梁支座负筋，且移到梁柱骨架之后画以防被梁线压盖）
    if (!layers.slab) {
      drawSlabRebarsCanvas(ctx, scene, tf, opts, { halo: halo, fs: fs, fsSm: fsSm, lod: lod, gScale: gScale }, false);
    }

    // 3) 剪力墙（几何墙线始终保留；layers.wall=true 时显示分布筋与 YBZ/GBZ 标注）
    (scene.walls || []).forEach(function (w) {
      var x1 = toX(w.x1), y1 = toY(w.y1), x2 = toX(w.x2), y2 = toY(w.y2);
      var len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 3) { return; }
      var isSel = layers.wall && opts.selAreaId != null && w.areaId === opts.selAreaId;
      var etaW = (w.pi && w.pi.maxEta) || 0;
      var wCol = !layers.wall
        ? (light ? "rgba(148,163,184,0.58)" : "rgba(100,116,139,0.48)")
        : (!w.ok ? "#ef4444" : (mode === "info" ? etaColor(etaW, w.ok, light) : (light ? "#be123c" : "#fb7185")));
      ctx.save();
      ctx.strokeStyle = isSel ? "#2563eb" : wCol;
      ctx.lineWidth = Math.max(4.5, Math.min(12, w.t * bs * 0.72));
      ctx.lineCap = "butt";
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();

      if (layers.wall) {
        ctx.fillStyle = !w.ok ? "#ef4444" : (w.pi && w.pi.edgeTag === "YBZ" ? "#f59e0b" : wCol);
        [[x1, y1], [x2, y2]].forEach(function (ep) {
          ctx.beginPath(); ctx.arc(ep[0], ep[1], +(3.5 * symK).toFixed(1), 0, Math.PI * 2); ctx.fill();
        });
        if (lod >= 1 || !w.ok) {
          var wt = formatWallTexts(w, mode, Array.isArray(scene.edgeMembers) && scene.edgeMembers.length > 0);
          var caW = canonicalLineAngle(x1, y1, x2, y2);
          var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          ctx.translate(mx, my);
          ctx.rotate(caW.ang);
          ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
          ctx.textAlign = "center"; ctx.textBaseline = "bottom";
          drawOutlinedText(ctx, wt.mid, 0, -6, !w.ok ? "#ef4444" : (light ? "#9f1239" : "#fda4af"), halo);
          if (wt.edge && len > 56 && lod >= 1) {
            ctx.textBaseline = "top";
            drawOutlinedText(ctx, wt.edge, 0, 6, !w.ok ? "#ef4444" : (light ? "#b45309" : "#fcd34d"), halo);
          }
        }
      }
      ctx.restore();
    });

    // 3B) 剪力墙边缘构件阴影区多边形与 YJK 编号引出标注（YBZ 琥珀深色 / GBZ 青蓝浅色）
    if (layers.wall && layers.edge !== false && Array.isArray(scene.edgeMembers) && scene.edgeMembers.length && mode !== "load" && mode !== "crack_only" && mode !== "defl") {
      ctx.save();
      scene.edgeMembers.forEach(function (em) {
        if (!em || !Array.isArray(em.polyWorld) || em.polyWorld.length < 3) { return; }
        ctx.beginPath();
        em.polyWorld.forEach(function (p, pi2) {
          var px2 = toX(p.x), py2 = toY(p.y);
          if (pi2 === 0) { ctx.moveTo(px2, py2); } else { ctx.lineTo(px2, py2); }
        });
        ctx.closePath();
        ctx.fillStyle = em.isYbz ? "rgba(217,119,6,0.42)" : "rgba(14,165,233,0.30)";
        ctx.strokeStyle = em.isYbz ? "#b45309" : "#0284c7";
        ctx.lineWidth = 1.2;
        ctx.fill();
        ctx.stroke();
        if (lod >= 1 && mode !== "uc" && mode !== "section") {
          var eLbl = (mode === "real")
            ? ((em.code || em.edgeKind) + " " + (em.barSpec || "") + "/" + (em.hoopSpec || ""))
            : ((em.code || em.edgeKind) + " As=" + fx(em.asProvCm2, 1) + (em.isYbz ? (" λv=" + fx(em.lambdaV, 2)) : ""));
          ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
          ctx.textAlign = "left"; ctx.textBaseline = "bottom";
          drawOutlinedText(ctx, eLbl, toX(em.x) + 5, toY(em.y) - 5, em.isYbz ? (light ? "#92400e" : "#fcd34d") : (light ? "#0369a1" : "#7dd3fc"), halo);
        }
      });
      ctx.restore();
    }

    // 4) 框架梁与连梁（几何梁线始终保留；layers.beam=true 时按方向过滤 beamDir 绘制配筋标注）
    (scene.beams || []).forEach(function (b) {
      var x1 = toX(b.x1), y1 = toY(b.y1), x2 = toX(b.x2), y2 = toY(b.y2);
      var len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 4) { return; }
      var dirOk = matchesBeamDir(b.x1, b.y1, b.x2, b.y2, beamDir);
      var showThisBeam = layers.beam && dirOk;
      var isSel = showThisBeam && opts.selMemberId != null && b.memberId === opts.selMemberId;
      var etaB = (b.pi && b.pi.maxEta) || 0;
      var strokeCol = !showThisBeam
        ? (light ? "rgba(148,163,184,0.42)" : "rgba(148,163,184,0.24)")
        : (!b.ok ? "#ef4444"
          : (isSel ? "#2563eb"
            : (mode === "info" ? etaColor(etaB, b.ok, light)
              : (b.isCoupling ? (light ? "#d97706" : "#fbbf24") : (light ? "#334155" : "#94a3b8")))));
      ctx.save();
      if (isSel && !b.ok) {
        // 超限梁选中时外包蓝色光晕，避免被红线淹没
        ctx.strokeStyle = light ? "rgba(37,99,235,0.45)" : "rgba(96,165,250,0.55)";
        ctx.lineWidth = 8.0;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = !showThisBeam ? 1.3 : (!b.ok ? 3.5 : (isSel ? 4.2 : (b.isCoupling ? 3.0 : 2.2)));
      if (b.isCoupling) { ctx.setLineDash([6, 3]); }
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.setLineDash([]);

      if (!showThisBeam) { ctx.restore(); return; }
      // 杆端铰接释放 ○ 符号统一延后至步骤 5（柱绘制）之后按柱边净距绘制，避免被柱子遮挡
      if (lod === 0 && b.ok && !isSel) { ctx.restore(); return; }

      var bt = formatBeamTexts(b, mode, scene.isEnvelope, lenMode);
      var ca = canonicalLineAngle(x1, y1, x2, y2);
      var drawAng = ca.ang, flipped = ca.flipped;
      var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      ctx.translate(mx, my);
      ctx.rotate(drawAng);

      var isPingfa = (mode === "real" && b.pi && b.pi.kind !== "steel" && !lenMode);
      if (isPingfa) {
        // 实配钢筋平法模式由下方整条连续梁渲染统一绘制（此处保留几何梁线与超限/选中高亮）
        ctx.restore();
        return;
      }

      var colTop = !b.ok ? "#ef4444" : (mode === "real" ? (light ? "#1d4ed8" : "#93c5fd") : (mode === "crack" ? (light ? "#b45309" : "#ffd166") : (light ? "#15803d" : "#4ade80")));
      var colBot = !b.ok ? "#ef4444" : (mode === "real" ? (light ? "#0f766e" : "#5eead4") : (mode === "crack" ? (light ? "#b45309" : "#ffd166") : (light ? "#15803d" : "#4ade80")));
      var colStir = !b.ok ? "#ef4444" : (b.isCoupling ? (light ? "#b45309" : "#fbbf24") : (light ? "#0369a1" : "#38bdf8"));
      ctx.font = "600 " + fs + "px Consolas, Segoe UI, Microsoft YaHei";

      var offNear = Math.max(4.5, fs * 0.48);
      var offStir = offNear + fs + 2.5;
      var sep3 = (mode === "real") ? "/" : "-";

      // 1) 上部纵筋（PKPM/YJK 紧凑居中样式：左-中-右，不向梁端分散）
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      if (bt.top.length === 3) {
        var tL = flipped ? bt.top[2] : bt.top[0];
        var tM = bt.top[1];
        var tR = flipped ? bt.top[0] : bt.top[2];
        drawOutlinedText(ctx, tL + sep3 + tM + sep3 + tR, 0, -offNear, colTop, halo);
      } else if (bt.top.length) {
        drawOutlinedText(ctx, bt.top.join(" "), 0, -offNear, colTop, halo);
      }

      // 2) 下部纵筋（PKPM/YJK 紧凑居中样式：左-中-右，与上铁居中对齐）
      ctx.textBaseline = "top";
      if (bt.bot.length === 3) {
        var bL = flipped ? bt.bot[2] : bt.bot[0];
        var bM = bt.bot[1];
        var bR = flipped ? bt.bot[0] : bt.bot[2];
        drawOutlinedText(ctx, bL + sep3 + bM + sep3 + bR, 0, offNear, colBot, halo);
      } else if (bt.bot.length) {
        drawOutlinedText(ctx, bt.bot.join(" "), 0, offNear, colBot, halo);
      }

      // 3) 箍筋 G + 抗扭 N + 连梁 LL（YJK 习惯：梁线下方第 2 行 / 竖向梁右侧第 2 列，lod >= 1 全量常态显示！）
      if (bt.outer && (lod >= 1 || b.isCoupling || !b.ok || isSel)) {
        ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
        ctx.textAlign = "center"; ctx.textBaseline = "top";
        var stirY = bt.bot.length ? offStir : offNear;
        drawOutlinedText(ctx, bt.outer, 0, stirY, colStir, halo);
      }
      ctx.restore();
    });

    // 4b) 22G101-1 连续梁平法标注层（方向过滤 + YJK 归并同号简标 + 竖线引出集中标注 + 原位标注）
    if (layers.beam && mode === "real" && !lenMode) {
      var pfChains = groupContinuousBeams(scene);
      var renderedFullCode = {};
      pfChains.forEach(function (ch) {
        if (!matchesBeamDir(ch.x1, ch.y1, ch.x2, ch.y2, beamDir)) { return; }
        var cx1 = toX(ch.x1), cy1 = toY(ch.y1), cx2 = toX(ch.x2), cy2 = toY(ch.y2);
        var cLenPx = Math.hypot(cx2 - cx1, cy2 - cy1);
        if (cLenPx < 24) { return; }
        var compactFlag = (opts.compactMergedDup !== undefined) ? !!opts.compactMergedDup : (ch.compactDup !== false);
        var isCompactDup = compactFlag && (ch.mergeCount > 1) && !!renderedFullCode[ch.code] && ch.allOk;
        if (!isCompactDup) { renderedFullCode[ch.code] = true; }

        var caC = canonicalLineAngle(cx1, cy1, cx2, cy2);
        var drawAngC = caC.ang, flipC = caC.flipped;
        var ox = flipC ? cx2 : cx1, oy = flipC ? cy2 : cy1;
        var udx = Math.cos(drawAngC), udy = Math.sin(drawAngC);
        function toLocal(wx, wy) {
          var sx = toX(wx) - ox, sy = toY(wy) - oy;
          return { x: sx * udx + sy * udy, y: -sx * udy + sy * udx };
        }

        var cColHead = !ch.allOk ? "#ef4444" : (ch.isCoupling ? (light ? "#b45309" : "#fbbf24") : (light ? "#0f172a" : "#f8fafc"));
        var cColStir = !ch.allOk ? "#ef4444" : (light ? "#0369a1" : "#38bdf8");
        var cColTop = !ch.allOk ? "#ef4444" : (light ? "#1d4ed8" : "#93c5fd");
        var cColBot = !ch.allOk ? "#ef4444" : (light ? "#0f766e" : "#5eead4");
        var cColExtra = !ch.allOk ? "#ef4444" : (light ? "#9333ea" : "#c084fc");
        var leaderCol = !ch.allOk ? "#ef4444" : (ch.isCoupling ? (light ? "#b45309" : "#fbbf24") : (light ? "#475569" : "#94a3b8"));

        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(drawAngC);

        var offNearC = Math.max(4.5, fs * 0.45);
        var lineH = Math.max(11, fsSm * 1.24);
        var hasAnyTopSup = !isCompactDup && (ch.supportTops.some(Boolean) || ch.spanInSitu.some(function (x) { return !!x.midTop; }));

        if (!isCompactDup) {
          // 1) 原位标注：各支座上部负筋（支持合并居中标注与非对称左右分侧标注）
          ctx.font = "600 " + fs + "px Consolas, Segoe UI, Microsoft YaHei";
          ctx.textBaseline = "bottom";
          ch.verts.forEach(function (v, vi) {
            var det = (ch.supportDetails && ch.supportDetails[vi]) || null;
            var txt = ch.supportTops[vi];
            if (!txt && !(det && (det.left || det.right))) { return; }
            var lp = toLocal(v.x, v.y);
            if (vi === 0) {
              ctx.textAlign = flipC ? "right" : "left";
              drawOutlinedText(ctx, txt, lp.x + (flipC ? -12 : 12), -offNearC, cColTop, halo);
            } else if (vi === ch.verts.length - 1) {
              ctx.textAlign = flipC ? "left" : "right";
              drawOutlinedText(ctx, txt, lp.x + (flipC ? 12 : -12), -offNearC, cColTop, halo);
            } else if (det && det.merged === false) {
              var leftStr = flipC ? det.right : det.left;
              var rightStr = flipC ? det.left : det.right;
              if (leftStr) {
                ctx.textAlign = "right";
                drawOutlinedText(ctx, leftStr, lp.x - 10, -offNearC, cColTop, halo);
              }
              if (rightStr) {
                ctx.textAlign = "left";
                drawOutlinedText(ctx, rightStr, lp.x + 10, -offNearC, cColTop, halo);
              }
            } else {
              ctx.textAlign = "center";
              drawOutlinedText(ctx, txt, lp.x, -offNearC - 2, cColTop, halo);
            }
          });

          // 2) 原位标注：各跨跨中上部负筋、下部纵筋与差异箍筋/腰筋/截面
          ctx.textAlign = "center";
          ch.spans.forEach(function (sp, si) {
            var info = ch.spanInSitu[si];
            var mp = toLocal(0.5 * (sp.x1 + sp.x2), 0.5 * (sp.y1 + sp.y2));
            if (info.midTop) {
              ctx.textBaseline = "bottom";
              ctx.font = "600 " + fs + "px Consolas, Segoe UI, Microsoft YaHei";
              drawOutlinedText(ctx, info.midTop, mp.x, -offNearC, cColTop, halo);
            }
            ctx.textBaseline = "top";
            if (info.midBot) {
              ctx.font = "600 " + fs + "px Consolas, Segoe UI, Microsoft YaHei";
              drawOutlinedText(ctx, info.midBot, mp.x, offNearC, cColBot, halo);
            }
            if (info.extra && (lod >= 1 || !sp.beam.ok)) {
              ctx.font = "600 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
              var ey = info.midBot ? (offNearC + fs + 2) : offNearC;
              drawOutlinedText(ctx, info.extra, mp.x, ey, cColStir, halo);
            }
          });
        }

        // 2b) 主次梁相交处附加箍筋（3+3 短横线）与吊筋标注（物理交点始终按实绘出）
        if (ch.intersections && ch.intersections.length && (lod >= 1 || !ch.allOk)) {
          ctx.save();
          ctx.strokeStyle = cColExtra;
          ctx.lineWidth = 1.25;
          ctx.font = "600 " + Math.max(8, fsSm - 0.5) + "px Consolas, Segoe UI, Microsoft YaHei";
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ch.intersections.forEach(function (ix) {
            var ip = toLocal(ix.x, ix.y);
            for (var tk = 1; tk <= 3; tk++) {
              var dxT = 4.5 + tk * 2.6;
              ctx.beginPath();
              ctx.moveTo(ip.x - dxT, -4.5); ctx.lineTo(ip.x - dxT, 4.5);
              ctx.moveTo(ip.x + dxT, -4.5); ctx.lineTo(ip.x + dxT, 4.5);
              ctx.stroke();
            }
            if (ix.hangerText) {
              ctx.beginPath();
              ctx.moveTo(ip.x - 16, -5); ctx.lineTo(ip.x - 9, 5);
              ctx.lineTo(ip.x + 9, 5); ctx.lineTo(ip.x + 16, -5);
              ctx.stroke();
            }
            drawOutlinedText(ctx, ix.label, ip.x, -offNearC - 2, cColExtra, halo);
          });
          ctx.restore();
        }

        // 3) 集中标注（同号归并其余梁按 22G101-1 §4.2.1 仅标梁号如 KL1(3)，首根标全）
        if (lod >= 1 || !ch.allOk) {
          var anchorIdx = 0, bestAnchorScore = -1e9;
          ch.spans.forEach(function (sp, si) {
            var hasMidT = !!(ch.spanInSitu[si] && ch.spanInSitu[si].midTop);
            var hasIx = (ch.intersections || []).some(function (ix) { return ix.spanIdx === si; });
            var isMidPref = (si === Math.floor(ch.spans.length * 0.5)) ? 0.8 : 0;
            var scA = sp.lenM + isMidPref - (hasMidT ? 4.0 : 0) - (hasIx ? 2.0 : 0);
            if (scA > bestAnchorScore) { bestAnchorScore = scA; anchorIdx = si; }
          });
          var aSp = ch.spans[anchorIdx];
          if (isCompactDup) {
            var mpDup = toLocal(0.5 * (aSp.x1 + aSp.x2), 0.5 * (aSp.y1 + aSp.y2));
            ctx.font = "700 " + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
            ctx.textAlign = "center";
            ctx.textBaseline = "bottom";
            drawOutlinedText(ctx, ch.code, mpDup.x, -offNearC, cColHead, halo);
          } else {
            var ap = toLocal(aSp.x1 + (aSp.x2 - aSp.x1) * 0.42, aSp.y1 + (aSp.y2 - aSp.y1) * 0.42);
            var alignRight = (ap.x > cLenPx * 0.72);
            var txSide = alignRight ? -5 : 5;
            var nL = ch.centralLines.length;
            var gapBase = hasAnyTopSup ? (fs * 1.65 + 7) : 12;
            var yTopLine = -(gapBase + nL * lineH);

            ctx.strokeStyle = leaderCol;
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(ap.x, 0);
            ctx.lineTo(ap.x, yTopLine + 2);
            ctx.stroke();
            ctx.fillStyle = leaderCol;
            ctx.beginPath(); ctx.arc(ap.x, 0, 2.1, 0, Math.PI * 2); ctx.fill();

            ctx.textAlign = alignRight ? "right" : "left";
            ctx.textBaseline = "top";
            ch.centralLines.forEach(function (ln, li) {
              var ry = yTopLine + li * lineH;
              var rCol = ln.role === "head" ? cColHead : (ln.role === "stir" ? cColStir : (ln.role === "extra" ? cColExtra : cColTop));
              ctx.font = (ln.role === "head" ? "700 " : "600 ") + fsSm + "px Consolas, Segoe UI, Microsoft YaHei";
              drawOutlinedText(ctx, ln.text, ap.x + txSide, ry, rCol, halo);
            });
          }
        }

        ctx.restore();
      });
    }
    var colBgRP = light ? "#ffffff" : "#0f172a";
    var colBoxRP = {};
    function colPosKeyRP(px, py) { return Math.round(px * 100) + "," + Math.round(py * 100); }
    (scene.columns || []).forEach(function (c) {
      var cx = toX(c.x), cy = toY(c.y);
      var isSel = layers.col && opts.selMemberId != null && c.memberId === opts.selMemberId;
      var st = (c.sec && c.sec.type) || "rect";
      var bw = Math.max(10, Math.min(28, num(c.sec && (c.sec.b || c.sec.d), 0.5) * bs));
      var bh = Math.max(10, Math.min(28, num(c.sec && (c.sec.h || c.sec.d), 0.5) * bs));
      var pkRP = colPosKeyRP(c.x, c.y);
      var prevRP = colBoxRP[pkRP];
      if (!prevRP || bw * bh > prevRP.bw * prevRP.bh) {
        colBoxRP[pkRP] = { bw: bw, bh: bh, isRound: (st === "circle" || st === "pipe") };
      }
      var etaC = (c.pi && c.pi.maxEta) || 0;
      var fillC = !layers.col
        ? (light ? "rgba(100,116,139,0.42)" : "rgba(148,163,184,0.38)")
        : (!c.ok ? "#ef4444" : (isSel ? "#2563eb" : (mode === "info" ? etaColor(etaC, c.ok, light) : (light ? "#0f172a" : "#e2e8f0"))));

      ctx.save();
      ctx.fillStyle = fillC;
      if (st === "circle") {
        ctx.beginPath(); ctx.arc(cx, cy, Math.max(bw, bh) / 2, 0, Math.PI * 2); ctx.fill();
      } else if (st === "pipe") {
        var roP = Math.max(bw, bh) / 2;
        var riP = Math.max(2.2, roP * (1 - Math.max(0.18, Math.min(0.38, num(c.sec && c.sec.t, 0.01) / Math.max(num(c.sec && c.sec.d, 0.3), 0.05) * 2.2))));
        ctx.beginPath(); ctx.arc(cx, cy, roP, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = colBgRP;
        ctx.beginPath(); ctx.arc(cx, cy, riP, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = fillC; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(cx, cy, roP, 0, Math.PI * 2); ctx.stroke();
      } else if (st === "box") {
        var twPx = Math.max(2.0, Math.min(bw * 0.30, (num(c.sec && (c.sec.tw || c.sec.t), 0.01) / Math.max(num(c.sec && c.sec.b, 0.3), 0.05)) * bw * 2.2));
        var tfPx = Math.max(2.0, Math.min(bh * 0.30, (num(c.sec && (c.sec.tf || c.sec.t || c.sec.tw), 0.01) / Math.max(num(c.sec && c.sec.h, 0.3), 0.05)) * bh * 2.2));
        ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
        ctx.fillStyle = colBgRP;
        ctx.fillRect(cx - bw / 2 + twPx, cy - bh / 2 + tfPx, Math.max(2, bw - 2 * twPx), Math.max(2, bh - 2 * tfPx));
      } else if (st === "I") {
        var xL = cx - bw / 2, xR = cx + bw / 2, yT = cy - bh / 2, yB = cy + bh / 2;
        var twI = Math.max(2.2, Math.min(bw * 0.32, (num(c.sec && c.sec.tw, 0.01) / Math.max(num(c.sec && c.sec.b, 0.2), 0.05)) * bw * 2.4));
        var tfI = Math.max(2.4, Math.min(bh * 0.28, (num(c.sec && c.sec.tf, 0.014) / Math.max(num(c.sec && c.sec.h, 0.4), 0.05)) * bh * 2.4));
        ctx.beginPath();
        ctx.moveTo(xL, yT); ctx.lineTo(xR, yT); ctx.lineTo(xR, yT + tfI);
        ctx.lineTo(cx + twI / 2, yT + tfI); ctx.lineTo(cx + twI / 2, yB - tfI);
        ctx.lineTo(xR, yB - tfI); ctx.lineTo(xR, yB); ctx.lineTo(xL, yB);
        ctx.lineTo(xL, yB - tfI); ctx.lineTo(cx - twI / 2, yB - tfI);
        ctx.lineTo(cx - twI / 2, yT + tfI); ctx.lineTo(xL, yT + tfI);
        ctx.closePath(); ctx.fill();
      } else {
        ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
      }
      if (layers.col && (!c.ok || isSel)) {
        ctx.strokeStyle = isSel ? (light ? "#2563eb" : "#60a5fa") : "#b91c1c";
        ctx.lineWidth = isSel ? 2.6 : 2;
        ctx.strokeRect(cx - bw / 2 - 2.5, cy - bh / 2 - 2.5, bw + 5, bh + 5);
      }

      if (layers.col && (lod >= 1 || !c.ok || isSel)) {
        var q = c.quadrant || QUADRANTS[0];
        var lead = Math.max(20 * Math.max(0.7, Math.min(1.8, gScale)), Math.max(bw, bh) * 0.5 + 14 * Math.max(0.7, Math.min(1.8, gScale)));
        var tx = cx + q.dx * lead, ty = cy + q.dy * lead;
        ctx.strokeStyle = !c.ok ? "rgba(239,68,68,0.7)" : (light ? "rgba(71,85,105,0.45)" : "rgba(148,163,184,0.45)");
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(cx + q.dx * (bw * 0.45), cy + q.dy * (bh * 0.45)); ctx.lineTo(tx, ty); ctx.stroke();

        var cLines = formatColumnLines(c, mode, scene.isEnvelope, lenMode);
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

    // 5A) 杆端铰接释放 ○ 符号（绘制于柱之后，按柱边净距外推避免被柱截面遮挡）
    if (layers.beam) {
      var hingeR5 = Math.max(2.2, Math.min(10, +(3.6 * symK).toFixed(1)));
      var hingeBase5 = 10 * Math.max(0.7, Math.min(1.8, symK));
      function colEdgeRP(box, ux, uy) {
        if (!box) { return 0; }
        if (box.isRound) { return Math.max(box.bw, box.bh) * 0.5; }
        var hw = box.bw * 0.5, hh = box.bh * 0.5;
        var dX = Math.abs(ux) > 1e-6 ? (hw / Math.abs(ux)) : 1e9;
        var dY = Math.abs(uy) > 1e-6 ? (hh / Math.abs(uy)) : 1e9;
        return Math.min(dX, dY);
      }
      (scene.beams || []).forEach(function (b) {
        if (!b.releaseA && !b.releaseB) { return; }
        var x1 = toX(b.ax), y1 = toY(b.ay), x2 = toX(b.bx), y2 = toY(b.by);
        var len = Math.hypot(x2 - x1, y2 - y1);
        if (len < 14) { return; }
        var ux = (x2 - x1) / len, uy = (y2 - y1) / len;
        ctx.save();
        ctx.fillStyle = light ? "#ffffff" : "#14171d";
        ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.6;
        if (b.releaseA) {
          var eA = colEdgeRP(colBoxRP[colPosKeyRP(b.ax, b.ay)], ux, uy);
          var oA = Math.min(eA > 0 ? (eA + hingeR5 + 2.5) : hingeBase5, len * 0.42);
          ctx.beginPath(); ctx.arc(x1 + ux * oA, y1 + uy * oA, hingeR5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
        if (b.releaseB) {
          var eB = colEdgeRP(colBoxRP[colPosKeyRP(b.bx, b.by)], -ux, -uy);
          var oB = Math.min(eB > 0 ? (eB + hingeR5 + 2.5) : hingeBase5, len * 0.42);
          ctx.beginPath(); ctx.arc(x2 - ux * oB, y2 - uy * oB, hingeR5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }
        ctx.restore();
      });
    }

    // 5A-2) 上层梁上柱 / 转换柱投影轮廓（虚线空心框 + 内对角细线 + 上方「上柱」标注，避免与下方「核」冲突）
    (scene.upperColumns || []).forEach(function (c) {
      var cx = toX(c.x), cy = toY(c.y);
      var st = (c.sec && c.sec.type) || "rect";
      var bw = Math.max(10, Math.min(28, num(c.sec && (c.sec.b || c.sec.d), 0.5) * bs));
      var bh = Math.max(10, Math.min(28, num(c.sec && (c.sec.h || c.sec.d), 0.5) * bs));
      var strokeU = !layers.col
        ? (light ? "rgba(100,116,139,0.55)" : "rgba(148,163,184,0.45)")
        : (!c.ok ? "#ef4444" : (light ? "#0f766e" : "#2dd4bf"));
      var fillU = !layers.col
        ? (light ? "rgba(148,163,184,0.08)" : "rgba(148,163,184,0.08)")
        : (!c.ok ? "rgba(239,68,68,0.14)" : (light ? "rgba(15,118,110,0.10)" : "rgba(45,212,191,0.12)"));
      ctx.save();
      ctx.fillStyle = fillU;
      ctx.strokeStyle = strokeU;
      ctx.lineWidth = !c.ok ? 2.0 : 1.5;
      ctx.setLineDash([4, 2.5]);
      if (st === "circle" || st === "pipe") {
        var rU = Math.max(bw, bh) / 2;
        ctx.beginPath(); ctx.arc(cx, cy, rU, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(cx - rU * 0.65, cy - rU * 0.65); ctx.lineTo(cx + rU * 0.65, cy + rU * 0.65);
        ctx.moveTo(cx + rU * 0.65, cy - rU * 0.65); ctx.lineTo(cx - rU * 0.65, cy + rU * 0.65);
        ctx.stroke();
      } else {
        ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
        ctx.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh);
        ctx.setLineDash([]);
        ctx.lineWidth = 0.75;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        ctx.moveTo(cx - bw / 2 + 1.5, cy - bh / 2 + 1.5); ctx.lineTo(cx + bw / 2 - 1.5, cy + bh / 2 - 1.5);
        ctx.moveTo(cx + bw / 2 - 1.5, cy - bh / 2 + 1.5); ctx.lineTo(cx - bw / 2 + 1.5, cy + bh / 2 - 1.5);
        ctx.stroke();
        ctx.globalAlpha = 1.0;
      }
      if (layers.col && (lod >= 1 || !c.ok)) {
        var bMm = Math.round(num(c.sec && (c.sec.b || c.sec.d), 0.5) * 1000);
        var hMm = Math.round(num(c.sec && (c.sec.h || c.sec.d), 0.5) * 1000);
        var uLbl = lod >= 2 ? ("上柱" + bMm + "×" + hMm) : "上柱";
        ctx.font = "600 " + Math.max(5, +(fsSm - 0.5).toFixed(1)) + "px Consolas, Segoe UI, Microsoft YaHei";
        ctx.textAlign = "center"; ctx.textBaseline = "bottom";
        drawOutlinedText(ctx, uLbl, cx, cy - bh / 2 - 2.5, strokeU, halo);
      }
      ctx.restore();
    });

    // 5B) 楼板配筋开启时置于梁柱轮廓之上绘制，确保跨梁支座负筋清晰醒目不被梁线截断
    if (layers.slab) {
      drawSlabRebarsCanvas(ctx, scene, tf, opts, { halo: halo, fs: fs, fsSm: fsSm, lod: lod, gScale: gScale }, true);
    }

    // 6) 梁柱节点核心区抗剪标识（GB 50011 附录 D；方框与字号随全局显示比例缩放）
    if (layers.joint) {
      var jHalf = Math.max(6, Math.min(26, +(11 * symK).toFixed(1)));
      (scene.joints || []).forEach(function (j) {
        var showAll = (layers.joint === "all") || (lod >= 2 && mode === "real");
        if (j.ok && j.etaSec < 0.85 && !showAll) { return; }
        var jx = toX(j.x), jy = toY(j.y);
        ctx.save();
        ctx.strokeStyle = !j.ok ? "#ef4444" : "#f59e0b";
        ctx.lineWidth = !j.ok ? 2.2 : 1.4;
        ctx.setLineDash([3, 2]);
        ctx.strokeRect(jx - jHalf, jy - jHalf, jHalf * 2, jHalf * 2);
        ctx.setLineDash([]);
        ctx.font = "700 " + Math.max(5, +(fsSm - 0.5).toFixed(1)) + "px Consolas, Segoe UI";
        ctx.textAlign = "center"; ctx.textBaseline = "top";
        var jTxt = !j.ok ? ("核✘" + fx(j.etaSec, 2)) : (mode === "real" ? ("核" + j.hoopText) : ("核" + fx(j.etaSec, 2)));
        drawOutlinedText(ctx, jTxt, jx, jy + jHalf + 2, !j.ok ? "#ef4444" : (light ? "#b45309" : "#fbbf24"), halo);
        ctx.restore();
      });
    }

    // 7) 左上角图题与右上角超限状态徽章（自动区分「梁柱墙」与「楼板」模式）
    if (opts.showTitle !== false && opts.cw && opts.ch) {
      ctx.save();
      var modeNames = slabOnly
        ? { rebar: "楼板计算配筋简图 (cm²/m)", real: lenMode ? "杆件计算长度图 (面内/面外 l0·μ)" : "楼板实配钢筋简图", crack: "楼板跨厚比验算", info: "楼板配筋体检" }
        : { rebar: "梁柱墙配筋简图 (cm²)", real: lenMode ? "杆件计算长度图 (面内/面外 l0·μ)" : "实配钢筋简图", crack: "挠度裂缝简图", info: "应力比与超筋体检" };
      var titleStr = (scene.storyName || "") + " · " + (modeNames[mode] || "配筋简图") + (!slabOnly ? beamDirSuffix(beamDir) : "");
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
      var isUnsafeBadge, badge;
      if (slabOnly) {
        var uSl = st.unsafeSlabCount || 0;
        isUnsafeBadge = uSl > 0;
        badge = uSl > 0
          ? ("✘ 本层楼板超限 " + uSl + " 处（共 " + (st.slabs || 0) + " 块板）")
          : ("✔ 本层楼板全部通过（共 " + (st.slabs || 0) + " 块板 · 绿=板底筋 蓝=支座负筋）");
      } else {
        isUnsafeBadge = (st.unsafeCount || 0) > 0;
        badge = isUnsafeBadge
          ? ("✘ 本层超限 " + st.unsafeCount + " 处（梁" + st.beams + " 柱" + st.columns + " 墙" + st.walls + " 板" + st.slabs + "）")
          : ("✔ 本层全部通过（梁" + st.beams + " 柱" + st.columns + " 墙" + st.walls + " 板" + st.slabs + "）");
      }
      ctx.font = "600 11px Segoe UI, Microsoft YaHei";
      var bw2 = ctx.measureText(badge).width;
      var bx2 = opts.cw - bw2 - 24;
      if (bx2 > 180) {
        ctx.fillStyle = isUnsafeBadge ? "rgba(239,68,68,0.14)" : "rgba(22,163,74,0.12)";
        ctx.strokeStyle = isUnsafeBadge ? "#ef4444" : "#16a34a";
        ctx.fillRect(bx2, 8, bw2 + 16, 24);
        ctx.strokeRect(bx2, 8, bw2 + 16, 24);
        ctx.fillStyle = isUnsafeBadge ? "#dc2626" : (light ? "#15803d" : "#4ade80");
        ctx.fillText(badge, bx2 + 8, 20);
      }
      ctx.restore();
    }
  }

  /* ---------------- 9. 点选命中测试（图层感知，平面图点击直达计算书/板摘要） ---------------- */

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

  function hitTestRebarPlan(scene, tf, px, py, rawLayers) {
    if (!scene || !tf) { return null; }
    var toX = tf.toX, toY = tf.toY, i;
    var layers = rawLayers ? normalizeLayers(rawLayers) : { col: true, beam: true, wall: true, slab: true };

    // 1. 柱优先
    if (layers.col) {
      for (i = 0; i < (scene.columns || []).length; i++) {
        var c = scene.columns[i];
        if (Math.hypot(toX(c.x) - px, toY(c.y) - py) <= 13) {
          return { kind: "col", memberId: c.memberId, item: c };
        }
      }
    }
    // 2. 梁与连梁（按当前梁显示方向 beamDir 优先命中可见方向的梁）
    if (layers.beam) {
      var hDir = layers.beamDir || "both";
      var fallbackHitB = null;
      for (i = 0; i < (scene.beams || []).length; i++) {
        var b = scene.beams[i];
        if (distSeg2D(px, py, toX(b.x1), toY(b.y1), toX(b.x2), toY(b.y2)) <= 9) {
          var hitObjB = { kind: b.isCoupling ? "coupling" : "beam", memberId: b.memberId, item: b };
          if (matchesBeamDir(b.x1, b.y1, b.x2, b.y2, hDir)) { return hitObjB; }
          if (!fallbackHitB) { fallbackHitB = hitObjB; }
        }
      }
      if (fallbackHitB && hDir === "both") { return fallbackHitB; }
    }
    // 3. 剪力墙
    if (layers.wall) {
      for (i = 0; i < (scene.walls || []).length; i++) {
        var w = scene.walls[i];
        if (distSeg2D(px, py, toX(w.x1), toY(w.y1), toX(w.x2), toY(w.y2)) <= 10) {
          return { kind: "wall", areaId: w.areaId, item: w };
        }
      }
    }
    // 4. 楼板（仅在楼板图层开启或未传 layers 时命中）
    if (layers.slab) {
      for (i = 0; i < (scene.slabs || []).length; i++) {
        var sl = scene.slabs[i];
        if (!sl.pts || sl.pts.length < 3) { continue; }
        var sPts = sl.pts.map(function (p) { return { x: toX(p.x), y: toY(p.y) }; });
        if (ptInPoly2D(px, py, sPts)) {
          return { kind: "slab", areaId: sl.areaId, yjkSlabId: sl.yjkSlabId || null, item: sl };
        }
      }
    }
    return null;
  }

  /* ---------------- 10. 纯矢量 SVG 导出 & 全楼多页可打印 HTML ---------------- */

  function exportFloorRebarSVG(scene, opts) {
    opts = opts || {};
    var W = opts.width || 1000, H = opts.height || 740;
    var mode = opts.mode || "rebar";
    var lenMode = (mode === "real" && opts.effLenMode === true);
    var layers = normalizeLayers(opts.layers);
    var beamDir = normalizeBeamDir(opts.beamDir || layers.beamDir);
    var slabOnly = isSlabOnlyMode(layers);
    var pad = 90;
    var bnd = opts.bounds || (scene && scene.bounds) || { minX: 0, maxX: 12, minY: 0, maxY: 12 };
    var spanX = Math.max(1, bnd.maxX - bnd.minX);
    var spanY = Math.max(1, bnd.maxY - bnd.minY);
    var bs = Math.min((W - 2 * pad) / spanX, (H - 2 * pad - 46) / spanY);
    var cxW = (bnd.minX + bnd.maxX) / 2, cyW = (bnd.minY + bnd.maxY) / 2;
    var toX = function (x) { return W / 2 + (x - cxW) * bs; };
    var toY = function (y) { return (H + 24) / 2 - (y - cyW) * bs; };
    // 物理 300mm 细文字：0.30m * bs (px/m)，兼顾小图可读性与大图不膨胀
    var fs300 = +(Math.max(4.5, Math.min(20, 0.30 * bs))).toFixed(2);
    var showAxes = opts.showAxes === true;
    var isCleanKind = (mode === "section" || mode === "crack_only" || mode === "defl");

    var S = [];
    S.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="background:#ffffff;font-family:\'Segoe UI\',\'Microsoft YaHei\',Consolas,sans-serif">');
    S.push('<defs><style>.lbl{paint-order:stroke;stroke:#ffffff;stroke-width:1.6px;stroke-linejoin:round;font-weight:400}</style></defs>');

    // 标题框
    var modeNames = slabOnly
      ? { section: "楼板厚度图 (mm)", load: "楼板荷载平面图 (kN/m²)", rebar: "楼板计算配筋简图 (cm²/m)", real: lenMode ? "杆件计算长度图 (面内/面外 l0·μ)" : "楼板实配钢筋图", uc: "柱墙轴压比简图", crack_only: "楼板裂缝验算图", defl: "楼板挠度验算图", crack: "楼板跨厚比验算", info: "楼板配筋体检" }
      : { section: "截面尺寸图 (mm)", load: "荷载平面图 (kN/m² · kN/m)", rebar: "配筋简图 (cm²)", real: lenMode ? "杆件计算长度图 (面内/面外 l0·μ)" : "实配钢筋图", uc: "柱墙轴压比简图", crack_only: "裂缝宽度图 (mm)", defl: "挠度验算图 (mm)", crack: "挠度裂缝简图", info: "应力比与超筋体检" };
    var st = (scene && scene.stats) || {};
    var uCnt = slabOnly ? (st.unsafeSlabCount || 0) : (st.unsafeCount || 0);
    S.push('<rect x="14" y="10" width="' + (W - 28) + '" height="34" rx="4" fill="#f8fafc" stroke="#cbd5e1"/>');
    S.push('<text x="26" y="31" font-size="13.5" font-weight="500" fill="#0f172a">' + escXml((scene.storyName || "楼层") + " · " + (modeNames[mode] || "配筋简图") + (!slabOnly ? beamDirSuffix(beamDir) : "")) + '</text>');
    var rightText = slabOnly
      ? (mode === "load" ? ("共 " + (st.slabs || 0) + " 块板" + (scene.autoSlabSelfWeight ? " · 板面为附加D/L" : " · 板面为总D/L"))
          : ((uCnt > 0 ? ("✘ 楼板超限 " + uCnt + " 处") : "✔ 楼板全部通过") + " · 共 " + (st.slabs || 0) + " 块板"))
      : ((mode === "section" || mode === "load")
          ? ("梁" + (st.beams || 0) + " 柱" + (st.columns || 0) + " 墙" + (st.walls || 0) + " 板" + (st.slabs || 0) + (mode === "load" ? (scene.autoSlabSelfWeight ? " · 附D/L" : " · 总D/L") : ""))
          : ((uCnt > 0 ? ("✘ 超限 " + uCnt + " 处") : "✔ 全部通过") + " · 梁" + (st.beams || 0) + " 柱" + (st.columns || 0) + " 墙" + (st.walls || 0) + " 板" + (st.slabs || 0)));
    S.push('<text x="' + (W - 26) + '" y="31" text-anchor="end" font-size="11.5" font-weight="400" fill="' + ((mode !== "section" && mode !== "load" && uCnt > 0) ? '#dc2626' : '#334155') + '">' + escXml(rightText) + '</text>');

    // 1. 轴网（默认导出不显示轴线，仅 opts.showAxes === true 时绘制）
    if (showAxes && layers.grid) (scene.gridLines || []).forEach(function (ln) {
      var x1 = toX(ln.x1), y1 = toY(ln.y1), x2 = toX(ln.x2), y2 = toY(ln.y2);
      var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
      var ux = dx / L, uy = dy / L, ext = 24;
      S.push('<line x1="' + fx(x1 - ux * ext, 1) + '" y1="' + fx(y1 - uy * ext, 1) + '" x2="' + fx(x2 + ux * ext, 1) + '" y2="' + fx(y2 + uy * ext, 1) + '" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="8 4 2 4"/>');
      var bx = x1 - ux * (ext + 13), by = y1 - uy * (ext + 13);
      S.push('<circle cx="' + fx(bx, 1) + '" cy="' + fx(by, 1) + '" r="10.5" fill="#fff" stroke="#64748b"/>');
      S.push('<text x="' + fx(bx, 1) + '" y="' + fx(by + 3.5, 1) + '" text-anchor="middle" font-size="10" font-weight="600" fill="#334155">' + escXml(ln.label) + '</text>');
    });

    // 2. 楼板几何底面（始终保留）
    (scene.slabs || []).forEach(function (sl) {
      if (!sl.pts || sl.pts.length < 3) { return; }
      var pStr = sl.pts.map(function (p) { return fx(toX(p.x), 1) + "," + fx(toY(p.y), 1); }).join(" ");
      var fillS = !layers.slab ? 'rgba(148,163,184,0.035)' : (!sl.ok ? 'rgba(239,68,68,0.16)' : (sl.pi ? 'rgba(16,185,129,0.06)' : 'rgba(148,163,184,0.06)'));
      var strokeS = (layers.slab && !sl.ok) ? '#ef4444' : '#e2e8f0';
      S.push('<polygon points="' + pStr + '" fill="' + fillS + '" stroke="' + strokeS + '" stroke-width="1"/>');
    });

    var showBeams = mode === "load" ? true : layers.beam;
    var showCols = mode === "load" ? false : layers.col;
    var showWalls = mode === "load" ? false : layers.wall;
    // 3. 剪力墙（几何墙线始终保留；layers.wall=true 时附加分布筋/边缘构件文字）
    (scene.walls || []).forEach(function (w) {
      var x1 = toX(w.x1), y1 = toY(w.y1), x2 = toX(w.x2), y2 = toY(w.y2);
      var caW = canonicalLineAngle(x1, y1, x2, y2);
      var drawDeg = caW.ang * 180 / Math.PI;
      var colW = !showWalls ? "#94a3b8" : (!w.ok ? "#dc2626" : "#be123c");
      S.push('<line x1="' + fx(x1, 1) + '" y1="' + fx(y1, 1) + '" x2="' + fx(x2, 1) + '" y2="' + fx(y2, 1) + '" stroke="' + colW + '" stroke-width="' + fx(Math.max(5, Math.min(12, w.t * bs * 0.72)), 1) + '"/>');
      if (!showWalls) { return; }
      var wt = formatWallTexts(w, mode, Array.isArray(scene.edgeMembers) && scene.edgeMembers.length > 0);
      if (wt.mid || wt.edge) {
        var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        var wFill = (mode === "section") ? "#334155" : colW;
        S.push('<g transform="translate(' + fx(mx, 1) + ',' + fx(my, 1) + ') rotate(' + fx(drawDeg, 1) + ')">');
        if (wt.mid) { S.push('<text class="lbl" x="0" y="' + fx(-fs300 * 0.65, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + wFill + '">' + escXml(wt.mid) + '</text>'); }
        if (wt.edge) { S.push('<text class="lbl" x="0" y="' + fx(fs300 * 1.25, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + (!w.ok ? '#dc2626' : '#b45309') + '">' + escXml(wt.edge) + '</text>'); }
        S.push('</g>');
      }
    });

    // 3B. 剪力墙边缘构件阴影区与引出文字（SVG 矢量）
    if (showWalls && layers.edge !== false && Array.isArray(scene.edgeMembers) && scene.edgeMembers.length && mode !== "load" && mode !== "crack_only" && mode !== "defl") {
      scene.edgeMembers.forEach(function (em) {
        if (!em || !Array.isArray(em.polyWorld) || em.polyWorld.length < 3) { return; }
        var epStr = em.polyWorld.map(function (p) { return fx(toX(p.x), 1) + "," + fx(toY(p.y), 1); }).join(" ");
        S.push('<polygon points="' + epStr + '" fill="' + (em.isYbz ? 'rgba(217,119,6,0.38)' : 'rgba(14,165,233,0.28)') + '" stroke="' + (em.isYbz ? '#b45309' : '#0284c7') + '" stroke-width="0.9"/>');
        if (mode !== "uc" && mode !== "section") {
          var eLblS = (mode === "real")
            ? ((em.code || em.edgeKind) + " " + (em.barSpec || "") + "/" + (em.hoopSpec || ""))
            : ((em.code || em.edgeKind) + " As=" + fx(em.asProvCm2, 1) + (em.isYbz ? (" λv=" + fx(em.lambdaV, 2)) : ""));
          S.push('<text class="lbl" x="' + fx(toX(em.x) + 4, 1) + '" y="' + fx(toY(em.y) - 4, 1) + '" font-size="' + fs300 + '" fill="' + (em.isYbz ? '#92400e' : '#0369a1') + '">' + escXml(eLblS) + '</text>');
        }
      });
    }

    // 4. 梁与连梁（几何梁线始终保留；按方向过滤 beamDir 输出配筋标注）
    (scene.beams || []).forEach(function (b) {
      var x1 = toX(b.x1), y1 = toY(b.y1), x2 = toX(b.x2), y2 = toY(b.y2);
      var len = Math.hypot(x2 - x1, y2 - y1);
      if (len < 4) { return; }
      var dirOkS = matchesBeamDir(b.x1, b.y1, b.x2, b.y2, beamDir);
      var showThisB = (mode === "load") ? dirOkS : (layers.beam && dirOkS);
      var sc = !showThisB ? "#cbd5e1" : ((mode === "load") ? "#334155" : (!b.ok ? "#dc2626" : (b.isCoupling ? "#d97706" : "#334155")));
      var sw = !showThisB ? "1.1" : ((mode === "load") ? "1.8" : (b.ok ? (b.isCoupling ? "3" : "2") : "3.5"));
      S.push('<line x1="' + fx(x1, 1) + '" y1="' + fx(y1, 1) + '" x2="' + fx(x2, 1) + '" y2="' + fx(y2, 1) + '" stroke="' + sc + '" stroke-width="' + sw + '"' + (b.isCoupling ? ' stroke-dasharray="6 3"' : '') + '/>');
      if (!showThisB) { return; }
      if (mode === "load") {
        var dl = b.directLoad || {}, xl = b.xferLoad || null;
        var dParts = [], xParts = [];
        if (Math.abs(num(dl.qD, 0)) > 1e-4) { dParts.push("恒" + fx(Math.abs(num(dl.qD, 0)), 1)); }
        if (Math.abs(num(dl.qL, 0)) > 1e-4) { dParts.push("活" + fx(Math.abs(num(dl.qL, 0)), 1)); }
        if (xl) {
          if (Math.abs(num(xl.peakD, 0)) > 1e-4) { xParts.push("导恒" + fx(Math.abs(num(xl.peakD, 0)), 1)); }
          if (Math.abs(num(xl.peakL, 0)) > 1e-4) { xParts.push("导活" + fx(Math.abs(num(xl.peakL, 0)), 1)); }
        }
        if (dParts.length || xParts.length) {
          var caL = canonicalLineAngle(x1, y1, x2, y2);
          var mxL = (x1 + x2) / 2, myL = (y1 + y2) / 2;
          S.push('<g transform="translate(' + fx(mxL, 1) + ',' + fx(myL, 1) + ') rotate(' + fx(caL.ang * 180 / Math.PI, 1) + ')">');
          if (dParts.length) {
            S.push('<text class="lbl" x="0" y="' + fx(-fs300 * 0.48, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="#b45309">' + escXml(dParts.join(" ")) + '</text>');
          }
          if (xParts.length) {
            S.push('<text class="lbl" x="0" y="' + fx(fs300 * 1.15, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="#0284c7">' + escXml(xParts.join(" ")) + '</text>');
          }
          S.push('</g>');
        }
        return;
      }
      if (!showBeams) { return; }
      var ca = canonicalLineAngle(x1, y1, x2, y2);
      var drawDeg = ca.ang * 180 / Math.PI, flipped = ca.flipped;
      var mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      var isPingfaSvg = (mode === "real" && b.pi && b.pi.kind !== "steel" && !lenMode);
      if (isPingfaSvg) { return; }

      var bt = formatBeamTexts(b, mode, scene.isEnvelope, lenMode);
      var sepSvg = (mode === "real") ? "/" : "-";
      var failThis = (mode === "section") ? false
        : (mode === "crack_only") ? !!(b.pi && b.pi.crackAllow > 0 && b.pi.crack > b.pi.crackAllow + 1e-6)
        : (mode === "defl") ? !!(b.pi && b.pi.deflAllow > 0 && b.pi.defl > b.pi.deflAllow + 1e-6)
        : !b.ok;
      var colTop = failThis ? "#dc2626" : (mode === "section" ? "#1e293b" : (mode === "real" ? "#1d4ed8" : "#15803d"));
      var colBot = failThis ? "#dc2626" : (mode === "real" ? "#0f766e" : "#15803d");
      var colStir = failThis ? "#dc2626" : (b.isCoupling ? "#b45309" : "#0369a1");
      var dyTop = fx(-fs300 * 0.50, 1);
      var dyBot = fx(fs300 * 1.15, 1);
      var dyOut = fx(bt.bot.length ? (fs300 * 2.25) : (fs300 * 1.15), 1);
      if (bt.top.length || bt.bot.length || bt.outer) {
        S.push('<g transform="translate(' + fx(mx, 1) + ',' + fx(my, 1) + ') rotate(' + fx(drawDeg, 1) + ')">');
        if (bt.top.length === 3) {
          var tL = flipped ? bt.top[2] : bt.top[0], tM = bt.top[1], tR = flipped ? bt.top[0] : bt.top[2];
          S.push('<text class="lbl" x="0" y="' + dyTop + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + colTop + '">' + escXml(tL + sepSvg + tM + sepSvg + tR) + '</text>');
        } else if (bt.top.length) {
          S.push('<text class="lbl" x="0" y="' + dyTop + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + colTop + '">' + escXml(bt.top.join(" ")) + '</text>');
        }
        if (bt.bot.length === 3) {
          var bL = flipped ? bt.bot[2] : bt.bot[0], bM = bt.bot[1], bR = flipped ? bt.bot[0] : bt.bot[2];
          S.push('<text class="lbl" x="0" y="' + dyBot + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + colBot + '">' + escXml(bL + sepSvg + bM + sepSvg + bR) + '</text>');
        } else if (bt.bot.length) {
          S.push('<text class="lbl" x="0" y="' + dyBot + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + colBot + '">' + escXml(bt.bot.join(" ")) + '</text>');
        }
        if (bt.outer) {
          S.push('<text class="lbl" x="0" y="' + dyOut + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + colStir + '">' + escXml(bt.outer) + '</text>');
        }
        S.push('</g>');
      }
    });

    // 4b. 矢量 SVG：22G101-1 连续梁平法标注（方向过滤 + YJK 归并同号简标 + 竖线引出多行集中标注 + 原位标注）
    if (showBeams && mode === "real" && !lenMode) {
      var pfChainsSvg = groupContinuousBeams(scene);
      var renderedFullCodeS = {};
      pfChainsSvg.forEach(function (ch) {
        if (!matchesBeamDir(ch.x1, ch.y1, ch.x2, ch.y2, beamDir)) { return; }
        var cx1 = toX(ch.x1), cy1 = toY(ch.y1), cx2 = toX(ch.x2), cy2 = toY(ch.y2);
        var cLenPx = Math.hypot(cx2 - cx1, cy2 - cy1);
        if (cLenPx < 24) { return; }
        var compactFlagS = (opts.compactMergedDup !== undefined) ? !!opts.compactMergedDup : (ch.compactDup !== false);
        var isCompactDupS = compactFlagS && (ch.mergeCount > 1) && !!renderedFullCodeS[ch.code] && ch.allOk;
        if (!isCompactDupS) { renderedFullCodeS[ch.code] = true; }

        var caC = canonicalLineAngle(cx1, cy1, cx2, cy2);
        var drawDegC = caC.ang * 180 / Math.PI, flipC = caC.flipped;
        var ox = flipC ? cx2 : cx1, oy = flipC ? cy2 : cy1;
        var udx = Math.cos(caC.ang), udy = Math.sin(caC.ang);
        function toLocalS(wx, wy) {
          var sx = toX(wx) - ox, sy = toY(wy) - oy;
          return { x: sx * udx + sy * udy, y: -sx * udy + sy * udx };
        }
        var failC = !ch.allOk;
        var sColHead = failC ? "#dc2626" : (ch.isCoupling ? "#b45309" : "#0f172a");
        var sColStir = failC ? "#dc2626" : "#0369a1";
        var sColTop = failC ? "#dc2626" : "#1d4ed8";
        var sColBot = failC ? "#dc2626" : "#0f766e";
        var sColExtra = failC ? "#dc2626" : "#7e22ce";
        var leaderCol = failC ? "#dc2626" : (ch.isCoupling ? "#b45309" : "#475569");
        var fsPf = Math.max(7.5, fs300 * 0.94);
        var lineHS = Math.max(10.5, fsPf * 1.24);
        var hasAnyTopSupS = !isCompactDupS && (ch.supportTops.some(Boolean) || ch.spanInSitu.some(function (x) { return !!x.midTop; }));
        var yNearTopS = -fs300 * 0.45;
        var yBotS = fs300 * 1.12;

        S.push('<g transform="translate(' + fx(ox, 1) + ',' + fx(oy, 1) + ') rotate(' + fx(drawDegC, 1) + ')">');
        if (!isCompactDupS) {
          ch.verts.forEach(function (v, vi) {
            var detS = (ch.supportDetails && ch.supportDetails[vi]) || null;
            var txt = ch.supportTops[vi];
            if (!txt && !(detS && (detS.left || detS.right))) { return; }
            var lp = toLocalS(v.x, v.y);
            if (vi === 0) {
              S.push('<text class="lbl" x="' + fx(lp.x + (flipC ? -12 : 12), 1) + '" y="' + fx(yNearTopS, 1) + '" text-anchor="' + (flipC ? "end" : "start") + '" font-size="' + fs300 + '" fill="' + sColTop + '">' + escXml(txt) + '</text>');
            } else if (vi === ch.verts.length - 1) {
              S.push('<text class="lbl" x="' + fx(lp.x + (flipC ? 12 : -12), 1) + '" y="' + fx(yNearTopS, 1) + '" text-anchor="' + (flipC ? "start" : "end") + '" font-size="' + fs300 + '" fill="' + sColTop + '">' + escXml(txt) + '</text>');
            } else if (detS && detS.merged === false) {
              var leftStrS = flipC ? detS.right : detS.left;
              var rightStrS = flipC ? detS.left : detS.right;
              if (leftStrS) {
                S.push('<text class="lbl" x="' + fx(lp.x - 10, 1) + '" y="' + fx(yNearTopS, 1) + '" text-anchor="end" font-size="' + fs300 + '" fill="' + sColTop + '">' + escXml(leftStrS) + '</text>');
              }
              if (rightStrS) {
                S.push('<text class="lbl" x="' + fx(lp.x + 10, 1) + '" y="' + fx(yNearTopS, 1) + '" text-anchor="start" font-size="' + fs300 + '" fill="' + sColTop + '">' + escXml(rightStrS) + '</text>');
              }
            } else {
              S.push('<text class="lbl" x="' + fx(lp.x, 1) + '" y="' + fx(yNearTopS - 1.5, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + sColTop + '">' + escXml(txt) + '</text>');
            }
          });
          ch.spans.forEach(function (sp, si) {
            var info = ch.spanInSitu[si];
            var mp = toLocalS(0.5 * (sp.x1 + sp.x2), 0.5 * (sp.y1 + sp.y2));
            if (info.midTop) {
              S.push('<text class="lbl" x="' + fx(mp.x, 1) + '" y="' + fx(yNearTopS, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + sColTop + '">' + escXml(info.midTop) + '</text>');
            }
            if (info.midBot) {
              S.push('<text class="lbl" x="' + fx(mp.x, 1) + '" y="' + fx(yBotS, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + sColBot + '">' + escXml(info.midBot) + '</text>');
            }
            if (info.extra) {
              var eyS = info.midBot ? (yBotS + fs300 * 1.15) : yBotS;
              S.push('<text class="lbl" x="' + fx(mp.x, 1) + '" y="' + fx(eyS, 1) + '" text-anchor="middle" font-size="' + fx(fsPf, 1) + '" fill="' + sColStir + '">' + escXml(info.extra) + '</text>');
            }
          });
        }

        // 主次梁相交处附加箍筋（3+3 短横线）与吊筋简符（按物理交点始终绘出）
        (ch.intersections || []).forEach(function (ix) {
          var ipS = toLocalS(ix.x, ix.y);
          for (var tkS = 1; tkS <= 3; tkS++) {
            var dxTS = 4.2 + tkS * 2.4;
            S.push('<line x1="' + fx(ipS.x - dxTS, 1) + '" y1="-4.2" x2="' + fx(ipS.x - dxTS, 1) + '" y2="4.2" stroke="' + sColExtra + '" stroke-width="1.1"/>');
            S.push('<line x1="' + fx(ipS.x + dxTS, 1) + '" y1="-4.2" x2="' + fx(ipS.x + dxTS, 1) + '" y2="4.2" stroke="' + sColExtra + '" stroke-width="1.1"/>');
          }
          if (ix.hangerText) {
            S.push('<polyline points="' + fx(ipS.x - 15, 1) + ',-4.5 ' + fx(ipS.x - 8, 1) + ',4.5 ' + fx(ipS.x + 8, 1) + ',4.5 ' + fx(ipS.x + 15, 1) + ',-4.5" fill="none" stroke="' + sColExtra + '" stroke-width="1.1"/>');
          }
          S.push('<text class="lbl" x="' + fx(ipS.x, 1) + '" y="' + fx(yNearTopS - 2, 1) + '" text-anchor="middle" font-size="' + fx(Math.max(7, fsPf * 0.9), 1) + '" fill="' + sColExtra + '">' + escXml(ix.label) + '</text>');
        });

        var anchorIdx = 0, bestAnchorScoreS = -1e9;
        ch.spans.forEach(function (sp, si) {
          var hasMidT = !!(ch.spanInSitu[si] && ch.spanInSitu[si].midTop);
          var hasIx = (ch.intersections || []).some(function (ix) { return ix.spanIdx === si; });
          var isMidPref = (si === Math.floor(ch.spans.length * 0.5)) ? 0.8 : 0;
          var scA = sp.lenM + isMidPref - (hasMidT ? 4.0 : 0) - (hasIx ? 2.0 : 0);
          if (scA > bestAnchorScoreS) { bestAnchorScoreS = scA; anchorIdx = si; }
        });
        var aSp = ch.spans[anchorIdx];
        if (isCompactDupS) {
          var mpDupS = toLocalS(0.5 * (aSp.x1 + aSp.x2), 0.5 * (aSp.y1 + aSp.y2));
          S.push('<text class="lbl" x="' + fx(mpDupS.x, 1) + '" y="' + fx(yNearTopS, 1) + '" text-anchor="middle" font-size="' + fx(fsPf, 1) + '" font-weight="700" fill="' + sColHead + '">' + escXml(ch.code) + '</text>');
        } else {
          var ap = toLocalS(aSp.x1 + (aSp.x2 - aSp.x1) * 0.42, aSp.y1 + (aSp.y2 - aSp.y1) * 0.42);
          var alignRight = (ap.x > cLenPx * 0.72);
          var txSide = alignRight ? -5 : 5;
          var anchorAttr = alignRight ? "end" : "start";
          var nL = ch.centralLines.length;
          var gapBase = hasAnyTopSupS ? (fs300 * 1.65 + 7) : 12;
          var yTopLine = -(gapBase + nL * lineHS);
          S.push('<line x1="' + fx(ap.x, 1) + '" y1="0" x2="' + fx(ap.x, 1) + '" y2="' + fx(yTopLine + 2, 1) + '" stroke="' + leaderCol + '" stroke-width="1.1"/>');
          S.push('<circle cx="' + fx(ap.x, 1) + '" cy="0" r="2.1" fill="' + leaderCol + '"/>');
          ch.centralLines.forEach(function (ln, li) {
            var ry = yTopLine + (li + 0.82) * lineHS;
            var rCol = ln.role === "head" ? sColHead : (ln.role === "stir" ? sColStir : (ln.role === "extra" ? sColExtra : sColTop));
            var fw = ln.role === "head" ? ' font-weight="700"' : '';
            S.push('<text class="lbl" x="' + fx(ap.x + txSide, 1) + '" y="' + fx(ry, 1) + '" text-anchor="' + anchorAttr + '" font-size="' + fx(fsPf, 1) + '"' + fw + ' fill="' + rCol + '">' + escXml(ln.text) + '</text>');
          });
        }
        S.push('</g>');
      });
    }

    // 5. 柱（几何截面始终保留；layers.col=true 时附加引出线与柱配筋标注）
    (scene.columns || []).forEach(function (c) {
      var cx = toX(c.x), cy = toY(c.y);
      var bw = Math.max(9, Math.min(26, num(c.sec && (c.sec.b || c.sec.d), 0.5) * bs));
      var bh = Math.max(9, Math.min(26, num(c.sec && (c.sec.h || c.sec.d), 0.5) * bs));
      var fillC = !showCols ? '#475569' : (!c.ok ? '#dc2626' : '#0f172a');
      var stSvg = (c.sec && c.sec.type) || "rect";
      var stAttr = !showCols ? ' stroke="#334155" stroke-width="0.8"' : '';
      if (stSvg === "circle") {
        S.push('<circle cx="' + fx(cx, 1) + '" cy="' + fx(cy, 1) + '" r="' + fx(Math.max(bw, bh) / 2, 1) + '" fill="' + fillC + '"' + stAttr + '/>');
      } else if (stSvg === "pipe") {
        var roS = Math.max(bw, bh) / 2;
        var riS = Math.max(2.2, roS * (1 - Math.max(0.18, Math.min(0.38, num(c.sec && c.sec.t, 0.01) / Math.max(num(c.sec && c.sec.d, 0.3), 0.05) * 2.2))));
        S.push('<circle cx="' + fx(cx, 1) + '" cy="' + fx(cy, 1) + '" r="' + fx(roS, 1) + '" fill="' + fillC + '" stroke="' + fillC + '" stroke-width="0.8"/>');
        S.push('<circle cx="' + fx(cx, 1) + '" cy="' + fx(cy, 1) + '" r="' + fx(riS, 1) + '" fill="#ffffff" stroke="' + fillC + '" stroke-width="0.6"/>');
      } else if (stSvg === "box") {
        var twS = Math.max(2.0, Math.min(bw * 0.30, (num(c.sec && (c.sec.tw || c.sec.t), 0.01) / Math.max(num(c.sec && c.sec.b, 0.3), 0.05)) * bw * 2.2));
        var tfS = Math.max(2.0, Math.min(bh * 0.30, (num(c.sec && (c.sec.tf || c.sec.t || c.sec.tw), 0.01) / Math.max(num(c.sec && c.sec.h, 0.3), 0.05)) * bh * 2.2));
        S.push('<rect x="' + fx(cx - bw / 2, 1) + '" y="' + fx(cy - bh / 2, 1) + '" width="' + fx(bw, 1) + '" height="' + fx(bh, 1) + '" fill="' + fillC + '"' + stAttr + '/>');
        S.push('<rect x="' + fx(cx - bw / 2 + twS, 1) + '" y="' + fx(cy - bh / 2 + tfS, 1) + '" width="' + fx(Math.max(2, bw - 2 * twS), 1) + '" height="' + fx(Math.max(2, bh - 2 * tfS), 1) + '" fill="#ffffff" stroke="' + fillC + '" stroke-width="0.6"/>');
      } else if (stSvg === "I") {
        var xLS = cx - bw / 2, xRS = cx + bw / 2, yTS = cy - bh / 2, yBS = cy + bh / 2;
        var twIS = Math.max(2.2, Math.min(bw * 0.32, (num(c.sec && c.sec.tw, 0.01) / Math.max(num(c.sec && c.sec.b, 0.2), 0.05)) * bw * 2.4));
        var tfIS = Math.max(2.4, Math.min(bh * 0.28, (num(c.sec && c.sec.tf, 0.014) / Math.max(num(c.sec && c.sec.h, 0.4), 0.05)) * bh * 2.4));
        var ptsI = [
          [xLS, yTS], [xRS, yTS], [xRS, yTS + tfIS], [cx + twIS / 2, yTS + tfIS],
          [cx + twIS / 2, yBS - tfIS], [xRS, yBS - tfIS], [xRS, yBS], [xLS, yBS],
          [xLS, yBS - tfIS], [cx - twIS / 2, yBS - tfIS], [cx - twIS / 2, yTS + tfIS], [xLS, yTS + tfIS]
        ].map(function (q) { return fx(q[0], 1) + "," + fx(q[1], 1); }).join(" ");
        S.push('<polygon points="' + ptsI + '" fill="' + fillC + '"' + stAttr + '/>');
      } else {
        S.push('<rect x="' + fx(cx - bw / 2, 1) + '" y="' + fx(cy - bh / 2, 1) + '" width="' + fx(bw, 1) + '" height="' + fx(bh, 1) + '" fill="' + fillC + '"' + stAttr + '/>');
      }
      if (!showCols) { return; }
      var cLines = formatColumnLines(c, mode, scene.isEnvelope, lenMode);
      if (!cLines.length) { return; }
      var q = c.quadrant || QUADRANTS[0];
      var lead = Math.max(18, Math.max(bw, bh) * 0.5 + fs300 * 1.1);
      var tx = cx + q.dx * lead, ty = cy + q.dy * lead;
      S.push('<line x1="' + fx(cx + q.dx * bw * 0.45, 1) + '" y1="' + fx(cy + q.dy * bh * 0.45, 1) + '" x2="' + fx(tx, 1) + '" y2="' + fx(ty, 1) + '" stroke="#94a3b8" stroke-width="0.8"/>');
      var anchor = q.align === "right" ? "end" : "start";
      var cFill = (mode === "section") ? "#1e293b" : (!c.ok ? '#dc2626' : '#7c2d12');
      var cStep = fs300 * 1.22;
      cLines.forEach(function (ln, idx) {
        var yl = q.dy < 0 ? (ty - (cLines.length - 1 - idx) * cStep) : (ty + (idx + 1) * cStep);
        S.push('<text class="lbl" x="' + fx(tx + q.dx * 2, 1) + '" y="' + fx(yl, 1) + '" text-anchor="' + anchor + '" font-size="' + fs300 + '" fill="' + cFill + '">' + escXml(ln) + '</text>');
      });
    });

    // 5A-2. 上层梁上柱 / 转换柱投影轮廓（虚线空心框 + 上方「上柱」标注）
    (scene.upperColumns || []).forEach(function (c) {
      var cx = toX(c.x), cy = toY(c.y);
      var st = (c.sec && c.sec.type) || "rect";
      var bw = Math.max(10, Math.min(26, num(c.sec && (c.sec.b || c.sec.d), 0.5) * bs));
      var bh = Math.max(10, Math.min(26, num(c.sec && (c.sec.h || c.sec.d), 0.5) * bs));
      var strokeU = !layers.col ? "#94a3b8" : (!c.ok ? "#dc2626" : "#0f766e");
      var fillU = !c.ok ? "rgba(220,38,38,0.12)" : "rgba(15,118,110,0.08)";
      if (st === "circle" || st === "pipe") {
        var rU = Math.max(bw, bh) / 2;
        S.push('<circle cx="' + fx(cx, 1) + '" cy="' + fx(cy, 1) + '" r="' + fx(rU, 1) + '" fill="' + fillU + '" stroke="' + strokeU + '" stroke-width="1.5" stroke-dasharray="4 2.5"/>');
      } else {
        S.push('<rect x="' + fx(cx - bw / 2, 1) + '" y="' + fx(cy - bh / 2, 1) + '" width="' + fx(bw, 1) + '" height="' + fx(bh, 1) + '" fill="' + fillU + '" stroke="' + strokeU + '" stroke-width="1.5" stroke-dasharray="4 2.5"/>');
        S.push('<line x1="' + fx(cx - bw / 2 + 1.5, 1) + '" y1="' + fx(cy - bh / 2 + 1.5, 1) + '" x2="' + fx(cx + bw / 2 - 1.5, 1) + '" y2="' + fx(cy + bh / 2 - 1.5, 1) + '" stroke="' + strokeU + '" stroke-width="0.7" opacity="0.55"/>');
        S.push('<line x1="' + fx(cx + bw / 2 - 1.5, 1) + '" y1="' + fx(cy - bh / 2 + 1.5, 1) + '" x2="' + fx(cx - bw / 2 + 1.5, 1) + '" y2="' + fx(cy + bh / 2 - 1.5, 1) + '" stroke="' + strokeU + '" stroke-width="0.7" opacity="0.55"/>');
      }
      if (layers.col && mode !== "crack_only" && mode !== "defl") {
        var uLbl = (mode === "section") ? ("上柱 " + secDimLabel(c.sec, 0.4, 0.4)) : "上柱";
        S.push('<text class="lbl" x="' + fx(cx, 1) + '" y="' + fx(cy - bh / 2 - 3, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + strokeU + '">' + escXml(uLbl) + '</text>');
      }
    });

    // 5B. 楼板标注（截面模式显示板厚 h=xxx；荷载模式显示板荷载 D/L；配筋/实配模式在 layers.slab=true 时绘制双向底筋与支座负筋）
    if (mode === "load" && (scene.slabs || []).length) {
      (scene.slabs || []).forEach(function (sl) {
        if (!sl.pts || sl.pts.length < 3) { return; }
        var bbL = slabBBox(sl.pts);
        var cxL = 0.5 * (toX(bbL.minX) + toX(bbL.maxX)), cyL = 0.5 * (toY(bbL.maxY) + toY(bbL.minY));
        if (sl.isOpening) {
          S.push('<text class="lbl" x="' + fx(cxL, 1) + '" y="' + fx(cyL + fs300 * 0.35, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="#64748b">板洞</text>');
          return;
        }
        var sld = sl.loads || {};
        var qDs = Math.abs(num(sld.D, 0)), qLs = Math.abs(num(sld.L, 0));
        var dPrefix = scene.autoSlabSelfWeight ? "附D=" : "D=";
        var l1 = dPrefix + fx(qDs, 1) + " L=" + fx(qLs, 1);
        var hMmL = (sl.pi && sl.pi.hMm) || Math.round(num(sl.t, 0.12) * 1000);
        S.push('<text class="lbl" x="' + fx(cxL, 1) + '" y="' + fx(cyL - fs300 * 0.15, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="#0f766e">' + escXml(l1) + '</text>');
        S.push('<text class="lbl" x="' + fx(cxL, 1) + '" y="' + fx(cyL + fs300 * 1.1, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="#475569">h=' + hMmL + '</text>');
      });
    } else if (mode === "section" && (scene.slabs || []).length) {
      (scene.slabs || []).forEach(function (sl) {
        if (!sl.pts || sl.pts.length < 3) { return; }
        var bb = slabBBox(sl.pts);
        var cxS = 0.5 * (toX(bb.minX) + toX(bb.maxX)), cyS = 0.5 * (toY(bb.maxY) + toY(bb.minY));
        var hMm = (sl.pi && sl.pi.hMm) || Math.round(num(sl.t, 0.12) * 1000);
        S.push('<text class="lbl" x="' + fx(cxS, 1) + '" y="' + fx(cyS + fs300 * 0.35, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="#475569">h=' + hMm + '</text>');
      });
    } else if (layers.slab && mode !== "crack_only" && mode !== "defl") {
      (scene.slabs || []).forEach(function (sl) {
        if (!sl.pts || sl.pts.length < 3) { return; }
        var bb = slabBBox(sl.pts);
        var sx1 = toX(bb.minX), sx2 = toX(bb.maxX), sy1 = toY(bb.maxY), sy2 = toY(bb.minY);
        var pw = Math.abs(sx2 - sx1), ph = Math.abs(sy2 - sy1);
        var cx = 0.5 * (sx1 + sx2), cy = 0.5 * (sy1 + sy2);
        var pi = sl.pi;
        if (!pi) {
          S.push('<text class="lbl" x="' + fx(cx, 1) + '" y="' + fx(cy + 3, 1) + '" text-anchor="middle" font-size="9.5" fill="#64748b">' + escXml("h=" + Math.round(sl.t * 1000)) + '</text>');
          return;
        }
        var cBar = !sl.ok ? "#dc2626" : "#15803d";
        if (mode === "info") {
          var tInfo = sl.ok ? ("板✔ η=" + fx(pi.maxEta, 2)) : ("✘ " + ((pi.failTags && pi.failTags.join("/")) || "板超限"));
          S.push('<text class="lbl" x="' + fx(cx, 1) + '" y="' + fx(cy + 3, 1) + '" text-anchor="middle" font-size="10" fill="' + cBar + '">' + escXml(tInfo) + '</text>');
          return;
        }
        var txtX = mode === "real" ? (pi.specBotXText || pi.specXText || "Φ8@200") : fx(num(pi.asBotXcm2m, pi.asXcm2m), 1);
        var txtY = mode === "real" ? (pi.specBotYText || pi.specYText || "Φ8@200") : fx(num(pi.asBotYcm2m, pi.asYcm2m), 1);
        var yLineY = cy + Math.min(12, ph * 0.10);
        var xLineX = cx - Math.min(14, pw * 0.12);
        var hX = Math.max(12, Math.min(pw * 0.24, pw * 0.5 - 24));
        var hY = Math.max(12, Math.min(ph * 0.24, ph * 0.5 - 24));
        var hk = 5.5;
        if (pw >= 44) {
          S.push('<polyline points="' + fx(cx - hX + hk, 1) + ',' + fx(yLineY - hk, 1) + ' ' + fx(cx - hX, 1) + ',' + fx(yLineY, 1) + ' ' + fx(cx + hX, 1) + ',' + fx(yLineY, 1) + ' ' + fx(cx + hX - hk, 1) + ',' + fx(yLineY - hk, 1) + '" fill="none" stroke="' + cBar + '" stroke-width="1.4"/>');
        }
        S.push('<text class="lbl" x="' + fx(cx + Math.min(8, pw * 0.06), 1) + '" y="' + fx(yLineY - 4, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + cBar + '">' + escXml(txtX) + '</text>');
        if (ph >= 44) {
          S.push('<polyline points="' + fx(xLineX - hk, 1) + ',' + fx(cy + hY - hk, 1) + ' ' + fx(xLineX, 1) + ',' + fx(cy + hY, 1) + ' ' + fx(xLineX, 1) + ',' + fx(cy - hY, 1) + ' ' + fx(xLineX - hk, 1) + ',' + fx(cy - hY + hk, 1) + '" fill="none" stroke="' + cBar + '" stroke-width="1.4"/>');
        }
        S.push('<g transform="translate(' + fx(xLineX - 4, 1) + ',' + fx(cy - Math.min(6, ph * 0.05), 1) + ') rotate(-90)">');
        S.push('<text class="lbl" x="0" y="0" text-anchor="middle" font-size="' + fs300 + '" fill="' + cBar + '">' + escXml(txtY) + '</text></g>');
        S.push('<text class="lbl" x="' + fx(Math.max(sx1, sx2) - 8, 1) + '" y="' + fx(Math.max(sy1, sy2) - 6, 1) + '" text-anchor="end" font-size="' + fs300 + '" fill="#64748b">h=' + (pi.hMm || Math.round(sl.t * 1000)) + '</text>');
      });

      if (mode === "rebar" || mode === "real") {
        collectMergedSlabSupports(scene.slabs).forEach(function (sup) {
          var sx = toX(sup.x), sy = toY(sup.y);
          var cSup = !sup.ok ? "#dc2626" : "#1d4ed8";
          var label = mode === "real" ? sup.spec : fx(sup.asCm2m, 1);
          var hk = 5;
          if (sup.dir === "x") {
            var armL = sup.negSpan > 0 ? Math.max(12, Math.min(34, sup.negSpan * bs * 0.20)) : 0;
            var armR = sup.posSpan > 0 ? Math.max(12, Math.min(34, sup.posSpan * bs * 0.20)) : 0;
            var xA = sx - armL, xB = sx + armR;
            S.push('<polyline points="' + fx(xA, 1) + ',' + fx(sy + hk, 1) + ' ' + fx(xA, 1) + ',' + fx(sy, 1) + ' ' + fx(xB, 1) + ',' + fx(sy, 1) + ' ' + fx(xB, 1) + ',' + fx(sy + hk, 1) + '" fill="none" stroke="' + cSup + '" stroke-width="1.5"/>');
            S.push('<text class="lbl" x="' + fx(0.5 * (xA + xB), 1) + '" y="' + fx(sy - 4, 1) + '" text-anchor="middle" font-size="9.5" fill="' + cSup + '">' + escXml(label) + '</text>');
          } else {
            var armT = sup.posSpan > 0 ? Math.max(12, Math.min(34, sup.posSpan * bs * 0.20)) : 0;
            var armB = sup.negSpan > 0 ? Math.max(12, Math.min(34, sup.negSpan * bs * 0.20)) : 0;
            var yA = sy - armT, yB = sy + armB;
            S.push('<polyline points="' + fx(sx + hk, 1) + ',' + fx(yA, 1) + ' ' + fx(sx, 1) + ',' + fx(yA, 1) + ' ' + fx(sx, 1) + ',' + fx(yB, 1) + ' ' + fx(sx + hk, 1) + ',' + fx(yB, 1) + '" fill="none" stroke="' + cSup + '" stroke-width="1.5"/>');
            S.push('<g transform="translate(' + fx(sx - 4, 1) + ',' + fx(0.5 * (yA + yB), 1) + ') rotate(-90)">');
            S.push('<text class="lbl" x="0" y="0" text-anchor="middle" font-size="9.5" fill="' + cSup + '">' + escXml(label) + '</text></g>');
          }
        });
      }
    }

    // 6. 节点核心区超限或高应力标识（截面/裂缝/挠度图不显示）
    if (layers.joint && !isCleanKind) (scene.joints || []).forEach(function (j) {
      if (j.ok && j.etaSec < 0.85) { return; }
      var jx = toX(j.x), jy = toY(j.y);
      S.push('<rect x="' + fx(jx - 11, 1) + '" y="' + fx(jy - 11, 1) + '" width="22" height="22" fill="none" stroke="' + (!j.ok ? '#dc2626' : '#d97706') + '" stroke-width="1.5" stroke-dasharray="3 2"/>');
      S.push('<text class="lbl" x="' + fx(jx, 1) + '" y="' + fx(jy + 14 + fs300, 1) + '" text-anchor="middle" font-size="' + fs300 + '" fill="' + (!j.ok ? '#dc2626' : '#b45309') + '">' + escXml((!j.ok ? "核✘" : "核") + fx(j.etaSec, 2)) + '</text>');
    });

    // 底部图例
    var legend = slabOnly
      ? "图例（YJK 楼板配筋简图）：跨中绿线带45°钩=板底X/Y向正筋 · 跨梁蓝线带90°钩=支座负筋（公共边取大合并）· 单位 cm²/m · 红字=超限"
      : (mode === "real"
        ? "图例（22G101-1 梁平法实配图）：引出线=集中标注(编号/截面/箍筋/通长筋+架立筋/腰筋G·N/标高差) · 梁上支座=原位负筋 · 梁下跨中=底筋(非抗震含(-n)) · 橙色密线/折线=主次梁附加箍筋/吊筋 · 红字=超限"
        : "图例（YJK 平面配筋简图）：梁上/左=上部纵筋(左-中-右) · 梁下/右第1行=下部纵筋(左-中-右) · 第2行=箍筋G(cm²/100mm)/扭纵筋N/连梁LL · 柱=Uc/B-H单边/角筋/G · 虚线框=上层梁上柱 · 红字=超限");
    S.push('<text x="20" y="' + (H - 12) + '" font-size="10" fill="#64748b">' + escXml(legend) + '</text>');
    S.push('</svg>');
    return S.join("\n");
  }

  function exportSingleFloorRebarHTML(scene, opts) {
    opts = opts || {};
    var title = opts.title || ((scene && (scene.title || scene.storyName)) ? ("FrameLab 平面配筋简图 · " + (scene.title || scene.storyName)) : "FrameLab 单层平面配筋简图");
    var svg = exportFloorRebarSVG(scene, opts);
    var autoPrintJs = opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){try{window.print();}catch(e){}},260);});</script>' : '';
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + escXml(title) + '</title>' +
      '<style>@page{size:landscape;margin:8mm}body{margin:0;padding:16px;background:#f1f5f9;font-family:"Segoe UI","Microsoft YaHei",sans-serif}' +
      '.fp-bar{max-width:1180px;margin:0 auto 12px;display:flex;justify-content:space-between;align-items:center;gap:8px;background:#fff;padding:10px 14px;border-radius:6px;border:1px solid #cbd5e1}' +
      '.fp-btn{padding:6px 14px;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;font-weight:600}' +
      '.fp-page{max-width:1180px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.06)}' +
      '.fp-page svg{display:block;width:100%;height:auto}' +
      '@media print{body{background:#fff;padding:0}.fp-bar{display:none}.fp-page{border:none;box-shadow:none;margin:0;max-width:none}}</style></head>' +
      '<body><div class="fp-bar"><b>' + escXml(title) + '</b>' +
      '<button class="fp-btn" onclick="window.print()">🖨 打印 / 另存 PDF</button></div>' +
      '<section class="fp-page">' + svg + '</section>' + autoPrintJs + '</body></html>';
  }

  function exportAllFloorsRebarSVG(scenes, opts) {
    opts = opts || {};
    var list = Array.isArray(scenes) ? scenes.filter(Boolean) : [];
    var cellW = opts.width || 1180;
    var cellH = opts.height || 820;
    var pad = 28;
    var headerH = 54;
    if (!list.length) {
      return '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200" viewBox="0 0 800 200"><rect width="800" height="200" fill="#fff"/><text x="400" y="104" text-anchor="middle" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="14" fill="#64748b">无可导出楼层</text></svg>';
    }
    var cols = opts.cols || (list.length <= 1 ? 1 : 2);
    var rows = Math.ceil(list.length / cols);
    var sharedBounds = opts.bounds || computeSharedBounds(list);
    var totalW = cols * cellW + (cols + 1) * pad;
    var totalH = headerH + rows * cellH + (rows + 1) * pad;
    var title = (opts.projectName ? (opts.projectName + " · ") : "") + "全楼平面配筋简图（共 " + list.length + " 层）";
    var S = [];
    S.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + totalW + '" height="' + totalH + '" viewBox="0 0 ' + totalW + ' ' + totalH + '">');
    S.push('<rect width="' + totalW + '" height="' + totalH + '" fill="#f8fafc"/>');
    S.push('<text x="' + pad + '" y="36" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="22" font-weight="700" fill="#0f172a">' + escXml(title) + '</text>');
    list.forEach(function (sc, idx) {
      var col = idx % cols;
      var row = Math.floor(idx / cols);
      var x = pad + col * (cellW + pad);
      var y = headerH + pad + row * (cellH + pad);
      var innerSvg = exportFloorRebarSVG(sc, Object.assign({}, opts, { width: cellW, height: cellH, bounds: sharedBounds }));
      // 将每层独立 SVG 嵌入为带坐标的子 <svg>
      var positioned = innerSvg.replace(/^<svg\b/, '<svg x="' + x + '" y="' + y + '"');
      S.push('<rect x="' + (x - 1) + '" y="' + (y - 1) + '" width="' + (cellW + 2) + '" height="' + (cellH + 2) + '" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5"/>');
      S.push(positioned);
    });
    S.push('</svg>');
    return S.join("\n");
  }

  function exportAllFloorsRebarHTML(scenes, opts) {
    opts = opts || {};
    var title = opts.title || ((opts.projectName ? (opts.projectName + " · ") : "") + "FrameLab 全楼平面配筋简图");
    var sharedBounds = opts.bounds || computeSharedBounds(scenes);
    var pages = (scenes || []).map(function (sc) {
      return '<section class="fp-page">' + exportFloorRebarSVG(sc, Object.assign({}, opts, { bounds: sharedBounds })) + '</section>';
    }).join("\n");
    var autoPrintJs = opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){try{window.print();}catch(e){}},280);});</script>' : '';
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + escXml(title) + '</title>' +
      '<style>@page{size:landscape;margin:8mm}body{margin:0;padding:16px;background:#f1f5f9;font-family:"Segoe UI","Microsoft YaHei",sans-serif}' +
      '.fp-bar{max-width:1180px;margin:0 auto 12px;display:flex;justify-content:space-between;align-items:center;gap:8px;background:#fff;padding:10px 14px;border-radius:6px;border:1px solid #cbd5e1}' +
      '.fp-btn{padding:6px 14px;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;font-weight:600}' +
      '.fp-page{max-width:1180px;margin:0 auto 16px;background:#fff;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.06)}' +
      '.fp-page svg{display:block;width:100%;height:auto}' +
      '@media print{body{background:#fff;padding:0}.fp-bar{display:none}.fp-page{border:none;box-shadow:none;margin:0;max-width:none;page-break-after:always}.fp-page:last-child{page-break-after:auto}}</style></head>' +
      '<body><div class="fp-bar"><b>' + escXml(title) + '（共 ' + (scenes || []).length + ' 层）</b>' +
      '<button class="fp-btn" onclick="window.print()">🖨 打印 / 另存 PDF</button></div>' + pages + autoPrintJs + '</body></html>';
  }

  function computeSharedBounds(scenes) {
    var list = Array.isArray(scenes) ? scenes.filter(Boolean) : [];
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    list.forEach(function (sc) {
      var b = sc && sc.bounds;
      if (!b) { return; }
      if (isFinite(b.minX)) { minX = Math.min(minX, b.minX); }
      if (isFinite(b.maxX)) { maxX = Math.max(maxX, b.maxX); }
      if (isFinite(b.minY)) { minY = Math.min(minY, b.minY); }
      if (isFinite(b.maxY)) { maxY = Math.max(maxY, b.maxY); }
    });
    if (!isFinite(minX) || !isFinite(maxX) || !isFinite(minY) || !isFinite(maxY)) {
      return { minX: 0, maxX: 12, minY: 0, maxY: 12 };
    }
    return { minX: minX, maxX: maxX, minY: minY, maxY: maxY };
  }

  function normalizeExportKinds(kinds) {
    var def = ["section", "load", "rebar", "real", "crack_only", "defl"];
    if (!Array.isArray(kinds) || !kinds.length) { return def; }
    var out = [];
    kinds.forEach(function (k) {
      var nk = (k === "crack") ? "crack_only" : String(k || "");
      if (def.indexOf(nk) >= 0 && out.indexOf(nk) < 0) { out.push(nk); }
    });
    return out.length ? out : def;
  }

  /**
   * 单文件矩阵 SVG 导出：
   * - 从下到上 = 楼层数（1F 在最下方，顶层在最上方）
   * - 从左到右 = 图纸种类（截面 → 配筋简图 → 实配图 → 裂缝图 → 挠度图）
   * - 每张图带适度矩形外框包裹，一律不显示轴线，300mm 细文字
   */
  function exportMatrixRebarSVG(scenes, opts) {
    opts = opts || {};
    var list = Array.isArray(scenes) ? scenes.filter(Boolean) : [];
    var kinds = normalizeExportKinds(opts.kinds);
    var cellW = opts.width || 1120;
    var cellH = opts.height || 780;
    var pad = 28;
    var headerH = 54;
    if (!list.length) {
      return '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="200" viewBox="0 0 800 200"><rect width="800" height="200" fill="#fff"/><text x="400" y="104" text-anchor="middle" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="14" fill="#64748b">无可导出楼层</text></svg>';
    }
    var sharedBounds = opts.bounds || computeSharedBounds(list);
    var nCols = kinds.length;
    var nRows = list.length;
    var totalW = nCols * cellW + (nCols + 1) * pad;
    var totalH = headerH + nRows * cellH + (nRows + 1) * pad;
    var scopeTag = nRows === 1 ? ((list[0].storyName || "单层") + " 计算图纸") : ("全楼计算图纸（共 " + nRows + " 层 × " + nCols + " 类）");
    var title = (opts.projectName ? (opts.projectName + " · ") : "") + scopeTag;
    var S = [];
    S.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + totalW + '" height="' + totalH + '" viewBox="0 0 ' + totalW + ' ' + totalH + '">');
    S.push('<rect width="' + totalW + '" height="' + totalH + '" fill="#f8fafc"/>');
    S.push('<text x="' + pad + '" y="36" font-family="Segoe UI,Microsoft YaHei,sans-serif" font-size="20" font-weight="500" fill="#0f172a">' + escXml(title) + '</text>');
    list.forEach(function (sc, rIdx) {
      // 从下到上排列楼层：rIdx=0 (1F) 在最底行，rIdx=nRows-1 (顶层) 在最顶行
      var visualRow = nRows - 1 - rIdx;
      var y = headerH + pad + visualRow * (cellH + pad);
      kinds.forEach(function (kd, cIdx) {
        // 从左到右排列图纸种类
        var x = pad + cIdx * (cellW + pad);
        var innerSvg = exportFloorRebarSVG(sc, Object.assign({}, opts, {
          mode: kd,
          showAxes: false,
          bounds: sharedBounds,
          width: cellW,
          height: cellH
        }));
        var positioned = innerSvg.replace(/^<svg\b/, '<svg x="' + x + '" y="' + y + '"');
        S.push('<rect x="' + (x - 1) + '" y="' + (y - 1) + '" width="' + (cellW + 2) + '" height="' + (cellH + 2) + '" fill="#ffffff" stroke="#64748b" stroke-width="1.5"/>');
        S.push(positioned);
      });
    });
    S.push('</svg>');
    return S.join("\n");
  }

  /**
   * 多图种可打印矢量 HTML / PDF 导出：
   * - 按种类分组依次输出：先生成所有勾选楼层的「截面」，再生成所有楼层的「配筋简图」，再「实配图」「裂缝图」「挠度图」
   * - 一律不显示轴线，300mm 物理细文字，每张图独立横向矢量页
   */
  function exportMultiKindRebarHTML(scenes, opts) {
    opts = opts || {};
    var list = Array.isArray(scenes) ? scenes.filter(Boolean) : [];
    var kinds = normalizeExportKinds(opts.kinds);
    var scopeLabel = list.length === 1 ? ((list[0] && list[0].storyName) || "单层") : ("全楼 " + list.length + " 层");
    var title = opts.title || ((opts.projectName ? (opts.projectName + " · ") : "") + "FrameLab 计算图纸（" + scopeLabel + "）");
    var sharedBounds = opts.bounds || computeSharedBounds(list);
    var pages = [];
    kinds.forEach(function (kd) {
      list.forEach(function (sc) {
        pages.push('<section class="fp-page">' + exportFloorRebarSVG(sc, Object.assign({}, opts, { mode: kd, showAxes: false, bounds: sharedBounds })) + '</section>');
      });
    });
    var autoPrintJs = opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){try{window.print();}catch(e){}},280);});</script>' : '';
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + escXml(title) + '</title>' +
      '<style>@page{size:landscape;margin:8mm}body{margin:0;padding:16px;background:#f1f5f9;font-family:"Segoe UI","Microsoft YaHei",sans-serif}' +
      '.fp-bar{max-width:1180px;margin:0 auto 12px;display:flex;justify-content:space-between;align-items:center;gap:8px;background:#fff;padding:10px 14px;border-radius:6px;border:1px solid #cbd5e1}' +
      '.fp-btn{padding:6px 14px;background:#2563eb;color:#fff;border:none;border-radius:4px;cursor:pointer;font-weight:500}' +
      '.fp-page{max-width:1180px;margin:0 auto 16px;background:#fff;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.06)}' +
      '.fp-page svg{display:block;width:100%;height:auto}' +
      '@media print{body{background:#fff;padding:0}.fp-bar{display:none}.fp-page{border:none;box-shadow:none;margin:0;max-width:none;page-break-after:always}.fp-page:last-child{page-break-after:auto}}</style></head>' +
      '<body><div class="fp-bar"><b>' + escXml(title) + '（共 ' + pages.length + ' 页）</b>' +
      '<button class="fp-btn" onclick="window.print()">🖨 打印 / 另存 PDF</button></div>' + pages.join("\n") + autoPrintJs + '</body></html>';
  }

  var FrameRebarPlan = {
    version: VERSION,
    etaColor: etaColor,
    canonicalLineAngle: canonicalLineAngle,
    normalizeBeamDir: normalizeBeamDir,
    matchesBeamDir: matchesBeamDir,
    createDefaultLayers: createDefaultLayers,
    normalizeLayers: normalizeLayers,
    toggleRebarLayer: toggleRebarLayer,
    isSlabOnlyMode: isSlabOnlyMode,
    pickColumnQuadrant: pickColumnQuadrant,
    collectMergedSlabSupports: collectMergedSlabSupports,
    formatSlabBriefText: formatSlabBriefText,
    groupContinuousBeams: groupContinuousBeams,
    listModelStories: listModelStories,
    buildFloorRebarSceneFromModel: buildFloorRebarSceneFromModel,
    buildFloorRebarSceneFromYJK: buildFloorRebarSceneFromYJK,
    drawFloorRebarPlan: drawFloorRebarPlan,
    hitTestRebarPlan: hitTestRebarPlan,
    exportFloorRebarSVG: exportFloorRebarSVG,
    exportSingleFloorRebarHTML: exportSingleFloorRebarHTML,
    exportAllFloorsRebarSVG: exportAllFloorsRebarSVG,
    exportAllFloorsRebarHTML: exportAllFloorsRebarHTML,
    computeSharedBounds: computeSharedBounds,
    exportMatrixRebarSVG: exportMatrixRebarSVG,
    exportMultiKindRebarHTML: exportMultiKindRebarHTML
  };

  global.FrameRebarPlan = FrameRebarPlan;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = FrameRebarPlan;
  }
})(typeof window !== "undefined" ? window : globalThis);
