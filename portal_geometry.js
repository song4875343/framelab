/* FrameLab 门式刚架物理实体几何求解器（零 DOM）
 * 职责：将“有限元分析轴线简图（topo）”解耦并求解为“真实钢结构加工实体（毫米级）”，
 *       彻底消除对称展宽导致的屋面折弯、边柱歪斜与梁柱角部井字穿插。
 *
 * 核心工程法则（GB 51022-2015 / 23G518-1）：
 *   1. 边柱外翼缘严格铅垂，变截面 100% 向跨内侧倾斜；
 *      - outer_flush（默认）：轴线紧贴边柱外翼缘外皮
 *      - outer_offset：外皮距轴线外偏 colOuterOffsetMm
 *      - bot_center：轴线穿过柱底中心，外皮仍保持铅垂
 *   2. 多跨中柱轴线严格居中，左右翼缘对称展开；
 *   3. 屋面斜梁上翼缘顶皮全跨严格共线平齐，下翼缘承担全部变截面放坡；
 *   4. 节点域实体精确裁剪：
 *      - 边柱竖接：节点域柱内翼缘折直并换等厚板，斜梁在“柱内皮+端板厚”处截断；
 *      - 檐口齐平模式（flush_roof）：柱顶沿屋面坡线斜切与梁顶平齐；
 *      - 柱顶加高模式（raised_cap）：柱顶向上延伸包覆上外伸端板，冠板仅盖柱顶不跨端板缝；
 *      - 屋脊/中柱：左右斜梁分别退让端板厚精确截断。
 */
