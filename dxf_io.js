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

  /**
   * 导出当前模型或平面配筋简图为标准 AutoCAD ASCII DXF（单位：mm）
   */
  function exportRebarPlanDXF(opts) {
    opts = opts || {};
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
      var ni = nmap[m.i], nj = nmap[m.j];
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
        addRect(out, lyC, p1[0], p1[1], bw, bh, fail ? 1 : 5);
        var colLbl = "C" + m.id;
        if (r && r.planInfo && r.planInfo.label) { colLbl += " " + r.planInfo.label; }
        else if (r && r.cage && r.cage.shortText) { colLbl += " " + r.cage.shortText; }
        if (fail) { colLbl += " [FAIL]"; }
        addText(out, fail ? "OVER_FAIL" : "REBAR_TEXT", p1[0] + bw * 0.55, p1[1] + bh * 0.55, colLbl, 160, 0, fail ? 1 : 2);
      } else {
        var lyB = fail ? "OVER_FAIL" : "BEAM";
        addLine(out, lyB, p1[0], p1[1], p2[0], p2[1], fail ? 1 : 3);
        var mx = (p1[0] + p2[0]) * 0.5, my = (p1[1] + p2[1]) * 0.5;
        var ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180 / Math.PI;
        if (ang > 90) { ang -= 180; }
        if (ang < -90) { ang += 180; }
        var rad = ang * Math.PI / 180;
        var nx = -Math.sin(rad), ny = Math.cos(rad);
        var bTxt = "B" + m.id + " " + Math.round((sec.b || 0.25) * 1000) + "x" + Math.round((sec.h || 0.5) * 1000);
        if (r) {
          if (r.type === "steel") {
            bTxt += " eta=" + (r.yjkEta || Number(r.ratio || 0).toFixed(2));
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
    parseDXF: parseDXF,
    downloadTextFile: downloadTextFile
  };
})(typeof window !== "undefined" ? window : global);
