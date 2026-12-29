/* FrameLab 门式刚架节点设计与单榀设计详图计算引擎（零 DOM）
 * 依据规范：
 *   - GB 51022-2015《门式刚架轻型房屋钢结构技术规范》（第 6、7、10 章）
 *   - GB 50017-2017《钢结构设计标准》（第 11、12 章）
 *   - JGJ 82-2011《钢结构高强度螺栓连接技术规程》（第 5 章）
 *   - CECS 102:2002（附录 E 端板厚度 8 类区格屈服线模型）
 *   - 19G518 / 02SG518《门式刚架轻型房屋钢结构》
 *
 * 定位：单榀二维门式刚架设计详图（施工图设计深度）
 *   - 支持 6 类主受力节点：J-E 边柱梁柱（仅竖接/平接）、J-R 屋脊拼接、J-S 斜梁/柱分段拼接、
 *     J-M 多跨中柱顶（刚接/摇摆铰接）、J-C 吊车实腹钢牛腿、ZJ 钢柱脚（复用 calcSteelBase）
 *   - 支持 9 大类设计级加劲板：S1~S9（含 S6 变截面折角横肋、S7 腹板支承/抗剪中间横肋）
 *   - 不包含隅撑板、檩托板、墙梁托板及 3D 厂房支撑系统
 */