(function (global) {
  "use strict";

  function num(v, d) {
    if (v == null || v === "") { return d; }
    var x = Number(v);
    return isFinite(x) ? x : d;
  }

  // 两直线交点（p1+t*d1 与 p2+u*d2）
  function intersectLines(p1, d1, p2, d2) {
    var det = d1.x * d2.z - d1.z * d2.x;
    if (Math.abs(det) < 1e-9) { return null; }
    var rx = p2.x - p1.x, rz = p2.z - p1.z;
    var t = (rx * d2.z - rz * d2.x) / det;
    return { x: p1.x + t * d1.x, z: p1.z + t * d1.z, t: t };
  }

  // 点到直线距离
  function pointToLineDist(pt, a, b) {
    var dx = b.x - a.x, dz = b.z - a.z;
    var L = Math.hypot(dx, dz);
    if (L < 1e-9) { return Math.hypot(pt.x - a.x, pt.z - a.z); }
    return Math.abs((pt.x - a.x) * dz - (pt.z - a.z) * dx) / L;
  }

  /**
   * 求解整榀门式刚架真实物理实体几何（单位：mm，X 向右，Z 向上）
   * @param {Object} topo - FramePortalJoint.extractPortalFrameTopology 输出
   * @param {Object} cfg  - 配置（colAlignMode, colOuterOffsetMm, eaveCapMode, eaveConnType）
   */
  function resolvePortalFrameGeometry(topo, cfg) {
    cfg = cfg || {};
    var colAlignMode = cfg.colAlignMode || "outer_flush";
    var colOuterOffset = num(cfg.colOuterOffsetMm, 0);
    var rawCap = cfg.eaveCapMode || "standard_top_ext";
    var eaveCapMode = (rawCap === "flush_top" || rawCap === "flush_roof") ? "flush_top" : "standard_top_ext";
    var eaveConnType = cfg.eaveConnType || "vertical";
    var nodeConnTypeMap = cfg.nodeConnTypeMap || {};
    var nodeJointMeta = cfg.nodeJointMeta || {};
    function getNodeConnType(nodeId) {
      if (nodeId != null && nodeConnTypeMap[nodeId]) { return nodeConnTypeMap[nodeId]; }
      if (nodeId != null && nodeConnTypeMap[String(nodeId)]) { return nodeConnTypeMap[String(nodeId)]; }
      return eaveConnType;
    }
    function getNodeJointMeta(nodeId) {
      if (nodeId != null && nodeJointMeta[nodeId]) { return nodeJointMeta[nodeId]; }
      if (nodeId != null && nodeJointMeta[String(nodeId)]) { return nodeJointMeta[String(nodeId)]; }
      return null;
    }

    var rawColXListMm = (topo.colXList || []).map(function (x) { return x * 1000; });
    var archColXListMm = (topo.archColXList && topo.archColXList.length === rawColXListMm.length)
      ? topo.archColXList.map(function (x) { return x * 1000; })
      : rawColXListMm.slice();
    var minXMm = archColXListMm.length ? archColXListMm[0] : (num(topo.minX, 0) * 1000);
    var maxXMm = archColXListMm.length ? archColXListMm[archColXListMm.length - 1] : (num(topo.maxX, 24) * 1000);
    var minZMm = num(topo.minZ, 0) * 1000;

    // 1. 整理所有柱构件（按建筑定位轴线聚合），确定每根柱轴线的定位外皮 X
    var colChainsByAxis = [];
    archColXListMm.forEach(function (ax, idx) {
      var side = (idx === 0) ? "L" : ((idx === archColXListMm.length - 1 && archColXListMm.length > 1) ? "R" : "M");
      colChainsByAxis.push({
        axisIdx: idx,
        axisLabel: String(idx + 1),
        axisX: ax,
        modelAxisX: rawColXListMm[idx] != null ? rawColXListMm[idx] : ax,
        side: side,
        members: [],
        outerX: ax,
        hBot: 350,
        hTop: 550,
        zBot: minZMm,
        zTop: num(topo.eaveH, 6) * 1000 + minZMm,
        isOuter: side === "L" || side === "R",
        isRocker: false
      });
    });

    function findColAxis(xMm) {
      var best = null, bestD = Infinity;
      colChainsByAxis.forEach(function (c) {
        var d = Math.min(Math.abs(c.axisX - xMm), Math.abs(c.modelAxisX - xMm));
        if (d < bestD) { bestD = d; best = c; }
      });
      return bestD < 1100 ? best : null;
    }

    (topo.members || []).forEach(function (fm) {
      if (!fm.isCol) { return; }
      var xm = 0.5 * (num(fm.na.x, 0) + num(fm.nb.x, 0)) * 1000;
      var chain = findColAxis(xm);
      if (chain) {
        chain.members.push(fm);
        if (fm.role === "colRocker") { chain.isRocker = true; }
      }
    });

    // 为每条柱轴线计算底/顶标高、柱底/柱顶截面高度及外翼缘定位 X
    colChainsByAxis.forEach(function (ch) {
      if (!ch.members.length) { return; }
      ch.members.sort(function (u, v) {
        var zu = 0.5 * (num(u.na.z, 0) + num(u.nb.z, 0));
        var zv = 0.5 * (num(v.na.z, 0) + num(v.nb.z, 0));
        return zu - zv;
      });
      var mBot = ch.members[0];
      var mTop = ch.members[ch.members.length - 1];
      var botIsA = num(mBot.na.z, 0) <= num(mBot.nb.z, 0);
      var topIsB = num(mTop.nb.z, 0) >= num(mTop.na.z, 0);
      ch.zBot = (botIsA ? num(mBot.na.z, 0) : num(mBot.nb.z, 0)) * 1000;
      ch.zTop = (topIsB ? num(mTop.nb.z, 0) : num(mTop.na.z, 0)) * 1000;
      ch.secBot = botIsA ? mBot.secA : mBot.secB;
      ch.secTop = topIsB ? mTop.secB : mTop.secA;
      ch.hBot = ch.secBot.h;
      ch.hTop = ch.secTop.h;
      ch.tfTop = ch.secTop.tf;

      if (ch.side === "L") {
        if (colAlignMode === "bot_center") {
          ch.outerX = ch.axisX - ch.hBot * 0.5;
        } else if (colAlignMode === "outer_offset") {
          ch.outerX = ch.axisX - colOuterOffset;
        } else {
          // outer_flush：左边柱外皮紧贴定位轴线
          ch.outerX = ch.axisX;
        }
        ch.innerDir = +1; // 向跨内（右）展宽
      } else if (ch.side === "R") {
        if (colAlignMode === "bot_center") {
          ch.outerX = ch.axisX + ch.hBot * 0.5;
        } else if (colAlignMode === "outer_offset") {
          ch.outerX = ch.axisX + colOuterOffset;
        } else {
          // outer_flush：右边柱外皮紧贴定位轴线
          ch.outerX = ch.axisX;
        }
        ch.innerDir = -1; // 向跨内（左）展宽
      } else {
        ch.outerX = ch.axisX; // 中柱以轴线居中
        ch.innerDir = 0;
      }
    });

    // 2. 识别连续屋面坡段（将同坡连续斜梁归并到严格的屋面顶皮基准线上）
    //    屋面基准点：节点计算坐标 (x*1000, z*1000) 作为屋面上翼缘顶皮控制线，
    //    确保所有同坡段上翼缘外皮 100% 严格共线，下翼缘承担全部变截面放坡！
    var rafterMembers = (topo.members || []).filter(function (fm) { return !fm.isCol; });
    // 按左→右端点规范化每根斜梁
    var normRafters = rafterMembers.map(function (fm) {
      var ax = num(fm.na.x, 0) * 1000, az = num(fm.na.z, 0) * 1000;
      var bx = num(fm.nb.x, 0) * 1000, bz = num(fm.nb.z, 0) * 1000;
      var flipped = ax > bx;
      var pL = flipped ? { x: bx, z: bz, nodeId: fm.b } : { x: ax, z: az, nodeId: fm.a };
      var pR = flipped ? { x: ax, z: az, nodeId: fm.a } : { x: bx, z: bz, nodeId: fm.b };
      var secL = flipped ? fm.secB : fm.secA;
      var secR = flipped ? fm.secA : fm.secB;
      var dx = pR.x - pL.x, dz = pR.z - pL.z;
      var L = Math.hypot(dx, dz) || 1;
      var slope = Math.abs(dx) > 1e-3 ? (dz / dx) : 0;
      return {
        fm: fm,
        id: fm.id,
        flipped: flipped,
        pL: pL,
        pR: pR,
        secL: secL,
        secR: secR,
        dx: dx,
        dz: dz,
        L: L,
        slope: slope,
        alpha: Math.atan(slope),
        u: { x: dx / L, z: dz / L },
        // 垂直屋面向下的单位内法向量（确保 nDn.z < 0）
        nDn: { x: dz / L, z: -dx / L }
      };
    });
    normRafters.sort(function (a, b) { return a.pL.x - b.pL.x; });

    // 合并共线坡段为屋面坡线组（roofSlopes）
    var roofSlopes = [];
    normRafters.forEach(function (nr) {
      var matched = null;
      for (var i = 0; i < roofSlopes.length; i++) {
        var rs = roofSlopes[i];
        var last = rs.members[rs.members.length - 1];
        if (Math.abs(last.pR.x - nr.pL.x) < 10 && Math.abs(last.pR.z - nr.pL.z) < 10 && Math.abs(rs.slope - nr.slope) < 0.008) {
          matched = rs;
          break;
        }
      }
      if (matched) {
        matched.members.push(nr);
        matched.pEnd = { x: nr.pR.x, z: nr.pR.z, nodeId: nr.pR.nodeId };
      } else {
        roofSlopes.push({
          slope: nr.slope,
          pStart: { x: nr.pL.x, z: nr.pL.z, nodeId: nr.pL.nodeId },
          pEnd: { x: nr.pR.x, z: nr.pR.z, nodeId: nr.pR.nodeId },
          members: [nr]
        });
      }
    });

    // 为每条屋面坡线确立唯一精确直线（起点 pStart → 终点 pEnd），并将该坡线上所有斜梁顶皮严格投影到该直线上
    roofSlopes.forEach(function (rs) {
      var dx = rs.pEnd.x - rs.pStart.x;
      var dz = rs.pEnd.z - rs.pStart.z;
      var L = Math.hypot(dx, dz) || 1;
      rs.u = { x: dx / L, z: dz / L };
      rs.nDn = { x: dz / L, z: -dx / L };
      rs.slope = Math.abs(dx) > 1e-3 ? (dz / dx) : 0;
      rs.horizLen = Math.abs(dx);

      function topPtAtX(xMm) {
        var t = Math.abs(dx) > 1e-3 ? ((xMm - rs.pStart.x) / dx) : 0;
        return { x: xMm, z: rs.pStart.z + t * dz };
      }

      rs.members.forEach(function (nr) {
        nr.roofSlope = rs;
        nr.u = rs.u;
        nr.nDn = rs.nDn;
        nr.topL = topPtAtX(nr.pL.x);
        nr.topR = topPtAtX(nr.pR.x);
      });
    });

    // 3. 计算柱与斜梁在节点域的精确实体裁剪边界（mm）
    var epGap = 22; // 立面端板半缝/单板厚裁剪基准（mm），与原位双端板精准贴合
    var colSolids = {};   // memberId -> solid
    var rafterSolids = {}; // memberId -> solid
    var nodeGeoms = {};   // nodeId -> resolved clip geometry

    // 建立屋脊拼接 (J-R) 与斜梁高强螺栓拼接 (J-S) 节点索引，确保斜梁实体到拼接端板外皮严格截止（绝不穿透双端板！）
    var ridgeNodeSet = {};
    var spliceNodeSet = {};
    (topo.joints || []).forEach(function (j) {
      if (j.kind === "J-R") { ridgeNodeSet[j.nodeId] = true; }
      else if (j.kind === "J-S") { spliceNodeSet[j.nodeId] = true; }
    });

    // 先建立每个节点对应的柱轴线查找
    function colClipXAtEave(ch, isLeft) {
      if (!ch) { return null; }
      if (ch.side === "L") { return ch.outerX + ch.hTop; }
      if (ch.side === "R") { return ch.outerX - ch.hTop; }
      // 中柱：左梁止于 axisX - hTop/2，右梁止于 axisX + hTop/2
      return isLeft ? (ch.axisX - ch.hTop * 0.5) : (ch.axisX + ch.hTop * 0.5);
    }

    // 求解每根斜梁的实体轮廓（带左/右端精确裁剪：边柱/中柱/屋脊 J-R/拼接 J-S 均在端板外皮截止）
    normRafters.forEach(function (nr) {
      var rs = nr.roofSlope;
      var u = rs.u, nDn = rs.nDn;
      var xL = nr.topL.x, xR = nr.topR.x;

      // 左端裁剪（检查边柱、中柱、屋脊 J-R、分段拼接 J-S；逐节点尊重单节点平接/竖接覆写！）
      var leftCol = findColAxis(nr.pL.x);
      var leftConn = getNodeConnType(nr.pL.nodeId);
      var leftMeta = getNodeJointMeta(nr.pL.nodeId);
      var leftIsColVert = false, leftIsColHoriz = false;
      var leftIsRidge = !!ridgeNodeSet[nr.pL.nodeId], leftIsSplice = !!spliceNodeSet[nr.pL.nodeId];
      var clipXL = xL;
      if (leftCol && Math.abs(nr.pL.z - leftCol.zTop) < 500) {
        leftCol.connType = leftConn;
        leftCol.jointMeta = leftMeta;
        if (leftCol.side === "L") {
          clipXL = (leftConn === "horizontal") ? leftCol.outerX : (leftCol.outerX + leftCol.hTop + epGap);
          leftIsColVert = (leftConn !== "horizontal");
          leftIsColHoriz = (leftConn === "horizontal");
        } else if (leftCol.side === "M" && !leftCol.isRocker) {
          clipXL = (leftConn === "horizontal") ? leftCol.axisX : (leftCol.axisX + leftCol.hTop * 0.5 + epGap);
          leftIsColVert = (leftConn !== "horizontal");
          leftIsColHoriz = (leftConn === "horizontal");
        }
      } else if (leftIsRidge) {
        clipXL = xL + epGap;
      } else if (leftIsSplice) {
        clipXL = xL + epGap * Math.max(0.5, Math.abs(u.x));
      }

      // 右端裁剪（检查边柱、中柱、屋脊 J-R、分段拼接 J-S；逐节点尊重单节点平接/竖接覆写！）
      var rightCol = findColAxis(nr.pR.x);
      var rightConn = getNodeConnType(nr.pR.nodeId);
      var rightMeta = getNodeJointMeta(nr.pR.nodeId);
      var rightIsColVert = false, rightIsColHoriz = false;
      var rightIsRidge = !!ridgeNodeSet[nr.pR.nodeId], rightIsSplice = !!spliceNodeSet[nr.pR.nodeId];
      var clipXR = xR;
      if (rightCol && Math.abs(nr.pR.z - rightCol.zTop) < 500) {
        rightCol.connType = rightConn;
        rightCol.jointMeta = rightMeta;
        if (rightCol.side === "R") {
          clipXR = (rightConn === "horizontal") ? rightCol.outerX : (rightCol.outerX - rightCol.hTop - epGap);
          rightIsColVert = (rightConn !== "horizontal");
          rightIsColHoriz = (rightConn === "horizontal");
        } else if (rightCol.side === "M" && !rightCol.isRocker) {
          clipXR = (rightConn === "horizontal") ? rightCol.axisX : (rightCol.axisX - rightCol.hTop * 0.5 - epGap);
          rightIsColVert = (rightConn !== "horizontal");
          rightIsColHoriz = (rightConn === "horizontal");
        }
      } else if (rightIsRidge) {
        clipXR = xR - epGap;
      } else if (rightIsSplice) {
        clipXR = xR - epGap * Math.max(0.5, Math.abs(u.x));
      }

      // 沿屋面线按实际加工段左右端 [clipXL, clipXR] 插值截面高度 h(x)：
      // 确保变截面斜梁在端板贴合面处的真实高度 === 标注截面高度 secL.h / secR.h（彻底消除立面下翼缘与 S1/S4/下排螺栓错位！）
      var effSpanX = Math.max(1, clipXR - clipXL);
      function evalRafterSection(xMm) {
        var frac = Math.max(0, Math.min(1, (xMm - clipXL) / effSpanX));
        var h = nr.secL.h + frac * (nr.secR.h - nr.secL.h);
        var tf = nr.secL.tf;
        var topPt = { x: xMm, z: rs.pStart.z + ((xMm - rs.pStart.x) / Math.max(1, rs.pEnd.x - rs.pStart.x)) * (rs.pEnd.z - rs.pStart.z) };
        var topIn = { x: topPt.x + tf * nDn.x, z: topPt.z + tf * nDn.z };
        var botOut = { x: topPt.x + h * nDn.x, z: topPt.z + h * nDn.z };
        var botIn = { x: botOut.x - tf * nDn.x, z: botOut.z - tf * nDn.z };
        return { h: h, tf: tf, topOut: topPt, topIn: topIn, botOut: botOut, botIn: botIn };
      }

      var sL = evalRafterSection(clipXL);
      var sR = evalRafterSection(clipXR);

      // 端面竖直截断（柱竖接/平接柱中线/屋脊 J-R 时竖直端面与下翼缘求交，斜梁拼接 J-S 保持垂直上翼缘截面，绝不穿透双端板！）
      var botDir = { x: sR.botOut.x - sL.botOut.x, z: sR.botOut.z - sL.botOut.z };
      var botInDir = { x: sR.botIn.x - sL.botIn.x, z: sR.botIn.z - sL.botIn.z };
      var topInDir = { x: sR.topIn.x - sL.topIn.x, z: sR.topIn.z - sL.topIn.z };
      var vDir = { x: 0, z: 1 };
      var vertCutL = leftIsColVert || leftIsColHoriz || leftIsRidge;
      var vertCutR = rightIsColVert || rightIsColHoriz || rightIsRidge;

      var ptTopOutL = sL.topOut;
      var ptTopOutR = sR.topOut;
      var ptBotOutL = vertCutL ? (intersectLines(sL.botOut, botDir, { x: clipXL, z: 0 }, vDir) || sL.botOut) : sL.botOut;
      var ptBotOutR = vertCutR ? (intersectLines(sR.botOut, botDir, { x: clipXR, z: 0 }, vDir) || sR.botOut) : sR.botOut;
      var ptTopInL = vertCutL ? (intersectLines(sL.topIn, topInDir, { x: clipXL, z: 0 }, vDir) || sL.topIn) : sL.topIn;
      var ptTopInR = vertCutR ? (intersectLines(sR.topIn, topInDir, { x: clipXR, z: 0 }, vDir) || sR.topIn) : sR.topIn;
      var ptBotInL = vertCutL ? (intersectLines(sL.botIn, botInDir, { x: clipXL, z: 0 }, vDir) || sL.botIn) : sL.botIn;
      var ptBotInR = vertCutR ? (intersectLines(sR.botIn, botInDir, { x: clipXR, z: 0 }, vDir) || sR.botIn) : sR.botIn;

      // 记录端部标高信息供柱节点域裁剪使用
      if (leftCol) {
        leftCol.beamRightTopZ = ptTopOutL.z;
        leftCol.beamRightBotZ = ptBotOutL.z;
        leftCol.beamRightBotInZ = ptBotInL.z;
        leftCol.beamRightSlope = rs.slope;
        leftCol.beamRightRoofPt = rs.pStart;
      }
      if (rightCol) {
        rightCol.beamLeftTopZ = ptTopOutR.z;
        rightCol.beamLeftBotZ = ptBotOutR.z;
        rightCol.beamLeftBotInZ = ptBotInR.z;
        rightCol.beamLeftSlope = rs.slope;
        rightCol.beamLeftRoofPt = rs.pEnd;
      }

      rafterSolids[nr.id] = {
        id: nr.id,
        fm: nr.fm,
        isCol: false,
        pL: nr.pL,
        pR: nr.pR,
        secL: nr.secL,
        secR: nr.secR,
        slope: rs.slope,
        u: u,
        nDn: nDn,
        leftIsHorizCol: leftIsColHoriz,
        rightIsHorizCol: rightIsColHoriz,
        leftColRef: leftCol,
        rightColRef: rightCol,
        // 严格物理实体顶点（顺时针闭合：左上 → 右上 → 右下 → 左下）
        outerPoly: [ptTopOutL, ptTopOutR, ptBotOutR, ptBotOutL],
        topFlangeInner: [ptTopInL, ptTopInR],
        botFlangeInner: [ptBotInL, ptBotInR],
        topLinePts: [ptTopOutL, ptTopOutR],
        midX: 0.5 * (ptTopOutL.x + ptTopOutR.x),
        midZ: 0.5 * (ptTopOutL.z + ptTopOutR.z + ptBotOutL.z + ptBotOutR.z) * 0.5,
        horizSpanMm: Math.round(Math.abs(nr.pR.x - nr.pL.x))
      };
    });

    // 4. 求解每根柱的实体轮廓（边柱外皮铅垂、节点域内翼缘折直、柱顶斜切齐平屋面）
    colChainsByAxis.forEach(function (ch) {
      ch.members.forEach(function (fm, idx) {
        var aLow = num(fm.na.z, 0) <= num(fm.nb.z, 0);
        var z0 = (aLow ? num(fm.na.z, 0) : num(fm.nb.z, 0)) * 1000;
        var z1 = (aLow ? num(fm.nb.z, 0) : num(fm.na.z, 0)) * 1000;
        var sBot = aLow ? fm.secA : fm.secB;
        var sTop = aLow ? fm.secB : fm.secA;
        var isTopSeg = (idx === ch.members.length - 1);
        var tf = sTop.tf;

        if (ch.side === "L" || ch.side === "R") {
          var dir = ch.side === "L" ? +1 : -1;
          var xOut = ch.outerX;
          var xInBot = xOut + dir * sBot.h;
          var xInTop = xOut + dir * sTop.h;

          // 柱顶屋面斜切标高计算（逐柱尊重单节点平接/竖接覆写！）
          var colConnE = ch.connType || eaveConnType;
          var tepColE = (ch.jointMeta && ch.jointMeta.tep) ? ch.jointMeta.tep : 22;
          var slopeR = ch.side === "L" ? num(ch.beamRightSlope, 0.1) : num(ch.beamLeftSlope, -0.1);
          var refPt = ch.side === "L" ? ch.beamRightRoofPt : ch.beamLeftRoofPt;
          var zTopOut = z1;
          var zTopIn = z1;
          var horizEpTopZE = null, horizSeamZE = null;
          var tCapMm = Math.max(sTop.tf || 12, num(cfg.eaveCapThickMm, 12));
          if (isTopSeg && refPt) {
            if (colConnE === "horizontal") {
              // 平接：上端板顶面与梁下翼缘内皮(顶面)齐平，柱顶严格止于下端板底面 (horizSeamZ - tep)！
              var zBotInE = ch.side === "L" ? num(ch.beamRightBotInZ, z1 - 500) : num(ch.beamLeftBotInZ, z1 - 500);
              horizEpTopZE = zBotInE;
              horizSeamZE = zBotInE - tepColE;
              zTopOut = horizSeamZE - tepColE;
              zTopIn = horizSeamZE - tepColE;
            } else {
              // PKPM 标准竖接（含上外伸与齐平两种模式）：柱顶顺屋面坡线与斜梁上翼缘 0mm 共线平齐（仅局部端板上外伸）
              zTopOut = refPt.z + (xOut - refPt.x) * slopeR;
              zTopIn = refPt.z + (xInTop - refPt.x) * slopeR;
            }
          }

          // 节点域内翼缘折直点（紧贴柱下水平加劲肋/柱侧端板下伸对接段，杜绝 180mm 悬空无肋折角）
          var zKink = null;
          var zBeamBot = ch.side === "L" ? ch.beamRightBotZ : ch.beamLeftBotZ;
          var dEpBotMm = num(cfg.epBotMarginMm, 30);
          var lColExtMm = num(cfg.eaveColExtMm, (cfg.useErectionLug === true) ? 80 : 60);
          if (isTopSeg && colConnE !== "horizontal" && zBeamBot != null) {
            var zKinkTarget = zBeamBot - dEpBotMm - lColExtMm;
            if (zKinkTarget > z0 + 250 && zKinkTarget < zTopIn - 100) {
              zKink = zKinkTarget;
            }
          }

          // 构建外轮廓多边形（严格保证外翼缘两点 X 恒等于 xOut）
          var poly;
          var inFlangePts;
          if (zKink != null && Math.abs(sTop.h - sBot.h) > 5) {
            // 变截面边柱：底→折直点倾斜，折直点→柱顶垂直！
            poly = [
              { x: xOut, z: z0 },
              { x: xOut, z: zTopOut },
              { x: xInTop, z: zTopIn },
              { x: xInTop, z: zKink },
              { x: xInBot, z: z0 }
            ];
            inFlangePts = [
              { x: xInBot - dir * tf, z: z0 },
              { x: xInTop - dir * tf, z: zKink },
              { x: xInTop - dir * tf, z: zTopIn }
            ];
          } else {
            poly = [
              { x: xOut, z: z0 },
              { x: xOut, z: zTopOut },
              { x: xInTop, z: zTopIn },
              { x: xInBot, z: z0 }
            ];
            inFlangePts = [
              { x: xInBot - dir * tf, z: z0 },
              { x: xInTop - dir * tf, z: zTopIn }
            ];
          }

          colSolids[fm.id] = {
            id: fm.id,
            fm: fm,
            isCol: true,
            side: ch.side,
            axisX: ch.axisX,
            outerX: xOut,
            xInBot: xInBot,
            xInTop: xInTop,
            zBot: z0,
            zTopOut: zTopOut,
            zTopIn: zTopIn,
            horizSeamZ: horizSeamZE,
            horizEpTopZ: horizEpTopZE,
            connType: colConnE,
            zKink: zKink,
            secBot: sBot,
            secTop: sTop,
            outerPoly: poly,
            outFlangeInner: [{ x: xOut + dir * tf, z: z0 }, { x: xOut + dir * tf, z: zTopOut }],
            inFlangeInner: inFlangePts,
            midX: 0.5 * (xOut + 0.5 * (xInBot + xInTop)),
            midZ: 0.5 * (z0 + Math.min(zTopOut, zTopIn))
          };
        } else {
          // 中柱：轴线居中对称展宽（逐柱尊重单节点平接/竖接覆写！）
          var ax = ch.axisX;
          var colConnM = ch.connType || eaveConnType;
          var tepColM = (ch.jointMeta && ch.jointMeta.tep) ? ch.jointMeta.tep : 22;
          var xLBot = ax - sBot.h * 0.5, xRBot = ax + sBot.h * 0.5;
          var xLTop = ax - sTop.h * 0.5, xRTop = ax + sTop.h * 0.5;
          var zTopL = z1, zTopR = z1, zTopMid = z1;
          var horizSeamZM = null, horizEpTopZM = null;
          if (isTopSeg) {
            if (ch.isRocker) {
              var zBotR = Math.min(num(ch.beamLeftBotZ, z1 - 450), num(ch.beamRightBotZ, z1 - 450));
              zTopL = zBotR; zTopR = zBotR; zTopMid = zBotR;
            } else if (colConnM === "horizontal") {
              // 中柱平接：梁连续越过中柱顶，上水平端板顶面与梁下翼缘内皮(顶面)齐平，柱顶严格止于下水平端板底面！
              var zBotInM = Math.min(num(ch.beamLeftBotInZ, z1 - 480), num(ch.beamRightBotInZ, z1 - 480));
              horizEpTopZM = zBotInM;
              horizSeamZM = zBotInM - tepColM;
              zTopL = horizSeamZM - tepColM;
              zTopR = horizSeamZM - tepColM;
              zTopMid = horizSeamZM - tepColM;
            } else {
              if (ch.beamLeftRoofPt) { zTopL = ch.beamLeftRoofPt.z + (xLTop - ch.beamLeftRoofPt.x) * num(ch.beamLeftSlope, 0); }
              if (ch.beamRightRoofPt) { zTopR = ch.beamRightRoofPt.z + (xRTop - ch.beamRightRoofPt.x) * num(ch.beamRightSlope, 0); }
              zTopMid = ch.beamLeftRoofPt ? ch.beamLeftRoofPt.z : z1;
            }
          }
          colSolids[fm.id] = {
            id: fm.id,
            fm: fm,
            isCol: true,
            side: "M",
            axisX: ax,
            outerX: ax,
            xLBot: xLBot, xRBot: xRBot,
            xLTop: xLTop, xRTop: xRTop,
            zBot: z0,
            zTopOut: zTopMid,
            zTopIn: zTopMid,
            horizSeamZ: horizSeamZM,
            horizEpTopZ: horizEpTopZM,
            connType: colConnM,
            secBot: sBot,
            secTop: sTop,
            outerPoly: (ch.isRocker || colConnM === "horizontal") ? [
              { x: xLBot, z: z0 }, { x: xLTop, z: zTopL }, { x: xRTop, z: zTopR }, { x: xRBot, z: z0 }
            ] : [
              { x: xLBot, z: z0 }, { x: xLTop, z: zTopL }, { x: ax, z: zTopMid }, { x: xRTop, z: zTopR }, { x: xRBot, z: z0 }
            ],
            outFlangeInner: [{ x: xLBot + tf, z: z0 }, { x: xLTop + tf, z: zTopL }],
            inFlangeInner: [{ x: xRBot - tf, z: z0 }, { x: xRTop - tf, z: zTopR }],
            midX: ax,
            midZ: 0.5 * (z0 + zTopMid)
          };
        }
      });
    });

    // 5. 自动分配工程构件编号（GZ-1 边柱 / ZZ-1 中柱 / GL-1 斜梁）
    var memberTags = {};
    var gzSig = {}, zzSig = {}, glSig = {};
    var gzN = 0, zzN = 0, glN = 0;

    (topo.members || []).forEach(function (fm) {
      var sig = Math.min(fm.secA.h, fm.secB.h) + "-" + Math.max(fm.secA.h, fm.secB.h) + "x" + fm.secA.b + "x" + fm.secA.tw + "x" + fm.secA.tf;
      if (fm.isCol) {
        if (fm.edgeSide === "M") {
          if (!zzSig[sig]) { zzN++; zzSig[sig] = "ZZ-" + zzN; }
          memberTags[fm.id] = zzSig[sig];
        } else {
          if (!gzSig[sig]) { gzN++; gzSig[sig] = "GZ-" + gzN; }
          memberTags[fm.id] = gzSig[sig];
        }
      } else {
        var rSig = sig + "_" + Math.round(fm.L * 10);
        if (!glSig[rSig]) { glN++; glSig[rSig] = "GL-" + glN; }
        memberTags[fm.id] = glSig[rSig];
      }
    });

    // 6. 提取屋脊与关键标高点（用于立面图精准标高标注，屋脊标高归位屋脊轴线正上方！）
    var elevRefZ = isFinite(Number(topo.refZ)) ? Number(topo.refZ) : num(topo.minZ, 0);
    var ridgePts = [];
    (topo.joints || []).forEach(function (j) {
      if (j.kind === "J-R") {
        var rElev = j.z - elevRefZ;
        ridgePts.push({ x: j.x * 1000, z: j.z * 1000, label: (Math.abs(rElev) < 0.0005 ? "±0.000" : ((rElev > 0 ? "+" : "") + rElev.toFixed(3))) });
      }
    });

    // 提取分段水平投影点（用于屋面上方分段水平尺寸链）
    var segXs = [];
    normRafters.forEach(function (nr) {
      [nr.pL.x, nr.pR.x].forEach(function (xv) {
        if (!segXs.some(function (q) { return Math.abs(q - xv) < 15; })) { segXs.push(xv); }
      });
    });
    segXs.sort(function (a, b) { return a - b; });

    return {
      colAlignMode: colAlignMode,
      colOuterOffset: colOuterOffset,
      eaveCapMode: eaveCapMode,
      eaveConnType: eaveConnType,
      archColXListMm: archColXListMm,
      colChains: colChainsByAxis,
      roofSlopes: roofSlopes,
      colSolids: colSolids,
      rafterSolids: rafterSolids,
      nodeGeoms: nodeGeoms,
      memberTags: memberTags,
      ridgePts: ridgePts,
      segXs: segXs,
      minXMm: minXMm,
      maxXMm: maxXMm,
      minZMm: minZMm,
      pointToLineDist: pointToLineDist
    };
  }

  var api = {
    resolvePortalFrameGeometry: resolvePortalFrameGeometry,
    intersectLines: intersectLines,
    pointToLineDist: pointToLineDist
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FramePortalGeom = api;
})(typeof window !== "undefined" ? window : globalThis);
