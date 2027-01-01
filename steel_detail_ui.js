/* FrameLab 多高层钢结构详图 UI 控制器 (steel_detail_ui.js)
 * 挂载点（复用 portal_detail.css 的 .pd-* 模态弹窗与面板样式）：
 *   - 左侧控制与归并节点列表面板：#host-design-steel-detail
 *   - 中央标准钢结构平面布置图交互画布：#steelDetailStage（滚轮缩放 / 拖拽平移 / 单击节点弹窗）
 *   - 双栏实时节点设计与计算书弹窗：#steelJointModal（与门刚 #portalJointModal 交互体验一致）
 */
(function (global) {
  "use strict";

  var state = {
    active: false,
    storyIdx: 0,
    theme: "dark",            // "dark" | "light"
    showBeamTag: true,
    showJointTag: true,
    showMemberTable: true,
    showBoltTable: true,
    jointOverrides: {},       // { [code]: draftParams }
    highlightCode: "",
    // 计算结果缓存
    data: null,
    // 画布缩放平移
    zoom: 1,
    vbX: 0,
    vbY: 0,
    vbW: 1680,
    vbH: 1020,
    // 弹窗状态
    modalOpen: false,
    modalCode: "",
    modalTab: "svg",          // "svg" | "checks" | "calc"
    modalDraft: null
  };

  var hostApi = null;
  function $(id) { return document.getElementById(id); }
  function num(v, d) { var n = Number(v); return isFinite(n) ? n : (d == null ? 0 : d); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fx(v, d) { return isFinite(Number(v)) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function getSM() {
    return global.FrameSteelMulti || (typeof require === "function" ? (function () { try { return require("./steel_multi_engine.js"); } catch (e) { return null; } })() : null);
  }

  function uniqueSorted(arr, tol) {
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var out = [];
    for (var i = 0; i < s.length; i++) {
      if (!out.length || Math.abs(s[i] - out[out.length - 1]) > (tol || 0.15)) {
        out.push(Math.round(s[i] * 1000) / 1000);
      }
    }
    return out;
  }

  /* ==================== 1. 钢构节点归并与验算数据构建 ==================== */

  function calcSubPinJoint(raw) {
    var p = Object.assign({
      grade: "Q355",
      Hm: 500, Bm: 200, twm: 10, tfm: 16,
      Hs: 300, Bs: 150, tws: 6.5, tfs: 9,
      V: 45,
      boltD: 20, boltRows: 3, boltPitch: 65,
      plateT: 8, weldHf: 6, e0: 55
    }, raw || {});
    var sm = getSM();
    var mat = sm ? sm.steelGradeObj(p.grade) : { fy: 355, f: 305, fv: 175, fu: 470 };
    var Ppre = ({ 16: 100, 20: 155, 22: 190, 24: 225, 27: 290, 30: 355 })[Math.round(num(p.boltD, 20))] || 155;
    var nRows = clamp(Math.round(num(p.boltRows, 3)), 2, 8);
    var d = clamp(Math.round(num(p.boltD, 20)), 16, 30);
    var sY = Math.max(3 * d, num(p.boltPitch, 65));
    var e0 = Math.max(40, num(p.e0, 55));
    var V = Math.abs(num(p.V, 45));
    var Nvb = 0.9 * 1 * 0.40 * Ppre;
    var sumR2 = 0;
    for (var i = 0; i < nRows; i++) {
      var y = (i - (nRows - 1) / 2) * sY;
      sumR2 += y * y;
    }
    var M = V * e0 / 1000;
    var maxBoltV = 0;
    for (var j = 0; j < nRows; j++) {
      var yj = (j - (nRows - 1) / 2) * sY;
      var vx = sumR2 > 1 ? (M * 1e6 * yj / sumR2) / 1000 : 0;
      var vy = V / nRows;
      var vr = Math.hypot(vx, vy);
      if (vr > maxBoltV) { maxBoltV = vr; }
    }
    var etaBolt = maxBoltV / Math.max(Nvb, 1);
    var tP = Math.max(6, num(p.plateT, 8));
    var hP = (nRows - 1) * sY + 2 * Math.max(1.5 * (d + 2), 35);
    var d0 = d <= 16 ? d + 1.5 : (d <= 24 ? d + 2 : d + 3);
    var tauP = (V * 1000) / Math.max((hP - nRows * d0) * tP, 10);
    var etaP = tauP / Math.max(mat.fv, 1);
    var hf = Math.max(5, num(p.weldHf, 6));
    var lw = Math.max(50, hP - 2 * hf);
    var ffw = mat.fy >= 345 ? 200 : 160;
    var tauW = Math.hypot((V * 1000) / (2 * 0.7 * hf * lw), (M * 1e6) / (2 * 0.7 * hf * lw * lw / 6));
    var etaW = tauW / ffw;
    var checks = [
      { id: "sub_bolts", name: "次梁腹板高强螺栓偏心受剪", clause: "GB 50017 §11.4.2", val: fx(maxBoltV, 1) + " kN", lim: fx(Nvb, 1) + " kN", eta: etaBolt, ok: etaBolt <= 1.0 + 1e-6 },
      { id: "sub_plate", name: "单剪板净截面抗剪", clause: "GB 50017 §7.1.2", val: fx(tauP, 1) + " MPa", lim: fx(mat.fv, 1) + " MPa", eta: etaP, ok: etaP <= 1.0 + 1e-6 },
      { id: "sub_weld", name: "剪板双面角焊缝验算", clause: "GB 50017 §11.2.2", val: fx(tauW, 1) + " MPa", lim: fx(ffw, 1) + " MPa", eta: etaW, ok: etaW <= 1.0 + 1e-6 }
    ];
    var maxEta = checks.reduce(function (mx, c) { return Math.max(mx, c.eta); }, 0);
    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    return {
      connMode: "sub_pin",
      connTitle: "主次梁腹板剪切板铰接节点",
      params: p, mat: mat, nBolts: nRows, boltD: d, tTab: tP, hTab: hP,
      maxBoltV: maxBoltV, Nvb: Nvb, checks: checks, maxEta: maxEta, failCount: failCount, ok: failCount === 0
    };
  }

  function calcBraceGussetJoint(raw) {
    var p = Object.assign({
      grade: "Q355",
      Hb: 250, Bb: 250, twb: 9, tfb: 14,
      N: 360,
      gussetT: 12,
      boltD: 20, boltRows: 4, boltCols: 2,
      weldHf: 8
    }, raw || {});
    var sm = getSM();
    var mat = sm ? sm.steelGradeObj(p.grade) : { fy: 355, f: 305, fv: 175, fu: 470 };
    var Ppre = ({ 16: 100, 20: 155, 22: 190, 24: 225, 27: 290, 30: 355 })[Math.round(num(p.boltD, 20))] || 155;
    var nBolts = Math.max(2, Math.round(num(p.boltRows, 4)) * Math.round(num(p.boltCols, 2)));
    var N = Math.abs(num(p.N, 360));
    var Nvb = 0.9 * 2 * 0.40 * Ppre;
    var vBolt = N / nBolts;
    var etaBolt = vBolt / Math.max(Nvb, 1);
    var tG = Math.max(8, num(p.gussetT, 12));
    var bEff = Math.max(120, num(p.Hb, 250) + 60);
    var sigG = (N * 1000) / (tG * bEff);
    var etaG = sigG / Math.max(mat.f, 1);
    var lw = Math.max(120, num(p.Hb, 250) * 1.4);
    var ffw = mat.fy >= 345 ? 200 : 160;
    var tauW = (N * 1000) / (2 * 0.7 * num(p.weldHf, 8) * lw);
    var etaW = tauW / ffw;
    var checks = [
      { id: "br_bolts", name: "支撑端高强螺栓群抗剪（双面）", clause: "GB 50017 §11.4.2", val: fx(vBolt, 1) + " kN", lim: fx(Nvb, 1) + " kN", eta: etaBolt, ok: etaBolt <= 1.0 + 1e-6 },
      { id: "br_gusset", name: "节点板有效截面拉压强度", clause: "GB 50017 §7.1.1", val: fx(sigG, 1) + " MPa", lim: fx(mat.f, 1) + " MPa", eta: etaG, ok: etaG <= 1.0 + 1e-6 },
      { id: "br_weld", name: "节点板与柱/梁角焊缝", clause: "GB 50017 §11.2.2", val: fx(tauW, 1) + " MPa", lim: fx(ffw, 1) + " MPa", eta: etaW, ok: etaW <= 1.0 + 1e-6 }
    ];
    var maxEta = checks.reduce(function (mx, c) { return Math.max(mx, c.eta); }, 0);
    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    return {
      connMode: "brace_gusset",
      connTitle: "中心支撑节点板铰接节点",
      params: p, mat: mat, nBolts: nBolts, boltD: Math.round(num(p.boltD, 20)), tTab: tG,
      checks: checks, maxEta: maxEta, failCount: failCount, ok: failCount === 0
    };
  }

  function calcColBaseJoint(raw) {
    var p = Object.assign({
      grade: "Q355",
      Hc: 400, Bc: 400, twc: 16, tfc: 16,
      Lp: 650, Bp: 650, tp: 28,
      N: 1200, M: 180, V: 90,
      anchorD: 30, anchorN: 8, concFc: 14.3
    }, raw || {});
    var sm = getSM();
    var mat = sm ? sm.steelGradeObj(p.grade) : { fy: 355, f: 305, fv: 175, fu: 470 };
    var N = Math.max(0, num(p.N, 1200));
    var M = Math.abs(num(p.M, 180));
    var V = Math.abs(num(p.V, 90));
    var Lp = Math.max(num(p.Hc, 400) + 120, num(p.Lp, 650));
    var Bp = Math.max(num(p.Bc, 400) + 120, num(p.Bp, 650));
    var A = Lp * Bp;
    var W = Bp * Lp * Lp / 6;
    var sigC = (N * 1000) / A + (M * 1e6) / W;
    var fcLim = Math.max(9.6, num(p.concFc, 14.3)) * 1.15;
    var etaConc = sigC / fcLim;
    var cExt = Math.max(60, (Lp - num(p.Hc, 400)) / 2);
    var Mplate = 0.5 * sigC * cExt * cExt; // N·mm/mm
    var tpReq = Math.sqrt((6 * Mplate) / Math.max(mat.f, 1));
    var tp = Math.max(16, num(p.tp, 28));
    var etaPlate = tpReq / tp;
    var dA = clamp(Math.round(num(p.anchorD, 30)), 20, 48);
    var nHalf = Math.max(2, Math.round(num(p.anchorN, 8) / 2));
    var Tside = Math.max(0, (M * 1e6 / (0.85 * Lp) - N * 1000 / 2) / 1000);
    var Ae = Math.PI * Math.pow(dA * 0.85, 2) / 4;
    var ftAnchor = 140; // Q235 锚栓抗拉设计值
    var etaAnchor = (Tside * 1000) / Math.max(nHalf * Ae * ftAnchor, 1);
    var muBase = 0.40;
    var etaShear = V / Math.max(Math.max(N * muBase, 0) + 100, 1);
    var checks = [
      { id: "base_conc", name: "基础顶面混凝土局部承压", clause: "GB 50017 §12.7.2", val: fx(sigC, 2) + " MPa", lim: fx(fcLim, 2) + " MPa", eta: etaConc, ok: etaConc <= 1.0 + 1e-6 },
      { id: "base_plate", name: "柱脚底板抗弯厚度", clause: "GB 50017 §12.7.3", val: fx(tpReq, 1) + " mm", lim: fx(tp, 1) + " mm", eta: etaPlate, ok: etaPlate <= 1.0 + 1e-6 },
      { id: "base_anchor", name: "受拉地脚锚栓抗拉强度", clause: "GB 50017 §12.7.4", val: fx(Tside / nHalf, 1) + " kN/栓", lim: fx(Ae * ftAnchor / 1000, 1) + " kN/栓", eta: etaAnchor, ok: etaAnchor <= 1.0 + 1e-6 },
      { id: "base_shear", name: "柱脚底板抗剪（摩擦+抗剪键）", clause: "GB 50017 §12.7.5", val: fx(V, 1) + " kN", lim: fx(N * muBase + 100, 1) + " kN", eta: etaShear, ok: etaShear <= 1.0 + 1e-6 }
    ];
    var maxEta = checks.reduce(function (mx, c) { return Math.max(mx, c.eta); }, 0);
    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    return {
      connMode: "col_base",
      connTitle: "钢柱刚接外露式柱脚节点",
      params: Object.assign({}, p, { Lp: Lp, Bp: Bp, tp: tp }), mat: mat,
      nBolts: Math.round(num(p.anchorN, 8)), boltD: dA, tTab: tp,
      checks: checks, maxEta: maxEta, failCount: failCount, ok: failCount === 0
    };
  }

  function calcGroup(mode, params) {
    var sm = getSM();
    if (mode === "bolt_weld" && sm) { return sm.calcBoltWeldJoint(params); }
    if (mode === "sub_pin") { return calcSubPinJoint(params); }
    if (mode === "brace_gusset") { return calcBraceGussetJoint(params); }
    return calcColBaseJoint(params);
  }

  function renderGroupSVG(res) {
    var sm = getSM();
    if (!res) { return ""; }
    if (res.connMode === "bolt_weld" && sm) {
      return sm.renderBoltWeldSVG(res);
    }
    var p = res.params || {};
    var okC = res.ok ? "#16a34a" : "#dc2626";
    if (res.connMode === "sub_pin") {
      var nRows = clamp(Math.round(num(p.boltRows, 3)), 2, 8);
      var bolts = "";
      for (var i = 0; i < nRows; i++) {
        var by = 128 + (nRows > 1 ? i * (94 / (nRows - 1)) : 47);
        bolts += '<circle cx="248" cy="' + by.toFixed(1) + '" r="5" fill="#0f172a" stroke="#f8fafc" stroke-width="1.5"/>';
      }
      return '<svg viewBox="0 0 520 340" width="100%" style="max-width:520px;background:#0f172a;border-radius:8px;border:1px solid #334155">' +
        '<rect x="130" y="55" width="76" height="230" fill="#1e3a5f" stroke="#60a5fa" stroke-width="2"/>' +
        '<rect x="130" y="55" width="76" height="16" fill="#2563eb"/><rect x="130" y="269" width="76" height="16" fill="#2563eb"/>' +
        '<rect x="216" y="102" width="240" height="146" fill="#334155" stroke="#94a3b8" stroke-width="1.5"/>' +
        '<rect x="216" y="102" width="240" height="12" fill="#475569"/><rect x="216" y="236" width="240" height="12" fill="#475569"/>' +
        '<rect x="206" y="118" width="84" height="114" fill="#64748b" stroke="#e2e8f0" stroke-width="1.5" opacity="0.92"/>' +
        bolts +
        '<text x="16" y="22" fill="#e2e8f0" font-size="12" font-weight="600">主次梁腹板剪切板铰接节点 (M=0, 仅传剪力)</text>' +
        '<text x="410" y="22" fill="' + okC + '" font-size="12" font-weight="700">' + (res.ok ? "✓ 验算通过" : "✗ 超限 " + res.failCount + " 项") + '</text>' +
        '<text x="302" y="178" fill="#e2e8f0" font-size="11">单剪板 t=' + res.tTab + 'mm</text>' +
        '<text x="302" y="196" fill="#7dd3fc" font-size="11">' + res.nBolts + '×M' + res.boltD + ' (10.9S) · hf=' + num(p.weldHf, 6) + 'mm</text>' +
        '<text x="130" y="308" fill="#93c5fd" font-size="11">主梁 H' + num(p.Hm, 500) + '×' + num(p.Bm, 200) + '</text>' +
        '<text x="302" y="308" fill="#fde68a" font-size="11">次梁 H' + num(p.Hs, 300) + '×' + num(p.Bs, 150) + ' · V=' + fx(p.V, 1) + 'kN</text>' +
        '</svg>';
    }
    if (res.connMode === "brace_gusset") {
      return '<svg viewBox="0 0 520 340" width="100%" style="max-width:520px;background:#0f172a;border-radius:8px;border:1px solid #334155">' +
        '<rect x="70" y="26" width="84" height="288" fill="#1e3a5f" stroke="#60a5fa" stroke-width="2"/>' +
        '<rect x="154" y="218" width="310" height="72" fill="#334155" stroke="#94a3b8" stroke-width="1.5"/>' +
        '<polygon points="154,218 330,218 290,90 154,90" fill="#475569" stroke="#e2e8f0" stroke-width="1.8" opacity="0.9"/>' +
        '<line x1="205" y1="190" x2="430" y2="55" stroke="#38bdf8" stroke-width="24" stroke-linecap="butt" opacity="0.85"/>' +
        '<circle cx="242" cy="168" r="5" fill="#0f172a" stroke="#f8fafc" stroke-width="1.4"/>' +
        '<circle cx="268" cy="152" r="5" fill="#0f172a" stroke="#f8fafc" stroke-width="1.4"/>' +
        '<circle cx="294" cy="136" r="5" fill="#0f172a" stroke="#f8fafc" stroke-width="1.4"/>' +
        '<text x="16" y="22" fill="#e2e8f0" font-size="12" font-weight="600">中心支撑节点板连接详图</text>' +
        '<text x="410" y="22" fill="' + okC + '" font-size="12" font-weight="700">' + (res.ok ? "✓ 验算通过" : "✗ 超限 " + res.failCount + " 项") + '</text>' +
        '<text x="180" y="314" fill="#fde68a" font-size="11">节点板 t=' + res.tTab + 'mm · ' + res.nBolts + '×M' + res.boltD + '(双剪) · N=' + fx(p.N, 0) + 'kN</text>' +
        '</svg>';
    }
    // col_base
    return '<svg viewBox="0 0 520 340" width="100%" style="max-width:520px;background:#0f172a;border-radius:8px;border:1px solid #334155">' +
      '<rect x="90" y="236" width="340" height="72" fill="#334155" stroke="#94a3b8" stroke-width="1.5"/>' +
      '<rect x="140" y="218" width="240" height="18" fill="#64748b" stroke="#e2e8f0" stroke-width="1.8"/>' +
      '<rect x="200" y="48" width="120" height="170" fill="#1e3a5f" stroke="#60a5fa" stroke-width="2"/>' +
      '<rect x="162" y="182" width="12" height="104" fill="#fbbf24"/><rect x="346" y="182" width="12" height="104" fill="#fbbf24"/>' +
      '<rect x="172" y="168" width="28" height="50" fill="#475569" stroke="#cbd5e1"/><rect x="320" y="168" width="28" height="50" fill="#475569" stroke="#cbd5e1"/>' +
      '<text x="16" y="22" fill="#e2e8f0" font-size="12" font-weight="600">钢柱刚接外露式柱脚节点详图</text>' +
      '<text x="410" y="22" fill="' + okC + '" font-size="12" font-weight="700">' + (res.ok ? "✓ 验算通过" : "✗ 超限 " + res.failCount + " 项") + '</text>' +
      '<text x="148" y="328" fill="#fde68a" font-size="11">底板 ' + num(p.Lp, 650) + '×' + num(p.Bp, 650) + '×' + num(p.tp, 28) + 'mm · ' + res.nBolts + '×M' + res.boltD + '锚栓</text>' +
      '</svg>';
  }

  function buildCalcBookHTML(g, res) {
    var p = res.params || {};
    var h = [];
    h.push('<div style="font-size:12px;line-height:1.65;color:var(--tx-1)">');
    h.push('<h4 style="margin:0 0 6px">' + esc(g.code) + ' · ' + esc(res.connTitle) + '</h4>');
    h.push('<p style="margin:0 0 8px;color:var(--tx-2)">归并数量：<b>' + g.count + ' 处</b> · 钢材牌号：<b>' + esc(p.grade || "Q355") + '</b> · 依据：GB 50017-2017 / GB 50011-2010(2016) / JGJ 99-2015</p>');
    if (res.connMode === "bolt_weld") {
      h.push('<p><b>1. 梁上下翼缘一级全熔透坡口对接焊缝</b><br/>' +
        '翼缘分担弯矩 M<sub>f</sub> = ' + fx(res.Mf, 1) + ' kN·m（占比 ' + fx(res.flangeShare * 100, 1) + '%），翼缘拉力 N<sub>f</sub> = ' + fx(res.Nf, 1) + ' kN。<br/>' +
        '焊缝正应力 σ = N<sub>f</sub> / (B<sub>b</sub>·t<sub>fb</sub>) = <b>' + esc(res.checks[0].val) + '</b> ≤ f<sub>t</sub><sup>w</sup> = ' + esc(res.checks[0].lim) + '（η=' + fx(res.checks[0].eta, 2) + '）</p>');
      h.push('<p><b>2. 梁腹板高强摩擦型螺栓剪切板连接</b><br/>' +
        '布置 ' + res.nBolts + '×M' + res.boltD + '（10.9S，' + (res.shearModeText || '单板单剪') + '，' + num(p.boltRows, 4) + '行×' + num(p.boltCols, 1) + '列），剪切板 ' + (res.nPlates || 1) + '×' + res.tTab + 'mm，h=' + fx(res.hTab, 0) + 'mm。<br/>' +
        '单栓最大剪力 V<sub>max</sub> = <b>' + esc(res.checks[1].val) + '</b> ≤ N<sub>v</sub><sup>b</sup> = ' + esc(res.checks[1].lim) + '（η=' + fx(res.checks[1].eta, 2) + '）</p>');
      h.push('<p><b>3. 柱节点域抗剪与内隔板构造</b><br/>' +
        '节点域体积 V<sub>p</sub> = ' + fx(res.Vp / 1e6, 2) + '×10<sup>6</sup> mm³，剪应力 τ = <b>' + esc(res.checks[4].val) + '</b> ≤ 限值 ' + esc(res.checks[4].lim) +
        (res.doublerMm > 0 ? ('，<b>建议贴焊补强板 +' + res.doublerMm + 'mm</b>') : '，无需补强板') + '；水平加劲肋/内隔板 t ≥ ' + res.stiffenerMinT + 'mm。</p>');
      if (res.isSeismic && res.checks[5]) {
        h.push('<p><b>4. 抗震极限受弯承载力校核（GB 50011 §8.2.8-2）</b><br/>' +
          'M<sub>u</sub> = ' + esc(res.checks[5].val) + '，要求 ' + esc(res.checks[5].lim) + '（η=' + fx(res.checks[5].eta, 2) + '）</p>');
      }
    } else {
      (res.checks || []).forEach(function (ck, i) {
        h.push('<p><b>' + (i + 1) + '. ' + esc(ck.name) + '（' + esc(ck.clause) + '）</b><br/>' +
          '计算值 <b>' + esc(ck.val) + '</b> vs 限值 ' + esc(ck.lim) + '（η=' + fx(ck.eta, 2) + '，' + (ck.ok ? '满足' : '超限') + '）</p>');
      });
    }
    h.push('<div style="margin-top:8px;padding:6px 8px;border-radius:4px;background:' + (res.ok ? 'rgba(22,163,74,.14)' : 'rgba(220,38,38,.14)') + ';font-weight:600;color:' + (res.ok ? '#16a34a' : '#dc2626') + '">' +
      '结论：' + (res.ok ? '✓ 全部验算项满足规范要求' : '✗ 共 ' + res.failCount + ' 项超限，请调整右侧参数后更新详图') + '</div></div>');
    return h.join("");
  }

  /* ==================== 2. 从当前模型构建楼层钢构详图数据 ==================== */

  function buildSteelDetailData(ctx) {
    ctx = ctx || {};
    var model = ctx.model;
    var sm = getSM();
    if (!model || !Array.isArray(model.nodes) || !Array.isArray(model.members) || !model.nodes.length) {
      return null;
    }
    var memSec = ctx.memSec || {};
    var memMat = ctx.memMat || {};
    var memRel = ctx.memReleases || {};
    var memDK = ctx.memDesignKind || {};
    var des = ctx.designRes || null;
    var desMems = (des && des.members) || {};
    var nodesMap = {};
    model.nodes.forEach(function (n) { nodesMap[n.id] = n; });

    var zLevels = uniqueSorted(model.nodes.map(function (n) { return num(n.z, 0); }), 0.25);
    var floorZs = zLevels.filter(function (z) { return z > zLevels[0] + 0.3; });
    if (!floorZs.length) { floorZs = [zLevels[zLevels.length - 1] || 3.6]; }
    var si = clamp(state.storyIdx, 0, floorZs.length - 1);
    state.storyIdx = si;
    var curZ = floorZs[si];
    var prevZ = si === 0 ? zLevels[0] : floorZs[si - 1];

    // 提取轴网
    var xs = uniqueSorted(model.nodes.map(function (n) { return num(n.x, 0); }), 0.25);
    var ys = uniqueSorted(model.nodes.map(function (n) { return num(n.y, 0); }), 0.25);
    // 尽量过滤仅由次梁引入的中间坐标，优先保留含柱节点坐标作为主轴线
    var colNodeIds = {};
    model.members.forEach(function (m) {
      var nA = nodesMap[m.a], nB = nodesMap[m.b];
      if (nA && nB && Math.abs(num(nB.z, 0) - num(nA.z, 0)) > 0.5 && Math.hypot(num(nB.x, 0) - num(nA.x, 0), num(nB.y, 0) - num(nA.y, 0)) < 0.2) {
        colNodeIds[m.a] = true; colNodeIds[m.b] = true;
      }
    });
    var colNodes = model.nodes.filter(function (n) { return colNodeIds[n.id]; });
    var axisXs = colNodes.length >= 2 ? uniqueSorted(colNodes.map(function (n) { return num(n.x, 0); }), 0.25) : xs;
    var axisYs = colNodes.length >= 2 ? uniqueSorted(colNodes.map(function (n) { return num(n.y, 0); }), 0.25) : ys;

    // 构件归并映射 (GZ / GL / GCL / ZC)
    var codeByMid = {};
    var schedRows = [];
    var buckets = { GZ: {}, GL: {}, GCL: {}, ZC: {} };
    model.members.forEach(function (m) {
      var sec = memSec[m.id];
      var matL = (memMat[m.id] && memMat[m.id].label) || "Q355";
      var grade = sm ? sm.steelGradeName(matL) : "Q355";
      var secStr = sm ? sm.formatSteelSecStr(sec) : "—";
      var nA = nodesMap[m.a], nB = nodesMap[m.b];
      var rel = memRel[m.id] || {};
      var dk = memDK[m.id] || m.designKind || m.type || "beam";
      if (nA && nB && Math.abs(num(nB.z, 0) - num(nA.z, 0)) > 0.5 && Math.hypot(num(nB.x, 0) - num(nA.x, 0), num(nB.y, 0) - num(nA.y, 0)) < 0.2) { dk = "col"; }
      var isSub = (dk === "beam") && (m.role === "sub" || (m.meta && m.meta.role === "sub") || (rel.startM && rel.endM));
      var cat = dk === "col" ? "GZ" : (dk === "brace" ? "ZC" : (isSub ? "GCL" : "GL"));
      var key = cat + "|" + secStr + "|" + grade;
      var b = buckets[cat][key];
      var L = num(m.L, 0);
      if (L <= 0 && nA && nB) { L = Math.hypot(nB.x - nA.x, nB.y - nA.y, nB.z - nA.z); }
      var sp = sm ? sm.steelSecPropsMm(sec) : { A: 5000 };
      var wtTon = (sp.A / 1e6) * L * 7.85;
      var r = desMems[m.id];
      var eta = r ? num(r.maxEta != null ? r.maxEta : r.ratio, 0) : 0;
      if (!b) {
        b = buckets[cat][key] = { cat: cat, secStr: secStr, grade: grade, count: 0, totalLenM: 0, weightTon: 0, maxEta: 0, memberIds: [] };
      }
      b.count++; b.totalLenM += L; b.weightTon += wtTon; b.maxEta = Math.max(b.maxEta, eta);
      b.memberIds.push(m.id);
    });
    ["GZ", "GL", "GCL", "ZC"].forEach(function (cat) {
      var arr = Object.keys(buckets[cat]).map(function (k) { return buckets[cat][k]; });
      arr.sort(function (a, b) { return b.count - a.count || b.maxEta - a.maxEta; });
      arr.forEach(function (row, idx) {
        row.code = cat + (idx + 1);
        row.memberIds.forEach(function (mid) { codeByMid[mid] = row.code; });
        schedRows.push(row);
      });
    });

    // 本层构件
    var floorBeams = [];
    var floorCols = [];
    var floorBraces = [];
    model.members.forEach(function (m) {
      var nA = nodesMap[m.a], nB = nodesMap[m.b];
      if (!nA || !nB) { return; }
      var zA = num(nA.z, 0), zB = num(nB.z, 0);
      var code = codeByMid[m.id] || "GL1";
      var rel = memRel[m.id] || {};
      var dk = memDK[m.id] || m.designKind || m.type || "beam";
      if (Math.abs(zB - zA) > 0.5 && Math.hypot(nB.x - nA.x, nB.y - nA.y) < 0.2) {
        if (Math.abs(Math.max(zA, zB) - curZ) < 0.35) {
          floorCols.push({ m: m, n: Math.max(zA, zB) === zA ? nA : nB, code: code, sec: memSec[m.id], mat: memMat[m.id] });
        }
      } else if (dk === "brace") {
        if (Math.abs(Math.max(zA, zB) - curZ) < 0.35 && Math.min(zA, zB) >= prevZ - 0.35) {
          floorBraces.push({ m: m, nA: nA, nB: nB, code: code, sec: memSec[m.id], mat: memMat[m.id] });
        }
      } else if (Math.abs(zA - curZ) < 0.35 && Math.abs(zB - curZ) < 0.35) {
        var isSub = m.role === "sub" || (m.meta && m.meta.role === "sub") || (rel.startM && rel.endM);
        floorBeams.push({ m: m, nA: nA, nB: nB, code: code, isSub: isSub, sec: memSec[m.id], mat: memMat[m.id] });
      }
    });

    // 归并节点组：JD-1/JD-2 (梁柱栓焊刚接)、CJ-1 (主次梁铰接)、ZC-1 (支撑节点)、ZJ-1 (柱脚)
    var groupsMap = {};
    var nodeTagById = {};
    var seismicId = (des && des.seismicId) || (ctx.overallCfg && ctx.overallCfg.frameSeismicGrade) || "g4";

    var addToGroup = function (key, meta, loc, baseParams) {
      if (!groupsMap[key]) {
        groupsMap[key] = {
          key: key,
          mode: meta.mode,
          prefix: meta.prefix,
          title: meta.title,
          baseParams: baseParams,
          count: 0,
          instances: []
        };
      }
      var gr = groupsMap[key];
      gr.count++;
      gr.instances.push(loc);
      if (meta.mode === "bolt_weld") {
        // 取最不利弯矩/剪力包络
        gr.baseParams.M = Math.max(gr.baseParams.M, num(baseParams.M, 0));
        gr.baseParams.V = Math.max(gr.baseParams.V, num(baseParams.V, 0));
        gr.baseParams.Ncol = Math.max(gr.baseParams.Ncol, num(baseParams.Ncol, 0));
      } else if (meta.mode === "sub_pin") {
        gr.baseParams.V = Math.max(gr.baseParams.V, num(baseParams.V, 0));
      }
    };

    floorCols.forEach(function (fc) {
      var nid = fc.n.id;
      var adjBm = floorBeams.filter(function (fb) { return !fb.isSub && (fb.m.a === nid || fb.m.b === nid); });
      if (!adjBm.length) { return; }
      var isDouble = adjBm.length >= 3;
      var maxM = 60, maxV = 45, maxHb = 500, maxBb = 200, maxTwb = 10, maxTfb = 16;
      adjBm.forEach(function (fb) {
        var r = desMems[fb.m.id];
        if (r && r.ctrl) {
          maxM = Math.max(maxM, Math.abs(num(r.ctrl.M, 0)));
          maxV = Math.max(maxV, Math.abs(num(r.ctrl.V, 0)));
        }
        var sp = sm ? sm.steelSecPropsMm(fb.sec) : { h: 500, b: 200, tw: 10, tf: 16 };
        if (sp.h >= maxHb) { maxHb = sp.h; maxBb = sp.b; maxTwb = sp.tw; maxTfb = sp.tf; }
      });
      var cp = sm ? sm.steelSecPropsMm(fc.sec) : { type: "box", h: 400, b: 400, tw: 16, tf: 16 };
      var grade = sm ? sm.steelGradeName(fc.mat && fc.mat.label) : "Q355";
      var key = "BW|" + (isDouble ? "MID" : "EDGE") + "|" + Math.round(cp.h) + "|" + Math.round(maxHb);
      var hwAvailD = Math.max(100, maxHb - 2 * maxTfb - 60);
      var autoRows = clamp(Math.floor((hwAvailD - 80) / 70) + 1, 2, 8);
      var autoCols = maxV > 120 || maxM > 220 ? 2 : 1;
      addToGroup(key, {
        mode: "bolt_weld", prefix: "JD",
        title: (isDouble ? "中柱" : "边角柱") + "梁柱栓焊刚接"
      }, { nid: nid, x: fc.n.x, y: fc.n.y }, {
        colSecType: cp.type === "box" ? "box" : "I",
        grade: grade,
        Hc: Math.round(cp.h), Bc: Math.round(cp.b), twc: cp.tw, tfc: cp.tf,
        Hb: Math.round(maxHb), Bb: Math.round(maxBb), twb: maxTwb, tfb: maxTfb,
        M: Math.round(maxM * 10) / 10, V: Math.round(maxV * 10) / 10,
        Mb2: isDouble ? Math.round(maxM * 0.75 * 10) / 10 : 0,
        Ncol: 800,
        seismicId: seismicId,
        boltD: 20, boltRows: autoRows, boltCols: autoCols,
        shearTabT: 12, weldHf: 8, accessHoleR: 30,
        isDoubleSide: isDouble
      });
      nodeTagById[nid] = key;
    });

    floorBeams.filter(function (fb) { return fb.isSub; }).forEach(function (sb) {
      var spS = sm ? sm.steelSecPropsMm(sb.sec) : { h: 300, b: 150, tw: 6.5, tf: 9 };
      var r = desMems[sb.m.id];
      var V = Math.max(25, r && r.ctrl ? Math.abs(num(r.ctrl.V, 0)) : 35);
      var key = "SUB|" + Math.round(spS.h);
      var midX = 0.5 * (sb.nA.x + sb.nB.x), midY = 0.5 * (sb.nA.y + sb.nB.y);
      addToGroup(key, {
        mode: "sub_pin", prefix: "CJ", title: "主次梁剪切板铰接"
      }, { nid: sb.m.a, x: sb.nA.x, y: sb.nA.y, mx: midX, my: midY }, {
        grade: sm ? sm.steelGradeName(sb.mat && sb.mat.label) : "Q355",
        Hm: 500, Bm: 200, twm: 10, tfm: 16,
        Hs: Math.round(spS.h), Bs: Math.round(spS.b), tws: spS.tw, tfs: spS.tf,
        V: Math.round(V * 10) / 10, boltD: 20, boltRows: 3, boltPitch: 65, plateT: 8, weldHf: 6, e0: 55
      });
    });

    if (floorBraces.length) {
      floorBraces.forEach(function (br) {
        var spBr = sm ? sm.steelSecPropsMm(br.sec) : { h: 250, b: 250, tw: 9, tf: 14 };
        addToGroup("BR|GUSSET", {
          mode: "brace_gusset", prefix: "ZC", title: "中心支撑节点板"
        }, { x: 0.5 * (br.nA.x + br.nB.x), y: 0.5 * (br.nA.y + br.nB.y) }, {
          grade: sm ? sm.steelGradeName(br.mat && br.mat.label) : "Q355",
          Hb: Math.round(spBr.h), Bb: Math.round(spBr.b), twb: spBr.tw, tfb: spBr.tf,
          N: 360, gussetT: 12, boltD: 20, boltRows: 4, boltCols: 2, weldHf: 8
        });
      });
    }

    if (si === 0 && floorCols.length) {
      floorCols.forEach(function (fc) {
        var cp0 = sm ? sm.steelSecPropsMm(fc.sec) : { h: 400, b: 400, tw: 16, tf: 16 };
        addToGroup("BASE|FIX", {
          mode: "col_base", prefix: "ZJ", title: "刚接外露式柱脚"
        }, { x: fc.n.x, y: fc.n.y }, {
          grade: sm ? sm.steelGradeName(fc.mat && fc.mat.label) : "Q355",
          Hc: Math.round(cp0.h), Bc: Math.round(cp0.b), twc: cp0.tw, tfc: cp0.tf,
          Lp: Math.round(cp0.h + 250), Bp: Math.round(cp0.b + 250), tp: 28,
          N: 950, M: 160, V: 80, anchorD: 30, anchorN: 8, concFc: 14.3
        });
      });
    }

    // 分配最终编号 (JD-1, JD-2, CJ-1, ZC-1, ZJ-1) 并计算每组
    var prefixCounter = {};
    var groups = [];
    var codeByKey = {};
    function autoOptimizeGroupParams(mode, baseP) {
      if (mode === "bolt_weld" && sm && typeof sm.autoConfigBoltWeldJoint === "function") {
        var optBw = sm.autoConfigBoltWeldJoint(baseP);
        return optBw && optBw.params ? Object.assign({}, baseP, optBw.params) : baseP;
      }
      if (mode === "sub_pin") {
        var pS = Object.assign({}, baseP);
        var diasS = [20, 22, 24];
        for (var di = 0; di < diasS.length; di++) {
          for (var nr = 2; nr <= 6; nr++) {
            for (var tp = 8; tp <= 14; tp += 2) {
              var candS = Object.assign({}, pS, { boltD: diasS[di], boltRows: nr, plateT: tp, weldHf: Math.min(tp, 10) });
              if (calcSubPinJoint(candS).ok) { return candS; }
            }
          }
        }
        return pS;
      }
      if (mode === "brace_gusset") {
        var pB = Object.assign({}, baseP);
        var diasB = [20, 22, 24];
        for (var bi = 0; bi < diasB.length; bi++) {
          for (var bc = 1; bc <= 2; bc++) {
            for (var br = 3; br <= 6; br++) {
              for (var gt = 12; gt <= 20; gt += 2) {
                var candB = Object.assign({}, pB, { boltD: diasB[bi], boltCols: bc, boltRows: br, gussetT: gt, weldHf: Math.min(gt, 12) });
                if (calcBraceGussetJoint(candB).ok) { return candB; }
              }
            }
          }
        }
        return pB;
      }
      if (mode === "col_base") {
        var pC = Object.assign({}, baseP);
        var ancDs = [24, 27, 30, 36, 42];
        var tps = [24, 28, 32, 36, 42];
        for (var ai = 0; ai < ancDs.length; ai++) {
          for (var ti = 0; ti < tps.length; ti++) {
            var candC = Object.assign({}, pC, { anchorD: ancDs[ai], tp: tps[ti], anchorN: ancDs[ai] >= 36 ? 10 : 8 });
            if (calcColBaseJoint(candC).ok) { return candC; }
          }
        }
        return pC;
      }
      return baseP;
    }

    Object.keys(groupsMap).forEach(function (key) {
      var gr = groupsMap[key];
      prefixCounter[gr.prefix] = (prefixCounter[gr.prefix] || 0) + 1;
      var code = gr.prefix + "-" + prefixCounter[gr.prefix];
      codeByKey[key] = code;
      var autoBase = autoOptimizeGroupParams(gr.mode, gr.baseParams);
      gr.baseParams = autoBase;
      var effParams = state.jointOverrides[code] ? Object.assign({}, autoBase, state.jointOverrides[code]) : Object.assign({}, autoBase);
      var calc = calcGroup(gr.mode, effParams);
      groups.push({
        code: code, key: key, mode: gr.mode, title: gr.title,
        count: gr.count, instances: gr.instances,
        baseParams: autoBase, calc: calc, ok: calc.ok, maxEta: calc.maxEta
      });
    });

    var tagByNodeId = {};
    Object.keys(nodeTagById).forEach(function (nid) { tagByNodeId[nid] = codeByKey[nodeTagById[nid]]; });

    var takeoff = (des && des.steelTakeoff) || (sm ? sm.calcSteelTakeoff(model, { memSec: memSec, memMat: memMat, memReleases: memRel, memDesignKind: memDK }) : null);

    return {
      floorZs: floorZs, storyIdx: si, storyLabel: (si + 1) + "F", elev: curZ,
      axisXs: axisXs, axisYs: axisYs,
      floorBeams: floorBeams, floorCols: floorCols, floorBraces: floorBraces,
      schedRows: schedRows, groups: groups, tagByNodeId: tagByNodeId,
      codeByKey: codeByKey, takeoff: takeoff, seismicId: seismicId
    };
  }

  /* ==================== 3. 标准钢结构平面布置图 CAD SVG 绘制 ==================== */

  function buildSheetSVG(d) {
    if (!d) { return '<svg viewBox="0 0 800 400"></svg>'; }
    var dark = state.theme !== "light";
    var bg = dark ? "#0b1220" : "#ffffff";
    var frameC = dark ? "#475569" : "#1e293b";
    var gridC = dark ? "#334155" : "#cbd5e1";
    var tx1 = dark ? "#e2e8f0" : "#0f172a";
    var tx2 = dark ? "#94a3b8" : "#475569";
    var colC = dark ? "#60a5fa" : "#1d4ed8";
    var beamC = dark ? "#38bdf8" : "#0369a1";
    var subC = dark ? "#34d399" : "#059669";
    var tblHeadBg = dark ? "#1e293b" : "#f1f5f9";
    var tblBd = dark ? "#334155" : "#94a3b8";

    var W = 1680, H = 1020;
    state.vbW = W; state.vbH = H;
    var p = [];
    p.push('<svg id="steelDetailSvg" xmlns="http://www.w3.org/2000/svg" viewBox="' + state.vbX + ' ' + state.vbY + ' ' + (W / state.zoom).toFixed(1) + ' ' + (H / state.zoom).toFixed(1) + '" width="100%" height="100%" style="background:' + bg + ';display:block;user-select:none">');
    // 外图框 + 内图框
    p.push('<rect x="12" y="12" width="' + (W - 24) + '" height="' + (H - 24) + '" fill="none" stroke="' + frameC + '" stroke-width="2.5"/>');
    p.push('<rect x="20" y="20" width="' + (W - 40) + '" height="' + (H - 40) + '" fill="none" stroke="' + frameC + '" stroke-width="1"/>');

    // 左侧平面图区域
    var hasTbl = state.showMemberTable || state.showBoltTable;
    var planBoxX = 90, planBoxY = 90, planBoxW = hasTbl ? 880 : 1480, planBoxH = 770;
    var minX = Math.min.apply(null, d.axisXs), maxX = Math.max.apply(null, d.axisXs);
    var minY = Math.min.apply(null, d.axisYs), maxY = Math.max.apply(null, d.axisYs);
    var spanX = Math.max(1, maxX - minX), spanY = Math.max(1, maxY - minY);
    var scale = Math.min((planBoxW - 100) / spanX, (planBoxH - 120) / spanY);
    var ox = planBoxX + (planBoxW - spanX * scale) / 2;
    var oy = planBoxY + (planBoxH - spanY * scale) / 2 + spanY * scale;
    var px = function (x) { return ox + (x - minX) * scale; };
    var py = function (y) { return oy - (y - minY) * scale; };

    // 标题
    p.push('<text x="' + (planBoxX + planBoxW / 2) + '" y="56" text-anchor="middle" fill="' + tx1 + '" font-size="22" font-weight="700">' +
      esc(d.storyLabel) + '（标高 ' + fx(d.elev, 2) + 'm）钢结构平面布置及节点索引图</text>');

    // 轴网与标注
    d.axisXs.forEach(function (x, i) {
      var sx = px(x);
      var yTop = py(maxY) - 42, yBot = py(minY) + 46;
      p.push('<line x1="' + sx.toFixed(1) + '" y1="' + yTop.toFixed(1) + '" x2="' + sx.toFixed(1) + '" y2="' + yBot.toFixed(1) + '" stroke="' + gridC + '" stroke-dasharray="10,4,2,4" stroke-width="1"/>');
      p.push('<circle cx="' + sx.toFixed(1) + '" cy="' + (yBot + 16).toFixed(1) + '" r="14" fill="none" stroke="' + tx2 + '" stroke-width="1.3"/>');
      p.push('<text x="' + sx.toFixed(1) + '" y="' + (yBot + 21).toFixed(1) + '" text-anchor="middle" fill="' + tx1 + '" font-size="13" font-weight="700">' + (i + 1) + '</text>');
      if (i < d.axisXs.length - 1) {
        var sx2 = px(d.axisXs[i + 1]);
        var yd = yBot - 16;
        p.push('<line x1="' + sx.toFixed(1) + '" y1="' + yd + '" x2="' + sx2.toFixed(1) + '" y2="' + yd + '" stroke="' + tx2 + '" stroke-width="0.9"/>');
        p.push('<text x="' + ((sx + sx2) / 2).toFixed(1) + '" y="' + (yd - 5) + '" text-anchor="middle" fill="' + tx2 + '" font-size="11">' + Math.round((d.axisXs[i + 1] - x) * 1000) + '</text>');
      }
    });
    d.axisYs.forEach(function (y, j) {
      var sy = py(y);
      var xL = px(minX) - 48, xR = px(maxX) + 40;
      var lbl = String.fromCharCode(65 + j);
      p.push('<line x1="' + xL.toFixed(1) + '" y1="' + sy.toFixed(1) + '" x2="' + xR.toFixed(1) + '" y2="' + sy.toFixed(1) + '" stroke="' + gridC + '" stroke-dasharray="10,4,2,4" stroke-width="1"/>');
      p.push('<circle cx="' + (xL - 16).toFixed(1) + '" cy="' + sy.toFixed(1) + '" r="14" fill="none" stroke="' + tx2 + '" stroke-width="1.3"/>');
      p.push('<text x="' + (xL - 16).toFixed(1) + '" y="' + (sy + 5).toFixed(1) + '" text-anchor="middle" fill="' + tx1 + '" font-size="13" font-weight="700">' + lbl + '</text>');
      if (j < d.axisYs.length - 1) {
        var sy2 = py(d.axisYs[j + 1]);
        var xd = xL + 16;
        p.push('<line x1="' + xd + '" y1="' + sy.toFixed(1) + '" x2="' + xd + '" y2="' + sy2.toFixed(1) + '" stroke="' + tx2 + '" stroke-width="0.9"/>');
        p.push('<text x="' + (xd - 6) + '" y="' + ((sy + sy2) / 2 + 4).toFixed(1) + '" text-anchor="end" fill="' + tx2 + '" font-size="11">' + Math.round((d.axisYs[j + 1] - y) * 1000) + '</text>');
      }
    });

    // 钢梁（主梁粗实线 + 柱边刚接实心三角 / 次梁绿色虚线 + 两端铰接空心圆圈○）
    var colNodeSet = {};
    d.floorCols.forEach(function (fc) { colNodeSet[fc.n.id] = true; });
    var COL_HALF_PX = 10.0; // 与钢柱 18×18 + 2.4px 描边外皮对齐
    var drawRigidTri = function (x0, y0, dirX, dirY, colHalf, color) {
      // 标准钢结构平面图刚接符号（03G102 / GB/T 50105）：底边紧贴柱外皮，尖端沿梁轴线指向梁跨中
      var edgeDist = colHalf / Math.max(Math.abs(dirX), Math.abs(dirY), 0.707);
      var bx = x0 + dirX * edgeDist;
      var by = y0 + dirY * edgeDist;
      var halfW = 5.0;
      var triLen = 9.5;
      var nx = -dirY, ny = dirX;
      var pts = (bx + nx * halfW).toFixed(1) + "," + (by + ny * halfW).toFixed(1) + " " +
                (bx - nx * halfW).toFixed(1) + "," + (by - ny * halfW).toFixed(1) + " " +
                (bx + dirX * triLen).toFixed(1) + "," + (by + dirY * triLen).toFixed(1);
      p.push('<polygon points="' + pts + '" fill="' + color + '" stroke="' + bg + '" stroke-width="0.8"/>');
    };
    var drawPinCircle = function (cx, cy, color) {
      p.push('<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4.2" fill="' + bg + '" stroke="' + color + '" stroke-width="1.6"/>');
    };
    d.floorBeams.forEach(function (fb) {
      var x1 = px(fb.nA.x), y1 = py(fb.nA.y), x2 = px(fb.nB.x), y2 = py(fb.nB.y);
      var dx = x2 - x1, dy = y2 - y1;
      var Lpx = Math.hypot(dx, dy) || 1;
      var ux = dx / Lpx, uy = dy / Lpx;
      var offA = Math.min(Lpx * 0.22, colNodeSet[fb.m.a] ? 15 : 8);
      var offB = Math.min(Lpx * 0.22, colNodeSet[fb.m.b] ? 15 : 8);
      var rigidC = dark ? "#f8fafc" : "#0f172a";
      if (fb.isSub) {
        p.push('<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + subC + '" stroke-width="2.2" stroke-dasharray="7,4"/>');
        drawPinCircle(x1 + ux * offA, y1 + uy * offA, subC);
        drawPinCircle(x2 - ux * offB, y2 - uy * offB, subC);
      } else {
        p.push('<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="' + beamC + '" stroke-width="4"/>');
        if (Lpx > COL_HALF_PX * 2 + 12) {
          if (colNodeSet[fb.m.a]) { drawRigidTri(x1, y1,  ux,  uy, COL_HALF_PX, rigidC); }
          if (colNodeSet[fb.m.b]) { drawRigidTri(x2, y2, -ux, -uy, COL_HALF_PX, rigidC); }
        }
      }
      if (state.showBeamTag) {
        var mx = 0.5 * (x1 + x2), my = 0.5 * (y1 + y2);
        var isVert = Math.abs(y2 - y1) > Math.abs(x2 - x1);
        var lenPx = Lpx;
        if (lenPx > 46) {
          if (isVert) {
            p.push('<text x="' + (mx + 6).toFixed(1) + '" y="' + (my + 3).toFixed(1) + '" fill="' + (fb.isSub ? subC : tx1) + '" font-size="10" font-weight="600">' + esc(fb.code) + '</text>');
          } else {
            p.push('<text x="' + mx.toFixed(1) + '" y="' + (my - 7).toFixed(1) + '" text-anchor="middle" fill="' + (fb.isSub ? subC : tx1) + '" font-size="10" font-weight="600">' + esc(fb.code) + '</text>');
          }
        }
      }
    });

    // 支撑平面投影（橙色双虚线标记）
    d.floorBraces.forEach(function (br) {
      var x1 = px(br.nA.x), y1 = py(br.nA.y), x2 = px(br.nB.x), y2 = py(br.nB.y);
      p.push('<line x1="' + x1.toFixed(1) + '" y1="' + y1.toFixed(1) + '" x2="' + x2.toFixed(1) + '" y2="' + y2.toFixed(1) + '" stroke="#f59e0b" stroke-width="4.5" stroke-dasharray="10,4" opacity="0.7"/>');
    });

    // 钢柱截面符号与编号
    d.floorCols.forEach(function (fc) {
      var cx = px(fc.n.x), cy = py(fc.n.y);
      p.push('<rect x="' + (cx - 9).toFixed(1) + '" y="' + (cy - 9).toFixed(1) + '" width="18" height="18" fill="' + bg + '" stroke="' + colC + '" stroke-width="2.4"/>');
      p.push('<rect x="' + (cx - 5).toFixed(1) + '" y="' + (cy - 5).toFixed(1) + '" width="10" height="10" fill="' + colC + '" opacity="0.45"/>');
      p.push('<text x="' + (cx - 12).toFixed(1) + '" y="' + (cy - 12).toFixed(1) + '" text-anchor="end" fill="' + colC + '" font-size="9.5" font-weight="700">' + esc(fc.code) + '</text>');
    });

    // 归并节点编号索引徽章（可点击弹出节点对话框 + 计算书）
    if (state.showJointTag) {
      var grpByCode = {};
      d.groups.forEach(function (g) { grpByCode[g.code] = g; });
      Object.keys(d.tagByNodeId).forEach(function (nid) {
        var code = d.tagByNodeId[nid];
        var g = grpByCode[code];
        if (!g) { return; }
        var inst = g.instances.filter(function (it) { return String(it.nid) === String(nid); })[0];
        if (!inst) { return; }
        var jx = px(inst.x) + 12, jy = py(inst.y) + 14;
        var hl = state.highlightCode === code;
        var fillC = g.ok ? (hl ? "#16a34a" : "rgba(22,163,74,0.20)") : (hl ? "#dc2626" : "rgba(220,38,38,0.24)");
        var strokeC = g.ok ? "#22c55e" : "#f87171";
        p.push('<g class="sd-jtag" data-steel-joint="' + esc(code) + '" style="cursor:pointer">');
        p.push('<rect x="' + (jx - 2).toFixed(1) + '" y="' + (jy - 11).toFixed(1) + '" width="38" height="15" rx="3" fill="' + fillC + '" stroke="' + strokeC + '" stroke-width="' + (hl ? "2" : "1.2") + '"/>');
        p.push('<text x="' + (jx + 17).toFixed(1) + '" y="' + jy.toFixed(1) + '" text-anchor="middle" fill="' + (hl ? "#ffffff" : tx1) + '" font-size="9.5" font-weight="700">' + esc(code) + '</text>');
        p.push('</g>');
      });
      // 在代表性次梁端放置 CJ-1 徽章
      d.groups.filter(function (g) { return g.mode === "sub_pin"; }).forEach(function (g) {
        var it = g.instances[0];
        if (!it) { return; }
        var sx = px(it.x) + 20, sy = py(it.y) - 8;
        var strokeC = g.ok ? "#22c55e" : "#f87171";
        p.push('<g class="sd-jtag" data-steel-joint="' + esc(g.code) + '" style="cursor:pointer">');
        p.push('<rect x="' + (sx - 2).toFixed(1) + '" y="' + (sy - 11).toFixed(1) + '" width="38" height="15" rx="3" fill="rgba(52,211,153,0.18)" stroke="' + strokeC + '" stroke-width="1.2"/>');
        p.push('<text x="' + (sx + 17).toFixed(1) + '" y="' + sy.toFixed(1) + '" text-anchor="middle" fill="' + tx1 + '" font-size="9.5" font-weight="700">' + esc(g.code) + '</text>');
        p.push('</g>');
      });
      // 在支撑/柱脚代表位置放置徽章
      d.groups.filter(function (g) { return g.mode === "brace_gusset" || g.mode === "col_base"; }).forEach(function (g, k) {
        var bx = px(minX) + 18 + k * 54, by = py(maxY) - 22;
        var strokeC = g.ok ? "#22c55e" : "#f87171";
        p.push('<g class="sd-jtag" data-steel-joint="' + esc(g.code) + '" style="cursor:pointer">');
        p.push('<rect x="' + bx.toFixed(1) + '" y="' + (by - 12).toFixed(1) + '" width="44" height="16" rx="3" fill="rgba(251,191,36,0.20)" stroke="' + strokeC + '" stroke-width="1.2"/>');
        p.push('<text x="' + (bx + 22).toFixed(1) + '" y="' + (by).toFixed(1) + '" text-anchor="middle" fill="' + tx1 + '" font-size="9.5" font-weight="700">' + esc(g.code) + '</text>');
        p.push('</g>');
      });
    }

    // 底部标准图例（两行清晰排版，含钢构刚接实心三角与铰接空心圆圈○）
    var lgRigidC = dark ? "#f8fafc" : "#0f172a";
    p.push('<g transform="translate(54,884)">' +
      '<rect x="-12" y="-16" width="906" height="58" rx="4" fill="' + (dark ? "rgba(15,23,42,0.72)" : "rgba(241,245,249,0.85)") + '" stroke="' + gridC + '" stroke-width="1"/>' +
      '<text x="0" y="0" fill="' + tx1 + '" font-size="11" font-weight="700">图例：</text>' +
      '<line x1="42" y1="-4" x2="72" y2="-4" stroke="' + beamC + '" stroke-width="4"/><text x="79" y="0" fill="' + tx2 + '" font-size="11">钢主梁 GL</text>' +
      '<line x1="158" y1="-4" x2="188" y2="-4" stroke="' + subC + '" stroke-width="2.2" stroke-dasharray="7,4"/><text x="195" y="0" fill="' + tx2 + '" font-size="11">钢次梁 GCL</text>' +
      '<rect x="276" y="-11" width="14" height="14" fill="' + bg + '" stroke="' + colC + '" stroke-width="2"/><rect x="280" y="-7" width="6" height="6" fill="' + colC + '" opacity="0.45"/><text x="297" y="0" fill="' + tx2 + '" font-size="11">钢柱 GZ</text>' +
      '<line x1="364" y1="-4" x2="394" y2="-4" stroke="#f59e0b" stroke-width="4" stroke-dasharray="8,4" opacity="0.8"/><text x="401" y="0" fill="' + tx2 + '" font-size="11">中心支撑 ZC</text>' +
      '<rect x="478" y="-10" width="8" height="12" fill="' + bg + '" stroke="' + colC + '" stroke-width="1.5"/><line x1="487" y1="-4" x2="508" y2="-4" stroke="' + beamC + '" stroke-width="2.4"/><polygon points="487,-8.5 487,0.5 496.5,-4" fill="' + lgRigidC + '" stroke="' + bg + '" stroke-width="0.7"/><text x="514" y="0" fill="' + tx1 + '" font-size="11" font-weight="600">刚接节点（实心三角 ▶，尖指跨中）</text>' +
      '<circle cx="718" cy="-4" r="4.5" fill="' + bg + '" stroke="' + subC + '" stroke-width="1.8"/><text x="729" y="0" fill="' + tx1 + '" font-size="11" font-weight="600">铰接节点（圆圈 ○，剪切板铰接）</text>' +
      // 第二行：节点索引徽章说明
      '<rect x="42" y="16" width="32" height="14" rx="2" fill="rgba(22,163,74,.2)" stroke="#22c55e" stroke-width="1.2"/><text x="58" y="26.5" text-anchor="middle" fill="' + tx1 + '" font-size="8.5" font-weight="700">JD-1</text>' +
      '<text x="81" y="27" fill="' + tx2 + '" font-size="11">归并节点编号（绿框=验算满足）</text>' +
      '<rect x="280" y="16" width="32" height="14" rx="2" fill="rgba(220,38,38,.24)" stroke="#f87171" stroke-width="1.2"/><text x="296" y="26.5" text-anchor="middle" fill="' + tx1 + '" font-size="8.5" font-weight="700">JD-2</text>' +
      '<text x="319" y="27" fill="' + tx2 + '" font-size="11">待加强/超限节点（点击徽章或右侧螺栓表行弹出计算书与参数）</text>' +
      '</g>');

    // 右侧：梁柱材料表 + 节点螺栓与焊缝表
    var rx = 1010, rw = 636, ry = 54;
    if (state.showMemberTable) {
      p.push('<text x="' + rx + '" y="' + ry + '" fill="' + tx1 + '" font-size="14" font-weight="700">一、梁柱及支撑材料表（全楼归并）</text>');
      ry += 12;
      var colsM = [
        { lbl: "编号", w: 66 }, { lbl: "截面规格(mm)", w: 170 }, { lbl: "材质", w: 62 },
        { lbl: "数量", w: 54 }, { lbl: "总长(m)", w: 78 }, { lbl: "净重(t)", w: 78 }, { lbl: "最大η", w: 128 }
      ];
      var drawRow = function (yy, vals, isHead, bgColor) {
        var cx = rx;
        p.push('<rect x="' + rx + '" y="' + yy + '" width="' + rw + '" height="24" fill="' + (bgColor || (isHead ? tblHeadBg : "none")) + '" stroke="' + tblBd + '" stroke-width="0.9"/>');
        colsM.forEach(function (c, ci) {
          p.push('<text x="' + (cx + c.w / 2) + '" y="' + (yy + 16) + '" text-anchor="middle" fill="' + (isHead ? tx1 : tx2) + '" font-size="11" font-weight="' + (isHead ? "700" : "500") + '">' + esc(vals[ci]) + '</text>');
          if (ci > 0) { p.push('<line x1="' + cx + '" y1="' + yy + '" x2="' + cx + '" y2="' + (yy + 24) + '" stroke="' + tblBd + '" stroke-width="0.7"/>'); }
          cx += c.w;
        });
      };
      drawRow(ry, colsM.map(function (c) { return c.lbl; }), true);
      ry += 24;
      d.schedRows.slice(0, 12).forEach(function (r) {
        drawRow(ry, [r.code, r.secStr, r.grade, r.count, fx(r.totalLenM, 1), fx(r.weightTon, 2), fx(r.maxEta, 2)], false);
        ry += 24;
      });
      if (d.takeoff && d.takeoff.hasSteel) {
        drawRow(ry, ["合计", "含节点+" + Math.round(d.takeoff.connFactor * 100) + "%", "—", d.takeoff.steelCount, "—", fx(d.takeoff.grossSteelTon, 2) + "t", fx(d.takeoff.kgPerM2, 1) + "kg/m²"], true, tblHeadBg);
        ry += 24;
      }
      ry += 28;
    }

    if (state.showBoltTable) {
      p.push('<text x="' + rx + '" y="' + ry + '" fill="' + tx1 + '" font-size="14" font-weight="700">二、节点螺栓与焊缝汇总表（点击行或图中编号弹窗）</text>');
      ry += 12;
      var colsB = [
        { lbl: "节点", w: 62 }, { lbl: "节点形式", w: 148 }, { lbl: "数量", w: 48 },
        { lbl: "高强螺栓/锚栓", w: 118 }, { lbl: "板厚/焊缝", w: 118 }, { lbl: "最大η", w: 66 }, { lbl: "结论", w: 76 }
      ];
      var drawBRow = function (yy, vals, isHead, clickableCode, isOk) {
        var cx = rx;
        if (clickableCode) { p.push('<g class="sd-jtag" data-steel-joint="' + esc(clickableCode) + '" style="cursor:pointer">'); }
        p.push('<rect x="' + rx + '" y="' + yy + '" width="' + rw + '" height="25" fill="' + (isHead ? tblHeadBg : (state.highlightCode === clickableCode ? "rgba(56,189,248,0.12)" : "none")) + '" stroke="' + tblBd + '" stroke-width="0.9"/>');
        colsB.forEach(function (c, ci) {
          var tc = isHead ? tx1 : (ci === 6 ? (isOk ? "#22c55e" : "#f87171") : (ci === 0 ? colC : tx2));
          p.push('<text x="' + (cx + c.w / 2) + '" y="' + (yy + 16) + '" text-anchor="middle" fill="' + tc + '" font-size="10.8" font-weight="' + (isHead || ci === 0 || ci === 6 ? "700" : "500") + '">' + esc(vals[ci]) + '</text>');
          if (ci > 0) { p.push('<line x1="' + cx + '" y1="' + yy + '" x2="' + cx + '" y2="' + (yy + 25) + '" stroke="' + tblBd + '" stroke-width="0.7"/>'); }
          cx += c.w;
        });
        if (clickableCode) { p.push('</g>'); }
      };
      drawBRow(ry, colsB.map(function (c) { return c.lbl; }), true);
      ry += 25;
      d.groups.forEach(function (g) {
        var c = g.calc;
        var bTxt = (c.nBolts || 0) + "×M" + (c.boltD || 20);
        if (g.mode === "col_base") { bTxt += " 锚栓"; } else { bTxt += " (10.9S)"; }
        var wTxt = g.mode === "bolt_weld"
          ? ("翼缘全熔透 / t" + c.tTab)
          : (g.mode === "col_base" ? ("底板 t=" + c.tTab + "mm") : ("板t" + c.tTab + " / hf" + num(c.params.weldHf, 6)));
        drawBRow(ry, [g.code, g.title, g.count, bTxt, wTxt, fx(g.maxEta, 2), g.ok ? "✓满足" : "✗超限"], false, g.code, g.ok);
        ry += 25;
      });
    }

    // 右下角标准图签
    var tbX = 1010, tbY = 918, tbW = 636, tbH = 74;
    p.push('<rect x="' + tbX + '" y="' + tbY + '" width="' + tbW + '" height="' + tbH + '" fill="' + tblHeadBg + '" stroke="' + frameC + '" stroke-width="1.5"/>');
    p.push('<line x1="' + (tbX + 260) + '" y1="' + tbY + '" x2="' + (tbX + 260) + '" y2="' + (tbY + tbH) + '" stroke="' + frameC + '" stroke-width="1"/>');
    p.push('<line x1="' + (tbX + 470) + '" y1="' + tbY + '" x2="' + (tbX + 470) + '" y2="' + (tbY + tbH) + '" stroke="' + frameC + '" stroke-width="1"/>');
    p.push('<text x="' + (tbX + 130) + '" y="' + (tbY + 32) + '" text-anchor="middle" fill="' + tx1 + '" font-size="16" font-weight="700">FrameLab 钢构详图</text>');
    p.push('<text x="' + (tbX + 130) + '" y="' + (tbY + 56) + '" text-anchor="middle" fill="' + tx2 + '" font-size="11">GB 50017-2017 / GB 50011</text>');
    p.push('<text x="' + (tbX + 365) + '" y="' + (tbY + 30) + '" text-anchor="middle" fill="' + tx1 + '" font-size="13" font-weight="600">' + esc(d.storyLabel) + ' 钢结构平面布置图</text>');
    p.push('<text x="' + (tbX + 365) + '" y="' + (tbY + 54) + '" text-anchor="middle" fill="' + tx2 + '" font-size="11">主梁-柱：栓焊混合刚接 · 抗震 ' + esc(d.seismicId) + '</text>');
    p.push('<text x="' + (tbX + 553) + '" y="' + (tbY + 30) + '" text-anchor="middle" fill="' + tx1 + '" font-size="12" font-weight="600">结施-GG-' + (d.storyIdx + 1) + '</text>');
    p.push('<text x="' + (tbX + 553) + '" y="' + (tbY + 54) + '" text-anchor="middle" fill="' + tx2 + '" font-size="11">' + (d.takeoff ? (fx(d.takeoff.kgPerM2, 1) + " kg/m²") : "—") + '</text>');

    p.push('</svg>');
    return p.join("");
  }

  /* ==================== 4. 左侧面板 & 中央画布渲染 ==================== */

  function renderLeftPanel() {
    var host = $("host-design-steel-detail");
    if (!host) { return; }
    var d = state.data;
    if (!d) {
      host.innerHTML = '<div style="padding:12px;color:var(--tx-2);font-size:12px">当前模型无钢构件数据，请先建立多高层钢结构并运行分析。</div>';
      return;
    }
    var nFail = d.groups.filter(function (g) { return !g.ok; }).length;
    var h = [];
    h.push('<div style="padding:8px 10px;overflow-y:auto;height:100%">');
    h.push('<div class="pd-banner ' + (nFail === 0 ? 'ok' : 'fail') + '"><span>' + (nFail === 0 ? '✔ 全部归并节点满足' : ('✘ ' + nFail + ' 类节点待加强')) + '</span><span>共 ' + d.groups.length + ' 类</span></div>');

    // 楼层 & 主题控制
    h.push('<div class="pd-grid2">' +
      '<div class="pd-field"><label>当前楼层</label><select id="sd-story-sel">' +
      d.floorZs.map(function (z, i) { return '<option value="' + i + '"' + (i === d.storyIdx ? ' selected' : '') + '>' + (i + 1) + 'F (' + fx(z, 2) + 'm)</option>'; }).join("") +
      '</select></div>' +
      '<div class="pd-field"><label>图纸主题</label><select id="sd-theme-sel">' +
      '<option value="dark"' + (state.theme === "dark" ? ' selected' : '') + '>暗色 CAD</option>' +
      '<option value="light"' + (state.theme === "light" ? ' selected' : '') + '>浅色打印</option>' +
      '</select></div></div>');

    h.push('<div style="display:flex;flex-wrap:wrap;gap:6px 10px;font-size:11px;margin-bottom:8px;color:var(--tx-2)">' +
      '<label><input type="checkbox" id="sd-chk-btag"' + (state.showBeamTag ? ' checked' : '') + '/> 梁编号</label>' +
      '<label><input type="checkbox" id="sd-chk-jtag"' + (state.showJointTag ? ' checked' : '') + '/> 节点编号</label>' +
      '<label><input type="checkbox" id="sd-chk-mtbl"' + (state.showMemberTable ? ' checked' : '') + '/> 材料表</label>' +
      '<label><input type="checkbox" id="sd-chk-btbl"' + (state.showBoltTable ? ' checked' : '') + '/> 螺栓表</label>' +
      '</div>');

    if (d.takeoff && d.takeoff.hasSteel) {
      h.push('<div style="font-size:11px;color:var(--tx-2);margin-bottom:8px;padding:6px 8px;border:1px solid var(--bd-soft);border-radius:4px">' +
        '净钢重 <b>' + fx(d.takeoff.netSteelTon, 1) + ' t</b> · 总用钢 <b>' + fx(d.takeoff.grossSteelTon, 1) + ' t</b> · 含钢量 <b>' + fx(d.takeoff.kgPerM2, 1) + ' kg/m²</b></div>');
    }

    h.push('<div style="font-size:11.5px;font-weight:700;margin:6px 0">归并节点清单（点击查看详图与计算书）</div>');
    d.groups.forEach(function (g) {
      var pct = Math.min(100, Math.round(g.maxEta * 100));
      var barC = g.ok ? "#22c55e" : "#ef4444";
      h.push('<div class="pd-jcard' + (state.highlightCode === g.code ? ' hl' : '') + '" data-sd-card="' + esc(g.code) + '">' +
        '<div class="pd-jcard-top"><span>' + esc(g.code) + ' · ' + esc(g.title) + '</span><span style="color:' + barC + '">' + (g.ok ? '✓' : '✗') + ' η=' + fx(g.maxEta, 2) + '</span></div>' +
        '<div class="pd-jcard-sub"><span>×' + g.count + ' 处</span><span>' + (g.calc.nBolts || 0) + '×M' + (g.calc.boltD || 20) + '</span></div>' +
        '<div class="pd-eta-bar"><div class="pd-eta-fill" style="width:' + pct + '%;background:' + barC + '"></div></div></div>');
    });

    h.push('<div style="display:flex;gap:6px;margin-top:8px">' +
      '<button type="button" class="ibtn" id="sd-btn-reset-zoom" style="flex:1">↺ 复位视图</button>' +
      '<button type="button" class="ibtn" id="sd-btn-export-svg" style="flex:1">⬇ 导出 SVG</button>' +
      '</div>');
    h.push('</div>');
    host.innerHTML = h.join("");

    if ($("sd-story-sel")) { $("sd-story-sel").onchange = function () { state.storyIdx = +this.value; refresh(); }; }
    if ($("sd-theme-sel")) { $("sd-theme-sel").onchange = function () { state.theme = this.value; renderStage(); }; }
    if ($("sd-chk-btag")) { $("sd-chk-btag").onchange = function () { state.showBeamTag = this.checked; renderStage(); }; }
    if ($("sd-chk-jtag")) { $("sd-chk-jtag").onchange = function () { state.showJointTag = this.checked; renderStage(); }; }
    if ($("sd-chk-mtbl")) { $("sd-chk-mtbl").onchange = function () { state.showMemberTable = this.checked; renderStage(); }; }
    if ($("sd-chk-btbl")) { $("sd-chk-btbl").onchange = function () { state.showBoltTable = this.checked; renderStage(); }; }
    if ($("sd-btn-reset-zoom")) { $("sd-btn-reset-zoom").onclick = function () { state.zoom = 1; state.vbX = 0; state.vbY = 0; renderStage(); }; }
    if ($("sd-btn-export-svg")) {
      $("sd-btn-export-svg").onclick = function () {
        var svgStr = buildSheetSVG(state.data);
        var blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
        var a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "steel_detail_" + (state.data.storyLabel || "1F") + ".svg";
        a.click();
      };
    }
    var cards = host.querySelectorAll("[data-sd-card]");
    for (var i = 0; i < cards.length; i++) {
      (function (el) {
        var code = el.getAttribute("data-sd-card");
        el.addEventListener("mouseenter", function () { state.highlightCode = code; renderStage(); });
        el.addEventListener("click", function () { openJointModal(code); });
      })(cards[i]);
    }
  }

  function renderStage() {
    var st = $("steelDetailStage");
    if (!st) { return; }
    st.innerHTML = buildSheetSVG(state.data);
    var svg = $("steelDetailSvg");
    if (!svg) { return; }
    // 点击图中节点徽章或螺栓表行 -> 弹窗
    svg.addEventListener("click", function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest("[data-steel-joint]") : null;
      if (t) {
        ev.stopPropagation();
        var code = t.getAttribute("data-steel-joint");
        if (code) { openJointModal(code); }
      }
    });
    // 滚轮缩放
    svg.addEventListener("wheel", function (ev) {
      ev.preventDefault();
      var factor = ev.deltaY < 0 ? 1.15 : (1 / 1.15);
      var newZoom = clamp(state.zoom * factor, 0.5, 10);
      var rect = svg.getBoundingClientRect();
      var mx = (ev.clientX - rect.left) / Math.max(1, rect.width);
      var my = (ev.clientY - rect.top) / Math.max(1, rect.height);
      var oldW = state.vbW / state.zoom, oldH = state.vbH / state.zoom;
      var newW = state.vbW / newZoom, newH = state.vbH / newZoom;
      state.vbX += (oldW - newW) * mx;
      state.vbY += (oldH - newH) * my;
      state.zoom = newZoom;
      svg.setAttribute("viewBox", state.vbX + " " + state.vbY + " " + newW.toFixed(1) + " " + newH.toFixed(1));
    }, { passive: false });
    // 拖拽平移
    var dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    svg.addEventListener("mousedown", function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest("[data-steel-joint]")) { return; }
      dragging = true; sx = ev.clientX; sy = ev.clientY; ox = state.vbX; oy = state.vbY;
    });
    window.addEventListener("mousemove", function (ev) {
      if (!dragging || !state.active) { return; }
      var rect = svg.getBoundingClientRect();
      state.vbX = ox - (ev.clientX - sx) * (state.vbW / state.zoom) / Math.max(1, rect.width);
      state.vbY = oy - (ev.clientY - sy) * (state.vbH / state.zoom) / Math.max(1, rect.height);
      svg.setAttribute("viewBox", state.vbX + " " + state.vbY + " " + (state.vbW / state.zoom).toFixed(1) + " " + (state.vbH / state.zoom).toFixed(1));
    });
    window.addEventListener("mouseup", function () { dragging = false; });
  }

  /* ==================== 5. 节点双栏实时模态弹窗 (#steelJointModal) ==================== */

  function ensureModalEl() {
    var el = $("steelJointModal");
    if (!el) {
      el = document.createElement("div");
      el.id = "steelJointModal";
      el.className = "hidden";
      el.style.cssText = "position:fixed;inset:0;z-index:9999;background:rgba(2,6,23,0.68);display:flex;align-items:center;justify-content:center;padding:18px";
      document.body.appendChild(el);
      el.addEventListener("click", function (ev) { if (ev.target === el) { closeJointModal(); } });
      window.addEventListener("keydown", function (ev) { if (ev.key === "Escape" && state.modalOpen) { closeJointModal(); } });
    }
    return el;
  }

  function findGroup(code) {
    if (!state.data || !state.data.groups) { return null; }
    for (var i = 0; i < state.data.groups.length; i++) {
      if (state.data.groups[i].code === code) { return state.data.groups[i]; }
    }
    return state.data.groups[0] || null;
  }

  function openJointModal(code) {
    var g = findGroup(code);
    if (!g) { return; }
    state.modalOpen = true;
    state.modalCode = g.code;
    state.highlightCode = g.code;
    state.modalTab = "svg";
    state.modalDraft = JSON.parse(JSON.stringify(g.calc.params || {}));
    renderJointModal();
  }

  function closeJointModal() {
    state.modalOpen = false;
    var el = $("steelJointModal");
    if (el) { el.classList.add("hidden"); }
  }

  function buildModalForm(g, p) {
    var f = function (k, lbl, type, opts) {
      if (type === "sel") {
        return '<div class="pd-field"><label>' + esc(lbl) + '</label><select data-sd-mk="' + k + '">' +
          opts.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(p[k]) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join("") +
          '</select></div>';
      }
      if (type === "chk") {
        return '<label style="font-size:11.5px;display:flex;align-items:center;gap:6px;margin-top:14px"><input type="checkbox" data-sd-mk="' + k + '"' + (p[k] ? ' checked' : '') + '/>' + esc(lbl) + '</label>';
      }
      return '<div class="pd-field"><label>' + esc(lbl) + '</label><input type="number" step="' + (opts || "1") + '" data-sd-mk="' + k + '" value="' + esc(p[k]) + '"/></div>';
    };
    var h = '<div class="pd-grid2">';
    h += f("grade", "钢材牌号", "sel", [["Q235", "Q235"], ["Q355", "Q355"], ["Q390", "Q390"], ["Q420", "Q420"]]);
    if (g.mode === "bolt_weld") {
      h += f("colSecType", "柱截面", "sel", [["box", "箱形钢柱"], ["I", "H型钢柱"]]);
      h += f("seismicId", "抗震等级", "sel", [["none", "非抗震"], ["g4", "四级"], ["g3", "三级"], ["g2", "二级"], ["g1", "一级"]]);
      h += f("M", "梁端弯矩 M(kN·m)", "num", "5");
      h += f("V", "梁端剪力 V(kN)", "num", "5");
      h += f("Mb2", "对侧弯矩 Mb2(kN·m)", "num", "5");
      h += f("Hc", "柱高 Hc(mm)", "num", "10");
      h += f("Bc", "柱宽 Bc(mm)", "num", "10");
      h += f("twc", "柱腹板/壁 twc(mm)", "num", "1");
      h += f("Hb", "梁高 Hb(mm)", "num", "10");
      h += f("Bb", "梁宽 Bb(mm)", "num", "10");
      h += f("tfb", "梁翼缘 tfb(mm)", "num", "1");
      h += f("boltD", "腹板螺栓", "sel", [[16, "M16"], [20, "M20"], [22, "M22"], [24, "M24"], [27, "M27"], [30, "M30"]]);
      h += f("boltRows", "螺栓行数", "num", "1");
      h += f("boltCols", "螺栓列数", "sel", [[1, "单排 (1列)"], [2, "双排 (2列)"]]);
      h += f("shearPlates", "剪切劲板", "sel", [[1, "单板单剪 (1块)"], [2, "双板双剪 (2块劲板)"]]);
      h += f("shearTabT", "单板厚 t(mm)", "num", "1");
      h += f("weldHf", "角焊缝脚 hf(mm)", "num", "1");
      h += f("doublerT", "节点域补强板(mm)", "num", "2");
      h += f("accessHoleR", "过焊孔 R(mm)", "num", "1");
      h += f("isDoubleSide", "中柱双侧来梁", "chk");
    } else if (g.mode === "sub_pin") {
      h += f("V", "梁端剪力 V(kN)", "num", "5");
      h += f("boltD", "高强螺栓", "sel", [[16, "M16"], [20, "M20"], [22, "M22"], [24, "M24"]]);
      h += f("boltRows", "螺栓行数", "num", "1");
      h += f("plateT", "单剪板厚 t(mm)", "num", "1");
      h += f("weldHf", "角焊缝脚 hf(mm)", "num", "1");
    } else if (g.mode === "brace_gusset") {
      h += f("N", "支撑轴力 N(kN)", "num", "10");
      h += f("gussetT", "节点板厚 t(mm)", "num", "1");
      h += f("boltD", "高强螺栓", "sel", [[16, "M16"], [20, "M20"], [22, "M22"], [24, "M24"]]);
      h += f("boltRows", "螺栓行数", "num", "1");
      h += f("boltCols", "螺栓列数", "sel", [[1, "1列"], [2, "2列"]]);
      h += f("weldHf", "角焊缝脚 hf(mm)", "num", "1");
    } else {
      h += f("N", "柱轴压力 N(kN)", "num", "20");
      h += f("M", "柱底弯矩 M(kN·m)", "num", "10");
      h += f("V", "柱底剪力 V(kN)", "num", "5");
      h += f("Lp", "底板长 Lp(mm)", "num", "10");
      h += f("Bp", "底板宽 Bp(mm)", "num", "10");
      h += f("tp", "底板厚 tp(mm)", "num", "2");
      h += f("anchorD", "锚栓直径", "sel", [[24, "M24"], [27, "M27"], [30, "M30"], [36, "M36"], [42, "M42"]]);
      h += f("anchorN", "锚栓总数", "num", "2");
    }
    h += '</div>';
    return h;
  }

  function buildModalLeft(g, liveCalc) {
    if (state.modalTab === "checks") {
      var rows = (liveCalc.checks || []).map(function (ck) {
        var c = ck.ok ? "#22c55e" : "#ef4444";
        return '<tr><td>' + esc(ck.name) + '</td><td>' + esc(ck.clause) + '</td><td>' + esc(ck.val) + '</td><td>' + esc(ck.lim) + '</td><td style="font-weight:700;color:' + c + '">' + fx(ck.eta, 2) + (ck.ok ? ' ✓' : ' ✗') + '</td></tr>';
      }).join("");
      return '<table class="or-tbl" style="width:100%;font-size:11.5px;border-collapse:collapse"><thead><tr><th>验算项目</th><th>规范条文</th><th>计算值</th><th>限值</th><th>η</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }
    if (state.modalTab === "calc") {
      return '<div style="max-height:420px;overflow-y:auto;padding:8px 10px;border:1px solid var(--bd-soft);border-radius:6px">' + buildCalcBookHTML(g, liveCalc) + '</div>';
    }
    return '<div style="display:flex;justify-content:center;align-items:center">' + renderGroupSVG(liveCalc) + '</div>';
  }

  function renderJointModal() {
    var el = ensureModalEl();
    var g = findGroup(state.modalCode);
    if (!g) { closeJointModal(); return; }
    var liveCalc = calcGroup(g.mode, state.modalDraft);
    var groups = state.data.groups;
    var idx = groups.findIndex(function (x) { return x.code === g.code; });

    el.innerHTML =
      '<div class="pd-modal-box" style="max-width:1040px;width:96%;background:var(--bg-panel,#0f172a);border:1px solid var(--bd-ctrl,#334155);border-radius:10px;overflow:hidden;display:flex;flex-direction:column;max-height:92vh">' +
        '<div class="pd-modal-head">' +
          '<div class="pd-modal-nav"><span>⚙ 钢构节点详细设置 · </span>' +
            '<button type="button" class="ibtn" id="sd-m-prev"' + (idx <= 0 ? ' disabled' : '') + '>◀</button>' +
            '<select id="sd-m-sel">' + groups.map(function (gr) { return '<option value="' + esc(gr.code) + '"' + (gr.code === g.code ? ' selected' : '') + '>[' + esc(gr.code) + '] ' + esc(gr.title) + ' (×' + gr.count + ')</option>'; }).join("") + '</select>' +
            '<button type="button" class="ibtn" id="sd-m-next"' + (idx >= groups.length - 1 ? ' disabled' : '') + '>▶</button></div>' +
          '<div style="display:flex;align-items:center;gap:10px">' +
            '<span id="sd-m-status" style="font-size:12px;font-weight:700;color:' + (liveCalc.ok ? '#22c55e' : '#ef4444') + '">' + (liveCalc.ok ? '✔ 全部满足' : '✘ 存在超限') + ' (η=' + fx(liveCalc.maxEta, 2) + ')</span>' +
            '<button type="button" class="ibtn" id="sd-m-close">✕</button></div></div>' +
        '<div class="pd-modal-body">' +
          '<div class="pd-modal-left">' +
            '<div class="pd-tabs">' +
              '<button type="button" class="pd-tab-btn' + (state.modalTab === "svg" ? ' active' : '') + '" data-sd-mtab="svg">节点大样详图</button>' +
              '<button type="button" class="pd-tab-btn' + (state.modalTab === "checks" ? ' active' : '') + '" data-sd-mtab="checks">验算项目表</button>' +
              '<button type="button" class="pd-tab-btn' + (state.modalTab === "calc" ? ' active' : '') + '" data-sd-mtab="calc">详细计算书</button>' +
            '</div>' +
            '<div id="sd-m-left-view">' + buildModalLeft(g, liveCalc) + '</div>' +
          '</div>' +
          '<div class="pd-modal-right" id="sd-m-form">' + buildModalForm(g, state.modalDraft) + '</div>' +
        '</div>' +
        '<div class="pd-modal-foot">' +
          '<div style="display:flex;gap:6px">' +
            '<button type="button" class="ibtn" id="sd-m-reset">↺ 恢复默认</button>' +
            '<button type="button" class="ibtn" id="sd-m-auto" title="按当前内力自动阶梯优选：单剪1排→单剪2排→双剪双劲板+补强板">⚡ 自动优选配置</button>' +
          '</div>' +
          '<div style="display:flex;gap:8px">' +
            '<button type="button" class="ibtn" id="sd-m-cancel">取消</button>' +
            '<button type="button" class="pd-btn-primary" id="sd-m-apply" style="width:auto;padding:0 16px;margin:0">✔ 确定并更新详图</button>' +
          '</div></div></div>';
    el.classList.remove("hidden");

    $("sd-m-close").onclick = closeJointModal;
    $("sd-m-cancel").onclick = closeJointModal;
    if ($("sd-m-prev")) { $("sd-m-prev").onclick = function () { if (idx > 0) { openJointModal(groups[idx - 1].code); } }; }
    if ($("sd-m-next")) { $("sd-m-next").onclick = function () { if (idx < groups.length - 1) { openJointModal(groups[idx + 1].code); } }; }
    if ($("sd-m-sel")) { $("sd-m-sel").onchange = function () { openJointModal(this.value); }; }
    $("sd-m-reset").onclick = function () {
      delete state.jointOverrides[g.code];
      state.modalDraft = JSON.parse(JSON.stringify(g.baseParams));
      renderJointModal();
    };
    if ($("sd-m-auto")) {
      $("sd-m-auto").onclick = function () {
        if (g.mode === "bolt_weld" && sm && typeof sm.autoConfigBoltWeldJoint === "function") {
          var optR = sm.autoConfigBoltWeldJoint(state.modalDraft);
          if (optR && optR.params) { state.modalDraft = Object.assign({}, state.modalDraft, optR.params); }
          renderJointModal();
        }
      };
    }
    $("sd-m-apply").onclick = function () {
      state.jointOverrides[g.code] = JSON.parse(JSON.stringify(state.modalDraft));
      closeJointModal();
      refresh();
    };
    var tabs = el.querySelectorAll("[data-sd-mtab]");
    for (var ti = 0; ti < tabs.length; ti++) {
      tabs[ti].onclick = function () {
        state.modalTab = this.getAttribute("data-sd-mtab");
        var lc = calcGroup(g.mode, state.modalDraft);
        for (var j = 0; j < tabs.length; j++) { tabs[j].classList.toggle("active", tabs[j] === this); }
        $("sd-m-left-view").innerHTML = buildModalLeft(g, lc);
      };
    }
    var inputs = el.querySelectorAll("[data-sd-mk]");
    for (var ii = 0; ii < inputs.length; ii++) {
      var onValChg = function () {
        var k = this.getAttribute("data-sd-mk");
        var isNumSel = (k === "boltD" || k === "boltCols" || k === "shearPlates" || k === "anchorD");
        state.modalDraft[k] = this.type === "checkbox" ? this.checked : ((this.type === "number" || isNumSel) ? num(this.value, 0) : this.value);
        var lc = calcGroup(g.mode, state.modalDraft);
        $("sd-m-left-view").innerHTML = buildModalLeft(g, lc);
        var st = $("sd-m-status");
        if (st) {
          st.style.color = lc.ok ? "#22c55e" : "#ef4444";
          st.textContent = (lc.ok ? "✔ 全部满足" : "✘ 存在超限") + " (η=" + fx(lc.maxEta, 2) + ")";
        }
      };
      inputs[ii].addEventListener("input", onValChg);
      inputs[ii].addEventListener("change", onValChg);
    }
  }

  /* ==================== 6. 生命周期入口 ==================== */

  function refresh() {
    var ctx = (hostApi && hostApi.getContext) ? hostApi.getContext() : {};
    state.data = buildSteelDetailData(ctx);
    renderLeftPanel();
    renderStage();
  }

  function activate(api) {
    hostApi = api || hostApi;
    state.active = true;
    refresh();
    if (hostApi && hostApi.setStatusHelp) {
      hostApi.setStatusHelp("钢构详图：滚轮缩放 / 拖拽平移 · 点击图中归并节点编号或右侧螺栓表行弹出详图与计算书。");
    }
  }

  function deactivate() {
    state.active = false;
    closeJointModal();
  }

  var api = {
    activate: activate,
    deactivate: deactivate,
    refresh: refresh,
    openJointModal: openJointModal,
    buildSteelDetailData: buildSteelDetailData,
    buildSheetSVG: buildSheetSVG,
    buildCalcBookHTML: buildCalcBookHTML,
    calcSubPinJoint: calcSubPinJoint,
    calcBraceGussetJoint: calcBraceGussetJoint,
    calcColBaseJoint: calcColBaseJoint
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameSteelDetailUI = api;
})(typeof window !== "undefined" ? window : globalThis);
