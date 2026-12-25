/* FrameLab 预埋件 / 植筋 / 后锚固 & 钢筋混凝土牛腿 工具箱模块（审核级完整版）
 * 1. 预埋件 + 植筋 + 后锚固 (embed_anchor)
 *    - embed: 受力预埋件（GB 50010-2010 §9.7.1~9.7.3）：αr、αv=(4.0-0.08d)fc/fy≤0.7、αb、锚板厚与边距/锚固长
 *    - plant: 混凝土结构植筋（GB 50367-2013 §15.2 + JGJ 145-2013 §6~§8）：fbd 表15.2.4、αspt、ls、ψN、ψae抗震、
 *             最小构造锚固深度、钻孔直径 d0、最小间距/边距 5d、基材厚度 h≥ld+2d0、胶等级强条、检验拉拔值
 *    - post : 后锚固锚栓（JGJ 145-2013 §6~§8）：钢材拉/剪、混凝土锥体拉、边缘剪、剪撬 VRd,cp、抗震折减与延性核查
 * 2. 钢筋混凝土牛腿 (corbel)
 *    - 严格依据 GB 50010-2010 §9.3.10~§9.3.13（原 §10.8）：
 *      • 有效高度 h0 = h1 - as + c·tanα（α > 45° 取 45°）
 *      • 安装偏差 Δ = 20mm（a = a0 + Δ；落入下柱内取 0）
 *      • 斜裂缝宽度控制截面尺寸：Fvk ≤ β·(1 - 0.5·Fhk/Fvk)·b·h0·ftk / (0.5 + a/h0) 及反算最小 h0,req / h_req
 *      • 顶面局压 σc ≤ 0.75·fc 与最小垫板面积
 *      • 顶部受拉纵筋 As,v / As,h 及配筋率双控（max(0.20%, 0.45ft/fy) ≤ ρv ≤ 0.60%）与上柱锚固长度 la
 *      • 斜弯钢筋（弯起钢筋，a/h0 ≥ 0.30）：交叉范围 l/6~l/2、下柱伸入 150mm 构造
 *      • 上部 2h0/3 范围水平封闭箍筋 ≥ 0.5·As,v
 */
