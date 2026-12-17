/**
 * FrameLab 构件无支撑长度与计算长度统一引擎 (effective_length.js)
 * -----------------------------------------------------------------------------
 * 两阶段解耦架构：
 *   阶段一 · 双向独立「无支撑长度 Lu」拓扑图搜索（searchUnbracedLengths）
 *     - 沿杆件局部主轴（强轴平面 x、弱轴平面 y）分别独立追踪共线连续柱段；
 *     - 有效侧向支撑判定：平动支座约束 / 水平楼板或刚性隔板 / 该方向非悬挑梁或斜撑；
 *     - 中间仅单向有梁（如第四层半层梁打断、错层、单向拉梁）时，另一主轴自动穿透打断节点，
 *       直搜至该方向真实支撑端点，彻底消除层高假定与单向打断失真。
 *   阶段二 · 混凝土 / 钢结构双套规范计算长度算法（l0 = μ · Lu）
 *     - 混凝土柱（computeConcreteEffectiveLength，GB 50010 §6.2.20）：
 *       基于真实单向无支撑长度 Lu,x / Lu,y，结合柱脚嵌固与悬臂自由端判定自动确定 μx / μy；
 *     - 钢框架柱（computeSteelEffectiveLength，GB 50017 §8.3.1 & 附录E）：
 *       在各主轴真实支撑端点处分别统计梁柱线刚度比 K1 / K2（柱线刚度严格按真实 Lu 计算，
 *       铰接梁仅提供侧向支撑点不计入抗转刚度），精确求解有/无侧移超越方程得 μx / μy。
 */
