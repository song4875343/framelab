/* ============================================================================
 * FrameLab 异形筏板非结构化有限元网格划分引擎 (raft_mesher.js)
 * ============================================================================
 * 参考 ANSYS Mechanical (Quad Dominant / All-Quad Paving) 与
 * Abaqus CAE (Advancing-Front Quad-Dominated + Smart Laplacian Smoothing)
 * 的工业级 2D 平面域网格生成管线，专为异形筏板基础设计：
 *
 *   Stage 1: PSLG 几何清理、洞口/地基梁/分区边界交点自动打断、分级边界布种
 *   Stage 2: 前沿推进边界层布点 (Advancing-Front Boundary Layer) + 主方向正交内部布点
 *   Stage 3: 约束 Delaunay 三角剖分 (CDT) + 约束边翻转恢复 + 精确内外域剔除 + 质量加密
 *   Stage 4: 四边形重组 (Quad-Dominant 贪心+增广路匹配 / All-Quad 拓扑中点全四分 / Pure-Tri)
 *   Stage 5: 质量保护型智能光顺 (Winslow/Smart-Laplacian Smoothing，保证零翻转)
 *   Stage 6: 精确质心-边中点从属面积 (Winkler 弹簧面积严格守恒) 与 ANSYS 风格质量评估
 *
 * 重要单元兼容性说明（已结合 solver.js / raft_model.js / raft_ui.js 实测验证）：
 *   - 绝不输出退化四边形 [n0, n1, n2, n2]（会导致 solver.js 中 shell6LocalQ4 雅可比奇异/NaN）
 *   - "quad-dominant" 模式输出高质量凸四边形 (4节点) + 少量原生三角形 (3节点)
 *   - "all-quad" 模式输出 100% 严格凸四边形 (4节点)，无三角形、无挂点 (T-junction)
 *   - 兼容浏览器全局 window.RaftMesher 与 Node.js CommonJS require("./raft_mesher.js")
 * ========================================================================== */
