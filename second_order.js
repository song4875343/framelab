/**
 * FrameLab 二阶弹性分析与直接分析法统一引擎 (second_order.js)
 * -----------------------------------------------------------------------------
 * 参考 PKPM (SATWE / PKPM-Steel) 不细分构件全流程实现，独立于计算长度模块：
 *   1. 阶段一 · 楼层/屋面标高聚类（识别 2D 门式刚架双坡屋脊节点，保证单层门刚 n_s = 1）
 *   2. 阶段二 · 整体初始几何缺陷 -> 按层施加等效假想水平力 H_ni = ±θ0 · G_i（DF1/DF2，GB 50017-2017 §5.2.1）
 *   3. 阶段三 · 刚度矩阵配置（GB 50017 §5.4 / §5.5 不细分默认 EI/EA = 1.0；可选 AISC 刚度折减 eiFactor/eaFactor/τ_b）
 *   4. 阶段四 · 按每个 ULS 组合与假想力方向 (±X，3D 含 ±Y) 独立用应力刚化/柔化矩阵 K_tot = K + K_g(N) 求解 P-Δ
 *   5. 阶段五 · GB 50017-2017 §5.1.6 二阶效应系数 θ_II 与放大系数 B_2 判定 + 收敛性校验
 *   6. 阶段六 · 后处理构件综合缺陷（表 5.2.2: a=1/400, b=1/350, c=1/300, d=1/250）等效弯矩 M_imp = N·e0
 *               与单杆 P-δ 放大系数 B_1 = 1/(1-N/Ncr)，按 §5.5.7-1 / §5.5.7-2 免算 μ/φx/φy
 *
 * 零 DOM 依赖，可同时在浏览器、Web Worker 与 Node.js 无头环境运行。
 */
