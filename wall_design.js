/* FrameLab 剪力墙（墙柱/边缘构件/壳梁连梁）规范设计引擎（UMD 零 DOM）
 * 对标 YJK 缺省规则 + JGJ 3-2010 / GB 50011-2010 / GB 50010-2010
 * 发挥真 3D 6DOF Mindlin 壳元优势：壳柱水平剖切积分、壳梁竖向剖切积分、
 * 逐振型积分后 CQC、真实拉应力区 xtFem 校核 lc、组合墙二维纤维 PMM。
 */
(function (global) {
  "use strict";

  var CONC = {
    C20: { fc: 9.6,  ft: 1.10, ftk: 1.54, Ec: 25500, a1: 1.0,  b1: 0.80, bc: 1.0 },
    C25: { fc: 11.9, ft: 1.27, ftk: 1.78, Ec: 28000, a1: 1.0,  b1: 0.80, bc: 1.0 },
    C30: { fc: 14.3, ft: 1.43, ftk: 2.01, Ec: 30000, a1: 1.0,  b1: 0.80, bc: 1.0 },
    C35: { fc: 16.7, ft: 1.57, ftk: 2.20, Ec: 31500, a1: 1.0,  b1: 0.80, bc: 1.0 },
    C40: { fc: 19.1, ft: 1.71, ftk: 2.39, Ec: 32500, a1: 1.0,  b1: 0.80, bc: 1.0 },
    C45: { fc: 21.1, ft: 1.80, ftk: 2.51, Ec: 33500, a1: 1.0,  b1: 0.80, bc: 1.0 },
    C50: { fc: 23.1, ft: 1.89, ftk: 2.64, Ec: 34500, a1: 1.0,  b1: 0.80, bc: 1.0 },
    C55: { fc: 25.3, ft: 1.96, ftk: 2.74, Ec: 35500, a1: 0.99, b1: 0.79, bc: 0.98 },
    C60: { fc: 27.5, ft: 2.04, ftk: 2.85, Ec: 36000, a1: 0.98, b1: 0.78, bc: 0.95 },
    C65: { fc: 29.7, ft: 2.09, ftk: 2.93, Ec: 36500, a1: 0.97, b1: 0.77, bc: 0.93 },
    C70: { fc: 31.8, ft: 2.14, ftk: 2.99, Ec: 37000, a1: 0.96, b1: 0.76, bc: 0.90 },
    C75: { fc: 33.8, ft: 2.18, ftk: 3.05, Ec: 37500, a1: 0.95, b1: 0.75, bc: 0.88 },
    C80: { fc: 35.9, ft: 2.22, ftk: 3.11, Ec: 38000, a1: 0.94, b1: 0.74, bc: 0.85 }
  };

  var REBAR = {
    HPB300: { fy: 270, fyk: 300, fyv: 270, Es: 210000, sym: "A" },
    HRB335: { fy: 300, fyk: 335, fyv: 300, Es: 200000, sym: "B" },
    HRB400: { fy: 360, fyk: 400, fyv: 360, Es: 200000, sym: "C" },
    HRB500: { fy: 435, fyk: 500, fyv: 435, Es: 200000, sym: "D" }
  };

  function num(v, d) { var x = Number(v); return isFinite(x) ? x : (d || 0); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function f1(v) { return (isFinite(v) ? Number(v) : 0).toFixed(1); }
  function f2(v) { return (isFinite(v) ? Number(v) : 0).toFixed(2); }
  function f3(v) { return (isFinite(v) ? Number(v) : 0).toFixed(3); }
  function escXml(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function concOf(mat) {
    var lb = typeof mat === "string" ? mat : ((mat && mat.label) || "C30");
    var m = String(lb).toUpperCase().match(/C\d{2}/);
    return CONC[m ? m[0] : "C30"] || CONC.C30;
  }

  function concLabel(mat) {
    var lb = typeof mat === "string" ? mat : ((mat && mat.label) || "C30");
    var m = String(lb).toUpperCase().match(/C\d{2}/);
    return m ? m[0] : "C30";
  }

  function rebarOf(rb) {
    var g = typeof rb === "string" ? rb : ((rb && rb.grade) || "HRB400");
    var k = String(g).toUpperCase();
    return REBAR[k] || REBAR.HRB400;
  }

  function normGrade(raw) {
    var s = String(raw || "none").toLowerCase();
    if (s === "1" || s === "g1") { return "1"; }
    if (s === "2" || s === "g2") { return "2"; }
    if (s === "3" || s === "g3") { return "3"; }
    if (s === "4" || s === "g4") { return "4"; }
    return "none";
  }

  function parseIntensity(cfg) {
    var raw = cfg && (cfg.seismicIntensity || cfg.intensity || cfg.fortIntensity);
    if (raw != null) {
      var n = parseFloat(String(raw).replace(/[^\d.]/g, ""));
      if (isFinite(n) && n >= 6) { return n; }
    }
    return 7;
  }

  // JGJ 3-2010 表 7.2.13 / GB 50011 表 6.4.2 剪力墙轴压比限值（严格区分 9度一级 与 6~8度一级）
  function getWallLimits(grade, intensity, isShort, isOneLineShort) {
    var g = normGrade(grade);
    var deg = num(intensity, 7);
    var muLim, ybzLim, etaVw, rhoMin, mAmp, vAmp, lambdaV;
    if (g === "1") {
      muLim = (deg >= 9) ? 0.40 : 0.50;
      ybzLim = (deg >= 9) ? 0.10 : 0.20;
      etaVw = 1.6;
      rhoMin = 0.0025;
      mAmp = 1.2;
      vAmp = 1.3;
      lambdaV = 0.20;
    } else if (g === "2") {
      muLim = 0.60;
      ybzLim = 0.30;
      etaVw = 1.4;
      rhoMin = 0.0025;
      mAmp = 1.0;
      vAmp = 1.0;
      lambdaV = 0.20;
    } else if (g === "3") {
      muLim = 0.60;
      ybzLim = 0.30;
      etaVw = 1.2;
      rhoMin = 0.0025;
      mAmp = 1.0;
      vAmp = 1.0;
      lambdaV = 0.12;
    } else if (g === "4") {
      muLim = 0.60;
      ybzLim = 99;
      etaVw = 1.0;
      rhoMin = 0.0020;
      mAmp = 1.0;
      vAmp = 1.0;
      lambdaV = 0.0;
    } else {
      muLim = 0.60;
      ybzLim = 99;
      etaVw = 1.0;
      rhoMin = 0.0020;
      mAmp = 1.0;
      vAmp = 1.0;
      lambdaV = 0.0;
    }
    if (isShort && g !== "none" && g !== "4") {
      var shortLim = g === "1" ? 0.45 : (g === "2" ? 0.50 : 0.55);
      if (isOneLineShort) { shortLim -= 0.10; }
      muLim = Math.min(muLim, shortLim);
    }
    return {
      grade: g, intensity: deg, muLim: muLim, ybzLim: ybzLim,
      etaVw: etaVw, rhoMin: rhoMin, mAmp: mAmp, vAmp: vAmp, lambdaV: lambdaV,
      gammaRE: g === "none" ? 1.0 : 0.85
    };
  }

  function liveColReduceFactor(nAbove) {
    if (nAbove <= 1) { return 1.00; }
    if (nAbove === 2) { return 0.85; }
    if (nAbove === 3) { return 0.80; }
    if (nAbove <= 5) { return 0.75; }
    if (nAbove <= 8) { return 0.70; }
    if (nAbove <= 20) { return 0.65; }
    return 0.60;
  }

  function nodePos3(n, hasZ) {
    if (!n) { return [0, 0, 0]; }
    if (hasZ) { return [num(n.x, 0), num(n.y, 0), num(n.z, 0)]; }
    return [num(n.x, 0), 0, num(n.y, 0)];
  }

  function detectStories(model, hasZ) {
    if (model && model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length) {
      return model.storyMeta.stories.map(function (st, i) {
        return {
          storyNo: st.storyNo != null ? st.storyNo : (i + 1),
          storyIdx: i,
          storyId: st.storyId || ("S" + (i + 1)),
          stdFloorId: st.stdFloorId || null,
          name: st.name || ((i + 1) + "F"),
          botElev: num(st.botElev != null ? st.botElev : (st.elev != null ? st.elev - num(st.height, 3.0) : 0), 0),
          topElev: num(st.topElev != null ? st.topElev : (st.elev != null ? st.elev : 3.0), 3.0),
          height: Math.max(0.5, num(st.height, 3.0))
        };
      }).sort(function (a, b) { return a.topElev - b.topElev; });
    }
    var zs = [];
    (model && model.nodes || []).forEach(function (n) {
      var z = nodePos3(n, hasZ)[2];
      var found = false;
      for (var i = 0; i < zs.length; i++) { if (Math.abs(zs[i] - z) < 0.15) { found = true; break; } }
      if (!found) { zs.push(z); }
    });
    zs.sort(function (a, b) { return a - b; });
    var out = [];
    for (var k = 1; k < zs.length; k++) {
      out.push({
        storyNo: k, storyIdx: k - 1, storyId: "L" + k, stdFloorId: null,
        name: k + "F", botElev: zs[k - 1], topElev: zs[k], height: Math.max(0.5, zs[k] - zs[k - 1])
      });
    }
    return out;
  }

  /* ==================== §1 墙肢拓扑识别与墙节点聚类 ==================== */

  function buildWallTopology(model, opts) {
    opts = opts || {};
    var nodes = (model && model.nodes) || [];
    var areas = (model && model.areas) || [];
    var members = (model && model.members) || [];
    var areaSec = opts.areaSec || {};
    var areaMat = opts.areaMat || {};
    var areaRebar = opts.areaRebar || {};
    var memSec = opts.memSec || {};
    var hasZ = nodes.some(function (n) { return Math.abs(num(n.z, 0)) > 1e-6; });
    var nMap = {};
    nodes.forEach(function (n) { nMap[n.id] = n; });
    var stories = detectStories(model, hasZ);
    var totalH = stories.length ? (stories[stories.length - 1].topElev - stories[0].botElev) : 0;
    var embedFloor = num(opts.embedFloor != null ? opts.embedFloor : (opts.overallCfg && opts.overallCfg.embedFloor), 0);
    var userStrStories = Math.max(0, Math.round(num(opts.bottomStrengthenStories != null ? opts.bottomStrengthenStories : (opts.overallCfg && opts.overallCfg.bottomStrengthenStories), 0)));

    function storyForElev(zBot, zTop) {
      var best = null, bd = Infinity;
      for (var i = 0; i < stories.length; i++) {
        var d = Math.abs(stories[i].topElev - zTop);
        if (d < bd) { bd = d; best = stories[i]; }
      }
      if (!best) {
        best = { storyNo: 1, storyIdx: 0, storyId: "L1", name: "1F", botElev: zBot, topElev: zTop, height: Math.max(0.5, zTop - zBot) };
      }
      return best;
    }

    // 计算底部加强部位标高范围（JGJ 3 §7.1.4）
    var baseElev = stories.length ? stories[0].botElev : 0;
    var baseStoryIdx = 0;
    if (embedFloor > 0) {
      var foundBase = stories.filter(function (s) { return s.storyNo === embedFloor; })[0];
      if (foundBase) { baseElev = foundBase.botElev; baseStoryIdx = foundBase.storyIdx; }
    }
    var aboveH = Math.max(0, (stories.length ? stories[stories.length - 1].topElev : 0) - baseElev);
    var strengthenTopElev = baseElev;
    if (userStrStories > 0) {
      var idxS = Math.min(stories.length - 1, baseStoryIdx + userStrStories - 1);
      strengthenTopElev = stories[idxS] ? stories[idxS].topElev : baseElev;
    } else if (stories.length) {
      var twoFloorIdx = Math.min(stories.length - 1, baseStoryIdx + 1);
      var hTwo = stories[twoFloorIdx].topElev - baseElev;
      var hReq = Math.max(hTwo, 0.10 * aboveH);
      strengthenTopElev = baseElev + hReq;
    }

    // 1. 提取竖向墙面片，分离 pier / sill / spandrel
    var rawPiers = [], sills = [], spandrels = [];
    areas.forEach(function (a) {
      if (!a || !a.nodes || a.nodes.length < 3) { return; }
      var pts = a.nodes.map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var p3s = pts.map(function (p) { return nodePos3(p, hasZ); });
      var zMin = Infinity, zMax = -Infinity;
      p3s.forEach(function (p) { if (p[2] < zMin) { zMin = p[2]; } if (p[2] > zMax) { zMax = p[2]; } });
      var dz = zMax - zMin;
      if (dz <= 0.25) { return; } // 水平楼板跳过
      var meta = a.meta || {};
      var subKind = meta.subKind || "pier";
      // 投影到水平面取最长底边/顶边
      var pA = p3s[0], pB = p3s[1], bestL = -1;
      for (var i = 0; i < p3s.length; i++) {
        for (var j = i + 1; j < p3s.length; j++) {
          var l = Math.hypot(p3s[j][0] - p3s[i][0], p3s[j][1] - p3s[i][1]);
          if (l > bestL) { bestL = l; pA = p3s[i]; pB = p3s[j]; }
        }
      }
      if (bestL < 0.08) { return; }
      var x1 = pA[0], y1 = pA[1], x2 = pB[0], y2 = pB[1];
      if (x1 > x2 + 1e-6 || (Math.abs(x1 - x2) <= 1e-6 && y1 > y2 + 1e-6)) {
        var tx = x1, ty = y1; x1 = x2; y1 = y2; x2 = tx; y2 = ty;
      }
      var ux = (x2 - x1) / bestL, uy = (y2 - y1) / bestL;
      var sec = areaSec[a.id] || {};
      var mat = areaMat[a.id] || { label: "C30" };
      var rb = areaRebar[a.id] || { grade: "HRB400" };
      var st = storyForElev(zMin, zMax);
      var item = {
        aid: a.id, area: a, meta: meta, subKind: subKind,
        wallItemId: meta.itemId != null ? meta.itemId : null,
        storyNo: st.storyNo, storyIdx: st.storyIdx, storyId: st.storyId, storyName: st.name,
        zBot: zMin, zTop: zMax, Hw: dz,
        x1: x1, y1: y1, x2: x2, y2: y2, L: bestL, ux: ux, uy: uy,
        t: num(sec.t || a.t, 0.25),
        matLabel: concLabel(mat),
        matObj: mat,
        rebarGrade: (rb && rb.grade) || "HRB400",
        adjOpeningLeft: !!meta.adjOpeningLeft,
        adjOpeningRight: !!meta.adjOpeningRight,
        openingId: meta.openingId != null ? meta.openingId : null
      };
      if (subKind === "sill") { sills.push(item); }
      else if (subKind === "spandrel") { spandrels.push(item); }
      else { rawPiers.push(item); }
    });

    // 2. 预收集洞口边界点（禁止跨洞口合并）与竖向墙段端点交会次数（禁止跨横向墙合并）
    var openingPts = [];
    sills.concat(spandrels).forEach(function (sp) {
      openingPts.push([sp.x1, sp.y1, sp.storyNo], [sp.x2, sp.y2, sp.storyNo]);
    });
    members.forEach(function (m) {
      if (!m || !(m.isCouplingBeam || m.kind === "coupling")) { return; }
      var na = nMap[m.a], nb = nMap[m.b];
      if (!na || !nb) { return; }
      var pa = nodePos3(na, hasZ), pb = nodePos3(nb, hasZ);
      var st = storyForElev(pa[2] - 0.1, pa[2]);
      openingPts.push([pa[0], pa[1], st.storyNo], [pb[0], pb[1], st.storyNo]);
    });
    function isOpeningBoundary(x, y, storyNo) {
      for (var i = 0; i < openingPts.length; i++) {
        var op = openingPts[i];
        if (op[2] === storyNo && Math.hypot(op[0] - x, op[1] - y) <= 0.06) { return true; }
      }
      return false;
    }
    function hasTransverseWall(x, y, storyNo, ux, uy, excludeIdxA, excludeIdxB) {
      for (var i = 0; i < rawPiers.length; i++) {
        if (i === excludeIdxA || i === excludeIdxB) { continue; }
        var p = rawPiers[i];
        if (p.storyNo !== storyNo) { continue; }
        var dot = Math.abs(p.ux * ux + p.uy * uy);
        if (dot > 0.96) { continue; } // 平行或共线，不算横向墙
        var d1 = Math.hypot(p.x1 - x, p.y1 - y);
        var d2 = Math.hypot(p.x2 - x, p.y2 - y);
        if (d1 <= 0.06 || d2 <= 0.06) { return true; }
      }
      return false;
    }

    // 3. 同层共线墙段自动合肢（Union-Find）
    var nRaw = rawPiers.length;
    var parent = new Array(nRaw);
    for (var ui = 0; ui < nRaw; ui++) { parent[ui] = ui; }
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    function union(a, b) { var ra = find(a), rb = find(b); if (ra !== rb) { parent[ra] = rb; } }
    var cos2Deg = Math.cos(2 * Math.PI / 180);
    for (var i1 = 0; i1 < nRaw; i1++) {
      var a1 = rawPiers[i1];
      for (var i2 = i1 + 1; i2 < nRaw; i2++) {
        var b1 = rawPiers[i2];
        if (a1.storyNo !== b1.storyNo) { continue; }
        if (Math.abs(a1.zBot - b1.zBot) > 0.05 || Math.abs(a1.zTop - b1.zTop) > 0.05) { continue; }
        if (Math.abs(a1.t - b1.t) > 0.005 || a1.matLabel !== b1.matLabel) { continue; }
        if (Math.abs(a1.ux * b1.ux + a1.uy * b1.uy) < cos2Deg) { continue; }
        // 检查端点间距 <= 50mm
        var pairs = [
          [a1.x1, a1.y1, b1.x1, b1.y1], [a1.x1, a1.y1, b1.x2, b1.y2],
          [a1.x2, a1.y2, b1.x1, b1.y1], [a1.x2, a1.y2, b1.x2, b1.y2]
        ];
        var jx = null, jy = null;
        for (var pk = 0; pk < 4; pk++) {
          var pr = pairs[pk];
          if (Math.hypot(pr[0] - pr[2], pr[1] - pr[3]) <= 0.05) {
            jx = 0.5 * (pr[0] + pr[2]); jy = 0.5 * (pr[1] + pr[3]); break;
          }
        }
        if (jx == null) { continue; }
        if (isOpeningBoundary(jx, jy, a1.storyNo)) { continue; }
        if (hasTransverseWall(jx, jy, a1.storyNo, a1.ux, a1.uy, i1, i2)) { continue; }
        union(i1, i2);
      }
    }

    var groups = {};
    for (var gi = 0; gi < nRaw; gi++) {
      var rt = find(gi);
      (groups[rt] = groups[rt] || []).push(rawPiers[gi]);
    }

    var piers = [];
    var areaToPierId = {};
    var pierSeq = 1;
    Object.keys(groups).forEach(function (gk) {
      var segs = groups[gk];
      var ref = segs[0];
      var ux = ref.ux, uy = ref.uy;
      var ox = ref.x1, oy = ref.y1;
      var sMin = Infinity, sMax = -Infinity;
      var zBot = Infinity, zTop = -Infinity;
      var adjL = false, adjR = false;
      var areaIds = [];
      segs.forEach(function (sg) {
        areaIds.push(sg.aid);
        var sa = (sg.x1 - ox) * ux + (sg.y1 - oy) * uy;
        var sb = (sg.x2 - ox) * ux + (sg.y2 - oy) * uy;
        if (sa <= sb) {
          if (sa < sMin) { sMin = sa; adjL = sg.adjOpeningLeft; }
          if (sb > sMax) { sMax = sb; adjR = sg.adjOpeningRight; }
        } else {
          if (sb < sMin) { sMin = sb; adjL = sg.adjOpeningRight; }
          if (sa > sMax) { sMax = sa; adjR = sg.adjOpeningLeft; }
        }
        if (sg.zBot < zBot) { zBot = sg.zBot; }
        if (sg.zTop > zTop) { zTop = sg.zTop; }
      });
      var x1 = ox + ux * sMin, y1 = oy + uy * sMin;
      var x2 = ox + ux * sMax, y2 = oy + uy * sMax;
      var hwM = Math.max(0.1, sMax - sMin);
      var HwM = Math.max(0.5, zTop - zBot);
      var bwMm = Math.round(ref.t * 1000);
      var hwMm = Math.round(hwM * 1000);
      var ratio = hwMm / Math.max(bwMm, 1);
      var isShortWall = (bwMm <= 300 && ratio > 4 && ratio <= 8);
      var isSmallWall = (ratio <= 4);
      var isBottomStrengthen = (zBot < strengthenTopElev - 0.05) && (zTop > baseElev + 0.05);
      // 约束边缘构件层范围（底部加强部位及其相邻上一层，JGJ 3 §7.2.14）
      var prevBotElev = (ref.storyIdx >= 2 && stories[ref.storyIdx - 2]) ? stories[ref.storyIdx - 2].topElev : baseElev;
      var prevIsStrengthen = (ref.storyIdx > 0) && (prevBotElev < strengthenTopElev - 0.05) && (stories[ref.storyIdx - 1].topElev > baseElev + 0.05);
      var isYbzLayer = isBottomStrengthen || prevIsStrengthen;
      var pid = "WP" + (pierSeq++);
      areaIds.forEach(function (aid) { areaToPierId[aid] = pid; });
      piers.push({
        id: pid,
        code: "Q" + ref.storyNo + "-" + (pierSeq - 1),
        areaIds: areaIds,
        wallItemId: ref.wallItemId,
        storyNo: ref.storyNo, storyIdx: ref.storyIdx, storyId: ref.storyId, storyName: ref.storyName,
        zBot: zBot, zTop: zTop, Hw: HwM,
        x1: x1, y1: y1, x2: x2, y2: y2,
        cx: 0.5 * (x1 + x2), cy: 0.5 * (y1 + y2),
        ux: ux, uy: uy,
        nx: -uy, ny: ux,
        hw: hwM, hwMm: hwMm, bw: ref.t, bwMm: bwMm,
        hw0Mm: Math.max(200, hwMm - clamp(Math.round(0.08 * hwMm), 150, 300)),
        aspectRatio: ratio,
        matLabel: ref.matLabel, matObj: ref.matObj, rebarGrade: ref.rebarGrade,
        isShortWall: isShortWall, isOneLineShort: false, isSmallWall: isSmallWall,
        isBottomStrengthen: isBottomStrengthen, isYbzLayer: isYbzLayer,
        adjOpeningLeft: adjL || isOpeningBoundary(x1, y1, ref.storyNo),
        adjOpeningRight: adjR || isOpeningBoundary(x2, y2, ref.storyNo),
        jointIdL: null, jointIdR: null,
        conjugatePierId: null
      });
    });

    // 4. 识别同层共轭双肢墙（同一 wallItemId 且之间存在洞口）
    for (var pi = 0; pi < piers.length; pi++) {
      var pa = piers[pi];
      for (var pj = pi + 1; pj < piers.length; pj++) {
        var pb = piers[pj];
        if (pa.storyNo !== pb.storyNo) { continue; }
        if (pa.wallItemId != null && pb.wallItemId != null && pa.wallItemId === pb.wallItemId) {
          if (!pa.conjugatePierId) { pa.conjugatePierId = pb.id; }
          if (!pb.conjugatePierId) { pb.conjugatePierId = pa.id; }
        }
      }
    }

    // 5. 墙节点聚类（50mm 容差）与框架柱关联（END / OPENING / CORNER_L / FLANGE_T / CROSS / END_COL）
    var colMapByStory = {};
    members.forEach(function (m) {
      if (!m || m.isWallEmbed || m.isCouplingBeam || m.kind === "coupling") { return; }
      var na = nMap[m.a], nb = nMap[m.b];
      if (!na || !nb) { return; }
      var p1 = nodePos3(na, hasZ), p2 = nodePos3(nb, hasZ);
      var dz = Math.abs(p2[2] - p1[2]);
      var dh = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      if (dz < 0.5 || dh > 0.2 * dz) { return; } // 非竖向柱
      var zTop = Math.max(p1[2], p2[2]);
      var st = storyForElev(Math.min(p1[2], p2[2]), zTop);
      var sec = memSec[m.id] || { type: "rect", b: 0.4, h: 0.4 };
      (colMapByStory[st.storyNo] = colMapByStory[st.storyNo] || []).push({
        memberId: m.id, x: 0.5 * (p1[0] + p2[0]), y: 0.5 * (p1[1] + p2[1]),
        b: num(sec.b || sec.d, 0.4), h: num(sec.h || sec.d, 0.4), sec: sec
      });
    });

    var wallJoints = [];
    var jSeq = 1;
    function findOrCreateJoint(storyNo, storyIdx, zBot, zTop, x, y) {
      for (var ji = 0; ji < wallJoints.length; ji++) {
        var jt = wallJoints[ji];
        if (jt.storyNo === storyNo && Math.hypot(jt.x - x, jt.y - y) <= 0.055) { return jt; }
      }
      var nJt = {
        id: "WJ" + (jSeq++), storyNo: storyNo, storyIdx: storyIdx,
        zBot: zBot, zTop: zTop, Hw: Math.max(0.5, zTop - zBot),
        x: x, y: y, branches: [], endCol: null, type: "END", isOpening: false
      };
      wallJoints.push(nJt);
      return nJt;
    }

    piers.forEach(function (pr) {
      var jL = findOrCreateJoint(pr.storyNo, pr.storyIdx, pr.zBot, pr.zTop, pr.x1, pr.y1);
      jL.branches.push({ pierId: pr.id, end: "L", dx: pr.ux, dy: pr.uy, bwMm: pr.bwMm, hwMm: pr.hwMm, adjOpening: pr.adjOpeningLeft });
      if (pr.adjOpeningLeft) { jL.isOpening = true; }
      pr.jointIdL = jL.id;

      var jR = findOrCreateJoint(pr.storyNo, pr.storyIdx, pr.zBot, pr.zTop, pr.x2, pr.y2);
      jR.branches.push({ pierId: pr.id, end: "R", dx: -pr.ux, dy: -pr.uy, bwMm: pr.bwMm, hwMm: pr.hwMm, adjOpening: pr.adjOpeningRight });
      if (pr.adjOpeningRight) { jR.isOpening = true; }
      pr.jointIdR = jR.id;
    });

    wallJoints.forEach(function (jt) {
      var cols = colMapByStory[jt.storyNo] || [];
      for (var ci = 0; ci < cols.length; ci++) {
        if (Math.hypot(cols[ci].x - jt.x, cols[ci].y - jt.y) <= 0.15) {
          var maxBw = 0;
          jt.branches.forEach(function (br) { if (br.bwMm > maxBw) { maxBw = br.bwMm; } });
          if (Math.max(cols[ci].b, cols[ci].h) * 1000 > maxBw + 30) {
            jt.endCol = cols[ci];
          }
          break;
        }
      }
      var nb = jt.branches.length;
      if (jt.endCol) { jt.type = "END_COL"; }
      else if (nb >= 4) { jt.type = "CROSS"; }
      else if (nb === 3) { jt.type = "FLANGE_T"; }
      else if (nb === 2) {
        var dot = Math.abs(jt.branches[0].dx * jt.branches[1].dx + jt.branches[0].dy * jt.branches[1].dy);
        jt.type = (dot < 0.85) ? "CORNER_L" : "END";
      } else {
        jt.type = jt.isOpening ? "OPENING" : "END";
      }
    });

    // 标记一字形无翼缘短肢剪力墙
    var jById = {};
    wallJoints.forEach(function (jt) { jById[jt.id] = jt; });
    piers.forEach(function (pr) {
      var jL = jById[pr.jointIdL], jR = jById[pr.jointIdR];
      var hasFlangeL = jL && (jL.type === "CORNER_L" || jL.type === "FLANGE_T" || jL.type === "CROSS" || jL.type === "END_COL");
      var hasFlangeR = jR && (jR.type === "CORNER_L" || jR.type === "FLANGE_T" || jR.type === "CROSS" || jR.type === "END_COL");
      pr.hasFlangeL = !!hasFlangeL;
      pr.hasFlangeR = !!hasFlangeR;
      if (pr.isShortWall && !hasFlangeL && !hasFlangeR) { pr.isOneLineShort = true; }
    });

    // 6. 组合墙群组（M6：同层 L/T/+/C 连通墙肢，供 composite 模式整体二维纤维 PMM）
    var pIdxById = {};
    piers.forEach(function (p, i) { pIdxById[p.id] = i; });
    var cpPar = new Array(piers.length);
    for (var ck = 0; ck < piers.length; ck++) { cpPar[ck] = ck; }
    function cFind(x) { while (cpPar[x] !== x) { cpPar[x] = cpPar[cpPar[x]]; x = cpPar[x]; } return x; }
    wallJoints.forEach(function (jt) {
      if (jt.branches.length < 2) { return; }
      var r0 = cFind(pIdxById[jt.branches[0].pierId]);
      for (var bi = 1; bi < jt.branches.length; bi++) {
        var rb = cFind(pIdxById[jt.branches[bi].pierId]);
        if (rb !== r0) { cpPar[rb] = r0; }
      }
    });
    var cgMap = {};
    for (var cg = 0; cg < piers.length; cg++) {
      var crt = cFind(cg);
      (cgMap[crt] = cgMap[crt] || []).push(piers[cg].id);
    }
    var compositeGroups = [];
    Object.keys(cgMap).forEach(function (gk) {
      if (cgMap[gk].length >= 2) {
        compositeGroups.push({ id: "CW" + (compositeGroups.length + 1), pierIds: cgMap[gk] });
      }
    });

    return {
      hasZ: hasZ, stories: stories,
      baseElev: baseElev, strengthenTopElev: strengthenTopElev,
      piers: piers, wallJoints: wallJoints,
      sills: sills, spandrels: spandrels,
      areaToPierId: areaToPierId,
      compositeGroups: compositeGroups
    };
  }

  /* ==================== §2 壳元张量旋转与精确剖切积分 ==================== */

  function inferElemFrame(poly3, planeHint) {
    if (planeHint === "xz") { return { e1: [1, 0, 0], e2: [0, 0, 1], e3: [0, -1, 0] }; }
    if (planeHint === "yz") { return { e1: [0, 1, 0], e2: [0, 0, 1], e3: [1, 0, 0] }; }
    if (planeHint === "xy") { return { e1: [1, 0, 0], e2: [0, 1, 0], e3: [0, 0, 1] }; }
    if (!poly3 || poly3.length < 3) { return { e1: [1, 0, 0], e2: [0, 0, 1], e3: [0, -1, 0] }; }
    var p0 = poly3[0], p1 = poly3[1], p2 = poly3[2];
    var v1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    var l1 = Math.hypot(v1[0], v1[1], v1[2]) || 1;
    var e1 = [v1[0] / l1, v1[1] / l1, v1[2] / l1];
    var v2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    var e3 = [e1[1] * v2[2] - e1[2] * v2[1], e1[2] * v2[0] - e1[0] * v2[2], e1[0] * v2[1] - e1[1] * v2[0]];
    var l3 = Math.hypot(e3[0], e3[1], e3[2]) || 1;
    e3 = [e3[0] / l3, e3[1] / l3, e3[2] / l3];
    var e2 = [e3[1] * e1[2] - e3[2] * e1[1], e3[2] * e1[0] - e3[0] * e1[2], e3[0] * e1[1] - e3[1] * e1[0]];
    return { e1: e1, e2: e2, e3: e3 };
  }

  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

  // 平面应力/膜力与弯矩张量从单元局部基 (e1, e2) 旋转到墙肢标准基 (e_s=(ux,uy,0), e_z=(0,0,1))
  function rotateMembraneToWall(nx1, ny2, nxy12, m1, m2, m12, fr, ux, uy) {
    var es = [ux, uy, 0];
    var c = dot3(fr.e1, es);
    var s = dot3(fr.e2, es);
    var ez = [0, 0, 1];
    var cz = dot3(fr.e1, ez);
    var sz = dot3(fr.e2, ez);
    // 通用二阶张量投影：T_ab = e_a^T * S * e_b，兼容任意节点绕序与倾斜单元
    var nss = c * c * nx1 + s * s * ny2 + 2 * c * s * nxy12;
    var nzz = cz * cz * nx1 + sz * sz * ny2 + 2 * cz * sz * nxy12;
    var nsz = c * cz * nx1 + s * sz * ny2 + (c * sz + s * cz) * nxy12;
    var mss = c * c * m1 + s * s * m2 + 2 * c * s * m12;
    var mzz = cz * cz * m1 + sz * sz * m2 + 2 * cz * sz * m12;
    var msz = c * cz * m1 + s * sz * m2 + (c * sz + s * cz) * m12;
    return { nss: nss, nzz: nzz, nsz: nsz, mss: mss, mzz: mzz, msz: msz };
  }

  // 在墙肢局部平面 (s, z) 内对任意凸/凹多边形与水平线 z = zCut 求交线段 [sMin, sMax]
  function clipPolyAtConst(poly2, axisIdx, val) {
    var sMin = Infinity, sMax = -Infinity, hit = false;
    var other = axisIdx === 0 ? 1 : 0;
    var n = poly2.length;
    for (var i = 0; i < n; i++) {
      var p = poly2[i], q = poly2[(i + 1) % n];
      var a = p[axisIdx] - val, b = q[axisIdx] - val;
      if (Math.abs(a) <= 1e-10) {
        if (p[other] < sMin) { sMin = p[other]; }
        if (p[other] > sMax) { sMax = p[other]; }
        hit = true;
      }
      if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
        var t = a / (a - b);
        var x = p[other] + t * (q[other] - p[other]);
        if (x < sMin) { sMin = x; }
        if (x > sMax) { sMax = x; }
        hit = true;
      }
    }
    if (!hit || !(sMax - sMin > 1e-9)) { return null; }
    return [sMin, sMax];
  }

  function getElemPoly3(ae, allPts, hasZ) {
    var poly3 = [];
    var g = ae.g || [];
    for (var i = 0; i < g.length; i++) {
      var p = allPts[g[i]];
      if (!p) { return null; }
      if (p.length >= 3) { poly3.push([p[0], p[1], p[2]]); }
      else if (hasZ) { poly3.push([p[0], 0, p[1]]); }
      else { poly3.push([p[0], 0, p[1]]); }
    }
    return poly3;
  }

  function preparePierElems(pier, areaElems, allPts, hasZ) {
    var idSet = {};
    pier.areaIds.forEach(function (aid) { idSet[aid] = true; });
    var out = [];
    var zRowSet = [];
    for (var i = 0; i < areaElems.length; i++) {
      var ae = areaElems[i];
      if (!ae || !idSet[ae.aid]) { continue; }
      var poly3 = getElemPoly3(ae, allPts, hasZ);
      if (!poly3 || poly3.length < 3) { continue; }
      var poly2 = poly3.map(function (p) {
        return [(p[0] - pier.x1) * pier.ux + (p[1] - pier.y1) * pier.uy, p[2] - pier.zBot];
      });
      var zMin = Infinity, zMax = -Infinity, sMin = Infinity, sMax = -Infinity;
      for (var k = 0; k < poly2.length; k++) {
        if (poly2[k][0] < sMin) { sMin = poly2[k][0]; }
        if (poly2[k][0] > sMax) { sMax = poly2[k][0]; }
        if (poly2[k][1] < zMin) { zMin = poly2[k][1]; }
        if (poly2[k][1] > zMax) { zMax = poly2[k][1]; }
      }
      var fr = ae.fr || inferElemFrame(poly3, ae.plane);
      var zc = 0.5 * (zMin + zMax);
      var foundZ = false;
      for (var zi = 0; zi < zRowSet.length; zi++) { if (Math.abs(zRowSet[zi] - zc) < 0.02) { foundZ = true; break; } }
      if (!foundZ) { zRowSet.push(zc); }
      out.push({ ae: ae, idx: i, poly2: poly2, zMin: zMin, zMax: zMax, sMin: sMin, sMax: sMax, fr: fr, t: num(ae.t, pier.bw) });
    }
    zRowSet.sort(function (a, b) { return a - b; });
    return { items: out, zRows: zRowSet };
  }

  // 在给定局部高度 zCut 水平剖切积分，返回 { N(压+), V, M(面内), Mout(面外), xtFem, tFem, hitLen }
  function integratePrepAtZ(pier, prep, zCut, stressGetter) {
    var halfHw = pier.hw * 0.5;
    var N = 0, V = 0, M = 0, Mout = 0, xtFem = 0, tFem = 0, hitLen = 0;
    var items = prep.items;
    // 半开区间 [zMin, zMax) 防止切线恰好落在网格水平边界上时被上下两行重复计入
    var zClamped = clamp(zCut, 0, pier.Hw);
    var isTopEdge = zClamped >= pier.Hw - 1e-5;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var inRow = isTopEdge
        ? (zClamped >= it.zMin - 1e-6 && zClamped <= it.zMax + 1e-6)
        : (zClamped >= it.zMin - 1e-6 && zClamped < it.zMax - 1e-6);
      if (!inRow) { continue; }
      var seg = clipPolyAtConst(it.poly2, 1, zClamped);
      if (!seg) { continue; }
      var len = seg[1] - seg[0];
      var sMid = 0.5 * (seg[0] + seg[1]);
      var st = stressGetter(it);
      if (!st) { continue; }
      var t = it.t;
      var rot = rotateMembraneToWall(st.sx * t, st.sy * t, st.txy * t, st.mx || 0, st.my || 0, st.mxy || 0, it.fr, pier.ux, pier.uy);
      var comp = -rot.nzz; // 受压为正 (kN/m)
      N += comp * len;
      V += rot.nsz * len;
      M += comp * (sMid - halfHw) * len;
      Mout += rot.mzz * len;
      if (rot.nzz > 0) {
        xtFem += len;
        tFem += rot.nzz * len;
      }
      hitLen += len;
    }
    return { N: N, V: V, M: M, Mout: Mout, xtFem: xtFem, tFem: tFem, hitLen: hitLen };
  }

  // 取得墙肢层底 / 层顶控制截面内力（具备 ≥2 行单元时线性外推消除嵌固角点应力奇异）
  function integratePierEnds(pier, prep, stressGetter) {
    var zRows = prep.zRows;
    var zBotCtrl = Math.min(0.05 * pier.Hw, 0.15);
    var zTopCtrl = pier.Hw - Math.min(0.05 * pier.Hw, 0.15);
    function evalAt(z) { return integratePrepAtZ(pier, prep, z, stressGetter); }
    var bot, top;
    if (zRows.length >= 2) {
      var r0 = evalAt(zRows[0]), r1 = evalAt(zRows[1]);
      var dzB = zRows[1] - zRows[0];
      var kB = dzB > 1e-6 ? clamp((zBotCtrl - zRows[0]) / dzB, -1.0, 0.5) : 0;
      bot = {
        N: r0.N + (r1.N - r0.N) * kB,
        V: r0.V + (r1.V - r0.V) * kB,
        M: r0.M + (r1.M - r0.M) * kB,
        Mout: r0.Mout + (r1.Mout - r0.Mout) * kB,
        xtFem: r0.xtFem, tFem: r0.tFem, hitLen: r0.hitLen
      };
      var nR = zRows.length;
      var t0 = evalAt(zRows[nR - 1]), t1 = evalAt(zRows[nR - 2]);
      var dzT = zRows[nR - 1] - zRows[nR - 2];
      var kT = dzT > 1e-6 ? clamp((zTopCtrl - zRows[nR - 1]) / dzT, -0.5, 1.0) : 0;
      top = {
        N: t0.N + (t0.N - t1.N) * kT,
        V: t0.V + (t0.V - t1.V) * kT,
        M: t0.M + (t0.M - t1.M) * kT,
        Mout: t0.Mout + (t0.Mout - t1.Mout) * kT,
        xtFem: t0.xtFem, tFem: t0.tFem, hitLen: t0.hitLen
      };
    } else if (zRows.length === 1) {
      bot = evalAt(zRows[0]);
      top = { N: bot.N, V: bot.V, M: bot.M, Mout: bot.Mout, xtFem: bot.xtFem, tFem: bot.tFem, hitLen: bot.hitLen };
    } else {
      bot = { N: 0, V: 0, M: 0, Mout: 0, xtFem: 0, tFem: 0, hitLen: 0 };
      top = { N: 0, V: 0, M: 0, Mout: 0, xtFem: 0, tFem: 0, hitLen: 0 };
    }
    return { bot: bot, top: top };
  }

  // 壳柱沿高 11 点内力曲线（供侧栏 SVG 图）
  function integratePierProfile(pier, areaElems, allPts, hasZ, nPts) {
    var prep = preparePierElems(pier, areaElems, allPts, hasZ);
    var cnt = Math.max(3, nPts || 11);
    var pts = [];
    for (var k = 0; k < cnt; k++) {
      var frac = k / (cnt - 1);
      var z = clamp(frac * pier.Hw, 0.001, pier.Hw - 0.001);
      var r = integratePrepAtZ(pier, prep, z, function (it) {
        var s = it.ae.s;
        if (!s) { return null; }
        return { sx: s.sx, sy: s.sz != null ? s.sz : s.sy, txy: s.txz != null ? s.txz : s.txy, mx: s.mx || 0, my: s.my || 0, mxy: s.mxy || 0 };
      });
      pts.push({ z: z, frac: frac, N: r.N, V: r.V, M: r.M, Mout: r.Mout, xtFem: r.xtFem, tFem: r.tFem });
    }
    return pts;
  }

  // M6: 壳梁（洞顶深连梁 spandrel）竖向剖切积分 (N_cb, V_cb, M_cb)
  function integrateSpandrelBeam(spandrel, areaElems, allPts, hasZ) {
    var target = null;
    for (var i = 0; i < areaElems.length; i++) {
      if (areaElems[i] && areaElems[i].aid === spandrel.aid && areaElems[i].s) { target = areaElems[i]; break; }
    }
    if (!target) { return null; }
    var elems = areaElems.filter(function (ae) { return ae && ae.aid === spandrel.aid && ae.s; });
    var halfH = spandrel.Hw * 0.5;
    var items = elems.map(function (ae) {
      var poly3 = getElemPoly3(ae, allPts, hasZ);
      var poly2 = poly3.map(function (p) {
        return [(p[0] - spandrel.x1) * spandrel.ux + (p[1] - spandrel.y1) * spandrel.uy, p[2] - spandrel.zBot];
      });
      var sMin = Infinity, sMax = -Infinity;
      poly2.forEach(function (p) { if (p[0] < sMin) { sMin = p[0]; } if (p[0] > sMax) { sMax = p[0]; } });
      return { ae: ae, poly2: poly2, sMin: sMin, sMax: sMax, fr: ae.fr || inferElemFrame(poly3, ae.plane), t: num(ae.t, spandrel.t) };
    });
    function cutAtS(sCut) {
      var N = 0, V = 0, M = 0;
      var sClamped = clamp(sCut, 0, spandrel.L);
      var isRightEdge = sClamped >= spandrel.L - 1e-5;
      items.forEach(function (it) {
        var inCol = isRightEdge
          ? (sClamped >= it.sMin - 1e-6 && sClamped <= it.sMax + 1e-6)
          : (sClamped >= it.sMin - 1e-6 && sClamped < it.sMax - 1e-6);
        if (!inCol) { return; }
        var seg = clipPolyAtConst(it.poly2, 0, sClamped);
        if (!seg) { return; }
        var len = seg[1] - seg[0], zMid = 0.5 * (seg[0] + seg[1]), st = it.ae.s;
        var rot = rotateMembraneToWall(st.sx * it.t, (st.sz != null ? st.sz : st.sy) * it.t, (st.txz != null ? st.txz : st.txy) * it.t, st.mx || 0, st.my || 0, st.mxy || 0, it.fr, spandrel.ux, spandrel.uy);
        var comp = -rot.nss;
        N += comp * len;
        V += rot.nsz * len;
        M += comp * (zMid - halfH) * len;
      });
      return { N: N, V: V, M: M };
    }
    var eps = Math.min(0.05 * spandrel.L, 0.12);
    return {
      left: cutAtS(eps),
      mid: cutAtS(spandrel.L * 0.5),
      right: cutAtS(Math.max(eps, spandrel.L - eps))
    };
  }

  // 逐振型积分墙肢内力再做 CQC/SRSS 组合（供 response_spectrum.js 调用）
  function combineScalarRS(vals, method, rhoMat) {
    var n = vals.length;
    if (method === "SRSS") {
      var s = 0;
      for (var i = 0; i < n; i++) { s += vals[i] * vals[i]; }
      return Math.sqrt(Math.max(0, s));
    }
    var sum = 0;
    for (var i1 = 0; i1 < n; i1++) {
      var vi = vals[i1];
      if (!vi) { continue; }
      sum += vi * vi;
      var row = rhoMat[i1];
      for (var j = i1 + 1; j < n; j++) {
        var vj = vals[j];
        if (!vj) { continue; }
        sum += 2 * row[j] * vi * vj;
      }
    }
    return Math.sqrt(Math.max(0, sum));
  }

  function computeModalPierForces(sys, unitModePack, modeScales, rhoMat, method, storyAdjForZ) {
    if (!sys || !sys.model || !sys.areaElems || !sys.areaElems.length) { return null; }
    var model = sys.model;
    var hasWall = (model.areas || []).some(function (a) {
      if (!a || !a.nodes || a.nodes.length < 3) { return false; }
      return (a.meta && a.meta.source === "stdWall") || a.etype === "wall" || a.role === "wall" || a.isWall;
    });
    if (!hasWall) { return null; }
    var topo = buildWallTopology(model, { areaSec: sys.areaSec || {}, areaMat: sys.areaMat || {} });
    if (!topo.piers.length) { return null; }
    var isFast = !!(unitModePack && unitModePack.isFast);
    var unitFast = isFast ? unitModePack.fast : null;
    var unitAnas = isFast ? null : unitModePack;
    var nModes = isFast ? unitFast.length : unitAnas.length;
    if (!nModes) { return null; }
    var allPts = sys.all3 || sys.all;
    var is3D = !!sys.is3D;
    var out = {};
    var buf = new Float64Array(nModes);

    function combWithDomSign(arr) {
      var maxAbs = 0, sgn = 1;
      for (var m = 0; m < nModes; m++) {
        var v = arr[m];
        if (Math.abs(v) > maxAbs) { maxAbs = Math.abs(v); sgn = v < 0 ? -1 : 1; }
      }
      return sgn * combineScalarRS(arr, method, rhoMat);
    }

    topo.piers.forEach(function (pier) {
      var prep = preparePierElems(pier, sys.areaElems, allPts, is3D || topo.hasZ);
      if (!prep.items.length) { return; }
      var adj = (typeof storyAdjForZ === "function") ? storyAdjForZ(0.5 * (pier.zBot + pier.zTop)) : 1.0;
      var modalBot = [], modalTop = [];
      for (var m = 0; m < nModes; m++) {
        var sc = modeScales[m] || 0;
        var res = integratePierEnds(pier, prep, function (it) {
          if (isFast) {
            var aoff = it.idx * 8;
            var arrS = unitFast[m].areaS;
            return { sx: arrS[aoff] * sc, sy: arrS[aoff + 1] * sc, txy: arrS[aoff + 2] * sc, mx: arrS[aoff + 3] * sc, my: arrS[aoff + 4] * sc, mxy: arrS[aoff + 5] * sc };
          }
          var aeM = unitAnas[m] && unitAnas[m].areaElems && unitAnas[m].areaElems[it.idx];
          var s = aeM && aeM.s;
          if (!s) { return null; }
          return { sx: s.sx * sc, sy: (s.sz != null ? s.sz : s.sy) * sc, txy: (s.txz != null ? s.txz : s.txy) * sc, mx: (s.mx || 0) * sc, my: (s.my || 0) * sc, mxy: (s.mxy || 0) * sc };
        });
        modalBot.push(res.bot);
        modalTop.push(res.top);
      }
      function combEnd(list) {
        var obj = {};
        ["N", "V", "M", "Mout"].forEach(function (k) {
          for (var m2 = 0; m2 < nModes; m2++) { buf[m2] = list[m2][k] || 0; }
          obj[k] = combWithDomSign(buf) * adj;
        });
        var xtMax = 0, tfMax = 0;
        for (var m3 = 0; m3 < nModes; m3++) {
          if (list[m3].xtFem > xtMax) { xtMax = list[m3].xtFem; }
          if (list[m3].tFem > tfMax) { tfMax = list[m3].tFem; }
        }
        obj.xtFem = xtMax;
        obj.tFem = tfMax * adj;
        return obj;
      }
      out[pier.id] = { bot: combEnd(modalBot), top: combEnd(modalTop), method: method, adj: adj };
    });
    return out;
  }

  /* ==================== §3 墙肢正/斜截面规范设计（JGJ 3-2010） ==================== */

  // 对称配筋正截面偏心受压（JGJ 3-2010 §7.2.8，N > 0 受压 kN，M kN·m）
  function solveWallEccCompression(bw, hw, asEdgeC, fc, a1, b1, fy, Es, fyw, rhoW, Nkn, Mknm, gammaRE) {
    var hw0 = Math.max(100, hw - asEdgeC);
    var ea = Math.max(20, hw / 30);
    var N = Math.max(1e-3, Nkn * 1000); // N
    var M = Math.abs(Mknm) * 1e6;       // N·mm
    var e0 = M / N + ea;
    var e = e0 + 0.5 * hw - asEdgeC;
    var ePrime = e0 - (0.5 * hw - asEdgeC);
    var xib = b1 / (1 + fy / (Es * 0.0033));
    var fywRho = fyw * rhoW * bw;
    var gN = gammaRE * N;

    // 判别大/小偏心受压（式 7.2.8-1）
    var x = (gN + fywRho * hw0) / Math.max(a1 * fc * bw + 1.5 * fywRho, 1);
    var isLarge = (x <= xib * hw0);
    var As = 0, mode = "large_comp", over = false;
    var xLim = xib * hw0;

    if (isLarge) {
      if (x < 2 * asEdgeC) {
        As = (gN * Math.max(0, ePrime)) / Math.max(fy * (hw0 - asEdgeC), 1);
      } else {
        var xRatio = x / hw0;
        var msw = 0.5 * fyw * rhoW * bw * hw0 * hw0 * Math.max(0, 1 - xRatio - 0.5 * xRatio * xRatio);
        // 避免腹板分布筋超计入
        if (x > 0.8 * hw0) { msw = 0; }
        As = (gN * e - a1 * fc * bw * x * (hw0 - 0.5 * x) - msw) / Math.max(fy * (hw0 - asEdgeC), 1);
      }
    } else {
      // 小偏心受压（JGJ 3 §7.2.8-3）：忽略腹板竖向分布筋拉压贡献 Nsw=0, Msw=0
      mode = "small_comp";
      var lo = xLim, hi = Math.max(xLim * 1.01, hw / Math.max(b1, 0.7));
      function forceRes(xv) {
        var sigS = fy * (xv / hw0 - b1) / Math.max(xib - b1, 1e-6);
        sigS = clamp(sigS, -fy, fy);
        var concF = a1 * fc * bw * Math.min(xv, hw);
        var asReq = (gN - concF) / Math.max(fy - sigS, 1e-6);
        var capM = concF * (hw0 - 0.5 * Math.min(xv, hw)) + asReq * fy * (hw0 - asEdgeC);
        return { asReq: asReq, capM: capM, res: capM - gN * e };
      }
      // 二分求满足 M 平衡的 x
      var solX = lo, solAs = 0;
      for (var it = 0; it < 48; it++) {
        var mid = 0.5 * (lo + hi);
        var ev = forceRes(mid);
        if (ev.res > 0) { hi = mid; } else { lo = mid; }
        solX = mid; solAs = ev.asReq;
      }
      x = solX;
      // 检查纯混凝土+最大压区是否仍超限
      var maxN = (a1 * fc * bw * hw + 2 * 0.04 * bw * hw * fy) / Math.max(gammaRE, 0.5);
      if (N > maxN) { over = true; }
      As = Math.max(0, solAs);
    }

    return {
      asCalc: Math.max(0, As),
      x: x, xLim: xLim, hw0: hw0, e0: e0, ea: ea,
      mode: mode, over: over
    };
  }

  // 对称配筋正截面偏心受拉（JGJ 3-2010 §7.2.9，Nt = -N > 0 kN）
  function solveWallEccTension(bw, hw, asEdgeC, fy, fyw, rhoW, NtKn, Mknm, gammaRE) {
    var hw0 = Math.max(100, hw - asEdgeC);
    var Nt = Math.max(1e-3, NtKn * 1000);
    var M = Math.abs(Mknm) * 1e6;
    var e0 = M / Nt;
    var zS = hw0 - asEdgeC;
    var aHalf = 0.5 * hw - asEdgeC;
    var Asw = rhoW * bw * Math.max(0, hw - 2 * asEdgeC);
    var As, mode;
    if (e0 <= aHalf) {
      mode = "small_tens";
      var e = aHalf + e0;
      As = (gammaRE * Nt * e - 0.5 * fyw * Asw * zS) / Math.max(fy * zS, 1);
    } else {
      mode = "large_tens";
      var eL = e0 - aHalf;
      // 大偏心受拉近似平衡：As = (γRE * Nt * eL - 0.5 * fyw * Asw * zS) / (fy * zS)
      As = (gammaRE * Nt * (eL + zS * 0.15) - 0.5 * fyw * Asw * zS) / Math.max(fy * zS, 1);
    }
    return { asCalc: Math.max(0, As), x: 0, hw0: hw0, e0: e0, ea: 0, mode: mode, over: false };
  }

  // 斜截面受剪（JGJ 3-2010 §7.2.7, §7.2.10, §7.2.11）
  function solveWallShear(bw, hw, hw0, fc, ft, bc, fyh, Nkn, Vkn, Mknm, VunadjKn, MunadjKnm, limits, swh) {
    var gRE = limits.gammaRE;
    var V = Math.abs(Vkn) * 1000;
    var Vun = Math.max(1e-3, Math.abs(VunadjKn || Vkn) * 1000);
    var Mun = Math.abs(MunadjKnm || Mknm) * 1e6;
    var lamRaw = Mun / Math.max(Vun * hw0, 1);
    var lam = clamp(lamRaw, 1.5, 2.2);
    var vLimCoef = (limits.grade === "none") ? 0.25 : (lamRaw <= 2.5 ? 0.15 : 0.20);
    var VmaxLim = (vLimCoef * bc * fc * bw * hw0) / gRE;
    var shearSecOk = V <= VmaxLim + 1e-3;
    var shearRatio = VmaxLim > 1e-3 ? (V / VmaxLim) : 0;

    var Vc;
    if (Nkn >= 0) {
      var Np = Math.min(Nkn * 1000, 0.20 * fc * bw * hw);
      Vc = (limits.grade === "none")
        ? ((0.5 * ft * bw * hw0 + 0.13 * Np) / (lam - 0.5))
        : ((0.4 * ft * bw * hw0 + 0.10 * Np) / (lam - 0.5));
    } else {
      var Nt = Math.abs(Nkn) * 1000;
      var term = Math.max(0, 0.4 * ft * bw * hw0 - 0.10 * Nt);
      Vc = term / (lam - 0.5);
    }
    var ashOverSCalc = Math.max(0, (gRE * V - Vc) / Math.max(0.8 * fyh * hw0, 1)); // mm²/mm
    var ashOverSMin = limits.rhoMin * bw;
    var ashOverS = Math.max(ashOverSCalc, ashOverSMin);
    var ashSwhCm2 = ashOverS * swh / 100; // cm² in Swh mm
    return {
      lambda: lam, lambdaRaw: lamRaw,
      VmaxLimKn: VmaxLim / 1000, shearSecOk: shearSecOk, shearRatio: shearRatio,
      VcKn: Vc / 1000,
      ashOverSCalc: ashOverSCalc, ashOverS: ashOverS,
      ashSwhCm2: ashSwhCm2,
      rhoSh: ashOverS / Math.max(bw, 1)
    };
  }

  // 分布筋多排选筋（JGJ 3 §7.2.3: bw<=400 双排, 400<bw<=700 三排, >700 四排）
  function pickWallMeshBar(asReqPerM, bwMm, isStrengthen, rbSym, fy) {
    var layers = bwMm <= 400 ? 2 : (bwMm <= 700 ? 3 : 4);
    var maxDia = Math.max(8, Math.floor(bwMm / 10));
    var dias = [8, 10, 12, 14, 16].filter(function (d) { return d <= maxDia; });
    if (!dias.length) { dias = [8]; }
    var gaps = isStrengthen ? [200, 150, 125, 100] : [250, 200, 150, 125, 100];
    for (var i = 0; i < dias.length; i++) {
      for (var j = 0; j < gaps.length; j++) {
        var prov = layers * (Math.PI * dias[i] * dias[i] / 4) * (1000 / gaps[j]);
        if (prov >= asReqPerM - 1e-6) {
          return {
            dia: dias[i], gap: gaps[j], layers: layers, areaPerM: Math.round(prov),
            text: rbSym + dias[i] + "@" + gaps[j] + (layers > 2 ? ("(" + layers + "排)") : ""),
            shortText: rbSym + dias[i] + "@" + gaps[j]
          };
        }
      }
    }
    var dMax = dias[dias.length - 1];
    var provMax = layers * (Math.PI * dMax * dMax / 4) * 10;
    return {
      dia: dMax, gap: 100, layers: layers, areaPerM: Math.round(provMax),
      text: rbSym + dMax + "@100" + (layers > 2 ? ("(" + layers + "排)") : ""),
      shortText: rbSym + dMax + "@100"
    };
  }

  // 墙体平面外稳定验算（JGJ 3-2010 附录 D）
  function checkWallStability(pier, cProp, jL, jR, qMaxKnPerM) {
    var hasL = jL && (jL.type === "CORNER_L" || jL.type === "FLANGE_T" || jL.type === "CROSS" || jL.type === "END_COL");
    var hasR = jR && (jR.type === "CORNER_L" || jR.type === "FLANGE_T" || jR.type === "CROSS" || jR.type === "END_COL");
    var ratioHB = pier.hw / Math.max(pier.Hw, 0.5);
    var beta;
    if (hasL && hasR) {
      beta = ratioHB < 1 ? 0.85 : (ratioHB < 2 ? 0.65 : 0.45);
    } else if (hasL || hasR) {
      beta = ratioHB < 1 ? 1.00 : 0.85;
    } else {
      beta = 1.00;
    }
    var l0 = beta * pier.Hw * 1000; // mm
    var qLimNPerMm = (cProp.Ec * Math.pow(pier.bwMm, 3)) / Math.max(10 * l0 * l0, 1); // N/mm = kN/m
    return {
      beta: beta, l0Mm: Math.round(l0),
      qKnPerM: qMaxKnPerM, qLimKnPerM: qLimNPerMm,
      ok: qMaxKnPerM <= qLimNPerMm + 1e-6,
      ratio: qLimNPerMm > 1e-6 ? (qMaxKnPerM / qLimNPerMm) : 0
    };
  }

  // 生成墙肢 N-M 相关包络曲线点（对称配筋，供侧栏 SVG）
  function computePierPMCurve(bw, hw, asEdgeC, asEdgeOneSide, rhoW, cProp, rProp, gammaRE) {
    var hw0 = Math.max(100, hw - asEdgeC);
    var a1 = cProp.a1, b1 = cProp.b1, fc = cProp.fc, fy = rProp.fy;
    var pts = [];
    var nSteps = 28;
    // 纯压 → 压弯 → 纯拉
    var Nu0 = (a1 * fc * bw * hw + (2 * asEdgeOneSide + rhoW * bw * hw) * fy) / 1000 / gammaRE;
    pts.push({ N: Nu0, M: 0 });
    for (var i = 1; i < nSteps; i++) {
      var x = (1.15 - i * (1.15 / nSteps)) * hw0;
      if (x < 0.02 * hw0) { x = 0.02 * hw0; }
      var epsS = 0.0033 * (hw0 - x) / Math.max(x, 1);
      var sigS = clamp(epsS * rProp.Es, -fy, fy);
      var epsSp = 0.0033 * (x - asEdgeC) / Math.max(x, 1);
      var sigSp = clamp(epsSp * rProp.Es, -fy, fy);
      var Cc = a1 * fc * bw * Math.min(b1 * x, hw);
      var Cs = asEdgeOneSide * sigSp;
      var Ts = asEdgeOneSide * sigS;
      var webLen = Math.max(0, hw - 2 * asEdgeC);
      var xw = Math.min(b1 * x, hw);
      var webComp = clamp((xw - asEdgeC) / Math.max(webLen, 1), 0, 1);
      var Nw = rhoW * bw * webLen * fy * (webComp - (1 - webComp));
      var N = (Cc + Cs - Ts + Nw) / 1000 / gammaRE;
      var yc = 0.5 * hw - 0.5 * Math.min(b1 * x, hw);
      var ys = 0.5 * hw - asEdgeC;
      var Mw = (rhoW * bw * webLen * fy * webComp * (1 - webComp) * webLen * 0.5);
      var M = Math.abs(Cc * yc + Cs * ys + Ts * ys + Mw) / 1e6 / gammaRE;
      pts.push({ N: N, M: M });
    }
    var Nt0 = -((2 * asEdgeOneSide + rhoW * bw * hw) * fy) / 1000 / gammaRE;
    pts.push({ N: Nt0, M: 0 });
    return pts;
  }

  /* ==================== §4 边缘构件组装与自动编号 ==================== */

  function buildEdgeMembers(topo, pierResById, opts, limitsByPierId) {
    opts = opts || {};
    var edgeCombineMode = (opts.edgeCombineMode || (opts.overallCfg && opts.overallCfg.edgeCombineMode) || "sum").toLowerCase();
    var edgeMembers = [];
    var pierById = {};
    topo.piers.forEach(function (p) { pierById[p.id] = p; });

    topo.wallJoints.forEach(function (jt) {
      if (!jt.branches.length) { return; }
      // 确定边缘构件类型：若任一入射墙肢在 YBZ 层且 Uc > ybzLim，则设 YBZ；否则 GBZ
      var isYbz = false, maxGradeRank = 0, effGrade = "none", maxIntensity = 7;
      var gradeRankMap = { none: 0, "4": 1, "3": 2, "2": 3, "1": 4 };
      var isStrengthen = false;
      var maxHwMm = 0, maxBwMm = 0, matLabel = "C30", rbGrade = "HRB400";
      var asList = [], overlapWebAs = 0;
      var branchInfo = [];

      jt.branches.forEach(function (br) {
        var pr = pierById[br.pierId];
        var pRes = pierResById[br.pierId];
        var lim = limitsByPierId[br.pierId];
        if (!pr || !pRes || !lim) { return; }
        if (gradeRankMap[lim.grade] > maxGradeRank) {
          maxGradeRank = gradeRankMap[lim.grade]; effGrade = lim.grade;
        }
        if (lim.intensity > maxIntensity) { maxIntensity = lim.intensity; }
        if (pr.isBottomStrengthen) { isStrengthen = true; }
        if (pr.isYbzLayer && pRes.muN > lim.ybzLim) { isYbz = true; }
        if (pr.hwMm > maxHwMm) { maxHwMm = pr.hwMm; }
        if (pr.bwMm > maxBwMm) { maxBwMm = pr.bwMm; matLabel = pr.matLabel; rbGrade = pr.rebarGrade; }
        var asEnd = (br.end === "L") ? pRes.asL : pRes.asR;
        asList.push(asEnd);
        if (jt.branches.length >= 2) {
          overlapWebAs += pRes.rhoSv * pr.bwMm * Math.min(pr.bwMm, 300) * 0.5;
        }
        branchInfo.push({
          pierId: pr.id, pierCode: pr.code, end: br.end,
          dx: br.dx, dy: br.dy, bwMm: pr.bwMm, hwMm: pr.hwMm, asCalc: asEnd
        });
      });

      var edgeKind = jt.endCol ? (isYbz ? "YBZ-DZ" : "DZ") : (isYbz ? "YBZ" : "GBZ");
      var shapeType = (jt.type === "CROSS") ? "+" : (jt.type === "FLANGE_T" ? "T" : (jt.type === "CORNER_L" ? "L" : "I"));
      var limE = getWallLimits(effGrade, maxIntensity, false, false);
      var cProp = concOf(matLabel);
      var rProp = rebarOf(rbGrade);

      // 特征长度 lc 与阴影区长度 (JGJ 3 表 7.2.15 & 图 7.2.15/7.2.16)
      var lcFactor = (effGrade === "1") ? 0.20 : 0.15;
      if (shapeType !== "I" && isYbz) { lcFactor = (effGrade === "1") ? 0.20 : 0.15; }
      var lcMm = Math.max(400, Math.ceil((lcFactor * maxHwMm) / 50) * 50);
      var lShadowMm, lNonShadowMm = 0, flangeExtMm = 0;
      if (isYbz) {
        if (shapeType === "I") {
          lShadowMm = Math.max(maxBwMm, Math.ceil(lcMm * 0.5 / 50) * 50, 400);
        } else {
          lShadowMm = Math.max(maxBwMm + 300, Math.ceil(lcMm * 0.5 / 50) * 50, 400);
          flangeExtMm = Math.max(maxBwMm, 300);
        }
        lNonShadowMm = Math.max(0, lcMm - lShadowMm);
      } else {
        // GBZ
        if (shapeType === "I") {
          lShadowMm = Math.max(maxBwMm, 400);
        } else {
          lShadowMm = Math.max(maxBwMm + 300, 400);
          flangeExtMm = 300;
        }
        lcMm = lShadowMm;
      }

      // 计算阴影区面积 Ac（mm²）
      var Ac = 0;
      if (shapeType === "I") {
        Ac = maxBwMm * lShadowMm;
      } else if (shapeType === "L") {
        Ac = maxBwMm * lShadowMm + maxBwMm * flangeExtMm;
      } else if (shapeType === "T") {
        Ac = maxBwMm * lShadowMm + 2 * maxBwMm * flangeExtMm;
      } else {
        Ac = 4 * maxBwMm * Math.max(flangeExtMm, 300) + maxBwMm * maxBwMm;
      }

      // 纵筋组装：YJK 默认叠加法 (sum) 扣除翼缘重叠腹板筋，可选 max 模式
      var asCalcRaw = 0;
      if (edgeCombineMode === "max") {
        asList.forEach(function (v) { if (v > asCalcRaw) { asCalcRaw = v; } });
      } else {
        asList.forEach(function (v) { asCalcRaw += v; });
        if (jt.branches.length >= 2) { asCalcRaw = Math.max(0, asCalcRaw - overlapWebAs); }
      }
      if (jt.endCol) {
        var colMinAs = 0.006 * jt.endCol.b * jt.endCol.h * 1e6;
        asCalcRaw = Math.max(asCalcRaw, colMinAs);
      }

      // 最小构造纵筋
      var rhoEdgeMin, minBarsCnt, minBarDia;
      if (isYbz) {
        if (effGrade === "1") { rhoEdgeMin = 0.012; minBarsCnt = 8; minBarDia = 16; }
        else if (effGrade === "2") { rhoEdgeMin = 0.010; minBarsCnt = 6; minBarDia = 16; }
        else { rhoEdgeMin = 0.010; minBarsCnt = 6; minBarDia = 14; }
      } else if (isStrengthen) {
        if (effGrade === "1") { rhoEdgeMin = 0.010; minBarsCnt = 6; minBarDia = 16; }
        else if (effGrade === "2") { rhoEdgeMin = 0.008; minBarsCnt = 6; minBarDia = 14; }
        else if (effGrade === "3") { rhoEdgeMin = 0.006; minBarsCnt = 6; minBarDia = 12; }
        else { rhoEdgeMin = 0.005; minBarsCnt = 4; minBarDia = 12; }
      } else {
        if (effGrade === "1") { rhoEdgeMin = 0.008; minBarsCnt = 6; minBarDia = 14; }
        else if (effGrade === "2") { rhoEdgeMin = 0.006; minBarsCnt = 6; minBarDia = 12; }
        else if (effGrade === "3") { rhoEdgeMin = 0.005; minBarsCnt = 4; minBarDia = 12; }
        else { rhoEdgeMin = 0.004; minBarsCnt = 4; minBarDia = 12; }
      }
      var asMin = Math.max(rhoEdgeMin * Ac, minBarsCnt * Math.PI * minBarDia * minBarDia / 4);
      var asNeed = Math.max(asCalcRaw, asMin);

      // 优选同直径实配纵筋方案（12 ~ 28mm），强制校核净距 >= max(25mm, d)（GB 50010 §9.2.1）
      var edgeDias = [12, 14, 16, 18, 20, 22, 25, 28].filter(function (d) { return d >= minBarDia; });
      var chosenDia = edgeDias[0] || 16, chosenN = minBarsCnt, chosenArea = 0;
      var bestFound = false;
      var fallbackCandidate = null;
      for (var di = 0; di < edgeDias.length; di++) {
        var d = edgeDias[di];
        var a1b = Math.PI * d * d / 4;
        var nNeed = Math.max(minBarsCnt, Math.ceil(asNeed / a1b));
        if (nNeed % 2 === 1) { nNeed++; }
        var maxBarsPerShape = shapeType === "I" ? 16 : (shapeType === "L" ? 22 : 28);
        if (nNeed <= maxBarsPerShape) {
          if (!fallbackCandidate) { fallbackCandidate = { d: d, n: nNeed, a: nNeed * a1b }; }
          var trialGeo = layoutEdgeSectionGeometry({
            bwMm: maxBwMm, lShadowMm: lShadowMm, flangeExtMm: flangeExtMm,
            shapeType: shapeType, hoopDia: 10, barDia: d, barCount: nNeed
          });
          if (trialGeo.spacingOk) {
            chosenDia = d; chosenN = nNeed; chosenArea = nNeed * a1b;
            bestFound = true; break;
          }
        }
      }
      if (!bestFound) {
        if (fallbackCandidate) {
          chosenDia = fallbackCandidate.d; chosenN = fallbackCandidate.n; chosenArea = fallbackCandidate.a;
        } else {
          chosenDia = 25;
          var a25 = Math.PI * 25 * 25 / 4;
          chosenN = Math.max(minBarsCnt, Math.ceil(asNeed / a25));
          if (chosenN % 2 === 1) { chosenN++; }
          chosenArea = chosenN * a25;
        }
      }

      // 配箍特征值 λv 与体积配箍率 ρv（JGJ 3 §7.2.15 注3：低于 C35 时仍按 C35 fc=16.7MPa 计算！）
      var fcEff = Math.max(cProp.fc, 16.7);
      var lambdaV = isYbz ? limE.lambdaV : 0;
      var rhoVReq = isYbz ? (lambdaV * fcEff / Math.max(rProp.fyv, 270)) : 0;
      var hoopDia = (isYbz || isStrengthen) ? 8 : 6;
      var hoopGap = isYbz ? (effGrade === "1" ? 100 : 150) : (isStrengthen ? 150 : ((effGrade === "1" || effGrade === "2") ? 150 : 200));
      if (isYbz && rhoVReq > 0) {
        // 简算矩形核芯面积体积配箍率（扣减最多 30% 水平分布筋折算贡献）
        var cMm = 20;
        var bCore = Math.max(100, maxBwMm - 2 * cMm);
        var lCore = Math.max(200, lShadowMm - 2 * cMm);
        var hDias = [8, 10, 12];
        var hGaps = effGrade === "1" ? [100] : [150, 100];
        var pickedHoop = false;
        for (var hi = 0; hi < hDias.length && !pickedHoop; hi++) {
          for (var gi = 0; gi < hGaps.length && !pickedHoop; gi++) {
            var hd = hDias[hi], hg = hGaps[gi];
            var a1h = Math.PI * hd * hd / 4;
            var nLegX = 2 + Math.floor(lCore / 250);
            var nLegY = 2;
            var rhoVProv = (nLegX * bCore * a1h + nLegY * lCore * a1h) / Math.max(bCore * lCore * hg, 1);
            if (rhoVProv * 1.15 >= rhoVReq) { hoopDia = hd; hoopGap = hg; pickedHoop = true; }
          }
        }
      }
      var barSpec = chosenN + rProp.sym + chosenDia;
      var hoopSpec = rProp.sym + hoopDia + "@" + hoopGap;
      var dimsKey = shapeType + ":" + maxBwMm + "x" + lShadowMm + (flangeExtMm ? ("+" + flangeExtMm) : "");

      // 生成边缘构件阴影区世界坐标多边形（用于平面简图与 DXF）
      var polyWorld = [];
      if (shapeType === "I" && branchInfo.length >= 1) {
        var b0 = branchInfo[0];
        var halfT = (b0.bwMm / 1000) * 0.5;
        var lenS = lShadowMm / 1000;
        var nx0 = -b0.dy, ny0 = b0.dx;
        polyWorld = [
          { x: jt.x + nx0 * halfT, y: jt.y + ny0 * halfT },
          { x: jt.x + b0.dx * lenS + nx0 * halfT, y: jt.y + b0.dy * lenS + ny0 * halfT },
          { x: jt.x + b0.dx * lenS - nx0 * halfT, y: jt.y + b0.dy * lenS - ny0 * halfT },
          { x: jt.x - nx0 * halfT, y: jt.y - ny0 * halfT }
        ];
      } else {
        // L / T / + / DZ 简化外包阴影轮廓（沿各肢伸出 lExt）
        var minX = jt.x - maxBwMm / 2000, maxX = jt.x + maxBwMm / 2000;
        var minY = jt.y - maxBwMm / 2000, maxY = jt.y + maxBwMm / 2000;
        var extM = Math.max(flangeExtMm, 300) / 1000;
        branchInfo.forEach(function (bi) {
          var ex = jt.x + bi.dx * extM, ey = jt.y + bi.dy * extM;
          if (ex < minX) { minX = ex; } if (ex > maxX) { maxX = ex; }
          if (ey < minY) { minY = ey; } if (ey > maxY) { maxY = ey; }
        });
        polyWorld = [
          { x: minX, y: minY }, { x: maxX, y: minY },
          { x: maxX, y: maxY }, { x: minX, y: maxY }
        ];
      }

      // 壳元拉应力区校核提示
      var maxXtFemMm = 0;
      branchInfo.forEach(function (bi) {
        var pr = pierResById[bi.pierId];
        if (pr && pr.xtFemMm > maxXtFemMm) { maxXtFemMm = pr.xtFemMm; }
      });
      var femWarn = (isYbz && maxXtFemMm > lcMm * 1.15);

      edgeMembers.push({
        jointId: jt.id, storyNo: jt.storyNo, storyIdx: jt.storyIdx,
        x: jt.x, y: jt.y, zBot: jt.zBot, zTop: jt.zTop,
        edgeKind: edgeKind, isYbz: isYbz, shapeType: shapeType,
        bwMm: maxBwMm, lcMm: lcMm, lShadowMm: lShadowMm, lNonShadowMm: lNonShadowMm, flangeExtMm: flangeExtMm,
        Ac: Math.round(Ac), matLabel: matLabel, fcEff: fcEff,
        asCalcCm2: +(asCalcRaw / 100).toFixed(2),
        asMinCm2: +(asMin / 100).toFixed(2),
        asNeedCm2: +(asNeed / 100).toFixed(2),
        asProvCm2: +(chosenArea / 100).toFixed(2),
        rhoProvPct: +(chosenArea / Math.max(Ac, 1) * 100).toFixed(2),
        barDia: chosenDia, barCount: chosenN, barSpec: barSpec,
        hoopDia: hoopDia, hoopGap: hoopGap, hoopSpec: hoopSpec,
        lambdaV: lambdaV, rhoVReqPct: +(rhoVReq * 100).toFixed(2),
        combineMode: edgeCombineMode,
        branches: branchInfo,
        polyWorld: polyWorld,
        femXtMm: Math.round(maxXtFemMm),
        femWarn: femWarn,
        hashKey: edgeKind + "|" + dimsKey + "|" + barSpec + "|" + hoopSpec,
        code: ""
      });
    });

    // 归并编号：按类型分组，同层内按 (y, x) 自左下向右上编为 YBZ1, YBZ2... / GBZ1... / DZ1...
    var byStory = {};
    edgeMembers.forEach(function (em) {
      (byStory[em.storyNo] = byStory[em.storyNo] || []).push(em);
    });
    Object.keys(byStory).forEach(function (stNo) {
      var list = byStory[stNo].sort(function (a, b) {
        if (Math.abs(a.y - b.y) > 0.1) { return a.y - b.y; }
        return a.x - b.x;
      });
      var hashToCode = {};
      var seq = { YBZ: 1, GBZ: 1, DZ: 1, "YBZ-DZ": 1 };
      list.forEach(function (em) {
        if (!hashToCode[em.hashKey]) {
          var pfx = em.edgeKind;
          hashToCode[em.hashKey] = pfx + (seq[pfx]++);
        }
        em.code = hashToCode[em.hashKey];
      });
    });

    return edgeMembers;
  }

  /* ==================== §4B 组合墙肢（L/T/+/C）二维纤维截面双向偏压 PMM ==================== */

  // 支持数组 [{id,name,pierIds,areaIds,wallItemIds}] 或紧凑字符串 "CW1: W1,W2; CW2: A3,A4"
  function parseCompositeWallSets(raw) {
    if (!raw) { return []; }
    if (Array.isArray(raw)) {
      return raw.map(function (it, idx) {
        if (!it) { return null; }
        return {
          id: it.id || ("CW" + (idx + 1)),
          name: it.name || it.id || ("组合墙" + (idx + 1)),
          pierIds: Array.isArray(it.pierIds) ? it.pierIds.slice() : [],
          areaIds: Array.isArray(it.areaIds) ? it.areaIds.map(Number).filter(isFinite) : [],
          wallItemIds: Array.isArray(it.wallItemIds) ? it.wallItemIds.map(String) : []
        };
      }).filter(Boolean);
    }
    var txt = String(raw || "").trim();
    if (!txt) { return []; }
    var out = [];
    txt.split(/[;\n；]+/).forEach(function (part, idx) {
      var seg = part.trim();
      if (!seg) { return; }
      var kv = seg.split(/[:：]/);
      var name = kv.length > 1 ? kv[0].trim() : ("CW" + (idx + 1));
      var body = kv.length > 1 ? kv.slice(1).join(":") : kv[0];
      var pierIds = [], areaIds = [], wallItemIds = [];
      body.split(/[,\s，、]+/).forEach(function (tok) {
        var t = tok.trim();
        if (!t) { return; }
        if (/^WP\d+$/i.test(t)) { pierIds.push(t.toUpperCase()); }
        else if (/^A?(\d+)$/i.test(t)) { areaIds.push(Number(t.replace(/^A/i, ""))); }
        else { wallItemIds.push(t); }
      });
      if (pierIds.length + areaIds.length + wallItemIds.length >= 2) {
        out.push({ id: "CW" + (out.length + 1), name: name, pierIds: pierIds, areaIds: areaIds, wallItemIds: wallItemIds });
      }
    });
    return out;
  }

  function resolveCompositeGroups(topo, pierResById, wallDesignMode, rawSets) {
    var parsed = parseCompositeWallSets(rawSets);
    var groups = [];
    var usedKey = {};

    function pushGroup(id, name, pierIdList, isCustom) {
      var uniq = [];
      pierIdList.forEach(function (pid) { if (pierResById[pid] && uniq.indexOf(pid) < 0) { uniq.push(pid); } });
      if (uniq.length < 2) { return; }
      uniq.sort();
      var k = uniq.join(",");
      if (usedKey[k]) { return; }
      usedKey[k] = true;
      groups.push({ id: id, name: name || id, pierIds: uniq, isCustom: !!isCustom });
    }

    // 1) 用户局部指定的组合墙肢（无论 wallDesignMode 为 pier / selected / composite，显式指定均生效）
    if (parsed.length) {
      var pByStory = {};
      topo.piers.forEach(function (pr) { (pByStory[pr.storyNo] = pByStory[pr.storyNo] || []).push(pr); });
      parsed.forEach(function (spec, sIdx) {
        Object.keys(pByStory).forEach(function (stNo) {
          var matched = [];
          pByStory[stNo].forEach(function (pr) {
            if (spec.pierIds.indexOf(pr.id) >= 0) { matched.push(pr.id); return; }
            if (spec.wallItemIds.length && pr.wallItemId != null && spec.wallItemIds.indexOf(String(pr.wallItemId)) >= 0) { matched.push(pr.id); return; }
            if (spec.areaIds.length && pr.areaIds.some(function (aid) { return spec.areaIds.indexOf(Number(aid)) >= 0; })) { matched.push(pr.id); }
          });
          if (matched.length >= 2) {
            pushGroup((spec.id || ("CW" + (sIdx + 1))) + "_S" + stNo, spec.name || spec.id, matched, true);
          }
        });
      });
    }

    // 2) 全楼自动组合墙模式（L/T/+/C 连通墙肢）
    if (wallDesignMode === "composite" && topo.compositeGroups.length) {
      topo.compositeGroups.forEach(function (cg) {
        pushGroup(cg.id, cg.id, cg.pierIds, false);
      });
    }
    return groups;
  }

  function buildCompositeFibers(groupPiers, groupEdges, rhoW) {
    // 计算组合截面毛形心 (cx, cy)（单位：m）与毛惯性矩
    var totA = 0, cx = 0, cy = 0;
    groupPiers.forEach(function (p) {
      var a = p.bw * p.hw;
      totA += a; cx += p.cx * a; cy += p.cy * a;
    });
    cx /= Math.max(totA, 1e-9);
    cy /= Math.max(totA, 1e-9);

    var Ix = 0, Iy = 0, Ixy = 0, fcSum = 0;
    var concFibers = []; // { x, y, dA, a1fc, b1 } (mm, mm², MPa)
    var webFibers = [];  // { x, y, dA, fy, Es }

    groupPiers.forEach(function (p) {
      var cP = concOf(p.matLabel);
      var rP = rebarOf(p.rebarGrade || "HRB400");
      var aM2 = p.bw * p.hw;
      fcSum += cP.fc * aM2;
      // 平行轴定理估算毛截面惯性矩
      var Iloc = p.bw * Math.pow(p.hw, 3) / 12;
      var dxM = p.cx - cx, dyM = p.cy - cy;
      Ix += Iloc * p.uy * p.uy + aM2 * dyM * dyM;
      Iy += Iloc * p.ux * p.ux + aM2 * dxM * dxM;
      Ixy += Iloc * p.ux * p.uy + aM2 * dxM * dyM;

      var nAlong = clamp(Math.round(p.hw / 0.30), 6, 14);
      var nThick = 2;
      var ds = p.hw / nAlong;
      var dt = p.bw / nThick;
      var dAc = ds * dt * 1e6; // mm²
      var nx = -p.uy, ny = p.ux;
      var pRho = (rhoW > 0) ? rhoW : getWallLimits(p.grade, p.intensity, p.isShortWall, p.isOneLineShort).rhoMin;
      var dAw = pRho * p.bw * ds * 1e6; // mm²

      for (var ia = 0; ia < nAlong; ia++) {
        var sLoc = -0.5 * p.hw + (ia + 0.5) * ds;
        var wx = p.cx + p.ux * sLoc - cx;
        var wy = p.cy + p.uy * sLoc - cy;
        webFibers.push({ x: wx * 1000, y: wy * 1000, dA: dAw, fy: rP.fy, Es: rP.Es });
        for (var it = 0; it < nThick; it++) {
          var tLoc = -0.5 * p.bw + (it + 0.5) * dt;
          concFibers.push({
            x: (wx + nx * tLoc) * 1000,
            y: (wy + ny * tLoc) * 1000,
            dA: dAc,
            a1fc: cP.a1 * cP.fc,
            b1: cP.b1
          });
        }
      }
    });

    // 边缘构件集中纵筋节点（按阴影区面积 Ac 加权分配组合计算需筋）
    var totAc = 0;
    groupEdges.forEach(function (em) { totAc += Math.max(em.Ac || 80000, 1); });
    var edgeNodes = groupEdges.map(function (em) {
      var rP = rebarOf(em.rebarGrade || "HRB400");
      var w = Math.max(em.Ac || 80000, 1) / Math.max(totAc, 1);
      return {
        jointId: em.jointId,
        code: em.code,
        x: (em.x - cx) * 1000,
        y: (em.y - cy) * 1000,
        w: w,
        asMin: Math.max((em.asMinCm2 || 0) * 100, 400),
        fy: rP.fy,
        Es: rP.Es
      };
    });

    return {
      cx: cx, cy: cy,
      totA: totA, fcAvg: fcSum / Math.max(totA, 1e-9),
      Ix: Ix, Iy: Iy, Ixy: Ixy,
      concFibers: concFibers, webFibers: webFibers, edgeNodes: edgeNodes
    };
  }

  function evalCompositeSectionCap(fibers, edgeAsList, cosT, sinT, sMin, sMax, cMm, gammaRE) {
    var epsCU = 0.0033;
    var sNA = sMax - cMm;
    var N = 0, Mx = 0, My = 0;
    var cf = fibers.concFibers;
    for (var i = 0; i < cf.length; i++) {
      var f = cf[i];
      var s = f.x * cosT + f.y * sinT;
      if (s >= sMax - f.b1 * cMm) {
        var fcF = f.a1fc * f.dA;
        N += fcF;
        Mx += fcF * f.y;
        My += fcF * f.x;
      }
    }
    var wf = fibers.webFibers;
    var invC = 1 / Math.max(cMm, 1);
    for (var j = 0; j < wf.length; j++) {
      var w = wf[j];
      var sw = w.x * cosT + w.y * sinT;
      var epsW = epsCU * (sw - sNA) * invC;
      var sigW = clamp(epsW * w.Es, -w.fy, w.fy);
      var fW = sigW * w.dA;
      N += fW;
      Mx += fW * w.y;
      My += fW * w.x;
    }
    var en = fibers.edgeNodes;
    for (var k = 0; k < en.length; k++) {
      var e = en[k];
      var se = e.x * cosT + e.y * sinT;
      var epsE = epsCU * (se - sNA) * invC;
      var sigE = clamp(epsE * e.Es, -e.fy, e.fy);
      var fE = sigE * edgeAsList[k];
      N += fE;
      Mx += fE * e.y;
      My += fE * e.x;
    }
    var invG = 1 / Math.max(gammaRE || 0.85, 0.5);
    return { N: (N / 1000) * invG, Mx: (Mx / 1e6) * invG, My: (My / 1e6) * invG };
  }

  function evalCompositeAxialBounds(fibers, edgeAsList, gammaRE) {
    var Nu = 0, Nt = 0;
    fibers.concFibers.forEach(function (f) { Nu += f.a1fc * f.dA; });
    fibers.webFibers.forEach(function (w) { Nu += w.fy * w.dA; Nt -= w.fy * w.dA; });
    fibers.edgeNodes.forEach(function (e, k) { Nu += e.fy * edgeAsList[k]; Nt -= e.fy * edgeAsList[k]; });
    var invG = 1 / Math.max(gammaRE || 0.85, 0.5);
    return { Nu0: (Nu / 1000) * invG, Nt0: (Nt / 1000) * invG };
  }

  // 在给定轴力 Ndem (kN) 下扫描 nAng 个中性轴角，生成 (My, Mx) 平面精确二维双向受弯承载力闭合轮廓
  function solveCompositeSliceContour(fibers, edgeAsList, Ndem, gammaRE, nAng) {
    var bounds = evalCompositeAxialBounds(fibers, edgeAsList, gammaRE);
    if (Ndem > bounds.Nu0 || Ndem < bounds.Nt0) {
      return { feasible: false, Nu0: bounds.Nu0, Nt0: bounds.Nt0, pts: [] };
    }
    var cnt = nAng || 24;
    var pts = [];
    var cf = fibers.concFibers;
    for (var m = 0; m < cnt; m++) {
      var ang = (2 * Math.PI * m) / cnt;
      var cosT = Math.cos(ang), sinT = Math.sin(ang);
      var sMin = Infinity, sMax = -Infinity;
      for (var i = 0; i < cf.length; i++) {
        var s = cf[i].x * cosT + cf[i].y * sinT;
        if (s < sMin) { sMin = s; }
        if (s > sMax) { sMax = s; }
      }
      var depth = Math.max(100, sMax - sMin);
      var lo = 0.01 * depth, hi = 2.6 * depth;
      var capSol = null;
      for (var it = 0; it < 26; it++) {
        var mid = 0.5 * (lo + hi);
        var cap = evalCompositeSectionCap(fibers, edgeAsList, cosT, sinT, sMin, sMax, mid, gammaRE);
        capSol = cap;
        if (cap.N < Ndem) { lo = mid; } else { hi = mid; }
      }
      if (capSol) {
        pts.push({ angle: ang, My: capSol.My, Mx: capSol.Mx });
      }
    }
    return { feasible: true, Nu0: bounds.Nu0, Nt0: bounds.Nt0, pts: pts };
  }

  // 计算需求点 (MyDem, MxDem) 沿径向射线相对闭合轮廓 pts 的利用率 η = |M_dem| / |M_cap|
  function evalContourUtilization(pts, MyDem, MxDem) {
    var mMag = Math.hypot(MyDem, MxDem);
    if (mMag < 1e-4) { return 0; }
    if (!pts || pts.length < 3) { return 99; }
    var dx = MyDem, dy = MxDem;
    var bestT = -1;
    var n = pts.length;
    for (var i = 0; i < n; i++) {
      var p = pts[i], q = pts[(i + 1) % n];
      var sx = q.My - p.My, sy = q.Mx - p.Mx;
      var denom = dx * sy - dy * sx;
      if (Math.abs(denom) < 1e-12) { continue; }
      var t = (p.My * sy - p.Mx * sx) / denom;
      var u = (p.My * dy - p.Mx * dx) / denom;
      if (t >= 0 && u >= -1e-6 && u <= 1 + 1e-6) {
        if (bestT < 0 || t < bestT) { bestT = t; }
      }
    }
    if (bestT <= 1e-9) { return 99; }
    return 1 / bestT;
  }

  function designCompositeWallGroup(cg, groupPiers, groupEdges, comboDemands, rhoW, gammaRE, muLim) {
    var fibers = buildCompositeFibers(groupPiers, groupEdges, rhoW);
    var asMinList = fibers.edgeNodes.map(function (e) { return e.asMin; });
    var asMinTot = asMinList.reduce(function (s, v) { return s + v; }, 0);
    var totAc = groupEdges.reduce(function (s, e) { return s + Math.max(e.Ac || 80000, 1); }, 0);
    var asMaxTot = Math.max(asMinTot * 1.5, 0.06 * totAc);
    var asSingleSum = groupEdges.reduce(function (s, e) { return s + Math.max((e.asCalcCm2 || 0) * 100, (e.asMinCm2 || 0) * 100); }, 0);

    function makeTrialAsList(totExtra) {
      return fibers.edgeNodes.map(function (e) { return e.asMin + totExtra * e.w; });
    }

    function evalAllCombos(asList, nAng) {
      var maxEta = 0, ctrl = null, govContour = null;
      for (var i = 0; i < comboDemands.length; i++) {
        var cd = comboDemands[i];
        var sl = solveCompositeSliceContour(fibers, asList, cd.N, gammaRE, nAng || 24);
        var eta = sl.feasible ? evalContourUtilization(sl.pts, cd.My, cd.Mx) : 99;
        if (eta > maxEta || !ctrl) {
          maxEta = eta; ctrl = cd; govContour = sl.pts;
        }
      }
      return { maxEta: maxEta, ctrl: ctrl, contourPts: govContour || [] };
    }

    var baseCheck = evalAllCombos(asMinList, 24);
    var chosenExtra = 0, finalEval = baseCheck, over = false;
    if (baseCheck.maxEta > 1.0) {
      var maxCheck = evalAllCombos(makeTrialAsList(asMaxTot - asMinTot), 24);
      if (maxCheck.maxEta > 1.0) {
        chosenExtra = asMaxTot - asMinTot;
        finalEval = maxCheck;
        over = true;
      } else {
        var lo = 0, hi = asMaxTot - asMinTot;
        for (var it = 0; it < 14; it++) {
          var mid = 0.5 * (lo + hi);
          var ev = evalAllCombos(makeTrialAsList(mid), 20);
          if (ev.maxEta <= 1.0) { hi = mid; chosenExtra = mid; finalEval = ev; }
          else { lo = mid; }
        }
        finalEval = evalAllCombos(makeTrialAsList(chosenExtra), 24);
      }
    }

    var finalAsList = makeTrialAsList(chosenExtra);
    var asReqTot = asMinTot + chosenExtra;
    var Ng = groupPiers.reduce(function (s, p) { return s + (p.Ng || 0); }, 0);
    var muN = (Ng * 1000) / Math.max(fibers.fcAvg * fibers.totA * 1e6, 1);
    var axialOk = muN <= (muLim || 0.60) + 1e-6;
    var ok = axialOk && !over && finalEval.maxEta <= 1.02;

    var edgeShares = fibers.edgeNodes.map(function (e, idx) {
      return { jointId: e.jointId, code: e.code, asReqMm2: finalAsList[idx], w: e.w };
    });
    var deltaPct = asSingleSum > 1 ? +(((asReqTot - asSingleSum) / asSingleSum) * 100).toFixed(1) : 0;

    return {
      id: cg.id, name: cg.name || cg.id, isCustom: !!cg.isCustom,
      storyNo: groupPiers[0].storyNo,
      pierIds: cg.pierIds,
      pierCodes: groupPiers.map(function (p) { return p.code; }),
      jointIds: groupEdges.map(function (e) { return e.jointId; }),
      totalAreaM2: +fibers.totA.toFixed(3),
      cx: fibers.cx, cy: fibers.cy,
      Ix: +fibers.Ix.toFixed(3), Iy: +fibers.Iy.toFixed(3), Ixy: +fibers.Ixy.toFixed(3),
      Ng: Ng, muN: muN, muNLim: muLim || 0.60, axialOk: axialOk,
      N: finalEval.ctrl ? finalEval.ctrl.N : Ng,
      Vx: finalEval.ctrl ? finalEval.ctrl.Vx : 0,
      Vy: finalEval.ctrl ? finalEval.ctrl.Vy : 0,
      Mx: finalEval.ctrl ? finalEval.ctrl.Mx : 0,
      My: finalEval.ctrl ? finalEval.ctrl.My : 0,
      asMinTotCm2: +(asMinTot / 100).toFixed(2),
      asReqTotCm2: +(asReqTot / 100).toFixed(2),
      asSingleSumCm2: +(asSingleSum / 100).toFixed(2),
      deltaPct: deltaPct,
      maxEtaPmm: +finalEval.maxEta.toFixed(3),
      over: over, ok: ok,
      ctrlCombo: finalEval.ctrl,
      contourPts: finalEval.contourPts,
      scatterPts: comboDemands.slice(0, 80).map(function (c) { return { My: c.My, Mx: c.Mx, N: c.N, name: c.name }; }),
      edgeShares: edgeShares
    };
  }

  // 根据新的目标需筋面积重新选配边缘构件纵筋规格（保持原保护层/最小直径/最小配筋率约束）
  function pickEdgeBarsForArea(em, asNeedMm2) {
    var minDia = em.isYbz ? 14 : 12;
    var minCnt = em.isYbz ? 6 : 4;
    var edgeDias = [12, 14, 16, 18, 20, 22, 25, 28].filter(function (d) { return d >= minDia; });
    var rSym = (em.barSpec && em.barSpec.match(/[ABCD]/)) ? em.barSpec.match(/[ABCD]/)[0] : "C";
    var maxBarsPerShape = em.shapeType === "I" ? 16 : (em.shapeType === "L" ? 22 : 28);
    for (var di = 0; di < edgeDias.length; di++) {
      var d = edgeDias[di];
      var a1b = Math.PI * d * d / 4;
      var nNeed = Math.max(minCnt, Math.ceil(asNeedMm2 / a1b));
      if (nNeed % 2 === 1) { nNeed++; }
      if (nNeed <= maxBarsPerShape) {
        return { dia: d, count: nNeed, area: nNeed * a1b, spec: nNeed + rSym + d };
      }
    }
    var a25 = Math.PI * 25 * 25 / 4;
    var n25 = Math.max(minCnt, Math.ceil(asNeedMm2 / a25));
    if (n25 % 2 === 1) { n25++; }
    return { dia: 25, count: n25, area: n25 * a25, spec: n25 + rSym + 25 };
  }

  /* ==================== §5 主入口：全楼剪力墙设计编排 ==================== */

  function designAllWalls(args) {
    args = args || {};
    var model = args.model;
    var ana = args.ana;
    if (!model || !(model.areas || []).length) {
      return { piers: [], edgeMembers: [], spandrels: [], compositeGroups: [], storyWallShear: {}, areasCompat: {}, summary: { total: 0, unsafe: 0 } };
    }
    var cfg = args.overallCfg || {};
    var swh = num(args.wallHorizSpacing != null ? args.wallHorizSpacing : cfg.wallHorizSpacing, 200);
    var swv = num(args.wallVertSpacing != null ? args.wallVertSpacing : cfg.wallVertSpacing, swh);
    var wallVertRhoCfg = num(args.wallVertRho != null ? args.wallVertRho : cfg.wallVertRho, 0);
    var wallDesignMode = String(args.wallDesignMode || cfg.wallDesignMode || "pier").toLowerCase();
    var edgeCombineMode = String(args.edgeCombineMode || cfg.edgeCombineMode || "sum").toLowerCase();
    var grade = normGrade(args.wallSeismicGrade || cfg.wallSeismicGrade || args.seismicId || "none");
    var intensity = parseIntensity(cfg);
    var weakSet = {};
    (args.weakStories || []).forEach(function (s) { weakSet[s] = true; });
    var weakAmp = num(cfg.weakStoryAmp, 1.25);

    var topo = buildWallTopology(model, {
      areaSec: args.areaSec || {}, areaMat: args.areaMat || {}, areaRebar: args.areaRebar || {},
      memSec: args.memSec || {}, overallCfg: cfg,
      embedFloor: cfg.embedFloor, bottomStrengthenStories: cfg.bottomStrengthenStories
    });
    if (!topo.piers.length) {
      return { piers: [], edgeMembers: [], spandrels: [], compositeGroups: [], storyWallShear: {}, areasCompat: {}, summary: { total: 0, unsafe: 0 } };
    }

    var caseAnas = args.caseAnas || null;
    var combos = Array.isArray(args.combos) ? args.combos : null;
    var refAna = ana || (caseAnas && caseAnas[Object.keys(caseAnas)[0]]) || null;
    var allPtsRef = refAna ? (refAna.all3 || refAna.all || []) : [];
    var is3DRef = !!(refAna && refAna.is3D);

    // 预积分各工况下每根墙肢的 (N, V, M, Mout)
    var casePierForces = {}; // caseKey -> { pierId: { bot, top } }
    if (caseAnas) {
      Object.keys(caseAnas).forEach(function (ck) {
        var ca = caseAnas[ck];
        if (!ca || !ca.ok) { return; }
        var map = {};
        if (ca.pierForces) {
          Object.keys(ca.pierForces).forEach(function (pid) { map[pid] = ca.pierForces[pid]; });
        } else if (ca.areaElems && ca.areaElems.length) {
          var ptsC = ca.all3 || ca.all || allPtsRef;
          topo.piers.forEach(function (pr) {
            var prep = preparePierElems(pr, ca.areaElems, ptsC, !!(ca.is3D || topo.hasZ));
            if (!prep.items.length) { return; }
            map[pr.id] = integratePierEnds(pr, prep, function (it) {
              var s = it.ae.s;
              if (!s) { return null; }
              return { sx: s.sx, sy: s.sz != null ? s.sz : s.sy, txy: s.txz != null ? s.txz : s.txy, mx: s.mx || 0, my: s.my || 0, mxy: s.mxy || 0 };
            });
          });
        }
        casePierForces[ck] = map;
      });
    }

    // 单 ana 兜底
    var fallbackForces = {};
    if (refAna && refAna.areaElems && refAna.areaElems.length) {
      topo.piers.forEach(function (pr) {
        var prep = preparePierElems(pr, refAna.areaElems, allPtsRef, !!(is3DRef || topo.hasZ));
        if (!prep.items.length) { return; }
        fallbackForces[pr.id] = integratePierEnds(pr, prep, function (it) {
          var s = it.ae.s;
          if (!s) { return null; }
          return { sx: s.sx, sy: s.sz != null ? s.sz : s.sy, txy: s.txz != null ? s.txz : s.txy, mx: s.mx || 0, my: s.my || 0, mxy: s.mxy || 0 };
        });
      });
    }

    // 计算各层真实墙肢地震剪力 ΣVw 与倾覆力矩（用于 0.2V0 回哺）
    var storyWallShear = {};
    var eqKeys = Object.keys(casePierForces).filter(function (k) { return /^E[xy]/i.test(k); });
    if (eqKeys.length) {
      topo.piers.forEach(function (pr) {
        var bestVx = 0, bestVy = 0, bestMotX = 0, bestMotY = 0;
        eqKeys.forEach(function (ek) {
          var pf = casePierForces[ek][pr.id];
          if (!pf || !pf.bot) { return; }
          var vAbs = Math.abs(pf.bot.V);
          if (/^Ex/i.test(ek)) {
            if (vAbs * Math.abs(pr.ux) > bestVx) { bestVx = vAbs * Math.abs(pr.ux); }
            if (Math.abs(pf.bot.M) * Math.abs(pr.ux) > bestMotX) { bestMotX = Math.abs(pf.bot.M) * Math.abs(pr.ux); }
          } else {
            if (vAbs * Math.abs(pr.uy) > bestVy) { bestVy = vAbs * Math.abs(pr.uy); }
            if (Math.abs(pf.bot.M) * Math.abs(pr.uy) > bestMotY) { bestMotY = Math.abs(pf.bot.M) * Math.abs(pr.uy); }
          }
        });
        var sRec = storyWallShear[pr.storyNo] || { Vx: 0, Vy: 0, MotX: 0, MotY: 0, count: 0 };
        sRec.Vx += bestVx; sRec.Vy += bestVy; sRec.MotX += bestMotX; sRec.MotY += bestMotY; sRec.count++;
        storyWallShear[pr.storyNo] = sRec;
      });
    }

    // 构造墙肢有效 ULS 组合列表（若组合含地震工况且未预展开负号，自动补齐 ±E）
    var ulsCombos = [];
    if (combos && combos.length) {
      combos.forEach(function (cb) {
        if (!cb || cb.enabled === false) { return; }
        var cat = String(cb.category || "");
        if (cat.indexOf("SLS") === 0) { return; }
        var fac = cb.factors || {};
        ulsCombos.push({ name: cb.name || cb.id || "C", factors: fac, seismic: !!cb.seismic });
        if (cb.seismic) {
          var hasNegE = Object.keys(fac).some(function (k) { return /^E/i.test(k) && num(fac[k], 0) < 0; });
          if (!hasNegE) {
            var invFac = {};
            Object.keys(fac).forEach(function (k) { invFac[k] = /^E/i.test(k) ? -num(fac[k], 0) : num(fac[k], 0); });
            ulsCombos.push({ name: (cb.name || cb.id || "C") + "(-E)", factors: invFac, seismic: true });
          }
        }
      });
    }

    function evalPierCombo(pier, combo, endKey) {
      var fac = combo.factors || {};
      var N = 0, V = 0, M = 0, Mout = 0, xtFem = 0, tFem = 0, Nlive = 0;
      var nAbove = topo.stories.filter(function (s) { return s.topElev >= pier.zTop - 0.35; }).length;
      var liveRed = (args.liveColReduce || cfg.liveColReduce) ? liveColReduceFactor(nAbove) : 1.0;
      var hit = false;
      Object.keys(fac).forEach(function (ck) {
        var fVal = num(fac[ck], 0);
        if (!fVal) { return; }
        var pf = casePierForces[ck] && casePierForces[ck][pier.id];
        if (!pf || !pf[endKey]) { return; }
        var e = pf[endKey];
        var effF = /^L/i.test(ck) ? (fVal * liveRed) : fVal;
        N += effF * e.N;
        V += effF * e.V;
        M += effF * e.M;
        Mout += effF * (e.Mout || 0);
        if (e.xtFem > xtFem) { xtFem = e.xtFem; }
        tFem += Math.abs(effF) * (e.tFem || 0);
        if (/^L/i.test(ck)) { Nlive += fVal * e.N; }
        hit = true;
      });
      if (!hit) { return null; }
      return { name: combo.name, seismic: !!combo.seismic, N: N, V: V, M: M, Mout: Mout, xtFem: xtFem, tFem: tFem, liveRed: liveRed };
    }

    // 第一遍：收集全部墙肢未调整组合内力（用于双肢墙偏拉判别 JGJ 3 §7.2.4）
    var pierCombosMap = {};
    var limitsByPierId = {};
    topo.piers.forEach(function (pr) {
      limitsByPierId[pr.id] = getWallLimits(grade, intensity, pr.isShortWall, pr.isOneLineShort);
      var list = [];
      if (ulsCombos.length) {
        ulsCombos.forEach(function (cb) {
          var b = evalPierCombo(pr, cb, "bot");
          if (b) { list.push(Object.assign(b, { end: "bot" })); }
          var t = evalPierCombo(pr, cb, "top");
          if (t) { list.push(Object.assign(t, { end: "top" })); }
        });
      }
      if (!list.length) {
        var fb = fallbackForces[pr.id];
        if (fb && fb.bot) {
          list.push({ name: "工况包络", seismic: grade !== "none", end: "bot", N: fb.bot.N, V: fb.bot.V, M: fb.bot.M, Mout: fb.bot.Mout || 0, xtFem: fb.bot.xtFem || 0, tFem: fb.bot.tFem || 0 });
        }
      }
      pierCombosMap[pr.id] = list;
    });

    // 第二遍：应用 JGJ 3 抗震内力调整并完成单肢截面设计
    var pierResById = {};
    var pierResults = [];
    topo.piers.forEach(function (pr) {
      var lim = limitsByPierId[pr.id];
      var cProp = concOf(pr.matLabel);
      var rProp = rebarOf(pr.rebarGrade);
      var rhoW = wallVertRhoCfg > 0 ? (wallVertRhoCfg / 100) : lim.rhoMin;
      if (pr.isShortWall && grade !== "none" && grade !== "4") {
        rhoW = Math.max(rhoW, pr.isBottomStrengthen ? 0.0030 : 0.0025);
      }
      var asEdgeC = clamp(Math.round(0.08 * pr.hwMm), 150, 300);
      var rawList = pierCombosMap[pr.id] || [];
      var conjList = pr.conjugatePierId ? (pierCombosMap[pr.conjugatePierId] || []) : [];

      // 重力代表值轴力 N_G（用于轴压比 Uc）
      var Ng = 0;
      if (casePierForces.D && casePierForces.D[pr.id]) {
        var nD = casePierForces.D[pr.id].bot.N;
        var nL = (casePierForces.L && casePierForces.L[pr.id]) ? casePierForces.L[pr.id].bot.N : 0;
        var psiQ = num(cfg.liveCombPsiQ, 0.5);
        Ng = Math.max(0, 1.2 * (nD + psiQ * nL));
      } else if (fallbackForces[pr.id]) {
        Ng = Math.max(0, fallbackForces[pr.id].bot.N);
      }
      var muN = (Ng * 1000) / Math.max(cProp.fc * pr.bwMm * pr.hwMm, 1);
      var axialOk = muN <= lim.muLim + 1e-6;

      var bestAs = 0, bestAsCombo = null, bestAsh = 0, bestShear = null, bestBend = null;
      var maxQ = 0, maxXtFem = 0, maxMout = 0;
      var scatterPts = [];
      var adjLog = { etaVw: 1.0, grade1M: 1.0, grade1V: 1.0, coupledAmp: 1.0, weakAmp: 1.0 };

      rawList.forEach(function (rc) {
        var mAdj = rc.M, vAdj = rc.V, nAdj = rc.N;
        var cMAmp = 1.0, cVAmp = 1.0;
        if (rc.seismic && lim.grade !== "none") {
          if (weakSet[pr.storyNo]) { vAdj *= weakAmp; mAdj *= weakAmp; adjLog.weakAmp = weakAmp; }
          if (pr.isBottomStrengthen) {
            cVAmp *= lim.etaVw; adjLog.etaVw = lim.etaVw;
          } else if (lim.grade === "1") {
            cMAmp *= lim.mAmp; cVAmp *= lim.vAmp;
            adjLog.grade1M = lim.mAmp; adjLog.grade1V = lim.vAmp;
          }
          // 双肢墙偏拉转移放大 1.25（JGJ 3 §7.2.4）
          if (conjList.length && nAdj > 0) {
            var mateTens = conjList.some(function (cc) { return cc.name === rc.name && cc.end === rc.end && cc.N < -1e-3; });
            if (mateTens) { cMAmp *= 1.25; cVAmp *= 1.25; adjLog.coupledAmp = 1.25; }
          }
          mAdj *= cMAmp; vAdj *= cVAmp;
        }
        var bend = (nAdj >= 0)
          ? solveWallEccCompression(pr.bwMm, pr.hwMm, asEdgeC, cProp.fc, cProp.a1, cProp.b1, rProp.fy, rProp.Es, rProp.fyv, rhoW, nAdj, mAdj, lim.gammaRE)
          : solveWallEccTension(pr.bwMm, pr.hwMm, asEdgeC, rProp.fy, rProp.fyv, rhoW, -nAdj, mAdj, lim.gammaRE);
        var shear = solveWallShear(pr.bwMm, pr.hwMm, bend.hw0, cProp.fc, cProp.ft, cProp.bc, rProp.fyv, nAdj, vAdj, mAdj, rc.V, rc.M, lim, swh);

        if (bend.asCalc > bestAs || !bestBend) {
          bestAs = bend.asCalc; bestBend = bend;
          bestAsCombo = { name: rc.name, end: rc.end, N0: rc.N, V0: rc.V, M0: rc.M, N: nAdj, V: vAdj, M: mAdj, cMAmp: cMAmp, cVAmp: cVAmp };
        }
        if (shear.ashOverS > bestAsh || !bestShear) {
          bestAsh = shear.ashOverS; bestShear = shear;
        }
        if (nAdj > 0) {
          var q = nAdj / Math.max(pr.hw, 0.1);
          if (q > maxQ) { maxQ = q; }
        }
        if (rc.xtFem > maxXtFem) { maxXtFem = rc.xtFem; }
        if (Math.abs(rc.Mout || 0) > maxMout) { maxMout = Math.abs(rc.Mout || 0); }
        if (scatterPts.length < 120) { scatterPts.push({ N: nAdj, M: Math.abs(mAdj), name: rc.name }); }
      });

      if (!bestBend) {
        bestBend = solveWallEccCompression(pr.bwMm, pr.hwMm, asEdgeC, cProp.fc, cProp.a1, cProp.b1, rProp.fy, rProp.Es, rProp.fyv, rhoW, 1, 0, lim.gammaRE);
      }
      if (!bestShear) {
        bestShear = solveWallShear(pr.bwMm, pr.hwMm, bestBend.hw0, cProp.fc, cProp.ft, cProp.bc, rProp.fyv, 0, 0, 0, 0, 0, lim, swh);
      }

      var jMapTmp = {};
      topo.wallJoints.forEach(function (jt) { jMapTmp[jt.id] = jt; });
      var stab = checkWallStability(pr, cProp, jMapTmp[pr.jointIdL], jMapTmp[pr.jointIdR], maxQ);

      // 一级抗震水平施工缝抗滑移（JGJ 3 §7.2.12）
      var slipOk = true, asSlipAdd = 0;
      if (lim.grade === "1" && bestAsCombo) {
        var Vwj = Math.abs(bestAsCombo.V) * 1000;
        var capSlip = (0.6 * rProp.fy * (2 * bestAs + rhoW * pr.bwMm * pr.hwMm) + 0.8 * bestAsCombo.N * 1000) / lim.gammaRE;
        if (Vwj > capSlip) {
          slipOk = false;
          asSlipAdd = (lim.gammaRE * Vwj - capSlip * lim.gammaRE) / Math.max(0.6 * rProp.fy, 1);
        }
      }

      // 平面外受弯配筋校核（M6）
      var outPlaneM = maxMout / Math.max(pr.hw, 0.2); // kN·m/m
      var h0Out = Math.max(60, pr.bwMm - 25);
      var asOutPerM = (outPlaneM * 1e6) / Math.max(0.9 * rProp.fy * h0Out, 1);
      var rhoSv = Math.max(rhoW, asOutPerM / Math.max(pr.bwMm * 1000, 1));
      var asvSwvCm2 = rhoSv * pr.bwMm * swv / 100;

      var horizSpec = pickWallMeshBar(bestShear.ashOverS * 1000, pr.bwMm, pr.isBottomStrengthen || pr.isShortWall, rProp.sym, rProp.fyv);
      var vertSpec = pickWallMeshBar(rhoSv * pr.bwMm * 1000, pr.bwMm, pr.isBottomStrengthen || pr.isShortWall, rProp.sym, rProp.fy);

      var asEdgeCm2 = +(bestAs / 100).toFixed(1);
      var ashSwhCm2 = +(bestShear.ashSwhCm2).toFixed(1);
      var asvSwvCm2R = +(asvSwvCm2).toFixed(1);
      var isSymPure = asEdgeCm2 < 0.05;
      var yjkLine1 = isSymPure ? ("0 - H" + f1(ashSwhCm2)) : (f1(asEdgeCm2) + " - H" + f1(ashSwhCm2) + " - " + f1(asEdgeCm2));
      var yjkLine2 = "V" + f1(asvSwvCm2R) + " (" + f2(rhoSv * 100) + "%)";

      var failTags = [];
      if (!axialOk) { failTags.push("轴压超限"); }
      if (!bestShear.shearSecOk) { failTags.push("剪压超限"); }
      if (bestBend.over) { failTags.push("正截面超筋"); }
      if (!stab.ok) { failTags.push("稳定不足"); }
      if (!slipOk) { failTags.push("施工缝滑移"); }
      var maxEta = Math.max(lim.muLim > 1e-6 ? muN / lim.muLim : 0, bestShear.shearRatio, stab.ratio);
      var ok = !failTags.length;

      // 沿高 11 点壳柱内力曲线与 N-M 包络曲线
      var profilePts = (refAna && refAna.areaElems) ? integratePierProfile(pr, refAna.areaElems, allPtsRef, !!(is3DRef || topo.hasZ), 11) : [];
      var pmCurve = computePierPMCurve(pr.bwMm, pr.hwMm, asEdgeC, Math.max(bestAs, 6 * 201), rhoSv, cProp, rProp, lim.gammaRE);

      var pRes = {
        id: pr.id, code: pr.code, areaIds: pr.areaIds,
        storyNo: pr.storyNo, storyIdx: pr.storyIdx, storyId: pr.storyId, storyName: pr.storyName,
        x1: pr.x1, y1: pr.y1, x2: pr.x2, y2: pr.y2, cx: pr.cx, cy: pr.cy,
        ux: pr.ux, uy: pr.uy, hw: pr.hw, hwMm: pr.hwMm, bw: pr.bw, bwMm: pr.bwMm, Hw: pr.Hw,
        matLabel: pr.matLabel, grade: lim.grade, intensity: lim.intensity,
        isShortWall: pr.isShortWall, isOneLineShort: pr.isOneLineShort, isSmallWall: pr.isSmallWall,
        isBottomStrengthen: pr.isBottomStrengthen, isYbzLayer: pr.isYbzLayer,
        jointIdL: pr.jointIdL, jointIdR: pr.jointIdR,
        N: bestAsCombo ? bestAsCombo.N : Ng,
        V: bestAsCombo ? bestAsCombo.V : 0,
        M: bestAsCombo ? bestAsCombo.M : 0,
        Ng: Ng, muN: muN, muNLim: lim.muLim, axialOk: axialOk,
        asL: bestAs, asR: bestAs, asEdgeCm2: asEdgeCm2,
        ashSwhCm2: ashSwhCm2, asvSwvCm2: asvSwvCm2R,
        swh: swh, swv: swv,
        rhoSh: bestShear.rhoSh, rhoSv: rhoSv,
        horizSpec: horizSpec, vertSpec: vertSpec,
        shear: bestShear, bend: bestBend, stab: stab,
        slipOk: slipOk, asSlipAdd: Math.round(asSlipAdd),
        outPlaneM: outPlaneM,
        xtFemMm: Math.round(maxXtFem * 1000),
        ctrlCombo: bestAsCombo,
        adjLog: adjLog,
        yjkLine1: yjkLine1, yjkLine2: yjkLine2,
        pmCurve: pmCurve, scatterPts: scatterPts, profilePts: profilePts,
        maxEta: maxEta, failTags: failTags, ok: ok
      };
      pierResById[pr.id] = pRes;
      pierResults.push(pRes);
    });

    // 第三遍：组装边缘构件 YBZ/GBZ/DZ 并自动归并编号
    var edgeMembers = buildEdgeMembers(topo, pierResById, { edgeCombineMode: edgeCombineMode, overallCfg: cfg }, limitsByPierId);

    // 第四遍：M6 壳梁深连梁设计
    var spandrelResults = [];
    if (refAna && refAna.areaElems && topo.spandrels.length) {
      topo.spandrels.forEach(function (sp) {
        var cuts = integrateSpandrelBeam(sp, refAna.areaElems, allPtsRef, !!(is3DRef || topo.hasZ));
        if (!cuts) { return; }
        var cP = concOf(sp.matLabel), rP = rebarOf(sp.rebarGrade);
        var bMm = Math.round(sp.t * 1000), hMm = Math.round(sp.Hw * 1000), h0Mm = Math.max(120, hMm - 40);
        var mMax = Math.max(Math.abs(cuts.left.M), Math.abs(cuts.mid.M), Math.abs(cuts.right.M));
        var vMax = Math.max(Math.abs(cuts.left.V), Math.abs(cuts.mid.V), Math.abs(cuts.right.V));
        var nGov = cuts.left.N;
        var spanRatio = sp.L / Math.max(sp.Hw, 0.25);
        var isDeep = spanRatio <= 2.5;
        var asReq = Math.max(0.002 * bMm * hMm, (mMax * 1e6 + 0.5 * Math.max(0, -nGov) * 1000 * h0Mm) / Math.max(0.9 * rP.fy * h0Mm, 1));
        var vLim = (isDeep ? 0.15 : 0.20) * cP.bc * cP.fc * bMm * h0Mm / 1000 / 0.85;
        var needDiag = isDeep && vMax > (0.10 * cP.fc * bMm * h0Mm / 1000);
        spandrelResults.push({
          aid: sp.aid, storyNo: sp.storyNo, L: sp.L, bwMm: bMm, hMm: hMm, spanRatio: +spanRatio.toFixed(2),
          cuts: cuts, mMax: mMax, vMax: vMax, nGov: nGov,
          asReqMm2: Math.round(asReq), vLim: vLim, overShear: vMax > vLim, needDiag: needDiag,
          ok: vMax <= vLim
        });
      });
    }

    // 第五遍：组合墙肢（全楼自动 composite 或局部指定 compositeWallSets）二维纤维截面双向偏压 PMM 设计与配筋回写
    var compositeResults = [];
    var rawCompSets = args.compositeWallSets != null ? args.compositeWallSets : cfg.compositeWallSets;
    var activeCompGroups = resolveCompositeGroups(topo, pierResById, wallDesignMode, rawCompSets);
    if (activeCompGroups.length) {
      var edgeByJoint = {};
      edgeMembers.forEach(function (em) { edgeByJoint[em.jointId] = em; });

      activeCompGroups.forEach(function (cg, cgIdx) {
        var cPiers = cg.pierIds.map(function (id) { return pierResById[id]; }).filter(Boolean);
        if (cPiers.length < 2) { return; }
        // 收集该组合墙包含的所有唯一墙节点边缘构件
        var jSeen = {};
        var cEdges = [];
        cPiers.forEach(function (p) {
          [p.jointIdL, p.jointIdR].forEach(function (jid) {
            if (jid && !jSeen[jid] && edgeByJoint[jid]) {
              jSeen[jid] = true;
              cEdges.push(edgeByJoint[jid]);
            }
          });
        });
        if (!cEdges.length) { return; }

        // 先算形心 (cx, cy)
        var totA0 = 0, cx0 = 0, cy0 = 0, maxMuLim = 0.60, gRE = 0.85;
        cPiers.forEach(function (p) {
          var a0 = p.bw * p.hw;
          totA0 += a0; cx0 += p.cx * a0; cy0 += p.cy * a0;
          if (p.muNLim < maxMuLim) { maxMuLim = p.muNLim; }
          if (limitsByPierId[p.id] && limitsByPierId[p.id].gammaRE > gRE) { gRE = limitsByPierId[p.id].gammaRE; }
        });
        cx0 /= Math.max(totA0, 1e-9);
        cy0 /= Math.max(totA0, 1e-9);

        // 对每一 ULS 组合同组合叠加组合截面合力 (N, Vx, Vy, Mx, My)（默认底截面同步叠加）
        var comboDemands = [];
        var cByName = {};
        cPiers.forEach(function (p) {
          var rawL = pierCombosMap[p.id] || [];
          var limP = limitsByPierId[p.id];
          rawL.forEach(function (rc) {
            if (rc.end !== "bot") { return; }
            var mAdj = rc.M, vAdj = rc.V, nAdj = rc.N;
            if (rc.seismic && limP && limP.grade !== "none") {
              if (weakSet[p.storyNo]) { mAdj *= weakAmp; vAdj *= weakAmp; }
              if (p.isBottomStrengthen) { vAdj *= limP.etaVw; }
              else if (limP.grade === "1") { mAdj *= limP.mAmp; vAdj *= limP.vAmp; }
            }
            var ck = rc.name;
            if (!cByName[ck]) {
              cByName[ck] = { name: ck, seismic: !!rc.seismic, N: 0, Vx: 0, Vy: 0, Mx: 0, My: 0, count: 0 };
            }
            var acc = cByName[ck];
            acc.N += nAdj;
            acc.Vx += vAdj * p.ux;
            acc.Vy += vAdj * p.uy;
            acc.Mx += mAdj * p.uy + nAdj * (p.cy - cy0);
            acc.My += mAdj * p.ux + nAdj * (p.cx - cx0);
            acc.count++;
          });
        });
        Object.keys(cByName).forEach(function (k) { comboDemands.push(cByName[k]); });
        if (!comboDemands.length) {
          var fbC = { name: "包络", seismic: false, N: 0, Vx: 0, Vy: 0, Mx: 0, My: 0 };
          cPiers.forEach(function (p) {
            fbC.N += p.N; fbC.Vx += p.V * p.ux; fbC.Vy += p.V * p.uy;
            fbC.Mx += p.M * p.uy + p.N * (p.cy - cy0);
            fbC.My += p.M * p.ux + p.N * (p.cx - cx0);
          });
          comboDemands.push(fbC);
        }

        var rhoWComp = wallVertRhoCfg > 0 ? (wallVertRhoCfg / 100) : getWallLimits(grade, intensity, false, false).rhoMin;
        var compRes = designCompositeWallGroup(cg, cPiers, cEdges, comboDemands, rhoWComp, gRE, maxMuLim);
        compRes.code = cg.name || ("CW" + (cgIdx + 1));
        compositeResults.push(compRes);

        // 回写边缘构件实配纵筋（与单肢/最小构造包络取大）
        var shareByJoint = {};
        compRes.edgeShares.forEach(function (sh) { shareByJoint[sh.jointId] = sh.asReqMm2; });
        cEdges.forEach(function (em) {
          var reqMm2 = Math.max(shareByJoint[em.jointId] || 0, (em.asMinCm2 || 0) * 100);
          var picked = pickEdgeBarsForArea(em, reqMm2);
          em.compositeGroupId = compRes.id;
          em.compositeCode = compRes.code;
          em.asCalcCm2 = +(reqMm2 / 100).toFixed(2);
          em.asNeedCm2 = +(reqMm2 / 100).toFixed(2);
          em.asProvCm2 = +(picked.area / 100).toFixed(2);
          em.rhoProvPct = +(picked.area / Math.max(em.Ac, 1) * 100).toFixed(2);
          em.barDia = picked.dia;
          em.barCount = picked.count;
          em.barSpec = picked.spec;
        });

        // 回写所属墙肢的组合标识与边缘构件端部配筋标注
        cPiers.forEach(function (p) {
          p.compositeGroupId = compRes.id;
          p.compositeCode = compRes.code;
          p.compositeUc = compRes.muN;
          p.compositeEtaPmm = compRes.maxEtaPmm;
          if (!compRes.ok && p.failTags.indexOf("组合PMM超限") < 0) {
            p.failTags.push("组合PMM超限");
            p.ok = false;
          }
          var asLCm2 = edgeByJoint[p.jointIdL] ? +((shareByJoint[p.jointIdL] || 0) / 100).toFixed(1) : p.asEdgeCm2;
          var asRCm2 = edgeByJoint[p.jointIdR] ? +((shareByJoint[p.jointIdR] || 0) / 100).toFixed(1) : p.asEdgeCm2;
          p.asLCm2 = asLCm2;
          p.asRCm2 = asRCm2;
          p.yjkLine1 = (Math.abs(asLCm2 - asRCm2) < 0.05 && asLCm2 < 0.05)
            ? ("0 - H" + f1(p.ashSwhCm2))
            : (f1(asLCm2) + " - H" + f1(p.ashSwhCm2) + " - " + f1(asRCm2));
        });
      });
    }

    // 向下兼容回写 design.areas[aid]
    var areasCompat = {};
    var unsafeCount = 0;
    pierResults.forEach(function (pr) {
      if (!pr.ok) { unsafeCount++; }
      var edgeL = edgeMembers.filter(function (e) { return e.jointId === pr.jointIdL; })[0];
      var edgeR = edgeMembers.filter(function (e) { return e.jointId === pr.jointIdR; })[0];
      var domEdge = (edgeL && edgeL.isYbz) ? edgeL : (edgeR || edgeL);
      pr.edgeCodeL = edgeL ? edgeL.code : "";
      pr.edgeCodeR = edgeR ? edgeR.code : "";
      pr.areaIds.forEach(function (aid) {
        areasCompat[aid] = {
          aid: aid, pierId: pr.id, pierCode: pr.code, kind: "wall", mat: pr.matLabel,
          t: pr.bw, hw: pr.hw, Hw: pr.Hw,
          N: pr.N, V: pr.V, M: pr.M, muN: pr.muN, muNLim: pr.muNLim,
          axialOk: pr.axialOk, shearSecOk: pr.shear.shearSecOk,
          isConstrainedEdge: !!(domEdge && domEdge.isYbz),
          edgeType: domEdge ? (domEdge.isYbz ? "约束边缘构件 (" + domEdge.code + ")" : "构造边缘构件 (" + domEdge.code + ")") : "构造边缘构件 (GBZ)",
          edgeText: domEdge ? (domEdge.code + " lc=" + domEdge.lcMm + "mm, " + domEdge.barSpec) : "GBZ",
          lc: domEdge ? domEdge.lcMm : 400,
          asEdgeReq: domEdge ? Math.round(domEdge.asNeedCm2 * 100) : 0,
          rhoSh: pr.rhoSh, rhoSv: pr.rhoSv,
          horizSpec: pr.horizSpec, vertSpec: pr.vertSpec,
          ok: pr.ok,
          planInfo: {
            pierId: pr.id, pierCode: pr.code,
            muN: pr.muN, muNLim: pr.muNLim,
            edgeTag: domEdge ? domEdge.edgeKind : "GBZ",
            edgeCode: domEdge ? domEdge.code : "",
            edgeAsCm2: domEdge ? domEdge.asProvCm2 : 0,
            edgeBarText: domEdge ? domEdge.barSpec : "",
            asLCm2: pr.asLCm2 != null ? pr.asLCm2 : pr.asEdgeCm2,
            asRCm2: pr.asRCm2 != null ? pr.asRCm2 : pr.asEdgeCm2,
            compositeCode: pr.compositeCode || "",
            compositeEtaPmm: pr.compositeEtaPmm != null ? pr.compositeEtaPmm : null,
            ashSwhCm2: pr.ashSwhCm2, asvSwvCm2: pr.asvSwvCm2,
            yjkLine1: pr.yjkLine1, yjkLine2: pr.yjkLine2,
            horizText: pr.horizSpec.text, vertText: pr.vertSpec.text,
            rhoShPct: +(pr.rhoSh * 100).toFixed(2),
            rhoSvPct: +(pr.rhoSv * 100).toFixed(2),
            maxEta: pr.maxEta,
            failTags: pr.failTags
          }
        };
      });
    });

    return {
      topo: topo,
      piers: pierResults,
      edgeMembers: edgeMembers,
      spandrels: spandrelResults,
      compositeGroups: compositeResults,
      storyWallShear: storyWallShear,
      areasCompat: areasCompat,
      summary: {
        total: pierResults.length,
        edgeCount: edgeMembers.length,
        ybzCount: edgeMembers.filter(function (e) { return e.isYbz; }).length,
        shortWallCount: pierResults.filter(function (p) { return p.isShortWall; }).length,
        spandrelCount: spandrelResults.length,
        unsafe: unsafeCount,
        maxUc: pierResults.reduce(function (m, p) { return Math.max(m, p.muN || 0); }, 0)
      }
    };
  }

  /* ==================== §6 交互详情面板 SVG 生成器（零 DOM） ==================== */

  function renderPierPMSVG(pier, opts) {
    if (!pier || !pier.pmCurve || !pier.pmCurve.length) { return ""; }
    opts = opts || {};
    var W = opts.width || 300, H = opts.height || 220, pad = 34;
    var pts = pier.pmCurve;
    var maxM = 1, minN = 0, maxN = 1;
    pts.forEach(function (p) {
      if (p.M > maxM) { maxM = p.M; }
      if (p.N < minN) { minN = p.N; }
      if (p.N > maxN) { maxN = p.N; }
    });
    (pier.scatterPts || []).forEach(function (p) {
      if (p.M > maxM) { maxM = p.M; }
      if (p.N < minN) { minN = p.N; }
      if (p.N > maxN) { maxN = p.N; }
    });
    maxM *= 1.15; maxN *= 1.08; minN = Math.min(minN * 1.1, -0.05 * maxN);
    var sx = function (m) { return pad + (m / maxM) * (W - pad - 14); };
    var sy = function (n) { return H - pad - ((n - minN) / Math.max(maxN - minN, 1)) * (H - pad - 18); };
    var pathD = pts.map(function (p, i) { return (i ? "L" : "M") + sx(p.M).toFixed(1) + "," + sy(p.N).toFixed(1); }).join(" ");
    var s = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:4px">'];
    s.push('<line x1="' + pad + '" y1="' + sy(0).toFixed(1) + '" x2="' + (W - 10) + '" y2="' + sy(0).toFixed(1) + '" stroke="#94a3b8" stroke-dasharray="3 3"/>');
    s.push('<line x1="' + pad + '" y1="14" x2="' + pad + '" y2="' + (H - pad) + '" stroke="#64748b"/>');
    s.push('<path d="' + pathD + '" fill="rgba(37,99,235,0.12)" stroke="#2563eb" stroke-width="2"/>');
    (pier.scatterPts || []).forEach(function (sp) {
      s.push('<circle cx="' + sx(sp.M).toFixed(1) + '" cy="' + sy(sp.N).toFixed(1) + '" r="2.8" fill="#ef4444" opacity="0.85"/>');
    });
    s.push('<text x="' + (W / 2) + '" y="' + (H - 8) + '" text-anchor="middle" font-size="10" fill="#334155">M (kN·m) · max=' + f1(maxM / 1.15) + '</text>');
    s.push('<text x="10" y="16" font-size="10" fill="#334155">N (kN) ' + escXml(pier.code) + '</text>');
    s.push('</svg>');
    return s.join("");
  }

  function renderPierProfileSVG(pier, opts) {
    if (!pier || !pier.profilePts || !pier.profilePts.length) { return ""; }
    opts = opts || {};
    var W = opts.width || 300, H = opts.height || 180, pad = 28;
    var pts = pier.profilePts;
    var maxM = Math.max.apply(null, pts.map(function (p) { return Math.abs(p.M); }).concat([1]));
    var maxV = Math.max.apply(null, pts.map(function (p) { return Math.abs(p.V); }).concat([1]));
    var sy = function (f) { return H - pad - f * (H - 2 * pad); };
    var sxM = function (m) { return W * 0.30 + (m / maxM) * (W * 0.22); };
    var sxV = function (v) { return W * 0.74 + (v / maxV) * (W * 0.20); };
    var dM = pts.map(function (p, i) { return (i ? "L" : "M") + sxM(p.M).toFixed(1) + "," + sy(p.frac).toFixed(1); }).join(" ");
    var dV = pts.map(function (p, i) { return (i ? "L" : "M") + sxV(p.V).toFixed(1) + "," + sy(p.frac).toFixed(1); }).join(" ");
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:4px">'
      + '<line x1="' + (W * 0.30) + '" y1="' + pad + '" x2="' + (W * 0.30) + '" y2="' + (H - pad) + '" stroke="#94a3b8"/>'
      + '<path d="' + dM + '" fill="none" stroke="#2563eb" stroke-width="2"/>'
      + '<line x1="' + (W * 0.74) + '" y1="' + pad + '" x2="' + (W * 0.74) + '" y2="' + (H - pad) + '" stroke="#94a3b8"/>'
      + '<path d="' + dV + '" fill="none" stroke="#0f766e" stroke-width="2"/>'
      + '<text x="' + (W * 0.30) + '" y="16" text-anchor="middle" font-size="10" fill="#2563eb">M(z) max=' + f1(maxM) + '</text>'
      + '<text x="' + (W * 0.74) + '" y="16" text-anchor="middle" font-size="10" fill="#0f766e">V(z) max=' + f1(maxV) + '</text>'
      + '</svg>';
  }

  // 规范边缘构件纵筋排布与复合封闭箍筋拆解（严格遵守 22G101-1 / JGJ 3：外箍包纵筋、135°弯钩、角筋去重、净距校核、等比例错开分解）
  function layoutEdgeSectionGeometry(edge) {
    var bw = Math.max(150, edge.bwMm || 250);
    var ls = Math.max(300, edge.lShadowMm || 400);
    var fl = Math.max(0, edge.flangeExtMm || 0);
    var sh = edge.shapeType || "I";
    var dHoop = Math.max(6, edge.hoopDia || 8);
    var dBar = Math.max(12, edge.barDia || 16);
    var cover = 15; // JGJ 3 一类环境剪力墙保护层 15mm
    var cH = cover + dHoop * 0.5;          // 外箍中心距混凝土外皮
    var cL = cover + dHoop + dBar * 0.5;   // 纵筋中心距混凝土外皮（严格在外箍内侧）
    var totalBars = Math.max(4, edge.barCount || 6);
    if (totalBars % 2 === 1) { totalBars++; }

    var poly = [];
    var barPts = []; // [x, y] mm
    // hoops 记录被包裹纵筋的中心包围盒 (bx0,by0,bx1,by1) 及真实 mm 箍筋盒 (x0,y0,x1,y1) 和等比例错开方向 (ex,ey)
    var hoops = [];
    var barSeen = {};
    var minClrMm = Infinity;
    var maxCtrMm = 0;

    function pushBar(x, y) {
      var k = Math.round(x) + "," + Math.round(y);
      if (barSeen[k]) { return; }
      barSeen[k] = true;
      barPts.push([x, y]);
    }
    function trackSpacing(ptsLine) {
      for (var i = 1; i < ptsLine.length; i++) {
        var d = Math.hypot(ptsLine[i][0] - ptsLine[i - 1][0], ptsLine[i][1] - ptsLine[i - 1][1]);
        if (d > 1) {
          var clr = d - dBar;
          if (clr < minClrMm) { minClrMm = clr; }
          if (d > maxCtrMm) { maxCtrMm = d; }
        }
      }
    }
    var rWrapMm = dBar * 0.5 + dHoop * 0.5;
    function addClosedHoop(bx0, by0, bx1, by1, kind, label, corner, ex, ey) {
      var xMin = Math.min(bx0, bx1), xMax = Math.max(bx0, bx1);
      var yMin = Math.min(by0, by1), yMax = Math.max(by0, by1);
      hoops.push({
        bx0: xMin, by0: yMin, bx1: xMax, by1: yMax,
        x0: xMin - rWrapMm, y0: yMin - rWrapMm, x1: xMax + rWrapMm, y1: yMax + rWrapMm,
        kind: kind, label: label, corner: corner || "tr", ex: ex || 0, ey: ey || 0
      });
    }
    function addTie(bx0, by0, bx1, by1, ex, ey) {
      hoops.push({
        bx0: bx0, by0: by0, bx1: bx1, by1: by1,
        x0: bx0, y0: by0, x1: bx1, y1: by1,
        kind: "tie", label: "拉筋", ex: ex || 0, ey: ey || 0
      });
    }

    var totalW = bw, totalH = bw;
    if (sh === "L") {
      var fL = Math.max(fl, 300);
      ls = Math.max(ls, bw + 250);
      totalW = ls; totalH = bw + fL;
      poly = [[0, 0], [ls, 0], [ls, bw], [bw, bw], [bw, totalH], [0, totalH]];
      // 核心区 4 角筋（唯一不重复）
      pushBar(cL, cL); pushBar(bw - cL, cL); pushBar(cL, bw - cL); pushBar(bw - cL, bw - cL);
      var rem = Math.max(0, totalBars - 4);
      var extH = Math.max(100, ls - bw);
      var extV = Math.max(100, fL);
      var nHPerSide = Math.max(1, Math.round((rem * 0.5) * extH / (extH + extV)));
      var nVPerSide = Math.max(1, Math.round((rem - 2 * nHPerSide) * 0.5));
      if (nVPerSide < 1) { nVPerSide = 1; }
      var topRowH = [[bw - cL, cL]];
      for (var ih = 1; ih <= nHPerSide; ih++) {
        var xh = (bw - cL) + (ls - bw) * (ih / nHPerSide);
        pushBar(xh, cL); pushBar(xh, bw - cL);
        topRowH.push([xh, cL]);
      }
      trackSpacing(topRowH);
      var leftColV = [[cL, bw - cL]];
      for (var iv = 1; iv <= nVPerSide; iv++) {
        var yv = (bw - cL) + (totalH - bw) * (iv / nVPerSide);
        pushBar(cL, yv); pushBar(bw - cL, yv);
        leftColV.push([cL, yv]);
      }
      trackSpacing(leftColV);
      // 复合封闭箍筋：按被包裹纵筋中心外扩 rWrapMm 生成，在核心区交叠拉结；等比例错开方向分别为右上(+1,-1)与左下(-1,+1)
      addClosedHoop(cL, cL, ls - cL, bw - cL, "outer", "①水平闭箍", "tr", 1, -0.8);
      addClosedHoop(cL, cL, bw - cL, totalH - cL, "inner", "②竖向闭箍", "bl", -1, 0.9);
      if (nHPerSide >= 3) {
        var xTieH = (bw - cL) + (ls - bw) * (Math.floor(nHPerSide / 2) / nHPerSide);
        addTie(xTieH, cL, xTieH, bw - cL, 1, 0.6);
      }
      if (nVPerSide >= 3) {
        var yTieV = (bw - cL) + (totalH - bw) * (Math.floor(nVPerSide / 2) / nVPerSide);
        addTie(cL, yTieV, bw - cL, yTieV, 0.6, 0.9);
      }
    } else if (sh === "T") {
      var fT = Math.max(fl, 300);
      totalW = 2 * fT + bw;
      totalH = bw + fT;
      var xW = fT;
      poly = [[0, 0], [totalW, 0], [totalW, bw], [xW + bw, bw], [xW + bw, totalH], [xW, totalH], [xW, bw], [0, bw]];
      pushBar(xW + cL, cL); pushBar(xW + bw - cL, cL); pushBar(xW + cL, bw - cL); pushBar(xW + bw - cL, bw - cL);
      var remT = Math.max(0, totalBars - 4);
      var nPairPerLeg = Math.max(1, Math.round(remT / 6));
      var leftFlangeBars = [], rightFlangeBars = [];
      for (var il = 1; il <= nPairPerLeg; il++) {
        var xl = (xW + cL) - xW * (il / nPairPerLeg);
        pushBar(xl, cL); pushBar(xl, bw - cL);
        leftFlangeBars.push(xl);
        var xr = (xW + bw - cL) + xW * (il / nPairPerLeg);
        pushBar(xr, cL); pushBar(xr, bw - cL);
        rightFlangeBars.push(xr);
      }
      var nWebT = Math.max(1, Math.round((remT - 4 * nPairPerLeg) * 0.5));
      for (var iw = 1; iw <= nWebT; iw++) {
        var yw = (bw - cL) + fT * (iw / nWebT);
        pushBar(xW + cL, yw); pushBar(xW + bw - cL, yw);
      }
      // ①全宽翼缘大闭箍(向上微偏) ②全高腹板闭箍(向下微偏) + 左右翼缘拉筋(精准扣在中间纵筋上)
      addClosedHoop(cL, cL, totalW - cL, bw - cL, "outer", "①翼缘闭箍", "tr", 0, -1.0);
      addClosedHoop(xW + cL, cL, xW + bw - cL, totalH - cL, "inner", "②腹板闭箍", "br", 0, 1.1);
      if (nPairPerLeg >= 2) {
        var xTieL = leftFlangeBars[Math.floor((leftFlangeBars.length - 1) / 2)];
        var xTieR = rightFlangeBars[Math.floor((rightFlangeBars.length - 1) / 2)];
        addTie(xTieL, cL, xTieL, bw - cL, -0.5, 0.8);
        addTie(xTieR, cL, xTieR, bw - cL, 0.5, 0.8);
      }
      var dStepT = fT / Math.max(nPairPerLeg, 1);
      minClrMm = Math.min(dStepT - dBar, bw - 2 * cL - dBar);
      maxCtrMm = Math.max(dStepT, bw - 2 * cL);
    } else if (sh === "+") {
      var fC = Math.max(fl, 300);
      totalW = 2 * fC + bw;
      totalH = 2 * fC + bw;
      poly = [
        [fC, 0], [fC + bw, 0], [fC + bw, fC], [totalW, fC], [totalW, fC + bw], [fC + bw, fC + bw],
        [fC + bw, totalH], [fC, totalH], [fC, fC + bw], [0, fC + bw], [0, fC], [fC, fC]
      ];
      pushBar(fC + cL, fC + cL); pushBar(fC + bw - cL, fC + cL);
      pushBar(fC + cL, fC + bw - cL); pushBar(fC + bw - cL, fC + bw - cL);
      var nLegC = Math.max(1, Math.round(Math.max(0, totalBars - 4) / 8));
      for (var ic = 1; ic <= nLegC; ic++) {
        var off = fC * (ic / nLegC);
        pushBar(fC + cL, (fC + cL) - off); pushBar(fC + bw - cL, (fC + cL) - off);
        pushBar(fC + cL, (fC + bw - cL) + off); pushBar(fC + bw - cL, (fC + bw - cL) + off);
        pushBar((fC + cL) - off, fC + cL); pushBar((fC + cL) - off, fC + bw - cL);
        pushBar((fC + bw - cL) + off, fC + cL); pushBar((fC + bw - cL) + off, fC + bw - cL);
      }
      addClosedHoop(cL, fC + cL, totalW - cL, fC + bw - cL, "outer", "①水平闭箍", "tr", 0.9, -0.7);
      addClosedHoop(fC + cL, cL, fC + bw - cL, totalH - cL, "inner", "②竖向闭箍", "bl", -0.9, 0.7);
      minClrMm = (fC / nLegC) - dBar;
      maxCtrMm = Math.max(fC / nLegC, bw - 2 * cL);
    } else {
      // I 形一字暗柱：上下两排均匀分布
      totalW = ls; totalH = bw;
      poly = [[0, 0], [ls, 0], [ls, bw], [0, bw]];
      var nRow = Math.max(2, Math.round(totalBars / 2));
      var topRow = [];
      for (var ii = 0; ii < nRow; ii++) {
        var xi = cL + (ls - 2 * cL) * (ii / (nRow - 1));
        pushBar(xi, cL); pushBar(xi, bw - cL);
        topRow.push([xi, cL]);
      }
      trackSpacing(topRow);
      // ①外大闭箍(向上微偏) ②内小闭箍(向下微偏，按实际包裹纵筋宽度等比例绘制) + 拉筋
      addClosedHoop(cL, cL, ls - cL, bw - cL, "outer", "①外大闭箍", "tr", 0, -1.0);
      if (nRow >= 4) {
        addClosedHoop(topRow[1][0], cL, topRow[nRow - 2][0], bw - cL, "inner", "②内小闭箍", "tl", 0, 1.0);
        if (nRow >= 6) {
          for (var tk = 2; tk < nRow - 2; tk += 2) {
            addTie(topRow[tk][0], cL, topRow[tk][0], bw - cL, 0, 2.0);
          }
        }
      } else if (nRow === 3) {
        addTie(topRow[1][0], cL, topRow[1][0], bw - cL, 0, 1.1);
      }
    }

    var minClrReq = Math.max(25, dBar);
    var spacingOk = (minClrMm === Infinity) ? true : (minClrMm >= minClrReq - 1e-3);
    if (minClrMm === Infinity) { minClrMm = Math.max(0, bw - 2 * cL - dBar); }

    return {
      sh: sh, bw: bw, ls: ls, fl: fl, totalW: totalW, totalH: totalH,
      dHoop: dHoop, dBar: dBar, cover: cover, cH: cH, cL: cL,
      poly: poly, barPts: barPts, hoops: hoops,
      actualBarCount: barPts.length,
      minClrMm: Math.round(minClrMm), minClrReq: minClrReq, maxCtrMm: Math.round(maxCtrMm),
      spacingOk: spacingOk
    };
  }

  // 在像素坐标系中绘制“严格包在纵筋外侧零重叠”的圆角封闭箍筋 + 135°抗震弯钩，或支持任意方向（竖向/水平）的单肢拉筋
  // rWrapPx = rDraw + strokeW * 0.5 + 0.55，使箍筋内皮与纵筋外皮之间留出清晰空隙、同心包络纵筋
  function drawWrappedHoopPx(hp, sx, sy, rWrapPx, color, strokeW, hookLenPx, shiftX, shiftY, layerExtraPx) {
    var dx = shiftX || 0, dy = shiftY || 0;
    if (hp.kind === "tie") {
      // 通用方向单肢拉筋（同时支持水平肢竖向拉筋、竖向肢水平拉筋）
      var ax = sx(hp.bx0) + dx, ay = sy(hp.by0) + dy;
      var bx = sx(hp.bx1) + dx, by = sy(hp.by1) + dy;
      var vx = bx - ax, vy = by - ay, L = Math.hypot(vx, vy) || 1;
      var ux = vx / L, uy = vy / L;       // 沿拉筋主轴单位向量
      var nx = -uy, ny = ux;              // 法向单位向量
      var r = rWrapPx;
      // 拉筋主干紧贴纵筋外侧（偏出法向 +r），两端绕纵筋半圆/135°弯钩向内折入
      var hl = Math.max(3.6, hookLenPx * 0.85);
      var p1x = ax + nx * r, p1y = ay + ny * r;
      var p2x = bx + nx * r, p2y = by + ny * r;
      // 上/左端 135° 弯钩绕过纵筋向核芯折入
      var h1aX = ax - ux * r, h1aY = ay - uy * r;
      var h1bX = h1aX + (ux - nx) * hl * 0.65, h1bY = h1aY + (uy - ny) * hl * 0.65;
      // 下/右端 135° 弯钩绕过纵筋向核芯折入
      var h2aX = bx + ux * r, h2aY = by + uy * r;
      var h2bX = h2aX + (-ux - nx) * hl * 0.65, h2bY = h2aY + (-uy - ny) * hl * 0.65;
      var dTie = 'M' + h1bX.toFixed(1) + ',' + h1bY.toFixed(1)
        + ' L' + h1aX.toFixed(1) + ',' + h1aY.toFixed(1)
        + ' Q' + (ax + (nx - ux) * r).toFixed(1) + ',' + (ay + (ny - uy) * r).toFixed(1) + ' ' + p1x.toFixed(1) + ',' + p1y.toFixed(1)
        + ' L' + p2x.toFixed(1) + ',' + p2y.toFixed(1)
        + ' Q' + (bx + (nx + ux) * r).toFixed(1) + ',' + (by + (ny + uy) * r).toFixed(1) + ' ' + h2aX.toFixed(1) + ',' + h2aY.toFixed(1)
        + ' L' + h2bX.toFixed(1) + ',' + h2bY.toFixed(1);
      return '<path d="' + dTie + '" fill="none" stroke="' + color + '" stroke-width="' + strokeW + '" stroke-linecap="round" stroke-linejoin="round"/>';
    }
    var exR = rWrapPx + (layerExtraPx || 0);
    var x0 = Math.min(sx(hp.bx0), sx(hp.bx1)) - exR + dx;
    var y0 = Math.min(sy(hp.by0), sy(hp.by1)) - exR + dy;
    var x1 = Math.max(sx(hp.bx0), sx(hp.bx1)) + exR + dx;
    var y1 = Math.max(sy(hp.by0), sy(hp.by1)) + exR + dy;
    var w = Math.max(2, x1 - x0), h = Math.max(2, y1 - y0);
    var rx = Math.min(exR, w * 0.35, h * 0.35);
    var hl2 = Math.max(4.0, Math.min(7.5, hookLenPx));
    var parts = [
      '<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1)
      + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1)
      + '" rx="' + rx.toFixed(1) + '" ry="' + rx.toFixed(1)
      + '" fill="none" stroke="' + color + '" stroke-width="' + strokeW + '"/>'
    ];
    // 135° 抗震双弯钩（从转角圆弧切点处沿 45° 平行伸入核芯区）
    var cn = hp.corner || "tr";
    var kx = (cn === "tr" || cn === "br") ? x1 : x0;
    var ky = (cn === "tr" || cn === "tl") ? y0 : y1;
    var dxS = (cn === "tr" || cn === "br") ? -1 : 1;
    var dyS = (cn === "tr" || cn === "tl") ? 1 : -1;
    var d1 = 'M' + kx.toFixed(1) + ',' + (ky + dyS * rx).toFixed(1)
      + ' L' + (kx + dxS * hl2 * 0.78).toFixed(1) + ',' + (ky + dyS * (rx + hl2 * 0.78)).toFixed(1);
    var d2 = 'M' + (kx + dxS * rx).toFixed(1) + ',' + ky.toFixed(1)
      + ' L' + (kx + dxS * (rx + hl2 * 0.78)).toFixed(1) + ',' + (ky + dyS * hl2 * 0.78).toFixed(1);
    parts.push('<path d="' + d1 + ' ' + d2 + '" fill="none" stroke="' + color + '" stroke-width="' + strokeW + '" stroke-linecap="round"/>');
    return parts.join("");
  }

  // 生成“完全等比例、微错开偏移”的复合箍分解示意 SVG（全部箍筋与拉筋共用同一比例 sc，配淡灰截面虚线轮廓）
  function renderExplodedHoopsSVG(edge, opts) {
    opts = opts || {};
    var g = layoutEdgeSectionGeometry(edge);
    var compact = !!opts.compact;
    var W = opts.width || (compact ? 126 : 240);
    var H = opts.height || (compact ? 84 : 176);
    var sw = compact ? 1.15 : 1.45;
    var shiftStep = compact ? 5.5 : 10.0;
    var padX = compact ? 18 : 34;
    var padTop = compact ? 14 : 26;
    var padBot = compact ? 16 : 26;

    // 所有箍筋严格使用同一个统一比例 sc（与真实截面完全同比例）
    var sc = Math.min((W - 2 * padX) / Math.max(g.totalW, 1), (H - padTop - padBot) / Math.max(g.totalH, 1));
    var ox = (W - g.totalW * sc) / 2;
    var oy = padTop + (H - padTop - padBot - g.totalH * sc) / 2;
    var sx = function (x) { return ox + x * sc; };
    var sy = function (y) { return oy + y * sc; };
    var rBarRef = compact ? 1.4 : 2.1;
    var rWrapPx = rBarRef + sw * 0.5 + 0.55;

    var s = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="background:#ffffff;border:1px solid #cbd5e1;border-radius:3px">'];
    // 1) 淡灰虚线混凝土截面轮廓 + 淡灰纵筋参考点（让读者一眼看清每道箍筋在截面中的真实比例与归属位置）
    var pStr = g.poly.map(function (p) { return sx(p[0]).toFixed(1) + "," + sy(p[1]).toFixed(1); }).join(" ");
    s.push('<polygon points="' + pStr + '" fill="rgba(241,245,249,0.55)" stroke="#cbd5e1" stroke-width="0.9" stroke-dasharray="2.5 2"/>');
    g.barPts.forEach(function (bp) {
      s.push('<circle cx="' + sx(bp[0]).toFixed(1) + '" cy="' + sy(bp[1]).toFixed(1) + '" r="' + rBarRef.toFixed(1) + '" fill="#cbd5e1"/>');
    });

    // 2) 每道封闭箍筋与拉筋按完全相同比例 sc 绘制，仅沿各自方向微错开 shiftStep 像素
    var colors = ["#0284c7", "#0f766e", "#d97706"];
    var cIdx = 0;
    g.hoops.forEach(function (hp) {
      var col = hp.kind === "tie" ? "#9333ea" : colors[(cIdx++) % colors.length];
      var shX = (hp.ex || 0) * shiftStep;
      var shY = (hp.ey || 0) * shiftStep;
      s.push(drawWrappedHoopPx(hp, sx, sy, rWrapPx, col, sw, compact ? 4.4 : 6.5, shX, shY, 0));
    });

    var nClosed = g.hoops.filter(function (h) { return h.kind !== "tie"; }).length;
    var nTie = g.hoops.filter(function (h) { return h.kind === "tie"; }).length;
    var capTxt = nClosed + "闭箍" + (nTie ? ("+" + nTie + "拉筋") : "") + " (同比例微错开)";
    s.push('<text x="' + (W / 2) + '" y="' + (H - 3) + '" text-anchor="middle" font-size="' + (compact ? '7.3' : '8.8') + '" fill="#475569">' + escXml(capTxt) + '</text>');
    s.push('</svg>');
    return s.join("");
  }

  function renderEdgeDetailSVG(edge, opts) {
    if (!edge) { return ""; }
    opts = opts || {};
    var compact = !!opts.compact;
    var g = layoutEdgeSectionGeometry(edge);
    var W = opts.width || (compact ? 132 : 300);
    var H = opts.height || (compact ? 84 : 186);
    var fillBg = edge.isYbz ? "#fef3c7" : "#e0f2fe";
    var sw = compact ? 1.05 : 1.35;
    var padX = compact ? 12 : 32;
    var padTop = compact ? 9 : 26;
    var padBot = compact ? 14 : 36;

    var sc = Math.min((W - 2 * padX) / Math.max(g.totalW, 1), (H - padTop - padBot) / Math.max(g.totalH, 1));
    var ox = (W - g.totalW * sc) / 2;
    var oy = padTop + (H - padTop - padBot - g.totalH * sc) / 2;
    var sx = function (x) { return ox + x * sc; };
    var sy = function (y) { return oy + y * sc; };

    // 按当前缩放自适应纵筋绘制半径，保证外箍严格包在纵筋外侧且与混凝土外皮保留清晰保护层空隙
    var bwPx = g.bw * sc;
    var cLPxRaw = g.cL * sc;
    var rMaxAllowed = Math.max(1.2, Math.min(compact ? 2.1 : 3.4, (cLPxRaw - sw - 1.4) * 0.72, bwPx * 0.085));
    var rDraw = Math.max(1.25, Math.min(rMaxAllowed, g.dBar * 0.5 * sc * 1.15));
    var rWrapPx = rDraw + sw * 0.5 + 0.55; // 箍筋内缘严格在纵筋外缘外侧 0.55px，绝对零重叠

    var pStr = g.poly.map(function (p) { return sx(p[0]).toFixed(1) + "," + sy(p[1]).toFixed(1); }).join(" ");
    var s = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="background:#ffffff;border:1px solid #cbd5e1;border-radius:3px">'];
    // 1) 混凝土截面轮廓
    s.push('<polygon points="' + pStr + '" fill="' + fillBg + '" stroke="#334155" stroke-width="' + (compact ? '1.2' : '1.6') + '"/>');
    // 2) 全部封闭箍筋（严格包在纵筋外侧，重叠箍筋微错层 0.9px 防重叠糊成一线）
    var hoopColors = ["#0284c7", "#0f766e", "#d97706"];
    var closedIdx = 0;
    g.hoops.forEach(function (hp) {
      var isTie = hp.kind === "tie";
      var col = isTie ? "#9333ea" : hoopColors[closedIdx % hoopColors.length];
      var extraLayer = isTie ? 0 : (closedIdx === 0 ? 0.55 : 0);
      if (!isTie) { closedIdx++; }
      s.push(drawWrappedHoopPx(hp, sx, sy, rWrapPx, col, sw, compact ? 4.2 : 6.2, 0, 0, extraLayer));
    });
    // 3) 纵筋圆点（严格在箍筋内部，与箍筋圆弧同心零重叠）
    g.barPts.forEach(function (bp) {
      s.push('<circle cx="' + sx(bp[0]).toFixed(1) + '" cy="' + sy(bp[1]).toFixed(1) + '" r="' + rDraw.toFixed(2) + '" fill="#dc2626"/>');
    });
    // 4) 尺寸标注与净距校核标识
    var clrTag = g.spacingOk ? '' : ' ⚠净距';
    if (!compact) {
      s.push('<text x="' + (W / 2) + '" y="16" text-anchor="middle" font-size="11" font-weight="600" fill="#0f172a">' + escXml(edge.code + " (" + g.sh + ") " + g.bw + "×" + g.ls) + '</text>');
      s.push('<text x="' + (W / 2) + '" y="' + (H - 18) + '" text-anchor="middle" font-size="10" fill="#334155">' + escXml(edge.barSpec + " · " + edge.hoopSpec + " (净距" + g.minClrMm + "mm" + clrTag + ")") + '</text>');
      s.push('<text x="' + (W / 2) + '" y="' + (H - 5) + '" text-anchor="middle" font-size="9.5" fill="#64748b">λv=' + f2(edge.lambdaV) + ' ρv=' + f2(edge.rhoVReqPct) + '% lc=' + edge.lcMm + 'mm</text>');
    } else {
      s.push('<text x="' + (W / 2) + '" y="' + (H - 3) + '" text-anchor="middle" font-size="7.5" fill="' + (g.spacingOk ? '#475569' : '#dc2626') + '">' + escXml(g.sh + " " + g.bw + "×" + g.ls + " 净" + g.minClrMm + "mm" + clrTag) + '</text>');
    }
    s.push('</svg>');
    return s.join("");
  }

  // 将连续楼层压缩为区间文本，如 [1,2,3,5,6] -> "1F~3F, 5F~6F"
  function formatStoryRanges(storyNos) {
    var arr = [];
    var seen = {};
    (storyNos || []).forEach(function (n) { if (!seen[n]) { seen[n] = true; arr.push(n); } });
    arr.sort(function (a, b) { return a - b; });
    if (!arr.length) { return "-"; }
    var segs = [], start = arr[0], prev = arr[0];
    for (var i = 1; i < arr.length; i++) {
      if (arr[i] === prev + 1) { prev = arr[i]; continue; }
      segs.push(start === prev ? (start + "F") : (start + "F~" + prev + "F"));
      start = prev = arr[i];
    }
    segs.push(start === prev ? (start + "F") : (start + "F~" + prev + "F"));
    return segs.join(", ");
  }

  // 仿 YJK 暗柱（边缘构件）配筋表：按 {hashKey} 跨楼层归并，统计适用楼层区间与每层个数
  function buildEdgeSchedule(edgeMembers, opts) {
    opts = opts || {};
    var list = Array.isArray(edgeMembers) ? edgeMembers : [];
    var byHash = {};
    list.forEach(function (em) {
      if (!em) { return; }
      var hk = em.hashKey || (em.edgeKind + "|" + em.shapeType + "|" + em.bwMm + "x" + em.lShadowMm + "|" + em.barSpec + "|" + em.hoopSpec);
      if (!byHash[hk]) {
        byHash[hk] = {
          hashKey: hk,
          edgeKind: em.edgeKind,
          isYbz: !!em.isYbz,
          shapeType: em.shapeType || "I",
          bwMm: em.bwMm, lcMm: em.lcMm, lShadowMm: em.lShadowMm,
          lNonShadowMm: em.lNonShadowMm || 0, flangeExtMm: em.flangeExtMm || 0,
          matLabel: em.matLabel || "C30",
          barSpec: em.barSpec, hoopSpec: em.hoopSpec,
          tieSpec: em.isYbz ? ((em.barSpec && em.barSpec[0] === "D" ? "C" : "C") + "8@" + Math.max(150, (em.hoopGap || 100) * 2)) : "-",
          asCalcCm2: num(em.asCalcCm2, 0),
          asNeedCm2: num(em.asNeedCm2, 0),
          asProvCm2: num(em.asProvCm2, 0),
          rhoProvPct: num(em.rhoProvPct, 0),
          lambdaV: num(em.lambdaV, 0),
          rhoVReqPct: num(em.rhoVReqPct, 0),
          femWarn: false,
          totalCount: 0,
          storiesMap: {},
          sample: em
        };
      }
      var rec = byHash[hk];
      rec.totalCount++;
      rec.storiesMap[em.storyNo] = (rec.storiesMap[em.storyNo] || 0) + 1;
      if (num(em.asCalcCm2, 0) > rec.asCalcCm2) { rec.asCalcCm2 = num(em.asCalcCm2, 0); }
      if (num(em.asNeedCm2, 0) > rec.asNeedCm2) { rec.asNeedCm2 = num(em.asNeedCm2, 0); }
      if (em.femWarn) { rec.femWarn = true; }
    });
    var rows = Object.keys(byHash).map(function (k) {
      var r = byHash[k];
      var sNos = Object.keys(r.storiesMap).map(Number).sort(function (a, b) { return a - b; });
      r.storyNos = sNos;
      r.storyRange = formatStoryRanges(sNos);
      r.minStory = sNos[0] || 1;
      r.maxStory = sNos[sNos.length - 1] || 1;
      r.avgPerFloor = +(r.totalCount / Math.max(sNos.length, 1)).toFixed(1);
      return r;
    });
    var kindRank = { YBZ: 0, "YBZ-DZ": 1, GBZ: 2, DZ: 3 };
    rows.sort(function (a, b) {
      var ka = kindRank[a.edgeKind] != null ? kindRank[a.edgeKind] : 9;
      var kb = kindRank[b.edgeKind] != null ? kindRank[b.edgeKind] : 9;
      if (ka !== kb) { return ka - kb; }
      if (a.minStory !== b.minStory) { return a.minStory - b.minStory; }
      return (b.asProvCm2 - a.asProvCm2) || (b.totalCount - a.totalCount);
    });
    var seq = { YBZ: 1, "YBZ-DZ": 1, GBZ: 1, DZ: 1 };
    rows.forEach(function (r) {
      var pfx = r.edgeKind || "GBZ";
      r.scheduleCode = pfx + (seq[pfx]++);
    });
    return {
      rows: rows,
      totalEdges: list.length,
      ybzTotal: list.filter(function (e) { return e && e.isYbz; }).length,
      gbzTotal: list.filter(function (e) { return e && !e.isYbz; }).length,
      specCount: rows.length
    };
  }

  function renderEdgeScheduleHTML(edgeMembers, opts) {
    opts = opts || {};
    var sched = buildEdgeSchedule(edgeMembers, opts);
    if (!sched.rows.length) { return '<div class="cb-empty">当前模型暂无边缘构件（暗柱）数据</div>'; }
    var maxRows = opts.maxRows || 200;
    var showRows = sched.rows.slice(0, maxRows);
    var h = [];
    if (opts.standalone) {
      h.push('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + escXml(opts.title || "剪力墙暗柱（边缘构件）配筋表") + '</title>');
      h.push('<style>body{font-family:"Segoe UI","Microsoft YaHei",sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:18px}');
      h.push('.es-card{background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:16px 18px;box-shadow:0 2px 10px rgba(15,23,42,.05)}');
      h.push('.es-head{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #1e293b;padding-bottom:10px;margin-bottom:12px}');
      h.push('.es-head h1{font-size:18px;margin:0}.es-sub{font-size:12px;color:#475569;margin-top:4px}');
      h.push('.es-kpis{display:flex;gap:14px;font-size:12px}.es-kpis span b{font-size:15px;color:#1d4ed8}');
      h.push('table.es-tbl{width:100%;border-collapse:collapse;font-size:12px}');
      h.push('table.es-tbl th,table.es-tbl td{border:1px solid #cbd5e1;padding:6px 8px;text-align:center;vertical-align:middle}');
      h.push('table.es-tbl th{background:#f1f5f9;font-weight:600;color:#1e293b;white-space:nowrap}');
      h.push('table.es-tbl tr:nth-child(even) td{background:#f8fafc}');
      h.push('.es-tag{display:inline-block;padding:2px 6px;border-radius:4px;font-weight:700;font-size:11px}');
      h.push('.es-ybz{background:#fef3c7;color:#92400e;border:1px solid #f59e0b}.es-gbz{background:#e0f2fe;color:#075985;border:1px solid #38bdf8}');
      h.push('.es-note{margin-top:10px;font-size:11px;color:#64748b;line-height:1.5}</style></head><body><div class="es-card">');
      h.push('<div class="es-head"><div><h1>' + escXml(opts.title || "剪力墙暗柱（边缘构件）配筋表") + '</h1>');
      h.push('<div class="es-sub">' + escXml(opts.subtitle || "对标 YJK 墙柱配筋表口径 · JGJ 3-2010 §7.2.14~§7.2.16 · 跨楼层同规格自动归并") + '</div></div>');
      h.push('<div class="es-kpis"><span>归并规格 <b>' + sched.specCount + '</b> 种</span><span>总暗柱数 <b>' + sched.totalEdges + '</b> 个</span><span>YBZ <b>' + sched.ybzTotal + '</b></span><span>GBZ <b>' + sched.gbzTotal + '</b></span></div></div>');
    }
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact es-tbl"><thead><tr>');
    h.push('<th>编号</th><th>适用楼层<br>(共/均)</th><th>截面配筋大样<br>(外箍包纵筋)</th><th>复合箍拉开分解<br>(135°闭箍)</th><th>阴影区尺寸<br>b×l (mm)</th><th>全部纵筋</th><th>箍筋 / 加密</th><th>实配 / 需配<br>(cm²)</th><th>配筋率</th><th>λv / ρv</th><th>非阴影区 lc<br>拉筋</th><th>砼</th>');
    h.push('</tr></thead><tbody>');
    showRows.forEach(function (r) {
      var clsTag = r.isYbz ? "es-tag es-ybz" : "es-tag es-gbz";
      var dimTxt = r.bwMm + "×" + r.lShadowMm + (r.flangeExtMm ? (" (翼" + r.flangeExtMm + ")") : "");
      var svgThumb = renderEdgeDetailSVG(r.sample, { compact: true, width: 118, height: 76 });
      var hoopThumb = renderExplodedHoopsSVG(r.sample, { compact: true, width: 108, height: 76 });
      var nonShTxt = r.isYbz && r.lNonShadowMm > 0 ? (r.lNonShadowMm + "mm<br>" + escXml(r.tieSpec)) : "—";
      h.push('<tr>');
      h.push('<td><span class="' + clsTag + '">' + escXml(r.scheduleCode) + '</span>' + (r.femWarn ? '<br><small style="color:#d97706">⚠xt>lc</small>' : '') + '</td>');
      h.push('<td><b>' + escXml(r.storyRange) + '</b><br><small style="color:#64748b">' + r.totalCount + '处 / ' + r.avgPerFloor + '处·层</small></td>');
      h.push('<td style="padding:3px">' + svgThumb + '</td>');
      h.push('<td style="padding:3px">' + hoopThumb + '</td>');
      h.push('<td>' + escXml(r.shapeType + "形") + '<br>' + escXml(dimTxt) + '</td>');
      h.push('<td><b style="color:#b91c1c">' + escXml(r.barSpec) + '</b></td>');
      h.push('<td><b style="color:#0369a1">' + escXml(r.hoopSpec) + '</b></td>');
      h.push('<td>' + f1(r.asProvCm2) + ' / ' + f1(r.asNeedCm2) + '</td>');
      h.push('<td>' + f2(r.rhoProvPct) + '%</td>');
      h.push('<td>' + (r.isYbz ? (f2(r.lambdaV) + '<br>' + f2(r.rhoVReqPct) + '%') : '构造') + '</td>');
      h.push('<td>' + nonShTxt + '</td>');
      h.push('<td>' + escXml(r.matLabel) + '</td>');
      h.push('</tr>');
    });
    h.push('</tbody></table></div>');
    if (sched.rows.length > maxRows) {
      h.push('<div class="es-note">共 ' + sched.rows.length + ' 种规格，仅展示前 ' + maxRows + ' 种。</div>');
    }
    if (opts.standalone) {
      h.push('<div class="es-note">注：① YBZ=约束边缘构件（黄色），GBZ=构造边缘构件（蓝色）；② 混凝土强度等级低于 C35 时，体积配箍率 ρv 按 JGJ 3 §7.2.15 注3 取 fc=16.7 MPa 计算；③ ⚠xt&gt;lc 表示壳元真实受拉区长度略超出经验 lc，施工图阶段宜复核非阴影区配筋。</div>');
      h.push('</div></body></html>');
    }
    return h.join("");
  }

  function renderCompositeContourSVG(cg, opts) {
    if (!cg || !Array.isArray(cg.contourPts) || cg.contourPts.length < 3) { return ""; }
    opts = opts || {};
    var W = opts.width || 300, H = opts.height || 240, pad = 34;
    var pts = cg.contourPts;
    var maxAbsX = 1, maxAbsY = 1;
    pts.forEach(function (p) {
      if (Math.abs(p.My) > maxAbsX) { maxAbsX = Math.abs(p.My); }
      if (Math.abs(p.Mx) > maxAbsY) { maxAbsY = Math.abs(p.Mx); }
    });
    (cg.scatterPts || []).forEach(function (p) {
      if (Math.abs(p.My) > maxAbsX) { maxAbsX = Math.abs(p.My); }
      if (Math.abs(p.Mx) > maxAbsY) { maxAbsY = Math.abs(p.Mx); }
    });
    maxAbsX *= 1.15; maxAbsY *= 1.15;
    var cx = W / 2, cy = (H + 8) / 2;
    var rx = (W / 2 - pad) / maxAbsX, ry = (H / 2 - pad) / maxAbsY;
    var sc = Math.min(rx, ry);
    var sx = function (my) { return cx + my * sc; };
    var sy = function (mx) { return cy - mx * sc; };
    var polyStr = pts.map(function (p) { return sx(p.My).toFixed(1) + "," + sy(p.Mx).toFixed(1); }).join(" ");
    var s = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:4px">'];
    s.push('<line x1="12" y1="' + cy.toFixed(1) + '" x2="' + (W - 12) + '" y2="' + cy.toFixed(1) + '" stroke="#94a3b8" stroke-dasharray="3 3"/>');
    s.push('<line x1="' + cx.toFixed(1) + '" y1="22" x2="' + cx.toFixed(1) + '" y2="' + (H - 16) + '" stroke="#94a3b8" stroke-dasharray="3 3"/>');
    s.push('<polygon points="' + polyStr + '" fill="rgba(79,70,229,0.14)" stroke="#4f46e5" stroke-width="2"/>');
    (cg.scatterPts || []).forEach(function (sp) {
      s.push('<circle cx="' + sx(sp.My).toFixed(1) + '" cy="' + sy(sp.Mx).toFixed(1) + '" r="2.6" fill="#dc2626" opacity="0.85"/>');
    });
    s.push('<text x="' + (W / 2) + '" y="14" text-anchor="middle" font-size="10.5" font-weight="600" fill="#0f172a">' + escXml(cg.code + " Mx-My 包络 (N=" + f1(cg.N) + "kN, η=" + f2(cg.maxEtaPmm) + ")") + '</text>');
    s.push('<text x="' + (W - 14) + '" y="' + (cy - 4).toFixed(1) + '" text-anchor="end" font-size="9" fill="#475569">My</text>');
    s.push('<text x="' + (cx + 4).toFixed(1) + '" y="30" font-size="9" fill="#475569">Mx</text>');
    s.push('</svg>');
    return s.join("");
  }

  var api = {
    CONC: CONC, REBAR: REBAR,
    getWallLimits: getWallLimits,
    buildWallTopology: buildWallTopology,
    rotateMembraneToWall: rotateMembraneToWall,
    integratePierEnds: integratePierEnds,
    integratePierProfile: integratePierProfile,
    integrateSpandrelBeam: integrateSpandrelBeam,
    computeModalPierForces: computeModalPierForces,
    solveWallEccCompression: solveWallEccCompression,
    solveWallEccTension: solveWallEccTension,
    solveWallShear: solveWallShear,
    checkWallStability: checkWallStability,
    buildEdgeMembers: buildEdgeMembers,
    parseCompositeWallSets: parseCompositeWallSets,
    buildCompositeFibers: buildCompositeFibers,
    solveCompositeSliceContour: solveCompositeSliceContour,
    designCompositeWallGroup: designCompositeWallGroup,
    designAllWalls: designAllWalls,
    renderPierPMSVG: renderPierPMSVG,
    renderPierProfileSVG: renderPierProfileSVG,
    layoutEdgeSectionGeometry: layoutEdgeSectionGeometry,
    renderExplodedHoopsSVG: renderExplodedHoopsSVG,
    renderEdgeDetailSVG: renderEdgeDetailSVG,
    renderCompositeContourSVG: renderCompositeContourSVG,
    buildEdgeSchedule: buildEdgeSchedule,
    renderEdgeScheduleHTML: renderEdgeScheduleHTML
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameWallDesign = api;
})(typeof window !== "undefined" ? window : globalThis);
