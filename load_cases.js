/* FrameLab 荷载工况与规范荷载组合引擎（仿照 YJK / GB 55001 / GB 50009）
 * 零 DOM 依赖，可同时在浏览器 (window.FrameLoadCases) 与 Node (module.exports) 中使用。
 *
 * 核心能力：
 *   1. 标准工况定义：D(恒载)、L(活载)、Wx/Wy(风载)、Ex/Ey(水平地震)
 *   2. 构件自重自动计算（归入 D 工况：横向分量加到杆件均布荷载，轴向分量等效分配到两端节点）
 *   3. 规范组合自动生成：基本组合 (ULS)、标准组合 (SLS-k)、准永久组合 (SLS-q)，支持自定义增删改
 *   4. 多工况线性叠加：瞬间合成任意组合的完整 ana 结果对象（与 FrameSolver.solve 完全同形）
 *   5. 杆件加密站位全组合采样：为 design.js 三区段包络计算提供精确的 (N, Vy, Vz, My, Mz, T) 与控制组合号
 */
(function (global) {
  "use strict";

  var CASE_ORDER = ["D", "L", "Wx", "Wy", "Ex", "Ey"];
  var PORTAL_EXTRA_CASES = ["WxL", "WxR", "S1", "S2", "S3", "S4", "CDL", "CDR", "CTL", "CTR"];
  var SNOW_CASE_IDS = ["S1", "S2", "S3", "S4"];
  var DIR_WIND_IDS = ["WxL", "WxR"];
  var CRANE_VERT_IDS = ["CDL", "CDR"];
  var CRANE_LAT_IDS = ["CTL", "CTR"];
  var CRANE_CASE_IDS = CRANE_VERT_IDS.concat(CRANE_LAT_IDS);
  var EXTRA_CASE_KEYS = ["L_A", "L_B", "Ex+", "Ex-", "Ey+", "Ey-"].concat(PORTAL_EXTRA_CASES);
  var ALL_COMBO_KEYS = CASE_ORDER.concat(EXTRA_CASE_KEYS);

  var STANDARD_CASES = {
    D:   { id: "D",   name: "恒载",        short: "D",   kind: "dead",  color: "#e5b567", desc: "永久荷载（结构自重、屋面/楼面恒载等）" },
    L:   { id: "L",   name: "活载",        short: "L",   kind: "live",  color: "#4fd1ff", desc: "楼面/屋面可变活荷载" },
    Wx:  { id: "Wx",  name: "X向风载",     short: "Wx",  kind: "wind",  color: "#63e06a", desc: "X方向水平风荷载（组合时自动考虑 ± 双向）" },
    Wy:  { id: "Wy",  name: "Y向风载",     short: "Wy",  kind: "wind",  color: "#80ed99", desc: "Y方向水平风荷载（3D，组合时自动考虑 ± 双向）" },
    Ex:  { id: "Ex",  name: "X向地震",     short: "Ex",  kind: "quake", color: "#ff7b7b", desc: "X方向水平地震作用（组合时自动考虑 ± 双向）" },
    Ey:  { id: "Ey",  name: "Y向地震",     short: "Ey",  kind: "quake", color: "#ffa8a8", desc: "Y方向水平地震作用（3D，组合时自动考虑 ± 双向）" },
    WxL: { id: "WxL", name: "左风(+X)",    short: "WxL", kind: "wind",  color: "#34d399", desc: "门式刚架左风工况（GB 51022 定向墙面风压/吸 + 屋面法向风吸，不反号）" },
    WxR: { id: "WxR", name: "右风(-X)",    short: "WxR", kind: "wind",  color: "#2dd4bf", desc: "门式刚架右风工况（GB 51022 定向墙面风压/吸 + 屋面法向风吸，不反号）" },
    S1:  { id: "S1",  name: "均匀雪",      short: "S1",  kind: "snow",  color: "#a5f3fc", desc: "屋面全跨均匀积雪（GB 50009 表7.2.1，与活载 L 互斥）" },
    S2:  { id: "S2",  name: "左不均雪",    short: "S2",  kind: "snow",  color: "#bae6fd", desc: "双坡屋面左不均匀积雪（左半坡轻/右半坡满，与 L 及其他雪工况互斥）" },
    S3:  { id: "S3",  name: "右不均雪",    short: "S3",  kind: "snow",  color: "#c7d2fe", desc: "双坡屋面右不均匀积雪（左半坡满/右半坡轻，与 L 及其他雪工况互斥）" },
    S4:  { id: "S4",  name: "谷线积雪",    short: "S4",  kind: "snow",  color: "#ddd6fe", desc: "多跨天沟/谷线堆积积雪（梯形 μr=1.4→0.5，与 L 及其他雪工况互斥）" },
    CDL: { id: "CDL", name: "吊车左满",    short: "CDL", kind: "crane", color: "#f59e0b", desc: "吊车左偏满载竖向工况（左轨 Dmax + 右轨 Dmin，含偏心弯矩 M=D·e，与 CDR 互斥）" },
    CDR: { id: "CDR", name: "吊车右满",    short: "CDR", kind: "crane", color: "#fb923c", desc: "吊车右偏满载竖向工况（左轨 Dmin + 右轨 Dmax，含偏心弯矩 M=D·e，与 CDL 互斥）" },
    CTL: { id: "CTL", name: "吊车左刹",    short: "CTL", kind: "crane", color: "#eab308", desc: "吊车横向水平制动力向左（-Tmax，含轨顶至牛腿弯矩，与 CTR 互斥）" },
    CTR: { id: "CTR", name: "吊车右刹",    short: "CTR", kind: "crane", color: "#facc15", desc: "吊车横向水平制动力向右（+Tmax，含轨顶至牛腿弯矩，与 CTL 互斥）" }
  };

  function emptyBucket() {
    return { memLoads: {}, nodeLoads: {}, areaLoads: {} };
  }

  function createEmptyStore() {
    var store = {};
    CASE_ORDER.forEach(function (id) { store[id] = emptyBucket(); });
    return store;
  }

  function normalizeStore(raw) {
    var store = createEmptyStore();
    if (!raw || typeof raw !== "object") { return store; }
    CASE_ORDER.concat(PORTAL_EXTRA_CASES).forEach(function (id) {
      var b = raw[id];
      var isExtra = PORTAL_EXTRA_CASES.indexOf(id) >= 0;
      if (b && typeof b === "object") {
        var nb = {
          memLoads: b.memLoads ? JSON.parse(JSON.stringify(b.memLoads)) : {},
          nodeLoads: b.nodeLoads ? JSON.parse(JSON.stringify(b.nodeLoads)) : {},
          areaLoads: b.areaLoads ? JSON.parse(JSON.stringify(b.areaLoads)) : {}
        };
        if (b._autoWind && typeof b._autoWind === "object") {
          nb._autoWind = JSON.parse(JSON.stringify(b._autoWind));
        }
        if (!isExtra || hasCaseLoads(nb)) {
          store[id] = nb;
        }
      }
    });
    return store;
  }

  function hasNonZeroNodeLoad(nl) {
    if (!nl) { return false; }
    return Math.abs(nl.fx || 0) > 1e-12 || Math.abs(nl.fy || 0) > 1e-12 ||
           Math.abs(nl.fz || 0) > 1e-12 || Math.abs(nl.mx || 0) > 1e-12 ||
           Math.abs(nl.my || 0) > 1e-12 || Math.abs(nl.mz || 0) > 1e-12;
  }

  function hasNonZeroMemLoad(arr) {
    if (!Array.isArray(arr) || !arr.length) { return false; }
    return arr.some(function (ld) {
      if (!ld) { return false; }
      if (ld.type === "udl") { return Math.abs(ld.q || 0) > 1e-12; }
      if (ld.type === "point") { return Math.abs(ld.P || 0) > 1e-12; }
      if (ld.type === "trap") { return Math.abs(ld.q1 || 0) > 1e-12 || Math.abs(ld.q2 || 0) > 1e-12; }
      return false;
    });
  }

  function hasNonZeroAreaLoad(al) {
    if (!al) { return false; }
    return Math.abs(al.qx || 0) > 1e-12 || Math.abs(al.qz != null ? al.qz : (al.qy || 0)) > 1e-12;
  }

  function countCaseItems(bucket) {
    if (!bucket) { return 0; }
    var c = 0;
    Object.keys(bucket.nodeLoads || {}).forEach(function (k) {
      if (hasNonZeroNodeLoad(bucket.nodeLoads[k])) { c++; }
    });
    Object.keys(bucket.memLoads || {}).forEach(function (k) {
      var arr = bucket.memLoads[k];
      if (Array.isArray(arr)) {
        arr.forEach(function (ld) { if (hasNonZeroMemLoad([ld])) { c++; } });
      }
    });
    Object.keys(bucket.areaLoads || {}).forEach(function (k) {
      if (hasNonZeroAreaLoad(bucket.areaLoads[k])) { c++; }
    });
    return c;
  }

  function hasCaseLoads(bucket) {
    return countCaseItems(bucket) > 0;
  }

  function activeCaseIds(store, opts) {
    var ids = [];
    CASE_ORDER.forEach(function (id) {
      if ((id === "D" && opts && (opts.autoSelfWeight || opts.autoSlabSelfWeight)) || hasCaseLoads(store && store[id])) {
        ids.push(id);
      }
    });
    PORTAL_EXTRA_CASES.forEach(function (id) {
      if (hasCaseLoads(store && store[id])) {
        ids.push(id);
      }
    });
    if (!ids.length) { ids.push("D"); }
    return ids;
  }

  function listDisplayCaseIds(store) {
    var ids = CASE_ORDER.slice();
    PORTAL_EXTRA_CASES.forEach(function (id) {
      if (hasCaseLoads(store && store[id])) {
        ids.push(id);
      }
    });
    return ids;
  }

  /* ---------------- 截面面积与材料重度（自重用） ---------------- */

  function sectionArea(sec) {
    if (!sec) { return 0.12; }
    var hEff = (sec.hEnd > 0 && Math.abs(sec.hEnd - (sec.h || 0)) > 1e-4) ? 0.5 * ((sec.h || 0.4) + sec.hEnd) : (sec.h || 0.4);
    var bEff = (sec.bEnd > 0 && Math.abs(sec.bEnd - (sec.b || 0)) > 1e-4) ? 0.5 * ((sec.b || 0.2) + sec.bEnd) : (sec.b || 0.2);
    if (sec.type === "rect") { return Math.max(0, bEff * hEff); }
    if (sec.type === "circle") { var d = sec.d || 0.4; return Math.PI * d * d / 4; }
    if (sec.type === "I") {
      var h = hEff, b = bEff, tw = sec.tw || 0.008, tf = sec.tf || 0.012;
      return Math.max(0, 2 * b * tf + Math.max(0, h - 2 * tf) * tw);
    }
    if (sec.type === "box") {
      var hb = hEff, bb = bEff, twb = sec.tw || sec.t || 0.01, tfb = sec.tf || sec.t || twb;
      var bi = Math.max(0, bb - 2 * twb), hi = Math.max(0, hb - 2 * tfb);
      return Math.max(0, bb * hb - bi * hi);
    }
    if (sec.type === "pipe") {
      var dp = sec.d || 0.3, tp = Math.min(sec.t || 0.008, dp * 0.49), di = Math.max(0, dp - 2 * tp);
      return Math.max(0, Math.PI * (dp * dp - di * di) / 4);
    }
    return 0.12;
  }

  function materialUnitWeight(mat) {
    var lbl = String((mat && mat.label) || "C30").toUpperCase();
    if (/(?:^|[^A-Z0-9])Q\d{3}|STEEL|钢/.test(lbl)) { return 78.5; }
    if (/^AL|铝/.test(lbl)) { return 27.0; }
    return 25.0; // 钢筋混凝土 25 kN/m³
  }

  function cloneBucket(bucket) {
    var out = {
      memLoads: JSON.parse(JSON.stringify((bucket && bucket.memLoads) || {})),
      nodeLoads: JSON.parse(JSON.stringify((bucket && bucket.nodeLoads) || {})),
      areaLoads: JSON.parse(JSON.stringify((bucket && bucket.areaLoads) || {}))
    };
    if (bucket && bucket._autoWind && typeof bucket._autoWind === "object") {
      out._autoWind = JSON.parse(JSON.stringify(bucket._autoWind));
    }
    return out;
  }

  // 在不破坏手动风载的前提下，替换或清除某风工况桶中的自动风荷载分量
  function setAutoWindBucket(bucket, autoBucket) {
    var target = bucket || emptyBucket();
    if (!target.nodeLoads) { target.nodeLoads = {}; }
    if (!target.memLoads) { target.memLoads = {}; }
    if (!target.areaLoads) { target.areaLoads = {}; }
    var prevAuto = (target._autoWind && target._autoWind.nodeLoads) || {};
    var compKeys = ["fx", "fy", "fz", "mx", "my", "mz"];
    Object.keys(prevAuto).forEach(function (nid) {
      var cur = target.nodeLoads[nid];
      var pa = prevAuto[nid];
      if (!cur || !pa) { return; }
      compKeys.forEach(function (k) {
        var v = (cur[k] || 0) - (pa[k] || 0);
        cur[k] = Math.abs(v) < 1e-9 ? 0 : Math.round(v * 1e4) / 1e4;
      });
      if (!hasNonZeroNodeLoad(cur)) {
        delete target.nodeLoads[nid];
      }
    });
    var nextAuto = (autoBucket && autoBucket.nodeLoads) ? JSON.parse(JSON.stringify(autoBucket.nodeLoads)) : {};
    var hasNext = false;
    Object.keys(nextAuto).forEach(function (nid) {
      var na = nextAuto[nid];
      if (!hasNonZeroNodeLoad(na)) { delete nextAuto[nid]; return; }
      hasNext = true;
      var cur = target.nodeLoads[nid] || (target.nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
      compKeys.forEach(function (k) {
        var v = (cur[k] || 0) + (na[k] || 0);
        cur[k] = Math.abs(v) < 1e-9 ? 0 : Math.round(v * 1e4) / 1e4;
      });
    });
    if (hasNext) {
      target._autoWind = { nodeLoads: nextAuto };
    } else {
      delete target._autoWind;
    }
    return target;
  }

  function clearAutoWindBucket(bucket) {
    if (!bucket) { return emptyBucket(); }
    return setAutoWindBucket(bucket, emptyBucket());
  }

  // 检查风荷载桶中是否包含自动风载与手动风载（用于 LOAD-06 同向重复检测）
  function inspectWindSources(bucket) {
    if (!bucket) { return { hasAuto: false, hasManual: false, autoCount: 0, manualCount: 0 }; }
    var autoNodes = (bucket._autoWind && bucket._autoWind.nodeLoads) || {};
    var autoCount = 0;
    Object.keys(autoNodes).forEach(function (nid) {
      if (hasNonZeroNodeLoad(autoNodes[nid])) { autoCount++; }
    });
    var manualCount = 0;
    var compKeys = ["fx", "fy", "fz", "mx", "my", "mz"];
    Object.keys(bucket.nodeLoads || {}).forEach(function (nid) {
      var cur = bucket.nodeLoads[nid];
      if (!hasNonZeroNodeLoad(cur)) { return; }
      var pa = autoNodes[nid];
      if (!pa) { manualCount++; return; }
      var diff = compKeys.some(function (k) { return Math.abs((cur[k] || 0) - (pa[k] || 0)) > 1e-6; });
      if (diff) { manualCount++; }
    });
    Object.keys(bucket.memLoads || {}).forEach(function (mid) {
      var arr = bucket.memLoads[mid];
      if (Array.isArray(arr)) {
        arr.forEach(function (ld) { if (hasNonZeroMemLoad([ld])) { manualCount++; } });
      }
    });
    Object.keys(bucket.areaLoads || {}).forEach(function (aid) {
      if (hasNonZeroAreaLoad(bucket.areaLoads[aid])) { manualCount++; }
    });
    return {
      hasAuto: autoCount > 0,
      hasManual: manualCount > 0,
      autoCount: autoCount,
      manualCount: manualCount
    };
  }

  function polygonArea3D(pts) {
    if (!pts || pts.length < 3) { return 0; }
    var p0 = pts[0], area = 0;
    for (var i = 1; i + 1 < pts.length; i++) {
      var u0 = pts[i][0] - p0[0], u1 = pts[i][1] - p0[1], u2 = pts[i][2] - p0[2];
      var v0 = pts[i + 1][0] - p0[0], v1 = pts[i + 1][1] - p0[1], v2 = pts[i + 1][2] - p0[2];
      var cx = u1 * v2 - u2 * v1, cy = u2 * v0 - u0 * v2, cz = u0 * v1 - u1 * v0;
      area += 0.5 * Math.hypot(cx, cy, cz);
    }
    return area;
  }

  function polyArea2D(pts) {
    var s = 0;
    for (var i = 0; i < pts.length; i++) {
      var a = pts[i], b = pts[(i + 1) % pts.length];
      s += a.x * b.y - b.x * a.y;
    }
    return Math.abs(0.5 * s);
  }

  function polyCentroid2D(pts) {
    var n = pts.length;
    if (!n) { return { x: 0, y: 0 }; }
    var a2 = 0, cx = 0, cy = 0;
    for (var i = 0; i < n; i++) {
      var p = pts[i], q = pts[(i + 1) % n];
      var cr = p.x * q.y - q.x * p.y;
      a2 += cr;
      cx += (p.x + q.x) * cr;
      cy += (p.y + q.y) * cr;
    }
    if (Math.abs(a2) <= 1e-12) {
      var sx = 0, sy = 0;
      for (var j = 0; j < n; j++) { sx += pts[j].x; sy += pts[j].y; }
      return { x: sx / n, y: sy / n };
    }
    return { x: cx / (3 * a2), y: cy / (3 * a2) };
  }

  function matchCollinearSubEdges(p1, p2, candidates, tol) {
    var dx = p2.x - p1.x, dy = p2.y - p1.y;
    var Le = Math.hypot(dx, dy);
    if (Le <= 1e-9) { return { Le: 0, matches: [], gaps: [] }; }
    var ux = dx / Le, uy = dy / Le;
    var tolP = Math.max(1e-4, tol || 0.05);
    var raw = [];
    for (var i = 0; i < candidates.length; i++) {
      var b = candidates[i];
      var dax = b.ax - p1.x, day = b.ay - p1.y;
      var dbx = b.bx - p1.x, dby = b.by - p1.y;
      var perpA = Math.abs(dax * uy - day * ux);
      var perpB = Math.abs(dbx * uy - dby * ux);
      if (perpA > tolP || perpB > tolP) { continue; }
      var sA = dax * ux + day * uy;
      var sB = dbx * ux + dby * uy;
      var lo = Math.max(0, Math.min(sA, sB));
      var hi = Math.min(Le, Math.max(sA, sB));
      if (hi - lo <= 1e-4) { continue; }
      raw.push({ beam: b, lo: lo, hi: hi, sA: sA, sB: sB });
    }
    raw.sort(function (a, b) { return a.lo - b.lo; });
    var matches = [], gaps = [], cursor = 0;
    for (var j = 0; j < raw.length; j++) {
      var r = raw[j];
      if (r.lo > cursor + 1e-4) { gaps.push({ lo: cursor, hi: r.lo }); }
      var effLo = Math.max(r.lo, cursor);
      if (r.hi > effLo + 1e-4) {
        matches.push({ beam: r.beam, lo: effLo, hi: r.hi, sA: r.sA, sB: r.sB });
        cursor = r.hi;
      }
    }
    if (cursor < Le - 1e-4) { gaps.push({ lo: cursor, hi: Le }); }
    return { Le: Le, matches: matches, gaps: gaps };
  }

  function clipSegsToSub(segs, lo, hi, sA, sB, Lb) {
    var out = [];
    var spanS = sB - sA;
    if (Math.abs(spanS) <= 1e-9 || hi <= lo + 1e-6) { return out; }
    var rev = spanS < 0;
    function mapS(s) {
      var t = (s - sA) / spanS;
      return Math.max(0, Math.min(Lb, t * Lb));
    }
    for (var i = 0; i < segs.length; i++) {
      var sg = segs[i];
      var a = Math.max(lo, sg.c), b = Math.min(hi, sg.d);
      if (b - a <= 1e-6) { continue; }
      var dSeg = sg.d - sg.c;
      var qa = dSeg > 1e-9 ? (sg.q1 + (sg.q2 - sg.q1) * ((a - sg.c) / dSeg)) : sg.q1;
      var qb = dSeg > 1e-9 ? (sg.q1 + (sg.q2 - sg.q1) * ((b - sg.c) / dSeg)) : sg.q2;
      var ma = mapS(a), mb = mapS(b);
      if (rev) {
        if (ma - mb > 1e-6) { out.push({ c: mb, d: ma, q1: qb, q2: qa }); }
      } else {
        if (mb - ma > 1e-6) { out.push({ c: ma, d: mb, q1: qa, q2: qb }); }
      }
    }
    return out;
  }

  function integrateSegsInterval(segs, lo, hi) {
    var force = 0, moment = 0;
    if (hi <= lo + 1e-9) { return { force: 0, moment: 0 }; }
    for (var i = 0; i < segs.length; i++) {
      var sg = segs[i];
      var a = Math.max(lo, sg.c), b = Math.min(hi, sg.d);
      var len = b - a;
      if (len <= 1e-9) { continue; }
      var dSeg = sg.d - sg.c;
      var qa = dSeg > 1e-9 ? (sg.q1 + (sg.q2 - sg.q1) * ((a - sg.c) / dSeg)) : sg.q1;
      var qb = dSeg > 1e-9 ? (sg.q1 + (sg.q2 - sg.q1) * ((b - sg.c) / dSeg)) : sg.q2;
      var f = 0.5 * (qa + qb) * len;
      var sBar = Math.abs(qa + qb) > 1e-12 ? (a + len * (qa + 2 * qb) / (3 * (qa + qb))) : (0.5 * (a + b));
      force += f;
      moment += f * sBar;
    }
    return { force: force, moment: moment };
  }

  // 45° 塑性铰线法兜底实现（若已加载 FrameYJK 则直接复用，确保与 YJK 导荷完全一致）
  function fallbackSlabEdgeSegments(pts, qArea, loadMode) {
    if (global.FrameYJK && typeof global.FrameYJK.computeSlabEdgeSegments === "function") {
      return global.FrameYJK.computeSlabEdgeSegments(pts, qArea, loadMode);
    }
    var n = pts.length, area = polyArea2D(pts);
    if (area <= 1e-9 || Math.abs(qArea) <= 1e-12) { return { area: area, totalF: 0, edges: [] }; }
    var totalF = qArea * area;
    var edges = [];
    for (var i = 0; i < n; i++) {
      var p1 = pts[i], p2 = pts[(i + 1) % n];
      var dx = p2.x - p1.x, dy = p2.y - p1.y, L = Math.hypot(dx, dy);
      edges.push({ idx: i, L: L, dx: dx, dy: dy, segs: [], force: 0 });
    }
    if (loadMode === "oneWayX" || loadMode === "oneWayY") {
      var tgts = edges.filter(function (e) {
        if (e.L < 1e-6) { return false; }
        var isY = Math.abs(e.dy) >= Math.abs(e.dx);
        return loadMode === "oneWayX" ? isY : !isY;
      });
      if (!tgts.length) { tgts = edges.filter(function (e) { return e.L >= 1e-6; }); }
      var sL = tgts.reduce(function (s, e) { return s + e.L; }, 0);
      if (sL > 1e-9) {
        var qE = totalF / sL;
        tgts.forEach(function (e) { e.segs.push({ c: 0, d: e.L, q1: qE, q2: qE }); e.force = qE * e.L; });
      }
      return { area: area, totalF: totalF, edges: edges };
    }
    if (n === 4) {
      var L0 = edges[0].L, L1 = edges[1].L, L2 = edges[2].L, L3 = edges[3].L;
      var lx = 0.5 * (L0 + L2), ly = 0.5 * (L1 + L3);
      if (lx > 1e-6 && ly > 1e-6) {
        var sShort = Math.min(lx, ly), qPeak = qArea * 0.5 * sShort;
        var sumF = 0;
        edges.forEach(function (e) {
          var halfS = Math.min(0.5 * sShort, 0.5 * e.L);
          if (e.L <= sShort * 1.001) {
            e.segs.push({ c: 0, d: 0.5 * e.L, q1: 0, q2: qPeak });
            e.segs.push({ c: 0.5 * e.L, d: e.L, q1: qPeak, q2: 0 });
            e.force = 0.5 * qPeak * e.L;
          } else {
            e.segs.push({ c: 0, d: halfS, q1: 0, q2: qPeak });
            e.segs.push({ c: halfS, d: e.L - halfS, q1: qPeak, q2: qPeak });
            e.segs.push({ c: e.L - halfS, d: e.L, q1: qPeak, q2: 0 });
            e.force = qPeak * (e.L - halfS);
          }
          sumF += e.force;
        });
        if (Math.abs(sumF) > 1e-9) {
          var scl = totalF / sumF;
          edges.forEach(function (e) {
            e.force *= scl;
            e.segs.forEach(function (sg) { sg.q1 *= scl; sg.q2 *= scl; });
          });
        }
        return { area: area, totalF: totalF, edges: edges };
      }
    }
    var perim = edges.reduce(function (s, e) { return s + e.L; }, 0) || 1;
    var qAvg = totalF / perim;
    edges.forEach(function (e) {
      if (e.L > 1e-6) { e.segs.push({ c: 0, d: e.L, q1: qAvg, q2: qAvg }); e.force = qAvg * e.L; }
    });
    return { area: area, totalF: totalF, edges: edges };
  }

  /**
   * 检测自由模型导荷板（a.etype === "slab"）的周边支承边界与传力格局
   * 支持：闭合区（四边/三边全支承）、三边支承板、对边支承单向板、单边悬挑板、
   *       剪力墙顶边支承、两邻边/部分边支承、柱点支承无梁板、完全悬空无支承板
   */
  function inspectFreeSlabSupports(model) {
    var byId = {}, list = [], connectedNodeSet = {};
    if (!model || !Array.isArray(model.nodes)) {
      return { byId: byId, list: list, connectedNodeSet: connectedNodeSet };
    }
    var nmap = {};
    model.nodes.forEach(function (n) {
      nmap[n.id] = n;
      var bc = n.bc;
      var hasSup = !!(n.sup && n.sup !== "free") || !!(bc && (bc.ux || bc.uy || bc.uz));
      if (hasSup) { connectedNodeSet[n.id] = true; }
    });
    function nZ(n) { return isFinite(n.z) ? Number(n.z) : (isFinite(n.y) ? Number(n.y) : 0); }
    function nY(n) { return isFinite(n.z) ? Number(n.y || 0) : 0; }

    var edgeBeamMap = {};
    var horizBeams = [];
    (model.members || []).forEach(function (m) {
      if (!m || m.isWallEmbed) { return; }
      var A = nmap[m.a], B = nmap[m.b];
      if (!A || !B) { return; }
      connectedNodeSet[m.a] = true;
      connectedNodeSet[m.b] = true;
      var zA = nZ(A), zB = nZ(B);
      var yA = nY(A), yB = nY(B);
      var L = Math.hypot(B.x - A.x, yB - yA, zB - zA);
      if (L <= 1e-6) { return; }
      var entry = { mid: m.id, aId: m.a, bId: m.b, ax: A.x, ay: yA, az: zA, bx: B.x, by: yB, bz: zB, L: L };
      var ek = Math.min(m.a, m.b) + "|" + Math.max(m.a, m.b);
      if (!edgeBeamMap[ek]) { edgeBeamMap[ek] = entry; }
      if (Math.abs(zB - zA) <= 0.25 && Math.hypot(B.x - A.x, yB - yA) > 0.05) {
        horizBeams.push(entry);
      }
    });

    // 收集非导荷板面单元（剪力墙/FEM壳）连通节点及竖向剪力墙顶边
    var wallTopEdges = [];
    (model.areas || []).forEach(function (a) {
      if (!a || a.etype === "slab" || !a.nodes || a.nodes.length < 3) { return; }
      var pts = a.nodes.map(function (id) { return nmap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      var zMin = Infinity, zMax = -Infinity;
      pts.forEach(function (p) {
        connectedNodeSet[p.id] = true;
        var zp = nZ(p);
        if (zp < zMin) { zMin = zp; }
        if (zp > zMax) { zMax = zp; }
      });
      if (zMax - zMin > 0.25) {
        for (var i = 0; i < pts.length; i++) {
          var u = pts[i], v = pts[(i + 1) % pts.length];
          var zu = nZ(u), zv = nZ(v);
          if (zu >= zMax - 0.12 && zv >= zMax - 0.12) {
            var yu = nY(u), yv = nY(v);
            var Lw = Math.hypot(v.x - u.x, yv - yu);
            if (Lw > 0.05) {
              wallTopEdges.push({
                areaId: a.id, aId: u.id, bId: v.id,
                ax: u.x, ay: yu, az: zu, bx: v.x, by: yv, bz: zv, L: Lw
              });
            }
          }
        }
      }
    });

    var tol = 0.06;
    (model.areas || []).forEach(function (a) {
      if (!a || a.etype !== "slab" || !a.nodes || a.nodes.length < 3) { return; }
      var corners = a.nodes.map(function (id) { return nmap[id]; }).filter(Boolean);
      if (corners.length < 3) { return; }
      var zAvg = corners.reduce(function (s, p) { return s + nZ(p); }, 0) / corners.length;
      var pts2 = corners.map(function (p) { return { x: p.x, y: nY(p), nid: p.id }; });
      var area = polyArea2D(pts2);
      var cg = polyCentroid2D(pts2);
      var coplanarBeams = horizBeams.filter(function (b) { return Math.abs(0.5 * (b.az + b.bz) - zAvg) <= 0.22; });
      var coplanarWalls = wallTopEdges.filter(function (w) { return Math.abs(0.5 * (w.az + w.bz) - zAvg) <= 0.22; });

      var edges = [];
      var supportedEdgeIndices = [];
      var freeEdgeIndices = [];
      for (var i = 0; i < corners.length; i++) {
        var n1 = corners[i], n2 = corners[(i + 1) % corners.length];
        var p1 = pts2[i], p2 = pts2[(i + 1) % corners.length];
        var dx = p2.x - p1.x, dy = p2.y - p1.y, Le = Math.hypot(dx, dy);
        var ek = Math.min(n1.id, n2.id) + "|" + Math.max(n1.id, n2.id);
        var bmDirect = edgeBeamMap[ek] || null;
        var supType = "free", colSub = null, wallSub = null;
        if (bmDirect) {
          supType = "beam";
        } else {
          var bmSub = matchCollinearSubEdges(p1, p2, coplanarBeams, tol);
          if (bmSub.matches.length) {
            supType = "subBeams";
            colSub = bmSub;
          } else {
            var wSub = matchCollinearSubEdges(p1, p2, coplanarWalls, tol);
            if (wSub.matches.length) {
              supType = "wall";
              wallSub = wSub;
            }
          }
        }
        var isSup = supType !== "free";
        if (isSup) { supportedEdgeIndices.push(i); } else { freeEdgeIndices.push(i); }
        edges.push({
          idx: i, n1: n1, n2: n2, p1: p1, p2: p2, dx: dx, dy: dy, L: Le,
          supported: isSup, supportType: supType,
          beam: bmDirect, colSub: colSub, wallSub: wallSub
        });
      }

      var connectedCorners = [];
      corners.forEach(function (c, ci) {
        if (connectedNodeSet[c.id]) { connectedCorners.push({ idx: ci, node: c }); }
      });

      var nEdges = corners.length, nSup = supportedEdgeIndices.length;
      var pattern = "unsupported";
      if (nSup === nEdges) {
        pattern = "closed";
      } else if (nEdges === 4 && nSup === 3) {
        pattern = "threeSided";
      } else if (nEdges === 4 && nSup === 2 && ((supportedEdgeIndices[1] - supportedEdgeIndices[0]) === 2)) {
        pattern = "twoOpposite";
      } else if (nSup === 1) {
        pattern = "cantilever";
      } else if (nSup >= 2) {
        pattern = "partial";
      } else if (connectedCorners.length > 0) {
        pattern = "pointSupported";
      }

      var cantileverInfo = null;
      if (pattern === "cantilever") {
        var se = edges[supportedEdgeIndices[0]];
        var Lse = se.L > 1e-9 ? se.L : 1;
        var tx = se.dx / Lse, ty = se.dy / Lse;
        var sFoot = (cg.x - se.p1.x) * tx + (cg.y - se.p1.y) * ty;
        var footX = se.p1.x + sFoot * tx, footY = se.p1.y + sFoot * ty;
        var rx = cg.x - footX, ry = cg.y - footY;
        var arm = Math.hypot(rx, ry);
        var maxPerp = 0;
        pts2.forEach(function (pt) {
          var d = Math.abs((pt.x - se.p1.x) * (-ty) + (pt.y - se.p1.y) * tx);
          if (d > maxPerp) { maxPerp = d; }
        });
        var rootSide = Math.abs(rx) >= Math.abs(ry) ? (rx >= 0 ? "L" : "R") : (ry >= 0 ? "B" : "T");
        cantileverInfo = {
          edgeIdx: se.idx, rx: rx, ry: ry, arm: arm, span: maxPerp,
          rootSide: rootSide,
          axis: Math.abs(rx) >= Math.abs(ry) ? "X" : "Y"
        };
      }

      var info = {
        id: a.id, area: area, cg: cg, zAvg: zAvg,
        corners: corners, pts2: pts2, edges: edges,
        supportedEdgeIndices: supportedEdgeIndices,
        freeEdgeIndices: freeEdgeIndices,
        connectedCorners: connectedCorners,
        pattern: pattern,
        unsupported: pattern === "unsupported",
        cantilever: cantileverInfo
      };
      byId[a.id] = info;
      list.push(info);
    });

    return { byId: byId, list: list, connectedNodeSet: connectedNodeSet };
  }

  /**
   * 计算自由模型非封闭区导荷板的边分布荷载段（严格静力守恒、绝不向自由边/悬空节点导荷）
   */
  function computeNonClosedEdgeSegments(info, qEff, distMode) {
    var area = info.area;
    var totalF = qEff * area;
    var edges = info.edges.map(function (e) {
      return { idx: e.idx, L: e.L, dx: e.dx, dy: e.dy, segs: [], force: 0, supported: e.supported };
    });
    if (area <= 1e-9 || Math.abs(qEff) <= 1e-12) {
      return { area: area, totalF: 0, edges: edges };
    }

    var pat = info.pattern;
    if (pat === "closed") {
      return fallbackSlabEdgeSegments(info.pts2, qEff, distMode);
    }

    if (pat === "threeSided" && edges.length === 4) {
      // 若用户显式指定单向导荷且目标方向存在支承边，则按指定单向边分荷
      if (distMode === "oneWayX" || distMode === "oneWayY") {
        var dirSup = edges.filter(function (e) {
          if (!e.supported || e.L < 1e-6) { return false; }
          var isY = Math.abs(e.dy) >= Math.abs(e.dx);
          return distMode === "oneWayX" ? isY : !isY;
        });
        if (dirSup.length) {
          var sDirL = dirSup.reduce(function (s, e) { return s + e.L; }, 0);
          var qDir = totalF / sDirL;
          dirSup.forEach(function (e) {
            e.segs.push({ c: 0, d: e.L, q1: qDir, q2: qDir });
            e.force = qDir * e.L;
          });
          return { area: area, totalF: totalF, edges: edges };
        }
      }
      // 三边支承板 45° 塑性铰线法（自由边 fIdx 荷载恒为 0）
      var fIdx = info.freeEdgeIndices[0];
      var s2Idx = (fIdx + 1) % 4; // 起点在自由边角，终点在对边角
      var oppIdx = (fIdx + 2) % 4; // 自由边对面的支承边，长 b
      var s1Idx = (fIdx + 3) % 4; // 起点在对边角，终点在自由边角
      var eOpp = edges[oppIdx], eS1 = edges[s1Idx], eS2 = edges[s2Idx];
      var b = eOpp.L;
      var aDepth = 0.5 * (eS1.L + eS2.L);
      if (b > 1e-6 && aDepth > 1e-6) {
        var sumF = 0;
        if (aDepth <= 0.5 * b) {
          var qP = qEff * aDepth;
          // 对边：梯形 [0, a] -> [a, b-a] -> [b-a, b]
          var cut = Math.min(aDepth, 0.5 * b);
          eOpp.segs.push({ c: 0, d: cut, q1: 0, q2: qP });
          if (b - 2 * cut > 1e-6) { eOpp.segs.push({ c: cut, d: b - cut, q1: qP, q2: qP }); }
          eOpp.segs.push({ c: b - cut, d: b, q1: qP, q2: 0 });
          eOpp.force = qP * (b - cut);
          // 侧边 s1（从对边角 0 到自由边角 L1）：三角形 0 -> qP
          eS1.segs.push({ c: 0, d: eS1.L, q1: 0, q2: qP });
          eS1.force = 0.5 * qP * eS1.L;
          // 侧边 s2（从自由边角 0 到对边角 L2）：三角形 qP -> 0
          eS2.segs.push({ c: 0, d: eS2.L, q1: qP, q2: 0 });
          eS2.force = 0.5 * qP * eS2.L;
          sumF = eOpp.force + eS1.force + eS2.force;
        } else {
          var hHalf = 0.5 * b;
          var qH = qEff * hHalf;
          // 对边：三角形 [0, b/2] -> [b/2, b]
          eOpp.segs.push({ c: 0, d: hHalf, q1: 0, q2: qH });
          eOpp.segs.push({ c: hHalf, d: b, q1: qH, q2: 0 });
          eOpp.force = 0.5 * qH * b;
          // 侧边 s1（从对边角 0 到自由边角 L1）：[0, h1] 线性上升，[h1, L1] 均布
          var h1 = Math.min(hHalf, eS1.L);
          if (h1 > 1e-6) { eS1.segs.push({ c: 0, d: h1, q1: 0, q2: qH }); }
          if (eS1.L - h1 > 1e-6) { eS1.segs.push({ c: h1, d: eS1.L, q1: qH, q2: qH }); }
          eS1.force = qH * (eS1.L - 0.5 * h1);
          // 侧边 s2（从自由边角 0 到对边角 L2）：[0, L2-h2] 均布，[L2-h2, L2] 线性下降
          var h2 = Math.min(hHalf, eS2.L);
          if (eS2.L - h2 > 1e-6) { eS2.segs.push({ c: 0, d: eS2.L - h2, q1: qH, q2: qH }); }
          if (h2 > 1e-6) { eS2.segs.push({ c: eS2.L - h2, d: eS2.L, q1: qH, q2: 0 }); }
          eS2.force = qH * (eS2.L - 0.5 * h2);
          sumF = eOpp.force + eS1.force + eS2.force;
        }
        if (Math.abs(sumF) > 1e-9) {
          var scl = totalF / sumF;
          [eOpp, eS1, eS2].forEach(function (e) {
            e.force *= scl;
            e.segs.forEach(function (sg) { sg.q1 *= scl; sg.q2 *= scl; });
          });
        }
        return { area: area, totalF: totalF, edges: edges };
      }
    }

    if (pat === "twoOpposite" || pat === "cantilever" || pat === "partial") {
      var supEdges = edges.filter(function (e) { return e.supported && e.L > 1e-6; });
      var sumSupL = supEdges.reduce(function (s, e) { return s + e.L; }, 0);
      if (sumSupL > 1e-9) {
        var qSup = totalF / sumSupL;
        supEdges.forEach(function (e) {
          e.segs.push({ c: 0, d: e.L, q1: qSup, q2: qSup });
          e.force = qSup * e.L;
        });
      }
      return { area: area, totalF: totalF, edges: edges };
    }

    return { area: area, totalF: totalF, edges: edges };
  }

  /**
   * 自由模型导荷板（a.etype === "slab"）实时导荷与板自重分配
   * 支持闭合区 45° 导荷以及非封闭区（三边支承、对边支承、单边悬挑+倾覆弯矩、剪力墙顶边、点支承）
   * 严格满足 ∑Fz 静力守恒且绝不向无刚度悬空节点丢荷载
   */
  function distributeFreeSlabsToBucket(bucket, cid, model, areaMat, areaSec, opts) {
    if (!model || !Array.isArray(model.areas) || !model.areas.length || !model.nodes) { return bucket; }
    var freeSlabs = model.areas.filter(function (a) { return a && a.etype === "slab" && a.nodes && a.nodes.length >= 3; });
    if (!freeSlabs.length) { return bucket; }
    opts = opts || {};
    var out = cloneBucket(bucket);
    var supReport = inspectFreeSlabSupports(model);
    var connectedNodeSet = supReport.connectedNodeSet;
    function round6(v) { return Math.round((+v || 0) * 1e6) / 1e6; }

    function emitTrap(mid, L, segs, reversed, slabTag) {
      if (!out.memLoads[mid]) { out.memLoads[mid] = []; }
      segs.forEach(function (sg) {
        var c = reversed ? (L - sg.d) : sg.c;
        var d = reversed ? (L - sg.c) : sg.d;
        var q1 = reversed ? sg.q2 : sg.q1;
        var q2 = reversed ? sg.q1 : sg.q2;
        if (d - c <= 1e-6) { return; }
        if (Math.abs(q1) <= 1e-9 && Math.abs(q2) <= 1e-9) { return; }
        out.memLoads[mid].push({
          type: "trap",
          c: round6(Math.max(0, c)),
          d: round6(Math.min(L, d)),
          q1: round6(q1),
          q2: round6(q2),
          _fromSlab: slabTag
        });
      });
    }
    function addNFz(nid, fz) {
      if (Math.abs(fz) <= 1e-9) { return; }
      var nl = out.nodeLoads[nid] || (out.nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
      nl.fz = round6((nl.fz || 0) + fz);
    }
    function addNMom(nid, mx, my) {
      if (Math.abs(mx) <= 1e-9 && Math.abs(my) <= 1e-9) { return; }
      var nl = out.nodeLoads[nid] || (out.nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
      nl.mx = round6((nl.mx || 0) + mx);
      nl.my = round6((nl.my || 0) + my);
    }
    function routeGapForceToConnected(gInt, Le, n1, n2, matchedList) {
      if (Math.abs(gInt.force) <= 1e-12) { return; }
      var c1 = !!connectedNodeSet[n1.id], c2 = !!connectedNodeSet[n2.id];
      var sBar = (Le > 1e-9) ? (gInt.moment / gInt.force) : (0.5 * Le);
      var r2 = Math.max(0, Math.min(1, Le > 1e-9 ? (sBar / Le) : 0.5));
      if (c1 && c2) {
        addNFz(n1.id, (1 - r2) * gInt.force);
        addNFz(n2.id, r2 * gInt.force);
        return;
      }
      if (c1) { addNFz(n1.id, gInt.force); return; }
      if (c2) { addNFz(n2.id, gInt.force); return; }
      // 若两端均悬空，落到最近的有刚度子梁/墙端点，绝不丢荷载
      var bestNid = null, bestDist = Infinity;
      (matchedList || []).forEach(function (mt) {
        var b = mt.beam;
        if (connectedNodeSet[b.aId]) {
          var da = Math.abs(mt.sA - sBar);
          if (da < bestDist) { bestDist = da; bestNid = b.aId; }
        }
        if (connectedNodeSet[b.bId]) {
          var db = Math.abs(mt.sB - sBar);
          if (db < bestDist) { bestDist = db; bestNid = b.bId; }
        }
      });
      if (bestNid != null) { addNFz(bestNid, gInt.force); }
    }

    freeSlabs.forEach(function (a) {
      var info = supReport.byId[a.id];
      if (!info) { return; }
      var al = (out.areaLoads && out.areaLoads[a.id]) || null;
      var qUser = (al && isFinite(al.qz)) ? Number(al.qz) : 0;
      var sec = (areaSec && areaSec[a.id]) || { t: a.t || 0.12 };
      var mat = (areaMat && areaMat[a.id]) || { label: "C30" };
      var t = Math.max(0.02, Number(sec.t) || 0.12);
      var gamma = materialUnitWeight(mat);
      var addSw = (cid === "D" && opts.autoSlabSelfWeight !== false && !(al && al._includesSlabSW));
      var sw = addSw ? (-gamma * t) : 0;
      var qEff = round6(qUser + sw);
      // 导荷板不参与壳元载荷装配，避免任何重复加载
      if (out.areaLoads && out.areaLoads[a.id]) { delete out.areaLoads[a.id]; }
      if (Math.abs(qEff) <= 1e-12) { return; }

      var totalF = qEff * info.area;
      var slabTag = "S" + a.id;

      // 情形 1：完全无梁/墙支承，但有角点柱/支座（无梁点支承板）
      if (info.pattern === "pointSupported") {
        var fPerCorner = totalF / info.connectedCorners.length;
        info.connectedCorners.forEach(function (cc) { addNFz(cc.node.id, fPerCorner); });
        return;
      }
      // 情形 2：完全悬空无任何支承（由 model_check 报错提示，不向零刚度节点丢载）
      if (info.pattern === "unsupported") { return; }

      // 情形 3：闭合区 / 三边支承 / 对边支承 / 单边悬挑 / 部分边支承
      var distMode = a.loadMode || "twoWay";
      var dist = computeNonClosedEdgeSegments(info, qEff, distMode);

      dist.edges.forEach(function (e) {
        if (!e.segs.length) { return; }
        var eInfo = info.edges[e.idx];
        if (!eInfo || !eInfo.supported) { return; }
        var n1 = eInfo.n1, n2 = eInfo.n2;

        if (eInfo.supportType === "beam" && eInfo.beam) {
          var rev = (eInfo.beam.aId === n2.id && eInfo.beam.bId === n1.id);
          emitTrap(eInfo.beam.mid, eInfo.beam.L, e.segs, rev, slabTag);
        } else if (eInfo.supportType === "subBeams" && eInfo.colSub) {
          eInfo.colSub.matches.forEach(function (mt) {
            var clipped = clipSegsToSub(e.segs, mt.lo, mt.hi, mt.sA, mt.sB, mt.beam.L);
            if (clipped.length) { emitTrap(mt.beam.mid, mt.beam.L, clipped, false, slabTag); }
          });
          eInfo.colSub.gaps.forEach(function (gp) {
            var gInt = integrateSegsInterval(e.segs, gp.lo, gp.hi);
            routeGapForceToConnected(gInt, eInfo.colSub.Le, n1, n2, eInfo.colSub.matches);
          });
        } else if (eInfo.supportType === "wall" && eInfo.wallSub) {
          // 剪力墙顶边支承：将段荷载按静力合力与形心精确分配至墙顶两端节点
          eInfo.wallSub.matches.forEach(function (mt) {
            var wInt = integrateSegsInterval(e.segs, mt.lo, mt.hi);
            if (Math.abs(wInt.force) <= 1e-12) { return; }
            var sBar = wInt.moment / wInt.force;
            var spanS = mt.sB - mt.sA;
            var rB = Math.abs(spanS) > 1e-9 ? Math.max(0, Math.min(1, (sBar - mt.sA) / spanS)) : 0.5;
            addNFz(mt.beam.aId, (1 - rB) * wInt.force);
            addNFz(mt.beam.bId, rB * wInt.force);
          });
          eInfo.wallSub.gaps.forEach(function (gp) {
            var gInt = integrateSegsInterval(e.segs, gp.lo, gp.hi);
            routeGapForceToConnected(gInt, eInfo.wallSub.Le, n1, n2, eInfo.wallSub.matches);
          });
        }
      });

      // 单边悬挑板：附加精确的悬挑倾覆弯矩 M = r × F 至支承边端点，保证柱/基础倾覆平衡
      if (info.pattern === "cantilever" && info.cantilever && info.cantilever.arm > 1e-4) {
        var cant = info.cantilever;
        var Mx = cant.ry * totalF;
        var My = -cant.rx * totalF;
        var seInfo = info.edges[cant.edgeIdx];
        var momTargets = [];
        if (seInfo.supportType === "beam" && seInfo.beam) {
          momTargets.push({ nid: seInfo.beam.aId, w: 0.5 });
          momTargets.push({ nid: seInfo.beam.bId, w: 0.5 });
        } else {
          var subObj = seInfo.supportType === "subBeams" ? seInfo.colSub : seInfo.wallSub;
          var mList = (subObj && subObj.matches) || [];
          var sumW = mList.reduce(function (s, mt) { return s + Math.max(0, mt.hi - mt.lo); }, 0);
          if (sumW > 1e-9) {
            mList.forEach(function (mt) {
              var frac = (mt.hi - mt.lo) / sumW;
              momTargets.push({ nid: mt.beam.aId, w: 0.5 * frac });
              momTargets.push({ nid: mt.beam.bId, w: 0.5 * frac });
            });
          } else {
            if (connectedNodeSet[seInfo.n1.id]) { momTargets.push({ nid: seInfo.n1.id, w: 1 }); }
            if (connectedNodeSet[seInfo.n2.id]) { momTargets.push({ nid: seInfo.n2.id, w: 1 }); }
          }
        }
        var validTargets = momTargets.filter(function (t) { return connectedNodeSet[t.nid]; });
        var wTot = validTargets.reduce(function (s, t) { return s + t.w; }, 0);
        if (wTot > 1e-9) {
          validTargets.forEach(function (t) {
            var frac = t.w / wTot;
            addNMom(t.nid, Mx * frac, My * frac);
          });
        }
      }
    });
    return out;
  }

  // 将构件自重（杆件 + 非导荷板的墙/壳面单元）叠加到 D 工况副本中（不修改用户原始输入）
  function applySelfWeightToBucket(bucket, model, memMat, memSec, areaMat, areaSec, opts) {
    var out = cloneBucket(bucket);
    if (!model || !model.nodes) { return out; }
    var nmap = {};
    model.nodes.forEach(function (n) { nmap[n.id] = n; });
    (model.members || []).forEach(function (m) {
      var A = nmap[m.a], B = nmap[m.b];
      if (!A || !B) { return; }
      var az = isFinite(A.z) ? A.z : (A.y || 0);
      var bz = isFinite(B.z) ? B.z : (B.y || 0);
      var ay = isFinite(A.z) ? (A.y || 0) : 0;
      var by = isFinite(B.z) ? (B.y || 0) : 0;
      var dx = B.x - A.x, dy = by - ay, dz = bz - az;
      var L = Math.hypot(dx, dy, dz);
      if (L < 1e-9) { return; }
      var area = sectionArea((memSec || {})[m.id]);
      var gamma = materialUnitWeight((memMat || {})[m.id]);
      var gLine = gamma * area; // kN/m，竖直向下
      if (gLine <= 1e-9) { return; }
      var horiz = Math.hypot(dx, dy);
      var cosT = horiz / L; // 水平投影比
      var sinT = Math.abs(dz) / L;
      // 垂直杆轴分量加为杆件均布荷载（水平梁 cosT=1, q=-gLine）
      if (cosT > 1e-3) {
        var qTrans = -gLine * cosT;
        if (!out.memLoads[m.id]) { out.memLoads[m.id] = []; }
        out.memLoads[m.id].push({ type: "udl", q: qTrans, _selfWeight: true });
      }
      // 沿杆轴方向的自重分量等效分配到两端节点（竖柱 sinT=1, 各分 -gLine*L/2）
      if (sinT > 1e-3) {
        var fzHalf = -0.5 * gLine * L * sinT * sinT;
        var fxHalf = (dz !== 0 ? -0.5 * gLine * L * (dx * dz) / (L * L) : 0);
        var fyHalf = (dz !== 0 ? -0.5 * gLine * L * (dy * dz) / (L * L) : 0);
        // 对纯竖柱，fxHalf=fyHalf=0，fzHalf=-0.5*gLine*L
        [m.a, m.b].forEach(function (nid) {
          var nl = out.nodeLoads[nid] || (out.nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          nl.fz = (nl.fz || 0) + fzHalf;
          if (Math.abs(fxHalf) > 1e-9) { nl.fx = (nl.fx || 0) + fxHalf; }
          if (Math.abs(fyHalf) > 1e-9) { nl.fy = (nl.fy || 0) + fyHalf; }
        });
      }
    });

    // 面单元（剪力墙、平面单元、有限元壳板）自重叠加；跳过已包含板自重(_includesSlabSW)与导荷板(由 distributeFreeSlabsToBucket 分配)
    if (areaSec || areaMat) {
      var allowHorizSlabSw = !(opts && opts.autoSlabSelfWeight === false);
      (model.areas || []).forEach(function (a) {
        if (!a || a.etype === "slab" || !a.nodes || a.nodes.length < 3) { return; }
        var al = out.areaLoads && out.areaLoads[a.id];
        if (al && al._includesSlabSW) { return; }
        var pts = [];
        var zMin = Infinity, zMax = -Infinity;
        for (var i = 0; i < a.nodes.length; i++) {
          var nd = nmap[a.nodes[i]];
          if (!nd) { continue; }
          var z = isFinite(nd.z) ? Number(nd.z) : (isFinite(nd.y) ? Number(nd.y) : 0);
          var y = isFinite(nd.z) ? Number(nd.y || 0) : 0;
          pts.push([Number(nd.x || 0), y, z]);
          if (z < zMin) { zMin = z; }
          if (z > zMax) { zMax = z; }
        }
        if (pts.length < 3) { return; }
        var ar = polygonArea3D(pts);
        if (ar <= 1e-9) { return; }
        var sec = (areaSec || {})[a.id] || { t: (zMax - zMin) <= 0.05 ? 0.12 : 0.2 };
        var mat = (areaMat || {})[a.id] || { label: "C30" };
        var t = Math.max(0.01, Number(sec.t) || 0.2);
        var gamma = materialUnitWeight(mat);
        var dz = zMax - zMin;
        if (dz <= 0.05) {
          // 水平有限元壳板：受 autoSlabSelfWeight 控制，直接叠加表面荷载 qz = -γ·t
          if (!allowHorizSlabSw) { return; }
          var dst = out.areaLoads[a.id] ? Object.assign({}, out.areaLoads[a.id]) : { qx: 0, qy: 0, qz: 0, isSurface: true };
          dst.qz = (dst.qz || 0) - gamma * t;
          dst.isSurface = true;
          dst._includesSlabSW = true;
          out.areaLoads[a.id] = dst;
        } else {
          // 竖向剪力墙 / 平面单元：总自重 -γ·t·A 等效分配至角点竖向荷载（2D/3D 统一守恒且不冲突面载单位）
          var wTot = gamma * t * ar;
          var perN = -wTot / a.nodes.length;
          a.nodes.forEach(function (nid) {
            var nl = out.nodeLoads[nid] || (out.nodeLoads[nid] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
            nl.fz = (nl.fz || 0) + perN;
          });
        }
      });
    }
    return out;
  }

  /* ---------------- YJK 风格规范荷载组合生成器 ---------------- */

  function formatComboFormula(factors) {
    var parts = [];
    ALL_COMBO_KEYS.forEach(function (id) {
      var k = factors[id];
      if (!k || Math.abs(k) < 1e-9) { return; }
      var sign = k < 0 ? "-" : (parts.length ? "+" : "");
      var ak = Math.abs(k);
      var ks = (Math.abs(ak - Math.round(ak * 100) / 100) < 1e-6) ? Number(ak.toFixed(2)).toString() : ak.toFixed(2);
      parts.push(sign + ks + id);
    });
    return parts.length ? parts.join(" ") : "0";
  }

  /**
   * 按中国规范自动生成荷载组合：
   *   loadCode: "GB55001" (默认，恒1.3/活1.5/风1.5/地震1.4) | "GB50009-2012" (恒1.2/活1.4/风1.4/地震1.3)
   * 返回数组：[{ id, name, category: "ULS"|"SLS-k"|"SLS-q", enabled, seismic, factors:{D,L,...}, formula }]
   */
  function generateCombos(activeIds, loadCode, opts) {
    opts = opts || {};
    var ids = (activeIds && activeIds.length) ? activeIds.slice() : ["D"];
    var has = {};
    ids.forEach(function (k) { has[k] = true; });
    var is2012 = (loadCode === "GB50009-2012");
    var gD = is2012 ? 1.2 : 1.3;
    var gD_fav = 1.0;
    var gL = is2012 ? 1.4 : 1.5;
    var gW = is2012 ? 1.4 : 1.5;
    var gE = is2012 ? 1.3 : 1.4;
    var gGE = is2012 ? 1.2 : 1.3;
    var psiCL = 0.7, psiQL = 0.5, psiCW = 0.6, psiCS = 0.7, psiQS = 0.2;
    // GB 50009 表 6.4.1：A1~A7 软钩取 0.70；硬钩或 A8 级软钩取 0.95
    var psiCC = (opts.cranePsiC != null && isFinite(opts.cranePsiC))
      ? Number(opts.cranePsiC)
      : ((opts.craneIsHardHook || opts.craneDuty === "A8") ? 0.95 : 0.70);
    var craneSeisVert = (opts.craneSeismicFactor != null && isFinite(opts.craneSeismicFactor))
      ? Number(opts.craneSeismicFactor)
      : (opts.craneIsHardHook ? 0.30 : 0.0);
    var snowIds = SNOW_CASE_IDS.filter(function (s) { return !!has[s]; });
    var dirWindIds = DIR_WIND_IDS.filter(function (w) { return !!has[w]; });
    var craneVIds = CRANE_VERT_IDS.filter(function (c) { return !!has[c]; });
    var craneTIds = CRANE_LAT_IDS.filter(function (c) { return !!has[c]; });

    var list = [], idxU = 1, idxK = 1, idxQ = 1;
    function pushCombo(cat, factors, seismic, note) {
      var clean = {};
      ALL_COMBO_KEYS.forEach(function (k) {
        if (factors[k] && Math.abs(factors[k]) > 1e-9) {
          clean[k] = Math.round(factors[k] * 1000) / 1000;
        }
      });
      if (!Object.keys(clean).length) { return; }
      var formula = formatComboFormula(clean);
      // 去重（避免相同系数组合重复出现）
      if (list.some(function (c) { return c.category === cat && c.formula === formula; })) { return; }
      var id, name;
      if (cat === "ULS") { id = "U" + (idxU++); name = "基本" + (idxU - 1) + ": " + formula; }
      else if (cat === "SLS-k") { id = "K" + (idxK++); name = "标准" + (idxK - 1) + ": " + formula; }
      else { id = "Q" + (idxQ++); name = "准永久" + (idxQ - 1) + ": " + formula; }
      list.push({
        id: id, name: name, category: cat, enabled: true,
        seismic: !!seismic, note: note || "", factors: clean, formula: formula
      });
    }

    // ---- 1. 基本组合 (ULS) ----
    if (has.D && !has.L) {
      pushCombo("ULS", { D: gD }, false, "永久荷载控制");
    }
    if (has.D && has.L) {
      pushCombo("ULS", { D: gD, L: gL }, false, "恒+活主导");
      pushCombo("ULS", { D: gD }, false, "恒载单控（活载有利时）");
      if (has.L_A) { pushCombo("ULS", { D: gD, L_A: gL }, false, "活载棋盘不利布置 A"); }
      if (has.L_B) { pushCombo("ULS", { D: gD, L_B: gL }, false, "活载棋盘不利布置 B"); }
    } else if (!has.D && has.L) {
      pushCombo("ULS", { L: gL }, false, "活载主导");
      if (has.L_A) { pushCombo("ULS", { L_A: gL }, false, "活载棋盘不利布置 A"); }
      if (has.L_B) { pushCombo("ULS", { L_B: gL }, false, "活载棋盘不利布置 B"); }
    }

    // 雪荷载基本组合（S1..S4）：与屋面活载 L 及彼此互斥（GB 50009 / GB 51022）
    snowIds.forEach(function (sid) {
      var fs = {}; if (has.D) { fs.D = gD; } fs[sid] = gL;
      pushCombo("ULS", fs, false, "恒+雪(" + sid + ")");
    });

    // 门式刚架定向风荷载基本组合（WxL / WxR）：已含迎/背风方向与屋面法向吸力，不反号
    dirWindIds.forEach(function (w) {
      var wLbl = w === "WxL" ? "左风(+X)" : "右风(-X)";
      var f1 = {}; if (has.D) { f1.D = gD; } f1[w] = gW;
      pushCombo("ULS", f1, false, "恒+" + wLbl);
      if (has.D) {
        var fFav = { D: gD_fav }; fFav[w] = gW;
        pushCombo("ULS", fFav, false, "恒(有利)+" + wLbl + "（防上拔/抗风）");
      }
      if (has.L) {
        var fLw = {}; if (has.D) { fLw.D = gD; } fLw.L = gL; fLw[w] = gW * psiCW;
        pushCombo("ULS", fLw, false, "恒+活主导+" + wLbl);
        var fWl = {}; if (has.D) { fWl.D = gD; } fWl.L = gL * psiCL; fWl[w] = gW;
        pushCombo("ULS", fWl, false, "恒+" + wLbl + "主导+活");
      }
      snowIds.forEach(function (sid) {
        var fSw = {}; if (has.D) { fSw.D = gD; } fSw[sid] = gL; fSw[w] = gW * psiCW;
        pushCombo("ULS", fSw, false, "恒+雪(" + sid + ")主导+" + wLbl);
        var fWs = {}; if (has.D) { fWs.D = gD; } fWs[sid] = gL * psiCS; fWs[w] = gW;
        pushCombo("ULS", fWs, false, "恒+" + wLbl + "主导+雪(" + sid + ")");
      });
    });

    // 风荷载基本组合（Wx / Wy）
    ["Wx", "Wy"].forEach(function (w) {
      if (!has[w]) { return; }
      [1, -1].forEach(function (sgn) {
        var f1 = {}; if (has.D) { f1.D = gD; } f1[w] = sgn * gW;
        pushCombo("ULS", f1, false, "恒+风(" + (sgn > 0 ? "+" : "-") + ")");
        if (has.D) {
          var fFav = { D: gD_fav }; fFav[w] = sgn * gW;
          pushCombo("ULS", fFav, false, "恒(有利)+风(" + (sgn > 0 ? "+" : "-") + ")");
        }
        if (has.L) {
          var fLw = {}; if (has.D) { fLw.D = gD; } fLw.L = gL; fLw[w] = sgn * gW * psiCW;
          pushCombo("ULS", fLw, false, "恒+活主导+风");
          var fWl = {}; if (has.D) { fWl.D = gD; } fWl.L = gL * psiCL; fWl[w] = sgn * gW;
          pushCombo("ULS", fWl, false, "恒+风主导+活");
        }
        snowIds.forEach(function (sid) {
          var fSw = {}; if (has.D) { fSw.D = gD; } fSw[sid] = gL; fSw[w] = sgn * gW * psiCW;
          pushCombo("ULS", fSw, false, "恒+雪(" + sid + ")主导+风");
          var fWs = {}; if (has.D) { fWs.D = gD; } fWs[sid] = gL * psiCS; fWs[w] = sgn * gW;
          pushCombo("ULS", fWs, false, "恒+风主导+雪(" + sid + ")");
        });
      });
    });

    // 吊车荷载基本组合（完全对标 PKPM STS / GB 50009-2012 §6.2 & §6.4 / GB 55001-2021）：
    //   1) 预组合规则：CDL/CDR 严格互斥，CTL/CTR 严格互斥；对每个竖向工况同时考虑「无刹车 / 左刹 / 右刹」三种状态，避免反向刹车抵消导致漏包络！
    //   2) 恒载有利：生成 1.0D + γQ·CD(+CT) 与 1.0D + γW·W + ψc·γQ·CD(+CT)（柱脚锚栓受拉/偏心减压控制）。
    //   3) 多可变荷载全排列：吊车主导、活/雪主导、风主导（均满足 L 与 S1~S4 互斥、定向风 WxL/WxR 不反号）。
    //   4) 组合值系数 ψc：A1~A7 软钩取 0.70，硬钩及 A8 取 0.95；准永久组合不计吊车荷载（GB 50009 §6.4.2）。
    if (craneVIds.length) {
      var ctList = [null].concat(craneTIds);
      craneVIds.forEach(function (cv) {
        var cvLbl = cv === "CDL" ? "吊车左满" : "吊车右满";
        ctList.forEach(function (ct) {
          var ctLbl = ct === "CTL" ? "+左刹" : (ct === "CTR" ? "+右刹" : "(无刹)");
          // 1) 恒 + 吊车主导（含不利 gD 与有利 1.0D）
          var fc1 = {}; if (has.D) { fc1.D = gD; } fc1[cv] = gL; if (ct) { fc1[ct] = gL; }
          pushCombo("ULS", fc1, false, "恒+" + cvLbl + ctLbl + "主导");
          if (has.D) {
            var fcFav = { D: gD_fav }; fcFav[cv] = gL; if (ct) { fcFav[ct] = gL; }
            pushCombo("ULS", fcFav, false, "恒(有利)+" + cvLbl + ctLbl + "主导");
          }
          // 2) 吊车 + 屋面活载 L（与雪互斥）
          if (has.L) {
            var fcL = {}; if (has.D) { fcL.D = gD; } fcL[cv] = gL; if (ct) { fcL[ct] = gL; } fcL.L = gL * psiCL;
            pushCombo("ULS", fcL, false, "恒+" + cvLbl + ctLbl + "主导+活");
            var fLc = {}; if (has.D) { fLc.D = gD; } fLc.L = gL; fLc[cv] = gL * psiCC; if (ct) { fLc[ct] = gL * psiCC; }
            pushCombo("ULS", fLc, false, "恒+活主导+" + cvLbl + ctLbl);
          }
          // 3) 吊车 + 各雪工况 Si（与 L 及其他雪互斥）
          snowIds.forEach(function (sid) {
            var fcS = {}; if (has.D) { fcS.D = gD; } fcS[cv] = gL; if (ct) { fcS[ct] = gL; } fcS[sid] = gL * psiCS;
            pushCombo("ULS", fcS, false, "恒+" + cvLbl + ctLbl + "主导+" + sid);
            var fSc = {}; if (has.D) { fSc.D = gD; } fSc[sid] = gL; fSc[cv] = gL * psiCC; if (ct) { fSc[ct] = gL * psiCC; }
            pushCombo("ULS", fSc, false, "恒+" + sid + "主导+" + cvLbl + ctLbl);
          });
          // 4) 吊车 + 定向风 WxL/WxR（不反号）及 3 可变组合（+活 / +雪）
          dirWindIds.forEach(function (w) {
            var wLbl = w === "WxL" ? "左风" : "右风";
            var fcW = {}; if (has.D) { fcW.D = gD; } fcW[cv] = gL; if (ct) { fcW[ct] = gL; } fcW[w] = gW * psiCW;
            pushCombo("ULS", fcW, false, "恒+" + cvLbl + ctLbl + "主导+" + wLbl);
            var fWc = {}; if (has.D) { fWc.D = gD; } fWc[w] = gW; fWc[cv] = gL * psiCC; if (ct) { fWc[ct] = gL * psiCC; }
            pushCombo("ULS", fWc, false, "恒+" + wLbl + "主导+" + cvLbl + ctLbl);
            if (has.D) {
              var fWcFav = { D: gD_fav }; fWcFav[w] = gW; fWcFav[cv] = gL * psiCC; if (ct) { fWcFav[ct] = gL * psiCC; }
              pushCombo("ULS", fWcFav, false, "恒(有利)+" + wLbl + "主导+" + cvLbl + ctLbl + "（抗拔/抗倾覆）");
            }
            if (has.L) {
              var fcLW = {}; if (has.D) { fcLW.D = gD; } fcLW[cv] = gL; if (ct) { fcLW[ct] = gL; } fcLW.L = gL * psiCL; fcLW[w] = gW * psiCW;
              pushCombo("ULS", fcLW, false, "恒+" + cvLbl + ctLbl + "主导+活+" + wLbl);
              var fLcW = {}; if (has.D) { fLcW.D = gD; } fLcW.L = gL; fLcW[cv] = gL * psiCC; if (ct) { fLcW[ct] = gL * psiCC; } fLcW[w] = gW * psiCW;
              pushCombo("ULS", fLcW, false, "恒+活主导+" + cvLbl + ctLbl + "+" + wLbl);
              var fWLc = {}; if (has.D) { fWLc.D = gD; } fWLc[w] = gW; fWLc.L = gL * psiCL; fWLc[cv] = gL * psiCC; if (ct) { fWLc[ct] = gL * psiCC; }
              pushCombo("ULS", fWLc, false, "恒+" + wLbl + "主导+活+" + cvLbl + ctLbl);
            }
            snowIds.forEach(function (sid) {
              var fcSW = {}; if (has.D) { fcSW.D = gD; } fcSW[cv] = gL; if (ct) { fcSW[ct] = gL; } fcSW[sid] = gL * psiCS; fcSW[w] = gW * psiCW;
              pushCombo("ULS", fcSW, false, "恒+" + cvLbl + ctLbl + "主导+" + sid + "+" + wLbl);
              var fScW = {}; if (has.D) { fScW.D = gD; } fScW[sid] = gL; fScW[cv] = gL * psiCC; if (ct) { fScW[ct] = gL * psiCC; } fScW[w] = gW * psiCW;
              pushCombo("ULS", fScW, false, "恒+" + sid + "主导+" + cvLbl + ctLbl + "+" + wLbl);
              var fWSc = {}; if (has.D) { fWSc.D = gD; } fWSc[w] = gW; fWSc[sid] = gL * psiCS; fWSc[cv] = gL * psiCC; if (ct) { fWSc[ct] = gL * psiCC; }
              pushCombo("ULS", fWSc, false, "恒+" + wLbl + "主导+" + sid + "+" + cvLbl + ctLbl);
            });
          });
          // 5) 常规风 Wx（±双向）
          if (has.Wx) {
            [1, -1].forEach(function (sgn) {
              var fcWx = {}; if (has.D) { fcWx.D = gD; } fcWx[cv] = gL; if (ct) { fcWx[ct] = gL; } fcWx.Wx = sgn * gW * psiCW;
              pushCombo("ULS", fcWx, false, "恒+" + cvLbl + ctLbl + "主导+风");
              var fWxc = {}; if (has.D) { fWxc.D = gD; } fWxc.Wx = sgn * gW; fWxc[cv] = gL * psiCC; if (ct) { fWxc[ct] = gL * psiCC; }
              pushCombo("ULS", fWxc, false, "恒+风主导+" + cvLbl + ctLbl);
              if (has.D) {
                var fWxcFav = { D: gD_fav, Wx: sgn * gW }; fWxcFav[cv] = gL * psiCC; if (ct) { fWxcFav[ct] = gL * psiCC; }
                pushCombo("ULS", fWxcFav, false, "恒(有利)+风主导+" + cvLbl + ctLbl);
              }
            });
          }
        });
      });
    } else if (craneTIds.length) {
      craneTIds.forEach(function (ct) {
        var ft = {}; if (has.D) { ft.D = gD; } ft[ct] = gL;
        pushCombo("ULS", ft, false, "恒+吊车刹车(" + ct + ")");
      });
    }

    // 地震基本组合（Ex / Ey 及 ±5% 偶然偏心 Ex+/Ex-/Ey+/Ey-）：重力荷载代表值 GE = D + 0.5L
    // GB 50011-2010 §5.1.3：软钩吊车悬吊物重力组合系数取 0（硬钩取 0.3），且地震组合不考虑吊车横向刹车力 CTL/CTR
    ["Ex", "Ey", "Ex+", "Ex-", "Ey+", "Ey-"].forEach(function (eq) {
      if (!has[eq]) { return; }
      var isEcc = /[+-]$/.test(eq);
      [1, -1].forEach(function (sgn) {
        var fE = {};
        if (has.D) { fE.D = gGE; }
        if (has.L) { fE.L = gGE * 0.5; }
        fE[eq] = sgn * gE;
        pushCombo("ULS", fE, true, (isEcc ? "偶然偏心5%地震 " : "重力代表值+地震") + "(" + (sgn > 0 ? "+" : "-") + ")");
        if (craneSeisVert > 1e-6 && craneVIds.length) {
          craneVIds.forEach(function (cv) {
            var fEC = Object.assign({}, fE);
            fEC[cv] = gGE * craneSeisVert;
            pushCombo("ULS", fEC, true, "重力代表值+硬钩吊车(" + cv + ")+地震(" + (sgn > 0 ? "+" : "-") + ")");
          });
        }
        if (has.D && !isEcc) {
          var fEFav = { D: gD_fav };
          fEFav[eq] = sgn * gE;
          pushCombo("ULS", fEFav, true, "恒(有利)+地震(" + (sgn > 0 ? "+" : "-") + ")");
        }
      });
    });

    // ---- 2. 标准组合 (SLS-k) ----
    if (has.D && has.L) {
      pushCombo("SLS-k", { D: 1.0, L: 1.0 }, false, "标准组合（恒+活）");
      pushCombo("SLS-k", { D: 1.0 }, false, "标准组合（恒）");
    } else if (has.D) {
      pushCombo("SLS-k", { D: 1.0 }, false, "标准组合（恒）");
    } else if (has.L) {
      pushCombo("SLS-k", { L: 1.0 }, false, "标准组合（活）");
    }
    snowIds.forEach(function (sid) {
      var fsk = {}; if (has.D) { fsk.D = 1.0; } fsk[sid] = 1.0;
      pushCombo("SLS-k", fsk, false, "标准组合（恒+雪" + sid + "）");
    });
    dirWindIds.forEach(function (w) {
      var wLbl = w === "WxL" ? "左风" : "右风";
      var fkd = {}; if (has.D) { fkd.D = 1.0; } fkd[w] = 1.0;
      pushCombo("SLS-k", fkd, false, "标准组合（恒+" + wLbl + "）");
      if (has.L) {
        var fkl = {}; if (has.D) { fkl.D = 1.0; } fkl.L = 1.0; fkl[w] = psiCW;
        pushCombo("SLS-k", fkl, false, "标准组合（恒+活+" + wLbl + "）");
      }
      snowIds.forEach(function (sid) {
        var fks = {}; if (has.D) { fks.D = 1.0; } fks[sid] = 1.0; fks[w] = psiCW;
        pushCombo("SLS-k", fks, false, "标准组合（恒+雪" + sid + "+" + wLbl + "）");
      });
    });
    ["Wx", "Wy"].forEach(function (w) {
      if (!has[w]) { return; }
      [1, -1].forEach(function (sgn) {
        var fk = {}; if (has.D) { fk.D = 1.0; } if (has.L) { fk.L = 1.0; } fk[w] = sgn * psiCW;
        pushCombo("SLS-k", fk, false, "标准组合（含风）");
        var fk2 = {}; if (has.D) { fk2.D = 1.0; } fk2[w] = sgn * 1.0;
        pushCombo("SLS-k", fk2, false, "标准组合（恒+风）");
      });
    });
    if (craneVIds.length) {
      var ctListK = [null].concat(craneTIds);
      craneVIds.forEach(function (cv) {
        ctListK.forEach(function (ct) {
          var ctLblK = ct ? ("+" + ct) : "(无刹)";
          var fkC = {}; if (has.D) { fkC.D = 1.0; } fkC[cv] = 1.0; if (ct) { fkC[ct] = 1.0; }
          pushCombo("SLS-k", fkC, false, "标准组合（恒+" + cv + ctLblK + "）");
          if (has.L) {
            var fkCL = {}; if (has.D) { fkCL.D = 1.0; } fkCL[cv] = 1.0; if (ct) { fkCL[ct] = 1.0; } fkCL.L = psiCL;
            pushCombo("SLS-k", fkCL, false, "标准组合（恒+" + cv + ctLblK + "+活）");
            var fkLC = {}; if (has.D) { fkLC.D = 1.0; } fkLC.L = 1.0; fkLC[cv] = psiCC; if (ct) { fkLC[ct] = psiCC; }
            pushCombo("SLS-k", fkLC, false, "标准组合（恒+活+" + cv + ctLblK + "）");
          }
          dirWindIds.forEach(function (w) {
            var fkCW = {}; if (has.D) { fkCW.D = 1.0; } fkCW[cv] = 1.0; if (ct) { fkCW[ct] = 1.0; } fkCW[w] = psiCW;
            pushCombo("SLS-k", fkCW, false, "标准组合（恒+" + cv + ctLblK + "主导+" + w + "）");
            var fkWC = {}; if (has.D) { fkWC.D = 1.0; } fkWC[w] = 1.0; fkWC[cv] = psiCC; if (ct) { fkWC[ct] = psiCC; }
            pushCombo("SLS-k", fkWC, false, "标准组合（恒+" + w + "主导+" + cv + ctLblK + "）");
          });
          if (has.Wx) {
            [1, -1].forEach(function (sgn) {
              var fkCWx = {}; if (has.D) { fkCWx.D = 1.0; } fkCWx[cv] = 1.0; if (ct) { fkCWx[ct] = 1.0; } fkCWx.Wx = sgn * psiCW;
              pushCombo("SLS-k", fkCWx, false, "标准组合（恒+" + cv + ctLblK + "+风）");
              var fkWxC = {}; if (has.D) { fkWxC.D = 1.0; } fkWxC.Wx = sgn * 1.0; fkWxC[cv] = psiCC; if (ct) { fkWxC[ct] = psiCC; }
              pushCombo("SLS-k", fkWxC, false, "标准组合（恒+风主导+" + cv + ctLblK + "）");
            });
          }
        });
      });
    }

    // ---- 3. 准永久组合 (SLS-q) ----
    if (has.D && has.L) {
      pushCombo("SLS-q", { D: 1.0, L: psiQL }, false, "准永久组合（1.0D+0.5L）");
    } else if (has.D) {
      pushCombo("SLS-q", { D: 1.0 }, false, "准永久组合（1.0D）");
    } else if (has.L) {
      pushCombo("SLS-q", { L: psiQL }, false, "准永久组合（0.5L）");
    }
    snowIds.forEach(function (sid) {
      if (has.D) {
        var fsq = { D: 1.0 }; fsq[sid] = psiQS;
        pushCombo("SLS-q", fsq, false, "准永久组合（1.0D+0.2" + sid + "）");
      }
    });

    // 兜底：若模型全为风/震（无恒活），仍需提供标准/准永久基准
    if (!list.some(function (c) { return c.category === "SLS-k"; })) {
      var fallback = {}; fallback[ids[0]] = 1.0;
      pushCombo("SLS-k", fallback, false, "标准基准");
    }
    if (!list.some(function (c) { return c.category === "SLS-q"; })) {
      var fbQ = {}; fbQ[ids[0]] = 1.0;
      pushCombo("SLS-q", fbQ, false, "准永久基准");
    }
    return list;
  }

  /* ---------------- GB 50009-2012 自动风荷载生成 + 活载棋盘不利布置 ---------------- */

  /**
   * GB 50009-2012 表 8.2.1 风压高度变化系数 μz(z)
   * roughness: "A" | "B" | "C" | "D"
   */
  function windHeightFactor(z, roughness) {
    var cat = String(roughness || "B").toUpperCase();
    var tbl = {
      A: { c: 1.284, alpha: 0.24, zMin: 5,  zMax: 300 },
      B: { c: 1.000, alpha: 0.30, zMin: 10, zMax: 350 },
      C: { c: 0.544, alpha: 0.44, zMin: 15, zMax: 450 },
      D: { c: 0.262, alpha: 0.60, zMin: 30, zMax: 550 }
    }[cat] || { c: 1.000, alpha: 0.30, zMin: 10, zMax: 350 };
    var zz = Math.max(tbl.zMin, Math.min(tbl.zMax, Number(z) || 0));
    return tbl.c * Math.pow(zz / 10.0, tbl.alpha);
  }

  /**
   * 按 GB 50009-2012 §8.1.1 自动生成各楼层 X/Y 向风荷载 (wk = βz·μs·μz·w0)
   * cfg: { w0: 0.45, roughness: "B", muS: 1.3, betaZ: 1.0, dir: "both"|"x"|"y" }
   * 返回：{ Wx: bucket, Wy: bucket, stories: [{ storyNo, name, z, hTrib, muZ, wk, Fwx, Fwy }] }
   */
  function generateWindLoads(model, cfg) {
    cfg = cfg || {};
    var w0 = Math.max(0.05, Number(cfg.w0) || 0.45);
    var roughness = String(cfg.roughness || "B").toUpperCase();
    var muS = Number(cfg.muS) > 0 ? Number(cfg.muS) : 1.3;
    var betaZ = Number(cfg.betaZ) > 0 ? Number(cfg.betaZ) : 1.0;
    var dir = cfg.dir || "both";
    var outWx = emptyBucket(), outWy = emptyBucket(), storyLogs = [];
    if (!model || !model.nodes || !model.nodes.length) {
      return { Wx: outWx, Wy: outWy, stories: storyLogs };
    }

    var nodes = model.nodes;
    var hasZ = nodes.some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    function nZ(n) { return hasZ ? (n.z || 0) : (n.y || 0); }
    function nY(n) { return hasZ ? (n.y || 0) : 0; }
    var nMap = {};
    nodes.forEach(function (n) { nMap[n.id] = n; });

    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
    nodes.forEach(function (n) {
      if (n.x < minX) { minX = n.x; } if (n.x > maxX) { maxX = n.x; }
      var yy = nY(n), zz = nZ(n);
      if (yy < minY) { minY = yy; } if (yy > maxY) { maxY = yy; }
      if (zz < minZ) { minZ = zz; }
    });
    var is3D = (maxY - minY) > 1e-6;
    var default2dTrib = Number(cfg.bTrib) > 0 ? Number(cfg.bTrib) : 6.0;

    // 预计算节点所属连通子结构（多塔/独立分块时分别按各自包络宽度受风，不把块间空隙计入迎风宽）
    var adj = {};
    nodes.forEach(function (n) { adj[n.id] = []; });
    (model.members || []).forEach(function (m) {
      if (adj[m.a] && adj[m.b]) { adj[m.a].push(m.b); adj[m.b].push(m.a); }
    });
    (model.areas || []).forEach(function (a) {
      var ns = a.nodes || [];
      for (var ai = 0; ai < ns.length; ai++) {
        var u = ns[ai], v = ns[(ai + 1) % ns.length];
        if (adj[u] && adj[v]) { adj[u].push(v); adj[v].push(u); }
      }
    });
    var compOf = {}, compSeq = 0;
    nodes.forEach(function (n) {
      if (compOf[n.id] != null) { return; }
      var cid = ++compSeq;
      var q = [n.id];
      compOf[n.id] = cid;
      while (q.length) {
        var curId = q.shift();
        var nbs = adj[curId] || [];
        for (var k = 0; k < nbs.length; k++) {
          var nb = nbs[k];
          if (compOf[nb] == null) { compOf[nb] = cid; q.push(nb); }
        }
      }
    });

    // 优先采用 YJK storyMeta，否则按 Z 标高 0.05m 聚类
    var storyLevels = [];
    if (model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length) {
      model.storyMeta.stories.forEach(function (st) {
        storyLevels.push({ storyNo: st.storyNo, name: st.name, z: st.topElev, baseZ: st.baseElev, nodeIds: (st.nodeIds || []).slice() });
      });
    } else {
      var sorted = nodes.map(function (n) { return { id: n.id, z: nZ(n) }; }).sort(function (a, b) { return a.z - b.z; });
      var lvls = [];
      sorted.forEach(function (it) {
        if (!lvls.length || Math.abs(it.z - lvls[lvls.length - 1].z) > 0.05) { lvls.push({ z: it.z, nodeIds: [it.id] }); }
        else { lvls[lvls.length - 1].nodeIds.push(it.id); }
      });
      for (var i = 1; i < lvls.length; i++) {
        storyLevels.push({ storyNo: i, name: i + "F", z: lvls[i].z, baseZ: lvls[i - 1].z, nodeIds: lvls[i].nodeIds });
      }
    }

    for (var s = 0; s < storyLevels.length; s++) {
      var cur = storyLevels[s];
      var hBelow = Math.max(0.5, cur.z - cur.baseZ);
      var hAbove = (s + 1 < storyLevels.length) ? Math.max(0.5, storyLevels[s + 1].z - cur.z) : 0;
      var hTrib = 0.5 * hBelow + 0.5 * hAbove; // 屋面层取半层高，中间层取上下各半层高
      var zAboveGround = Math.max(0, cur.z - minZ);
      var muZ = windHeightFactor(zAboveGround, roughness);
      var wk = betaZ * muS * muZ * w0; // kN/m²

      // 按当前层各连通子块的实际包络宽度分别计算并施加迎风面风载（收进塔楼/电梯井/独立子结构均准确受风）
      var lvNodes = cur.nodeIds.map(function (id) { return nMap[id]; }).filter(Boolean);
      var subGroups = {};
      lvNodes.forEach(function (n) {
        var gid = compOf[n.id] || 0;
        (subGroups[gid] = subGroups[gid] || []).push(n);
      });
      var sumFwx = 0, sumFwy = 0, sumWxWidth = 0, sumWyWidth = 0;
      Object.keys(subGroups).forEach(function (gid) {
        var gNodes = subGroups[gid];
        if (!gNodes.length) { return; }
        var gMinX = Infinity, gMaxX = -Infinity, gMinY = Infinity, gMaxY = -Infinity;
        gNodes.forEach(function (n) {
          if (n.x < gMinX) { gMinX = n.x; } if (n.x > gMaxX) { gMaxX = n.x; }
          var yy = nY(n);
          if (yy < gMinY) { gMinY = yy; } if (yy > gMaxY) { gMaxY = yy; }
        });
        var subWidthX = is3D ? Math.max(0.5, gMaxY - gMinY) : default2dTrib;
        var subWidthY = is3D ? Math.max(0.5, gMaxX - gMinX) : 0;
        var subFwx = (dir === "both" || dir === "x") ? (wk * subWidthX * hTrib) : 0;
        var subFwy = (is3D && (dir === "both" || dir === "y")) ? (wk * subWidthY * hTrib) : 0;
        sumFwx += subFwx; sumFwy += subFwy;
        sumWxWidth += subWidthX; sumWyWidth += subWidthY;

        if (subFwx > 1e-9) {
          var wfX = gNodes.filter(function (n) { return Math.abs(n.x - gMinX) <= 0.1; });
          if (!wfX.length) { wfX = gNodes; }
          var fxEach = Math.round((subFwx / wfX.length) * 1e4) / 1e4;
          wfX.forEach(function (n) {
            var nl = outWx.nodeLoads[n.id] || (outWx.nodeLoads[n.id] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
            nl.fx = Math.round(((nl.fx || 0) + fxEach) * 1e4) / 1e4;
          });
        }
        if (subFwy > 1e-9) {
          var wfY = gNodes.filter(function (n) { return Math.abs(nY(n) - gMinY) <= 0.1; });
          if (!wfY.length) { wfY = gNodes; }
          var fyEach = Math.round((subFwy / wfY.length) * 1e4) / 1e4;
          wfY.forEach(function (n) {
            var nl = outWy.nodeLoads[n.id] || (outWy.nodeLoads[n.id] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
            nl.fy = Math.round(((nl.fy || 0) + fyEach) * 1e4) / 1e4;
          });
        }
      });
      storyLogs.push({
        storyNo: cur.storyNo, name: cur.name, z: zAboveGround, hTrib: hTrib,
        muZ: Math.round(muZ * 1000) / 1000, wk: Math.round(wk * 1000) / 1000,
        windWidthX: Math.round(sumWxWidth * 100) / 100, windWidthY: Math.round(sumWyWidth * 100) / 100,
        Fwx: Math.round(sumFwx * 100) / 100, Fwy: Math.round(sumFwy * 100) / 100
      });
    }
    return { Wx: outWx, Wy: outWy, stories: storyLogs };
  }

  /**
   * 活载棋盘式不利布置划分：将活载 L 拆为两个互补棋盘工况 L_A / L_B（满足 L_A + L_B === L）
   * 跨中最大正弯矩由棋盘隔跨加载控制，支座最大负弯矩由满布 L 控制。
   */
  function buildLiveLoadPatterns(model, liveBucket) {
    var patA = emptyBucket(), patB = emptyBucket();
    if (!model || !liveBucket) { return { L_A: patA, L_B: patB, hasPattern: false }; }
    var nMap = {};
    (model.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    var hasZ = (model.nodes || []).some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    function nZ(n) { return hasZ ? (n.z || 0) : (n.y || 0); }
    function nY(n) { return hasZ ? (n.y || 0) : 0; }

    function uniqAxis(vals) {
      var arr = vals.slice().sort(function (a, b) { return a - b; }), u = [];
      arr.forEach(function (v) { if (!u.length || Math.abs(v - u[u.length - 1]) > 0.1) { u.push(v); } });
      return u;
    }
    var xs = uniqAxis((model.nodes || []).map(function (n) { return n.x; }));
    var ys = uniqAxis((model.nodes || []).map(function (n) { return nY(n); }));
    var zs = uniqAxis((model.nodes || []).map(function (n) { return nZ(n); }));
    function idxIn(arr, v) {
      var bi = 0, bd = Infinity;
      for (var i = 0; i < arr.length; i++) { var d = Math.abs(arr[i] - v); if (d < bd) { bd = d; bi = i; } }
      return bi;
    }

    var cntA = 0, cntB = 0;
    var mMap = {};
    (model.members || []).forEach(function (m) { mMap[m.id] = m; });
    Object.keys(liveBucket.memLoads || {}).forEach(function (mid) {
      var arr = liveBucket.memLoads[mid];
      if (!hasNonZeroMemLoad(arr)) { return; }
      var m = mMap[+mid] || mMap[mid];
      var parity = 0;
      if (m && nMap[m.a] && nMap[m.b]) {
        var A = nMap[m.a], B = nMap[m.b];
        var mx = 0.5 * (A.x + B.x), my = 0.5 * (nY(A) + nY(B)), mz = 0.5 * (nZ(A) + nZ(B));
        var ix = idxIn(xs, Math.min(A.x, B.x));
        var iy = idxIn(ys, Math.min(nY(A), nY(B)));
        var iz = idxIn(zs, mz);
        // 沿主跨方向交替排布（跨序号 + 层序号 奇偶交替）
        var isYBeam = Math.abs(nY(B) - nY(A)) > Math.abs(B.x - A.x);
        parity = ((isYBeam ? iy : ix) + iz) & 1;
      }
      if (parity === 0) { patA.memLoads[mid] = JSON.parse(JSON.stringify(arr)); cntA++; }
      else { patB.memLoads[mid] = JSON.parse(JSON.stringify(arr)); cntB++; }
    });
    // 活载面荷载同样按面心格网奇偶分配
    var aMap = {};
    (model.areas || []).forEach(function (a) { aMap[a.id] = a; });
    Object.keys(liveBucket.areaLoads || {}).forEach(function (aid) {
      var ld = liveBucket.areaLoads[aid];
      if (!hasNonZeroAreaLoad(ld)) { return; }
      var a = aMap[+aid] || aMap[aid];
      var parity = 0;
      if (a && a.nodes && a.nodes.length) {
        var pts = a.nodes.map(function (id) { return nMap[id]; }).filter(Boolean);
        var minAx = Math.min.apply(null, pts.map(function (p) { return p.x; }));
        var minAy = Math.min.apply(null, pts.map(function (p) { return nY(p); }));
        var avgAz = pts.reduce(function (s, p) { return s + nZ(p); }, 0) / pts.length;
        parity = (idxIn(xs, minAx) + idxIn(ys, minAy) + idxIn(zs, avgAz)) & 1;
      }
      if (parity === 0) { patA.areaLoads[aid] = JSON.parse(JSON.stringify(ld)); cntA++; }
      else { patB.areaLoads[aid] = JSON.parse(JSON.stringify(ld)); cntB++; }
    });
    return { L_A: patA, L_B: patB, hasPattern: cntA > 0 && cntB > 0 };
  }

  /**
   * 模拟施工加载（YJK 经典“模拟施工加载 3”逐层找平累加算法）：
   * 逐自然层 1..N 搭建子结构并仅施加当层新增恒载，将各施工阶段增量内力（N/V/M/T 与面应力）
   * 及增量位移叠加到全楼结构上，消除高层中柱/核心筒与外框柱预压缩差带来的虚假恒载附加弯矩。
   */
  function solveConstructionStages(solverFn, baseCtx, deadBucket) {
    var model = baseCtx && baseCtx.model;
    if (!model || !model.nodes || !model.nodes.length) {
      return solverFn(Object.assign({}, baseCtx, {
        memLoads: deadBucket.memLoads, nodeLoads: deadBucket.nodeLoads, areaLoads: deadBucket.areaLoads
      }));
    }
    var hasZ = model.nodes.some(function (n) { return Math.abs(n.z || 0) > 1e-9; });
    function nZ(n) { return hasZ ? (n.z || 0) : (n.y || 0); }
    var nMap = {};
    model.nodes.forEach(function (n) { nMap[n.id] = n; });

    var levelZs = [];
    if (model.storyMeta && Array.isArray(model.storyMeta.stories) && model.storyMeta.stories.length >= 2) {
      levelZs.push(model.storyMeta.stories[0].baseElev);
      model.storyMeta.stories.forEach(function (st) { levelZs.push(st.topElev); });
    } else {
      var zs = model.nodes.map(nZ).sort(function (a, b) { return a - b; });
      zs.forEach(function (z) { if (!levelZs.length || Math.abs(z - levelZs[levelZs.length - 1]) > 0.05) { levelZs.push(z); } });
    }
    var nStages = levelZs.length - 1;
    if (nStages < 2) {
      return solverFn(Object.assign({}, baseCtx, {
        memLoads: deadBucket.memLoads, nodeLoads: deadBucket.nodeLoads, areaLoads: deadBucket.areaLoads
      }));
    }

    var fullZero = solverFn(Object.assign({}, baseCtx, { memLoads: {}, nodeLoads: {}, areaLoads: {} }));
    if (!fullZero || !fullZero.ok) {
      return solverFn(Object.assign({}, baseCtx, {
        memLoads: deadBucket.memLoads, nodeLoads: deadBucket.nodeLoads, areaLoads: deadBucket.areaLoads
      }));
    }
    var st = fullZero.is3D ? 6 : 3;
    var uAcc = new Array(fullZero.u.length).fill(0);
    var elemAcc = (fullZero.elems || []).map(function (el) {
      return {
        axial: 0, torsion: 0,
        forces: (el.forces || []).map(function (p) {
          return Object.assign({}, p, { S: 0, M: 0, Vy: 0, Vz: 0, My: 0, Mz: 0, T: 0, V2: 0, V3: 0, M2: 0, M3: 0 });
        })
      };
    });
    var elemIdxMap = {}, subCntByM = {};
    (fullZero.elems || []).forEach(function (el, gi) {
      var k = subCntByM[el.key] || 0;
      subCntByM[el.key] = k + 1;
      elemIdxMap[el.key + ":" + k] = gi;
    });
    var areaAcc = (fullZero.areaElems || []).map(function () {
      return { sx: 0, sz: 0, txz: 0, nx: 0, nz: 0, nxz: 0, mx: 0, my: 0, mxy: 0, vx: 0, vy: 0 };
    });
    var areaIdxMap = {}, subCntByA = {};
    (fullZero.areaElems || []).forEach(function (ae, gi) {
      var k = subCntByA[ae.aid] || 0;
      subCntByA[ae.aid] = k + 1;
      areaIdxMap[ae.aid + ":" + k] = gi;
    });

    var rxSum = 0, rySum = 0, rzSum = 0, extFx = 0, extFy = 0, extFz = 0, reactByNode = {};
    var stagesOk = 0;

    for (var s = 1; s <= nStages; s++) {
      var zPrev = levelZs[s - 1], zTop = levelZs[s];
      var isLastStage = (s === nStages);
      var stageNodeSet = {};
      var stageNodes = model.nodes.filter(function (n) {
        var keep = isLastStage || (nZ(n) <= zTop + 0.05);
        if (keep) { stageNodeSet[n.id] = true; }
        return keep;
      });
      var stageMembers = (model.members || []).filter(function (m) {
        return stageNodeSet[m.a] && stageNodeSet[m.b];
      });
      var stageAreas = (model.areas || []).filter(function (a) {
        return (a.nodes || []).every(function (id) { return stageNodeSet[id]; });
      });

      var stMemLoads = {}, stNodeLoads = {}, stAreaLoads = {};
      stageNodes.forEach(function (n) {
        var z = nZ(n);
        var inNew = (s === 1 && z <= zTop + 0.05) || (z > zPrev + 0.05 && (isLastStage || z <= zTop + 0.05));
        if (inNew && deadBucket.nodeLoads && deadBucket.nodeLoads[n.id]) {
          stNodeLoads[n.id] = deadBucket.nodeLoads[n.id];
        }
      });
      stageMembers.forEach(function (m) {
        var A = nMap[m.a], B = nMap[m.b];
        if (!A || !B) { return; }
        var zHi = Math.max(nZ(A), nZ(B));
        var inNew = (zHi > zPrev + 0.05 && (isLastStage || zHi <= zTop + 0.05));
        if (inNew && deadBucket.memLoads && deadBucket.memLoads[m.id]) {
          stMemLoads[m.id] = deadBucket.memLoads[m.id];
        }
      });
      stageAreas.forEach(function (a) {
        var zsA = (a.nodes || []).map(function (id) { return nMap[id] ? nZ(nMap[id]) : 0; });
        var zHiA = Math.max.apply(null, zsA);
        var inNew = (zHiA > zPrev + 0.05 && (isLastStage || zHiA <= zTop + 0.05));
        if (inNew && deadBucket.areaLoads && deadBucket.areaLoads[a.id]) {
          stAreaLoads[a.id] = deadBucket.areaLoads[a.id];
        }
      });

      var stageModel = Object.assign({}, model, {
        nodes: stageNodes, members: stageMembers, areas: stageAreas,
        storyMeta: model.storyMeta ? Object.assign({}, model.storyMeta, {
          diaphragms: (model.storyMeta.diaphragms || []).filter(function (d) { return isLastStage || d.z <= zTop + 0.05; })
        }) : undefined
      });
      var stAna = solverFn(Object.assign({}, baseCtx, {
        model: stageModel, memLoads: stMemLoads, nodeLoads: stNodeLoads, areaLoads: stAreaLoads
      }));
      if (!stAna || !stAna.ok) { continue; }
      stagesOk++;

      stageNodes.forEach(function (n) {
        var giSrc = stAna.idx[n.id], giDst = fullZero.idx[n.id];
        if (giSrc === undefined || giDst === undefined) { return; }
        for (var d = 0; d < st; d++) { uAcc[st * giDst + d] += (stAna.u[st * giSrc + d] || 0); }
      });

      var stSubCnt = {};
      (stAna.elems || []).forEach(function (sel) {
        var k = stSubCnt[sel.key] || 0;
        stSubCnt[sel.key] = k + 1;
        var gIdx = elemIdxMap[sel.key + ":" + k];
        if (gIdx === undefined) { return; }
        var dst = elemAcc[gIdx];
        dst.axial += (sel.axial || 0);
        dst.torsion += (sel.torsion || 0);
        (sel.forces || []).forEach(function (p, pi) {
          var dp = dst.forces[pi];
          if (!dp) { return; }
          dp.S += (p.S || 0); dp.M += (p.M || 0);
          dp.Vy += (p.Vy != null ? p.Vy : (p.S || 0));
          dp.Vz += (p.Vz || 0);
          dp.My += (p.My || 0);
          dp.Mz += (p.Mz != null ? p.Mz : (p.M || 0));
          dp.T += (p.T || 0);
          dp.V2 = dp.Vy; dp.V3 = dp.Vz; dp.M2 = dp.My; dp.M3 = dp.Mz;
        });
      });

      var stSubCntA = {};
      (stAna.areaElems || []).forEach(function (sae) {
        var k = stSubCntA[sae.aid] || 0;
        stSubCntA[sae.aid] = k + 1;
        var gIdx = areaIdxMap[sae.aid + ":" + k];
        if (gIdx === undefined || !sae.s) { return; }
        var dst = areaAcc[gIdx], ss = sae.s;
        dst.sx += ss.sx || 0; dst.sz += (ss.sz != null ? ss.sz : (ss.sy || 0));
        dst.txz += (ss.txz != null ? ss.txz : (ss.txy || 0));
        dst.nx += ss.nx || 0; dst.nz += (ss.nz != null ? ss.nz : (ss.ny || 0));
        dst.nxz += (ss.nxz != null ? ss.nxz : (ss.nxy || 0));
        dst.mx += ss.mx || 0; dst.my += ss.my || 0; dst.mxy += ss.mxy || 0;
        dst.vx += ss.vx || 0; dst.vy += ss.vy || 0;
      });

      if (stAna.reactions) {
        extFx += stAna.reactions.extFx || 0; extFy += stAna.reactions.extFy || 0; extFz += stAna.reactions.extFz || 0;
        rxSum += stAna.reactions.rx || 0; rySum += stAna.reactions.ry || 0; rzSum += stAna.reactions.rz || 0;
        Object.keys(stAna.reactions.byNode || {}).forEach(function (nid) {
          var sr = stAna.reactions.byNode[nid];
          var dr = reactByNode[nid] || (reactByNode[nid] = { rx: 0, ry: 0, rz: 0, rmx: 0, rmy: 0, rmz: 0 });
          dr.rx += sr.rx || 0; dr.ry += sr.ry || 0; dr.rz += sr.rz || 0;
          dr.rmx += sr.rmx || 0; dr.rmy += sr.rmy || 0; dr.rmz += sr.rmz || 0;
        });
      }
    }

    var maxM = 0, maxV = 0, maxN = 0, maxT = 0, byMember = {};
    var elemsOut = (fullZero.elems || []).map(function (el, gi) {
      var acc = elemAcc[gi];
      maxN = Math.max(maxN, Math.abs(acc.axial));
      maxT = Math.max(maxT, Math.abs(acc.torsion));
      acc.forces.forEach(function (p) {
        maxM = Math.max(maxM, Math.abs(p.Mz), Math.abs(p.My));
        maxV = Math.max(maxV, Math.abs(p.Vy), Math.abs(p.Vz));
      });
      var outEl = Object.assign({}, el, { axial: acc.axial, torsion: acc.torsion, forces: acc.forces });
      if (!byMember[outEl.key]) { byMember[outEl.key] = []; }
      byMember[outEl.key].push(outEl);
      return outEl;
    });
    var areaElemsOut = (fullZero.areaElems || []).map(function (ae, gi) {
      var a = areaAcc[gi];
      var vm = Math.sqrt(Math.max(0, a.sx * a.sx - a.sx * a.sz + a.sz * a.sz + 3 * a.txz * a.txz));
      var avg = 0.5 * (a.sx + a.sz), rad = Math.hypot(0.5 * (a.sx - a.sz), a.txz);
      return Object.assign({}, ae, {
        s: {
          sx: a.sx, sz: a.sz, sy: a.sz, txz: a.txz, txy: a.txz,
          nx: a.nx, nz: a.nz, ny: a.nz, nxz: a.nxz, nxy: a.nxz,
          mx: a.mx, my: a.my, mxy: a.mxy, vx: a.vx, vy: a.vy,
          vm: vm, s1: avg + rad, s2: avg - rad
        }
      });
    });
    var maxDisp = 0, nPts = fullZero.is3D ? fullZero.all3.length : fullZero.all.length;
    for (var ii = 0; ii < nPts; ii++) {
      maxDisp = Math.max(maxDisp, fullZero.is3D ? Math.hypot(uAcc[6 * ii], uAcc[6 * ii + 1], uAcc[6 * ii + 2]) : Math.hypot(uAcc[3 * ii], uAcc[3 * ii + 1]));
    }
    return Object.assign({}, fullZero, {
      u: uAcc, ok: stagesOk === nStages, elems: elemsOut, byMember: byMember, areaElems: areaElemsOut,
      constructionSim: { enabled: true, stages: nStages },
      reactions: {
        extFx: extFx, extFy: extFy, extFz: extFz, rx: rxSum, ry: rySum, rz: rzSum,
        errFx: extFx + rxSum, errFy: extFy + rySum, errFz: extFz + rzSum, byNode: reactByNode
      },
      res: Object.assign({}, fullZero.res, { maxDisp: maxDisp * 1000, maxM: maxM, maxV: maxV, maxN: maxN, maxT: maxT })
    });
  }

  /* ---------------- 多工况求解与线性叠加 ---------------- */

  function solveAllCases(solverFn, baseCtx, store, opts) {
    var active = activeCaseIds(store, opts);
    var caseAnas = {};
    var firstOk = null;

    // 一次刚度组装 + 一次稀疏 Skyline LDL^T 分解，全部线弹性工况复用（5~8× 提速）
    var solverMod = (opts && opts.solverMod) || global.FrameSolver || null;
    var onProg = (opts && typeof opts.onProgress === "function") ? opts.onProgress : null;
    var usePrepared = !!(solverMod && typeof solverMod.prepare === "function" &&
      typeof solverMod.solvePrepared === "function" && solverFn === solverMod.solve);
    var prep = null;
    function buildProbeLoads() {
      var probeLoads = {};
      active.forEach(function (cid) {
        var b = store && store[cid];
        if (b && b.nodeLoads) {
          Object.keys(b.nodeLoads).forEach(function (k) {
            var nl = b.nodeLoads[k];
            if (!nl) { return; }
            var dst = probeLoads[k] || (probeLoads[k] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
            dst.fx += Math.abs(nl.fx || 0); dst.fy += Math.abs(nl.fy || 0); dst.fz += Math.abs(nl.fz || 0);
            dst.mx += Math.abs(nl.mx || 0); dst.my += Math.abs(nl.my || 0); dst.mz += Math.abs(nl.mz || 0);
          });
        }
      });
      return probeLoads;
    }
    function getPrep() {
      if (!prep && usePrepared) {
        var probeLoads = buildProbeLoads();
        if (onProg) { onProg(5, "装配稀疏刚度阵..."); }
        prep = solverMod.prepare(Object.assign({}, baseCtx, { nodeLoads: probeLoads }), {
          onProgress: onProg ? function (frac, done, total) {
            var p = 5 + Math.round(frac * 65);
            onProg(p, "LDLᵀ 分解 " + done + "/" + total + " 行");
          } : null
        });
      }
      return prep;
    }

    function runOne(bucket) {
      if (usePrepared) {
        var pr = getPrep();
        if (pr) {
          return solverMod.solvePrepared(pr, {
            memLoads: bucket.memLoads,
            nodeLoads: bucket.nodeLoads,
            areaLoads: bucket.areaLoads
          });
        }
      }
      return solverFn(Object.assign({}, baseCtx, {
        memLoads: bucket.memLoads,
        nodeLoads: bucket.nodeLoads,
        areaLoads: bucket.areaLoads
      }));
    }

    if (usePrepared && active.length) {
      getPrep();
    }
    active.forEach(function (cid, cIdx) {
      if (onProg) {
        onProg(70 + Math.round((cIdx / Math.max(1, active.length)) * 25), "工况回代 " + cid + " (" + (cIdx + 1) + "/" + active.length + ")");
      }
      var bucket = (store && store[cid]) ? store[cid] : emptyBucket();
      bucket = distributeFreeSlabsToBucket(bucket, cid, baseCtx.model, baseCtx.areaMat, baseCtx.areaSec, opts);
      if (cid === "D" && opts && opts.autoSelfWeight) {
        bucket = applySelfWeightToBucket(bucket, baseCtx.model, baseCtx.memMat, baseCtx.memSec, baseCtx.areaMat, baseCtx.areaSec, opts);
      }
      var res;
      if (cid === "D" && opts && opts.constructionSim) {
        res = solveConstructionStages(solverFn, baseCtx, bucket);
      } else {
        res = runOne(bucket);
      }
      caseAnas[cid] = res;
      if (!firstOk && res && res.ok) { firstOk = res; }
    });
    // 活载棋盘不利布置（L_A / L_B）：当开启 livePatterning 且 L 工况存在多跨活载时自动求解
    if (opts && opts.livePatterning && store && hasCaseLoads(store.L)) {
      var liveEff = distributeFreeSlabsToBucket(store.L, "L", baseCtx.model, baseCtx.areaMat, baseCtx.areaSec, opts);
      var pats = buildLiveLoadPatterns(baseCtx.model, liveEff);
      if (pats.hasPattern) {
        ["L_A", "L_B"].forEach(function (pid) {
          var pb = pats[pid];
          var resP = runOne(pb);
          if (resP && resP.ok) {
            caseAnas[pid] = resP;
            if (active.indexOf(pid) < 0) { active.push(pid); }
          }
        });
      }
    }
    if (onProg) { onProg(99, "整理分析结果..."); }
    return { activeIds: active, caseAnas: caseAnas, template: firstOk };
  }

  // 非阻塞时间片异步多工况求解（用于 file:// 双击打开或无 Worker 环境，绝不冻死主线程或弹「页面无响应」）
  function solveAllCasesAsync(solverFn, baseCtx, store, opts) {
    opts = opts || {};
    var solverMod = opts.solverMod || global.FrameSolver || null;
    var onProg = typeof opts.onProgress === "function" ? opts.onProgress : null;
    var isCancelled = typeof opts.isCancelled === "function" ? opts.isCancelled : null;
    var canAsyncPrep = !!(solverMod && typeof solverMod.prepareAsync === "function" &&
      typeof solverMod.solvePrepared === "function" && solverFn === solverMod.solve);
    if (!canAsyncPrep) {
      return Promise.resolve().then(function () {
        return solveAllCases(solverFn, baseCtx, store, opts);
      });
    }
    var active = activeCaseIds(store, opts);
    var caseAnas = {};
    var firstOk = null;
    var probeLoads = {};
    active.forEach(function (cid) {
      var b = store && store[cid];
      if (b && b.nodeLoads) {
        Object.keys(b.nodeLoads).forEach(function (k) {
          var nl = b.nodeLoads[k];
          if (!nl) { return; }
          var dst = probeLoads[k] || (probeLoads[k] = { fx: 0, fy: 0, fz: 0, mx: 0, my: 0, mz: 0 });
          dst.fx += Math.abs(nl.fx || 0); dst.fy += Math.abs(nl.fy || 0); dst.fz += Math.abs(nl.fz || 0);
          dst.mx += Math.abs(nl.mx || 0); dst.my += Math.abs(nl.my || 0); dst.mz += Math.abs(nl.mz || 0);
        });
      }
    });
    function yieldFrame() {
      return new Promise(function (res) { setTimeout(res, 0); });
    }
    function checkCancel() {
      if (isCancelled && isCancelled()) {
        var ce = new Error("已取消计算");
        ce.cancelled = true;
        throw ce;
      }
    }
    if (onProg) { onProg(4, "装配稀疏刚度阵..."); }
    return yieldFrame().then(function () {
      checkCancel();
      return solverMod.prepareAsync(Object.assign({}, baseCtx, { nodeLoads: probeLoads }), {
        chunkMs: 45,
        isCancelled: isCancelled,
        onProgress: onProg ? function (frac, done, total) {
          onProg(5 + Math.round(frac * 65), "LDLᵀ 分解 " + done + "/" + total + " 行");
        } : null
      });
    }).then(function (prep) {
      var i = 0;
      function nextCase() {
        checkCancel();
        if (i >= active.length) {
          if (opts.livePatterning && store && hasCaseLoads(store.L)) {
            var liveEff = distributeFreeSlabsToBucket(store.L, "L", baseCtx.model, baseCtx.areaMat, baseCtx.areaSec, opts);
            var pats = buildLiveLoadPatterns(baseCtx.model, liveEff);
            if (pats.hasPattern) {
              ["L_A", "L_B"].forEach(function (pid) {
                var resP = solverMod.solvePrepared(prep, { memLoads: pats[pid].memLoads, nodeLoads: pats[pid].nodeLoads, areaLoads: pats[pid].areaLoads });
                if (resP && resP.ok) {
                  caseAnas[pid] = resP;
                  if (active.indexOf(pid) < 0) { active.push(pid); }
                }
              });
            }
          }
          if (onProg) { onProg(99, "整理分析结果..."); }
          return { activeIds: active, caseAnas: caseAnas, template: firstOk };
        }
        var cid = active[i];
        if (onProg) {
          onProg(70 + Math.round((i / Math.max(1, active.length)) * 25), "工况回代 " + cid + " (" + (i + 1) + "/" + active.length + ")");
        }
        return yieldFrame().then(function () {
          checkCancel();
          var bucket = (store && store[cid]) ? store[cid] : emptyBucket();
          bucket = distributeFreeSlabsToBucket(bucket, cid, baseCtx.model, baseCtx.areaMat, baseCtx.areaSec, opts);
          if (cid === "D" && opts.autoSelfWeight) {
            bucket = applySelfWeightToBucket(bucket, baseCtx.model, baseCtx.memMat, baseCtx.memSec, baseCtx.areaMat, baseCtx.areaSec, opts);
          }
          var res;
          if (cid === "D" && opts.constructionSim) {
            res = solveConstructionStages(solverFn, baseCtx, bucket);
          } else {
            res = solverMod.solvePrepared(prep, { memLoads: bucket.memLoads, nodeLoads: bucket.nodeLoads, areaLoads: bucket.areaLoads });
          }
          caseAnas[cid] = res;
          if (!firstOk && res && res.ok) { firstOk = res; }
          i++;
          return nextCase();
        });
      }
      return nextCase();
    });
  }

  function combineAnas(caseAnas, factors, templateAna) {
    var keys = Object.keys(factors || {}).filter(function (k) {
      return Math.abs(factors[k] || 0) > 1e-12 && caseAnas && caseAnas[k] && caseAnas[k].ok;
    });
    var base = templateAna || (keys.length ? caseAnas[keys[0]] : null);
    if (!base) { return null; }

    var uLen = (base.u || []).length;
    var u = new Array(uLen).fill(0);
    keys.forEach(function (k) {
      var c = factors[k], src = caseAnas[k].u || [];
      for (var i = 0; i < uLen; i++) { u[i] += c * (src[i] || 0); }
    });

    // 合并各工况杆件分布/集中荷载（供单杆解析挠度曲线在组合工况下同样精确）
    var combMemLoads = {};
    keys.forEach(function (k) {
      var c = factors[k], ml = caseAnas[k] && caseAnas[k].memLoads;
      if (!ml) { return; }
      Object.keys(ml).forEach(function (mid) {
        var arr = ml[mid];
        if (!Array.isArray(arr) || !arr.length) { return; }
        if (!combMemLoads[mid]) { combMemLoads[mid] = []; }
        for (var li = 0; li < arr.length; li++) {
          var ld = arr[li];
          if (!ld) { continue; }
          if (ld.type === "udl") { combMemLoads[mid].push({ type: "udl", q: (ld.q || 0) * c }); }
          else if (ld.type === "point") { combMemLoads[mid].push({ type: "point", P: (ld.P || 0) * c, a: ld.a }); }
          else if (ld.type === "trap") { combMemLoads[mid].push({ type: "trap", c: ld.c, d: ld.d, q1: (ld.q1 || 0) * c, q2: (ld.q2 || 0) * c }); }
        }
      });
    });

    // 合成杆件单元内力（兼容非等距集中力/梯形站位与等距站位）
    var elems = (base.elems || []).map(function (be, ei) {
      var axial = 0;
      var torsion = 0;
      var hasTorsion = be.torsion !== undefined;
      var ulTrue = null;
      var sameGrid = true;
      var baseF = be.forces || [];
      var fLen = baseF.length;
      for (var ki0 = 0; ki0 < keys.length; ki0++) {
        var se0 = caseAnas[keys[ki0]].elems && caseAnas[keys[ki0]].elems[ei];
        if (!se0 || !se0.forces) { continue; }
        if (se0.forces.length !== fLen) { sameGrid = false; break; }
        for (var fi0 = 0; fi0 < fLen; fi0++) {
          if (Math.abs((se0.forces[fi0].t || 0) - (baseF[fi0].t || 0)) > 1e-7) { sameGrid = false; break; }
        }
        if (!sameGrid) { break; }
      }
      var forces;
      if (sameGrid) {
        forces = new Array(fLen);
        for (var fi = 0; fi < fLen; fi++) {
          var bf = baseF[fi];
          var nf = { t: bf.t, S: 0, M: 0 };
          if (bf.Vy != null) { nf.Vy = 0; }
          if (bf.Vz != null) { nf.Vz = 0; }
          if (bf.My != null) { nf.My = 0; }
          if (bf.Mz != null) { nf.Mz = 0; }
          if (bf.M2 != null) { nf.M2 = 0; }
          if (bf.M3 != null) { nf.M3 = 0; }
          if (bf.V2 != null) { nf.V2 = 0; }
          if (bf.V3 != null) { nf.V3 = 0; }
          if (bf.T != null) { nf.T = 0; }
          forces[fi] = nf;
        }
        keys.forEach(function (k) {
          var c = factors[k];
          var se = caseAnas[k].elems && caseAnas[k].elems[ei];
          if (!se) { return; }
          axial += c * (se.axial || 0);
          if (hasTorsion) { torsion += c * (se.torsion || 0); }
          if (se.ulTrue && se.ulTrue.length) {
            if (!ulTrue) { ulTrue = new Array(se.ulTrue.length).fill(0); }
            for (var ui = 0; ui < ulTrue.length; ui++) { ulTrue[ui] += c * (se.ulTrue[ui] || 0); }
          }
          for (var fi2 = 0; fi2 < fLen; fi2++) {
            var sf = se.forces && se.forces[fi2];
            if (!sf) { continue; }
            var dst = forces[fi2];
            dst.S += c * (sf.S || 0);
            dst.M += c * (sf.M || 0);
            if (dst.Vy != null) { dst.Vy += c * (sf.Vy || 0); }
            if (dst.Vz != null) { dst.Vz += c * (sf.Vz || 0); }
            if (dst.My != null) { dst.My += c * (sf.My || 0); }
            if (dst.Mz != null) { dst.Mz += c * (sf.Mz || 0); }
            if (dst.M2 != null) { dst.M2 += c * (sf.M2 || 0); }
            if (dst.M3 != null) { dst.M3 += c * (sf.M3 || 0); }
            if (dst.V2 != null) { dst.V2 += c * (sf.V2 || 0); }
            if (dst.V3 != null) { dst.V3 += c * (sf.V3 || 0); }
            if (dst.T != null) { dst.T += c * (sf.T || 0); }
          }
        });
      } else {
        var allTs = [];
        keys.forEach(function (k) {
          var se = caseAnas[k].elems && caseAnas[k].elems[ei];
          if (!se || !se.forces) { return; }
          for (var ti = 0; ti < se.forces.length; ti++) { allTs.push(se.forces[ti].t || 0); }
        });
        allTs.sort(function (a, b) { return a - b; });
        var uniTs = allTs.length ? [allTs[0]] : [0];
        for (var tj = 1; tj < allTs.length; tj++) {
          if (allTs[tj] - uniTs[uniTs.length - 1] > 5e-7) { uniTs.push(allTs[tj]); }
        }
        var is3DEl = baseF.length && (baseF[0].Mz != null || baseF[0].Vy != null);
        forces = uniTs.map(function (tv) {
          return is3DEl
            ? { t: tv, S: 0, M: 0, Vy: 0, Vz: 0, My: 0, Mz: 0, T: 0, V2: 0, V3: 0, M2: 0, M3: 0 }
            : { t: tv, S: 0, M: 0 };
        });
        keys.forEach(function (k) {
          var c = factors[k];
          var se = caseAnas[k].elems && caseAnas[k].elems[ei];
          if (!se) { return; }
          axial += c * (se.axial || 0);
          if (hasTorsion) { torsion += c * (se.torsion || 0); }
          if (se.ulTrue && se.ulTrue.length) {
            if (!ulTrue) { ulTrue = new Array(se.ulTrue.length).fill(0); }
            for (var ui2 = 0; ui2 < ulTrue.length; ui2++) { ulTrue[ui2] += c * (se.ulTrue[ui2] || 0); }
          }
          for (var fi3 = 0; fi3 < uniTs.length; fi3++) {
            var sv = sampleElemForcesAtT(se, uniTs[fi3]);
            var dst3 = forces[fi3];
            dst3.S += c * sv.Vy;
            dst3.M += c * sv.Mz;
            if (is3DEl) {
              dst3.Vy += c * sv.Vy; dst3.Vz += c * sv.Vz;
              dst3.My += c * sv.My; dst3.Mz += c * sv.Mz;
              dst3.V2 += c * sv.Vy; dst3.V3 += c * sv.Vz;
              dst3.M2 += c * sv.My; dst3.M3 += c * sv.Mz;
              dst3.T += c * sv.T;
            }
          }
        });
      }
      var outEl = Object.assign({}, be, { axial: axial, forces: forces });
      if (hasTorsion) { outEl.torsion = torsion; }
      if (ulTrue) { outEl.ulTrue = ulTrue; }
      return outEl;
    });

    var byMember = {};
    elems.forEach(function (el) {
      if (!byMember[el.key]) { byMember[el.key] = []; }
      byMember[el.key].push(el);
    });

    // 合成面单元应力与 6DOF 壳板弯矩/剪力（如有，solver.js 存在 ae.s 上）
    var areaElems = (base.areaElems || []).map(function (ae, ai) {
      var sx = 0, sz = 0, txz = 0, nx = 0, nz = 0, nxz = 0;
      var mx = 0, my = 0, mxy = 0, vx = 0, vy = 0;
      keys.forEach(function (k) {
        var c = factors[k];
        var sa = caseAnas[k].areaElems && caseAnas[k].areaElems[ai];
        var ss = sa && (sa.s || sa);
        if (!ss) { return; }
        sx += c * (ss.sx || 0);
        sz += c * (ss.sz != null ? ss.sz : (ss.sy || 0));
        txz += c * (ss.txz != null ? ss.txz : (ss.txy || 0));
        nx += c * (ss.nx || 0);
        nz += c * (ss.nz != null ? ss.nz : (ss.ny || 0));
        nxz += c * (ss.nxz != null ? ss.nxz : (ss.nxy || 0));
        mx += c * (ss.mx || 0);
        my += c * (ss.my || 0);
        mxy += c * (ss.mxy || 0);
        vx += c * (ss.vx || 0);
        vy += c * (ss.vy || 0);
      });
      var vm = Math.sqrt(Math.max(0, sx * sx - sx * sz + sz * sz + 3 * txz * txz));
      var avg = 0.5 * (sx + sz), rad = Math.hypot(0.5 * (sx - sz), txz);
      var sObj = {
        sx: sx, sz: sz, sy: sz, txz: txz, txy: txz,
        nx: nx, nz: nz, ny: nz, nxz: nxz, nxy: nxz,
        mx: mx, my: my, mxy: mxy, vx: vx, vy: vy,
        vm: vm, s1: avg + rad, s2: avg - rad
      };
      return Object.assign({}, ae, { s: sObj });
    });
    var areaNodal = (base.areaNodal || []).map(function (an, ni) {
      if (!an) { return an; }
      var sx = 0, sz = 0, txz = 0, nx = 0, nz = 0, nxz = 0;
      keys.forEach(function (k) {
        var c = factors[k];
        var sn = caseAnas[k].areaNodal && caseAnas[k].areaNodal[ni];
        if (!sn) { return; }
        sx += c * (sn.sx || 0);
        sz += c * (sn.sz != null ? sn.sz : (sn.sy || 0));
        txz += c * (sn.txz != null ? sn.txz : (sn.txy || 0));
        nx += c * (sn.nx || 0);
        nz += c * (sn.nz != null ? sn.nz : (sn.ny || 0));
        nxz += c * (sn.nxz != null ? sn.nxz : (sn.nxy || 0));
      });
      var vm = Math.sqrt(Math.max(0, sx * sx - sx * sz + sz * sz + 3 * txz * txz));
      var avg = 0.5 * (sx + sz), rad = Math.hypot(0.5 * (sx - sz), txz);
      return Object.assign({}, an, {
        sx: sx, sz: sz, sy: sz, txz: txz, txy: txz,
        nx: nx, nz: nz, ny: nz, nxz: nxz, nxy: nxz,
        vm: vm, s1: avg + rad, s2: avg - rad
      });
    });

    // 统计极值 res
    var st = (base.all && base.all.length && uLen >= base.all.length * 6 - 1e-9) ? 6 : 3;
    var maxDisp = 0, roof = 0, maxZ = -1e18;
    (base.nodes || []).forEach(function (n) {
      var z = isFinite(n.z) ? n.z : (n.y || 0);
      if (z > maxZ) { maxZ = z; }
    });
    (base.nodes || []).forEach(function (n) {
      var gi = base.idx[n.id];
      if (gi === undefined) { return; }
      var ux = u[st * gi] || 0;
      var uy = st === 6 ? (u[st * gi + 1] || 0) : 0;
      var uz = st === 6 ? (u[st * gi + 2] || 0) : (u[st * gi + 1] || 0);
      var dmm = Math.hypot(ux, uy, uz) * 1000;
      if (dmm > maxDisp) { maxDisp = dmm; }
      var z = isFinite(n.z) ? n.z : (n.y || 0);
      if (Math.abs(z - maxZ) < 1e-6 && Math.abs(ux * 1000) > Math.abs(roof)) {
        roof = ux * 1000;
      }
    });
    var maxM = 0, maxV = 0, maxN = 0, maxVM = 0, maxSX = 0;
    elems.forEach(function (el) {
      if (Math.abs(el.axial || 0) > maxN) { maxN = Math.abs(el.axial || 0); }
      var fs = el.forces || [];
      for (var fiM = 0; fiM < fs.length; fiM++) {
        var p = fs[fiM];
        var mAbs = Math.max(Math.abs(p.M || 0), Math.abs(p.My || 0), Math.abs(p.Mz || 0));
        var vAbs = Math.max(Math.abs(p.S || 0), Math.abs(p.Vy || 0), Math.abs(p.Vz || 0));
        if (mAbs > maxM) { maxM = mAbs; }
        if (vAbs > maxV) { maxV = vAbs; }
        if (fiM + 1 < fs.length) {
          var q = fs[fiM + 1];
          var vA = (p.Vy != null ? p.Vy : p.S) || 0, vB = (q.Vy != null ? q.Vy : q.S) || 0;
          var dtZ = (q.t || 0) - (p.t || 0);
          if (vA * vB < 0 && dtZ > 1e-5) {
            var tz = (p.t || 0) + dtZ * (Math.abs(vA) / (Math.abs(vA) + Math.abs(vB)));
            var svZ = sampleElemForcesAtT(el, tz);
            var mPeakZ = Math.max(Math.abs(svZ.M || 0), Math.abs(svZ.Mz || 0), Math.abs(svZ.My || 0));
            if (mPeakZ > maxM) { maxM = mPeakZ; }
          }
        }
      }
    });
    areaElems.forEach(function (ae) {
      var ss = ae.s || ae;
      if (Math.abs(ss.vm || 0) > maxVM) { maxVM = Math.abs(ss.vm || 0); }
      if (Math.abs(ss.sx || 0) > maxSX) { maxSX = Math.abs(ss.sx || 0); }
    });

    // 线性叠加支座反力与外荷载静力平衡（如有）
    var reactions = null;
    if (keys.some(function (k) { return caseAnas[k] && caseAnas[k].reactions; })) {
      reactions = { extFx: 0, extFy: 0, extFz: 0, rx: 0, ry: 0, rz: 0, rmx: 0, rmy: 0, rmz: 0, errFx: 0, errFy: 0, errFz: 0, byNode: {} };
      keys.forEach(function (k) {
        var c = factors[k], sr = caseAnas[k] && caseAnas[k].reactions;
        if (!sr) { return; }
        ["extFx", "extFy", "extFz", "rx", "ry", "rz", "rmx", "rmy", "rmz"].forEach(function (f) {
          reactions[f] += c * (sr[f] || 0);
        });
        if (sr.byNode) {
          Object.keys(sr.byNode).forEach(function (nid) {
            if (!reactions.byNode[nid]) { reactions.byNode[nid] = { rx: 0, ry: 0, rz: 0, rmx: 0, rmy: 0, rmz: 0 }; }
            var bn = sr.byNode[nid], dst = reactions.byNode[nid];
            ["rx", "ry", "rz", "rmx", "rmy", "rmz"].forEach(function (f) { dst[f] += c * (bn[f] || 0); });
          });
        }
      });
      reactions.errFx = reactions.extFx + reactions.rx;
      reactions.errFy = reactions.extFy + reactions.ry;
      reactions.errFz = reactions.extFz + reactions.rz;
    }

    var combinedOut = Object.assign({}, base, {
      u: u, elems: elems, byMember: byMember, areaElems: areaElems, areaNodal: areaNodal,
      reactions: reactions || base.reactions, memLoads: combMemLoads,
      res: Object.assign({}, base.res || {}, {
        roof: roof, maxDisp: maxDisp, maxM: maxM, maxV: maxV, maxN: maxN, maxVM: maxVM, maxSX: maxSX
      })
    });
    var solverRefC = global.FrameSolver || (typeof require === "function" ? (function () { try { return require("./solver.js"); } catch (e) { return null; } })() : null);
    if (solverRefC && typeof solverRefC.evalElemDisp === "function" && elems.length) {
      var mdMm = maxDisp;
      for (var ec = 0; ec < elems.length; ec++) {
        var elc = elems[ec];
        for (var sc = 1; sc <= 3; sc++) {
          var dc = solverRefC.evalElemDisp(combinedOut, elc, elc.Lsub * (sc * 0.25), combMemLoads);
          var dm = Math.hypot(dc[0], dc[1], dc[2]) * 1000;
          if (dm > mdMm) { mdMm = dm; }
        }
      }
      combinedOut.res.maxDisp = mdMm;
    }
    return combinedOut;
  }

  /**
   * 轻量位移线性叠加（仅合并节点位移向量 u 与顶层水平位移 roof，不构造 elems / areaElems / memLoads）
   * 专供层间位移角、扭转位移比等批量组合遍历使用，避免 30+ 组合重复生成完整分析对象导致 GB 级内存峰值。
   */
  function combineDisplacements(caseAnas, factors, templateAna, reuseU) {
    var keys = Object.keys(factors || {}).filter(function (k) {
      return Math.abs(factors[k] || 0) > 1e-12 && caseAnas && caseAnas[k] && caseAnas[k].ok && caseAnas[k].u;
    });
    var base = templateAna || (keys.length ? caseAnas[keys[0]] : null);
    if (!base || !base.u) { return null; }
    var uLen = base.u.length;
    var u = (reuseU && reuseU.length === uLen) ? reuseU : new Float64Array(uLen);
    u.fill(0);
    for (var ki = 0; ki < keys.length; ki++) {
      var k = keys[ki], c = factors[k], su = caseAnas[k].u;
      var len = Math.min(uLen, su.length);
      for (var i = 0; i < len; i++) { u[i] += c * su[i]; }
    }
    var st = (base.all && base.all.length && uLen >= base.all.length * 6 - 1e-9) ? 6 : 3;
    var roof = 0, maxZ = -1e18;
    var nodes = base.nodes || [];
    for (var ni = 0; ni < nodes.length; ni++) {
      var n = nodes[ni];
      var z = isFinite(n.z) ? n.z : (n.y || 0);
      if (z > maxZ) { maxZ = z; }
    }
    for (var nj = 0; nj < nodes.length; nj++) {
      var n2 = nodes[nj];
      var z2 = isFinite(n2.z) ? n2.z : (n2.y || 0);
      if (Math.abs(z2 - maxZ) < 1e-6) {
        var gi = base.idx ? base.idx[n2.id] : undefined;
        if (gi !== undefined) {
          var uxMm = (u[st * gi] || 0) * 1000;
          if (Math.abs(uxMm) > Math.abs(roof)) { roof = uxMm; }
        }
      }
    }
    return {
      ok: true, all: base.all, idx: base.idx, nodes: base.nodes,
      u: u, res: { roof: roof }
    };
  }

  /* ---------------- 杆件加密站位全组合采样 ---------------- */

  function sampleElemForcesIntoBuf(el, t, buf, off) {
    var f = (el && el.forces) || null;
    if (!f || !f.length) {
      buf[off] = (el && el.axial) || 0;
      buf[off + 1] = 0; buf[off + 2] = 0; buf[off + 3] = 0; buf[off + 4] = 0; buf[off + 5] = 0;
      return;
    }
    var i0 = 0, i1 = 0, fr = 0;
    if (f.length > 1) {
      if (t <= (f[0].t || 0)) { i0 = 0; i1 = 0; fr = 0; }
      else if (t >= (f[f.length - 1].t || el.Lsub || 0)) { i0 = f.length - 1; i1 = i0; fr = 0; }
      else {
        var lo = 0, hi = f.length - 1;
        while (hi - lo > 1) {
          var mid = (lo + hi) >> 1;
          if ((f[mid].t || 0) <= t) { lo = mid; } else { hi = mid; }
        }
        i0 = lo; i1 = hi;
        var dt = (f[i1].t || 0) - (f[i0].t || 0);
        fr = dt > 1e-12 ? Math.max(0, Math.min(1, (t - (f[i0].t || 0)) / dt)) : 0;
      }
    }
    var p0 = f[i0] || {}, p1 = f[i1] || p0;
    var Vy0 = (p0.Vy != null) ? p0.Vy : (p0.S || 0);
    var Vy1 = (p1.Vy != null) ? p1.Vy : (p1.S || 0);
    var Vy = Vy0 + (Vy1 - Vy0) * fr;
    var Vz = (p0.Vz != null) ? ((p0.Vz || 0) + ((p1.Vz || 0) - (p0.Vz || 0)) * fr) : 0;
    var Mz0 = (p0.Mz != null) ? p0.Mz : ((p0.M3 != null) ? p0.M3 : (p0.M || 0));
    var Mz1 = (p1.Mz != null) ? p1.Mz : ((p1.M3 != null) ? p1.M3 : (p1.M || 0));
    var Mz = Mz0 + (Mz1 - Mz0) * fr;
    var My0 = (p0.My != null) ? p0.My : ((p0.M2 != null) ? p0.M2 : 0);
    var My1 = (p1.My != null) ? p1.My : ((p1.M2 != null) ? p1.M2 : 0);
    var My = My0 + (My1 - My0) * fr;
    if (i1 > i0 && fr > 1e-9 && fr < 1 - 1e-9) {
      var dtH = (p1.t || 0) - (p0.t || 0);
      if (dtH > 1e-5) {
        var avgSlope = (Mz1 - Mz0) / dtH;
        var avgV = 0.5 * (Vy0 + Vy1);
        if (Math.abs(Vy1 - Vy0) > 1e-7 && Math.abs(avgSlope - avgV) <= 0.15 * Math.max(Math.abs(Vy0), Math.abs(Vy1), Math.abs(avgSlope), 1)) {
          var u2 = fr * fr, u3 = u2 * fr;
          Mz = (1 - 3 * u2 + 2 * u3) * Mz0 + dtH * (fr - 2 * u2 + u3) * Vy0 +
               (3 * u2 - 2 * u3) * Mz1 + dtH * (-u2 + u3) * Vy1;
        }
      }
    }
    var T = (p0.T != null) ? ((p0.T || 0) + ((p1.T || 0) - (p0.T || 0)) * fr) : 0;
    buf[off] = el.axial || 0;
    buf[off + 1] = Vy;
    buf[off + 2] = Vz;
    buf[off + 3] = My;
    buf[off + 4] = Mz;
    buf[off + 5] = T;
  }

  function sampleMemberIntoBuf(anaObj, mid, x, buf, off) {
    var els = anaObj && anaObj.byMember ? anaObj.byMember[mid] : null;
    if (!els || !els.length) {
      buf[off] = 0; buf[off + 1] = 0; buf[off + 2] = 0; buf[off + 3] = 0; buf[off + 4] = 0; buf[off + 5] = 0;
      return;
    }
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (x >= el.xa - 1e-7 && x <= el.xa + el.Lsub + 1e-7) {
        var t = Math.max(0, Math.min(el.Lsub, x - el.xa));
        sampleElemForcesIntoBuf(el, t, buf, off);
        return;
      }
    }
    buf[off] = 0; buf[off + 1] = 0; buf[off + 2] = 0; buf[off + 3] = 0; buf[off + 4] = 0; buf[off + 5] = 0;
  }

  var _tmpForceBuf = new Float64Array(6);
  function sampleElemForcesAtT(el, t) {
    sampleElemForcesIntoBuf(el, t, _tmpForceBuf, 0);
    return {
      N: _tmpForceBuf[0], V: _tmpForceBuf[1], M: _tmpForceBuf[4],
      Vy: _tmpForceBuf[1], Vz: _tmpForceBuf[2], My: _tmpForceBuf[3], Mz: _tmpForceBuf[4], T: _tmpForceBuf[5]
    };
  }

  function sampleMemberFromAna(anaObj, mid, x) {
    sampleMemberIntoBuf(anaObj, mid, x, _tmpForceBuf, 0);
    return {
      N: _tmpForceBuf[0], V: _tmpForceBuf[1], M: _tmpForceBuf[4],
      Vy: _tmpForceBuf[1], Vz: _tmpForceBuf[2], My: _tmpForceBuf[3], Mz: _tmpForceBuf[4], T: _tmpForceBuf[5]
    };
  }

  // 采样杆件局部横向相对挠度（相对于两端连线，mm；支持 2D/3D 任意空间方向），用于规范挠度校核参考
  // 采用 FrameSolver.evalElemDisp 解析 Hermite + 跨内荷载固端特解，NSUB=1 亦可精确求得跨中挠度
  function sampleMemberMaxRelDeflMm(anaObj, m, nodesMap) {
    if (!anaObj || !anaObj.idx || !anaObj.u || !m) { return 0; }
    var els = anaObj.byMember && anaObj.byMember[m.id];
    if (!els || !els.length) { return 0; }
    var A = nodesMap[m.a], B = nodesMap[m.b];
    if (!A || !B) { return 0; }
    var ay = isFinite(A.z) ? (A.y || 0) : 0, by = isFinite(B.z) ? (B.y || 0) : 0;
    var az = isFinite(A.z) ? A.z : (A.y || 0), bz = isFinite(B.z) ? B.z : (B.y || 0);
    var dx = B.x - A.x, dy = by - ay, dz = bz - az, L = Math.hypot(dx, dy, dz);
    if (L < 1e-9) { return 0; }
    var ex = dx / L, ey = dy / L, ez = dz / L;
    var st = (anaObj.all && anaObj.all.length && anaObj.u.length >= anaObj.all.length * 6 - 1e-9) ? 6 : 3;
    function nodeDisp(gid) {
      if (gid === undefined || gid === null) { return [0, 0, 0]; }
      var ux = anaObj.u[st * gid] || 0;
      var uy = st === 6 ? (anaObj.u[st * gid + 1] || 0) : 0;
      var uz = st === 6 ? (anaObj.u[st * gid + 2] || 0) : (anaObj.u[st * gid + 1] || 0);
      return [ux, uy, uz];
    }
    var dA = nodeDisp(anaObj.idx[m.a]), dB = nodeDisp(anaObj.idx[m.b]);
    var maxRel = 0;
    function checkDisp(xGlobal, dd) {
      var t = xGlobal / L;
      var rx = dd[0] - (dA[0] + (dB[0] - dA[0]) * t);
      var ry = dd[1] - (dA[1] + (dB[1] - dA[1]) * t);
      var rz = dd[2] - (dA[2] + (dB[2] - dA[2]) * t);
      var axial = rx * ex + ry * ey + rz * ez;
      var tx = rx - axial * ex, ty = ry - axial * ey, tz = rz - axial * ez;
      var rel = Math.hypot(tx, ty, tz) * 1000;
      if (rel > maxRel) { maxRel = rel; }
    }
    var solverRef = global.FrameSolver || (typeof require === "function" ? (function () { try { return require("./solver.js"); } catch (e) { return null; } })() : null);
    var canAnalytic = !!(solverRef && typeof solverRef.evalElemDisp === "function");
    var mLoads = (anaObj.memLoads && anaObj.memLoads[m.id]) || null;
    els.forEach(function (el) {
      if (canAnalytic) {
        var nS = Math.max(4, Math.min(12, Math.ceil((el.Lsub / Math.max(L, 1e-6)) * 12)));
        for (var k = 0; k <= nS; k++) {
          var tLoc = el.Lsub * (k / nS);
          checkDisp(el.xa + tLoc, solverRef.evalElemDisp(anaObj, el, tLoc));
        }
        if (mLoads) {
          for (var li = 0; li < mLoads.length; li++) {
            var ld = mLoads[li];
            if (ld && ld.type === "point") {
              var tP = (ld.a || 0) - el.xa;
              if (tP > 1e-6 && tP < el.Lsub - 1e-6) {
                checkDisp(el.xa + tP, solverRef.evalElemDisp(anaObj, el, tP));
              }
            }
          }
        }
      } else {
        [el.a, el.b].forEach(function (gid, idx) {
          checkDisp(idx === 0 ? el.xa : (el.xa + el.Lsub), nodeDisp(gid));
        });
      }
    });
    return maxRel;
  }

  /**
   * 预编译工况与荷载组合系数索引，供全楼批量设计复用，避免为每根杆件重复扫描组合表与分配临时对象。
   */
  function prepareComboContext(caseAnas, combos) {
    var caseKeys = Object.keys(caseAnas || {}).filter(function (k) { return caseAnas[k] && caseAnas[k].ok; });
    var nCases = caseKeys.length;
    var caseList = new Array(nCases);
    for (var i = 0; i < nCases; i++) { caseList[i] = caseAnas[caseKeys[i]]; }
    var ulsDefs = [], slskDefs = [], slsqDefs = [];
    var allCombos = combos || [];
    for (var ci = 0; ci < allCombos.length; ci++) {
      var cb = allCombos[ci];
      if (!cb || cb.enabled === false) { continue; }
      var fac = cb.factors || {};
      var idxs = [], facs = [];
      for (var k = 0; k < nCases; k++) {
        var v = fac[caseKeys[k]];
        if (v) { idxs.push(k); facs.push(v); }
      }
      var def = {
        id: cb.id, name: cb.name, formula: cb.formula, seismic: !!cb.seismic,
        cIdxs: idxs, cFacs: facs
      };
      if (cb.category === "ULS") { ulsDefs.push(def); }
      else if (cb.category === "SLS-k") { slskDefs.push(def); }
      else if (cb.category === "SLS-q") { slsqDefs.push(def); }
    }
    var comboIdRefs = new Array(ulsDefs.length);
    for (var ri = 0; ri < ulsDefs.length; ri++) {
      comboIdRefs[ri] = { comboId: ulsDefs[ri].id };
    }
    return {
      caseKeys: caseKeys,
      caseList: caseList,
      nCases: nCases,
      caseBuf: new Float64Array(Math.max(1, nCases) * 6),
      ulsDefs: ulsDefs,
      slskDefs: slskDefs,
      slsqDefs: slsqDefs,
      comboIdRefs: comboIdRefs,
      ulsVals: new Float64Array(48 * Math.max(1, ulsDefs.length) * 6),
      slsVals: new Float64Array(48 * 4)
    };
  }

  function buildSampleXs(L, extraXs, nSamples) {
    var N = Math.max(12, nSamples || 24);
    var rawXs = [0, 0.25 * L, 0.5 * L, 0.75 * L, L];
    for (var i = 0; i <= N; i++) { rawXs.push(L * i / N); }
    if (extraXs && extraXs.length) {
      for (var ei = 0; ei < extraXs.length; ei++) {
        var ex = extraXs[ei];
        if (isFinite(ex) && ex >= 0 && ex <= L) {
          rawXs.push(Math.max(0, ex - 1e-4));
          rawXs.push(ex);
          rawXs.push(Math.min(L, ex + 1e-4));
        }
      }
    }
    rawXs.sort(function (a, b) { return a - b; });
    var xs = [];
    for (var ri = 0; ri < rawXs.length; ri++) {
      var rx = rawXs[ri];
      if (!xs.length || Math.abs(rx - xs[xs.length - 1]) > 1e-5) { xs.push(rx); }
    }
    return xs;
  }

  /**
   * 零对象分配全组合采样：将单根杆件所有站位 × 全部 ULS 组合内力写入 ctx.ulsVals (Float64Array)
   * 并将 SLS-k / SLS-q 弯矩包络写入 ctx.slsVals，专供全楼设计循环流式复用来彻底消除百万级 GC 垃圾。
   */
  function sampleMemberToBuffers(ctx, mid, L, extraXs, nSamples) {
    var xs = buildSampleXs(L, extraXs, nSamples);
    var nXs = xs.length;
    var caseList = ctx.caseList, nCases = ctx.nCases, buf = ctx.caseBuf;
    var ulsDefs = ctx.ulsDefs, slskDefs = ctx.slskDefs, slsqDefs = ctx.slsqDefs;
    var nUls = ulsDefs.length;
    var needUls = nXs * Math.max(1, nUls) * 6;
    if (!ctx.ulsVals || ctx.ulsVals.length < needUls) {
      ctx.ulsVals = new Float64Array(needUls);
    }
    var needSls = nXs * 4;
    if (!ctx.slsVals || ctx.slsVals.length < needSls) {
      ctx.slsVals = new Float64Array(needSls);
    }
    var ulsVals = ctx.ulsVals;
    var slsVals = ctx.slsVals;

    for (var si = 0; si < nXs; si++) {
      var x = xs[si];
      for (var ci = 0; ci < nCases; ci++) {
        sampleMemberIntoBuf(caseList[ci], mid, x, buf, ci * 6);
      }
      var stBase = si * nUls * 6;
      for (var ui = 0; ui < nUls; ui++) {
        var ud = ulsDefs[ui];
        var idxs = ud.cIdxs, facs = ud.cFacs, nF = idxs.length;
        var Nv = 0, Vy = 0, Vz = 0, My = 0, Mz = 0, Tv = 0;
        for (var fi = 0; fi < nF; fi++) {
          var kFac = facs[fi], off = idxs[fi] * 6;
          Nv += kFac * buf[off];
          Vy += kFac * buf[off + 1];
          Vz += kFac * buf[off + 2];
          My += kFac * buf[off + 3];
          Mz += kFac * buf[off + 4];
          Tv += kFac * buf[off + 5];
        }
        var uOff = stBase + ui * 6;
        ulsVals[uOff]     = Nv;
        ulsVals[uOff + 1] = Vy;
        ulsVals[uOff + 2] = Vz;
        ulsVals[uOff + 3] = My;
        ulsVals[uOff + 4] = Mz;
        ulsVals[uOff + 5] = Tv;
      }
      var MkMax = 0, MkMin = 0, MqMax = 0, MqMin = 0;
      for (var ki = 0; ki < slskDefs.length; ki++) {
        var kd = slskDefs[ki];
        var kIdxs = kd.cIdxs, kFacs = kd.cFacs, kNF = kIdxs.length;
        var mK = 0;
        for (var kf = 0; kf < kNF; kf++) { mK += kFacs[kf] * buf[kIdxs[kf] * 6 + 4]; }
        if (mK > MkMax) { MkMax = mK; }
        if (mK < MkMin) { MkMin = mK; }
      }
      for (var qi = 0; qi < slsqDefs.length; qi++) {
        var qd = slsqDefs[qi];
        var qIdxs = qd.cIdxs, qFacs = qd.cFacs, qNF = qIdxs.length;
        var mQ = 0;
        for (var qf = 0; qf < qNF; qf++) { mQ += qFacs[qf] * buf[qIdxs[qf] * 6 + 4]; }
        if (mQ > MqMax) { MqMax = mQ; }
        if (mQ < MqMin) { MqMin = mQ; }
      }
      var sOff = si * 4;
      slsVals[sOff]     = MkMax;
      slsVals[sOff + 1] = MkMin;
      slsVals[sOff + 2] = MqMax;
      slsVals[sOff + 3] = MqMin;
    }
    return { xs: xs, nSt: nXs, nUls: nUls, ulsVals: ulsVals, slsVals: slsVals };
  }

  /**
   * 为单根杆件生成加密采样站位（默认 25 站，确保包含 0, 0.25L, 0.5L, 0.75L, L 及所有集中力点）
   * opts 可选：{ ctx, omitByCase, compactSLS }
   * 返回：{ xs:[...], stations:[{ x, ratio, zone:"L"|"M"|"R", uls:[...], slsk:[...], slsq:[...], env:{Mmax,Mmin,Vmax,Nmax,Nmin,Tmax,...} }] }
   */
  function sampleMemberCombinations(caseAnas, combos, mid, L, extraXs, nSamples, opts) {
    opts = opts || {};
    var xs = buildSampleXs(L, extraXs, nSamples);

    var ctx = opts.ctx || prepareComboContext(caseAnas, combos);
    var caseKeys = ctx.caseKeys, caseList = ctx.caseList, nCases = ctx.nCases, buf = ctx.caseBuf;
    var ulsDefs = ctx.ulsDefs, slskDefs = ctx.slskDefs, slsqDefs = ctx.slsqDefs;
    var omitByCase = !!opts.omitByCase;
    var compactSLS = !!opts.compactSLS;

    var nXs = xs.length;
    var stations = new Array(nXs);
    for (var si = 0; si < nXs; si++) {
      var x = xs[si];
      var ratio = L > 1e-9 ? x / L : 0;
      // 方案 A：左 [0, 0.25L]，中 [0.25L, 0.75L]，右 [0.75L, L]（边界点归入两端和跨中时在分区筛选时精确处理）
      var zone = ratio <= 0.25 + 1e-7 ? "L" : (ratio >= 0.75 - 1e-7 ? "R" : "M");

      for (var ci = 0; ci < nCases; ci++) {
        sampleMemberIntoBuf(caseList[ci], mid, x, buf, ci * 6);
      }

      var byCase = null;
      if (!omitByCase) {
        byCase = {};
        for (var bi = 0; bi < nCases; bi++) {
          var bo = bi * 6;
          byCase[caseKeys[bi]] = {
            N: buf[bo], V: buf[bo + 1], M: buf[bo + 4],
            Vy: buf[bo + 1], Vz: buf[bo + 2], My: buf[bo + 3], Mz: buf[bo + 4], T: buf[bo + 5]
          };
        }
      }

      // ULS 组合与包络
      var nUls = ulsDefs.length;
      var uls = new Array(nUls);
      var Mmax = -1e18, Mmin = 1e18, Vmax = 0, Vpos = 0, Vneg = 0, Nmax = -1e18, Nmin = 1e18, Tmax = 0;
      var MmaxC = null, MminC = null, VmaxC = null;
      for (var ui = 0; ui < nUls; ui++) {
        var ud = ulsDefs[ui];
        var idxs = ud.cIdxs, facs = ud.cFacs, nF = idxs.length;
        var Nv = 0, Vy = 0, Vz = 0, My = 0, Mz = 0, Tv = 0;
        for (var fi = 0; fi < nF; fi++) {
          var kFac = facs[fi], off = idxs[fi] * 6;
          Nv += kFac * buf[off];
          Vy += kFac * buf[off + 1];
          Vz += kFac * buf[off + 2];
          My += kFac * buf[off + 3];
          Mz += kFac * buf[off + 4];
          Tv += kFac * buf[off + 5];
        }
        var uObj = {
          comboId: ud.id, comboName: ud.name, formula: ud.formula, seismic: ud.seismic,
          N: Nv, V: Vy, M: Mz, Vy: Vy, Vz: Vz, My: My, Mz: Mz, T: Tv
        };
        uls[ui] = uObj;
        if (Mz > Mmax) { Mmax = Mz; MmaxC = uObj; }
        if (Mz < Mmin) { Mmin = Mz; MminC = uObj; }
        var aV = Math.abs(Vy);
        if (aV >= Vmax) { Vmax = aV; VmaxC = uObj; }
        if (Vy > Vpos) { Vpos = Vy; }
        if (Vy < Vneg) { Vneg = Vy; }
        if (Nv > Nmax) { Nmax = Nv; }
        if (Nv < Nmin) { Nmin = Nv; }
        var aT = Math.abs(Tv);
        if (aT > Tmax) { Tmax = aT; }
      }
      if (!nUls) { Mmax = 0; Mmin = 0; Nmax = 0; Nmin = 0; }

      // SLS-k / SLS-q 包络（compactSLS 模式下仅累计标量极值，避免分配无用组合对象）
      var MkMax = 0, MkMin = 0, MqMax = 0, MqMin = 0;
      var slsk = compactSLS ? null : new Array(slskDefs.length);
      var slsq = compactSLS ? null : new Array(slsqDefs.length);
      for (var ki = 0; ki < slskDefs.length; ki++) {
        var kd = slskDefs[ki];
        var kIdxs = kd.cIdxs, kFacs = kd.cFacs, kNF = kIdxs.length;
        if (compactSLS) {
          var mK = 0;
          for (var kf = 0; kf < kNF; kf++) { mK += kFacs[kf] * buf[kIdxs[kf] * 6 + 4]; }
          if (mK > MkMax) { MkMax = mK; }
          if (mK < MkMin) { MkMin = mK; }
        } else {
          var Nk = 0, Vyk = 0, Vzk = 0, Myk = 0, Mzk = 0, Tk = 0;
          for (var kf2 = 0; kf2 < kNF; kf2++) {
            var kFac2 = kFacs[kf2], offK = kIdxs[kf2] * 6;
            Nk += kFac2 * buf[offK]; Vyk += kFac2 * buf[offK + 1]; Vzk += kFac2 * buf[offK + 2];
            Myk += kFac2 * buf[offK + 3]; Mzk += kFac2 * buf[offK + 4]; Tk += kFac2 * buf[offK + 5];
          }
          slsk[ki] = { comboId: kd.id, comboName: kd.name, formula: kd.formula, seismic: kd.seismic, N: Nk, V: Vyk, M: Mzk, Vy: Vyk, Vz: Vzk, My: Myk, Mz: Mzk, T: Tk };
          if (Mzk > MkMax) { MkMax = Mzk; }
          if (Mzk < MkMin) { MkMin = Mzk; }
        }
      }
      for (var qi = 0; qi < slsqDefs.length; qi++) {
        var qd = slsqDefs[qi];
        var qIdxs = qd.cIdxs, qFacs = qd.cFacs, qNF = qIdxs.length;
        if (compactSLS) {
          var mQ = 0;
          for (var qf = 0; qf < qNF; qf++) { mQ += qFacs[qf] * buf[qIdxs[qf] * 6 + 4]; }
          if (mQ > MqMax) { MqMax = mQ; }
          if (mQ < MqMin) { MqMin = mQ; }
        } else {
          var Nq = 0, Vyq = 0, Vzq = 0, Myq = 0, Mzq = 0, Tq = 0;
          for (var qf2 = 0; qf2 < qNF; qf2++) {
            var qFac2 = qFacs[qf2], offQ = qIdxs[qf2] * 6;
            Nq += qFac2 * buf[offQ]; Vyq += qFac2 * buf[offQ + 1]; Vzq += qFac2 * buf[offQ + 2];
            Myq += qFac2 * buf[offQ + 3]; Mzq += qFac2 * buf[offQ + 4]; Tq += qFac2 * buf[offQ + 5];
          }
          slsq[qi] = { comboId: qd.id, comboName: qd.name, formula: qd.formula, seismic: qd.seismic, N: Nq, V: Vyq, M: Mzq, Vy: Vyq, Vz: Vzq, My: Myq, Mz: Mzq, T: Tq };
          if (Mzq > MqMax) { MqMax = Mzq; }
          if (Mzq < MqMin) { MqMin = Mzq; }
        }
      }

      var stObj = {
        x: x, ratio: ratio, zone: zone,
        uls: uls,
        env: {
          Mmax: Mmax, Mmin: Mmin, MmaxCombo: MmaxC, MminCombo: MminC,
          Vmax: Vmax, Vpos: Vpos, Vneg: Vneg, VmaxCombo: VmaxC,
          Nmax: Nmax, Nmin: Nmin, Tmax: Tmax,
          MkMax: MkMax, MkMin: MkMin, MqMax: MqMax, MqMin: MqMin
        }
      };
      if (!omitByCase) { stObj.byCase = byCase; }
      if (!compactSLS) { stObj.slsk = slsk; stObj.slsq = slsq; }
      stations[si] = stObj;
    }

    return { xs: xs, stations: stations };
  }

  var api = {
    CASE_ORDER: CASE_ORDER,
    PORTAL_EXTRA_CASES: PORTAL_EXTRA_CASES,
    SNOW_CASE_IDS: SNOW_CASE_IDS,
    DIR_WIND_IDS: DIR_WIND_IDS,
    CRANE_CASE_IDS: CRANE_CASE_IDS,
    CRANE_VERT_IDS: CRANE_VERT_IDS,
    CRANE_LAT_IDS: CRANE_LAT_IDS,
    STANDARD_CASES: STANDARD_CASES,
    emptyBucket: emptyBucket,
    createEmptyStore: createEmptyStore,
    normalizeStore: normalizeStore,
    countCaseItems: countCaseItems,
    hasCaseLoads: hasCaseLoads,
    activeCaseIds: activeCaseIds,
    listDisplayCaseIds: listDisplayCaseIds,
    applySelfWeightToBucket: applySelfWeightToBucket,
    inspectFreeSlabSupports: inspectFreeSlabSupports,
    distributeFreeSlabsToBucket: distributeFreeSlabsToBucket,
    windHeightFactor: windHeightFactor,
    generateWindLoads: generateWindLoads,
    setAutoWindBucket: setAutoWindBucket,
    clearAutoWindBucket: clearAutoWindBucket,
    inspectWindSources: inspectWindSources,
    buildLiveLoadPatterns: buildLiveLoadPatterns,
    solveConstructionStages: solveConstructionStages,
    formatComboFormula: formatComboFormula,
    generateCombos: generateCombos,
    solveAllCases: solveAllCases,
    solveAllCasesAsync: solveAllCasesAsync,
    combineAnas: combineAnas,
    combineDisplacements: combineDisplacements,
    prepareComboContext: prepareComboContext,
    sampleMemberToBuffers: sampleMemberToBuffers,
    sampleMemberFromAna: sampleMemberFromAna,
    sampleMemberMaxRelDeflMm: sampleMemberMaxRelDeflMm,
    sampleMemberCombinations: sampleMemberCombinations
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameLoadCases = api;
})(typeof window !== "undefined" ? window : globalThis);