(function (global) {
  "use strict";

  var STORY_TOL = 0.35; // 楼层标高聚类容差 (m)

  // GB 50017-2017 表 5.2.2 构件综合缺陷代表值 e0 / l（同时等效初弯曲与残余应力）
  var TABLE_522_E0_RATIO = {
    a: 1 / 400,
    b: 1 / 350,
    c: 1 / 300,
    d: 1 / 250
  };

  var METHODS = [
    {
      id: "second_order_elastic",
      codeRef: "GB 50017-2017 §5.4",
      name: "二阶弹性分析法（P-Δ + 假想力 + μx=1.0 保留 φ）",
      stiffnessReduction: false,
      memberImperfection: false,
      notionalForce: true,
      skipInPlanePhi: false,
      directAnalysis: false,
      nsubMin: 1
    },
    {
      id: "direct_elastic",
      codeRef: "GB 50017-2017 §5.5",
      name: "二阶直接分析法（PKPM 不细分 · 假想力 + K+K_g + 表5.2.2后处理 + §5.5.7免μ/φx/φy）",
      stiffnessReduction: false,
      memberImperfection: true,
      notionalForce: true,
      skipInPlanePhi: true,
      directAnalysis: true,
      nsubMin: 1
    }
  ];

  function normalizeMode(raw) {
    if (raw === "second_order_elastic" || raw === "direct_elastic") { return raw; }
    return null;
  }

  function isSecondOrderMode(raw) {
    return normalizeMode(raw) !== null;
  }

  function getMemberDesignRules(mode) {
    var m = normalizeMode(mode);
    if (m === "direct_elastic") {
      return {
        mode: "direct_elastic",
        codeRef: "GB 50017-2017 §5.5",
        muX: 1.0,
        skipInPlanePhi: true,
        directAnalysis: true,
        memberImperfection: true,
        requireSecondOrder: true,
        eiFactor: 1.0,
        eaFactor: 1.0,
        nsubMin: 1,
        swayLabel: "GB 50017 §5.5 直接分析法（PKPM 不细分 · 表5.2.2缺陷+P-δ · 免μ/φx/φy）"
      };
    }
    return {
      mode: "second_order_elastic",
      codeRef: "GB 50017-2017 §5.4",
      muX: 1.0,
      skipInPlanePhi: false,
      directAnalysis: false,
      memberImperfection: false,
      requireSecondOrder: true,
      eiFactor: 1.0,
      eaFactor: 1.0,
      nsubMin: 1,
      swayLabel: "GB 50017 §5.4 二阶弹性法（假想力 + K+K_g + μx=1.0）"
    };
  }

  /**
   * PKPM SATWE 不细分方式：后处理阶段按 GB 50017-2017 表 5.2.2 计算单杆综合缺陷弯矩与 P-δ 放大
   * 任意自洽单位制通用（例如 N/mm/N·mm/MPa/mm⁴ 或 kN/m/kN·m/kPa/m⁴）
   *   - Ncr = π² · E · I / L²
   *   - e0  = (e0/l) · L  （a=1/400, b=1/350, c=1/300, d=1/250）
   *   - Mimp = N · e0     （等效均布荷载 q_eq = 8 N e0 / L² 的跨中弯矩）
   *   - B1   = 1 / (1 - N / Ncr)
   *   - M2   = |M| · B1 + Mimp · B1
   */
  function computeMemberImperfectionPDelta(params) {
    params = params || {};
    var N = Math.max(0, Number(params.N) || 0);
    var M1 = Math.abs(Number(params.M) || 0);
    var L = Math.max(1e-6, Number(params.L) || 1);
    var E = Math.max(1e-6, Number(params.E) || 1);
    var I = Math.max(1e-12, Number(params.I) || 1);
    var cls = String(params.secClass || "b").toLowerCase();
    var e0Ratio = (params.e0Ratio != null && Number(params.e0Ratio) > 0)
      ? Number(params.e0Ratio)
      : (TABLE_522_E0_RATIO[cls] || TABLE_522_E0_RATIO.b);
    var Ncr = (Math.PI * Math.PI * E * I) / (L * L);
    var e0 = e0Ratio * L;
    if (N <= 1e-9) {
      return { N: 0, M1: M1, Mimp: 0, M2: M1, e0: e0, e0Ratio: e0Ratio, Ncr: Ncr, ratio: 0, B1: 1.0, buckled: false };
    }
    var ratio = N / Math.max(Ncr, 1e-12);
    var buckled = ratio >= 0.98;
    var B1 = buckled ? 50.0 : (1.0 / Math.max(1.0 - ratio, 0.02));
    var Mimp = N * e0;
    var M2 = M1 * B1 + Mimp * B1;
    return {
      N: N, M1: M1, Mimp: Mimp, M2: M2,
      e0: e0, e0Ratio: e0Ratio, Ncr: Ncr,
      ratio: ratio, B1: B1, buckled: buckled
    };
  }

  function nodeZ(n) {
    return isFinite(n && n.z) ? Number(n.z) : (isFinite(n && n.y) ? Number(n.y) : 0);
  }

  function nodeY(n, is3D) {
    return (is3D && isFinite(n && n.y)) ? Number(n.y) : 0;
  }

  function detect3DModel(model) {
    var nodes = (model && Array.isArray(model.nodes)) ? model.nodes : [];
    var yMin = Infinity, yMax = -Infinity, hasZ = false;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!n) { continue; }
      if (isFinite(n.z)) { hasZ = true; }
      if (isFinite(n.z) && isFinite(n.y)) {
        var y = Number(n.y);
        if (y < yMin) { yMin = y; }
        if (y > yMax) { yMax = y; }
      }
    }
    return hasZ && isFinite(yMin) && isFinite(yMax) && (yMax - yMin) > STORY_TOL;
  }

  function getMemberEndReleases(m, memReleases) {
    if (!m) { return { rA: false, rB: false }; }
    var rel = (memReleases && memReleases[m.id]) || m.releases || null;
    var rA = !!(m.relStart || m.releaseA || (rel && (rel.startM || rel.startMz || rel.releaseA)));
    var rB = !!(m.relEnd || m.releaseB || (rel && (rel.endM || rel.endMz || rel.releaseB)));
    return { rA: rA, rB: rB };
  }

  function classifyMemberKind(m, nMap, is3D) {
    if (m.manualKind === "col" || m.manualKind === "beam" || m.manualKind === "brace") {
      return m.manualKind;
    }
    if (m.type === "col" || m.type === "beam" || m.type === "brace") {
      return m.type;
    }
    var nA = nMap[m.a], nB = nMap[m.b];
    if (!nA || !nB) { return "beam"; }
    var dx = (Number(nB.x) || 0) - (Number(nA.x) || 0);
    var dy = nodeY(nB, is3D) - nodeY(nA, is3D);
    var dz = nodeZ(nB) - nodeZ(nA);
    var L = Math.hypot(dx, dy, dz) || 1;
    var az = Math.abs(dz / L);
    if (az >= 0.707) { return "col"; }
    if (az <= 0.15) { return "beam"; }
    return "brace";
  }

  function calcAreaPolygonSurface(ar, nMap, is3D) {
    var nids = ar && (ar.nodes || ar.nodeIds);
    if (!Array.isArray(nids) || nids.length < 3) { return { area: 0, zAvg: 0 }; }
    var p0 = nMap[nids[0]];
    if (!p0) { return { area: 0, zAvg: 0 }; }
    var x0 = Number(p0.x) || 0;
    var y0 = nodeY(p0, is3D);
    var z0 = nodeZ(p0);
    var zSum = z0;
    var areaSum = 0;
    for (var i = 1; i < nids.length; i++) {
      var pi = nMap[nids[i]];
      if (pi) { zSum += nodeZ(pi); }
      if (i < nids.length - 1) {
        var p1 = nMap[nids[i]], p2 = nMap[nids[i + 1]];
        if (!p1 || !p2) { continue; }
        var ax = (Number(p1.x) || 0) - x0;
        var ay = nodeY(p1, is3D) - y0;
        var az = nodeZ(p1) - z0;
        var bx = (Number(p2.x) || 0) - x0;
        var by = nodeY(p2, is3D) - y0;
        var bz = nodeZ(p2) - z0;
        var cx = ay * bz - az * by;
        var cy = az * bx - ax * bz;
        var cz = ax * by - ay * bx;
        areaSum += 0.5 * Math.hypot(cx, cy, cz);
      }
    }
    return { area: areaSum, zAvg: zSum / nids.length };
  }

  /**
   * 阶段一：楼层与屋面标高聚类（识别 2D/3D 门式刚架双坡屋脊节点，归并至檐口屋面层）
   */
  function clusterStoryLevels(model, memReleases) {
    var nodes = (model && Array.isArray(model.nodes)) ? model.nodes : [];
    var members = (model && Array.isArray(model.members)) ? model.members : [];
    var is3D = detect3DModel(model);
    var nMap = {};
    var zMin = Infinity;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (!n) { continue; }
      nMap[n.id] = n;
      var z = nodeZ(n);
      if (z < zMin) { zMin = z; }
    }
    if (!isFinite(zMin)) { zMin = 0; }

    // 识别抗侧柱顶节点与摇摆柱，区分常规楼层标高与双坡屋脊节点
    var frameColTopNodes = {};
    var colsMeta = [];
    for (var mi = 0; mi < members.length; mi++) {
      var m = members[mi];
      if (!m) { continue; }
      var kind = classifyMemberKind(m, nMap, is3D);
      if (kind !== "col") { continue; }
      var nA = nMap[m.a], nB = nMap[m.b];
      if (!nA || !nB) { continue; }
      var zA = nodeZ(nA), zB = nodeZ(nB);
      var botId = (zA <= zB) ? m.a : m.b;
      var topId = (zA <= zB) ? m.b : m.a;
      var zBot = Math.min(zA, zB), zTop = Math.max(zA, zB);
      var rels = getMemberEndReleases(m, memReleases);
      var isRocker = (rels.rA && rels.rB);
      if (!isRocker) {
        var botNd = nMap[botId], topNd = nMap[topId];
        var botBc = (botNd && botNd.bc) || {};
        var botRotFix = is3D ? !!(botBc.rx || botBc.ry) : !!(botBc.ry || botBc.rz);
        var botTransSup = !!(botBc.ux || botBc.uy || botBc.uz);
        var botRel = (m.a === botId) ? rels.rA : rels.rB;
        var topRel = (m.a === topId) ? rels.rA : rels.rB;
        if (topRel && (botRel || (botTransSup && !botRotFix))) { isRocker = true; }
      }
      colsMeta.push({ id: m.id, botId: botId, topId: topId, zBot: zBot, zTop: zTop, H: Math.max(0.1, zTop - zBot), isRocker: isRocker });
      if (!isRocker) { frameColTopNodes[topId] = true; }
    }

    // 原始高于基底的标高聚类
    var rawLevels = [];
    for (var ni = 0; ni < nodes.length; ni++) {
      var nd = nodes[ni];
      if (!nd) { continue; }
      var zn = nodeZ(nd);
      if (zn <= zMin + STORY_TOL) { continue; }
      var hit = -1;
      for (var li = 0; li < rawLevels.length; li++) {
        if (Math.abs(rawLevels[li].z - zn) <= STORY_TOL) { hit = li; break; }
      }
      if (hit < 0) {
        hit = rawLevels.length;
        rawLevels.push({ z: zn, nodeIds: [], hasFrameColTop: false });
      }
      rawLevels[hit].nodeIds.push(nd.id);
      if (frameColTopNodes[nd.id]) { rawLevels[hit].hasFrameColTop = true; }
    }
    rawLevels.sort(function (a, b) { return a.z - b.z; });

    // 将顶部屋脊层（无抗侧柱顶，仅双坡梁或屋脊摇摆柱交汇）归并至相邻下层屋面檐口层，
    // 确保单层双坡门式刚架统计总层数 n_s = 1（θ0 = 1/250），假想力施加于檐口不虚增倾覆力矩
    var storyLevels = [];
    var nodeToStory = {};
    for (var ri = 0; ri < rawLevels.length; ri++) {
      var rl = rawLevels[ri];
      var isRidge = (ri > 0 && !rl.hasFrameColTop && ri === rawLevels.length - 1);
      if (isRidge && storyLevels.length > 0) {
        var parent = storyLevels[storyLevels.length - 1];
        parent.ridgeNodeIds = (parent.ridgeNodeIds || []).concat(rl.nodeIds);
        parent.hasRidgeMerged = true;
        parent.zMaxRidge = Math.max(parent.zMaxRidge || parent.z, rl.z);
        for (var rk = 0; rk < rl.nodeIds.length; rk++) {
          nodeToStory[rl.nodeIds[rk]] = storyLevels.length - 1;
        }
      } else {
        var sIdx = storyLevels.length;
        var eaveNids = rl.nodeIds.slice();
        var colTopNids = eaveNids.filter(function (nid) { return !!frameColTopNodes[nid]; });
        storyLevels.push({
          index: sIdx,
          z: rl.z,
          zBot: sIdx === 0 ? zMin : storyLevels[sIdx - 1].z,
          h: Math.max(0.1, rl.z - (sIdx === 0 ? zMin : storyLevels[sIdx - 1].z)),
          nodeIds: eaveNids,
          applyNodeIds: colTopNids.length ? colTopNids : eaveNids,
          ridgeNodeIds: [],
          hasRidgeMerged: false,
          hasFrameColTop: rl.hasFrameColTop
        });
        for (var ek = 0; ek < eaveNids.length; ek++) {
          nodeToStory[eaveNids[ek]] = sIdx;
        }
      }
    }

    // 把柱分配到所属楼层（用于按层统计 GB 50017 §5.1.6 的 θ_II,i）
    for (var ci = 0; ci < colsMeta.length; ci++) {
      var cm = colsMeta[ci];
      var sTop = nodeToStory[cm.topId];
      if (sTop == null) {
        var best = -1, bestD = Infinity;
        for (var si = 0; si < storyLevels.length; si++) {
          var d = Math.abs(storyLevels[si].z - cm.zTop);
          if (d < bestD) { bestD = d; best = si; }
        }
        sTop = best;
      }
      cm.storyIdx = sTop;
    }

    return {
      is3D: is3D,
      zMin: zMin,
      nMap: nMap,
      nStories: Math.max(1, storyLevels.length),
      storyLevels: storyLevels,
      nodeToStory: nodeToStory,
      colsMeta: colsMeta
    };
  }

  function findNearestStoryIdx(z, ctxStory) {
    var lvls = ctxStory.storyLevels;
    if (!lvls.length || z <= ctxStory.zMin + STORY_TOL) { return -1; }
    var best = 0, bestD = Infinity;
    for (var i = 0; i < lvls.length; i++) {
      var d = Math.abs(lvls[i].z - z);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  /**
   * 阶段二：按 GB 50017-2017 §5.2.1 计算默认整体初始侧移角 θ0
   * 式 (5.2.1-1)：θ0 = min(1/250, (1/250) · √(0.2 + 1 / n_s))
   */
  function computeDefaultTheta0(nStories) {
    var ns = Math.max(1, Number(nStories) || 1);
    return Math.min(1 / 250, (1 / 250) * Math.sqrt(0.2 + 1 / ns));
  }

  function resolveNotionalDirs(is3D, opts) {
    if (Array.isArray(opts.notionalDirs) && opts.notionalDirs.length) {
      return opts.notionalDirs.map(function (d) {
        if (typeof d === "string") {
          var s = d.toUpperCase();
          if (s === "-X" || s === "MX") { return { key: "mX", label: "-Hnx", axis: "x", sign: -1 }; }
          if (s === "+Y" || s === "PY") { return { key: "pY", label: "+Hny", axis: "y", sign: 1 }; }
          if (s === "-Y" || s === "MY") { return { key: "mY", label: "-Hny", axis: "y", sign: -1 }; }
          return { key: "pX", label: "+Hnx", axis: "x", sign: 1 };
        }
        if (d === -1) { return { key: "mX", label: "-Hnx", axis: "x", sign: -1 }; }
        if (d === 1) { return { key: "pX", label: "+Hnx", axis: "x", sign: 1 }; }
        return d;
      });
    }
    // 显式指定单一方向 notionalDir = 1 或 -1
    if (opts.notionalDir === 1 || opts.notionalDir === -1) {
      return [opts.notionalDir === -1
        ? { key: "mX", label: "-Hnx", axis: "x", sign: -1 }
        : { key: "pX", label: "+Hnx", axis: "x", sign: 1 }];
    }
    if (opts.singleDir === true) {
      return [{ key: "pX", label: "+Hnx", axis: "x", sign: 1 }];
    }
    // PKPM 默认：2D 自动包络 ±X 双向初始侧移；3D 默认 ±X、±Y 四向（除非显式关闭 bidirectional3D）
    if (is3D && opts.bidirectional3D !== false) {
      return [
        { key: "pX", label: "+Hnx", axis: "x", sign: 1 },
        { key: "mX", label: "-Hnx", axis: "x", sign: -1 },
        { key: "pY", label: "+Hny", axis: "y", sign: 1 },
        { key: "mY", label: "-Hny", axis: "y", sign: -1 }
      ];
    }
    return [
      { key: "pX", label: "+Hnx", axis: "x", sign: 1 },
      { key: "mX", label: "-Hnx", axis: "x", sign: -1 }
    ];
  }

  /**
   * 汇总某个荷载组合下各工况的合并荷载，并按楼层计算净向下重力 G_i 与假想水平力 H_ni
   */
  function mergeComboLoadsAndNotional(model, ctxStory, loadCaseStore, factors, theta0, dirObj) {
    var nMap = ctxStory.nMap;
    var is3D = ctxStory.is3D;
    var lvls = ctxStory.storyLevels;
    var nlOut = {}, mlOut = {}, alOut = {};
    var levelNetFz = new Array(lvls.length);
    for (var lf = 0; lf < lvls.length; lf++) { levelNetFz[lf] = 0; }

    var areaById = {};
    (model.areas || []).forEach(function (ar) {
      if (ar && ar.id != null) { areaById[String(ar.id)] = ar; }
    });
    var memById = {};
    (model.members || []).forEach(function (mb) {
      if (mb && mb.id != null) { memById[String(mb.id)] = mb; }
    });

    Object.keys(factors || {}).forEach(function (cid) {
      var fac = Number(factors[cid]) || 0;
      if (Math.abs(fac) < 1e-9) { return; }
      var b = loadCaseStore && loadCaseStore[cid];
      if (!b) { return; }
      Object.keys(b.nodeLoads || {}).forEach(function (nid) {
        var src = b.nodeLoads[nid];
        if (!src) { return; }
        var dst = nlOut[nid] || (nlOut[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
        var fzVal = (src.fz != null ? src.fz : (!is3D && src.fy != null ? src.fy : 0)) * fac;
        dst.fx += (src.fx || 0) * fac;
        dst.fy += (is3D ? (src.fy || 0) * fac : 0);
        dst.fz += fzVal;
        dst.mx += (src.mx || 0) * fac;
        dst.my += (src.my || 0) * fac;
        dst.mz += (src.mz || 0) * fac;
        var sIdx = ctxStory.nodeToStory[nid];
        if (sIdx != null && sIdx >= 0) {
          levelNetFz[sIdx] += fzVal;
        }
      });
      Object.keys(b.memLoads || {}).forEach(function (mid) {
        var arr = b.memLoads[mid];
        if (!Array.isArray(arr) || !arr.length) { return; }
        var mObj = memById[String(mid)];
        var nA = mObj && nMap[mObj.a], nB = mObj && nMap[mObj.b];
        var zA = nA ? nodeZ(nA) : 0, zB = nB ? nodeZ(nB) : 0;
        var dx = (nA && nB) ? ((Number(nB.x) || 0) - (Number(nA.x) || 0)) : 0;
        var dy = (nA && nB) ? (nodeY(nB, is3D) - nodeY(nA, is3D)) : 0;
        var dz = zB - zA;
        var Lm = (nA && nB) ? Math.hypot(dx, dy, dz) : (mObj ? Math.max(0.1, Number(mObj.L) || 1) : 1);
        var liM = (nA && nB) ? findNearestStoryIdx(0.5 * (zA + zB), ctxStory) : -1;
        var dstA = mlOut[mid] || (mlOut[mid] = []);
        arr.forEach(function (ld) {
          var cp = Object.assign({}, ld);
          if (cp.q != null) { cp.q *= fac; }
          if (cp.q1 != null) { cp.q1 *= fac; }
          if (cp.q2 != null) { cp.q2 *= fac; }
          if (cp.P != null) { cp.P *= fac; }
          dstA.push(cp);
          if (nA && nB && liM >= 0 && Lm > 1e-6) {
            var nz = is3D ? (Math.hypot(dx, dy) / Lm) : (dx / Lm);
            var qInt = cp.type === "udl"
              ? (cp.q * Lm)
              : (cp.type === "trap" ? 0.5 * (cp.q1 + cp.q2) * Math.max(0, (cp.d || 0) - (cp.c || 0)) : (cp.P || 0));
            levelNetFz[liM] += qInt * nz;
          }
        });
      });
      Object.keys(b.areaLoads || {}).forEach(function (aid) {
        var srcA = b.areaLoads[aid];
        if (!srcA) { return; }
        var dstAr = alOut[aid] || (alOut[aid] = { qx: 0, qy: 0, qz: 0 });
        var qzUse = (srcA.qz != null ? Number(srcA.qz) : (!is3D && srcA.qy != null ? Number(srcA.qy) : 0));
        dstAr.qx += (srcA.qx || 0) * fac;
        dstAr.qy += (is3D ? (srcA.qy || 0) * fac : 0);
        dstAr.qz += qzUse * fac;
        var arObj = areaById[String(aid)];
        if (arObj) {
          var aInfo = calcAreaPolygonSurface(arObj, nMap, is3D);
          var liA = findNearestStoryIdx(aInfo.zAvg, ctxStory);
          if (liA >= 0 && aInfo.area > 0 && qzUse !== 0) {
            levelNetFz[liA] += qzUse * fac * aInfo.area;
          }
        }
      });
    });

    // 施加各层假想水平力 H_ni = dir * θ0 * G_i（G_i 为净向下重力荷载，上拔荷载自动抵消）
    var totalVert = 0;
    var Hnotional = 0;
    var storyLoads = [];
    var axisKey = (dirObj && dirObj.axis === "y" && is3D) ? "fy" : "fx";
    var dirSign = (dirObj && dirObj.sign === -1) ? -1 : 1;

    for (var si = 0; si < lvls.length; si++) {
      var lvl = lvls[si];
      var Gi = Math.max(0, -levelNetFz[si]);
      totalVert += Gi;
      var hLvl = (theta0 > 0 && Gi > 0 && lvl.applyNodeIds.length > 0) ? (dirSign * theta0 * Gi) : 0;
      Hnotional += hLvl;
      storyLoads.push({
        story: si + 1,
        z: lvl.z,
        h: lvl.h,
        G: Gi,
        Hn: hLvl,
        hasRidgeMerged: !!lvl.hasRidgeMerged
      });
      if (Math.abs(hLvl) > 1e-12) {
        var targets = lvl.applyNodeIds.filter(function (nid) {
          var nd = nMap[nid];
          if (!nd || !nd.bc) { return true; }
          return axisKey === "fy" ? !nd.bc.uy : !nd.bc.ux;
        });
        if (!targets.length) { targets = lvl.applyNodeIds; }
        var hEach = hLvl / targets.length;
        targets.forEach(function (nid) {
          var dst = nlOut[nid] || (nlOut[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          dst[axisKey] += hEach;
        });
      }
    }

    return {
      nodeLoads: nlOut,
      memLoads: mlOut,
      areaLoads: alOut,
      Hnotional: Hnotional,
      totalVert: totalVert,
      storyLoads: storyLoads
    };
  }

  /**
   * 阶段三：构建刚度矩阵折减副本（不修改原始 memMods）
   *   - second_order_elastic: eiFactor=1.0, eaFactor=1.0
   *   - direct_elastic (DAM-E): 默认 eiFactor=0.80, eaFactor=0.80（可选 AISC §C2.3 τ_b 非弹性折减）
   */
  function buildStiffnessMods(model, baseMods, isDAM, eiFactor, eaFactor, tauBMap) {
    if (!isDAM) { return baseMods || {}; }
    var modMap = {};
    var src = baseMods || {};
    (model.members || []).forEach(function (m) {
      var prev = src[m.id] || {};
      var tauB = (tauBMap && tauBMap[m.id] != null) ? Number(tauBMap[m.id]) : 1.0;
      modMap[m.id] = Object.assign({}, prev, {
        eiFactor: (prev.eiFactor != null ? Number(prev.eiFactor) : 1.0) * eiFactor * tauB,
        eiyFactor: (prev.eiyFactor != null ? Number(prev.eiyFactor) : 1.0) * eiFactor * tauB,
        eaFactor: (prev.eaFactor != null ? Number(prev.eaFactor) : 1.0) * eaFactor
      });
    });
    return modMap;
  }

  function calcTauBForMembers(model, memSec, memMat, ana) {
    if (!ana || !ana.byMember) { return null; }
    var out = {};
    (model.members || []).forEach(function (m) {
      var bm = ana.byMember[m.id];
      var sec = memSec && memSec[m.id];
      var mat = memMat && memMat[m.id];
      if (!bm || !sec || !mat) { return; }
      var Nval = (bm.N != null) ? Number(bm.N) : ((Array.isArray(bm) && bm.length) ? Number(bm[0].N) : 0);
      var Ncomp = Math.max(0, -Nval); // solver 拉+压-
      if (Ncomp <= 1e-6) { return; }
      var shape = sec.shape || sec.type || "rect";
      var A = 0;
      if (Number(sec.A) > 0) { A = Number(sec.A); }
      else if (shape === "I" || shape === "H" || shape === "i") {
        var tw = sec.tw || 0.01, tf = sec.tf || 0.015;
        A = 2 * (sec.b || 0.2) * tf + Math.max(0, (sec.h || 0.4) - 2 * tf) * tw;
      } else if (shape === "box") {
        var twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || 0.01;
        A = Math.max(0, (sec.b || 0.2) * (sec.h || 0.4) - Math.max(0, (sec.b || 0.2) - 2 * twb) * Math.max(0, (sec.h || 0.4) - 2 * tfb));
      } else if (shape === "pipe" && sec.d > 0) {
        var di = Math.max(0, sec.d - 2 * (sec.t || sec.tw || 0.01));
        A = Math.PI * (sec.d * sec.d - di * di) / 4;
      } else if (shape === "circle" && sec.d > 0) {
        A = Math.PI * sec.d * sec.d / 4;
      } else {
        A = (sec.b || 0.3) * (sec.h || 0.4);
      }
      var fy = Number(mat.fy || mat.fyk || 0);
      if (!(fy > 0)) {
        var nm = String(mat.label || mat.name || "").toUpperCase();
        fy = nm.indexOf("460") >= 0 ? 460 : (nm.indexOf("420") >= 0 ? 420 : (nm.indexOf("390") >= 0 ? 390 : (nm.indexOf("355") >= 0 ? 355 : (nm.indexOf("345") >= 0 ? 345 : 235))));
      }
      var Py = A * fy * 1000; // m² * MPa * 1000 = kN
      if (!(Py > 0)) { return; }
      var alpha = Ncomp / Py;
      if (alpha > 0.5 && alpha < 1.0) {
        out[m.id] = Math.max(0.1, 4 * alpha * (1 - alpha));
      } else if (alpha >= 1.0) {
        out[m.id] = 0.1;
      }
    });
    return Object.keys(out).length ? out : null;
  }

  /**
   * 阶段五：计算 GB 50017-2017 §5.1.6 二阶效应系数 θ_II 与适用性判定
   *   - θ_II ≤ 0.10: 可采用一阶弹性分析
   *   - 0.10 < θ_II ≤ 0.25: 宜采用二阶 P-Δ 弹性分析 (§5.4) 或直接分析法 (§5.5)
   *   - θ_II > 0.25: 应增大侧移刚度，或采用直接分析法 (§5.5)
   */
  function evaluateThetaII(ctxStory, ana, storyLoads, dirObj) {
    var lvls = ctxStory.storyLevels;
    var is3D = ctxStory.is3D;
    var axisY = (dirObj && dirObj.axis === "y" && is3D);
    var pDelta = ana && ana.pDelta;
    var latAmp = (pDelta && isFinite(pDelta.latAmpRatio) && pDelta.latAmpRatio > 1.0)
      ? pDelta.latAmpRatio
      : ((pDelta && isFinite(pDelta.ampRatio) && pDelta.ampRatio > 1.0) ? pDelta.ampRatio : 1.0);
    var thetaFromAmp = latAmp > 1.0 ? Math.max(0, 1.0 - 1.0 / latAmp) : 0;

    // 同步按楼层平衡式 θ_II,i = (ΣN_i · Δu_i) / (ΣH_i · h_i) 复核
    var thetaStoryMax = 0;
    var byStory = [];
    if (ana && ana.u && ana.idx && lvls.length) {
      var stStride = ana.is3D ? 6 : 3;
      var uOff = axisY ? 1 : 0;
      var prevU = 0;
      var cumH = 0;
      for (var si = lvls.length - 1; si >= 0; si--) {
        cumH += Math.abs(storyLoads && storyLoads[si] ? storyLoads[si].Hn : 0);
      }
      var shearAtStory = new Array(lvls.length);
      var runH = 0;
      for (var s2 = lvls.length - 1; s2 >= 0; s2--) {
        runH += Math.abs(storyLoads && storyLoads[s2] ? storyLoads[s2].Hn : 0);
        shearAtStory[s2] = runH;
      }
      for (var s3 = 0; s3 < lvls.length; s3++) {
        var lvl = lvls[s3];
        var sumU = 0, cntU = 0;
        for (var ni = 0; ni < lvl.applyNodeIds.length; ni++) {
          var nidx = ana.idx[lvl.applyNodeIds[ni]];
          if (nidx == null) { continue; }
          sumU += Math.abs(ana.u[nidx * stStride + uOff] || 0);
          cntU++;
        }
        var avgU = cntU ? (sumU / cntU) : prevU;
        var du = Math.max(0, avgU - prevU);
        prevU = avgU;
        var sumN = 0;
        for (var ci = 0; ci < ctxStory.colsMeta.length; ci++) {
          var cm = ctxStory.colsMeta[ci];
          if (cm.storyIdx !== s3) { continue; }
          var bm = ana.byMember && ana.byMember[cm.id];
          if (!bm) { continue; }
          var nVal = (bm.N != null) ? Number(bm.N) : ((Array.isArray(bm) && bm.length) ? Number(bm[0].N) : 0);
          if (nVal < 0) { sumN += -nVal; } // 仅累计受压柱轴力
        }
        var Hi = shearAtStory[s3];
        var thI = (Hi > 1e-6 && lvl.h > 1e-6 && sumN > 0) ? (sumN * du) / (Hi * lvl.h) : 0;
        if (isFinite(thI) && thI > thetaStoryMax && thI < 5.0) { thetaStoryMax = thI; }
        byStory.push({ story: s3 + 1, z: lvl.z, h: lvl.h, sumN: sumN, Hshear: Hi, duMm: du * 1000, thetaII: thI });
      }
    }
    var thetaVal = Math.max(thetaFromAmp, thetaStoryMax);
    var b2Eq = thetaVal < 0.999 ? (1.0 / (1.0 - thetaVal)) : Infinity;
    var zone = "first_order";
    var verdict = "θ_II ≤ 0.10：二阶效应较小，一阶弹性分析已可满足规范要求（GB 50017 §5.1.6）";
    if (thetaVal > 0.25) {
      zone = "direct_only";
      verdict = "θ_II > 0.25：侧移二阶效应显著，应增大抗侧刚度或采用直接分析法（GB 50017 §5.5），不宜仅用一阶/二阶 P-Δ 弹性法";
    } else if (thetaVal > 0.10) {
      zone = "second_order";
      verdict = "0.10 < θ_II ≤ 0.25：宜采用二阶弹性分析（GB 50017 §5.4）或直接分析法（§5.5）";
    }
    return {
      value: thetaVal,
      thetaFromAmp: thetaFromAmp,
      thetaStoryMax: thetaStoryMax,
      b2Eq: b2Eq,
      zone: zone,
      limit010: thetaVal <= 0.10,
      limit025: thetaVal <= 0.25,
      verdict: verdict,
      byStory: byStory
    };
  }

  function classifyThetaIIZone(thetaVal) {
    if (thetaVal > 0.25) {
      return {
        zone: "direct_only",
        verdict: "θ_II > 0.25：侧移二阶效应显著，应增大抗侧刚度或采用直接分析法（GB 50017 §5.5）"
      };
    }
    if (thetaVal > 0.10) {
      return {
        zone: "second_order",
        verdict: "0.10 < θ_II ≤ 0.25：宜采用二阶弹性分析（GB 50017 §5.4）或直接分析法（§5.5）"
      };
    }
    return {
      zone: "first_order",
      verdict: "θ_II ≤ 0.10：二阶效应较小，一阶弹性分析已可满足规范要求（GB 50017 §5.1.6）"
    };
  }

  /**
   * 核心入口：按 PKPM 流程执行二阶弹性分析 (§5.4) 或二阶直接分析法 (§5.5 DAM-E)
   * 参数：
   *   solveFn: 求解函数 (ctx) => ana（如 FrameSolver.solve）
   *   baseCtx: { model, memMat, memSec, memReleases, areaMat, areaSec, memMods, NSUB, soilM, ... }
   *   loadCaseStore: 分工况荷载桶
   *   combos: 荷载组合数组
   *   opts: {
   *     mode: "second_order_elastic" | "direct_elastic",
   *     eiFactor, eaFactor, useTauB,
   *     theta0, notionalDir, notionalDirs, singleDir, bidirectional3D,
   *     nsubMin, pDeltaMaxIter, pDeltaTol
   *   }
   * 返回：
   *   { ok, mode, isDAM, comboAnas, effCombos, summary, storyLevels, byCombo }
   */

  /**
   * 估算结构特征总跨度 L_span 与总高度 H_total（用于一致缺陷模态法幅值 L/300 或 H/250）
   */
  function computeModelSpanAndHeight(model, is3D) {
    var nodes = (model && model.nodes) || [];
    if (!nodes.length) { return { span: 10, height: 6 }; }
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    nodes.forEach(function (n) {
      var x = Number(n.x) || 0;
      var y = is3D ? nodeY(n, true) : 0;
      var z = nodeZ(n);
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    });
    var span = Math.max(maxX - minX, is3D ? (maxY - minY) : 0, 1.0);
    var height = Math.max(maxZ - minZ, 1.0);
    return { span: span, height: height };
  }

  /**
   * 一致缺陷模态法：在不修改原模型的前提下，按 ±Δ0·φ 克隆并微调节点坐标
   */
  function buildImperfectModelFromBucklingMode(model, nodePhiMap, amp, sign, is3D) {
    if (!model || !nodePhiMap || !(amp > 0)) { return model; }
    var s = (sign < 0) ? -1 : 1;
    var newNodes = (model.nodes || []).map(function (n) {
      var ph = nodePhiMap[String(n.id)] || nodePhiMap[n.id];
      if (!ph) { return n; }
      var nx = (Number(n.x) || 0) + s * amp * (ph[0] || 0);
      if (is3D) {
        var ny = (Number(n.y) || 0) + s * amp * (ph[1] || 0);
        var nz = nodeZ(n) + s * amp * (ph[2] || 0);
        return Object.assign({}, n, { x: nx, y: ny, z: nz });
      }
      // 2D 模型兼容 z 或 y 竖向坐标
      var nz2 = nodeZ(n) + s * amp * (ph[2] || 0);
      if (isFinite(n.z)) {
        return Object.assign({}, n, { x: nx, z: nz2 });
      }
      return Object.assign({}, n, { x: nx, y: nz2 });
    });
    var newMembers = (model.members || []).map(function (m) { return Object.assign({}, m); });
    return Object.assign({}, model, { nodes: newNodes, members: newMembers });
  }

  function solveCombos(solveFn, baseCtx, loadCaseStore, combos, opts) {
    opts = opts || {};
    var mode = normalizeMode(opts.mode || "second_order_elastic") || "second_order_elastic";
    var isDAM = (mode === "direct_elastic");
    var model = baseCtx && baseCtx.model;
    if (typeof solveFn !== "function" || !model || !Array.isArray(combos) || !combos.length) {
      return { ok: false, mode: mode, isDAM: isDAM, reason: "invalid arguments", comboAnas: {}, effCombos: [] };
    }

    var rules = getMemberDesignRules(mode);
    var damProtocol = isDAM ? String(opts.damProtocol || "gb50017_table522") : "second_order_pdelta";
    var isAiscProtocol = isDAM && (damProtocol === "aisc_080_l1000");
    var eiFactor = isDAM ? (opts.eiFactor != null ? Number(opts.eiFactor) : (isAiscProtocol ? 0.80 : rules.eiFactor)) : 1.0;
    var eaFactor = isDAM ? (opts.eaFactor != null ? Number(opts.eaFactor) : (isAiscProtocol ? 0.80 : rules.eaFactor)) : 1.0;
    var e0RatioOverride = isDAM
      ? (opts.e0RatioOverride != null && Number(opts.e0RatioOverride) > 0
          ? Number(opts.e0RatioOverride)
          : (isAiscProtocol ? (1 / 1000) : null))
      : null;
    var useStiffRed = isDAM && (Math.abs(eiFactor - 1.0) > 1e-6 || Math.abs(eaFactor - 1.0) > 1e-6 || !!opts.useTauB);
    var nsubUse = Math.max(Number(baseCtx.NSUB) || 1, opts.nsubMin || (isAiscProtocol ? 4 : rules.nsubMin) || 1);
    var pDeltaMaxIter = opts.pDeltaMaxIter != null ? opts.pDeltaMaxIter : 15;
    var pDeltaTol = opts.pDeltaTol != null ? opts.pDeltaTol : 1e-4;

    // 1. 楼层/屋面聚类（自动归并门刚双坡屋脊）
    var ctxStory = clusterStoryLevels(model, baseCtx.memReleases);
    var geomDim = computeModelSpanAndHeight(model, ctxStory.is3D);
    // 2. 整体初始几何缺陷角 θ0（GB 50017-2017 §5.2.1：§5.4 与 §5.5 均必须施加假想力）
    var theta0 = (opts.theta0 != null && isFinite(opts.theta0))
      ? Math.max(0, Number(opts.theta0))
      : computeDefaultTheta0(ctxStory.nStories);
    // 3. 整体初始缺陷模式：
    //    - notional: 仅楼层假想水平力 (±Hnx, 3D含±Hny)
    //    - buckling_mode: 多阶代表性屈曲模态 (±Δ，3D 自动覆盖 X/Y/扭转/Z 最多 4 阶)
    //    - multi_mode / auto(3D复杂且有屈曲解): 多阶屈曲模态 (±Δ) + 楼层假想水平力 (±Hnx/±Hny) 联合包络！
    var impModeReq = opts.imperfectionMode || "auto";
    var buckleRes = opts.buckleRes || null;
    var hasValidBuckle = !!(buckleRes && buckleRes.ok && Array.isArray(buckleRes.modes) && buckleRes.modes.length && Array.isArray(buckleRes.nodePhiMapByMode));
    var useMultiHybrid = hasValidBuckle && (impModeReq === "multi_mode" || impModeReq === "buckling_plus_notional" ||
      (impModeReq === "auto" && ctxStory.is3D && ctxStory.nStories > 0));
    var useBucklingMode = hasValidBuckle && (useMultiHybrid || impModeReq === "buckling_mode" || (impModeReq === "auto" && ctxStory.nStories <= 0));
    var impAmpUsed = 0, impBaseLabel = "", impModeList = [], impTopNodeShifts = [], impTopNodeShiftsByMode = {};
    var dirList;
    if (useBucklingMode) {
      var impBase = opts.imperfectionBase || "auto";
      var impDenom = Math.max(50, Number(opts.imperfectionDenom) || 300);
      if (impBase === "H_250") {
        impAmpUsed = geomDim.height / 250.0;
        impBaseLabel = "H/250 (" + (impAmpUsed * 1000).toFixed(1) + "mm)";
      } else if (impBase === "L_300") {
        impAmpUsed = geomDim.span / 300.0;
        impBaseLabel = "L/300 (" + (impAmpUsed * 1000).toFixed(1) + "mm)";
      } else if (impBase === "custom") {
        var refLen = (ctxStory.nStories <= 0) ? geomDim.span : geomDim.height;
        impAmpUsed = refLen / impDenom;
        impBaseLabel = ((ctxStory.nStories <= 0) ? "L/" : "H/") + impDenom + " (" + (impAmpUsed * 1000).toFixed(1) + "mm)";
      } else {
        // auto: 无楼层网壳/拱按 JGJ 7 取 L/300，有楼层框架/塔类按 GB 50017 取 H/250
        if (ctxStory.nStories <= 0) {
          impAmpUsed = geomDim.span / 300.0;
          impBaseLabel = "L/300 (" + (impAmpUsed * 1000).toFixed(1) + "mm)";
        } else {
          impAmpUsed = geomDim.height / 250.0;
          impBaseLabel = "H/250 (" + (impAmpUsed * 1000).toFixed(1) + "mm)";
        }
      }
      var maxImpModes = (opts.maxImperfectionModes != null) ? Math.max(1, Number(opts.maxImperfectionModes)) : (ctxStory.is3D ? 4 : 3);
      var selModes = (Array.isArray(buckleRes.selectedModes) && buckleRes.selectedModes.length)
        ? buckleRes.selectedModes.slice(0, maxImpModes)
        : [buckleRes.governingGlobalMode || 1];
      var bidir = (opts.imperfectionBidirectional !== false);
      dirList = [];
      selModes.forEach(function (mNo) {
        var mIdx = Math.round(Number(mNo)) - 1;
        var phiMap = buckleRes.nodePhiMapByMode[mIdx];
        if (!phiMap) { return; }
        var mMeta = buckleRes.modes[mIdx] || {};
        var mDirLbl = mMeta.domDir ? ("·" + mMeta.domDir) : "";
        impModeList.push(mNo);
        var shiftsM = Object.keys(phiMap).map(function (nid) {
          var ph = phiMap[nid] || [0, 0, 0];
          var dx = impAmpUsed * (ph[0] || 0) * 1000;
          var dy = impAmpUsed * (ph[1] || 0) * 1000;
          var dz = impAmpUsed * (ph[2] || 0) * 1000;
          return { nodeId: Number(nid), modeNo: mNo, domDir: mMeta.domDir || "", dxMm: dx, dyMm: dy, dzMm: dz, magMm: Math.hypot(dx, dy, dz) };
        }).sort(function (a, b) { return b.magMm - a.magMm; }).slice(0, 8);
        impTopNodeShiftsByMode[mNo] = shiftsM;
        if (!impTopNodeShifts.length) { impTopNodeShifts = shiftsM; }
        var signs = bidir ? [1, -1] : [1];
        signs.forEach(function (sg) {
          dirList.push({
            key: "B" + mNo + (sg > 0 ? "_pos" : "_neg"),
            label: "屈曲模态 B" + mNo + mDirLbl + (sg > 0 ? " +Δ" : " -Δ"),
            axis: "x",
            sign: sg,
            isBucklingImperfection: true,
            modeNo: mNo,
            domDir: mMeta.domDir || "",
            amp: impAmpUsed,
            nodePhiMap: phiMap
          });
        });
      });
      // 若为多模态+假想力联合包络（3D复杂框架默认），追加 ±Hnx/±Hny 楼层假想力，避免单一缺陷模态漏检非控制方向杆件
      if (useMultiHybrid && ctxStory.nStories > 0 && theta0 > 0) {
        var notionalExtra = resolveNotionalDirs(ctxStory.is3D, opts);
        notionalExtra.forEach(function (nd) { dirList.push(nd); });
      }
      if (!dirList.length) {
        useBucklingMode = false;
        useMultiHybrid = false;
        dirList = resolveNotionalDirs(ctxStory.is3D, opts);
      }
    } else {
      dirList = resolveNotionalDirs(ctxStory.is3D, opts);
    }
    // 4. 刚度矩阵配置（GB 50017 不细分默认 EI/EA = 1.0；若显式传入折减或开启 useTauB 则应用折减）
    var baseMods = baseCtx.memMods || {};
    var modMapBase = buildStiffnessMods(model, baseMods, useStiffRed, eiFactor, eaFactor, null);

    var comboAnas = {};
    var effCombos = [];
    var byCombo = [];
    var maxAmp = 1.0, maxNotional = 0, maxThetaII = 0;
    var solvedCount = 0, runCount = 0, failedRuns = 0, allConverged = true;
    var govStorySummary = [];

    combos.forEach(function (c, ci) {
      if (!c || c.enabled === false) { return; }
      var baseCid = c.id || c.name || ("C" + ci);
      var baseName = c.name || baseCid;
      var bestAna = null;
      var bestScore = -1;
      var anyDirOk = false;

      dirList.forEach(function (dObj) {
        var runModel = dObj.isBucklingImperfection
          ? buildImperfectModelFromBucklingMode(model, dObj.nodePhiMap, dObj.amp, dObj.sign, ctxStory.is3D)
          : model;
        var mld = mergeComboLoadsAndNotional(runModel, ctxStory, loadCaseStore, c.factors || {}, dObj.isBucklingImperfection ? 0 : theta0, dObj);
        var solveCtx = Object.assign({}, baseCtx, {
          model: runModel,
          nodeLoads: mld.nodeLoads,
          memLoads: mld.memLoads,
          areaLoads: mld.areaLoads,
          memMods: modMapBase,
          pDelta: true,
          pDeltaMaxIter: pDeltaMaxIter,
          pDeltaTol: pDeltaTol,
          NSUB: nsubUse
        });
        var anaC = solveFn(solveCtx);

        // 可选 AISC 360-16 §C2.3 τ_b 非弹性刚度二次折减（仅 DAM-E 且显式开启 useTauB）
        var tauBAppliedCount = 0;
        if (isDAM && opts.useTauB && anaC && anaC.ok) {
          var tauBMap = calcTauBForMembers(model, baseCtx.memSec, baseCtx.memMat, anaC);
          if (tauBMap) {
            tauBAppliedCount = Object.keys(tauBMap).length;
            var modTau = buildStiffnessMods(model, baseMods, true, eiFactor, eaFactor, tauBMap);
            anaC = solveFn(Object.assign({}, solveCtx, { memMods: modTau }));
          }
        }

        var runKey = (dirList.length === 1) ? baseCid : (baseCid + "_" + dObj.key);
        var runName = (dirList.length === 1)
          ? (theta0 > 0 ? (baseName + " (" + dObj.label + ")") : baseName)
          : (baseName + " (" + dObj.label + ")");

        var pd = (anaC && anaC.pDelta) || { enabled: false, iterations: 0, converged: false, failed: true, ampRatio: 1.0, iterHistory: [] };
        var okRun = !!(anaC && anaC.ok && !pd.failed);
        var thInfo = okRun ? evaluateThetaII(ctxStory, anaC, mld.storyLoads, dObj) : { value: 0, b2Eq: 1.0, zone: "first_order", verdict: "" };

        if (okRun) {
          anyDirOk = true;
          runCount++;
          var ampUse = (isFinite(pd.ampRatio) && pd.ampRatio > 0) ? pd.ampRatio : 1.0;
          if (ampUse > maxAmp) { maxAmp = ampUse; }
          if (Math.abs(mld.Hnotional) > maxNotional) {
            maxNotional = Math.abs(mld.Hnotional);
            govStorySummary = mld.storyLoads;
          }
          if (thInfo.value > maxThetaII) { maxThetaII = thInfo.value; }
          if (pd.converged === false) { allConverged = false; }

          anaC.secondOrderMeta = {
            mode: mode,
            codeRef: rules.codeRef,
            isDAM: isDAM,
            damProtocol: damProtocol,
            e0RatioOverride: e0RatioOverride,
            eiFactor: eiFactor,
            eaFactor: eaFactor,
            useTauB: !!opts.useTauB,
            tauBAppliedCount: tauBAppliedCount,
            theta0: theta0,
            notionalDir: dObj.key,
            notionalLabel: dObj.label,
            imperfectionSource: dObj.isBucklingImperfection ? "buckling_mode" : "notional",
            imperfectionModeNo: dObj.isBucklingImperfection ? dObj.modeNo : null,
            imperfectionAmp: dObj.isBucklingImperfection ? dObj.amp : 0,
            imperfectionBaseLabel: dObj.isBucklingImperfection ? impBaseLabel : "",
            Hnotional: mld.Hnotional,
            totalVert: mld.totalVert,
            nsub: nsubUse,
            iterations: pd.iterations,
            converged: pd.converged !== false,
            failed: !!pd.failed,
            relErr: pd.relErr,
            maxDisp0Mm: pd.maxDisp0Mm,
            maxDisp1Mm: pd.maxDisp1Mm,
            maxLat0Mm: pd.maxLat0Mm,
            maxLat1Mm: pd.maxLat1Mm,
            iterHistory: Array.isArray(pd.iterHistory) ? pd.iterHistory : [],
            ampRatio: ampUse,
            latAmpRatio: pd.latAmpRatio || ampUse,
            thetaII: thInfo.value,
            b2Eq: thInfo.b2Eq,
            storyLoads: mld.storyLoads
          };

          var score = Math.max(pd.latAmpRatio || 1.0, ampUse) + (anaC.res && anaC.res.maxM ? anaC.res.maxM * 1e-6 : 0);
          if (score > bestScore || !bestAna) { bestScore = score; bestAna = anaC; }
        } else {
          failedRuns++;
          allConverged = false;
        }

        comboAnas[runKey] = anaC;
        if (dirList.length > 1) {
          var fId = {};
          fId[runKey] = 1.0;
          effCombos.push(Object.assign({}, c, { id: runKey, name: runName, baseId: baseCid, notionalDir: dObj.key, factors: fId }));
        } else {
          var fSingle = {};
          fSingle[baseCid] = 1.0;
          effCombos.push(Object.assign({}, c, { id: baseCid, name: runName, notionalDir: dObj.key, factors: fSingle }));
        }

        byCombo.push({
          cid: runKey,
          baseId: baseCid,
          name: runName,
          dir: dObj.key,
          dirLabel: dObj.label,
          totalVert: mld.totalVert,
          Hnotional: mld.Hnotional,
          maxDisp0Mm: pd.maxDisp0Mm,
          maxDisp1Mm: pd.maxDisp1Mm,
          maxLat0Mm: pd.maxLat0Mm,
          maxLat1Mm: pd.maxLat1Mm,
          relErr: pd.relErr,
          iterHistory: Array.isArray(pd.iterHistory) ? pd.iterHistory : [],
          ampRatio: (pd && isFinite(pd.ampRatio)) ? pd.ampRatio : 1.0,
          latAmpRatio: (pd && isFinite(pd.latAmpRatio)) ? pd.latAmpRatio : 1.0,
          thetaII: thInfo.value,
          b2Eq: thInfo.b2Eq,
          iterations: pd.iterations || 0,
          converged: okRun && pd.converged !== false,
          failed: !okRun
        });
      });

      if (anyDirOk) {
        solvedCount++;
        if (dirList.length > 1 && bestAna) {
          comboAnas[baseCid] = bestAna;
        }
      }
    });

    var thZone = classifyThetaIIZone(maxThetaII);
    var summary = {
      mode: mode,
      codeRef: rules.codeRef,
      isDAM: isDAM,
      damProtocol: damProtocol,
      e0RatioOverride: e0RatioOverride,
      count: solvedCount,
      runCount: runCount,
      failedRuns: failedRuns,
      allConverged: allConverged && failedRuns === 0,
      maxAmpRatio: maxAmp,
      maxNotional: maxNotional,
      maxThetaII: maxThetaII,
      thetaIICheck: {
        value: maxThetaII,
        b2Eq: maxThetaII < 0.999 ? (1.0 / (1.0 - maxThetaII)) : Infinity,
        zone: thZone.zone,
        limit010: maxThetaII <= 0.10,
        limit025: maxThetaII <= 0.25,
        verdict: thZone.verdict
      },
      eiFactor: eiFactor,
      eaFactor: eaFactor,
      useTauB: !!opts.useTauB,
      theta0: theta0,
      nStories: ctxStory.nStories,
      geomDim: geomDim,
      nsubUse: nsubUse,
      pDeltaMaxIter: pDeltaMaxIter,
      pDeltaTol: pDeltaTol,
      imperfectionSource: useMultiHybrid ? "multi_mode_plus_notional" : (useBucklingMode ? "buckling_mode" : "notional"),
      imperfectionModes: impModeList,
      imperfectionAmp: impAmpUsed,
      imperfectionBaseLabel: impBaseLabel,
      impTopNodeShifts: impTopNodeShifts,
      impTopNodeShiftsByMode: impTopNodeShiftsByMode,
      notionalDirs: dirList.map(function (d) { return d.key; }),
      storySummary: govStorySummary,
      byCombo: byCombo
    };

    return {
      ok: solvedCount > 0,
      mode: mode,
      isDAM: isDAM,
      comboAnas: comboAnas,
      effCombos: effCombos,
      storyLevels: ctxStory.storyLevels,
      byCombo: byCombo,
      summary: summary
    };
  }

  var api = {
    METHODS: METHODS,
    TABLE_522_E0_RATIO: TABLE_522_E0_RATIO,
    STORY_TOL: STORY_TOL,
    normalizeMode: normalizeMode,
    isSecondOrderMode: isSecondOrderMode,
    getMemberDesignRules: getMemberDesignRules,
    computeMemberImperfectionPDelta: computeMemberImperfectionPDelta,
    clusterStoryLevels: clusterStoryLevels,
    computeDefaultTheta0: computeDefaultTheta0,
    resolveNotionalDirs: resolveNotionalDirs,
    mergeComboLoadsAndNotional: mergeComboLoadsAndNotional,
    buildStiffnessMods: buildStiffnessMods,
    evaluateThetaII: evaluateThetaII,
    computeModelSpanAndHeight: computeModelSpanAndHeight,
    buildImperfectModelFromBucklingMode: buildImperfectModelFromBucklingMode,
    solveCombos: solveCombos
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.FrameSecondOrder = api;
})(typeof self !== "undefined" ? self : (typeof window !== "undefined" ? window : this));
