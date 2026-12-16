/* FrameLab DXF 双向互通模块（纯前端 ASCII DXF 导出配筋简图 + 导入轴网/梁柱底图） */
(function (global) {
  "use strict";

  function dxfHeader(layers) {
    var out = [
      "0", "SECTION",
      "2", "HEADER",
      "9", "$INSUNITS", "70", "4",
      "0", "ENDSEC",
      "0", "SECTION",
      "2", "TABLES",
      "0", "TABLE",
      "2", "LAYER",
      "70", String(layers.length)
    ];
    layers.forEach(function (ly) {
      out.push(
        "0", "LAYER",
        "2", ly.name,
        "70", "0",
        "62", String(ly.color || 7),
        "6", ly.ltype || "CONTINUOUS"
      );
    });
    out.push("0", "ENDTAB", "0", "ENDSEC");
    out.push("0", "SECTION", "2", "ENTITIES");
    return out;
  }

  function dxfFooter(out) {
    out.push("0", "ENDSEC", "0", "EOF");
    return out.join("\r\n") + "\r\n";
  }

  function addLine(out, layer, x1, y1, x2, y2, color) {
    out.push(
      "0", "LINE",
      "8", layer,
      "10", Number(x1).toFixed(2),
      "20", Number(y1).toFixed(2),
      "30", "0.0",
      "11", Number(x2).toFixed(2),
      "21", Number(y2).toFixed(2),
      "31", "0.0"
    );
    if (color != null) { out.push("62", String(color)); }
  }

  function addRect(out, layer, cx, cy, w, h, color) {
    var x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2;
    addLine(out, layer, x0, y0, x1, y0, color);
    addLine(out, layer, x1, y0, x1, y1, color);
    addLine(out, layer, x1, y1, x0, y1, color);
    addLine(out, layer, x0, y1, x0, y0, color);
  }

  function addText(out, layer, x, y, text, height, angleDeg, color) {
    if (!text) { return; }
    var clean = String(text).replace(/[\r\n]+/g, " ");
    out.push(
      "0", "TEXT",
      "8", layer,
      "10", Number(x).toFixed(2),
      "20", Number(y).toFixed(2),
      "30", "0.0",
      "40", Number(height || 180).toFixed(1),
      "1", clean,
      "50", Number(angleDeg || 0).toFixed(1)
    );
    if (color != null) { out.push("62", String(color)); }
  }

  function addPolyline(out, layer, pts, closed, color) {
    if (!pts || pts.length < 2) { return; }
    out.push("0", "LWPOLYLINE", "8", layer);
    if (color != null) { out.push("62", String(color)); }
    out.push("90", String(pts.length), "70", closed ? "1" : "0");
    pts.forEach(function (q) {
      out.push("10", Number(q[0]).toFixed(2), "20", Number(q[1]).toFixed(2));
    });
  }

  function appendSceneEntitiesToDXF(out, scene, opts, ox, oy) {
    opts = opts || {};
    var scale = 1000; // m -> mm
    var layers = opts.layers || { grid: true, beams: true, columns: true, walls: true, joints: true, slabs: false };
    var showGrid = layers.grid !== false;
    var slabOnly = !!layers.slabs && !layers.beams && !layers.columns && !layers.walls;
    var showBeams = !slabOnly && layers.beams !== false;
    var showCols = !slabOnly && layers.columns !== false;
    var showWalls = !slabOnly && layers.walls !== false;
    var showJoints = !slabOnly && layers.joints !== false;
    var showSlabs = !!layers.slabs;
    var mode = opts.mode || "rebar";

    var bnd = (scene && scene.bounds) || { minX: 0, maxX: 12, minY: 0, maxY: 12 };
    function sx(x) { return ox + (Number(x || 0) - bnd.minX) * scale; }
    function sy(y) { return oy + (Number(y || 0) - bnd.minY) * scale; }

    var widthMm = Math.max(4000, (bnd.maxX - bnd.minX) * scale);
    var heightMm = Math.max(4000, (bnd.maxY - bnd.minY) * scale);

    // 楼层标题与图框外框
    var titleTxt = (scene && (scene.title || (scene.storyName + (scene.zElev != null ? (" Z=" + Number(scene.zElev).toFixed(2) + "m") : "")))) || "FrameLab Rebar Plan";
    if (slabOnly) { titleTxt += " [SLAB]"; }
    addText(out, "AXIS", ox, oy + heightMm + 900, titleTxt, 320, 0, 7);
    if (opts.drawFrame) {
      addPolyline(out, "AXIS", [
        [ox - 800, oy - 800],
        [ox + widthMm + 800, oy - 800],
        [ox + widthMm + 800, oy + heightMm + 1450],
        [ox - 800, oy + heightMm + 1450]
      ], true, 8);
    }

    // 0. 轴网线
    if (showGrid && scene && Array.isArray(scene.gridLines)) {
      scene.gridLines.forEach(function (g) {
        if (!g) { return; }
        addLine(out, "AXIS", sx(g.x1), sy(g.y1), sx(g.x2), sy(g.y2), 8);
        if (g.label) {
          addText(out, "AXIS", sx(g.x1) - 180, sy(g.y1) - 180, String(g.label), 180, 0, 8);
        }
      });
    }

    // 1. 楼板（板模式或开启板图层）
    if (showSlabs && scene && Array.isArray(scene.slabs)) {
      scene.slabs.forEach(function (sl) {
        if (!sl || !sl.pts || sl.pts.length < 3) { return; }
        var failS = sl.ok === false;
        var lyS = failS ? "OVER_FAIL" : "SLAB";
        var colS = failS ? 1 : 9;
        var poly = sl.pts.map(function (p) { return [sx(p.x), sy(p.y)]; });
        addPolyline(out, lyS, poly, true, colS);
        var cx = sx(sl.cx), cy = sy(sl.cy);
        var hMm = Math.round((sl.t || 0.12) * 1000);
        var txtS = (sl.label || "S") + " h=" + hMm;
        if (sl.pi) {
          var px = sl.pi.botX || sl.pi.AsBotX || "";
          var py = sl.pi.botY || sl.pi.AsBotY || "";
          if (px || py) { txtS += " B:" + (px || "-") + "/" + (py || "-"); }
        }
        if (failS) { txtS += " [FAIL]"; }
        addText(out, failS ? "OVER_FAIL" : "REBAR_TEXT", cx - 320, cy, txtS, 140, 0, failS ? 1 : 2);
      });
    }

    // 2. 剪力墙
    if ((showWalls || slabOnly) && scene && Array.isArray(scene.walls)) {
      scene.walls.forEach(function (w) {
        if (!w) { return; }
        var failW = !slabOnly && w.ok === false;
        var lyW = failW ? "OVER_FAIL" : "WALL";
        var colW = slabOnly ? 8 : (failW ? 1 : 6);
        var x1 = sx(w.x1), y1 = sy(w.y1), x2 = sx(w.x2), y2 = sy(w.y2);
        var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
        var halfT = Math.max(80, (w.t || 0.25) * scale * 0.5);
        var nx = -dy / L * halfT, ny = dx / L * halfT;
        addPolyline(out, lyW, [
          [x1 + nx, y1 + ny], [x2 + nx, y2 + ny],
          [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]
        ], true, colW);
        if (showWalls) {
          var angW = Math.atan2(dy, dx) * 180 / Math.PI;
          if (angW > 90 + 1e-3) { angW -= 180; }
          else if (angW <= -90 + 1e-3) { angW += 180; }
          var wTxt = (w.label || "W") + " t=" + Math.round((w.t || 0.25) * 1000);
          if (w.pi && w.pi.shortText) { wTxt += " " + w.pi.shortText; }
          if (failW) { wTxt += " [FAIL]"; }
          addText(out, failW ? "OVER_FAIL" : "REBAR_TEXT", (x1 + x2) * 0.5, (y1 + y2) * 0.5 + halfT + 140, wTxt, 140, angW, failW ? 1 : 2);
        }
      });
    }

    // 3. 梁与连梁
    if ((showBeams || slabOnly) && scene && Array.isArray(scene.beams)) {
      scene.beams.forEach(function (b) {
        if (!b) { return; }
        var failB = !slabOnly && b.ok === false;
        var lyB = failB ? "OVER_FAIL" : "BEAM";
        var colB = slabOnly ? 8 : (failB ? 1 : 3);
        var p1 = [sx(b.x1), sy(b.y1)], p2 = [sx(b.x2), sy(b.y2)];
        addLine(out, lyB, p1[0], p1[1], p2[0], p2[1], colB);
        if (!showBeams) { return; }
        var mx = (p1[0] + p2[0]) * 0.5, my = (p1[1] + p2[1]) * 0.5;
        var ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180 / Math.PI;
        if (ang > 90 + 1e-3) { ang -= 180; }
        else if (ang <= -90 + 1e-3) { ang += 180; }
        var rad = ang * Math.PI / 180;
        var nx = -Math.sin(rad), ny = Math.cos(rad);
        var sec = b.sec || { b: 0.25, h: 0.5 };
        var r = b.r || null;
        var bDimTxt = sec.type === "pipe" ? ("D" + Math.round((sec.d || 0.219) * 1000) + "x" + Math.round((sec.t || 0.008) * 1000))
          : (sec.type === "box" ? ("BOX" + Math.round((sec.h || 0.3) * 1000) + "x" + Math.round((sec.b || 0.3) * 1000) + "x" + Math.round((sec.tw || sec.t || 0.01) * 1000))
          : (sec.type === "I" ? ("H" + Math.round((sec.h || 0.4) * 1000) + "x" + Math.round((sec.b || 0.2) * 1000))
          : (sec.type === "circle" ? ("D" + Math.round((sec.d || 0.4) * 1000))
          : (Math.round((sec.b || 0.25) * 1000) + "x" + Math.round((sec.h || 0.5) * 1000)))));
        var bTxt = (b.label || ("B" + b.memberId)) + " " + bDimTxt;
        if (r) {
          if (r.type === "steel") {
            var _piB = r.planInfo || b.pi || {};
            bTxt += " eta_s=" + (_piB.yjkStabEta || r.yjkStabEta || r.yjkEta || Number(r.ratio || 0).toFixed(2));
            if (_piB.lamMax > 0 && _piB.lamLim > 0) { bTxt += " lam=" + Math.round(_piB.lamMax) + "/" + Math.round(_piB.lamLim); }
          } else if (mode === "real" && b.pi && (b.pi.realTop || b.pi.realBot)) {
            if (b.pi.realTop) { addText(out, failB ? "OVER_FAIL" : "REBAR_TEXT", mx + nx * 240, my + ny * 240, "T:" + b.pi.realTop, 145, ang, failB ? 1 : 2); }
            if (b.pi.realBot) { addText(out, failB ? "OVER_FAIL" : "REBAR_TEXT", mx - nx * 260, my - ny * 260, "B:" + b.pi.realBot, 145, ang, failB ? 1 : 2); }
          } else if (r.yjkTop || (b.pi && b.pi.yjkTop)) {
            var yTop = r.yjkTop || (b.pi && b.pi.yjkTop) || "";
            var yBot = r.yjkBot || (b.pi && b.pi.yjkBot) || "";
            var yG = r.yjkG || (b.pi && b.pi.yjkG) || "";
            addText(out, failB ? "OVER_FAIL" : "REBAR_TEXT", mx + nx * 240, my + ny * 240, "T:" + yTop + (yG ? (" " + yG) : ""), 145, ang, failB ? 1 : 2);
            if (yBot) { addText(out, failB ? "OVER_FAIL" : "REBAR_TEXT", mx - nx * 260, my - ny * 260, "B:" + yBot, 145, ang, failB ? 1 : 2); }
          }
          if (failB && r.planInfo && r.planInfo.failTags && r.planInfo.failTags.length) {
            bTxt += " [" + r.planInfo.failTags.join("/") + "]";
          }
        }
        addText(out, failB ? "OVER_FAIL" : "REBAR_TEXT", mx + nx * 50, my + ny * 50, bTxt, 145, ang, failB ? 1 : 7);
      });
    }

    // 4. 柱
    if ((showCols || slabOnly) && scene && Array.isArray(scene.columns)) {
      scene.columns.forEach(function (c) {
        if (!c) { return; }
        var failC = !slabOnly && c.ok === false;
        var lyC = failC ? "OVER_FAIL" : "COL";
        var colColor = slabOnly ? 8 : (failC ? 1 : 5);
        var cx = sx(c.x), cy = sy(c.y);
        var sec = c.sec || { b: 0.4, h: 0.4 };
        var bw = (sec.b || sec.d || 0.4) * scale;
        var bh = (sec.h || sec.d || 0.4) * scale;
        if (sec.type === "circle") {
          out.push("0", "CIRCLE", "8", lyC, "62", String(colColor), "10", cx.toFixed(1), "20", cy.toFixed(1), "40", (bw * 0.5).toFixed(1));
        } else if (sec.type === "pipe") {
          var rOutD = bw * 0.5, tD = (sec.t || 0.01) * scale;
          var rInD = Math.max(rOutD * 0.15, rOutD - tD);
          out.push("0", "CIRCLE", "8", lyC, "62", String(colColor), "10", cx.toFixed(1), "20", cy.toFixed(1), "40", rOutD.toFixed(1));
          out.push("0", "CIRCLE", "8", lyC, "62", String(colColor), "10", cx.toFixed(1), "20", cy.toFixed(1), "40", rInD.toFixed(1));
        } else if (sec.type === "box") {
          var twD = (sec.tw || sec.t || 0.01) * scale, tfD = (sec.tf || sec.t || sec.tw || 0.01) * scale;
          addRect(out, lyC, cx, cy, bw, bh, colColor);
          addRect(out, lyC, cx, cy, Math.max(bw * 0.15, bw - 2 * twD), Math.max(bh * 0.15, bh - 2 * tfD), colColor);
        } else if (sec.type === "I") {
          var twI = Math.min((sec.tw || 0.01) * scale, bw * 0.8), tfI = Math.min((sec.tf || 0.014) * scale, bh * 0.45);
          var xL = cx - bw / 2, xR = cx + bw / 2, yT = cy + bh / 2, yB = cy - bh / 2;
          addPolyline(out, lyC, [
            [xL, yT], [xR, yT], [xR, yT - tfI], [cx + twI / 2, yT - tfI],
            [cx + twI / 2, yB + tfI], [xR, yB + tfI], [xR, yB], [xL, yB],
            [xL, yB + tfI], [cx - twI / 2, yB + tfI], [cx - twI / 2, yT - tfI], [xL, yT - tfI]
          ], true, colColor);
        } else {
          addRect(out, lyC, cx, cy, bw, bh, colColor);
        }
        if (!showCols) { return; }
        var r = c.r || null;
        var colLbl = c.label || ("C" + c.memberId);
        if (r && r.type === "steel") {
          var _piC = r.planInfo || c.pi || {};
          var _esC = isFinite(_piC.etaStab) ? _piC.etaStab : Number(r.etaStab || r.ratio || 0);
          var _esIn = isFinite(_piC.etaStabIn) ? _piC.etaStabIn : _esC;
          var _esOut = isFinite(_piC.etaStabOut) ? _piC.etaStabOut : _esC;
          colLbl += " eta_s=" + (Math.abs(_esIn - _esOut) >= 0.005 ? (_esIn.toFixed(2) + "/" + _esOut.toFixed(2)) : _esC.toFixed(2));
          if (_piC.lamMax > 0 && _piC.lamLim > 0) { colLbl += " lam=" + Math.round(_piC.lamMax) + "/" + Math.round(_piC.lamLim); }
        } else if (c.pi && c.pi.label) { colLbl += " " + c.pi.label; }
        else if (r && r.planInfo && r.planInfo.label) { colLbl += " " + r.planInfo.label; }
        else if (r && r.cage && r.cage.shortText) { colLbl += " " + r.cage.shortText; }
        if (failC) { colLbl += " [FAIL]"; }
        addText(out, failC ? "OVER_FAIL" : "REBAR_TEXT", cx + bw * 0.55, cy + bh * 0.55, colLbl, 155, 0, failC ? 1 : 2);
      });
    }

    // 5. 节点核心区超限标识
    if (showJoints && scene && Array.isArray(scene.joints)) {
      scene.joints.forEach(function (j) {
        if (!j || (j.ok && (j.etaSec || 0) < 0.85)) { return; }
        var jx = sx(j.x), jy = sy(j.y);
        var jCol = !j.ok ? 1 : 2;
        addRect(out, !j.ok ? "OVER_FAIL" : "REBAR_TEXT", jx, jy, 600, 600, jCol);
        addText(out, !j.ok ? "OVER_FAIL" : "REBAR_TEXT", jx - 240, jy - 460, (!j.ok ? "J-FAIL " : "J ") + Number(j.etaSec || 0).toFixed(2), 130, 0, jCol);
      });
    }

    return { widthMm: widthMm, heightMm: heightMm };
  }

  /**
   * 从单个 FrameRebarPlan 场景导出标准 AutoCAD ASCII DXF（单位：mm）
   */
  function exportSceneDXF(scene, opts) {
    opts = opts || {};
    var layers = [
      { name: "AXIS", color: 8 },
      { name: "BEAM", color: 3 },
      { name: "COL", color: 5 },
      { name: "WALL", color: 6 },
      { name: "SLAB", color: 9 },
      { name: "REBAR_TEXT", color: 2 },
      { name: "OVER_FAIL", color: 1 }
    ];
    var out = dxfHeader(layers);
    if (scene) {
      appendSceneEntitiesToDXF(out, scene, opts, 0, 0);
    }
    return dxfFooter(out);
  }

  /**
   * 将全楼多个 FrameRebarPlan 场景平铺排布到同一张 AutoCAD ASCII DXF（单位：mm）
   */
  function exportAllFloorsDXF(scenes, opts) {
    opts = opts || {};
    var layers = [
      { name: "AXIS", color: 8 },
      { name: "BEAM", color: 3 },
      { name: "COL", color: 5 },
      { name: "WALL", color: 6 },
      { name: "SLAB", color: 9 },
      { name: "REBAR_TEXT", color: 2 },
      { name: "OVER_FAIL", color: 1 }
    ];
    var out = dxfHeader(layers);
    var list = Array.isArray(scenes) ? scenes.filter(Boolean) : [];
    if (!list.length) { return dxfFooter(out); }

    var cols = opts.cols || (list.length <= 2 ? list.length : 3);
    var scale = 1000;
    var maxW = 6000, maxH = 6000;
    list.forEach(function (sc) {
      var b = sc.bounds || { minX: 0, maxX: 12, minY: 0, maxY: 12 };
      maxW = Math.max(maxW, (b.maxX - b.minX) * scale);
      maxH = Math.max(maxH, (b.maxY - b.minY) * scale);
    });
    var stepX = maxW + 4500;
    var stepY = maxH + 4500;
    var headerTitle = (opts.projectName || "FrameLab") + " All-Floor Rebar Plan (" + list.length + " Stories)";
    addText(out, "AXIS", 0, stepY + 1800, headerTitle, 420, 0, 7);

    list.forEach(function (sc, idx) {
      var col = idx % cols;
      var row = Math.floor(idx / cols);
      var ox = col * stepX;
      var oy = -row * stepY;
      appendSceneEntitiesToDXF(out, sc, Object.assign({}, opts, { drawFrame: true }), ox, oy);
    });
    return dxfFooter(out);
  }

  /**
   * 导出当前模型或平面配筋简图为标准 AutoCAD ASCII DXF（单位：mm）
   */
  function exportRebarPlanDXF(opts) {
    opts = opts || {};
    if (opts.scenes && Array.isArray(opts.scenes)) {
      return exportAllFloorsDXF(opts.scenes, opts);
    }
    if (opts.scene) {
      return exportSceneDXF(opts.scene, opts);
    }
    var model = opts.model;
    var designRes = opts.designRes || null;
    var memSec = opts.memSec || {};
    var storyZ = opts.storyZ;
    var scale = 1000; // m -> mm

    var layers = [
      { name: "AXIS", color: 8 },
      { name: "BEAM", color: 3 },
      { name: "COL", color: 5 },
      { name: "WALL", color: 6 },
      { name: "SLAB", color: 9 },
      { name: "REBAR_TEXT", color: 2 },
      { name: "OVER_FAIL", color: 1 }
    ];
    var out = dxfHeader(layers);
    if (!model || !model.nodes || !model.members) {
      return dxfFooter(out);
    }

    var nmap = {};
    var hasZ = model.nodes.some(function (n) { return n && n.z != null && Math.abs(n.z) > 1e-6; });
    model.nodes.forEach(function (n) { nmap[n.id] = n; });

    function nXY(n) {
      return hasZ ? [Number(n.x || 0) * scale, Number(n.y || 0) * scale] : [Number(n.x || 0) * scale, Number(n.y || 0) * scale];
    }
    function nZ(n) {
      return hasZ ? Number(n.z || 0) : 0;
    }

    // 导出标题注释
    var minX = Infinity, maxY = -Infinity;
    model.nodes.forEach(function (n) {
      var xy = nXY(n);
      if (xy[0] < minX) { minX = xy[0]; }
      if (xy[1] > maxY) { maxY = xy[1]; }
    });
    if (!isFinite(minX)) { minX = 0; maxY = 0; }
    var titleTxt = "FrameLab Rebar Plan DXF" + (storyZ != null ? (" Z=" + Number(storyZ).toFixed(2) + "m") : " (All Stories)");
    addText(out, "AXIS", minX, maxY + 900, titleTxt, 320, 0, 7);

    // 1. 导出梁与柱
    model.members.forEach(function (m) {
      if (m.isWallEmbed) { return; }
      var ni = nmap[m.i != null ? m.i : m.a], nj = nmap[m.j != null ? m.j : m.b];
      if (!ni || !nj) { return; }
      var zi = nZ(ni), zj = nZ(nj);
      var isCol = hasZ && Math.abs(zi - zj) > 0.3 && Math.hypot(ni.x - nj.x, ni.y - nj.y) < 0.35;
      if (storyZ != null && hasZ) {
        if (isCol) {
          if (Math.max(zi, zj) < storyZ - 0.35 || Math.min(zi, zj) > storyZ + 0.35) { return; }
        } else {
          if (Math.abs((zi + zj) * 0.5 - storyZ) > 0.4) { return; }
        }
      }
      var p1 = nXY(ni), p2 = nXY(nj);
      var r = (designRes && designRes.members) ? designRes.members[m.id] : null;
      var fail = !!(r && r.ok === false);
      var sec = memSec[m.id] || { b: 0.3, h: 0.5 };

      if (isCol) {
        var bw = (sec.b || sec.d || 0.4) * scale;
        var bh = (sec.h || sec.d || 0.4) * scale;
        var lyC = fail ? "OVER_FAIL" : "COL";
        var colColor = fail ? 1 : 5;
        if (sec.type === "circle") {
          out.push("0", "CIRCLE", "8", lyC, "62", String(colColor), "10", p1[0].toFixed(1), "20", p1[1].toFixed(1), "40", (bw * 0.5).toFixed(1));
        } else if (sec.type === "pipe") {
          var rOutD = bw * 0.5, tD = (sec.t || 0.01) * scale;
          var rInD = Math.max(rOutD * 0.15, rOutD - tD);
          out.push("0", "CIRCLE", "8", lyC, "62", String(colColor), "10", p1[0].toFixed(1), "20", p1[1].toFixed(1), "40", rOutD.toFixed(1));
          out.push("0", "CIRCLE", "8", lyC, "62", String(colColor), "10", p1[0].toFixed(1), "20", p1[1].toFixed(1), "40", rInD.toFixed(1));
        } else if (sec.type === "box") {
          var twD = (sec.tw || sec.t || 0.01) * scale, tfD = (sec.tf || sec.t || sec.tw || 0.01) * scale;
          addRect(out, lyC, p1[0], p1[1], bw, bh, colColor);
          addRect(out, lyC, p1[0], p1[1], Math.max(bw * 0.15, bw - 2 * twD), Math.max(bh * 0.15, bh - 2 * tfD), colColor);
        } else if (sec.type === "I") {
          var twI = Math.min((sec.tw || 0.01) * scale, bw * 0.8), tfI = Math.min((sec.tf || 0.014) * scale, bh * 0.45);
          var xL = p1[0] - bw / 2, xR = p1[0] + bw / 2, yT = p1[1] + bh / 2, yB = p1[1] - bh / 2;
          var iPts = [
            [xL, yT], [xR, yT], [xR, yT - tfI], [p1[0] + twI / 2, yT - tfI],
            [p1[0] + twI / 2, yB + tfI], [xR, yB + tfI], [xR, yB], [xL, yB],
            [xL, yB + tfI], [p1[0] - twI / 2, yB + tfI], [p1[0] - twI / 2, yT - tfI], [xL, yT - tfI]
          ];
          out.push("0", "LWPOLYLINE", "8", lyC, "62", String(colColor), "90", String(iPts.length), "70", "1");
          iPts.forEach(function (q) { out.push("10", q[0].toFixed(1), "20", q[1].toFixed(1)); });
        } else {
          addRect(out, lyC, p1[0], p1[1], bw, bh, colColor);
        }
        var colLbl = "C" + m.id;
        if (r && r.type === "steel") {
          var _piC = r.planInfo || {};
          var _esC = isFinite(_piC.etaStab) ? _piC.etaStab : Number(r.etaStab || r.ratio || 0);
          var _esIn = isFinite(_piC.etaStabIn) ? _piC.etaStabIn : _esC;
          var _esOut = isFinite(_piC.etaStabOut) ? _piC.etaStabOut : _esC;
          colLbl += " eta_s=" + (Math.abs(_esIn - _esOut) >= 0.005 ? (_esIn.toFixed(2) + "/" + _esOut.toFixed(2)) : _esC.toFixed(2));
          if (_piC.lamMax > 0 && _piC.lamLim > 0) { colLbl += " lam=" + Math.round(_piC.lamMax) + "/" + Math.round(_piC.lamLim); }
        } else if (r && r.planInfo && r.planInfo.label) { colLbl += " " + r.planInfo.label; }
        else if (r && r.cage && r.cage.shortText) { colLbl += " " + r.cage.shortText; }
        if (fail) { colLbl += " [FAIL]"; }
        addText(out, fail ? "OVER_FAIL" : "REBAR_TEXT", p1[0] + bw * 0.55, p1[1] + bh * 0.55, colLbl, 160, 0, fail ? 1 : 2);
      } else {
        var lyB = fail ? "OVER_FAIL" : "BEAM";
        addLine(out, lyB, p1[0], p1[1], p2[0], p2[1], fail ? 1 : 3);
        var mx = (p1[0] + p2[0]) * 0.5, my = (p1[1] + p2[1]) * 0.5;
        var ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180 / Math.PI;
        if (ang > 90 + 1e-3) { ang -= 180; }
        else if (ang <= -90 + 1e-3) { ang += 180; }
        var rad = ang * Math.PI / 180;
        var nx = -Math.sin(rad), ny = Math.cos(rad);
        var bDimTxt = sec.type === "pipe" ? ("D" + Math.round((sec.d || 0.219) * 1000) + "x" + Math.round((sec.t || 0.008) * 1000))
          : (sec.type === "box" ? ("BOX" + Math.round((sec.h || 0.3) * 1000) + "x" + Math.round((sec.b || 0.3) * 1000) + "x" + Math.round((sec.tw || sec.t || 0.01) * 1000))
          : (sec.type === "I" ? ("H" + Math.round((sec.h || 0.4) * 1000) + "x" + Math.round((sec.b || 0.2) * 1000))
          : (sec.type === "circle" ? ("D" + Math.round((sec.d || 0.4) * 1000))
          : (Math.round((sec.b || 0.25) * 1000) + "x" + Math.round((sec.h || 0.5) * 1000)))));
        var bTxt = "B" + m.id + " " + bDimTxt;
        if (r) {
          if (r.type === "steel") {
            var _piB = r.planInfo || {};
            bTxt += " eta_s=" + (_piB.yjkStabEta || r.yjkStabEta || r.yjkEta || Number(r.ratio || 0).toFixed(2));
            if (_piB.lamMax > 0 && _piB.lamLim > 0) { bTxt += " lam=" + Math.round(_piB.lamMax) + "/" + Math.round(_piB.lamLim); }
          } else if (r.yjkTop) {
            addText(out, fail ? "OVER_FAIL" : "REBAR_TEXT", mx + nx * 240, my + ny * 240, "T:" + r.yjkTop + " " + (r.yjkG || ""), 150, ang, fail ? 1 : 2);
            addText(out, fail ? "OVER_FAIL" : "REBAR_TEXT", mx - nx * 260, my - ny * 260, "B:" + (r.yjkBot || ""), 150, ang, fail ? 1 : 2);
          }
          if (fail && r.planInfo && r.planInfo.failTags && r.planInfo.failTags.length) {
            bTxt += " [" + r.planInfo.failTags.join("/") + "]";
          }
        }
        addText(out, fail ? "OVER_FAIL" : "REBAR_TEXT", mx + nx * 50, my + ny * 50, bTxt, 150, ang, fail ? 1 : 7);
      }
    });

    // 2. 导出楼板/墙边界
    (model.areas || []).forEach(function (a) {
      if (!a || !a.nodes || a.nodes.length < 3) { return; }
      var pts = a.nodes.map(function (nid) { return nmap[nid]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      if (storyZ != null && hasZ) {
        var avgZ = pts.reduce(function (s, p) { return s + nZ(p); }, 0) / pts.length;
        if (Math.abs(avgZ - storyZ) > 0.5) { return; }
      }
      var lyA = (a.role === "wall" || a.isWall) ? "WALL" : "SLAB";
      for (var i = 0; i < pts.length; i++) {
        var pa = nXY(pts[i]), pb = nXY(pts[(i + 1) % pts.length]);
        addLine(out, lyA, pa[0], pa[1], pb[0], pb[1], lyA === "WALL" ? 6 : 9);
      }
    });

    return dxfFooter(out);
  }

  /**
   * 解析标准 ASCII DXF 文本（提取 LINE / LWPOLYLINE 为结构节点与杆件）
   */
  function parseDXF(dxfText, opts) {
    opts = opts || {};
    var lines = String(dxfText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    var pairs = [];
    for (var i = 0; i + 1 < lines.length; i += 2) {
      pairs.push([lines[i].trim(), lines[i + 1].trim()]);
    }

    var inEntities = false;
    var segs = [];
    var curType = null;
    var curObj = null;

    function flushEntity() {
      if (!curType || !curObj) { return; }
      if (curType === "LINE" && curObj.x1 != null && curObj.x2 != null) {
        segs.push({
          x1: curObj.x1, y1: curObj.y1 || 0, z1: curObj.z1 || 0,
          x2: curObj.x2, y2: curObj.y2 || 0, z2: curObj.z2 || 0,
          layer: curObj.layer || "0"
        });
      } else if (curType === "LWPOLYLINE" && curObj.pts && curObj.pts.length >= 2) {
        var pts = curObj.pts;
        for (var k = 0; k < pts.length - 1; k++) {
          segs.push({
            x1: pts[k][0], y1: pts[k][1], z1: curObj.elev || 0,
            x2: pts[k + 1][0], y2: pts[k + 1][1], z2: curObj.elev || 0,
            layer: curObj.layer || "0"
          });
        }
        if (curObj.closed && pts.length >= 3) {
          segs.push({
            x1: pts[pts.length - 1][0], y1: pts[pts.length - 1][1], z1: curObj.elev || 0,
            x2: pts[0][0], y2: pts[0][1], z2: curObj.elev || 0,
            layer: curObj.layer || "0"
          });
        }
      }
    }

    for (var pi = 0; pi < pairs.length; pi++) {
      var code = pairs[pi][0], val = pairs[pi][1];
      if (code === "2" && val === "ENTITIES") { inEntities = true; continue; }
      if (inEntities && code === "0" && val === "ENDSEC") { flushEntity(); break; }
      if (!inEntities) { continue; }

      if (code === "0") {
        flushEntity();
        curType = val;
        curObj = { pts: [] };
        continue;
      }
      if (!curObj) { continue; }
      if (code === "8") { curObj.layer = val; }
      else if (curType === "LINE") {
        if (code === "10") { curObj.x1 = parseFloat(val); }
        else if (code === "20") { curObj.y1 = parseFloat(val); }
        else if (code === "30") { curObj.z1 = parseFloat(val); }
        else if (code === "11") { curObj.x2 = parseFloat(val); }
        else if (code === "21") { curObj.y2 = parseFloat(val); }
        else if (code === "31") { curObj.z2 = parseFloat(val); }
      } else if (curType === "LWPOLYLINE") {
        if (code === "70") { curObj.closed = (parseInt(val, 10) & 1) === 1; }
        else if (code === "38") { curObj.elev = parseFloat(val) || 0; }
        else if (code === "10") { curObj._px = parseFloat(val); }
        else if (code === "20") {
          if (curObj._px != null) { curObj.pts.push([curObj._px, parseFloat(val)]); curObj._px = null; }
        }
      }
    }

    if (!segs.length) {
      return { nodes: [], members: [], stats: { rawSegments: 0, scaleUsed: 1 } };
    }

    // 自动判断单位：跨度 > 150 认为是 mm，按 0.001 转为 m
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    segs.forEach(function (g) {
      minX = Math.min(minX, g.x1, g.x2); maxX = Math.max(maxX, g.x1, g.x2);
      minY = Math.min(minY, g.y1, g.y2); maxY = Math.max(maxY, g.y1, g.y2);
    });
    var span = Math.max(maxX - minX, maxY - minY);
    var unitScale = opts.scale != null ? Number(opts.scale) : (span > 150 ? 0.001 : 1.0);
    var baseZ = Number(opts.elevZ != null ? opts.elevZ : 0);
    var tol = Number(opts.tol || 0.02);

    var nodes = [];
    function getOrAddNode(x, y, z) {
      for (var i = 0; i < nodes.length; i++) {
        if (Math.hypot(nodes[i].x - x, nodes[i].y - y, nodes[i].z - z) <= tol) {
          return nodes[i].id;
        }
      }
      var id = nodes.length + 1;
      nodes.push({ id: id, x: +x.toFixed(4), y: +y.toFixed(4), z: +z.toFixed(4) });
      return id;
    }

    var members = [];
    var seen = {};
    segs.forEach(function (g) {
      var x1 = (g.x1 - minX) * unitScale, y1 = (g.y1 - minY) * unitScale, z1 = g.z1 * unitScale + baseZ;
      var x2 = (g.x2 - minX) * unitScale, y2 = (g.y2 - minY) * unitScale, z2 = g.z2 * unitScale + baseZ;
      if (Math.hypot(x2 - x1, y2 - y1, z2 - z1) < 0.05) { return; }
      var ni = getOrAddNode(x1, y1, z1);
      var nj = getOrAddNode(x2, y2, z2);
      if (ni === nj) { return; }
      var key = ni < nj ? (ni + "-" + nj) : (nj + "-" + ni);
      if (seen[key]) { return; }
      seen[key] = true;
      members.push({ id: members.length + 1, i: ni, j: nj, layer: g.layer });
    });

    return {
      nodes: nodes,
      members: members,
      stats: { rawSegments: segs.length, nodeCount: nodes.length, memberCount: members.length, scaleUsed: unitScale }
    };
  }

  function downloadTextFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime || "application/dxf;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 200);
  }

  global.FrameDXF = {
    exportRebarPlanDXF: exportRebarPlanDXF,
    exportSceneDXF: exportSceneDXF,
    exportAllFloorsDXF: exportAllFloorsDXF,
    parseDXF: parseDXF,
    downloadTextFile: downloadTextFile
  };
})(typeof window !== "undefined" ? window : global);
