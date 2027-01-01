/* FrameLab 钢结构柱脚 & 钢结构常用节点 工具箱模块（MSteel / GB 50017-2017 / GB 51022-2015 精算版）
 * 1. 钢柱脚 (steel_base)：铰接 / 刚接 · H型钢柱 / 矩形钢管柱
 *    - 混凝土基础局部承压（均匀/梯形/脱空三角形压应力分布）
 *    - 锚栓抗拉（双侧对称 / 四周环形 / 铰接内锚）与最小埋深
 *    - MSteel/手册底板区格划分算法（四边支承 / 三边支承 / 两邻边角区格 / 悬臂 / 锚栓受拉反弯）
 *    - 加劲肋宽厚比、抗弯、抗剪及角焊缝验算；水平剪力摩擦力与抗剪键承压/抗弯/抗剪验算
 * 2. 钢结构节点 (steel_conn)：
 *    - 高强螺栓群（bolt_group）：偏心受剪 + 拉剪复合（含面外弯矩 M_out）+ 板件承压 + 端距/边距/间距构造
 *    - 偏心角焊缝群（weld_group）：双侧竖缝 / 三面围焊 / 四面围焊 + 偏心距 + 静/动载 βf + 焊脚上下限构造
 *    - 梁柱刚接端板节点（endplate）：H型钢柱 / 矩形钢管柱、外伸/平齐端板、端板加劲肋、柱水平加劲肋/内隔板、多排螺栓受拉与拉剪、节点域抗剪、翼缘焊缝及扳手间距构造
 */
