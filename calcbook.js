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
        load: "#e06d1f",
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
      load: "#fb923c",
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

  function warnBadge(txt) {
    return '<span class="cb-badge warn">▲ ' + esc(txt) + '</span>';
  }

  function barMeter(ratio, ok) {
    var pct = clamp((isFinite(ratio) ? ratio : 0) * 100, 0, 100);
    var cls = !ok ? "fail" : (ratio > 0.85 ? "warn" : "ok");
    return '<span class="cb-meter"><span class="cb-meter-fill ' + cls + '" style="width:' + fx(pct, 1) + '%"></span></span>';
  }

  function getColPMMEngine() {
    if (global.FrameColumnPMM) { return global.FrameColumnPMM; }
    if (typeof require === "function") {
      try { return require("./column_pmm.js"); } catch (e) {}
    }
    return null;
  }

  function getSteelEngine() {
    if (global.FrameSteelToolbox) { return global.FrameSteelToolbox; }
    if (typeof require === "function") {
      try { return require("./steel_toolbox.js"); } catch (e) {}
    }
    return null;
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
      h += '<label class="cb-ctl">抗震等级<select data-cb-act="seismic">';
      [["none", "非抗震 (x≤ξbh0)"], ["g4", "四级 (x≤ξbh0)"], ["g3", "三级 (x≤0.35h0)"], ["g2", "二级 (x≤0.35h0)"], ["g1", "一级 (x≤0.25h0)"]].forEach(function (it) {
        h += '<option value="' + it[0] + '"' + (seismicId === it[0] ? " selected" : "") + '>' + it[1] + '</option>';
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

  function renderHeaderCard(m, r, opts) {
    var isDetail = !opts || opts.detailMode !== "simple";
    var cls = r.cls || { label: r.kind === "col" ? "柱" : "梁", manual: false, angleDeg: 0 };
    var secTxt = "—";
    if (r.sec) {
      if (r.sec.type === "rect") { secTxt = "矩形 " + fx(r.sec.b * 1000, 0) + " × " + fx(r.sec.h * 1000, 0) + " mm"; }
      else if (r.sec.type === "circle") { secTxt = "圆形 D=" + fx(r.sec.d * 1000, 0) + " mm"; }
      else if (r.sec.type === "I") { secTxt = "H/工字形 " + fx(r.sec.h * 1000, 0) + "×" + fx(r.sec.b * 1000, 0) + "×" + fx(r.sec.tw * 1000, 1) + "×" + fx(r.sec.tf * 1000, 1) + " mm"; }
      else if (r.sec.type === "box") { secTxt = "矩形钢管 □" + fx(r.sec.h * 1000, 0) + "×" + fx(r.sec.b * 1000, 0) + "×" + fx((r.sec.tw || r.sec.t || 0.01) * 1000, 1) + "×" + fx((r.sec.tf || r.sec.t || r.sec.tw || 0.01) * 1000, 1) + " mm"; }
      else if (r.sec.type === "pipe") { secTxt = "圆钢管 Ø" + fx(r.sec.d * 1000, 0) + "×" + fx((r.sec.t || 0.008) * 1000, 1) + " mm"; }
    }
    var h = '<div class="cb-header-card ' + (r.ok ? "ok" : "fail") + '">';
    h += '<div class="cb-hc-top">';
    h += '<div><div class="cb-hc-title">构件 M' + m.id + '（' + esc(cls.label) + '）' + (isDetail ? '结构设计详细计算书' : '结构设计简明计算书') + '</div>';
    h += '<div class="cb-hc-sub">节点 N' + m.a + ' → N' + m.b + ' · 杆长 L = ' + fx(r.L, 3) + ' m · 轴线倾角 ' + fx(cls.angleDeg, 1) + '°（' + (cls.manual ? "手动指定" : "自动识别") + '）</div></div>';
    var failJumps = [];
    if (!r.ok) {
      if (r.type === "conc" && r.kind === "beam") {
        (r.zones || []).forEach(function (z) {
          if (!z.ok) {
            var reasons = [];
            if (!z.top.capOk || !z.bot.capOk) { reasons.push("抗弯承载力"); }
            if (z.top.overLimit || z.bot.overLimit || z.botTopOk === false) { reasons.push("配筋率/受压区"); }
            if (!z.top.areaOk || !z.bot.areaOk) { reasons.push("最小配筋率"); }
            if (!z.shear.ok) { reasons.push("抗剪"); }
            if (!z.crackTop.ok || !z.crackBot.ok) { reasons.push("裂缝"); }
            failJumps.push({ label: z.name + (reasons.length ? "(" + reasons.join("/") + ")" : ""), target: "#cb-zone-" + z.key });
          }
        });
        if (r.deflDetail && !r.deflDetail.ok) { failJumps.push({ label: "整梁挠度超限", target: "#cb-beam-defl" }); }
        if (r.torsion && !r.torsion.ok) { failJumps.push({ label: "弯剪扭超限", target: "#cb-beam-torsion" }); }
      } else if (r.type === "conc") {
        (r.zones || []).forEach(function (z) {
          if (!z.ok) { failJumps.push({ label: z.name + "超限", target: "#cb-col-zone-" + z.key }); }
        });
      } else if (r.type === "steel") {
        (r.zones || []).forEach(function (z, idx) {
          if (!z.ok) { failJumps.push({ label: (z.name || ("区段" + (idx + 1))) + "超限", target: "#cb-steel-zone-" + idx }); }
        });
      }
    }
    var statusHtml = r.ok
      ? badge(true, "✔ 综合验算通过")
      : '<span class="cb-badge fail cb-jump-badge" data-cb-jump="' + (failJumps.length ? esc(failJumps[0].target) : 'next-fail') + '" title="点击直接跳转到超限位置">✘ 存在不满足项 ↘</span>';
    h += '<div class="cb-hc-status">' + statusHtml + '</div>';
    h += '</div>';
    if (failJumps.length) {
      h += '<div class="cb-jump-pills cb-no-print"><span class="cb-jump-hint">点击定位超限项：</span>';
      failJumps.forEach(function (fj) {
        h += '<button type="button" class="cb-jump-pill" data-cb-jump="' + esc(fj.target) + '">↘ ' + esc(fj.label) + '</button>';
      });
      h += '</div>';
    }

    h += '<div class="cb-kv-grid">';
    h += '<div><span>设计规范</span><b>' + esc(r.type === "steel" ? r.codeSteel : r.codeConc) + '</b></div>';
    h += '<div><span>截面尺寸</span><b>' + esc(secTxt) + '</b></div>';
    if (r.type === "conc") {
      var seisLblHdr = (r.seismic && r.seismic.label) || "非抗震";
      var seisBeamRule = (r.seismic && r.seismic.beamXiLim) ? ("梁端 x≤" + fx(r.seismic.beamXiLim, 2) + "h0 · ρeff≤2.50%") : "x≤ξbh0 · ρeff≤2.50%";
      h += '<div><span>混凝土</span><b>' + esc(r.mat) + ' (fc=' + r.cc.fc + ', ft=' + r.cc.ft + ' MPa)</b></div>';
      h += '<div><span>受力纵筋</span><b>' + esc(r.grade) + ' (fy=' + r.rb.fy + ', Es=' + (r.rb.Es / 1000) + 'GPa)</b></div>';
      h += '<div><span>保护层 / 环境</span><b>c=' + fx(r.geom.c, 0) + 'mm · ' + esc(r.env.label) + '</b></div>';
      h += '<div><span>抗震等级 / 控制</span><b>' + esc(seisLblHdr) + (r.kind === "beam" ? ("（" + seisBeamRule + "）") : ("（轴压比 μ≤" + fx((r.seismic && r.seismic.muLim) || 1.0, 2) + "）")) + '</b></div>';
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
    var counts = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 36, 40, 45, 50];
    if (z && z.top && z.top.bar && z.top.bar.n && counts.indexOf(z.top.bar.n) < 0) { counts.push(z.top.bar.n); }
    if (z && z.bot && z.bot.bar && z.bot.bar.n && counts.indexOf(z.bot.bar.n) < 0) { counts.push(z.bot.bar.n); }
    counts.sort(function (a, b) { return a - b; });
    var sLegs = [2, 4, 6, 8];
    if (z && z.shear && z.shear.stir && z.shear.stir.legs && sLegs.indexOf(z.shear.stir.legs) < 0) { sLegs.push(z.shear.stir.legs); sLegs.sort(function (a, b) { return a - b; }); }
    var sDias = [6, 8, 10, 12, 14];
    var sGaps = [80, 100, 120, 150, 200];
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
    h += '<span class="cb-tuner-grp">箍筋 <select data-cb-zone="' + zk + '" data-cb-field="stirLegs">' + optsNum(sLegs, z.shear.stir.legs, "", "肢") + '</select>'
       + '<select data-cb-zone="' + zk + '" data-cb-field="stirD">' + optsNum(sDias, z.shear.stir.d, "φ") + '</select>'
       + '<select data-cb-zone="' + zk + '" data-cb-field="stirS">' + optsNum(sGaps, z.shear.stir.s, "@") + '</select></span>';
    h += '</div>';
    return h;
  }

  function renderBeamFlexSteps(sideLabel, side, forceInfo, geom, cc, rb, isDetail, zoneMeta) {
    var lines = [];
    var b = geom.b, h = geom.h;
    var sideCn = sideLabel === "top" ? "上部受拉（抗负弯矩 M⁻）" : "下部受拉（抗正弯矩 M⁺）";
    var xiLim = side.xiLim || side.xib;
    var xLim = (side.xLim != null) ? side.xLim : (xiLim * side.h0);
    var seisLbl = side.seismicLabel || "非抗震";
    var posTag = side.isEndZone ? "梁端" : "跨中";
    var xiLimDesc = side.xiLimSeismic ? (seisLbl + "梁端限值 ξlim=" + fx(xiLim, 2) + " ≤ ξb=" + fx(side.xib, 3)) : ("界限受压区 ξlim=ξb=" + fx(xiLim, 3));
    var rhoEff = (side.rhoEffReal != null) ? side.rhoEffReal : (side.bar.area / Math.max(b * side.h0, 1e-9));
    var rhoCompEff = (side.rhoCompEffReal != null) ? side.rhoCompEffReal : ((side.asCompReal || 0) / Math.max(b * side.h0, 1e-9));
    var rhoMaxSeisSingle = (side.rhoMaxSeisSingle != null) ? side.rhoMaxSeisSingle : ((side.a1 * cc.fc * xiLim) / Math.max(rb.fy, 1e-9));
    var rhoMaxSeis = (side.rhoMaxSeis != null) ? side.rhoMaxSeis : (rhoMaxSeisSingle + (rb.fyp / Math.max(rb.fy, 1e-9)) * rhoCompEff);
    var rhoMax25 = side.rhoMaxCode25 || 0.025;
    var rhoMaxLim = side.rhoMaxLim || 0.025;
    var rhoMax25Ok = (side.rhoMax25Ok !== false) && (side.rhoMaxOk !== false);
    var xiLimOk = (side.xiLimOk !== false);
    var xRawVal = (side.xRaw != null) ? side.xRaw : side.xReal;

    lines.push('控制内力：<b>|Md| = ' + fx(side.Md, 2) + ' kN·m</b>（控制位置 x = ' + fx(forceInfo.x, 2) + ' m，组合：' + esc(forceInfo.comboName || "—") + '）');
    if (side.Md <= 1e-4) {
      lines.push('该侧控制弯矩为 0，按规范最小配筋率构造控制：<code>ρmin = ' + fx(side.rhoMin * 100, 3) + '%</code> → <code>As,min = ρmin·b·h = ' + fx(side.rhoMin * 100, 3) + '% × ' + fx(b, 0) + ' × ' + fx(h, 0) + ' = <b>' + fx(side.asMin, 1) + ' mm²</b></code>');
    } else if (isDetail) {
      lines.push('截面参数：<code>b = ' + fx(b, 0) + ' mm</code>，<code>h = ' + fx(h, 0) + ' mm</code>，<code>as = ' + fx(side.asDist, 1) + ' mm</code> → <code>h0 = h - as = <b>' + fx(side.h0, 1) + ' mm</b></code>，<code>as\' = ' + fx(side.asp, 1) + ' mm</code>；<code>α1 = ' + fx(side.a1, 2) + '</code>，<code>' + xiLimDesc + '</code>，<code>αs,max = ' + fx(side.alphaSmax, 3) + '</code>');
      lines.push('受弯系数：<code>αs = |Md| / (α1·fc·b·h0²) = (' + fx(side.Md, 2) + '×10⁶) / (' + fx(side.a1, 2) + '×' + cc.fc + '×' + fx(b, 0) + '×' + fx(side.h0, 1) + '²) = <b>' + fx(side.alphaS, 4) + '</b></code>');
      if (!side.isDouble) {
        lines.push('单筋判别：<code>αs = ' + fx(side.alphaS, 4) + ' ≤ αs,max = ' + fx(side.alphaSmax, 3) + '</code> → <b>单筋矩形截面</b>');
        lines.push('受压区高度：<code>ξ = 1 - √(1 - 2αs) = ' + fx(side.xi, 4) + '</code> → <code>x = ξ·h0 = <b>' + fx(side.x, 1) + ' mm</b> ≤ ξlim·h0 = ' + fx(xLim, 1) + ' mm</code>');
        lines.push('理论计算配筋：<code>As,calc = α1·fc·b·x / fy = ' + fx(side.a1, 2) + '×' + cc.fc + '×' + fx(b, 0) + '×' + fx(side.x, 1) + ' / ' + rb.fy + ' = <b>' + fx(side.asCalc, 1) + ' mm²</b></code>');
      } else {
        lines.push('双筋判别：<code>αs = ' + fx(side.alphaS, 4) + ' ＞ αs,max = ' + fx(side.alphaSmax, 3) + '</code> → <b>转双筋矩形截面</b>（取 <code>x = ξlim·h0 = ' + fx(xiLim, 3) + '×' + fx(side.h0, 1) + ' = <b>' + fx(side.x, 1) + ' mm</b></code>）');
        lines.push('受压钢筋需求：<code>M1 = αs,max·α1·fc·b·h0² = ' + fx(side.M1, 2) + ' kN·m</code>，<code>M2 = |Md| - M1 = ' + fx(side.M2, 2) + ' kN·m</code> → <code>As\' = M2 / [fy\'(h0 - as\')] = (' + fx(side.M2, 2) + '×10⁶) / [' + rb.fyp + '×(' + fx(side.h0, 1) + '-' + fx(side.asp, 1) + ')] = <b>' + fx(side.asCompReq, 1) + ' mm²</b></code>');
        lines.push('受拉钢筋需求：<code>As,calc = α1·fc·b·ξlim·h0/fy + (fy\'/fy)As\' = <b>' + fx(side.asCalc, 1) + ' mm²</b></code>' + (side.overLimit ? ' <span class="cb-badge fail">配筋率/受压区超限预警</span>' : ""));
      }
      lines.push('最小配筋率核对：<code>ρmin = ' + fx(side.rhoMin * 100, 3) + '%</code> → <code>As,min = ' + fx(side.asMin, 1) + ' mm²</code> → 需求 <code>As,need = max(As,calc, As,min) = <b>' + fx(side.asNeed, 1) + ' mm²</b> (' + fx(side.asNeed / 100, 2) + ' cm²)</code>');
    } else {
      lines.push('计算需求：<code>x = ' + fx(side.x, 1) + ' mm</code>，<code>As,calc = ' + fx(side.asCalc, 0) + ' mm²</code>，<code>As,min = ' + fx(side.asMin, 0) + ' mm²</code> → <code>As,need = <b>' + fx(side.asNeed, 0) + ' mm²</b></code>');
    }

    var slsTag = side.slsControlled === "crack+defl" ? ' <span class="cb-badge ok">按裂缝+挠度控制优选</span>'
      : (side.slsControlled === "crack" ? ' <span class="cb-badge ok">按裂缝控制优选</span>'
      : (side.slsControlled === "defl" ? ' <span class="cb-badge ok">按挠度控制优选</span>' : ''));
    lines.push('实配纵筋：<b>' + esc(side.bar.text) + '</b>' + slsTag + '（实配面积 <code>As,real = <b>' + fx(side.bar.area, 1) + ' mm²</b></code>，全截面 <code>ρ = ' + fx(side.rhoReal * 100, 2) + '%</code>，有效截面 <code>ρeff = As/(b·h0) = <b>' + fx(rhoEff * 100, 2) + '%</b></code>，排布：' + (side.bar.rowCount === 3 ? ("三排 " + side.bar.rowText) : (side.bar.rowCount === 2 ? ("双排 " + side.bar.rowText) : (side.bar.rowCount > 3 ? (side.bar.rowCount + "排 " + side.bar.rowText) : "单排"))) + '，最紧排净距 sn=' + fx(side.bar.sn, 1) + 'mm ' + (side.bar.spacingOk ? "≥" : "＜") + ' ' + fx(side.bar.snMin, 1) + 'mm）');
    var capNote = side.shallowCompMode
      ? ('<code>x = ' + fx(side.xReal, 1) + ' mm ＜ 2as\' = ' + fx(2 * side.asp, 1) + ' mm</code>（受压筋充足，按 GB 50010 §6.2.10-4 对受压筋取矩 <code>Mu = fy·As·(h0 - as\')</code>，计入 <code>As\' = ' + fx(side.asCompReal, 0) + ' mm²</code>，<code>as\' = ' + fx(side.asp, 1) + ' mm</code>）')
      : ('<code>x实 = ' + fx(side.xReal, 1) + ' mm</code>' + (side.asCompReal > 0 && side.Md > 1e-4 ? ('（计入对侧受压筋 <code>As\' = ' + fx(side.asCompReal, 0) + ' mm²</code>，<code>as\' = ' + fx(side.asp, 1) + ' mm</code>）') : ''));
    lines.push('实配承载力反算：' + capNote + ' → <code>Mu = <b>' + fx(side.Mu, 2) + ' kN·m</b></code> ' + (side.capOk ? "≥" : "＜") + ' <code>|Md| = ' + fx(side.Md, 2) + ' kN·m</code>（利用比 <b>ηM = ' + fx(side.etaM, 3) + '</b>，富裕度 ' + fx(side.margin * 100, 1) + '%） ' + badge(side.capOk, "承载力满足", "承载力不足"));

    // 抗震等级对应最大配筋率 + 2.5% 最大配筋率双控验算（GB 50011 §6.3.3 / JGJ 3 §6.3.2）
    var seisRhoLine = '最大配筋率验算（' + esc(seisLbl) + ' · ' + posTag + '）：'
      + '① 抗震受压区对应最大配筋率 <code>ρmax,抗震 = α1·fc·ξlim/fy + (fy\'/fy)·ρ\' = ' + fx(rhoMaxSeisSingle * 100, 2) + '% + ' + fx((rhoMaxSeis - rhoMaxSeisSingle) * 100, 2) + '% = <b>' + fx(rhoMaxSeis * 100, 2) + '%</b></code>'
      + (side.Md > 1e-4 ? ('（等价 <code>x实 = ' + fx(Math.max(0, xRawVal), 1) + ' mm ' + (xiLimOk ? "≤" : "＞") + ' ξlim·h0 = ' + fx(xLim, 1) + ' mm</code>）') : '（无受拉弯矩）')
      + ' ' + badge(xiLimOk, "满足", "受压区超限");
    var rhoLimLabel = (Math.abs(rhoMaxLim - rhoMax25) > 1e-5 && rhoMaxLim < rhoMax25)
      ? ('min(2.50%, 设定' + fx(rhoMaxLim * 100, 2) + '%) = ' + fx(rhoMaxLim * 100, 2) + '%')
      : '2.50%';
    var rho25Line = '② 规范最大配筋率限值（GB 50011 §6.3.3）：<code>ρeff = As/(b·h0) = <b>' + fx(rhoEff * 100, 2) + '%</b></code> ' + (rhoMax25Ok ? "≤" : "＞") + ' <code>' + rhoLimLabel + '</code>'
      + ' ' + badge(rhoMax25Ok, "满足", "超2.5%限值");
    lines.push(seisRhoLine + '<br/>' + rho25Line);

    if (sideLabel === "bot" && zoneMeta && zoneMeta.botTopMin > 0) {
      lines.push('梁端底顶纵筋比验算（GB 50011 §6.3.3-3，' + esc(seisLbl) + '）：<code>As,底 / As,顶 = <b>' + fx(zoneMeta.botTopRatio, 3) + '</b></code> ' + (zoneMeta.botTopOk ? "≥" : "＜") + ' <code>' + fx(zoneMeta.botTopMin, 2) + '</code> ' + badge(zoneMeta.botTopOk, "满足", "底顶比不足"));
    }
    return eqStep(sideCn, "GB 50010 §6.2.10 / §8.5.1 · GB 50011 §6.3.3", lines);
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

    if (!isDetail) {
      // === 简明汇总模式（配图 + 工具箱简洁版汇总表） ===
      h.push('<div class="cb-sec"><h3>1. 内力包络与三截面配筋示意图</h3>');
      h.push('<div class="cb-svg-wrap">' + drawMemberEnvelopeSVG(r, isLight) + '</div>');
      h.push('<div class="cb-sec-grid">' + r.zones.map(function (z) { return drawBeamSectionSVG(z, r.geom, r.rb, isLight); }).join("") + '</div>');
      h.push('</div>');

      h.push('<div class="cb-sec"><h3>2. 三区段内力与配筋结果总览</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-nowrap"><thead><tr><th>控制区段</th><th>上拉 Md⁻ / 实配</th><th>下拉 Md⁺ / 实配</th><th>剪力 Vd / 箍筋</th><th>裂缝 wmax</th><th>状态</th></tr></thead><tbody>');
      r.zones.forEach(function (z) {
        h.push('<tr>'
          + '<td><b>' + esc(z.name) + '</b><div class="cb-subcell">' + esc(z.rangeText) + '</div></td>'
          + '<td><b>' + esc(z.top.bar.text) + '</b> (η=' + fx(z.top.etaM, 2) + ')<div class="cb-subcell">Md⁻ ' + fx(z.top.Md, 1) + ' / As ' + fx(z.top.asNeed, 0) + '</div></td>'
          + '<td><b>' + esc(z.bot.bar.text) + '</b> (η=' + fx(z.bot.etaM, 2) + ')<div class="cb-subcell">Md⁺ ' + fx(z.bot.Md, 1) + ' / As ' + fx(z.bot.asNeed, 0) + '</div></td>'
          + '<td><b>' + esc(z.shear.stir.text) + '</b> (η=' + fx(z.shear.etaV, 2) + ')<div class="cb-subcell">Vd ' + fx(z.shear.Vd, 1) + ' / Vu ' + fx(z.shear.Vu, 1) + '</div></td>'
          + '<td>' + fx(z.crack.wmax, 3) + ' mm<div class="cb-subcell">≤' + fx(z.crack.wLim, 2) + ' mm</div></td>'
          + '<td style="text-align:center">' + badge(z.ok, "✔", "✘") + '</td></tr>');
      });
      h.push('</tbody></table></div></div>');

      var maxEtaM = 0, maxEtaV = 0, minRho = 99, maxRhoEff = 0, rhoMinLim = 0.002;
      var maxRows = 1, minSn = 999, snMinLim = 25, layoutAllOk = true, rhoAllOk = true;
      var xiRatioMax = 0, xiLimAllOk = true, xiCtrlLim = 0.518, xiCtrlVal = 0;
      var rhoMaxSeisRef = 0.025, rhoMaxLimB = (r.geom && r.geom.beamMaxRho) ? Math.min(0.025, r.geom.beamMaxRho) : 0.025;
      var botTopAllOk = true, botTopMinShow = 0, botTopRatioWorst = 99;
      var maxCrack = 0, crackLim = (r.env && r.env.wLim) || 0.3;
      r.zones.forEach(function (z) {
        maxEtaM = Math.max(maxEtaM, z.top.etaM, z.bot.etaM);
        maxEtaV = Math.max(maxEtaV, z.shear.etaV);
        minRho = Math.min(minRho, z.top.rhoReal, z.bot.rhoReal);
        var tEff = (z.top.rhoEffReal != null) ? z.top.rhoEffReal : z.top.rhoReal;
        var bEff = (z.bot.rhoEffReal != null) ? z.bot.rhoEffReal : z.bot.rhoReal;
        maxRhoEff = Math.max(maxRhoEff, tEff, bEff);
        rhoMinLim = Math.max(rhoMinLim, z.top.rhoMin, z.bot.rhoMin);
        maxRows = Math.max(maxRows, z.top.bar.rowCount || 1, z.bot.bar.rowCount || 1);
        minSn = Math.min(minSn, z.top.bar.sn || 999, z.bot.bar.sn || 999);
        snMinLim = Math.max(snMinLim, z.top.bar.snMin || 25, z.bot.bar.snMin || 25);
        if (!z.top.bar.spacingOk || !z.bot.bar.spacingOk || (z.top.bar.rowCount || 1) > 3 || (z.bot.bar.rowCount || 1) > 3) { layoutAllOk = false; }
        if (z.top.rhoReal + 1e-6 < z.top.rhoMin || z.bot.rhoReal + 1e-6 < z.bot.rhoMin || z.top.rhoMax25Ok === false || z.bot.rhoMax25Ok === false || z.top.rhoMaxOk === false || z.bot.rhoMaxOk === false) { rhoAllOk = false; }
        [z.top, z.bot].forEach(function (sd) {
          if (sd.Md > 1e-4) {
            var xL = sd.xiLim || sd.xib || 0.518;
            var xR = (sd.xRaw != null ? Math.max(0, sd.xRaw) : sd.xReal) / Math.max(sd.h0, 1e-9);
            var rr = xR / Math.max(xL, 1e-9);
            if (rr >= xiRatioMax) {
              xiRatioMax = rr;
              xiCtrlLim = xL;
              xiCtrlVal = xR;
              rhoMaxSeisRef = sd.rhoMaxSeis || rhoMaxSeisRef;
            }
            if (sd.xiLimOk === false) { xiLimAllOk = false; }
          }
        });
        if (z.botTopMin > 0) {
          botTopMinShow = Math.max(botTopMinShow, z.botTopMin);
          botTopRatioWorst = Math.min(botTopRatioWorst, z.botTopRatio);
          if (z.botTopOk === false) { botTopAllOk = false; }
        }
        maxCrack = Math.max(maxCrack, z.crack.wmax || 0);
        crackLim = z.crack.wLim || crackLim;
      });
      var bendCapOkS = (r.bendCapOk !== undefined) ? !!r.bendCapOk : r.zones.every(function (z) { return z.top.capOk && z.bot.capOk; });
      var dfS = r.deflDetail || { val: r.defl || 0, lim: r.deflAllow || 1, limDen: 200, ok: r.deflOk !== false };
      var deflRatio = dfS.lim > 0 ? (dfS.val / dfS.lim) : 0;
      var crackRatio = crackLim > 0 ? (maxCrack / crackLim) : 0;
      var coverMinB = (r.env && r.env.cBeam) || r.geom.c;
      var coverOkB = r.geom.c >= coverMinB;
      var seisLblS = (r.seismic && r.seismic.label) || "非抗震";

      h.push('<div class="cb-sec"><h3>3. 承载力、抗震配筋率、构造、挠度与裂缝验算汇总</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl"><thead><tr><th>验算项目</th><th>计算结果</th><th>规范限值</th><th>利用比</th><th>判定</th></tr></thead><tbody>'
        + '<tr><td>正截面受弯承载力（三区段最不利）</td><td><b>ηM = ' + fx(maxEtaM, 3) + '</b></td><td>≤ 1.000（Mu ≥ Md）</td><td>' + barMeter(maxEtaM, bendCapOkS) + '</td><td>' + badge(bendCapOkS) + '</td></tr>'
        + '<tr><td>抗震受压区高度 / 对应最大配筋率</td><td><b>x/h0 = ' + fx(xiCtrlVal, 3) + '</b>（ρmax,抗震=' + fx(rhoMaxSeisRef * 100, 2) + '%）</td><td>≤ ' + fx(xiCtrlLim, 3) + '（' + esc(seisLblS) + '，GB 50011 §6.3.3）</td><td>' + barMeter(xiRatioMax, xiLimAllOk) + '</td><td>' + badge(xiLimAllOk) + '</td></tr>'
        + '<tr><td>纵筋最小 / 2.5% 最大配筋率</td><td>ρmin实=' + fx(minRho * 100, 2) + '% · <b>ρeff,max=' + fx(maxRhoEff * 100, 2) + '%</b></td><td>ρ≥' + fx(rhoMinLim * 100, 2) + '% 且 ρeff≤' + fx(rhoMaxLimB * 100, 2) + '%</td><td>' + barMeter(maxRhoEff / rhoMaxLimB, rhoAllOk) + '</td><td>' + badge(rhoAllOk) + '</td></tr>'
        + (botTopMinShow > 0 ? ('<tr><td>梁端底顶纵筋面积比（GB 50011 §6.3.3）</td><td><b>As,底/As,顶 = ' + fx(botTopRatioWorst, 2) + '</b></td><td>≥ ' + fx(botTopMinShow, 2) + '（' + esc(seisLblS) + '）</td><td>' + barMeter(botTopMinShow / Math.max(botTopRatioWorst, 1e-6), botTopAllOk) + '</td><td>' + badge(botTopAllOk) + '</td></tr>') : '')
        + '<tr><td>斜截面受剪（三区段最不利）</td><td><b>ηV = ' + fx(maxEtaV, 3) + '</b>（' + esc(r.stirrup ? r.stirrup.text : "") + '）</td><td>≤ 1.000（Vu ≥ Vd）</td><td>' + barMeter(maxEtaV, !!r.shearOk) + '</td><td>' + badge(!!r.shearOk) + '</td></tr>'
        + '<tr><td>排布与水平净距 / 保护层</td><td>' + maxRows + '排 · sn=' + fx(minSn, 0) + 'mm · c=' + fx(r.geom.c, 0) + 'mm</td><td>≤3排 · sn≥' + fx(snMinLim, 0) + ' · c≥' + fx(coverMinB, 0) + 'mm</td><td>' + barMeter(maxRows / 3, layoutAllOk && coverOkB) + '</td><td>' + badge(layoutAllOk && coverOkB) + '</td></tr>'
        + '<tr><td>整梁长期挠度 f</td><td><b>' + fx(dfS.val, 2) + ' mm</b></td><td>[f] = ' + fx(dfS.lim, 2) + ' mm (L/' + (dfS.limDen || 200) + ')</td><td>' + barMeter(deflRatio, !!dfS.ok) + '</td><td>' + badge(!!dfS.ok) + '</td></tr>'
        + '<tr><td>最大裂缝宽度 wmax</td><td><b>' + fx(maxCrack, 3) + ' mm</b></td><td>[w] = ' + fx(crackLim, 2) + ' mm</td><td>' + barMeter(crackRatio, !!r.crackOk) + '</td><td>' + badge(!!r.crackOk) + '</td></tr>'
        + (r.torsion ? ('<tr id="cb-beam-torsion" class="' + (r.torsion.ok ? '' : 'cb-fail-target or-row-fail') + '"><td>弯剪扭联合验算（GB 50010 §6.4）</td><td><b>T = ' + fx(r.torsion.T, 2) + ' kN·m</b>' + (r.torsion.isMinor ? '（构造抗扭）' : (' · ' + esc(r.torsion.waistText))) + '</td><td>剪扭截面比 ≤ 1.000</td><td>' + barMeter(r.torsion.secRatio || 0, !!r.torsion.ok) + '</td><td>' + badge(!!r.torsion.ok) + '</td></tr>') : '')
        + '</tbody></table></div></div>');
      return h.join("");
    }

    // 1. 三截面结果总览表（紧凑 7 列，避免窄分栏挤字）
    h.push('<div class="cb-sec"><h3>一、三区段配筋结果总览与控制内力包络</h3>');
    h.push('<div class="cb-svg-wrap">' + drawMemberEnvelopeSVG(r, isLight) + '</div>');
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-nowrap"><thead><tr><th>控制区段</th><th>上拉 Md⁻ / 实配</th><th>下拉 Md⁺ / 实配</th><th>剪力 Vd / 箍筋</th><th>裂缝 wmax</th><th>状态</th></tr></thead><tbody>');
    r.zones.forEach(function (z) {
      h.push('<tr>'
        + '<td><b>' + esc(z.name) + '</b><div class="cb-subcell">' + esc(z.rangeText) + ' · ' + z.sampleCount + '点</div></td>'
        + '<td><b>' + esc(z.top.bar.text) + '</b> (η=' + fx(z.top.etaM, 2) + ')<div class="cb-subcell">Md⁻=' + fx(z.top.Md, 1) + ' @' + fx(z.forces.top.x, 2) + 'm · ' + esc(z.forces.top.comboId) + '</div></td>'
        + '<td><b>' + esc(z.bot.bar.text) + '</b> (η=' + fx(z.bot.etaM, 2) + ')<div class="cb-subcell">Md⁺=' + fx(z.bot.Md, 1) + ' @' + fx(z.forces.bot.x, 2) + 'm · ' + esc(z.forces.bot.comboId) + '</div></td>'
        + '<td><b>' + esc(z.shear.stir.text) + '</b> (η=' + fx(z.shear.etaV, 2) + ')<div class="cb-subcell">Vd=' + fx(z.shear.Vd, 1) + ' @' + fx(z.forces.shear.x, 2) + 'm · ' + esc(z.forces.shear.comboId) + '</div></td>'
        + '<td>' + fx(z.crack.wmax, 3) + ' mm<div class="cb-subcell">≤' + fx(z.crack.wLim, 2) + 'mm</div></td>'
        + '<td style="text-align:center">' + (z.ok ? badge(true, "✔") : '<span class="cb-badge fail cb-jump-badge" data-cb-jump="#cb-zone-' + esc(z.key) + '" title="点击跳转到该区段超限明细">✘ ↘</span>') + '</td></tr>');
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
      h.push('<div id="cb-zone-' + esc(z.key) + '" class="cb-zone-card ' + (z.ok ? "ok" : "fail cb-fail-target") + '">');
      h.push('<div class="cb-zc-head"><div class="cb-zc-title">2.' + (idx + 1) + ' ' + esc(z.name) + ' ' + esc(z.rangeText) + '</div><div>' + badge(z.ok, "✔ 本截面通过", "✘ 本截面不满足") + '</div></div>');
      h.push(renderBeamZoneEditor(z));
      h.push('<div class="cb-zc-visual">');
      h.push('<div class="cb-zc-svg">' + drawBeamSectionSVG(z, r.geom, r.rb, isLight) + '</div>');
      var topRhoEff = (z.top.rhoEffReal != null ? z.top.rhoEffReal : z.top.rhoReal) * 100;
      var botRhoEff = (z.bot.rhoEffReal != null ? z.bot.rhoEffReal : z.bot.rhoReal) * 100;
      h.push('<div class="cb-zc-kpis">'
        + '<div class="cb-kpi"><span>上部纵筋</span><b>' + esc(z.top.bar.text) + '</b><em>As=' + fx(z.top.bar.area, 0) + ' / 需' + fx(z.top.asNeed, 0) + ' mm² · ρeff=' + fx(topRhoEff, 2) + '%</em></div>'
        + '<div class="cb-kpi"><span>上部抗弯</span><b>Mu=' + fx(z.top.Mu, 1) + ' kN·m</b><em>Md⁻=' + fx(z.top.Md, 1) + ' · η=' + fx(z.top.etaM, 3) + (z.top.overLimit ? ' · 超配筋限值' : '') + '</em></div>'
        + '<div class="cb-kpi"><span>下部纵筋</span><b>' + esc(z.bot.bar.text) + '</b><em>As=' + fx(z.bot.bar.area, 0) + ' / 需' + fx(z.bot.asNeed, 0) + ' mm² · ρeff=' + fx(botRhoEff, 2) + '%</em></div>'
        + '<div class="cb-kpi"><span>下部抗弯</span><b>Mu=' + fx(z.bot.Mu, 1) + ' kN·m</b><em>Md⁺=' + fx(z.bot.Md, 1) + ' · η=' + fx(z.bot.etaM, 3) + (z.bot.overLimit ? ' · 超配筋限值' : '') + '</em></div>'
        + '<div class="cb-kpi"><span>斜截面抗剪</span><b>Vu=' + fx(z.shear.Vu, 1) + ' kN</b><em>Vd=' + fx(z.shear.Vd, 1) + ' · ' + esc(z.shear.stir.text) + '</em></div>'
        + '<div class="cb-kpi"><span>裂缝宽度</span><b>' + fx(z.crack.wmax, 3) + ' mm</b><em>限值 ≤ ' + fx(z.crack.wLim, 2) + ' mm</em></div>'
        + '</div>');
      h.push('</div>');
      h.push('<div class="cb-steps">');
      h.push(renderBeamFlexSteps("top", z.top, z.forces.top, r.geom, r.cc, r.rb, isDetail, z));
      h.push(renderBeamFlexSteps("bot", z.bot, z.forces.bot, r.geom, r.cc, r.rb, isDetail, z));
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
    h.push('<div id="cb-beam-defl" class="cb-sec' + (df.ok ? '' : ' cb-fail-target') + '"><h3>三、整梁受弯挠度验算</h3><div class="cb-steps">' + eqStep("短期/长期刚度与挠度限值复核", "GB 50010 §7.2.2 / §7.2.3 / 表3.4.3", dfLines) + '</div></div>');

    // 4. 整梁弯剪扭联合验算（GB 50010 §6.4）
    if (r.torsion) {
      var tor = r.torsion;
      var torLines = [];
      torLines.push('控制内力（同组合同步提取）：<code>T = <b>' + fx(tor.T, 2) + ' kN·m</b></code>，同组合剪力 <code>V = ' + fx(tor.V, 2) + ' kN</code>；抗扭塑性抵抗矩 <code>Wt = ' + (tor.Wt / 1e6).toFixed(3) + '×10⁶ mm³</code>，临界扭矩 <code>Tcr = 0.175·ft·Wt = ' + fx(tor.Tcrit, 2) + ' kN·m</code>');
      torLines.push('剪扭截面限制条件（GB 50010 §6.4.1）：<code>V/(b·h0) + T/(0.8Wt)</code> 与限值 <code>0.25·βc·fc/γRE</code> 之比 = <b>' + fx(tor.secRatio, 3) + '</b> ' + (tor.secOk ? '≤' : '＞') + ' 1.000 ' + badge(!!tor.secOk));
      if (tor.isMinor) {
        torLines.push('判定：<code>T ≤ Tcr</code>，属于可忽略扭转或构造抗扭，按构造配置腰筋即可。');
      } else {
        torLines.push('剪扭相关性系数：<code>βt = ' + fx(tor.betaT, 3) + '</code>；抗扭单肢箍筋需求 <code>Ast1/s = ' + fx(tor.ast1_s, 3) + ' mm²/mm</code>（已计入箍筋总需求 <code>+2·Ast1/s</code> 自动多肢选筋）');
        torLines.push('受扭纵筋：<code>Astl = ' + fx(tor.Astl, 0) + ' mm²</code> → 推荐对称受扭腰筋 <b>' + esc(tor.waistText) + '</b> ' + badge(!!tor.ok));
      }
      h.push('<div id="cb-beam-torsion" class="cb-sec' + (tor.ok ? '' : ' cb-fail-target') + '"><h3>四、整梁弯剪扭联合验算</h3><div class="cb-steps">' + eqStep("剪扭截面控制条件与抗扭配筋（GB 50010 §6.4）", "GB 50010 §6.4.1 / §6.4.4", torLines) + '</div></div>');
    }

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
    var pmmEng = getColPMMEngine();
    var wz = r.worstZone || r.zones[0];
    var h = [];

    function colPmmSvgsHtml() {
      if (!pmmEng || !wz || !wz.pmm || !r.cage) { return ""; }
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
      return '<div class="cb-pmm-grid">'
        + '<div>' + pmmEng.drawColBiaxialSectionSVG(pmmMockRes, pal) + '</div>'
        + '<div>' + pmmEng.drawColPMCurveSVG(pmmMockRes, pal) + '</div>'
        + '<div>' + pmmEng.drawColMxMyContourSVG(pmmMockRes, pal) + '</div>'
        + '</div>';
    }

    if (!isDetail) {
      // === 简明汇总模式（配图 + 工具箱简洁版汇总表） ===
      h.push('<div class="cb-sec"><h3>1. 内力包络与双向偏压 PMM 配图（最不利截面：' + esc(wz ? wz.name : "—") + '）</h3>');
      h.push('<div class="cb-svg-wrap">' + drawMemberEnvelopeSVG(r, isLight) + '</div>');
      var pmmSvgs = colPmmSvgsHtml();
      if (pmmSvgs) { h.push(pmmSvgs); }
      h.push('</div>');

      h.push('<div class="cb-sec"><h3>2. 三区段内力与双向配筋方案总览</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-nowrap"><thead><tr><th>控制区段</th><th>区间范围</th><th>轴力 Nd (kN)</th><th>弯矩 Mx (kN·m)</th><th>弯矩 My (kN·m)</th><th>轴压比 μN</th><th>PMM η</th><th>抗剪 ηV</th><th>状态</th></tr></thead><tbody>');
      r.zones.forEach(function (z) {
        h.push('<tr><td><b>' + esc(z.name) + '</b></td><td>' + esc(z.rangeText) + '</td>'
          + '<td>' + fx(z.Nd, 1) + '</td><td>' + fx(z.Mx, 2) + '</td><td>' + fx(z.My, 2) + '</td>'
          + '<td>' + fx(z.muN, 3) + ' / ' + fx(z.muLim, 2) + '</td>'
          + '<td><b>' + fx(z.etaPMM, 3) + '</b></td>'
          + '<td>' + fx(z.shear.etaBiShear, 3) + '</td>'
          + '<td style="text-align:center">' + badge(z.ok, "✔", "✘") + '</td></tr>');
      });
      h.push('</tbody></table></div>');
      if (r.cage) {
        h.push('<div class="cb-kv-grid">'
          + '<div><span>实配四边纵筋</span><b>' + esc(r.cage.text) + '（As=' + fx(r.cage.asTotal, 0) + ' mm², ρ=' + fx(r.rhoAllActual * 100, 2) + '%）</b></div>'
          + '<div><span>实配柱箍筋</span><b>' + esc(r.stirrup ? r.stirrup.text : "—") + '</b></div>'
          + '<div><span>控制截面（' + esc(wz ? wz.name : "—") + '）</span><b>M*=' + fx(wz ? wz.MresAmp : 0, 1) + ' / Muα=' + fx(wz && wz.pmm ? wz.pmm.McapRes : 0, 1) + ' kN·m</b></div>'
          + '</div>');
      }
      h.push('</div>');

      var maxMuN = 0, muLimC = wz ? wz.muLim : 0.85, maxEtaPMM = 0, maxEtaVC = 0;
      r.zones.forEach(function (z) {
        maxMuN = Math.max(maxMuN, z.muN || 0);
        muLimC = z.muLim || muLimC;
        maxEtaPMM = Math.max(maxEtaPMM, z.etaPMM || 0);
        maxEtaVC = Math.max(maxEtaVC, z.shear ? z.shear.etaBiShear : 0);
      });
      var coverMinC = (r.env && r.env.cCol) || r.geom.c;
      var coverOkC = r.geom.c >= coverMinC;
      var rhoOkC = !!r.minRebarOk && (r.rhoAllActual <= 0.05 + 1e-6);
      var minClrC = r.cage ? Math.min(r.cage.clearX, r.cage.clearY) : 0;
      var snMinC = r.cage ? r.cage.snMin : 50;
      var layoutOkC = r.cage ? (!!r.cage.layoutOk && coverOkC) : coverOkC;

      h.push('<div class="cb-sec"><h3>3. 承载力、轴压比与构造验算汇总</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl"><thead><tr><th>验算项目</th><th>计算结果</th><th>规范限值</th><th>利用比</th><th>判定</th></tr></thead><tbody>'
        + '<tr><td>双向偏压 PMM 包络</td><td><b>ηPMM = ' + fx(maxEtaPMM, 3) + '</b>（K=' + fx(maxEtaPMM > 1e-6 ? 1 / maxEtaPMM : 99, 2) + '）</td><td>≤ 1.000</td><td>' + barMeter(maxEtaPMM, !!r.bendOk) + '</td><td>' + badge(!!r.bendOk) + '</td></tr>'
        + '<tr><td>柱轴压比 μN</td><td><b>' + fx(maxMuN, 3) + '</b></td><td>≤ ' + fx(muLimC, 2) + '（' + esc(r.seismic.label) + '）</td><td>' + barMeter(muLimC > 0 ? maxMuN / muLimC : 0, !!r.axialOk) + '</td><td>' + badge(!!r.axialOk) + '</td></tr>'
        + '<tr><td>双向斜截面受剪 ηV</td><td><b>ηV = ' + fx(maxEtaVC, 3) + '</b>（' + esc(r.stirrup ? r.stirrup.text : "") + '）</td><td>≤ 1.000</td><td>' + barMeter(maxEtaVC, !!r.shearOk) + '</td><td>' + badge(!!r.shearOk) + '</td></tr>'
        + '<tr><td>全截面配筋率 ρ总</td><td>' + fx(r.rhoAllActual * 100, 2) + '%（' + esc(r.cage ? r.cage.shortText : "") + '）</td><td>' + fx(r.rhoAllMin * 100, 2) + '% ≤ ρ ≤ 5.00%</td><td>' + barMeter(r.rhoAllActual / 0.05, rhoOkC) + '</td><td>' + badge(rhoOkC) + '</td></tr>'
        + '<tr><td>纵筋净距与保护层</td><td>B:' + fx(r.cage ? r.cage.clearX : 0, 0) + ' / H:' + fx(r.cage ? r.cage.clearY : 0, 0) + ' mm · c=' + fx(r.geom.c, 0) + ' mm</td><td>sn ≥ ' + fx(snMinC, 0) + ' mm · c ≥ ' + fx(coverMinC, 0) + ' mm</td><td>' + barMeter(minClrC > 0 ? snMinC / minClrC : 1, layoutOkC) + '</td><td>' + badge(layoutOkC) + '</td></tr>'
        + '</tbody></table></div></div>');
      return h.join("");
    }

    h.push('<div class="cb-sec"><h3>一、全柱内力包络与三区段控制结果</h3>');
    h.push('<div class="cb-svg-wrap">' + drawMemberEnvelopeSVG(r, isLight) + '</div>');
    h.push(renderColTuner(r));

    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-nowrap"><thead><tr><th>控制区段</th><th>区间范围</th><th>轴力 Nd (kN)</th><th>弯矩 Mx (kN·m)</th><th>弯矩 My (kN·m)</th><th>控制组合</th><th>轴压比 μN</th><th>PMM 利用比 η</th><th>抗剪 ηV</th><th>状态</th></tr></thead><tbody>');
    r.zones.forEach(function (z) {
      h.push('<tr><td><b>' + esc(z.name) + '</b></td><td>' + esc(z.rangeText) + '</td>'
        + '<td>' + fx(z.Nd, 1) + '</td><td>' + fx(z.Mx, 2) + '</td><td>' + fx(z.My, 2) + '</td>'
        + '<td>' + esc(z.forces.ctrl.comboId) + '<div class="cb-subcell">x=' + fx(z.forces.ctrl.x, 2) + 'm</div></td>'
        + '<td>' + fx(z.muN, 3) + ' / ' + fx(z.muLim, 2) + '</td>'
        + '<td><b>' + fx(z.etaPMM, 3) + '</b></td>'
        + '<td>' + fx(z.shear.etaBiShear, 3) + '</td>'
        + '<td>' + badge(z.ok, "✔", "✘") + '</td></tr>');
    });
    h.push('</tbody></table></div></div>');

    // PMM 专业矢量图组（最不利控制截面）
    var pmmDetHtml = colPmmSvgsHtml();
    if (pmmDetHtml) {
      h.push('<div class="cb-sec"><h3>二、最不利截面（' + esc(wz.name) + '）双向偏压 PMM 纤维截面包络图</h3>');
      h.push(pmmDetHtml + '</div>');
    }

    // 三区段逐一详细推导
    h.push('<div class="cb-sec"><h3>三、柱底 / 柱中 / 柱顶三截面详细验算过程</h3>');
    r.zones.forEach(function (z, idx) {
      h.push('<div id="cb-col-zone-' + esc(z.key) + '" class="cb-zone-card ' + (z.ok ? "ok" : "fail cb-fail-target") + '">');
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
        if (r.effLen && isFinite(r.effLen.LuX) && isFinite(r.effLen.LuY)) {
          pmmLines.push('双向无支撑与计算长度（' + esc(r.effLen.codeRef || 'GB 50010') + '）：<code>l0x = ' + fx(r.effLen.muX, 2) + '×Lu,x(' + fx(r.effLen.LuX, 2) + 'm) = ' + fx((z.l0x || z.l0), 0) + ' mm</code>，<code>l0y = ' + fx(r.effLen.muY, 2) + '×Lu,y(' + fx(r.effLen.LuY, 2) + 'm) = ' + fx((z.l0y || z.l0), 0) + ' mm</code>，<code>l0x/h = ' + fx(z.slendX, 2) + '</code>，<code>l0y/b = ' + fx(z.slendY, 2) + '</code> → 稳定系数 <code>φ = ' + fx(z.phi, 3) + '</code>' + (r.effLen.note ? ('<br><span style="color:' + pal.dim + '">' + esc(r.effLen.note) + '</span>') : ''));
        } else {
          pmmLines.push('计算长度与稳定：<code>l0 = ' + fx(r.l0Factor, 2) + '×L = ' + fx(z.l0, 0) + ' mm</code>，<code>l0/h = ' + fx(z.slendX, 2) + '</code>，<code>l0/b = ' + fx(z.slendY, 2) + '</code> → 稳定系数 <code>φ = ' + fx(z.phi, 3) + '</code>');
        }
        pmmLines.push('附加偏心与二阶效应：<code>ea,x = max(20, h/30) = ' + fx(z.eaX, 1) + ' mm</code>，<code>ηns,x = ' + fx(z.etaNsX, 3) + '</code>，<code>ηns,y = ' + fx(z.etaNsY, 3) + '</code> → 设计放大弯矩 <code>Mx* = <b>' + fx(z.MxAmp, 2) + ' kN·m</b></code>，<code>My* = <b>' + fx(z.MyAmp, 2) + ' kN·m</b></code>');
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

  /* ==================== 6. 钢构件三区段计算书（含截面与应力比配图） ==================== */

  function drawSteelFallbackSectionSVG(r, isLight) {
    var pal = palette(isLight);
    var sec = r.sec || {};
    var W = 236, H = 196;
    var cx = W / 2, cy = 98;
    var s = '<svg class="cb-svg cb-sec-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="' + pal.bg + '" stroke="' + pal.border + '" stroke-width="1"/>';
    s += '<text x="10" y="16" fill="' + pal.text + '" font-size="10.2" font-weight="700">钢构件截面示意 · ' + esc(r.mat || "") + '</text>';
    s += '<line x1="36" y1="' + cy + '" x2="' + (W - 36) + '" y2="' + cy + '" stroke="' + pal.dim + '" stroke-width="0.8" stroke-dasharray="4,3"/>';
    s += '<line x1="' + cx + '" y1="30" x2="' + cx + '" y2="166" stroke="' + pal.dim + '" stroke-width="0.8" stroke-dasharray="4,3"/>';
    var strokeCol = r.ok ? pal.accent : pal.fail;
    if (sec.type === "circle") {
      s += '<circle cx="' + cx + '" cy="' + cy + '" r="46" fill="' + pal.compFill + '" stroke="' + strokeCol + '" stroke-width="1.8"/>';
      s += '<text x="' + cx + '" y="166" text-anchor="middle" fill="' + pal.text + '" font-size="9.5" font-weight="600">D=' + fx((sec.d || 0.3) * 1000, 0) + ' mm</text>';
    } else if (sec.type === "pipe") {
      var dMmP = (sec.d || 0.219) * 1000, tMmP = (sec.t || 0.008) * 1000;
      var rOut = 46, rIn = Math.max(12, rOut * (1 - 2 * tMmP / Math.max(dMmP, 20)));
      s += '<circle cx="' + cx + '" cy="' + cy + '" r="' + rOut + '" fill="' + pal.compFill + '" stroke="' + strokeCol + '" stroke-width="1.8"/>';
      s += '<circle cx="' + cx + '" cy="' + cy + '" r="' + rIn.toFixed(1) + '" fill="' + pal.bg + '" stroke="' + strokeCol + '" stroke-width="1.3"/>';
      s += '<text x="' + cx + '" y="166" text-anchor="middle" fill="' + pal.text + '" font-size="9.5" font-weight="600">Ø' + fx(dMmP, 0) + '×' + fx(tMmP, 1) + ' mm</text>';
    } else if (sec.type === "box") {
      var hMmB = (sec.h || 0.3) * 1000, bMmB = (sec.b || 0.3) * 1000;
      var twMmB = (sec.tw || sec.t || 0.01) * 1000, tfMmB = (sec.tf || sec.t || sec.tw || 0.01) * 1000;
      var scB = Math.min(104 / Math.max(hMmB, 50), 96 / Math.max(bMmB, 50));
      var bhB = Math.max(52, hMmB * scB), bwB = Math.max(40, bMmB * scB);
      var twpB = clamp(twMmB * scB, 4, bwB * 0.25), tfpB = clamp(tfMmB * scB, 4, bhB * 0.25);
      s += '<rect x="' + (cx - bwB / 2).toFixed(1) + '" y="' + (cy - bhB / 2).toFixed(1) + '" width="' + bwB.toFixed(1) + '" height="' + bhB.toFixed(1) + '" fill="' + pal.compFill + '" stroke="' + strokeCol + '" stroke-width="1.7"/>';
      s += '<rect x="' + (cx - bwB / 2 + twpB).toFixed(1) + '" y="' + (cy - bhB / 2 + tfpB).toFixed(1) + '" width="' + Math.max(6, bwB - 2 * twpB).toFixed(1) + '" height="' + Math.max(6, bhB - 2 * tfpB).toFixed(1) + '" fill="' + pal.bg + '" stroke="' + strokeCol + '" stroke-width="1.2"/>';
      s += '<text x="' + cx + '" y="166" text-anchor="middle" fill="' + pal.text + '" font-size="9.2" font-weight="600">□' + fx(hMmB, 0) + '×' + fx(bMmB, 0) + '×' + fx(twMmB, 1) + ' mm</text>';
    } else if (sec.type === "I") {
      var hMm = (sec.h || 0.4) * 1000, bMm = (sec.b || 0.2) * 1000;
      var sc = Math.min(108 / Math.max(hMm, 50), 96 / Math.max(bMm, 50));
      var bh = Math.max(54, hMm * sc), bw = Math.max(36, bMm * sc);
      var twp = clamp((sec.tw || 0.008) * 1000 * sc, 4, bw * 0.25);
      var tfp = clamp((sec.tf || 0.012) * 1000 * sc, 4, bh * 0.22);
      var xL = cx - bw / 2, xR = cx + bw / 2, yT = cy - bh / 2, yB = cy + bh / 2;
      var ptsH = [
        [xL, yT], [xR, yT], [xR, yT + tfp], [cx + twp / 2, yT + tfp],
        [cx + twp / 2, yB - tfp], [xR, yB - tfp], [xR, yB], [xL, yB],
        [xL, yB - tfp], [cx - twp / 2, yB - tfp], [cx - twp / 2, yT + tfp], [xL, yT + tfp]
      ].map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ");
      s += '<polygon points="' + ptsH + '" fill="' + pal.compFill + '" stroke="' + strokeCol + '" stroke-width="1.6"/>';
      s += '<text x="' + (xL - 6) + '" y="' + (cy + 3) + '" text-anchor="end" fill="' + pal.text + '" font-size="9.2" font-weight="600">H=' + fx(hMm, 0) + '</text>';
      s += '<text x="' + cx + '" y="' + (yB + 13) + '" text-anchor="middle" fill="' + pal.text + '" font-size="9.2" font-weight="600">B=' + fx(bMm, 0) + '</text>';
    } else {
      var bhR = 96, bwR = 64;
      s += '<rect x="' + (cx - bwR / 2) + '" y="' + (cy - bhR / 2) + '" width="' + bwR + '" height="' + bhR + '" fill="' + pal.compFill + '" stroke="' + strokeCol + '" stroke-width="1.6"/>';
      s += '<text x="' + cx + '" y="166" text-anchor="middle" fill="' + pal.text + '" font-size="9.2" font-weight="600">' + fx((sec.b || 0.2) * 1000, 0) + '×' + fx((sec.h || 0.3) * 1000, 0) + ' mm</text>';
    }
    s += '<text x="10" y="186" fill="' + (r.ok ? pal.ok : pal.fail) + '" font-size="9.2" font-weight="700">最不利应力比 η = ' + fx(r.ratio, 3) + '（f=' + fx(r.allow, 0) + ' MPa）</text>';
    s += '</svg>';
    return s;
  }

  function renderSteelBody(m, r, opts) {
    var isLight = !!(opts && opts.isLight);
    var isDetail = !opts || opts.detailMode !== "simple";
    var steelEng = getSteelEngine();
    var zones = r.zones || [];
    var wz = zones.reduce(function (a, b2) { return (!a || b2.ratio > a.ratio) ? b2 : a; }, zones[0] || null);
    var pal = palette(isLight);
    var isCol = (r.kind === "col" || r.kind === "brace");
    var el = r.effLen || null;
    var h = [];

    function steelDiagramsHtml() {
      var out = '<div class="cb-svg-wrap">' + drawMemberEnvelopeSVG(r, isLight) + '</div>';
      if (steelEng && steelEng.renderSteelSVG && wz && wz.tbRes) {
        out += steelEng.renderSteelSVG(wz.tbRes, pal);
      } else {
        out += '<div class="cb-svg-wrap">' + drawSteelFallbackSectionSVG(r, isLight) + '</div>';
      }
      return out;
    }

    function fmtK(v) { return (v == null || !isFinite(v)) ? "—" : fx(v, 3); }

    function effLenHtml(secTitle) {
      if (!el) { return ""; }
      var out = '<div class="cb-sec"><h3>' + esc(secTitle) + '</h3>';
      out += '<div class="cb-kv-grid">'
        + '<div><span>框架侧移类型</span><b>' + esc(el.swayLabel || (el.swayMode === "nonsway" ? "无侧移框架" : "有侧移框架")) + '</b></div>'
        + '<div><span>强轴平面（x）</span><b>' + (isFinite(el.LuX) ? ('Lu,x=' + fx(el.LuX, 2) + 'm · ') : '') + 'K1x=' + fmtK(el.K1x) + ' / K2x=' + fmtK(el.K2x) + ' → μx=' + fx(el.muX, 3) + '（l0x=' + fx(el.l0x, 2) + ' m）</b></div>'
        + '<div><span>弱轴平面（y）</span><b>' + (isFinite(el.LuY) ? ('Lu,y=' + fx(el.LuY, 2) + 'm · ') : '') + 'K1y=' + fmtK(el.K1y) + ' / K2y=' + fmtK(el.K2y) + ' → μy=' + fx(el.muY, 3) + '（l0y=' + fx(el.l0y, 2) + ' m）</b></div>'
        + '<div><span>长细比限值 [λ]</span><b>' + (r.lamLim || 150) + (r.seismic && r.seismic.id && r.seismic.id !== "none" ? ('（' + esc(r.seismic.label) + '）') : '（非抗震受压）') + '</b></div>'
        + '</div>';
      if (el.note) {
        out += '<div style="margin-top:5px;font-size:11px;color:' + (el.mechanism ? pal.fail : pal.dim) + '">说明：' + esc(el.note) + '</div>';
      }
      out += '</div>';
      return out;
    }

    function zoneSummaryTableHtml() {
      var t = '<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-nowrap"><thead><tr>';
      if (isCol) {
        t += '<th>控制区段</th><th>区间范围</th><th>N (kN, 压+)</th><th>Mx (kN·m)</th><th>My (kN·m)</th><th>Vy/Vx (kN)</th><th>控制组合</th><th>σ (MPa)</th><th>τ (MPa)</th><th>综合比 η</th><th>状态</th>';
      } else {
        t += '<th>控制区段</th><th>区间范围</th><th>M (kN·m)</th><th>N (kN, 压+)</th><th>V (kN)</th><th>控制组合</th><th>σ (MPa)</th><th>τ (MPa)</th><th>综合比 η</th><th>状态</th>';
      }
      t += '</tr></thead><tbody>';
      zones.forEach(function (z) {
        if (isCol) {
          var mxV = z.Mx != null ? z.Mx : z.M;
          var myV = z.My != null ? z.My : 0;
          var vTxt = fx(z.Vy != null ? z.Vy : z.V, 1) + ' / ' + fx(z.Vx || 0, 1);
          t += '<tr><td><b>' + esc(z.name) + '</b></td><td>' + esc(z.rangeText) + '</td>'
            + '<td><b>' + fx(z.N, 2) + '</b></td><td>' + fx(mxV, 2) + '</td><td>' + fx(myV, 2) + '</td><td>' + vTxt + '</td>'
            + '<td class="cb-cell-wrap">' + esc(z.comboM) + '</td><td>' + fx(z.sigma, 1) + '</td><td>' + fx(z.tau, 1) + '</td>'
            + '<td><b>' + fx(z.ratio, 3) + '</b></td><td style="text-align:center">' + badge(z.ok, "✔", "✘") + '</td></tr>';
        } else {
          t += '<tr><td><b>' + esc(z.name) + '</b></td><td>' + esc(z.rangeText) + '</td>'
            + '<td>' + fx(z.M, 2) + '</td><td>' + fx(z.N, 2) + '</td><td>' + fx(z.V, 2) + '</td>'
            + '<td class="cb-cell-wrap">' + esc(z.comboM) + '</td><td>' + fx(z.sigma, 1) + '</td><td>' + fx(z.tau, 1) + '</td>'
            + '<td><b>' + fx(z.ratio, 3) + '</b></td><td style="text-align:center">' + badge(z.ok, "✔", "✘") + '</td></tr>';
        }
      });
      t += '</tbody></table></div>';
      return t;
    }

    if (!isDetail) {
      // === 简明汇总模式 ===
      h.push('<div class="cb-sec"><h3>1. 内力包络、应力比与截面配图' + (wz ? ('（控制区段：' + esc(wz.name) + '）') : '') + '</h3>');
      h.push(steelDiagramsHtml());
      h.push('</div>');

      if (el) { h.push(effLenHtml("2. 钢框架柱计算长度（GB 50017 §8.3.1 & 附录E）")); }

      h.push('<div class="cb-sec"><h3>' + (el ? "3" : "2") + '. 三区段控制内力与应力比汇总</h3>');
      h.push(zoneSummaryTableHtml());
      h.push('</div>');

      h.push('<div class="cb-sec"><h3>' + (el ? "4" : "3") + '. 强度、整体稳定、局部稳定与长细比验算汇总</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th>利用比</th><th>判定</th></tr></thead><tbody>');
      if (wz && wz.tbRes) {
        var tb = wz.tbRes, st = tb.strength, sb = tb.stability, loc = tb.local, sl = tb.slender;
        h.push('<tr><td>正应力（含翘曲 σω）</td><td><b>' + fx(st.sigTotal, 1) + ' MPa</b></td><td>f = ' + tb.mat.f + ' MPa（γx=' + fx(tb.plastic.gammaX, 2) + ', γy=' + fx(tb.plastic.gammaY, 2) + '）</td><td>' + barMeter(st.etaNormal, st.okNormal) + ' ' + fx(st.etaNormal, 2) + '</td><td style="text-align:center">' + badge(st.okNormal) + '</td></tr>');
        h.push('<tr><td>剪扭合剪应力 τ</td><td><b>' + fx(st.tauMax, 1) + ' MPa</b></td><td>fv = ' + fx(st.fvEff, 1) + ' MPa</td><td>' + barMeter(st.etaShear, st.okShear) + ' ' + fx(st.etaShear, 2) + '</td><td style="text-align:center">' + badge(st.okShear) + '</td></tr>');
        h.push('<tr><td>折算应力 σeq</td><td><b>' + fx(st.sigEq, 1) + ' MPa</b></td><td>1.1f = ' + fx(st.sigEqAllow, 1) + ' MPa</td><td>' + barMeter(st.etaEq, st.okEq) + ' ' + fx(st.etaEq, 2) + '</td><td style="text-align:center">' + badge(st.okEq) + '</td></tr>');
        h.push('<tr><td>面内整体稳定（绕强轴）</td><td><b>η内 = ' + fx(sb.etaIn, 3) + '</b>（φx=' + fx(sb.phiX, 3) + ', βmx=' + fx(sb.betaMx, 2) + '）</td><td>≤ 1.000</td><td>' + barMeter(sb.etaIn, sb.okIn) + '</td><td style="text-align:center">' + badge(sb.okIn) + '</td></tr>');
        h.push('<tr><td>面外/侧扭整体稳定（绕弱轴）</td><td><b>η外 = ' + fx(sb.etaOut, 3) + '</b>（φy=' + fx(sb.phiY, 3) + ', φb=' + fx(sb.phiB, 3) + ', βmy=' + fx(sb.betaMy != null ? sb.betaMy : sb.betaMx, 2) + '）</td><td>≤ 1.000</td><td>' + barMeter(sb.etaOut, sb.okOut) + '</td><td style="text-align:center">' + badge(sb.okOut) + '</td></tr>');
        (loc.items || []).forEach(function (it) {
          h.push('<tr><td>局稳 · ' + esc(it.part) + '</td><td>' + fx(it.val, 1) + '（ρ=' + fx(it.rho, 2) + '）</td><td>≤ ' + fx(it.lim, 1) + '（' + esc(it.cls) + '）</td><td>' + barMeter(it.val / Math.max(it.lim, 1), it.ok) + '</td><td style="text-align:center">' + badge(it.ok) + '</td></tr>');
        });
        h.push('<tr><td>长细比 λx / λy(yz)</td><td><b>' + fx(sl.lamX, 1) + ' / ' + fx(sl.lamYZ, 1) + '</b></td><td>[λ] = ' + sl.lamLim + '</td><td>' + barMeter(sl.ratio, sl.ok) + '</td><td style="text-align:center">' + badge(sl.ok) + '</td></tr>');
      } else {
        var maxSig = wz ? wz.sigma : 0, maxTau = wz ? wz.tau : 0, fvRef = wz ? wz.fv : r.allow * 0.58;
        var etaSig = r.allow > 0 ? maxSig / r.allow : 0, etaTau = fvRef > 0 ? maxTau / fvRef : 0;
        h.push('<tr><td>压弯正应力 σ</td><td><b>' + fx(maxSig, 1) + ' MPa</b></td><td>f = ' + fx(r.allow, 0) + ' MPa</td><td>' + barMeter(etaSig, etaSig <= 1) + ' ' + fx(etaSig, 2) + '</td><td style="text-align:center">' + badge(etaSig <= 1) + '</td></tr>');
        h.push('<tr><td>抗剪应力 τ</td><td><b>' + fx(maxTau, 1) + ' MPa</b></td><td>fv = ' + fx(fvRef, 1) + ' MPa</td><td>' + barMeter(etaTau, etaTau <= 1) + ' ' + fx(etaTau, 2) + '</td><td style="text-align:center">' + badge(etaTau <= 1) + '</td></tr>');
        h.push('<tr><td>三区段综合应力比 η</td><td><b>' + fx(r.ratio, 3) + '</b></td><td>≤ 1.000</td><td>' + barMeter(r.ratio, !!r.ok) + '</td><td style="text-align:center">' + badge(!!r.ok) + '</td></tr>');
      }
      h.push('</tbody></table></div></div>');
      return h.join("");
    }

    // === 详版计算书模式 ===
    h.push('<div class="cb-sec"><h3>一、全杆件内力包络与三区段控制组合汇总</h3>');
    h.push(steelDiagramsHtml());
    h.push(zoneSummaryTableHtml());
    h.push('</div>');

    if (el) { h.push(effLenHtml("二、钢框架柱计算长度推导（GB 50017-2017 §8.3.1 & 附录E）")); }

    var secNum = el ? "三" : "二";
    h.push('<div class="cb-sec"><h3>' + secNum + '、三区段逐一规范验算明细（' + esc(r.codeSteel) + '）</h3>');
    zones.forEach(function (z, idx) {
      var tb = z.tbRes || null;
      var forceLine = isCol
        ? ('控制内力（同组合同步提取，压+拉-）：<code>N = <b>' + fx(z.N, 2) + ' kN</b></code>，<code>Mx = ' + fx(z.Mx != null ? z.Mx : z.M, 2) + ' kN·m</code>，<code>My = ' + fx(z.My || 0, 2) + ' kN·m</code>，<code>Vy = ' + fx(z.Vy != null ? z.Vy : z.V, 2) + ' kN</code>，<code>Vx = ' + fx(z.Vx || 0, 2) + ' kN</code>' + ((z.T || 0) > 1e-3 ? ('，<code>T = ' + fx(z.T, 2) + ' kN·m</code>') : '') + '（x=' + fx(z.xM, 2) + 'm，' + esc(z.comboM) + '）')
        : ('控制内力：<code>M = ' + fx(z.M, 2) + ' kN·m</code>（x=' + fx(z.xM, 2) + 'm，' + esc(z.comboM) + '），<code>N = ' + fx(z.N, 2) + ' kN</code>，<code>V = ' + fx(z.V, 2) + ' kN</code>');

      var strLines = [forceLine];
      if (tb && tb.strength) {
        var st = tb.strength;
        strLines.push('双向压弯正应力：<code>σ = |N|/Ae + Mx/(γx·Wex) + My/(γy·Wey) = ' + fx(st.sigN, 2) + ' + ' + fx(st.sigMx, 2) + ' + ' + fx(st.sigMy, 2) + (st.sigW > 0.01 ? (' + ' + fx(st.sigW, 2)) : '') + ' = <b>' + fx(st.sigTotal, 2) + ' MPa</b></code> ≤ <code>f = ' + fx(tb.mat.f, 0) + ' MPa</code>（<code>ησ = ' + fx(st.etaNormal, 3) + '</code>，γx=' + fx(tb.plastic.gammaX, 2) + ', γy=' + fx(tb.plastic.gammaY, 2) + '）');
        strLines.push('剪扭合剪应力：<code>τ = <b>' + fx(st.tauMax, 2) + ' MPa</b></code>（τVy=' + fx(st.tauVy, 1) + ', τVx=' + fx(st.tauVx, 1) + ', τt=' + fx(st.tauT, 1) + '）≤ <code>fv = ' + fx(st.fvEff, 1) + ' MPa</code>（<code>ητ = ' + fx(st.etaShear, 3) + '</code>）');
        strLines.push('腹板边缘折算应力：<code>σeq = √(σ² + 3τ²) = <b>' + fx(st.sigEq, 2) + ' MPa</b></code> ≤ <code>1.1f = ' + fx(st.sigEqAllow, 1) + ' MPa</code>（<code>ηeq = ' + fx(st.etaEq, 3) + '</code>）');
      } else {
        strLines.push('压弯强度：<code>σ = |N|/A + |M|/W = ' + fx(z.sigmaN, 2) + ' + ' + fx(z.sigmaM, 2) + ' = <b>' + fx(z.sigma, 2) + ' MPa</b></code> ≤ <code>f = ' + fx(r.allow, 0) + ' MPa</code>（<code>ησ = ' + fx(z.etaNormal, 3) + '</code>）');
        strLines.push('抗剪强度：<code>τ = <b>' + fx(z.tau, 2) + ' MPa</b></code> ≤ <code>fv = ' + fx(z.fv, 1) + ' MPa</code>（<code>ητ = ' + fx(z.etaShear, 3) + '</code>）');
      }

      var stepsHtml = eqStep("1. 截面强度验算（正应力、剪扭与折算应力）", r.codeSteel + " §6.1 / §8.1.1", strLines);

      if (tb && tb.stability) {
        var sb = tb.stability;
        var stabLines = [
          '轴压稳定系数：<code>φx = ' + fx(sb.phiX, 3) + '</code>（' + esc(tb.sec.clsX) + '类），<code>φy = ' + fx(sb.phiY, 3) + '</code>（' + esc(tb.sec.clsY) + '类），受弯侧扭 <code>φb = ' + fx(sb.phiB, 3) + '</code>' + (sb.skipPhiB ? '（闭口截面免侧扭折减）' : '') + '，截面影响系数 <code>η = ' + fx(sb.etaSec, 2) + '</code>',
          '面内整体稳定（绕强轴 x，βmx=' + fx(sb.betaMx, 2) + '，N′Ex=' + fx(sb.NExP, 1) + ' kN）：<code>η内 = ' + fx(sb.inTerms[0], 3) + ' + ' + fx(sb.inTerms[1], 3) + ' + ' + fx(sb.inTerms[2], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b></code> ≤ 1.000 ' + badge(sb.okIn),
          '面外整体稳定（绕弱轴 y，βmy=' + fx(sb.betaMy != null ? sb.betaMy : sb.betaMx, 2) + '，N′Ey=' + fx(sb.NEyP, 1) + ' kN）：<code>η外 = ' + fx(sb.outTerms[0], 3) + ' + ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b></code> ≤ 1.000 ' + badge(sb.okOut)
        ];
        stepsHtml += eqStep("2. 整体稳定验算（双向压弯交互与侧扭屈曲）", r.codeSteel + " §8.2.5 / §6.2", stabLines);
      }

      if (tb && tb.slender && tb.local) {
        var sl = tb.slender, loc = tb.local;
        var slLines = [
          '计算长度与长细比：<code>l0x = ' + fx(tb.lengths.l0x, 2) + ' m → λx = ' + fx(sl.lamX, 1) + '</code>，<code>l0y = ' + fx(tb.lengths.l0y, 2) + ' m → λy(yz) = ' + fx(sl.lamYZ, 1) + '</code>，<code>λmax = <b>' + fx(sl.lamMax, 1) + '</b> ≤ [λ] = ' + sl.lamLim + '</code> ' + badge(sl.ok)
        ];
        (loc.items || []).forEach(function (it) {
          slLines.push('局部稳定 · ' + esc(it.part) + '：计算值 <code>' + fx(it.val, 1) + '</code> ≤ 限值 <code>' + fx(it.lim, 1) + '</code>（截面等级 ' + esc(it.cls) + '）' + badge(it.ok));
        });
        stepsHtml += eqStep("3. 刚度（长细比）与板件局部稳定验算", r.codeSteel + " §7.4 / §3.5", slLines);
      }

      var candHtml = "";
      if (isCol && z.candidates && z.candidates.length > 1) {
        candHtml = '<details class="cb-details" style="margin-top:6px"><summary>查看本区段参与包络比选的 ' + z.candidates.length + ' 组候选组合明细</summary>'
          + '<table class="cb-tbl cb-tbl-compact"><thead><tr><th>筛选类型</th><th>组合</th><th>N (kN)</th><th>Mx (kN·m)</th><th>My (kN·m)</th><th>Vy/Vx (kN)</th><th>βmx/βmy</th><th>利用比 η</th></tr></thead><tbody>';
        z.candidates.forEach(function (c) {
          candHtml += '<tr><td>' + esc(c.tags) + '</td><td>' + esc(c.comboId) + '</td><td>' + fx(c.N, 1) + '</td><td>' + fx(c.Mx, 1) + '</td><td>' + fx(c.My, 1) + '</td><td>' + fx(c.Vy, 1) + '/' + fx(c.Vx, 1) + '</td><td>' + fx(c.betaMx, 2) + '/' + fx(c.betaMy, 2) + '</td><td><b>' + fx(c.eta, 3) + '</b></td></tr>';
        });
        candHtml += '</tbody></table></details>';
      }

      h.push('<div id="cb-steel-zone-' + idx + '" class="cb-zone-card ' + (z.ok ? "ok" : "fail cb-fail-target") + '"><div class="cb-zc-head"><div class="cb-zc-title">' + (idx + 1) + '. ' + esc(z.name) + ' ' + esc(z.rangeText) + ' · 综合利用比 η = ' + fx(z.ratio, 3) + '</div><div>' + badge(z.ok) + '</div></div><div class="cb-steps">' + stepsHtml + candHtml + '</div></div>');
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

  function renderFooter(m, r, opts) {
    var isDetail = !opts || opts.detailMode !== "simple";
    var h = [];
    if (isDetail && r.type === "conc") {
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
    var recLine = "";
    if (r.type === "steel") {
      recLine = '<div class="cb-con-rebar">三区段应力比：<b>η = ' + esc(r.yjkEta) + '</b>（最大 ' + fx(r.ratio, 3) + '）· ' + esc(r.mat) + ' · ' + esc(r.codeSteel) + '</div>';
    } else if (r.kind === "col" || r.kind === "brace") {
      recLine = '<div class="cb-con-rebar">实配四边纵筋：<b>' + esc(r.cage ? r.cage.text : "—") + '</b>，箍筋 <b>' + esc(r.stirrup ? r.stirrup.text : "—") + '</b></div>';
    } else if (r.zones && r.zones.length >= 3) {
      recLine = '<div class="cb-con-rebar">配筋摘要：左支座上 <b>' + esc(r.zones[0].top.bar.text) + '</b> · 跨中下 <b>' + esc(r.zones[1].bot.bar.text) + '</b> · 右支座上 <b>' + esc(r.zones[2].top.bar.text) + '</b> · 箍筋 <b>' + esc(r.stirrup ? r.stirrup.text : "—") + '</b></div>';
    }
    h.push('<div class="cb-conclusion ' + (r.ok ? "ok" : "fail") + '">'
      + '<div class="cb-con-t">' + (r.ok ? "✔ 综合结论：构件 M" + m.id + " 满足现行规范承载力、正常使用及构造要求。" : "✘ 综合结论：构件 M" + m.id + " 存在不满足项，请检查上方标红截面或调整截面尺寸/实配钢筋。") + '</div>'
      + recLine
      + (isDetail ? ('<div class="cb-sign-row"><span>计算：____________</span><span>校对：____________</span><span>审核：____________</span><span>日期：' + new Date().toISOString().slice(0, 10) + '</span></div>') : "")
      + '</div>');
    return h.join("");
  }

  /* ==================== 7B. 楼板计算简图与详细计算书（YJK/理正送审级） ==================== */

  function drawSlabPlanDiagramSVG(sl, r, isLight) {
    var pal = palette(isLight);
    var W = 380, H = 250;
    var lx = Math.max(0.5, Number(r.lx) || 4.0);
    var ly = Math.max(0.5, Number(r.ly) || 4.0);
    var maxW = 196, maxH = 128;
    var sc = Math.min(maxW / lx, maxH / ly);
    var pw = lx * sc, ph = ly * sc;
    var px0 = (W - pw) / 2, py0 = 54 + (maxH - ph) / 2;
    var px1 = px0 + pw, py1 = py0 + ph;
    var cx = 0.5 * (px0 + px1), cy = 0.5 * (py0 + py1);
    var fe = r.fixedEdges || (sl && sl.fixedEdges) || { L: false, R: false, B: false, T: false };

    var secs = r.sections || [];
    var sByKey = {};
    secs.forEach(function (sec) { sByKey[sec.key] = sec; });
    var bX = sByKey.botX || { Md: r.mBotX || 0, spec: r.specX || { text: "Φ8@200" }, ok: true };
    var bY = sByKey.botY || { Md: r.mBotY || 0, spec: r.specY || { text: "Φ8@200" }, ok: true };
    var tL = sByKey.topL || { Md: r.mTopL || 0, spec: r.specTopL || { text: "Φ8@200" }, ok: true };
    var tR = sByKey.topR || { Md: r.mTopR || 0, spec: r.specTopR || { text: "Φ8@200" }, ok: true };
    var tB = sByKey.topB || { Md: r.mTopB || 0, spec: r.specTopB || { text: "Φ8@200" }, ok: true };
    var tT = sByKey.topT || { Md: r.mTopT || 0, spec: r.specTopT || { text: "Φ8@200" }, ok: true };

    var colBot = pal.ok;
    var colTop = pal.mPos;
    var s = '<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="' + pal.bg + '" stroke="' + pal.border + '" stroke-width="1"/>';
    s += '<text x="12" y="18" fill="' + pal.text + '" font-size="10.5" font-weight="700">楼板计算简图与配筋平面示意图</text>';
    var qBadge = r.loadDetail ? ('q=' + fx(r.loadDetail.qUls, 2) + ' kN/m² · h=' + fx(r.geom ? r.geom.h : (r.t * 1000), 0) + 'mm') : ('有限元壳板 · h=' + fx(r.geom ? r.geom.h : (r.t * 1000), 0) + 'mm');
    s += '<text x="' + (W - 12) + '" y="18" text-anchor="end" fill="' + pal.muted + '" font-size="9">' + esc(qBadge) + '</text>';

    // 板面填充
    s += '<rect x="' + px0.toFixed(1) + '" y="' + py0.toFixed(1) + '" width="' + pw.toFixed(1) + '" height="' + ph.toFixed(1) + '" fill="' + pal.conc + '" stroke="none"/>';

    // 四边支承边界符号（固支连续边=双实线+斜线阴影；外支座简支边=虚线）
    function drawEdgeSupport(x1, y1, x2, y2, isFix, nx, ny) {
      if (isFix) {
        s += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + pal.concStroke + '" stroke-width="2.2"/>';
        var len = Math.hypot(x2 - x1, y2 - y1), steps = Math.max(4, Math.floor(len / 11));
        for (var k = 0; k <= steps; k++) {
          var t = k / steps;
          var hx = x1 + (x2 - x1) * t, hy = y1 + (y2 - y1) * t;
          s += '<line x1="' + hx.toFixed(1) + '" y1="' + hy.toFixed(1) + '" x2="' + (hx + nx * 6 + ny * 3).toFixed(1) + '" y2="' + (hy + ny * 6 - nx * 3).toFixed(1) + '" stroke="' + pal.muted + '" stroke-width="0.9"/>';
        }
      } else {
        s += '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + pal.concStroke + '" stroke-width="1.5" stroke-dasharray="5,3"/>';
      }
    }
    drawEdgeSupport(px0, py0, px0, py1, !!fe.L, -1, 0); // 左边 -X
    drawEdgeSupport(px1, py0, px1, py1, !!fe.R, 1, 0);  // 右边 +X
    drawEdgeSupport(px0, py1, px1, py1, !!fe.B, 0, 1);  // 下边 -Y
    drawEdgeSupport(px0, py0, px1, py0, !!fe.T, 0, -1); // 上边 +Y

    // 板底跨中 X/Y 双向正筋符号（45° 弯钩）
    var yBx = cy + Math.min(14, ph * 0.14);
    var xBy = cx - Math.min(18, pw * 0.14);
    var hX = Math.max(24, pw * 0.28), hY = Math.max(20, ph * 0.28), hk = 6;
    var cBX = bX.ok ? colBot : pal.fail;
    var cBY = bY.ok ? colBot : pal.fail;
    s += '<polyline points="' + (cx - hX + hk).toFixed(1) + ',' + (yBx - hk).toFixed(1) + ' ' + (cx - hX).toFixed(1) + ',' + yBx.toFixed(1) + ' ' + (cx + hX).toFixed(1) + ',' + yBx.toFixed(1) + ' ' + (cx + hX - hk).toFixed(1) + ',' + (yBx - hk).toFixed(1) + '" fill="none" stroke="' + cBX + '" stroke-width="1.7"/>';
    s += '<text x="' + (cx + 12).toFixed(1) + '" y="' + (yBx - 4).toFixed(1) + '" text-anchor="middle" fill="' + cBX + '" font-size="9" font-weight="700">X底 ' + esc(bX.spec.text) + '</text>';
    s += '<text x="' + (cx + 12).toFixed(1) + '" y="' + (yBx + 10).toFixed(1) + '" text-anchor="middle" fill="' + pal.muted + '" font-size="8">M=' + fx(bX.Md, 2) + '</text>';

    s += '<polyline points="' + (xBy - hk).toFixed(1) + ',' + (cy + hY - hk).toFixed(1) + ' ' + xBy.toFixed(1) + ',' + (cy + hY).toFixed(1) + ' ' + xBy.toFixed(1) + ',' + (cy - hY).toFixed(1) + ' ' + (xBy - hk).toFixed(1) + ',' + (cy - hY + hk).toFixed(1) + '" fill="none" stroke="' + cBY + '" stroke-width="1.7"/>';
    s += '<g transform="translate(' + (xBy - 4).toFixed(1) + ',' + (cy - 4).toFixed(1) + ') rotate(-90)">';
    s += '<text x="0" y="0" text-anchor="middle" fill="' + cBY + '" font-size="9" font-weight="700">Y底 ' + esc(bY.spec.text) + '</text>';
    s += '<text x="0" y="11" text-anchor="middle" fill="' + pal.muted + '" font-size="8">M=' + fx(bY.Md, 2) + '</text></g>';

    // 四边支座负筋符号（90° 向下/向右弯钩）
    var armX = Math.min(26, pw * 0.22), armY = Math.min(22, ph * 0.22), nk = 5;
    var cTL = tL.ok ? colTop : pal.fail, cTR = tR.ok ? colTop : pal.fail;
    var cTB = tB.ok ? colTop : pal.fail, cTT = tT.ok ? colTop : pal.fail;
    // 左支座负筋
    s += '<polyline points="' + (px0 - 12).toFixed(1) + ',' + (cy + nk).toFixed(1) + ' ' + (px0 - 12).toFixed(1) + ',' + cy.toFixed(1) + ' ' + (px0 + armX).toFixed(1) + ',' + cy.toFixed(1) + ' ' + (px0 + armX).toFixed(1) + ',' + (cy + nk).toFixed(1) + '" fill="none" stroke="' + cTL + '" stroke-width="1.6"/>';
    s += '<text x="' + (px0 - 15).toFixed(1) + '" y="' + (cy - 2).toFixed(1) + '" text-anchor="end" fill="' + cTL + '" font-size="8.6" font-weight="700">' + esc(tL.spec.text) + '</text>';
    s += '<text x="' + (px0 - 15).toFixed(1) + '" y="' + (cy + 9).toFixed(1) + '" text-anchor="end" fill="' + pal.muted + '" font-size="7.8">-' + fx(tL.Md, 2) + '</text>';
    // 右支座负筋
    s += '<polyline points="' + (px1 - armX).toFixed(1) + ',' + (cy + nk).toFixed(1) + ' ' + (px1 - armX).toFixed(1) + ',' + cy.toFixed(1) + ' ' + (px1 + 12).toFixed(1) + ',' + cy.toFixed(1) + ' ' + (px1 + 12).toFixed(1) + ',' + (cy + nk).toFixed(1) + '" fill="none" stroke="' + cTR + '" stroke-width="1.6"/>';
    s += '<text x="' + (px1 + 15).toFixed(1) + '" y="' + (cy - 2).toFixed(1) + '" text-anchor="start" fill="' + cTR + '" font-size="8.6" font-weight="700">' + esc(tR.spec.text) + '</text>';
    s += '<text x="' + (px1 + 15).toFixed(1) + '" y="' + (cy + 9).toFixed(1) + '" text-anchor="start" fill="' + pal.muted + '" font-size="7.8">-' + fx(tR.Md, 2) + '</text>';
    // 上支座负筋
    s += '<polyline points="' + (cx + nk).toFixed(1) + ',' + (py0 - 10).toFixed(1) + ' ' + cx.toFixed(1) + ',' + (py0 - 10).toFixed(1) + ' ' + cx.toFixed(1) + ',' + (py0 + armY).toFixed(1) + ' ' + (cx + nk).toFixed(1) + ',' + (py0 + armY).toFixed(1) + '" fill="none" stroke="' + cTT + '" stroke-width="1.6"/>';
    s += '<text x="' + (cx + 10).toFixed(1) + '" y="' + (py0 - 11).toFixed(1) + '" text-anchor="start" fill="' + cTT + '" font-size="8.6" font-weight="700">上负 ' + esc(tT.spec.text) + ' (-' + fx(tT.Md, 2) + ')</text>';
    // 下支座负筋
    s += '<polyline points="' + (cx + nk).toFixed(1) + ',' + (py1 - armY).toFixed(1) + ' ' + cx.toFixed(1) + ',' + (py1 - armY).toFixed(1) + ' ' + cx.toFixed(1) + ',' + (py1 + 10).toFixed(1) + ' ' + (cx + nk).toFixed(1) + ',' + (py1 + 10).toFixed(1) + '" fill="none" stroke="' + cTB + '" stroke-width="1.6"/>';
    s += '<text x="' + (cx + 10).toFixed(1) + '" y="' + (py1 + 18).toFixed(1) + '" text-anchor="start" fill="' + cTB + '" font-size="8.6" font-weight="700">下负 ' + esc(tB.spec.text) + ' (-' + fx(tB.Md, 2) + ')</text>';

    // 尺寸标注 lx / ly
    var dimY = py1 + 31;
    s += '<line x1="' + px0.toFixed(1) + '" y1="' + dimY.toFixed(1) + '" x2="' + px1.toFixed(1) + '" y2="' + dimY.toFixed(1) + '" stroke="' + pal.muted + '" stroke-width="1"/>';
    s += '<text x="' + cx.toFixed(1) + '" y="' + (dimY + 11).toFixed(1) + '" text-anchor="middle" fill="' + pal.text + '" font-size="9" font-weight="600">lx = ' + fx(lx, 2) + ' m</text>';
    var dimX = px1 + 66;
    s += '<line x1="' + Math.min(W - 22, dimX).toFixed(1) + '" y1="' + py0.toFixed(1) + '" x2="' + Math.min(W - 22, dimX).toFixed(1) + '" y2="' + py1.toFixed(1) + '" stroke="' + pal.muted + '" stroke-width="1"/>';
    s += '<g transform="translate(' + Math.min(W - 10, dimX + 11).toFixed(1) + ',' + cy.toFixed(1) + ') rotate(-90)">';
    s += '<text x="0" y="0" text-anchor="middle" fill="' + pal.text + '" font-size="9" font-weight="600">ly = ' + fx(ly, 2) + ' m</text></g>';

    // 底部图例
    s += '<text x="12" y="' + (H - 8) + '" fill="' + pal.muted + '" font-size="8.2">图例：实线斜纹=连续固支边 · 虚线=外支座边 · 绿线=板底正筋 · 蓝线=支座负筋（弯矩 kN·m/m）</text>';
    s += '</svg>';
    return s;
  }

  function drawSlabSectionDiagramSVG(sl, r, isLight) {
    var pal = palette(isLight);
    var W = 286, H = 250;
    var g = r.geom || { h: Math.round((r.t || 0.12) * 1000), c: 15, h0x: 100, h0y: 92 };
    var secs = r.sections || [];
    var ctrlSec = secs.reduce(function (a, b2) { return (b2 && (!a || b2.Md > a.Md)) ? b2 : a; }, secs[0]) || { name: "跨中底筋", Md: 0, Mu: 0, xReal: 10, h0: g.h0x, spec: { text: "Φ8@200", dia: 8, gap: 200 }, isTop: false };
    var bx = 36, by = 64, bw = 214, bh = 88;
    var scH = bh / Math.max(g.h, 80);

    var s = '<svg class="cb-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="6" fill="' + pal.bg + '" stroke="' + pal.border + '" stroke-width="1"/>';
    s += '<text x="12" y="18" fill="' + pal.text + '" font-size="10.5" font-weight="700">1m 板带截面构造详图</text>';
    s += '<text x="' + (W - 12) + '" y="18" text-anchor="end" fill="' + pal.muted + '" font-size="8.8">b=1000 × h=' + fx(g.h, 0) + ' mm</text>';

    // 混凝土矩形截面
    s += '<rect x="' + bx + '" y="' + by + '" width="' + bw + '" height="' + bh + '" fill="' + pal.conc + '" stroke="' + pal.concStroke + '" stroke-width="1.6"/>';

    // 主导控制截面受压区高度阴影
    var xComp = ctrlSec.xReal || ctrlSec.x || 0;
    if (xComp > 0.5) {
      var xh = Math.min(bh * 0.45, Math.max(8, xComp * scH));
      var cy0 = ctrlSec.isTop ? (by + bh - xh) : by;
      var naY = ctrlSec.isTop ? (by + bh - xh) : (by + xh);
      s += '<rect x="' + (bx + 1) + '" y="' + cy0.toFixed(1) + '" width="' + (bw - 2) + '" height="' + xh.toFixed(1) + '" fill="' + pal.compFill + '"/>';
      s += '<line x1="' + (bx - 5) + '" y1="' + naY.toFixed(1) + '" x2="' + (bx + bw + 5) + '" y2="' + naY.toFixed(1) + '" stroke="' + pal.compStroke + '" stroke-dasharray="3,2" stroke-width="1.2"/>';
      s += '<text x="' + (bx + bw - 4) + '" y="' + (naY + (ctrlSec.isTop ? -3 : 10)).toFixed(1) + '" text-anchor="end" fill="' + pal.compStroke + '" font-size="8.5" font-weight="600">受压区 x=' + fx(xComp, 1) + 'mm</text>';
    }

    // 顶层支座负筋（蓝色）与底层 X/Y 双向正筋（绿色/红）
    var yTop = by + clamp(g.c * scH + 4, 11, 22);
    var yBotX = by + bh - clamp(g.c * scH + 4, 11, 22);
    var yBotY = yBotX - 7;
    s += '<line x1="' + (bx + 8) + '" y1="' + (yTop + 6).toFixed(1) + '" x2="' + (bx + bw - 8) + '" y2="' + (yTop + 6).toFixed(1) + '" stroke="' + pal.mPos + '" stroke-width="1.5" stroke-dasharray="4,2"/>';
    s += '<line x1="' + (bx + 8) + '" y1="' + yBotY.toFixed(1) + '" x2="' + (bx + bw - 8) + '" y2="' + yBotY.toFixed(1) + '" stroke="' + pal.ok + '" stroke-width="1.6"/>';
    for (var i = 0; i < 6; i++) {
      var rx = bx + 18 + i * ((bw - 36) / 5);
      s += '<circle cx="' + rx.toFixed(1) + '" cy="' + yTop.toFixed(1) + '" r="3.2" fill="' + pal.mPos + '" stroke="' + pal.bg + '" stroke-width="0.6"/>';
      s += '<circle cx="' + rx.toFixed(1) + '" cy="' + yBotX.toFixed(1) + '" r="3.2" fill="' + pal.ok + '" stroke="' + pal.bg + '" stroke-width="0.6"/>';
    }

    // 标注板厚 h、保护层 c、有效高度 h0x/h0y
    s += '<text x="' + (bx - 5) + '" y="' + (by + bh / 2 + 3).toFixed(1) + '" text-anchor="end" fill="' + pal.text + '" font-size="9" font-weight="700">h=' + fx(g.h, 0) + '</text>';
    var topMaxSec = secs.slice(2).reduce(function (a, b2) { return (!a || b2.asNeed > a.asNeed) ? b2 : a; }, null);
    var botXSec = secs[0], botYSec = secs[1];
    s += '<text x="' + bx + '" y="' + (by - 18) + '" fill="' + pal.mPos + '" font-size="8.8" font-weight="700">支座负筋（最不利）：' + esc(topMaxSec ? topMaxSec.spec.text : "—") + '</text>';
    s += '<text x="' + bx + '" y="' + (by - 6) + '" fill="' + pal.muted + '" font-size="8">保护层 c=' + fx(g.c, 0) + 'mm · 有效高度 h0x=' + fx(g.h0x, 0) + ' / h0y=' + fx(g.h0y, 0) + ' mm</text>';
    s += '<text x="' + bx + '" y="' + (by + bh + 18) + '" fill="' + pal.ok + '" font-size="8.8" font-weight="700">板底 X：' + esc(botXSec ? botXSec.spec.text : "—") + '  |  板底 Y：' + esc(botYSec ? botYSec.spec.text : "—") + '</text>';
    s += '<text x="' + bx + '" y="' + (by + bh + 33) + '" fill="' + pal.text + '" font-size="8.5">主控截面：' + esc(ctrlSec.name) + '</text>';
    s += '<text x="' + bx + '" y="' + (by + bh + 47) + '" fill="' + pal.muted + '" font-size="8.5">Md=' + fx(ctrlSec.Md, 2) + ' ≤ Mu=' + fx(ctrlSec.Mu, 2) + ' kN·m/m（η=' + fx(ctrlSec.etaM, 3) + '）</text>';
    s += '</svg>';
    return s;
  }

  function renderSlabToolbar(sl, r, opts) {
    var mode = (opts && opts.detailMode) || "detail";
    var envId = (r.env && r.env.id) || "1";
    var h = '<div class="cb-toolbar cb-no-print">';
    h += '<label class="cb-ctl">环境类别<select data-cb-act="env">';
    [["1", "一类 (c=15, w≤0.30)"], ["2a", "二a类 (c=20, w≤0.20)"], ["2b", "二b类 (c=25, w≤0.20)"], ["3a", "三a类 (c=30, w≤0.20)"]].forEach(function (it) {
      h += '<option value="' + it[0] + '"' + (envId === it[0] ? " selected" : "") + '>' + it[1] + '</option>';
    });
    h += '</select></label>';
    h += '<div class="cb-seg">';
    h += '<button type="button" data-cb-mode="detail"' + (mode === "detail" ? ' class="active"' : "") + '>详细公式</button>';
    h += '<button type="button" data-cb-mode="simple"' + (mode === "simple" ? ' class="active"' : "") + '>简明汇总</button>';
    h += '</div>';
    h += '<button type="button" class="cb-btn-reset" data-cb-act="reset">重置自动选筋</button>';
    h += '</div>';
    return h;
  }

  function renderSlabHeaderCard(sl, r, opts) {
    var isDetail = !opts || opts.detailMode !== "simple";
    var lbl = (sl && sl.label) || (r.aid != null ? ("S" + r.aid) : "楼板");
    var modeMap = { femShell: "弹性壳板（有限元 Wood-Armer 法）", twoWay: "双向板（Marcus 弹性系数法）", oneWayX: "X向单向板", oneWayY: "Y向单向板" };
    var fe = r.fixedEdges || (sl && sl.fixedEdges) || {};
    var fixDesc = ["左(-X):" + (fe.L ? "固支" : "外支座"), "右(+X):" + (fe.R ? "固支" : "外支座"), "下(-Y):" + (fe.B ? "固支" : "外支座"), "上(+Y):" + (fe.T ? "固支" : "外支座")].join(" · ");
    var g = r.geom || { h: Math.round((r.t || 0.12) * 1000), c: 15, h0x: 100, h0y: 92, lx: r.lx, ly: r.ly };
    var h = '<div class="cb-header-card ' + (r.ok ? "ok" : "fail") + '">';
    h += '<div class="cb-hc-top">';
    h += '<div><div class="cb-hc-title">楼板 ' + esc(lbl) + (isDetail ? ' 结构设计详细计算书' : ' 结构设计简明计算书') + '</div>';
    h += '<div class="cb-hc-sub">' + esc((sl && sl.ctrlStory) ? (sl.ctrlStory + " · ") : "") + '跨度 ' + fx(g.lx, 2) + ' m × ' + fx(g.ly, 2) + ' m · 板厚 h = ' + fx(g.h, 0) + ' mm · ' + esc(fixDesc) + '</div></div>';
    h += '<div class="cb-hc-status">' + (r.ok ? badge(true, "✔ 综合验算通过") : '<span class="cb-badge fail cb-jump-badge" data-cb-jump="next-fail" title="点击直接跳转到超限位置">✘ 存在不满足项 ↘</span>') + '</div>';
    h += '</div>';
    h += '<div class="cb-kv-grid">';
    h += '<div><span>设计规范</span><b>' + esc(r.codeConc || "GB50010-2020") + '</b></div>';
    h += '<div><span>板块尺寸</span><b>' + fx(g.lx, 2) + ' × ' + fx(g.ly, 2) + ' m · h=' + fx(g.h, 0) + ' mm</b></div>';
    h += '<div><span>混凝土</span><b>' + esc(r.mat || "C30") + ' (fc=' + r.cc.fc + ', ft=' + r.cc.ft + ' MPa)</b></div>';
    h += '<div><span>受力钢筋</span><b>' + esc(r.grade || "HRB400") + ' (fy=' + r.rb.fy + ', Es=' + (r.rb.Es / 1000) + 'GPa)</b></div>';
    h += '<div><span>保护层 / 环境</span><b>c=' + fx(g.c, 0) + 'mm · ' + esc((r.env && r.env.label) || "一类") + '</b></div>';
    h += '<div><span>计算方法</span><b>' + esc(modeMap[r.loadMode] || "双向板") + '</b></div>';
    h += '</div></div>';
    return h;
  }

  function renderSlabBarTuner(sections) {
    if (!sections || !sections.length) { return ""; }
    var dias = [6, 8, 10, 12, 14, 16];
    var gaps = [100, 120, 125, 150, 180, 200];
    var shortNames = { botX: "板底X", botY: "板底Y", topL: "左负筋", topR: "右负筋", topB: "下负筋", topT: "上负筋" };
    function optsNum(arr, val, prefix) {
      return arr.map(function (v) {
        return '<option value="' + v + '"' + (v === val ? " selected" : "") + '>' + (prefix || "") + v + '</option>';
      }).join("");
    }
    var h = '<div class="cb-tuner cb-no-print">';
    h += '<span class="cb-tuner-lbl">板筋微调</span>';
    sections.forEach(function (sec) {
      h += '<span class="cb-tuner-grp">' + esc(shortNames[sec.key] || sec.key) + ' '
        + '<select data-cb-slab-pos="' + sec.key + '" data-cb-slab-field="dia">' + optsNum(dias, sec.spec.dia, "Φ") + '</select>'
        + '<select data-cb-slab-pos="' + sec.key + '" data-cb-slab-field="gap">' + optsNum(gaps, sec.spec.gap, "@") + '</select></span>';
    });
    h += '</div>';
    return h;
  }

  function renderSlabSectionSteps(sec, cc, rb) {
    var lines = [];
    lines.push('控制内力与有效高度：<code>b = 1000 mm</code>，<code>h = ' + fx(sec.h, 0) + ' mm</code>，<code>as = ' + fx(sec.asDist, 0) + ' mm</code> → <code>h0 = h - as = <b>' + fx(sec.h0, 0) + ' mm</b></code>；<code>Md = <b>' + fx(sec.Md, 2) + ' kN·m/m</b></code>');
    lines.push('界限受压区判别：<code>α1 = ' + fx(sec.a1, 2) + '</code>，<code>β1 = ' + fx(sec.b1, 2) + '</code>，<code>ξb = β1 / [1 + fy/(Es·0.0033)] = ' + fx(sec.b1, 2) + ' / [1 + ' + rb.fy + '/(' + rb.Es + '×0.0033)] = <b>' + fx(sec.xib, 3) + '</b></code>，<code>αs,max = ξb(1 - 0.5ξb) = <b>' + fx(sec.alphaSmax, 3) + '</b></code>');
    lines.push('受弯系数代入：<code>αs = Md·10⁶ / (α1·fc·b·h0²) = (' + fx(sec.Md, 2) + '×10⁶) / (' + fx(sec.a1, 2) + '×' + cc.fc + '×1000×' + fx(sec.h0, 0) + '²) = <b>' + fx(sec.alphaS, 4) + '</b></code> ' + (!sec.overReinf ? "≤" : "＞") + ' <code>αs,max = ' + fx(sec.alphaSmax, 3) + '</code> ' + badge(!sec.overReinf, "单筋适用", "超筋预警"));
    lines.push('相对受压区与理论配筋：<code>ξ = 1 - √(1 - 2αs) = <b>' + fx(sec.xi, 4) + '</b></code> → <code>x = ξ·h0 = <b>' + fx(sec.x, 1) + ' mm</b></code>；<code>As,calc = α1·fc·b·x / fy = ' + fx(sec.a1, 2) + '×' + cc.fc + '×1000×' + fx(sec.x, 1) + ' / ' + rb.fy + ' = <b>' + fx(sec.asCalc, 1) + ' mm²/m</b></code>');
    lines.push('最小配筋率核对：<code>ρmin = max(0.20%, 0.45·ft/fy) = max(0.200%, 0.45×' + cc.ft + '/' + rb.fy + ') = <b>' + fx(sec.rhoMin * 100, 3) + '%</b></code> → <code>As,min = ρmin·b·h = ' + fx(sec.rhoMin * 100, 3) + '%×1000×' + fx(sec.h, 0) + ' = <b>' + fx(sec.asMin, 1) + ' mm²/m</b></code> → <code>As,need = max(As,calc, As,min) = <b>' + fx(sec.asNeed, 1) + ' mm²/m</b> (' + fx(sec.asNeed / 100, 2) + ' cm²/m)</code>');
    lines.push('实配钢筋面积：实配 <b>' + esc(sec.spec.text) + '</b> → <code>As,real = (π·d²/4)·(1000/s) = (π×' + sec.spec.dia + '²/4)×(1000/' + sec.spec.gap + ') = <b>' + fx(sec.asReal, 1) + ' mm²/m</b></code>（<code>ρ = ' + fx(sec.rhoReal * 100, 3) + '%</code> ' + (sec.minOk ? "≥" : "＜") + ' <code>ρmin</code>）');
    lines.push('抗弯承载力手算反算：<code>x实 = fy·As,real / (α1·fc·b) = ' + rb.fy + '×' + fx(sec.asReal, 1) + ' / (' + fx(sec.a1, 2) + '×' + cc.fc + '×1000) = <b>' + fx(sec.xReal, 1) + ' mm</b></code> → <code>Mu = α1·fc·b·x实·(h0 - x实/2) = ' + fx(sec.a1, 2) + '×' + cc.fc + '×1000×' + fx(sec.xRealEff, 1) + '×(' + fx(sec.h0, 0) + ' - ' + fx(sec.xRealEff / 2, 1) + ')×10⁻⁶ = <b>' + fx(sec.Mu, 2) + ' kN·m/m</b></code> ' + (sec.capOk ? "≥" : "＜") + ' <code>Md = ' + fx(sec.Md, 2) + ' kN·m/m</code>（<b>ηM = ' + fx(sec.etaM, 3) + '</b>） ' + badge(sec.ok));
    return eqStep(sec.name, "GB 50010 §6.2.10 / §8.5.1", lines);
  }

  function renderSlabBody(sl, r, opts) {
    var isLight = !!(opts && opts.isLight);
    var isDetail = !opts || opts.detailMode !== "simple";
    var sections = r.sections || [];
    var lbl = (sl && sl.label) || (r.aid != null ? ("S" + r.aid) : "楼板");
    var h = [];

    if (!isDetail) {
      // === 简明汇总模式（双矢量简图 + 工具箱简洁版汇总表） ===
      h.push('<div class="cb-sec"><h3>1. 楼板计算简图、剖面构造与配筋总览</h3>');
      h.push('<div class="cb-zc-visual" style="grid-template-columns:minmax(0,1.3fr) minmax(0,1fr)">');
      h.push('<div class="cb-svg-wrap">' + drawSlabPlanDiagramSVG(sl, r, isLight) + '</div>');
      h.push('<div class="cb-svg-wrap">' + drawSlabSectionDiagramSVG(sl, r, isLight) + '</div>');
      h.push('</div>');
      if (r.loadDetail) {
        var ldS = r.loadDetail;
        h.push('<div class="cb-kv-grid">'
          + '<div><span>荷载标准值</span><b>D=' + fx(ldS.gD, 2) + ' / L=' + fx(ldS.gL, 2) + ' kN/m²</b></div>'
          + '<div><span>基本组合设计值</span><b>q=' + fx(ldS.qUls, 2) + ' kN/m²（' + esc(ldS.ulsCtrl) + '）</b></div>'
          + '<div><span>标准 / 准永久组合</span><b>qk=' + fx(ldS.qSlsk, 2) + ' / qq=' + fx(ldS.qSlsq, 2) + ' kN/m²</b></div>'
          + '</div>');
      } else if (r.momentDetail) {
        var fmS = r.momentDetail;
        h.push('<div class="cb-kv-grid">'
          + '<div><span>壳单元统计</span><b>' + (fmS.elemCount || 0) + ' 个弹性壳单元</b></div>'
          + '<div><span>有限元峰值弯矩</span><b>|Mx|=' + fx(fmS.mxRawMax, 2) + ' / |My|=' + fx(fmS.myRawMax, 2) + ' kN·m/m</b></div>'
          + '<div><span>Wood-Armer 设计峰值</span><b>Mx*=' + fx(fmS.mxMax, 2) + ' / My*=' + fx(fmS.myMax, 2) + ' kN·m/m</b></div>'
          + '</div>');
      }
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-nowrap"><thead><tr><th>控制截面</th><th>h0 (mm)</th><th>弯矩 Md (kN·m/m)</th><th>需求 As,need (mm²/m)</th><th>实配钢筋</th><th>实配 As,real (mm²/m)</th><th>抗弯 Mu (kN·m/m)</th><th>利用比 ηM</th><th>状态</th></tr></thead><tbody>');
      sections.forEach(function (sec) {
        h.push('<tr><td><b>' + esc(sec.name) + '</b></td>'
          + '<td>' + fx(sec.h0, 0) + '</td>'
          + '<td>' + fx(sec.Md, 2) + '</td>'
          + '<td>' + fx(sec.asNeed, 0) + ' <span class="cb-subcell">(' + fx(sec.asNeed / 100, 1) + 'cm²)</span></td>'
          + '<td><b>' + esc(sec.spec.text) + '</b></td>'
          + '<td>' + fx(sec.asReal, 0) + '</td>'
          + '<td>' + fx(sec.Mu, 2) + '</td>'
          + '<td><b>' + fx(sec.etaM, 3) + '</b></td>'
          + '<td style="text-align:center">' + badge(sec.ok, "✔", "✘") + '</td></tr>');
      });
      h.push('</tbody></table></div></div>');

      var maxEtaMS = 0, flexOkS = true, minRhoS = 99, rhoMinLimS = 0.002, minOkS = true;
      sections.forEach(function (sec) {
        maxEtaMS = Math.max(maxEtaMS, sec.etaM || 0);
        if (!sec.capOk) { flexOkS = false; }
        if (sec.rhoReal != null) { minRhoS = Math.min(minRhoS, sec.rhoReal); }
        if (sec.rhoMin != null) { rhoMinLimS = Math.max(rhoMinLimS, sec.rhoMin); }
        if (!sec.minOk) { minOkS = false; }
      });
      if (minRhoS > 10) { minRhoS = rhoMinLimS; }
      h.push('<div class="cb-sec"><h3>2. 承载力、构造、挠度与裂缝验算汇总</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl"><thead><tr><th>验算项目</th><th>计算结果</th><th>规范限值</th><th>利用比</th><th>判定</th></tr></thead><tbody>'
        + '<tr><td>正截面受弯（六截面控制）</td><td><b>ηM = ' + fx(maxEtaMS, 3) + '</b></td><td>≤ 1.000（Mu ≥ Md）</td><td>' + barMeter(maxEtaMS, flexOkS) + '</td><td>' + badge(flexOkS) + '</td></tr>'
        + '<tr><td>最小配筋率 ρmin 与构造</td><td>ρmin,实 = ' + fx(minRhoS * 100, 2) + '% · c=' + fx(r.geom ? r.geom.c : 15, 0) + 'mm</td><td>ρ ≥ ' + fx(rhoMinLimS * 100, 2) + '%</td><td>' + barMeter(minRhoS > 0 ? rhoMinLimS / minRhoS : 1, minOkS) + '</td><td>' + badge(minOkS) + '</td></tr>');
      if (r.crackDetail) {
        var crS = r.crackDetail;
        h.push('<tr><td>最大裂缝宽度 wmax</td><td><b>' + fx(crS.wmax, 3) + ' mm</b>（' + esc(crS.name) + '）</td><td>[w] = ' + fx(crS.wLim, 2) + ' mm</td><td>' + barMeter(crS.wLim > 0 ? crS.wmax / crS.wLim : 0, crS.ok) + '</td><td>' + badge(crS.ok) + '</td></tr>');
      }
      if (r.deflDetail) {
        var dfS = r.deflDetail;
        h.push('<tr><td>短跨长期挠度 f / 跨厚比</td><td><b>' + fx(dfS.val, 2) + ' mm</b>（l₀/h=' + fx(dfS.spanThickRatio, 1) + '）</td><td>[f] = ' + fx(dfS.lim, 2) + ' mm · l₀/h≤' + dfS.spanThickLim + '</td><td>' + barMeter(dfS.lim > 0 ? dfS.val / dfS.lim : 0, dfS.ok) + '</td><td>' + badge(dfS.ok) + '</td></tr>');
      }
      if (r.punchDetail) {
        var pdS = r.punchDetail;
        h.push('<tr><td>板受冲切承载力</td><td>Fl=' + fx(pdS.Fl, 1) + ' kN（η冲=' + fx(pdS.punchRatio, 3) + '）</td><td>Fcap=' + fx(pdS.FpunchCap, 1) + ' kN</td><td>' + barMeter(pdS.punchRatio, pdS.ok) + '</td><td>' + badge(pdS.ok) + '</td></tr>');
      }
      h.push('</tbody></table></div></div>');

      var bXS = sections[0] ? sections[0].spec.text : "—", bYS = sections[1] ? sections[1].spec.text : "—";
      var topMaxS = sections.slice(2).reduce(function (a, b2) { return (!a || b2.asNeed > a.asNeed) ? b2 : a; }, null);
      h.push('<div class="cb-conclusion ' + (r.ok ? "ok" : "fail") + '">'
        + '<div class="cb-con-t">' + (r.ok ? "✔ 综合结论：楼板 " + esc(lbl) + " 满足现行规范正截面受弯、裂缝、挠度及构造配筋要求。" : "✘ 综合结论：楼板 " + esc(lbl) + " 存在不满足项，请检查上方标红截面或调整板厚/实配钢筋。") + '</div>'
        + '<div class="cb-con-rebar">推荐板筋：板底 X向 <b>' + esc(bXS) + '</b> · Y向 <b>' + esc(bYS) + '</b>' + (topMaxS ? (' · 支座负筋（最不利）<b>' + esc(topMaxS.spec.text) + '</b>') : '') + '</div>'
        + '</div>');
      return h.join("");
    }

    // 一、计算简图 + 剖面构造 + 6 控制截面总览表（详细模式）
    h.push('<div class="cb-sec"><h3>一、楼板计算简图、剖面构造与配筋总览</h3>');
    h.push('<div class="cb-zc-visual" style="grid-template-columns:minmax(0,1.3fr) minmax(0,1fr)">');
    h.push('<div class="cb-svg-wrap">' + drawSlabPlanDiagramSVG(sl, r, isLight) + '</div>');
    h.push('<div class="cb-svg-wrap">' + drawSlabSectionDiagramSVG(sl, r, isLight) + '</div>');
    h.push('</div>');
    h.push(renderSlabBarTuner(sections));
    h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-nowrap"><thead><tr><th>控制截面</th><th>h0 (mm)</th><th>弯矩 Md (kN·m/m)</th><th>需求 As,need (mm²/m)</th><th>实配钢筋</th><th>实配 As,real (mm²/m)</th><th>抗弯 Mu (kN·m/m)</th><th>利用比 ηM</th><th>状态</th></tr></thead><tbody>');
    sections.forEach(function (sec) {
      h.push('<tr><td><b>' + esc(sec.name) + '</b></td>'
        + '<td>' + fx(sec.h0, 0) + '</td>'
        + '<td>' + fx(sec.Md, 2) + '</td>'
        + '<td>' + fx(sec.asNeed, 0) + ' <span class="cb-subcell">(' + fx(sec.asNeed / 100, 1) + 'cm²)</span></td>'
        + '<td><b>' + esc(sec.spec.text) + '</b></td>'
        + '<td>' + fx(sec.asReal, 0) + '</td>'
        + '<td>' + fx(sec.Mu, 2) + '</td>'
        + '<td><b>' + fx(sec.etaM, 3) + '</b></td>'
        + '<td style="text-align:center">' + badge(sec.ok, "✔", "✘") + '</td></tr>');
    });
    h.push('</tbody></table></div></div>');

    // 二、荷载组合与弯矩内力计算过程
    h.push('<div class="cb-sec"><h3>二、荷载组合与控制弯矩计算</h3><div class="cb-steps">');
    if (r.loadDetail) {
      var ld = r.loadDetail;
      var lLines = [
        '荷载标准值：恒载 <code>D = ' + fx(ld.gD, 2) + ' kN/m²</code>' + (ld.usedSelfWeightFallback ? '（未输恒载，按板自重 25×' + fx(r.t, 2) + ' 计）' : '') + '，活载 <code>L = ' + fx(ld.gL, 2) + ' kN/m²</code>'
      ];
      if (isDetail) {
        lLines.push('基本组合 ①（可变荷载控制）：<code>q1 = 1.3D + 1.5L = 1.3×' + fx(ld.gD, 2) + ' + 1.5×' + fx(ld.gL, 2) + ' = <b>' + fx(ld.qUls1, 2) + ' kN/m²</b></code>');
        lLines.push('基本组合 ②（永久荷载控制）：<code>q2 = 1.35D + 1.5×0.7L = 1.35×' + fx(ld.gD, 2) + ' + 1.05×' + fx(ld.gL, 2) + ' = <b>' + fx(ld.qUls2, 2) + ' kN/m²</b></code>');
        lLines.push('控制基本组合：<code>q = max(q1, q2) = <b>' + fx(ld.qUls, 2) + ' kN/m²</b></code>（由 ' + esc(ld.ulsCtrl) + ' 控制）；标准组合 <code>qk = D + L = ' + fx(ld.qSlsk, 2) + ' kN/m²</code>；准永久组合 <code>qq = D + 0.5L = ' + fx(ld.qSlsq, 2) + ' kN/m²</code>');
      } else {
        lLines.push('基本组合设计值：<code>q = <b>' + fx(ld.qUls, 2) + ' kN/m²</b></code>（' + esc(ld.ulsCtrl) + '）；标准 <code>qk = ' + fx(ld.qSlsk, 2) + '</code>，准永久 <code>qq = ' + fx(ld.qSlsq, 2) + ' kN/m²</code>');
      }
      h.push(eqStep("2.1 荷载组合设计值", "GB 55001-2021 §3.1.8 / GB 50009", lLines));

      var md = r.momentDetail || {};
      var fe = r.fixedEdges || {};
      var mLines = [];
      if (md.method === "twoWayMarcus") {
        mLines.push('双向板边界判别：<code>lx = ' + fx(r.lx, 2) + ' m</code>，<code>ly = ' + fx(r.ly, 2) + ' m</code>，长短边比 <code>' + fx(Math.max(r.lx, r.ly) / Math.min(r.lx, r.ly), 2) + ' ＜ 3.0</code>；X向固支边数 <code>nFX=' + md.nFX + '</code>（kX=' + fx(md.kX, 1) + '），Y向固支边数 <code>nFY=' + md.nFY + '</code>（kY=' + fx(md.kY, 1) + '）');
        if (isDetail) {
          mLines.push('荷载分配（Marcus 板带刚度法）：<code>wX = kX·ly⁴ / (kX·ly⁴ + kY·lx⁴) = ' + fx(md.kX, 1) + '×' + fx(r.ly, 2) + '⁴ / (' + fx(md.kX, 1) + '×' + fx(r.ly, 2) + '⁴ + ' + fx(md.kY, 1) + '×' + fx(r.lx, 2) + '⁴) = <b>' + fx(md.wX, 4) + '</b></code>，<code>wY = 1 - wX = <b>' + fx(md.wY, 4) + '</b></code>');
          mLines.push('扭转折减与条带弯矩：<code>μx = ' + fx(md.redX, 4) + '</code>，<code>μy = ' + fx(md.redY, 4) + '</code> → <code>Mx0 = wX·cMX0·μx·q·lx² = ' + fx(md.wX, 4) + '×' + fx(md.cMX0, 4) + '×' + fx(md.redX, 4) + '×' + fx(ld.qUls, 2) + '×' + fx(r.lx, 2) + '² = <b>' + fx(md.mX0, 2) + ' kN·m/m</b></code>；<code>My0 = wY·cMY0·μy·q·ly² = <b>' + fx(md.mY0, 2) + ' kN·m/m</b></code>');
          mLines.push('计入泊松比 ν=0.2 的跨中正弯矩：<code>M底X = Mx0 + 0.2·My0 = ' + fx(md.mX0, 2) + ' + 0.2×' + fx(md.mY0, 2) + ' = <b>' + fx(r.mBotX, 2) + ' kN·m/m</b></code>；<code>M底Y = My0 + 0.2·Mx0 = ' + fx(md.mY0, 2) + ' + 0.2×' + fx(md.mX0, 2) + ' = <b>' + fx(r.mBotY, 2) + ' kN·m/m</b></code>');
          mLines.push('支座负弯矩：连续固支边 <code>M支X = 1.15·wX·cSupX·q·lx² = <b>' + fx(md.mSupXFix, 2) + ' kN·m/m</b></code>，<code>M支Y = 1.15·wY·cSupY·q·ly² = <b>' + fx(md.mSupYFix, 2) + ' kN·m/m</b></code>（外支座梁边按弱嵌固取 max(0.5M跨中, 0.35M固支)） → <code>左=' + fx(r.mTopL, 2) + '</code>（' + (fe.L ? "固支" : "外边") + '），<code>右=' + fx(r.mTopR, 2) + '</code>（' + (fe.R ? "固支" : "外边") + '），<code>下=' + fx(r.mTopB, 2) + '</code>（' + (fe.B ? "固支" : "外边") + '），<code>上=' + fx(r.mTopT, 2) + '</code>（' + (fe.T ? "固支" : "外边") + '）');
        } else {
          mLines.push('双向板弯矩汇总：跨中 <code>M底X=' + fx(r.mBotX, 2) + '</code> / <code>M底Y=' + fx(r.mBotY, 2) + '</code>，支座负弯矩 <code>左=' + fx(r.mTopL, 2) + ' / 右=' + fx(r.mTopR, 2) + ' / 下=' + fx(r.mTopB, 2) + ' / 上=' + fx(r.mTopT, 2) + ' kN·m/m</code>');
        }
        h.push(eqStep("2.2 双向板弹性弯矩计算", "《建筑结构静力计算手册》弹性双向板法", mLines));
      } else {
        var dirSpan = md.method === "oneWayX" ? r.lx : r.ly;
        var dirLbl = md.method === "oneWayX" ? "X 向" : "Y 向";
        var cMid = md.method === "oneWayX" ? md.cMX0 : md.cMY0;
        var cSup = md.method === "oneWayX" ? md.cSupX : md.cSupY;
        mLines.push('单向板受力方向：' + dirLbl + '（跨度 <code>l = ' + fx(dirSpan, 2) + ' m</code>），弯矩系数 <code>c跨中 = ' + fx(cMid, 4) + '</code>，<code>c固支 = ' + fx(cSup, 4) + '</code>');
        mLines.push('主受力方向弯矩：跨中 <code>M跨中 = ' + fx(cMid, 4) + '×' + fx(ld.qUls, 2) + '×' + fx(dirSpan, 2) + '² = <b>' + fx(md.method === "oneWayX" ? r.mBotX : r.mBotY, 2) + ' kN·m/m</b></code>；垂直方向按构造分布筋控制（取 0.2M跨中 且满足最小配筋率）');
        h.push(eqStep("2.2 单向板弯矩计算", "GB 50010 §9.1 / 连续板系数法", mLines));
      }
    } else if (r.momentDetail) {
      var fm = r.momentDetail;
      var fLines = [
        '有限元壳单元统计：共 ' + (fm.elemCount || 0) + ' 个壳单元，峰值弯矩 <code>|Mx|max = ' + fx(fm.mxRawMax, 2) + '</code>，<code>|My|max = ' + fx(fm.myRawMax, 2) + '</code>，最大扭矩 <code>|Mxy|max = ' + fx(fm.mxyMax, 2) + ' kN·m/m</code>'
      ];
      if (isDetail) {
        fLines.push('Wood-Armer 扭矩折算设计弯矩：<code>Mx* = |Mx| + |Mxy| = <b>' + fx(fm.mxMax, 2) + ' kN·m/m</b></code>，<code>My* = |My| + |Mxy| = <b>' + fx(fm.myMax, 2) + ' kN·m/m</b></code>');
        fLines.push('各控制部位包络弯矩：<code>M底X=' + fx(r.mBotX, 2) + '</code>，<code>M底Y=' + fx(r.mBotY, 2) + '</code>，<code>M左负=' + fx(r.mTopL, 2) + '</code>，<code>M右负=' + fx(r.mTopR, 2) + '</code>，<code>M下负=' + fx(r.mTopB, 2) + '</code>，<code>M上负=' + fx(r.mTopT, 2) + ' kN·m/m</code>');
      }
      h.push(eqStep("2.1 弹性壳有限元内力提取（Wood-Armer 折算）", "GB 50010 §5.4 / Wood-Armer 准则", fLines));
    }
    h.push('</div></div>');

    // 三、六控制截面正截面受弯配筋详细代入（仅详细公式模式展开）
    if (isDetail) {
      h.push('<div class="cb-sec"><h3>三、六控制截面正截面受弯配筋与承载力反算（逐项可手算复核）</h3><div class="cb-steps">');
      sections.forEach(function (sec) {
        h.push(renderSlabSectionSteps(sec, r.cc, r.rb));
      });
      h.push('</div></div>');
    }

    // 四、正常使用极限状态验算（裂缝 + 挠度 + 跨厚比 + 冲切）
    var secIdx = isDetail ? "四" : "三";
    h.push('<div class="cb-sec"><h3>' + secIdx + '、正常使用极限状态与抗冲切验算</h3><div class="cb-steps">');
    if (r.crackDetail) {
      var cr = r.crackDetail;
      var crLines = [];
      if (isDetail) {
        crLines.push('最不利裂缝控制截面：<b>' + esc(cr.name) + '</b>（实配 ' + esc(cr.specText) + '，<code>As = ' + fx(cr.asReal, 1) + ' mm²/m</code>，<code>h0 = ' + fx(cr.h0, 0) + ' mm</code>，准永久弯矩 <code>Mq = ' + fx(cr.Mq, 2) + ' kN·m/m</code>）');
        crLines.push('有效配筋率与钢筋应力：<code>ρte = clamp(As/(0.5bh), 0.01, 0.10) = <b>' + fx(cr.rhoTe, 4) + '</b></code>；<code>σsq = Mq·10⁶/(0.87·h0·As) = (' + fx(cr.Mq, 2) + '×10⁶)/(0.87×' + fx(cr.h0, 0) + '×' + fx(cr.asReal, 1) + ') = <b>' + fx(cr.sigmaSq, 1) + ' MPa</b></code>');
        crLines.push('不均匀系数：<code>ψ = clamp(1.1 - 0.65·ftk/(ρte·σsq), 0.2, 1.0) = clamp(1.1 - 0.65×' + r.cc.ftk + '/(' + fx(cr.rhoTe, 4) + '×' + fx(cr.sigmaSq, 1) + ')) = <b>' + fx(cr.psi, 3) + '</b></code>');
        crLines.push('最大裂缝宽度代入（<code>cs = clamp(' + fx(cr.cCov, 0) + ', 20, 65) = ' + fx(cr.cs, 0) + ' mm</code>，<code>deq = ' + cr.dia + ' mm</code>）：<code>wmax = 1.9·ψ·(σsq/Es)·(1.9cs + 0.08·deq/ρte) = 1.9×' + fx(cr.psi, 3) + '×(' + fx(cr.sigmaSq, 1) + '/' + r.rb.Es + ')×(1.9×' + fx(cr.cs, 0) + ' + 0.08×' + cr.dia + '/' + fx(cr.rhoTe, 4) + ') = <b>' + fx(cr.wmax, 3) + ' mm</b></code> ' + (cr.ok ? "≤" : "＞") + ' <code>[w] = ' + fx(cr.wLim, 2) + ' mm</code> ' + badge(cr.ok));
      } else {
        crLines.push('最不利截面（' + esc(cr.name) + '，<code>Mq=' + fx(cr.Mq, 2) + ' kN·m/m</code>）：<code>wmax = <b>' + fx(cr.wmax, 3) + ' mm</b></code> ' + (cr.ok ? "≤" : "＞") + ' <code>[w] = ' + fx(cr.wLim, 2) + ' mm</code> ' + badge(cr.ok));
      }
      h.push(eqStep("最大裂缝宽度验算（准永久组合）", "GB 50010 §7.1.2", crLines));
    }

    if (r.deflDetail) {
      var df = r.deflDetail;
      var dfLines = [];
      if (isDetail) {
        dfLines.push('短跨计算板带：' + df.shortDir + ' 向（<code>l0 = ' + fx(df.l0mm, 0) + ' mm</code>，<code>h0 = ' + fx(df.h0, 0) + ' mm</code>，<code>As = ' + fx(df.asReal, 1) + ' mm²/m</code>，<code>ρ = ' + fx(df.rho * 100, 3) + '%</code>，<code>αE = Es/Ec = ' + fx(df.alphaE, 2) + '</code>）');
        dfLines.push('短期刚度：<code>Mk = ' + fx(df.Mk, 2) + ' kN·m/m</code>，<code>Mq = ' + fx(df.Mq, 2) + ' kN·m/m</code>，<code>ψ = ' + fx(df.psi, 3) + '</code> → <code>Bs = Es·As·h0² / (1.15ψ + 0.2 + 6αE·ρ) = <b>' + (df.Bs / 1e12).toFixed(3) + '×10¹² N·mm²/m</b></code>');
        dfLines.push('长期刚度：<code>θ = ' + fx(df.theta, 1) + '</code> → <code>B = Mk / [Mq(θ - 1) + Mk] · Bs = <b>' + (df.B / 1e12).toFixed(3) + '×10¹² N·mm²/m</b></code>（毛截面 <code>EcI0 = ' + (df.EcI0 / 1e12).toFixed(3) + '×10¹² N·mm²/m</code>）');
        dfLines.push('受弯挠度代入（支承系数 <code>αf = ' + fx(df.alphaF, 4) + '</code>）：<code>f = αf·Mk·l0² / B = ' + fx(df.alphaF, 4) + '×(' + fx(df.Mk, 2) + '×10⁶)×' + fx(df.l0mm, 0) + '² / (' + (df.B / 1e12).toFixed(3) + '×10¹²) = <b>' + fx(df.val, 2) + ' mm</b></code> ' + (df.ok ? "≤" : "＞") + ' <code>[f] = l0/' + df.limDen + ' = ' + fx(df.lim, 2) + ' mm</code> ' + badge(df.ok));
        dfLines.push('板厚刚度跨厚比核对：<code>l0/h = ' + fx(df.l0mm, 0) + ' / ' + fx(r.geom.h, 0) + ' = <b>' + fx(df.spanThickRatio, 1) + '</b></code> ' + (df.spanThickOk ? "≤" : "＞") + ' <code>' + df.spanThickLim + '</code> ' + badge(df.spanThickOk, "✔ 满足", "提示偏薄"));
      } else {
        dfLines.push('短跨挠度：<code>f = <b>' + fx(df.val, 2) + ' mm</b></code> ' + (df.ok ? "≤" : "＞") + ' <code>[f] = l0/' + df.limDen + ' = ' + fx(df.lim, 2) + ' mm</code> ' + badge(df.ok) + '；跨厚比 <code>l0/h = ' + fx(df.spanThickRatio, 1) + '/' + df.spanThickLim + '</code> ' + badge(df.spanThickOk, "✔", "偏薄"));
      }
      h.push(eqStep("短期/长期刚度、挠度与跨厚比验算", "GB 50010 §7.2.2 / §7.2.3 / 表3.4.3 / §9.1.2", dfLines));
    }

    if (r.punchDetail) {
      var pd = r.punchDetail;
      var pLines = [];
      if (isDetail) {
        pLines.push('临界截面周长（按柱宽 ' + pd.colSize + '×' + pd.colSize + ' mm 估算）：<code>um = 4×(' + pd.colSize + ' + ' + fx(pd.h0, 0) + ') = <b>' + fx(pd.um, 0) + ' mm</b></code>；峰值剪力 <code>vmax = ' + fx(pd.vMax, 2) + ' kN/m</code> → <code>Fl = vmax·um = <b>' + fx(pd.Fl, 2) + ' kN</b></code>');
        pLines.push('受冲切承载力：<code>Fcap = 0.7·βh·ft·um·h0 = 0.7×' + fx(pd.betaH, 2) + '×' + r.cc.ft + '×' + fx(pd.um, 0) + '×' + fx(pd.h0, 0) + '×10⁻³ = <b>' + fx(pd.FpunchCap, 2) + ' kN</b></code>（<code>η冲 = ' + fx(pd.punchRatio, 3) + '</code>） ' + badge(pd.ok));
      } else {
        pLines.push('<code>Fl = ' + fx(pd.Fl, 1) + ' kN</code> ' + (pd.ok ? "≤" : "＞") + ' <code>Fcap = ' + fx(pd.FpunchCap, 1) + ' kN</code>（<code>η冲 = ' + fx(pd.punchRatio, 3) + '</code>） ' + badge(pd.ok));
      }
      h.push(eqStep("板受冲切承载力验算", "GB 50010 §6.5.1", pLines));
    }
    h.push('</div></div>');

    // 五、材料用量估算 + 送审结论签字栏
    var areaM2 = (r.geom && r.geom.areaM2) || (r.lx * r.ly);
    var concV = areaM2 * (r.t || 0.12);
    var asBotSum = ((sections[0] && sections[0].asReal) || 0) + ((sections[1] && sections[1].asReal) || 0); // mm²/m
    var botW = asBotSum * 1e-6 * areaM2 * 7850;
    // 四边支座负筋伸入板内约 0.25 跨，按各边长度估算负筋重量
    var topW = ((((sections[2] && sections[2].asReal) || 0) + ((sections[3] && sections[3].asReal) || 0)) * (r.ly * 0.25 * r.lx)
      + (((sections[4] && sections[4].asReal) || 0) + ((sections[5] && sections[5].asReal) || 0)) * (r.lx * 0.25 * r.ly)) * 1e-6 * 7850;
    var totW = botW + topW;
    h.push('<div class="cb-sec"><h3>材料用量估算（单块楼板 ' + fx(areaM2, 2) + ' m²）</h3><div class="cb-kv-grid">'
      + '<div><span>混凝土体积</span><b>' + fx(concV, 3) + ' m³</b></div>'
      + '<div><span>板底筋估算</span><b>' + fx(botW, 1) + ' kg</b></div>'
      + '<div><span>支座负筋估算</span><b>' + fx(topW, 1) + ' kg</b></div>'
      + '<div><span>钢筋合计 / 含钢量</span><b>' + fx(totW, 1) + ' kg（' + fx(totW / Math.max(areaM2, 0.01), 1) + ' kg/m²）</b></div>'
      + '</div></div>');
    h.push('<div class="cb-conclusion ' + (r.ok ? "ok" : "fail") + '">'
      + '<div class="cb-con-t">' + (r.ok ? "✔ 综合结论：楼板 " + esc(lbl) + " 满足现行规范正截面受弯、裂缝、挠度及构造配筋要求。" : "✘ 综合结论：楼板 " + esc(lbl) + " 存在不满足项，请检查上方标红截面或调整板厚/实配钢筋。") + '</div>'
      + '<div class="cb-sign-row"><span>计算：____________</span><span>校对：____________</span><span>审核：____________</span><span>日期：' + new Date().toISOString().slice(0, 10) + '</span></div>'
      + '</div>');

    return h.join("");
  }

  function renderSlabHtml(sl, r, opts) {
    opts = opts || {};
    var h = ['<div class="cb-doc">'];
    h.push(renderSlabToolbar(sl, r, opts));
    h.push(renderSlabHeaderCard(sl, r, opts));
    h.push(renderSlabBody(sl, r, opts));
    h.push('</div>');
    return h.join("");
  }

  /* ==================== 8. 总渲染与交互绑定 ==================== */

  function renderHtml(m, r, opts) {
    opts = opts || {};
    if (r && r.kind === "slab") {
      return renderSlabHtml(m, r, opts);
    }
    var isDetail = opts.detailMode !== "simple";
    var h = ['<div class="cb-doc">'];
    h.push(renderTopToolbar(m, r, opts));
    h.push(renderHeaderCard(m, r, opts));
    if (isDetail && opts.combos && opts.combos.length) {
      h.push(renderCombosSection(opts.combos));
    }
    if (r.type === "steel") {
      h.push(renderSteelBody(m, r, opts));
    } else if (r.kind === "col" || r.kind === "brace") {
      h.push(renderColBody(m, r, opts));
    } else {
      h.push(renderBeamBody(m, r, opts));
    }
    h.push(renderFooter(m, r, opts));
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
      var sp = t.getAttribute("data-cb-slab-pos");
      var sf = t.getAttribute("data-cb-slab-field");
      if (sp && sf && handlers.onSlabBarTune) {
        handlers.onSlabBarTune(sp, sf, parseInt(t.value, 10));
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
      var jmpEl = t.closest ? t.closest("[data-cb-jump]") : (t.getAttribute("data-cb-jump") ? t : null);
      if (jmpEl) {
        var targetSel = jmpEl.getAttribute("data-cb-jump");
        var dest = null;
        if (targetSel && targetSel.charAt(0) === "#") {
          dest = rootEl.querySelector(targetSel) || (typeof document !== "undefined" ? document.getElementById(targetSel.slice(1)) : null);
        }
        if (!dest) {
          var allFails = Array.prototype.slice.call(rootEl.querySelectorAll(".cb-fail-target, .cb-zone-card.fail"));
          if (!allFails.length) {
            allFails = Array.prototype.slice.call(rootEl.querySelectorAll(".cb-sec .cb-badge.fail"));
          }
          if (allFails.length) {
            var curIdx = (rootEl._cbFailIdx || 0) % allFails.length;
            dest = allFails[curIdx];
            rootEl._cbFailIdx = (curIdx + 1) % allFails.length;
          }
        }
        if (dest && dest.scrollIntoView) {
          dest.scrollIntoView({ behavior: "smooth", block: "center" });
          dest.classList.remove("cb-jump-flash");
          void dest.offsetWidth;
          dest.classList.add("cb-jump-flash");
          setTimeout(function () { if (dest && dest.classList) { dest.classList.remove("cb-jump-flash"); } }, 1700);
        }
        return;
      }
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
    drawSlabPlanDiagramSVG: drawSlabPlanDiagramSVG,
    drawSlabSectionDiagramSVG: drawSlabSectionDiagramSVG,
    renderSlabHtml: renderSlabHtml,
    renderHtml: renderHtml,
    bindInteractions: bindInteractions
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameCalcBook = api;
})(typeof window !== "undefined" ? window : globalThis);