(function (global) {
  "use strict";

  var COLINEAR_COS_MIN = 0.996;   // 共线夹角容差约 5.1°
  var DIR_PROJ_MIN     = 0.50;    // 梁/斜撑方向投影阈值（夹角 <= 60° 视为有效侧向支撑）
  var SLAB_FLAT_TOL    = 0.05;    // 水平楼板标高差容差 (m)
  var MAX_CHAIN_HOPS   = 40;      // 防环路最大搜索段数

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function is3DNodes(nA, nB) {
    return !!(nA && nB && isFinite(nA.z) && isFinite(nB.z));
  }

  function getMemberVector(m, nodesMap) {
    var nA = nodesMap && nodesMap[m.a];
    var nB = nodesMap && nodesMap[m.b];
    if (!nA || !nB) {
      return { is3D: false, dx: 0, dy: 0, dz: 1, L: Math.max(0.1, m.L || 1), ux: 0, uy: 0, uz: 1 };
    }
    var is3D = is3DNodes(nA, nB);
    var dx = (nB.x || 0) - (nA.x || 0);
    var dy = is3D ? ((nB.y || 0) - (nA.y || 0)) : 0;
    var dz = is3D ? ((nB.z || 0) - (nA.z || 0)) : ((nB.y || 0) - (nA.y || 0));
    var L = Math.hypot(dx, dy, dz);
    if (!(L > 1e-9)) {
      L = Math.max(0.1, m.L || 1);
      return { is3D: is3D, dx: 0, dy: 0, dz: L, L: L, ux: 0, uy: 0, uz: 1 };
    }
    return { is3D: is3D, dx: dx, dy: dy, dz: dz, L: L, ux: dx / L, uy: dy / L, uz: dz / L };
  }

  function classifyKind(m, vec) {
    if (m.manualKind === "col" || m.manualKind === "beam" || m.manualKind === "brace") {
      return m.manualKind;
    }
    var az = Math.abs(vec.uz);
    if (az >= 0.707) { return "col"; }
    if (az <= 0.15) { return "beam"; }
    return "brace";
  }

  function isSteelMat(matObj) {
    if (!matObj) { return false; }
    var nm = String(matObj.name || matObj.label || matObj.id || "").toUpperCase();
    if (/^Q[234]\d{2}|STEEL|钢/.test(nm)) { return true; }
    if (/^C\d{2}|CONC|混凝/.test(nm)) { return false; }
    return (matObj.E || 0) >= 1.5e8;
  }

  function sectionInertia3D(sec) {
    if (!sec) { return { Iz: 1e-4, Iy: 1e-4 }; }
    var Iz = Number(sec.Iz || sec.I || 0);
    var Iy = Number(sec.Iy || 0);
    if (Iz > 0 && Iy > 0) { return { Iz: Iz, Iy: Iy }; }
    var shape = sec.shape || sec.type || "rect";
    if (shape === "circle" && sec.d > 0) {
      var Ic = Math.PI * Math.pow(sec.d, 4) / 64;
      return { Iz: Iz || Ic, Iy: Iy || Ic };
    }
    if (shape === "pipe" && sec.d > 0) {
      var di = Math.max(0, sec.d - 2 * (sec.t || sec.tw || 0.01));
      var Ip = Math.PI * (Math.pow(sec.d, 4) - Math.pow(di, 4)) / 64;
      return { Iz: Iz || Ip, Iy: Iy || Ip };
    }
    if ((shape === "I" || shape === "H" || shape === "i") && sec.h > 0 && sec.b > 0) {
      var h = sec.h, b = sec.b, tw = sec.tw || 0.01, tf = sec.tf || 0.015;
      var hw = Math.max(0, h - 2 * tf);
      var Iiz = (b * Math.pow(h, 3) - (b - tw) * Math.pow(hw, 3)) / 12;
      var Iiy = (2 * tf * Math.pow(b, 3) + hw * Math.pow(tw, 3)) / 12;
      return { Iz: Iz || Iiz, Iy: Iy || Iiy };
    }
    if (shape === "box" && sec.h > 0 && sec.b > 0) {
      var hb = sec.h, bb = sec.b, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || 0.01;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      var Ibz = (bb * Math.pow(hb, 3) - bi * Math.pow(hi, 3)) / 12;
      var Iby = (hb * Math.pow(bb, 3) - hi * Math.pow(bi, 3)) / 12;
      return { Iz: Iz || Ibz, Iy: Iy || Iby };
    }
    var br = sec.b || 0.3, hr = sec.h || 0.4;
    return {
      Iz: Iz || (br * Math.pow(hr, 3) / 12),
      Iy: Iy || (hr * Math.pow(br, 3) / 12)
    };
  }

  /* ---------------- 1. 拓扑上下文构建与缓存 ---------------- */

  function buildTopologyContext(model, nodesMap, memMat, memSec) {
    var nMap = nodesMap || {};
    if (!nodesMap && model && Array.isArray(model.nodes)) {
      for (var ni = 0; ni < model.nodes.length; ni++) {
        nMap[model.nodes[ni].id] = model.nodes[ni];
      }
    }
    var adj = {};
    var memInfo = {};
    var members = (model && Array.isArray(model.members)) ? model.members : [];
    for (var i = 0; i < members.length; i++) {
      var m = members[i];
      if (!m) { continue; }
      var vec = getMemberVector(m, nMap);
      var kind = classifyKind(m, vec);
      var matObj = memMat && memMat[m.id];
      var secObj = memSec && memSec[m.id];
      memInfo[m.id] = {
        m: m,
        vec: vec,
        kind: kind,
        isSteel: isSteelMat(matObj),
        E: (matObj && matObj.E > 0) ? matObj.E : (isSteelMat(matObj) ? 2.06e8 : 3.0e7),
        I: sectionInertia3D(secObj)
      };
      if (!adj[m.a]) { adj[m.a] = []; }
      if (!adj[m.b]) { adj[m.b] = []; }
      adj[m.a].push(m);
      adj[m.b].push(m);
    }

    // 识别水平楼板与刚性楼板隔板节点（楼板平面内提供双向侧向不动点约束）
    var slabNodes = {};
    var areas = (model && Array.isArray(model.areas)) ? model.areas : [];
    for (var ai = 0; ai < areas.length; ai++) {
      var ar = areas[ai];
      var nids = ar && (ar.nodes || ar.nodeIds);
      if (!Array.isArray(nids) || nids.length < 3) { continue; }
      var zMin = Infinity, zMax = -Infinity, has3D = true;
      for (var k = 0; k < nids.length; k++) {
        var nd = nMap[nids[k]];
        if (!nd || !isFinite(nd.z)) { has3D = false; break; }
        if (nd.z < zMin) { zMin = nd.z; }
        if (nd.z > zMax) { zMax = nd.z; }
      }
      if (has3D && (zMax - zMin) <= SLAB_FLAT_TOL) {
        for (var k2 = 0; k2 < nids.length; k2++) {
          slabNodes[nids[k2]] = true;
        }
      }
    }
    var diaphragms = (model && Array.isArray(model.rigidDiaphragms)) ? model.rigidDiaphragms : [];
    for (var di = 0; di < diaphragms.length; di++) {
      var dg = diaphragms[di];
      var dnids = dg && (dg.nodes || dg.nodeIds);
      if (!Array.isArray(dnids)) { continue; }
      for (var dk = 0; dk < dnids.length; dk++) {
        slabNodes[dnids[dk]] = true;
      }
    }
    for (var nk in nMap) {
      if (Object.prototype.hasOwnProperty.call(nMap, nk)) {
        var nd0 = nMap[nk];
        if (nd0 && (nd0.diaphragmId != null || nd0.rigidDiaphragm)) {
          slabNodes[nd0.id] = true;
        }
      }
    }

    return {
      model: model,
      nodesMap: nMap,
      adj: adj,
      memInfo: memInfo,
      slabNodes: slabNodes,
      unbracedCache: {}
    };
  }

  // 计算柱的两个局部弯曲主轴方向向量（强轴弯曲平面 eX，弱轴弯曲平面 eY）
  function getColumnPrincipalAxes(m, vec) {
    // 统一将柱轴向量定向为向上 (uz >= 0)
    var sgn = (vec.uz < -1e-9) ? -1 : 1;
    var e1 = { x: vec.ux * sgn, y: vec.uy * sgn, z: vec.uz * sgn };
    if (!vec.is3D) {
      // 2D (X-Z 平面)：面内法向 eX 垂直于 e1
      return {
        is3D: false,
        e1: e1,
        eX: { x: e1.z, y: 0, z: -e1.x },
        eY: { x: 0, y: 1, z: 0 }
      };
    }
    // 3D：以整体 X 作为基准正交化得到 eX，再用 e1 × eX 得到 eY
    var ref = (Math.abs(e1.x) < 0.9) ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    var dot = ref.x * e1.x + ref.y * e1.y + ref.z * e1.z;
    var ex = { x: ref.x - dot * e1.x, y: ref.y - dot * e1.y, z: ref.z - dot * e1.z };
    var exL = Math.hypot(ex.x, ex.y, ex.z) || 1;
    ex.x /= exL; ex.y /= exL; ex.z /= exL;
    var ey = {
      x: e1.y * ex.z - e1.z * ex.y,
      y: e1.z * ex.x - e1.x * ex.z,
      z: e1.x * ex.y - e1.y * ex.x
    };
    var eyL = Math.hypot(ey.x, ey.y, ey.z) || 1;
    ey.x /= eyL; ey.y /= eyL; ey.z /= eyL;

    // 考虑杆件截面绕轴转角 beta / rotAngle（弧度或角度兼容：绝对值 > 2π 视为角度）
    var ang = Number(m.beta || m.rotAngle || 0);
    if (isFinite(ang) && Math.abs(ang) > 1e-6) {
      if (Math.abs(ang) > 2 * Math.PI + 1e-3) { ang = ang * Math.PI / 180; }
      var ca = Math.cos(ang), sa = Math.sin(ang);
      var rx = {
        x: ex.x * ca + ey.x * sa,
        y: ex.y * ca + ey.y * sa,
        z: ex.z * ca + ey.z * sa
      };
      var ry = {
        x: -ex.x * sa + ey.x * ca,
        y: -ex.y * sa + ey.y * ca,
        z: -ex.z * sa + ey.z * ca
      };
      ex = rx; ey = ry;
    }
    return { is3D: true, e1: e1, eX: ex, eY: ey };
  }

  function hasTranslationalSupportInDir(bc, dirVec, is3D) {
    if (!bc) { return false; }
    if (!is3D) {
      return !!(bc.ux && Math.abs(dirVec.x) >= 0.3) || !!(bc.uz && Math.abs(dirVec.z) >= 0.3);
    }
    return !!(
      (bc.ux && Math.abs(dirVec.x) >= 0.3) ||
      (bc.uy && Math.abs(dirVec.y) >= 0.3) ||
      (bc.uz && Math.abs(dirVec.z) >= 0.3)
    );
  }

  function isFreeCantileverMember(om, nearNid, ctx) {
    var farNid = (om.a === nearNid) ? om.b : om.a;
    var farAdj = ctx.adj[farNid] || [];
    if (farAdj.length > 1) { return false; }
    if (ctx.slabNodes[farNid]) { return false; }
    var farNd = ctx.nodesMap[farNid];
    var farBc = (farNd && farNd.bc) || {};
    if (farBc.ux || farBc.uy || farBc.uz) { return false; }
    return true;
  }

  // 判断节点 nid 在主轴方向 dirVec 上是否存在有效侧向不动点支撑
  function checkNodeRestraintInDir(nid, dirVec, colChainMap, is3D, ctx) {
    var nd = ctx.nodesMap[nid];
    var bc = (nd && nd.bc) || {};
    if (hasTranslationalSupportInDir(bc, dirVec, is3D)) {
      return { restrained: true, reason: "支座平动约束", bySupport: true, bySlab: false, byMember: false };
    }
    if (is3D && ctx.slabNodes[nid]) {
      return { restrained: true, reason: "楼板/刚性隔板", bySupport: false, bySlab: true, byMember: false };
    }
    var adj = ctx.adj[nid] || [];
    for (var i = 0; i < adj.length; i++) {
      var om = adj[i];
      if (colChainMap[om.id]) { continue; }
      var info = ctx.memInfo[om.id];
      if (!info) { continue; }
      if (info.kind !== "beam" && info.kind !== "brace") { continue; }
      if (isFreeCantileverMember(om, nid, ctx)) { continue; }
      var proj = Math.abs(info.vec.ux * dirVec.x + info.vec.uy * dirVec.y + info.vec.uz * dirVec.z);
      if (proj >= DIR_PROJ_MIN) {
        return {
          restrained: true,
          reason: info.kind === "brace" ? "方向斜撑拉结" : "方向框架梁拉结",
          bySupport: false,
          bySlab: false,
          byMember: true,
          memberId: om.id
        };
      }
    }
    return { restrained: false, reason: "", bySupport: false, bySlab: false, byMember: false };
  }

  function findContinuingCollinearCol(curNid, refVec, isSteelRef, visitedMap, ctx) {
    var adj = ctx.adj[curNid] || [];
    var best = null;
    var bestCos = COLINEAR_COS_MIN;
    for (var i = 0; i < adj.length; i++) {
      var om = adj[i];
      if (visitedMap[om.id]) { continue; }
      var info = ctx.memInfo[om.id];
      if (!info || info.kind !== "col") { continue; }
      // 跨材质不合并（如钢柱接混凝土柱）
      if (info.isSteel !== isSteelRef) { continue; }
      var cosA = Math.abs(info.vec.ux * refVec.ux + info.vec.uy * refVec.uy + info.vec.uz * refVec.uz);
      if (cosA >= bestCos) {
        bestCos = cosA;
        best = om;
      }
    }
    return best;
  }

  function traceAxisUnbraced(m, dirVec, is3D, ctx) {
    var info0 = ctx.memInfo[m.id] || { vec: getMemberVector(m, ctx.nodesMap), isSteel: false };
    var nA = ctx.nodesMap[m.a], nB = ctx.nodesMap[m.b];
    var zA = is3D ? (nA ? nA.z : 0) : (nA ? (nA.y || 0) : 0);
    var zB = is3D ? (nB ? nB.z : 0) : (nB ? (nB.y || 0) : 0);
    var botNodeId = (zA <= zB) ? m.a : m.b;
    var topNodeId = (zA <= zB) ? m.b : m.a;
    var botSeg = m, topSeg = m;

    var visited = {};
    visited[m.id] = true;
    var chainIds = [m.id];
    var totalLu = info0.vec.L;

    // 向柱底方向追踪
    var botRest = checkNodeRestraintInDir(botNodeId, dirVec, visited, is3D, ctx);
    var botFree = false;
    var hops = 0;
    while (!botRest.restrained && hops < MAX_CHAIN_HOPS) {
      var nextDown = findContinuingCollinearCol(botNodeId, info0.vec, info0.isSteel, visited, ctx);
      if (!nextDown) {
        botFree = true;
        botRest = { restrained: false, reason: "自由端（无侧向拉结）", bySupport: false, bySlab: false, byMember: false };
        break;
      }
      visited[nextDown.id] = true;
      chainIds.unshift(nextDown.id);
      totalLu += ctx.memInfo[nextDown.id].vec.L;
      botSeg = nextDown;
      botNodeId = (nextDown.a === botNodeId) ? nextDown.b : nextDown.a;
      botRest = checkNodeRestraintInDir(botNodeId, dirVec, visited, is3D, ctx);
      hops++;
    }

    // 向柱顶方向追踪
    var topRest = checkNodeRestraintInDir(topNodeId, dirVec, visited, is3D, ctx);
    var topFree = false;
    hops = 0;
    while (!topRest.restrained && hops < MAX_CHAIN_HOPS) {
      var nextUp = findContinuingCollinearCol(topNodeId, info0.vec, info0.isSteel, visited, ctx);
      if (!nextUp) {
        topFree = true;
        topRest = { restrained: false, reason: "自由端（无侧向拉结）", bySupport: false, bySlab: false, byMember: false };
        break;
      }
      visited[nextUp.id] = true;
      chainIds.push(nextUp.id);
      totalLu += ctx.memInfo[nextUp.id].vec.L;
      topSeg = nextUp;
      topNodeId = (nextUp.a === topNodeId) ? nextUp.b : nextUp.a;
      topRest = checkNodeRestraintInDir(topNodeId, dirVec, visited, is3D, ctx);
      hops++;
    }

    var botSegRel = (botSeg.a === botNodeId) ? !!botSeg.relStart : !!botSeg.relEnd;
    var topSegRel = (topSeg.a === topNodeId) ? !!topSeg.relStart : !!topSeg.relEnd;

    return {
      Lu: totalLu,
      chainIds: chainIds,
      isMerged: chainIds.length > 1,
      botNodeId: botNodeId,
      topNodeId: topNodeId,
      botSegId: botSeg.id,
      topSegId: topSeg.id,
      botColRel: botSegRel,
      topColRel: topSegRel,
      botReason: botRest.reason,
      topReason: topRest.reason,
      botBySupport: !!botRest.bySupport,
      topBySupport: !!topRest.bySupport,
      botFree: botFree,
      topFree: topFree,
      dirVec: dirVec
    };
  }

  /**
   * 双向独立搜索构件的无支撑长度（LuX, LuY）
   */
  function searchUnbracedLengths(m, ctx) {
    if (!m || !ctx || !ctx.nodesMap) {
      var L0 = Math.max(0.1, (m && m.L) || 4.0);
      return {
        is3D: false,
        segL: L0,
        x: { Lu: L0, chainIds: m ? [m.id] : [], isMerged: false, botFree: false, topFree: false, botReason: "默认", topReason: "默认" },
        y: { Lu: L0, chainIds: m ? [m.id] : [], isMerged: false, botFree: false, topFree: false, botReason: "默认", topReason: "默认" }
      };
    }
    if (ctx.unbracedCache[m.id]) {
      return ctx.unbracedCache[m.id];
    }
    var info = ctx.memInfo[m.id] || { vec: getMemberVector(m, ctx.nodesMap) };
    var axes = getColumnPrincipalAxes(m, info.vec);
    var resX = traceAxisUnbraced(m, axes.eX, axes.is3D, ctx);
    var resY;
    if (!axes.is3D) {
      // 2D 平面模型无面外梁，面外无支撑长度默认取该柱面内单段/无支撑长度
      resY = {
        Lu: info.vec.L,
        chainIds: [m.id],
        isMerged: false,
        botNodeId: resX.botNodeId,
        topNodeId: resX.topNodeId,
        botSegId: m.id,
        topSegId: m.id,
        botColRel: false,
        topColRel: false,
        botReason: "2D面外默认支承",
        topReason: "2D面外默认支承",
        botBySupport: resX.botBySupport,
        topBySupport: resX.topBySupport,
        botFree: false,
        topFree: false,
        dirVec: axes.eY
      };
    } else {
      resY = traceAxisUnbraced(m, axes.eY, true, ctx);
    }
    var out = {
      is3D: axes.is3D,
      segL: info.vec.L,
      axes: axes,
      x: resX,
      y: resY
    };
    ctx.unbracedCache[m.id] = out;
    return out;
  }

  /* ---------------- 2A. 混凝土柱计算长度算法（GB 50010-2010/2020 §6.2.20） ---------------- */

  function computeConcreteEffectiveLength(m, ctx, opts, overrides) {
    opts = opts || {};
    overrides = overrides || {};
    var L = Math.max(0.1, (m && m.L) || 4.0);
    var topo = searchUnbracedLengths(m, ctx);
    var LuX = topo.x.Lu;
    var LuY = topo.y.Lu;

    var hasManX = (overrides.l0FactorX != null && overrides.l0FactorX > 0);
    var hasManY = (overrides.l0FactorY != null && overrides.l0FactorY > 0);
    var hasManSingle = (overrides.l0Factor != null && overrides.l0Factor > 0);
    if (hasManX || hasManY || hasManSingle) {
      var muXM = hasManX ? overrides.l0FactorX : overrides.l0Factor;
      var muYM = hasManY ? overrides.l0FactorY : overrides.l0Factor;
      // 手动覆写系数直接乘当前柱段几何长度 L（保持与计算书输入框 l0/L 语义完全一致）
      var l0xM = muXM * L;
      var l0yM = muYM * L;
      return {
        material: "conc",
        codeRef: "GB 50010 §6.2.20（手动覆写）",
        manual: true,
        mechanism: false,
        segL: L,
        LuX: LuX, LuY: LuY,
        chainX: topo.x.chainIds, chainY: topo.y.chainIds,
        mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
        muX: muXM, muY: muYM,
        l0x: l0xM, l0y: l0yM,
        l0Max: Math.max(l0xM, l0yM),
        effFactorX: l0xM / L, effFactorY: l0yM / L,
        topo: topo,
        note: "采用用户手动覆写计算长度系数 l0x=" + l0xM.toFixed(2) + "m、l0y=" + l0yM.toFixed(2) + "m"
      };
    }

    var isNonSway = (opts.swayMode === "nonsway");
    function calcAxisMuConc(axRes, is3D) {
      if ((axRes.topFree && !axRes.botFree) || (axRes.botFree && !axRes.topFree)) {
        return { mu: 2.0, tag: "悬臂自由端 (μ=2.00)" };
      }
      if (axRes.botBySupport) {
        var botNd = ctx && ctx.nodesMap && ctx.nodesMap[axRes.botNodeId];
        var bc = (botNd && botNd.bc) || {};
        var rotFix = is3D ? !!(bc.rx || bc.ry) : !!(bc.rz || bc.ry);
        if (rotFix && !axRes.botColRel) {
          return { mu: 1.0, tag: "底层刚接柱脚 (GB50010 表6.2.20-2, μ=1.00)" };
        }
        return { mu: 1.25, tag: "底层铰接柱脚 (μ=1.25)" };
      }
      if (isNonSway) {
        return { mu: 1.0, tag: "无侧移框架柱 (μ=1.00)" };
      }
      return { mu: 1.25, tag: "现浇其余各层框架柱 (GB50010 表6.2.20-2, μ=1.25)" };
    }

    var rx = calcAxisMuConc(topo.x, topo.is3D);
    var ry = topo.is3D ? calcAxisMuConc(topo.y, true) : { mu: rx.mu, tag: "2D面外同面内系数" };
    var l0x = rx.mu * LuX;
    var l0y = ry.mu * LuY;

    var notes = [];
    if (topo.x.isMerged) {
      notes.push("X向穿透打断合并" + topo.x.chainIds.length + "段（Lu,x=" + LuX.toFixed(2) + "m：" + topo.x.botReason + "→" + topo.x.topReason + "）");
    }
    if (topo.is3D && topo.y.isMerged) {
      notes.push("Y向穿透打断合并" + topo.y.chainIds.length + "段（Lu,y=" + LuY.toFixed(2) + "m：" + topo.y.botReason + "→" + topo.y.topReason + "）");
    }
    if (!notes.length) {
      notes.push("X向：" + rx.tag + (topo.is3D ? ("；Y向：" + ry.tag) : ""));
    }

    return {
      material: "conc",
      codeRef: "GB 50010-2010 §6.2.20",
      manual: false,
      mechanism: false,
      segL: L,
      LuX: LuX, LuY: LuY,
      chainX: topo.x.chainIds, chainY: topo.y.chainIds,
      mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
      muX: rx.mu, muY: ry.mu,
      l0x: l0x, l0y: l0y,
      l0Max: Math.max(l0x, l0y),
      effFactorX: l0x / L, effFactorY: l0y / L,
      topo: topo,
      note: notes.join("；")
    };
  }

  /* ---------------- 2B. 钢框架柱计算长度算法（GB 50017-2017 §8.3.1 & 附录E） ---------------- */

  function solveMuNonSway(K1, K2) {
    K1 = Math.max(0, Math.min(isFinite(K1) ? K1 : 0, 1e4));
    K2 = Math.max(0, Math.min(isFinite(K2) ? K2 : 0, 1e4));
    if (K1 < 1e-6 && K2 < 1e-6) { return 1.0; }
    var lo = Math.PI + 1e-7, hi = 2 * Math.PI - 1e-7;
    for (var it = 0; it < 60; it++) {
      var mid = 0.5 * (lo + hi);
      var sn = Math.sin(mid), cs = Math.cos(mid);
      var f = 4 * K1 * K2 * (2 * (1 - cs) - mid * sn) + 2 * (K1 + K2) * mid * (sn - mid * cs) + mid * mid * mid * sn;
      if (f > 0) { lo = mid; } else { hi = mid; }
    }
    return Math.PI / (0.5 * (lo + hi));
  }

  function solveMuSway(K1, K2) {
    K1 = Math.max(0, Math.min(isFinite(K1) ? K1 : 0, 1e4));
    K2 = Math.max(0, Math.min(isFinite(K2) ? K2 : 0, 1e4));
    if (K1 < 1e-6 && K2 < 1e-6) { return 99.0; }
    var lo = 1e-7, hi = Math.PI - 1e-7;
    for (var it = 0; it < 60; it++) {
      var mid = 0.5 * (lo + hi);
      var f = (36 * K1 * K2 - mid * mid) * Math.sin(mid) + 6 * (K1 + K2) * mid * Math.cos(mid);
      if (f > 0) { lo = mid; } else { hi = mid; }
    }
    return Math.PI / (0.5 * (lo + hi));
  }

  function computeSteelEffectiveLength(m, ctx, swayMode, overrides) {
    overrides = overrides || {};
    var L = Math.max(0.1, (m && m.L) || 4.0);
    var mode = overrides.swayMode || swayMode || "sway";
    var isSway = (mode !== "nonsway");
    var topo = searchUnbracedLengths(m, ctx);
    var LuX = topo.x.Lu;
    var LuY = topo.y.Lu;

    var hasMan = (overrides.l0Factor != null && overrides.l0Factor > 0 && Math.abs(overrides.l0Factor - 1.0) > 1e-6) ||
                 (overrides.l0FactorX != null && overrides.l0FactorX > 0) ||
                 (overrides.l0FactorY != null && overrides.l0FactorY > 0);
    if (hasMan) {
      var muXM = overrides.l0FactorX || overrides.l0Factor || 1.0;
      var muYM = overrides.l0FactorY || overrides.l0Factor || 1.0;
      return {
        material: "steel",
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: isSway ? "有侧移框架（手动覆盖）" : "无侧移框架（手动覆盖）",
        manual: true, mechanism: false,
        segL: L, LuX: LuX, LuY: LuY,
        chainX: topo.x.chainIds, chainY: topo.y.chainIds,
        mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: muXM, muY: muYM, l0x: muXM * L, l0y: muYM * L,
        topo: topo,
        note: "采用用户手动覆写计算长度系数 μx=" + muXM.toFixed(2) + "、μy=" + muYM.toFixed(2)
      };
    }

    if (!m || !ctx || !ctx.nodesMap || !ctx.nodesMap[m.a] || !ctx.nodesMap[m.b]) {
      var defMu = isSway ? 1.25 : 0.80;
      return {
        material: "steel",
        swayMode: isSway ? "sway" : "nonsway",
        swayLabel: isSway ? "有侧移框架（GB50017 表E.0.2）" : "无侧移框架（GB50017 表E.0.1）",
        manual: false, mechanism: false,
        segL: L, LuX: L, LuY: L,
        chainX: m ? [m.id] : [], chainY: m ? [m.id] : [],
        mergedX: false, mergedY: false,
        K1x: null, K2x: null, K1y: null, K2y: null,
        muX: defMu, muY: defMu, l0x: defMu * L, l0y: defMu * L,
        topo: topo,
        note: "缺少拓扑上下文，按常规钢框架柱估算 μ=" + defMu.toFixed(2)
      };
    }

    var is3D = topo.is3D;

    // 在某个真实支撑端点 nid 处，沿指定主轴平面（axisKey: "x" | "y"）计算梁柱线刚度比 K
    function calcAxisEndK(nid, axisKey, axRes, isColRelHere, isBottom) {
      if (isColRelHere) {
        return { K: 0, fixNote: "柱端铰接 (K=0)" };
      }
      var dirVec = axRes.dirVec;
      var nd = ctx.nodesMap[nid];
      var bc = (nd && nd.bc) || {};
      var adj = ctx.adj[nid] || [];
      var chainSet = {};
      for (var ci = 0; ci < axRes.chainIds.length; ci++) { chainSet[axRes.chainIds[ci]] = true; }

      var sumCol = 0;
      var sumBeam = 0;
      var otherColCnt = 0;

      // 1) 本柱链的线刚度严格按真实无支撑长度 Lu 计算（而非打断后的短子段长度）
      var selfInfo = ctx.memInfo[m.id];
      var selfI = (axisKey === "x") ? selfInfo.I.Iz : selfInfo.I.Iy;
      sumCol += selfInfo.E * selfI / Math.max(0.1, axRes.Lu);

      // 2) 节点处相连的其他柱（相邻楼层柱）与同平面刚接梁
      for (var i = 0; i < adj.length; i++) {
        var om = adj[i];
        if (chainSet[om.id]) { continue; }
        var oInfo = ctx.memInfo[om.id];
        if (!oInfo) { continue; }
        var nearRel = (om.a === nid) ? !!om.relStart : !!om.relEnd;
        var farRel  = (om.a === nid) ? !!om.relEnd   : !!om.relStart;
        var farNid  = (om.a === nid) ? om.b : om.a;
        var farNd   = ctx.nodesMap[farNid];
        var farBc   = (farNd && farNd.bc) || {};

        if (oInfo.kind === "col") {
          otherColCnt++;
          if (!nearRel) {
            // 相邻柱也按其自身真实无支撑长度计算线刚度，避免相邻柱被打断后刚度虚高
            var oTopo = searchUnbracedLengths(om, ctx);
            var oLu = (axisKey === "x") ? oTopo.x.Lu : oTopo.y.Lu;
            var oI = (axisKey === "x") ? oInfo.I.Iz : oInfo.I.Iy;
            sumCol += oInfo.E * oI / Math.max(0.1, oLu);
          }
        } else if (oInfo.kind === "beam") {
          // 梁近端铰接：仅提供侧向不动点（已在 Stage 1 生效），对节点抗转刚度 K 贡献为 0
          if (nearRel) { continue; }
          var etaB = 1.0;
          var farAdj = ctx.adj[farNid] || [];
          var farRotFix = is3D ? !!(farBc.rx || farBc.ry) : !!(farBc.rz || farBc.ry);
          var farPinSup = !farRotFix && !!(farBc.ux || farBc.uy || farBc.uz) && farAdj.length === 1;
          if (farRel || farPinSup) {
            etaB = isSway ? 0.5 : 1.5;
          } else if (farRotFix && farAdj.length === 1) {
            etaB = isSway ? (2 / 3) : 2.0;
          }
          var kb = etaB * oInfo.E * oInfo.I.Iz / Math.max(0.1, oInfo.vec.L);
          if (is3D) {
            var proj = oInfo.vec.ux * dirVec.x + oInfo.vec.uy * dirVec.y + oInfo.vec.uz * dirVec.z;
            sumBeam += kb * proj * proj;
          } else {
            sumBeam += kb;
          }
        }
      }

      var K = sumCol > 1e-12 ? (sumBeam / sumCol) : 0;
      var fixNote = "";
      var hasTransSup = !!(bc.ux || bc.uy || bc.uz);
      // 柱绕强轴弯曲平面 (dirVec≈X) 对应绕 Y 轴转动 ry；弱轴平面 (dirVec≈Y) 对应绕 X 轴转动 rx
      var rotFix;
      if (!is3D) {
        rotFix = !!(bc.rz || bc.ry);
      } else {
        rotFix = (Math.abs(dirVec.x) >= Math.abs(dirVec.y)) ? !!bc.ry : !!bc.rx;
      }
      if (rotFix) {
        K = Math.max(K, 10.0);
        fixNote = isBottom ? "刚接柱脚 (K2=10)" : "刚接支座 (K1=10)";
      } else if (hasTransSup && otherColCnt === 0 && sumBeam < 1e-9) {
        K = 0;
        fixNote = isBottom ? "铰接柱脚 (K2=0)" : "铰接支座 (K1=0)";
      }
      return { K: K, fixNote: fixNote };
    }

    var topKx = calcAxisEndK(topo.x.topNodeId, "x", topo.x, topo.x.topColRel, false);
    var botKx = calcAxisEndK(topo.x.botNodeId, "x", topo.x, topo.x.botColRel, true);
    var K1x = topKx.K, K2x = botKx.K;

    var K1y = null, K2y = null, topKy = null, botKy = null;
    if (is3D) {
      topKy = calcAxisEndK(topo.y.topNodeId, "y", topo.y, topo.y.topColRel, false);
      botKy = calcAxisEndK(topo.y.botNodeId, "y", topo.y, topo.y.botColRel, true);
      K1y = topKy.K; K2y = botKy.K;
    }

    function solveAxisMuSteel(K1, K2, axRes) {
      // 悬臂钢柱（一端自由端 + 另一端非铰接刚接）精确取 μ = 2.0
      if ((axRes.topFree && !axRes.botFree && K2 > 1e-6) || (axRes.botFree && !axRes.topFree && K1 > 1e-6)) {
        return { mu: 2.0, mech: false, note: "悬臂自由端按固定-自由柱取 μ=2.00" };
      }
      if (isSway && K1 < 1e-6 && K2 < 1e-6) {
        return { mu: 2.0, mech: true, note: "有侧移状态下两端 K1=K2=0（几何可变）" };
      }
      return { mu: isSway ? solveMuSway(K1, K2) : solveMuNonSway(K1, K2), mech: false, note: "" };
    }

    var sx = solveAxisMuSteel(K1x, K2x, topo.x);
    var sy = is3D
      ? solveAxisMuSteel(K1y, K2y, topo.y)
      : { mu: 1.0, mech: false, note: "2D 模型面外默认按楼层侧向支承取 μy=1.00" };

    var notes = [];
    if (topo.x.isMerged) {
      notes.push("X向穿透打断合并" + topo.x.chainIds.length + "段（Lu,x=" + LuX.toFixed(2) + "m）");
    }
    if (is3D && topo.y.isMerged) {
      notes.push("Y向穿透打断合并" + topo.y.chainIds.length + "段（Lu,y=" + LuY.toFixed(2) + "m）");
    }
    if (botKx.fixNote) { notes.push("下端：" + botKx.fixNote); }
    if (topKx.fixNote) { notes.push("上端：" + topKx.fixNote); }
    if (sx.note) { notes.push("X向：" + sx.note); }
    if (sy.note) { notes.push("Y向：" + sy.note); }
    if (sx.mech || sy.mech) {
      notes.push("⚠ 检测到有侧移状态下某主轴两端 K1=K2=0（几何可变），请增设框架梁或支撑！");
    }

    return {
      material: "steel",
      swayMode: isSway ? "sway" : "nonsway",
      swayLabel: isSway ? "有侧移框架（GB 50017 表E.0.2）" : "无侧移 / 强支撑框架（GB 50017 表E.0.1）",
      manual: false,
      mechanism: !!(sx.mech || sy.mech),
      segL: L,
      LuX: LuX, LuY: LuY,
      chainX: topo.x.chainIds, chainY: topo.y.chainIds,
      mergedX: topo.x.isMerged, mergedY: topo.y.isMerged,
      K1x: K1x, K2x: K2x, K1y: K1y, K2y: K2y,
      muX: sx.mu, muY: sy.mu,
      l0x: sx.mu * LuX, l0y: sy.mu * LuY,
      topo: topo,
      note: notes.join("；") || "按双向独立无支撑长度 Lu 与真实支撑端梁柱线刚度比 K1/K2 精确求解附录E超越方程"
    };
  }

  /**
   * 统一分发入口：按材质自动路由至混凝土或钢结构计算长度算法
   */
  function computeMemberEffectiveLength(m, ctx, opts, overrides) {
    opts = opts || {};
    var matType = opts.materialType;
    if (!matType && ctx && m && ctx.memInfo[m.id]) {
      matType = ctx.memInfo[m.id].isSteel ? "steel" : "conc";
    }
    if (matType === "steel") {
      return computeSteelEffectiveLength(m, ctx, opts.steelSwayMode || opts.swayMode || "sway", overrides);
    }
    return computeConcreteEffectiveLength(m, ctx, opts, overrides);
  }

  var api = {
    buildTopologyContext: buildTopologyContext,
    searchUnbracedLengths: searchUnbracedLengths,
    solveMuNonSway: solveMuNonSway,
    solveMuSway: solveMuSway,
    computeConcreteEffectiveLength: computeConcreteEffectiveLength,
    computeSteelEffectiveLength: computeSteelEffectiveLength,
    computeMemberEffectiveLength: computeMemberEffectiveLength
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.FrameEffectiveLength = api;
})(typeof self !== "undefined" ? self : (typeof window !== "undefined" ? window : this));
