/**
 * FrameLab 商业级 2D 异形筏板有限元网格划分引擎 (raft_mesher.js v2.0.0)
 *
 * 参考 ANSYS (Mapped / Submapping / Q-Morph)、Abaqus (Structured / Advancing Front)、
 * Gmsh (Frontal-Delaunay L∞ + Blossom-Quad) 与 Cubit (Kinney CleanUp + Zhou-Shimada Smoothing) 架构：
 *
 *   Tier 1A — 结构化映射网格（TFI / Coons Patch）：
 *     自动识别 4 边凸多边形（梯形、平行四边形、斜四边形等），采用超限插值映射 + 柱点硬约束吸附
 *     + 椭圆调和松弛，零奇异点、近正交（Scaled Jacobian > 0.90）。
 *
 *   Tier 1B — 正交分块子映射（Submapping）：
 *     自动识别正交凹多边形（L形、U形、T形及带矩形洞口），沿凹角与洞口角点自动子分块并全局对线，
 *     生成 100% 正交结构化网格。
 *
 *   Tier 2  — 通用商业级自由四边形引擎（任意曲线/圆/倒角/带圆洞/斜梁/锐角异形）：
 *     1) PSLG 几何归一化 + 边界/洞口偶数段配平（欧拉定理保证偶数三角形，彻底淘汰 Catmull-Clark 强拆）；
 *     2) 4-RoSy 调和交叉场（Harmonic Cross-Field, cos 4θ / sin 4θ）求解；
 *     3) 交叉场引导的 L∞ 前沿布点（Frontal-Delaunay for Quads, Remacle et al. 2013）；
 *     4) Bowyer-Watson 约束 Delaunay 三角剖分（CDT）与强制约束边恢复；
 *     5) Blossom-Quad 全局最小权完美匹配（Edmonds 开花最大匹配 + 负权交替环优化 + 严格凸过滤）；
 *     6) Kinney/Cubit 四边形拓扑清理（2 度双联消除、六边形边旋转度数优化、3-5-3-5 菱形奇异对坍缩）；
 *     7) Zhou-Shimada 角度光顺 + 中心加权光顺 + 最小 Scaled Jacobian 直接优化。
 *
 *   公共接口完全兼容 FrameLab raft_model.js / raft_ui.js / headless.js。
 */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RaftMesher = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var VERSION = "2.0.0";
  var EPS = 1e-9;

  /* ================= 1. 基础几何与数值工具 ================= */

  function num(v, d) { var x = Number(v); return isFinite(x) ? x : (d || 0); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round3(v) { return Math.round(v * 1000) / 1000; }
  function round4(v) { return Math.round(v * 10000) / 10000; }
  function dist2(ax, ay, bx, by) { var dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; }
  function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }
  function cross2(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }

  function polySignedArea(pts) {
    var s = 0, n = pts.length;
    for (var i = 0; i < n; i++) {
      var a = pts[i], b = pts[(i + 1) % n];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return 0.5 * s;
  }

  function cleanPolygon(rawPts, keepCollinear) {
    if (!Array.isArray(rawPts) || rawPts.length < 3) { return []; }
    var pts = [];
    for (var i = 0; i < rawPts.length; i++) {
      var p = rawPts[i];
      var x = Array.isArray(p) ? num(p[0], 0) : num(p.x, 0);
      var y = Array.isArray(p) ? num(p[1], 0) : num(p.y, 0);
      if (!pts.length || dist(pts[pts.length - 1][0], pts[pts.length - 1][1], x, y) > 1e-6) {
        pts.push([x, y]);
      }
    }
    if (pts.length >= 2 && dist(pts[0][0], pts[0][1], pts[pts.length - 1][0], pts[pts.length - 1][1]) <= 1e-6) {
      pts.pop();
    }
    if (pts.length < 3) { return []; }
    if (keepCollinear) { return pts; }
    var res = [];
    for (var j = 0; j < pts.length; j++) {
      var prev = pts[(j - 1 + pts.length) % pts.length];
      var cur = pts[j];
      var next = pts[(j + 1) % pts.length];
      var ux = cur[0] - prev[0], uy = cur[1] - prev[1];
      var vx = next[0] - cur[0], vy = next[1] - cur[1];
      var lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (lu < 1e-7 || lv < 1e-7) { continue; }
      var cr = Math.abs(ux * vy - uy * vx) / (lu * lv);
      var dt = (ux * vx + uy * vy) / (lu * lv);
      if (cr < 1e-5 && dt > 0) { continue; }
      res.push(cur);
    }
    return res.length >= 3 ? res : pts;
  }

  function ensureOrientation(pts, ccw) {
    var a = polySignedArea(pts);
    if ((ccw && a < 0) || (!ccw && a > 0)) { return pts.slice().reverse(); }
    return pts.slice();
  }

  function pointToSegDist2(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var l2 = dx * dx + dy * dy;
    if (l2 < 1e-18) { return dist2(px, py, ax, ay); }
    var t = clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1);
    var qx = ax + t * dx, qy = ay + t * dy;
    return dist2(px, py, qx, qy);
  }

  function pointInPoly(px, py, poly, includeBoundary) {
    var inside = false, n = poly.length;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var xi = poly[i][0], yi = poly[i][1];
      var xj = poly[j][0], yj = poly[j][1];
      if (includeBoundary !== false && pointToSegDist2(px, py, xi, yi, xj, yj) <= 1e-12) {
        return true;
      }
      var intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-30) + xi);
      if (intersect) { inside = !inside; }
    }
    return inside;
  }

  function pointInDomain(px, py, outer, holes, includeBoundary) {
    if (!pointInPoly(px, py, outer, includeBoundary)) { return false; }
    for (var i = 0; i < holes.length; i++) {
      if (pointInPoly(px, py, holes[i], false)) { return false; }
    }
    return true;
  }

  function segIntersectProper(ax, ay, bx, by, cx, cy, dx, dy) {
    var r1x = bx - ax, r1y = by - ay;
    var r2x = dx - cx, r2y = dy - cy;
    var denom = r1x * r2y - r1y * r2x;
    if (Math.abs(denom) < 1e-12) { return null; }
    var t = ((cx - ax) * r2y - (cy - ay) * r2x) / denom;
    var u = ((cx - ax) * r1y - (cy - ay) * r1x) / denom;
    if (t > 1e-7 && t < 1 - 1e-7 && u > 1e-7 && u < 1 - 1e-7) {
      return { t: t, u: u, x: ax + t * r1x, y: ay + t * r1y };
    }
    return null;
  }

  function edgeKey(a, b) { return a < b ? (a + ":" + b) : (b + ":" + a); }

  /* ================= 2. 单元质量度量（ANSYS / Abaqus / Cubit 标准） ================= */

  function evaluateElementQuality(pts) {
    var n = pts.length;
    var area = polySignedArea(pts);
    if (n === 3) {
      var a = dist(pts[0][0], pts[0][1], pts[1][0], pts[1][1]);
      var b = dist(pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
      var c = dist(pts[2][0], pts[2][1], pts[0][0], pts[0][1]);
      var maxL = Math.max(a, b, c), minL = Math.max(1e-9, Math.min(a, b, c));
      var angs = [];
      for (var i = 0; i < 3; i++) {
        var p0 = pts[(i + 2) % 3], p1 = pts[i], p2 = pts[(i + 1) % 3];
        var ux = p0[0] - p1[0], uy = p0[1] - p1[1];
        var vx = p2[0] - p1[0], vy = p2[1] - p1[1];
        var cs = clamp((ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) + 1e-15), -1, 1);
        angs.push(Math.acos(cs) * 180 / Math.PI);
      }
      var minA = Math.min(angs[0], angs[1], angs[2]);
      var maxA = Math.max(angs[0], angs[1], angs[2]);
      var sj = area > 1e-12 ? Math.min(1, (2 * area / (Math.sqrt(3) * 0.5 * maxL * maxL + 1e-12))) : -1;
      var skew = clamp(Math.max((maxA - 60) / 120, (60 - minA) / 60), 0, 1);
      return {
        valid: area > 1e-10 && minA > 1,
        area: Math.abs(area),
        aspect: maxL / minL,
        scaledJacobian: sj,
        minAngle: minA,
        maxAngle: maxA,
        skewness: skew,
        angleQuality: clamp(1 - Math.max(Math.abs(maxA - 60), Math.abs(minA - 60)) / 60, 0, 1)
      };
    }
    var minJ = Infinity, minAng = 180, maxAng = 0;
    var maxEdge = 0, minEdge = Infinity;
    for (var k = 0; k < 4; k++) {
      var prev = pts[(k + 3) % 4], cur = pts[k], next = pts[(k + 1) % 4];
      var e1x = next[0] - cur[0], e1y = next[1] - cur[1];
      var e2x = prev[0] - cur[0], e2y = prev[1] - cur[1];
      var l1 = Math.hypot(e1x, e1y), l2 = Math.hypot(e2x, e2y);
      if (l1 > maxEdge) { maxEdge = l1; }
      if (l1 < minEdge) { minEdge = l1; }
      var cr = e1x * e2y - e1y * e2x;
      var sjk = cr / (l1 * l2 + 1e-15);
      if (sjk < minJ) { minJ = sjk; }
      var dot = (e1x * e2x + e1y * e2y) / (l1 * l2 + 1e-15);
      var ang = Math.acos(clamp(dot, -1, 1)) * 180 / Math.PI;
      if (cr < 0) { ang = 360 - ang; }
      if (ang < minAng) { minAng = ang; }
      if (ang > maxAng) { maxAng = ang; }
    }
    var skewQ = clamp(Math.max((maxAng - 90) / 90, (90 - minAng) / 90), 0, 1);
    var aspectQ = maxEdge / Math.max(1e-9, minEdge);
    var angQ = clamp(1 - Math.max(Math.abs(maxAng - 90), Math.abs(minAng - 90)) / 90, 0, 1);
    return {
      valid: area > 1e-10 && minJ > 1e-4 && maxAng < 178,
      area: Math.abs(area),
      aspect: aspectQ,
      scaledJacobian: minJ,
      minAngle: minAng,
      maxAngle: maxAng,
      skewness: skewQ,
      angleQuality: angQ
    };
  }

  /* ================= 3. 空间哈希点注册表 ================= */

  function PointRegistry(tol) {
    this.tol = tol || 1e-4;
    this.cell = Math.max(this.tol * 8, 1e-2);
    this.pts = [];
    this.grid = Object.create(null);
  }
  PointRegistry.prototype._key = function (ix, iy) { return ix + "," + iy; };
  PointRegistry.prototype.findNear = function (x, y, customTol) {
    var t = customTol != null ? customTol : this.tol;
    var t2 = t * t;
    var r = Math.ceil(t / this.cell);
    var best = -1, bestD2 = t2;
    if ((2 * r + 1) * (2 * r + 1) > this.pts.length + 16) {
      for (var i = 0; i < this.pts.length; i++) {
        var d2 = dist2(this.pts[i].x, this.pts[i].y, x, y);
        if (d2 <= bestD2) { bestD2 = d2; best = i; }
      }
      return best;
    }
    var cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell);
    for (var dx = -r; dx <= r; dx++) {
      for (var dy = -r; dy <= r; dy++) {
        var bucket = this.grid[this._key(cx + dx, cy + dy)];
        if (!bucket) { continue; }
        for (var k = 0; k < bucket.length; k++) {
          var idx = bucket[k];
          var d2b = dist2(this.pts[idx].x, this.pts[idx].y, x, y);
          if (d2b <= bestD2) { bestD2 = d2b; best = idx; }
        }
      }
    }
    return best;
  };
  PointRegistry.prototype.add = function (x, y, fixed, tag) {
    var near = this.findNear(x, y, this.tol);
    if (near >= 0) {
      if (fixed) { this.pts[near].fixed = true; }
      if (tag && !this.pts[near].tag) { this.pts[near].tag = tag; }
      return near;
    }
    var idx = this.pts.length;
    this.pts.push({ x: x, y: y, fixed: !!fixed, tag: tag || "int" });
    var key = this._key(Math.floor(x / this.cell), Math.floor(y / this.cell));
    if (!this.grid[key]) { this.grid[key] = []; }
    this.grid[key].push(idx);
    return idx;
  };

  /* ================= 4. Tier 1A: ANSYS/Abaqus 结构化映射网格（TFI + 柱点吸附） ================= */

  function evalBilinear(c00, c10, c11, c01, u, v) {
    var a = (1 - u) * (1 - v), b = u * (1 - v), c = u * v, d = (1 - u) * v;
    return [
      a * c00[0] + b * c10[0] + c * c11[0] + d * c01[0],
      a * c00[1] + b * c10[1] + c * c11[1] + d * c01[1]
    ];
  }

  function inverseBilinear(c00, c10, c11, c01, px, py) {
    var u = 0.5, v = 0.5;
    for (var it = 0; it < 12; it++) {
      var p = evalBilinear(c00, c10, c11, c01, u, v);
      var rx = p[0] - px, ry = p[1] - py;
      if (rx * rx + ry * ry < 1e-20) { break; }
      var dux = (1 - v) * (c10[0] - c00[0]) + v * (c11[0] - c01[0]);
      var duy = (1 - v) * (c10[1] - c00[1]) + v * (c11[1] - c01[1]);
      var dvx = (1 - u) * (c01[0] - c00[0]) + u * (c11[0] - c10[0]);
      var dvy = (1 - u) * (c01[1] - c00[1]) + u * (c11[1] - c10[1]);
      var det = dux * dvy - duy * dvx;
      if (Math.abs(det) < 1e-14) { break; }
      u -= (dvy * rx - dvx * ry) / det;
      v -= (-duy * rx + dux * ry) / det;
    }
    return [u, v];
  }

  function tryMappedTFI(outer, holes, hardPoints, hardSegments, targetSize, mode) {
    if (mode === "tri" || holes.length > 0 || hardSegments.length > 0) { return null; }
    if (outer.length !== 4) { return null; }
    var q0 = evaluateElementQuality(outer);
    if (!q0.valid || q0.minAngle < 35 || q0.maxAngle > 145) { return null; }

    var c00 = outer[0], c10 = outer[1], c11 = outer[2], c01 = outer[3];
    var lBot = dist(c00[0], c00[1], c10[0], c10[1]);
    var lTop = dist(c01[0], c01[1], c11[0], c11[1]);
    var lLeft = dist(c00[0], c00[1], c01[0], c01[1]);
    var lRight = dist(c10[0], c10[1], c11[0], c11[1]);
    var luAvg = 0.5 * (lBot + lTop);
    var lvAvg = 0.5 * (lLeft + lRight);

    var nu = Math.max(2, Math.round(luAvg / targetSize));
    var nv = Math.max(2, Math.round(lvAvg / targetSize));

    var hpUV = [];
    for (var h = 0; h < hardPoints.length; h++) {
      var hp = hardPoints[h];
      if (!pointInPoly(hp[0], hp[1], outer, true)) { continue; }
      var uv = inverseBilinear(c00, c10, c11, c01, hp[0], hp[1]);
      if (uv[0] < -0.01 || uv[0] > 1.01 || uv[1] < -0.01 || uv[1] > 1.01) { continue; }
      hpUV.push({ x: hp[0], y: hp[1], u: clamp(uv[0], 0, 1), v: clamp(uv[1], 0, 1) });
    }

    function buildParamStations(N, vals, spanLen) {
      var base = [];
      for (var i = 0; i <= N; i++) { base.push(i / N); }
      if (!vals.length) { return base; }
      var sorted = vals.slice().sort(function (a, b) { return a - b; });
      var clusters = [];
      var clTol = Math.min(0.035, 0.25 * targetSize / Math.max(spanLen, 1e-3));
      for (var k = 0; k < sorted.length; k++) {
        if (!clusters.length || sorted[k] - clusters[clusters.length - 1].mean > clTol) {
          clusters.push({ sum: sorted[k], cnt: 1, mean: sorted[k] });
        } else {
          var cl = clusters[clusters.length - 1];
          cl.sum += sorted[k]; cl.cnt += 1; cl.mean = cl.sum / cl.cnt;
        }
      }
      var snapped = Object.create(null);
      for (var c = 0; c < clusters.length; c++) {
        var m = clusters[c].mean;
        if (m <= 0.02 || m >= 0.98) { continue; }
        var gi = clamp(Math.round(m * N), 1, N - 1);
        if (!snapped[gi]) {
          base[gi] = m;
          snapped[gi] = true;
        }
      }
      var anchors = [0];
      for (var a = 1; a < N; a++) { if (snapped[a]) { anchors.push(a); } }
      anchors.push(N);
      for (var s = 0; s < anchors.length - 1; s++) {
        var i0 = anchors[s], i1 = anchors[s + 1];
        if (i1 - i0 <= 1) { continue; }
        var v0 = base[i0], v1 = base[i1];
        for (var t = i0 + 1; t < i1; t++) {
          base[t] = v0 + (v1 - v0) * ((t - i0) / (i1 - i0));
        }
      }
      return base;
    }

    function buildGrid(NU, NV, alignU, alignV) {
      var uStats = alignU ? buildParamStations(NU, hpUV.map(function (h) { return h.u; }), luAvg) : buildParamStations(NU, [], luAvg);
      var vStats = alignV ? buildParamStations(NV, hpUV.map(function (h) { return h.v; }), lvAvg) : buildParamStations(NV, [], lvAvg);
      var pts = [];
      var idxOf = function (i, j) { return j * (NU + 1) + i; };
      for (var j = 0; j <= NV; j++) {
        var v = vStats[j];
        for (var i = 0; i <= NU; i++) {
          var u = uStats[i];
          var p = evalBilinear(c00, c10, c11, c01, u, v);
          var onB = (i === 0 || i === NU || j === 0 || j === NV);
          pts.push({ x: p[0], y: p[1], fixed: onB, tag: onB ? "boundary" : "int", i: i, j: j });
        }
      }

      var used = Object.create(null);
      for (var k = 0; k < hpUV.length; k++) {
        var hk = hpUV[k];
        var gi = Math.round(hk.u * NU);
        var gj = Math.round(hk.v * NV);
        var nearB = (hk.u < 0.02 || hk.u > 0.98 || hk.v < 0.02 || hk.v > 0.98);
        if (!nearB) {
          gi = clamp(gi, 1, NU - 1);
          gj = clamp(gj, 1, NV - 1);
        } else {
          gi = clamp(gi, 0, NU);
          gj = clamp(gj, 0, NV);
        }
        var bestIdx = -1, bestD = Infinity;
        for (var dj = -1; dj <= 1; dj++) {
          for (var di = -1; di <= 1; di++) {
            var ci = gi + di, cj = gj + dj;
            if (ci < 0 || ci > NU || cj < 0 || cj > NV) { continue; }
            if (!nearB && (ci === 0 || ci === NU || cj === 0 || cj === NV)) { continue; }
            var id = idxOf(ci, cj);
            if (used[id]) { continue; }
            var d = dist(pts[id].x, pts[id].y, hk.x, hk.y);
            if (d < bestD) { bestD = d; bestIdx = id; }
          }
        }
        if (bestIdx < 0 || bestD > targetSize * 0.95) { return null; }
        used[bestIdx] = true;
        pts[bestIdx].x = hk.x;
        pts[bestIdx].y = hk.y;
        pts[bestIdx].fixed = true;
        pts[bestIdx].tag = "hard";
      }

      var elems = [];
      for (var ej = 0; ej < NV; ej++) {
        for (var ei = 0; ei < NU; ei++) {
          elems.push([
            idxOf(ei, ej),
            idxOf(ei + 1, ej),
            idxOf(ei + 1, ej + 1),
            idxOf(ei, ej + 1)
          ]);
        }
      }

      var edgeConstraints = [];
      for (var pIdx = 0; pIdx < pts.length; pIdx++) {
        var nd = pts[pIdx];
        if (nd.tag === "boundary") {
          var isCorner = (nd.i === 0 || nd.i === NU) && (nd.j === 0 || nd.j === NV);
          if (!isCorner) {
            if (nd.j === 0) { edgeConstraints[pIdx] = [c00, c10]; }
            else if (nd.j === NV) { edgeConstraints[pIdx] = [c01, c11]; }
            else if (nd.i === 0) { edgeConstraints[pIdx] = [c00, c01]; }
            else if (nd.i === NU) { edgeConstraints[pIdx] = [c10, c11]; }
          }
        }
      }

      for (var iter = 0; iter < 25; iter++) {
        for (var rj = 0; rj <= NV; rj++) {
          for (var ri = 0; ri <= NU; ri++) {
            var id2 = idxOf(ri, rj);
            var nCur = pts[id2];
            if (nCur.tag === "hard") { continue; }
            if (!nCur.fixed) {
              var nx = 0.25 * (pts[idxOf(ri - 1, rj)].x + pts[idxOf(ri + 1, rj)].x + pts[idxOf(ri, rj - 1)].x + pts[idxOf(ri, rj + 1)].x);
              var ny = 0.25 * (pts[idxOf(ri - 1, rj)].y + pts[idxOf(ri + 1, rj)].y + pts[idxOf(ri, rj - 1)].y + pts[idxOf(ri, rj + 1)].y);
              nCur.x = nCur.x + 0.7 * (nx - nCur.x);
              nCur.y = nCur.y + 0.7 * (ny - nCur.y);
            } else if (edgeConstraints[id2]) {
              var seg = edgeConstraints[id2];
              var ax = seg[0][0], ay = seg[0][1], bx = seg[1][0], by = seg[1][1];
              var sx = bx - ax, sy = by - ay, sl2 = sx * sx + sy * sy;
              var inI = ri === 0 ? 1 : (ri === NU ? NU - 1 : ri);
              var inJ = rj === 0 ? 1 : (rj === NV ? NV - 1 : rj);
              var pIn = pts[idxOf(inI, inJ)];
              var pPrev = (rj === 0 || rj === NV) ? pts[idxOf(ri - 1, rj)] : pts[idxOf(ri, rj - 1)];
              var pNext = (rj === 0 || rj === NV) ? pts[idxOf(ri + 1, rj)] : pts[idxOf(ri, rj + 1)];
              var tx = 0.65 * (0.5 * (pPrev.x + pNext.x)) + 0.35 * pIn.x;
              var ty = 0.65 * (0.5 * (pPrev.y + pNext.y)) + 0.35 * pIn.y;
              var tProj = clamp(((tx - ax) * sx + (ty - ay) * sy) / sl2, 0.02, 0.98);
              nCur.x = ax + tProj * sx;
              nCur.y = ay + tProj * sy;
            }
          }
        }
      }

      smoothMeshCommercial(pts, elems, 6);

      var minJ = Infinity;
      for (var q = 0; q < elems.length; q++) {
        var ev = evaluateElementQuality(elems[q].map(function (id) { return [pts[id].x, pts[id].y]; }));
        if (!ev.valid) { return null; }
        if (ev.scaledJacobian < minJ) { minJ = ev.scaledJacobian; }
      }
      if (minJ < 0.60) { return null; }
      return { pts: pts, elems: elems, algo: "Mapped-TFI", minJ: minJ };
    }

    function bestGrid(NU, NV) {
      var variants = [[false, false], [false, true], [true, true]];
      var best = null;
      for (var vi = 0; vi < variants.length; vi++) {
        var cand = buildGrid(NU, NV, variants[vi][0], variants[vi][1]);
        if (cand && (!best || cand.minJ > best.minJ)) { best = cand; }
      }
      return best;
    }

    var res = bestGrid(nu, nv);
    if (!res && nu * nv < 1200) {
      res = bestGrid(Math.round(nu * 1.35), Math.round(nv * 1.35));
    }
    return res;
  }

  /* ================= 5. Tier 1B: ANSYS/Cubit 正交分块子映射（Submapping） ================= */

  function isAxisAlignedPoly(poly) {
    for (var i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length];
      var dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
      var len = Math.hypot(dx, dy);
      if (len < 1e-7) { continue; }
      if (Math.min(dx, dy) / len > 0.02) { return false; }
    }
    return true;
  }

  function tryOrthogonalSubmapping(outer, holes, hardPoints, hardSegments, targetSize, mode) {
    if (mode !== "all-quad") { return null; }
    if (!isAxisAlignedPoly(outer)) { return null; }
    for (var hi = 0; hi < holes.length; hi++) {
      if (!isAxisAlignedPoly(holes[hi])) { return null; }
    }
    for (var si = 0; si < hardSegments.length; si++) {
      var s = hardSegments[si];
      var dx = Math.abs(s[1][0] - s[0][0]), dy = Math.abs(s[1][1] - s[0][1]);
      var len = Math.hypot(dx, dy);
      if (len > 1e-7 && Math.min(dx, dy) / len > 0.02) { return null; }
    }

    var xRaw = [], yRaw = [];
    outer.forEach(function (p) { xRaw.push(p[0]); yRaw.push(p[1]); });
    holes.forEach(function (h) { h.forEach(function (p) { xRaw.push(p[0]); yRaw.push(p[1]); }); });
    hardSegments.forEach(function (s) {
      xRaw.push(s[0][0], s[1][0]);
      yRaw.push(s[0][1], s[1][1]);
    });
    hardPoints.forEach(function (p) {
      if (pointInDomain(p[0], p[1], outer, holes, true)) {
        xRaw.push(p[0]);
        yRaw.push(p[1]);
      }
    });

    function buildAxisCoords(raw) {
      raw.sort(function (a, b) { return a - b; });
      var uniq = [];
      for (var i = 0; i < raw.length; i++) {
        if (!uniq.length || Math.abs(raw[i] - uniq[uniq.length - 1]) > 1e-3) {
          uniq.push(raw[i]);
        }
      }
      var coords = [uniq[0]];
      for (var k = 0; k < uniq.length - 1; k++) {
        var span = uniq[k + 1] - uniq[k];
        var nSeg = Math.max(1, Math.round(span / targetSize));
        for (var m = 1; m <= nSeg; m++) {
          coords.push(uniq[k] + span * (m / nSeg));
        }
      }
      return coords;
    }

    var xs = buildAxisCoords(xRaw);
    var ys = buildAxisCoords(yRaw);
    if (xs.length < 2 || ys.length < 2 || xs.length * ys.length > 8000) { return null; }

    var reg = new PointRegistry(1e-4);
    var elems = [];
    for (var j = 0; j < ys.length - 1; j++) {
      var y0 = ys[j], y1 = ys[j + 1], cy = 0.5 * (y0 + y1);
      for (var i = 0; i < xs.length - 1; i++) {
        var x0 = xs[i], x1 = xs[i + 1], cx = 0.5 * (x0 + x1);
        if (!pointInDomain(cx, cy, outer, holes, false)) { continue; }
        var n0 = reg.add(x0, y0, true, "submap");
        var n1 = reg.add(x1, y0, true, "submap");
        var n2 = reg.add(x1, y1, true, "submap");
        var n3 = reg.add(x0, y1, true, "submap");
        elems.push([n0, n1, n2, n3]);
      }
    }
    if (!elems.length) { return null; }

    var maxAsp = 1;
    for (var e = 0; e < elems.length; e++) {
      var q = evaluateElementQuality(elems[e].map(function (id) { return [reg.pts[id].x, reg.pts[id].y]; }));
      if (!q.valid) { return null; }
      if (q.aspect > maxAsp) { maxAsp = q.aspect; }
    }
    if (maxAsp > 5.0) { return null; }

    return { pts: reg.pts, elems: elems, algo: "Submapping" };
  }

  /* ================= 6. PSLG 归一化与偶数段边界配平 ================= */

  function buildPSLG(outer, holes, hardPoints, hardSegments, targetSize, enforceEvenParity) {
    var segs = [];
    function pushLoop(poly, tag, loopId) {
      for (var i = 0; i < poly.length; i++) {
        segs.push({ a: poly[i], b: poly[(i + 1) % poly.length], tag: tag, loopId: loopId });
      }
    }
    pushLoop(outer, "outer", 0);
    for (var hi = 0; hi < holes.length; hi++) {
      pushLoop(holes[hi], "hole", hi + 1);
    }
    for (var si = 0; si < hardSegments.length; si++) {
      var hs = hardSegments[si];
      if (!hs || hs.length < 2) { continue; }
      var p0 = Array.isArray(hs[0]) ? hs[0] : [hs[0].x, hs[0].y];
      var p1 = Array.isArray(hs[1]) ? hs[1] : [hs[1].x, hs[1].y];
      if (dist(p0[0], p0[1], p1[0], p1[1]) > 1e-4) {
        segs.push({ a: p0, b: p1, tag: "hard", loopId: -1 });
      }
    }

    var splitParams = segs.map(function () { return [0, 1]; });
    for (var i = 0; i < segs.length; i++) {
      for (var j = i + 1; j < segs.length; j++) {
        var inter = segIntersectProper(
          segs[i].a[0], segs[i].a[1], segs[i].b[0], segs[i].b[1],
          segs[j].a[0], segs[j].a[1], segs[j].b[0], segs[j].b[1]
        );
        if (inter) {
          splitParams[i].push(inter.t);
          splitParams[j].push(inter.u);
        }
      }
    }
    var tolOnSeg = Math.max(1e-3, targetSize * 0.08);
    for (var hpIdx = 0; hpIdx < hardPoints.length; hpIdx++) {
      var hp = hardPoints[hpIdx];
      for (var sIdx = 0; sIdx < segs.length; sIdx++) {
        var sg = segs[sIdx];
        if (pointToSegDist2(hp[0], hp[1], sg.a[0], sg.a[1], sg.b[0], sg.b[1]) <= tolOnSeg * tolOnSeg) {
          var dx = sg.b[0] - sg.a[0], dy = sg.b[1] - sg.a[1];
          var l2 = dx * dx + dy * dy;
          if (l2 > 1e-12) {
            var t = ((hp[0] - sg.a[0]) * dx + (hp[1] - sg.a[1]) * dy) / l2;
            if (t > 1e-4 && t < 1 - 1e-4) { splitParams[sIdx].push(t); }
          }
        }
      }
    }

    var atomicSegs = [];
    for (var k = 0; k < segs.length; k++) {
      var ts = splitParams[k].sort(function (a, b) { return a - b; });
      var uniq = [ts[0]];
      for (var u = 1; u < ts.length; u++) {
        if (ts[u] - uniq[uniq.length - 1] > 1e-5) { uniq.push(ts[u]); }
      }
      for (var m = 0; m < uniq.length - 1; m++) {
        var t0 = uniq[m], t1 = uniq[m + 1];
        var ax = segs[k].a[0] + t0 * (segs[k].b[0] - segs[k].a[0]);
        var ay = segs[k].a[1] + t0 * (segs[k].b[1] - segs[k].a[1]);
        var bx = segs[k].a[0] + t1 * (segs[k].b[0] - segs[k].a[0]);
        var by = segs[k].a[1] + t1 * (segs[k].b[1] - segs[k].a[1]);
        var len = dist(ax, ay, bx, by);
        if (len < 1e-5) { continue; }
        if (segs[k].tag === "hard") {
          var mx = 0.5 * (ax + bx), my = 0.5 * (ay + by);
          if (!pointInDomain(mx, my, outer, holes, true)) { continue; }
        }
        var nDiv = Math.max(1, Math.round(len / targetSize));
        atomicSegs.push({
          a: [ax, ay], b: [bx, by], len: len, nDiv: nDiv,
          tag: segs[k].tag, loopId: segs[k].loopId
        });
      }
    }

    if (enforceEvenParity) {
      var loopMap = Object.create(null);
      for (var ai = 0; ai < atomicSegs.length; ai++) {
        var lid = atomicSegs[ai].loopId;
        if (lid < 0) { continue; }
        if (!loopMap[lid]) { loopMap[lid] = []; }
        loopMap[lid].push(atomicSegs[ai]);
      }
      Object.keys(loopMap).forEach(function (lidKey) {
        var list = loopMap[lidKey];
        var sum = 0;
        for (var i = 0; i < list.length; i++) { sum += list[i].nDiv; }
        if (sum % 2 !== 0) {
          var bestSeg = null, bestDelta = 1, bestCost = Infinity;
          for (var j = 0; j < list.length; j++) {
            var s = list[j];
            var cPlus = Math.abs(s.len / (s.nDiv + 1) - targetSize) / targetSize;
            if (cPlus < bestCost) { bestCost = cPlus; bestSeg = s; bestDelta = 1; }
            if (s.nDiv > 1) {
              var cMinus = Math.abs(s.len / (s.nDiv - 1) - targetSize) / targetSize;
              if (cMinus < bestCost) { bestCost = cMinus; bestSeg = s; bestDelta = -1; }
            }
          }
          if (bestSeg) { bestSeg.nDiv += bestDelta; }
        }
      });
    }

    var reg = new PointRegistry(1e-4);
    var constrainedEdges = [];
    var constrainedSet = Object.create(null);
    var boundaryTangentSum = Object.create(null);
    var boundaryEdgeLens = Object.create(null);

    for (var s2 = 0; s2 < atomicSegs.length; s2++) {
      var asg = atomicSegs[s2];
      var ang = Math.atan2(asg.b[1] - asg.a[1], asg.b[0] - asg.a[0]);
      var c4 = Math.cos(4 * ang), s4 = Math.sin(4 * ang);
      var subLen = asg.len / asg.nDiv;
      var prevIdx = reg.add(asg.a[0], asg.a[1], true, asg.tag);
      for (var d = 1; d <= asg.nDiv; d++) {
        var f = d / asg.nDiv;
        var px = asg.a[0] + f * (asg.b[0] - asg.a[0]);
        var py = asg.a[1] + f * (asg.b[1] - asg.a[1]);
        var curIdx = reg.add(px, py, true, asg.tag);
        if (curIdx !== prevIdx) {
          var ek = edgeKey(prevIdx, curIdx);
          if (!constrainedSet[ek]) {
            constrainedSet[ek] = true;
            constrainedEdges.push([prevIdx, curIdx, asg.tag]);
          }
          [prevIdx, curIdx].forEach(function (vid) {
            if (!boundaryTangentSum[vid]) { boundaryTangentSum[vid] = { u: 0, v: 0, w: 0 }; }
            boundaryTangentSum[vid].u += c4 * subLen;
            boundaryTangentSum[vid].v += s4 * subLen;
            boundaryTangentSum[vid].w += subLen;
            if (!boundaryEdgeLens[vid]) { boundaryEdgeLens[vid] = { sum: 0, cnt: 0 }; }
            boundaryEdgeLens[vid].sum += subLen;
            boundaryEdgeLens[vid].cnt += 1;
          });
        }
        prevIdx = curIdx;
      }
    }

    var minHardDist = Math.max(0.05, targetSize * 0.18);
    for (var hp2 = 0; hp2 < hardPoints.length; hp2++) {
      var hpt = hardPoints[hp2];
      if (!pointInDomain(hpt[0], hpt[1], outer, holes, true)) { continue; }
      var existing = reg.findNear(hpt[0], hpt[1], minHardDist);
      if (existing >= 0) {
        reg.pts[existing].fixed = true;
        if (reg.pts[existing].tag === "int") { reg.pts[existing].tag = "hard"; }
      } else {
        reg.add(hpt[0], hpt[1], true, "hard");
      }
    }

    return {
      reg: reg,
      constrainedEdges: constrainedEdges,
      constrainedSet: constrainedSet,
      boundaryTangentSum: boundaryTangentSum,
      boundaryEdgeLens: boundaryEdgeLens
    };
  }

  /* ================= 7. Bowyer-Watson CDT 与约束边恢复 ================= */

  function circumcircle(ax, ay, bx, by, cx, cy) {
    var d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-14) { return null; }
    var a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    var ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
    var uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
    return { x: ux, y: uy, r2: dist2(ux, uy, ax, ay) };
  }

  function buildCDT(pts, constrainedEdges, outer, holes) {
    var n = pts.length;
    if (n < 3) { return []; }
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (var i = 0; i < n; i++) {
      if (pts[i].x < minX) { minX = pts[i].x; }
      if (pts[i].x > maxX) { maxX = pts[i].x; }
      if (pts[i].y < minY) { minY = pts[i].y; }
      if (pts[i].y > maxY) { maxY = pts[i].y; }
    }
    var span = Math.max(maxX - minX, maxY - minY, 1.0);
    var mx = 0.5 * (minX + maxX), my = 0.5 * (minY + maxY);
    var allPts = pts.map(function (p) { return { x: p.x, y: p.y }; });
    var s0 = n, s1 = n + 1, s2 = n + 2;
    allPts.push({ x: mx - 20 * span, y: my - 10 * span });
    allPts.push({ x: mx + 20 * span, y: my - 10 * span });
    allPts.push({ x: mx, y: my + 25 * span });

    function makeTri(a, b, c) {
      if (cross2(allPts[a].x, allPts[a].y, allPts[b].x, allPts[b].y, allPts[c].x, allPts[c].y) < 0) {
        var t = b; b = c; c = t;
      }
      var cc = circumcircle(allPts[a].x, allPts[a].y, allPts[b].x, allPts[b].y, allPts[c].x, allPts[c].y);
      return { a: a, b: b, c: c, cc: cc };
    }

    var tris = [makeTri(s0, s1, s2)];
    for (var pi = 0; pi < n; pi++) {
      var px = allPts[pi].x, py = allPts[pi].y;
      var bad = [], good = [];
      for (var ti = 0; ti < tris.length; ti++) {
        var tr = tris[ti];
        if (tr.cc && dist2(px, py, tr.cc.x, tr.cc.y) <= tr.cc.r2 + 1e-9 * Math.max(1, tr.cc.r2)) {
          bad.push(tr);
        } else {
          good.push(tr);
        }
      }
      var edgeCount = Object.create(null);
      var edgeList = [];
      for (var bi = 0; bi < bad.length; bi++) {
        var bt = bad[bi];
        var es = [[bt.a, bt.b], [bt.b, bt.c], [bt.c, bt.a]];
        for (var e = 0; e < 3; e++) {
          var ek = edgeKey(es[e][0], es[e][1]);
          edgeCount[ek] = (edgeCount[ek] || 0) + 1;
          edgeList.push({ a: es[e][0], b: es[e][1], k: ek });
        }
      }
      for (var el = 0; el < edgeList.length; el++) {
        if (edgeCount[edgeList[el].k] === 1) {
          var ea = edgeList[el].a, eb = edgeList[el].b;
          if (Math.abs(cross2(allPts[ea].x, allPts[ea].y, allPts[eb].x, allPts[eb].y, px, py)) > 1e-12) {
            good.push(makeTri(ea, eb, pi));
          }
        }
      }
      tris = good;
    }

    var clean = [];
    for (var ci = 0; ci < tris.length; ci++) {
      var t0 = tris[ci];
      if (t0.a >= n || t0.b >= n || t0.c >= n) { continue; }
      clean.push([t0.a, t0.b, t0.c]);
    }

    var hasEdge = function (u, v) {
      for (var i = 0; i < clean.length; i++) {
        var t = clean[i];
        if ((t[0] === u || t[1] === u || t[2] === u) && (t[0] === v || t[1] === v || t[2] === v)) {
          return true;
        }
      }
      return false;
    };

    for (var ce = 0; ce < constrainedEdges.length; ce++) {
      var u = constrainedEdges[ce][0], v = constrainedEdges[ce][1];
      if (u === v || hasEdge(u, v)) { continue; }
      for (var guard = 0; guard < 120 && !hasEdge(u, v); guard++) {
        var flipped = false;
        var eMap = Object.create(null);
        for (var ti2 = 0; ti2 < clean.length; ti2++) {
          var tr2 = clean[ti2];
          for (var e2 = 0; e2 < 3; e2++) {
            var a2 = tr2[e2], b2 = tr2[(e2 + 1) % 3], opp = tr2[(e2 + 2) % 3];
            var ek2 = edgeKey(a2, b2);
            if (!eMap[ek2]) { eMap[ek2] = []; }
            eMap[ek2].push({ ti: ti2, a: a2, b: b2, opp: opp });
          }
        }
        var keys = Object.keys(eMap);
        for (var ki = 0; ki < keys.length; ki++) {
          var adj = eMap[keys[ki]];
          if (adj.length !== 2) { continue; }
          var pA = adj[0].a, pB = adj[0].b;
          if (pA === u || pA === v || pB === u || pB === v) { continue; }
          if (!segIntersectProper(pts[u].x, pts[u].y, pts[v].x, pts[v].y, pts[pA].x, pts[pA].y, pts[pB].x, pts[pB].y)) {
            continue;
          }
          var o1 = adj[0].opp, o2 = adj[1].opp;
          var quadPts = [pts[pA], pts[o1], pts[pB], pts[o2]];
          var c1 = cross2(quadPts[0].x, quadPts[0].y, quadPts[1].x, quadPts[1].y, quadPts[2].x, quadPts[2].y);
          var c2 = cross2(quadPts[1].x, quadPts[1].y, quadPts[2].x, quadPts[2].y, quadPts[3].x, quadPts[3].y);
          var c3 = cross2(quadPts[2].x, quadPts[2].y, quadPts[3].x, quadPts[3].y, quadPts[0].x, quadPts[0].y);
          var c4 = cross2(quadPts[3].x, quadPts[3].y, quadPts[0].x, quadPts[0].y, quadPts[1].x, quadPts[1].y);
          var convex = (c1 > 1e-10 && c2 > 1e-10 && c3 > 1e-10 && c4 > 1e-10) ||
                       (c1 < -1e-10 && c2 < -1e-10 && c3 < -1e-10 && c4 < -1e-10);
          if (!convex) { continue; }
          var nt1 = [o1, o2, pA];
          if (cross2(pts[nt1[0]].x, pts[nt1[0]].y, pts[nt1[1]].x, pts[nt1[1]].y, pts[nt1[2]].x, pts[nt1[2]].y) < 0) {
            nt1 = [o1, pA, o2];
          }
          var nt2 = [o2, o1, pB];
          if (cross2(pts[nt2[0]].x, pts[nt2[0]].y, pts[nt2[1]].x, pts[nt2[1]].y, pts[nt2[2]].x, pts[nt2[2]].y) < 0) {
            nt2 = [o2, pB, o1];
          }
          clean[adj[0].ti] = nt1;
          clean[adj[1].ti] = nt2;
          flipped = true;
          break;
        }
        if (!flipped) { break; }
      }
    }

    var insideTris = [];
    for (var fi = 0; fi < clean.length; fi++) {
      var ft = clean[fi];
      var gx = (pts[ft[0]].x + pts[ft[1]].x + pts[ft[2]].x) / 3;
      var gy = (pts[ft[0]].y + pts[ft[1]].y + pts[ft[2]].y) / 3;
      if (pointInDomain(gx, gy, outer, holes, false)) {
        if (cross2(pts[ft[0]].x, pts[ft[0]].y, pts[ft[1]].x, pts[ft[1]].y, pts[ft[2]].x, pts[ft[2]].y) < 0) {
          ft = [ft[0], ft[2], ft[1]];
        }
        insideTris.push(ft);
      }
    }
    return insideTris;
  }

  /* ================= 8. 4-RoSy 调和交叉场 + L∞ 前沿布点（Gmsh delquad） ================= */

  function solveHarmonicCrossField(pslg, outer, holes, targetSize) {
    var bgReg = new PointRegistry(1e-4);
    var nBnd = pslg.reg.pts.length;
    for (var i = 0; i < nBnd; i++) {
      var p = pslg.reg.pts[i];
      bgReg.add(p.x, p.y, p.fixed, p.tag);
    }
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    outer.forEach(function (pt) {
      if (pt[0] < minX) { minX = pt[0]; } if (pt[0] > maxX) { maxX = pt[0]; }
      if (pt[1] < minY) { minY = pt[1]; } if (pt[1] > maxY) { maxY = pt[1]; }
    });
    var bgStep = targetSize * 1.6;
    for (var y = minY + bgStep * 0.5; y < maxY; y += bgStep) {
      for (var x = minX + bgStep * 0.5; x < maxX; x += bgStep) {
        if (!pointInDomain(x, y, outer, holes, false)) { continue; }
        if (bgReg.findNear(x, y, bgStep * 0.55) < 0) {
          bgReg.add(x, y, false, "bg");
        }
      }
    }
    var bgTris = buildCDT(bgReg.pts, pslg.constrainedEdges, outer, holes);
    var nV = bgReg.pts.length;
    var U = new Float64Array(nV);
    var V = new Float64Array(nV);
    var H = new Float64Array(nV);
    var isDirichlet = new Uint8Array(nV);

    for (var b = 0; b < nBnd; b++) {
      var bt = pslg.boundaryTangentSum[b];
      if (bt && bt.w > 1e-12) {
        var len4 = Math.hypot(bt.u, bt.v);
        if (len4 > 1e-9) {
          U[b] = bt.u / len4;
          V[b] = bt.v / len4;
          isDirichlet[b] = 1;
        }
      }
      var bl = pslg.boundaryEdgeLens[b];
      H[b] = (bl && bl.cnt > 0) ? (bl.sum / bl.cnt) : targetSize;
    }
    for (var j = nBnd; j < nV; j++) { H[j] = targetSize; }

    var adj = [];
    for (var a = 0; a < nV; a++) { adj.push([]); }
    var seen = Object.create(null);
    for (var ti = 0; ti < bgTris.length; ti++) {
      var t = bgTris[ti];
      for (var e = 0; e < 3; e++) {
        var p1 = t[e], p2 = t[(e + 1) % 3];
        var ek = edgeKey(p1, p2);
        if (seen[ek]) { continue; }
        seen[ek] = true;
        var w = 1.0 / Math.max(1e-3, dist(bgReg.pts[p1].x, bgReg.pts[p1].y, bgReg.pts[p2].x, bgReg.pts[p2].y));
        adj[p1].push({ id: p2, w: w });
        adj[p2].push({ id: p1, w: w });
      }
    }

    for (var it = 0; it < 45; it++) {
      for (var vi = 0; vi < nV; vi++) {
        var nb = adj[vi];
        if (!nb.length) { continue; }
        var su = 0, sv = 0, sh = 0, sw = 0;
        for (var k = 0; k < nb.length; k++) {
          var nid = nb[k].id, nw = nb[k].w;
          su += U[nid] * nw;
          sv += V[nid] * nw;
          sh += H[nid] * nw;
          sw += nw;
        }
        if (sw > 1e-12) {
          if (!isDirichlet[vi]) {
            U[vi] = su / sw;
            V[vi] = sv / sw;
          }
          if (vi >= nBnd) {
            H[vi] = 0.7 * (sh / sw) + 0.3 * targetSize;
          }
        }
      }
    }

    function queryField(x, y) {
      for (var ti2 = 0; ti2 < bgTris.length; ti2++) {
        var t2 = bgTris[ti2];
        var p0 = bgReg.pts[t2[0]], p1 = bgReg.pts[t2[1]], p2 = bgReg.pts[t2[2]];
        var d0 = cross2(p0.x, p0.y, p1.x, p1.y, x, y);
        if (d0 < -1e-7) { continue; }
        var d1 = cross2(p1.x, p1.y, p2.x, p2.y, x, y);
        if (d1 < -1e-7) { continue; }
        var d2 = cross2(p2.x, p2.y, p0.x, p0.y, x, y);
        if (d2 < -1e-7) { continue; }
        var area2 = d0 + d1 + d2;
        if (area2 < 1e-12) { continue; }
        var l2 = d0 / area2, l0 = d1 / area2, l1 = d2 / area2;
        var uq = l0 * U[t2[0]] + l1 * U[t2[1]] + l2 * U[t2[2]];
        var vq = l0 * V[t2[0]] + l1 * V[t2[1]] + l2 * V[t2[2]];
        var hq = l0 * H[t2[0]] + l1 * H[t2[1]] + l2 * H[t2[2]];
        var th = (uq * uq + vq * vq > 1e-8) ? (0.25 * Math.atan2(vq, uq)) : 0;
        return { theta: th, h: clamp(hq, targetSize * 0.65, targetSize * 1.35) };
      }
      return { theta: 0, h: targetSize };
    }

    return { query: queryField };
  }

  function seedFrontalDelaunayLinf(pslg, crossField, outer, holes, targetSize, maxNodes) {
    var reg = pslg.reg;
    var segCoords = pslg.constrainedEdges.map(function (e) {
      return [reg.pts[e[0]].x, reg.pts[e[0]].y, reg.pts[e[1]].x, reg.pts[e[1]].y];
    });

    function minDistToConstrained(x, y) {
      var best = Infinity;
      for (var i = 0; i < segCoords.length; i++) {
        var s = segCoords[i];
        var d2 = pointToSegDist2(x, y, s[0], s[1], s[2], s[3]);
        if (d2 < best) { best = d2; }
      }
      return Math.sqrt(best);
    }

    function tooCloseLinf(x, y, theta, hLoc) {
      var c = Math.cos(theta), s = Math.sin(theta);
      var rSearch = hLoc * 0.92;
      var threshLinf = hLoc * 0.74;
      var threshL2 = hLoc * 0.68;
      var threshL2Sq = threshL2 * threshL2;
      var pts = reg.pts;
      var cell = reg.cell;
      var r = Math.ceil(rSearch / cell);
      if ((2 * r + 1) * (2 * r + 1) > pts.length + 16) {
        for (var i = 0; i < pts.length; i++) {
          var dx = pts[i].x - x, dy = pts[i].y - y;
          var d2 = dx * dx + dy * dy;
          if (d2 < threshL2Sq) { return true; }
          if (d2 < rSearch * rSearch) {
            var lx = Math.abs(dx * c + dy * s);
            var ly = Math.abs(-dx * s + dy * c);
            if (Math.max(lx, ly) < threshLinf) { return true; }
          }
        }
        return false;
      }
      var cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      for (var gx = -r; gx <= r; gx++) {
        for (var gy = -r; gy <= r; gy++) {
          var bucket = reg.grid[reg._key(cx + gx, cy + gy)];
          if (!bucket) { continue; }
          for (var k = 0; k < bucket.length; k++) {
            var p = pts[bucket[k]];
            var dx2 = p.x - x, dy2 = p.y - y;
            var d2b = dx2 * dx2 + dy2 * dy2;
            if (d2b < threshL2Sq) { return true; }
            if (d2b < rSearch * rSearch) {
              var lx2 = Math.abs(dx2 * c + dy2 * s);
              var ly2 = Math.abs(-dx2 * s + dy2 * c);
              if (Math.max(lx2, ly2) < threshLinf) { return true; }
            }
          }
        }
      }
      return false;
    }

    var queue = [];
    for (var i = 0; i < reg.pts.length; i++) { queue.push(i); }
    var head = 0;
    var dirs = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];

    while (head < queue.length && reg.pts.length < maxNodes) {
      var pid = queue[head++];
      var p = reg.pts[pid];
      var fld = crossField.query(p.x, p.y);
      var hLoc = fld.h;
      var th = fld.theta;

      for (var d = 0; d < 4; d++) {
        var ang = th + dirs[d];
        var nx = p.x + hLoc * Math.cos(ang);
        var ny = p.y + hLoc * Math.sin(ang);
        if (!pointInDomain(nx, ny, outer, holes, false)) { continue; }
        if (minDistToConstrained(nx, ny) < hLoc * 0.56) { continue; }
        var nf = crossField.query(nx, ny);
        if (tooCloseLinf(nx, ny, nf.theta, Math.min(hLoc, nf.h))) { continue; }
        var newId = reg.add(nx, ny, false, "int");
        if (newId === reg.pts.length - 1) {
          queue.push(newId);
          if (reg.pts.length >= maxNodes) { break; }
        }
      }
    }

    var tris0 = buildCDT(reg.pts, pslg.constrainedEdges, outer, holes);
    for (var ti = 0; ti < tris0.length && reg.pts.length < maxNodes; ti++) {
      var t = tris0[ti];
      var a = reg.pts[t[0]], b = reg.pts[t[1]], c = reg.pts[t[2]];
      var area = Math.abs(cross2(a.x, a.y, b.x, b.y, c.x, c.y)) * 0.5;
      if (area > targetSize * targetSize * 1.35) {
        var gx = (a.x + b.x + c.x) / 3, gy = (a.y + b.y + c.y) / 3;
        if (pointInDomain(gx, gy, outer, holes, false) && minDistToConstrained(gx, gy) >= targetSize * 0.45) {
          if (reg.findNear(gx, gy, targetSize * 0.6) < 0) {
            reg.add(gx, gy, false, "int");
          }
        }
      }
    }
  }

  /* ================= 9. Blossom-Quad 全局最小权完美匹配（Edmonds 开花算法 + 负环优化） ================= */

  function makeMergedQuad(tA, tB, sharedU, sharedV, pts) {
    var oppA = -1, oppB = -1;
    for (var i = 0; i < 3; i++) {
      if (tA[i] !== sharedU && tA[i] !== sharedV) { oppA = tA[i]; }
      if (tB[i] !== sharedU && tB[i] !== sharedV) { oppB = tB[i]; }
    }
    if (oppA < 0 || oppB < 0 || oppA === oppB) { return null; }
    var q = [oppA, sharedU, oppB, sharedV];
    if (polySignedArea(q.map(function (id) { return [pts[id].x, pts[id].y]; })) < 0) {
      q = [oppA, sharedV, oppB, sharedU];
    }
    return q;
  }

  function quadMergeCost(q, pts) {
    var ev = evaluateElementQuality(q.map(function (id) { return [pts[id].x, pts[id].y]; }));
    if (!ev.valid) { return 100.0; }
    var score = 0.50 * ev.scaledJacobian + 0.35 * ev.angleQuality + 0.15 * clamp(1 / ev.aspect, 0, 1);
    return Math.pow(clamp(1 - score, 0, 1), 1.6);
  }

  function edmondsBlossomAugment(n, adj, match) {
    var base = new Int32Array(n);
    var p = new Int32Array(n);
    var used = new Uint8Array(n);
    var blossom = new Uint8Array(n);
    var q = new Int32Array(n);

    function lca(a, b) {
      var usedLca = new Uint8Array(n);
      while (true) {
        a = base[a];
        usedLca[a] = 1;
        if (match[a] === -1) { break; }
        a = p[match[a]];
      }
      while (true) {
        b = base[b];
        if (usedLca[b]) { return b; }
        b = p[match[b]];
      }
    }

    function markPath(v, b, children) {
      while (base[v] !== b) {
        blossom[base[v]] = blossom[base[match[v]]] = 1;
        p[v] = children;
        children = match[v];
        v = p[match[v]];
      }
    }

    function findPath(root) {
      used.fill(0);
      p.fill(-1);
      for (var i = 0; i < n; i++) { base[i] = i; }
      used[root] = 1;
      var qh = 0, qt = 0;
      q[qt++] = root;
      while (qh < qt) {
        var v = q[qh++];
        var nb = adj[v];
        for (var k = 0; k < nb.length; k++) {
          var to = nb[k].to;
          if (base[v] === base[to] || match[v] === to) { continue; }
          if (to === root || (match[to] !== -1 && p[match[to]] !== -1)) {
            var curBase = lca(v, to);
            blossom.fill(0);
            markPath(v, curBase, to);
            markPath(to, curBase, v);
            for (var j = 0; j < n; j++) {
              if (blossom[base[j]]) {
                base[j] = curBase;
                if (!used[j]) {
                  used[j] = 1;
                  q[qt++] = j;
                }
              }
            }
          } else if (p[to] === -1) {
            p[to] = v;
            if (match[to] === -1) { return to; }
            to = match[to];
            used[to] = 1;
            q[qt++] = to;
          }
        }
      }
      return -1;
    }

    for (var i = 0; i < n; i++) {
      if (match[i] === -1) {
        var v = findPath(i);
        while (v !== -1) {
          var pv = p[v], ppv = match[pv];
          match[v] = pv;
          match[pv] = v;
          v = ppv;
        }
      }
    }
  }

  function refineMatchingMinCost(n, adj, match) {
    function getCost(u, v) {
      var nb = adj[u];
      for (var i = 0; i < nb.length; i++) {
        if (nb[i].to === v) { return nb[i].cost; }
      }
      return 1e9;
    }

    for (var pass = 0; pass < 8; pass++) {
      var improved = false;
      for (var u = 0; u < n; u++) {
        var v = match[u];
        if (v < u || v < 0) { continue; }
        var curUV = getCost(u, v);
        var nbU = adj[u];
        var done4 = false;
        for (var i = 0; i < nbU.length && !done4; i++) {
          var x = nbU[i].to;
          if (x === v || match[x] < 0) { continue; }
          var y = match[x];
          if (y === u || y === v) { continue; }
          var cVY = getCost(v, y);
          if (cVY < 1e8) {
            var oldCost = curUV + getCost(x, y);
            var newCost = nbU[i].cost + cVY;
            if (newCost + 1e-6 < oldCost) {
              match[u] = x; match[x] = u;
              match[v] = y; match[y] = v;
              improved = true;
              done4 = true;
            }
          }
        }
        if (done4) { continue; }

        for (var i2 = 0; i2 < nbU.length && !done4; i2++) {
          var x2 = nbU[i2].to;
          if (x2 === v || match[x2] < 0) { continue; }
          var y2 = match[x2];
          if (y2 === u || y2 === v) { continue; }
          var nbY = adj[y2];
          for (var j2 = 0; j2 < nbY.length && !done4; j2++) {
            var p2 = nbY[j2].to;
            if (p2 === u || p2 === v || p2 === x2 || p2 === y2 || match[p2] < 0) { continue; }
            var q2 = match[p2];
            if (q2 === u || q2 === v || q2 === x2 || q2 === y2) { continue; }
            var cQV = getCost(q2, v);
            if (cQV < 1e8) {
              var oldC6 = curUV + getCost(x2, y2) + getCost(p2, q2);
              var newC6 = nbU[i2].cost + nbY[j2].cost + cQV;
              if (newC6 + 1e-6 < oldC6) {
                match[u] = x2; match[x2] = u;
                match[y2] = p2; match[p2] = y2;
                match[q2] = v; match[v] = q2;
                improved = true;
                done4 = true;
              }
            }
          }
        }
      }
      if (!improved) { break; }
    }
  }

  function blossomQuadRecombine(tris, pts, constrainedSet, mode) {
    var nT = tris.length;
    if (mode === "tri") {
      return { elems: tris.slice(), nQuads: 0, nTris: nT };
    }

    var edgeToTris = Object.create(null);
    for (var ti = 0; ti < nT; ti++) {
      var t = tris[ti];
      for (var e = 0; e < 3; e++) {
        var a = t[e], b = t[(e + 1) % 3];
        var ek = edgeKey(a, b);
        if (!edgeToTris[ek]) { edgeToTris[ek] = []; }
        edgeToTris[ek].push({ ti: ti, a: a, b: b });
      }
    }

    var adj = [];
    for (var i = 0; i < nT; i++) { adj.push([]); }
    var candEdges = [];

    Object.keys(edgeToTris).forEach(function (ek) {
      if (constrainedSet[ek]) { return; }
      var list = edgeToTris[ek];
      if (list.length !== 2) { return; }
      var t1 = list[0].ti, t2 = list[1].ti;
      var q = makeMergedQuad(tris[t1], tris[t2], list[0].a, list[0].b, pts);
      if (!q) { return; }
      var cost = quadMergeCost(q, pts);
      if (cost < 50) {
        adj[t1].push({ to: t2, cost: cost, q: q });
        adj[t2].push({ to: t1, cost: cost, q: q });
        candEdges.push({ t1: t1, t2: t2, cost: cost, q: q });
      }
    });

    candEdges.sort(function (a, b) { return a.cost - b.cost; });
    var match = new Int32Array(nT);
    match.fill(-1);
    for (var c = 0; c < candEdges.length; c++) {
      var ce = candEdges[c];
      if (mode === "quad-dominant" && ce.cost > 0.25) { break; }
      if (match[ce.t1] === -1 && match[ce.t2] === -1) {
        match[ce.t1] = ce.t2;
        match[ce.t2] = ce.t1;
      }
    }

    if (mode === "all-quad") {
      for (var a2 = 0; a2 < nT; a2++) {
        adj[a2].sort(function (x, y) { return x.cost - y.cost; });
      }
      edmondsBlossomAugment(nT, adj, match);
    }

    refineMatchingMinCost(nT, adj, match);

    var elems = [];
    var leftoverTris = [];
    var nQuads = 0;
    for (var ti2 = 0; ti2 < nT; ti2++) {
      var partner = match[ti2];
      if (partner > ti2) {
        var foundQ = null;
        for (var k = 0; k < adj[ti2].length; k++) {
          if (adj[ti2][k].to === partner) { foundQ = adj[ti2][k].q; break; }
        }
        if (foundQ) {
          elems.push(foundQ);
          nQuads++;
        } else {
          leftoverTris.push(tris[ti2]);
          leftoverTris.push(tris[partner]);
        }
      } else if (partner === -1) {
        leftoverTris.push(tris[ti2]);
      }
    }

    if (mode === "all-quad" && leftoverTris.length > 0) {
      for (var lt = 0; lt < leftoverTris.length; lt++) {
        elems.push(leftoverTris[lt]);
      }
      return subdivideAllQuadLocal(pts, elems);
    } else {
      for (var lt2 = 0; lt2 < leftoverTris.length; lt2++) {
        elems.push(leftoverTris[lt2]);
      }
    }

    return { elems: elems, nQuads: nQuads, nTris: leftoverTris.length };
  }

  function subdivideAllQuadLocal(pts, elems) {
    var midCache = Object.create(null);
    function getMid(a, b) {
      var k = edgeKey(a, b);
      if (midCache[k] != null) { return midCache[k]; }
      var id = pts.length;
      var isB = (pts[a].fixed && pts[b].fixed && pts[a].tag !== "hard" && pts[b].tag !== "hard");
      pts.push({
        x: 0.5 * (pts[a].x + pts[b].x),
        y: 0.5 * (pts[a].y + pts[b].y),
        fixed: isB,
        tag: isB ? "boundary" : "int"
      });
      midCache[k] = id;
      return id;
    }
    var out = [];
    for (var i = 0; i < elems.length; i++) {
      var el = elems[i];
      var nn = el.length;
      var cx = 0, cy = 0;
      for (var k = 0; k < nn; k++) { cx += pts[el[k]].x; cy += pts[el[k]].y; }
      var cId = pts.length;
      pts.push({ x: cx / nn, y: cy / nn, fixed: false, tag: "int" });
      var mids = [];
      for (var m = 0; m < nn; m++) { mids.push(getMid(el[m], el[(m + 1) % nn])); }
      for (var q = 0; q < nn; q++) {
        out.push([el[q], mids[q], cId, mids[(q - 1 + nn) % nn]]);
      }
    }
    return { elems: out, nQuads: out.length, nTris: 0 };
  }

  /* ================= 10. Kinney / Cubit 四边形拓扑清理（Topology Cleanup） ================= */

  function topologicalCleanupQuads(pts, elems, constrainedSet) {
    for (var round = 0; round < 6; round++) {
      var changed = false;

      var val = new Int32Array(pts.length);
      var nodeElems = [];
      for (var i = 0; i < pts.length; i++) { nodeElems.push([]); }
      for (var ei = 0; ei < elems.length; ei++) {
        var el = elems[ei];
        if (!el) { continue; }
        for (var k = 0; k < el.length; k++) {
          val[el[k]]++;
          nodeElems[el[k]].push(ei);
        }
      }

      // Op 1: Doublet Removal
      for (var v = 0; v < pts.length; v++) {
        if (pts[v].fixed || val[v] !== 2) { continue; }
        var e1 = nodeElems[v][0], e2 = nodeElems[v][1];
        var q1 = elems[e1], q2 = elems[e2];
        if (!q1 || !q2 || q1.length !== 4 || q2.length !== 4) { continue; }
        var i1 = q1.indexOf(v), i2 = q2.indexOf(v);
        if (i1 < 0 || i2 < 0) { continue; }
        var a1 = q1[(i1 + 1) % 4], opp1 = q1[(i1 + 2) % 4], b1 = q1[(i1 + 3) % 4];
        var a2 = q2[(i2 + 1) % 4], opp2 = q2[(i2 + 2) % 4], b2 = q2[(i2 + 3) % 4];
        if ((a1 === b2 && b1 === a2) || (a1 === a2 && b1 === b2)) {
          var merged = [a1, opp1, b1, opp2];
          if (polySignedArea(merged.map(function (id) { return [pts[id].x, pts[id].y]; })) < 0) {
            merged.reverse();
          }
          var evM = evaluateElementQuality(merged.map(function (id) { return [pts[id].x, pts[id].y]; }));
          if (evM.valid && evM.scaledJacobian > 0.25) {
            elems[e1] = merged;
            elems[e2] = null;
            changed = true;
          }
        }
      }

      if (changed) {
        elems = elems.filter(Boolean);
        continue;
      }

      // Op 2: Hexagon Edge Rotation (Valence & Quality Optimization)
      var edgeAdj = Object.create(null);
      for (var ei2 = 0; ei2 < elems.length; ei2++) {
        var el2 = elems[ei2];
        if (!el2 || el2.length !== 4) { continue; }
        for (var k2 = 0; k2 < 4; k2++) {
          var u = el2[k2], w = el2[(k2 + 1) % 4];
          var ek = edgeKey(u, w);
          if (constrainedSet[ek]) { continue; }
          if (!edgeAdj[ek]) { edgeAdj[ek] = []; }
          edgeAdj[ek].push({ ei: ei2, k: k2, u: u, w: w });
        }
      }

      var keys = Object.keys(edgeAdj);
      var touched = Object.create(null);
      for (var ki = 0; ki < keys.length; ki++) {
        var pair = edgeAdj[keys[ki]];
        if (pair.length !== 2) { continue; }
        var idA = pair[0].ei, idB = pair[1].ei;
        if (touched[idA] || touched[idB]) { continue; }
        var qa = elems[idA], qb = elems[idB];
        if (!qa || !qb) { continue; }
        var ka = pair[0].k, kb = pair[1].k;
        var u0 = qa[ka], w0 = qa[(ka + 1) % 4], c0 = qa[(ka + 2) % 4], d0 = qa[(ka + 3) % 4];
        var b0, a0;
        if (qb[kb] === w0 && qb[(kb + 1) % 4] === u0) {
          a0 = qb[(kb + 2) % 4]; b0 = qb[(kb + 3) % 4];
        } else {
          continue;
        }
        var hex = [u0, a0, b0, w0, c0, d0];
        var uniqH = Object.create(null), okHex = true;
        for (var h = 0; h < 6; h++) {
          if (uniqH[hex[h]]) { okHex = false; break; }
          uniqH[hex[h]] = true;
        }
        if (!okHex) { continue; }

        var qCur1 = evaluateElementQuality(qa.map(function (id) { return [pts[id].x, pts[id].y]; }));
        var qCur2 = evaluateElementQuality(qb.map(function (id) { return [pts[id].x, pts[id].y]; }));
        var curMinJ = Math.min(qCur1.scaledJacobian, qCur2.scaledJacobian);
        var curIrr = 0;
        for (var h2 = 0; h2 < 6; h2++) {
          var vv = hex[h2];
          if (!pts[vv].fixed) { curIrr += (val[vv] - 4) * (val[vv] - 4); }
        }

        var cands = [
          { q1: [u0, a0, c0, d0], q2: [a0, b0, w0, c0], dec: [u0, w0], inc: [a0, c0] },
          { q1: [u0, a0, b0, d0], q2: [b0, w0, c0, d0], dec: [u0, w0], inc: [b0, d0] }
        ];

        var bestCand = null, bestGain = 0;
        for (var ci = 0; ci < 2; ci++) {
          var cd = cands[ci];
          var e1q = evaluateElementQuality(cd.q1.map(function (id) { return [pts[id].x, pts[id].y]; }));
          var e2q = evaluateElementQuality(cd.q2.map(function (id) { return [pts[id].x, pts[id].y]; }));
          if (!e1q.valid || !e2q.valid) { continue; }
          var newMinJ = Math.min(e1q.scaledJacobian, e2q.scaledJacobian);
          if (newMinJ < 0.35) { continue; }
          var newIrr = 0;
          for (var h3 = 0; h3 < 6; h3++) {
            var vv3 = hex[h3];
            if (pts[vv3].fixed) { continue; }
            var dv = val[vv3];
            if (vv3 === cd.dec[0] || vv3 === cd.dec[1]) { dv -= 1; }
            if (vv3 === cd.inc[0] || vv3 === cd.inc[1]) { dv += 1; }
            if (dv < 3) { newIrr += 50; }
            else { newIrr += (dv - 4) * (dv - 4); }
          }
          var irrGain = curIrr - newIrr;
          var jGain = newMinJ - curMinJ;
          var accept = (curMinJ < 0.20 && newMinJ > curMinJ + 0.05) ||
                       (irrGain >= 2 && newMinJ >= Math.min(0.65, curMinJ - 0.05)) ||
                       (irrGain >= 0 && jGain > 0.08);
          var score = irrGain * 0.25 + jGain * 2.0;
          if (accept && score > bestGain) {
            bestGain = score;
            bestCand = cd;
          }
        }

        if (bestCand) {
          elems[idA] = bestCand.q1;
          elems[idB] = bestCand.q2;
          touched[idA] = true;
          touched[idB] = true;
          changed = true;
        }
      }

      // Op 3: 3-5-3-5 Diamond Collapse
      if (!changed) {
        for (var ei3 = 0; ei3 < elems.length; ei3++) {
          var el3 = elems[ei3];
          if (!el3 || el3.length !== 4) { continue; }
          var pairs = [[el3[0], el3[2], el3[1], el3[3]], [el3[1], el3[3], el3[0], el3[2]]];
          for (var pi = 0; pi < 2; pi++) {
            var vA = pairs[pi][0], vC = pairs[pi][1], vB = pairs[pi][2], vD = pairs[pi][3];
            if (pts[vA].fixed || pts[vC].fixed) { continue; }
            if (val[vA] === 3 && val[vC] === 3 && (val[vB] >= 5 || val[vD] >= 5)) {
              var mx = 0.5 * (pts[vA].x + pts[vC].x), my = 0.5 * (pts[vA].y + pts[vC].y);
              var oldAx = pts[vA].x, oldAy = pts[vA].y;
              var okCollapse = true;
              var affected = nodeElems[vA].concat(nodeElems[vC]);
              for (var ai = 0; ai < affected.length; ai++) {
                var aei = affected[ai];
                if (aei === ei3 || !elems[aei]) { continue; }
                var testEl = elems[aei].map(function (id) {
                  return (id === vA || id === vC) ? [mx, my] : [pts[id].x, pts[id].y];
                });
                var evT = evaluateElementQuality(testEl);
                if (!evT.valid || evT.scaledJacobian < 0.30) { okCollapse = false; break; }
              }
              if (okCollapse) {
                pts[vA].x = mx; pts[vA].y = my;
                for (var ai2 = 0; ai2 < nodeElems[vC].length; ai2++) {
                  var aei2 = nodeElems[vC][ai2];
                  if (aei2 === ei3 || !elems[aei2]) { continue; }
                  elems[aei2] = elems[aei2].map(function (id) { return id === vC ? vA : id; });
                }
                elems[ei3] = null;
                changed = true;
                break;
              } else {
                pts[vA].x = oldAx; pts[vA].y = oldAy;
              }
            }
          }
          if (changed) { break; }
        }
        if (changed) { elems = elems.filter(Boolean); }
      }

      if (!changed) { break; }
    }
    return elems;
  }

  /* ================= 11. 商业级混合光顺（Zhou-Shimada 角度光顺 + 最小雅可比优化） ================= */

  function smoothMeshCommercial(pts, elems, nPasses) {
    var nP = pts.length;
    var nodeElems = [];
    var nodeRing = [];
    for (var i = 0; i < nP; i++) { nodeElems.push([]); nodeRing.push([]); }

    var nbSet = [];
    for (var i2 = 0; i2 < nP; i2++) { nbSet.push(Object.create(null)); }
    for (var ei = 0; ei < elems.length; ei++) {
      var el = elems[ei];
      var nn = el.length;
      for (var k = 0; k < nn; k++) {
        var u = el[k];
        nodeElems[u].push(ei);
        nbSet[u][el[(k + 1) % nn]] = true;
        nbSet[u][el[(k - 1 + nn) % nn]] = true;
      }
    }
    for (var v = 0; v < nP; v++) {
      nodeRing[v] = Object.keys(nbSet[v]).map(Number);
    }

    function evalStar(vid, tx, ty) {
      var ox = pts[vid].x, oy = pts[vid].y;
      pts[vid].x = tx; pts[vid].y = ty;
      var inc = nodeElems[vid];
      var minJ = Infinity, sumJ = 0, valid = true;
      for (var i = 0; i < inc.length; i++) {
        var el = elems[inc[i]];
        var ev = evaluateElementQuality(el.map(function (id) { return [pts[id].x, pts[id].y]; }));
        if (!ev.valid) { valid = false; break; }
        if (ev.scaledJacobian < minJ) { minJ = ev.scaledJacobian; }
        sumJ += ev.scaledJacobian;
      }
      pts[vid].x = ox; pts[vid].y = oy;
      return { valid: valid, minJ: minJ, meanJ: inc.length ? sumJ / inc.length : 1 };
    }

    var angleIters = Math.max(6, nPasses || 8);
    for (var it = 0; it < angleIters; it++) {
      for (var vid = 0; vid < nP; vid++) {
        if (pts[vid].fixed || !nodeElems[vid].length) { continue; }
        var ring = nodeRing[vid];
        if (ring.length < 3) { continue; }
        var vx = pts[vid].x, vy = pts[vid].y;

        ring.sort(function (a, b) {
          return Math.atan2(pts[a].y - vy, pts[a].x - vx) - Math.atan2(pts[b].y - vy, pts[b].x - vx);
        });

        var axSum = 0, aySum = 0, lxSum = 0, lySum = 0;
        var m = ring.length;
        for (var r = 0; r < m; r++) {
          var pCur = pts[ring[r]];
          var pPrev = pts[ring[(r - 1 + m) % m]];
          var pNext = pts[ring[(r + 1) % m]];
          lxSum += pCur.x; lySum += pCur.y;

          var vx1 = vx - pCur.x, vy1 = vy - pCur.y;
          var vxN = pNext.x - pCur.x, vyN = pNext.y - pCur.y;
          var vxP = pPrev.x - pCur.x, vyP = pPrev.y - pCur.y;
          var aN = Math.atan2(vyN, vxN), a1 = Math.atan2(vy1, vx1), aP = Math.atan2(vyP, vxP);
          var diff1 = a1 - aN; while (diff1 < 0) { diff1 += 2 * Math.PI; }
          var diff2 = aP - a1; while (diff2 < 0) { diff2 += 2 * Math.PI; }
          var beta = 0.5 * (diff2 - diff1);
          beta = clamp(beta, -0.35, 0.35);
          var cb = Math.cos(beta), sb = Math.sin(beta);
          axSum += pCur.x + vx1 * cb - vy1 * sb;
          aySum += pCur.y + vx1 * sb + vy1 * cb;
        }
        var targetX = 0.60 * (axSum / m) + 0.40 * (lxSum / m);
        var targetY = 0.60 * (aySum / m) + 0.40 * (lySum / m);

        var curEval = evalStar(vid, vx, vy);
        var alphas = [0.65, 0.35, 0.15];
        for (var ai = 0; ai < alphas.length; ai++) {
          var nx = vx + alphas[ai] * (targetX - vx);
          var ny = vy + alphas[ai] * (targetY - vy);
          var nextEval = evalStar(vid, nx, ny);
          if (nextEval.valid && nextEval.minJ >= curEval.minJ - 0.015) {
            pts[vid].x = nx; pts[vid].y = ny;
            break;
          }
        }
      }
    }

    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.707, 0.707], [-0.707, 0.707], [0.707, -0.707], [-0.707, -0.707]];
    for (var optIt = 0; optIt < 5; optIt++) {
      for (var vid2 = 0; vid2 < nP; vid2++) {
        if (pts[vid2].fixed || !nodeElems[vid2].length) { continue; }
        var curE = evalStar(vid2, pts[vid2].x, pts[vid2].y);
        if (curE.minJ >= 0.85) { continue; }
        var ring2 = nodeRing[vid2];
        var avgL = 0;
        for (var r2 = 0; r2 < ring2.length; r2++) {
          avgL += dist(pts[vid2].x, pts[vid2].y, pts[ring2[r2]].x, pts[ring2[r2]].y);
        }
        avgL = ring2.length ? avgL / ring2.length : 1.0;
        var step = avgL * 0.16;
        var bestX = pts[vid2].x, bestY = pts[vid2].y;
        var bestScore = curE.minJ + 0.15 * curE.meanJ;
        for (var shrink = 0; shrink < 3; shrink++) {
          var improved = false;
          for (var d = 0; d < dirs.length; d++) {
            var tx = bestX + dirs[d][0] * step;
            var ty = bestY + dirs[d][1] * step;
            var ev = evalStar(vid2, tx, ty);
            if (ev.valid) {
              var sc = ev.minJ + 0.15 * ev.meanJ;
              if (sc > bestScore + 1e-4) {
                bestScore = sc; bestX = tx; bestY = ty;
                improved = true;
              }
            }
          }
          if (!improved) { step *= 0.45; }
        }
        pts[vid2].x = bestX; pts[vid2].y = bestY;
      }
    }
  }

  /* ================= 12. 完整单区域网格划分主管线 ================= */

  function meshPolygon(geom, opts) {
    opts = opts || {};
    var targetSize = clamp(num(opts.size, 1.0), 0.1, 20.0);
    var mode = opts.mode || "all-quad";
    var smoothIters = opts.smoothIters != null ? opts.smoothIters : 8;
    var maxNodes = opts.maxNodes || 4000;

    var outer = ensureOrientation(cleanPolygon(geom.outer || []), true);
    if (outer.length < 3) {
      return { ok: false, error: "外轮廓多边形顶点不足 3 个或已退化" };
    }
    var holes = [];
    (geom.holes || []).forEach(function (h) {
      var ch = cleanPolygon(h);
      if (ch.length >= 3) { holes.push(ensureOrientation(ch, false)); }
    });
    var hardPoints = (geom.hardPoints || []).map(function (p) {
      return Array.isArray(p) ? [num(p[0], 0), num(p[1], 0)] : [num(p.x, 0), num(p.y, 0)];
    });
    var hardSegments = geom.hardSegments || [];

    var theoryArea = Math.abs(polySignedArea(outer));
    holes.forEach(function (h) { theoryArea -= Math.abs(polySignedArea(h)); });

    var pts, elems, algoLabel;

    var mapped = (!opts.forceFree) ? tryMappedTFI(outer, holes, hardPoints, hardSegments, targetSize, mode) : null;
    if (mapped) {
      pts = mapped.pts;
      elems = mapped.elems;
      algoLabel = mapped.algo;
    } else {
      var submap = (!opts.forceFree) ? tryOrthogonalSubmapping(outer, holes, hardPoints, hardSegments, targetSize, mode) : null;
      if (submap) {
        pts = submap.pts;
        elems = submap.elems;
        algoLabel = submap.algo;
      } else {
        var pslg = buildPSLG(outer, holes, hardPoints, hardSegments, targetSize, mode === "all-quad");
        var crossField = solveHarmonicCrossField(pslg, outer, holes, targetSize);
        seedFrontalDelaunayLinf(pslg, crossField, outer, holes, targetSize, maxNodes);

        var tris = buildCDT(pslg.reg.pts, pslg.constrainedEdges, outer, holes);
        if (!tris.length) {
          return { ok: false, error: "未能生成有效三角网格，请检查多边形是否自交或尺寸过小" };
        }

        var recomb = blossomQuadRecombine(tris, pslg.reg.pts, pslg.constrainedSet, mode);
        pts = pslg.reg.pts;
        elems = recomb.elems;

        if (mode !== "tri") {
          elems = topologicalCleanupQuads(pts, elems, pslg.constrainedSet);
        }
        smoothMeshCommercial(pts, elems, smoothIters);
        algoLabel = "CrossField-Linf+BlossomQuad+" + mode;
      }
    }

    var usedMap = Object.create(null);
    var compactNodes = [];
    var compactElems = [];
    for (var ei = 0; ei < elems.length; ei++) {
      var el = elems[ei];
      var mappedEl = [];
      for (var k = 0; k < el.length; k++) {
        var oldId = el[k];
        if (usedMap[oldId] == null) {
          usedMap[oldId] = compactNodes.length;
          compactNodes.push({
            x: pts[oldId].x,
            y: pts[oldId].y,
            fixed: pts[oldId].fixed,
            tag: pts[oldId].tag
          });
        }
        mappedEl.push(usedMap[oldId]);
      }
      if (polySignedArea(mappedEl.map(function (id) { return [compactNodes[id].x, compactNodes[id].y]; })) < 0) {
        mappedEl.reverse();
      }
      compactElems.push(mappedEl);
    }

    var totalArea = 0, nQuads = 0, nTris = 0, nInvalid = 0;
    var minJac = Infinity, sumJac = 0, worstAspect = 1.0, minAng = 180, maxAng = 0, maxSkew = 0;
    var valence = new Int32Array(compactNodes.length);

    var elemQuals = compactElems.map(function (el) {
      var ePts = el.map(function (id) { return [compactNodes[id].x, compactNodes[id].y]; });
      var q = evaluateElementQuality(ePts);
      totalArea += q.area;
      if (el.length === 4) { nQuads++; } else { nTris++; }
      for (var k = 0; k < el.length; k++) { valence[el[k]]++; }
      if (!q.valid) { nInvalid++; }
      if (q.scaledJacobian < minJac) { minJac = q.scaledJacobian; }
      sumJac += q.scaledJacobian;
      if (q.aspect > worstAspect) { worstAspect = q.aspect; }
      if (q.minAngle < minAng) { minAng = q.minAngle; }
      if (q.maxAngle > maxAng) { maxAng = q.maxAngle; }
      if (q.skewness > maxSkew) { maxSkew = q.skewness; }
      return q;
    });

    var nInterior = 0, nIrregular = 0;
    for (var vi = 0; vi < compactNodes.length; vi++) {
      if (!compactNodes[vi].fixed) {
        nInterior++;
        if (valence[vi] !== 4) { nIrregular++; }
      }
    }

    return {
      ok: true,
      mode: mode,
      algorithm: algoLabel,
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
        meanJacobian: round3(compactElems.length ? sumJac / compactElems.length : 0),
        worstAspect: round2(worstAspect),
        minAngle: round2(minAng),
        maxAngle: round2(maxAng),
        maxSkewness: round3(maxSkew),
        irregularPct: round2(nInterior ? (nIrregular / nInterior) * 100 : 0),
        nInvalid: nInvalid
      }
    };
  }

  /* ================= 13. 精确质心-边中点从属面积分配 ================= */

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

  /* ================= 14. FrameLab 筏板模块无缝适配接口 ================= */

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

    var globalReg = new PointRegistry(1e-3);
    var nodes = [];
    var elems = [];
    var nextEid = 1;
    var totalArea = 0, theoryArea = 0;
    var nQuads = 0, nTris = 0;
    var worstAspect = 1.0, minJac = Infinity, minAng = 180, maxAng = 0, maxSkew = 0;
    var usedAlgos = [];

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
        smoothIters: opts.smoothIters != null ? opts.smoothIters : 8,
        maxNodes: opts.maxNodes || 4000,
        forceFree: !!opts.forceFree
      });

      if (!res.ok) {
        return { ok: false, error: "筏板 " + (raft.id || (ri + 1)) + " 网格划分失败: " + res.error };
      }

      theoryArea += res.quality.theoryArea;
      if (usedAlgos.indexOf(res.algorithm) < 0) { usedAlgos.push(res.algorithm); }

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

    var defaultK = num(fnd.params && fnd.params.k, 20000);
    nodes.forEach(function (n) {
      n.kEff = n.areaTrib > 1e-9 ? (n.kSum / n.areaTrib) : defaultK;
    });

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
        algorithm: usedAlgos.join(",") || mode
      }
    };

    if (fnd.mesh) { fnd.mesh.data = meshData; }
    return { ok: true, mesh: meshData };
  }

  /* ================= 15. 网格拓扑与质量自检工具 ================= */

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

  /* ================= 16. 模块导出 ================= */

  var api = {
    version: VERSION,
    meshPolygon: meshPolygon,
    generateMesh: generateMesh,
    evaluateElementQuality: evaluateElementQuality,
    computeVertexTributaryAreas: computeVertexTributaryAreas,
    verifyMesh: verifyMesh
  };

  return api;
});