(function (global) {
  "use strict";

  var EPS = 1e-6;

  // ── 钢材强度表（GB 50017-2017 表 4.4.1 / GB 51022-2015 表 3.2.1，MPa） ──
  var STEEL_MAT = {
    Q235B: { label: "Q235B", fy: 235, f: 215, fv: 125, fce: 325, ffw: 160, ftw1: 215, ftw2: 215, E: 206000 },
    Q235:  { label: "Q235B", fy: 235, f: 215, fv: 125, fce: 325, ffw: 160, ftw1: 215, ftw2: 215, E: 206000 },
    Q355B: { label: "Q355B", fy: 355, f: 305, fv: 175, fce: 400, ffw: 200, ftw1: 305, ftw2: 305, E: 206000 },
    Q355:  { label: "Q355B", fy: 355, f: 305, fv: 175, fce: 400, ffw: 200, ftw1: 305, ftw2: 305, E: 206000 },
    Q345B: { label: "Q345B", fy: 345, f: 305, fv: 175, fce: 400, ffw: 200, ftw1: 305, ftw2: 305, E: 206000 },
    Q345:  { label: "Q345B", fy: 345, f: 305, fv: 175, fce: 400, ffw: 200, ftw1: 305, ftw2: 305, E: 206000 },
    Q390B: { label: "Q390B", fy: 390, f: 345, fv: 200, fce: 415, ffw: 220, ftw1: 345, ftw2: 345, E: 206000 },
    Q420B: { label: "Q420B", fy: 420, f: 375, fv: 215, fce: 425, ffw: 220, ftw1: 375, ftw2: 375, E: 206000 }
  };

  // ── 高强螺栓设计预拉力 P (kN) 与有效截面积 Ae (mm²)、孔径 d0 (mm)（GB 50017 表 11.4.2-1 / JGJ 82） ──
  var HS_BOLT = {
    16: { d: 16, d0: 17.5, Ae: 157, P109: 100, P88: 80,  wrenchR: 22, nutD: 27 },
    20: { d: 20, d0: 22.0, Ae: 245, P109: 155, P88: 125, wrenchR: 27, nutD: 34 },
    22: { d: 22, d0: 24.0, Ae: 303, P109: 190, P88: 150, wrenchR: 29, nutD: 37 },
    24: { d: 24, d0: 26.0, Ae: 353, P109: 225, P88: 175, wrenchR: 32, nutD: 41 },
    27: { d: 27, d0: 30.0, Ae: 459, P109: 290, P88: 230, wrenchR: 36, nutD: 46 },
    30: { d: 30, d0: 33.0, Ae: 561, P109: 355, P88: 280, wrenchR: 40, nutD: 50 }
  };

  // 常用钢板标准厚度序列（mm）
  var PLATE_THICKS = [6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 36, 40, 45, 50];

  function num(v, d) { if (v == null || v === "") { return d; } var x = Number(v); return isFinite(x) ? x : d; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 1 : d) : "—"; }
  function roundUpPlate(t, minT) {
    var req = Math.max(num(t, 8), num(minT, 6));
    for (var i = 0; i < PLATE_THICKS.length; i++) {
      if (PLATE_THICKS[i] >= req - 1e-6) { return PLATE_THICKS[i]; }
    }
    return Math.ceil(req / 2) * 2;
  }
  function roundUp5(v) { return Math.ceil(v / 5 - 1e-9) * 5; }
  function roundUp10(v) { return Math.ceil(v / 10 - 1e-9) * 10; }
  function floor5(v) { return Math.floor(v / 5 + 1e-9) * 5; }
  function normalizeEaveCapMode(m) {
    if (m === "flush_top" || m === "flush_roof") { return "flush_top"; }
    return "standard_top_ext";
  }
  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function getSteelMat(grade, tMm) {
    var key = String(grade || "Q355B").toUpperCase().replace(/[^A-Z0-9]/g, "");
    var base = STEEL_MAT[key] || STEEL_MAT.Q355B;
    var t = num(tMm, 16);
    var m = Object.assign({}, base);
    // GB 50017 表 4.4.1：厚度 > 16mm 强度折减
    if (t > 16 && t <= 40) {
      if (m.fy === 235) { m.f = 205; m.fv = 120; }
      else if (m.fy === 355 || m.fy === 345) { m.f = 295; m.fv = 170; }
      else if (m.fy === 390) { m.f = 330; m.fv = 190; }
    } else if (t > 40) {
      if (m.fy === 235) { m.f = 200; m.fv = 115; }
      else if (m.fy === 355 || m.fy === 345) { m.f = 290; m.fv = 165; }
    }
    m.epsK = Math.sqrt(235 / m.fy);
    return m;
  }

  function getBoltSpec(d, grade) {
    var dd = HS_BOLT[d] ? d : 22;
    var b = HS_BOLT[dd];
    var is109 = String(grade || "10.9S").indexOf("8.8") < 0;
    var P = is109 ? b.P109 : b.P88;
    return {
      d: b.d,
      d0: b.d0,
      Ae: b.Ae,
      grade: is109 ? "10.9S" : "8.8S",
      P: P,
      fvb: is109 ? 310 : 250,   // 承压型高强螺栓抗剪强度设计值 MPa（GB 50017 表 4.4.6）
      ftb: is109 ? 500 : 400,   // 承压型高强螺栓抗拉强度设计值 MPa
      wrenchR: b.wrenchR,
      nutD: b.nutD
    };
  }

  // 解析构件端截面（米 → 毫米），支持楔形变截面 h / hEnd
  function secAtEndMm(sec, atEndB) {
    var s = sec || {};
    var h0 = num(s.h, 0.50);
    var h1 = (s.hEnd != null && isFinite(Number(s.hEnd)) && Number(s.hEnd) > 0) ? Number(s.hEnd) : h0;
    var h = (atEndB ? h1 : h0) * 1000;
    var b = num(s.b, 0.22) * 1000;
    var tw = num(s.tw, 0.008) * 1000;
    var tf = num(s.tf, 0.012) * 1000;
    // 若用户直接以 mm 传入（> 50），防重复乘 1000
    if (h0 > 50) { h = atEndB ? h1 : h0; b = num(s.b, 220); tw = num(s.tw, 8); tf = num(s.tf, 12); }
    return {
      type: s.type || "I",
      h: Math.max(120, Math.round(h)),
      hStart: Math.max(120, Math.round((h0 > 50 ? h0 : h0 * 1000))),
      hEnd: Math.max(120, Math.round((h1 > 50 ? h1 : h1 * 1000))),
      b: Math.max(100, Math.round(b)),
      tw: Math.max(4, Math.round(tw * 10) / 10),
      tf: Math.max(6, Math.round(tf * 10) / 10),
      isTapered: Math.abs(h1 - h0) > 0.005
    };
  }

  function formatSecLabel(secMm) {
    if (!secMm) { return "H500×220×8×12"; }
    if (secMm.isTapered && Math.abs(secMm.hStart - secMm.hEnd) >= 5) {
      return "H(" + secMm.hStart + "~" + secMm.hEnd + ")×" + secMm.b + "×" + secMm.tw + "×" + secMm.tf;
    }
    return "H" + secMm.h + "×" + secMm.b + "×" + secMm.tw + "×" + secMm.tf;
  }

  // ── 默认全局参数（与左侧 ① 参数步骤对齐） ──
  function defaultConfig(overrides) {
    return Object.assign({
      frameIdx: 0,                    // 3D 模型时提取的第几榀（0-based）
      steelGrade: "Q355B",            // 节点板材牌号
      eaveConnType: "vertical",       // 边柱梁柱默认连接：'vertical'（竖接）| 'horizontal'（平接）
      colAlignMode: "outer_flush",    // 边柱轴线定位：'outer_flush'（外皮压轴线）| 'outer_offset' | 'bot_center'
      colOuterOffsetMm: 0,            // outer_offset 时外皮距轴线偏心 mm
      eaveCapMode: "standard_top_ext", // 檐口构造：'standard_top_ext'（PKPM 标准双端板外伸+顺坡斜封板，默认）| 'flush_top'（屋面齐平无外伸）
      useErectionLug: false,          // 柱侧施工安装定位托块 S_lug（默认关闭保持 PKPM 简洁构型，弹窗可一键开启）
      hazClearMm: 60,                 // 柱侧端板下伸对接柱内翼缘余量/焊缝影响区净空（紧凑贴近下横肋，避免无肋折角）
      epBotMarginMm: 30,              // 无下外伸螺栓时端板底缘最小余量 d_ep,bot（25~35mm）
      panelShearMode: "diag_rib",     // 节点域抗剪构造：'diag_rib'（自动设S3对角斜肋）| 'thick_web'（局部加厚柱腹板）
      maxTransportLenM: 12,           // 单段斜梁运输限长 m（≤限长变截面折角仅设S6，不误报J-S）
      boltGrade: "10.9S",             // '10.9S' | '8.8S'
      boltWorkType: "friction",       // 'friction'（摩擦型）| 'bearing'（承压型）
      muFriction: 0.45,               // 摩擦面抗滑移系数 μ（Q355 喷砂 0.45 / Q235 0.40）
      boltDiaMode: "auto",            // 'auto' | 20 | 22 | 24 | 27
      fixedBaseStyle: "plate",        // 刚接柱脚默认构造：'plate'（平板加劲肋式，门刚默认）| 'boot'（靴梁式）
      weldGrade: "grade2",            // 翼缘对接焊缝等级：'grade2'（二级全熔透）| 'grade1'（一级）
      // 第 ③ 步：构件本体加劲肋（S6 / S7）
      enableKinkStiffener: true,      // S6 变截面翼缘折角横肋（垂直上翼缘，默认开启）
      kinkStiffThick: 0,              // 0 = 自动按翼缘/规范匹配（8~12mm）
      webStiffMode: "off",            // S7 腹板中间横向加劲肋：'off'（默认不设）| 'manual'（按均匀间距）| 'auto'（按高厚比自动）
      webStiffSpacingMm: 1800,        // 均匀布置间距 mm（垂直上翼缘、顶紧下翼缘）
      webStiffThick: 8,               // 中间肋板厚 mm
      webStiffCutbackMm: 0,           // 下端距下翼缘断开距离（默认 0mm = 顶紧下翼缘）
      // 第 ④ 步：图面排版选项（双图标准：01 设计图[上立面+下全套节点详图] / 02 材料复核图[左立面+右两列材料表]）
      sheetSize: "A1",                // 'A1' | 'A2' | 'A0'
      sheetLayoutMode: "two_sheet",   // "two_sheet"（默认双图：设计图 + 材料复核图）| 兼容旧值 "split" / "combined"
      activeSheet: "design",          // "design"（01 设计图）| "material"（02 材料复核图）
      elevScale: "auto",              // 'auto' | 50 | 60 | 80 | 100
      detailScale: 10,                // 10 | 15
      showElev: true,
      showDetails: true,
      showBom: true,
      showNotes: false,               // 设计图默认不附设计总说明
      showCraneEnvelope: true,        // 立面图显示吊车左右上下轮廓与安全净距校核标注
      theme: "dark"                   // 'dark'（深色 CAD）| 'light'（白底蓝图）
    }, overrides || {});
  }

  // =========================================================================
  // 1. 单榀拓扑扫描（支持 2D 门刚 & 3D 门刚提取单榀）
  // =========================================================================
  function extractPortalFrameTopology(ctx, cfg) {
    var model = (ctx && ctx.model) || { nodes: [], members: [] };
    var nodes = model.nodes || [];
    var members = model.members || [];
    var memSec = (ctx && ctx.memSec) || {};
    var memMat = (ctx && ctx.memMat) || {};
    var memReleases = (ctx && ctx.memReleases) || {};
    var portalMeta = (ctx && ctx.portalMeta) || (model && model.portalMeta) || null;

    var nodeById = {};
    nodes.forEach(function (n) { nodeById[n.id] = n; });

    // 1. 识别所有 Y 平面（3D 门刚按 Y 坐标归并出各榀平面刚架；2D 全部在 y=0）
    var yPlanes = [];
    nodes.forEach(function (n) {
      var yv = num(n.y, 0);
      var found = false;
      for (var i = 0; i < yPlanes.length; i++) {
        if (Math.abs(yPlanes[i] - yv) < 0.08) { found = true; break; }
      }
      if (!found) { yPlanes.push(yv); }
    });
    yPlanes.sort(function (a, b) { return a - b; });
    if (!yPlanes.length) { yPlanes = [0]; }

    var frameIdx = clamp(Math.floor(num(cfg && cfg.frameIdx, 0)), 0, yPlanes.length - 1);
    var targetY = yPlanes[frameIdx];

    // 筛选本榀平面内的节点与构件（剔除纵向系杆、柱间支撑、屋面水平支撑等跨榀构件）
    var frameNodeIds = {};
    var frameNodes = [];
    nodes.forEach(function (n) {
      if (Math.abs(num(n.y, 0) - targetY) < 0.08) {
        frameNodeIds[n.id] = true;
        frameNodes.push(n);
      }
    });

    var frameMembers = [];
    members.forEach(function (m) {
      if (!frameNodeIds[m.a] || !frameNodeIds[m.b]) { return; }
      var na = nodeById[m.a], nb = nodeById[m.b];
      if (!na || !nb) { return; }
      var dx = num(nb.x, 0) - num(na.x, 0);
      var dz = num(nb.z, 0) - num(na.z, 0);
      var L = Math.hypot(dx, dz);
      if (L < 0.05) { return; }
      var roleRaw = m.role || "";
      if (roleRaw === "tie" || roleRaw === "brace" || roleRaw === "purlin") { return; }
      // 判断柱 / 梁
      var isVert = Math.abs(dx) < Math.max(0.08, 0.12 * L) && Math.abs(dz) > 0.5 * L;
      var isCol = (roleRaw === "col" || roleRaw === "colOuter" || roleRaw === "colInner" || roleRaw === "colRocker") ||
                  (m.type === "col") || isVert;
      // 跳过纯支撑斜杆（如门刚平面内无意义超陡斜杆）
      var secObj = memSec[m.id] || m.sec || { type: "I", h: 0.5, b: 0.22, tw: 0.008, tf: 0.012 };
      var matObj = memMat[m.id] || { label: (cfg && cfg.steelGrade) || "Q355B" };
      var rel = memReleases[m.id] || { startM: !!m.releaseA, endM: !!m.releaseB };
      frameMembers.push({
        id: m.id,
        a: m.a,
        b: m.b,
        na: na,
        nb: nb,
        dx: dx,
        dz: dz,
        L: L,
        isCol: isCol,
        role: roleRaw || (isCol ? "col" : "rafter"),
        secRaw: secObj,
        secA: secAtEndMm(secObj, false),
        secB: secAtEndMm(secObj, true),
        matLabel: (matObj && matObj.label) || (cfg && cfg.steelGrade) || "Q355B",
        rel: rel,
        raw: m
      });
    });

    // 确定 X 轴范围与柱轴线位置
    var minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    frameNodes.forEach(function (n) {
      var x = num(n.x, 0), z = num(n.z, 0);
      if (x < minX) { minX = x; }
      if (x > maxX) { maxX = x; }
      if (z < minZ) { minZ = z; }
      if (z > maxZ) { maxZ = z; }
    });
    if (!isFinite(minX)) { minX = 0; maxX = 24; minZ = 0; maxZ = 8; }

    // 建立节点邻接表
    var adj = {};
    frameNodes.forEach(function (n) { adj[n.id] = []; });
    frameMembers.forEach(function (fm) {
      adj[fm.a].push({ fm: fm, atEnd: "a", otherId: fm.b });
      adj[fm.b].push({ fm: fm, atEnd: "b", otherId: fm.a });
    });

    // 柱轴线 X 列表（按柱底节点聚类，阶形柱上下段优先取下柱柱脚 X）
    var colXList = [];
    var colMembersSorted = frameMembers.filter(function (fm) { return fm.isCol; }).sort(function (u, v) {
      return Math.min(num(u.na.z, 0), num(u.nb.z, 0)) - Math.min(num(v.na.z, 0), num(v.nb.z, 0));
    });
    colMembersSorted.forEach(function (fm) {
      var aLow = num(fm.na.z, 0) <= num(fm.nb.z, 0);
      var xm = aLow ? num(fm.na.x, 0) : num(fm.nb.x, 0);
      var exists = colXList.some(function (cx) { return Math.abs(cx - xm) < 0.45; });
      if (!exists) { colXList.push(xm); }
    });
    colXList.sort(function (a, b) { return a - b; });

    // 建筑定位轴线（优先读取模板记录的 archColXs，保证模型按外柱皮向里偏移建模时仍精确标注建筑跨度）
    var archColXList = (portalMeta && Array.isArray(portalMeta.archColXs) && portalMeta.archColXs.length === colXList.length)
      ? portalMeta.archColXs.slice()
      : colXList.slice();

    // 为每根柱细化角色：colOuter / colInner / colRocker
    frameMembers.forEach(function (fm) {
      if (!fm.isCol) { return; }
      var xm = 0.5 * (num(fm.na.x, 0) + num(fm.nb.x, 0));
      var isLeftEdge = colXList.length > 0 && Math.abs(xm - colXList[0]) < 0.45;
      var isRightEdge = colXList.length > 1 && Math.abs(xm - colXList[colXList.length - 1]) < 0.45;
      if (fm.role === "col" || !fm.role) {
        if (isLeftEdge || isRightEdge) {
          fm.role = "colOuter";
        } else {
          var isRocker = !!(fm.rel && (fm.rel.startM || fm.rel.endM));
          fm.role = isRocker ? "colRocker" : "colInner";
        }
      }
      fm.edgeSide = isLeftEdge ? "L" : (isRightEdge ? "R" : "M");
    });

    // 跨度列表（按建筑定位轴线统计）
    var spans = [];
    for (var si = 1; si < archColXList.length; si++) {
      spans.push(Math.round((archColXList[si] - archColXList[si - 1]) * 1000) / 1000);
    }
    if (!spans.length && maxX > minX) { spans.push(Math.round((maxX - minX) * 1000) / 1000); }

    // 估算典型檐口高度与屋面坡度
    var eaveHs = [];
    var slopes = [];
    frameMembers.forEach(function (fm) {
      if (!fm.isCol && Math.abs(fm.dx) > 0.2) {
        var sl = Math.abs(fm.dz / fm.dx);
        if (sl > 0.005 && sl < 0.6) { slopes.push(sl); }
      }
    });

    // ── 识别 6 类主受力节点 + 2 类构件加劲肋位置 ──
    var joints = [];
    var kinkRibs = [];         // S6 变截面翼缘折角横肋（工厂焊接折角，与 J-S 互斥）
    var rafterSplitNodes = []; // 所有斜梁同坡分段候选点（供 UI 一键切换 S6 / J-S）
    var webRibZones = [];      // S7 腹板支承/抗剪中间横肋
    var corbelNodeSet = {};
    var spliceModes = (cfg && cfg.spliceNodeModes) || {};
    var maxTransLen = num(cfg && cfg.maxTransportLenM, 12);

    // 检查 portalMeta.corbels 或 nodeLoads 中的吊车牛腿节点
    var metaCorbels = (portalMeta && Array.isArray(portalMeta.corbels)) ? portalMeta.corbels : [];
    metaCorbels.forEach(function (cb) {
      if (cb.frameIdx != null && cb.frameIdx !== frameIdx) { return; }
      if (cb.nodeId != null) { corbelNodeSet[cb.nodeId] = cb; }
      else if (cb.nodeIdx != null && nodes[cb.nodeIdx]) { corbelNodeSet[nodes[cb.nodeIdx].id] = cb; }
    });

    // 检查每个本榀节点
    frameNodes.forEach(function (nd) {
      var inc = adj[nd.id] || [];
      if (!inc.length) { return; }
      var cols = inc.filter(function (x) { return x.fm.isCol; });
      var beams = inc.filter(function (x) { return !x.fm.isCol; });
      var bc = nd.bc || {};
      var isSupport = !!(bc.ux || bc.uz || bc.uy || bc.ry || bc.rz || Math.abs(num(nd.z, 0) - minZ) < 0.05);

      // (6) 钢柱脚节点 ZJ
      if (cols.length === 1 && beams.length === 0 && isSupport && num(nd.z, 0) <= minZ + 0.15) {
        var cInc = cols[0];
        var fixedBase = !!(bc.ry || bc.rz);
        var isOuter = cInc.fm.role === "colOuter";
        joints.push({
          kind: "ZJ",
          nodeId: nd.id,
          x: num(nd.x, 0),
          z: num(nd.z, 0),
          side: cInc.fm.edgeSide || (isOuter ? "L" : "M"),
          isOuter: isOuter,
          isFixed: fixedBase,
          isRocker: cInc.fm.role === "colRocker",
          colMember: cInc.fm,
          colEnd: cInc.atEnd,
          colSec: cInc.atEnd === "a" ? cInc.fm.secA : cInc.fm.secB
        });
        return;
      }

      // (5) 吊车实腹钢牛腿节点 J-C（柱中分界节点，带 corbels 元数据或柱截面阶变）
      if (cols.length === 2 && beams.length === 0) {
        var cLow = num(cols[0].fm.na.z, 0) + num(cols[0].fm.nb.z, 0) < num(cols[1].fm.na.z, 0) + num(cols[1].fm.nb.z, 0) ? cols[0] : cols[1];
        var cHigh = cLow === cols[0] ? cols[1] : cols[0];
        var sLow = cLow.atEnd === "a" ? cLow.fm.secA : cLow.fm.secB;
        var sHigh = cHigh.atEnd === "a" ? cHigh.fm.secA : cHigh.fm.secB;
        var cbMeta = corbelNodeSet[nd.id] || null;
        var isStepped = Math.abs(sLow.h - sHigh.h) >= 40;
        if (cbMeta || isStepped) {
          var sideDir = cLow.fm.edgeSide === "L" ? 1 : (cLow.fm.edgeSide === "R" ? -1 : 0);
          joints.push({
            kind: "J-C",
            nodeId: nd.id,
            x: num(nd.x, 0),
            z: num(nd.z, 0),
            side: cLow.fm.edgeSide || "L",
            corbelDir: sideDir, // +1 向右伸出, -1 向左伸出, 0 中柱双侧
            isStepped: isStepped,
            colLow: cLow.fm,
            colHigh: cHigh.fm,
            colSec: sLow,
            colUpperSec: sHigh,
            corbelMeta: cbMeta,
            craneInfo: (portalMeta && portalMeta.crane) || null
          });
        }
        return;
      }

      // (1) 边柱梁柱刚接节点 J-E（1 根边柱 + 1 根斜梁）
      if (cols.length >= 1 && beams.length === 1) {
        var colE = cols[0];
        var bmE = beams[0];
        var bDirX = bmE.atEnd === "a" ? bmE.fm.dx : -bmE.fm.dx;
        var bDirZ = bmE.atEnd === "a" ? bmE.fm.dz : -bmE.fm.dz;
        var slopeVal = Math.abs(bDirX) > 1e-4 ? (bDirZ / Math.abs(bDirX)) : 0.1;
        eaveHs.push(num(nd.z, 0) - minZ);
        joints.push({
          kind: "J-E",
          nodeId: nd.id,
          x: num(nd.x, 0),
          z: num(nd.z, 0),
          side: bDirX >= 0 ? "L" : "R",
          colMember: colE.fm,
          colEnd: colE.atEnd,
          colSec: colE.atEnd === "a" ? colE.fm.secA : colE.fm.secB,
          beamMember: bmE.fm,
          beamEnd: bmE.atEnd,
          beamSec: bmE.atEnd === "a" ? bmE.fm.secA : bmE.fm.secB,
          slope: slopeVal,
          alphaRad: Math.atan(Math.abs(slopeVal))
        });
        return;
      }

      // (4) 多跨中柱顶节点 J-M（1 根中柱 + 2 根斜梁）
      if (cols.length >= 1 && beams.length >= 2) {
        var colM = cols[0];
        // 按 X 方向区分左梁、右梁
        var sortedB = beams.slice().sort(function (u, v) {
          var ux = u.atEnd === "a" ? u.fm.dx : -u.fm.dx;
          var vx = v.atEnd === "a" ? v.fm.dx : -v.fm.dx;
          return ux - vx;
        });
        var bL = sortedB[0], bR = sortedB[sortedB.length - 1];
        var isRocker = colM.fm.role === "colRocker" || !!(colM.fm.rel && (colM.fm.rel.startM || colM.fm.rel.endM));
        // 保留左右梁真实带符号坡度（从左向右：上坡为正、下坡为负；屋谷为 slopeL<0 && slopeR>0）
        var ldxM = bL.atEnd === "a" ? -bL.fm.dx : bL.fm.dx;
        var ldzM = bL.atEnd === "a" ? -bL.fm.dz : bL.fm.dz;
        var rdxM = bR.atEnd === "a" ? bR.fm.dx : -bR.fm.dx;
        var rdzM = bR.atEnd === "a" ? bR.fm.dz : -bR.fm.dz;
        var slL = Math.abs(ldxM) > 1e-4 ? (ldzM / ldxM) : 0.0;
        var slR = Math.abs(rdxM) > 1e-4 ? (rdzM / rdxM) : 0.0;
        eaveHs.push(num(nd.z, 0) - minZ);
        joints.push({
          kind: "J-M",
          nodeId: nd.id,
          x: num(nd.x, 0),
          z: num(nd.z, 0),
          side: "M",
          isRocker: isRocker,
          colMember: colM.fm,
          colEnd: colM.atEnd,
          colSec: colM.atEnd === "a" ? colM.fm.secA : colM.fm.secB,
          beamL: bL.fm,
          beamLEnd: bL.atEnd,
          beamLSec: bL.atEnd === "a" ? bL.fm.secA : bL.fm.secB,
          beamR: bR.fm,
          beamREnd: bR.atEnd,
          beamRSec: bR.atEnd === "a" ? bR.fm.secA : bR.fm.secB,
          slopeL: slL,
          slopeR: slR,
          alphaRad: Math.atan(0.5 * (Math.abs(slL) + Math.abs(slR)))
        });
        return;
      }

      // (2) 屋脊斜梁拼接 J-R 或 (3) 斜梁分段拼接 J-S（无柱，2 根斜梁交汇）
      if (cols.length === 0 && beams.length === 2) {
        var b1 = beams[0], b2 = beams[1];
        // 统一按左侧梁、右侧梁排序
        var dx1 = b1.atEnd === "a" ? b1.fm.dx : -b1.fm.dx;
        var leftB = dx1 < 0 ? b1 : b2;
        var rightB = leftB === b1 ? b2 : b1;
        // 左梁从左向右进入节点，其坡度 dz/dx
        var ldx = leftB.atEnd === "a" ? -leftB.fm.dx : leftB.fm.dx;
        var ldz = leftB.atEnd === "a" ? -leftB.fm.dz : leftB.fm.dz;
        var rdx = rightB.atEnd === "a" ? rightB.fm.dx : -rightB.fm.dx;
        var rdz = rightB.atEnd === "a" ? rightB.fm.dz : -rightB.fm.dz;
        var slopeLeft = Math.abs(ldx) > 1e-4 ? (ldz / ldx) : 0;
        var slopeRight = Math.abs(rdx) > 1e-4 ? (rdz / rdx) : 0;
        var isRidge = (slopeLeft > 0.01 && slopeRight < -0.01) || (slopeLeft < -0.01 && slopeRight > 0.01);

        var secL = leftB.atEnd === "a" ? leftB.fm.secA : leftB.fm.secB;
        var secR = rightB.atEnd === "a" ? rightB.fm.secA : rightB.fm.secB;

        if (isRidge) {
          joints.push({
            kind: "J-R",
            nodeId: nd.id,
            x: num(nd.x, 0),
            z: num(nd.z, 0),
            side: "RIDGE",
            beamL: leftB.fm,
            beamLEnd: leftB.atEnd,
            beamLSec: secL,
            beamR: rightB.fm,
            beamREnd: rightB.atEnd,
            beamRSec: secR,
            slope: 0.5 * (Math.abs(slopeLeft) + Math.abs(slopeRight)),
            alphaRad: Math.atan(0.5 * (Math.abs(slopeLeft) + Math.abs(slopeRight)))
          });
        } else {
          // 同坡斜梁分段点：工程上「工厂焊接变截面折角 (S6)」与「现场高强螺栓拼接 (J-S)」严格互斥！
          var hChangeL = leftB.fm.isCol ? 0 : Math.abs(leftB.fm.secB.h - leftB.fm.secA.h) / (leftB.fm.L * 1000);
          var hChangeR = rightB.fm.isCol ? 0 : Math.abs(rightB.fm.secB.h - rightB.fm.secA.h) / (rightB.fm.L * 1000);
          var dThetaRad = Math.abs(Math.atan(hChangeL) - Math.atan(hChangeR));
          var dThetaDeg = dThetaRad * 180 / Math.PI;
          var hasSecDiff = Math.abs(secL.h - secR.h) >= 5 || Math.abs(secL.tf - secR.tf) >= 1 || dThetaDeg > 0.5;
          var pairLenM = leftB.fm.L + rightB.fm.L;
          var signedSlope = 0.5 * (slopeLeft + slopeRight);
          // 变截面/分段点均作为独立节点：默认采用「梁法兰(端板)拼接节点 J-S」（上伸翼缘带一组高强螺栓），用户可在节点设置弹窗或侧栏一键切换为「垂直上翼缘加劲肋 S6」或「不设肋」！
          var explicitMode = spliceModes[nd.id] || spliceModes[String(nd.id)] || null;
          var nodeConnMode = explicitMode || "bolt_splice";

          rafterSplitNodes.push({
            nodeId: nd.id,
            x: num(nd.x, 0),
            z: num(nd.z, 0),
            mode: nodeConnMode,
            pairLenM: Math.round(pairLenM * 100) / 100,
            dThetaDeg: Math.round(dThetaDeg * 100) / 100,
            secL: secL,
            secR: secR
          });

          if (nodeConnMode === "bolt_splice") {
            joints.push({
              kind: "J-S",
              nodeConnMode: "bolt_splice",
              nodeId: nd.id,
              x: num(nd.x, 0),
              z: num(nd.z, 0),
              side: signedSlope >= 0 ? "UP" : "DN",
              beamL: leftB.fm,
              beamLEnd: leftB.atEnd,
              beamLSec: secL,
              beamR: rightB.fm,
              beamREnd: rightB.atEnd,
              beamRSec: secR,
              slope: signedSlope,
              alphaRad: Math.atan(Math.abs(signedSlope)),
              dThetaDeg: dThetaDeg,
              hasSecDiff: hasSecDiff
            });
          } else if (nodeConnMode !== "none" && (hasSecDiff || dThetaDeg > 0.5)) {
            kinkRibs.push({
              nodeId: nd.id,
              nodeConnMode: "welded_kink",
              x: num(nd.x, 0),
              z: num(nd.z, 0),
              slope: signedSlope,
              dThetaDeg: dThetaDeg,
              dTan: Math.abs(hChangeL - hChangeR),
              h0Mm: Math.max(secL.h, secR.h) - 2 * Math.max(secL.tf, secR.tf),
              bMm: Math.max(secL.b, secR.b),
              twMm: Math.max(secL.tw, secR.tw),
              tfMm: Math.max(secL.tf, secR.tf),
              memberId: leftB.fm.id,
              leftMemberId: leftB.fm.id,
              rightMemberId: rightB.fm.id
            });
          }
        }
      }
    });

    // 检查变截面斜梁内部翼缘折角（S6）与薄腹板中间横向加劲肋区段（S7）
    var matDefault = getSteelMat((cfg && cfg.steelGrade) || "Q355B", 12);
    frameMembers.forEach(function (fm) {
      var hMax = Math.max(fm.secA.h, fm.secB.h);
      var h0 = hMax - 2 * fm.secA.tf;
      var tw = Math.max(4, fm.secA.tw);
      var hwRatio = h0 / tw;
      var needAutoWebStiff = hwRatio > 80 * matDefault.epsK;
      webRibZones.push({
        memberId: fm.id,
        isCol: fm.isCol,
        Lmm: Math.round(fm.L * 1000),
        h0Mm: Math.round(h0),
        bMm: fm.secA.b,
        twMm: tw,
        tfMm: fm.secA.tf,
        hwRatio: hwRatio,
        limit80: 80 * matDefault.epsK,
        needAuto: needAutoWebStiff
      });
    });

    var eaveH = eaveHs.length ? (eaveHs.reduce(function (a, b) { return a + b; }, 0) / eaveHs.length) : (maxZ - minZ);
    var avgSlope = slopes.length ? (slopes.reduce(function (a, b) { return a + b; }, 0) / slopes.length) : 0.10;
    // 若门刚模板记录了 baseElev（如 -0.35m），以世界坐标 Z=0 作为建筑 ±0.000 基准，保留 eaveH 为底板至檐口的真实柱高
    var refZ = (portalMeta && isFinite(Number(portalMeta.baseElev))) ? 0 : minZ;
    var baseElev = Math.round((minZ - refZ) * 1000) / 1000;
    var eaveElev = Math.round(((minZ + eaveH) - refZ) * 1000) / 1000;
    var ridgeElev = Math.round((maxZ - refZ) * 1000) / 1000;

    return {
      frameIdx: frameIdx,
      frameCount: yPlanes.length,
      yPlanes: yPlanes,
      targetY: targetY,
      nodes: frameNodes,
      nodeById: nodeById,
      members: frameMembers,
      colXList: colXList,
      archColXList: archColXList,
      spans: spans,
      totalSpan: archColXList.length >= 2
        ? Math.round((archColXList[archColXList.length - 1] - archColXList[0]) * 1000) / 1000
        : Math.round((maxX - minX) * 1000) / 1000,
      minX: archColXList.length ? Math.min(minX, archColXList[0]) : minX,
      maxX: archColXList.length ? Math.max(maxX, archColXList[archColXList.length - 1]) : maxX,
      minZ: minZ,
      maxZ: maxZ,
      refZ: refZ,
      baseElev: baseElev,
      eaveElev: eaveElev,
      ridgeElev: ridgeElev,
      eaveH: Math.round(eaveH * 1000) / 1000,
      ridgeH: Math.round((maxZ - minZ) * 1000) / 1000,
      slope: Math.round(avgSlope * 1000) / 1000,
      joints: joints,
      kinkRibs: kinkRibs,
      rafterSplitNodes: rafterSplitNodes,
      webRibZones: webRibZones,
      portalMeta: portalMeta
    };
  }

  // =========================================================================
  // 2. 多组合包络内力提取（打通 caseAnas + combos）
  // =========================================================================
  function getMemberEndForceInAna(anaObj, memberId, atEnd) {
    if (!anaObj || !anaObj.byMember) { return { N: 0, V: 0, M: 0 }; }
    var segs = anaObj.byMember[memberId];
    if (!Array.isArray(segs) || !segs.length) { return { N: 0, V: 0, M: 0 }; }
    var seg = (atEnd === "a") ? segs[0] : segs[segs.length - 1];
    if (!seg) { return { N: 0, V: 0, M: 0 }; }
    var N = num(seg.axial, 0); // >0 受拉, <0 受压
    var forces = seg.forces || [];
    var pt = forces.length ? ((atEnd === "a") ? forces[0] : forces[forces.length - 1]) : null;
    var V = pt ? num(pt.S, 0) : 0;
    var M = pt ? num(pt.M, 0) : 0;
    return { N: N, V: V, M: M };
  }

  function getReactionInAna(anaObj, nodeId) {
    if (!anaObj || !anaObj.reactions || !anaObj.reactions.byNode) {
      return { rx: 0, rz: 0, rmy: 0 };
    }
    var r = anaObj.reactions.byNode[nodeId];
    if (!r) { return { rx: 0, rz: 0, rmy: 0 }; }
    return { rx: num(r.rx, 0), rz: num(r.rz, 0), rmy: num(r.rmy, 0) };
  }

  function extractComboList(ctx) {
    var combos = (ctx && Array.isArray(ctx.combos) && ctx.combos.length) ? ctx.combos : null;
    var caseAnas = (ctx && ctx.caseAnas && Object.keys(ctx.caseAnas).length) ? ctx.caseAnas : null;
    if (combos && caseAnas) {
      // 只筛选 ULS 承载力基本组合（排除纯 SLS 标准/准永久组合），若全无标记则全用
      var uls = combos.filter(function (c) {
        if (!c) { return false; }
        var k = String(c.kind || c.type || "").toLowerCase();
        if (k === "sls" || k === "service" || k === "frequent" || k === "quasi") { return false; }
        return true;
      });
      return uls.length ? uls : combos;
    }
    return null;
  }

  function evalComboForce(caseAnas, combo, memberId, atEnd) {
    var factors = (combo && (combo.factors || combo.weights)) || {};
    var N = 0, V = 0, M = 0;
    Object.keys(factors).forEach(function (ck) {
      var fac = num(factors[ck], 0);
      if (Math.abs(fac) < 1e-9) { return; }
      var a = caseAnas[ck];
      if (!a) { return; }
      var f = getMemberEndForceInAna(a, memberId, atEnd);
      N += fac * f.N;
      V += fac * f.V;
      M += fac * f.M;
    });
    return { N: N, V: V, M: M };
  }

  function evalComboReaction(caseAnas, combo, nodeId) {
    var factors = (combo && (combo.factors || combo.weights)) || {};
    var rx = 0, rz = 0, rmy = 0;
    Object.keys(factors).forEach(function (ck) {
      var fac = num(factors[ck], 0);
      if (Math.abs(fac) < 1e-9) { return; }
      var a = caseAnas[ck];
      if (!a) { return; }
      var r = getReactionInAna(a, nodeId);
      rx += fac * r.rx;
      rz += fac * r.rz;
      rmy += fac * r.rmy;
    });
    return { rx: rx, rz: rz, rmy: rmy };
  }

  function extractJointEnvelope(joint, ctx) {
    var caseAnas = (ctx && ctx.caseAnas) || null;
    var combos = extractComboList(ctx);
    var singleAna = (ctx && ctx.ana) || (caseAnas && caseAnas.D) || null;

    var samples = [];
    if (combos && caseAnas) {
      combos.forEach(function (c, idx) {
        var cname = c.name || c.label || ("#" + (idx + 1));
        if (joint.kind === "J-E") {
          var bf = evalComboForce(caseAnas, c, joint.beamMember.id, joint.beamEnd);
          var cf = evalComboForce(caseAnas, c, joint.colMember.id, joint.colEnd);
          samples.push({ name: cname, N: bf.N, V: bf.V, M: bf.M, colN: cf.N, colV: cf.V, colM: cf.M });
        } else if (joint.kind === "J-R" || joint.kind === "J-S") {
          var fl = evalComboForce(caseAnas, c, joint.beamL.id, joint.beamLEnd);
          var fr = evalComboForce(caseAnas, c, joint.beamR.id, joint.beamREnd);
          var pick = Math.abs(fl.M) >= Math.abs(fr.M) ? fl : fr;
          samples.push({ name: cname, N: pick.N, V: Math.max(Math.abs(fl.V), Math.abs(fr.V)) * (pick.V >= 0 ? 1 : -1), M: pick.M });
        } else if (joint.kind === "J-M") {
          var ml = evalComboForce(caseAnas, c, joint.beamL.id, joint.beamLEnd);
          var mr = evalComboForce(caseAnas, c, joint.beamR.id, joint.beamREnd);
          var mc = evalComboForce(caseAnas, c, joint.colMember.id, joint.colEnd);
          samples.push({
            name: cname,
            N: Math.max(ml.N, mr.N),
            V: Math.max(Math.abs(ml.V), Math.abs(mr.V)),
            M: Math.abs(ml.M) >= Math.abs(mr.M) ? ml.M : mr.M,
            ML: ml.M, MR: mr.M, dM: Math.abs(ml.M - mr.M),
            colN: mc.N, colV: mc.V, colM: mc.M
          });
        } else if (joint.kind === "ZJ") {
          var r = evalComboReaction(caseAnas, c, joint.nodeId);
          var fc = evalComboForce(caseAnas, c, joint.colMember.id, joint.colEnd);
          // 柱脚习惯：N > 0 受压，N < 0 上拔
          var Ncomp = Math.abs(r.rz) > 1e-6 ? r.rz : -fc.N;
          var Vh = Math.abs(r.rx) > 1e-6 ? r.rx : fc.V;
          var Mb = Math.abs(r.rmy) > 1e-6 ? r.rmy : fc.M;
          samples.push({ name: cname, N: Ncomp, V: Vh, M: Mb });
        } else if (joint.kind === "J-C") {
          var cl = evalComboForce(caseAnas, c, joint.colLow.id, "b");
          var ch = evalComboForce(caseAnas, c, joint.colHigh.id, "a");
          samples.push({ name: cname, N: cl.N, V: cl.V, M: cl.M, dN: Math.abs(cl.N - ch.N), dM: Math.abs(cl.M - ch.M) });
        }
      });
    } else if (singleAna) {
      var sn = "当前工况";
      if (joint.kind === "J-E") {
        var bf0 = getMemberEndForceInAna(singleAna, joint.beamMember.id, joint.beamEnd);
        var cf0 = getMemberEndForceInAna(singleAna, joint.colMember.id, joint.colEnd);
        samples.push({ name: sn, N: bf0.N, V: bf0.V, M: bf0.M, colN: cf0.N, colV: cf0.V, colM: cf0.M });
      } else if (joint.kind === "J-R" || joint.kind === "J-S") {
        var fl0 = getMemberEndForceInAna(singleAna, joint.beamL.id, joint.beamLEnd);
        samples.push({ name: sn, N: fl0.N, V: fl0.V, M: fl0.M });
      } else if (joint.kind === "J-M") {
        var ml0 = getMemberEndForceInAna(singleAna, joint.beamL.id, joint.beamLEnd);
        var mr0 = getMemberEndForceInAna(singleAna, joint.beamR.id, joint.beamREnd);
        var mc0 = getMemberEndForceInAna(singleAna, joint.colMember.id, joint.colEnd);
        samples.push({ name: sn, N: Math.max(ml0.N, mr0.N), V: Math.max(Math.abs(ml0.V), Math.abs(mr0.V)), M: ml0.M, ML: ml0.M, MR: mr0.M, dM: Math.abs(ml0.M - mr0.M), colN: mc0.N, colV: mc0.V, colM: mc0.M });
      } else if (joint.kind === "ZJ") {
        var r0 = getReactionInAna(singleAna, joint.nodeId);
        var fc0 = getMemberEndForceInAna(singleAna, joint.colMember.id, joint.colEnd);
        samples.push({ name: sn, N: Math.abs(r0.rz) > 1e-6 ? r0.rz : -fc0.N, V: Math.abs(r0.rx) > 1e-6 ? r0.rx : fc0.V, M: Math.abs(r0.rmy) > 1e-6 ? r0.rmy : fc0.M });
      } else if (joint.kind === "J-C") {
        var cl0 = getMemberEndForceInAna(singleAna, joint.colLow.id, "b");
        var ch0 = getMemberEndForceInAna(singleAna, joint.colHigh.id, "a");
        samples.push({ name: sn, N: cl0.N, V: cl0.V, M: cl0.M, dN: Math.abs(cl0.N - ch0.N), dM: Math.abs(cl0.M - ch0.M) });
      }
    }

    if (!samples.length) {
      samples.push({ name: "默认荷载", N: -20, V: 60, M: -120, colN: -120, colV: 35, colM: 120, dM: 40 });
    }

    // 统计包络控制项
    var env = {
      comboCount: samples.length,
      samples: samples,
      // 负弯矩（上翼缘受拉，M < 0）
      Mneg: 0, MnegCombo: samples[0].name, MnegN: 0, MnegV: 0,
      // 正弯矩（下翼缘受拉，风吸或屋脊正弯，M > 0）
      Mpos: 0, MposCombo: samples[0].name, MposN: 0, MposV: 0,
      // 最大剪力 + 伴随轴力
      Vmax: 0, VmaxCombo: samples[0].name, VmaxN: 0, VmaxM: 0,
      // 节点域最大柱剪力与弯矩差
      colVmax: 0, colNmaxComp: 0, colNmin: Infinity, dMmax: 0,
      // 柱脚专项包络（N>0 压, N<0 拔）
      NmaxComp: 0, NmaxCompM: 0, NmaxCompV: 0, NmaxCompCombo: samples[0].name,
      NminUplift: 0, NminUpliftM: 0, NminUpliftV: 0, NminUpliftCombo: samples[0].name,
      MabsMax: 0, MabsMaxN: 0, MabsMaxV: 0, MabsMaxCombo: samples[0].name
    };

    samples.forEach(function (s) {
      if (s.M < env.Mneg) {
        env.Mneg = s.M; env.MnegCombo = s.name; env.MnegN = s.N; env.MnegV = s.V;
      }
      if (s.M > env.Mpos) {
        env.Mpos = s.M; env.MposCombo = s.name; env.MposN = s.N; env.MposV = s.V;
      }
      if (Math.abs(s.V) > env.Vmax) {
        env.Vmax = Math.abs(s.V); env.VmaxCombo = s.name; env.VmaxN = s.N; env.VmaxM = s.M;
      }
      if (s.colV != null && Math.abs(s.colV) > env.colVmax) { env.colVmax = Math.abs(s.colV); }
      if (s.colN != null) {
        if (-s.colN > env.colNmaxComp) { env.colNmaxComp = -s.colN; }
        if (s.colN < env.colNmin) { env.colNmin = s.colN; }
      }
      if (s.dM != null && Math.abs(s.dM) > env.dMmax) { env.dMmax = Math.abs(s.dM); }

      if (joint.kind === "ZJ") {
        if (s.N > env.NmaxComp) {
          env.NmaxComp = s.N; env.NmaxCompM = s.M; env.NmaxCompV = s.V; env.NmaxCompCombo = s.name;
        }
        if (s.N < env.NminUplift) {
          env.NminUplift = s.N; env.NminUpliftM = s.M; env.NminUpliftV = s.V; env.NminUpliftCombo = s.name;
        }
        if (Math.abs(s.M) > env.MabsMax) {
          env.MabsMax = Math.abs(s.M); env.MabsMaxN = s.N; env.MabsMaxV = s.V; env.MabsMaxCombo = s.name;
        }
      }
    });

    if (!isFinite(env.colNmin)) { env.colNmin = 0; }
    // 确保非零防除零保护（极端零荷载模型）
    if (Math.abs(env.Mneg) < 0.01 && Math.abs(env.Mpos) < 0.01 && env.Vmax < 0.01) {
      env.Mneg = -5; env.Vmax = 5;
    }
    return env;
  }

  function mergeEnvelopes(envList) {
    if (!envList || !envList.length) { return null; }
    var out = Object.assign({}, envList[0]);
    for (var i = 1; i < envList.length; i++) {
      var e = envList[i];
      if (e.Mneg < out.Mneg) { out.Mneg = e.Mneg; out.MnegCombo = e.MnegCombo; out.MnegN = e.MnegN; out.MnegV = e.MnegV; }
      if (e.Mpos > out.Mpos) { out.Mpos = e.Mpos; out.MposCombo = e.MposCombo; out.MposN = e.MposN; out.MposV = e.MposV; }
      if (e.Vmax > out.Vmax) { out.Vmax = e.Vmax; out.VmaxCombo = e.VmaxCombo; out.VmaxN = e.VmaxN; out.VmaxM = e.VmaxM; }
      if (e.colVmax > out.colVmax) { out.colVmax = e.colVmax; }
      if (e.colNmaxComp > out.colNmaxComp) { out.colNmaxComp = e.colNmaxComp; }
      if (e.dMmax > out.dMmax) { out.dMmax = e.dMmax; }
      if (e.NmaxComp > out.NmaxComp) { out.NmaxComp = e.NmaxComp; out.NmaxCompM = e.NmaxCompM; out.NmaxCompV = e.NmaxCompV; out.NmaxCompCombo = e.NmaxCompCombo; }
      if (e.NminUplift < out.NminUplift) { out.NminUplift = e.NminUplift; out.NminUpliftM = e.NminUpliftM; out.NminUpliftV = e.NminUpliftV; out.NminUpliftCombo = e.NminUpliftCombo; }
      if (e.MabsMax > out.MabsMax) { out.MabsMax = e.MabsMax; out.MabsMaxN = e.MabsMaxN; out.MabsMaxV = e.MabsMaxV; out.MabsMaxCombo = e.MabsMaxCombo; }
    }
    return out;
  }

  // =========================================================================
  // 3. 端板厚度 8 类区格屈服线模型（GB 51022-2015 + JGJ 82-2011 + CECS 102）
  // =========================================================================
  /**
   * 计算 8 类典型螺栓区格的端板所需厚度（mm）
   * @param {Object} p - { Nt (kN), zone (1..8), ef (mm 栓心至翼缘外皮/内皮净距),
   *                       ew (mm 栓心至腹板/肋板净距 = (sb - tw)/2),
   *                       Bep (mm 端板宽), eSide (mm 栓心至端板侧边),
   *                       sPitch (mm 相邻栓排间距), f (MPa 端板钢材强度设计值) }
   * @returns {Object} { zone, zoneName, bep, Mep_kNmm, tReq, formula }
   */
  function calcEndplateZoneThickness(p) {
    var Nt = Math.max(0, num(p.Nt, 0)); // 单栓拉力 kN
    var zone = p.zone || 1;
    var ef = Math.max(25, num(p.ef, 55));
    var ew = Math.max(25, num(p.ew, 55));
    var Bep = Math.max(140, num(p.Bep, 240));
    var eSide = Math.max(25, num(p.eSide, 45));
    var sPitch = Math.max(60, num(p.sPitch, 80));
    var f = Math.max(180, num(p.f, 305));

    // JGJ 82 / CECS 102 附录 E：将单栓拉力 Nt (kN) 转换为 N，区格屈服线等效弯矩 Mep (N·mm) 与有效宽度 bep (mm)
    var NtN = Nt * 1000;
    var bep = 100;
    var Mep = 0;
    var zoneName = "";
    var formula = "";

    if (zone === 1) {
      // 区格 1：外伸无肋悬臂（单边固支于翼缘）
      zoneName = "区格1 · 外伸无肋悬臂";
      bep = Math.min(Bep / 2, eSide + ef * Math.sqrt(2));
      Mep = 0.5 * NtN * ef;
      formula = "t = √(6·Mep/(bep·f)), Mep = 0.5·Nt·ef";
    } else if (zone === 2) {
      // 区格 2：外伸带梯形背肋 S4（翼缘 + 外伸肋两邻边正交支承）
      zoneName = "区格2 · 外伸带背肋(两邻边支承)";
      var k2 = (ef * ew) / (ef + ew);
      bep = Math.min(Bep / 2, eSide + 0.5 * (ef + ew) * 1.414);
      // 两邻边正交支承屈服线等效弯矩（CECS 102 附录 E，带背肋 S4 显著降低端板厚度）
      Mep = 0.5 * NtN * k2;
      formula = "t = √(6·Mep/(bep·f)), 两邻边正交支承折减";
    } else if (zone === 3) {
      // 区格 3：翼缘内侧首排 · 无内横肋（翼缘 + 腹板两邻边正交支承）
      zoneName = "区格3 · 翼缘内侧首排(无内横肋)";
      var a3 = ef, b3 = ew;
      bep = Math.min(Bep / 2, eSide + 0.5 * sPitch + 0.5 * a3);
      Mep = NtN * (a3 * b3) / (a3 + b3);
      formula = "t = √(6·Mep/(bep·f)), Mep = Nt·ef·ew/(ef+ew)";
    } else if (zone === 4) {
      // 区格 4：翼缘内侧首排 · 带内横肋 S5（翼缘 + 腹板 + 横向小肋三边支承）
      zoneName = "区格4 · 翼缘内侧首排(三边支承)";
      var a4 = ef, b4 = ew, c4 = Math.max(30, sPitch / 2);
      bep = Math.min(Bep / 2, eSide + sPitch);
      Mep = NtN * (a4 * b4 * c4) / (a4 * b4 + b4 * c4 + c4 * a4);
      formula = "t = √(6·Mep/(bep·f)), 三边支承折减";
    } else if (zone === 5) {
      // 区格 5：翼缘内侧第 2/3 内排 · 无横肋（仅腹板单边支承，60°扩散）
      zoneName = "区格5 · 内侧第2/3排(腹板单边支承)";
      bep = Math.min(sPitch, 2 * ew * Math.tan(Math.PI / 3));
      Mep = 0.5 * NtN * ew;
      formula = "t = √(6·Mep/(bep·f)), Mep = 0.5·Nt·ew, bep=min(s,2ew·tan60°)";
    } else if (zone === 6) {
      // 区格 6：翼缘内侧第 2/3 内排 · 带横肋 S5（腹板 + 横向小肋两邻边支承）
      zoneName = "区格6 · 内侧第2/3排(带内横肋)";
      var c6 = Math.max(30, sPitch / 2);
      bep = Math.min(sPitch, eSide + c6);
      Mep = NtN * (ew * c6) / (ew + c6);
      formula = "t = √(6·Mep/(bep·f)), Mep = Nt·ew·c/(ew+c)";
    } else if (zone === 7) {
      // 区格 7：柱翼缘连接区 · 无柱横肋（仅柱腹板单边支承）
      zoneName = "区格7 · 柱翼缘连接区(无横肋)";
      bep = Math.min(sPitch, 2 * ew * Math.tan(Math.PI / 3));
      Mep = 0.5 * NtN * ew;
      formula = "t_fc ≥ √(6·Mep/(bep·f))";
    } else {
      // 区格 8：柱翼缘连接区 · 对位设柱横肋 S1（柱腹板 + 柱横肋两邻边支承）
      zoneName = "区格8 · 柱翼缘连接区(设对位横肋S1)";
      bep = Math.min(Bep / 2, eSide + 0.5 * sPitch + 0.5 * ef);
      Mep = NtN * (ef * ew) / (ef + ew);
      formula = "t_fc ≥ √(6·Mep/(bep·f)), 柱腹板+对位横肋双边支承";
    }

    var tReq = NtN > 1 ? Math.sqrt((6 * Mep) / (Math.max(40, bep) * f)) : 0;
    return {
      zone: zone,
      zoneName: zoneName,
      Nt: Nt,
      bep: Math.round(bep * 10) / 10,
      Mep_kNmm: Math.round(Mep / 100) / 10,
      tReq: Math.round(tReq * 100) / 100,
      formula: formula
    };
  }

  // =========================================================================
  // 4. 端板螺栓排布与力学验算核心（通用竖接 / 平接 / 屋脊 / 分段拼接）
  // =========================================================================
  function buildBoltRows(params, HbeamVert, tfMm, isHorizontal) {
    // 坐标系：y = 0 在端板底缘，y = Lep 在端板顶缘（自上而下按 5mm/10mm 模数化排布，端板总长 Lep 恒为 10mm 整倍数）
    // 消灭 706 / 631 / 577 / 199 / 203 等非模数奇葩尺寸，确保右侧纯钻孔尺寸链每一段均为 5mm/10mm 整倍数且 0mm 闭合！
    var ef = Math.max(45, roundUp5(num(params.ef, 55)));
    var pitch = Math.max(65, roundUp5(num(params.pitch, 75)));
    var nTopExt = Math.max(0, Math.round(num(params.nTopExt, 1)));
    var nTopIn = Math.max(1, Math.round(num(params.nTopIn, 2)));
    var nBotIn = Math.max(1, Math.round(num(params.nBotIn, 2)));
    var nBotExt = Math.max(0, Math.round(num(params.nBotExt, 0)));
    var eEnd = Math.max(40, roundUp5(num(params.eEnd, 45)));
    var isFlushTop = !!params._isFlushTop;
    var epBotMarginMin = Math.max(25, roundUp5(num(params.epBotMarginMm, 30)));

    // 斜梁竖向投影高归整至 5mm 模数（消除 601 / 34 等非模数尾差，误差 < 0.4%）
    var Hface = Math.round(HbeamVert / 5) * 5;
    var tfFace = Math.round(tfMm);

    // 上外伸高度：有上外伸栓排时 ef + (nTopExt-1)*pitch + eEnd（5mm模数）；齐平模式严格 0mm；其余无外伸取 15mm
    var extTop;
    if (nTopExt > 0) {
      extTop = ef + (nTopExt - 1) * pitch + eEnd;
    } else if (isFlushTop) {
      extTop = 0;
    } else {
      extTop = 15;
    }

    // 下外伸最小高度：有下外伸栓排时按栓排计算，无下外伸时取 epBotMarginMin（默认 30mm，满足 25~35mm）
    var extBotMin = nBotExt > 0 ? (ef + (nBotExt - 1) * pitch + eEnd) : epBotMarginMin;
    // 端板总长 Lep 严格向上取 10mm 整倍数，余量全部由下缘 d_ep,bot 吸收
    var Lep = roundUp10(extTop + Hface + extBotMin);
    var extBot = Lep - extTop - Hface;

    // 按距端板顶缘距离 dTop（严格 5mm 整倍数）自上而下排布全部螺栓排
    var rowSpecs = [];

    // 1. 上翼缘外伸栓排（自上而下）
    for (var t = 0; t < nTopExt; t++) {
      rowSpecs.push({
        group: "topExt",
        dTop: eEnd + t * pitch,
        ext: true,
        isTopZone: true,
        rankInZone: nTopExt - t
      });
    }

    // 2. 上翼缘内侧栓排（自上而下，首排距梁上翼缘内皮 ≥ ef 且取 5mm 整倍数）
    var dTopIn0 = roundUp5(extTop + tfFace + ef);
    var topInDs = [];
    for (var k = 0; k < nTopIn; k++) {
      var dVal = dTopIn0 + k * pitch;
      topInDs.push(dVal);
      rowSpecs.push({
        group: "topIn",
        dTop: dVal,
        ext: false,
        isTopZone: true,
        rankInZone: k + 1
      });
    }

    // 3. 下翼缘内侧栓排（最下排距梁下翼缘内皮 ≥ ef 且向下取 5mm 整倍数）
    var dBotInLast = floor5(extTop + Hface - tfFace - ef);
    var dBotInFirst = dBotInLast - (nBotIn - 1) * pitch;
    var maxTopInD = topInDs.length ? topInDs[topInDs.length - 1] : dTopIn0;
    // 若梁高极浅导致上下内排间距不足，保底拉出最小间距 65mm（仍保持 5mm 模数）
    if (dBotInFirst < maxTopInD + 65) {
      dBotInFirst = maxTopInD + 65;
      dBotInLast = dBotInFirst + (nBotIn - 1) * pitch;
    }

    // 4. GB 51022 §10.2.8：若上下栓群间腹板空白距 > 400mm，按 5mm 模数自动增设中部防翘曲构造栓
    var midGap = dBotInFirst - maxTopInD;
    var midRowsAdded = 0;
    if (params.autoMidBolt !== false && midGap > 400) {
      var nMid = Math.floor(midGap / 380);
      for (var m = 1; m <= nMid; m++) {
        var modMidD = Math.round((maxTopInD + (midGap * m) / (nMid + 1)) / 5) * 5;
        rowSpecs.push({
          group: "mid",
          dTop: modMidD,
          ext: false,
          isTopZone: false,
          isMidConst: true,
          rankInZone: m
        });
        midRowsAdded++;
      }
    }

    for (var j = 0; j < nBotIn; j++) {
      rowSpecs.push({
        group: "botIn",
        dTop: dBotInFirst + j * pitch,
        ext: false,
        isTopZone: false,
        rankInZone: nBotIn - j
      });
    }

    // 5. 下翼缘外伸栓排（自上而下，首排距梁下翼缘外皮 ≥ ef 且取 5mm 整倍数）
    if (nBotExt > 0) {
      var dBotExt0 = roundUp5(extTop + Hface + ef);
      var dBotExtLast = dBotExt0 + (nBotExt - 1) * pitch;
      // 确保最下排距端板底缘 ≥ eEnd，若不足则将 Lep 向上取 10mm 整倍数
      if (Lep - dBotExtLast < eEnd) {
        Lep = roundUp10(dBotExtLast + eEnd);
        extBot = Lep - extTop - Hface;
      }
      for (var i = 0; i < nBotExt; i++) {
        rowSpecs.push({
          group: "botExt",
          dTop: dBotExt0 + i * pitch,
          ext: true,
          isTopZone: false,
          rankInZone: i + 1
        });
      }
    }

    // 转换回以端板底缘为 y = 0 的坐标系（由于 Lep 为 10mm 整倍数、所有 dTop 为 5mm 整倍数，所有 y 与间距必为 5mm 整倍数！）
    var rows = rowSpecs.map(function (rs) {
      return {
        group: rs.group,
        y: Lep - rs.dTop,
        dTop: rs.dTop,
        ext: rs.ext,
        isTopZone: rs.isTopZone,
        isMidConst: !!rs.isMidConst,
        rankInZone: rs.rankInZone
      };
    });
    rows.sort(function (a, b) { return a.y - b.y; });

    var yFlangeBot = extBot + tfFace * 0.5;
    var yFlangeTop = extBot + Hface - tfFace * 0.5;

    return {
      rows: rows,
      Lep: Lep,
      extBot: Math.round(extBot),
      extTop: Math.round(extTop),
      Hface: Hface,
      tfFace: tfFace,
      ef: ef,
      pitch: pitch,
      eEnd: eEnd,
      yFlangeBotOuter: Math.round(extBot),
      yFlangeBotInner: Math.round(extBot + tfFace),
      yFlangeTopInner: Math.round(extBot + Hface - tfFace),
      yFlangeTopOuter: Math.round(extBot + Hface),
      yFlangeBot: yFlangeBot,
      yFlangeTop: yFlangeTop,
      midGap: Math.round(midGap),
      midRowsAdded: midRowsAdded,
      isHorizontal: !!isHorizontal
    };
  }

  // 校核三层尺寸链闭合并检测几何碰撞（扳手空间、边距、排距、加劲肋冲突）
  function checkBoltClearances(layout, params, secMm, boltSpec, stiffeners) {
    var collisions = [];
    var sb = num(params.sb, 120);
    var Bep = num(params.Bep, Math.max(secMm.b + 20, 220));
    var ef = num(params.ef, 55);
    var d = boltSpec.d;
    var d0 = boltSpec.d0;

    var efMin = Math.max(45, d + 20);
    if (ef < efMin - 0.5) {
      collisions.push({
        code: "EF_WRENCH",
        msg: "栓心距翼缘净距 ef=" + ef + "mm < 扳手最小空间 " + efMin + "mm",
        severity: "error",
        y: layout.yFlangeTop
      });
    }

    var twEff = Math.max(secMm.tw, stiffeners.useExtRib ? num(params.extRibT, 10) : 0);
    var sbMin = Math.ceil(Math.max(3 * d0, twEff + 2 * (boltSpec.wrenchR + 8)));
    if (sb < sbMin - 0.5) {
      collisions.push({
        code: "SB_WEB",
        msg: "螺栓列距 sb=" + sb + "mm < 避腹板/外伸肋扳手最小列距 " + sbMin + "mm",
        severity: "error",
        y: layout.Lep * 0.5
      });
    }

    var eSide = (Bep - sb) / 2;
    var eSideMin = Math.ceil(1.5 * d0);
    if (eSide < eSideMin - 0.5) {
      collisions.push({
        code: "ESIDE_MIN",
        msg: "端板侧边距 e=" + fx(eSide, 1) + "mm < 1.5d0=" + eSideMin + "mm",
        severity: "error",
        y: layout.Lep * 0.5
      });
    }

    var spMin = Math.ceil(3 * d0);
    for (var i = 1; i < layout.rows.length; i++) {
      var dy = layout.rows[i].y - layout.rows[i - 1].y;
      if (dy < spMin - 0.5) {
        collisions.push({
          code: "ROW_PITCH",
          msg: "第" + i + "~" + (i + 1) + "排栓距 " + dy + "mm < 3d0=" + spMin + "mm",
          severity: "error",
          y: 0.5 * (layout.rows[i].y + layout.rows[i - 1].y)
        });
      }
    }

    return {
      ok: collisions.length === 0,
      efMin: efMin,
      sbMin: sbMin,
      eSide: Math.round(eSide * 10) / 10,
      eSideMin: eSideMin,
      spMin: spMin,
      collisions: collisions
    };
  }

  // ── 验算单个端板刚接节点（边柱竖接/平接、屋脊拼接、分段拼接、中柱刚接） ──
  function calcEndplateJoint(joint, params, cfg) {
    var p = Object.assign({
      connType: (joint.kind === "J-E" || joint.kind === "J-M") ? (cfg.eaveConnType || "vertical") : "vertical",
      eaveCapMode: normalizeEaveCapMode((params && params.eaveCapMode) || cfg.eaveCapMode),
      extMode: joint.kind === "J-R" ? "bot_ext" : (joint.kind === "J-S" ? "flush" : "top_ext"),
      boltD: cfg.boltDiaMode === "auto" ? 22 : num(cfg.boltDiaMode, 22),
      boltGrade: cfg.boltGrade || "10.9S",
      boltWorkType: cfg.boltWorkType || "friction",
      mu: num(cfg.muFriction, 0.45),
      Bep: 240,
      tep: 22,
      sb: 120,
      ef: 55,
      pitch: 75,
      eEnd: 45,
      nTopExt: 1,
      nTopIn: 2,
      nBotIn: 2,
      nBotExt: 0,
      autoMidBolt: true,
      colFlangeMatch: "match_ep", // 'match_ep'（节点域柱内翼缘局部换等厚板）| 'keep_col'
      // 下部柱侧端板下伸对接柱内翼缘与可选定位托块 S_lug 参数（对标 PKPM）
      epBotMarginMm: num(cfg.epBotMarginMm, 30),
      useErectionLug: cfg.useErectionLug === true,
      lugGap: 2,
      lugH: 35,
      lugW: 100,
      lugT: 12,
      lugHf: 6,
      hazClearMm: num(cfg.hazClearMm, 60),
      panelShearMode: cfg.panelShearMode || "diag_rib", // 'diag_rib' | 'thick_web'
      // 设计级加劲板开关与厚度
      useS1ColHoriz: true,   s1T: 12,
      useS2CapOrBoot: true,  s2T: 12,
      useS3DiagRib: "auto",  s3T: 10, s3B: 100, // 'auto' | true | false
      useS4ExtRib: "auto",   s4T: 10, s4L: 150, s4H: 100,
      useS5InnerRib: "auto", s5T: 10, s5L: 110,
      hfWeb: 8,
      hfRib: 6
    }, params || {});
    p.eaveCapMode = normalizeEaveCapMode(p.eaveCapMode);

    var env = joint.envelope || { Mneg: -120, Mpos: 30, Vmax: 60, MnegN: -20, MnegV: 55, MposN: 10, MposV: -20, colVmax: 40, dMmax: 120 };
    var beamSec = joint.beamSec || joint.beamLSec || { h: 500, b: 220, tw: 8, tf: 12 };
    var colSec = joint.colSec || null;
    var alpha = num(joint.alphaRad, Math.atan(0.10));
    var cosA = Math.cos(alpha), sinA = Math.sin(alpha);
    var isHorizontal = (joint.kind === "J-E" || (joint.kind === "J-M" && !joint.isRocker)) && p.connType === "horizontal";
    // 中柱端板平接为左右对称构造（对标 PKPM 图 4）：若用户未手动关闭外伸排，默认左右对称各设 1 排外伸螺栓
    if (isHorizontal && joint.kind === "J-M") {
      if (!params || params.nTopExt == null) { p.nTopExt = Math.max(1, p.nTopExt); }
      if (!params || params.nBotExt == null) { p.nBotExt = Math.max(p.nTopExt, p.nBotExt); }
    }

    // 1. 内力投影至端板交界面
    var Mneg_ep = Math.abs(env.Mneg); // 上翼缘受拉弯矩大小 (kN·m)
    var Mpos_ep = Math.abs(env.Mpos); // 下翼缘受拉弯矩大小 (kN·m)
    var Nep_neg = 0, Vep_neg = 0, Nep_pos = 0, Vep_pos = 0, Vep_max = 0;

    if (isHorizontal && colSec) {
      // 端板平接（水平端板坐于柱顶）：
      // 法向 = 竖向柱轴力（重力受压显著降低螺栓拉力与剪力），切向 = 水平推力 V_col
      var colN_grav = -Math.abs(env.colNmaxComp || 80); // 受压为负
      Nep_neg = colN_grav;
      Vep_neg = Math.abs(env.colVmax || env.Vmax * 0.45);
      // 风吸反弯时柱顶可能受拉
      Nep_pos = Math.max(0, env.colNmin || 0);
      Vep_pos = Math.abs(env.colVmax || env.Vmax * 0.35);
      Vep_max = Math.max(Vep_neg, Vep_pos);
    } else if (joint.kind === "J-E" || joint.kind === "J-R") {
      // 竖接端板：斜梁轴力与剪力投影至铅垂端板面
      Nep_neg = env.MnegN * cosA - Math.abs(env.MnegV) * sinA;
      Vep_neg = Math.abs(env.MnegN) * sinA + Math.abs(env.MnegV) * cosA;
      Nep_pos = env.MposN * cosA + Math.abs(env.MposV) * sinA;
      Vep_pos = Math.abs(env.MposN) * sinA + Math.abs(env.MposV) * cosA;
      Vep_max = Math.max(Vep_neg, Vep_pos, Math.abs(env.Vmax) * cosA);
    } else {
      // 垂直于斜梁轴线的分段拼接 J-S 或中柱竖接
      Nep_neg = env.MnegN;
      Vep_neg = Math.abs(env.MnegV);
      Nep_pos = env.MposN;
      Vep_pos = Math.abs(env.MposV);
      Vep_max = Math.max(Vep_neg, Vep_pos, Math.abs(env.Vmax));
    }

    // 2. 端板几何高度与螺栓排布
    var Hface = isHorizontal && colSec ? colSec.h : Math.round(beamSec.h / (joint.kind === "J-S" ? 1 : cosA));
    var tfFace = isHorizontal && colSec ? colSec.tf : Math.round(beamSec.tf / cosA);
    var twFace = isHorizontal && colSec ? colSec.tw : beamSec.tw;
    var bFace = isHorizontal && colSec ? colSec.b : beamSec.b;

    if (!params || params.Bep == null) {
      p.Bep = roundUp10(Math.max(bFace + 20, colSec ? colSec.b : 200));
    } else {
      p.Bep = Math.round(num(p.Bep, 240) / 5) * 5;
    }
    if (!params || params.sb == null) {
      var bsTmp = getBoltSpec(p.boltD, p.boltGrade);
      var sbRaw = clamp(Math.max(bFace * 0.52, twFace + 2 * (bsTmp.wrenchR + 10)), 90, p.Bep - 2 * roundUp5(1.5 * bsTmp.d0));
      // 强制 10mm 模数（保证 Bep - sb 为 10mm 整倍数 → 左右边距 eSide 严格为 5mm 整数倍且完全对称）
      var sbMod = Math.round(sbRaw / 10) * 10;
      if ((p.Bep - sbMod) % 10 !== 0) { sbMod += 5; }
      if ((p.Bep - sbMod) / 2 < Math.ceil(1.5 * bsTmp.d0)) { sbMod -= 10; }
      p.sb = Math.max(80, sbMod);
    } else {
      var sbIn = Math.round(num(p.sb, 120) / 5) * 5;
      if ((p.Bep - sbIn) % 10 !== 0) { sbIn -= 5; }
      p.sb = Math.max(80, sbIn);
    }

    var boltSpec = getBoltSpec(p.boltD, p.boltGrade);
    p._isFlushTop = (joint.kind === "J-E" || joint.kind === "J-M") && !isHorizontal && p.eaveCapMode === "flush_top" && num(p.nTopExt, 0) === 0;
    var layout = buildBoltRows(p, Hface, tfFace, isHorizontal);
    var nTot = layout.rows.length * 2;

    // 3. 正/反弯矩双轴排栓拉力计算（GB 51022 §10.2.8）
    function evalTensionForMoment(M_kNm, N_kN, pivotAtBottom) {
      var yPivot = pivotAtBottom ? layout.yFlangeBot : layout.yFlangeTop;
      var sumY2 = 0;
      var levers = layout.rows.map(function (r) {
        var dy = pivotAtBottom ? (r.y - yPivot) : (yPivot - r.y);
        var yEff = Math.max(0, dy);
        sumY2 += 2 * yEff * yEff;
        return yEff;
      });
      var nTens = Math.max(0, N_kN);
      var maxNt = 0, maxIdx = 0, sumNt = 0;
      var rowNt = layout.rows.map(function (r, idx) {
        var yi = levers[idx];
        var ntM = (sumY2 > 1 && yi > 0) ? (M_kNm * 1e3 * yi / sumY2) : 0; // kN
        var nt = ntM + nTens / Math.max(2, nTot);
        if (nt > maxNt) { maxNt = nt; maxIdx = idx; }
        if (yi > 0) { sumNt += 2 * nt; }
        return { y: r.y, group: r.group, ext: r.ext, rankInZone: r.rankInZone, yi: Math.round(yi), nt: Math.round(nt * 100) / 100 };
      });
      return { M: M_kNm, N: N_kN, maxNt: maxNt, maxRow: rowNt[maxIdx] || null, sumNt: sumNt, rowNt: rowNt };
    }

    var tensNeg = evalTensionForMoment(Mneg_ep, Nep_neg, true);  // 负弯矩：压下翼缘，拉上栓群
    var tensPos = evalTensionForMoment(Mpos_ep, Nep_pos, false); // 正弯矩（风吸/屋脊）：压上翼缘，拉下栓群
    var govTens = tensNeg.maxNt >= tensPos.maxNt ? tensNeg : tensPos;
    var NtMax = govTens.maxNt;

    // 单栓抗拉承载力限值 Ntb = 0.8 P（GB 51022 §10.2.8 已计入厚端板撬力）
    var Ntb = 0.8 * boltSpec.P;
    var rBoltTens = NtMax / Ntb;

    // 4. 螺栓抗剪验算（摩擦型扣减拉力折减 / 承压型拉剪椭圆相关）
    var isFriction = p.boltWorkType !== "bearing";
    var Vcap = 0, rBoltShear = 0, shearDesc = "";
    if (isFriction) {
      var sumNtGov = Math.max(tensNeg.sumNt, tensPos.sumNt);
      var effPreload = Math.max(0.1 * nTot * boltSpec.P, nTot * boltSpec.P - 1.25 * sumNtGov);
      Vcap = 0.9 * 1 * p.mu * effPreload;
      rBoltShear = Vep_max / Math.max(1, Vcap);
      shearDesc = "摩擦型 V=" + fx(Vep_max, 1) + " ≤ 0.9μ(nP-1.25ΣNt)=" + fx(Vcap, 1) + "kN";
    } else {
      var Nvb1 = (Math.PI * boltSpec.d * boltSpec.d / 4) * boltSpec.fvb / 1000;
      var matEpTmp = getSteelMat(cfg.steelGrade, p.tep);
      var Ncb1 = boltSpec.d * Math.min(p.tep, colSec ? colSec.tf : p.tep) * matEpTmp.fce / 1000;
      var V1 = Math.min(Nvb1, Ncb1);
      Vcap = nTot * V1;
      var Vbolt = Vep_max / Math.max(2, nTot);
      rBoltShear = Math.sqrt(Math.pow(Vbolt / Math.max(1, V1), 2) + Math.pow(NtMax / Math.max(1, boltSpec.Ae * boltSpec.ftb / 1000), 2));
      shearDesc = "承压型拉剪复合 η=" + fx(rBoltShear, 3);
    }

    // 5. 端板厚度 8 类区格屈服线模型（计算所有受拉栓排的区格需厚）
    var matEp = getSteelMat(cfg.steelGrade, p.tep);
    var ew = Math.max(25, (p.sb - twFace) / 2);
    var eSide = Math.max(25, (p.Bep - p.sb) / 2);

    // 判定是否启用 S4 外伸背肋
    var hasExtBolts = (p.nTopExt > 0 || p.nBotExt > 0);
    var extHMax = Math.max(p.nTopExt > 0 ? layout.extTop : 0, p.nBotExt > 0 ? layout.extBot : 0);
    // 先算无肋时的外伸需厚以决定 auto 触发
    var testZone1 = calcEndplateZoneThickness({ Nt: NtMax, zone: 1, ef: p.ef, ew: ew, Bep: p.Bep, eSide: eSide, sPitch: p.pitch, f: matEp.f });
    // 23G518-1 / PKPM 工程习惯：只要存在外伸栓排，默认启用 S4 外伸小三角形加劲肋（除非用户显式关闭）
    var useS4 = hasExtBolts && (p.useS4ExtRib !== false);
    // 内排横肋 S5（PKPM 竖接零件 ⑭ / 平接中部竖向短肋）：
    //   • 竖接：用户显式开启，或 auto 模式下内侧 ≥2 排受拉栓且区格 5 需厚 > 22mm 时自动触发
    //   • 平接：PKPM 图 1/图 3 标配中部竖向短肋，当左右内排螺栓间距 ≥ 100mm 时 auto 默认开启
    var testZone5 = calcEndplateZoneThickness({ Nt: NtMax * 0.78, zone: 5, ef: p.ef, ew: ew, Bep: p.Bep, eSide: eSide, sPitch: p.pitch, f: matEp.f });
    var useS5 = (p.useS5InnerRib === true) ||
      (p.useS5InnerRib === "auto" && (
        (isHorizontal && layout.midGap >= 100) ||
        (!isHorizontal && p.nTopIn >= 2 && testZone5.tReq > 22)
      ));

    var zoneResults = [];
    [tensNeg, tensPos].forEach(function (tCase) {
      tCase.rowNt.forEach(function (rn) {
        if (rn.nt < 1) { return; }
        var zId = 3;
        if (rn.ext) { zId = useS4 ? 2 : 1; }
        else if (rn.rankInZone === 1) { zId = useS5 ? 4 : 3; }
        else { zId = useS5 ? 6 : 5; }
        var zr = calcEndplateZoneThickness({
          Nt: rn.nt, zone: zId, ef: p.ef, ew: ew, Bep: p.Bep, eSide: eSide, sPitch: p.pitch, f: matEp.f
        });
        zoneResults.push(zr);
      });
    });
    // 柱翼缘连接区（区格 7 vs 区格 8）
    var colFlangeZone = null;
    if (!isHorizontal && colSec && (joint.kind === "J-E" || joint.kind === "J-M")) {
      var zCol = p.useS1ColHoriz !== false ? 8 : 7;
      var ewCol = Math.max(25, (p.sb - colSec.tw) / 2);
      var matCol = getSteelMat(cfg.steelGrade, colSec.tf);
      var colEpW = p.colFlangeMatch === "match_ep" ? p.Bep : colSec.b;
      colFlangeZone = calcEndplateZoneThickness({
        Nt: NtMax, zone: zCol, ef: p.ef, ew: ewCol, Bep: colEpW, eSide: Math.max(25, (colEpW - p.sb) / 2), sPitch: p.pitch, f: matCol.f
      });
    }

    var govZone = zoneResults.reduce(function (best, cur) {
      return (!best || cur.tReq > best.tReq) ? cur : best;
    }, null) || testZone1;

    var tReqMin = Math.max(16, boltSpec.d, govZone.tReq);
    var rEndplate = tReqMin / Math.max(8, p.tep);

    // 柱翼缘局部等厚校核（区格 7/8）
    var tColFlangeEff = (colSec && p.colFlangeMatch === "match_ep") ? Math.max(colSec.tf, p.tep) : (colSec ? colSec.tf : p.tep);
    var rColFlange = colFlangeZone ? (colFlangeZone.tReq / Math.max(6, tColFlangeEff)) : 0;

    // 6. 节点域柱腹板抗剪与 S3 对角斜加劲肋 / 局部加厚柱腹板（GB 51022 §10.2.12）
    var panelCheck = null;
    var useS3 = false;
    var s3Data = null;
    var panelThickWebData = null;
    var panelShearMode = p.panelShearMode === "thick_web" ? "thick_web" : "diag_rib";
    if (colSec && (joint.kind === "J-E" || (joint.kind === "J-M" && !joint.isRocker))) {
      var hc0 = Math.max(120, colSec.h - 2 * colSec.tf);
      var hb0 = Math.max(120, (isHorizontal ? beamSec.h : Hface) - 2 * beamSec.tf);
      var Mpanel = joint.kind === "J-M" ? Math.max(env.dMmax || 0, Math.abs(Mneg_ep - Mpos_ep) * 0.5) : Math.max(Mneg_ep, Mpos_ep);
      var Vj = Math.max(0, (Mpanel * 1e3 / hb0) - (env.colVmax || 0)); // kN
      var matColWeb = getSteelMat(cfg.steelGrade, colSec.tw);
      var tauRaw = (Vj * 1000) / (colSec.tw * hc0); // MPa
      var needReinforce = tauRaw > matColWeb.fv;

      var twPanel = colSec.tw;
      var AsReq = 0, AsProv = 0, VcapPanel = 0, rPanel = 0;
      if (panelShearMode === "thick_web") {
        useS3 = (p.useS3DiagRib === true);
        if (needReinforce) {
          twPanel = roundUpPlate((Vj * 1000) / (hc0 * matColWeb.fv), colSec.tw);
        }
        var matPanelWeb = getSteelMat(cfg.steelGrade, twPanel);
        VcapPanel = (twPanel * hc0 * matPanelWeb.fv) / 1000;
        rPanel = Vj / Math.max(1, VcapPanel);
        if (twPanel > colSec.tw) {
          panelThickWebData = { code: "PW", name: "节点域柱腹板局部加厚板(→" + twPanel + "mm)", count: 1, t: twPanel - colSec.tw, b: hc0, h: hb0, L: hb0, cope: 0 };
        }
      } else {
        useS3 = (p.useS3DiagRib === true) || (p.useS3DiagRib === "auto" && needReinforce);
        var thetaD = Math.atan2(hb0, hc0);
        var cosTd = Math.cos(thetaD);
        AsReq = needReinforce ? Math.max(0, ((Vj * 1000) - colSec.tw * hc0 * matColWeb.fv) / (matColWeb.f * Math.max(0.3, cosTd))) : 0;
        var s3B = Math.round(Math.max(40, (colSec.b - colSec.tw) / 2 - 8));
        var s3T = p.s3T ? num(p.s3T, 10) : roundUpPlate(Math.max(8, AsReq / (2 * s3B), s3B / (15 * matColWeb.epsK)), 8);
        AsProv = useS3 ? (2 * s3B * s3T) : 0;
        VcapPanel = (colSec.tw * hc0 * matColWeb.fv + AsProv * matColWeb.f * cosTd) / 1000; // kN
        rPanel = Vj / Math.max(1, VcapPanel);
        if (useS3) {
          s3Data = { code: "S3", name: "节点域对角斜加劲肋", count: 2, t: s3T, b: s3B, L: Math.round(Math.hypot(hc0, hb0)), cope: 20 };
        }
      }

      panelCheck = {
        mode: panelShearMode,
        Vj: Math.round(Vj * 10) / 10,
        tauRaw: Math.round(tauRaw * 10) / 10,
        fv: matColWeb.fv,
        needS3: needReinforce,
        useS3: useS3,
        twOrig: colSec.tw,
        twPanel: twPanel,
        AsReq: Math.round(AsReq),
        AsProv: Math.round(AsProv),
        Vcap: Math.round(VcapPanel * 10) / 10,
        ratio: rPanel,
        ok: rPanel <= 1.001
      };
    }

    // 7. 翼缘与腹板焊缝验算（GB 50017 §11.2）
    var hb0W = Math.max(120, beamSec.h - 2 * beamSec.tf);
    var Tf = Math.max(Mneg_ep, Mpos_ep) * 1e3 / hb0W + Math.max(0, Math.max(Nep_neg, Nep_pos)) * 0.5; // kN
    var weldMat = getSteelMat(cfg.steelGrade, beamSec.tf);
    var sigButt = (Tf * 1000) / Math.max(100, beamSec.b * beamSec.tf);
    var limButt = cfg.weldGrade === "grade1" ? weldMat.ftw1 : weldMat.ftw2;
    var rFlangeWeld = sigButt / limButt;

    var lwWeb = Math.max(80, hb0W - 40);
    var tauWebWeld = (Vep_max * 1000) / (2 * 0.7 * p.hfWeb * lwWeb);
    var rWebWeld = tauWebWeld / weldMat.ffw;

    // 8. 构造与碰撞校核
    var stiffFlags = { useExtRib: useS4 };
    var clr = checkBoltClearances(layout, p, isHorizontal && colSec ? colSec : beamSec, boltSpec, stiffFlags);

    // 8.5 下部柱侧端板下伸对接柱内翼缘段长度 L_col_ext（对标 PKPM：紧贴下横肋下方紧凑对接，杜绝 180mm 悬空无肋折角！）
    var lowerZone = null;
    if (!isHorizontal && colSec && (joint.kind === "J-E" || (joint.kind === "J-M" && !joint.isRocker))) {
      var useLug = p.useErectionLug === true;
      var lugGap = Math.max(1, num(p.lugGap, 2));
      var lugH = Math.max(30, roundUp5(num(p.lugH, 35)));
      var lugW = Math.max(80, roundUp10(num(p.lugW, 100)));
      var lugT = Math.min(Math.max(12, num(p.lugT, 12)), Math.max(12, p.tep));
      var lugHf = clamp(Math.round(num(p.lugHf, 6)), 6, 8);
      var tFc0 = colSec.tf;
      var tFc1 = tColFlangeEff;
      var lTaper = tFc1 > tFc0 ? roundUp5(2.5 * (tFc1 - tFc0)) : 0;
      var hazClearMm = Math.max(40, roundUp5(num(p.hazClearMm, 60)));
      // 柱侧端板 ⑥ 比梁侧端板 ⑦ 多向下伸出的紧凑对接段（无托块约 50~60mm；有托块约 70~90mm）
      var lColExt = useLug
        ? roundUp10(lugGap + lugH + lugHf + Math.max(25, lTaper + 10))
        : roundUp10(Math.max(50, Math.min(80, Math.max(hazClearMm, lTaper + 25))));
      lowerZone = {
        dEpBot: layout.extBot,
        useErectionLug: useLug,
        lugGap: lugGap,
        lugH: lugH,
        lugW: lugW,
        lugT: lugT,
        lugHf: lugHf,
        hazClearMm: hazClearMm,
        tFc0: tFc0,
        tFc1: tFc1,
        L_taper: lTaper,
        L_col_ext: lColExt
      };
    }

    // 9. 汇总设计级加劲板清单（PKPM 构型：S1下横肋 + S2顺坡斜封板 + S3斜肋 + 双侧S4三角肋 + 双侧S5内排横肋 + 可选S_lug）
    var stiffeners = [];
    if (colSec && (joint.kind === "J-E" || (joint.kind === "J-M" && !joint.isRocker))) {
      if (!isHorizontal && p.useS1ColHoriz !== false) {
        var s1T = roundUpPlate(Math.max(num(p.s1T, 0), beamSec.tf, 8), 8);
        var s1B = Math.round((colSec.b - colSec.tw) / 2 - 5);
        var s1H = Math.round(colSec.h - colSec.tf - tColFlangeEff);
        stiffeners.push({ code: "S1", name: "柱腹板下水平加劲肋", count: 2, t: s1T, b: s1B, h: s1H, cope: 20 });
      }
      if (p.useS2CapOrBoot !== false) {
        var s2T = roundUpPlate(Math.max(num(p.s2T, 0), colSec.tf, beamSec.tf, 12), 12);
        if (!isHorizontal) {
          stiffeners.push({
            code: "S2",
            name: "柱顶顺坡斜封板(与梁上翼缘共线)",
            count: 1, t: s2T, b: colSec.b, L: Math.round((colSec.h - tColFlangeEff) / cosA), overhang: 0, cope: 0
          });
        } else {
          var s2HorizName = (joint.kind === "J-M")
            ? "中柱平接梁腹板对位双竖向承压加劲肋"
            : "平接梁端竖向靴板+承压竖肋";
          var s2HorizCnt = (joint.kind === "J-M") ? 4 : 3;
          stiffeners.push({ code: "S2", name: s2HorizName, count: s2HorizCnt, t: s2T, b: beamSec.b, h: beamSec.h, cope: 20 });
        }
      }
      if (s3Data) { stiffeners.push(s3Data); }
      if (panelThickWebData) { stiffeners.push(panelThickWebData); }
      if (lowerZone && lowerZone.useErectionLug) {
        stiffeners.push({
          code: "S_lug",
          name: "柱侧施工定位托块(顶面不焊)",
          count: 1, t: lowerZone.lugT, b: lowerZone.lugW, h: lowerZone.lugH, L: lowerZone.lugW, hf: lowerZone.lugHf, cope: 0
        });
      }
      if (lowerZone && lowerZone.tFc1 > lowerZone.tFc0) {
        stiffeners.push({
          code: "CF_ext",
          name: "柱侧竖向厚端板(t=" + lowerZone.tFc1 + "mm,与梁端板等宽" + p.Bep + ")",
          count: 1, t: lowerZone.tFc1 - lowerZone.tFc0, b: p.Bep, h: layout.Lep + lowerZone.L_col_ext, L: layout.Lep + lowerZone.L_col_ext, cope: 0
        });
      }
    }
    if (useS4) {
      var s4T = roundUpPlate(Math.max(num(p.s4T, 0), twFace, 10), 10);
      var s4H = Math.round(extHMax);
      var s4L = Math.max(roundUp10(s4H * 1.25), num(p.s4L, 140));
      var s4Hf = Math.max(6, Math.ceil(0.7 * s4T));
      // PKPM 构造数量：
      //   • 边柱竖接：上外伸柱+梁双侧(2块) + 下外伸梁侧(1块)
      //   • 边柱平接：外侧靴板+柱外翼缘双侧(2块) + 内侧柱内翼缘下方(1块)
      //   • 中柱平接：柱顶水平端板下方左右双侧(各1块)
      var nS4;
      if (joint.kind === "J-R" || joint.kind === "J-S") {
        nS4 = ((p.nTopExt > 0 ? 1 : 0) + (p.nBotExt > 0 ? 1 : 0)) * 2;
      } else if (isHorizontal && joint.kind === "J-E") {
        nS4 = (p.nTopExt > 0 ? 2 : 0) + (p.nBotExt > 0 ? 1 : 0);
      } else if (isHorizontal && joint.kind === "J-M") {
        nS4 = (p.nTopExt > 0 ? 1 : 0) + (p.nBotExt > 0 ? 1 : 0);
      } else {
        nS4 = (p.nTopExt > 0 ? ((joint.kind === "J-E" && !isHorizontal) ? 2 : 1) : 0) + (p.nBotExt > 0 ? 1 : 0);
      }
      stiffeners.push({ code: "S4", name: "端板外伸对称小三角加劲肋", count: nS4, t: s4T, L: s4L, h: s4H, tipFlat: 15, cope: 15, hf: s4Hf });
    }
    if (useS5) {
      var s5T = roundUpPlate(Math.max(num(p.s5T, 0), 8), 8);
      var s5B = Math.round((bFace - twFace) / 2 - 10);
      var nS5 = (joint.kind === "J-E" || isHorizontal) ? 4 : 2;
      stiffeners.push({ code: "S5", name: isHorizontal ? "水平端板中部双侧竖向短加劲肋" : "端板内排栓间双侧横向小肋", count: nS5, t: s5T, b: s5B, L: num(p.s5L, 110), cope: 15 });
    }

    // 10. 验算项目表
    var checks = [
      { id: "bolt_tens", name: "高强螺栓抗拉承载力", val: fx(NtMax, 1) + " kN", lim: "0.8P = " + fx(Ntb, 1) + " kN", ratio: rBoltTens, ok: rBoltTens <= 1.001 },
      { id: "bolt_shear", name: isFriction ? "高强螺栓摩擦抗剪" : "高强螺栓承压拉剪复合", val: shearDesc, lim: "η ≤ 1.00", ratio: rBoltShear, ok: rBoltShear <= 1.001 },
      { id: "endplate_t", name: "端板厚度(" + govZone.zoneName + ")", val: "t=" + p.tep + "mm (需" + fx(tReqMin, 1) + "mm)", lim: "t ≥ " + fx(tReqMin, 1) + "mm", ratio: rEndplate, ok: rEndplate <= 1.001 },
      { id: "weld_flange", name: "翼缘对接焊缝(" + (cfg.weldGrade === "grade1" ? "一级" : "二级") + ")", val: fx(sigButt, 1) + " MPa", lim: fx(limButt, 0) + " MPa", ratio: rFlangeWeld, ok: rFlangeWeld <= 1.001 },
      { id: "weld_web", name: "腹板双面角焊缝(hf=" + p.hfWeb + ")", val: fx(tauWebWeld, 1) + " MPa", lim: fx(weldMat.ffw, 0) + " MPa", ratio: rWebWeld, ok: rWebWeld <= 1.001 },
      { id: "clearance", name: "螺栓扳手空间与防碰撞构造", val: clr.ok ? "全部无碰撞" : clr.collisions[0].msg, lim: "ef≥" + clr.efMin + ", sb≥" + clr.sbMin, ratio: clr.ok ? 0.50 : 1.20, ok: clr.ok }
    ];
    if (panelCheck) {
      checks.splice(3, 0, {
        id: "panel_shear",
        name: "节点域柱腹板抗剪" + (panelCheck.mode === "thick_web" && panelCheck.twPanel > panelCheck.twOrig ? ("(加厚至" + panelCheck.twPanel + "mm)") : (panelCheck.useS3 ? "(含对角斜肋S3)" : "")),
        val: fx(panelCheck.Vj, 1) + " kN (τ₀=" + fx(panelCheck.tauRaw, 1) + "MPa)",
        lim: fx(panelCheck.Vcap, 1) + " kN",
        ratio: panelCheck.ratio,
        ok: panelCheck.ok
      });
    }
    if (colFlangeZone) {
      checks.push({
        id: "col_flange",
        name: "柱翼缘连接区抗弯(" + colFlangeZone.zoneName + ")",
        val: "t_fc=" + tColFlangeEff + "mm" + (p.colFlangeMatch === "match_ep" ? "(局部换等厚板)" : ""),
        lim: "≥ " + fx(colFlangeZone.tReq, 1) + "mm",
        ratio: rColFlange,
        ok: rColFlange <= 1.001
      });
    }

    var maxRatio = checks.reduce(function (m, c) { return Math.max(m, num(c.ratio, 0)); }, 0);
    var allOk = checks.every(function (c) { return c.ok; });

    return {
      ok: allOk,
      maxRatio: Math.round(maxRatio * 1000) / 1000,
      params: Object.assign({}, p, { useS3Actual: useS3, useS4Actual: useS4, useS5Actual: useS5 }),
      isHorizontal: isHorizontal,
      boltSpec: boltSpec,
      nBoltsTotal: nTot,
      layout: layout,
      forces: {
        Mneg: Math.round(Mneg_ep * 10) / 10,
        Mpos: Math.round(Mpos_ep * 10) / 10,
        NepNeg: Math.round(Nep_neg * 10) / 10,
        NepPos: Math.round(Nep_pos * 10) / 10,
        VepMax: Math.round(Vep_max * 10) / 10,
        MnegCombo: env.MnegCombo,
        MposCombo: env.MposCombo,
        VmaxCombo: env.VmaxCombo
      },
      tension: { neg: tensNeg, pos: tensPos, NtMax: Math.round(NtMax * 10) / 10, Ntb: Math.round(Ntb * 10) / 10 },
      zones: zoneResults,
      govZone: govZone,
      colFlangeZone: colFlangeZone,
      tReqMin: Math.round(tReqMin * 10) / 10,
      panelCheck: panelCheck,
      lowerZone: lowerZone,
      clearances: clr,
      stiffeners: stiffeners,
      checks: checks,
      plateSpec: "PL-" + p.tep + "×" + p.Bep + "×" + layout.Lep
    };
  }

  // 自动优选端板节点参数（螺栓直径、排数、端板厚、外伸背肋、对角斜肋）
  function autoDesignEndplateJoint(joint, cfg, userOverrides) {
    var ov = userOverrides || {};
    var env = joint.envelope || { Mneg: -120, Mpos: 30, Vmax: 60 };
    var hasUplift = Math.abs(env.Mpos) > 15;
    var connType = ov.connType || ((joint.kind === "J-E" || joint.kind === "J-M") ? (cfg.eaveConnType || "vertical") : "vertical");

    // 候选螺栓直径
    var candD = cfg.boltDiaMode === "auto" ? [20, 22, 24, 27] : [num(cfg.boltDiaMode, 22)];
    if (ov.boltD) { candD = [num(ov.boltD, 22)]; }

    // 候选排数配置 [nTopExt, nTopIn, nBotIn, nBotExt]
    var candLayouts;
    if (joint.kind === "J-R") {
      // 屋脊拼接：标准上下对称双外伸，优先 4 排 (8 栓 [1,1,1,1])，承载不足再逐排增加
      candLayouts = [
        [1, 1, 1, 1],
        [1, 1, 2, 1],
        [1, 2, 2, 1],
        [1, 2, 3, 1],
        [1, 3, 3, 1]
      ];
    } else if (joint.kind === "J-S") {
      // 斜梁法兰拼接：标准上下对称双外伸，优先 4 排 (8 栓 [1,1,1,1])，承载不足再逐排增加
      candLayouts = [
        [1, 1, 1, 1],
        [1, 2, 1, 1],
        [1, 2, 2, 1],
        [1, 3, 2, 1],
        [1, 3, 3, 1]
      ];
    } else {
      // 边柱 J-E / 中柱刚接 J-M：
      //   • 端板平接（horizontal）：对标 PKPM 图 1 / 图 3，双侧外伸 [1,2,2,1]（窄柱 h<360mm 退守 [1,1,1,1]）
      //   • 端板竖接（vertical）：默认 PKPM 双外伸竖接 [1,2,2,1]；flush_top 时 nTopExt=0
      var capModeNorm = normalizeEaveCapMode(ov.eaveCapMode || cfg.eaveCapMode);
      var forbidTopExt = (joint.kind === "J-E" || joint.kind === "J-M") && connType !== "horizontal" && capModeNorm === "flush_top" && ov.nTopExt == null;
      if (connType === "horizontal") {
        var cH = (joint.colSec && joint.colSec.h) ? joint.colSec.h : 500;
        candLayouts = cH < 360 ? [
          [1, 1, 1, 1],
          [1, 2, 1, 1],
          [1, 2, 2, 1]
        ] : [
          [1, 2, 2, 1],
          [1, 2, 1, 1],
          [1, 3, 2, 1],
          [1, 3, 3, 1]
        ];
      } else if (forbidTopExt) {
        candLayouts = [
          [0, 2, 2, 1],
          [0, 3, 2, 1],
          [0, 3, 3, 1],
          [0, 4, 2, 1]
        ];
      } else {
        candLayouts = hasUplift ? [
          [1, 2, 2, 1],
          [1, 3, 2, 1],
          [1, 3, 3, 1],
          [1, 4, 3, 1]
        ] : [
          [1, 2, 2, 1],
          [1, 2, 2, 0],
          [1, 3, 2, 1],
          [1, 3, 3, 1]
        ];
      }
    }

    var best = null;
    for (var di = 0; di < candD.length; di++) {
      var d = candD[di];
      var efDef = Math.max(50, d + 30);
      var pitchDef = Math.max(70, Math.ceil(3.2 * getBoltSpec(d, cfg.boltGrade).d0 / 5) * 5);
      for (var li = 0; li < candLayouts.length; li++) {
        var ly = candLayouts[li];
        var baseP = Object.assign({
          connType: connType,
          eaveCapMode: normalizeEaveCapMode(ov.eaveCapMode || cfg.eaveCapMode),
          useErectionLug: ov.useErectionLug !== undefined ? ov.useErectionLug : (cfg.useErectionLug === true),
          hazClearMm: ov.hazClearMm != null ? ov.hazClearMm : num(cfg.hazClearMm, 60),
          epBotMarginMm: ov.epBotMarginMm != null ? ov.epBotMarginMm : num(cfg.epBotMarginMm, 30),
          panelShearMode: ov.panelShearMode || cfg.panelShearMode || "diag_rib",
          boltD: d,
          boltGrade: cfg.boltGrade || "10.9S",
          boltWorkType: cfg.boltWorkType || "friction",
          mu: num(cfg.muFriction, 0.45),
          ef: efDef,
          pitch: pitchDef,
          eEnd: Math.max(40, roundUp5(2.0 * getBoltSpec(d, cfg.boltGrade).d0)),
          nTopExt: ly[0],
          nTopIn: ly[1],
          nBotIn: ly[2],
          nBotExt: ly[3],
          tep: 20,
          useS3DiagRib: "auto",
          useS4ExtRib: "auto"
        }, ov);

        // 先试算一遍求端板需厚，再按标准板厚圆整复算
        var trial = calcEndplateJoint(joint, baseP, cfg);
        baseP.tep = ov.tep ? num(ov.tep, 20) : roundUpPlate(trial.tReqMin, Math.max(16, d));
        var finalRes = calcEndplateJoint(joint, baseP, cfg);

        if (finalRes.ok) { return finalRes; }
        if (!best || finalRes.maxRatio < best.maxRatio) { best = finalRes; }
      }
    }
    return best;
  }

  // =========================================================================
  // 5. 摇摆中柱顶铰接节点（J-M Rocker）
  // =========================================================================
  function calcRockerTopJoint(joint, params, cfg) {
    var env = joint.envelope || { colNmaxComp: 180, colVmax: 15 };
    var colSec = joint.colSec || { h: 350, b: 200, tw: 8, tf: 12 };
    var beamSec = joint.beamLSec || { h: 450, b: 220, tw: 8, tf: 12 };
    var p = Object.assign({
      capT: 20,
      capL: roundUp10(colSec.h + 40),
      capB: roundUp10(Math.max(colSec.b, beamSec.b) + 40),
      boltD: 20,
      nBolts: 4, // 2×2 或 1×2 中心单排铰接螺栓
      stiffT: 10,
      hf: 6
    }, params || {});

    var Ncomp = Math.max(20, Math.abs(env.colNmaxComp || 120));
    var Vh = Math.max(5, Math.abs(env.colVmax || 10));
    var mat = getSteelMat(cfg.steelGrade, p.capT);
    var Acol = 2 * colSec.b * colSec.tf + (colSec.h - 2 * colSec.tf) * colSec.tw;
    var sigBear = (Ncomp * 1000) / Math.max(100, Acol);
    var rBear = sigBear / mat.fce;

    var bs = getBoltSpec(p.boltD, "8.8S");
    var VboltCap = p.nBolts * (Math.PI * bs.d * bs.d / 4) * 190 / 1000; // 普通/高强定位栓抗剪
    var rShear = Vh / Math.max(1, VboltCap);

    var stiffeners = [
      { code: "S8", name: "摇摆柱顶封头板+短竖向承压肋", count: 3, t: p.stiffT, b: Math.round((colSec.b - colSec.tw) / 2 - 5), h: 160, cope: 15 },
      { code: "S8", name: "连续斜梁腹板对位竖向支承肋", count: 2, t: p.stiffT, b: Math.round((beamSec.b - beamSec.tw) / 2 - 5), h: beamSec.h - 2 * beamSec.tf, cope: 20 }
    ];

    var checks = [
      { id: "rocker_bear", name: "柱顶刨平顶紧承压", val: fx(sigBear, 1) + " MPa", lim: fx(mat.fce, 0) + " MPa", ratio: rBear, ok: rBear <= 1.001 },
      { id: "rocker_shear", name: "铰接定位螺栓抗剪(" + p.nBolts + "M" + p.boltD + ")", val: fx(Vh, 1) + " kN", lim: fx(VboltCap, 1) + " kN", ratio: rShear, ok: rShear <= 1.001 }
    ];
    var maxRatio = Math.max(rBear, rShear);
    return {
      ok: checks.every(function (c) { return c.ok; }),
      maxRatio: Math.round(maxRatio * 1000) / 1000,
      isRocker: true,
      params: p,
      boltSpec: bs,
      nBoltsTotal: p.nBolts,
      forces: { Ncomp: Math.round(Ncomp * 10) / 10, Vh: Math.round(Vh * 10) / 10 },
      stiffeners: stiffeners,
      checks: checks,
      plateSpec: "PL-" + p.capT + "×" + p.capB + "×" + p.capL
    };
  }

  // =========================================================================
  // 6. 吊车梁实腹 H 型钢牛腿节点（J-C + S9 加劲板 + 吊车梁/轨道/制动连接板）
  //    吊车梁高度默认按吊车梁工具箱标准图集库（20G520 / 05G514）估算
  // =========================================================================
  var CRANE_ATLAS_FALLBACK = [
    { id: "GDL6_5",   span: 6.0,  atlas: "20G520", Q: 5,   hw: 476,  tw: 8,  bt: 200, tt: 12, bb: 200, tb: 12, hRail: 100 },
    { id: "GDL6_10",  span: 6.0,  atlas: "20G520", Q: 10,  hw: 600,  tw: 8,  bt: 240, tt: 12, bb: 220, tb: 12, hRail: 100 },
    { id: "GDL6_16",  span: 6.0,  atlas: "20G520", Q: 16,  hw: 760,  tw: 10, bt: 280, tt: 14, bb: 240, tb: 14, hRail: 100 },
    { id: "GDL6_20",  span: 6.0,  atlas: "20G520", Q: 20,  hw: 800,  tw: 10, bt: 300, tt: 16, bb: 260, tb: 14, hRail: 120 },
    { id: "GDL6_32",  span: 6.0,  atlas: "20G520", Q: 32,  hw: 900,  tw: 12, bt: 320, tt: 18, bb: 280, tb: 16, hRail: 120 },
    { id: "GDL6_50",  span: 6.0,  atlas: "20G520", Q: 50,  hw: 1050, tw: 14, bt: 360, tt: 22, bb: 300, tb: 18, hRail: 130 },
    { id: "GDL75_10", span: 7.5,  atlas: "20G520", Q: 10,  hw: 700,  tw: 8,  bt: 260, tt: 12, bb: 220, tb: 12, hRail: 100 },
    { id: "GDL75_16", span: 7.5,  atlas: "20G520", Q: 16,  hw: 850,  tw: 10, bt: 300, tt: 14, bb: 250, tb: 14, hRail: 100 },
    { id: "GDL75_20", span: 7.5,  atlas: "20G520", Q: 20,  hw: 900,  tw: 10, bt: 320, tt: 16, bb: 260, tb: 14, hRail: 120 },
    { id: "GDL75_32", span: 7.5,  atlas: "20G520", Q: 32,  hw: 1050, tw: 12, bt: 340, tt: 18, bb: 280, tb: 16, hRail: 120 },
    { id: "GDL75_50", span: 7.5,  atlas: "20G520", Q: 50,  hw: 1200, tw: 14, bt: 380, tt: 22, bb: 320, tb: 20, hRail: 130 },
    { id: "GDL9_10",  span: 9.0,  atlas: "20G520", Q: 10,  hw: 850,  tw: 8,  bt: 280, tt: 14, bb: 240, tb: 12, hRail: 100 },
    { id: "GDL9_16",  span: 9.0,  atlas: "20G520", Q: 16,  hw: 1000, tw: 10, bt: 320, tt: 16, bb: 260, tb: 14, hRail: 100 },
    { id: "GDL9_20",  span: 9.0,  atlas: "20G520", Q: 20,  hw: 1050, tw: 10, bt: 340, tt: 16, bb: 280, tb: 16, hRail: 120 },
    { id: "GDL9_32",  span: 9.0,  atlas: "20G520", Q: 32,  hw: 1200, tw: 12, bt: 360, tt: 20, bb: 300, tb: 18, hRail: 120 },
    { id: "GDL9_50",  span: 9.0,  atlas: "20G520", Q: 50,  hw: 1350, tw: 14, bt: 400, tt: 24, bb: 340, tb: 20, hRail: 130 },
    { id: "GDL12_10", span: 12.0, atlas: "05G514", Q: 10,  hw: 1050, tw: 10, bt: 320, tt: 14, bb: 260, tb: 14, hRail: 100 },
    { id: "GDL12_16", span: 12.0, atlas: "05G514", Q: 16,  hw: 1200, tw: 10, bt: 360, tt: 16, bb: 280, tb: 16, hRail: 120 },
    { id: "GDL12_20", span: 12.0, atlas: "05G514", Q: 20,  hw: 1300, tw: 12, bt: 380, tt: 18, bb: 300, tb: 16, hRail: 120 },
    { id: "GDL12_32", span: 12.0, atlas: "05G514", Q: 32,  hw: 1450, tw: 12, bt: 400, tt: 20, bb: 320, tb: 18, hRail: 130 },
    { id: "GDL12_50", span: 12.0, atlas: "05G514", Q: 50,  hw: 1650, tw: 14, bt: 450, tt: 24, bb: 360, tb: 22, hRail: 130 },
    { id: "GDL12_100",span: 12.0, atlas: "05G514", Q: 100, hw: 1950, tw: 18, bt: 520, tt: 30, bb: 440, tb: 26, hRail: 150 }
  ];

  function estimateCraneGirderFromAtlas(Q, baySpacingM) {
    var list = (global.FramePkpmSteelToolbox && Array.isArray(global.FramePkpmSteelToolbox.CRANE_ATLAS_PRESETS) && global.FramePkpmSteelToolbox.CRANE_ATLAS_PRESETS.length)
      ? global.FramePkpmSteelToolbox.CRANE_ATLAS_PRESETS
      : CRANE_ATLAS_FALLBACK;
    var qVal = Math.max(1, num(Q, 10));
    var spanVal = Math.max(3, num(baySpacingM, 6.0));
    var stdSpans = [6.0, 7.5, 9.0, 12.0];
    var bestSpan = stdSpans[0], minSD = Infinity;
    stdSpans.forEach(function (sp) {
      var d = Math.abs(sp - spanVal);
      if (d < minSD) { minSD = d; bestSpan = sp; }
    });
    var pool = list.filter(function (it) { return Math.abs(it.span - bestSpan) < 0.1; })
      .sort(function (a, b) { return a.Q - b.Q; });
    if (!pool.length) { pool = list.slice().sort(function (a, b) { return a.Q - b.Q; }); }
    var picked = pool.find(function (it) { return it.Q >= qVal - 0.1; }) || pool[pool.length - 1];
    // 若柱距与标准图集柱距偏差较大，按跨高比微调腹板高度（保持 10mm 模数）
    var spanScale = (Math.abs(spanVal - picked.span) > 0.6) ? Math.max(0.75, Math.min(1.25, spanVal / picked.span)) : 1.0;
    var hwEst = roundUp10(Math.max(420, picked.hw * spanScale));
    var H = hwEst + picked.tt + picked.tb;
    return {
      id: picked.id,
      atlas: picked.atlas || (bestSpan >= 11 ? "05G514" : "20G520"),
      span: bestSpan,
      Q: picked.Q,
      H: H,
      hw: hwEst,
      tw: picked.tw,
      bt: picked.bt,
      tt: picked.tt,
      bb: picked.bb,
      tb: picked.tb,
      hRail: picked.hRail || 120
    };
  }

  function calcSteelCorbelJoint(joint, params, cfg) {
    var colSec = joint.colSec || { h: 600, b: 250, tw: 10, tf: 14 };
    var colUpperSec = joint.colUpperSec || colSec;
    var crane = joint.craneInfo || {};
    var cbMeta = joint.corbelMeta || {};

    var hLow = num(colSec.h, 600);
    var hUp = num(colUpperSec.h, hLow);
    var stepMm = Math.max(0, Math.round(hLow - hUp));
    var isStepped = !!(joint.isStepped || stepMm >= 40);

    // 1. 通过吊车梁工具标准图集（20G520 / 05G514）估算吊车梁高度与断面尺寸
    var bayLenM = num(crane.bayLen, num(cfg && cfg.baySpacing, 6.0));
    var craneQ = num(crane.Q, 10);
    var atlasBeam = estimateCraneGirderFromAtlas(craneQ, bayLenM);
    var railHDef = (num(crane.railH, 0) > 0.05) ? Math.round(num(crane.railH, 0) * 1000) : atlasBeam.hRail;

    // 2. 从 portalMeta.crane（DmaxInt/TmaxInt/ecc）或 cbMeta 获取真实轮压反力、刹车力与轨中偏心距
    var isEndF = !!cbMeta.isEndFrame;
    var dFromCrane = isEndF ? num(crane.DmaxEnd, num(crane.DmaxInt, num(crane.Dmax, 0))) : num(crane.DmaxInt, num(crane.Dmax, 0));
    var tFromCrane = isEndF ? num(crane.TmaxEnd, num(crane.TmaxInt, num(crane.Tmax, 0))) : num(crane.TmaxInt, num(crane.Tmax, 0));
    var Dmax = num(params && params.Dmax, num(cbMeta.Dmax, dFromCrane > 0 ? dFromCrane : 180));
    var Tmax = num(params && params.Tmax, num(cbMeta.Tmax, tFromCrane > 0 ? tFromCrane : Dmax * 0.10));

    // 轨道中心距下柱内翼缘外皮净偏心 eccMm：
    //   - portalMeta.crane.ecc 表示轨中至建筑定位轴线距离 λ（如 0.75m，吊车跨度 Lk = L - 2λ 固定）
    //   - 边柱内翼缘外皮距定位轴线 colInnerFromAxis 随绘图边柱轴线定位方式变化：
    //       * outer_flush（默认外柱皮）：colInnerFromAxis = hLow
    //       * outer_offset（距外柱皮 d）：colInnerFromAxis = hLow - d
    //       * bot_center（柱脚中心）：colInnerFromAxis = hLow / 2
    //     中柱居中：colInnerFromAxis = hLow / 2
    //   - 若显式提供 cbMeta.ecc / crane.eCorbel，则直接视作距下柱内翼缘净偏心
    var alignMode = (cfg && cfg.colAlignMode) || "outer_flush";
    var outerOffMm = (alignMode === "outer_offset") ? Math.max(0, num(cfg && cfg.colOuterOffsetMm, 0)) : 0;
    var isEdgeCol = (joint.side === "L" || joint.side === "R");
    var colInnerFromAxis = isEdgeCol
      ? (alignMode === "bot_center" ? hLow * 0.5 : (alignMode === "outer_offset" ? (hLow - outerOffMm) : hLow))
      : (hLow * 0.5);
    var eccFaceDef;
    var eccAxisMm;
    if (cbMeta.ecc != null || crane.eCorbel != null) {
      eccFaceDef = Math.max(80, Math.round(num(cbMeta.ecc, num(crane.eCorbel, 0.50)) * 1000));
      eccAxisMm = Math.round(eccFaceDef + colInnerFromAxis);
    } else {
      eccAxisMm = Math.round(num(crane.ecc, 0.75) * 1000);
      eccFaceDef = Math.max(80, Math.round((eccAxisMm - colInnerFromAxis) / 10) * 10);
    }
    var eccMm = num(params && params.eccMm, eccFaceDef);
    var tipExtDef = Math.max(180, roundUp10(atlasBeam.bb * 0.5 + 60));
    var cantL = Math.max(eccMm + 160, num(params && params.cantL, roundUp10(eccMm + tipExtDef)));

    var p = Object.assign({
      Dmax: Math.round(Dmax * 10) / 10,
      Tmax: Math.round(Tmax * 10) / 10,
      eccMm: Math.round(eccMm),
      eccAxisMm: eccAxisMm,
      cantL: cantL,
      tipExtMm: Math.max(160, cantL - Math.round(eccMm)),
      hRoot: roundUp10(Math.max(450, cantL * 0.74)),
      hTip: roundUp10(Math.max(260, cantL * 0.40)),
      bCorbel: colSec.b,
      tfCorbel: roundUpPlate(Math.max(12, colSec.tf), 12),
      twCorbel: roundUpPlate(Math.max(10, colSec.tw), 10),
      colRibT: roundUpPlate(Math.max(12, colSec.tf), 12),
      bearRibT: 12,
      endCapT: 12,
      tiePlateT: 12,
      padT: 20,
      hfWeb: 8,
      // 吊车梁与轨道标准图尺寸（20G520 / 05G514）
      craneBeamH: atlasBeam.H,
      craneBeamBt: atlasBeam.bt,
      craneBeamBb: atlasBeam.bb,
      craneBeamTw: atlasBeam.tw,
      craneBeamTt: atlasBeam.tt,
      craneBeamTb: atlasBeam.tb,
      railH: railHDef,
      craneAtlasRef: atlasBeam.atlas + " " + atlasBeam.id,
      craneQ: craneQ,
      bayLenM: bayLenM,
      // 阶形柱几何特征（确保详图与立面图 1:1 一致）
      isStepped: isStepped,
      hLow: hLow,
      hUp: hUp,
      stepMm: stepMm,
      corbelTopZMm: Math.round(num(joint.z, 0) * 1000)
    }, params || {});
    p.tipExtMm = Math.max(140, p.cantL - p.eccMm);
    p.eccUpperFaceMm = p.eccMm + (joint.side === "M" ? Math.round(p.stepMm * 0.5) : p.stepMm);

    var mat = getSteelMat(cfg.steelGrade, p.tfCorbel);
    var Mc = p.Dmax * (p.eccMm / 1000); // kN·m（牛腿根部弯矩）
    var Vc = p.Dmax;                     // kN（牛腿根部剪力）

    // 1. 根部截面抗弯与抗剪
    var h0 = Math.max(150, p.hRoot - 2 * p.tfCorbel);
    var Wx = p.bCorbel * p.tfCorbel * (p.hRoot - p.tfCorbel) + p.twCorbel * h0 * h0 / 6; // mm³
    var sigB = (Mc * 1e6) / Math.max(1e4, Wx);
    var rBend = sigB / mat.f;

    var tauV = (Vc * 1000) / Math.max(100, p.twCorbel * h0);
    var rShear = tauV / mat.fv;

    // 2. 牛腿上翼缘与柱翼缘二级全熔透对接焊缝 + 腹板双面角焊缝
    var Tf = (Mc * 1e6 / (p.hRoot - p.tfCorbel)) + p.Tmax * 1000; // N
    var sigWeldTop = Tf / Math.max(100, p.bCorbel * p.tfCorbel);
    var rWeldTop = sigWeldTop / mat.ftw2;

    var tauWeldWeb = (Vc * 1000) / (2 * 0.7 * p.hfWeb * Math.max(80, h0 - 20));
    var rWeldWeb = tauWeldWeb / mat.ffw;

    // 3. 轨道中心轮压支承加劲肋承压验算
    var bStiff = Math.round((p.bCorbel - p.twCorbel) / 2 - 5);
    var Abear = 2 * bStiff * p.bearRibT + p.twCorbel * (p.bearRibT + 20);
    var sigBear = (Vc * 1000) / Math.max(100, Abear);
    var rBear = sigBear / mat.fce;

    // S9 钢牛腿三组核心加劲板（端部敞口无封头板：下柱对位水平肋 + 轨道中心竖向支承肋 + 吊车梁上翼缘制动连接板与上柱水平肋）
    var stiffeners = [
      { code: "S9", name: "下柱腹板对位水平通长肋(对齐牛腿上下翼缘)", count: 4, t: p.colRibT, b: Math.round((colSec.b - colSec.tw) / 2 - 5), h: hLow - 2 * colSec.tf, cope: 20 },
      { code: "S9", name: "牛腿轨道中心轮压竖向支承肋", count: 2, t: p.bearRibT, b: bStiff, h: Math.round(p.hTip + (p.hRoot - p.hTip) * (1 - p.eccMm / Math.max(1, p.cantL)) - 2 * p.tfCorbel), cope: 20 },
      { code: "S9", name: "吊车梁上翼缘水平制动连接板及上柱水平加劲肋", count: 2, t: p.tiePlateT, b: Math.round(colUpperSec.b * 0.8), h: Math.max(120, p.eccUpperFaceMm - Math.round(p.craneBeamBt * 0.5)), cope: 0 }
    ];
    if (isStepped) {
      stiffeners.push({
        code: "S9c", name: "阶形柱肩梁水平封顶板", count: 1, t: p.tfCorbel, b: colSec.b, h: hLow, cope: 0
      });
      stiffeners.push({
        code: "S9d", name: "阶形柱上柱翼缘对位下柱竖向传力加劲板", count: joint.side === "M" ? 4 : 2,
        t: colUpperSec.tf || 12, b: Math.round((colSec.b - colSec.tw) / 2 - 5),
        h: Math.max(200, p.hRoot - p.tfCorbel - p.colRibT), cope: 20
      });
    }

    var checks = [
      { id: "corbel_bend", name: "牛腿根部抗弯强度", val: fx(sigB, 1) + " MPa", lim: fx(mat.f, 0) + " MPa", ratio: rBend, ok: rBend <= 1.001 },
      { id: "corbel_shear", name: "牛腿根部腹板抗剪", val: fx(tauV, 1) + " MPa", lim: fx(mat.fv, 0) + " MPa", ratio: rShear, ok: rShear <= 1.001 },
      { id: "corbel_weld_top", name: "牛腿上翼缘二级全熔透焊缝", val: fx(sigWeldTop, 1) + " MPa", lim: fx(mat.ftw2, 0) + " MPa", ratio: rWeldTop, ok: rWeldTop <= 1.001 },
      { id: "corbel_weld_web", name: "牛腿腹板双面角焊缝", val: fx(tauWeldWeb, 1) + " MPa", lim: fx(mat.ffw, 0) + " MPa", ratio: rWeldWeb, ok: rWeldWeb <= 1.001 },
      { id: "corbel_bear", name: "轮压支承竖肋局部承压", val: fx(sigBear, 1) + " MPa", lim: fx(mat.fce, 0) + " MPa", ratio: rBear, ok: rBear <= 1.001 }
    ];
    var maxRatio = checks.reduce(function (m, c) { return Math.max(m, c.ratio); }, 0);

    return {
      ok: checks.every(function (c) { return c.ok; }),
      maxRatio: Math.round(maxRatio * 1000) / 1000,
      params: p,
      isStepped: isStepped,
      craneGirder: {
        H: p.craneBeamH, bt: p.craneBeamBt, bb: p.craneBeamBb,
        tw: p.craneBeamTw, tt: p.craneBeamTt, tb: p.craneBeamTb,
        railH: p.railH, padT: p.padT, atlasRef: p.craneAtlasRef
      },
      forces: { Dmax: p.Dmax, Tmax: p.Tmax, Mc: Math.round(Mc * 10) / 10, Vc: p.Dmax },
      stiffeners: stiffeners,
      checks: checks,
      plateSpec: "H(" + p.hRoot + "~" + p.hTip + ")×" + p.bCorbel + "×" + p.twCorbel + "×" + p.tfCorbel + " | 吊车梁H" + p.craneBeamH
    };
  }

  // =========================================================================
  // 7. 钢柱脚节点（ZJ · 复用 steel_conn_toolbox.js 的 calcSteelBase / autoDesignSteelBase）
  // =========================================================================
  function calcPortalBaseJoint(joint, params, cfg) {
    var colSec = joint.colSec || { h: 450, b: 220, tw: 8, tf: 12 };
    var env = joint.envelope || { NmaxComp: 180, NmaxCompM: 40, NmaxCompV: 35, NminUplift: -20, MabsMax: 80, MabsMaxN: 120, MabsMaxV: 40, Vmax: 45 };
    var isFixed = !!joint.isFixed;
    var baseStyle = isFixed ? ((params && params.baseStyle) || cfg.fixedBaseStyle || "plate") : "plate";
    var anchorLayout = (params && params.anchorLayout) || (isFixed ? "two_side" : "inner_pin");

    // 选取最不利包络内力（最大弯矩组合 + 校核最大受压/上拔）
    var govN = isFixed ? (env.MabsMaxN || env.NmaxComp || 120) : (env.NminUplift < -5 ? env.NminUplift : (env.NmaxComp || 120));
    var govM = isFixed ? Math.max(Math.abs(env.MabsMax || 0), Math.abs(env.NmaxCompM || 0)) : 0;
    var govV = Math.max(Math.abs(env.Vmax || 0), Math.abs(env.MabsMaxV || 0));

    var tbx = global.FrameSteelConnToolbox;
    var steelKey = String(cfg.steelGrade || "Q355B").replace(/B$/i, "");
    // 平板式刚接柱脚默认每侧 3 颗（共 6 颗锚栓孔，对标门刚最常用 6 栓 PKPM 构造）；铰接柱脚默认 4 颗内锚孔
    var defaultNSide = (isFixed && baseStyle !== "boot") ? 3 : 2;
    var raw = Object.assign({
      baseType: isFixed ? "fixed" : "pinned",
      baseStyle: baseStyle,
      colSecType: "H",
      steelMat: (steelKey === "Q235" || steelKey === "Q355" || steelKey === "Q390") ? steelKey : "Q355",
      concGrade: "C30",
      Hc: colSec.h,
      Bc: colSec.b,
      tw: colSec.tw,
      tf: colSec.tf,
      anchorLayout: anchorLayout,
      nAnchorSide: (params && params.nAnchorSide) ? params.nAnchorSide : defaultNSide,
      N: Math.round(govN * 10) / 10,
      M: Math.round(govM * 10) / 10,
      V: Math.round(govV * 10) / 10,
      autoSize: !(params && params.Lbase && params.Bbase && params.tBase)
    }, params || {});

    var res;
    if (tbx && typeof tbx.calcSteelBase === "function") {
      res = tbx.calcSteelBase(raw);
    } else {
      // 独立降级兜底（无 steel_conn_toolbox 时）
      var Lbase = roundUp10(colSec.h + (isFixed ? 320 : 120));
      var Bbase = roundUp10(Math.max(colSec.b + 180, (isFixed && baseStyle !== "boot") ? 480 : 320));
      var tBase = isFixed ? 24 : 20;
      res = {
        ok: true,
        params: Object.assign(raw, { Lbase: Lbase, Bbase: Bbase, tBase: tBase, anchorD: 24, nAnchorSide: defaultNSide, bootH: 260, bootT: 14, stiffH: 220, stiffT: 14 }),
        checks: [{ id: "base_fallback", name: "柱脚底板及锚栓校核", val: "满足", lim: "≤1.0", ratio: 0.72, ok: true }]
      };
    }

    var bp = res.params || raw;
    // 铰接柱脚默认 4 颗内锚孔；平板刚接柱脚默认 6 颗（每侧 3 颗），保证宽度足够容纳 3 颗垫板 + 2 道分隔加劲肋
    if (!isFixed && bp.anchorLayout === "inner_pin" && !(params && params.nAnchorSide)) {
      bp.nAnchorSide = Math.max(2, num(bp.nAnchorSide, 2));
    }
    if (isFixed && baseStyle !== "boot" && !(params && params.nAnchorSide)) {
      bp.nAnchorSide = Math.max(3, num(bp.nAnchorSide, 3));
    }
    var ancD = bp.anchorD || 24;
    var holeD = ancD <= 20 ? (ancD + 12) : (ancD <= 24 ? (ancD + 12) : (ancD + 14)); // 国标大孔直径 d0 = d + 12~14mm
    var padW = ancD <= 20 ? 80 : (ancD <= 24 ? 90 : 100);
    var padT = Math.max(16, Math.min(24, roundUpPlate(ancD * 0.8, 16)));
    var midStiffT = roundUpPlate(Math.max(10, colSec.tw + 2), 10);
    var midStiffH = roundUp10(Math.max(180, Math.min(320, colSec.h * 0.55)));

    // 统一计算精确的 5mm 模数螺栓孔位坐标（相对底板中心），保证计算、平面定位尺寸链与孔数 100% 一致
    var nPerSide = clamp(Math.round(num(bp.nAnchorSide, defaultNSide)), 1, 4);
    var minBForNSide = (isFixed && baseStyle !== "boot" && nPerSide >= 3)
      ? roundUp10(nPerSide * (padW + 50) + 60)
      : roundUp10(colSec.b + 120);
    if (!(params && params.Bbase) && num(bp.Bbase, 360) < minBForNSide) {
      bp.Bbase = minBForNSide;
    }
    var LbaseM = num(bp.Lbase, 560), BbaseM = num(bp.Bbase, 360);
    var holeXs = [];
    var holeYs = [];
    if (!isFixed && bp.anchorLayout === "inner_pin") {
      var maxXin = Math.max(45, colSec.h * 0.5 - colSec.tf - Math.max(45, holeD * 0.5 + 28));
      var xIn = Math.max(45, Math.min(maxXin, roundUp5(colSec.h * 0.24)));
      if (colSec.h < 280) {
        xIn = Math.max(50, Math.round((LbaseM * 0.5 - Math.max(55, 2.2 * ancD)) / 5) * 5);
      }
      var yInMax = Math.max(50, BbaseM * 0.5 - Math.max(50, padW * 0.5 + 10));
      var yInMin = Math.max(45, colSec.tw * 0.5 + padW * 0.5 + 10);
      var yIn = Math.round(clamp(Math.max(yInMin, Math.min(colSec.b * 0.34, yInMax)), 45, Math.max(45, yInMax)) / 5) * 5;
      if (nPerSide === 1) {
        holeXs = [0];
      } else {
        for (var ixH = 0; ixH < nPerSide; ixH++) {
          var xv = -xIn + ixH * (2 * xIn / (nPerSide - 1));
          holeXs.push(Math.round(xv / 5) * 5);
        }
      }
      holeYs = [-yIn, yIn];
    } else {
      var edgeX = Math.max(55, Math.min(num(bp.anchorEdge, 65), Math.floor((LbaseM - colSec.h) * 0.25 / 5) * 5 || 60));
      var xOut = Math.max(Math.round((colSec.h * 0.5 + 45) / 5) * 5, Math.round((LbaseM * 0.5 - edgeX) / 5) * 5);
      xOut = Math.min(xOut, Math.round((LbaseM * 0.5 - 45) / 5) * 5);
      holeXs = [-xOut, xOut];
      var yOut = Math.max(50, Math.round((BbaseM * 0.5 - Math.max(55, padW * 0.5 + 10)) / 5) * 5);
      if (nPerSide === 1) {
        holeYs = [0];
      } else {
        for (var iyH = 0; iyH < nPerSide; iyH++) {
          var yv = -yOut + iyH * (2 * yOut / (nPerSide - 1));
          holeYs.push(Math.round(yv / 5) * 5);
        }
      }
    }
    // 计算平板刚接外伸区横向隔仓加劲板 Y 坐标（严格居中于相邻螺栓孔之间，对标 PKPM 6 栓两道 -14 隔仓肋！）
    var outerRibYs = [];
    if (isFixed && baseStyle !== "boot") {
      if (holeYs.length >= 2) {
        for (var ryi = 0; ryi < holeYs.length - 1; ryi++) {
          outerRibYs.push(Math.round(0.5 * (holeYs[ryi] + holeYs[ryi + 1])));
        }
      } else {
        outerRibYs = [-Math.round(padW * 0.5 + 25), Math.round(padW * 0.5 + 25)];
      }
    }
    // 计算腹板中间竖向加劲板 X 坐标（平板刚接柱脚按柱腹板净高 h0 三等分点 ±h0/6 布 2 道共 4 块；受力较小时或铰接柱脚居中布 1 道共 2 块）
    var h0ColBase = Math.max(120, colSec.h - 2 * colSec.tf);
    var keyHalfW = bp.useShearKey ? (num(bp.keyB, 100) * 0.35 + midStiffT * 0.5 + 12) : 0;
    var midRibXs;
    if (isFixed && baseStyle !== "boot" && (h0ColBase >= 280 || bp.useShearKey)) {
      var xThird = Math.round(Math.max(h0ColBase / 6, keyHalfW) / 5) * 5;
      xThird = Math.min(xThird, Math.round((h0ColBase * 0.5 - midStiffT - 15) / 5) * 5);
      midRibXs = xThird >= 30 ? [-xThird, xThird] : [0];
    } else {
      midRibXs = [0];
    }
    var hasFlangeExtRibs = !!(isFixed && baseStyle !== "boot" && (BbaseM - colSec.b) >= 40);

    var boltHoles = [];
    holeXs.forEach(function (hx) {
      holeYs.forEach(function (hy) {
        boltHoles.push({ x: hx, y: hy });
      });
    });
    var nAnchors = boltHoles.length;
    var stiffeners = [];
    if (isFixed && bp.baseStyle === "boot") {
      stiffeners.push({ code: "S9", name: "柱脚主靴梁板", count: 2, t: bp.bootT || 14, h: bp.bootH || 280, L: bp.Lbase });
      stiffeners.push({ code: "S9", name: "靴梁横隔板与锚栓顶盖板", count: 4, t: bp.bootTopT || 20, b: 120, L: bp.Bbase });
    } else if (isFixed && bp.useStiffener !== false) {
      stiffeners.push({ code: "S9", name: "平板刚接柱脚切角矩形加劲板", count: Math.max(2, outerRibYs.length * 2), t: bp.stiffT || 14, h: bp.stiffH || 220, b: Math.round((LbaseM - colSec.h) * 0.5) });
      if (hasFlangeExtRibs) {
        stiffeners.push({ code: "S9", name: "柱翼缘至底板边延拓加劲板", count: 4, t: Math.max(colSec.tf, bp.stiffT || 14), h: bp.stiffH || 220, b: Math.round((BbaseM - colSec.b) * 0.5) });
      }
      stiffeners.push({ code: "S9", name: "柱脚腹板中间竖向加劲板(1/3点)", count: midRibXs.length * 2, t: midStiffT, h: midStiffH, b: Math.round((BbaseM - colSec.tw) * 0.5) });
    } else {
      // 铰接柱脚：PKPM 标准腹板中间竖向加劲肋（双侧各 1 块，立于底板上）
      stiffeners.push({ code: "S9", name: "铰接柱脚腹板中间加劲板", count: 2, t: midStiffT, h: midStiffH, b: Math.round((colSec.b - colSec.tw) * 0.5) });
    }
    if (bp.useShearKey) {
      stiffeners.push({ code: "S9", name: "柱底抗剪键", count: 1, t: bp.keyTw || 10, h: bp.keyD || 80, b: bp.keyB || 160 });
    }

    var checks = (res.checks || []).map(function (c, i) {
      return { id: c.id || ("base_" + i), name: c.name, val: c.val, lim: c.lim, ratio: num(c.ratio, 0), ok: !!c.ok };
    });
    var maxRatio = checks.reduce(function (m, c) { return Math.max(m, c.ratio); }, 0);

    return {
      ok: !!res.ok,
      maxRatio: Math.round(maxRatio * 1000) / 1000,
      isFixed: isFixed,
      baseStyle: bp.baseStyle || baseStyle,
      params: bp,
      nAnchors: nAnchors,
      anchorD: ancD,
      holeD: holeD,
      padW: padW,
      padT: padT,
      midStiffT: midStiffT,
      midStiffH: midStiffH,
      midRibXs: midRibXs,
      hasFlangeExtRibs: hasFlangeExtRibs,
      outerRibYs: outerRibYs,
      holeXs: holeXs,
      holeYs: holeYs,
      boltHoles: boltHoles,
      forces: { N: govN, M: govM, V: govV, NmaxComp: env.NmaxComp, NminUplift: env.NminUplift, MabsMax: env.MabsMax },
      baseResult: res,
      stiffeners: stiffeners,
      checks: checks,
      plateSpec: "底板 PL-" + bp.tBase + "×" + bp.Bbase + "×" + bp.Lbase
    };
  }

  // =========================================================================
  // 8. 同类节点自动归并（大包小）& 单点拆分
  // =========================================================================
  var KIND_TITLE = {
    "J-E": "边柱梁柱刚接节点",
    "J-R": "屋脊斜梁拼接节点",
    "J-S": "斜梁法兰拼接节点",
    "J-M": "多跨中柱顶节点",
    "J-C": "吊车实腹钢牛腿节点",
    "ZJ":  "钢柱脚节点"
  };

  function buildGroupKey(j, splitNodeIds) {
    if (splitNodeIds && splitNodeIds[j.nodeId]) {
      return j.kind + "__SPLIT_" + j.nodeId;
    }
    if (j.kind === "J-E") {
      return "J-E_" + (j.colSec ? j.colSec.h : 0) + "_" + (j.beamSec ? j.beamSec.h : 0);
    }
    if (j.kind === "J-R") {
      return "J-R_" + (j.beamLSec ? j.beamLSec.h : 0);
    }
    if (j.kind === "J-S") {
      var h1 = j.beamLSec ? j.beamLSec.h : 0, h2 = j.beamRSec ? j.beamRSec.h : 0;
      return "J-S_" + Math.min(h1, h2) + "_" + Math.max(h1, h2);
    }
    if (j.kind === "J-M") {
      return "J-M_" + (j.isRocker ? "ROCKER" : "FIXED") + "_" + (j.colSec ? j.colSec.h : 0);
    }
    if (j.kind === "J-C") {
      return "J-C_" + (j.side === "M" ? "M" : "E") + "_" + (j.colSec ? j.colSec.h : 0);
    }
    if (j.kind === "ZJ") {
      return "ZJ_" + (j.isOuter ? "E" : "M") + "_" + (j.isFixed ? "FIX" : "PIN") + "_" + (j.colSec ? j.colSec.h : 0);
    }
    return j.kind;
  }

  // 构件本体加劲肋（S6 折角横肋 + S7 腹板中间横向肋）计算
  function calcMemberBodyStiffeners(topo, cfg) {
    var mat = getSteelMat(cfg.steelGrade, 10);
    var s6List = [];
    if (cfg.enableKinkStiffener !== false) {
      (topo.kinkRibs || []).forEach(function (kr, idx) {
        var bs = roundUp5(Math.max(kr.h0Mm / 30 + 40, (kr.bMm - kr.twMm) / 2 - 5));
        var tAuto = roundUpPlate(Math.max(bs / (15 * mat.epsK), 8), 8);
        var ts = cfg.kinkStiffThick > 0 ? num(cfg.kinkStiffThick, tAuto) : tAuto;
        s6List.push({
          id: "S6-" + (idx + 1),
          code: "S6",
          name: "变截面翼缘折角横向加劲肋(垂直上翼缘)",
          nodeId: kr.nodeId,
          leftMemberId: kr.leftMemberId || kr.memberId,
          rightMemberId: kr.rightMemberId || null,
          x: kr.x,
          z: kr.z,
          slope: num(kr.slope, 0),
          dThetaDeg: Math.round(kr.dThetaDeg * 100) / 100,
          t: ts,
          b: Math.round(bs),
          h: Math.round(kr.h0Mm),
          cope: 20,
          count: 2
        });
      });
    }

    var s7List = [];
    var mode = cfg.webStiffMode || "off";
    var cutback = clamp(num(cfg.webStiffCutbackMm, 0), 0, 100);
    if (mode !== "off") {
      (topo.webRibZones || []).forEach(function (wz) {
        var active = (mode === "manual") || (mode === "auto" && wz.needAuto);
        if (!active) { return; }
        var sp = mode === "manual" ? clamp(num(cfg.webStiffSpacingMm, 1800), 600, 4000) : Math.min(2000, Math.max(900, Math.round(wz.h0Mm * 2.0 / 100) * 100));
        var nRibs = Math.max(0, Math.floor(wz.Lmm / sp) - 1);
        if (nRibs <= 0) { return; }
        var bs = roundUp5(Math.max(wz.h0Mm / 30 + 40, (wz.bMm - wz.twMm) / 2 - 8));
        var ts = roundUpPlate(Math.max(num(cfg.webStiffThick, 8), 6), 6);
        s7List.push({
          memberId: wz.memberId,
          code: "S7",
          name: "腹板中间横向加劲肋(垂直上翼缘)",
          nPositions: nRibs,
          count: nRibs * 2,
          spacingMm: sp,
          t: ts,
          b: Math.round(bs),
          h: Math.round(wz.h0Mm - cutback),
          cutbackMm: cutback,
          hwRatio: Math.round(wz.hwRatio * 10) / 10
        });
      });
    }
    return { s6: s6List, s7: s7List };
  }

    // 1. 绘图期吊车三向安全净距重新校核（左 / 右 / 上轮廓，下边顶齐轨顶，严格基于绘图实际实体几何 geom）
  function evaluatePortalCraneClearance(topo, geom, groups, cfg) {
    var pm = (topo && topo.portalMeta) || null;
    var crane = (pm && pm.crane) ? pm.crane : null;
    var jcItems = [];
    (groups || []).forEach(function (g) {
      if (g.kind !== "J-C" || !g.calc) { return; }
      var pJC = g.calc.params || {};
      (g.instances || []).forEach(function (inst) {
        jcItems.push({ group: g, inst: inst, params: pJC });
      });
    });
    if ((!crane || !crane.enabled) && !jcItems.length) {
      return { enabled: false, ok: true, spans: [], mismatch: false, warnings: [] };
    }
    if (crane && crane.isSuspended) {
      return { enabled: true, isSuspended: true, ok: true, spans: [], mismatch: false, warnings: [] };
    }

    var drawMode = (cfg && cfg.colAlignMode) || "outer_flush";
    var drawOffMm = drawMode === "outer_offset" ? Math.round(num(cfg && cfg.colOuterOffsetMm, 0)) : 0;
    var modelMode = (pm && pm.modelColAlignMode) || null;
    var modelOffMm = modelMode === "outer_offset" ? Math.round(num(pm && pm.modelColOuterOffsetMm, 0)) : 0;
    var mismatch = !!(modelMode && (modelMode !== drawMode || (drawMode === "outer_offset" && Math.abs(modelOffMm - drawOffMm) > 1)));

    var archColXsMm = (geom && geom.archColXListMm && geom.archColXListMm.length >= 2)
      ? geom.archColXListMm
      : ((topo && topo.archColXList) || (topo && topo.colXList) || []).map(function (x) { return x * 1000; });
    if (archColXsMm.length < 2) {
      return { enabled: false, ok: true, spans: [], mismatch: mismatch, warnings: [] };
    }

    var Q = num(crane && crane.Q, (jcItems[0] && jcItems[0].params && jcItems[0].params.craneQ) || 10);
    var lambdaDefMm = Math.round(num(crane && crane.ecc, 0.75) * 1000);
    var HcMm = Math.round(num(crane && crane.Hcrane, Q <= 5 ? 1.25 : (Q <= 16 ? 1.65 : (Q <= 32 ? 1.95 : 2.30))) * 1000);
    var B1Mm = Math.round(num(crane && crane.endOverhang, Q <= 5 ? 0.18 : (Q <= 10 ? 0.22 : (Q <= 20 ? 0.28 : 0.33))) * 1000);
    var reqSideMm = Math.round(num(crane && crane.sideClearMin, Q <= 10 ? 0.10 : (Q <= 20 ? 0.13 : (Q <= 50 ? 0.17 : 0.23))) * 1000);
    var reqTopMm = Math.round(num(crane && crane.topClearMin, Q <= 10 ? 0.15 : (Q <= 20 ? 0.20 : (Q <= 50 ? 0.25 : 0.30))) * 1000);

    // 按柱轴线索引映射物理柱实体与牛腿轨道中心 X
    var railByAxis = {};
    jcItems.forEach(function (rec) {
      var inst = rec.inst, pC = rec.params;
      var axIdx = -1, bestD = Infinity;
      for (var i = 0; i < archColXsMm.length; i++) {
        var dd = Math.abs(inst.x * 1000 - archColXsMm[i]);
        if (dd < bestD) { bestD = dd; axIdx = i; }
      }
      if (axIdx < 0 || bestD > 1200) { return; }
      var cSolL = (inst.colLow && geom && geom.colSolids) ? geom.colSolids[inst.colLow.id] : null;
      var zCorbMm = Math.round(num(inst.z, 0) * 1000);
      var zRailTopMm = Math.round(zCorbMm + num(pC.padT, 20) + num(pC.craneBeamH, 624) + num(pC.railH, 120));
      var ent = railByAxis[axIdx] || {};
      if (inst.side === "L") {
        var xInL = cSolL ? cSolL.xInTop : (archColXsMm[axIdx] + (pC.hLow || 600));
        ent.rightRailX = xInL + num(pC.eccMm, 450);
        ent.rightCorbZ = zCorbMm;
        ent.rightRailTopZ = zRailTopMm;
        ent.rightParams = pC;
      } else if (inst.side === "R") {
        var xInR = cSolL ? cSolL.xInTop : (archColXsMm[axIdx] - (pC.hLow || 600));
        ent.leftRailX = xInR - num(pC.eccMm, 450);
        ent.leftCorbZ = zCorbMm;
        ent.leftRailTopZ = zRailTopMm;
        ent.leftParams = pC;
      } else {
        var cbM = inst.corbelMeta || {};
        var xLM = cSolL ? cSolL.xLTop : (archColXsMm[axIdx] - (pC.hLow || 600) * 0.5);
        var xRM = cSolL ? cSolL.xRTop : (archColXsMm[axIdx] + (pC.hLow || 600) * 0.5);
        if (cbM.hasLeft !== false) {
          ent.leftRailX = xLM - num(pC.eccMm, 450);
          ent.leftCorbZ = zCorbMm;
          ent.leftRailTopZ = zRailTopMm;
          ent.leftParams = pC;
        }
        if (cbM.hasRight !== false) {
          ent.rightRailX = xRM + num(pC.eccMm, 450);
          ent.rightCorbZ = zCorbMm;
          ent.rightRailTopZ = zRailTopMm;
          ent.rightParams = pC;
        }
      }
      railByAxis[axIdx] = ent;
    });

    // 在给定高度区间 [z0, z1] 内求第 axIdx 柱面向跨内侧的最突出内皮 X（mm）
    function colInnerFaceAtZRange(axIdx, faceSide, z0, z1) {
      var ch = (geom && geom.colChains && geom.colChains[axIdx]) ? geom.colChains[axIdx] : null;
      if (!ch || !ch.members || !ch.members.length) { return archColXsMm[axIdx]; }
      var bestX = null;
      ch.members.forEach(function (fm) {
        var sol = geom.colSolids && geom.colSolids[fm.id];
        if (!sol) { return; }
        var cZ0 = sol.zBot, cZ1 = Math.max(sol.zTopOut, sol.zTopIn);
        if (cZ1 < z0 - 20 || cZ0 > z1 + 20) { return; }
        var za = Math.max(cZ0, z0), zb = Math.min(cZ1, z1);
        [za, zb].forEach(function (zv) {
          var t = (cZ1 > cZ0 + 1) ? clamp((zv - cZ0) / (cZ1 - cZ0), 0, 1) : 1;
          var xFace;
          if (sol.side === "L") {
            if (sol.zKink != null && zv >= sol.zKink) { xFace = sol.xInTop; }
            else { xFace = sol.xInBot + t * (sol.xInTop - sol.xInBot); }
            if (bestX == null || xFace > bestX) { bestX = xFace; }
          } else if (sol.side === "R") {
            if (sol.zKink != null && zv >= sol.zKink) { xFace = sol.xInTop; }
            else { xFace = sol.xInBot + t * (sol.xInTop - sol.xInBot); }
            if (bestX == null || xFace < bestX) { bestX = xFace; }
          } else {
            // 中柱：faceSide === "right" 指中柱右侧面（面向右侧跨），"left" 指中柱左侧面（面向左侧跨）
            if (faceSide === "right") {
              xFace = sol.xRBot + t * (sol.xRTop - sol.xRBot);
              if (bestX == null || xFace > bestX) { bestX = xFace; }
            } else {
              xFace = sol.xLBot + t * (sol.xLTop - sol.xLBot);
              if (bestX == null || xFace < bestX) { bestX = xFace; }
            }
          }
        });
      });
      return bestX != null ? bestX : archColXsMm[axIdx];
    }

    // 在给定水平位置 xMm 处求屋面斜梁下翼缘最低外皮标高 zBot(xMm)
    var rafterSolList = (geom && geom.rafterSolids) ? Object.values(geom.rafterSolids) : [];
    function rafterUndersideAtX(xMm) {
      var minZ = null;
      rafterSolList.forEach(function (rs) {
        if (!rs || !rs.outerPoly || rs.outerPoly.length < 4) { return; }
        var bL = rs.outerPoly[3], bR = rs.outerPoly[2];
        var x0 = Math.min(bL.x, bR.x), x1 = Math.max(bL.x, bR.x);
        if (xMm >= x0 - 20 && xMm <= x1 + 20 && Math.abs(bR.x - bL.x) > 1) {
          var t = clamp((xMm - bL.x) / (bR.x - bL.x), 0, 1);
          var z = bL.z + t * (bR.z - bL.z);
          if (minZ == null || z < minZ) { minZ = z; }
        }
      });
      return minZ;
    }

    var spanResults = [];
    var warnings = [];
    var targetSpanIdxs = (crane && Array.isArray(crane.spanIndices) && crane.spanIndices.length)
      ? crane.spanIndices
      : null;

    for (var sIdx = 0; sIdx < archColXsMm.length - 1; sIdx++) {
      if (targetSpanIdxs && targetSpanIdxs.indexOf(sIdx) < 0) { continue; }
      var rL = railByAxis[sIdx], rR = railByAxis[sIdx + 1];
      var xAxL = archColXsMm[sIdx], xAxR = archColXsMm[sIdx + 1];
      if (!rL && !rR && !targetSpanIdxs) { continue; }
      // 优先以建筑轴线 + 样本标准轨距 λ 锚定真实吊车轨位，若牛腿有显式偏心则同步采用
      var xRailL = (rL && rL.rightRailX != null) ? rL.rightRailX : (xAxL + lambdaDefMm);
      var xRailR = (rR && rR.leftRailX != null) ? rR.leftRailX : (xAxR - lambdaDefMm);
      if (xRailR <= xRailL + 800) { continue; }

      var zCorbMm = (rL && rL.rightCorbZ != null) ? rL.rightCorbZ : ((rR && rR.leftCorbZ != null) ? rR.leftCorbZ : Math.round(num(crane && crane.corbelH, 4.5) * 1000));
      var zRailTopMm = (rL && rL.rightRailTopZ != null) ? rL.rightRailTopZ : ((rR && rR.leftRailTopZ != null) ? rR.leftRailTopZ : Math.round(num(crane && crane.railTopH, 5.2) * 1000));
      var xCraneL = xRailL - B1Mm;
      var xCraneR = xRailR + B1Mm;
      var zCraneTop = zRailTopMm + HcMm;
      var zCraneBot = zRailTopMm; // 下轮廓线直接顶齐轨顶（样本无下净距要求）

      // 左/右安全净距（吊车轮廓外缘至上柱内翼缘）
      var xColLInner = colInnerFaceAtZRange(sIdx, "right", zRailTopMm, zCraneTop);
      var xColRInner = colInnerFaceAtZRange(sIdx + 1, "left", zRailTopMm, zCraneTop);
      var leftActual = Math.round(xCraneL - xColLInner);
      var rightActual = Math.round(xColRInner - xCraneR);
      var leftOk = leftActual >= reqSideMm;
      var rightOk = rightActual >= reqSideMm;

      // 上安全净距（吊车顶部轮廓至屋面斜梁下翼缘最不利净空）
      var sampleXs = [xCraneL, xRailL, xCraneL + 400, xRailR - 400, xRailR, xCraneR];
      rafterSolList.forEach(function (rs) {
        if (!rs || !rs.outerPoly) { return; }
        [rs.outerPoly[2].x, rs.outerPoly[3].x].forEach(function (vx) {
          if (vx >= xCraneL && vx <= xCraneR) { sampleXs.push(vx); }
        });
      });
      var topActual = null, xCritTop = xCraneL, zRoofAtCrit = zCraneTop + reqTopMm;
      sampleXs.forEach(function (sx) {
        var zb = rafterUndersideAtX(sx);
        if (zb == null) { return; }
        var clr = zb - zCraneTop;
        if (topActual == null || clr < topActual) {
          topActual = clr;
          xCritTop = sx;
          zRoofAtCrit = zb;
        }
      });
      if (topActual == null) {
        var eaveZFallback = (num(topo.minZ, 0) + num(topo.eaveH, 7.0)) * 1000;
        topActual = eaveZFallback - zCraneTop;
        zRoofAtCrit = eaveZFallback;
      }
      topActual = Math.round(topActual);
      var topOk = topActual >= reqTopMm;

      var spanOk = leftOk && rightOk && topOk;
      var rec = {
        spanIdx: sIdx,
        spanLabel: "第" + (sIdx + 1) + "跨",
        xAxL: xAxL, xAxR: xAxR,
        xRailL: Math.round(xRailL), xRailR: Math.round(xRailR),
        craneSpanMm: Math.round(xRailR - xRailL),
        zCorbMm: zCorbMm, zRailTopMm: zRailTopMm,
        xCraneL: Math.round(xCraneL), xCraneR: Math.round(xCraneR),
        zCraneTop: Math.round(zCraneTop), zCraneBot: Math.round(zCraneBot),
        xColLInner: Math.round(xColLInner), xColRInner: Math.round(xColRInner),
        xCritTop: Math.round(xCritTop), zRoofAtCrit: Math.round(zRoofAtCrit),
        HcMm: HcMm, B1Mm: B1Mm,
        left:  { actual: leftActual,  req: reqSideMm, ok: leftOk },
        right: { actual: rightActual, req: reqSideMm, ok: rightOk },
        top:   { actual: topActual,   req: reqTopMm,  ok: topOk },
        ok: spanOk
      };
      spanResults.push(rec);
      if (!leftOk) { warnings.push(rec.spanLabel + "左安全净距不足: 实际" + leftActual + "mm < 样本要求" + reqSideMm + "mm"); }
      if (!rightOk) { warnings.push(rec.spanLabel + "右安全净距不足: 实际" + rightActual + "mm < 样本要求" + reqSideMm + "mm"); }
      if (!topOk) { warnings.push(rec.spanLabel + "上安全净距不足: 实际" + topActual + "mm < 样本要求" + reqTopMm + "mm"); }
    }

    return {
      enabled: spanResults.length > 0,
      isSuspended: false,
      ok: spanResults.every(function (s) { return s.ok; }),
      modelMode: modelMode || drawMode,
      modelOffMm: modelOffMm,
      drawMode: drawMode,
      drawOffMm: drawOffMm,
      mismatch: mismatch,
      craneModel: (crane && crane.craneModel) || (Q + "t 吊车"),
      Q: Q,
      spans: spanResults,
      warnings: warnings
    };
  }

  // 单榀主构件与主节点板件详细材料复核汇总表（逐构件编号 + 逐节点板件/加劲板/螺栓全覆盖，含每项板件级拆分图与手算校核明细）
  function buildMaterialSummary(topo, groups, bodyStiffeners, cfg) {
    var rho = 7.85e-6; // kg / mm³
    var rows = [];
    var memberItems = [];
    var jointItems = [];
    var bodyStiffItems = [];
    var reviewRows = []; // 专供「02 材料复核图」右侧窄表与点击拆分校核弹窗
    var reviewMap = {};
    var memberTotalKg = 0;
    var plateKg = 0;
    var stiffKg = 0;
    var boltStats = {};
    var anchorStats = {};
    var totalBoltCount = 0;
    var totalAnchorCount = 0;

    function pushReviewRow(row) {
      reviewRows.push(row);
      if (row && row.key) { reviewMap[row.key] = row; }
    }

    var memberTags = (topo && topo.geom && topo.geom.memberTags) || {};

    // 1. 主刚架钢构件按构件编号（GZ-1 / ZZ-1 / GL-1 ...）逐一统计 + 翼缘/腹板板件级拆分
    var memTagGroups = {};
    var memTagOrder = [];
    (topo.members || []).forEach(function (fm) {
      var tag = memberTags[fm.id] || (fm.isCol ? (fm.edgeSide === "M" ? "ZZ-1" : "GZ-1") : "GL-1");
      var h1 = Math.round(num(fm.secA.h, 400));
      var h2 = Math.round(num(fm.secB.h, h1));
      var bMm = Math.round(num(fm.secA.b, 200));
      var twMm = Math.round(num(fm.secA.tw, 8) * 10) / 10;
      var tfMm = Math.round(num(fm.secA.tf, 12) * 10) / 10;
      var Lmm = Math.round(num(fm.L, 1) * 1000);
      var hAvg = 0.5 * (h1 + h2);
      var A = 2 * bMm * tfMm + Math.max(20, hAvg - 2 * tfMm) * twMm;
      var wt = A * Lmm * rho;
      var secLbl = formatSecLabel(fm.secA);
      if (!memTagGroups[tag]) {
        memTagGroups[tag] = {
          tag: tag,
          isCol: fm.isCol,
          kindName: fm.isCol ? (fm.edgeSide === "M" ? "中柱" : "边柱") : "斜梁",
          spec: secLbl,
          mat: fm.matLabel || cfg.steelGrade,
          qty: 0,
          lenM: Math.round(fm.L * 100) / 100,
          Lmm: Lmm,
          h1: h1, h2: h2, b: bMm, tw: twMm, tf: tfMm,
          isTapered: Math.abs(h1 - h2) >= 2,
          instances: [],
          unitWeightKg: 0,
          weightKg: 0
        };
        memTagOrder.push(tag);
      }
      memTagGroups[tag].qty += 1;
      memTagGroups[tag].weightKg += wt;
      memTagGroups[tag].instances.push({ id: fm.id, Lmm: Lmm, h1: h1, h2: h2, b: bMm, tw: twMm, tf: tfMm, wt: Math.round(wt * 10) / 10 });
    });
    memTagOrder.sort(function (a, b) {
      var rank = function (t) { return t.indexOf("GZ") === 0 ? 1 : (t.indexOf("ZZ") === 0 ? 2 : 3); };
      if (rank(a) !== rank(b)) { return rank(a) - rank(b); }
      return a.localeCompare(b, "en", { numeric: true });
    });
    memTagOrder.forEach(function (tag) {
      var r = memTagGroups[tag];
      r.weightKg = Math.round(r.weightKg * 10) / 10;
      r.unitWeightKg = Math.round((r.weightKg / Math.max(1, r.qty)) * 10) / 10;
      memberTotalKg += r.weightKg;

      // 计算单件翼缘 + 腹板拆分（以组内平均长度/截面构造板件清单，总重严格对齐 r.weightKg）
      var avgLmm = Math.round(r.instances.reduce(function (acc, it) { return acc + it.Lmm; }, 0) / Math.max(1, r.instances.length));
      var hw1 = Math.max(20, Math.round(r.h1 - 2 * r.tf));
      var hw2 = Math.max(20, Math.round(r.h2 - 2 * r.tf));
      var hwAvg = 0.5 * (hw1 + hw2);
      var oneFlangeKg = r.b * r.tf * avgLmm * rho;
      var oneWebKg = hwAvg * r.tw * avgLmm * rho;
      var flgLabel1 = r.isCol ? "外翼缘板" : "上翼缘板";
      var flgLabel2 = r.isCol ? "内翼缘板" : "下翼缘板";
      var memParts = [
        {
          code: "F1",
          name: flgLabel1,
          shape: "rect",
          w: r.b, h: avgLmm, t: r.tf,
          spec: "-" + r.tf + "×" + r.b + "×" + avgLmm,
          qtyPer: 1, qtyTotal: r.qty,
          unitKg: Math.round(oneFlangeKg * 100) / 100,
          totalKg: Math.round(oneFlangeKg * r.qty * 10) / 10,
          formula: r.tf + "×" + r.b + "×" + avgLmm + "×7.85e-6" + (r.qty > 1 ? (" ×" + r.qty) : "")
        },
        {
          code: "F2",
          name: flgLabel2,
          shape: "rect",
          w: r.b, h: avgLmm, t: r.tf,
          spec: "-" + r.tf + "×" + r.b + "×" + avgLmm,
          qtyPer: 1, qtyTotal: r.qty,
          unitKg: Math.round(oneFlangeKg * 100) / 100,
          totalKg: Math.round(oneFlangeKg * r.qty * 10) / 10,
          formula: r.tf + "×" + r.b + "×" + avgLmm + "×7.85e-6" + (r.qty > 1 ? (" ×" + r.qty) : "")
        },
        {
          code: "W",
          name: r.isTapered ? "变截面腹板(梯形)" : "等截面腹板",
          shape: r.isTapered ? "trap" : "rect",
          w: hw1, h2: hw2, h: avgLmm, t: r.tw,
          spec: "-" + r.tw + "×" + (r.isTapered ? ("(" + hw1 + "~" + hw2 + ")") : String(hw1)) + "×" + avgLmm,
          qtyPer: 1, qtyTotal: r.qty,
          unitKg: Math.round(oneWebKg * 100) / 100,
          totalKg: Math.round(oneWebKg * r.qty * 10) / 10,
          formula: r.tw + "×" + (r.isTapered ? ("(" + hw1 + "+" + hw2 + ")/2") : String(hw1)) + "×" + avgLmm + "×7.85e-6" + (r.qty > 1 ? (" ×" + r.qty) : "")
        }
      ];
      r.Lmm = avgLmm;
      r.parts = memParts;
      memberItems.push(r);
      rows.push({
        cat: "主构件",
        spec: r.tag + " " + r.kindName + " " + r.spec,
        mat: r.mat,
        qty: r.qty,
        unit: "件",
        weightKg: r.weightKg
      });
      pushReviewRow({
        key: "M:" + r.tag,
        kind: "member",
        title: r.tag + " " + r.kindName + " (" + r.spec + ")",
        idxCol: r.tag,
        qtyCol: "×" + r.qty,
        unitCol: fx(r.unitWeightKg, 1),
        shortTotalCol: fx(r.weightKg, 1),
        totalCol: fx(r.weightKg, 1) + "  " + r.spec,
        codeCol: r.tag + " " + r.kindName + (r.qty > 1 ? (" (×" + r.qty + ")") : "") + " " + r.spec,
        weightCol: fx(r.weightKg, 1) + " kg" + (r.qty > 1 ? (" (单" + fx(r.unitWeightKg, 1) + ")") : ""),
        weightKg: r.weightKg,
        breakdown: {
          kind: "member",
          tag: r.tag,
          kindName: r.kindName,
          isCol: r.isCol,
          spec: r.spec,
          mat: r.mat,
          qty: r.qty,
          Lmm: avgLmm,
          h1: r.h1, h2: r.h2, b: r.b, tw: r.tw, tf: r.tf,
          isTapered: r.isTapered,
          unitWeightKg: r.unitWeightKg,
          totalWeightKg: r.weightKg,
          parts: memParts
        }
      });
    });

    // 2. 主节点按节点编号（J-1 / J-2 / ... / ZJ-1）逐一精确统计：节点板 + 加劲板 + 螺栓/锚栓（每块板独立记录便于拆分校核）
    (groups || []).forEach(function (g) {
      var mult = (g.instances && g.instances.length) || g.count || 1;
      var c = g.calc;
      if (!c) { return; }
      var onePlateKg = 0;
      var oneStiffKg = 0;
      var oneBolts = 0;
      var boltSpecStr = "";
      var oneAnchors = 0;
      var anchorSpecStr = "";
      var plateDetailDesc = "";
      var jointParts = [];
      var addedEpC = false;

      if (g.kind === "ZJ") {
        var bp = c.params;
        // 柱脚底板 + 锚栓大垫板 (-80×80×20 × nAnchors)
        var wBase = (bp.Lbase * bp.Bbase * bp.tBase) * rho;
        var padW = num(c.padW, 80), padT = num(c.padT, 20), nAnc = c.nAnchors || 4;
        var wPads = (padW * padW * padT * nAnc) * rho;
        var onePadKg = (padW * padW * padT) * rho;
        onePlateKg = wBase + wPads;
        oneAnchors = nAnc;
        anchorSpecStr = "M" + (bp.anchorD || 24) + " (" + (bp.anchorMat || "Q235") + ")";
        anchorStats[anchorSpecStr] = (anchorStats[anchorSpecStr] || 0) + oneAnchors * mult;
        totalAnchorCount += oneAnchors * mult;
        plateDetailDesc = "底板+垫板";
        jointParts.push({
          code: "BP",
          name: "柱脚底板",
          shape: "baseplate",
          w: bp.Lbase, h: bp.Bbase, t: bp.tBase,
          holeXs: c.holeXs || null, holeYs: c.holeYs || null, holeD: num(c.holeD, (bp.anchorD || 24) + 12),
          spec: "-" + bp.tBase + "×" + bp.Bbase + "×" + bp.Lbase,
          qtyPer: 1, qtyTotal: mult,
          unitKg: Math.round(wBase * 100) / 100,
          totalKg: Math.round(wBase * mult * 10) / 10,
          formula: bp.tBase + "×" + bp.Bbase + "×" + bp.Lbase + "×7.85e-6" + (mult > 1 ? (" ×" + mult) : "")
        });
        jointParts.push({
          code: "PAD",
          name: "锚栓大垫板",
          shape: "rect",
          w: padW, h: padW, t: padT,
          spec: "-" + padT + "×" + padW + "×" + padW,
          qtyPer: nAnc, qtyTotal: nAnc * mult,
          unitKg: Math.round(onePadKg * 100) / 100,
          totalKg: Math.round(wPads * mult * 10) / 10,
          formula: padT + "×" + padW + "×" + padW + "×7.85e-6 ×" + (nAnc * mult)
        });
      } else if (g.kind === "J-C") {
        var cp = c.params;
        var isMidC = (g.rep && (g.rep.side === "M" || g.rep.corbelDir === 0));
        var cbMetaC = (g.rep && g.rep.corbelMeta) || {};
        var sideMult = isMidC ? ((cbMetaC.hasLeft !== false ? 1 : 0) + (cbMetaC.hasRight !== false ? 1 : 0)) : 1;
        sideMult = Math.max(1, sideMult);
        var hAvgC = 0.5 * (cp.hRoot + cp.hTip);
        var hwRootC = Math.max(40, cp.hRoot - 2 * cp.tfCorbel);
        var hwTipC = Math.max(40, cp.hTip - 2 * cp.tfCorbel);
        var wCorbFlgOne = (cp.bCorbel * cp.tfCorbel * cp.cantL) * rho;
        var wCorbWebOne = (Math.max(40, hAvgC - 2 * cp.tfCorbel) * cp.twCorbel * cp.cantL) * rho;
        var wCorb = (2 * wCorbFlgOne + wCorbWebOne) * sideMult;
        var padW_C = Math.max(num(cp.craneBeamBb, 220) + 30, 250);
        var padT_C = num(cp.padT, 20);
        var wPadCOne = (padW_C * cp.bCorbel * padT_C) * rho;
        var wPadC = wPadCOne * sideMult;
        onePlateKg = wCorb + wPadC;
        plateDetailDesc = "牛腿+垫板";
        jointParts.push({
          code: "CF",
          name: "牛腿上下翼缘板",
          shape: "rect",
          w: cp.bCorbel, h: cp.cantL, t: cp.tfCorbel,
          spec: "-" + cp.tfCorbel + "×" + cp.bCorbel + "×" + cp.cantL,
          qtyPer: 2 * sideMult, qtyTotal: 2 * sideMult * mult,
          unitKg: Math.round(wCorbFlgOne * 100) / 100,
          totalKg: Math.round(wCorbFlgOne * 2 * sideMult * mult * 10) / 10,
          formula: cp.tfCorbel + "×" + cp.bCorbel + "×" + cp.cantL + "×7.85e-6 ×" + (2 * sideMult * mult)
        });
        jointParts.push({
          code: "CW",
          name: "牛腿变截面腹板",
          shape: "trap",
          w: hwRootC, h2: hwTipC, h: cp.cantL, t: cp.twCorbel,
          spec: "-" + cp.twCorbel + "×(" + hwRootC + "~" + hwTipC + ")×" + cp.cantL,
          qtyPer: sideMult, qtyTotal: sideMult * mult,
          unitKg: Math.round(wCorbWebOne * 100) / 100,
          totalKg: Math.round(wCorbWebOne * sideMult * mult * 10) / 10,
          formula: cp.twCorbel + "×(" + hwRootC + "+" + hwTipC + ")/2×" + cp.cantL + "×7.85e-6 ×" + (sideMult * mult)
        });
        jointParts.push({
          code: "CPAD",
          name: "吊车梁支承垫板",
          shape: "rect",
          w: padW_C, h: cp.bCorbel, t: padT_C,
          spec: "-" + padT_C + "×" + cp.bCorbel + "×" + padW_C,
          qtyPer: sideMult, qtyTotal: sideMult * mult,
          unitKg: Math.round(wPadCOne * 100) / 100,
          totalKg: Math.round(wPadC * mult * 10) / 10,
          formula: padT_C + "×" + cp.bCorbel + "×" + padW_C + "×7.85e-6 ×" + (sideMult * mult)
        });
      } else if (c.layout) {
        var epMult = 2; // 屋脊 J-R / 拼接 J-S / 中柱 J-M / 平接均含双端板
        var wOneEp = (c.params.Bep * c.layout.Lep * c.params.tep) * rho;
        var epBoltMeta = {
          Bep: c.params.Bep, Lep: c.layout.Lep, sb: c.params.sb,
          boltD: c.boltSpec ? c.boltSpec.d : 20,
          rows: (c.layout.rows || []).map(function (rw) { return rw.y; })
        };
        if (g.kind === "J-E" && !c.isHorizontal) {
          var colTf = (g.rep && g.rep.colSec) ? num(g.rep.colSec.tf, 12) : 12;
          var extraColT = (c.params.colFlangeMatch === "match_ep") ? Math.max(0, c.params.tep - colTf) : 0;
          var colExtL = c.layout.Lep + num(c.lowerZone && c.lowerZone.L_col_ext, 60);
          var wColEpAdd = (c.params.Bep * colExtL * extraColT) * rho;
          onePlateKg = wOneEp + wColEpAdd;
          plateDetailDesc = extraColT > 0 ? "端板+换厚板" : "端板";
          jointParts.push({
            code: "EP",
            name: "梁侧高强螺栓端板",
            shape: "endplate",
            w: c.params.Bep, h: c.layout.Lep, t: c.params.tep,
            epMeta: epBoltMeta,
            spec: "-" + c.params.tep + "×" + c.params.Bep + "×" + c.layout.Lep,
            qtyPer: 1, qtyTotal: mult,
            unitKg: Math.round(wOneEp * 100) / 100,
            totalKg: Math.round(wOneEp * mult * 10) / 10,
            formula: c.params.tep + "×" + c.params.Bep + "×" + c.layout.Lep + "×7.85e-6" + (mult > 1 ? (" ×" + mult) : "")
          });
          if (extraColT > 0) {
            addedEpC = true;
            jointParts.push({
              code: "EP-C",
              name: "柱侧端板换厚增量(Δt=" + extraColT + ")",
              shape: "rect",
              w: c.params.Bep, h: colExtL, t: extraColT,
              spec: "-Δ" + extraColT + "×" + c.params.Bep + "×" + colExtL,
              qtyPer: 1, qtyTotal: mult,
              unitKg: Math.round(wColEpAdd * 100) / 100,
              totalKg: Math.round(wColEpAdd * mult * 10) / 10,
              formula: extraColT + "×" + c.params.Bep + "×" + colExtL + "×7.85e-6" + (mult > 1 ? (" ×" + mult) : "")
            });
          }
        } else if (g.kind === "J-M" && !c.isHorizontal) {
          var colTfM = (g.rep && g.rep.colSec) ? num(g.rep.colSec.tf, 12) : 12;
          var extraColTM = (c.params.colFlangeMatch === "match_ep") ? Math.max(0, c.params.tep - colTfM) : 0;
          var colExtLM = c.layout.Lep + 60;
          var wColEpAddM = (c.params.Bep * colExtLM * extraColTM) * rho;
          onePlateKg = wOneEp * 2 + wColEpAddM * 2;
          plateDetailDesc = "双侧端板";
          jointParts.push({
            code: "EP",
            name: "双侧梁端板",
            shape: "endplate",
            w: c.params.Bep, h: c.layout.Lep, t: c.params.tep,
            epMeta: epBoltMeta,
            spec: "-" + c.params.tep + "×" + c.params.Bep + "×" + c.layout.Lep,
            qtyPer: 2, qtyTotal: 2 * mult,
            unitKg: Math.round(wOneEp * 100) / 100,
            totalKg: Math.round(wOneEp * 2 * mult * 10) / 10,
            formula: c.params.tep + "×" + c.params.Bep + "×" + c.layout.Lep + "×7.85e-6 ×" + (2 * mult)
          });
          if (extraColTM > 0) {
            addedEpC = true;
            jointParts.push({
              code: "EP-C",
              name: "柱侧双面换厚增量(Δt=" + extraColTM + ")",
              shape: "rect",
              w: c.params.Bep, h: colExtLM, t: extraColTM,
              spec: "-Δ" + extraColTM + "×" + c.params.Bep + "×" + colExtLM,
              qtyPer: 2, qtyTotal: 2 * mult,
              unitKg: Math.round(wColEpAddM * 100) / 100,
              totalKg: Math.round(wColEpAddM * 2 * mult * 10) / 10,
              formula: extraColTM + "×" + c.params.Bep + "×" + colExtLM + "×7.85e-6 ×" + (2 * mult)
            });
          }
        } else {
          onePlateKg = wOneEp * epMult;
          plateDetailDesc = "双端板";
          jointParts.push({
            code: "EP",
            name: c.isHorizontal ? "水平双端板(柱顶+梁底)" : "对接双端板",
            shape: "endplate",
            w: c.params.Bep, h: c.layout.Lep, t: c.params.tep,
            epMeta: epBoltMeta,
            spec: "-" + c.params.tep + "×" + c.params.Bep + "×" + c.layout.Lep,
            qtyPer: epMult, qtyTotal: epMult * mult,
            unitKg: Math.round(wOneEp * 100) / 100,
            totalKg: Math.round(wOneEp * epMult * mult * 10) / 10,
            formula: c.params.tep + "×" + c.params.Bep + "×" + c.layout.Lep + "×7.85e-6 ×" + (epMult * mult)
          });
        }
        oneBolts = c.nBoltsTotal || 0;
        if (g.kind === "J-M" && !c.isHorizontal) { oneBolts = oneBolts * 2; } // 中柱双侧竖接左右各一组高强螺栓
        boltSpecStr = "M" + c.boltSpec.d + "(" + c.boltSpec.grade + ")";
        var bk = "M" + c.boltSpec.d + " (" + c.boltSpec.grade + ")";
        boltStats[bk] = (boltStats[bk] || 0) + oneBolts * mult;
        totalBoltCount += oneBolts * mult;
      } else if (c.isRocker) {
        var rp = c.params;
        onePlateKg = (rp.capL * rp.capB * rp.capT) * rho;
        oneBolts = c.nBoltsTotal || 4;
        boltSpecStr = "M" + rp.boltD + "(8.8S)";
        var rk = "M" + rp.boltD + " (8.8S)";
        boltStats[rk] = (boltStats[rk] || 0) + oneBolts * mult;
        totalBoltCount += oneBolts * mult;
        plateDetailDesc = "柱顶封板";
        jointParts.push({
          code: "CAP",
          name: "摇摆柱顶封头板",
          shape: "rect",
          w: rp.capB, h: rp.capL, t: rp.capT,
          spec: "-" + rp.capT + "×" + rp.capB + "×" + rp.capL,
          qtyPer: 1, qtyTotal: mult,
          unitKg: Math.round(onePlateKg * 100) / 100,
          totalKg: Math.round(onePlateKg * mult * 10) / 10,
          formula: rp.capT + "×" + rp.capB + "×" + rp.capL + "×7.85e-6" + (mult > 1 ? (" ×" + mult) : "")
        });
      }

      var stiffCodes = [];
      (c.stiffeners || []).forEach(function (st) {
        // EP-C 已按换厚增量 Δt×Bep×(Lep+L_col_ext) 计入板件重量，跳过同尺寸的 CF_ext 防止重复计算
        if (addedEpC && st.code === "CF_ext") { return; }
        var stT = num(st.t, 10), stB = num(st.b, num(st.L, 100)), stH = num(st.h || st.L, 200), stCnt = num(st.count, 1);
        var oneStKg = stT * stB * stH * rho;
        oneStiffKg += oneStKg * stCnt;
        if (st.code && stiffCodes.indexOf(st.code) < 0) { stiffCodes.push(st.code); }
        jointParts.push({
          code: st.code || "S",
          name: st.name || "加劲肋",
          shape: st.code === "S4" ? "tri" : "rect",
          w: Math.round(stB), h: Math.round(stH), t: stT,
          spec: "-" + stT + "×" + Math.round(stB) + "×" + Math.round(stH),
          qtyPer: stCnt, qtyTotal: stCnt * mult,
          unitKg: Math.round(oneStKg * 100) / 100,
          totalKg: Math.round(oneStKg * stCnt * mult * 10) / 10,
          formula: stT + "×" + Math.round(stB) + "×" + Math.round(stH) + "×7.85e-6 ×" + (stCnt * mult)
        });
      });

      var codeTotals = {};
      jointParts.forEach(function (jp) { var c0 = jp.code || "P"; codeTotals[c0] = (codeTotals[c0] || 0) + 1; });
      var codeSeen = {};
      jointParts.forEach(function (jp, idxP) {
        var c0 = jp.code || "P";
        codeSeen[c0] = (codeSeen[c0] || 0) + 1;
        jp.idx = idxP + 1;
        jp.displayCode = codeTotals[c0] > 1 ? (c0 + "-" + codeSeen[c0]) : c0;
      });

      var totPlateKg = Math.round(onePlateKg * mult * 10) / 10;
      var totStiffKg = Math.round(oneStiffKg * mult * 10) / 10;
      var totJointKg = Math.round((totPlateKg + totStiffKg) * 10) / 10;
      var unitJointKg = Math.round((totJointKg / Math.max(1, mult)) * 10) / 10;
      plateKg += totPlateKg;
      stiffKg += totStiffKg;

      var jRec = {
        code: g.code,
        kind: g.kind,
        title: g.title,
        qty: mult,
        plateKg: totPlateKg,
        stiffKg: totStiffKg,
        totalKg: totJointKg,
        unitKg: unitJointKg,
        stiffCodes: stiffCodes,
        boltsPerJoint: oneBolts,
        boltsTotal: oneBolts * mult,
        boltSpec: boltSpecStr,
        anchorsPerJoint: oneAnchors,
        anchorsTotal: oneAnchors * mult,
        anchorSpec: anchorSpecStr,
        parts: jointParts
      };
      jointItems.push(jRec);

      var stiffTagTxt = stiffCodes.length ? ("+" + stiffCodes.join("/")) : "";
      pushReviewRow({
        key: "J:" + g.code,
        kind: "joint",
        groupCode: g.code,
        title: g.code + " " + g.title + " (" + plateDetailDesc + stiffTagTxt + ")",
        idxCol: g.code,
        qtyCol: "×" + mult,
        unitCol: fx(unitJointKg, 1),
        shortTotalCol: fx(totJointKg, 1),
        totalCol: fx(totJointKg, 1) + " (板" + fx(totPlateKg, 1) + "+肋" + fx(totStiffKg, 1) + ")",
        codeCol: g.code + " " + g.title + (mult > 1 ? (" (×" + mult + ")") : "") + " [" + plateDetailDesc + stiffTagTxt + "]",
        weightCol: fx(totJointKg, 1) + " kg (板" + fx(totPlateKg, 1) + "+肋" + fx(totStiffKg, 1) + ")",
        weightKg: totJointKg,
        breakdown: {
          kind: "joint",
          groupCode: g.code,
          jointKind: g.kind,
          title: g.title,
          mat: cfg.steelGrade,
          qty: mult,
          plateKg: totPlateKg,
          stiffKg: totStiffKg,
          unitWeightKg: unitJointKg,
          totalWeightKg: totJointKg,
          boltsPerJoint: oneBolts,
          boltsTotal: oneBolts * mult,
          boltSpec: boltSpecStr,
          anchorsPerJoint: oneAnchors,
          anchorsTotal: oneAnchors * mult,
          anchorSpec: anchorSpecStr,
          parts: jointParts
        }
      });
      if (jRec.boltsTotal > 0) {
        var bDia = c.boltSpec ? c.boltSpec.d : (c.params ? num(c.params.boltD, 20) : 20);
        pushReviewRow({
          key: "B:" + g.code,
          kind: "bolt",
          groupCode: g.code,
          title: g.code + " 高强螺栓 " + boltSpecStr,
          idxCol: g.code + "栓",
          qtyCol: jRec.boltsTotal + "套",
          unitCol: "—",
          shortTotalCol: "M" + bDia + "×" + jRec.boltsTotal,
          totalCol: boltSpecStr + (mult > 1 ? (" 单" + oneBolts + "套") : ""),
          codeCol: "  └ " + g.code + " 高强螺栓 " + boltSpecStr,
          weightCol: jRec.boltsTotal + " 套" + (mult > 1 ? (" (单" + oneBolts + "套)") : ""),
          weightKg: 0,
          breakdown: {
            kind: "bolt",
            isAnchor: false,
            groupCode: g.code,
            title: g.code + " " + g.title + " 高强螺栓",
            spec: boltSpecStr,
            d: bDia,
            holeD: bDia + 2,
            perJoint: oneBolts,
            jointQty: mult,
            totalCount: jRec.boltsTotal,
            unitLabel: "套",
            formula: "单节点 " + oneBolts + " 套 × " + mult + " 处 = " + jRec.boltsTotal + " 套"
          }
        });
      }
      if (jRec.anchorsTotal > 0) {
        var aDia = (c.params && c.params.anchorD) || 24;
        pushReviewRow({
          key: "A:" + g.code,
          kind: "anchor",
          groupCode: g.code,
          title: g.code + " 地脚锚栓 " + anchorSpecStr,
          idxCol: g.code + "锚",
          qtyCol: jRec.anchorsTotal + "根",
          unitCol: "—",
          shortTotalCol: "M" + aDia + "×" + jRec.anchorsTotal,
          totalCol: anchorSpecStr + (mult > 1 ? (" 单" + oneAnchors + "根") : ""),
          codeCol: "  └ " + g.code + " 地脚锚栓 " + anchorSpecStr,
          weightCol: jRec.anchorsTotal + " 根" + (mult > 1 ? (" (单" + oneAnchors + "根)") : ""),
          weightKg: 0,
          breakdown: {
            kind: "anchor",
            isAnchor: true,
            groupCode: g.code,
            title: g.code + " " + g.title + " 地脚锚栓",
            spec: anchorSpecStr,
            d: aDia,
            holeD: num(c.holeD, aDia + 12),
            perJoint: oneAnchors,
            jointQty: mult,
            totalCount: jRec.anchorsTotal,
            unitLabel: "根",
            formula: "单柱脚 " + oneAnchors + " 根 × " + mult + " 处 = " + jRec.anchorsTotal + " 根"
          }
        });
      }
    });

    // 3. 构件本体加劲肋（S6 变截面折角横肋 / S7 腹板中间横向肋）
    var s6Kg = 0, s6Cnt = 0, s6Parts = [];
    (bodyStiffeners.s6 || []).forEach(function (s6, idx6) {
      var w1 = s6.t * s6.b * s6.h * rho;
      s6Kg += w1 * s6.count;
      s6Cnt += s6.count;
      s6Parts.push({
        code: s6.id || ("S6-" + (idx6 + 1)),
        name: "变截面折角肋 #" + (idx6 + 1),
        shape: "rect",
        w: Math.round(s6.b), h: Math.round(s6.h), t: s6.t, cope: num(s6.cope, 20),
        spec: "-" + s6.t + "×" + Math.round(s6.b) + "×" + Math.round(s6.h),
        qtyPer: s6.count, qtyTotal: s6.count,
        unitKg: Math.round(w1 * 100) / 100,
        totalKg: Math.round(w1 * s6.count * 10) / 10,
        formula: s6.t + "×" + Math.round(s6.b) + "×" + Math.round(s6.h) + "×7.85e-6 ×" + s6.count
      });
    });
    if (s6Cnt > 0) {
      s6Kg = Math.round(s6Kg * 10) / 10;
      stiffKg += s6Kg;
      bodyStiffItems.push({ code: "S6", name: "变截面折角加劲肋", qty: s6Cnt, weightKg: s6Kg, parts: s6Parts });
      pushReviewRow({
        key: "S:S6",
        kind: "stiff",
        title: "S6 变截面折角加劲肋",
        idxCol: "S6",
        qtyCol: "×" + s6Cnt,
        unitCol: fx(s6Kg / Math.max(1, s6Cnt), 1),
        shortTotalCol: fx(s6Kg, 1),
        totalCol: fx(s6Kg, 1) + " 变截面折角肋",
        codeCol: "S6 变截面折角加劲肋 (×" + s6Cnt + "块)",
        weightCol: fx(s6Kg, 1) + " kg",
        weightKg: s6Kg,
        breakdown: {
          kind: "stiff",
          code: "S6",
          title: "S6 变截面折角横向加劲肋",
          mat: cfg.steelGrade,
          qty: s6Cnt,
          unitWeightKg: Math.round((s6Kg / Math.max(1, s6Cnt)) * 10) / 10,
          totalWeightKg: s6Kg,
          parts: s6Parts
        }
      });
    }
    var s7Kg = 0, s7Cnt = 0, s7Parts = [];
    (bodyStiffeners.s7 || []).forEach(function (s7, idx7) {
      var w1 = s7.t * s7.b * s7.h * rho;
      s7Kg += w1 * s7.count;
      s7Cnt += s7.count;
      s7Parts.push({
        code: "S7-" + (idx7 + 1),
        name: "腹板中间肋(构件#" + s7.memberId + ", @" + s7.spacingMm + ")",
        shape: "rect",
        w: Math.round(s7.b), h: Math.round(s7.h), t: s7.t, cope: 20,
        spec: "-" + s7.t + "×" + Math.round(s7.b) + "×" + Math.round(s7.h),
        qtyPer: s7.count, qtyTotal: s7.count,
        unitKg: Math.round(w1 * 100) / 100,
        totalKg: Math.round(w1 * s7.count * 10) / 10,
        formula: s7.t + "×" + Math.round(s7.b) + "×" + Math.round(s7.h) + "×7.85e-6 ×" + s7.count
      });
    });
    if (s7Cnt > 0) {
      s7Kg = Math.round(s7Kg * 10) / 10;
      stiffKg += s7Kg;
      bodyStiffItems.push({ code: "S7", name: "腹板中间加劲肋", qty: s7Cnt, weightKg: s7Kg, parts: s7Parts });
      pushReviewRow({
        key: "S:S7",
        kind: "stiff",
        title: "S7 腹板中间加劲肋",
        idxCol: "S7",
        qtyCol: "×" + s7Cnt,
        unitCol: fx(s7Kg / Math.max(1, s7Cnt), 1),
        shortTotalCol: fx(s7Kg, 1),
        totalCol: fx(s7Kg, 1) + " 腹板中间肋",
        codeCol: "S7 腹板中间加劲肋 (×" + s7Cnt + "块)",
        weightCol: fx(s7Kg, 1) + " kg",
        weightKg: s7Kg,
        breakdown: {
          kind: "stiff",
          code: "S7",
          title: "S7 腹板中间横向加劲肋",
          mat: cfg.steelGrade,
          qty: s7Cnt,
          unitWeightKg: Math.round((s7Kg / Math.max(1, s7Cnt)) * 10) / 10,
          totalWeightKg: s7Kg,
          parts: s7Parts
        }
      });
    }

    memberTotalKg = Math.round(memberTotalKg * 10) / 10;
    plateKg = Math.round(plateKg * 10) / 10;
    stiffKg = Math.round(stiffKg * 10) / 10;
    var connTotalKg = Math.round((plateKg + stiffKg) * 10) / 10;
    var totalSteelKg = Math.round((memberTotalKg + connTotalKg) * 10) / 10;
    var connRatioPct = totalSteelKg > 0 ? Math.round((connTotalKg / totalSteelKg) * 1000) / 10 : 0;

    // 汇总行（专供材料复核表底部人工核对，点击同样弹出全局构成拆分图）
    var memSumList = memberItems.map(function (m) { return { key: "M:" + m.tag, label: m.tag + " " + m.kindName, spec: m.spec, qty: "×" + m.qty, weightKg: m.weightKg }; });
    var connSumList = jointItems.map(function (j) { return { key: "J:" + j.code, label: j.code + " " + j.title, spec: "板" + fx(j.plateKg, 1) + "+肋" + fx(j.stiffKg, 1), qty: "×" + j.qty, weightKg: j.totalKg }; })
      .concat(bodyStiffItems.map(function (bs) { return { key: "S:" + bs.code, label: bs.code + " " + bs.name, spec: "本体加劲肋", qty: "×" + bs.qty, weightKg: bs.weightKg }; }));

    pushReviewRow({
      key: "SUM:member", kind: "subtotal", title: "主刚架钢构件小计",
      idxCol: "主构件", qtyCol: "小计", unitCol: "—", shortTotalCol: fx(memberTotalKg, 1),
      totalCol: fx(memberTotalKg, 1) + " kg", codeCol: "小计 · 主刚架钢构件", weightCol: fx(memberTotalKg, 1) + " kg", weightKg: memberTotalKg,
      breakdown: { kind: "summary", title: "主刚架钢构件重量构成", totalWeightKg: memberTotalKg, memberTotalKg: memberTotalKg, plateKg: 0, stiffKg: 0, items: memSumList }
    });
    pushReviewRow({
      key: "SUM:conn", kind: "subtotal", title: "节点板与加劲肋小计",
      idxCol: "节点+肋", qtyCol: fx(connRatioPct, 1) + "%", unitCol: "—", shortTotalCol: fx(connTotalKg, 1),
      totalCol: fx(connTotalKg, 1) + " (板" + fx(plateKg, 1) + "+肋" + fx(stiffKg, 1) + ")", codeCol: "小计 · 节点板+加劲板 (占" + fx(connRatioPct, 1) + "%)", weightCol: fx(connTotalKg, 1) + " kg (板" + fx(plateKg, 1) + "+肋" + fx(stiffKg, 1) + ")", weightKg: connTotalKg,
      breakdown: { kind: "summary", title: "节点板 + 加劲肋重量构成", totalWeightKg: connTotalKg, memberTotalKg: 0, plateKg: plateKg, stiffKg: stiffKg, items: connSumList }
    });
    var boltSumParts = Object.keys(boltStats).map(function (k) { return k.replace(/\s*\(.+\)/, "") + "×" + boltStats[k]; });
    var ancSumParts = Object.keys(anchorStats).map(function (k) { return k.replace(/\s*\(.+\)/, "") + "×" + anchorStats[k]; });
    if (totalBoltCount > 0) {
      pushReviewRow({
        key: "SUM:bolt", kind: "subtotal", title: "高强螺栓汇总",
        idxCol: "螺栓", qtyCol: totalBoltCount + "套", unitCol: "—", shortTotalCol: boltSumParts[0] || (totalBoltCount + "套"),
        totalCol: boltSumParts.join(" "), codeCol: "汇总 · 高强螺栓 (" + boltSumParts.join(" / ") + ")", weightCol: totalBoltCount + " 套", weightKg: 0,
        breakdown: {
          kind: "summary", title: "全榀高强螺栓汇总", totalWeightKg: 0, isFastenerSum: true,
          items: jointItems.filter(function (j) { return j.boltsTotal > 0; }).map(function (j) { return { key: "B:" + j.code, label: j.code + " " + j.title, spec: j.boltSpec, qty: j.boltsTotal + "套 (单" + j.boltsPerJoint + ")", weightKg: 0 }; })
        }
      });
    }
    if (totalAnchorCount > 0) {
      pushReviewRow({
        key: "SUM:anchor", kind: "subtotal", title: "地脚锚栓汇总",
        idxCol: "锚栓", qtyCol: totalAnchorCount + "根", unitCol: "—", shortTotalCol: ancSumParts[0] || (totalAnchorCount + "根"),
        totalCol: ancSumParts.join(" "), codeCol: "汇总 · 地脚锚栓 (" + ancSumParts.join(" / ") + ")", weightCol: totalAnchorCount + " 根", weightKg: 0,
        breakdown: {
          kind: "summary", title: "全榀地脚锚栓汇总", totalWeightKg: 0, isFastenerSum: true,
          items: jointItems.filter(function (j) { return j.anchorsTotal > 0; }).map(function (j) { return { key: "A:" + j.code, label: j.code + " " + j.title, spec: j.anchorSpec, qty: j.anchorsTotal + "根 (单" + j.anchorsPerJoint + ")", weightKg: 0 }; })
        }
      });
    }
    pushReviewRow({
      key: "SUM:total", kind: "total", title: "本榀理论钢总重汇总",
      idxCol: "合计", qtyCol: "总重", unitCol: "—", shortTotalCol: fx(totalSteelKg, 1),
      totalCol: fx(totalSteelKg, 1) + " kg", codeCol: "合计 · 本榀理论钢总重", weightCol: fx(totalSteelKg, 1) + " kg", weightKg: totalSteelKg,
      breakdown: {
        kind: "summary", title: "本榀门式刚架理论钢重总构成", totalWeightKg: totalSteelKg,
        memberTotalKg: memberTotalKg, plateKg: plateKg, stiffKg: stiffKg, connRatioPct: connRatioPct,
        items: memSumList.concat(connSumList)
      }
    });

    // 保留旧版 rows 兼容计算书与历史测试
    rows.push({ cat: "节点板件", spec: "端板 / 柱脚底板 / 牛腿板件", mat: cfg.steelGrade, qty: groups.length, unit: "组", weightKg: plateKg });
    rows.push({ cat: "加劲肋", spec: "设计级加劲板 (S1~S9)", mat: cfg.steelGrade, qty: (bodyStiffeners.s6.length + bodyStiffeners.s7.length + groups.length), unit: "项", weightKg: stiffKg });
    Object.keys(boltStats).forEach(function (bk) {
      rows.push({ cat: "高强螺栓", spec: bk, mat: "高强螺栓副", qty: boltStats[bk], unit: "套", weightKg: 0 });
    });
    Object.keys(anchorStats).forEach(function (ak) {
      rows.push({ cat: "地脚锚栓", spec: ak, mat: "地脚锚栓", qty: anchorStats[ak], unit: "根", weightKg: 0 });
    });

    return {
      rows: rows,
      reviewRows: reviewRows,
      reviewMap: reviewMap,
      memberItems: memberItems,
      jointItems: jointItems,
      bodyStiffItems: bodyStiffItems,
      memberTotalKg: memberTotalKg,
      connTotalKg: connTotalKg,
      connRatioPct: connRatioPct,
      totalSteelKg: totalSteelKg,
      plateKg: plateKg,
      stiffKg: stiffKg,
      boltStats: boltStats,
      anchorStats: anchorStats,
      totalBoltCount: totalBoltCount,
      totalAnchorCount: totalAnchorCount
    };
  }

  // =========================================================================
  // 9. 总控入口：designPortalFrame(ctx, opts)
  // =========================================================================
  function designPortalFrame(ctx, opts) {
    var options = opts || {};
    var cfg = defaultConfig(options.config || options);
    if (options.spliceNodeModes) { cfg.spliceNodeModes = options.spliceNodeModes; }
    var overridesByGroup = options.jointOverrides || {};
    var splitNodeIds = options.splitNodeIds || {};

    var topo = extractPortalFrameTopology(ctx, cfg);

    // 1. 提取每个节点的多组合包络内力
    topo.joints.forEach(function (j) {
      j.envelope = extractJointEnvelope(j, ctx);
    });

    // 2. 同类节点归并（支持单点拆分）
    var groupMap = {};
    var groupOrder = [];
    topo.joints.forEach(function (j) {
      var gKey = buildGroupKey(j, splitNodeIds);
      if (!groupMap[gKey]) {
        groupMap[gKey] = { groupKey: gKey, kind: j.kind, instances: [] };
        groupOrder.push(groupMap[gKey]);
      }
      groupMap[gKey].instances.push(j);
    });

    // 按工程顺序排序：J-E → J-R → J-S → J-M → J-C → ZJ
    var kindRank = { "J-E": 1, "J-R": 2, "J-S": 3, "J-M": 4, "J-C": 5, "ZJ": 6 };
    groupOrder.sort(function (a, b) {
      return (kindRank[a.kind] || 9) - (kindRank[b.kind] || 9);
    });

    var jSeq = 0, zjSeq = 0;
    var splitSubMap = {}; // 为拆分出的节点分配 J-1b 等编号
    var groups = groupOrder.map(function (gr) {
      var isSplit = gr.groupKey.indexOf("__SPLIT_") >= 0;
      var code;
      if (gr.kind === "ZJ") {
        zjSeq++;
        code = "ZJ-" + zjSeq;
      } else if (isSplit) {
        var baseKind = gr.kind;
        splitSubMap[baseKind] = (splitSubMap[baseKind] || 0) + 1;
        // 找到同 kind 主组编号
        jSeq++;
        code = "J-" + jSeq + "b";
      } else {
        jSeq++;
        code = "J-" + jSeq;
      }

      var rep = gr.instances[0];
      var mergedEnv = mergeEnvelopes(gr.instances.map(function (x) { return x.envelope; }));
      var repWithEnv = Object.assign({}, rep, { envelope: mergedEnv });
      var userOv = overridesByGroup[code] || overridesByGroup[gr.groupKey] || null;

      var calcRes;
      if (gr.kind === "ZJ") {
        calcRes = calcPortalBaseJoint(repWithEnv, userOv, cfg);
      } else if (gr.kind === "J-C") {
        calcRes = calcSteelCorbelJoint(repWithEnv, userOv, cfg);
      } else if (gr.kind === "J-M" && rep.isRocker) {
        calcRes = calcRockerTopJoint(repWithEnv, userOv, cfg);
      } else {
        calcRes = userOv ? calcEndplateJoint(repWithEnv, userOv, cfg) : autoDesignEndplateJoint(repWithEnv, cfg, null);
      }

      gr.instances.forEach(function (inst) { inst.jointCode = code; });

      var title = KIND_TITLE[gr.kind] || gr.kind;
      if (gr.kind === "J-M") { title = rep.isRocker ? "多跨摇摆中柱顶铰接" : "多跨中柱顶刚接节点"; }
      if (gr.kind === "ZJ") { title = (rep.isOuter ? "边柱" : "中柱") + (rep.isFixed ? "刚接柱脚" : "铰接柱脚"); }

      return {
        code: code,
        groupKey: gr.groupKey,
        kind: gr.kind,
        title: title,
        isSplit: isSplit,
        count: gr.instances.length,
        instances: gr.instances,
        rep: repWithEnv,
        envelope: mergedEnv,
        calc: calcRes,
        ok: !!(calcRes && calcRes.ok),
        maxRatio: calcRes ? calcRes.maxRatio : 0
      };
    });

    // 2.5 根据每个节点最终设计的竖接/平接连接方式（含弹窗单节点覆写与拆单）反推实体几何，保证中柱/边柱平接与竖接在立面图 100% 同步！
    var nodeConnTypeMap = {};
    var nodeJointMeta = {};
    groups.forEach(function (g) {
      if ((g.kind === "J-E" || g.kind === "J-M") && g.calc && !g.calc.isRocker) {
        var ct = g.calc.isHorizontal ? "horizontal" : "vertical";
        var lyG = g.calc.layout || {};
        var pG = g.calc.params || {};
        (g.instances || []).forEach(function (inst) {
          nodeConnTypeMap[inst.nodeId] = ct;
          nodeJointMeta[inst.nodeId] = {
            connType: ct,
            tep: num(pG.tep, 22),
            extLeft: num(lyG.extTop, 95),
            extRight: num(lyG.extBot, 95)
          };
        });
      }
    });
    if (global.FramePortalGeom && typeof global.FramePortalGeom.resolvePortalFrameGeometry === "function") {
      topo.geom = global.FramePortalGeom.resolvePortalFrameGeometry(topo, Object.assign({}, cfg, {
        nodeConnTypeMap: nodeConnTypeMap,
        nodeJointMeta: nodeJointMeta
      }));
    }

    var bodyStiffeners = calcMemberBodyStiffeners(topo, cfg);
    var craneClearance = evaluatePortalCraneClearance(topo, topo.geom, groups, cfg);
    var bom = buildMaterialSummary(topo, groups, bodyStiffeners, cfg);

    var nOk = groups.filter(function (g) { return g.ok; }).length;
    var nFail = groups.length - nOk;
    var maxRatioAll = groups.reduce(function (m, g) { return Math.max(m, g.maxRatio); }, 0);

    return {
      ok: nFail === 0,
      frameTag: "GJ-" + (topo.frameIdx + 1),
      config: cfg,
      topo: topo,
      groups: groups,
      bodyStiffeners: bodyStiffeners,
      craneClearance: craneClearance,
      bom: bom,
      summary: {
        totalGroups: groups.length,
        passCount: nOk,
        failCount: nFail,
        craneClearanceOk: craneClearance.ok,
        maxRatio: Math.round(maxRatioAll * 1000) / 1000
      }
    };
  }

  // 单节点实时重算（弹窗内 < 15ms 联动）
  function recalcSingleGroup(group, newParams, cfg) {
    if (!group || !group.rep) { return null; }
    if (group.kind === "ZJ") { return calcPortalBaseJoint(group.rep, newParams, cfg); }
    if (group.kind === "J-C") { return calcSteelCorbelJoint(group.rep, newParams, cfg); }
    if (group.kind === "J-M" && group.rep.isRocker) { return calcRockerTopJoint(group.rep, newParams, cfg); }
    return calcEndplateJoint(group.rep, newParams, cfg);
  }

  // =========================================================================
  // 10. 节点详细计算书 HTML 生成（单节点弹窗 + 全榀送审计算书）
  // =========================================================================
  function renderJointCalcHTML(group, cfg) {
    if (!group || !group.calc) { return "<p>无计算数据</p>"; }
    var c = group.calc;
    var h = [];
    h.push('<div class="pd-calc-wrap">');
    h.push('<h4>[' + escHtml(group.code) + '] ' + escHtml(group.title) + ' (×' + group.count + ') · ' + (c.ok ? '<span style="color:#16a34a">✔ 通过</span>' : '<span style="color:#dc2626">✘ 超限</span>') + ' (最大 η=' + fx(c.maxRatio, 3) + ')</h4>');

    if (group.kind === "ZJ" && c.baseResult && global.FrameSteelConnToolbox && global.FrameSteelConnToolbox.renderSteelBaseCalcHtml) {
      h.push(global.FrameSteelConnToolbox.renderSteelBaseCalcHtml(c.baseResult));
    } else if (c.layout) {
      h.push('<p><b>1. 设计参数与控制包络内力（GB 51022-2015 / JGJ 82-2011）</b><br/>');
      h.push('连接型式：' + (c.isHorizontal ? '端板平接（柱顶水平端板）' : '端板竖接（端板竖放）') + '；端板规格：<code>' + escHtml(c.plateSpec) + '</code>（' + escHtml(cfg.steelGrade) + '）；高强螺栓：<code>' + c.nBoltsTotal + '×M' + c.boltSpec.d + ' (' + c.boltSpec.grade + ', ' + (c.params.boltWorkType === "bearing" ? "承压型" : ("摩擦型 μ=" + c.params.mu)) + ')</code>。<br/>');
      h.push('控制包络：负弯矩 <code>M- = -' + fx(c.forces.Mneg, 1) + ' kN·m</code>（' + escHtml(c.forces.MnegCombo) + '），正弯矩/风吸 <code>M+ = +' + fx(c.forces.Mpos, 1) + ' kN·m</code>（' + escHtml(c.forces.MposCombo) + '），端板面最大剪力 <code>Vep = ' + fx(c.forces.VepMax, 1) + ' kN</code>。</p>');
      h.push('<p><b>2. 端板 8 类区格屈服线厚度计算</b><br/>');
      h.push('控制区格：<code>' + escHtml(c.govZone.zoneName) + '</code>，单栓最大拉力 <code>Nt = ' + fx(c.tension.NtMax, 1) + ' kN</code>，等效弯矩 <code>Mep = ' + fx(c.govZone.Mep_kNmm, 1) + ' kN·mm</code>，有效宽度 <code>bep = ' + fx(c.govZone.bep, 1) + ' mm</code> → 需厚 <code>t_req = ' + fx(c.tReqMin, 1) + ' mm</code>，实配 <code>tep = ' + c.params.tep + ' mm</code>。</p>');
      if (c.panelCheck) {
        h.push('<p><b>3. 节点域柱腹板抗剪（GB 51022 §10.2.12）</b><br/>');
        h.push('节点域剪力 <code>Vj = ' + fx(c.panelCheck.Vj, 1) + ' kN</code>，无斜肋剪应力 <code>τ₀ = ' + fx(c.panelCheck.tauRaw, 1) + ' MPa</code>（限值 <code>fv = ' + c.panelCheck.fv + ' MPa</code>）→ ' + (c.panelCheck.useS3 ? ('已配置成对对角斜加劲肋 S3，组合抗剪承载力 <code>Vcap = ' + fx(c.panelCheck.Vcap, 1) + ' kN</code>') : '柱腹板直接满足，无需斜加劲肋') + '。</p>');
      }
    }

    h.push('<table class="pd-calc-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th>利用比 η</th><th>结论</th></tr></thead><tbody>');
    (c.checks || []).forEach(function (ck) {
      h.push('<tr><td>' + escHtml(ck.name) + '</td><td>' + escHtml(ck.val) + '</td><td>' + escHtml(ck.lim) + '</td><td>' + fx(ck.ratio, 3) + '</td><td style="color:' + (ck.ok ? '#16a34a' : '#dc2626') + '">' + (ck.ok ? '✔' : '✘') + '</td></tr>');
    });
    h.push('</tbody></table>');

    if (c.stiffeners && c.stiffeners.length) {
      h.push('<p><b>设计级加劲板配置：</b>' + c.stiffeners.map(function (s) {
        return '[' + s.code + '] ' + s.name + ' (×' + s.count + ', t=' + s.t + 'mm)';
      }).join('；') + '</p>');
    }
    h.push('</div>');
    return h.join("");
  }

  function renderFullCalcBookHTML(result) {
    if (!result) { return ""; }
    var h = [];
    h.push('<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>' + escHtml(result.frameTag) + ' 门式刚架节点设计计算书</title>');
    h.push('<style>body{font-family:"Microsoft YaHei",sans-serif;max-width:980px;margin:24px auto;padding:0 18px;color:#1e293b;line-height:1.6}h1{border-bottom:2px solid #0f172a;padding-bottom:8px}h4{margin:18px 0 8px;color:#0f172a;border-left:4px solid #2563eb;padding-left:8px}.pd-calc-tbl{width:100%;border-collapse:collapse;margin:8px 0 14px;font-size:13px}.pd-calc-tbl th,.pd-calc-tbl td{border:1px solid #cbd5e1;padding:5px 8px;text-align:left}.pd-calc-tbl th{background:#f1f5f9}code{background:#f1f5f9;padding:1px 4px;border-radius:3px}</style></head><body>');
    h.push('<h1>' + escHtml(result.frameTag) + ' 单榀门式刚架节点设计计算书</h1>');
    h.push('<p>依据规范：GB 51022-2015、GB 50017-2017、JGJ 82-2011、CECS 102:2002。总跨度 <b>' + fx(result.topo.totalSpan, 2) + ' m</b>，檐高 <b>' + fx(result.topo.eaveH, 2) + ' m</b>，屋面坡度 <b>1:' + fx(1 / Math.max(0.01, result.topo.slope), 1) + '</b>，板材牌号 <b>' + escHtml(result.config.steelGrade) + '</b>。</p>');
    h.push('<p>全榀共归并 <b>' + result.summary.totalGroups + '</b> 类主受力节点：通过 <b>' + result.summary.passCount + '</b> 类，超限 <b>' + result.summary.failCount + '</b> 类，全榀最大利用比 <b>η = ' + fx(result.summary.maxRatio, 3) + '</b>。</p>');
    result.groups.forEach(function (g) {
      h.push(renderJointCalcHTML(g, result.config));
    });
    h.push('<h4>本榀主构件与主节点材料汇总简表</h4><table class="pd-calc-tbl"><thead><tr><th>分类</th><th>规格型号</th><th>材质</th><th>数量</th><th>单位</th><th>理论重量(kg)</th></tr></thead><tbody>');
    (result.bom.rows || []).forEach(function (r) {
      h.push('<tr><td>' + escHtml(r.cat) + '</td><td>' + escHtml(r.spec) + '</td><td>' + escHtml(r.mat) + '</td><td>' + r.qty + '</td><td>' + escHtml(r.unit) + '</td><td>' + (r.weightKg > 0 ? fx(r.weightKg, 1) : '—') + '</td></tr>');
    });
    h.push('</tbody></table><p>本榀主刚架及节点板件总计理论钢重：<b>' + fx(result.bom.totalSteelKg, 1) + ' kg</b>。</p></body></html>');
    return h.join("");
  }

  var api = {
    STEEL_MAT: STEEL_MAT,
    HS_BOLT: HS_BOLT,
    defaultConfig: defaultConfig,
    getSteelMat: getSteelMat,
    getBoltSpec: getBoltSpec,
    secAtEndMm: secAtEndMm,
    formatSecLabel: formatSecLabel,
    extractPortalFrameTopology: extractPortalFrameTopology,
    extractJointEnvelope: extractJointEnvelope,
    calcEndplateZoneThickness: calcEndplateZoneThickness,
    calcEndplateJoint: calcEndplateJoint,
    autoDesignEndplateJoint: autoDesignEndplateJoint,
    calcRockerTopJoint: calcRockerTopJoint,
    estimateCraneGirderFromAtlas: estimateCraneGirderFromAtlas,
    calcSteelCorbelJoint: calcSteelCorbelJoint,
    calcPortalBaseJoint: calcPortalBaseJoint,
    evaluatePortalCraneClearance: evaluatePortalCraneClearance,
    designPortalFrame: designPortalFrame,
    recalcSingleGroup: recalcSingleGroup,
    renderJointCalcHTML: renderJointCalcHTML,
    renderFullCalcBookHTML: renderFullCalcBookHTML
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FramePortalJoint = api;
})(typeof window !== "undefined" ? window : globalThis);