(function (global) {
  "use strict";

  var VERSION = "1.0.0";
  var EPS = 1e-9;

  /* ================= 1. 基础几何与数值工具 ================= */

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round3(v) { return Math.round(v * 1000) / 1000; }
  function round4(v) { return Math.round(v * 10000) / 10000; }

  function dist2(ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    return dx * dx + dy * dy;
  }
  function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }

  // 2D 叉积 (b - a) × (c - a) > 0 表示逆时针 (CCW)
  function orient2d(ax, ay, bx, by, cx, cy) {
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  }

  function polySignedArea(pts) {
    var s = 0, n = pts ? pts.length : 0;
    for (var i = 0; i < n; i++) {
      var j = (i + 1) % n;
      s += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
    }
    return 0.5 * s;
  }

  function ensureOrientation(pts, ccw) {
    if (!pts || pts.length < 3) { return []; }
    var a = polySignedArea(pts);
    var out = pts.map(function (p) { return [Number(p[0]), Number(p[1])]; });
    if ((ccw && a < 0) || (!ccw && a > 0)) { out.reverse(); }
    return out;
  }

  // 清理多边形：去除重复点、退化短边与共线冗余顶点
  function cleanPolygon(pts, tol) {
    tol = tol || 1e-4;
    if (!pts || pts.length < 3) { return []; }
    var tmp = [];
    for (var i = 0; i < pts.length; i++) {
      var p = [Number(pts[i][0]), Number(pts[i][1])];
      if (!isFinite(p[0]) || !isFinite(p[1])) { continue; }
      if (!tmp.length || dist(tmp[tmp.length - 1][0], tmp[tmp.length - 1][1], p[0], p[1]) > tol) {
        tmp.push(p);
      }
    }
    while (tmp.length > 1 && dist(tmp[0][0], tmp[0][1], tmp[tmp.length - 1][0], tmp[tmp.length - 1][1]) <= tol) {
      tmp.pop();
    }
    if (tmp.length < 3) { return []; }
    // 剔除严格共线点
    var out = [];
    var n = tmp.length;
    for (var k = 0; k < n; k++) {
      var prev = tmp[(k - 1 + n) % n];
      var curr = tmp[k];
      var next = tmp[(k + 1) % n];
      var L1 = dist(prev[0], prev[1], curr[0], curr[1]);
      var L2 = dist(curr[0], curr[1], next[0], next[1]);
      if (L1 < tol || L2 < tol) { continue; }
      var cr = Math.abs(orient2d(prev[0], prev[1], curr[0], curr[1], next[0], next[1]));
      if (cr <= tol * (L1 + L2) * 0.05) { continue; }
      out.push(curr);
    }
    return out.length >= 3 ? out : tmp;
  }

  function pointToSegDist2(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var l2 = dx * dx + dy * dy;
    if (l2 < 1e-18) { return dist2(px, py, ax, ay); }
    var t = clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1);
    var qx = ax + t * dx, qy = ay + t * dy;
    return dist2(px, py, qx, qy);
  }

  function pointOnSegment(px, py, ax, ay, bx, by, tol) {
    tol = tol || 1e-4;
    return pointToSegDist2(px, py, ax, ay, bx, by) <= tol * tol;
  }

  function pointInPoly(px, py, pts, includeBoundary, tol) {
    if (!pts || pts.length < 3) { return false; }
    tol = tol || 1e-4;
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1];
      var xj = pts[j][0], yj = pts[j][1];
      if (pointOnSegment(px, py, xj, yj, xi, yi, tol)) {
        return includeBoundary !== false;
      }
      var intersect = ((yi > py) !== (yj > py)) &&
        (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-18) + xi);
      if (intersect) { inside = !inside; }
    }
    return inside;
  }

  function pointInDomain(px, py, outer, holes, includeBoundary, tol) {
    if (!pointInPoly(px, py, outer, includeBoundary, tol)) { return false; }
    for (var h = 0; h < holes.length; h++) {
      if (pointInPoly(px, py, holes[h], false, tol)) { return false; }
    }
    return true;
  }

  // 线段相交检测（返回参数 t1, t2 与交点）
  function segIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
    var rX = bx - ax, rY = by - ay;
    var sX = dx - cx, sY = dy - cy;
    var denom = rX * sY - rY * sX;
    if (Math.abs(denom) < 1e-12) { return null; }
    var qpX = cx - ax, qpY = cy - ay;
    var t = (qpX * sY - qpY * sX) / denom;
    var u = (qpX * rY - qpY * rX) / denom;
    if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
      return {
        t: clamp(t, 0, 1),
        u: clamp(u, 0, 1),
        x: ax + clamp(t, 0, 1) * rX,
        y: ay + clamp(t, 0, 1) * rY
      };
    }
    return null;
  }

  // 严格内部相交（不含共享端点）
  function segmentsProperlyIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
    var o1 = orient2d(ax, ay, bx, by, cx, cy);
    var o2 = orient2d(ax, ay, bx, by, dx, dy);
    var o3 = orient2d(cx, cy, dx, dy, ax, ay);
    var o4 = orient2d(cx, cy, dx, dy, bx, by);
    return (o1 * o2 < -1e-12) && (o3 * o4 < -1e-12);
  }

  /* ================= 2. 单元质量评估（对标 ANSYS / Abaqus） ================= */

  function angleBetween(ux, uy, vx, vy) {
    var lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu < 1e-12 || lv < 1e-12) { return 0; }
    var cosA = clamp((ux * vx + uy * vy) / (lu * lv), -1, 1);
    return Math.acos(cosA) * (180 / Math.PI);
  }

  /**
   * 评估 3 节点三角形或 4 节点四边形的有限元质量指标
   * @param {Array<Array<number>>} pts 顶点坐标 [[x,y], ...]（要求 CCW 有序）
   */
  function evaluateElementQuality(pts) {
    var nn = pts.length;
    var area = polySignedArea(pts);
    var minAng = 180, maxAng = 0;
    var minEdge = Infinity, maxEdge = 0;
    var minJac = Infinity;
    var convex = area > 1e-12;

    for (var i = 0; i < nn; i++) {
      var prev = pts[(i - 1 + nn) % nn];
      var curr = pts[i];
      var next = pts[(i + 1) % nn];
      var e1x = next[0] - curr[0], e1y = next[1] - curr[1];
      var e2x = prev[0] - curr[0], e2y = prev[1] - curr[1];
      var l1 = Math.hypot(e1x, e1y), l2 = Math.hypot(e2x, e2y);
      if (l1 < minEdge) { minEdge = l1; }
      if (l1 > maxEdge) { maxEdge = l1; }
      var cr = e1x * e2y - e1y * e2x; // CCW 凸角应 > 0
      if (cr <= 1e-12) { convex = false; }
      var sj = (l1 > 1e-12 && l2 > 1e-12) ? (cr / (l1 * l2)) : -1;
      if (sj < minJac) { minJac = sj; }
      var ang = angleBetween(e1x, e1y, e2x, e2y);
      if (cr < 0) { ang = 360 - ang; }
      if (ang < minAng) { minAng = ang; }
      if (ang > maxAng) { maxAng = ang; }
    }

    // 对 Q4 额外校核 2x2 Gauss 积分点雅可比符号（直接对应 solver.js shell6LocalQ4）
    var gaussMinDet = area;
    if (nn === 4) {
      var g = 1 / Math.sqrt(3);
      var gps = [[-g, -g], [g, -g], [g, g], [-g, g], [0, 0]];
      gaussMinDet = Infinity;
      for (var k = 0; k < gps.length; k++) {
        var xi = gps[k][0], et = gps[k][1];
        var dNxi = [-(1 - et) / 4, (1 - et) / 4, (1 + et) / 4, -(1 + et) / 4];
        var dNet = [-(1 - xi) / 4, -(1 + xi) / 4, (1 + xi) / 4, (1 - xi) / 4];
        var j00 = 0, j01 = 0, j10 = 0, j11 = 0;
        for (var a = 0; a < 4; a++) {
          j00 += dNxi[a] * pts[a][0]; j01 += dNxi[a] * pts[a][1];
          j10 += dNet[a] * pts[a][0]; j11 += dNet[a] * pts[a][1];
        }
        var det = j00 * j11 - j01 * j10;
        if (det < gaussMinDet) { gaussMinDet = det; }
      }
      if (gaussMinDet <= 1e-12) { convex = false; }
    }

    var aspect = minEdge > 1e-12 ? (maxEdge / minEdge) : 999;
    var idealAng = nn === 4 ? 90 : 60;
    var skew = Math.max(
      (maxAng - idealAng) / (180 - idealAng),
      (idealAng - minAng) / idealAng
    );
    skew = clamp(skew, 0, 1);

    // 综合质量分 [0, 1]（1 为理想正方形/正三角形）
    var score = 0;
    if (convex && minJac > 0) {
      var jNorm = nn === 4 ? minJac : (minJac / 0.8660254);
      score = clamp(0.50 * clamp(jNorm, 0, 1) + 0.35 * (1 - skew) + 0.15 * clamp(1 / Math.max(1, aspect), 0, 1), 0, 1);
    }

    return {
      valid: convex && minJac > 1e-6 && gaussMinDet > 1e-12,
      convex: convex,
      area: Math.abs(area),
      signedArea: area,
      scaledJacobian: nn === 4 ? minJac : (minJac / 0.8660254),
      gaussMinDet: gaussMinDet,
      minAngle: minAng,
      maxAngle: maxAng,
      aspect: aspect,
      skewness: skew,
      score: score
    };
  }

  /* ================= 3. 空间哈希顶点管理器 ================= */

  function PointRegistry(tol) {
    this.tol = tol || 1e-4;
    this.cell = Math.max(this.tol * 4, 1e-3);
    this.pts = [];      // { x, y, fixed, tag }
    this.grid = {};     // "gx,gy" -> [idx, ...]
  }

  PointRegistry.prototype.findNear = function (x, y, customTol) {
    var t = customTol != null ? customTol : this.tol;
    var t2 = t * t;
    var best = -1, bestD2 = t2;
    var r = Math.max(1, Math.ceil(t / this.cell));
    var span = 2 * r + 1;
    if (span * span > this.pts.length + 16) {
      for (var ii = 0; ii < this.pts.length; ii++) {
        var pi = this.pts[ii];
        var d2i = dist2(x, y, pi.x, pi.y);
        if (d2i <= bestD2) { bestD2 = d2i; best = ii; }
      }
      return best;
    }
    var gx = Math.floor(x / this.cell);
    var gy = Math.floor(y / this.cell);
    for (var dx = -r; dx <= r; dx++) {
      for (var dy = -r; dy <= r; dy++) {
        var arr = this.grid[(gx + dx) + "," + (gy + dy)];
        if (!arr) { continue; }
        for (var i = 0; i < arr.length; i++) {
          var idx = arr[i];
          var p = this.pts[idx];
          var d2 = dist2(x, y, p.x, p.y);
          if (d2 <= bestD2) { bestD2 = d2; best = idx; }
        }
      }
    }
    return best;
  };

  PointRegistry.prototype.add = function (x, y, fixed, tag, customTol) {
    var existing = this.findNear(x, y, customTol);
    if (existing >= 0) {
      if (fixed) { this.pts[existing].fixed = true; }
      if (tag && !this.pts[existing].tag) { this.pts[existing].tag = tag; }
      return existing;
    }
    var idx = this.pts.length;
    this.pts.push({ x: x, y: y, fixed: !!fixed, tag: tag || "" });
    var gx = Math.floor(x / this.cell);
    var gy = Math.floor(y / this.cell);
    var key = gx + "," + gy;
    if (!this.grid[key]) { this.grid[key] = []; }
    this.grid[key].push(idx);
    return idx;
  };

  /* ================= 4. Stage 1: PSLG 规范化与边界布种 ================= */

  function edgeKey(a, b) { return a < b ? (a + "_" + b) : (b + "_" + a); }

  function buildPSLG(outer, holes, hardPoints, hardSegments, targetSize, tol) {
    var reg = new PointRegistry(tol);
    var rawSegs = []; // { a, b, kind: "outer"|"hole"|"hard" }

    function addLoop(poly, kind) {
      var ids = poly.map(function (p) { return reg.add(p[0], p[1], true, kind); });
      for (var i = 0; i < ids.length; i++) {
        var a = ids[i], b = ids[(i + 1) % ids.length];
        if (a !== b) { rawSegs.push({ a: a, b: b, kind: kind }); }
      }
    }

    addLoop(outer, "outer");
    holes.forEach(function (h) { addLoop(h, "hole"); });

    // 添加硬点（柱/墙/桩/集中荷载点），仅保留在域内或边界上的点
    var hardPtIds = [];
    (hardPoints || []).forEach(function (hp) {
      var hx = Number(hp[0]), hy = Number(hp[1]);
      if (!isFinite(hx) || !isFinite(hy)) { return; }
      if (pointInDomain(hx, hy, outer, holes, true, tol * 5)) {
        var id = reg.add(hx, hy, true, "hardPt");
        hardPtIds.push(id);
      }
    });

    // 添加硬约束线段（地基梁、变厚区/基床分区边界等）
    (hardSegments || []).forEach(function (hs) {
      if (!hs || hs.length < 2) { return; }
      var ax = Number(hs[0][0]), ay = Number(hs[0][1]);
      var bx = Number(hs[1][0]), by = Number(hs[1][1]);
      if (!isFinite(ax) || !isFinite(ay) || !isFinite(bx) || !isFinite(by)) { return; }
      if (dist(ax, ay, bx, by) < tol * 2) { return; }
      // 收集线段与外边界/洞口的所有交点，并裁剪保留域内子段
      var ts = [0, 1];
      var allLoops = [outer].concat(holes);
      for (var li = 0; li < allLoops.length; li++) {
        var lp = allLoops[li];
        for (var ei = 0; ei < lp.length; ei++) {
          var p0 = lp[ei], p1 = lp[(ei + 1) % lp.length];
          var hit = segIntersect(ax, ay, bx, by, p0[0], p0[1], p1[0], p1[1]);
          if (hit) { ts.push(hit.t); }
        }
      }
      ts.sort(function (u, v) { return u - v; });
      var uniqT = [ts[0]];
      for (var ti = 1; ti < ts.length; ti++) {
        if (ts[ti] - uniqT[uniqT.length - 1] > 1e-5) { uniqT.push(ts[ti]); }
      }
      for (var si = 0; si < uniqT.length - 1; si++) {
        var t0 = uniqT[si], t1 = uniqT[si + 1];
        var tm = 0.5 * (t0 + t1);
        var mx = ax + tm * (bx - ax), my = ay + tm * (by - ay);
        if (pointInDomain(mx, my, outer, holes, true, tol * 2)) {
          var idA = reg.add(ax + t0 * (bx - ax), ay + t0 * (by - ay), true, "hardSeg");
          var idB = reg.add(ax + t1 * (bx - ax), ay + t1 * (by - ay), true, "hardSeg");
          if (idA !== idB) { rawSegs.push({ a: idA, b: idB, kind: "hard" }); }
        }
      }
    });

    // 1.2 PSLG 自相交打断 + T 型连接点打断
    var segSplits = rawSegs.map(function () { return [0, 1]; });
    for (var i = 0; i < rawSegs.length; i++) {
      var s1 = rawSegs[i];
      var p1a = reg.pts[s1.a], p1b = reg.pts[s1.b];
      var L1 = dist(p1a.x, p1a.y, p1b.x, p1b.y);
      if (L1 < tol) { continue; }
      // 检查所有已注册顶点是否落在该线段上
      for (var vi = 0; vi < reg.pts.length; vi++) {
        if (vi === s1.a || vi === s1.b) { continue; }
        var vp = reg.pts[vi];
        if (pointOnSegment(vp.x, vp.y, p1a.x, p1a.y, p1b.x, p1b.y, tol * 2)) {
          var tv = ((vp.x - p1a.x) * (p1b.x - p1a.x) + (vp.y - p1a.y) * (p1b.y - p1a.y)) / (L1 * L1);
          if (tv > 1e-5 && tv < 1 - 1e-5) { segSplits[i].push(tv); }
        }
      }
      // 检查与其他线段的交点
      for (var j = i + 1; j < rawSegs.length; j++) {
        var s2 = rawSegs[j];
        if (s1.a === s2.a || s1.a === s2.b || s1.b === s2.a || s1.b === s2.b) { continue; }
        var p2a = reg.pts[s2.a], p2b = reg.pts[s2.b];
        var inter = segIntersect(p1a.x, p1a.y, p1b.x, p1b.y, p2a.x, p2a.y, p2b.x, p2b.y);
        if (inter) {
          reg.add(inter.x, inter.y, true, "inter");
          if (inter.t > 1e-5 && inter.t < 1 - 1e-5) { segSplits[i].push(inter.t); }
          if (inter.u > 1e-5 && inter.u < 1 - 1e-5) { segSplits[j].push(inter.u); }
        }
      }
    }

    // 生成去重后的基础约束段
    var baseSegMap = {};
    var baseSegs = [];
    for (var si2 = 0; si2 < rawSegs.length; si2++) {
      var rs = rawSegs[si2];
      var pa = reg.pts[rs.a], pb = reg.pts[rs.b];
      var arrT = segSplits[si2].sort(function (u, v) { return u - v; });
      var cleanT = [arrT[0]];
      for (var k = 1; k < arrT.length; k++) {
        if (arrT[k] - cleanT[cleanT.length - 1] > 1e-5) { cleanT.push(arrT[k]); }
      }
      for (var m = 0; m < cleanT.length - 1; m++) {
        var x0 = pa.x + cleanT[m] * (pb.x - pa.x);
        var y0 = pa.y + cleanT[m] * (pb.y - pa.y);
        var x1 = pa.x + cleanT[m + 1] * (pb.x - pa.x);
        var y1 = pa.y + cleanT[m + 1] * (pb.y - pa.y);
        var ia = reg.add(x0, y0, true, rs.kind);
        var ib = reg.add(x1, y1, true, rs.kind);
        if (ia === ib) { continue; }
        var ek = edgeKey(ia, ib);
        if (!baseSegMap[ek]) {
          baseSegMap[ek] = rs.kind;
          baseSegs.push({ a: ia, b: ib, kind: rs.kind });
        }
      }
    }

    // 1.3 边界与约束线段布种（Seeding）
    var seededSegs = [];
    var constraintSet = {};
    for (var bi = 0; bi < baseSegs.length; bi++) {
      var bs = baseSegs[bi];
      var pA = reg.pts[bs.a], pB = reg.pts[bs.b];
      var len = dist(pA.x, pA.y, pB.x, pB.y);
      var nSub = Math.max(1, Math.round(len / targetSize));
      if (len > targetSize * 1.25 && nSub === 1) { nSub = 2; }
      var prevId = bs.a;
      for (var s = 1; s <= nSub; s++) {
        var idNext = (s === nSub) ? bs.b
          : reg.add(pA.x + (pB.x - pA.x) * (s / nSub), pA.y + (pB.y - pA.y) * (s / nSub), true, bs.kind);
        if (idNext !== prevId) {
          var sk = edgeKey(prevId, idNext);
          if (!constraintSet[sk]) {
            constraintSet[sk] = bs.kind;
            seededSegs.push({ a: prevId, b: idNext, kind: bs.kind });
          }
          prevId = idNext;
        }
      }
    }

    return {
      reg: reg,
      segments: seededSegs,
      constraintSet: constraintSet,
      hardPtIds: hardPtIds
    };
  }

  /* ================= 5. Stage 2: 前沿推进边界层 + 内部正交布点 ================= */

  function dominantEdgeAngle(outer) {
    // 找最长直边方向（对标 Abaqus 自动主方向对齐）
    var bestLen = 0, bestAng = 0;
    for (var i = 0; i < outer.length; i++) {
      var p0 = outer[i], p1 = outer[(i + 1) % outer.length];
      var dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      var L = Math.hypot(dx, dy);
      if (L > bestLen) { bestLen = L; bestAng = Math.atan2(dy, dx); }
    }
    // 若接近轴对齐（< 2°），强制归零保持正交美感
    var deg = Math.abs((bestAng * 180 / Math.PI) % 90);
    if (deg < 2 || Math.abs(deg - 90) < 2) { return 0; }
    return bestAng;
  }

  function minDistToSegments(px, py, pts, segs) {
    var best2 = Infinity;
    for (var i = 0; i < segs.length; i++) {
      var a = pts[segs[i].a], b = pts[segs[i].b];
      var d2 = pointToSegDist2(px, py, a.x, a.y, b.x, b.y);
      if (d2 < best2) { best2 = d2; }
    }
    return Math.sqrt(best2);
  }

  function seedInteriorPoints(pslg, outer, holes, h, opts) {
    var reg = pslg.reg;
    var segs = pslg.segments;
    var nLayers = opts.boundaryLayers != null ? opts.boundaryLayers : 1;
    var minSegClear = h * 0.56;
    var minPtClear = h * 0.62;
    var maxNodes = opts.maxNodes || 4000;

    // 2.1 前沿推进边界层（Advancing-Front Boundary Layer）
    // 沿外边界与洞口内法线方向偏置 1 层，使斜边/曲边处生成与边界正交的高质量四边形
    if (nLayers > 0) {
      var layerOffset = h * 0.88;
      for (var i = 0; i < segs.length; i++) {
        if (reg.pts.length >= maxNodes) { break; }
        var s = segs[i];
        if (s.kind !== "outer" && s.kind !== "hole") { continue; }
        var pA = reg.pts[s.a], pB = reg.pts[s.b];
        var dx = pB.x - pA.x, dy = pB.y - pA.y;
        var L = Math.hypot(dx, dy);
        if (L < h * 0.35) { continue; }
        // outer 是 CCW，内法线为 (-dy/L, dx/L)；hole 是 CW，外侧(即板内)法线同样为 (-dy/L, dx/L)
        var nx = -dy / L, ny = dx / L;
        var mx = 0.5 * (pA.x + pB.x) + nx * layerOffset;
        var my = 0.5 * (pA.y + pB.y) + ny * layerOffset;
        if (!pointInDomain(mx, my, outer, holes, false, 1e-4)) { continue; }
        if (minDistToSegments(mx, my, reg.pts, segs) < minSegClear) { continue; }
        if (reg.findNear(mx, my, minPtClear) >= 0) { continue; }
        reg.add(mx, my, false, "bl");
      }
    }

    // 2.2 主方向正交网格内部布点（保证大面积区域生成接近正方形的优质 Q4）
    var ang = dominantEdgeAngle(outer);
    var cosA = Math.cos(ang), sinA = Math.sin(ang);
    var minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (var k = 0; k < outer.length; k++) {
      var u = outer[k][0] * cosA + outer[k][1] * sinA;
      var v = -outer[k][0] * sinA + outer[k][1] * cosA;
      if (u < minU) { minU = u; } if (u > maxU) { maxU = u; }
      if (v < minV) { minV = v; } if (v > maxV) { maxV = v; }
    }
    var nU = Math.max(1, Math.round((maxU - minU) / h));
    var nV = Math.max(1, Math.round((maxV - minV) / h));
    var du = (maxU - minU) / nU;
    var dv = (maxV - minV) / nV;

    for (var iv = 1; iv < nV; iv++) {
      var vv = minV + iv * dv;
      for (var iu = 1; iu < nU; iu++) {
        if (reg.pts.length >= maxNodes) { return; }
        var uu = minU + iu * du;
        var wx = uu * cosA - vv * sinA;
        var wy = uu * sinA + vv * cosA;
        if (!pointInDomain(wx, wy, outer, holes, false, 1e-4)) { continue; }
        if (minDistToSegments(wx, wy, reg.pts, segs) < minSegClear) { continue; }
        if (reg.findNear(wx, wy, minPtClear) >= 0) { continue; }
        reg.add(wx, wy, false, "int");
      }
    }
  }

  /* ================= 6. Stage 3: 约束 Delaunay 三角剖分 (CDT) ================= */

  function circumcircle(ax, ay, bx, by, cx, cy) {
    var d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-18) { return null; }
    var a2 = ax * ax + ay * ay;
    var b2 = bx * bx + by * by;
    var c2 = cx * cx + cy * cy;
    var ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
    var uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
    var r2 = dist2(ux, uy, ax, ay);
    return { x: ux, y: uy, r2: r2 };
  }

  // Bowyer-Watson 2D Delaunay 三角剖分
  function delaunayTriangulate(pts) {
    var n = pts.length;
    if (n < 3) { return []; }
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (var i = 0; i < n; i++) {
      if (pts[i].x < minX) { minX = pts[i].x; }
      if (pts[i].x > maxX) { maxX = pts[i].x; }
      if (pts[i].y < minY) { minY = pts[i].y; }
      if (pts[i].y > maxY) { maxY = pts[i].y; }
    }
    var dx = Math.max(1, maxX - minX), dy = Math.max(1, maxY - minY);
    var dMax = Math.max(dx, dy) * 20;
    var midX = 0.5 * (minX + maxX), midY = 0.5 * (minY + maxY);

    // 超级三角形 3 个虚拟顶点
    var st0 = n, st1 = n + 1, st2 = n + 2;
    var workPts = pts.slice();
    workPts.push(
      { x: midX - 2 * dMax, y: midY - dMax },
      { x: midX + 2 * dMax, y: midY - dMax },
      { x: midX, y: midY + 2 * dMax }
    );

    function makeTri(a, b, c) {
      var pa = workPts[a], pb = workPts[b], pc = workPts[c];
      if (orient2d(pa.x, pa.y, pb.x, pb.y, pc.x, pc.y) < 0) {
        var tmp = b; b = c; c = tmp;
        pb = workPts[b]; pc = workPts[c];
      }
      var cc = circumcircle(pa.x, pa.y, pb.x, pb.y, pc.x, pc.y);
      return { a: a, b: b, c: c, cc: cc };
    }

    var tris = [makeTri(st0, st1, st2)];

    // 按 X 坐标排序插入以提升局部性与速度
    var order = [];
    for (var oi = 0; oi < n; oi++) { order.push(oi); }
    order.sort(function (u, v) { return (pts[u].x - pts[v].x) || (pts[u].y - pts[v].y); });

    for (var k = 0; k < n; k++) {
      var pi = order[k];
      var px = workPts[pi].x, py = workPts[pi].y;
      var bad = [];
      var good = [];
      for (var ti = 0; ti < tris.length; ti++) {
        var t = tris[ti];
        if (t.cc && dist2(px, py, t.cc.x, t.cc.y) <= t.cc.r2 * (1 + 1e-10)) {
          bad.push(t);
        } else {
          good.push(t);
        }
      }
      // 收集空腔边界边（仅出现一次的边）
      var edgeCount = {};
      var edges = [];
      function addEdge(u, v) {
        var ek = edgeKey(u, v);
        if (!edgeCount[ek]) { edgeCount[ek] = { count: 1, u: u, v: v }; edges.push(ek); }
        else { edgeCount[ek].count++; }
      }
      for (var bi = 0; bi < bad.length; bi++) {
        var bt = bad[bi];
        addEdge(bt.a, bt.b);
        addEdge(bt.b, bt.c);
        addEdge(bt.c, bt.a);
      }
      for (var ei = 0; ei < edges.length; ei++) {
        var rec = edgeCount[edges[ei]];
        if (rec.count === 1) {
          good.push(makeTri(rec.u, rec.v, pi));
        }
      }
      tris = good;
    }

    // 移除包含超级三角形顶点的三角形
    var out = [];
    for (var fi = 0; fi < tris.length; fi++) {
      var ft = tris[fi];
      if (ft.a >= n || ft.b >= n || ft.c >= n) { continue; }
      var pa = pts[ft.a], pb = pts[ft.b], pc = pts[ft.c];
      if (Math.abs(orient2d(pa.x, pa.y, pb.x, pb.y, pc.x, pc.y)) > 1e-12) {
        out.push([ft.a, ft.b, ft.c]);
      }
    }
    return out;
  }

  // 约束边恢复（Edge Flipping Recovery）
  function enforceConstrainedEdges(pts, tris, segs) {
    function buildEdgeMap() {
      var map = {};
      for (var ti = 0; ti < tris.length; ti++) {
        var t = tris[ti];
        if (!t) { continue; }
        for (var e = 0; e < 3; e++) {
          var u = t[e], v = t[(e + 1) % 3];
          var ek = edgeKey(u, v);
          if (!map[ek]) { map[ek] = []; }
          map[ek].push(ti);
        }
      }
      return map;
    }

    var edgeMap = buildEdgeMap();

    for (var si = 0; si < segs.length; si++) {
      var u0 = segs[si].a, v0 = segs[si].b;
      if (u0 === v0) { continue; }
      if (edgeMap[edgeKey(u0, v0)]) { continue; }

      var pU = pts[u0], pV = pts[v0];
      // 找到所有与约束边 (u0, v0) 严格内部相交的三角网边
      var crossing = [];
      var keys = Object.keys(edgeMap);
      for (var ki = 0; ki < keys.length; ki++) {
        var ek = keys[ki];
        var adj = edgeMap[ek];
        if (!adj || adj.length !== 2) { continue; }
        var tA = tris[adj[0]], tB = tris[adj[1]];
        if (!tA || !tB) { continue; }
        // 找出共享边 (ea, eb)
        var shared = [];
        for (var ia = 0; ia < 3; ia++) {
          if (tB.indexOf(tA[ia]) >= 0) { shared.push(tA[ia]); }
        }
        if (shared.length !== 2) { continue; }
        var ea = shared[0], eb = shared[1];
        if (ea === u0 || ea === v0 || eb === u0 || eb === v0) { continue; }
        var pA = pts[ea], pB = pts[eb];
        if (segmentsProperlyIntersect(pU.x, pU.y, pV.x, pV.y, pA.x, pA.y, pB.x, pB.y)) {
          crossing.push([ea, eb]);
        }
      }

      var maxIter = crossing.length * 6 + 20;
      var iter = 0;
      while (crossing.length > 0 && iter++ < maxIter) {
        var pair = crossing.shift();
        var ek2 = edgeKey(pair[0], pair[1]);
        var adj2 = edgeMap[ek2];
        if (!adj2 || adj2.length !== 2) { continue; }
        var idx1 = adj2[0], idx2 = adj2[1];
        var tr1 = tris[idx1], tr2 = tris[idx2];
        if (!tr1 || !tr2) { continue; }
        var opp1 = -1, opp2 = -1;
        for (var c1 = 0; c1 < 3; c1++) {
          if (tr1[c1] !== pair[0] && tr1[c1] !== pair[1]) { opp1 = tr1[c1]; }
          if (tr2[c1] !== pair[0] && tr2[c1] !== pair[1]) { opp2 = tr2[c1]; }
        }
        if (opp1 < 0 || opp2 < 0 || opp1 === opp2) { continue; }
        // 检查四边形 (opp1, pair[0], opp2, pair[1]) 是否严格凸
        var pO1 = pts[opp1], pO2 = pts[opp2], pP0 = pts[pair[0]], pP1 = pts[pair[1]];
        var s1 = orient2d(pO1.x, pO1.y, pO2.x, pO2.y, pP0.x, pP0.y);
        var s2 = orient2d(pO1.x, pO1.y, pO2.x, pO2.y, pP1.x, pP1.y);
        var s3 = orient2d(pP0.x, pP0.y, pP1.x, pP1.y, pO1.x, pO1.y);
        var s4 = orient2d(pP0.x, pP0.y, pP1.x, pP1.y, pO2.x, pO2.y);
        if (s1 * s2 >= -1e-12 || s3 * s4 >= -1e-12) {
          crossing.push(pair); // 暂不可翻转，放回队尾
          continue;
        }
        // 执行对角线翻转：用 (opp1, opp2) 替换 (pair[0], pair[1])
        var nt1 = [opp1, opp2, pair[0]];
        if (orient2d(pts[nt1[0]].x, pts[nt1[0]].y, pts[nt1[1]].x, pts[nt1[1]].y, pts[nt1[2]].x, pts[nt1[2]].y) < 0) {
          nt1 = [opp1, pair[0], opp2];
        }
        var nt2 = [opp1, opp2, pair[1]];
        if (orient2d(pts[nt2[0]].x, pts[nt2[0]].y, pts[nt2[1]].x, pts[nt2[1]].y, pts[nt2[2]].x, pts[nt2[2]].y) < 0) {
          nt2 = [opp1, pair[1], opp2];
        }
        tris[idx1] = nt1;
        tris[idx2] = nt2;
        edgeMap = buildEdgeMap();
        // 如果翻转后的新对角线仍与 (u0, v0) 内部相交，则继续处理
        if (opp1 !== u0 && opp1 !== v0 && opp2 !== u0 && opp2 !== v0) {
          if (segmentsProperlyIntersect(pU.x, pU.y, pV.x, pV.y, pO1.x, pO1.y, pO2.x, pO2.y)) {
            crossing.push([opp1, opp2]);
          }
        }
      }
    }

    return tris.filter(Boolean);
  }

  // 剔除域外与洞口内三角形
  function filterDomainTris(pts, tris, outer, holes) {
    var kept = [];
    for (var i = 0; i < tris.length; i++) {
      var t = tris[i];
      var a = pts[t[0]], b = pts[t[1]], c = pts[t[2]];
      var area = 0.5 * orient2d(a.x, a.y, b.x, b.y, c.x, c.y);
      if (Math.abs(area) < 1e-10) { continue; }
      var cx = (a.x + b.x + c.x) / 3;
      var cy = (a.y + b.y + c.y) / 3;
      if (pointInDomain(cx, cy, outer, holes, false, 1e-6)) {
        kept.push(area > 0 ? [t[0], t[1], t[2]] : [t[0], t[2], t[1]]);
      }
    }
    return kept;
  }

  // 质量加密（对标 Ruppert/ANSYS Size Control，消除超大或极细长三角形）
  function refineTriangulation(pslg, outer, holes, h, opts) {
    var reg = pslg.reg;
    var segs = pslg.segments;
    var maxNodes = opts.maxNodes || 4000;
    var maxTriArea = 1.25 * (Math.sqrt(3) / 2) * h * h;
    var maxEdgeLen = h * 1.65;
    var minSegClear = h * 0.42;

    var tris = delaunayTriangulate(reg.pts);
    tris = enforceConstrainedEdges(reg.pts, tris, segs);
    tris = filterDomainTris(reg.pts, tris, outer, holes);

    for (var pass = 0; pass < 3; pass++) {
      var added = 0;
      for (var i = 0; i < tris.length; i++) {
        if (reg.pts.length >= maxNodes) { break; }
        var t = tris[i];
        var a = reg.pts[t[0]], b = reg.pts[t[1]], c = reg.pts[t[2]];
        var area = 0.5 * Math.abs(orient2d(a.x, a.y, b.x, b.y, c.x, c.y));
        var lMax = Math.max(dist(a.x, a.y, b.x, b.y), dist(b.x, b.y, c.x, c.y), dist(c.x, c.y, a.x, a.y));
        if (area <= maxTriArea && lMax <= maxEdgeLen) { continue; }

        // 优先取外心；若外心落出域外或太靠近边界，则退回质心
        var cc = circumcircle(a.x, a.y, b.x, b.y, c.x, c.y);
        var cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3;
        var px = (cc && pointInDomain(cc.x, cc.y, outer, holes, false, 1e-4)) ? cc.x : cx;
        var py = (cc && pointInDomain(cc.x, cc.y, outer, holes, false, 1e-4)) ? cc.y : cy;

        if (minDistToSegments(px, py, reg.pts, segs) < minSegClear) {
          px = cx; py = cy;
          if (minDistToSegments(px, py, reg.pts, segs) < minSegClear * 0.7) { continue; }
        }
        if (reg.findNear(px, py, h * 0.48) >= 0) { continue; }
        reg.add(px, py, false, "ref");
        added++;
      }
      if (!added) { break; }
      tris = delaunayTriangulate(reg.pts);
      tris = enforceConstrainedEdges(reg.pts, tris, segs);
      tris = filterDomainTris(reg.pts, tris, outer, holes);
    }

    return tris;
  }

  /* ================= 7. Stage 4: 四边形重组（Quad-Dominant & All-Quad） ================= */

  // 给定两个共边三角形 t1, t2，拼装 CCW 有序的 4 节点四边形
  function mergeTwoTrisToQuad(pts, t1, t2, u, v) {
    var opp1 = -1, opp2 = -1;
    for (var i = 0; i < 3; i++) {
      if (t1[i] !== u && t1[i] !== v) { opp1 = t1[i]; }
      if (t2[i] !== u && t2[i] !== v) { opp2 = t2[i]; }
    }
    if (opp1 < 0 || opp2 < 0 || opp1 === opp2) { return null; }
    // 确保按外轮廓 CCW 顺序排列：[u, opp1, v, opp2] 或 [u, opp2, v, opp1]
    var q = orient2d(pts[u].x, pts[u].y, pts[opp1].x, pts[opp1].y, pts[v].x, pts[v].y) > 0
      ? [u, opp1, v, opp2]
      : [u, opp2, v, opp1];
    return q;
  }

  function recombineQuads(pts, tris, constraintSet, opts) {
    var minQuadAngle = opts.minQuadAngle != null ? opts.minQuadAngle : 38;
    var maxQuadAngle = opts.maxQuadAngle != null ? opts.maxQuadAngle : 148;
    var minQuadJac = opts.minQuadJac != null ? opts.minQuadJac : 0.25;
    var maxQuadAspect = opts.maxQuadAspect != null ? opts.maxQuadAspect : 4.5;

    // 1. 建边邻接表
    var edgeAdj = {};
    var triIsBoundary = new Array(tris.length).fill(false);
    for (var ti = 0; ti < tris.length; ti++) {
      var t = tris[ti];
      for (var e = 0; e < 3; e++) {
        var u = t[e], v = t[(e + 1) % 3];
        var ek = edgeKey(u, v);
        if (!edgeAdj[ek]) { edgeAdj[ek] = { u: u, v: v, tris: [] }; }
        edgeAdj[ek].tris.push(ti);
      }
    }
    Object.keys(edgeAdj).forEach(function (ek) {
      if (edgeAdj[ek].tris.length === 1 || constraintSet[ek]) {
        edgeAdj[ek].tris.forEach(function (idx) { triIsBoundary[idx] = true; });
      }
    });

    // 2. 评估所有可合并内部边，生成带权候选对
    var candidates = [];
    var adjPairsByTri = tris.map(function () { return []; });
    Object.keys(edgeAdj).forEach(function (ek) {
      var rec = edgeAdj[ek];
      if (rec.tris.length !== 2) { return; }
      if (constraintSet[ek]) { return; } // 严禁跨地基梁/分区硬约束边合并！
      var t1 = rec.tris[0], t2 = rec.tris[1];
      var q = mergeTwoTrisToQuad(pts, tris[t1], tris[t2], rec.u, rec.v);
      if (!q) { return; }
      var qPts = q.map(function (id) { return [pts[id].x, pts[id].y]; });
      var qual = evaluateElementQuality(qPts);
      if (!qual.valid) { return; }
      if (qual.minAngle < minQuadAngle || qual.maxAngle > maxQuadAngle) { return; }
      if (qual.scaledJacobian < minQuadJac || qual.aspect > maxQuadAspect) { return; }

      // Q-Morph 启发：优先合并贴近边界的三角形对，保证边界层四边形整齐
      var bBonus = (triIsBoundary[t1] || triIsBoundary[t2]) ? 0.08 : 0;
      var cand = { t1: t1, t2: t2, q: q, score: qual.score + bBonus, baseScore: qual.score };
      var cIdx = candidates.length;
      candidates.push(cand);
      adjPairsByTri[t1].push(cIdx);
      adjPairsByTri[t2].push(cIdx);
    });

    // 3. 贪心最大权匹配
    candidates.sort(function (a, b) { return b.score - a.score; });
    // 重建排序后索引
    adjPairsByTri = tris.map(function () { return []; });
    for (var ci = 0; ci < candidates.length; ci++) {
      adjPairsByTri[candidates[ci].t1].push(ci);
      adjPairsByTri[candidates[ci].t2].push(ci);
    }

    var partner = new Array(tris.length).fill(-1); // tri -> paired tri
    var pairCand = new Array(tris.length).fill(-1); // tri -> candidate index

    for (var k = 0; k < candidates.length; k++) {
      var c = candidates[k];
      if (partner[c.t1] < 0 && partner[c.t2] < 0) {
        partner[c.t1] = c.t2; partner[c.t2] = c.t1;
        pairCand[c.t1] = k; pairCand[c.t2] = k;
      }
    }

    // 4. 长度 3 增广路优化（Blossom-inspired Augmenting Path）：
    // 若存在自由三角形 u - 已配对(a, b) - 自由三角形 v，且 (u,a) 与 (b,v) 均合法，则重配以消除 2 个孤立三角形！
    for (var augPass = 0; augPass < 4; augPass++) {
      var improved = false;
      for (var u = 0; u < tris.length; u++) {
        if (partner[u] >= 0) { continue; }
        var uEdges = adjPairsByTri[u];
        var found = false;
        for (var i1 = 0; i1 < uEdges.length && !found; i1++) {
          var cUA = candidates[uEdges[i1]];
          var a = cUA.t1 === u ? cUA.t2 : cUA.t1;
          var b = partner[a];
          if (b < 0 || b === u) { continue; }
          var bEdges = adjPairsByTri[b];
          for (var i2 = 0; i2 < bEdges.length; i2++) {
            var cBV = candidates[bEdges[i2]];
            var v = cBV.t1 === b ? cBV.t2 : cBV.t1;
            if (v !== u && partner[v] < 0) {
              // 找到了增广路径 u - a == b - v！
              partner[u] = a; partner[a] = u;
              pairCand[u] = uEdges[i1]; pairCand[a] = uEdges[i1];
              partner[b] = v; partner[v] = b;
              pairCand[b] = bEdges[i2]; pairCand[v] = bEdges[i2];
              improved = true;
              found = true;
              break;
            }
          }
        }
      }
      if (!improved) { break; }
    }

    // 5. 收集最终混合网格（凸四边形 + 少量高质量原生三角形）
    var elems = [];
    var used = new Array(tris.length).fill(false);
    for (var ti2 = 0; ti2 < tris.length; ti2++) {
      if (used[ti2]) { continue; }
      if (partner[ti2] >= 0) {
        var p = partner[ti2];
        used[ti2] = true; used[p] = true;
        elems.push(candidates[pairCand[ti2]].q);
      } else {
        used[ti2] = true;
        elems.push(tris[ti2].slice());
      }
    }
    return elems;
  }

  // All-Quad 拓扑中点全四分（Catmull-Clark Subdivision：每个四边形->4子四边形，每个三角形->3子四边形）
  // 数学保证：100% 严格凸四边形，无三角形，无挂点 (T-junction)，边界严格共形
  function subdivideToAllQuad(reg, elems, constraintSet) {
    var midNodeMap = {};
    function getEdgeMid(u, v) {
      var ek = edgeKey(u, v);
      if (midNodeMap[ek] != null) { return midNodeMap[ek]; }
      var pa = reg.pts[u], pb = reg.pts[v];
      var isFixed = !!constraintSet[ek] || (pa.fixed && pb.fixed);
      var midId = reg.add(0.5 * (pa.x + pb.x), 0.5 * (pa.y + pb.y), isFixed, isFixed ? "subBnd" : "subInt", 1e-6);
      midNodeMap[ek] = midId;
      return midId;
    }

    var newElems = [];
    for (var i = 0; i < elems.length; i++) {
      var el = elems[i];
      var nn = el.length;
      var cx = 0, cy = 0;
      for (var k = 0; k < nn; k++) { cx += reg.pts[el[k]].x; cy += reg.pts[el[k]].y; }
      cx /= nn; cy /= nn;
      var cId = reg.add(cx, cy, false, "subCen", 1e-6);
      var mids = [];
      for (var e = 0; e < nn; e++) {
        mids.push(getEdgeMid(el[e], el[(e + 1) % nn]));
      }
      for (var j = 0; j < nn; j++) {
        var vCurr = el[j];
        var mNext = mids[j];
        var mPrev = mids[(j - 1 + nn) % nn];
        newElems.push([vCurr, mNext, cId, mPrev]);
      }
    }
    return newElems;
  }

  /* ================= 8. Stage 5: 质量保护型智能光顺 (Smart Smoothing) ================= */

  function smoothMesh(pts, elems, iters) {
    iters = iters != null ? iters : 6;
    if (iters <= 0) { return; }

    var nodeElems = pts.map(function () { return []; });
    var nodeNeighbors = pts.map(function () { return {}; });
    for (var ei = 0; ei < elems.length; ei++) {
      var el = elems[ei];
      var nn = el.length;
      for (var k = 0; k < nn; k++) {
        var id = el[k];
        nodeElems[id].push(ei);
        nodeNeighbors[id][el[(k + 1) % nn]] = true;
        nodeNeighbors[id][el[(k - 1 + nn) % nn]] = true;
      }
    }

    var omega = 0.5;
    for (var it = 0; it < iters; it++) {
      var maxMove = 0;
      for (var ni = 0; ni < pts.length; ni++) {
        var p = pts[ni];
        if (p.fixed) { continue; }
        var inc = nodeElems[ni];
        if (!inc.length) { continue; }

        // 构造理想目标位置：结合邻接节点均值与四边形对角平行四边形目标（Abaqus Smart Laplacian）
        var sx = 0, sy = 0, wSum = 0;
        for (var ii = 0; ii < inc.length; ii++) {
          var el = elems[inc[ii]];
          var nn = el.length;
          var pos = el.indexOf(ni);
          var prev = pts[el[(pos - 1 + nn) % nn]];
          var next = pts[el[(pos + 1) % nn]];
          if (nn === 4) {
            var opp = pts[el[(pos + 2) % 4]];
            // 平行四边形理想角点：prev + next - opp，与拉普拉斯中点混合
            var pxIdeal = 0.65 * (prev.x + next.x - opp.x) + 0.35 * (0.5 * (prev.x + next.x));
            var pyIdeal = 0.65 * (prev.y + next.y - opp.y) + 0.35 * (0.5 * (prev.y + next.y));
            sx += pxIdeal; sy += pyIdeal; wSum += 1;
          } else {
            sx += 0.5 * (prev.x + next.x);
            sy += 0.5 * (prev.y + next.y);
            wSum += 1;
          }
        }
        if (wSum < 1e-9) { continue; }
        var tx = sx / wSum, ty = sy / wSum;
        var nx = p.x + omega * (tx - p.x);
        var ny = p.y + omega * (ty - p.y);

        // 质量保护：评估移动前后相邻单元的最小 Scaled Jacobian 与平均分
        var oldMinJ = Infinity, oldAvg = 0;
        for (var a = 0; a < inc.length; a++) {
          var qOld = evaluateElementQuality(elems[inc[a]].map(function (id) { return [pts[id].x, pts[id].y]; }));
          if (qOld.scaledJacobian < oldMinJ) { oldMinJ = qOld.scaledJacobian; }
          oldAvg += qOld.score;
        }
        oldAvg /= inc.length;

        var ox = p.x, oy = p.y;
        p.x = nx; p.y = ny;

        var newMinJ = Infinity, newAvg = 0, allValid = true;
        for (var b = 0; b < inc.length; b++) {
          var qNew = evaluateElementQuality(elems[inc[b]].map(function (id) { return [pts[id].x, pts[id].y]; }));
          if (!qNew.valid) { allValid = false; break; }
          if (qNew.scaledJacobian < newMinJ) { newMinJ = qNew.scaledJacobian; }
          newAvg += qNew.score;
        }
        newAvg /= inc.length;

        var accept = allValid && (
          (newMinJ > oldMinJ + 1e-4) ||
          (newMinJ >= Math.min(oldMinJ, 0.65) && newAvg > oldAvg + 1e-4)
        );
        if (accept) {
          var mv = dist(ox, oy, nx, ny);
          if (mv > maxMove) { maxMove = mv; }
        } else {
          p.x = ox; p.y = oy;
        }
      }
      if (maxMove < 1e-4) { break; }
    }
  }

  /* ================= 9. 底层多边形网格划分 API ================= */

  /**
   * 对单个任意多边形域（可含洞口、硬点、硬约束边）生成高质量有限元网格
   * @param {Object} domain { outer: [[x,y],...], holes?: [[[x,y],...]], hardPoints?: [[x,y],...], hardSegments?: [[[x1,y1],[x2,y2]],...] }
   * @param {Object} opts { size, mode: "all-quad"|"quad-dominant"|"tri", smoothIters, boundaryLayers, maxNodes, tol }
   */
  function meshPolygon(domain, opts) {
    opts = opts || {};
    var tol = opts.tol || 1e-4;
    var mode = opts.mode || "all-quad";
    var targetSize = clamp(num(opts.size, 1.0), 0.15, 10.0);

    var outer = ensureOrientation(cleanPolygon(domain.outer, tol), true);
    if (outer.length < 3) {
      return { ok: false, error: "外轮廓多边形顶点不足 3 个或已退化" };
    }
    var holes = [];
    (domain.holes || []).forEach(function (h) {
      var ch = ensureOrientation(cleanPolygon(h, tol), false);
      if (ch.length >= 3 && Math.abs(polySignedArea(ch)) > tol * tol) {
        holes.push(ch);
      }
    });

    // 若为 all-quad 模式，Catmull-Clark 细分会将边长减半，因此预放大初始种子尺寸使最终网格接近目标 size
    var seedSize = (mode === "all-quad") ? (targetSize * 1.85) : targetSize;

    // Stage 1: PSLG 规范化与边界布种
    var pslg = buildPSLG(outer, holes, domain.hardPoints, domain.hardSegments, seedSize, tol);

    // Stage 2: 内部前沿边界层 + 主方向正交网格布点
    seedInteriorPoints(pslg, outer, holes, seedSize, {
      boundaryLayers: opts.boundaryLayers != null ? opts.boundaryLayers : 1,
      maxNodes: (mode === "all-quad") ? Math.floor((opts.maxNodes || 4000) * 0.35) : (opts.maxNodes || 4000)
    });

    // Stage 3: 约束 Delaunay 三角剖分 + 约束边恢复 + 质量加密
    var tris = refineTriangulation(pslg, outer, holes, seedSize, {
      maxNodes: (mode === "all-quad") ? Math.floor((opts.maxNodes || 4000) * 0.40) : (opts.maxNodes || 4000)
    });
    if (!tris.length) {
      return { ok: false, error: "未能生成有效三角网格，请检查多边形是否自交或尺寸过小" };
    }

    // Stage 4: 四边形重组
    var elems;
    if (mode === "tri") {
      elems = tris;
    } else {
      elems = recombineQuads(pslg.reg.pts, tris, pslg.constraintSet, opts);
      if (mode === "all-quad") {
        elems = subdivideToAllQuad(pslg.reg, elems, pslg.constraintSet);
      }
    }

    // Stage 5: 质量保护型智能光顺
    smoothMesh(pslg.reg.pts, elems, opts.smoothIters != null ? opts.smoothIters : 6);

    // 剔除未被引用的孤立点并重新紧凑编号 (0-based)
    var usedMap = {};
    var compactNodes = [];
    var compactElems = [];
    for (var ei = 0; ei < elems.length; ei++) {
      var el = elems[ei];
      var mapped = [];
      for (var k = 0; k < el.length; k++) {
        var oldId = el[k];
        if (usedMap[oldId] == null) {
          usedMap[oldId] = compactNodes.length;
          var np = pslg.reg.pts[oldId];
          compactNodes.push({ x: round4(np.x), y: round4(np.y), fixed: np.fixed, tag: np.tag });
        }
        mapped.push(usedMap[oldId]);
      }
      // 最终确保每个单元严格 CCW 有序
      var ePts = mapped.map(function (id) { return [compactNodes[id].x, compactNodes[id].y]; });
      if (polySignedArea(ePts) < 0) { mapped.reverse(); }
      compactElems.push(mapped);
    }

    // Stage 6: 质量统计
    var theoryArea = Math.abs(polySignedArea(outer));
    holes.forEach(function (h) { theoryArea -= Math.abs(polySignedArea(h)); });

    var nQuads = 0, nTris = 0, totalArea = 0;
    var minJac = Infinity, worstAspect = 1, minAng = 180, maxAng = 0, maxSkew = 0, nInvalid = 0;
    var elemQuals = compactElems.map(function (el) {
      var q = evaluateElementQuality(el.map(function (id) { return [compactNodes[id].x, compactNodes[id].y]; }));
      if (el.length === 4) { nQuads++; } else { nTris++; }
      totalArea += q.area;
      if (!q.valid) { nInvalid++; }
      if (q.scaledJacobian < minJac) { minJac = q.scaledJacobian; }
      if (q.aspect > worstAspect) { worstAspect = q.aspect; }
      if (q.minAngle < minAng) { minAng = q.minAngle; }
      if (q.maxAngle > maxAng) { maxAng = q.maxAngle; }
      if (q.skewness > maxSkew) { maxSkew = q.skewness; }
      return q;
    });

    return {
      ok: true,
      mode: mode,
      nodes: compactNodes,
      elems: compactElems,
      elemQuals: elemQuals,
      quality: {
        nNodes: compactNodes.length,
        nElems: compactElems.length,
        nQuads: nQuads,
        nTris: nTris,
        quadRatioPct: round2(compactElems.length ? (nQuads / compactElems.length) * 100 : 0),
        totalArea: round3(totalArea),
        theoryArea: round3(theoryArea),
        areaErrPct: round3(theoryArea > 1e-9 ? Math.abs(totalArea - theoryArea) / theoryArea * 100 : 0),
        minJacobian: round3(minJac),
        worstAspect: round2(worstAspect),
        minAngle: round2(minAng),
        maxAngle: round2(maxAng),
        maxSkewness: round3(maxSkew),
        nInvalid: nInvalid
      }
    };
  }

  /* ================= 10. 精确质心-边中点从属面积分配 ================= */

  // 计算多边形（Q4 或 T3）中各顶点的精确子多边形从属面积，严格满足 ΣareaTrib == area
  function computeVertexTributaryAreas(pts) {
    var nn = pts.length;
    if (nn === 3) {
      var a3 = Math.abs(polySignedArea(pts)) / 3;
      return [a3, a3, a3];
    }
    var cx = 0, cy = 0;
    for (var i = 0; i < nn; i++) { cx += pts[i][0]; cy += pts[i][1]; }
    cx /= nn; cy /= nn;
    var mids = [];
    for (var e = 0; e < nn; e++) {
      var p0 = pts[e], p1 = pts[(e + 1) % nn];
      mids.push([0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1])]);
    }
    var areas = [];
    for (var k = 0; k < nn; k++) {
      var mPrev = mids[(k - 1 + nn) % nn];
      var mNext = mids[k];
      var sub = [pts[k], mNext, [cx, cy], mPrev];
      areas.push(Math.abs(polySignedArea(sub)));
    }
    return areas;
  }

  /* ================= 11. FrameLab 筏板模块无缝适配接口 ================= */

  function queryLocalPropsFallback(fnd, x, y, raft) {
    var p = fnd.params || {};
    var h = num(raft.h, num(p.h, 0.8));
    var zBot = num(raft.zBottom, num(p.zBottom, -2.0));
    var k = num(p.k, 20000);
    var conc = raft.conc || p.conc || "C35";

    (fnd.thickenZones || []).forEach(function (tz) {
      if (tz.pts && tz.pts.length >= 3 && pointInPoly(x, y, tz.pts, true)) {
        if (tz.h != null) { h = Math.max(h, num(tz.h, h)); }
        if (tz.zBottom != null) { zBot = Math.min(zBot, num(tz.zBottom, zBot)); }
      }
    });
    (fnd.piers || []).forEach(function (pd) {
      if (Math.abs(x - pd.x) <= num(pd.bx, 1) * 0.5 && Math.abs(y - pd.y) <= num(pd.by, 1) * 0.5) {
        h = Math.max(h, num(pd.h, h));
      }
    });
    (fnd.kZones || []).forEach(function (kz) {
      if (kz.pts && kz.pts.length >= 3 && pointInPoly(x, y, kz.pts, true)) {
        k = num(kz.k, k);
      }
    });
    return { h: h, zBottom: zBot, k: k, conc: conc };
  }

  /**
   * 面向 FrameLab raft_model.js 的即插即用网格划分入口
   * 返回与 RaftModel.generateMesh 完全兼容的数据结构，并附带完整质量报告
   */
  function generateMesh(fnd, opts) {
    opts = opts || {};
    var rafts = (fnd && fnd.rafts) || [];
    if (!rafts.length) {
      return { ok: false, error: "尚未布置筏板轮廓" };
    }

    var targetSize = clamp(num(opts.size != null ? opts.size : (fnd.mesh && fnd.mesh.size), 1.0), 0.25, 4.0);
    var mode = opts.mode || (fnd.mesh && fnd.mesh.mode) || "all-quad";
    var forceCol = (fnd.mesh && fnd.mesh.forceColNodes !== false);
    var conformBeams = opts.conformBeams !== false;
    var conformZones = !!opts.conformZones;
    var propFn = typeof opts.queryLocalProps === "function" ? opts.queryLocalProps : queryLocalPropsFallback;

    if (fnd.mesh) {
      fnd.mesh.size = targetSize;
      fnd.mesh.mode = mode;
    }

    // 收集硬点（柱、桩、集中荷载点）
    var hardPoints = [];
    if (forceCol) {
      ((fnd.loads && fnd.loads.superPoints) || []).forEach(function (sp) {
        hardPoints.push([sp.x, sp.y]);
      });
      ((fnd.loads && fnd.loads.extra) || []).forEach(function (ex) {
        if (ex.type === "point") { hardPoints.push([ex.x, ex.y]); }
      });
      (fnd.piles || []).forEach(function (pl) {
        hardPoints.push([pl.x, pl.y]);
      });
    }

    // 收集硬约束线段（地基梁 + 可选变厚/基床分区边界）
    var hardSegments = [];
    if (conformBeams) {
      (fnd.beams || []).forEach(function (bm) {
        hardSegments.push([[bm.x1, bm.y1], [bm.x2, bm.y2]]);
      });
    }
    if (conformZones) {
      (fnd.thickenZones || []).forEach(function (tz) {
        var pts = tz.pts || [];
        for (var i = 0; i < pts.length; i++) {
          hardSegments.push([pts[i], pts[(i + 1) % pts.length]]);
        }
      });
      (fnd.kZones || []).forEach(function (kz) {
        var pts = kz.pts || [];
        for (var i = 0; i < pts.length; i++) {
          hardSegments.push([pts[i], pts[(i + 1) % pts.length]]);
        }
      });
    }

    // 多筏板独立剖分并合并为统一全局节点/单元索引（1-based ID，与 raft_model.js 保持一致）
    var globalReg = new PointRegistry(1e-3);
    var nodes = [];
    var elems = [];
    var nextEid = 1;
    var totalArea = 0, theoryArea = 0;
    var nQuads = 0, nTris = 0;
    var worstAspect = 1.0, minJac = Infinity, minAng = 180, maxAng = 0, maxSkew = 0;

    for (var ri = 0; ri < rafts.length; ri++) {
      var raft = rafts[ri];
      var holePolys = (raft.holes || []).map(function (h) { return h.pts || h; });
      var res = meshPolygon({
        outer: raft.pts || [],
        holes: holePolys,
        hardPoints: hardPoints,
        hardSegments: hardSegments
      }, {
        size: targetSize,
        mode: mode,
        smoothIters: opts.smoothIters != null ? opts.smoothIters : 6,
        boundaryLayers: opts.boundaryLayers != null ? opts.boundaryLayers : 1,
        maxNodes: opts.maxNodes || 4000
      });

      if (!res.ok) {
        return { ok: false, error: "筏板 " + (raft.id || (ri + 1)) + " 网格划分失败: " + res.error };
      }

      theoryArea += res.quality.theoryArea;

      // 映射局部节点 -> 全局 1-based 节点
      var localToGlobal = res.nodes.map(function (ln) {
        var gIdx = globalReg.add(ln.x, ln.y, ln.fixed, ln.tag);
        if (!nodes[gIdx]) {
          nodes[gIdx] = {
            id: gIdx + 1,
            x: round3(ln.x),
            y: round3(ln.y),
            areaTrib: 0,
            kSum: 0,
            fixed: ln.fixed
          };
        }
        return nodes[gIdx];
      });

      for (var ei = 0; ei < res.elems.length; ei++) {
        var locEl = res.elems[ei];
        var gNodes = locEl.map(function (li) { return localToGlobal[li]; });
        var pts = gNodes.map(function (nd) { return [nd.x, nd.y]; });
        var qual = res.elemQuals[ei];
        var nn = gNodes.length;

        var cx = 0, cy = 0;
        var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (var k = 0; k < nn; k++) {
          cx += pts[k][0]; cy += pts[k][1];
          if (pts[k][0] < minX) { minX = pts[k][0]; }
          if (pts[k][0] > maxX) { maxX = pts[k][0]; }
          if (pts[k][1] < minY) { minY = pts[k][1]; }
          if (pts[k][1] > maxY) { maxY = pts[k][1]; }
        }
        cx /= nn; cy /= nn;

        var lp = propFn(fnd, cx, cy, raft);
        var tribAreas = computeVertexTributaryAreas(pts);
        for (var tk = 0; tk < nn; tk++) {
          gNodes[tk].areaTrib += tribAreas[tk];
          gNodes[tk].kSum += lp.k * tribAreas[tk];
        }

        totalArea += qual.area;
        if (nn === 4) { nQuads++; } else { nTris++; }
        if (qual.aspect > worstAspect) { worstAspect = qual.aspect; }
        if (qual.scaledJacobian < minJac) { minJac = qual.scaledJacobian; }
        if (qual.minAngle < minAng) { minAng = qual.minAngle; }
        if (qual.maxAngle > maxAng) { maxAng = qual.maxAngle; }
        if (qual.skewness > maxSkew) { maxSkew = qual.skewness; }

        elems.push({
          id: nextEid++,
          raftId: raft.id,
          kind: nn === 4 ? "q4" : "t3",
          nodes: gNodes.map(function (nd) { return nd.id; }),
          cx: round3(cx),
          cy: round3(cy),
          dx: round3(Math.max(1e-3, maxX - minX)),
          dy: round3(Math.max(1e-3, maxY - minY)),
          area: round4(qual.area),
          h: round3(lp.h),
          zBottom: round3(lp.zBottom),
          k: lp.k,
          conc: lp.conc,
          aspect: round2(qual.aspect),
          jacobian: round3(qual.scaledJacobian),
          minAngle: round2(qual.minAngle),
          maxAngle: round2(qual.maxAngle),
          skewness: round3(qual.skewness)
        });
      }
    }

    // 计算每个节点的有效基床系数 kEff
    var defaultK = num(fnd.params && fnd.params.k, 20000);
    nodes.forEach(function (n) {
      n.kEff = n.areaTrib > 1e-9 ? (n.kSum / n.areaTrib) : defaultK;
    });

    // 建立柱/墙点到最近节点的映射
    function findNearestNode(px, py) {
      var best = null, bestD = Infinity;
      for (var k = 0; k < nodes.length; k++) {
        var d = dist(nodes[k].x, nodes[k].y, px, py);
        if (d < bestD) { bestD = d; best = nodes[k]; }
      }
      return { node: best, dist: bestD };
    }

    var colNodeMap = {};
    ((fnd.loads && fnd.loads.superPoints) || []).forEach(function (sp) {
      var hit = findNearestNode(sp.x, sp.y);
      if (hit.node) { colNodeMap[sp.id] = { nodeId: hit.node.id, dist: round3(hit.dist) }; }
    });

    var meshData = {
      xs: [],
      ys: [],
      unstructured: true,
      nodes: nodes,
      elems: elems,
      colNodeMap: colNodeMap,
      stats: {
        nNodes: nodes.length,
        nElems: elems.length,
        nQuads: nQuads,
        nTris: nTris,
        quadRatioPct: round2(elems.length ? (nQuads / elems.length) * 100 : 0),
        totalArea: round2(totalArea),
        theoryArea: round2(theoryArea),
        areaErrPct: round3(theoryArea > 1e-9 ? Math.abs(totalArea - theoryArea) / theoryArea * 100 : 0),
        worstAspect: round2(worstAspect),
        minJacobian: round3(minJac),
        minAngle: round2(minAng),
        maxAngle: round2(maxAng),
        maxSkewness: round3(maxSkew),
        effectiveSize: targetSize,
        algorithm: "CDT+AdvancingFront+" + mode
      }
    };

    if (fnd.mesh) { fnd.mesh.data = meshData; }
    return { ok: true, mesh: meshData };
  }

  /* ================= 12. 网格拓扑与质量自检工具 ================= */

  function verifyMesh(mesh) {
    var issues = [];
    if (!mesh || !mesh.nodes || !mesh.elems) {
      return { ok: false, issues: ["无效的网格对象"] };
    }
    var nodeById = {};
    var sumTrib = 0;
    mesh.nodes.forEach(function (n) {
      nodeById[n.id] = n;
      sumTrib += num(n.areaTrib, 0);
    });
    var sumElemArea = 0;
    var nInvalid = 0, nDegenerate = 0;
    mesh.elems.forEach(function (el) {
      var uniqueIds = {};
      el.nodes.forEach(function (id) { uniqueIds[id] = true; });
      if (Object.keys(uniqueIds).length !== el.nodes.length) {
        nDegenerate++;
      }
      var pts = el.nodes.map(function (id) {
        var nd = nodeById[id];
        return nd ? [nd.x, nd.y] : [0, 0];
      });
      var q = evaluateElementQuality(pts);
      sumElemArea += q.area;
      if (!q.valid) { nInvalid++; }
    });
    if (nDegenerate > 0) { issues.push("存在 " + nDegenerate + " 个含重复节点的退化单元"); }
    if (nInvalid > 0) { issues.push("存在 " + nInvalid + " 个非凸或雅可比<=0的单元"); }
    var tribErrPct = sumElemArea > 1e-9 ? Math.abs(sumTrib - sumElemArea) / sumElemArea * 100 : 0;
    if (tribErrPct > 0.1) { issues.push("节点从属面积与单元总面积不守恒，误差 " + tribErrPct.toFixed(3) + "%"); }

    return {
      ok: issues.length === 0,
      nNodes: mesh.nodes.length,
      nElems: mesh.elems.length,
      nDegenerate: nDegenerate,
      nInvalid: nInvalid,
      sumElemArea: round3(sumElemArea),
      sumTribArea: round3(sumTrib),
      tribErrPct: round4(tribErrPct),
      issues: issues
    };
  }

  /* ================= 13. 模块导出 ================= */

  var api = {
    version: VERSION,
    meshPolygon: meshPolygon,
    generateMesh: generateMesh,
    evaluateElementQuality: evaluateElementQuality,
    computeVertexTributaryAreas: computeVertexTributaryAreas,
    verifyMesh: verifyMesh
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (global) {
    global.RaftMesher = api;
  }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this));
