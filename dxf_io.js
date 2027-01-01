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

  function _fx(v, d) {
    var n = Number(v);
    return isFinite(n) ? n.toFixed(d == null ? 1 : d) : "0";
  }

  function _secDimDxf(sec, defB, defH) {
    var s = sec || {};
    var t = s.type || "rect";
    if (t === "pipe") { return "D" + Math.round((s.d || 0.219) * 1000) + "x" + Math.round((s.t || 0.008) * 1000); }
    if (t === "box") { return "BOX" + Math.round((s.h || defH || 0.4) * 1000) + "x" + Math.round((s.b || defB || 0.4) * 1000) + "x" + Math.round((s.tw || s.t || 0.01) * 1000); }
    if (t === "I") { return "H" + Math.round((s.h || defH || 0.4) * 1000) + "x" + Math.round((s.b || defB || 0.2) * 1000); }
    if (t === "circle") { return "D" + Math.round((s.d || defB || 0.4) * 1000); }
    return Math.round((s.b || defB || 0.25) * 1000) + "x" + Math.round((s.h || defH || 0.5) * 1000);
  }

  function _normalizeDxfKinds(kinds) {
    var def = ["section", "load", "rebar", "real", "crack_only", "defl"];
    if (!Array.isArray(kinds) || !kinds.length) { return def; }
    var out = [];
    kinds.forEach(function (k) {
      var nk = (k === "crack") ? "crack_only" : String(k || "");
      if (def.indexOf(nk) >= 0 && out.indexOf(nk) < 0) { out.push(nk); }
    });
    return out.length ? out : def;
  }

  var DXF_KIND_TITLES = {
    section: "截面尺寸图",
    load: "荷载平面图",
    rebar: "配筋简图",
    real: "实配钢筋图",
    uc: "柱墙轴压比简图",
    crack_only: "裂缝宽度图",
    crack: "裂缝宽度图",
    defl: "挠度验算图",
    info: "应力比简图"
  };

  function appendSceneEntitiesToDXF(out, scene, opts, ox, oy) {
    opts = opts || {};
    var scale = 1000; // m -> mm
    var TEXT_H = Number(opts.textHeight || 300);
    var layers = opts.layers || { grid: false, beams: true, columns: true, walls: true, joints: true, slabs: false };
    // 默认一律不显示轴线，仅 opts.showAxes === true 时绘制
    var showGrid = opts.showAxes === true;
    var slabOnly = !!layers.slabs && !layers.beams && !layers.columns && !layers.walls;
    var showBeams = !slabOnly && layers.beams !== false;
    var showCols = !slabOnly && layers.columns !== false;
    var showWalls = !slabOnly && layers.walls !== false;
    var showJoints = !slabOnly && layers.joints !== false;
    var showSlabs = !!layers.slabs;
    var mode = opts.mode || "rebar";
    var isCleanKind = (mode === "section" || mode === "load" || mode === "crack_only" || mode === "crack" || mode === "defl");

    var bnd = opts.bounds || (scene && scene.bounds) || { minX: 0, maxX: 12, minY: 0, maxY: 12 };
    // 严格 1:1 真实模型坐标（m -> mm），所有楼层共享同一坐标系原点，确保上下楼层空间位置精确对齐
    function sx(x) { return ox + Number(x || 0) * scale; }
    function sy(y) { return oy + Number(y || 0) * scale; }

    var bx0 = ox + Number(bnd.minX || 0) * scale;
    var by0 = oy + Number(bnd.minY || 0) * scale;
    var widthMm = Math.max(4000, (Number(bnd.maxX || 12) - Number(bnd.minX || 0)) * scale);
    var heightMm = Math.max(4000, (Number(bnd.maxY || 12) - Number(bnd.minY || 0)) * scale);
    var frameW = Math.max(widthMm, Number(opts.frameContentW || 0));
    var frameH = Math.max(heightMm, Number(opts.frameContentH || 0));
    var padX = Number(opts.framePadX != null ? opts.framePadX : 2400);
    var padBot = Number(opts.framePadBot != null ? opts.framePadBot : 2000);
    var padTop = Number(opts.framePadTop != null ? opts.framePadTop : 3000);

    // 楼层+种类标题与适度矩形图框（按全楼共享包围盒对齐）
    var storyTxt = (scene && (scene.storyName || scene.title)) || "楼层";
    var kindTitle = DXF_KIND_TITLES[mode] || "配筋简图";
    var titleTxt = storyTxt + " · " + kindTitle + (slabOnly ? " [板]" : "");
    addText(out, "FRAME", bx0 - padX + 600, by0 + frameH + padTop - 1100, titleTxt, 500, 0, 7);
    if (opts.drawFrame !== false) {
      addPolyline(out, "FRAME", [
        [bx0 - padX, by0 - padBot],
        [bx0 + frameW + padX, by0 - padBot],
        [bx0 + frameW + padX, by0 + frameH + padTop],
        [bx0 - padX, by0 + frameH + padTop]
      ], true, 8);
    }

    // 0. 轴网线（默认关闭）
    if (showGrid && scene && Array.isArray(scene.gridLines)) {
      scene.gridLines.forEach(function (g) {
        if (!g) { return; }
        addLine(out, "AXIS", sx(g.x1), sy(g.y1), sx(g.x2), sy(g.y2), 8);
        if (g.label) {
          addText(out, "AXIS", sx(g.x1) - 200, sy(g.y1) - 200, String(g.label), TEXT_H, 0, 8);
        }
      });
    }

    // 1. 楼板（截面模式标注板厚；荷载模式标注板荷载 D/L；板模式或开启板图层时标注配筋）
    if (scene && Array.isArray(scene.slabs) && (showSlabs || mode === "section" || mode === "load")) {
      scene.slabs.forEach(function (sl) {
        if (!sl || !sl.pts || sl.pts.length < 3) { return; }
        var failS = (mode !== "section" && mode !== "load") && sl.ok === false;
        var lyS = failS ? "OVER_FAIL" : "SLAB";
        var colS = failS ? 1 : 9;
        var poly = sl.pts.map(function (p) { return [sx(p.x), sy(p.y)]; });
        addPolyline(out, lyS, poly, true, colS);
        var cx = sx(sl.cx), cy = sy(sl.cy);
        var hMm = Math.round((sl.t || 0.12) * 1000);
        if (mode === "load") {
          if (sl.isOpening) {
            addText(out, "LOAD", cx - 300, cy - TEXT_H * 0.5, "板洞", TEXT_H, 0, 8);
          } else {
            var sld = sl.loads || {};
            var qDs = Math.abs(Number(sld.D) || 0), qLs = Math.abs(Number(sld.L) || 0);
            var dPre = scene.autoSlabSelfWeight ? "附D=" : "D=";
            addText(out, "LOAD", cx - 750, cy + TEXT_H * 0.2, dPre + _fx(qDs, 1) + " L=" + _fx(qLs, 1), TEXT_H, 0, 4);
            addText(out, "LOAD", cx - 450, cy - TEXT_H * 1.15, "h=" + hMm, TEXT_H, 0, 8);
          }
        } else if (mode === "section") {
          addText(out, "REBAR_TEXT", cx - 450, cy - TEXT_H * 0.5, "h=" + hMm, TEXT_H, 0, 7);
        } else if (showSlabs && mode !== "crack_only" && mode !== "crack" && mode !== "defl") {
          var txtS = "h=" + hMm;
          if (sl.pi) {
            var px = (mode === "real") ? (sl.pi.specBotXText || sl.pi.specXText || "") : _fx(sl.pi.asBotXcm2m != null ? sl.pi.asBotXcm2m : sl.pi.asXcm2m, 1);
            var py = (mode === "real") ? (sl.pi.specBotYText || sl.pi.specYText || "") : _fx(sl.pi.asBotYcm2m != null ? sl.pi.asBotYcm2m : sl.pi.asYcm2m, 1);
            if (px || py) { txtS = (px || "-") + "/" + (py || "-") + " h=" + hMm; }
          }
          addText(out, failS ? "OVER_FAIL" : "REBAR_TEXT", cx - 600, cy - TEXT_H * 0.5, txtS, TEXT_H, 0, failS ? 1 : 2);
        }
      });
    }

    // 2. 剪力墙
    if ((showWalls || slabOnly) && scene && Array.isArray(scene.walls)) {
      scene.walls.forEach(function (w) {
        if (!w) { return; }
        var failW = !slabOnly && !isCleanKind && w.ok === false;
        var lyW = failW ? "OVER_FAIL" : "WALL";
        var colW = (slabOnly || mode === "crack_only" || mode === "crack" || mode === "defl") ? 8 : (failW ? 1 : 6);
        var x1 = sx(w.x1), y1 = sy(w.y1), x2 = sx(w.x2), y2 = sy(w.y2);
        var dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
        var halfT = Math.max(80, (w.t || 0.25) * scale * 0.5);
        var nx = -dy / L * halfT, ny = dx / L * halfT;
        addPolyline(out, lyW, [
          [x1 + nx, y1 + ny], [x2 + nx, y2 + ny],
          [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]
        ], true, colW);
        if (showWalls && mode !== "load" && mode !== "crack_only" && mode !== "crack" && mode !== "defl") {
          var angW = Math.atan2(dy, dx) * 180 / Math.PI;
          if (angW > 120) { angW -= 180; }
          else if (angW <= -60) { angW += 180; }
          var radW = angW * Math.PI / 180;
          var wnx = -Math.sin(radW), wny = Math.cos(radW);
          var wTxt = "", wTxtBot = "";
          if (mode === "section") {
            wTxt = "t=" + Math.round((w.t || 0.25) * 1000);
          } else if (mode === "uc" && w.pi) {
            wTxt = "Uc=" + _fx(w.pi.muN, 2) + " (t=" + Math.round((w.t || 0.25) * 1000) + ")";
          } else if (mode === "real" && w.pi) {
            wTxt = "H " + (w.pi.horizText || "-");
            wTxtBot = "V " + (w.pi.vertText || "-");
          } else if (w.pi) {
            wTxt = (w.pi.compositeCode ? ("[" + w.pi.compositeCode + "] ") : "") + (w.pi.yjkLine1 || ("Q " + _fx(w.pi.rhoShPct, 2) + "%"));
            wTxtBot = w.pi.yjkLine2 || ("V " + _fx(w.pi.rhoSvPct, 2) + "%");
          }
          if (wTxt) {
            addText(out, failW ? "OVER_FAIL" : "REBAR_TEXT", (x1 + x2) * 0.5 + wnx * (halfT + 140), (y1 + y2) * 0.5 + wny * (halfT + 140), wTxt, TEXT_H, angW, failW ? 1 : (mode === "section" ? 7 : 2));
          }
          if (wTxtBot) {
            addText(out, failW ? "OVER_FAIL" : "REBAR_TEXT", (x1 + x2) * 0.5 - wnx * (halfT + TEXT_H + 140), (y1 + y2) * 0.5 - wny * (halfT + TEXT_H + 140), wTxtBot, TEXT_H * 0.9, angW, failW ? 1 : 3);
          }
        }
      });
    }

    // 2B. 剪力墙边缘构件阴影区与编号引出（YBZ/GBZ/DZ）
    if (showWalls && layers.edges !== false && scene && Array.isArray(scene.edgeMembers) && mode !== "load" && mode !== "crack_only" && mode !== "crack" && mode !== "defl") {
      scene.edgeMembers.forEach(function (em) {
        if (!em || !Array.isArray(em.polyWorld) || em.polyWorld.length < 3) { return; }
        var polyE = em.polyWorld.map(function (p) { return [sx(p.x), sy(p.y)]; });
        addPolyline(out, "WALL_EDGE", polyE, true, em.isYbz ? 30 : 4);
        var eLbl = (mode === "real")
          ? (em.code + " " + (em.barSpec || "") + "/" + (em.hoopSpec || ""))
          : (mode === "uc" ? "" : (em.code + " As=" + _fx(em.asProvCm2, 1)));
        if (eLbl) {
          addText(out, "WALL_EDGE", sx(em.x) + 180, sy(em.y) + 180, eLbl, TEXT_H * 0.85, 0, em.isYbz ? 30 : 4);
        }
      });
    }

    // 3. 梁与连梁（PKPM 习惯：各图种仅标注本图种信息，支持 X/Y 单向或双向过滤）
    var beamDirDxf = String(opts.beamDir || (opts.layers && opts.layers.beamDir) || "both").toLowerCase();
    if (beamDirDxf !== "x" && beamDirDxf !== "y") { beamDirDxf = "both"; }
    function beamMatchesDirDxf(x1, y1, x2, y2) {
      if (beamDirDxf === "both") { return true; }
      var isX = Math.abs(x2 - x1) >= Math.abs(y2 - y1) - 1e-6;
      return beamDirDxf === "x" ? isX : !isX;
    }
    if ((showBeams || slabOnly) && scene && Array.isArray(scene.beams)) {
      scene.beams.forEach(function (b) {
        if (!b) { return; }
        var dirOkD = beamMatchesDirDxf(b.x1, b.y1, b.x2, b.y2);
        if (mode === "uc") {
          var ux1 = sx(b.x1), uy1 = sy(b.y1), ux2 = sx(b.x2), uy2 = sy(b.y2);
          addLine(out, "BEAM", ux1, uy1, ux2, uy2, 8);
          return;
        }
        var failB = false;
        if (!slabOnly && dirOkD) {
          if (mode === "crack_only" || mode === "crack") {
            failB = !!(b.pi && b.pi.crackAllow > 0 && b.pi.crack > b.pi.crackAllow + 1e-6);
          } else if (mode === "defl") {
            failB = !!(b.pi && b.pi.deflAllow > 0 && b.pi.defl > b.pi.deflAllow + 1e-6);
          } else if (mode !== "section") {
            failB = b.ok === false;
          }
        }
        var lyB = failB ? "OVER_FAIL" : "BEAM";
        var colB = (slabOnly || !dirOkD) ? 8 : (failB ? 1 : 3);
        var p1 = [sx(b.x1), sy(b.y1)], p2 = [sx(b.x2), sy(b.y2)];
        addLine(out, lyB, p1[0], p1[1], p2[0], p2[1], colB);
        if (!showBeams || !dirOkD) { return; }

        var mx = (p1[0] + p2[0]) * 0.5, my = (p1[1] + p2[1]) * 0.5;
        var rawAng = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180 / Math.PI;
        var ang = rawAng, flipped = false;
        if (ang > 120) { ang -= 180; flipped = true; }
        else if (ang <= -60) { ang += 180; flipped = true; }
        var rad = ang * Math.PI / 180;
        var ux = Math.cos(rad), uy = Math.sin(rad);
        var nx = -Math.sin(rad), ny = Math.cos(rad);
        var pi = b.pi || (b.r && b.r.planInfo) || null;
        var r = b.r || null;

        function putBeamTxt(text, distN, color) {
          if (!text) { return; }
          var halfEst = Math.min(2400, String(text).length * TEXT_H * 0.30);
          var tx = mx - ux * halfEst + nx * distN;
          var ty = my - uy * halfEst + ny * distN;
          addText(out, failB ? "OVER_FAIL" : "REBAR_TEXT", tx, ty, text, TEXT_H, ang, failB ? 1 : color);
        }

        var offTop = 160;
        var offBot1 = -(TEXT_H + 160);
        var offBot2 = -(2 * TEXT_H + 280);

        if (mode === "load") {
          var dl = b.directLoad || {}, xl = b.xferLoad || null;
          var dP = [], xP = [];
          if (Math.abs(Number(dl.qD) || 0) > 1e-4) { dP.push("恒" + _fx(Math.abs(Number(dl.qD) || 0), 1)); }
          if (Math.abs(Number(dl.qL) || 0) > 1e-4) { dP.push("活" + _fx(Math.abs(Number(dl.qL) || 0), 1)); }
          if (xl) {
            if (Math.abs(Number(xl.peakD) || 0) > 1e-4) { xP.push("导恒" + _fx(Math.abs(Number(xl.peakD) || 0), 1)); }
            if (Math.abs(Number(xl.peakL) || 0) > 1e-4) { xP.push("导活" + _fx(Math.abs(Number(xl.peakL) || 0), 1)); }
          }
          if (dP.length) {
            var txtDL = dP.join(" ");
            var halfDL = Math.min(2400, txtDL.length * TEXT_H * 0.30);
            addText(out, "LOAD", mx - ux * halfDL + nx * offTop, my - uy * halfDL + ny * offTop, txtDL, TEXT_H, ang, 2);
          }
          if (xP.length) {
            var txtXL = xP.join(" ");
            var halfXL = Math.min(2400, txtXL.length * TEXT_H * 0.30);
            addText(out, "LOAD", mx - ux * halfXL + nx * offBot1, my - uy * halfXL + ny * offBot1, txtXL, TEXT_H, ang, 4);
          }
        } else if (mode === "section") {
          putBeamTxt(_secDimDxf(b.sec, 0.25, 0.5), offTop, 7);
        } else if (mode === "crack_only" || mode === "crack") {
          if (pi && pi.kind !== "steel" && isFinite(pi.crack)) {
            putBeamTxt("w=" + _fx(pi.crack, 2) + "/" + _fx(pi.crackAllow, 2), offTop, 2);
          }
        } else if (mode === "defl") {
          if (pi && pi.kind !== "steel" && isFinite(pi.defl)) {
            putBeamTxt("f=" + _fx(pi.defl, 1) + "/" + _fx(pi.deflAllow, 1), offTop, 2);
          }
        } else if (mode === "real") {
          if (r && r.type === "steel") {
            var _etaS = (pi && pi.stabLabel) || ("eta=" + _fx(r.ratio || 0, 2));
            putBeamTxt(_etaS, offTop, 2);
          } else if (!(global.FrameRebarPlan && typeof global.FrameRebarPlan.groupContinuousBeams === "function") && pi) {
            var tb = pi.topBars3 || [];
            var bb = pi.botBars3 || [];
            var topStr = tb.length === 3
              ? ((flipped ? tb[2] : tb[0]) + "/" + tb[1] + "/" + (flipped ? tb[0] : tb[2]))
              : ((r && r.asRealTop && r.asRealTop.text) || pi.realTop || "");
            var botStr = bb.length === 3
              ? ((flipped ? bb[2] : bb[0]) + "/" + bb[1] + "/" + (flipped ? bb[0] : bb[2]))
              : ((r && r.asRealBot && (r.asRealBot.shortText || r.asRealBot.text)) || pi.realBot || "");
            var outR = [];
            if (pi.isCoupling) { outR.push("LL"); }
            if (pi.stirrupText) { outR.push(pi.stirrupText); }
            if (pi.waistText) { outR.push(pi.waistText); }
            putBeamTxt(topStr, offTop, 4);
            putBeamTxt(botStr, offBot1, 2);
            if (outR.length) { putBeamTxt(outR.join(" "), offBot2, 5); }
          }
        } else {
          // 默认 rebar：PKPM 梁计算配筋简图（上铁三段 / 下铁三段 / 箍筋G+扭纵筋N）
          if (r && r.type === "steel") {
            var _etaSR = (pi && pi.stabLabel) || ("eta=" + _fx(r.ratio || 0, 2));
            putBeamTxt(_etaSR, offTop, 2);
          } else if (pi && Array.isArray(pi.asTop3Cm2) && pi.asTop3Cm2.length === 3) {
            var t3 = pi.asTop3Cm2, b3 = pi.asBot3Cm2 || [0, 0, 0];
            var tStr = _fx(flipped ? t3[2] : t3[0], 1) + "-" + _fx(t3[1], 1) + "-" + _fx(flipped ? t3[0] : t3[2], 1);
            var bStr = _fx(flipped ? b3[2] : b3[0], 1) + "-" + _fx(b3[1], 1) + "-" + _fx(flipped ? b3[0] : b3[2], 1);
            var gParts = [];
            if (pi.isCoupling) { gParts.push("LL"); }
            if (pi.gText) { gParts.push(pi.gText); }
            if (pi.torsionCm2 > 0) { gParts.push("N" + _fx(pi.torsionCm2, 1)); }
            putBeamTxt(tStr, offTop, 2);
            putBeamTxt(bStr, offBot1, 2);
            if (gParts.length) { putBeamTxt(gParts.join(" "), offBot2, 4); }
          } else if (r && (r.yjkTop || (pi && pi.yjkTop))) {
            putBeamTxt(r.yjkTop || (pi && pi.yjkTop), offTop, 2);
            if (r.yjkBot || (pi && pi.yjkBot)) { putBeamTxt(r.yjkBot || (pi && pi.yjkBot), offBot1, 2); }
            if (r.yjkG || (pi && pi.yjkG)) { putBeamTxt(r.yjkG || (pi && pi.yjkG), offBot2, 4); }
          }
        }
      });

      // 3b. 实配钢筋模式：导出标准 22G101-1 连续梁平法集中标注（方向过滤 + 同号简标 + 引出线与原位标注）
      if (mode === "real" && !slabOnly && global.FrameRebarPlan && typeof global.FrameRebarPlan.groupContinuousBeams === "function") {
        var pfChainsDxf = global.FrameRebarPlan.groupContinuousBeams(scene);
        var renderedFullCodeDxf = {};
        pfChainsDxf.forEach(function (ch) {
          if (!beamMatchesDirDxf(ch.x1, ch.y1, ch.x2, ch.y2)) { return; }
          var compactFlagD = (opts.compactMergedDup !== undefined) ? !!opts.compactMergedDup : (ch.compactDup !== false);
          var isCompactDupD = compactFlagD && (ch.mergeCount > 1) && !!renderedFullCodeDxf[ch.code] && ch.allOk;
          if (!isCompactDupD) { renderedFullCodeDxf[ch.code] = true; }

          var cx1 = sx(ch.x1), cy1 = sy(ch.y1), cx2 = sx(ch.x2), cy2 = sy(ch.y2);
          var dxC = cx2 - cx1, dyC = cy2 - cy1;
          var angRad = Math.atan2(dyC, dxC);
          var angDeg = angRad * 180 / Math.PI;
          var flipD = false;
          if (angDeg > 90.001 || angDeg <= -89.999) {
            angDeg += (angDeg > 0 ? -180 : 180);
            angRad = angDeg * Math.PI / 180;
            flipD = true;
          }
          var uxC = Math.cos(angRad), uyC = Math.sin(angRad);
          var nxC = -uyC, nyC = uxC; // CAD Y 朝上，(+nx,+ny) 为梁上方/左侧
          var lyPf = ch.allOk ? "REBAR_TEXT" : "OVER_FAIL";
          var colTopD = ch.allOk ? 4 : 1;
          var colBotD = ch.allOk ? 3 : 1;
          var colCenD = ch.allOk ? 7 : 1;
          var offTopD = 180;
          var offBotD = -(TEXT_H + 180);
          var lineStepD = TEXT_H * 1.45;

          if (!isCompactDupD) {
            // 原位标注：支座上部负筋
            (ch.verts || []).forEach(function (v, vi) {
              var det = (ch.supportDetails && ch.supportDetails[vi]) || null;
              var txt = ch.supportTops[vi];
              if (!txt && !(det && (det.left || det.right))) { return; }
              var vx = sx(v.x), vy = sy(v.y);
              if (vi === 0) {
                var sOff0 = flipD ? -(txt.length * TEXT_H * 0.65 + 260) : 260;
                addText(out, lyPf, vx + uxC * sOff0 + nxC * offTopD, vy + uyC * sOff0 + nyC * offTopD, txt, TEXT_H, angDeg, colTopD);
              } else if (vi === ch.verts.length - 1) {
                var sOffE = flipD ? 260 : -(txt.length * TEXT_H * 0.65 + 260);
                addText(out, lyPf, vx + uxC * sOffE + nxC * offTopD, vy + uyC * sOffE + nyC * offTopD, txt, TEXT_H, angDeg, colTopD);
              } else if (det && det.merged === false) {
                var lTxtD = flipD ? det.right : det.left;
                var rTxtD = flipD ? det.left : det.right;
                if (lTxtD) {
                  var oL = -(lTxtD.length * TEXT_H * 0.65 + 220);
                  addText(out, lyPf, vx + uxC * oL + nxC * offTopD, vy + uyC * oL + nyC * offTopD, lTxtD, TEXT_H, angDeg, colTopD);
                }
                if (rTxtD) {
                  addText(out, lyPf, vx + uxC * 220 + nxC * offTopD, vy + uyC * 220 + nyC * offTopD, rTxtD, TEXT_H, angDeg, colTopD);
                }
              } else {
                var halfT = txt.length * TEXT_H * 0.30;
                addText(out, lyPf, vx - uxC * halfT + nxC * offTopD, vy - uyC * halfT + nyC * offTopD, txt, TEXT_H, angDeg, colTopD);
              }
            });

            // 原位标注：各跨跨中上/下部与差异箍筋腰筋
            (ch.spans || []).forEach(function (sp, si) {
              var info = ch.spanInSitu[si] || {};
              var mxS = 0.5 * (sx(sp.x1) + sx(sp.x2)), myS = 0.5 * (sy(sp.y1) + sy(sp.y2));
              if (info.midTop) {
                var hmT = info.midTop.length * TEXT_H * 0.30;
                addText(out, lyPf, mxS - uxC * hmT + nxC * offTopD, myS - uyC * hmT + nyC * offTopD, info.midTop, TEXT_H, angDeg, colTopD);
              }
              if (info.midBot) {
                var hmB = info.midBot.length * TEXT_H * 0.30;
                addText(out, lyPf, mxS - uxC * hmB + nxC * offBotD, myS - uyC * hmB + nyC * offBotD, info.midBot, TEXT_H, angDeg, colBotD);
              }
              if (info.extra) {
                var hmE = info.extra.length * TEXT_H * 0.28;
                var eyD = info.midBot ? (offBotD - lineStepD) : offBotD;
                addText(out, lyPf, mxS - uxC * hmE + nxC * eyD, myS - uyC * hmE + nyC * eyD, info.extra, TEXT_H * 0.9, angDeg, ch.allOk ? 5 : 1);
              }
            });
          }

          // 主次梁相交处附加箍筋（3+3 短横线）与吊筋标注（物理交点始终导出）
          (ch.intersections || []).forEach(function (ix) {
            var ixX = sx(ix.x), ixY = sy(ix.y);
            for (var tkD = 1; tkD <= 3; tkD++) {
              var dOff = 150 + tkD * 60;
              addLine(out, lyPf, ixX - uxC * dOff - nxC * 120, ixY - uyC * dOff - nyC * 120, ixX - uxC * dOff + nxC * 120, ixY - uyC * dOff + nyC * 120, 6);
              addLine(out, lyPf, ixX + uxC * dOff - nxC * 120, ixY + uyC * dOff - nyC * 120, ixX + uxC * dOff + nxC * 120, ixY + uyC * dOff + nyC * 120, 6);
            }
            var hmIx = ix.label.length * TEXT_H * 0.28;
            addText(out, lyPf, ixX - uxC * hmIx + nxC * (offTopD + 80), ixY - uyC * hmIx + nyC * (offTopD + 80), ix.label, TEXT_H * 0.85, angDeg, 6);
          });

          // 集中标注（同号其余归并梁按 22G101-1 §4.2.1 仅标梁号）
          var maxSpLD = 0, ancIdx = 0;
          (ch.spans || []).forEach(function (sp, si) { if (sp.lenM > maxSpLD) { maxSpLD = sp.lenM; ancIdx = si; } });
          var midIdxD = Math.floor(ch.spans.length * 0.5);
          if (ch.spans[midIdxD] && ch.spans[midIdxD].lenM >= maxSpLD * 0.75) { ancIdx = midIdxD; }
          var aSpD = ch.spans[ancIdx];
          if (aSpD && isCompactDupD) {
            var mxDupD = 0.5 * (sx(aSpD.x1) + sx(aSpD.x2)), myDupD = 0.5 * (sy(aSpD.y1) + sy(aSpD.y2));
            var hmDup = ch.code.length * TEXT_H * 0.30;
            addText(out, lyPf, mxDupD - uxC * hmDup + nxC * offTopD, myDupD - uyC * hmDup + nyC * offTopD, ch.code, TEXT_H, angDeg, colCenD);
          } else if (aSpD && ch.centralLines && ch.centralLines.length) {
            var axD = sx(aSpD.x1 + (aSpD.x2 - aSpD.x1) * 0.42);
            var ayD = sy(aSpD.y1 + (aSpD.y2 - aSpD.y1) * 0.42);
            var nLD = ch.centralLines.length;
            var gapD = 420;
            var topDistD = gapD + nLD * lineStepD;
            addLine(out, lyPf, axD, ayD, axD + nxC * topDistD, ayD + nyC * topDistD, ch.allOk ? 8 : 1);
            ch.centralLines.forEach(function (ln, li) {
              var dLine = topDistD - (li + 0.85) * lineStepD;
              var colL = !ch.allOk ? 1 : (ln.role === "head" ? colCenD : (ln.role === "stir" ? 5 : (ln.role === "extra" ? 6 : 4)));
              addText(out, lyPf, axD + uxC * 90 + nxC * dLine, ayD + uyC * 90 + nyC * dLine, ln.text, TEXT_H * 0.92, angDeg, colL);
            });
          }
        });
      }
    }

    // 4. 柱
    if ((showCols || slabOnly) && scene && Array.isArray(scene.columns)) {
      scene.columns.forEach(function (c) {
        if (!c) { return; }
        var failC = !slabOnly && !isCleanKind && c.ok === false;
        var lyC = failC ? "OVER_FAIL" : "COL";
        var colColor = (slabOnly || mode === "crack_only" || mode === "crack" || mode === "defl") ? 8 : (failC ? 1 : 5);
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
        if (!showCols || mode === "load" || mode === "crack_only" || mode === "crack" || mode === "defl") { return; }

        var r = c.r || null;
        var pi = c.pi || (r && r.planInfo) || null;
        var txC = cx + bw * 0.55 + 120, tyC = cy + bh * 0.55 + 120;
        if (mode === "section") {
          addText(out, "REBAR_TEXT", txC, tyC, _secDimDxf(sec, 0.4, 0.4), TEXT_H, 0, 7);
        } else if (r && r.type === "steel") {
          var _esC = (pi && isFinite(pi.etaStab)) ? pi.etaStab : Number(r.etaStab || r.ratio || 0);
          addText(out, failC ? "OVER_FAIL" : "REBAR_TEXT", txC, tyC, "eta_s=" + _fx(_esC, 2), TEXT_H, 0, failC ? 1 : 2);
        } else if (mode === "uc" && pi) {
          addText(out, failC ? "OVER_FAIL" : "REBAR_TEXT", txC, tyC, "Uc=" + _fx(pi.muN, 2), TEXT_H, 0, failC ? 1 : 2);
        } else if (mode === "real" && pi) {
          var rl1 = "角" + (pi.cornerText || "-") + " 边" + (pi.sideText || "-");
          var rl2 = (pi.stirrupText || "") + " Uc=" + _fx(pi.muN, 2);
          addText(out, failC ? "OVER_FAIL" : "REBAR_TEXT", txC, tyC + TEXT_H * 1.25, rl1, TEXT_H, 0, failC ? 1 : 2);
          addText(out, failC ? "OVER_FAIL" : "REBAR_TEXT", txC, tyC, rl2, TEXT_H, 0, failC ? 1 : 2);
        } else if (pi) {
          var hasBH = (pi.asSideXCm2 > 0 || pi.asSideCm2 > 0);
          var bxC = pi.asSideXCm2 != null ? pi.asSideXCm2 : pi.asSideCm2;
          var hyC = pi.asSideYCm2 != null ? pi.asSideYCm2 : bxC;
          var l1 = "Uc=" + _fx(pi.muN, 2) + " " + (hasBH ? ("B" + _fx(bxC, 1) + "/H" + _fx(hyC, 1)) : ("As=" + _fx(pi.asTotCm2, 1)));
          var cor1 = pi.asCorner1Cm2 != null ? pi.asCorner1Cm2 : ((pi.asCornerCm2 || 0) / 4);
          var l2Parts = [];
          if (cor1 > 0) { l2Parts.push("角" + _fx(cor1, 1)); }
          if (pi.gText) { l2Parts.push(pi.gText); }
          addText(out, failC ? "OVER_FAIL" : "REBAR_TEXT", txC, tyC + TEXT_H * 1.25, l1, TEXT_H, 0, failC ? 1 : 2);
          if (l2Parts.length) {
            addText(out, failC ? "OVER_FAIL" : "REBAR_TEXT", txC, tyC, l2Parts.join(" "), TEXT_H, 0, failC ? 1 : 2);
          }
        }
      });
    }

    // 4B. 上层梁上柱 / 转换柱投影轮廓
    if (showCols && scene && Array.isArray(scene.upperColumns) && mode !== "load" && mode !== "crack_only" && mode !== "crack" && mode !== "defl") {
      scene.upperColumns.forEach(function (uc) {
        if (!uc) { return; }
        var uxC = sx(uc.x), uyC = sy(uc.y);
        var secU = uc.sec || { b: 0.4, h: 0.4 };
        var bwU = (secU.b || secU.d || 0.4) * scale;
        var bhU = (secU.h || secU.d || 0.4) * scale;
        var lyU = (!isCleanKind && uc.ok === false) ? "OVER_FAIL" : "COL";
        var colU = (!isCleanKind && uc.ok === false) ? 1 : 4;
        addRect(out, lyU, uxC, uyC, bwU, bhU, colU);
        addLine(out, lyU, uxC - bwU / 2, uyC - bhU / 2, uxC + bwU / 2, uyC + bhU / 2, colU);
        addLine(out, lyU, uxC - bwU / 2, uyC + bhU / 2, uxC + bwU / 2, uyC - bhU / 2, colU);
        var uTxt = (mode === "section") ? ("上柱 " + _secDimDxf(secU, 0.4, 0.4)) : "上柱";
        addText(out, "REBAR_TEXT", uxC - bwU * 0.4, uyC + bhU * 0.55 + 100, uTxt, TEXT_H, 0, colU);
      });
    }

    // 5. 节点核心区超限标识（截面/裂缝/挠度图不显示）
    if (showJoints && !isCleanKind && scene && Array.isArray(scene.joints)) {
      scene.joints.forEach(function (j) {
        if (!j || (j.ok && (j.etaSec || 0) < 0.85)) { return; }
        var jx = sx(j.x), jy = sy(j.y);
        var jCol = !j.ok ? 1 : 2;
        addRect(out, !j.ok ? "OVER_FAIL" : "REBAR_TEXT", jx, jy, 600, 600, jCol);
        addText(out, !j.ok ? "OVER_FAIL" : "REBAR_TEXT", jx - 360, jy - 620, (!j.ok ? "核X" : "核") + _fx(j.etaSec, 2), TEXT_H, 0, jCol);
      });
    }

    return { widthMm: widthMm, heightMm: heightMm, frameW: frameW + 2 * padX, frameH: frameH + padBot + padTop };
  }

  function _dxfStandardLayers() {
    return [
      { name: "FRAME", color: 8 },
      { name: "AXIS", color: 8 },
      { name: "BEAM", color: 3 },
      { name: "COL", color: 5 },
      { name: "WALL", color: 6 },
      { name: "WALL_EDGE", color: 30 },
      { name: "SLAB", color: 9 },
      { name: "LOAD", color: 4 },
      { name: "REBAR_TEXT", color: 2 },
      { name: "OVER_FAIL", color: 1 }
    ];
  }

  /**
   * 从单个 FrameRebarPlan 场景导出标准 AutoCAD ASCII DXF（单位：mm）
   */
  function exportSceneDXF(scene, opts) {
    opts = opts || {};
    var out = dxfHeader(_dxfStandardLayers());
    if (scene) {
      appendSceneEntitiesToDXF(out, scene, Object.assign({ drawFrame: true, showAxes: false, textHeight: 300 }, opts), 0, 0);
    }
    return dxfFooter(out);
  }

  /**
   * 单文件矩阵 DXF 导出（符合 PKPM 习惯，单位：mm）：
   * - 一律不显示轴线，统一 300mm 字高
   * - 每张图由适度大小的矩形图框（FRAME 图层）包裹
   * - 从下到上 = 楼层数（1F 在最下，顶层在最上，Y 向上递增）
   * - 从左到右 = 图纸种类（截面 → 配筋简图 → 实配图 → 裂缝图 → 挠度图，X 向右递增）
   */
  function exportMatrixRebarDXF(scenes, opts) {
    opts = opts || {};
    var out = dxfHeader(_dxfStandardLayers());
    var list = Array.isArray(scenes) ? scenes.filter(Boolean) : [];
    if (!list.length) { return dxfFooter(out); }
    var kinds = _normalizeDxfKinds(opts.kinds);
    var scale = 1000;
    // 计算全楼共享包围盒：各楼层与各图种严格 1:1 比例且空间坐标完全对齐
    var sharedBounds = opts.bounds || null;
    if (!sharedBounds) {
      var gMinX = Infinity, gMaxX = -Infinity, gMinY = Infinity, gMaxY = -Infinity;
      list.forEach(function (sc) {
        var b = sc && sc.bounds;
        if (!b) { return; }
        if (isFinite(b.minX)) { gMinX = Math.min(gMinX, b.minX); }
        if (isFinite(b.maxX)) { gMaxX = Math.max(gMaxX, b.maxX); }
        if (isFinite(b.minY)) { gMinY = Math.min(gMinY, b.minY); }
        if (isFinite(b.maxY)) { gMaxY = Math.max(gMaxY, b.maxY); }
      });
      sharedBounds = (isFinite(gMinX) && isFinite(gMaxX) && isFinite(gMinY) && isFinite(gMaxY))
        ? { minX: gMinX, maxX: gMaxX, minY: gMinY, maxY: gMaxY }
        : { minX: 0, maxX: 12, minY: 0, maxY: 12 };
    }
    var maxW = Math.max(6000, (sharedBounds.maxX - sharedBounds.minX) * scale);
    var maxH = Math.max(6000, (sharedBounds.maxY - sharedBounds.minY) * scale);
    var padX = 2400, padBot = 2000, padTop = 3000;
    var gapX = 2600, gapY = 2600;
    // 步距取整至 1000mm（1m）整倍数，便于 CAD 中直接按整米复制叠加或建模
    var stepX = Math.ceil((maxW + 2 * padX + gapX) / 1000) * 1000;
    var stepY = Math.ceil((maxH + padBot + padTop + gapY) / 1000) * 1000;

    list.forEach(function (sc, rIdx) {
      var oy = rIdx * stepY; // 从下到上：1F(rIdx=0) 在最下，顶层在最上
      kinds.forEach(function (kd, cIdx) {
        var ox = cIdx * stepX; // 从左到右：截面 → 配筋简图 → 实配图 → 裂缝图 → 挠度图
        appendSceneEntitiesToDXF(out, sc, Object.assign({}, opts, {
          mode: kd,
          bounds: sharedBounds,
          showAxes: false,
          drawFrame: true,
          textHeight: Number(opts.textHeight || 300),
          frameContentW: maxW,
          frameContentH: maxH,
          framePadX: padX,
          framePadBot: padBot,
          framePadTop: padTop
        }), ox, oy);
      });
    });
    return dxfFooter(out);
  }

  /**
   * 将全楼多个 FrameRebarPlan 场景平铺排布到同一张 AutoCAD ASCII DXF（单位：mm）
   */
  function exportAllFloorsDXF(scenes, opts) {
    opts = opts || {};
    if (Array.isArray(opts.kinds) && opts.kinds.length) {
      return exportMatrixRebarDXF(scenes, opts);
    }
    return exportMatrixRebarDXF(scenes, Object.assign({}, opts, { kinds: [opts.mode || "rebar"] }));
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
      { name: "WALL_EDGE", color: 30 },
      { name: "SLAB", color: 9 },
      { name: "LOAD", color: 4 },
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
        if (ang > 120) { ang -= 180; }
        else if (ang <= -60) { ang += 180; }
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
   * 生成内置默认「二阶树形分叉钢结构」标准 3D ASCII DXF 文本（单位 mm，兼容 AutoCAD / 3D3S / FrameLab）
   * 拓扑结构（1 → nBranch1 → nBranch1×2 二阶空间分叉 + 屋面环梁与联系系杆）：
   *   - TRUNK:     主干柱 (0,0,0) → (0,0,h1)
   *   - BRANCH_1:  一级分叉主枝 (n1 根，默认 4 根) → 标高 h1+h2，半径 r1
   *   - BRANCH_2:  二级分叉次枝 (每根主枝再分 2 枝，共 2*n1 = 8 根) → 标高 h1+h2+h3，半径 r2
   *   - ROOF_RING: 屋面周边环梁（闭合多边形，形成空间刚性顶环）
   *   - ROOF_TIE:  屋面交叉联系杆/对角弦杆（连接外环并形成稳定空间屋盖格构）
   */
  function addLine3D(out, layer, x1, y1, z1, x2, y2, z2, color) {
    out.push(
      "0", "LINE",
      "8", layer,
      "10", Number(x1).toFixed(2),
      "20", Number(y1).toFixed(2),
      "30", Number(z1).toFixed(2),
      "11", Number(x2).toFixed(2),
      "21", Number(y2).toFixed(2),
      "31", Number(z2).toFixed(2)
    );
    if (color != null) { out.push("62", String(color)); }
  }

  function buildTreeBifurcationDXF(opts) {
    opts = opts || {};
    var h1 = Math.max(1.5, Number(opts.trunkH != null ? opts.trunkH : 4.2));
    var h2 = Math.max(1.0, Number(opts.branch1H != null ? opts.branch1H : 3.2));
    var h3 = Math.max(1.0, Number(opts.branch2H != null ? opts.branch2H : 2.6));
    var r1 = Math.max(0.8, Number(opts.branch1R != null ? opts.branch1R : 2.8));
    var r2 = Math.max(r1 + 0.6, Number(opts.branch2R != null ? opts.branch2R : 5.6));
    var n1 = Math.max(3, Math.min(6, Math.round(Number(opts.nBranch1 != null ? opts.nBranch1 : 4))));
    var includeCanopy = opts.includeCanopy !== false;
    var includeMidRing = !!opts.includeMidRing;
    var treeUnits = Math.max(1, Math.min(2, Math.round(Number(opts.treeUnits || 1))));
    var treeSpacing = Math.max(r2 * 2.0, Number(opts.treeSpacing || (r2 * 2.0)));
    var sc = 1000; // 输出标准 mm 单位 DXF

    var layers = [
      { name: "TRUNK", color: 5 },
      { name: "BRANCH_1", color: 4 },
      { name: "BRANCH_2", color: 3 },
      { name: "ROOF_RING", color: 2 },
      { name: "ROOF_TIE", color: 6 }
    ];
    var out = dxfHeader(layers);

    var z0 = 0;
    var z1 = h1;
    var z2 = h1 + h2;
    var z3 = h1 + h2 + h3;

    var allTopLoops = [];
    for (var ti = 0; ti < treeUnits; ti++) {
      var ox = (treeUnits === 2) ? ((ti === 0 ? -0.5 : 0.5) * treeSpacing) : 0;
      var oy = 0;

      // 1. 主干柱 TRUNK
      addLine3D(out, "TRUNK", ox * sc, oy * sc, z0 * sc, ox * sc, oy * sc, z1 * sc, 5);

      var b1Pts = [];
      var b2Pts = [];
      var baseAngle = Math.PI / n1; // 使 4 枝对称落在 ±45°/±135°
      var spreadHalf = Math.PI / (2 * n1); // 二级分叉扇角半角，均匀布满 2*n1 顶点

      for (var i = 0; i < n1; i++) {
        var ang1 = baseAngle + (2 * Math.PI * i) / n1;
        var p1x = ox + r1 * Math.cos(ang1);
        var p1y = oy + r1 * Math.sin(ang1);
        b1Pts.push([p1x, p1y, z2]);
        // 2. 一级分叉枝 BRANCH_1
        addLine3D(out, "BRANCH_1", ox * sc, oy * sc, z1 * sc, p1x * sc, p1y * sc, z2 * sc, 4);

        // 3. 二级分叉枝 BRANCH_2（每根主枝分叉为 2 根次枝）
        for (var s = -1; s <= 1; s += 2) {
          var ang2 = ang1 + s * spreadHalf;
          var p2x = ox + r2 * Math.cos(ang2);
          var p2y = oy + r2 * Math.sin(ang2);
          b2Pts.push([p2x, p2y, z3]);
          addLine3D(out, "BRANCH_2", p1x * sc, p1y * sc, z2 * sc, p2x * sc, p2y * sc, z3 * sc, 3);
        }
      }

      // 可选一级分叉腰环拉杆
      if (includeMidRing) {
        for (var m1 = 0; m1 < b1Pts.length; m1++) {
          var a1 = b1Pts[m1], a2 = b1Pts[(m1 + 1) % b1Pts.length];
          addLine3D(out, "ROOF_TIE", a1[0] * sc, a1[1] * sc, a1[2] * sc, a2[0] * sc, a2[1] * sc, a2[2] * sc, 6);
        }
      }

      // 4. 屋面顶环梁与空间联系系杆
      if (includeCanopy && b2Pts.length >= 4) {
        var nTop = b2Pts.length;
        for (var k = 0; k < nTop; k++) {
          var qA = b2Pts[k], qB = b2Pts[(k + 1) % nTop];
          addLine3D(out, "ROOF_RING", qA[0] * sc, qA[1] * sc, qA[2] * sc, qB[0] * sc, qB[1] * sc, qB[2] * sc, 2);
        }
        // 屋面中心顶点（与屋面环梁共面 Z=z3，避免产生 0.35m 极矮假楼层与极小风载警告）+ 径向联系系杆
        var zCrown = z3;
        for (var k2 = 0; k2 < nTop; k2++) {
          var qC = b2Pts[k2];
          addLine3D(out, "ROOF_TIE", qC[0] * sc, qC[1] * sc, qC[2] * sc, ox * sc, oy * sc, zCrown * sc, 6);
        }
      }
      allTopLoops.push(b2Pts);
    }

    // 双树连体时连接相邻树冠边缘节点
    if (treeUnits === 2 && includeCanopy && allTopLoops.length === 2) {
      var leftLoop = allTopLoops[0], rightLoop = allTopLoops[1];
      // 找到左树最右侧 2 点与右树最左侧 2 点相连
      var lSorted = leftLoop.slice().sort(function (a, b) { return b[0] - a[0]; }).slice(0, 2);
      var rSorted = rightLoop.slice().sort(function (a, b) { return a[0] - b[0]; }).slice(0, 2);
      lSorted.sort(function (a, b) { return a[1] - b[1]; });
      rSorted.sort(function (a, b) { return a[1] - b[1]; });
      for (var ci = 0; ci < Math.min(lSorted.length, rSorted.length); ci++) {
        var lp = lSorted[ci], rp = rSorted[ci];
        if (Math.hypot(lp[0] - rp[0], lp[1] - rp[1], lp[2] - rp[2]) > 0.1) {
          addLine3D(out, "ROOF_RING", lp[0] * sc, lp[1] * sc, lp[2] * sc, rp[0] * sc, rp[1] * sc, rp[2] * sc, 2);
        }
      }
    }

    return dxfFooter(out);
  }

  /**
   * 解析标准 ASCII DXF 文本（提取 LINE / LWPOLYLINE / 3D POLYLINE+VERTEX 为结构节点与杆件）
   * opts: {
   *   unitMode: "auto" | "mm" | "m", scale?: number,
   *   tol?: number (m), minLen?: number (m),
   *   elevZ?: number, normalizeBaseZ?: boolean, centerXY?: boolean,
   *   keepOrigin?: boolean
   * }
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
    var inPoly3D = false;
    var poly3DLayer = "0";
    var poly3DClosed = false;
    var poly3DPts = [];
    var curVert = null;

    function flushPoly3D() {
      if (poly3DPts.length >= 2) {
        for (var k = 0; k < poly3DPts.length - 1; k++) {
          segs.push({
            x1: poly3DPts[k][0], y1: poly3DPts[k][1], z1: poly3DPts[k][2],
            x2: poly3DPts[k + 1][0], y2: poly3DPts[k + 1][1], z2: poly3DPts[k + 1][2],
            layer: poly3DLayer || "0"
          });
        }
        if (poly3DClosed && poly3DPts.length >= 3) {
          segs.push({
            x1: poly3DPts[poly3DPts.length - 1][0], y1: poly3DPts[poly3DPts.length - 1][1], z1: poly3DPts[poly3DPts.length - 1][2],
            x2: poly3DPts[0][0], y2: poly3DPts[0][1], z2: poly3DPts[0][2],
            layer: poly3DLayer || "0"
          });
        }
      }
      inPoly3D = false;
      poly3DPts = [];
      curVert = null;
    }

    function flushEntity() {
      if (curVert && inPoly3D) {
        if (curVert.x != null && curVert.y != null) {
          poly3DPts.push([curVert.x, curVert.y, curVert.z || 0]);
        }
        curVert = null;
      }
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
      if (inEntities && code === "0" && val === "ENDSEC") { flushEntity(); if (inPoly3D) { flushPoly3D(); } break; }
      if (!inEntities) { continue; }

      if (code === "0") {
        flushEntity();
        if (val === "POLYLINE") {
          if (inPoly3D) { flushPoly3D(); }
          inPoly3D = true;
          poly3DLayer = "0";
          poly3DClosed = false;
          poly3DPts = [];
          curType = "POLYLINE";
          curObj = {};
          continue;
        }
        if (val === "VERTEX" && inPoly3D) {
          curType = "VERTEX";
          curVert = { x: null, y: null, z: 0 };
          curObj = null;
          continue;
        }
        if (val === "SEQEND" && inPoly3D) {
          flushPoly3D();
          curType = null;
          curObj = null;
          continue;
        }
        if (inPoly3D) { flushPoly3D(); }
        curType = val;
        curObj = { pts: [] };
        continue;
      }

      if (curType === "POLYLINE" && inPoly3D) {
        if (code === "8") { poly3DLayer = val; }
        else if (code === "70") { poly3DClosed = (parseInt(val, 10) & 1) === 1; }
        continue;
      }
      if (curType === "VERTEX" && curVert) {
        if (code === "10") { curVert.x = parseFloat(val); }
        else if (code === "20") { curVert.y = parseFloat(val); }
        else if (code === "30") { curVert.z = parseFloat(val); }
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
      return {
        nodes: [], members: [], layers: [], is3D: false,
        bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0, spanX: 0, spanY: 0, height: 0 },
        stats: { rawSegments: 0, nodeCount: 0, memberCount: 0, layerCount: 0, scaleUsed: 1 }
      };
    }

    // 自动判断单位：综合 X/Y/Z 三个方向的最大跨度，> 150 认为是 mm 按 0.001 转为 m
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    segs.forEach(function (g) {
      minX = Math.min(minX, g.x1, g.x2); maxX = Math.max(maxX, g.x1, g.x2);
      minY = Math.min(minY, g.y1, g.y2); maxY = Math.max(maxY, g.y1, g.y2);
      minZ = Math.min(minZ, g.z1, g.z2); maxZ = Math.max(maxZ, g.z1, g.z2);
    });
    var span = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
    var unitScale;
    if (opts.scale != null && isFinite(Number(opts.scale)) && Number(opts.scale) > 0) {
      unitScale = Number(opts.scale);
    } else if (opts.unitMode === "mm") {
      unitScale = 0.001;
    } else if (opts.unitMode === "m") {
      unitScale = 1.0;
    } else {
      unitScale = span > 150 ? 0.001 : 1.0;
    }
    var baseZ = Number(opts.elevZ != null ? opts.elevZ : 0);
    var tol = Math.max(1e-4, Number(opts.tol != null ? opts.tol : 0.02));
    var minLen = Math.max(1e-3, Number(opts.minLen != null ? opts.minLen : 0.05));
    var shiftX = opts.centerXY ? (0.5 * (minX + maxX)) : (opts.keepOrigin ? 0 : minX);
    var shiftY = opts.centerXY ? (0.5 * (minY + maxY)) : (opts.keepOrigin ? 0 : minY);
    var shiftZ = opts.normalizeBaseZ ? minZ : 0;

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
    var layerMap = {};
    segs.forEach(function (g) {
      var x1 = (g.x1 - shiftX) * unitScale, y1 = (g.y1 - shiftY) * unitScale, z1 = (g.z1 - shiftZ) * unitScale + baseZ;
      var x2 = (g.x2 - shiftX) * unitScale, y2 = (g.y2 - shiftY) * unitScale, z2 = (g.z2 - shiftZ) * unitScale + baseZ;
      var len = Math.hypot(x2 - x1, y2 - y1, z2 - z1);
      if (len < minLen) { return; }
      var ni = getOrAddNode(x1, y1, z1);
      var nj = getOrAddNode(x2, y2, z2);
      if (ni === nj) { return; }
      var key = ni < nj ? (ni + "-" + nj) : (nj + "-" + ni);
      if (seen[key]) { return; }
      seen[key] = true;
      var ly = String(g.layer || "0");
      members.push({ id: members.length + 1, i: ni, j: nj, layer: ly, length: +len.toFixed(4) });
      if (!layerMap[ly]) { layerMap[ly] = { name: ly, count: 0, totalLen: 0 }; }
      layerMap[ly].count++;
      layerMap[ly].totalLen += len;
    });

    var bMinX = Infinity, bMaxX = -Infinity, bMinY = Infinity, bMaxY = -Infinity, bMinZ = Infinity, bMaxZ = -Infinity;
    nodes.forEach(function (n) {
      if (n.x < bMinX) bMinX = n.x; if (n.x > bMaxX) bMaxX = n.x;
      if (n.y < bMinY) bMinY = n.y; if (n.y > bMaxY) bMaxY = n.y;
      if (n.z < bMinZ) bMinZ = n.z; if (n.z > bMaxZ) bMaxZ = n.z;
    });
    if (!nodes.length) { bMinX = bMaxX = bMinY = bMaxY = bMinZ = bMaxZ = 0; }
    var spanX = bMaxX - bMinX, spanY = bMaxY - bMinY, height = bMaxZ - bMinZ;
    var is3D = (spanY > 0.05 && height > 0.05) || (spanY > 0.05 && spanX > 0.05);
    var layerList = Object.keys(layerMap).map(function (k) {
      return { name: k, count: layerMap[k].count, totalLen: +layerMap[k].totalLen.toFixed(2) };
    });

    return {
      nodes: nodes,
      members: members,
      layers: layerList,
      is3D: is3D,
      bounds: {
        minX: +bMinX.toFixed(4), maxX: +bMaxX.toFixed(4),
        minY: +bMinY.toFixed(4), maxY: +bMaxY.toFixed(4),
        minZ: +bMinZ.toFixed(4), maxZ: +bMaxZ.toFixed(4),
        spanX: +spanX.toFixed(4), spanY: +spanY.toFixed(4), height: +height.toFixed(4)
      },
      stats: {
        rawSegments: segs.length,
        nodeCount: nodes.length,
        memberCount: members.length,
        layerCount: layerList.length,
        scaleUsed: unitScale
      }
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

  /**
   * 导出 YJK 标准层荷载平面图 DXF（含轴网、两道尺寸线、柱/墙/梁轮廓、板荷载与导荷方式、梁直接线荷载、可选板导荷与柱轴力）
   */
  function exportLoadPlanDXF(proj, sf, opts) {
    opts = opts || {};
    var scale = Number(opts.scale || 1000); // 默认 1m = 1000mm
    var out = [];
    var layers = [
      { name: "FL_GRID", color: 8 },
      { name: "FL_DIM", color: 7 },
      { name: "FL_COLUMN", color: 1 },
      { name: "FL_WALL", color: 6 },
      { name: "FL_BEAM", color: 5 },
      { name: "FL_SLAB_LOAD", color: 4 },
      { name: "FL_BEAM_LOAD", color: 2 },
      { name: "FL_COL_AXIAL", color: 3 },
      { name: "FL_TITLE", color: 7 }
    ];
    dxfHeader(layers).forEach(function (s) { out.push(s); });
    if (!sf) {
      dxfFooter(out);
      return out.join("\r\n");
    }
    var nMap = {};
    (sf.nodes || []).forEach(function (n) { nMap[n.id] = n; });
    function sx(x) { return Number(x || 0) * scale; }
    function sy(y) { return Number(y || 0) * scale; }
    var txtH = 0.28 * scale;
    var xs = (sf.nodes || []).map(function (n) { return n.x; });
    var ys = (sf.nodes || []).map(function (n) { return n.y; });
    var minX = xs.length ? Math.min.apply(null, xs) : 0;
    var maxX = xs.length ? Math.max.apply(null, xs) : 12;
    var minY = ys.length ? Math.min.apply(null, ys) : 0;
    var maxY = ys.length ? Math.max.apply(null, ys) : 12;

    // 1. 轴网与两道外包尺寸线
    var grid = (proj && proj.grids && proj.grids[0]) || null;
    if (grid) {
      var oxG = Number((grid.origin && grid.origin.x) || 0);
      var oyG = Number((grid.origin && grid.origin.y) || 0);
      var xCoords = [oxG], yCoords = [oyG];
      (grid.xSpacings || []).forEach(function (sp) { xCoords.push(xCoords[xCoords.length - 1] + Number(sp || 0)); });
      (grid.ySpacings || []).forEach(function (sp) { yCoords.push(yCoords[yCoords.length - 1] + Number(sp || 0)); });
      var yBot = Math.min(minY, oyG) - 2.0, yTop = Math.max(maxY, yCoords[yCoords.length - 1]) + 1.2;
      var xLft = Math.min(minX, oxG) - 2.0, xRgt = Math.max(maxX, xCoords[xCoords.length - 1]) + 1.2;
      xCoords.forEach(function (xc, i) {
        addLine(out, "FL_GRID", sx(xc), sy(yBot), sx(xc), sy(yTop), 8);
        var lb = (grid.xLabels && grid.xLabels[i]) || String(i + 1);
        addText(out, "FL_GRID", sx(xc), sy(yBot - 0.55), lb, txtH * 1.05, 0, 7);
      });
      yCoords.forEach(function (yc, i) {
        addLine(out, "FL_GRID", sx(xLft), sy(yc), sx(xRgt), sy(yc), 8);
        var lb = (grid.yLabels && grid.yLabels[i]) || String(i + 1);
        addText(out, "FL_GRID", sx(xLft - 0.65), sy(yc), lb, txtH * 1.05, 0, 7);
      });
      // X 向两道尺寸（分跨 + 总尺寸）
      var dY1 = yBot - 1.15, dY2 = yBot - 1.85;
      addLine(out, "FL_DIM", sx(xCoords[0]), sy(dY1), sx(xCoords[xCoords.length - 1]), sy(dY1), 7);
      addLine(out, "FL_DIM", sx(xCoords[0]), sy(dY2), sx(xCoords[xCoords.length - 1]), sy(dY2), 7);
      for (var xi = 0; xi < xCoords.length - 1; xi++) {
        addText(out, "FL_DIM", sx(0.5 * (xCoords[xi] + xCoords[xi + 1])), sy(dY1 + 0.14), String(Math.round((xCoords[xi + 1] - xCoords[xi]) * 1000)), txtH * 0.85, 0, 7);
      }
      addText(out, "FL_DIM", sx(0.5 * (xCoords[0] + xCoords[xCoords.length - 1])), sy(dY2 + 0.14), String(Math.round((xCoords[xCoords.length - 1] - xCoords[0]) * 1000)), txtH * 0.9, 0, 7);
      // Y 向两道尺寸
      var dX1 = xLft - 1.25, dX2 = xLft - 1.95;
      addLine(out, "FL_DIM", sx(dX1), sy(yCoords[0]), sx(dX1), sy(yCoords[yCoords.length - 1]), 7);
      addLine(out, "FL_DIM", sx(dX2), sy(yCoords[0]), sx(dX2), sy(yCoords[yCoords.length - 1]), 7);
      for (var yi = 0; yi < yCoords.length - 1; yi++) {
        addText(out, "FL_DIM", sx(dX1 - 0.18), sy(0.5 * (yCoords[yi] + yCoords[yi + 1])), String(Math.round((yCoords[yi + 1] - yCoords[yi]) * 1000)), txtH * 0.85, 90, 7);
      }
      addText(out, "FL_DIM", sx(dX2 - 0.18), sy(0.5 * (yCoords[0] + yCoords[yCoords.length - 1])), String(Math.round((yCoords[yCoords.length - 1] - yCoords[0]) * 1000)), txtH * 0.9, 90, 7);
    }

    // 2. 楼板边界与荷载文字
    var autoSw = !!(proj && proj.autoSlabSelfWeight);
    var modeMap = { twoWay: "双向", oneWayX: "单向X", oneWayY: "单向Y", femShell: "壳" };
    (sf.slabs || []).forEach(function (sl) {
      var pts = (sl.nodeIds || []).map(function (id) { return nMap[id]; }).filter(Boolean);
      if (pts.length < 3) { return; }
      addPolyline(out, "FL_SLAB_LOAD", pts.map(function (p) { return [sx(p.x), sy(p.y)]; }), true, 4);
      var cx = pts.reduce(function (s, p) { return s + p.x; }, 0) / pts.length;
      var cy = pts.reduce(function (s, p) { return s + p.y; }, 0) / pts.length;
      if (sl.isOpening) {
        addLine(out, "FL_SLAB_LOAD", sx(pts[0].x), sy(pts[0].y), sx(pts[Math.floor(pts.length / 2)].x), sy(pts[Math.floor(pts.length / 2)].y), 1);
        addText(out, "FL_SLAB_LOAD", sx(cx), sy(cy), "板洞", txtH, 0, 1);
        return;
      }
      var qD = Number((sl.loads && sl.loads.D) || 0);
      var qL = Number((sl.loads && sl.loads.L) || 0);
      var tMm = Math.round(Number(sl.t || 0.12) * 1000);
      addText(out, "FL_SLAB_LOAD", sx(cx), sy(cy + 0.25), "h=" + tMm + " " + (modeMap[sl.loadMode] || "双向"), txtH * 0.85, 0, 4);
      addText(out, "FL_SLAB_LOAD", sx(cx), sy(cy - 0.15), (autoSw ? "附D=" : "总D=") + Math.abs(qD).toFixed(2) + " L=" + Math.abs(qL).toFixed(2), txtH * 0.9, 0, 4);
    });

    // 3. 梁双线轮廓 + 直接荷载文字
    (sf.beams || []).forEach(function (bm) {
      var A = nMap[bm.a], B = nMap[bm.b];
      if (!A || !B) { return; }
      var L = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      var ux = (B.x - A.x) / L, uy = (B.y - A.y) / L;
      var nx = -uy, ny = ux;
      var off = Number(bm.offset || 0);
      var bW = Number((bm.sec && bm.sec.b) || 0.3) * 0.5;
      addLine(out, "FL_BEAM", sx(A.x + nx * (off + bW)), sy(A.y + ny * (off + bW)), sx(B.x + nx * (off + bW)), sy(B.y + ny * (off + bW)), 5);
      addLine(out, "FL_BEAM", sx(A.x + nx * (off - bW)), sy(A.y + ny * (off - bW)), sx(B.x + nx * (off - bW)), sy(B.y + ny * (off - bW)), 5);
      var qD = 0, qL = 0;
      ((bm.loads && bm.loads.D) || []).forEach(function (ld) { if (ld && !ld._fromSlab && ld.type === "udl") { qD += Math.abs(Number(ld.q || 0)); } });
      ((bm.loads && bm.loads.L) || []).forEach(function (ld) { if (ld && !ld._fromSlab && ld.type === "udl") { qL += Math.abs(Number(ld.q || 0)); } });
      if (qD > 1e-4 || qL > 1e-4) {
        var ang = Math.atan2(B.y - A.y, B.x - A.x) * 180 / Math.PI;
        if (ang > 90) { ang -= 180; } else if (ang < -90) { ang += 180; }
        var mx = 0.5 * (A.x + B.x) + nx * (off + bW + 0.18);
        var my = 0.5 * (A.y + B.y) + ny * (off + bW + 0.18);
        var parts = [];
        if (qD > 1e-4) { parts.push("恒" + qD.toFixed(1)); }
        if (qL > 1e-4) { parts.push("活" + qL.toFixed(1)); }
        addText(out, "FL_BEAM_LOAD", sx(mx), sy(my), parts.join(" ") + " kN/m", txtH * 0.8, ang, 2);
      }
    });

    // 4. 剪力墙
    (sf.walls || []).forEach(function (wl) {
      var A = nMap[wl.a], B = nMap[wl.b];
      if (!A || !B) { return; }
      var L = Math.hypot(B.x - A.x, B.y - A.y) || 1;
      var nx = -(B.y - A.y) / L, ny = (B.x - A.x) / L;
      var hw = Number(wl.t || 0.25) * 0.5;
      addPolyline(out, "FL_WALL", [
        [sx(A.x + nx * hw), sy(A.y + ny * hw)],
        [sx(B.x + nx * hw), sy(B.y + ny * hw)],
        [sx(B.x - nx * hw), sy(B.y - ny * hw)],
        [sx(A.x - nx * hw), sy(A.y - ny * hw)]
      ], true, 6);
    });

    // 5. 柱轮廓与可选竖向导荷轴力
    var vtMap = opts.takedownByNode || null;
    (sf.columns || []).forEach(function (col) {
      var nd = nMap[col.nodeId];
      if (!nd) { return; }
      var dim = _secDimDxf(col.sec, 0.5, 0.5);
      addRect(out, "FL_COLUMN", sx(nd.x + Number(col.eccX || 0)), sy(nd.y + Number(col.eccY || 0)), dim.b * scale, dim.h * scale, 1);
      if (vtMap && vtMap[col.nodeId]) {
        var r = vtMap[col.nodeId];
        addText(out, "FL_COL_AXIAL", sx(nd.x + dim.b * 0.5 + 0.15), sy(nd.y - dim.h * 0.5),
          "ND=" + r.nDCum.toFixed(0) + " NL=" + r.nLReduced.toFixed(0) + " u=" + r.muN.toFixed(2), txtH * 0.72, 0, 3);
      }
    });

    // 6. 标题
    addText(out, "FL_TITLE", sx(minX), sy(maxY + 2.1),
      (opts.title || (sf.name + " 荷载平面图 (kN/m², kN/m)")), txtH * 1.45, 0, 7);

    dxfFooter(out);
    return out.join("\r\n");
  }

  function addCircleDxf(out, layer, cx, cy, r, color) {
    if (!isFinite(cx) || !isFinite(cy) || !isFinite(r) || r <= 0) { return; }
    out.push(
      "0", "CIRCLE",
      "8", layer,
      "10", Number(cx).toFixed(2),
      "20", Number(cy).toFixed(2),
      "30", "0.0",
      "40", Number(r).toFixed(2)
    );
    if (color != null) { out.push("62", String(color)); }
  }

  // ── 门式刚架单榀设计详图 1:100 模型空间分图层 DXF 导出（对标 PKPM/TSSD/探索者施工图习惯） ──
  // 基准说明：sheetScene 内部为纸面 mm（如 A1 = 841×594），导出默认按 ×100 换算为 1:100 模型空间：
  //   - A1 图框 = 84100×59400，A0 图框 = 118900×84100
  //   - 1:40 立面几何自动放大 100/40 = 2.5 倍，1:30 节点几何自动放大 100/30 = 3.33 倍
  //   - 3.0mm 常规标注文字导出为 300 高（1:100 打印恰为 3.0mm）
  function exportPortalDetailDXF(sheetScene, opts) {
    opts = opts || {};
    var sc = sheetScene || { width: 841, height: 594, entities: [] };
    var layers = [
      { name: "STEEL_MAIN", color: 4, ltype: "CONTINUOUS" },
      { name: "STIFFENER",  color: 2, ltype: "CONTINUOUS" },
      { name: "BOLT",       color: 3, ltype: "CONTINUOUS" },
      { name: "HIDDEN",     color: 8, ltype: "DASHED" },
      { name: "WELD_SYM",   color: 30, ltype: "CONTINUOUS" },
      { name: "DIM",        color: 5, ltype: "CONTINUOUS" },
      { name: "AXIS",       color: 1, ltype: "CENTER" },
      { name: "TEXT",       color: 7, ltype: "CONTINUOUS" },
      { name: "TABLE",      color: 7, ltype: "CONTINUOUS" },
      { name: "BORDER",     color: 7, ltype: "CONTINUOUS" },
      { name: "ALERT",      color: 1, ltype: "CONTINUOUS" }
    ];
    var colorMap = {};
    layers.forEach(function (ly) { colorMap[ly.name] = ly.color; });

    var out = dxfHeader(layers);
    var scale = (opts.scale != null && Number(opts.scale) > 0) ? Number(opts.scale) : 100;
    (sc.entities || []).forEach(function (e) {
      if (!e || !e.type) { return; }
      var ly = colorMap[e.layer] != null ? e.layer : "TEXT";
      var col = colorMap[ly];
      if (e.type === "line") {
        if (!isFinite(e.x1) || !isFinite(e.y1) || !isFinite(e.x2) || !isFinite(e.y2)) { return; }
        addLine(out, ly, e.x1 * scale, e.y1 * scale, e.x2 * scale, e.y2 * scale, col);
      } else if (e.type === "polyline" && Array.isArray(e.pts) && e.pts.length >= 2) {
        var pts = e.pts.map(function (pt) { return [Number(pt[0]) * scale, Number(pt[1]) * scale]; });
        var valid = pts.every(function (pt) { return isFinite(pt[0]) && isFinite(pt[1]); });
        if (valid) { addPolyline(out, ly, pts, !!e.closed, col); }
      } else if (e.type === "circle") {
        addCircleDxf(out, ly, Number(e.cx) * scale, Number(e.cy) * scale, Number(e.r) * scale, col);
      } else if (e.type === "text" && e.text) {
        if (!isFinite(e.x) || !isFinite(e.y)) { return; }
        addText(out, ly, Number(e.x) * scale, Number(e.y) * scale, e.text, Math.max(0.8 * scale, Number(e.h || 3.0) * scale), Number(e.rot || 0), col);
      }
    });
    return dxfFooter(out);
  }

  global.FrameDXF = {
    exportRebarPlanDXF: exportRebarPlanDXF,
    exportSceneDXF: exportSceneDXF,
    exportAllFloorsDXF: exportAllFloorsDXF,
    exportMatrixRebarDXF: exportMatrixRebarDXF,
    exportLoadPlanDXF: exportLoadPlanDXF,
    exportPortalDetailDXF: exportPortalDetailDXF,
    buildTreeBifurcationDXF: buildTreeBifurcationDXF,
    parseDXF: parseDXF,
    downloadTextFile: downloadTextFile
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = global.FrameDXF; }
})(typeof window !== "undefined" ? window : global);
