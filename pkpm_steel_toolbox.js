/* FrameLab PKPM 风格钢结构次构件工具箱模块
 * 包含：
 *   1. 屋面檩条 (purlin) — 完全参考 PKPM STS 檩条设计参数输入表格（GB 50018-2002 / GB 51022-2015）
 *   2. 墙面墙梁 (girt)   — PKPM 简支/搭接连续墙梁参数与计算
 *   3. 工业吊车梁 (crane) — 后续按步骤扩充
 */
(function (global) {
  "use strict";

  var E = 206000; // MPa
  var G = 79000;  // MPa

  var STEEL_MAT = {
    Q235: { fy: 235, f: 205, fv: 120, f17: 215, fv17: 125 },
    Q355: { fy: 355, f: 300, fv: 175, f17: 305, fv17: 175 },
    Q390: { fy: 390, f: 335, fv: 195, f17: 345, fv17: 200 }
  };

  var PURLIN_PRESETS = {
    c_cold: [
      { id: "C160x60x20x2.0", label: "C160×60×20×2.0", H: 160, B: 60, c: 20, t: 2.0 },
      { id: "C180x70x20x2.0", label: "C180×70×20×2.0", H: 180, B: 70, c: 20, t: 2.0 },
      { id: "C200x70x20x2.5", label: "C200×70×20×2.5", H: 200, B: 70, c: 20, t: 2.5 },
      { id: "C220x75x20x2.5", label: "C220×75×20×2.5", H: 220, B: 75, c: 20, t: 2.5 },
      { id: "C250x75x20x2.5", label: "C250×75×20×2.5", H: 250, B: 75, c: 20, t: 2.5 },
      { id: "C250x75x20x3.0", label: "C250×75×20×3.0", H: 250, B: 75, c: 20, t: 3.0 },
      { id: "C300x80x25x3.0", label: "C300×80×25×3.0", H: 300, B: 80, c: 25, t: 3.0 }
    ],
    z_cold: [
      { id: "Z160x60x20x2.0", label: "Z160×60×20×2.0", H: 160, B: 60, c: 20, t: 2.0 },
      { id: "Z180x70x20x2.0", label: "Z180×70×20×2.0", H: 180, B: 70, c: 20, t: 2.0 },
      { id: "Z200x70x20x2.5", label: "Z200×70×20×2.5", H: 200, B: 70, c: 20, t: 2.5 },
      { id: "Z220x75x20x2.5", label: "Z220×75×20×2.5", H: 220, B: 75, c: 20, t: 2.5 },
      { id: "Z250x75x20x2.5", label: "Z250×75×20×2.5", H: 250, B: 75, c: 20, t: 2.5 },
      { id: "Z300x80x25x3.0", label: "Z300×80×25×3.0", H: 300, B: 80, c: 25, t: 3.0 }
    ],
    H: [
      { id: "HN150x75", label: "HN150×75×5×7", H: 150, B: 75, tw: 5, tf: 7 },
      { id: "HN200x100", label: "HN200×100×5.5×8", H: 200, B: 100, tw: 5.5, tf: 8 },
      { id: "HN250x125", label: "HN250×125×6×9", H: 250, B: 125, tw: 6, tf: 9 },
      { id: "HN300x150", label: "HN300×150×6.5×9", H: 300, B: 150, tw: 6.5, tf: 9 }
    ],
    channel: [
      { id: "CH14a", label: "槽钢 [14a", H: 140, B: 58, tw: 6.0, tf: 9.5 },
      { id: "CH16a", label: "槽钢 [16a", H: 160, B: 63, tw: 6.5, tf: 10.0 },
      { id: "CH18a", label: "槽钢 [18a", H: 180, B: 68, tw: 7.0, tf: 10.5 },
      { id: "CH20a", label: "槽钢 [20a", H: 200, B: 73, tw: 7.0, tf: 11.0 }
    ],
    double_c: [
      { id: "2C180x70x20x2.0", label: "2C180×70×20×2.0", H: 180, B: 70, c: 20, t: 2.0 },
      { id: "2C200x70x20x2.5", label: "2C200×70×20×2.5", H: 200, B: 70, c: 20, t: 2.5 },
      { id: "2C250x75x20x2.5", label: "2C250×75×20×2.5", H: 250, B: 75, c: 20, t: 2.5 },
      { id: "2C300x80x25x3.0", label: "2C300×80×25×3.0", H: 300, B: 80, c: 25, t: 3.0 }
    ]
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
  function eqStep(title, clause, lines) {
    return '<div class="tbx-eq-step"><div class="tbx-eq-head"><span>' + title + '</span>' +
      (clause ? '<span class="tbx-clause">' + esc(clause) + '</span>' : '') + '</div>' +
      lines.filter(Boolean).map(function (ln) { return '<div class="tbx-eq-sub">' + ln + '</div>'; }).join("") + '</div>';
  }

  function barMeter(ratio, ok) {
    var pct = clamp((isFinite(ratio) ? ratio : 0) * 100, 0, 100);
    var cls = !ok ? "fail" : (ratio > 0.85 ? "warn" : "ok");
    return '<div class="tbx-meter"><span class="tbx-meter-fill ' + cls + '" style="width:' + fx(pct, 1) + '%"></span></div>';
  }
  function auditSignHtml() {
    return '<div class="tbx-sign-bar"><span>计算：______________</span><span>校对：______________</span><span>审核：______________</span><span>日期：______________</span></div>';
  }

  // 计算卷边 C / Z / 双C组合型钢与 H / 槽钢全截面及冷弯有效截面特性（返回完整中间量供手工复核）
  function calcThinSection(secType, p) {
    if (secType === "double_c") {
      var one = calcThinSection("c_cold", p);
      return {
        name: "2" + one.name,
        secType: "double_c", H: one.H, B: one.B, c: one.c, t: one.t, tw: one.tw * 2, tf: one.tf, tMax: one.tMax,
        A: one.A * 2, Ae: one.Ae * 2, Ix: one.Ix * 2, Iy: one.Iy * 3.2,
        Wx: one.Wx * 2, Wex: one.Wex * 2, Wy: one.Wy * 2.4, Wey: one.Wey * 2.4,
        ix: one.ix, iy: Math.sqrt((one.Iy * 3.2) / (one.A * 2)),
        rhoBf: one.rhoBf, rhoW: one.rhoW, bEff: one.bEff, isCold: true,
        detail: one.detail ? Object.assign({}, one.detail, { isDoubleC: true, singleA: one.A, singleIx: one.Ix, singleWx: one.Wx, singleWex: one.Wex }) : null
      };
    }
    var H, B, c, t, tw, tf, A, Ix, Iy, Wx, Wy, ix, iy, hw, bOut, tMax, Ae, Wex, Wey;
    if (secType === "c_cold" || secType === "z_cold") {
      H = Math.max(80, num(p.H, 200));
      B = Math.max(30, num(p.B, 70));
      c = clamp(num(p.c, 20), 0, B * 0.6);
      t = clamp(num(p.t, 2.5), 1.0, 8.0);
      tMax = t;
      hw = Math.max(10, H - 2 * t);
      bOut = Math.max(10, B - t);
      var Lm = H + 2 * (B - t) + 2 * Math.max(0, c - t);
      A = Lm * t;
      var hwM = H - t, bM = B - t, cM = Math.max(0, c - t * 0.5);
      var IxWeb = t * Math.pow(hwM, 3) / 12;
      var IxFlg = 2 * (bM * t * Math.pow(hwM / 2, 2));
      var IxLip = 2 * (t * Math.pow(cM, 3) / 12 + cM * t * Math.pow(hwM / 2 - cM / 2, 2));
      Ix = IxWeb + IxFlg + IxLip;
      var xc = 0;
      if (secType === "c_cold") {
        xc = (2 * bM * t * (bM / 2) + 2 * cM * t * bM) / Math.max(A, 1);
        Iy = hwM * t * xc * xc +
             2 * (t * Math.pow(bM, 3) / 12 + bM * t * Math.pow(bM / 2 - xc, 2)) +
             2 * (cM * t * Math.pow(bM - xc, 2));
        Wy = Iy / Math.max(xc, bM - xc, 1);
      } else {
        Iy = 2 * (t * Math.pow(bM, 3) / 12 + bM * t * Math.pow(bM / 2, 2)) +
             2 * (cM * t * Math.pow(bM, 2));
        Wy = 2 * Iy / Math.max(2 * B - t, 1);
      }
      Wx = 2 * Ix / H;
      ix = Math.sqrt(Ix / Math.max(A, 1));
      iy = Math.sqrt(Iy / Math.max(A, 1));

      // GB 50018-2002 §5.6 有效宽度法（保存全部中间量供手工复核）
      var fy = (STEEL_MAT[p.grade] || STEEL_MAT.Q235).fy;
      var epsK = Math.sqrt(235 / fy);
      var btFl = bM / t;
      var lamBf = btFl / (28.4 * epsK); // k=4 两端有支撑加劲板件
      var rhoBf = lamBf <= 0.673 ? 1.0 : clamp((1 - 0.22 / lamBf) / lamBf, 0.35, 1.0);
      var bEff = bM * rhoBf;
      var hwTw = hwM / t;
      var lamW = hwTw / (28.4 * epsK * Math.sqrt(24 / 4)); // 受弯腹板 k≈24
      var rhoW = lamW <= 0.673 ? 1.0 : clamp((1 - 0.22 / lamW) / lamW, 0.55, 1.0);
      var hwEff = hwM * rhoW;
      var dAf = (bM - bEff) * t;
      var dAw = (hwM - hwEff) * 0.35 * t;
      var aLoss = dAf + dAw;
      Ae = Math.max(A * 0.55, A - aLoss);
      var dIxF = dAf * Math.pow(hwM / 2, 2);
      var dIxW = 0.08 * (hwM - hwEff) * t * Math.pow(hwM / 3, 2);
      var IxEff = Ix - dIxF - dIxW;
      Wex = Math.max(Wx * 0.55, 2 * IxEff / H);
      Wey = Math.max(Wy * 0.60, Wy * (0.5 + 0.5 * rhoBf));
      return {
        name: (secType === "c_cold" ? "C" : "Z") + H + "×" + B + "×" + c + "×" + t,
        secType: secType, H: H, B: B, c: c, t: t, tw: t, tf: t, tMax: tMax,
        A: A, Ae: Ae, Ix: Ix, Iy: Iy, Wx: Wx, Wex: Wex, Wy: Wy, Wey: Wey, ix: ix, iy: iy,
        rhoBf: rhoBf, rhoW: rhoW, bEff: bEff, isCold: true,
        detail: {
          Lm: Lm, hwM: hwM, bM: bM, cM: cM, xc: xc,
          IxWeb: IxWeb, IxFlg: IxFlg, IxLip: IxLip,
          fy: fy, epsK: epsK, btFl: btFl, lamBf: lamBf, bEff: bEff,
          hwTw: hwTw, lamW: lamW, hwEff: hwEff,
          dAf: dAf, dAw: dAw, dIxF: dIxF, dIxW: dIxW, IxEff: IxEff
        }
      };
    }

    // H型钢 或 热轧槽钢
    H = Math.max(80, num(p.H, 200));
    B = Math.max(40, num(p.B, 100));
    tw = clamp(num(p.tw, 5.5), 2, B * 0.45);
    tf = clamp(num(p.tf, 8), 2, H * 0.35);
    hw = Math.max(10, H - 2 * tf);
    tMax = Math.max(tw, tf);
    if (secType === "channel") {
      bOut = Math.max(5, B - tw);
      A = H * tw + 2 * bOut * tf;
      var xcc = (H * tw * tw / 2 + 2 * bOut * tf * (tw + bOut / 2)) / A;
      Ix = tw * Math.pow(H, 3) / 12 + 2 * (bOut * Math.pow(tf, 3) / 12 + bOut * tf * Math.pow((H - tf) / 2, 2));
      Iy = H * Math.pow(tw, 3) / 12 + H * tw * Math.pow(tw / 2 - xcc, 2) +
           2 * (tf * Math.pow(bOut, 3) / 12 + bOut * tf * Math.pow(tw + bOut / 2 - xcc, 2));
      Wy = Iy / Math.max(xcc, B - xcc, 1);
    } else {
      A = 2 * B * tf + hw * tw;
      Ix = (B * Math.pow(H, 3) - (B - tw) * Math.pow(hw, 3)) / 12;
      Iy = (2 * tf * Math.pow(B, 3) + hw * Math.pow(tw, 3)) / 12;
      Wy = 2 * Iy / B;
    }
    Wx = 2 * Ix / H;
    ix = Math.sqrt(Ix / A);
    iy = Math.sqrt(Iy / A);
    return {
      name: (secType === "channel" ? "[" : "H") + H + "×" + B + "×" + tw + "×" + tf,
      secType: secType, H: H, B: B, c: 0, t: tf, tw: tw, tf: tf, tMax: tMax,
      A: A, Ae: A, Ix: Ix, Iy: Iy, Wx: Wx, Wex: Wx, Wy: Wy, Wey: Wy, ix: ix, iy: iy,
      rhoBf: 1.0, rhoW: 1.0, bEff: B, isCold: false
    };
  }

  // GB 50017-2017 附录C / GB 50018 整体侧扭屈曲稳定系数 φb（返回中间过程供计算书完整展开）
  function calcPhiBDetail(lyMm, H, B, tf, fy, sec) {
    if (lyMm <= 1) { return { phiB: 1.0, restrained: true, lyMm: 0, iy: 0, lamY: 0, betaB: 1.07, ratio: 0, phi0: 1.0, adjusted: false }; }
    var iy = (sec && sec.iy > 1) ? sec.iy : Math.max(B * 0.30, 1);
    var A = (sec && sec.A > 1) ? sec.A : (H * tf + 2 * B * tf);
    var Wx = (sec && sec.Wx > 1) ? sec.Wx : (B * tf * H);
    var lamY = lyMm / iy;
    var betaB = 1.07; // 均布荷载上翼缘
    var ratio = (lamY * tf) / (4.4 * Math.max(H, 1));
    var phi0 = betaB * (4320 / Math.max(lamY * lamY, 1)) * (A * H / Math.max(Wx, 1)) * Math.sqrt(1 + ratio * ratio) * (235 / Math.max(fy, 100));
    var adjusted = phi0 > 0.6;
    var phiB = adjusted ? clamp(1.07 - 0.282 / phi0, 0.15, 1.0) : clamp(phi0, 0.15, 1.0);
    return { phiB: phiB, restrained: false, lyMm: lyMm, iy: iy, A: A, Wx: Wx, lamY: lamY, betaB: betaB, ratio: ratio, phi0: phi0, adjusted: adjusted };
  }
  function calcPhiB(lyMm, H, B, tf, fy, sec) {
    return calcPhiBDetail(lyMm, H, B, tf, fy, sec).phiB;
  }

  // GB 50009-2012 表8.2.1 地面粗糙度 A/B/C/D 高度变化系数 μz 参数表
  function windMuZInfo(roughness, z) {
    var hz = Math.max(5, z);
    if (roughness === "A") { return { coef: 1.284, exp: 0.24, zUse: hz, val: clamp(1.284 * Math.pow(hz / 10, 0.24), 1.09, 2.5) }; }
    if (roughness === "C") { return { coef: 0.616, exp: 0.44, zUse: hz, val: clamp(0.616 * Math.pow(hz / 10, 0.44), 0.65, 2.2) }; }
    if (roughness === "D") { return { coef: 0.318, exp: 0.60, zUse: hz, val: clamp(0.318 * Math.pow(hz / 10, 0.60), 0.51, 2.0) }; }
    return { coef: 1.000, exp: 0.30, zUse: hz, val: clamp(1.0 * Math.pow(hz / 10, 0.30), 1.00, 2.4) }; // B类
  }
  function windMuZ(roughness, z) {
    return windMuZInfo(roughness, z).val;
  }

  /* ==================== 1. 屋面檩条（完全校准 PKPM STS 参数表 · 含多跨不等跨与逐支座左右搭接） ==================== */
  function defaultPurlinParams() {
    return {
      code: "GB51022-2015",    // 'GB51022-2015' | 'GB50018-2002'
      supportType: "continuous", // 'simply' | 'continuous'
      L: 6.0,                  // 简支跨度 / 默认标准跨长 m
      nSpan: 3,                // 连续跨数 2~5
      spanLengths: [6.0, 6.0, 6.0], // 每跨长度 m（不等跨自由设置）
      autoLap: false,          // PKPM「优选搭接长度」（勾选后自动按 0.12L 优选）
      lapLefts: [0.6, 0.6],    // 各中间支座左侧搭接长度 m（长度 = nSpan - 1）
      lapRights: [0.6, 0.6],   // 各中间支座右侧搭接长度 m（长度 = nSpan - 1）
      cantL: 0.0,              // 左端挑檐悬挑长度 m
      cantR: 0.0,              // 右端挑檐悬挑长度 m
      spacing: 1.5,            // 檩条间距 m
      slopeDenom: 10,          // 屋面坡度 1 / n（如 1/10）
      // 拉条与稳定控制（PKPM 完整勾选项）
      nTie: 1,                 // 拉条道数 0 / 1 / 2 / 3
      hasDiagTie: true,        // 设斜拉条与撑杆
      topRestrained: true,     // 屋面板能阻止上翼缘侧向失稳（蒙皮效应）
      botTieRestraint: true,   // 构造保证风吸力下翼缘稳定
      coldFormedEffect: false, // 考虑冷弯效应提高强度（GB 50018 §4.2.3，热镀锌不勾选）
      netAreaRatio: 0.92,      // 净截面系数（螺栓孔削弱，PKPM 常用 0.90~0.95）
      stiffReduce: 0.90,       // 搭接支座刚度折减系数（PKPM 常用 0.85~0.95）
      momentRedist: 0.90,      // 连续支座弯矩调幅系数（0.85~1.00）
      // 屋面荷载（kN/m²，完整对应 PKPM 檩条荷载表）
      gk: 0.30,                // 屋面恒载标准值(不含檩条自重)
      qk: 0.50,                // 屋面活载标准值
      sk: 0.35,                // 雪荷载标准值
      dk: 0.00,                // 屋面积灰荷载标准值
      Pk: 1.00,                // 施工/检修集中荷载标准值 kN（规范跨中1.0kN单独验算）
      w0: 0.45,                // 基本风压 kN/m²
      roughness: "B",          // 地面粗糙度 A/B/C/D
      zElev: 9.0,              // 檐口/屋面计算高度 m
      musPos: 0.2,             // 正风压体型系数(+下压)
      musNeg: -1.1,            // 负风压(风吸力)体型系数(-向上)
      betaZ: 1.5,              // 围护构件阵风系数 βgz
      gammaG: 1.3, gammaQ: 1.5, gammaW: 1.5,
      deflDenom: 150,          // 挠度限值 L/150 (GB51022) / L/200 (GB50018)
      // 截面与材料
      secType: "z_cold",       // 'c_cold' | 'z_cold' | 'double_c' | 'H' | 'channel'
      grade: "Q235",
      H: 200, B: 70, c: 20, t: 2.5, tw: 6, tf: 9,
      lipAngle: 90             // 卷边角度（90°直卷边，45°~60°斜卷边Z）
    };
  }

  // 解线性方程组（高斯主元消元，用于多跨连续不等跨变刚度檩条矩阵位移法）
  function solveLinearSys(A, b) {
    var n = b.length;
    var M = A.map(function (row, i) { return row.slice().concat([b[i]]); });
    for (var k = 0; k < n; k++) {
      var piv = k;
      for (var r = k + 1; r < n; r++) {
        if (Math.abs(M[r][k]) > Math.abs(M[piv][k])) { piv = r; }
      }
      if (Math.abs(M[piv][k]) < 1e-14) { continue; }
      var tmp = M[k]; M[k] = M[piv]; M[piv] = tmp;
      for (var r2 = k + 1; r2 < n; r2++) {
        var f = M[r2][k] / M[k][k];
        for (var c = k; c <= n; c++) { M[r2][c] -= f * M[k][c]; }
      }
    }
    var x = new Array(n).fill(0);
    for (var i = n - 1; i >= 0; i--) {
      if (Math.abs(M[i][i]) < 1e-14) { continue; }
      var s = M[i][n];
      for (var j = i + 1; j < n; j++) { s -= M[i][j] * x[j]; }
      x[i] = s / M[i][i];
    }
    return x;
  }

  // 精确求解任意不等跨、含左右挑檐、含中间支座不等长左右搭接双刚度区的连续梁
  function solveMultiSpanPurlin(spans, lapLefts, lapRights, cantL, cantR, q, stiffReduce) {
    var nSp = spans.length;
    var supX = [];
    var xAcc = cantL;
    supX.push(xAcc);
    for (var si = 0; si < nSp; si++) {
      xAcc += spans[si];
      supX.push(xAcc);
    }
    var totalL = xAcc + cantR;
    function qAtX(x) {
      if (!Array.isArray(q)) { return q; }
      for (var qi = 0; qi < nSp; qi++) { if (x <= supX[qi + 1] + 1e-7) { return num(q[qi], 0); } }
      return num(q[nSp - 1], 0);
    }

    // 搭接区间列表（每个中间支座 [x_sup - lapL, x_sup + lapR]）
    var lapZones = [];
    for (var li = 1; li < supX.length - 1; li++) {
      var lL = Math.max(0, lapLefts[li - 1] || 0);
      var lR = Math.max(0, lapRights[li - 1] || 0);
      if (lL > 1e-4 || lR > 1e-4) {
        lapZones.push({ supIdx: li, xSup: supX[li], lL: lL, lR: lR, x0: supX[li] - lL, x1: supX[li] + lR });
      }
    }

    function inLap(xm) {
      for (var i = 0; i < lapZones.length; i++) {
        if (xm >= lapZones[i].x0 && xm <= lapZones[i].x1) { return true; }
      }
      return false;
    }

    // 收集节点（支座、搭接端点、每跨至少 8 段细分）
    var xs = [0, totalL];
    supX.forEach(function (v) { xs.push(v); });
    lapZones.forEach(function (z) { xs.push(z.x0, z.x1); });
    for (var s2 = 0; s2 < nSp; s2++) {
      var xA = supX[s2], xB = supX[s2 + 1], nSub = 8;
      for (var k = 1; k < nSub; k++) { xs.push(xA + (xB - xA) * k / nSub); }
    }
    xs.sort(function (a, b) { return a - b; });
    var nodes = [xs[0]];
    for (var ni = 1; ni < xs.length; ni++) {
      if (xs[ni] - nodes[nodes.length - 1] > 1e-4) { nodes.push(xs[ni]); }
    }
    var N = nodes.length, dof = 2 * N;
    var K = Array.from({ length: dof }, function () { return new Array(dof).fill(0); });
    var F = new Array(dof).fill(0);

    for (var e = 0; e < N - 1; e++) {
      var xe0 = nodes[e], xe1 = nodes[e + 1], le = xe1 - xe0;
      var xm = 0.5 * (xe0 + xe1);
      var qe = qAtX(xm);
      var ei = inLap(xm) ? (2.0 * stiffReduce) : 1.0; // 归一化 EI（搭接区考虑双檩刚度×折减）
      var c1 = 12 * ei / (le * le * le), c2 = 6 * ei / (le * le), c3 = 4 * ei / le, c4 = 2 * ei / le;
      var ke = [
        [c1,  c2, -c1,  c2],
        [c2,  c3, -c2,  c4],
        [-c1, -c2, c1, -c2],
        [c2,  c4, -c2,  c3]
      ];
      var fe = [-qe * le / 2, -qe * le * le / 12, -qe * le / 2, qe * le * le / 12];
      var idx = [2 * e, 2 * e + 1, 2 * e + 2, 2 * e + 3];
      for (var a = 0; a < 4; a++) {
        F[idx[a]] += fe[a];
        for (var b = 0; b < 4; b++) { K[idx[a]][idx[b]] += ke[a][b]; }
      }
    }

    // 施加竖向支座约束 v = 0
    supX.forEach(function (sx) {
      for (var i = 0; i < N; i++) {
        if (Math.abs(nodes[i] - sx) < 1e-4) {
          var d = 2 * i;
          for (var j = 0; j < dof; j++) { K[d][j] = 0; K[j][d] = 0; }
          K[d][d] = 1; F[d] = 0;
          break;
        }
      }
    });

    var U = solveLinearSys(K, F);
    // 提取单元弯矩、剪力、挠度
    var mPts = [];
    var maxMSingle = 0, maxMSup = 0, maxV = 0, maxDeflUnit = 0, maxVSingle = 0, maxVSup = 0;
    for (var e2 = 0; e2 < N - 1; e2++) {
      var x0e = nodes[e2], x1e = nodes[e2 + 1], le2 = x1e - x0e;
      var xm2 = 0.5 * (x0e + x1e);
      var qe2 = qAtX(xm2);
      var ei2 = inLap(xm2) ? (2.0 * stiffReduce) : 1.0;
      var isDouble = inLap(xm2);
      var v1 = U[2 * e2], t1 = U[2 * e2 + 1], v2 = U[2 * e2 + 2], t2 = U[2 * e2 + 3];
      // 端部弯矩 = 刚度项 - 固端弯矩（梁底受拉为正：M(x) = -EI·v''(x)，固端 -q·le²/12，简支端 0）
      var fem = qe2 * le2 * le2 / 12;
      var M1 = ei2 * ((-6 * v1 - 4 * le2 * t1 + 6 * v2 - 2 * le2 * t2) / (le2 * le2)) - fem;
      var M2 = ei2 * ((6 * v1 + 2 * le2 * t1 - 6 * v2 + 4 * le2 * t2) / (le2 * le2)) - fem;
      // 等效剪力 V = (M2 - M1)/le2 + q*le2/2
      var V1 = (M2 - M1) / le2 + qe2 * le2 / 2;
      var V2 = (M2 - M1) / le2 - qe2 * le2 / 2;
      var vAbs = Math.max(Math.abs(V1), Math.abs(V2));
      if (vAbs > maxV) { maxV = vAbs; }
      if (isDouble) { if (vAbs > maxVSup) { maxVSup = vAbs; } }
      else { if (vAbs > maxVSingle) { maxVSingle = vAbs; } }
      if (Math.abs(v1) > maxDeflUnit) { maxDeflUnit = Math.abs(v1); }
      if (Math.abs(v2) > maxDeflUnit) { maxDeflUnit = Math.abs(v2); }
      if (isDouble) {
        if (Math.abs(M1) > maxMSup) { maxMSup = Math.abs(M1); }
        if (Math.abs(M2) > maxMSup) { maxMSup = Math.abs(M2); }
      } else {
        if (Math.abs(M1) > maxMSingle) { maxMSingle = Math.abs(M1); }
        if (Math.abs(M2) > maxMSingle) { maxMSingle = Math.abs(M2); }
      }
      mPts.push({ x: x0e, M: M1, isDouble: isDouble, v: v1, V: V1 });
      if (e2 === N - 2) { mPts.push({ x: x1e, M: M2, isDouble: isDouble, v: v2, V: V2 }); }
    }

    // 按跨汇总（遍历单元本身判断单/双檩属性，避免边界节点左右属性不对称）
    var spanStats = [];
    for (var spI = 0; spI < nSp; spI++) {
      var xa = supX[spI], xb = supX[spI + 1];
      var mPos = 0, mLapEnd = 0, dUnit = 0, vSp = 0;
      for (var ee = 0; ee < N - 1; ee++) {
        var exA = nodes[ee], exB = nodes[ee + 1], elE = exB - exA;
        if (exB <= xa + 1e-4 || exA >= xb - 1e-4) { continue; }
        var xmE = 0.5 * (exA + exB);
        var qeE = qAtX(xmE);
        var isDblE = inLap(xmE);
        var eiE = isDblE ? (2.0 * stiffReduce) : 1.0;
        var femE = qeE * elE * elE / 12;
        var mA = eiE * ((-6 * U[2 * ee] - 4 * elE * U[2 * ee + 1] + 6 * U[2 * ee + 2] - 2 * elE * U[2 * ee + 3]) / (elE * elE)) - femE;
        var mB = eiE * ((6 * U[2 * ee] + 2 * elE * U[2 * ee + 1] - 6 * U[2 * ee + 2] + 4 * elE * U[2 * ee + 3]) / (elE * elE)) - femE;
        var vA = (mB - mA) / elE + qeE * elE / 2;
        var vB = (mB - mA) / elE - qeE * elE / 2;
        var vMaxE = Math.max(Math.abs(vA), Math.abs(vB));
        var dMaxE = Math.max(Math.abs(U[2 * ee]), Math.abs(U[2 * ee + 2]));
        if (dMaxE > dUnit) { dUnit = dMaxE; }
        if (vMaxE > vSp) { vSp = vMaxE; }
        if (!isDblE) {
          [mA, mB].forEach(function (mv) {
            if (mv * qeE >= -1e-4 && Math.abs(mv) > Math.abs(mPos)) { mPos = mv; }
            if (mv * qeE < -1e-4 && Math.abs(mv) > Math.abs(mLapEnd)) { mLapEnd = mv; }
          });
        }
      }
      spanStats.push({ no: spI + 1, L: spans[spI], x0: xa, x1: xb, mPos: mPos, mLapEnd: mLapEnd, dUnit: dUnit, vMax: vSp });
    }
    // 按支座汇总（支座弯矩与左右剪力差=支座反力）
    var supStats = [];
    for (var si2 = 0; si2 < supX.length; si2++) {
      var sx2 = supX[si2], mAt = 0, rSum = 0;
      for (var e3 = 0; e3 < N - 1; e3++) {
        var ex0 = nodes[e3], ex1 = nodes[e3 + 1], el3 = ex1 - ex0;
        var qe3 = qAtX(0.5 * (ex0 + ex1));
        var ei3 = inLap(0.5 * (ex0 + ex1)) ? (2.0 * stiffReduce) : 1.0;
        var fem3 = qe3 * el3 * el3 / 12;
        var mL = ei3 * ((-6 * U[2 * e3] - 4 * el3 * U[2 * e3 + 1] + 6 * U[2 * e3 + 2] - 2 * el3 * U[2 * e3 + 3]) / (el3 * el3)) - fem3;
        var mR = ei3 * ((6 * U[2 * e3] + 2 * el3 * U[2 * e3 + 1] - 6 * U[2 * e3 + 2] + 4 * el3 * U[2 * e3 + 3]) / (el3 * el3)) - fem3;
        var vL = (mR - mL) / el3 + qe3 * el3 / 2;
        var vR = (mR - mL) / el3 - qe3 * el3 / 2;
        if (Math.abs(ex0 - sx2) < 1e-4) { mAt = mL; rSum += vL; }
        if (Math.abs(ex1 - sx2) < 1e-4) { mAt = mR; rSum -= vR; }
      }
      var lLap = (si2 > 0 && si2 < supX.length - 1) ? (lapLefts[si2 - 1] || 0) : 0;
      var rLap = (si2 > 0 && si2 < supX.length - 1) ? (lapRights[si2 - 1] || 0) : 0;
      supStats.push({ no: si2 + 1, x: sx2, M: mAt, R: rSum, lapL: lLap, lapR: rLap, isInterior: si2 > 0 && si2 < supX.length - 1 });
    }

    return {
      totalL: totalL, supX: supX, lapZones: lapZones, mPts: mPts,
      maxMSingle: maxMSingle, maxMSup: maxMSup, maxV: maxV, maxVSingle: maxVSingle, maxVSup: maxVSup,
      maxDeflUnit: maxDeflUnit, spanStats: spanStats, supStats: supStats
    };
  }

  function calcPurlin(raw) {
    var p = Object.assign(defaultPurlinParams(), raw || {});
    var sec = calcThinSection(p.secType, p);
    var mat = STEEL_MAT[p.grade] || STEEL_MAT.Q235;
    var fBase = p.code === "GB50018-2002" ? mat.f : (sec.isCold ? mat.f : mat.f17);
    var fv = p.code === "GB50018-2002" ? mat.fv : (sec.isCold ? mat.fv : mat.fv17);
    var coldFactor = (sec.isCold && p.coldFormedEffect) ? 1.08 : 1.0; // GB 50018 §4.2.3 冷弯强度提高（保守近似+8%）
    var f = fBase * coldFactor;
    var netRatio = clamp(num(p.netAreaRatio, 0.92), 0.75, 1.0);
    var stiffReduce = clamp(num(p.stiffReduce, 0.90), 0.65, 1.0);
    var momentRedist = clamp(num(p.momentRedist, 0.90), 0.80, 1.0);

    var isCont = p.supportType === "continuous";
    var nSpan = isCont ? clamp(Math.round(num(p.nSpan, 3)), 2, 5) : 1;
    var baseL = Math.max(1.5, num(p.L, 6.0));
    var spanLengths = [];
    if (isCont) {
      var rawSp = Array.isArray(p.spanLengths) ? p.spanLengths : [];
      for (var si = 0; si < nSpan; si++) {
        spanLengths.push(clamp(num(rawSp[si], baseL), 1.5, 18.0));
      }
    } else {
      spanLengths = [baseL];
    }
    var maxSpanL = Math.max.apply(null, spanLengths);
    var cantL = Math.max(0, num(p.cantL, 0));
    var cantR = Math.max(0, num(p.cantR, 0));

    // 中间支座左右搭接长度（支持优选或逐支座左/右单独设置）
    var nIntSup = Math.max(0, nSpan - 1);
    var lapLefts = [], lapRights = [];
    var rawLL = Array.isArray(p.lapLefts) ? p.lapLefts : [];
    var rawLR = Array.isArray(p.lapRights) ? p.lapRights : [];
    for (var li = 0; li < nIntSup; li++) {
      if (p.autoLap) {
        lapLefts.push(Number((Math.ceil(spanLengths[li] * 0.12 / 0.05) * 0.05).toFixed(2)));
        lapRights.push(Number((Math.ceil(spanLengths[li + 1] * 0.12 / 0.05) * 0.05).toFixed(2)));
      } else {
        lapLefts.push(clamp(num(rawLL[li], 0.6), 0, spanLengths[li] * 0.35));
        lapRights.push(clamp(num(rawLR[li], 0.6), 0, spanLengths[li + 1] * 0.35));
      }
    }

    var sp = Math.max(0.5, num(p.spacing, 1.5));
    var slopeDen = Math.max(1.5, num(p.slopeDenom, 10));
    var slopeRad = Math.atan(1 / slopeDen);
    var slopeDeg = slopeRad * 180 / Math.PI;
    var cosA = Math.cos(slopeRad), sinA = Math.sin(slopeRad);
    var nTie = clamp(Math.round(num(p.nTie, 1)), 0, 3);
    var Ly = maxSpanL / (nTie + 1);

    // 荷载计算（含积灰荷载 dk 与检修集中荷载 Pk 独立组合，保存全部中间参数）
    var sw = 78.5 * sec.A * 1e-6;
    var muzInfo = windMuZInfo(p.roughness, num(p.zElev, 9.0));
    var muz = muzInfo.val;
    var w0 = num(p.w0, 0.45), betaZ = num(p.betaZ, 1.5), musPos = num(p.musPos, 0.2), musNeg = num(p.musNeg, -1.1);
    var wPosK = betaZ * musPos * muz * w0;
    var wNegK = betaZ * musNeg * muz * w0;
    var gkArea = num(p.gk, 0.30), qkArea = num(p.qk, 0.50), skArea = num(p.sk, 0.35), dk = Math.max(0, num(p.dk, 0));
    var gLine = gkArea * sp + sw;
    var qRoofCtrl = Math.max(qkArea, skArea);
    var qRoof = qRoofCtrl + dk;
    var qLine = qRoof * sp;
    var wPosLine = Math.max(0, wPosK) * sp;
    var wNegLine = Math.min(0, wNegK) * sp;
    var Pk = Math.max(0, num(p.Pk, 1.0));

    var gG = num(p.gammaG, 1.3), gQ = num(p.gammaQ, 1.5), gW = num(p.gammaW, 1.5);
    var qDownD = gG * gLine + gQ * qLine;
    var qDownK = gLine + qLine;
    var qUpNetD = 1.0 * gLine * cosA + gW * wNegLine;
    var qUpNetK = gLine * cosA + wNegLine;
    var qUpY = Math.max(0, -qUpNetD);
    var qDownY = qDownD * cosA;
    var qDownX = qDownD * sinA;

    // 矩阵位移法精确求解多跨不等跨连续檩条（含搭接区双檩刚度）
    var solDown = solveMultiSpanPurlin(spanLengths, lapLefts, lapRights, cantL, cantR, qDownY, stiffReduce);
    var solUp   = solveMultiSpanPurlin(spanLengths, lapLefts, lapRights, cantL, cantR, -qUpY, stiffReduce);
    var solDeflD = solveMultiSpanPurlin(spanLengths, lapLefts, lapRights, cantL, cantR, qDownK * cosA, stiffReduce);
    var solDeflU = solveMultiSpanPurlin(spanLengths, lapLefts, lapRights, cantL, cantR, -Math.max(0, -qUpNetK), stiffReduce);

    // 施工检修集中荷载工况（1.3*g + 1.5*Pk 跨中，按 GB 50009 §5.3.1 不与雪/积灰同时组合）
    var cMaintG = isCont ? 0.08 : 0.125;
    var cMaintP = isCont ? 0.18 : 0.25;
    var MxMaint = cMaintG * (gG * gLine * cosA) * maxSpanL * maxSpanL + cMaintP * (gQ * Pk * cosA) * maxSpanL;
    var MyMaint = (nTie === 0 ? 0.125 : 0.10) * (gG * gLine * sinA) * Ly * Ly;
    var MxSingleDownRaw = solDown.maxMSingle;
    var MxSingleDown = Math.max(MxSingleDownRaw, MxMaint);
    var MxSupDownRaw = solDown.maxMSup;
    var MxSupDown = MxSupDownRaw * momentRedist;
    var MxSingleUp = solUp.maxMSingle;
    var MxSupUpRaw = solUp.maxMSup;
    var MxSupUp = MxSupUpRaw * momentRedist;

    var hasAnyLap = lapLefts.some(function (v) { return v > 0.05; }) || lapRights.some(function (v) { return v > 0.05; });
    var lapWexFactor = hasAnyLap ? (2.0 * stiffReduce) : 1.0;

    var cMy = nTie === 0 ? 0.125 : 0.10;
    var MyDown = cMy * qDownX * Ly * Ly;
    var MyUp = cMy * (1.0 * gLine * sinA) * Ly * Ly;
    var VyDown = solDown.maxV, VyUp = solUp.maxV, VyMaint = Pk * gQ * 0.5 + (isCont ? 0.6 : 0.5) * gG * gLine * cosA * maxSpanL;
    var VyMax = Math.max(VyDown, VyUp, VyMaint);

    // 1. 强度验算（逐项独立：单檩下压 / 搭接双檩下压 / 检修集中力 / 单檩风吸 / 搭接双檩风吸）
    var WexNet = sec.Wex * netRatio;
    var WeyNet = sec.Wey * netRatio;
    var sigSingleDown = MxSingleDownRaw * 1e6 / WexNet + MyDown * 1e6 / WeyNet;
    var sigMaint = MxMaint * 1e6 / WexNet + MyMaint * 1e6 / WeyNet;
    var sigSupDown = hasAnyLap ? (MxSupDown * 1e6 / (WexNet * lapWexFactor) + MyDown * 1e6 / (WeyNet * lapWexFactor)) : (MxSupDown * 1e6 / WexNet + MyDown * 1e6 / WeyNet);
    var sigSingleUp = MxSingleUp * 1e6 / WexNet + MyUp * 1e6 / WeyNet;
    var sigSupUp = hasAnyLap ? (MxSupUp * 1e6 / (WexNet * lapWexFactor) + MyUp * 1e6 / (WeyNet * lapWexFactor)) : (MxSupUp * 1e6 / WexNet + MyUp * 1e6 / WeyNet);
    var sigDown = Math.max(sigSingleDown, sigSupDown, sigMaint);
    var sigUp = Math.max(sigSingleUp, sigSupUp);
    var sigCtrl = Math.max(sigDown, sigUp);
    var etaStrSingleD = sigSingleDown / f, etaStrSupD = sigSupDown / f, etaStrMaint = sigMaint / f;
    var etaStrSingleU = sigSingleUp / f, etaStrSupU = sigSupUp / f;
    var etaStrDown = sigDown / f, etaStrUp = sigUp / f, etaStr = sigCtrl / f;
    var strOk = etaStr <= 1.0 + 1e-6;

    // 2. 腹板抗剪（单檩跨内 + 支座搭接双檩均校核）
    var shearAreaEff = sec.H * sec.tw * (hasAnyLap ? 1.5 : 1.0);
    var tau = VyMax * 1e3 / shearAreaEff;
    var etaShear = tau / fv;
    var shearOk = etaShear <= 1.0 + 1e-6;

    // 3. 整体稳定（上翼缘下压 & 风吸力下翼缘受压，保留完整 φb 中间推导）
    var lyTopMm = p.topRestrained ? 0 : (Ly * 1000);
    var phiBTopInfo = calcPhiBDetail(lyTopMm, sec.H, sec.B, sec.tf, mat.fy, sec);
    var phiBTop = phiBTopInfo.phiB;
    var etaStabTop = (MxSingleDown * 1e6 / (phiBTop * sec.Wx) + MyDown * 1e6 / sec.Wy) / f;
    var lyBotMm = (qUpY <= 1e-3) ? 0 : (p.botTieRestraint ? (Ly * 1000 * 0.7) : (maxSpanL * 1000));
    var phiBBotInfo = qUpY <= 1e-3
      ? { phiB: 1.0, restrained: true, lyMm: 0, iy: sec.iy, lamY: 0, betaB: 1.07, ratio: 0, phi0: 1.0, adjusted: false }
      : calcPhiBDetail(lyBotMm, sec.H, sec.B, sec.tf, mat.fy, sec);
    var phiBBot = phiBBotInfo.phiB;
    var etaStabUp = qUpY <= 1e-3 ? 0 : ((MxSingleUp * 1e6 / (phiBBot * sec.Wx) + MyUp * 1e6 / sec.Wy) / f);
    var etaStab = Math.max(etaStabTop, etaStabUp);
    var stabOk = etaStab <= 1.0 + 1e-6;

    // 4. 挠度（下压标准组合 / 风吸反拱 / 检修集中荷载）
    var deflDenom = Math.max(100, num(p.deflDenom, 150));
    var vAllow = maxSpanL * 1000 / deflDenom;
    var vDown = solDeflD.maxDeflUnit * 1e12 / (E * sec.Ix);
    var vUp = solDeflU.maxDeflUnit * 1e12 / (E * sec.Ix);
    var vMaint = Pk > 0 ? ((isCont ? 0.65 : 1.0) * (Pk * 1e3 * Math.pow(maxSpanL * 1000, 3)) / (48 * E * sec.Ix) + (isCont ? 0.65 : 1.0) * (5 * gLine * cosA * Math.pow(maxSpanL * 1000, 4)) / (384 * E * sec.Ix)) : 0;
    var vCtrl = Math.max(vDown, vUp);
    var deflOk = vCtrl <= vAllow + 1e-6;

    // 5. 构造校验（最小卷边 c/B ≥ 0.2、搭接单侧长度 ≥ 0.10L，PKPM 重要构造提示）
    var lapMinRatio = 1.0;
    if (isCont && hasAnyLap) {
      for (var lc = 0; lc < nIntSup; lc++) {
        lapMinRatio = Math.min(lapMinRatio, lapLefts[lc] / spanLengths[lc], lapRights[lc] / spanLengths[lc + 1]);
      }
    }
    var lapDetailOk = (!isCont || !hasAnyLap) ? true : (lapMinRatio >= 0.10 - 1e-4);
    var lipRatio = sec.isCold ? (sec.c / sec.B) : 0.3;
    var lipOk = !sec.isCold || lipRatio >= 0.20 - 1e-4;
    var detailWarn = (!lapDetailOk || !lipOk);

    var checks = [
      { id: "str-s-d",  name: "单檩正应力（下压组合）",     val: fx(sigSingleDown, 1) + " MPa", lim: fx(f, 1) + " MPa", ratio: etaStrSingleD, ok: etaStrSingleD <= 1 + 1e-6 },
      { id: "str-m",    name: "单檩正应力（检修 1.0kN）",   val: fx(sigMaint, 1) + " MPa",      lim: fx(f, 1) + " MPa", ratio: etaStrMaint,   ok: etaStrMaint <= 1 + 1e-6 },
      { id: "str-s-u",  name: "单檩正应力（风吸组合）",     val: fx(sigSingleUp, 1) + " MPa",   lim: fx(f, 1) + " MPa", ratio: etaStrSingleU, ok: etaStrSingleU <= 1 + 1e-6 }
    ];
    if (isCont) {
      checks.push({ id: "str-sup-d", name: hasAnyLap ? "搭接双檩支座应力（下压）" : "连续支座应力（下压）", val: fx(sigSupDown, 1) + " MPa", lim: fx(f, 1) + " MPa", ratio: etaStrSupD, ok: etaStrSupD <= 1 + 1e-6 });
      checks.push({ id: "str-sup-u", name: hasAnyLap ? "搭接双檩支座应力（风吸）" : "连续支座应力（风吸）", val: fx(sigSupUp, 1) + " MPa",   lim: fx(f, 1) + " MPa", ratio: etaStrSupU, ok: etaStrSupU <= 1 + 1e-6 });
    }
    checks.push(
      { id: "shear",    name: "腹板抗剪强度",               val: fx(tau, 1) + " MPa",          lim: fx(fv, 1) + " MPa",         ratio: etaShear,     ok: shearOk },
      { id: "stab-d",   name: "整体稳定（下压上翼缘）",     val: "η=" + fx(etaStabTop, 3),     lim: "≤1.000",                   ratio: etaStabTop,   ok: etaStabTop <= 1 + 1e-6 },
      { id: "stab-u",   name: "整体稳定（风吸下翼缘）",     val: "η=" + fx(etaStabUp, 3),      lim: "≤1.000",                   ratio: etaStabUp,    ok: etaStabUp <= 1 + 1e-6 },
      { id: "defl-d",   name: "垂直屋面挠度（下压）",       val: fx(vDown, 2) + " mm",         lim: fx(vAllow, 1) + " mm (L/" + deflDenom + ")", ratio: vDown / vAllow, ok: vDown <= vAllow + 1e-6 },
      { id: "defl-u",   name: "垂直屋面挠度（风吸反拱）",   val: fx(vUp, 2) + " mm",           lim: fx(vAllow, 1) + " mm (L/" + deflDenom + ")", ratio: vUp / vAllow,   ok: vUp <= vAllow + 1e-6 }
    );
    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!strOk) { advices.push("弯曲正应力超限（η=" + fx(etaStr, 2) + "），建议加大截面、改用双C组合或适当增大搭接长度。"); }
    if (!stabOk) { advices.push("整体稳定不足（η=" + fx(etaStab, 2) + "），建议增加拉条道数或确认斜拉条与撑杆可靠设置。"); }
    if (!deflOk) { advices.push("挠度 v=" + fx(vCtrl, 1) + "mm > L/" + deflDenom + "，建议加大檩条高度或采用搭接连续布置。"); }
    if (!lapDetailOk) { advices.push("提示：存在单侧搭接长度 < 0.10L（最小比例 " + fx(lapMinRatio * 100, 1) + "%），按 PKPM 构造建议宜 ≥10% 跨长。"); }
    if (!lipOk) { advices.push("提示：冷弯卷边比 c/B=" + fx(lipRatio, 2) + " < 0.20，建议适当加大卷边长度以防畸变屈曲。"); }
    if (advices.length === 0) { advices.push("屋面檩条（" + nSpan + "跨）单檩强度、搭接双檩强度、检修荷载、风吸稳定及双向挠度均满足 " + p.code + " 要求。"); }

    return {
      memberType: "purlin",
      params: p,
      sec: sec, mat: mat, f: f, fBase: fBase, coldFactor: coldFactor, fv: fv,
      netRatio: netRatio, stiffReduce: stiffReduce, momentRedist: momentRedist,
      WexNet: WexNet, WeyNet: WeyNet, lapWexFactor: lapWexFactor, shearAreaEff: shearAreaEff,
      geom: { L: maxSpanL, nSpan: nSpan, spanLengths: spanLengths, lapLefts: lapLefts, lapRights: lapRights, cantL: cantL, cantR: cantR, totalL: solDown.totalL, spacing: sp, slopeDeg: slopeDeg, slopeDen: slopeDen, cosA: cosA, sinA: sinA, Ly: Ly, nTie: nTie, isCont: isCont, hasAnyLap: hasAnyLap, lapMinRatio: lapMinRatio, lapDetailOk: lapDetailOk, lipRatio: lipRatio, lipOk: lipOk, detailWarn: detailWarn },
      loads: { sw: sw, gkArea: gkArea, qkArea: qkArea, skArea: skArea, qRoofCtrl: qRoofCtrl, qRoof: qRoof, dk: dk, Pk: Pk, w0: w0, betaZ: betaZ, musPos: musPos, musNeg: musNeg, muz: muz, muzInfo: muzInfo, wPosK: wPosK, wNegK: wNegK, gLine: gLine, qLine: qLine, wPosLine: wPosLine, wNegLine: wNegLine, gG: gG, gQ: gQ, gW: gW, qDownD: qDownD, qDownK: qDownK, qUpNetD: qUpNetD, qUpNetK: qUpNetK, qDownY: qDownY, qDownX: qDownX, qUpY: qUpY, cMaintG: cMaintG, cMaintP: cMaintP, cMy: cMy },
      forces: { MxSingleDownRaw: MxSingleDownRaw, MxDown: MxSingleDown, MxSupDownRaw: MxSupDownRaw, MxNeg: MxSupDown, MxDownCtrl: Math.max(MxSingleDown, MxSupDown), MxUp: MxSingleUp, MxSupUpRaw: MxSupUpRaw, MxSupUp: MxSupUp, MxMaint: MxMaint, MyMaint: MyMaint, MyDown: MyDown, MyUp: MyUp, VyDown: VyDown, VyUp: VyUp, VyMaint: VyMaint, VyMax: VyMax, solDown: solDown, solUp: solUp, solDeflD: solDeflD, solDeflU: solDeflU },
      strength: { sigSingleDown: sigSingleDown, sigSupDown: sigSupDown, sigMaint: sigMaint, sigSingleUp: sigSingleUp, sigSupUp: sigSupUp, sigDown: sigDown, sigUp: sigUp, sigCtrl: sigCtrl, etaStrSingleD: etaStrSingleD, etaStrSupD: etaStrSupD, etaStrMaint: etaStrMaint, etaStrSingleU: etaStrSingleU, etaStrSupU: etaStrSupU, etaStrDown: etaStrDown, etaStrUp: etaStrUp, etaStr: etaStr, tau: tau, etaShear: etaShear, strOk: strOk, shearOk: shearOk },
      stability: { phiBTop: phiBTop, phiBBot: phiBBot, phiBTopInfo: phiBTopInfo, phiBBotInfo: phiBBotInfo, lyTopMm: lyTopMm, lyBotMm: lyBotMm, etaStabTop: etaStabTop, etaStabUp: etaStabUp, etaStab: etaStab, ok: stabOk },
      defl: { vDown: vDown, vUp: vUp, vMaint: vMaint, vCtrl: vCtrl, vAllow: vAllow, denom: deflDenom, ok: deflOk },
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  function renderPurlinSVG(res, pal, viewMode) {
    var g = res.geom, s = res.sec, ld = res.loads, sol = res.forces.solDown;
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", loadC = pal.load || "#fb923c";

    var W1 = 420, H1 = 248;
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg">';
    left += '<rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">' + (g.isCont ? (g.nSpan + "跨连续檩条") : "简支檩条") + '受力与弯矩简图（总长 ' + fx(g.totalL, 1) + 'm · ' + g.nTie + '道拉条）</text>';

    var x0 = 26, drawW = W1 - 52, yB = 114;
    var mapX = function (x) { return x0 + (x / Math.max(g.totalL, 0.5)) * drawW; };

    // 均布荷载示意
    left += '<line x1="' + x0 + '" y1="54" x2="' + (x0 + drawW) + '" y2="54" stroke="' + loadC + '" stroke-width="1.3"/>';
    var nArr = 12;
    for (var i = 0; i <= nArr; i++) {
      var xi = x0 + drawW * i / nArr;
      left += '<line x1="' + xi + '" y1="54" x2="' + xi + '" y2="' + (yB - 8) + '" stroke="' + loadC + '" stroke-width="0.9"/>';
      left += '<polygon points="' + xi + ',' + (yB - 6) + ' ' + (xi - 2.5) + ',' + (yB - 12) + ' ' + (xi + 2.5) + ',' + (yB - 12) + '" fill="' + loadC + '"/>';
    }
    left += '<text x="' + (W1 * 0.5) + '" y="46" text-anchor="middle" fill="' + loadC + '" font-size="10" font-weight="600">下压 qy=' + fx(ld.qDownY, 2) + ' kN/m · 风吸 q上=' + fx(ld.qUpY, 2) + ' kN/m</text>';

    // 主梁条
    left += '<rect x="' + x0 + '" y="' + (yB - 4) + '" width="' + drawW + '" height="8" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.2"/>';

    // 高亮搭接双檩区（绿色）
    (sol.lapZones || []).forEach(function (z) {
      var zx0 = mapX(z.x0), zx1 = mapX(z.x1);
      left += '<rect x="' + zx0.toFixed(1) + '" y="' + (yB - 7) + '" width="' + Math.max(4, zx1 - zx0).toFixed(1) + '" height="14" fill="' + pal.ok + '" fill-opacity="0.32" stroke="' + pal.ok + '" stroke-width="1.2"/>';
      left += '<text x="' + ((zx0 + zx1) * 0.5).toFixed(1) + '" y="' + (yB - 11) + '" text-anchor="middle" fill="' + pal.ok + '" font-size="9" font-weight="700">' + fx(z.lL, 2) + '+' + fx(z.lR, 2) + '</text>';
    });

    // 支座与每跨尺寸标注
    sol.supX.forEach(function (sx, idx) {
      var px = mapX(sx);
      left += '<polygon points="' + px.toFixed(1) + ',' + (yB + 4) + ' ' + (px - 6).toFixed(1) + ',' + (yB + 15) + ' ' + (px + 6).toFixed(1) + ',' + (yB + 15) + '" fill="none" stroke="' + pal.text + '" stroke-width="1.3"/>';
      if (idx < sol.supX.length - 1) {
        var pxNext = mapX(sol.supX[idx + 1]);
        left += '<text x="' + ((px + pxNext) * 0.5).toFixed(1) + '" y="' + (yB + 26) + '" text-anchor="middle" fill="' + pal.dim + '" font-size="9.5" font-weight="600">' + fx(g.spanLengths[idx], 1) + 'm</text>';
      }
    });

    // 真实多跨弯矩图（向下为正）
    var maxM = 0.1;
    sol.mPts.forEach(function (pt) { if (Math.abs(pt.M) > maxM) { maxM = Math.abs(pt.M); } });
    var mY0 = 172, mScale = 34 / maxM;
    left += '<line x1="' + x0 + '" y1="' + mY0 + '" x2="' + (x0 + drawW) + '" y2="' + mY0 + '" stroke="' + pal.grid + '" stroke-width="1"/>';
    var mPath = ['M' + x0 + ',' + mY0];
    sol.mPts.forEach(function (pt) {
      mPath.push('L' + mapX(pt.x).toFixed(1) + ',' + (mY0 + pt.M * mScale).toFixed(1));
    });
    mPath.push('L' + (x0 + drawW) + ',' + mY0 + ' Z');
    left += '<path d="' + mPath.join(" ") + '" fill="' + pal.momentFill + '" stroke="' + pal.accent + '" stroke-width="1.6"/>';
    left += '<text x="' + (W1 * 0.5) + '" y="224" text-anchor="middle" fill="' + pal.accent + '" font-size="10" font-weight="600">单檩Mx=' + fx(res.forces.MxDown, 2) + ' · 支座双檩Mx=' + fx(res.forces.MxNeg, 2) + ' · 风吸Mx=' + fx(res.forces.MxUp, 2) + ' kN·m</text>';
    left += '<text x="' + (W1 * 0.5) + '" y="240" text-anchor="middle" fill="' + pal.dim + '" font-size="9.5">挠度 v=' + fx(res.defl.vCtrl, 2) + 'mm (限值 ' + fx(res.defl.vAllow, 1) + 'mm) · 净截面=' + fx(res.netRatio, 2) + ' · 刚度折减=' + fx(res.stiffReduce, 2) + '</text>';
    left += '</svg>';

    // 右图：截面尺寸（支持 C / Z / 斜卷边Z / 双C / H / 槽钢）
    var W2 = 280, H2 = 248;
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg">';
    right += '<rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">截面 ' + esc(s.name) + '（' + esc(res.params.grade) + '）</text>';
    var sc = Math.min(130 / s.H, 92 / Math.max(s.B * 1.6, 60));
    var hs = s.H * sc, bs = s.B * sc, cs = s.c * sc, cx = W2 * 0.5, cy = 116;
    if (s.secType === "c_cold") {
      var xL = cx - bs * 0.5, yT = cy - hs * 0.5;
      right += '<path d="M' + (xL + bs) + ',' + (yT + cs) + ' L' + (xL + bs) + ',' + yT + ' L' + xL + ',' + yT + ' L' + xL + ',' + (yT + hs) + ' L' + (xL + bs) + ',' + (yT + hs) + ' L' + (xL + bs) + ',' + (yT + hs - cs) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + Math.max(3, s.t * sc * 1.2).toFixed(1) + '"/>';
    } else if (s.secType === "double_c") {
      var yTd = cy - hs * 0.5, gap = 3;
      right += '<path d="M' + (cx - gap - bs) + ',' + (yTd + cs) + ' L' + (cx - gap - bs) + ',' + yTd + ' L' + (cx - gap) + ',' + yTd + ' L' + (cx - gap) + ',' + (yTd + hs) + ' L' + (cx - gap - bs) + ',' + (yTd + hs) + ' L' + (cx - gap - bs) + ',' + (yTd + hs - cs) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + Math.max(3, s.t * sc * 1.2).toFixed(1) + '"/>';
      right += '<path d="M' + (cx + gap + bs) + ',' + (yTd + cs) + ' L' + (cx + gap + bs) + ',' + yTd + ' L' + (cx + gap) + ',' + yTd + ' L' + (cx + gap) + ',' + (yTd + hs) + ' L' + (cx + gap + bs) + ',' + (yTd + hs) + ' L' + (cx + gap + bs) + ',' + (yTd + hs - cs) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + Math.max(3, s.t * sc * 1.2).toFixed(1) + '"/>';
    } else if (s.secType === "z_cold") {
      var yT2 = cy - hs * 0.5;
      var lipAng = clamp(num(res.params.lipAngle, 90), 30, 90) * Math.PI / 180;
      var dxL = Math.cos(lipAng) * cs, dyL = Math.sin(lipAng) * cs;
      right += '<path d="M' + (cx - bs - dxL).toFixed(1) + ',' + (yT2 + dyL).toFixed(1) + ' L' + (cx - bs) + ',' + yT2 + ' L' + cx + ',' + yT2 + ' L' + cx + ',' + (yT2 + hs) + ' L' + (cx + bs) + ',' + (yT2 + hs) + ' L' + (cx + bs + dxL).toFixed(1) + ',' + (yT2 + hs - dyL).toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + Math.max(3, s.t * sc * 1.2).toFixed(1) + '"/>';
    } else if (s.secType === "channel") {
      var xLc = cx - bs * 0.5, yTc = cy - hs * 0.5;
      right += '<path d="M' + (xLc + bs) + ',' + yTc + ' L' + xLc + ',' + yTc + ' L' + xLc + ',' + (yTc + hs) + ' L' + (xLc + bs) + ',' + (yTc + hs) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + Math.max(4, s.tf * sc * 0.9).toFixed(1) + '"/>';
    } else {
      var yTh = cy - hs * 0.5;
      right += '<line x1="' + (cx - bs * 0.5) + '" y1="' + yTh + '" x2="' + (cx + bs * 0.5) + '" y2="' + yTh + '" stroke="' + pal.accent + '" stroke-width="' + Math.max(4, s.tf * sc * 0.9).toFixed(1) + '"/>';
      right += '<line x1="' + (cx - bs * 0.5) + '" y1="' + (yTh + hs) + '" x2="' + (cx + bs * 0.5) + '" y2="' + (yTh + hs) + '" stroke="' + pal.accent + '" stroke-width="' + Math.max(4, s.tf * sc * 0.9).toFixed(1) + '"/>';
      right += '<line x1="' + cx + '" y1="' + yTh + '" x2="' + cx + '" y2="' + (yTh + hs) + '" stroke="' + pal.accent + '" stroke-width="' + Math.max(3, s.tw * sc * 0.9).toFixed(1) + '"/>';
    }
    right += '<text x="' + cx + '" y="210" text-anchor="middle" fill="' + pal.text + '" font-size="10.2" font-weight="600">A=' + fx(s.A / 100, 2) + 'cm² · Ae=' + fx(s.Ae / 100, 2) + 'cm²</text>';
    right += '<text x="' + cx + '" y="228" text-anchor="middle" fill="' + rebarC + '" font-size="10">Wex=' + fx(s.Wex / 1000, 1) + 'cm³ · Ix=' + fx(s.Ix / 1e4, 0) + 'cm⁴</text>';
    right += '</svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderPurlinKpi(r) {
    return [
      { sec: "sec-str",   label: "最大弯曲正应力", val: fx(r.strength.sigCtrl, 0) + " MPa", sub: "f=" + fx(r.f, 0) + " MPa (η=" + fx(r.strength.etaStr, 2) + ")", ok: r.strength.strOk },
      { sec: "sec-str",   label: "腹板抗剪应力",   val: fx(r.strength.tau, 1) + " MPa", sub: "限值 fv=" + r.fv + " MPa", ok: r.strength.shearOk },
      { sec: "sec-stab",  label: "风吸/整体稳定",  val: "η=" + fx(r.stability.etaStab, 3), sub: "φb上=" + fx(r.stability.phiBTop, 2) + " / 下=" + fx(r.stability.phiBBot, 2), ok: r.stability.ok },
      { sec: "sec-defl",  label: "垂直屋面挠度",   val: fx(r.defl.vCtrl, 2) + " mm", sub: "限值 " + fx(r.defl.vAllow, 1) + "mm (L/" + r.defl.denom + ")", ok: r.defl.ok },
      { sec: "sec-geom",  label: "布置与搭接",     val: r.geom.isCont ? (r.geom.nSpan + "跨连续") : "简支", sub: "sw=" + fx(r.loads.sw, 3) + "kN/m · ρbf=" + fx(r.sec.rhoBf, 2), ok: r.ok }
    ];
  }

  function renderPurlinCalcHtml(r, mode) {
    var p = r.params, s = r.sec, g = r.geom, ld = r.loads, f = r.forces, st = r.strength, sb = r.stability, df = r.defl;
    var isDetail = (mode === "detail");
    var codeFull = p.code === "GB50018-2002"
      ? "GB 50018-2002《冷弯薄壁型钢结构技术规范》"
      : "GB 51022-2015《门式刚架轻型房屋钢结构技术规范》";
    var secLabel = p.secType === "z_cold"
      ? (s.name + (num(p.lipAngle, 90) < 89 ? (" (斜卷边" + p.lipAngle + "°)") : " (直卷边)"))
      : s.name;
    var spanTxt = g.isCont
      ? (g.nSpan + "跨 [" + g.spanLengths.map(function (x) { return fx(x, 2); }).join(", ") + "] m")
      : ("单跨 " + fx(g.L, 2) + " m");
    var lapTxt = (g.isCont && g.hasAnyLap)
      ? g.lapLefts.map(function (v, idx) { return "支" + (idx + 2) + ":" + fx(v, 2) + "+" + fx(g.lapRights[idx], 2) + "m"; }).join(" · ")
      : (g.isCont ? "连续无搭接" : "无搭接");
    var maxEta = Math.max.apply(null, r.checks.map(function (ck) { return ck.ratio || 0; }));
    var h = [];

    h.push('<div class="tbx-doc-title"><h2>屋面檩条设计' + (isDetail ? "详细" : "简明") + '计算书</h2>' +
      '<span class="tbx-badge ' + (r.ok ? "ok" : "fail") + '">' + (r.ok ? ("✔ 全部 " + r.checks.length + " 项满足") : ("✘ " + r.failCount + " 项不满足")) + '</span></div>');
    h.push('<div class="tbx-audit-meta">' +
      '<span><b>计算依据：</b>' + esc(codeFull) + ' · GB 50009-2012</span>' +
      '<span><b>构件：</b>' + esc(secLabel) + ' · ' + esc(p.grade) + ' · 最大应力比 η=' + fx(maxEta, 3) + '</span>' +
      '</div>');

    if (!isDetail) {
      /* ==================== 简洁版：一页速览（3 张表 + 结论） ==================== */
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计概况</h3>' +
        '<table class="tbx-tbl"><tbody>' +
        '<tr><th>布置形式</th><td>' + esc(spanTxt) + (g.cantL + g.cantR > 0 ? ("，挑檐 " + fx(g.cantL, 2) + "/" + fx(g.cantR, 2) + "m") : "") + '</td>' +
            '<th>搭接长度</th><td>' + esc(lapTxt) + '</td></tr>' +
        '<tr><th>间距 / 坡度</th><td>B=' + fx(g.spacing, 2) + 'm · 1/' + fx(g.slopeDen, 0) + ' (' + fx(g.slopeDeg, 1) + '°)</td>' +
            '<th>拉条 / 侧向跨</th><td>' + g.nTie + '道 · Ly=' + fx(g.Ly, 2) + 'm</td></tr>' +
        '<tr><th>截面 / 钢材</th><td><b>' + esc(secLabel) + '</b> · ' + esc(p.grade) + ' (f=' + fx(r.f, 0) + ' MPa)</td>' +
            '<th>折减系数</th><td>净截面 ' + fx(r.netRatio, 2) + ' · 刚度 ' + fx(r.stiffReduce, 2) + ' · 调幅 ' + fx(r.momentRedist, 2) + '</td></tr>' +
        '<tr><th>荷载(标准)</th><td>g=' + fx(ld.gLine, 2) + ' · q=' + fx(ld.qLine, 2) + ' · w吸=' + fx(ld.wNegLine, 2) + ' kN/m · Pk=' + fx(ld.Pk, 1) + 'kN</td>' +
            '<th>控制内力</th><td>单檩Mx=' + fx(f.MxDown, 2) + ' · 支座=' + fx(f.MxNeg, 2) + ' · V=' + fx(f.VyMax, 1) + 'kN</td></tr>' +
        '</tbody></table></div>');

      h.push('<div class="tbx-sec" id="sec-str"><h3>二、全部验算项目汇总</h3>' +
        '<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">应力比</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") +
        '</tbody></table></div>');

      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '">' +
        '<div class="tbx-con-head">' + (r.ok ? ("✔ 檩条全部 " + r.checks.length + " 项验算通过（最大应力比 η=" + fx(maxEta, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足（最大应力比 η=" + fx(maxEta, 3) + "）")) + '</div>' +
        '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    /* ==================== 详细版：审核校对级（全条文 + 全参数来源 + 全公式逐项代入） ==================== */
    var sd = s.detail;
    var matSrc = p.code === "GB50018-2002"
      ? "GB 50018-2002 表4.2.1"
      : (s.isCold ? "GB 51022-2015 / GB 50018-2002 表4.2.1" : "GB 50017-2017 表4.4.1 (t≤16mm)");

    // 一、设计依据与材料强度
    var matLines = [
      '钢材牌号：<b>' + esc(p.grade) + '</b>，屈服强度 <code>fy = ' + r.mat.fy + ' MPa</code>，弹性模量 <code>E = ' + E + ' MPa</code>，剪切模量 <code>G = ' + G + ' MPa</code>，钢材重度 <code>γs = 78.5 kN/m³</code>',
      '钢号修正系数：<code>εk = √(235 / fy)</code> = √(235 / ' + r.mat.fy + ') = <b>' + fx(Math.sqrt(235 / r.mat.fy), 4) + '</b>',
      '抗弯基本设计值（查 ' + matSrc + '）：<code>f0 = ' + r.fBase + ' MPa</code>，抗剪设计值：<code>fv = ' + r.fv + ' MPa</code>',
      p.coldFormedEffect && s.isCold
        ? ('冷弯效应提高系数（GB 50018 §4.2.3，按冷弯成型未退火/热镀锌取值）：<code>ηcf = ' + fx(r.coldFactor, 2) + '</code> → 采用 <code>f = ηcf·f0</code> = ' + fx(r.coldFactor, 2) + '×' + r.fBase + ' = <b>' + fx(r.f, 1) + ' MPa</b>')
        : ('未计入冷弯效应提高（<code>ηcf = 1.00</code>）→ 采用 <code>f = ' + fx(r.f, 1) + ' MPa</code>')
    ];

    // 截面毛特性 & 有效宽度法完整代入
    var secGrossLines = [], secEffLines = [];
    if (s.isCold && sd) {
      var pref = sd.isDoubleC ? "单根C截面：" : "";
      secGrossLines.push(pref + '中线尺寸：<code>hw,m = H - t</code> = ' + s.H + ' - ' + s.t + ' = <b>' + fx(sd.hwM, 1) + ' mm</b>；<code>b,m = B - t</code> = ' + s.B + ' - ' + s.t + ' = <b>' + fx(sd.bM, 1) + ' mm</b>；<code>c,m = c - t/2</code> = ' + s.c + ' - ' + fx(s.t * 0.5, 2) + ' = <b>' + fx(sd.cM, 2) + ' mm</b>');
      secGrossLines.push(pref + '展开中线长：<code>Lm = H + 2(B-t) + 2(c-t)</code> = ' + s.H + ' + 2×' + fx(s.B - s.t, 1) + ' + 2×' + fx(Math.max(0, s.c - s.t), 1) + ' = <b>' + fx(sd.Lm, 1) + ' mm</b>');
      secGrossLines.push(pref + '毛面积：<code>A = Lm·t</code> = ' + fx(sd.Lm, 1) + '×' + s.t + ' = <b>' + fx(sd.isDoubleC ? sd.singleA : s.A, 1) + ' mm²</b>' + (sd.isDoubleC ? (' → 双C合计 <code>A = 2×' + fx(sd.singleA, 1) + ' = <b>' + fx(s.A, 1) + ' mm²</b></code>') : '') + '；线自重 <code>sw = 78.5×A×10⁻⁶</code> = 78.5×' + fx(s.A, 1) + '×10⁻⁶ = <b>' + fx(ld.sw, 4) + ' kN/m</b>');
      secGrossLines.push(pref + '强轴惯性矩分项：腹板 <code>Ix,w = t·hw,m³/12</code> = <b>' + fx(sd.IxWeb, 0) + '</b> mm⁴；双翼缘 <code>Ix,f = 2·b,m·t·(hw,m/2)²</code> = <b>' + fx(sd.IxFlg, 0) + '</b> mm⁴；双卷边 <code>Ix,c</code> = <b>' + fx(sd.IxLip, 0) + '</b> mm⁴ → 合计 <code>Ix = <b>' + fx(s.Ix, 0) + ' mm⁴</b></code>（' + fx(s.Ix / 1e4, 1) + ' cm⁴）' + (sd.isDoubleC ? '（双C按 2×单根计）' : ''));
      if (s.secType === "c_cold" || s.secType === "double_c") {
        secGrossLines.push(pref + '形心距腹板外侧 <code>xc = [2·b,m·t·(b,m/2) + 2·c,m·t·b,m]/A</code> = <b>' + fx(sd.xc, 2) + ' mm</b>');
      }
      secGrossLines.push('毛截面模量与回转半径：<code>Wx = 2Ix/H</code> = <b>' + fx(s.Wx, 0) + ' mm³</b>（' + fx(s.Wx / 1e3, 2) + ' cm³）；<code>Iy = ' + fx(s.Iy, 0) + ' mm⁴</b>；<code>Wy = ' + fx(s.Wy, 0) + ' mm³</b>；<code>ix = √(Ix/A)</code> = <b>' + fx(s.ix, 2) + ' mm</b>；<code>iy = √(Iy/A)</code> = <b>' + fx(s.iy, 2) + ' mm</b>');

      secEffLines.push('受压翼缘（两端有支撑加劲板件，屈曲系数 <code>k=4.0</code>）：宽厚比 <code>b,m/t</code> = ' + fx(sd.btFl, 2) + '；相对宽厚比 <code>λp,f = (b,m/t)/(28.4·εk)</code> = ' + fx(sd.btFl, 2) + '/(28.4×' + fx(sd.epsK, 3) + ') = <b>' + fx(sd.lamBf, 3) + '</b> → ' + (sd.lamBf <= 0.673 ? '≤0.673，全有效 <code>ρf = 1.000</code>' : ('＞0.673，<code>ρf = (1-0.22/λp,f)/λp,f</code> = (1-0.22/' + fx(sd.lamBf, 3) + ')/' + fx(sd.lamBf, 3) + ' = <b>' + fx(s.rhoBf, 3) + '</b>')) + '，<code>be = b,m·ρf = <b>' + fx(sd.bEff, 2) + ' mm</b></code>');
      secEffLines.push('受弯腹板（屈曲系数 <code>k=24.0</code>）：高厚比 <code>hw,m/t</code> = ' + fx(sd.hwTw, 2) + '；<code>λp,w = (hw,m/t)/(28.4·εk·√6)</code> = <b>' + fx(sd.lamW, 3) + '</b> → <code>ρw = <b>' + fx(s.rhoW, 3) + '</b></code>，<code>hw,eff = <b>' + fx(sd.hwEff, 2) + ' mm</b></code>');
      secEffLines.push('面积与惯性矩折减：<code>ΔAf = (b,m-be)·t = ' + fx(sd.dAf, 1) + ' mm²</code>，<code>ΔAw = 0.35·(hw,m-hw,eff)·t = ' + fx(sd.dAw, 1) + ' mm²</code> → <code>Ae = ' + fx(s.Ae, 1) + ' mm²</code>；<code>Ix,eff = ' + fx(sd.IxEff, 0) + ' mm⁴</code>');
      secEffLines.push('有效模量 → 净有效模量（扣螺栓孔系数 <code>ηnet = ' + fx(r.netRatio, 2) + '</code>）：<code>Wex = ' + fx(s.Wex, 0) + ' mm³</code> → <b><code>Wex,net = ' + fx(r.WexNet, 0) + ' mm³</code></b>（' + fx(r.WexNet / 1e3, 2) + ' cm³）；<code>Wey = ' + fx(s.Wey, 0) + ' mm³</code> → <b><code>Wey,net = ' + fx(r.WeyNet, 0) + ' mm³</code></b>（' + fx(r.WeyNet / 1e3, 2) + ' cm³）');
    } else {
      secGrossLines.push('热轧/焊接截面 <b>' + esc(s.name) + '</b>（全截面有效，无冷弯薄壁局部屈曲折减）：<code>A = ' + fx(s.A, 1) + ' mm²</code>，<code>Ix = ' + fx(s.Ix, 0) + ' mm⁴</code>，<code>Iy = ' + fx(s.Iy, 0) + ' mm⁴</code>，<code>Wx = ' + fx(s.Wx, 0) + ' mm³</code>，<code>Wy = ' + fx(s.Wy, 0) + ' mm³</code>，<code>ix = ' + fx(s.ix, 2) + ' mm</code>，<code>iy = ' + fx(s.iy, 2) + ' mm</b>');
      secEffLines.push('净有效模量（系数 <code>ηnet = ' + fx(r.netRatio, 2) + '</code>）：<b><code>Wex,net = ' + fx(r.WexNet, 0) + ' mm³</code></b>，<b><code>Wey,net = ' + fx(r.WeyNet, 0) + ' mm³</code></b>');
    }

    h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计依据、材料强度与截面毛/有效特性</h3><div class="tbx-formula-box">' +
      eqStep("1. 钢材牌号强度与冷弯效应", matSrc, matLines) +
      eqStep("2. 毛截面几何特性分项推导", esc(secLabel), secGrossLines) +
      eqStep("3. 板件有效宽度法与净截面模量推导", s.isCold ? "GB 50018-2002 §5.6 (Winter式)" : "GB 50017-2017", secEffLines) +
      '</div></div>');

    // 二、布置、坡度与荷载组合推导
    var mi = ld.muzInfo;
    h.push('<div class="tbx-sec" id="sec-load"><h3>二、几何布置、坡度分解与荷载组合计算</h3><div class="tbx-formula-box">' +
      eqStep("1. 跨度、挑檐、搭接与拉条计算长度", "PKPM STS 连续檩条输入口径", [
        '跨数与长度：<b>' + esc(spanTxt) + '</b>；控制跨长 <code>Lmax = ' + fx(g.L, 2) + ' m</code>；左/右挑檐：<code>' + fx(g.cantL, 2) + ' / ' + fx(g.cantR, 2) + ' m</code>；总长 <code>Ltot = ' + fx(g.totalL, 2) + ' m</code>',
        '中间支座搭接：' + esc(lapTxt) + (g.hasAnyLap ? ('；双檩刚度倍增 <code>2·stiff = 2×' + fx(r.stiffReduce, 2) + ' = <b>' + fx(r.lapWexFactor, 2) + '</b></code>；支座弯矩调幅系数 <code>' + fx(r.momentRedist, 2) + '</code>') : ''),
        '屋面坡度分解：<code>tanα = 1/' + fx(g.slopeDen, 1) + '</code> → <code>α = <b>' + fx(g.slopeDeg, 2) + '°</b></code>，<code>cosα = ' + fx(g.cosA, 4) + '</code>，<code>sinα = ' + fx(g.sinA, 4) + '</code>',
        '檩条间距 <code>B = ' + fx(g.spacing, 2) + ' m</code>；拉条 <b>' + g.nTie + ' 道</b> → 顺坡弱轴计算跨度 <code>Ly = Lmax / (nTie+1)</code> = ' + fx(g.L, 2) + ' / ' + (g.nTie + 1) + ' = <b>' + fx(g.Ly, 3) + ' m</b>'
      ]) +
      eqStep("2. 风荷载标准值逐参计算", "GB 50009-2012 §8.1.1 / 表8.2.1", [
        '地面粗糙度 <b>' + esc(p.roughness) + ' 类</b>，计算高度 <code>z = ' + fx(mi.zUse, 1) + ' m</code> → <code>μz = ' + fx(mi.coef, 3) + '×(z/10)^' + fx(mi.exp, 2) + '</code> = <b>' + fx(ld.muz, 3) + '</b>',
        '正风压：<code>wk+ = βgz·μs+·μz·w₀</code> = ' + fx(ld.betaZ, 2) + '×' + fx(ld.musPos, 2) + '×' + fx(ld.muz, 3) + '×' + fx(ld.w0, 2) + ' = <b>' + fx(ld.wPosK, 3) + ' kN/m²</b>（线荷载 <code>' + fx(ld.wPosLine, 3) + ' kN/m</code>）',
        '负风吸：<code>wk- = βgz·μs-·μz·w₀</code> = ' + fx(ld.betaZ, 2) + '×(' + fx(ld.musNeg, 2) + ')×' + fx(ld.muz, 3) + '×' + fx(ld.w0, 2) + ' = <b>' + fx(ld.wNegK, 3) + ' kN/m²</b>（线荷载 <code>' + fx(ld.wNegLine, 3) + ' kN/m</code>）'
      ]) +
      eqStep("3. 线荷载标准值与设计组合分解", "GB 50009 / GB 55001", [
        '永久线荷载：<code>g = gk·B + sw</code> = ' + fx(ld.gkArea, 2) + '×' + fx(g.spacing, 2) + ' + ' + fx(ld.sw, 4) + ' = <b>' + fx(ld.gLine, 4) + ' kN/m</b>',
        '屋面可变线荷载：<code>q = [max(qk, sk) + dk]·B</code> = [max(' + fx(ld.qkArea, 2) + ', ' + fx(ld.skArea, 2) + ') + ' + fx(ld.dk, 2) + ']×' + fx(g.spacing, 2) + ' = <b>' + fx(ld.qLine, 4) + ' kN/m</b>',
        '组合① 下压设计值：<code>qd = γG·g + γQ·q</code> = ' + fx(ld.gG, 2) + '×' + fx(ld.gLine, 3) + ' + ' + fx(ld.gQ, 2) + '×' + fx(ld.qLine, 3) + ' = <b>' + fx(ld.qDownD, 3) + ' kN/m</b> → 垂直屋面 <code>qd,y = qd·cosα = <b>' + fx(ld.qDownY, 3) + ' kN/m</b></code>，顺坡 <code>qd,x = qd·sinα = <b>' + fx(ld.qDownX, 3) + ' kN/m</b></code>',
        '组合② 风吸净向上设计值（有利恒载取 1.0）：<code>q吸 = 1.0·g·cosα + γW·w-</code> = ' + fx(ld.gLine * g.cosA, 3) + ' + ' + fx(ld.gW, 2) + '×(' + fx(ld.wNegLine, 3) + ') = ' + fx(ld.qUpNetD, 3) + ' kN/m → 净向上 <b><code>q上 = ' + fx(ld.qUpY, 3) + ' kN/m</code></b>',
        '组合③ 施工/检修集中荷载（不与雪/积灰同组合）：<code>Pk = ' + fx(ld.Pk, 2) + ' kN</code>（设计值 <code>γQ·Pk·cosα = ' + fx(ld.gQ * ld.Pk * g.cosA, 2) + ' kN</code>）',
        '组合④ 标准组合（挠度用）：下压 <code>qk,y = (g+q)·cosα = ' + fx(ld.qDownK * g.cosA, 3) + ' kN/m</code>；风吸净向上 <code>qk,上 = ' + fx(Math.max(0, -ld.qUpNetK), 3) + ' kN/m</code>'
      ]) + '</div></div>');

    // 三、连续多跨变刚度内力分析表
    var spanRows = f.solDown.spanStats.map(function (spS, i) {
      var spU = f.solUp.spanStats[i];
      var dfD = f.solDeflD.spanStats[i];
      var vSpD = dfD ? (dfD.dUnit * 1e12 / (E * s.Ix)) : 0;
      return '<tr><td>第' + spS.no + '跨</td><td>' + fx(spS.L, 2) + '</td><td><b>' + fx(spS.mPos, 2) + '</b></td><td>' + fx(spS.mLapEnd, 2) + '</td><td>' + fx(spU ? spU.mPos : 0, 2) + '</td><td>' + fx(spS.vMax, 2) + '</td><td>' + fx(vSpD, 2) + '</td></tr>';
    }).join("");
    var supRows = f.solDown.supStats.map(function (suS, i) {
      var suU = f.solUp.supStats[i];
      return '<tr><td>支座' + suS.no + '</td><td>' + fx(suS.x, 2) + '</td><td>' + (suS.isInterior ? (fx(suS.lapL, 2) + '+' + fx(suS.lapR, 2)) : "—") + '</td><td><b>' + fx(suS.M, 2) + '</b></td><td>' + fx(suU ? suU.M : 0, 2) + '</td><td>' + fx(suS.R, 2) + '</td></tr>';
    }).join("");

    h.push('<div class="tbx-sec" id="sec-force"><h3>三、内力分析明细（矩阵位移法 · 变刚度搭接区）</h3>' +
      '<div class="tbx-note" style="margin-bottom:4px">各跨控制内力与挠度（单位：m / kN / kN·m / mm；正弯矩为下翼缘受拉）：</div>' +
      '<div style="overflow-x:auto"><table class="tbx-tbl"><thead><tr><th>跨号</th><th>跨长 L</th><th>下压单檩 M+</th><th>搭接端 M-</th><th>风吸单檩 M吸</th><th>跨内最大 V</th><th>下压挠度 v</th></tr></thead><tbody>' + spanRows + '</tbody></table></div>' +
      '<div class="tbx-note" style="margin:6px 0 4px">各支座位置、搭接长度、支座弯矩（调幅前）与竖向反力：</div>' +
      '<div style="overflow-x:auto"><table class="tbx-tbl"><thead><tr><th>支座号</th><th>坐标 x</th><th>左+右搭接</th><th>下压支座 M</th><th>风吸支座 M</th><th>竖向反力 R</th></tr></thead><tbody>' + supRows + '</tbody></table></div>' +
      '<div class="tbx-formula-box" style="margin-top:6px">' +
      eqStep("顺坡弱轴弯矩与检修集中荷载工况", "GB 50009 §5.3.1", [
        '弱轴弯矩系数 <code>cMy = ' + fx(ld.cMy, 3) + '</code>（' + (g.nTie === 0 ? "无拉条简支 1/8" : "设拉条连续约 1/10") + '）：<code>My,下 = cMy·qd,x·Ly²</code> = ' + fx(ld.cMy, 3) + '×' + fx(ld.qDownX, 3) + '×' + fx(g.Ly, 3) + '² = <b>' + fx(f.MyDown, 3) + ' kN·m</b>；<code>My,吸</code> = <b>' + fx(f.MyUp, 3) + ' kN·m</b>',
        '支座弯矩调幅：<code>Mx,sup,d = ' + fx(f.MxSupDownRaw, 2) + '×' + fx(r.momentRedist, 2) + ' = <b>' + fx(f.MxNeg, 2) + ' kN·m</b></code>；风吸 <code>Mx,sup,up = ' + fx(f.MxSupUpRaw, 2) + '×' + fx(r.momentRedist, 2) + ' = <b>' + fx(f.MxSupUp, 2) + ' kN·m</b></code>',
        '检修集中荷载工况：<code>Mx,maint = ' + fx(ld.cMaintG, 3) + '·(γG·g·cosα)·Lmax² + ' + fx(ld.cMaintP, 2) + '·(γQ·Pk·cosα)·Lmax</code> = <b>' + fx(f.MxMaint, 2) + ' kN·m</b>；<code>My,maint = <b>' + fx(f.MyMaint, 3) + ' kN·m</b></code>',
        '控制剪力：<code>Vmax = max(V下=' + fx(f.VyDown, 2) + ', V吸=' + fx(f.VyUp, 2) + ', V检=' + fx(f.VyMaint, 2) + ') = <b>' + fx(f.VyMax, 2) + ' kN</b></code>'
      ]) + '</div></div>');

    // 四、截面强度验算（逐项公式与数值代入）
    h.push('<div class="tbx-sec" id="sec-str"><h3>四、截面强度与腹板抗剪验算（净有效截面）</h3><div class="tbx-formula-box">' +
      eqStep("1. 单檩控制区正应力（下压组合①）", p.code + " / GB 50018 §5.2.1", [
        '公式：<code>σ = Mx·10⁶/Wex,net + My·10⁶/Wey,net ≤ f</code>',
        '代入 = (' + fx(f.MxSingleDownRaw, 2) + '×10⁶)/' + fx(r.WexNet, 0) + ' + (' + fx(f.MyDown, 3) + '×10⁶)/' + fx(r.WeyNet, 0) + ' = ' + fx(f.MxSingleDownRaw * 1e6 / r.WexNet, 1) + ' + ' + fx(f.MyDown * 1e6 / r.WeyNet, 1) + ' = <b>' + fx(st.sigSingleDown, 1) + ' MPa</b> (η=' + fx(st.etaStrSingleD, 3) + ') ' + badge(st.etaStrSingleD <= 1 + 1e-6)
      ]) +
      (g.isCont ? eqStep("2. " + (g.hasAnyLap ? "搭接双檩支座区" : "连续支座") + "正应力（下压组合①）", "PKPM 双檩刚度折减", [
        '计算模量：<code>Wex,sup = ' + fx(r.WexNet, 0) + '×' + fx(r.lapWexFactor, 2) + ' = ' + fx(r.WexNet * r.lapWexFactor, 0) + ' mm³</code>',
        '代入 = (' + fx(f.MxNeg, 2) + '×10⁶)/' + fx(r.WexNet * r.lapWexFactor, 0) + ' + (' + fx(f.MyDown, 3) + '×10⁶)/' + fx(r.WeyNet * r.lapWexFactor, 0) + ' = <b>' + fx(st.sigSupDown, 1) + ' MPa</b> (η=' + fx(st.etaStrSupD, 3) + ') ' + badge(st.etaStrSupD <= 1 + 1e-6)
      ]) : '') +
      eqStep((g.isCont ? "3" : "2") + ". 施工/检修集中荷载工况正应力（组合③）", "GB 50009 §5.3.1", [
        '代入 = (' + fx(f.MxMaint, 2) + '×10⁶)/' + fx(r.WexNet, 0) + ' + (' + fx(f.MyMaint, 3) + '×10⁶)/' + fx(r.WeyNet, 0) + ' = <b>' + fx(st.sigMaint, 1) + ' MPa</b> (η=' + fx(st.etaStrMaint, 3) + ') ' + badge(st.etaStrMaint <= 1 + 1e-6)
      ]) +
      eqStep((g.isCont ? "4" : "3") + ". 风吸力工况正应力（组合②，单檩" + (g.isCont ? " / 支座" : "") + "）", p.code, [
        '单檩：(' + fx(f.MxUp, 2) + '×10⁶)/' + fx(r.WexNet, 0) + ' + (' + fx(f.MyUp, 3) + '×10⁶)/' + fx(r.WeyNet, 0) + ' = <b>' + fx(st.sigSingleUp, 1) + ' MPa</b> (η=' + fx(st.etaStrSingleU, 3) + ') ' + badge(st.etaStrSingleU <= 1 + 1e-6),
        g.isCont ? ('支座：(' + fx(f.MxSupUp, 2) + '×10⁶)/' + fx(r.WexNet * r.lapWexFactor, 0) + ' + (' + fx(f.MyUp, 3) + '×10⁶)/' + fx(r.WeyNet * r.lapWexFactor, 0) + ' = <b>' + fx(st.sigSupUp, 1) + ' MPa</b> (η=' + fx(st.etaStrSupU, 3) + ') ' + badge(st.etaStrSupU <= 1 + 1e-6)) : ''
      ]) +
      eqStep((g.isCont ? "5" : "4") + ". 腹板抗剪强度验算", p.code, [
        '有效受剪面积：<code>Aw,eff = H·tw·' + (g.hasAnyLap ? "1.50(搭接折算)" : "1.00") + ' = ' + s.H + '×' + s.tw + '×' + (g.hasAnyLap ? "1.5" : "1.0") + ' = ' + fx(r.shearAreaEff, 1) + ' mm²</code>',
        '<code>τ = Vmax·10³ / Aw,eff</code> = ' + fx(f.VyMax, 2) + '×10³ / ' + fx(r.shearAreaEff, 1) + ' = <b>' + fx(st.tau, 2) + ' MPa</b> ' + (st.shearOk ? "≤" : "＞") + ' <code>fv = ' + r.fv + ' MPa</code> (η=' + fx(st.etaShear, 3) + ') ' + badge(st.shearOk)
      ]) + '</div></div>');

    // 五、整体稳定（φb 全过程展开）
    var pTop = sb.phiBTopInfo, pBot = sb.phiBBotInfo;
    var phiBLine = function (info, lbl) {
      if (info.restrained) { return lbl + '：有可靠侧向约束 / 无受压工况 → <code>φb = 1.000</code>'; }
      return lbl + '：<code>ly = ' + fx(info.lyMm, 0) + ' mm</code>，<code>λy = ly/iy = ' + fx(info.lyMm, 0) + '/' + fx(info.iy, 2) + ' = ' + fx(info.lamY, 2) + '</code>；<code>φ0 = ' + fx(info.betaB, 2) + '×(4320/λy²)×(A·H/Wx)×√[1+(λy·t/(4.4H))²]×(235/fy) = ' + fx(info.phi0, 3) + '</code> → ' + (info.adjusted ? ('<code>φb = 1.07 - 0.282/' + fx(info.phi0, 3) + ' = <b>' + fx(info.phiB, 3) + '</b></code>') : ('<code>φb = <b>' + fx(info.phiB, 3) + '</b></code>'));
    };
    h.push('<div class="tbx-sec" id="sec-stab"><h3>五、整体稳定验算（侧扭屈曲 φb 逐参展开）</h3><div class="tbx-formula-box">' +
      eqStep("1. 下压工况（上翼缘受压）", p.code + " / GB 50017 附录C", [
        p.topRestrained ? '屋面板蒙皮可靠约束上翼缘侧向失稳 → <code>φb,上 = 1.000</code>' : phiBLine(pTop, "上翼缘 φb,上"),
        '公式：<code>η = Mx·10⁶/(φb·Wx·f) + My·10⁶/(Wy·f)</code> = (' + fx(f.MxDown, 2) + '×10⁶)/(' + fx(sb.phiBTop, 3) + '×' + fx(s.Wx, 0) + '×' + fx(r.f, 1) + ') + (' + fx(f.MyDown, 3) + '×10⁶)/(' + fx(s.Wy, 0) + '×' + fx(r.f, 1) + ') = <b>' + fx(sb.etaStabTop, 3) + '</b> ' + badge(sb.etaStabTop <= 1 + 1e-6)
      ]) +
      eqStep("2. 风吸工况（下翼缘受压）", "GB 51022-2015 §9.1.4", [
        ld.qUpY <= 1e-3 ? '当前无净向上风吸力（<code>q上 = 0</code>），不控制。' : phiBLine(pBot, "下翼缘 φb,下（" + (p.botTieRestraint ? "考虑拉条与撑杆 0.7Ly" : "按全跨 Lmax") + "）"),
        ld.qUpY <= 1e-3 ? '' : ('公式代入：(' + fx(f.MxUp, 2) + '×10⁶)/(' + fx(sb.phiBBot, 3) + '×' + fx(s.Wx, 0) + '×' + fx(r.f, 1) + ') + (' + fx(f.MyUp, 3) + '×10⁶)/(' + fx(s.Wy, 0) + '×' + fx(r.f, 1) + ') = <b>' + fx(sb.etaStabUp, 3) + '</b> ' + badge(sb.etaStabUp <= 1 + 1e-6))
      ]) + '</div></div>');

    // 六、构造与局部稳定核查
    h.push('<div class="tbx-sec" id="sec-detail"><h3>六、构造要求与搭接连续性核查</h3><div class="tbx-formula-box">' +
      eqStep("卷边构造与搭接比例核查", "GB 50018 §9.1.4 / PKPM 建议", [
        s.isCold ? ('冷弯卷边比：<code>c / B = ' + s.c + ' / ' + s.B + ' = <b>' + fx(g.lipRatio, 3) + '</b></code>（建议 ≥ 0.20） ' + (g.lipOk ? badge(true, "合理") : '<span class="tbx-badge warn">▲ 偏小</span>')) : '热轧/焊接截面，无需冷弯卷边比校验。',
        g.isCont && g.hasAnyLap ? ('最小单侧搭接比例：<code>min(lL/L, lR/L) = <b>' + fx(g.lapMinRatio * 100, 1) + '%</b></code>（PKPM 连续性建议 ≥ 10.0%） ' + (g.lapDetailOk ? badge(true, "合理") : '<span class="tbx-badge warn">▲ 偏短</span>')) : '非搭接连续布置，无需单侧搭接比校验。'
      ]) + '</div></div>');

    // 七、挠度验算
    h.push('<div class="tbx-sec" id="sec-defl"><h3>七、正常使用极限状态 — 挠度验算</h3><div class="tbx-formula-box">' +
      eqStep("垂直屋面方向挠度（标准组合，矩阵位移法精确解）", p.code + " 表3.3.1 / 附录B", [
        '容许挠度：<code>[v] = Lmax / ' + df.denom + ' = ' + fx(g.L * 1000, 0) + ' / ' + df.denom + ' = <b>' + fx(df.vAllow, 2) + ' mm</b></code>',
        '下压标准组合：<code>v下 = v_unit·10¹² / (E·Ix)</code> = ' + fx(f.solDeflD.maxDeflUnit * 1e6, 4) + '×10⁶ / (' + E + '×' + fx(s.Ix, 0) + ') = <b>' + fx(df.vDown, 2) + ' mm</b> (η=' + fx(df.vDown / df.vAllow, 3) + ') ' + badge(df.vDown <= df.vAllow + 1e-6),
        '风吸反拱标准组合：<code>v吸 = ' + fx(f.solDeflU.maxDeflUnit * 1e6, 4) + '×10⁶ / (' + E + '×' + fx(s.Ix, 0) + ') = <b>' + fx(df.vUp, 2) + ' mm</b> (η=' + fx(df.vUp / df.vAllow, 3) + ') ' + badge(df.vUp <= df.vAllow + 1e-6),
        ld.Pk > 0 ? ('检修集中荷载参考挠度（<code>g+Pk</code>）：<code>v检 ≈ <b>' + fx(df.vMaint, 2) + ' mm</b></code>（施工临时工况，通常不控常规限值）') : ''
      ]) + '</div></div>');

    // 八、总结与审图签字栏
    h.push('<div class="tbx-sec" id="sec-sum"><h3>八、全部验算结论汇总</h3>' +
      '<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">应力比</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") +
      '</tbody></table></div>');

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '">' +
      '<div class="tbx-con-head">' + (r.ok ? ("✔ 屋面檩条全部 " + r.checks.length + " 项验算通过（最大应力比 η=" + fx(maxEta, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足（最大应力比 η=" + fx(maxEta, 3) + "）")) + '</div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  /* ==================== 2. 墙面墙梁（对齐 PKPM STS 校准版 · 含多跨不等跨与审核级计算书） ==================== */
  function defaultGirtParams() {
    return {
      code: "GB51022-2015",     // 'GB51022-2015' | 'GB50018-2002'
      supportType: "simply",    // 'simply' | 'continuous'
      wallMaterial: "profile",  // profile | board | ceiling
      wallSide: "single",       // single | double
      opening: "down",          // C型钢口朝向
      L: 6.0,                   // 墙梁跨度(柱距) m
      nSpan: 3,                 // 连续跨数 2~5
      spanLengths: [6.0, 6.0, 6.0],
      autoLap: false,
      lapLefts: [0.6, 0.6],
      lapRights: [0.6, 0.6],
      spacing: 1.5,             // 竖向间距 m
      zElev: 8.0,               // 离地计算高度 m
      nTie: 1,                  // 拉条道数 0~4
      tieAction: "inner",       // inner | outer | both
      hasDiagTie: true,         // 设斜拉条与撑杆
      outerRestrained: true,    // 墙面板能阻止外翼缘侧向失稳
      innerTieRestraint: false, // 构造保证风吸力内翼缘稳定
      coldFormedEffect: false,  // 考虑冷弯效应提高强度
      netAreaRatio: 0.92,       // 净截面系数
      stiffReduce: 0.90,        // 搭接刚度折减系数
      momentRedist: 0.90,       // 支座弯矩调幅系数
      // 荷载（完全对应 PKPM 墙梁参数表）
      gk: 0.30,                 // 单侧墙板自重标准值 kN/m²
      wallWeightSupported: true,// 墙板重量由墙梁承担
      wallEccentricity: 0.20,   // 墙板重心至墙梁外皮距离 m
      extraGk: 0.0,             // 洞口边/窗台附加竖向线荷载 kN/m
      w0: 0.45,                 // 基本风压 kN/m²
      roughness: "B",           // 地面粗糙度 A/B/C/D
      musPos: 0.8,              // 外迎风正压体型系数
      musNeg: -1.0,             // 背风/侧风吸力体型系数
      musPosEdge: 0.8, musNegEdge: -1.0, // 边跨区风荷载系数
      musPosInner: 0.8, musNegInner: -1.0, // 中间跨区风荷载系数
      betaZ: 1.5,               // 门规风压调整系数 β
      gammaG: 1.3, gammaW: 1.5,
      deflDenomH: 150,          // 水平挠度限值 L/150 (压型板) ~ L/200 (夹芯板/砌体)
      deflDenomV: 250,          // 竖向挠度限值 Ly/250
      // 截面与材料
      secType: "c_cold",
      grade: "Q235",
      H: 200, B: 70, c: 20, t: 2.5, tw: 6, tf: 9,
      lipAngle: 90
    };
  }

  function calcGirt(raw) {
    var p = Object.assign(defaultGirtParams(), raw || {});
    var sec = calcThinSection(p.secType, p);
    var mat = STEEL_MAT[p.grade] || STEEL_MAT.Q235;
    var fBase = p.code === "GB50018-2002" ? mat.f : (sec.isCold ? mat.f : mat.f17);
    var fv = p.code === "GB50018-2002" ? mat.fv : (sec.isCold ? mat.fv : mat.fv17);
    var coldFactor = (sec.isCold && p.coldFormedEffect) ? 1.08 : 1.0;
    var f = fBase * coldFactor;
    var netRatio = clamp(num(p.netAreaRatio, 0.92), 0.75, 1.0);
    var stiffReduce = clamp(num(p.stiffReduce, 0.90), 0.65, 1.0);
    var momentRedist = clamp(num(p.momentRedist, 0.90), 0.80, 1.0);

    var isCont = p.supportType === "continuous";
    var nSpan = isCont ? clamp(Math.round(num(p.nSpan, 3)), 2, 5) : 1;
    var baseL = Math.max(1.5, num(p.L, 6.0));
    var spanLengths = [];
    if (isCont) {
      var rawSp = Array.isArray(p.spanLengths) ? p.spanLengths : [];
      for (var si = 0; si < nSpan; si++) { spanLengths.push(clamp(num(rawSp[si], baseL), 1.5, 18.0)); }
    } else { spanLengths = [baseL]; }
    var L = Math.max.apply(null, spanLengths);
    var nIntSup = Math.max(0, nSpan - 1);
    var lapLefts = [], lapRights = [];
    var rawLL = Array.isArray(p.lapLefts) ? p.lapLefts : [];
    var rawLR = Array.isArray(p.lapRights) ? p.lapRights : [];
    for (var li = 0; li < nIntSup; li++) {
      if (p.autoLap) {
        lapLefts.push(Number((Math.ceil(spanLengths[li] * 0.12 / 0.05) * 0.05).toFixed(2)));
        lapRights.push(Number((Math.ceil(spanLengths[li + 1] * 0.12 / 0.05) * 0.05).toFixed(2)));
      } else {
        lapLefts.push(clamp(num(rawLL[li], 0.6), 0, spanLengths[li] * 0.35));
        lapRights.push(clamp(num(rawLR[li], 0.6), 0, spanLengths[li + 1] * 0.35));
      }
    }
    var hasAnyLap = lapLefts.some(function (v) { return v > 0.05; }) || lapRights.some(function (v) { return v > 0.05; });
    var lapWexFactor = hasAnyLap ? (2.0 * stiffReduce) : 1.0;

    var sp = Math.max(0.5, num(p.spacing, 1.5));
    var nTie = clamp(Math.round(num(p.nTie, 1)), 0, 4);
    var Ly = L / (nTie + 1);

    var sw = 78.5 * sec.A * 1e-6;
    var wallWeightSupported = p.wallWeightSupported !== false;
    var wallSideFactor = p.wallSide === "double" ? 2 : 1;
    var gkArea = num(p.gk, 0.30), extraGk = Math.max(0, num(p.extraGk, 0));
    var gLineK = (wallWeightSupported ? gkArea * wallSideFactor * sp : 0) + extraGk + sw; // 竖向线荷载（弱轴 y-y）
    var muzInfo = windMuZInfo(p.roughness, num(p.zElev, 8.0));
    var muz = muzInfo.val;
    var w0 = num(p.w0, 0.45), betaZ = num(p.betaZ, 1.5);
    var musPosEdge = Math.max(0, num(p.musPosEdge, num(p.musPos, 0.8)));
    var musPosInner = Math.max(0, num(p.musPosInner, num(p.musPos, 0.8)));
    var musNegEdge = Math.min(0, num(p.musNegEdge, num(p.musNeg, -1.0)));
    var musNegInner = Math.min(0, num(p.musNegInner, num(p.musNeg, -1.0)));
    // 边跨区和中间跨区分别录入体型系数，取各方向控制值包络连续墙梁。
    var musPos = Math.max(musPosEdge, musPosInner), musNeg = Math.min(musNegEdge, musNegInner);
    var wPosK = betaZ * musPos * muz * w0;
    var wNegK = betaZ * musNeg * muz * w0;
    var wPosLine = wPosK * sp;             // 水平正压（外翼缘受压）
    var wNegLine = Math.abs(wNegK) * sp;   // 水平吸力（内翼缘受压）
    var gG = num(p.gammaG, 1.3), gW = num(p.gammaW, 1.5);

    // 精确矩阵位移法求解水平风荷载（强轴）
    var qPosBySpan = spanLengths.map(function (_len, idx) {
      return gW * betaZ * (idx === 0 || idx === spanLengths.length - 1 ? musPosEdge : musPosInner) * muz * w0 * sp;
    });
    var qNegBySpan = spanLengths.map(function (_len, idx) {
      return gW * Math.abs(betaZ * (idx === 0 || idx === spanLengths.length - 1 ? musNegEdge : musNegInner) * muz * w0 * sp);
    });
    var solPos = solveMultiSpanPurlin(spanLengths, lapLefts, lapRights, 0, 0, qPosBySpan, stiffReduce);
    var solNeg = solveMultiSpanPurlin(spanLengths, lapLefts, lapRights, 0, 0, qNegBySpan, stiffReduce);
    var solDeflH = solveMultiSpanPurlin(spanLengths, lapLefts, lapRights, 0, 0, Math.max(wPosLine, wNegLine), stiffReduce);

    // 按 PKPM 计算说明对连续支座弯矩调幅，并将释放的支座弯矩按均布荷载梁的平衡关系
    // 回分配到相邻跨的跨中正弯矩；同步更新剪力、支座反力、搭接端弯矩与带 isDouble 标记的弯矩线。
    function redistributeSupportMoments(sol, q, factor) {
      if (factor >= 0.999999 || !sol || !sol.supStats || sol.supStats.length < 3) { return; }
      sol.supStats.forEach(function (sup, idx) {
        if (idx > 0 && idx < sol.supStats.length - 1) { sup.M *= factor; }
        sup.R = 0;
      });
      var lapZones = sol.lapZones || [];
      function inLapZone(x) {
        for (var zi = 0; zi < lapZones.length; zi++) {
          if (x > lapZones[zi].x0 + 1e-4 && x < lapZones[zi].x1 - 1e-4) { return true; }
        }
        return false;
      }
      sol.maxMSup = 0;
      sol.maxMSingle = 0;
      sol.maxV = 0;
      var revisedPts = [];
      sol.spanStats.forEach(function (span, idx) {
        var ml = sol.supStats[idx].M, mr = sol.supStats[idx + 1].M, Ls = span.L;
        var qHere = Array.isArray(q) ? num(q[idx], 0) : q;
        var qAbs = Math.abs(qHere), signQ = qHere >= 0 ? 1 : -1;
        // 平衡方程：M(x) = q·x·(L-x)/2 + ml·(1-x/L) + mr·(x/L)；V(x) = q·(L/2-x) + (mr-ml)/L
        var xPeak = qAbs > 1e-10 ? Ls * 0.5 + (mr - ml) / (qAbs * Ls) : Ls * 0.5;
        xPeak = clamp(xPeak, 0, Ls);
        var mAt = function (xx) { return qAbs * xx * (Ls - xx) / 2 + ml * (1 - xx / Ls) + mr * xx / Ls; };
        var vAt = function (xx) { return qAbs * (Ls * 0.5 - xx) + (mr - ml) / Ls; };
        var mPeak = mAt(xPeak);
        var vLeft = vAt(0), vRight = vAt(Ls);
        var vSpanMax = Math.max(Math.abs(vLeft), Math.abs(vRight));
        sol.supStats[idx].R += vLeft;
        sol.supStats[idx + 1].R -= vRight;

        // 采样点包含均分点与真实极值点 xPeak，保留 isDouble 与 V
        var lo = span.x0, points = 12, xs = [];
        for (var j = 0; j <= points; j++) { xs.push(Ls * j / points); }
        xs.push(xPeak);
        xs.sort(function (a, b) { return a - b; });
        for (var k = 0; k < xs.length; k++) {
          if (k > 0 && Math.abs(xs[k] - xs[k - 1]) < 1e-4) { continue; }
          var xx = xs[k];
          revisedPts.push({ x: lo + xx, M: mAt(xx) * signQ, isDouble: inLapZone(lo + xx), v: 0, V: vAt(xx) * signQ });
        }

        // 搭接端部（单檩与双檩交界截面）真实弯矩
        var xLapL = (idx > 0 && lapRights[idx - 1] > 0) ? lapRights[idx - 1] : 0;
        var xLapR = (idx < sol.spanStats.length - 1 && lapLefts[idx] > 0) ? (Ls - lapLefts[idx]) : Ls;
        var mLapEnd = 0;
        if (xLapL > 0.01) { mLapEnd = Math.min(mLapEnd, mAt(xLapL)); }
        if (xLapR < Ls - 0.01) { mLapEnd = Math.min(mLapEnd, mAt(xLapR)); }
        if (xLapL <= 0.01 && xLapR >= Ls - 0.01) { mLapEnd = Math.min(ml, mr); }

        span.mPos = Math.max(0, mPeak);
        span.mLapEnd = mLapEnd;
        span.vMax = vSpanMax;
        sol.maxMSingle = Math.max(sol.maxMSingle, Math.max(0, mPeak));
        sol.maxV = Math.max(sol.maxV, vSpanMax);
        if (idx > 0) { sol.maxMSup = Math.max(sol.maxMSup, Math.abs(ml)); }
      });
      sol.mPts = revisedPts;
    }
    redistributeSupportMoments(solPos, qPosBySpan, momentRedist);
    redistributeSupportMoments(solNeg, qNegBySpan, momentRedist);

    var MxPos = solPos.maxMSingle, MxSupPos = solPos.maxMSup;
    var MxNeg = solNeg.maxMSingle, MxSupNeg = solNeg.maxMSup;
    var MxCtrl = Math.max(MxPos, MxNeg);
    var cMy = nTie === 0 ? 0.125 : 0.10;
    var tieAction = p.tieAction || "inner";
    // PKPM 的拉条可只约束内翼缘、外翼缘或双翼缘。强度弯曲分担随支撑道数取跨长，
    // 整体稳定验算按拉条实际约束的翼缘选用侧向计算长度。
    var MyVert = cMy * gG * gLineK * Ly * Ly;
    var VyMax = Math.max(solPos.maxV, solNeg.maxV);
    var VxMax = (nTie === 0 ? 0.50 : 0.60) * gG * gLineK * Ly;

    // 1. 双向弯曲净有效截面强度（单檩 + 连续搭接双檩）
    var WexNet = sec.Wex * netRatio, WeyNet = sec.Wey * netRatio;
    var sigPos = MxPos * 1e6 / WexNet + MyVert * 1e6 / WeyNet;
    var sigNeg = MxNeg * 1e6 / WexNet + MyVert * 1e6 / WeyNet;
    var sigSup = Math.max(MxSupPos, MxSupNeg) * 1e6 / (WexNet * lapWexFactor) + MyVert * 1e6 / (WeyNet * lapWexFactor);
    var sigMax = Math.max(sigPos, sigNeg, sigSup);
    var etaStr = sigMax / f;
    var strOk = etaStr <= 1.0 + 1e-6;

    // 2. 抗剪
    var shearAreaEff = sec.H * sec.tw * (hasAnyLap ? 1.5 : 1.0);
    var tau = VyMax * 1e3 / shearAreaEff;
    var etaShear = tau / fv;
    var shearOk = etaShear <= 1.0 + 1e-6;

    // 3. 整体稳定（外迎风压外翼缘 / 内吸风压内翼缘）
    var wallBoardRestrainsOuter = p.outerRestrained !== false;
    var tieRestraintsOuter = (tieAction === "outer" || tieAction === "both") && nTie > 0;
    var tieRestraintsInner = ((tieAction === "inner" || tieAction === "both") && nTie > 0) || p.innerTieRestraint === true;
    var outerRestraintNote = wallBoardRestrainsOuter
      ? "外墙面板与自攻钉蒙皮约束外翼缘，阻止侧移"
      : (tieRestraintsOuter ? "外翼缘由拉条约束（无蒙皮约束，取分段跨度 Ly）" : "外翼缘无蒙皮与拉条约束（取整跨 L）");
    var innerRestraintNote = wNegLine <= 1e-3
      ? "无风吸工况"
      : (p.innerTieRestraint === true
          ? "构造保证风吸力下内翼缘稳定（取分段长度 Ly）"
          : (tieRestraintsInner ? "拉条约束内翼缘（取分段长度 Ly）" : "内翼缘无侧向约束（取整跨 L）"));
    var lyOut = wallBoardRestrainsOuter ? 0 : (tieRestraintsOuter ? (Ly * 1000) : (L * 1000));
    var phiBOutInfo = calcPhiBDetail(lyOut, sec.H, sec.B, sec.tf, mat.fy, sec);
    var phiBOut = phiBOutInfo.phiB;
    var etaStabOut = (MxPos * 1e6 / (phiBOut * sec.Wx) + MyVert * 1e6 / sec.Wy) / f;
    var lyIn = tieRestraintsInner ? (Ly * 1000) : (L * 1000);
    var phiBInInfo = wNegLine <= 1e-3
      ? { phiB: 1.0, restrained: true, lyMm: 0, iy: sec.iy, lamY: 0, betaB: 1.07, ratio: 0, phi0: 1.0, adjusted: false }
      : calcPhiBDetail(lyIn, sec.H, sec.B, sec.tf, mat.fy, sec);
    var phiBIn = phiBInInfo.phiB;
    var etaStabIn = wNegLine <= 1e-3 ? 0 : ((MxNeg * 1e6 / (phiBIn * sec.Wx) + MyVert * 1e6 / sec.Wy) / f);
    var etaStab = Math.max(etaStabOut, etaStabIn);
    var stabOk = etaStab <= 1.0 + 1e-6;

    // 4. 双向挠度（水平风强轴矩阵位移法 + 竖向重力弱轴）
    var dDenH = Math.max(100, num(p.deflDenomH, 150));
    var dDenV = Math.max(100, num(p.deflDenomV, 250));
    var vAllowH = L * 1000 / dDenH;
    var vAllowV = Ly * 1000 / dDenV;
    var vH = solDeflH.maxDeflUnit * 1e12 / (E * sec.Ix);
    var vV = (nTie === 0 ? 1.0 : 0.65) * (5 * gLineK * Math.pow(Ly * 1000, 4)) / (384 * E * sec.Iy);
    var deflOk = (vH <= vAllowH + 1e-6) && (vV <= vAllowV + 1e-6);

    var checks = [
      { id: "str-p",   name: "单檩正应力（迎风正压）",   val: fx(sigPos, 1) + " MPa", lim: fx(f, 1) + " MPa", ratio: sigPos / f, ok: sigPos <= f + 1e-6 },
      { id: "str-n",   name: "单檩正应力（背风吸力）",   val: fx(sigNeg, 1) + " MPa", lim: fx(f, 1) + " MPa", ratio: sigNeg / f, ok: sigNeg <= f + 1e-6 }
    ];
    if (isCont) {
      checks.push({ id: "str-sup", name: hasAnyLap ? "搭接双檩支座应力" : "连续支座正应力", val: fx(sigSup, 1) + " MPa", lim: fx(f, 1) + " MPa", ratio: sigSup / f, ok: sigSup <= f + 1e-6 });
    }
    checks.push(
      { id: "shear",   name: "腹板抗剪强度",             val: fx(tau, 1) + " MPa",    lim: fx(fv, 1) + " MPa", ratio: etaShear, ok: shearOk },
      { id: "stab-o",  name: "整体稳定（外翼缘风压）",   val: "η=" + fx(etaStabOut, 3), lim: "≤1.000", ratio: etaStabOut, ok: etaStabOut <= 1 + 1e-6 },
      { id: "stab-i",  name: "整体稳定（内翼缘风吸）",   val: "η=" + fx(etaStabIn, 3),  lim: "≤1.000", ratio: etaStabIn,  ok: etaStabIn <= 1 + 1e-6 },
      { id: "defl-h",  name: "水平风挠度（强轴）",       val: fx(vH, 2) + " mm",      lim: fx(vAllowH, 1) + " mm (L/" + dDenH + ")", ratio: vH / vAllowH, ok: vH <= vAllowH + 1e-6 },
      { id: "defl-v",  name: "竖向自重挠度（弱轴）",     val: fx(vV, 2) + " mm",      lim: fx(vAllowV, 1) + " mm (Ly/" + dDenV + ")", ratio: vV / vAllowV, ok: vV <= vAllowV + 1e-6 }
    );
    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!strOk) { advices.push("墙梁双向弯曲应力超限（η=" + fx(etaStr, 2) + "），建议加大截面或增设拉条降低竖向弯矩。"); }
    if (p.wallSide === "single" && wallWeightSupported && num(p.wallEccentricity, 0.20) > 1e-4 && isCont) {
      advices.push("单侧墙板自重存在偏心。PKPM 连续墙梁不计算弯扭双力矩，请按 GB 50018-2002 第8.3.1条采取防扭构造措施；偏距参数已记录，未计入本次内力。");
    }
    if (!stabOk) { advices.push("风吸力下内翼缘稳定不足（η=" + fx(etaStab, 2) + "），建议增加拉条/斜拉条撑杆。"); }
    if (!deflOk) { advices.push("挠度超限（水平 " + fx(vH, 1) + "/" + fx(vAllowH, 0) + "，竖向 " + fx(vV, 1) + "/" + fx(vAllowV, 0) + "），请加大截面高度或增加拉条。"); }
    if (advices.length === 0) { advices.push("墙梁强度、整体稳定与双向挠度均满足 " + p.code + " 要求。"); }

    return {
      memberType: "girt",
      params: p, sec: sec, mat: mat, f: f, fBase: fBase, coldFactor: coldFactor, fv: fv,
      netRatio: netRatio, stiffReduce: stiffReduce, momentRedist: momentRedist,
      WexNet: WexNet, WeyNet: WeyNet, lapWexFactor: lapWexFactor, shearAreaEff: shearAreaEff,
      geom: { L: L, nSpan: nSpan, spanLengths: spanLengths, lapLefts: lapLefts, lapRights: lapRights, spacing: sp, Ly: Ly, nTie: nTie, tieAction: tieAction, opening: p.opening || "down", wallMaterial: p.wallMaterial || "profile", wallSide: p.wallSide || "single", wallEccentricity: num(p.wallEccentricity, 0), isCont: isCont, hasAnyLap: hasAnyLap, zElev: num(p.zElev, 8.0) },
      loads: { sw: sw, gkArea: gkArea, extraGk: extraGk, wallWeightSupported: wallWeightSupported, wallSideFactor: wallSideFactor, gLineK: gLineK, muz: muz, muzInfo: muzInfo, w0: w0, betaZ: betaZ, musPos: musPos, musNeg: musNeg, musPosEdge: musPosEdge, musPosInner: musPosInner, musNegEdge: musNegEdge, musNegInner: musNegInner, wPosK: wPosK, wNegK: wNegK, wPosLine: wPosLine, wNegLine: wNegLine, gG: gG, gW: gW, cMy: cMy },
      forces: { MxPos: MxPos, MxSupPos: MxSupPos, MxNeg: MxNeg, MxSupNeg: MxSupNeg, MxCtrl: MxCtrl, MyVert: MyVert, VyMax: VyMax, VxMax: VxMax, solPos: solPos, solNeg: solNeg, solDeflH: solDeflH },
      strength: { sigPos: sigPos, sigNeg: sigNeg, sigSup: sigSup, sigMax: sigMax, etaStr: etaStr, tau: tau, etaShear: etaShear, strOk: strOk, shearOk: shearOk },
      stability: { phiBOut: phiBOut, phiBIn: phiBIn, phiBOutInfo: phiBOutInfo, phiBInInfo: phiBInInfo, outerRestraintNote: outerRestraintNote, innerRestraintNote: innerRestraintNote, etaStabOut: etaStabOut, etaStabIn: etaStabIn, etaStab: etaStab, ok: stabOk },
      defl: { vH: vH, vV: vV, vAllowH: vAllowH, vAllowV: vAllowV, dDenH: dDenH, dDenV: dDenV, ok: deflOk },
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  function renderGirtSVG(res, pal, viewMode) {
    var g = res.geom, s = res.sec, ld = res.loads, p = res.params;
    var isLight = pal.bg === "#f7f9fe";
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var loadC = pal.load || "#fb923c", rebarC = pal.rebarMain || "#f87171";
    var okC = pal.ok || "#4ade80", failC = pal.fail || "#f87171";
    var mutedC = pal.muted || pal.dim || "#9aa8cf", gridC = pal.grid || "rgba(128,140,170,0.35)";
    var mFillC = pal.momentFill || "rgba(229,181,103,0.18)";
    var pillBg = isLight ? "rgba(255,255,255,0.92)" : "rgba(24,29,44,0.88)";
    var maxEta = Math.max.apply(null, res.checks.map(function (ck) { return ck.ratio || 0; }));

    // ==================== 左图：多跨墙梁、柱支座、搭接区、拉条与真实 Mx 弯矩图 ====================
    var W1 = 420, H1 = 262;
    var left = '<svg class="tbx-svg tbx-girt-elevation" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg">';
    left += '<rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="10" y="18" fill="' + pal.dim + '" font-size="12.2" font-weight="700">墙梁布置与风压弯矩（' + (g.isCont ? (g.nSpan + "跨连续") : "简支单跨") + ' · 拉条' + g.nTie + '道）</text>';
    left += '<text x="' + (W1 - 10) + '" y="18" text-anchor="end" fill="' + (res.ok ? okC : failC) + '" font-size="11.5" font-weight="700">η=' + fx(maxEta, 2) + (res.ok ? ' ✔' : ' ✘') + '</text>';

    var windSub = 'w+=' + fx(ld.wPosLine, 2) + ' / |w−|=' + fx(ld.wNegLine, 2) + ' kN/m';
    if (g.isCont && (Math.abs(ld.musPosEdge - ld.musPosInner) > 1e-3 || Math.abs(ld.musNegEdge - ld.musNegInner) > 1e-3)) {
      windSub += '（边/中分区）';
    }
    left += '<text x="' + (W1 * 0.5) + '" y="35" text-anchor="middle" fill="' + loadC + '" font-size="10.2" font-weight="600">' + windSub + (g.isCont && g.hasAnyLap ? ' · 绿框为双檩搭接区' : '') + '</text>';

    var x0 = 30, x1 = 390, drawW = x1 - x0, yB = 96;
    var lengths = (g.spanLengths && g.spanLengths.length) ? g.spanLengths : [g.L];
    var totalSpan = lengths.reduce(function (a, b) { return a + b; }, 0);
    var scaleX = drawW / Math.max(totalSpan, 0.1);
    var sx = [x0];
    lengths.forEach(function (len) { sx.push(sx[sx.length - 1] + len * scaleX); });

    // 墙梁主梁条
    left += '<rect x="' + x0 + '" y="' + (yB - 4) + '" width="' + drawW + '" height="8" rx="1" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.2"/>';

    // 双檩搭接区（绿色半透明高亮，对齐檩条图样式）
    if (g.isCont) {
      for (var li = 0; li < lengths.length - 1; li++) {
        var leftLen = g.lapLefts[li] || 0, rightLen = g.lapRights[li] || 0, xS = sx[li + 1];
        if (leftLen + rightLen > 0.02) {
          var zx0 = xS - leftLen * scaleX, zx1 = xS + rightLen * scaleX;
          left += '<rect x="' + zx0.toFixed(1) + '" y="' + (yB - 8) + '" width="' + Math.max(6, zx1 - zx0).toFixed(1) + '" height="16" rx="1.5" fill="' + okC + '" fill-opacity="0.28" stroke="' + okC + '" stroke-width="1.3"/>';
          var lapLy = (lengths.length >= 5 && li % 2 === 1) ? (yB + 46) : (yB + 35);
          left += '<text x="' + xS.toFixed(1) + '" y="' + lapLy + '" text-anchor="middle" fill="' + okC + '" font-size="10" font-weight="700">' + fx(leftLen, 2) + '+' + fx(rightLen, 2) + 'm</text>';
        }
      }
    }

    // 墙柱支座（三角支座 + 简洁支座编号）
    sx.forEach(function (x, i) {
      left += '<line x1="' + x.toFixed(1) + '" y1="58" x2="' + x.toFixed(1) + '" y2="' + (yB + 17) + '" stroke="' + concS + '" stroke-width="0.9" stroke-opacity="0.35" stroke-dasharray="2,2"/>';
      left += '<polygon points="' + x.toFixed(1) + ',' + (yB + 4) + ' ' + (x - 6).toFixed(1) + ',' + (yB + 14) + ' ' + (x + 6).toFixed(1) + ',' + (yB + 14) + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.2"/>';
      left += '<text x="' + x.toFixed(1) + '" y="' + (yB + 24) + '" text-anchor="middle" fill="' + pal.dim + '" font-size="10" font-weight="600">支座' + (i + 1) + '</text>';
    });

    // 风荷载箭头（按边跨/中间跨真实系数比例绘制箭头长度）
    var musRef = Math.max(0.1, ld.musPosEdge, ld.musPosInner);
    lengths.forEach(function (len, si) {
      var isEdge = (si === 0 || si === lengths.length - 1);
      var musHere = isEdge ? ld.musPosEdge : ld.musPosInner;
      var arrowH = clamp(16 + (musHere / musRef) * 14, 14, 30);
      var nArr = (lengths.length >= 4) ? 2 : 3;
      for (var i = 1; i <= nArr; i++) {
        var xi = sx[si] + (sx[si + 1] - sx[si]) * i / (nArr + 1);
        left += '<line x1="' + xi.toFixed(1) + '" y1="' + (yB - 5 - arrowH).toFixed(1) + '" x2="' + xi.toFixed(1) + '" y2="' + (yB - 6) + '" stroke="' + loadC + '" stroke-width="1.2"/>';
        left += '<polygon points="' + xi.toFixed(1) + ',' + (yB - 5) + ' ' + (xi - 2.8).toFixed(1) + ',' + (yB - 11) + ' ' + (xi + 2.8).toFixed(1) + ',' + (yB - 11) + '" fill="' + loadC + '"/>';
      }
      left += '<text x="' + ((sx[si] + sx[si + 1]) * 0.5).toFixed(1) + '" y="' + (yB - 39) + '" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="600">L' + (si + 1) + '=' + fx(len, 1) + 'm</text>';
    });

    // 拉条点标记（每跨均布 nTie 个绿点，与跨内计算 Ly 一致）
    for (var siTie = 0; siTie < lengths.length; siTie++) {
      for (var t = 1; t <= g.nTie; t++) {
        var xt = sx[siTie] + (sx[siTie + 1] - sx[siTie]) * t / (g.nTie + 1);
        left += '<circle cx="' + xt.toFixed(1) + '" cy="' + yB + '" r="3.2" fill="' + okC + '" stroke="' + pal.bg + '" stroke-width="0.9"/>';
      }
    }

    // 风压工况 Mx 弯矩图（向下为正，填充半透明，零轴清晰，与檩条图口径一致）
    var sol = res.forces.solPos, pts = (sol && sol.mPts) || [];
    var mY0 = 186;
    left += '<text x="10" y="154" fill="' + pal.accent + '" font-size="10.4" font-weight="700">风压 Mx 弯矩图（正压下凸 · 支座负弯上凸）</text>';
    left += '<line x1="' + x0 + '" y1="' + mY0 + '" x2="' + x1 + '" y2="' + mY0 + '" stroke="' + gridC + '" stroke-width="1"/>';
    if (pts.length > 1) {
      var maxMPt = 0.05;
      pts.forEach(function (pt) { if (Math.abs(pt.M || 0) > maxMPt) { maxMPt = Math.abs(pt.M || 0); } });
      var totalX = sol.totalL || totalSpan, mScale = 29 / maxMPt;
      var mPath = ['M' + x0 + ',' + mY0];
      pts.forEach(function (pt) {
        var px = x0 + drawW * pt.x / totalX;
        var py = mY0 + (pt.M || 0) * mScale; // 正弯矩向下，支座负弯矩向上
        mPath.push('L' + px.toFixed(1) + ',' + py.toFixed(1));
      });
      mPath.push('L' + x1 + ',' + mY0 + ' Z');
      left += '<path d="' + mPath.join(" ") + '" fill="' + mFillC + '" stroke="' + pal.accent + '" stroke-width="1.8"/>';
      left += '<text x="' + x1 + '" y="154" text-anchor="end" fill="' + mutedC + '" font-size="10">max=' + fx(maxMPt, 2) + ' kN·m</text>';
    }

    // 独立底部状态栏（与弯矩图、拉条点彻底隔离）
    left += '<rect x="8" y="232" width="' + (W1 - 16) + '" height="24" rx="5" fill="' + pillBg + '" stroke="' + gridC + '" stroke-width="0.8"/>';
    left += '<text x="' + (W1 * 0.5) + '" y="248" text-anchor="middle" fill="' + pal.text + '" font-size="10.4" font-weight="600">g=' + fx(ld.gLineK, 2) + 'kN/m · Mx=' + fx(res.forces.MxCtrl, 2) + ' · My=' + fx(res.forces.MyVert, 2) + 'kN·m · vH=' + fx(res.defl.vH, 1) + '/' + fx(res.defl.vAllowH, 0) + 'mm</text>';
    left += '</svg>';

    // ==================== 右图：墙梁真实竖向安装断面（外墙在右、重力向下、风载水平） ====================
    var W2 = 330, H2 = 262;
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg">';
    right += '<rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    var openDown = (g.opening !== "up");
    var secSub = (s.secType === "c_cold" || s.secType === "double_c" || s.secType === "channel") ? (openDown ? "口朝下" : "口朝上") : (s.secType === "z_cold" ? ("卷边" + num(p.lipAngle, 90) + "°") : "强轴抗风");
    right += '<text x="10" y="18" fill="' + pal.dim + '" font-size="12.2" font-weight="700">断面 ' + esc(s.name) + '（' + secSub + '）</text>';

    // 墙梁水平放置：腹板宽 H（水平方向），翼缘宽 B（竖直方向）
    // 外墙面板贴在右侧外翼缘，内翼缘贴左侧墙柱
    var sc = Math.min(118 / s.H, 86 / Math.max(s.B, 40));
    var hs = Math.max(58, s.H * sc);
    var bs = Math.max(36, s.B * sc);
    var cs = clamp(s.c * sc, 6, bs * 0.42);
    var tStroke = Math.max(3.2, (s.t || s.tf || 2.5) * sc * 1.15);
    var cx = (g.wallSide === "double") ? 165 : 158;
    var cy = 114;
    var xIn = cx - hs * 0.5;   // 内翼缘（靠墙柱）
    var xOut = cx + hs * 0.5;  // 外翼缘（靠外墙面板）
    var yTop = cy - bs * 0.5;
    var yBot = cy + bs * 0.5;

    // 左侧墙柱示意
    right += '<line x1="' + (xIn - 4).toFixed(1) + '" y1="42" x2="' + (xIn - 4).toFixed(1) + '" y2="186" stroke="' + concS + '" stroke-width="2" stroke-dasharray="5,3"/>';
    right += '<text x="' + (xIn - 8).toFixed(1) + '" y="48" text-anchor="end" fill="' + pal.dim + '" font-size="10">柱面</text>';

    // 右侧外墙面板紧贴外翼缘（单侧/双侧挂板联动）
    var wallOutX = xOut + 6;
    right += '<line x1="' + wallOutX.toFixed(1) + '" y1="40" x2="' + wallOutX.toFixed(1) + '" y2="188" stroke="' + concS + '" stroke-width="4.2"/>';
    right += '<text x="' + (wallOutX + 7).toFixed(1) + '" y="48" fill="' + pal.text + '" font-size="10" font-weight="600">外墙</text>';
    if (g.wallSide === "double") {
      var wallInX = xIn - 10;
      right += '<line x1="' + wallInX.toFixed(1) + '" y1="40" x2="' + wallInX.toFixed(1) + '" y2="188" stroke="' + concS + '" stroke-width="3.6"/>';
      right += '<text x="' + (wallInX - 6).toFixed(1) + '" y="182" text-anchor="end" fill="' + pal.dim + '" font-size="10">内墙</text>';
    }

    // 风压 / 风吸水平箭头（打在外墙面上）
    var wxA0 = wallOutX + 36, wxA1 = wallOutX + 5;
    right += '<line x1="' + wxA0.toFixed(1) + '" y1="86" x2="' + wxA1.toFixed(1) + '" y2="86" stroke="' + loadC + '" stroke-width="1.8"/>';
    right += '<polygon points="' + wxA1.toFixed(1) + ',86 ' + (wxA1 + 7).toFixed(1) + ',82 ' + (wxA1 + 7).toFixed(1) + ',90" fill="' + loadC + '"/>';
    right += '<text x="' + ((wxA0 + wxA1) * 0.5).toFixed(1) + '" y="79" text-anchor="middle" fill="' + loadC + '" font-size="10" font-weight="700">w+</text>';
    right += '<line x1="' + (wallOutX + 5).toFixed(1) + '" y1="142" x2="' + wxA0.toFixed(1) + '" y2="142" stroke="' + rebarC + '" stroke-width="1.6" stroke-dasharray="3,2"/>';
    right += '<polygon points="' + wxA0.toFixed(1) + ',142 ' + (wxA0 - 7).toFixed(1) + ',138 ' + (wxA0 - 7).toFixed(1) + ',146" fill="' + rebarC + '"/>';
    right += '<text x="' + ((wxA0 + wxA1) * 0.5).toFixed(1) + '" y="157" text-anchor="middle" fill="' + rebarC + '" font-size="10" font-weight="700">w−</text>';

    // 墙板重力箭头（与 wallWeightSupported 联动）
    if (ld.wallWeightSupported) {
      right += '<line x1="' + wallOutX.toFixed(1) + '" y1="192" x2="' + wallOutX.toFixed(1) + '" y2="213" stroke="' + pal.accent + '" stroke-width="1.8"/>';
      right += '<polygon points="' + wallOutX.toFixed(1) + ',216 ' + (wallOutX - 3.5).toFixed(1) + ',209 ' + (wallOutX + 3.5).toFixed(1) + ',209" fill="' + pal.accent + '"/>';
      right += '<text x="' + (wallOutX + 6).toFixed(1) + '" y="210" fill="' + pal.accent + '" font-size="10" font-weight="600">g</text>';
      if (g.wallSide === "single" && g.wallEccentricity > 0.01) {
        right += '<text x="' + (wallOutX - 6).toFixed(1) + '" y="207" text-anchor="end" fill="' + mutedC + '" font-size="10">e=' + fx(g.wallEccentricity, 2) + 'm</text>';
      }
    } else {
      right += '<text x="' + wallOutX.toFixed(1) + '" y="204" text-anchor="middle" fill="' + mutedC + '" font-size="10">墙重落地</text>';
    }

    // 断面钢形（完整支持全部 5 种截面 + opening 朝向 + lipAngle 斜卷边）
    if (s.secType === "c_cold") {
      if (openDown) {
        right += '<path d="M' + (xIn + cs).toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + (xOut - cs).toFixed(1) + ',' + yBot.toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + tStroke.toFixed(1) + '" stroke-linejoin="round"/>';
      } else {
        right += '<path d="M' + (xIn + cs).toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + (xOut - cs).toFixed(1) + ',' + yTop.toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + tStroke.toFixed(1) + '" stroke-linejoin="round"/>';
      }
    } else if (s.secType === "double_c") {
      var gapC = 3.0;
      if (openDown) {
        right += '<path d="M' + (xIn + cs).toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + (cy - gapC).toFixed(1) + ' L' + xOut.toFixed(1) + ',' + (cy - gapC).toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + (xOut - cs).toFixed(1) + ',' + yBot.toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + (tStroke * 0.9).toFixed(1) + '" stroke-linejoin="round"/>';
        right += '<path d="M' + (xIn + cs).toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + (cy + gapC).toFixed(1) + ' L' + xOut.toFixed(1) + ',' + (cy + gapC).toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + (xOut - cs).toFixed(1) + ',' + yTop.toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + (tStroke * 0.9).toFixed(1) + '" stroke-linejoin="round" opacity="0.88"/>';
      } else {
        right += '<path d="M' + (xIn + cs).toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + (cy - gapC).toFixed(1) + ' L' + xOut.toFixed(1) + ',' + (cy - gapC).toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + (xOut - cs).toFixed(1) + ',' + yTop.toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + (tStroke * 0.9).toFixed(1) + '" stroke-linejoin="round"/>';
        right += '<path d="M' + (xIn + cs).toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + (cy + gapC).toFixed(1) + ' L' + xOut.toFixed(1) + ',' + (cy + gapC).toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + (xOut - cs).toFixed(1) + ',' + yBot.toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + (tStroke * 0.9).toFixed(1) + '" stroke-linejoin="round" opacity="0.88"/>';
      }
    } else if (s.secType === "z_cold") {
      var lAng = clamp(num(p.lipAngle, 90), 30, 90) * Math.PI / 180;
      var dyL = Math.cos(lAng) * cs, dxL = Math.sin(lAng) * cs;
      var yUp = cy - bs * 0.55, yDn = cy + bs * 0.55;
      right += '<path d="M' + (xIn + dxL).toFixed(1) + ',' + (yUp + dyL).toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yUp.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + cy.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + cy.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yDn.toFixed(1) + ' L' + (xOut - dxL).toFixed(1) + ',' + (yDn - dyL).toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + tStroke.toFixed(1) + '" stroke-linejoin="round"/>';
    } else if (s.secType === "channel") {
      if (openDown) {
        right += '<path d="M' + xIn.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yBot.toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + Math.max(4, (s.tf || 8) * sc * 0.9).toFixed(1) + '" stroke-linejoin="round"/>';
      } else {
        right += '<path d="M' + xIn.toFixed(1) + ',' + yTop.toFixed(1) + ' L' + xIn.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yBot.toFixed(1) + ' L' + xOut.toFixed(1) + ',' + yTop.toFixed(1) + '" fill="none" stroke="' + pal.accent + '" stroke-width="' + Math.max(4, (s.tf || 8) * sc * 0.9).toFixed(1) + '" stroke-linejoin="round"/>';
      }
    } else { // H 型钢（腹板水平、翼缘竖直贴墙与贴柱）
      var tfS = Math.max(4, (s.tf || 8) * sc * 0.95);
      var twS = Math.max(3, (s.tw || 5.5) * sc * 0.95);
      right += '<line x1="' + xIn.toFixed(1) + '" y1="' + yTop.toFixed(1) + '" x2="' + xIn.toFixed(1) + '" y2="' + yBot.toFixed(1) + '" stroke="' + pal.accent + '" stroke-width="' + tfS.toFixed(1) + '"/>';
      right += '<line x1="' + xOut.toFixed(1) + '" y1="' + yTop.toFixed(1) + '" x2="' + xOut.toFixed(1) + '" y2="' + yBot.toFixed(1) + '" stroke="' + pal.accent + '" stroke-width="' + tfS.toFixed(1) + '"/>';
      right += '<line x1="' + xIn.toFixed(1) + '" y1="' + cy.toFixed(1) + '" x2="' + xOut.toFixed(1) + '" y2="' + cy.toFixed(1) + '" stroke="' + pal.accent + '" stroke-width="' + twS.toFixed(1) + '"/>';
    }

    // 拉条约束点标记（与 nTie 和 tieAction 完全联动）
    if (g.nTie > 0) {
      var ta = g.tieAction || "inner";
      if (ta === "inner" || ta === "both") {
        right += '<circle cx="' + (xIn - 1).toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4.2" fill="' + okC + '" stroke="' + pal.bg + '" stroke-width="1"/>';
        right += '<text x="' + (xIn - 9).toFixed(1) + '" y="' + (cy + 3.5).toFixed(1) + '" text-anchor="end" fill="' + okC + '" font-size="10" font-weight="700">拉条</text>';
      }
      if (ta === "outer" || ta === "both") {
        right += '<circle cx="' + (xOut + 1).toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="4.2" fill="' + okC + '" stroke="' + pal.bg + '" stroke-width="1"/>';
      }
    }

    // H / B 尺寸标注
    right += '<line x1="' + xIn.toFixed(1) + '" y1="' + (yTop - 16).toFixed(1) + '" x2="' + xOut.toFixed(1) + '" y2="' + (yTop - 16).toFixed(1) + '" stroke="' + pal.dim + '" stroke-width="0.9"/>';
    right += '<text x="' + cx.toFixed(1) + '" y="' + (yTop - 20).toFixed(1) + '" text-anchor="middle" fill="' + pal.text + '" font-size="10.2" font-weight="600">H=' + s.H + '</text>';
    right += '<text x="' + cx.toFixed(1) + '" y="' + (yBot + 17).toFixed(1) + '" text-anchor="middle" fill="' + mutedC + '" font-size="10">B=' + s.B + (s.c ? (' c=' + s.c) : '') + '</text>';

    // 底部独立信息栏
    right += '<rect x="8" y="218" width="' + (W2 - 16) + '" height="38" rx="5" fill="' + pillBg + '" stroke="' + gridC + '" stroke-width="0.8"/>';
    right += '<text x="' + (W2 * 0.5) + '" y="233" text-anchor="middle" fill="' + pal.text + '" font-size="10.4" font-weight="600">A=' + fx(s.A / 100, 2) + 'cm² · Wex=' + fx(s.Wex / 1000, 1) + 'cm³</text>';
    right += '<text x="' + (W2 * 0.5) + '" y="249" text-anchor="middle" fill="' + rebarC + '" font-size="10">Wey=' + fx(s.Wey / 1000, 1) + 'cm³ · ρbf=' + fx(s.rhoBf, 2) + '</text>';
    right += '</svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderGirtKpi(r) {
    return [
      { sec: "sec-str",  label: "双向弯曲正应力", val: fx(r.strength.sigMax, 0) + " MPa", sub: "限值 f=" + r.f + " MPa (η=" + fx(r.strength.etaStr, 2) + ")", ok: r.strength.strOk },
      { sec: "sec-str",  label: "腹板抗剪应力",   val: fx(r.strength.tau, 1) + " MPa", sub: "限值 fv=" + r.fv + " MPa", ok: r.strength.shearOk },
      { sec: "sec-stab", label: "外/内翼缘稳定",  val: "η=" + fx(r.stability.etaStab, 3), sub: "φb外=" + fx(r.stability.phiBOut, 2) + " / 内=" + fx(r.stability.phiBIn, 2), ok: r.stability.ok },
      { sec: "sec-defl", label: "水平风挠度",     val: fx(r.defl.vH, 1) + " mm", sub: "限值 " + fx(r.defl.vAllowH, 0) + "mm (L/" + r.defl.dDenH + ")", ok: r.defl.vH <= r.defl.vAllowH + 1e-6 },
      { sec: "sec-defl", label: "竖向自重挠度",   val: fx(r.defl.vV, 1) + " mm", sub: "限值 " + fx(r.defl.vAllowV, 0) + "mm (Ly/" + r.defl.dDenV + ")", ok: r.defl.vV <= r.defl.vAllowV + 1e-6 }
    ];
  }

  function renderGirtCalcHtml(r, mode) {
    var p = r.params, s = r.sec, g = r.geom, ld = r.loads, f = r.forces, st = r.strength, sb = r.stability, df = r.defl;
    var isDetail = (mode === "detail");
    var maxEta = Math.max.apply(null, r.checks.map(function (ck) { return ck.ratio || 0; }));
    var spanTxt = g.isCont ? (g.nSpan + "跨 [" + g.spanLengths.map(function (x) { return fx(x, 1); }).join(", ") + "] m") : ("单跨 " + fx(g.L, 2) + " m");
    var lapTxt = (g.isCont && g.hasAnyLap) ? g.lapLefts.map(function (v, idx) { return "支" + (idx + 2) + ":" + fx(v, 2) + "+" + fx(g.lapRights[idx], 2) + "m"; }).join(" · ") : "无搭接";
    var h = [];
    h.push('<div class="tbx-doc-title"><h2>墙面墙梁设计' + (isDetail ? "详细" : "简明") + '计算书</h2>' +
      '<span class="tbx-badge ' + (r.ok ? "ok" : "fail") + '">' + (r.ok ? ("✔ 全部 " + r.checks.length + " 项满足") : ("✘ " + r.failCount + " 项不满足")) + '</span></div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>' + esc(p.code) + ' · GB 50009-2012</span><span><b>构件：</b>' + esc(s.name) + ' · ' + esc(p.grade) + ' · ηmax=' + fx(maxEta, 3) + '</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计概况</h3><table class="tbx-tbl"><tbody>' +
        '<tr><th>布置形式</th><td>' + esc(spanTxt) + '</td><th>搭接长度</th><td>' + esc(lapTxt) + '</td></tr>' +
        '<tr><th>间距 / 高度</th><td>B=' + fx(g.spacing, 2) + 'm · z=' + fx(g.zElev, 1) + 'm</td><th>拉条 / 弱轴跨</th><td>' + g.nTie + '道 · Ly=' + fx(g.Ly, 2) + 'm</td></tr>' +
        '<tr><th>截面 / 钢材</th><td><b>' + esc(s.name) + '</b> · ' + esc(p.grade) + ' (f=' + fx(r.f, 0) + ' MPa)</td><th>折减系数</th><td>净 ' + fx(r.netRatio, 2) + ' · 刚 ' + fx(r.stiffReduce, 2) + ' · 调 ' + fx(r.momentRedist, 2) + '</td></tr>' +
        '<tr><th>荷载(标准)</th><td>g=' + fx(ld.gLineK, 2) + ' · w+=' + fx(ld.wPosLine, 2) + ' · w-=' + fx(ld.wNegLine, 2) + ' kN/m</td><th>控制内力</th><td>Mx=' + fx(f.MxCtrl, 2) + ' · My=' + fx(f.MyVert, 2) + ' kN·m</td></tr>' +
        '</tbody></table></div>');
      h.push('<div class="tbx-sec" id="sec-str"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">应力比</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? ("✔ 墙梁全部 " + r.checks.length + " 项验算通过") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    var mi = ld.muzInfo, pO = sb.phiBOutInfo, pI = sb.phiBInInfo, sd = s.detail;
    var matSrc = p.code === "GB50018-2002" ? "GB 50018-2002 表4.2.1" : (s.isCold ? "GB 51022-2015 / GB 50018 表4.2.1" : "GB 50017-2017 表4.4.1");
    h.push('<div class="tbx-sec" id="sec-geom"><h3>一、材料强度与截面毛/有效特性推导</h3><div class="tbx-formula-box">' +
      eqStep("1. 钢材强度与冷弯效应", matSrc, [
        esc(p.grade) + '：屈服强度 <code>fy=' + r.mat.fy + ' MPa</code>，基本设计值 <code>f0=' + r.fBase + ' MPa</code>，抗剪 <code>fv=' + r.fv + ' MPa</code>',
        '冷弯效应系数：<code>ηcf = ' + fx(r.coldFactor, 2) + '</code>（' + (p.coldFormedEffect ? '已计冷弯提高' : '按保守不计冷弯效应') + '）→ <b><code>f = ηcf·f0 = ' + fx(r.f, 1) + ' MPa</code></b>，<code>εk = √(235/fy) = ' + fx(Math.sqrt(235 / r.mat.fy), 3) + '</code>'
      ]) +
      eqStep("2. 毛截面几何特性与有效宽度折减", s.isCold ? "GB 50018-2002 §5.6 有效宽度法" : "GB 50017-2017", [
        '毛截面：<code>A=' + fx(s.A, 1) + ' mm²</code>（sw=' + fx(ld.sw, 4) + ' kN/m），<code>Ix=' + fx(s.Ix, 0) + ' mm⁴</code>，<code>Iy=' + fx(s.Iy, 0) + ' mm⁴</code>，<code>Wx=' + fx(s.Wx, 0) + ' mm³</code>，<code>Wy=' + fx(s.Wy, 0) + ' mm³</code>，<code>iy=' + fx(s.iy, 1) + ' mm</code>',
        s.isCold && sd
          ? ('受压翼缘板件：<code>b/t=' + fx(sd.btFl, 1) + '</code> → <code>λp,f = (b/t)/(28.4·εk) = ' + fx(sd.lamBf, 3) + '</code> → <code>ρbf = ' + fx(s.rhoBf, 3) + '</code>，<code>b_eff = ' + fx(sd.bEff, 1) + ' mm</code><br>' +
             '受弯腹板：<code>hw/t=' + fx(sd.hwTw, 1) + '</code> → <code>λp,w = ' + fx(sd.lamW, 3) + '</code> → <code>ρw = ' + fx(s.rhoW, 3) + '</code>，<code>hw,eff = ' + fx(sd.hwEff, 1) + ' mm</code><br>' +
             '有效模量：<code>Ix,eff=' + fx(sd.IxEff, 0) + ' mm⁴</code> → <code>Wex=' + fx(s.Wex, 0) + ' mm³</code>，<code>Wey=' + fx(s.Wey, 0) + ' mm³</code>')
          : ('热轧/非冷弯截面不折减：<code>ρbf=1.000</code>，<code>ρw=1.000</code>，<code>Wex=' + fx(s.Wex, 0) + ' mm³</code>，<code>Wey=' + fx(s.Wey, 0) + ' mm³</code>'),
        '扣螺栓孔净截面系数（<code>ηnet=' + fx(r.netRatio, 2) + '</code>）：<b><code>Wex,net=' + fx(r.WexNet, 0) + ' mm³</code></b>，<b><code>Wey,net=' + fx(r.WeyNet, 0) + ' mm³</code></b>'
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-load"><h3>二、布置几何、风荷载与竖向自重荷载推导</h3><div class="tbx-formula-box">' +
      eqStep("1. 跨度与水平风荷载（由强轴 x-x 承担）", "GB 50009-2012 §8.1.1 / 表8.2.1", [
        '布置形式：<b>' + esc(spanTxt) + '</b>；搭接长度：<b>' + esc(lapTxt) + '</b>；竖向间距 <code>B=' + fx(g.spacing, 2) + ' m</code>',
        '粗糙度 <b>' + esc(p.roughness) + ' 类</b>，离地高度 <code>z=' + fx(mi.zUse, 1) + ' m</code> → <code>μz = ' + fx(mi.coef, 3) + '×(z/10)^' + fx(mi.exp, 2) + ' = <b>' + fx(ld.muz, 3) + '</b></code>',
        '迎风正压：<code>wk+ = βgz(' + fx(ld.betaZ, 2) + ')×μs+(' + fx(ld.musPos, 2) + ')×μz(' + fx(ld.muz, 3) + ')×w0(' + fx(ld.w0, 2) + ') = ' + fx(ld.wPosK, 3) + ' kN/m²</code> → 线荷载 <code>q_w+ = ' + fx(ld.wPosLine, 3) + ' kN/m</code>',
        '分区风荷载系数（边跨/中间跨）：<code>μs+ = ' + fx(ld.musPosEdge, 2) + ' / ' + fx(ld.musPosInner, 2) + '</code>，<code>μs− = ' + fx(ld.musNegEdge, 2) + ' / ' + fx(ld.musNegInner, 2) + '</code>；已逐跨施加相应风荷载，再对正、负风工况包络',
        '背风吸力：<code>wk- = βgz(' + fx(ld.betaZ, 2) + ')×μs-(' + fx(ld.musNeg, 2) + ')×μz(' + fx(ld.muz, 3) + ')×w0(' + fx(ld.w0, 2) + ') = ' + fx(ld.wNegK, 3) + ' kN/m²</code> → 线荷载 <code>|q_w-| = ' + fx(ld.wNegLine, 3) + ' kN/m</code>'
      ]) +
      eqStep("2. 竖向自重与洞口附加线荷载（由弱轴 y-y 承担）", "PKPM 墙梁口径", [
        ld.wallWeightSupported
          ? ('<code>g_k = g_wall(' + fx(ld.gkArea, 2) + ')×' + ld.wallSideFactor + '(侧)×B(' + fx(g.spacing, 2) + ') + g_extra(' + fx(ld.extraGk, 2) + ') + sw(' + fx(ld.sw, 4) + ') = <b>' + fx(ld.gLineK, 3) + ' kN/m</b></code>')
          : ('<code>g_k = 0(墙板落地不计) + g_extra(' + fx(ld.extraGk, 2) + ') + sw(' + fx(ld.sw, 4) + ') = <b>' + fx(ld.gLineK, 3) + ' kN/m</b></code>'),
        '截面安装：开口 <b>' + (g.opening === "up" ? "朝上" : "朝下") + '</b> · 墙体类型：<b>' + (g.wallMaterial === "profile" ? "压型钢板" : (g.wallMaterial === "sandwich" ? "夹芯/复合板" : (g.wallMaterial === "board" ? "轻质墙板" : esc(g.wallMaterial)))) + '</b> · 拉条作用：<b>' + (g.tieAction === "both" ? "内外双翼缘" : (g.tieAction === "outer" ? "外翼缘" : "内翼缘")) + '</b>',
        '设 <b>' + g.nTie + ' 道</b>竖向拉条 → 弱轴计算跨度 <code>Ly = L/(nTie+1) = ' + fx(g.L, 2) + '/' + (g.nTie + 1) + ' = <b>' + fx(g.Ly, 3) + ' m</b></code>'
      ]) + '</div></div>');

    var spanRowsHtml = "";
    if (g.isCont && f.solPos.spanStats) {
      spanRowsHtml = '<table class="tbx-tbl" style="margin-top:6px"><thead><tr><th>跨号</th><th>跨长 (m)</th><th>正压跨中 Mx+ (kN·m)</th><th>正压搭接端 (kN·m)</th><th>风吸跨中 Mx- (kN·m)</th><th>支座剪力 V (kN)</th></tr></thead><tbody>' +
        f.solPos.spanStats.map(function (stRow, idx) {
          var negRow = f.solNeg.spanStats[idx] || {};
          return '<tr><td>第' + (idx + 1) + '跨</td><td>' + fx(stRow.L, 2) + '</td><td>' + fx(stRow.mPos, 2) + '</td><td>' + fx(stRow.mLapEnd, 2) + '</td><td>' + fx(negRow.mPos || 0, 2) + '</td><td>' + fx(Math.max(stRow.vMax || 0, negRow.vMax || 0), 2) + '</td></tr>';
        }).join("") + '</tbody></table>';
    }
    h.push('<div class="tbx-sec" id="sec-force"><h3>三、内力分析明细（矩阵位移法 · 强/弱轴分解）</h3><div class="tbx-formula-box">' +
      eqStep("荷载分项与控制内力包络", "PKPM STS 墙梁口径", [
        '分项系数：恒载 <code>γG=' + fx(ld.gG, 2) + '</code>，风载 <code>γW=' + fx(ld.gW, 2) + '</code>；支座刚度折减 <code>' + fx(r.stiffReduce, 2) + '</code>，支座弯矩系数 <code>' + fx(r.momentRedist, 2) + '</code>。释放的支座弯矩按均布荷载梁平衡关系回分配到相邻跨正弯矩',
        '墙板重量由墙梁支撑：' + (ld.wallWeightSupported ? '是' : '否') + '；墙板侧数系数 <code>' + ld.wallSideFactor + '</code>；墙板偏距 <code>' + fx(num(p.wallEccentricity, 0), 3) + ' m</code>' + (g.isCont && p.wallSide === 'single' && ld.wallWeightSupported ? '（单侧偏心的弯扭双力矩未计，需按构造防扭）' : ''),
        '强轴弯矩（水平风）：正压单檩 <code>Mx+ = <b>' + fx(f.MxPos, 2) + ' kN·m</b></code>（支座 <code>' + fx(f.MxSupPos, 2) + '</code>），风吸单檩 <code>Mx- = <b>' + fx(f.MxNeg, 2) + ' kN·m</b></code>（支座 <code>' + fx(f.MxSupNeg, 2) + '</code>）',
        '弱轴弯矩（竖向重力，系数 <code>cMy=' + fx(ld.cMy, 3) + '</code>）：<code>My = cMy·γG·g_k·Ly² = ' + fx(ld.cMy, 3) + '×' + fx(ld.gG, 2) + '×' + fx(ld.gLineK, 3) + '×' + fx(g.Ly, 3) + '² = <b>' + fx(f.MyVert, 3) + ' kN·m</b></code>',
        '最大剪力：<code>Vy,max = <b>' + fx(f.VyMax, 2) + ' kN</b></code>，<code>Vx,max = ' + fx(f.VxMax, 2) + ' kN</code>'
      ]) + '</div>' + spanRowsHtml + '</div>');

    h.push('<div class="tbx-sec" id="sec-str"><h3>四、截面强度与腹板抗剪验算（逐参代入）</h3><div class="tbx-formula-box">' +
      eqStep("1. 双向弯曲净有效截面正应力", p.code + " / GB 50018 §5.2.1", [
        '迎风正压（单檩）：<code>σ+ = Mx+×10⁶/Wex,net + My×10⁶/Wey,net = ' + fx(f.MxPos, 2) + '×10⁶/' + fx(r.WexNet, 0) + ' + ' + fx(f.MyVert, 3) + '×10⁶/' + fx(r.WeyNet, 0) + ' = <b>' + fx(st.sigPos, 1) + ' MPa</b> ≤ f=' + fx(r.f, 1) + ' MPa</code> ' + badge(st.sigPos <= r.f + 1e-6),
        '背风吸力（单檩）：<code>σ- = Mx-×10⁶/Wex,net + My×10⁶/Wey,net = ' + fx(f.MxNeg, 2) + '×10⁶/' + fx(r.WexNet, 0) + ' + ' + fx(f.MyVert, 3) + '×10⁶/' + fx(r.WeyNet, 0) + ' = <b>' + fx(st.sigNeg, 1) + ' MPa</b> ≤ f=' + fx(r.f, 1) + ' MPa</code> ' + badge(st.sigNeg <= r.f + 1e-6),
        g.isCont ? ('连续支座（' + (g.hasAnyLap ? ('搭接倍增系数 <code>' + fx(r.lapWexFactor, 2) + '</code>') : '无搭接单檩') + '）：<code>σ_sup = <b>' + fx(st.sigSup, 1) + ' MPa</b> ≤ f=' + fx(r.f, 1) + ' MPa</code> ' + badge(st.sigSup <= r.f + 1e-6)) : ''
      ]) +
      eqStep("2. 腹板抗剪承载力", p.code + " / GB 50018 §5.2.3", [
        '有效受剪面积：<code>Aw,eff = H·tw' + (g.hasAnyLap ? '×1.5(搭接折减叠加)' : '') + ' = ' + fx(r.shearAreaEff, 1) + ' mm²</code>',
        '剪应力：<code>τ = Vy,max×10³ / Aw,eff = ' + fx(f.VyMax, 2) + '×10³ / ' + fx(r.shearAreaEff, 1) + ' = <b>' + fx(st.tau, 2) + ' MPa</b> ≤ fv=' + r.fv + ' MPa</code> ' + badge(st.shearOk)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-stab"><h3>五、整体稳定验算（外翼缘风压 / 内翼缘风吸）</h3><div class="tbx-formula-box">' +
      eqStep("1. 迎风正压（外翼缘受压）", "GB 50017-2017 附录C / GB 50018", [
        pO.restrained
          ? (esc(sb.outerRestraintNote || "外翼缘充分侧向约束") + ' → <code>φb,外 = <b>1.000</b></code>')
          : (esc(sb.outerRestraintNote || "外翼缘侧向自由") + '：<code>ly=' + fx(pO.lyMm, 0) + ' mm</code>，<code>λy=' + fx(pO.lyMm, 0) + '/' + fx(pO.iy, 1) + '=' + fx(pO.lamY, 1) + '</code>，<code>φ0=' + fx(pO.phi0, 3) + '</code>' + (pO.adjusted ? '（>0.6，修正 <code>1.07-0.282/φ0</code>）' : '') + ' → <code>φb,外 = <b>' + fx(sb.phiBOut, 3) + '</b></code>'),
        '稳定应力比：<code>η_out = Mx+×10⁶/(φb,外·Wx·f) + My×10⁶/(Wy·f) = <b>' + fx(sb.etaStabOut, 3) + '</b> ≤ 1.000</code> ' + badge(sb.etaStabOut <= 1 + 1e-6)
      ]) +
      eqStep("2. 背风吸力（内翼缘受压）", "GB 50017-2017 附录C / GB 50018", [
        pI.restrained
          ? (esc(sb.innerRestraintNote || "无风吸工况或充分约束") + ' → <code>φb,内 = <b>1.000</b></code>')
          : (esc(sb.innerRestraintNote || "内翼缘侧向计算长度") + '：<code>ly=' + fx(pI.lyMm, 0) + ' mm</code>，<code>λy=' + fx(pI.lamY, 1) + '</code>，<code>φ0=' + fx(pI.phi0, 3) + '</code>' + (pI.adjusted ? '（>0.6，修正 <code>1.07-0.282/φ0</code>）' : '') + ' → <code>φb,内 = <b>' + fx(sb.phiBIn, 3) + '</b></code>'),
        '稳定应力比：<code>η_in = Mx-×10⁶/(φb,内·Wx·f) + My×10⁶/(Wy·f) = <b>' + fx(sb.etaStabIn, 3) + '</b> ≤ 1.000</code> ' + badge(sb.etaStabIn <= 1 + 1e-6)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-defl"><h3>六、正常使用极限状态 — 双向挠度验算</h3><div class="tbx-formula-box">' +
      eqStep("水平风强轴与竖向重力弱轴挠度（标准组合）", p.code + " 附录 / PKPM", [
        '水平风强轴（矩阵位移法）：<code>vH = dUnit×10¹²/(E·Ix) = ' + fx(f.solDeflH.maxDeflUnit, 4) + '×10¹²/(2.06×10⁵×' + fx(s.Ix, 0) + ') = <b>' + fx(df.vH, 2) + ' mm</b> ≤ L/' + df.dDenH + ' = ' + fx(df.vAllowH, 1) + ' mm</code> ' + badge(df.vH <= df.vAllowH + 1e-6),
        '竖向自重弱轴（系数 <code>' + (g.nTie === 0 ? '1.00' : '0.65') + '</code>）：<code>vV = (5·g_k·Ly⁴)/(384·E·Iy) = <b>' + fx(df.vV, 2) + ' mm</b> ≤ Ly/' + df.dDenV + ' = ' + fx(df.vAllowV, 1) + ' mm</code> ' + badge(df.vV <= df.vAllowV + 1e-6)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-sum"><h3>七、全部验算结论汇总</h3>' +
      '<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">应力比</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? ("✔ 墙梁全部 " + r.checks.length + " 项验算通过（最大应力比 η=" + fx(maxEta, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  /* ==================== 3. 工业吊车梁（完全参考 PKPM 参数输入表 · GB 50017-2017） ==================== */
  function getCraneLibrary() {
    if (global.FrameCraneLibrary) { return global.FrameCraneLibrary; }
    if (typeof require === "function") {
      try { return require("./crane_library.js"); } catch (e) {}
    }
    return null;
  }

  var CRANE_DUTY = {
    A1_A3: { label: "轻级 A1~A3", deflDenom: 800,  psi: 1.0,  phiDyn: 1.05, fatigueAuto: false, alphaF: 0.7 },
    A4_A5: { label: "中级 A4~A5", deflDenom: 1000, psi: 1.0,  phiDyn: 1.05, fatigueAuto: false, alphaF: 0.8 },
    A6_A7: { label: "重级 A6~A7", deflDenom: 1200, psi: 1.35, phiDyn: 1.10, fatigueAuto: true,  alphaF: 0.8 },
    A8:    { label: "特重级 A8",  deflDenom: 1200, psi: 1.35, phiDyn: 1.10, fatigueAuto: true,  alphaF: 1.0 }
  };

  // 标准柱距吊车梁参考截面库（6m/7.5m/9m 参照 20G520 系列；12m 参照 05G514 系列）
  var CRANE_ATLAS_PRESETS = [
    // 6m 柱距（20G520 参考系列）
    { id: "GDL6_5",   span: 6.0,  atlas: "20G520", Q: 5,   label: "6m · 5t (20G520参考 H500)",     hw: 476,  tw: 8,  bt: 200, tt: 12, bb: 200, tb: 12, hRail: 100, aStiff: 1000, brakeType: "none",  Bbr: 500,  tbr: 8,  Abr: 20 },
    { id: "GDL6_10",  span: 6.0,  atlas: "20G520", Q: 10,  label: "6m · 10t (20G520参考 H624)",    hw: 600,  tw: 8,  bt: 240, tt: 12, bb: 220, tb: 12, hRail: 100, aStiff: 1200, brakeType: "plate", Bbr: 550,  tbr: 8,  Abr: 22 },
    { id: "GDL6_16",  span: 6.0,  atlas: "20G520", Q: 16,  label: "6m · 16t (20G520参考 H788)",    hw: 760,  tw: 10, bt: 280, tt: 14, bb: 240, tb: 14, hRail: 100, aStiff: 1500, brakeType: "plate", Bbr: 650,  tbr: 8,  Abr: 24 },
    { id: "GDL6_20",  span: 6.0,  atlas: "20G520", Q: 20,  label: "6m · 20t (20G520参考 H830)",    hw: 800,  tw: 10, bt: 300, tt: 16, bb: 260, tb: 14, hRail: 120, aStiff: 1500, brakeType: "plate", Bbr: 650,  tbr: 8,  Abr: 26 },
    { id: "GDL6_32",  span: 6.0,  atlas: "20G520", Q: 32,  label: "6m · 32t (20G520参考 H934)",    hw: 900,  tw: 12, bt: 320, tt: 18, bb: 280, tb: 16, hRail: 120, aStiff: 1500, brakeType: "plate", Bbr: 700,  tbr: 10, Abr: 28 },
    { id: "GDL6_50",  span: 6.0,  atlas: "20G520", Q: 50,  label: "6m · 50t (20G520参考 H1090)",   hw: 1050, tw: 14, bt: 360, tt: 22, bb: 300, tb: 18, hRail: 130, aStiff: 1500, brakeType: "truss", Bbr: 850,  tbr: 10, Abr: 28 },
    // 7.5m 柱距（20G520 参考系列）
    { id: "GDL75_10", span: 7.5,  atlas: "20G520", Q: 10,  label: "7.5m · 10t (20G520参考 H724)",  hw: 700,  tw: 8,  bt: 260, tt: 12, bb: 220, tb: 12, hRail: 100, aStiff: 1250, brakeType: "plate", Bbr: 600,  tbr: 8,  Abr: 22 },
    { id: "GDL75_16", span: 7.5,  atlas: "20G520", Q: 16,  label: "7.5m · 16t (20G520参考 H878)",  hw: 850,  tw: 10, bt: 300, tt: 14, bb: 250, tb: 14, hRail: 100, aStiff: 1500, brakeType: "plate", Bbr: 650,  tbr: 8,  Abr: 24 },
    { id: "GDL75_20", span: 7.5,  atlas: "20G520", Q: 20,  label: "7.5m · 20t (20G520参考 H930)",  hw: 900,  tw: 10, bt: 320, tt: 16, bb: 260, tb: 14, hRail: 120, aStiff: 1500, brakeType: "plate", Bbr: 700,  tbr: 8,  Abr: 26 },
    { id: "GDL75_32", span: 7.5,  atlas: "20G520", Q: 32,  label: "7.5m · 32t (20G520参考 H1084)", hw: 1050, tw: 12, bt: 340, tt: 18, bb: 280, tb: 16, hRail: 120, aStiff: 1500, brakeType: "plate", Bbr: 750,  tbr: 10, Abr: 28 },
    { id: "GDL75_50", span: 7.5,  atlas: "20G520", Q: 50,  label: "7.5m · 50t (20G520参考 H1242)", hw: 1200, tw: 14, bt: 380, tt: 22, bb: 320, tb: 20, hRail: 130, aStiff: 1500, brakeType: "truss", Bbr: 900,  tbr: 10, Abr: 30 },
    // 9m 柱距（20G520 参考系列）
    { id: "GDL9_10",  span: 9.0,  atlas: "20G520", Q: 10,  label: "9m · 10t (20G520参考 H876)",    hw: 850,  tw: 8,  bt: 280, tt: 14, bb: 240, tb: 12, hRail: 100, aStiff: 1500, brakeType: "plate", Bbr: 650,  tbr: 8,  Abr: 24 },
    { id: "GDL9_16",  span: 9.0,  atlas: "20G520", Q: 16,  label: "9m · 16t (20G520参考 H1030)",   hw: 1000, tw: 10, bt: 320, tt: 16, bb: 260, tb: 14, hRail: 100, aStiff: 1500, brakeType: "plate", Bbr: 700,  tbr: 8,  Abr: 26 },
    { id: "GDL9_20",  span: 9.0,  atlas: "20G520", Q: 20,  label: "9m · 20t (20G520参考 H1082)",   hw: 1050, tw: 10, bt: 340, tt: 16, bb: 280, tb: 16, hRail: 120, aStiff: 1500, brakeType: "plate", Bbr: 750,  tbr: 8,  Abr: 28 },
    { id: "GDL9_32",  span: 9.0,  atlas: "20G520", Q: 32,  label: "9m · 32t (20G520参考 H1238)",   hw: 1200, tw: 12, bt: 360, tt: 20, bb: 300, tb: 18, hRail: 120, aStiff: 1500, brakeType: "plate", Bbr: 800,  tbr: 10, Abr: 32 },
    { id: "GDL9_50",  span: 9.0,  atlas: "20G520", Q: 50,  label: "9m · 50t (20G520参考 H1394)",   hw: 1350, tw: 14, bt: 400, tt: 24, bb: 340, tb: 20, hRail: 130, aStiff: 1500, brakeType: "truss", Bbr: 950,  tbr: 10, Abr: 34 },
    // 12m 柱距（05G514 参考系列）
    { id: "GDL12_10", span: 12.0, atlas: "05G514", Q: 10,  label: "12m · 10t (05G514参考 H1078)",  hw: 1050, tw: 10, bt: 320, tt: 14, bb: 260, tb: 14, hRail: 100, aStiff: 1500, brakeType: "plate", Bbr: 750,  tbr: 8,  Abr: 28 },
    { id: "GDL12_16", span: 12.0, atlas: "05G514", Q: 16,  label: "12m · 16t (05G514参考 H1232)",  hw: 1200, tw: 10, bt: 360, tt: 16, bb: 280, tb: 16, hRail: 120, aStiff: 1500, brakeType: "plate", Bbr: 800,  tbr: 8,  Abr: 32 },
    { id: "GDL12_20", span: 12.0, atlas: "05G514", Q: 20,  label: "12m · 20t (05G514参考 H1334)",  hw: 1300, tw: 12, bt: 380, tt: 18, bb: 300, tb: 16, hRail: 120, aStiff: 1500, brakeType: "plate", Bbr: 850,  tbr: 10, Abr: 34 },
    { id: "GDL12_32", span: 12.0, atlas: "05G514", Q: 32,  label: "12m · 32t (05G514参考 H1488)",  hw: 1450, tw: 12, bt: 400, tt: 20, bb: 320, tb: 18, hRail: 130, aStiff: 1500, brakeType: "truss", Bbr: 1000, tbr: 10, Abr: 36 },
    { id: "GDL12_50", span: 12.0, atlas: "05G514", Q: 50,  label: "12m · 50t (05G514参考 H1696)",  hw: 1650, tw: 14, bt: 450, tt: 24, bb: 360, tb: 22, hRail: 130, aStiff: 1500, brakeType: "truss", Bbr: 1100, tbr: 10, Abr: 44 },
    { id: "GDL12_100",span: 12.0, atlas: "05G514", Q: 100, label: "12m · 100t (05G514参考 H2006)", hw: 1950, tw: 18, bt: 520, tt: 30, bb: 440, tb: 26, hRail: 150, aStiff: 1500, brakeType: "truss", Bbr: 1300, tbr: 12, Abr: 58 }
  ];

  // 对标 PKPM STS 的两阶段吊车梁最轻用钢量截面优化算法
  // 约束：GB 50017 全项验算通过 + 常用钢板厚度序列 + 翼缘外伸宽厚比 + 合理工程高宽比
  function optimizeCraneSection(raw) {
    var base = Object.assign(defaultCraneParams(), raw || {});
    var curRes = calcCrane(base);
    var curA = curRes.sec.A;
    var mat = STEEL_MAT[base.grade] || STEEL_MAT.Q355;
    var epsK = Math.sqrt(235 / mat.fy);
    var isHeavy = base.duty === "A6_A7" || base.duty === "A8";
    var flgOutLim = (isHeavy ? 11.0 : 13.0) * epsK; // 翼缘外伸自由宽度比限值
    var L = Math.max(2.0, num(base.L, 6.0));

    var twStd = isHeavy ? [10, 12, 14, 16, 18, 20, 22, 25] : [8, 10, 12, 14, 16, 18, 20, 22, 25];
    var tfStd = isHeavy ? [12, 14, 16, 18, 20, 22, 25, 28, 30, 32, 36, 40] : [10, 12, 14, 16, 18, 20, 22, 25, 28, 30, 32, 36, 40];
    var btFloor = isHeavy ? 260 : 220; // 保证轨道压板安装空间与侧向刚度
    var bbFloor = isHeavy ? 220 : 180;

    var hwMin = Math.max(400, Math.floor((L * 1000 / 16) / 50) * 50);
    var hwMax = Math.min(2200, Math.ceil((L * 1000 / 6.0) / 50) * 50);
    var hwCoarse = [];
    for (var hc = hwMin; hc <= hwMax; hc += 100) { hwCoarse.push(hc); }
    if (hwCoarse[hwCoarse.length - 1] !== hwMax) { hwCoarse.push(hwMax); }

    var bestA = Infinity, bestParams = null, bestRes = null;
    var tested = 0;
    var byHw = {}; // 每个腹板高度保留最轻可行解，供工程师比选

    function checkCand(hw, tw, bt, tt, bb, tb) {
      // 几何合理性与翼缘外伸宽厚比预筛
      if (bb > bt || tb > tt || tt < tw || tb < tw) { return; }
      if (((bt - tw) * 0.5) / tt > flgOutLim + 1e-6) { return; }
      if (((bb - tw) * 0.5) / tb > flgOutLim + 1e-6) { return; }
      var A = bt * tt + hw * tw + bb * tb;
      if (A >= bestA && byHw[hw] && A >= byHw[hw].A) { return; }
      var aStiff = hw / tw > 80 * epsK ? Math.min(num(base.aStiff, 1500), Math.floor(hw * 1.8 / 50) * 50) : num(base.aStiff, 1500);
      aStiff = Math.max(600, aStiff);
      var cand = Object.assign({}, base, { hw: hw, tw: tw, bt: bt, tt: tt, bb: bb, tb: tb, aStiff: aStiff });
      tested++;
      var r = calcCrane(cand);
      if (!r.ok) { return; }
      if (!byHw[hw] || A < byHw[hw].A) {
        byHw[hw] = { A: A, kgPerM: 0.785 * A / 100, params: cand, res: r };
      }
      if (A < bestA - 1e-6) {
        bestA = A; bestParams = cand; bestRes = r;
      }
    }

    // 阶段1：粗网格全局寻优
    for (var hi = 0; hi < hwCoarse.length; hi++) {
      var hw = hwCoarse[hi];
      var twList = twStd.filter(function (tw) { return hw / tw <= 165 * epsK && hw / tw >= 35; });
      if (!twList.length) { twList = [twStd[twStd.length - 1]]; }
      var btLo = Math.max(btFloor, Math.round((hw * 0.22) / 20) * 20);
      var btHi = Math.min(580, Math.round((hw * 0.48) / 20) * 20);
      for (var ti = 0; ti < twList.length; ti++) {
        var tw = twList[ti];
        for (var bt = btLo; bt <= btHi; bt += 40) {
          var ttMin = Math.max(tw, Math.ceil(((bt - tw) * 0.5) / flgOutLim));
          for (var tti = 0; tti < tfStd.length; tti++) {
            var tt = tfStd[tti];
            if (tt < ttMin) { continue; }
            if (tt > ttMin + 12) { break; }
            var bbLo = Math.max(bbFloor, Math.round((bt * 0.72) / 20) * 20);
            for (var bb = bbLo; bb <= bt; bb += 40) {
              var tbMin = Math.max(tw, Math.ceil(((bb - tw) * 0.5) / flgOutLim));
              for (var tbi = 0; tbi < tfStd.length; tbi++) {
                var tb = tfStd[tbi];
                if (tb < tbMin) { continue; }
                if (tb > tt) { break; }
                checkCand(hw, tw, bt, tt, bb, tb);
              }
            }
          }
        }
      }
    }

    // 阶段2：在阶段1最优高度 ±100mm 邻域按 50mm/20mm 细化打磨
    if (bestParams) {
      var h0 = bestParams.hw;
      var hLo2 = Math.max(400, h0 - 100), hHi2 = Math.min(2200, h0 + 100);
      for (var hw2 = hLo2; hw2 <= hHi2; hw2 += 50) {
        var twMinIdx = Math.max(0, twStd.indexOf(bestParams.tw) - 1);
        var twMaxIdx = Math.min(twStd.length - 1, Math.max(0, twStd.indexOf(bestParams.tw)) + 1);
        for (var t2i = twMinIdx; t2i <= twMaxIdx; t2i++) {
          var tw2 = twStd[t2i];
          if (hw2 / tw2 > 168 * epsK) { continue; }
          var btLo2 = Math.max(btFloor, bestParams.bt - 40), btHi2 = Math.min(600, bestParams.bt + 40);
          for (var bt2 = btLo2; bt2 <= btHi2; bt2 += 20) {
            var ttMin2 = Math.max(tw2, Math.ceil(((bt2 - tw2) * 0.5) / flgOutLim));
            for (var tti2 = 0; tti2 < tfStd.length; tti2++) {
              var tt2 = tfStd[tti2];
              if (tt2 < ttMin2) { continue; }
              if (tt2 > ttMin2 + 10) { break; }
              var bbLo2 = Math.max(bbFloor, bestParams.bb - 40);
              for (var bb2 = bbLo2; bb2 <= bt2; bb2 += 20) {
                var tbMin2 = Math.max(tw2, Math.ceil(((bb2 - tw2) * 0.5) / flgOutLim));
                for (var tbi2 = 0; tbi2 < tfStd.length; tbi2++) {
                  var tb2 = tfStd[tbi2];
                  if (tb2 < tbMin2) { continue; }
                  if (tb2 > tt2) { break; }
                  checkCand(hw2, tw2, bt2, tt2, bb2, tb2);
                }
              }
            }
          }
        }
      }
    }

    var topCandidates = Object.keys(byHw).map(function (k) { return byHw[k]; })
      .sort(function (a, b) { return a.A - b.A; }).slice(0, 3);
    var curKg = 0.785 * curA / 100;
    var optKg = bestParams ? (0.785 * bestA / 100) : curKg;
    var savingPct = (bestParams && curA > 0) ? ((curA - bestA) / curA * 100) : 0;

    return {
      found: !!bestParams,
      bestParams: bestParams,
      bestRes: bestRes,
      currentArea: curA,
      currentKgPerM: curKg,
      optArea: bestParams ? bestA : curA,
      optKgPerM: optKg,
      savingPct: savingPct,
      testedCount: tested,
      topCandidates: topCandidates
    };
  }

  function defaultCraneParams() {
    return {
      duty: "A4_A5",         // 'A1_A3' | 'A4_A5' | 'A6_A7' | 'A8'
      Q: 16,                 // 额定起重量 t
      gTrolley: 0,           // 横行小车自重 t（0=按规范经验自动估算：Q≤50t取0.4Q，>50t取0.3Q）
      Scr: 19.5,             // 吊车跨度 m
      nCranes: 1,            // 参与计算台数 1 / 2
      _craneVendor: "all",   // 吊车库厂商筛选：'all' | 'beiqi' | 'dqdz'
      _craneSeries: "all",   // 吊车库系列筛选：'all' | 'LD' | 'LX' | 'LH' | 'QD' | 'QD6' | 'QDY'
      _craneDuty: "all",     // 吊车库工作制筛选：'all' | 'A1_A3' | 'A4_A5' | 'A6_A7' | 'A8'
      _craneId: "",          // 已选吊车库型号 ID
      _craneNote: "",        // 吊车库选型摘要提示
      Pmax: 145,             // 最大轮压标准值 kN
      Pmin: 48,              // 最小轮压标准值 kN
      Bw: 3.4,               // 同车轮距 K (m)
      Bd: 1.1,               // 两台吊车紧靠时相邻轮距 d = B桥宽 - K轮距 (m)（默认 4.5-3.4=1.1m）
      phiDyn: 1.05,          // 动力系数（重级1.1，中轻级1.05）
      alphaH: 0.10,          // 横向水平制动力系数（软钩 0.08~0.12，硬钩 0.20）
      isHardHook: false,     // 是否硬钩吊车
      // 跨度、荷载与材料
      L: 6.0,                // 吊车梁计算跨度 m
      grade: "Q355",         // 'Q235' | 'Q355' | 'Q390'
      gammaQ: 1.5,           // 吊车活载分项系数
      gammaG: 1.3,           // 自重分项系数
      gTrack: 0.85,          // 轨道及附件自重 kN/m
      hRail: 100,            // 轨道高度 hr mm（如 QU70=120, QU80=130, P38=134）
      // 主梁截面（焊接工字形，支持上下翼缘不等宽）
      hw: 760, tw: 10,
      bt: 280, tt: 14,
      bb: 240, tb: 14,
      aStiff: 1500,          // 横向加劲肋间距 mm
      // 制动结构（PKPM 选项）
      brakeType: "plate",    // 'none' | 'plate' | 'truss'
      Bbr: 650, tbr: 8,      // 制动板宽/厚 mm
      Abr: 24,               // 制动桁架辅助弦杆面积 cm²
      // 疲劳与挠度
      fatigueMode: "auto",   // 'auto' | 'on' | 'off'
      fatigueAllow: 90,      // 容许应力幅 [Δσ] MPa
      deflDenom: 1000        // 竖向挠度限值（GB 50017 附录B：轻800/中1000/重1200）
    };
  }

  // 单台（2轮）或双台（4轮）简支梁影响线精确解析求解（临界荷载定理，零离散误差）
  // 参数 Bd 为两台吊车紧靠时的相邻车轮最小净轮距（d = 桥架总宽 B - 同车轮距 K）
  function solveCraneEnvelope(L, nCranes, Bw, Bd) {
    var offsets = nCranes === 2 ? [0, Bw, Bw + Bd, 2 * Bw + Bd] : [0, Bw];
    var cranes = nCranes === 2 ? [1, 1, 2, 2] : [1, 1];
    var nP = offsets.length;
    var eps = 1e-7;

    function evalMomentState(xLead, critIdx) {
      var xk = xLead + offsets[critIdx];
      if (xk < -eps || xk > L + eps) { return null; }
      xk = clamp(xk, 0, L);
      var R = 0, sumOff = 0, mLeft = 0, sumX = 0;
      var activeList = [];
      for (var i = 0; i < nP; i++) {
        var xi = xLead + offsets[i];
        var inSpan = xi >= -eps && xi <= L + eps;
        if (inSpan) {
          var xc = clamp(xi, 0, L);
          R += 1;
          sumOff += offsets[i];
          sumX += xc;
          if (xc < xk) { mLeft += (xk - xc); }
          var etaM = xc <= xk ? (xc * (L - xk) / L) : (xk * (L - xc) / L);
          activeList.push({ idx: i + 1, crane: cranes[i], off: offsets[i], x: xc, active: true, isCrit: i === critIdx, etaM: etaM });
        } else {
          activeList.push({ idx: i + 1, crane: cranes[i], off: offsets[i], x: xi, active: false, isCrit: false, etaM: 0 });
        }
      }
      if (R < 1) { return null; }
      var xR = sumX / R;
      var RL = R * (L - xR) / L;
      var RR = R - RL;
      var M = RL * xk - mLeft;
      return {
        mUnit: M, xLead: xLead, xk: xk, critIdx: critIdx,
        R: R, xR: xR, RL: RL, RR: RR, etaPeak: xk * (L - xk) / L,
        wheels: activeList
      };
    }

    // 1. 绝对最大弯矩：遍历所有连续子集 [a..b] × 临界轮 k ∈ [a..b]，令 k 与子集合力 R 关于跨中 L/2 对称
    var bestState = null;
    function tryState(st) {
      if (!st) { return; }
      if (!bestState || st.mUnit > bestState.mUnit + 1e-12) { bestState = st; }
    }
    for (var a = 0; a < nP; a++) {
      for (var b = a; b < nP; b++) {
        var cnt = b - a + 1;
        var sumOffSub = 0;
        for (var j = a; j <= b; j++) { sumOffSub += offsets[j]; }
        var offR = sumOffSub / cnt;
        for (var k = a; k <= b; k++) {
          // 令 0.5 * ((xLead + offsets[k]) + (xLead + offR)) = L / 2
          var xLeadSym = 0.5 * (L - offsets[k] - offR);
          tryState(evalMomentState(xLeadSym, k));
        }
      }
    }
    // 补充边界临界点（某轮刚进入 x=0 或刚离开 x=L），防止子集约束截断处出现极值
    for (var bi = 0; bi < nP; bi++) {
      var cands = [-offsets[bi], L - offsets[bi]];
      for (var ci = 0; ci < cands.length; ci++) {
        for (var kc = 0; kc < nP; kc++) { tryState(evalMomentState(cands[ci], kc)); }
      }
    }
    if (!bestState) {
      bestState = evalMomentState(0.5 * L, 0) || { mUnit: L / 4, xLead: L / 2, xk: L / 2, critIdx: 0, R: 1, xR: L / 2, RL: 0.5, RR: 0.5, etaPeak: L / 4, wheels: [] };
    }

    // 2. 最大支座剪力（精确测试各轮紧靠左支座 x=0+）
    var bestV = 0, bestVPos = 0, bestVWheels = [];
    for (var vi = 0; vi < nP; vi++) {
      var xLv = -offsets[vi];
      var vSum = 0, vList = [];
      for (var vj = 0; vj < nP; vj++) {
        var xv = xLv + offsets[vj];
        if (xv >= -eps && xv <= L + eps) {
          var xvc = clamp(xv, 0, L);
          var etaV = (L - xvc) / L;
          vSum += etaV;
          vList.push({ idx: vj + 1, crane: cranes[vj], off: offsets[vj], x: xvc, active: true, etaV: etaV });
        } else {
          vList.push({ idx: vj + 1, crane: cranes[vj], off: offsets[vj], x: xv, active: false, etaV: 0 });
        }
      }
      if (vSum > bestV + 1e-12) { bestV = vSum; bestVPos = xLv; bestVWheels = vList; }
    }

    // 2.5 相邻两跨中间支座反力影响线 ηR（x ∈ [-L, +L]，峰值 1.0 在中支座 x=0，两台吊车分居支座两侧）
    var bestR = 0, bestRPos = 0, bestRPeakIdx = 0, bestRWheels = [];
    for (var ri = 0; ri < nP; ri++) {
      var xLr = -offsets[ri];
      var rSum = 0, rList = [];
      for (var rj = 0; rj < nP; rj++) {
        var xr = xLr + offsets[rj];
        if (xr > -L + eps && xr < L - eps) {
          var etaR = Math.max(0, 1 - Math.abs(xr) / L);
          rSum += etaR;
          rList.push({ idx: rj + 1, crane: cranes[rj], off: offsets[rj], x: xr, active: true, isPeak: rj === ri, etaR: etaR });
        } else {
          rList.push({ idx: rj + 1, crane: cranes[rj], off: offsets[rj], x: xr, active: false, isPeak: false, etaR: 0 });
        }
      }
      if (rSum > bestR + 1e-12) { bestR = rSum; bestRPos = xLr; bestRPeakIdx = ri; bestRWheels = rList; }
    }

    // 3. 单台车跨中挠度影响系数（精确解析候选 + 黄金分割精化）
    function wheelDeflFactor(x, pos) {
      if (x <= 0 || x >= L) { return 0; }
      var b = L - x;
      if (pos <= x) { return b * pos * (L * L - b * b - pos * pos) / (6 * L); }
      return x * (L - pos) * (L * L - x * x - (L - pos) * (L - pos)) / (6 * L);
    }
    var mid = L * 0.5;
    function evalSingleDefl(xl) {
      var d = 0;
      if (xl > 0 && xl < L) { d += wheelDeflFactor(xl, mid); }
      if (xl + Bw > 0 && xl + Bw < L) { d += wheelDeflFactor(xl + Bw, mid); }
      return d;
    }
    var bestDf = 0, bestDPos = mid;
    [mid, mid - Bw, mid - 0.5 * Bw].forEach(function (xc) {
      var d = evalSingleDefl(xc);
      if (d > bestDf) { bestDf = d; bestDPos = xc; }
    });
    for (var di = 0; di <= 200; di++) {
      var xl = -Bw + (L + Bw) * di / 200;
      var df = evalSingleDefl(xl);
      if (df > bestDf) { bestDf = df; bestDPos = xl; }
    }

    return {
      mUnit: bestState.mUnit,
      bestMPos: bestState.xLead,
      bestMX: bestState.xk,
      critIdx: bestState.critIdx,
      xResultant: bestState.xR,
      R: bestState.R,
      RL: bestState.RL,
      RR: bestState.RR,
      etaPeak: bestState.etaPeak,
      mWheels: bestState.wheels,
      vUnit: bestV,
      bestVPos: bestVPos,
      vWheels: bestVWheels,
      rUnit: bestR,
      bestRPos: bestRPos,
      rPeakIdx: bestRPeakIdx,
      rWheels: bestRWheels,
      dUnit: bestDf,
      bestDPos: bestDPos,
      offsets: offsets,
      cranes: cranes
    };
  }

  function calcCrane(raw) {
    var p = Object.assign(defaultCraneParams(), raw || {});
    var duty = CRANE_DUTY[p.duty] || CRANE_DUTY.A4_A5;
    var mat = STEEL_MAT[p.grade] || STEEL_MAT.Q355;
    var tMax = Math.max(num(p.tw, 10), num(p.tt, 14), num(p.tb, 14));
    var f = mat.f17 || mat.f, fv = mat.fv17 || mat.fv;
    var fy = mat.fy;

    var L = Math.max(2.0, num(p.L, 6.0));
    var hw = Math.max(200, num(p.hw, 760));
    var tw = clamp(num(p.tw, 10), 6, 40);
    var bt = Math.max(120, num(p.bt, 280));
    var tt = clamp(num(p.tt, 14), 8, 50);
    var bb = Math.max(120, num(p.bb, 240));
    var tb = clamp(num(p.tb, 14), 8, 50);
    var H = hw + tt + tb;

    // 组合主梁（支持不等宽翼缘）形心轴、Ix、Wx1/Wx2、Sx、Iy、Wy
    var At = bt * tt, Aw = hw * tw, Ab = bb * tb;
    var A = At + Aw + Ab;
    var yt = tt * 0.5, yw = tt + hw * 0.5, yb = tt + hw + tb * 0.5;
    var yc = (At * yt + Aw * yw + Ab * yb) / A; // 距上翼缘顶面
    var Ix = (bt * Math.pow(tt, 3) / 12 + At * Math.pow(yc - yt, 2)) +
             (tw * Math.pow(hw, 3) / 12 + Aw * Math.pow(yc - yw, 2)) +
             (bb * Math.pow(tb, 3) / 12 + Ab * Math.pow(yc - yb, 2));
    var WxTop = Ix / Math.max(yc, 1);
    var WxBot = Ix / Math.max(H - yc, 1);
    var WxMin = Math.min(WxTop, WxBot);
    var Iy = tt * Math.pow(bt, 3) / 12 + hw * Math.pow(tw, 3) / 12 + tb * Math.pow(bb, 3) / 12;
    var WyTop = (tt * Math.pow(bt, 3) / 12) / (bt * 0.5);
    // 腹板中和轴处面积矩 Sx
    var hAbove = Math.max(0, yc - tt);
    var Sx = At * (yc - yt) + (hAbove * tw) * (hAbove * 0.5);

    // 水平制动结构组合惯性矩 Iyb 与 Wyb（T 形：上翼缘 + 制动板/桁架）
    var brakeType = p.brakeType === "none" ? "none" : (p.brakeType === "truss" ? "truss" : "plate");
    var Bbr = Math.max(200, num(p.Bbr, 650)), tbr = Math.max(6, num(p.tbr, 8));
    var Abr = Math.max(5, num(p.Abr, 24)) * 100; // mm²
    var Iyb = tt * Math.pow(bt, 3) / 12;
    var Wyb = Iyb / (bt * 0.5);
    if (brakeType === "plate") {
      var Apl = Bbr * tbr;
      var xbr = (Apl * (Bbr * 0.5) + At * (Bbr + bt * 0.5)) / (Apl + At);
      Iyb = (tbr * Math.pow(Bbr, 3) / 12 + Apl * Math.pow(xbr - Bbr * 0.5, 2)) +
            (tt * Math.pow(bt, 3) / 12 + At * Math.pow(Bbr + bt * 0.5 - xbr, 2));
      Wyb = Iyb / Math.max(Bbr + bt - xbr, xbr, 1);
    } else if (brakeType === "truss") {
      var Itr = Abr * Math.pow(Bbr, 2) * 0.65;
      Iyb = tt * Math.pow(bt, 3) / 12 + Itr;
      Wyb = Iyb / Math.max(Bbr * 0.5 + bt * 0.5, 1);
    }

    // 移动轮压影响线包络（竖向 & 横向刹车）
    var Pmax = Math.max(10, num(p.Pmax, 145));
    var Q = Math.max(1, num(p.Q, 16));
    var gTrolleyAuto = Q <= 50 ? 0.4 * Q : 0.3 * Q;
    var gTrolleyUse = num(p.gTrolley, 0) > 0 ? num(p.gTrolley, 0) : gTrolleyAuto;
    var nCranes = num(p.nCranes, 1) >= 2 ? 2 : 1;
    var Bw = Math.max(0.8, num(p.Bw, 3.4));
    var Bd = Math.max(0.4, num(p.Bd, 1.1));
    var phiDyn = Math.max(1.0, num(p.phiDyn, duty.phiDyn));
    var alphaH = p.isHardHook ? 0.20 : clamp(num(p.alphaH, 0.10), 0.05, 0.25);
    var gQ = num(p.gammaQ, 1.5), gG = num(p.gammaG, 1.3);
    var sw = 78.5 * A * 1e-6 + Math.max(0, num(p.gTrack, 0.85)); // 自重 + 轨道 kN/m

    // GB 50009-2012 §6.2.2：多台吊车折减系数仅用于排架，计算吊车梁本身时不折减（取 1.00）
    var env = solveCraneEnvelope(L, nCranes, Bw, Bd);
    var MmaxK = Pmax * env.mUnit;                    // 标准值（不乘动力系数）
    var MmaxD = gQ * phiDyn * MmaxK + gG * sw * L * L / 8;
    var VmaxD = gQ * phiDyn * Pmax * env.vUnit + gG * sw * L / 2;

    // 单轮横向水平制动力（GB 50009-2012 §6.1.2：Tk = alphaH * (Q + g小车) * 9.81 / 4）
    var Tk = alphaH * (Q + gTrolleyUse) * 9.81 / 4; // kN per wheel
    var envSingle = solveCraneEnvelope(L, 1, Bw, Bd);
    // 强度与稳定：横向水平制动力随参与计算台数（1或2台）同向最不利叠加
    var MyK = Tk * env.mUnit;
    var MyD = gQ * MyK;

    // 1. 强度验算：弯曲正应力、剪应力、局部承压应力 σc、折算应力 σeq（GB 50017 §6.1）
    var gammaX = 1.05, gammaY = 1.0;
    var sigX = MmaxD * 1e6 / (gammaX * WxMin);
    var sigY = MyD * 1e6 / (gammaY * Wyb);
    var sigTot = sigX + sigY;
    var tau = VmaxD * Sx * 1e3 / (Ix * tw);
    var hr = Math.max(40, num(p.hRail, 100));
    var lz = 2 * (hr + tt); // 集中轮压有效承压长度（近似 GB 50017 §6.1.5）
    var psiLoc = p.duty === "A6_A7" || p.duty === "A8" ? 1.35 : 1.0;
    var sigC = gQ * psiLoc * phiDyn * Pmax * 1e3 / (tw * lz);
    var sigAtWebTop = MmaxD * 1e6 / (Ix / Math.max(yc - tt, 1)) + MyD * 1e6 / Wyb;
    var sigEq = Math.sqrt(sigAtWebTop * sigAtWebTop + sigC * sigC - sigAtWebTop * sigC + 3 * tau * tau);

    var strOk = (sigTot <= f + 1e-6) && (tau <= fv + 1e-6) && (sigC <= f + 1e-6) && (sigEq <= 1.1 * f + 1e-6);

    // 2. 整体稳定验算（受压上翼缘，有制动结构则视为侧向充分约束 φb=1.0）
    var phiB = brakeType !== "none" ? 1.0 : calcPhiB(L * 1000, H, bt, tt, fy, { A: A, Wx: WxMin, iy: Math.sqrt(Iy / A) });
    var etaStab = (MmaxD * 1e6 / (phiB * WxTop) + MyD * 1e6 / Wyb) / f;
    var stabOk = etaStab <= 1.0 + 1e-6;

    // 3. 腹板局部稳定（高厚比与加劲肋间距校验 GB 50017 §6.3）
    var hwOverTw = hw / tw;
    var epsK = Math.sqrt(235 / fy);
    var limNoStiff = 80 * epsK;
    var needStiff = hwOverTw > limNoStiff;
    var aStiff = Math.max(400, num(p.aStiff, 1500));
    var aLim = 2.0 * hw;
    var locOk = (!needStiff) || (aStiff <= aLim + 1e-6 && hwOverTw <= 170 * epsK);

    // 4. 疲劳验算（GB 50017 第16章）
    var doFatigue = p.fatigueMode === "on" || (p.fatigueMode === "auto" && duty.fatigueAuto);
    var alphaF = p.isHardHook ? 1.0 : duty.alphaF;
    var dSig = (Pmax * envSingle.mUnit * 1e6) / WxBot; // 下翼缘受拉应力幅（近似按最大轮压单台）
    var dSigEff = alphaF * dSig;
    var fatAllow = Math.max(30, num(p.fatigueAllow, 90));
    var fatOk = !doFatigue || (dSigEff <= fatAllow + 1e-6);

    // 5. 竖向与横向挠度（GB 50017 附录B：按一台最大吊车标准值，不乘动力系数）
    var dDen = Math.max(300, num(p.deflDenom, duty.deflDenom));
    var effDen = L > 12 ? dDen / 0.9 : dDen;
    var vAllow = L * 1000 / effDen;
    var vVert = (Pmax * 1e3 * envSingle.dUnit * 1e9) / (E * Ix); // mm
    var uLat = (Tk * 1e3 * envSingle.dUnit * 1e9) / (E * Iyb);  // mm
    var uAllow = L * 1000 / 2200;
    var checkLat = p.duty === "A6_A7" || p.duty === "A8";
    var deflOk = (vVert <= vAllow + 1e-6) && (!checkLat || uLat <= uAllow + 1e-6);

    var checks = [
      { id: "sig",   name: "弯曲+制动组合正应力",       val: fx(sigTot, 1) + " MPa", lim: fx(f, 1) + " MPa", ratio: sigTot / f, ok: sigTot <= f + 1e-6 },
      { id: "tau",   name: "腹板剪应力验算",           val: fx(tau, 1) + " MPa",    lim: fx(fv, 1) + " MPa", ratio: tau / fv, ok: tau <= fv + 1e-6 },
      { id: "sigc",  name: "轮压局部承压应力 σc",      val: fx(sigC, 1) + " MPa",   lim: fx(f, 1) + " MPa", ratio: sigC / f, ok: sigC <= f + 1e-6 },
      { id: "sigeq", name: "折算应力 σeq ≤ 1.1f",      val: fx(sigEq, 1) + " MPa",  lim: fx(1.1 * f, 1) + " MPa", ratio: sigEq / (1.1 * f), ok: sigEq <= 1.1 * f + 1e-6 },
      { id: "stab",  name: "整体稳定 (φb)",            val: "η=" + fx(etaStab, 3),  lim: "≤1.000", ratio: etaStab, ok: stabOk },
      { id: "local", name: "腹板高厚比与加劲肋",       val: "hw/tw=" + fx(hwOverTw, 0) + (needStiff ? (" a=" + fx(aStiff, 0)) : ""), lim: needStiff ? ("a≤" + fx(aLim, 0)) : ("≤" + fx(limNoStiff, 0)), ratio: needStiff ? Math.max(aStiff / aLim, hwOverTw / (170 * epsK)) : (hwOverTw / limNoStiff), ok: locOk },
      { id: "fat",   name: "疲劳应力幅 (第16章)",      val: doFatigue ? (fx(dSigEff, 1) + " MPa") : "免验算", lim: fx(fatAllow, 0) + " MPa", ratio: doFatigue ? (dSigEff / fatAllow) : 0, ok: fatOk },
      { id: "defl-v",name: "竖向挠度 (GB50017 附录B)", val: fx(vVert, 2) + " mm",   lim: fx(vAllow, 1) + " mm (L/" + fx(effDen, 0) + ")", ratio: vVert / vAllow, ok: vVert <= vAllow + 1e-6 }
    ];
    if (checkLat) {
      checks.push({ id: "defl-h", name: "横向制动挠度 (重级)", val: fx(uLat, 2) + " mm", lim: fx(uAllow, 1) + " mm (L/2200)", ratio: uLat / uAllow, ok: uLat <= uAllow + 1e-6 });
    }
    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!strOk) { advices.push("吊车梁强度或折算应力超限（σ=" + fx(sigTot, 0) + " / σeq=" + fx(sigEq, 0) + " MPa），建议增大腹板高度/厚度或提高钢材等级。"); }
    if (!stabOk) { advices.push("整体侧扭失稳超限（η=" + fx(etaStab, 2) + "），建议增设制动板/制动桁架或加宽受压上翼缘。"); }
    if (!locOk) { advices.push("腹板高厚比 hw/tw=" + fx(hwOverTw, 0) + "，请按间距 ≤2hw 布置横向加劲肋或加厚腹板。"); }
    if (!fatOk) { advices.push("疲劳应力幅 αf·Δσ=" + fx(dSigEff, 1) + " > " + fatAllow + " MPa，建议增大下翼缘厚度或改善焊缝构造等级。"); }
    if (!deflOk) { advices.push("挠度超限（竖向 " + fx(vVert, 2) + "/" + fx(vAllow, 1) + (checkLat ? ("，横向 " + fx(uLat, 2) + "/" + fx(uAllow, 1)) : "") + "mm），请增大梁高或加强制动结构。"); }
    if (advices.length === 0) { advices.push("吊车梁强度、局部承压、折算应力、稳定、疲劳与挠度均满足 GB 50017-2017 要求。"); }

    return {
      memberType: "crane",
      params: p, duty: duty, mat: mat, f: f, fv: fv, fy: fy, epsK: epsK,
      sec: { H: H, hw: hw, tw: tw, bt: bt, tt: tt, bb: bb, tb: tb, A: A, At: At, Aw: Aw, Ab: Ab, Sx: Sx, Ix: Ix, Iy: Iy, Iyb: Iyb, WxTop: WxTop, WxBot: WxBot, WxMin: WxMin, Wyb: Wyb, yc: yc, brakeType: brakeType, Bbr: Bbr, tbr: tbr },
      geom: { L: L, nCranes: nCranes, Bw: Bw, Bd: Bd, aStiff: aStiff, hr: hr },
      loads: { Pmax: Pmax, Tk: Tk, sw: sw, phiDyn: phiDyn, alphaH: alphaH, gQ: gQ, gG: gG, psiLoc: psiLoc, gTrolley: gTrolleyUse, gTrolleyAuto: num(p.gTrolley, 0) <= 0 },
      forces: { MmaxK: MmaxK, MmaxD: MmaxD, VmaxD: VmaxD, MyK: MyK, MyD: MyD, env: env, envSingle: envSingle },
      strength: { sigX: sigX, sigY: sigY, sigTot: sigTot, sigAtWebTop: sigAtWebTop, tau: tau, sigC: sigC, sigEq: sigEq, lz: lz, ok: strOk },
      stability: { phiB: phiB, etaStab: etaStab, ok: stabOk },
      local: { hwOverTw: hwOverTw, limNoStiff: limNoStiff, needStiff: needStiff, aLim: aLim, ok: locOk },
      fatigue: { enabled: doFatigue, alphaF: alphaF, dSig: dSig, dSigEff: dSigEff, allow: fatAllow, ok: fatOk },
      defl: { vVert: vVert, vAllow: vAllow, uLat: uLat, uAllow: uAllow, denom: effDen, checkLat: checkLat, ok: deflOk },
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  function renderCraneSVG(res, pal, viewMode) {
    var g = res.geom, s = res.sec, f = res.forces, ld = res.loads, ev = f.env;
    var isLight = pal.bg === "#f7f9fe";
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var loadC = pal.load || "#fb923c", rebarC = pal.rebarMain || "#f87171";
    var c2Col = isLight ? "#0284c7" : "#38bdf8";
    var pillBg = isLight ? "rgba(255,255,255,0.9)" : "rgba(24,29,44,0.88)";

    // 左图（440×308）：① 吊车梁最不利轮压与合力R对称布置 + ② 弯矩影响线 ηM(x) + ③ 支座剪力影响线 ηV(x)
    var W1 = 440, H1 = 308;
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg">';
    left += '<rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    left += '<text x="12" y="18" fill="' + pal.dim + '" font-size="11" font-weight="700">影响线与最不利轮压位置（' + g.nCranes + '台 · L=' + fx(g.L, 1) + 'm · ' + res.duty.label + '）</text>';

    var x0 = 46, x1 = 408, spanW = x1 - x0;
    var mapX = function (xm) { return x0 + clamp(xm / g.L, 0, 1) * spanW; };
    var yB = 82;

    // 跨中对称轴 L/2 虚线
    var xMid = mapX(g.L * 0.5);
    left += '<line x1="' + xMid.toFixed(1) + '" y1="32" x2="' + xMid.toFixed(1) + '" y2="188" stroke="' + pal.dim + '" stroke-width="0.8" stroke-dasharray="3,3" stroke-opacity="0.6"/>';
    left += '<text x="' + xMid.toFixed(1) + '" y="33" text-anchor="middle" fill="' + pal.dim + '" font-size="10">L/2</text>';

    // 吊车梁 + 轨道 + 支座
    left += '<rect x="' + x0 + '" y="' + (yB - 7) + '" width="' + spanW + '" height="14" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.2"/>';
    left += '<line x1="' + x0 + '" y1="' + (yB - 9) + '" x2="' + x1 + '" y2="' + (yB - 9) + '" stroke="' + pal.accent + '" stroke-width="2.2"/>';
    left += '<polygon points="' + x0 + ',' + (yB + 7) + ' ' + (x0 - 7) + ',' + (yB + 17) + ' ' + (x0 + 7) + ',' + (yB + 17) + '" fill="none" stroke="' + pal.text + '" stroke-width="1.2"/>';
    left += '<polygon points="' + x1 + ',' + (yB + 7) + ' ' + (x1 - 7) + ',' + (yB + 17) + ' ' + (x1 + 7) + ',' + (yB + 17) + '" fill="none" stroke="' + pal.text + '" stroke-width="1.2"/>';

    // 合力 R 位置指示箭头（虚线红色，显示与临界轮关于 L/2 对称）
    var xRpx = mapX(ev.xResultant);
    left += '<line x1="' + xRpx.toFixed(1) + '" y1="39" x2="' + xRpx.toFixed(1) + '" y2="' + (yB - 13) + '" stroke="' + rebarC + '" stroke-width="1.2" stroke-dasharray="3,2"/>';
    left += '<polygon points="' + xRpx.toFixed(1) + ',' + (yB - 10) + ' ' + (xRpx - 3).toFixed(1) + ',' + (yB - 17) + ' ' + (xRpx + 3).toFixed(1) + ',' + (yB - 17) + '" fill="' + rebarC + '"/>';
    left += '<text x="' + xRpx.toFixed(1) + '" y="48" text-anchor="middle" fill="' + rebarC + '" font-size="10" font-weight="700">R</text>';

    // 真实活跃车轮（1#橙色 / 2#蓝色）
    var mWheels = ev.mWheels || [];
    var actM = mWheels.filter(function (w) { return w.active; });
    actM.forEach(function (w) {
      var px = mapX(w.x);
      var col = w.crane === 2 ? c2Col : loadC;
      left += '<circle cx="' + px.toFixed(1) + '" cy="' + (yB - 16) + '" r="5.5" fill="' + col + '" fill-opacity="0.28" stroke="' + col + '" stroke-width="1.4"/>';
      left += '<line x1="' + px.toFixed(1) + '" y1="53" x2="' + px.toFixed(1) + '" y2="' + (yB - 22) + '" stroke="' + col + '" stroke-width="1.4"/>';
      left += '<polygon points="' + px.toFixed(1) + ',' + (yB - 21) + ' ' + (px - 2.8).toFixed(1) + ',' + (yB - 27) + ' ' + (px + 2.8).toFixed(1) + ',' + (yB - 27) + '" fill="' + col + '"/>';
      var lbl = (g.nCranes === 2 ? (w.crane + "#") : "") + "P" + w.idx;
      left += '<text x="' + px.toFixed(1) + '" y="50" text-anchor="middle" fill="' + col + '" font-size="10" font-weight="600">' + lbl + '</text>';
    });

    // ② 弯矩影响线 ηM(x)（顶点在临界轮 xk，纵坐标 ηpeak = xk(L-xk)/L）
    var yM0 = 122, mH = 54;
    var xKpx = mapX(ev.bestMX);
    var etaPeak = Math.max(ev.etaPeak || (g.L * 0.25), 1e-4);
    var mapYM = function (eta) { return yM0 + clamp(eta / etaPeak, 0, 1) * mH; };
    left += '<text x="10" y="' + (yM0 + 4) + '" fill="' + pal.accent + '" font-size="10" font-weight="700">ηM</text>';
    left += '<line x1="' + x0 + '" y1="' + yM0 + '" x2="' + x1 + '" y2="' + yM0 + '" stroke="' + pal.dim + '" stroke-width="1"/>';
    left += '<polygon points="' + x0 + ',' + yM0 + ' ' + xKpx.toFixed(1) + ',' + (yM0 + mH).toFixed(1) + ' ' + x1 + ',' + yM0 + '" fill="' + pal.accent + '" fill-opacity="0.16" stroke="' + pal.accent + '" stroke-width="1.8"/>';
    // 各轮在弯矩影响线上的投影圆点与纵坐标值
    actM.forEach(function (w) {
      var px = mapX(w.x), py = mapYM(w.etaM);
      var col = w.crane === 2 ? c2Col : loadC;
      left += '<line x1="' + px.toFixed(1) + '" y1="' + yM0 + '" x2="' + px.toFixed(1) + '" y2="' + py.toFixed(1) + '" stroke="' + col + '" stroke-width="1.1" stroke-dasharray="2,2"/>';
      left += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="3.2" fill="' + col + '" stroke="' + pal.bg + '" stroke-width="0.8"/>';
      var ty = w.isCrit ? (yM0 + mH + 13) : Math.max(yM0 + 13, py - 5);
      var tw = w.isCrit ? 62 : 38;
      var txtVal = w.isCrit ? ("最大 " + fx(w.etaM, 2)) : fx(w.etaM, 2);
      left += '<rect x="' + (px - tw * 0.5).toFixed(1) + '" y="' + (ty - 10).toFixed(1) + '" width="' + tw + '" height="12" rx="2" fill="' + pillBg + '"/>';
      left += '<text x="' + px.toFixed(1) + '" y="' + ty.toFixed(1) + '" text-anchor="middle" fill="' + col + '" font-size="10" font-weight="' + (w.isCrit ? "700" : "600") + '">' + txtVal + '</text>';
    });
    left += '<text x="' + x1 + '" y="' + (yM0 - 4) + '" text-anchor="end" fill="' + pal.accent + '" font-size="10" font-weight="600">ΣηM=' + fx(ev.mUnit, 3) + 'm (xk=' + fx(ev.bestMX, 2) + 'm)</text>';

    // ③ 相邻两跨中间支座反力影响线 ηR(x)（x ∈ [-L, +L]，峰值 1.00 在中支座 x=0，两台吊车分居支座两侧）
    var yR0 = 212, rH = 42;
    var xMidR = 0.5 * (x0 + x1);
    var mapXR = function (xm) { return xMidR + clamp(xm / g.L, -1, 1) * (spanW * 0.5); };
    var mapYR = function (eta) { return yR0 + clamp(eta, 0, 1) * rH; };
    left += '<text x="10" y="' + (yR0 + 4) + '" fill="' + pal.ok + '" font-size="10" font-weight="700">ηR</text>';
    left += '<line x1="' + x0 + '" y1="' + yR0 + '" x2="' + x1 + '" y2="' + yR0 + '" stroke="' + pal.dim + '" stroke-width="1"/>';
    // 两跨对称三角形影响线（左跨 -L→0 上升，右跨 0→+L 下降）
    left += '<polygon points="' + x0 + ',' + yR0 + ' ' + xMidR.toFixed(1) + ',' + (yR0 + rH).toFixed(1) + ' ' + x1 + ',' + yR0 + '" fill="' + pal.ok + '" fill-opacity="0.14" stroke="' + pal.ok + '" stroke-width="1.7"/>';
    // 中间支座竖向虚线与小支座三角
    left += '<line x1="' + xMidR.toFixed(1) + '" y1="' + (yR0 - 5) + '" x2="' + xMidR.toFixed(1) + '" y2="' + (yR0 + rH + 2) + '" stroke="' + pal.dim + '" stroke-width="0.9" stroke-dasharray="3,2"/>';
    left += '<polygon points="' + xMidR.toFixed(1) + ',' + (yR0 - 1) + ' ' + (xMidR - 5).toFixed(1) + ',' + (yR0 - 7) + ' ' + (xMidR + 5).toFixed(1) + ',' + (yR0 - 7) + '" fill="' + pal.ok + '" fill-opacity="0.65"/>';
    var actR = (ev.rWheels || []).filter(function (w) { return w.active; });
    actR.forEach(function (w) {
      var px = mapXR(w.x), py = mapYR(w.etaR);
      var col = w.crane === 2 ? c2Col : loadC;
      left += '<line x1="' + px.toFixed(1) + '" y1="' + yR0 + '" x2="' + px.toFixed(1) + '" y2="' + py.toFixed(1) + '" stroke="' + col + '" stroke-width="1.1" stroke-dasharray="2,2"/>';
      left += '<circle cx="' + px.toFixed(1) + '" cy="' + py.toFixed(1) + '" r="3.1" fill="' + col + '" stroke="' + pal.bg + '" stroke-width="0.7"/>';
      var lblR = (g.nCranes === 2 ? (w.crane + "#") : "") + "P" + w.idx;
      left += '<text x="' + px.toFixed(1) + '" y="' + (yR0 - 3) + '" text-anchor="middle" fill="' + col + '" font-size="10" font-weight="600">' + lblR + '</text>';
    });
    left += '<text x="' + xMidR.toFixed(1) + '" y="' + (yR0 + rH + 12) + '" text-anchor="middle" fill="' + pal.ok + '" font-size="10" font-weight="600">中支座 1.00（ΣηR=' + fx(ev.rUnit, 3) + '）</text>';
    left += '<text x="' + x0 + '" y="' + (yR0 + 13) + '" fill="' + pal.dim + '" font-size="10">-L</text>';
    left += '<text x="' + x1 + '" y="' + (yR0 + 13) + '" text-anchor="end" fill="' + pal.dim + '" font-size="10">+L</text>';

    // 底部汇总条（独立留白区）
    left += '<text x="' + (W1 * 0.5) + '" y="281" text-anchor="middle" fill="' + pal.accent + '" font-size="10.4" font-weight="700">Md=' + fx(f.MmaxD, 1) + ' kN·m · Vd=' + fx(f.VmaxD, 1) + ' kN (ΣηV=' + fx(ev.vUnit, 2) + ') · My=' + fx(f.MyD, 2) + '</text>';
    left += '<text x="' + (W1 * 0.5) + '" y="298" text-anchor="middle" fill="' + pal.dim + '" font-size="10">v=' + fx(res.defl.vVert, 2) + 'mm (限 ' + fx(res.defl.vAllow, 1) + 'mm) · Dmax=' + fx(ld.Pmax * ev.rUnit, 1) + 'kN · 轮距 ' + fx(g.Bw, 2) + (g.nCranes === 2 ? (' / 相邻' + fx(g.Bd, 2)) : '') + 'm</text>';
    left += '</svg>';

    // 右图：焊接吊车梁 + 轨道 + 制动板/桁架截面
    var W2 = 280, H2 = 308;
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg">';
    right += '<rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';
    right += '<text x="12" y="18" fill="' + pal.dim + '" font-size="11" font-weight="700">吊车梁组合截面（H=' + fx(s.H, 0) + 'mm）</text>';
    var sc = Math.min(168 / s.H, 118 / Math.max(s.bt, s.bb));
    var hs = s.H * sc, bts = s.bt * sc, bbs = s.bb * sc, tts = Math.max(5, s.tt * sc), tbs = Math.max(5, s.tb * sc), tws = Math.max(3.5, s.tw * sc);
    var cx = s.brakeType === "none" ? (W2 * 0.5) : 108, yT = 76;
    right += '<rect x="' + (cx - bts / 2) + '" y="' + yT + '" width="' + bts + '" height="' + tts + '" fill="' + pal.accent + '"/>';
    right += '<rect x="' + (cx - tws / 2) + '" y="' + (yT + tts) + '" width="' + tws + '" height="' + (hs - tts - tbs) + '" fill="' + pal.accent + '"/>';
    right += '<rect x="' + (cx - bbs / 2) + '" y="' + (yT + hs - tbs) + '" width="' + bbs + '" height="' + tbs + '" fill="' + pal.accent + '"/>';
    right += '<rect x="' + (cx - 11) + '" y="' + (yT - 16) + '" width="22" height="16" fill="' + concS + '" stroke="' + pal.text + '" stroke-width="0.9"/>';
    if (s.brakeType !== "none") {
      var brW = 92;
      right += '<rect x="' + (cx + bts / 2) + '" y="' + (yT + 1) + '" width="' + brW + '" height="7" fill="' + pal.ok + '" fill-opacity="0.72"/>';
      right += '<text x="' + (cx + bts / 2 + brW / 2) + '" y="' + (yT - 6) + '" text-anchor="middle" fill="' + pal.ok + '" font-size="10.2" font-weight="600">' + (s.brakeType === "truss" ? "制动桁架" : "制动板") + '</text>';
    }
    right += '<text x="' + (W2 * 0.5) + '" y="279" text-anchor="middle" fill="' + pal.text + '" font-size="10.4" font-weight="700">A=' + fx(s.A / 100, 1) + 'cm² · Ix=' + fx(s.Ix / 1e4, 0) + 'cm⁴</text>';
    right += '<text x="' + (W2 * 0.5) + '" y="297" text-anchor="middle" fill="' + rebarC + '" font-size="10">上' + s.bt + '×' + s.tt + ' · 腹' + s.hw + '×' + s.tw + ' · 下' + s.bb + '×' + s.tb + '</text>';
    right += '</svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  function renderCraneKpi(r) {
    return [
      { sec: "sec-str",   label: "弯曲/折算应力", val: fx(r.strength.sigTot, 0) + " / " + fx(r.strength.sigEq, 0), sub: "f=" + r.f + " / 1.1f=" + fx(1.1 * r.f, 0) + " MPa", ok: r.strength.ok },
      { sec: "sec-stab",  label: "整体稳定 (φb)", val: "η=" + fx(r.stability.etaStab, 3), sub: "φb=" + fx(r.stability.phiB, 2) + " · " + r.sec.brakeType, ok: r.stability.ok },
      { sec: "sec-local", label: "腹板高厚比",    val: fx(r.local.hwOverTw, 0), sub: r.local.needStiff ? ("需加劲肋 a≤" + fx(r.local.aLim, 0)) : "免设加劲肋", ok: r.local.ok },
      { sec: "sec-fat",   label: "疲劳应力幅",    val: r.fatigue.enabled ? (fx(r.fatigue.dSigEff, 1) + " MPa") : "免验算", sub: "限值 " + fx(r.fatigue.allow, 0) + " MPa (αf=" + r.fatigue.alphaF + ")", ok: r.fatigue.ok },
      { sec: "sec-defl",  label: "竖向挠度验算",  val: fx(r.defl.vVert, 2) + " mm", sub: "限值 " + fx(r.defl.vAllow, 1) + "mm (L/" + fx(r.defl.denom, 0) + ")", ok: r.defl.ok }
    ];
  }

  function renderCraneCalcHtml(r, mode) {
    var p = r.params, s = r.sec, g = r.geom, ld = r.loads, f = r.forces, st = r.strength, sb = r.stability, lc = r.local, ft = r.fatigue, df = r.defl;
    var isDetail = (mode === "detail");
    var maxEta = Math.max.apply(null, r.checks.map(function (ck) { return ck.ratio || 0; }));
    var brakeTxt = s.brakeType === "truss" ? ("制动桁架 B=" + s.Bbr + "mm, Abr=" + p.Abr + "cm²") : (s.brakeType === "plate" ? ("制动板 " + s.Bbr + "×" + s.tbr + "mm") : "无制动结构");
    var secTxt = "H=" + fx(s.H, 0) + " (上" + s.bt + "×" + s.tt + " / 腹" + s.hw + "×" + s.tw + " / 下" + s.bb + "×" + s.tb + ")";
    var h = [];

    h.push('<div class="tbx-doc-title"><h2>工业吊车梁设计' + (isDetail ? "详细" : "简明") + '计算书</h2>' +
      '<span class="tbx-badge ' + (r.ok ? "ok" : "fail") + '">' + (r.ok ? ("✔ 全部 " + r.checks.length + " 项满足") : ("✘ " + r.failCount + " 项不满足")) + '</span></div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>GB 50017-2017 · GB 50009-2012</span><span><b>构件：</b>' + esc(r.duty.label) + ' · Q=' + p.Q + 't · ' + esc(p.grade) + ' · ηmax=' + fx(maxEta, 3) + '</span></div>');

    if (!isDetail) {
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计概况</h3><table class="tbx-tbl"><tbody>' +
        '<tr><th>工作级别 / 跨度</th><td>' + esc(r.duty.label) + ' · Q=' + p.Q + 't · L=' + fx(g.L, 2) + 'm (' + g.nCranes + '台)</td><th>制动结构</th><td>' + esc(brakeTxt) + '</td></tr>' +
        '<tr><th>主梁截面</th><td><b>' + esc(secTxt) + '</b></td><th>钢材强度</th><td>' + esc(p.grade) + ' (f=' + r.f + ' / fv=' + r.fv + ' MPa)</td></tr>' +
        '<tr><th>轮压与参数</th><td>Pmax=' + fx(ld.Pmax, 1) + 'kN · Bw=' + fx(g.Bw, 2) + 'm · φ=' + fx(ld.phiDyn, 2) + ' · Tk=' + fx(ld.Tk, 1) + 'kN</td><th>控制内力</th><td>Md=' + fx(f.MmaxD, 1) + ' · Vd=' + fx(f.VmaxD, 1) + ' · My=' + fx(f.MyD, 2) + '</td></tr>' +
        '</tbody></table></div>');
      h.push('<div class="tbx-sec" id="sec-str"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">应力比</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' + (r.ok ? ("✔ 吊车梁全部 " + r.checks.length + " 项验算通过") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div><ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    // ===== 详细审核级计算书（8章，可逐项手工复核） =====
    var tMax = Math.max(s.tw, s.tt, s.tb);
    var WxWebTop = s.Ix / Math.max(s.yc - s.tt, 1);
    var swSteel = 78.5 * s.A * 1e-6;
    var gTrack = Math.max(0, num(p.gTrack, 0.85));
    var Msw = ld.gG * ld.sw * g.L * g.L / 8;
    var Vsw = ld.gG * ld.sw * g.L / 2;

    h.push('<div class="tbx-sec" id="sec-mat"><h3>一、设计依据与材料强度参数</h3><div class="tbx-formula-box">' +
      eqStep("1. 钢材牌号与强度设计值", "GB 50017-2017 表4.4.1", [
        '牌号 <b>' + esc(p.grade) + '</b>，最大板厚 <code>t_max=' + fx(tMax, 1) + ' mm</code>，屈服强度 <code>fy=' + r.fy + ' MPa</code>，钢号修正系数 <code>εk = √(235/fy) = √(235/' + r.fy + ') = <b>' + fx(r.epsK, 3) + '</b></code>',
        '抗弯/拉/压设计值 <code>f = <b>' + r.f + ' MPa</b></code>，抗剪设计值 <code>fv = <b>' + r.fv + ' MPa</b></code>，弹性模量 <code>E = 2.06×10⁵ MPa</code>'
      ]) +
      eqStep("2. 吊车工作制与分项系数", "GB 50009-2012 §6.1 / GB 50017", [
        '工作级别：<b>' + esc(r.duty.label) + '</b>（' + (p.isHardHook ? '硬钩' : '软钩') + '），动力系数 <code>φ=' + fx(ld.phiDyn, 2) + '</code>，水平制动系数 <code>αh=' + fx(ld.alphaH, 2) + '</code>，局部承压增大系数 <code>ψ=' + fx(ld.psiLoc, 2) + '</code>',
        '荷载分项系数：吊车活载 <code>γQ=' + fx(ld.gQ, 2) + '</code>，自重恒载 <code>γG=' + fx(ld.gG, 2) + '</code>'
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-sec"><h3>二、焊接不等宽H型钢截面与制动结构特性推导</h3><div class="tbx-formula-box">' +
      eqStep("1. 组合主梁面积与形心轴位置 yc", "材料力学平行移轴公式", [
        '分块面积：上翼缘 <code>At=' + s.bt + '×' + s.tt + '=' + fx(s.At, 0) + ' mm²</code>，腹板 <code>Aw=' + s.hw + '×' + s.tw + '=' + fx(s.Aw, 0) + ' mm²</code>，下翼缘 <code>Ab=' + s.bb + '×' + s.tb + '=' + fx(s.Ab, 0) + ' mm²</code>，总面积 <code>A=<b>' + fx(s.A, 0) + ' mm²</b></code>',
        '总高 <code>H=' + s.hw + '+' + s.tt + '+' + s.tb + '=' + fx(s.H, 0) + ' mm</code>；形心距上翼缘顶面 <code>yc = Σ(Ai·yi)/A = <b>' + fx(s.yc, 1) + ' mm</b></code>，距下翼缘底面 <code>yb = H-yc = <b>' + fx(s.H - s.yc, 1) + ' mm</b></code>'
      ]) +
      eqStep("2. 惯性矩、截面模量与中和轴面积矩", "GB 50017 §6.1", [
        '强轴惯性矩：<code>Ix = Σ(Ii + Ai·(yc-yi)²) = <b>' + fx(s.Ix, 0) + ' mm⁴</b></code>（' + fx(s.Ix / 1e4, 0) + ' cm⁴）',
        '上/下翼缘模量：<code>Wx,top = Ix/yc = ' + fx(s.WxTop, 0) + ' mm³</code>，<code>Wx,bot = Ix/yb = ' + fx(s.WxBot, 0) + ' mm³</code>，控制值 <code>Wx,min = <b>' + fx(s.WxMin, 0) + ' mm³</b></code>',
        '腹板中和轴面积矩：<code>Sx = At·(yc-tt/2) + (yc-tt)²·tw/2 = <b>' + fx(s.Sx, 0) + ' mm³</b></code>',
        '水平制动组合（' + esc(brakeTxt) + '）：<code>Iyb = <b>' + fx(s.Iyb, 0) + ' mm⁴</b></code>（' + fx(s.Iyb / 1e4, 0) + ' cm⁴），<code>Wyb = <b>' + fx(s.Wyb, 0) + ' mm³</b></code>（' + fx(s.Wyb / 1e3, 1) + ' cm³）'
      ]) + '</div></div>');

    var mTblRows = (f.env.mWheels || []).map(function (w) {
      return '<tr><td>' + w.crane + '#-P' + w.idx + (w.isCrit ? ' ★' : '') + '</td><td>' + fx(w.off, 2) + '</td><td>' + fx(w.x, 3) + '</td><td>' + (w.active ? fx(w.etaM, 4) : '—') + '</td><td>' + (w.active ? fx(ld.Pmax * w.etaM, 2) : '跨外') + '</td></tr>';
    }).join("");
    var vTblRows = (f.env.vWheels || []).map(function (w) {
      return '<tr><td>' + w.crane + '#-P' + w.idx + '</td><td>' + fx(w.off, 2) + '</td><td>' + fx(w.x, 3) + '</td><td>' + (w.active ? fx(w.etaV, 4) : '—') + '</td><td>' + (w.active ? fx(ld.Pmax * w.etaV, 2) : '跨外') + '</td></tr>';
    }).join("");
    var rTblRows = (f.env.rWheels || []).map(function (w) {
      return '<tr><td>' + w.crane + '#-P' + w.idx + (w.isPeak ? ' ★' : '') + '</td><td>' + fx(w.off, 2) + '</td><td>' + fx(w.x, 3) + '</td><td>' + (w.active ? fx(w.etaR, 4) : '—') + '</td><td>' + (w.active ? fx(ld.Pmax * w.etaR, 2) : '跨外') + '</td></tr>';
    }).join("");
    h.push('<div class="tbx-sec" id="sec-geom"><h3>三、移动轮压影响线包络与内力计算明细</h3><div class="tbx-formula-box">' +
      eqStep("1. 轮压布置、折减规则与自重线荷载", "GB 50009-2012 §6.1.2 / §6.2.2", [
        '跨度 <code>L=' + fx(g.L, 2) + ' m</code>，参与计算 <b>' + g.nCranes + ' 台</b>，同车轮距 <code>K=' + fx(g.Bw, 2) + ' m</code>' + (g.nCranes === 2 ? ('，两车紧靠相邻净轮距 <code>Bd=B桥宽-K=' + fx(g.Bd, 2) + ' m</code>') : '') + '，轮列偏移 <code>[' + f.env.offsets.map(function (o) { return fx(o, 2); }).join(", ") + '] m</code>',
        '折减规则：依据 <b>GB 50009-2012 §6.2.2</b>，多台吊车折减系数（0.90/0.95）仅用于排架，<b>吊车梁本体取 1.00 不折减</b>。',
        '梁及轨道标准自重：<code>g = 78.5×' + fx(s.A * 1e-6, 4) + ' + ' + fx(gTrack, 2) + ' = ' + fx(swSteel, 2) + ' + ' + fx(gTrack, 2) + ' = <b>' + fx(ld.sw, 2) + ' kN/m</b></code>'
      ]) +
      eqStep("2. 绝对最大弯矩与支座剪力（临界荷载定理精确解析）", "影响线解析解（零离散误差）", [
        '弯矩最不利位置：临界轮 <code>P' + (f.env.critIdx + 1) + '</code> 位于 <code>xk=' + fx(f.env.bestMX, 3) + ' m</code>，活跃轮合力（<code>' + f.env.R + '</code> 轮）位于 <code>xR=' + fx(f.env.xResultant, 3) + ' m</code>（关于跨中 <code>L/2=' + fx(g.L * 0.5, 3) + ' m</code> 对称，首轮 <code>xLead=' + fx(f.env.bestMPos, 3) + ' m</code>）。',
        '影响线叠加系数：<code>ΣηM = <b>' + fx(f.env.mUnit, 4) + ' m</b></code> → <code>Mk = Pmax·ΣηM = ' + fx(ld.Pmax, 1) + '×' + fx(f.env.mUnit, 4) + ' = <b>' + fx(f.MmaxK, 2) + ' kN·m</b></code>',
        '设计最大弯矩：<code>Md = γQ·φ·Mk + γG·g·L²/8 = ' + fx(ld.gQ, 2) + '×' + fx(ld.phiDyn, 2) + '×' + fx(f.MmaxK, 2) + ' + ' + fx(Msw, 2) + ' = <b>' + fx(f.MmaxD, 2) + ' kN·m</b></code>',
        '支座最大剪力（首轮紧靠支座）：<code>ΣηV = <b>' + fx(f.env.vUnit, 4) + '</b></code> → <code>Vd = γQ·φ·Pmax·ΣηV + γG·g·L/2(' + fx(Vsw, 2) + ') = <b>' + fx(f.VmaxD, 2) + ' kN</b></code>',
        '单轮横向制动力（小车重 <code>g小车=' + fx(ld.gTrolley, 2) + ' t</code>' + (ld.gTrolleyAuto ? '，自动估算' : '') + '）：<code>Tk = αh·(Q+g小车)·9.81/4 = ' + fx(ld.alphaH, 2) + '×(' + p.Q + '+' + fx(ld.gTrolley, 2) + ')×9.81/4 = <b>' + fx(ld.Tk, 2) + ' kN</b></code>',
        '横向弯矩（按 <b>' + g.nCranes + ' 台</b>同向制动 <code>ΣηM=' + fx(f.env.mUnit, 4) + ' m</code>）：<code>My,k=' + fx(f.MyK, 2) + ' kN·m</code>，<code>My,d = γQ·My,k = <b>' + fx(f.MyD, 2) + ' kN·m</b></code>'
      ]) + '</div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:6px">' +
      '<table class="tbx-tbl"><thead><tr><th colspan="5">弯矩影响线逐轮核查表（★临界轮，ΣηM=' + fx(f.env.mUnit, 4) + 'm）</th></tr><tr><th>轮号</th><th>偏移(m)</th><th>x(m)</th><th>ηM(m)</th><th>Pmax·ηM</th></tr></thead><tbody>' + mTblRows + '</tbody></table>' +
      '<table class="tbx-tbl"><thead><tr><th colspan="5">剪力影响线逐轮核查表（ΣηV=' + fx(f.env.vUnit, 4) + '）</th></tr><tr><th>轮号</th><th>偏移(m)</th><th>x(m)</th><th>ηV</th><th>Pmax·ηV</th></tr></thead><tbody>' + vTblRows + '</tbody></table>' +
      '</div>' +
      '<table class="tbx-tbl" style="margin-top:6px"><thead><tr><th colspan="5">相邻两跨中间支座反力影响线逐轮核查表 ηR（★置中支座 x=0，两台吊车分居支座两侧，ΣηR=' + fx(f.env.rUnit, 4) + '，Dmax,k=' + fx(ld.Pmax * f.env.rUnit, 2) + ' kN，排架柱可按 GB 50009 表6.2.2 折减）</th></tr><tr><th>轮号</th><th>偏移(m)</th><th>相对中支座 x(m)</th><th>ηR=1-|x|/L</th><th>Pmax·ηR (kN)</th></tr></thead><tbody>' + rTblRows + '</tbody></table></div>');

    h.push('<div class="tbx-sec" id="sec-str"><h3>四、截面强度、局部承压与折算应力验算</h3><div class="tbx-formula-box">' +
      eqStep("1. 弯曲与横向制动组合正应力", "GB 50017-2017 §6.1.1（γx=1.05, γy=1.0）", [
        '<code>σx = Md×10⁶ / (γx·Wx,min) = ' + fx(f.MmaxD, 2) + '×10⁶ / (1.05×' + fx(s.WxMin, 0) + ') = ' + fx(st.sigX, 2) + ' MPa</code>',
        '<code>σy = My,d×10⁶ / Wyb = ' + fx(f.MyD, 2) + '×10⁶ / ' + fx(s.Wyb, 0) + ' = ' + fx(st.sigY, 2) + ' MPa</code>',
        '组合正应力：<code>σ = σx + σy = <b>' + fx(st.sigTot, 2) + ' MPa</b> ≤ f=' + r.f + ' MPa</code> ' + badge(st.sigTot <= r.f + 1e-6)
      ]) +
      eqStep("2. 腹板剪应力", "GB 50017-2017 §6.1.2", [
        '<code>τ = Vd·Sx×10³ / (Ix·tw) = ' + fx(f.VmaxD, 2) + '×' + fx(s.Sx, 0) + '×10³ / (' + fx(s.Ix, 0) + '×' + s.tw + ') = <b>' + fx(st.tau, 2) + ' MPa</b> ≤ fv=' + r.fv + ' MPa</code> ' + badge(st.tau <= r.fv + 1e-6)
      ]) +
      eqStep("3. 轮压局部承压与折算应力", "GB 50017-2017 §6.1.4~6.1.5", [
        '集中荷载有效分布长度：<code>lz = 2·(hr + tt) = 2×(' + g.hr + ' + ' + s.tt + ') = <b>' + fx(st.lz, 0) + ' mm</b></code>',
        '局部承压应力：<code>σc = γQ·ψ·φ·Pmax×10³ / (tw·lz) = ' + fx(ld.gQ, 2) + '×' + fx(ld.psiLoc, 2) + '×' + fx(ld.phiDyn, 2) + '×' + fx(ld.Pmax, 1) + '×10³ / (' + s.tw + '×' + fx(st.lz, 0) + ') = <b>' + fx(st.sigC, 2) + ' MPa</b> ≤ f=' + r.f + ' MPa</code> ' + badge(st.sigC <= r.f + 1e-6),
        '腹板上边缘正应力：<code>σ1 = Md×10⁶/Wx,web + My,d×10⁶/Wyb</code>（<code>Wx,web=' + fx(WxWebTop, 0) + ' mm³</code>）<code>= ' + fx(st.sigAtWebTop, 2) + ' MPa</code>',
        '折算应力：<code>σeq = √(σ1² + σc² - σ1·σc + 3τ²) = <b>' + fx(st.sigEq, 2) + ' MPa</b> ≤ 1.1f=' + fx(1.1 * r.f, 1) + ' MPa</code> ' + badge(st.sigEq <= 1.1 * r.f + 1e-6)
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-stab"><h3>五、整体稳定与腹板局部稳定（加劲肋）验算</h3><div class="tbx-formula-box">' +
      eqStep("1. 整体侧扭屈曲稳定", "GB 50017-2017 §6.2 / 附录C", [
        s.brakeType !== "none" ? ('受压上翼缘与' + esc(brakeTxt) + '刚性连接，阻止侧向位移 → <code>φb = 1.000</code>') : ('无制动结构，按附录C 算得 <code>φb = ' + fx(sb.phiB, 3) + '</code>'),
        '稳定应力比：<code>η = Md×10⁶/(φb·Wx,top·f) + My,d×10⁶/(Wyb·f) = <b>' + fx(sb.etaStab, 3) + '</b> ≤ 1.000</code> ' + badge(sb.ok)
      ]) +
      eqStep("2. 腹板高厚比与横向加劲肋间距", "GB 50017-2017 §6.3", [
        '高厚比：<code>hw/tw = ' + s.hw + '/' + s.tw + ' = <b>' + fx(lc.hwOverTw, 1) + '</b></code>；免设加劲肋限值 <code>80·εk = <b>' + fx(lc.limNoStiff, 1) + '</b></code>',
        lc.needStiff
          ? ('需配置横向加劲肋：当前间距 <code>a=' + fx(g.aStiff, 0) + ' mm ≤ 2hw=' + fx(lc.aLim, 0) + ' mm</code>，且 <code>hw/tw ≤ 170·εk=' + fx(170 * r.epsK, 1) + '</code> ' + badge(lc.ok))
          : ('满足 <code>hw/tw ≤ 80·εk</code>，可免设中间横向加劲肋 ' + badge(lc.ok))
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-fat"><h3>六、疲劳应力幅验算</h3><div class="tbx-formula-box">' +
      eqStep("下翼缘受拉应力幅校核", "GB 50017-2017 第16章 §16.2", [
        ft.enabled
          ? ('单台最大吊车标准弯矩：<code>Mk1 = Pmax·mUnit1 = ' + fx(ld.Pmax, 1) + '×' + fx(f.envSingle.mUnit, 4) + ' = ' + fx(ld.Pmax * f.envSingle.mUnit, 2) + ' kN·m</code><br>' +
             '下翼缘应力幅：<code>Δσ = Mk1×10⁶/Wx,bot = ' + fx(ft.dSig, 2) + ' MPa</code><br>' +
             '计入欠载效应系数 <code>αf=' + fx(ft.alphaF, 2) + '</code>：<code>αf·Δσ = <b>' + fx(ft.dSigEff, 2) + ' MPa</b> ≤ [Δσ]=' + fx(ft.allow, 0) + ' MPa</code> ' + badge(ft.ok))
          : ('当前工作制（' + esc(r.duty.label) + '）按规范第16章一般可免做疲劳验算（可通过参数表强制开启）。')
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-defl"><h3>七、正常使用极限状态 — 竖向与横向挠度验算</h3><div class="tbx-formula-box">' +
      eqStep("单台最大吊车标准值挠度（不计动力系数）", "GB 50017-2017 附录B 表B.1.1", [
        '单台两轮影响系数 <code>dUnit = ' + fx(f.envSingle.dUnit, 4) + ' m³</code>；跨度 <code>L=' + fx(g.L, 2) + ' m</code>' + (g.L > 12 ? '（>12m，限值按 0.9 折减）' : '') + '，有效分母 <code>' + fx(df.denom, 0) + '</code>',
        '竖向挠度：<code>v = Pmax×10³·dUnit×10⁹/(E·Ix) = <b>' + fx(df.vVert, 2) + ' mm</b> ≤ L/' + fx(df.denom, 0) + ' = ' + fx(df.vAllow, 1) + ' mm</code> ' + badge(df.vVert <= df.vAllow + 1e-6),
        df.checkLat
          ? ('横向制动挠度（重级）：<code>u = Tk×10³·dUnit×10⁹/(E·Iyb) = <b>' + fx(df.uLat, 2) + ' mm</b> ≤ L/2200 = ' + fx(df.uAllow, 1) + ' mm</code> ' + badge(df.uLat <= df.uAllow + 1e-6))
          : ('轻/中级工作制规范不强制控横向制动挠度（当前参考值 <code>u=' + fx(df.uLat, 2) + ' mm</code>）。')
      ]) + '</div></div>');

    h.push('<div class="tbx-sec" id="sec-sum"><h3>八、全部验算结论汇总</h3>' +
      '<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">应力比</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' +
      (r.ok ? ("✔ 吊车梁全部 " + r.checks.length + " 项验算通过（最大应力比 η=" + fx(maxEta, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  var api = {
    STEEL_MAT: STEEL_MAT,
    PURLIN_PRESETS: PURLIN_PRESETS,
    CRANE_DUTY: CRANE_DUTY,
    CRANE_ATLAS_PRESETS: CRANE_ATLAS_PRESETS,
    getCraneLibrary: getCraneLibrary,
    optimizeCraneSection: optimizeCraneSection,
    calcThinSection: calcThinSection,
    windMuZ: windMuZ,
    defaultPurlinParams: defaultPurlinParams,
    solveMultiSpanPurlin: solveMultiSpanPurlin,
    calcPurlin: calcPurlin,
    renderPurlinSVG: renderPurlinSVG,
    renderPurlinKpi: renderPurlinKpi,
    renderPurlinCalcHtml: renderPurlinCalcHtml,
    defaultGirtParams: defaultGirtParams,
    calcGirt: calcGirt,
    renderGirtSVG: renderGirtSVG,
    renderGirtKpi: renderGirtKpi,
    renderGirtCalcHtml: renderGirtCalcHtml,
    defaultCraneParams: defaultCraneParams,
    solveCraneEnvelope: solveCraneEnvelope,
    calcCrane: calcCrane,
    renderCraneSVG: renderCraneSVG,
    renderCraneKpi: renderCraneKpi,
    renderCraneCalcHtml: renderCraneCalcHtml
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FramePkpmSteelToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