(function (global) {
  "use strict";

  var STEEL_MAT = {
    Q235: { fy: 235, f: 215, fv: 125, fcb: 305 },
    Q355: { fy: 355, f: 305, fv: 175, fcb: 400 },
    Q390: { fy: 390, f: 345, fv: 200, fcb: 425 }
  };
  var CONC_FC = { C20: 9.6, C25: 11.9, C30: 14.3, C35: 16.7, C40: 19.1 };
  // 基础混凝土弹性模量 Ec (MPa，GB 50010 表4.1.5) 与钢材弹性模量 Es (GB 50017 表4.4.1)
  var CONC_EC = { C20: 25500, C25: 28000, C30: 30000, C35: 31500, C40: 32500 };
  var ES_STEEL = 206000;
  // 锚栓净面积（mm²）与材质强度（GB 50017 / 常用 5.8、8.8 级地脚锚栓）
  var ANCHOR_BOLT_AREA = { 20: 245, 24: 353, 27: 459, 30: 561, 36: 817, 42: 1121, 48: 1473 };
  var ANCHOR_MAT = {
    Q235:  { label: "Q235",   fta: 140, fva: 125, laMul: 25 },
    Q355:  { label: "Q355",   fta: 215, fva: 175, laMul: 30 },
    "5.8": { label: "5.8级",  fta: 210, fva: 140, laMul: 25 },
    "8.8": { label: "8.8级",  fta: 300, fva: 210, laMul: 30 }
  };
  // 高强螺栓（GB 50017-2017 表4.4.6 / 表11.4.2）
  var HSB_PRELOAD = {
    "10.9S": { 16: 100, 20: 155, 22: 190, 24: 225, 27: 290, 30: 355 },
    "8.8S":  { 16: 80,  20: 125, 22: 150, 24: 175, 27: 230, 30: 280 }
  };
  var HSB_AREA = { 16: 157, 20: 245, 22: 303, 24: 353, 27: 459, 30: 561 };
  var HSB_TENS_F = { "10.9S": 400, "8.8S": 320 };
  var HSB_SHEAR_F = { "10.9S": 250, "8.8S": 190 };
  var WELD_FF = { Q235: 160, Q355: 200, Q390: 220 };

  // 《钢结构设计手册》底板区格弯矩系数表
  // 四边支承板：M = alpha4(a1/b1) * p * b1^2（a1 >= b1）
  var ALPHA4_TBL = [
    [1.0, 0.048], [1.2, 0.063], [1.4, 0.075], [1.6, 0.086],
    [1.8, 0.095], [2.0, 0.100], [2.5, 0.112], [3.0, 0.125]
  ];
  // 三边支承板：M = beta3(b1/a1) * p * a1^2（a1 为自由边跨度，b1 为垂直自由边悬挑长度）
  var BETA3_TBL = [
    [0.0, 0.000], [0.2, 0.020], [0.3, 0.045], [0.4, 0.068], [0.5, 0.097],
    [0.6, 0.111], [0.7, 0.122], [0.8, 0.130], [0.9, 0.134], [1.0, 0.136], [2.0, 0.138]
  ];

  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function interpTable(tbl, x) {
    if (x <= tbl[0][0]) { return tbl[0][1]; }
    var last = tbl[tbl.length - 1];
    if (x >= last[0]) { return last[1]; }
    for (var i = 0; i < tbl.length - 1; i++) {
      var x0 = tbl[i][0], y0 = tbl[i][1], x1 = tbl[i + 1][0], y1 = tbl[i + 1][1];
      if (x >= x0 && x <= x1) {
        return y0 + (y1 - y0) * ((x - x0) / Math.max(x1 - x0, 1e-9));
      }
    }
    return last[1];
  }
  function boltHoleD0(d) { return d <= 16 ? d + 1.5 : (d <= 24 ? d + 2.0 : d + 3.0); }
  function badge(ok, o, f) {
    return ok ? '<span class="tbx-badge ok">✔ ' + esc(o || "满足") + '</span>'
              : '<span class="tbx-badge fail">✘ ' + esc(f || "不满足") + '</span>';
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

  // 通用工程制图 SVG 辅助（标注线、弯矩弧箭头、箭头线、角焊缝三角符号）
  function svgDimH(x1, x2, y, txt, color, extY, textBelow) {
    var s = '<line x1="' + x1.toFixed(1) + '" y1="' + y.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="' + color + '" stroke-width="0.95"/>';
    if (extY != null) {
      var sg = y >= extY ? 4 : -4;
      s += '<line x1="' + x1.toFixed(1) + '" y1="' + extY.toFixed(1) + '" x2="' + x1.toFixed(1) + '" y2="' + (y + sg).toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
      s += '<line x1="' + x2.toFixed(1) + '" y1="' + extY.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + (y + sg).toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
    }
    s += '<line x1="' + (x1 - 2.5).toFixed(1) + '" y1="' + (y + 2.5).toFixed(1) + '" x2="' + (x1 + 2.5).toFixed(1) + '" y2="' + (y - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    s += '<line x1="' + (x2 - 2.5).toFixed(1) + '" y1="' + (y + 2.5).toFixed(1) + '" x2="' + (x2 + 2.5).toFixed(1) + '" y2="' + (y - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    var ty = textBelow ? (y + 11.5) : (y - 3.5);
    s += '<text x="' + ((x1 + x2) * 0.5).toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="middle" fill="' + color + '" font-size="10" font-weight="600">' + esc(txt) + '</text>';
    return s;
  }
  function svgDimV(y1, y2, x, txt, color, extX, side) {
    var s = '<line x1="' + x.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + color + '" stroke-width="0.95"/>';
    if (extX != null) {
      var sg = x >= extX ? 4 : -4;
      s += '<line x1="' + extX.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + (x + sg).toFixed(1) + '" y2="' + y1.toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
      s += '<line x1="' + extX.toFixed(1) + '" y1="' + y2.toFixed(1) + '" x2="' + (x + sg).toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + color + '" stroke-width="0.65" stroke-opacity="0.72"/>';
    }
    s += '<line x1="' + (x - 2.5).toFixed(1) + '" y1="' + (y1 + 2.5).toFixed(1) + '" x2="' + (x + 2.5).toFixed(1) + '" y2="' + (y1 - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    s += '<line x1="' + (x - 2.5).toFixed(1) + '" y1="' + (y2 + 2.5).toFixed(1) + '" x2="' + (x + 2.5).toFixed(1) + '" y2="' + (y2 - 2.5).toFixed(1) + '" stroke="' + color + '" stroke-width="1.2"/>';
    var anchor = side === "left" ? "end" : "start";
    var tx = side === "left" ? (x - 4.5) : (x + 4.5);
    s += '<text x="' + tx.toFixed(1) + '" y="' + ((y1 + y2) * 0.5 + 3.5).toFixed(1) + '" text-anchor="' + anchor + '" fill="' + color + '" font-size="10" font-weight="600">' + esc(txt) + '</text>';
    return s;
  }
  function svgArrow(x1, y1, x2, y2, color, sw) {
    var dx = x2 - x1, dy = y2 - y1, len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) { return ""; }
    var ux = dx / len, uy = dy / len, px = -uy, py = ux, hl = 7.5, hw = 3.2;
    var bx = x2 - ux * hl, by = y2 - uy * hl;
    return '<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + bx.toFixed(1) + '" y2="' + by.toFixed(1) + '" stroke="' + color + '" stroke-width="' + (sw || 2) + '"/>' +
      '<polygon points="' + x2.toFixed(1) + ',' + y2.toFixed(1) + ' ' + (bx + px * hw).toFixed(1) + ',' + (by + py * hw).toFixed(1) + ' ' + (bx - px * hw).toFixed(1) + ',' + (by - py * hw).toFixed(1) + '" fill="' + color + '"/>';
  }
  function svgMomentArc(cx, cy, r, color, label, lblX, lblY, anchor) {
    var a1 = -140 * Math.PI / 180, a2 = -30 * Math.PI / 180;
    var x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
    var x2 = cx + r * Math.cos(a2), y2 = cy + r * Math.sin(a2);
    // 顺时针末端切向角
    var tx = -Math.sin(a2), ty = Math.cos(a2);
    var px = -ty, py = tx, hl = 7, hw = 3;
    var bx = x2 - tx * hl, by = y2 - ty * hl;
    var s = '<path d="M ' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' A ' + r.toFixed(1) + ' ' + r.toFixed(1) + ' 0 0 1 ' + x2.toFixed(1) + ' ' + y2.toFixed(1) + '" fill="none" stroke="' + color + '" stroke-width="1.9"/>';
    s += '<polygon points="' + x2.toFixed(1) + ',' + y2.toFixed(1) + ' ' + (bx + px * hw).toFixed(1) + ',' + (by + py * hw).toFixed(1) + ' ' + (bx - px * hw).toFixed(1) + ',' + (by - py * hw).toFixed(1) + '" fill="' + color + '"/>';
    if (label) {
      s += '<text x="' + lblX.toFixed(1) + '" y="' + lblY.toFixed(1) + '" text-anchor="' + (anchor || "start") + '" fill="' + color + '" font-size="10" font-weight="700">' + esc(label) + '</text>';
    }
    return s;
  }

  /* ==================== 1. 钢柱脚 (steel_base: PKPM/YJK 平板铰接 / 平板刚接 / 靴梁刚接 · H型 / 矩形钢管) ==================== */

  function defaultSteelBaseParams() {
    return {
      baseType: "fixed",       // 'fixed' (刚接) | 'pinned' (铰接)
      baseStyle: "boot",       // 'boot' (靴梁式刚接) | 'plate' (平板式刚接/铰接)
      colSecType: "H",         // 'H' (H型钢柱) | 'box' (矩形/方钢管柱)
      calcMethod: "elastic",   // 'elastic' (比拟混凝土平截面弹性法) | 'plastic' (极限设计矩形压区法)
      autoSize: false,         // true: 根据内力自动优选底板L×B×t、锚栓数量/直径与加劲肋
      grade: "Q355",
      conc: "C30",
      betaL: 1.25,             // 混凝土局部承压提高系数 βl
      // 柱截面参数（H型钢: Hc×Bc×tw×tf；矩形钢管: Hc×Bc×壁厚tf）
      Hc: 400, Bc: 250, tw: 10, tf: 14,
      // 底板尺寸
      Lbase: 680,              // 底板沿弯矩方向长度 L mm
      Bbase: 460,              // 底板宽度 B mm
      tBase: 24,               // 底板厚度 t mm
      // 柱底与底板连接焊缝（GB 50017 §12.7.3）
      milledEnd: true,         // 柱端铣平顶紧（受压侧焊缝按15%压力验算）
      colWeldType: "butt",     // 'butt' (翼缘全熔透坡口+腹板角焊缝) | 'fillet' (周边双面角焊缝)
      colHf: 8,                // 柱与底板角焊缝焊脚 hf mm
      // 锚栓参数
      anchorLayout: "two_side",// 'two_side' (双侧对称) | 'four_side' (四周环形) | 'inner_pin' (H柱翼缘内锚)
      anchorMat: "Q235",       // 'Q235' | 'Q355' | '5.8' | '8.8'
      anchorD: 30,
      nAnchorSide: 2,          // 每侧锚栓根数（1~4）
      anchorEdge: 65,          // 锚栓中心至底板边缘距离 e_a mm
      washerT: 16,             // 平板式锚栓垫板厚度 mm
      // 靴梁式刚接专属参数（两块平行于腹板的通长主靴梁 + 横隔板 + 锚栓支承托座盖板）
      bootH: 320,              // 主靴梁根部高度 h_boot mm（端部梯形斜切至 ~0.58h）
      bootT: 14,               // 两块主靴梁板厚 t_boot mm（贴焊于柱两翼缘侧端面）
      bootHf: 8,               // 主靴梁与柱翼缘 4 条竖向连接角焊缝 hf mm
      bootTopT: 22,            // 锚栓支承托座盖板（顶板）厚度 t_top mm
      bootBoxS: 120,           // 靴梁外侧托座肋板净距 s_box mm
      // 平板式加劲肋 / 靴梁横隔板参数（加劲板数量与锚栓数量联动防冲突）
      useStiffener: true,      // 平板式是否设竖向加劲肋
      nStiffSide: "auto",      // 每侧翼缘外加劲肋道数：'auto'(按锚栓数自动错位匹配) | '1' | '2' | '3' | '4'
      stiffH: 220,             // 平板式加劲肋高度 h_st mm
      stiffT: 12,              // 加劲肋 / 横隔板厚度 t_st mm
      stiffHf: 8,              // 加劲肋 / 横隔板角焊缝焊脚 hf mm
      groutT: 50,              // 二次灌浆层厚度 mm
      // 水平剪力与抗剪键（GB 51022 §10.2.15 / GB 50017 §12.7.4）
      muFric: 0.40,
      useShearKey: true,
      keyH: 100,               // 抗剪键截面高度（顺剪方向）mm
      keyD: 80,                // 抗剪键埋入基础深度 mm
      keyTw: 10,               // 抗剪键腹板/板厚 mm
      keyB: 160,               // 抗剪键受压宽（垂剪方向）mm
      keyHf: 8,                // 抗剪键与底板连接角焊缝焊脚 hf mm
      // 柱底内力设计值（N > 0 受压 / N < 0 上拔）
      N: 360,                  // kN
      M: 120,                  // kN·m
      V: 110                   // kN
    };
  }

  function calcSteelBase(raw) {
    var hasRaw = !!(raw && typeof raw === "object");
    if (hasRaw && raw.autoSize === true && !raw._skipAuto) {
      var optRun = autoDesignSteelBase(raw);
      var resOpt = optRun.result;
      resOpt.autoDesigned = true;
      resOpt.autoSummary = optRun.summary;
      resOpt.params = Object.assign({}, resOpt.params, { autoSize: true });
      return resOpt;
    }
    var p = Object.assign(defaultSteelBaseParams(), raw || {});
    var isFixed = p.baseType !== "pinned";
    var isBox = p.colSecType === "box";
    var calcMethod = p.calcMethod === "plastic" ? "plastic" : "elastic";

    // 柱脚构造型式严格归一化：铰接柱脚强制为平板式（绝不使用靴梁！）
    var baseStyle;
    if (!isFixed) {
      baseStyle = "plate";
    } else if (hasRaw && (raw.baseStyle === "plate" || raw.baseStyle === "boot")) {
      baseStyle = raw.baseStyle;
    } else if (hasRaw && (raw.useBoot === false || raw.useStiffener === false)) {
      baseStyle = "plate";
    } else {
      baseStyle = p.baseStyle === "plate" ? "plate" : "boot";
    }
    var isBoot = isFixed && (baseStyle === "boot");
    var useStiff = isBoot
      ? true
      : (isFixed
        ? (hasRaw && raw.useStiffener != null ? !!raw.useStiffener : (p.useStiffener !== false))
        : (hasRaw && raw.useStiffener != null ? !!raw.useStiffener : false));
    var useBoot = isBoot;

    var mat = STEEL_MAT[p.grade] || STEEL_MAT.Q355;
    var ffw = WELD_FF[p.grade] || 200;
    var fc = CONC_FC[p.conc] || CONC_FC.C30;
    var Ec = CONC_EC[p.conc] || CONC_EC.C30;
    var alphaE = ES_STEEL / Ec; // 精确换算弹性模量比 Es/Ec（C30=6.87）
    var am = ANCHOR_MAT[p.anchorMat] || ANCHOR_MAT.Q235;

    var Hc = Math.max(150, num(p.Hc, 400));
    var Bc = Math.max(120, num(p.Bc, 250));
    var tf = Math.max(6, num(p.tf, 14));
    var tw = isBox ? tf : Math.max(5, num(p.tw, 10));

    var bootH = clamp(num(p.bootH, 320), 160, 750);
    var bootHEnd = Math.max(130, Math.round(bootH * 0.56));
    var bootT = clamp(num(p.bootT, 14), 8, 40);
    var bootHf = clamp(num(p.bootHf, 8), 4, 20);
    var bootTopT = clamp(num(p.bootTopT, 22), 12, 50);
    var bootBoxS = clamp(num(p.bootBoxS, 120), 70, 260);

    var stiffH = isBoot ? bootH : clamp(num(p.stiffH, 220), 100, 600);
    var stiffT = clamp(num(p.stiffT, 12), 6, 40);
    var stiffHf = clamp(num(p.stiffHf, 8), 4, 20);
    var groutT = clamp(num(p.groutT, 50), 20, 120);
    var betaL = clamp(num(p.betaL, 1.25), 1.0, 2.0);
    var mu = clamp(num(p.muFric, 0.40), 0.20, 0.60);

    // 底板尺寸（靴梁式底板宽度至少包住柱宽 + 两侧贴焊主靴梁厚度 + 施焊余量）
    var Ldef = isFixed ? (isBoot ? 680 : 660) : (isBox ? (Hc + 160) : (Hc + 100));
    var Bdef = isFixed ? (isBoot ? 460 : 440) : (Bc + 100);
    var tDef = isFixed ? (isBoot ? 24 : 28) : 20;
    var minBForCol = isBoot ? (Bc + 2 * bootT + 32) : (Bc + 40);
    var L = Math.max(Hc + 40, hasRaw && raw.Lbase != null ? num(raw.Lbase, Ldef) : (isFixed ? num(p.Lbase, Ldef) : Math.min(num(p.Lbase, Ldef), Ldef)));
    var B = Math.max(minBForCol, hasRaw && raw.Bbase != null ? num(raw.Bbase, Bdef) : (isFixed ? num(p.Bbase, Bdef) : Math.min(num(p.Bbase, Bdef), Bdef)));
    var tBase = Math.max(12, hasRaw && raw.tBase != null ? num(raw.tBase, tDef) : num(p.tBase, tDef));
    var dA = Number(p.anchorD) || (isFixed ? 30 : 24);
    var Ae = ANCHOR_BOLT_AREA[dA] || 561;
    var nSide = clamp(Math.round(num(p.nAnchorSide, 2)), 1, 4);
    var edgeA = clamp(num(p.anchorEdge, isFixed ? 65 : 50), 35, 160);
    var washerT = clamp(num(p.washerT, 16), 8, 40);
    var dHoleBase = dA + 6;
    var bWasher = Math.max(Math.round(2.4 * dA), dHoleBase + 36); // 方形锚栓垫板边长 mm

    var layout = (hasRaw && raw.anchorLayout) ? raw.anchorLayout : (!isFixed && !isBox ? "inner_pin" : (p.anchorLayout || "two_side"));
    if (isBox && layout === "inner_pin") { layout = "two_side"; }
    if (isFixed && layout === "inner_pin") { layout = "two_side"; }

    var milledEnd = p.milledEnd !== false;
    var colWeldType = (hasRaw && raw.colWeldType) ? raw.colWeldType : (isFixed ? (p.colWeldType || "butt") : "fillet");
    var colHf = clamp(num(p.colHf, 8), 4, 22);

    var N = num(p.N, 360);
    var M = isFixed ? Math.abs(num(p.M, 120)) : 0;
    var V = Math.abs(num(p.V, 110));

    /* ---- 0. 锚栓、加劲板/隔板与主靴梁协同排布（彻底杜绝肋栓打架，精确计算净距） ---- */
    // 主靴梁真实位置（仅 isBoot）：两块平行于柱腹板（沿 x 贯通全长 L）的主靴梁，贴焊在柱两翼缘上下侧端面 y = ±[Bc/2, Bc/2 + bootT]
    var yBootInner = Bc * 0.5;
    var yBootOuter = Bc * 0.5 + bootT;
    var cBootWing = Math.max(0, B * 0.5 - yBootOuter); // 主靴梁外侧底板悬挑宽 mm
    var clearBoltPlateMin = Math.ceil(Math.max(bWasher * 0.5 + stiffHf + 6, 1.35 * dA)); // 锚栓中心至板面最小净距
    var clearBoltRibMin = Math.ceil(stiffT * 0.5 + clearBoltPlateMin);                   // 锚栓中心至加劲肋中心最小距离

    var anchors = [];
    var aDist = L * 0.5 - edgeA;
    var nSideY = 0;
    var sideBoltXs = [];
    var boltYsMain = [];
    var bootAnchorPlacement = "none"; // 'between_boots' | 'outside_boots' | 'mixed_boots'

    if (layout === "inner_pin") {
      // H型钢铰接内锚：位于柱两翼缘内侧、腹板两侧
      var xIn = clamp(Math.min(Hc * 0.5 - tf - Math.max(35, 1.3 * dA), Hc * 0.24), 35, Math.max(40, Hc * 0.5 - tf - 25));
      var yIn = clamp(Math.max(tw * 0.5 + Math.max(35, 1.5 * dA), Bc * 0.26), 35, Math.max(40, Bc * 0.5 - 25));
      if (nSide === 1) {
        aDist = 0;
        boltYsMain = [-yIn, yIn];
        anchors.push({ x: 0, y: -yIn, role: "inner" }, { x: 0, y: yIn, role: "inner" });
      } else {
        aDist = xIn;
        boltYsMain = [-yIn, yIn];
        for (var iIn = 0; iIn < nSide; iIn++) {
          var xi = -xIn + iIn * (2 * xIn / (nSide - 1));
          anchors.push({ x: xi, y: -yIn, role: "inner" }, { x: xi, y: yIn, role: "inner" });
        }
      }
    } else if (isBoot) {
      // 【靴梁式刚接锚栓排布】：避开 y ∈ [yBootInner, yBootOuter] 的两道通长主靴梁！
      var canOuter = cBootWing >= (clearBoltPlateMin + Math.max(30, 1.2 * dA));
      var yOutBoot = clamp(B * 0.5 - edgeA, yBootOuter + clearBoltPlateMin, Math.max(yBootOuter + clearBoltPlateMin, B * 0.5 - 35));
      var yInBoot2 = clamp(yBootInner - clearBoltPlateMin, 1.5 * dA, Math.max(1.5 * dA, yBootInner - 28));
      if (nSide === 1) {
        boltYsMain = [0];
        bootAnchorPlacement = "between_boots";
      } else if (nSide === 2) {
        // 若主靴梁外侧翼板足够宽且外置锚栓边距充足，则置于两主靴梁外侧托座；否则置于两主靴梁之间横梁盖板上！
        if (canOuter && (B * 0.5 - edgeA >= yBootOuter + clearBoltPlateMin - 2)) {
          boltYsMain = [-(B * 0.5 - edgeA), (B * 0.5 - edgeA)];
          bootAnchorPlacement = "outside_boots";
        } else {
          boltYsMain = [-yInBoot2, yInBoot2];
          bootAnchorPlacement = "between_boots";
        }
      } else if (nSide === 3) {
        boltYsMain = [-yOutBoot, 0, yOutBoot];
        bootAnchorPlacement = "mixed_boots";
      } else {
        boltYsMain = [-yOutBoot, -yInBoot2, yInBoot2, yOutBoot];
        bootAnchorPlacement = "mixed_boots";
      }
      boltYsMain.forEach(function (yb) {
        var boxLoc = Math.abs(yb) < yBootInner ? "in" : "out";
        anchors.push({ x: -aDist, y: yb, role: "left", boxLoc: boxLoc }, { x: aDist, y: yb, role: "right", boxLoc: boxLoc });
      });
      if (layout === "four_side") {
        nSideY = Math.max(1, nSide - 1);
        var xSpan4B = Math.max(80, L - 2 * edgeA);
        var ySideBoot = Math.max(yBootOuter + clearBoltPlateMin, B * 0.5 - edgeA);
        for (var j4B = 1; j4B <= nSideY; j4B++) {
          var x4B = -xSpan4B * 0.5 + j4B * (xSpan4B / (nSideY + 1));
          sideBoltXs.push(x4B);
          anchors.push({ x: x4B, y: -ySideBoot, role: "side", boxLoc: "out" }, { x: x4B, y: ySideBoot, role: "side", boxLoc: "out" });
        }
      }
    } else {
      // 【平板式锚栓排布】（双侧对称 / 四周环形）
      var yBMax = Math.max(0, B * 0.5 - edgeA);
      if (nSide === 1) {
        boltYsMain = [0];
      } else {
        for (var i2 = 0; i2 < nSide; i2++) {
          boltYsMain.push(-yBMax + i2 * (2 * yBMax / (nSide - 1)));
        }
      }
      boltYsMain.forEach(function (yb) {
        anchors.push({ x: -aDist, y: yb, role: "left" }, { x: aDist, y: yb, role: "right" });
      });
      if (layout === "four_side") {
        nSideY = Math.max(1, nSide - 1);
        var xSpan4 = Math.max(80, L - 2 * edgeA);
        for (var j4 = 1; j4 <= nSideY; j4++) {
          var x4 = -xSpan4 * 0.5 + j4 * (xSpan4 / (nSideY + 1));
          sideBoltXs.push(x4);
          anchors.push({ x: x4, y: -B * 0.5 + edgeA, role: "side" }, { x: x4, y: B * 0.5 - edgeA, role: "side" });
        }
      }
    }
    var nTotAnch = anchors.length;

    // 计算平板式加劲肋精确坐标（ribYs: 翼缘外沿 x 向竖肋；transRibXs: 腹板间沿 y 向横向肋；flangeExtRibXs: H柱翼缘端外延至板边 ±B/2 的 y 向加劲肋）或靴梁式横隔板坐标
    var ribYs = [];
    var transRibXs = [];
    var flangeExtRibXs = [];
    var diaphInXs = [];   // 靴梁间内横隔板 x 坐标
    var diaphOutXs = [];  // 靴梁外侧横向肋板 x 坐标
    var nStiffMode = String(p.nStiffSide == null ? "auto" : p.nStiffSide);
    var yRibLim = Math.max(0, Bc * 0.5 - stiffT * 0.5); // 翼缘外 x 向加劲肋必须落在柱翼缘宽度 Bc 内才能与柱翼缘焊接

    function minDistArr(arrA, arrB) {
      if (!arrA.length || !arrB.length) { return 9999; }
      var md = 9999;
      for (var ia = 0; ia < arrA.length; ia++) {
        for (var ib = 0; ib < arrB.length; ib++) {
          var d = Math.abs(arrA[ia] - arrB[ib]);
          if (d < md) { md = d; }
        }
      }
      return md;
    }

    if (isBoot) {
      // 靴梁式横隔板布置（两道主靴梁平行于柱腹板沿 X 贯通全长 L，位于 y = ±[Bc/2, Bc/2+bootT]）：
      // 1) 两主靴梁之间：左右两端封口横隔板 x = ±(L/2 - stiffT/2)（位于顶盖板下方，闭合双主靴梁防止侧扭失稳）；箱形柱另在柱壁处对位闭合
      var xEndDiaph = Math.max(Hc * 0.5 + 25, L * 0.5 - stiffT * 0.5);
      diaphInXs.push(-xEndDiaph, xEndDiaph);
      // 若外挑较长且锚栓位于靴梁间，在锚栓内侧与柱翼缘之间增设内隔板（避开锚栓孔与螺母）
      var xInnerBoxD = aDist - Math.max(bWasher * 0.55, clearBoltPlateMin) - stiffT * 0.5;
      if (xInnerBoxD >= Hc * 0.5 + 28) {
        diaphInXs.push(-xInnerBoxD, xInnerBoxD);
      }
      diaphInXs.sort(function (a, b) { return a - b; });
      // 2) 两主靴梁外侧翼板（当 cBootWing > 20mm 时）：对齐柱两翼缘 x = ±(Hc/2 - tf/2) 设横向悬臂隔板；若无 x=0 侧锚栓再加 x=0 中肋
      if (cBootWing > 20) {
        var xFl = Hc * 0.5 - tf * 0.5;
        var candOut = [-xFl, xFl];
        if (minDistArr([0], sideBoltXs) >= clearBoltRibMin) { candOut.push(0); }
        // 若外侧也有主锚栓 (x = ±aDist)，还在外侧锚栓旁配托座肋板（不与 ±aDist 碰撞）
        candOut.forEach(function (xo) {
          var hitOuterMain = boltYsMain.some(function (yb) { return Math.abs(yb) > yBootOuter; }) && (Math.abs(Math.abs(xo) - aDist) < clearBoltRibMin);
          if (!hitOuterMain && minDistArr([xo], sideBoltXs) >= clearBoltRibMin) {
            diaphOutXs.push(xo);
          }
        });
        diaphOutXs.sort(function (a, b) { return a - b; });
      }
    } else if (useStiff) {
      // 平板式加劲肋：根据 nStiffSide ('auto' 或 '1'..'4') 与锚栓数量 nSide 自动错位布置
      var yBM = boltYsMain.length ? Math.abs(boltYsMain[boltYsMain.length - 1]) : 0;
      if (layout === "inner_pin") {
        // 铰接内锚若显式开启短加劲肋：腹板延长线 y=0 设 1 道（与 ±yIn 内锚完全错开）
        ribYs = [0];
      } else if (nStiffMode === "auto") {
        if (nSide === 1) {
          // 1 栓在 y=0 → 2 道对称肋夹在两侧
          var yR1 = Math.max(Math.min(yRibLim, Bc * 0.42), Math.min(yRibLim, clearBoltRibMin));
          ribYs = [-yR1, yR1];
        } else if (nSide === 2) {
          // 2 栓在 ±yBM：若翼缘端肋 ±yRibLim 与锚栓垫板净距充足则设 3 道肋 [-yRibLim,0,+yRibLim]；否则自动设 1 道腹板延长中肋 [0] 避免碰撞！
          if (Math.abs(yBM - yRibLim) >= clearBoltRibMin) {
            ribYs = [-yRibLim, 0, yRibLim];
          } else {
            ribYs = [0];
          }
        } else if (nSide === 3) {
          // 3 栓在 [-yBM, 0, +yBM] → 2 道肋置于栓间中点 ±min(yRibLim, yBM/2)
          var yR3 = Math.min(yRibLim, yBM * 0.5);
          ribYs = [-yR3, yR3];
        } else {
          // 4 栓在 [-yBM, -yBM/3, +yBM/3, +yBM] → 3 道栓间肋置于 [-2yBM/3, 0, +2yBM/3]（若落在柱翼缘内且净距充足）或 1 道中肋 [0]
          var yR4 = (2 * yBM) / 3;
          if (yR4 <= yRibLim + 1e-3 && (yBM / 3) >= clearBoltRibMin) {
            ribYs = [-yR4, 0, yR4];
          } else {
            ribYs = [0];
          }
        }
      } else {
        var nReq = clamp(parseInt(nStiffMode, 10) || 2, 1, 4);
        if (nReq === 1) {
          ribYs = [0];
        } else if (nReq === 2) {
          var yM2 = (nSide === 3) ? Math.min(yRibLim, yBM * 0.5) : (nSide === 4 ? Math.min(yRibLim, (2 * yBM) / 3) : yRibLim);
          ribYs = [-yM2, yM2];
        } else if (nReq === 3) {
          var yM3 = (nSide === 4 && (2 * yBM / 3) <= yRibLim) ? (2 * yBM / 3) : yRibLim;
          ribYs = [-yM3, 0, yM3];
        } else {
          ribYs = [-yRibLim, -yRibLim / 3, yRibLim / 3, yRibLim];
        }
      }
      // 横向（沿 y）加劲肋：避开 four_side 的侧边锚栓 sideBoltXs 及 inner_pin 单排内锚 x=0！
      var xRibLim = isBox ? (Hc * 0.5 - stiffT * 0.5) : (Hc * 0.5 - tf - stiffT * 0.5);
      if (layout === "inner_pin") {
        transRibXs = (nSide === 1) ? [] : [0];
      } else if (sideBoltXs.length === 0) {
        transRibXs = isBox ? [-xRibLim, 0, xRibLim] : [0];
      } else if (sideBoltXs.length === 1) {
        // 侧边单栓在 x=0 → 两侧对称设 2 道横肋，避开 x=0！
        var xT2 = isBox ? xRibLim : Math.min(xRibLim, Math.max(clearBoltRibMin, Hc * 0.25));
        transRibXs = [-xT2, xT2];
      } else if (sideBoltXs.length === 2) {
        transRibXs = isBox ? [-xRibLim, 0, xRibLim].filter(function (xr) { return minDistArr([xr], sideBoltXs) >= clearBoltRibMin; }) : [0];
      } else {
        var xT3 = Math.min(xRibLim, Math.abs(sideBoltXs[sideBoltXs.length - 1]) * 0.5);
        transRibXs = [-xT3, xT3];
      }
      // H型钢平板加劲肋：沿柱两翼缘延长线 x = ±(Hc/2 - tf/2)，从翼缘端 y = ±Bc/2 外延至底板边缘 y = ±B/2，消除翼缘外侧悬挑！
      var cantBPre = Math.max(0, (B - Bc) * 0.5);
      if (!isBox && layout !== "inner_pin" && cantBPre > 12) {
        var xFlExt = Hc * 0.5 - tf * 0.5;
        [-xFlExt, xFlExt].forEach(function (xf) {
          if (sideBoltXs.length === 0 || minDistArr([xf], sideBoltXs) >= clearBoltRibMin) {
            flangeExtRibXs.push(xf);
          }
        });
      }
    }

    // 校验肋板/靴梁与锚栓、垫板及扳手操作空间是否干涉 + 锚栓间距 >= 3d
    var minBoltSpace = 9999;
    if (boltYsMain.length >= 2) {
      for (var ibs = 0; ibs < boltYsMain.length - 1; ibs++) {
        minBoltSpace = Math.min(minBoltSpace, Math.abs(boltYsMain[ibs + 1] - boltYsMain[ibs]));
      }
    }
    var minBoltPlateClear = 9999;
    var clearanceReq = clearBoltRibMin;
    var ribOnFlangeOk = true;
    if (isBoot) {
      clearanceReq = clearBoltPlateMin;
      boltYsMain.forEach(function (yb) {
        var ay = Math.abs(yb);
        // 距离主靴梁内壁 yBootInner 或外壁 yBootOuter 的净距
        var dToBoot = (ay < yBootInner) ? (yBootInner - ay) : (ay > yBootOuter ? (ay - yBootOuter) : 0);
        minBoltPlateClear = Math.min(minBoltPlateClear, dToBoot);
      });
    } else if (useStiff) {
      if (layout === "inner_pin") {
        var inBoltXs = [];
        anchors.forEach(function (a) { inBoltXs.push(a.x); });
        minBoltPlateClear = Math.min(minDistArr(boltYsMain, ribYs), minDistArr(inBoltXs, transRibXs));
      } else {
        minBoltPlateClear = Math.min(minDistArr(boltYsMain, ribYs), minDistArr(sideBoltXs, transRibXs));
        if (flangeExtRibXs.length > 0) {
          minBoltPlateClear = Math.min(minBoltPlateClear, minDistArr(sideBoltXs, flangeExtRibXs));
          // 若主锚栓位于翼缘端外侧 |y| > Bc/2 - clearanceReq，也校核其与翼缘外延加劲肋的 x 向净距
          var outMainXs = [];
          anchors.forEach(function (a) {
            if ((a.role === "left" || a.role === "right") && Math.abs(a.y) > Bc * 0.5 - clearBoltRibMin * 0.5) {
              outMainXs.push(a.x);
            }
          });
          if (outMainXs.length > 0) {
            minBoltPlateClear = Math.min(minBoltPlateClear, minDistArr(outMainXs, flangeExtRibXs));
          }
        }
      }
      ribYs.forEach(function (yr) {
        if (Math.abs(yr) > yRibLim + 1.0) { ribOnFlangeOk = false; }
      });
    }
    var boltSpaceMin = 3 * dA;
    var boltSpaceOk = boltYsMain.length < 2 || (minBoltSpace >= boltSpaceMin - 1e-3);
    var boltRibClearOk = (!isBoot && !useStiff) || (minBoltPlateClear >= clearanceReq - 1e-3);
    var layoutClearOk = boltSpaceOk && boltRibClearOk && ribOnFlangeOk;

    // 1. 基础混凝土局部承压与受拉锚栓力（支持 PKPM 比拟混凝土弹性法 & 极限平衡矩形压区法）
    var fcLocal = betaL * fc;
    var e0 = (N > 1e-3) ? (M * 1e3 / N) : 9999; // mm
    var pMax = 0, pMin = 0, yComp = L, NtTotal = 0, compMode = "uniform", Cconc = Math.max(0, N * 1000);
    var cArm = L * 0.5 + aDist;
    if (!isFixed) {
      if (N >= 0) {
        pMax = (N * 1000) / (L * B);
        pMin = pMax;
        yComp = L;
        Cconc = N * 1000;
        compMode = "uniform";
      } else {
        NtTotal = -N;
        yComp = 0;
        Cconc = 0;
        compMode = "uplift";
      }
    } else if (N >= 0 && e0 <= L / 6) {
      pMax = (N * 1000 / (L * B)) * (1 + 6 * e0 / L);
      pMin = (N * 1000 / (L * B)) * (1 - 6 * e0 / L);
      yComp = L;
      Cconc = N * 1000;
      compMode = "trapezoid";
    } else {
      var momAboutBolt = M * 1e6 + N * 1e3 * aDist;
      if (momAboutBolt <= 0 && N < 0) {
        // 全截面拉弯上拔：受拉较大侧承受 (-N/2) + M/(2a)
        NtTotal = (-N * 0.5) + (M * 1e3) / Math.max(2 * aDist, 1);
        yComp = 0;
        Cconc = 0;
        compMode = "uplift";
      } else if (N > 0 && (M * 1e6 <= N * 1e3 * (L * 0.5 - cArm / 3))) {
        // 偏心脱空但受压区覆盖锚栓线，锚栓不受拉
        compMode = "partial_no_tens";
        yComp = clamp(3 * (L * 0.5 - e0), cArm, L);
        pMax = (2 * N * 1000) / Math.max(B * yComp, 1);
        Cconc = N * 1000;
        NtTotal = 0;
      } else if (calcMethod === "plastic") {
        // PKPM 极限平衡法（塑性矩形压区）：假定大偏心受压区混凝土达到 βl·fc 矩形应力块，并校核界限受压区高度 x ≤ 0.55·h0 防止受压脆性压碎
        compMode = "tension_anchor";
        var xLimPl = 0.55 * cArm;
        var disc = cArm * cArm - (2 * momAboutBolt) / Math.max(B * fcLocal, 1);
        if (disc >= 0) {
          var xRawPl = clamp(cArm - Math.sqrt(disc), 8, cArm);
          if (xRawPl <= xLimPl + 1e-4) {
            yComp = xRawPl;
            Cconc = momAboutBolt / Math.max(cArm - 0.5 * yComp, 20);
            pMax = Cconc / Math.max(B * yComp, 1);
          } else {
            // 超过界限压区高度 x > 0.55·h0：锚栓尚未屈服而压区混凝土已超限，按界限压区反算所需压应力（触发 > fcLocal 超限）
            yComp = xRawPl;
            pMax = momAboutBolt / Math.max(B * xLimPl * (cArm - 0.5 * xLimPl), 1);
            Cconc = momAboutBolt / Math.max(cArm - 0.5 * Math.min(yComp, cArm * 0.85), 20);
          }
        } else {
          yComp = cArm;
          pMax = (2 * momAboutBolt) / Math.max(B * cArm * cArm, 1);
          Cconc = momAboutBolt / Math.max(0.5 * cArm, 20);
        }
        NtTotal = Math.max(0, Cconc - N * 1000) / 1000;
      } else {
        // PKPM 比拟混凝土弹性换算截面法：二分精确求解平截面三次方程 G(y) = 0
        compMode = "tension_anchor";
        var AsTens = Math.max(1, nSide) * Ae;
        var gFunc = function (y) {
          return 0.5 * B * y * y * (M * 1e6 - N * 1e3 * L * 0.5 + N * 1e3 * y / 3) -
            alphaE * AsTens * (cArm - y) * momAboutBolt;
        };
        var lo = 1.0, hi = Math.max(20, cArm - 0.5);
        for (var it = 0; it < 48; it++) {
          var mid = 0.5 * (lo + hi);
          if (gFunc(mid) < 0) { lo = mid; } else { hi = mid; }
        }
        yComp = clamp(0.5 * (lo + hi), 20, cArm - 1);
        Cconc = momAboutBolt / Math.max(cArm - yComp / 3, 30);
        pMax = (2 * Cconc) / Math.max(B * yComp, 1);
        NtTotal = Math.max(0, Cconc - N * 1000) / 1000;
      }
    }
    var concOk = pMax <= fcLocal + 1e-4;

    // 2. 锚栓抗拉、边距与最小锚固深度验算
    var nTensEff = (!isFixed && compMode === "uplift") ? nTotAnch : nSide;
    var NtBolt = NtTotal / Math.max(nTensEff, 1);
    var capBoltT = am.fta * Ae / 1000; // kN
    var boltOk = NtBolt <= capBoltT + 1e-4;
    var laMin = Math.max(200, am.laMul * dA);
    var anchorEdgeMin = Math.max(2 * dA, 40);
    var anchorEdgeOk = (layout === "inner_pin") || (edgeA >= anchorEdgeMin - 1e-3);

    // 3. 底板区格划分与厚度计算（严格按 铰接平板 / 刚接平板 / 刚接靴梁 三种不同力学模型划分！）
    var cantL = Math.max(15, (L - Hc) * 0.5);
    var cantB = Math.max(15, (B - Bc) * 0.5);
    var panels = [];

    function addPanel4(name, s1, s2, pUse) {
      var a1 = Math.max(s1, s2), b1 = Math.min(s1, s2);
      var ratio = a1 / Math.max(b1, 1);
      var alpha = interpTable(ALPHA4_TBL, ratio);
      var M_p = alpha * pUse * b1 * b1;
      panels.push({ name: name, type: "四边支承", a1: a1, b1: b1, ratio: ratio, coeffName: "α", coeff: alpha, p: pUse, M: M_p, tReq: Math.sqrt(6 * M_p / mat.f) });
    }
    function addPanel3(name, freeEdgeA1, depthB1, pUse) {
      var a1 = Math.max(10, freeEdgeA1), b1 = Math.max(10, depthB1);
      var ratio = b1 / a1;
      var beta = interpTable(BETA3_TBL, ratio);
      var M_p = Math.min(beta * pUse * a1 * a1, 0.5 * pUse * b1 * b1);
      panels.push({ name: name, type: "三边支承", a1: a1, b1: b1, ratio: ratio, coeffName: "β", coeff: beta, p: pUse, M: M_p, tReq: Math.sqrt(6 * M_p / mat.f) });
    }
    function addPanel2(name, c1, c2, pUse) {
      var s1 = Math.max(10, c1), s2 = Math.max(10, c2);
      var cEff = (s1 * s2) / Math.sqrt(s1 * s1 + s2 * s2);
      var M_p = 0.5 * pUse * cEff * cEff;
      panels.push({ name: name, type: "两邻边支承", a1: s1, b1: s2, ratio: cEff, coeffName: "ceff", coeff: cEff, p: pUse, M: M_p, tReq: Math.sqrt(6 * M_p / mat.f) });
    }
    function addPanel1(name, cOut, pUse) {
      var c1 = Math.max(10, cOut);
      var M_p = 0.5 * pUse * c1 * c1;
      panels.push({ name: name, type: "一边悬臂", a1: c1, b1: 0, ratio: 0, coeffName: "k", coeff: 0.5, p: pUse, M: M_p, tReq: Math.sqrt(6 * M_p / mat.f) });
    }

    // 压应力分区折减（塑料法压区均布，弹性法按线性位置折减）
    var pEdge = pMax;
    var pInner = compMode === "uniform"
      ? pMax
      : (compMode === "trapezoid"
        ? (pMax + pMin) * 0.5
        : (calcMethod === "plastic"
          ? (yComp > cantL ? pMax : 0)
          : (pMax * clamp((yComp - cantL) / Math.max(yComp, 1), 0.30, 1.0))));

    var cBoltArm = (layout === "inner_pin")
      ? Math.max(20, Math.min((Bc - tw) * 0.25, 45))
      : Math.max(25, aDist - Hc * 0.5);

    // 根据实际 ribYs / 主靴梁 / 横隔板 坐标划分真实底板受压区格！
    if (isBoot) {
      // 【靴梁式刚接底板区格】：两块平行于腹板的主靴梁 (y = ±[Bc/2, Bc/2+bootT]) + 横隔板
      if (isBox) {
        var HcInB = Math.max(40, Hc - 2 * tf), BcInB = Math.max(40, Bc - 2 * tf);
        addPanel4("① 管腔内部区格", HcInB, BcInB, pInner);
      } else {
        // 两主靴梁与柱两翼缘、柱腹板及中隔板围成的内部四边支承区格
        var hHalfIn = Math.max(35, (Hc - 2 * tf - stiffT) * 0.5);
        var bHalfIn = Math.max(25, (Bc - tw) * 0.5);
        addPanel4("① 靴梁与翼缘间内区格", hHalfIn, bHalfIn, pInner);
      }
      // 两主靴梁之间、柱翼缘外侧至端隔板的区格（四边支承：两主靴梁 + 柱翼缘 + 端隔板）
      var xEndD = diaphInXs.length ? Math.abs(diaphInXs[diaphInXs.length - 1]) : (L * 0.5);
      var lSpanOutIn = Math.max(25, Math.min(cantL, xEndD - Hc * 0.5));
      addPanel4("② 两靴梁间外挑区格", Bc, lSpanOutIn, pEdge);
      if (L * 0.5 - xEndD > 18) {
        addPanel3("③ 端隔板外靴梁间区格", Bc, L * 0.5 - xEndD, pEdge);
      }
      // 两主靴梁外侧悬挑翼板（宽 cBootWing = (B - Bc)/2 - bootT）
      if (cBootWing > 12) {
        if (diaphOutXs.length >= 2) {
          var maxSpanOut = 0;
          for (var ido = 0; ido < diaphOutXs.length - 1; ido++) {
            maxSpanOut = Math.max(maxSpanOut, diaphOutXs[ido + 1] - diaphOutXs[ido] - stiffT);
          }
          addPanel3("④ 靴梁外侧隔板间区格", Math.max(40, maxSpanOut), cBootWing, pInner);
          var cCornerX = Math.max(20, L * 0.5 - Math.abs(diaphOutXs[diaphOutXs.length - 1]) - stiffT * 0.5);
          addPanel2("⑤ 靴梁外侧四角区格", cCornerX, cBootWing, pEdge);
        } else {
          addPanel1("④ 靴梁外侧悬挑翼板", cBootWing, pEdge);
        }
      }
    } else if (isBox) {
      var HcIn = Math.max(40, Hc - 2 * tf), BcIn = Math.max(40, Bc - 2 * tf);
      addPanel4("① 管腔内部区格", HcIn, BcIn, pInner);
      if (useStiff && ribYs.length > 0) {
        // 按实际 ribYs 精确统计肋间最大净跨与外侧角区格宽度
        var maxBayY = 0;
        for (var irb = 0; irb < ribYs.length - 1; irb++) {
          maxBayY = Math.max(maxBayY, ribYs[irb + 1] - ribYs[irb] - stiffT);
        }
        if (maxBayY > 15) {
          addPanel3("② 强轴壁外肋间区格", maxBayY, cantL, pEdge);
        }
        var cOutYBox = Math.max(15, B * 0.5 - Math.abs(ribYs[ribYs.length - 1]) - stiffT * 0.5);
        addPanel2("③ 四角外挑角区格", cantL, cOutYBox, pEdge);
        var maxBayX = Hc;
        if (transRibXs.length >= 2) {
          maxBayX = 0;
          for (var itx = 0; itx < transRibXs.length - 1; itx++) {
            maxBayX = Math.max(maxBayX, transRibXs[itx + 1] - transRibXs[itx] - stiffT);
          }
        }
        addPanel3("④ 弱轴壁外肋间区格", Math.max(40, maxBayX), cantB, pInner);
      } else {
        addPanel1("② 强轴壁外悬臂", cantL, pEdge);
        addPanel1("③ 弱轴壁外悬臂", cantB, pInner);
        addPanel1("④ 四角斜向悬臂", 0.707 * (cantL + cantB), pEdge);
      }
    } else {
      var hWeb = Math.max(30, Hc - 2 * tf);
      var bWebHalf = Math.max(20, (B - tw) * 0.5);
      if (useStiff && ribYs.length > 0) {
        // H柱平板带加劲肋：按实际 ribYs 数量（1/2/3/4道）划分肋间三边区格与外侧两邻边角区格！
        var maxBayYH = 0;
        for (var irh = 0; irh < ribYs.length - 1; irh++) {
          maxBayYH = Math.max(maxBayYH, ribYs[irh + 1] - ribYs[irh] - stiffT);
        }
        if (maxBayYH > 15) {
          addPanel3("① 翼缘外肋间区格(" + ribYs.length + "肋)", maxBayYH, cantL, pEdge);
        }
        var cOutYH = Math.max(15, B * 0.5 - Math.abs(ribYs[ribYs.length - 1]) - stiffT * 0.5);
        addPanel2("② 翼缘外角区格(" + ribYs.length + "肋)", cantL, cOutYH, pEdge);
        // 翼缘间腹板侧区格（由两翼缘 + 腹板 + transRibXs 横肋划分）
        var hSubWeb = hWeb;
        if (transRibXs.length === 1 && Math.abs(transRibXs[0]) < 1) {
          hSubWeb = Math.max(35, hWeb * 0.5 - stiffT * 0.5);
        } else if (transRibXs.length >= 2) {
          var tSorted = transRibXs.slice().sort(function (a, b) { return a - b; });
          var edgeBayW = Math.max(35, hWeb * 0.5 - Math.abs(tSorted[tSorted.length - 1]) - stiffT * 0.5);
          var midBayW = 35;
          for (var itw = 0; itw < tSorted.length - 1; itw++) {
            midBayW = Math.max(midBayW, tSorted[itw + 1] - tSorted[itw] - stiffT);
          }
          hSubWeb = Math.max(edgeBayW, midBayW);
        }
        addPanel3("③ 翼缘间腹板侧区格", hSubWeb, bWebHalf, pInner);
        if (flangeExtRibXs.length >= 2 && cantB > 12) {
          addPanel2("④ 翼缘侧板边角区格", cantL, cantB, pEdge);
        }
      } else {
        // 纯平板式（铰接默认 / 无肋平板刚接）
        addPanel1("① 翼缘外悬臂区格", cantL, pEdge);
        addPanel3("② 翼缘间腹板区格", hWeb, bWebHalf, pInner);
        addPanel1("③ 翼缘外侧悬挑", cantB, pInner);
      }
    }

    // 受拉锚栓引起的底板反弯：
    // - 靴梁式刚接：锚栓拉力由两主靴梁间的支承盖板或外侧托座顶板承担并直接传给主靴梁，底板无受拉悬臂反弯！
    // - 平板式（刚接或铰接上拔）：锚栓直接压在底板上，根据锚栓至柱翼缘和邻近加劲肋的实际距离计算反弯！
    var MbTens = 0;
    var washerCalc = null;
    if (!isBoot) {
      var bEffBolt = Math.min(B / Math.max(nSide, 1), Math.max(100, 2 * cBoltArm + bWasher));
      if (NtBolt > 1e-4) {
        if (useStiff && ribYs.length > 0) {
          var dToNearRib = minDistArr(boltYsMain, ribYs);
          var k3Rib = clamp(1 / (1 + 1.2 * Math.pow(cBoltArm / Math.max(dToNearRib * 1.6, 70), 2)), 0.52, 0.90);
          MbTens = k3Rib * (NtBolt * 1000 * cBoltArm) / Math.max(bEffBolt, 1);
          panels.push({
            name: "④ 受拉锚栓底板反弯(" + ribYs.length + "肋)",
            type: "加劲板分担反弯",
            a1: cBoltArm, b1: dToNearRib, ratio: k3Rib, coeffName: "k3", coeff: k3Rib, p: NtBolt,
            M: MbTens, tReq: Math.sqrt(6 * MbTens / mat.f)
          });
        } else {
          var kArm = (layout === "inner_pin") ? 0.70 : 1.00;
          MbTens = kArm * (NtBolt * 1000 * cBoltArm) / Math.max(bEffBolt, 1);
          panels.push({
            name: layout === "inner_pin" ? "④ 上拔锚栓底板局部弯曲" : "④ 受拉锚栓底板悬臂反弯",
            type: layout === "inner_pin" ? "内锚局部反弯" : "平板悬臂反弯",
            a1: cBoltArm, b1: bEffBolt, ratio: kArm, coeffName: "k", coeff: kArm, p: NtBolt,
            M: MbTens, tReq: Math.sqrt(6 * MbTens / mat.f)
          });
        }
      }
      var MwPad = NtBolt > 1e-4 ? ((NtBolt * 1000 * Math.max(10, dHoleBase * 0.35)) / (4 * Math.max(bWasher, 60))) : 0;
      var tWashReq = Math.max(Math.sqrt(6 * MwPad / mat.f), Math.max(10, Math.ceil(0.45 * dA)));
      washerCalc = {
        bWasher: bWasher, dHoleBase: dHoleBase, tReq: tWashReq, tProv: washerT,
        ok: washerT + 1e-3 >= tWashReq, ratio: tWashReq / Math.max(washerT, 1)
      };
    }

    var ctrlPanel = panels[0];
    var MbComp = 0;
    panels.forEach(function (pn) {
      if (pn.type.indexOf("反弯") < 0) {
        if (pn.M > MbComp) { MbComp = pn.M; }
      }
      if (pn.M > ctrlPanel.M) { ctrlPanel = pn; }
    });
    var MbCtrl = ctrlPanel.M;
    var tReq = Math.sqrt((6 * MbCtrl) / mat.f);
    var tMinConstruct = isFixed ? Math.max(20, tf) : Math.max(16, tf);
    var tOk = tBase + 1e-3 >= Math.max(tReq, tMinConstruct);

    // 3B. 底板刚度与压弯算法适用条件校核（严格区分平截面法与极限法的刚度及构造适用边界！）
    var rigidityOk = true;
    var rigidityRatio = 0;
    var rigidityValTxt = "";
    var rigidityLimTxt = "";
    var rigidityNote = "";
    if (!isFixed) {
      var rPin = Math.max(cantL, cantB) / Math.max(tBase, 1);
      rigidityRatio = rPin / 8.0;
      rigidityOk = rPin <= 8.0 + 1e-4;
      rigidityValTxt = "c/t=" + fx(rPin, 2);
      rigidityLimTxt = "≤8.0 (铰接)";
      rigidityNote = "铰接平板柱脚按轴心均匀受压假定，要求外挑宽厚比 c/t ≤ 8.0 以防边缘卷翘。";
    } else if (isBoot) {
      var rBoot = bootH / Math.max(cantL, 1);
      var rBootNeed = calcMethod === "plastic" ? 1.50 : 1.20;
      rigidityRatio = rBootNeed / Math.max(rBoot, 0.01);
      rigidityOk = rBoot >= rBootNeed - 1e-4;
      rigidityValTxt = "h靴/c=" + fx(rBoot, 2);
      rigidityLimTxt = "≥" + fx(rBootNeed, 2) + (calcMethod === "plastic" ? " (靴梁极限法)" : " (靴梁平截面)");
      rigidityNote = rigidityOk
        ? ("两道平行腹板贯通全长 L 的主靴梁构成高刚度倒T形深梁，满足" + (calcMethod === "plastic"
          ? (compMode === "trapezoid" ? "刚性底板条件（当前小偏心 e₀≤L/6 自动按全截面弹性梯形应力计算）" : "极限平衡法要求的刚性底板与大偏压矩形塑性压区假定")
          : "比拟混凝土法的平截面变形协调假定") + "。")
        : ("主靴梁高度偏小（h靴/c=" + fx(rBoot, 2) + " < " + fx(rBootNeed, 2) + "），不足以保证外挑长悬臂底板整体刚度，请增高主靴梁 h靴 或缩短底板外挑长度。");
    } else if (useStiff && ribYs.length > 0) {
      var rStiff = stiffH / Math.max(cantL, 1);
      var rPlateCT = cantL / Math.max(tBase, 1);
      var maxBayYChk = B * 0.5 - Math.abs(ribYs[ribYs.length - 1]) - stiffT * 0.5;
      for (var irChk = 0; irChk < ribYs.length - 1; irChk++) {
        maxBayYChk = Math.max(maxBayYChk, (ribYs[irChk + 1] - ribYs[irChk] - stiffT) * 0.5);
      }
      var rBayCT = Math.max(10, maxBayYChk) / Math.max(tBase, 1);
      if (calcMethod === "plastic") {
        // 极限平衡法对有肋平板要求严苛的三重高刚度门槛：每侧肋数 >= 2 道 + h肋/c >= 1.5 + 外挑 c/t <= 4.0 + 横向区格半宽厚比 <= 10.0
        var nRibOkPl = ribYs.length >= 2;
        rigidityRatio = Math.max(nRibOkPl ? 0 : 1.35, 1.5 / Math.max(rStiff, 0.01), rPlateCT / 4.0, rBayCT / 10.0);
        rigidityOk = nRibOkPl && (rStiff >= 1.5 - 1e-4) && (rPlateCT <= 4.0 + 1e-4) && (rBayCT <= 10.0 + 1e-4);
        rigidityValTxt = ribYs.length + "肋, h/c=" + fx(rStiff, 2) + ", c/t=" + fx(rPlateCT, 1);
        rigidityLimTxt = "≥2肋·h/c≥1.5·c/t≤4.0";
        rigidityNote = rigidityOk
          ? "高刚度密肋厚平板（每侧≥2道肋、h肋/c≥1.5、c/t≤4.0）基本满足极限平衡法的刚性压区假定（常规工程设计仍推荐优先采用比拟混凝土弹性法）。"
          : (!nRibOkPl
            ? "当前每侧仅 1 道中加劲肋，底板两侧角区悬挑柔度较大，边缘混凝土无法形成均匀矩形极限塑性压区！请改用「比拟弹性法」、加宽底板增配至 ≥2 道肋并加厚底板，或改用「靴梁式刚接柱脚」。"
            : "有肋平板加劲刚度或板厚不足以维持极限法要求的刚性矩形压区（需 ≥2道肋、h肋/c≥1.5 且 c/t≤4.0）！请改用「比拟弹性法」、加高加劲肋/加厚底板，或改用「靴梁式刚接柱脚」。");
      } else {
        rigidityRatio = Math.max(1.2 / Math.max(rStiff, 0.01), rBayCT / 12.0);
        rigidityOk = (rStiff >= 1.2 - 1e-4) && (rBayCT <= 12.0 + 1e-4);
        rigidityValTxt = "h肋/c=" + fx(rStiff, 2) + ", b角/t=" + fx(rBayCT, 1);
        rigidityLimTxt = "h/c≥1.2 且 b角/t≤12";
        rigidityNote = rigidityOk
          ? "翼缘外竖向加劲肋有效约束底板翘曲（h肋/c≥1.2 且横向区格宽厚比适中），满足比拟混凝土法的平截面变形协调假定。"
          : "加劲肋高度偏低或横向无支悬挑过宽（" + rigidityValTxt + "），底板局部翘曲将偏离平截面假定，请加高加劲肋、增加每侧肋数或加厚底板。";
      }
    } else {
      // 无加劲肋纯平板刚接柱脚！
      var rPureCT = cantL / Math.max(tBase, 1);
      if (calcMethod === "plastic") {
        rigidityOk = false;
        rigidityRatio = Math.max(1.40, rPureCT / 3.5);
        rigidityValTxt = "无肋纯平板(禁用极限法)";
        rigidityLimTxt = "需靴梁或高刚度密肋";
        rigidityNote = "无加劲肋纯平板属于柔性受弯板，边缘混凝土远未达到 βl·fc 前外挑板即发生弯曲翘起卸荷；强套极限平衡法矩形压区会虚增内力臂、低估锚栓拉力（偏于不安全）！请切换为「比拟弹性法」，或改用靴梁式/加劲肋柱脚。";
      } else {
        rigidityRatio = rPureCT / 4.5;
        rigidityOk = rPureCT <= 4.5 + 1e-4;
        rigidityValTxt = "c/t=" + fx(rPureCT, 2);
        rigidityLimTxt = "≤4.5 (短挑厚平板)";
        rigidityNote = rigidityOk
          ? "无肋厚平板外挑宽厚比 c/t ≤ 4.5，悬挑较短、刚度尚可，可近似按比拟混凝土平截面法计算（仅适用于中小弯矩）。"
          : "无肋纯平板外挑宽厚比 c/t=" + fx(rPureCT, 2) + " > 4.5，底板柔性翘曲显著，压应力会退化集中至翼缘下方且产生较大锚栓撬力，平截面假定失效！请增设加劲肋、加厚底板或改用靴梁式。";
      }
    }
    var rigidityCalc = {
      ok: rigidityOk, ratio: rigidityRatio, valTxt: rigidityValTxt, limTxt: rigidityLimTxt, note: rigidityNote
    };

    // 4. 靴梁式刚接（两道平行于腹板的通长主靴梁 + 4条竖向连接焊缝 + 横隔板 + 锚栓支承盖板） OR 平板式竖向加劲肋验算
    var stiffCalc = null;
    var bootCalc = null;
    var stiffOk = true;
    var epsK = Math.sqrt(235 / mat.fy);
    var stiffSlendLim = 15 * epsK;

    if (isBoot) {
      // 4A. 锚栓支承盖板/托座顶板厚度与焊缝（靴梁间盖板跨度 = Bc，或靴梁外侧托座跨度 = bootBoxS）
      var dNut = 1.6 * dA;
      var nInBoltsSide = boltYsMain.filter(function (yb) { return Math.abs(yb) < yBootInner; }).length;
      var nOutBoltsSide = boltYsMain.length - nInBoltsSide;
      var bTop = Math.max(70, Math.min(cantL - 10, bWasher + 30));
      var MtopIn = 0, MtopOut = 0;
      if (nInBoltsSide > 0 && NtBolt > 1e-4) {
        // 两主靴梁之间横梁顶板：简支于上下两道主靴梁（跨度 l = Bc + bootT），承受 nInBoltsSide 颗锚栓拉力
        var lSpanIn = Bc + bootT;
        if (nInBoltsSide === 1) {
          MtopIn = (NtBolt * 1000 * Math.max(30, lSpanIn - dNut * 0.5)) / (4 * bTop);
        } else {
          // 2 颗对称内栓：距最近主靴梁力臂 a_in = yBootInner - |yb|
          var aInArm = Math.max(25, yBootInner - Math.abs(boltYsMain[0]) + bootT * 0.5);
          MtopIn = (NtBolt * 1000 * aInArm) / Math.max(bTop, 1);
        }
      }
      if (nOutBoltsSide > 0 && NtBolt > 1e-4) {
        var lSpanOut = Math.max(30, bootBoxS - dNut * 0.5);
        MtopOut = (0.85 * NtBolt * 1000 * lSpanOut) / (4 * bTop);
      }
      var Mtop = Math.max(MtopIn, MtopOut);
      var lSpanTop = nInBoltsSide >= nOutBoltsSide ? (Bc + bootT) : bootBoxS;
      var tTopReq = Math.max(16, Math.sqrt(6 * Mtop / mat.f));
      var topPlateOk = bootTopT + 1e-3 >= tTopReq;
      var heTop = 0.7 * stiffHf;
      var lwTop = Math.max(60, 2 * Math.max(25, bTop - 2 * stiffHf));
      var FtopSingle = (nInBoltsSide > 0 ? (nInBoltsSide * NtBolt) : NtBolt);
      var tauTopW = (FtopSingle * 1000) / Math.max(heTop * lwTop, 1);
      var topWeldOk = tauTopW <= ffw + 1e-4;

      // 4B. 两块主靴梁（平行于柱腹板，沿 x 向贯通全长 L，在柱翼缘边 x=±Hc/2 处作为悬臂主梁受弯受剪！）
      // 单片主靴梁分担半幅底板 (B/2)：积分受压侧外挑段 [Hc/2, L/2] 混凝土反力产生的根部剪力 VbootC 与弯矩 MbootC
      var lenCompOut = Math.max(0, Math.min(cantL, yComp)); // 外挑段受压长度
      var pAtFlange = 0;
      if (compMode === "trapezoid") {
        pAtFlange = pMax - (pMax - pMin) * (cantL / Math.max(L, 1));
      } else if (compMode === "tension_anchor" || compMode === "partial_no_tens") {
        pAtFlange = calcMethod === "plastic"
          ? (yComp > cantL ? pMax : 0)
          : (yComp > cantL ? pMax * ((yComp - cantL) / Math.max(yComp, 1)) : 0);
      } else if (compMode === "uniform") {
        pAtFlange = pMax;
      }
      // 梯形应力块 (pAtFlange .. pMax) 在悬臂 lenCompOut 上对根部 x=Hc/2 的合力与弯矩（单片靴梁分担 B/2）
      var halfB = B * 0.5;
      var VbootComp = lenCompOut > 0 ? (0.5 * (pMax + pAtFlange) * lenCompOut * halfB / 1000) : 0; // kN
      // 对根部 x=Hc/2（距外缘 cantL）：距离 u 从 (cantL - lenCompOut) 到 cantL
      var u0 = cantL - lenCompOut;
      var F1rect = pAtFlange * lenCompOut * halfB / 1000;
      var F2tri = 0.5 * Math.max(0, pMax - pAtFlange) * lenCompOut * halfB / 1000;
      var MbootComp = (F1rect * (u0 + 0.5 * lenCompOut) + F2tri * (u0 + (2 / 3) * lenCompOut)) / 1000; // kN·m
      // 受拉侧悬挑段：单片主靴梁承担半侧锚栓总拉力 0.5 * NtTotal，力臂 cBoltArm = aDist - Hc/2
      var VbootTens = 0.5 * NtTotal;
      var MbootTens = (VbootTens * cBoltArm) / 1000;
      var Vboot = Math.max(VbootComp, VbootTens);
      var Mboot = Math.max(MbootComp, MbootTens);
      var Wboot = (bootT * bootH * bootH) / 6;
      var sigBoot = (Mboot * 1e6) / Math.max(Wboot, 1);
      var tauBoot = (1.5 * Vboot * 1000) / Math.max(bootT * bootH, 1);
      var bootHwLim = 40 * epsK;
      var bootHw = bootH / bootT;
      var bootBeamOk = (sigBoot <= mat.f + 1e-4) && (tauBoot <= mat.fv + 1e-4) && (bootHw <= bootHwLim + 1e-4);

      // 4C. 主靴梁与柱两翼缘的「4 条竖向连接角焊缝」验算（教材经典公式！）
      // 若柱底未铣平：单条竖向连接处传递 Fw1 = |N|/4 + M/(2·Hc)
      // 若柱底铣平顶紧：柱端直接承压，竖缝传递靴梁悬臂剪力 VbootComp + 15% 柱端压力分量，受拉侧 100% 传拉
      var Fw1Full = Math.abs(N) * 0.25 + (M * 1000) / Math.max(2 * Hc, 1); // kN（单处翼缘端交线）
      var Fw1Milled = Math.max(VbootComp + 0.15 * Fw1Full, VbootTens, Math.max(0, (M * 1000) / Math.max(2 * Hc, 1) - N * 0.25));
      var FbootWeld = milledEnd ? Fw1Milled : Fw1Full; // 单处交线设计力 kN
      var heBoot = 0.7 * bootHf;
      var lwBoot = Math.max(60, bootH - 2 * bootHf);
      var nFilletPerJunc = isBox ? 1 : 2; // H柱翼缘侧端内外双角焊缝 n=2；箱形柱外壁贴焊单面角焊缝(或坡口组合焊) n=1
      var tauBootW = (FbootWeld * 1000) / Math.max(nFilletPerJunc * heBoot * lwBoot, 1);
      var bootWeldOk = tauBootW <= ffw + 1e-4;

      // 4D. 横向隔板（靴梁间内隔板 & 靴梁外侧悬臂肋板）与焊缝验算
      var cDiaph = Math.max(cBootWing, Bc * 0.5);
      var ribSlend = Math.max(cBootWing, 30) / stiffT;
      var ribSlendOk = ribSlend <= stiffSlendLim + 1e-4;
      var Vst = Math.max((pEdge * Math.min(cantL, 160) * cDiaph) / 1000, nOutBoltsSide > 0 ? (0.5 * NtBolt) : (0.25 * NtTotal));
      var Mst = (Vst * cDiaph * 0.5) / 1000;
      var hDiaph = Math.round(bootH * 0.85);
      var Wst = (stiffT * hDiaph * hDiaph) / 6;
      var sigSt = (Mst * 1e6) / Math.max(Wst, 1);
      var tauSt = (1.5 * Vst * 1000) / Math.max(stiffT * hDiaph, 1);
      var heSt = 0.7 * stiffHf;
      var lwSt = Math.max(40, hDiaph - 2 * stiffHf);
      var tauWf = (Vst * 1000) / Math.max(2 * heSt * lwSt, 1);
      var sigWf = (Mst * 1e6) / Math.max(2 * heSt * lwSt * lwSt / 6, 1);
      var tauWeq = Math.sqrt(Math.pow(sigWf / 1.22, 2) + tauWf * tauWf);
      var ribStrOk = (sigSt <= mat.f + 1e-4) && (tauSt <= mat.fv + 1e-4);
      var ribWeldOk = tauWeq <= ffw + 1e-4;

      stiffOk = topPlateOk && topWeldOk && ribSlendOk && ribStrOk && ribWeldOk && bootBeamOk && bootWeldOk;
      bootCalc = {
        bTop: bTop, lSpanTop: lSpanTop, Mtop: Mtop, tTopReq: tTopReq, tTopProv: bootTopT, topPlateOk: topPlateOk,
        tauTopW: tauTopW, lwTop: lwTop, topWeldOk: topWeldOk,
        VbootComp: VbootComp, MbootComp: MbootComp, VbootTens: VbootTens, MbootTens: MbootTens,
        Vboot: Vboot, Mboot: Mboot, sigBoot: sigBoot, tauBoot: tauBoot, bootHw: bootHw, bootHwLim: bootHwLim, bootBeamOk: bootBeamOk,
        FbootWeld: FbootWeld, nFilletPerJunc: nFilletPerJunc, lwBoot: lwBoot, tauBootW: tauBootW, bootWeldOk: bootWeldOk,
        bootHEnd: bootHEnd, placement: bootAnchorPlacement,
        ratio: Math.max(tTopReq / bootTopT, tauTopW / ffw, sigBoot / mat.f, tauBoot / mat.fv, bootHw / bootHwLim, tauBootW / ffw)
      };
      stiffCalc = {
        epsK: epsK, stiffSlend: ribSlend, stiffHSlend: hDiaph / stiffT, stiffSlendLim: stiffSlendLim,
        Vst: Vst, Mst: Mst, sigSt: sigSt, tauSt: tauSt,
        heSt: heSt, lwSt: lwSt, tauWf: tauWf, sigWf: sigWf, tauWeq: tauWeq, ffw: ffw,
        slendOk: ribSlendOk, strOk: ribStrOk, weldStOk: ribWeldOk,
        ratio: Math.max(ribSlend / stiffSlendLim, sigSt / mat.f, tauSt / mat.fv, tauWeq / ffw, bootCalc.ratio)
      };
    } else if (useStiff && ribYs.length > 0) {
      // 平板式带竖向加劲肋（无靴梁）：按实际加劲肋道数 ribYs.length 分摊受压区与受拉反力！
      var nRibsP = Math.max(1, ribYs.length);
      var stiffSlend = cantL / stiffT;
      var bTrib = Math.min(B / nRibsP, B * 0.65);
      var VstComp = (pEdge * bTrib * cantL * 0.75) / 1000;
      var MstComp = VstComp * (cantL * 0.5) / 1000;
      var VstTens = (NtTotal / nRibsP) * 0.65;
      var MstTens = VstTens * cBoltArm / 1000;
      var VstP = Math.max(VstComp, VstTens);
      var MstP = Math.max(MstComp, MstTens);
      var WstP = (stiffT * stiffH * stiffH) / 6;
      var sigStP = (MstP * 1e6) / Math.max(WstP, 1);
      var tauStP = (1.5 * VstP * 1000) / Math.max(stiffT * stiffH, 1);
      var heStP = 0.7 * stiffHf;
      var lwStP = Math.max(40, stiffH - 2 * stiffHf);
      var tauWfP = (VstP * 1000) / Math.max(2 * heStP * lwStP, 1);
      var sigWfP = (MstP * 1e6) / Math.max(2 * heStP * lwStP * lwStP / 6, 1);
      var tauWeqP = Math.sqrt(Math.pow(sigWfP / 1.22, 2) + tauWfP * tauWfP);
      var slendOkP = stiffSlend <= stiffSlendLim + 1e-4;
      var strOkP = (sigStP <= mat.f + 1e-4) && (tauStP <= mat.fv + 1e-4);
      var weldStOkP = tauWeqP <= ffw + 1e-4;
      stiffOk = slendOkP && strOkP && weldStOkP;
      stiffCalc = {
        nRibsSide: nRibsP,
        epsK: epsK, stiffSlend: stiffSlend, stiffHSlend: stiffH / stiffT, stiffSlendLim: stiffSlendLim,
        Vst: VstP, Mst: MstP, sigSt: sigStP, tauSt: tauStP,
        heSt: heStP, lwSt: lwStP, tauWf: tauWfP, sigWf: sigWfP, tauWeq: tauWeqP, ffw: ffw,
        slendOk: slendOkP, strOk: strOkP, weldStOk: weldStOkP,
        ratio: Math.max(stiffSlend / stiffSlendLim, sigStP / mat.f, tauStP / mat.fv, tauWeqP / ffw)
      };
    }

    // 5. 柱底与底板连接焊缝验算（GB 50017 §12.7.3 铣平顶紧 15% vs 未铣平 100% · 全熔透 vs 角焊缝）
    var heCol = 0.7 * colHf;
    var lwWebCol = Math.max(40, (Hc - 2 * tf) - 2 * colHf);
    var colWeldCalc;
    if (colWeldType === "butt") {
      var Acol = isBox ? (2 * (Hc + Bc - 2 * tf) * tf) : (2 * Bc * tf + (Hc - 2 * tf) * tw);
      var Icol = isBox
        ? ((Bc * Math.pow(Hc, 3) - (Bc - 2 * tf) * Math.pow(Hc - 2 * tf, 3)) / 12)
        : ((Bc * Math.pow(Hc, 3) - (Bc - tw) * Math.pow(Hc - 2 * tf, 3)) / 12);
      var Wcol = Icol / (Hc * 0.5);
      var sigTensEdge = Math.max(0, (M * 1e6) / Math.max(Wcol, 1) - (N * 1000) / Math.max(Acol, 1));
      var sigCompEdge = Math.max(0, (M * 1e6) / Math.max(Wcol, 1) + (N * 1000) / Math.max(Acol, 1));
      var sigButtEff = Math.max(sigTensEdge, (milledEnd ? 0.15 : 1.0) * sigCompEdge);
      var tauWebW = isBox
        ? ((V * 1000) / Math.max(2 * tf * (Hc - 2 * tf), 1))
        : ((V * 1000) / Math.max(2 * heCol * lwWebCol, 1));
      var limWebW = isBox ? mat.fv : ffw;
      var buttOk = (sigButtEff <= mat.f + 1e-4) && (tauWebW <= limWebW + 1e-4);
      colWeldCalc = {
        mode: "butt", milledEnd: milledEnd, hf: colHf, he: heCol, lwWeb: lwWebCol,
        sigEff: sigButtEff, limSig: mat.f, tauV: tauWebW, limTau: limWebW,
        tauEq: tauWebW, limEq: limWebW,
        ok: buttOk, ratio: Math.max(sigButtEff / mat.f, tauWebW / limWebW)
      };
    } else {
      var AwColW, IwColW;
      if (isBox) {
        var lwB1 = Math.max(40, Bc - 2 * colHf);
        var lwH1 = Math.max(40, Hc - 2 * colHf);
        AwColW = heCol * (2 * lwB1 + 2 * lwH1);
        IwColW = heCol * (2 * lwB1 * Math.pow(Hc * 0.5, 2) + 2 * Math.pow(lwH1, 3) / 12);
      } else {
        var lwFlOut = Math.max(40, Bc - 2 * colHf);
        var lwFlIn = Math.max(20, Bc - tw - 4 * colHf);
        AwColW = heCol * (2 * (lwFlOut + lwFlIn) + 2 * lwWebCol);
        IwColW = heCol * (2 * lwFlOut * Math.pow(Hc * 0.5, 2) + 2 * lwFlIn * Math.pow(Hc * 0.5 - tf, 2) + 2 * Math.pow(lwWebCol, 3) / 12);
      }
      var WwCol = IwColW / (Hc * 0.5);
      var sigWT = Math.max(0, (M * 1e6) / Math.max(WwCol, 1) - (N * 1000) / Math.max(AwColW, 1));
      var sigWC = Math.max(0, (M * 1e6) / Math.max(WwCol, 1) + (N * 1000) / Math.max(AwColW, 1));
      var sigWEff = Math.max(sigWT, (milledEnd ? 0.15 : 1.0) * sigWC);
      var tauWV = (V * 1000) / Math.max(AwColW, 1);
      var tauWEq = Math.sqrt(Math.pow(sigWEff / 1.22, 2) + tauWV * tauWV);
      var filletOk = tauWEq <= ffw + 1e-4;
      colWeldCalc = {
        mode: "fillet", milledEnd: milledEnd, hf: colHf, he: heCol, Aw: AwColW, Ww: WwCol,
        sigEff: sigWEff, limSig: 1.22 * ffw, tauV: tauWV, limTau: ffw,
        tauEq: tauWEq, limEq: ffw,
        ok: filletOk, ratio: tauWEq / ffw
      };
    }

    // 6. 水平剪力传递、抗剪键本体与抗剪键连接焊缝验算（GB 51022 §10.2.15 / GB 50017 §12.7.4）
    var Nfric = Math.max(0, N);
    var Vfric = mu * Nfric; // kN
    var VkeyNeed = Math.max(0, V - Vfric);
    var keyOk = true, sigKeyBear = 0, tauKey = 0, sigKeyBend = 0, Mkey = 0, tauKeyWeld = 0;
    var keyBearLim = fc;
    var kd = Math.max(40, num(p.keyD, 80));
    var kb = Math.max(60, num(p.keyB, 160));
    var kt = Math.max(6, num(p.keyTw, 10));
    var kh = Math.max(60, num(p.keyH, 100));
    var keyHf = clamp(num(p.keyHf, 8), 4, 20);
    var bootAnchorShearForbid = false;
    var capShearBolts = 0.6 * nTotAnch * (am.fva * Ae / 1000);
    if (VkeyNeed > 1e-3) {
      if (p.useShearKey) {
        sigKeyBear = (VkeyNeed * 1000) / (kd * kb);
        tauKey = (VkeyNeed * 1000) / (kh * kt);
        var eKeyArm = groutT + kd * 0.5;
        Mkey = (VkeyNeed * eKeyArm) / 1000;
        var Ikey = (kt * Math.pow(kh, 3)) / 12 + 2 * (kb * kt) * Math.pow(kh * 0.5, 2);
        var Wkey = Ikey / (kh * 0.5);
        sigKeyBend = (Mkey * 1e6) / Math.max(Wkey, 1);
        var heKey = 0.7 * keyHf;
        var lwKeyF = Math.max(30, kb - 2 * keyHf);
        var lwKeyW = Math.max(30, kh - 2 * kt - 2 * keyHf);
        var AwKey = heKey * (2 * lwKeyF + 2 * lwKeyW);
        var IwKey = heKey * (2 * lwKeyF * Math.pow(kh * 0.5, 2) + 2 * Math.pow(lwKeyW, 3) / 12);
        var WwKey = IwKey / (kh * 0.5);
        var sigKeyW = (Mkey * 1e6) / Math.max(WwKey, 1);
        var tauKeyWV = (VkeyNeed * 1000) / Math.max(AwKey, 1);
        tauKeyWeld = Math.sqrt(Math.pow(sigKeyW / 1.22, 2) + tauKeyWV * tauKeyWV);
        keyOk = (sigKeyBear <= keyBearLim + 1e-4) && (tauKey <= mat.fv + 1e-4) && (sigKeyBend <= mat.f + 1e-4) && (tauKeyWeld <= ffw + 1e-4);
      } else if (isBoot) {
        bootAnchorShearForbid = true;
        keyOk = false;
      } else {
        keyOk = VkeyNeed <= capShearBolts + 1e-4;
      }
    }

    var isPlasticTens = isFixed && calcMethod === "plastic" && compMode === "tension_anchor";
    var xPlasticLim = 0.55 * cArm;
    var concCheckVal = isPlasticTens ? ("x=" + fx(yComp, 0) + "mm (σ=" + fx(pMax, 1) + ")") : (fx(pMax, 2) + " MPa");
    var concCheckLim = isPlasticTens ? ("x≤" + fx(xPlasticLim, 0) + "mm (≤" + fx(fcLocal, 1) + "MPa)") : ("≤" + fx(fcLocal, 2) + " MPa");
    var concCheckRatio = isPlasticTens
      ? Math.max(yComp / Math.max(xPlasticLim, 1), pMax > fcLocal + 1e-4 ? (pMax / Math.max(fcLocal, 1e-4)) : 0)
      : (pMax / Math.max(fcLocal, 1e-4));
    var styleName = !isFixed ? "平板式铰接" : (isBoot ? "靴梁式刚接" : (useStiff ? "加劲平板刚接" : "纯平板刚接"));
    var checks = [
      { id: "conc",     name: isPlasticTens ? "基础局压与塑性界限压区" : "基础混凝土局部承压", val: concCheckVal, lim: concCheckLim, ratio: concCheckRatio, ok: concOk },
      { id: "bolt",     name: "锚栓抗拉 (" + nTotAnch + "×M" + dA + "·" + am.label + ")", val: fx(NtBolt, 1) + " kN/根", lim: "≤" + fx(capBoltT, 1) + " kN/根", ratio: NtBolt / Math.max(capBoltT, 1e-4), ok: boltOk },
      { id: "plate",    name: "底板厚度 (" + ctrlPanel.type + ")", val: tBase + " mm", lim: "≥" + fx(Math.max(tReq, tMinConstruct), 1) + " mm", ratio: Math.max(tReq, tMinConstruct) / Math.max(tBase, 1), ok: tOk },
      { id: "rigidity", name: "底板刚度与" + (calcMethod === "plastic" ? "极限法" : "平截面法") + "适用条件", val: rigidityCalc.valTxt, lim: rigidityCalc.limTxt, ratio: clamp(rigidityCalc.ratio, 0, 2), ok: rigidityCalc.ok }
    ];
    if (isBoot && bootCalc && stiffCalc) {
      checks.push({
        id: "boot", name: "主靴梁/4条竖缝/托座顶板",
        val: "σ靴=" + fx(bootCalc.sigBoot, 0) + " / τ竖=" + fx(bootCalc.tauBootW, 0),
        lim: "≤" + mat.f + " / " + ffw + " MPa",
        ratio: stiffCalc.ratio, ok: stiffOk
      });
    } else if (useStiff && stiffCalc) {
      checks.push({
        id: "stiff", name: "加劲肋(" + ribYs.length + "道/侧)强度与焊缝",
        val: "σ=" + fx(stiffCalc.sigSt, 0) + " / τw=" + fx(stiffCalc.tauWeq, 0),
        lim: "≤" + mat.f + " / " + ffw + " MPa",
        ratio: stiffCalc.ratio, ok: stiffOk
      });
    }
    if (isBoot || useStiff || boltYsMain.length >= 2) {
      var hasFiniteClr = minBoltPlateClear < 9000;
      var clearLabel = isBoot ? "靴梁与锚栓净距" : (useStiff ? ("肋(" + ribYs.length + "道)-栓(" + nSide + "根)防冲突净距") : "锚栓最小间距");
      var clearVal = (!isBoot && !useStiff)
        ? ("s=" + fx(minBoltSpace, 0) + " mm")
        : (!ribOnFlangeOk ? "肋越出柱翼缘" : (hasFiniteClr ? ("净距=" + fx(minBoltPlateClear, 0) + " mm") : "无交叉干涉"));
      var clearLim = (!isBoot && !useStiff) ? ("≥" + boltSpaceMin + " mm") : ("≥" + clearanceReq + " mm (含垫板/扳手)");
      var clearRat = (!isBoot && !useStiff)
        ? (boltSpaceMin / Math.max(minBoltSpace, 1))
        : Math.max(!ribOnFlangeOk ? 1.3 : 0, hasFiniteClr ? (clearanceReq / Math.max(minBoltPlateClear, 1)) : 0, boltYsMain.length >= 2 ? (boltSpaceMin / Math.max(minBoltSpace, 1)) : 0);
      checks.push({
        id: "clearance", name: clearLabel, val: clearVal, lim: clearLim, ratio: clearRat, ok: layoutClearOk
      });
    }
    if (!isBoot && washerCalc) {
      checks.push({
        id: "washer", name: "锚栓垫板厚度",
        val: washerT + " mm", lim: "≥" + fx(washerCalc.tReq, 1) + " mm",
        ratio: washerCalc.ratio, ok: washerCalc.ok
      });
    }
    checks.push({
      id: "colweld", name: "柱底与底板连接焊缝(" + (colWeldType === "butt" ? "全熔透" : "角焊缝") + ")",
      val: colWeldType === "butt" ? ("σ=" + fx(colWeldCalc.sigEff, 0) + "/τ=" + fx(colWeldCalc.tauV, 0)) : ("τeq=" + fx(colWeldCalc.tauEq, 1) + " MPa"),
      lim: colWeldType === "butt" ? ("≤" + colWeldCalc.limSig + "/" + colWeldCalc.limTau) : ("≤" + ffw + " MPa"),
      ratio: colWeldCalc.ratio, ok: colWeldCalc.ok
    });
    checks.push({
      id: "shear", name: p.useShearKey ? "水平剪力与抗剪键(含焊缝)" : (isBoot ? "水平剪力(靴梁禁锚栓抗剪)" : "水平剪力(摩擦+锚栓)"),
      val: p.useShearKey
        ? (VkeyNeed > 1e-3 ? ("σ=" + fx(sigKeyBear, 1) + "/τw=" + fx(tauKeyWeld, 0)) : "摩擦满足")
        : (bootAnchorShearForbid ? ("余" + fx(VkeyNeed, 1) + " kN 禁栓抗剪") : ("余" + fx(VkeyNeed, 1) + " kN")),
      lim: p.useShearKey
        ? ("≤" + fx(keyBearLim, 1) + "/" + ffw + " MPa")
        : (isBoot ? ("需设抗剪键(Vfric=" + fx(Vfric, 1) + ")") : ("Vfric=" + fx(Vfric, 1) + " kN")),
      ratio: p.useShearKey
        ? (VkeyNeed > 1e-3 ? Math.max(sigKeyBear / keyBearLim, tauKey / mat.fv, sigKeyBend / mat.f, tauKeyWeld / ffw) : (V / Math.max(Vfric, 1)))
        : (bootAnchorShearForbid ? (V / Math.max(Vfric, 1)) : (VkeyNeed / Math.max(capShearBolts, 1))),
      ok: keyOk
    });
    if (layout !== "inner_pin") {
      checks.push({
        id: "edge", name: "锚栓边距构造 e ≥ max(2d,40)",
        val: edgeA + " mm", lim: "≥" + anchorEdgeMin + " mm",
        ratio: anchorEdgeMin / Math.max(edgeA, 1), ok: anchorEdgeOk
      });
    }

    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!concOk) { advices.push("基底压应力超限（pmax=" + fx(pMax, 2) + " > " + fx(fcLocal, 2) + " MPa），请加大底板 L×B 或提高基础混凝土强度等级。"); }
    if (!boltOk) { advices.push("锚栓受拉不足（Nt=" + fx(NtBolt, 1) + " > " + fx(capBoltT, 1) + " kN），请增大锚栓直径、增加每侧根数或提高锚栓材质。"); }
    if (!tOk) { advices.push("底板厚度不足（控制区格：" + ctrlPanel.name + "，需 ≥" + fx(Math.max(tReq, tMinConstruct), 1) + "mm），建议" + (isBoot ? "加厚底板或加密隔板" : (isFixed ? "加厚底板、增设加劲肋或改用靴梁式刚接柱脚" : "加厚底板或缩小外挑尺寸")) + "。"); }
    if (!rigidityCalc.ok) { advices.push(rigidityCalc.note); }
    if (!layoutClearOk) {
      advices.push(!ribOnFlangeOk
        ? "加劲肋位置超出柱翼缘宽度 Bc 无法与柱翼缘可靠焊接，请减少每侧加劲肋道数或改选「自动配栓」。"
        : (!boltSpaceOk
          ? ("锚栓中心间距偏小（" + fx(minBoltSpace, 0) + " < 3d=" + boltSpaceMin + "mm），请增大底板宽 B 或减小锚栓根数。")
          : ("加劲肋/靴梁与锚栓垫板及套筒扳手发生空间干涉（净距 " + fx(minBoltPlateClear, 0) + " < " + clearanceReq + "mm），请将每侧肋数设为「自动配栓」、增大底板宽 B 或调整锚栓边距！")));
    }
    if (isBoot && !stiffOk) { advices.push("主靴梁、4条翼缘竖向连接焊缝、锚栓支承顶板或横隔板超限，请增大 bootH / bootT / bootTopT / bootHf。"); }
    if (!isBoot && useStiff && !stiffOk) { advices.push("底板加劲肋宽厚比、强度或焊缝超限，请加大加劲肋厚度 tst、高度 hst 或焊脚 hf。"); }
    if (!isBoot && washerCalc && !washerCalc.ok) { advices.push("锚栓垫板厚度不足（需 ≥" + fx(washerCalc.tReq, 1) + "mm），请加厚垫板并与底板满焊。"); }
    if (!colWeldCalc.ok) { advices.push("柱底与底板连接焊缝超限，请增大焊脚 colHf、改用翼缘全熔透坡口焊缝或确认柱端铣平顶紧。"); }
    if (!keyOk) {
      advices.push(bootAnchorShearForbid
        ? "按 GB 51022 §10.2.15，带靴梁柱脚锚栓严禁承受水平剪力（V=" + fx(V, 1) + " > Vfric=" + fx(Vfric, 1) + " kN），必须勾选设置抗剪键！"
        : "水平剪力或抗剪键（含抗剪键焊缝）不满足，请勾选抗剪键并加大埋深 d / 宽度 B / 腹板厚 / 焊脚 keyHf。");
    }
    if (!anchorEdgeOk) { advices.push("锚栓边距偏小（需 ≥" + anchorEdgeMin + "mm），请加大底板或调整边距。"); }
    if (ok) {
      advices.push((isBox ? "矩形钢管" : "H型钢") + styleName + "柱脚（底板 " + L + "×" + B + "×" + tBase + "，" + nTotAnch + "×M" + dA + "，" + (isBoot ? ("双通长主靴梁 " + L + "×" + bootH + "×t" + bootT + " / 托座顶板 t" + bootTopT) : (useStiff ? ("每侧 " + ribYs.length + " 道竖肋 h=" + stiffH + "×t" + stiffT) : "纯平板无肋")) + "，埋深≥" + laMin + "mm）全部 " + checks.length + " 项验算通过。");
    }

    return {
      memberType: "steel_base", params: p, mat: mat, am: am, fc: fc, Ec: Ec, alphaE: alphaE, fcLocal: fcLocal,
      isFixed: isFixed, isBox: isBox, baseStyle: baseStyle, styleName: styleName, calcMethod: calcMethod,
      layout: layout, useStiff: useStiff, useBoot: useBoot, milledEnd: milledEnd, colWeldType: colWeldType,
      nStiffMode: nStiffMode,
      geom: {
        Hc: Hc, Bc: Bc, tw: tw, tf: tf, L: L, B: B, tBase: tBase,
        dA: dA, Ae: Ae, nSide: nSide, nSideY: nSideY, nTotAnch: nTotAnch, nTensEff: nTensEff,
        edgeA: edgeA, anchorEdgeMin: anchorEdgeMin, aDist: aDist, cantL: cantL, cantB: cantB,
        yBootInner: yBootInner, yBootOuter: yBootOuter, cBootWing: cBootWing,
        cBoltArm: cBoltArm, laMin: laMin, washerT: washerT, bWasher: bWasher,
        bootH: bootH, bootHEnd: bootHEnd, bootT: bootT, bootHf: bootHf, bootTopT: bootTopT, bootBoxS: bootBoxS,
        stiffH: stiffH, stiffT: stiffT, stiffHf: stiffHf, colHf: colHf, keyHf: keyHf,
        ribYs: ribYs, transRibXs: transRibXs, flangeExtRibXs: flangeExtRibXs, diaphInXs: diaphInXs, diaphOutXs: diaphOutXs,
        minBoltPlateClear: minBoltPlateClear, clearanceReq: clearanceReq, minBoltSpace: minBoltSpace,
        groutT: groutT, keyH: kh, keyD: kd, keyB: kb, keyTw: kt, anchors: anchors
      },
      forces: { N: N, M: M, V: V, e0: e0 },
      calc: {
        compMode: compMode, pMax: pMax, pMin: pMin, pInner: pInner, yComp: yComp, Cconc: Cconc / 1000,
        NtTotal: NtTotal, NtBolt: NtBolt, capBoltT: capBoltT,
        panels: panels, ctrlPanel: ctrlPanel, MbComp: MbComp, MbTens: MbTens, MbCtrl: MbCtrl,
        tReq: tReq, tMinConstruct: tMinConstruct, rigidity: rigidityCalc,
        stiff: stiffCalc, boot: bootCalc, washer: washerCalc, colWeld: colWeldCalc,
        Vfric: Vfric, VkeyNeed: VkeyNeed, sigKeyBear: sigKeyBear, tauKey: tauKey,
        sigKeyBend: sigKeyBend, Mkey: Mkey, tauKeyWeld: tauKeyWeld, keyBearLim: keyBearLim,
        bootAnchorShearForbid: bootAnchorShearForbid
      },
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  /* ---- 1B. 根据内力自动优选钢柱脚（底板 L×B×t、锚栓数量/直径、加劲肋/靴梁尺寸） ---- */
  function autoDesignSteelBase(raw) {
    var base = Object.assign(defaultSteelBaseParams(), raw || {}, { autoSize: false, _skipAuto: true });
    var isFixed = base.baseType !== "pinned";
    var isBox = base.colSecType === "box";
    var isBoot = isFixed && (base.baseStyle === "boot" || (!base.baseStyle && defaultSteelBaseParams().baseStyle === "boot")) && !(raw && raw.baseStyle === "plate") && !(raw && raw.useStiffener === false);
    if (!isFixed) { isBoot = false; }
    var useStiff = isBoot ? true : (isFixed ? (raw && raw.useStiffener != null ? !!raw.useStiffener : (base.useStiffener !== false)) : (raw && raw.useStiffener === true));
    var layout = (raw && raw.anchorLayout) ? raw.anchorLayout : (!isFixed && !isBox ? "inner_pin" : (base.anchorLayout || "two_side"));
    if ((isBox || isFixed) && layout === "inner_pin") { layout = "two_side"; }

    var mat = STEEL_MAT[base.grade] || STEEL_MAT.Q355;
    var fc = CONC_FC[base.conc] || CONC_FC.C30;
    var fcLocal = clamp(num(base.betaL, 1.25), 1.0, 2.0) * fc;
    var Hc = Math.max(150, num(base.Hc, 400));
    var Bc = Math.max(120, num(base.Bc, 250));
    var tf = Math.max(6, num(base.tf, 14));
    var mu = clamp(num(base.muFric, 0.40), 0.20, 0.60);
    var N = num(base.N, 360);
    var M = isFixed ? Math.abs(num(base.M, 120)) : 0;
    var V = Math.abs(num(base.V, 110));
    var bootT = clamp(num(base.bootT, 14), 8, 40);
    var stiffHf = clamp(num(base.stiffHf, 8), 4, 20);
    var lockN = !!(raw && raw.lockAnchorSide);
    var lockD = !!(raw && raw.lockAnchorD);

    var STD_T = [16, 18, 20, 22, 24, 26, 28, 30, 32, 36, 40, 44, 48, 50, 55, 60];
    var STD_D = [20, 24, 27, 30, 36, 42, 48];
    var STD_ST = [8, 10, 12, 14, 16, 18, 20, 22, 24];
    var STD_WT = [12, 14, 16, 18, 20, 22, 24, 28, 30];
    var roundUp = function (v, step) { return Math.ceil(v / step) * step; };

    var nSideList = lockN
      ? [clamp(Math.round(num(base.nAnchorSide, 2)), 1, 4)]
      : (isFixed ? [2, 3, 4] : [1, 2]);
    var dList = lockD ? [Number(base.anchorD) || 24] : STD_D;
    var Areq = N > 0 ? ((N * 1000) / Math.max(fcLocal, 1)) : 0;
    var tMinFloor = Math.max(isFixed ? 20 : 16, tf);
    var VfricEst = mu * Math.max(0, N);
    var needKeyBase = !!base.useShearKey || (isBoot && V > VfricEst + 1e-3) || (V > VfricEst + 30);

    var best = null;
    var tested = 0;

    function tryConfig(nSide, dA, preferWide3Rib) {
      var edgeA = roundUp(Math.max(2 * dA, 40), 5);
      var bWasher = Math.max(Math.round(2.4 * dA), dA + 42);
      var stiffT0 = Math.max(8, Math.min(20, Math.round(num(base.stiffT, 12) / 2) * 2));
      var clearPlate = Math.ceil(Math.max(bWasher * 0.5 + stiffHf + 6, 1.35 * dA));
      var clearRib = Math.ceil(stiffT0 * 0.5 + clearPlate);
      var boltSpMin = 3 * dA;

      var Lmin, Bmin;
      if (layout === "inner_pin") {
        Lmin = roundUp(Hc + 80, 20);
        Bmin = roundUp(Bc + 80, 20);
      } else {
        var cBoltL = Math.max(clearPlate, Math.ceil(1.5 * dA));
        Lmin = roundUp(Hc + 2 * (cBoltL + edgeA), 20);
        if (isBoot) {
          Bmin = roundUp(Bc + 2 * bootT + (nSide >= 3 ? 2 * (clearPlate + edgeA + 16) : 32), 20);
        } else if (nSide === 1) {
          Bmin = roundUp(Bc + (useStiff ? 80 : 60), 20);
        } else if (nSide === 2) {
          var yRibLim0 = Math.max(0, Bc * 0.5 - stiffT0 * 0.5);
          if (preferWide3Rib && useStiff) {
            Bmin = roundUp(2 * (yRibLim0 + clearRib + edgeA), 20);
          } else {
            Bmin = roundUp(Math.max(Bc + (useStiff ? 60 : 50), 2 * ((useStiff ? clearRib : Math.ceil(boltSpMin * 0.5)) + edgeA)), 20);
          }
        } else if (nSide === 3) {
          Bmin = roundUp(Math.max(Bc + 60, 2 * (Math.max(boltSpMin, useStiff ? 2 * clearRib : boltSpMin) + edgeA)), 20);
        } else {
          Bmin = roundUp(Math.max(Bc + 60, 3 * Math.max(boltSpMin, useStiff ? 2 * clearRib : boltSpMin) + 2 * edgeA), 20);
        }
      }

      // 根据受压需求 Areq 给出初始 L/B（弯矩较大时优先加大 L）
      var L = Lmin, B = Bmin;
      if (Areq > L * B) {
        var scaleA = Math.sqrt(Areq / Math.max(L * B, 1));
        L = Math.max(Lmin, roundUp(L * scaleA * (M > 40 ? 1.08 : 1.0), 20));
        B = Math.max(Bmin, roundUp(Areq / L, 20));
      }
      if (isFixed && M > 0) {
        var eEst = N > 1 ? (M * 1000 / N) : 999;
        if (eEst > L / 6) {
          var Ltarget = Math.max(Lmin, roundUp(Math.max(Hc + 180, Math.sqrt((6 * M * 1e6) / Math.max(B * fcLocal * 0.55, 1))), 20));
          L = Math.min(Ltarget, 1600);
        }
      }

      // 迭代放大 L×B 直到局部承压、锚栓受拉与净距均满足（或达上限）
      var cand = null, res = null;
      var foundLB = false;
      for (var step = 0; step <= 14; step++) {
        var cantL0 = Math.max(15, (L - Hc) * 0.5);
        var needBootH = isBoot ? Math.max(240, roundUp(cantL0 * 1.65, 20)) : base.bootH;
        var needStiffH = (!isBoot && useStiff)
          ? Math.max(180, roundUp(cantL0 * (base.calcMethod === "plastic" ? 1.55 : 1.25), 20))
          : base.stiffH;
        var tTry = Math.max(tMinFloor, 20);
        cand = Object.assign({}, base, {
          Lbase: L, Bbase: B, tBase: tTry,
          anchorD: dA, nAnchorSide: nSide, anchorEdge: edgeA, anchorLayout: layout,
          nStiffSide: (raw && raw.lockStiffSide && raw.nStiffSide) ? raw.nStiffSide : "auto",
          useStiffener: useStiff,
          stiffT: stiffT0, stiffH: clamp(needStiffH, 100, 600),
          bootH: clamp(needBootH, 160, 750), bootT: bootT,
          useShearKey: needKeyBase,
          autoSize: false, _skipAuto: true
        });
        res = calcSteelBase(cand);
        tested++;
        var cConc = res.checks.filter(function (x) { return x.id === "conc"; })[0];
        var cBolt = res.checks.filter(function (x) { return x.id === "bolt"; })[0];
        var cClr = res.checks.filter(function (x) { return x.id === "clearance"; })[0];
        var cEdge = res.checks.filter(function (x) { return x.id === "edge"; })[0];
        var lbOk = (!cConc || cConc.ok) && (!cBolt || cBolt.ok) && (!cClr || cClr.ok) && (!cEdge || cEdge.ok);
        if (lbOk) { foundLB = true; break; }
        if (cClr && !cClr.ok) {
          B = roundUp(B + 20, 20);
        } else if (cBolt && !cBolt.ok) {
          // 锚栓受拉不足时优先拉长 L 增大力臂（最多到 1.8*B），否则增大 B
          if (L <= B * 1.8 && L < 1500) { L += 40; } else { break; }
        } else if (cConc && !cConc.ok) {
          if (L <= B * 1.75) { L += 40; } else { B += 40; }
        } else {
          L += 20;
        }
        if (L > 1800 || B > 1400) { break; }
      }
      if (!foundLB || !cand) { return; }

      // 优选加劲肋/靴梁板厚与焊脚、底板厚、垫板/顶板厚及抗剪键
      if (useStiff || isBoot) {
        var foundStT = false;
        for (var isT = 0; isT < STD_ST.length; isT++) {
          cand.stiffT = STD_ST[isT];
          res = calcSteelBase(cand);
          var cSt = res.checks.filter(function (x) { return x.id === "stiff" || x.id === "boot"; })[0];
          var cCl2 = res.checks.filter(function (x) { return x.id === "clearance"; })[0];
          if ((!cCl2 || cCl2.ok) && (!cSt || cSt.ok || (isBoot && res.calc.boot && res.calc.boot.topPlateOk === false))) {
            foundStT = true;
            break;
          }
          // 若仅焊缝不足，尝试加大焊脚 hf（不超过 stiffT）
          if (!isBoot && cSt && !cSt.ok && res.calc.stiff && res.calc.stiff.slendOk && res.calc.stiff.strOk && !res.calc.stiff.weldStOk) {
            for (var ihs = Math.max(8, num(cand.stiffHf, 8) + 2); ihs <= Math.min(18, cand.stiffT + 2); ihs += 2) {
              cand.stiffHf = ihs;
              res = calcSteelBase(cand);
              if (res.calc.stiff.weldStOk) { foundStT = true; break; }
            }
            if (foundStT) { break; }
            cand.stiffHf = clamp(num(base.stiffHf, 8), 4, 20);
          }
        }
      }
      if (isBoot) {
        for (var itop = 16; itop <= 46; itop += 2) {
          cand.bootTopT = itop;
          res = calcSteelBase(cand);
          if (res.calc.boot && res.calc.boot.topPlateOk && res.calc.boot.topWeldOk) { break; }
        }
        if (res.calc.boot && !res.calc.boot.bootBeamOk) {
          for (var ibt = bootT; ibt <= 36; ibt += 2) {
            cand.bootT = ibt;
            res = calcSteelBase(cand);
            if (res.calc.boot.bootBeamOk) { break; }
          }
        }
        if (res.calc.boot && !res.calc.boot.bootWeldOk) {
          cand.bootHf = Math.min(20, Math.max(cand.bootHf, 12));
          res = calcSteelBase(cand);
        }
      }
      // 选最小合格底板厚度 tBase
      var tPicked = STD_T[STD_T.length - 1];
      for (var itB = 0; itB < STD_T.length; itB++) {
        if (STD_T[itB] < tMinFloor) { continue; }
        cand.tBase = STD_T[itB];
        res = calcSteelBase(cand);
        var cPl = res.checks.filter(function (x) { return x.id === "plate"; })[0];
        var cRg = res.checks.filter(function (x) { return x.id === "rigidity"; })[0];
        if (cPl && cPl.ok && (!cRg || cRg.ok)) {
          tPicked = STD_T[itB];
          break;
        }
      }
      cand.tBase = tPicked;
      res = calcSteelBase(cand);

      // 平板式选最小合格垫板厚度
      if (!isBoot) {
        for (var iwT = 0; iwT < STD_WT.length; iwT++) {
          cand.washerT = STD_WT[iwT];
          res = calcSteelBase(cand);
          var cW = res.checks.filter(function (x) { return x.id === "washer"; })[0];
          if (!cW || cW.ok) { break; }
        }
      }
      // 柱底焊缝若为角焊缝且不足，适当加大 colHf
      var cCw = res.checks.filter(function (x) { return x.id === "colweld"; })[0];
      if (cCw && !cCw.ok && cand.colWeldType === "fillet") {
        for (var ihc = Math.max(6, num(cand.colHf, 8)); ihc <= 20; ihc += 2) {
          cand.colHf = ihc;
          res = calcSteelBase(cand);
          cCw = res.checks.filter(function (x) { return x.id === "colweld"; })[0];
          if (cCw && cCw.ok) { break; }
        }
      }
      // 水平剪力与抗剪键自动尺寸放大
      var cSh = res.checks.filter(function (x) { return x.id === "shear"; })[0];
      if (cSh && !cSh.ok) {
        cand.useShearKey = true;
        for (var ik = 0; ik < 6; ik++) {
          res = calcSteelBase(cand);
          cSh = res.checks.filter(function (x) { return x.id === "shear"; })[0];
          if (cSh && cSh.ok) { break; }
          cand.keyD = Math.min(220, num(cand.keyD, 80) + 20);
          cand.keyB = Math.min(340, num(cand.keyB, 160) + 30);
          cand.keyH = Math.min(240, num(cand.keyH, 100) + 20);
          cand.keyTw = Math.min(24, num(cand.keyTw, 10) + 2);
          cand.keyHf = Math.min(18, num(cand.keyHf, 8) + 2);
        }
      }
      res = calcSteelBase(cand);
      if (!res.ok) { return; }

      var nRibTot = res.useStiff ? (res.geom.ribYs.length * 2 + res.geom.transRibXs.length + (res.geom.flangeExtRibXs ? res.geom.flangeExtRibXs.length : 0)) : 0;
      var steelScore = res.geom.L * res.geom.B * res.geom.tBase
        + res.geom.nTotAnch * res.geom.dA * res.geom.dA * 22
        + nRibTot * res.geom.stiffH * res.geom.stiffT * Math.max(40, res.geom.cantL) * 1.6
        + (isBoot ? (2 * res.geom.L * res.geom.bootH * res.geom.bootT) : 0);
      if (!best || steelScore < best.score) {
        best = { score: steelScore, params: cand, result: res };
      }
    }

    for (var inS = 0; inS < nSideList.length; inS++) {
      var nS = nSideList[inS];
      for (var idA = 0; idA < dList.length; idA++) {
        var dA = dList[idA];
        tryConfig(nS, dA, false);
        if (nS === 2 && useStiff && !isBoot && layout !== "inner_pin") {
          tryConfig(nS, dA, true);
        }
      }
      // 已找到经济全项合格解且锚栓直径合理(<=36)时，无需强行升至更密排数
      if (best && !lockN && best.result.geom.dA <= 36) { break; }
    }

    if (!best) {
      var fallback = calcSteelBase(base);
      return {
        found: false,
        testedCount: tested,
        bestParams: base,
        result: fallback,
        summary: "在常用尺寸范围内未找到全项满足解，请加大柱截面、改用靴梁式或提高混凝土/锚栓等级。"
      };
    }

    var bp = best.params, br = best.result, bg = br.geom;
    var summary = "✔ 已按内力优选：底板 " + bg.L + "×" + bg.B + "×" + bg.tBase
      + " · 锚栓 " + bg.nTotAnch + "×M" + bg.dA + " (e=" + bg.edgeA + ")"
      + (br.useBoot ? (" · 靴梁 " + bg.bootH + "×t" + bg.bootT + "/顶板t" + bg.bootTopT) : (br.useStiff ? (" · 竖肋 " + bg.ribYs.length + "道/侧 " + bg.stiffH + "×t" + bg.stiffT + (bg.flangeExtRibXs.length ? "+翼缘外延肋" : "")) : " · 无肋平板"))
      + " · 试算 " + tested + " 组";
    return {
      found: true,
      testedCount: tested,
      bestParams: bp,
      result: br,
      summary: summary
    };
  }

  /* ==================== 2. 钢结构节点 (steel_conn: 高强螺栓 / 角焊缝 / 刚接端板) ==================== */

  function defaultSteelConnParams() {
    return {
      connMode: "bolt_group",    // 'bolt_group' | 'weld_group' | 'endplate'
      grade: "Q355",
      // 通用荷载
      N: 60,                     // 轴拉力(+拉/-压) kN
      V: 140,                    // 竖向剪力 kN
      M: 24,                     // 平面内偏心弯矩（或端板弯矩）kN·m
      M_out: 0,                  // 螺栓群面外拉弯弯矩 kN·m
      // 1) 高强螺栓群参数
      boltType: "friction",      // 'friction' (摩擦型) | 'bearing' (承压型)
      boltGrade: "10.9S",
      boltD: 20,
      muSlip: 0.45,
      nFricSurf: 2,              // 1 单剪 / 2 双剪
      nRows: 3,
      nCols: 2,
      spX: 80, spY: 80,
      tPlate: 16,                // 连接板总厚 Σt（承压型承压验算）mm
      eEnd: 50,                  // 顺力端距 e1 mm
      eEdge: 40,                 // 垂力边距 e2 mm
      // 2) 偏心角焊缝参数
      weldType: "three_side",    // 'double_side' (双侧竖缝) | 'three_side' (三面围焊) | 'four_side' (四面围焊)
      loadType: "static",        // 'static' (静载 βf=1.22) | 'dynamic' (动载 βf=1.00)
      hf: 10,
      Lw: 300,
      Bw: 160,
      ecc: 0,                    // 剪力附加偏心距 mm
      tMinPlate: 10,             // 较薄板厚 tmin mm
      tMaxPlate: 16,             // 较厚板厚 tmax mm
      // 3) 梁柱刚接端板参数（MSteel / GB 51022 / GB 50017）
      colSecType: "H",           // 'H' (H型钢柱) | 'box' (矩形/方钢管柱)
      epType: "extended",        // 'extended' (外伸端板) | 'flush' (平齐端板)
      useEpRib: true,            // 设端板外伸加劲肋
      epRibT: 10, epRibH: 110,
      useColStiff: true,         // H柱水平加劲肋 / 矩形钢管内隔板
      colStiffT: 12,
      epH: 540, epB: 220, epT: 22,
      beamH: 400, beamB: 180, beamTf: 12, beamTw: 8,
      colHc: 360, colBc: 250, colTw: 10, colTf: 14,
      epBoltD: 20, epBoltGrade: "10.9S",
      nBoltRows: 4,              // 4 排(8颗) / 6 排(12颗)
      epBoltDist: 55,            // 翼缘至邻近螺栓中心距 ef mm
      epBoltSp: 110,             // 横向螺栓间距 sb mm
      hfFlange: 10               // 梁翼缘与端板焊脚 mm
    };
  }

  function calcSteelConn(raw) {
    var p = Object.assign(defaultSteelConnParams(), raw || {});
    var mat = STEEL_MAT[p.grade] || STEEL_MAT.Q355;
    var ffw = WELD_FF[p.grade] || 200;
    var N = num(p.N, 60), V = Math.abs(num(p.V, 140)), M = Math.abs(num(p.M, 24));

    /* ---------- A. 偏心角焊缝群 ---------- */
    if (p.connMode === "weld_group") {
      var hf = Math.max(4, num(p.hf, 10));
      var he = 0.7 * hf;
      var Lw = Math.max(60, num(p.Lw, 300));
      var Bw = Math.max(40, num(p.Bw, 160));
      var ecc = Math.max(0, num(p.ecc, 0));
      var tMinP = Math.max(4, num(p.tMinPlate, 10));
      var tMaxP = Math.max(tMinP, num(p.tMaxPlate, 16));
      var wType = (p.weldType === "double_side" || p.weldType === "four_side") ? p.weldType : "three_side";
      var betaF = p.loadType === "dynamic" ? 1.00 : 1.22;
      var M_eff = M + (V * ecc) / 1000; // kN·m

      var A_w = 0, xC = 0, Ix = 0, Iy = 0, Iw = 0, rMaxX = 0, rMaxY = Lw * 0.5;
      if (wType === "three_side") {
        // C形三面围焊：左竖缝 Lw (x=0) + 上下横缝 Bw (x∈[0, Bw], y=±Lw/2)
        A_w = he * (Lw + 2 * Bw);
        xC = (2 * Bw * (Bw * 0.5)) / (Lw + 2 * Bw);
        Ix = he * (Math.pow(Lw, 3) / 12 + 2 * Bw * Math.pow(Lw * 0.5, 2));
        Iy = he * (Lw * xC * xC + 2 * (Math.pow(Bw, 3) / 12 + Bw * Math.pow(Bw * 0.5 - xC, 2)));
        Iw = Ix + Iy;
        rMaxX = Math.max(xC, Bw - xC);
      } else if (wType === "four_side") {
        // 矩形四面围焊：两竖缝 Lw (x=±Bw/2) + 两横缝 Bw (y=±Lw/2)
        A_w = he * (2 * Lw + 2 * Bw);
        xC = Bw * 0.5;
        Ix = he * (2 * Math.pow(Lw, 3) / 12 + 2 * Bw * Math.pow(Lw * 0.5, 2));
        Iy = he * (2 * Math.pow(Bw, 3) / 12 + 2 * Lw * Math.pow(Bw * 0.5, 2));
        Iw = Ix + Iy;
        rMaxX = Bw * 0.5;
      } else {
        // 双侧对称竖缝：两竖缝 Lw (x=±Bw/2)
        A_w = he * (2 * Lw);
        xC = Bw * 0.5;
        Ix = 2 * he * Math.pow(Lw, 3) / 12;
        Iy = 2 * he * Lw * Math.pow(Bw * 0.5, 2);
        Iw = Ix + Iy;
        rMaxX = Bw * 0.5;
      }

      var tauV = (V * 1000) / Math.max(A_w, 1);
      var tauN = (Math.abs(N) * 1000) / Math.max(A_w, 1);
      var tauMx = (M_eff * 1e6 * rMaxY) / Math.max(Iw, 1);
      var tauMy = (M_eff * 1e6 * rMaxX) / Math.max(Iw, 1);
      var tauX = tauN + tauMx;
      var tauY = tauV + tauMy;
      // GB 50017 §11.2.2：同时校核竖缝处（σf=τx, τf=τy）与横缝处（σf=τy, τf=τx）取最不利
      var tauEqV = Math.sqrt(Math.pow(tauX / betaF, 2) + tauY * tauY);
      var tauEqH = (wType === "double_side") ? 0 : Math.sqrt(Math.pow(tauY / betaF, 2) + tauX * tauX);
      var tauSum = Math.max(tauEqV, tauEqH);
      var stressOk = tauSum <= ffw + 1e-4;

      // 焊脚尺寸构造上下限（GB 50017 §11.3.5）
      var hfMin = Math.max(4, Math.ceil(1.5 * Math.sqrt(tMaxP)));
      var hfMax = Math.floor(1.2 * tMinP * 10) / 10;
      var hfOk = (hf >= hfMin - 1e-4) && (hf <= hfMax + 1e-4);

      var checksW = [
        { id: "tau", name: "最不利点角焊缝折算应力 τeq", val: fx(tauSum, 1) + " MPa", lim: "≤" + fx(ffw, 0) + " MPa", ratio: tauSum / ffw, ok: stressOk },
        { id: "hf",  name: "焊脚构造 hf ∈ [1.5√tmax, 1.2tmin]", val: hf + " mm (he=" + fx(he, 1) + ")", lim: hfMin + "~" + fx(hfMax, 1) + " mm", ratio: hf < hfMin ? (hfMin / hf) : (hf / Math.max(hfMax, 1)), ok: hfOk }
      ];
      var fW = checksW.filter(function (c) { return !c.ok; }).length;
      var advW = [];
      if (!stressOk) { advW.push("角焊缝折算应力超限，请加大焊脚 hf、增加焊缝长度 Lw 或改用四面围焊。"); }
      if (!hfOk) { advW.push("焊脚尺寸超出 GB 50017 §11.3.5 构造限值 [" + hfMin + ", " + fx(hfMax, 1) + "] mm，请调整 hf 或板厚。"); }
      if (fW === 0) { advW.push("偏心角焊缝群（" + (wType === "four_side" ? "四面围焊" : (wType === "three_side" ? "三面围焊" : "双侧竖缝")) + "，hf=" + hf + "mm）全部验算通过。"); }

      return {
        memberType: "steel_conn", connMode: "weld_group", params: p, mat: mat,
        geom: { wType: wType, isThree: wType === "three_side", hf: hf, he: he, Lw: Lw, Bw: Bw, ecc: ecc, tMinP: tMinP, tMaxP: tMaxP, hfMin: hfMin, hfMax: hfMax, A_w: A_w, Ix: Ix, Iy: Iy, Iw: Iw, xC: xC, rMaxX: rMaxX, rMaxY: rMaxY },
        forces: { N: N, V: V, M: M, M_eff: M_eff },
        calc: { tauV: tauV, tauN: tauN, tauMx: tauMx, tauMy: tauMy, tauX: tauX, tauY: tauY, tauEqV: tauEqV, tauEqH: tauEqH, tauSum: tauSum, ffw: ffw, betaF: betaF },
        checks: checksW, failCount: fW, ok: fW === 0, advices: advW
      };
    }

    /* ---------- B. 梁柱刚接端板节点（MSteel / GB 51022 / GB 50017） ---------- */
    if (p.connMode === "bolt_weld") {
      var smBw = global.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
      if (smBw && typeof smBw.calcBoltWeldJoint === "function") {
        var bwRes = smBw.calcBoltWeldJoint(p);
        return Object.assign({ memberType: "steel_conn" }, bwRes);
      }
    }
    if (p.connMode === "endplate") {
      var isBoxCol = p.colSecType === "box";
      var isFlush = p.epType === "flush";
      var useEpRib = !isFlush && (p.useEpRib !== false);
      var useColStiff = p.useColStiff !== false;

      var beamH = Math.max(200, num(p.beamH, 400));
      var beamB = Math.max(100, num(p.beamB, 180));
      var beamTf = Math.max(6, num(p.beamTf, 12));
      var beamTw = Math.max(5, num(p.beamTw, 8));
      var epB = Math.max(beamB + 10, num(p.epB, 220));
      var epT = Math.max(12, num(p.epT, 22));
      var epRibT = clamp(num(p.epRibT, 10), 6, 30);
      var epRibH = clamp(num(p.epRibH, 110), 60, 260);
      var colHc = Math.max(180, num(p.colHc, 360));
      var colBc = Math.max(140, num(p.colBc, 250));
      var colTw = Math.max(5, num(p.colTw, 10));
      var colTf = isBoxCol ? colTw : Math.max(8, num(p.colTf, 14));
      var colStiffT = clamp(num(p.colStiffT, 12), 6, 40);

      var dB = Number(p.epBoltD) || 20;
      var d0B = boltHoleD0(dB);
      var bG = p.epBoltGrade || "10.9S";
      var Pb = (HSB_PRELOAD[bG] && HSB_PRELOAD[bG][dB]) || 155;
      var muEp = clamp(num(p.muSlip, 0.45), 0.25, 0.55);
      var NtAllow = 0.8 * Pb;             // 摩擦型高强螺栓受拉设计值 GB 50017 §11.4.2
      var NvAllow = 0.9 * 1 * muEp * Pb;  // 单剪面抗剪承载力
      var eBolt = Math.max(30, num(p.epBoltDist, 55));
      var sb = clamp(num(p.epBoltSp, 110), beamTw + 40, epB - 2 * 25);
      var nRowsEp = Number(p.nBoltRows) === 6 ? 6 : 4;
      var h0 = beamH - beamTf;
      var epH = isFlush ? Math.max(beamH + 20, Math.min(num(p.epH, beamH + 30), beamH + 60)) : Math.max(beamH + 2 * eBolt + 40, num(p.epH, 540));
      var sRowIn = clamp(Math.max(3 * dB, 70), 60, Math.max(60, (h0 - 2 * eBolt) * 0.45));

      // 螺栓排坐标 y_i（以受压翼缘中心 y=0 为转动轴，上为正）
      var boltRows = [];
      if (!isFlush) {
        // 外伸端板
        boltRows.push({ idx: 1, y: h0 + eBolt, zone: "outer_tens" });
        boltRows.push({ idx: 2, y: h0 - eBolt, zone: "inner_tens" });
        if (nRowsEp === 6) {
          boltRows.push({ idx: 3, y: h0 - eBolt - sRowIn, zone: "inner_tens" });
          boltRows.push({ idx: 4, y: eBolt + sRowIn, zone: "inner_comp" });
          boltRows.push({ idx: 5, y: eBolt, zone: "inner_comp" });
          boltRows.push({ idx: 6, y: -eBolt, zone: "outer_comp" });
        } else {
          boltRows.push({ idx: 3, y: eBolt, zone: "inner_comp" });
          boltRows.push({ idx: 4, y: -eBolt, zone: "outer_comp" });
        }
      } else {
        // 平齐端板：全部螺栓位于上下翼缘内侧，有效力臂 y1 = h0 - ef 明显小于外伸端板
        boltRows.push({ idx: 1, y: h0 - eBolt, zone: "inner_tens" });
        if (nRowsEp === 6) {
          boltRows.push({ idx: 2, y: h0 - eBolt - sRowIn, zone: "inner_tens" });
          boltRows.push({ idx: 3, y: h0 - eBolt - 2 * sRowIn, zone: "inner_tens" });
          boltRows.push({ idx: 4, y: eBolt + 2 * sRowIn, zone: "inner_comp" });
          boltRows.push({ idx: 5, y: eBolt + sRowIn, zone: "inner_comp" });
          boltRows.push({ idx: 6, y: eBolt, zone: "inner_comp" });
        } else {
          boltRows.push({ idx: 2, y: h0 - eBolt - sRowIn, zone: "inner_tens" });
          boltRows.push({ idx: 3, y: eBolt + sRowIn, zone: "inner_comp" });
          boltRows.push({ idx: 4, y: eBolt, zone: "inner_comp" });
        }
      }
      var nTotEpBolts = boltRows.length * 2;
      var tensRows = boltRows.filter(function (r) { return r.zone.indexOf("tens") >= 0; });
      var sumY2 = 0;
      tensRows.forEach(function (r) { sumY2 += 2 * r.y * r.y; });
      var y1 = tensRows[0].y;
      var Tf = (M * 1e6 / h0 + Math.max(0, N) * 1000 * 0.5) / 1000; // 翼缘合力 kN
      // 撬力放大系数（无外伸肋端板按 GB 51022 / MSteel 计入 1.15 撬力影响）
      var kPry = (!isFlush && !useEpRib) ? 1.15 : 1.00;
      var Nt1Raw = (M * 1e6 * y1 / Math.max(sumY2, 1)) / 1000 + Math.max(0, N) / nTotEpBolts;
      var NtBolt = Nt1Raw * kPry;
      var VbEp = V / nTotEpBolts;
      var boltComb = (NtBolt / NtAllow) + (VbEp / NvAllow);
      var boltOk = (NtBolt <= NtAllow + 1e-4) && (boltComb <= 1.0 + 1e-5);

      // 端板厚度（GB 51022 §10.2.8：区分外伸加劲肋两邻边支承 vs 无肋悬臂 T 形件 vs 平齐两邻边）
      var efClear = Math.max(22, eBolt - beamTf * 0.5);
      var ewClear = Math.max(22, (sb - beamTw) * 0.5);
      var bEff = Math.min(epB * 0.5, 2.5 * efClear);
      var tEpUnrib = Math.sqrt((4 * (NtBolt * 1000) * efClear) / Math.max(bEff * mat.f, 1));
      var ribFactor = useEpRib ? Math.sqrt((ewClear / (efClear + ewClear)) * 1.18) : (isFlush ? Math.sqrt((ewClear / (efClear + ewClear)) * 1.32) : 1.0);
      var tEpReq = tEpUnrib * clamp(ribFactor, 0.72, 1.0);
      var epMin = Math.max(16, dB - 2, tEpReq);
      var epOk = epT + 1e-3 >= epMin;

      // 柱节点域抗剪 & 柱水平加劲肋/矩形钢管内隔板验算（GB 50017 §12.3.3~4）
      var nWebs = isBoxCol ? 2 : 1;
      var Vpanel = h0 * colHc * (nWebs * colTw);
      var tauPanel = (M * 1e6 / Math.max(Vpanel, 1)) * 0.9;
      var panelOk = tauPanel <= mat.fv + 1e-4;

      var colStiffNeed = Math.max(beamTf, isBoxCol ? 10 : 8);
      var colWallReq = isBoxCol
        ? Math.sqrt((Tf * 1000) / Math.max(3.2 * mat.f, 1))
        : 0.4 * Math.sqrt((Tf * 1000) / Math.max(mat.f, 1));
      var colStiffOk = useColStiff ? (colStiffT >= colStiffNeed - 1e-3) : (colTf >= colWallReq - 1e-3);

      // 梁翼缘与端板焊缝验算（双面角焊缝，超限时提示改用坡口全熔透焊）
      var hfF = clamp(num(p.hfFlange, 10), 4, 24);
      var lwFlange = 2 * beamB - beamTw;
      var sigWeldF = (Tf * 1000) / Math.max(0.7 * hfF * lwFlange, 1);
      var weldLimF = 1.22 * ffw;
      var weldFOk = sigWeldF <= weldLimF + 1e-4;

      // 构造边距与扳手空间验算
      var eSideEp = (epB - sb) * 0.5;
      var eSideMin = Math.ceil(1.5 * d0B);
      var efMin = Math.max(Math.ceil(1.5 * d0B + 12), beamTf * 0.5 + dB + 15);
      var geomOk = (eSideEp >= eSideMin - 1e-3) && (eBolt >= efMin - 1e-3) && (sb >= 3 * d0B - 1e-3);

      var checksE = [
        { id: "ebolt", name: "最不利受拉栓 (" + nTotEpBolts + "×M" + dB + "·拉剪)", val: fx(NtBolt, 1) + "kN / η=" + fx(boltComb, 2), lim: "≤" + fx(NtAllow, 1) + "kN / 1.0", ratio: Math.max(NtBolt / NtAllow, boltComb), ok: boltOk },
        { id: "ept",   name: "端板厚度 (" + (isFlush ? "平齐" : (useEpRib ? "外伸有肋" : "外伸无肋")) + ")", val: epT + " mm", lim: "≥" + fx(epMin, 1) + " mm", ratio: epMin / epT, ok: epOk },
        { id: "panel", name: (isBoxCol ? "箱柱双壁" : "H柱腹板") + "节点域抗剪 τ", val: fx(tauPanel, 1) + " MPa", lim: "≤" + mat.fv + " MPa", ratio: tauPanel / mat.fv, ok: panelOk },
        { id: "cstiff",name: isBoxCol ? (useColStiff ? "钢管内隔板厚" : "钢管前壁局弯") : (useColStiff ? "柱水平加劲肋厚" : "柱翼缘局弯"), val: (useColStiff ? colStiffT : colTf) + " mm", lim: "≥" + fx(useColStiff ? colStiffNeed : colWallReq, 1) + " mm", ratio: (useColStiff ? colStiffNeed : colWallReq) / Math.max(useColStiff ? colStiffT : colTf, 1), ok: colStiffOk },
        { id: "fweld", name: "梁翼缘-端板角焊缝 (hf=" + hfF + ")", val: fx(sigWeldF, 1) + " MPa", lim: "≤" + fx(weldLimF, 0) + " MPa", ratio: sigWeldF / weldLimF, ok: weldFOk },
        { id: "egeom", name: "栓距/边距/扳手空间", val: "ef=" + eBolt + " / e=" + fx(eSideEp, 0), lim: "≥" + efMin + " / " + eSideMin + " mm", ratio: Math.max(efMin / eBolt, eSideMin / Math.max(eSideEp, 1), (3 * d0B) / sb), ok: geomOk }
      ];
      var fE = checksE.filter(function (c) { return !c.ok; }).length;
      var advE = [];
      if (!boltOk) { advE.push("最不利受拉螺栓承载力或拉剪复合超限，请升级螺栓直径/增至 6 排" + (isFlush ? "或改用外伸端板增大力臂" : "") + "。"); }
      if (!epOk) { advE.push("端板厚度不足（需 ≥" + fx(epMin, 1) + "mm），建议加厚端板" + (!isFlush && !useEpRib ? "或勾选增设端板外伸加劲肋" : "") + "。"); }
      if (!panelOk) { advE.push("柱节点域抗剪超限，请加厚柱腹板/管壁或增设节点域斜加劲肋/补强板。"); }
      if (!colStiffOk) { advE.push(isBoxCol ? "矩形钢管柱建议设置 ≥" + colStiffNeed + "mm 内隔板（或外环板）以传递梁翼缘拉力。" : "H型钢柱建议设置与梁翼缘等厚（≥" + colStiffNeed + "mm）的水平加劲肋。"); }
      if (!weldFOk) { advE.push("梁翼缘与端板双面角焊缝应力超限，请加大焊脚 hf 或采用一级/二级全熔透坡口对接焊缝。"); }
      if (!geomOk) { advE.push("螺栓边距、横向栓距或扳手空间不足，请增大端板宽 epB 或调整 ef/sb。"); }
      if (fE === 0) {
        advE.push((isBoxCol ? "矩形钢管柱" : "H型钢柱") + (isFlush ? "平齐" : "外伸") + "端板节点（" + epB + "×" + epH + "×" + epT + "，" + nTotEpBolts + "×M" + dB + "）全部 " + checksE.length + " 项验算通过。");
      }

      return {
        memberType: "steel_conn", connMode: "endplate", params: p, mat: mat,
        isBoxCol: isBoxCol, isFlush: isFlush, useEpRib: useEpRib, useColStiff: useColStiff,
        geom: {
          epH: epH, epB: epB, epT: epT, epRibT: epRibT, epRibH: epRibH,
          beamH: beamH, beamB: beamB, beamTf: beamTf, beamTw: beamTw,
          colHc: colHc, colBc: colBc, colTw: colTw, colTf: colTf, colStiffT: colStiffT,
          dB: dB, d0B: d0B, bG: bG, eBolt: eBolt, sb: sb, eSideEp: eSideEp, eSideMin: eSideMin, efMin: efMin,
          nRowsEp: nRowsEp, nTotEpBolts: nTotEpBolts, h0: h0, hfF: hfF, boltRows: boltRows, sRowIn: sRowIn
        },
        forces: { N: N, M: M, V: V, Tf: Tf },
        calc: {
          Pb: Pb, NtAllow: NtAllow, NvAllow: NvAllow, kPry: kPry, Nt1Raw: Nt1Raw, NtBolt: NtBolt, VbEp: VbEp, boltComb: boltComb,
          sumY2: sumY2, y1: y1, efClear: efClear, ewClear: ewClear, bEff: bEff,
          tEpUnrib: tEpUnrib, ribFactor: ribFactor, tEpReq: tEpReq, epMin: epMin,
          nWebs: nWebs, Vpanel: Vpanel, tauPanel: tauPanel, colStiffNeed: colStiffNeed, colWallReq: colWallReq,
          lwFlange: lwFlange, sigWeldF: sigWeldF, weldLimF: weldLimF, ffw: ffw
        },
        checks: checksE, failCount: fE, ok: fE === 0, advices: advE
      };
    }

    /* ---------- C. 高强螺栓群（偏心受剪 + 拉剪复合 + 承压板件 + 边距构造） ---------- */
    var dH = Number(p.boltD) || 20, d0H = boltHoleD0(dH), bGr = p.boltGrade || "10.9S";
    var Ppre = (HSB_PRELOAD[bGr] && HSB_PRELOAD[bGr][dH]) || 155;
    var AeB = HSB_AREA[dH] || 245;
    var muS = clamp(num(p.muSlip, 0.45), 0.25, 0.55);
    var nf = Number(p.nFricSurf) === 1 ? 1 : 2;
    var nR = clamp(Math.round(num(p.nRows, 3)), 1, 8);
    var nC = clamp(Math.round(num(p.nCols, 2)), 1, 6);
    var nTotB = nR * nC;
    var sx = Math.max(45, num(p.spX, 80)), sy = Math.max(45, num(p.spY, 80));
    var tPlate = Math.max(6, num(p.tPlate, 16));
    var eEnd = Math.max(25, num(p.eEnd, 50));
    var eEdge = Math.max(20, num(p.eEdge, 40));
    var M_out = Math.abs(num(p.M_out, 0));

    var sumR2 = 0, sumY2B = 0, xMax = (nC - 1) * sx * 0.5, yMax = (nR - 1) * sy * 0.5;
    for (var ir = 0; ir < nR; ir++) {
      var yi = (ir - (nR - 1) * 0.5) * sy;
      for (var ic = 0; ic < nC; ic++) {
        var xi = (ic - (nC - 1) * 0.5) * sx;
        sumR2 += xi * xi + yi * yi;
        sumY2B += yi * yi;
      }
    }
    var Vmx = sumR2 > 1 ? (M * 1e3 * yMax / sumR2) : 0; // kN
    var Vmy = sumR2 > 1 ? (M * 1e3 * xMax / sumR2) : 0; // kN
    var VmaxBolt = Math.sqrt(Math.pow(V / nTotB + Vmy, 2) + Math.pow(Vmx, 2));
    var NtMout = sumY2B > 1 ? (M_out * 1e3 * yMax / sumY2B) : 0;
    var NtBoltB = Math.max(0, N) / nTotB + NtMout;

    var isFric = p.boltType !== "bearing";
    var NvbShear = isFric ? (0.9 * nf * muS * Ppre) : (nf * HSB_SHEAR_F[bGr] * AeB / 1000);
    var NcbBear = (dH * tPlate * mat.fcb) / 1000; // kN 承压型板件承压承载力
    var Nvb = isFric ? NvbShear : Math.min(NvbShear, NcbBear);
    var Ntb = isFric ? (0.8 * Ppre) : (HSB_TENS_F[bGr] * AeB / 1000);
    var comb = isFric ? ((NtBoltB / Ntb) + (VmaxBolt / Nvb)) : Math.sqrt(Math.pow(NtBoltB / Ntb, 2) + Math.pow(VmaxBolt / Nvb, 2));
    var combOk = comb <= 1.0 + 1e-6;

    // GB 50017 表11.5.2 螺栓容许距离（最小中心距 3d0，顺力端距 2d0，垂力边距 1.5d0）
    var spMin = Math.ceil(3 * d0H);
    var eEndMin = Math.ceil(2.0 * d0H);
    var eEdgeMin = Math.ceil(1.5 * d0H);
    var minSpActual = Math.min(nC > 1 ? sx : spMin, nR > 1 ? sy : spMin);
    var spOk = minSpActual >= spMin - 1e-3;
    var edgeOk = (eEnd >= eEndMin - 1e-3) && (eEdge >= eEdgeMin - 1e-3);

    var checksB = [
      { id: "vbolt", name: isFric ? "最不利单栓剪力 Vmax ≤ Nvb" : "最不利单栓受剪/承压 Vmax ≤ min(Nvb,Ncb)", val: fx(VmaxBolt, 1) + " kN", lim: "≤" + fx(Nvb, 1) + " kN", ratio: VmaxBolt / Nvb, ok: VmaxBolt <= Nvb + 1e-4 },
      { id: "tbolt", name: "最不利单栓拉力 Nt ≤ Ntb", val: fx(NtBoltB, 1) + " kN", lim: "≤" + fx(Ntb, 1) + " kN", ratio: NtBoltB / Ntb, ok: NtBoltB <= Ntb + 1e-4 },
      { id: "comb",  name: isFric ? "摩擦型拉剪 (Nt/Ntb+V/Nvb≤1)" : "承压型拉剪 (√(Nt²+V²)≤1)", val: fx(comb, 3), lim: "≤1.000", ratio: comb, ok: combOk },
      { id: "sp",    name: "螺栓最小间距 s ≥ 3d₀", val: (nC > 1 || nR > 1 ? minSpActual : "单栓") + " mm", lim: "≥" + spMin + " mm", ratio: spMin / Math.max(minSpActual, 1), ok: spOk },
      { id: "edge",  name: "端距/边距 e₁≥2d₀, e₂≥1.5d₀", val: eEnd + " / " + eEdge + " mm", lim: "≥" + eEndMin + " / " + eEdgeMin + " mm", ratio: Math.max(eEndMin / eEnd, eEdgeMin / eEdge), ok: edgeOk }
    ];
    var fB = checksB.filter(function (c) { return !c.ok; }).length;
    var advB = [];
    if (VmaxBolt > Nvb) { advB.push(isFric ? "单栓抗剪超限，请增加行数/列数、改双剪或升级螺栓规格。" : ("受剪或板件承压不足（Nvb=" + fx(NvbShear, 1) + "kN, Ncb=" + fx(NcbBear, 1) + "kN），请加厚连接板 Σt 或增加螺栓数。")); }
    if (NtBoltB > Ntb || !combOk) { advB.push("拉剪复合利用比超限，请增大螺栓直径或增加排数。"); }
    if (!spOk || !edgeOk) { advB.push("螺栓间距或端边距不满足 GB 50017 表11.5.2（s≥" + spMin + ", e₁≥" + eEndMin + ", e₂≥" + eEdgeMin + "mm）。"); }
    if (fB === 0) { advB.push("高强螺栓群（" + nTotB + "×M" + dH + " " + bGr + "，" + (isFric ? "摩擦型" : "承压型") + "）全部 " + checksB.length + " 项验算通过。"); }

    return {
      memberType: "steel_conn", connMode: "bolt_group", params: p, mat: mat,
      geom: { dH: dH, d0H: d0H, bGr: bGr, isFric: isFric, nf: nf, muS: muS, nR: nR, nC: nC, nTot: nTotB, sx: sx, sy: sy, tPlate: tPlate, eEnd: eEnd, eEdge: eEdge, sumR2: sumR2, sumY2B: sumY2B, spMin: spMin, eEndMin: eEndMin, eEdgeMin: eEdgeMin },
      forces: { N: N, V: V, M: M, M_out: M_out },
      calc: { Ppre: Ppre, NvbShear: NvbShear, NcbBear: NcbBear, Nvb: Nvb, Ntb: Ntb, Vmx: Vmx, Vmy: Vmy, VmaxBolt: VmaxBolt, NtMout: NtMout, NtBolt: NtBoltB, comb: comb },
      checks: checksB, failCount: fB, ok: fB === 0, advices: advB
    };
  }

  /* ==================== 3. 精细双联 SVG 工程详图 ==================== */

  function renderSteelBaseSVG(res, pal, viewMode) {
    var g = res.geom, c = res.calc, f = res.forces;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var accent = pal.accent || "#60a5fa", dimC = pal.dim || "#94a3b8", txtC = pal.text || "#e2e8f0";
    var stiffF = pal.isLight ? "rgba(59,130,246,0.18)" : "rgba(96,165,250,0.22)";
    var bootF = pal.isLight ? "rgba(37,99,235,0.28)" : "rgba(59,130,246,0.34)";
    var steelF = pal.isLight ? "rgba(100,116,139,0.22)" : "rgba(148,163,184,0.20)";
    var stressF = pal.isLight ? "rgba(16,185,129,0.22)" : "rgba(52,211,153,0.20)";
    var topCapF = pal.isLight ? "rgba(245,158,11,0.22)" : "rgba(251,191,36,0.22)";
    var W1 = 480, H1 = 320, W2 = 340, H2 = 320;
    var isBoot = !!res.useBoot;
    var isPin = !res.isFixed;

    /* ---- 左图：钢柱脚立面详图（严格区分：平板铰接 / 平板刚接 / 靴梁式刚接） ---- */
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">' + (res.isBox ? "矩形钢管" : "H型钢") + res.styleName + '柱脚立面 (' + g.L + '×' + g.B + '×' + g.tBase + ')</text>';

    var cx = 232, yPlateBot = 188;
    var scL = Math.min(230 / g.L, 118 / Math.max(isBoot ? g.bootH : (res.useStiff ? g.stiffH : g.Hc * 0.42), g.Hc * 0.42));
    var pW = clamp(g.L * scL, 126, 232);
    var pH = clamp(g.tBase * scL * 1.35, 7.5, 15);
    var yPlateTop = yPlateBot - pH;
    var xPlateL = cx - pW * 0.5, xPlateR = cx + pW * 0.5;
    var colW = clamp(g.Hc * scL, 74, Math.max(80, pW - (isPin && res.layout === "inner_pin" ? 22 : 40)));
    var xColL = cx - colW * 0.5, xColR = cx + colW * 0.5;
    var yColTop = 62;
    var tfPx = clamp(g.tf * scL * 1.4, 4.5, 8.5);
    var groutPx = clamp(g.groutT * scL * 0.65, 7, 13);
    var yConcTop = yPlateBot + groutPx;
    var footW = pW + 96, footH = 72;

    // 混凝土基础与二次灌浆层
    left += '<rect x="' + (cx - footW * 0.5).toFixed(1) + '" y="' + yConcTop.toFixed(1) + '" width="' + footW.toFixed(1) + '" height="' + footH + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.3"/>';
    left += '<rect x="' + (xPlateL - 8).toFixed(1) + '" y="' + yPlateBot.toFixed(1) + '" width="' + (pW + 16).toFixed(1) + '" height="' + groutPx.toFixed(1) + '" fill="' + concF + '" fill-opacity="0.55" stroke="' + concS + '" stroke-width="0.8" stroke-dasharray="3,2"/>';

    // 基底压应力分布图（反映均匀 / 梯形 / 弹性脱空三角形 / 塑性矩形）
    if (c.pMax > 1e-3) {
      var yStr0 = yConcTop + footH - 2, maxH = 26;
      var yCompPx = clamp((c.yComp / g.L) * pW, 18, pW);
      var hR = maxH;
      var hL = (c.compMode === "uniform" || (c.compMode === "tension_anchor" && res.calcMethod === "plastic"))
        ? maxH
        : (c.compMode === "trapezoid" ? maxH * clamp(c.pMin / c.pMax, 0.06, 1) : 0);
      var xStrL = (c.compMode === "tension_anchor" || c.compMode === "partial_no_tens") ? (xPlateR - yCompPx) : xPlateL;
      left += '<polygon points="' + xStrL.toFixed(1) + ',' + yStr0 + ' ' + xPlateR.toFixed(1) + ',' + yStr0 + ' ' + xPlateR.toFixed(1) + ',' + (yStr0 - hR).toFixed(1) + ' ' + xStrL.toFixed(1) + ',' + (yStr0 - hL).toFixed(1) + '" fill="' + stressF + '" stroke="' + compC + '" stroke-width="1.1"/>';
      left += '<text x="' + (xPlateR + 6).toFixed(1) + '" y="' + (yStr0 - 11).toFixed(1) + '" fill="' + compC + '" font-size="10" font-weight="600">pmax=' + fx(c.pMax, 1) + '</text>';
      if (c.compMode === "tension_anchor" || c.compMode === "partial_no_tens") {
        left += '<text x="' + ((xStrL + xPlateR) * 0.5).toFixed(1) + '" y="' + (yStr0 - 3).toFixed(1) + '" text-anchor="middle" fill="' + compC + '" font-size="10">y=' + fx(c.yComp, 0) + '</text>';
      }
    } else if (c.compMode === "uplift") {
      left += '<text x="' + cx + '" y="' + (yConcTop + footH - 8) + '" text-anchor="middle" fill="' + rebarC + '" font-size="10" font-weight="600">全截面受拉上拔（锚栓抗拔）</text>';
    }

    // 预先计算立面锚栓 x 坐标（供靴梁端部支承顶板与锚栓精确对齐）
    var ancXs = [];
    if (res.layout === "inner_pin") {
      if (g.aDist < 1) {
        ancXs = [cx];
      } else {
        var inOff = clamp((g.aDist / (g.Hc * 0.5)) * (colW * 0.5), 14, colW * 0.5 - tfPx - 8);
        ancXs = [cx - inOff, cx + inOff];
      }
    } else {
      var aOffsetPx = (g.aDist / (g.L * 0.5)) * (pW * 0.5);
      ancXs = [cx - aOffsetPx, cx + aOffsetPx];
    }

    var bootHpx = clamp(g.bootH * scL, 50, yPlateTop - yColTop - 16);
    var stHpx = clamp(g.stiffH * scL, 34, yPlateTop - yColTop - 20);
    var yBootTop = yPlateTop - bootHpx;
    var bootHEndPx = clamp((g.bootHEnd || Math.round(g.bootH * 0.56)) * scL, Math.max(26, bootHpx * 0.50), bootHpx - 10);
    var yBootEndTop = yPlateTop - bootHEndPx;
    var topPlatePx = clamp(g.bootTopT * scL * 1.35, 5.0, 9.5);

    // 钢柱截面立面（靴梁式下半段被前侧贯通主靴梁遮挡，按工程制图以虚线表达柱身下段，上半段实线伸出）
    var yColVisBot = isBoot ? yBootTop : yPlateTop;
    left += '<rect x="' + xColL.toFixed(1) + '" y="' + yColTop + '" width="' + colW.toFixed(1) + '" height="' + (yColVisBot - yColTop).toFixed(1) + '" fill="' + steelF + '" stroke="' + accent + '" stroke-width="1.8"/>';
    if (res.isBox) {
      left += '<line x1="' + (xColL + tfPx).toFixed(1) + '" y1="' + yColTop + '" x2="' + (xColL + tfPx).toFixed(1) + '" y2="' + yColVisBot.toFixed(1) + '" stroke="' + accent + '" stroke-width="1.1" stroke-dasharray="4,2"/>';
      left += '<line x1="' + (xColR - tfPx).toFixed(1) + '" y1="' + yColTop + '" x2="' + (xColR - tfPx).toFixed(1) + '" y2="' + yColVisBot.toFixed(1) + '" stroke="' + accent + '" stroke-width="1.1" stroke-dasharray="4,2"/>';
    } else {
      left += '<rect x="' + xColL.toFixed(1) + '" y="' + yColTop + '" width="' + tfPx.toFixed(1) + '" height="' + (yColVisBot - yColTop).toFixed(1) + '" fill="' + accent + '" fill-opacity="0.32" stroke="' + accent + '" stroke-width="1.1"/>';
      left += '<rect x="' + (xColR - tfPx).toFixed(1) + '" y="' + yColTop + '" width="' + tfPx.toFixed(1) + '" height="' + (yColVisBot - yColTop).toFixed(1) + '" fill="' + accent + '" fill-opacity="0.32" stroke="' + accent + '" stroke-width="1.1"/>';
    }

    // 柱底焊缝三角符号（平板式在柱翼缘外侧；靴梁式在主靴梁底边与底板交界）
    var wTri = 5.5;
    if (!isBoot) {
      left += '<polygon points="' + xColL.toFixed(1) + ',' + yPlateTop.toFixed(1) + ' ' + (xColL - wTri).toFixed(1) + ',' + yPlateTop.toFixed(1) + ' ' + xColL.toFixed(1) + ',' + (yPlateTop - wTri).toFixed(1) + '" fill="' + loadC + '"/>';
      left += '<polygon points="' + xColR.toFixed(1) + ',' + yPlateTop.toFixed(1) + ' ' + (xColR + wTri).toFixed(1) + ',' + yPlateTop.toFixed(1) + ' ' + xColR.toFixed(1) + ',' + (yPlateTop - wTri).toFixed(1) + '" fill="' + loadC + '"/>';
    }

    if (isBoot) {
      // 【1. 靴梁式刚接柱脚正立面】：前侧沿底板全长 L 贯通的梯形变截面主靴梁 + 4条翼缘竖向连接焊缝 + 两端水平锚栓支承顶盖板
      var xCrestL = Math.max(xPlateL + 18, xColL - 5);
      var xCrestR = Math.min(xPlateR - 18, xColR + 5);
      var xPlatLIn = clamp(ancXs[0] + 13, xPlateL + 14, xCrestL - 6);
      var xPlatRIn = clamp(ancXs[ancXs.length - 1] - 13, xCrestR + 6, xPlateR - 14);
      var bootPoly = [
        xPlateL.toFixed(1) + "," + yPlateTop.toFixed(1),
        xPlateL.toFixed(1) + "," + yBootEndTop.toFixed(1),
        xPlatLIn.toFixed(1) + "," + yBootEndTop.toFixed(1),
        xCrestL.toFixed(1) + "," + yBootTop.toFixed(1),
        xCrestR.toFixed(1) + "," + yBootTop.toFixed(1),
        xPlatRIn.toFixed(1) + "," + yBootEndTop.toFixed(1),
        xPlateR.toFixed(1) + "," + yBootEndTop.toFixed(1),
        xPlateR.toFixed(1) + "," + yPlateTop.toFixed(1)
      ].join(" ");
      left += '<polygon data-boot-elev="main-beam" points="' + bootPoly + '" fill="' + bootF + '" stroke="' + accent + '" stroke-width="1.6"/>';
      // 被前侧主靴梁遮挡的柱翼缘内边虚线 + 柱翼缘与主靴梁的 4 条竖向连接焊缝（x = xColL, xColR）
      left += '<line x1="' + (xColL + tfPx).toFixed(1) + '" y1="' + yBootTop.toFixed(1) + '" x2="' + (xColL + tfPx).toFixed(1) + '" y2="' + yPlateTop.toFixed(1) + '" stroke="' + accent + '" stroke-width="0.95" stroke-dasharray="3,2"/>';
      left += '<line x1="' + (xColR - tfPx).toFixed(1) + '" y1="' + yBootTop.toFixed(1) + '" x2="' + (xColR - tfPx).toFixed(1) + '" y2="' + yPlateTop.toFixed(1) + '" stroke="' + accent + '" stroke-width="0.95" stroke-dasharray="3,2"/>';
      left += '<line data-boot-vweld="L" x1="' + xColL.toFixed(1) + '" y1="' + (yBootTop + 1).toFixed(1) + '" x2="' + xColL.toFixed(1) + '" y2="' + (yPlateTop - 1).toFixed(1) + '" stroke="' + loadC + '" stroke-width="2.3"/>';
      left += '<line data-boot-vweld="R" x1="' + xColR.toFixed(1) + '" y1="' + (yBootTop + 1).toFixed(1) + '" x2="' + xColR.toFixed(1) + '" y2="' + (yPlateTop - 1).toFixed(1) + '" stroke="' + loadC + '" stroke-width="2.3"/>';
      // 两端封口横隔板竖线与外侧翼缘对位横肋投影
      (g.diaphInXs || []).forEach(function (xd) {
        var xdp = cx + (xd / Math.max(g.L * 0.5, 1)) * (pW * 0.5);
        var yTopAtX = (Math.abs(xdp - cx) <= (xCrestR - cx)) ? yBootTop : yBootEndTop;
        left += '<line x1="' + xdp.toFixed(1) + '" y1="' + yTopAtX.toFixed(1) + '" x2="' + xdp.toFixed(1) + '" y2="' + yPlateTop.toFixed(1) + '" stroke="' + accent + '" stroke-width="1.1" stroke-dasharray="2.5,2"/>';
      });
      // 左右锚栓支承水平顶盖板（坐于主靴梁两端水平台阶顶面 yBootEndTop 上）
      var capHalfW = clamp(((c.boot ? c.boot.bTop : 90) * 0.5 / Math.max(g.L * 0.5, 1)) * (pW * 0.5), 11, Math.max(13, (xColL - xPlateL) * 0.48));
      var capL0 = clamp(ancXs[0] - capHalfW, xPlateL, xPlatLIn - 2);
      var capL1 = clamp(ancXs[0] + capHalfW, capL0 + 14, xColL - 4);
      var capR0 = clamp(ancXs[ancXs.length - 1] - capHalfW, xColR + 4, xPlateR - 14);
      var capR1 = clamp(ancXs[ancXs.length - 1] + capHalfW, capR0 + 14, xPlateR);
      var yCapTop = yBootEndTop - topPlatePx;
      left += '<rect data-boot-topcap="L" x="' + capL0.toFixed(1) + '" y="' + yCapTop.toFixed(1) + '" width="' + (capL1 - capL0).toFixed(1) + '" height="' + topPlatePx.toFixed(1) + '" fill="' + loadC + '" fill-opacity="0.86" stroke="' + txtC + '" stroke-width="1.0"/>';
      left += '<rect data-boot-topcap="R" x="' + capR0.toFixed(1) + '" y="' + yCapTop.toFixed(1) + '" width="' + (capR1 - capR0).toFixed(1) + '" height="' + topPlatePx.toFixed(1) + '" fill="' + loadC + '" fill-opacity="0.86" stroke="' + txtC + '" stroke-width="1.0"/>';
      left += '<text x="' + cx.toFixed(1) + '" y="' + ((yBootTop + yPlateTop) * 0.5 + 3).toFixed(1) + '" text-anchor="middle" fill="' + txtC + '" font-size="10" font-weight="700">主靴梁×2 (贯通L)</text>';
      left += svgDimV(yBootTop, yPlateTop, xPlateR + 22, "h靴=" + g.bootH, accent, xCrestR, "right");
      left += '<text x="' + (capR1 + 5).toFixed(1) + '" y="' + (yCapTop + 2).toFixed(1) + '" fill="' + loadC + '" font-size="10" font-weight="600">顶板t' + g.bootTopT + '</text>';
    } else if (res.useStiff) {
      // 【2. 平板式带竖向加劲肋（无靴梁顶板！）】：纯三角形/斜切角竖向加劲肋，顶部敞开，锚栓压在底板上
      var yStTop = yPlateTop - stHpx;
      var yChamf = yPlateTop - Math.min(18, stHpx * 0.28);
      left += '<polygon points="' + xColL.toFixed(1) + ',' + yStTop.toFixed(1) + ' ' + xColL.toFixed(1) + ',' + yPlateTop.toFixed(1) + ' ' + xPlateL.toFixed(1) + ',' + yPlateTop.toFixed(1) + ' ' + xPlateL.toFixed(1) + ',' + yChamf.toFixed(1) + ' ' + (xColL - 6).toFixed(1) + ',' + yStTop.toFixed(1) + '" fill="' + stiffF + '" stroke="' + accent + '" stroke-width="1.3"/>';
      left += '<polygon points="' + xColR.toFixed(1) + ',' + yStTop.toFixed(1) + ' ' + xColR.toFixed(1) + ',' + yPlateTop.toFixed(1) + ' ' + xPlateR.toFixed(1) + ',' + yPlateTop.toFixed(1) + ' ' + xPlateR.toFixed(1) + ',' + yChamf.toFixed(1) + ' ' + (xColR + 6).toFixed(1) + ',' + yStTop.toFixed(1) + '" fill="' + stiffF + '" stroke="' + accent + '" stroke-width="1.3"/>';
      if (!res.isBox && g.transRibXs && g.transRibXs.length) {
        g.transRibXs.forEach(function (xr) {
          var rxEl = cx + (xr / Math.max(g.Hc * 0.5, 1)) * (colW * 0.5);
          left += '<rect x="' + (rxEl - 2.0).toFixed(1) + '" y="' + (yPlateTop - stHpx * 0.85).toFixed(1) + '" width="4.0" height="' + (stHpx * 0.85).toFixed(1) + '" fill="' + stiffF + '" stroke="' + accent + '" stroke-width="1.0"/>';
        });
      }
      left += svgDimV(yStTop, yPlateTop, xPlateR + 22, "h肋=" + g.stiffH, accent, xPlateR, "right");
    }

    // 柱脚底板
    left += '<rect x="' + xPlateL.toFixed(1) + '" y="' + yPlateTop.toFixed(1) + '" width="' + pW.toFixed(1) + '" height="' + pH.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.86" stroke="' + txtC + '" stroke-width="1.1"/>';

    // 地脚锚栓（立面精确位置：靴梁式穿端部支承顶板、靴梁腔内虚线；平板式压底板+垫板；铰接内锚位于翼缘内侧！）
    var yNutSeat = isBoot ? (yBootEndTop - topPlatePx) : yPlateTop;
    var yAncTop = yNutSeat - 14;
    var yAncBot = yConcTop + footH - 12;
    ancXs.forEach(function (xa, idx) {
      if (isBoot) {
        left += '<line x1="' + xa.toFixed(1) + '" y1="' + yAncTop.toFixed(1) + '" x2="' + xa.toFixed(1) + '" y2="' + (yNutSeat + topPlatePx).toFixed(1) + '" stroke="' + rebarC + '" stroke-width="2.5"/>';
        left += '<line x1="' + xa.toFixed(1) + '" y1="' + (yNutSeat + topPlatePx).toFixed(1) + '" x2="' + xa.toFixed(1) + '" y2="' + yPlateTop.toFixed(1) + '" stroke="' + rebarC + '" stroke-width="2.1" stroke-dasharray="3,2"/>';
        left += '<line x1="' + xa.toFixed(1) + '" y1="' + yPlateTop.toFixed(1) + '" x2="' + xa.toFixed(1) + '" y2="' + yAncBot.toFixed(1) + '" stroke="' + rebarC + '" stroke-width="2.5"/>';
      } else {
        left += '<line x1="' + xa.toFixed(1) + '" y1="' + yAncTop.toFixed(1) + '" x2="' + xa.toFixed(1) + '" y2="' + yAncBot.toFixed(1) + '" stroke="' + rebarC + '" stroke-width="2.5"/>';
        left += '<rect x="' + (xa - 7.5).toFixed(1) + '" y="' + (yNutSeat - 3.5).toFixed(1) + '" width="15" height="3.5" fill="' + loadC + '" stroke="' + txtC + '" stroke-width="0.7"/>';
      }
      left += '<rect x="' + (xa - 5.2).toFixed(1) + '" y="' + (yNutSeat - 7.5).toFixed(1) + '" width="10.4" height="3.6" fill="' + rebarC + '"/>';
      left += '<rect x="' + (xa - 5.2).toFixed(1) + '" y="' + (yNutSeat - 11.5).toFixed(1) + '" width="10.4" height="3.4" fill="' + rebarC + '" fill-opacity="0.85"/>';
      left += '<line x1="' + (xa - 7.5).toFixed(1) + '" y1="' + yAncBot.toFixed(1) + '" x2="' + (xa + 7.5).toFixed(1) + '" y2="' + yAncBot.toFixed(1) + '" stroke="' + rebarC + '" stroke-width="2.8"/>';
      if (idx === 0 && c.NtBolt > 0.1) {
        left += svgArrow(xa, yAncTop - 1, xa, yAncTop - 20, rebarC, 1.8);
        left += '<text x="' + (xa - 4).toFixed(1) + '" y="' + (yAncTop - 22).toFixed(1) + '" text-anchor="end" fill="' + rebarC + '" font-size="10" font-weight="600">Nt=' + fx(c.NtBolt, 0) + '</text>';
      }
    });

    // 抗剪键
    if (res.params.useShearKey) {
      var kWpx = clamp(g.keyH * scL * 0.85, 16, 28);
      var kDpx = clamp(g.keyD * scL * 0.75, 18, 34);
      left += '<rect x="' + (cx - kWpx * 0.5).toFixed(1) + '" y="' + yPlateBot.toFixed(1) + '" width="' + kWpx.toFixed(1) + '" height="' + (groutPx + kDpx).toFixed(1) + '" fill="' + compC + '" fill-opacity="0.78" stroke="' + txtC + '" stroke-width="1.1"/>';
      left += '<text x="' + (cx + kWpx * 0.5 + 5).toFixed(1) + '" y="' + (yPlateBot + groutPx + kDpx * 0.65).toFixed(1) + '" fill="' + compC + '" font-size="10" font-weight="600">抗剪键d=' + g.keyD + '</text>';
    }

    // 外荷载箭头：N、V（仅刚接绘 M，铰接绘铰接标识且绝不画 M！）
    if (f.N >= 0) {
      left += svgArrow(cx, 32, cx, yColTop - 2, loadC, 2.2);
      left += '<text x="' + (cx + 6).toFixed(1) + '" y="44" fill="' + loadC + '" font-size="10" font-weight="700">N=' + fx(f.N, 0) + 'kN</text>';
    } else {
      left += svgArrow(cx, yColTop - 2, cx, 32, rebarC, 2.2);
      left += '<text x="' + (cx + 6).toFixed(1) + '" y="44" fill="' + rebarC + '" font-size="10" font-weight="700">N=' + fx(f.N, 0) + 'kN(拔)</text>';
    }
    if (res.isFixed && f.M > 0.1) {
      left += svgMomentArc(cx, yColTop + 2, 24, rebarC, "M=" + fx(f.M, 0) + "kN·m", cx - 30, 44, "end");
    } else if (isPin) {
      left += '<text x="' + (xColL - 8).toFixed(1) + '" y="44" text-anchor="end" fill="' + compC + '" font-size="10" font-weight="700">铰接(M=0)</text>';
    }
    if (f.V > 0.1) {
      left += svgArrow(xColL - 44, yColTop + 28, xColL - 4, yColTop + 28, loadC, 2.0);
      left += '<text x="' + (xColL - 46).toFixed(1) + '" y="' + (yColTop + 31).toFixed(1) + '" text-anchor="end" fill="' + loadC + '" font-size="10" font-weight="700">V=' + fx(f.V, 0) + '</text>';
    }

    // 底部与左侧标注
    left += svgDimH(xPlateL, xPlateR, yConcTop + footH + 17, "L=" + g.L + "mm (t=" + g.tBase + ")", dimC, yConcTop + footH, true);
    left += svgDimV(yConcTop, yAncBot, cx - footW * 0.5 - 10, "la≥" + g.laMin, rebarC, ancXs[0], "left");
    var footNote = isBoot
      ? ('靴梁' + g.bootH + '×' + g.bootT + ' · 顶板t' + g.bootTopT + ' · ' + (res.colWeldType === "butt" ? "翼缘全熔透" : ("角焊hf=" + g.colHf)))
      : ((res.useStiff ? ('竖肋' + g.stiffH + '×' + g.stiffT + '(' + g.ribYs.length + '道/侧)') : '纯平板无肋') + ' · 垫板t' + g.washerT + ' · ' + (res.milledEnd ? '铣平顶紧' : '非铣平'));
    left += '<text x="12" y="' + (H1 - 7) + '" fill="' + dimC + '" font-size="10">' + footNote + ' · 灌浆' + g.groutT + 'mm</text></svg>';

    /* ---- 右图：底板平面详图（严格对应三种构造：通长靴梁+锚栓盒 / 平板加劲肋 / 铰接光板内锚） ---- */
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">底板平面布置 (' + g.nTotAnch + '×M' + g.dA + ' · ' + (res.layout === "four_side" ? "四周" : (res.layout === "inner_pin" ? "翼缘内锚" : "双侧")) + ')</text>';

    var rcx = 176, rcy = 152;
    var scP = Math.min(200 / g.L, 168 / g.B);
    var bpW = g.L * scP, bpH = g.B * scP;
    var bx0 = rcx - bpW * 0.5, by0 = rcy - bpH * 0.5;
    var colPW = g.Hc * scP, colPH = g.Bc * scP;
    var cx0 = rcx - colPW * 0.5, cy0 = rcy - colPH * 0.5;
    var tfP = Math.max(3.5, g.tf * scP * 1.2), twP = Math.max(3, g.tw * scP * 1.2);
    var stTP = Math.max(2.5, g.stiffT * scP * 1.15);
    var btTP = Math.max(3.6, g.bootT * scP * 1.25);

    // 底板外框
    right += '<rect x="' + bx0.toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + bpW.toFixed(1) + '" height="' + bpH.toFixed(1) + '" fill="' + concF + '" stroke="' + accent + '" stroke-width="1.8"/>';
    // 抗剪键虚线
    if (res.params.useShearKey) {
      var kpW = Math.min(g.keyH * scP, colPW * 0.65), kpH = Math.min(g.keyB * scP, colPH * 0.65);
      right += '<rect x="' + (rcx - kpW * 0.5).toFixed(1) + '" y="' + (rcy - kpH * 0.5).toFixed(1) + '" width="' + kpW.toFixed(1) + '" height="' + kpH.toFixed(1) + '" fill="none" stroke="' + compC + '" stroke-width="1.2" stroke-dasharray="4,2"/>';
    }

    // 按三种真实构造分别绘制平面投影：
    if (isBoot) {
      // 【靴梁式刚接平面（顶视图）】：
      // 1) 一上一下两道平行于柱腹板、沿水平弯矩方向贯通全长 L 的主靴梁（紧贴柱两翼缘上下侧端面 y = ±[Bc/2, Bc/2+bootT]）！
      var yBootTopOut = Math.max(by0, cy0 - btTP);
      var yBootBotIn = cy0 + colPH;
      var yBootBotOut = Math.min(by0 + bpH, yBootBotIn + btTP);
      var hWingTop = Math.max(0, yBootTopOut - by0);
      var hWingBot = Math.max(0, (by0 + bpH) - yBootBotOut);

      // 2) 先绘靴梁间与靴梁外侧的锚栓支承顶盖板 / 托座虚线框（位于主靴梁与锚栓之下层，层次清晰）
      var hasInLeft = g.anchors.some(function (a) { return a.role === "left" && a.boxLoc === "in"; });
      var hasInRight = g.anchors.some(function (a) { return a.role === "right" && a.boxLoc === "in"; });
      var bTopPlanPx = clamp(((c.boot ? c.boot.bTop : 90) * scP), 16, Math.max(18, (cx0 - bx0) - 3));
      var aPlanOff = g.aDist * scP;
      if (hasInLeft) {
        var xCapL0 = clamp(rcx - aPlanOff - bTopPlanPx * 0.5, bx0 + 1, Math.max(bx0 + 2, cx0 - 16));
        var xCapL1 = clamp(rcx - aPlanOff + bTopPlanPx * 0.5, xCapL0 + 12, Math.max(xCapL0 + 12, cx0 - 1.5));
        right += '<rect data-boot-cap="between" x="' + xCapL0.toFixed(1) + '" y="' + yBootTopOut.toFixed(1) + '" width="' + (xCapL1 - xCapL0).toFixed(1) + '" height="' + (yBootBotOut - yBootTopOut).toFixed(1) + '" fill="' + topCapF + '" stroke="' + loadC + '" stroke-width="1.0" stroke-dasharray="3,1.5"/>';
      }
      if (hasInRight) {
        var xCapR0 = clamp(rcx + aPlanOff - bTopPlanPx * 0.5, Math.min(cx0 + colPW + 1.5, bx0 + bpW - 14), bx0 + bpW - 13);
        var xCapR1 = clamp(rcx + aPlanOff + bTopPlanPx * 0.5, xCapR0 + 12, bx0 + bpW - 1);
        right += '<rect data-boot-cap="between" x="' + xCapR0.toFixed(1) + '" y="' + yBootTopOut.toFixed(1) + '" width="' + (xCapR1 - xCapR0).toFixed(1) + '" height="' + (yBootBotOut - yBootTopOut).toFixed(1) + '" fill="' + topCapF + '" stroke="' + loadC + '" stroke-width="1.0" stroke-dasharray="3,1.5"/>';
      }
      var halfBoxX = clamp(g.bootBoxS * 0.5 * scP, 7, bpW * 0.14);
      g.anchors.forEach(function (a) {
        if (a.boxLoc !== "out") { return; }
        var ax = rcx + a.x * scP;
        var xBL = clamp(ax - halfBoxX, bx0 + 1, bx0 + bpW - 11);
        var xBR = clamp(ax + halfBoxX, xBL + 9, bx0 + bpW - 1);
        if (a.y < 0 && hWingTop > 3) {
          right += '<rect data-boot-cap="outside" x="' + xBL.toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + (xBR - xBL).toFixed(1) + '" height="' + hWingTop.toFixed(1) + '" fill="' + topCapF + '" stroke="' + loadC + '" stroke-width="0.95" stroke-dasharray="3,1.5"/>';
          right += '<rect x="' + (xBL - stTP * 0.5).toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + hWingTop.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.78"/>';
          right += '<rect x="' + (xBR - stTP * 0.5).toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + hWingTop.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.78"/>';
        } else if (a.y > 0 && hWingBot > 3) {
          right += '<rect data-boot-cap="outside" x="' + xBL.toFixed(1) + '" y="' + yBootBotOut.toFixed(1) + '" width="' + (xBR - xBL).toFixed(1) + '" height="' + hWingBot.toFixed(1) + '" fill="' + topCapF + '" stroke="' + loadC + '" stroke-width="0.95" stroke-dasharray="3,1.5"/>';
          right += '<rect x="' + (xBL - stTP * 0.5).toFixed(1) + '" y="' + yBootBotOut.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + hWingBot.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.78"/>';
          right += '<rect x="' + (xBR - stTP * 0.5).toFixed(1) + '" y="' + yBootBotOut.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + hWingBot.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.78"/>';
        }
      });

      // 3) 两主靴梁之间的内横隔板（按 g.diaphInXs）与主靴梁外侧翼板横向加劲肋（按 g.diaphOutXs）
      (g.diaphInXs || []).forEach(function (xd) {
        var rxIn = clamp(rcx + xd * scP - stTP * 0.5, bx0, bx0 + bpW - stTP);
        right += '<rect data-boot-diaph-in="' + xd.toFixed(1) + '" x="' + rxIn.toFixed(1) + '" y="' + cy0.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + colPH.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.68"/>';
      });
      (g.diaphOutXs || []).forEach(function (xo) {
        var rxOut = clamp(rcx + xo * scP - stTP * 0.5, bx0, bx0 + bpW - stTP);
        if (hWingTop > 2) {
          right += '<rect data-boot-diaph-out="' + xo.toFixed(1) + '" x="' + rxOut.toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + hWingTop.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.68"/>';
        }
        if (hWingBot > 2) {
          right += '<rect data-boot-diaph-out="' + xo.toFixed(1) + '" x="' + rxOut.toFixed(1) + '" y="' + yBootBotOut.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + hWingBot.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.68"/>';
        }
      });

      // 4) 绘制一上一下两道沿水平弯矩方向贯通全长 L 的主靴梁本体 + 柱翼缘四角 4 条竖向连接焊缝高亮标记
      right += '<rect data-main-boot="top" x="' + bx0.toFixed(1) + '" y="' + yBootTopOut.toFixed(1) + '" width="' + bpW.toFixed(1) + '" height="' + (cy0 - yBootTopOut).toFixed(1) + '" fill="' + accent + '" fill-opacity="0.92" stroke="' + txtC + '" stroke-width="0.75"/>';
      right += '<rect data-main-boot="bot" x="' + bx0.toFixed(1) + '" y="' + yBootBotIn.toFixed(1) + '" width="' + bpW.toFixed(1) + '" height="' + (yBootBotOut - yBootBotIn).toFixed(1) + '" fill="' + accent + '" fill-opacity="0.92" stroke="' + txtC + '" stroke-width="0.75"/>';
      // 4 处柱翼缘与主靴梁竖向焊缝（x = cx0, cx0+colPW-tfP；y = cy0, yBootBotIn）
      var wBarW = Math.max(tfP + 2, 5.5);
      [[cx0 - 1, cy0 - 1.3], [cx0 + colPW - tfP - 1, cy0 - 1.3], [cx0 - 1, yBootBotIn - 1.3], [cx0 + colPW - tfP - 1, yBootBotIn - 1.3]].forEach(function (pt) {
        right += '<rect data-boot-weld4="1" x="' + pt[0].toFixed(1) + '" y="' + pt[1].toFixed(1) + '" width="' + wBarW.toFixed(1) + '" height="2.6" fill="' + loadC + '"/>';
      });
      right += '<text x="' + rcx.toFixed(1) + '" y="32" text-anchor="middle" fill="' + accent + '" font-size="10" font-weight="700">双主靴梁(平行腹板贯通L) + 横隔板</text>';
    } else if (res.useStiff) {
      // 【平板式带竖向加劲肋平面】：严格按计算引擎输出的 g.ribYs 与 g.transRibXs 绘制，与锚栓一一对应、绝不硬编码打架！
      var ribYArr = (g.ribYs && g.ribYs.length) ? g.ribYs : [];
      var transXArr = (g.transRibXs && g.transRibXs.length) ? g.transRibXs : [];
      ribYArr.forEach(function (yr) {
        var ry = rcy + yr * scP - stTP * 0.5;
        var wL = Math.max(2, cx0 - bx0);
        var wR = Math.max(2, bx0 + bpW - (cx0 + colPW));
        right += '<rect x="' + bx0.toFixed(1) + '" y="' + ry.toFixed(1) + '" width="' + wL.toFixed(1) + '" height="' + stTP.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.72" data-rib-y="' + yr.toFixed(1) + '"/>';
        right += '<rect x="' + (cx0 + colPW).toFixed(1) + '" y="' + ry.toFixed(1) + '" width="' + wR.toFixed(1) + '" height="' + stTP.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.72" data-rib-y="' + yr.toFixed(1) + '"/>';
      });
      if (res.isBox) {
        transXArr.forEach(function (xr) {
          var rx = rcx + xr * scP - stTP * 0.5;
          right += '<rect x="' + rx.toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + Math.max(2, cy0 - by0).toFixed(1) + '" fill="' + accent + '" fill-opacity="0.72" data-rib-x="' + xr.toFixed(1) + '"/>';
          right += '<rect x="' + rx.toFixed(1) + '" y="' + (cy0 + colPH).toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + Math.max(2, by0 + bpH - cy0 - colPH).toFixed(1) + '" fill="' + accent + '" fill-opacity="0.72" data-rib-x="' + xr.toFixed(1) + '"/>';
        });
      } else {
        transXArr.forEach(function (xr) {
          var rx = rcx + xr * scP - stTP * 0.5;
          right += '<rect x="' + rx.toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + Math.max(2, rcy - twP * 0.5 - by0).toFixed(1) + '" fill="' + accent + '" fill-opacity="0.72" data-rib-x="' + xr.toFixed(1) + '"/>';
          right += '<rect x="' + rx.toFixed(1) + '" y="' + (rcy + twP * 0.5).toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + Math.max(2, by0 + bpH - rcy - twP * 0.5).toFixed(1) + '" fill="' + accent + '" fill-opacity="0.72" data-rib-x="' + xr.toFixed(1) + '"/>';
        });
        // H型钢翼缘端外延至底板边缘的加劲肋（消除翼缘外侧悬挑）
        var flExtArr = (g.flangeExtRibXs && g.flangeExtRibXs.length) ? g.flangeExtRibXs : [];
        flExtArr.forEach(function (xf) {
          var rxf = rcx + xf * scP - stTP * 0.5;
          var hExtTop = Math.max(0, cy0 - by0);
          var hExtBot = Math.max(0, by0 + bpH - (cy0 + colPH));
          if (hExtTop > 1.5) {
            right += '<rect x="' + rxf.toFixed(1) + '" y="' + by0.toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + hExtTop.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.82" data-flange-rib-x="' + xf.toFixed(1) + '"/>';
          }
          if (hExtBot > 1.5) {
            right += '<rect x="' + rxf.toFixed(1) + '" y="' + (cy0 + colPH).toFixed(1) + '" width="' + stTP.toFixed(1) + '" height="' + hExtBot.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.82" data-flange-rib-x="' + xf.toFixed(1) + '"/>';
          }
        });
      }
    }

    // 钢柱截面轮廓（H型钢 vs 矩形钢管）
    if (res.isBox) {
      right += '<rect x="' + cx0.toFixed(1) + '" y="' + cy0.toFixed(1) + '" width="' + colPW.toFixed(1) + '" height="' + colPH.toFixed(1) + '" fill="' + steelF + '" stroke="' + txtC + '" stroke-width="2.0"/>';
      right += '<rect x="' + (cx0 + tfP).toFixed(1) + '" y="' + (cy0 + tfP).toFixed(1) + '" width="' + Math.max(8, colPW - 2 * tfP).toFixed(1) + '" height="' + Math.max(8, colPH - 2 * tfP).toFixed(1) + '" fill="' + concF + '" stroke="' + txtC + '" stroke-width="1.2"/>';
    } else {
      right += '<rect x="' + cx0.toFixed(1) + '" y="' + cy0.toFixed(1) + '" width="' + tfP.toFixed(1) + '" height="' + colPH.toFixed(1) + '" fill="' + txtC + '" fill-opacity="0.85"/>';
      right += '<rect x="' + (cx0 + colPW - tfP).toFixed(1) + '" y="' + cy0.toFixed(1) + '" width="' + tfP.toFixed(1) + '" height="' + colPH.toFixed(1) + '" fill="' + txtC + '" fill-opacity="0.85"/>';
      right += '<rect x="' + (cx0 + tfP).toFixed(1) + '" y="' + (rcy - twP * 0.5).toFixed(1) + '" width="' + Math.max(4, colPW - 2 * tfP).toFixed(1) + '" height="' + twP.toFixed(1) + '" fill="' + txtC + '" fill-opacity="0.85"/>';
    }

    // 全部锚栓孔位（平板式同步画方形锚栓垫板轮廓；若与加劲肋发生净距冲突则以虚线红圈告警）
    var clrCkSvg = res.checks.filter(function (ck) { return ck.id === "clearance"; })[0];
    var hasClrClash = false;
    g.anchors.forEach(function (a) {
      var px = rcx + a.x * scP, py = rcy + a.y * scP;
      if (!isBoot) {
        var wp = clamp(g.dA * 2.4 * scP, 11, 18);
        right += '<rect x="' + (px - wp * 0.5).toFixed(1) + '" y="' + (py - wp * 0.5).toFixed(1) + '" width="' + wp.toFixed(1) + '" height="' + wp.toFixed(1) + '" fill="' + topCapF + '" stroke="' + loadC + '" stroke-width="0.85"/>';
      }
      right += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="4.5" fill="' + rebarC + '" stroke="' + pal.bg + '" stroke-width="1"/>';
      right += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="7.5" fill="none" stroke="' + rebarC + '" stroke-width="0.8" stroke-dasharray="2,1.5"/>';
      if (!isBoot && res.useStiff && clrCkSvg && !clrCkSvg.ok) {
        var clash = false;
        if (a.role === "left" || a.role === "right" || a.role === "inner") {
          (g.ribYs || []).forEach(function (yr) { if (Math.abs(a.y - yr) < g.clearanceReq - 1e-3) { clash = true; } });
        }
        if (a.role === "side" || a.role === "inner") {
          (g.transRibXs || []).forEach(function (xr) { if (Math.abs(a.x - xr) < g.clearanceReq - 1e-3) { clash = true; } });
        }
        if (a.role === "side" || ((a.role === "left" || a.role === "right") && Math.abs(a.y) > g.Bc * 0.5 - g.clearanceReq * 0.5)) {
          (g.flangeExtRibXs || []).forEach(function (xf) { if (Math.abs(a.x - xf) < g.clearanceReq - 1e-3) { clash = true; } });
        }
        if (clash) {
          hasClrClash = true;
          right += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="11.5" fill="none" stroke="' + rebarC + '" stroke-width="1.8" stroke-dasharray="3,2"/>';
        }
      }
    });
    if (hasClrClash) {
      right += '<text x="' + (W2 - 10) + '" y="18" text-anchor="end" fill="' + rebarC + '" font-size="10" font-weight="700">⚠ 肋栓净距冲突</text>';
    }

    // 平面标注
    right += svgDimH(bx0, bx0 + bpW, by0 - 16, "L=" + g.L, dimC, by0, false);
    right += svgDimV(by0, by0 + bpH, bx0 - 16, "B=" + g.B, dimC, bx0, "left");
    right += svgDimH(cx0, cx0 + colPW, by0 + bpH + 16, "Hc=" + g.Hc + (res.layout === "inner_pin" ? " (内锚)" : (" (e=" + g.edgeA + ")")), accent, cy0 + colPH, true);
    right += '<text x="' + (W2 * 0.5).toFixed(1) + '" y="' + (H2 - 22) + '" text-anchor="middle" fill="' + txtC + '" font-size="10" font-weight="600">控制:' + esc(c.ctrlPanel.name) + ' · t=' + g.tBase + '≥' + fx(Math.max(c.tReq, c.tMinConstruct), 1) + 'mm</text>';
    right += '<text x="' + (W2 * 0.5).toFixed(1) + '" y="' + (H2 - 7) + '" text-anchor="middle" fill="' + dimC + '" font-size="10">' + (isBoot ? ('靴梁顶板t=' + g.bootTopT + '≥' + fx(c.boot.tTopReq, 1) + ' · ') : (res.useStiff ? ('加劲肋' + g.ribYs.length + '道/侧 · ') : '')) + 'Nt=' + fx(c.NtBolt, 1) + 'kN · Vfric=' + fx(c.Vfric, 1) + 'kN</text></svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderSteelConnSVG(res, pal, viewMode) {
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399", loadC = pal.load || "#fb923c";
    var accent = pal.accent || "#60a5fa", dimC = pal.dim || "#94a3b8", txtC = pal.text || "#e2e8f0";
    var stiffF = pal.isLight ? "rgba(59,130,246,0.18)" : "rgba(96,165,250,0.22)";
    var steelF = pal.isLight ? "rgba(100,116,139,0.20)" : "rgba(148,163,184,0.18)";
    var W1 = 480, H1 = 312, W2 = 340, H2 = 312;

    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg"><rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';

    /* ---- 1. 偏心角焊缝群 SVG ---- */
    if (res.connMode === "weld_group") {
      var gw = res.geom, cw = res.calc, fw = res.forces;
      var wLabel = gw.wType === "four_side" ? "四面围焊" : (gw.wType === "three_side" ? "三面围焊" : "双侧竖缝");
      left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">偏心角焊缝群 (' + wLabel + ' · hf=' + gw.hf + 'mm)</text>';

      var scW = Math.min(148 / gw.Bw, 168 / gw.Lw);
      var pw = clamp(gw.Bw * scW, 74, 152), ph = clamp(gw.Lw * scW, 96, 168);
      var x0 = 132, y0 = 156 - ph * 0.5;
      // 被连接底板与节点板
      left += '<rect x="' + (x0 - 36).toFixed(1) + '" y="' + (y0 - 22).toFixed(1) + '" width="' + (pw + 72).toFixed(1) + '" height="' + (ph + 44).toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.2" stroke-dasharray="4,2"/>';
      left += '<rect x="' + x0.toFixed(1) + '" y="' + y0.toFixed(1) + '" width="' + (pw + 78).toFixed(1) + '" height="' + ph.toFixed(1) + '" fill="' + steelF + '" stroke="' + accent + '" stroke-width="1.5"/>';

      // 焊缝粗红线 + 焊缝短斜线
      var drawWeldLine = function (ax, ay, bx, by) {
        var s = '<line x1="' + ax.toFixed(1) + '" y1="' + ay.toFixed(1) + '" x2="' + bx.toFixed(1) + '" y2="' + by.toFixed(1) + '" stroke="' + rebarC + '" stroke-width="5" stroke-linecap="round"/>';
        return s;
      };
      left += drawWeldLine(x0, y0, x0, y0 + ph);
      if (gw.wType === "double_side") {
        left += drawWeldLine(x0 + pw, y0, x0 + pw, y0 + ph);
      } else if (gw.wType === "three_side") {
        left += drawWeldLine(x0, y0, x0 + pw, y0);
        left += drawWeldLine(x0, y0 + ph, x0 + pw, y0 + ph);
      } else {
        left += drawWeldLine(x0 + pw, y0, x0 + pw, y0 + ph);
        left += drawWeldLine(x0, y0, x0 + pw, y0);
        left += drawWeldLine(x0, y0 + ph, x0 + pw, y0 + ph);
      }

      // 焊缝形心 O 与最不利角点高亮
      var ox = x0 + (gw.xC / gw.Bw) * pw, oy = y0 + ph * 0.5;
      left += '<line x1="' + (ox - 7).toFixed(1) + '" y1="' + oy.toFixed(1) + '" x2="' + (ox + 7).toFixed(1) + '" y2="' + oy.toFixed(1) + '" stroke="' + compC + '" stroke-width="1.3"/>';
      left += '<line x1="' + ox.toFixed(1) + '" y1="' + (oy - 7).toFixed(1) + '" x2="' + ox.toFixed(1) + '" y2="' + (oy + 7).toFixed(1) + '" stroke="' + compC + '" stroke-width="1.3"/>';
      left += '<text x="' + (ox + 6).toFixed(1) + '" y="' + (oy - 6).toFixed(1) + '" fill="' + compC + '" font-size="10" font-weight="700">O</text>';
      left += '<circle cx="' + (x0 + pw).toFixed(1) + '" cy="' + y0.toFixed(1) + '" r="7" fill="none" stroke="' + loadC + '" stroke-width="2"/>';

      // 外荷载 N, V, M
      var xLoad = x0 + pw + 78;
      if (fw.V > 0.1) {
        left += svgArrow(xLoad, oy - 36, xLoad, oy + 26, loadC, 2.1);
        left += '<text x="' + (xLoad + 6).toFixed(1) + '" y="' + (oy + 18).toFixed(1) + '" fill="' + loadC + '" font-size="10" font-weight="700">V=' + fx(fw.V, 0) + '</text>';
      }
      if (Math.abs(fw.N) > 0.1) {
        left += svgArrow(xLoad - 20, oy, xLoad + 26, oy, rebarC, 2.0);
        left += '<text x="' + (xLoad + 28).toFixed(1) + '" y="' + (oy + 3).toFixed(1) + '" fill="' + rebarC + '" font-size="10" font-weight="700">N=' + fx(fw.N, 0) + '</text>';
      }
      if (fw.M_eff > 0.1) {
        left += svgMomentArc(xLoad - 14, oy - 30, 18, rebarC, "M=" + fx(fw.M_eff, 1), xLoad + 8, oy - 42, "start");
      }

      // 尺寸标注
      left += svgDimV(y0, y0 + ph, x0 - 48, "Lw=" + gw.Lw, dimC, x0, "left");
      left += svgDimH(x0, x0 + pw, y0 + ph + 32, "Bw=" + gw.Bw + " (xC=" + fx(gw.xC, 0) + ")", dimC, y0 + ph, true);
      left += '<text x="12" y="' + (H1 - 8) + '" fill="' + loadC + '" font-size="10" font-weight="700">最不利点 τeq=' + fx(cw.tauSum, 1) + ' ≤ ffw=' + cw.ffw + 'MPa (βf=' + fx(cw.betaF, 2) + ')</text>';

      // 右图：角焊缝有效喉厚剖面放大 + 应力分量分解
      right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">角焊缝有效喉厚剖面 (he=0.7hf)</text>';
      var rx0 = 112, ry0 = 162, leg = 74;
      // 垂直板 + 水平板
      right += '<rect x="' + (rx0 - 24) + '" y="' + (ry0 - leg - 26) + '" width="24" height="' + (leg + 26) + '" fill="' + steelF + '" stroke="' + accent + '" stroke-width="1.5"/>';
      right += '<rect x="' + (rx0 - 24) + '" y="' + ry0 + '" width="' + (leg + 96) + '" height="24" fill="' + steelF + '" stroke="' + accent + '" stroke-width="1.5"/>';
      // 焊缝等腰直角三角形
      right += '<polygon points="' + rx0 + ',' + ry0 + ' ' + rx0 + ',' + (ry0 - leg) + ' ' + (rx0 + leg) + ',' + ry0 + '" fill="' + rebarC + '" fill-opacity="0.32" stroke="' + rebarC + '" stroke-width="2"/>';
      // he 垂直虚线
      right += '<line x1="' + rx0 + '" y1="' + ry0 + '" x2="' + (rx0 + leg * 0.5).toFixed(1) + '" y2="' + (ry0 - leg * 0.5).toFixed(1) + '" stroke="' + compC + '" stroke-width="1.8" stroke-dasharray="4,2"/>';
      right += '<text x="' + (rx0 + leg * 0.5 + 8).toFixed(1) + '" y="' + (ry0 - leg * 0.5 - 4).toFixed(1) + '" fill="' + compC + '" font-size="10" font-weight="700">he=' + fx(gw.he, 1) + 'mm</text>';
      right += svgDimV(ry0 - leg, ry0, rx0 - 38, "hf=" + gw.hf, rebarC, rx0, "left");
      right += svgDimH(rx0, rx0 + leg, ry0 + 38, "hf=" + gw.hf + " (构造" + gw.hfMin + "~" + fx(gw.hfMax, 1) + ")", rebarC, ry0, true);
      right += '<text x="170" y="236" text-anchor="middle" fill="' + txtC + '" font-size="10" font-weight="600">Aw=' + fx(gw.A_w, 0) + 'mm² · Iw=' + fx(gw.Iw / 1e4, 0) + 'cm⁴</text>';
      right += '<text x="170" y="256" text-anchor="middle" fill="' + accent + '" font-size="10">τN=' + fx(cw.tauN, 1) + ' · τV=' + fx(cw.tauV, 1) + ' MPa</text>';
      right += '<text x="170" y="276" text-anchor="middle" fill="' + loadC + '" font-size="10">τMx=' + fx(cw.tauMx, 1) + ' · τMy=' + fx(cw.tauMy, 1) + ' MPa</text>';

    /* ---- 2. 梁柱刚接端板节点 SVG ---- */
    } else if (res.connMode === "bolt_weld") {
      var smSvg = global.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
      return (smSvg && typeof smSvg.renderBoltWeldSVG === "function") ? smSvg.renderBoltWeldSVG(res) : "";
    } else if (res.connMode === "endplate") {
      var ge = res.geom, ce = res.calc, fe = res.forces;
      var epTitle = (res.isBoxCol ? "矩形钢管柱" : "H型钢柱") + (res.isFlush ? "平齐" : "外伸") + "端板节点立面";
      left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">' + epTitle + ' (t=' + ge.epT + 'mm)</text>';

      var scE = Math.min(180 / ge.epH, 92 / ge.colHc);
      var colWpx = clamp(ge.colHc * scE, 64, 96);
      var epHpx = clamp(ge.epH * scE, 128, 194);
      var bmHpx = clamp(ge.beamH * scE, 96, epHpx - (res.isFlush ? 8 : 34));
      var epTpx = clamp(ge.epT * scE * 1.6, 8, 14);
      var tfColPx = clamp(ge.colTf * scE * 1.4, 4, 8);
      var tfBmPx = clamp(ge.beamTf * scE * 1.4, 4, 8);
      var xColL = 62, xColR = xColL + colWpx;
      var cyE = 156;
      var yEpTop = cyE - epHpx * 0.5, yEpBot = cyE + epHpx * 0.5;
      var yBmTop = cyE - bmHpx * 0.5, yBmBot = cyE + bmHpx * 0.5;
      var xEpR = xColR + epTpx;
      var xBmR = 374;

      // 钢柱立面（H柱含水平加劲肋 vs 矩形钢管柱含内隔板虚线）
      left += '<rect x="' + xColL.toFixed(1) + '" y="36" width="' + colWpx.toFixed(1) + '" height="226" fill="' + steelF + '" stroke="' + concS + '" stroke-width="1.6"/>';
      if (res.isBoxCol) {
        left += '<line x1="' + (xColL + tfColPx).toFixed(1) + '" y1="36" x2="' + (xColL + tfColPx).toFixed(1) + '" y2="262" stroke="' + concS + '" stroke-width="1.1" stroke-dasharray="4,2"/>';
        left += '<line x1="' + (xColR - tfColPx).toFixed(1) + '" y1="36" x2="' + (xColR - tfColPx).toFixed(1) + '" y2="262" stroke="' + concS + '" stroke-width="1.1" stroke-dasharray="4,2"/>';
      } else {
        left += '<rect x="' + xColL.toFixed(1) + '" y="36" width="' + tfColPx.toFixed(1) + '" height="226" fill="' + concS + '" fill-opacity="0.28" stroke="' + concS + '" stroke-width="1"/>';
        left += '<rect x="' + (xColR - tfColPx).toFixed(1) + '" y="36" width="' + tfColPx.toFixed(1) + '" height="226" fill="' + concS + '" fill-opacity="0.28" stroke="' + concS + '" stroke-width="1"/>';
      }
      // 柱水平加劲肋 / 矩形钢管内隔板
      if (res.useColStiff) {
        var stDash = res.isBoxCol ? ' stroke-dasharray="4,2"' : '';
        left += '<rect x="' + (xColL + tfColPx).toFixed(1) + '" y="' + yBmTop.toFixed(1) + '" width="' + (colWpx - 2 * tfColPx).toFixed(1) + '" height="' + tfBmPx.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.55" stroke="' + accent + '" stroke-width="1.2"' + stDash + '/>';
        left += '<rect x="' + (xColL + tfColPx).toFixed(1) + '" y="' + (yBmBot - tfBmPx).toFixed(1) + '" width="' + (colWpx - 2 * tfColPx).toFixed(1) + '" height="' + tfBmPx.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.55" stroke="' + accent + '" stroke-width="1.2"' + stDash + '/>';
      }

      // 端板
      left += '<rect x="' + xColR.toFixed(1) + '" y="' + yEpTop.toFixed(1) + '" width="' + epTpx.toFixed(1) + '" height="' + epHpx.toFixed(1) + '" fill="' + accent + '" fill-opacity="0.88" stroke="' + txtC + '" stroke-width="1.1"/>';
      // 端板外伸三角加劲肋
      if (res.useEpRib) {
        var ribLenPx = clamp(ge.epRibH * scE * 1.15, 28, 56);
        left += '<polygon points="' + xEpR.toFixed(1) + ',' + yEpTop.toFixed(1) + ' ' + xEpR.toFixed(1) + ',' + yBmTop.toFixed(1) + ' ' + (xEpR + ribLenPx).toFixed(1) + ',' + yBmTop.toFixed(1) + '" fill="' + stiffF + '" stroke="' + accent + '" stroke-width="1.3"/>';
        left += '<polygon points="' + xEpR.toFixed(1) + ',' + yEpBot.toFixed(1) + ' ' + xEpR.toFixed(1) + ',' + yBmBot.toFixed(1) + ' ' + (xEpR + ribLenPx).toFixed(1) + ',' + yBmBot.toFixed(1) + '" fill="' + stiffF + '" stroke="' + accent + '" stroke-width="1.3"/>';
      }

      // 钢梁（上下翼缘 + 腹板）
      left += '<rect x="' + xEpR.toFixed(1) + '" y="' + yBmTop.toFixed(1) + '" width="' + (xBmR - xEpR).toFixed(1) + '" height="' + bmHpx.toFixed(1) + '" fill="' + steelF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      left += '<rect x="' + xEpR.toFixed(1) + '" y="' + yBmTop.toFixed(1) + '" width="' + (xBmR - xEpR).toFixed(1) + '" height="' + tfBmPx.toFixed(1) + '" fill="' + concS + '" fill-opacity="0.36" stroke="' + concS + '" stroke-width="1"/>';
      left += '<rect x="' + xEpR.toFixed(1) + '" y="' + (yBmBot - tfBmPx).toFixed(1) + '" width="' + (xBmR - xEpR).toFixed(1) + '" height="' + tfBmPx.toFixed(1) + '" fill="' + concS + '" fill-opacity="0.36" stroke="' + concS + '" stroke-width="1"/>';

      // 高强螺栓排（按实际 y_i 映射，受拉排红色 + 受压排绿色）
      var yCompFlange = yBmBot - tfBmPx * 0.5;
      var yScaleEp = (bmHpx - tfBmPx) / Math.max(ge.h0, 1);
      ge.boltRows.forEach(function (br) {
        var by = yCompFlange - br.y * yScaleEp;
        var bCol = br.zone.indexOf("tens") >= 0 ? rebarC : compC;
        left += '<line x1="' + (xColR - tfColPx - 8).toFixed(1) + '" y1="' + by.toFixed(1) + '" x2="' + (xEpR + 10).toFixed(1) + '" y2="' + by.toFixed(1) + '" stroke="' + bCol + '" stroke-width="3.2"/>';
        left += '<rect x="' + (xColR - tfColPx - 11).toFixed(1) + '" y="' + (by - 3.5).toFixed(1) + '" width="4.5" height="7" fill="' + bCol + '"/>';
        left += '<rect x="' + (xEpR + 6).toFixed(1) + '" y="' + (by - 3.5).toFixed(1) + '" width="4.5" height="7" fill="' + bCol + '"/>';
      });

      // 外荷载 N, V, M
      if (fe.V > 0.1) {
        left += svgArrow(xBmR + 16, yBmTop + 12, xBmR + 16, yBmTop + 56, loadC, 2.0);
        left += '<text x="' + (xBmR + 22).toFixed(1) + '" y="' + (yBmTop + 42).toFixed(1) + '" fill="' + loadC + '" font-size="10" font-weight="700">V=' + fx(fe.V, 0) + '</text>';
      }
      if (Math.abs(fe.N) > 0.1) {
        left += svgArrow(xBmR + 4, cyE, xBmR + 38, cyE, rebarC, 1.9);
        left += '<text x="' + (xBmR + 40).toFixed(1) + '" y="' + (cyE + 3).toFixed(1) + '" fill="' + rebarC + '" font-size="10" font-weight="700">N=' + fx(fe.N, 0) + '</text>';
      }
      if (fe.M > 0.1) {
        left += svgMomentArc(xBmR - 26, yBmTop - 16, 18, rebarC, "M=" + fx(fe.M, 0) + "kN·m", xBmR - 2, yBmTop - 24, "start");
      }

      // 尺寸标注
      left += svgDimH(xColL, xColR, 275, "Hc=" + ge.colHc, dimC, 262, true);
      left += svgDimV(yBmTop, yBmBot, xBmR - 58, "H=" + ge.beamH, dimC, xBmR, "left");
      left += '<text x="12" y="' + (H1 - 6) + '" fill="' + dimC + '" font-size="10">' + (res.useColStiff ? (res.isBoxCol ? '内隔板t=' + ge.colStiffT : '柱水平肋t=' + ge.colStiffT) : '柱无加劲肋') + ' · 翼缘焊hf=' + ge.hfF + ' · Nt1=' + fx(ce.NtBolt, 1) + 'kN</text>';

      // 右图：端板正面布置详图（端板 + H梁轮廓 + 加劲肋 + 全部螺栓 + sb/ew/epB/epH）
      right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">端板正面布置 (' + ge.epB + '×' + ge.epH + '×' + ge.epT + ')</text>';
      var rcxE = 178, rcyE = 152;
      var scF = Math.min(136 / ge.epB, 196 / ge.epH);
      var fW = ge.epB * scF, fH = ge.epH * scF;
      var fx0 = rcxE - fW * 0.5, fy0 = rcyE - fH * 0.5;
      var bmFW = ge.beamB * scF, bmFH = ge.beamH * scF;
      var bmFTf = Math.max(3.5, ge.beamTf * scF * 1.25), bmFTw = Math.max(3, ge.beamTw * scF * 1.25);
      var byTopF = rcyE - bmFH * 0.5, byBotF = rcyE + bmFH * 0.5;

      right += '<rect x="' + fx0.toFixed(1) + '" y="' + fy0.toFixed(1) + '" width="' + fW.toFixed(1) + '" height="' + fH.toFixed(1) + '" fill="' + concF + '" stroke="' + accent + '" stroke-width="1.8"/>';
      // 梁 H 截面阴影
      right += '<rect x="' + (rcxE - bmFW * 0.5).toFixed(1) + '" y="' + byTopF.toFixed(1) + '" width="' + bmFW.toFixed(1) + '" height="' + bmFTf.toFixed(1) + '" fill="' + txtC + '" fill-opacity="0.72"/>';
      right += '<rect x="' + (rcxE - bmFW * 0.5).toFixed(1) + '" y="' + (byBotF - bmFTf).toFixed(1) + '" width="' + bmFW.toFixed(1) + '" height="' + bmFTf.toFixed(1) + '" fill="' + txtC + '" fill-opacity="0.72"/>';
      right += '<rect x="' + (rcxE - bmFTw * 0.5).toFixed(1) + '" y="' + (byTopF + bmFTf).toFixed(1) + '" width="' + bmFTw.toFixed(1) + '" height="' + Math.max(8, bmFH - 2 * bmFTf).toFixed(1) + '" fill="' + txtC + '" fill-opacity="0.72"/>';
      // 外伸加劲肋正面投影
      if (res.useEpRib) {
        var rTp = Math.max(3, ge.epRibT * scF * 1.2);
        right += '<rect x="' + (rcxE - rTp * 0.5).toFixed(1) + '" y="' + fy0.toFixed(1) + '" width="' + rTp.toFixed(1) + '" height="' + Math.max(4, byTopF - fy0).toFixed(1) + '" fill="' + accent + '"/>';
        right += '<rect x="' + (rcxE - rTp * 0.5).toFixed(1) + '" y="' + byBotF.toFixed(1) + '" width="' + rTp.toFixed(1) + '" height="' + Math.max(4, fy0 + fH - byBotF).toFixed(1) + '" fill="' + accent + '"/>';
      }
      // 螺栓双列阵列
      var sbPx = ge.sb * scF;
      var yCompF = byBotF - bmFTf * 0.5;
      var yScF = (bmFH - bmFTf) / Math.max(ge.h0, 1);
      ge.boltRows.forEach(function (br) {
        var byF = yCompF - br.y * yScF;
        var bCol = br.zone.indexOf("tens") >= 0 ? rebarC : compC;
        right += '<circle cx="' + (rcxE - sbPx * 0.5).toFixed(1) + '" cy="' + byF.toFixed(1) + '" r="4.6" fill="' + bCol + '" stroke="' + pal.bg + '" stroke-width="0.9"/>';
        right += '<circle cx="' + (rcxE + sbPx * 0.5).toFixed(1) + '" cy="' + byF.toFixed(1) + '" r="4.6" fill="' + bCol + '" stroke="' + pal.bg + '" stroke-width="0.9"/>';
      });
      right += svgDimH(fx0, fx0 + fW, fy0 - 15, "B=" + ge.epB, dimC, fy0, false);
      right += svgDimV(fy0, fy0 + fH, fx0 - 16, "H=" + ge.epH, dimC, fx0, "left");
      right += svgDimH(rcxE - sbPx * 0.5, rcxE + sbPx * 0.5, fy0 + fH + 15, "sb=" + ge.sb + " (e=" + fx(ge.eSideEp, 0) + ")", accent, fy0 + fH, true);
      right += '<text x="170" y="' + (H2 - 7) + '" text-anchor="middle" fill="' + txtC + '" font-size="10" font-weight="600">' + ge.nTotEpBolts + '×M' + ge.dB + ' ' + ge.bG + ' · treq=' + fx(ce.tEpReq, 1) + 'mm</text>';

    /* ---- 3. 高强螺栓群 SVG ---- */
    } else {
      var gm = res.geom, cb = res.calc, fb = res.forces;
      left += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">高强螺栓群布置 (' + gm.nR + '×' + gm.nC + '=' + gm.nTot + '×M' + gm.dH + ' ' + gm.bGr + ')</text>';

      var plateW_mm = (gm.nC - 1) * gm.sx + 2 * gm.eEnd;
      var plateH_mm = (gm.nR - 1) * gm.sy + 2 * gm.eEdge;
      var scB = Math.min(200 / plateW_mm, 172 / plateH_mm);
      var pwB = clamp(plateW_mm * scB, 110, 210), phB = clamp(plateH_mm * scB, 100, 174);
      var cxB = 192, cyB = 152;
      var x0B = cxB - pwB * 0.5, y0B = cyB - phB * 0.5;

      // 节点板 + 构件板示意
      left += '<rect x="' + (x0B - 28).toFixed(1) + '" y="' + (y0B - 14).toFixed(1) + '" width="' + (pwB + 56).toFixed(1) + '" height="' + (phB + 28).toFixed(1) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.2" stroke-dasharray="4,2"/>';
      left += '<rect x="' + x0B.toFixed(1) + '" y="' + y0B.toFixed(1) + '" width="' + (pwB + 74).toFixed(1) + '" height="' + phB.toFixed(1) + '" fill="' + steelF + '" stroke="' + accent + '" stroke-width="1.6"/>';

      // 形心 O
      left += '<line x1="' + (cxB - 7).toFixed(1) + '" y1="' + cyB + '" x2="' + (cxB + 7).toFixed(1) + '" y2="' + cyB + '" stroke="' + compC + '" stroke-width="1.2"/>';
      left += '<line x1="' + cxB + '" y1="' + (cyB - 7).toFixed(1) + '" x2="' + cxB + '" y2="' + (cyB + 7).toFixed(1) + '" stroke="' + compC + '" stroke-width="1.2"/>';

      var worstX = cxB, worstY = cyB;
      for (var r = 0; r < gm.nR; r++) {
        for (var c = 0; c < gm.nC; c++) {
          var bx = cxB + (c - (gm.nC - 1) * 0.5) * gm.sx * scB;
          var by = cyB + (r - (gm.nR - 1) * 0.5) * gm.sy * scB;
          var isWorst = (r === 0 && c === gm.nC - 1);
          if (isWorst) { worstX = bx; worstY = by; }
          left += '<circle cx="' + bx.toFixed(1) + '" cy="' + by.toFixed(1) + '" r="5.5" fill="' + (isWorst ? loadC : rebarC) + '" stroke="' + pal.bg + '" stroke-width="1"/>';
          if (isWorst) {
            left += '<circle cx="' + bx.toFixed(1) + '" cy="' + by.toFixed(1) + '" r="9" fill="none" stroke="' + loadC + '" stroke-width="1.5"/>';
          }
        }
      }
      // 最不利螺栓合力矢量箭头
      left += svgArrow(worstX, worstY, worstX + 18, worstY + 18, loadC, 1.8);

      // 外荷载 N, V, M
      var xForceB = x0B + pwB + 74;
      if (fb.V > 0.1) {
        left += svgArrow(xForceB, cyB - 32, xForceB, cyB + 28, loadC, 2.1);
        left += '<text x="' + (xForceB + 6).toFixed(1) + '" y="' + (cyB + 22).toFixed(1) + '" fill="' + loadC + '" font-size="10" font-weight="700">V=' + fx(fb.V, 0) + '</text>';
      }
      if (Math.abs(fb.N) > 0.1) {
        left += svgArrow(xForceB - 16, cyB, xForceB + 26, cyB, rebarC, 1.9);
        left += '<text x="' + (xForceB + 28).toFixed(1) + '" y="' + (cyB + 3).toFixed(1) + '" fill="' + rebarC + '" font-size="10" font-weight="700">N=' + fx(fb.N, 0) + '</text>';
      }
      if (fb.M > 0.1) {
        left += svgMomentArc(xForceB - 16, cyB - 32, 18, rebarC, "M=" + fx(fb.M, 0), xForceB + 6, cyB - 42, "start");
      }

      // 尺寸标注
      left += svgDimH(x0B, x0B + pwB, y0B + phB + 28, (gm.nC > 1 ? ("sx=" + gm.sx + " · ") : "") + "e1=" + gm.eEnd, dimC, y0B + phB, true);
      left += svgDimV(y0B, y0B + phB, x0B - 40, (gm.nR > 1 ? ("sy=" + gm.sy) : ("e2=" + gm.eEdge)), dimC, x0B, "left");
      left += '<text x="12" y="' + (H1 - 8) + '" fill="' + loadC + '" font-size="10" font-weight="700">最不利单栓 Vmax=' + fx(cb.VmaxBolt, 1) + ' / ' + fx(cb.Nvb, 1) + 'kN · e2=' + gm.eEdge + 'mm</text>';

      // 右图：拼接板传力面剖面（单剪 / 双剪 + 连接板总厚 Σt）
      right += '<text x="12" y="18" fill="' + dimC + '" font-size="11" font-weight="700">' + (gm.nf === 2 ? "双剪双面传力剖面" : "单剪单面传力剖面") + ' (Σt=' + gm.tPlate + ')</text>';
      var pyC = 128;
      if (gm.nf === 2) {
        // 上盖板 + 芯板 + 下盖板
        right += '<rect x="58" y="' + (pyC - 30) + '" width="150" height="16" fill="' + stiffF + '" stroke="' + accent + '" stroke-width="1.3"/>';
        right += '<rect x="118" y="' + (pyC - 14) + '" width="156" height="28" fill="' + steelF + '" stroke="' + concS + '" stroke-width="1.5"/>';
        right += '<rect x="58" y="' + (pyC + 14) + '" width="150" height="16" fill="' + stiffF + '" stroke="' + accent + '" stroke-width="1.3"/>';
      } else {
        right += '<rect x="58" y="' + (pyC - 20) + '" width="150" height="20" fill="' + stiffF + '" stroke="' + accent + '" stroke-width="1.3"/>';
        right += '<rect x="118" y="' + pyC + '" width="156" height="20" fill="' + steelF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      }
      // 两颗示意螺栓穿孔
      [146, 184].forEach(function (bxS) {
        right += '<rect x="' + (bxS - 4) + '" y="' + (pyC - 42) + '" width="8" height="84" fill="' + rebarC + '" stroke="' + pal.bg + '" stroke-width="0.8"/>';
        right += '<rect x="' + (bxS - 9) + '" y="' + (pyC - 42) + '" width="18" height="9" fill="' + rebarC + '"/>';
        right += '<rect x="' + (bxS - 9) + '" y="' + (pyC + 33) + '" width="18" height="9" fill="' + rebarC + '"/>';
      });
      right += '<text x="170" y="214" text-anchor="middle" fill="' + txtC + '" font-size="11" font-weight="700">' + (gm.isFric ? "摩擦型" : "承压型") + ' ' + gm.bGr + ' · d₀=' + fx(gm.d0H, 1) + 'mm</text>';
      right += '<text x="170" y="236" text-anchor="middle" fill="' + accent + '" font-size="10">' + (gm.isFric ? ('预拉力 P=' + cb.Ppre + 'kN · μ=' + fx(gm.muS, 2)) : ('Nvb=' + fx(cb.NvbShear, 1) + 'kN · 板承压 Ncb=' + fx(cb.NcbBear, 1) + 'kN')) + '</text>';
      right += '<text x="170" y="258" text-anchor="middle" fill="' + compC + '" font-size="10">单栓拉 Nt=' + fx(cb.NtBolt, 1) + 'kN · 拉剪复合 η=' + fx(cb.comb, 3) + ' ≤ 1.0</text>';
      right += '<text x="170" y="278" text-anchor="middle" fill="' + dimC + '" font-size="10">构造限值 s≥' + gm.spMin + ' · e₁≥' + gm.eEndMin + ' · e₂≥' + gm.eEdgeMin + 'mm</text>';
    }

    left += '</svg>'; right += '</svg>';
    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  /* ==================== 4. KPI 与详细计算书渲染 ==================== */

  function renderSteelBaseKpi(r) {
    var colWOk = r.calc.colWeld ? r.calc.colWeld.ok : true;
    var shearCk = r.checks.filter(function (ck) { return ck.id === "shear"; })[0];
    var bootCk = r.checks.filter(function (ck) { return ck.id === "boot" || ck.id === "stiff"; })[0];
    var items = [
      { sec: "sec-conc",  label: "基础局压应力", val: fx(r.calc.pMax, 2) + " MPa", sub: "限值 " + fx(r.fcLocal, 2) + "MPa", ok: r.checks[0].ok },
      { sec: "sec-bolt",  label: "锚栓抗拉",     val: fx(r.calc.NtBolt, 1) + " kN", sub: r.geom.nTotAnch + "×M" + r.geom.dA + " ≤" + fx(r.calc.capBoltT, 1), ok: r.checks[1].ok },
      { sec: "sec-plate", label: "底板厚度",     val: r.geom.tBase + " mm", sub: r.calc.ctrlPanel.type + " ≥" + fx(Math.max(r.calc.tReq, r.calc.tMinConstruct), 1), ok: r.checks[2].ok },
      { sec: "sec-shear", label: r.useBoot ? "靴梁/柱焊/抗剪" : "柱焊/垫板/抗剪",
        val: r.useBoot ? ("t顶=" + r.geom.bootTopT + " / τw=" + fx(r.calc.boot.tauBootW, 0)) : (r.colWeldType === "butt" ? ("σ=" + fx(r.calc.colWeld.sigEff, 0) + "MPa") : ("τw=" + fx(r.calc.colWeld.tauEq, 0) + "MPa")),
        sub: "Vfric=" + fx(r.calc.Vfric, 1) + "kN",
        ok: colWOk && (shearCk ? shearCk.ok : true) && (bootCk ? bootCk.ok : true) },
      { sec: "sec-sum",   label: "综合结论",     val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: r.styleName + " · la≥" + r.geom.laMin, ok: r.ok }
    ];
    return items;
  }

  function renderSteelConnKpi(r) {
    var items = r.checks.slice(0, 4).map(function (ck) {
      return { sec: "sec-main", label: ck.name.slice(0, 9), val: ck.val, sub: ck.lim, ok: ck.ok };
    });
    while (items.length < 4) { items.push({ sec: "sec-sum", label: "钢材", val: r.params.grade, sub: "f=" + r.mat.f + "MPa", ok: true }); }
    items.push({ sec: "sec-sum", label: "综合结论", val: r.ok ? "全部满足" : (r.failCount + "项超限"), sub: r.connMode === "endplate" ? (r.isBoxCol ? "箱柱端板" : "H柱端板") : r.connMode, ok: r.ok });
    return items;
  }

  function renderSteelBaseCalcHtml(r, mode) {
    var isDetail = mode === "detail", g = r.geom, c = r.calc, f = r.forces;
    var secLabel = r.isBox ? ("矩形钢管 □" + g.Hc + "×" + g.Bc + "×" + g.tf) : ("H型钢 H" + g.Hc + "×" + g.Bc + "×" + g.tw + "×" + g.tf);
    var layoutLabel = r.layout === "four_side" ? "四周环形" : (r.layout === "inner_pin" ? "H柱翼缘内锚" : "双侧对称");
    var methodLabel = r.calcMethod === "plastic" ? "极限平衡法(矩形压区)" : ("比拟混凝土弹性法(αE=Es/Ec=" + fx(r.alphaE, 2) + ")");
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>' + esc(r.styleName) + '钢柱脚设计' + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部 " + r.checks.length + " 项满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>GB 50017-2017 §12.7 · GB 51022-2015 §10.2.15 · 02SG518-1</span><span><b>柱截面：</b>' + secLabel + '</span><span><b>构造与算法：</b>' + esc(r.styleName) + (!r.useBoot && r.useStiff ? (' (' + g.ribYs.length + '道/侧)') : '') + ' · ' + esc(r.params.grade) + '/' + esc(r.params.conc) + ' · ' + esc(layoutLabel) + '</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 钢柱脚验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    var compTxt = c.compMode === "uniform" ? "全截面均匀受压"
      : (c.compMode === "trapezoid" ? "全截面梯形受压"
        : (c.compMode === "uplift" ? "全截面受拉上拔"
          : (c.compMode === "partial_no_tens" ? ("偏心脱空未拉栓 y=" + fx(c.yComp, 1) + "mm")
            : ((r.calcMethod === "plastic" ? "极限矩形压区 x=" : "弹性三角形压区 y=") + fx(c.yComp, 1) + "mm"))));

    h.push('<div class="tbx-sec" id="sec-conc"><h3>一、基础混凝土局部承压与地脚锚栓抗拉</h3><div class="tbx-formula-box" id="sec-bolt">' +
      eqStep("1. 底板下混凝土压应力分布（" + (r.isFixed ? methodLabel : "铰接轴心受力") + "）", "GB 51022 §10.2.15 / GB 50017 §12.7", [
        '柱底内力：<code>N=' + fx(f.N, 1) + ' kN</code>，<code>M=' + fx(f.M, 2) + ' kN·m</code>，<code>V=' + fx(f.V, 1) + ' kN</code>' + (r.isFixed ? ('；偏心距 <code>e₀=' + fx(f.e0, 1) + ' mm</code>（<code>L/6=' + fx(g.L / 6, 1) + ' mm</code>）') : '（铰接柱脚不传递弯矩）'),
        '受力形态：<code>' + compTxt + '</code>；混凝土 <code>' + esc(r.params.conc) + '</code>（<code>fc=' + fx(r.fc, 1) + ' MPa, Ec=' + r.Ec + ' MPa</code>），局压限值 <code>βl·fc = ' + fx(r.params.betaL, 2) + '×' + fx(r.fc, 1) + ' = <b>' + fx(r.fcLocal, 2) + ' MPa</b></code>',
        '计算压应力：<b><code>pmax=' + fx(c.pMax, 2) + ' MPa</code></b>，<code>pmin=' + fx(c.pMin, 2) + ' MPa</code>，受压合力 <code>C=' + fx(c.Cconc, 1) + ' kN</code> ' + badge(r.checks[0].ok)
      ]) +
      eqStep("2. 地脚锚栓抗拉、布置与最小埋深", "GB 51022 表10.2.15 / GB 50017 §12.7.4", [
        '锚栓布置：<b>' + layoutLabel + '</b>，共 <code>' + g.nTotAnch + '×M' + g.dA + '</code>（<code>Ae=' + g.Ae + ' mm²</code>，有效受拉根数 <code>n=' + g.nTensEff + '</code>，距柱中心 <code>a=' + fx(g.aDist, 1) + ' mm</code>）',
        '单栓拉力：<code>Nt = ' + fx(c.NtTotal, 1) + ' / ' + g.nTensEff + ' = <b>' + fx(c.NtBolt, 2) + ' kN</b></code> ≤ <code>fta·Ae = ' + r.am.fta + '×' + g.Ae + '×10⁻³ = <b>' + fx(c.capBoltT, 2) + ' kN</b></code> ' + badge(r.checks[1].ok),
        '锚栓最小锚固长度：<code>la ≥ max(200, ' + r.am.laMul + 'd) = <b>' + g.laMin + ' mm</b></code>' + (r.layout !== "inner_pin" ? ('；边距 <code>e=' + g.edgeA + ' mm</code>（限值 <code>≥' + g.anchorEdgeMin + ' mm</code>）') : '（翼缘内侧布置，按图集 02SG518-1 双螺母防松）')
      ]) +
      eqStep("3. 底板刚度与压弯算法适用条件校核", "《钢结构设计手册》 / PKPM-STS 理论边界", [
        '理论前提：<b>' + (r.isFixed
          ? (r.calcMethod === "plastic"
            ? '极限平衡法假定受压区混凝土全部进入塑性极限压应力 βl·fc（矩形分布），要求柱脚具备高刚度传力骨架（靴梁或每侧≥2道高刚度密肋厚板），且受压区高度 x ≤ 0.55·h₀；无肋柔性平板严禁采用'
            : '比拟混凝土法假定底板满足平截面变形协调（线弹性三角形压区 αE=Es/Ec=' + fx(r.alphaE, 2) + '），要求靴梁、纵向加劲肋或短挑厚板约束底板翘曲与锚栓撬力')
          : '铰接平板按轴心均匀承压假定，要求外挑宽厚比 c/t ≤ 8.0') + '</b>',
        '刚度指标：<code>' + esc(c.rigidity.valTxt) + '</code>（适用门槛：<code>' + esc(c.rigidity.limTxt) + '</code>） ' + badge(c.rigidity.ok),
        '适用性结论：' + esc(c.rigidity.note)
      ]) + '</div></div>');

    var panelRows = c.panels.map(function (pn) {
      var isCtrl = pn === c.ctrlPanel;
      return '<tr' + (isCtrl ? ' style="font-weight:700"' : '') + '><td>' + esc(pn.name) + (isCtrl ? ' ★' : '') + '</td><td>' + esc(pn.type) + '</td><td>' +
        fx(pn.a1, 0) + (pn.b1 > 0 ? ('×' + fx(pn.b1, 0)) : '') + '</td><td>' + pn.coeffName + '=' + fx(pn.coeff, 3) + '</td><td>' + fx(pn.M, 0) + '</td><td><b>' + fx(pn.tReq, 1) + ' mm</b></td></tr>';
    }).join("");
    h.push('<div class="tbx-sec" id="sec-plate"><h3>二、底板区格划分、厚度与锚栓垫板（' + (r.isBox ? "矩形钢管" : "H型钢") + ' · ' + esc(r.styleName) + '）</h3>' +
      '<table class="tbx-tbl"><thead><tr><th>底板区格</th><th>支承边界</th><th>区格尺寸(mm)</th><th>弯矩系数</th><th>M(N·mm/mm)</th><th>需厚 treq</th></tr></thead><tbody>' + panelRows + '</tbody></table>' +
      '<div class="tbx-formula-box">' +
      eqStep("底板厚度控制验算", "《钢结构连接节点设计手册》 / GB 50017", [
        '控制区格：<b>' + esc(c.ctrlPanel.name) + '（' + esc(c.ctrlPanel.type) + '）</b>，最大弯矩 <code>Mb = ' + fx(c.MbCtrl, 0) + ' N·mm/mm</code>' + (r.useBoot ? '（靴梁式柱脚受拉锚栓力由支承顶盖板/托座传给两道主靴梁，底板仅受压区控制）' : ''),
        '计算需厚 <code>treq = √(6Mb/f) = √(6×' + fx(c.MbCtrl, 0) + '/' + r.mat.f + ') = <b>' + fx(c.tReq, 1) + ' mm</b></code>；构造下限 <code>' + c.tMinConstruct + ' mm</code>；实取 <b><code>t=' + g.tBase + ' mm</code></b> ' + badge(r.checks[2].ok),
        (!r.useBoot && c.washer) ? ('平板式锚栓垫板（跨过底板大孔 <code>d₀=' + c.washer.dHoleBase + 'mm</code>，垫板宽 <code>' + fx(c.washer.bWasher, 0) + 'mm</code>）：需厚 <code>≥' + fx(c.washer.tReq, 1) + ' mm</code>，实取 <code>' + g.washerT + ' mm</code>（安装调平后与底板满焊）' + badge(c.washer.ok)) : ''
      ]) + '</div></div>');

    var cw = c.colWeld;
    var sec3Steps = [];
    if (r.useBoot && c.boot && c.stiff) {
      var bootPlaceTxt = c.boot.placement === "between_boots" ? "双主靴梁间支承顶盖板" : (c.boot.placement === "outside_boots" ? "主靴梁外侧成对托座" : "靴梁间顶盖板 + 外侧托座组合");
      sec3Steps.push(eqStep("1. 锚栓支承顶盖板 / 托座顶板厚度与焊缝", "《钢结构连接节点设计手册》 / 02SG518-1", [
        '支承形式：<b>' + bootPlaceTxt + '</b>；顶板宽 <code>b顶=' + fx(c.boot.bTop, 0) + ' mm</code>，计算跨度 <code>l0=' + fx(c.boot.lSpanTop, 0) + ' mm</code>',
        '单栓拉力 <code>Nt=' + fx(c.NtBolt, 1) + ' kN</code> → 板弯矩 <code>M顶=' + fx(c.boot.Mtop, 0) + ' N·mm/mm</code> → 需厚 <code>≥<b>' + fx(c.boot.tTopReq, 1) + ' mm</b></code>，实取 <b><code>t顶=' + g.bootTopT + ' mm</code></b> ' + badge(c.boot.topPlateOk),
        '顶板连接角焊缝（<code>lw=' + fx(c.boot.lwTop, 0) + ' mm, hf=' + g.stiffHf + ' mm</code>）：<code>τ顶=' + fx(c.boot.tauTopW, 1) + ' ≤ ffw=' + c.stiff.ffw + ' MPa</code> ' + badge(c.boot.topWeldOk)
      ]));
      sec3Steps.push(eqStep("2. 两道平行腹板贯通主靴梁、柱翼缘 4 条竖向焊缝及横向隔板", "GB 50017 表8.4.1 & §11.2.2", [
        '双主靴梁（平行于柱腹板沿 L 贯通，<code>2-' + g.L + '×' + g.bootH + '×t' + g.bootT + ' mm</code>，端部高 <code>' + g.bootHEnd + ' mm</code>，高厚比 <code>' + fx(c.boot.bootHw, 1) + '≤' + fx(c.boot.bootHwLim, 1) + '</code>）：单片根部剪力 <code>V=' + fx(c.boot.Vboot, 1) + ' kN</code>，弯矩 <code>M=' + fx(c.boot.Mboot, 2) + ' kN·m</code> → <code>σ=' + fx(c.boot.sigBoot, 1) + '≤' + r.mat.f + '</code>，<code>τ=' + fx(c.boot.tauBoot, 1) + '≤' + r.mat.fv + ' MPa</code> ' + badge(c.boot.bootBeamOk),
        '柱翼缘与主靴梁 4 处竖向连接角焊缝（每处 <code>n=' + c.boot.nFilletPerJunc + '</code> 条，<code>hf=' + g.bootHf + ' mm, lw=' + fx(c.boot.lwBoot, 0) + ' mm</code>，单处设计力 <code>F=' + fx(c.boot.FbootWeld, 1) + ' kN</code>）：<code>τw=' + fx(c.boot.tauBootW, 1) + ' ≤ ffw=' + c.stiff.ffw + ' MPa</code> ' + badge(c.boot.bootWeldOk),
        '横向隔板与外侧肋板（<code>t=' + g.stiffT + ' mm</code>，内隔板 <code>' + (g.diaphInXs || []).length + '</code> 道 / 外侧肋 <code>' + (g.diaphOutXs || []).length + '</code> 道，宽厚比 <code>' + fx(c.stiff.stiffSlend, 1) + '≤' + fx(c.stiff.stiffSlendLim, 1) + '</code>）：<code>σ=' + fx(c.stiff.sigSt, 1) + '</code>，焊缝 <code>τeq=' + fx(c.stiff.tauWeq, 1) + ' ≤ ' + c.stiff.ffw + ' MPa</code> ' + badge(c.stiff.slendOk && c.stiff.strOk && c.stiff.weldStOk)
      ]));
    } else if (r.useStiff && c.stiff) {
      var clrCkH = r.checks.filter(function (x) { return x.id === "clearance"; })[0];
      var ribCoordTxt = (g.ribYs || []).map(function (v) { return fx(v, 0); }).join(", ");
      var transCoordTxt = (g.transRibXs || []).map(function (v) { return fx(v, 0); }).join(", ");
      var flExtCoordTxt = (g.flangeExtRibXs || []).map(function (v) { return fx(v, 0); }).join(", ");
      sec3Steps.push(eqStep("1. 平板式竖向加劲肋布置（与锚栓联动）、宽厚比、强度与角焊缝", "GB 50017 表8.4.1 & §11.2.2", [
        '加劲肋布置：<b>' + (r.nStiffMode === "auto" ? "按锚栓自动错位" : ("手动指定 " + r.nStiffMode + " 道/侧")) + '</b>，实配每侧 <code>' + g.ribYs.length + ' 道</code>（y=[' + ribCoordTxt + '] mm）' + (transCoordTxt ? ('，横向肋 x=[' + transCoordTxt + '] mm') : '，无横向肋') + (flExtCoordTxt ? ('，翼缘外延肋 x=[' + flExtCoordTxt + '] mm（消除翼缘外侧悬挑）') : '') + (clrCkH ? ('；防冲突净距：<code>' + esc(clrCkH.val) + '</code>（限值 <code>' + esc(clrCkH.lim) + '</code>） ' + badge(clrCkH.ok)) : ''),
        '加劲肋尺寸：<code>hst=' + g.stiffH + ' mm</code>，<code>tst=' + g.stiffT + ' mm</code>，焊脚 <code>hf=' + g.stiffHf + ' mm</code>；外伸宽厚比 <code>c/t = ' + fx(c.stiff.stiffSlend, 1) + ' ≤ 15√(235/fy) = ' + fx(c.stiff.stiffSlendLim, 1) + '</code> ' + badge(c.stiff.slendOk),
        '控制内力 <code>Vst=' + fx(c.stiff.Vst, 1) + ' kN</code>，<code>Mst=' + fx(c.stiff.Mst, 2) + ' kN·m</code> → <code>σ=' + fx(c.stiff.sigSt, 1) + ' ≤ ' + r.mat.f + ' MPa</code>，<code>τ=' + fx(c.stiff.tauSt, 1) + ' ≤ ' + r.mat.fv + ' MPa</code> ' + badge(c.stiff.strOk),
        '双面角焊缝（<code>he=' + fx(c.stiff.heSt, 1) + 'mm, lw=' + fx(c.stiff.lwSt, 0) + 'mm</code>）：<code>τeq=' + fx(c.stiff.tauWeq, 1) + ' ≤ ffw=' + c.stiff.ffw + ' MPa</code> ' + badge(c.stiff.weldStOk)
      ]));
    } else {
      sec3Steps.push(eqStep("1. 加劲肋与靴梁状态", "构造说明", ['采用无加劲肋纯平板构造（' + esc(r.styleName) + '），底板按无肋区格板直接计算厚度。']));
    }
    sec3Steps.push(eqStep((r.useBoot ? "3" : "2") + ". 柱底与底板连接焊缝验算", "GB 50017-2017 §12.7.3 & §11.2.2", [
      '连接方式：<b>' + (cw.mode === "butt" ? "翼缘全熔透坡口焊缝(二级) + 腹板双面角焊缝" : "柱截面周边角焊缝") + '</b>；柱端加工：<b>' + (cw.milledEnd ? "铣平顶紧（受压侧按15%压力验算焊缝，受拉侧100%）" : "未铣平（按100%全内力验算焊缝）") + '</b>',
      cw.mode === "butt"
        ? ('翼缘对接焊缝正应力 <code>σ=' + fx(cw.sigEff, 1) + ' ≤ f=' + cw.limSig + ' MPa</code>；腹板角焊缝（<code>hf=' + cw.hf + 'mm, lw=' + fx(cw.lwWeb, 0) + 'mm</code>）<code>τ=' + fx(cw.tauV, 1) + ' ≤ ' + cw.limTau + ' MPa</code> ' + badge(cw.ok))
        : ('周边角焊缝（<code>hf=' + cw.hf + 'mm, Aw=' + fx(cw.Aw, 0) + 'mm², Ww=' + fx(cw.Ww / 1e3, 1) + '×10³mm³</code>）：<code>σf=' + fx(cw.sigEff, 1) + '</code>，<code>τf=' + fx(cw.tauV, 1) + '</code> → <b><code>τeq=' + fx(cw.tauEq, 1) + ' ≤ ffw=' + cw.limEq + ' MPa</code></b> ' + badge(cw.ok))
    ]));
    var shearCkH = r.checks.filter(function (x) { return x.id === "shear"; })[0];
    sec3Steps.push(eqStep((r.useBoot ? "4" : "3") + ". 水平剪力与抗剪键（含抗剪键焊缝）验算", "GB 51022 §10.2.15 / GB 50017 §12.7.4", [
      '摩擦力：<code>Vfric = μ·max(0,N) = ' + fx(r.params.muFric, 2) + '×' + fx(Math.max(0, f.N), 1) + ' = <b>' + fx(c.Vfric, 1) + ' kN</b></code>；尚需抗剪 <code>Vkey = max(0, V-Vfric) = <b>' + fx(c.VkeyNeed, 1) + ' kN</b></code>',
      r.params.useShearKey
        ? ('抗剪键（<code>B=' + g.keyB + ', H=' + g.keyH + ', d=' + g.keyD + ', tw=' + g.keyTw + ', hf=' + g.keyHf + 'mm</code>，灌浆层 <code>' + g.groutT + 'mm</code>）：混凝土局压 <code>σ=' + fx(c.sigKeyBear, 2) + ' ≤ fc=' + fx(c.keyBearLim, 1) + ' MPa</code>；键身抗弯 <code>σb=' + fx(c.sigKeyBend, 1) + ' ≤ ' + r.mat.f + ' MPa</code>；腹板抗剪 <code>τ=' + fx(c.tauKey, 1) + ' ≤ ' + r.mat.fv + ' MPa</code>；键底连接角焊缝 <code>τw=' + fx(c.tauKeyWeld, 1) + ' ≤ ffw=' + (WELD_FF[r.params.grade] || 200) + ' MPa</code> ' + badge(shearCkH.ok))
        : (c.bootAnchorShearForbid
          ? ('<b>规范强条：带靴梁柱脚严禁由锚栓承受水平剪力！</b>请勾选设置抗剪键 ' + badge(false))
          : ('平板式柱脚未设抗剪键，按 GB 51022 §10.2.15 将垫板/螺母与底板满焊后取 0.6 倍锚栓抗剪复核 ' + badge(shearCkH.ok)))
    ]));
    h.push('<div class="tbx-sec" id="sec-shear"><h3>三、靴梁/加劲肋、柱底焊缝与抗剪键验算</h3><div class="tbx-formula-box">' + sec3Steps.join("") + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-sum"><h3>四、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 钢柱脚验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  function renderSteelConnCalcHtml(r, mode) {
    var isDetail = mode === "detail";
    var modeName = r.connMode === "weld_group" ? "偏心角焊缝群连接" : (r.connMode === "endplate" ? ((r.isBoxCol ? "矩形钢管柱" : "H型钢柱") + (r.isFlush ? "平齐" : "外伸") + "端板节点") : "高强螺栓群连接");
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>钢结构节点（' + modeName + '）' + (isDetail ? "详细" : "简明") + '计算书</h2>' + badge(r.ok, "全部 " + r.checks.length + " 项满足", r.failCount + " 项不满足") + '</div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>GB 50017-2017 · GB 51022-2015 §10.2</span><span><b>钢材：</b>' + esc(r.params.grade) + ' (f=' + r.mat.f + ', fv=' + r.mat.fv + ', fcb=' + r.mat.fcb + ' MPa)</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec"><h3>一、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 节点验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    if (r.connMode === "weld_group") {
      var gw = r.geom, cw = r.calc, fw = r.forces;
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、角焊缝群几何特性与最不利点折算应力</h3><div class="tbx-formula-box">' +
        eqStep("1. 截面特性（有效喉厚法）", "GB 50017-2017 §11.2.2", [
          '焊缝布置：<b>' + (gw.wType === "four_side" ? "四面围焊" : (gw.wType === "three_side" ? "三面围焊(C形)" : "双侧竖缝")) + '</b>，<code>he = 0.7·hf = 0.7×' + gw.hf + ' = <b>' + fx(gw.he, 1) + ' mm</b></code>',
          '<code>Aw = ' + fx(gw.A_w, 0) + ' mm²</code>，形心 <code>xC = ' + fx(gw.xC, 1) + ' mm</code>，<code>Ix = ' + fx(gw.Ix / 1e4, 0) + ' cm⁴</code>，<code>Iy = ' + fx(gw.Iy / 1e4, 0) + ' cm⁴</code>，极惯性矩 <code>Iw = ' + fx(gw.Iw / 1e4, 0) + ' cm⁴</code>',
          '设计弯矩（含剪力偏心 <code>e=' + gw.ecc + 'mm</code>）：<code>Meff = ' + fx(fw.M, 2) + ' + ' + fx(fw.V, 1) + '×' + gw.ecc + '/1000 = <b>' + fx(fw.M_eff, 2) + ' kN·m</b></code>'
        ]) +
        eqStep("2. 最不利角点应力合成与构造检查", "GB 50017 §11.2.2 & §11.3.5", [
          '分量应力：<code>τN=' + fx(cw.tauN, 1) + '</code>，<code>τV=' + fx(cw.tauV, 1) + '</code>，<code>τMx=' + fx(cw.tauMx, 1) + '</code>，<code>τMy=' + fx(cw.tauMy, 1) + ' MPa</code>（<code>βf=' + fx(cw.betaF, 2) + '</code>）',
          '竖缝折算 <code>τeq,V=' + fx(cw.tauEqV, 1) + ' MPa</code>，横缝折算 <code>τeq,H=' + fx(cw.tauEqH, 1) + ' MPa</code> → 控制 <b><code>τeq=' + fx(cw.tauSum, 1) + ' ≤ ffw=' + cw.ffw + ' MPa</code></b> ' + badge(r.checks[0].ok),
          '焊脚上下限：<code>hf,min = max(4, 1.5√' + gw.tMaxP + ') = ' + gw.hfMin + ' mm</code>，<code>hf,max = 1.2×' + gw.tMinP + ' = ' + fx(gw.hfMax, 1) + ' mm</code>，实取 <code>hf=' + gw.hf + ' mm</code> ' + badge(r.checks[1].ok)
        ]) + '</div></div>');
    } else if (r.connMode === "endplate") {
      var ge = r.geom, ce = r.calc, fe = r.forces;
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、螺栓群拉剪、端板厚度与柱节点域验算</h3><div class="tbx-formula-box">' +
        eqStep("1. 多排高强螺栓受拉与拉剪复合", "GB 51022 §10.2.7 / GB 50017 §11.4.2", [
          '受压翼缘中心转动：<code>h₀ = ' + ge.beamH + ' - ' + ge.beamTf + ' = ' + ge.h0 + ' mm</code>；最外排受拉栓力臂 <code>y₁=' + fx(ce.y1, 1) + ' mm</code>，<code>Σ(2yi²)=' + fx(ce.sumY2, 0) + ' mm²</code>',
          '单栓拉力（撬力系数 <code>kpry=' + fx(ce.kPry, 2) + '</code>）：<code>Nt1 = ' + fx(ce.Nt1Raw, 1) + '×' + fx(ce.kPry, 2) + ' = <b>' + fx(ce.NtBolt, 1) + ' kN</b></code> ≤ <code>0.8P=' + fx(ce.NtAllow, 1) + ' kN</code>；单栓剪力 <code>Vb=' + fx(ce.VbEp, 1) + ' kN</code> ≤ <code>Nvb=' + fx(ce.NvAllow, 1) + ' kN</code>',
          '拉剪复合：<code>η = Nt1/Ntb + Vb/Nvb = <b>' + fx(ce.boltComb, 3) + '</b> ≤ 1.000</code> ' + badge(r.checks[0].ok)
        ]) +
        eqStep("2. 端板抗弯厚度计算", "GB 51022 §10.2.8", [
          '螺栓至翼缘净距 <code>ef,c=' + fx(ce.efClear, 1) + ' mm</code>，至腹板/加劲肋净距 <code>ew,c=' + fx(ce.ewClear, 1) + ' mm</code>，有效宽度 <code>beff=' + fx(ce.bEff, 1) + ' mm</code>',
          '无肋 T 形件基准 <code>t0=' + fx(ce.tEpUnrib, 1) + ' mm</code> × 加劲/支承折减系数 <code>' + fx(ce.ribFactor, 2) + '</code> → <b><code>treq=' + fx(ce.tEpReq, 1) + ' mm</code></b>，最小要求 <code>' + fx(ce.epMin, 1) + ' mm</code>，实取 <code>' + ge.epT + ' mm</code> ' + badge(r.checks[1].ok)
        ]) +
        eqStep("3. 柱节点域抗剪与柱加劲肋/内隔板", "GB 50017 §12.3.3~4", [
          '柱截面：<b>' + (r.isBoxCol ? ('矩形钢管 □' + ge.colHc + '×' + ge.colBc + '×' + ge.colTw + '（双壁 n=2）') : ('H型钢 H' + ge.colHc + '×' + ge.colBc + '×' + ge.colTw + '×' + ge.colTf + '（单腹板 n=1）')) + '</b>',
          '节点域剪切体积 <code>Vp = h₀·Hc·(' + ce.nWebs + '·tw) = ' + fx(ce.Vpanel / 1e3, 0) + ' cm³</code> → <b><code>τ = ' + fx(ce.tauPanel, 1) + ' ≤ fv=' + r.mat.fv + ' MPa</code></b> ' + badge(r.checks[2].ok),
          (r.useColStiff
            ? ((r.isBoxCol ? '矩形钢管内隔板厚' : 'H柱水平加劲肋厚') + ' <code>tst=' + ge.colStiffT + ' mm</code> ≥ <code>' + ce.colStiffNeed + ' mm</code> ')
            : ('柱未设水平加劲肋/内隔板，壁/翼缘厚 <code>t=' + ge.colTf + ' mm</code> vs 局弯需求 <code>' + fx(ce.colWallReq, 1) + ' mm</code> ')) + badge(r.checks[3].ok)
        ]) +
        eqStep("4. 梁翼缘焊缝与螺栓构造间距", "GB 50017 §11.2.2 & 表11.5.2", [
          '翼缘合力 <code>Tf = M/h₀ + N/2 = ' + fx(fe.Tf, 1) + ' kN</code>，双面角焊缝有效长 <code>lw=' + fx(ce.lwFlange, 0) + ' mm</code>（<code>hf=' + ge.hfF + 'mm</code>）→ <code>σf=' + fx(ce.sigWeldF, 1) + ' ≤ 1.22ffw=' + fx(ce.weldLimF, 0) + ' MPa</code> ' + badge(r.checks[4].ok),
          '扳手空间与边距：<code>ef=' + ge.eBolt + '≥' + ge.efMin + ' mm</code>，侧边距 <code>e=' + fx(ge.eSideEp, 1) + '≥' + ge.eSideMin + ' mm</code>，横向栓距 <code>sb=' + ge.sb + '≥' + Math.ceil(3 * ge.d0B) + ' mm</code> ' + badge(r.checks[5].ok)
        ]) + '</div></div>');
    } else {
      var gm = r.geom, cb = r.calc, fb = r.forces;
      h.push('<div class="tbx-sec" id="sec-main"><h3>一、高强螺栓群内力分配、承压与拉剪复合</h3><div class="tbx-formula-box">' +
        eqStep("1. 极惯性矩与最不利单栓内力", "GB 50017-2017 §11.4.2", [
          '群栓 <code>' + gm.nR + '×' + gm.nC + '=' + gm.nTot + '×M' + gm.dH + ' (' + gm.bGr + ')</code>，标准孔径 <code>d₀=' + fx(gm.d0H, 1) + ' mm</code>，<code>Σ(xi²+yi²)=' + fx(gm.sumR2, 0) + ' mm²</code>',
          '平面内弯矩剪力分量：<code>Vmx=' + fx(cb.Vmx, 1) + ' kN</code>，<code>Vmy=' + fx(cb.Vmy, 1) + ' kN</code> → 合成 <b><code>Vmax=' + fx(cb.VmaxBolt, 1) + ' kN</code></b>',
          '单栓拉力（含轴拉 <code>N=' + fx(fb.N, 1) + ' kN</code> 及面外弯矩 <code>Mout=' + fx(fb.M_out, 1) + ' kN·m</code> 产生 <code>' + fx(cb.NtMout, 1) + ' kN</code>）：<b><code>Nt=' + fx(cb.NtBolt, 1) + ' kN</code></b>'
        ]) +
        eqStep("2. 单栓承载力、拉剪复合与构造边距", "GB 50017 §11.4.2 & 表11.5.2", [
          gm.isFric
            ? ('摩擦型（<code>nf=' + gm.nf + ', μ=' + fx(gm.muS, 2) + ', P=' + cb.Ppre + 'kN</code>）：<code>Nvb=' + fx(cb.Nvb, 1) + ' kN</code>，<code>Ntb=0.8P=' + fx(cb.Ntb, 1) + ' kN</code>')
            : ('承压型（<code>nf=' + gm.nf + ', Σt=' + gm.tPlate + 'mm, fcb=' + r.mat.fcb + 'MPa</code>）：受剪 <code>Nvb=' + fx(cb.NvbShear, 1) + ' kN</code>，板承压 <code>Ncb=' + fx(cb.NcbBear, 1) + ' kN</code> → 控制 <code>' + fx(cb.Nvb, 1) + ' kN</code>；受拉 <code>Ntb=' + fx(cb.Ntb, 1) + ' kN</code>'),
          '拉剪复合利用比：<b><code>η = ' + fx(cb.comb, 3) + '</code></b> ≤ 1.000 ' + badge(r.checks[2].ok),
          '容许距离校核：间距 <code>s≥3d₀=' + gm.spMin + ' mm</code> ' + badge(r.checks[3].ok) + '；端距 <code>e₁=' + gm.eEnd + '≥' + gm.eEndMin + ' mm</code>，边距 <code>e₂=' + gm.eEdge + '≥' + gm.eEdgeMin + ' mm</code> ' + badge(r.checks[4].ok)
        ]) + '</div></div>');
    }

    h.push('<div class="tbx-sec" id="sec-sum"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? "✔ 节点验算通过" : "✘ 存在不满足项") + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  var api = {
    defaultSteelBaseParams: defaultSteelBaseParams,
    autoDesignSteelBase: autoDesignSteelBase,
    calcSteelBase: calcSteelBase,
    renderSteelBaseSVG: renderSteelBaseSVG,
    renderSteelBaseKpi: renderSteelBaseKpi,
    renderSteelBaseCalcHtml: renderSteelBaseCalcHtml,
    defaultSteelConnParams: defaultSteelConnParams,
    calcSteelConn: calcSteelConn,
    renderSteelConnSVG: renderSteelConnSVG,
    renderSteelConnKpi: renderSteelConnKpi,
    renderSteelConnCalcHtml: renderSteelConnCalcHtml
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameSteelConnToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