(function (global) {
  "use strict";

  var CONC = {
    C20: { fcu: 20, fck: 13.4, fc: 9.6,  ftk: 1.54, ft: 1.10 },
    C25: { fcu: 25, fck: 16.7, fc: 11.9, ftk: 1.78, ft: 1.27 },
    C30: { fcu: 30, fck: 20.1, fc: 14.3, ftk: 2.01, ft: 1.43 },
    C35: { fcu: 35, fck: 23.4, fc: 16.7, ftk: 2.20, ft: 1.57 },
    C40: { fcu: 40, fck: 26.8, fc: 19.1, ftk: 2.39, ft: 1.71 },
    C45: { fcu: 45, fck: 29.6, fc: 21.1, ftk: 2.51, ft: 1.80 },
    C50: { fcu: 50, fck: 32.4, fc: 23.1, ftk: 2.64, ft: 1.89 }
  };

  var REBAR = {
    HPB300: { name: "HPB300", fyk: 300, fy: 270, fyEmb: 270, sym: "φ", alphaAnc: 0.16 },
    HRB400: { name: "HRB400", fyk: 400, fy: 360, fyEmb: 300, sym: "Φ", alphaAnc: 0.14 },
    HRB500: { name: "HRB500", fyk: 500, fy: 435, fyEmb: 300, sym: "Φ", alphaAnc: 0.14 }
  };

  var STEEL_PLATE = {
    Q235: { fy: 235, f: 215 },
    Q355: { fy: 355, f: 305 }
  };

  // GB 50367-2013 表15.2.4 植筋用胶粘剂粘结抗剪强度设计值 fbd (MPa)
  var GLUE_FBD = {
    A: { C20: 2.8, C25: 3.3, C30: 3.8, C35: 4.1, C40: 4.4, C45: 4.7, C50: 4.9 },
    B: { C20: 2.2, C25: 2.6, C30: 3.0, C35: 3.2, C40: 3.4, C45: 3.6, C50: 3.8 }
  };

  var SEISMIC_META = {
    none: { label: "非抗震",   psiAe: 1.00, postEqN: 1.00, postEqV: 1.00, minLdMul: 15, minLdAbs: 100, gammaRE: 1.00 },
    g4:   { label: "四级抗震", psiAe: 1.05, postEqN: 0.85, postEqV: 0.85, minLdMul: 15, minLdAbs: 150, gammaRE: 0.85 },
    g3:   { label: "三级抗震", psiAe: 1.10, postEqN: 0.80, postEqV: 0.80, minLdMul: 18, minLdAbs: 150, gammaRE: 0.85 },
    g2:   { label: "二级抗震", psiAe: 1.15, postEqN: 0.75, postEqV: 0.75, minLdMul: 20, minLdAbs: 150, gammaRE: 0.80 },
    g1:   { label: "一级抗震", psiAe: 1.25, postEqN: 0.70, postEqV: 0.70, minLdMul: 22, minLdAbs: 180, gammaRE: 0.75 }
  };

  // JGJ 145-2013 锚栓钢材等级与公称规格
  var ANCHOR_GRADES = {
    "5.8":   { label: "5.8级碳钢",   fuk: 500, fyk: 400, NRdSMul: 0.45, VRdSMul: 0.35 },
    "8.8":   { label: "8.8级高强",   fuk: 800, fyk: 640, NRdSMul: 0.50, VRdSMul: 0.40 },
    "A4-70": { label: "A4-70不锈钢", fuk: 700, fyk: 450, NRdSMul: 0.42, VRdSMul: 0.33 }
  };
  var ANCHOR_SPECS = {
    10: { d: 10, d0: 12, As: 58.0,  hefRec: 90,  sMin: 50,  cMin: 45 },
    12: { d: 12, d0: 14, As: 84.3,  hefRec: 110, sMin: 60,  cMin: 55 },
    16: { d: 16, d0: 18, As: 157.0, hefRec: 125, sMin: 80,  cMin: 65 },
    20: { d: 20, d0: 24, As: 245.0, hefRec: 170, sMin: 100, cMin: 85 },
    24: { d: 24, d0: 28, As: 353.0, hefRec: 210, sMin: 120, cMin: 105 },
    27: { d: 27, d0: 32, As: 459.0, hefRec: 240, sMin: 135, cMin: 120 },
    30: { d: 30, d0: 35, As: 561.0, hefRec: 270, sMin: 150, cMin: 135 }
  };

  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function badge(ok, o, f) {
    return ok ? '<span class="tbx-badge ok">✔ ' + esc(o || "满足") + '</span>'
              : '<span class="tbx-badge fail">✘ ' + esc(f || "不满足") + '</span>';
  }
  function warnBadge(txt) {
    return '<span class="tbx-badge warn">▲ ' + esc(txt) + '</span>';
  }
  function barMeter(ratio, ok) {
    var pct = clamp((isFinite(ratio) ? ratio : 0) * 100, 0, 100);
    var cls = !ok ? "fail" : (ratio > 0.85 ? "warn" : "ok");
    return '<div class="tbx-meter"><span class="tbx-meter-fill ' + cls + '" style="width:' + fx(pct, 1) + '%"></span></div>';
  }
  function eqStep(title, clause, lines) {
    return '<div class="tbx-eq-step"><div class="tbx-eq-head"><span>' + title + '</span>' +
      (clause ? '<span class="tbx-clause">' + esc(clause) + '</span>' : '') + '</div>' +
      lines.filter(Boolean).map(function (ln) { return '<div class="tbx-eq-sub">' + ln + '</div>'; }).join("") + '</div>';
  }
  function auditSignHtml() {
    return '<div class="tbx-sign-bar"><span>计算：______________</span><span>校对：______________</span><span>审核：______________</span><span>日期：______________</span></div>';
  }
  function svgDimH(x1, x2, y, txt, color, extY) {
    var s = '<line x1="' + x1.toFixed(1) + '" y1="' + y.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="' + color + '" stroke-width="0.95"/>';
    if (extY != null) {
      s += '<line x1="' + x1.toFixed(1) + '" y1="' + extY.toFixed(1) + '" x2="' + x1.toFixed(1) + '" y2="' + (y + (y >= extY ? 4 : -4)).toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.7"/>';
      s += '<line x1="' + x2.toFixed(1) + '" y1="' + extY.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + (y + (y >= extY ? 4 : -4)).toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.7"/>';
    }
    s += '<line x1="' + (x1 - 2.5).toFixed(1) + '" y1="' + (y + 2.5).toFixed(1) + '" x2="' + (x1 + 2.5).toFixed(1) + '" y2="' + (y - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    s += '<line x1="' + (x2 - 2.5).toFixed(1) + '" y1="' + (y + 2.5).toFixed(1) + '" x2="' + (x2 + 2.5).toFixed(1) + '" y2="' + (y - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    s += '<text x="' + ((x1 + x2) * 0.5).toFixed(1) + '" y="' + (y - 3.5).toFixed(1) + '" text-anchor="middle" fill="' + color + '" font-size="10" font-weight="600">' + esc(txt) + '</text>';
    return s;
  }
  function svgDimV(y1, y2, x, txt, color, extX, side) {
    var s = '<line x1="' + x.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + color + '" stroke-width="0.95"/>';
    if (extX != null) {
      var sg = x >= extX ? 4 : -4;
      s += '<line x1="' + extX.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + (x + sg).toFixed(1) + '" y2="' + y1.toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.7"/>';
      s += '<line x1="' + extX.toFixed(1) + '" y1="' + y2.toFixed(1) + '" x2="' + (x + sg).toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.7"/>';
    }
    s += '<line x1="' + (x - 2.5).toFixed(1) + '" y1="' + (y1 + 2.5).toFixed(1) + '" x2="' + (x + 2.5).toFixed(1) + '" y2="' + (y1 - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    s += '<line x1="' + (x - 2.5).toFixed(1) + '" y1="' + (y2 + 2.5).toFixed(1) + '" x2="' + (x + 2.5).toFixed(1) + '" y2="' + (y2 - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    var anchor = side === "left" ? "end" : "start";
    var tx = side === "left" ? (x - 4) : (x + 4);
    s += '<text x="' + tx.toFixed(1) + '" y="' + ((y1 + y2) * 0.5 + 3.5).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + color + '" font-size="10" font-weight="600">' + esc(txt) + '</text>';
    return s;
  }
  function svgDimAligned(x1, y1, x2, y2, offset, txt, color, extStart1, extStart2, textSide) {
    var dx = x2 - x1, dy = y2 - y1;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-3) { return ""; }
    var tx = dx / len, ty = dy / len;
    var nx = -ty, ny = tx;
    var ax = x1 + nx * offset, ay = y1 + ny * offset;
    var bx = x2 + nx * offset, by = y2 + ny * offset;
    var ov = offset >= 0 ? 4 : -4;
    var e1 = extStart1 || [x1, y1];
    var e2 = extStart2 || [x2, y2];
    var s = '<line x1="' + e1[0].toFixed(1) + '" y1="' + e1[1].toFixed(1) + '" x2="' + (ax + nx * ov).toFixed(1) + '" y2="' + (ay + ny * ov).toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
    s += '<line x1="' + e2[0].toFixed(1) + '" y1="' + e2[1].toFixed(1) + '" x2="' + (bx + nx * ov).toFixed(1) + '" y2="' + (by + ny * ov).toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
    s += '<line x1="' + ax.toFixed(1) + '" y1="' + ay.toFixed(1) + '" x2="' + bx.toFixed(1) + '" y2="' + by.toFixed(1) + '" stroke="' + color + '" stroke-width="0.95"/>';
    // 45° 起止短划（沿尺寸线旋转方向）
    var tickX = (tx - nx) * 2.5, tickY = (ty - ny) * 2.5;
    s += '<line x1="' + (ax - tickX).toFixed(1) + '" y1="' + (ay - tickY).toFixed(1) + '" x2="' + (ax + tickX).toFixed(1) + '" y2="' + (ay + tickY).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    s += '<line x1="' + (bx - tickX).toFixed(1) + '" y1="' + (by - tickY).toFixed(1) + '" x2="' + (bx + tickX).toFixed(1) + '" y2="' + (by + tickY).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    var ang = Math.atan2(dy, dx) * 180 / Math.PI;
    var flipped = false;
    if (ang > 90) { ang -= 180; flipped = true; }
    else if (ang <= -90) { ang += 180; flipped = true; }
    var side = textSide != null ? textSide : (offset >= 0 ? 1 : -1);
    var mx = (ax + bx) * 0.5 + nx * side * 6.5;
    var my = (ay + by) * 0.5 + ny * side * 6.5;
    var yAdj = (side * (flipped ? -1 : 1) > 0) ? 3.5 : 1.0;
    s += '<text x="' + mx.toFixed(1) + '" y="' + (my + yAdj).toFixed(1) + '" text-anchor="middle" fill="' + color + '" font-size="10" font-weight="600" transform="rotate(' + ang.toFixed(1) + ' ' + mx.toFixed(1) + ' ' + my.toFixed(1) + ')">' + esc(txt) + '</text>';
    return s;
  }
  function svgRoundedPath(pts, r) {
    if (!pts || !pts.length) { return ""; }
    if (pts.length === 1) { return "M" + pts[0][0].toFixed(1) + "," + pts[0][1].toFixed(1); }
    var d = "M" + pts[0][0].toFixed(1) + "," + pts[0][1].toFixed(1);
    for (var i = 1; i < pts.length - 1; i++) {
      var p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
      var dx1 = p0[0] - p1[0], dy1 = p0[1] - p1[1];
      var dx2 = p2[0] - p1[0], dy2 = p2[1] - p1[1];
      var d1 = Math.sqrt(dx1 * dx1 + dy1 * dy1);
      var d2 = Math.sqrt(dx2 * dx2 + dy2 * dy2);
      var rr = Math.min(r, d1 * 0.4, d2 * 0.4);
      if (rr > 0.5 && d1 > 1e-3 && d2 > 1e-3) {
        var ix = p1[0] + (dx1 / d1) * rr, iy = p1[1] + (dy1 / d1) * rr;
        var ox = p1[0] + (dx2 / d2) * rr, oy = p1[1] + (dy2 / d2) * rr;
        d += " L" + ix.toFixed(1) + "," + iy.toFixed(1) + " Q" + p1[0].toFixed(1) + "," + p1[1].toFixed(1) + " " + ox.toFixed(1) + "," + oy.toFixed(1);
      } else {
        d += " L" + p1[0].toFixed(1) + "," + p1[1].toFixed(1);
      }
    }
    var last = pts[pts.length - 1];
    d += " L" + last[0].toFixed(1) + "," + last[1].toFixed(1);
    return d;
  }
  function svgMomentArc(cx, cy, r, color, txt, tx, ty) {
    // 顺时针弯矩弧箭头（顶部受拉、底部受压示意）
    var x1 = cx - r * 0.72, y1 = cy - r * 0.69;
    var x2 = cx - r * 0.72, y2 = cy + r * 0.69;
    var s = '<path d="M' + x2.toFixed(1) + ',' + y2.toFixed(1) + ' A' + r + ',' + r + ' 0 1,1 ' + x1.toFixed(1) + ',' + y1.toFixed(1) + '" fill="none" stroke="' + color + '" stroke-width="2"/>';
    s += '<polygon points="' + (x1 + 4).toFixed(1) + ',' + (y1 - 2).toFixed(1) + ' ' + (x1 - 5).toFixed(1) + ',' + (y1 - 4).toFixed(1) + ' ' + (x1 - 1).toFixed(1) + ',' + (y1 + 5).toFixed(1) + '" fill="' + color + '"/>';
    if (txt) {
      s += '<text x="' + (tx != null ? tx : cx).toFixed(1) + '" y="' + (ty != null ? ty : (cy - r - 5)).toFixed(1) + '" text-anchor="middle" fill="' + color + '" font-size="10" font-weight="700">' + esc(txt) + '</text>';
    }
    return s;
  }

  /* ==================== 1. 预埋件 + 植筋 + 后锚固 (embed_anchor) ==================== */

  function defaultEmbedAnchorParams(codeConc) {
    return {
      codeConc: codeConc || "GB50010-2010",
      mode: "embed",          // 'embed' (预埋件) | 'plant' (植筋) | 'post' (后锚固锚栓)
      conc: "C30",
      isSeismic: false,       // 是否抗震设防
      seismicGrade: "g3",     // 'g4' | 'g3' | 'g2' | 'g1'
      // 通用荷载（设计值，法向 N > 0 拉 / N < 0 压）
      Nd: 20,                 // kN
      Vd: 20,                 // kN
      Md: 2.0,                // kN·m
      // 预埋件参数（GB 50010 §9.7）
      rebar: "HRB400",
      plateGrade: "Q235",
      nRows: 2,
      nCols: 2,
      barDia: 20,
      tp: 20,
      plateW: 260,
      plateH: 260,
      zDist: 160,
      colDist: 160,
      preventBend: false,
      edgeDist: 100,          // 垂剪方向边距 c (≥max(3d,45))
      edgeC1: 140,            // 顺剪方向边距 c1 (受剪时 ≥max(6d,70)，GB 50010 §9.7.4)
      // 植筋参数（GB 50367-2013 §15.2 + JGJ 145-2013 多算法）
      plantAlgo: "full",      // 'full' (满强度) | 'area_red' (不充分利用·面积比折减) | 'force_cap' (按拉力浅埋多模式) | 'through' (穿孔贯通+背面锚板)
      glueGrade: "A",         // 'A' | 'B'
      fastGlue: false,        // 快固型胶（>C30 时 fbd×0.80，GB50367 §15.2.4）
      plantDia: 16,           // 实配植筋直径 d (mm)
      nPlant: 4,              // 实配植筋根数 n
      reqDia: 10,             // 不充分利用模式：计算所需直径 (mm)
      reqNum: 4,              // 不充分利用模式：计算所需根数
      memberRole: "tension",  // 'tension' (受拉构件) | 'comp' (受压构件)
      isCantilever: false,    // 悬挑构件
      cEdge: 120,             // 垂剪方向边距 c2 / c (mm)
      c1Plant: 140,           // 顺剪方向边距 c1 (mm，受剪时 ≥max(6d,70))
      sSpace: 120,            // 植筋中心间距 s (mm)
      hMemPlant: 500,         // 基材混凝土厚度 h (mm)
      autoPlantLd: true,      // 自动采用计算所需植筋深度
      ldManual: 240,          // 手动输入设计植筋深度 ld (mm)
      backPlateW: 100,        // 贯通模式：背面锚板边长 (mm)
      backPlateT: 16,         // 贯通模式：背面锚板厚度 (mm)
      wetHole: false,         // 潮湿孔壁（ψw=1.15）
      highTemp: false,        // 长期温度>60℃（ψT=1.10）
      hasStirrup: true,       // 边缘存在约束箍筋（降低 αspt）
      crackedPlant: false,    // 植筋按开裂混凝土计锥体（抗震时自动强制开裂）
      // 后锚固锚栓参数（JGJ 145-2013）
      anchorType: "chemical", // 'chemical' | 'undercut' | 'expansion'
      anchorGrade: "8.8",
      anchorDia: 20,
      nRowA: 2,
      nColA: 2,
      sx: 180,
      sy: 180,
      c1: 240,
      c2: 240,
      hef: 170,
      hMem: 350,
      cracked: true
    };
  }

  function calcEmbedAnchor(raw) {
    var p = Object.assign(defaultEmbedAnchorParams(raw && raw.codeConc), raw || {});
    var cc = CONC[p.conc] || CONC.C30;
    var seisKey = p.isSeismic ? (p.seismicGrade || "g3") : "none";
    var seis = SEISMIC_META[seisKey] || SEISMIC_META.none;
    var Nd = num(p.Nd, 20), Vd = Math.abs(num(p.Vd, 20)), Md = Math.abs(num(p.Md, 2.0));

    // ==================== 模式 A：植筋 (GB 50367-2013 §15.2 + JGJ 145-2013 多算法含弯剪拉耦合) ====================
    if (p.mode === "plant") {
      var algo = p.plantAlgo || "full";
      var algoLabels = {
        full: "充分利用强度 (GB 50367 满锚固)",
        area_red: "不充分利用·面积比折减 (粗筋/多植短锚)",
        force_cap: "按实际拉力浅埋验算 (JGJ 145 多破坏模式)",
        through: "穿孔贯通 + 背面锚板 (薄构件)"
      };
      var algoLabel = algoLabels[algo] || algoLabels.full;
      var rbP = REBAR[p.rebar] || REBAR.HRB400;
      var d = clamp(num(p.plantDia, 16), 8, 32);
      var d0 = d <= 25 ? (d + 4) : (d + 6); // JGJ 145 钻孔直径参考
      var As1 = Math.PI * d * d / 4;
      var nP = clamp(Math.round(num(p.nPlant, 4)), 1, 16);
      var AsProvTot = nP * As1;
      var cEdge = Math.max(20, num(p.cEdge, 120));
      var c1P = (raw && raw.c1Plant == null && raw.cEdge != null) ? cEdge : Math.max(20, num(p.c1Plant, 140));
      var cMinActP = Math.min(cEdge, c1P);
      var sSpace = Math.max(20, num(p.sSpace, 120));
      var hMemP = Math.max(80, num(p.hMemPlant, 500));
      var isTens = p.memberRole !== "comp";
      var gGrade = (p.glueGrade === "B") ? "B" : "A";
      var fbdBase = (GLUE_FBD[gGrade] && GLUE_FBD[gGrade][p.conc]) || GLUE_FBD.A.C30;
      // GB 50367 §15.2.4 强条：>C30 且快固型胶粘剂 fbd × 0.80
      var fastAdj = (p.fastGlue && cc.fcu > 30) ? 0.80 : 1.00;
      var fbd = fbdBase * fastAdj;

      // GB 50367 表15.2.3 防止混凝土劈裂影响系数 αspt ≥ 1.0（c/d, s/(2d), 有无约束箍筋）
      var cdRatio = cMinActP / d;
      var sdRatio = nP > 1 ? (sSpace / d) : 10;
      var minRatio = Math.min(cdRatio, sdRatio * 0.5);
      var alphaSpt;
      if (p.hasStirrup) {
        alphaSpt = minRatio >= 5.0 ? 1.00 : (minRatio >= 3.5 ? 1.10 : (minRatio >= 2.5 ? 1.25 : 1.40));
      } else {
        alphaSpt = minRatio >= 7.0 ? 1.00 : (minRatio >= 5.0 ? 1.15 : (minRatio >= 3.5 ? 1.30 : 1.50));
      }

      // GB 50367 式(15.2.3) 满强度基本锚固深度 ls = 0.2·αspt·d·fy / fbd
      var ls = 0.2 * alphaSpt * d * rbP.fy / fbd;

      // GB 50367 §15.2.5 修正系数 ψN = ψbr·ψw·ψT 与 ψae（位移延性/抗震/低强砼）
      var psiBr = p.isCantilever ? 1.50 : 1.00;
      var psiWet = p.wetHole ? 1.15 : 1.00;
      var psiTemp = p.highTemp ? 1.10 : 1.00;
      var psiN = psiBr * psiWet * psiTemp;
      var psiConc = cc.fcu < 30 ? 1.10 : 1.00;
      var psiAe = seis.psiAe * psiConc;

      // GB 50367 §15.3.1 / JGJ 145 构造最小锚固深度下限 lmin
      var lminRaw = isTens ? Math.max(0.3 * ls, 10 * d, 100) : Math.max(0.6 * ls, 10 * d, 100);
      var ldMinBase = Math.ceil((p.isCantilever ? (lminRaw * 1.5) : lminRaw) / 5) * 5;
      var ldMinSeisFull = p.isSeismic ? Math.max(seis.minLdMul * d, seis.minLdAbs, ldMinBase) : ldMinBase;
      var ldFullReq = Math.ceil(Math.max(ls * psiN * psiAe, ldMinSeisFull) / 10) * 10;

      // 群锚排列与弯矩 M 附加拉力分解（JGJ 145 §5.2.2 弹性平面假定）
      var nRowP = nP <= 3 ? 1 : (nP <= 8 ? 2 : (nP <= 12 ? 3 : 4));
      var nColP = Math.ceil(nP / nRowP);
      var zPlant = nRowP > 1 ? ((nRowP - 1) * sSpace) : Math.max(sSpace, 120);
      var NM_addP = Md > 1e-4 ? (Md * 1e3 / zPlant) : 0; // kN
      var NEdTot = 0, NEd1 = 0, tensStateP = "轴心受拉";
      if (nRowP === 1) {
        NEdTot = Nd >= 0 ? (Nd + NM_addP) : Math.max(0, NM_addP - 0.4 * Math.abs(Nd));
        NEd1 = NEdTot / Math.max(nP, 1);
        tensStateP = NEdTot <= 1e-4 ? "全截面受压" : (Md > 0.01 ? (Nd < 0 ? "单排压弯受拉" : "单排拉弯") : "轴心受拉");
      } else {
        var yMaxP = (nRowP - 1) * sSpace * 0.5;
        var sumY2P = 0;
        for (var rpi = 0; rpi < nRowP; rpi++) {
          var yri = (rpi - (nRowP - 1) * 0.5) * sSpace;
          sumY2P += nColP * yri * yri;
        }
        var nMinBoltP = Nd / nP - (Md * 1e3 * yMaxP) / Math.max(sumY2P, 1);
        if (nMinBoltP >= 0 && Nd >= 0) {
          NEd1 = Nd / nP + (Md * 1e3 * yMaxP) / Math.max(sumY2P, 1);
          NEdTot = Math.max(0, Nd);
          tensStateP = Md > 0.01 ? "拉弯(全截面受拉)" : "轴心受拉";
        } else {
          var nRowTensP = Nd >= 0 ? Math.max(0, Nd * 0.5 + NM_addP) : Math.max(0, NM_addP - 0.4 * Math.abs(Nd));
          NEdTot = nRowTensP;
          NEd1 = nRowTensP / Math.max(nColP, 1);
          tensStateP = nRowTensP > 1e-4 ? (Nd < 0 ? "压弯(受拉侧受拉)" : "大偏心拉弯") : "小偏心全压";
        }
      }
      var VEd1P = Vd / Math.max(nP, 1);

      var isCrP = !!p.isSeismic || !!p.crackedPlant;
      var kConeP = isCrP ? 7.2 : 10.1;
      var gammaRcNP = isCrP ? 1.8 : 1.5;
      var kEdgeP = isCrP ? 1.7 : 2.4;
      var gammaRcVP = isCrP ? 1.5 : 1.35;
      var eqNP = p.isSeismic ? seis.postEqN : 1.00;
      var eqVP = p.isSeismic ? seis.postEqV : 1.00;

      var NyieldBolt = rbP.fy * As1 / 1000; // 单根屈服拉力 kN
      var NRdSTot = nP * NyieldBolt * eqNP; // 群筋钢材受拉设计值 kN
      var VRdS1P = (0.50 * As1 * rbP.fy / 1000) * eqVP; // JGJ 145 §6.2.2 单根受剪
      var VRdSTotP = nP * VRdS1P;

      function calcBondCapTot(L) {
        return nP * (Math.PI * d * L * fbd / (0.8 * alphaSpt * psiN * psiAe)) / 1000;
      }
      function calcConeObj(L) {
        if (L <= 1) { return { NRkC: 0, NRdC: 0 }; }
        var NRkC0 = kConeP * Math.sqrt(cc.fcu) * Math.pow(L, 1.5) / 1000;
        var sCr = 3.0 * L, cCr = 1.5 * L;
        var Ac0 = sCr * sCr;
        var effW = Math.min(cEdge, cCr) + (nColP - 1) * Math.min(sSpace, sCr) + cCr;
        var effH = Math.min(c1P, cCr) + (nRowP - 1) * Math.min(sSpace, sCr) + cCr;
        var Ac = Math.min(effW * effH, nP * Ac0);
        var psiS = clamp(0.7 + 0.3 * (cMinActP / Math.max(cCr, 1)), 0.7, 1.0);
        var psiRe = L < 100 ? clamp(0.5 + L / 200, 0.5, 1.0) : 1.0;
        var psiEc = (Md > 0.01 && NEdTot > 0.1) ? clamp(1 / (1 + 2 * Math.min(Md * 1e3 / Math.max(NEdTot, 1), sCr) / sCr), 0.5, 1.0) : 1.0;
        var NRkC = NRkC0 * (Ac / Ac0) * psiS * psiRe * psiEc;
        return { NRkC: NRkC, NRdC: (NRkC / gammaRcNP) * eqNP };
      }
      function calcEdgeShearP(L) {
        var lf = Math.min(Math.max(L, 40), 8 * d);
        var aE = 0.1 * Math.pow(lf / Math.max(c1P, 1), 0.5);
        var bE = 0.1 * Math.pow(d / Math.max(c1P, 1), 0.2);
        var VRkC0 = kEdgeP * Math.pow(d, aE) * Math.pow(lf, bE) * Math.sqrt(cc.fcu) * Math.pow(c1P, 1.5) / 1000;
        var Ac0V = 4.5 * c1P * c1P;
        var hEffV = Math.min(hMemP, 1.5 * c1P);
        var bEffV = Math.min(cEdge, 1.5 * c1P) + (nColP - 1) * Math.min(sSpace, 3 * c1P) + 1.5 * c1P;
        var AcV = Math.min(bEffV * hEffV, nP * Ac0V);
        var psiSV = clamp(0.7 + 0.3 * (cEdge / (1.5 * c1P)), 0.7, 1.0);
        return ((VRkC0 * (AcV / Ac0V) * psiSV) / gammaRcVP) * eqVP;
      }

      // 不充分利用模式参数（面积比）
      var reqD = clamp(num(p.reqDia, 10), 6, 32);
      var reqN = clamp(Math.round(num(p.reqNum, nP)), 1, 20);
      var AsReqTot = reqN * Math.PI * reqD * reqD / 4;
      var areaRatioRaw = AsReqTot / Math.max(AsProvTot, 1e-4);
      var areaEnough = AsProvTot + 1e-3 >= AsReqTot;

      // 拉剪共同作用对浅埋/折减锚固深度的放大系数（Vd > 0 时 βV 挤占受拉份额）
      var etaVS_P = Vd > 1e-4 ? (VEd1P / Math.max(VRdS1P, 1e-4)) : 0;
      var shearAmpLd = 1.0;

      // 按 4 种算法求解有效应力比、折减 ls、需求锚固深度 ldReq
      var etaStress = 1.0, sigmaS = rbP.fy, lsEff = ls, ldCalc = ls * psiN * psiAe, ldMin = ldMinSeisFull, ldReq = ldFullReq, ldUsed = ldFullReq;
      var bpW = clamp(num(p.backPlateW, Math.max(4 * d, 80)), 40, 300);
      var bpT = clamp(num(p.backPlateT, Math.max(d, 12)), 8, 40);
      var AnBack = Math.max(100, bpW * bpW - Math.PI * d0 * d0 / 4);
      var AnBackReq = 4 * As1;
      var bpTMin = Math.max(d, 10);
      var sigBack = 0, limBack = 1.35 * cc.fc, throughPlateOk = true;

      if (algo === "area_red") {
        // 不充分利用时取面积比与实际弯拉应力比之大值，并计入拉剪耦合放大
        var forceRatioP = NEd1 / Math.max(NyieldBolt, 1e-4);
        etaStress = clamp(Math.max(areaRatioRaw, forceRatioP), 0.15, 1.00);
        var vEdge0 = calcEdgeShearP(Math.max(ldMinBase, ls * etaStress));
        var betaV0 = Vd > 1e-4 ? clamp(Vd / Math.max(vEdge0, 1e-4), 0, 0.92) : 0;
        var betaNAllow0 = Math.pow(Math.max(0.15, 1 - Math.pow(betaV0, 1.5)), 2 / 3);
        shearAmpLd = Vd > 1e-4 ? clamp(1 / betaNAllow0, 1.0, 1.65) : 1.0;
        sigmaS = rbP.fy * etaStress;
        lsEff = ls * etaStress;
        ldCalc = Math.min(ls * psiN * psiAe, lsEff * psiN * psiAe * shearAmpLd);
        ldMin = Math.max(ldMinBase, p.isSeismic ? Math.max(12 * d, 120) : ldMinBase);
        ldReq = Math.ceil(Math.max(ldCalc, ldMin) / 10) * 10;
        ldUsed = p.autoPlantLd !== false ? ldReq : Math.max(50, num(p.ldManual, ldReq));
      } else if (algo === "force_cap") {
        etaStress = clamp(NEd1 / Math.max(NyieldBolt, 1e-4), 0.10, 1.00);
        sigmaS = rbP.fy * etaStress;
        lsEff = ls * etaStress;
        ldMin = Math.max(ldMinBase, p.isSeismic ? Math.max(12 * d, 120) : ldMinBase);
        // 逐级反算同时满足承载力与拉剪耦合 βN^1.5 + βV^1.5 <= 1.0 的最小浅埋深度
        var targetL = ldMin;
        var capMaxL = Math.max(ldFullReq, ldMin + 400);
        for (var tryL = Math.ceil(ldMin / 10) * 10; tryL <= capMaxL; tryL += 10) {
          var bCapTry = calcBondCapTot(tryL);
          var cObjTry = calcConeObj(tryL);
          var vEdgeTry = calcEdgeShearP(tryL);
          var vPryTry = ((tryL < 60 ? 1.0 : 2.0) * cObjTry.NRkC / 1.5) * eqVP;
          var nGovTry = Math.min(bCapTry, cObjTry.NRdC);
          var vGovTry = Math.min(vEdgeTry, vPryTry);
          var bNTry = NEdTot / Math.max(nGovTry, 1e-4);
          var bVTry = Vd > 1e-4 ? (Vd / Math.max(vGovTry, 1e-4)) : 0;
          var combTry = Math.pow(bNTry, 1.5) + Math.pow(bVTry, 1.5);
          if (nGovTry + 1e-4 >= NEdTot && combTry <= 1.0 + 1e-4) {
            targetL = tryL;
            break;
          }
          targetL = tryL;
        }
        ldCalc = targetL;
        ldReq = Math.ceil(Math.max(targetL, ldMin) / 10) * 10;
        ldUsed = p.autoPlantLd !== false ? ldReq : Math.max(50, num(p.ldManual, ldReq));
      } else if (algo === "through") {
        etaStress = clamp(NEd1 / Math.max(NyieldBolt, 1e-4), 0.25, 1.00);
        sigmaS = rbP.fy * etaStress;
        lsEff = ls;
        ldCalc = hMemP;
        ldMin = 100;
        ldReq = hMemP;
        ldUsed = hMemP;
        var bondThrough1 = calcBondCapTot(Math.max(0, hMemP - 20)) / Math.max(nP, 1);
        var Nplate1 = Math.max(NEd1, Math.max(0, NyieldBolt - bondThrough1));
        sigBack = (Nplate1 * 1000) / AnBack;
        AnBackReq = Math.max(2.5 * As1, 4 * As1 * Math.max(0.5, etaStress));
        throughPlateOk = (AnBack >= AnBackReq - 1e-2) && (bpT >= bpTMin - 1e-2) && (sigBack <= limBack + 1e-4);
      } else {
        ldUsed = p.autoPlantLd !== false ? ldReq : Math.max(50, num(p.ldManual, ldReq));
      }

      // 各破坏模式承载力与拉剪复合汇总
      var NRdPTot = calcBondCapTot(algo === "through" ? Math.max(0, hMemP - 20) : ldUsed);
      var coneObj = calcConeObj(ldUsed);
      var NRdCTot = algo === "through" ? (nP * limBack * AnBack / 1000 + NRdPTot) : coneObj.NRdC;
      var VRdCP = calcEdgeShearP(ldUsed);
      var kPryP = ldUsed < 60 ? 1.0 : 2.0;
      var VRdCpP = algo === "through" ? (VRdCP * 1.5) : ((kPryP * coneObj.NRkC / 1.5) * eqVP);
      var VRdGovP = Math.min(VRdSTotP, VRdCP, VRdCpP);
      var NpullCap = NRdPTot / Math.max(nP, 1);
      var NRdGovTot = algo === "through"
        ? Math.min(NRdSTot, NRdPTot + nP * (limBack * AnBack / 1000))
        : (algo === "force_cap" ? Math.min(NRdSTot, NRdPTot, NRdCTot) : Math.min(NRdSTot, NRdPTot));
      var demandTot = algo === "area_red" ? Math.max(NEdTot, AsReqTot * rbP.fy / 1000) : (algo === "full" ? Math.max(NEdTot, NRdSTot) : NEdTot);
      var NtestRef = Math.min(0.90 * rbP.fyk * As1 / 1000, Math.max(1.15 * NEd1, 0.90 * rbP.fyk * As1 * etaStress / 1000));

      // 拉剪复合验算（JGJ 145 §6.3.1）
      var etaNS_P = NEd1 / Math.max(NyieldBolt * eqNP, 1e-4);
      var combSteelP = Math.pow(etaNS_P, 2) + Math.pow(etaVS_P, 2);
      var betaN_P = NEdTot / Math.max(NRdGovTot, 1e-4);
      var betaV_P = Vd > 1e-4 ? (Vd / Math.max(Math.min(VRdCP, VRdCpP), 1e-4)) : 0;
      var combConcP = Math.pow(betaN_P, 1.5) + Math.pow(betaV_P, 1.5);
      var combOkP = (combSteelP <= 1 + 1e-6) && (combConcP <= 1 + 1e-6) && (Vd <= VRdGovP + 1e-4);

      // 强条 & 构造尺寸核查（受剪时顺剪边距 c1 ≥ max(6d, 70)！）
      var concMinReq = p.isCantilever ? 25 : 20;
      var concOk = cc.fcu >= concMinReq;
      var glueReqA = (d > 22) || p.isCantilever || p.isSeismic;
      var glueOk = !glueReqA || gGrade === "A";
      var sMin = 5 * d;
      var cMin = p.isSeismic ? Math.max(5 * d, 60) : (5 * d);
      var c1MinP = Vd > 0.5 ? Math.max(cMin, 6 * d, 70) : cMin;
      var hMin = algo === "through" ? 100 : Math.max(100, ldUsed + 2 * d0);
      var backCover = algo === "through" ? 0 : (hMemP - ldUsed);
      var spOk = (nP === 1) || (sSpace >= sMin - 1e-3);
      var cOk = (cEdge >= cMin - 1e-3) && (c1P >= c1MinP - 1e-3);
      var hOk = hMemP >= hMin - 1e-3;
      var ldOk = algo === "through" ? (hMemP >= 100) : (ldUsed + 1e-3 >= ldReq);
      var capOk = algo === "full"
        ? (NpullCap >= 0.999 * NyieldBolt && NRdSTot + 1e-3 >= NEdTot)
        : (algo === "area_red" ? (areaEnough && NRdGovTot + 1e-3 >= demandTot) : (algo === "through" ? (throughPlateOk && NRdSTot + 1e-3 >= NEdTot) : (NRdGovTot + 1e-3 >= NEdTot)));

      var capCheckName = algo === "full"
        ? "粘结抗拔 ≥ 钢筋屈服 (全延性)"
        : (algo === "area_red"
          ? "折减锚固承载力 ≥ 需求"
          : (algo === "through" ? "背面锚板承压与尺寸 (GB50010 §8.3.3)" : "多破坏模式承载力 min(钢/胶/锥体)"));
      var capCheckVal = algo === "full"
        ? (fx(NpullCap, 1) + " kN/根")
        : (algo === "through" ? ("σb=" + fx(sigBack, 1) + " MPa · t=" + bpT) : ("NRd=" + fx(NRdGovTot, 1) + " kN"));
      var capCheckLim = algo === "full"
        ? ("≥" + fx(NyieldBolt, 1) + " kN/根")
        : (algo === "through" ? ("≤" + fx(limBack, 1) + " · An≥" + fx(AnBackReq, 0) + " · t≥" + bpTMin) : ("≥" + fx(demandTot, 1) + " kN (胶" + fx(NRdPTot, 0) + "/锥" + fx(NRdCTot, 0) + ")"));
      var capCheckRatio = algo === "full"
        ? (NyieldBolt / Math.max(NpullCap, 1e-4))
        : (algo === "through" ? Math.max(sigBack / Math.max(limBack, 1), AnBackReq / AnBack, bpTMin / bpT) : (demandTot / Math.max(NRdGovTot, 1e-4)));

      var checks = [
        { id: "ld",    name: algo === "through" ? "穿孔贯通深度 (全厚贯通)" : ("植筋锚固深度 ld ≥ ld,req (" + (algo === "full" ? "满强" : "折减") + ")"), val: ldUsed + " mm (" + fx(ldUsed / d, 1) + "d)", lim: algo === "through" ? ("贯通 h=" + hMemP + "mm (≥100)") : ("≥" + ldReq + " mm (" + fx(ldReq / d, 1) + "d)"), ratio: algo === "through" ? (100 / Math.max(hMemP, 1)) : (ldReq / Math.max(ldUsed, 1)), ok: ldOk },
        { id: "hmem",  name: algo === "through" ? "贯通构件厚度 h ≥ 100mm" : "基材厚度 h ≥ ld + 2d₀", val: hMemP + " mm" + (algo === "through" ? " (贯通)" : (" (余" + fx(backCover, 0) + ")")), lim: "≥" + hMin + " mm (d₀=" + d0 + ")", ratio: hMin / Math.max(hMemP, 1), ok: hOk },
        { id: "space", name: "间距 s / 顺剪边距 c1 / 垂剪边距 c2", val: "s=" + (nP > 1 ? sSpace : "—") + " · c1=" + c1P + " · c2=" + cEdge, lim: "s≥" + sMin + " · c1≥" + c1MinP + " · c2≥" + cMin, ratio: Math.max(nP > 1 ? (sMin / sSpace) : 0, c1MinP / c1P, cMin / cEdge), ok: spOk && cOk },
        { id: "glue",  name: "原砼强度与结构胶等级强条", val: p.conc + " / " + gGrade + "级胶" + (fastAdj < 1 ? "(快固×0.8)" : ""), lim: "≥C" + concMinReq + " / " + (glueReqA ? "须A级胶" : "A/B级"), ratio: (concOk && glueOk) ? 0.5 : 1.2, ok: concOk && glueOk },
        { id: "duct",  name: capCheckName, val: capCheckVal, lim: capCheckLim, ratio: capCheckRatio, ok: capOk },
        { id: "comb",  name: "弯拉剪复合 (βN^1.5+βV^1.5≤1)", val: fx(Math.max(combSteelP, combConcP), 3) + " (VRd=" + fx(VRdGovP, 0) + ")", lim: "≤1.000 · Vd=" + fx(Vd, 0) + "kN", ratio: Math.max(combSteelP, combConcP, Vd / Math.max(VRdGovP, 1e-4)), ok: combOkP }
      ];
      var fCount = checks.filter(function (ck) { return !ck.ok; }).length;
      var ok = fCount === 0;
      var advices = [];
      if (algo === "area_red" && !areaEnough) { advices.push("实配植筋面积 " + fx(AsProvTot, 0) + "mm² 小于计算所需面积 " + fx(AsReqTot, 0) + "mm²，无法折减，请加大直径或增加根数！"); }
      if ((algo === "area_red" || algo === "force_cap") && p.isSeismic) { advices.push("抗震提示：高烈度抗震塑性铰区主受力筋宜按“满强度”或“穿孔贯通+锚板”确保延性；当前浅埋折减仅宜用于非延性控制部位。"); }
      if (!combOkP) { advices.push("弯拉剪复合或受剪超限（βN^1.5+βV^1.5=" + fx(combConcP, 2) + "，边缘剪 VRd,c=" + fx(VRdCP, 1) + "kN，剪撬 VRd,cp=" + fx(VRdCpP, 1) + "kN），拉剪共同作用下请增大顺剪边距 c1、加深锚固 ld 或增加根数！"); }
      if (algo === "full" && !hOk) { advices.push("满强度植筋需 ld=" + ldReq + "mm，基材厚 h=" + hMemP + "mm 不足（易打穿）！可切换「不充分利用·面积比折减」（增根/加粗）或「穿孔贯通+背面锚板」解决。"); }
      else if (!hOk) { advices.push("基材混凝土厚度 h=" + hMemP + "mm 不足（应 ≥ ld+2d₀=" + hMin + "mm），建议增大配筋富余度缩短 ld 或改用「穿孔贯通+背面锚板」。"); }
      if (!ldOk) { advices.push("手动植筋深度 ld=" + ldUsed + "mm < 需求 " + ldReq + "mm，请加深钻孔或增加钢筋根数/直径。"); }
      if (!spOk || !cOk) { advices.push("间距或边距不足（受剪时顺剪边距须 c1≥max(6d,70)=" + c1MinP + "mm，垂剪 c2≥" + cMin + "mm，s≥" + sMin + "mm），请加大顺剪/垂剪边距。"); }
      if (!glueOk) { advices.push("强条提示：d>22mm、悬挑构件或抗震设防时必须选用 A 级结构胶！"); }
      if (!concOk) { advices.push("强条提示：原基材混凝土等级低于 C" + concMinReq + "，不符合植筋适用条件。"); }
      if (algo === "through" && !throughPlateOk) { advices.push("背面锚板面积或厚度不足（要求 An≥" + fx(AnBackReq, 0) + "mm²、t≥" + bpTMin + "mm、σb≤" + fx(limBack, 1) + "MPa），请加大背面锚板。"); }
      if (!capOk && (algo === "area_red" || algo === "force_cap")) { advices.push("浅埋承载力不足（NRd,p=" + fx(NRdPTot, 1) + "kN，群锚锥体 NRd,c=" + fx(NRdCTot, 1) + "kN，需求=" + fx(demandTot, 1) + "kN），请适当加深 ld 或放大间距/边距。"); }
      if (ok) {
        advices.push("植筋【" + algoLabel + "】（" + tensStateP + "，实配 " + nP + rbP.sym + d + (algo === "area_red" ? (" 代 " + reqN + rbP.sym + reqD + "，利用比 " + fx(etaStress, 2)) : "") + "）" + (algo === "through" ? ("全厚贯通 h=" + hMemP + "mm + 背面锚板 " + bpW + "×" + bpW + "×" + bpT + "mm") : ("设计深度 ld=" + ldUsed + "mm（" + fx(ldUsed / d, 1) + "d，满强需 " + ldFullReq + "mm）")) + "，弯拉剪复合与边距构造均满足规范。");
      }

      return {
        memberType: "embed_anchor", mode: "plant", plantAlgo: algo, algoLabel: algoLabel, params: p, cc: cc, rb: rbP, seis: seis,
        geom: { d: d, d0: d0, nP: nP, nRowP: nRowP, nColP: nColP, cEdge: cEdge, c1P: c1P, c1MinP: c1MinP, sSpace: sSpace, zPlant: zPlant, hMemP: hMemP, backCover: backCover, sMin: sMin, cMin: cMin, hMin: hMin, gGrade: gGrade, isTens: isTens, isCant: !!p.isCantilever, isSeismic: !!p.isSeismic, bpW: bpW, bpT: bpT, bpTMin: bpTMin, AnBack: AnBack, AnBackReq: AnBackReq },
        forces: { Nd: Nd, Vd: Vd, Md: Md, NM_addP: NM_addP, NEdTot: NEdTot, NEd1: NEd1, VEd1P: VEd1P, tensStateP: tensStateP },
        calc: { fbdBase: fbdBase, fastAdj: fastAdj, fbd: fbd, alphaSpt: alphaSpt, ls: ls, lsEff: lsEff, psiBr: psiBr, psiWet: psiWet, psiTemp: psiTemp, psiN: psiN, psiConc: psiConc, psiAe: psiAe, shearAmpLd: shearAmpLd, ldCalc: ldCalc, ldMinBase: ldMinBase, ldMinSeisFull: ldMinSeisFull, ldMin: ldMin, ldFullReq: ldFullReq, ldReq: ldReq, ldUsed: ldUsed, reqD: reqD, reqN: reqN, AsReqTot: AsReqTot, AsProvTot: AsProvTot, etaStress: etaStress, sigmaS: sigmaS, NyieldBolt: NyieldBolt, NRdSTot: NRdSTot, NRdPTot: NRdPTot, NRdCTot: NRdCTot, NRdGovTot: NRdGovTot, VRdSTotP: VRdSTotP, VRdCP: VRdCP, VRdCpP: VRdCpP, VRdGovP: VRdGovP, combSteelP: combSteelP, combConcP: combConcP, betaN_P: betaN_P, betaV_P: betaV_P, NpullCap: NpullCap, NEdTot: NEdTot, NEd1: NEd1, demandTot: demandTot, NtestRef: NtestRef, sigBack: sigBack, limBack: limBack, glueReqA: glueReqA, concMinReq: concMinReq },
        checks: checks, failCount: fCount, ok: ok, advices: advices
      };
    }

    // ==================== 模式 B：后锚固锚栓 (JGJ 145-2013 §5.2 弯拉剪分配 & 抗震剪撬) ====================
    if (p.mode === "post") {
      var ag = ANCHOR_GRADES[p.anchorGrade] || ANCHOR_GRADES["5.8"];
      var sp = ANCHOR_SPECS[Number(p.anchorDia)] || ANCHOR_SPECS[16];
      var nRow = clamp(Math.round(num(p.nRowA, 2)), 1, 4);
      var nCol = clamp(Math.round(num(p.nColA, 2)), 1, 4);
      var nTot = nRow * nCol;
      var sx = Math.max(30, num(p.sx, 180)), sy = Math.max(30, num(p.sy, 180));
      var c1 = Math.max(30, num(p.c1, 240)), c2 = Math.max(30, num(p.c2, 240));
      var hef = Math.max(40, num(p.hef, sp.hefRec));
      var hMem = Math.max(80, num(p.hMem, 350));
      var isCr = p.cracked !== false || !!p.isSeismic; // 抗震区强制按开裂混凝土考虑
      var eqN = p.isSeismic ? seis.postEqN : 1.00;
      var eqV = p.isSeismic ? seis.postEqV : 1.00;

      // JGJ 145 §5.2.2 群锚弯矩与轴力弹性平面内力分配
      var armY = nRow > 1 ? ((nRow - 1) * sy) : Math.max(c1 * 0.5, 80);
      var NM_add = Md > 1e-4 ? (Md * 1e3 / armY) : 0; // 弯矩产生附加拉力分量 kN
      var nPullGroup = 0, NEdMaxBolt = 0, tensState = "轴心受拉";
      if (nRow === 1) {
        nPullGroup = Nd >= 0 ? (Nd + NM_add) : Math.max(0, NM_add - 0.5 * Math.abs(Nd));
        NEdMaxBolt = nPullGroup / Math.max(nCol, 1);
        tensState = nPullGroup <= 1e-4 ? "全截面受压" : (Md > 0.01 ? "单排偏心受拉" : "轴心受拉");
      } else {
        var yMaxA = (nRow - 1) * sy * 0.5;
        var sumY2A = 0;
        for (var rai = 0; rai < nRow; rai++) {
          var yai = (rai - (nRow - 1) * 0.5) * sy;
          sumY2A += nCol * yai * yai;
        }
        var nMinA = Nd / nTot - (Md * 1e3 * yMaxA) / Math.max(sumY2A, 1);
        if (nMinA >= 0 && Nd >= 0) {
          NEdMaxBolt = Nd / nTot + (Md * 1e3 * yMaxA) / Math.max(sumY2A, 1);
          nPullGroup = Nd;
          tensState = Md > 0.01 ? "拉弯(全截面受拉)" : "轴心受拉";
        } else {
          nPullGroup = Nd >= 0 ? Math.max(0, Nd * 0.5 + NM_add) : Math.max(0, NM_add - 0.5 * Math.abs(Nd));
          NEdMaxBolt = nPullGroup / Math.max(nCol, 1);
          tensState = nPullGroup > 1e-4 ? (Nd < 0 ? "压弯(顶排受拉)" : "大偏心拉弯(底排受压)") : "小偏心全压";
        }
      }
      var VEdBolt = Vd / Math.max(nTot, 1);

      // 1. 钢材承载力（含抗震折减）
      var NRdS = (ag.NRdSMul * ag.fuk * sp.As / 1000) * eqN;
      var VRdS = (ag.VRdSMul * ag.fuk * sp.As / 1000) * eqV;
      var etaNS = NEdMaxBolt / Math.max(NRdS, 1e-4);
      var etaVS = VEdBolt / Math.max(VRdS, 1e-4);

      // 2. 混凝土锥体受拉破坏
      var k1 = isCr ? 7.2 : 10.1;
      if (p.anchorType === "undercut") { k1 = isCr ? 7.7 : 11.0; }
      if (p.anchorType === "expansion") { k1 = isCr ? 6.8 : 9.6; }
      var gammaRcN = isCr ? 1.8 : 1.5;
      var NRkC0 = k1 * Math.sqrt(cc.fcu) * Math.pow(hef, 1.5) / 1000;
      var sCrN = 3.0 * hef, cCrN = 1.5 * hef;
      var Ac0N = sCrN * sCrN;
      var effW = Math.min(c2, cCrN) + (nCol - 1) * Math.min(sx, sCrN) + cCrN;
      var effH = Math.min(c1, cCrN) + (nRow - 1) * Math.min(sy, sCrN) + cCrN;
      var AcN = Math.min(effW * effH, nTot * Ac0N);
      var cMinAct = Math.min(c1, c2);
      var psiSN = clamp(0.7 + 0.3 * (cMinAct / cCrN), 0.7, 1.0);
      var psiReN = hef < 100 ? clamp(0.5 + hef / 200, 0.5, 1.0) : 1.0;
      var psiEcN = (Md > 0.01 && nPullGroup > 0.1) ? clamp(1 / (1 + 2 * Math.min(Md * 1e3 / Math.max(nPullGroup, 1), sCrN) / sCrN), 0.5, 1.0) : 1.0;
      var NRkC = NRkC0 * (AcN / Ac0N) * psiSN * psiReN * psiEcN;
      var NRdC = (NRkC / gammaRcN) * eqN;
      var etaNC = nPullGroup / Math.max(NRdC, 1e-4);

      // 3. 混凝土边缘受剪破坏
      var kEdge = isCr ? 1.7 : 2.4;
      var gammaRcV = isCr ? 1.5 : 1.35;
      var dNom = sp.d;
      var lf = Math.min(hef, 8 * dNom);
      var alphaEdge = 0.1 * Math.pow(lf / Math.max(c1, 1), 0.5);
      var betaEdge = 0.1 * Math.pow(dNom / Math.max(c1, 1), 0.2);
      var VRkC0 = kEdge * Math.pow(dNom, alphaEdge) * Math.pow(lf, betaEdge) * Math.sqrt(cc.fcu) * Math.pow(c1, 1.5) / 1000;
      var Ac0V = 4.5 * c1 * c1;
      var hEffV = Math.min(hMem, 1.5 * c1);
      var bEffV = Math.min(c2, 1.5 * c1) + (nCol - 1) * Math.min(sx, 3 * c1) + 1.5 * c1;
      var AcV = Math.min(bEffV * hEffV, nTot * Ac0V);
      var psiSV = clamp(0.7 + 0.3 * (c2 / (1.5 * c1)), 0.7, 1.0);
      var VRdC = ((VRkC0 * (AcV / Ac0V) * psiSV) / gammaRcV) * eqV;
      var etaVC = Vd / Math.max(VRdC, 1e-4);

      // 4. 混凝土剪撬破坏（Pry-out，JGJ 145 §6.2.4）
      var kPry = hef < 60 ? 1.0 : 2.0;
      var gammaRcp = 1.5;
      var VRdCp = ((kPry * NRkC) / gammaRcp) * eqV;
      var etaVcp = Vd / Math.max(VRdCp, 1e-4);

      // 5. 拉剪复合 + 最小构造尺寸（受剪时考虑顺剪边距对拉剪耦合的控制）
      var etaNRd = Math.max(etaNS, etaNC);
      var etaVRd = Math.max(etaVS, etaVC, etaVcp);
      var combSteel = Math.pow(etaNS, 2) + Math.pow(etaVS, 2);
      var combConc = Math.pow(etaNRd, 1.5) + Math.pow(etaVRd, 1.5);
      var sMinAct = Math.min(nCol > 1 ? sx : 999, nRow > 1 ? sy : 999);
      var hMinPost = Math.max(100, Math.ceil(1.5 * hef));
      var c1MinPost = Vd > 0.5 ? Math.max(sp.cMin, 6 * sp.d) : sp.cMin;
      var detailOk = (sMinAct >= sp.sMin - 1e-3) && (c2 >= sp.cMin - 1e-3) && (c1 >= c1MinPost - 1e-3) && (hMem >= hMinPost);

      var checks = [
        { id: "n-steel", name: "单锚钢材抗拉 NEd ≤ NRd,s",    val: fx(NEdMaxBolt, 1) + " kN", lim: fx(NRdS, 1) + " kN", ratio: etaNS, ok: etaNS <= 1 + 1e-6 },
        { id: "v-steel", name: "单锚钢材抗剪 VEd ≤ VRd,s",    val: fx(VEdBolt, 1) + " kN",    lim: fx(VRdS, 1) + " kN", ratio: etaVS, ok: etaVS <= 1 + 1e-6 },
        { id: "n-conc",  name: "混凝土锥体受拉 NRd,c",        val: fx(nPullGroup, 1) + " kN", lim: fx(NRdC, 1) + " kN", ratio: etaNC, ok: etaNC <= 1 + 1e-6 },
        { id: "v-conc",  name: "边缘受剪 VRd,c / 剪撬 VRd,cp", val: fx(Vd, 1) + " kN",         lim: fx(Math.min(VRdC, VRdCp), 1) + " kN", ratio: Math.max(etaVC, etaVcp), ok: etaVC <= 1 + 1e-6 && etaVcp <= 1 + 1e-6 },
        { id: "comb",    name: "拉剪复合 (βN^1.5+βV^1.5≤1)", val: fx(Math.max(combSteel, combConc), 3), lim: "≤1.000", ratio: Math.max(combSteel, combConc), ok: combSteel <= 1 + 1e-6 && combConc <= 1 + 1e-6 },
        { id: "detail",  name: "间距/顺剪边距 c1/基材厚",      val: "h=" + hMem + " c1=" + c1 + " c2=" + c2, lim: "h≥" + hMinPost + " s≥" + sp.sMin + " c1≥" + c1MinPost, ratio: Math.max(hMinPost / hMem, sp.sMin / Math.max(sMinAct, 1), c1MinPost / c1, sp.cMin / c2), ok: detailOk }
      ];
      var fCount2 = checks.filter(function (ck) { return !ck.ok; }).length;
      var ok2 = fCount2 === 0;
      var advices2 = [];
      if (p.isSeismic && (NRdC < nTot * NRdS * 0.9 || Math.min(VRdC, VRdCp) < nTot * VRdS * 0.8)) {
        advices2.push("抗震延性提示（JGJ 145 §7.1.3）：混凝土破坏承载力低于群锚钢材屈服，建议加大 hef、边距 c1/c2 或提高砼等级。");
      }
      if (combConc > 1) { advices2.push("拉剪共同作用超限（βN=" + fx(etaNRd, 2) + "，βV=" + fx(etaVRd, 2) + "，复合=" + fx(combConc, 2) + "），建议同时加大顺剪边距 c1 与有效埋深 hef！"); }
      if (etaNC > 1) { advices2.push("混凝土锥体受拉不足，请加大有效锚固深度 hef 或间距/边距。"); }
      if (etaVC > 1 || etaVcp > 1) { advices2.push("混凝土边缘受剪或剪撬不足，请增大顺剪力边距 c1 或加深 hef。"); }
      if (!detailOk) { advices2.push("间距/顺剪边距（c1≥" + c1MinPost + "mm）或基材厚度未满足 JGJ 145 §8 最小构造要求。"); }
      if (ok2 && advices2.length === 0) { advices2.push("后锚固群锚（" + tensState + "，" + nTot + "×M" + sp.d + " " + ag.label + "，" + seis.label + "）全部验算通过。"); }

      return {
        memberType: "embed_anchor", mode: "post", params: p, cc: cc, ag: ag, sp: sp, seis: seis,
        geom: { nRow: nRow, nCol: nCol, nTot: nTot, sx: sx, sy: sy, c1: c1, c2: c2, c1MinPost: c1MinPost, hef: hef, hMem: hMem, hMinPost: hMinPost, isCr: isCr, isSeismic: !!p.isSeismic, d0: sp.d0, armY: armY },
        forces: { Nd: Nd, Vd: Vd, Md: Md, NM_add: NM_add, nPullGroup: nPullGroup, NEdMaxBolt: NEdMaxBolt, VEdBolt: VEdBolt, tensState: tensState },
        cap: { eqN: eqN, eqV: eqV, k1: k1, gammaRcN: gammaRcN, NRdS: NRdS, VRdS: VRdS, NRkC0: NRkC0, NRkC: NRkC, sCrN: sCrN, cCrN: cCrN, Ac0N: Ac0N, AcN: AcN, psiSN: psiSN, psiReN: psiReN, psiEcN: psiEcN, NRdC: NRdC, kEdge: kEdge, gammaRcV: gammaRcV, VRkC0: VRkC0, Ac0V: Ac0V, AcV: AcV, psiSV: psiSV, VRdC: VRdC, kPry: kPry, gammaRcp: gammaRcp, VRdCp: VRdCp, combSteel: combSteel, combConc: combConc, etaNS: etaNS, etaVS: etaVS, etaNC: etaNC, etaVC: etaVC, etaVcp: etaVcp },
        checks: checks, failCount: fCount2, ok: ok2, advices: advices2
      };
    }

    // ==================== 模式 C：受力预埋件 (GB 50010-2010 §9.7.1~§9.7.4 弯剪拉完整版) ====================
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var spMat = STEEL_PLATE[p.plateGrade] || STEEL_PLATE.Q235;
    var nRows = clamp(Math.round(num(p.nRows, 2)), 2, 4);
    var nCols = clamp(Math.round(num(p.nCols, 2)), 2, 6);
    var nBars = nRows * nCols;
    var dE = clamp(num(p.barDia, 20), 8, 25);
    var tp = clamp(num(p.tp, 20), 6, 40);
    var plateW = Math.max(100, num(p.plateW, 260));
    var plateH = Math.max(100, num(p.plateH, 260));
    var zDist = Math.max(40, num(p.zDist, 160));
    var colDist = Math.max(40, num(p.colDist, 160));
    var edgeDist = Math.max(20, num(p.edgeDist, 100)); // 垂剪边距 c
    var edgeC1 = (raw && raw.edgeC1 == null && raw.edgeDist != null) ? edgeDist : Math.max(20, num(p.edgeC1, 140)); // 顺剪边距 c1
    var fy = rb.fyEmb;

    var AsProv = nBars * Math.PI * dE * dE / 4;
    var alphaR = nRows === 2 ? 1.0 : (nRows === 3 ? 0.90 : 0.85);
    var alphaV = Math.min(0.70, (4.0 - 0.08 * dE) * cc.fc / fy);
    var alphaB = p.preventBend ? 1.0 : clamp(0.6 + 0.25 * tp / dE, 0.6, 1.0);
    var isTension = Nd >= 0;
    var hasShear = Vd > 0.5;
    var As1E = 0, As2E = 0, AsV_part = 0, AsN_part = 0, AsM1_part = 0, AsM2_part = 0, eqDesc1 = "", eqDesc2 = "";
    var Nn = Math.abs(Nd) * 1000, Vn = Vd * 1000, Mn = Md * 1e6;
    var NM_row = Md > 1e-4 ? (Md * 1e3 / zDist) : 0; // 弯矩产生外排附加拉力 kN
    var Ncomp_kN = 0, N_row_max = 0, loadCaseDesc = "";

    if (isTension) {
      AsV_part = Vn / (alphaR * alphaV * fy);
      AsN_part = Nn / (0.8 * alphaB * fy);
      AsM1_part = Mn / (1.3 * alphaR * alphaB * fy * zDist);
      AsM2_part = Math.max(0, (Mn - 0.4 * Nn * zDist) / (0.8 * alphaR * alphaB * fy * zDist));
      As1E = AsV_part + AsN_part + AsM1_part;
      As2E = AsN_part + AsM2_part;
      N_row_max = Nd / nRows + NM_row;
      loadCaseDesc = (Md > 0.01 && hasShear) ? "拉弯剪复合" : (Md > 0.01 ? "拉弯受力" : (hasShear ? "拉剪复合" : "纯拉"));
      eqDesc1 = "As ≥ V/(αr·αv·fy) + N/(0.8·αb·fy) + M/(1.3·αr·αb·fy·z)";
      eqDesc2 = "As ≥ N/(0.8·αb·fy) + max(0,M-0.4Nz)/(0.8·αr·αb·fy·z)";
    } else {
      var Ncomp = Math.min(Nn, 0.5 * cc.fc * plateW * plateH);
      Ncomp_kN = Ncomp / 1000;
      var mTerm = Math.max(0, Mn - 0.4 * Ncomp * zDist);
      AsV_part = Math.max(0, (Vn - 0.3 * Ncomp) / (alphaR * alphaV * fy));
      AsN_part = 0;
      AsM1_part = mTerm / (1.3 * alphaR * alphaB * fy * zDist);
      AsM2_part = mTerm / (0.8 * alphaR * alphaB * fy * zDist);
      As1E = AsV_part + AsM1_part;
      As2E = AsM2_part;
      N_row_max = Math.max(0, NM_row - 0.4 * Ncomp_kN);
      loadCaseDesc = N_row_max > 1e-4 ? "压弯剪(外排受拉)" : (hasShear ? "压剪(全截面受压)" : "纯压");
      eqDesc1 = "As ≥ max(0,V-0.3Nc)/(αr·αv·fy) + max(0,M-0.4Ncz)/(1.3·αr·αb·fy·z)";
      eqDesc2 = "As ≥ max(0,M-0.4Ncz)/(0.8·αr·αb·fy·z)";
    }
    var hasTensBar = N_row_max > 1e-4;
    var N_bar_max = N_row_max / Math.max(nCols, 1);
    var V_bar_e = Vd / Math.max(nBars, 1);

    // GB 50010 §9.7.2: 抗震设计时预埋件锚筋面积按 1/γRE 放大
    var seisAmp = p.isSeismic ? (1 / seis.gammaRE) : 1.0;
    var AsReq = Math.max(As1E, As2E) * seisAmp;
    var tpMinD = 0.6 * dE;
    var bSpaceE = colDist / Math.max(nCols - 1, 1);
    var b1SpaceE = zDist / Math.max(nRows - 1, 1);
    var tpMinB = (hasTensBar || Md > 0.01) ? (Math.max(bSpaceE, b1SpaceE) / 8) : tpMinD;
    var tpMin = Math.max(tpMinD, tpMinB);

    // GB 50010 §9.7.4：受拉/弯拉直锚筋按 §8.3.1 取 la；纯剪/纯压无拉取 ≥15d
    var laBase = rb.alphaAnc * (rb.fy / cc.ft) * dE;
    var laMin = hasTensBar
      ? Math.max(15 * dE, Math.ceil(laBase * (p.isSeismic ? 1.15 : 1.0) / 10) * 10)
      : (15 * dE);

    // GB 50010 §9.7.4 顺剪边距 c1 ≥ max(6d, 70) / 垂剪边距 c ≥ max(3d, 45) / 排距 b1 ≥ max(6d, 70) / 锚板边距 ≥ max(2d, 20)
    var cMinE = Math.max(3 * dE, 45);
    var c1MinE = hasShear ? Math.max(6 * dE, 70) : cMinE;
    var bMinE = cMinE;
    var b1MinE = hasShear ? Math.max(6 * dE, 70) : cMinE;
    var ePlateMinReq = Math.max(2 * dE, 20);
    var ePlateAct = Math.min((plateW - colDist) * 0.5, (plateH - zDist) * 0.5);

    var barEdgeOk = (edgeDist >= cMinE - 1e-3) && (edgeC1 >= c1MinE - 1e-3);
    var spacingPlateOk = (bSpaceE >= bMinE - 1e-3) && (b1SpaceE >= b1MinE - 1e-3) && (!hasShear || (bSpaceE <= 300 + 1e-3 && b1SpaceE <= 300 + 1e-3)) && (ePlateAct >= ePlateMinReq - 1e-3);
    var tpOk = tp + 1e-4 >= tpMin;
    var asOk = AsProv + 1e-2 >= AsReq;
    var compOk = isTension || (Nn <= 0.5 * cc.fc * plateW * plateH);

    var checksE = [
      { id: "as",   name: "直锚筋总面积 As (" + loadCaseDesc + ")", val: fx(AsProv, 0) + " mm² (" + nBars + rb.sym + dE + ")", lim: "≥" + fx(AsReq, 0) + " mm²", ratio: AsReq / Math.max(AsProv, 1), ok: asOk },
      { id: "tp",   name: "锚板厚度 t ≥ max(0.6d, b/8)", val: fx(tp, 0) + " mm", lim: "≥" + fx(tpMin, 1) + " mm", ratio: tpMin / Math.max(tp, 1), ok: tpOk },
      { id: "edge", name: "顺剪边距 c1 / 垂剪边距 c (§9.7.4)", val: "c1=" + fx(edgeC1, 0) + " · c=" + fx(edgeDist, 0), lim: "c1≥" + c1MinE + " · c≥" + cMinE + "mm", ratio: Math.max(c1MinE / edgeC1, cMinE / edgeDist), ok: barEdgeOk },
      { id: "sp",   name: "排距 b1 / 间距 b / 板边距 (§9.7.4)", val: "b1=" + fx(b1SpaceE, 0) + " · 板边=" + fx(ePlateAct, 0), lim: "b1≥" + b1MinE + "(≤300) · 板边≥" + ePlateMinReq, ratio: Math.max(b1MinE / Math.max(b1SpaceE, 1), bMinE / Math.max(bSpaceE, 1), ePlateMinReq / Math.max(ePlateAct, 1)), ok: spacingPlateOk },
      { id: "comp", name: isTension ? "锚板弯曲系数 αb" : "锚板下混凝土局压 (≤0.5fcA)", val: isTension ? ("αb=" + fx(alphaB, 2)) : (fx(Nn / 1000, 1) + " kN"), lim: isTension ? "≤1.00" : (fx(0.5 * cc.fc * plateW * plateH / 1000, 1) + " kN"), ratio: isTension ? alphaB : (Nn / Math.max(0.5 * cc.fc * plateW * plateH, 1)), ok: compOk }
    ];
    var fE = checksE.filter(function (ck) { return !ck.ok; }).length;
    var advE = [];
    if (!asOk) { advE.push("直锚筋面积不足（" + loadCaseDesc + "，含弯矩附加项 As,M=" + fx(Math.max(AsM1_part, AsM2_part), 0) + "mm²、剪力项 As,V=" + fx(AsV_part, 0) + "mm²），请加大直径或增加锚筋排/根数。"); }
    if (!barEdgeOk) { advE.push("混凝土边距不满足 GB 50010 §9.7.4：有剪力时顺剪边距须 c1 ≥ max(6d,70)=" + c1MinE + "mm，垂剪边距 c ≥ max(3d,45)=" + cMinE + "mm！"); }
    if (!spacingPlateOk) { advE.push("锚筋排距或至锚板边距不满足 §9.7.4（顺剪排距 b1 ∈ [" + b1MinE + ",300]mm，锚筋至板边 ≥max(2d,20)=" + ePlateMinReq + "mm）。"); }
    if (!tpOk) { advE.push("锚板厚度 t=" + tp + "mm < " + fx(tpMin, 1) + "mm，请加厚锚板。"); }
    if (!compOk) { advE.push("压力超过锚板下混凝土承压限值 0.5fc·W·H，请加大锚板面积。"); }
    if (fE === 0) { advE.push("受力预埋件（" + loadCaseDesc + "，" + nBars + rb.sym + dE + "，外排最大拉力 " + fx(N_row_max, 1) + "kN，la≥" + laMin + "mm，c1≥" + c1MinE + "mm）满足 GB 50010 §9.7 全部要求。"); }

    return {
      memberType: "embed_anchor", mode: "embed", params: p, cc: cc, rb: rb, spMat: spMat, seis: seis,
      geom: { nRows: nRows, nCols: nCols, nBars: nBars, d: dE, tp: tp, plateW: plateW, plateH: plateH, zDist: zDist, colDist: colDist, bSpaceE: bSpaceE, b1SpaceE: b1SpaceE, edgeDist: edgeDist, edgeC1: edgeC1, cMinE: cMinE, c1MinE: c1MinE, bMinE: bMinE, b1MinE: b1MinE, ePlateAct: ePlateAct, ePlateMinReq: ePlateMinReq, laMin: laMin, tpMinD: tpMinD, tpMinB: tpMinB, tpMin: tpMin, isSeismic: !!p.isSeismic },
      forces: { Nd: Nd, Vd: Vd, Md: Md, isTension: isTension, hasShear: hasShear, hasTensBar: hasTensBar, NM_row: NM_row, Ncomp_kN: Ncomp_kN, N_row_max: N_row_max, N_bar_max: N_bar_max, V_bar_e: V_bar_e, loadCaseDesc: loadCaseDesc },
      calc: { fy: fy, alphaR: alphaR, alphaV: alphaV, alphaB: alphaB, seisAmp: seisAmp, AsV_part: AsV_part, AsN_part: AsN_part, AsM1_part: AsM1_part, AsM2_part: AsM2_part, As1: As1E, As2: As2E, AsReq: AsReq, AsProv: AsProv, eqDesc1: eqDesc1, eqDesc2: eqDesc2 },
      checks: checksE, failCount: fE, ok: fE === 0,
      advices: advE
    };
  }

  /* ==================== 2. 钢筋混凝土牛腿 (corbel, GB 50010 §9.3.10~9.3.13) ==================== */

  function defaultCorbelParams(codeConc) {
    return {
      codeConc: codeConc || "GB50010-2010",
      corbelType: "crane",    // 'crane' (β=0.65) | 'other' (β=0.80)
      conc: "C35",
      rebar: "HRB400",
      b: 400,                 // 牛腿宽度 mm
      h: 750,                 // 牛腿根部高度 mm
      h1: 350,                // 牛腿外缘高度 mm（≥max(h/3, 200)）
      cProj: 420,             // 牛腿外挑水平长度 c (mm)
      colH: 500,              // 上/下柱截面高度 hc (mm，用于锚固长度图示)
      c: 35,                  // 保护层厚度 mm
      a0: 220,                // 设计标称剪跨距 a0 (mm)
      installDev: 20,         // 安装偏差 Δ (GB 50010 §9.3.10 = 20mm)
      bPad: 300,              // 垫板顺挑方向长度 mm
      aPad: 350,              // 垫板宽度 mm
      Fvk: 320,               // 竖向力标准值 kN
      Fhk: 60,                // 水平拉力标准值 kN
      Fv: 430,                // 竖向力设计值 kN
      Fh: 80,                 // 水平拉力设计值 kN
      autoBar: true,
      barDia: 16,
      barNum: 4,
      useBent: true,          // 配置斜弯钢筋（弯起钢筋，a/h0 ≥ 0.3 时规范宜设）
      bentDia: 16,
      bentNum: 2,
      stirDia: 10,
      stirSp: 100
    };
  }

  function calcCorbel(raw) {
    var p = Object.assign(defaultCorbelParams(raw && raw.codeConc), raw || {});
    var cc = CONC[p.conc] || CONC.C35;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var b = Math.max(200, num(p.b, 400));
    var h = Math.max(250, num(p.h, 750));
    var h1 = Math.max(150, Math.min(h, num(p.h1, 350)));
    var cProj = Math.max(150, num(p.cProj, 420));
    var colH = Math.max(120, num(p.colH, 500));
    var cCov = clamp(num(p.c, 35), 20, 60);
    var bPad = Math.max(100, num(p.bPad, 300));
    var aPad = Math.min(b, Math.max(100, num(p.aPad, 350)));
    var beta = p.corbelType === "crane" ? 0.65 : 0.80;
    var Fvk = Math.max(0, num(p.Fvk, 320));
    var Fhk = Math.max(0, num(p.Fhk, 60));
    var Fv = Math.max(0, num(p.Fv, 430));
    var Fh = Math.max(0, num(p.Fh, 80));

    // GB 50010 §9.3.10 物理斜边倾角与计算限值（α > 45° 时 h0 取 45°）
    var alphaRadRaw = Math.atan(Math.max(0, h - h1) / Math.max(cProj, 1));
    var alphaDegRaw = alphaRadRaw * 180 / Math.PI;
    var alphaCapped = alphaDegRaw > 45;
    var alphaDegEff = Math.min(45, alphaDegRaw);
    var tanAlphaEff = Math.tan(alphaDegEff * Math.PI / 180);

    // 标称剪跨与安装偏差 Δ = 20mm（落入下柱截面内时取 0）
    var a0 = num(p.a0, 220);
    var installDev = Math.max(0, num(p.installDev, 20));
    var aRaw = Math.max(0, a0 + installDev);

    // 2 次迭代使单排纵筋形心 as = c + d/2 与实配直径完全自洽
    var dEst = clamp(num(p.barDia, 16), 12, 28);
    var barD = dEst, barN = clamp(Math.round(num(p.barNum, 4)), 4, 16);
    var asTop, h0, aCalc, ah0, fvkRatio, kBeta, FvkCapDiag, diagOk, A_q, B_q, C_q, h0Req, hReq, h0CapMax, needIncreaseH1OrC;
    var AsFv, AsFh, rhoMinV, rhoMaxV, AsMinV, AsMaxV, AsNeedV, AsNeed;
    fvkRatio = Fvk > 1e-6 ? (Fhk / Fvk) : 0;
    kBeta = beta * Math.max(0.1, 1 - 0.5 * fvkRatio);
    rhoMinV = Math.max(0.0020, 0.45 * cc.ft / rb.fy);
    rhoMaxV = 0.0060; // GB 50010 §9.3.12: 不宜大于 0.60%

    for (var it = 0; it < 2; it++) {
      asTop = cCov + dEst * 0.5;
      h0 = Math.max(150, (h1 - asTop) + cProj * tanAlphaEff);
      aCalc = Math.max(aRaw, 0.3 * h0); // §9.3.11: a < 0.3h0 时取 0.3h0
      ah0 = aRaw / Math.max(h0, 1);

      // 1. 核心：斜裂缝宽度控制截面尺寸（GB 50010-2010 §9.3.10-1）
      // Fvk <= β·(1 - 0.5·Fhk/Fvk)·b·h0·ftk / (0.5 + a/h0)
      FvkCapDiag = (kBeta * b * h0 * cc.ftk) / (0.5 + ah0) / 1000;
      diagOk = Fvk <= FvkCapDiag + 1e-4;
      A_q = kBeta * b * cc.ftk;
      B_q = -0.5 * Fvk * 1000;
      C_q = -aRaw * Fvk * 1000;
      h0Req = A_q > 1 ? ((-B_q + Math.sqrt(Math.max(0, B_q * B_q - 4 * A_q * C_q))) / (2 * A_q)) : 0;
      hReq = h0Req + asTop;
      h0CapMax = Math.max(150, (h1 - asTop) + cProj);
      needIncreaseH1OrC = h0Req > h0CapMax + 1e-3;

      // 4. 顶部纵向受拉主筋（§9.3.11 & §9.3.12）
      AsFv = (Fv * 1000 * aCalc) / (0.85 * rb.fy * h0);
      AsFh = (1.2 * Fh * 1000) / rb.fy;
      AsMinV = rhoMinV * b * h0;
      AsMaxV = rhoMaxV * b * h0;
      AsNeedV = Math.max(AsFv, AsMinV);
      AsNeed = AsNeedV + AsFh;

      barD = dEst;
      barN = clamp(Math.round(num(p.barNum, 4)), 4, 16);
      if (p.autoBar !== false) {
        var dias = [12, 14, 16, 18, 20, 22, 25, 28];
        var best = null;
        for (var i = 0; i < dias.length; i++) {
          var di = dias[i];
          var a1 = Math.PI * di * di / 4;
          var nReq = Math.max(4, Math.ceil(AsNeed / a1 - 1e-9));
          if (nReq > 6) { continue; }
          var area = nReq * a1;
          if (!best || area < best.area) { best = { d: di, n: nReq, area: area }; }
        }
        if (!best) {
          for (var j = 0; j < dias.length; j++) {
            var dj = dias[j];
            var a1j = Math.PI * dj * dj / 4;
            var nReqj = Math.max(4, Math.ceil(AsNeed / a1j - 1e-9));
            if (nReqj > 12) { continue; }
            var areaj = nReqj * a1j;
            if (!best || areaj < best.area) { best = { d: dj, n: nReqj, area: areaj }; }
          }
        }
        if (best) { barD = best.d; barN = best.n; }
      }
      if (barD === dEst) { break; }
      dEst = barD;
    }

    // 2. 牛腿顶面局部承压（§9.3.10-2）
    var Al = aPad * bPad;
    var AlReq = (Fvk * 1000) / Math.max(0.75 * cc.fc, 1);
    var sigBear = Fvk * 1000 / Math.max(Al, 1);
    var limBear = 0.75 * cc.fc;
    var bearOk = sigBear <= limBear + 1e-6;

    // 3. 几何限值（a ≤ h0；h1 ≥ max(h/3, 200)）
    var h1Min = Math.max(200, h / 3);
    var geomOk = (aRaw <= h0 + 1e-3) && (h1 >= h1Min - 1e-3);

    var AsProv = barN * Math.PI * barD * barD / 4;
    var rebarOk = (AsProv + 1e-2 >= AsNeed) && (barN >= 4) && (barD >= 12);
    var rhoVActual = AsFv / (b * h0);
    var rhoVDesign = AsNeedV / (b * h0);
    var rhoVOk = (rhoVDesign >= rhoMinV - 1e-6) && (rhoVActual <= rhoMaxV + 1e-6);

    // 锚固长度与上柱锚固核查（GB 50010 §8.3.1 & §9.3.4 & §9.3.12）
    var laReq = Math.ceil(Math.max(rb.alphaAnc * (rb.fy / cc.ft) * barD, 20 * barD) / 10) * 10;
    var laHorizMin = Math.ceil(0.4 * laReq / 5) * 5;
    var hook15d = 15 * barD;
    var colAvail = colH - cCov;
    var anchorMode = colAvail >= laReq ? "straight" : (colAvail >= laHorizMin ? "bent90" : "insufficient");
    var anchorOk = anchorMode !== "insufficient";

    // 5. 3号弯起钢筋（斜弯钢筋，GB 50010 §9.3.12 & §9.3.13 & 图9.3.10）
    var bentRecommended = ah0 >= 0.30 - 1e-4;
    var bentUsed = !!p.useBent;
    var bentD = clamp(num(p.bentDia, 16), 12, 25);
    var bentN = clamp(Math.round(num(p.bentNum, 2)), 2, 6);
    var AsBentNeed = bentRecommended ? Math.max(0.5 * AsNeedV, 2 * Math.PI * 12 * 12 / 4) : 0;
    if (p.autoBar !== false && bentUsed && bentRecommended) {
      var bDias = [12, 14, 16, 18, 20, 22];
      for (var bi = 0; bi < bDias.length; bi++) {
        var arB = 2 * Math.PI * bDias[bi] * bDias[bi] / 4;
        if (arB >= AsBentNeed) { bentD = bDias[bi]; bentN = 2; break; }
      }
    }
    var AsBentProv = bentUsed ? (bentN * Math.PI * bentD * bentD / 4) : 0;

    // 集中荷载作用点 P(aRaw, 0) → 斜边下端点 Q(0, h) 连线长 l
    var lStrut = Math.sqrt(Math.pow(aRaw, 2) + Math.pow(h, 2));
    var bentBottomMode = alphaDegRaw < 15 ? "rect_outer" : "slope_parallel";
    var thetaBentDeg = (alphaDegRaw >= 30 || alphaDegRaw < 15) ? 45 : 60;
    var thetaRad = thetaBentDeg * Math.PI / 180;
    var tanTheta = Math.tan(thetaRad);
    var yBentTopMm = asTop + barD + 15;
    var xBendForS = function (sVal) {
      var frac = lStrut > 1e-4 ? (sVal / lStrut) : 0;
      var xk = aRaw * (1 - frac);
      var yk = h * frac;
      return xk - (yk - yBentTopMm) / tanTheta;
    };
    var sMin = lStrut / 6, sMax = lStrut / 2;
    var xBendAtMin = xBendForS(sMin), xBendAtMax = xBendForS(sMax);
    var xBendLo = Math.min(xBendAtMin, xBendAtMax);
    var xBendHi = Math.max(xBendAtMin, xBendAtMax);
    var xBendTarget = xBendForS(lStrut / 3);
    var xBend1 = xBendTarget;
    if (xBend1 < 20 && xBendHi >= 20) { xBend1 = Math.min(Math.max(20, xBendTarget), xBendHi); }
    xBend1 = clamp(xBend1, Math.max(-colH * 0.35, xBendLo), Math.min(Math.max(20, cProj - cCov - 40), xBendHi));

    // 精确求所选起弯点下与 PQ 连线的交点 K 及比值 sCross/l
    var denomCross = aRaw * tanTheta + h;
    var uCross = denomCross > 1e-4 ? ((aRaw - xBend1) * tanTheta + yBentTopMm) / denomCross : 0.33;
    var xK = aRaw * (1 - uCross);
    var yK = h * uCross;
    var sCross = Math.sqrt(Math.pow(aRaw - xK, 2) + Math.pow(yK, 2));
    var sCrossRatio = lStrut > 1e-4 ? (sCross / lStrut) : 0;
    var crossZoneOk = (sCrossRatio >= 1 / 6 - 1e-3) && (sCrossRatio <= 0.5 + 1e-3);

    // 实际物理斜边单位切向量 (ux, uy: 指向左下) 与内法向量 (nx, ny: 指向左上)
    var dxS = -cProj, dyS = h - h1;
    var lenS = Math.max(1, Math.sqrt(dxS * dxS + dyS * dyS));
    var ux = dxS / lenS, uy = dyS / lenS;
    var nx = -uy, ny = ux;
    var covBentIn = cCov + barD + 18;
    var xOuterLimit = cProj - covBentIn;
    var xS0B = cProj + nx * covBentIn;
    var yS0B = h1 + ny * covBentIn;
    var cosT = Math.cos(thetaRad), sinT = Math.sin(thetaRad);
    var xB2, yB2, viaOuterVert = false, xOuterTurnB = xOuterLimit, yOuterTurnB = yBentTopMm;
    var lowerBendAngle, lowerTurn2Angle = 180;

    if (bentBottomMode === "slope_parallel") {
      var denomN = cosT * nx + sinT * ny;
      var tHit = Math.abs(denomN) > 1e-4 ? -((xBend1 - xS0B) * nx + (yBentTopMm - yS0B) * ny) / denomN : 100;
      xB2 = xBend1 + tHit * cosT;
      yB2 = yBentTopMm + tHit * sinT;
      if (xB2 > xOuterLimit) {
        // 越过外竖边时先遇外竖边内偏移，再竖直下折至斜边内偏移（两道弯均为钝角）
        viaOuterVert = true;
        var tV = Math.max(0, (xOuterLimit - xBend1) / Math.max(cosT, 1e-4));
        xOuterTurnB = xOuterLimit;
        yOuterTurnB = yBentTopMm + tV * sinT;
        var tSlopeV = (xOuterLimit - xS0B) / ux;
        xB2 = xOuterLimit;
        yB2 = Math.max(yOuterTurnB + 12, yS0B + tSlopeV * uy);
        lowerBendAngle = 90 + thetaBentDeg; // 135° / 150°
        lowerTurn2Angle = 90 + alphaDegRaw;
      } else {
        lowerBendAngle = thetaBentDeg + alphaDegRaw;
      }
    } else {
      // 近矩形牛腿（α < 15°）：斜段弯至外竖边内偏移 → 135°竖直下折 → 90°沿底边水平伸入下柱 150mm
      var yBotLimit = h - covBentIn;
      var tOutR = (xOuterLimit - xBend1) / Math.max(cosT, 1e-4);
      var tBotR = (yBotLimit - yBentTopMm) / Math.max(sinT, 1e-4);
      if (tOutR <= tBotR) {
        viaOuterVert = true;
        xOuterTurnB = xOuterLimit;
        yOuterTurnB = yBentTopMm + tOutR * sinT;
        var tSlopeR = (xOuterLimit - xS0B) / ux;
        xB2 = xOuterLimit;
        yB2 = Math.min(yBotLimit, Math.max(yOuterTurnB + 12, yS0B + tSlopeR * uy));
        lowerBendAngle = 180 - (90 - thetaBentDeg); // 135°
        lowerTurn2Angle = 90 + alphaDegRaw;
      } else {
        xB2 = xBend1 + tBotR * cosT;
        yB2 = yBotLimit;
        lowerBendAngle = thetaBentDeg + alphaDegRaw;
      }
    }
    var upperBendAngle = 180 - thetaBentDeg;
    var bentExtMm = 150;
    var tColFaceB = (0 - xS0B) / ux;
    var xBentEnd = xS0B + (tColFaceB + bentExtMm) * ux;
    var yBentEnd = yS0B + (tColFaceB + bentExtMm) * uy;
    var bentGeom = {
      thetaBentDeg: thetaBentDeg,
      bentBottomMode: bentBottomMode,
      viaOuterVert: viaOuterVert,
      yBentTopMm: yBentTopMm,
      xBendLo: xBendLo,
      xBendHi: xBendHi,
      xBend1: xBend1,
      xK: xK,
      yK: yK,
      sCross: sCross,
      sCrossRatio: sCrossRatio,
      crossZoneOk: crossZoneOk,
      covBentIn: covBentIn,
      xOuterTurnB: xOuterTurnB,
      yOuterTurnB: yOuterTurnB,
      xB2: xB2,
      yB2: yB2,
      xBentEnd: xBentEnd,
      yBentEnd: yBentEnd,
      upperBendAngle: upperBendAngle,
      lowerBendAngle: lowerBendAngle,
      lowerTurn2Angle: lowerTurn2Angle,
      mandrelDiaMin: 4 * bentD
    };
    var bentOk = !bentRecommended || (bentUsed && AsBentProv + 1e-2 >= AsBentNeed);

    // 6. 上部 2h0/3 水平封闭箍筋（GB 50010 §9.3.13）
    var asStirNeedTotal = 0.5 * AsNeedV;
    var hZone = (2 / 3) * h0;
    var sD = clamp(num(p.stirDia, 10), 6, 12);
    var sSp = clamp(num(p.stirSp, 100), 60, 150);
    var nStir = Math.max(2, Math.floor(hZone / sSp) + 1);
    var AsStirProv = nStir * 2 * (Math.PI * sD * sD / 4);
    if (p.autoBar !== false && AsStirProv < asStirNeedTotal) {
      var sDias = [8, 10, 12];
      for (var si = 0; si < sDias.length; si++) {
        var ar2 = nStir * 2 * (Math.PI * sDias[si] * sDias[si] / 4);
        if (ar2 >= asStirNeedTotal) { sD = sDias[si]; AsStirProv = ar2; break; }
      }
    }
    var stirOk = AsStirProv + 1e-2 >= asStirNeedTotal;

    var ancLimTxt = anchorMode === "straight" ? ("≥la=" + laReq + "mm") : ("≥0.4la=" + laHorizMin + "mm+15d");
    var checks = [
      { id: "diag",   name: "斜裂缝控制截面 (GB50010 §9.3.10-1)", val: fx(Fvk, 1) + " kN", lim: "≤" + fx(FvkCapDiag, 1) + " kN (h≥" + fx(hReq, 0) + ")", ratio: Fvk / Math.max(FvkCapDiag, 1e-4), ok: diagOk },
      { id: "bear",   name: "顶面局部承压 (GB50010 §9.3.10-2)",   val: fx(sigBear, 2) + " MPa", lim: "≤" + fx(limBear, 2) + " MPa (0.75fc)", ratio: sigBear / Math.max(limBear, 1e-4), ok: bearOk },
      { id: "geom",   name: "短悬臂几何 (a≤h₀, h₁≥max(h/3,200))", val: "a=" + aRaw + ", h₁=" + h1, lim: "a≤" + fx(h0, 0) + ", h₁≥" + fx(h1Min, 0), ratio: Math.max(aRaw / Math.max(h0, 1), h1Min / Math.max(h1, 1)), ok: geomOk },
      { id: "rebar",  name: "顶部受拉主筋 As (≥4Φ12)",            val: barN + rb.sym + barD + " (" + fx(AsProv, 0) + ")", lim: "≥" + fx(AsNeed, 0) + " mm²", ratio: AsNeed / Math.max(AsProv, 1), ok: rebarOk },
      { id: "rho",    name: "竖向主筋配筋率 ρv ≤ 0.60%",           val: fx(rhoVDesign * 100, 3) + "%" + (AsFv < AsMinV ? " (按最小)" : ""), lim: fx(rhoMinV * 100, 2) + "%~" + fx(rhoMaxV * 100, 2) + "%", ratio: rhoVDesign / rhoMaxV, ok: rhoVOk },
      { id: "bent",   name: "3号弯起钢筋 (a/h₀=" + fx(ah0, 2) + ")", val: bentUsed ? (bentN + rb.sym + bentD + " (" + fx(AsBentProv, 0) + ")") : "未设", lim: bentRecommended ? ("建议≥" + fx(AsBentNeed, 0) + " mm²") : "构造可选", ratio: bentRecommended ? (AsBentNeed / Math.max(AsBentProv, 1)) : 0, ok: bentOk },
      { id: "stir",   name: "上部2h₀/3水平箍筋 ≥ 0.5As,v",        val: nStir + "道φ" + sD + "@" + sSp + " (" + fx(AsStirProv, 0) + ")", lim: "≥" + fx(asStirNeedTotal, 0) + " mm²", ratio: asStirNeedTotal / Math.max(AsStirProv, 1), ok: stirOk },
      { id: "anchor", name: "上柱锚固 (≥la 或 0.4la+15d)",        val: "hc-c=" + fx(colAvail, 0) + "mm (" + (anchorMode === "straight" ? "直锚" : (anchorMode === "bent90" ? "弯折锚" : "不足")) + ")", lim: ancLimTxt, ratio: (anchorMode === "straight" ? laReq : laHorizMin) / Math.max(colAvail, 1), ok: anchorOk }
    ];
    var failCount = checks.filter(function (ck) { return !ck.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!diagOk) {
      if (needIncreaseH1OrC) {
        advices.push("受 α≤45° 限值控制，当前外缘高与外挑下 h₀ 上限为 " + fx(h0CapMax, 0) + "mm（需 ≥" + fx(h0Req, 0) + "mm），单纯增高 h 无法满足！请增大 h₁、c、宽度 b 或提高混凝土等级。");
      } else {
        advices.push("斜裂缝控制截面不足！需加大牛腿根部高度至 h ≥ " + Math.ceil(hReq / 50) * 50 + "mm（或加宽 b / 提高砼等级）。");
      }
    }
    if (!rhoVOk) { advices.push("竖向受力筋配筋率 ρv=" + fx(rhoVActual * 100, 2) + "% 超出规范 0.60% 上限（§9.3.12），必须优先增大截面 b×h！"); }
    if (!bearOk) { advices.push("牛腿顶面局压超限，请加大支承垫板至面积 ≥" + fx(AlReq, 0) + " mm²。"); }
    if (!geomOk) { advices.push("请核查短悬臂条件 a=" + aRaw + "≤h₀=" + fx(h0, 0) + " 及外缘高度 h₁≥" + fx(h1Min, 0) + "mm。"); }
    if (!bentOk) { advices.push("剪跨比 a/h₀=" + fx(ah0, 2) + " ≥ 0.30，规范 §9.3.13 宜单独配置弯起钢筋（纵筋不得兼作弯起筋）并沿斜边伸入下柱 150mm。"); }
    if (bentUsed && !crossZoneOk) { advices.push("提示：当前几何下 3号弯起筋交点 sK/l=" + fx(sCrossRatio, 2) + " 未严格落入 [1/6, 1/2] 区间，建议微调外挑长 c 或剪跨 a₀。"); }
    if (!stirOk) { advices.push("上部 2h₀/3 水平封闭箍筋不足，请加密间距或加大箍筋直径。"); }
    if (!anchorOk) { advices.push("上柱有效锚固宽度 hc-c=" + fx(colAvail, 0) + "mm 小于 0.4la=" + laHorizMin + "mm（GB 50010 §9.3.12），应加大柱高 hc 或减小主筋直径增加根数。"); }
    if (ok) { advices.push("牛腿截面（h₀=" + fx(h0, 0) + "mm，α=" + fx(alphaDegEff, 1) + "°）、主筋 " + barN + rb.sym + barD + (bentUsed ? ("、3号弯起筋 " + bentN + rb.sym + bentD + "（交点 " + fx(sCrossRatio, 2) + "l，内弯角 " + fx(upperBendAngle, 0) + "°/" + fx(lowerBendAngle, 0) + "°）") : "") + "、水平箍筋与上柱锚固均满足 GB 50010 §9.3.10~9.3.13。"); }

    return {
      memberType: "corbel", params: p, cc: cc, rb: rb,
      geom: { b: b, h: h, h1: h1, h1Min: h1Min, cProj: cProj, colH: colH, colAvail: colAvail, cCov: cCov, asTop: asTop, alphaDegRaw: alphaDegRaw, alphaDegEff: alphaDegEff, alphaCapped: alphaCapped, h0: h0, h0CapMax: h0CapMax, needIncreaseH1OrC: needIncreaseH1OrC, a0: a0, installDev: installDev, aRaw: aRaw, aCalc: aCalc, ah0: ah0, bPad: bPad, aPad: aPad, Al: Al, AlReq: AlReq, beta: beta, lStrut: lStrut },
      forces: { Fvk: Fvk, Fhk: Fhk, Fv: Fv, Fh: Fh },
      calc: { FvkCapDiag: FvkCapDiag, h0Req: h0Req, hReq: hReq, sigBear: sigBear, limBear: limBear, AsFv: AsFv, AsFh: AsFh, AsMinV: AsMinV, AsMaxV: AsMaxV, AsNeedV: AsNeedV, AsNeed: AsNeed, AsProv: AsProv, rhoMinV: rhoMinV, rhoMaxV: rhoMaxV, rhoVActual: rhoVActual, rhoVDesign: rhoVDesign, barD: barD, barN: barN, laReq: laReq, laHorizMin: laHorizMin, hook15d: hook15d, anchorMode: anchorMode, anchorOk: anchorOk, bentRecommended: bentRecommended, bentUsed: bentUsed, bentD: bentD, bentN: bentN, AsBentNeed: AsBentNeed, AsBentProv: AsBentProv, bentGeom: bentGeom, sD: sD, sSp: sSp, nStir: nStir, hZone: hZone, asStirNeedTotal: asStirNeedTotal, AsStirProv: AsStirProv },
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  /* ==================== 3. 工程级双联 SVG 示意图 ==================== */

  function renderEmbedAnchorSVG(res, pal, viewMode) {
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var isLight = pal.bg === "#f7f9fe";
    var glueC = isLight ? "#0284c7" : "#38bdf8";
    var steelC = isLight ? "#475569" : "#94a3b8";
    var W1 = 480, H1 = 304, W2 = 326, H2 = 304;
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';

    if (res.mode === "plant") {
      var gp = res.geom, cp = res.calc, fp = res.forces;
      var isThru = res.plantAlgo === "through";
      var isRed = res.plantAlgo === "area_red" || res.plantAlgo === "force_cap";
      var momC = isLight ? "#b45309" : "#fbbf24";
      left += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">植筋锚固剖面 (' + gp.nP + res.rb.sym + gp.d + ' · ' + esc(fp.tensStateP) + ' · ' + esc(res.seis.label) + ')</text>';

      var xFace = 148, yTop = 58, yBot = 224;
      var hPx = clamp(gp.hMemP * 0.40, 140, 198);
      var ldPx = isThru ? hPx : clamp((cp.ldUsed / Math.max(gp.hMemP, 1)) * hPx, 50, hPx - 16);
      // 基材混凝土轮廓
      left += '<rect x="' + xFace + '" y="' + yTop + '" width="' + hPx.toFixed(1) + '" height="' + (yBot - yTop) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';

      // 边缘约束箍筋示意（hasStirrup 时绘制）
      if (res.params.hasStirrup) {
        left += '<rect x="' + (xFace + 10) + '" y="' + (yTop + 10) + '" width="' + (hPx - 20).toFixed(1) + '" height="' + (yBot - yTop - 20) + '" fill="none" stroke="' + compC + '" stroke-width="1.15" stroke-dasharray="4,3" rx="3"/>';
      }

      // 绘制 1 排或 2 排植筋，体现上边距 c2、排距 s、下侧顺剪边距 c1
      var showRows = gp.nRowP >= 2 ? 2 : 1;
      var yBars = showRows === 2 ? [108, 174] : [141];

      // 弯矩/压力存在时，在底侧界面绘出混凝土受压区阴影块
      if (fp.Md > 0.01 || fp.Nd < 0) {
        left += '<rect x="' + (xFace - 5) + '" y="' + (yBars[yBars.length - 1] + 6) + '" width="5" height="24" fill="' + compC + '" fill-opacity="0.72"/>';
      }

      // 浅埋或按拉力模式绘制混凝土锥体破坏参考线（1.5·ld）
      if (!isThru && isRed) {
        var coneR = Math.min(44, ldPx * 0.55);
        left += '<polygon points="' + (xFace + ldPx).toFixed(1) + ',' + yBars[0] + ' ' + xFace + ',' + Math.max(yTop, yBars[0] - coneR).toFixed(1) + ' ' + xFace + ',' + Math.min(yBot, yBars[yBars.length - 1] + coneR).toFixed(1) + ' ' + (xFace + ldPx).toFixed(1) + ',' + yBars[yBars.length - 1] + '" fill="' + loadC + '" fill-opacity="0.13" stroke="' + loadC + '" stroke-dasharray="3,2.5" stroke-width="1"/>';
      }

      for (var bi = 0; bi < yBars.length; bi++) {
        var yb = yBars[bi];
        left += '<rect x="' + xFace + '" y="' + (yb - 7.5) + '" width="' + ldPx.toFixed(1) + '" height="15" fill="' + glueC + '" fill-opacity="0.30" stroke="' + glueC + '" stroke-width="1"/>';
        var xBarEnd = isThru ? (xFace + hPx + 22) : (xFace + ldPx);
        left += '<line x1="98" y1="' + yb + '" x2="' + xBarEnd.toFixed(1) + '" y2="' + yb + '" stroke="' + rebarC + '" stroke-width="4.2"/>';
        if (isThru) {
          left += '<rect x="' + (xFace + hPx).toFixed(1) + '" y="' + (yb - 16) + '" width="10" height="32" fill="' + pal.accent + '" fill-opacity="0.78" stroke="' + pal.text + '" stroke-width="1"/>';
          left += '<rect x="' + (xFace + hPx + 10).toFixed(1) + '" y="' + (yb - 6) + '" width="8" height="12" fill="' + steelC + '" stroke="' + pal.text + '" stroke-width="0.9"/>';
        }
      }

      // 完整三向荷载绘制：轴力 N、剪力 V（向下指向 c1 边缘）、弯矩 M（弧形箭头）
      var yLoadMid = (yBars[0] + yBars[yBars.length - 1]) * 0.5;
      if (fp.Nd >= 0) {
        left += '<line x1="94" y1="' + yLoadMid + '" x2="46" y2="' + yLoadMid + '" stroke="' + loadC + '" stroke-width="2.2"/>';
        left += '<polygon points="42,' + yLoadMid + ' 52,' + (yLoadMid - 4) + ' 52,' + (yLoadMid + 4) + '" fill="' + loadC + '"/>';
      } else {
        left += '<line x1="44" y1="' + yLoadMid + '" x2="90" y2="' + yLoadMid + '" stroke="' + loadC + '" stroke-width="2.2"/>';
        left += '<polygon points="94,' + yLoadMid + ' 84,' + (yLoadMid - 4) + ' 84,' + (yLoadMid + 4) + '" fill="' + loadC + '"/>';
      }
      left += '<text x="58" y="' + (yLoadMid - 10) + '" text-anchor="middle" fill="' + loadC + '" font-size="10" font-weight="700">N=' + fx(fp.Nd, 0) + 'kN</text>';
      if (fp.Md > 0.01) {
        left += svgMomentArc(68, yBars[0] - 12, 16, momC, "M=" + fx(fp.Md, 1), 62, yBars[0] - 32);
      }
      if (fp.Vd > 0.01) {
        left += '<line x1="126" y1="' + (yBars[yBars.length - 1] + 8) + '" x2="126" y2="' + (yBot + 4) + '" stroke="' + pal.accent + '" stroke-width="2.1"/>';
        left += '<polygon points="126,' + (yBot + 8) + ' 122,' + (yBot - 2) + ' 130,' + (yBot - 2) + '" fill="' + pal.accent + '"/>';
        left += '<text x="90" y="' + (yBot - 2) + '" text-anchor="middle" fill="' + pal.accent + '" font-size="10" font-weight="700">V=' + fx(fp.Vd, 0) + 'kN</text>';
      }
      if (fp.NEdTot > 0.1) {
        left += '<text x="72" y="' + (yLoadMid + 16) + '" text-anchor="middle" fill="' + rebarC + '" font-size="10" font-weight="600">Nt=' + fx(fp.NEdTot, 0) + 'kN</text>';
      }

      // 剖面完整尺寸：ld / 余厚(或锚板厚) / 总厚 h / 垂剪边距 c2 / 排距 s / 顺剪边距 c1 / 钻孔 d0
      if (isThru) {
        left += svgDimH(xFace, xFace + hPx, yTop - 12, "全厚贯通 h=" + gp.hMemP + "mm", rebarC, yTop);
        left += '<text x="' + (xFace + hPx + 24).toFixed(1) + '" y="' + (yTop - 8) + '" fill="' + pal.accent + '" font-size="10" font-weight="600">锚板t=' + gp.bpT + '</text>';
      } else {
        left += svgDimH(xFace, xFace + ldPx, yTop - 12, "ld=" + cp.ldUsed + "mm (" + fx(cp.ldUsed / gp.d, 1) + "d)", rebarC, yTop);
        left += svgDimH(xFace + ldPx, xFace + hPx, yTop - 12, "余" + fx(gp.backCover, 0), compC, yTop);
      }
      left += svgDimH(xFace, xFace + hPx, yBot + 22, "基材总厚 h=" + gp.hMemP + " (≥" + gp.hMin + ")", pal.accent, yBot);
      var xRightDim = xFace + hPx + (isThru ? 26 : 14);
      left += svgDimV(yTop, yBars[0], xRightDim, "c2=" + gp.cEdge, compC, xFace + hPx, "right");
      if (showRows === 2) {
        left += svgDimV(yBars[0], yBars[1], xRightDim, "s=" + gp.sSpace, pal.accent, xFace + hPx, "right");
      }
      left += svgDimV(yBars[yBars.length - 1], yBot, xRightDim, "c1=" + gp.c1P, compC, xFace + hPx, "right");
      left += '<text x="' + (xFace + ldPx * 0.5).toFixed(1) + '" y="' + (yBars[yBars.length - 1] + 22) + '" text-anchor="middle" fill="' + glueC + '" font-size="10" font-weight="600">钻孔 d₀=' + gp.d0 + 'mm · ' + gp.gGrade + '级胶</text>';
      left += '<text x="' + (W1 * 0.5) + '" y="286" text-anchor="middle" fill="' + pal.dim + '" font-size="10">ls=' + fx(cp.ls, 0) + ' · 满强=' + cp.ldFullReq + ' · ΔNM=' + fx(fp.NM_addP, 0) + 'kN · βN^1.5+βV^1.5=' + fx(cp.combConcP, 2) + '</text>';

      // 右图：正面布置（完整顺剪边距 c1、垂剪边距 c2、剪力方向 V、孔位 d0/d 与间距 s）
      right += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">正面孔位与顺/垂剪边距 (c1 / c2 / s)</text>';
      var rx1 = 44, ry1 = 44, rw = 216, rh = 176;
      right += '<rect x="' + rx1 + '" y="' + ry1 + '" width="' + rw + '" height="' + rh + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
      right += '<rect x="' + (rx1 + 36) + '" y="' + (ry1 + 32) + '" width="' + (rw - 72) + '" height="' + (rh - 64) + '" fill="none" stroke="' + compC + '" stroke-width="0.9" stroke-dasharray="3,3" stroke-opacity="0.75"/>';

      var rGrid = gp.nRowP, cGrid = gp.nColP;
      var xMinP = rx1 + 56, xMaxP = rx1 + rw - 56;
      var yMinP = ry1 + 48, yMaxP = ry1 + rh - 54;
      var drawn = 0, firstPt = null, secondColPt = null, secondRowPt = null, lastPt = null;
      for (var rr = 0; rr < rGrid; rr++) {
        for (var cc2 = 0; cc2 < cGrid; cc2++) {
          if (drawn >= gp.nP) { break; }
          var px = cGrid > 1 ? (xMinP + cc2 * ((xMaxP - xMinP) / (cGrid - 1))) : (rx1 + rw * 0.5);
          var py = rGrid > 1 ? (yMinP + rr * ((yMaxP - yMinP) / (rGrid - 1))) : (ry1 + rh * 0.48);
          if (isThru) {
            right += '<rect x="' + (px - 14).toFixed(1) + '" y="' + (py - 14).toFixed(1) + '" width="28" height="28" fill="none" stroke="' + pal.accent + '" stroke-width="1" stroke-dasharray="2,2"/>';
          }
          right += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="9.5" fill="' + glueC + '" fill-opacity="0.22" stroke="' + glueC + '" stroke-width="1.6"/>';
          right += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="5.5" fill="' + rebarC + '"/>';
          if (!firstPt) { firstPt = [px, py]; }
          if (rr === 0 && cc2 === 1) { secondColPt = [px, py]; }
          if (rr === 1 && cc2 === 0) { secondRowPt = [px, py]; }
          lastPt = [px, py];
          drawn++;
        }
      }
      // 剪力方向箭头 V（指向下底边 c1）
      if (fp.Vd > 0.01) {
        var vxMid = rx1 + rw * 0.5;
        right += '<line x1="' + vxMid + '" y1="' + (lastPt[1] + 14).toFixed(1) + '" x2="' + vxMid + '" y2="' + (ry1 + rh - 10) + '" stroke="' + pal.accent + '" stroke-width="1.9"/>';
        right += '<polygon points="' + vxMid + ',' + (ry1 + rh - 4) + ' ' + (vxMid - 4) + ',' + (ry1 + rh - 13) + ' ' + (vxMid + 4) + ',' + (ry1 + rh - 13) + '" fill="' + pal.accent + '"/>';
        right += '<text x="' + (vxMid + 9) + '" y="' + (ry1 + rh - 12) + '" fill="' + pal.accent + '" font-size="10" font-weight="700">V</text>';
      }
      right += svgDimH(rx1, firstPt[0], ry1 + rh + 18, "c2=" + gp.cEdge, compC, firstPt[1]);
      if (secondColPt) {
        right += svgDimH(firstPt[0], secondColPt[0], ry1 - 10, "s=" + gp.sSpace + "(≥" + gp.sMin + ")", pal.accent, firstPt[1]);
      }
      if (secondRowPt) {
        right += svgDimV(firstPt[1], secondRowPt[1], rx1 + rw + 8, "s=" + gp.sSpace, pal.accent, secondRowPt[0], "right");
      }
      right += svgDimV(lastPt[1], ry1 + rh, rx1 + rw + 8, "c1=" + gp.c1P, compC, lastPt[0], "right");
      right += '<text x="' + (W2 * 0.5) + '" y="266" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="600">要求: c1≥' + gp.c1MinP + ' · c2≥' + gp.cMin + ' · s≥' + gp.sMin + 'mm</text>';
      right += '<text x="' + (W2 * 0.5) + '" y="286" text-anchor="middle" fill="' + pal.dim + '" font-size="10">NRd,p=' + fx(cp.NRdPTot, 0) + ' · VRd,c=' + fx(cp.VRdCP, 0) + 'kN · Ntest=' + fx(cp.NtestRef, 1) + 'kN</text>';
    } else if (res.mode === "post") {
      var g = res.geom, fp2 = res.forces;
      var momC2 = isLight ? "#b45309" : "#fbbf24";
      left += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">后锚固剖面 (M' + res.sp.d + ' · ' + esc(fp2.tensState) + ' · ' + esc(res.seis.label) + ')</text>';
      var xF = 148, yTopP = 56, yBotP = 224, wC = 186;
      var hefPx = clamp((g.hef / Math.max(g.hMem, 1)) * wC, 54, wC - 20);
      left += '<rect x="' + xF + '" y="' + yTopP + '" width="' + wC + '" height="' + (yBotP - yTopP) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
      // 钢锚板与底侧受压区示意
      left += '<rect x="' + (xF - 14) + '" y="82" width="14" height="106" fill="' + pal.accent + '" fill-opacity="0.72" stroke="' + pal.text + '" stroke-width="1"/>';
      if (fp2.Md > 0.01 || fp2.Nd < 0) {
        left += '<rect x="' + (xF - 4) + '" y="164" width="4" height="24" fill="' + compC + '" fill-opacity="0.82"/>';
      }
      // 混凝土受拉锥体破坏虚线 (1.5·hef)
      var yA1 = 104, yA2 = 166;
      left += '<polygon points="' + xF + ',' + Math.max(yTopP, yA1 - 36) + ' ' + (xF + hefPx).toFixed(1) + ',' + yA1 + ' ' + (xF + hefPx).toFixed(1) + ',' + yA2 + ' ' + xF + ',' + Math.min(yBotP, yA2 + 36) + '" fill="' + loadC + '" fill-opacity="0.14" stroke="' + loadC + '" stroke-dasharray="4,3" stroke-width="1.1"/>';
      [yA1, yA2].forEach(function (ya) {
        if (res.params.anchorType === "chemical") {
          left += '<rect x="' + xF + '" y="' + (ya - 6) + '" width="' + hefPx.toFixed(1) + '" height="12" fill="' + glueC + '" fill-opacity="0.28" stroke="' + glueC + '" stroke-width="0.9"/>';
        }
        left += '<line x1="' + (xF - 20) + '" y1="' + ya + '" x2="' + (xF + hefPx).toFixed(1) + '" y2="' + ya + '" stroke="' + rebarC + '" stroke-width="3.6"/>';
        if (res.params.anchorType === "undercut") {
          left += '<polygon points="' + (xF + hefPx - 12).toFixed(1) + ',' + (ya - 2) + ' ' + (xF + hefPx).toFixed(1) + ',' + (ya - 8) + ' ' + (xF + hefPx).toFixed(1) + ',' + (ya + 8) + ' ' + (xF + hefPx - 12).toFixed(1) + ',' + (ya + 2) + '" fill="' + rebarC + '"/>';
        } else if (res.params.anchorType === "expansion") {
          left += '<polygon points="' + (xF + hefPx - 10).toFixed(1) + ',' + (ya - 5) + ' ' + (xF + hefPx).toFixed(1) + ',' + (ya - 2) + ' ' + (xF + hefPx).toFixed(1) + ',' + (ya + 2) + ' ' + (xF + hefPx - 10).toFixed(1) + ',' + (ya + 5) + '" fill="' + loadC + '"/>';
        }
      });
      // 外荷载 N, V, M 完整矢量绘制
      if (fp2.Nd >= 0) {
        left += '<line x1="124" y1="135" x2="72" y2="135" stroke="' + loadC + '" stroke-width="2.2"/>';
        left += '<polygon points="68,135 78,131 78,139" fill="' + loadC + '"/>';
      } else {
        left += '<line x1="70" y1="135" x2="120" y2="135" stroke="' + loadC + '" stroke-width="2.2"/>';
        left += '<polygon points="124,135 114,131 114,139" fill="' + loadC + '"/>';
      }
      left += '<text x="82" y="125" text-anchor="middle" fill="' + loadC + '" font-size="10" font-weight="700">N=' + fx(fp2.Nd, 0) + 'kN</text>';
      if (fp2.Md > 0.01) {
        left += svgMomentArc(74, 88, 16, momC2, "M=" + fx(fp2.Md, 1), 66, 68);
      }
      left += '<line x1="141" y1="188" x2="141" y2="226" stroke="' + pal.accent + '" stroke-width="2.1"/>';
      left += '<polygon points="141,230 137,220 145,220" fill="' + pal.accent + '"/>';
      left += '<text x="96" y="218" text-anchor="middle" fill="' + pal.accent + '" font-size="10" font-weight="700">V=' + fx(fp2.Vd, 0) + 'kN</text>';
      left += '<text x="82" y="152" text-anchor="middle" fill="' + rebarC + '" font-size="10" font-weight="600">Nt=' + fx(fp2.nPullGroup, 0) + 'kN</text>';
      // 完整剖面标注：hef / 余厚 / h / 间距 sy / 顺剪边距 c1
      left += svgDimH(xF, xF + hefPx, yTopP - 12, "hef=" + g.hef + "mm", rebarC, yTopP);
      left += svgDimH(xF + hefPx, xF + wC, yTopP - 12, "余" + (g.hMem - g.hef), compC, yTopP);
      left += svgDimH(xF, xF + wC, yBotP + 22, "基材厚 h=" + g.hMem + " (≥" + g.hMinPost + ")", pal.accent, yBotP);
      left += svgDimV(yA1, yA2, xF + wC + 14, "sy=" + g.sy, pal.accent, xF + wC, "right");
      left += svgDimV(yA2, yBotP, xF + wC + 14, "c1=" + g.c1, compC, xF + wC, "right");
      left += '<text x="' + (W1 * 0.5) + '" y="286" text-anchor="middle" fill="' + pal.dim + '" font-size="10">钻孔 d₀=' + g.d0 + ' · ΔNM=' + fx(fp2.NM_add, 1) + 'kN · βN^1.5+βV^1.5=' + fx(res.cap.combConc, 2) + ' · αeq=' + fx(res.cap.eqN, 2) + '</text>';

      // 右图：正面群锚布置（混凝土外框 + 锚板内框 + 边距 c1/c2 + 剪力方向 V）
      right += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">群锚平面与混凝土边距 (' + g.nRow + '×' + g.nCol + '·M' + res.sp.d + ')</text>';
      var pcx = 34, pcy = 44, pcw = 224, pch = 180;
      right += '<rect x="' + pcx + '" y="' + pcy + '" width="' + pcw + '" height="' + pch + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
      var plX = pcx + 52, plY = pcy + 30, plW = 124, plH = 98;
      right += '<rect x="' + plX + '" y="' + plY + '" width="' + plW + '" height="' + plH + '" fill="' + pal.accent + '" fill-opacity="0.16" stroke="' + pal.accent + '" stroke-width="1.5"/>';
      var bXs = [], bYs = [];
      for (var c2i = 0; c2i < g.nCol; c2i++) { bXs.push(g.nCol > 1 ? (plX + 24 + c2i * ((plW - 48) / (g.nCol - 1))) : (plX + plW * 0.5)); }
      for (var r2i = 0; r2i < g.nRow; r2i++) { bYs.push(g.nRow > 1 ? (plY + 22 + r2i * ((plH - 44) / (g.nRow - 1))) : (plY + plH * 0.5)); }
      for (var r3 = 0; r3 < bYs.length; r3++) {
        for (var c3 = 0; c3 < bXs.length; c3++) {
          right += '<circle cx="' + bXs[c3].toFixed(1) + '" cy="' + bYs[r3].toFixed(1) + '" r="5.8" fill="' + rebarC + '"/>';
        }
      }
      right += '<line x1="' + (plX + plW * 0.5) + '" y1="' + (plY + plH + 4) + '" x2="' + (plX + plW * 0.5) + '" y2="' + (pcy + pch - 10) + '" stroke="' + pal.accent + '" stroke-width="2"/>';
      right += '<polygon points="' + (plX + plW * 0.5) + ',' + (pcy + pch - 4) + ' ' + (plX + plW * 0.5 - 4) + ',' + (pcy + pch - 13) + ' ' + (plX + plW * 0.5 + 4) + ',' + (pcy + pch - 13) + '" fill="' + pal.accent + '"/>';
      right += '<text x="' + (plX + plW * 0.5 + 10) + '" y="' + (pcy + pch - 14) + '" fill="' + pal.accent + '" font-size="10" font-weight="700">V</text>';
      if (g.nCol > 1) { right += svgDimH(bXs[0], bXs[bXs.length - 1], pcy - 10, "sx=" + g.sx, pal.accent, bYs[0]); }
      if (g.nRow > 1) { right += svgDimV(bYs[0], bYs[bYs.length - 1], pcx + pcw + 8, "sy=" + g.sy, pal.accent, bXs[bXs.length - 1], "right"); }
      right += svgDimH(pcx, bXs[0], pcy + pch + 18, "c2=" + g.c2, compC, bYs[bYs.length - 1]);
      right += svgDimV(bYs[bYs.length - 1], pcy + pch, pcx + pcw + 8, "c1=" + g.c1, compC, bXs[bXs.length - 1], "right");
      right += '<text x="' + (W2 * 0.5) + '" y="268" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="600">最小构造: c1≥' + g.c1MinPost + ' · c2≥' + res.sp.cMin + ' · s≥' + res.sp.sMin + 'mm</text>';
      right += '<text x="' + (W2 * 0.5) + '" y="288" text-anchor="middle" fill="' + pal.dim + '" font-size="10">NRd,c=' + fx(res.cap.NRdC, 1) + ' · VRd,cp=' + fx(res.cap.VRdCp, 1) + ' kN</text>';
    } else {
      var ge = res.geom, fe = res.forces;
      var momC3 = isLight ? "#b45309" : "#fbbf24";
      left += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">受力预埋件剖面 (' + esc(fe.loadCaseDesc) + ' · GB 50010 §9.7)</text>';
      var exF = 152, eyTop = 54, eyBot = 228, ewC = 208;
      left += '<rect x="' + exF + '" y="' + eyTop + '" width="' + ewC + '" height="' + (eyBot - eyTop) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
      // 锚板（标注厚 t）与弯压区混凝土受压示意
      var epTpx = 16;
      left += '<rect x="' + (exF - epTpx) + '" y="76" width="' + epTpx + '" height="130" fill="' + pal.accent + '" fill-opacity="0.78" stroke="' + pal.text + '" stroke-width="1"/>';
      if (fe.Md > 0.01 || !fe.isTension) {
        left += '<rect x="' + (exF - 4) + '" y="178" width="4" height="28" fill="' + compC + '" fill-opacity="0.85"/>';
      }
      var eY1 = 98, eY2 = 184;
      for (var ri = 0; ri < ge.nRows; ri++) {
        var ry = eY1 + ri * ((eY2 - eY1) / Math.max(ge.nRows - 1, 1));
        left += '<line x1="' + exF + '" y1="' + ry.toFixed(1) + '" x2="' + (exF + 148) + '" y2="' + ry.toFixed(1) + '" stroke="' + rebarC + '" stroke-width="3.4"/>';
        left += '<polygon points="' + exF + ',' + (ry - 5).toFixed(1) + ' ' + (exF + 6) + ',' + ry.toFixed(1) + ' ' + exF + ',' + (ry + 5).toFixed(1) + '" fill="' + loadC + '"/>';
      }
      // 完整三向荷载绘制：轴力 N、弯矩 M（弧形箭头）、剪力 V（向下指向顺剪边距 c1）
      if (fe.isTension) {
        left += '<line x1="128" y1="141" x2="78" y2="141" stroke="' + loadC + '" stroke-width="2.2"/>';
        left += '<polygon points="74,141 84,137 84,145" fill="' + loadC + '"/>';
      } else {
        left += '<line x1="76" y1="141" x2="124" y2="141" stroke="' + loadC + '" stroke-width="2.2"/>';
        left += '<polygon points="128,141 118,137 118,145" fill="' + loadC + '"/>';
      }
      left += '<text x="84" y="131" text-anchor="middle" fill="' + loadC + '" font-size="10" font-weight="700">N=' + fx(fe.Nd, 0) + 'kN</text>';
      if (fe.Md > 0.01) {
        left += svgMomentArc(74, 88, 16, momC3, "M=" + fx(fe.Md, 1), 66, 68);
      }
      if (fe.Vd > 0.01) {
        left += '<line x1="144" y1="206" x2="144" y2="236" stroke="' + pal.accent + '" stroke-width="2.1"/>';
        left += '<polygon points="144,240 140,230 148,230" fill="' + pal.accent + '"/>';
        left += '<text x="98" y="226" text-anchor="middle" fill="' + pal.accent + '" font-size="10" font-weight="700">V=' + fx(fe.Vd, 0) + 'kN</text>';
      }
      if (fe.N_row_max > 0.1) {
        left += '<text x="82" y="160" text-anchor="middle" fill="' + rebarC + '" font-size="10" font-weight="600">外排拉=' + fx(fe.N_row_max, 0) + 'kN</text>';
      }
      // 完整剖面尺寸：la / t / 垂剪上边距 c / 外排距 z / 顺剪下边距 c1
      left += svgDimH(exF, exF + 148, eyTop - 12, (fe.hasTensBar ? "受拉锚固 la≥" : "受剪/压锚固 ≥") + ge.laMin + "mm", rebarC, eyTop);
      left += svgDimH(exF - epTpx, exF, eyBot + 22, "t=" + ge.tp, pal.accent, 206);
      left += svgDimV(eyTop, eY1, exF + ewC + 14, "c=" + ge.edgeDist, compC, exF + ewC, "right");
      left += svgDimV(eY1, eY2, exF + ewC + 14, "z=" + ge.zDist, pal.accent, exF + 148, "right");
      left += svgDimV(eY2, eyBot, exF + ewC + 14, "c1=" + ge.edgeC1, compC, exF + ewC, "right");
      left += '<text x="' + (W1 * 0.5) + '" y="286" text-anchor="middle" fill="' + pal.dim + '" font-size="10">弯矩附加拉 M/z=' + fx(fe.NM_row, 1) + 'kN · t=' + ge.tp + 'mm(≥' + fx(ge.tpMin, 1) + ') · c1≥' + ge.c1MinE + 'mm</text>';

      // 右图：锚板平面（混凝土外框 + 锚板内框 + 剪力 V + 顺剪边距 c1、垂剪边距 c、跨距 b、外排距 z）
      right += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">锚板与顺/垂剪边距 (' + ge.plateW + '×' + ge.plateH + '×' + ge.tp + ')</text>';
      var ecx = 34, ecy = 44, ecw = 224, ech = 180;
      right += '<rect x="' + ecx + '" y="' + ecy + '" width="' + ecw + '" height="' + ech + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.6"/>';
      var epX = ecx + 44, epY = ecy + 30, epW = ecw - 88, epH = ech - 74;
      right += '<rect x="' + epX + '" y="' + epY + '" width="' + epW + '" height="' + epH + '" fill="' + pal.accent + '" fill-opacity="0.16" stroke="' + pal.accent + '" stroke-width="1.7"/>';
      var eXs = [], eYs = [];
      for (var ec = 0; ec < ge.nCols; ec++) { eXs.push(epX + 26 + ec * ((epW - 52) / Math.max(ge.nCols - 1, 1))); }
      for (var er = 0; er < ge.nRows; er++) { eYs.push(epY + 20 + er * ((epH - 40) / Math.max(ge.nRows - 1, 1))); }
      for (var er2 = 0; er2 < eYs.length; er2++) {
        for (var ec2 = 0; ec2 < eXs.length; ec2++) {
          right += '<circle cx="' + eXs[ec2].toFixed(1) + '" cy="' + eYs[er2].toFixed(1) + '" r="5.5" fill="' + rebarC + '"/>';
        }
      }
      if (fe.Vd > 0.01) {
        var evMid = epX + epW * 0.5;
        right += '<line x1="' + evMid + '" y1="' + (epY + epH + 4) + '" x2="' + evMid + '" y2="' + (ecy + ech - 10) + '" stroke="' + pal.accent + '" stroke-width="1.9"/>';
        right += '<polygon points="' + evMid + ',' + (ecy + ech - 4) + ' ' + (evMid - 4) + ',' + (ecy + ech - 13) + ' ' + (evMid + 4) + ',' + (ecy + ech - 13) + '" fill="' + pal.accent + '"/>';
        right += '<text x="' + (evMid + 9) + '" y="' + (ecy + ech - 12) + '" fill="' + pal.accent + '" font-size="10" font-weight="700">V</text>';
      }
      right += svgDimH(eXs[0], eXs[eXs.length - 1], ecy - 10, "b=" + ge.colDist, pal.accent, eYs[0]);
      right += svgDimH(ecx, eXs[0], ecy + ech + 18, "c=" + ge.edgeDist, compC, eYs[eYs.length - 1]);
      right += svgDimV(eYs[0], eYs[eYs.length - 1], ecx + ecw + 8, "z=" + ge.zDist, pal.accent, eXs[eXs.length - 1], "right");
      right += svgDimV(eYs[eYs.length - 1], ecy + ech, ecx + ecw + 8, "c1=" + ge.edgeC1, compC, eXs[eXs.length - 1], "right");
      right += '<text x="' + (W2 * 0.5) + '" y="268" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="600">实配 ' + ge.nBars + res.rb.sym + ge.d + ' · c1≥' + ge.c1MinE + ' · c≥' + ge.cMinE + ' · 板边≥' + ge.ePlateMinReq + '</text>';
      right += '<text x="' + (W2 * 0.5) + '" y="288" text-anchor="middle" fill="' + pal.dim + '" font-size="10">αr=' + fx(res.calc.alphaR, 2) + ' · αv=' + fx(res.calc.alphaV, 2) + ' · αb=' + fx(res.calc.alphaB, 2) + '</text>';
    }
    left += '</svg>'; right += '</svg>';
    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderCorbelSVG(res, pal, viewMode) {
    var g = res.geom, c = res.calc, bg = c.bentGeom;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var bentC = pal.bg === "#f7f9fe" ? "#d97706" : "#fbbf24";
    var colBarC = pal.bg === "#f7f9fe" ? "#64748b" : "#94a3b8";
    var W1 = 528, H1 = 342, W2 = 290, H2 = 342;

    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">牛腿构造与配筋详图 (GB 50010 图9.3.10 · α=' + fx(g.alphaDegRaw, 1) + '°' + (g.alphaCapped ? ' 计算限45°' : '') + ')</text>';

    // 比例尺与精确轮廓坐标（左侧预留 l/6、l/2、l 斜向嵌套尺寸空间）
    var sc = Math.min(122 / Math.max(g.h, 400), 146 / Math.max(g.cProj, 250));
    var xColL = 148, xColR = 220, yColTop = 44, yTop = 104, yColBot = 286;
    var cPx = g.cProj * sc;
    var hPx = g.h * sc;
    var h1Px = g.h1 * sc;
    var xOut = xColR + cPx;
    var yBotRoot = yTop + hPx;
    var yOutBot = yTop + h1Px;
    var aPx = g.aRaw <= 0 ? 0 : clamp(g.aRaw * sc, 18, Math.max(20, cPx - 14));
    var xLoad = xColR + aPx;
    var covPx = clamp(g.cCov * sc, 5, 10);

    // 柱身 + 牛腿外轮廓
    left += '<polygon points="' + xColL + ',' + yColTop + ' ' + xColR + ',' + yColTop + ' ' + xColR + ',' + yTop + ' ' + xOut.toFixed(1) + ',' + yTop + ' ' + xOut.toFixed(1) + ',' + yOutBot.toFixed(1) + ' ' + xColR + ',' + yBotRoot.toFixed(1) + ' ' + xColR + ',' + yColBot + ' ' + xColL + ',' + yColBot + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';

    // α > 45° 时画出 45° 计算截断参考线
    if (g.alphaCapped) {
      var y45 = yOutBot + cPx;
      left += '<line x1="' + xOut.toFixed(1) + '" y1="' + yOutBot.toFixed(1) + '" x2="' + xColR + '" y2="' + Math.min(y45, yBotRoot).toFixed(1) + '" stroke="' + pal.accent + '" stroke-dasharray="4,2" stroke-width="1"/>';
    }

    // 实际物理斜边单位切向量 (ux, uy: 指向左下) 与指向混凝土内部的单位法向量 (nx, ny: 指向左上)
    var dxS = xColR - xOut, dyS = yBotRoot - yOutBot;
    var lenS = Math.max(1, Math.sqrt(dxS * dxS + dyS * dyS));
    var ux = dxS / lenS, uy = dyS / lenS;
    var nx = -uy, ny = ux;

    // 上柱① / 下柱② 纵筋示意
    var xLeftBar = xColL + covPx;
    var xColRBar = xColR - covPx - 1;
    var yBarT = yTop + covPx;
    left += '<line x1="' + (xLeftBar + 3).toFixed(1) + '" y1="' + (yColTop + 4) + '" x2="' + (xLeftBar + 3).toFixed(1) + '" y2="' + (yColBot - 4) + '" stroke="' + colBarC + '" stroke-width="1.35" stroke-opacity="0.72"/>';
    left += '<line x1="' + xColRBar.toFixed(1) + '" y1="' + (yColTop + 4) + '" x2="' + xColRBar.toFixed(1) + '" y2="' + Math.min(yBotRoot - 12, yTop + hPx * 0.55).toFixed(1) + '" stroke="' + colBarC + '" stroke-width="1.35" stroke-opacity="0.72"/>';
    left += '<line x1="' + (xColRBar - 2).toFixed(1) + '" y1="' + (yBarT + 15).toFixed(1) + '" x2="' + (xColRBar - 2).toFixed(1) + '" y2="' + (yColBot - 4) + '" stroke="' + colBarC + '" stroke-width="1.35" stroke-opacity="0.72"/>';

    // 虚线 PQ（集中力作用点 P → 斜边下端点 Q，长度 l）
    left += '<line x1="' + xLoad.toFixed(1) + '" y1="' + yTop + '" x2="' + xColR + '" y2="' + yBotRoot.toFixed(1) + '" stroke="' + pal.dim + '" stroke-dasharray="3.5,2.5" stroke-width="1.05"/>';

    // 1. 顶部主受拉钢筋（红色，带真实弯弧圆角）：严格沿斜边内保护层伸入下柱 150mm
    var xRightBar = xOut - covPx;
    var xS0 = xOut + nx * covPx;
    var yS0 = yOutBot + ny * covPx;
    var tOuterTurn = Math.max(0, (xRightBar - xS0) / ux);
    var yOuterTurn = Math.max(yBarT + 10, yS0 + tOuterTurn * uy);
    var tColFace = Math.max(tOuterTurn, (xColR - xS0) / ux);
    var xColFacePt = xS0 + tColFace * ux;
    var yColFacePt = yS0 + tColFace * uy;
    var extMaxLen = Math.min((xColR - (xLeftBar + 7)) / Math.max(-ux, 0.1), (yColBot - 10 - yColFacePt) / Math.max(uy, 0.1));
    var extPx = Math.max(8, Math.min(clamp(150 * sc, 18, 36), extMaxLen));
    var tEnd = tColFace + extPx;
    var xMainEnd = xS0 + tEnd * ux;
    var yMainEnd = yS0 + tEnd * uy;
    var hook15dPx = Math.min(26, Math.max(16, c.hook15d * sc * 0.55));
    var xAncStart = c.anchorMode === "straight" ? Math.max(xLeftBar, xColR - Math.min(xColR - xLeftBar, Math.max(36, c.laReq * sc * 0.72))) : xLeftBar;
    var mainPts = c.anchorMode === "straight"
      ? [[xAncStart, yBarT], [xRightBar, yBarT], [xRightBar, yOuterTurn], [xMainEnd, yMainEnd]]
      : [[xLeftBar, yBarT + hook15dPx], [xLeftBar, yBarT], [xRightBar, yBarT], [xRightBar, yOuterTurn], [xMainEnd, yMainEnd]];
    left += '<path d="' + svgRoundedPath(mainPts, 5.5) + '" fill="none" stroke="' + rebarC + '" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>';

    // 2. 4号水平封闭箍筋（绿色，严格裁剪在斜边内保护层内，上部 2h0/3 范围）
    var yZoneBot = Math.min(yBotRoot - covPx - 4, yTop + (g.h0 * (2 / 3)) * sc);
    var stirPad = covPx + 3.5;
    var xSt0 = xOut + nx * stirPad;
    var ySt0 = yOutBot + ny * stirPad;
    var nDraw = Math.min(Math.max(c.nStir, 2), 6);
    var yStirStart = yBarT + 12;
    var yStirEnd = Math.max(yStirStart + 10, yZoneBot);
    for (var i = 0; i < nDraw; i++) {
      var sy = yStirStart + i * ((yStirEnd - yStirStart) / Math.max(nDraw - 1, 1));
      var xStirR = xRightBar - 3.5;
      if (sy > yOuterTurn - 2) {
        var tS = (sy - ySt0) / Math.max(uy, 1e-4);
        xStirR = Math.min(xStirR, xSt0 + tS * ux);
      }
      xStirR = Math.max(xColR + 4, xStirR);
      left += '<line x1="' + (xLeftBar + 3).toFixed(1) + '" y1="' + sy.toFixed(1) + '" x2="' + xStirR.toFixed(1) + '" y2="' + sy.toFixed(1) + '" stroke="' + compC + '" stroke-width="1.45"/>';
    }

    // 3. 3号弯起钢筋（橙黄线，严格按 GB 50010 §9.3.12~13 & 图9.3.10）：
    //    上柱锚固 → 顶部水平至 B1 → 钝角弯起（135°/120°）经交点 K(l/6~l/2) → B2 钝/直角顺斜边内侧向下伸入下柱 150mm 截断
    var xKpx = xColR + bg.xK * sc, yKpx = yTop + bg.yK * sc;
    if (c.bentUsed) {
      var yBentTPx = Math.min(yBarT + 6.5, yTop + bg.yBentTopMm * sc);
      if (yBentTPx < yBarT + 4.5) { yBentTPx = yBarT + 4.5; }
      var covBentPx = Math.min(15, Math.max(covPx + 4.2, bg.covBentIn * sc));
      var xS0B = xOut + nx * covBentPx;
      var yS0B = yOutBot + ny * covBentPx;
      var xOutLimPx = xOut - covBentPx;
      var thetaRad = bg.thetaBentDeg * Math.PI / 180;
      var cosT = Math.cos(thetaRad), sinT = Math.sin(thetaRad);
      var xB1px = clamp(xColR + bg.xBend1 * sc, xLeftBar + 8, Math.max(xLeftBar + 10, xOutLimPx - 14));
      var xB2px, yB2px, bentPts = [];
      var xBentAnc = c.anchorMode === "straight" ? Math.max(xLeftBar + 4, xAncStart + 2) : (xLeftBar + 4);
      if (c.anchorMode !== "straight") { bentPts.push([xBentAnc, Math.min(yBentTPx + hook15dPx * 0.85, yColBot - 16)]); }
      bentPts.push([xBentAnc, yBentTPx]);
      bentPts.push([xB1px, yBentTPx]);

      if (bg.bentBottomMode === "slope_parallel") {
        var denomB = cosT * nx + sinT * ny;
        var tHitB = Math.abs(denomB) > 1e-4 ? -((xB1px - xS0B) * nx + (yBentTPx - yS0B) * ny) / denomB : 20;
        xB2px = xB1px + tHitB * cosT;
        yB2px = yBentTPx + tHitB * sinT;
        if (xB2px > xOutLimPx) {
          var tVB = Math.max(0, (xOutLimPx - xB1px) / Math.max(cosT, 1e-4));
          var yOV = yBentTPx + tVB * sinT;
          var tSV = Math.max(0, (xOutLimPx - xS0B) / ux);
          xB2px = xOutLimPx;
          yB2px = Math.max(yOV + 6, yS0B + tSV * uy);
          bentPts.push([xOutLimPx, yOV]);
        }
        bentPts.push([xB2px, yB2px]);
      } else {
        var yBotLimPx = yBotRoot - covBentPx;
        var tOutR = (xOutLimPx - xB1px) / Math.max(cosT, 1e-4);
        var tBotR = (yBotLimPx - yBentTPx) / Math.max(sinT, 1e-4);
        if (tOutR <= tBotR) {
          var yOR = yBentTPx + Math.max(0, tOutR) * sinT;
          var tSR = Math.max(0, (xOutLimPx - xS0B) / ux);
          xB2px = xOutLimPx;
          yB2px = Math.min(yBotLimPx, Math.max(yOR + 6, yS0B + tSR * uy));
          bentPts.push([xOutLimPx, yOR]);
          bentPts.push([xB2px, yB2px]);
        } else {
          xB2px = xB1px + tBotR * cosT;
          yB2px = yBotLimPx;
          bentPts.push([xB2px, yB2px]);
        }
      }
      var tFaceB = Math.max(0, (xColR - xS0B) / ux);
      var xFB = xS0B + tFaceB * ux, yFB = yS0B + tFaceB * uy;
      var extMaxB = Math.min((xColR - (xLeftBar + 9)) / Math.max(-ux, 0.1), (yColBot - 12 - yFB) / Math.max(uy, 0.1));
      var extPxB = Math.max(8, Math.min(extPx - 2, extMaxB));
      var xBentEndPx = xS0B + (tFaceB + extPxB) * ux;
      var yBentEndPx = yS0B + (tFaceB + extPxB) * uy;
      // 保证 B2 点在斜边终点之前（不反向）
      if (xB2px > xBentEndPx + 2) { bentPts.push([xBentEndPx, yBentEndPx]); }
      left += '<path d="' + svgRoundedPath(bentPts, 6.5) + '" fill="none" stroke="' + bentC + '" stroke-width="2.35" stroke-linejoin="round" stroke-linecap="round"/>';
      // 在虚线 PQ 交点 K 处绘制高亮定位圆点
      left += '<circle cx="' + xKpx.toFixed(1) + '" cy="' + yKpx.toFixed(1) + '" r="3.2" fill="' + pal.bg + '" stroke="' + bentC + '" stroke-width="1.6"/>';
    }

    // 垫板与 Fv / Fh
    var padW = clamp(g.bPad * sc, 24, Math.min(44, cPx - 8));
    var xPadL = clamp(xLoad - padW * 0.5, xColR + 1, xOut - padW - 1);
    left += '<rect x="' + xPadL.toFixed(1) + '" y="' + (yTop - 7) + '" width="' + padW.toFixed(1) + '" height="7" fill="' + pal.accent + '"/>';
    left += '<line x1="' + xLoad.toFixed(1) + '" y1="42" x2="' + xLoad.toFixed(1) + '" y2="' + (yTop - 9) + '" stroke="' + loadC + '" stroke-width="2.3"/>';
    left += '<polygon points="' + xLoad.toFixed(1) + ',' + (yTop - 7) + ' ' + (xLoad - 4.5).toFixed(1) + ',' + (yTop - 16) + ' ' + (xLoad + 4.5).toFixed(1) + ',' + (yTop - 16) + '" fill="' + loadC + '"/>';
    left += '<text x="' + (xLoad + 7).toFixed(1) + '" y="54" fill="' + loadC + '" font-size="10" font-weight="700">Fv=' + fx(res.forces.Fv, 0) + 'kN</text>';
    left += '<line x1="' + (xPadL + padW).toFixed(1) + '" y1="' + (yTop - 3.5) + '" x2="' + (xOut + 28).toFixed(1) + '" y2="' + (yTop - 3.5) + '" stroke="' + pal.accent + '" stroke-width="1.8"/>';
    left += '<polygon points="' + (xOut + 30).toFixed(1) + ',' + (yTop - 3.5) + ' ' + (xOut + 22).toFixed(1) + ',' + (yTop - 7) + ' ' + (xOut + 22).toFixed(1) + ',' + yTop + '" fill="' + pal.accent + '"/>';
    left += '<text x="' + (xOut + 34).toFixed(1) + '" y="' + (yTop - 0.5) + '" fill="' + pal.accent + '" font-size="10" font-weight="700">Fh=' + fx(res.forces.Fh, 0) + '</text>';

    // 倾角 α 圆弧标注（仅斜牛腿绘制）
    if (g.alphaDegRaw > 3) {
      var rArc = 18;
      var ax2 = xColR + rArc * Math.cos(g.alphaDegRaw * Math.PI / 180);
      var ay2 = yBotRoot - rArc * Math.sin(g.alphaDegRaw * Math.PI / 180);
      left += '<line x1="' + xColR + '" y1="' + yBotRoot.toFixed(1) + '" x2="' + (xColR + 26) + '" y2="' + yBotRoot.toFixed(1) + '" stroke="' + pal.dim + '" stroke-width="0.7" stroke-dasharray="2,2"/>';
      left += '<path d="M' + (xColR + rArc) + ',' + yBotRoot.toFixed(1) + ' A' + rArc + ',' + rArc + ' 0 0,0 ' + ax2.toFixed(1) + ',' + ay2.toFixed(1) + '" fill="none" stroke="' + pal.dim + '" stroke-width="0.9"/>';
      left += '<text x="' + (xColR + 22) + '" y="' + (yBotRoot - 4).toFixed(1) + '" fill="' + pal.dim + '" font-size="10">α</text>';
    }

    // 规范斜标三层嵌套尺寸：l/6、l/2、l（严格平行 PQ 连线，向左上法向投射）
    var dxPQ = xColR - xLoad, dyPQ = yBotRoot - yTop;
    var lenPQ = Math.max(1, Math.sqrt(dxPQ * dxPQ + dyPQ * dyPQ));
    var nPQx = -(dyPQ / lenPQ), nPQy = dxPQ / lenPQ; // 指向左上 (nPQx < 0, nPQy < 0)
    var p6x = xLoad + dxPQ / 6, p6y = yTop + dyPQ / 6;
    var p2x = xLoad + dxPQ / 2, p2y = yTop + dyPQ / 2;
    // 动态计算使最内层 l/6 避开柱左缘，且最外层 l 不越界 x >= 22, y >= 28
    var needOffCol = (xLoad - (xColL - 16)) / Math.max(-nPQx, 0.25);
    var maxOffX = (xColR - 22) / Math.max(-nPQx, 0.25);
    var maxOffY = (yTop - 30) / Math.max(-nPQy, 0.25);
    var offCap = Math.max(48, Math.min(maxOffX, maxOffY));
    var off3 = Math.min(offCap, Math.max(82, needOffCol + 34));
    var off2 = Math.max(42, off3 - 19);
    var off1 = Math.max(24, off2 - 19);
    left += svgDimAligned(xLoad, yTop, p6x, p6y, off1, "l/6", pal.dim, [xLoad, yTop], [p6x, p6y], 1);
    left += svgDimAligned(xLoad, yTop, p2x, p2y, off2, "l/2", bentC, [xLoad, yTop], [p2x, p2y], 1);
    left += svgDimAligned(xLoad, yTop, xColR, yBotRoot, off3, "l", pal.dim, [xLoad, yTop], [xColR, yBotRoot], 1);

    // 底部斜标 150（平行斜边，标在下柱内延伸段左上方空白处，零碰撞）
    left += svgDimAligned(xColFacePt, yColFacePt, xMainEnd, yMainEnd, 18, "150", rebarC, [xColFacePt, yColFacePt], [xMainEnd, yMainEnd], 1);

    // 顶部、左侧与右侧正交尺寸标注（零重叠）
    var topAncTxt = c.anchorMode === "straight" ? ("≥la=" + c.laReq) : "≥0.4la";
    left += svgDimH(xColL, xColR, yColTop - 10, topAncTxt, rebarC, yColTop);
    if (c.anchorMode !== "straight") {
      left += svgDimV(yBarT, yBarT + hook15dPx, xColL - 10, "15d", rebarC, xLeftBar, "left");
    }
    left += svgDimV(yTop, yOutBot, xOut + 14, "h₁=" + g.h1, pal.dim, xOut, "right");
    left += svgDimV(yBarT, yBotRoot, xOut + 64, "h₀=" + fx(g.h0, 0), pal.accent, xOut + 14, "right");
    left += svgDimV(yTop, yBotRoot, xOut + 114, "h=" + g.h, rebarC, xOut + 64, "right");
    left += svgDimH(xColR, Math.max(xColR + 18, xLoad), yBotRoot + 20, "a=" + g.a0 + "+" + g.installDev, pal.accent, yBotRoot);
    left += svgDimH(xColR, xOut, yBotRoot + 44, "c=" + g.cProj, pal.dim, yOutBot);

    // 规范圆圈编号 ①②③④（位于空闲区）
    var numBadge = function (cx, cy, ch, col) {
      return '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="7" fill="' + pal.bg + '" stroke="' + col + '" stroke-width="1"/>' +
             '<text x="' + cx.toFixed(1) + '" y="' + (cy + 3.5).toFixed(1) + '" text-anchor="middle" fill="' + col + '" font-size="10" font-weight="700">' + ch + '</text>';
    };
    left += numBadge(xColR - 18, yTop - 14, "1", colBarC);
    left += numBadge(xColL + 22, yColBot - 22, "2", colBarC);
    if (c.bentUsed) { left += numBadge(Math.min(xOut - 10, xB1px + 22), yBentTPx + 14, "3", bentC); }
    left += numBadge(xColL + 46, yStirEnd - 6, "4", compC);

    left += '<text x="' + (xColL - 10) + '" y="' + (yColBot + 16) + '" fill="' + compC + '" font-size="10" font-weight="600">④箍筋区 2h₀/3=' + fx(c.hZone, 0) + 'mm</text>';
    left += '<text x="' + (xColR + 96) + '" y="' + (yColBot + 16) + '" fill="' + bentC + '" font-size="10" font-weight="600">③交点 ' + fx(bg.sCrossRatio, 2) + 'l · ' + fx(bg.upperBendAngle, 0) + '°/' + fx(bg.lowerBendAngle, 0) + '°</text>';
    left += '<text x="' + (W1 * 0.5) + '" y="328" text-anchor="middle" fill="' + pal.dim + '" font-size="10">h₀=' + fx(g.h0, 0) + 'mm(需≥' + fx(c.h0Req, 0) + ') · l=' + fx(g.lStrut, 0) + 'mm · β=' + fx(g.beta, 2) + ' · la≥' + c.laReq + 'mm · ' + (c.anchorMode === "straight" ? "直锚" : (c.anchorMode === "bent90" ? "90°弯折锚" : "柱宽不足")) + '</text>';
    left += '</svg>';

    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">根部截面配筋 (b=' + g.b + ' × h=' + g.h + 'mm)</text>';
    right += '<rect x="92" y="60" width="106" height="170" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
    right += '<rect x="102" y="70" width="86" height="150" fill="none" stroke="' + compC + '" stroke-width="1.8" rx="3"/>';
    for (var bi = 0; bi < Math.min(c.barN, 6); bi++) {
      var bx = 112 + bi * (66 / Math.max(Math.min(c.barN, 6) - 1, 1));
      right += '<circle cx="' + bx.toFixed(1) + '" cy="78" r="5" fill="' + rebarC + '"/>';
    }
    if (c.bentUsed) {
      right += '<circle cx="118" cy="99" r="4.8" fill="' + bentC + '"/>';
      right += '<circle cx="172" cy="99" r="4.8" fill="' + bentC + '"/>';
      right += '<text x="145" y="120" text-anchor="middle" fill="' + bentC + '" font-size="10" font-weight="600">③弯起 ' + c.bentN + res.rb.sym + c.bentD + '</text>';
      right += '<text x="145" y="136" text-anchor="middle" fill="' + bentC + '" font-size="10">内弯角 ' + fx(bg.upperBendAngle, 0) + '°/' + fx(bg.lowerBendAngle, 0) + '°</text>';
    }
    right += '<text x="145" y="256" text-anchor="middle" fill="' + rebarC + '" font-size="10" font-weight="700">主筋: ' + c.barN + res.rb.sym + c.barD + ' (ρv=' + fx(c.rhoVActual * 100, 2) + '%)</text>';
    right += '<text x="145" y="276" text-anchor="middle" fill="' + compC + '" font-size="10">④水平箍: ' + c.nStir + '道φ' + c.sD + '@' + c.sSp + '</text>';
    right += '<text x="145" y="296" text-anchor="middle" fill="' + pal.dim + '" font-size="10">保护层 c=' + g.cCov + 'mm · as=' + fx(g.asTop, 1) + 'mm</text>';
    right += '<text x="145" y="316" text-anchor="middle" fill="' + pal.dim + '" font-size="10">弯弧D≥' + bg.mandrelDiaMin + 'mm · 锚固 la=' + c.laReq + 'mm</text>';
    right += '</svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  /* ==================== 4. KPI 与审核级计算书渲染 ==================== */

  function renderEmbedAnchorKpi(r) {
    if (r.mode === "plant") {
      return [
        { sec: "sec-ld",   label: r.plantAlgo === "through" ? "贯通深度 / 锚板" : "植筋锚固深度 ld", val: r.calc.ldUsed + " mm", sub: r.plantAlgo === "through" ? ("锚板 " + r.geom.bpW + "×" + r.geom.bpT) : ("需≥" + r.calc.ldReq + " · 满强" + r.calc.ldFullReq + "mm"), ok: r.checks[0].ok },
        { sec: "sec-geom", label: "基材厚度 / 孔径", val: "h=" + r.geom.hMemP + " mm", sub: "d₀=" + r.geom.d0 + " · 需h≥" + r.geom.hMin, ok: r.checks[1].ok },
        { sec: "sec-geom", label: "间距 / 边距",     val: "c=" + r.geom.cEdge + " mm", sub: "s≥" + r.geom.sMin + " · c≥" + r.geom.cMin, ok: r.checks[2].ok },
        { sec: "sec-glue", label: "应力比 / 承载力", val: "ηs=" + fx(r.calc.etaStress, 2), sub: "NRd=" + fx(r.calc.NRdGovTot, 0) + "kN · " + r.geom.gGrade + "级胶", ok: r.checks[3].ok && r.checks[4].ok },
        { sec: "sec-sum",  label: "拉拔检验/综合",   val: fx(r.calc.NtestRef, 0) + " kN", sub: r.ok ? "全部满足" : (r.failCount + "项超限"), ok: r.ok }
      ];
    }
    if (r.mode === "post") {
      return [
        { sec: "sec-steel", label: "单锚钢材拉/剪", val: fx(Math.max(r.cap.etaNS, r.cap.etaVS), 2), sub: r.seis.label + " αeq=" + fx(r.cap.eqN, 2), ok: r.checks[0].ok && r.checks[1].ok },
        { sec: "sec-conc",  label: "锥体受拉破坏",  val: fx(r.cap.etaNC, 2), sub: "NRd,c=" + fx(r.cap.NRdC, 1) + "kN", ok: r.checks[2].ok },
        { sec: "sec-conc",  label: "边缘剪/剪撬",   val: fx(Math.max(r.cap.etaVC, r.cap.etaVcp), 2), sub: "VRd,cp=" + fx(r.cap.VRdCp, 1) + "kN", ok: r.checks[3].ok },
        { sec: "sec-comb",  label: "拉剪复合控制",  val: fx(Math.max(r.cap.combSteel, r.cap.combConc), 2), sub: r.geom.nTot + "×M" + r.sp.d, ok: r.checks[4].ok },
        { sec: "sec-sum",   label: "间距/边距/厚",  val: "h=" + r.geom.hMem + "mm", sub: "需≥" + r.geom.hMinPost + "mm", ok: r.checks[5].ok }
      ];
    }
    return [
      { sec: "sec-as",   label: "锚筋面积 As", val: fx(r.calc.AsProv, 0) + " mm²", sub: "需 ≥" + fx(r.calc.AsReq, 0) + " mm²", ok: r.checks[0].ok },
      { sec: "sec-tp",   label: "锚板厚度 t",  val: r.geom.tp + " mm", sub: "需 ≥" + fx(r.geom.tpMin, 1) + " mm", ok: r.checks[1].ok },
      { sec: "sec-as",   label: "规范系数 α",  val: fx(r.calc.alphaV, 2) + "/" + fx(r.calc.alphaB, 2), sub: "αr=" + fx(r.calc.alphaR, 2), ok: true },
      { sec: "sec-edge", label: "锚筋边距 c",  val: r.geom.edgeDist + " mm", sub: "≥max(3d,45)", ok: r.checks[2].ok },
      { sec: "sec-sum",  label: "综合结论",    val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: "la≥" + r.geom.laMin + "mm", ok: r.ok }
    ];
  }

  function renderCorbelKpi(r) {
    return [
      { sec: "sec-diag",  label: "斜裂缝控制截面", val: fx(r.forces.Fvk, 0) + "/" + fx(r.calc.FvkCapDiag, 0) + "kN", sub: "需h≥" + fx(r.calc.hReq, 0) + "mm", ok: r.checks[0].ok },
      { sec: "sec-bear",  label: "顶面局压应力",   val: fx(r.calc.sigBear, 2) + " MPa", sub: "限值 " + fx(r.calc.limBear, 2) + "MPa", ok: r.checks[1].ok },
      { sec: "sec-rebar", label: "主筋 / 配筋率",  val: r.calc.barN + r.rb.sym + r.calc.barD, sub: "ρv=" + fx(r.calc.rhoVActual * 100, 2) + "% · " + (r.calc.anchorMode === "straight" ? "直锚" : (r.calc.anchorMode === "bent90" ? "弯折锚" : "柱窄")), ok: r.checks[3].ok && r.checks[4].ok && r.checks[7].ok },
      { sec: "sec-bent",  label: "3号弯起钢筋",    val: r.calc.bentUsed ? (r.calc.bentN + r.rb.sym + r.calc.bentD) : "未设", sub: "交点 " + fx(r.calc.bentGeom.sCrossRatio, 2) + "l · " + fx(r.calc.bentGeom.upperBendAngle, 0) + "°/" + fx(r.calc.bentGeom.lowerBendAngle, 0) + "°", ok: r.checks[5].ok },
      { sec: "sec-stir",  label: "上部2h₀/3箍筋",  val: r.calc.nStir + "道φ" + r.calc.sD, sub: "需≥" + fx(r.calc.asStirNeedTotal, 0) + "mm²", ok: r.checks[6].ok }
    ];
  }

  function renderEmbedAnchorCalcHtml(r, mode) {
    var isDetail = mode === "detail";
    var title = r.mode === "plant" ? "混凝土结构植筋锚固" : (r.mode === "post" ? "后锚固（化学/机械锚栓）" : "受力预埋件（锚板+直锚筋）");
    var codeStr = r.mode === "plant"
      ? "GB 50367-2013 第15章 · JGJ 145-2013"
      : (r.mode === "post" ? "JGJ 145-2013《混凝土结构后锚固技术规程》" : (r.params.codeConc + " §9.7 预埋件设计"));
    var maxEta = Math.max.apply(null, r.checks.map(function (c) { return c.ratio || 0; }));
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>' + title + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部 " + r.checks.length + " 项满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>' + esc(codeStr) + '</span><span><b>设防状态：</b>' + esc(r.seis.label) + ' · 最大利用比 η=' + fx(maxEta, 3) + '</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    if (r.mode === "plant") {
      var gp = r.geom, cp = r.calc;
      var algoStepLines = [
        '满强度基本锚固深度：<code>ls = 0.2·αspt·d·fy / fbd = 0.2×' + fx(cp.alphaSpt, 2) + '×' + gp.d + '×' + r.rb.fy + ' / ' + fx(cp.fbd, 2) + ' = <b>' + fx(cp.ls, 1) + ' mm</b></code>',
        '修正系数：<code>ψN = ψ悬挑(' + fx(cp.psiBr, 2) + ')×ψ潮(' + fx(cp.psiWet, 2) + ')×ψ温(' + fx(cp.psiTemp, 2) + ') = ' + fx(cp.psiN, 3) + '</code>；<code>ψae = ψ抗震(' + fx(r.seis.psiAe, 2) + ')×ψ砼(' + fx(cp.psiConc, 2) + ') = ' + fx(cp.psiAe, 3) + '</code>；满强锚固需 <code>ld,full = ' + cp.ldFullReq + ' mm</code>'
      ];
      if (r.plantAlgo === "area_red") {
        algoStepLines.push('<b>不充分利用·面积比折减</b>：计算所需 <code>' + cp.reqN + r.rb.sym + cp.reqD + ' (As,req=' + fx(cp.AsReqTot, 0) + 'mm²)</code>，实配 <code>' + gp.nP + r.rb.sym + gp.d + ' (As,prov=' + fx(cp.AsProvTot, 0) + 'mm²)</code> → 应力利用比 <b><code>ηs = σs/fy = ' + fx(cp.etaStress, 3) + '</code></b>（<code>σs=' + fx(cp.sigmaS, 1) + 'MPa</code>）');
        algoStepLines.push('折减基本深度 <code>ls,eff = ls·ηs = ' + fx(cp.lsEff, 1) + ' mm</code> → <code>ld = ls,eff·ψN·ψae = <b>' + fx(cp.ldCalc, 1) + ' mm</b></code>；构造下限 <code>ld,min = ' + cp.ldMin + ' mm</code>（受拉≥max(0.3ls,10d,100)）→ 控制需求 <b><code>ld,req = ' + cp.ldReq + ' mm</code></b>，采用 <b><code>ld = ' + cp.ldUsed + ' mm</code></b> ' + badge(r.checks[0].ok));
      } else if (r.plantAlgo === "force_cap") {
        algoStepLines.push('<b>按实际拉力浅埋多模式反算（JGJ 145 §6.1）</b>：总拉力设计值 <code>Nd = ' + fx(cp.NEdTot, 1) + ' kN</code>（单根 <code>' + fx(cp.NEd1, 1) + ' kN</code>，应力比 <code>ηs=' + fx(cp.etaStress, 3) + '</code>）');
        algoStepLines.push('控制需求浅埋深度 <b><code>ld,req = ' + cp.ldReq + ' mm</code></b>（构造下限 ' + cp.ldMin + 'mm），采用 <b><code>ld = ' + cp.ldUsed + ' mm</code></b>：群筋钢材 <code>NRd,s=' + fx(cp.NRdSTot, 1) + 'kN</code>，胶粘拔出 <code>NRd,p=' + fx(cp.NRdPTot, 1) + 'kN</code>，群锚混凝土锥体 <code>NRd,c=' + fx(cp.NRdCTot, 1) + 'kN</code> ' + badge(r.checks[0].ok));
      } else if (r.plantAlgo === "through") {
        algoStepLines.push('<b>穿孔贯通 + 背面机械锚板（薄构件）</b>：钢筋全厚贯通基材 <code>h = ' + gp.hMemP + ' mm</code>（孔内有效胶粘段贡献 <code>NRd,p=' + fx(cp.NRdPTot, 1) + 'kN</code>），背面增设锚板 <code>' + gp.bpW + '×' + gp.bpW + '×' + gp.bpT + ' mm</code>');
        algoStepLines.push('背面锚板校验（GB 50010 §8.3.3）：净承压面积 <code>An=' + fx(gp.AnBack, 0) + ' ≥ ' + fx(gp.AnBackReq, 0) + ' mm²</code>，板厚 <code>t=' + gp.bpT + ' ≥ ' + gp.bpTMin + ' mm</code>，局部压应力 <code>σb=' + fx(cp.sigBack, 2) + ' ≤ 1.35fc=' + fx(cp.limBack, 2) + ' MPa</code> ' + badge(r.checks[4].ok));
      } else {
        algoStepLines.push('<code>ld = ls·ψN·ψae = ' + fx(cp.ls, 1) + '×' + fx(cp.psiN, 3) + '×' + fx(cp.psiAe, 3) + ' = <b>' + fx(cp.ldCalc, 1) + ' mm</b></code>');
        algoStepLines.push('构造下限 <code>ld,min = ' + cp.ldMin + ' mm</code>（' + (gp.isTens ? "受拉" : "受压") + ' · ' + esc(r.seis.label) + '）→ 控制需求 <b><code>ld,req = ' + cp.ldReq + ' mm</code></b>，采用 <b><code>ld = ' + cp.ldUsed + ' mm</code></b> ' + badge(r.checks[0].ok));
      }

      h.push('<div class="tbx-sec" id="sec-ld"><h3>一、植筋算法（' + esc(r.algoLabel) + '）与锚固深度计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 胶粘剂粘结抗剪强度与防劈裂系数", "GB 50367-2013 表15.2.3 / 表15.2.4", [
          '基材 <b>' + esc(r.params.conc) + '</b>，结构胶 <b>' + gp.gGrade + ' 级</b>' + (cp.fastAdj < 1 ? '（快固型 >C30 乘 0.80）' : '') + ' → <code>fbd = ' + fx(cp.fbd, 2) + ' MPa</code>；钢筋 <b>' + esc(r.params.rebar) + '</b> → <code>fy = ' + r.rb.fy + ' MPa</code>，实配 <b>' + gp.nP + r.rb.sym + gp.d + '</b>，钻孔 <code>d₀=' + gp.d0 + ' mm</code>',
          '最小边距/间距比：<code>min(c/d=' + fx(gp.cEdge / gp.d, 2) + ', s/(2d)=' + fx(gp.sSpace / (2 * gp.d), 2) + ')</code>（' + (r.params.hasStirrup ? "有约束箍筋" : "无约束箍筋") + '）→ <b><code>αspt = ' + fx(cp.alphaSpt, 2) + '</code></b>（≥1.0）'
        ]) +
        eqStep("2. 基本锚固深度 ls 与设计锚固深度 ld", "GB 50367-2013 §15.2.2~§15.2.5 / §15.3.1", algoStepLines) + '</div></div>');
      h.push('<div class="tbx-sec" id="sec-geom"><h3>二、弯矩附加拉力、拉剪共同作用与边距构造核查</h3><div class="tbx-formula-box" id="sec-glue">' +
        eqStep("1. 弯矩附加拉力与拉剪共同作用（JGJ 145 §5.2 / §6.2 / §6.3）", "JGJ 145-2013 第5/6章", [
          '受力状态：<b>' + esc(r.forces.tensStateP) + '</b>；外力 <code>N=' + fx(r.forces.Nd, 1) + 'kN</code>、<code>V=' + fx(r.forces.Vd, 1) + 'kN</code>、<code>M=' + fx(r.forces.Md, 2) + 'kN·m</code>，力臂 <code>z=' + fx(gp.zPlant, 0) + 'mm</code> → 弯矩附加拉力 <b><code>ΔNM = M/z = ' + fx(r.forces.NM_addP, 1) + ' kN</code></b>，受拉组总拉力 <code>Nt=' + fx(r.forces.NEdTot, 1) + 'kN</code>（最不利单根 <code>NEd1=' + fx(r.forces.NEd1, 1) + 'kN</code>）',
          '受剪承载力：钢材 <code>VRd,s=' + fx(cp.VRdSTotP, 1) + 'kN</code>，边缘剪 <code>VRd,c=' + fx(cp.VRdCP, 1) + 'kN</code>（顺剪边距 <code>c1=' + gp.c1P + 'mm</code>），剪撬 <code>VRd,cp=' + fx(cp.VRdCpP, 1) + 'kN</code>',
          '拉剪复合：钢材 <code>βN²+βV²=' + fx(cp.combSteelP, 3) + '</code>；混凝土/胶粘 <code>βN^1.5+βV^1.5 = ' + fx(cp.betaN_P, 2) + '^1.5 + ' + fx(cp.betaV_P, 2) + '^1.5 = <b>' + fx(cp.combConcP, 3) + '</b></code> ≤ 1.000' + (cp.shearAmpLd > 1.01 ? ('（拉剪耦合对折减锚深放大系数=' + fx(cp.shearAmpLd, 2) + '）') : '') + ' ' + badge(r.checks[5].ok)
        ]) +
        eqStep("2. 构造尺寸、强条与承载力汇总", "JGJ 145-2013 第8章", [
          '基材厚度：<code>h = ' + gp.hMemP + ' mm</code> ≥ <code>' + (r.plantAlgo === "through" ? '100 mm（贯通）' : ('max(100, ld+2d₀) = ' + gp.hMin + ' mm（余厚 ' + fx(gp.backCover, 0) + 'mm）')) + '</code> ' + badge(r.checks[1].ok),
          '间距与顺/垂剪边距：<code>s=' + gp.sSpace + ' ≥ 5d=' + gp.sMin + 'mm</code>；顺剪 <code>c1=' + gp.c1P + ' ≥ ' + gp.c1MinP + 'mm</code>；垂剪 <code>c2=' + gp.cEdge + ' ≥ ' + gp.cMin + 'mm</code> ' + badge(r.checks[2].ok),
          '原砼与胶等级强条：' + esc(r.params.conc) + ' ≥ C' + cp.concMinReq + '；' + gp.gGrade + '级胶（' + (cp.glueReqA ? "须A级" : "A/B均可") + '） ' + badge(r.checks[3].ok),
          '承载力校核：钢材 <code>NRd,s=' + fx(cp.NRdSTot, 1) + 'kN</code>，胶粘拔出 <code>NRd,p=' + fx(cp.NRdPTot, 1) + 'kN</code>（单根 ' + fx(cp.NpullCap, 1) + 'kN vs 屈服 ' + fx(cp.NyieldBolt, 1) + 'kN），群锚锥体 <code>NRd,c=' + fx(cp.NRdCTot, 1) + 'kN</code> ' + badge(r.checks[4].ok) + '；现场拉拔检验参考 <b>' + fx(cp.NtestRef, 1) + ' kN/根</b>'
        ]) + '</div></div>');
    } else if (r.mode === "post") {
      var c = r.cap, g = r.geom, f = r.forces;
      h.push('<div class="tbx-sec" id="sec-steel"><h3>一、弯拉剪内力分配、抗震折减与钢材承载力</h3><div class="tbx-formula-box">' +
        eqStep("1. 群锚弯矩附加拉力分配与抗震折减", "JGJ 145-2013 §5.2.2 / §7.1", [
          '受力工况：<b>' + esc(f.tensState) + '</b>；外力 <code>N=' + fx(f.Nd, 1) + ' kN</code>，<code>V=' + fx(f.Vd, 1) + ' kN</code>，<code>M=' + fx(f.Md, 2) + ' kN·m</code>，力臂 <code>z=' + fx(g.armY, 0) + 'mm</code> → 弯矩附加拉力 <b><code>ΔNM = M/z = ' + fx(f.NM_add, 1) + ' kN</code></b>',
          (g.isSeismic ? ('<b>抗震设防（' + esc(r.seis.label) + '）：αeq,N=' + fx(c.eqN, 2) + '，αeq,V=' + fx(c.eqV, 2) + '，强制按开裂混凝土</b>；') : '') + '最不利单锚拉力 <code>NEd=' + fx(f.NEdMaxBolt, 2) + ' kN</code>，单锚剪力 <code>VEd=' + fx(f.VEdBolt, 2) + ' kN</code>；受拉群锚合力 <code>Nt=' + fx(f.nPullGroup, 2) + ' kN</code>'
        ]) +
        eqStep("2. 钢材抗拉与抗剪承载力", "JGJ 145-2013 §6.1.2 / §6.2.2", [
          '<b>M' + r.sp.d + ' (' + esc(r.ag.label) + ')</b>：<code>As=' + r.sp.As + ' mm²</code>，<code>fuk=' + r.ag.fuk + ' MPa</code>，钻孔 <code>d₀=' + g.d0 + ' mm</code>',
          '<code>NRd,s = ' + fx(r.ag.NRdSMul, 2) + '·fuk·As·αeq = <b>' + fx(c.NRdS, 2) + ' kN</b></code>；<code>VRd,s = <b>' + fx(c.VRdS, 2) + ' kN</b></code>'
        ]) + '</div></div>');
      h.push('<div class="tbx-sec" id="sec-conc"><h3>二、混凝土锥体受拉、边缘受剪与剪撬破坏</h3><div class="tbx-formula-box">' +
        eqStep("1. 混凝土锥体受拉破坏", "JGJ 145-2013 §6.1.3", [
          '<code>NRk,c⁰ = ' + fx(c.k1, 1) + '·√' + r.cc.fcu + '·' + g.hef + '^1.5×10⁻³ = <b>' + fx(c.NRkC0, 2) + ' kN</b></code>；面积比 <code>Ac,N/Ac,N⁰=' + fx(c.AcN / c.Ac0N, 3) + '</code>；<code>ψs=' + fx(c.psiSN, 3) + '</code>，<code>ψec=' + fx(c.psiEcN, 3) + '</code>',
          '<code>NRd,c = NRk,c·αeq / γRc,N</code>（γRc,N=' + fx(c.gammaRcN, 2) + '）= <b>' + fx(c.NRdC, 2) + ' kN</b> ' + badge(c.etaNC <= 1)
        ]) +
        eqStep("2. 边缘受剪与剪撬破坏 (Pry-out)", "JGJ 145-2013 §6.2.3 / §6.2.4", [
          '边缘受剪（顺剪边距 c1=' + g.c1 + 'mm）：<code>VRd,c = <b>' + fx(c.VRdC, 2) + ' kN</b></code>（η=' + fx(c.etaVC, 3) + '）',
          '剪撬破坏：<code>VRk,cp = k·NRk,c = ' + fx(c.kPry, 1) + '×' + fx(c.NRkC, 2) + '</code> → <b><code>VRd,cp = ' + fx(c.VRdCp, 2) + ' kN</b></code>（η=' + fx(c.etaVcp, 3) + '） ' + badge(c.etaVC <= 1 && c.etaVcp <= 1)
        ]) + '</div></div>');
      h.push('<div class="tbx-sec" id="sec-comb"><h3>三、拉剪复合与最小构造尺寸</h3><div class="tbx-formula-box">' +
        eqStep("相关方程与 JGJ 145 第8章构造", "JGJ 145-2013 §6.3.1 / §8", [
          '钢材：<code>βN²+βV² = <b>' + fx(c.combSteel, 3) + '</b></code>；混凝土：<code>βN^1.5+βV^1.5 = <b>' + fx(c.combConc, 3) + '</b></code> ≤ 1.000 ' + badge(r.checks[4].ok),
          '基材厚 <code>h=' + g.hMem + ' ≥ 1.5hef=' + g.hMinPost + 'mm</code>；间距 <code>s≥' + r.sp.sMin + 'mm</code>；顺剪边距 <code>c1=' + g.c1 + '≥' + g.c1MinPost + 'mm</code>，垂剪 <code>c2=' + g.c2 + '≥' + r.sp.cMin + 'mm</code> ' + badge(r.checks[5].ok)
        ]) + '</div></div>');
    } else {
      var ge = r.geom, ca = r.calc, fe = r.forces;
      h.push('<div class="tbx-sec" id="sec-as"><h3>一、弯矩附加拉力、规范系数与锚筋总截面面积</h3><div class="tbx-formula-box">' +
        eqStep("1. 受力工况、弯矩附加拉力与规范系数", r.params.codeConc + " §9.7.2", [
          '工况：<b>' + esc(fe.loadCaseDesc) + '</b>（<code>N=' + fx(fe.Nd, 1) + 'kN</code>，<code>V=' + fx(fe.Vd, 1) + 'kN</code>，<code>M=' + fx(fe.Md, 2) + 'kN·m</code>，外排距 <code>z=' + ge.zDist + 'mm</code>）',
          '弯矩附加拉力：<code>ΔNM = M/z = <b>' + fx(fe.NM_row, 1) + ' kN</b></code>；最不利受拉排拉力 <b><code>N排,max = ' + fx(fe.N_row_max, 1) + ' kN</code></b>（单根最大拉 ' + fx(fe.N_bar_max, 1) + 'kN，单根剪 ' + fx(fe.V_bar_e, 1) + 'kN）',
          '规范系数：<code>αr=' + fx(ca.alphaR, 2) + '</code>，<code>αv=(4.0-0.08×' + ge.d + ')×' + r.cc.fc + '/' + ca.fy + '</code> → <b>' + fx(ca.alphaV, 3) + '</b>，<code>αb=<b>' + fx(ca.alphaB, 3) + '</b></code>' + (ge.isSeismic ? ('；抗震放大 <code>1/γRE=' + fx(ca.seisAmp, 3) + '</code>') : '')
        ]) +
        eqStep("2. 直锚筋总面积 As（分项展开：剪力 + 轴力 + 弯矩）", r.params.codeConc + " §9.7.2", [
          '式① <code>' + esc(ca.eqDesc1) + '</code> = <code>As,V(' + fx(ca.AsV_part, 1) + ') + As,N(' + fx(ca.AsN_part, 1) + ') + As,M1(' + fx(ca.AsM1_part, 1) + ') = <b>' + fx(ca.As1, 1) + ' mm²</b></code>',
          '式② <code>' + esc(ca.eqDesc2) + '</code> = <code>As,N(' + fx(ca.AsN_part, 1) + ') + As,M2(' + fx(ca.AsM2_part, 1) + ') = <b>' + fx(ca.As2, 1) + ' mm²</b></code>',
          '控制需求 <b><code>As,req=' + fx(ca.AsReq, 0) + ' mm²</code></b>；实配 ' + ge.nBars + r.rb.sym + ge.d + ' = <b>' + fx(ca.AsProv, 0) + ' mm²</b> ' + badge(r.checks[0].ok)
        ]) + '</div></div>');
      h.push('<div class="tbx-sec" id="sec-tp"><h3>二、锚板厚度、顺/垂剪边距与直锚长度（GB 50010 §9.7.4）</h3><div class="tbx-formula-box" id="sec-edge">' +
        eqStep("锚板、顺剪边距 c1、排距 b1 与直锚长度", r.params.codeConc + " §9.7.1 / §9.7.4", [
          '锚板厚度：<code>t=' + ge.tp + ' mm ≥ max(0.6d=' + fx(ge.tpMinD, 1) + ', b/8=' + fx(ge.tpMinB, 1) + ')=' + fx(ge.tpMin, 1) + ' mm</code> ' + badge(r.checks[1].ok),
          '混凝土边距（受剪按 6d/70mm 严格控制）：顺剪 <code>c1=' + ge.edgeC1 + ' ≥ ' + ge.c1MinE + 'mm</code>；垂剪 <code>c=' + ge.edgeDist + ' ≥ ' + ge.cMinE + 'mm</code> ' + badge(r.checks[2].ok),
          '排距与锚板边距：顺剪排距 <code>b1=' + fx(ge.b1SpaceE, 0) + ' ∈ [' + ge.b1MinE + ', 300]mm</code>，同排距 <code>b=' + fx(ge.bSpaceE, 0) + 'mm</code>；锚筋至锚板边 <code>' + fx(ge.ePlateAct, 0) + ' ≥ max(2d,20)=' + ge.ePlateMinReq + 'mm</code> ' + badge(r.checks[3].ok),
          '直锚长度：' + (fe.hasTensBar ? ('存在受拉/弯拉锚筋，按 §8.3.1 受拉锚固 <b><code>la ≥ ' + ge.laMin + ' mm</code></b>') : ('纯剪/纯压无受拉锚筋，按 §9.7.4 取 <b><code>≥ 15d = ' + ge.laMin + ' mm</code></b>'))
        ]) + '</div></div>');
    }

    h.push('<div class="tbx-sec" id="sec-sum"><h3>验算结论汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 全部验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  function renderCorbelCalcHtml(r, mode) {
    var isDetail = mode === "detail", g = r.geom, c = r.calc, f = r.forces;
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>钢筋混凝土牛腿设计' + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部 " + r.checks.length + " 项满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>' + esc(r.params.codeConc) + ' §9.3.10~§9.3.13</span><span><b>类型：</b>' + (r.params.corbelType === "crane" ? "吊车梁牛腿 (β=0.65)" : "一般牛腿 (β=0.80)") + ' · h₀=' + fx(g.h0, 0) + 'mm</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 牛腿验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    var bg = c.bentGeom;
    h.push('<div class="tbx-sec" id="sec-diag"><h3>一、斜裂缝宽度控制截面尺寸（牛腿最核心控制项）</h3><div class="tbx-formula-box" id="sec-bear">' +
      eqStep("1. 几何有效高度 h₀（迭代收敛，含 45° 倾角限值）与安装偏差", r.params.codeConc + " §9.3.10", [
        '<code>b=' + g.b + ' mm</code>，<code>h=' + g.h + ' mm</code>，<code>h₁=' + g.h1 + ' mm</code>（≥max(h/3,200)=' + fx(g.h1Min, 0) + 'mm），外挑投影 <code>c=' + g.cProj + ' mm</code>，实配主筋形心 <code>as = c + d/2 = ' + g.cCov + '+' + fx(c.barD * 0.5, 1) + ' = ' + fx(g.asTop, 1) + ' mm</code>',
        '实际斜边倾角：<code>tanα = (h-h₁)/c = (' + g.h + '-' + g.h1 + ')/' + g.cProj + '</code> → <code>α=' + fx(g.alphaDegRaw, 1) + '°</code>' + (g.alphaCapped ? ' <b>＞45°，计算 h₀ 限取 45°（几何弯折按实际斜边）</b>' : ''),
        '有效高度：<code>h₀ = h₁ - as + c·tanα = ' + g.h1 + ' - ' + fx(g.asTop, 1) + ' + ' + g.cProj + '×tan(' + fx(g.alphaDegEff, 1) + '°) = <b>' + fx(g.h0, 1) + ' mm</b></code>',
        '剪跨距（计安装偏差 Δ=' + g.installDev + 'mm，落入柱内取 0）：<code>a = max(0, a₀ + Δ) = max(0, ' + g.a0 + ' + ' + g.installDev + ') = <b>' + g.aRaw + ' mm</b></code>；<code>a/h₀ = ' + fx(g.ah0, 3) + '</code>（配筋计算取 <code>a_calc=' + fx(g.aCalc, 0) + ' mm</code>）'
      ]) +
      eqStep("2. 斜裂缝控制公式与最小截面反算", r.params.codeConc + " §9.3.10-1", [
        '<code>Fvk ≤ β·(1 - 0.5·Fhk/Fvk)·b·h₀·ftk / (0.5 + a/h₀)</code>（' + esc(r.params.conc) + ' <code>ftk=' + r.cc.ftk + ' MPa</code>，<code>β=' + fx(g.beta, 2) + '</code>）',
        '代入：' + fx(g.beta, 2) + '×(1 - 0.5×' + f.Fhk + '/' + f.Fvk + ')×' + g.b + '×' + fx(g.h0, 0) + '×' + r.cc.ftk + ' / (0.5 + ' + fx(g.ah0, 3) + ') ×10⁻³ = <b>' + fx(c.FvkCapDiag, 1) + ' kN</b> ' + (r.checks[0].ok ? "≥" : "＜") + ' <code>Fvk=' + f.Fvk + ' kN</code> ' + badge(r.checks[0].ok),
        '反算所需最小高度：<code>h₀,req=' + fx(c.h0Req, 0) + ' mm</code> → <b><code>h,req = ' + fx(c.hReq, 0) + ' mm</code></b>' + (g.needIncreaseH1OrC ? ('（<b>注意：</b>受 α≤45° 限值，当前 h₁/c 下 h₀ 上限=' + fx(g.h0CapMax, 0) + 'mm，需加大 h₁/c/b 或提高砼等级）') : '')
      ]) +
      eqStep("3. 牛腿顶面局部承压验算", r.params.codeConc + " §9.3.10-2", [
        '<code>σc = Fvk / (ap·bp) = ' + f.Fvk + '×10³ / (' + g.aPad + '×' + g.bPad + ') = <b>' + fx(c.sigBear, 2) + ' MPa</b></code> ≤ <code>0.75·fc = ' + fx(c.limBear, 2) + ' MPa</code>（最小垫板面积 ' + fx(g.AlReq, 0) + ' mm²） ' + badge(r.checks[1].ok)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-rebar"><h3>二、顶部主筋、3号弯起钢筋（斜弯筋）与水平箍筋</h3><div class="tbx-formula-box" id="sec-bent">' +
      eqStep("1. 顶部受拉纵筋、配筋率双控与上柱锚固", r.params.codeConc + " §9.3.11 / §9.3.12 / §9.3.4", [
        '竖向力需要：<code>As,v = Fv·a_calc/(0.85·fy·h₀) = (' + f.Fv + '×10³×' + fx(g.aCalc, 0) + ')/(0.85×' + r.rb.fy + '×' + fx(g.h0, 0) + ') = <b>' + fx(c.AsFv, 0) + ' mm²</b></code>',
        '水平拉力需要：<code>As,h = 1.2·Fh/fy = 1.2×' + f.Fh + '×10³/' + r.rb.fy + ' = <b>' + fx(c.AsFh, 0) + ' mm²</b></code>',
        '配筋率校验：<code>ρv = As,v/(b·h₀) = ' + fx(c.rhoVActual * 100, 3) + '%</code>（规范控制：<code>' + fx(c.rhoMinV * 100, 2) + '% ≤ ρv ≤ 0.60%</code>） ' + badge(r.checks[4].ok),
        '实配顶部主筋：<b>' + c.barN + r.rb.sym + c.barD + '</b>（<code>As=' + fx(c.AsProv, 0) + ' mm²</code> ≥ <code>' + fx(c.AsNeed, 0) + ' mm²</code>），下柱沿斜边外缘下延 <b>150 mm</b> 截断 ' + badge(r.checks[3].ok),
        '上柱锚固：柱有效宽 <code>hc-c = ' + g.colH + '-' + g.cCov + ' = ' + fx(g.colAvail, 0) + ' mm</code>，<code>la=' + c.laReq + 'mm</code>、<code>0.4la=' + c.laHorizMin + 'mm</code>、<code>15d=' + c.hook15d + 'mm</code> → <b>' + (c.anchorMode === "straight" ? "满足直线锚固 (≥la)" : (c.anchorMode === "bent90" ? "采用90°弯折锚固 (≥0.4la+15d)" : "上柱宽度不足 (<0.4la)")) + '</b> ' + badge(r.checks[7].ok)
      ]) +
      eqStep("2. 3号弯起钢筋空间定位、弯角与锚固（纵筋不得兼作弯起筋）", r.params.codeConc + " §9.3.12 / §9.3.13 / 图9.3.10", [
        '剪跨比 <code>a/h₀ = ' + fx(g.ah0, 2) + '</code>（' + (c.bentRecommended ? '≥0.30，<b>规范宜单独设置 3号弯起钢筋</b>' : '＜0.30，构造可选') + '）',
        '斜压杆参考连线 <code>l = √(a²+h²) = √(' + g.aRaw + '²+' + g.h + '²) = <b>' + fx(g.lStrut, 0) + ' mm</b></code>；交点控制区 <code>l/6 ~ l/2</code> = <b>' + fx(g.lStrut / 6, 0) + ' ~ ' + fx(g.lStrut / 2, 0) + ' mm</b>',
        '定位求解：顶部弯起筋形心距顶 <code>y=' + fx(bg.yBentTopMm, 1) + 'mm</code>，起弯点可行区间 <code>x∈[' + fx(bg.xBendLo, 0) + ', ' + fx(bg.xBendHi, 0) + ']mm</code> → 选取 <b><code>x_bend1 = ' + fx(bg.xBend1, 0) + ' mm</code></b>（距下柱外边），实测交点 <code>K(' + fx(bg.xK, 0) + ', ' + fx(bg.yK, 0) + ')mm</code>、<b><code>sK=' + fx(bg.sCross, 0) + 'mm (' + fx(bg.sCrossRatio, 2) + 'l)</code></b> ' + (bg.crossZoneOk ? badge(true, "∈[l/6,l/2]") : badge(false, "超出控制区")),
        '弯折特性（<b>消除锐角</b>）：弯起角 <code>θb=' + fx(bg.thetaBentDeg, 0) + '°</code>，下弯点 <code>B2(' + fx(bg.xB2, 0) + ', ' + fx(bg.yB2, 0) + ')mm</code>；上弯内角 <b><code>' + fx(bg.upperBendAngle, 0) + '°</code></b>，下弯内角 <b><code>' + fx(bg.lowerBendAngle, 0) + '°</code></b>' + (bg.viaOuterVert ? ('（经外竖边折转，底转角 <code>' + fx(bg.lowerTurn2Angle, 0) + '°</code>）') : '') + '，弯弧芯轴直径 <code>D ≥ 4d = ' + bg.mandrelDiaMin + ' mm</code>，下端顺斜边伸入下柱 <b>150 mm</b> 截断',
        c.bentUsed ? ('实配 3号弯起钢筋：<b>' + c.bentN + r.rb.sym + c.bentD + '</b>（<code>As,sb=' + fx(c.AsBentProv, 0) + ' mm²</code>，面积需求 ≥0.5·As,v=' + fx(c.AsBentNeed, 0) + 'mm²） ' + badge(r.checks[5].ok)) : ('当前未配置 3号弯起钢筋 ' + badge(r.checks[5].ok))
      ]) +
      eqStep("3. 上部 2h₀/3 水平封闭箍筋", r.params.codeConc + " §9.3.13", [
        '控制区高度 <code>2h₀/3 = ' + fx(c.hZone, 0) + ' mm</code>，总面积需 <code>≥ 0.5·max(As,v, As,min,v) = <b>' + fx(c.asStirNeedTotal, 0) + ' mm²</b></code>',
        '实配：<b>' + c.nStir + '道双肢 φ' + c.sD + '@' + c.sSp + '</b>（<code>As,sh=' + fx(c.AsStirProv, 0) + ' mm²</code>） ' + badge(r.checks[6].ok)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-sum"><h3>验算结论汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 牛腿验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  var api = {
    CONC: CONC, REBAR: REBAR, GLUE_FBD: GLUE_FBD, SEISMIC_META: SEISMIC_META,
    ANCHOR_GRADES: ANCHOR_GRADES, ANCHOR_SPECS: ANCHOR_SPECS,
    defaultEmbedAnchorParams: defaultEmbedAnchorParams,
    calcEmbedAnchor: calcEmbedAnchor,
    renderEmbedAnchorSVG: renderEmbedAnchorSVG,
    renderEmbedAnchorKpi: renderEmbedAnchorKpi,
    renderEmbedAnchorCalcHtml: renderEmbedAnchorCalcHtml,
    defaultCorbelParams: defaultCorbelParams,
    calcCorbel: calcCorbel,
    renderCorbelSVG: renderCorbelSVG,
    renderCorbelKpi: renderCorbelKpi,
    renderCorbelCalcHtml: renderCorbelCalcHtml
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameEmbedCorbelToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
