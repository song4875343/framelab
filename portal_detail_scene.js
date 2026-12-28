/* FrameLab 门式刚架单榀设计详图 2D 矢量场景树与 SVG / HTML 渲染引擎（零 DOM）
 *
 * 产出数据结构：DetailSheetScene
 *   - 坐标单位：图纸毫米 (mm)，原点在左下角 (0, 0)，向上为 +Y（DXF 直接 1:1 映射，SVG 翻转 Y 渲染）
 *   - 图层集合：STEEL_MAIN / STIFFENER / BOLT / HIDDEN / WELD_SYM / DIM / AXIS / TEXT / TABLE / BORDER
 *   - 交互包围盒：hitBoxes[] 对应立面图节点索引圈 [J-1]..[ZJ-1] 与下方大样框，供画布悬停高亮与单击弹窗
 *   - 严格遵循设计详图边界：绝不绘制檩托板、墙梁托板与隅撑连接板
 */
(function (global) {
  "use strict";

  var LAYER_COLORS = {
    dark: {
      bg: "#0f172a",
      BORDER: "#64748b",
      AXIS: "#ef4444",
      STEEL_MAIN: "#38bdf8",
      STIFFENER: "#facc15",
      BOLT: "#4ade80",
      HIDDEN: "#94a3b8",
      WELD_SYM: "#f97316",
      DIM: "#22d3ee",
      TEXT: "#e2e8f0",
      TABLE: "#cbd5e1",
      ALERT: "#f43f5e",
      HIGHLIGHT: "#fbbf24"
    },
    light: {
      bg: "#ffffff",
      BORDER: "#334155",
      AXIS: "#dc2626",
      STEEL_MAIN: "#0f172a",
      STIFFENER: "#b45309",
      BOLT: "#15803d",
      HIDDEN: "#64748b",
      WELD_SYM: "#c2410c",
      DIM: "#0369a1",
      TEXT: "#0f172a",
      TABLE: "#1e293b",
      ALERT: "#dc2626",
      HIGHLIGHT: "#2563eb"
    }
  };

  var SHEET_DIMS = {
    A1: { W: 841, H: 594 },
    A2: { W: 594, H: 420 }
  };

  function num(v, d) { if (v == null || v === "") { return d; } var x = Number(v); return isFinite(x) ? x : d; }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 1 : d) : "0"; }
  function escXml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }

  function createScene(W, H, title) {
    return {
      width: W,
      height: H,
      title: title || "门式刚架设计详图",
      entities: [],
      hitBoxes: [],
      dimChains: [] // 记录三层尺寸链校验数据（用于自动化 0mm 闭合验算）
    };
  }

  function addLine(sc, layer, x1, y1, x2, y2, opts) {
    if (!isFinite(x1) || !isFinite(y1) || !isFinite(x2) || !isFinite(y2)) { return; }
    sc.entities.push(Object.assign({ type: "line", layer: layer, x1: x1, y1: y1, x2: x2, y2: y2 }, opts || {}));
  }
  function addPolyline(sc, layer, pts, closed, opts) {
    if (!Array.isArray(pts) || pts.length < 2) { return; }
    for (var i = 0; i < pts.length; i++) {
      if (!isFinite(pts[i][0]) || !isFinite(pts[i][1])) { return; }
    }
    sc.entities.push(Object.assign({ type: "polyline", layer: layer, pts: pts, closed: !!closed }, opts || {}));
  }
  function addRect(sc, layer, x, y, w, h, opts) {
    addPolyline(sc, layer, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true, opts);
  }
  function addCircle(sc, layer, cx, cy, r, opts) {
    if (!isFinite(cx) || !isFinite(cy) || !isFinite(r) || r <= 0) { return; }
    sc.entities.push(Object.assign({ type: "circle", layer: layer, cx: cx, cy: cy, r: r }, opts || {}));
  }
  function addText(sc, layer, x, y, text, h, opts) {
    if (!isFinite(x) || !isFinite(y)) { return; }
    sc.entities.push(Object.assign({ type: "text", layer: layer, x: x, y: y, text: String(text == null ? "" : text), h: num(h, 3.0) }, opts || {}));
  }

  // 国标线性标注（带延伸线、45°短斜线与标注文字）
  function addLinearDim(sc, x1, y1, x2, y2, offset, labelText, txtH) {
    var dx = x2 - x1, dy = y2 - y1;
    var L = Math.hypot(dx, dy);
    if (L < 0.1) { return; }
    var ux = dx / L, uy = dy / L;
    var nx = -uy, ny = ux;
    var px1 = x1 + nx * offset, py1 = y1 + ny * offset;
    var px2 = x2 + nx * offset, py2 = y2 + ny * offset;
    var ext = offset >= 0 ? 1.5 : -1.5;
    addLine(sc, "DIM", x1, y1, px1 + nx * ext, py1 + ny * ext, { sw: 0.25 });
    addLine(sc, "DIM", x2, y2, px2 + nx * ext, py2 + ny * ext, { sw: 0.25 });
    addLine(sc, "DIM", px1, py1, px2, py2, { sw: 0.3 });
    // 45° 建筑短斜线
    var tk = 1.2;
    var tx = (ux + nx) * 0.707 * tk, ty = (uy + ny) * 0.707 * tk;
    addLine(sc, "DIM", px1 - tx, py1 - ty, px1 + tx, py1 + ty, { sw: 0.45 });
    addLine(sc, "DIM", px2 - tx, py2 - ty, px2 + tx, py2 + ty, { sw: 0.45 });
    var mx = 0.5 * (px1 + px2) + nx * 1.4;
    var my = 0.5 * (py1 + py2) + ny * 1.4;
    var angDeg = Math.atan2(dy, dx) * 180 / Math.PI;
    if (angDeg > 90) { angDeg -= 180; }
    if (angDeg < -90) { angDeg += 180; }
    addText(sc, "DIM", mx, my, labelText, num(txtH, 2.5), { align: "center", rot: angDeg });
  }

  // 国标焊缝引出符号（角焊缝 / 全熔透坡口焊）
  function addWeldSymbol(sc, x, y, dirX, label, isButt) {
    var dx = dirX >= 0 ? 8 : -8;
    var lx = x + dx, ly = y + 5;
    addLine(sc, "WELD_SYM", x, y, lx, ly, { sw: 0.35 });
    addLine(sc, "WELD_SYM", lx, ly, lx + (dirX >= 0 ? 12 : -12), ly, { sw: 0.35 });
    var sx = lx + (dirX >= 0 ? 3 : -3);
    if (isButt) {
      // V 型坡口符号
      addLine(sc, "WELD_SYM", sx, ly, sx - 1.5, ly + 2.5, { sw: 0.4 });
      addLine(sc, "WELD_SYM", sx, ly, sx + 1.5, ly + 2.5, { sw: 0.4 });
    } else {
      // 双面角焊缝三角形符号
      addPolyline(sc, "WELD_SYM", [[sx, ly], [sx, ly + 2.2], [sx + 2.2, ly]], true, { sw: 0.35 });
      addPolyline(sc, "WELD_SYM", [[sx, ly], [sx, ly - 2.2], [sx + 2.2, ly]], true, { sw: 0.35 });
    }
    addText(sc, "WELD_SYM", lx + (dirX >= 0 ? 6 : -6), ly + 1.2, label, 2.1, { align: dirX >= 0 ? "left" : "right" });
  }

  // 带圈板件编号 ①~⑧
  var CIRCLED_NUMS = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨"];
  function addPlateCallout(sc, x, y, tx, ty, idx, text) {
    addLine(sc, "TEXT", x, y, tx, ty, { sw: 0.28 });
    var tag = CIRCLED_NUMS[idx % CIRCLED_NUMS.length] + " " + text;
    addText(sc, "TEXT", tx + (tx >= x ? 1.0 : -1.0), ty + 0.8, tag, 2.2, { align: tx >= x ? "left" : "right" });
  }

  // ── 构建单榀刚架 1:50~1:100 双线变截面设计立面图（上半区左 72%） ──
  function drawFrameElevation(sc, result, box) {
    var topo = result.topo;
    var cfg = result.config;
    var x0 = box.x, y0 = box.y, W = box.w, H = box.h;

    addRect(sc, "BORDER", x0, y0, W, H, { sw: 0.4 });
    var elevScale = cfg.elevScale === "auto"
      ? Math.max(50, Math.ceil((topo.totalSpan * 1000) / Math.max(100, W - 70) / 10) * 10)
      : num(cfg.elevScale, 60);
    // 确保高度也能放得下
    var scaleH = Math.ceil((topo.ridgeH * 1000) / Math.max(80, H - 75) / 10) * 10;
    if (cfg.elevScale === "auto") { elevScale = Math.max(elevScale, scaleH); }
    var k = 1000 / elevScale; // 1m → k 图纸 mm

    var drawW = topo.totalSpan * k;
    var drawH = topo.ridgeH * k;
    var ox = x0 + (W - drawW) * 0.5;
    var oy = y0 + 36;

    function gx(xm) { return ox + (xm - topo.minX) * k; }
    function gz(zm) { return oy + (zm - topo.minZ) * k; }

    // 标题
    addText(sc, "TEXT", x0 + 8, y0 + H - 8, result.frameTag + " 门式刚架设计立面图  1:" + elevScale, 4.2, { bold: true });
    addText(sc, "TEXT", x0 + W - 8, y0 + H - 8, "跨度 " + topo.spans.join("+") + "m · 檐高 " + fx(topo.eaveH, 2) + "m · 坡度 i=1:" + fx(1 / Math.max(0.01, topo.slope), 1), 2.8, { align: "right" });

    // 1. 绘制柱轴线与轴号圈 ① ② ...
    var colXs = topo.colXList || [topo.minX, topo.maxX];
    colXs.forEach(function (cx, idx) {
      var sx = gx(cx);
      addLine(sc, "AXIS", sx, oy - 16, sx, gz(topo.maxZ) + 12, { sw: 0.25, dash: "4,2,1,2" });
      addCircle(sc, "AXIS", sx, oy - 21, 4.2, { sw: 0.4 });
      addText(sc, "AXIS", sx, oy - 22.3, String(idx + 1), 3.2, { align: "center" });
    });
    // 跨度尺寸链
    for (var si = 1; si < colXs.length; si++) {
      var xA = gx(colXs[si - 1]), xB = gx(colXs[si]);
      var spanMm = Math.round((colXs[si] - colXs[si - 1]) * 1000);
      addLinearDim(sc, xA, oy - 4, xB, oy - 4, -7, String(spanMm), 2.6);
    }
    if (colXs.length > 2) {
      addLinearDim(sc, gx(colXs[0]), oy - 4, gx(colXs[colXs.length - 1]), oy - 4, -14, String(Math.round(topo.totalSpan * 1000)), 2.6);
    }

    // 2. 绘制柱底/檐口/屋脊标高旗标
    function drawElevFlag(xFlag, zM, label) {
      var fy = gz(zM);
      addLine(sc, "DIM", xFlag, fy, xFlag - 14, fy, { sw: 0.3 });
      addPolyline(sc, "DIM", [[xFlag - 10, fy], [xFlag - 12.2, fy + 2.6], [xFlag - 7.8, fy + 2.6]], true, { sw: 0.3 });
      addText(sc, "DIM", xFlag - 14.5, fy + 1.0, label, 2.4, { align: "right" });
    }
    var flagX = gx(topo.minX) - 6;
    drawElevFlag(flagX, topo.minZ, "±0.000");
    drawElevFlag(flagX, topo.minZ + topo.eaveH, "+" + fx(topo.eaveH, 3));
    if (topo.ridgeH > topo.eaveH + 0.05) {
      drawElevFlag(flagX, topo.maxZ, "+" + fx(topo.ridgeH, 3));
    }

    // 3. 按真实毫米比例绘制变截面双线上下翼缘轮廓（含外轮廓与翼缘内线）
    var s7ByMember = {};
    (result.bodyStiffeners && result.bodyStiffeners.s7 || []).forEach(function (s7) { s7ByMember[s7.memberId] = s7; });

    topo.members.forEach(function (fm, idx) {
      var x1 = gx(fm.na.x), y1 = gz(fm.na.z);
      var x2 = gx(fm.nb.x), y2 = gz(fm.nb.z);
      var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy);
      if (L < 0.2) { return; }
      var ux = dx / L, uy = dy / L;
      var nx = -uy, ny = ux;

      // 截面高度在图纸上的毫米值（放大下限保证 1:60 下清晰双线可见）
      var hA = Math.max(2.6, (fm.secA.h / 1000) * k);
      var hB = Math.max(2.6, (fm.secB.h / 1000) * k);
      var tfDraw = Math.max(0.45, (fm.secA.tf / 1000) * k);

      // 外轮廓闭合多段线
      var p1 = [x1 + nx * hA * 0.5, y1 + ny * hA * 0.5];
      var p2 = [x2 + nx * hB * 0.5, y2 + ny * hB * 0.5];
      var p3 = [x2 - nx * hB * 0.5, y2 - ny * hB * 0.5];
      var p4 = [x1 - nx * hA * 0.5, y1 - ny * hA * 0.5];
      addPolyline(sc, "STEEL_MAIN", [p1, p2, p3, p4], true, { sw: 0.55 });

      // 翼缘内线（双线轮廓表现工字钢翼缘）
      addLine(sc, "STEEL_MAIN",
        x1 + nx * (hA * 0.5 - tfDraw), y1 + ny * (hA * 0.5 - tfDraw),
        x2 + nx * (hB * 0.5 - tfDraw), y2 + ny * (hB * 0.5 - tfDraw), { sw: 0.22 });
      addLine(sc, "STEEL_MAIN",
        x1 - nx * (hA * 0.5 - tfDraw), y1 - ny * (hA * 0.5 - tfDraw),
        x2 - nx * (hB * 0.5 - tfDraw), y2 - ny * (hB * 0.5 - tfDraw), { sw: 0.22 });

      // S7 腹板抗剪中间横向加劲肋（受拉侧断开 50~100mm 制图强条细节）
      var s7 = s7ByMember[fm.id];
      if (s7 && s7.nPositions > 0) {
        var cutDraw = Math.max(0.6, (s7.cutbackMm / 1000) * k);
        for (var ri = 1; ri <= s7.nPositions; ri++) {
          var tFrac = ri / (s7.nPositions + 1);
          var rx = x1 + dx * tFrac, ry = y1 + dy * tFrac;
          var hLocal = hA + (hB - hA) * tFrac;
          // 从上翼缘内皮伸至距下（受拉）翼缘 cutback 处断开
          addLine(sc, "STIFFENER",
            rx + nx * (hLocal * 0.5 - tfDraw), ry + ny * (hLocal * 0.5 - tfDraw),
            rx - nx * (hLocal * 0.5 - tfDraw - cutDraw), ry - ny * (hLocal * 0.5 - tfDraw - cutDraw),
            { sw: 0.35 });
        }
      }

      // 分段截面规格标注（只标注代表性柱与梁段，防文字拥挤）
      if (idx < 8 || !fm.isCol) {
        var mx = 0.5 * (x1 + x2), my = 0.5 * (y1 + y2);
        var secTxt = global.FramePortalJoint ? global.FramePortalJoint.formatSecLabel(fm.secA) : "H500×220×8×12";
        if (fm.isCol) {
          var sideOff = fm.edgeSide === "L" ? -6.5 : 6.5;
          addText(sc, "TEXT", mx + sideOff, my, secTxt, 2.0, { align: fm.edgeSide === "L" ? "right" : "left", rot: 90 });
        } else {
          var ang = Math.atan2(dy, dx) * 180 / Math.PI;
          if (ang > 90) { ang -= 180; }
          if (ang < -90) { ang += 180; }
          addText(sc, "TEXT", mx + nx * (0.5 * (hA + hB) + 3.2), my + ny * (0.5 * (hA + hB) + 3.2), secTxt, 2.0, { align: "center", rot: ang });
        }
      }
    });

    // 4. 绘制 S6 变截面翼缘折角横向加劲肋（贯通全腹板高）
    (result.bodyStiffeners && result.bodyStiffeners.s6 || []).forEach(function (s6) {
      var kx = gx(s6.x), kz = gz(s6.z);
      var hh = Math.max(3.2, (s6.h / 1000) * k * 0.5);
      addLine(sc, "STIFFENER", kx, kz - hh, kx, kz + hh, { sw: 0.5 });
      addText(sc, "STIFFENER", kx, kz - hh - 3.0, "S6 t=" + s6.t, 1.9, { align: "center" });
    });

    // 5. 绘制屋面坡度符号 i = 1:10
    if (topo.spans.length > 0 && topo.slope > 0.005) {
      var spX = gx(topo.minX + topo.spans[0] * 0.28);
      var spZ = gz(topo.minZ + topo.eaveH + topo.spans[0] * 0.28 * topo.slope) + 9;
      addLine(sc, "DIM", spX - 7, spZ, spX + 7, spZ + 7 * topo.slope * 2, { sw: 0.35 });
      addText(sc, "DIM", spX, spZ + 3.5, "i=" + fx(topo.slope * 100, 1) + "% (1:" + fx(1 / topo.slope, 1) + ")", 2.2, { align: "center" });
    }

    // 6. 绘制国标主节点索引圈 [J-1]..[ZJ-1] 并注册点击 hitBoxes
    var placedBubbles = [];
    result.groups.forEach(function (g) {
      g.instances.forEach(function (inst) {
        var jx = gx(inst.x), jz = gz(inst.z);
        // 节点虚线圈
        addCircle(sc, "AXIS", jx, jz, 5.2, { sw: 0.32, dash: "2,1.5", jointCode: g.code });
        // 索引气泡位置（自动避让防重叠）
        var bx = jx + (inst.side === "L" ? -11 : (inst.side === "R" ? 11 : 9));
        var bz = jz + (g.kind === "ZJ" ? 8 : 11);
        for (var pIdx = 0; pIdx < placedBubbles.length; pIdx++) {
          if (Math.hypot(placedBubbles[pIdx].x - bx, placedBubbles[pIdx].y - bz) < 10) {
            bz += 9;
          }
        }
        placedBubbles.push({ x: bx, y: bz });
        addLine(sc, "AXIS", jx, jz, bx, bz, { sw: 0.3, jointCode: g.code });
        addCircle(sc, "AXIS", bx, bz, 4.6, { sw: 0.45, fillBg: true, jointCode: g.code });
        addText(sc, g.ok ? "AXIS" : "ALERT", bx, bz - 1.1, g.code, 2.4, { align: "center", bold: true, jointCode: g.code });

        sc.hitBoxes.push({
          x: Math.min(jx, bx) - 6,
          y: Math.min(jz, bz) - 6,
          w: Math.abs(bx - jx) + 12,
          h: Math.abs(bz - jz) + 12,
          jointCode: g.code,
          kind: g.kind,
          label: g.code + " " + g.title
        });
      });
    });
  }

  // ── 构建右上区（28% 宽）：材料汇总简表 + 设计节点说明 ──
  function drawBomAndNotes(sc, result, box) {
    var x0 = box.x, y0 = box.y, W = box.w, H = box.h;
    addRect(sc, "BORDER", x0, y0, W, H, { sw: 0.4 });
    var curY = y0 + H - 8;

    addText(sc, "TABLE", x0 + 6, curY, result.frameTag + " 主构件与主节点材料汇总简表", 3.4, { bold: true });
    curY -= 5;

    // 表格列宽
    var cols = [
      { title: "分类", w: W * 0.20 },
      { title: "规格型号", w: W * 0.44 },
      { title: "材质", w: W * 0.14 },
      { title: "数量", w: W * 0.10 },
      { title: "重(kg)", w: W * 0.12 }
    ];
    var tx0 = x0 + 4, tw = W - 8, rowH = 6.2;
    addRect(sc, "TABLE", tx0, curY - rowH, tw, rowH, { sw: 0.35 });
    var cx = tx0;
    cols.forEach(function (c) {
      addText(sc, "TABLE", cx + 1.5, curY - rowH + 2.0, c.title, 2.2, { bold: true });
      addLine(sc, "TABLE", cx, curY, cx, curY - rowH, { sw: 0.25 });
      cx += c.w;
    });
    curY -= rowH;

    var rows = (result.bom && result.bom.rows) || [];
    var maxRows = Math.min(rows.length, 13);
    for (var i = 0; i < maxRows; i++) {
      var r = rows[i];
      addRect(sc, "TABLE", tx0, curY - rowH, tw, rowH, { sw: 0.22 });
      var vals = [r.cat, r.spec, r.mat, r.qty + r.unit, r.weightKg > 0 ? fx(r.weightKg, 1) : "—"];
      var cx2 = tx0;
      cols.forEach(function (c, ci) {
        addText(sc, "TABLE", cx2 + 1.5, curY - rowH + 2.0, vals[ci], 2.0);
        addLine(sc, "TABLE", cx2, curY, cx2, curY - rowH, { sw: 0.2 });
        cx2 += c.w;
      });
      curY -= rowH;
    }

    // 合计行
    addRect(sc, "TABLE", tx0, curY - rowH, tw, rowH, { sw: 0.35 });
    addText(sc, "TABLE", tx0 + 2, curY - rowH + 2.0, "本榀理论总钢重（主刚架 + 端板底板 + 9类加劲肋）：" + fx(result.bom.totalSteelKg, 1) + " kg", 2.2, { bold: true });
    curY -= rowH + 7;

    // 设计详图说明栏
    var cfg = result.config;
    addText(sc, "TEXT", x0 + 6, curY, "门式刚架设计详图说明", 3.2, { bold: true });
    curY -= 5;
    var notes = [
      "1. 本图为单榀门式刚架设计详图（施工图深度），依据 GB 51022-2015 与 GB 50017-2017。",
      "2. 主刚架及端板、加劲板均采用 " + cfg.steelGrade + " 钢；未注明避焊切角均切 20×20mm。",
      "3. 高强螺栓采用 " + cfg.boltGrade + " 大六角头螺栓，" + (cfg.boltWorkType === "bearing" ? "承压型连接。" : ("摩擦型连接，喷砂除锈 μ≥" + cfg.muFriction + "。")),
      "4. 梁柱翼缘对接及牛腿上翼缘采用" + (cfg.weldGrade === "grade1" ? "一级" : "二级") + "全熔透坡口焊缝，100%/20% UT 探伤。",
      "5. 变截面翼缘折角加劲肋(S6)须两端刨平顶紧满焊；腹板中间横肋(S7)距受拉翼缘断开 " + cfg.webStiffCutbackMm + "mm。",
      "6. 隅撑连接板、檩托板、墙梁托板等次构件详图参见国标图集 19G518，本图不重复绘出。"
    ];
    notes.forEach(function (line) {
      if (curY < y0 + 6) { return; }
      addText(sc, "TEXT", x0 + 6, curY, line, 2.05);
      curY -= 4.8;
    });
  }

  // ── 绘制单个 1:10 / 1:15 主节点设计大样图（立面 + 端板正面 / 柱脚双联） ──
  function drawJointDetailInBox(sc, group, cfg, box) {
    var x0 = box.x, y0 = box.y, W = box.w, H = box.h;
    var c = group.calc;
    addRect(sc, "BORDER", x0, y0, W, H, { sw: 0.35, jointCode: group.code });

    // 注册大样框点击区域
    sc.hitBoxes.push({ x: x0, y: y0, w: W, h: H, jointCode: group.code, kind: group.kind, label: group.code + " " + group.title });

    // 大样标题栏
    var statusTag = group.ok ? ("η=" + fx(group.maxRatio, 2) + " ✔") : ("η=" + fx(group.maxRatio, 2) + " ✘");
    addText(sc, "TEXT", x0 + 5, y0 + H - 6.5, "[" + group.code + "] " + group.title + " (×" + group.count + ")  1:" + (cfg.detailScale || 10), 3.0, { bold: true, jointCode: group.code });
    addText(sc, group.ok ? "BOLT" : "ALERT", x0 + W - 5, y0 + H - 6.5, statusTag, 2.6, { align: "right", bold: true, jointCode: group.code });
    addLine(sc, "BORDER", x0, y0 + H - 10, x0 + W, y0 + H - 10, { sw: 0.22 });

    if (!c) { return; }

    var innerY0 = y0 + 8;
    var innerH = H - 22;
    var elevBox = { x: x0 + 6, y: innerY0, w: W * 0.56 - 8, h: innerH };
    var frontBox = { x: x0 + W * 0.56 + 2, y: innerY0, w: W * 0.44 - 8, h: innerH };

    if (group.kind === "ZJ") {
      drawBaseJointDetail(sc, group, c, elevBox, frontBox);
    } else if (group.kind === "J-C") {
      drawCorbelJointDetail(sc, group, c, elevBox, frontBox);
    } else if (group.kind === "J-M" && c.isRocker) {
      drawRockerJointDetail(sc, group, c, elevBox, frontBox);
    } else {
      drawEndplateJointDetail(sc, group, c, cfg, elevBox, frontBox);
    }
  }

  // 1) 端板刚接大样（边柱竖接 / 平接、屋脊拼接、分段拼接、中柱刚接）+ 端板正面 + 三层闭合尺寸链
  function drawEndplateJointDetail(sc, group, c, cfg, elevBox, frontBox) {
    var rep = group.rep;
    var p = c.params;
    var ly = c.layout;
    var colSec = rep.colSec || { h: 450, b: 220, tw: 8, tf: 12 };
    var beamSec = rep.beamSec || rep.beamLSec || { h: 500, b: 220, tw: 8, tf: 12 };
    var slope = Math.tan(num(rep.alphaRad, Math.atan(0.10)));

    // 计算统一缩放比例 s（mm 实物 → mm 图纸），适配 elevBox 与 frontBox
    var maxPhysH = Math.max(ly.Lep + 160, beamSec.h + 240, colSec.h + 220);
    var maxPhysW = Math.max(colSec.h + 520, 950);
    var sE = Math.min((elevBox.w - 28) / maxPhysW, (elevBox.h - 24) / maxPhysH);
    var sF = Math.min((frontBox.w - 34) / Math.max(p.Bep + 120, 360), (frontBox.h - 24) / (ly.Lep + 120));
    var s = Math.max(0.03, Math.min(sE, sF, 0.12));

    var epX = elevBox.x + elevBox.w * 0.44;
    var epY0 = elevBox.y + (elevBox.h - ly.Lep * s) * 0.46;

    if (c.isHorizontal && rep.colSec) {
      // ── 端板平接（柱顶水平端板 + 斜梁端竖靴板 + 承压竖肋） ──
      var colW = colSec.h * s;
      var colH = 380 * s;
      var epL = ly.Lep * s;
      var epT = Math.max(1.2, p.tep * s);
      var bx0 = elevBox.x + elevBox.w * 0.28;
      var by0 = elevBox.y + elevBox.h * 0.42;

      // 边柱（竖向向上坐于水平端板下）
      addRect(sc, "STEEL_MAIN", bx0, by0 - colH, colW, colH, { sw: 0.5 });
      addLine(sc, "STEEL_MAIN", bx0 + colSec.tf * s, by0 - colH, bx0 + colSec.tf * s, by0, { sw: 0.25 });
      addLine(sc, "STEEL_MAIN", bx0 + colW - colSec.tf * s, by0 - colH, bx0 + colW - colSec.tf * s, by0, { sw: 0.25 });

      // 柱顶水平端板（上下两层板）
      addRect(sc, "STEEL_MAIN", bx0 - ly.extBot * s, by0, epL, epT, { sw: 0.55 });
      addRect(sc, "STEEL_MAIN", bx0 - ly.extBot * s, by0 + epT, epL, epT, { sw: 0.55 });

      // 斜梁端部竖向靴板（S2）与真实坡度斜梁
      var bH = beamSec.h * s;
      var bLen = 460 * s;
      var bTopY0 = by0 + 2 * epT + bH;
      var bTopY1 = bTopY0 + bLen * slope;
      var bBotY1 = by0 + 2 * epT + bLen * slope;
      addPolyline(sc, "STEEL_MAIN", [
        [bx0, by0 + 2 * epT],
        [bx0, bTopY0],
        [bx0 + colW + bLen, bTopY1],
        [bx0 + colW + bLen, bBotY1],
        [bx0 + colW, by0 + 2 * epT]
      ], true, { sw: 0.55 });
      // S2 梁端承压竖肋（对齐柱外/内翼缘）
      addRect(sc, "STIFFENER", bx0 + colW - colSec.tf * s, by0 + 2 * epT, Math.max(0.8, colSec.tf * s), bH + colW * slope * 0.85, { sw: 0.4 });
      // 水平端板螺栓（竖向穿透）
      ly.rows.forEach(function (r) {
        var rx = bx0 - ly.extBot * s + r.y * s;
        addLine(sc, "BOLT", rx, by0 - 4.5, rx, by0 + 2 * epT + 4.5, { sw: 0.45 });
      });
      addPlateCallout(sc, bx0 + epL * 0.65, by0 + epT, bx0 + epL + 8, by0 - 8, 0, "水平端板 " + c.plateSpec);
      addPlateCallout(sc, bx0 + colW * 0.9, by0 + bH * 0.6, bx0 + colW + 18, by0 + bH + 10, 1, "S2 竖靴板+承压肋");
      addWeldSymbol(sc, bx0 + colW, by0 + 2 * epT, 1, "hf=" + p.hfWeb, false);
    } else {
      // ── 端板竖接 / 屋脊拼接 / 分段拼接 ──
      var epT2 = Math.max(1.2, p.tep * s);
      var epH = ly.Lep * s;
      // 竖向端板
      addRect(sc, "STEEL_MAIN", epX, epY0, epT2, epH, { sw: 0.55 });
      if (group.kind === "J-R" || group.kind === "J-S") {
        // 对称第二块端板
        addRect(sc, "STEEL_MAIN", epX - epT2, epY0, epT2, epH, { sw: 0.55 });
      }

      // 左侧构件：边柱（J-E / J-M）或左斜梁（J-R / J-S）
      if (group.kind === "J-E" || group.kind === "J-M") {
        var cW = colSec.h * s;
        var cTopY = epY0 + ly.extBot * s + (beamSec.h / Math.cos(num(rep.alphaRad, 0.1))) * s + 18 * s;
        var cBotY = epY0 - 160 * s;
        addRect(sc, "STEEL_MAIN", epX - cW, cBotY, cW, cTopY - cBotY, { sw: 0.55 });
        addLine(sc, "STEEL_MAIN", epX - cW + colSec.tf * s, cBotY, epX - cW + colSec.tf * s, cTopY, { sw: 0.25 });
        addLine(sc, "STEEL_MAIN", epX - colSec.tf * s, cBotY, epX - colSec.tf * s, cTopY, { sw: 0.25 });

        // S1 柱腹板对位横向加劲肋（含 20×20 切角）
        if (p.useS1ColHoriz !== false) {
          var yB = epY0 + ly.yFlangeBot * s;
          var yT = epY0 + ly.yFlangeTop * s;
          var s1t = Math.max(0.8, num(p.s1T, 12) * s);
          var cope = Math.max(0.8, 20 * s);
          addRect(sc, "STIFFENER", epX - cW + colSec.tf * s + cope * 0.4, yB - s1t * 0.5, cW - 2 * colSec.tf * s - cope * 0.8, s1t, { sw: 0.45 });
          addRect(sc, "STIFFENER", epX - cW + colSec.tf * s + cope * 0.4, yT - s1t * 0.5, cW - 2 * colSec.tf * s - cope * 0.8, s1t, { sw: 0.45 });
        }
        // S2 柱顶封口冠板
        if (p.useS2CapOrBoot !== false) {
          var s2t = Math.max(0.9, num(p.s2T, 12) * s);
          addRect(sc, "STIFFENER", epX - cW - 1.2, cTopY, cW + epT2 + 2.4, s2t, { sw: 0.5 });
        }
        // S3 节点域对角斜加劲肋
        if (p.useS3Actual) {
          var yB3 = epY0 + ly.yFlangeBot * s;
          var yT3 = epY0 + ly.yFlangeTop * s;
          addLine(sc, "STIFFENER", epX - cW + colSec.tf * s + 1.5, yB3 + 1.2, epX - colSec.tf * s - 1.5, yT3 - 1.2, { sw: 0.6 });
          addLine(sc, "STIFFENER", epX - cW + colSec.tf * s + 1.5, yB3 + 2.4, epX - colSec.tf * s - 1.5, yT3 - 0.0, { sw: 0.35 });
          addPlateCallout(sc, epX - cW * 0.5, 0.5 * (yB3 + yT3), epX - cW - 8, 0.5 * (yB3 + yT3) + 10, 2, "S3 对角斜肋");
        }
      } else {
        // 屋脊/分段拼接左斜梁
        var bLenL = 360 * s;
        var slL = group.kind === "J-R" ? -slope : 0;
        var yBotL0 = epY0 + ly.extBot * s;
        var yTopL0 = epY0 + (ly.Lep - ly.extTop) * s;
        addPolyline(sc, "STEEL_MAIN", [
          [epX - epT2, yBotL0],
          [epX - epT2 - bLenL, yBotL0 + bLenL * slL],
          [epX - epT2 - bLenL, yTopL0 + bLenL * slL],
          [epX - epT2, yTopL0]
        ], true, { sw: 0.55 });
      }

      // 右侧真实坡度斜梁
      var bLenR = 380 * s;
      var slR = group.kind === "J-R" ? -slope : (group.kind === "J-S" ? 0 : slope);
      var yBotR0 = epY0 + ly.extBot * s;
      var yTopR0 = epY0 + (ly.Lep - ly.extTop) * s;
      var tfDraw = Math.max(0.7, beamSec.tf * s);
      addPolyline(sc, "STEEL_MAIN", [
        [epX + epT2, yBotR0],
        [epX + epT2 + bLenR, yBotR0 + bLenR * slR],
        [epX + epT2 + bLenR, yTopR0 + bLenR * slR],
        [epX + epT2, yTopR0]
      ], true, { sw: 0.55 });
      // 上下翼缘内线
      addLine(sc, "STEEL_MAIN", epX + epT2, yTopR0 - tfDraw, epX + epT2 + bLenR, yTopR0 - tfDraw + bLenR * slR, { sw: 0.22 });
      addLine(sc, "STEEL_MAIN", epX + epT2, yBotR0 + tfDraw, epX + epT2 + bLenR, yBotR0 + tfDraw + bLenR * slR, { sw: 0.22 });

      // S4 端板外伸梯形背肋（含 30mm 平头与 15×15 切角）
      if (p.useS4Actual) {
        var rL = Math.min(bLenR * 0.45, num(p.s4L, 150) * s);
        if (p.nTopExt > 0) {
          var rH = ly.extTop * s;
          var flat = Math.max(1.2, 30 * s);
          addPolyline(sc, "STIFFENER", [
            [epX + epT2, yTopR0],
            [epX + epT2, epY0 + epH],
            [epX + epT2 + flat, epY0 + epH],
            [epX + epT2 + rL, yTopR0 + rL * slR]
          ], true, { sw: 0.45 });
        }
        if (p.nBotExt > 0) {
          var flatB = Math.max(1.2, 30 * s);
          addPolyline(sc, "STIFFENER", [
            [epX + epT2, yBotR0],
            [epX + epT2, epY0],
            [epX + epT2 + flatB, epY0],
            [epX + epT2 + rL, yBotR0 + rL * slR]
          ], true, { sw: 0.45 });
        }
      }

      // 高强螺栓杆与螺母（立面投影）
      ly.rows.forEach(function (r) {
        var by = epY0 + r.y * s;
        addLine(sc, "BOLT", epX - 4.2, by, epX + epT2 + 4.2, by, { sw: 0.45 });
      });

      // 国标焊缝符号与板件引出
      addWeldSymbol(sc, epX + epT2, yTopR0, 1, cfg.weldGrade === "grade1" ? "一级熔透" : "二级熔透", true);
      addWeldSymbol(sc, epX + epT2, 0.5 * (yTopR0 + yBotR0), 1, "hf=" + p.hfWeb, false);
      addPlateCallout(sc, epX + epT2 * 0.5, epY0 + epH * 0.12, epX + 18, epY0 - 6, 0, c.plateSpec);
    }

    // ── 右半区：1:10 端板正面布置图 + 严格闭合三层尺寸链（0mm 舍入差） ──
    var fpW = p.Bep * s;
    var fpH = ly.Lep * s;
    var fx0 = frontBox.x + (frontBox.w - fpW) * 0.42;
    var fy0 = frontBox.y + (frontBox.h - fpH) * 0.46;

    // 端板外框
    addRect(sc, "STEEL_MAIN", fx0, fy0, fpW, fpH, { sw: 0.55 });
    // 梁腹板与上下翼缘虚线投影
    var twS = Math.max(0.6, beamSec.tw * s);
    var tfS = Math.max(0.8, beamSec.tf * s);
    var bS = Math.min(fpW - 1, beamSec.b * s);
    var fcx = fx0 + fpW * 0.5;
    addRect(sc, "HIDDEN", fcx - bS * 0.5, fy0 + ly.extBot * s, bS, tfS, { sw: 0.25, dash: "2,1.5" });
    addRect(sc, "HIDDEN", fcx - bS * 0.5, fy0 + (ly.Lep - ly.extTop) * s - tfS, bS, tfS, { sw: 0.25, dash: "2,1.5" });
    addRect(sc, "HIDDEN", fcx - twS * 0.5, fy0 + ly.extBot * s + tfS, twS, fpH - (ly.extBot + ly.extTop) * s - 2 * tfS, { sw: 0.25, dash: "2,1.5" });
    if (p.useS4Actual) {
      if (p.nTopExt > 0) {
        addRect(sc, "STIFFENER", fcx - twS * 0.6, fy0 + (ly.Lep - ly.extTop) * s, twS * 1.2, ly.extTop * s, { sw: 0.35 });
      }
      if (p.nBotExt > 0) {
        addRect(sc, "STIFFENER", fcx - twS * 0.6, fy0, twS * 1.2, ly.extBot * s, { sw: 0.35 });
      }
    }

    // 双列高强螺栓孔圆与十字中心线
    var rHole = Math.max(1.1, (c.boltSpec.d0 * 0.5) * s);
    var sbHalf = (p.sb * 0.5) * s;
    ly.rows.forEach(function (r) {
      var by = fy0 + r.y * s;
      [-1, 1].forEach(function (sgn) {
        var bx = fcx + sgn * sbHalf;
        addCircle(sc, "BOLT", bx, by, rHole, { sw: 0.4 });
        addLine(sc, "AXIS", bx - rHole * 1.5, by, bx + rHole * 1.5, by, { sw: 0.2 });
        addLine(sc, "AXIS", bx, by - rHole * 1.5, bx, by + rHole * 1.5, { sw: 0.2 });
      });
    });

    // 冲突位置红圈高亮（扳手空间 / 列距 / 边距碰撞告警）
    if (c.clearances && c.clearances.collisions && c.clearances.collisions.length) {
      c.clearances.collisions.forEach(function (col) {
        var cy = fy0 + clampY(col.y, 0, ly.Lep) * s;
        addCircle(sc, "ALERT", fcx + sbHalf, cy, Math.max(3.5, rHole * 2.4), { sw: 0.75 });
      });
    }

    // ── 三层闭合尺寸链（纵向：细分排距之和严格 === Lep；横向：e + sb + e === Bep） ──
    var yPts = [0];
    ly.rows.forEach(function (r) {
      var yr = Math.round(r.y);
      if (yr > yPts[yPts.length - 1] && yr < ly.Lep) { yPts.push(yr); }
    });
    yPts.push(Math.round(ly.Lep));
    var ySegs = [];
    for (var yi = 1; yi < yPts.length; yi++) {
      var segVal = yPts[yi] - yPts[yi - 1];
      ySegs.push(segVal);
      addLinearDim(sc, fx0 + fpW, fy0 + yPts[yi - 1] * s, fx0 + fpW, fy0 + yPts[yi] * s, -6.5, String(segVal), 2.0);
    }
    // 外层总长尺寸链
    addLinearDim(sc, fx0 + fpW, fy0, fx0 + fpW, fy0 + fpH, -13.5, String(Math.round(ly.Lep)), 2.2);

    // 横向尺寸链：e1 + sb + e2 === Bep（严格整数闭合）
    var eLeft = Math.floor((p.Bep - p.sb) / 2);
    var eRight = Math.round(p.Bep - p.sb - eLeft);
    var xSegs = [eLeft, Math.round(p.sb), eRight];
    addLinearDim(sc, fx0, fy0, fx0 + eLeft * s, fy0, -5.5, String(eLeft), 2.0);
    addLinearDim(sc, fx0 + eLeft * s, fy0, fx0 + (eLeft + p.sb) * s, fy0, -5.5, String(Math.round(p.sb)), 2.0);
    addLinearDim(sc, fx0 + (eLeft + p.sb) * s, fy0, fx0 + fpW, fy0, -5.5, String(eRight), 2.0);
    addLinearDim(sc, fx0, fy0, fx0 + fpW, fy0, -11.5, String(Math.round(p.Bep)), 2.2);

    sc.dimChains.push({
      jointCode: group.code,
      axis: "Y",
      total: Math.round(ly.Lep),
      segments: ySegs,
      sum: ySegs.reduce(function (a, b) { return a + b; }, 0)
    });
    sc.dimChains.push({
      jointCode: group.code,
      axis: "X",
      total: Math.round(p.Bep),
      segments: xSegs,
      sum: xSegs.reduce(function (a, b) { return a + b; }, 0)
    });

    addText(sc, "TEXT", fcx, fy0 + fpH + 3.5, "端板正面 " + c.nBoltsTotal + "M" + c.boltSpec.d + " (" + c.boltSpec.grade + ")", 2.2, { align: "center" });
  }

  function clampY(v, lo, hi) { return Math.max(lo, Math.min(hi, num(v, 0))); }

  // 2) 摇摆中柱顶铰接大样
  function drawRockerJointDetail(sc, group, c, elevBox, frontBox) {
    var colSec = group.rep.colSec || { h: 350, b: 200, tw: 8, tf: 12 };
    var beamSec = group.rep.beamLSec || { h: 450, b: 220, tw: 8, tf: 12 };
    var p = c.params;
    var s = Math.min((elevBox.w - 24) / 900, (elevBox.h - 24) / (beamSec.h + 420), 0.11);
    var cx = elevBox.x + elevBox.w * 0.5;
    var capY = elevBox.y + elevBox.h * 0.44;
    var colW = colSec.h * s, colH = 300 * s;
    var bH = beamSec.h * s, bW = 760 * s;

    // 摇摆柱
    addRect(sc, "STEEL_MAIN", cx - colW * 0.5, capY - colH, colW, colH, { sw: 0.5 });
    // 柱顶封头平端板
    addRect(sc, "STEEL_MAIN", cx - p.capL * s * 0.5, capY, p.capL * s, Math.max(1.2, p.capT * s), { sw: 0.55 });
    // 连续斜梁坐于封头板上
    addRect(sc, "STEEL_MAIN", cx - bW * 0.5, capY + Math.max(1.2, p.capT * s), bW, bH, { sw: 0.55 });
    // S8 柱顶短竖肋 + 梁腹板支承肋
    addLine(sc, "STIFFENER", cx, capY - 160 * s, cx, capY, { sw: 0.5 });
    addLine(sc, "STIFFENER", cx, capY + Math.max(1.2, p.capT * s), cx, capY + Math.max(1.2, p.capT * s) + bH, { sw: 0.5 });
    // 中心定位铰接螺栓
    addLine(sc, "BOLT", cx - 35 * s, capY - 4, cx - 35 * s, capY + 6, { sw: 0.45 });
    addLine(sc, "BOLT", cx + 35 * s, capY - 4, cx + 35 * s, capY + 6, { sw: 0.45 });
    addText(sc, "TEXT", cx, capY - colH - 6, "摇摆柱顶封头铰接 " + c.plateSpec, 2.2, { align: "center" });

    // 右侧封头板俯视平面
    var pw = p.capB * s, pl = p.capL * s;
    var px = frontBox.x + (frontBox.w - pw) * 0.5;
    var py = frontBox.y + (frontBox.h - pl) * 0.5;
    addRect(sc, "STEEL_MAIN", px, py, pw, pl, { sw: 0.55 });
    addCircle(sc, "BOLT", px + pw * 0.3, py + pl * 0.5, 1.5, { sw: 0.4 });
    addCircle(sc, "BOLT", px + pw * 0.7, py + pl * 0.5, 1.5, { sw: 0.4 });
    addLinearDim(sc, px, py, px + pw, py, -6, String(p.capB), 2.0);
    addLinearDim(sc, px + pw, py, px + pw, py + pl, -6, String(p.capL), 2.0);
  }

  // 3) 吊车实腹 H 型钢牛腿大样（J-C + S9 三组加劲板）
  function drawCorbelJointDetail(sc, group, c, elevBox, frontBox) {
    var colSec = group.rep.colSec || { h: 600, b: 250, tw: 10, tf: 14 };
    var p = c.params;
    var s = Math.min((elevBox.w - 30) / (colSec.h + p.cantL + 160), (elevBox.h - 24) / (p.hRoot + 380), 0.10);
    var cx0 = elevBox.x + 14;
    var cyTop = elevBox.y + elevBox.h * 0.68;
    var cW = colSec.h * s;
    var cH = (p.hRoot + 320) * s;

    // 钢柱
    addRect(sc, "STEEL_MAIN", cx0, cyTop - cH + 120 * s, cW, cH, { sw: 0.55 });
    // 牛腿悬臂梯形轮廓
    var xRoot = cx0 + cW;
    var xTip = xRoot + p.cantL * s;
    addPolyline(sc, "STEEL_MAIN", [
      [xRoot, cyTop],
      [xTip, cyTop],
      [xTip, cyTop - p.hTip * s],
      [xRoot, cyTop - p.hRoot * s]
    ], true, { sw: 0.55 });
    // S9-1 柱腹板对齐牛腿上下翼缘水平通长肋
    addRect(sc, "STIFFENER", cx0 + colSec.tf * s, cyTop - p.colRibT * s, cW - 2 * colSec.tf * s, Math.max(0.8, p.colRibT * s), { sw: 0.45 });
    addRect(sc, "STIFFENER", cx0 + colSec.tf * s, cyTop - p.hRoot * s, cW - 2 * colSec.tf * s, Math.max(0.8, p.colRibT * s), { sw: 0.45 });
    // S9-2 轨道中心轮压竖向支承肋
    var xRail = xRoot + p.eccMm * s;
    var hAtRail = p.hRoot - (p.hRoot - p.hTip) * (p.eccMm / p.cantL);
    addRect(sc, "STIFFENER", xRail - 0.6, cyTop - hAtRail * s, 1.2, hAtRail * s, { sw: 0.5 });
    // S9-3 悬臂外端封头板
    addRect(sc, "STIFFENER", xTip, cyTop - p.hTip * s, Math.max(0.9, p.endCapT * s), p.hTip * s, { sw: 0.5 });

    addWeldSymbol(sc, xRoot, cyTop, 1, "二级熔透", true);
    addLinearDim(sc, xRoot, cyTop, xRail, cyTop, 6, "e=" + p.eccMm, 2.0);
    addLinearDim(sc, xRoot, cyTop, xTip, cyTop, 12, "L=" + p.cantL, 2.0);

    // 右侧牛腿根部截面图
    var sw = p.bCorbel * s, sh = p.hRoot * s;
    var sx = frontBox.x + (frontBox.w - sw) * 0.5;
    var sy = frontBox.y + (frontBox.h - sh) * 0.5;
    addRect(sc, "STEEL_MAIN", sx, sy + sh - Math.max(1, p.tfCorbel * s), sw, Math.max(1, p.tfCorbel * s), { sw: 0.5 });
    addRect(sc, "STEEL_MAIN", sx, sy, sw, Math.max(1, p.tfCorbel * s), { sw: 0.5 });
    addRect(sc, "STEEL_MAIN", sx + (sw - Math.max(0.9, p.twCorbel * s)) * 0.5, sy, Math.max(0.9, p.twCorbel * s), sh, { sw: 0.5 });
    addText(sc, "TEXT", sx + sw * 0.5, sy - 6, "Dmax=" + fx(p.Dmax, 0) + "kN · " + c.plateSpec, 2.0, { align: "center" });
  }

  // 4) 钢柱脚双联大样（立面 + 底板平面 + 闭合尺寸链）
  function drawBaseJointDetail(sc, group, c, elevBox, frontBox) {
    var bp = c.params || {};
    var Lbase = num(bp.Lbase, 540), Bbase = num(bp.Bbase, 360), tBase = num(bp.tBase, 20);
    var Hc = num(bp.Hc, 450), Bc = num(bp.Bc, 220), tf = num(bp.tf, 12), tw = num(bp.tw, 8);
    var isFixed = !!c.isFixed;
    var isBoot = isFixed && c.baseStyle === "boot";
    var eA = num(bp.anchorEdge, 65);

    var sE = Math.min((elevBox.w - 28) / (Lbase + 120), (elevBox.h - 28) / (Math.max(360, num(bp.bootH, 260) + 180)));
    var sF = Math.min((frontBox.w - 30) / (Bbase + 120), (frontBox.h - 28) / (Lbase + 120));
    var s = Math.max(0.03, Math.min(sE, sF, 0.12));

    // 左：立面图
    var ex = elevBox.x + (elevBox.w - Lbase * s) * 0.5;
    var ey = elevBox.y + 18;
    var tDraw = Math.max(1.2, tBase * s);
    // 二次灌浆层 + 混凝土基础顶面线
    addRect(sc, "HIDDEN", ex - 6, ey - 50 * s, Lbase * s + 12, 50 * s, { sw: 0.25, dash: "2,1.5" });
    // 底板
    addRect(sc, "STEEL_MAIN", ex, ey, Lbase * s, tDraw, { sw: 0.6 });
    // 钢柱
    var colX = ex + (Lbase - Hc) * 0.5 * s;
    var colH = 320 * s;
    addRect(sc, "STEEL_MAIN", colX, ey + tDraw, Hc * s, colH, { sw: 0.55 });
    // 靴梁或平板竖肋
    if (isBoot) {
      var bh = num(bp.bootH, 260) * s;
      addPolyline(sc, "STIFFENER", [[ex, ey + tDraw], [ex, ey + tDraw + bh * 0.6], [colX, ey + tDraw + bh], [colX + Hc * s, ey + tDraw + bh], [ex + Lbase * s, ey + tDraw + bh * 0.6], [ex + Lbase * s, ey + tDraw]], true, { sw: 0.45 });
    } else if (isFixed) {
      var sh = num(bp.stiffH, 200) * s;
      addPolyline(sc, "STIFFENER", [[ex + 1, ey + tDraw], [colX, ey + tDraw + sh], [colX, ey + tDraw]], true, { sw: 0.45 });
      addPolyline(sc, "STIFFENER", [[ex + Lbase * s - 1, ey + tDraw], [colX + Hc * s, ey + tDraw + sh], [colX + Hc * s, ey + tDraw]], true, { sw: 0.45 });
    }
    // 抗剪键
    if (bp.useShearKey) {
      var kH = num(bp.keyH, 100) * s, kD = num(bp.keyD, 80) * s;
      addRect(sc, "STIFFENER", ex + (Lbase * s - kH) * 0.5, ey - kD, kH, kD, { sw: 0.45 });
    }
    // 锚栓
    var a1x = isFixed ? (ex + eA * s) : (colX + Hc * 0.28 * s);
    var a2x = isFixed ? (ex + (Lbase - eA) * s) : (colX + Hc * 0.72 * s);
    [a1x, a2x].forEach(function (ax) {
      addLine(sc, "BOLT", ax, ey - 10, ax, ey + tDraw + 8, { sw: 0.5 });
    });
    addText(sc, "TEXT", ex + Lbase * s * 0.5, ey + tDraw + colH + 4, (isFixed ? (isBoot ? "刚接靴梁柱脚" : "刚接平板柱脚") : "铰接平板柱脚") + " " + c.nAnchors + "M" + c.anchorD, 2.2, { align: "center" });

    // 右：底板平面图 + 严格闭合尺寸链
    var pw = Bbase * s, pl = Lbase * s;
    var px = frontBox.x + (frontBox.w - pw) * 0.44;
    var py = frontBox.y + (frontBox.h - pl) * 0.48;
    addRect(sc, "STEEL_MAIN", px, py, pw, pl, { sw: 0.55 });
    // H 型柱截面投影
    var hcx = px + (pw - Bc * s) * 0.5, hcy = py + (pl - Hc * s) * 0.5;
    addRect(sc, "HIDDEN", hcx, hcy, Bc * s, Math.max(0.8, tf * s), { sw: 0.3 });
    addRect(sc, "HIDDEN", hcx, hcy + Hc * s - Math.max(0.8, tf * s), Bc * s, Math.max(0.8, tf * s), { sw: 0.3 });
    addRect(sc, "HIDDEN", px + (pw - Math.max(0.7, tw * s)) * 0.5, hcy, Math.max(0.7, tw * s), Hc * s, { sw: 0.3 });

    var yOff = isFixed ? eA : Math.round((Lbase - Hc * 0.44) * 0.5);
    var xOff = Math.round(eA);
    var aYs = [yOff, Math.round(Lbase - yOff)];
    var aXs = [xOff, Math.round(Bbase - xOff)];
    aYs.forEach(function (ay) {
      aXs.forEach(function (ax) {
        addCircle(sc, "BOLT", px + ax * s, py + ay * s, Math.max(1.2, (c.anchorD * 0.55) * s), { sw: 0.45 });
      });
    });

    // 纵向与横向闭合尺寸链（0mm 误差）
    var yMid = Math.round(Lbase - 2 * yOff);
    var ySegs = [yOff, yMid, Math.round(Lbase - yOff - yMid)];
    addLinearDim(sc, px + pw, py, px + pw, py + ySegs[0] * s, -5.5, String(ySegs[0]), 2.0);
    addLinearDim(sc, px + pw, py + ySegs[0] * s, px + pw, py + (ySegs[0] + ySegs[1]) * s, -5.5, String(ySegs[1]), 2.0);
    addLinearDim(sc, px + pw, py + (ySegs[0] + ySegs[1]) * s, px + pw, py + pl, -5.5, String(ySegs[2]), 2.0);
    addLinearDim(sc, px + pw, py, px + pw, py + pl, -11.5, String(Math.round(Lbase)), 2.2);

    var xMid = Math.round(Bbase - 2 * xOff);
    var xSegs = [xOff, xMid, Math.round(Bbase - xOff - xMid)];
    addLinearDim(sc, px, py, px + xSegs[0] * s, py, -5.5, String(xSegs[0]), 2.0);
    addLinearDim(sc, px + xSegs[0] * s, py, px + (xSegs[0] + xSegs[1]) * s, py, -5.5, String(xSegs[1]), 2.0);
    addLinearDim(sc, px + (xSegs[0] + xSegs[1]) * s, py, px + pw, py, -5.5, String(xSegs[2]), 2.0);
    addLinearDim(sc, px, py, px + pw, py, -11.5, String(Math.round(Bbase)), 2.2);

    sc.dimChains.push({ jointCode: group.code, axis: "Y", total: Math.round(Lbase), segments: ySegs, sum: ySegs[0] + ySegs[1] + ySegs[2] });
    sc.dimChains.push({ jointCode: group.code, axis: "X", total: Math.round(Bbase), segments: xSegs, sum: xSegs[0] + xSegs[1] + xSegs[2] });
  }

  // =========================================================================
  // 总装：buildDetailSheetScene(result, opts)
  // =========================================================================
  function buildDetailSheetScene(result, opts) {
    var cfg = Object.assign({}, result.config || {}, opts || {});
    var dim = SHEET_DIMS[cfg.sheetSize === "A2" ? "A2" : "A1"];
    var W = dim.W, H = dim.H;
    var sc = createScene(W, H, result.frameTag + " 门式刚架设计详图");

    // 图框外框与内框
    var mL = 25, mR = 10, mT = 10, mB = 10;
    addRect(sc, "BORDER", 0, 0, W, H, { sw: 0.35 });
    addRect(sc, "BORDER", mL, mB, W - mL - mR, H - mT - mB, { sw: 0.7 });

    var workX = mL + 4, workY = mB + 22, workW = W - mL - mR - 8, workH = H - mT - mB - 26;

    // 底部国标图签栏
    addRect(sc, "BORDER", mL, mB, W - mL - mR, 18, { sw: 0.5 });
    addText(sc, "TEXT", mL + 8, mB + 11, "FrameLab 结构设计 · 单榀门式刚架设计详图（施工图深度）", 3.6, { bold: true });
    addText(sc, "TEXT", mL + 8, mB + 4.5, "依据规范：GB 51022-2015 / GB 50017-2017 / JGJ 82-2011 · 图号：" + result.frameTag + "-01 · 图幅：" + (cfg.sheetSize || "A1"), 2.4);
    addText(sc, "TEXT", W - mR - 8, mB + 8, "主节点：" + result.summary.passCount + "/" + result.summary.totalGroups + " 通过 (最大η=" + fx(result.summary.maxRatio, 2) + ")", 2.8, { align: "right", bold: true });

    var showElev = cfg.showElev !== false;
    var showDetails = cfg.showDetails !== false;
    var showBom = cfg.showBom !== false || cfg.showNotes !== false;

    var topH = showDetails ? workH * 0.48 : workH;
    var botH = showElev ? workH * 0.50 : workH;

    // 上半区：左 72% 立面图 + 右 28% 材料表与说明
    if (showElev) {
      var elevW = showBom ? workW * 0.72 - 3 : workW;
      drawFrameElevation(sc, result, { x: workX, y: workY + (showDetails ? botH + 4 : 0), w: elevW, h: topH });
    }
    if (showBom && showElev) {
      var bomW = workW * 0.28 - 3;
      drawBomAndNotes(sc, result, { x: workX + workW * 0.72 + 3, y: workY + (showDetails ? botH + 4 : 0), w: bomW, h: topH });
    }

    // 下半区：100% 宽自适应网格排布主节点 1:10 / 1:15 设计大样
    if (showDetails && result.groups && result.groups.length) {
      var groups = result.groups;
      var n = groups.length;
      var cols = n <= 2 ? n : (n <= 4 ? 2 : 3);
      var rows = Math.ceil(n / cols);
      var gap = 4;
      var cellW = (workW - gap * (cols - 1)) / cols;
      var cellH = (botH - gap * (rows - 1)) / rows;

      groups.forEach(function (g, idx) {
        var r = Math.floor(idx / cols);
        var col = idx % cols;
        var bx = workX + col * (cellW + gap);
        var by = workY + (rows - 1 - r) * (cellH + gap);
        drawJointDetailInBox(sc, g, cfg, { x: bx, y: by, w: cellW, h: cellH });
      });
    }

    return sc;
  }

  // =========================================================================
  // 渲染为矢量 SVG（支持深色 CAD / 白底蓝图、节点高亮与交互点击属性）
  // =========================================================================
  function renderSheetSVG(scene, opts) {
    var o = opts || {};
    var theme = o.theme === "light" ? "light" : "dark";
    var pal = LAYER_COLORS[theme];
    var hlCode = o.highlightCode || "";
    var W = scene.width, H = scene.height;

    function sy(y) { return H - y; }

    var out = [];
    out.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="100%" height="100%" class="pd-svg" data-theme="' + theme + '">');
    out.push('<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="' + pal.bg + '"/>');

    scene.entities.forEach(function (e) {
      var isHl = !!(hlCode && e.jointCode === hlCode);
      var stroke = isHl ? pal.HIGHLIGHT : (pal[e.layer] || pal.TEXT);
      var sw = num(e.sw, 0.35) * (isHl ? 1.8 : 1.0);
      var dashAttr = e.dash ? (' stroke-dasharray="' + e.dash + '"') : "";
      var jcAttr = e.jointCode ? (' data-joint-code="' + escXml(e.jointCode) + '"') : "";

      if (e.type === "line") {
        out.push('<line x1="' + fx(e.x1, 2) + '" y1="' + fx(sy(e.y1), 2) + '" x2="' + fx(e.x2, 2) + '" y2="' + fx(sy(e.y2), 2) + '" stroke="' + stroke + '" stroke-width="' + fx(sw, 2) + '"' + dashAttr + jcAttr + '/>');
      } else if (e.type === "polyline") {
        var ptsStr = e.pts.map(function (pt) { return fx(pt[0], 2) + "," + fx(sy(pt[1]), 2); }).join(" ");
        var tag = e.closed ? "polygon" : "polyline";
        out.push('<' + tag + ' points="' + ptsStr + '" fill="none" stroke="' + stroke + '" stroke-width="' + fx(sw, 2) + '"' + dashAttr + jcAttr + '/>');
      } else if (e.type === "circle") {
        var fill = e.fillBg ? pal.bg : "none";
        out.push('<circle cx="' + fx(e.cx, 2) + '" cy="' + fx(sy(e.cy), 2) + '" r="' + fx(e.r, 2) + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + fx(sw, 2) + '"' + dashAttr + jcAttr + '/>');
      } else if (e.type === "text") {
        var anchor = e.align === "center" ? "middle" : (e.align === "right" ? "end" : "start");
        var tx = fx(e.x, 2), ty = fx(sy(e.y), 2);
        var tfm = e.rot ? (' transform="rotate(' + fx(-e.rot, 1) + ' ' + tx + ' ' + ty + ')"') : "";
        var fw = e.bold ? ' font-weight="700"' : "";
        out.push('<text x="' + tx + '" y="' + ty + '" fill="' + stroke + '" font-size="' + fx(e.h, 2) + '" font-family="Consolas,Microsoft YaHei,sans-serif" text-anchor="' + anchor + '"' + fw + tfm + jcAttr + '>' + escXml(e.text) + '</text>');
      }
    });

    // 透明交互点击层（精准命中每个节点圈与大样框）
    (scene.hitBoxes || []).forEach(function (hb) {
      var isHl = !!(hlCode && hb.jointCode === hlCode);
      out.push('<rect class="pd-hitbox" data-joint-code="' + escXml(hb.jointCode) + '" x="' + fx(hb.x, 2) + '" y="' + fx(sy(hb.y + hb.h), 2) + '" width="' + fx(hb.w, 2) + '" height="' + fx(hb.h, 2) + '" fill="' + (isHl ? 'rgba(251,191,36,0.08)' : 'transparent') + '" stroke="' + (isHl ? pal.HIGHLIGHT : 'none') + '" stroke-width="0.7" style="cursor:pointer"><title>' + escXml(hb.label + '（点击打开节点详细设置）') + '</title></rect>');
    });

    out.push('</svg>');
    return out.join("");
  }

  // 弹窗内单节点 1:10 双联大样 SVG（< 15ms 实时重画）
  function renderJointDetailSVG(group, cfg, opts) {
    var sc = createScene(260, 145, group.code);
    drawJointDetailInBox(sc, group, cfg || { detailScale: 10, weldGrade: "grade2" }, { x: 2, y: 2, w: 256, h: 141 });
    return renderSheetSVG(sc, opts || { theme: (cfg && cfg.theme) || "dark" });
  }

  // 独立打印版 HTML
  function renderPrintableHTML(scene, result, opts) {
    var svg = renderSheetSVG(scene, Object.assign({ theme: "light" }, opts || {}));
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>' + escXml(scene.title) + '</title>' +
      '<style>@page{size:landscape;margin:8mm}body{margin:0;padding:12px;background:#f8fafc;font-family:"Microsoft YaHei",sans-serif}.sheet{background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.12);max-width:1400px;margin:0 auto}.bar{max-width:1400px;margin:0 auto 10px;display:flex;justify-content:space-between;align-items:center}button{padding:6px 14px;cursor:pointer}@media print{.bar{display:none}.sheet{box-shadow:none}}</style></head><body>' +
      '<div class="bar"><b>' + escXml(scene.title) + '</b><button onclick="window.print()">打印 / 另存为 PDF</button></div>' +
      '<div class="sheet">' + svg + '</div></body></html>';
  }

  var api = {
    SHEET_DIMS: SHEET_DIMS,
    buildDetailSheetScene: buildDetailSheetScene,
    renderSheetSVG: renderSheetSVG,
    renderJointDetailSVG: renderJointDetailSVG,
    renderPrintableHTML: renderPrintableHTML
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FramePortalDetailScene = api;
})(typeof window !== "undefined" ? window : globalThis);
