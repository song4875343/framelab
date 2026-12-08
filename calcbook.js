/* FrameLab 专业图文详细计算书模块（YJK / 理正送审级排版 + 矢量 SVG + 交互式微调反算）
 * 零外部依赖（可选联动 FrameColumnPMM / FrameSteelToolbox 渲染柱 PMM 与钢构件专业图）。
 * 暴露：window.FrameCalcBook / module.exports
 *   - renderHtml(m, r, opts)        生成完整详细计算书 HTML（含内嵌 SVG 与微调控件）
 *   - bindInteractions(root, cb)    绑定微调控件事件（改类型/环境/抗震/实配钢筋即刻回调反算）
 *   - drawMemberEnvelopeSVG(r, lt)  全杆件内力包络与三区段控制点 SVG
 *   - drawBeamSectionSVG(z, g, rb, lt) 单截面配筋与受压区详图 SVG
 */
(function (global) {
  "use strict";

  function fx(v, d) {
    return (v != null && isFinite(v)) ? Number(v).toFixed(d == null ? 2 : d) : "—";
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function palette(isLight) {
    if (isLight) {
      return {
        bg: "#ffffff", card: "#f6f8fc", border: "#cbd5e6",
        text: "#1e293b", muted: "#5a6b88", dim: "#475569", accent: "#0b7fa8", neutral: "#64748b",
        zoneL: "rgba(11,127,168,0.07)", zoneM: "rgba(34,153,84,0.06)", zoneR: "rgba(11,127,168,0.07)",
        mPos: "#2563eb", mPosFill: "rgba(37,99,235,0.16)",
        mNeg: "#dc2626", mNegFill: "rgba(220,38,38,0.14)",
        momentStroke: "#2563eb", momentFill: "rgba(37,99,235,0.14)",
        vCol: "#0891b2", vFill: "rgba(8,145,178,0.15)",
        conc: "#eef2f8", concFill: "#eef2f8", concStroke: "#334155",
        compFill: "rgba(234,88,12,0.18)", compStroke: "#ea580c",
        rebarMain: "#dc2626", rebarComp: "#2563eb", stirrup: "#0f766e",
        ok: "#15803d", fail: "#dc2626", warn: "#b45309", grid: "#dbe3f0"
      };
    }
    return {
      bg: "#262c3e", card: "#2f364c", border: "#485270",
      text: "#edf0f7", muted: "#9aa5c2", dim: "#9aa5c2", accent: "#e5b567", neutral: "#94a3b8",
      zoneL: "rgba(229,181,103,0.08)", zoneM: "rgba(99,224,106,0.06)", zoneR: "rgba(229,181,103,0.08)",
      mPos: "#60a5fa", mPosFill: "rgba(96,165,250,0.20)",
      mNeg: "#f87171", mNegFill: "rgba(248,113,113,0.20)",
      momentStroke: "#60a5fa", momentFill: "rgba(96,165,250,0.18)",
      vCol: "#38bdf8", vFill: "rgba(56,189,248,0.18)",
      conc: "#374059", concFill: "#374059", concStroke: "#cbd5e1",
      compFill: "rgba(251,146,60,0.22)", compStroke: "#fb923c",
      rebarMain: "#ff6b6b", rebarComp: "#60a5fa", stirrup: "#34d399",
      ok: "#4ade80", fail: "#ff6b6b", warn: "#fbbf24", grid: "#3d4662"
    };
  }

  function badge(ok, textOk, textFail) {
    return ok
      ? '<span class="cb-badge ok">' + esc(textOk || "✔ 满足") + '</span>'
      : '<span class="cb-badge fail">' + esc(textFail || "✘ 不满足") + '</span>';
  }

  function eqStep(title, clause, lines) {
    var h = '<div class="cb-step">';
    h += '<div class="cb-step-head"><span class="cb-step-title">' + esc(title) + '</span>';
    if (clause) { h += '<span class="cb-clause">' + esc(clause) + '</span>'; }
    h += '</div>';
    h += '<div class="cb-step-body">' + lines.map(function (ln) { return '<div class="cb-eq">' + ln + '</div>'; }).join("") + '</div>';
    h += '</div>';
    return h;
  }

  /* ==================== 1. 全杆件内力包络与三区段控制点 SVG ==================== */

  function drawMemberEnvelopeSVG(r, isLight) {
    var pal = palette(isLight);
    var W = 680, H = 268;
    var padL = 56, padR = 26, plotW = W - padL - padR;
    var L = Math.max(r.L || 4, 1e-6);
    var stations = (r.profile && r.profile.stations && r.profile.stations.length >= 2) ? r.profile.stations : null;

    // 若没有多工况 profile，按三区段兜底构造简单折线
    var pts = [];
    if (stations) {
      pts = stations.map(function (st) {
        return {
          x: st.x, ratio: st.ratio,
          Mmax: st.env.Mmax, Mmin: st.env.Mmin,
          Vpos: st.env.Vpos, Vneg: st.env.Vneg, Vmax: st.env.Vmax,
          Nmin: st.env.Nmin, Nmax: st.env.Nmax
        };
      });
    } else {
      var z3 = r.zones || [];
      [0, 0.5, 1.0].forEach(function (rt, i) {
        var z = z3[i];
        var mPos = (z && z.bot) ? z.bot.Md : (z && z.Mx ? z.Mx : (z && z.M ? z.M : 0));
        var mNeg = (z && z.top) ? -z.top.Md : 0;
        var vVal = (z && z.shear) ? (z.shear.Vd != null ? z.shear.Vd : (z.shear.Vx || 0)) : (z ? (z.V || 0) : 0);
        pts.push({ x: rt * L, ratio: rt, Mmax: mPos, Mmin: mNeg, Vpos: vVal, Vneg: -vVal, Vmax: vVal, Nmin: 0, Nmax: 0 });
      });
    }

    var sx = function (x) { return padL + clamp(x / L, 0, 1) * plotW; };
    var x25 = sx(0.25 * L), x75 = sx(0.75 * L);

    // 上图：弯矩包络 M(x)（y1=28..126，基准 yM0=77；按国内习惯：负弯矩向上，正弯矩向下）
    var yMTop = 26, yMBot = 128, yM0 = 77, halfM = 40;
    var maxM = 1e-6;
    pts.forEach(function (p) { maxM = Math.max(maxM, Math.abs(p.Mmax), Math.abs(p.Mmin)); });
    var syM = function (mVal) { return yM0 + (mVal / maxM) * halfM; }; // mVal>0(下受拉)画在下侧, mVal<0(上受拉)画在上侧

    // 下图：剪力包络 V(x)（y2=156..236，基准 yV0=196）
    var yVTop = 154, yVBot = 238, yV0 = 196, halfV = 32;
    var maxV = 1e-6;
    pts.forEach(function (p) { maxV = Math.max(maxV, Math.abs(p.Vpos), Math.abs(p.Vneg), Math.abs(p.Vmax)); });
    var syV = function (vVal) { return yV0 - (vVal / maxV) * halfV; };

    var s = '<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="' + pal.bg + '" stroke="' + pal.border + '" stroke-width="1"/>';

    // 三区段浅色底纹与分割虚线（方案 A：[0,0.25L] / [0.25L,0.75L] / [0.75L,L]）
    var zLabels = (r.kind === "col" || r.kind === "brace")
      ? ["柱底区 [0, 0.25L]", "柱中区 [0.25L, 0.75L]", "柱顶区 [0.75L, L]"]
      : ["左支座区 [0, 0.25L]", "跨中区 [0.25L, 0.75L]", "右支座区 [0.75L, L]"];
    s += '<rect x="' + padL + '" y="20" width="' + (x25 - padL).toFixed(1) + '" height="222" fill="' + pal.zoneL + '"/>';
    s += '<rect x="' + x25.toFixed(1) + '" y="20" width="' + (x75 - x25).toFixed(1) + '" height="222" fill="' + pal.zoneM + '"/>';
    s += '<rect x="' + x75.toFixed(1) + '" y="20" width="' + (padL + plotW - x75).toFixed(1) + '" height="222" fill="' + pal.zoneR + '"/>';
    s += '<line x1="' + x25.toFixed(1) + '" y1="20" x2="' + x25.toFixed(1) + '" y2="242" stroke="' + pal.border + '" stroke-dasharray="4,3" stroke-width="1"/>';
    s += '<line x1="' + x75.toFixed(1) + '" y1="20" x2="' + x75.toFixed(1) + '" y2="242" stroke="' + pal.border + '" stroke-dasharray="4,3" stroke-width="1"/>';

    // 区段标题
    s += '<text x="' + ((padL + x25) / 2).toFixed(1) + '" y="14" text-anchor="middle" fill="' + pal.muted + '" font-size="10" font-weight="600">' + zLabels[0] + '</text>';
    s += '<text x="' + ((x25 + x75) / 2).toFixed(1) + '" y="14" text-anchor="middle" fill="' + pal.muted + '" font-size="10" font-weight="600">' + zLabels[1] + '</text>';
    s += '<text x="' + ((x75 + padL + plotW) / 2).toFixed(1) + '" y="14" text-anchor="middle" fill="' + pal.muted + '" font-size="10" font-weight="600">' + zLabels[2] + '</text>';

    // 基准轴线
    s += '<line x1="' + padL + '" y1="' + yM0 + '" x2="' + (padL + plotW) + '" y2="' + yM0 + '" stroke="' + pal.concStroke + '" stroke-width="1.3"/>';
    s += '<line x1="' + padL + '" y1="' + yV0 + '" x2="' + (padL + plotW) + '" y2="' + yV0 + '" stroke="' + pal.concStroke + '" stroke-width="1.3"/>';
    s += '<text x="' + (padL - 8) + '" y="' + (yM0 - 12) + '" text-anchor="end" fill="' + pal.mNeg + '" font-size="9.5" font-weight="600">M- (上拉)</text>';
    s += '<text x="' + (padL - 8) + '" y="' + (yM0 + 4) + '" text-anchor="end" fill="' + pal.text + '" font-size="9.5" font-weight="700">弯矩 M</text>';
    s += '<text x="' + (padL - 8) + '" y="' + (yM0 + 18) + '" text-anchor="end" fill="' + pal.mPos + '" font-size="9.5" font-weight="600">M+ (下拉)</text>';
    s += '<text x="' + (padL - 8) + '" y="' + (yV0 + 4) + '" text-anchor="end" fill="' + pal.vCol + '" font-size="9.5" font-weight="700">剪力 V</text>';

    // 绘制 Mmin (负弯矩上包络) 与 Mmax (正弯矩下包络) 填充和折线
    var polyNeg = [], polyPos = [], lineNeg = [], linePos = [];
    polyNeg.push(sx(pts[0].x).toFixed(1) + "," + yM0);
    polyPos.push(sx(pts[0].x).toFixed(1) + "," + yM0);
    pts.forEach(function (p) {
      var px = sx(p.x).toFixed(1);
      var yn = syM(Math.min(0, p.Mmin)).toFixed(1);
      var yp = syM(Math.max(0, p.Mmax)).toFixed(1);
      polyNeg.push(px + "," + yn); lineNeg.push(px + "," + yn);
      polyPos.push(px + "," + yp); linePos.push(px + "," + yp);
    });
    polyNeg.push(sx(pts[pts.length - 1].x).toFixed(1) + "," + yM0);
    polyPos.push(sx(pts[pts.length - 1].x).toFixed(1) + "," + yM0);
    s += '<polygon points="' + polyNeg.join(" ") + '" fill="' + pal.mNegFill + '"/>';
    s += '<polygon points="' + polyPos.join(" ") + '" fill="' + pal.mPosFill + '"/>';
    s += '<polyline points="' + lineNeg.join(" ") + '" fill="none" stroke="' + pal.mNeg + '" stroke-width="1.8"/>';
    s += '<polyline points="' + linePos.join(" ") + '" fill="none" stroke="' + pal.mPos + '" stroke-width="1.8"/>';

    // 绘制剪力包络 Vpos / Vneg
    var polyV = [], lineVp = [], lineVn = [];
    pts.forEach(function (p) {
      var px = sx(p.x).toFixed(1);
      lineVp.push(px + "," + syV(p.Vpos).toFixed(1));
    });
    for (var vi = pts.length - 1; vi >= 0; vi--) {
      var p2 = pts[vi];
      lineVn.push(sx(p2.x).toFixed(1) + "," + syV(p2.Vneg).toFixed(1));
    }
    polyV = lineVp.concat(lineVn);
    s += '<polygon points="' + polyV.join(" ") + '" fill="' + pal.vFill + '"/>';
    s += '<polyline points="' + lineVp.join(" ") + '" fill="none" stroke="' + pal.vCol + '" stroke-width="1.6"/>';
    s += '<polyline points="' + lineVn.reverse().join(" ") + '" fill="none" stroke="' + pal.vCol + '" stroke-width="1.6"/>';

    // 标出三个区段提取到的控制极值点
    (r.zones || []).forEach(function (z) {
      if (r.type === "conc" && r.kind === "beam" && z.forces) {
        if (z.top.Md > 1e-3) {
          var xt = sx(z.forces.top.x), yt = syM(-z.top.Md);
          s += '<circle cx="' + xt.toFixed(1) + '" cy="' + yt.toFixed(1) + '" r="3.6" fill="' + pal.mNeg + '" stroke="' + pal.bg + '" stroke-width="1"/>';
          var ancT = xt < padL + 42 ? "start" : (xt > padL + plotW - 42 ? "end" : "middle");
          s += '<text x="' + xt.toFixed(1) + '" y="' + Math.max(yMTop + 4, yt - 6).toFixed(1) + '" text-anchor="' + ancT + '" fill="' + pal.mNeg + '" font-size="9.2" font-weight="700">-' + fx(z.top.Md, 1) + '</text>';
        }
        if (z.bot.Md > 1e-3) {
          var xb = sx(z.forces.bot.x), yb = syM(z.bot.Md);
          s += '<circle cx="' + xb.toFixed(1) + '" cy="' + yb.toFixed(1) + '" r="3.6" fill="' + pal.mPos + '" stroke="' + pal.bg + '" stroke-width="1"/>';
          var ancB = xb < padL + 42 ? "start" : (xb > padL + plotW - 42 ? "end" : "middle");
          s += '<text x="' + xb.toFixed(1) + '" y="' + Math.min(yMBot + 10, yb + 12).toFixed(1) + '" text-anchor="' + ancB + '" fill="' + pal.mPos + '" font-size="9.2" font-weight="700">+' + fx(z.bot.Md, 1) + '</text>';
        }
        if (z.shear.Vd > 1e-3) {
          var xv = sx(z.forces.shear.x), yv = syV(z.forces.shear.Vsign >= 0 ? z.shear.Vd : -z.shear.Vd);
          s += '<circle cx="' + xv.toFixed(1) + '" cy="' + yv.toFixed(1) + '" r="3.3" fill="' + pal.vCol + '" stroke="' + pal.bg + '" stroke-width="1"/>';
          var ancV = xv < padL + 42 ? "start" : (xv > padL + plotW - 42 ? "end" : "middle");
          var yvTxt = z.forces.shear.Vsign >= 0 ? Math.max(yVTop + 8, yv - 6) : Math.min(yVBot + 4, yv + 12);
          s += '<text x="' + xv.toFixed(1) + '" y="' + yvTxt.toFixed(1) + '" text-anchor="' + ancV + '" fill="' + pal.vCol + '" font-size="9" font-weight="700">' + fx(z.shear.Vd, 1) + '</text>';
        }
      } else if (z.forces && z.forces.ctrl) {
        var xc = sx(z.forces.ctrl.x), mVal = z.Mx != null ? z.Mx : (z.M || 0);
        if (mVal > 1e-3) {
          var yc = syM(mVal);
          s += '<circle cx="' + xc.toFixed(1) + '" cy="' + yc.toFixed(1) + '" r="3.6" fill="' + pal.mPos + '" stroke="' + pal.bg + '" stroke-width="1"/>';
          var ancC = xc < padL + 42 ? "start" : (xc > padL + plotW - 42 ? "end" : "middle");
          s += '<text x="' + xc.toFixed(1) + '" y="' + Math.min(yMBot + 10, yc + 12).toFixed(1) + '" text-anchor="' + ancC + '" fill="' + pal.mPos + '" font-size="9.2" font-weight="700">' + fx(mVal, 1) + '</text>';
        }
      }
    });

    // 底部坐标轴标尺
    [0, 0.25, 0.5, 0.75, 1.0].forEach(function (rt) {
      var xx = sx(rt * L);
      s += '<line x1="' + xx.toFixed(1) + '" y1="242" x2="' + xx.toFixed(1) + '" y2="247" stroke="' + pal.muted + '" stroke-width="1"/>';
      s += '<text x="' + xx.toFixed(1) + '" y="259" text-anchor="middle" fill="' + pal.muted + '" font-size="9.2">x=' + fx(rt * L, 2) + 'm</text>';
    });
    s += '<text x="' + (padL - 4) + '" y="14" text-anchor="end" fill="' + pal.muted + '" font-size="8.6">kN·m / kN</text>';
    s += '</svg>';
    return s;
  }

  /* ==================== 2. 梁单截面配筋与受压区详图 SVG ==================== */

  function drawBeamSectionSVG(z, geom, rb, isLight) {
    var pal = palette(isLight);
    var W = 236, H = 196;
    var b = geom.b, h = geom.h, c = geom.c;
    var maxW = 92, maxH = 128;
    var sc = Math.min(maxW / Math.max(b, 100), maxH / Math.max(h, 150));
    var bw = b * sc, bh = h * sc;
    var bx = 46 + (maxW - bw) / 2;
    var by = 28 + (maxH - bh) / 2;

    var s = '<svg class="cb-svg cb-sec-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="' + pal.bg + '" stroke="' + pal.border + '" stroke-width="1"/>';
    s += '<text x="10" y="16" fill="' + pal.text + '" font-size="10.2" font-weight="700">' + esc(z.name) + ' 截面配筋详图</text>';

    // 混凝土截面外框
    s += '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + pal.conc + '" stroke="' + pal.concStroke + '" stroke-width="1.6"/>';

    // 主导弯矩受压区阴影（负弯矩主导→下部受压；正弯矩主导→上部受压）
    var domTop = z.top.Md >= z.bot.Md && z.top.Md > 1e-3;
    var domBot = z.bot.Md > z.top.Md && z.bot.Md > 1e-3;
    var xComp = domTop ? z.top.xReal : (domBot ? z.bot.xReal : 0);
    if (xComp > 1) {
      var xh = Math.min(bh * 0.65, xComp * sc);
      var cy0 = domTop ? (by + bh - xh) : by;
      s += '<rect x="' + (bx + 1).toFixed(1) + '" y="' + cy0.toFixed(1) + '" width="' + Math.max(2, bw - 2).toFixed(1) + '" height="' + xh.toFixed(1) + '" fill="' + pal.compFill + '"/>';
      var naY = domTop ? (by + bh - xh) : (by + xh);
      s += '<line x1="' + (bx - 6).toFixed(1) + '" y1="' + naY.toFixed(1) + '" x2="' + (bx + bw + 6).toFixed(1) + '" y2="' + naY.toFixed(1) + '" stroke="' + pal.compStroke + '" stroke-dasharray="3,2" stroke-width="1.2"/>';
      s += '<text x="' + (bx + bw + 8).toFixed(1) + '" y="' + (naY + 3).toFixed(1) + '" fill="' + pal.compStroke + '" font-size="8.6" font-weight="600">x=' + fx(xComp, 0) + '</text>';
    }

    // 箍筋内框
    var pad = clamp((c + z.shear.stir.d / 2) * sc, 5, Math.min(bw, bh) * 0.22);
    s += '<rect x="' + (bx + pad).toFixed(1) + '" y="' + (by + pad).toFixed(1) + '" width="' + Math.max(6, bw - 2 * pad).toFixed(1) + '" height="' + Math.max(6, bh - 2 * pad).toFixed(1) + '" rx="3" fill="none" stroke="' + pal.stirrup + '" stroke-width="1.4"/>';
    if (z.shear.stir.legs >= 4 && bw - 2 * pad > 20) {
      var lx1 = bx + pad + (bw - 2 * pad) / 3, lx2 = bx + pad + (bw - 2 * pad) * 2 / 3;
      s += '<line x1="' + lx1.toFixed(1) + '" y1="' + (by + pad).toFixed(1) + '" x2="' + lx1.toFixed(1) + '" y2="' + (by + bh - pad).toFixed(1) + '" stroke="' + pal.stirrup + '" stroke-width="0.9" stroke-dasharray="2,2"/>';
      s += '<line x1="' + lx2.toFixed(1) + '" y1="' + (by + pad).toFixed(1) + '" x2="' + lx2.toFixed(1) + '" y2="' + (by + bh - pad).toFixed(1) + '" stroke="' + pal.stirrup + '" stroke-width="0.9" stroke-dasharray="2,2"/>';
    }

    // 绘制上下部纵筋（支持单排 / 双排）
    function drawRows(bar, isTop, col) {
      var rows = bar.rows || [bar.n];
      var rBar = clamp(bar.d * sc * 0.52, 2.5, 4.4);
      var xL = bx + pad + rBar + 1, xR = bx + bw - pad - rBar - 1;
      rows.forEach(function (cnt, ri) {
        var dyRow = pad + rBar + 1.5 + ri * (rBar * 2.5 + 2.5);
        var py = isTop ? (by + dyRow) : (by + bh - dyRow);
        for (var k = 0; k < cnt; k++) {
          var px = cnt === 1 ? (xL + xR) / 2 : (xL + (xR - xL) * k / (cnt - 1));
          s += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="' + rBar.toFixed(1) + '" fill="' + col + '" stroke="' + pal.bg + '" stroke-width="0.6"/>';
        }
      });
    }
    drawRows(z.top.bar, true, domTop ? pal.rebarMain : pal.rebarComp);
    drawRows(z.bot.bar, false, domBot ? pal.rebarMain : pal.rebarComp);

    // 几何尺寸标注 b × h
    s += '<text x="' + (bx - 6).toFixed(1) + '" y="' + (by + bh / 2 + 3).toFixed(1) + '" text-anchor="end" fill="' + pal.text + '" font-size="9.5" font-weight="600">h=' + fx(h, 0) + '</text>';
    s += '<text x="' + (bx + bw / 2).toFixed(1) + '" y="' + (by + bh + 13).toFixed(1) + '" text-anchor="middle" fill="' + pal.text + '" font-size="9.5" font-weight="600">b=' + fx(b, 0) + '</text>';

    // 右侧钢筋标注
    var rx = bx + bw + 10;
    s += '<text x="' + rx.toFixed(1) + '" y="' + (by + 11).toFixed(1) + '" fill="' + (domTop ? pal.rebarMain : pal.rebarComp) + '" font-size="9.2" font-weight="700">上 ' + esc(z.top.bar.text) + '</text>';
    s += '<text x="' + rx.toFixed(1) + '" y="' + (by + 23).toFixed(1) + '" fill="' + pal.muted + '" font-size="8.2">As=' + fx(z.top.bar.area, 0) + 'mm²</text>';
    s += '<text x="' + rx.toFixed(1) + '" y="' + (by + bh - 12).toFixed(1) + '" fill="' + (domBot ? pal.rebarMain : pal.rebarComp) + '" font-size="9.2" font-weight="700">下 ' + esc(z.bot.bar.text) + '</text>';
    s += '<text x="' + rx.toFixed(1) + '" y="' + (by + bh).toFixed(1) + '" fill="' + pal.muted + '" font-size="8.2">As=' + fx(z.bot.bar.area, 0) + 'mm²</text>';

    // 底部箍筋与状态摘要
    s += '<text x="10" y="186" fill="' + pal.stirrup + '" font-size="9" font-weight="600">箍筋 ' + esc(z.shear.stir.text) + '  |  c=' + fx(c, 0) + 'mm</text>';
    s += '</svg>';
    return s;
  }

  /* ==================== 3. 顶部控制栏与工程抬头 ==================== */

  function renderTopToolbar(m, r, opts) {
    var mode = (opts && opts.detailMode) || "detail";
    var cls = r.cls || { kind: r.kind, autoKind: r.kind, manual: false, angleDeg: 0, label: r.kind === "col" ? "柱" : "梁", autoLabel: r.kind === "col" ? "柱" : "梁" };
    var manualVal = cls.manual ? cls.kind : "auto";
    var envId = (r.env && r.env.id) || "1";
    var seismicId = (r.seismic && r.seismic.id) || "none";
    var l0Fac = r.l0Factor || 1.0;

    var h = '<div class="cb-toolbar cb-no-print">';
    h += '<label class="cb-ctl">构件类型<select data-cb-act="kind">';
    h += '<option value="auto"' + (manualVal === "auto" ? " selected" : "") + '>自动识别 (' + esc(cls.autoLabel) + ', ' + fx(cls.angleDeg, 0) + '°)</option>';
    h += '<option value="beam"' + (manualVal === "beam" ? " selected" : "") + '>手动指定：梁</option>';
    h += '<option value="col"' + (manualVal === "col" ? " selected" : "") + '>手动指定：柱</option>';
    h += '<option value="brace"' + (manualVal === "brace" ? " selected" : "") + '>手动指定：斜撑</option>';
    h += '</select></label>';

    if (r.type === "conc" && r.kind === "beam") {
      h += '<label class="cb-ctl">环境类别<select data-cb-act="env">';
      [["1", "一类 (c=20, w≤0.30)"], ["2a", "二a类 (c=25, w≤0.20)"], ["2b", "二b类 (c=35, w≤0.20)"], ["3a", "三a类 (c=40, w≤0.20)"]].forEach(function (it) {
        h += '<option value="' + it[0] + '"' + (envId === it[0] ? " selected" : "") + '>' + it[1] + '</option>';
      });
      h += '</select></label>';
    } else if (r.type === "conc" && (r.kind === "col" || r.kind === "brace")) {
      h += '<label class="cb-ctl">抗震等级<select data-cb-act="seismic">';
      [["none", "非抗震 (μ≤1.00)"], ["g4", "四级 (μ≤0.90)"], ["g3", "三级 (μ≤0.85)"], ["g2", "二级 (μ≤0.75)"], ["g1", "一级 (μ≤0.65)"]].forEach(function (it) {
        h += '<option value="' + it[0] + '"' + (seismicId === it[0] ? " selected" : "") + '>' + it[1] + '</option>';
      });
      h += '</select></label>';
      h += '<label class="cb-ctl">计算长度系数 l0/L<input type="number" data-cb-act="l0Factor" min="0.5" max="3.0" step="0.05" value="' + fx(l0Fac, 2) + '" style="width:58px"/></label>';
    }

    h += '<div class="cb-seg">';
    h += '<button type="button" data-cb-mode="detail"' + (mode === "detail" ? ' class="active"' : "") + '>详细公式</button>';
    h += '<button type="button" data-cb-mode="simple"' + (mode === "simple" ? ' class="active"' : "") + '>简明汇总</button>';
    h += '</div>';

    if (r.type === "conc") {
      h += '<button type="button" class="cb-btn-reset" data-cb-act="reset">重置自动选筋</button>';
    }
    h += '</div>';
    return h;
  }

  function renderHeaderCard(m, r) {
    var cls = r.cls || { label: r.kind === "col" ? "柱" : "梁", manual: false, angleDeg: 0 };
    var secTxt = "—";
    if (r.sec) {
      if (r.sec.type === "rect") { secTxt = "矩形 " + fx(r.sec.b * 1000, 0) + " × " + fx(r.sec.h * 1000, 0) + " mm"; }
      else if (r.sec.type === "circle") { secTxt = "圆形 D=" + fx(r.sec.d * 1000, 0) + " mm"; }
      else if (r.sec.type === "I") { secTxt = "H/工字形 " + fx(r.sec.h * 1000, 0) + "×" + fx(r.sec.b * 1000, 0) + "×" + fx(r.sec.tw * 1000, 1) + "×" + fx(r.sec.tf * 1000, 1) + " mm"; }
    }
    var h = '<div class="cb-header-card ' + (r.ok ? "ok" : "fail") + '">';
    h += '<div class="cb-hc-top">';
    h += '<div><div class="cb-hc-title">构件 M' + m.id + '（' + esc(cls.label) + '）结构设计详细计算书</div>';
    h += '<div class="cb-hc-sub">节点 N' + m.a + ' → N' + m.b + ' · 杆长 L = ' + fx(r.L, 3) + ' m · 轴线倾角 ' + fx(cls.angleDeg, 1) + '°（' + (cls.manual ? "手动指定" : "自动识别") + '）</div></div>';
    h += '<div class="cb-hc-status">' + badge(r.ok, "✔ 综合验算通过", "✘ 存在不满足项") + '</div>';
    h += '</div>';

    h += '<div class="cb-kv-grid">';
    h += '<div><span>设计规范</span><b>' + esc(r.type === "steel" ? r.codeSteel : r.codeConc) + '</b></div>';
    h += '<div><span>截面尺寸</span><b>' + esc(secTxt) + '</b></div>';
    if (r.type === "conc") {
      h += '<div><span>混凝土</span><b>' + esc(r.mat) + ' (fc=' + r.cc.fc + ', ft=' + r.cc.ft + ' MPa)</b></div>';
      h += '<div><span>受力纵筋</span><b>' + esc(r.grade) + ' (fy=' + r.rb.fy + ', Es=' + (r.rb.Es / 1000) + 'GPa)</b></div>';
      h += '<div><span>保护层 / 环境</span><b>c=' + fx(r.geom.c, 0) + 'mm · ' + esc(r.env.label) + '</b></div>';
      h += '<div><span>分区包络方式</span><b>三区段 [0,0.25L] / [0.25L,0.75L] / [0.75L,L]</b></div>';
    } else {
      h += '<div><span>钢材牌号</span><b>' + esc(r.mat) + ' (f=' + fx(r.allow, 0) + ' MPa)</b></div>';
      h += '<div><span>三区段应力比</span><b>η = ' + esc(r.yjkEta) + '</b></div>';
    }
    h += '</div></div>';
    return h;
  }

  /* ==================== 4. 梁详细计算书（三截面独立成章 + 微调反算） ==================== */

  function renderBeamZoneEditor(z) {
    var dias = [12, 14, 16, 18, 20, 22, 25, 28, 32];
    var counts = [2, 3, 4, 5, 6, 7, 8, 9, 10];
    var sDias = [6, 8, 10, 12];
    var sGaps = [100, 120, 150, 200];
    function optsNum(arr, val, prefix, suffix) {
      return arr.map(function (v) {
        return '<option value="' + v + '"' + (v === val ? " selected" : "") + '>' + (prefix || "") + v + (suffix || "") + '</option>';
      }).join("");
    }
    var zk = z.key;
    var h = '<div class="cb-tuner cb-no-print">';
    h += '<span class="cb-tuner-lbl">实配微调</span>';
    h += '<span class="cb-tuner-grp">上筋 <select data-cb-zone="' + zk + '" data-cb-field="topN">' + optsNum(counts, z.top.bar.n, "", "根") + '</select>'
       + '<select data-cb-zone="' + zk + '" data-cb-field="topD">' + optsNum(dias, z.top.bar.d, z.top.bar.tag) + '</select></span>';
    h += '<span class="cb-tuner-grp">下筋 <select data-cb-zone="' + zk + '" data-cb-field="botN">' + optsNum(counts, z.bot.bar.n, "", "根") + '</select>'
       + '<select data-cb-zone="' + zk + '" data-cb-field="botD">' + optsNum(dias, z.bot.bar.d, z.bot.bar.tag) + '</select></span>';
    h += '<span class="cb-tuner-grp">箍筋 <select data-cb-zone="' + zk + '" data-cb-field="stirLegs">' + optsNum([2, 4], z.shear.stir.legs, "", "肢") + '</select>'
       + '<select data-cb-zone="' + zk + '" data-cb-field="stirD">' + optsNum(sDias, z.shear.stir.d, "φ") + '</select>'
       + '<select data-cb-zone="' + zk + '" data-cb-field="stirS">' + optsNum(sGaps, z.shear.stir.s, "@") + '</select></span>';
    h += '</div>';
    return h;
  }

  function renderBeamFlexSteps(sideLabel, side, forceInfo, geom, cc, rb, isDetail) {
    var lines = [];
    var b = geom.b, h = geom.h;
    var sideCn = sideLabel === "top" ? "上部受拉（抗负弯矩 M⁻）" : "下部受拉（抗正弯矩 M⁺）";
    lines.push('控制内力：<b>|Md| = ' + fx(side.Md, 2) + ' kN·m</b>（控制位置 x = ' + fx(forceInfo.x, 2) + ' m，组合：' + esc(forceInfo.comboName || "—") + '）');
    if (side.Md <= 1e-4) {
      lines.push('该侧控制弯矩为 0，按规范最小配筋率构造控制：<code>ρmin = max(' + fx(side.rhoMin * 100, 2) + '%)</code> → <code>As,min = ρmin·b·h = ' + fx(side.rhoMin * 100, 3) + '% × ' + fx(b, 0) + ' × ' + fx(h, 0) + ' = <b>' + fx(side.asMin, 1) + ' mm²</b></code>');
    } else if (isDetail) {
      lines.push('截面参数：<code>b = ' + fx(b, 0) + ' mm</code>，<code>h = ' + fx(h, 0) + ' mm</code>，<code>as = ' + fx(side.asDist, 1) + ' mm</code> → <code>h0 = h - as = <b>' + fx(side.h0, 1) + ' mm</b></code>；<code>α1 = ' + fx(side.a1, 2) + '</code>，<code>ξb = ' + fx(side.xib, 3) + '</code>，<code>αs,max = ' + fx(side.alphaSmax, 3) + '</code>');
      lines.push('受弯系数：<code>αs = |Md| / (α1·fc·b·h0²) = (' + fx(side.Md, 2) + '×10⁶) / (' + fx(side.a1, 2) + '×' + cc.fc + '×' + fx(b, 0) + '×' + fx(side.h0, 1) + '²) = <b>' + fx(side.alphaS, 4) + '</b></code>');
      if (!side.isDouble) {
        lines.push('单筋判别：<code>αs = ' + fx(side.alphaS, 4) + ' ≤ αs,max = ' + fx(side.alphaSmax, 3) + '</code> → <b>单筋矩形截面</b>');
        lines.push('受压区高度：<code>ξ = 1 - √(1 - 2αs) = ' + fx(side.xi, 4) + '</code> → <code>x = ξ·h0 = <b>' + fx(side.x, 1) + ' mm</b> ≤ ξb·h0 = ' + fx(side.xib * side.h0, 1) + ' mm</code>');
        lines.push('理论计算配筋：<code>As,calc = α1·fc·b·x / fy = ' + fx(side.a1, 2) + '×' + cc.fc + '×' + fx(b, 0) + '×' + fx(side.x, 1) + ' / ' + rb.fy + ' = <b>' + fx(side.asCalc, 1) + ' mm²</b></code>');
      } else {
        lines.push('双筋判别：<code>αs = ' + fx(side.alphaS, 4) + ' ＞ αs,max = ' + fx(side.alphaSmax, 3) + '</code> → <b>转双筋矩形截面</b>（取 <code>x = ξb·h0 = ' + fx(side.x, 1) + ' mm</code>）');
        lines.push('受压钢筋需求：<code>M1 = αs,max·α1·fc·b·h0² = ' + fx(side.M1, 2) + ' kN·m</code>，<code>M2 = |Md| - M1 = ' + fx(side.M2, 2) + ' kN·m</code> → <code>As\' = M2 / [fy\'(h0 - as\')] = <b>' + fx(side.asCompReq, 1) + ' mm²</b></code>');
        lines.push('受拉钢筋需求：<code>As,calc = α1·fc·b·ξb·h0/fy + (fy\'/fy)As\' = <b>' + fx(side.asCalc, 1) + ' mm²</b></code>' + (side.overLimit ? ' <span class="cb-badge fail">截面偏小预警</span>' : ""));
      }
      lines.push('最小配筋率核对：<code>ρmin = ' + fx(side.rhoMin * 100, 3) + '%</code> → <code>As,min = ' + fx(side.asMin, 1) + ' mm²</code> → 需求 <code>As,need = max(As,calc, As,min) = <b>' + fx(side.asNeed, 1) + ' mm²</b> (' + fx(side.asNeed / 100, 2) + ' cm²)</code>');
    } else {
      lines.push('计算需求：<code>x = ' + fx(side.x, 1) + ' mm</code>，<code>As,calc = ' + fx(side.asCalc, 0) + ' mm²</code>，<code>As,min = ' + fx(side.asMin, 0) + ' mm²</code> → <code>As,need = <b>' + fx(side.asNeed, 0) + ' mm²</b></code>');
    }

    lines.push('实配纵筋：<b>' + esc(side.bar.text) + '</b>（实配面积 <code>As,real = <b>' + fx(side.bar.area, 1) + ' mm²</b></code>，配筋率 <code>ρ = ' + fx(side.rhoReal * 100, 2) + '%</code>，排布：' + (side.bar.rowCount > 1 ? ("双排 " + side.bar.rowText) : "单排") + '，净距 sn=' + fx(side.bar.sn, 1) + 'mm ' + (side.bar.spacingOk ? "≥" : "＜") + ' ' + fx(side.bar.snMin, 0) + 'mm）');
    lines.push('实配承载力反算：<code>x实 = ' + fx(side.xReal, 1) + ' mm</code> → <code>Mu = <b>' + fx(side.Mu, 2) + ' kN·m</b></code> ' + (side.capOk ? "≥" : "＜") + ' <code>|Md| = ' + fx(side.Md, 2) + ' kN·m</code>（利用比 <b>ηM = ' + fx(side.etaM, 3) + '</b>，富裕度 ' + fx(side.margin * 100, 1) + '%） ' + badge(side.ok));
    return eqStep(sideCn, "GB 50010 §6.2.10 / §8.5.1", lines);
  }

  function renderBeamShearSteps(z, geom, cc, isDetail) {
    var sh = z.shear, fV = z.forces.shear;
    var lines = [];
    lines.push('控制剪力：<b>Vd = ' + fx(sh.Vd, 2) + ' kN</b>（控制位置 x = ' + fx(fV.x, 2) + ' m，组合：' + esc(fV.comboName || "—") + '）');
    if (isDetail) {
      lines.push('截面限制条件（防斜压）：<code>h0/b = ' + fx(sh.hwRatio, 2) + '</code>（系数 ' + fx(sh.secCoef, 3) + '），<code>Vlim = ' + fx(sh.secCoef, 3) + '·βc·fc·b·h0 = <b>' + fx(sh.Vlim, 1) + ' kN</b></code> ' + (sh.secOk ? "≥" : "＜") + ' Vd ' + badge(sh.secOk, "满足", "截面不足"));
      lines.push('混凝土抗剪：<code>Vc = 0.7·ft·b·h0 = 0.7 × ' + cc.ft + ' × ' + fx(geom.b, 0) + ' × ' + fx(sh.h0, 1) + ' × 10⁻³ = <b>' + fx(sh.Vc, 2) + ' kN</b></code>');
      if (sh.Vd <= sh.Vc + 1e-6) {
        lines.push('配箍计算：<code>Vd ≤ Vc</code>，按构造及最小配箍率配箍；<code>ρsv,min = 0.24·ft/fyv = ' + fx(sh.rhoSvMin * 100, 3) + '%</code> → <code>(Asv/s)min = ' + fx(sh.asvMin * 1000, 0) + ' mm²/m</code>');
      } else {
        lines.push('配箍计算：<code>(Asv/s)calc = (Vd - Vc)/(fyv·h0) = (' + fx(sh.Vd, 2) + ' - ' + fx(sh.Vc, 2) + ')×10³ / (' + sh.fyv + '×' + fx(sh.h0, 1) + ') = <b>' + fx(sh.asvCalc * 1000, 0) + ' mm²/m</b></code>；最小构造 <code>(Asv/s)min = ' + fx(sh.asvMin * 1000, 0) + ' mm²/m</code>');
      }
    }
    lines.push('实配箍筋：<b>' + esc(sh.stir.text) + '</b>（<code>Asv/s = ' + fx(sh.stir.asv_s * 1000, 0) + ' mm²/m</code>，配箍率 <code>ρsv = ' + fx(sh.rhoSvReal * 100, 3) + '%</code>）');
    lines.push('抗剪承载力反算：<code>Vu = Vc + fyv·(Asv/s)·h0 = ' + fx(sh.Vc, 2) + ' + ' + fx(sh.Vs, 2) + ' = <b>' + fx(sh.Vu, 2) + ' kN</b></code> ' + (sh.Vu + 1e-6 >= sh.Vd ? "≥" : "＜") + ' <code>Vd = ' + fx(sh.Vd, 2) + ' kN</code>（利用比 <b>ηV = ' + fx(sh.etaV, 3) + '</b>） ' + badge(sh.ok));
    return eqStep("斜截面受剪承载力计算", "GB 50010 §6.3.1 / §6.3.4", lines);
  }

  function renderBeamCrackSteps(z, rb, isDetail) {
    var cr = z.crack;
    var sideTxt = cr.side === "top" ? "上部受拉控制" : "下部受拉控制";
    var lines = [];
    if (cr.noCrack) {
      lines.push('准永久组合弯矩 <code>Mq = 0.00 kN·m</code>，截面对称/无拉应力，<code>wmax = <b>0.000 mm</b> ≤ [w] = ' + fx(cr.wLim, 2) + ' mm</code> ' + badge(true));
    } else {
      lines.push('控制侧（' + sideTxt + '）：准永久组合弯矩 <code>Mq = <b>' + fx(cr.Mq, 2) + ' kN·m</b></code>');
      if (isDetail) {
        lines.push('钢筋应力与不均匀系数：<code>ρte = max(0.01, As/(0.5bh)) = ' + fx(cr.rhoTe, 4) + '</code>，<code>σsq = Mq/(0.87·h0·As) = <b>' + fx(cr.sigmaSq, 1) + ' MPa</b></code>，<code>ψ = clamp(1.1 - 0.65ftk/(ρte·σsq), 0.2, 1.0) = <b>' + fx(cr.psi, 3) + '</b></code>');
        lines.push('最大裂缝宽度：<code>wmax = αcr·ψ·(σsq/Es)·(1.9cs + 0.08·deq/ρte) = 1.9 × ' + fx(cr.psi, 3) + ' × (' + fx(cr.sigmaSq, 1) + '/' + rb.Es + ') × (1.9×' + fx(cr.cs, 0) + ' + 0.08×' + fx(cr.deq, 1) + '/' + fx(cr.rhoTe, 4) + ')</code>');
      }
      lines.push('验算结果：<code>wmax = <b>' + fx(cr.wmax, 3) + ' mm</b></code> ' + (cr.ok ? "≤" : "＞") + ' <code>[w] = ' + fx(cr.wLim, 2) + ' mm</code> ' + badge(cr.ok));
    }
    return eqStep("最大裂缝宽度验算（准永久组合）", "GB 50010 §7.1.2", lines);
  }

  function renderBeamBody(m, r, opts) {
    var isLight = !!(opts && opts.isLight);
    var isDetail = !opts || opts.detailMode !== "simple";
    var h = [];

    // 1. 三截面结果总览表（紧凑 7 列，避免窄分栏挤字）
    h.push('<div class="cb-sec"><h3>一、三区段配筋结果总览与控制内力包络</h3>');
    h.push('<div class="cb-svg-wrap">' + drawMemberEnvelopeSVG(r, isLight) + '</div>');
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl"><thead><tr><th>控制区段</th><th>上拉 Md⁻ / 实配</th><th>下拉 Md⁺ / 实配</th><th>剪力 Vd / 箍筋</th><th>裂缝 wmax</th><th>状态</th></tr></thead><tbody>');
    r.zones.forEach(function (z) {
      h.push('<tr>'
        + '<td><b>' + esc(z.name) + '</b><div class="cb-subcell">' + esc(z.rangeText) + ' · ' + z.sampleCount + '点</div></td>'
        + '<td><b>' + esc(z.top.bar.text) + '</b> (η=' + fx(z.top.etaM, 2) + ')<div class="cb-subcell">Md⁻=' + fx(z.top.Md, 1) + ' @' + fx(z.forces.top.x, 2) + 'm · ' + esc(z.forces.top.comboId) + '</div></td>'
        + '<td><b>' + esc(z.bot.bar.text) + '</b> (η=' + fx(z.bot.etaM, 2) + ')<div class="cb-subcell">Md⁺=' + fx(z.bot.Md, 1) + ' @' + fx(z.forces.bot.x, 2) + 'm · ' + esc(z.forces.bot.comboId) + '</div></td>'
        + '<td><b>' + esc(z.shear.stir.text) + '</b> (η=' + fx(z.shear.etaV, 2) + ')<div class="cb-subcell">Vd=' + fx(z.shear.Vd, 1) + ' @' + fx(z.forces.shear.x, 2) + 'm · ' + esc(z.forces.shear.comboId) + '</div></td>'
        + '<td>' + fx(z.crack.wmax, 3) + ' mm<div class="cb-subcell">≤' + fx(z.crack.wLim, 2) + 'mm</div></td>'
        + '<td style="text-align:center">' + badge(z.ok, "✔", "✘") + '</td></tr>');
    });
    h.push('</tbody></table></div>');

    // 关键受力站点表（默认展示 9 个代表控制站，点击可展开全部 25+ 加密采样站）
    if (r.profile && r.profile.stations && r.profile.stations.length) {
      var allSt = r.profile.stations;
      var step = Math.max(1, Math.floor((allSt.length - 1) / 8));
      var keyIdx = {};
      for (var ki = 0; ki < allSt.length; ki += step) { keyIdx[ki] = true; }
      keyIdx[allSt.length - 1] = true;
      var keySt = allSt.filter(function (_, i) { return !!keyIdx[i]; });
      function renderStationRows(arr) {
        return arr.map(function (st) {
          var zn = st.ratio <= 0.25 + 1e-6 ? "左支座" : (st.ratio >= 0.75 - 1e-6 ? "右支座" : "跨中");
          return '<tr><td>' + fx(st.x, 2) + '</td><td>' + fx(st.ratio, 2) + '</td><td>' + zn + '</td>'
            + '<td>' + fx(Math.max(0, -st.env.Mmin), 2) + ' <span class="cb-subcell">' + esc(st.env.MminCombo ? st.env.MminCombo.comboId : "") + '</span></td>'
            + '<td>' + fx(Math.max(0, st.env.Mmax), 2) + ' <span class="cb-subcell">' + esc(st.env.MmaxCombo ? st.env.MmaxCombo.comboId : "") + '</span></td>'
            + '<td>' + fx(st.env.Vmax, 2) + ' <span class="cb-subcell">' + esc(st.env.VmaxCombo ? st.env.VmaxCombo.comboId : "") + '</span></td></tr>';
        }).join("");
      }
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>站位 x (m)</th><th>x/L</th><th>所属区段</th><th>M⁻ 上拉 (kN·m)</th><th>M⁺ 下拉 (kN·m)</th><th>|V|max (kN)</th></tr></thead><tbody>' + renderStationRows(keySt) + '</tbody></table></div>');
      if (allSt.length > keySt.length) {
        h.push('<details class="cb-details"><summary>展开查看全部 ' + allSt.length + ' 个加密采样站位 ULS 包络明细（用于逐点复核各区段极值）</summary>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr><th>站位 x (m)</th><th>x/L</th><th>所属区段</th><th>M⁻ 上拉 (kN·m)</th><th>M⁺ 下拉 (kN·m)</th><th>|V|max (kN)</th></tr></thead><tbody>' + renderStationRows(allSt) + '</tbody></table></div></details>');
      }
    }
    h.push('</div>');

    // 2. 左 / 中 / 右 三个控制截面各自独立成章（有图 + 微调栏 + 完整推导）
    h.push('<div class="cb-sec"><h3>二、左 / 中 / 右三控制截面详细计算书（可手动微调实配并实时反算）</h3>');
    r.zones.forEach(function (z, idx) {
      h.push('<div class="cb-zone-card ' + (z.ok ? "ok" : "fail") + '">');
      h.push('<div class="cb-zc-head"><div class="cb-zc-title">2.' + (idx + 1) + ' ' + esc(z.name) + ' ' + esc(z.rangeText) + '</div><div>' + badge(z.ok, "✔ 本截面通过", "✘ 本截面不满足") + '</div></div>');
      h.push(renderBeamZoneEditor(z));
      h.push('<div class="cb-zc-visual">');
      h.push('<div class="cb-zc-svg">' + drawBeamSectionSVG(z, r.geom, r.rb, isLight) + '</div>');
      h.push('<div class="cb-zc-kpis">'
        + '<div class="cb-kpi"><span>上部纵筋</span><b>' + esc(z.top.bar.text) + '</b><em>As=' + fx(z.top.bar.area, 0) + ' / 需' + fx(z.top.asNeed, 0) + ' mm²</em></div>'
        + '<div class="cb-kpi"><span>上部抗弯</span><b>Mu=' + fx(z.top.Mu, 1) + ' kN·m</b><em>Md⁻=' + fx(z.top.Md, 1) + ' · η=' + fx(z.top.etaM, 3) + '</em></div>'
        + '<div class="cb-kpi"><span>下部纵筋</span><b>' + esc(z.bot.bar.text) + '</b><em>As=' + fx(z.bot.bar.area, 0) + ' / 需' + fx(z.bot.asNeed, 0) + ' mm²</em></div>'
        + '<div class="cb-kpi"><span>下部抗弯</span><b>Mu=' + fx(z.bot.Mu, 1) + ' kN·m</b><em>Md⁺=' + fx(z.bot.Md, 1) + ' · η=' + fx(z.bot.etaM, 3) + '</em></div>'
        + '<div class="cb-kpi"><span>斜截面抗剪</span><b>Vu=' + fx(z.shear.Vu, 1) + ' kN</b><em>Vd=' + fx(z.shear.Vd, 1) + ' · ' + esc(z.shear.stir.text) + '</em></div>'
        + '<div class="cb-kpi"><span>裂缝宽度</span><b>' + fx(z.crack.wmax, 3) + ' mm</b><em>限值 ≤ ' + fx(z.crack.wLim, 2) + ' mm</em></div>'
        + '</div>');
      h.push('</div>');
      h.push('<div class="cb-steps">');
      h.push(renderBeamFlexSteps("top", z.top, z.forces.top, r.geom, r.cc, r.rb, isDetail));
      h.push(renderBeamFlexSteps("bot", z.bot, z.forces.bot, r.geom, r.cc, r.rb, isDetail));
      h.push(renderBeamShearSteps(z, r.geom, r.cc, isDetail));
      h.push(renderBeamCrackSteps(z, r.rb, isDetail));
      h.push('</div></div>');
    });
    h.push('</div>');

    // 3. 整梁挠度验算（GB 50010 §7.2）
    var df = r.deflDetail;
    var dfLines = [];
    dfLines.push('计算方法：' + esc(df.method) + '；跨中实配下部纵筋 <code>As = ' + fx(r.zones[1].bot.bar.area, 1) + ' mm²</code>（<code>ρ = ' + fx(df.rho * 100, 3) + '%</code>，<code>αE = Es/Ec = ' + fx(df.alphaE, 2) + '</code>）');
    if (isDetail) {
      dfLines.push('短期刚度：<code>Mk = ' + fx(df.Mk, 2) + ' kN·m</code>，<code>Mq = ' + fx(df.Mq, 2) + ' kN·m</code>，<code>ψ = ' + fx(df.psi, 3) + '</code> → <code>Bs = Es·As·h0² / (1.15ψ + 0.2 + 6αE·ρ) = <b>' + (df.Bs / 1e12).toFixed(3) + '×10¹² N·mm²</b></code>');
      dfLines.push('长期刚度：<code>θ = ' + fx(df.theta, 2) + '</code> → <code>B = Mk / [Mq(θ - 1) + Mk] · Bs = <b>' + (df.B / 1e12).toFixed(3) + '×10¹² N·mm²</b></code>（毛截面 <code>EcI0 = ' + (df.EcI0 / 1e12).toFixed(3) + '×10¹² N·mm²</code>）');
    }
    dfLines.push('挠度验算：<code>f = <b>' + fx(df.val, 2) + ' mm</b></code> ' + (df.ok ? "≤" : "＞") + ' <code>[f] = L/' + df.limDen + ' = ' + fx(df.lim, 2) + ' mm</code> ' + badge(df.ok));
    h.push('<div class="cb-sec"><h3>三、整梁受弯挠度验算</h3><div class="cb-steps">' + eqStep("短期/长期刚度与挠度限值复核", "GB 50010 §7.2.2 / §7.2.3 / 表3.4.3", dfLines) + '</div></div>');

    return h.join("");
  }

  /* ==================== 5. 柱 / 斜撑 详细计算书（接入 ColumnPMM + 三截面） ==================== */

  function renderColTuner(r) {
    var cg = r.cage, st = r.stirrup;
    if (!cg) { return ""; }
    var dias = [14, 16, 18, 20, 22, 25, 28, 32];
    var ns = [2, 3, 4, 5, 6];
    var sDias = [8, 10, 12];
    var sGaps = [100, 120, 150, 200];
    function optsNum(arr, val, prefix, suffix) {
      return arr.map(function (v) {
        return '<option value="' + v + '"' + (v === val ? " selected" : "") + '>' + (prefix || "") + v + (suffix || "") + '</option>';
      }).join("");
    }
    var h = '<div class="cb-tuner cb-no-print">';
    h += '<span class="cb-tuner-lbl">柱实配微调</span>';
    h += '<span class="cb-tuner-grp">角筋 4×<select data-cb-col="cornerDia">' + optsNum(dias, cg.cornerDia, r.rb.tag) + '</select></span>';
    h += '<span class="cb-tuner-grp">边筋 <select data-cb-col="sideDia">' + optsNum(dias, cg.sideDia, r.rb.tag) + '</select></span>';
    h += '<span class="cb-tuner-grp">B边 <select data-cb-col="nx">' + optsNum(ns, cg.nx, "", "根") + '</select></span>';
    h += '<span class="cb-tuner-grp">H边 <select data-cb-col="ny">' + optsNum(ns, cg.ny, "", "根") + '</select></span>';
    h += '<span class="cb-tuner-grp">箍筋 <select data-cb-col="stirLegs">' + optsNum([2, 4], st.legs, "", "肢") + '</select>'
       + '<select data-cb-col="stirD">' + optsNum(sDias, st.d, "φ") + '</select>'
       + '<select data-cb-col="stirS">' + optsNum(sGaps, st.s, "@") + '</select></span>';
    h += '</div>';
    return h;
  }

  function renderColBody(m, r, opts) {
    var isLight = !!(opts && opts.isLight);
    var isDetail = !opts || opts.detailMode !== "simple";
    var pmmEng = global.FrameColumnPMM || (typeof require === "function" ? (function () { try { return require("./column_pmm.js"); } catch (e) { return null; } })() : null);
    var h = [];

    h.push('<div class="cb-sec"><h3>一、全柱内力包络与三区段控制结果</h3>');
    h.push('<div class="cb-svg-wrap">' + drawMemberEnvelopeSVG(r, isLight) + '</div>');
    h.push(renderColTuner(r));

    h.push('<table class="cb-tbl"><thead><tr><th>控制区段</th><th>区间范围</th><th>轴力 Nd (kN)</th><th>弯矩 Mx (kN·m)</th><th>弯矩 My (kN·m)</th><th>控制组合</th><th>轴压比 μN</th><th>PMM 利用比 η</th><th>抗剪 ηV</th><th>状态</th></tr></thead><tbody>');
    r.zones.forEach(function (z) {
      h.push('<tr><td><b>' + esc(z.name) + '</b></td><td>' + esc(z.rangeText) + '</td>'
        + '<td>' + fx(z.Nd, 1) + '</td><td>' + fx(z.Mx, 2) + '</td><td>' + fx(z.My, 2) + '</td>'
        + '<td>' + esc(z.forces.ctrl.comboId) + '<div class="cb-subcell">x=' + fx(z.forces.ctrl.x, 2) + 'm</div></td>'
        + '<td>' + fx(z.muN, 3) + ' / ' + fx(z.muLim, 2) + '</td>'
        + '<td><b>' + fx(z.etaPMM, 3) + '</b></td>'
        + '<td>' + fx(z.shear.etaBiShear, 3) + '</td>'
        + '<td>' + badge(z.ok, "✔", "✘") + '</td></tr>');
    });
    h.push('</tbody></table></div>');

    // PMM 专业矢量图组（最不利控制截面）
    var wz = r.worstZone || r.zones[0];
    if (pmmEng && wz && wz.pmm && r.cage) {
      var pal = palette(isLight);
      var pmmMockRes = {
        geom: { b: r.geom.b, h: r.geom.h, c: r.geom.c, A: r.geom.b * r.geom.h },
        cc: r.cc,
        rb: r.rb,
        axial: { muLim: wz.muLim, mu: wz.muN, ok: wz.axialOk },
        rebar: { cage: r.cage, rhoAllActual: r.rhoAllActual },
        shear: { etaBiShear: wz.shear.etaBiShear, stirrup: r.stirrup },
        pmm: wz.pmm
      };
      h.push('<div class="cb-sec"><h3>二、最不利截面（' + esc(wz.name) + '）双向偏压 PMM 纤维截面包络图</h3>');
      h.push('<div class="cb-pmm-grid">');
      h.push('<div>' + pmmEng.drawColBiaxialSectionSVG(pmmMockRes, pal) + '</div>');
      h.push('<div>' + pmmEng.drawColPMCurveSVG(pmmMockRes, pal) + '</div>');
      h.push('<div>' + pmmEng.drawColMxMyContourSVG(pmmMockRes, pal) + '</div>');
      h.push('</div></div>');
    }

    // 三区段逐一详细推导
    h.push('<div class="cb-sec"><h3>三、柱底 / 柱中 / 柱顶三截面详细验算过程</h3>');
    r.zones.forEach(function (z, idx) {
      h.push('<div class="cb-zone-card ' + (z.ok ? "ok" : "fail") + '">');
      h.push('<div class="cb-zc-head"><div class="cb-zc-title">3.' + (idx + 1) + ' ' + esc(z.name) + ' ' + esc(z.rangeText) + '</div><div>' + badge(z.ok, "✔ 本截面通过", "✘ 本截面不满足") + '</div></div>');
      h.push('<div class="cb-steps">');

      // 轴压比
      h.push(eqStep("① 轴压比验算（" + r.seismic.label + "）", "GB 50011 §6.3.6", [
        '最大轴压力组合（' + esc(z.forces.axialMax.comboName) + '，x=' + fx(z.forces.axialMax.x, 2) + 'm）：<code>Nd,max = <b>' + fx(z.NmaxComp, 2) + ' kN</b></code>',
        '<code>μN = Nd,max / (fc·b·h) = (' + fx(z.NmaxComp, 2) + '×10³) / (' + r.cc.fc + '×' + fx(r.geom.b, 0) + '×' + fx(r.geom.h, 0) + ') = <b>' + fx(z.muN, 3) + '</b></code> ' + (z.axialOk ? "≤" : "＞") + ' <code>[μN] = ' + fx(z.muLim, 2) + '</code> ' + badge(z.axialOk)
      ]));

      // 长细比、二阶效应与 PMM 偏压
      var pmmLines = [
        '控制内力组合（' + esc(z.forces.ctrl.comboName) + '，x=' + fx(z.forces.ctrl.x, 2) + 'm）：<code>Nd = ' + fx(z.Nd, 2) + ' kN</code>（' + (z.Nd >= 0 ? "受压" : "受拉") + '），<code>Mx = ' + fx(z.Mx, 2) + ' kN·m</code>，<code>My = ' + fx(z.My, 2) + ' kN·m</code>'
      ];
      if (isDetail) {
        pmmLines.push('计算长度与稳定：<code>l0 = ' + fx(r.l0Factor, 2) + '×L = ' + fx(z.l0, 0) + ' mm</code>，<code>l0/h = ' + fx(z.slendX, 2) + '</code>，<code>l0/b = ' + fx(z.slendY, 2) + '</code> → 稳定系数 <code>φ = ' + fx(z.phi, 3) + '</code>');
        pmmLines.push('附加偏心与二阶效应：<code>ea,x = max(20, h/30) = ' + fx(z.eaX, 1) + ' mm</code>，<code>ηns,x = ' + fx(z.etaNsX, 3) + '</code> → 设计放大弯矩 <code>Mx* = <b>' + fx(z.MxAmp, 2) + ' kN·m</b></code>，<code>My* = <b>' + fx(z.MyAmp, 2) + ' kN·m</b></code>');
      }
      if (z.pmm) {
        var eccCn = z.eccType === "tension" ? "偏心受拉" : (z.eccType === "large" ? "大偏心受压" : "小偏心受压");
        var cNaVal = (z.pmm.loadState && isFinite(z.pmm.loadState.cNa)) ? z.pmm.loadState.cNa : 0;
        var bresX = z.pmm.MuxAtNd > 1e-6 ? (z.pmm.Mxd / z.pmm.MuxAtNd) : 0;
        var bresY = z.pmm.MuyAtNd > 1e-6 ? (z.pmm.Myd / z.pmm.MuyAtNd) : 0;
        pmmLines.push('24×24 纤维截面 PMM 精算（' + eccCn + '）：实配 <b>' + esc(r.cage.text) + '</b>（<code>As总 = ' + fx(r.cage.asTotal, 0) + ' mm²</code>，<code>ρ总 = ' + fx(r.rhoAllActual * 100, 2) + '%</code>），截面抗弯包络承载力 <code>Mu,α = ' + fx(z.pmm.McapRes, 2) + ' kN·m</code>，径向利用比 <b>ηPMM = ' + fx(z.etaPMM, 3) + '</b> ' + (z.pmmOk ? "≤" : "＞") + ' 1.000 ' + badge(z.pmmOk));
        if (isDetail) {
          pmmLines.push('Bresler 双向规范折算校核：<code>Mx*/Mux0 = ' + fx(bresX, 3) + '</code>，<code>My*/Muy0 = ' + fx(bresY, 3) + '</code> → <code>ηBresler = <b>' + fx(z.pmm.breslerRatio, 3) + '</b></code>；中性轴深度 <code>x = ' + fx(cNaVal, 1) + ' mm</code>');
        }
      }
      h.push(eqStep("② 正截面偏心受压（双向纤维截面 PMM）", "GB 50010 §6.2.1 / §6.2.17", pmmLines));

      // 斜截面受剪
      var sh = z.shear;
      var shLines = [
        '控制剪力（' + esc(z.forces.shear.comboName) + '，x=' + fx(z.forces.shear.x, 2) + 'm）：<code>Vx = ' + fx(sh.Vx, 2) + ' kN</code>，<code>Vy = ' + fx(sh.Vy, 2) + ' kN</code>',
        '剪跨比 <code>λ = ' + fx(sh.lam, 2) + '</code>，轴压有利项 <code>Np = min(Nd, 0.3fcbh) = ' + fx(sh.Np, 1) + ' kN</code> → <code>Vc = ' + fx(sh.Vc, 2) + ' kN</code>，箍筋 <b>' + esc(r.stirrup.text) + '</b> 提供 <code>Vs = ' + fx(sh.Vs, 2) + ' kN</code>',
        '承载力：<code>Vux = Vc + Vs = <b>' + fx(sh.Vu, 2) + ' kN</b></code>，双向剪力利用比 <code>ηV = √((Vx/Vux)² + (Vy/Vuy)²) = <b>' + fx(sh.etaBiShear, 3) + '</b></code> ' + badge(sh.ok)
      ];
      h.push(eqStep("③ 斜截面受剪承载力计算", "GB 50010 §6.3.12", shLines));
      h.push('</div></div>');
    });
    h.push('</div>');

    // 配筋构造核对
    h.push('<div class="cb-sec"><h3>四、纵筋构造与间距校核</h3><div class="cb-steps">' + eqStep("配筋率与钢筋净距", "GB 50010 §8.5.1 / §9.3.1", [
      '全截面配筋率：<code>ρ总 = As总/(bh) = ' + fx(r.cage.asTotal, 0) + '/(' + fx(r.geom.b, 0) + '×' + fx(r.geom.h, 0) + ') = <b>' + fx(r.rhoAllActual * 100, 2) + '%</b></code> ' + (r.minRebarOk ? "≥" : "＜") + ' <code>ρmin = ' + fx(r.rhoAllMin * 100, 2) + '%</code> ' + badge(r.minRebarOk),
      '纵筋净距核对：B边净距 <code>' + fx(r.cage.clearX, 1) + ' mm</code>，H边净距 <code>' + fx(r.cage.clearY, 1) + ' mm</code> ' + (r.cage.layoutOk ? "≥" : "＜") + ' <code>max(50, d) = ' + fx(r.cage.snMin, 0) + ' mm</code> ' + badge(r.cage.layoutOk)
    ]) + '</div></div>');

    return h.join("");
  }

  /* ==================== 6. 钢构件三区段详细计算书 ==================== */

  function renderSteelBody(m, r, opts) {
    var isLight = !!(opts && opts.isLight);
    var h = [];
    h.push('<div class="cb-sec"><h3>一、全杆件内力包络与三区段应力比汇总</h3>');
    h.push('<div class="cb-svg-wrap">' + drawMemberEnvelopeSVG(r, isLight) + '</div>');
    h.push('<table class="cb-tbl"><thead><tr><th>控制区段</th><th>区间范围</th><th>M (kN·m)</th><th>N (kN)</th><th>V (kN)</th><th>控制组合</th><th>σ (MPa)</th><th>τ (MPa)</th><th>综合应力比 η</th><th>状态</th></tr></thead><tbody>');
    (r.zones || []).forEach(function (z) {
      h.push('<tr><td><b>' + esc(z.name) + '</b></td><td>' + esc(z.rangeText) + '</td>'
        + '<td>' + fx(z.M, 2) + '</td><td>' + fx(z.N, 2) + '</td><td>' + fx(z.V, 2) + '</td>'
        + '<td>' + esc(z.comboM) + '</td><td>' + fx(z.sigma, 1) + '</td><td>' + fx(z.tau, 1) + '</td>'
        + '<td><b>' + fx(z.ratio, 3) + '</b></td><td>' + badge(z.ok, "✔", "✘") + '</td></tr>');
    });
    h.push('</tbody></table></div>');

    h.push('<div class="cb-sec"><h3>二、三区段逐一验算明细（' + esc(r.codeSteel) + '）</h3>');
    (r.zones || []).forEach(function (z, idx) {
      var lines = [
        '控制内力：<code>M = ' + fx(z.M, 2) + ' kN·m</code>（x=' + fx(z.xM, 2) + 'm，' + esc(z.comboM) + '），<code>N = ' + fx(z.N, 2) + ' kN</code>，<code>V = ' + fx(z.V, 2) + ' kN</code>',
        '压弯强度：<code>σ = |N|/A + |M|/W = ' + fx(z.sigmaN, 2) + ' + ' + fx(z.sigmaM, 2) + ' = <b>' + fx(z.sigma, 2) + ' MPa</b></code> ≤ <code>f = ' + fx(r.allow, 0) + ' MPa</code>（<code>ησ = ' + fx(z.etaNormal, 3) + '</code>）',
        '抗剪强度：<code>τ = <b>' + fx(z.tau, 2) + ' MPa</b></code> ≤ <code>fv = ' + fx(z.fv, 1) + ' MPa</code>（<code>ητ = ' + fx(z.etaShear, 3) + '</code>）'
      ];
      if (z.tbRes && z.tbRes.stab) {
        lines.push('整体稳定（GB 50017）：侧扭系数 <code>φb = ' + fx(z.tbRes.stab.phiB, 3) + '</code>，面内稳定 <code>η内 = ' + fx(z.tbRes.stab.etaIn, 3) + '</code>，面外稳定 <code>η外 = ' + fx(z.tbRes.stab.etaOut, 3) + '</code>');
      }
      lines.push('区段综合利用比：<b>η = ' + fx(z.ratio, 3) + '</b> ' + badge(z.ok));
      h.push('<div class="cb-zone-card ' + (z.ok ? "ok" : "fail") + '"><div class="cb-zc-head"><div class="cb-zc-title">2.' + (idx + 1) + ' ' + esc(z.name) + ' ' + esc(z.rangeText) + '</div><div>' + badge(z.ok) + '</div></div><div class="cb-steps">' + eqStep("强度与稳定验算", r.codeSteel + " §6.1 / §8.2", lines) + '</div></div>');
    });
    h.push('</div>');
    return h.join("");
  }

  /* ==================== 7. 荷载组合说明 + 材料用量 + 审图结论 ==================== */

  function renderCombosSection(combos) {
    if (!combos || !combos.length) { return ""; }
    var active = combos.filter(function (c) { return c.enabled !== false; });
    if (!active.length) { return ""; }
    var h = '<details class="cb-details"><summary>参与本次设计的荷载组合（共 ' + active.length + ' 个：ULS ' + active.filter(function (c) { return c.category === "ULS"; }).length + ' / 标准 ' + active.filter(function (c) { return c.category === "SLS-k"; }).length + ' / 准永久 ' + active.filter(function (c) { return c.category === "SLS-q"; }).length + '）</summary>';
    h += '<table class="cb-tbl cb-tbl-compact"><thead><tr><th>编号</th><th>类别</th><th>组合公式</th><th>说明</th></tr></thead><tbody>';
    active.forEach(function (c) {
      h += '<tr><td><b>' + esc(c.id) + '</b></td><td>' + esc(c.category) + '</td><td><code>' + esc(c.formula) + '</code></td><td>' + esc(c.note || "") + '</td></tr>';
    });
    h += '</tbody></table></details>';
    return h;
  }

  function renderFooter(m, r) {
    var h = [];
    if (r.type === "conc") {
      var concV = r.concVol || 0;
      var longA = (r.kind === "col" || r.kind === "brace")
        ? (r.cage ? r.cage.asTotal : 0)
        : ((r.asRealTop && r.asRealBot) ? (r.asRealTop.area + r.asRealBot.area) : 0);
      var longW = longA * 1e-6 * r.L * 7850;
      var perim = r.geom ? 2 * (r.geom.b + r.geom.h - 4 * r.geom.c) : 1200;
      var stirW = (r.stirrup ? (r.stirrup.asv_s / Math.max(r.stirrup.legs, 2)) : 0) * perim * r.L * 1000 * 1e-9 * 7850;
      h.push('<div class="cb-sec"><h3>材料用量估算（单根构件）</h3><div class="cb-kv-grid">'
        + '<div><span>混凝土体积</span><b>' + fx(concV, 3) + ' m³</b></div>'
        + '<div><span>纵筋估算</span><b>' + fx(longW, 1) + ' kg</b></div>'
        + '<div><span>箍筋估算</span><b>' + fx(stirW, 1) + ' kg</b></div>'
        + '<div><span>钢筋合计</span><b>' + fx(longW + stirW, 1) + ' kg</b></div>'
        + '</div></div>');
    }
    h.push('<div class="cb-conclusion ' + (r.ok ? "ok" : "fail") + '">'
      + '<div class="cb-con-t">' + (r.ok ? "✔ 综合结论：构件 M" + m.id + " 满足现行规范承载力、正常使用及构造要求。" : "✘ 综合结论：构件 M" + m.id + " 存在不满足项，请检查上方标红截面或调整截面尺寸/实配钢筋。") + '</div>'
      + '<div class="cb-sign-row"><span>计算：____________</span><span>校对：____________</span><span>审核：____________</span><span>日期：' + new Date().toISOString().slice(0, 10) + '</span></div>'
      + '</div>');
    return h.join("");
  }

  /* ==================== 8. 总渲染与交互绑定 ==================== */

  function renderHtml(m, r, opts) {
    opts = opts || {};
    var h = ['<div class="cb-doc">'];
    h.push(renderTopToolbar(m, r, opts));
    h.push(renderHeaderCard(m, r));
    if (opts.combos && opts.combos.length) {
      h.push(renderCombosSection(opts.combos));
    }
    if (r.type === "steel") {
      h.push(renderSteelBody(m, r, opts));
    } else if (r.kind === "col" || r.kind === "brace") {
      h.push(renderColBody(m, r, opts));
    } else {
      h.push(renderBeamBody(m, r, opts));
    }
    h.push(renderFooter(m, r));
    h.push('</div>');
    return h.join("");
  }

  function bindInteractions(rootEl, handlers) {
    if (!rootEl || !handlers) { return; }
    rootEl.onchange = function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute) { return; }
      var act = t.getAttribute("data-cb-act");
      if (act === "kind" && handlers.onKindChange) { handlers.onKindChange(t.value); return; }
      if (act === "env" && handlers.onEnvChange) { handlers.onEnvChange(t.value); return; }
      if (act === "seismic" && handlers.onSeismicChange) { handlers.onSeismicChange(t.value); return; }
      if (act === "l0Factor" && handlers.onL0Change) {
        var lv = parseFloat(t.value);
        if (isFinite(lv) && lv >= 0.5 && lv <= 3.0) { handlers.onL0Change(lv); }
        return;
      }
      var zk = t.getAttribute("data-cb-zone");
      var fld = t.getAttribute("data-cb-field");
      if (zk && fld && handlers.onBeamZoneTune) {
        handlers.onBeamZoneTune(zk, fld, parseInt(t.value, 10));
        return;
      }
      var cf = t.getAttribute("data-cb-col");
      if (cf && handlers.onColTune) {
        handlers.onColTune(cf, parseInt(t.value, 10));
      }
    };
    rootEl.onclick = function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute) { return; }
      var md = t.getAttribute("data-cb-mode");
      if (md && handlers.onModeChange) { handlers.onModeChange(md); return; }
      if (t.getAttribute("data-cb-act") === "reset" && handlers.onResetOverrides) {
        handlers.onResetOverrides();
      }
    };
  }

  var api = {
    drawMemberEnvelopeSVG: drawMemberEnvelopeSVG,
    drawBeamSectionSVG: drawBeamSectionSVG,
    renderHtml: renderHtml,
    bindInteractions: bindInteractions
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameCalcBook = api;
})(typeof window !== "undefined" ? window : globalThis);
