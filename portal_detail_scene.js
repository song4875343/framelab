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

  // GB/T 50001 四级打印笔宽（mm）
  var LW = {
    THICK: 0.50,  // 构件外轮廓、端板、底板
    MED:   0.32,  // 翼缘内线、加劲肋、螺栓、锚栓
    THIN:  0.18,  // 尺寸线、引出线、折断线、焊缝、填充、表格
    AXIS:  0.18   // 轴线、中心线、虚线投影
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
      audit: {
        dimChains: [],
        eaveChecks: [],
        bubbles: [],
        labels: [],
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
    sc.entities.push(Object.assign({
      type: "text", layer: layer, x: x, y: y, text: String(text), h: h || 2.5,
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
    var tk = opts.tick || 1.1;
    var txD = (ux + nx) * tk * 0.65, tyD = (uy + ny) * tk * 0.65;
    addLine(sc, "DIM", ax - txD, ay - tyD, ax + txD, ay + tyD, { lw: LW.MED });
    addLine(sc, "DIM", bx - txD, by - tyD, bx + txD, by + tyD, { lw: LW.MED });

    // GB/T 50001 文字朝向：水平字头朝上，竖直字头朝左（rot ∈ (-90, 90]）
    var ang = Math.atan2(dy, dx) * 180 / Math.PI;
    var flipped = false;
    if (ang > 90.5) { ang -= 180; flipped = true; }
    else if (ang <= -89.5) { ang += 180; flipped = true; }

    var txtH = opts.h || 2.2;
    var stagger = num(opts.stagger, 0);
    // 文字永远向外侧（sgn 方向）偏移，绝不向内挤进钢构件！
    var txtOff = sgn * (1.2 + Math.abs(stagger));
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
    var txtH = opts.h || 2.1;
    var prevNarrow = false;
    var segNums = [];
    for (var i = 0; i < pts.length - 1; i++) {
      var pA = pts[i], pB = pts[i + 1];
      var dist = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
      var lbl = String(labels[i] != null ? labels[i] : "");
      var estW = lbl.length * txtH * 0.62;
      var isNarrow = dist < Math.max(estW + 0.8, 2.6 * txtH);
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
  // Sutherland-Hodgman 矩形裁剪（保证 S3 斜肋严格约束在柱翼缘内皮与 S1 上下内皮之间，绝不越界！）
  function clipPolyToRect(pts, xMin, yMin, xMax, yMax) {
    function clipEdge(poly, insideFn, intersectFn) {
      var out = [];
      if (!poly || !poly.length) { return out; }
      var prev = poly[poly.length - 1];
      var prevIn = insideFn(prev);
      for (var i = 0; i < poly.length; i++) {
        var curr = poly[i];
        var currIn = insideFn(curr);
        if (currIn) {
          if (!prevIn) { out.push(intersectFn(prev, curr)); }
          out.push(curr);
        } else if (prevIn) {
          out.push(intersectFn(prev, curr));
        }
        prev = curr;
        prevIn = currIn;
      }
      return out;
    }
    var p = pts;
    p = clipEdge(p, function (q) { return q[0] >= xMin; }, function (a, b) {
      var t = (xMin - a[0]) / ((b[0] - a[0]) || 1e-9);
      return [xMin, a[1] + t * (b[1] - a[1])];
    });
    p = clipEdge(p, function (q) { return q[0] <= xMax; }, function (a, b) {
      var t = (xMax - a[0]) / ((b[0] - a[0]) || 1e-9);
      return [xMax, a[1] + t * (b[1] - a[1])];
    });
    p = clipEdge(p, function (q) { return q[1] >= yMin; }, function (a, b) {
      var t = (yMin - a[1]) / ((b[1] - a[1]) || 1e-9);
      return [a[0] + t * (b[0] - a[0]), yMin];
    });
    p = clipEdge(p, function (q) { return q[1] <= yMax; }, function (a, b) {
      var t = (yMax - a[1]) / ((b[1] - a[1]) || 1e-9);
      return [a[0] + t * (b[0] - a[0]), yMax];
    });
    return p;
  }

  // 外部引出线+水平货架零件标注（彻底避免文字压构件/压尺寸线）
  function addLeaderCallout(sc, ax, ay, lx, ly, shelfDir, text, opts) {
    var o = opts || {};
    var h = o.h || 1.75;
    var layer = o.layer || "STIFFENER";
    var dir = shelfDir < 0 ? -1 : 1;
    var shelfLen = o.shelfLen || Math.max(10, String(text || "").length * h * 0.62 + 2);
    addCircle(sc, layer, ax, ay, 0.45, { lw: LW.MED });
    addLine(sc, layer, ax, ay, lx, ly, { lw: LW.THIN });
    addLine(sc, layer, lx, ly, lx + dir * shelfLen, ly, { lw: LW.THIN });
    addText(sc, layer, lx + dir * (shelfLen * 0.5), ly + 0.85, text, h, { align: "center" });
  }

  // 国标 GB/T 50001 剖切符号（粗短剖切线 + 投射方向短线 + 编号）
  function addSectionCutMarker(sc, x1, y1, x2, y2, dirX, dirY, label) {
    var stub = 3.2;
    var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L;
    // 细点画剖切位置线
    addLine(sc, "AXIS", x1, y1, x2, y2, { lw: LW.AXIS });
    // 两端粗实线剖切符号 + 投射方向短线
    addLine(sc, "DIM", x1, y1, x1 + ux * stub, y1 + uy * stub, { lw: LW.THICK });
    addLine(sc, "DIM", x1, y1, x1 + dirX * stub, y1 + dirY * stub, { lw: LW.THICK });
    addLine(sc, "DIM", x2, y2, x2 - ux * stub, y2 - uy * stub, { lw: LW.THICK });
    addLine(sc, "DIM", x2, y2, x2 + dirX * stub, y2 + dirY * stub, { lw: LW.THICK });
    addText(sc, "DIM", x1 + dirX * (stub + 1.8) - ux * 1.2, y1 + dirY * (stub + 1.8) - uy * 1.2, label, 2.2, { align: "center" });
    addText(sc, "DIM", x2 + dirX * (stub + 1.8) + ux * 1.2, y2 + dirY * (stub + 1.8) + uy * 1.2, label, 2.2, { align: "center" });
  }

  function addElevMarker(sc, x, y, label, alignRight) {
    var d = alignRight ? -1 : 1;
    addPoly(sc, "DIM", [[x, y], [x + d * 1.8, y + 2.5], [x - d * 1.8, y + 2.5]], true, { lw: LW.THIN });
    var ext = Math.max(13, String(label || "").length * 1.35 + 2);
    addLine(sc, "DIM", x, y + 2.5, x + d * ext, y + 2.5, { lw: LW.THIN });
    addText(sc, "DIM", x + d * 2.2, y + 3.2, label, 2.0, { align: alignRight ? "right" : "left" });
  }

  // 轴号圆圈
  function addAxisBubble(sc, x, y, label, r) {
    r = r || 3.4;
    addCircle(sc, "AXIS", x, y, r, { lw: LW.MED });
    addText(sc, "AXIS", x, y - r * 0.34, label, r * 0.92, { align: "center" });
  }

  // 详图底部分隔双横线图题（标称比例严格等于真实比例）
  function addDetailTitle(sc, cx, y, title, scaleStr) {
    var w = Math.max(38, title.length * 2.5 + 16);
    addText(sc, "TEXT", cx, y + 1.6, title + "  " + scaleStr, 3.0, { align: "center" });
    addLine(sc, "TEXT", cx - w * 0.5, y, cx + w * 0.5, y, { lw: LW.MED });
    addLine(sc, "TEXT", cx - w * 0.5, y - 0.8, cx + w * 0.5, y - 0.8, { lw: LW.THIN });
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
  function drawBorderAndTitleBlock(sc, result, sheetTitleSuffix, sheetNo) {
    var W = sc.width, H = sc.height, m = sc.margin, bl = sc.bindLeft;
    addRect(sc, "BORDER", 0, 0, W, H, { lw: LW.THIN });
    addRect(sc, "BORDER", bl, m, W - bl - m, H - 2 * m, { lw: LW.THICK });

    var tbW = Math.min(185, (W - bl - m) * 0.25);
    var tbH = 34;
    var tbX = W - m - tbW;
    var tbY = m;
    addRect(sc, "TABLE", tbX, tbY, tbW, tbH, { lw: LW.MED });
    addLine(sc, "TABLE", tbX, tbY + 12, tbX + tbW, tbY + 12, { lw: LW.THIN });
    addLine(sc, "TABLE", tbX, tbY + 23, tbX + tbW, tbY + 23, { lw: LW.THIN });
    addLine(sc, "TABLE", tbX + tbW * 0.56, tbY, tbX + tbW * 0.56, tbY + tbH, { lw: LW.THIN });

    var tag = result.frameTag || "GJ-1";
    var spansTxt = (result.topo.spans || []).map(function (s) { return fx(s, 1) + "m"; }).join("+");
    addText(sc, "TEXT", tbX + 3, tbY + 26.5, tag + " " + (sheetTitleSuffix || "门式刚架设计详图"), 3.3);
    addText(sc, "TEXT", tbX + 3, tbY + 15.5, "跨度:" + spansTxt + " 檐高:" + fx(result.topo.eaveH, 2) + "m 坡度:1:" + fx(1 / Math.max(0.01, result.topo.slope), 1), 2.1);
    addText(sc, "TEXT", tbX + 3, tbY + 4.5, "钢材:" + result.config.steelGrade + "  螺栓:" + result.config.boltGrade + "  GB 51022-2015", 2.0);

    addText(sc, "TEXT", tbX + tbW * 0.56 + 3, tbY + 26.5, "FrameLab 钢构详图", 2.6);
    addText(sc, "TEXT", tbX + tbW * 0.56 + 3, tbY + 15.5, "图号: " + (sheetNo || ("S-" + tag + "-01")), 2.2);
    addText(sc, "TEXT", tbX + tbW * 0.56 + 3, tbY + 4.5, "单位: mm(标高 m)  " + (result.ok ? "验算通过" : "存在超限"), 2.0);
  }

  // =========================================================================
  // 4. 单榀立面布置图（物理实体外皮 + PKPM 标注体系 + LabelPlacer 防压盖）
  // =========================================================================
  function drawFrameElevation(sc, result, box, cfg) {
    var topo = result.topo;
    var geom = topo.geom || (global.FramePortalGeom ? global.FramePortalGeom.resolvePortalFrameGeometry(topo, cfg) : null);
    var placer = createLabelPlacer();

    var spanMm = Math.max(4000, (topo.maxX - topo.minX) * 1000);
    var heightMm = Math.max(3000, (topo.maxZ - topo.minZ) * 1000);

    // 选取真实标准立面比例（1:50 / 1:60 / 1:80 / 1:100 / 1:120 / 1:150）
    var availW = box.w - 46;
    var availH = box.h - 46;
    var scaleDen = 60;
    if (cfg.elevScale && cfg.elevScale !== "auto" && Number(cfg.elevScale) > 0) {
      scaleDen = Number(cfg.elevScale);
    } else {
      var needDen = Math.max(spanMm / Math.max(80, availW), heightMm / Math.max(50, availH));
      var stdScales = [50, 60, 80, 100, 120, 150, 200];
      scaleDen = stdScales[stdScales.length - 1];
      for (var si = 0; si < stdScales.length; si++) {
        if (stdScales[si] >= needDen - 1e-6) { scaleDen = stdScales[si]; break; }
      }
    }
    var s = 1 / scaleDen;
    sc.audit.elevScale = scaleDen;

    var drawW = spanMm * s;
    var ox = box.x + (box.w - drawW) * 0.5 + 8;
    var oy = box.y + 24;
    var minXMm = topo.minX * 1000;
    var minZMm = topo.minZ * 1000;

    function mx(xMm) { return ox + (xMm - minXMm) * s; }
    function mz(zMm) { return oy + (zMm - minZMm) * s; }

    // 1. 柱轴线与底层轴号 + 跨度总/分尺寸链
    var colXs = topo.colXList || [topo.minX, topo.maxX];
    var axisTopY = mz(topo.maxZ * 1000) + 12;
    var axisBotY = oy - 13;
    colXs.forEach(function (cx, idx) {
      var px = mx(cx * 1000);
      addLine(sc, "AXIS", px, axisBotY + 3.8, px, axisTopY, { lw: LW.AXIS });
      addAxisBubble(sc, px, axisBotY, String(idx + 1), 3.3);
      placer.reserve(px - 3.6, axisBotY - 3.6, px + 3.6, axisBotY + 3.6, "solid");
    });

    // 底部跨度两道尺寸链（分跨 + 总跨）
    if (colXs.length >= 2) {
      var spanPts = colXs.map(function (cx) { return [mx(cx * 1000), oy - 2.0]; });
      var spanLbls = [];
      for (var ci = 1; ci < colXs.length; ci++) { spanLbls.push(String(Math.round((colXs[ci] - colXs[ci - 1]) * 1000))); }
      addDimChain(sc, spanPts, spanLbls, -5.0, { h: 2.1, auditTag: "elev_spans", auditTotal: Math.round((colXs[colXs.length - 1] - colXs[0]) * 1000) });
      if (colXs.length > 2) {
        addLinearDim(sc, spanPts[0][0], oy - 2.0, spanPts[spanPts.length - 1][0], oy - 2.0, -10.5, String(Math.round((colXs[colXs.length - 1] - colXs[0]) * 1000)), { h: 2.2 });
      }
    }

    // 2. 屋面上方：斜梁分段水平投影尺寸链（PKPM 标准标法）
    var segXs = (geom && geom.segXs && geom.segXs.length >= 2) ? geom.segXs : colXs.map(function (c) { return c * 1000; });
    var roofDimY = mz(topo.maxZ * 1000) + 6.5;
    if (segXs.length >= 2) {
      var segPts = segXs.map(function (xv) { return [mx(xv), roofDimY]; });
      var segLbls = [];
      for (var sj = 1; sj < segXs.length; sj++) { segLbls.push(String(Math.round(segXs[sj] - segXs[sj - 1]))); }
      addDimChain(sc, segPts, segLbls, 4.5, { h: 2.0, auditTag: "elev_rafter_segs", auditTotal: Math.round(segXs[segXs.length - 1] - segXs[0]) });
    }

    // 3. 左侧柱高尺寸链 + 标高体系（柱底、檐口钢梁顶皮、牛腿顶；屋脊标高标在屋脊轴线正上方！）
    var leftAxisX = mx(colXs[0] * 1000);
    var leftEdgeX = leftAxisX - 9;
    var eaveZMm = (topo.minZ + topo.eaveH) * 1000;
    addLinearDim(sc, leftEdgeX, mz(minZMm), leftEdgeX, mz(eaveZMm), 5.5, String(Math.round(topo.eaveH * 1000)), { h: 2.1 });
    addElevMarker(sc, leftEdgeX - 3, mz(minZMm), "±0.000", true);
    addElevMarker(sc, leftEdgeX - 3, mz(eaveZMm), "+" + fx(topo.eaveH, 3) + " (梁顶)", true);

    // 屋脊标高精准归位至屋脊轴线正上方！
    var ridgePts = (geom && geom.ridgePts && geom.ridgePts.length) ? geom.ridgePts : [];
    ridgePts.forEach(function (rp) {
      var rpx = mx(rp.x), rpy = mz(rp.z);
      addLine(sc, "AXIS", rpx, rpy - 4, rpx, rpy + 11, { lw: LW.AXIS });
      addElevMarker(sc, rpx, rpy + 1.5, rp.label + " (屋脊顶)", false);
      placer.reserve(rpx - 2, rpy + 1, rpx + 22, rpy + 7, "label");
    });

    // 4. 绘制真实物理实体（边柱外皮铅垂、屋面斜梁上翼缘共线、角部零穿插）
    var memberTags = (geom && geom.memberTags) || {};
    var bodyStiff = result.bodyStiffeners || { s6: [], s7: [] };

    topo.members.forEach(function (fm) {
      var solid = geom ? (fm.isCol ? geom.colSolids[fm.id] : geom.rafterSolids[fm.id]) : null;
      if (solid && solid.outerPoly) {
        var polyP = solid.outerPoly.map(function (pt) { return [mx(pt.x), mz(pt.z)]; });
        addPoly(sc, "STEEL_MAIN", polyP, true, { lw: LW.THICK });
        // 登记实体包围盒供防碰撞避让
        var xsP = polyP.map(function (p) { return p[0]; }), ysP = polyP.map(function (p) { return p[1]; });
        placer.reserve(Math.min.apply(null, xsP), Math.min.apply(null, ysP), Math.max.apply(null, xsP), Math.max.apply(null, ysP), "solid");

        if (fm.isCol) {
          // 柱双翼缘内线
          if (solid.outFlangeInner) {
            addPoly(sc, "STEEL_MAIN", solid.outFlangeInner.map(function (p) { return [mx(p.x), mz(p.z)]; }), false, { lw: LW.MED });
          }
          if (solid.inFlangeInner) {
            addPoly(sc, "STEEL_MAIN", solid.inFlangeInner.map(function (p) { return [mx(p.x), mz(p.z)]; }), false, { lw: LW.MED });
          }
          // 节点域柱腹板横肋 S1 示意
          if (solid.zKink != null) {
            addLine(sc, "STIFFENER", mx(solid.outerX), mz(solid.zKink), mx(solid.xInTop), mz(solid.zKink), { lw: LW.MED });
          }
        } else {
          // 斜梁上下翼缘内线
          if (solid.topFlangeInner) {
            addPoly(sc, "STEEL_MAIN", solid.topFlangeInner.map(function (p) { return [mx(p.x), mz(p.z)]; }), false, { lw: LW.MED });
          }
          if (solid.botFlangeInner) {
            addPoly(sc, "STEEL_MAIN", solid.botFlangeInner.map(function (p) { return [mx(p.x), mz(p.z)]; }), false, { lw: LW.MED });
          }
        }

        // 构件编号 + 截面规格（通过 LabelPlacer 自动避让）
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

    // 6. 构件本体 S6 折角横肋（与 J-S 严格互斥）与 S7 腹板中间横向加劲肋（统一由受压顶翼缘向下，受拉下翼缘侧断开！）
    (bodyStiff.s6 || []).forEach(function (s6) {
      var sx = mx(s6.x * 1000), sz = mz(s6.z * 1000);
      var hP = s6.h * s;
      addLine(sc, "STIFFENER", sx, sz, sx, sz - hP, { lw: LW.MED });
      addText(sc, "STIFFENER", sx, sz - hP - 2.8, "S6(-" + s6.t + ")", 1.8, { align: "center" });
    });

    (bodyStiff.s7 || []).forEach(function (s7) {
      var solid = geom ? (geom.rafterSolids[s7.memberId] || geom.colSolids[s7.memberId]) : null;
      if (!solid || solid.isCol) { return; } // 斜梁腹板中间横向加劲肋严格自上翼缘向下并距下翼缘断开 cutbackMm
      var pT1 = solid.outerPoly[0], pT2 = solid.outerPoly[1];
      var pB2 = solid.outerPoly[2], pB1 = solid.outerPoly[3];
      for (var k = 1; k <= s7.nPositions; k++) {
        var frac = k / (s7.nPositions + 1);
        var tx = pT1.x + (pT2.x - pT1.x) * frac;
        var tz = pT1.z + (pT2.z - pT1.z) * frac;
        var bx = pB1.x + (pB2.x - pB1.x) * frac;
        var bz = pB1.z + (pB2.z - pB1.z) * frac;
        var hLocal = Math.hypot(bx - tx, bz - tz) || 400;
        var cutFrac = Math.min(0.25, (s7.cutbackMm || 60) / hLocal);
        var ex = tx + (bx - tx) * (1 - cutFrac);
        var ez = tz + (bz - tz) * (1 - cutFrac);
        addLine(sc, "STIFFENER", mx(tx), mz(tz), mx(ex), mz(ez), { lw: LW.THIN });
      }
    });
    if ((bodyStiff.s7 || []).length > 0) {
      var s70 = bodyStiff.s7[0];
      addText(sc, "STIFFENER", box.x + box.w - 4, box.y + box.h - 5, "腹板加劲肋 S7: -" + s70.t + "×" + s70.b + " @" + s70.spacingMm + " (下断" + s70.cutbackMm + ")", 1.9, { align: "right" });
    }

    // 7. 节点详图索引圆圈（经 LabelPlacer 防压盖算法选位 + 细引出线）
    result.groups.forEach(function (g) {
      g.instances.forEach(function (inst) {
        var ix = mx(inst.x * 1000), iz = mz(inst.z * 1000);
        var r = 4.2;
        var offsets = (g.kind === "ZJ")
          ? [[10, 6], [-10, 6], [12, 12], [-12, 12]]
          : (g.kind === "J-R"
            ? [[0, -14], [-13, -11], [13, -11], [0, 14]]
            : [[inst.side === "R" ? 13 : -13, 9], [inst.side === "R" ? -13 : 13, -10], [0, 14], [0, -14]]);
        var cands = offsets.map(function (off, idx) {
          var bx = ix + off[0], by = iz + off[1];
          return { x: bx, y: by, penalty: idx * 0.5, box: { x0: bx - r - 0.6, y0: by - r - 0.6, x1: bx + r + 0.6, y1: by + r + 0.6 } };
        });
        var placed = placer.placeBox(cands, "bubble");
        var bx = placed.chosen.x, by = placed.chosen.y;
        addLine(sc, g.ok ? "AXIS" : "ALERT", ix, iz, bx, by, { lw: LW.THIN });
        addCircle(sc, g.ok ? "AXIS" : "ALERT", bx, by, r, { lw: LW.MED });
        addText(sc, g.ok ? "AXIS" : "ALERT", bx, by - 1.1, g.code, 2.2, { align: "center" });
        sc.audit.bubbles.push({ code: g.code, box: placed.box });
        sc.hitBoxes.push({ x: bx - r - 1.5, y: by - r - 1.5, w: (r + 1.5) * 2, h: (r + 1.5) * 2, groupCode: g.code });
      });
    });

    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, result.frameTag + " 刚架立面布置图", "1:" + scaleDen);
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

    // 3. 外伸背肋 S4 实线断面（居中焊于梁翼缘外侧）
    if (p.useS4Actual) {
      var s4tP = Math.max(0.8, num(p.s4T, 10) * s);
      if (p.nTopExt > 0 && Lep > ly.yFlangeTopOuter + 1) {
        addRect(sc, "STIFFENER", cx - s4tP * 0.5, yTopO, s4tP, (Lep - ly.yFlangeTopOuter) * s, { lw: LW.MED });
      }
      if (p.nBotExt > 0 && ly.yFlangeBotOuter > 1) {
        addRect(sc, "STIFFENER", cx - s4tP * 0.5, fy0, s4tP, ly.yFlangeBotOuter * s, { lw: LW.MED });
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

    // 柱外翼缘（左侧，厚 t_fc0）
    addRect(sc, "STEEL_MAIN", colX0, cy - cB * 0.5, cTf0, cB, { lw: LW.THICK });
    // 柱内翼缘（右侧，节点域换厚板 t_fc1）
    addRect(sc, "STEEL_MAIN", colX1 - cTf1, cy - cB * 0.5, cTf1, cB, { lw: LW.THICK });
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

    // 关键尺寸标注（柱高 colSec.h，柱宽 colSec.b）
    addLinearDim(sc, colX0, cy - Math.max(cB, epB) * 0.5, colX1, cy - Math.max(cB, epB) * 0.5, -4.5, String(colSec.h), { h: 1.8 });
    addLinearDim(sc, colX0, cy - cB * 0.5, colX0, cy + cB * 0.5, 4.5, String(colSec.b), { h: 1.8 });

    // 标题与切角标注
    addText(sc, "TEXT", colX0 + (cH + epT) * 0.5, cy + Math.max(cB, epB) * 0.5 + 3.2, "B-B 柱节点域水平剖面", 1.95, { align: "center" });
    addText(sc, "STIFFENER", colX0 + cH * 0.5, cy - Math.max(cB, epB) * 0.5 - 9.0, "S1内角20×20切角 / 换厚板t=" + tFc1Mm + " / tw=" + twMm, 1.65, { align: "center" });
  }

  // =========================================================================
  // 6. 六大专精主节点大样绘制（对标 23G518-1 / PKPM-STS 三视图施工图深度）
  // =========================================================================

  // (1) J-E 边柱梁柱刚接节点（三视图：主立面 + A-A 端板钻孔剖视 + B-B 柱节点域水平剖面）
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
      dEpBot: ly.extBot, useErectionLug: true, lugGap: 2, lugH: 45, lugW: 100, lugT: 12, lugHf: 6,
      hazClearMm: 100, tFc0: colSec.tf, tFc1: Math.max(colSec.tf, p.tep), L_taper: 25, L_col_ext: 190
    };

    var epT = Math.max(1.4, p.tep * s);
    var epH = ly.Lep * s;
    var cW = colSec.h * s;
    var cTf = Math.max(0.9, colSec.tf * s);
    var cTfLocal = Math.max(cTf, (p.colFlangeMatch === "match_ep" ? Math.max(colSec.tf, p.tep) * s : cTf));
    var bH = beamSec.h * s;
    var bTf = Math.max(0.9, beamSec.tf * s);
    var bLen = Math.min(box.w * 0.24, Math.max(32, 460 * s));

    // 计算三视图总包络，在 box 内居中平衡布置（消除右侧大块留白！）
    var fwAA = p.Bep * s;
    var elevSpanW = cW + epT + bLen;
    var rightColW = Math.max(fwAA + 24, cW + epT + 20);
    var gapMid = Math.max(20, Math.min(30, box.w * 0.08));
    var totalContentW = elevSpanW + gapMid + rightColW;
    var colX = box.x + Math.max(14, (box.w - totalContentW) * 0.5 + 8);
    var colInX = colX + cW;

    var lColExtP = lz.L_col_ext * s;
    var botTailP = Math.max(10, 140 * s);
    var totalElevH = epH + lColExtP + botTailP + 16;
    var epY0 = box.y + Math.max(22, (box.h - totalElevH) * 0.5 + lColExtP + botTailP + 4);
    var epYTop = epY0 + epH;
    var yBmBotO = epY0 + ly.yFlangeBotOuter * s;
    var yBmTopO = epY0 + ly.yFlangeTopOuter * s;

    if (!isHoriz) {
      // ── 竖接边柱节点（主立面） ──
      var s2TMm = Math.max(num(p.s2T, 12), colSec.tf, 12);
      var capT = Math.max(1.0, s2TMm * s);
      var capOverP = Math.max(1.2, 15 * s);
      var colTopOutY, colTopInY, roofCapTopInY;
      var isFlushTop = (capMode === "flush_top" && p.nTopExt === 0);

      if (isFlushTop) {
        // 屋面齐平模式：斜封口板 S2 顶面与屋面梁上翼缘 0mm 齐平，柱身顶扣减 t_cap/cosα
        var capTv = capT / cosA;
        roofCapTopInY = yBmTopO;
        colTopInY = yBmTopO - capTv;
        colTopOutY = colTopInY - cW * slope;
      } else {
        // 标准上外伸模式（默认）：水平封口板 S2 顶面与上外伸端板顶齐平，柱身顶截于 epYTop - capT
        roofCapTopInY = epYTop;
        colTopInY = epYTop - capT;
        colTopOutY = colTopInY;
      }
      sc.audit.eaveChecks.push({ code: group.code, epTopY: epYTop, colInnerTopY: roofCapTopInY });

      // 1. 下部五段式柱身几何：内翼缘铅垂延伸至 yButt = epY0 - L_col_ext*s，以下再放坡向柱底收窄
      var yButt = epY0 - lColExtP;
      var cBotY = Math.max(box.y + 12, yButt - botTailP);
      var taperDx = Math.min(cW * 0.14, 38 * s);
      var yTaperTop = yButt + lz.L_taper * s;

      // 柱外轮廓（左外皮严格铅垂，右内皮在 yButt 以上严格铅垂、以下变截面斜收）
      addPoly(sc, "STEEL_MAIN", [
        [colX, cBotY], [colX, colTopOutY], [colInX, colTopInY], [colInX, yButt], [colInX - taperDx, cBotY]
      ], false, { lw: LW.THICK });
      addBreakLine(sc, colX, cBotY, colInX - taperDx, cBotY);

      // 柱外翼缘内线（恒厚 t_fc0）
      addLine(sc, "STEEL_MAIN", colX + cTf, cBotY, colX + cTf, colTopOutY, { lw: LW.MED });

      // 柱内翼缘内线：colTopInY → yTaperTop 为换厚板 cTfLocal，yTaperTop → yButt 靠内侧 1:2.5 削斜至 cTf，yButt 处横向全熔透对接焊缝！
      addPoly(sc, "STEEL_MAIN", [
        [colInX - cTfLocal, colTopInY],
        [colInX - cTfLocal, yTaperTop],
        [colInX - cTf, yButt],
        [colInX - taperDx - cTf, cBotY]
      ], false, { lw: LW.MED });
      // yButt 处柱内翼缘横向对接焊缝线
      addLine(sc, "WELD", colInX - cTf, yButt, colInX, yButt, { lw: LW.MED });

      // 边柱定位轴线（紧贴外翼缘外皮）
      addLine(sc, "AXIS", colX, cBotY - 3, colX, Math.max(colTopOutY, roofCapTopInY) + 5, { lw: LW.AXIS });

      // 2. S2 柱顶封口板（外侧挑出 15mm，右侧严格止于柱内翼缘外皮 colInX，绝不跨越端板缝！）
      if (p.useS2CapOrBoot !== false) {
        if (isFlushTop) {
          var yCapOutBot = colTopOutY - capOverP * slope;
          var capTv2 = capT / cosA;
          addPoly(sc, "STIFFENER", [
            [colX - capOverP, yCapOutBot], [colInX, colTopInY],
            [colInX, colTopInY + capTv2], [colX - capOverP, yCapOutBot + capTv2]
          ], true, { lw: LW.MED });
        } else {
          addRect(sc, "STIFFENER", colX - capOverP, colTopOutY, cW + capOverP, capT, { lw: LW.MED });
        }
        addLeaderCallout(sc, colX + cW * 0.35, (isFlushTop ? colTopOutY + capT : epYTop), colX - 4, roofCapTopInY + 7.5, -1, "S2封口板 -" + s2TMm, { h: 1.7 });
      }

      // 3. S1 柱腹板对位水平加劲肋（按梁翼缘中心跨 tep 投影对齐，立面采用干净矩形顶紧柱翼缘内皮，禁止八角形！）
      var s1TMm = Math.max(num(p.s1T, beamSec.tf), 8);
      var s1TP = Math.max(0.9, s1TMm * s);
      var dzProj = p.tep * slope * s;
      var yS1TopBot = yBmTopO - bTf * 0.5 - dzProj - s1TP * 0.5;
      var yS1TopTop = yS1TopBot + s1TP;
      // 防穿屋面安全钳制（齐平模式下 S1 顶不得高于柱外顶）
      if (isFlushTop && yS1TopTop > colTopOutY - 0.5) {
        yS1TopTop = colTopOutY - 0.5;
        yS1TopBot = yS1TopTop - s1TP;
      }
      var yS1BotBot = yBmBotO + bTf * 0.5 - dzProj - s1TP * 0.5;
      var yS1BotTop = yS1BotBot + s1TP;

      if (p.useS1ColHoriz !== false) {
        addRect(sc, "STIFFENER", colX + cTf, yS1TopBot, cW - cTf - cTfLocal, s1TP, { lw: LW.MED });
        addRect(sc, "STIFFENER", colX + cTf, yS1BotBot, cW - cTf - cTfLocal, s1TP, { lw: LW.MED });
        addLeaderCallout(sc, colX + cTf + (cW - cTf - cTfLocal) * 0.3, yS1TopBot + s1TP * 0.5, colX - 4, yS1TopBot + 3.5, -1, "S1水平肋 -" + s1TMm, { h: 1.65 });
      }

      // 4. 节点域抗剪构造：S3 对角斜加劲肋（严格矩形裁剪在 [colX+cTf, colInX-cTfLocal] × [yS1BotTop, yS1TopBot] 内）或腹板局部加厚
      var px0 = colX + cTf, px1 = colInX - cTfLocal;
      var py0 = yS1BotTop, py1 = yS1TopBot;
      if (p.useS3Actual && py1 > py0 + 2 && px1 > px0 + 2) {
        var cope3 = Math.min(2.2, Math.max(0.8, 20 * s));
        var d1x = px0, d1y = py1;
        var d2x = px1, d2y = py0;
        var dx3 = d2x - d1x, dy3 = d2y - d1y, L3 = Math.hypot(dx3, dy3) || 1;
        var ux3 = dx3 / L3, uy3 = dy3 / L3;
        var nx3 = -uy3, ny3 = ux3;
        var ht3 = Math.max(0.6, (p.s3T || 10) * s * 0.5);
        // 沿对角线起止端各留 20mm 切角退让后再做严格矩形裁剪
        var rawS3 = [
          [d1x + ux3 * cope3 + nx3 * ht3, d1y + uy3 * cope3 + ny3 * ht3],
          [d2x - ux3 * cope3 + nx3 * ht3, d2y - uy3 * cope3 + ny3 * ht3],
          [d2x - ux3 * cope3 - nx3 * ht3, d2y - uy3 * cope3 - ny3 * ht3],
          [d1x + ux3 * cope3 - nx3 * ht3, d1y + uy3 * cope3 - ny3 * ht3]
        ];
        var clippedS3 = clipPolyToRect(rawS3, px0, py0, px1, py1);
        if (clippedS3.length >= 3) {
          addPoly(sc, "STIFFENER", clippedS3, true, { lw: LW.MED });
          addLeaderCallout(sc, 0.5 * (px0 + px1), 0.5 * (py0 + py1), colX - 4, 0.5 * (py0 + py1), -1, "S3斜肋 -" + (p.s3T || 10), { h: 1.65 });
        }
      } else if (calc.panelCheck && calc.panelCheck.mode === "thick_web" && calc.panelCheck.twPanel > calc.panelCheck.twOrig) {
        addHatch45(sc, px0 + 0.5, py0 + 0.5, px1 - 0.5, py1 - 0.5, 3.2, "STIFFENER");
        addLeaderCallout(sc, 0.5 * (px0 + px1), 0.5 * (py0 + py1), colX - 4, 0.5 * (py0 + py1), -1, "腹板加厚至t=" + calc.panelCheck.twPanel, { h: 1.65 });
      }

      // 5. 梁端竖向端板（紧贴 colInX 右侧，零穿透！）
      addRect(sc, "STEEL_MAIN", colInX, epY0, epT, epH, { lw: LW.THICK });

      // 6. 柱侧安装定位牛腿 S_lug（位于端板底下方 gap=2mm，三面围焊、顶面不焊！）
      if (lz.useErectionLug) {
        var lugYTop = epY0 - lz.lugGap * s;
        var lugHP = Math.max(2.0, lz.lugH * s);
        var lugProtrude = Math.max(epT * 1.45, 34 * s);
        addRect(sc, "STIFFENER", colInX, lugYTop - lugHP, lugProtrude, lugHP, { lw: LW.MED });
        addLeaderCallout(sc, colInX + lugProtrude * 0.7, lugYTop - lugHP * 0.5, colInX + lugProtrude + 10, lugYTop - lugHP - 2.5, 1, "S_lug -" + lz.lugT + "×" + lz.lugW + "×" + lz.lugH + "(顶面不焊)", { h: 1.6 });
      }

      // 7. 右侧变截面斜梁（上翼缘按坡度，下翼缘略放坡，末端折断线）
      var bx0 = colInX + epT, bx1 = bx0 + bLen;
      var dySl = bLen * slope;
      var bTaper = Math.min(bH * 0.14, 32 * s);
      var yEndTop = yBmTopO + dySl;
      var yEndBot = yBmBotO + dySl + bTaper;
      addLine(sc, "STEEL_MAIN", bx0, yBmTopO, bx1, yEndTop, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", bx0, yBmTopO - bTf, bx1, yEndTop - bTf, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", bx0, yBmBotO, bx1, yEndBot, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", bx0, yBmBotO + bTf, bx1, yEndBot + bTf, { lw: LW.MED });
      addBreakLine(sc, bx1, yEndBot, bx1, yEndTop);

      // 8. S4 外伸小三角加劲肋（根部 15×15 焊缝过焊孔，外尖 15mm 切角）
      if (p.useS4Actual) {
        var s4LMm = Math.max(Math.ceil((ly.extTop || 100) * 1.25 / 10) * 10, num(p.s4L, 140));
        var rL = Math.min(bLen * 0.52, Math.max(10, s4LMm * s));
        var flat = Math.max(1.2, 15 * s);
        var cope4 = Math.max(0.8, 15 * s);
        if (p.nTopExt > 0 && epYTop > yBmTopO + 1) {
          addPoly(sc, "STIFFENER", [
            [bx0 + cope4, yBmTopO + cope4 * slope],
            [bx0, yBmTopO + cope4],
            [bx0, epYTop],
            [bx0 + flat, epYTop],
            [bx0 + rL, yBmTopO + rL * slope]
          ], true, { lw: LW.MED });
          addLeaderCallout(sc, bx0 + rL * 0.45, yBmTopO + (epYTop - yBmTopO) * 0.45, bx0 + rL * 0.65 + 4, epYTop + 7.0, 1, "S4 -" + (p.s4T || 10) + " (" + s4LMm + "×" + ly.extTop + ")", { h: 1.65 });
        }
        if (p.nBotExt > 0 && yBmBotO > epY0 + 1) {
          addPoly(sc, "STIFFENER", [
            [bx0 + cope4, yBmBotO + cope4 * slope],
            [bx0, yBmBotO - cope4],
            [bx0, epY0],
            [bx0 + flat, epY0],
            [bx0 + rL, yBmBotO + rL * slope]
          ], true, { lw: LW.MED });
        }
      }

      // 9. 高强螺栓立面（穿过柱换厚内翼缘与端板）
      ly.rows.forEach(function (rw) {
        var by = epY0 + rw.y * s;
        addBoltElevation(sc, colInX - cTfLocal, by, colInX + epT, by, calc.boltSpec.d * s);
      });

      // 10. 10 项主立面工程尺寸与剖切符号
      // (a) 柱截面高 colSec.h
      addLinearDim(sc, colX, cBotY, colInX - taperDx, cBotY, -4.5, String(colSec.h), { h: 1.8 });
      // (b) 梁端竖向高度 H_bv
      addLinearDim(sc, bx1, yEndBot, bx1, yEndTop, -4.5, String(beamSec.h), { h: 1.8 });
      // (c) 屋面坡度三角 i=1:X
      var slX = bx0 + bLen * 0.55, slY = yBmTopO + bLen * 0.55 * slope + 3.2;
      var slRatio = slope > 1e-4 ? Math.round(1 / slope) : 10;
      addPoly(sc, "DIM", [[slX, slY], [slX + 10, slY], [slX + 10, slY + 10 * slope]], true, { lw: LW.THIN });
      addText(sc, "DIM", slX + 5, slY + 10 * slope + 1.2, "i=1:" + slRatio, 1.7, { align: "center" });
      // (d) 柱内翼缘下部延伸段垂直尺寸链（d_ep_bot + L_col_ext）
      addDimChain(sc,
        [[colInX, yButt], [colInX, epY0], [colInX, yBmBotO]],
        [String(lz.L_col_ext), String(lz.dEpBot)],
        -6.5,
        { h: 1.65 }
      );
      // (e) 上外伸高度 H_ext_top（存在上外伸时标注）
      if (ly.extTop > 0) {
        addLinearDim(sc, colInX, yBmTopO, colInX, epYTop, -5.2, String(ly.extTop), { h: 1.7 });
      }
      // (f) A-A 剖切符号（梁侧向左看端板正面）
      addSectionCutMarker(sc, bx0 + 5.5, epY0 - 4, bx0 + 5.5, epYTop + 4, -1, 0, "A");
      // (g) B-B 水平剖切符号（穿过柱节点域）
      var yBB = 0.5 * (yS1BotTop + yS1TopBot);
      addSectionCutMarker(sc, colX - 4.5, yBB, colInX + epT + 4.5, yBB, 0, -1, "B");
      // (h) 构件编号标注
      addText(sc, "TEXT", colX + cW * 0.5, cBotY + 3.0, "柱 H" + colSec.h + "×" + colSec.b, 1.7, { align: "center" });
      addText(sc, "TEXT", bx0 + bLen * 0.55, 0.5 * (yBmBotO + yBmTopO) + bLen * 0.25 * slope, "梁 H" + beamSec.h + "×" + beamSec.b, 1.7, { align: "center" });

      // 11. 6 处 GB/T 324 国标焊缝符号（短引出线，清晰无重叠）
      var gradeLbl = cfg.weldGrade === "grade1" ? "一级UT100%" : "二级UT20%";
      // W1: 梁上翼缘全熔透坡口焊缝
      addWeldSymbol(sc, bx0, yBmTopO - bTf * 0.5, bx0 + bLen * 0.35, yBmTopO + 6.5, "full_pen", gradeLbl);
      // W2: 梁下翼缘全熔透坡口焊缝
      addWeldSymbol(sc, bx0, yBmBotO + bTf * 0.5, bx0 + bLen * 0.45, yBmBotO - 6.0, "full_pen", gradeLbl);
      // W3: 梁腹板双面角焊缝
      addWeldSymbol(sc, bx0, 0.5 * (yBmBotO + yBmTopO), bx0 + bLen * 0.38, 0.5 * (yBmBotO + yBmTopO) - 6.5, "fillet", "双面hf=" + (p.hfWeb || 8));
      // W4: S1 水平加劲肋与柱翼缘焊缝
      if (p.useS1ColHoriz !== false) {
        addWeldSymbol(sc, colInX - cTfLocal, yS1BotBot + s1TP * 0.5, colX - 5, yS1BotBot - 3.5, "full_pen", "S1全熔透");
      }
      // W5: 柱内翼缘不等厚横向全熔透对接焊缝（1:2.5 削斜）
      if (lz.tFc1 > lz.tFc0) {
        addWeldSymbol(sc, colInX - cTf * 0.5, yButt, colX - 5, yButt - 3.5, "full_pen", "1:2.5削斜 " + gradeLbl);
      }
      // W6: S_lug 三面围焊（顶面不焊）或 S4 双面角焊缝
      if (lz.useErectionLug) {
        addWeldSymbol(sc, colInX, epY0 - (lz.lugGap + lz.lugH) * s, colInX + 14, yButt + 3.5, "fillet", "三面hf=" + lz.lugHf);
      } else if (p.useS4Actual) {
        addWeldSymbol(sc, bx0, yBmTopO + (epYTop - yBmTopO) * 0.5, bx0 + bLen * 0.4, epYTop + 2.5, "fillet", "双面hf=" + Math.max(6, Math.ceil(0.7 * (p.s4T || 10))));
      }

      // 12. 右侧布局：右上 A-A 端板钻孔剖视 + 右下 B-B 柱节点域水平剖面
      var rightStartX = bx1 + gapMid;
      var aaX = rightStartX + 10;
      var bbH = Math.max(colSec.b, p.Bep) * s + 16;
      var aaY = Math.max(box.y + bbH + 22, epY0 + 2);
      // 若垂直空间紧张，自动让 A-A 与 B-B 并列或紧凑上下排布
      if (aaY + epH + 8 > box.y + box.h - 4) {
        aaY = Math.max(box.y + 18, box.y + box.h - epH - 12);
      }
      drawEndplateFrontView(sc, calc, aaX, aaY, s, "A-A 端板钻孔剖视", { beamSec: beamSec });

      // B-B 水平剖面置于 A-A 下方（若空间不足则置于 A-A 右侧或缩放 0.85x 放入）
      var bbY = box.y + 12;
      if (aaY - (bbY + bbH) >= 4) {
        drawPanelZoneSectionBB(sc, calc, colSec, rightStartX + 4, bbY, s);
      } else {
        drawPanelZoneSectionBB(sc, calc, colSec, rightStartX + 4, box.y + 11, s * 0.82);
      }
    } else {
      // ── 边柱平接（柱顶水平端板坐于柱顶 + 梁端竖向靴板 S2） ──
      var cBotH = box.y + 14;
      var hPlateY = box.y + 38;
      addLine(sc, "STEEL_MAIN", colX, cBotH, colX, hPlateY, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", colX + cTf, cBotH, colX + cTf, hPlateY, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", colInX, cBotH, colInX, hPlateY, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", colInX - cTf, cBotH, colInX - cTf, hPlateY, { lw: LW.MED });
      addBreakLine(sc, colX, cBotH, colInX, cBotH);
      addLine(sc, "AXIS", colX, cBotH - 3, colX, hPlateY + bH + 8, { lw: LW.AXIS });

      // 柱顶水平端板 + 梁底水平端板（双端板贴合）
      var hEpW = ly.Lep * s;
      var hEpX0 = colX - ly.extBot * s;
      addRect(sc, "STEEL_MAIN", hEpX0, hPlateY - epT, hEpW, epT, { lw: LW.THICK });
      addRect(sc, "STEEL_MAIN", hEpX0, hPlateY, hEpW, epT, { lw: LW.THICK });

      // 梁端延展至柱外皮 + 竖向封头靴板 S2 + 承压竖肋
      var bmX1 = colInX + bLen;
      var yB0 = hPlateY + epT;
      addLine(sc, "STEEL_MAIN", colX, yB0, bmX1, yB0 + (bmX1 - colX) * slope, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", colX, yB0 + bTf, bmX1, yB0 + bTf + (bmX1 - colX) * slope, { lw: LW.MED });
      addLine(sc, "STEEL_MAIN", colX, yB0 + bH, bmX1, yB0 + bH + (bmX1 - colX) * slope, { lw: LW.THICK });
      addLine(sc, "STEEL_MAIN", colX, yB0 + bH - bTf, bmX1, yB0 + bH - bTf + (bmX1 - colX) * slope, { lw: LW.MED });
      addBreakLine(sc, bmX1, yB0 + (bmX1 - colX) * slope, bmX1, yB0 + bH + (bmX1 - colX) * slope);
      // 柱外皮竖靴板 S2 与柱内翼缘对位承压竖肋
      addRect(sc, "STIFFENER", colX, yB0, Math.max(1.0, (p.s2T || 12) * s), bH, { lw: LW.MED });
      addRect(sc, "STIFFENER", colInX - cTf, yB0 + bTf, cTf, bH - 2 * bTf, { lw: LW.MED });
      addLeaderCallout(sc, colX + cW * 0.5, yB0 + bH, colX + cW * 0.5 + 8, yB0 + bH + 7, 1, "S2竖靴板+承压竖肋 -" + (p.s2T || 12), { h: 1.75 });

      // 竖直高强螺栓
      ly.rows.forEach(function (rw) {
        var bx = hEpX0 + rw.y * s;
        addBoltElevation(sc, bx, hPlateY - epT, bx, hPlateY + epT, calc.boltSpec.d * s);
      });
      var frontX2 = Math.max(bmX1 + 18, box.x + box.w * 0.58);
      drawEndplateFrontView(sc, calc, frontX2, box.y + 24, s, "A-A 水平端板俯视", { beamSec: colSec });
    }

    var modeLbl = isHoriz ? "端板平接" : (capMode === "flush_top" ? "竖接·屋面齐平" : "竖接·标准上外伸");
    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + modeLbl + ")", "1:" + detailScale);
  }

  // (2) J-M 多跨中柱顶刚接节点（完整绘制左侧斜梁 + 左端板 + 中柱 + 右端板 + 右斜梁，保留真实屋谷/单坡/屋脊坡度！）
  function drawMidColJointDetail(sc, group, box, s, detailScale, cfg) {
    var calc = group.calc;
    var p = calc.params;
    var ly = calc.layout;
    var rep = group.rep;
    var colSec = rep.colSec || { h: 450, b: 220, tw: 8, tf: 12 };
    var bmLSec = rep.beamLSec || { h: 480, b: 220, tw: 8, tf: 12 };
    var bmRSec = rep.beamRSec || bmLSec;
    var slL = num(rep.slopeL, -0.08); // 左梁左→右进入中柱坡度（屋谷为负！）
    var slR = num(rep.slopeR, +0.08); // 右梁左→右离开中柱坡度（屋谷为正！）

    var epT = Math.max(1.3, p.tep * s);
    var epH = ly.Lep * s;
    var cW = colSec.h * s;
    var cTf = Math.max(0.9, colSec.tf * s);
    var cTfLocal = Math.max(cTf, p.colFlangeMatch === "match_ep" ? p.tep * s : cTf);
    var bTf = Math.max(0.9, bmLSec.tf * s);
    var bLen = Math.min(box.w * 0.17, Math.max(24, 340 * s));

    var baseY = box.y + 22;
    var colCx = box.x + box.w * 0.31;
    var colXL = colCx - cW * 0.5;
    var colXR = colCx + cW * 0.5;
    var epY0 = baseY + 12;
    var epYTop = epY0 + epH;
    var yBmBotO = epY0 + ly.yFlangeBotOuter * s;
    var yBmTopO = epY0 + ly.yFlangeTopOuter * s;

    // 柱顶标高（按左右坡度折线贴合屋谷/屋脊，且不低于端板顶）
    var colTopL = Math.max(yBmTopO, epYTop);
    var colTopR = Math.max(yBmTopO, epYTop);
    var colTopMid = Math.max(colTopL + (cW * 0.5) * slL, colTopR - (cW * 0.5) * slR, epYTop);
    var cBotY = baseY - 10;

    // 中柱轮廓 + 双侧翼缘局部等厚换板 + 中心轴线
    addPoly(sc, "STEEL_MAIN", [
      [colXL, cBotY], [colXL, colTopL], [colCx, colTopMid], [colXR, colTopR], [colXR, cBotY]
    ], false, { lw: LW.THICK });
    addBreakLine(sc, colXL, cBotY, colXR, cBotY);
    addLine(sc, "STEEL_MAIN", colXL + cTfLocal, yBmBotO, colXL + cTfLocal, colTopL, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", colXL + cTf, cBotY, colXL + cTf, yBmBotO, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", colXR - cTfLocal, yBmBotO, colXR - cTfLocal, colTopR, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", colXR - cTf, cBotY, colXR - cTf, yBmBotO, { lw: LW.MED });
    addLine(sc, "AXIS", colCx, cBotY - 3, colCx, colTopMid + 6, { lw: LW.AXIS });

    // S2 双坡折线柱顶冠板
    var capT = Math.max(1.0, (p.s2T || 12) * s);
    addPoly(sc, "STIFFENER", [
      [colXL, colTopL], [colCx, colTopMid], [colXR, colTopR],
      [colXR, colTopR + capT], [colCx, colTopMid + capT], [colXL, colTopL + capT]
    ], true, { lw: LW.MED });

    // S1 贯通柱腹板两道水平加劲肋（顶紧左右柱翼缘内皮）
    var s1T = Math.max(0.9, (p.s1T || bmLSec.tf) * s);
    addCopeStiffenerRect(sc, colXL + cTfLocal, yBmTopO - bTf, colXR - cTfLocal, yBmTopO - bTf + s1T, 0.9);
    addCopeStiffenerRect(sc, colXL + cTfLocal, yBmBotO, colXR - cTfLocal, yBmBotO + s1T, 0.9);

    // ── 左侧端板 + 左侧斜梁（带真实带符号坡度 slL！） ──
    addRect(sc, "STEEL_MAIN", colXL - epT, epY0, epT, epH, { lw: LW.THICK });
    var lx0 = colXL - epT, lx1 = lx0 - bLen;
    var dyL = -bLen * slL; // 向左走 dx = -bLen
    addLine(sc, "STEEL_MAIN", lx0, yBmTopO, lx1, yBmTopO + dyL, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", lx0, yBmTopO - bTf, lx1, yBmTopO - bTf + dyL, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", lx0, yBmBotO, lx1, yBmBotO + dyL, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", lx0, yBmBotO + bTf, lx1, yBmBotO + bTf + dyL, { lw: LW.MED });
    addBreakLine(sc, lx1, yBmBotO + dyL, lx1, yBmTopO + dyL);

    // ── 右侧端板 + 右侧斜梁（带真实带符号坡度 slR！） ──
    addRect(sc, "STEEL_MAIN", colXR, epY0, epT, epH, { lw: LW.THICK });
    var rx0 = colXR + epT, rx1 = rx0 + bLen;
    var dyR = bLen * slR;
    addLine(sc, "STEEL_MAIN", rx0, yBmTopO, rx1, yBmTopO + dyR, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", rx0, yBmTopO - bTf, rx1, yBmTopO - bTf + dyR, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", rx0, yBmBotO, rx1, yBmBotO + dyR, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", rx0, yBmBotO + bTf, rx1, yBmBotO + bTf + dyR, { lw: LW.MED });
    addBreakLine(sc, rx1, yBmBotO + dyR, rx1, yBmTopO + dyR);

    // 左右双侧外伸背肋 S4
    if (p.useS4Actual) {
      var rL = Math.min(bLen * 0.55, Math.max(8, (p.s4L || 130) * s));
      var flt = Math.max(1.2, 28 * s);
      if (p.nTopExt > 0 && epYTop > yBmTopO + 1) {
        addPoly(sc, "STIFFENER", [[lx0, yBmTopO], [lx0, epYTop], [lx0 - flt, epYTop], [lx0 - rL, yBmTopO - rL * slL]], true, { lw: LW.MED });
        addPoly(sc, "STIFFENER", [[rx0, yBmTopO], [rx0, epYTop], [rx0 + flt, epYTop], [rx0 + rL, yBmTopO + rL * slR]], true, { lw: LW.MED });
      }
      if (p.nBotExt > 0 && yBmBotO > epY0 + 1) {
        addPoly(sc, "STIFFENER", [[lx0, yBmBotO], [lx0, epY0], [lx0 - flt, epY0], [lx0 - rL, yBmBotO - rL * slL]], true, { lw: LW.MED });
        addPoly(sc, "STIFFENER", [[rx0, yBmBotO], [rx0, epY0], [rx0 + flt, epY0], [rx0 + rL, yBmBotO + rL * slR]], true, { lw: LW.MED });
      }
    }

    // 左右双侧高强螺栓
    ly.rows.forEach(function (rw) {
      var by = epY0 + rw.y * s;
      addBoltElevation(sc, colXL - epT, by, colXL + cTfLocal, by, calc.boltSpec.d * s);
      addBoltElevation(sc, colXR - cTfLocal, by, colXR + epT, by, calc.boltSpec.d * s);
    });

    // 右侧端板正面大样 A-A
    var frontX = Math.max(rx1 + 14, box.x + box.w * 0.62);
    drawEndplateFrontView(sc, calc, frontX, epY0, s, "端板正面 A-A");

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

    var epT = Math.max(1.3, p.tep * s);
    var epH = ly.Lep * s;
    var bTf = Math.max(0.9, bmLSec.tf * s);
    var bLen = Math.min(box.w * 0.22, Math.max(28, 380 * s));

    var midX = box.x + box.w * 0.30;
    var baseY = box.y + 22;
    var epY0 = baseY + 10;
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

    // 左右双侧 S4 外伸梯形背肋（彻底补齐屋脊/拼接左侧 S4！）
    if (p.useS4Actual) {
      var rL = Math.min(bLen * 0.55, Math.max(9, (p.s4L || 140) * s));
      var flt = Math.max(1.3, 30 * s);
      if (p.nTopExt > 0 && epYTop > yBmTopO + 1) {
        rPoly("STIFFENER", [[lx0, yBmTopO], [lx0, epYTop], [lx0 - flt, epYTop], [lx0 - rL, yBmTopO + rL * slL]], true, { lw: LW.MED });
        rPoly("STIFFENER", [[rx0, yBmTopO], [rx0, epYTop], [rx0 + flt, epYTop], [rx0 + rL, yBmTopO + rL * slR]], true, { lw: LW.MED });
      }
      if (p.nBotExt > 0 && yBmBotO > epY0 + 1) {
        rPoly("STIFFENER", [[lx0, yBmBotO], [lx0, epY0], [lx0 - flt, epY0], [lx0 - rL, yBmBotO + rL * slL]], true, { lw: LW.MED });
        rPoly("STIFFENER", [[rx0, yBmBotO], [rx0, epY0], [rx0 + flt, epY0], [rx0 + rL, yBmBotO + rL * slR]], true, { lw: LW.MED });
      }
    }

    // 对称高强螺栓立面
    ly.rows.forEach(function (rw) {
      var by = epY0 + rw.y * s;
      var bp1 = rotPt(midX - epT, by), bp2 = rotPt(midX + epT, by);
      addBoltElevation(sc, bp1[0], bp1[1], bp2[0], bp2[1], calc.boltSpec.d * s);
    });

    // 焊缝符号
    var wTop = rotPt(rx0, yBmTopO - bTf * 0.5);
    addWeldSymbol(sc, wTop[0], wTop[1], wTop[0] + 10, wTop[1] + 8, "full_pen", cfg.weldGrade === "grade1" ? "一级UT100%" : "二级UT20%");

    // 右侧布置端板正面图 A-A
    var frontX = Math.max(rx1 + 14, box.x + box.w * 0.62);
    drawEndplateFrontView(sc, calc, frontX, epY0, s, "端板正面 A-A");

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
    addCopeStiffenerRect(sc, cx - cW * 0.5 + cTf, yCap - 140 * s, cx + cW * 0.5 - cTf, yCap, 0.8);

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

  // (5) ZJ 钢柱脚节点（23G518-1 施工图深度：楔形柱双线翼缘 + 轴线偏心 + 弯钩锚栓/大垫板/双螺母 + 50mm 灌浆层 + 双视图抗剪键）
  function drawBaseJointDetail(sc, group, box, s, detailScale, cfg) {
    var calc = group.calc;
    var bp = calc.params;
    var rep = group.rep;
    var colSec = rep.colSec || { h: 400, b: 220, tw: 8, tf: 12 };
    var Lbase = num(bp.Lbase, 560), Bbase = num(bp.Bbase, 360), tBase = num(bp.tBase, 22);
    var isFixed = !!calc.isFixed;
    var isBoot = isFixed && bp.baseStyle === "boot";
    var isOuter = !!rep.isOuter;

    var lbP = Lbase * s, bbP = Bbase * s, tbP = Math.max(1.5, tBase * s);
    var cH = colSec.h * s, cB = colSec.b * s, cTf = Math.max(0.9, colSec.tf * s), cTw = Math.max(0.6, colSec.tw * s);
    var groutH = Math.max(2.6, 50 * s);
    var colDrawH = Math.min(box.h * 0.34, Math.max(30, 440 * s));
    var embedP = Math.min(20, Math.max(12, 240 * s));

    // ── 左半区：柱脚正立面 ──
    var ex = box.x + box.w * 0.27;
    var yFoundTop = box.y + 34;
    var yGroutTop = yFoundTop + groutH;
    var yBaseTop = yGroutTop + tbP;
    var xBaseL = ex - lbP * 0.5, xBaseR = ex + lbP * 0.5;
    var xColL = ex - cH * 0.5, xColR = ex + cH * 0.5;
    // 边柱定位轴线压外翼缘外皮，中柱居中（与立面图 100% 同步！）
    var xAxis = isOuter ? (rep.side === "R" ? xColR : xColL) : ex;
    var taperTop = isOuter ? Math.min(cH * 0.14, 35 * s) : 0;

    // 混凝土基础顶面线 + 50mm 二次灌浆层（45°细斜线填充） + 地坪以下混凝土保护包裹示意
    addLine(sc, "HIDDEN", xBaseL - 10, yFoundTop, xBaseR + 10, yFoundTop, { lw: LW.MED, dash: "" });
    addRect(sc, "HIDDEN", xBaseL, yFoundTop, lbP, groutH, { lw: LW.THIN, dash: "" });
    addHatch45(sc, xBaseL, yFoundTop, xBaseR, yGroutTop, 2.4, "HIDDEN");
    addText(sc, "DIM", xBaseR + 3, yFoundTop + groutH * 0.3, "50厚细石混凝土灌浆层", 1.7);
    // 混凝土包裹保护示意（高出底板 150mm）
    var wrapH = Math.min(colDrawH * 0.45, Math.max(9, 150 * s));
    addPoly(sc, "HIDDEN", [[xBaseL - 4, yFoundTop], [xBaseL - 4, yBaseTop + wrapH], [xBaseR + 4, yBaseTop + wrapH], [xBaseR + 4, yFoundTop]], false, { lw: LW.AXIS });

    // 底板（粗实线）
    addRect(sc, "STEEL_MAIN", xBaseL, yGroutTop, lbP, tbP, { lw: LW.THICK });

    // 抗剪键（立面槽钢/工字钢伸入基础预留槽）
    if (bp.useShearKey) {
      var kW = Math.max(3.5, num(bp.keyB, 100) * s * 0.5);
      var kD = Math.max(5.0, num(bp.keyD, 80) * s);
      addRect(sc, "STIFFENER", ex - kW * 0.5, yGroutTop - kD, kW, kD, { lw: LW.MED });
      addText(sc, "STIFFENER", ex + kW * 0.5 + 1.5, yGroutTop - kD * 0.6, "抗剪键", 1.7);
    }

    // 楔形钢柱立面 + 双线翼缘 + 顶部锯齿折断线 + 轴线
    var xTopL = (isOuter && rep.side === "L") ? xColL : (xColL - taperTop);
    var xTopR = (isOuter && rep.side === "R") ? xColR : (xColR + taperTop);
    addLine(sc, "STEEL_MAIN", xColL, yBaseTop, xTopL, yBaseTop + colDrawH, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", xColL + cTf, yBaseTop, xTopL + cTf, yBaseTop + colDrawH, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", xColR, yBaseTop, xTopR, yBaseTop + colDrawH, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", xColR - cTf, yBaseTop, xTopR - cTf, yBaseTop + colDrawH, { lw: LW.MED });
    addBreakLine(sc, xTopL, yBaseTop + colDrawH, xTopR, yBaseTop + colDrawH);
    addLine(sc, "AXIS", xAxis, yFoundTop - embedP - 4, xAxis, yBaseTop + colDrawH + 6, { lw: LW.AXIS });

    // 靴梁 / 平板刚接加劲肋
    if (isBoot) {
      var bootH = Math.min(colDrawH * 0.72, Math.max(12, num(bp.bootH, 260) * s));
      var bootTopT = Math.max(1.1, num(bp.bootTopT, 20) * s);
      addRect(sc, "STIFFENER", xBaseL, yBaseTop, lbP, bootH, { lw: LW.MED });
      addRect(sc, "STIFFENER", xBaseL, yBaseTop + bootH, (xColL - xBaseL), bootTopT, { lw: LW.MED });
      addRect(sc, "STIFFENER", xColR, yBaseTop + bootH, (xBaseR - xColR), bootTopT, { lw: LW.MED });
      addText(sc, "STIFFENER", xBaseL - 1.5, yBaseTop + bootH * 0.5, "靴梁h=" + num(bp.bootH, 260), 1.8, { align: "right" });
    } else if (isFixed) {
      var stH = Math.min(colDrawH * 0.55, Math.max(10, num(bp.stiffH, 200) * s));
      addPoly(sc, "STIFFENER", [[xColL, yBaseTop], [xBaseL + 2, yBaseTop], [xColL, yBaseTop + stH]], true, { lw: LW.MED });
      addPoly(sc, "STIFFENER", [[xColR, yBaseTop], [xBaseR - 2, yBaseTop], [xColR, yBaseTop + stH]], true, { lw: LW.MED });
    }

    // 地脚锚栓立面（J形弯钩 + 大垫板 -80×80×20 + 双螺母）
    var ancOff = isFixed ? (lbP * 0.39) : Math.min(cH * 0.32, lbP * 0.25);
    var ancTopY = isBoot ? (yBaseTop + Math.min(colDrawH * 0.72, Math.max(12, num(bp.bootH, 260) * s)) + Math.max(1.1, num(bp.bootTopT, 20) * s)) : yBaseTop;
    addAnchorBoltElev(sc, ex - ancOff, ancTopY, tbP + (ancTopY - yBaseTop), embedP, (bp.anchorD || 24) * s);
    addAnchorBoltElev(sc, ex + ancOff, ancTopY, tbP + (ancTopY - yBaseTop), embedP, (bp.anchorD || 24) * s);

    // 立面尺寸链与标高
    addElevMarker(sc, xBaseL - 2, yFoundTop, "-0.200", true);
    addElevMarker(sc, xBaseL - 2, yGroutTop, "-0.150", true);
    addLinearDim(sc, xBaseL, yFoundTop, xBaseR, yFoundTop, -embedP - 3.5, String(Lbase), { h: 2.1 });
    addWeldSymbol(sc, xColR, yBaseTop + 0.5, xColR + 12, yBaseTop + 10, "fillet", "hf=" + Math.max(8, colSec.tf));

    // ── 右半区：底板平面图 1-1（含柱H截面 + 锚栓大垫板 + 抗剪键虚线投影 + 轴线偏心定位） ──
    var px0 = box.x + box.w * 0.60;
    var py0 = box.y + 24;
    var pCx = px0 + lbP * 0.5, pCy = py0 + bbP * 0.5;
    var pAxisX = isOuter ? (rep.side === "R" ? (pCx + cH * 0.5) : (pCx - cH * 0.5)) : pCx;

    addRect(sc, "STEEL_MAIN", px0, py0, lbP, bbP, { lw: LW.THICK });
    addLine(sc, "AXIS", px0 - 4, pCy, px0 + lbP + 4, pCy, { lw: LW.AXIS });
    addLine(sc, "AXIS", pAxisX, py0 - 4, pAxisX, py0 + bbP + 4, { lw: LW.AXIS });

    // H 型钢柱截面投影
    addRect(sc, "STEEL_MAIN", pCx - cH * 0.5, pCy - cB * 0.5, cTf, cB, { lw: LW.MED });
    addRect(sc, "STEEL_MAIN", pCx + cH * 0.5 - cTf, pCy - cB * 0.5, cTf, cB, { lw: LW.MED });
    addRect(sc, "STEEL_MAIN", pCx - cH * 0.5 + cTf, pCy - cTw * 0.5, cH - 2 * cTf, cTw, { lw: LW.MED });

    // 抗剪键虚线投影（平面图同步绘制！）
    if (bp.useShearKey) {
      var kpW = Math.max(4, num(bp.keyB, 100) * s * 0.5);
      var kpH = Math.max(6, num(bp.keyB, 160) * s * 0.8);
      addRect(sc, "HIDDEN", pCx - kpW * 0.5, pCy - kpH * 0.5, kpW, kpH, { lw: LW.AXIS });
      addText(sc, "HIDDEN", pCx, pCy - kpH * 0.5 - 2.0, "抗剪键投影", 1.6, { align: "center" });
    }

    // 锚栓孔 + 大垫板方框
    var ayOff = bbP * 0.34;
    var nPerSide = Math.max(2, num(bp.nAnchorSide, 2));
    var ancR = Math.max(1.0, (bp.anchorD || 24) * 0.5 * s);
    var padSz = Math.max(3.8, 80 * s);
    [-ancOff, ancOff].forEach(function (dxA) {
      for (var k = 0; k < nPerSide; k++) {
        var frac = nPerSide === 1 ? 0 : (-1 + 2 * k / (nPerSide - 1));
        var axP = pCx + dxA, ayP = pCy + frac * ayOff;
        addRect(sc, "STIFFENER", axP - padSz * 0.5, ayP - padSz * 0.5, padSz, padSz, { lw: LW.THIN });
        addBoltPlan(sc, axP, ayP, ancR, false);
      }
    });

    // 平面轴线偏心定位尺寸链 + 总宽/总长
    var dLeft = Math.round((pAxisX - px0) / s);
    var dRight = Math.round(Lbase - dLeft);
    if (dLeft > 5 && dRight > 5) {
      addDimChain(sc, [[px0, py0], [pAxisX, py0], [px0 + lbP, py0]], [String(dLeft), String(dRight)], -4.8, { h: 1.9, auditTag: "base_plan_ecc", auditTotal: Lbase });
    }
    addLinearDim(sc, px0, py0, px0 + lbP, py0, -9.8, String(Lbase), { h: 2.0 });
    addLinearDim(sc, px0 + lbP, py0, px0 + lbP, py0 + bbP, -5.2, String(Bbase), { h: 2.0 });

    addText(sc, "TEXT", pCx, py0 + bbP + 3.2, "底板平面 1-1  PL-" + tBase + "×" + Bbase + "×" + Lbase, 2.0, { align: "center" });
    addText(sc, "TEXT", pCx, py0 - 14.5, calc.nAnchors + "M" + (bp.anchorD || 24) + " 锚栓(垫板-80×80×20)", 1.9, { align: "center" });

    var styleLbl = isFixed ? (isBoot ? "靴梁式刚接" : "平板加劲刚接") : "平板铰接";
    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title + " (" + styleLbl + ")", "1:" + detailScale);
  }

  // (6) J-C 吊车实腹 H 型钢牛腿节点（柱双线翼缘 + 变截面牛腿双线翼缘 + S9 三组加劲板 + 轮压定位）
  function drawCorbelJointDetail(sc, group, box, s, detailScale) {
    var calc = group.calc;
    var p = calc.params;
    var colSec = group.rep.colSec || { h: 600, b: 250, tw: 10, tf: 14 };
    var cW = colSec.h * s, cTf = Math.max(0.9, colSec.tf * s);
    var cantP = p.cantL * s, hR = p.hRoot * s, hT = p.hTip * s, cbf = Math.max(0.9, p.tfCorbel * s);
    var eccP = p.eccMm * s;

    var colX = box.x + 22;
    var yBot = box.y + 18;
    var yTop = box.y + box.h - 22;
    var yCorbTop = yBot + (yTop - yBot) * 0.62;

    // 柱立面双线翼缘 + 上下折断线
    addLine(sc, "STEEL_MAIN", colX, yBot, colX, yTop, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", colX + cTf, yBot, colX + cTf, yTop, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", colX + cW, yBot, colX + cW, yTop, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", colX + cW - cTf, yBot, colX + cW - cTf, yTop, { lw: LW.MED });
    addBreakLine(sc, colX, yBot, colX + cW, yBot);
    addBreakLine(sc, colX, yTop, colX + cW, yTop);

    // 变截面实腹 H 型钢牛腿（双线上下翼缘 + 外端封头板）
    var x0 = colX + cW, x1 = x0 + cantP;
    addPoly(sc, "STEEL_MAIN", [[x0, yCorbTop], [x1, yCorbTop], [x1, yCorbTop - hT], [x0, yCorbTop - hR]], true, { lw: LW.THICK });
    addLine(sc, "STEEL_MAIN", x0, yCorbTop - cbf, x1 - cbf, yCorbTop - cbf, { lw: LW.MED });
    addLine(sc, "STEEL_MAIN", x0, yCorbTop - hR + cbf, x1 - cbf, yCorbTop - hT + cbf, { lw: LW.MED });

    // S9 三组加劲板：柱腹板对位水平通长肋 + 轨道中心轮压竖向支承肋 + 悬臂封头板
    var ribT = Math.max(0.9, p.colRibT * s);
    addCopeStiffenerRect(sc, colX + cTf, yCorbTop - cbf, x0 - cTf, yCorbTop - cbf + ribT, 0.9);
    addCopeStiffenerRect(sc, colX + cTf, yCorbTop - hR, x0 - cTf, yCorbTop - hR + ribT, 0.9);
    var xRail = x0 + eccP;
    var hAtRail = hR - (hR - hT) * (eccP / Math.max(1, cantP));
    addCopeStiffenerRect(sc, xRail - ribT * 0.5, yCorbTop - hAtRail + cbf, xRail + ribT * 0.5, yCorbTop - cbf, 0.8);
    addRect(sc, "STIFFENER", x1 - Math.max(0.9, p.endCapT * s), yCorbTop - hT, Math.max(0.9, p.endCapT * s), hT, { lw: LW.MED });

    // 轨道中心线与轮压 Dmax 箭头
    addLine(sc, "AXIS", xRail, yCorbTop - hAtRail - 5, xRail, yCorbTop + 14, { lw: LW.AXIS });
    addLine(sc, "WELD_SYM", xRail, yCorbTop + 12, xRail, yCorbTop + 1, { lw: LW.MED });
    addPoly(sc, "WELD_SYM", [[xRail, yCorbTop + 1], [xRail - 1.4, yCorbTop + 4], [xRail + 1.4, yCorbTop + 4]], true, { lw: LW.THIN });
    addText(sc, "WELD_SYM", xRail + 2, yCorbTop + 9, "Dmax=" + fx(p.Dmax, 0) + "kN (e=" + p.eccMm + ")", 2.0);

    addLinearDim(sc, x0, yCorbTop, x1, yCorbTop, 5.5, String(p.cantL), { h: 2.0 });
    addLinearDim(sc, x0, yCorbTop - hR, x0, yCorbTop, -cantP - 6, String(p.hRoot), { h: 2.0 });
    addWeldSymbol(sc, x0, yCorbTop - cbf * 0.5, x0 - cW * 0.5, yCorbTop + 11, "full_pen", "二级全熔透");

    addDetailTitle(sc, box.x + box.w * 0.5, box.y + 3.5, "[" + group.code + "] " + group.title, "1:" + detailScale);
  }

  // 节点大样路由分发（估算真实所需毫米尺寸并按真实比例绘制，绝不虚标比例！）
  function estimateJointPaperSize(group, s) {
    var calc = group.calc;
    if (group.kind === "ZJ") {
      var lb = num(calc.params.Lbase, 560), bb = num(calc.params.Bbase, 360);
      return { w: Math.max(150, lb * s * 2.6 + 48), h: Math.max(105, Math.max(bb, 680) * s + 52) };
    }
    if (group.kind === "J-C") {
      return { w: Math.max(140, (num(calc.params.cantL, 700) + 600) * s + 44), h: Math.max(105, num(calc.params.hRoot, 500) * s * 2.2 + 44) };
    }
    if (group.kind === "J-M" && calc.isRocker) {
      return { w: Math.max(150, 950 * s + 46), h: Math.max(105, 850 * s + 44) };
    }
    var lep = calc.layout ? calc.layout.Lep : 650;
    var bep = calc.params ? num(calc.params.Bep, 240) : 240;
    var lColExt = (calc.lowerZone && calc.lowerZone.L_col_ext) ? calc.lowerZone.L_col_ext : 190;
    if (group.kind === "J-E") {
      return {
        w: Math.max(185, ((bep + 1250) * s) + 54),
        h: Math.max(132, (lep + lColExt + 160) * s + 56)
      };
    }
    var multW = (group.kind === "J-M" || group.kind === "J-R" || group.kind === "J-S") ? 1.15 : 1.0;
    return {
      w: Math.max(165, ((bep + 1050 * multW) * s) + 46),
      h: Math.max(110, lep * s + 52)
    };
  }

  function drawJointDetailCell(sc, group, box, s, detailScale, cfg) {
    addRect(sc, "TABLE", box.x, box.y, box.w, box.h, { lw: LW.THIN });
    sc.hitBoxes.push({ x: box.x, y: box.y, w: box.w, h: box.h, groupCode: group.code });
    if (!group || !group.calc) { return; }

    // 纯净施工图面：不在 CAD 图框内输出软件 UI 状态串 (✔ η=...)，仅保留右上角工地套数标注
    if (group.count > 1) {
      addText(sc, "TEXT", box.x + box.w - 3.5, box.y + box.h - 4.5, "共" + group.count + "处", 1.9, { align: "right" });
    }

    if (group.kind === "ZJ") {
      drawBaseJointDetail(sc, group, box, s, detailScale, cfg);
    } else if (group.kind === "J-C") {
      drawCorbelJointDetail(sc, group, box, s, detailScale);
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
  // 7. 材料汇总简表 & 设计总说明
  // =========================================================================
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
    var lines = [
      "1. 本图为单榀二维门式刚架设计详图，依据 GB 51022-2015、GB 50017-2017、JGJ 82-2011、23G518-1 编制。",
      "2. 定位基准：" + alignTxt + "；屋面斜梁全跨上翼缘顶皮共线平齐，标高均指钢梁顶皮/柱底板顶面。",
      "3. 主刚架及节点板材采用 " + cfg.steelGrade + "，冲击韧性满足现行国标；高强螺栓采用 " + cfg.boltGrade + " 扭剪型/大六角头（" + (cfg.boltWorkType === "bearing" ? "承压型" : ("摩擦型 μ=" + cfg.muFriction)) + "）。",
      "4. 端板与梁翼缘对接焊缝按" + (cfg.weldGrade === "grade1" ? "一级（100%UT）" : "二级（20%UT）") + "全熔透施焊；腹板与端板采用双面角焊缝，其余焊缝按构造满焊。",
      "5. 节点域柱内翼缘采用与端板等厚钢板局部替换，与柱原翼缘对接处按 1:2.5 坡度削斜；加劲肋内角统一切角 20×20mm。",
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
  // 8. 真比例图纸总控排版（支持 PKPM 标准分图模式 & 单张合图模式）
  // =========================================================================
  function chooseTrueDetailScale(groups, availW, availH, reqScale) {
    var candidates = [reqScale || 10, 12, 15, 20, 25].filter(function (v, idx, arr) { return v > 0 && arr.indexOf(v) === idx; });
    candidates.sort(function (a, b) { return a - b; });
    var n = Math.max(1, groups.length);
    for (var ci = 0; ci < candidates.length; ci++) {
      var scDen = candidates[ci];
      var s = 1 / scDen;
      var maxCellW = 0, maxCellH = 0;
      groups.forEach(function (g) {
        var sz = estimateJointPaperSize(g, s);
        if (sz.w > maxCellW) { maxCellW = sz.w; }
        if (sz.h > maxCellH) { maxCellH = sz.h; }
      });
      var cols = Math.max(1, Math.floor((availW + 6) / (maxCellW + 6)));
      var rows = Math.ceil(n / cols);
      if (rows * maxCellH + (rows - 1) * 6 <= availH + 2) {
        return { detailScale: scDen, cols: cols, rows: rows };
      }
    }
    var fallbackCols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(n))));
    return { detailScale: candidates[candidates.length - 1], cols: fallbackCols, rows: Math.ceil(n / fallbackCols) };
  }

  function buildPortalDetailScene(result, opts) {
    var cfg = Object.assign({}, result.config || {}, opts || {});
    var layoutMode = cfg.sheetLayoutMode || "split";
    var activeSheet = cfg.activeSheet || "elev";
    var groups = result.groups || [];
    var reqDetailScale = Number(cfg.detailScale || 10);
    var sheetKey = cfg.sheetSize || "A1";

    // 若为分图模式且查看节点详图页，节点多时自动升级图幅以坚守 1:10 真比例
    var isDetailSheet = (activeSheet === "details" || activeSheet === "detail");
    if (layoutMode === "split" && isDetailSheet && groups.length > 6 && sheetKey === "A1") {
      sheetKey = "A0";
    }

    var sh = SHEETS[sheetKey] || SHEETS.A1;
    var sc = createScene(sheetKey, cfg.theme || "dark", {
      layoutMode: layoutMode,
      activeSheet: activeSheet,
      frameTag: result.frameTag
    });

    var innerX = sc.bindLeft + 4;
    var innerY = sc.margin + 4;
    var innerW = sc.width - sc.bindLeft - sc.margin - 8;
    var innerH = sc.height - sc.margin * 2 - 8;
    var titleReserveH = 38;

    if (layoutMode === "split" && activeSheet === "elev") {
      // ── PKPM 分图 1：整幅面舒展立面图 + 材料表 + 设计总说明 ──
      drawBorderAndTitleBlock(sc, result, "门式刚架立面图", "S-" + result.frameTag + "-01");
      var topH = innerH * 0.62;
      var botH = innerH - topH - 6;
      if (cfg.showElev !== false) {
        drawFrameElevation(sc, result, { x: innerX, y: innerY + botH + 6, w: innerW, h: topH }, cfg);
      }
      var bomW = innerW * 0.44;
      var notesW = innerW - bomW - 6 - 190;
      if (cfg.showBom !== false) {
        drawBomTable(sc, result, { x: innerX, y: innerY, w: bomW, h: botH });
      }
      if (cfg.showNotes !== false && notesW > 120) {
        drawDesignNotes(sc, result, { x: innerX + bomW + 6, y: innerY, w: notesW, h: botH });
      } else if (cfg.showNotes !== false) {
        drawDesignNotes(sc, result, { x: innerX + bomW + 6, y: innerY + titleReserveH, w: innerW - bomW - 6, h: botH - titleReserveH });
      }
      sc.audit.actualDetailScale = reqDetailScale;
      return sc;
    }

    if (layoutMode === "split" && isDetailSheet) {
      // ── PKPM 分图 2：100% 整幅面真比例主节点大样图 ──
      drawBorderAndTitleBlock(sc, result, "主节点设计详图", "S-" + result.frameTag + "-02");
      var areaH = innerH - titleReserveH - 4;
      var fit = chooseTrueDetailScale(groups, innerW, areaH, reqDetailScale);
      sc.audit.actualDetailScale = fit.detailScale;
      var sDet = 1 / fit.detailScale;
      var gap = 6;
      var cellW = (innerW - (fit.cols - 1) * gap) / fit.cols;
      var cellH = (areaH - (fit.rows - 1) * gap) / fit.rows;
      groups.forEach(function (g, idx) {
        var r = Math.floor(idx / fit.cols), c = idx % fit.cols;
        var bx = innerX + c * (cellW + gap);
        var by = innerY + innerH - (r + 1) * cellH - r * gap;
        drawJointDetailCell(sc, g, { x: bx, y: by, w: cellW, h: cellH }, sDet, fit.detailScale, cfg);
      });
      return sc;
    }

    // ── 单张合图模式（立面 + 材料/说明 + 真比例大样，绝不虚标比例） ──
    drawBorderAndTitleBlock(sc, result, "门式刚架设计详图", "S-" + result.frameTag + "-01");
    var leftW = innerW * 0.44;
    var rightW = innerW - leftW - 6;
    var elevH = innerH * 0.50;
    var bomH = innerH * 0.27;
    var noteH = innerH - elevH - bomH - 10;

    if (cfg.showElev !== false) {
      drawFrameElevation(sc, result, { x: innerX, y: innerY + innerH - elevH, w: leftW, h: elevH }, cfg);
    }
    if (cfg.showBom !== false) {
      drawBomTable(sc, result, { x: innerX, y: innerY + noteH + 5, w: leftW, h: bomH });
    }
    if (cfg.showNotes !== false) {
      drawDesignNotes(sc, result, { x: innerX, y: innerY, w: leftW, h: noteH });
    }
    if (cfg.showDetails !== false && groups.length) {
      var detAvailH = innerH - titleReserveH - 4;
      var fitC = chooseTrueDetailScale(groups, rightW, detAvailH, reqDetailScale);
      sc.audit.actualDetailScale = fitC.detailScale;
      var sDetC = 1 / fitC.detailScale;
      var gapC = 5;
      var cellWC = (rightW - (fitC.cols - 1) * gapC) / fitC.cols;
      var cellHC = (detAvailH - (fitC.rows - 1) * gapC) / fitC.rows;
      groups.forEach(function (g, idx) {
        var r = Math.floor(idx / fitC.cols), c = idx % fitC.cols;
        var bx = innerX + leftW + 6 + c * (cellWC + gapC);
        var by = innerY + innerH - (r + 1) * cellHC - r * gapC;
        drawJointDetailCell(sc, g, { x: bx, y: by, w: cellWC, h: cellHC }, sDetC, fitC.detailScale, cfg);
      });
    }
    return sc;
  }

  // 构建单节点弹窗实时预览小场景（< 15ms 联动）
  function buildSingleJointPreviewScene(group, cfg) {
    var sc = createScene("A2", (cfg && cfg.theme) || "dark");
    sc.width = 240;
    sc.height = 175;
    sc.margin = 4;
    sc.bindLeft = 4;
    var fit = chooseTrueDetailScale([group], 232, 167, (cfg && cfg.detailScale) || 10);
    sc.audit.actualDetailScale = fit.detailScale;
    drawJointDetailCell(sc, group, { x: 4, y: 4, w: 232, h: 167 }, 1 / fit.detailScale, fit.detailScale, cfg || {});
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
    out.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + fx(sc.width, 1) + ' ' + fx(H, 1) + '" class="pd-svg-canvas" style="background:' + bg + '">');
    out.push('<rect x="0" y="0" width="' + fx(sc.width, 1) + '" height="' + fx(H, 1) + '" fill="' + bg + '"/>');

    (sc.entities || []).forEach(function (e) {
      var st = styles[e.layer] || styles.TEXT;
      var lw = e.lw != null ? e.lw : st.lw;
      var dashStr = (e.dash !== undefined ? e.dash : st.dash) ? (' stroke-dasharray="' + (e.dash !== undefined ? e.dash : st.dash) + '"') : "";
      if (e.type === "line") {
        out.push('<line x1="' + fx(e.x1, 2) + '" y1="' + fx(H - e.y1, 2) + '" x2="' + fx(e.x2, 2) + '" y2="' + fx(H - e.y2, 2) + '" stroke="' + st.stroke + '" stroke-width="' + fx(lw, 2) + '"' + dashStr + '/>');
      } else if (e.type === "polyline" && e.pts && e.pts.length >= 2) {
        var ptStr = e.pts.map(function (pt) { return fx(pt[0], 2) + "," + fx(H - pt[1], 2); }).join(" ");
        var tag = e.closed ? "polygon" : "polyline";
        out.push('<' + tag + ' points="' + ptStr + '" fill="none" stroke="' + st.stroke + '" stroke-width="' + fx(lw, 2) + '"' + dashStr + '/>');
      } else if (e.type === "circle") {
        out.push('<circle cx="' + fx(e.cx, 2) + '" cy="' + fx(H - e.cy, 2) + '" r="' + fx(e.r, 2) + '" fill="none" stroke="' + st.stroke + '" stroke-width="' + fx(lw, 2) + '"' + dashStr + '/>');
      } else if (e.type === "text") {
        var sx = fx(e.x, 2), sy = fx(H - e.y, 2);
        var anchor = e.align === "center" ? "middle" : (e.align === "right" ? "end" : "start");
        var rotSvg = e.rot ? (' transform="rotate(' + fx(-e.rot, 1) + ' ' + sx + ' ' + sy + ')"') : "";
        out.push('<text x="' + sx + '" y="' + sy + '" fill="' + (st.fill || st.stroke) + '" font-size="' + fx(e.h || 2.5, 2) + '" font-family="\'Microsoft YaHei\', Consolas, monospace" text-anchor="' + anchor + '"' + rotSvg + '>' + escXml(e.text) + '</text>');
      }
    });

    if (opts.interactive !== false && sc.hitBoxes && sc.hitBoxes.length) {
      var hlCode = opts.highlightCode || "";
      sc.hitBoxes.forEach(function (hb) {
        var sy = H - (hb.y + hb.h);
        var isHl = hlCode && hb.groupCode === hlCode;
        var strokeAttr = isHl ? '#38bdf8' : 'transparent';
        var fillAttr = isHl ? 'rgba(56,189,248,0.12)' : 'transparent';
        var swAttr = isHl ? ' stroke-width="0.9"' : '';
        out.push('<rect class="pd-hitbox" data-joint-code="' + escXml(hb.groupCode) + '" x="' + fx(hb.x, 1) + '" y="' + fx(sy, 1) + '" width="' + fx(hb.w, 1) + '" height="' + fx(hb.h, 1) + '" fill="' + fillAttr + '" stroke="' + strokeAttr + '"' + swAttr + ' style="cursor:pointer"/>');
      });
    }
    out.push("</svg>");
    return out.join("\n");
  }

  function renderJointDetailSVG(group, cfg, opts) {
    var sc = buildSingleJointPreviewScene(group, Object.assign({}, cfg || {}, opts || {}));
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
    buildPortalDetailScene: buildPortalDetailScene,
    buildDetailSheetScene: buildPortalDetailScene,
    buildSingleJointPreviewScene: buildSingleJointPreviewScene,
    renderSceneToSVG: renderSceneToSVG,
    renderSheetSVG: renderSceneToSVG,
    renderJointDetailSVG: renderJointDetailSVG,
    renderPrintableSheetHTML: renderPrintableSheetHTML,
    renderPrintableHTML: renderPrintableHTML
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FramePortalDetailScene = api;
})(typeof window !== "undefined" ? window : globalThis);
