/* FrameLab 门式刚架单榀设计详图 2D 矢量场景引擎（零 DOM · PKPM STS / 23G518-1 对标版）
 * 核心特性：
 *   1. 严格读取 portal_geometry.js 物理实体：边柱外皮铅垂、全跨屋面顶皮共线、节点域精确裁剪零穿插；
 *   2. 国标 GB/T 50001 四级打印笔宽 + 截断折断线 + 六角螺栓/弯钩锚栓 + GB/T 324 焊缝符号；
 *   3. 双侧翼缘感知三层 0mm 闭合尺寸链（左标构件翼缘，右拆 ef+tf+ef 暴露扳手净距），狭小段自动错位避让；
 *   4. 2D AABB LabelPlacer 自动防文字/节点气泡压盖；
 *   5. 六大专精节点大样（J-E 竖接/平接、J-M 双侧屋谷/屋脊刚接、J-M 摇摆双坡、J-R 对称双侧S4屋脊、J-S 垂直上翼缘斜拼接、ZJ 23G518-1 柱脚、J-C 吊车牛腿）；
 *   6. 真比例排版（绝不虚标 1:10），支持 PKPM 标准分图（立面图 / 节点详图）与单张合图模式。
 */
(function (global) {
  "use strict";

  var SHEETS = {
    A1: { w: 841, h: 594, margin: 12, bindLeft: 25 },
    A2: { w: 594, h: 420, margin: 10, bindLeft: 25 },
    A0: { w: 1189, h: 841, margin: 14, bindLeft: 25 }
  };

  // GB/T 50001 四级打印笔宽（mm）：大样图用 LW，立面图（1:50~1:100）用精细 ELW 防止放大后线条过粗遮挡节点细部
  var LW = {
    THICK: 0.50,  // 大样构件外轮廓、端板、底板
    MED:   0.32,  // 大样翼缘内线、加劲肋、螺栓
    THIN:  0.18,  // 尺寸线、引出线、折断线、填充、表格
    AXIS:  0.18   // 轴线、中心线、虚线投影
  };
  var ELW = {
    THICK: 0.22,  // 立面构件外轮廓、原位端板/底板
    MED:   0.14,  // 立面翼缘内线、原位加劲肋/三角肋
    THIN:  0.10,  // 立面原位螺栓、细辅助线
    AXIS:  0.10   // 立面轴线
  };

  var LAYER_STYLE_DARK = {
    STEEL_MAIN: { stroke: "#5eead4", lw: LW.THICK },
    STIFFENER:  { stroke: "#fbbf24", lw: LW.MED },
    BOLT:       { stroke: "#4ade80", lw: LW.MED },
    HIDDEN:     { stroke: "#94a3b8", lw: LW.AXIS, dash: "3,2" },
    WELD_SYM:   { stroke: "#fb923c", lw: LW.THIN },
    DIM:        { stroke: "#60a5fa", lw: LW.THIN },
    AXIS:       { stroke: "#f87171", lw: LW.AXIS, dash: "6,2,1.5,2" },
    TEXT:       { stroke: "#e2e8f0", fill: "#e2e8f0", lw: LW.THIN },
    TABLE:      { stroke: "#cbd5e1", lw: LW.THIN },
    BORDER:     { stroke: "#e2e8f0", lw: LW.MED },
    ALERT:      { stroke: "#ef4444", lw: LW.MED, dash: "2.5,1.5" }
  };

  var LAYER_STYLE_LIGHT = {
    STEEL_MAIN: { stroke: "#0f172a", lw: LW.THICK },
    STIFFENER:  { stroke: "#b45309", lw: LW.MED },
    BOLT:       { stroke: "#15803d", lw: LW.MED },
    HIDDEN:     { stroke: "#64748b", lw: LW.AXIS, dash: "3,2" },
    WELD_SYM:   { stroke: "#c2410c", lw: LW.THIN },
    DIM:        { stroke: "#1d4ed8", lw: LW.THIN },
    AXIS:       { stroke: "#dc2626", lw: LW.AXIS, dash: "6,2,1.5,2" },
    TEXT:       { stroke: "#0f172a", fill: "#0f172a", lw: LW.THIN },
    TABLE:      { stroke: "#334155", lw: LW.THIN },
    BORDER:     { stroke: "#0f172a", lw: LW.MED },
    ALERT:      { stroke: "#dc2626", lw: LW.MED, dash: "2.5,1.5" }
  };

  // 国标建筑/钢结构制图标准模数比例（GB/T 50001 / GB/T 50105）
  var ELEV_MOD_SCALES = [20, 25, 30, 40, 50, 60, 75, 80, 100, 120, 150, 200, 250, 300];
  var DETAIL_MOD_SCALES = [5, 10, 15, 20, 25, 30, 40, 50];

  // 国标 1:100 模型空间字高基准（纸面 mm × 100 = CAD 模型空间文字高度）：
  //   常规标注/尺寸/构件/表格文字一律 3.0mm（DXF 导出为 300 高）
  //   图名/详图标题 4.2mm（DXF 导出为 420 高）
  var TEXT_STD_H = 3.0;
  var TEXT_TITLE_H = 4.2;

  function snapModularScale(needDen, list) {
    var d = Math.max(1, num(needDen, list[0]));
    for (var i = 0; i < list.length; i++) {
      if (list[i] >= d - 1e-6) { return list[i]; }
    }
    return list[list.length - 1];
  }
  function snapElevModularScale(needDen) { return snapModularScale(needDen, ELEV_MOD_SCALES); }
  function snapDetailModularScale(needDen) { return snapModularScale(needDen, DETAIL_MOD_SCALES); }

  function num(v, d) { var x = Number(v); return isFinite(x) ? x : d; }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 1 : d) : "0"; }
  function escXml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  // =========================================================================
  // 1. 场景容器与 2D AABB 防碰撞管理器（LabelPlacer）
  // =========================================================================
  function createScene(sheetKey, theme, sheetMeta) {
    var sh = SHEETS[sheetKey] || SHEETS.A1;
    var scObj = {
      sheetKey: sheetKey || "A1",
      width: sh.w,
      height: sh.h,
      margin: sh.margin,
      bindLeft: sh.bindLeft,
      theme: theme === "light" ? "light" : "dark",
      meta: sheetMeta || {},
      entities: [],
      hitBoxes: [],
      bomTargets: {},
      partAnchors: [],
      audit: {
        dimChains: [],
        eaveChecks: [],
        bubbles: [],
        labels: [],
        detailScales: [],
        actualDetailScale: 10
      }
    };
    scObj.dimChains = scObj.audit.dimChains;
    return scObj;
  }

  function createLabelPlacer() {
    var boxes = []; // { x0, y0, x1, y1, kind }
    function overlapArea(a, b) {
      var ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      var oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      return (ox > 0 && oy > 0) ? (ox * oy) : 0;
    }
    function totalOverlap(box, filterKind) {
      var sum = 0;
      for (var i = 0; i < boxes.length; i++) {
        if (filterKind && boxes[i].kind !== filterKind) { continue; }
        sum += overlapArea(box, boxes[i]);
      }
      return sum;
    }
    function reserve(x0, y0, x1, y1, kind) {
      var b = { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1), kind: kind || "solid" };
      boxes.push(b);
      return b;
    }
    function estimateTextBox(cx, cy, text, h, rot) {
      var s = String(text || "");
      var wEst = 0;
      for (var i = 0; i < s.length; i++) { wEst += (s.charCodeAt(i) > 127 ? 0.95 : 0.58) * h; }
      wEst = Math.max(wEst, h);
      var hh = h * 1.15;
      if (Math.abs(rot || 0) > 45 && Math.abs(rot || 0) < 135) {
        return { x0: cx - hh * 0.5, y0: cy - wEst * 0.5, x1: cx + hh * 0.5, y1: cy + wEst * 0.5 };
      }
      return { x0: cx - wEst * 0.5, y0: cy - hh * 0.5, x1: cx + wEst * 0.5, y1: cy + hh * 0.5 };
    }
    function placeBox(candidates, kind) {
      var best = candidates[0], bestCost = Infinity;
      for (var i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        var ovLabel = totalOverlap(c.box, "label") * 100 + totalOverlap(c.box, "bubble") * 100;
        var ovSolid = totalOverlap(c.box, "solid") * 8;
        var cost = ovLabel + ovSolid + (c.penalty || 0);
        if (cost < bestCost) {
          bestCost = cost;
          best = c;
          if (cost < 1e-6) { break; }
        }
      }
      var res = reserve(best.box.x0, best.box.y0, best.box.x1, best.box.y1, kind || "label");
      return { chosen: best, box: res, overlap: bestCost };
    }
    return {
      boxes: boxes,
      reserve: reserve,
      estimateTextBox: estimateTextBox,
      placeBox: placeBox,
      overlapArea: overlapArea
    };
  }

  // =========================================================================
  // 2. 国标 GB/T 50001 / GB/T 324 CAD 基础图元库
  // =========================================================================
  function addBomTarget(sc, key, shape) {
    if (!sc || !key || !shape) { return; }
    if (!sc.bomTargets) { sc.bomTargets = {}; }
    if (!sc.bomTargets[key]) { sc.bomTargets[key] = []; }
    sc.bomTargets[key].push(shape);
  }
  function addPartAnchor(sc, code, ax, ay, lx, ly, nameHint) {
    if (!sc || !sc.partAnchors || !code) { return; }
    if (!isFinite(ax) || !isFinite(ay)) { return; }
    sc.partAnchors.push({
      code: String(code),
      ax: ax,
      ay: ay,
      lx: isFinite(lx) ? lx : ax,
      ly: isFinite(ly) ? ly : ay,
      nameHint: nameHint || ""
    });
  }
  function makePaddedSegPoly(pA, pB, pad) {
    var dx = pB[0] - pA[0], dy = pB[1] - pA[1];
    var L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L;
    var nx = -uy, ny = ux;
    var p = pad || 1.2;
    return [
      [pA[0] - ux * p * 0.6 + nx * p, pA[1] - uy * p * 0.6 + ny * p],
      [pB[0] + ux * p * 0.6 + nx * p, pB[1] + uy * p * 0.6 + ny * p],
      [pB[0] + ux * p * 0.6 - nx * p, pB[1] + uy * p * 0.6 - ny * p],
      [pA[0] - ux * p * 0.6 - nx * p, pA[1] - uy * p * 0.6 - ny * p]
    ];
  }
  function addLine(sc, layer, x1, y1, x2, y2, extra) {
    sc.entities.push(Object.assign({ type: "line", layer: layer, x1: x1, y1: y1, x2: x2, y2: y2 }, extra || {}));
  }
  function addPoly(sc, layer, pts, closed, extra) {
    sc.entities.push(Object.assign({ type: "polyline", layer: layer, pts: pts, closed: !!closed }, extra || {}));
  }
  function addRect(sc, layer, x, y, w, h, extra) {
    addPoly(sc, layer, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true, extra);
  }
  function addCircle(sc, layer, cx, cy, r, extra) {
    sc.entities.push(Object.assign({ type: "circle", layer: layer, cx: cx, cy: cy, r: r }, extra || {}));
  }
  function addText(sc, layer, x, y, text, h, extra) {
    if (text == null || text === "") { return; }
    var finalH = num(h, TEXT_STD_H);
    // 正式出图图幅（01 设计图 / 02 材料复核图）统一保证常规标注文字不小于 3.0mm（即 1:100 DXF 中 300 高）
    if (sc && sc.meta && sc.meta.isSheet && finalH < TEXT_STD_H) {
      finalH = TEXT_STD_H;
    }
    sc.entities.push(Object.assign({
      type: "text", layer: layer, x: x, y: y, text: String(text), h: finalH,
      align: "left", rot: 0
    }, extra || {}));
  }

  // 国标锯齿截断折断线（严禁把截断构件画成闭合蓝框！）
  function addBreakLine(sc, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    var L = Math.hypot(dx, dy);
    if (L < 1) { return; }
    var ux = dx / L, uy = dy / L;
    var nx = -uy, ny = ux;
    var ext = Math.min(2.2, L * 0.14);
    var zigW = Math.min(1.6, L * 0.08);
    var zigH = Math.min(2.0, L * 0.12);
    var mx = 0.5 * (x1 + x2), my = 0.5 * (y1 + y2);
    var pts = [
      [x1 - ux * ext, y1 - uy * ext],
      [mx - ux * zigW, my - uy * zigW],
      [mx - ux * zigW * 0.3 + nx * zigH, my - uy * zigW * 0.3 + ny * zigH],
      [mx + ux * zigW * 0.3 - nx * zigH, my + uy * zigW * 0.3 - ny * zigH],
      [mx + ux * zigW, my + uy * zigW],
      [x2 + ux * ext, y2 + uy * ext]
    ];
    addPoly(sc, "DIM", pts, false, { lw: LW.THIN });
  }

  // 带 20×20 内角切角的加劲肋多边形（立面两端顶紧翼缘内皮，绝不悬空！）
  function addCopeStiffenerRect(sc, x0, y0, x1, y1, copePaper, layer) {
    var c = Math.min(copePaper || 1.2, Math.abs(x1 - x0) * 0.25, Math.abs(y1 - y0) * 0.35);
    var lx = Math.min(x0, x1), rx = Math.max(x0, x1);
    var by = Math.min(y0, y1), ty = Math.max(y0, y1);
    addPoly(sc, layer || "STIFFENER", [
      [lx + c, by], [rx - c, by], [rx, by + c], [rx, ty - c],
      [rx - c, ty], [lx + c, ty], [lx, ty - c], [lx, by + c]
    ], true, { lw: LW.MED });
  }

  // 修复版国标线性尺寸标注（offset 正值向 p1→p2 左侧偏，负值向右侧偏；文字始终落在图形外侧！）
  function addLinearDim(sc, x1, y1, x2, y2, offset, label, opts) {
    opts = opts || {};
    var dx = x2 - x1, dy = y2 - y1;
    var L = Math.hypot(dx, dy);
    if (L < 0.25) { return; }
    var ux = dx / L, uy = dy / L;
    var nx = -uy, ny = ux; // 左法向
    var sgn = offset >= 0 ? 1 : -1;
    var off = offset;
    var ox = nx * off, oy = ny * off;
    var ax = x1 + ox, ay = y1 + oy;
    var bx = x2 + ox, by = y2 + oy;
    var extGap = 1.0 * sgn;
    var extOver = 1.6 * sgn;

    // 尺寸界线
    addLine(sc, "DIM", x1 + nx * extGap, y1 + ny * extGap, ax + nx * extOver, ay + ny * extOver, { lw: LW.THIN });
    addLine(sc, "DIM", x2 + nx * extGap, y2 + ny * extGap, bx + nx * extOver, by + ny * extOver, { lw: LW.THIN });
    // 尺寸线
    addLine(sc, "DIM", ax, ay, bx, by, { lw: LW.THIN });

    // 45°建筑短斜线起止符（统一逆时针 45°）
    var tk = opts.tick || 1.4;
    var txD = (ux + nx) * tk * 0.65, tyD = (uy + ny) * tk * 0.65;
    addLine(sc, "DIM", ax - txD, ay - tyD, ax + txD, ay + tyD, { lw: LW.MED });
    addLine(sc, "DIM", bx - txD, by - tyD, bx + txD, by + tyD, { lw: LW.MED });

    // GB/T 50001 文字朝向：水平字头朝上，竖直字头朝左（rot ∈ (-90, 90]）
    var ang = Math.atan2(dy, dx) * 180 / Math.PI;
    var flipped = false;
    if (ang > 90.5) { ang -= 180; flipped = true; }
    else if (ang <= -89.5) { ang += 180; flipped = true; }

    var isSheet = !!(sc && sc.meta && sc.meta.isSheet);
    var txtH = isSheet ? Math.max(TEXT_STD_H, num(opts.h, TEXT_STD_H)) : num(opts.h, 2.2);
    var stagger = num(opts.stagger, 0);
    // 文字永远向外侧（sgn 方向）偏移，绝不向内挤进钢构件！
    var txtOff = sgn * ((isSheet ? 1.45 : 1.2) + Math.abs(stagger));
    var mx = 0.5 * (ax + bx) + nx * txtOff;
    var my = 0.5 * (ay + by) + ny * txtOff;
    if (stagger !== 0) {
      addLine(sc, "DIM", 0.5 * (ax + bx), 0.5 * (ay + by), mx, my, { lw: LW.THIN });
    }
    addText(sc, "DIM", mx, my, label, txtH, { align: "center", rot: ang });
  }

  // 连续尺寸链（自动检测狭小段并交替错层避让，同时登记 0mm 闭合校核数据）
  function addDimChain(sc, pts, labels, offset, opts) {
    opts = opts || {};
    var isSheet = !!(sc && sc.meta && sc.meta.isSheet);
    var txtH = isSheet ? Math.max(TEXT_STD_H, num(opts.h, TEXT_STD_H)) : num(opts.h, 2.1);
    var prevNarrow = false;
    var segNums = [];
    for (var i = 0; i < pts.length - 1; i++) {
      var pA = pts[i], pB = pts[i + 1];
      var dist = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
      var lbl = String(labels[i] != null ? labels[i] : "");
      var estW = lbl.length * txtH * 0.62;
      var isNarrow = dist < Math.max(estW + 0.8, 2.4 * txtH);
      var stag = 0;
      if (isNarrow && prevNarrow) {
        stag = txtH * 1.45;
        prevNarrow = false;
      } else {
        prevNarrow = isNarrow;
      }
      addLinearDim(sc, pA[0], pA[1], pB[0], pB[1], offset, lbl, Object.assign({}, opts, { h: txtH, stagger: stag }));
      var lv = Number(lbl);
      if (isFinite(lv)) { segNums.push(lv); }
    }
    if (opts.auditTotal != null) {
      sc.audit.dimChains.push({
        tag: opts.auditTag || "chain",
        segments: segNums,
        sum: segNums.reduce(function (a, b) { return a + b; }, 0),
        total: Number(opts.auditTotal),
        eLeft: opts.eLeft,
        eRight: opts.eRight
      });
    }
  }

  // 高强螺栓立面图元（六角头 + 垫圈 + 细点画中心线 + 螺母 + 露出2扣丝）
  function addBoltElevation(sc, x1, y1, x2, y2, dPaper) {
    var dx = x2 - x1, dy = y2 - y1;
    var L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L;
    var nx = -uy, ny = ux;
    var rBolt = Math.max(0.55, (dPaper || 2.0) * 0.45);
    var headW = rBolt * 1.85;
    var headL = rBolt * 1.35;
    var washW = rBolt * 2.15;
    var washL = Math.max(0.35, rBolt * 0.38);
    var extCL = Math.max(2.0, headL * 1.8);

    // 螺栓中心点画线
    addLine(sc, "AXIS", x1 - ux * extCL, y1 - uy * extCL, x2 + ux * extCL, y2 + uy * extCL, { lw: LW.AXIS });
    // 栓杆双线
    addLine(sc, "BOLT", x1 + nx * rBolt, y1 + ny * rBolt, x2 + nx * rBolt, y2 + ny * rBolt, { lw: LW.THIN });
    addLine(sc, "BOLT", x1 - nx * rBolt, y1 - ny * rBolt, x2 - nx * rBolt, y2 - ny * rBolt, { lw: LW.THIN });

    function drawBoxAt(px, py, dir, len, halfW) {
      var qx = px + ux * dir * len, qy = py + uy * dir * len;
      addPoly(sc, "BOLT", [
        [px + nx * halfW, py + ny * halfW],
        [qx + nx * halfW, qy + ny * halfW],
        [qx - nx * halfW, qy - ny * halfW],
        [px - nx * halfW, py - ny * halfW]
      ], true, { lw: LW.MED });
    }
    // 左侧垫圈 + 六角头
    drawBoxAt(x1, y1, -1, washL, washW);
    drawBoxAt(x1 - ux * washL, y1 - uy * washL, -1, headL, headW);
    // 右侧垫圈 + 螺母 + 露出 2 扣丝
    drawBoxAt(x2, y2, +1, washL, washW);
    drawBoxAt(x2 + ux * washL, y2 + uy * washL, +1, headL, headW);
    var threadStart = washL + headL;
    var threadEnd = threadStart + rBolt * 0.9;
    addLine(sc, "BOLT", x2 + ux * threadStart + nx * rBolt * 0.85, y2 + uy * threadStart + ny * rBolt * 0.85,
      x2 + ux * threadEnd + nx * rBolt * 0.85, y2 + uy * threadEnd + ny * rBolt * 0.85, { lw: LW.THIN });
    addLine(sc, "BOLT", x2 + ux * threadStart - nx * rBolt * 0.85, y2 + uy * threadStart - ny * rBolt * 0.85,
      x2 + ux * threadEnd - nx * rBolt * 0.85, y2 + uy * threadEnd - ny * rBolt * 0.85, { lw: LW.THIN });
  }

  // 高强螺栓正面图元（孔圆 + 十字中心线 + 可选六角螺母轮廓）
  function addBoltPlan(sc, cx, cy, rPaper, withHex) {
    var r = Math.max(0.8, rPaper || 1.1);
    var cr = r * 1.75;
    addCircle(sc, "BOLT", cx, cy, r, { lw: LW.MED });
    addLine(sc, "AXIS", cx - cr, cy, cx + cr, cy, { lw: LW.AXIS });
    addLine(sc, "AXIS", cx, cy - cr, cx, cy + cr, { lw: LW.AXIS });
    if (withHex) {
      var rh = r * 1.45;
      var hPts = [];
      for (var k = 0; k < 6; k++) {
        var a = (k * 60 + 30) * Math.PI / 180;
        hPts.push([cx + Math.cos(a) * rh, cy + Math.sin(a) * rh]);
      }
      addPoly(sc, "BOLT", hPts, true, { lw: LW.THIN });
    }
  }

  // 地脚锚栓立面图元（J形弯钩 + 埋深杆身 + 大垫板 -80×80×20 + 双螺母）
  function addAnchorBoltElev(sc, cx, yBaseTop, baseThickP, embedP, dPaper) {
    var r = Math.max(0.55, (dPaper || 2.0) * 0.36);
    var yTop = yBaseTop + Math.max(4.5, r * 7.5);
    var yBot = yBaseTop - baseThickP - embedP;
    var hookW = Math.max(3.0, r * 5.2);
    var hookH = Math.max(2.2, r * 3.2);

    // 锚栓中心点画线
    addLine(sc, "AXIS", cx, yTop + 1.5, cx, yBot - 1.5, { lw: LW.AXIS });
    // 栓杆双线
    addLine(sc, "BOLT", cx - r, yTop, cx - r, yBot, { lw: LW.MED });
    addLine(sc, "BOLT", cx + r, yTop, cx + r, yBot, { lw: LW.MED });
    // J 形弯钩（向右弯折回钩）
    addPoly(sc, "BOLT", [
      [cx, yBot],
      [cx + hookW * 0.5, yBot - hookH * 0.55],
      [cx + hookW, yBot],
      [cx + hookW, yBot + hookH * 0.65]
    ], false, { lw: LW.MED });
    // 锚栓大垫板（压大孔 -80×80×20）
    var padW = Math.max(4.2, r * 6.5);
    var padH = Math.max(1.1, r * 1.6);
    addRect(sc, "STIFFENER", cx - padW * 0.5, yBaseTop, padW, padH, { lw: LW.MED });
    // 双螺母（紧固螺母 + 防松螺母）
    var nutW = Math.max(2.6, r * 3.8);
    var nutH = Math.max(1.0, r * 1.45);
    addRect(sc, "BOLT", cx - nutW * 0.5, yBaseTop + padH, nutW, nutH, { lw: LW.MED });
    addRect(sc, "BOLT", cx - nutW * 0.5, yBaseTop + padH + nutH + 0.15, nutW, nutH, { lw: LW.MED });
  }

  // 国标 GB/T 324 焊缝符号（箭头 + 基准线 + 全熔透坡口/角焊缝符号 + 探伤等级）
  function addWeldSymbol(sc, ax, ay, lx, ly, weldType, label) {
    var dir = lx >= ax ? 1 : -1;
    var refLen = Math.max(13, String(label || "").length * 1.35 + 4);
    var rx = lx + dir * refLen;
    // 箭头线与基准实线
    addLine(sc, "WELD_SYM", ax, ay, lx, ly, { lw: LW.THIN });
    addLine(sc, "WELD_SYM", lx, ly, rx, ly, { lw: LW.THIN });
    // 箭头尖刺
    var vx = ax - lx, vy = ay - ly, vL = Math.hypot(vx, vy) || 1;
    var ux = vx / vL, uy = vy / vL, nx = -uy, ny = ux;
    addPoly(sc, "WELD_SYM", [
      [ax, ay],
      [ax - ux * 2.0 + nx * 0.65, ay - uy * 2.0 + ny * 0.65],
      [ax - ux * 2.0 - nx * 0.65, ay - uy * 2.0 - ny * 0.65]
    ], true, { lw: LW.THIN });
    // 焊缝基本符号
    var sx = lx + dir * 2.6;
    if (weldType === "full_pen") {
      // 单边 V 形全熔透坡口焊符号
      addLine(sc, "WELD_SYM", sx, ly, sx, ly + 2.0, { lw: LW.THIN });
      addLine(sc, "WELD_SYM", sx, ly, sx + dir * 1.8, ly + 2.0, { lw: LW.THIN });
    } else {
      // 双面角焊缝三角形符号
      addPoly(sc, "WELD_SYM", [[sx, ly], [sx, ly + 1.8], [sx + dir * 1.8, ly]], true, { lw: LW.THIN });
      addPoly(sc, "WELD_SYM", [[sx, ly], [sx, ly - 1.8], [sx + dir * 1.8, ly]], true, { lw: LW.THIN });
    }
    addText(sc, "WELD_SYM", lx + dir * 5.2, ly + 0.7, label, 1.9, { align: dir > 0 ? "left" : "right" });
  }

  // 国标标高倒三角符号
  // Sutherland-Hodgman 半平面裁剪（ax + by + c >= 0），用于将 S3 斜肋精准裁剪到顺坡斜顶梯形节点域内
  function clipPolyToHalfPlane(pts, a, b, c) {
    var out = [];
    if (!pts || !pts.length) { return out; }
    function evalFn(pt) { return a * pt[0] + b * pt[1] + c; }
    var prev = pts[pts.length - 1];
    var prevV = evalFn(prev);
    for (var i = 0; i < pts.length; i++) {
      var curr = pts[i];
      var currV = evalFn(curr);
      if (currV >= -1e-7) {
        if (prevV < -1e-7) {
          var t = prevV / (prevV - currV);
          out.push([prev[0] + t * (curr[0] - prev[0]), prev[1] + t * (curr[1] - prev[1])]);
        }
        out.push(curr);
      } else if (prevV >= -1e-7) {
        var t2 = prevV / (prevV - currV);
        out.push([prev[0] + t2 * (curr[0] - prev[0]), prev[1] + t2 * (curr[1] - prev[1])]);
      }
      prev = curr;
      prevV = currV;
    }
    return out;
  }

  // Sutherland-Hodgman 矩形裁剪
  function clipPolyToRect(pts, xMin, yMin, xMax, yMax) {
    var p = pts;
    p = clipPolyToHalfPlane(p, 1, 0, -xMin);
    p = clipPolyToHalfPlane(p, -1, 0, xMax);
    p = clipPolyToHalfPlane(p, 0, 1, -yMin);
    p = clipPolyToHalfPlane(p, 0, -1, yMax);
    return p;
  }

  // 外部引出线+水平货架零件标注（彻底避免文字压构件/压尺寸线）
  function addLeaderCallout(sc, ax, ay, lx, ly, shelfDir, text, opts) {
    var o = opts || {};
    var isSheet = !!(sc && sc.meta && sc.meta.isSheet);
    var h = isSheet ? Math.max(TEXT_STD_H, num(o.h, TEXT_STD_H)) : num(o.h, 1.75);
    var layer = o.layer || "STIFFENER";
    var dir = shelfDir < 0 ? -1 : 1;
    var shelfLen = o.shelfLen || Math.max(isSheet ? 15 : 10, String(text || "").length * h * 0.62 + 2.5);
    addCircle(sc, layer, ax, ay, 0.55, { lw: LW.MED });
    addLine(sc, layer, ax, ay, lx, ly, { lw: LW.THIN });
    addLine(sc, layer, lx, ly, lx + dir * shelfLen, ly, { lw: LW.THIN });
    addText(sc, layer, lx + dir * (shelfLen * 0.5), ly + 1.1, text, h, { align: "center" });
  }

  // 国标 GB/T 50001 剖切符号（粗短剖切线 + 投射方向短线 + 编号）
  function addSectionCutMarker(sc, x1, y1, x2, y2, dirX, dirY, label) {
    var isSheet = !!(sc && sc.meta && sc.meta.isSheet);
    var stub = isSheet ? 3.8 : 3.2;
    var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L;
    // 细点画剖切位置线
    addLine(sc, "AXIS", x1, y1, x2, y2, { lw: LW.AXIS });
    // 两端粗实线剖切符号 + 投射方向短线
    addLine(sc, "DIM", x1, y1, x1 + ux * stub, y1 + uy * stub, { lw: LW.THICK });
    addLine(sc, "DIM", x1, y1, x1 + dirX * stub, y1 + dirY * stub, { lw: LW.THICK });
    addLine(sc, "DIM", x2, y2, x2 - ux * stub, y2 - uy * stub, { lw: LW.THICK });
    addLine(sc, "DIM", x2, y2, x2 + dirX * stub, y2 + dirY * stub, { lw: LW.THICK });
    var lH = isSheet ? 3.2 : 2.2;
    addText(sc, "DIM", x1 + dirX * (stub + 2.2) - ux * 1.4, y1 + dirY * (stub + 2.2) - uy * 1.4, label, lH, { align: "center" });
    addText(sc, "DIM", x2 + dirX * (stub + 2.2) + ux * 1.4, y2 + dirY * (stub + 2.2) + uy * 1.4, label, lH, { align: "center" });
  }

  function addElevMarker(sc, x, y, label, alignRight) {
    var isSheet = !!(sc && sc.meta && sc.meta.isSheet);
    var d = alignRight ? -1 : 1;
    var hTri = isSheet ? 3.0 : 2.5;
    var wTri = isSheet ? 2.2 : 1.8;
    var lH = isSheet ? TEXT_STD_H : 2.0;
    addPoly(sc, "DIM", [[x, y], [x + d * wTri, y + hTri], [x - d * wTri, y + hTri]], true, { lw: LW.THIN });
    var ext = Math.max(isSheet ? 16 : 13, String(label || "").length * lH * 0.68 + 3);
    addLine(sc, "DIM", x, y + hTri, x + d * ext, y + hTri, { lw: LW.THIN });
    addText(sc, "DIM", x + d * (wTri + 0.8), y + hTri + 1.0, label, lH, { align: alignRight ? "right" : "left" });
  }

  // 轴号圆圈
  function addAxisBubble(sc, x, y, label, r) {
    var isSheet = !!(sc && sc.meta && sc.meta.isSheet);
    r = r || (isSheet ? 4.5 : 3.4);
    var tH = isSheet ? Math.max(3.5, r * 0.78) : r * 0.92;
    addCircle(sc, "AXIS", x, y, r, { lw: LW.MED });
    addText(sc, "AXIS", x, y - tH * 0.36, label, tH, { align: "center" });
  }

  // 详图底部分隔双横线图题（标称比例严格等于真实比例）
  function addDetailTitle(sc, cx, y, title, scaleStr) {
    var isSheet = !!(sc && sc.meta && sc.meta.isSheet);
    var tH = isSheet ? TEXT_TITLE_H : 3.0;
    var w = Math.max(isSheet ? 54 : 38, (title + "  " + scaleStr).length * tH * 0.72 + 12);
    addText(sc, "TEXT", cx, y + 1.8, title + "  " + scaleStr, tH, { align: "center" });
    addLine(sc, "TEXT", cx - w * 0.5, y, cx + w * 0.5, y, { lw: LW.MED });
    addLine(sc, "TEXT", cx - w * 0.5, y - 0.9, cx + w * 0.5, y - 0.9, { lw: LW.THIN });
  }

  // 45°斜线填充（用于 50mm 二次灌浆层 / 混凝土基础示意）
  function addHatch45(sc, x0, y0, x1, y1, step, layer) {
    step = step || 2.2;
    var w = x1 - x0, h = y1 - y0;
    for (var d = -h; d < w + h; d += step) {
      var px1 = x0 + d, py1 = y0;
      var px2 = x0 + d + h, py2 = y1;
      if (px1 < x0) { py1 += (x0 - px1); px1 = x0; }
      if (px2 > x1) { py2 -= (px2 - x1); px2 = x1; }
      if (px1 <= x1 && px2 >= x0 && py1 <= y1 && py2 >= y0) {
        addLine(sc, layer || "HIDDEN", px1, py1, px2, py2, { lw: LW.THIN, dash: "" });
      }
    }
  }

  // =========================================================================
  // 3. 标准图框与标题栏
  // =========================================================================
  function drawBorderAndTitleBlock(sc, result, sheetTitleSuffix, sheetNo, tbOpts) {
    tbOpts = tbOpts || {};
    var W = sc.width, H = sc.height, m = sc.margin, bl = sc.bindLeft;
    addRect(sc, "BORDER", 0, 0, W, H, { lw: LW.THIN });
    addRect(sc, "BORDER", bl, m, W - bl - m, H - 2 * m, { lw: LW.THICK });

    var defaultTbW = Math.min(220, (W - bl - m) * 0.28);
    var tbW = tbOpts.maxTbW ? Math.min(defaultTbW, tbOpts.maxTbW) : defaultTbW;
    var tbH = 38;
    var tbX = W - m - tbW;
    var tbY = m;
    addRect(sc, "TABLE", tbX, tbY, tbW, tbH, { lw: LW.MED });
    addLine(sc, "TABLE", tbX, tbY + 13, tbX + tbW, tbY + 13, { lw: LW.THIN });
    addLine(sc, "TABLE", tbX, tbY + 25.5, tbX + tbW, tbY + 25.5, { lw: LW.THIN });
    addLine(sc, "TABLE", tbX + tbW * 0.58, tbY, tbX + tbW * 0.58, tbY + tbH, { lw: LW.THIN });

    var tag = result.frameTag || "GJ-1";
    var spansTxt = (result.topo.spans || []).map(function (s) { return fx(s, 1) + "m"; }).join("+");
    var tMain = tbW < 190 ? 3.2 : 3.8;
    var tSub = TEXT_STD_H;
    var shortTitle = tbW < 190 ? (tag + " " + (sheetTitleSuffix || "设计详图").replace(/（.*）/, "")) : (tag + " " + (sheetTitleSuffix || "门式刚架设计详图"));
    addText(sc, "TEXT", tbX + 2.5, tbY + 29.8, shortTitle, tMain);
    addText(sc, "TEXT", tbX + 2.5, tbY + 17.6, "跨度:" + spansTxt + " 檐高:" + fx(result.topo.eaveH, 2) + "m", tSub);
    addText(sc, "TEXT", tbX + 2.5, tbY + 5.0, result.config.steelGrade + " " + result.config.boltGrade + " GB51022", tSub);

    addText(sc, "TEXT", tbX + tbW * 0.58 + 2.5, tbY + 29.8, "FrameLab", tbW < 190 ? 3.0 : 3.5);
    addText(sc, "TEXT", tbX + tbW * 0.58 + 2.5, tbY + 17.6, sheetNo || ("S-" + tag + "-01"), tSub);
    addText(sc, "TEXT", tbX + tbW * 0.58 + 2.5, tbY + 5.0, "1:100基准 " + (result.ok ? "通过" : "超限"), tSub);
  }

  // =========================================================================
  // 4. 单榀立面布置图（物理实体外皮 + PKPM 标注体系 + LabelPlacer 防压盖）
  // =========================================================================
  function drawFrameElevation(sc, result, box, cfg, elevOpts) {
    elevOpts = elevOpts || {};
    var isMaterialReview = !!elevOpts.isMaterialReview;
    var topo = result.topo;
    var geom = topo.geom || (global.FramePortalGeom ? global.FramePortalGeom.resolvePortalFrameGeometry(topo, cfg) : null);
    var placer = createLabelPlacer();

    var colXs = (topo.archColXList && topo.archColXList.length >= 2) ? topo.archColXList : (topo.colXList || [topo.minX, topo.maxX]);
    var archMinXMm = colXs.length ? colXs[0] * 1000 : topo.minX * 1000;
    var archMaxXMm = colXs.length ? colXs[colXs.length - 1] * 1000 : topo.maxX * 1000;
    var spanMm = Math.max(4000, archMaxXMm - archMinXMm);
    var heightMm = Math.max(3000, (topo.maxZ - topo.minZ) * 1000);

    // 预留四周尺寸链/标高/轴号安全区（按 3.0mm 标准字高 = DXF 300 预留充足外边距）
    var leftReserve = 42;
    var rightReserve = 24;
    var botReserve = 32;
    var topReserve = 24;
    var availW = Math.max(80, box.w - leftReserve - rightReserve);
    var availH = Math.max(60, box.h - botReserve - topReserve);

    var scaleDen = 50;
    var s = 1 / 50;
    var scaleLabelStr = "1:50";
    if (isMaterialReview) {
      // 材料复核图：以最大化填满为原则，不受模数比例限制，严格居中填满左侧 ≥3/4 图幅
      var exactDen = Math.max(spanMm / availW, heightMm / availH);
      scaleDen = Math.max(1, Math.round(exactDen * 10) / 10);
      s = 1 / exactDen;
      scaleLabelStr = "满幅适应 (≈1:" + Math.round(exactDen) + ")";
      sc.audit.elevIsModular = false;
    } else {
      // 设计图立面：严格采用国标标准模数比例（1:20 / 1:25 / 1:30 / 1:40 / 1:50 / 1:60 / 1:75 / 1:80 / 1:100 ...）
      if (cfg.elevScale && cfg.elevScale !== "auto" && Number(cfg.elevScale) > 0) {
        scaleDen = snapElevModularScale(Number(cfg.elevScale));
      } else {
        var needDen = Math.max(spanMm / availW, heightMm / availH);
        scaleDen = snapElevModularScale(needDen);
      }
      s = 1 / scaleDen;
      scaleLabelStr = "1:" + scaleDen;
      sc.audit.elevIsModular = ELEV_MOD_SCALES.indexOf(scaleDen) >= 0;
    }
    sc.audit.elevScale = scaleDen;
    sc.audit.elevBoxW = Math.round(box.w * 10) / 10;
    sc.audit.elevBoxH = Math.round(box.h * 10) / 10;

    var drawW = spanMm * s;
    var drawH = heightMm * s;
    var ox = box.x + leftReserve + Math.max(0, availW - drawW) * 0.5;
    var oy = box.y + botReserve + Math.max(0, availH - drawH) * 0.5;
    var minXMm = archMinXMm;
    var minZMm = topo.minZ * 1000;
    var refZMm = (isFinite(Number(topo.refZ)) ? Number(topo.refZ) : Number(topo.minZ || 0)) * 1000;

    function fmtElevMm(zMm) {
      var val = (zMm - refZMm) / 1000;
      if (Math.abs(val) < 0.0005) { return "±0.000"; }
      return (val > 0 ? "+" : "") + fx(val, 3);
    }

    function mx(xMm) { return ox + (xMm - minXMm) * s; }
    function mz(zMm) { return oy + (zMm - minZMm) * s; }

    // 1. 柱轴线与底层轴号 + 跨度总/分尺寸链（严格基于建筑定位轴线 colXs，3.0mm 标准字高 = DXF 300）
    var axisTopY = mz(topo.maxZ * 1000) + 15;
    var axisBotY = oy - 19;
    colXs.forEach(function (cx, idx) {
      var px = mx(cx * 1000);
      addLine(sc, "AXIS", px, axisBotY + 4.8, px, axisTopY, { lw: LW.AXIS });
      addAxisBubble(sc, px, axisBotY, String(idx + 1), 4.5);
      placer.reserve(px - 4.9, axisBotY - 4.9, px + 4.9, axisBotY + 4.9, "solid");
    });

    // 底部跨度两道尺寸链（分跨 + 总跨）
    if (colXs.length >= 2) {
      var spanPts = colXs.map(function (cx) { return [mx(cx * 1000), oy - 2.2]; });
      var spanLbls = [];
      for (var ci = 1; ci < colXs.length; ci++) { spanLbls.push(String(Math.round((colXs[ci] - colXs[ci - 1]) * 1000))); }
      addDimChain(sc, spanPts, spanLbls, -6.2, { h: TEXT_STD_H, auditTag: "elev_spans", auditTotal: Math.round((colXs[colXs.length - 1] - colXs[0]) * 1000) });
      if (colXs.length > 2) {
        addLinearDim(sc, spanPts[0][0], oy - 2.2, spanPts[spanPts.length - 1][0], oy - 2.2, -13.0, String(Math.round((colXs[colXs.length - 1] - colXs[0]) * 1000)), { h: TEXT_STD_H });
      }
    }

    // 2. 屋面上方：斜梁分段水平投影尺寸链（轴线 → 第1分节处 → 第2分节处 → 屋脊/中柱轴线），梁截面标在对应尺寸线正下方（对标 PKPM）
    var rawSegXs = (geom && geom.segXs && geom.segXs.length >= 2) ? geom.segXs.slice() : colXs.map(function (c) { return c * 1000; });
    var segXs = [];
    rawSegXs.forEach(function (xv) {
      var snapped = xv;
      for (var ai = 0; ai < colXs.length; ai++) {
        if (Math.abs(xv - colXs[ai] * 1000) < 550) { snapped = colXs[ai] * 1000; break; }
      }
      if (!segXs.some(function (q) { return Math.abs(q - snapped) < 15; })) { segXs.push(snapped); }
    });
    segXs.sort(function (a, b) { return a - b; });

    var memberTags = (geom && geom.memberTags) || {};
    var labeledRafterIds = {};
    var labeledColIds = {};
    var roofDimY = mz(topo.maxZ * 1000) + 8.5;
    var roofDimLineY = roofDimY + 6.5;
    if (segXs.length >= 2) {
      var segPts = segXs.map(function (xv) { return [mx(xv), roofDimY]; });
      var segLbls = [];
      for (var sj = 1; sj < segXs.length; sj++) { segLbls.push(String(Math.round(segXs[sj] - segXs[sj - 1]))); }
      addDimChain(sc, segPts, segLbls, 6.5, { h: TEXT_STD_H, auditTag: "elev_rafter_segs", auditTotal: Math.round(segXs[segXs.length - 1] - segXs[0]) });
      // 将屋面顶部尺寸线及梁截面标注区注册为避让禁区，确保 J-2/J-3 节点索引圆圈绝不压盖尺寸线！
      placer.reserve(mx(segXs[0]) - 2, roofDimLineY - 5.2, mx(segXs[segXs.length - 1]) + 2, roofDimLineY + 6.2, "solid");

      // 为每个分节处绘制竖向引出线至屋面梁顶皮，并在对应尺寸线正下方标注梁截面规格
      var allRafters = (topo.members || []).filter(function (fm) { return !fm.isCol; });
      segXs.forEach(function (xv) {
        var pxS = mx(xv);
        var zRoofS = null;
        allRafters.forEach(function (rf) {
          var solR = geom && geom.rafterSolids && geom.rafterSolids[rf.id];
          if (!solR || !solR.topLinePts) { return; }
          var p0 = solR.topLinePts[0], p1 = solR.topLinePts[1];
          var xLo = Math.min(p0.x, p1.x) - 260, xHi = Math.max(p0.x, p1.x) + 260;
          if (xv >= xLo && xv <= xHi && Math.abs(p1.x - p0.x) > 10) {
            var tR = Math.max(0, Math.min(1, (xv - p0.x) / (p1.x - p0.x)));
            var zCand = p0.z + tR * (p1.z - p0.z);
            if (zRoofS == null || zCand > zRoofS) { zRoofS = zCand; }
          }
        });
        if (zRoofS != null) {
          addLine(sc, "DIM", pxS, mz(zRoofS), pxS, roofDimY, { lw: LW.THIN });
        }
      });

      for (var sk = 1; sk < segXs.length; sk++) {
        var xSegA = segXs[sk - 1], xSegB = segXs[sk];
        var xMidMm = 0.5 * (xSegA + xSegB);
        var matchedRf = null;
        for (var ri = 0; ri < allRafters.length; ri++) {
          var rfM = allRafters[ri];
          var rxA = Math.min(num(rfM.na.x, 0), num(rfM.nb.x, 0)) * 1000;
          var rxB = Math.max(num(rfM.na.x, 0), num(rfM.nb.x, 0)) * 1000;
          if (xMidMm >= rxA - 180 && xMidMm <= rxB + 180) { matchedRf = rfM; break; }
        }
        if (matchedRf) {
          var segPaperW = mx(xSegB) - mx(xSegA);
          var rTag = memberTags[matchedRf.id] || "GL-1";
          var rSecFull = rTag + " " + global.FramePortalJoint.formatSecLabel(matchedRf.secA);
          var rSecShort = global.FramePortalJoint.formatSecLabel(matchedRf.secA);
          var rShow = (segPaperW >= rSecFull.length * 1.9) ? rSecFull : rSecShort;
          var rFontH = TEXT_STD_H;
          var rCx = mx(xMidMm);
          var rCy = roofDimLineY - 4.0;
          addText(sc, "TEXT", rCx, rCy, rShow, rFontH, { align: "center" });
          var rHalfW = rShow.length * rFontH * 0.34;
          placer.reserve(rCx - rHalfW, rCy - 1.5, rCx + rHalfW, rCy + 3.4, "label");
          labeledRafterIds[matchedRf.id] = true;
        }
      }
    }

    // 预收集所有吊车牛腿节点（按柱轴线与左右侧汇总轨中位置、牛腿顶标高与轨顶标高）
    var jcByColId = {};
    var jcListAll = [];
    (result.groups || []).forEach(function (g) {
      if (g.kind !== "J-C" || !g.calc) { return; }
      var pJC = g.calc.params || {};
      (g.instances || []).forEach(function (inst) {
        var zCorbMm = num(inst.z, 0) * 1000;
        var zRailTopMm = zCorbMm + num(pJC.padT, 20) + num(pJC.craneBeamH, 624) + num(pJC.railH, 120);
        var rec = { inst: inst, params: pJC, zCorbMm: zCorbMm, zRailTopMm: zRailTopMm };
        jcListAll.push(rec);
        if (inst.colLow) { jcByColId[inst.colLow.id] = rec; }
        if (inst.colHigh) { jcByColId[inst.colHigh.id] = rec; }
      });
    });

    // 3. 左侧柱高分段尺寸链（底板底 → 牛腿顶 → 檐口 → 屋脊）+ 柱截面随尺寸线标注 + 牛腿顶/轨顶/檐口/屋脊标高体系（对标 PKPM）
    var leftAxisX = mx(colXs[0] * 1000);
    var leftEdgeX = leftAxisX - 8.5;
    var leftDimLineX = leftEdgeX - 7.5;
    var eaveZMm = (topo.minZ + topo.eaveH) * 1000;
    var maxZMm = topo.maxZ * 1000;
    var leftChain = (geom && geom.colChains && geom.colChains[0]) ? geom.colChains[0] : null;
    var leftJC = jcListAll.find(function (r) { return r.inst.side === "L"; }) || null;

    var leftZLevels = [minZMm];
    if (leftJC && leftJC.zCorbMm > minZMm + 200 && leftJC.zCorbMm < eaveZMm - 200) {
      leftZLevels.push(leftJC.zCorbMm);
    }
    leftZLevels.push(eaveZMm);
    if (maxZMm > eaveZMm + 60) { leftZLevels.push(maxZMm); }

    for (var lz = 1; lz < leftZLevels.length; lz++) {
      var z0L = leftZLevels[lz - 1], z1L = leftZLevels[lz];
      var segHL = Math.round(z1L - z0L);
      addLinearDim(sc, leftEdgeX, mz(z0L), leftEdgeX, mz(z1L), 7.5, String(segHL), { h: TEXT_STD_H });
      // 在柱高尺寸线紧右侧对应位置标注该段柱截面（如 PKPM 6076 / H450X300X8X14、3274 / H350X200X8X12）
      if (leftChain && leftChain.members && z1L <= eaveZMm + 50) {
        var midZL = 0.5 * (z0L + z1L);
        var matchColL = leftChain.members.find(function (cm) {
          var cZ0 = Math.min(num(cm.na.z, 0), num(cm.nb.z, 0)) * 1000;
          var cZ1 = Math.max(num(cm.na.z, 0), num(cm.nb.z, 0)) * 1000;
          return midZL >= cZ0 - 50 && midZL <= cZ1 + 50;
        });
        if (matchColL) {
          var colTagL = memberTags[matchColL.id] || "GZ-1";
          var colSecL = colTagL + " " + global.FramePortalJoint.formatSecLabel(matchColL.secA);
          var segPaperHL = mz(z1L) - mz(z0L);
          var cShowL = (segPaperHL >= colSecL.length * 1.75) ? colSecL : global.FramePortalJoint.formatSecLabel(matchColL.secA);
          addText(sc, "TEXT", leftDimLineX + 3.6, 0.5 * (mz(z0L) + mz(z1L)), cShowL, TEXT_STD_H, { align: "center", rot: 90 });
          placer.reserve(leftDimLineX + 0.6, mz(z0L) + 1, leftDimLineX + 6.4, mz(z1L) - 1, "label");
          labeledColIds[matchColL.id] = true;
        }
      }
    }
    // 同步标记与左柱对称的右边柱已归并柱截面（若与左柱同规格，避免在牛腿/制动板处重复漂浮文字）
    if (geom && geom.colChains && geom.colChains.length >= 2) {
      var rightChain = geom.colChains[geom.colChains.length - 1];
      if (rightChain && rightChain.side === "R" && rightChain.members) {
        var rightAxisX = mx(colXs[colXs.length - 1] * 1000);
        rightChain.members.forEach(function (rcm) {
          var lMatch = !isMaterialReview && leftChain && leftChain.members && leftChain.members.some(function (lcm) {
            return memberTags[lcm.id] === memberTags[rcm.id];
          });
          if (lMatch) {
            labeledColIds[rcm.id] = true;
          } else {
            var rZ0 = Math.min(num(rcm.na.z, 0), num(rcm.nb.z, 0)) * 1000;
            var rZ1 = Math.max(num(rcm.na.z, 0), num(rcm.nb.z, 0)) * 1000;
            var rTagC = memberTags[rcm.id] || "GZ-1";
            var rSecC = isMaterialReview ? rTagC : (rTagC + " " + global.FramePortalJoint.formatSecLabel(rcm.secA));
            if (!isMaterialReview) {
              addLinearDim(sc, rightAxisX + 8.5, mz(rZ0), rightAxisX + 8.5, mz(rZ1), -7.5, String(Math.round(rZ1 - rZ0)), { h: TEXT_STD_H });
            }
            addText(sc, "TEXT", rightAxisX + (isMaterialReview ? 6.0 : 12.2), 0.5 * (mz(rZ0) + mz(rZ1)), rSecC, TEXT_STD_H, { align: "center", rot: 90 });
            labeledColIds[rcm.id] = true;
          }
        });
      }
      // 中柱分段柱高尺寸线与柱截面标注（对标 PKPM 4 轴中柱 6076 / 4500 标法：有左侧牛腿时避让至左牛腿外侧，绝不穿越吊车梁与制动板！）
      geom.colChains.forEach(function (chM) {
        if (chM.side !== "M" || !chM.members || !chM.members.length) { return; }
        var midJC = jcListAll.find(function (r) { return r.inst.side === "M" && Math.abs(r.inst.x * 1000 - chM.axisX) < 300; }) || null;
        var midClearMm = (chM.hBot || 500) * 0.5;
        if (midJC) {
          var cbMM = midJC.inst.corbelMeta || {};
          if (cbMM.hasLeft !== false) {
            midClearMm += num(midJC.params.cantL, 650) + 180;
          }
        }
        var xMidColDim = mx(chM.axisX) - midClearMm * s - 5.5;
        chM.members.forEach(function (mcm) {
          var mZ0 = Math.min(num(mcm.na.z, 0), num(mcm.nb.z, 0)) * 1000;
          var mZ1 = Math.max(num(mcm.na.z, 0), num(mcm.nb.z, 0)) * 1000;
          var mTag = memberTags[mcm.id] || "ZZ-1";
          var mSec = mTag + " " + global.FramePortalJoint.formatSecLabel(mcm.secA);
          var segPM = mz(mZ1) - mz(mZ0);
          var mShow = (segPM >= mSec.length * 1.65) ? mSec : global.FramePortalJoint.formatSecLabel(mcm.secA);
          addLinearDim(sc, xMidColDim, mz(mZ0), xMidColDim, mz(mZ1), 5.5, String(Math.round(mZ1 - mZ0)), { h: TEXT_STD_H });
          addText(sc, "TEXT", xMidColDim - 1.8, 0.5 * (mz(mZ0) + mz(mZ1)), mShow, TEXT_STD_H, { align: "center", rot: 90 });
          placer.reserve(xMidColDim - 6.8, mz(mZ0) + 1, xMidColDim + 0.8, mz(mZ1) - 1, "label");
          labeledColIds[mcm.id] = true;
        });
      });
    }

    // 左侧完整标高体系：柱底(如 -0.350 或 ±0.000)、±0.000 地坪线、牛腿顶、轨顶、檐口、屋脊（同步注册左侧标高与柱高尺寸线避让禁区，防 J-1 气泡压盖！）
    var hasSubGroundBase = Math.abs(minZMm - refZMm) > 50 && refZMm > minZMm;
    placer.reserve(leftDimLineX - 32, mz(minZMm) - 2, leftDimLineX + 5.5, mz(Math.max(eaveZMm, maxZMm)) + 8, "solid");
    addElevMarker(sc, leftDimLineX - 2.5, mz(minZMm), fmtElevMm(minZMm) + (hasSubGroundBase ? " (柱底)" : ""), true);
    if (hasSubGroundBase) {
      var yG0 = mz(refZMm);
      var xG0L = mx(colXs[0] * 1000) - 4.0;
      var xG0R = mx(colXs[colXs.length - 1] * 1000) + 4.0;
      addLine(sc, "HIDDEN", xG0L, yG0, xG0R, yG0, { lw: LW.THIN, dash: "4,2" });
      if (yG0 - mz(minZMm) >= 9.0) {
        addElevMarker(sc, leftDimLineX - 2.5, yG0, "±0.000", true);
      } else {
        addElevMarker(sc, xG0R + 1.5, yG0, "±0.000", false);
        placer.reserve(xG0R, yG0 - 1, xG0R + 19, yG0 + 6.5, "label");
      }
    }
    if (leftJC) {
      addElevMarker(sc, leftDimLineX - 2.5, mz(leftJC.zCorbMm), fmtElevMm(leftJC.zCorbMm) + " (牛腿顶)", true);
      var railGapCorb = mz(leftJC.zRailTopMm) - mz(leftJC.zCorbMm);
      var railGapEave = mz(eaveZMm) - mz(leftJC.zRailTopMm);
      if (railGapCorb >= 9.0 && railGapEave >= 8.5) {
        addElevMarker(sc, leftDimLineX - 2.5, mz(leftJC.zRailTopMm), fmtElevMm(leftJC.zRailTopMm) + " (轨顶)", true);
      } else {
        // 若比例较密，将轨顶标高贴近左吊车轨道顶面右侧标注，绝不与牛腿顶/檐口标高压盖
        var xRailLPos = mx((leftChain ? leftChain.outerX : colXs[0] * 1000) + (leftJC.params.hLow || 600) + (leftJC.params.eccMm || 450));
        addElevMarker(sc, xRailLPos + 3.5, mz(leftJC.zRailTopMm), fmtElevMm(leftJC.zRailTopMm) + " (轨顶)", false);
      }
    }
    addElevMarker(sc, leftDimLineX - 2.5, mz(eaveZMm), fmtElevMm(eaveZMm) + " (檐口)", true);
    if (maxZMm > eaveZMm + 60) {
      addElevMarker(sc, leftDimLineX - 2.5, mz(maxZMm), fmtElevMm(maxZMm) + " (屋脊)", true);
    }

    // 屋脊梁顶皮标高：倒三角尖端严格落于屋脊梁上翼缘外皮交点标高 rpy（水平引出避开上伸端板与 S4 三角肋，绝不指到端板顶！）
    var ridgeClearXP = 3.8;
    (result.groups || []).forEach(function (g) {
      if (g.kind === "J-R" && g.calc && g.calc.params) {
        var epR = num(g.calc.params.tep, 20);
        var s4R = g.calc.params.useS4Actual ? num(g.calc.params.s4L, 130) : 0;
        ridgeClearXP = Math.max(ridgeClearXP, (epR + s4R) * s + 1.6);
      }
    });
    var ridgePts = (geom && geom.ridgePts && geom.ridgePts.length) ? geom.ridgePts : [];
    ridgePts.forEach(function (rp) {
      var rpx = mx(rp.x), rpy = mz(rp.z);
      var mkX = rpx + ridgeClearXP;
      addLine(sc, "AXIS", rpx, rpy - 4, rpx, roofDimY, { lw: LW.AXIS });
      // 细水平引线严格对齐梁上翼缘顶皮标高 rpy，将标高倒三角尖端精准定位到梁顶皮！
      addLine(sc, "DIM", rpx, rpy, mkX, rpy, { lw: LW.THIN });
      addElevMarker(sc, mkX, rpy, rp.label + " (屋脊梁顶)", false);
      placer.reserve(mkX - 1.5, rpy - 0.5, mkX + 24, rpy + 5.5, "label");
    });

    // 3.5 跨内吊车梁水平定位尺寸链（柱轴线 → 吊车梁中心线 → 另一吊车梁中心线 → 柱轴线，0mm 闭合！）
    if (jcListAll.length && colXs.length >= 2 && geom && geom.colSolids) {
      // 按轴线索引提取每根柱的左右向轨道中心精确物理 X（mm）与轨顶标高（mm）
      var railByAxis = {};
      jcListAll.forEach(function (rec) {
        var inst = rec.inst, pC = rec.params;
        var axIdx = -1, bestAD = Infinity;
        for (var ai = 0; ai < colXs.length; ai++) {
          var dd = Math.abs(inst.x - colXs[ai]);
          if (dd < bestAD) { bestAD = dd; axIdx = ai; }
        }
        if (axIdx < 0 || bestAD > 1.0) { return; }
        var cSolL = inst.colLow ? geom.colSolids[inst.colLow.id] : null;
        var entry = railByAxis[axIdx] || {};
        if (inst.side === "L") {
          var xInL = cSolL ? cSolL.xInTop : (colXs[axIdx] * 1000 + (pC.hLow || 600));
          entry.rightRailX = xInL + (pC.eccMm || 450);
          entry.zRailTopMm = rec.zRailTopMm;
        } else if (inst.side === "R") {
          var xInR = cSolL ? cSolL.xInTop : (colXs[axIdx] * 1000 - (pC.hLow || 600));
          entry.leftRailX = xInR - (pC.eccMm || 450);
          entry.zRailTopMm = rec.zRailTopMm;
        } else {
          var cbM = inst.corbelMeta || {};
          var xLM = cSolL ? cSolL.xLTop : (colXs[axIdx] * 1000 - (pC.hLow || 600) * 0.5);
          var xRM = cSolL ? cSolL.xRTop : (colXs[axIdx] * 1000 + (pC.hLow || 600) * 0.5);
          if (cbM.hasLeft !== false) { entry.leftRailX = xLM - (pC.eccMm || 450); }
          if (cbM.hasRight !== false) { entry.rightRailX = xRM + (pC.eccMm || 450); }
          entry.zRailTopMm = rec.zRailTopMm;
        }
        railByAxis[axIdx] = entry;
      });

      for (var cs = 0; cs < colXs.length - 1; cs++) {
        var rL = railByAxis[cs], rR = railByAxis[cs + 1];
        if (rL && rR && rL.rightRailX != null && rR.leftRailX != null && rR.leftRailX > rL.rightRailX + 500) {
          var xAxL = colXs[cs] * 1000, xAxR = colXs[cs + 1] * 1000;
          var xRL = rL.rightRailX, xRR = rR.leftRailX;
          var zTopSpan = Math.max(rL.zRailTopMm || 0, rR.zRailTopMm || 0);
          var yCraneDim = mz(zTopSpan) + 4.8;
          var d1 = Math.round(xRL - xAxL);
          var d2 = Math.round(xRR - xRL);
          var d3 = Math.round(xAxR - xRR);
          var totSpan = Math.round(xAxR - xAxL);
          // 消除 1mm 四舍五入误差，保证三段之和严格 === 柱轴线跨度
          d2 = totSpan - d1 - d3;
          addDimChain(sc, [
            [mx(xAxL), yCraneDim],
            [mx(xRL), yCraneDim],
            [mx(xRR), yCraneDim],
            [mx(xAxR), yCraneDim]
          ], [String(d1), String(d2), String(d3)], 2.8, {
            h: 1.9,
            auditTag: "elev_crane_rails_" + cs,
            auditTotal: totSpan
          });
          // 轻细竖向延伸线连接至吊车轨道顶面中心
          addLine(sc, "DIM", mx(xRL), mz(zTopSpan) + 0.8, mx(xRL), yCraneDim + 2.8, { lw: LW.THIN });
          addLine(sc, "DIM", mx(xRR), mz(zTopSpan) + 0.8, mx(xRR), yCraneDim + 2.8, { lw: LW.THIN });
          placer.reserve(mx(xAxL), yCraneDim, mx(xAxR), yCraneDim + 5.5, "label");
        }
      }
    }
    var bodyStiff = result.bodyStiffeners || { s6: [], s7: [] };
    // 记录同坡连续焊接变截面分界点（非螺栓拼接点不画多余青色端封线，避免与 S6 折角肋出现双线不重合）
    var weldedKinkNodeIds = {};
    (topo.rafterSplitNodes || []).forEach(function (sn) {
      if (sn.mode !== "bolt_splice") { weldedKinkNodeIds[sn.nodeId] = true; }
    });
    // 预计算边柱竖接 (J-E) 与中柱竖接 (J-M) 的柱侧厚端板底标高 yColEpBot，以及平接斜梁下翼缘的水平端板裁剪边界：
    // 1) 边柱/中柱竖接：薄柱翼缘（内外双线）严格截止于厚端板底面做 1:2.5 变厚对接焊，绝不穿透厚端板内部！
    // 2) 边柱/中柱平接：斜梁上翼缘通长越过柱顶，下翼缘在水平端板外缘严格截止（绝不穿过竖向螺栓区）！
    var colVertEaveTrim = {};
    var colVertMidTrim = {};
    var colBaseLiftP = {}; // 柱底底板厚度（纸面 mm）：底板底面严格坐于 ±0.000，柱身自底板顶面起算，消除尺寸线与底板底差一板厚！
    var rafterHorizBotTrim = {}; // memberId -> { leftXMm, rightXMm, leftEpTopZ, rightEpTopZ }
    (result.groups || []).forEach(function (g) {
      if (g.kind === "ZJ" && g.calc && g.calc.params) {
        var tbZJ = Math.max(0.32, num(g.calc.params.tBase, 20) * s);
        (g.instances || []).forEach(function (inst) {
          if (inst.colMember) { colBaseLiftP[inst.colMember.id] = tbZJ; }
        });
        return;
      }
      if (!g.calc || g.calc.isRocker || !g.calc.layout) { return; }
      var lyG = g.calc.layout, pG = g.calc.params || {}, lzG = g.calc.lowerZone || {};
      if (g.kind === "J-E" && !g.calc.isHorizontal) {
        (g.instances || []).forEach(function (inst) {
          if (!inst.colMember || !geom || !geom.colSolids[inst.colMember.id]) { return; }
          var cSolE = geom.colSolids[inst.colMember.id];
          var bSolE = inst.beamMember ? geom.rafterSolids[inst.beamMember.id] : null;
          var dirE = inst.side === "R" ? -1 : 1;
          var xInE = mx(cSolE.xInTop);
          var xBmFaceE = bSolE ? mx(dirE > 0 ? bSolE.outerPoly[0].x : bSolE.outerPoly[1].x) : (xInE + dirE * num(pG.tep, 22) * s);
          var yBmBotE = bSolE ? mz(dirE > 0 ? bSolE.outerPoly[3].z : bSolE.outerPoly[2].z) : (mz(cSolE.zTopIn) - (lyG.Hface || 550) * s);
          var yEpBotE = yBmBotE - (lyG.yFlangeBotOuter || lyG.extBot || 30) * s;
          var yColEpBotE = yEpBotE - num(lzG.L_col_ext, 60) * s;
          var cTfE = Math.max(0.20, (cSolE.secTop ? cSolE.secTop.tf : 12) * s);
          var epColTE = Math.max(cTfE, (pG.colFlangeMatch === "match_ep" ? Math.max(num(pG.tep, 22) * s, Math.abs(xBmFaceE - xInE)) : cTfE));
          colVertEaveTrim[inst.colMember.id] = {
            dir: dirE,
            yColEpBot: yColEpBotE,
            xColEpL: xInE - dirE * epColTE,
            cTf: cTfE,
            capT: Math.max(0.22, num(pG.s2T, 12) * s)
          };
        });
      } else if (g.kind === "J-M" && !g.calc.isHorizontal) {
        (g.instances || []).forEach(function (inst) {
          if (!inst.colMember || !geom || !geom.colSolids[inst.colMember.id]) { return; }
          var cSolM = geom.colSolids[inst.colMember.id];
          var bSolML = inst.beamL ? geom.rafterSolids[inst.beamL.id] : null;
          var bSolMR = inst.beamR ? geom.rafterSolids[inst.beamR.id] : null;
          var yBotL = bSolML ? mz(bSolML.outerPoly[2].z) : (mz(cSolM.zTopOut) - (lyG.Hface || 480) * s);
          var yBotR = bSolMR ? mz(bSolMR.outerPoly[3].z) : (mz(cSolM.zTopOut) - (lyG.Hface || 480) * s);
          var yBotMin = Math.min(yBotL, yBotR);
          var yEpBotM = yBotMin - (lyG.yFlangeBotOuter || lyG.extBot || 30) * s;
          var yColEpBotM = yEpBotM - num(lzG.L_col_ext, 60) * s;
          var cTfM = Math.max(0.20, (cSolM.secTop ? cSolM.secTop.tf : 12) * s);
          colVertMidTrim[inst.colMember.id] = {
            yColEpBot: yColEpBotM,
            cTf: cTfM
          };
        });
      } else if ((g.kind === "J-E" || g.kind === "J-M") && g.calc.isHorizontal) {
        (g.instances || []).forEach(function (inst) {
          var cSolH = (inst.colMember && geom && geom.colSolids) ? geom.colSolids[inst.colMember.id] : null;
          if (!cSolH || cSolH.horizEpTopZ == null) { return; }
          if (g.kind === "J-E" && inst.beamMember) {
            var dirH = inst.side === "R" ? -1 : 1;
            var xEndMm = cSolH.xInTop + dirH * num(lyG.extBot, 95);
            var entryE = rafterHorizBotTrim[inst.beamMember.id] || {};
            if (dirH > 0) { entryE.leftXMm = xEndMm; entryE.leftEpTopZ = cSolH.horizEpTopZ; }
            else { entryE.rightXMm = xEndMm; entryE.rightEpTopZ = cSolH.horizEpTopZ; }
            rafterHorizBotTrim[inst.beamMember.id] = entryE;
          } else if (g.kind === "J-M") {
            var xEpLMm = cSolH.xLTop - num(lyG.extTop, 95);
            var xEpRMm = cSolH.xRTop + num(lyG.extBot, 95);
            if (inst.beamL) {
              var entL = rafterHorizBotTrim[inst.beamL.id] || {};
              entL.rightXMm = xEpLMm; entL.rightEpTopZ = cSolH.horizEpTopZ;
              rafterHorizBotTrim[inst.beamL.id] = entL;
            }
            if (inst.beamR) {
              var entR = rafterHorizBotTrim[inst.beamR.id] || {};
              entR.leftXMm = xEpRMm; entR.leftEpTopZ = cSolH.horizEpTopZ;
              rafterHorizBotTrim[inst.beamR.id] = entR;
            }
          }
        });
      }
    });

    topo.members.forEach(function (fm) {
      var solid = geom ? (fm.isCol ? geom.colSolids[fm.id] : geom.rafterSolids[fm.id]) : null;
      if (solid && solid.outerPoly) {
        var polyP = solid.outerPoly.map(function (pt) { return [mx(pt.x), mz(pt.z)]; });
        // 登记实体包围盒供防碰撞避让
        var xsP = polyP.map(function (p) { return p[0]; }), ysP = polyP.map(function (p) { return p[1]; });
        placer.reserve(Math.min.apply(null, xsP), Math.min.apply(null, ysP), Math.max.apply(null, xsP), Math.max.apply(null, ysP), "solid");

        var solidTag = memberTags[fm.id] || (fm.isCol ? (fm.edgeSide === "M" ? "ZZ-1" : "GZ-1") : "GL-1");
        if (fm.isCol) {
          var trimE = colVertEaveTrim[fm.id];
          var trimM = colVertMidTrim[fm.id];
          var liftB = colBaseLiftP[fm.id] || 0;
          var yBotRawP = mz(solid.zBot);
          var yBotLiftP = yBotRawP + liftB;
          function mapColPt(pt) {
            var pxC = mx(pt.x), pyC = mz(pt.z);
            if (liftB > 0 && Math.abs(pt.z - solid.zBot) < 2) { pyC = yBotLiftP; }
            return [pxC, pyC];
          }
          var colHlPts = solid.outerPoly.map(mapColPt);
          addBomTarget(sc, "M:" + solidTag, { type: "poly", pts: colHlPts });
          addBomTarget(sc, "SUM:member", { type: "poly", pts: colHlPts });
          addBomTarget(sc, "SUM:total", { type: "poly", pts: colHlPts });
          if (trimE && (solid.side === "L" || solid.side === "R")) {
            // 边柱竖接：柱外翼缘顶紧 S2 斜封板，柱薄内翼缘（内外双线）严格截止于柱侧厚端板底面 yColEpBot 做变厚对接焊，绝不穿入厚端板！
            var xOutP = mx(solid.outerX), yBotP = yBotLiftP, yTopOutP = mz(solid.zTopOut);
            var xInBotP = mx(solid.xInBot), xInTopP = mx(solid.xInTop);
            var dE = trimE.dir, tfP = trimE.cTf;
            var yStop = Math.max(yBotP + 1, Math.min(mz(solid.zTopIn) - 1, trimE.yColEpBot));
            addLine(sc, "STEEL_MAIN", xOutP, yBotP, xOutP, yTopOutP - trimE.capT, { lw: ELW.THICK });
            addLine(sc, "STEEL_MAIN", xOutP + dE * tfP, yBotP, xOutP + dE * tfP, yTopOutP - trimE.capT, { lw: ELW.MED });
            addLine(sc, "STEEL_MAIN", xOutP, yBotP, xInBotP, yBotP, { lw: ELW.THICK });
            addLine(sc, "STEEL_MAIN", xInBotP, yBotP, xInTopP, yStop, { lw: ELW.THICK });
            addLine(sc, "STEEL_MAIN", xInBotP - dE * tfP, yBotP, xInTopP - dE * tfP, yStop, { lw: ELW.MED });
          } else if (trimM && solid.side === "M") {
            // 中柱竖接（同边柱原理！）：左右薄柱翼缘严格截止于左右柱侧厚端板底面 yColEpBot 做 1:2.5 对接焊，绝不穿透厚端板，也不画多余屋谷青色折线！
            var xLB = mx(solid.xLBot), xLT = mx(solid.xLTop);
            var xRB = mx(solid.xRBot), xRT = mx(solid.xRTop);
            var yBM = yBotLiftP;
            var yStopM = Math.max(yBM + 1, Math.min(mz(solid.zTopOut) - 1, trimM.yColEpBot));
            var tfM = trimM.cTf;
            addLine(sc, "STEEL_MAIN", xLB, yBM, xRB, yBM, { lw: ELW.THICK });
            addLine(sc, "STEEL_MAIN", xLB, yBM, xLT, yStopM, { lw: ELW.THICK });
            addLine(sc, "STEEL_MAIN", xLB + tfM, yBM, xLT + tfM, yStopM, { lw: ELW.MED });
            addLine(sc, "STEEL_MAIN", xRB, yBM, xRT, yStopM, { lw: ELW.THICK });
            addLine(sc, "STEEL_MAIN", xRB - tfM, yBM, xRT - tfM, yStopM, { lw: ELW.MED });
          } else {
            addPoly(sc, "STEEL_MAIN", solid.outerPoly.map(mapColPt), true, { lw: ELW.THICK });
            // 柱双翼缘内线
            if (solid.outFlangeInner) {
              addPoly(sc, "STEEL_MAIN", solid.outFlangeInner.map(mapColPt), false, { lw: ELW.MED });
            }
            if (solid.inFlangeInner) {
              addPoly(sc, "STEEL_MAIN", solid.inFlangeInner.map(mapColPt), false, { lw: ELW.MED });
            }
          }
        } else {
          addBomTarget(sc, "M:" + solidTag, { type: "poly", pts: polyP });
          addBomTarget(sc, "SUM:member", { type: "poly", pts: polyP });
          addBomTarget(sc, "SUM:total", { type: "poly", pts: polyP });
          // 斜梁上翼缘外轮廓 + 内线（始终连续绘制）
          addLine(sc, "STEEL_MAIN", polyP[0][0], polyP[0][1], polyP[1][0], polyP[1][1], { lw: ELW.THICK });
          if (solid.topFlangeInner) {
            addPoly(sc, "STEEL_MAIN", solid.topFlangeInner.map(function (p) { return [mx(p.x), mz(p.z)]; }), false, { lw: ELW.MED });
          }
          // 斜梁下翼缘外轮廓 + 内线：若端部为端板平接，则下翼缘严格裁剪至水平上端板外端面并顶面齐平 yEpTop，绝不穿过螺栓区！
          var hTrim = rafterHorizBotTrim[fm.id] || null;
          var bOutL = solid.outerPoly[3], bOutR = solid.outerPoly[2];
          var bInL = solid.botFlangeInner ? solid.botFlangeInner[0] : bOutL;
          var bInR = solid.botFlangeInner ? solid.botFlangeInner[1] : bOutR;
          var tfBmMm = (solid.secL && solid.secL.tf) ? solid.secL.tf : 12;
          function interpPtX(pA, pB, xTarget) {
            var dx = pB.x - pA.x;
            if (Math.abs(dx) < 1e-6) { return { x: xTarget, z: pA.z }; }
            var t = Math.max(0, Math.min(1, (xTarget - pA.x) / dx));
            return { x: xTarget, z: pA.z + t * (pB.z - pA.z) };
          }
          var drawBInL = bInL, drawBInR = bInR, drawBOutL = bOutL, drawBOutR = bOutR;
          if (hTrim && hTrim.leftXMm != null && hTrim.leftXMm > bInL.x + 1 && hTrim.leftXMm < bInR.x - 1) {
            drawBInL = { x: hTrim.leftXMm, z: hTrim.leftEpTopZ };
            drawBOutL = { x: hTrim.leftXMm, z: hTrim.leftEpTopZ - tfBmMm };
          }
          if (hTrim && hTrim.rightXMm != null && hTrim.rightXMm < bInR.x - 1 && hTrim.rightXMm > bInL.x + 1) {
            drawBInR = { x: hTrim.rightXMm, z: hTrim.rightEpTopZ };
            drawBOutR = { x: hTrim.rightXMm, z: hTrim.rightEpTopZ - tfBmMm };
          }
          addLine(sc, "STEEL_MAIN", mx(drawBOutL.x), mz(drawBOutL.z), mx(drawBOutR.x), mz(drawBOutR.z), { lw: ELW.THICK });
          addLine(sc, "STEEL_MAIN", mx(drawBInL.x), mz(drawBInL.z), mx(drawBInR.x), mz(drawBInR.z), { lw: ELW.MED });

          // 端封线：连续焊接变截面端、以及平接柱顶连续越过端均不画多余青色端封线！
          var leftIsWeldedKink = solid.pL && weldedKinkNodeIds[solid.pL.nodeId];
          var rightIsWeldedKink = solid.pR && weldedKinkNodeIds[solid.pR.nodeId];
          if (!leftIsWeldedKink && !solid.leftIsHorizCol) {
            addLine(sc, "STEEL_MAIN", polyP[0][0], polyP[0][1], polyP[3][0], polyP[3][1], { lw: ELW.THICK });
          }
          if (!rightIsWeldedKink && !solid.rightIsHorizCol) {
            addLine(sc, "STEEL_MAIN", polyP[1][0], polyP[1][1], polyP[2][0], polyP[2][1], { lw: ELW.THICK });
          }
        }

        // 构件编号 + 截面规格（已在顶部梁尺寸线正下方或柱高尺寸线侧标注过的构件跳过，避免重复与跨内遮挡！）
        var alreadyLabeled = fm.isCol ? !!labeledColIds[fm.id] : !!labeledRafterIds[fm.id];
        if (!alreadyLabeled) {
          var tagStr = memberTags[fm.id] || (fm.isCol ? "GZ-1" : "GL-1");
          var secStr = tagStr + " " + global.FramePortalJoint.formatSecLabel(fm.secA);
          var cxP = mx(solid.midX), cyP = mz(solid.midZ);
          var angD = fm.isCol ? 90 : (Math.atan(solid.slope || 0) * 180 / Math.PI);
          var cands = fm.isCol ? [
            { x: cxP + (solid.side === "L" ? 7.5 : -7.5), y: cyP, rot: 90, penalty: 0 },
            { x: cxP + (solid.side === "L" ? 11.5 : -11.5), y: cyP, rot: 90, penalty: 1 },
            { x: cxP + (solid.side === "L" ? -7.5 : 7.5), y: cyP, rot: 90, penalty: 2 }
          ] : [
            { x: cxP, y: cyP - 6.8, rot: angD, penalty: 0 },
            { x: cxP, y: cyP + 5.8, rot: angD, penalty: 1 },
            { x: cxP, y: cyP - 11.0, rot: angD, penalty: 2 }
          ];
          cands.forEach(function (c) { c.box = placer.estimateTextBox(c.x, c.y, secStr, 2.0, c.rot); });
          var placed = placer.placeBox(cands, "label");
          addText(sc, "TEXT", placed.chosen.x, placed.chosen.y, secStr, 2.0, { align: "center", rot: placed.chosen.rot });
          sc.audit.labels.push({ text: secStr, box: placed.box });
        }
      }
    });

    // 5. 屋面坡度箭头符号（每条屋面坡线标 1 个）
    if (geom && geom.roofSlopes) {
      geom.roofSlopes.forEach(function (rs) {
        if (Math.abs(rs.slope) < 0.005) { return; }
        var midXMm = 0.5 * (rs.pStart.x + rs.pEnd.x);
        var midZMm = 0.5 * (rs.pStart.z + rs.pEnd.z);
        var px = mx(midXMm), py = mz(midZMm) + 2.8;
        var dir = rs.slope >= 0 ? 1 : -1;
        var arrL = 10;
        addLine(sc, "DIM", px - dir * arrL * 0.5, py - Math.abs(rs.slope) * arrL * 0.5, px + dir * arrL * 0.5, py + Math.abs(rs.slope) * arrL * 0.5, { lw: LW.THIN });
        var tipX = px + dir * arrL * 0.5, tipY = py + Math.abs(rs.slope) * arrL * 0.5;
        addLine(sc, "DIM", tipX, tipY, tipX - dir * 1.8, tipY - 0.8, { lw: LW.THIN });
        var slTxt = "i=1:" + fx(1 / Math.abs(rs.slope), 1) + " (" + fx(Math.abs(rs.slope) * 100, 1) + "%)";
        addText(sc, "DIM", px, py + 2.0, slTxt, 1.9, { align: "center" });
      });
    }

    // 6. 构件本体 S6 折角横肋（严格垂直上翼缘、顶紧下翼缘，与变截面法向重合无重影）与 S7 腹板中间横向加劲肋（均匀间距、垂直上翼缘、顶紧下翼缘）
    function evalRaySegIntersect(p0, dirV, a, b) {
      var d2 = { x: b.x - a.x, z: b.z - a.z };
      var det = dirV.x * d2.z - dirV.z * d2.x;
      if (Math.abs(det) < 1e-9) { return null; }
      var rx = a.x - p0.x, rz = a.z - p0.z;
      var t = (rx * d2.z - rz * d2.x) / det;
      return { x: p0.x + t * dirV.x, z: p0.z + t * dirV.z, t: t };
    }

    (bodyStiff.s6 || []).forEach(function (s6) {
      var lSol = (geom && geom.rafterSolids && s6.leftMemberId != null) ? geom.rafterSolids[s6.leftMemberId] : null;
      var rSol = (geom && geom.rafterSolids && s6.rightMemberId != null) ? geom.rafterSolids[s6.rightMemberId] : null;
      var refSol = lSol || rSol;
      var pTop, pBot, uVec;
      if (lSol && lSol.topFlangeInner && lSol.botFlangeInner) {
        pTop = lSol.topFlangeInner[1];
        pBot = lSol.botFlangeInner[1];
        uVec = lSol.u;
      } else if (rSol && rSol.topFlangeInner && rSol.botFlangeInner) {
        pTop = rSol.topFlangeInner[0];
        pBot = rSol.botFlangeInner[0];
        uVec = rSol.u;
      } else {
        var sl6 = num(s6.slope, 0);
        var L6 = Math.hypot(1, sl6) || 1;
        var nDn6 = { x: sl6 / L6, z: -1 / L6 };
        uVec = { x: 1 / L6, z: sl6 / L6 };
        pTop = { x: s6.x * 1000, z: s6.z * 1000 };
        pBot = { x: pTop.x + s6.h * nDn6.x, z: pTop.z + s6.h * nDn6.z };
      }
      var ht6 = Math.max(4, num(s6.t, 10) * 0.5); // mm 半厚，双线实体显示
      var poly6 = [
        [mx(pTop.x - uVec.x * ht6), mz(pTop.z - uVec.z * ht6)],
        [mx(pTop.x + uVec.x * ht6), mz(pTop.z + uVec.z * ht6)],
        [mx(pBot.x + uVec.x * ht6), mz(pBot.z + uVec.z * ht6)],
        [mx(pBot.x - uVec.x * ht6), mz(pBot.z - uVec.z * ht6)]
      ];
      addPoly(sc, "STIFFENER", poly6, true, { lw: ELW.MED });
      addText(sc, "STIFFENER", mx(pBot.x), mz(pBot.z) - 2.8, "S6(-" + s6.t + ")", 1.75, { align: "center" });
      var hl6 = makePaddedSegPoly([mx(pTop.x), mz(pTop.z)], [mx(pBot.x), mz(pBot.z)], 1.5);
      addBomTarget(sc, "S:S6", { type: "poly", pts: hl6 });
      addBomTarget(sc, "SUM:conn", { type: "poly", pts: hl6 });
      addBomTarget(sc, "SUM:total", { type: "poly", pts: hl6 });
    });

    (bodyStiff.s7 || []).forEach(function (s7) {
      var solid = geom ? (geom.rafterSolids[s7.memberId] || geom.colSolids[s7.memberId]) : null;
      if (!solid || solid.isCol || !solid.topFlangeInner || !solid.botFlangeInner) { return; }
      // 沿上翼缘内皮均匀分布，每道严格垂直上翼缘 (nDn) 并顶紧下翼缘内皮（或按设定断开 cutbackMm）
      var t0 = solid.topFlangeInner[0], t1 = solid.topFlangeInner[1];
      var b0 = solid.botFlangeInner[0], b1 = solid.botFlangeInner[1];
      var nDn = solid.nDn || { x: 0, z: -1 };
      var uV = solid.u || { x: 1, z: 0 };
      var ht7 = Math.max(3, num(s7.t, 8) * 0.5);
      var cutMm = Math.max(0, num(s7.cutbackMm, 0));
      for (var k = 1; k <= s7.nPositions; k++) {
        var frac = k / (s7.nPositions + 1);
        var ptT = { x: t0.x + (t1.x - t0.x) * frac, z: t0.z + (t1.z - t0.z) * frac };
        var hitB = evalRaySegIntersect(ptT, nDn, b0, b1);
        var ptB = hitB || { x: b0.x + (b1.x - b0.x) * frac, z: b0.z + (b1.z - b0.z) * frac };
        if (cutMm > 0.5) {
          var lenRib = Math.hypot(ptB.x - ptT.x, ptB.z - ptT.z) || 1;
          var keep = Math.max(0.5, (lenRib - cutMm) / lenRib);
          ptB = { x: ptT.x + (ptB.x - ptT.x) * keep, z: ptT.z + (ptB.z - ptT.z) * keep };
        }
        addPoly(sc, "STIFFENER", [
          [mx(ptT.x - uV.x * ht7), mz(ptT.z - uV.z * ht7)],
          [mx(ptT.x + uV.x * ht7), mz(ptT.z + uV.z * ht7)],
          [mx(ptB.x + uV.x * ht7), mz(ptB.z + uV.z * ht7)],
          [mx(ptB.x - uV.x * ht7), mz(ptB.z - uV.z * ht7)]
        ], true, { lw: ELW.THIN });
        var hl7 = makePaddedSegPoly([mx(ptT.x), mz(ptT.z)], [mx(ptB.x), mz(ptB.z)], 1.2);
        addBomTarget(sc, "S:S7", { type: "poly", pts: hl7 });
        addBomTarget(sc, "SUM:conn", { type: "poly", pts: hl7 });
        addBomTarget(sc, "SUM:total", { type: "poly", pts: hl7 });
      }
    });
    if ((bodyStiff.s7 || []).length > 0) {
      var s70 = bodyStiff.s7[0];
      var cutTxt = s70.cutbackMm > 0 ? (" (下断" + s70.cutbackMm + ")") : " (垂直上翼缘·顶紧下翼缘)";
      addText(sc, "STIFFENER", box.x + box.w - 4, box.y + box.h - 5, "腹板加劲肋 S7: -" + s70.t + "×" + s70.b + " @" + s70.spacingMm + cutTxt, 1.85, { align: "right" });
    }

    // 6.5 在刚架立面图上按真实比例直接绘出全部受力节点实体（对标 PKPM 图 4：端板、小三角肋、斜肋、水平肋、螺栓、柱脚底板与抗剪键！）
    drawElevationJointsInSitu(sc, result, geom, mx, mz, s);

    // 6.6 立面图绘制简洁吊车虚线矩形轮廓框（下边直接顶齐轨顶，不画多余吊车实体，仅标注左 / 右 / 上三向净距）
    var ccRes = result.craneClearance;
    if (ccRes && ccRes.enabled && !ccRes.isSuspended && cfg.showCraneEnvelope !== false && Array.isArray(ccRes.spans) && ccRes.spans.length) {
      sc.audit.craneClearance = ccRes;
      ccRes.spans.forEach(function (sp) {
        var xCL = mx(sp.xCraneL), xCR = mx(sp.xCraneR);
        var yRT = mz(sp.zRailTopMm), yCT = mz(sp.zCraneTop);
        var xColL = mx(sp.xColLInner), xColR = mx(sp.xColRInner);
        var midXSp = 0.5 * (xCL + xCR);
        var envLayer = sp.ok ? "HIDDEN" : "ALERT";

        // 1) 单一简洁虚线长方框（下边严格顶齐轨顶 yRT，上边为吊车顶轮廓 yCT）
        addRect(sc, envLayer, xCL, yRT, xCR - xCL, Math.max(2.0, yCT - yRT), { lw: ELW.MED, dash: "3.5,1.8" });

        // 2) 左安全净距标注（柱内皮 → 吊车左轮廓）
        var ySideDim = Math.max(yRT + (yCT - yRT) * 0.55, Math.min(yCT - 2.6, yRT + 11.2));
        if (yCT - yRT < 7) { ySideDim = 0.5 * (yRT + yCT); }
        var lLayer = sp.left.ok ? "DIM" : "ALERT";
        addLine(sc, lLayer, xColL, ySideDim, xCL, ySideDim, { lw: LW.THIN });
        addLine(sc, lLayer, xColL, ySideDim - 1.4, xColL, ySideDim + 1.4, { lw: LW.THIN });
        addLine(sc, lLayer, xCL, ySideDim - 1.4, xCL, ySideDim + 1.4, { lw: LW.THIN });
        var lTxt = "左:" + sp.left.actual + "(≥" + sp.left.req + ")";
        addText(sc, lLayer, xCL + 1.2, ySideDim + 1.4, lTxt, 1.65, { align: "left" });

        // 3) 右安全净距标注（吊车右轮廓 → 右柱内皮）
        var rLayer = sp.right.ok ? "DIM" : "ALERT";
        addLine(sc, rLayer, xCR, ySideDim, xColR, ySideDim, { lw: LW.THIN });
        addLine(sc, rLayer, xCR, ySideDim - 1.4, xCR, ySideDim + 1.4, { lw: LW.THIN });
        addLine(sc, rLayer, xColR, ySideDim - 1.4, xColR, ySideDim + 1.4, { lw: LW.THIN });
        var rTxt = "右:" + sp.right.actual + "(≥" + sp.right.req + ")";
        addText(sc, rLayer, xCR - 1.2, ySideDim + 1.4, rTxt, 1.65, { align: "right" });

        // 4) 上安全净距标注（最不利位置 xCritTop：吊车顶轮廓 → 屋面斜梁下翼缘外皮）
        var tLayer = sp.top.ok ? "DIM" : "ALERT";
        var xCTopP = mx(sp.xCritTop), yRoofCritP = mz(sp.zRoofAtCrit);
        addLine(sc, tLayer, xCTopP, yCT, xCTopP, yRoofCritP, { lw: LW.THIN });
        addLine(sc, tLayer, xCTopP - 1.4, yCT, xCTopP + 1.4, yCT, { lw: LW.THIN });
        addLine(sc, tLayer, xCTopP - 1.4, yRoofCritP, xCTopP + 1.4, yRoofCritP, { lw: LW.THIN });
        var tTxt = "上:" + sp.top.actual + "(≥" + sp.top.req + ")";
        var tTextX = (xCTopP < midXSp) ? (xCTopP + 1.6) : (xCTopP - 1.6);
        var tTextAlign = (xCTopP < midXSp) ? "left" : "right";
        addText(sc, tLayer, tTextX, 0.5 * (yCT + yRoofCritP) - 0.6, tTxt, 1.65, { align: tTextAlign });

        // 5) 跨内吊车轮廓标题与左/右/上三向净距汇总行
        var sumLine = (ccRes.craneModel || "吊车") + " 轮廓 · 净距(实/样本mm): 左" + sp.left.actual + "/" + sp.left.req +
          " 右" + sp.right.actual + "/" + sp.right.req + " 上" + sp.top.actual + "/" + sp.top.req;
        var ySumLbl = yRT - 4.8;
        addText(sc, sp.ok ? "DIM" : "ALERT", midXSp, ySumLbl, sumLine, TEXT_STD_H, { align: "center" });
        placer.reserve(midXSp - Math.min(58, (xCR - xCL) * 0.48), ySumLbl - 2.0, midXSp + Math.min(58, (xCR - xCL) * 0.48), ySumLbl + 3.6, "label");
      });
    }

    // 7. 节点详图索引圆圈（经 LabelPlacer 防压盖算法选位 + 细引出线，3.0mm 标准字高 = DXF 300）
    result.groups.forEach(function (g) {
      g.instances.forEach(function (inst) {
        var ix = mx(inst.x * 1000), iz = mz(inst.z * 1000);
        var r = 5.0;
        var offsets = (g.kind === "ZJ")
          ? [[12, 8], [-12, 8], [14, 15], [-14, 15]]
          : (g.kind === "J-R"
            ? [[0, -16], [-15, -13], [15, -13], [0, 16]]
            : (g.kind === "J-C"
              ? (inst.side === "M" ? [[18, -16], [-18, -16], [20, 14], [-20, 14]] : [[inst.side === "R" ? 16 : -16, 15], [inst.side === "R" ? 16 : -16, -14], [inst.side === "R" ? -18 : 18, -14]])
              : [[inst.side === "R" ? 15 : -15, 11], [inst.side === "R" ? -15 : 15, -12], [0, 16], [0, -16]]));
        var cands = offsets.map(function (off, idx) {
          var bx = ix + off[0], by = iz + off[1];
          return { x: bx, y: by, penalty: idx * 0.5, box: { x0: bx - r - 0.8, y0: by - r - 0.8, x1: bx + r + 0.8, y1: by + r + 0.8 } };
        });
        var placed = placer.placeBox(cands, "bubble");
        var bx = placed.chosen.x, by = placed.chosen.y;
        addLine(sc, g.ok ? "AXIS" : "ALERT", ix, iz, bx, by, { lw: LW.THIN });
        addCircle(sc, g.ok ? "AXIS" : "ALERT", bx, by, r, { lw: LW.MED });
        addText(sc, g.ok ? "AXIS" : "ALERT", bx, by - 1.15, g.code, TEXT_STD_H, { align: "center" });
        sc.audit.bubbles.push({ code: g.code, box: placed.box });
        sc.hitBoxes.push({ x: bx - r - 1.5, y: by - r - 1.5, w: (r + 1.5) * 2, h: (r + 1.5) * 2, groupCode: g.code });
        var jPad = Math.max(7.5, Math.min(18, 700 * s));
        var jRectSh = { type: "rect", x: ix - jPad, y: iz - jPad, w: jPad * 2, h: jPad * 2 };
        var jBubSh = { type: "circle", cx: bx, cy: by, r: r + 1.2 };
        addBomTarget(sc, "J:" + g.code, jRectSh);
        addBomTarget(sc, "J:" + g.code, jBubSh);
        addBomTarget(sc, "SUM:conn", jRectSh);
        addBomTarget(sc, "SUM:total", jRectSh);
        if (g.kind === "ZJ") {
          addBomTarget(sc, "A:" + g.code, jRectSh);
          addBomTarget(sc, "A:" + g.code, jBubSh);
          addBomTarget(sc, "SUM:anchor", jRectSh);
        } else if (g.kind !== "J-C") {
          addBomTarget(sc, "B:" + g.code, jRectSh);
          addBomTarget(sc, "B:" + g.code, jBubSh);
          addBomTarget(sc, "SUM:bolt", jRectSh);
        }
      });
    });

    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 4.0, result.frameTag + (isMaterialReview ? " 刚架材料复核立面图" : " 刚架立面布置图"), scaleLabelStr);
  }

  // ── 4.5 在刚架立面图上原位真实比例绘制全部主受力节点（与节点详图 1:1 几何同步，精细笔宽 ELW，绝不与钢梁脱节！） ──
  function drawElevationJointsInSitu(sc, result, geom, mx, mz, s) {
    if (!result || !result.groups) { return; }
    var colSolids = (geom && geom.colSolids) || {};
    var rafterSolids = (geom && geom.rafterSolids) || {};

    function drawBoltTick(x1, y1, x2, y2) {
      var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
      var ux = dx / L, uy = dy / L;
      var ext = Math.max(0.45, 36 * s);
      addLine(sc, "BOLT", x1 - ux * ext, y1 - uy * ext, x2 + ux * ext, y2 + uy * ext, { lw: ELW.THIN });
    }

    // 精确插值任意斜梁实体外翼缘在指定纸面 X 处的纸面 Y（彻底消除变截面下翼缘与 S4 三角肋脱节！）
    function evalEdgeYAtPaperX(p1Mm, p2Mm, xPaper) {
      var x1 = mx(p1Mm.x), y1 = mz(p1Mm.z), x2 = mx(p2Mm.x), y2 = mz(p2Mm.z);
      if (Math.abs(x2 - x1) < 1e-6) { return y1; }
      return y1 + (y2 - y1) * ((xPaper - x1) / (x2 - x1));
    }
    function beamTopYAt(bSol, xPaper, fallbackY, fallbackSlope, refX) {
      if (bSol && bSol.outerPoly && bSol.outerPoly.length >= 4) {
        return evalEdgeYAtPaperX(bSol.outerPoly[0], bSol.outerPoly[1], xPaper);
      }
      return fallbackY + (xPaper - refX) * fallbackSlope;
    }
    function beamBotYAt(bSol, xPaper, fallbackY, fallbackSlope, refX) {
      if (bSol && bSol.outerPoly && bSol.outerPoly.length >= 4) {
        return evalEdgeYAtPaperX(bSol.outerPoly[3], bSol.outerPoly[2], xPaper);
      }
      return fallbackY + (xPaper - refX) * fallbackSlope;
    }

    result.groups.forEach(function (g) {
      var calc = g.calc;
      if (!calc) { return; }
      var p = calc.params || {};
      var ly = calc.layout || null;

      (g.instances || []).forEach(function (inst) {
        var ix = mx(inst.x * 1000), iz = mz(inst.z * 1000);
        // 在立面图节点本体上叠加可点击热区，直接点击立面节点即可弹窗编辑
        sc.hitBoxes.push({ x: ix - 6, y: iz - 6, w: 12, h: 12, groupCode: g.code });

        if (g.kind === "J-E" && ly) {
          var cSol = inst.colMember ? colSolids[inst.colMember.id] : null;
          var bSol = inst.beamMember ? rafterSolids[inst.beamMember.id] : null;
          var dir = inst.side === "R" ? -1 : 1; // +1 左边柱向跨内(+X)，-1 右边柱向跨内(-X)
          var cSec = inst.colSec || { h: 550, tf: 12 };
          var bSec = inst.beamSec || { h: 550, tf: 12 };
          var slopeAbs = Math.abs(num(inst.slope, 0.1));
          var epT = Math.max(0.28, num(p.tep, 22) * s);
          var cTf = Math.max(0.20, cSec.tf * s);
          var xOut = cSol ? mx(cSol.outerX) : ix;
          var xIn = cSol ? mx(cSol.xInTop) : (xOut + dir * cSec.h * s);

          if (!calc.isHorizontal) {
            // ── 边柱竖接原位绘制（1:1 复刻节点大样：青色双端板 + S2斜封板 + S1下横肋 + S3斜肋 + 严丝合缝S4三角肋 + S5横肋 + 螺栓） ──
            var xBmFace = bSol ? mx(dir > 0 ? bSol.outerPoly[0].x : bSol.outerPoly[1].x) : (xIn + dir * epT);
            var epBmW = Math.max(0.26, Math.abs(xBmFace - xIn));
            var epColT = Math.max(cTf, (p.colFlangeMatch === "match_ep" ? Math.max(epT, epBmW) : cTf));
            var xColEpL = xIn - dir * epColT;

            var yTopOut = cSol ? mz(cSol.zTopOut) : (iz - Math.abs(xIn - xOut) * slopeAbs);
            var yTopIn = cSol ? mz(cSol.zTopIn) : iz;
            function yCapTopAt(xP) {
              if (Math.abs(xIn - xOut) < 1e-6) { return yTopIn; }
              return yTopOut + (yTopIn - yTopOut) * ((xP - xOut) / (xIn - xOut));
            }
            var yBmTopFace = beamTopYAt(bSol, xBmFace, yTopIn, dir * slopeAbs, xBmFace);
            var yBmBotFace = beamBotYAt(bSol, xBmFace, yBmTopFace - (ly.Hface || bSec.h) * s, dir * slopeAbs, xBmFace);
            // 精确锚定端板底/顶与斜梁上下翼缘一致（对齐 ly.yFlangeBotOuter / ly.yFlangeTopOuter）
            var yEpBot = yBmBotFace - (ly.yFlangeBotOuter || ly.extBot || 30) * s;
            var yEpTop = yBmTopFace + (ly.extTop || 0) * s;
            var isFlushTop = (p.eaveCapMode === "flush_top" || p.eaveCapMode === "flush_roof") && p.nTopExt === 0;
            var colExtP = ((calc.lowerZone && calc.lowerZone.L_col_ext) ? calc.lowerZone.L_col_ext : 60) * s;
            var lTaperP = ((calc.lowerZone && calc.lowerZone.L_taper) ? calc.lowerZone.L_taper : 20) * s;
            var yColEpBot = yEpBot - colExtP;

            // 青色双端板（与节点详图完全同色同构！）
            var yEpTopL = isFlushTop ? yCapTopAt(xColEpL) : yEpTop;
            var yEpTopM = isFlushTop ? yTopIn : yEpTop;
            var yEpTopR = isFlushTop ? yBmTopFace : yEpTop;
            var colEpPts = (epColT > cTf + 0.08 && lTaperP > 0.2) ? [
              [xColEpL, yEpTopL], [xIn, yEpTopM], [xIn, yColEpBot],
              [xIn - dir * cTf, yColEpBot], [xColEpL, yColEpBot + Math.min(colExtP * 0.6, lTaperP)]
            ] : [
              [xColEpL, yEpTopL], [xIn, yEpTopM], [xIn, yColEpBot], [xColEpL, yColEpBot]
            ];
            addPoly(sc, "STEEL_MAIN", colEpPts, true, { lw: ELW.MED });
            addPoly(sc, "STEEL_MAIN", [
              [xIn, yEpBot], [xBmFace, yEpBot], [xBmFace, yEpTopR], [xIn, yEpTopM]
            ], true, { lw: ELW.MED });

            // S2 柱顶顺坡斜封板（双线厚度，与屋面顶皮共线）
            var capT = Math.max(0.22, num(p.s2T, 12) * s);
            if (p.useS2CapOrBoot !== false) {
              addPoly(sc, "STIFFENER", [
                [xOut, yCapTopAt(xOut) - capT], [xColEpL, yCapTopAt(xColEpL) - capT],
                [xColEpL, yCapTopAt(xColEpL)], [xOut, yCapTopAt(xOut)]
              ], true, { lw: ELW.MED });
            }
            // S1 柱腹板下水平加劲肋（与梁下翼缘精确对位，双线厚度）
            var s1T = Math.max(0.20, num(p.s1T, bSec.tf) * s);
            if (p.useS1ColHoriz !== false) {
              addRect(sc, "STIFFENER", Math.min(xOut + dir * cTf, xColEpL), yBmBotFace, Math.abs(xColEpL - (xOut + dir * cTf)), s1T, { lw: ELW.MED });
            }
            // S3 节点域对角斜加劲肋
            if (p.useS3Actual) {
              addLine(sc, "STIFFENER", xOut + dir * cTf, yCapTopAt(xOut + dir * cTf) - capT, xColEpL, yBmBotFace + s1T, { lw: ELW.MED });
            }
            // S4 上下外伸对称小三角形加劲肋（严格贴合斜封板与变截面斜梁上下翼缘外皮，0mm 缝隙！）
            if (p.useS4Actual) {
              var triL = Math.max(1.8, num(p.s4L, 140) * s);
              var triLCol = Math.min(triL, Math.abs(xColEpL - xOut) * 0.44);
              var flatS = Math.max(0.22, 15 * s);
              if (p.nTopExt > 0 && yEpTop > yBmTopFace + 0.3) {
                // 梁侧上外伸小三角肋（沿斜梁真实上翼缘外皮贴合）
                var xTriR = xBmFace + dir * triL;
                addPoly(sc, "STIFFENER", [
                  [xBmFace, yBmTopFace], [xBmFace, yEpTop], [xBmFace + dir * flatS, yEpTop],
                  [xTriR, beamTopYAt(bSol, xTriR, yBmTopFace, dir * slopeAbs, xBmFace)]
                ], true, { lw: ELW.MED });
                // 柱侧上外伸对称小三角肋（沿 S2 斜封板顶皮贴合）
                var xTriL = xColEpL - dir * triLCol;
                addPoly(sc, "STIFFENER", [
                  [xColEpL, yCapTopAt(xColEpL)], [xColEpL, yEpTop], [xColEpL - dir * flatS, yEpTop],
                  [xTriL, yCapTopAt(xTriL)]
                ], true, { lw: ELW.MED });
              }
              if (p.nBotExt > 0 && yBmBotFace > yEpBot + 0.3) {
                // 梁侧下外伸小三角肋（沿变截面斜梁真实下翼缘斜率精确贴合！）
                var xTriRB = xBmFace + dir * triL;
                addPoly(sc, "STIFFENER", [
                  [xBmFace, yBmBotFace], [xBmFace, yEpBot], [xBmFace + dir * flatS, yEpBot],
                  [xTriRB, beamBotYAt(bSol, xTriRB, yBmBotFace, dir * slopeAbs, xBmFace)]
                ], true, { lw: ELW.MED });
              }
            }
            // S5 内排横肋
            if (p.useS5Actual) {
              var tiR = ly.rows.filter(function (r) { return r.group === "topIn"; });
              if (tiR.length >= 2) {
                tiR.sort(function (a, b) { return b.y - a.y; });
                var yS5E = yEpBot + 0.5 * (tiR[0].y + tiR[1].y) * s;
                var s5LE = Math.max(1.5, num(p.s5L, 110) * s);
                addLine(sc, "STIFFENER", xColEpL - dir * s5LE, yS5E, xBmFace + dir * s5LE, yS5E, { lw: ELW.MED });
              }
            }
            // 螺栓排短线（精确定位在双端板间）
            ly.rows.forEach(function (rw) {
              var by = yEpBot + rw.y * s;
              drawBoltTick(xColEpL, by, xBmFace, by);
            });
          } else {
            // ── 边柱平接原位绘制（严格对齐 horizSeamZ：柱顶止于下端板底面，上端板顶面齐平梁下翼缘内皮 + 双线竖靴板与承压竖肋 + S4三角肋 + S5双线竖肋） ──
            var ySeam = (cSol && cSol.horizSeamZ != null) ? mz(cSol.horizSeamZ) : ((cSol ? mz(cSol.zTopIn) : (iz - bSec.h * s)) + epT);
            var yEpBotE = ySeam - epT;
            var yEpTopE = ySeam + epT;
            var extOutP = (ly.extTop || 95) * s;
            var extInP = (ly.extBot || 95) * s;
            var xEpOut = xOut - dir * extOutP;
            var xEpIn = xIn + dir * extInP;
            var xEpMin = Math.min(xEpOut, xEpIn), wEp = Math.abs(xEpIn - xEpOut);
            addRect(sc, "STEEL_MAIN", xEpMin, yEpBotE, wEp, epT, { lw: ELW.MED });
            addRect(sc, "STEEL_MAIN", xEpMin, ySeam, wEp, epT, { lw: ELW.MED });
            var bTfE = Math.max(0.20, bSec.tf * s);
            var bootTE = Math.max(cTf, num(p.s2T, 12) * s);
            var yRoofOut = beamTopYAt(bSol, xOut, yEpTopE + bSec.h * s, dir * slopeAbs, xOut) - bTfE;
            var yRoofOutIn = beamTopYAt(bSol, xOut + dir * bootTE, yRoofOut, dir * slopeAbs, xOut) - bTfE;
            var yRoofIn = beamTopYAt(bSol, xIn, yRoofOut + Math.abs(xIn - xOut) * slopeAbs, dir * slopeAbs, xOut) - bTfE;
            var yRoofInIn = beamTopYAt(bSol, xIn - dir * cTf, yRoofIn, dir * slopeAbs, xOut) - bTfE;
            // 梁端竖向封头靴板（对齐柱外翼缘）+ 柱内翼缘对位满高承压竖肋
            addPoly(sc, "STIFFENER", [[xOut, yEpTopE], [xOut + dir * bootTE, yEpTopE], [xOut + dir * bootTE, yRoofOutIn], [xOut, yRoofOut]], true, { lw: ELW.MED });
            addPoly(sc, "STIFFENER", [[xIn - dir * cTf, yEpTopE], [xIn, yEpTopE], [xIn, yRoofIn], [xIn - dir * cTf, yRoofInIn]], true, { lw: ELW.MED });
            if (p.useS4Actual) {
              var triH = Math.max(1.8, extOutP * 1.2);
              if (p.nTopExt > 0) {
                addPoly(sc, "STIFFENER", [[xOut, yEpTopE], [xEpOut, yEpTopE], [xOut, yEpTopE + triH]], true, { lw: ELW.MED });
                addPoly(sc, "STIFFENER", [[xOut, yEpBotE], [xEpOut, yEpBotE], [xOut, yEpBotE - triH]], true, { lw: ELW.MED });
              }
              if (p.nBotExt > 0) {
                addPoly(sc, "STIFFENER", [[xIn, yEpBotE], [xEpIn, yEpBotE], [xIn, yEpBotE - triH]], true, { lw: ELW.MED });
              }
            }
            if (p.useS5Actual) {
              var xMid = 0.5 * (xOut + xIn);
              var s5H = Math.max(1.8, num(p.s5L, 110) * s);
              var s5TE = Math.max(0.18, num(p.s5T, 10) * s);
              addRect(sc, "STIFFENER", xMid - s5TE * 0.5, yEpTopE, s5TE, s5H, { lw: ELW.MED });
              addRect(sc, "STIFFENER", xMid - s5TE * 0.5, yEpBotE - s5H, s5TE, s5H, { lw: ELW.MED });
            }
            ly.rows.forEach(function (rw) {
              var bx = xEpOut + dir * (ly.Lep - rw.y) * s;
              drawBoltTick(bx, yEpBotE, bx, yEpTopE);
            });
          }
        } else if (g.kind === "J-M") {
          var cSolM = inst.colMember ? colSolids[inst.colMember.id] : null;
          var bSolML = inst.beamL ? rafterSolids[inst.beamL.id] : null;
          var bSolMR = inst.beamR ? rafterSolids[inst.beamR.id] : null;
          var cSecM = inst.colSec || { h: 450, tf: 12 };
          var cWM = cSecM.h * s;
          var cTfM = Math.max(0.20, cSecM.tf * s);
          var xCx = cSolM ? mx(cSolM.axisX) : ix;
          var xCL = xCx - cWM * 0.5, xCR = xCx + cWM * 0.5;
          var epTM = Math.max(0.28, num(p.tep || p.capT, 20) * s);

          if (calc.isRocker) {
            var yTopR = cSolM ? mz(cSolM.zTopOut) : (iz - 450 * s);
            var capWM = num(p.capL, cSecM.h + 40) * s;
            addRect(sc, "STEEL_MAIN", xCx - capWM * 0.5, yTopR, capWM, epTM, { lw: ELW.MED });
            addLine(sc, "STIFFENER", xCx, yTopR + epTM, xCx, yTopR + epTM + num(inst.beamLSec && inst.beamLSec.h, 450) * s, { lw: ELW.MED });
            drawBoltTick(xCx - cWM * 0.25, yTopR, xCx - cWM * 0.25, yTopR + epTM);
            drawBoltTick(xCx + cWM * 0.25, yTopR, xCx + cWM * 0.25, yTopR + epTM);
          } else if (calc.isHorizontal && ly) {
            // ── 中柱平接原位绘制（完全对标 PKPM 图 4：梁连续越过中柱顶，双水平端板位于梁下翼缘标高处，双道满高承压竖肋 + 柱侧双三角肋 + 中心双侧短竖肋 + 竖向螺栓！） ──
            var ySeamM = (cSolM && cSolM.horizSeamZ != null) ? mz(cSolM.horizSeamZ) : (mz(cSolM ? cSolM.zTopOut : (inst.z * 1000 - 480)) + epTM);
            var yEpBotMH = ySeamM - epTM;
            var yEpTopMH = ySeamM + epTM;
            var xEpML = xCL - (ly.extTop || 95) * s;
            var xEpMR = xCR + (ly.extBot || 95) * s;
            var bTfMH = Math.max(0.20, num(inst.beamLSec && inst.beamLSec.tf, 12) * s);
            var yTopML = beamTopYAt(bSolML, xCL, yEpTopMH + num(inst.beamLSec && inst.beamLSec.h, 480) * s, num(inst.slopeL, 0), xCL) - bTfMH;
            var yTopMLIn = beamTopYAt(bSolML, xCL + cTfM, yTopML, num(inst.slopeL, 0), xCL) - bTfMH;
            var yTopMR = beamTopYAt(bSolMR, xCR, yEpTopMH + num(inst.beamRSec && inst.beamRSec.h, 480) * s, num(inst.slopeR, 0), xCR) - bTfMH;
            var yTopMRIn = beamTopYAt(bSolMR, xCR - cTfM, yTopMR, num(inst.slopeR, 0), xCR) - bTfMH;
            // 青色双水平端板
            addRect(sc, "STEEL_MAIN", xEpML, yEpBotMH, xEpMR - xEpML, epTM, { lw: ELW.MED });
            addRect(sc, "STEEL_MAIN", xEpML, ySeamM, xEpMR - xEpML, epTM, { lw: ELW.MED });
            // 梁腹板内对准中柱两翼缘的双道满高竖向承压加劲肋 S2（双线板厚，顶紧斜梁上翼缘内皮！）
            addPoly(sc, "STIFFENER", [[xCL, yEpTopMH], [xCL + cTfM, yEpTopMH], [xCL + cTfM, yTopMLIn], [xCL, yTopML]], true, { lw: ELW.MED });
            addPoly(sc, "STIFFENER", [[xCR - cTfM, yEpTopMH], [xCR, yEpTopMH], [xCR, yTopMR], [xCR - cTfM, yTopMRIn]], true, { lw: ELW.MED });
            // 柱侧左右对称小三角形加劲肋 S4（焊于下端板底面与中柱左右翼缘外侧）
            if (p.useS4Actual) {
              if (p.nTopExt > 0 && (xCL - xEpML) > 0.5) {
                var triHML = Math.max(1.8, (xCL - xEpML) * 1.2);
                addPoly(sc, "STIFFENER", [[xCL, yEpBotMH], [xEpML, yEpBotMH], [xCL, yEpBotMH - triHML]], true, { lw: ELW.MED });
              }
              if (p.nBotExt > 0 && (xEpMR - xCR) > 0.5) {
                var triHMR = Math.max(1.8, (xEpMR - xCR) * 1.2);
                addPoly(sc, "STIFFENER", [[xCR, yEpBotMH], [xEpMR, yEpBotMH], [xCR, yEpBotMH - triHMR]], true, { lw: ELW.MED });
              }
            }
            // 中部对称双侧竖向短加劲肋 S5（梁内 + 柱内双线板厚，完全对标 PKPM 图 4！）
            if (p.useS5Actual) {
              var s5HM = Math.max(1.8, num(p.s5L, 110) * s);
              var s5TM = Math.max(0.18, num(p.s5T, 10) * s);
              addRect(sc, "STIFFENER", xCx - s5TM * 0.5, yEpTopMH, s5TM, s5HM, { lw: ELW.MED });
              addRect(sc, "STIFFENER", xCx - s5TM * 0.5, yEpBotMH - s5HM, s5TM, s5HM, { lw: ELW.MED });
            }
            // 竖向高强螺栓
            ly.rows.forEach(function (rw) {
              var bx = xEpML + (ly.Lep - rw.y) * s;
              drawBoltTick(bx, yEpBotMH, bx, yEpTopMH);
            });
          } else if (ly) {
            // ── 中柱竖接原位绘制（完全对标 PKPM 图 2 (5-5/6-6) 与边柱 J-E：左右各一对双厚端板 + 柱侧厚端板下伸 1:2.5 削斜对接薄柱翼缘 + 水平封顶板 + 上下双道水平加劲肋 + 对称 S5/S4 + 螺栓！） ──
            var xFaceL = bSolML ? mx(bSolML.outerPoly[1].x) : (xCL - epTM);
            var xFaceR = bSolMR ? mx(bSolMR.outerPoly[0].x) : (xCR + epTM);
            var epBmLM = Math.max(0.26, Math.abs(xCL - xFaceL));
            var epBmRM = Math.max(0.26, Math.abs(xFaceR - xCR));
            var epColTM = Math.max(cTfM, (p.colFlangeMatch === "match_ep" ? Math.max(epTM, epBmLM, epBmRM) : cTfM));
            var xColInL = xCL + epColTM;
            var xColInR = xCR - epColTM;

            var yTopMLV = beamTopYAt(bSolML, xFaceL, cSolM ? mz(cSolM.zTopOut) : iz, num(inst.slopeL, 0), xFaceL);
            var yTopMRV = beamTopYAt(bSolMR, xFaceR, cSolM ? mz(cSolM.zTopOut) : iz, num(inst.slopeR, 0), xFaceR);
            var yBotMLV = beamBotYAt(bSolML, xFaceL, yTopMLV - (ly.Hface || 480) * s, num(inst.slopeL, 0), xFaceL);
            var yBotMRV = beamBotYAt(bSolMR, xFaceR, yTopMRV - (ly.Hface || 480) * s, num(inst.slopeR, 0), xFaceR);
            var yTopM = Math.max(yTopMLV, yTopMRV);
            var yBotM = Math.min(yBotMLV, yBotMRV);
            var yEpBM = yBotM - (ly.yFlangeBotOuter || ly.extBot || 30) * s;
            var yEpTM = yTopM + (ly.extTop || 0) * s;
            var colExtPM = ((calc.lowerZone && calc.lowerZone.L_col_ext) ? calc.lowerZone.L_col_ext : 60) * s;
            var lTaperPM = ((calc.lowerZone && calc.lowerZone.L_taper) ? calc.lowerZone.L_taper : 20) * s;
            var yColEpBotM = yEpBM - colExtPM;

            // 1. 左右两对青色厚端板：梁侧端板 + 柱侧厚端板（下伸 L_col_ext 并 1:2.5 削斜对接原柱薄翼缘！）
            addRect(sc, "STEEL_MAIN", xFaceL, yEpBM, epBmLM, yEpTM - yEpBM, { lw: ELW.MED });
            addRect(sc, "STEEL_MAIN", xCR, yEpBM, epBmRM, yEpTM - yEpBM, { lw: ELW.MED });
            var colEpLPts = (epColTM > cTfM + 0.06 && lTaperPM > 0.2) ? [
              [xCL, yEpTM], [xColInL, yEpTM], [xColInL, yColEpBotM + Math.min(colExtPM * 0.6, lTaperPM)],
              [xCL + cTfM, yColEpBotM], [xCL, yColEpBotM]
            ] : [[xCL, yEpTM], [xColInL, yEpTM], [xColInL, yColEpBotM], [xCL, yColEpBotM]];
            var colEpRPts = (epColTM > cTfM + 0.06 && lTaperPM > 0.2) ? [
              [xColInR, yEpTM], [xCR, yEpTM], [xCR, yColEpBotM],
              [xCR - cTfM, yColEpBotM], [xColInR, yColEpBotM + Math.min(colExtPM * 0.6, lTaperPM)]
            ] : [[xColInR, yEpTM], [xCR, yEpTM], [xCR, yColEpBotM], [xColInR, yColEpBotM]];
            addPoly(sc, "STEEL_MAIN", colEpLPts, true, { lw: ELW.MED });
            addPoly(sc, "STEEL_MAIN", colEpRPts, true, { lw: ELW.MED });

            // 2. 柱腹板顶边齐平封口（不另设顶部厚盖板，避免与近处上水平加劲肋间距过近无法施焊）+ 3. 上下两道双线水平加劲肋（-10/-12，顶紧左右柱侧厚端板内皮！）
            if (xColInR > xColInL + 0.2) {
              addLine(sc, "STEEL_MAIN", xColInL, yEpTM, xColInR, yEpTM, { lw: ELW.MED });
              var s1TM = Math.max(0.20, num(p.s1T, 12) * s);
              addRect(sc, "STIFFENER", xColInL, yTopM - s1TM, xColInR - xColInL, s1TM, { lw: ELW.MED });
              addRect(sc, "STIFFENER", xColInL, yBotM, xColInR - xColInL, s1TM, { lw: ELW.MED });
            }

            // 4. 左右外伸对称小三角形加劲肋 S4（严格贴合左右梁真实翼缘斜率）
            if (p.useS4Actual) {
              var triLM = Math.max(1.8, num(p.s4L, 130) * s);
              var flatM = Math.max(0.22, 15 * s);
              if (p.nTopExt > 0 && yEpTM > yTopM + 0.3) {
                addPoly(sc, "STIFFENER", [[xFaceL, yTopMLV], [xFaceL, yEpTM], [xFaceL - flatM, yEpTM], [xFaceL - triLM, beamTopYAt(bSolML, xFaceL - triLM, yTopMLV, num(inst.slopeL, 0), xFaceL)]], true, { lw: ELW.MED });
                addPoly(sc, "STIFFENER", [[xFaceR, yTopMRV], [xFaceR, yEpTM], [xFaceR + flatM, yEpTM], [xFaceR + triLM, beamTopYAt(bSolMR, xFaceR + triLM, yTopMRV, num(inst.slopeR, 0), xFaceR)]], true, { lw: ELW.MED });
              }
              if (p.nBotExt > 0 && yBotM > yEpBM + 0.3) {
                addPoly(sc, "STIFFENER", [[xFaceL, yBotMLV], [xFaceL, yEpBM], [xFaceL - flatM, yEpBM], [xFaceL - triLM, beamBotYAt(bSolML, xFaceL - triLM, yBotMLV, num(inst.slopeL, 0), xFaceL)]], true, { lw: ELW.MED });
                addPoly(sc, "STIFFENER", [[xFaceR, yBotMRV], [xFaceR, yEpBM], [xFaceR + flatM, yEpBM], [xFaceR + triLM, beamBotYAt(bSolMR, xFaceR + triLM, yBotMRV, num(inst.slopeR, 0), xFaceR)]], true, { lw: ELW.MED });
              }
            }

            // 5. 内排栓间双侧水平加劲肋 S5（梁侧 + 柱内侧，完全对标 PKPM 图 2！）
            if (p.useS5Actual) {
              var s5LM = Math.max(1.5, num(p.s5L, 100) * s);
              var s5LCol = Math.min(s5LM, Math.max(0.8, (xColInR - xColInL) * 0.42));
              var s5TMV = Math.max(0.18, num(p.s5T, 10) * s);
              var topInMR = ly.rows.filter(function (r) { return r.group === "topIn"; });
              if (topInMR.length >= 2) {
                topInMR.sort(function (a, b) { return b.y - a.y; });
                var yS5Top = yEpBM + 0.5 * (topInMR[0].y + topInMR[1].y) * s;
                addRect(sc, "STIFFENER", xFaceL - s5LM, yS5Top - s5TMV * 0.5, s5LM, s5TMV, { lw: ELW.MED });
                addRect(sc, "STIFFENER", xColInL, yS5Top - s5TMV * 0.5, s5LCol, s5TMV, { lw: ELW.MED });
                addRect(sc, "STIFFENER", xColInR - s5LCol, yS5Top - s5TMV * 0.5, s5LCol, s5TMV, { lw: ELW.MED });
                addRect(sc, "STIFFENER", xFaceR, yS5Top - s5TMV * 0.5, s5LM, s5TMV, { lw: ELW.MED });
              }
            }

            // 6. 高强螺栓（分别穿过左/右双厚端板）
            ly.rows.forEach(function (rw) {
              var by = yEpBM + rw.y * s;
              drawBoltTick(xFaceL, by, xColInL, by);
              drawBoltTick(xColInR, by, xFaceR, by);
            });
          }
        } else if ((g.kind === "J-R" || g.kind === "J-S") && ly) {
          // ── 屋脊拼接 J-R（竖直青色双端板） & 斜梁分段拼接 J-S（垂直上翼缘青色双端板），左右钢梁到端板外皮严格截止、0mm 穿透！ ──
          var isRidge = g.kind === "J-R";
          var bSolSL = inst.beamL ? rafterSolids[inst.beamL.id] : null;
          var bSolSR = inst.beamR ? rafterSolids[inst.beamR.id] : null;
          var sl = isRidge ? 0 : num(inst.slope, 0.1);
          var ang = Math.atan(sl);
          var cA = Math.cos(ang), sA = Math.sin(ang);
          var epTS = Math.max(0.28, num(p.tep, 20) * s);
          if (isRidge && bSolSL && bSolSR) {
            var epHalfL = Math.abs(ix - mx(bSolSL.outerPoly[1].x));
            var epHalfR = Math.abs(mx(bSolSR.outerPoly[0].x) - ix);
            if (epHalfL > 0.12 && epHalfR > 0.12) { epTS = 0.5 * (epHalfL + epHalfR); }
          } else if (!isRidge && bSolSL && bSolSR) {
            var dL = Math.hypot(ix - mx(bSolSL.outerPoly[1].x), iz - mz(bSolSL.outerPoly[1].z));
            var dR = Math.hypot(mx(bSolSR.outerPoly[0].x) - ix, mz(bSolSR.outerPoly[0].z) - iz);
            if (dL > 0.12 && dR > 0.12) { epTS = 0.5 * (dL + dR); }
          }
          var bmHS = (ly.Hface || num(inst.beamLSec && inst.beamLSec.h, 420)) * s;
          var extTS = (ly.extTop || 0) * s;
          var extBS = (ly.extBot || 0) * s;
          function rpS(lx, lyLocal) { return [ix + lx * cA - lyLocal * sA, iz + lx * sA + lyLocal * cA]; }
          var yTopL_S = extTS, yBotL_S = -bmHS - extBS;
          if (isRidge && bSolSL && bSolSR) {
            var xL_R0 = mx(bSolSL.outerPoly[1].x), xR_R0 = mx(bSolSR.outerPoly[0].x);
            var yTL_R0 = mz(bSolSL.outerPoly[1].z), yTR_R0 = mz(bSolSR.outerPoly[0].z);
            var yBL_R0 = mz(bSolSL.outerPoly[2].z), yBR_R0 = mz(bSolSR.outerPoly[3].z);
            var yTopR_Ep = Math.max(yTL_R0, yTR_R0) + extTS;
            var yBotR_Ep = Math.min(yBL_R0, yBR_R0) - extBS;
            addRect(sc, "STEEL_MAIN", xL_R0, yBotR_Ep, Math.max(0.24, ix - xL_R0), yTopR_Ep - yBotR_Ep, { lw: ELW.MED });
            addRect(sc, "STEEL_MAIN", ix, yBotR_Ep, Math.max(0.24, xR_R0 - ix), yTopR_Ep - yBotR_Ep, { lw: ELW.MED });
            if (p.useS4Actual) {
              var triLR = Math.max(1.8, num(p.s4L, 130) * s);
              if (p.nTopExt > 0 && extTS > 0.3) {
                addPoly(sc, "STIFFENER", [[xL_R0, yTL_R0], [xL_R0, yTopR_Ep], [xL_R0 - triLR, beamTopYAt(bSolSL, xL_R0 - triLR, yTL_R0, num(inst.slopeL, 0.1), xL_R0)]], true, { lw: ELW.MED });
                addPoly(sc, "STIFFENER", [[xR_R0, yTR_R0], [xR_R0, yTopR_Ep], [xR_R0 + triLR, beamTopYAt(bSolSR, xR_R0 + triLR, yTR_R0, num(inst.slopeR, -0.1), xR_R0)]], true, { lw: ELW.MED });
              }
              if (p.nBotExt > 0 && extBS > 0.3) {
                addPoly(sc, "STIFFENER", [[xL_R0, yBL_R0], [xL_R0, yBotR_Ep], [xL_R0 - triLR, beamBotYAt(bSolSL, xL_R0 - triLR, yBL_R0, num(inst.slopeL, 0.1), xL_R0)]], true, { lw: ELW.MED });
                addPoly(sc, "STIFFENER", [[xR_R0, yBR_R0], [xR_R0, yBotR_Ep], [xR_R0 + triLR, beamBotYAt(bSolSR, xR_R0 + triLR, yBR_R0, num(inst.slopeR, -0.1), xR_R0)]], true, { lw: ELW.MED });
              }
            }
            ly.rows.forEach(function (rw) {
              var byR = yBotR_Ep + rw.y * s;
              drawBoltTick(xL_R0, byR, xR_R0, byR);
            });
          } else {
            addPoly(sc, "STEEL_MAIN", [rpS(-epTS, yBotL_S), rpS(0, yBotL_S), rpS(0, yTopL_S), rpS(-epTS, yTopL_S)], true, { lw: ELW.MED });
            addPoly(sc, "STEEL_MAIN", [rpS(0, yBotL_S), rpS(epTS, yBotL_S), rpS(epTS, yTopL_S), rpS(0, yTopL_S)], true, { lw: ELW.MED });
            if (p.useS4Actual) {
              var triLS = Math.max(1.8, num(p.s4L, 130) * s);
              var flatS = Math.max(0.22, 15 * s);
              if (p.nTopExt > 0 && extTS > 0.3) {
                addPoly(sc, "STIFFENER", [rpS(-epTS, 0), rpS(-epTS, extTS), rpS(-epTS - flatS, extTS), rpS(-epTS - triLS, 0)], true, { lw: ELW.MED });
                addPoly(sc, "STIFFENER", [rpS(epTS, 0), rpS(epTS, extTS), rpS(epTS + flatS, extTS), rpS(epTS + triLS, 0)], true, { lw: ELW.MED });
              }
              if (p.nBotExt > 0 && extBS > 0.3) {
                var pB0L = rpS(-epTS, -bmHS), pB1L = rpS(-epTS, -bmHS - extBS), pB1fL = rpS(-epTS - flatS, -bmHS - extBS), pB2L = rpS(-epTS - triLS, -bmHS);
                var pB0R = rpS(epTS, -bmHS), pB1R = rpS(epTS, -bmHS - extBS), pB1fR = rpS(epTS + flatS, -bmHS - extBS), pB2R = rpS(epTS + triLS, -bmHS);
                pB2L[1] = beamBotYAt(bSolSL, pB2L[0], pB2L[1], sl, pB0L[0]);
                pB2R[1] = beamBotYAt(bSolSR, pB2R[0], pB2R[1], sl, pB0R[0]);
                addPoly(sc, "STIFFENER", [pB0L, pB1L, pB1fL, pB2L], true, { lw: ELW.MED });
                addPoly(sc, "STIFFENER", [pB0R, pB1R, pB1fR, pB2R], true, { lw: ELW.MED });
              }
            }
            ly.rows.forEach(function (rw) {
              var yLoc = yBotL_S + rw.y * s;
              var p1 = rpS(-epTS, yLoc), p2 = rpS(epTS, yLoc);
              drawBoltTick(p1[0], p1[1], p2[0], p2[1]);
            });
          }
        } else if (g.kind === "ZJ") {
          // ── 柱脚原位绘制（对标 PKPM 图 5：青色底板 + 腹板中间竖向加劲板 + 靴梁/翼缘加劲肋 + 垫板 + 抗剪键；钢架图不绘地脚螺栓！） ──
          var cSolB = inst.colMember ? colSolids[inst.colMember.id] : null;
          var lbP = num(p.Lbase, 540) * s;
          var tbP = Math.max(0.32, num(p.tBase, 20) * s);
          var xBaseCx = cSolB ? mx(0.5 * (cSolB.outerX + (cSolB.xInBot != null ? cSolB.xInBot : cSolB.outerX))) : ix;
          if (cSolB && cSolB.side === "M") { xBaseCx = mx(cSolB.axisX); }
          // 底板：底板底面严格坐于柱底设计标高 iz (±0.000)，底板顶面为 yPlateTop = iz + tbP（与左侧标高及柱高尺寸线 0mm 严格齐平！）
          var yPlateTop = iz + tbP;
          addRect(sc, "STEEL_MAIN", xBaseCx - lbP * 0.5, iz, lbP, tbP, { lw: ELW.THICK });
          // 腹板中间竖向加劲板（与柱脚大样 100% 同步：按 calc.midRibXs 1/3 点双道或居中单道！）+ 平板刚接切角矩形外伸加劲板
          var midHP = Math.max(2.0, num(calc.midStiffH, 220) * s);
          var midTP = Math.max(0.22, num(calc.midStiffT, 10) * s);
          var midXsElev = (calc.midRibXs && calc.midRibXs.length) ? calc.midRibXs : [0];
          if (calc.isFixed && calc.baseStyle === "boot") {
            var bootHP = Math.max(2.2, num(p.bootH, 240) * s);
            addRect(sc, "STIFFENER", xBaseCx - lbP * 0.48, yPlateTop, lbP * 0.96, bootHP, { lw: ELW.MED });
          } else {
            var stHP = calc.isFixed ? Math.max(2.0, num(p.stiffH, 220) * s) : midHP;
            midXsElev.forEach(function (rxMm) {
              var rxP = xBaseCx + rxMm * s;
              addRect(sc, "STIFFENER", rxP - midTP * 0.5, yPlateTop, midTP, calc.isFixed ? stHP : midHP, { lw: ELW.MED });
            });
            if (calc.isFixed) {
              // 平板刚接柱脚：立面采用切角矩形加劲板（与节点详图 1:1 同步，绝不用三角形！）
              var cHBotP = (inst.colSec ? inst.colSec.h : 350) * s;
              var xBL = xBaseCx - lbP * 0.5, xBR = xBaseCx + lbP * 0.5;
              var xCLB = xBaseCx - cHBotP * 0.5, xCRB = xBaseCx + cHBotP * 0.5;
              var cantBL = Math.max(0.5, xCLB - xBL), chBL = Math.min(cantBL * 0.42, stHP * 0.36);
              var cantBR = Math.max(0.5, xBR - xCRB), chBR = Math.min(cantBR * 0.42, stHP * 0.36);
              addPoly(sc, "STIFFENER", [[xCLB, yPlateTop], [xBL, yPlateTop], [xBL, yPlateTop + stHP - chBL], [xBL + chBL, yPlateTop + stHP], [xCLB, yPlateTop + stHP]], true, { lw: ELW.MED });
              addPoly(sc, "STIFFENER", [[xCRB, yPlateTop], [xBR, yPlateTop], [xBR, yPlateTop + stHP - chBR], [xBR - chBR, yPlateTop + stHP], [xCRB, yPlateTop + stHP]], true, { lw: ELW.MED });
            }
          }
          // 垫板（坐于底板上表面 yPlateTop，不绘制地脚螺栓杆与弯钩！）
          var padWP = Math.max(0.9, num(calc.padW, 80) * s);
          var padTP = Math.max(0.25, num(calc.padT, 20) * s);
          (calc.holeXs || []).forEach(function (hxMm) {
            if (Math.abs(hxMm) > 1 || !(calc.isFixed && calc.baseStyle === "boot")) {
              var hxP = xBaseCx + hxMm * s;
              addRect(sc, "STIFFENER", hxP - padWP * 0.5, yPlateTop, padWP, padTP, { lw: ELW.THIN });
            }
          });
          // 抗剪键（焊于底板底面 iz 下方）
          if (p.useShearKey) {
            var kWP = Math.max(1.0, num(p.keyB, 100) * s * 0.55);
            var kDP = Math.max(1.2, num(p.keyD, 80) * s);
            addRect(sc, "STIFFENER", xBaseCx - kWP * 0.5, iz - kDP, kWP, kDP, { lw: ELW.MED });
          }
        } else if (g.kind === "J-C") {
          // ── 吊车实腹钢牛腿 + 吊车梁 + 轨道 + 上翼缘制动连接板 原位 1:1 真实绘制（与节点详图共用同一装配几何函数！） ──
          var cSolLow = inst.colLow ? colSolids[inst.colLow.id] : null;
          var cSolUp = inst.colHigh ? colSolids[inst.colHigh.id] : null;
          var cSecLow = inst.colSec || { h: 600, b: 250, tw: 10, tf: 14 };
          var cSecUp = inst.colUpperSec || cSecLow;
          var cTfLowP = Math.max(0.20, num(cSecLow.tf, 14) * s);
          var cTfUpP = Math.max(0.18, num(cSecUp.tf, 12) * s);
          var xLowL, xLowR, xUpL, xUpR;
          var activeSides = [];
          if (inst.side === "L") {
            xLowL = cSolLow ? mx(cSolLow.outerX) : ix;
            xLowR = cSolLow ? mx(cSolLow.xInTop) : (xLowL + cSecLow.h * s);
            xUpL = cSolUp ? mx(cSolUp.outerX) : xLowL;
            xUpR = cSolUp ? mx(cSolUp.xInBot) : (xUpL + cSecUp.h * s);
            activeSides.push({ dir: +1, xInLow: xLowR, xInUp: xUpR });
          } else if (inst.side === "R") {
            xLowR = cSolLow ? mx(cSolLow.outerX) : ix;
            xLowL = cSolLow ? mx(cSolLow.xInTop) : (xLowR - cSecLow.h * s);
            xUpR = cSolUp ? mx(cSolUp.outerX) : xLowR;
            xUpL = cSolUp ? mx(cSolUp.xInBot) : (xUpR - cSecUp.h * s);
            activeSides.push({ dir: -1, xInLow: xLowL, xInUp: xUpL });
          } else {
            xLowL = cSolLow ? mx(cSolLow.xLTop) : (ix - cSecLow.h * 0.5 * s);
            xLowR = cSolLow ? mx(cSolLow.xRTop) : (ix + cSecLow.h * 0.5 * s);
            xUpL = cSolUp ? mx(cSolUp.xLBot) : (ix - cSecUp.h * 0.5 * s);
            xUpR = cSolUp ? mx(cSolUp.xRBot) : (ix + cSecUp.h * 0.5 * s);
            var cbM = inst.corbelMeta || {};
            if (cbM.hasLeft !== false) { activeSides.push({ dir: -1, xInLow: xLowL, xInUp: xUpL }); }
            if (cbM.hasRight !== false) { activeSides.push({ dir: +1, xInLow: xLowR, xInUp: xUpR }); }
            if (!activeSides.length) {
              activeSides.push({ dir: -1, xInLow: xLowL, xInUp: xUpL });
              activeSides.push({ dir: +1, xInLow: xLowR, xInUp: xUpR });
            }
          }
          drawCorbelAssembly(sc, {
            p: p,
            yCorbTop: iz,
            s: s,
            lw: ELW,
            isDetail: false,
            drawColumnBody: false,
            xLowL: xLowL, xLowR: xLowR,
            xUpL: xUpL, xUpR: xUpR,
            cTfLow: cTfLowP, cTfUp: cTfUpP,
            sides: activeSides
          });
        }
      });
    });
  }

  // =========================================================================
  // 5. 端板正面大样 A-A（梁侧剖视实线剖面 + 右侧纯钻孔尺寸链 + 左侧大段定位）
  // =========================================================================
  function drawEndplateFrontView(sc, calc, fx0, fy0, s, titleTxt, opts) {
    var o = opts || {};
    var p = calc.params;
    var ly = calc.layout;
    var Bep = p.Bep, Lep = ly.Lep, sb = p.sb;
    var eSide = Math.round((Bep - sb) * 0.5);
    var fw = Bep * s, fh = Lep * s;
    var cx = fx0 + fw * 0.5;

    // 1. 端板外轮廓（粗实线）
    addRect(sc, "STEEL_MAIN", fx0, fy0, fw, fh, { lw: LW.THICK });

    // 2. 梁侧实线剖切 H 型钢轮廓（真实梁宽 beamSec.b，而非虚线占位！）
    var bSec = o.beamSec || { b: Math.min(Bep - 20, 220), tw: 8, tf: 12 };
    var bW = Math.min(fw - 0.8, Math.max(4, num(bSec.b, Bep - 20) * s));
    var twP = Math.max(0.7, num(bSec.tw, 8) * s);
    var yBotO = fy0 + ly.yFlangeBotOuter * s;
    var yBotI = fy0 + ly.yFlangeBotInner * s;
    var yTopI = fy0 + ly.yFlangeTopInner * s;
    var yTopO = fy0 + ly.yFlangeTopOuter * s;
    addRect(sc, "STEEL_MAIN", cx - bW * 0.5, yBotO, bW, Math.max(0.8, yBotI - yBotO), { lw: LW.THICK });
    addRect(sc, "STEEL_MAIN", cx - bW * 0.5, yTopI, bW, Math.max(0.8, yTopO - yTopI), { lw: LW.THICK });
    addRect(sc, "STEEL_MAIN", cx - twP * 0.5, yBotI, twP, Math.max(1.0, yTopI - yBotI), { lw: LW.THICK });

    // 3. 外伸背肋 S4 & 内排横肋 S5 实线断面
    if (p.useS4Actual) {
      var s4tP = Math.max(0.8, num(p.s4T, 10) * s);
      if (p.nTopExt > 0 && Lep > ly.yFlangeTopOuter + 1) {
        addRect(sc, "STIFFENER", cx - s4tP * 0.5, yTopO, s4tP, (Lep - ly.yFlangeTopOuter) * s, { lw: LW.MED });
      }
      if (p.nBotExt > 0 && ly.yFlangeBotOuter > 1) {
        addRect(sc, "STIFFENER", cx - s4tP * 0.5, fy0, s4tP, ly.yFlangeBotOuter * s, { lw: LW.MED });
      }
    }
    if (p.useS5Actual) {
      var topInRowsAA = ly.rows.filter(function (rw) { return rw.group === "topIn"; });
      if (topInRowsAA.length >= 2) {
        topInRowsAA.sort(function (a, b) { return b.y - a.y; });
        var yS5AA = fy0 + 0.5 * (topInRowsAA[0].y + topInRowsAA[1].y) * s;
        var s5tAA = Math.max(0.75, num(p.s5T, 10) * s);
        var halfS5W = Math.max(2, (bW - twP) * 0.5 - 0.6);
        addRect(sc, "STIFFENER", cx - twP * 0.5 - halfS5W, yS5AA - s5tAA * 0.5, halfS5W, s5tAA, { lw: LW.MED });
        addRect(sc, "STIFFENER", cx + twP * 0.5, yS5AA - s5tAA * 0.5, halfS5W, s5tAA, { lw: LW.MED });
      }
    }

    // 4. 贯通竖向对称轴线 + 螺栓列竖向中心线 + 螺栓排水平中心线
    var bxL = fx0 + eSide * s;
    var bxR = fx0 + (Bep - eSide) * s;
    addLine(sc, "AXIS", cx, fy0 - 3.0, cx, fy0 + fh + 3.0, { lw: LW.AXIS });
    addLine(sc, "AXIS", bxL, fy0 - 2.2, bxL, fy0 + fh + 2.2, { lw: LW.AXIS });
    addLine(sc, "AXIS", bxR, fy0 - 2.2, bxR, fy0 + fh + 2.2, { lw: LW.AXIS });

    // 5. 双列高强螺栓正面图元（带水平贯通中心线 + 六角轮廓）
    var rBoltP = Math.max(0.9, calc.boltSpec.d0 * 0.5 * s);
    ly.rows.forEach(function (rw) {
      var by = fy0 + rw.y * s;
      addLine(sc, "AXIS", fx0 - 1.5, by, fx0 + fw + 1.5, by, { lw: LW.AXIS });
      addBoltPlan(sc, bxL, by, rBoltP, true);
      addBoltPlan(sc, bxR, by, rBoltP, true);
    });

    // 碰撞红圈警示
    if (calc.clearances && !calc.clearances.ok) {
      calc.clearances.collisions.forEach(function (col) {
        addCircle(sc, "ALERT", cx, fy0 + num(col.y, Lep * 0.5) * s, Math.max(5, fw * 0.25), { lw: LW.MED });
      });
    }

    // 6. 底部横向两层尺寸链：内层 eSide | sb | eSide，外层 Bep（严格 eLeft === eRight）
    addDimChain(sc,
      [[fx0, fy0], [bxL, fy0], [bxR, fy0], [fx0 + fw, fy0]],
      [String(eSide), String(sb), String(eSide)],
      -4.6,
      { h: 1.9, auditTag: "ep_width", auditTotal: Bep, eLeft: eSide, eRight: Bep - eSide - sb }
    );
    addLinearDim(sc, fx0, fy0, fx0 + fw, fy0, -9.2, String(Bep), { h: 2.0 });

    // 7. 左侧竖向大段尺寸链（仅标 d_ep_bot | H_bv | H_ext_top，干净无碎片）
    var leftPtsY = [0, ly.yFlangeBotOuter, ly.yFlangeTopOuter, Lep];
    var leftClean = [leftPtsY[0]];
    for (var li = 1; li < leftPtsY.length; li++) {
      if (leftPtsY[li] - leftClean[leftClean.length - 1] >= 1) { leftClean.push(leftPtsY[li]); }
    }
    var leftPts = leftClean.map(function (yv) { return [fx0, fy0 + yv * s]; });
    var leftLbls = [];
    for (var lj = 1; lj < leftClean.length; lj++) { leftLbls.push(String(Math.round(leftClean[lj] - leftClean[lj - 1]))); }
    addDimChain(sc, leftPts, leftLbls, 5.0, { h: 1.85, auditTag: "ep_left_zones", auditTotal: Lep });

    // 8. 右侧竖向纯钻孔尺寸链（仅含 端板底 → 各排螺栓中心 → 端板顶，绝不混入 12mm 翼缘厚/15mm 碎段！）
    var boltYSet = [0];
    ly.rows.forEach(function (rw) { boltYSet.push(Math.round(rw.y)); });
    boltYSet.push(Lep);
    boltYSet.sort(function (a, b) { return a - b; });
    var rightClean = [boltYSet[0]];
    for (var ri = 1; ri < boltYSet.length; ri++) {
      if (boltYSet[ri] - rightClean[rightClean.length - 1] >= 1) { rightClean.push(boltYSet[ri]); }
    }
    var rightPts = rightClean.map(function (yv) { return [fx0 + fw, fy0 + yv * s]; });
    var rightLbls = [];
    for (var rj = 1; rj < rightClean.length; rj++) { rightLbls.push(String(Math.round(rightClean[rj] - rightClean[rj - 1]))); }
    addDimChain(sc, rightPts, rightLbls, -5.2, { h: 1.9, auditTag: "ep_right_bolts", auditTotal: Lep });
    // 右侧外层：端板总长 Lep
    addLinearDim(sc, fx0 + fw, fy0, fx0 + fw, fy0 + fh, -11.2, String(Lep), { h: 2.05 });

    addText(sc, "TEXT", cx, fy0 + fh + 3.2, titleTxt || "A-A 端板钻孔剖视", 2.05, { align: "center" });
    addText(sc, "TEXT", cx, fy0 - 13.8, calc.plateSpec + " / " + calc.nBoltsTotal + "M" + calc.boltSpec.d + "(" + calc.boltSpec.grade + ")", 1.8, { align: "center" });
  }

  // ── 水平端板俯视大样 A-A（横向与平接立面 1:1 同向：左→右为端板总长 Lep，下→上为端板宽 Bep） ──
  function drawHorizontalEndplatePlanView(sc, calc, px0, py0, s, titleTxt, opts) {
    var o = opts || {};
    var p = calc.params;
    var ly = calc.layout;
    var Bep = p.Bep, Lep = ly.Lep, sb = p.sb;
    var eSide = Math.round((Bep - sb) * 0.5);
    var fw = Lep * s, fh = Bep * s;
    var cy = py0 + fh * 0.5;
    // 左端 x = px0 对应 layout y = Lep（边柱外侧受拉端 / 中柱左侧），右端 x = px0 + fw 对应 layout y = 0
    function xFromLy(yMm) { return px0 + (Lep - yMm) * s; }

    // 1. 水平端板外轮廓（粗实线）
    addRect(sc, "STEEL_MAIN", px0, py0, fw, fh, { lw: LW.THICK });

    // 2. 柱 H 型钢截面实线投影（左翼缘、右翼缘、水平居中腹板）
    var cSec = o.colSec || { b: Math.min(Bep - 20, 220), tw: 8, tf: 12 };
    var cB = Math.min(fh - 0.8, Math.max(4, num(cSec.b, Bep - 20) * s));
    var twP = Math.max(0.7, num(cSec.tw, 8) * s);
    var xFLOut = xFromLy(ly.yFlangeTopOuter);
    var xFLIn = xFromLy(ly.yFlangeTopInner);
    var xFRIn = xFromLy(ly.yFlangeBotInner);
    var xFROut = xFromLy(ly.yFlangeBotOuter);
    addRect(sc, "STEEL_MAIN", xFLOut, cy - cB * 0.5, Math.max(0.8, xFLIn - xFLOut), cB, { lw: LW.THICK });
    addRect(sc, "STEEL_MAIN", xFRIn, cy - cB * 0.5, Math.max(0.8, xFROut - xFRIn), cB, { lw: LW.THICK });
    addRect(sc, "STEEL_MAIN", xFLIn, cy - twP * 0.5, Math.max(1.0, xFRIn - xFLIn), twP, { lw: LW.THICK });

    // 3. 外伸小三角肋 S4 & 中部竖向短肋 S5 断面
    if (p.useS4Actual) {
      var s4tP = Math.max(0.8, num(p.s4T, 10) * s);
      if (p.nTopExt > 0 && xFLOut > px0 + 1) {
        addRect(sc, "STIFFENER", px0, cy - s4tP * 0.5, xFLOut - px0, s4tP, { lw: LW.MED });
      }
      if (p.nBotExt > 0 && px0 + fw > xFROut + 1) {
        addRect(sc, "STIFFENER", xFROut, cy - s4tP * 0.5, (px0 + fw) - xFROut, s4tP, { lw: LW.MED });
      }
    }
    if (p.useS5Actual && o.xS5Mm != null) {
      var xS5P = xFromLy(o.xS5Mm);
      var s5tP = Math.max(0.75, num(p.s5T, 10) * s);
      var halfS5H = Math.max(2, (cB - twP) * 0.5 - 0.6);
      addRect(sc, "STIFFENER", xS5P - s5tP * 0.5, cy + twP * 0.5, s5tP, halfS5H, { lw: LW.MED });
      addRect(sc, "STIFFENER", xS5P - s5tP * 0.5, cy - twP * 0.5 - halfS5H, s5tP, halfS5H, { lw: LW.MED });
    }

    // 4. 贯通水平对称轴线 + 双排水平栓列中心线 + 各竖向栓排中心线
    var byBot = py0 + eSide * s;
    var byTop = py0 + (Bep - eSide) * s;
    addLine(sc, "AXIS", px0 - 3.0, cy, px0 + fw + 3.0, cy, { lw: LW.AXIS });
    addLine(sc, "AXIS", px0 - 2.0, byBot, px0 + fw + 2.0, byBot, { lw: LW.AXIS });
    addLine(sc, "AXIS", px0 - 2.0, byTop, px0 + fw + 2.0, byTop, { lw: LW.AXIS });

    var rBoltP = Math.max(0.9, calc.boltSpec.d0 * 0.5 * s);
    ly.rows.forEach(function (rw) {
      var bx = xFromLy(rw.y);
      addLine(sc, "AXIS", bx, py0 - 1.5, bx, py0 + fh + 1.5, { lw: LW.AXIS });
      addBoltPlan(sc, bx, byBot, rBoltP, true);
      addBoltPlan(sc, bx, byTop, rBoltP, true);
    });

    // 5. 上方横向大段尺寸链（左外伸 | 柱截面高 | 右外伸）
    var topXSet = [0, ly.extTop, ly.extTop + ly.Hface, Lep];
    var topClean = [topXSet[0]];
    for (var ti = 1; ti < topXSet.length; ti++) {
      if (topXSet[ti] - topClean[topClean.length - 1] >= 1) { topClean.push(topXSet[ti]); }
    }
    var topPts = topClean.map(function (xv) { return [px0 + xv * s, py0 + fh]; });
    var topLbls = [];
    for (var tj = 1; tj < topClean.length; tj++) { topLbls.push(String(Math.round(topClean[tj] - topClean[tj - 1]))); }
    addDimChain(sc, topPts, topLbls, 4.6, { h: 1.8, auditTag: "ep_left_zones", auditTotal: Lep });

    // 6. 下方横向两层纯钻孔尺寸链（内层：板边→各排栓→板边；外层：端板总长 Lep）
    var boltXSet = [0];
    ly.rows.forEach(function (rw) { boltXSet.push(Math.round(Lep - rw.y)); });
    boltXSet.push(Lep);
    boltXSet.sort(function (a, b) { return a - b; });
    var botClean = [boltXSet[0]];
    for (var bi = 1; bi < boltXSet.length; bi++) {
      if (boltXSet[bi] - botClean[botClean.length - 1] >= 1) { botClean.push(boltXSet[bi]); }
    }
    var botPts = botClean.map(function (xv) { return [px0 + xv * s, py0]; });
    var botLbls = [];
    for (var bj = 1; bj < botClean.length; bj++) { botLbls.push(String(Math.round(botClean[bj] - botClean[bj - 1]))); }
    addDimChain(sc, botPts, botLbls, -4.8, { h: 1.85, auditTag: "ep_right_bolts", auditTotal: Lep });
    addLinearDim(sc, px0, py0, px0 + fw, py0, -10.0, String(Lep), { h: 1.95 });

    // 7. 右侧竖向两层尺寸链（eSide | sb | eSide 与总宽 Bep）
    addDimChain(sc,
      [[px0 + fw, py0], [px0 + fw, byBot], [px0 + fw, byTop], [px0 + fw, py0 + fh]],
      [String(eSide), String(sb), String(eSide)],
      -4.6,
      { h: 1.8, auditTag: "ep_width", auditTotal: Bep, eLeft: eSide, eRight: Bep - eSide - sb }
    );
    addLinearDim(sc, px0 + fw, py0, px0 + fw, py0 + fh, -9.8, String(Bep), { h: 1.9 });

    addText(sc, "TEXT", px0 + fw * 0.5, py0 + fh + 9.2, titleTxt || "A-A 水平端板俯视", 2.0, { align: "center" });
    addText(sc, "TEXT", px0 + fw * 0.5, py0 - 14.5, calc.plateSpec + " / " + calc.nBoltsTotal + "M" + calc.boltSpec.d + "(" + calc.boltSpec.grade + ")", 1.75, { align: "center" });
  }

  // ── B-B 柱节点域水平剖面（展示柱外翼缘 t_fc0、柱腹板、换厚内翼缘 t_fc1、端板 Bep×tep、双列螺栓、成对 S1 带 20×20 根部切角） ──
  function drawPanelZoneSectionBB(sc, calc, colSec, bx0, by0, s) {
    var p = calc.params;
    var lz = calc.lowerZone || {};
    var cH = colSec.h * s;
    var cB = colSec.b * s;
    var cTf0 = Math.max(0.9, colSec.tf * s);
    var tFc1Mm = lz.tFc1 || (p.colFlangeMatch === "match_ep" ? Math.max(colSec.tf, p.tep) : colSec.tf);
    var cTf1 = Math.max(0.9, tFc1Mm * s);
    var twMm = (calc.panelCheck && calc.panelCheck.twPanel) ? calc.panelCheck.twPanel : colSec.tw;
    var cTw = Math.max(0.7, twMm * s);
    var epT = Math.max(1.2, p.tep * s);
    var epB = p.Bep * s;
    var cy = by0 + Math.max(cB, epB) * 0.5;
    var colX0 = bx0;
    var colX1 = bx0 + cH;

    // 柱外翼缘（左侧，厚 t_fc0，宽 colSec.b）
    addRect(sc, "STEEL_MAIN", colX0, cy - cB * 0.5, cTf0, cB, { lw: LW.THICK });
    // 柱侧端板/拼板（右侧，与梁侧端板严格等宽 Bep、厚 t_fc1）
    addRect(sc, "STEEL_MAIN", colX1 - cTf1, cy - epB * 0.5, cTf1, epB, { lw: LW.THICK });
    // 柱腹板（居中，厚 twPanel）
    addRect(sc, "STEEL_MAIN", colX0 + cTf0, cy - cTw * 0.5, cH - cTf0 - cTf1, cTw, { lw: LW.THICK });

    // 成对水平加劲肋 S1（上下两侧各一块，腹板根部带 20×20 切角！）
    if (p.useS1ColHoriz !== false) {
      var copeP = Math.min((cB - cTw) * 0.28, Math.max(1.0, 20 * s));
      var xL = colX0 + cTf0, xR = colX1 - cTf1;
      // 上侧 S1
      var yU0 = cy + cTw * 0.5, yU1 = cy + cB * 0.5 - 0.5;
      addPoly(sc, "STIFFENER", [
        [xL + copeP, yU0], [xR - copeP, yU0], [xR, yU0 + copeP], [xR, yU1], [xL, yU1], [xL, yU0 + copeP]
      ], true, { lw: LW.MED });
      // 下侧 S1
      var yD0 = cy - cTw * 0.5, yD1 = cy - cB * 0.5 + 0.5;
      addPoly(sc, "STIFFENER", [
        [xL + copeP, yD0], [xR - copeP, yD0], [xR, yD0 - copeP], [xR, yD1], [xL, yD1], [xL, yD0 - copeP]
      ], true, { lw: LW.MED });
    }

    // 梁端板（紧贴柱内翼缘右侧，宽 Bep × 厚 tep）
    addRect(sc, "STEEL_MAIN", colX1, cy - epB * 0.5, epT, epB, { lw: LW.THICK });
    // 梁腹板短段示意
    addLine(sc, "STEEL_MAIN", colX1 + epT, cy - cTw * 0.5, colX1 + epT + 8, cy - cTw * 0.5, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", colX1 + epT, cy + cTw * 0.5, colX1 + epT + 8, cy + cTw * 0.5, { lw: LW.MED });
    addBreakLine(sc, colX1 + epT + 8, cy - cTw * 2.2, colX1 + epT + 8, cy + cTw * 2.2);

    // 中心轴线与双列螺栓（穿过换厚内翼缘与端板）
    addLine(sc, "AXIS", colX0 - 2.5, cy, colX1 + epT + 10, cy, { lw: LW.AXIS });
    var halfSb = p.sb * 0.5 * s;
    addBoltElevation(sc, colX1 - cTf1, cy + halfSb, colX1 + epT, cy + halfSb, calc.boltSpec.d * s);
    addBoltElevation(sc, colX1 - cTf1, cy - halfSb, colX1 + epT, cy - halfSb, calc.boltSpec.d * s);

    // 关键尺寸标注（柱高 colSec.h，柱外翼缘宽 colSec.b，两块拼板等宽 Bep）
    addLinearDim(sc, colX0, cy - Math.max(cB, epB) * 0.5, colX1, cy - Math.max(cB, epB) * 0.5, -4.5, String(colSec.h), { h: 1.8 });
    addLinearDim(sc, colX0, cy - cB * 0.5, colX0, cy + cB * 0.5, 4.5, String(colSec.b), { h: 1.8 });
    addLinearDim(sc, colX1 + epT, cy - epB * 0.5, colX1 + epT, cy + epB * 0.5, -11.5, String(p.Bep), { h: 1.8 });

    // 标题与切角标注
    addText(sc, "TEXT", colX0 + (cH + epT) * 0.5, cy + Math.max(cB, epB) * 0.5 + 3.2, "B-B 柱节点域水平剖面", 1.95, { align: "center" });
    addText(sc, "STIFFENER", colX0 + cH * 0.5, cy - Math.max(cB, epB) * 0.5 - 9.0, "双拼板等宽" + p.Bep + " / S1内角20×20切角 / t=" + tFc1Mm + " / tw=" + twMm, 1.65, { align: "center" });
  }

  // =========================================================================
  // 6. 六大专精主节点大样绘制（对标 23G518-1 / PKPM-STS 三视图施工图深度）
  // =========================================================================

  // (1) J-E 边柱梁柱刚接节点（对标 PKPM 图 1：柱顶斜封板顺屋面共线 + 双端板外伸对称双小三角肋 + 柱侧端板下伸直连倾斜柱内翼缘 + 梯形裁剪斜肋 + 统一说明免焊缝符号）
  function drawEaveJointDetail(sc, group, box, s, detailScale, cfg) {
    var calc = group.calc;
    var p = calc.params;
    var ly = calc.layout;
    var rep = group.rep;
    var colSec = rep.colSec || { h: 550, b: 220, tw: 8, tf: 12 };
    var beamSec = rep.beamSec || { h: 550, b: 220, tw: 8, tf: 12 };
    var slope = Math.abs(num(rep.slope, 0.1));
    var cosA = 1 / Math.hypot(1, slope);
    var isHoriz = !!calc.isHorizontal;
    var rawCap = p.eaveCapMode || (cfg && cfg.eaveCapMode) || "standard_top_ext";
    var capMode = (rawCap === "flush_top" || rawCap === "flush_roof") ? "flush_top" : "standard_top_ext";
    var lz = calc.lowerZone || {
      dEpBot: ly.extBot, useErectionLug: false, lugGap: 2, lugH: 35, lugW: 100, lugT: 12, lugHf: 6,
      hazClearMm: 60, tFc0: colSec.tf, tFc1: Math.max(colSec.tf, p.tep), L_taper: 20, L_col_ext: 60
    };

    var epT = Math.max(1.4, p.tep * s);
    var epH = ly.Lep * s;
    var cW = colSec.h * s;
    var cTf = Math.max(0.9, colSec.tf * s);
    var epColT = Math.max(cTf, (p.colFlangeMatch === "match_ep" ? Math.max(colSec.tf, p.tep) * s : cTf));
    var bH = beamSec.h * s;
    var bTf = Math.max(0.9, beamSec.tf * s);
    var bLen = Math.min(box.w * 0.22, Math.max(26, 420 * s));

    // 自适应单元标准模数比例（GB/T 50001：严格落入 1:5 / 1:10 / 1:15 / 1:20 / 1:25 / 1:30 / 1:40 / 1:50）
    var rawGapMid = Math.max(14, Math.min(24, box.w * 0.06));
    var rawLeftMargin = 24;
    var rawNeedW = isHoriz
      ? (rawLeftMargin + ly.Lep * s + bLen + rawGapMid + ly.Lep * s + 22)
      : (rawLeftMargin + cW + epT + bLen + rawGapMid + Math.max(p.Bep * s + 26, cW + epT + 20) + 6);
    var rawNeedH = isHoriz
      ? (Math.max(22, 260 * s) + 2 * epT + bH + bLen * slope + 38)
      : Math.max((ly.Lep + lz.L_col_ext + 150) * s + 40, epH + Math.max(colSec.b, p.Bep) * s * 0.85 + 56);
    var fitK = Math.min(1.0, (box.w - 6) / Math.max(1, rawNeedW), (box.h - 8) / Math.max(1, rawNeedH));
    var modDetailScale = snapDetailModularScale(fitK < 0.995 ? (detailScale / fitK) : detailScale);
    if (modDetailScale !== detailScale || Math.abs(s - 1 / modDetailScale) > 1e-6) {
      detailScale = modDetailScale;
      s = 1 / detailScale;
      epT = Math.max(1.2, p.tep * s);
      epH = ly.Lep * s;
      cW = colSec.h * s;
      cTf = Math.max(0.8, colSec.tf * s);
      epColT = Math.max(cTf, (p.colFlangeMatch === "match_ep" ? Math.max(colSec.tf, p.tep) * s : cTf));
      bH = beamSec.h * s;
      bTf = Math.max(0.8, beamSec.tf * s);
      bLen = Math.min(box.w * 0.22, Math.max(22, 420 * s));
    }
    sc.audit.detailScales.push({ code: group.code, scale: detailScale });

    // 计算左右视图总包络，左侧预留 22mm 标签安全区（绝不越出左框裁切！）
    var fwAA = p.Bep * s;
    var elevSpanW = cW + epT + bLen;
    var rightColW = Math.max(fwAA + 24, cW + epT + 18);
    var gapMid = Math.max(14, Math.min(24, box.w * 0.06));
    var leftMarginMin = 24;
    var colX = box.x + Math.max(leftMarginMin, (box.w - (elevSpanW + gapMid + rightColW)) * 0.5 + 8);
    if (colX + elevSpanW + gapMid + rightColW > box.x + box.w - 4) {
      colX = Math.max(box.x + 18, box.x + box.w - 4 - rightColW - gapMid - elevSpanW);
    }
    var colAlignE = (cfg && cfg.colAlignMode) || "outer_flush";
    var colOffE = (colAlignE === "outer_offset") ? Math.max(0, num(cfg && cfg.colOuterOffsetMm, 0)) * s : 0;
    var colAxisXE = (colAlignE === "bot_center") ? (colX + cW * 0.5) : (colX + colOffE);
    var colInX = colX + cW;      // 柱侧端板 ⑥ 与梁侧端板 ⑦ 贴合面
    var colEpL = colInX - epColT; // 柱侧端板 ⑥ 左内皮
    var bx0 = colInX + epT;       // 梁侧端板 ⑦ 右表面（斜梁端面）
    var bx1 = bx0 + bLen;

    var lColExtP = lz.L_col_ext * s;
    var botTailP = Math.max(12, 160 * s);
    var totalElevH = epH + lColExtP + botTailP + 16;
    var epY0 = box.y + Math.max(22, (box.h - totalElevH) * 0.5 + lColExtP + botTailP + 4);
    var epYTop = epY0 + epH;
    var yBmBotO = epY0 + ly.yFlangeBotOuter * s;
    var yBmTopO = epY0 + ly.yFlangeTopOuter * s;

    if (!isHoriz) {
      // ── PKPM 标准竖接边柱节点（主立面） ──
      // 精确屋面顶坡线：从柱外皮 colX 经过斜封板 ⑧ 无缝延伸至斜梁上翼缘顶皮（0mm 错台！）
      function yRoofTop(x) { return yBmTopO + (x - bx0) * slope; }

      var s2TMm = Math.max(num(p.s2T, 12), colSec.tf, beamSec.tf, 12);
      var capT = Math.max(1.0, s2TMm * s);
      var capTv = capT / cosA;
      function yCapBot(x) { return yRoofTop(x) - capTv; }

      var isFlushTop = (capMode === "flush_top" && p.nTopExt === 0);
      // 齐平模式时双端板顶沿屋面坡线齐平截断，标准外伸模式时双端板等高伸至 epYTop
      var yEpTopL = isFlushTop ? yRoofTop(colEpL) : epYTop;
      var yEpTopM = isFlushTop ? yRoofTop(colInX) : epYTop;
      var yEpTopR = isFlushTop ? yRoofTop(bx0) : epYTop;
      sc.audit.eaveChecks.push({ code: group.code, epTopY: yEpTopM, colInnerTopY: yEpTopM });

      // 1. 柱身与柱侧厚端板 ⑥（下端紧凑伸出 L_col_ext 后直连倾斜柱内翼缘，杜绝 180mm 悬空无肋折角！）
      var yColEpBot = epY0 - lColExtP;
      var cBotY = Math.max(box.y + 13, yColEpBot - botTailP);
      // 读取真实柱变截面斜度（等截面柱则铅垂，楔形变截面柱按真实斜率向柱底收窄）
      var colTapRatio = 0;
      if (colSec.isTapered && rep.colMember && rep.colMember.L > 0.5) {
        colTapRatio = Math.min(0.14, Math.abs(colSec.hEnd - colSec.hStart) / (rep.colMember.L * 1000));
      } else if (colSec.isTapered) {
        colTapRatio = 0.055;
      }
      var taperDx = Math.min(cW * 0.18, Math.max(0, (yColEpBot - cBotY) * colTapRatio));
      var lTaperP = Math.min(lColExtP * 0.6, lz.L_taper * s);

      // 柱外翼缘（左侧严格铅垂，顶紧斜封板 ⑧ 底面）
      addLine(sc, "STEEL_MAIN", colX, cBotY, colX, yCapBot(colX), { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", colX + cTf, cBotY, colX + cTf, yCapBot(colX + cTf), { lw: LW.MED });

      // 柱侧端板 ⑥（[colEpL, colInX]，下伸至 yColEpBot，底内角做 1:2.5 削斜对接原柱内翼缘）
      var colEpPts = (epColT > cTf + 0.12 && lTaperP > 0.4) ? [
        [colEpL, yEpTopL],
        [colInX, yEpTopM],
        [colInX, yColEpBot],
        [colInX - cTf, yColEpBot],
        [colEpL, yColEpBot + lTaperP]
      ] : [
        [colEpL, yEpTopL],
        [colInX, yEpTopM],
        [colInX, yColEpBot],
        [colEpL, yColEpBot]
      ];
      addPoly(sc, "STEEL_MAIN", colEpPts, true, { lw: LW.THICK });
      var yEpCMid = p.useS3Actual ? (yColEpBot + lColExtP * 0.45) : (epY0 + epH * 0.48);
      addPartAnchor(sc, "EP-C", 0.5 * (colEpL + colInX), yEpCMid, colX + (colEpL - colX) * 0.46, p.useS3Actual ? (yColEpBot - 4.5) : (yBmBotO + (yBmTopO - yBmBotO) * 0.32), "柱侧");

      // 下部原柱内翼缘（自 yColEpBot 顺真实变截面斜率向柱底收窄，直接对接柱侧端板 ⑥ 底端！）
      addLine(sc, "STEEL_MAIN", colInX, yColEpBot, colInX - taperDx, cBotY, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", colInX - cTf, yColEpBot, colInX - taperDx - cTf, cBotY, { lw: LW.MED });
      addBreakLine(sc, colX, cBotY, colInX - taperDx, cBotY);

      // 边柱定位轴线（随边柱轴线定位模式：外柱皮 / 柱脚中心 / 距离外柱皮xx）
      addLine(sc, "AXIS", colAxisXE, cBotY - 3, colAxisXE, yRoofTop(colAxisXE) + 5, { lw: LW.AXIS });

      // 2. S2 柱顶顺坡斜封板（PKPM 零件 ⑧：严格沿屋面坡度从柱外皮拉至柱侧端板 ⑥ 左皮，与斜梁上翼缘 0mm 共线！）
      if (p.useS2CapOrBoot !== false) {
        addPoly(sc, "STIFFENER", [
          [colX, yCapBot(colX)],
          [colEpL, yCapBot(colEpL)],
          [colEpL, yRoofTop(colEpL)],
          [colX, yRoofTop(colX)]
        ], true, { lw: LW.THICK });
        var s2AnchorX = colX + cW * 0.28;
        addLeaderCallout(sc, s2AnchorX, yRoofTop(s2AnchorX), colX - 3, Math.max(yRoofTop(colX) + 7.5, yEpTopM + 2), -1, "S2斜封板 -" + s2TMm, { h: 1.65 });
        addPartAnchor(sc, "S2", s2AnchorX, yRoofTop(s2AnchorX) - capTv * 0.5, colX - 8.5, Math.max(yRoofTop(colX) + 7.5, yEpTopM + 2) + 1.2, "封板");
      }

      // 3. S1 柱腹板下水平加劲肋（PKPM 零件 ⑪：对准斜梁下翼缘，全厚水平顶紧柱外翼缘内皮与柱侧端板 ⑥）
      var s1TMm = Math.max(num(p.s1T, beamSec.tf), 8);
      var s1TP = Math.max(0.9, s1TMm * s);
      var yS1Bot = yBmBotO;
      var yS1Top = yS1Bot + s1TP;
      if (p.useS1ColHoriz !== false) {
        addRect(sc, "STIFFENER", colX + cTf, yS1Bot, colEpL - (colX + cTf), s1TP, { lw: LW.MED });
        addLeaderCallout(sc, colX + cTf + (colEpL - colX - cTf) * 0.25, yS1Bot + s1TP * 0.5, colX - 3, yS1Bot - 3.5, -1, "S1下横肋 -" + s1TMm, { h: 1.65 });
        addPartAnchor(sc, "S1", colX + cTf + (colEpL - colX - cTf) * 0.40, yS1Bot + s1TP * 0.5, colX - 8.5, yS1Bot - 3.0, "水平加劲");
      }

      // 4. 节点域抗剪构造：S3 对角斜加劲肋（PKPM 零件 ⑫：严格按顺坡斜顶梯形节点域裁剪，上顶斜封板 ⑧、下顶下横肋 ⑪！）
      var px0 = colX + cTf, px1 = colEpL;
      var py0 = yS1Top;
      var pyTopL = yCapBot(px0);
      var pyTopR = yCapBot(px1);
      if (p.useS3Actual && pyTopL > py0 + 2 && px1 > px0 + 2) {
        var d1x = px0, d1y = pyTopL;
        var d2x = px1, d2y = py0;
        var dx3 = d2x - d1x, dy3 = d2y - d1y, L3 = Math.hypot(dx3, dy3) || 1;
        var ux3 = dx3 / L3, uy3 = dy3 / L3;
        var nx3 = -uy3, ny3 = ux3;
        var ht3 = Math.max(0.65, (p.s3T || 10) * s * 0.5);
        // 构造足够长斜带，用 4 个精确半平面裁剪到梯形节点域 [px0, px1] × [py0, yCapBot(x)]
        var ext3 = ht3 * 4;
        var rawS3 = [
          [d1x - ux3 * ext3 + nx3 * ht3, d1y - uy3 * ext3 + ny3 * ht3],
          [d2x + ux3 * ext3 + nx3 * ht3, d2y + uy3 * ext3 + ny3 * ht3],
          [d2x + ux3 * ext3 - nx3 * ht3, d2y + uy3 * ext3 - ny3 * ht3],
          [d1x - ux3 * ext3 - nx3 * ht3, d1y - uy3 * ext3 - ny3 * ht3]
        ];
        var clippedS3 = clipPolyToHalfPlane(rawS3, 1, 0, -px0);
        clippedS3 = clipPolyToHalfPlane(clippedS3, -1, 0, px1);
        clippedS3 = clipPolyToHalfPlane(clippedS3, 0, 1, -py0);
        // 上斜边约束：y <= yCapBot(x) = yCapBot(0) + slope * x  =>  slope * x - y + yCapBot(0) >= 0
        clippedS3 = clipPolyToHalfPlane(clippedS3, slope, -1, yCapBot(0));
        if (clippedS3.length >= 3) {
          addPoly(sc, "STIFFENER", clippedS3, true, { lw: LW.MED });
          var s3MidX = 0.5 * (d1x + d2x), s3MidY = 0.5 * (d1y + d2y);
          addLeaderCallout(sc, s3MidX, s3MidY, colX - 3, s3MidY + 6.5, -1, "S3斜肋 -" + (p.s3T || 10), { h: 1.65 });
          addPartAnchor(sc, "S3", s3MidX, s3MidY, colX - 8.5, s3MidY + 7.2, "斜");
        }
      } else if (calc.panelCheck && calc.panelCheck.mode === "thick_web" && calc.panelCheck.twPanel > calc.panelCheck.twOrig) {
        var midYPanel = 0.5 * (py0 + pyTopL);
        addHatch45(sc, px0 + 0.5, py0 + 0.5, px1 - 0.5, Math.min(pyTopL, pyTopR) - 0.5, 3.2, "STIFFENER");
        addLeaderCallout(sc, 0.5 * (px0 + px1), midYPanel, colX - 3, midYPanel, -1, "腹板加厚t=" + calc.panelCheck.twPanel, { h: 1.65 });
        addPartAnchor(sc, "PW", 0.5 * (px0 + px1), midYPanel, colX - 8.5, midYPanel + 1.0, "加厚");
      }

      // 5. 梁侧竖向端板 ⑦（紧贴 colInX 右侧）
      addPoly(sc, "STEEL_MAIN", [
        [colInX, epY0], [bx0, epY0], [bx0, yEpTopR], [colInX, yEpTopM]
      ], true, { lw: LW.THICK });
      addPartAnchor(sc, "EP", 0.5 * (colInX + bx0), epY0 + epH * 0.52, bx0 + Math.min(bLen * 0.36, 13.5), epY0 + epH * 0.56, "端板");

      // 6. 可选柱侧施工安装定位托块 S_lug（仅开启时绘制，紧贴端板 ⑦ 底缘下方且平齐 ⑦ 外皮）
      if (lz.useErectionLug) {
        var lugYTop = epY0 - lz.lugGap * s;
        var lugHP = Math.max(1.8, lz.lugH * s);
        addRect(sc, "STIFFENER", colInX, lugYTop - lugHP, epT, lugHP, { lw: LW.MED });
        addLeaderCallout(sc, colInX + epT * 0.8, lugYTop - lugHP * 0.5, bx0 + 10, yColEpBot - 2.0, 1, "S_lug -" + lz.lugT + "×" + lz.lugW + "×" + lz.lugH, { h: 1.6 });
        addPartAnchor(sc, "S_lug", colInX + epT * 0.5, lugYTop - lugHP * 0.5, bx0 + 10.5, yColEpBot - 3.2, "托块");
      }

      // 7. 右侧变截面斜梁（上翼缘严格共线 yRoofTop，下翼缘按真实梁变截面率放坡）
      var bmTapRatio = 0;
      if (beamSec.isTapered && rep.beamMember && rep.beamMember.L > 0.5) {
        bmTapRatio = Math.min(0.14, Math.abs(beamSec.hEnd - beamSec.hStart) / (rep.beamMember.L * 1000));
      } else if (beamSec.isTapered) {
        bmTapRatio = 0.045;
      }
      var dySl = bLen * slope;
      var bTaper = Math.min(bH * 0.18, bLen * bmTapRatio);
      var yEndTop = yRoofTop(bx1);
      var yEndBot = yBmBotO + dySl + bTaper;
      var botSlope = (yEndBot - yBmBotO) / Math.max(1e-6, bLen);
      function yBmBotAt(x) { return yBmBotO + (x - bx0) * botSlope; }
      var bTfV = bTf / cosA;
      var bTfBotV = bTf * Math.hypot(1, botSlope);

      addLine(sc, "STEEL_MAIN", bx0, yBmTopO, bx1, yEndTop, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", bx0, yBmTopO - bTfV, bx1, yEndTop - bTfV, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", bx0, yBmBotO, bx1, yEndBot, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", bx0, yBmBotO + bTfBotV, bx1, yEndBot + bTfBotV, { lw: LW.MED });
      addBreakLine(sc, bx1, yEndBot, bx1, yEndTop);

      // 8. S4 外伸对称小三角形加劲肋（PKPM 零件 ⑬ + 柱顶斜板上方对称左小三角肋 + 下外伸梁侧小三角肋！）
      if (p.useS4Actual) {
        var s4LMm = Math.max(Math.ceil((ly.extTop || 100) * 1.25 / 10) * 10, num(p.s4L, 140));
        var rL = Math.min(bLen * 0.45, Math.max(9, s4LMm * s));
        var rLCol = Math.min((colEpL - colX) * 0.42, rL);
        var flat = Math.max(1.1, 15 * s);
        var cope4 = Math.max(0.7, 15 * s);
        if (p.nTopExt > 0 && epYTop > yBmTopO + 1) {
          // 梁侧（右）上外伸小三角形加劲板 ⑬
          addPoly(sc, "STIFFENER", [
            [bx0 + cope4, yRoofTop(bx0 + cope4)],
            [bx0, yBmTopO + cope4],
            [bx0, epYTop],
            [bx0 + flat, epYTop],
            [bx0 + rL, yRoofTop(bx0 + rL)]
          ], true, { lw: LW.MED });
          // 柱侧（左）柱顶斜封板 ⑧ 上方对称小三角形加劲板（与 PKPM 图 1 一致！）
          addPoly(sc, "STIFFENER", [
            [colEpL - cope4, yRoofTop(colEpL - cope4)],
            [colEpL, yRoofTop(colEpL) + cope4],
            [colEpL, epYTop],
            [colEpL - flat, epYTop],
            [colEpL - rLCol, yRoofTop(colEpL - rLCol)]
          ], true, { lw: LW.MED });
          addLeaderCallout(sc, bx0 + rL * 0.42, yBmTopO + (epYTop - yBmTopO) * 0.42, bx0 + rL * 0.55 + 4, epYTop + 6.0, 1, "S4 -" + (p.s4T || 10) + " (" + s4LMm + "×" + ly.extTop + ")", { h: 1.65 });
          addPartAnchor(sc, "S4", bx0 + rL * 0.42, yBmTopO + (epYTop - yBmTopO) * 0.42, bx0 + rL * 0.55 + 3.5, epYTop + 5.0, "三角");
        }
        if (p.nBotExt > 0 && yBmBotO > epY0 + 1) {
          // 梁侧（右）下外伸小三角形加劲板（顺下翼缘真实斜度！）
          var rLBot = Math.min(bLen * 0.42, Math.max(9, (ly.extBot || 100) * 1.25 * s));
          addPoly(sc, "STIFFENER", [
            [bx0 + cope4, yBmBotAt(bx0 + cope4)],
            [bx0, yBmBotO - cope4],
            [bx0, epY0],
            [bx0 + flat, epY0],
            [bx0 + rLBot, yBmBotAt(bx0 + rLBot)]
          ], true, { lw: LW.MED });
          if (!(p.nTopExt > 0 && epYTop > yBmTopO + 1)) {
            addPartAnchor(sc, "S4", bx0 + rLBot * 0.42, epY0 + (yBmBotO - epY0) * 0.42, bx0 + rLBot * 0.65 + 4, epY0 - 4.0, "三角");
          }
        }
      }

      // 9. S5 端板内排栓间双侧横向短加劲肋（PKPM 零件 ⑭）
      if (p.useS5Actual) {
        var topInRows = ly.rows.filter(function (rw) { return rw.group === "topIn"; });
        if (topInRows.length >= 2) {
          topInRows.sort(function (a, b) { return b.y - a.y; });
          var yS5 = epY0 + 0.5 * (topInRows[0].y + topInRows[1].y) * s;
          var s5TP = Math.max(0.8, num(p.s5T, 10) * s);
          var s5LR = Math.min(bLen * 0.34, Math.max(8, num(p.s5L, 110) * s));
          var s5LL = Math.min((colEpL - (colX + cTf)) * 0.35, s5LR);
          addRect(sc, "STIFFENER", bx0, yS5 - s5TP * 0.5, s5LR, s5TP, { lw: LW.MED });
          addRect(sc, "STIFFENER", colEpL - s5LL, yS5 - s5TP * 0.5, s5LL, s5TP, { lw: LW.MED });
          addLeaderCallout(sc, bx0 + s5LR * 0.75, yS5, bx0 + s5LR + 5, yS5 - 3.5, 1, "S5横肋 -" + (p.s5T || 10), { h: 1.6 });
          addPartAnchor(sc, "S5", bx0 + s5LR * 0.72, yS5, bx0 + s5LR + 7.5, yS5 - 3.5, "横");
        }
      }

      // 10. 高强螺栓立面（穿过双端板 ⑥ 与 ⑦）
      ly.rows.forEach(function (rw) {
        var by = epY0 + rw.y * s;
        addBoltElevation(sc, colEpL, by, bx0, by, calc.boltSpec.d * s);
      });

      // 11. 主立面精准尺寸、屋面坡度、构件规格与剖切符号（无焊缝箭头，零压盖、零虚标！）
      // (a) 柱顶截面实际宽度 colSec.h（严格量取 colX 至 colInX，绝不量窄标宽！）
      var colDimOff = -(yColEpBot - cBotY + 4.8);
      addLinearDim(sc, colX, yColEpBot, colInX, yColEpBot, colDimOff, String(colSec.h), { h: 1.8 });

      // (b) 柱侧端板下伸对接段长度 L_col_ext（标于 ⑥ 左侧柱腹板空白区，与右侧 A-A 及 S_lug 彻底错开零拥挤）
      if (lColExtP >= 2.5) {
        addLinearDim(sc, colEpL, yColEpBot, colEpL, epY0, 4.5, String(lz.L_col_ext), { h: 1.65 });
      }

      // (c) 屋面坡度三角 i=1:X（放于斜梁右半段上方空白区，远离 S4）
      var slX = bx0 + bLen * 0.58;
      var slY = yRoofTop(slX) + 3.2;
      var slRatio = slope > 1e-4 ? Math.round(1 / slope) : 10;
      addPoly(sc, "DIM", [[slX, slY], [slX + 9, slY], [slX + 9, slY + 9 * slope]], true, { lw: LW.THIN });
      addText(sc, "DIM", slX + 4.5, slY + 9 * slope + 1.2, "i=1:" + slRatio, 1.7, { align: "center" });

      // (d) 完整构件截面型号标注（含 tw 与 tf）
      var colSecTxt = (global.FramePortalJoint && global.FramePortalJoint.formatSecLabel) ? global.FramePortalJoint.formatSecLabel(colSec) : ("H" + colSec.h + "×" + colSec.b + "×" + colSec.tw + "×" + colSec.tf);
      var bmSecTxt = (global.FramePortalJoint && global.FramePortalJoint.formatSecLabel) ? global.FramePortalJoint.formatSecLabel(beamSec) : ("H" + beamSec.h + "×" + beamSec.b + "×" + beamSec.tw + "×" + beamSec.tf);
      addText(sc, "TEXT", colX + (colInX - taperDx - colX) * 0.5, cBotY + 2.8, "柱 " + colSecTxt, 1.6, { align: "center" });
      addText(sc, "TEXT", bx0 + bLen * 0.55, 0.5 * (yBmBotO + yBmTopO) + dySl * 0.45, "梁 " + bmSecTxt, 1.6, { align: "center" });

      // (e) A-A 端板钻孔剖切符号（梁侧向左看，起止点避开 S4、托块与 L_col_ext 尺寸）
      var xSecAA = bx0 + Math.max(4.5, epT * 1.8);
      addSectionCutMarker(sc, xSecAA, epY0 - 2.0, xSecAA, yEpTopR + 3.0, -1, 0, "A");

      // 12. 右侧视图排版：右上 A-A 端板钻孔剖视 + 右下 B-B 柱节点域水平剖面（严格防重叠、防底题冲突与防越界！）
      var rightStartX = bx1 + gapMid;
      var aaX = rightStartX + 9;
      var bbY = box.y + 22; // 为 B-B 下方 600 尺寸与切角标注以及底部图题留足净空
      var bbBaseH = Math.max(colSec.b, p.Bep) * s + 14;
      var aaFootH = 16; // A-A 下方两道横尺寸链 + 规格字占用高度
      var aaHeadH = 6;
      var aaYMax = box.y + box.h - epH - aaHeadH - 2;
      var aaYMin = bbY + bbBaseH + aaFootH + 3;
      var aaY;
      var bbScale = s;
      if (aaYMax >= aaYMin) {
        aaY = Math.min(aaYMax, Math.max(aaYMin, 0.5 * (aaYMin + aaYMax)));
      } else {
        // 紧凑画布下适当微缩 B-B 视图保证两图及底题绝对零重叠且完整可见
        bbScale = s * 0.78;
        var bbCompactH = Math.max(colSec.b, p.Bep) * bbScale + 12;
        aaY = Math.max(bbY + bbCompactH + aaFootH + 2, aaYMax);
      }
      drawEndplateFrontView(sc, calc, aaX, aaY, s, "A-A 端板钻孔剖视", { beamSec: beamSec });

      // B-B 水平剖切符号 + 右下 B-B 柱节点域水平剖面（100% 成对出现且完整在 box 内）
      var yBB = 0.5 * (yS1Top + yCapBot(colX + cW * 0.5));
      addSectionCutMarker(sc, colX - 4.0, yBB, bx0 + 3.0, yBB, 0, -1, "B");
      drawPanelZoneSectionBB(sc, calc, colSec, rightStartX + 2, bbY, bbScale);
    } else {
      // ── 边柱平接（对标 PKPM 图 1：柱顶双水平端板 + 梁底端板直接充当柱区下翼缘 + 梁下翼缘止于端板右端零碰撞 + 双侧小三角肋 S4 + 中部竖向短肋 S5） ──
      var hEpW = ly.Lep * s;
      var extLeftP = ly.extTop * s;  // 左外伸（受拉外侧）
      var extRightP = ly.extBot * s; // 右外伸（跨内侧）
      var bLenH = Math.min(box.w * 0.19, Math.max(26, 360 * s));
      var elevW_H = extLeftP + cW + extRightP + bLenH;
      var aaW_H = hEpW + 14;
      var gapH = Math.max(16, Math.min(24, box.w * 0.06));
      var hEpX0 = box.x + Math.max(12, (box.w - (elevW_H + gapH + aaW_H)) * 0.5);
      var hEpX1 = hEpX0 + hEpW;
      var cX0 = hEpX0 + extLeftP; // 柱外翼缘外皮
      var cX1 = cX0 + cW;         // 柱内翼缘外皮
      function xFromLyE(yMm) { return hEpX0 + (ly.Lep - yMm) * s; }

      var colStubH = Math.max(22, 260 * s);
      var totalH_H = colStubH + 2 * epT + bH + bLenH * slope + 14;
      var cBotH = box.y + Math.max(16, (box.h - totalH_H) * 0.5 + 4);
      var hPlateY = cBotH + colStubH + epT; // 上下两块水平端板贴合面
      var yEpBot = hPlateY - epT;
      var yEpTop = hPlateY + epT;

      // 1. 下部钢柱（外皮铅垂，内皮按真实变截面斜度向柱底收窄）
      var colTapH = 0;
      if (colSec.isTapered && rep.colMember && rep.colMember.L > 0.5) {
        colTapH = Math.min(0.12, Math.abs(colSec.hEnd - colSec.hStart) / (rep.colMember.L * 1000));
      } else if (colSec.isTapered) {
        colTapH = 0.05;
      }
      var tapDxH = Math.min(cW * 0.14, colStubH * colTapH);
      addLine(sc, "STEEL_MAIN", cX0, cBotH, cX0, yEpBot, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", cX0 + cTf, cBotH, cX0 + cTf, yEpBot, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", cX1, yEpBot, cX1 - tapDxH, cBotH, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", cX1 - cTf, yEpBot, cX1 - tapDxH - cTf, cBotH, { lw: LW.MED });
      addBreakLine(sc, cX0, cBotH, cX1 - tapDxH, cBotH);
      // 柱中心/外皮轴线
      addLine(sc, "AXIS", cX0, cBotH - 3, cX0, yEpTop + bH + 8, { lw: LW.AXIS });

      // 2. 柱顶水平端板 + 梁底水平端板（双端板等长等厚贴合）
      addRect(sc, "STEEL_MAIN", hEpX0, yEpBot, hEpW, epT, { lw: LW.THICK });
      addRect(sc, "STEEL_MAIN", hEpX0, hPlateY, hEpW, epT, { lw: LW.THICK });
      addPartAnchor(sc, "EP", hEpX0 + hEpW * 0.14, hPlateY, hEpX0 - 7.5, hPlateY - 2.0, "端板");

      // 3. 上部变截面斜梁（对标 PKPM 图 1：柱区梁底直接为上水平端板，斜梁下翼缘自端板右端 hEpX1 起向跨内放坡，绝不穿过螺栓区！）
      var bmX1 = hEpX1 + bLenH;
      var bmTapH = 0;
      if (beamSec.isTapered && rep.beamMember && rep.beamMember.L > 0.5) {
        bmTapH = Math.min(0.12, Math.abs(beamSec.hEnd - beamSec.hStart) / (rep.beamMember.L * 1000));
      } else if (beamSec.isTapered) {
        bmTapH = 0.04;
      }
      var yTopAtEpR = yEpTop + bH / cosA;
      function yTopH(x) { return yTopAtEpR + (x - hEpX1) * slope; }
      var bTfVH = bTf / cosA;
      var yEndTopH = yTopH(bmX1);
      var yEndBotH = yEpTop + bLenH * (slope + bmTapH);
      var botSlopeH = (yEndBotH - yEpTop) / Math.max(1e-6, bLenH);
      var bTfBotVH = bTf * Math.hypot(1, botSlopeH);

      // 斜梁上翼缘（自柱外皮 cX0 通长至跨内截断处 bmX1）
      addLine(sc, "STEEL_MAIN", cX0, yTopH(cX0), bmX1, yEndTopH, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", cX0, yTopH(cX0) - bTfVH, bmX1, yEndTopH - bTfVH, { lw: LW.MED });
      // 斜梁下翼缘（严格对标 PKPM 红框：下翼缘上表面/内皮与上水平端板顶面 yEpTop 平齐对接，下表面/外皮在 yEpTop - bTfBotVH 处对接端板右端面！）
      addLine(sc, "STEEL_MAIN", hEpX1, yEpTop, bmX1, yEndBotH, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", hEpX1, yEpTop - bTfBotVH, bmX1, yEndBotH - bTfBotVH, { lw: LW.THICK });
      addBreakLine(sc, bmX1, yEndBotH - bTfBotVH, bmX1, yEndTopH);

      // 4. 梁端竖向封头靴板（对齐柱外翼缘 cX0）+ 柱内翼缘对位承压竖肋（对齐 cX1），均精准顶紧斜梁上翼缘底面！
      var bootT = Math.max(cTf, Math.max(1.0, (p.s2T || 12) * s));
      var yBootTopL = yTopH(cX0) - bTfVH;
      var yBootTopR = yTopH(cX0 + bootT) - bTfVH;
      addPoly(sc, "STIFFENER", [
        [cX0, yEpTop], [cX0 + bootT, yEpTop], [cX0 + bootT, yBootTopR], [cX0, yBootTopL]
      ], true, { lw: LW.MED });
      var yRibTopL = yTopH(cX1 - cTf) - bTfVH;
      var yRibTopR = yTopH(cX1) - bTfVH;
      addPoly(sc, "STIFFENER", [
        [cX1 - cTf, yEpTop], [cX1, yEpTop], [cX1, yRibTopR], [cX1 - cTf, yRibTopL]
      ], true, { lw: LW.MED });
      addLeaderCallout(sc, cX0 + bootT * 0.5, yEpTop + (yBootTopL - yEpTop) * 0.65, cX0 + 5, yTopH(cX0) + 6.5, 1, "S2竖靴板+承压竖肋 -" + (p.s2T || 12), { h: 1.65 });
      addPartAnchor(sc, "S2", cX0 + bootT * 0.5, yEpTop + (yBootTopL - yEpTop) * 0.65, cX0 - 7.5, yTopH(cX0) + 5.5, "靴板");

      // 5. 外伸小三角形加劲肋 S4（完全对标 PKPM 图 1：左外侧上下双三角肋 + 右外侧柱内翼缘下方三角肋！）
      if (p.useS4Actual) {
        var flatH = Math.max(1.0, 15 * s);
        var copeH = Math.max(0.7, 15 * s);
        var s4HAnchored = false;
        if (p.nTopExt > 0 && extLeftP > 1) {
          var rHL = Math.min(colStubH * 0.72, Math.max(9, extLeftP * 1.25));
          // 左上（焊于竖靴板外侧 + 上端板顶面）
          addPoly(sc, "STIFFENER", [
            [cX0 - copeH, yEpTop], [cX0, yEpTop + copeH], [cX0, yEpTop + rHL],
            [hEpX0, yEpTop + flatH], [hEpX0, yEpTop]
          ], true, { lw: LW.MED });
          // 左下（焊于柱外翼缘外侧 + 下端板底面）
          addPoly(sc, "STIFFENER", [
            [cX0 - copeH, yEpBot], [cX0, yEpBot - copeH], [cX0, yEpBot - rHL],
            [hEpX0, yEpBot - flatH], [hEpX0, yEpBot]
          ], true, { lw: LW.MED });
          addPartAnchor(sc, "S4", hEpX0 + extLeftP * 0.5, yEpTop + rHL * 0.42, hEpX0 - 7.5, yEpTop + rHL * 0.75 + 2, "三角");
          s4HAnchored = true;
        }
        if (p.nBotExt > 0 && extRightP > 1) {
          var rHR = Math.min(colStubH * 0.72, Math.max(9, extRightP * 1.25));
          // 右下（焊于柱内翼缘外侧 + 下端板底面）
          addPoly(sc, "STIFFENER", [
            [cX1 + copeH, yEpBot], [cX1, yEpBot - copeH], [cX1, yEpBot - rHR],
            [hEpX1, yEpBot - flatH], [hEpX1, yEpBot]
          ], true, { lw: LW.MED });
          if (!s4HAnchored) {
            addPartAnchor(sc, "S4", cX1 + extRightP * 0.5, yEpBot - rHR * 0.42, hEpX1 + 7.5, yEpBot - rHR * 0.75, "三角");
          }
        }
      }

      // 6. 中部上下双侧竖向短加劲肋 S5（对标 PKPM 图 1：位于左右内排栓群之间，向上下伸入梁柱腹板）
      var xS5MmE = null;
      if (p.useS5Actual) {
        var topInE = ly.rows.filter(function (rw) { return rw.group === "topIn"; });
        var botInE = ly.rows.filter(function (rw) { return rw.group === "botIn"; });
        if (topInE.length && botInE.length) {
          var minTopY = Math.min.apply(null, topInE.map(function (r) { return r.y; }));
          var maxBotY = Math.max.apply(null, botInE.map(function (r) { return r.y; }));
          if (minTopY - maxBotY >= 90) {
            xS5MmE = 0.5 * (minTopY + maxBotY);
            var xS5E = xFromLyE(xS5MmE);
            var s5TPE = Math.max(0.8, num(p.s5T, 10) * s);
            var s5HE = Math.min(colStubH * 0.55, Math.max(9, num(p.s5L, 110) * s));
            addRect(sc, "STIFFENER", xS5E - s5TPE * 0.5, yEpTop, s5TPE, s5HE, { lw: LW.MED });
            addRect(sc, "STIFFENER", xS5E - s5TPE * 0.5, yEpBot - s5HE, s5TPE, s5HE, { lw: LW.MED });
            addPartAnchor(sc, "S5", xS5E, yEpTop + s5HE * 0.65, xS5E, yEpTop + s5HE + 6.5, "短");
          }
        }
      }

      // 7. 竖直高强螺栓（按受拉在左、受压在右精准映射）
      ly.rows.forEach(function (rw) {
        var bx = xFromLyE(rw.y);
        addBoltElevation(sc, bx, yEpBot, bx, yEpTop, calc.boltSpec.d * s);
      });

      // 8. 主立面尺寸、坡度、构件规格与水平 A-A 剖切符号
      addLinearDim(sc, cX0, yEpBot, cX1, yEpBot, -(colStubH + 4.8), String(colSec.h), { h: 1.8 });
      var slXE = hEpX1 + bLenH * 0.42;
      var slYE = yTopH(slXE) + 3.0;
      var slRatioE = slope > 1e-4 ? Math.round(1 / slope) : 10;
      addPoly(sc, "DIM", [[slXE, slYE], [slXE + 9, slYE], [slXE + 9, slYE + 9 * slope]], true, { lw: LW.THIN });
      addText(sc, "DIM", slXE + 4.5, slYE + 9 * slope + 1.2, "i=1:" + slRatioE, 1.7, { align: "center" });

      var colSecTxtH = (global.FramePortalJoint && global.FramePortalJoint.formatSecLabel) ? global.FramePortalJoint.formatSecLabel(colSec) : ("H" + colSec.h + "×" + colSec.b + "×" + colSec.tw + "×" + colSec.tf);
      var bmSecTxtH = (global.FramePortalJoint && global.FramePortalJoint.formatSecLabel) ? global.FramePortalJoint.formatSecLabel(beamSec) : ("H" + beamSec.h + "×" + beamSec.b + "×" + beamSec.tw + "×" + beamSec.tf);
      addText(sc, "TEXT", cX0 + (cX1 - tapDxH - cX0) * 0.5, cBotH + 2.8, "柱 " + colSecTxtH, 1.6, { align: "center" });
      addText(sc, "TEXT", hEpX1 + bLenH * 0.5, 0.5 * (yEpTop + yTopH(hEpX1 + bLenH * 0.5)), "梁 " + bmSecTxtH, 1.6, { align: "center" });

      // 水平 A-A 剖切符号（穿过水平端板接缝，向下看柱顶水平端板）
      addSectionCutMarker(sc, hEpX0 - 4.5, hPlateY, hEpX1 + 4.5, hPlateY, 0, -1, "A");

      // 9. 右侧布置横向同向的 A-A 水平端板俯视大样
      var planX = bmX1 + gapH;
      var planY = box.y + Math.max(26, (box.h - p.Bep * s) * 0.5);
      drawHorizontalEndplatePlanView(sc, calc, planX, planY, s, "A-A 水平端板俯视", { colSec: colSec, xS5Mm: xS5MmE });
    }

    var modeLbl = isHoriz ? "端板平接" : (capMode === "flush_top" ? "竖接·屋面齐平" : "竖接·双端板外伸");
    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + modeLbl + ")", "1:" + detailScale);
  }

  // (2) J-M 多跨中柱顶刚接节点（完整支持「端板平接（对标 PKPM 图 3）」与「端板竖接（双侧刚接）」，保留真实屋谷/单坡/屋脊坡度！）
  function drawMidColJointDetail(sc, group, box, s, detailScale, cfg) {
    var calc = group.calc;
    var p = calc.params;
    var ly = calc.layout;
    var rep = group.rep;
    var colSec = rep.colSec || { h: 450, b: 220, tw: 8, tf: 12 };
    var bmLSec = rep.beamLSec || { h: 480, b: 220, tw: 8, tf: 12 };
    var bmRSec = rep.beamRSec || bmLSec;
    var slL = num(rep.slopeL, -0.08); // 左梁左→右进入中柱坡度（屋谷为负，屋脊为正！）
    var slR = num(rep.slopeR, +0.08); // 右梁左→右离开中柱坡度（屋谷为正，屋脊为负！）
    var isHoriz = !!calc.isHorizontal;

    var epT = Math.max(1.3, p.tep * s);
    var cW = colSec.h * s;
    var cTf = Math.max(0.9, colSec.tf * s);
    var bTf = Math.max(0.9, bmLSec.tf * s);

    if (isHoriz) {
      // ── 中柱端板平接（完全对标 PKPM 图 3：连续双坡斜梁坐于中柱顶双水平端板 + 梁腹板双竖向承压加劲肋 + 柱侧双小三角肋 S4 + 中部竖向短肋 S5） ──
      var rawNeedWMH = 2 * Math.min(box.w * 0.14, Math.max(22, 300 * s)) + ly.Lep * s * 2 + 40;
      var rawNeedHMH = Math.max(22, 240 * s) + 2 * epT + Math.max(bmLSec.h, bmRSec.h) * s + 38;
      var fitKMH = Math.min(1.0, (box.w - 8) / Math.max(1, rawNeedWMH), (box.h - 10) / Math.max(1, rawNeedHMH));
      detailScale = snapDetailModularScale(fitKMH < 0.995 ? (detailScale / fitKMH) : detailScale);
      s = 1 / detailScale;
      epT = Math.max(1.1, p.tep * s);
      cW = colSec.h * s;
      cTf = Math.max(0.8, colSec.tf * s);
      bTf = Math.max(0.8, bmLSec.tf * s);
      sc.audit.detailScales.push({ code: group.code, scale: detailScale });

      var hEpW = ly.Lep * s;
      var extLP = ly.extTop * s;
      var extRP = ly.extBot * s;
      var bH = Math.max(bmLSec.h, bmRSec.h) * s;
      var bLenM = Math.min(box.w * 0.14, Math.max(22, 300 * s));
      var elevWM = bLenM + hEpW + bLenM;
      var aaWM = hEpW + 14;
      var gapM = Math.max(14, Math.min(22, box.w * 0.05));
      var leftX0 = box.x + Math.max(8, (box.w - (elevWM + gapM + aaWM)) * 0.5);
      var hEpX0 = leftX0 + bLenM;
      var hEpX1 = hEpX0 + hEpW;
      var colXL = hEpX0 + extLP;
      var colXR = colXL + cW;
      var colCx = 0.5 * (colXL + colXR);
      function xFromLyM(yMm) { return hEpX0 + (ly.Lep - yMm) * s; }

      var colStubM = Math.max(22, 240 * s);
      var totalHM = colStubM + 2 * epT + bH + Math.max(Math.abs(slL), Math.abs(slR)) * bLenM + 14;
      var cBotM = box.y + Math.max(16, (box.h - totalHM) * 0.5 + 4);
      var hPlateY = cBotM + colStubM + epT;
      var yEpBot = hPlateY - epT;
      var yEpTop = hPlateY + epT;

      // 1. 中柱竖向立面 + 中心点画轴线 + 底部折断线
      addLine(sc, "STEEL_MAIN", colXL, cBotM, colXL, yEpBot, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", colXL + cTf, cBotM, colXL + cTf, yEpBot, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", colXR, cBotM, colXR, yEpBot, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", colXR - cTf, cBotM, colXR - cTf, yEpBot, { lw: LW.MED });
      addBreakLine(sc, colXL, cBotM, colXR, cBotM);
      addLine(sc, "AXIS", colCx, cBotM - 3, colCx, yEpTop + bH + 10, { lw: LW.AXIS });

      // 2. 双水平端板（柱顶水平端板 + 梁底水平端板等长等厚贴合）
      addRect(sc, "STEEL_MAIN", hEpX0, yEpBot, hEpW, epT, { lw: LW.THICK });
      addRect(sc, "STEEL_MAIN", hEpX0, hPlateY, hEpW, epT, { lw: LW.THICK });
      addPartAnchor(sc, "EP", hEpX0 + hEpW * 0.18, hPlateY, hEpX0 - 7.5, hPlateY - 2.0, "端板");

      // 3. 连续双坡屋面斜梁（保留真实带符号坡度 slL / slR；柱区梁底直接为上水平端板，左右下翼缘自端板左右边缘向外延伸！）
      var lx1 = hEpX0 - bLenM;
      var rx1 = hEpX1 + bLenM;
      var cosL = 1 / Math.hypot(1, slL), cosR = 1 / Math.hypot(1, slR);
      var bTfL = bTf / cosL, bTfR = bTf / cosR;
      // 确保左右端板边缘处梁高均 ≥ bH
      var yMidTop = Math.max(
        yEpTop + bH / cosL - (hEpX0 - colCx) * slL,
        yEpTop + bH / cosR - (hEpX1 - colCx) * slR
      );
      function yTopL(x) { return yMidTop + (x - colCx) * slL; }
      function yTopR(x) { return yMidTop + (x - colCx) * slR; }
      var yEndTopL = yTopL(lx1), yEndTopR = yTopR(rx1);
      var yEndBotL = yEpTop + (lx1 - hEpX0) * slL;
      var yEndBotR = yEpTop + (rx1 - hEpX1) * slR;

      // 连续双坡上翼缘
      addPoly(sc, "STEEL_MAIN", [[lx1, yEndTopL], [colCx, yMidTop], [rx1, yEndTopR]], false, { lw: LW.THICK });
      addPoly(sc, "STEEL_MAIN", [[lx1, yEndTopL - bTfL], [colCx, yMidTop - Math.max(bTfL, bTfR)], [rx1, yEndTopR - bTfR]], false, { lw: LW.MED });
      // 左斜梁下翼缘（对标 PKPM 红框：上表面/内皮与上水平端板顶面 yEpTop 平齐对接，下表面/外皮在 yEpTop - bTfL 处对接端板左端面！）
      addLine(sc, "STEEL_MAIN", hEpX0, yEpTop, lx1, yEndBotL, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", hEpX0, yEpTop - bTfL, lx1, yEndBotL - bTfL, { lw: LW.THICK });
      addBreakLine(sc, lx1, yEndBotL - bTfL, lx1, yEndTopL);
      // 右斜梁下翼缘（上表面/内皮与上水平端板顶面 yEpTop 平齐对接，下表面/外皮在 yEpTop - bTfR 处对接端板右端面！）
      addLine(sc, "STEEL_MAIN", hEpX1, yEpTop, rx1, yEndBotR, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", hEpX1, yEpTop - bTfR, rx1, yEndBotR - bTfR, { lw: LW.THICK });
      addBreakLine(sc, rx1, yEndBotR - bTfR, rx1, yEndTopR);

      // 4. 梁腹板内对准中柱两翼缘的双道满高竖向承压加劲肋（PKPM 图 3 黄色双竖肋！）
      addPoly(sc, "STIFFENER", [
        [colXL, yEpTop], [colXL + cTf, yEpTop], [colXL + cTf, yTopL(colXL + cTf) - bTfL], [colXL, yTopL(colXL) - bTfL]
      ], true, { lw: LW.MED });
      addPoly(sc, "STIFFENER", [
        [colXR - cTf, yEpTop], [colXR, yEpTop], [colXR, yTopR(colXR) - bTfR], [colXR - cTf, yTopR(colXR - cTf) - bTfR]
      ], true, { lw: LW.MED });
      addLeaderCallout(sc, colXL + cTf * 0.5, yEpTop + (yTopL(colXL) - yEpTop) * 0.65, colXL - 6, Math.max(yMidTop, yEndTopL) + 6.5, -1, "S2双承压竖肋 -" + (p.s2T || 12), { h: 1.6 });
      addPartAnchor(sc, "S2", colXL + cTf * 0.5, yEpTop + (yTopL(colXL) - yEpTop) * 0.65, colXL - 9.5, Math.max(yMidTop, yEndTopL) + 5.0, "承压");

      // 5. 柱侧对称左右小三角形加劲肋 S4（焊于下水平端板底面与中柱左右翼缘外侧，完全对标 PKPM 图 3！）
      if (p.useS4Actual) {
        var flatM = Math.max(1.0, 15 * s);
        var copeM = Math.max(0.7, 15 * s);
        var s4MHAnchored = false;
        if (p.nTopExt > 0 && extLP > 1) {
          var rHM_L = Math.min(colStubM * 0.72, Math.max(9, extLP * 1.25));
          addPoly(sc, "STIFFENER", [
            [colXL - copeM, yEpBot], [colXL, yEpBot - copeM], [colXL, yEpBot - rHM_L],
            [hEpX0, yEpBot - flatM], [hEpX0, yEpBot]
          ], true, { lw: LW.MED });
          addPartAnchor(sc, "S4", hEpX0 + extLP * 0.5, yEpBot - rHM_L * 0.45, hEpX0 - 7.5, yEpBot - rHM_L * 0.85, "三角");
          s4MHAnchored = true;
        }
        if (p.nBotExt > 0 && extRP > 1) {
          var rHM_R = Math.min(colStubM * 0.72, Math.max(9, extRP * 1.25));
          addPoly(sc, "STIFFENER", [
            [colXR + copeM, yEpBot], [colXR, yEpBot - copeM], [colXR, yEpBot - rHM_R],
            [hEpX1, yEpBot - flatM], [hEpX1, yEpBot]
          ], true, { lw: LW.MED });
          if (!s4MHAnchored) {
            addPartAnchor(sc, "S4", colXR + extRP * 0.5, yEpBot - rHM_R * 0.45, hEpX1 + 7.5, yEpBot - rHM_R * 0.85, "三角");
          }
        }
      }

      // 6. 中部对称竖向短加劲肋 S5（PKPM 图 3 中心轴线上方梁内 + 下方柱内双侧竖向短肋！）
      var xS5MmM = null;
      if (p.useS5Actual) {
        var topInM = ly.rows.filter(function (rw) { return rw.group === "topIn"; });
        var botInM = ly.rows.filter(function (rw) { return rw.group === "botIn"; });
        if (topInM.length && botInM.length) {
          var minTYM = Math.min.apply(null, topInM.map(function (r) { return r.y; }));
          var maxBYM = Math.max.apply(null, botInM.map(function (r) { return r.y; }));
          if (minTYM - maxBYM >= 90) {
            xS5MmM = 0.5 * (minTYM + maxBYM);
            var xS5M = xFromLyM(xS5MmM);
            var s5TPM = Math.max(0.8, num(p.s5T, 10) * s);
            var s5HM = Math.min(colStubM * 0.55, Math.max(9, num(p.s5L, 110) * s));
            addRect(sc, "STIFFENER", xS5M - s5TPM * 0.5, yEpTop, s5TPM, s5HM, { lw: LW.MED });
            addRect(sc, "STIFFENER", xS5M - s5TPM * 0.5, yEpBot - s5HM, s5TPM, s5HM, { lw: LW.MED });
            addPartAnchor(sc, "S5", xS5M, yEpTop + s5HM * 0.65, xS5M, yEpTop + s5HM + 6.5, "短");
          }
        }
      }

      // 7. 竖直高强螺栓
      ly.rows.forEach(function (rw) {
        var bx = xFromLyM(rw.y);
        addBoltElevation(sc, bx, yEpBot, bx, yEpTop, calc.boltSpec.d * s);
      });

      // 8. 尺寸、构件规格与水平 A-A 剖切符号
      addLinearDim(sc, colXL, yEpBot, colXR, yEpBot, -(colStubM + 4.8), String(colSec.h), { h: 1.8 });
      var colSecTxtM = (global.FramePortalJoint && global.FramePortalJoint.formatSecLabel) ? global.FramePortalJoint.formatSecLabel(colSec) : ("H" + colSec.h + "×" + colSec.b + "×" + colSec.tw + "×" + colSec.tf);
      var bmSecTxtM = (global.FramePortalJoint && global.FramePortalJoint.formatSecLabel) ? global.FramePortalJoint.formatSecLabel(bmLSec) : ("H" + bmLSec.h + "×" + bmLSec.b + "×" + bmLSec.tw + "×" + bmLSec.tf);
      addText(sc, "TEXT", colCx, cBotM + 2.8, "柱 " + colSecTxtM, 1.55, { align: "center" });
      addText(sc, "TEXT", hEpX1 + bLenM * 0.52, 0.5 * (yEpTop + yTopR(hEpX1 + bLenM * 0.52)), "梁 " + bmSecTxtM, 1.55, { align: "center" });
      addSectionCutMarker(sc, hEpX0 - 4.5, hPlateY, hEpX1 + 4.5, hPlateY, 0, -1, "A");

      // 9. 右侧布置横向同向 A-A 水平端板俯视大样
      var planXM = rx1 + gapM;
      var planYM = box.y + Math.max(26, (box.h - p.Bep * s) * 0.5);
      drawHorizontalEndplatePlanView(sc, calc, planXM, planYM, s, "A-A 水平端板俯视", { colSec: colSec, xS5Mm: xS5MmM });

      var hMidLbl = (slL < -0.005 && slR > 0.005) ? "屋谷·端板平接" : ((slL > 0.005 && slR < -0.005) ? "屋脊·端板平接" : "端板平接");
      addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + hMidLbl + ")", "1:" + detailScale);
      return;
    }

    // ── 中柱端板竖接（完全对标 PKPM 图 2 (5-5/6-6) 与边柱 J-E：左右双厚端板 + 柱侧厚端板下伸 1:2.5 削斜对接原柱薄翼缘 + 顶部水平封板 + 上下双道水平肋 + 对称 S5/S4） ──
    var lzM = calc.lowerZone || { L_col_ext: 60, L_taper: 20 };
    var rawEpHM = ly.Lep * s;
    var rawBLenM = Math.min(box.w * 0.16, Math.max(22, 300 * s));
    var rawNeedWM = 2 * rawBLenM + 2 * epT + cW + 18 + (p.Bep * s + 26) + 12;
    var rawNeedHM = rawEpHM + num(lzM.L_col_ext, 60) * s + Math.max(11, 130 * s) + 40;
    var fitKM = Math.min(1.0, (box.w - 8) / Math.max(1, rawNeedWM), (box.h - 10) / Math.max(1, rawNeedHM));
    var modDetailScaleM = snapDetailModularScale(fitKM < 0.995 ? (detailScale / fitKM) : detailScale);
    if (modDetailScaleM !== detailScale || Math.abs(s - 1 / modDetailScaleM) > 1e-6) {
      detailScale = modDetailScaleM;
      s = 1 / detailScale;
      epT = Math.max(1.1, p.tep * s);
      cW = colSec.h * s;
      cTf = Math.max(0.8, colSec.tf * s);
      bTf = Math.max(0.8, bmLSec.tf * s);
    }
    sc.audit.detailScales.push({ code: group.code, scale: detailScale });
    var epH = ly.Lep * s;
    var cTfLocal = Math.max(cTf, p.colFlangeMatch === "match_ep" ? Math.max(colSec.tf, p.tep) * s : cTf);
    var lColExtPM = num(lzM.L_col_ext, 60) * s;
    var lTaperPM = num(lzM.L_taper, 20) * s;
    var bLen = Math.min(box.w * 0.16, Math.max(20, 300 * s));

    var elevWM_V = 2 * bLen + 2 * epT + cW;
    var aaWM_V = p.Bep * s + 26;
    var gapMV = Math.max(14, Math.min(22, (box.w - elevWM_V - aaWM_V) * 0.38));
    var leftStartMV = box.x + Math.max(8, (box.w - (elevWM_V + gapMV + aaWM_V)) * 0.5);
    var colCx = leftStartMV + bLen + epT + cW * 0.5;
    var colXL = colCx - cW * 0.5;
    var colXR = colCx + cW * 0.5;
    var colInL = colXL + cTfLocal;
    var colInR = colXR - cTfLocal;
    var botTailPM = Math.max(11, 140 * s);
    var totalHM_V = epH + lColExtPM + botTailPM + 12;
    var epY0 = box.y + Math.max(24, (box.h - totalHM_V) * 0.5 + lColExtPM + botTailPM + 2);
    var epYTop = epY0 + epH;
    var yColEpBotM = epY0 - lColExtPM;
    var cBotY = Math.max(box.y + 13, yColEpBotM - botTailPM);
    var yBmBotO = epY0 + ly.yFlangeBotOuter * s;
    var yBmTopO = epY0 + ly.yFlangeTopOuter * s;

    // 1. 下部原中柱薄翼缘（严格截止于柱侧厚端板底面 yColEpBotM，与 1:2.5 削斜底面平齐对接焊！）
    addLine(sc, "STEEL_MAIN", colXL, cBotY, colXL, yColEpBotM, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", colXL + cTf, cBotY, colXL + cTf, yColEpBotM, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", colXR, cBotY, colXR, yColEpBotM, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", colXR - cTf, cBotY, colXR - cTf, yColEpBotM, { lw: LW.MED });
    addBreakLine(sc, colXL, cBotY, colXR, cBotY);
    addLine(sc, "AXIS", colCx, cBotY - 3, colCx, epYTop + 6, { lw: LW.AXIS });

    // 2. 左右柱侧厚端板（等厚换板，上齐 epYTop、下伸 L_col_ext 并 1:2.5 削斜对接原柱薄翼缘）
    var colEpLPtsD = (cTfLocal > cTf + 0.12 && lTaperPM > 0.4) ? [
      [colXL, epYTop], [colInL, epYTop], [colInL, yColEpBotM + Math.min(lColExtPM * 0.6, lTaperPM)],
      [colXL + cTf, yColEpBotM], [colXL, yColEpBotM]
    ] : [[colXL, epYTop], [colInL, epYTop], [colInL, yColEpBotM], [colXL, yColEpBotM]];
    var colEpRPtsD = (cTfLocal > cTf + 0.12 && lTaperPM > 0.4) ? [
      [colInR, epYTop], [colXR, epYTop], [colXR, yColEpBotM],
      [colXR - cTf, yColEpBotM], [colInR, yColEpBotM + Math.min(lColExtPM * 0.6, lTaperPM)]
    ] : [[colInR, epYTop], [colXR, epYTop], [colXR, yColEpBotM], [colInR, yColEpBotM]];
    addPoly(sc, "STEEL_MAIN", colEpLPtsD, true, { lw: LW.THICK });
    addPoly(sc, "STEEL_MAIN", colEpRPtsD, true, { lw: LW.THICK });
    addPartAnchor(sc, "EP-C", 0.5 * (colInR + colXR), yColEpBotM + lColExtPM * 0.45, colCx, yColEpBotM - 4.5, "柱侧");

    // 3. 柱腹板顶边齐平封口（不另设顶部厚盖板，避免与上水平加劲肋距离过近无法施焊）+ S1 上下两道贯通柱腹板水平加劲肋
    addLine(sc, "STEEL_MAIN", colInL, epYTop, colInR, epYTop, { lw: LW.MED });
    var s1T = Math.max(0.9, (p.s1T || bmLSec.tf) * s);
    addRect(sc, "STIFFENER", colInL, yBmTopO - bTf, colInR - colInL, s1T, { lw: LW.MED });
    addRect(sc, "STIFFENER", colInL, yBmBotO, colInR - colInL, s1T, { lw: LW.MED });
    addPartAnchor(sc, "S1", colCx, yBmBotO + s1T * 0.5, colCx, yBmBotO + 7.5, "水平加劲");
    addPartAnchor(sc, "S2", colCx, yBmTopO - bTf + s1T * 0.5, colCx, epYTop + 6.5, "封板");
    // 节点域抗剪构造（S3 对角斜肋 / PW 腹板加厚）
    if (p.useS3Actual && yBmTopO - bTf > yBmBotO + s1T + 2 && colInR > colInL + 2) {
      addLine(sc, "STIFFENER", colInL, yBmTopO - bTf, colInR, yBmBotO + s1T, { lw: LW.THICK });
      addPartAnchor(sc, "S3", colCx, 0.5 * (yBmBotO + yBmTopO), colCx - 7.5, 0.5 * (yBmBotO + yBmTopO) + 4.0, "斜");
    } else if (calc.panelCheck && calc.panelCheck.mode === "thick_web" && calc.panelCheck.twPanel > calc.panelCheck.twOrig) {
      addHatch45(sc, colInL + 0.5, yBmBotO + s1T + 0.5, colInR - 0.5, yBmTopO - bTf - 0.5, 3.2, "STIFFENER");
      addPartAnchor(sc, "PW", colCx, 0.5 * (yBmBotO + yBmTopO), colCx - 7.5, 0.5 * (yBmBotO + yBmTopO) + 4.0, "加厚");
    }

    // 4. 左侧梁侧端板 + 左侧斜梁（带真实带符号坡度 slL）
    addRect(sc, "STEEL_MAIN", colXL - epT, epY0, epT, epH, { lw: LW.THICK });
    var lx0 = colXL - epT, lx1 = lx0 - bLen;
    var dyL = -bLen * slL;
    addLine(sc, "STEEL_MAIN", lx0, yBmTopO, lx1, yBmTopO + dyL, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", lx0, yBmTopO - bTf, lx1, yBmTopO - bTf + dyL, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", lx0, yBmBotO, lx1, yBmBotO + dyL, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", lx0, yBmBotO + bTf, lx1, yBmBotO + bTf + dyL, { lw: LW.MED });
    addBreakLine(sc, lx1, yBmBotO + dyL, lx1, yBmTopO + dyL);

    // 5. 右侧梁侧端板 + 右侧斜梁（带真实带符号坡度 slR）
    addRect(sc, "STEEL_MAIN", colXR, epY0, epT, epH, { lw: LW.THICK });
    addPartAnchor(sc, "EP", colXR + epT * 0.5, epY0 + epH * 0.50, colXR + epT + Math.min(bLen * 0.42, 12), epY0 + epH * 0.50, "端板");
    var rx0 = colXR + epT, rx1 = rx0 + bLen;
    var dyR = bLen * slR;
    addLine(sc, "STEEL_MAIN", rx0, yBmTopO, rx1, yBmTopO + dyR, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", rx0, yBmTopO - bTf, rx1, yBmTopO - bTf + dyR, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", rx0, yBmBotO, rx1, yBmBotO + dyR, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", rx0, yBmBotO + bTf, rx1, yBmBotO + bTf + dyR, { lw: LW.MED });
    addBreakLine(sc, rx1, yBmBotO + dyR, rx1, yBmTopO + dyR);

    // 6. 左右双侧外伸小三角加劲肋 S4
    if (p.useS4Actual) {
      var rL = Math.min(bLen * 0.55, Math.max(8, (p.s4L || 130) * s));
      var flt = Math.max(1.1, 15 * s);
      var s4MVAnchored = false;
      if (p.nTopExt > 0 && epYTop > yBmTopO + 1) {
        addPoly(sc, "STIFFENER", [[lx0, yBmTopO], [lx0, epYTop], [lx0 - flt, epYTop], [lx0 - rL, yBmTopO - rL * slL]], true, { lw: LW.MED });
        addPoly(sc, "STIFFENER", [[rx0, yBmTopO], [rx0, epYTop], [rx0 + flt, epYTop], [rx0 + rL, yBmTopO + rL * slR]], true, { lw: LW.MED });
        addPartAnchor(sc, "S4", rx0 + rL * 0.45, yBmTopO + (epYTop - yBmTopO) * 0.42, rx0 + rL * 0.65 + 4, epYTop + 4.5, "三角");
        s4MVAnchored = true;
      }
      if (p.nBotExt > 0 && yBmBotO > epY0 + 1) {
        addPoly(sc, "STIFFENER", [[lx0, yBmBotO], [lx0, epY0], [lx0 - flt, epY0], [lx0 - rL, yBmBotO - rL * slL]], true, { lw: LW.MED });
        addPoly(sc, "STIFFENER", [[rx0, yBmBotO], [rx0, epY0], [rx0 + flt, epY0], [rx0 + rL, yBmBotO + rL * slR]], true, { lw: LW.MED });
        if (!s4MVAnchored) {
          addPartAnchor(sc, "S4", rx0 + rL * 0.45, epY0 + (yBmBotO - epY0) * 0.42, rx0 + rL * 0.65 + 4, epY0 - 4.5, "三角");
        }
      }
    }

    // 7. 内排栓间双侧横肋 S5（梁侧 + 柱内侧，对标 PKPM 图 2！）
    if (p.useS5Actual) {
      var topInMD = ly.rows.filter(function (rw) { return rw.group === "topIn"; });
      if (topInMD.length >= 2) {
        topInMD.sort(function (a, b) { return b.y - a.y; });
        var yS5MD = epY0 + 0.5 * (topInMD[0].y + topInMD[1].y) * s;
        var s5TPD = Math.max(0.8, num(p.s5T, 10) * s);
        var s5LRD = Math.min(bLen * 0.35, Math.max(7, num(p.s5L, 100) * s));
        var s5LCD = Math.min((colInR - colInL) * 0.40, s5LRD);
        addRect(sc, "STIFFENER", lx0 - s5LRD, yS5MD - s5TPD * 0.5, s5LRD, s5TPD, { lw: LW.MED });
        addRect(sc, "STIFFENER", colInL, yS5MD - s5TPD * 0.5, s5LCD, s5TPD, { lw: LW.MED });
        addRect(sc, "STIFFENER", colInR - s5LCD, yS5MD - s5TPD * 0.5, s5LCD, s5TPD, { lw: LW.MED });
        addRect(sc, "STIFFENER", rx0, yS5MD - s5TPD * 0.5, s5LRD, s5TPD, { lw: LW.MED });
        addPartAnchor(sc, "S5", rx0 + s5LRD * 0.72, yS5MD, rx0 + s5LRD + 6.5, yS5MD - 3.0, "横");
      }
    }

    // 8. 左右双侧高强螺栓（分别穿过双厚端板）
    ly.rows.forEach(function (rw) {
      var by = epY0 + rw.y * s;
      addBoltElevation(sc, lx0, by, colInL, by, calc.boltSpec.d * s);
      addBoltElevation(sc, colInR, by, rx0, by, calc.boltSpec.d * s);
    });

    // 右侧端板正面大样 A-A
    var frontX = rx1 + gapMV + 8;
    drawEndplateFrontView(sc, calc, frontX, epY0, s, "A-A 端板钻孔剖视", { beamSec: bmLSec });

    var valleyTag = (slL < -0.005 && slR > 0.005) ? "屋谷双侧刚接" : "双侧刚接";
    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + valleyTag + ")", "1:" + detailScale);
  }

  // (3) J-R 屋脊对称拼接 & J-S 垂直上翼缘斜梁分段拼接
  function drawBeamSpliceDetail(sc, group, box, s, detailScale, cfg) {
    var calc = group.calc;
    var p = calc.params;
    var ly = calc.layout;
    var rep = group.rep;
    var isRidge = group.kind === "J-R";
    var bmLSec = rep.beamLSec || { h: 420, b: 220, tw: 8, tf: 12 };
    var slopeAbs = Math.abs(num(rep.slope, 0.1));
    var signedSlope = num(rep.slope, 0.1);
    var alpha = isRidge ? 0 : Math.atan(signedSlope); // J-S 双端板垂直于斜梁上翼缘（旋转 alpha）!
    var cosA = Math.cos(alpha), sinA = Math.sin(alpha);

    var rawEpHS = ly.Lep * s;
    var rawBLenS = Math.min(box.w * 0.20, Math.max(24, 360 * s));
    var rawNeedWS = 2 * rawBLenS + 2 * Math.max(1.3, p.tep * s) + 18 + (p.Bep * s + 26) + 12;
    var rawNeedHS = rawEpHS + 44;
    var fitKS = Math.min(1.0, (box.w - 8) / Math.max(1, rawNeedWS), (box.h - 10) / Math.max(1, rawNeedHS));
    detailScale = snapDetailModularScale(fitKS < 0.995 ? (detailScale / fitKS) : detailScale);
    s = 1 / detailScale;
    sc.audit.detailScales.push({ code: group.code, scale: detailScale });

    var epT = Math.max(1.1, p.tep * s);
    var epH = ly.Lep * s;
    var bTf = Math.max(0.8, bmLSec.tf * s);
    var bLen = Math.min(box.w * 0.20, Math.max(22, 360 * s));

    var elevWS = 2 * bLen + 2 * epT;
    var aaWS = p.Bep * s + 26;
    var gapS = Math.max(14, Math.min(22, (box.w - elevWS - aaWS) * 0.38));
    var leftStartS = box.x + Math.max(10, (box.w - (elevWS + gapS + aaWS)) * 0.5);
    var midX = leftStartS + bLen + epT;
    var epY0 = box.y + Math.max(24, (box.h - epH) * 0.5 + 3);
    var yBmBotO = epY0 + ly.yFlangeBotOuter * s;
    var yBmTopO = epY0 + ly.yFlangeTopOuter * s;
    var epYTop = epY0 + epH;
    var midY = 0.5 * (epY0 + epYTop);

    // 旋转辅助（J-R alpha=0；J-S 绕接缝中心旋转 alpha）
    function rotPt(x, y) {
      if (Math.abs(alpha) < 1e-4) { return [x, y]; }
      var dx = x - midX, dy = y - midY;
      return [midX + dx * cosA - dy * sinA, midY + dx * sinA + dy * cosA];
    }
    function rPoly(layer, pts, closed, extra) {
      addPoly(sc, layer, pts.map(function (q) { return rotPt(q[0], q[1]); }), closed, extra);
    }
    function rLine(layer, x1, y1, x2, y2, extra) {
      var a = rotPt(x1, y1), b = rotPt(x2, y2);
      addLine(sc, layer, a[0], a[1], b[0], b[1], extra);
    }

    // 接缝中心轴线
    rLine("AXIS", midX, epY0 - 6, midX, epYTop + 8, { lw: LW.AXIS });
    // 左右双端板（对称贴合于接缝两侧）
    rPoly("STEEL_MAIN", [[midX - epT, epY0], [midX, epY0], [midX, epYTop], [midX - epT, epYTop]], true, { lw: LW.THICK });
    rPoly("STEEL_MAIN", [[midX, epY0], [midX + epT, epY0], [midX + epT, epYTop], [midX, epYTop]], true, { lw: LW.THICK });
    var epAncPt = rotPt(midX + epT * 0.5, midY);
    var epLblPt = rotPt(midX + epT + Math.min(bLen * 0.36, 12), midY);
    addPartAnchor(sc, "EP", epAncPt[0], epAncPt[1], epLblPt[0], epLblPt[1], "端板");

    // 左右斜梁（均含双线翼缘 + 截断折断线）
    var slL = isRidge ? -slopeAbs : 0; // J-R 左右对称向下落坡；J-S 在局部旋转系中水平
    var slR = isRidge ? -slopeAbs : 0;
    var lx0 = midX - epT, lx1 = lx0 - bLen;
    var rx0 = midX + epT, rx1 = rx0 + bLen;

    rLine("STEEL_MAIN", lx0, yBmTopO, lx1, yBmTopO + bLen * slL, { lw: LW.THICK });
    rLine("STEEL_MAIN", lx0, yBmTopO - bTf, lx1, yBmTopO - bTf + bLen * slL, { lw: LW.MED });
    rLine("STEEL_MAIN", lx0, yBmBotO, lx1, yBmBotO + bLen * slL, { lw: LW.THICK });
    rLine("STEEL_MAIN", lx0, yBmBotO + bTf, lx1, yBmBotO + bTf + bLen * slL, { lw: LW.MED });
    var bL1 = rotPt(lx1, yBmBotO + bLen * slL), bL2 = rotPt(lx1, yBmTopO + bLen * slL);
    addBreakLine(sc, bL1[0], bL1[1], bL2[0], bL2[1]);

    rLine("STEEL_MAIN", rx0, yBmTopO, rx1, yBmTopO + bLen * slR, { lw: LW.THICK });
    rLine("STEEL_MAIN", rx0, yBmTopO - bTf, rx1, yBmTopO - bTf + bLen * slR, { lw: LW.MED });
    rLine("STEEL_MAIN", rx0, yBmBotO, rx1, yBmBotO + bLen * slR, { lw: LW.THICK });
    rLine("STEEL_MAIN", rx0, yBmBotO + bTf, rx1, yBmBotO + bLen * slR, { lw: LW.MED });
    var bR1 = rotPt(rx1, yBmBotO + bLen * slR), bR2 = rotPt(rx1, yBmTopO + bLen * slR);
    addBreakLine(sc, bR1[0], bR1[1], bR2[0], bR2[1]);

    // 左右双侧 S4 外伸对称小三角背肋（彻底补齐屋脊/法兰拼接两侧 S4！）
    if (p.useS4Actual) {
      var rL = Math.min(bLen * 0.55, Math.max(9, (p.s4L || 140) * s));
      var flt = Math.max(1.1, 15 * s);
      var s4SpAnchored = false;
      if (p.nTopExt > 0 && epYTop > yBmTopO + 1) {
        rPoly("STIFFENER", [[lx0, yBmTopO], [lx0, epYTop], [lx0 - flt, epYTop], [lx0 - rL, yBmTopO + rL * slL]], true, { lw: LW.MED });
        rPoly("STIFFENER", [[rx0, yBmTopO], [rx0, epYTop], [rx0 + flt, epYTop], [rx0 + rL, yBmTopO + rL * slR]], true, { lw: LW.MED });
        var s4A1 = rotPt(rx0 + rL * 0.45, yBmTopO + (epYTop - yBmTopO) * 0.42);
        var s4L1 = rotPt(rx0 + rL * 0.65 + 4, epYTop + 5.0);
        addPartAnchor(sc, "S4", s4A1[0], s4A1[1], s4L1[0], s4L1[1], "三角");
        s4SpAnchored = true;
      }
      if (p.nBotExt > 0 && yBmBotO > epY0 + 1) {
        rPoly("STIFFENER", [[lx0, yBmBotO], [lx0, epY0], [lx0 - flt, epY0], [lx0 - rL, yBmBotO + rL * slL]], true, { lw: LW.MED });
        rPoly("STIFFENER", [[rx0, yBmBotO], [rx0, epY0], [rx0 + flt, epY0], [rx0 + rL, yBmBotO + rL * slR]], true, { lw: LW.MED });
        if (!s4SpAnchored) {
          var s4A2 = rotPt(rx0 + rL * 0.45, epY0 + (yBmBotO - epY0) * 0.42);
          var s4L2 = rotPt(rx0 + rL * 0.65 + 4, epY0 - 5.0);
          addPartAnchor(sc, "S4", s4A2[0], s4A2[1], s4L2[0], s4L2[1], "三角");
        }
      }
    }

    // 内排栓间双侧横向小肋 S5（梁拼接/屋脊同步绘出并登记编号锚点）
    if (p.useS5Actual) {
      var topInSp = ly.rows.filter(function (rw) { return rw.group === "topIn"; });
      var botInSp = ly.rows.filter(function (rw) { return rw.group === "botIn"; });
      var s5SpRows = topInSp.length >= 2 ? topInSp : (botInSp.length >= 2 ? botInSp : null);
      if (s5SpRows) {
        s5SpRows.sort(function (a, b) { return b.y - a.y; });
        var yS5Sp = epY0 + 0.5 * (s5SpRows[0].y + s5SpRows[1].y) * s;
        var s5TSp = Math.max(0.8, num(p.s5T, 10) * s);
        var s5LSp = Math.min(bLen * 0.36, Math.max(7, num(p.s5L, 110) * s));
        rPoly("STIFFENER", [[lx0 - s5LSp, yS5Sp - s5TSp * 0.5], [lx0, yS5Sp - s5TSp * 0.5], [lx0, yS5Sp + s5TSp * 0.5], [lx0 - s5LSp, yS5Sp + s5TSp * 0.5]], true, { lw: LW.MED });
        rPoly("STIFFENER", [[rx0, yS5Sp - s5TSp * 0.5], [rx0 + s5LSp, yS5Sp - s5TSp * 0.5], [rx0 + s5LSp, yS5Sp + s5TSp * 0.5], [rx0, yS5Sp + s5TSp * 0.5]], true, { lw: LW.MED });
        var s5ASp = rotPt(rx0 + s5LSp * 0.68, yS5Sp);
        var s5LSpPt = rotPt(rx0 + s5LSp + 7.0, yS5Sp - 3.5);
        addPartAnchor(sc, "S5", s5ASp[0], s5ASp[1], s5LSpPt[0], s5LSpPt[1], "横");
      }
    }

    // 对称高强螺栓立面
    ly.rows.forEach(function (rw) {
      var by = epY0 + rw.y * s;
      var bp1 = rotPt(midX - epT, by), bp2 = rotPt(midX + epT, by);
      addBoltElevation(sc, bp1[0], bp1[1], bp2[0], bp2[1], calc.boltSpec.d * s);
    });

    // 右侧布置端板正面图 A-A（焊缝要求统一在设计总说明中描述，图面不绘焊缝符号）
    var frontX = rx1 + gapS + 8;
    drawEndplateFrontView(sc, calc, frontX, epY0, s, "端板正面 A-A", { beamSec: bmLSec });

    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title, "1:" + detailScale);
  }

  // (4) J-M 摇摆中柱顶铰接节点（双坡连续斜梁 + S8 竖向支承肋 + 柱顶封头板 + 定位螺栓平面图）
  function drawRockerJointDetail(sc, group, box, s, detailScale) {
    var calc = group.calc;
    var p = calc.params;
    var rep = group.rep;
    var colSec = rep.colSec || { h: 350, b: 200, tw: 8, tf: 12 };
    var bmSec = rep.beamLSec || { h: 450, b: 220, tw: 8, tf: 12 };
    var slL = num(rep.slopeL, -0.08);
    var slR = num(rep.slopeR, +0.08);

    var rawNeedWR = Math.max(colSec.h, 2 * 360) * s + p.capB * s + 52;
    var rawNeedHR = Math.max(bmSec.h + 260, p.capL + 200) * s + 46;
    var fitKR = Math.min(1.0, (box.w - 8) / Math.max(1, rawNeedWR), (box.h - 10) / Math.max(1, rawNeedHR));
    detailScale = snapDetailModularScale(fitKR < 0.995 ? (detailScale / fitKR) : detailScale);
    s = 1 / detailScale;
    sc.audit.detailScales.push({ code: group.code, scale: detailScale });

    var cW = colSec.h * s, cTf = Math.max(0.9, colSec.tf * s);
    var bH = bmSec.h * s, bTf = Math.max(0.9, bmSec.tf * s);
    var bSpan = Math.min(box.w * 0.24, Math.max(26, 360 * s));
    var capT = Math.max(1.2, p.capT * s);
    var capW = p.capL * s;

    var cx = box.x + box.w * 0.30;
    var yColBot = box.y + 18;
    var yCap = box.y + 42;

    // 中柱立面 + 折断线 + 中心轴线
    addLine(sc, "STEEL_MAIN", cx - cW * 0.5, yColBot, cx - cW * 0.5, yCap, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", cx - cW * 0.5 + cTf, yColBot, cx - cW * 0.5 + cTf, yCap, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", cx + cW * 0.5, yColBot, cx + cW * 0.5, yCap, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", cx + cW * 0.5 - cTf, yColBot, cx + cW * 0.5 - cTf, yCap, { lw: LW.MED });
    addBreakLine(sc, cx - cW * 0.5, yColBot, cx + cW * 0.5, yColBot);
    addLine(sc, "AXIS", cx, yColBot - 3, cx, yCap + bH + 10, { lw: LW.AXIS });

    // 柱顶封头板 + 短竖向承压肋 S8
    addRect(sc, "STEEL_MAIN", cx - capW * 0.5, yCap, capW, capT, { lw: LW.THICK });
    addPartAnchor(sc, "CAP", cx - capW * 0.36, yCap + capT * 0.5, cx - capW * 0.5 - 8.5, yCap + capT * 0.5, "封头");
    addCopeStiffenerRect(sc, cx - cW * 0.5 + cTf, yCap - 140 * s, cx + cW * 0.5 - cTf, yCap, 0.8);
    addPartAnchor(sc, "S8", cx + cW * 0.22, yCap - 70 * s, cx + cW * 0.5 + 8.5, yCap - 70 * s, "柱顶");

    // 连续双坡斜梁（保留真实屋谷/屋脊双坡！）
    var yBm0 = yCap + capT;
    var dyL = -bSpan * slL, dyR = bSpan * slR;
    addPoly(sc, "STEEL_MAIN", [[cx - bSpan, yBm0 + dyL], [cx, yBm0], [cx + bSpan, yBm0 + dyR]], false, { lw: LW.THICK });
    addPoly(sc, "STEEL_MAIN", [[cx - bSpan, yBm0 + bTf + dyL], [cx, yBm0 + bTf], [cx + bSpan, yBm0 + bTf + dyR]], false, { lw: LW.MED });
    addPoly(sc, "STEEL_MAIN", [[cx - bSpan, yBm0 + bH + dyL], [cx, yBm0 + bH], [cx + bSpan, yBm0 + bH + dyR]], false, { lw: LW.THICK });
    addPoly(sc, "STEEL_MAIN", [[cx - bSpan, yBm0 + bH - bTf + dyL], [cx, yBm0 + bH - bTf], [cx + bSpan, yBm0 + bH - bTf + dyR]], false, { lw: LW.MED });
    addBreakLine(sc, cx - bSpan, yBm0 + dyL, cx - bSpan, yBm0 + bH + dyL);
    addBreakLine(sc, cx + bSpan, yBm0 + dyR, cx + bSpan, yBm0 + bH + dyR);

    // 连续斜梁腹板对位竖向支承肋 S8
    addCopeStiffenerRect(sc, cx - 1.0, yBm0 + bTf, cx + 1.0, yBm0 + bH - bTf, 0.8);
    addPartAnchor(sc, "S8", cx, yBm0 + bH * 0.5, cx + 12.0, yBm0 + bH * 0.58, "斜梁");
    // 中心定位铰接螺栓
    addBoltElevation(sc, cx - cW * 0.25, yCap, cx - cW * 0.25, yBm0 + bTf, p.boltD * s);
    addBoltElevation(sc, cx + cW * 0.25, yCap, cx + cW * 0.25, yBm0 + bTf, p.boltD * s);

    // 右侧柱顶板俯视平面图
    var px0 = box.x + box.w * 0.62, py0 = box.y + 26;
    var pw = p.capB * s, ph = p.capL * s;
    addRect(sc, "STEEL_MAIN", px0, py0, pw, ph, { lw: LW.THICK });
    addLine(sc, "AXIS", px0 - 3, py0 + ph * 0.5, px0 + pw + 3, py0 + ph * 0.5, { lw: LW.AXIS });
    addLine(sc, "AXIS", px0 + pw * 0.5, py0 - 3, px0 + pw * 0.5, py0 + ph + 3, { lw: LW.AXIS });
    var bOffX = pw * 0.28, bOffY = ph * 0.26;
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (q) {
      addBoltPlan(sc, px0 + pw * 0.5 + q[0] * bOffX, py0 + ph * 0.5 + q[1] * bOffY, Math.max(0.9, p.boltD * 0.5 * s), true);
    });
    addLinearDim(sc, px0, py0, px0 + pw, py0, -5, String(p.capB), { h: 2.0 });
    addLinearDim(sc, px0 + pw, py0, px0 + pw, py0 + ph, -5, String(p.capL), { h: 2.0 });
    addText(sc, "TEXT", px0 + pw * 0.5, py0 + ph + 3, "顶板平面 (" + p.nBolts + "M" + p.boltD + ")", 2.0, { align: "center" });

    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title, "1:" + detailScale);
  }

  // (5) ZJ 钢柱脚节点（PKPM 钢架施工图标准：纯钢底板 + 腹板中间竖向加劲板/靴梁 + 螺栓孔/垫板及完整 X/Y 定位尺寸 + 抗剪键；地脚螺栓归属基础图不绘制！）
  function drawBaseJointDetail(sc, group, box, s, detailScale, cfg) {
    var calc = group.calc;
    var bp = calc.params;
    var rep = group.rep;
    var colSec = rep.colSec || { h: 400, b: 220, tw: 8, tf: 12 };
    var Lbase = num(bp.Lbase, 560), Bbase = num(bp.Bbase, 360), tBase = num(bp.tBase, 22);
    var isFixed = !!calc.isFixed;
    var isBoot = isFixed && bp.baseStyle === "boot";
    var isOuter = !!rep.isOuter;
    var ancD = num(calc.anchorD || bp.anchorD, 24);
    var holeD = num(calc.holeD, ancD + 12);
    var padW = num(calc.padW, 80);
    var padT = num(calc.padT, 20);
    var midStiffT = num(calc.midStiffT, 10);
    var midStiffH = num(calc.midStiffH, 220);

    // 统一读取 5mm 模数孔位坐标（保证立面、平面、尺寸链、标注孔数 100% 一致）
    var holeXs = (calc.holeXs && calc.holeXs.length) ? calc.holeXs.slice().sort(function (a, b) { return a - b; }) : [-Math.round(Lbase * 0.25 / 5) * 5, Math.round(Lbase * 0.25 / 5) * 5];
    var holeYs = (calc.holeYs && calc.holeYs.length) ? calc.holeYs.slice().sort(function (a, b) { return a - b; }) : [-Math.round(Bbase * 0.30 / 5) * 5, Math.round(Bbase * 0.30 / 5) * 5];
    var boltHoles = (calc.boltHoles && calc.boltHoles.length) ? calc.boltHoles : (function () {
      var arr = [];
      holeXs.forEach(function (hx) { holeYs.forEach(function (hy) { arr.push({ x: hx, y: hy }); }); });
      return arr;
    })();

    var rawNeedWB = Lbase * s * 2.0 + 56;
    var rawNeedHB = Math.max(Bbase * s + 44, (440 * s + tBase * s + 38));
    var fitKB = Math.min(1.0, (box.w - 8) / Math.max(1, rawNeedWB), (box.h - 10) / Math.max(1, rawNeedHB));
    detailScale = snapDetailModularScale(fitKB < 0.995 ? (detailScale / fitKB) : detailScale);
    s = 1 / detailScale;
    sc.audit.detailScales.push({ code: group.code, scale: detailScale });

    var lbP = Lbase * s, bbP = Bbase * s, tbP = Math.max(1.3, tBase * s);
    var cH = colSec.h * s, cB = colSec.b * s, cTf = Math.max(0.8, colSec.tf * s), cTw = Math.max(0.55, colSec.tw * s);
    var colDrawH = Math.min(box.h * 0.42, Math.max(30, 440 * s));
    var padWP = Math.max(3.2, padW * s);
    var padTP = Math.max(1.0, padT * s);
    var midTP = Math.max(0.8, midStiffT * s);
    var midHP = Math.min(colDrawH * 0.72, Math.max(10, midStiffH * s));
    var kD = bp.useShearKey ? Math.max(4.5, num(bp.keyD, 80) * s) : 0;

    // ── 左半区：钢柱脚正立面（纯钢构件：柱身 + 底板 + 中间加劲板/靴梁 + 垫板/螺栓孔位虚线 + 抗剪键；绝不画地脚螺栓！） ──
    var baseGapX = Math.max(18, Math.min(28, (box.w - lbP * 2 - 36) * 0.45));
    var totBaseW = lbP + baseGapX + lbP + 18;
    var baseStartX = box.x + Math.max(18, (box.w - totBaseW) * 0.5 + 4);
    var ex = baseStartX + lbP * 0.5;
    var elevTotalH = colDrawH + tbP + Math.max(14, kD + 10);
    var yBaseBot = box.y + Math.max(28 + kD, (box.h - elevTotalH) * 0.5 + Math.max(14, kD + 10) + 4);
    var yBaseTop = yBaseBot + tbP;
    var xBaseL = ex - lbP * 0.5, xBaseR = ex + lbP * 0.5;
    var xColL = ex - cH * 0.5, xColR = ex + cH * 0.5;
    var alignModeB = (cfg && cfg.colAlignMode) || "outer_flush";
    var offMmB = (alignModeB === "outer_offset") ? Math.max(0, num(cfg && cfg.colOuterOffsetMm, 0)) : 0;
    var xAxis = ex;
    if (isOuter) {
      if (alignModeB === "bot_center") { xAxis = ex; }
      else if (alignModeB === "outer_offset") { xAxis = rep.side === "R" ? (xColR - offMmB * s) : (xColL + offMmB * s); }
      else { xAxis = rep.side === "R" ? xColR : xColL; }
    }
    // 严格区分等截面钢柱与楔形变截面钢柱：等截面钢柱 taperTop === 0 保持严格铅垂！
    var isColTapered = !!(colSec.isTapered && Math.abs(num(colSec.hEnd, colSec.h) - num(colSec.hStart, colSec.h)) > 5);
    var taperTop = 0;
    if (isOuter && isColTapered) {
      var colLenMm = (rep.colMember && rep.colMember.L > 0.5) ? (rep.colMember.L * 1000) : 6000;
      var colTapRatio = Math.min(0.12, Math.abs(colSec.hEnd - colSec.hStart) / colLenMm);
      taperTop = Math.min(cH * 0.16, colDrawH * colTapRatio);
    }

    // 底板（粗实线）
    addRect(sc, "STEEL_MAIN", xBaseL, yBaseBot, lbP, tbP, { lw: LW.THICK });
    addPartAnchor(sc, "BP", xBaseL + lbP * 0.14, yBaseBot + tbP * 0.5, xBaseL - 8.0, yBaseBot - 4.5, "底板");

    // 抗剪键（立面槽钢/工字钢焊于底板底面）
    if (bp.useShearKey) {
      var kW = Math.max(3.5, num(bp.keyB, 100) * s * 0.55);
      addRect(sc, "STIFFENER", ex - kW * 0.5, yBaseBot - kD, kW, kD, { lw: LW.MED });
      addText(sc, "STIFFENER", ex + kW * 0.5 + 1.8, yBaseBot - kD * 0.55, "抗剪键", 1.7);
      addPartAnchor(sc, "S9", ex, yBaseBot - kD * 0.5, ex + kW * 0.5 + 11.5, yBaseBot - kD * 0.55, "抗剪键");
    }

    // 楔形钢柱立面 + 双线翼缘 + 顶部锯齿折断线 + 定位轴线
    var xTopL = (isOuter && rep.side === "L") ? xColL : (xColL - taperTop);
    var xTopR = (isOuter && rep.side === "R") ? xColR : (xColR + taperTop);
    addLine(sc, "STEEL_MAIN", xColL, yBaseTop, xTopL, yBaseTop + colDrawH, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", xColL + cTf, yBaseTop, xTopL + cTf, yBaseTop + colDrawH, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", xColR, yBaseTop, xTopR, yBaseTop + colDrawH, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", xColR - cTf, yBaseTop, xTopR - cTf, yBaseTop + colDrawH, { lw: LW.MED });
    addBreakLine(sc, xTopL, yBaseTop + colDrawH, xTopR, yBaseTop + colDrawH);
    addLine(sc, "AXIS", xAxis, yBaseBot - Math.max(6, kD + 3), xAxis, yBaseTop + colDrawH + 6, { lw: LW.AXIS });

    // 柱脚加劲板：靴梁式刚接 / 平板刚接（切角矩形外伸加劲板 + 腹板 1/3 点双道竖肋，与立面图 100% 同步！）/ 铰接（腹板中间竖向加劲板）
    var padSitY = yBaseTop;
    var midXsDet = (calc.midRibXs && calc.midRibXs.length) ? calc.midRibXs : [0];
    if (isBoot) {
      var bootH = Math.min(colDrawH * 0.72, Math.max(12, num(bp.bootH, 260) * s));
      var bootTopT = Math.max(1.1, num(bp.bootTopT, 20) * s);
      addRect(sc, "STIFFENER", xBaseL, yBaseTop, lbP, bootH, { lw: LW.MED });
      addRect(sc, "STIFFENER", xBaseL, yBaseTop + bootH, (xColL - xBaseL), bootTopT, { lw: LW.MED });
      addRect(sc, "STIFFENER", xColR, yBaseTop + bootH, (xBaseR - xColR), bootTopT, { lw: LW.MED });
      padSitY = yBaseTop + bootH + bootTopT;
      addLeaderCallout(sc, xBaseL + 2, yBaseTop + bootH * 0.55, xBaseL - 4, yBaseTop + bootH * 0.75, -1, "靴梁h=" + num(bp.bootH, 260), { h: 1.65 });
      addPartAnchor(sc, "S9", xBaseL + (xColL - xBaseL) * 0.45, yBaseTop + bootH * 0.5, xBaseL - 9.0, yBaseTop + bootH * 0.72, "主靴梁");
      addPartAnchor(sc, "S9", xColR + (xBaseR - xColR) * 0.5, yBaseTop + bootH + bootTopT * 0.5, xBaseR + 8.0, yBaseTop + bootH + bootTopT + 6.5, "横隔板");
    } else {
      var stH = Math.min(colDrawH * 0.55, Math.max(11, num(bp.stiffH, 220) * s));
      var midDrawH = isFixed ? stH : midHP;
      // 腹板竖向加劲板（严格按 calc.midRibXs 在 1/3 点双道共 4 块或居中单道共 2 块，与立面图及平面图 100% 一致！）
      midXsDet.forEach(function (rxMm) {
        var rxP = ex + rxMm * s;
        addRect(sc, "STIFFENER", rxP - midTP * 0.5, yBaseTop, midTP, midDrawH, { lw: LW.MED });
      });
      var rightMostRibX = ex + midXsDet[midXsDet.length - 1] * s;
      var ribTag = midXsDet.length >= 2 ? ("中间加劲板(1/3点) -" + midStiffT + "×" + (isFixed ? num(bp.stiffH, 220) : midStiffH)) : ("中间加劲板 -" + midStiffT + "×" + midStiffH);
      addLeaderCallout(sc, rightMostRibX + midTP * 0.5, yBaseTop + midDrawH * 0.78, xColR + 6, yBaseTop + midDrawH + 4.5, 1, ribTag, { h: 1.65 });
      addPartAnchor(sc, "S9", rightMostRibX, yBaseTop + midDrawH * 0.65, xColR + 7.5, yBaseTop + midDrawH + 8.0, "中间");
      if (isFixed) {
        // 平板式刚接外伸加劲板：采用受力可靠的「切角矩形」加劲板（绝不用细尖三角形，完全对标 PKPM 图 1！）
        var cantEL = Math.max(2.0, xColL - xBaseL);
        var cantER = Math.max(2.0, xBaseR - xColR);
        var chL = Math.min(cantEL * 0.42, stH * 0.36);
        var chR = Math.min(cantER * 0.42, stH * 0.36);
        addPoly(sc, "STIFFENER", [
          [xColL, yBaseTop], [xBaseL, yBaseTop],
          [xBaseL, yBaseTop + stH - chL], [xBaseL + chL, yBaseTop + stH], [xColL, yBaseTop + stH]
        ], true, { lw: LW.MED });
        addPoly(sc, "STIFFENER", [
          [xColR, yBaseTop], [xBaseR, yBaseTop],
          [xBaseR, yBaseTop + stH - chR], [xBaseR - chR, yBaseTop + stH], [xColR, yBaseTop + stH]
        ], true, { lw: LW.MED });
        addPartAnchor(sc, "S9", xBaseL + cantEL * 0.45, yBaseTop + stH * 0.55, xBaseL - 8.5, yBaseTop + stH * 0.78, "切角矩形");
      }
    }

    // 立面仅绘螺栓孔中心线、底板开孔虚线及松动大垫板（绝不绘地脚螺栓杆与弯钩！）
    var holeRP = Math.max(0.8, holeD * 0.5 * s);
    holeXs.forEach(function (hxMm) {
      var hxP = ex + hxMm * s;
      // 孔中心轴线（略穿底板与垫板）
      addLine(sc, "AXIS", hxP, yBaseBot - 2.2, hxP, padSitY + padTP + 2.8, { lw: LW.AXIS });
      // 底板内螺栓大孔虚线
      addLine(sc, "HIDDEN", hxP - holeRP, yBaseBot, hxP - holeRP, yBaseTop, { lw: LW.AXIS });
      addLine(sc, "HIDDEN", hxP + holeRP, yBaseBot, hxP + holeRP, yBaseTop, { lw: LW.AXIS });
      // 大垫板（坐于底板/靴梁顶面）
      addRect(sc, "STIFFENER", hxP - padWP * 0.5, padSitY, padWP, padTP, { lw: LW.MED });
    });
    if (holeXs.length) {
      var rightPadX = ex + holeXs[holeXs.length - 1] * s;
      addPartAnchor(sc, "PAD", rightPadX, padSitY + padTP * 0.5, xBaseR + 8.0, padSitY + padTP + 3.0, "垫板");
    }

    // 立面底板底标高与总长尺寸
    addElevMarker(sc, xBaseL - 2, yBaseBot, "底板底", true);
    addLinearDim(sc, xBaseL, yBaseBot, xBaseR, yBaseBot, -(Math.max(8, kD + 4)), String(Lbase), { h: 2.0 });

    // ── 右半区：底板平面图 1-1（含柱H截面 + 中间加劲板 + 螺栓孔Ød0 + 大垫板 + 抗剪键虚线投影 + 完整 X/Y 孔位定位尺寸链！） ──
    var px0 = xBaseR + baseGapX;
    var py0 = box.y + Math.max(28, (box.h - bbP) * 0.5 + 4);
    var pCx = px0 + lbP * 0.5, pCy = py0 + bbP * 0.5;
    var pAxisX = pCx;
    if (isOuter) {
      if (alignModeB === "bot_center") { pAxisX = pCx; }
      else if (alignModeB === "outer_offset") { pAxisX = rep.side === "R" ? (pCx + cH * 0.5 - offMmB * s) : (pCx - cH * 0.5 + offMmB * s); }
      else { pAxisX = rep.side === "R" ? (pCx + cH * 0.5) : (pCx - cH * 0.5); }
    }

    addRect(sc, "STEEL_MAIN", px0, py0, lbP, bbP, { lw: LW.THICK });
    addLine(sc, "AXIS", px0 - 4, pCy, px0 + lbP + 4, pCy, { lw: LW.AXIS });
    addLine(sc, "AXIS", pAxisX, py0 - 4, pAxisX, py0 + bbP + 4, { lw: LW.AXIS });

    // H 型钢柱截面投影
    addRect(sc, "STEEL_MAIN", pCx - cH * 0.5, pCy - cB * 0.5, cTf, cB, { lw: LW.MED });
    addRect(sc, "STEEL_MAIN", pCx + cH * 0.5 - cTf, pCy - cB * 0.5, cTf, cB, { lw: LW.MED });
    addRect(sc, "STEEL_MAIN", pCx - cH * 0.5 + cTf, pCy - cTw * 0.5, cH - 2 * cTf, cTw, { lw: LW.MED });

    // 平面加劲板投影：靴梁板 / 平板刚接（1/3 点四块腹板中间肋 + 柱翼缘至底板边四小块延拓肋 + 外伸隔仓横向肋，100% 复刻 PKPM 图 2！）/ 铰接（腹板中间双侧加劲板）
    if (isBoot) {
      var bootTP = Math.max(0.9, num(bp.bootT, 14) * s);
      addRect(sc, "STIFFENER", px0, pCy - cB * 0.5 - bootTP, lbP, bootTP, { lw: LW.MED });
      addRect(sc, "STIFFENER", px0, pCy + cB * 0.5, lbP, bootTP, { lw: LW.MED });
    } else {
      var wingLenFull = Math.max(2.0, (bbP - cTw) * 0.5);
      var wingLenCol = Math.max(2.0, (cB - cTw) * 0.5);
      // 1) 腹板中间竖向加劲板（平板刚接按 1/3 点 midRibXs 通长至底板上下边共 4 块；铰接居中 2 块）
      midXsDet.forEach(function (rxMm) {
        var rxP = pCx + rxMm * s;
        var wLen = isFixed ? wingLenFull : wingLenCol;
        var yBotStart = isFixed ? py0 : (pCy - cB * 0.5);
        addRect(sc, "STIFFENER", rxP - midTP * 0.5, yBotStart, midTP, wLen, { lw: LW.MED });
        addRect(sc, "STIFFENER", rxP - midTP * 0.5, pCy + cTw * 0.5, midTP, wLen, { lw: LW.MED });
      });
      if (isFixed) {
        // 2) 柱左右翼缘端头到底板上下边的 4 小块延拓加劲板（PKPM 图 2 中 -14 黄色小肋，与柱翼缘共面拉通至底板边！）
        var extFlangeH = Math.max(0, (bbP - cB) * 0.5);
        if (extFlangeH > 0.8) {
          var flX0 = pCx - cH * 0.5, flX1 = pCx + cH * 0.5 - cTf;
          // 左翼缘上下延拓
          addRect(sc, "STIFFENER", flX0, py0, cTf, extFlangeH, { lw: LW.MED });
          addRect(sc, "STIFFENER", flX0, pCy + cB * 0.5, cTf, extFlangeH, { lw: LW.MED });
          // 右翼缘上下延拓
          addRect(sc, "STIFFENER", flX1, py0, cTf, extFlangeH, { lw: LW.MED });
          addRect(sc, "STIFFENER", flX1, pCy + cB * 0.5, cTf, extFlangeH, { lw: LW.MED });
          addPartAnchor(sc, "S9", flX1 + cTf * 0.5, pCy + cB * 0.5 + extFlangeH * 0.5, flX1 + 10.0, py0 + bbP + 5.5, "延拓");
        }
        // 3) 柱翼缘外侧横向隔仓切角矩形加劲板（居中于相邻螺栓孔之间）
        var stTP = Math.max(0.85, num(bp.stiffT, 14) * s);
        var outerRibYs = (calc.outerRibYs && calc.outerRibYs.length) ? calc.outerRibYs : [0];
        var leftRibW = Math.max(1.5, (pCx - cH * 0.5) - px0);
        var rightRibW = Math.max(1.5, (px0 + lbP) - (pCx + cH * 0.5));
        outerRibYs.forEach(function (ryMm) {
          var ryP = pCy + ryMm * s;
          addRect(sc, "STIFFENER", px0, ryP - stTP * 0.5, leftRibW, stTP, { lw: LW.MED });
          addRect(sc, "STIFFENER", pCx + cH * 0.5, ryP - stTP * 0.5, rightRibW, stTP, { lw: LW.MED });
        });
      }
    }

    // 抗剪键虚线投影（平面图同步绘制）
    if (bp.useShearKey) {
      var kpW = Math.max(4, num(bp.keyB, 100) * s * 0.55);
      var kpH = Math.max(6, num(bp.keyB, 160) * s * 0.8);
      addRect(sc, "HIDDEN", pCx - kpW * 0.5, pCy - kpH * 0.5, kpW, kpH, { lw: LW.AXIS });
      addLeaderCallout(sc, pCx + kpW * 0.5, pCy - kpH * 0.35, px0 + lbP + 13, py0 - 3.5, 1, "抗剪键投影", { h: 1.55, layer: "HIDDEN" });
    }

    // 螺栓大孔 (ØholeD + 十字中心线) + 大垫板方框
    var holePlanR = Math.max(1.1, holeD * 0.5 * s);
    boltHoles.forEach(function (bh) {
      var axP = pCx + bh.x * s, ayP = pCy + bh.y * s;
      addRect(sc, "STIFFENER", axP - padWP * 0.5, ayP - padWP * 0.5, padWP, padWP, { lw: LW.THIN });
      addBoltPlan(sc, axP, ayP, holePlanR, false);
    });

    // X 向完整螺栓孔定位尺寸链（第一道：边距 + 孔距 + 边距 = Lbase；第二道：总长 Lbase；若边柱偏心轴线另在顶侧标注轴线定位）
    var xStopsMm = [0];
    holeXs.forEach(function (hx) {
      var xv = Math.round(Lbase * 0.5 + hx);
      if (xv > 5 && xv < Lbase - 5 && xv > xStopsMm[xStopsMm.length - 1] + 2) { xStopsMm.push(xv); }
    });
    xStopsMm.push(Lbase);
    var xStopPts = xStopsMm.map(function (v) { return [px0 + v * s, py0]; });
    var xStopLbls = [];
    for (var ixS = 1; ixS < xStopsMm.length; ixS++) { xStopLbls.push(String(xStopsMm[ixS] - xStopsMm[ixS - 1])); }
    addDimChain(sc, xStopPts, xStopLbls, -4.6, { h: 1.85, auditTag: "base_plan_holes_x", auditTotal: Lbase });
    addLinearDim(sc, px0, py0, px0 + lbP, py0, -9.8, String(Lbase), { h: 1.95 });

    // 边柱轴线偏心定位（标在底板顶部，绝不与下方孔位链重叠！）
    var dAxisL = Math.round((pAxisX - px0) / s);
    var dAxisR = Math.round(Lbase - dAxisL);
    if (isOuter && dAxisL > 5 && dAxisR > 5) {
      addDimChain(sc, [[px0, py0 + bbP], [pAxisX, py0 + bbP], [px0 + lbP, py0 + bbP]], [String(dAxisL), String(dAxisR)], 4.2, { h: 1.8, auditTag: "base_plan_ecc", auditTotal: Lbase });
    }

    // Y 向完整螺栓孔定位尺寸链（第一道：边距 + 孔距 + 边距 = Bbase；第二道：总宽 Bbase）
    var yStopsMm = [0];
    holeYs.forEach(function (hy) {
      var yv = Math.round(Bbase * 0.5 + hy);
      if (yv > 5 && yv < Bbase - 5 && yv > yStopsMm[yStopsMm.length - 1] + 2) { yStopsMm.push(yv); }
    });
    yStopsMm.push(Bbase);
    var yStopPts = yStopsMm.map(function (v) { return [px0 + lbP, py0 + v * s]; });
    var yStopLbls = [];
    for (var iyS = 1; iyS < yStopsMm.length; iyS++) { yStopLbls.push(String(yStopsMm[iyS] - yStopsMm[iyS - 1])); }
    addDimChain(sc, yStopPts, yStopLbls, -4.6, { h: 1.85, auditTag: "base_plan_holes_y", auditTotal: Bbase });
    addLinearDim(sc, px0 + lbP, py0, px0 + lbP, py0 + bbP, -9.8, String(Bbase), { h: 1.95 });

    var topTitleY = py0 + bbP + (isOuter && dAxisL > 5 && dAxisR > 5 ? 8.8 : 3.2);
    addText(sc, "TEXT", pCx, topTitleY, "底板平面 1-1  PL-" + tBase + "×" + Bbase + "×" + Lbase, 1.95, { align: "center" });
    addText(sc, "TEXT", pCx, py0 - 14.2, boltHoles.length + "-Ø" + holeD + "螺栓孔(配M" + ancD + ") · 垫板-" + padW + "×" + padW + "×" + padT + " (地脚螺栓见基础图)", 1.75, { align: "center" });

    var styleLbl = isFixed ? (isBoot ? "靴梁式刚接" : "平板加劲刚接") : "平板铰接";
    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + styleLbl + ")", "1:" + detailScale);
  }

  // (6) J-C 吊车实腹 H 型钢牛腿 + 阶形柱 + 吊车梁 + 钢轨 + 制动连接板 共享装配绘制引擎
  //     立面图（isDetail=false）与 1:10 节点详图（isDetail=true）100% 共用同一几何绘制逻辑，绝不脱节！
  function drawCorbelAssembly(sc, opts) {
    var p = opts.p || {};
    var yCorbTop = opts.yCorbTop;
    var s = opts.s;
    var lw = opts.lw || LW;
    var isDet = !!opts.isDetail;

    var xLowL = opts.xLowL, xLowR = opts.xLowR;
    var xUpL = opts.xUpL, xUpR = opts.xUpR;
    var cTfLow = opts.cTfLow, cTfUp = opts.cTfUp;
    var isStepped = !!(p.isStepped || Math.abs((xLowR - xLowL) - (xUpR - xUpL)) > 0.35);

    var cantP = num(p.cantL, 650) * s;
    var eccP = num(p.eccMm, 450) * s;
    var hR = num(p.hRoot, 500) * s;
    var hT = num(p.hTip, 280) * s;
    var minPlate = isDet ? 0.75 : 0.20;
    var cbf = Math.max(minPlate, num(p.tfCorbel, 14) * s);
    var ribT = Math.max(minPlate, num(p.colRibT, 14) * s);
    var bearRibP = Math.max(minPlate, num(p.bearRibT, 12) * s);
    var endCapP = Math.max(minPlate, num(p.endCapT, 12) * s);
    var tieP = Math.max(minPlate, num(p.tiePlateT, 12) * s);
    var padP = Math.max(isDet ? 0.65 : 0.18, num(p.padT, 20) * s);

    // 吊车梁（20G520 / 05G514 图集尺寸）+ 钢轨断面
    var cbH = num(p.craneBeamH, 624) * s;
    var cbBt = num(p.craneBeamBt, 240) * s;
    var cbBb = num(p.craneBeamBb, 220) * s;
    var cbTw = Math.max(isDet ? 0.70 : 0.18, num(p.craneBeamTw, 10) * s);
    var cbTt = Math.max(minPlate, num(p.craneBeamTt, 14) * s);
    var cbTb = Math.max(minPlate, num(p.craneBeamTb, 14) * s);
    var rH = Math.max(isDet ? 2.6 : 0.85, num(p.railH, 120) * s);

    var yPadTop = yCorbTop + padP;
    var yCbTop = yPadTop + cbH;
    var yTieBot = yCbTop - cbTt;

    // 1. 节点详图柱身（真实区分下柱 colLow 与上柱 colUp 阶形变截面！）
    if (opts.drawColumnBody) {
      var yBot = opts.yBot, yTop = opts.yTop;
      // 下柱双线翼缘 + 底折断线
      addLine(sc, "STEEL_MAIN", xLowL, yBot, xLowL, yCorbTop, { lw: lw.THICK });
      addLine(sc, "STEEL_MAIN", xLowL + cTfLow, yBot, xLowL + cTfLow, yCorbTop - cbf, { lw: lw.MED });
      addLine(sc, "STEEL_MAIN", xLowR, yBot, xLowR, yCorbTop, { lw: lw.THICK });
      addLine(sc, "STEEL_MAIN", xLowR - cTfLow, yBot, xLowR - cTfLow, yCorbTop - cbf, { lw: lw.MED });
      addBreakLine(sc, xLowL, yBot, xLowR, yBot);
      // 上柱双线翼缘 + 顶折断线
      addLine(sc, "STEEL_MAIN", xUpL, yCorbTop, xUpL, yTop, { lw: lw.THICK });
      addLine(sc, "STEEL_MAIN", xUpL + cTfUp, yCorbTop, xUpL + cTfUp, yTop, { lw: lw.MED });
      addLine(sc, "STEEL_MAIN", xUpR, yCorbTop, xUpR, yTop, { lw: lw.THICK });
      addLine(sc, "STEEL_MAIN", xUpR - cTfUp, yCorbTop, xUpR - cTfUp, yTop, { lw: lw.MED });
      addBreakLine(sc, xUpL, yTop, xUpR, yTop);
    }

    // 2. 柱内三道水平加劲/肩梁封板（对标 PKPM 阶形柱牛腿详图！）
    // (a) 牛腿顶标高处：阶形柱设通长肩梁封顶板（覆盖下柱全宽与牛腿上翼缘平齐），等宽牛腿柱设柱腹板水平通长肋
    if (isStepped) {
      addRect(sc, "STIFFENER", xLowL, yCorbTop - cbf, xLowR - xLowL, cbf, { lw: lw.MED });
      if (isDet) {
        addPartAnchor(sc, "S9c", 0.5 * (xLowL + xLowR), yCorbTop - cbf * 0.5, xLowL - 10.5, yCorbTop + 3.5, "肩梁");
      }
    } else if (xLowR - xLowL > 2 * cTfLow + 0.4) {
      addRect(sc, "STIFFENER", xLowL + cTfLow, yCorbTop - cbf, (xLowR - xLowL) - 2 * cTfLow, ribT, { lw: lw.MED });
    }
    // (b) 下柱腹板对位下水平通长肋（严格对齐牛腿下翼缘根部）
    if (xLowR - xLowL > 2 * cTfLow + 0.4) {
      addRect(sc, "STIFFENER", xLowL + cTfLow, yCorbTop - hR, (xLowR - xLowL) - 2 * cTfLow, ribT, { lw: lw.MED });
      if (isDet) {
        addPartAnchor(sc, "S9", 0.5 * (xLowL + xLowR), yCorbTop - hR + ribT * 0.5, xLowL - 10.5, yCorbTop - hR + ribT * 0.5, "下柱腹板");
      }
    }
    // (b2) 阶形柱上柱内翼缘对位竖向传力加劲板（位于下柱腹板内，与上柱翼缘同宽严格对位，上顶肩梁封顶板底、下顶下水平加劲肋顶！）
    if (isStepped) {
      var yContBot = yCorbTop - hR + ribT;
      var yContTop = yCorbTop - cbf;
      if (yContTop > yContBot + 0.3) {
        var s9dAncX = null;
        // 检查上柱左翼缘与右翼缘：凡落在下柱两翼缘内侧者，均在其正下方设置同宽对位竖向传力加劲板（边柱 1 道、中柱左右对称 2 道！）
        if (xUpL > xLowL + cTfLow + 0.25 && xUpL + cTfUp < xLowR - cTfLow - 0.25) {
          addRect(sc, "STEEL_MAIN", xUpL, yContBot, cTfUp, yContTop - yContBot, { lw: lw.MED });
          s9dAncX = xUpL + cTfUp * 0.5;
        }
        if (xUpR < xLowR - cTfLow - 0.25 && xUpR - cTfUp > xLowL + cTfLow + 0.25) {
          addRect(sc, "STEEL_MAIN", xUpR - cTfUp, yContBot, cTfUp, yContTop - yContBot, { lw: lw.MED });
          s9dAncX = xUpR - cTfUp * 0.5;
        }
        if (isDet && s9dAncX != null) {
          addPartAnchor(sc, "S9d", s9dAncX, 0.5 * (yContBot + yContTop), 0.5 * (xLowL + xLowR) - 5.0, 0.5 * (yContBot + yContTop), "传力");
        }
      }
    }
    // (c) 上柱腹板水平加劲肋（严格对齐吊车梁上翼缘水平制动连接板！）
    if (xUpR - xUpL > 2 * cTfUp + 0.4) {
      addRect(sc, "STIFFENER", xUpL + cTfUp, yTieBot, (xUpR - xUpL) - 2 * cTfUp, tieP, { lw: lw.MED });
    }

    // 3. 逐侧绘制实腹 H 型钢牛腿（含外端封头板）+ 支承竖肋 + 支座垫板 + 吊车梁断面 + 钢轨 + 制动连接板
    var sideResults = [];
    (opts.sides || []).forEach(function (sd) {
      var dir = sd.dir >= 0 ? 1 : -1;
      var x0 = sd.xInLow;
      var x1 = x0 + dir * cantP;
      var xRail = x0 + dir * eccP;
      var slopeB = (hR - hT) / Math.max(1e-4, cantP);
      function yBotOutAt(d) { return yCorbTop - hR + d * slopeB; }
      function yBotInAt(d) { return yBotOutAt(d) + cbf; }

      // (3.1) 牛腿上翼缘（双线通长至悬臂端部 x1，端部不设封头板，对标 PKPM）
      var topXMin = Math.min(x0, x1), topW = Math.abs(x1 - x0);
      addRect(sc, "STEEL_MAIN", topXMin, yCorbTop - cbf, topW, cbf, { lw: lw.MED });

      // (3.2) 牛腿斜下翼缘（双线通长至悬臂端部 x1）
      addPoly(sc, "STEEL_MAIN", [
        [x0, yBotOutAt(0)],
        [x1, yBotOutAt(cantP)],
        [x1, yBotInAt(cantP)],
        [x0, yBotInAt(0)]
      ], true, { lw: lw.MED });

      // (3.3) 牛腿腹板端部自由边线（敞口单线，不画端部封头板！）
      addLine(sc, "STEEL_MAIN", x1, yBotInAt(cantP), x1, yCorbTop - cbf, { lw: lw.MED });

      // (3.4) 轨道中心线处轮压竖向支承加劲肋（下顶牛腿下翼缘内皮，上顶牛腿上翼缘内皮）
      var yStBot = yBotInAt(eccP);
      var yStTop = yCorbTop - cbf;
      if (yStTop > yStBot + 0.25) {
        addRect(sc, "STIFFENER", xRail - bearRibP * 0.5, yStBot, bearRibP, yStTop - yStBot, { lw: lw.MED });
      }

      // (3.5) 吊车梁支座垫板（坐于牛腿上翼缘顶面，居中对准轨道中心）
      var padW = Math.max(cbBb * 1.12, cbBb + 30 * s);
      addRect(sc, "STIFFENER", xRail - padW * 0.5, yCorbTop, padW, padP, { lw: lw.THIN });

      // (3.6) 吊车梁焊接工字断面（上翼缘 + 下翼缘 + 腹板 + 两侧端支承竖向加劲肋，对标 PKPM）
      addRect(sc, "STEEL_MAIN", xRail - cbBb * 0.5, yPadTop, cbBb, cbTb, { lw: lw.MED });
      addRect(sc, "STEEL_MAIN", xRail - cbBt * 0.5, yCbTop - cbTt, cbBt, cbTt, { lw: lw.MED });
      var cbWebH = Math.max(0.4, cbH - cbTb - cbTt);
      addRect(sc, "STEEL_MAIN", xRail - cbTw * 0.5, yPadTop + cbTb, cbTw, cbWebH, { lw: lw.MED });
      var endStOff = cbBb * 0.46;
      addLine(sc, "STIFFENER", xRail - endStOff, yPadTop + cbTb, xRail - endStOff, yCbTop - cbTt, { lw: lw.THIN });
      addLine(sc, "STIFFENER", xRail + endStOff, yPadTop + cbTb, xRail + endStOff, yCbTop - cbTt, { lw: lw.THIN });

      // (3.7) 吊车钢轨标准工字轨形断面（轨底 + 轨腰 + 轨头，坐于吊车梁上翼缘顶面）
      var rFootW = rH * 0.88, rWebW = rH * 0.22, rHeadW = rH * 0.56, rTopW = rH * 0.42;
      var yR0 = yCbTop;
      var yR1 = yR0 + rH * 0.16;
      var yR2 = yR0 + rH * 0.28;
      var yR3 = yR0 + rH * 0.62;
      var yR4 = yR0 + rH * 0.74;
      var yR5 = yR0 + rH * 0.92;
      var yR6 = yR0 + rH;
      addPoly(sc, "STEEL_MAIN", [
        [xRail - rFootW * 0.5, yR0],
        [xRail + rFootW * 0.5, yR0],
        [xRail + rFootW * 0.5, yR1],
        [xRail + rWebW * 0.5,  yR2],
        [xRail + rWebW * 0.5,  yR3],
        [xRail + rHeadW * 0.5, yR4],
        [xRail + rHeadW * 0.5, yR5],
        [xRail + rTopW * 0.5,  yR6],
        [xRail - rTopW * 0.5,  yR6],
        [xRail - rHeadW * 0.5, yR5],
        [xRail - rHeadW * 0.5, yR4],
        [xRail - rWebW * 0.5,  yR3],
        [xRail - rWebW * 0.5,  yR2],
        [xRail - rFootW * 0.5, yR1]
      ], true, { lw: lw.MED });

      // (3.8) 吊车梁上翼缘水平制动连接板 + 上柱侧连接角钢（连接上柱内翼缘至吊车梁上翼缘内侧，与上柱腹板水平肋对齐！）
      var xTieA = sd.xInUp;
      var xTieB = xRail - dir * cbBt * 0.5;
      if (dir * (xTieB - xTieA) > 0.3) {
        addRect(sc, "STIFFENER", Math.min(xTieA, xTieB), yTieBot, Math.abs(xTieB - xTieA), tieP, { lw: lw.MED });
        // 上柱内翼缘下方小连接角钢（对标 PKPM 详图）
        var angLeg = Math.min(Math.abs(xTieB - xTieA) * 0.28, Math.max(isDet ? 2.2 : 0.70, 55 * s));
        var angT = Math.max(isDet ? 0.55 : 0.16, 8 * s);
        if (angLeg > angT * 1.4) {
          addPoly(sc, "STEEL_MAIN", [
            [xTieA, yTieBot],
            [xTieA + dir * angLeg, yTieBot],
            [xTieA + dir * angLeg, yTieBot - angT],
            [xTieA + dir * angT, yTieBot - angT],
            [xTieA + dir * angT, yTieBot - angLeg],
            [xTieA, yTieBot - angLeg]
          ], true, { lw: lw.THIN });
        }
      }

      // (3.9) 轨道中心定位轴线
      addLine(sc, "AXIS", xRail, yBotOutAt(eccP) - (isDet ? 5 : 2.2), xRail, yCbTop + rH + (isDet ? 8 : 3.5), { lw: lw.AXIS });

      if (isDet && sideResults.length === 0) {
        // 为牛腿详图逐一登记每块计重板件的精确几何锚点：CF / CW / CPAD / S9(支承肋) / S9(制动板)
        addPartAnchor(sc, "CF", x0 + dir * cantP * 0.72, yBotOutAt(cantP * 0.72), x0 + dir * cantP * 0.72, yBotOutAt(cantP * 0.72) - 8.5, "翼缘");
        addPartAnchor(sc, "CW", x0 + dir * cantP * 0.30, 0.5 * (yCorbTop - cbf + yBotInAt(cantP * 0.30)), x0 + dir * cantP * 0.26, yBotOutAt(0) - 9.0, "腹板");
        addPartAnchor(sc, "CPAD", xRail + dir * padW * 0.42, yCorbTop + padP * 0.5, x1 + dir * 8.0, yCorbTop + padP + 3.5, "支承垫板");
        addPartAnchor(sc, "S9", xRail, 0.5 * (yStBot + yStTop), x1 + dir * 8.0, 0.5 * (yStBot + yStTop) - 2.0, "轮压竖向");
        if (dir * (xTieB - xTieA) > 0.3) {
          addPartAnchor(sc, "S9", 0.5 * (xTieA + xTieB), yTieBot + tieP * 0.5, 0.5 * (xTieA + xTieB), yTieBot - 7.5, "制动连接板");
        } else {
          addPartAnchor(sc, "S9", 0.5 * (xUpL + xUpR), yTieBot + tieP * 0.5, xUpL - 9.0, yTieBot + tieP * 0.5, "制动连接板");
        }
      }

      sideResults.push({
        dir: dir, x0: x0, x1: x1, xRail: xRail, xInUp: sd.xInUp,
        yPadTop: yPadTop, yCbTop: yCbTop, yRailTop: yCbTop + rH,
        yBotRoot: yCorbTop - hR, yBotTip: yCorbTop - hT
      });
    });

    return {
      yPadTop: yPadTop,
      yCbTop: yCbTop,
      yRailTop: yCbTop + rH,
      yBotRoot: yCorbTop - hR,
      yBotTip: yCorbTop - hT,
      sides: sideResults
    };
  }

  // (6b) J-C 吊车实腹 H 型钢牛腿节点大样（1:10 详图：阶形/等宽柱 + 牛腿 + 封头板 + 吊车梁 + 钢轨 + 制动连接板 + 完整尺寸链）
  function drawCorbelJointDetail(sc, group, box, s, detailScale, cfg) {
    var calc = group.calc;
    var p = calc.params || {};
    var rep = group.rep || {};
    var colSec = rep.colSec || { h: p.hLow || 600, b: 250, tw: 10, tf: 14 };
    var colUpperSec = rep.colUpperSec || colSec;
    var isMid = (rep.side === "M" || rep.corbelDir === 0);

    var hLowP = colSec.h * s;
    var hUpP = colUpperSec.h * s;
    var cTfLow = Math.max(0.85, colSec.tf * s);
    var cTfUp = Math.max(0.80, colUpperSec.tf * s);
    var cantP = num(p.cantL, 650) * s;
    var hR = num(p.hRoot, 500) * s;
    var cbH = num(p.craneBeamH, 624) * s;
    var rH = Math.max(2.6, num(p.railH, 120) * s);
    var padP = Math.max(0.65, num(p.padT, 20) * s);

    // 动态适配视口标准模数比例（GB/T 50001：1:5 / 1:10 / 1:15 / 1:20 / 1:25 / 1:30 / 1:40 / 1:50）
    var rawNeedW = isMid ? (hLowP + 2 * cantP + 68) : (hLowP + cantP + 74);
    var rawNeedH = (hR + padP + cbH + rH + 54);
    var fitK = Math.min(1.0, (box.w - 14) / Math.max(1, rawNeedW), (box.h - 16) / Math.max(1, rawNeedH));
    var showScale = snapDetailModularScale(fitK < 0.995 ? (detailScale / fitK) : detailScale);
    var sEff = 1 / showScale;
    sc.audit.detailScales.push({ code: group.code, scale: showScale });
    if (Math.abs(sEff - s) > 1e-6) {
      hLowP = colSec.h * sEff;
      hUpP = colUpperSec.h * sEff;
      cTfLow = Math.max(0.75, colSec.tf * sEff);
      cTfUp = Math.max(0.70, colUpperSec.tf * sEff);
      cantP = num(p.cantL, 650) * sEff;
      hR = num(p.hRoot, 500) * sEff;
      cbH = num(p.craneBeamH, 624) * sEff;
      rH = Math.max(2.4, num(p.railH, 120) * sEff);
      padP = Math.max(0.60, num(p.padT, 20) * sEff);
    }

    var yBot = box.y + 18;
    var yTop = box.y + box.h - 14;
    var yCorbTop = Math.max(yBot + hR + 13, Math.min(yTop - padP - cbH - rH - 11, yBot + (yTop - yBot) * 0.44));

    var xLowL, xLowR, xUpL, xUpR, activeSides;
    if (isMid) {
      var cxM = box.x + box.w * 0.5;
      xLowL = cxM - hLowP * 0.5; xLowR = cxM + hLowP * 0.5;
      xUpL = cxM - hUpP * 0.5;   xUpR = cxM + hUpP * 0.5;
      var cbMetaD = rep.corbelMeta || {};
      activeSides = [];
      if (cbMetaD.hasLeft !== false) { activeSides.push({ dir: -1, xInLow: xLowL, xInUp: xUpL }); }
      if (cbMetaD.hasRight !== false) { activeSides.push({ dir: +1, xInLow: xLowR, xInUp: xUpR }); }
      if (!activeSides.length) {
        activeSides.push({ dir: -1, xInLow: xLowL, xInUp: xUpL });
        activeSides.push({ dir: +1, xInLow: xLowR, xInUp: xUpR });
      }
    } else {
      var totSpanW = hLowP + cantP;
      xLowL = box.x + Math.max(30, (box.w - totSpanW) * 0.48);
      xLowR = xLowL + hLowP;
      xUpL = xLowL;
      xUpR = xUpL + hUpP;
      activeSides = [{ dir: +1, xInLow: xLowR, xInUp: xUpR }];
    }

    var asm = drawCorbelAssembly(sc, {
      p: p,
      yCorbTop: yCorbTop,
      s: sEff,
      lw: LW,
      isDetail: true,
      drawColumnBody: true,
      xLowL: xLowL, xLowR: xLowR,
      xUpL: xUpL, xUpR: xUpR,
      cTfLow: cTfLow, cTfUp: cTfUp,
      yBot: yBot, yTop: yTop,
      sides: activeSides
    });

    // 标高与尺寸标注（完全对标 PKPM 牛腿/阶形柱详图：540|200、上柱至轨中690、550、280、吊车梁高与标高！
    //   注意：addLinearDim 由下向上标注时，正偏移向左、负偏移向右，确保所有尺寸线严格落在构件外侧零重叠！）
    var mainSide = asm.sides[asm.sides.length - 1];
    if (mainSide) {
      var d = mainSide.dir;
      var x0 = mainSide.x0, x1 = mainSide.x1, xRail = mainSide.xRail, xInUp = mainSide.xInUp;
      // 1. 下方串联水平尺寸：下柱内皮→轨中 eccMm + 轨中→封头板 tipExtMm
      var yDimBot = asm.yBotRoot - 2.5;
      addLinearDim(sc, Math.min(x0, xRail), yDimBot, Math.max(x0, xRail), yDimBot, -4.5, String(p.eccMm), { h: 1.9 });
      addLinearDim(sc, Math.min(xRail, x1), yDimBot, Math.max(xRail, x1), yDimBot, -4.5, String(p.tipExtMm || (p.cantL - p.eccMm)), { h: 1.9 });

      // 2. 上方水平定位：柱定位轴线 → 吊车梁中心线（随边柱轴线定位方式：外柱皮 / 柱脚中心 / 距离外柱皮xx）
      var alignModeC = (cfg && cfg.colAlignMode) || "outer_flush";
      var offMmC = (alignModeC === "outer_offset") ? Math.max(0, num(cfg && cfg.colOuterOffsetMm, 0)) : 0;
      var xAxisRefD = isMid
        ? (0.5 * (xLowL + xLowR))
        : (alignModeC === "bot_center" ? (0.5 * (xLowL + xLowR)) : (xLowL + offMmC * sEff));
      var axisToRailMm = isMid
        ? Math.round((p.hLow || 600) * 0.5 + (p.eccMm || 450))
        : (alignModeC === "bot_center"
          ? Math.round((p.hLow || 600) * 0.5 + (p.eccMm || 450))
          : Math.round((p.hLow || 600) - offMmC + (p.eccMm || 450)));
      addLinearDim(sc, Math.min(xAxisRefD, xRail), asm.yRailTop, Math.max(xAxisRefD, xRail), asm.yRailTop, 5.2, String(axisToRailMm), { h: 1.9 });
      if (!isMid) {
        addLine(sc, "AXIS", xAxisRefD, yBot - 3, xAxisRefD, asm.yRailTop + 7.5, { lw: LW.AXIS });
      } else {
        addLine(sc, "AXIS", xAxisRefD, yBot - 3, xAxisRefD, yTop + 4, { lw: LW.AXIS });
      }

      // 3. 右侧外置竖向尺寸：端部高度 hTip + 吊车梁高度 H + 钢轨高度（负偏移严格向右出图外侧！）
      var outOffR = d > 0 ? -7.0 : 7.0;
      addLinearDim(sc, x1, asm.yBotTip, x1, yCorbTop, outOffR, String(p.hTip), { h: 1.9 });
      addLinearDim(sc, x1, asm.yPadTop, x1, asm.yCbTop, outOffR, "H=" + String(p.craneBeamH), { h: 1.9 });
      if (rH >= 2.2) {
        addLinearDim(sc, x1, asm.yCbTop, x1, asm.yRailTop, outOffR, String(p.railH), { h: 1.8 });
      }
    }

    // 4. 左侧外置牛腿根部高度 hRoot + 牛腿顶标高 + 轨顶标高（对标 PKPM）
    var zCorbM = p.corbelTopZMm > 0 ? (p.corbelTopZMm / 1000) : null;
    var zRailM = zCorbM != null ? ((p.corbelTopZMm + num(p.padT, 20) + num(p.craneBeamH, 624) + num(p.railH, 120)) / 1000) : null;
    if (isMid) {
      var xLeftCap = xLowL - cantP;
      addLinearDim(sc, xLeftCap, asm.yBotRoot, xLeftCap, yCorbTop, 7.0, String(p.hRoot), { h: 1.9 });
      if (zCorbM != null) {
        addElevMarker(sc, xLeftCap - 2.5, yCorbTop, "+" + fx(zCorbM, 3) + " (牛腿顶)", true);
        addElevMarker(sc, xLeftCap - 2.5, asm.yRailTop, "+" + fx(zRailM, 3) + " (轨顶)", true);
      }
    } else {
      addLinearDim(sc, xLowL, asm.yBotRoot, xLowL, yCorbTop, 7.0, String(p.hRoot), { h: 1.9 });
      if (zCorbM != null) {
        addElevMarker(sc, xLowL - 11.5, yCorbTop, "+" + fx(zCorbM, 3) + " (牛腿顶)", true);
        addElevMarker(sc, xLowL - 11.5, asm.yRailTop, "+" + fx(zRailM, 3) + " (轨顶)", true);
      }
    }

    // 5. 顶部简洁工程说明（纯 TEXT 图层，绝不画橙色荷载箭头或 WELD_SYM！）
    var beamNote = "吊车梁 H" + p.craneBeamH + "×" + (p.craneBeamBt || 240) + "×" + (p.craneBeamTw || 10) + "×" + (p.craneBeamTt || 14) +
      (p.craneAtlasRef ? (" (" + p.craneAtlasRef + "估算)") : "") + "  轨高" + p.railH + "  Dmax=" + fx(p.Dmax, 0) + "kN";
    addText(sc, "TEXT", box.x + box.w * 0.5, box.y + box.h - 4.8, beamNote, 1.85, { align: "center" });

    var subLbl = (p.isStepped ? "阶形柱" : "牛腿柱") + (isMid ? "·中柱双侧" : "");
    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + subLbl + ")", "1:" + showScale);
  }

  // 节点大样路由分发（sectionOnly=true 用于图纸剖面详图页，避免与立面图原位节点重复；false 用于弹窗实时双视图精调）
  function estimateJointPaperSize(group, s, sectionOnly) {
    var calc = group.calc;
    if (group.kind === "ZJ") {
      var lb = num(calc.params.Lbase, 560), bb = num(calc.params.Bbase, 360);
      return { w: Math.max(150, lb * s * 2.6 + 48), h: Math.max(105, Math.max(bb, 680) * s + 52) };
    }
    if (group.kind === "J-C") {
      var cbHC = num(calc.params.craneBeamH, 624);
      var railHC = num(calc.params.railH, 120);
      var isMidC = (group.rep && (group.rep.side === "M" || group.rep.corbelDir === 0));
      var wC = isMidC
        ? Math.max(175, (num(calc.params.cantL, 650) * 2 + num(calc.params.hLow, 600)) * s + 54)
        : Math.max(165, (num(calc.params.cantL, 650) + num(calc.params.hLow, 600)) * s + 64);
      var hC = Math.max(135, (num(calc.params.hRoot, 500) + cbHC + railHC + 160) * s + 44);
      return { w: wC, h: hC };
    }
    if (group.kind === "J-M" && calc.isRocker) {
      if (sectionOnly) {
        return { w: Math.max(95, num(calc.params.capB, 260) * s + 44), h: Math.max(95, num(calc.params.capL, 420) * s + 44) };
      }
      return { w: Math.max(150, 950 * s + 46), h: Math.max(105, 850 * s + 44) };
    }
    var lep = calc.layout ? calc.layout.Lep : 650;
    var bep = calc.params ? num(calc.params.Bep, 240) : 240;
    if (sectionOnly) {
      if (calc.isHorizontal) {
        return { w: Math.max(120, lep * s + 46), h: Math.max(85, bep * s + 52) };
      }
      if (group.kind === "J-E" || group.kind === "J-M") {
        var colH = (group.rep && group.rep.colSec) ? group.rep.colSec.h : 550;
        return { w: Math.max(145, (bep + colH + 160) * s + 52), h: Math.max(115, lep * s + 42) };
      }
      return { w: Math.max(95, bep * s + 46), h: Math.max(110, lep * s + 42) };
    }
    var lColExt = (calc.lowerZone && calc.lowerZone.L_col_ext) ? calc.lowerZone.L_col_ext : 60;
    if (group.kind === "J-E") {
      var bbNeedH = (bep + 180) * s + 20;
      return {
        w: Math.max(195, ((bep + 1280) * s) + 60),
        h: Math.max(145, Math.max((lep + lColExt + 180) * s + 44, lep * s + bbNeedH + 34))
      };
    }
    var multW = (group.kind === "J-M" || group.kind === "J-R" || group.kind === "J-S") ? 1.15 : 1.0;
    return {
      w: Math.max(165, ((bep + 1050 * multW) * s) + 46),
      h: Math.max(110, lep * s + 52)
    };
  }

  // 图纸剖面详图单元格（立面图已原位绘出节点本体，此处专精呈现 1:10 清晰剖面图：A-A 端板钻孔剖视 / B-B 柱节点域水平剖面 / A-A 水平端板俯视）
  function drawJointSectionOnlyCell(sc, group, box, s, detailScale, cfg) {
    var calc = group.calc;
    var p = calc.params || {};
    var ly = calc.layout || null;
    var rep = group.rep || {};

    if (group.kind === "ZJ") {
      drawBaseJointDetail(sc, group, box, s, detailScale, cfg);
      return;
    }
    if (group.kind === "J-C") {
      drawCorbelJointDetail(sc, group, box, s, detailScale);
      return;
    }
    if (group.kind === "J-M" && calc.isRocker) {
      var pw = p.capB * s, ph = p.capL * s;
      var px0 = box.x + (box.w - pw) * 0.5;
      var py0 = box.y + Math.max(18, (box.h - ph) * 0.5 + 2);
      addRect(sc, "STEEL_MAIN", px0, py0, pw, ph, { lw: LW.THICK });
      addLine(sc, "AXIS", px0 - 3, py0 + ph * 0.5, px0 + pw + 3, py0 + ph * 0.5, { lw: LW.AXIS });
      addLine(sc, "AXIS", px0 + pw * 0.5, py0 - 3, px0 + pw * 0.5, py0 + ph + 3, { lw: LW.AXIS });
      var bOffX = pw * 0.28, bOffY = ph * 0.26;
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(function (q) {
        addBoltPlan(sc, px0 + pw * 0.5 + q[0] * bOffX, py0 + ph * 0.5 + q[1] * bOffY, Math.max(0.9, p.boltD * 0.5 * s), true);
      });
      addLinearDim(sc, px0, py0, px0 + pw, py0, -5, String(p.capB), { h: 2.0 });
      addLinearDim(sc, px0 + pw, py0, px0 + pw, py0 + ph, -5, String(p.capL), { h: 2.0 });
      addText(sc, "TEXT", px0 + pw * 0.5, py0 + ph + 3.2, "柱顶封头板平面 (" + p.nBolts + "M" + p.boltD + ")", 2.0, { align: "center" });
      addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (剖面)", "1:" + detailScale);
      return;
    }

    if (calc.isHorizontal && ly) {
      // ── 平接节点（边柱 J-E / 中柱 J-M）：居中绘制横向 A-A 水平端板俯视剖面 ──
      var colSecH = rep.colSec || { h: 500, b: 220, tw: 8, tf: 12 };
      var xS5Mm = null;
      if (p.useS5Actual) {
        var tIn = ly.rows.filter(function (r) { return r.group === "topIn"; });
        var bIn = ly.rows.filter(function (r) { return r.group === "botIn"; });
        if (tIn.length && bIn.length) {
          var minT = Math.min.apply(null, tIn.map(function (r) { return r.y; }));
          var maxB = Math.max.apply(null, bIn.map(function (r) { return r.y; }));
          if (minT - maxB >= 90) { xS5Mm = 0.5 * (minT + maxB); }
        }
      }
      var fwH = ly.Lep * s, fhH = p.Bep * s;
      var pxH = box.x + Math.max(12, (box.w - fwH - 12) * 0.5);
      var pyH = box.y + Math.max(24, (box.h - fhH) * 0.5 + 2);
      drawHorizontalEndplatePlanView(sc, calc, pxH, pyH, s, "A-A 水平端板俯视", { colSec: colSecH, xS5Mm: xS5Mm });
      var slLH = num(rep.slopeL, 0), slRH = num(rep.slopeR, 0);
      var hSub = (group.kind === "J-M")
        ? ((slLH < -0.005 && slRH > 0.005) ? "屋谷·端板平接" : ((slLH > 0.005 && slRH < -0.005) ? "屋脊·端板平接" : "端板平接"))
        : "端板平接";
      addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + hSub + ")", "1:" + detailScale);
      return;
    }

    if ((group.kind === "J-E" || group.kind === "J-M") && ly) {
      // ── 竖接节点（边柱 J-E / 中柱 J-M）：左侧 A-A 端板钻孔剖视 + 右侧 B-B 柱节点域水平剖面 ──
      var colSecV = rep.colSec || { h: 550, b: 220, tw: 8, tf: 12 };
      var bmSecV = rep.beamSec || rep.beamLSec || { h: 550, b: 220, tw: 8, tf: 12 };
      var epHV = ly.Lep * s, fwV = p.Bep * s;
      var bbW = colSecV.h * s + Math.max(1.2, p.tep * s) + 22;
      var gapV = Math.max(18, Math.min(26, box.w * 0.08));
      var totW = fwV + 22 + gapV + bbW;
      var aaX = box.x + Math.max(14, (box.w - totW) * 0.5 + 8);
      var aaY = box.y + Math.max(22, (box.h - epHV) * 0.5 + 2);
      drawEndplateFrontView(sc, calc, aaX, aaY, s, "A-A 端板钻孔剖视", { beamSec: bmSecV });

      var bbX = aaX + fwV + 14 + gapV;
      var bbH = Math.max(colSecV.b, p.Bep) * s;
      var bbY = box.y + Math.max(22, (box.h - bbH) * 0.5 + 2);
      drawPanelZoneSectionBB(sc, calc, colSecV, bbX, bbY, s);

      if (group.kind === "J-E") {
        sc.audit.eaveChecks.push({ code: group.code, epTopY: aaY + epHV, colInnerTopY: aaY + epHV });
      }
      var rawCapS = p.eaveCapMode || (cfg && cfg.eaveCapMode) || "standard_top_ext";
      var vSub = group.kind === "J-E"
        ? ((rawCapS === "flush_top" || rawCapS === "flush_roof") ? "竖接·屋面齐平剖面" : "竖接·剖面大样")
        : "双侧竖接·剖面大样";
      addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + vSub + ")", "1:" + detailScale);
      return;
    }

    // ── 屋脊拼接 J-R / 分段拼接 J-S：居中绘制 A-A 端板钻孔剖视 ──
    if (ly) {
      var bmSecS = rep.beamLSec || rep.beamSec || { h: 420, b: 220, tw: 8, tf: 12 };
      var epHS = ly.Lep * s, fwS = p.Bep * s;
      var aaXS = box.x + (box.w - fwS) * 0.5;
      var aaYS = box.y + Math.max(22, (box.h - epHS) * 0.5 + 2);
      drawEndplateFrontView(sc, calc, aaXS, aaYS, s, "A-A 端板钻孔剖视", { beamSec: bmSecS });
      addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (剖面)", "1:" + detailScale);
    }
  }

  function drawJointDetailCell(sc, group, box, s, detailScale, cfg, opts) {
    addRect(sc, "TABLE", box.x, box.y, box.w, box.h, { lw: LW.THIN });
    sc.hitBoxes.push({ x: box.x, y: box.y, w: box.w, h: box.h, groupCode: group.code });
    if (!group || !group.calc) { return; }

    // 纯净施工图面：不在 CAD 图框内输出软件 UI 状态串 (✔ η=...)，仅保留右上角工地套数标注
    if (group.count > 1) {
      addText(sc, "TEXT", box.x + box.w - 3.5, box.y + box.h - 4.5, "共" + group.count + "处", 1.9, { align: "right" });
    }

    if (opts && opts.sectionOnly) {
      drawJointSectionOnlyCell(sc, group, box, s, detailScale, cfg);
      return;
    }

    if (group.kind === "ZJ") {
      drawBaseJointDetail(sc, group, box, s, detailScale, cfg);
    } else if (group.kind === "J-C") {
      drawCorbelJointDetail(sc, group, box, s, detailScale, cfg);
    } else if (group.kind === "J-M" && group.calc.isRocker) {
      drawRockerJointDetail(sc, group, box, s, detailScale);
    } else if (group.kind === "J-M") {
      drawMidColJointDetail(sc, group, box, s, detailScale, cfg);
    } else if (group.kind === "J-R" || group.kind === "J-S") {
      drawBeamSpliceDetail(sc, group, box, s, detailScale, cfg);
    } else {
      drawEaveJointDetail(sc, group, box, s, detailScale, cfg);
    }
  }

  // =========================================================================
  // 7. 紧凑型材料复核表（专供「02 材料复核图」右侧 ≤1/4~1/5 宽度排布，每行可点击弹出拆分图与重量校核对话框）
  // =========================================================================
  function drawMaterialReviewTable(sc, result, box) {
    var bom = result.bom || {};
    var reviewRows = (bom.reviewRows && bom.reviewRows.length) ? bom.reviewRows : [];
    addText(sc, "TEXT", box.x + 1.2, box.y + box.h - 4.5, result.frameTag + " 材料复核索引表 (kg)", 3.2);
    addText(sc, "DIM", box.x + box.w - 1.2, box.y + box.h - 4.5, "单击高亮/双击核对", TEXT_STD_H, { align: "right" });
    var yTop = box.y + box.h - 8.5;
    var availH = Math.max(40, yTop - box.y - 2);
    var nRows = Math.max(1, reviewRows.length);
    // 动态行高，按 3.0mm 标准字高（DXF 300 高）完整展示 100% 全部构件、节点、加劲肋与螺栓
    var rowH = Math.max(4.8, Math.min(8.2, availH / (nRows + 1)));
    var fontH = TEXT_STD_H;
    var tblH = (nRows + 1) * rowH;

    // 4 列紧凑比例（适配 1/5 ~ 1/4 图幅窄宽度：编号 25% | 数量 19% | 单重 23% | 合重(kg) 33%）
    var cols = [
      { title: "编号", w: box.w * 0.25, align: "left" },
      { title: "数量", w: box.w * 0.19, align: "center" },
      { title: "单重", w: box.w * 0.23, align: "right" },
      { title: "合重(kg)", w: box.w * 0.33, align: "right" }
    ];
    addRect(sc, "TABLE", box.x, yTop - tblH, box.w, tblH, { lw: LW.MED });

    var cx = box.x;
    var hdrY = yTop - rowH + (rowH - fontH) * 0.42;
    cols.forEach(function (c, i) {
      if (i > 0) { addLine(sc, "TABLE", cx, yTop, cx, yTop - tblH, { lw: LW.THIN }); }
      var tx = c.align === "center" ? (cx + c.w * 0.5) : (c.align === "right" ? (cx + c.w - 1.3) : (cx + 1.3));
      addText(sc, "TEXT", tx, hdrY, c.title, fontH, { align: c.align });
      cx += c.w;
    });
    addLine(sc, "TABLE", box.x, yTop - rowH, box.x + box.w, yTop - rowH, { lw: LW.MED });

    reviewRows.forEach(function (r, idx) {
      var ry = yTop - (idx + 2) * rowH;
      var isSum = (r.kind === "subtotal" || r.kind === "total");
      var isJoint = (r.kind === "joint");
      addLine(sc, "TABLE", box.x, ry, box.x + box.w, ry, { lw: isSum ? LW.MED : LW.THIN });
      var ty = ry + (rowH - fontH) * 0.42;
      var txtLayer = r.kind === "total" ? "STEEL_MAIN" : (isJoint ? "STIFFENER" : (r.kind === "bolt" || r.kind === "anchor" ? "BOLT" : "TEXT"));
      var vals = [
        r.idxCol != null ? r.idxCol : (r.codeCol || ""),
        r.qtyCol != null ? r.qtyCol : "",
        r.unitCol != null ? r.unitCol : "—",
        r.shortTotalCol != null ? r.shortTotalCol : (r.totalCol != null ? r.totalCol : (r.weightCol || ""))
      ];
      var xCur = box.x;
      cols.forEach(function (c, ci) {
        var tx = c.align === "center" ? (xCur + c.w * 0.5) : (c.align === "right" ? (xCur + c.w - 1.3) : (xCur + 1.3));
        addText(sc, txtLayer, tx, ty, vals[ci], fontH, { align: c.align });
        xCur += c.w;
      });
      // 每行注册可点击热区，单击弹出板件拆分图与手动校核重量对话框
      if (r.key) {
        sc.hitBoxes.push({
          x: box.x,
          y: ry,
          w: box.w,
          h: rowH,
          bomKey: r.key,
          bomIdx: idx,
          label: r.idxCol || r.key
        });
      }
    });

    sc.audit.materialReviewRowCount = reviewRows.length;
    sc.audit.materialReviewTableW = Math.round(box.w * 10) / 10;
  }

  function drawBomTable(sc, result, box) {
    var rows = (result.bom && result.bom.rows) || [];
    addText(sc, "TEXT", box.x + 2, box.y + box.h - 4, result.frameTag + " 主构件与主节点材料汇总简表", 2.8);
    var yTop = box.y + box.h - 7.5;
    var rowH = 5.4;
    var cols = [
      { title: "分类", w: box.w * 0.16 },
      { title: "规格型号", w: box.w * 0.42 },
      { title: "材质", w: box.w * 0.14 },
      { title: "数量", w: box.w * 0.12 },
      { title: "重量(kg)", w: box.w * 0.16 }
    ];
    var maxRows = Math.max(3, Math.floor((yTop - box.y - 6) / rowH) - 1);
    var showRows = rows.slice(0, maxRows);
    var tblH = (showRows.length + 2) * rowH;
    addRect(sc, "TABLE", box.x, yTop - tblH, box.w, tblH, { lw: LW.MED });

    var cx = box.x;
    cols.forEach(function (c, i) {
      if (i > 0) { addLine(sc, "TABLE", cx, yTop, cx, yTop - tblH, { lw: LW.THIN }); }
      addText(sc, "TEXT", cx + 2, yTop - rowH + 1.6, c.title, 2.0);
      cx += c.w;
    });
    addLine(sc, "TABLE", box.x, yTop - rowH, box.x + box.w, yTop - rowH, { lw: LW.MED });

    showRows.forEach(function (r, idx) {
      var ry = yTop - (idx + 2) * rowH;
      addLine(sc, "TABLE", box.x, ry, box.x + box.w, ry, { lw: LW.THIN });
      var vals = [r.cat, r.spec, r.mat, r.qty + r.unit, r.weightKg > 0 ? fx(r.weightKg, 1) : "—"];
      var xCur = box.x;
      cols.forEach(function (c, ci) {
        addText(sc, "TEXT", xCur + 2, ry + 1.6, vals[ci], 1.85);
        xCur += c.w;
      });
    });

    var yTot = yTop - tblH;
    addText(sc, "TEXT", box.x + 2, yTot + 1.6, "本榀主刚架及节点板件理论钢重合计：" + fx(result.bom.totalSteelKg, 1) + " kg", 2.0);
  }

  function drawDesignNotes(sc, result, box) {
    addText(sc, "TEXT", box.x + 2, box.y + box.h - 4, "门式刚架设计总说明（单榀施工图深度）", 2.8);
    addRect(sc, "TABLE", box.x, box.y, box.w, box.h - 6.5, { lw: LW.THIN });
    var cfg = result.config;
    var alignTxt = cfg.colAlignMode === "bot_center" ? "柱底中心对齐轴线（外皮铅垂）" : (cfg.colAlignMode === "outer_offset" ? ("边柱外皮外偏轴线 " + cfg.colOuterOffsetMm + "mm") : "边柱外翼缘外皮压定位轴线");
    var weldGradeStr = cfg.weldGrade === "grade1" ? "一级（100%UT）" : "二级（20%UT）";
    var lines = [
      "1. 本图为单榀二维门式刚架设计详图，依据 GB 51022-2015、GB 50017-2017、JGJ 82-2011、23G518-1 编制。",
      "2. 定位基准：" + alignTxt + "；屋面斜梁及柱顶斜封板顶皮全跨共线平齐，标高均指钢梁顶皮/柱底板顶面。",
      "3. 主刚架及节点板材采用 " + cfg.steelGrade + "，冲击韧性满足现行国标；高强螺栓采用 " + cfg.boltGrade + " 扭剪型/大六角头（" + (cfg.boltWorkType === "bearing" ? "承压型" : ("摩擦型 μ=" + cfg.muFriction)) + "）。",
      "4. 焊缝统一要求（图面不逐一绘焊缝符号）：梁上下翼缘与端板、柱顶斜封板及下水平肋与柱翼缘/端板、柱侧厚端板与原柱内翼缘对接均采用全熔透坡口焊缝（" + weldGradeStr + "，不等厚对接处按 1:2.5 削斜）。",
      "5. 梁腹板与端板、外伸对称小三角肋、内排横肋、斜加劲肋与腹板及柱脚均采用双面角焊缝（hf 取较薄板厚 0.7 倍且 ≥6~8mm）；加劲肋腹板根部统一切角 20×20mm；若设安装定位托块则三面围焊 hf=6、顶面不焊。",
      "6. 柱脚底板下方预留 50mm 无收缩细石混凝土二次灌浆层，锚栓设双螺母及 -80×80×20 大垫板，地坪以下做混凝土包裹保护。"
    ];
    var y = box.y + box.h - 11.5;
    var step = Math.min(5.6, (box.h - 10) / lines.length);
    lines.forEach(function (ln) {
      addText(sc, "TEXT", box.x + 3, y, ln, 1.9);
      y -= step;
    });
  }

  // =========================================================================
  // 8. 真比例双图总控排版（01 设计图：上立面占≥50%高度且符合模数比例 + 下全套模数比例节点详图，无设计说明；
  //                        02 材料复核图：左立面占≥3/4宽度居中最大化填满 + 右侧≤1/4~1/5窄表可点击弹出拆分校核）
  // =========================================================================
  function chooseTrueDetailScale(groups, availW, availH, reqScale, sectionOnly) {
    var startScale = snapDetailModularScale(reqScale || 10);
    var candidates = DETAIL_MOD_SCALES.filter(function (v) { return v >= startScale; });
    if (!candidates.length) { candidates = DETAIL_MOD_SCALES.slice(); }
    var n = Math.max(1, groups.length);
    for (var ci = 0; ci < candidates.length; ci++) {
      var scDen = candidates[ci];
      var s = 1 / scDen;
      var maxCellW = 0, maxCellH = 0;
      groups.forEach(function (g) {
        var sz = estimateJointPaperSize(g, s, sectionOnly);
        if (sz.w > maxCellW) { maxCellW = sz.w; }
        if (sz.h > maxCellH) { maxCellH = sz.h; }
      });
      var cols = Math.max(1, Math.floor((availW + 6) / (maxCellW + 6)));
      var rows = Math.ceil(n / cols);
      if (rows * maxCellH + (rows - 1) * 6 <= availH + 4) {
        return { detailScale: scDen, cols: cols, rows: rows };
      }
    }
    var fallbackCols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(n * 1.4))));
    if (n <= 3) { fallbackCols = n; }
    else if (n <= 6) { fallbackCols = 3; }
    return { detailScale: candidates[candidates.length - 1], cols: fallbackCols, rows: Math.ceil(n / fallbackCols) };
  }

  function buildPortalDetailScene(result, opts) {
    var cfg = Object.assign({}, result.config || {}, opts || {});
    var rawSheet = cfg.activeSheet || "design";
    var isMaterialSheet = (rawSheet === "material" || rawSheet === "bom");
    var activeSheet = isMaterialSheet ? "material" : "design";
    var groups = result.groups || [];
    var reqDetailScale = snapDetailModularScale(Number(cfg.detailScale || 10));
    var sheetKey = cfg.sheetSize || "A1";

    // 设计图（上立面≥50%高度 + 下完整节点大样）：若标准 A1 下节点无法以 ≤1:15 模数比例舒展排布，自动升级为 A0
    if (!isMaterialSheet && groups.length > 0 && sheetKey === "A1") {
      var shA1 = SHEETS.A1;
      var wA1 = shA1.w - shA1.bindLeft - shA1.margin - 8;
      var hA1 = shA1.h - shA1.margin * 2 - 8;
      var elevHA1 = Math.max(hA1 * 0.52, shA1.h * 0.50);
      var detHA1 = hA1 - elevHA1 - 6 - 38 - 4;
      var testFit = chooseTrueDetailScale(groups, wA1, detHA1, reqDetailScale, false);
      if (groups.length > 4 || testFit.detailScale > 15) {
        sheetKey = "A0";
      }
    }

    var sc = createScene(sheetKey, cfg.theme || "dark", {
      isSheet: true,
      layoutMode: "two_sheet",
      activeSheet: activeSheet,
      frameTag: result.frameTag
    });

    var innerX = sc.bindLeft + 4;
    var innerY = sc.margin + 4;
    var innerW = sc.width - sc.bindLeft - sc.margin - 8;
    var innerH = sc.height - sc.margin * 2 - 8;
    var titleReserveH = 42;

    if (isMaterialSheet) {
      // ── 02 材料复核图：右侧材料复核表 ≤ 1/5~1/4 宽，左侧立面图 ≥ 3/4 宽居中最大化填满（不受模数限制） ──
      var tblW = Math.max(136, Math.min(205, innerW * 0.215));
      if (tblW > sc.width * 0.24) { tblW = Math.floor(sc.width * 0.23); }
      drawBorderAndTitleBlock(sc, result, "门式刚架材料复核图", "S-" + result.frameTag + "-02", { maxTbW: tblW });
      var elevW = innerW - tblW - 6;
      if (cfg.showElev !== false) {
        drawFrameElevation(sc, result, { x: innerX, y: innerY, w: elevW, h: innerH }, cfg, { isMaterialReview: true });
      }
      var tblBoxY = innerY + titleReserveH + 4;
      var tblBoxH = innerH - titleReserveH - 4;
      drawMaterialReviewTable(sc, result, { x: innerX + elevW + 6, y: tblBoxY, w: tblW, h: tblBoxH });
      sc.audit.actualDetailScale = reqDetailScale;
      return sc;
    }

    // ── 01 设计图：上方刚架立面图（至少占图幅一半高度，模数比例填满）+ 下方全套主节点详图（模数比例） ──
    drawBorderAndTitleBlock(sc, result, "门式刚架设计详图（立面及主节点设计详图）", "S-" + result.frameTag + "-01");
    var showElev = cfg.showElev !== false;
    var showDet = cfg.showDetails !== false && groups.length > 0;
    var gapY = 6;
    var elevH = showElev ? (showDet ? Math.min(innerH * 0.56, Math.max(sc.height * 0.50, innerH * 0.52)) : (innerH - titleReserveH - 4)) : 0;

    if (showElev) {
      drawFrameElevation(sc, result, { x: innerX, y: innerY + innerH - elevH, w: innerW, h: elevH }, cfg, { isMaterialReview: false });
    }

    if (showDet) {
      var detTopY = showElev ? (innerY + innerH - elevH - gapY) : (innerY + innerH);
      var detBotY = innerY + titleReserveH + 4;
      var detAvailH = Math.max(120, detTopY - detBotY);
      var fitD = chooseTrueDetailScale(groups, innerW, detAvailH, reqDetailScale, false);
      sc.audit.actualDetailScale = fitD.detailScale;
      var sDet = 1 / fitD.detailScale;
      var gapC = 6;

      // 按行排布，同一行内按节点自然需求宽度按比例分配宽幅（J-E / J-M / ZJ 宽大，J-R / J-S 紧凑，排布美观均衡！）
      var nRows = fitD.rows;
      var nCols = fitD.cols;
      var cellH = (detAvailH - (nRows - 1) * gapC) / nRows;
      for (var r = 0; r < nRows; r++) {
        var rowGroups = groups.slice(r * nCols, (r + 1) * nCols);
        if (!rowGroups.length) { continue; }
        var rowEstWs = rowGroups.map(function (g) { return estimateJointPaperSize(g, sDet, false).w; });
        var sumEstW = rowEstWs.reduce(function (a, b) { return a + b; }, 0) || 1;
        // 末行不满列时按 nCols 等比保留合理单元宽，避免单格拉得过扁
        var rowTargetW = (rowGroups.length < nCols)
          ? Math.min(innerW, Math.max(sumEstW * 1.08, (innerW - (nCols - 1) * gapC) * (rowGroups.length / nCols) + (rowGroups.length - 1) * gapC))
          : innerW;
        var availRowW = rowTargetW - (rowGroups.length - 1) * gapC;
        var curX = innerX;
        var by = detTopY - (r + 1) * cellH - r * gapC;
        rowGroups.forEach(function (g, ci) {
          var cw = availRowW * (rowEstWs[ci] / sumEstW);
          drawJointDetailCell(sc, g, { x: curX, y: by, w: cw, h: cellH }, sDet, fitD.detailScale, cfg, { sectionOnly: false });
          curX += cw + gapC;
        });
      }
    } else {
      sc.audit.actualDetailScale = reqDetailScale;
    }
    return sc;
  }

  // 构建单节点弹窗实时预览小场景（< 15ms 联动，确保主立面 + A-A + B-B 全部舒展无重叠）
  function buildSingleJointPreviewScene(group, cfg) {
    var sc = createScene("A2", (cfg && cfg.theme) || "dark");
    sc.width = 264;
    sc.height = 196;
    sc.margin = 4;
    sc.bindLeft = 4;
    var fit = chooseTrueDetailScale([group], 256, 188, (cfg && cfg.detailScale) || 10);
    sc.audit.actualDetailScale = fit.detailScale;
    drawJointDetailCell(sc, group, { x: 4, y: 4, w: 256, h: 188 }, 1 / fit.detailScale, fit.detailScale, cfg || {});
    return sc;
  }

  // =========================================================================
  // 9. 矢量 SVG 输出 & 打印 HTML 输出
  // =========================================================================
  function renderSceneToSVG(sc, opts) {
    opts = opts || {};
    var styles = sc.theme === "light" ? LAYER_STYLE_LIGHT : LAYER_STYLE_DARK;
    var bg = sc.theme === "light" ? "#ffffff" : "#0b1120";
    var H = sc.height;
    var out = [];
    var svgCls = opts.screenCad ? "pd-svg-canvas pd-interactive-svg" : "pd-svg-canvas";
    out.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + fx(sc.width, 1) + ' ' + fx(H, 1) + '" data-base-w="' + fx(sc.width, 2) + '" data-base-h="' + fx(H, 2) + '" class="' + svgCls + '" style="background:' + bg + '">');
    out.push('<rect x="0" y="0" width="' + fx(sc.width, 1) + '" height="' + fx(H, 1) + '" fill="' + bg + '"/>');

    function swClass(lw) {
      if (lw >= 0.42) { return "pd-sw-t"; }
      if (lw >= 0.26) { return "pd-sw-m"; }
      if (lw >= 0.20) { return "pd-sw-et"; }
      if (lw >= 0.16) { return "pd-sw-s"; }
      if (lw >= 0.12) { return "pd-sw-em"; }
      return "pd-sw-es";
    }

    (sc.entities || []).forEach(function (e) {
      var st = styles[e.layer] || styles.TEXT;
      var lw = e.lw != null ? e.lw : st.lw;
      var clsAttr = ' class="' + swClass(lw) + '"';
      var dashStr = (e.dash !== undefined ? e.dash : st.dash) ? (' stroke-dasharray="' + (e.dash !== undefined ? e.dash : st.dash) + '"') : "";
      if (e.type === "line") {
        var lStroke = e.stroke || st.stroke;
        out.push('<line' + clsAttr + ' x1="' + fx(e.x1, 2) + '" y1="' + fx(H - e.y1, 2) + '" x2="' + fx(e.x2, 2) + '" y2="' + fx(H - e.y2, 2) + '" stroke="' + lStroke + '" stroke-width="' + fx(lw, 2) + '"' + dashStr + '/>');
      } else if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
        var ptStr = e.pts.map(function (pt) { return fx(pt[0], 2) + "," + fx(H - pt[1], 2); }).join(" ");
        var tag = e.closed ? "polygon" : "polyline";
        var pFill = e.fill || "none";
        var pStroke = e.stroke || st.stroke;
        out.push('<' + tag + clsAttr + ' points="' + ptStr + '" fill="' + pFill + '" stroke="' + pStroke + '" stroke-width="' + fx(lw, 2) + '"' + dashStr + '/>');
      } else if (e.type === "circle") {
        var cFill = e.fill || "none";
        var cStroke = e.stroke || st.stroke;
        out.push('<circle' + clsAttr + ' cx="' + fx(e.cx, 2) + '" cy="' + fx(H - e.cy, 2) + '" r="' + fx(e.r, 2) + '" fill="' + cFill + '" stroke="' + cStroke + '" stroke-width="' + fx(lw, 2) + '"' + dashStr + '/>');
      } else if (e.type === "text") {
        var sx = fx(e.x, 2), sy = fx(H - e.y, 2);
        var anchor = e.align === "center" ? "middle" : (e.align === "right" ? "end" : "start");
        var rotSvg = e.rot ? (' transform="rotate(' + fx(-e.rot, 1) + ' ' + sx + ' ' + sy + ')"') : "";
        var tFill = e.fill || st.fill || st.stroke;
        var fwAttr = e.bold ? ' font-weight="700"' : "";
        out.push('<text x="' + sx + '" y="' + sy + '" fill="' + tFill + '" font-size="' + fx(e.h || 2.5, 2) + '" font-family="\'Microsoft YaHei\', Consolas, monospace" text-anchor="' + anchor + '"' + fwAttr + rotSvg + '>' + escXml(e.text) + '</text>');
      }
    });

    if (opts.interactive !== false && sc.hitBoxes && sc.hitBoxes.length) {
      var hlCode = opts.highlightCode || "";
      var hasBomRows = sc.hitBoxes.some(function (hb) { return !!hb.bomKey; });
      var hlBomKey = hasBomRows ? (opts.highlightBomKey || "") : "";
      if (hasBomRows) {
        out.push('<g class="pd-bom-hl-overlay" pointer-events="none">');
        if (hlBomKey && sc.bomTargets && sc.bomTargets[hlBomKey] && sc.bomTargets[hlBomKey].length) {
          var hlStroke = sc.theme === "light" ? "#ea580c" : "#facc15";
          var hlFill = sc.theme === "light" ? "rgba(234,88,12,0.22)" : "rgba(250,204,21,0.26)";
          sc.bomTargets[hlBomKey].forEach(function (sh) {
            if (sh.type === "poly" && sh.pts && sh.pts.length >= 2) {
              var pStr = sh.pts.map(function (pt) { return fx(pt[0], 2) + "," + fx(H - pt[1], 2); }).join(" ");
              out.push('<polygon points="' + pStr + '" fill="' + hlFill + '" stroke="' + hlStroke + '" stroke-width="2.4" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>');
            } else if (sh.type === "rect") {
              out.push('<rect x="' + fx(sh.x, 2) + '" y="' + fx(H - (sh.y + sh.h), 2) + '" width="' + fx(sh.w, 2) + '" height="' + fx(sh.h, 2) + '" rx="1.6" fill="' + hlFill + '" stroke="' + hlStroke + '" stroke-width="2.4" vector-effect="non-scaling-stroke"/>');
            } else if (sh.type === "circle") {
              out.push('<circle cx="' + fx(sh.cx, 2) + '" cy="' + fx(H - sh.cy, 2) + '" r="' + fx(sh.r, 2) + '" fill="' + hlFill + '" stroke="' + hlStroke + '" stroke-width="2.4" vector-effect="non-scaling-stroke"/>');
            }
          });
        }
        out.push('</g>');
      }
      sc.hitBoxes.forEach(function (hb) {
        var sy = H - (hb.y + hb.h);
        if (hb.bomKey) {
          var isBomSel = hlBomKey && hb.bomKey === hlBomKey;
          var bomCls = isBomSel ? "pd-hitbox pd-bom-hitbox pd-bom-selected" : "pd-hitbox pd-bom-hitbox";
          var bFill = isBomSel ? (sc.theme === "light" ? "rgba(234,88,12,0.16)" : "rgba(250,204,21,0.20)") : "transparent";
          var bStroke = isBomSel ? (sc.theme === "light" ? "#ea580c" : "#facc15") : "transparent";
          var bSw = isBomSel ? ' stroke-width="1.2"' : '';
          out.push('<rect class="' + bomCls + '" data-bom-key="' + escXml(hb.bomKey) + '" data-bom-idx="' + (hb.bomIdx != null ? hb.bomIdx : 0) + '" x="' + fx(hb.x, 1) + '" y="' + fx(sy, 1) + '" width="' + fx(hb.w, 1) + '" height="' + fx(hb.h, 1) + '" fill="' + bFill + '" stroke="' + bStroke + '"' + bSw + ' style="cursor:pointer"><title>单击高亮图面对应位置，双击查看 ' + escXml(hb.label || hb.bomKey) + ' 板件详图与重量校核</title></rect>');
        } else if (hb.groupCode) {
          var isHl = hlCode && hb.groupCode === hlCode;
          var strokeAttr = isHl ? '#38bdf8' : 'transparent';
          var fillAttr = isHl ? 'rgba(56,189,248,0.12)' : 'transparent';
          var swAttr = isHl ? ' stroke-width="0.9"' : '';
          out.push('<rect class="pd-hitbox" data-joint-code="' + escXml(hb.groupCode) + '" x="' + fx(hb.x, 1) + '" y="' + fx(sy, 1) + '" width="' + fx(hb.w, 1) + '" height="' + fx(hb.h, 1) + '" fill="' + fillAttr + '" stroke="' + strokeAttr + '"' + swAttr + ' style="cursor:pointer"/>');
        }
      });
    }
    out.push("</svg>");
    return out.join("\n");
  }

  function renderJointDetailSVG(group, cfg, opts) {
    var sc = buildSingleJointPreviewScene(group, Object.assign({}, cfg || {}, opts || {}));
    return renderSceneToSVG(sc, Object.assign({ interactive: false }, opts || {}));
  }

  // =========================================================================
  // 9.5 材料复核拆分图 SVG 渲染器（板件级图形拆分 + 精确尺寸标注 + 单块重量，便于人工手动校核）
  // =========================================================================
  function buildBomBreakdownScene(bomRow, result, cfg) {
    var theme = (cfg && cfg.theme) || "dark";
    var sc = createScene("A2", theme);
    sc.width = 270;
    sc.height = 196;
    sc.margin = 4;
    sc.bindLeft = 4;

    var bd = (bomRow && bomRow.breakdown) ? bomRow.breakdown : null;
    var W = sc.width, H = sc.height;
    addRect(sc, "TABLE", 2, 2, W - 4, H - 4, { lw: LW.THIN });
    if (!bd) {
      addText(sc, "TEXT", W * 0.5, H * 0.5, "暂无拆分明细数据", 4.0, { align: "center" });
      return sc;
    }

    // 顶栏标题
    var headTitle = (bomRow.title || bd.title || bomRow.idxCol || "材料拆分图");
    var wtNote = (bd.totalWeightKg > 0) ? ("总重 " + fx(bd.totalWeightKg, 1) + " kg") : (bd.totalCount ? ("共 " + bd.totalCount + (bd.unitLabel || "件")) : "");
    addText(sc, "TEXT", 8, H - 10, headTitle, 3.4);
    if (wtNote) {
      addText(sc, "STIFFENER", W - 8, H - 10, wtNote, 3.1, { align: "right" });
    }
    addLine(sc, "TABLE", 4, H - 14, W - 4, H - 14, { lw: LW.THIN });

    // 工具：在子卡片内绘制单个零件板件图（矩形 / 梯形 / 三角形 / 端板带螺栓孔 / 柱脚底板带锚栓孔）
    function drawPartCard(part, bx, by, bw, bh) {
      addRect(sc, "TABLE", bx, by, bw, bh, { lw: LW.THIN });
      var hdrStr = (part.code ? ("[" + part.code + "] ") : "") + (part.name || "钢板");
      addText(sc, "TEXT", bx + 2.5, by + bh - 5.0, hdrStr.slice(0, 18), 2.35);
      addText(sc, "STIFFENER", bx + bw - 2.5, by + bh - 5.0, "×" + (part.qtyTotal || 1), 2.35, { align: "right" });

      var padL = 11, padR = 11, padT = 10, padB = 15;
      var gw = Math.max(16, bw - padL - padR);
      var gh = Math.max(14, bh - padT - padB);
      var cx = bx + padL + gw * 0.5;
      var cy = by + padB + gh * 0.5;
      var pwMm = Math.max(10, num(part.w, 100));
      var phMm = Math.max(10, num(part.h, 100));

      if (part.shape === "trap") {
        // 梯形腹板（水平放置：长度 L 为宽，两端高度 h1=w, h2=h2）
        var h1Mm = Math.max(20, num(part.w, 300));
        var h2Mm = Math.max(20, num(part.h2, h1Mm));
        var lenMm = Math.max(50, num(part.h, 1000));
        var dispRatio = Math.max(0.22, Math.min(0.68, Math.max(h1Mm, h2Mm) / Math.max(lenMm, 1) * 2.2));
        var rw = gw * 0.88;
        var rhMax = Math.min(gh * 0.78, rw * dispRatio);
        var rh1 = rhMax * (h1Mm / Math.max(h1Mm, h2Mm));
        var rh2 = rhMax * (h2Mm / Math.max(h1Mm, h2Mm));
        var x0 = cx - rw * 0.5, x1 = cx + rw * 0.5;
        var yTop = cy + rhMax * 0.48;
        addPoly(sc, "STEEL_MAIN", [[x0, yTop], [x1, yTop], [x1, yTop - rh2], [x0, yTop - rh1]], true, { lw: LW.MED });
        addLinearDim(sc, x0, yTop, x1, yTop, 3.6, String(Math.round(lenMm)), { h: 1.9 });
        addLinearDim(sc, x0, yTop - rh1, x0, yTop, 4.2, String(Math.round(h1Mm)), { h: 1.8 });
        addLinearDim(sc, x1, yTop - rh2, x1, yTop, -4.2, String(Math.round(h2Mm)), { h: 1.8 });
        addText(sc, "DIM", cx, yTop - Math.max(rh1, rh2) * 0.52, "t=" + part.t, 2.1, { align: "center" });
      } else if (part.shape === "tri") {
        var sT = Math.min(gw * 0.72 / pwMm, gh * 0.72 / phMm);
        var tw = Math.max(12, pwMm * sT), th = Math.max(12, phMm * sT);
        var tx0 = cx - tw * 0.5, ty0 = cy - th * 0.5;
        addPoly(sc, "STIFFENER", [[tx0, ty0], [tx0 + tw, ty0], [tx0, ty0 + th]], true, { lw: LW.MED });
        addLinearDim(sc, tx0, ty0, tx0 + tw, ty0, -3.5, String(Math.round(pwMm)), { h: 1.85 });
        addLinearDim(sc, tx0, ty0, tx0, ty0 + th, 4.0, String(Math.round(phMm)), { h: 1.85 });
        addText(sc, "DIM", tx0 + tw * 0.34, ty0 + th * 0.28, "t=" + part.t, 1.95, { align: "center" });
      } else {
        // 矩形钢板 / 端板(含螺栓孔) / 底板(含锚栓孔)
        var longHoriz = (phMm > pwMm * 2.6 && part.shape !== "endplate");
        var drawWmm = longHoriz ? phMm : pwMm;
        var drawHmm = longHoriz ? pwMm : phMm;
        var scaleP = Math.min((gw * 0.80) / drawWmm, (gh * 0.76) / drawHmm);
        var rwP = Math.max(10, drawWmm * scaleP);
        var rhP = Math.max(7, drawHmm * scaleP);
        // 极细长翼缘板适度压缩长宽比以保持可视清晰度
        if (rwP / Math.max(1, rhP) > 6.5) { rhP = Math.min(gh * 0.48, rwP / 5.2); }
        var rx0 = cx - rwP * 0.5, ry0 = cy - rhP * 0.5;
        var lay = (part.code && /^S\d/.test(part.code)) ? "STIFFENER" : "STEEL_MAIN";
        addRect(sc, lay, rx0, ry0, rwP, rhP, { lw: LW.MED });
        if (part.cope && part.cope > 0) {
          var cp = Math.min(rwP * 0.16, rhP * 0.16, 3.0);
          addLine(sc, lay, rx0, ry0 + cp, rx0 + cp, ry0, { lw: LW.THIN });
          addLine(sc, lay, rx0, ry0 + rhP - cp, rx0 + cp, ry0 + rhP, { lw: LW.THIN });
        }
        // 端板螺栓孔位
        if (part.shape === "endplate" && part.epMeta && Array.isArray(part.epMeta.rows)) {
          var em = part.epMeta;
          var sbRatio = Math.min(0.75, num(em.sb, 120) / Math.max(1, num(em.Bep, pwMm)));
          var rHole = Math.max(0.85, Math.min(2.2, num(em.boltD, 20) * 0.5 * scaleP));
          addLine(sc, "AXIS", cx, ry0 - 1.5, cx, ry0 + rhP + 1.5, { lw: LW.AXIS });
          em.rows.forEach(function (ryMm) {
            var fracY = Math.max(0.05, Math.min(0.95, ryMm / Math.max(1, num(em.Lep, phMm))));
            var hy = ry0 + fracY * rhP;
            addCircle(sc, "BOLT", cx - rwP * sbRatio * 0.5, hy, rHole, { lw: LW.THIN });
            addCircle(sc, "BOLT", cx + rwP * sbRatio * 0.5, hy, rHole, { lw: LW.THIN });
          });
        }
        // 柱脚底板锚栓孔位
        if (part.shape === "baseplate" && Array.isArray(part.holeXs) && Array.isArray(part.holeYs)) {
          var rAnc = Math.max(1.0, Math.min(2.4, num(part.holeD, 36) * 0.5 * scaleP));
          addLine(sc, "AXIS", rx0 - 1.5, cy, rx0 + rwP + 1.5, cy, { lw: LW.AXIS });
          addLine(sc, "AXIS", cx, ry0 - 1.5, cx, ry0 + rhP + 1.5, { lw: LW.AXIS });
          part.holeXs.forEach(function (hxMm) {
            part.holeYs.forEach(function (hyMm) {
              var hxP = cx + (hxMm / Math.max(1, drawWmm)) * rwP;
              var hyP = cy + (hyMm / Math.max(1, drawHmm)) * rhP;
              addCircle(sc, "BOLT", hxP, hyP, rAnc, { lw: LW.THIN });
            });
          });
        }
        addLinearDim(sc, rx0, ry0, rx0 + rwP, ry0, -3.5, String(Math.round(drawWmm)), { h: 1.85 });
        addLinearDim(sc, rx0 + rwP, ry0, rx0 + rwP, ry0 + rhP, -4.0, String(Math.round(drawHmm)), { h: 1.85 });
        addText(sc, "DIM", cx, cy - 0.8, "t=" + part.t, 2.0, { align: "center" });
      }

      // 底部单重 / 合重校核栏
      var footTxt = part.spec + "  |  单" + fx(part.unitKg, 2) + "kg · 合" + fx(part.totalKg, 1) + "kg";
      addText(sc, "TEXT", bx + bw * 0.5, by + 2.8, footTxt, 1.95, { align: "center" });
    }

    if (bd.kind === "member") {
      // 上半区：主构件整体立面 + 截面示意图
      var topY = H - 72, topH = 54;
      addRect(sc, "TABLE", 6, topY, W - 12, topH, { lw: LW.THIN });
      addText(sc, "TEXT", 9, topY + topH - 5.2, "构件整体轮廓与截面 (" + bd.spec + " · L=" + bd.Lmm + "mm · " + bd.mat + " · ×" + bd.qty + "件)", 2.35);

      // 左侧立面简图（展示等截面或变截面 h1~h2 与全长 Lmm）
      var elX0 = 22, elW = 148, elCy = topY + 24;
      var hMaxM = Math.max(bd.h1, bd.h2, 100);
      var h1P = Math.max(8, 22 * (bd.h1 / hMaxM));
      var h2P = Math.max(8, 22 * (bd.h2 / hMaxM));
      var yTopM = elCy + Math.max(h1P, h2P) * 0.45;
      addPoly(sc, "STEEL_MAIN", [[elX0, yTopM], [elX0 + elW, yTopM], [elX0 + elW, yTopM - h2P], [elX0, yTopM - h1P]], true, { lw: LW.THICK });
      var tfDraw = Math.max(1.4, Math.min(2.8, (bd.tf / hMaxM) * 22));
      addLine(sc, "STEEL_MAIN", elX0, yTopM - tfDraw, elX0 + elW, yTopM - tfDraw, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", elX0, yTopM - h1P + tfDraw, elX0 + elW, yTopM - h2P + tfDraw, { lw: LW.MED });
      addLinearDim(sc, elX0, yTopM, elX0 + elW, yTopM, 4.5, "L=" + bd.Lmm, { h: 2.0 });
      addLinearDim(sc, elX0, yTopM - h1P, elX0, yTopM, 5.2, String(bd.h1), { h: 1.9 });
      if (bd.isTapered) {
        addLinearDim(sc, elX0 + elW, yTopM - h2P, elX0 + elW, yTopM, -5.2, String(bd.h2), { h: 1.9 });
      }

      // 右侧 H 型截面放大简图
      var secCx = W - 46, secCy = topY + 24;
      var secH = 26, secB = Math.max(12, Math.min(24, secH * (bd.b / hMaxM) * 1.4));
      var secTf = 2.6, secTw = 2.0;
      addRect(sc, "STEEL_MAIN", secCx - secB * 0.5, secCy + secH * 0.5 - secTf, secB, secTf, { lw: LW.MED });
      addRect(sc, "STEEL_MAIN", secCx - secB * 0.5, secCy - secH * 0.5, secB, secTf, { lw: LW.MED });
      addRect(sc, "STEEL_MAIN", secCx - secTw * 0.5, secCy - secH * 0.5 + secTf, secTw, secH - 2 * secTf, { lw: LW.MED });
      addLinearDim(sc, secCx - secB * 0.5, secCy - secH * 0.5, secCx + secB * 0.5, secCy - secH * 0.5, -4.0, "b=" + bd.b, { h: 1.8 });
      addLinearDim(sc, secCx + secB * 0.5, secCy - secH * 0.5, secCx + secB * 0.5, secCy + secH * 0.5, -4.5, bd.isTapered ? (bd.h1 + "~" + bd.h2) : String(bd.h1), { h: 1.8 });
      addText(sc, "DIM", secCx, secCy + secH * 0.5 + 3.0, "tw=" + bd.tw + " tf=" + bd.tf, 1.85, { align: "center" });

      // 下半区：翼缘板1 + 翼缘板2 + 腹板 3 块板件展开拆分图
      var partsM = bd.parts || [];
      var cardGap = 4;
      var cardW = (W - 12 - cardGap * (partsM.length - 1)) / Math.max(1, partsM.length);
      var cardH = topY - 10;
      partsM.forEach(function (pt, i) {
        drawPartCard(pt, 6 + i * (cardW + cardGap), 6, cardW, cardH);
      });
      return sc;
    }

    if (bd.kind === "joint" || bd.kind === "stiff") {
      var parts = bd.parts || [];
      if (!parts.length) {
        addText(sc, "TEXT", W * 0.5, H * 0.5, "该项无独立钢板拆分件", 3.5, { align: "center" });
        return sc;
      }
      var nP = parts.length;
      var cols = nP <= 2 ? nP : (nP <= 6 ? 3 : 4);
      var rows = Math.ceil(nP / cols);
      var gap = 4;
      var areaW = W - 12, areaH = H - 22;
      var cw = (areaW - (cols - 1) * gap) / cols;
      var ch = (areaH - (rows - 1) * gap) / rows;
      parts.forEach(function (pt, idx) {
        var r = Math.floor(idx / cols);
        var c = idx % cols;
        var bx = 6 + c * (cw + gap);
        var by = (H - 17) - (r + 1) * ch - r * gap;
        drawPartCard(pt, bx, by, cw, ch);
      });
      return sc;
    }

    if (bd.kind === "bolt" || bd.kind === "anchor") {
      // 高强螺栓 / 地脚锚栓示意图
      var cxF = W * 0.34, cyF = H * 0.48;
      var rodW = 14, rodL = 74;
      if (bd.isAnchor) {
        // L 型地脚锚栓 + 双螺母 + 垫板示意
        addRect(sc, "BOLT", cxF - rodW * 0.5, cyF - rodL * 0.45, rodW, rodL, { lw: LW.THICK });
        addRect(sc, "BOLT", cxF - rodW * 0.5, cyF - rodL * 0.45, 36, rodW, { lw: LW.THICK });
        addRect(sc, "STEEL_MAIN", cxF - 16, cyF + rodL * 0.25, 32, 8, { lw: LW.MED });
        addRect(sc, "BOLT", cxF - 12, cyF + rodL * 0.36, 24, 7, { lw: LW.MED });
        addRect(sc, "BOLT", cxF - 12, cyF + rodL * 0.47, 24, 7, { lw: LW.MED });
      } else {
        // 高强螺栓副（螺栓头 + 螺杆 + 垫圈 + 螺母）
        addRect(sc, "BOLT", cxF - 16, cyF + rodL * 0.26, 32, 12, { lw: LW.THICK });
        addRect(sc, "BOLT", cxF - rodW * 0.5, cyF - rodL * 0.38, rodW, rodL * 0.64, { lw: LW.THICK });
        addRect(sc, "BOLT", cxF - 15, cyF - rodL * 0.24, 30, 11, { lw: LW.MED });
      }
      addLine(sc, "AXIS", cxF, cyF - rodL * 0.55, cxF, cyF + rodL * 0.62, { lw: LW.AXIS });
      addLinearDim(sc, cxF - rodW * 0.5, cyF, cxF + rodW * 0.5, cyF, 24, "M" + bd.d, { h: 2.6 });
      // 右侧规格校核卡
      var rxF = W * 0.54;
      addText(sc, "TEXT", rxF, H * 0.68, "规格型号: " + (bd.spec || ("M" + bd.d)), 3.2);
      addText(sc, "TEXT", rxF, H * 0.56, "配套孔径: Ø" + (bd.holeD || (bd.d + 2)) + " mm", 2.8);
      addText(sc, "TEXT", rxF, H * 0.44, "单处数量: " + bd.perJoint + " " + bd.unitLabel + " × " + bd.jointQty + " 处", 2.8);
      addText(sc, "STIFFENER", rxF, H * 0.30, "总计数量: " + bd.totalCount + " " + bd.unitLabel, 3.6);
      return sc;
    }

    if (bd.kind === "summary") {
      // 重量构成比例条形图
      var tot = Math.max(0.1, num(bd.totalWeightKg, 0));
      var bars = [];
      if (bd.memberTotalKg > 0) { bars.push({ lbl: "主刚架钢构件", val: bd.memberTotalKg, layer: "STEEL_MAIN" }); }
      if (bd.plateKg > 0) { bars.push({ lbl: "节点板件 (端板/底板/牛腿)", val: bd.plateKg, layer: "STIFFENER" }); }
      if (bd.stiffKg > 0) { bars.push({ lbl: "设计级加劲肋 (S1~S9)", val: bd.stiffKg, layer: "DIM" }); }
      if (!bars.length && Array.isArray(bd.items)) {
        bd.items.slice(0, 8).forEach(function (it) {
          bars.push({ lbl: it.label + " " + (it.qty || ""), val: num(it.weightKg, 1), layer: "BOLT", rawText: it.qty });
        });
        tot = bars.reduce(function (a, b) { return a + b.val; }, 0) || 1;
      }
      var maxVal = Math.max.apply(null, bars.map(function (b) { return b.val; }).concat([1]));
      var barX0 = 14, barMaxW = W - 64;
      var stepY = Math.min(24, (H - 36) / Math.max(1, bars.length));
      bars.forEach(function (b, idx) {
        var by = H - 28 - idx * stepY;
        var bw = Math.max(6, (b.val / maxVal) * barMaxW);
        var pct = Math.round((b.val / tot) * 1000) / 10;
        addText(sc, "TEXT", barX0, by + 6.5, b.lbl, 2.5);
        addRect(sc, b.layer, barX0, by - 3.5, bw, 7.5, { lw: LW.MED });
        var valStr = b.rawText ? b.rawText : (fx(b.val, 1) + " kg (" + fx(pct, 1) + "%)");
        addText(sc, b.layer, barX0 + bw + 3.5, by - 1.2, valStr, 2.4);
      });
      return sc;
    }

    return sc;
  }

  function renderBomBreakdownSVG(bomRow, result, cfg, opts) {
    var sc = buildBomBreakdownScene(bomRow, result, cfg);
    return renderSceneToSVG(sc, Object.assign({ interactive: false }, opts || {}));
  }

  // =========================================================================
  // 9.6 材料复核弹窗：第一项（对应节点与板件编号总览）+ 后续逐块板件详图
  // =========================================================================
  var CIRCLED_NUMS = ["①","②","③","④","⑤","⑥","⑦","⑧","⑨","⑩","⑪","⑫","⑬","⑭","⑮","⑯","⑰","⑱","⑲","⑳"];
  function fmtCircledNum(n) {
    var k = Math.round(num(n, 1));
    return (k >= 1 && k <= CIRCLED_NUMS.length) ? CIRCLED_NUMS[k - 1] : String(k);
  }

  function findBomGroupByCode(result, groupCode) {
    if (!result || !result.groups || !groupCode) { return null; }
    for (var i = 0; i < result.groups.length; i++) {
      if (result.groups[i].code === groupCode) { return result.groups[i]; }
    }
    return null;
  }

  function addPlateCalloutBadge(sc, cx, cy, r, numVal, opts) {
    var o = opts || {};
    var isLight = sc.theme === "light";
    var bg = o.fill || (isLight ? "#ea580c" : "#facc15");
    var fg = o.textFill || (isLight ? "#ffffff" : "#0f172a");
    var stroke = o.stroke || (isLight ? "#9a3412" : "#713f12");
    addCircle(sc, "DIM", cx, cy, r, { lw: LW.MED, fill: bg, stroke: stroke });
    var txt = String(numVal);
    var fs = txt.length >= 2 ? r * 1.05 : r * 1.28;
    addText(sc, "TEXT", cx, cy - fs * 0.36, txt, fs, { align: "center", fill: fg, bold: true });
  }

  function matchPartEntityLabel(text, part) {
    if (!text || !part) { return false; }
    var s = String(text);
    var code = String(part.code || "");
    if (code === "S_lug") { return s.indexOf("S_lug") >= 0 || s.indexOf("托块") >= 0; }
    if (code === "S1") { return /\bS1\b|S1下|S1加/.test(s); }
    if (code === "S2") { return /\bS2\b|S2斜|S2竖|S2双/.test(s); }
    if (code === "S3") { return /\bS3\b|S3斜/.test(s); }
    if (code === "S4") { return /\bS4\b|S4\s*-/.test(s); }
    if (code === "S5") { return /\bS5\b|S5横/.test(s); }
    if (code === "S6") { return /\bS6\b/.test(s); }
    if (code === "S7") { return /\bS7\b/.test(s); }
    if (code === "S8") { return /\bS8\b|S8/.test(s); }
    if (code === "S9" || code === "S9c" || code === "S9d") { return s.indexOf(code) >= 0 || s.indexOf("加劲") >= 0 || s.indexOf("靴梁") >= 0; }
    if (code === "BP") { return s.indexOf("底板平面") >= 0 || s.indexOf("PL-") >= 0; }
    if (code === "EP") { return s.indexOf("A-A 端板") >= 0 || s.indexOf("A-A 水平端板") >= 0; }
    if (code === "CAP") { return s.indexOf("封板") >= 0 || s.indexOf("封头") >= 0; }
    if (code === "SK") { return s.indexOf("抗剪键") >= 0; }
    if (code === "CW" || code === "CF" || code === "COR") { return s.indexOf("牛腿") >= 0; }
    if (code === "BL" || code === "BOOT") { return s.indexOf("靴梁") >= 0; }
    return false;
  }

  function drawLegendStrip(sc, parts, x0, y0, w, h) {
    if (!parts || !parts.length) { return; }
    addRect(sc, "TABLE", x0, y0, w, h, { lw: LW.THIN, fill: sc.theme === "light" ? "#f8fafc" : "#111a2e" });
    var n = parts.length;
    var cols = n <= 3 ? Math.max(1, n) : (n <= 6 ? 3 : 4);
    var rows = Math.ceil(n / cols);
    var headH = 5.4;
    addText(sc, "DIM", x0 + 3, y0 + h - 4.0, "板件编号索引（与下方各板件详图一一对应）", 2.15, { bold: true });
    var bodyH = Math.max(8, h - headH - 1.5);
    var rowH = bodyH / Math.max(1, rows);
    var colW = (w - 4) / cols;
    parts.forEach(function (pt, idx) {
      var r = Math.floor(idx / cols);
      var c = idx % cols;
      var px = x0 + 2.5 + c * colW;
      var py = (y0 + h - headH - 0.5) - (r + 0.5) * rowH;
      var pNum = pt.idx || (idx + 1);
      var pCode = pt.displayCode || pt.code || ("P" + pNum);
      var badgeR = Math.min(2.3, Math.max(1.65, rowH * 0.34));
      addPlateCalloutBadge(sc, px + badgeR + 0.6, py, badgeR, pNum);
      var shortNm = String(pt.name || "").slice(0, cols >= 4 ? 6 : 8);
      var txt = pCode + " " + shortNm + " ×" + (pt.qtyTotal || 1);
      addText(sc, "TEXT", px + badgeR * 2 + 2.2, py - 0.85, txt, cols >= 4 ? 1.85 : 2.05);
    });
  }

  function buildBomNodeOverviewScene(bomRow, result, cfg) {
    var theme = (cfg && cfg.theme) || "dark";
    var bd = (bomRow && bomRow.breakdown) ? bomRow.breakdown : null;
    if (bd && bd.kind === "summary") {
      return buildBomBreakdownScene(bomRow, result, cfg);
    }

    var sc = createScene("A2", theme);
    sc.width = 264;
    sc.height = 206;
    sc.margin = 4;
    sc.bindLeft = 4;
    var W = sc.width, H = sc.height;
    addRect(sc, "TABLE", 2, 2, W - 4, H - 4, { lw: LW.THIN });

    if (!bd) {
      addText(sc, "TEXT", W * 0.5, H * 0.5, "暂无节点与编号数据", 3.6, { align: "center" });
      return sc;
    }

    var headTitle = (bomRow.title || bd.title || bomRow.idxCol || "对应节点与板件编号");
    var wtNote = (bd.totalWeightKg > 0) ? ("总重 " + fx(bd.totalWeightKg, 1) + " kg") : (bd.totalCount ? ("共 " + bd.totalCount + (bd.unitLabel || "件")) : "");
    addText(sc, "TEXT", 7, H - 9.2, headTitle.slice(0, 36), 2.95, { bold: true });
    if (wtNote) {
      addText(sc, "STIFFENER", W - 7, H - 9.2, wtNote, 2.75, { align: "right", bold: true });
    }
    addLine(sc, "TABLE", 4, H - 12.5, W - 4, H - 12.5, { lw: LW.THIN });

    var parts = bd.parts || [];
    var legendRows = parts.length ? Math.ceil(parts.length / (parts.length <= 3 ? Math.max(1, parts.length) : (parts.length <= 6 ? 3 : 4))) : 0;
    var legendH = parts.length ? Math.max(18, Math.min(38, 7.5 + legendRows * 7.8)) : 0;

    if (bd.kind === "joint") {
      var grp = findBomGroupByCode(result, bomRow.groupCode || bd.groupCode);
      var viewY = 4 + (legendH ? legendH + 2.5 : 0);
      var viewH = (H - 18.5) - viewY;
      if (grp) {
        sc.partAnchors = [];
        var entStart = sc.entities.length;
        var fit = chooseTrueDetailScale([grp], W - 12, Math.max(70, viewH), (cfg && cfg.detailScale) || 10);
        drawJointDetailCell(sc, grp, { x: 6, y: viewY, w: W - 12, h: viewH }, 1 / fit.detailScale, fit.detailScale, cfg || {});
        // 为所有计重板件按几何锚点精准绘制引线 + 高对比度编号圆标 ①②③…（确保 100% 计重板件在图上均有清晰索引编号！）
        var isLightO = sc.theme === "light";
        var ldrStroke = isLightO ? "#ea580c" : "#facc15";
        var placedBadges = [];
        var usedAnchorIdx = {};
        var usedLabelIdx = {};
        var matchedCnt = 0;
        var badgeR = 2.55;
        var minBx = 10, maxBx = W - 10;
        var minBy = viewY + 4.5, maxBy = viewY + viewH - 4.5;

        function placeBadgeClean(ax, ay, prefX, prefY, pNum) {
          var bx = Math.max(minBx, Math.min(maxBx, prefX));
          var by = Math.max(minBy, Math.min(maxBy, prefY));
          // 避让已放置圆标（螺旋微调确保零重叠）
          var offsets = [[0, 0], [0, 6.2], [0, -6.2], [6.4, 0], [-6.4, 0], [5.4, 5.4], [-5.4, 5.4], [5.4, -5.4], [-5.4, -5.4], [0, 11.5], [0, -11.5], [11.5, 0], [-11.5, 0]];
          for (var oi = 0; oi < offsets.length; oi++) {
            var cxT = Math.max(minBx, Math.min(maxBx, bx + offsets[oi][0]));
            var cyT = Math.max(minBy, Math.min(maxBy, by + offsets[oi][1]));
            var clash = false;
            for (var bi = 0; bi < placedBadges.length; bi++) {
              if (Math.hypot(placedBadges[bi][0] - cxT, placedBadges[bi][1] - cyT) < 5.8) {
                clash = true;
                break;
              }
            }
            if (!clash) { bx = cxT; by = cyT; break; }
          }
          placedBadges.push([bx, by]);
          if (isFinite(ax) && isFinite(ay) && Math.hypot(bx - ax, by - ay) > badgeR + 1.0) {
            var dxL = bx - ax, dyL = by - ay, dLen = Math.hypot(dxL, dyL) || 1;
            var exL = bx - (dxL / dLen) * badgeR;
            var eyL = by - (dyL / dLen) * badgeR;
            addCircle(sc, "DIM", ax, ay, 0.75, { lw: LW.THIN, fill: ldrStroke, stroke: ldrStroke });
            addLine(sc, "DIM", ax, ay, exL, eyL, { lw: LW.MED, stroke: ldrStroke });
          }
          addPlateCalloutBadge(sc, bx, by, badgeR, pNum);
        }

        parts.forEach(function (pt, idx) {
          var pNum = pt.idx || (idx + 1);
          var pCode = String(pt.code || "");
          var pName = String(pt.name || "");
          // 1) 优先精确匹配几何锚点 (code + nameHint)
          var bestIdx = -1;
          for (var ai = 0; ai < sc.partAnchors.length; ai++) {
            if (usedAnchorIdx[ai]) { continue; }
            var an = sc.partAnchors[ai];
            if (an.code === pCode && an.nameHint && pName.indexOf(an.nameHint) >= 0) {
              bestIdx = ai;
              break;
            }
          }
          // 2) 次选匹配同 code 的未使用几何锚点
          if (bestIdx < 0) {
            for (var ai2 = 0; ai2 < sc.partAnchors.length; ai2++) {
              if (usedAnchorIdx[ai2]) { continue; }
              if (sc.partAnchors[ai2].code === pCode) {
                bestIdx = ai2;
                break;
              }
            }
          }
          if (bestIdx >= 0) {
            usedAnchorIdx[bestIdx] = true;
            var aHit = sc.partAnchors[bestIdx];
            placeBadgeClean(aHit.ax, aHit.ay, aHit.lx, aHit.ly, pNum);
            matchedCnt++;
            return;
          }
          // 3) 兜底：匹配已有文字标注位置
          var hit = null;
          for (var ei = entStart; ei < sc.entities.length; ei++) {
            var ent = sc.entities[ei];
            if (ent.type !== "text" || usedLabelIdx[ei]) { continue; }
            if (matchPartEntityLabel(ent.text, pt)) {
              hit = { idx: ei, ent: ent };
              break;
            }
          }
          if (hit) {
            usedLabelIdx[hit.idx] = true;
            var approxW = String(hit.ent.text || "").length * (hit.ent.h || 1.7) * 0.56;
            var tBx = hit.ent.align === "center"
              ? (hit.ent.x - approxW * 0.5 - 3.2)
              : (hit.ent.align === "right" ? (hit.ent.x - approxW - 3.2) : (hit.ent.x - 3.2));
            var tBy = hit.ent.y + (hit.ent.h || 1.7) * 0.4;
            placeBadgeClean(NaN, NaN, tBx, tBy, pNum);
            matchedCnt++;
          }
        });
        sc.audit.bomOverviewMatched = matchedCnt;
        sc.audit.bomOverviewTotal = parts.length;
      } else {
        addText(sc, "TEXT", W * 0.5, viewY + viewH * 0.5, "未找到对应节点几何，请查看下方板件索引", 3.0, { align: "center" });
      }
      if (parts.length) {
        drawLegendStrip(sc, parts, 6, 4, W - 12, legendH);
      }
      return sc;
    }

    if (bd.kind === "member") {
      var viewYM = 4 + (legendH ? legendH + 2.5 : 0);
      var viewHM = (H - 14.5) - viewYM;
      addRect(sc, "TABLE", 6, viewYM, W - 12, viewHM, { lw: LW.THIN });
      addText(sc, "TEXT", 10, viewYM + viewHM - 6.0, "构件整体立面与截面  " + (bd.spec || "") + "  L=" + bd.Lmm + "mm  " + (bd.mat || "") + "  ×" + (bd.qty || 1) + "件", 2.45, { bold: true });

      // 左侧立面简图
      var elX0 = 20, elW = 148, elCy = viewYM + viewHM * 0.46;
      var hMaxM = Math.max(num(bd.h1, 300), num(bd.h2, 300), 100);
      var maxDrawH = Math.min(54, viewHM * 0.48);
      var h1P = Math.max(12, maxDrawH * (num(bd.h1, 300) / hMaxM));
      var h2P = Math.max(12, maxDrawH * (num(bd.h2, 300) / hMaxM));
      var yTopM = elCy + Math.max(h1P, h2P) * 0.48;
      addPoly(sc, "STEEL_MAIN", [[elX0, yTopM], [elX0 + elW, yTopM], [elX0 + elW, yTopM - h2P], [elX0, yTopM - h1P]], true, { lw: LW.THICK });
      var tfDraw = Math.max(1.8, Math.min(3.5, (num(bd.tf, 10) / hMaxM) * maxDrawH));
      addLine(sc, "STEEL_MAIN", elX0, yTopM - tfDraw, elX0 + elW, yTopM - tfDraw, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", elX0, yTopM - h1P + tfDraw, elX0 + elW, yTopM - h2P + tfDraw, { lw: LW.MED });
      addLinearDim(sc, elX0, yTopM, elX0 + elW, yTopM, 6.0, "L=" + bd.Lmm, { h: 2.2 });
      addLinearDim(sc, elX0, yTopM - h1P, elX0, yTopM, 5.8, String(bd.h1), { h: 2.0 });
      if (bd.isTapered) {
        addLinearDim(sc, elX0 + elW, yTopM - h2P, elX0 + elW, yTopM, -5.8, String(bd.h2), { h: 2.0 });
      }
      // 在构件立面上贴 ①上翼缘 / ②下翼缘 / ③腹板 编号圆标
      if (parts[0]) { addPlateCalloutBadge(sc, elX0 + elW * 0.35, yTopM + 2.8, 2.7, parts[0].idx || 1); }
      if (parts[1]) { addPlateCalloutBadge(sc, elX0 + elW * 0.35, yTopM - (h1P * 0.65 + h2P * 0.35) - 3.2, 2.7, parts[1].idx || 2); }
      if (parts[2]) { addPlateCalloutBadge(sc, elX0 + elW * 0.62, yTopM - (h1P * 0.38 + h2P * 0.62) * 0.5, 2.7, parts[2].idx || 3); }

      // 右侧 H 型截面放大简图
      var secCx = W - 46, secCy = viewYM + viewHM * 0.46;
      var secH = Math.min(48, viewHM * 0.46);
      var secB = Math.max(18, Math.min(34, secH * (num(bd.b, 200) / hMaxM) * 1.45));
      var secTf = 3.2, secTw = 2.4;
      addRect(sc, "STEEL_MAIN", secCx - secB * 0.5, secCy + secH * 0.5 - secTf, secB, secTf, { lw: LW.MED });
      addRect(sc, "STEEL_MAIN", secCx - secB * 0.5, secCy - secH * 0.5, secB, secTf, { lw: LW.MED });
      addRect(sc, "STEEL_MAIN", secCx - secTw * 0.5, secCy - secH * 0.5 + secTf, secTw, secH - 2 * secTf, { lw: LW.MED });
      addLinearDim(sc, secCx - secB * 0.5, secCy - secH * 0.5, secCx + secB * 0.5, secCy - secH * 0.5, -5.0, "b=" + bd.b, { h: 1.95 });
      addLinearDim(sc, secCx + secB * 0.5, secCy - secH * 0.5, secCx + secB * 0.5, secCy + secH * 0.5, -5.4, bd.isTapered ? (bd.h1 + "~" + bd.h2) : String(bd.h1), { h: 1.95 });
      addText(sc, "DIM", secCx, secCy + secH * 0.5 + 3.8, "tw=" + bd.tw + "  tf=" + bd.tf, 2.0, { align: "center" });
      if (parts[0]) { addPlateCalloutBadge(sc, secCx - secB * 0.5 - 3.6, secCy + secH * 0.5 - secTf * 0.5, 2.4, parts[0].idx || 1); }
      if (parts[1]) { addPlateCalloutBadge(sc, secCx - secB * 0.5 - 3.6, secCy - secH * 0.5 + secTf * 0.5, 2.4, parts[1].idx || 2); }
      if (parts[2]) { addPlateCalloutBadge(sc, secCx - secTw * 0.5 - 4.0, secCy, 2.4, parts[2].idx || 3); }

      if (parts.length) {
        drawLegendStrip(sc, parts, 6, 4, W - 12, legendH);
      }
      return sc;
    }

    if (bd.kind === "stiff") {
      var viewYS = 4 + (legendH ? legendH + 2.5 : 0);
      var viewHS = (H - 14.5) - viewYS;
      addRect(sc, "TABLE", 6, viewYS, W - 12, viewHS, { lw: LW.THIN });
      addText(sc, "TEXT", 10, viewYS + viewHS - 6.0, "加劲肋布置示意图  (" + (bomRow.idxCol || "S") + " · 共 " + parts.reduce(function (a, b) { return a + num(b.qtyTotal, 1); }, 0) + " 片)", 2.45, { bold: true });
      var mx0 = 24, mx1 = W - 24, myMid = viewYS + viewHS * 0.45;
      var mh = Math.min(44, viewHS * 0.42);
      addRect(sc, "STEEL_MAIN", mx0, myMid - mh * 0.5, mx1 - mx0, mh, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", mx0, myMid - mh * 0.5 + 2.6, mx1, myMid - mh * 0.5 + 2.6, { lw: LW.THIN });
      addLine(sc, "STEEL_MAIN", mx0, myMid + mh * 0.5 - 2.6, mx1, myMid + mh * 0.5 - 2.6, { lw: LW.THIN });
      var nSlots = Math.max(1, Math.min(10, parts.length));
      var spanX = (mx1 - mx0) - 24;
      for (var si = 0; si < nSlots; si++) {
        var sx = mx0 + 12 + (nSlots === 1 ? spanX * 0.5 : (spanX * si) / (nSlots - 1));
        addRect(sc, "STIFFENER", sx - 1.4, myMid - mh * 0.5 + 2.6, 2.8, mh - 5.2, { lw: LW.MED });
        var pItem = parts[si];
        var lblNum = (pItem && pItem.idx) || (si + 1);
        addPlateCalloutBadge(sc, sx, myMid + mh * 0.5 + 5.2, 2.6, lblNum);
        if (pItem) {
          addText(sc, "DIM", sx, myMid - mh * 0.5 - 4.8, (pItem.displayCode || pItem.code) + "×" + (pItem.qtyTotal || 1), 1.9, { align: "center" });
        }
      }
      if (parts.length > nSlots) {
        addText(sc, "DIM", W * 0.5, viewYS + 5.0, "…其余加劲肋详见下方板件索引与逐块详图（共 " + parts.length + " 组）", 2.0, { align: "center" });
      }
      if (parts.length) {
        drawLegendStrip(sc, parts, 6, 4, W - 12, legendH);
      }
      return sc;
    }

    if (bd.kind === "bolt" || bd.kind === "anchor") {
      var grpF = findBomGroupByCode(result, bomRow.groupCode || bd.groupCode);
      var barH = 26;
      var vY = 4 + barH + 2.5;
      var vH = (H - 14.5) - vY;
      if (grpF) {
        var fitF = chooseTrueDetailScale([grpF], W - 12, Math.max(70, vH), (cfg && cfg.detailScale) || 10);
        drawJointDetailCell(sc, grpF, { x: 6, y: vY, w: W - 12, h: vH }, 1 / fitF.detailScale, fitF.detailScale, cfg || {});
      } else {
        var cxF = W * 0.5, cyF = vY + vH * 0.48;
        var rodW = 14, rodL = 62;
        if (bd.isAnchor) {
          addRect(sc, "BOLT", cxF - rodW * 0.5, cyF - rodL * 0.45, rodW, rodL, { lw: LW.THICK });
          addRect(sc, "BOLT", cxF - rodW * 0.5, cyF - rodL * 0.45, 32, rodW, { lw: LW.THICK });
          addRect(sc, "STEEL_MAIN", cxF - 16, cyF + rodL * 0.25, 32, 7, { lw: LW.MED });
          addRect(sc, "BOLT", cxF - 12, cyF + rodL * 0.36, 24, 6.5, { lw: LW.MED });
        } else {
          addRect(sc, "BOLT", cxF - 16, cyF + rodL * 0.24, 32, 11, { lw: LW.THICK });
          addRect(sc, "BOLT", cxF - rodW * 0.5, cyF - rodL * 0.38, rodW, rodL * 0.62, { lw: LW.THICK });
          addRect(sc, "BOLT", cxF - 15, cyF - rodL * 0.24, 30, 10, { lw: LW.MED });
        }
        addLine(sc, "AXIS", cxF, cyF - rodL * 0.55, cxF, cyF + rodL * 0.62, { lw: LW.AXIS });
        addLinearDim(sc, cxF - rodW * 0.5, cyF, cxF + rodW * 0.5, cyF, 22, "M" + bd.d, { h: 2.4 });
      }
      addRect(sc, "TABLE", 6, 4, W - 12, barH, { lw: LW.THIN, fill: theme === "light" ? "#f8fafc" : "#111a2e" });
      addText(sc, "TEXT", 12, 20.5, "规格型号: " + (bd.spec || ("M" + bd.d)) + "    配套孔径: Ø" + (bd.holeD || (bd.d + 2)) + " mm", 2.45, { bold: true });
      addText(sc, "TEXT", 12, 12.2, "单处数量: " + bd.perJoint + " " + bd.unitLabel + " × " + bd.jointQty + " 处    公式: " + (bd.formula || (bd.perJoint + "×" + bd.jointQty)), 2.25);
      addText(sc, "STIFFENER", W - 12, 15.5, "总计 " + bd.totalCount + " " + bd.unitLabel, 3.2, { align: "right", bold: true });
      return sc;
    }

    return buildBomBreakdownScene(bomRow, result, cfg);
  }

  function renderBomNodeOverviewSVG(bomRow, result, cfg, opts) {
    var sc = buildBomNodeOverviewScene(bomRow, result, cfg);
    return renderSceneToSVG(sc, Object.assign({ interactive: false }, opts || {}));
  }

  function buildBomPartDetailScene(part, cfg) {
    var theme = (cfg && cfg.theme) || "dark";
    var sc = createScene("A2", theme);
    sc.width = 260;
    sc.height = 132;
    sc.margin = 3;
    sc.bindLeft = 3;
    var W = sc.width, H = sc.height;
    addRect(sc, "TABLE", 1.5, 1.5, W - 3, H - 3, { lw: LW.THIN });

    if (!part) {
      addText(sc, "TEXT", W * 0.5, H * 0.5, "无板件数据", 3.5, { align: "center" });
      return sc;
    }

    var pNum = part.idx || 1;
    var pCode = part.displayCode || part.code || "P";
    var padL = 26, padR = 30, padT = 18, padB = 26;
    var gw = W - padL - padR;
    var gh = H - padT - padB;
    var cx = padL + gw * 0.5;
    var cy = padB + gh * 0.52;
    var pwMm = Math.max(10, num(part.w, 100));
    var phMm = Math.max(10, num(part.h, 100));

    // 左上角编号圆标（对应节点总览）
    addPlateCalloutBadge(sc, 11, H - 10, 4.4, pNum);
    addText(sc, "TEXT", 18, H - 11.4, pCode + " · " + (part.name || "钢板") + "   (t=" + part.t + "mm · ×" + (part.qtyTotal || 1) + ")", 2.85, { bold: true });

    if (part.shape === "trap") {
      var h1Mm = Math.max(20, num(part.w, 300));
      var h2Mm = Math.max(20, num(part.h2, h1Mm));
      var lenMm = Math.max(50, num(part.h, 1000));
      var hMaxT = Math.max(h1Mm, h2Mm);
      var dispRatio = Math.max(0.20, Math.min(0.54, (hMaxT / Math.max(lenMm, 1)) * 2.0));
      var rw = gw * 0.84;
      var rhMax = Math.min(gh * 0.78, rw * dispRatio);
      var rh1 = rhMax * (h1Mm / hMaxT);
      var rh2 = rhMax * (h2Mm / hMaxT);
      var x0 = cx - rw * 0.5, x1 = cx + rw * 0.5;
      var yTop = cy + rhMax * 0.48;
      addPoly(sc, "STEEL_MAIN", [[x0, yTop], [x1, yTop], [x1, yTop - rh2], [x0, yTop - rh1]], true, { lw: LW.THICK });
      addLinearDim(sc, x0, yTop, x1, yTop, 6.2, "L=" + Math.round(lenMm), { h: 2.5 });
      addLinearDim(sc, x0, yTop - rh1, x0, yTop, 8.2, "h1=" + Math.round(h1Mm), { h: 2.35 });
      addLinearDim(sc, x1, yTop - rh2, x1, yTop, -8.2, "h2=" + Math.round(h2Mm), { h: 2.35 });
      addText(sc, "DIM", cx, yTop - Math.max(rh1, rh2) * 0.48, "t = " + part.t + " mm", 2.75, { align: "center", bold: true });
      addText(sc, "DIM", cx, yTop - Math.max(rh1, rh2) * 0.48 - 5.2, "均高 " + fx((h1Mm + h2Mm) * 0.5, 1) + " mm", 2.2, { align: "center" });
    } else if (part.shape === "tri") {
      var sT = Math.min((gw * 0.58) / pwMm, (gh * 0.74) / phMm);
      var tw = Math.max(24, pwMm * sT), th = Math.max(22, phMm * sT);
      var tx0 = cx - tw * 0.5, ty0 = cy - th * 0.5;
      addPoly(sc, "STIFFENER", [[tx0, ty0], [tx0 + tw, ty0], [tx0, ty0 + th]], true, { lw: LW.THICK });
      addLinearDim(sc, tx0, ty0, tx0 + tw, ty0, -6.2, "b=" + Math.round(pwMm), { h: 2.45 });
      addLinearDim(sc, tx0, ty0, tx0, ty0 + th, 8.2, "h=" + Math.round(phMm), { h: 2.45 });
      // 直角符号
      var sq = Math.min(4.5, tw * 0.16, th * 0.16);
      addPoly(sc, "DIM", [[tx0 + sq, ty0], [tx0 + sq, ty0 + sq], [tx0, ty0 + sq]], false, { lw: LW.THIN });
      addText(sc, "DIM", tx0 + tw * 0.34, ty0 + th * 0.28, "t=" + part.t, 2.55, { align: "center", bold: true });
      if (part.formula) {
        addText(sc, "DIM", tx0 + tw * 0.68, ty0 + th * 0.62, "注：按工程量公式", 2.0, { align: "center" });
      }
    } else {
      var longHoriz = (phMm > pwMm * 1.9 && part.shape !== "endplate" && part.shape !== "baseplate");
      var drawWmm = longHoriz ? phMm : pwMm;
      var drawHmm = longHoriz ? pwMm : phMm;
      var scaleP = Math.min((gw * 0.80) / drawWmm, (gh * 0.76) / drawHmm);
      var rwP = Math.max(22, drawWmm * scaleP);
      var rhP = Math.max(16, drawHmm * scaleP);
      if (rwP / Math.max(1, rhP) > 6.8) { rhP = Math.min(gh * 0.44, rwP / 5.4); }
      var rx0 = cx - rwP * 0.5, ry0 = cy - rhP * 0.5;
      var lay = (part.code && /^S\d/.test(part.code)) ? "STIFFENER" : "STEEL_MAIN";
      addRect(sc, lay, rx0, ry0, rwP, rhP, { lw: LW.THICK });
      if (part.cope && part.cope > 0) {
        var cp = Math.min(rwP * 0.16, rhP * 0.16, 4.8);
        addLine(sc, lay, rx0, ry0 + cp, rx0 + cp, ry0, { lw: LW.MED });
        addLine(sc, lay, rx0, ry0 + rhP - cp, rx0 + cp, ry0 + rhP, { lw: LW.MED });
        addText(sc, "DIM", rx0 + cp + 2.0, ry0 + 1.8, "切角" + Math.round(part.cope) + "×" + Math.round(part.cope), 2.0);
      }
      if (part.shape === "endplate" && part.epMeta && Array.isArray(part.epMeta.rows)) {
        var em = part.epMeta;
        var Bep = Math.max(1, num(em.Bep, pwMm));
        var Lep = Math.max(1, num(em.Lep, phMm));
        var sbMm = num(em.sb, 120);
        var sbRatio = Math.min(0.78, sbMm / Bep);
        var rHole = Math.max(1.5, Math.min(3.6, num(em.boltD, 20) * 0.5 * scaleP));
        addLine(sc, "AXIS", cx, ry0 - 3.0, cx, ry0 + rhP + 3.0, { lw: LW.AXIS });
        addLine(sc, "AXIS", rx0 - 3.0, cy, rx0 + rwP + 3.0, cy, { lw: LW.AXIS });
        var rowYsPaper = [];
        em.rows.forEach(function (ryMm) {
          var fracY = Math.max(0.05, Math.min(0.95, ryMm / Lep));
          var hy = ry0 + fracY * rhP;
          rowYsPaper.push({ paper: hy, mm: ryMm });
          addCircle(sc, "BOLT", cx - rwP * sbRatio * 0.5, hy, rHole, { lw: LW.MED });
          addCircle(sc, "BOLT", cx + rwP * sbRatio * 0.5, hy, rHole, { lw: LW.MED });
        });
        rowYsPaper.sort(function (a, b) { return a.paper - b.paper; });
        if (em.sb > 0) {
          addLinearDim(sc, cx - rwP * sbRatio * 0.5, ry0 + rhP, cx + rwP * sbRatio * 0.5, ry0 + rhP, 5.2, "sb=" + Math.round(sbMm), { h: 2.15 });
        }
        if (rowYsPaper.length >= 2) {
          var minPair = rowYsPaper[0], nextPair = rowYsPaper[1];
          addLinearDim(sc, rx0, minPair.paper, rx0, nextPair.paper, 6.2, String(Math.round(Math.abs(nextPair.mm - minPair.mm))), { h: 2.0 });
        }
        addText(sc, "BOLT", rx0 + rwP + 2.5, ry0 + rhP - 2.0, "孔Ø" + (num(em.boltD, 20) + 2) + "×" + (em.rows.length * 2), 2.1);
      }
      if (part.shape === "baseplate" && Array.isArray(part.holeXs) && Array.isArray(part.holeYs)) {
        var rAnc = Math.max(1.8, Math.min(4.2, num(part.holeD, 36) * 0.5 * scaleP));
        addLine(sc, "AXIS", rx0 - 3.0, cy, rx0 + rwP + 3.0, cy, { lw: LW.AXIS });
        addLine(sc, "AXIS", cx, ry0 - 3.0, cx, ry0 + rhP + 3.0, { lw: LW.AXIS });
        part.holeXs.forEach(function (hxMm) {
          part.holeYs.forEach(function (hyMm) {
            var hxP = cx + (hxMm / Math.max(1, drawWmm)) * rwP;
            var hyP = cy + (hyMm / Math.max(1, drawHmm)) * rhP;
            addCircle(sc, "BOLT", hxP, hyP, rAnc, { lw: LW.MED });
          });
        });
        addText(sc, "BOLT", rx0 + rwP + 2.5, ry0 + rhP - 2.0, "锚孔Ø" + Math.round(num(part.holeD, 36)) + "×" + (part.holeXs.length * part.holeYs.length), 2.1);
      }
      addLinearDim(sc, rx0, ry0, rx0 + rwP, ry0, -6.2, String(Math.round(drawWmm)), { h: 2.45 });
      addLinearDim(sc, rx0 + rwP, ry0, rx0 + rwP, ry0 + rhP, -7.8, String(Math.round(drawHmm)), { h: 2.45 });
      addText(sc, "DIM", cx, ry0 + rhP + 2.4, (part.shape === "endplate" || part.shape === "baseplate") ? "" : ("t = " + part.t + " mm"), 2.35, { align: "center", bold: true });
      if (part.shape === "endplate" || part.shape === "baseplate") {
        addText(sc, "DIM", cx, cy - 0.8, "t = " + part.t + " mm", 2.35, { align: "center", bold: true });
      }
    }

    // 底部手算校核条
    addLine(sc, "TABLE", 4, 15.5, W - 4, 15.5, { lw: LW.THIN });
    var formTxt = part.formula ? ("公式: " + part.formula) : ("规格: " + (part.spec || ""));
    addText(sc, "TEXT", 8, 9.2, formTxt.slice(0, 56), 2.25);
    addText(sc, "STIFFENER", W - 8, 4.0, "单重 " + fx(part.unitKg, 2) + " kg   ×" + (part.qtyTotal || 1) + " 件   合重 " + fx(part.totalKg, 1) + " kg", 2.4, { align: "right", bold: true });
    addText(sc, "DIM", 8, 4.0, "规格 " + (part.spec || "—"), 2.2);
    return sc;
  }

  function renderBomPartDetailSVG(part, cfg, opts) {
    var sc = buildBomPartDetailScene(part, cfg);
    return renderSceneToSVG(sc, Object.assign({ interactive: false }, opts || {}));
  }

  function renderPrintableSheetHTML(result, opts) {
    var sc = buildPortalDetailScene(result, Object.assign({}, opts || {}, { theme: "light" }));
    var svg = renderSceneToSVG(sc, { interactive: false, theme: "light" });
    var tag = (result && result.frameTag) ? result.frameTag : "GJ-1";
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>' + escXml(tag) + ' 门式刚架设计详图</title>' +
      '<style>@page{size:A1 landscape;margin:6mm}body{margin:0;padding:8px;background:#fff;display:flex;justify-content:center}svg{width:100%;height:auto;max-height:98vh}</style></head><body>' +
      svg + '</body></html>';
  }

  function renderPrintableHTML(sceneOrResult, result) {
    if (result && result.frameTag) {
      var svg = renderSceneToSVG(sceneOrResult, { interactive: false, theme: "light" });
      return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>' + escXml(result.frameTag) + ' 门式刚架设计详图</title>' +
        '<style>@page{size:A1 landscape;margin:6mm}body{margin:0;padding:8px;background:#fff;display:flex;justify-content:center}svg{width:100%;height:auto;max-height:98vh}</style></head><body>' +
        svg + '</body></html>';
    }
    return renderPrintableSheetHTML(sceneOrResult, {});
  }

  var api = {
    SHEETS: SHEETS,
    ELEV_MOD_SCALES: ELEV_MOD_SCALES,
    DETAIL_MOD_SCALES: DETAIL_MOD_SCALES,
    buildPortalDetailScene: buildPortalDetailScene,
    buildDetailSheetScene: buildPortalDetailScene,
    buildSingleJointPreviewScene: buildSingleJointPreviewScene,
    buildBomBreakdownScene: buildBomBreakdownScene,
    buildBomNodeOverviewScene: buildBomNodeOverviewScene,
    buildBomPartDetailScene: buildBomPartDetailScene,
    renderSceneToSVG: renderSceneToSVG,
    renderSheetSVG: renderSceneToSVG,
    renderJointDetailSVG: renderJointDetailSVG,
    renderBomBreakdownSVG: renderBomBreakdownSVG,
    renderBomNodeOverviewSVG: renderBomNodeOverviewSVG,
    renderBomPartDetailSVG: renderBomPartDetailSVG,
    renderPrintableSheetHTML: renderPrintableSheetHTML,
    renderPrintableHTML: renderPrintableHTML
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FramePortalDetailScene = api;
})(typeof window !== "undefined" ? window : globalThis);
