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

    // 绘制上下部纵筋（精确支持单排 / 双排 / 三排及大小直径搭配，角部通长筋置于两端外侧）
    function drawRows(bar, isTop, col) {
      var rows = bar.rows || [bar.n];
      var rowItems = bar.rowItems || null;
      var rRef = clamp((bar.dMax || bar.d || 16) * sc * 0.50, 2.3, 4.4);
      var xL = bx + pad + rRef + 1, xR = bx + bw - pad - rRef - 1;
      rows.forEach(function (cnt, ri) {
        var dyRow = pad + rRef + 1.5 + ri * (rRef * 2.5 + 2.5);
        var py = isTop ? (by + dyRow) : (by + bh - dyRow);
        // 展开该排每个点的直径（22G101-1：角部通长筋对称放两端，附加筋居中对称排列）
        var barDias = [];
        var barIsCont = [];
        if (rowItems && rowItems[ri] && rowItems[ri].length) {
          var segs = rowItems[ri];
          if (ri === 0 && segs.length >= 2 && segs[0].role === "cont" && segs[0].n === 2) {
            barDias.push(segs[0].d); barIsCont.push(true);
            for (var si = 1; si < segs.length; si++) {
              for (var k2 = 0; k2 < segs[si].n; k2++) { barDias.push(segs[si].d); barIsCont.push(false); }
            }
            barDias.push(segs[0].d); barIsCont.push(true);
          } else {
            segs.forEach(function (sg) {
              for (var k3 = 0; k3 < sg.n; k3++) { barDias.push(sg.d); barIsCont.push(sg.role === "cont"); }
            });
          }
        }
        var totalK = barDias.length || cnt;
        for (var k = 0; k < totalK; k++) {
          var dk = barDias[k] || bar.d || 16;
          var rBar = clamp(dk * sc * 0.50, 2.2, 4.6);
          var px = totalK === 1 ? (xL + xR) / 2 : (xL + (xR - xL) * k / (totalK - 1));
          s += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="' + rBar.toFixed(1) + '" fill="' + col + '" stroke="' + (barIsCont[k] ? pal.text : pal.bg) + '" stroke-width="' + (barIsCont[k] ? "0.9" : "0.6") + '"/>';
        }
      });
    }
    drawRows(z.top.bar, true, domTop ? pal.rebarMain : pal.rebarComp);
    drawRows(z.bot.bar, false, domBot ? pal.rebarMain : pal.rebarComp);

    // 若配有构造/受扭腰筋（G / N），在梁腹板左右两侧对称绘出腰筋圆点
    if (z._waist && z._waist.nPerSide > 0) {
      var nW = z._waist.nPerSide;
      var rW = clamp((z._waist.d || 12) * sc * 0.45, 2.0, 3.6);
      var yTopW = by + pad + rW + 10, yBotW = by + bh - pad - rW - 10;
      if (yBotW > yTopW + 6) {
        for (var wi = 0; wi < nW; wi++) {
          var pyW = yTopW + (yBotW - yTopW) * (wi + 1) / (nW + 1);
          s += '<circle cx="' + (bx + pad + rW + 1).toFixed(1) + '" cy="' + pyW.toFixed(1) + '" r="' + rW.toFixed(1) + '" fill="' + pal.stirrup + '" stroke="' + pal.bg + '" stroke-width="0.5"/>';
          s += '<circle cx="' + (bx + bw - pad - rW - 1).toFixed(1) + '" cy="' + pyW.toFixed(1) + '" r="' + rW.toFixed(1) + '" fill="' + pal.stirrup + '" stroke="' + pal.bg + '" stroke-width="0.5"/>';
        }
      }
    }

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
    var deqNote = (side.bar.isMixed && side.bar.deq) ? ('，等效直径 <code>deq = ' + fx(side.bar.deq, 1) + ' mm</code>') : '';
    var matchNote = (side.bar.contMatch && side.bar.contMatch.matched) ? ('（匹配集中标注通长筋 ' + side.bar.contMatch.nCont + (side.bar.tag || 'C') + side.bar.contMatch.dCont + '）') : '';
    lines.push('实配纵筋：<b>' + esc(side.bar.text) + '</b>' + slsTag + matchNote + '（实配面积 <code>As,real = <b>' + fx(side.bar.area, 1) + ' mm²</b></code>' + deqNote + '，全截面 <code>ρ = ' + fx(side.rhoReal * 100, 2) + '%</code>，有效截面 <code>ρeff = As/(b·h0) = <b>' + fx(rhoEff * 100, 2) + '%</b></code>，排布：' + (side.bar.rowCount === 3 ? ("三排 " + side.bar.rowText) : (side.bar.rowCount === 2 ? ("双排 " + side.bar.rowText) : (side.bar.rowCount > 3 ? (side.bar.rowCount + "排 " + side.bar.rowText) : "单排"))) + '，最紧排净距 sn=' + fx(side.bar.sn, 1) + 'mm ' + (side.bar.spacingOk ? "≥" : "＜") + ' ' + fx(side.bar.snMin, 1) + 'mm）');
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
    if (r.pingfa) {
      var pf = r.pingfa;
      var pfChk = pf.checks || {};
      var wDet = pf.waistDetail || r.waist || null;
      var pfBadges = [];
      pfBadges.push(badge(pfChk.topContMatched !== false && pfChk.botContMatched !== false, "通长筋匹配 ✔", "通长筋不匹配"));
      if (pfChk.rowRuleOk !== undefined) { pfBadges.push(badge(pfChk.rowRuleOk !== false, "排布 r0≥r1≥2 ✔", "排布不规范")); }
      if (r.seismic && (r.seismic.id === "g1" || r.seismic.id === "g2")) {
        pfBadges.push(badge(pfChk.topQuarterRuleOk !== false && pfChk.botQuarterRuleOk !== false, "抗震1/4通长筋 ✔", "通长筋<1/4"));
      }
      if (pf.topErect) { pfBadges.push(badge(true, "多肢箍架立筋 " + pf.topErect)); }
      if (pfChk.colAnchorageOk === false) { pfBadges.push(badge(false, "柱宽锚固超限")); }
      else if (pf.detailing && pf.detailing.colAnchorage && pf.detailing.colAnchorage.dMaxByCol < 32) {
        pfBadges.push(badge(true, "柱宽限径 ≤C" + pf.detailing.colAnchorage.dMaxByCol));
      }
      if (wDet) { pfBadges.push(badge(true, (wDet.kind === "N" ? "抗扭腰筋 " : "构造腰筋(hw=" + wDet.hw + ") ") + wDet.text + " · 拉筋 " + wDet.tieText)); }
      if (pf.mergeInfo && pf.mergeInfo.count > 1) {
        var mInf = pf.mergeInfo;
        pfBadges.push(badge(true, "YJK归并 " + mInf.code + "（共" + mInf.count + "根" + (mInf.enveloped ? (" · 包络差异" + mInf.maxDiffPct + "%≤" + Math.round(mInf.mergeFactor * 100) + "%") : " · 完全一致") + "）"));
      }
      var detB = pf.detailing || null;
      var detRow = detB
        ? ('<div style="grid-column:1/-1"><span>22G101-1 施工详图构造</span><div class="cb-subcell">'
          + '加密区 <b>' + esc(detB.lne) + '</b> · 锚固 <b>laE=' + detB.laE + 'mm</b>（弯锚平直段 0.4labE=' + detB.bendStraight + 'mm）· '
          + esc(detB.negLen1) + ' / ' + esc(detB.negLen2)
          + (detB.colAnchorage && detB.colAnchorage.note ? (' · ' + esc(detB.colAnchorage.note)) : '')
          + '</div></div>')
        : '';
      h.push('<div class="cb-kv-grid" style="margin-bottom:8px;padding:8px 10px;border:1px solid var(--cb-bd,#cbd5e1);border-radius:6px">'
        + '<div><span>22G101-1 集中标注</span><b>' + esc(pf.centerLine) + '</b></div>'
        + '<div><span>本跨原位标注</span><b>' + esc(pf.inSituText || "均由集中标注通长筋包络（无附加原位筋）") + '</b></div>'
        + '<div style="grid-column:1/-1"><span>YJK / 22G101-1 平法核对</span><div>' + pfBadges.join(" ") + '</div></div>'
        + detRow
        + '</div>');
    }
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
      z._waist = r.waist || null;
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
          var palColEff = palette(isLight);
          pmmLines.push('双向无支撑与计算长度（' + esc(r.effLen.codeRef || 'GB 50010') + '）：<code>l0x = ' + fx(r.effLen.muX, 2) + '×Lu,x(' + fx(r.effLen.LuX, 2) + 'm) = ' + fx((z.l0x || z.l0), 0) + ' mm</code>，<code>l0y = ' + fx(r.effLen.muY, 2) + '×Lu,y(' + fx(r.effLen.LuY, 2) + 'm) = ' + fx((z.l0y || z.l0), 0) + ' mm</code>，<code>l0x/h = ' + fx(z.slendX, 2) + '</code>，<code>l0y/b = ' + fx(z.slendY, 2) + '</code> → 稳定系数 <code>φ = ' + fx(z.phi, 3) + '</code>' + (r.effLen.note ? ('<br><span style="color:' + palColEff.muted + '">' + esc(r.effLen.note) + '</span>') : ''));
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

    function sci(v, d) {
      if (!isFinite(v)) { return "—"; }
      if (Math.abs(v) === 0) { return "0"; }
      if (Math.abs(v) >= 1e6 || Math.abs(v) < 1e-2) { return Number(v).toExponential(d == null ? 2 : d); }
      return Number(v).toFixed(d == null ? 2 : d);
    }

    function materialAndSecTablesHtml() {
      var refTb = (r.memberSlendRes || msRes || (wz && wz.tbRes)) || null;
      var out = "";
      if (refTb && refTb.mat && refTb.sec) {
        var mt = refTb.mat, sc = refTb.sec, lc = refTb.local || {}, pl = refTb.plastic || {};
        out += '<div style="margin-top:10px;font-size:12px;font-weight:700;color:' + pal.text + '">1.1 材料与规范参数来源</div>';
        out += '<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>'
          + '<th>参数</th><th>取值</th><th>来源 / 公式</th>'
          + '<th>参数</th><th>取值</th><th>来源 / 公式</th></tr></thead><tbody>'
          + '<tr><td>钢材牌号</td><td><b>' + esc(mt.grade) + '</b></td><td>构件材料属性</td>'
          + '<td>板厚分组 t_max</td><td><b>' + fx(mt.tMax != null ? mt.tMax : sc.tMax, 1) + ' mm</b></td><td>' + esc(mt.tRule || "max(tw, tf)") + '</td></tr>'
          + '<tr><td>屈服强度 fy</td><td><b>' + fx(mt.fy, 0) + ' MPa</b></td><td>' + esc(r.codeSteel) + ' 材料表</td>'
          + '<td>钢号修正系数 εk</td><td><b>' + fx(mt.epsK, 4) + '</b></td><td>√(235/fy) = √(235/' + fx(mt.fy, 0) + ')</td></tr>'
          + '<tr><td>抗拉/压/弯 f</td><td><b>' + fx(mt.f, 0) + ' MPa</b></td><td>' + esc(r.codeSteel) + ' (' + esc(mt.tRule || "") + ')</td>'
          + '<td>抗剪强度 fv</td><td><b>' + fx(mt.fv, 1) + ' MPa</b></td><td>' + esc(r.codeSteel) + ' (' + esc(mt.tRule || "") + ')</td></tr>'
          + '<tr><td>弹性模量 E</td><td><b>' + fx(mt.E, 0) + ' MPa</b></td><td>钢材弹性模量 2.06×10⁵</td>'
          + '<td>剪切模量 G</td><td><b>' + fx(mt.G, 0) + ' MPa</b></td><td>E / [2(1+ν)] = 7.9×10⁴</td></tr>'
          + '<tr><td>截面分类 / 等级</td><td><b>' + esc(sc.clsX) + '/' + esc(sc.clsY) + ' 类 · ' + esc(lc.secClass || "S1") + '</b></td><td>' + (sc.open ? '开口截面 η=1.0' : '闭口截面 η=0.7') + '</td>'
          + '<td>塑性发展系数 γx/γy</td><td><b>' + fx(pl.gammaX, 2) + ' / ' + fx(pl.gammaY, 2) + '</b></td><td>' + (pl.allow ? 'S1~S3 且无明显受扭' : '不计塑性发展（取 1.00）') + '</td></tr>'
          + '</tbody></table></div>';

        var tpInfo = (el && el.taperInfo) || null;
        var tapTitle = (tpInfo && tpInfo.tapered)
          ? ('1.2 控制截面几何特性（大端截面 · 变截面楔率 γ = ' + fx(tpInfo.gamma, 3) + '，h=' + fx(Math.min(r.sec.h, r.sec.hEnd || r.sec.h) * 1000, 0) + '~' + fx(Math.max(r.sec.h, r.sec.hEnd || r.sec.h) * 1000, 0) + ' mm）')
          : '1.2 控制截面完整几何特性';
        out += '<div style="margin-top:10px;font-size:12px;font-weight:700;color:' + pal.text + '">' + tapTitle + '</div>';
        out += '<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>'
          + '<th>参数</th><th>取值</th><th>参数</th><th>取值</th><th>参数</th><th>取值</th></tr></thead><tbody>'
          + '<tr><td>总高 H</td><td><b>' + fx(sc.H, 1) + ' mm</b></td><td>翼缘宽 B</td><td><b>' + fx(sc.B, 1) + ' mm</b></td><td>腹板净高 hw</td><td><b>' + fx(sc.hw, 1) + ' mm</b></td></tr>'
          + '<tr><td>腹板厚 tw</td><td><b>' + fx(sc.tw, 1) + ' mm</b></td><td>翼缘厚 tf</td><td><b>' + fx(sc.tf, 1) + ' mm</b></td><td>外伸宽 b1/b0</td><td><b>' + fx(sc.bOut, 1) + ' mm</b></td></tr>'
          + '<tr><td>毛面积 A</td><td><b>' + fx(sc.A, 0) + ' mm²</b></td><td>强轴 Ix</td><td><b>' + sci(sc.Ix, 3) + ' mm⁴</b></td><td>弱轴 Iy</td><td><b>' + sci(sc.Iy, 3) + ' mm⁴</b></td></tr>'
          + '<tr><td>强轴 Wx</td><td><b>' + sci(sc.Wx, 3) + ' mm³</b></td><td>弱轴 Wy</td><td><b>' + sci(sc.Wy, 3) + ' mm³</b></td><td>回转半径 ix / iy</td><td><b>' + fx(sc.ix, 2) + ' / ' + fx(sc.iy, 2) + ' mm</b></td></tr>'
          + '<tr><td>面积矩 Sx / Sy</td><td><b>' + sci(sc.Sx, 2) + ' / ' + sci(sc.Sy, 2) + ' mm³</b></td><td>扭转 It / Wt</td><td><b>' + sci(sc.It, 2) + ' / ' + sci(sc.Wt, 2) + '</b></td><td>翘曲 Iw / Ww</td><td><b>' + sci(sc.Iw, 2) + ' / ' + sci(sc.Ww, 2) + '</b></td></tr>'
          + (lc.postBucklingUsed
            ? ('<tr><td>有效面积 Ae</td><td><b>' + fx(lc.Ae, 0) + ' mm² (' + fx(lc.effAreaRatio * 100, 1) + '%)</b></td><td>有效 Wex</td><td><b>' + sci(lc.Wex, 3) + ' mm³ (' + fx(lc.effWxRatio * 100, 1) + '%)</b></td><td>有效 Wey</td><td><b>' + sci(lc.Wey, 3) + ' mm³</b></td></tr>')
            : '')
          + '</tbody></table></div>';
      }
      return out;
    }

    function effLenHtml(secTitle, detailed) {
      if (!el) { return ""; }
      var out = '<div class="cb-sec"><h3>' + esc(secTitle) + '</h3>';
      out += '<div class="cb-kv-grid">'
        + '<div><span>计算方法 / 侧移类型</span><b>' + esc(el.swayLabel || (el.swayMode === "nonsway" ? "无侧移框架" : "有侧移框架")) + '</b></div>'
        + '<div><span>强轴平面（x）</span><b>' + (isFinite(el.LuX) ? ('Lu,x=' + fx(el.LuX, 2) + 'm · ') : '') + 'K1x=' + fmtK(el.K1x) + ' / K2x=' + fmtK(el.K2x) + ' → μx=' + fx(el.muX, 3) + '（l0x=' + fx(el.l0x, 2) + ' m）</b></div>'
        + '<div><span>弱轴平面（y）</span><b>' + (isFinite(el.LuY) ? ('Lu,y=' + fx(el.LuY, 2) + 'm · ') : '') + 'K1y=' + fmtK(el.K1y) + ' / K2y=' + fmtK(el.K2y) + ' → μy=' + fx(el.muY, 3) + '（l0y=' + fx(el.l0y, 2) + ' m）</b></div>'
        + '<div><span>长细比限值 [λ]</span><b>' + (r.lamLim || 150) + (r.seismic && r.seismic.id && r.seismic.id !== "none" ? ('（' + esc(r.seismic.label) + '）') : ('（' + esc(r.codeSteel) + ' 非抗震受压）')) + '</b></div>'
        + '</div>';

      if (detailed) {
        var mth = el.inPlaneMethod || el.method || "";
        var steps = [];
        var tpI = el.taperInfo || {};
        if (tpI.tapered) {
          steps.push('变截面参考参数：楔率 <code>γ = (h_max − h_min) / h_min = <b>' + fx(tpI.gamma, 3) + '</b></code>，大端 <code>I_max = ' + sci(tpI.IzMax, 4) + ' m⁴</code>，小端 <code>I_min = ' + sci(tpI.IzMin, 4) + ' m⁴</code>，等效 <code>I_eq = ' + sci(tpI.IzEq, 4) + ' m⁴</code>（<code>I_eq/I_max = ' + fx(tpI.IzEq / Math.max(tpI.IzMax, 1e-12), 3) + '</code>）。');
        }
        if (el.manual) {
          steps.push('用户手动指定计算长度系数：<code>μx = ' + fx(el.muX, 3) + '</code>，<code>l0x = μx × L = ' + fx(el.muX, 3) + ' × ' + fx(el.segL || r.L, 2) + ' = <b>' + fx(el.l0x, 2) + ' m</b></code>。');
        } else if (mth === "gb51022_a08") {
          if (el.isRocker) {
            steps.push('本柱两端铰接判定为<b>摇摆柱</b>：不提供抗侧刚度，规范规定本柱 <code>μx = 1.000</code>，<code>l0x = 1.000 × ' + fx(el.LuX || r.L, 2) + ' = <b>' + fx(el.l0x, 2) + ' m</b></code>；其竖向轴力已计入整体 <code>Q_all</code>。');
          } else {
            var dPer = el.driftPerKN;
            var Klat = el.Klat;
            var Qf = el.Qframe != null ? el.Qframe : el.Qall;
            var Qr = el.Qrocker || 0;
            var Qa = el.Qall;
            var lamK = el.lambdaK;
            var Hcol = el.a08H || el.LuX || r.L;
            var Ekn = el.a08E || 2.06e8;
            var Iref = el.a08Imax || tpI.IzMax;
            var nRef = el.a08Nref || el.a08N;
            var PcrM = el.a08PcrMod;
            if (isFinite(dPer) && isFinite(Klat)) {
              steps.push('① 单位总水平力试算（均匀分配至 ' + (el.eaveNodeCount || 1) + ' 个檐口节点）：<code>Fh = 1.0 kN → Δ = ' + sci(dPer, 4) + ' m → K_lat = Fh / Δ = 1.0 / ' + sci(dPer, 4) + ' = <b>' + fx(Klat, 2) + ' kN/m</b></code>');
            }
            if (isFinite(Qa)) {
              steps.push('② 竖向荷载侧移刚度需求：<code>Q_frame = Σ(Nj/hj) = ' + fx(Qf, 2) + ' kN/m</code>' + (Qr > 1e-6 ? ('，<code>Q_rocker = Σ(Nk·Lk/hk²) = ' + fx(Qr, 2) + ' kN/m</code>（' + (el.rockerCount || 0) + '根摇摆柱）') : '') + ' → <code>Q_all = Q_frame + Q_rocker = <b>' + fx(Qa, 2) + ' kN/m</b></code>');
            }
            if (isFinite(lamK) && isFinite(Klat) && isFinite(Qa)) {
              steps.push('③ 整体刚度稳定临界系数：<code>λK = (π²/12) × K_lat / Q_all = 0.82247 × ' + fx(Klat, 2) + ' / ' + fx(Qa, 2) + ' = <b>' + fx(lamK, 3) + '</b></code>');
            }
            if (isFinite(nRef) && isFinite(PcrM)) {
              steps.push('④ 本柱参考轴力与等效临界力（轻载柱按平均柱力 10% 兜底）：<code>N = ' + fx(el.a08N || 0, 2) + ' kN → N_ref = ' + fx(nRef, 2) + ' kN → Pcr,mod = λK × N_ref = ' + fx(lamK, 3) + ' × ' + fx(nRef, 2) + ' = <b>' + fx(PcrM, 1) + ' kN</b></code>');
              var muCalc = el.muXRaw != null ? el.muXRaw : el.muX;
              steps.push('⑤ 反算大端计算长度系数：<code>μx,raw = √[π²·E·I_max / (Pcr,mod·H²)] = √[9.8696 × ' + sci(Ekn, 3) + ' × ' + sci(Iref, 4) + ' / (' + fx(PcrM, 1) + ' × ' + fx(Hcol, 2) + '²)] = <b>' + fx(muCalc, 3) + '</b></code>' + (muCalc < 1.0 ? ('（&lt; 1.000，按 GB 51022 A.0.8 强制取 <b>1.000</b>）') : ''));
            }
            steps.push('⑥ 最终面内计算长度：<code>l0x = μx × H = ' + fx(el.muX, 3) + ' × ' + fx(Hcol, 2) + ' = <b>' + fx(el.l0x, 2) + ' m</b></code>');
          }
        } else if (mth === "buckling" || mth === "buckling_3d") {
          var bLam = el.lambdaCr, bN = el.bucklingN, bPcr = el.Pcr, bE = el.bucklingE || 2.06e8, bI = el.bucklingIref || tpI.IzMax, bH = el.segL || r.L;
          var bNEx = el.NEx != null ? el.NEx : ((Math.PI * Math.PI * bE * bI) / Math.max(bH * bH, 1e-9));
          var dimTag = el.is3DBuckling ? "3D 空间" : "2D 平面";
          var modeTag = el.bucklingModeNo ? ("控制阶 B" + el.bucklingModeNo + (el.bucklingDomDirX ? ("·" + el.bucklingDomDirX) : "")) : "最小正屈曲模态";
          var skipTag = el.bucklingSkippedLocal > 0 ? ("，已自动跳过 " + el.bucklingSkippedLocal + " 阶局部伪模态") : "";
          var refTag = el.bucklingRefCaseLabel ? ("，参考组合：" + esc(el.bucklingRefCaseLabel)) : "";
          var thEqB = (bLam > 1e-6) ? (1 / bLam) : 0;
          steps.push('① 整栋 ' + dimTag + '弹性特征值屈曲求解（<code>Ke·φ = λcr·(-Kg)·φ</code>，' + modeTag + skipTag + refTag + '）：临界系数 <code>λcr,x = <b>' + fx(bLam, 3) + '</b></code>（等效 <code>θ_II = 1/λcr = ' + fx(thEqB, 4) + '</code>）');
          if (isFinite(bN) && isFinite(bPcr)) {
            steps.push('② 强轴单杆欧拉临界力与本杆临界轴压力：<code>NE,x = π²·E·Ix / L² = 9.8696 × ' + sci(bE, 3) + ' × ' + sci(bI, 4) + ' / ' + fx(bH, 3) + '² = <b>' + fx(bNEx, 1) + ' kN</b></code>；参考轴压 <code>Nref = ' + fx(bN, 2) + ' kN</code> → <code>Pcr,x = λcr,x × Nref = ' + fx(bLam, 3) + ' × ' + fx(bN, 2) + ' = <b>' + fx(bPcr, 1) + ' kN</b></code>');
            var muXRawTxt = (el.muXRaw != null && Math.abs(el.muXRaw - el.muX) > 1e-3) ? ('（原始 ' + fx(el.muXRaw, 3) + '，限幅至 ' + fx(el.muX, 3) + '）') : '';
            steps.push('③ 强轴计算长度系数反算：<code>μx = √(NE,x / Pcr,x) = √(' + fx(bNEx, 1) + ' / ' + fx(bPcr, 1) + ') = <b>' + fx(el.muX, 3) + '</b></code>' + muXRawTxt + ' → <code>l0x = μx × L = ' + fx(el.muX, 3) + ' × ' + fx(bH, 3) + ' = <b>' + fx(el.l0x, 3) + ' m</b></code>');
          } else {
            steps.push('② 面内计算长度：<code>l0x = μx × L = ' + fx(el.muX, 3) + ' × ' + fx(bH, 3) + ' = <b>' + fx(el.l0x, 3) + ' m</b></code>');
          }
          if (el.is3DBuckling && isFinite(el.PcrY) && isFinite(el.bucklingIyRef)) {
            var bLamY = el.bucklingLambdaCrY || bLam;
            var bNEy = el.NEy != null ? el.NEy : ((Math.PI * Math.PI * bE * el.bucklingIyRef) / Math.max(bH * bH, 1e-9));
            var muYRawTxt = (el.muYRaw != null && Math.abs(el.muYRaw - el.muY) > 1e-3) ? ('（原始 ' + fx(el.muYRaw, 3) + '，限幅至 ' + fx(el.muY, 3) + '）') : '';
            steps.push('④ 3D 弱轴（Y向）屈曲反算（控制阶 B' + (el.bucklingModeNoY || el.bucklingModeNo || 1) + '，<code>λcr,y = ' + fx(bLamY, 3) + '</code>）：<code>NE,y = π²·E·Iy / L² = ' + fx(bNEy, 1) + ' kN</code>，<code>Pcr,y = λcr,y × Nref = ' + fx(el.PcrY, 1) + ' kN</code> → <code>μy = √(NE,y / Pcr,y) = <b>' + fx(el.muY, 3) + '</b></code>' + muYRawTxt + ' → <code>l0y = <b>' + fx(el.l0y, 3) + ' m</b></code>');
          }
        } else if (mth === "gb50017_e") {
          function fmtEndTraceE(lbl, et, axisK) {
            if (!et) { return ""; }
            var bDesc = (et.beamTraces && et.beamTraces.length)
              ? et.beamTraces.map(function (bt) {
                  var farTxt = bt.farPinned ? "远端铰接" : (bt.farFixed ? "远端固接" : (bt.isSway ? "有侧移对称反弯" : "无侧移远端刚接"));
                  return '梁链[M' + bt.ids.join('-M') + ', ΣL=' + fx(bt.totalL, 2) + 'm, ' + farTxt + ']: Kz=' + fx(bt.kz, 1) + ' kN·m/rad';
                }).join('；')
              : (et.fixNote || '无刚接梁（Kz=0）');
            return lbl + '：<code>ic = E·I/Lu = ' + fx(et.selfIc, 1) + '</code>，<code>Σic = ' + fx(et.sumCol, 1) + '</code>，' + bDesc +
              ' → <code>Σ(Kz/' + (et.beamKFac || 6) + ') = ' + fx(et.sumBeamEq, 1) + '</code> → <b>' + axisK + ' = ' + fmtK(et.K) + '</b>';
          }
          if (el.endTraceTop) { steps.push('① X向柱顶约束：' + fmtEndTraceE("上端", el.endTraceTop, "K1x")); }
          if (el.endTraceBot) { steps.push('② X向柱底约束：' + fmtEndTraceE("下端", el.endTraceBot, "K2x")); }
          var eqXStr = (el.eqResidualX != null && isFinite(el.eqResidualX)) ? ('，方程残差 <code>|f(αx)| = ' + sci(Math.abs(el.eqResidualX), 2) + '</code>') : '';
          var tblTagE = el.tableRef || (el.swayMode === "nonsway" ? "表 E.0.1（无侧移框架）" : "表 E.0.2（有侧移框架）");
          var eqFormulaE = (el.swayMode === "nonsway")
            ? '4K₁K₂[2(1−cosα)−αsinα]+2(K₁+K₂)α(sinα−αcosα)+α³sinα=0'
            : '(36K₁K₂−α²)sinα+6(K₁+K₂)αcosα=0';
          steps.push('③ GB 50017 附录E <b>' + esc(tblTagE) + '</b> 超越方程求解（<code>' + eqFormulaE + '</code>，<code>α = π/μ</code>）：<code>K1x=' + fmtK(el.K1x) + ', K2x=' + fmtK(el.K2x) + '</code> → <code>αx = ' + fx(el.alphaX || (Math.PI / Math.max(el.muX, 1e-6)), 4) + '</code>' + eqXStr + ' → <code>μx = π/αx = <b>' + fx(el.muX, 3) + '</b></code> → <code>l0x = μx·Lu,x = ' + fx(el.muX, 3) + ' × ' + fx(el.LuX || r.L, 2) + ' = <b>' + fx(el.l0x, 2) + ' m</b></code>');
          if (el.K1y != null && el.K2y != null) {
            if (el.endTraceTopY) { steps.push('④ Y向柱顶约束：' + fmtEndTraceE("上端", el.endTraceTopY, "K1y")); }
            if (el.endTraceBotY) { steps.push('⑤ Y向柱底约束：' + fmtEndTraceE("下端", el.endTraceBotY, "K2y")); }
            var eqYStr = (el.eqResidualY != null && isFinite(el.eqResidualY)) ? ('，方程残差 <code>|f(αy)| = ' + sci(Math.abs(el.eqResidualY), 2) + '</code>') : '';
            steps.push('⑥ Y向超越方程求解：<code>K1y=' + fmtK(el.K1y) + ', K2y=' + fmtK(el.K2y) + '</code> → <code>αy = ' + fx(el.alphaY || (Math.PI / Math.max(el.muY, 1e-6)), 4) + '</code>' + eqYStr + ' → <code>μy = <b>' + fx(el.muY, 3) + '</b></code> → <code>l0y = <b>' + fx(el.l0y, 2) + ' m</b></code>');
          }
        } else if (mth === "second_order_elastic") {
          var sm = el.secondOrderMeta || {};
          var th0 = sm.theta0 != null ? sm.theta0 : 0.004;
          if (sm.imperfectionSource === "buckling_mode") {
            steps.push('① GB 50017 §5.4 / JGJ 7 一致缺陷模态法：采用整体屈曲模态 <code>B' + (sm.imperfectionModes || [1]).join(", B") + '</code>，按 <b>' + esc(sm.imperfectionBaseLabel || "H/250") + '</b>（最大节点偏移 <code>Δ0 = ' + fx((sm.imperfectionAmp || 0) * 1000, 2) + ' mm</code>）施加 ±Δ 双向初始几何缺陷');
          } else {
            steps.push('① GB 50017 §5.4 整体初始缺陷假想水平力：<code>n_s = ' + (sm.nStories || 1) + '</code> 层，<code>θ0 = min(1/250, √(0.2+1/n_s)/250) = <b>' + fx(th0, 5) + ' (≈1/' + Math.round(1 / Math.max(th0, 1e-6)) + ')</b></code>' + (sm.maxNotional != null ? ('，最大总假想力 <code>Hn = ' + fx(sm.maxNotional, 2) + ' kN</code>') : ''));
          }
          steps.push('② 按 ULS 组合独立执行 P-Δ（<code>K + Kg(N)</code>）二阶弹性迭代（刚度不折减 <code>EI×1.00, EA×1.00</code>，共 ' + (sm.runCount || 0) + ' 个工况向，' + (sm.allConverged !== false ? '全部收敛 ✔' : '⚠ 存在未收敛') + '）：最大位移放大 <code>u_II/u_I = <b>' + fx(sm.maxAmpRatio || 1, 4) + '</b></code>' + (sm.thetaIICheck ? ('，最大二阶效应系数 <code>θ_II = <b>' + fx(sm.thetaIICheck.value, 4) + '</b></code>（等效 <code>B2 = 1/(1−θ_II) = ' + fx(sm.thetaIICheck.b2Eq, 3) + '</code>）') : ''));
          if (r.firstOrderForce) {
            var f1s = r.firstOrderForce;
            steps.push('③ 本杆一阶 vs 二阶控制内力对比（基准组合 <code>' + esc(f1s.baseComboId) + '</code>，站位 <code>x=' + fx(f1s.x, 2) + 'm</code>）：<code>N: ' + fx(f1s.N1, 2) + ' → <b>' + fx(f1s.N2, 2) + ' kN</b></code>；<code>Mx: ' + fx(f1s.Mx1, 2) + ' → <b>' + fx(f1s.Mx2, 2) + ' kN·m</b></code>' + (f1s.ampMx ? ('（放大 <b>' + fx(f1s.ampMx, 3) + '×</b>）') : '') + '；<code>My: ' + fx(f1s.My1, 2) + ' → <b>' + fx(f1s.My2, 2) + ' kN·m</b></code>' + (f1s.ampMy ? ('（放大 <b>' + fx(f1s.ampMy, 3) + '×</b>）') : ''));
          }
          steps.push('④ 规范计算长度规则（GB 50017 §5.4.1）：整体 P-Δ 效应已计入内力，但未显式计入构件自身 P-δ，柱计算长度系数强制取 <code>μx = 1.000</code>，<code>l0x = 1.000 × ' + fx(el.LuX || r.L, 3) + ' = <b>' + fx(el.l0x, 3) + ' m</b></code>（下方仍按 φx/φy 验算构件稳定）。');
        } else if (mth === "direct_elastic") {
          var dm = el.secondOrderMeta || {};
          var thD = dm.theta0 != null ? dm.theta0 : 0.004;
          var isAiscD = (dm.damProtocol === "aisc_080_l1000");
          if (dm.imperfectionSource === "buckling_mode") {
            steps.push('① 整体初始缺陷（一致缺陷模态法）：采用整体屈曲模态 <code>B' + (dm.imperfectionModes || [1]).join(", B") + '</code>，幅值 <b>' + esc(dm.imperfectionBaseLabel || "H/250") + '</b>（<code>Δ0 = ' + fx((dm.imperfectionAmp || 0) * 1000, 2) + ' mm</code>，±Δ 双向包络）');
          } else {
            steps.push('① 整体初始缺陷（等效假想水平力）：<code>n_s = ' + (dm.nStories || 1) + '</code> 层，倾角 <code>θ0 = ' + fx(thD, 5) + ' (≈1/' + Math.round(1 / Math.max(thD, 1e-6)) + ')</code>' + (dm.maxNotional != null ? ('，最大假想力 <code>Hn = ' + fx(dm.maxNotional, 2) + ' kN</code>') : ''));
          }
          steps.push('② 直接分析法规范口径与刚度配置：<b>' + (isAiscD ? 'AISC 360-16 显式刚度折减口径（严禁与表 5.2.2 混用）' : 'GB 50017-2017 §5.5 不细分后处理口径（残余应力已等效计入表 5.2.2）') + '</b> → <code>EI×' + fx(dm.eiFactor != null ? dm.eiFactor : 1.0, 2) + '</code>、<code>EA×' + fx(dm.eaFactor != null ? dm.eaFactor : 1.0, 2) + '</code>、<code>NSUB = ' + (dm.nsubUse || 1) + '</code>' + (dm.maxAmpRatio != null ? ('、最大 P-Δ 位移放大 <code>' + fx(dm.maxAmpRatio, 4) + '</code>') : '') + (dm.thetaIICheck ? ('、<code>θ_II = ' + fx(dm.thetaIICheck.value, 4) + '</code>') : ''));
          if (r.firstOrderForce) {
            var f1d = r.firstOrderForce;
            steps.push('③ 本杆一阶 vs 二阶控制内力对比（基准组合 <code>' + esc(f1d.baseComboId) + '</code>，站位 <code>x=' + fx(f1d.x, 2) + 'm</code>）：<code>N: ' + fx(f1d.N1, 2) + ' → <b>' + fx(f1d.N2, 2) + ' kN</b></code>；<code>Mx: ' + fx(f1d.Mx1, 2) + ' → <b>' + fx(f1d.Mx2, 2) + ' kN·m</b></code>' + (f1d.ampMx ? ('（放大 <b>' + fx(f1d.ampMx, 3) + '×</b>）') : '') + '；<code>My: ' + fx(f1d.My1, 2) + ' → <b>' + fx(f1d.My2, 2) + ' kN·m</b></code>' + (f1d.ampMy ? ('（放大 <b>' + fx(f1d.ampMy, 3) + '×</b>）') : ''));
          }
          steps.push('④ 验算规则（GB 50017 §5.5.7）：构件初弯曲与单杆 P-δ 放大（' + (isAiscD ? '<code>e0/l = 1/1000</code>' : '表 5.2.2 综合缺陷代表值') + '，<code>Mimp = N·e0</code>，<code>B1 = 1/(1-N/Ncr)</code>）详见下方整体稳定卡片，<b>免算 μ / φx / φy</b> 直接验算截面承载力（无支撑长度 <code>l0x = ' + fx(el.l0x, 3) + ' m</code> 仅用于长细比与 B1 计算）。');
        } else {
          // gb51022_a 局部 Kz 法
          function fmtEndTrace(lbl, et) {
            if (!et) { return ""; }
            var bDesc = (et.beamTraces && et.beamTraces.length)
              ? et.beamTraces.map(function (bt) {
                  var farTxt = bt.farPinned ? "远端铰接" : (bt.farFixed ? "远端固接" : (bt.isSway ? "有侧移对称反弯" : "无侧移远端刚接"));
                  return '梁链[M' + bt.ids.join('-M') + ', ΣL=' + fx(bt.totalL, 2) + 'm, ' + farTxt + ']: Kz=' + fx(bt.kz, 1) + ' kN·m/rad';
                }).join('；')
              : (et.fixNote || '无刚接梁（Kz=0）');
            return lbl + '：<code>ic1 = E·I_max/Lu = ' + fx(et.selfIc, 1) + '</code>，<code>Σic = ' + fx(et.sumCol, 1) + '</code>，柱分摊系数 <code>colShare = ' + fx(et.colShare, 3) + '</code> → ' + bDesc + ' → <code>Kz = ' + fx(et.KzTotal, 1) + ' × ' + fx(et.colShare, 3) + ' = <b>' + fx(et.Kz, 1) + ' kN·m/rad</b></code>' + (et.beamKFac ? ('，等效 <code>K = ' + fx(et.sumBeamEq, 1) + ' / ' + fx(et.sumCol, 1) + ' = ' + fx(et.sumBeamEq / Math.max(et.sumCol, 1e-12), 3) + '</code>') : '');
          }
          if (el.endTraceTop) { steps.push('① 柱顶约束：' + fmtEndTrace("上端", el.endTraceTop)); }
          if (el.endTraceBot) { steps.push('② 柱底约束：' + fmtEndTrace("下端", el.endTraceBot)); }
          if (isFinite(el.Pcr) && el.Pcr > 0 && isFinite(el.colImax)) {
            steps.push('③ 2-DOF 变截面特征值求解（' + (tpI.tapered ? '12段' : '6段') + '）：<code>Pcr = ' + fx(el.Pcr, 1) + ' kN</code> → <code>μx,base = √[π²·E·I_max / (Pcr·Lu²)] = <b>' + fx(el.muXBase != null ? el.muXBase : el.muX, 3) + '</b></code>' + (el.isSteppedA05 ? '（附录 A.0.5 阶形柱）' : ''));
          }
          var rk = el.rockerInfoA06;
          if (rk && rk.eta > 1.0001) {
            steps.push('④ 摇摆柱放大（GB 51022 A.0.6）：' + esc(rk.note || ('η=' + fx(rk.eta, 3))) + ' → <code>μx = ' + fx(el.muXBase != null ? el.muXBase : el.muX, 3) + ' × ' + fx(rk.eta, 3) + ' = <b>' + fx(el.muX, 3) + '</b></code>');
          }
          steps.push('⑤ 面内计算长度：<code>l0x = μx × ' + (el.isSteppedA05 ? 'L' : 'Lu,x') + ' = ' + fx(el.muX, 3) + ' × ' + fx(el.isSteppedA05 ? (el.segL || r.L) : (el.LuX || r.L), 2) + ' = <b>' + fx(el.l0x, 2) + ' m</b></code>');
        }
        // 面外 l0y 来源说明
        var opSrc = (el.outPlaneMethod === "brace_spacing" || el.l1Top != null || el.l1Bot != null)
          ? ('侧向支撑/隅撑间距法（l1Top=' + (el.l1Top != null ? fx(el.l1Top, 2) + 'm' : '—') + ', l1Bot=' + (el.l1Bot != null ? fx(el.l1Bot, 2) + 'm' : '—') + '）')
          : (el.K1y != null ? ('3D Y向线刚度比法 K1y=' + fmtK(el.K1y) + ', K2y=' + fmtK(el.K2y) + ' → μy=' + fx(el.muY, 3)) : ('默认 μy=' + fx(el.muY, 3)));
        steps.push('面外计算长度来源：' + opSrc + ' → <code>l0y = <b>' + fx(el.l0y, 2) + ' m</b></code>');
        out += '<div class="cb-zone-card ok" style="margin-top:6px"><div class="cb-steps">' + eqStep("计算长度分步推导与代入", el.inPlaneMethod === "gb50017_e" ? "GB 50017-2017 附录 E" : (el.inPlaneMethod === "gb51022_a08" ? "GB 51022-2015 附录 A.0.8" : (el.inPlaneMethod === "gb51022_a" ? "GB 51022-2015 附录 A.0.1~A.0.6" : "GB 50017-2017")), steps) + '</div></div>';
      }
      if (el.note) {
        out += '<div style="margin-top:5px;font-size:11px;color:' + (el.mechanism ? pal.fail : pal.dim) + '">备注：' + esc(el.note) + '</div>';
      }
      out += '</div>';
      return out;
    }

    var msRes = r.memberStabRes || (wz && wz.tbRes) || null;
    var slRes = r.slender || (msRes && msRes.slender) || null;
    var mMeta = r.memberStabMeta || null;
    var eStrAll = isFinite(r.etaStrength) ? r.etaStrength : (wz ? (wz.etaStrength != null ? wz.etaStrength : wz.ratio) : 0);
    var eInAll = isFinite(r.etaStabIn) ? r.etaStabIn : ((msRes && msRes.stability && isFinite(msRes.stability.etaIn)) ? msRes.stability.etaIn : (r.etaStab || 0));
    var eOutAll = isFinite(r.etaStabOut) ? r.etaStabOut : ((msRes && msRes.stability && isFinite(msRes.stability.etaOut)) ? msRes.stability.etaOut : (r.etaStab || 0));
    var strOkAll = (r.strengthOk !== undefined) ? !!r.strengthOk : (eStrAll <= 1.0 + 1e-6);
    var stabInOkAll = eInAll <= 1.0 + 1e-6;
    var stabOutOkAll = eOutAll <= 1.0 + 1e-6;
    var lamOkAll = slRes ? (slRes.ok !== false) : true;
    function cmpOp(ok) { return ok ? "≤" : "&gt;"; }

    function steelKpiHtml() {
      var cards = [];
      cards.push('<div style="padding:6px 10px;border-radius:6px;border:1px solid ' + (strOkAll ? pal.ok : pal.fail) + ';background:' + pal.card + '">'
        + '<div style="font-size:10.5px;color:' + pal.dim + '">强度（三区段最大值）</div>'
        + '<div style="font-size:14px;font-weight:700;color:' + (strOkAll ? pal.ok : pal.fail) + '">η强 = ' + fx(eStrAll, 3) + ' ' + (strOkAll ? "✔" : "✘") + '</div></div>');
      cards.push('<div style="padding:6px 10px;border-radius:6px;border:1px solid ' + (stabInOkAll ? pal.ok : pal.fail) + ';background:' + pal.card + '">'
        + '<div style="font-size:10.5px;color:' + pal.dim + '">' + (isCol ? "面内稳定（整柱唯一）" : "面内稳定") + '</div>'
        + '<div style="font-size:14px;font-weight:700;color:' + (stabInOkAll ? pal.ok : pal.fail) + '">η内 = ' + fx(eInAll, 3) + ' ' + (stabInOkAll ? "✔" : "✘") + '</div></div>');
      cards.push('<div style="padding:6px 10px;border-radius:6px;border:1px solid ' + (stabOutOkAll ? pal.ok : pal.fail) + ';background:' + pal.card + '">'
        + '<div style="font-size:10.5px;color:' + pal.dim + '">' + (isCol ? "面外稳定（整柱唯一）" : "面外稳定") + '</div>'
        + '<div style="font-size:14px;font-weight:700;color:' + (stabOutOkAll ? pal.ok : pal.fail) + '">η外 = ' + fx(eOutAll, 3) + ' ' + (stabOutOkAll ? "✔" : "✘") + '</div></div>');
      if (isCol && slRes) {
        var lamYShow = (slRes.lamYZ != null ? slRes.lamYZ : slRes.lamY);
        cards.push('<div style="padding:6px 10px;border-radius:6px;border:1px solid ' + (lamOkAll ? pal.ok : pal.fail) + ';background:' + pal.card + '">'
          + '<div style="font-size:10.5px;color:' + pal.dim + '">长细比（整柱唯一，[λ]=' + slRes.lamLim + '）</div>'
          + '<div style="font-size:14px;font-weight:700;color:' + (lamOkAll ? pal.ok : pal.fail) + '">λx=' + fx(slRes.lamX, 1) + ' / λy=' + fx(lamYShow, 1) + ' ' + (lamOkAll ? "✔" : "✘") + '</div></div>');
      }
      return '<div style="display:grid;grid-template-columns:repeat(' + cards.length + ',minmax(0,1fr));gap:8px;margin-bottom:8px">' + cards.join("") + '</div>';
    }

    function memberSlenderCardHtml() {
      if (!slRes) { return ""; }
      var slSrc = r.memberSlendRes || msRes;
      var l0xShow = (slSrc && slSrc.lengths) ? slSrc.lengths.l0x : (el ? el.l0x : r.L);
      var l0yShow = (slSrc && slSrc.lengths) ? slSrc.lengths.l0y : (el ? el.l0y : r.L);
      var secRef = r.secMax || r.sec;
      var ixMm = (slSrc && slSrc.sec && isFinite(slSrc.sec.ix)) ? slSrc.sec.ix : 0;
      var iyMm = (slSrc && slSrc.sec && isFinite(slSrc.sec.iy)) ? slSrc.sec.iy : 0;
      var lamYVal = slRes.lamYZ != null ? slRes.lamYZ : slRes.lamY;
      var lamXOk = slRes.lamX <= slRes.lamLim + 1e-6;
      var lamYOk = lamYVal <= slRes.lamLim + 1e-6;
      var lines = [
        '控制截面来源：<b>' + (secRef && secRef.h ? ('大端截面 h=' + fx(secRef.h * 1000, 0) + '×b=' + fx((secRef.b || 0) * 1000, 0) + ' mm') : '杆件截面') + '</b>'
          + (ixMm > 0 ? ('（由几何特性表：<code>ix = √(Ix/A) = ' + fx(ixMm, 2) + ' mm</code>，<code>iy = √(Iy/A) = ' + fx(iyMm, 2) + ' mm</code>）') : ''),
        '平面内长细比：<code>λx = l0x / ix = ' + fx(l0xShow * 1000, 0) + ' / ' + fx(ixMm, 2) + ' = <b>' + fx(slRes.lamX, 2) + '</b> ' + cmpOp(lamXOk) + ' [λ] = ' + slRes.lamLim + '</code> ' + badge(lamXOk),
        '平面外长细比：<code>λy = l0y / iy = ' + fx(l0yShow * 1000, 0) + ' / ' + fx(iyMm, 2) + ' = <b>' + fx(slRes.lamY, 2) + '</b></code>'
          + (slRes.lamW > 0.01 ? ('；单轴对称开口截面计入弯扭换算长细比：<code>Ncr,ω = ' + fx(slRes.NcrW, 1) + ' kN, λω = ' + fx(slRes.lamW, 2) + ', β0 = ' + fx(slRes.beta0, 3) + ' → λyz = <b>' + fx(lamYVal, 2) + '</b></code>') : '')
          + ' <code>' + cmpOp(lamYOk) + ' [λ] = ' + slRes.lamLim + '</code> ' + badge(lamYOk),
        '控制长细比：<code>λmax = max(λx, λy(yz)) = <b>' + fx(slRes.lamMax, 1) + '</b> ' + cmpOp(lamOkAll) + ' [λ] = ' + slRes.lamLim + '</code> ' + badge(lamOkAll)
          + '（应力比 <code>' + fx(slRes.lamMax / Math.max(slRes.lamLim, 1), 3) + '</code>）'
      ];
      return '<div class="cb-zone-card ' + (lamOkAll ? "ok" : "fail cb-fail-target") + '"><div class="cb-zc-head"><div class="cb-zc-title">整柱长细比验算（GB 51022-2015 §7.1.5 · 按大端截面整柱唯一）</div><div>' + badge(lamOkAll) + '</div></div><div class="cb-steps">'
        + eqStep("长细比计算与限值复核", r.codeSteel + " §7.4 / §7.1.5", lines) + '</div></div>';
    }

    function fmtPhiDeriv(axisLbl, lamVal, fy, E, pi) {
      if (!pi) { return ""; }
      var ln = pi.ln;
      var line1 = axisLbl + '：正则化长细比 <code>λ̄n = (λ/π)·√(fy/E) = (' + fx(lamVal, 2) + '/3.1416)×√(' + fx(fy, 0) + '/' + fx(E, 0) + ') = <b>' + fx(ln, 4) + '</b></code>（' + esc(pi.cls) + '类截面：<code>α1=' + fx(pi.a1, 2) + ', α2=' + fx(pi.a2, 3) + ', α3=' + fx(pi.a3, 3) + '</code>）';
      if (pi.small) {
        return line1 + ' → 因 <code>λ̄n ≤ 0.215</code>：<code>φ = 1 − α1·λ̄n² = 1 − ' + fx(pi.a1, 2) + '×' + fx(ln, 4) + '² = <b>' + fx(pi.phi, 4) + '</b></code>';
      }
      var T = pi.T;
      return line1 + ' → 因 <code>λ̄n &gt; 0.215</code>：<code>T = α2 + α3·λ̄n + λ̄n² = ' + fx(pi.a2, 3) + ' + ' + fx(pi.a3, 3) + '×' + fx(ln, 4) + ' + ' + fx(ln * ln, 4) + ' = ' + fx(T, 4) + '</code> → <code>φ = (T − √(T² − 4λ̄n²)) / (2λ̄n²) = <b>' + fx(pi.phi, 4) + '</b></code>';
    }

    function memberStabCardHtml() {
      if (!msRes || !msRes.stability) { return ""; }
      var sb = msRes.stability, mt = msRes.mat || { fy: 355, f: 305, E: 206000, G: 79000 };
      var sc = msRes.sec || {};
      var lc = msRes.local || {};
      var pl = msRes.plastic || { gammaX: 1.05, gammaY: 1.20 };
      var sl = msRes.slender || slRes || { lamX: 0, lamYZ: 0 };
      var lnM = msRes.lengths || { l0x: 6, l0y: 3, l0xMm: 6000, l0yMm: 3000 };
      var useA = sb.useA || lc.Ae || sc.A || 1;
      var useWx = sb.useWx || lc.Wex || sc.Wx || 1;
      var useWy = sb.useWy || lc.Wey || sc.Wy || 1;
      var stabOk = !!sb.okIn && !!sb.okOut;
      var N_kN = mMeta ? mMeta.N : (msRes.forces ? msRes.forces.N : 0);
      var Mx_kNm = mMeta ? mMeta.Mx : (msRes.forces ? msRes.forces.Mx : 0);
      var My_kNm = mMeta ? (mMeta.My || 0) : (msRes.forces ? msRes.forces.My : 0);

      var ctrlLines = [];
      if (mMeta) {
        ctrlLines.push('控制组合与内力：<code>' + esc(mMeta.comboName || "基本组合") + '</code>（来源：' + esc(mMeta.zoneName || "控制截面")
          + (mMeta.isLargeEnd ? ('，按大端截面 h=' + fx((mMeta.secH || 0) * 1000, 0) + '×b=' + fx((mMeta.secB || 0) * 1000, 0) + ' mm 统一验算') : '')
          + '）：<code>N = <b>' + fx(N_kN, 2) + ' kN</b></code>（压+拉-），<code>Mx = <b>' + fx(Mx_kNm, 2) + ' kN·m</b></code>，<code>My = <b>' + fx(My_kNm, 2) + ' kN·m</b></code>');
      }
      if (mMeta && mMeta.isSway === false && isFinite(mMeta.M1x) && isFinite(mMeta.M2x) && Math.max(Math.abs(mMeta.M1x), Math.abs(mMeta.M2x)) > 1e-6) {
        var rMx = Math.abs(mMeta.M1x) >= Math.abs(mMeta.M2x) ? (mMeta.M2x / (mMeta.M1x || 1)) : (mMeta.M1x / (mMeta.M2x || 1));
        ctrlLines.push('等效弯矩系数（无侧移框架）：<code>βmx = clamp(0.65 + 0.35·M2/M1, 0.4, 1.0) = clamp(0.65 + 0.35×(' + fx(rMx, 3) + '), 0.4, 1.0) = <b>' + fx(sb.betaMx, 3) + '</b></code>，<code>βmy = <b>' + fx(sb.betaMy != null ? sb.betaMy : sb.betaMx, 3) + '</b></code>');
      } else {
        ctrlLines.push('等效弯矩系数：<code>βmx = ' + fx(sb.betaMx, 2) + '</code>，<code>βmy = ' + fx(sb.betaMy != null ? sb.betaMy : sb.betaMx, 2) + '</code>（有侧移框架按规范取 1.00，<code>βtx = βmx, βty = βmy</code>）');
      }

      var coeffLines = [];
      if (sb.directAnalysisInfo) {
        var dai = sb.directAnalysisInfo;
        coeffLines.push('直接分析法（' + esc(dai.codeClause) + ' · GB 50017-2017 表 5.2.2）：截面类别 x=<code>' + esc(dai.clsX) + '</code>（e0/l=<code>1/' + Math.round(1 / dai.e0RatioX) + '</code>），y=<code>' + esc(dai.clsY) + '</code>（e0/l=<code>1/' + Math.round(1 / dai.e0RatioY) + '</code>）');
        coeffLines.push('强轴缺陷与 P-δ：<code>e0x = ' + fx(dai.e0xMm, 2) + ' mm</code>，<code>Mimp,x = N·e0x = ' + fx(dai.MimpX_kNm, 2) + ' kN·m</code>，<code>Ncr,x = π²EIx/l0x² = ' + fx(dai.NcrX_kN, 1) + ' kN</code>，<code>B1x = 1/(1−N/Ncr,x) = ' + fx(dai.B1x, 4) + '</code> → <code>Mx,eff = (Mx + Mimp,x)·B1x = <b>' + fx(dai.MxEff_kNm, 2) + ' kN·m</b></code>');
        coeffLines.push('弱轴缺陷与 P-δ：<code>e0y = ' + fx(dai.e0yMm, 2) + ' mm</code>，<code>Mimp,y = N·e0y = ' + fx(dai.MimpY_kNm, 2) + ' kN·m</code>，<code>Ncr,y = π²EIy/l0y² = ' + fx(dai.NcrY_kN, 1) + ' kN</code>，<code>B1y = 1/(1−N/Ncr,y) = ' + fx(dai.B1y, 4) + '</code> → <code>My,eff = (My + Mimp,y)·B1y = <b>' + fx(dai.MyEff_kNm, 2) + ' kN·m</b></code>');
      } else {
        if (sb.phiXInfo) { coeffLines.push(fmtPhiDeriv("轴压系数 φx（绕强轴）", sl.lamX, mt.fy, mt.E, sb.phiXInfo)); }
        if (sb.phiYInfo) { coeffLines.push(fmtPhiDeriv("轴压系数 φy（绕弱轴）", sl.lamYZ != null ? sl.lamYZ : sl.lamY, mt.fy, mt.E, sb.phiYInfo)); }
        if (sb.skipPhiB) {
          coeffLines.push('受弯侧扭系数 φb：闭口截面满足免验算条件，取 <code>φb = <b>1.000</b></code>');
        } else {
          coeffLines.push('受弯侧扭系数 φb（<code>βb = ' + fx(sb.betaB, 2) + ', l0y = ' + fx(lnM.l0yMm, 0) + ' mm</code>）：<code>Iw/Iy = ' + sci(sb.termW, 3) + '</code>，<code>l0y²GIt/(π²EIy) = ' + sci(sb.termT, 3) + '</code> → <code>Mcr = βb·(π²EIy/l0y²)·√(Iw/Iy + l0y²GIt/(π²EIy)) = <b>' + fx(sb.Mcr, 1) + ' kN·m</b></code> → <code>φb,raw = Mcr/(Wx·fy) = ' + fx(sb.phiBRaw, 3) + '</code>'
            + (sb.phiBRaw > 0.6 ? (' &gt; 0.6 → 弹塑性修正 <code>φb = min(1.0, 1.07 − 0.282/' + fx(sb.phiBRaw, 3) + ') = <b>' + fx(sb.phiB, 3) + '</b></code>') : (' ≤ 0.6 → <code>φb = <b>' + fx(sb.phiB, 3) + '</b></code>')));
        }
        coeffLines.push('欧拉临界力折算值：<code>N′Ex = π²EA/(1.1·λx²) = 9.8696×' + fx(mt.E, 0) + '×' + fx(sc.A, 0) + '/(1.1×' + fx(sl.lamX, 2) + '²) = <b>' + fx(sb.NExP, 1) + ' kN</b></code>，<code>1−0.8N/N′Ex = <b>' + fx(sb.ampX, 4) + '</b></code>；<code>N′Ey = π²EA/(1.1·λyz²) = <b>' + fx(sb.NEyP, 1) + ' kN</b></code>，<code>1−0.8N/N′Ey = <b>' + fx(sb.ampY, 4) + '</b></code>');
      }

      var checkLines = [];
      if (sb.directAnalysisInfo) {
        var dai2 = sb.directAnalysisInfo;
        checkLines.push('面内承载力（' + esc(dai2.codeClause) + '）：<code>N/(Ae·f) + Mx,eff/(γx·Wex·f) + My,eff/(γy·Wey·f) = ' + fx(sb.inTerms[0], 3) + ' + ' + fx(sb.inTerms[1], 3) + ' + ' + fx(sb.inTerms[2], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + cmpOp(sb.okIn) + ' 1.000</code> ' + badge(sb.okIn));
        checkLines.push('面外/弯扭（' + (dai2.usedPhiB ? '保留 φb=' + fx(sb.phiB, 3) : '免侧扭折减') + '）：<code>' + fx(sb.outTerms[0], 3) + ' + ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + cmpOp(sb.okOut) + ' 1.000</code> ' + badge(sb.okOut));
      } else if (N_kN < -1e-3) {
        checkLines.push('受拉面内：<code>|N|/(Ae·f) + Mx/(γx·Wex·f) = ' + fx(sb.inTerms[0], 3) + ' + ' + fx(sb.inTerms[1], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + cmpOp(sb.okIn) + ' 1.000</code> ' + badge(sb.okIn));
        checkLines.push('受拉面外：<code>Mx/(φb·Wex·f) + My/(γy·Wey·f) = ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + cmpOp(sb.okOut) + ' 1.000</code> ' + badge(sb.okOut));
      } else {
        checkLines.push('面内稳定公式：<code>N/(φx·Ae·f) + βmx·Mx/[γx·Wex·(1−0.8N/N′Ex)·f] + η·βty·My/(Wey·f)</code>');
        checkLines.push('面内数值代入：<code>' + fx(N_kN * 1000, 0) + '/(' + fx(sb.phiX, 3) + '×' + fx(useA, 0) + '×' + fx(mt.f, 0) + ') + ' + fx(sb.betaMx, 2) + '×' + sci(Mx_kNm * 1e6, 2) + '/(' + fx(pl.gammaX, 2) + '×' + sci(useWx, 2) + '×' + fx(sb.ampX, 3) + '×' + fx(mt.f, 0) + ') + ' + fx(sb.etaSec, 1) + '×' + fx(sb.betaTy != null ? sb.betaTy : sb.betaMy, 2) + '×' + sci(My_kNm * 1e6, 2) + '/(' + sci(useWy, 2) + '×' + fx(mt.f, 0) + ') = ' + fx(sb.inTerms[0], 3) + ' + ' + fx(sb.inTerms[1], 3) + ' + ' + fx(sb.inTerms[2], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + cmpOp(sb.okIn) + ' 1.000</code> ' + badge(sb.okIn));
        checkLines.push('面外稳定公式：<code>N/(φy·Ae·f) + η·βtx·Mx/(φb·Wex·f) + βmy·My/[γy·Wey·(1−0.8N/N′Ey)·f]</code>');
        checkLines.push('面外数值代入：<code>' + fx(N_kN * 1000, 0) + '/(' + fx(sb.phiY, 3) + '×' + fx(useA, 0) + '×' + fx(mt.f, 0) + ') + ' + fx(sb.etaSec, 1) + '×' + fx(sb.betaTx != null ? sb.betaTx : sb.betaMx, 2) + '×' + sci(Mx_kNm * 1e6, 2) + '/(' + fx(sb.phiB, 3) + '×' + sci(useWx, 2) + '×' + fx(mt.f, 0) + ') + ' + fx(sb.betaMy != null ? sb.betaMy : sb.betaMx, 2) + '×' + sci(My_kNm * 1e6, 2) + '/(' + fx(pl.gammaY, 2) + '×' + sci(useWy, 2) + '×' + fx(sb.ampY, 3) + '×' + fx(mt.f, 0) + ') = ' + fx(sb.outTerms[0], 3) + ' + ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + cmpOp(sb.okOut) + ' 1.000</code> ' + badge(sb.okOut));
      }

      var candHtmlM = "";
      if (isCol && r.memberStabCands && r.memberStabCands.length > 1) {
        candHtmlM = '<details class="cb-details" style="margin-top:6px"><summary>查看全柱 ' + r.memberStabCands.length + ' 组稳定包络候选组合明细</summary>'
          + '<table class="cb-tbl cb-tbl-compact"><thead><tr><th>区段</th><th>筛选</th><th>组合</th><th>N (kN)</th><th>Mx (kN·m)</th><th>My (kN·m)</th><th>η内</th><th>η外</th><th>控制 η</th></tr></thead><tbody>';
        r.memberStabCands.forEach(function (c) {
          candHtmlM += '<tr><td>' + esc(c.zoneName) + '</td><td>' + esc(c.tags) + '</td><td>' + esc(c.comboId) + '</td><td>' + fx(c.N, 1) + '</td><td>' + fx(c.Mx, 1) + '</td><td>' + fx(c.My, 1) + '</td><td>' + fx(c.etaIn, 3) + '</td><td>' + fx(c.etaOut, 3) + '</td><td><b>' + fx(c.eta, 3) + '</b></td></tr>';
        });
        candHtmlM += '</tbody></table></details>';
      }
      var stabSteps = eqStep("1. 控制内力与等效弯矩系数", r.codeSteel + " §8.2.5", ctrlLines)
        + eqStep("2. 稳定系数与临界力推导", r.codeSteel + " 附录 C / 附录 D", coeffLines)
        + eqStep("3. 面内 / 面外整体稳定交互验算", r.codeSteel + " §8.2.5 / §6.2 / §5.5.7", checkLines);
      var impSvgHtml = "";
      if (sb.directAnalysisInfo) {
        impSvgHtml = drawMemberImperfectionSVG({
          mid: m.id,
          L: r.L || 4.0,
          N_kN: N_kN,
          Mx_kNm: Mx_kNm,
          cls: sb.directAnalysisInfo.clsX,
          e0Ratio: sb.directAnalysisInfo.e0RatioX,
          e0Mm: sb.directAnalysisInfo.e0xMm,
          Mimp_kNm: sb.directAnalysisInfo.MimpX_kNm,
          B1: sb.directAnalysisInfo.B1x,
          Meff_kNm: sb.directAnalysisInfo.MxEff_kNm,
          Ncr_kN: sb.directAnalysisInfo.NcrX_kN,
          protocol: (el && el.secondOrderMeta && el.secondOrderMeta.damProtocol) || "gb50017_table522"
        }, pal);
      }
      return '<div class="cb-zone-card ' + (stabOk ? "ok" : "fail cb-fail-target") + '"><div class="cb-zc-head"><div class="cb-zc-title">'
        + (isCol ? "整柱整体稳定验算（按大端截面整柱唯一 · 面内 / 面外）" : "全梁整体稳定验算（面内 / 面外）")
        + ' · η内=' + fx(sb.etaIn, 3) + ' / η外=' + fx(sb.etaOut, 3) + '</div><div>' + badge(stabOk) + '</div></div><div class="cb-steps">'
        + impSvgHtml + stabSteps + candHtmlM + '</div></div>';
    }

    function zoneSummaryTableHtml() {
      var t = '<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-nowrap"><thead><tr>';
      if (isCol) {
        t += '<th>控制区段</th><th>区间范围</th><th>截面 h(x)</th><th>N (kN, 压+)</th><th>Mx (kN·m)</th><th>My (kN·m)</th><th>Vy/Vx (kN)</th><th>控制组合</th><th>σ (MPa)</th><th>τ (MPa)</th><th>强度比 η强</th><th>状态</th>';
      } else {
        t += '<th>控制区段</th><th>区间范围</th><th>截面 h(x)</th><th>M (kN·m)</th><th>N (kN, 压+)</th><th>V (kN)</th><th>控制组合</th><th>σ (MPa)</th><th>τ (MPa)</th><th>强度比 η强</th><th>状态</th>';
      }
      t += '</tr></thead><tbody>';
      zones.forEach(function (z) {
        var zStrEta = z.etaStrength != null ? z.etaStrength : z.ratio;
        var zStrOk = (zStrEta <= 1.0 + 1e-6) && (z.localOk !== false);
        var hTxt = z.secH ? ('h=' + fx(z.secH * 1000, 0)) : "—";
        if (isCol) {
          var mxV = z.Mx != null ? z.Mx : z.M;
          var myV = z.My != null ? z.My : 0;
          var vTxt = fx(z.Vy != null ? z.Vy : z.V, 1) + ' / ' + fx(z.Vx || 0, 1);
          t += '<tr><td><b>' + esc(z.name) + '</b></td><td>' + esc(z.rangeText) + '</td><td>' + hTxt + '</td>'
            + '<td><b>' + fx(z.N, 2) + '</b></td><td>' + fx(mxV, 2) + '</td><td>' + fx(myV, 2) + '</td><td>' + vTxt + '</td>'
            + '<td class="cb-cell-wrap">' + esc(z.comboM) + '</td><td>' + fx(z.sigma, 1) + '</td><td>' + fx(z.tau, 1) + '</td>'
            + '<td><b>' + fx(zStrEta, 3) + '</b></td><td style="text-align:center">' + badge(zStrOk, "✔", "✘") + '</td></tr>';
        } else {
          t += '<tr><td><b>' + esc(z.name) + '</b></td><td>' + esc(z.rangeText) + '</td><td>' + hTxt + '</td>'
            + '<td>' + fx(z.M, 2) + '</td><td>' + fx(z.N, 2) + '</td><td>' + fx(z.V, 2) + '</td>'
            + '<td class="cb-cell-wrap">' + esc(z.comboM) + '</td><td>' + fx(z.sigma, 1) + '</td><td>' + fx(z.tau, 1) + '</td>'
            + '<td><b>' + fx(zStrEta, 3) + '</b></td><td style="text-align:center">' + badge(zStrOk, "✔", "✘") + '</td></tr>';
        }
      });
      t += '</tbody></table></div>';
      return t;
    }

    if (!isDetail) {
      // === 简明汇总模式 ===
      h.push('<div class="cb-sec"><h3>1. ' + (isCol ? "钢柱四项控制指标" : "钢梁三项控制指标") + '与内力包络</h3>');
      h.push(steelKpiHtml());
      h.push(steelDiagramsHtml());
      h.push('</div>');

      if (el) { h.push(effLenHtml("2. 钢框架柱计算长度（GB 50017 §8.3.1 & 附录E）")); }

      h.push('<div class="cb-sec"><h3>' + (el ? "3" : "2") + '. 三区段控制内力与截面强度汇总</h3>');
      h.push(zoneSummaryTableHtml());
      h.push('</div>');

      h.push('<div class="cb-sec"><h3>' + (el ? "4" : "3") + '. 强度、整体稳定、局部稳定与长细比验算汇总</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th>应力比</th><th>判定</th></tr></thead><tbody>');
      if (wz && wz.tbRes) {
        var tb = wz.tbRes, st = tb.strength, sb = (msRes && msRes.stability) || tb.stability, loc = tb.local, sl = slRes || tb.slender;
        h.push('<tr><td>正应力（含翘曲 σω，三区段最大）</td><td><b>' + fx(eStrAll * tb.mat.f, 1) + ' MPa</b></td><td>f = ' + tb.mat.f + ' MPa</td><td>' + barMeter(eStrAll, strOkAll) + ' ' + fx(eStrAll, 2) + '</td><td style="text-align:center">' + badge(strOkAll) + '</td></tr>');
        h.push('<tr><td>剪扭合剪应力 τ</td><td><b>' + fx(st.tauMax, 1) + ' MPa</b></td><td>fv = ' + fx(st.fvEff, 1) + ' MPa</td><td>' + barMeter(st.etaShear, st.okShear) + ' ' + fx(st.etaShear, 2) + '</td><td style="text-align:center">' + badge(st.okShear) + '</td></tr>');
        h.push('<tr><td>折算应力 σeq</td><td><b>' + fx(st.sigEq, 1) + ' MPa</b></td><td>1.1f = ' + fx(st.sigEqAllow, 1) + ' MPa</td><td>' + barMeter(st.etaEq, st.okEq) + ' ' + fx(st.etaEq, 2) + '</td><td style="text-align:center">' + badge(st.okEq) + '</td></tr>');
        h.push('<tr><td>面内整体稳定（绕强轴）</td><td><b>η内 = ' + fx(sb.etaIn, 3) + '</b>（φx=' + fx(sb.phiX, 3) + ', βmx=' + fx(sb.betaMx, 2) + '）</td><td>≤ 1.000</td><td>' + barMeter(sb.etaIn, sb.okIn) + '</td><td style="text-align:center">' + badge(sb.okIn) + '</td></tr>');
        h.push('<tr><td>面外/侧扭整体稳定（绕弱轴）</td><td><b>η外 = ' + fx(sb.etaOut, 3) + '</b>（φy=' + fx(sb.phiY, 3) + ', φb=' + fx(sb.phiB, 3) + ', βmy=' + fx(sb.betaMy != null ? sb.betaMy : sb.betaMx, 2) + '）</td><td>≤ 1.000</td><td>' + barMeter(sb.etaOut, sb.okOut) + '</td><td style="text-align:center">' + badge(sb.okOut) + '</td></tr>');
        (loc.items || []).forEach(function (it) {
          h.push('<tr><td>局稳 · ' + esc(it.part) + '</td><td>' + fx(it.val, 1) + '（ρ=' + fx(it.rho, 2) + '）</td><td>' + cmpOp(it.ok) + ' ' + fx(it.lim, 1) + '（' + esc(it.cls) + '）</td><td>' + barMeter(it.val / Math.max(it.lim, 1), it.ok) + '</td><td style="text-align:center">' + badge(it.ok) + '</td></tr>');
        });
        if (isCol && sl) {
          h.push('<tr><td>长细比 λx / λy(yz)（整柱唯一）</td><td><b>' + fx(sl.lamX, 1) + ' / ' + fx(sl.lamYZ != null ? sl.lamYZ : sl.lamY, 1) + '</b></td><td>[λ] = ' + sl.lamLim + '</td><td>' + barMeter(sl.lamMax / Math.max(sl.lamLim, 1), sl.ok) + '</td><td style="text-align:center">' + badge(sl.ok) + '</td></tr>');
        }
      } else {
        var maxSig = wz ? wz.sigma : 0, maxTau = wz ? wz.tau : 0, fvRef = wz ? wz.fv : r.allow * 0.58;
        var etaSig = r.allow > 0 ? maxSig / r.allow : 0, etaTau = fvRef > 0 ? maxTau / fvRef : 0;
        h.push('<tr><td>压弯正应力 σ</td><td><b>' + fx(maxSig, 1) + ' MPa</b></td><td>f = ' + fx(r.allow, 0) + ' MPa</td><td>' + barMeter(etaSig, etaSig <= 1) + ' ' + fx(etaSig, 2) + '</td><td style="text-align:center">' + badge(etaSig <= 1) + '</td></tr>');
        h.push('<tr><td>抗剪应力 τ</td><td><b>' + fx(maxTau, 1) + ' MPa</b></td><td>fv = ' + fx(fvRef, 1) + ' MPa</td><td>' + barMeter(etaTau, etaTau <= 1) + ' ' + fx(etaTau, 2) + '</td><td style="text-align:center">' + badge(etaTau <= 1) + '</td></tr>');
        h.push('<tr><td>综合应力比 η</td><td><b>' + fx(r.ratio, 3) + '</b></td><td>≤ 1.000</td><td>' + barMeter(r.ratio, !!r.ok) + '</td><td style="text-align:center">' + badge(!!r.ok) + '</td></tr>');
      }
      h.push('</tbody></table></div></div>');
      return h.join("");
    }

    // === 详版计算书模式（人工可复核深度：全参数溯源 + 计算长度分步推导 + 整柱唯一长细比/整体稳定 + 三区段强度/局稳完整代入）===
    h.push('<div class="cb-sec"><h3>一、' + (isCol ? "钢柱四项控制指标" : "钢梁三项控制指标") + '、参数来源与内力包络</h3>');
    h.push(steelKpiHtml());
    h.push(steelDiagramsHtml());
    h.push(materialAndSecTablesHtml());
    h.push('<div style="margin-top:10px;font-size:12px;font-weight:700;color:' + pal.text + '">1.3 三区段控制内力与截面强度汇总</div>');
    h.push(zoneSummaryTableHtml());
    h.push('</div>');

    var nextSecIdx = 2;
    var cnNums = ["", "一", "二", "三", "四", "五", "六"];
    if (el) {
      h.push(effLenHtml(cnNums[nextSecIdx++] + "、计算长度完整推导过程（" + (el.inPlaneMethod === "gb50017_e" ? "GB 50017 附录 E 计算长度法" : (el.inPlaneMethod === "gb51022_a08" ? "GB 51022 附录 A.0.8" : (el.inPlaneMethod === "gb51022_a" ? "GB 51022 附录 A.0.1~A.0.6" : (el.inPlaneMethod === "buckling" ? "弹性屈曲模态反算法" : "GB 50017 二阶/直接法")))) + "）", true));
    }

    if (isCol && slRes) {
      h.push('<div class="cb-sec"><h3>' + cnNums[nextSecIdx++] + '、整柱长细比验算（全柱唯一）</h3>');
      h.push(memberSlenderCardHtml());
      h.push('</div>');
    }

    if (msRes && msRes.stability) {
      h.push('<div class="cb-sec"><h3>' + cnNums[nextSecIdx++] + '、' + (isCol ? "整柱整体稳定验算（全柱唯一）" : "全梁整体稳定验算") + '</h3>');
      h.push(memberStabCardHtml());
      h.push('</div>');
    }

    h.push('<div class="cb-sec"><h3>' + cnNums[nextSecIdx++] + '、三区段截面强度与板件局部稳定验算（取最大值包络）</h3>');
    zones.forEach(function (z, idx) {
      var tb = z.tbRes || null;
      var zStrEta = z.etaStrength != null ? z.etaStrength : z.ratio;
      var zStrOk = (zStrEta <= 1.0 + 1e-6) && (z.localOk !== false);
      var secNote = z.secH ? (' · 站位截面 h=' + fx(z.secH * 1000, 0) + '×b=' + fx((z.secB || 0) * 1000, 0) + ' mm') : '';
      var forceLine = isCol
        ? ('控制内力（同组合同步提取，压+拉-）：<code>N = <b>' + fx(z.N, 2) + ' kN</b></code>，<code>Mx = ' + fx(z.Mx != null ? z.Mx : z.M, 2) + ' kN·m</code>，<code>My = ' + fx(z.My || 0, 2) + ' kN·m</code>，<code>Vy = ' + fx(z.Vy != null ? z.Vy : z.V, 2) + ' kN</code>' + (z.isTap && z.VyRaw != null ? ('（含楔形翼缘倾角剪力修正: V_raw=' + fx(z.VyRaw, 2) + ' + (M/h)·tanα·0.5, tanα=' + fx(z.tanAlpha || 0, 4) + '）') : '') + '，<code>Vx = ' + fx(z.Vx || 0, 2) + ' kN</code>' + ((z.T || 0) > 1e-3 ? ('，<code>T = ' + fx(z.T, 2) + ' kN·m</code>') : '') + '（x=' + fx(z.xM, 2) + 'm，' + esc(z.comboM) + '）')
        : ('控制内力：<code>M = ' + fx(z.M, 2) + ' kN·m</code>（x=' + fx(z.xM, 2) + 'm，' + esc(z.comboM) + '），<code>N = ' + fx(z.N, 2) + ' kN</code>，<code>V = ' + fx(z.V, 2) + ' kN</code>' + (z.isTap && z.VyRaw != null ? ('（含楔形修正: V_raw=' + fx(z.VyRaw, 2) + ', tanα=' + fx(z.tanAlpha || 0, 4) + '）') : ''));

      var strLines = [forceLine];
      if (tb && tb.strength && tb.sec && tb.local && tb.mat) {
        var st = tb.strength, zsc = tb.sec, zlc = tb.local, zmt = tb.mat, zpl = tb.plastic || { gammaX: 1, gammaY: 1 };
        strLines.push('站位有效截面：<code>H=' + fx(zsc.H, 1) + ', B=' + fx(zsc.B, 1) + ', tw=' + fx(zsc.tw, 1) + ', tf=' + fx(zsc.tf, 1) + ', hw=' + fx(zsc.hw, 1) + ' mm</code>；<code>Ae=' + fx(zlc.Ae, 0) + ' mm²</code>，<code>Wex=' + sci(zlc.Wex, 3) + ' mm³</code>，<code>Wey=' + sci(zlc.Wey, 3) + ' mm³</code>，<code>Sx=' + sci(zsc.Sx, 2) + ' mm³</code>，<code>Ix=' + sci(zsc.Ix, 3) + ' mm⁴</code>');
        var N_N = Math.abs(z.N) * 1000, Mx_Nmm = Math.abs(z.Mx != null ? z.Mx : z.M) * 1e6, My_Nmm = Math.abs(z.My || 0) * 1e6;
        strLines.push('正应力公式：<code>σ = |N|/Ae + Mx/(γx·Wex) + My/(γy·Wey)' + (st.sigW > 0.01 ? ' + Bw/Ww' : '') + '</code>');
        strLines.push('正应力代入：<code>' + fx(N_N, 0) + '/' + fx(zlc.Ae, 0) + ' + ' + sci(Mx_Nmm, 2) + '/(' + fx(zpl.gammaX, 2) + '×' + sci(zlc.Wex, 2) + ') + ' + sci(My_Nmm, 2) + '/(' + fx(zpl.gammaY, 2) + '×' + sci(zlc.Wey, 2) + ')' + (st.sigW > 0.01 ? (' + ' + fx(st.sigW, 2)) : '') + ' = ' + fx(st.sigN, 2) + ' + ' + fx(st.sigMx, 2) + ' + ' + fx(st.sigMy, 2) + (st.sigW > 0.01 ? (' + ' + fx(st.sigW, 2)) : '') + ' = <b>' + fx(st.sigTotal, 2) + ' MPa</b> ' + cmpOp(st.okNormal) + ' f = ' + fx(zmt.f, 0) + ' MPa</code>（<code>ησ = ' + fx(st.etaNormal, 3) + '</code>）' + badge(st.okNormal));
        var Vy_N = Math.abs(z.Vy != null ? z.Vy : z.V) * 1000, Vx_N = Math.abs(z.Vx || 0) * 1000;
        var twEffTxt = zsc.type === "box" ? ('2×' + fx(zsc.tw, 1)) : fx(zsc.tw, 1);
        strLines.push('剪应力代入：<code>τVy = Vy·Sx/(Ix·tw) = ' + fx(Vy_N, 0) + '×' + sci(zsc.Sx, 2) + '/(' + sci(zsc.Ix, 2) + '×' + twEffTxt + ') = ' + fx(st.tauVy, 2) + ' MPa</code>；<code>τVx = ' + fx(st.tauVx, 2) + ' MPa</code>' + (st.tauT > 0.01 ? ('；<code>τt = ' + fx(st.tauT, 2) + ' MPa</code>') : '') + ' → <code>τmax = <b>' + fx(st.tauMax, 2) + ' MPa</b> ' + cmpOp(st.okShear) + ' fv = ' + fx(st.fvEff, 1) + ' MPa</code>（<code>ητ = ' + fx(st.etaShear, 3) + '</code>）' + badge(st.okShear) + (st.lamNw > 0.8 ? (' [GB 51022 腹板抗剪屈曲折减: λnw=' + fx(st.lamNw, 3) + ', χv=' + fx(st.chiV, 3) + ']') : ''));
        strLines.push('折算应力（翼缘-腹板交界处）：<code>σj = σN + σMx·(hw/H) + σMy + 0.7σω = ' + fx(st.sigJoint, 2) + ' MPa</code> → <code>σeq = √(σj² + 3τ²) = √(' + fx(st.sigJoint, 2) + '² + 3×' + fx(st.tauMax, 2) + '²) = <b>' + fx(st.sigEq, 2) + ' MPa</b> ' + cmpOp(st.okEq) + ' 1.1f = ' + fx(st.sigEqAllow, 1) + ' MPa</code>（<code>ηeq = ' + fx(st.etaEq, 3) + '</code>）' + badge(st.okEq));
      } else {
        strLines.push('压弯强度：<code>σ = |N|/A + |M|/W = ' + fx(z.sigmaN, 2) + ' + ' + fx(z.sigmaM, 2) + ' = <b>' + fx(z.sigma, 2) + ' MPa</b></code> ' + cmpOp(z.etaNormal <= 1.0 + 1e-6) + ' <code>f = ' + fx(r.allow, 0) + ' MPa</code>（<code>ησ = ' + fx(z.etaNormal, 3) + '</code>）');
        strLines.push('抗剪强度：<code>τ = <b>' + fx(z.tau, 2) + ' MPa</b></code> ' + cmpOp(z.etaShear <= 1.0 + 1e-6) + ' <code>fv = ' + fx(z.fv, 1) + ' MPa</code>（<code>ητ = ' + fx(z.etaShear, 3) + '</code>）');
      }
      var stepsHtml = eqStep("1. 截面强度验算（正应力、剪扭与折算应力）", r.codeSteel + " §6.1 / §8.1.1 / §7.1.2", strLines);

      if (tb && tb.local && tb.local.items && tb.local.items.length) {
        var zlc2 = tb.local, ekZ = zlc2.epsK || (tb.mat ? tb.mat.epsK : 0.8136);
        var locLines = [
          '应力梯度与参数：<code>εk = √(235/' + fx(tb.mat ? tb.mat.fy : 355, 0) + ') = ' + fx(ekZ, 4) + '</code>，<code>σmax = ' + fx(zlc2.sigMax, 2) + ' MPa</code>，<code>σmin = ' + fx(zlc2.sigMin, 2) + ' MPa</code> → <code>α0 = (σmax − σmin)/σmax = <b>' + fx(zlc2.alpha0, 3) + '</b></code>（截面等级 <b>' + esc(zlc2.secClass) + '</b>）'
        ];
        zlc2.items.forEach(function (it) {
          var divTxt = (it.num != null && it.den != null) ? (fx(it.num, 1) + '/' + fx(it.den, 1) + ' = ') : '';
          var kTxt = it.kSigma != null ? ('，<code>kσ=' + fx(it.kSigma, 2) + '</code>') : '';
          var lpTxt = it.lamP != null ? ('，<code>λp=' + fx(it.lamP, 3) + '</code>' + (it.lamP > 0.673 ? ('（Winter ρ=' + fx(it.rho, 3) + '）') : '（不屈曲 ρ=1.000）')) : '';
          locLines.push(esc(it.part) + '：<code>' + divTxt + '<b>' + fx(it.val, 2) + '</b> ' + cmpOp(it.ok) + ' ' + fx(it.lim, 1) + '</code>（' + esc(it.cls) + '级）' + kTxt + lpTxt + ' ' + badge(it.ok));
        });
        if (zlc2.postBucklingUsed) {
          locLines.push('屈曲后有效截面折减：<code>Ae/A = ' + fx(zlc2.effAreaRatio * 100, 1) + '%</code>，<code>Wex/Wx = ' + fx(zlc2.effWxRatio * 100, 1) + '%</code>');
        }
        stepsHtml += eqStep("2. 板件局部稳定验算（宽厚比 / 高厚比与有效截面）", r.codeSteel + " §3.5 / §7.1", locLines);
      }

      var candHtml = "";
      if (isCol && z.candidates && z.candidates.length > 1) {
        candHtml = '<details class="cb-details" style="margin-top:6px"><summary>查看本区段参与强度包络比选的 ' + z.candidates.length + ' 组候选组合明细</summary>'
          + '<table class="cb-tbl cb-tbl-compact"><thead><tr><th>筛选类型</th><th>组合</th><th>N (kN)</th><th>Mx (kN·m)</th><th>My (kN·m)</th><th>Vy/Vx (kN)</th><th>强度比 η</th></tr></thead><tbody>';
        z.candidates.forEach(function (c) {
          candHtml += '<tr><td>' + esc(c.tags) + '</td><td>' + esc(c.comboId) + '</td><td>' + fx(c.N, 1) + '</td><td>' + fx(c.Mx, 1) + '</td><td>' + fx(c.My, 1) + '</td><td>' + fx(c.Vy, 1) + '/' + fx(c.Vx, 1) + '</td><td><b>' + fx(c.eta, 3) + '</b></td></tr>';
        });
        candHtml += '</tbody></table></details>';
      }

      h.push('<div id="cb-steel-zone-' + idx + '" class="cb-zone-card ' + (zStrOk ? "ok" : "fail cb-fail-target") + '"><div class="cb-zc-head"><div class="cb-zc-title">' + (idx + 1) + '. ' + esc(z.name) + ' ' + esc(z.rangeText) + secNote + ' · 截面强度比 η强 = ' + fx(zStrEta, 3) + '</div><div>' + badge(zStrOk) + '</div></div><div class="cb-steps">' + stepsHtml + candHtml + '</div></div>');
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
      if (r.pingfa && r.pingfa.summary) {
        recLine = '<div class="cb-con-rebar">平法配筋（22G101-1）：<b>' + esc(r.pingfa.summary) + '</b></div>';
      } else {
        recLine = '<div class="cb-con-rebar">配筋摘要：左支座上 <b>' + esc(r.zones[0].top.bar.text) + '</b> · 跨中下 <b>' + esc(r.zones[1].bot.bar.text) + '</b> · 右支座上 <b>' + esc(r.zones[2].top.bar.text) + '</b> · 箍筋 <b>' + esc(r.stirrup ? r.stirrup.text : "—") + '</b></div>';
      }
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

  function renderTakeoffSummaryCard(m, r, opts) {
    var comp = opts && opts.compTakeoff;
    if (!comp && opts && opts.takeoffRes && m && m.id != null) {
      var idx = (opts.takeoffRes.indexByMemberId && opts.takeoffRes.indexByMemberId[String(m.id)])
        || (opts.takeoffRes.indexByAreaId && opts.takeoffRes.indexByAreaId[String(m.id)]);
      if (idx && opts.takeoffRes.components) {
        comp = opts.takeoffRes.components.find(function (c) { return c.compId === idx.compId; }) || null;
      }
    }
    if (!comp || typeof globalThis === "undefined" || !globalThis.FrameRebarTakeoff) { return ""; }
    var midArg = (m && m.id != null) ? ("'" + String(m.id).replace(/'/g, "") + "'") : "null";
    var cidArg = "'" + String(comp.compId || "").replace(/'/g, "") + "'";
    return '<div class="cb-sec" style="margin-top:10px;border:1px solid rgba(37,99,235,0.28);border-radius:8px;padding:10px;background:rgba(37,99,235,0.04)">'
      + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">'
      + '<div><b>📦 本构件 22G101 精细算量</b>：钢筋 <b>' + Number(comp.rebarTotalKg || 0).toFixed(2) + ' kg</b> · 砼净量 <b>' + Number(comp.concNetVolM3 || 0).toFixed(2) + ' m³</b>'
      + (comp.couplersTotal ? (' · 套筒 <b>' + comp.couplersTotal + ' 个</b>') : '')
      + (comp.weldsTotal ? (' · 电渣焊 <b>' + comp.weldsTotal + ' 个</b>') : '')
      + '</div>'
      + '<button type="button" class="cb-btn" onclick="if(window.FrameBudgetUI)window.FrameBudgetUI.openForComponent(' + cidArg + ',' + midArg + ')">📊 在预算模块查看拆分排布与计算式 →</button>'
      + '</div>'
      + '<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;color:#2563eb">展开《22G101 钢筋拆分、锚固长度与算量明细》(' + (comp.bars ? comp.bars.length : 0) + ' 号钢筋)</summary>'
      + '<div style="margin-top:6px">' + globalThis.FrameRebarTakeoff.renderComponentTakeoffHTML(comp) + '</div>'
      + '</details></div>';
  }

  function renderSlabHtml(sl, r, opts) {
    opts = opts || {};
    var h = ['<div class="cb-doc">'];
    h.push(renderSlabToolbar(sl, r, opts));
    h.push(renderSlabHeaderCard(sl, r, opts));
    h.push(renderSlabBody(sl, r, opts));
    h.push(renderTakeoffSummaryCard(sl, r, opts));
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
    h.push(renderTakeoffSummaryCard(m, r, opts));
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

  function renderWallPierHtml(pier, edgeL, edgeR, compositeGroup) {
    if (!pier) { return '<div class="cb-empty">无墙肢设计数据</div>'; }
    var wd = global.FrameWallDesign || (typeof require === "function" ? (function () { try { return require("./wall_design.js"); } catch (e) { return null; } })() : null);
    var pmSvg = wd && wd.renderPierPMSVG ? wd.renderPierPMSVG(pier) : "";
    var profSvg = wd && wd.renderPierProfileSVG ? wd.renderPierProfileSVG(pier) : "";
    var edSvg = wd && wd.renderEdgeDetailSVG ? wd.renderEdgeDetailSVG(edgeL || edgeR) : "";
    var cgSvg = (compositeGroup && wd && wd.renderCompositeContourSVG) ? wd.renderCompositeContourSVG(compositeGroup) : "";
    var h = ['<div class="cb-root"><div class="cb-head"><h2>剪力墙肢 ' + esc(pier.code) + (pier.compositeCode ? (' [' + esc(pier.compositeCode) + ']') : '') + ' 计算书（JGJ 3-2010 / YJK 口径）</h2>'];
    h.push('<div class="cb-meta">' + pier.storyName + ' · ' + pier.bwMm + '×' + pier.hwMm + 'mm · 层高 ' + fx(pier.Hw, 2) + 'm · ' + esc(pier.matLabel) + (pier.isBottomStrengthen ? ' · 底部加强区' : '') + (pier.isShortWall ? ' · 短肢墙' : '') + '</div></div>');
    h.push('<div class="cb-sec"><h3>控制内力与抗震调整</h3><div class="cb-kv-grid">');
    h.push('<div><span>轴力 N / 剪力 V / 弯矩 M</span><b>' + fx(pier.N, 1) + ' kN / ' + fx(pier.V, 1) + ' kN / ' + fx(pier.M, 1) + ' kN·m</b></div>');
    h.push('<div><span>重力代表值轴压比 Uc</span><b>' + fx(pier.muN, 3) + ' ≤ ' + fx(pier.muNLim, 2) + (pier.axialOk ? ' ✔' : ' ✘') + '</b></div>');
    h.push('<div><span>剪跨比 λ / 剪压比</span><b>' + fx(pier.shear.lambda, 2) + ' / ' + fx(pier.shear.shearRatio, 3) + '</b></div>');
    h.push('<div><span>平面外稳定 / 施工缝</span><b>' + (pier.stab.ok ? '稳定满足' : '稳定不足') + ' / ' + (pier.slipOk ? '抗滑满足' : ('缺筋+' + pier.asSlipAdd + 'mm²')) + '</b></div>');
    h.push('</div></div>');
    h.push('<div class="cb-sec"><h3>配筋结果（YJK 简图标注）</h3><div class="cb-kv-grid">');
    h.push('<div><span>线上标注 (As-H)</span><b>' + esc(pier.yjkLine1) + '</b></div>');
    h.push('<div><span>线下标注 (V)</span><b>' + esc(pier.yjkLine2) + '</b></div>');
    h.push('<div><span>水平 / 竖向分布筋实配</span><b>H ' + esc(pier.horizSpec.text) + ' / V ' + esc(pier.vertSpec.text) + '</b></div>');
    h.push('<div><span>壳元真实受拉区长度 xt,fem</span><b>' + (pier.xtFemMm || 0) + ' mm</b></div>');
    h.push('</div></div>');
    if (pmSvg || profSvg || edSvg || cgSvg) {
      h.push('<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">' + pmSvg + profSvg + edSvg + cgSvg + '</div>');
    }
    h.push('</div>');
    return h.join("");
  }

  /* ==================== 9. 钢结构稳定计算全过程与手工校验书 ==================== */

  function drawMemberImperfectionSVG(info, pal) {
    if (!info) { return ""; }
    var W = 540, H = 140;
    var x0 = 66, x1 = 474, yMid = 80;
    var bowPx = 28;
    var e0Den = info.e0Ratio > 0 ? Math.round(1 / info.e0Ratio) : 400;
    var isAisc = info.protocol === "aisc_080_l1000";
    var pts = [];
    for (var i = 0; i <= 24; i++) {
      var t = i / 24;
      var px = x0 + (x1 - x0) * t;
      var py = yMid - bowPx * Math.sin(Math.PI * t);
      pts.push(px.toFixed(1) + "," + py.toFixed(1));
    }
    var midX = 0.5 * (x0 + x1);
    var s = '<div style="margin:6px 0 8px"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;max-width:560px;height:auto;display:block;border:1px solid ' + pal.border + ';border-radius:6px;background:' + pal.bg + '">';
    // 标题条
    s += '<text x="10" y="16" font-size="11" font-weight="700" fill="' + pal.text + '">杆件 M' + esc(info.mid != null ? info.mid : "") + ' 初始弯曲缺陷示意图：δ(x) = e₀·sin(πx/L)（' + (isAisc ? 'AISC 360-16 制造容许 l/1000' : ('GB 50017 表5.2.2 ' + esc(info.cls || "b") + '类 l/' + e0Den)) + '）</text>';
    // 理想直轴虚线
    s += '<line x1="' + x0 + '" y1="' + yMid + '" x2="' + x1 + '" y2="' + yMid + '" stroke="' + pal.neutral + '" stroke-width="1.2" stroke-dasharray="5,4"/>';
    // 半波正弦初始弯曲曲线
    s += '<polyline points="' + pts.join(" ") + '" fill="none" stroke="' + pal.load + '" stroke-width="2.4"/>';
    // 端部支点圆点
    s += '<circle cx="' + x0 + '" cy="' + yMid + '" r="3.5" fill="' + pal.accent + '"/><circle cx="' + x1 + '" cy="' + yMid + '" r="3.5" fill="' + pal.accent + '"/>';
    // 两端轴向压力 N 箭头
    s += '<line x1="16" y1="' + yMid + '" x2="' + (x0 - 8) + '" y2="' + yMid + '" stroke="' + pal.fail + '" stroke-width="2.2"/>';
    s += '<polygon points="' + (x0 - 6) + ',' + yMid + ' ' + (x0 - 15) + ',' + (yMid - 4.5) + ' ' + (x0 - 15) + ',' + (yMid + 4.5) + '" fill="' + pal.fail + '"/>';
    s += '<text x="14" y="' + (yMid - 8) + '" font-size="10.5" font-weight="700" fill="' + pal.fail + '">N=' + fx(info.N_kN, 1) + 'kN</text>';
    s += '<line x1="' + (W - 16) + '" y1="' + yMid + '" x2="' + (x1 + 8) + '" y2="' + yMid + '" stroke="' + pal.fail + '" stroke-width="2.2"/>';
    s += '<polygon points="' + (x1 + 6) + ',' + yMid + ' ' + (x1 + 15) + ',' + (yMid - 4.5) + ' ' + (x1 + 15) + ',' + (yMid + 4.5) + '" fill="' + pal.fail + '"/>';
    s += '<text x="' + (x1 + 10) + '" y="' + (yMid - 8) + '" font-size="10.5" font-weight="700" fill="' + pal.fail + '">N</text>';
    // 跨中矢高 e0 标注（置于拱顶上方，避免与曲线重叠）
    s += '<line x1="' + midX + '" y1="' + yMid + '" x2="' + midX + '" y2="' + (yMid - bowPx) + '" stroke="' + pal.load + '" stroke-width="1.5"/>';
    s += '<polygon points="' + midX + ',' + (yMid - bowPx) + ' ' + (midX - 3.2) + ',' + (yMid - bowPx + 7) + ' ' + (midX + 3.2) + ',' + (yMid - bowPx + 7) + '" fill="' + pal.load + '"/>';
    s += '<text x="' + midX + '" y="' + (yMid - bowPx - 7) + '" text-anchor="middle" font-size="11" font-weight="700" fill="' + pal.load + '">e₀ = ' + fx(info.e0Mm, 2) + ' mm (L/' + e0Den + ')</text>';
    // 长度 L 标注与 P-δ 附加弯矩汇总
    s += '<line x1="' + x0 + '" y1="102" x2="' + x1 + '" y2="102" stroke="' + pal.dim + '" stroke-width="1"/>';
    s += '<line x1="' + x0 + '" y1="97" x2="' + x0 + '" y2="107" stroke="' + pal.dim + '" stroke-width="1"/>';
    s += '<line x1="' + x1 + '" y1="97" x2="' + x1 + '" y2="107" stroke="' + pal.dim + '" stroke-width="1"/>';
    s += '<rect x="' + (midX - 34) + '" y="94" width="68" height="14" fill="' + pal.bg + '"/>';
    s += '<text x="' + midX + '" y="105" text-anchor="middle" font-size="10.5" fill="' + pal.dim + '">L = ' + fx(info.L, 3) + ' m</text>';
    s += '<text x="10" y="129" font-size="10.5" fill="' + pal.text + '">等效缺陷弯矩 M_imp = N·e₀ = ' + fx(info.Mimp_kNm, 2) + ' kN·m  ｜  P-δ放大 B₁ = 1/(1−N/Ncr) = ' + fx(info.B1, 4) + '  →  M_eff = ' + fx(info.Meff_kNm, 2) + ' kN·m</text>';
    s += '</svg></div>';
    return s;
  }

  function drawGlobalImperfectionSVG(model, so, buckleRes, pal) {
    var nodes = (model && model.nodes) || [];
    var members = (model && model.members) || [];
    if (!nodes.length || !members.length) { return ""; }
    var phiMap = null;
    var modeNo = 1;
    if (buckleRes && Array.isArray(buckleRes.nodePhiMapByMode) && buckleRes.nodePhiMapByMode.length) {
      modeNo = (so && Array.isArray(so.imperfectionModes) && so.imperfectionModes.length) ? so.imperfectionModes[0] : (buckleRes.governingGlobalMode || 1);
      phiMap = buckleRes.nodePhiMapByMode[Math.max(0, modeNo - 1)] || buckleRes.nodePhiMapByMode[0];
    }
    if (!phiMap) { return ""; }
    var W = 540, H = 220;
    var yaw = -0.58, pitch = 0.28;
    var cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    var cx = 0, cy0 = 0, cz = 0;
    nodes.forEach(function (n) { cx += (n.x || 0); cy0 += (n.y || 0); cz += (n.z || 0); });
    cx /= nodes.length; cy0 /= nodes.length; cz /= nodes.length;
    function proj(x, y, z) {
      var dx = x - cx, dy = y - cy0, dz = z - cz;
      var rx = dx * cy - dy * sy;
      var ry = dx * sy + dy * cy;
      return { u: rx, v: dz * cp - ry * sp };
    }
    var minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    var pMap0 = {};
    nodes.forEach(function (n) {
      var pr = proj(n.x || 0, n.y || 0, n.z || 0);
      pMap0[n.id] = pr;
      if (pr.u < minU) minU = pr.u; if (pr.u > maxU) maxU = pr.u;
      if (pr.v < minV) minV = pr.v; if (pr.v > maxV) maxV = pr.v;
    });
    var spanU = Math.max(1, maxU - minU), spanV = Math.max(1, maxV - minV);
    var visualShift = Math.max(spanU, spanV) * 0.10; // 放大 10% 跨度清晰示意初始几何缺陷形态
    var padX = 56, padTop = 30, padBot = 24;
    var sc = Math.min((W - padX * 2) / (spanU + visualShift * 2), (H - padTop - padBot) / (spanV + visualShift * 1.2));
    var offU = W * 0.5 - 0.5 * (minU + maxU) * sc;
    var offV = padTop + (H - padTop - padBot) * 0.5 + 0.5 * (minV + maxV) * sc;
    function toScr(pr) { return [pr.u * sc + offU, -pr.v * sc + offV]; }

    var pPos = {}, pNeg = {};
    var maxShiftNode = null, maxMag = -1;
    nodes.forEach(function (n) {
      var ph = phiMap[String(n.id)] || phiMap[n.id] || [0, 0, 0];
      var mag = Math.hypot(ph[0] || 0, ph[1] || 0, ph[2] || 0);
      if (mag > maxMag) { maxMag = mag; maxShiftNode = n; }
      pPos[n.id] = toScr(proj((n.x || 0) + visualShift * (ph[0] || 0), (n.y || 0) + visualShift * (ph[1] || 0), (n.z || 0) + visualShift * (ph[2] || 0)));
      pNeg[n.id] = toScr(proj((n.x || 0) - visualShift * (ph[0] || 0), (n.y || 0) - visualShift * (ph[1] || 0), (n.z || 0) - visualShift * (ph[2] || 0)));
    });
    var ampMm = (so && so.imperfectionAmp > 0) ? (so.imperfectionAmp * 1000) : 40.0;
    var baseLbl = (so && so.imperfectionBaseLabel) ? so.imperfectionBaseLabel : ("H/250 (" + ampMm.toFixed(1) + "mm)");

    var s = '<div style="margin:6px 0 8px"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;max-width:560px;height:auto;display:block;border:1px solid ' + pal.border + ';border-radius:6px;background:' + pal.bg + '">';
    s += '<text x="10" y="17" font-size="11" font-weight="700" fill="' + pal.text + '">整体初始几何缺陷示意（一致缺陷模态 B' + modeNo + ' · 幅值 ' + esc(baseLbl) + ' · 图形按比例放大示意）</text>';
    // 理想未变形虚线
    members.forEach(function (m) {
      var a = pMap0[m.a] && toScr(pMap0[m.a]), b = pMap0[m.b] && toScr(pMap0[m.b]);
      if (a && b) {
        s += '<line x1="' + a[0].toFixed(1) + '" y1="' + a[1].toFixed(1) + '" x2="' + b[0].toFixed(1) + '" y2="' + b[1].toFixed(1) + '" stroke="' + pal.neutral + '" stroke-width="1.1" stroke-dasharray="4,3" opacity="0.65"/>';
      }
    });
    // -Δ 负向缺陷虚线（红）
    members.forEach(function (m) {
      var a = pNeg[m.a], b = pNeg[m.b];
      if (a && b) {
        s += '<line x1="' + a[0].toFixed(1) + '" y1="' + a[1].toFixed(1) + '" x2="' + b[0].toFixed(1) + '" y2="' + b[1].toFixed(1) + '" stroke="' + pal.fail + '" stroke-width="1.1" stroke-dasharray="3,2" opacity="0.55"/>';
      }
    });
    // +Δ 正向缺陷实线（蓝）
    members.forEach(function (m) {
      var a = pPos[m.a], b = pPos[m.b];
      if (a && b) {
        s += '<line x1="' + a[0].toFixed(1) + '" y1="' + a[1].toFixed(1) + '" x2="' + b[0].toFixed(1) + '" y2="' + b[1].toFixed(1) + '" stroke="' + pal.mPos + '" stroke-width="1.9"/>';
      }
    });
    if (maxShiftNode && pMap0[maxShiftNode.id] && pPos[maxShiftNode.id]) {
      var q0 = toScr(pMap0[maxShiftNode.id]), q1 = pPos[maxShiftNode.id];
      s += '<line x1="' + q0[0].toFixed(1) + '" y1="' + q0[1].toFixed(1) + '" x2="' + q1[0].toFixed(1) + '" y2="' + q1[1].toFixed(1) + '" stroke="' + pal.load + '" stroke-width="2"/>';
      s += '<circle cx="' + q1[0].toFixed(1) + '" cy="' + q1[1].toFixed(1) + '" r="3.5" fill="' + pal.load + '"/>';
      s += '<text x="' + Math.min(W - 140, q1[0] + 6).toFixed(1) + '" y="' + Math.max(30, q1[1] - 4).toFixed(1) + '" font-size="10.5" font-weight="700" fill="' + pal.load + '">N' + maxShiftNode.id + ' Δ₀=' + ampMm.toFixed(1) + 'mm</text>';
    }
    // 图例
    s += '<line x1="12" y1="' + (H - 10) + '" x2="30" y2="' + (H - 10) + '" stroke="' + pal.neutral + '" stroke-width="1.2" stroke-dasharray="4,3"/><text x="34" y="' + (H - 7) + '" font-size="10" fill="' + pal.dim + '">原理想几何</text>';
    s += '<line x1="108" y1="' + (H - 10) + '" x2="126" y2="' + (H - 10) + '" stroke="' + pal.mPos + '" stroke-width="2"/><text x="130" y="' + (H - 7) + '" font-size="10" fill="' + pal.mPos + '">+Δ₀ 初始缺陷</text>';
    s += '<line x1="214" y1="' + (H - 10) + '" x2="232" y2="' + (H - 10) + '" stroke="' + pal.fail + '" stroke-width="1.4" stroke-dasharray="3,2"/><text x="236" y="' + (H - 7) + '" font-size="10" fill="' + pal.fail + '">-Δ₀ 反向缺陷包络</text>';
    s += '</svg></div>';
    return s;
  }

  function renderStabilityAuditHtml(opts) {
    opts = opts || {};
    var model = opts.model || { nodes: [], members: [] };
    var dRes = opts.designRes || null;
    var bRes = opts.buckleRes || (dRes && dRes.bucklingDetail) || null;
    var pal = palette(!!opts.isLight);
    function sci(v, d) {
      if (v == null || !isFinite(v)) { return "—"; }
      var a = Math.abs(v);
      if (a === 0) { return "0"; }
      if (a >= 1e5 || a < 1e-2) { return Number(v).toExponential(d != null ? d : 2); }
      return Number(v).toFixed(d != null ? d : 2);
    }
    if (!dRes || !dRes.members) {
      return '<div class="cb-root"><div class="cb-empty">尚未运行钢结构设计计算，请先点击「▶ 开始设计」或「▶ 全过程设计」后再查看稳定中间过程与手工校验书。</div></div>';
    }
    var mth = dRes.inPlaneMethod || "gb51022_a08";
    var methodTitles = {
      gb50017_e: "GB 50017-2017 附录 E 框架柱计算长度系数法（K1/K2 双向超越方程白盒推导）",
      buckling: "特征值屈曲模态反算法（Ke·φ = λcr·(-Kg)·φ → 反算 μx/μy + φ 验算）",
      second_order_elastic: "二阶弹性分析法（GB 50017-2017 §5.4 · 缺陷 + K+Kg 迭代 + μ=1.0 保留 φ）",
      direct_elastic: "二阶直接分析法 DAM-E（GB 50017-2017 §5.5 · 缺陷 + K+Kg + P-δ · 免算 μ/φ）",
      gb51022_a08: "门刚附录 A.0.8 整体侧向刚度法",
      gb51022_a: "门刚附录 A.0.1~A.0.6 局部法"
    };
    var so = dRes.secondOrder || null;
    var bDet = dRes.bucklingDetail || (bRes && bRes.ok ? bRes : null);
    var steelMems = (model.members || []).map(function (m) {
      return { m: m, r: dRes.members[m.id] };
    }).filter(function (it) { return it.r && it.r.type === "steel"; });

    var maxEta = 0, failCnt = 0;
    steelMems.forEach(function (it) {
      var e = Math.max(Number(it.r.ratio) || 0, Number(it.r.etaStabIn) || 0, Number(it.r.etaStabOut) || 0);
      if (e > maxEta) { maxEta = e; }
      if (!it.r.ok) { failCnt++; }
    });

    function fmtSecStr(sec) {
      if (!sec) { return "—"; }
      if (sec.type === "pipe") { return "Ø" + Math.round((sec.d || 0) * 1000) + "×" + Math.round((sec.t || sec.tw || 0) * 1000); }
      if (sec.type === "box") { return "□" + Math.round((sec.h || 0) * 1000) + "×" + Math.round((sec.b || 0) * 1000) + "×" + Math.round((sec.tw || sec.t || 0) * 1000); }
      if (sec.type === "I") { return "H" + Math.round((sec.h || 0) * 1000) + "×" + Math.round((sec.b || 0) * 1000) + "×" + Math.round((sec.tw || 0) * 1000) + "×" + Math.round((sec.tf || 0) * 1000); }
      return Math.round((sec.b || 0) * 1000) + "×" + Math.round((sec.h || 0) * 1000);
    }

    var h = ['<div class="cb-root">'];
    h.push('<div class="cb-head" style="display:block"><h2 style="margin:0 0 4px">📐 钢结构稳定计算中间过程与手工校验书</h2>' +
      '<div class="cb-meta">稳定算法：<b>' + esc(methodTitles[mth] || mth) + '</b> · 钢构件总数：<b>' + steelMems.length + '</b> 根 · ' +
      '最大稳定/强度比：<b>' + fx(maxEta, 3) + '</b> · 超限：<b>' + failCnt + '</b> 根（点击杆号可跳转单杆详细计算书）</div></div>');

    // KPI 总览卡片
    var kpiCards = [];
    kpiCards.push('<div style="padding:8px 10px;border-radius:6px;border:1px solid ' + pal.border + ';background:' + pal.card + '">' +
      '<div style="font-size:10.5px;color:' + pal.dim + '">当前稳定算法</div>' +
      '<div style="font-size:13px;font-weight:700;color:' + pal.text + ';margin-top:2px">' + esc(mth === "gb50017_e" ? "GB 50017 附录 E" : (mth === "buckling" ? "1. 特征值屈曲法" : (mth === "second_order_elastic" ? "2. 二阶弹性法 §5.4" : (mth === "direct_elastic" ? "3. 二阶直接法 §5.5" : mth)))) + '</div>' +
      '<div style="font-size:10.5px;color:' + pal.dim + ';margin-top:2px">' + esc(dRes.codeSteel || "GB50017-2017") + (dRes.outPlaneMethod === "buckling_3d" ? " · 3D双向屈曲" : "") + '</div></div>');

    if (bDet && isFinite(bDet.governingLambdaCr)) {
      var lCr = bDet.governingLambdaCr;
      var thB = lCr > 1e-6 ? (1 / lCr) : 0;
      kpiCards.push('<div style="padding:8px 10px;border-radius:6px;border:1px solid ' + (lCr >= 10 ? pal.ok : (lCr >= 4 ? "#d97706" : pal.fail)) + ';background:' + pal.card + '">' +
        '<div style="font-size:10.5px;color:' + pal.dim + '">最小整体屈曲系数 λcr (B' + (bDet.governingGlobalMode || 1) + ')</div>' +
        '<div style="font-size:15px;font-weight:700;color:' + (lCr >= 10 ? pal.ok : (lCr >= 4 ? "#d97706" : pal.fail)) + ';margin-top:2px">λcr = ' + fx(lCr, 3) + '</div>' +
        '<div style="font-size:10.5px;color:' + pal.dim + '">等效 θ_II = 1/λcr = ' + fx(thB, 4) + (bDet.localCount > 0 ? (' · 跳过' + bDet.localCount + '阶局部') : '') + '</div></div>');
    }
    if (so) {
      var thV = so.maxThetaII || 0;
      var thOk = thV <= 0.25;
      kpiCards.push('<div style="padding:8px 10px;border-radius:6px;border:1px solid ' + (thOk ? pal.ok : pal.fail) + ';background:' + pal.card + '">' +
        '<div style="font-size:10.5px;color:' + pal.dim + '">二阶效应系数 θ_II (GB 50017 §5.1.6)</div>' +
        '<div style="font-size:15px;font-weight:700;color:' + (thOk ? pal.ok : pal.fail) + ';margin-top:2px">θ_II = ' + fx(thV, 4) + '</div>' +
        '<div style="font-size:10.5px;color:' + pal.dim + '">最大位移放大 ' + fx(so.maxAmpRatio || 1, 4) + ' · ' + (so.allConverged ? '全部收敛 ✔' : '存在未收敛 ✘') + '</div></div>');
    }
    kpiCards.push('<div style="padding:8px 10px;border-radius:6px;border:1px solid ' + (failCnt === 0 ? pal.ok : pal.fail) + ';background:' + pal.card + '">' +
      '<div style="font-size:10.5px;color:' + pal.dim + '">钢构件稳定验算结论</div>' +
      '<div style="font-size:15px;font-weight:700;color:' + (failCnt === 0 ? pal.ok : pal.fail) + ';margin-top:2px">ηmax = ' + fx(maxEta, 3) + ' ' + (failCnt === 0 ? "✔" : "✘") + '</div>' +
      '<div style="font-size:10.5px;color:' + pal.dim + '">通过 ' + (steelMems.length - failCnt) + ' / ' + steelMems.length + ' 根</div></div>');
    h.push('<div style="display:grid;grid-template-columns:repeat(' + kpiCards.length + ',minmax(0,1fr));gap:8px;margin-bottom:10px">' + kpiCards.join("") + '</div>');

    // === 多方法稳定校核同台对比（选 4 → 3 vs 4；选 5 → 3 vs 4 vs 5） ===
    var scmp = dRes.stabilityCompare || null;
    if (scmp && Array.isArray(scmp.rows) && scmp.rows.length) {
      var hasM5 = scmp.methods.indexOf("direct_elastic") >= 0;
      var s3 = scmp.summaries.buckling || {};
      var s4 = scmp.summaries.second_order_elastic || {};
      var s5 = hasM5 ? (scmp.summaries.direct_elastic || {}) : null;
      var bm = scmp.bucklingMeta || {};
      var m4SrcTxt = scmp.m4SolveSource === "independent_unreduced"
        ? "独立未折减二阶求解 (EI=1.0, EA=1.0)"
        : (scmp.m4SolveSource === "shared_same_stiffness" ? "同刚度复用 (EI=1.0, EA=1.0)" : "当前主分析");

      h.push('<div class="cb-sec"><h3>⚖️ 多方法稳定校核同台对比（' + (hasM5 ? '方法三 屈曲 vs 方法四 §5.4 vs 方法五 §5.5' : '方法三 屈曲 vs 方法四 §5.4') + '）</h3>');
      h.push('<div style="font-size:11.2px;color:' + pal.dim + ';margin-bottom:6px;padding:5px 8px;border-left:3px solid ' + pal.accent + ';background:' + pal.card + ';border-radius:3px">' +
        '<b>口径说明</b>：方法四采用 <b>' + esc(m4SrcTxt) + '</b>；' +
        (scmp.is3D ? ('3D 屈曲模态求解 <b>' + (bm.numModesSolved || "—") + '</b> 阶' + (bm.autoExpandedModes ? '（自动扩阶）' : '') + '，跳过局部 <b>' + (bm.localCount || 0) + '</b> 阶' + (bm.hasTorsionGov ? '，<b style="color:' + pal.fail + '">存在扭转主导失稳</b>' : '') + '；') : ('2D 屈曲跳过局部 <b>' + (bm.localCount || 0) + '</b> 阶；')) +
        '判定翻转 <b>' + (scmp.flipCount || 0) + '</b> 根 · 偏差&gt;10% <b>' + (scmp.warnDiffCount || 0) + '</b> 根' +
        (scmp.lowAxialCount ? (' · <span style="color:#d97706">小轴力 μ 虚高警示 <b>' + scmp.lowAxialCount + '</b> 根</span>') : '') + '</div>');

      // 对比总览卡片
      h.push('<div style="display:grid;grid-template-columns:repeat(' + (hasM5 ? 3 : 2) + ',minmax(0,1fr));gap:8px;margin-bottom:8px">');
      function cmpCard(title, sum, sub, isPrimary) {
        var okC = (sum.failCount || 0) === 0;
        return '<div style="padding:7px 9px;border-radius:6px;border:1.5px solid ' + (isPrimary ? pal.accent : pal.border) + ';background:' + pal.card + '">' +
          '<div style="font-size:11px;font-weight:700;color:' + pal.text + '">' + esc(title) + (isPrimary ? ' <span style="font-size:9.5px;color:' + pal.accent + '">[主判]</span>' : '') + '</div>' +
          '<div style="font-size:14px;font-weight:700;color:' + (okC ? pal.ok : pal.fail) + ';margin-top:2px">ηmax = ' + fx(sum.maxEta || 0, 3) + '（M' + (sum.ctrlMid != null ? sum.ctrlMid : "—") + '）</div>' +
          '<div style="font-size:10.3px;color:' + pal.dim + ';margin-top:2px">超限 <b>' + (sum.failCount || 0) + '</b> / ' + (sum.totalCount || 0) + ' 根 · ' + esc(sub) + '</div></div>';
      }
      h.push(cmpCard("方法三 · 弹性屈曲反算法", s3, bm.lambdaCr != null ? ("λcr=" + fx(bm.lambdaCr, 2) + " (B" + (bm.governingMode || 1) + ")") : "未求解", false));
      h.push(cmpCard("方法四 · §5.4 二阶弹性法", s4, scmp.m4SecondOrder ? ("θ_II=" + fx(scmp.m4SecondOrder.maxThetaII || 0, 4) + " · μ=1.0") : "μ=1.0 保留 φ", scmp.primaryMethod === "second_order_elastic"));
      if (hasM5) {
        h.push(cmpCard("方法五 · §5.5 直接分析法", s5, scmp.m5SecondOrder ? ("θ_II=" + fx(scmp.m5SecondOrder.maxThetaII || 0, 4) + " · EI=" + fx(scmp.m5SecondOrder.eiFactor || 1, 2)) : "表5.2.2+B1", scmp.primaryMethod === "direct_elastic"));
      }
      h.push('</div>');

      // 逐杆对比表
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact cb-tbl-nowrap"><thead><tr>' +
        '<th>杆号</th><th>截面</th><th>方法三 (屈曲)<br><span style="font-weight:400;font-size:9.5px">模态 / μx,μy / φx,φy</span></th><th>方法三 η</th>' +
        '<th>方法四 (§5.4)<br><span style="font-weight:400;font-size:9.5px">μ=1.0 / φx,φy</span></th><th>方法四 η</th>' +
        (hasM5 ? '<th>方法五 (§5.5)<br><span style="font-weight:400;font-size:9.5px">B1 / Mimp</span></th><th>方法五 η</th>' : '') +
        '<th>最大偏差</th><th>一致性</th></tr></thead><tbody>');
      scmp.rows.forEach(function (rw) {
        var rowCls = rw.flipped ? ' class="cb-fail-row"' : '';
        var p3 = rw.m3, p4 = rw.m4, p5 = rw.m5;
        var m3Tag = p3 ? (esc(p3.sourceTagX || (p3.govModeNo ? ("B" + p3.govModeNo) : "—")) + (p3.lowAxialWarn ? ' <span title="轴力极小导致 μ 虚高" style="color:#d97706">⚠低轴</span>' : '') +
          '<br><span style="font-size:10px;color:' + pal.dim + '">μ=' + fx(p3.muX, 2) + '/' + fx(p3.muY, 2) + ' φ=' + fx(p3.phiX, 2) + '/' + fx(p3.phiY, 2) + '</span>') : "—";
        var m4Tag = p4 ? ('μ=1.0 <span style="font-size:10px;color:' + pal.dim + '">φ=' + fx(p4.phiX, 2) + '/' + fx(p4.phiY, 2) + '</span>') : "—";
        var m5Tag = p5 ? ('<span style="font-size:10px;color:' + pal.dim + '">' + (p5.B1 != null ? ("B1=" + fx(p5.B1, 3)) : "免μ/φ") + (p5.Mimp != null && p5.Mimp > 0.01 ? (" · Mimp=" + fx(p5.Mimp, 1)) : "") + '</span>') : "—";
        var stBadge = rw.flipped
          ? '<span style="color:' + pal.fail + ';font-weight:700">⚠ 判定翻转</span>'
          : (rw.warnDiff ? '<span style="color:#d97706;font-weight:600">Δ&gt;10%</span>' : '<span style="color:' + pal.ok + '">✔ 一致</span>');
        h.push('<tr' + rowCls + '>' +
          '<td><a href="javascript:void(0)" data-stab-mid="' + rw.mid + '" style="color:' + pal.accent + ';font-weight:700;text-decoration:underline">M' + rw.mid + '</a></td>' +
          '<td>' + esc(rw.secText) + '</td>' +
          '<td>' + m3Tag + '</td>' +
          '<td style="font-weight:700;color:' + (p3 && !p3.ok ? pal.fail : pal.text) + '">' + (p3 ? (fx(p3.eta, 3) + (p3.ok ? ' ✔' : ' ✘')) : '—') + '</td>' +
          '<td>' + m4Tag + '</td>' +
          '<td style="font-weight:700;color:' + (p4 && !p4.ok ? pal.fail : pal.text) + '">' + (p4 ? (fx(p4.eta, 3) + (p4.ok ? ' ✔' : ' ✘')) : '—') + '</td>' +
          (hasM5 ? ('<td>' + m5Tag + '</td><td style="font-weight:700;color:' + (p5 && !p5.ok ? pal.fail : pal.text) + '">' + (p5 ? (fx(p5.eta, 3) + (p5.ok ? ' ✔' : ' ✘')) : '—') + '</td>') : '') +
          '<td>' + fx(rw.maxDiff, 3) + ' <span style="font-size:10px;color:' + pal.dim + '">(' + fx(rw.maxDiffPct, 1) + '%)</span></td>' +
          '<td>' + stBadge + '</td></tr>');
      });
      h.push('</tbody></table></div></div>');
    }

    // === 多阶特征值屈曲与模态筛分明细表（方法三、四、五统一可见，彻底告别“只能看到一阶屈曲”） ===
    if (bDet && Array.isArray(bDet.modes) && bDet.modes.length) {
      var selSetCb = {};
      (bDet.selectedModes || []).forEach(function (mn) { selSetCb[mn] = true; });
      h.push('<div class="cb-sec"><h3>' + (mth === "buckling" ? '一、' : '附表、') + '全局特征值屈曲多阶模态与方向覆盖明细（Ke·φ = λcr·(-Kg)·φ · 共 ' + bDet.modes.length + ' 阶）</h3>');
      h.push('<div style="font-size:11.5px;color:' + pal.dim + ';margin-bottom:6px">参考荷载：<b>' + esc(bDet.refCaseLabel || "自动重力 ULS 组合") + '</b> · 求解维度：<b>' + (bDet.is3D ? "3D 空间" : "2D 平面") + '</b> · 单元分段 <code>NSUB=' + (bDet.effNSUB || 4) + '</code> · 自由度 <code>' + (bDet.nDofFree || "—") + '</code> · 已选代表性缺陷模态：<b>' + ((bDet.selectedModes || []).map(function (x) { return "B" + x; }).join(", ") || "—") + '</b></div>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>' +
        '<th>阶号</th><th>临界系数 λcr</th><th>等效 θ_II = 1/λcr</th><th>§5.1.6 分区</th><th>模态类别</th><th>主导方向</th><th>单杆最大能量占比 ηE</th><th>参与杆数</th></tr></thead><tbody>');
      bDet.modes.forEach(function (md) {
        var thM = md.lambdaCr > 1e-6 ? (1 / md.lambdaCr) : 0;
        var zTxt = md.lambdaCr >= 10 ? "≤0.10 (一阶可行)" : (md.lambdaCr >= 4 ? "0.10~0.25 (宜二阶)" : ">0.25 (须直接法)");
        var isSelM = !!selSetCb[md.mode];
        h.push('<tr' + (md.isLocal ? ' style="opacity:0.7"' : (md.mode === bDet.governingGlobalMode ? ' style="font-weight:600"' : '')) + '>' +
          '<td><b>B' + md.mode + '</b>' + (md.mode === bDet.governingGlobalMode ? ' ★' : (isSelM ? ' <span title="已纳入多模态缺陷包络" style="color:' + pal.accent + '">◆</span>' : '')) + '</td>' +
          '<td><b>' + fx(md.lambdaCr, 4) + '</b></td>' +
          '<td>' + fx(thM, 4) + '</td>' +
          '<td>' + zTxt + '</td>' +
          '<td>' + (md.isLocal ? ('⚠ 局部伪模态(M' + esc(md.domMemberId || "?") + ')') : '✔ 整体失稳') + '</td>' +
          '<td>' + esc(md.domDir || "—") + '</td>' +
          '<td>' + fx((md.energyConcentration || 0) * 100, 1) + '%</td>' +
          '<td>' + (md.participatingMembers || 0) + ' / ' + (md.totalMembers || 0) + '</td></tr>');
      });
      h.push('</tbody></table></div></div>');
    }

    // === 方式 1：特征值屈曲法中间过程 ===
    if (mth === "buckling") {
      h.push('<div class="cb-sec"><h3>二、逐杆欧拉反算计算长度 μx / μy 与规范稳定验算手工校验表</h3>');
      h.push('<div style="font-size:11.5px;color:' + pal.dim + ';margin-bottom:6px">手算复核公式：<code>NE = π²·E·I / L²</code>，<code>Pcr = λcr × Nref</code>，<code>μ = √(NE / Pcr) = √[π²·E·I / (λcr·Nref·L²)]</code>，<code>l0 = μ·L</code>，<code>λ = l0 / i</code> → 查表求 <code>φ</code> 并代入 GB 50017 §8.2.5。</div>');
      h.push('<div style="font-size:11.2px;color:' + pal.dim + ';margin-bottom:6px;padding:5px 8px;border-left:3px solid ' + pal.accent + ';background:' + pal.card + ';border-radius:3px">💡 <b>缺陷处理说明</b>：特征值屈曲法属于一阶线弹性+计算长度法，不显式施加几何缺陷；构件初弯曲 <code>e0</code> 与残余应力已隐含计入 GB 50017 附录 D 稳定折减系数 <code>φx / φy</code>（点击任意杆号可查看该杆 <code>φ</code> 查表过程；若需显式查看整体缺陷形态与杆件初弯曲图，请切至「二阶弹性法」或「二阶直接分析法」）。</div>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact cb-tbl-nowrap"><thead><tr>' +
        '<th>杆号</th><th>图层</th><th>截面</th><th>L (m)</th><th>Nref (kN)</th><th>NE,x (kN)</th><th>Pcr,x (kN)</th>' +
        '<th>μx</th><th>l0x (m)</th><th>μy</th><th>l0y (m)</th><th>λx / λy</th><th>φx / φy</th><th>η内 / η外</th><th>判定</th></tr></thead><tbody>');
      steelMems.forEach(function (it) {
        var m = it.m, r = it.r;
        var el = r.effLen || {};
        var sl = r.slender || (r.memberStabRes && r.memberStabRes.slender) || {};
        var sb = (r.memberStabRes && r.memberStabRes.stability) || (r.worstZone && r.worstZone.tbRes && r.worstZone.tbRes.stability) || {};
        var sec = (opts.memSec && opts.memSec[m.id]) || r.sec;
        var okM = !!r.ok;
        h.push('<tr' + (!okM ? ' class="cb-fail-row"' : '') + '>' +
          '<td><a href="javascript:void(0)" data-stab-mid="' + m.id + '" style="color:' + pal.accent + ';font-weight:700;text-decoration:underline">M' + m.id + '</a></td>' +
          '<td>' + esc(m.dxfLayer || (r.kind === "col" ? "柱" : "梁")) + '</td>' +
          '<td>' + esc(fmtSecStr(sec)) + '</td>' +
          '<td>' + fx(r.L, 3) + '</td>' +
          '<td>' + (isFinite(el.bucklingN) ? fx(el.bucklingN, 2) : "—") + '</td>' +
          '<td>' + (isFinite(el.NEx) ? fx(el.NEx, 1) : "—") + '</td>' +
          '<td>' + (isFinite(el.Pcr) ? fx(el.Pcr, 1) : "—") + '</td>' +
          '<td><b>' + (isFinite(el.muX) ? fx(el.muX, 3) : "—") + '</b></td>' +
          '<td>' + (isFinite(el.l0x) ? fx(el.l0x, 3) : "—") + '</td>' +
          '<td><b>' + (isFinite(el.muY) ? fx(el.muY, 3) : "—") + '</b></td>' +
          '<td>' + (isFinite(el.l0y) ? fx(el.l0y, 3) : "—") + '</td>' +
          '<td>' + (isFinite(sl.lamX) ? (fx(sl.lamX, 1) + ' / ' + fx(sl.lamYZ != null ? sl.lamYZ : sl.lamY, 1)) : "—") + '</td>' +
          '<td>' + (isFinite(sb.phiX) ? (fx(sb.phiX, 3) + ' / ' + fx(sb.phiY, 3)) : "—") + '</td>' +
          '<td><b>' + fx(r.etaStabIn != null ? r.etaStabIn : sb.etaIn, 3) + ' / ' + fx(r.etaStabOut != null ? r.etaStabOut : sb.etaOut, 3) + '</b></td>' +
          '<td>' + badge(okM, "✔", "✘") + '</td></tr>');
      });
      h.push('</tbody></table></div></div>');
    }

    // === 方式 0：GB 50017-2017 附录 E 框架柱计算长度系数白盒汇总表 ===
    if (mth === "gb50017_e") {
      var colItemsE = steelMems.filter(function (it) { return it.r && it.r.kind === "col" && it.r.effLen; });
      if (colItemsE.length) {
        h.push('<div class="cb-sec"><h3>一、GB 50017-2017 附录 E 钢柱 K1/K2 双向计算长度白盒校验表</h3>');
        h.push('<div style="font-size:11.2px;color:' + pal.dim + ';margin-bottom:6px">依据 GB 50017-2017 表 E.0.1（无侧移）/ 表 E.0.2（有侧移）超越方程求解，右侧实时给出残差 <code>|f(α)|</code> 供手工核对（越接近 0 越精确）。</div>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact cb-tbl-nowrap"><thead><tr>' +
          '<th>柱号</th><th>截面</th><th>Lu,x / Lu,y (m)</th><th>K1x / K2x</th><th>μx</th><th>l0x (m)</th><th>|f(αx)|</th><th>K1y / K2y</th><th>μy</th><th>l0y (m)</th><th>|f(αy)|</th><th>最大η</th></tr></thead><tbody>');
        colItemsE.forEach(function (it) {
          var elE = it.r.effLen;
          var etaE = Math.max(Number(it.r.ratio) || 0, Number(it.r.etaStabIn) || 0, Number(it.r.etaStabOut) || 0);
          h.push('<tr' + (!it.r.ok ? ' class="cb-fail-row"' : '') + '>' +
            '<td><a href="javascript:void(0)" data-stab-mid="' + it.m.id + '" style="color:' + pal.accent + ';font-weight:700;text-decoration:underline">M' + it.m.id + '</a></td>' +
            '<td>' + esc(fmtSecStr(it.r.sec)) + '</td>' +
            '<td>' + fx(elE.LuX, 2) + ' / ' + fx(elE.LuY, 2) + '</td>' +
            '<td>' + fx(elE.K1x, 2) + ' / ' + fx(elE.K2x, 2) + '</td>' +
            '<td><b>' + fx(elE.muX, 3) + '</b></td>' +
            '<td>' + fx(elE.l0x, 2) + '</td>' +
            '<td>' + (elE.eqResidualX != null && isFinite(elE.eqResidualX) ? sci(Math.abs(elE.eqResidualX), 1) : '—') + '</td>' +
            '<td>' + (elE.K1y != null ? (fx(elE.K1y, 2) + ' / ' + fx(elE.K2y, 2)) : '—') + '</td>' +
            '<td><b>' + fx(elE.muY, 3) + '</b></td>' +
            '<td>' + fx(elE.l0y, 2) + '</td>' +
            '<td>' + (elE.eqResidualY != null && isFinite(elE.eqResidualY) ? sci(Math.abs(elE.eqResidualY), 1) : '—') + '</td>' +
            '<td style="font-weight:700;color:' + (it.r.ok ? pal.ok : pal.fail) + '">' + fx(etaE, 3) + (it.r.ok ? ' ✔' : ' ✘') + '</td></tr>');
        });
        h.push('</tbody></table></div></div>');
      }
    }

    // === 方式 2 & 方式 3：二阶弹性法 (§5.4) / 二阶直接分析法 (§5.5 DAM-E) 公共前序与迭代日志 ===
    if ((mth === "second_order_elastic" || mth === "direct_elastic") && so) {
      var isDAM = (mth === "direct_elastic");
      var isAisc = isDAM && (so.damProtocol === "aisc_080_l1000");
      h.push('<div class="cb-sec"><h3>一、整体初始缺陷施加与刚度配置核查（' + (isDAM ? "GB 50017 §5.5 / AISC 360" : "GB 50017 §5.4") + '）</h3>');
      h.push('<div class="cb-kv-grid">' +
        '<div><span>整体初始缺陷方式</span><b>' + (so.imperfectionSource === "multi_mode_plus_notional" ? ('多模态缺陷(B' + (so.imperfectionModes || [1]).join(", B") + ') + 假想力联合包络 · ' + esc(so.imperfectionBaseLabel || "")) : (so.imperfectionSource === "buckling_mode" ? ('一致缺陷模态法 · B' + (so.imperfectionModes || [1]).join(", B") + ' · ' + esc(so.imperfectionBaseLabel || "")) : ('等效假想水平力 · n_s=' + (so.nStories || 1) + ' · θ0=' + fx(so.theta0, 5)))) + '</b></div>' +
        '<div><span>缺陷方向包络</span><b>' + esc((so.notionalDirs || []).join(", ")) + '（共 ' + (so.runCount || 0) + ' 个独立二阶工况）</b></div>' +
        '<div><span>刚度折减与单元分段</span><b>EI×' + fx(so.eiFactor != null ? so.eiFactor : 1.0, 2) + ' · EA×' + fx(so.eaFactor != null ? so.eaFactor : 1.0, 2) + ' · NSUB=' + (so.nsubUse || 1) + (so.useTauB ? ' · 含 τ_b' : '') + '</b></div>' +
        '<div><span>规范口径自洽校验</span><b>' + (isDAM ? (isAisc ? 'AISC 360-16（0.80 EI/EA + 构件 l/1000）✔' : 'GB 50017 §5.5（EI×1.00 + 表5.2.2缺陷 + B1）✔') : 'GB 50017 §5.4（EI×1.00 + P-Δ + μ=1.0 保留 φ）✔') + '</b></div>' +
      '</div>');

      if (so.imperfectionSource === "buckling_mode" || so.imperfectionSource === "multi_mode_plus_notional") {
        var impModesArr = (Array.isArray(so.imperfectionModes) && so.imperfectionModes.length) ? so.imperfectionModes : [1];
        h.push('<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0 4px">');
        impModesArr.forEach(function (mNo) {
          h.push('<button type="button" class="ibtn solid" data-imp-preview="pos" data-imp-mode="' + mNo + '">👁 3D缺陷 B' + mNo + ' (+Δ₀=' + fx((so.imperfectionAmp || 0) * 1000, 1) + 'mm)</button>');
          h.push('<button type="button" class="ibtn" data-imp-preview="neg" data-imp-mode="' + mNo + '">B' + mNo + ' (-Δ₀)</button>');
        });
        h.push('<span style="font-size:11px;color:' + pal.dim + '">（已生成 ' + impModesArr.length + ' 阶代表性缺陷模态的 ±Δ₀ 独立工况，可逐阶点击预览）</span></div>');
        h.push(drawGlobalImperfectionSVG(model, so, bRes, pal));
      }

      if ((so.imperfectionSource === "buckling_mode" || so.imperfectionSource === "multi_mode_plus_notional") && Array.isArray(so.impTopNodeShifts) && so.impTopNodeShifts.length) {
        var shiftModes = (so.impTopNodeShiftsByMode && Object.keys(so.impTopNodeShiftsByMode).length)
          ? Object.keys(so.impTopNodeShiftsByMode).map(function (k) { return Number(k); }).sort(function (a, b) { return a - b; })
          : [so.impTopNodeShifts[0].modeNo || 1];
        shiftModes.forEach(function (smNo, sIdx) {
          var sRows = (so.impTopNodeShiftsByMode && so.impTopNodeShiftsByMode[smNo]) || so.impTopNodeShifts;
          var sDirTxt = (sRows[0] && sRows[0].domDir) ? (" · " + sRows[0].domDir) : "";
          h.push('<details class="cb-details"' + (sIdx === 0 ? ' open' : '') + ' style="margin-top:6px"><summary>节点几何偏移明细：缺陷模态 B' + smNo + esc(sDirTxt) + '（幅值 Δ0 = ' + fx((so.imperfectionAmp || 0) * 1000, 2) + ' mm，按 ±Δ 双向施加）</summary>' +
            '<table class="cb-tbl cb-tbl-compact"><thead><tr><th>节点号</th><th>δx (mm)</th><th>δy (mm)</th><th>δz (mm)</th><th>总偏移 |δ| (mm)</th></tr></thead><tbody>');
          sRows.forEach(function (ns) {
            h.push('<tr><td><b>N' + ns.nodeId + '</b></td><td>' + fx(ns.dxMm, 2) + '</td><td>' + fx(ns.dyMm, 2) + '</td><td>' + fx(ns.dzMm, 2) + '</td><td><b>' + fx(ns.magMm, 2) + '</b></td></tr>');
          });
          h.push('</tbody></table></details>');
        });
      }
      if (Array.isArray(so.storySummary) && so.storySummary.length) {
        h.push('<details class="cb-details" open style="margin-top:6px"><summary>查看分层等效假想水平力明细（Hn,i = ±θ0·Gi，θ0 = ' + fx(so.theta0, 5) + '）</summary>' +
          '<table class="cb-tbl cb-tbl-compact"><thead><tr><th>层号</th><th>标高 z (m)</th><th>层高 h (m)</th><th>本层重力 Gi (kN)</th><th>假想水平力 Hn,i (kN)</th></tr></thead><tbody>');
        so.storySummary.forEach(function (st) {
          h.push('<tr><td>' + st.story + 'F</td><td>' + fx(st.z, 2) + '</td><td>' + fx(st.h, 2) + '</td><td>' + fx(st.G, 2) + '</td><td><b>' + fx(st.Hn, 3) + '</b></td></tr>');
        });
        h.push('</tbody></table></details>');
      }
      h.push('</div>');

      // 二、各 ULS 组合 P-Δ 非线性迭代收敛日志表
      if (Array.isArray(so.byCombo) && so.byCombo.length) {
        h.push('<div class="cb-sec"><h3>二、各 ULS 组合 P-Δ（K + Kg(N)）非线性迭代收敛日志</h3>');
        h.push('<div style="font-size:11.5px;color:' + pal.dim + ';margin-bottom:6px">非线性求解严禁工况线性叠加：每个 ULS 组合与缺陷方向均独立组装荷载并迭代更新几何刚度阵 <code>Ktot = Ke + Kg(N)</code>（收敛容差 <code>' + sci(so.pDeltaTol || 1e-4, 1) + '</code>）。</div>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact cb-tbl-nowrap"><thead><tr>' +
          '<th>组合与缺陷方向</th><th>总竖向力 G (kN)</th><th>一阶 u_I (mm)</th><th>二阶 u_II (mm)</th><th>放大 u_II/u_I</th><th>θ_II</th><th>等效 B2</th><th>迭代步数</th><th>终步误差 ε</th><th>状态</th></tr></thead><tbody>');
        so.byCombo.forEach(function (cb) {
          h.push('<tr' + (cb.failed || !cb.converged ? ' class="cb-fail-row"' : '') + '>' +
            '<td style="text-align:left"><b>' + esc(cb.name || cb.cid) + '</b></td>' +
            '<td>' + fx(cb.totalVert, 1) + '</td>' +
            '<td>' + (isFinite(cb.maxDisp0Mm) ? fx(cb.maxDisp0Mm, 3) : "—") + '</td>' +
            '<td><b>' + (isFinite(cb.maxDisp1Mm) ? fx(cb.maxDisp1Mm, 3) : "—") + '</b></td>' +
            '<td><b>' + fx(cb.ampRatio, 4) + '</b></td>' +
            '<td>' + fx(cb.thetaII, 4) + '</td>' +
            '<td>' + (isFinite(cb.b2Eq) ? fx(cb.b2Eq, 3) : "∞") + '</td>' +
            '<td>' + cb.iterations + '</td>' +
            '<td>' + (isFinite(cb.relErr) ? sci(cb.relErr, 2) : "—") + '</td>' +
            '<td>' + badge(!cb.failed && cb.converged, "收敛", "失败") + '</td></tr>');
        });
        h.push('</tbody></table></div>');

        // 展示控制组合（放大比最大）的逐次迭代历史，方便手工核对收敛过程
        var govCb = so.byCombo.slice().sort(function (a, b) { return (b.ampRatio || 0) - (a.ampRatio || 0); })[0];
        if (govCb && Array.isArray(govCb.iterHistory) && govCb.iterHistory.length) {
          h.push('<details class="cb-details" open style="margin-top:6px"><summary>控制组合「' + esc(govCb.name || govCb.cid) + '」逐次迭代收敛过程（共 ' + govCb.iterations + ' 步）</summary>' +
            '<table class="cb-tbl cb-tbl-compact"><thead><tr><th>迭代步 k</th><th>最大总位移 u_max (mm)</th><th>最大侧移 u_lat (mm)</th><th>位移放大比 u(k)/u(0)</th><th>相对位移误差 ||Δu||/||u||</th></tr></thead><tbody>');
          govCb.iterHistory.forEach(function (ih) {
            h.push('<tr><td>' + (ih.iter === 0 ? "0 (一阶弹性)" : ("第 " + ih.iter + " 步")) + '</td>' +
              '<td>' + fx(ih.maxDispMm, 4) + '</td><td>' + fx(ih.maxLatMm, 4) + '</td>' +
              '<td><b>' + fx(ih.ampRatio, 5) + '</b></td>' +
              '<td>' + (ih.relErr != null ? sci(ih.relErr, 3) : "—") + '</td></tr>');
          });
          h.push('</tbody></table></details>');
        }
        h.push('</div>');
      }

      // 三、逐杆手工校验表（区分二阶弹性法 vs 二阶直接分析法）
      if (!isDAM) {
        h.push('<div class="cb-sec"><h3>三、逐杆一阶 vs 二阶内力对比与 μ=1.0 整体稳定手工校验表（GB 50017 §5.4）</h3>');
        h.push('<div style="font-size:11.5px;color:' + pal.dim + ';margin-bottom:6px">手算复核规则：内力取二阶 P-Δ 迭代结果（已含整体初始缺陷与侧移放大），构件计算长度强制取 <code>μx = 1.000, l0x = L</code>，构件自身初弯曲与残余应力仍隐含计入 GB 50017 附录 D 的 <code>φx / φy / φb</code>（若需显式查看每根杆件的 <code>e0</code> 初弯曲图与 <code>M_imp = N·e0 / B1</code>，请选用「3. 二阶直接分析法 DAM-E」）。</div>');
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact cb-tbl-nowrap"><thead><tr>' +
          '<th>杆号</th><th>图层</th><th>截面</th><th>控制组合</th><th>N_I → N_II (kN)</th><th>Mx_I → Mx_II (kN·m)</th><th>Mx放大</th>' +
          '<th>My_II (kN·m)</th><th>μx / l0x</th><th>λx / λy</th><th>φx / φy</th><th>η内 / η外</th><th>判定</th></tr></thead><tbody>');
        steelMems.forEach(function (it) {
          var m = it.m, r = it.r;
          var f1 = r.firstOrderForce || null;
          var el = r.effLen || {};
          var sl = r.slender || (r.memberStabRes && r.memberStabRes.slender) || {};
          var sb = (r.memberStabRes && r.memberStabRes.stability) || (r.worstZone && r.worstZone.tbRes && r.worstZone.tbRes.stability) || {};
          var mm = r.memberStabMeta || (r.worstZone ? { comboId: r.worstZone.comboId, N: r.worstZone.N, Mx: r.worstZone.Mx, My: r.worstZone.My } : {});
          var sec = (opts.memSec && opts.memSec[m.id]) || r.sec;
          var okM = !!r.ok;
          h.push('<tr' + (!okM ? ' class="cb-fail-row"' : '') + '>' +
            '<td><a href="javascript:void(0)" data-stab-mid="' + m.id + '" style="color:' + pal.accent + ';font-weight:700;text-decoration:underline">M' + m.id + '</a></td>' +
            '<td>' + esc(m.dxfLayer || "—") + '</td>' +
            '<td>' + esc(fmtSecStr(sec)) + '</td>' +
            '<td>' + esc(mm.comboId || "—") + '</td>' +
            '<td>' + (f1 ? (fx(f1.N1, 1) + ' → <b>' + fx(f1.N2, 1) + '</b>') : fx(mm.N, 1)) + '</td>' +
            '<td>' + (f1 ? (fx(f1.Mx1, 2) + ' → <b>' + fx(f1.Mx2, 2) + '</b>') : fx(mm.Mx, 2)) + '</td>' +
            '<td>' + (f1 && f1.ampMx ? (fx(f1.ampMx, 3) + '×') : "—") + '</td>' +
            '<td>' + fx(f1 ? f1.My2 : mm.My, 2) + '</td>' +
            '<td>' + fx(el.muX || 1, 2) + ' / ' + fx(el.l0x || r.L, 2) + 'm</td>' +
            '<td>' + (isFinite(sl.lamX) ? (fx(sl.lamX, 1) + ' / ' + fx(sl.lamYZ != null ? sl.lamYZ : sl.lamY, 1)) : "—") + '</td>' +
            '<td>' + (isFinite(sb.phiX) ? (fx(sb.phiX, 3) + ' / ' + fx(sb.phiY, 3)) : "—") + '</td>' +
            '<td><b>' + fx(r.etaStabIn != null ? r.etaStabIn : sb.etaIn, 3) + ' / ' + fx(r.etaStabOut != null ? r.etaStabOut : sb.etaOut, 3) + '</b></td>' +
            '<td>' + badge(okM, "✔", "✘") + '</td></tr>');
        });
        h.push('</tbody></table></div></div>');
      } else {
        h.push('<div class="cb-sec"><h3>三、逐杆直接分析法（缺陷弯矩 Mimp、P-δ 放大 B1 与 §5.5.7 免 μ/φ 验算）手工校验表</h3>');
        h.push('<div style="font-size:11.5px;color:' + pal.dim + ';margin-bottom:6px">手算复核公式：<code>e0 = (e0/l)·L</code>，<code>Mimp = N·e0</code>，<code>Ncr = π²·E·I / L²</code>，<code>B1 = 1 / (1 − N/Ncr)</code>，<code>M_eff = B1·(|M_II| + Mimp)</code> → 代入 §5.5.7-1：<code>N/(Ae·f) + Mx,eff/(γx·Wex·f) + My,eff/(γy·Wey·f) ≤ 1.0</code>（免算 μ / φx / φy）。</div>');
        // 控制受压杆件初始弯曲缺陷可视化示意图（点击任意杆号亦可在单杆计算书中查看该杆专属缺陷图）
        var topImpItem = steelMems.slice().sort(function (a, b) {
          var da = a.r && a.r.memberStabRes && a.r.memberStabRes.stability && a.r.memberStabRes.stability.directAnalysisInfo;
          var db = b.r && b.r.memberStabRes && b.r.memberStabRes.stability && b.r.memberStabRes.stability.directAnalysisInfo;
          return ((db && db.MimpX_kNm) || 0) - ((da && da.MimpX_kNm) || 0);
        })[0];
        if (topImpItem && topImpItem.r && topImpItem.r.memberStabRes && topImpItem.r.memberStabRes.stability && topImpItem.r.memberStabRes.stability.directAnalysisInfo) {
          var tDai = topImpItem.r.memberStabRes.stability.directAnalysisInfo;
          var tMm = topImpItem.r.memberStabMeta || {};
          h.push(drawMemberImperfectionSVG({
            mid: topImpItem.m.id,
            L: topImpItem.r.L,
            N_kN: tMm.N || 0,
            Mx_kNm: tMm.Mx || 0,
            cls: tDai.clsX,
            e0Ratio: tDai.e0RatioX,
            e0Mm: tDai.e0xMm,
            Mimp_kNm: tDai.MimpX_kNm,
            B1: tDai.B1x,
            Meff_kNm: tDai.MxEff_kNm,
            Ncr_kN: tDai.NcrX_kN,
            protocol: so.damProtocol || "gb50017_table522"
          }, pal));
        }
        h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact cb-tbl-nowrap"><thead><tr>' +
          '<th>杆号</th><th>图层</th><th>截面</th><th>控制组合</th><th>N_II (kN)</th><th>Mx_I→Mx_II</th><th>截面类</th><th>e0/l</th>' +
          '<th>e0x (mm)</th><th>Mimp,x (kN·m)</th><th>Ncr,x (kN)</th><th>B1x</th><th>Mx,eff (kN·m)</th><th>My,eff (kN·m)</th><th>η_5.5.7</th><th>判定</th></tr></thead><tbody>');
        steelMems.forEach(function (it) {
          var m = it.m, r = it.r;
          var f1 = r.firstOrderForce || null;
          var sb = (r.memberStabRes && r.memberStabRes.stability) || (r.worstZone && r.worstZone.tbRes && r.worstZone.tbRes.stability) || {};
          var dai = sb.directAnalysisInfo || null;
          var mm = r.memberStabMeta || (r.worstZone ? { comboId: r.worstZone.comboId, N: r.worstZone.N, Mx: r.worstZone.Mx, My: r.worstZone.My } : {});
          var sec = (opts.memSec && opts.memSec[m.id]) || r.sec;
          var okM = !!r.ok;
          h.push('<tr' + (!okM ? ' class="cb-fail-row"' : '') + '>' +
            '<td><a href="javascript:void(0)" data-stab-mid="' + m.id + '" style="color:' + pal.accent + ';font-weight:700;text-decoration:underline">M' + m.id + '</a></td>' +
            '<td>' + esc(m.dxfLayer || "—") + '</td>' +
            '<td>' + esc(fmtSecStr(sec)) + '</td>' +
            '<td>' + esc(mm.comboId || "—") + '</td>' +
            '<td><b>' + fx(f1 ? f1.N2 : mm.N, 1) + '</b></td>' +
            '<td>' + (f1 ? (fx(f1.Mx1, 2) + '→' + fx(f1.Mx2, 2)) : fx(mm.Mx, 2)) + '</td>' +
            '<td>' + (dai ? esc(dai.clsX + "/" + dai.clsY) : "—") + '</td>' +
            '<td>' + (dai && dai.e0RatioX ? ("1/" + Math.round(1 / dai.e0RatioX)) : "—") + '</td>' +
            '<td>' + (dai ? fx(dai.e0xMm, 2) : "—") + '</td>' +
            '<td>' + (dai ? fx(dai.MimpX_kNm, 2) : "—") + '</td>' +
            '<td>' + (dai && isFinite(dai.NcrX_kN) ? fx(dai.NcrX_kN, 1) : "—") + '</td>' +
            '<td><b>' + (dai ? fx(dai.B1x, 4) : "—") + '</b></td>' +
            '<td><b>' + (dai ? fx(dai.MxEff_kNm, 2) : "—") + '</b></td>' +
            '<td>' + (dai ? fx(dai.MyEff_kNm, 2) : "—") + '</td>' +
            '<td><b>' + fx(Math.max(sb.etaIn || 0, sb.etaOut || 0, r.ratio || 0), 3) + '</b></td>' +
            '<td>' + badge(okM, "✔", "✘") + '</td></tr>');
        });
        h.push('</tbody></table></div></div>');
      }
    }

    // === 附加：自动风荷载分层手工校验表（GB 50009-2012） ===
    var wStories = Array.isArray(opts.autoWindStories) ? opts.autoWindStories : [];
    if (wStories.length) {
      var wSumX = 0, wSumY = 0;
      h.push('<div class="cb-sec"><h3>附表、自动风荷载分层计算明细（GB 50009-2012 · wk = βz·μs·μz·w0）</h3>');
      h.push('<div class="cb-tbl-wrap"><table class="cb-tbl cb-tbl-compact"><thead><tr>' +
        '<th>标高层</th><th>标高 z (m)</th><th>受风高 htrib (m)</th><th>高度系数 μz</th><th>风压 wk (kN/m²)</th><th>X向迎风宽 (m)</th><th>Fwx (kN)</th><th>Y向迎风宽 (m)</th><th>Fwy (kN)</th></tr></thead><tbody>');
      wStories.forEach(function (st) {
        wSumX += Number(st.Fwx || 0);
        wSumY += Number(st.Fwy || 0);
        var wxW = st.windWidthX != null ? st.windWidthX : st.widthX;
        var wyW = st.windWidthY != null ? st.windWidthY : st.widthY;
        h.push('<tr><td>' + esc(st.name || (st.storyNo + "F")) + '</td><td>' + fx(st.z, 2) + '</td><td>' + fx(st.hTrib, 2) + '</td><td>' + fx(st.muZ, 3) + '</td><td><b>' + fx(st.wk, 3) + '</b></td><td>' + fx(wxW, 2) + '</td><td><b>' + fx(st.Fwx, 2) + '</b></td><td>' + fx(wyW, 2) + '</td><td><b>' + fx(st.Fwy, 2) + '</b></td></tr>');
      });
      h.push('<tr style="font-weight:700"><td colspan="6">基底总风剪力合计</td><td>' + fx(wSumX, 2) + ' kN</td><td></td><td>' + fx(wSumY, 2) + ' kN</td></tr>');
      h.push('</tbody></table></div></div>');
    }

    var smCb = global.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
    if (smCb && opts && opts.design && opts.design.steelMulti && opts.design.steelMulti.enabled) {
      h.push(smCb.renderSteelMultiReportHTML(opts.design.steelMulti, opts.design.steelTakeoff, null));
    }
    h.push('</div>');
    return h.join("");
  }

  var api = {
    drawMemberEnvelopeSVG: drawMemberEnvelopeSVG,
    drawBeamSectionSVG: drawBeamSectionSVG,
    drawSlabPlanDiagramSVG: drawSlabPlanDiagramSVG,
    drawSlabSectionDiagramSVG: drawSlabSectionDiagramSVG,
    renderSlabHtml: renderSlabHtml,
    renderWallPierHtml: renderWallPierHtml,
    renderStabilityAuditHtml: renderStabilityAuditHtml,
    renderHtml: renderHtml,
    bindInteractions: bindInteractions
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameCalcBook = api;
})(typeof window !== "undefined" ? window : globalThis);
