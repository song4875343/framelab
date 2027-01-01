/* FrameLab 钢结构梁/构件专业验算模块（独立引擎）
 * 支持三大规范：
 *   1. GB 50017-2017《钢结构设计标准》
 *   2. GB 51022-2015《门式刚架轻型房屋钢结构技术规范》
 *   3. GB 50018-2002《冷弯薄壁型钢结构技术规范》
 * 支持六大截面：H型钢、槽型钢、矩形钢管/箱形、圆管、冷弯卷边C型钢、冷弯卷边Z型钢
 * 覆盖：直接输入轴力N、双向弯矩Mx/My、双向剪力Vy/Vx、扭矩T及面内/面外计算长度l0x/l0y；
 *       完整验算截面强度（正应力、剪应力、闭口/开口扭转与翘曲应力、折算应力）、
 *       整体稳定（侧扭屈曲φb、轴压稳定φx/φy、弯扭换算长细比λyz、面内/面外双向压弯稳定）、
 *       局部稳定（S1~S5宽厚比分类、门刚腹板屈曲后有效高度he、冷弯全板件有效宽度法be）及长细比。
 */
(function (global) {
  "use strict";

  var E_STEEL = 206000; // MPa
  var G_STEEL = 79000;  // MPa

  var STEEL_CODES = {
    "GB50017-2017": { name: "GB 50017-2017", full: "GB 50017-2017《钢结构设计标准》", short: "钢结构规范", defLamLim: 150 },
    "GB51022-2015": { name: "GB 51022-2015", full: "GB 51022-2015《门式刚架轻型房屋钢结构技术规范》", short: "门刚规范", defLamLim: 180 },
    "GB50018-2002": { name: "GB 50018-2002", full: "GB 50018-2002《冷弯薄壁型钢结构技术规范》", short: "冷弯规范", defLamLim: 200 }
  };

  // GB 50017-2017 表4.4.1（按厚度分组）与 GB 50018-2002 表4.2.1（γR=1.165）
  var STEEL_GRADES = {
    Q235: { fy: 235, gb17: [[16, 215, 125], [40, 205, 120], [63, 200, 115], [999, 190, 110]], gb18: [205, 120] },
    Q355: { fy: 355, gb17: [[16, 305, 175], [40, 295, 170], [63, 290, 165], [999, 275, 160]], gb18: [300, 175] },
    Q390: { fy: 390, gb17: [[16, 345, 200], [40, 335, 195], [63, 325, 190], [999, 310, 180]], gb18: [335, 195] },
    Q420: { fy: 420, gb17: [[16, 375, 215], [40, 360, 210], [63, 345, 200], [999, 330, 190]], gb18: [360, 210] },
    Q460: { fy: 460, gb17: [[16, 410, 235], [40, 390, 225], [63, 375, 215], [999, 355, 205]], gb18: [395, 230] }
  };

  var SEC_TYPES = {
    H:       { name: "H型钢",     open: true,  sym: "double" },
    channel: { name: "槽型钢",    open: true,  sym: "mono"   },
    box:     { name: "矩形钢管",  open: false, sym: "double" },
    pipe:    { name: "圆管",      open: false, sym: "circle" },
    c_cold:  { name: "C型钢",     open: true,  sym: "mono"   },
    z_cold:  { name: "Z型钢",     open: true,  sym: "point"  }
  };

  // 六类截面常用国标型钢一键预设
  var SEC_PRESETS = {
    H: [
      { id: "HN300x150", label: "HN300×150×6.5×9",  H: 300, B: 150, tw: 6.5, tf: 9 },
      { id: "HN400x200", label: "HN400×200×8×13",   H: 400, B: 200, tw: 8,   tf: 13 },
      { id: "HN500x200", label: "HN500×200×10×16",  H: 500, B: 200, tw: 10,  tf: 16 },
      { id: "HW300x300", label: "HW300×300×10×15",  H: 300, B: 300, tw: 10,  tf: 15 },
      { id: "MG600x220", label: "门刚 H600×220×6×12", H: 600, B: 220, tw: 6, tf: 12 }
    ],
    channel: [
      { id: "CH16a", label: "热轧槽钢 [16a", H: 160, B: 63, tw: 6.5, tf: 10 },
      { id: "CH20a", label: "热轧槽钢 [20a", H: 200, B: 73, tw: 7.0, tf: 11 },
      { id: "CH25a", label: "热轧槽钢 [25a", H: 250, B: 78, tw: 7.0, tf: 12 },
      { id: "CH32a", label: "热轧槽钢 [32a", H: 320, B: 88, tw: 8.0, tf: 14 }
    ],
    box: [
      { id: "B200x120x6",  label: "□200×120×6",  H: 200, B: 120, tw: 6,  tf: 6  },
      { id: "B300x150x8",  label: "□300×150×8",  H: 300, B: 150, tw: 8,  tf: 8  },
      { id: "B400x200x10", label: "□400×200×10", H: 400, B: 200, tw: 10, tf: 10 },
      { id: "B300x300x12", label: "□300×300×12", H: 300, B: 300, tw: 12, tf: 12 }
    ],
    pipe: [
      { id: "P159x6",  label: "Φ159×6",  D: 159, t: 6  },
      { id: "P219x8",  label: "Φ219×8",  D: 219, t: 8  },
      { id: "P299x10", label: "Φ299×10", D: 299, t: 10 },
      { id: "P402x12", label: "Φ402×12", D: 402, t: 12 }
    ],
    c_cold: [
      { id: "C160x60x20x2.5", label: "C160×60×20×2.5", H: 160, B: 60, c: 20, t: 2.5 },
      { id: "C200x70x20x2.5", label: "C200×70×20×2.5", H: 200, B: 70, c: 20, t: 2.5 },
      { id: "C250x75x20x3.0", label: "C250×75×20×3.0", H: 250, B: 75, c: 20, t: 3.0 },
      { id: "C300x80x25x3.0", label: "C300×80×25×3.0", H: 300, B: 80, c: 25, t: 3.0 }
    ],
    z_cold: [
      { id: "Z160x60x20x2.5", label: "Z160×60×20×2.5", H: 160, B: 60, c: 20, t: 2.5 },
      { id: "Z200x70x20x2.5", label: "Z200×70×20×2.5", H: 200, B: 70, c: 20, t: 2.5 },
      { id: "Z250x75x20x3.0", label: "Z250×75×20×3.0", H: 250, B: 75, c: 20, t: 3.0 },
      { id: "Z300x80x25x3.0", label: "Z300×80×25×3.0", H: 300, B: 80, c: 25, t: 3.0 }
    ]
  };

  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function fx(v, d) { return isFinite(v) ? Number(v).toFixed(d == null ? 2 : d) : "—"; }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function steelStrength(grade, tMax, code) {
    var g = STEEL_GRADES[String(grade || "Q355").toUpperCase()] || STEEL_GRADES.Q355;
    var f, fv, tRule = "—";
    if (code === "GB50018-2002") {
      f = g.gb18[0]; fv = g.gb18[1]; tRule = "冷弯薄壁统一";
    } else {
      var rows = g.gb17, picked = rows[rows.length - 1], prevT = 0;
      for (var i = 0; i < rows.length; i++) {
        if (tMax <= rows[i][0] + 1e-6) {
          picked = rows[i];
          tRule = (i === 0 ? ("t≤" + rows[i][0] + "mm") : (prevT + "<t≤" + rows[i][0] + "mm"));
          break;
        }
        prevT = rows[i][0];
      }
      if (tRule === "—") { tRule = "t>" + prevT + "mm"; }
      f = picked[1]; fv = picked[2];
    }
    return {
      grade: String(grade || "Q355").toUpperCase(),
      fy: g.fy, f: f, fv: fv, E: E_STEEL, G: G_STEEL,
      tMax: tMax, tRule: tRule,
      epsK: Math.sqrt(235 / g.fy)
    };
  }

  /* ==================== 1. GB 50017 附录 D 轴压稳定系数 φ ==================== */

  function calcPhiDetail(lam, fy, cls) {
    if (lam <= 1e-6) { return { phi: 1.0, ln: 0, a1: 0, a2: 1, a3: 0, T: 1, cls: cls || "b", small: true }; }
    var ln = (lam / Math.PI) * Math.sqrt(fy / E_STEEL);
    var a1, a2, a3;
    if (cls === "a") {
      a1 = 0.41; a2 = 0.986; a3 = 0.152;
    } else if (cls === "c") {
      a1 = 0.73;
      if (ln <= 1.05) { a2 = 0.906; a3 = 0.595; }
      else { a2 = 1.216; a3 = 0.302; }
    } else if (cls === "d") {
      a1 = 1.35;
      if (ln <= 1.05) { a2 = 0.868; a3 = 0.915; }
      else { a2 = 1.375; a3 = 0.432; }
    } else { // default 'b'
      a1 = 0.65; a2 = 0.965; a3 = 0.300;
    }
    if (ln <= 0.215) {
      return { phi: clamp(1 - a1 * ln * ln, 0.01, 1.0), ln: ln, a1: a1, a2: a2, a3: a3, T: 0, cls: cls || "b", small: true };
    }
    var T = a2 + a3 * ln + ln * ln;
    var disc = Math.max(0, T * T - 4 * ln * ln);
    var phi = clamp((T - Math.sqrt(disc)) / (2 * ln * ln), 0.01, 1.0);
    return { phi: phi, ln: ln, a1: a1, a2: a2, a3: a3, T: T, cls: cls || "b", small: false };
  }

  function calcPhi(lam, fy, cls) {
    return calcPhiDetail(lam, fy, cls).phi;
  }

  /* ==================== 2. 六类截面精确几何与扭转/翘曲特性 ==================== */

  function calcSteelSection(secType, p) {
    var st = SEC_TYPES[secType] || SEC_TYPES.H;
    var H, B, tw, tf, D, t, cLip;
    var A, Ix, Iy, Ixy = 0, Wx, Wy, ix, iy, Sx, Sy, It, Iw = 0, Wt, Ww = 0, A0 = 0;
    var xc = 0, x0 = 0, hw = 0, bOut = 0, tMax = 10, tMin = 10;
    var thetaDeg = 0, Iu = 0, Iv = 0, iu = 0, iv = 0;
    var clsX = "b", clsY = "b", gammaX0 = 1.05, gammaY0 = 1.20;

    if (secType === "H") {
      H = Math.max(40, num(p.H, 400));
      B = Math.max(30, num(p.B, 200));
      tw = clamp(num(p.tw, 8), 2, B * 0.45);
      tf = clamp(num(p.tf, 13), 2, H * 0.35);
      hw = Math.max(10, H - 2 * tf);
      bOut = (B - tw) / 2;
      tMax = Math.max(tw, tf); tMin = Math.min(tw, tf);
      A = 2 * B * tf + hw * tw;
      Ix = (B * Math.pow(H, 3) - (B - tw) * Math.pow(hw, 3)) / 12;
      Iy = (2 * tf * Math.pow(B, 3) + hw * Math.pow(tw, 3)) / 12;
      Wx = 2 * Ix / H; Wy = 2 * Iy / B;
      ix = Math.sqrt(Ix / A); iy = Math.sqrt(Iy / A);
      Sx = B * tf * (H - tf) / 2 + tw * hw * hw / 8;
      Sy = tf * B * B / 4;
      var h0 = H - tf;
      It = (2 * B * Math.pow(tf, 3) + hw * Math.pow(tw, 3)) / 3;
      Iw = Iy * h0 * h0 / 4;
      var wMax = B * h0 / 4;
      Ww = Iw / Math.max(wMax, 1);
      Wt = It / Math.max(tMax, 1);
      clsX = "b"; clsY = (H / B > 1.2 && tf <= 40) ? "b" : "c";
      gammaX0 = 1.05; gammaY0 = 1.20;
    } else if (secType === "channel") {
      H = Math.max(40, num(p.H, 200));
      B = Math.max(25, num(p.B, 73));
      tw = clamp(num(p.tw, 7), 2, B * 0.45);
      tf = clamp(num(p.tf, 11), 2, H * 0.35);
      hw = Math.max(10, H - 2 * tf);
      bOut = Math.max(5, B - tw);
      tMax = Math.max(tw, tf); tMin = Math.min(tw, tf);
      A = H * tw + 2 * bOut * tf;
      xc = (H * tw * (tw / 2) + 2 * bOut * tf * (tw + bOut / 2)) / A;
      Ix = tw * Math.pow(H, 3) / 12 + 2 * (bOut * Math.pow(tf, 3) / 12 + bOut * tf * Math.pow((H - tf) / 2, 2));
      Iy = H * Math.pow(tw, 3) / 12 + H * tw * Math.pow(tw / 2 - xc, 2) +
           2 * (tf * Math.pow(bOut, 3) / 12 + bOut * tf * Math.pow(tw + bOut / 2 - xc, 2));
      Wx = 2 * Ix / H;
      Wy = Iy / Math.max(xc, B - xc);
      ix = Math.sqrt(Ix / A); iy = Math.sqrt(Iy / A);
      Sx = bOut * tf * (H - tf) / 2 + tw * H * H / 8;
      Sy = tf * Math.pow(B - xc, 2);
      var H0c = H - tf, B0c = B - tw / 2;
      var e0c = (3 * B0c * B0c * tf) / Math.max(6 * B0c * tf + H0c * tw, 1);
      x0 = e0c + (xc - tw / 2); // 形心到剪心距离
      It = (H0c * Math.pow(tw, 3) + 2 * B0c * Math.pow(tf, 3)) / 3;
      Iw = (tf * Math.pow(B0c, 3) * H0c * H0c / 12) * (3 * B0c * tf + 2 * H0c * tw) / Math.max(6 * B0c * tf + H0c * tw, 1);
      var wMaxC = Math.max(H0c * e0c / 2, H0c * Math.abs(B0c - e0c) / 2);
      Ww = Iw / Math.max(wMaxC, 1);
      Wt = It / Math.max(tMax, 1);
      clsX = "b"; clsY = "b";
      gammaX0 = 1.05; gammaY0 = 1.20;
    } else if (secType === "box") {
      H = Math.max(40, num(p.H, 300));
      B = Math.max(30, num(p.B, 150));
      tw = clamp(num(p.tw, 8), 1.5, B * 0.4);
      tf = clamp(num(p.tf, 8), 1.5, H * 0.4);
      hw = Math.max(10, H - 2 * tf);
      bOut = Math.max(10, B - 2 * tw); // 受压翼缘板净宽
      tMax = Math.max(tw, tf); tMin = Math.min(tw, tf);
      A = B * H - bOut * hw;
      Ix = (B * Math.pow(H, 3) - bOut * Math.pow(hw, 3)) / 12;
      Iy = (H * Math.pow(B, 3) - hw * Math.pow(bOut, 3)) / 12;
      Wx = 2 * Ix / H; Wy = 2 * Iy / B;
      ix = Math.sqrt(Ix / A); iy = Math.sqrt(Iy / A);
      Sx = B * tf * (H - tf) / 2 + tw * hw * hw / 4;
      Sy = H * tw * (B - tw) / 2 + tf * bOut * bOut / 4;
      var Bm = B - tw, Hm = H - tf;
      A0 = Bm * Hm;
      It = (4 * A0 * A0) / Math.max(2 * Bm / tf + 2 * Hm / tw, 1e-6);
      Wt = 2 * A0 * tMin;
      Iw = 0; Ww = 0;
      clsX = "b"; clsY = "b";
      gammaX0 = 1.05; gammaY0 = 1.05;
    } else if (secType === "pipe") {
      D = Math.max(30, num(p.D, 219));
      t = clamp(num(p.t, 8), 1.5, D * 0.42);
      H = D; B = D; tw = t; tf = t; hw = D - 2 * t; bOut = D;
      tMax = t; tMin = t;
      var dIn = D - 2 * t;
      A = Math.PI * (D * D - dIn * dIn) / 4;
      Ix = Math.PI * (Math.pow(D, 4) - Math.pow(dIn, 4)) / 64;
      Iy = Ix;
      Wx = 2 * Ix / D; Wy = Wx;
      ix = Math.sqrt(Ix / A); iy = ix;
      Sx = (Math.pow(D, 3) - Math.pow(dIn, 3)) / 12;
      Sy = Sx;
      A0 = Math.PI * Math.pow(D - t, 2) / 4;
      It = 2 * Ix;
      Wt = 2 * Wx;
      Iw = 0; Ww = 0;
      clsX = "a"; clsY = "a";
      gammaX0 = 1.15; gammaY0 = 1.15;
    } else if (secType === "c_cold") {
      H = Math.max(50, num(p.H, 200));
      B = Math.max(25, num(p.B, 70));
      cLip = clamp(num(p.c, 20), 0, H * 0.35);
      t = clamp(num(p.t, 2.5), 0.8, 12);
      tw = t; tf = t; tMax = t; tMin = t;
      var h0m = H - t, b0m = B - t, c0m = Math.max(0, cLip - t / 2);
      hw = Math.max(10, H - 2 * t);
      bOut = Math.max(8, B - 2 * t);
      A = (h0m + 2 * b0m + 2 * c0m) * t;
      // 相对腹板中线 x=0 的形心距离
      var xm = (2 * b0m * t * (b0m / 2) + 2 * c0m * t * b0m) / A;
      xc = xm + t / 2;
      Ix = t * Math.pow(h0m, 3) / 12 +
           2 * b0m * t * Math.pow(h0m / 2, 2) +
           2 * (t * Math.pow(c0m, 3) / 12 + c0m * t * Math.pow(h0m / 2 - c0m / 2, 2));
      Iy = h0m * t * xm * xm +
           2 * (t * Math.pow(b0m, 3) / 12 + b0m * t * Math.pow(b0m / 2 - xm, 2)) +
           2 * c0m * t * Math.pow(b0m - xm, 2);
      Wx = 2 * Ix / H;
      Wy = Iy / Math.max(xc, B - xc);
      ix = Math.sqrt(Ix / A); iy = Math.sqrt(Iy / A);
      Sx = b0m * t * (h0m / 2) + c0m * t * (h0m / 2 - c0m / 2) + t * h0m * h0m / 8;
      Sy = t * Math.pow(b0m - xm, 2) + c0m * t * (b0m - xm);
      // 卷边槽钢剪心至腹板中线距离 e0（Yu / GB50018 精确公式）
      var al = c0m / Math.max(h0m, 1);
      var mNum = b0m * t * h0m * h0m * (3 * b0m + 6 * c0m - 8 * c0m * al * al);
      var e0cc = mNum / Math.max(12 * Ix, 1);
      x0 = e0cc + xm;
      It = (h0m + 2 * b0m + 2 * c0m) * Math.pow(t, 3) / 3;
      // 卷边槽钢扇性惯性矩 Iw（薄壁中线精确积分）
      var w1 = h0m * e0cc / 2;
      var w2 = w1 - h0m * b0m / 2;
      var w3 = w2 + (b0m + e0cc) * c0m;
      var segInt = function (Lseg, wa, wb) { return Lseg * t * (wa * wa + wa * wb + wb * wb) / 3; };
      Iw = segInt(h0m, -w1, w1) + 2 * segInt(b0m, w1, w2) + 2 * segInt(c0m, w2, w3);
      var wMaxCC = Math.max(Math.abs(w1), Math.abs(w2), Math.abs(w3));
      Ww = Iw / Math.max(wMaxCC, 1);
      Wt = It / Math.max(t, 0.5);
      clsX = "b"; clsY = "b";
      gammaX0 = 1.00; gammaY0 = 1.00;
    } else { // z_cold（卷边 Z 型钢，点对称）
      H = Math.max(50, num(p.H, 200));
      B = Math.max(25, num(p.B, 70));
      cLip = clamp(num(p.c, 20), 0, H * 0.35);
      t = clamp(num(p.t, 2.5), 0.8, 12);
      tw = t; tf = t; tMax = t; tMin = t;
      var hz = H - t, bz = B - t, cz = Math.max(0, cLip - t / 2);
      hw = Math.max(10, H - 2 * t);
      bOut = Math.max(8, B - 2 * t);
      A = (hz + 2 * bz + 2 * cz) * t;
      xc = 0; x0 = 0; // 点对称，形心与剪心重合于原点
      Ix = t * Math.pow(hz, 3) / 12 +
           2 * bz * t * Math.pow(hz / 2, 2) +
           2 * (t * Math.pow(cz, 3) / 12 + cz * t * Math.pow(hz / 2 - cz / 2, 2));
      Iy = 2 * (t * Math.pow(bz, 3) / 12 + bz * t * Math.pow(bz / 2, 2)) +
           2 * cz * t * bz * bz;
      // 惯性积 Ixy（上翼缘在 +x,+y，下翼缘在 -x,-y，故 Ixy > 0）
      Ixy = 2 * bz * t * (bz / 2) * (hz / 2) + 2 * cz * t * bz * (hz / 2 - cz / 2);
      var avgI = (Ix + Iy) / 2;
      var radI = Math.sqrt(Math.pow((Ix - Iy) / 2, 2) + Ixy * Ixy);
      Iu = avgI + radI;
      Iv = Math.max(1e-3, avgI - radI);
      iu = Math.sqrt(Iu / A);
      iv = Math.sqrt(Iv / A);
      thetaDeg = 0.5 * Math.atan2(2 * Ixy, Ix - Iy) * 180 / Math.PI;
      Wx = 2 * Ix / H;
      Wy = Iy / Math.max(B - t / 2, 1);
      ix = Math.sqrt(Ix / A);
      iy = iv; // Z型钢无约束时绕弱主轴回转半径最小
      Sx = bz * t * (hz / 2) + cz * t * (hz / 2 - cz / 2) + t * hz * hz / 8;
      Sy = bz * t * (bz / 2) + cz * t * bz;
      It = (hz + 2 * bz + 2 * cz) * Math.pow(t, 3) / 3;
      // 卷边 Z 型钢扇性惯性矩 Iw（剪心在原点）
      var wz1 = 0;
      var wz2 = -hz * bz / 2;
      var wz3 = wz2 + bz * cz;
      // 扣除平均扇性坐标 wBar（使 ∫ωdA=0；点对称 ω 为偶函数，故需扣平均值）
      var wSum = 2 * (bz * t * (wz1 + wz2) / 2 + cz * t * (wz2 + wz3) / 2);
      var wBar = wSum / A;
      var sZ = function (Ls, wa, wb) {
        var a0 = wa - wBar, b0 = wb - wBar;
        return Ls * t * (a0 * a0 + a0 * b0 + b0 * b0) / 3;
      };
      Iw = sZ(hz, 0, 0) + 2 * sZ(bz, wz1, wz2) + 2 * sZ(cz, wz2, wz3);
      var wMaxZ = Math.max(Math.abs(wz1 - wBar), Math.abs(wz2 - wBar), Math.abs(wz3 - wBar));
      Ww = Iw / Math.max(wMaxZ, 1);
      Wt = It / Math.max(t, 0.5);
      clsX = "b"; clsY = "c";
      gammaX0 = 1.00; gammaY0 = 1.00;
    }

    var i0 = Math.sqrt(ix * ix + iy * iy + x0 * x0); // 对剪心极回转半径
    return {
      type: secType, name: st.name, open: st.open, sym: st.sym,
      H: H, B: B, tw: tw, tf: tf, D: D || 0, t: t || tMin, cLip: cLip || 0,
      hw: hw, bOut: bOut, tMax: tMax, tMin: tMin,
      A: A, Ix: Ix, Iy: Iy, Ixy: Ixy, Wx: Wx, Wy: Wy, ix: ix, iy: iy, i0: i0,
      Iu: Iu || Ix, Iv: Iv || Iy, iu: iu || ix, iv: iv || iy, thetaDeg: thetaDeg,
      Sx: Sx, Sy: Sy, It: It, Iw: Iw, Wt: Wt, Ww: Ww, A0: A0,
      xc: xc, x0: x0, clsX: clsX, clsY: clsY, gammaX0: gammaX0, gammaY0: gammaY0
    };
  }

  /* ==================== 3. 局部稳定与有效截面计算（三规范） ==================== */

  // Winter / GB 50018 / GB 51022 通用有效宽度系数 ρ
  function calcEffectiveRho(bOverT, kSigma, fy, stressRatio) {
    var sigEff = Math.max(0.15, stressRatio || 1.0);
    var lamP = (bOverT / (28.4 * Math.sqrt(235 / fy) * Math.sqrt(Math.max(kSigma, 0.425)))) * Math.sqrt(sigEff);
    if (lamP <= 0.673) { return { lamP: lamP, rho: 1.0 }; }
    var rho = clamp((1 - 0.22 / lamP) / lamP, 0.15, 1.0);
    return { lamP: lamP, rho: rho };
  }

  function evalLocalBuckling(sec, mat, code, N_N, Mx_Nmm) {
    var ek = mat.epsK;
    // 腹板应力梯度 α0 = (σmax - σmin) / σmax（纯压 α0=0，纯弯 α0=2.0）
    var sigN = N_N / sec.A; // 压为正
    var sigM = Math.abs(Mx_Nmm) / Math.max(sec.Wx, 1);
    var sigMax = sigN + sigM;
    var sigMin = sigN - sigM;
    var alpha0 = sigMax > 1e-3 ? clamp((sigMax - sigMin) / sigMax, 0, 2.0) : 2.0;

    var items = []; // 每块板件局部稳定明细
    var secClass = "S1";
    var classRank = { S1: 1, S2: 2, S3: 3, S4: 4, S5: 5 };
    var bumpClass = function (c) { if (classRank[c] > classRank[secClass]) { secClass = c; } };

    var Ae = sec.A, Wex = sec.Wx, Wey = sec.Wy;
    var localOk = true;
    var postBucklingUsed = false;

    if (sec.type === "pipe") {
      var dt = sec.D / sec.t;
      var limS = [50 * ek * ek, 70 * ek * ek, 90 * ek * ek, 100 * ek * ek];
      var pCls = dt <= limS[0] ? "S1" : (dt <= limS[1] ? "S2" : (dt <= limS[2] ? "S3" : (dt <= limS[3] ? "S4" : "S5")));
      bumpClass(pCls);
      var dtLim = 100 * ek * ek;
      var okP = dt <= dtLim + 1e-6;
      if (!okP) { localOk = false; }
      items.push({
        part: "圆管径厚比 D/t", val: dt, lim: dtLim, cls: pCls,
        rho: okP ? 1.0 : clamp(Math.sqrt(dtLim / dt), 0.5, 1.0), ok: okP,
        note: "限值 100εk²=" + fx(dtLim, 1) + "（" + pCls + "级）"
      });
      if (!okP) { Ae = sec.A * items[0].rho; Wex = sec.Wx * items[0].rho; Wey = sec.Wy * items[0].rho; }
    } else {
      // --- 1) 翼缘局部稳定 ---
      var flRatio = sec.bOut / sec.tf;
      var flIsStiff = (sec.type === "box" || (sec.type === "c_cold" || sec.type === "z_cold") && sec.cLip >= 0.2 * sec.B);
      var flLim, flCls, flK = flIsStiff ? 4.0 : 0.425;
      if (sec.type === "box") {
        // 两边支承加劲翼缘（GB50017 表3.5.1）
        var limB = [33 * ek, 38 * ek, 40 * ek, 42 * ek];
        flCls = flRatio <= limB[0] ? "S1" : (flRatio <= limB[1] ? "S2" : (flRatio <= limB[2] ? "S3" : (flRatio <= limB[3] ? "S4" : "S5")));
        flLim = (code === "GB50018-2002") ? 60 : limB[3];
      } else if (sec.type === "c_cold" || sec.type === "z_cold") {
        // 卷边部分加劲翼缘
        var lipRatio = sec.cLip / Math.max(sec.B, 1);
        flK = lipRatio >= 0.2 ? clamp(1.5 + 10 * lipRatio, 2.0, 4.0) : 0.425;
        flLim = (code === "GB50018-2002") ? (lipRatio >= 0.2 ? 60 : 25) : 15 * ek;
        flCls = flRatio <= 15 * ek ? "S3" : (flRatio <= 40 * ek ? "S4" : "S5");
      } else {
        // H型 / 槽型外伸自由翼缘（GB50017 表3.5.1 / 门刚 §7.1.1）
        var limF = [9 * ek, 11 * ek, 13 * ek, 15 * ek];
        flCls = flRatio <= limF[0] ? "S1" : (flRatio <= limF[1] ? "S2" : (flRatio <= limF[2] ? "S3" : (flRatio <= limF[3] ? "S4" : "S5")));
        flLim = (code === "GB50018-2002") ? 25 : 15 * ek;
      }
      bumpClass(flCls);
      var flEff = calcEffectiveRho(flRatio, flK, mat.fy, 1.0);
      var flOk = flRatio <= flLim + 1e-6;
      // 冷弯规范允许按有效宽度折减（只要不超最大宽厚比限值）
      if (!flOk) { localOk = false; }
      var useFlRho = (code === "GB50018-2002" || flCls === "S5") ? flEff.rho : 1.0;
      if (useFlRho < 0.999) { postBucklingUsed = true; }
      items.push({
        part: sec.type === "box" ? "翼缘宽厚比 b₀/tf" : "受压翼缘 b₁/tf",
        num: sec.bOut, den: sec.tf, kSigma: flK, lamP: flEff.lamP,
        val: flRatio, lim: flLim, cls: flCls, rho: useFlRho, ok: flOk,
        note: "k=" + fx(flK, 2) + "，λp=" + fx(flEff.lamP, 3) + "，有效系数 ρf=" + fx(useFlRho, 3) + "（" + flCls + "级）"
      });

      // --- 2) 腹板局部稳定 ---
      var wRatio = sec.hw / sec.tw;
      // 腹板屈曲系数 kσ（按应力梯度 α0：纯压 4.0，纯弯 23.9）
      var kWeb = alpha0 <= 1.0
        ? (4.0 + 3.8 * alpha0)
        : (7.8 + 16.1 * Math.pow(alpha0 - 1.0, 1.25));
      // GB 50017 表3.5.1 腹板 S1~S4 限值（纯弯 vs 压弯 α0）
      var wS1 = (alpha0 >= 1.6 ? 72 : 33 / Math.max(0.5, 1 - 0.35 * alpha0)) * ek;
      var wS2 = (alpha0 >= 1.6 ? 83 : 38 / Math.max(0.5, 1 - 0.35 * alpha0)) * ek;
      var wS3 = (alpha0 >= 1.6 ? 124 : (45 + 39.5 * alpha0)) * ek;
      var wS4 = (alpha0 >= 1.6 ? 150 : (45 + 52.5 * alpha0)) * ek;
      var wCls = wRatio <= wS1 ? "S1" : (wRatio <= wS2 ? "S2" : (wRatio <= wS3 ? "S3" : (wRatio <= wS4 ? "S4" : "S5")));
      bumpClass(wCls);

      var wLim;
      if (code === "GB51022-2015") {
        wLim = 250 * ek; // 门刚规范允许腹板高达 250εk 并利用屈曲后有效高度 he
      } else if (code === "GB50018-2002") {
        wLim = 250;      // 冷弯规范腹板最大高厚比 250
      } else {
        wLim = wS4;      // GB 50017 常规压弯/受弯腹板不屈曲限值（S4上限）
      }
      var wEff = calcEffectiveRho(wRatio, kWeb, mat.fy, 1.0);
      var wOk = wRatio <= wLim + 1e-6;
      if (!wOk) { localOk = false; }
      var useWRho = (code === "GB50018-2002" || code === "GB51022-2015" || wCls === "S5") ? wEff.rho : 1.0;
      if (useWRho < 0.999) { postBucklingUsed = true; }
      items.push({
        part: "腹板高厚比 hw/tw", num: sec.hw, den: sec.tw, kSigma: kWeb, lamP: wEff.lamP,
        val: wRatio, lim: wLim, cls: wCls, rho: useWRho, ok: wOk,
        note: "α₀=" + fx(alpha0, 2) + ", kσ=" + fx(kWeb, 1) + ", λp=" + fx(wEff.lamP, 3) + ", 有效系数 ρw=" + fx(useWRho, 3) + "（" + wCls + "级）"
      });

      // --- 3) 卷边唇口局部稳定（C型 / Z型） ---
      var useLipRho = 1.0;
      if (sec.type === "c_cold" || sec.type === "z_cold") {
        var lipRat = sec.cLip / sec.t;
        var lipLim = 18;
        var lipEff = calcEffectiveRho(lipRat, 0.425, mat.fy, 1.0);
        var lipOk = lipRat <= lipLim + 1e-6;
        if (!lipOk) { localOk = false; }
        useLipRho = (code === "GB50018-2002") ? lipEff.rho : 1.0;
        if (useLipRho < 0.999) { postBucklingUsed = true; }
        items.push({
          part: "卷边宽厚比 c/t", num: sec.cLip, den: sec.t, kSigma: 0.425, lamP: lipEff.lamP,
          val: lipRat, lim: lipLim, cls: lipOk ? "S3" : "S5", rho: useLipRho, ok: lipOk,
          note: "c/B=" + fx(sec.cLip / sec.B, 2) + "，λp=" + fx(lipEff.lamP, 3) + "，有效系数 ρc=" + fx(useLipRho, 3)
        });
      }

      // 计算有效截面面积 Ae 与有效截面模量 Wex, Wey
      var lossFl = (1 - useFlRho) * sec.bOut * sec.tf; // 受压翼缘失效面积
      var lossWeb = (1 - useWRho) * (sec.type === "box" ? 2 : 1) * sec.hw * sec.tw * (alpha0 >= 1.5 ? 0.5 : 0.75);
      var lossLip = (sec.type === "c_cold" || sec.type === "z_cold") ? ((1 - useLipRho) * sec.cLip * sec.t) : 0;
      Ae = Math.max(sec.A * 0.35, sec.A - lossFl - lossWeb - lossLip);
      var ratioA = Ae / sec.A;
      // 受压翼缘折减对 Wx 影响更大，腹板折减影响较小
      var wxFactor = clamp(1 - (lossFl * Math.pow(sec.H / 2, 2) * 0.95 + lossWeb * Math.pow(sec.hw / 4, 2) * 0.6 + lossLip * Math.pow(sec.H / 2, 2) * 0.85) / Math.max(sec.Ix, 1), 0.35, 1.0);
      Wex = sec.Wx * wxFactor;
      Wey = sec.Wy * clamp(ratioA, 0.45, 1.0);
    }

    return {
      alpha0: alpha0, epsK: ek, sigN: sigN, sigM: sigM, sigMax: sigMax, sigMin: sigMin,
      lossFl: lossFl || 0, lossWeb: lossWeb || 0, lossLip: lossLip || 0,
      secClass: secClass, items: items, localOk: localOk,
      postBucklingUsed: postBucklingUsed,
      Ae: Ae, Wex: Wex, Wey: Wey, effAreaRatio: Ae / sec.A, effWxRatio: Wex / sec.Wx
    };
  }

  /* ==================== 4. 钢梁/钢构件完整验算主函数 ==================== */

  function defaultSteelParams(code) {
    return {
      code: code || "GB50017-2017", // GB50017-2017 | GB51022-2015 | GB50018-2002
      secType: "H",                 // H | channel | box | pipe | c_cold | z_cold
      grade: "Q355",                // Q235 | Q355 | Q390 | Q420 | Q460
      // 截面尺寸 mm（支持 H型钢 / 矩形箱形 变截面楔形构件）
      H: 400, B: 200, tw: 8, tf: 13,
      isTapered: false, hEnd: 600, Lmem: 6.0, taperPos: 0.5,
      D: 219, t: 2.5, c: 20,
      // 设计内力（压+拉-）
      N: 120,      // 轴力 kN（压+，拉-）
      Mx: 180,     // 绕强轴弯矩 kN·m
      My: 10,      // 绕弱轴弯矩 kN·m
      Vy: 110,     // 沿腹板剪力 kN
      Vx: 8,       // 沿翼缘剪力 kN
      T: 2.0,      // 扭矩 kN·m
      // 计算长度与稳定参数
      l0x: 6.0,    // 面内计算长度 m
      l0y: 3.0,    // 面外计算长度（受压翼缘无侧撑长度 l1）m
      usePlastic: true,
      betaMx: 1.0, // 绕强轴等效弯矩系数 βmx
      betaMy: null, // 绕弱轴等效弯矩系数 βmy（默认同 βmx）
      betaB: 1.07, // 梁整体稳定等效弯矩系数（GB50017 附录C）
      lamLim: 150  // 长细比限值
    };
  }

  function applySectionPreset(p, secType, presetObj) {
    p.secType = secType;
    var pr = presetObj || (SEC_PRESETS[secType] && SEC_PRESETS[secType][1]) || (SEC_PRESETS[secType] && SEC_PRESETS[secType][0]);
    if (!pr) { return p; }
    if (pr.H != null) { p.H = pr.H; }
    if (pr.B != null) { p.B = pr.B; }
    if (pr.tw != null) { p.tw = pr.tw; }
    if (pr.tf != null) { p.tf = pr.tf; }
    if (pr.D != null) { p.D = pr.D; }
    if (pr.t != null) { p.t = pr.t; }
    if (pr.c != null) { p.c = pr.c; }
    // 冷弯C/Z型默认联动适合的内力量级提示与冷弯规范（仅在主动切截面预设且原内力极大时不破坏用户自定义，此处仅改尺寸）
    return p;
  }

  function calcSteel(raw) {
    var p = Object.assign(defaultSteelParams(raw && raw.code), raw || {});
    var codeInfo = STEEL_CODES[p.code] || STEEL_CODES["GB50017-2017"];

    var canTaper = (p.secType === "H" || p.secType === "box");
    var H1Raw = Math.max(40, num(p.H, 400));
    var H2Raw = Math.max(40, num(p.hEnd, H1Raw));
    var isTapered = !!(p.isTapered && canTaper && Math.abs(H2Raw - H1Raw) > 1e-3);
    var Lmem = Math.max(0.2, num(p.Lmem, num(p.l0x, 6.0)));
    var taperPos = clamp(num(p.taperPos, 0.5), 0, 1);
    var Huse = isTapered ? Number((H1Raw + (H2Raw - H1Raw) * taperPos).toFixed(1)) : H1Raw;
    var Hmax = isTapered ? Math.max(H1Raw, H2Raw) : H1Raw;
    var Hmin = isTapered ? Math.min(H1Raw, H2Raw) : H1Raw;
    var tanAlpha = isTapered ? Math.abs(H2Raw - H1Raw) / (Lmem * 1000) : 0;
    var taperRatio = isTapered ? (Hmax / Math.max(Hmin, 1)) : 1.0;

    var sec = calcSteelSection(p.secType, isTapered ? Object.assign({}, p, { H: Huse }) : p);
    var secMax = isTapered ? calcSteelSection(p.secType, Object.assign({}, p, { H: Hmax })) : sec;
    var secMin = isTapered ? calcSteelSection(p.secType, Object.assign({}, p, { H: Hmin })) : sec;
    var secStab = isTapered ? secMax : sec; // GB 51022-2015 §7.1.5 / PKPM：楔形变截面长细比与整体稳定按大端截面整杆唯一验算
    var mat = steelStrength(p.grade, sec.tMax, p.code);

    var N_kN = num(p.N, 0), Mx_kNm = Math.abs(num(p.Mx, 0)), My_kNm = Math.abs(num(p.My, 0));
    var VyRaw_kN = Math.abs(num(p.Vy, 0)), Vx_kN = Math.abs(num(p.Vx, 0)), T_kNm = Math.abs(num(p.T, 0));
    // GB 51022-2015 §7.1.2 楔形构件翼缘倾角腹板抗剪修正近似（对齐 design.js）
    var deltaVy_kN = isTapered ? ((Mx_kNm / Math.max(Huse / 1000, 0.05)) * tanAlpha * 0.5) : 0;
    var Vy_kN = isTapered ? Math.abs(VyRaw_kN + deltaVy_kN) : VyRaw_kN;
    var l0x = Math.max(0.2, num(p.l0x, 6.0)), l0y = Math.max(0.2, num(p.l0y, 3.0));
    var l0xMm = l0x * 1000, l0yMm = l0y * 1000;

    var N_N = N_kN * 1000; // 压+ 拉-
    var Mx_Nmm = Mx_kNm * 1e6, My_Nmm = My_kNm * 1e6;
    var Vy_N = Vy_kN * 1000, Vx_N = Vx_kN * 1000, T_Nmm = T_kNm * 1e6;

    // 1. 局部稳定与有效截面（强度/局稳按当前站位截面 H(x)；大端稳定另求 locMax）
    var loc = evalLocalBuckling(sec, mat, p.code, N_N, Mx_Nmm);
    var locStab = isTapered ? evalLocalBuckling(secStab, mat, p.code, N_N, Mx_Nmm) : loc;

    // 2. 塑性发展系数 γx, γy（冷弯规范、S4/S5 级截面、明显受扭或用户关闭时取 1.0）
    var allowPlastic = !!p.usePlastic && (p.code !== "GB50018-2002") && (loc.secClass === "S1" || loc.secClass === "S2" || loc.secClass === "S3") && T_kNm < 1e-6;
    var gammaX = allowPlastic ? sec.gammaX0 : 1.0;
    var gammaY = allowPlastic ? sec.gammaY0 : 1.0;

    // 3. 长细比验算（变截面按大端截面 secStab，GB 51022 §7.1.5）
    var skipBeamOutPlane = !!(p.hasLateralSupport === true && (p.isBeam === true || p.skipOutPlaneSlender === true));
    var lamX = l0xMm / Math.max(secStab.ix, 1e-3);
    var lamY = l0yMm / Math.max(secStab.iy, 1e-3);
    // 单轴对称开口截面（槽钢、C型）计入弯扭换算长细比 λyz（GB 50017 §7.2.2 / GB 50018 §5.4.2）
    var lamW = 0, lamYZ = lamY, NcrW = 0, beta0 = 1;
    if (!skipBeamOutPlane && secStab.open && secStab.sym === "mono" && secStab.Iw > 0) {
      NcrW = (Math.PI * Math.PI * mat.E * secStab.Iw / (l0yMm * l0yMm) + mat.G * secStab.It) / Math.max(secStab.i0 * secStab.i0, 1);
      lamW = Math.sqrt(Math.PI * Math.PI * mat.E * secStab.A / Math.max(NcrW, 1));
      beta0 = 1 - (secStab.x0 * secStab.x0) / Math.max(secStab.i0 * secStab.i0, 1);
      var tmpSum = lamY * lamY + lamW * lamW;
      var discW = Math.max(0, tmpSum * tmpSum - 4 * beta0 * lamY * lamY * lamW * lamW);
      lamYZ = Math.sqrt(0.5 * (tmpSum + Math.sqrt(discW)));
    }
    var lamMax = skipBeamOutPlane ? lamX : Math.max(lamX, lamYZ);
    var lamLim = Math.max(50, num(p.lamLim, codeInfo.defLamLim));
    var lamOk = lamMax <= lamLim + 1e-6;

    // 4. 截面强度验算（正应力、剪应力、扭转剪应力、翘曲正应力、折算应力）
    var useA = loc.Ae, useWx = loc.Wex, useWy = loc.Wey;
    var sigN = Math.abs(N_N) / Math.max(useA, 1);
    var sigMx = Mx_Nmm / Math.max(gammaX * useWx, 1);
    var sigMy = My_Nmm / Math.max(gammaY * useWy, 1);
    // 扭转应力（闭口按 Bredt，开口按自由扭转 + 约束翘曲双力矩）
    var tauT = 0, sigW = 0, kTorsion = 0, Bw_Nmm2 = 0, kl2 = 0, freeShare = 1;
    if (T_Nmm > 1e-3) {
      if (!sec.open) {
        tauT = T_Nmm / Math.max(sec.Wt, 1);
      } else {
        // 开口截面按约束扭转特征长度分配自由扭转与双力矩翘曲
        kTorsion = Math.sqrt((mat.G * sec.It) / Math.max(mat.E * sec.Iw, 1));
        kl2 = clamp(kTorsion * l0yMm * 0.5, 0.05, 50);
        var th = Math.tanh(kl2);
        freeShare = clamp(1 - th / kl2, 0.15, 0.95);
        tauT = (T_Nmm * freeShare) / Math.max(sec.Wt, 1);
        // 简支约束扭转跨中最大双力矩近似 Bw = (T / (2k)) * tanh(kl/2)
        Bw_Nmm2 = (T_Nmm / Math.max(2 * kTorsion, 1e-9)) * th;
        sigW = sec.Ww > 1 ? (Bw_Nmm2 / sec.Ww) : 0;
      }
    }
    var sigTotal = sigN + sigMx + sigMy + sigW;
    var etaNormal = sigTotal / mat.f;
    var okNormal = etaNormal <= 1.0 + 1e-6;

    // 剪应力（竖向剪力 Vy + 水平剪力 Vx + 扭转剪应力 τt）
    var tauVy, tauVx;
    if (sec.type === "pipe") {
      tauVy = 2 * Vy_N / Math.max(sec.A, 1);
      tauVx = 2 * Vx_N / Math.max(sec.A, 1);
    } else if (sec.type === "box") {
      tauVy = (Vy_N * sec.Sx) / Math.max(sec.Ix * 2 * sec.tw, 1);
      tauVx = (Vx_N * sec.Sy) / Math.max(sec.Iy * 2 * sec.tf, 1);
    } else {
      tauVy = (Vy_N * sec.Sx) / Math.max(sec.Ix * sec.tw, 1);
      tauVx = (Vx_N * sec.Sy) / Math.max(sec.Iy * 2 * sec.tf, 1);
    }
    // 门刚规范腹板抗剪屈曲后折减检查（GB 51022 §7.1.2）
    var fvEff = mat.fv, shearBuckleNote = "", lamNw = 0, chiV = 1.0;
    if (p.code === "GB51022-2015" && sec.type !== "pipe") {
      lamNw = (sec.hw / sec.tw) / (37.4 * mat.epsK * Math.sqrt(5.34));
      if (lamNw > 0.8) {
        chiV = clamp(lamNw <= 1.2 ? (1 - 0.625 * (lamNw - 0.8)) : (0.9 / lamNw), 0.3, 1.0);
        fvEff = mat.fv * chiV;
        shearBuckleNote = "（门刚腹板抗剪屈曲折减 χv=" + fx(chiV, 3) + "）";
      }
    }
    var tauMax = Math.max(tauVy, tauVx) + tauT;
    var etaShear = tauMax / Math.max(fvEff, 1);
    var okShear = etaShear <= 1.0 + 1e-6;

    // 折算应力（翼缘腹板交界处：σ_eq = √(σ² + 3τ²) ≤ 1.1f，GB50017 §6.1.4）
    var sigJoint = sigN + sigMx * (sec.hw / Math.max(sec.H, 1)) + sigMy + sigW * 0.7;
    var sigEq = Math.sqrt(sigJoint * sigJoint + 3 * tauMax * tauMax);
    var sigEqAllow = 1.1 * mat.f;
    var etaEq = sigEq / sigEqAllow;
    var okEq = etaEq <= 1.0 + 1e-6;

    var etaStrength = Math.max(etaNormal, etaShear, etaEq);
    var strengthOk = okNormal && okShear && okEq;

    // 5. 整体稳定验算（轴压 φx/φy、受弯侧扭 φb、面内与面外压弯稳定；变截面按大端 secStab，GB 51022 §7.1.5）
    var useAStab = locStab.Ae, useWxStab = locStab.Wex, useWyStab = locStab.Wey;
    var phiXInfo = calcPhiDetail(lamX, mat.fy, secStab.clsX);
    var phiYInfo = calcPhiDetail(lamYZ, mat.fy, secStab.clsY);
    var phiX = phiXInfo.phi;
    var phiY = phiYInfo.phi;

    // 梁受弯整体稳定系数 φb（GB 50017 附录 C / 门刚 / 冷弯）
    var betaB = clamp(num(p.betaB, 1.07), 0.5, 2.5);
    var phiB = 1.0, phiBRaw = 99, Mcr_kNm = Infinity, skipPhiB = false, termW = 0, termT = 0;
    if (skipBeamOutPlane) {
      // 受压翼缘由楼板/组合楼板连续侧向约束（GB 50017 §6.2.1）：免算梁整体稳定与面外计算长度
      phiB = 1.0; skipPhiB = true;
    } else if (secStab.type === "pipe") {
      phiB = 1.0; skipPhiB = true;
    } else if (secStab.type === "box" && (secStab.H / secStab.B <= 6 && l0yMm / secStab.B <= 95 * (235 / mat.fy))) {
      // GB 50017 §6.2.1 箱形截面免验算整体稳定条件
      phiB = 1.0; skipPhiB = true;
    } else {
      termW = secStab.Iw / Math.max(secStab.Iy, 1);
      termT = (l0yMm * l0yMm * mat.G * secStab.It) / (Math.PI * Math.PI * mat.E * Math.max(secStab.Iy, 1));
      var Mcr_Nmm = betaB * (Math.PI * Math.PI * mat.E * secStab.Iy / (l0yMm * l0yMm)) * Math.sqrt(Math.max(termW + termT, 1e-6));
      Mcr_kNm = Mcr_Nmm / 1e6;
      phiBRaw = Mcr_Nmm / Math.max(secStab.Wx * mat.fy, 1);
      // GB 50017 弹塑性修正：φb > 0.6 时 φb' = 1.07 - 0.282 / φb ≤ 1.0
      phiB = phiBRaw > 0.6 ? Math.min(1.0, 1.07 - 0.282 / phiBRaw) : clamp(phiBRaw, 0.05, 1.0);
    }

    var betaMx = clamp(num(p.betaMx, 1.0), 0.4, 1.2);
    var betaMy = clamp(p.betaMy != null ? num(p.betaMy, betaMx) : betaMx, 0.4, 1.2);
    var betaTx = betaMx;
    var betaTy = betaMy;
    var etaSec = secStab.open ? 1.0 : 0.7; // GB 50017 §8.2.2 开口 1.0，闭口 0.7
    var NExP = (Math.PI * Math.PI * mat.E * secStab.A) / (1.1 * Math.max(lamX * lamX, 1));
    var NEyP = (Math.PI * Math.PI * mat.E * secStab.A) / (1.1 * Math.max(lamYZ * lamYZ, 1));

    var etaStabIn = 0, etaStabOut = 0, ampX = 1, ampY = 1;
    var inTerms = [0, 0, 0], outTerms = [0, 0, 0];
    var isTension = N_N < -1e-3;
    if (isTension) {
      inTerms = [Math.abs(N_N) / (useAStab * mat.f), Mx_Nmm / (gammaX * useWxStab * mat.f), 0];
      outTerms = [0, Mx_Nmm / Math.max(phiB * useWxStab * mat.f, 1), My_Nmm / Math.max(gammaY * useWyStab * mat.f, 1)];
      etaStabIn = inTerms[0] + inTerms[1];
      etaStabOut = outTerms[1] + outTerms[2];
    } else if (N_N <= 1e-3) {
      inTerms = [0, Mx_Nmm / Math.max(gammaX * useWxStab * mat.f, 1), My_Nmm / Math.max(gammaY * useWyStab * mat.f, 1)];
      outTerms = [0, Mx_Nmm / Math.max(phiB * useWxStab * mat.f, 1), My_Nmm / Math.max(gammaY * useWyStab * mat.f, 1)];
      etaStabIn = inTerms[1] + inTerms[2];
      etaStabOut = outTerms[1] + outTerms[2];
    } else {
      ampX = Math.max(0.05, 1 - 0.8 * N_N / Math.max(NExP, 1));
      ampY = Math.max(0.05, 1 - 0.8 * N_N / Math.max(NEyP, 1));
      inTerms = [
        N_N / Math.max(phiX * useAStab * mat.f, 1),
        (betaMx * Mx_Nmm) / Math.max(gammaX * useWxStab * ampX * mat.f, 1),
        etaSec * (betaTy * My_Nmm) / Math.max(useWyStab * mat.f, 1)
      ];
      outTerms = [
        N_N / Math.max(phiY * useAStab * mat.f, 1),
        etaSec * (betaTx * Mx_Nmm) / Math.max(phiB * useWxStab * mat.f, 1),
        (betaMy * My_Nmm) / Math.max(gammaY * useWyStab * ampY * mat.f, 1)
      ];
      etaStabIn = inTerms[0] + inTerms[1] + inTerms[2];
      etaStabOut = outTerms[0] + outTerms[1] + outTerms[2];
      if (N_N >= 1.25 * NExP) { etaStabIn = Math.max(etaStabIn, 2.5); }
      if (N_N >= 1.25 * NEyP) { etaStabOut = Math.max(etaStabOut, 2.5); }
    }
    var okStabIn = etaStabIn <= 1.0 + 1e-6;
    if (skipBeamOutPlane) {
      outTerms = inTerms.slice();
      etaStabOut = etaStabIn;
    }
    var okStabOut = etaStabOut <= 1.0 + 1e-6;
    // GB 50017-2017 §5.5 直接分析法（PKPM SATWE 不细分构件路线）：
    //   1) 整体分析已完成 DF1/DF2 假想水平力与 K+K_g 的 P-Δ 效应；
    //   2) 后处理阶段对受压构件按 GB 50017 表 5.2.2（a=1/400, b=1/350, c=1/300, d=1/250）
    //      叠加综合初始缺陷等效弯矩 M_imp = N·e0 并乘单杆 P-δ 放大系数 B_1 = 1/(1-N/Ncr)；
    //   3) 验算阶段不再使用 μ、φx、φy：
    //      - 有足够侧撑 / 闭口截面 -> 式 (5.5.7-1): N/(Af) + Mx_eff/(γx Wxf) + My_eff/(γy Wyf) ≤ 1.0
    //      - 开口截面且无足够侧撑 -> 式 (5.5.7-2): N/(Af) + Mx_eff/(φb Wxf) + My_eff/(γy Wyf) ≤ 1.0
    var isDirectAnalysis = !!p.directAnalysis;
    var skipOutPlanePhi = !!(p.directAnalysis3D);
    var directAnalysisInfo = null;
    if (isDirectAnalysis) {
      var TABLE_522 = { a: 1 / 400, b: 1 / 350, c: 1 / 300, d: 1 / 250 };
      var applyImp = (p.skipMemberImp !== true);
      var impX = { N: Math.max(0, N_N), M1: Mx_Nmm, Mimp: 0, M2: Mx_Nmm, e0: 0, e0Ratio: TABLE_522[sec.clsX] || (1 / 350), Ncr: Infinity, ratio: 0, B1: 1.0, buckled: false };
      var impY = { N: Math.max(0, N_N), M1: My_Nmm, Mimp: 0, M2: My_Nmm, e0: 0, e0Ratio: TABLE_522[sec.clsY] || (1 / 300), Ncr: Infinity, ratio: 0, B1: 1.0, buckled: false };
      if (applyImp && N_N > 1e-3) {
        var soRef = (typeof FrameSecondOrder !== "undefined" && FrameSecondOrder && FrameSecondOrder.computeMemberImperfectionPDelta)
          ? FrameSecondOrder
          : (typeof global !== "undefined" && global.FrameSecondOrder) || null;
        if (soRef && soRef.computeMemberImperfectionPDelta) {
          impX = soRef.computeMemberImperfectionPDelta({ N: N_N, M: Mx_Nmm, L: l0xMm, E: mat.E, I: sec.Ix, secClass: sec.clsX, e0Ratio: p.e0RatioX });
          impY = soRef.computeMemberImperfectionPDelta({ N: N_N, M: My_Nmm, L: l0yMm, E: mat.E, I: sec.Iy, secClass: sec.clsY, e0Ratio: p.e0RatioY });
        } else {
          var rxE = (p.e0RatioX > 0 ? p.e0RatioX : (TABLE_522[sec.clsX] || (1 / 350)));
          var ryE = (p.e0RatioY > 0 ? p.e0RatioY : (TABLE_522[sec.clsY] || (1 / 300)));
          var ncrX = (Math.PI * Math.PI * mat.E * sec.Ix) / Math.max(l0xMm * l0xMm, 1);
          var ncrY = (Math.PI * Math.PI * mat.E * sec.Iy) / Math.max(l0yMm * l0yMm, 1);
          var rX = N_N / Math.max(ncrX, 1), rY = N_N / Math.max(ncrY, 1);
          var b1X = rX >= 0.98 ? 50.0 : (1.0 / Math.max(1.0 - rX, 0.02));
          var b1Y = rY >= 0.98 ? 50.0 : (1.0 / Math.max(1.0 - rY, 0.02));
          var e0x = rxE * l0xMm, e0y = ryE * l0yMm;
          var mImpX = N_N * e0x, mImpY = N_N * e0y;
          impX = { N: N_N, M1: Mx_Nmm, Mimp: mImpX, M2: Mx_Nmm * b1X + mImpX * b1X, e0: e0x, e0Ratio: rxE, Ncr: ncrX, ratio: rX, B1: b1X, buckled: rX >= 0.98 };
          impY = { N: N_N, M1: My_Nmm, Mimp: mImpY, M2: My_Nmm * b1Y + mImpY * b1Y, e0: e0y, e0Ratio: ryE, Ncr: ncrY, ratio: rY, B1: b1Y, buckled: rY >= 0.98 };
        }
      }
      var sigMxEff = impX.M2 / Math.max(gammaX * useWx, 1);
      var sigMyEff = impY.M2 / Math.max(gammaY * useWy, 1);
      var sigEffTotal = sigN + sigMxEff + sigMyEff + sigW;
      var eta557_1 = sigEffTotal / mat.f;
      if (impX.buckled || impY.buckled) { eta557_1 = Math.max(eta557_1, 2.5); }

      // §5.5.7-1（无侧向失稳）：面内纯强度（含表5.2.2缺陷弯矩与P-δ放大）
      inTerms = [sigN / mat.f, sigMxEff / mat.f, sigMyEff / mat.f];
      etaStabIn = eta557_1;
      okStabIn = etaStabIn <= 1.0 + 1e-6;

      // §5.5.7-2（开口截面且缺乏侧向支撑可能弯扭失稳时，轴压仍取 N/Af，仅保留受弯侧扭 φb）
      var needPhiB = !skipOutPlanePhi && !skipPhiB && sec.open && (p.hasLateralSupport !== true);
      if (needPhiB) {
        var termMxLtb = impX.M2 / Math.max(phiB * useWx * mat.f, 1);
        outTerms = [sigN / mat.f, termMxLtb, sigMyEff / mat.f];
        etaStabOut = outTerms[0] + outTerms[1] + outTerms[2];
        if (impX.buckled || impY.buckled) { etaStabOut = Math.max(etaStabOut, 2.5); }
      } else {
        outTerms = inTerms.slice();
        etaStabOut = eta557_1;
      }
      okStabOut = etaStabOut <= 1.0 + 1e-6;

      // 同步更新截面正应力强度结果为含缺陷与 P-δ 修正后的内力验算结果
      sigMx = sigMxEff;
      sigMy = sigMyEff;
      sigTotal = sigEffTotal;
      etaNormal = eta557_1;
      okNormal = etaNormal <= 1.0 + 1e-6;
      etaStrength = Math.max(etaNormal, etaShear, etaEq);
      strengthOk = okNormal && okShear && okEq;

      directAnalysisInfo = {
        codeClause: needPhiB ? "GB 50017-2017 §5.5.7-2" : "GB 50017-2017 §5.5.7-1",
        noSubdivision: true,
        skipPhiX: true,
        skipPhiY: true,
        usedPhiB: needPhiB,
        clsX: sec.clsX, clsY: sec.clsY,
        e0RatioX: impX.e0Ratio, e0RatioY: impY.e0Ratio,
        e0xMm: impX.e0, e0yMm: impY.e0,
        NcrX_kN: impX.Ncr / 1000, NcrY_kN: impY.Ncr / 1000,
        rX: impX.ratio, rY: impY.ratio,
        B1x: impX.B1, B1y: impY.B1,
        MimpX_kNm: impX.Mimp / 1e6, MimpY_kNm: impY.Mimp / 1e6,
        MxEff_kNm: impX.M2 / 1e6, MyEff_kNm: impY.M2 / 1e6,
        buckledX: impX.buckled, buckledY: impY.buckled
      };
    }
    var etaStability = Math.max(etaStabIn, etaStabOut);
    var stabilityOk = okStabIn && okStabOut;

    var etaMax = Math.max(etaStrength, etaStability);
    var checks = [
      { id: "sec-strength", name: isDirectAnalysis ? "截面承载力（§5.5.7 含表5.2.2缺陷与P-δ）" : "截面强度（正/剪/扭/折算）", ok: strengthOk },
      { id: "sec-stab",     name: isDirectAnalysis ? ((directAnalysisInfo && directAnalysisInfo.usedPhiB) ? "直接分析法 §5.5.7-2（免μ/φx/φy，仅核φb）" : "直接分析法 §5.5.7-1（免μ/φ，纯强度）") : "整体稳定（面内/面外/侧扭）", ok: stabilityOk },
      { id: "sec-local",    name: "局部稳定（板件宽厚比）", ok: loc.localOk },
      { id: "sec-slender",  name: "长细比验算", ok: lamOk }
    ];
    var failCount = checks.filter(function (k) { return !k.ok; }).length;

    // 工程建议
    var advices = [];
    if (!okStabOut && etaStabOut > etaStabIn) {
      advices.push("面外整体稳定控制（η外=" + fx(etaStabOut, 3) + "，φb=" + fx(phiB, 3) + "），最经济措施为增设侧向隅撑/系杆以减小面外计算长度 l0y。");
    }
    if (!okStabIn) {
      advices.push("面内整体稳定不足（η内=" + fx(etaStabIn, 3) + "），建议增大截面高度 H 或提高钢材牌号。");
    }
    if (T_kNm > 0.5 && sec.open && (tauT / mat.fv > 0.3 || sigW / mat.f > 0.25)) {
      advices.push("开口截面抗扭刚度较弱（扭转剪应力 τt=" + fx(tauT, 1) + "MPa，翘曲正应力 σω=" + fx(sigW, 1) + "MPa），受扭显著时强烈建议改用闭口矩形钢管或圆管。");
    }
    if (!okNormal) { advices.push("正应力超限（σ=" + fx(sigTotal, 1) + " > f=" + mat.f + " MPa），请加大截面模量 Wx 或提高钢号。"); }
    if (!okShear) { advices.push("剪扭合剪应力超限（τ=" + fx(tauMax, 1) + " > fv=" + fx(fvEff, 1) + " MPa），请加厚腹板 tw 或增大抗扭截面。"); }
    if (!loc.localOk) {
      advices.push("板件局部稳定宽厚比超限（截面等级 " + loc.secClass + "），建议加厚板件、增设加劲肋，或按门刚/冷弯规范考虑屈曲后有效截面设计。");
    } else if (loc.postBucklingUsed) {
      advices.push("已按 " + codeInfo.short + " 自动采用有效截面特性（Ae/A=" + fx(loc.effAreaRatio * 100, 1) + "%，Wex/Wx=" + fx(loc.effWxRatio * 100, 1) + "%）完成强度与稳定复核。");
    }
    if (!lamOk) { advices.push("长细比超限（λmax=" + fx(lamMax, 1) + " > [" + lamLim + "]），请减小面外/面内计算长度或增大截面宽度 B。"); }
    if (sec.type === "z_cold") {
      advices.push("Z型钢主形心轴存在倾角 θ=" + fx(sec.thetaDeg, 1) + "°（最小回转半径 iv=" + fx(sec.iv, 1) + "mm 已计入弱轴长细比）；若无屋面板拉条约束需注意双向斜弯效应。");
    }
    if (isTapered) {
      if (taperRatio > 4.0) {
        advices.push("楔形变截面高比 Hmax/Hmin=" + fx(taperRatio, 2) + " > 4.0，超出常规门刚建议范围，建议控制楔率或分段设计。");
      }
      if (tanAlpha > 0.25) {
        advices.push("楔形腹板坡度 tanα=" + fx(tanAlpha, 3) + " > 0.25，翼缘倾角偏大，请复核节点区剪力与腹板加劲肋。");
      }
      advices.push("已按 GB 51022-2015 §7.1.2 / §7.1.5 验算变截面：强度与局稳按站位 x/L=" + fx(taperPos, 2) + "（H=" + fx(Huse, 0) + "mm，腹板剪力含倾角修正 ΔV=" + fx(deltaVy_kN, 1) + "kN）；长细比与整体稳定按大端截面 Hmax=" + fx(Hmax, 0) + "mm 验算。");
    }
    if (!advices.length) {
      advices.push("强度、整体稳定、局部稳定及长细比全部满足 " + codeInfo.name + " 要求，最大综合应力比 η=" + fx(etaMax, 3) + "。");
    }

    return {
      memberType: "steel", params: p, codeInfo: codeInfo, sec: sec, secMax: secMax, secMin: secMin, mat: mat,
      taper: {
        enabled: isTapered, canTaper: canTaper,
        H1: H1Raw, H2: H2Raw, Huse: Huse, Hmax: Hmax, Hmin: Hmin,
        Lmem: Lmem, pos: taperPos, tanAlpha: tanAlpha, ratio: taperRatio,
        VyRaw: VyRaw_kN, deltaVy: deltaVy_kN, VyEff: Vy_kN,
        secMax: secMax, secMin: secMin, locStab: locStab
      },
      forces: { N: N_kN, Mx: Mx_kNm, My: My_kNm, Vy: Vy_kN, VyRaw: VyRaw_kN, Vx: Vx_kN, T: T_kNm, isTension: isTension },
      lengths: { l0x: l0x, l0y: l0y, l0xMm: l0xMm, l0yMm: l0yMm },
      plastic: { allow: allowPlastic, gammaX: gammaX, gammaY: gammaY },
      slender: { lamX: lamX, lamY: lamY, lamW: lamW, lamYZ: lamYZ, NcrW: NcrW / 1000, beta0: beta0, lamMax: lamMax, lamLim: lamLim, ratio: lamMax / lamLim, ok: lamOk },
      local: loc,
      strength: {
        sigN: sigN, sigMx: sigMx, sigMy: sigMy, sigW: sigW, sigTotal: sigTotal, etaNormal: etaNormal, okNormal: okNormal,
        tauVy: tauVy, tauVx: tauVx, tauT: tauT, tauMax: tauMax, fvEff: fvEff, lamNw: lamNw, chiV: chiV, shearBuckleNote: shearBuckleNote, etaShear: etaShear, okShear: okShear,
        sigJoint: sigJoint, sigEq: sigEq, sigEqAllow: sigEqAllow, etaEq: etaEq, okEq: okEq,
        kTorsion: kTorsion, kl2: kl2, freeShare: freeShare, Bw: Bw_Nmm2, etaMax: etaStrength, ok: strengthOk
      },
      stability: {
        phiX: phiX, phiY: phiY, phiXInfo: phiXInfo, phiYInfo: phiYInfo,
        phiB: phiB, phiBRaw: phiBRaw, Mcr: Mcr_kNm, termW: termW, termT: termT, skipPhiB: skipPhiB,
        NExP: NExP / 1000, NEyP: NEyP / 1000, ampX: ampX, ampY: ampY,
        betaMx: betaMx, betaMy: betaMy, betaTx: betaTx, betaTy: betaTy, betaB: betaB, etaSec: etaSec,
        useA: useAStab, useWx: useWxStab, useWy: useWyStab,
        inTerms: inTerms, outTerms: outTerms,
        etaIn: etaStabIn, etaOut: etaStabOut, okIn: okStabIn, okOut: okStabOut,
        directAnalysis: isDirectAnalysis, skipInPlanePhi: isDirectAnalysis, skipOutPlanePhi: isDirectAnalysis,
        directAnalysisInfo: directAnalysisInfo,
        etaMax: etaStability, ok: stabilityOk
      },
      etaMax: etaMax, checks: checks, failCount: failCount, ok: failCount === 0, advices: advices
    };
  }

  /* ==================== 5. 钢构件 CAD 矢量示意图 ==================== */

  function drawSteelElevationSVG(res, pal) {
    var f = res.forces, L = res.lengths, st = res.strength, sb = res.stability, sl = res.slender;
    var W = 320, H = 205;
    var x0 = 46, x1 = 274, yB = 82;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<defs>' +
      '<pattern id="grd-se" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M 16 0 L 0 0 0 16" fill="none" stroke="' + pal.grid + '" stroke-width="0.8"/></pattern>' +
      '<marker id="arr-se" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="' + pal.load + '"/></marker>' +
      '<marker id="darr-se" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 2 L 8 5 L 0 8 z" fill="' + pal.dim + '"/></marker>' +
      '</defs><rect width="100%" height="100%" fill="' + pal.bg + '"/><rect width="100%" height="100%" fill="url(#grd-se)"/>';

    s += '<text x="10" y="15" fill="' + pal.muted + '" font-size="9.8" font-weight="600">内力与计算长度简图 · ' + esc(res.codeInfo.short) + '</text>';
    s += '<text x="' + (W - 10) + '" y="15" text-anchor="end" fill="' + (res.ok ? pal.ok : pal.fail) + '" font-size="9.8" font-weight="700">ηmax = ' + fx(res.etaMax, 3) + '</text>';

    // 钢梁本体（支持变截面楔形梯形轮廓 + 当前验算站位标注）
    var tp = res.taper || { enabled: false };
    if (tp.enabled) {
      var hMaxT = Math.max(tp.H1, tp.H2, 1);
      var hh1 = clamp((tp.H1 / hMaxT) * 16, 6, 16);
      var hh2 = clamp((tp.H2 / hMaxT) * 16, 6, 16);
      var yT1 = yB - hh1, yB1 = yB + hh1, yT2 = yB - hh2, yB2 = yB + hh2;
      s += '<polygon points="' + x0 + ',' + yT1.toFixed(1) + ' ' + x1 + ',' + yT2.toFixed(1) + ' ' + x1 + ',' + yB2.toFixed(1) + ' ' + x0 + ',' + yB1.toFixed(1) + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.4"/>';
      s += '<line x1="' + x0 + '" y1="' + (yT1 + 3.2).toFixed(1) + '" x2="' + x1 + '" y2="' + (yT2 + 3.2).toFixed(1) + '" stroke="' + pal.concStroke + '" stroke-width="0.9"/>';
      s += '<line x1="' + x0 + '" y1="' + (yB1 - 3.2).toFixed(1) + '" x2="' + x1 + '" y2="' + (yB2 - 3.2).toFixed(1) + '" stroke="' + pal.concStroke + '" stroke-width="0.9"/>';
      // 当前验算站位标线
      var xPos = x0 + (x1 - x0) * tp.pos;
      var yTP = yT1 + (yT2 - yT1) * tp.pos;
      var yBP = yB1 + (yB2 - yB1) * tp.pos;
      s += '<line x1="' + xPos.toFixed(1) + '" y1="' + (yTP - 6).toFixed(1) + '" x2="' + xPos.toFixed(1) + '" y2="' + (yBP + 6).toFixed(1) + '" stroke="' + pal.accent + '" stroke-width="1.5" stroke-dasharray="3,2"/>';
      s += '<text x="' + x0 + '" y="' + (yB1 + 11).toFixed(1) + '" fill="' + pal.muted + '" font-size="8.6" font-weight="600">H1=' + fx(tp.H1, 0) + '</text>';
      s += '<text x="' + x1 + '" y="' + (yB2 + 11).toFixed(1) + '" text-anchor="end" fill="' + pal.muted + '" font-size="8.6" font-weight="600">H2=' + fx(tp.H2, 0) + '</text>';
      s += '<text x="' + xPos.toFixed(1) + '" y="' + (yTP - 8).toFixed(1) + '" text-anchor="middle" fill="' + pal.accent + '" font-size="8.8" font-weight="700">H(x)=' + fx(tp.Huse, 0) + '</text>';
    } else {
      s += '<rect x="' + x0 + '" y="' + (yB - 10) + '" width="' + (x1 - x0) + '" height="20" rx="1.5" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.4"/>';
      s += '<line x1="' + x0 + '" y1="' + (yB - 6) + '" x2="' + x1 + '" y2="' + (yB - 6) + '" stroke="' + pal.concStroke + '" stroke-width="0.9"/>';
      s += '<line x1="' + x0 + '" y1="' + (yB + 6) + '" x2="' + x1 + '" y2="' + (yB + 6) + '" stroke="' + pal.concStroke + '" stroke-width="0.9"/>';
    }

    // 轴力 N 箭头（压向内，拉向外）
    if (Math.abs(f.N) > 1e-3) {
      var comp = f.N > 0;
      s += '<line x1="' + (comp ? x0 - 30 : x0 - 6) + '" y1="' + yB + '" x2="' + (comp ? x0 - 5 : x0 - 30) + '" y2="' + yB + '" stroke="' + pal.load + '" stroke-width="2.2" marker-end="url(#arr-se)"/>';
      s += '<line x1="' + (comp ? x1 + 30 : x1 + 6) + '" y1="' + yB + '" x2="' + (comp ? x1 + 5 : x1 + 30) + '" y2="' + yB + '" stroke="' + pal.load + '" stroke-width="2.2" marker-end="url(#arr-se)"/>';
      s += '<text x="' + (x0 - 20) + '" y="' + (yB - 13) + '" text-anchor="middle" fill="' + pal.load + '" font-size="9.5" font-weight="700">N=' + fx(f.N, 0) + '</text>';
    }
    // 弯矩 Mx/My 与剪力 V 与扭矩 T 标注
    if (f.Mx > 0 || f.My > 0) {
      s += '<path d="M ' + (x0 + 8) + ' ' + (yB - 24) + ' A 16 14 0 0 1 ' + (x0 + 28) + ' ' + (yB - 14) + '" fill="none" stroke="' + pal.momentStroke + '" stroke-width="1.7" marker-end="url(#arr-se)"/>';
      s += '<path d="M ' + (x1 - 8) + ' ' + (yB - 24) + ' A 16 14 0 0 0 ' + (x1 - 28) + ' ' + (yB - 14) + '" fill="none" stroke="' + pal.momentStroke + '" stroke-width="1.7" marker-end="url(#arr-se)"/>';
      s += '<text x="' + ((x0 + x1) / 2) + '" y="42" text-anchor="middle" fill="' + pal.momentStroke + '" font-size="10" font-weight="700">Mx=' + fx(f.Mx, 1) + (f.My > 0 ? ('  My=' + fx(f.My, 1)) : '') + ' kN·m</text>';
    }
    if (f.Vy > 0 || f.T > 0) {
      s += '<text x="' + ((x0 + x1) / 2) + '" y="56" text-anchor="middle" fill="' + pal.accent + '" font-size="9.5" font-weight="600">Vy=' + fx(f.Vy, 0) + 'kN' + (f.Vx > 0 ? ('  Vx=' + fx(f.Vx, 0) + 'kN') : '') + (f.T > 0 ? ('  T=' + fx(f.T, 1) + 'kN·m') : '') + '</text>';
    }

    // 面内 l0x 与面外侧撑点 l0y 标注
    var nBr = Math.max(1, Math.min(4, Math.round(L.l0x / Math.max(L.l0y, 0.2))));
    for (var bi = 1; bi < nBr; bi++) {
      var bx = x0 + (x1 - x0) * bi / nBr;
      s += '<line x1="' + bx + '" y1="' + (yB - 16) + '" x2="' + bx + '" y2="' + (yB + 16) + '" stroke="' + pal.rebarComp + '" stroke-width="1.2" stroke-dasharray="3,2"/>';
      s += '<circle cx="' + bx + '" cy="' + (yB - 10) + '" r="3" fill="' + pal.rebarComp + '"/>';
    }
    s += '<line x1="' + x0 + '" y1="112" x2="' + x1 + '" y2="112" stroke="' + pal.dim + '" stroke-width="1" marker-start="url(#darr-se)" marker-end="url(#darr-se)"/>';
    s += '<text x="' + ((x0 + x1) / 2) + '" y="109" text-anchor="middle" fill="' + pal.text + '" font-size="9.5" font-weight="600">面内 l0x=' + fx(L.l0x, 2) + 'm  |  面外 l0y=' + fx(L.l0y, 2) + 'm</text>';

    // 底部 4 项应力比/利用比直观仪表条
    var bars = [
      { lab: "强度",   val: st.etaMax, ok: st.ok },
      { lab: "整体稳", val: sb.etaMax, ok: sb.ok },
      { lab: "长细比", val: sl.ratio,  ok: sl.ok },
      { lab: "局稳",   val: Math.max.apply(null, res.local.items.map(function (it) { return it.val / Math.max(it.lim, 1); })), ok: res.local.localOk }
    ];
    for (var k = 0; k < bars.length; k++) {
      var by = 132 + k * 17;
      var bwMax = 196;
      var bw = clamp(bars[k].val, 0, 1.2) / 1.2 * bwMax;
      var bCol = !bars[k].ok ? pal.fail : (bars[k].val > 0.85 ? pal.accent : pal.ok);
      s += '<text x="12" y="' + (by + 8) + '" fill="' + pal.muted + '" font-size="9.3">' + bars[k].lab + '</text>';
      s += '<rect x="52" y="' + by + '" width="' + bwMax + '" height="9" rx="4.5" fill="rgba(128,140,170,0.18)"/>';
      s += '<rect x="52" y="' + by + '" width="' + Math.max(3, bw).toFixed(1) + '" height="9" rx="4.5" fill="' + bCol + '"/>';
      // 1.0 限值刻度线
      var xLim = 52 + (1.0 / 1.2) * bwMax;
      s += '<line x1="' + xLim.toFixed(1) + '" y1="' + (by - 1) + '" x2="' + xLim.toFixed(1) + '" y2="' + (by + 10) + '" stroke="' + pal.dim + '" stroke-width="0.9" stroke-dasharray="2,1"/>';
      s += '<text x="255" y="' + (by + 8) + '" fill="' + bCol + '" font-size="9.5" font-weight="700">' + fx(bars[k].val, 2) + (bars[k].ok ? " ✔" : " ✘") + '</text>';
    }
    s += '</svg>';
    return s;
  }

  function drawSteelSectionSVG(res, pal) {
    var sec = res.sec, loc = res.local;
    var W = 250, H = 205;
    var s = '<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<defs><pattern id="grd-ss2" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M 16 0 L 0 0 0 16" fill="none" stroke="' + pal.grid + '" stroke-width="0.8"/></pattern></defs>';
    s += '<rect width="100%" height="100%" fill="' + pal.bg + '"/><rect width="100%" height="100%" fill="url(#grd-ss2)"/>';

    var tpS = res.taper || { enabled: false };
    s += '<text x="10" y="15" fill="' + pal.muted + '" font-size="9.8" font-weight="600">' + (tpS.enabled ? '变截面 ' : '') + esc(sec.name) + ' · ' + esc(res.mat.grade) + ' (' + esc(loc.secClass) + '级)</text>';
    var fillCol = loc.localOk ? pal.compFill : "rgba(248,113,113,0.22)";
    var strokeCol = loc.localOk ? pal.accent : pal.fail;
    var cx = 122, cy = 104;

    // 形心十字轴
    s += '<line x1="36" y1="' + cy + '" x2="212" y2="' + cy + '" stroke="' + pal.dim + '" stroke-width="0.8" stroke-dasharray="5,3"/>';
    s += '<line x1="' + cx + '" y1="28" x2="' + cx + '" y2="178" stroke="' + pal.dim + '" stroke-width="0.8" stroke-dasharray="5,3"/>';

    if (sec.type === "pipe") {
      var R = 52;
      var rIn = Math.max(12, R * (1 - 2 * sec.t / sec.D));
      s += '<circle cx="' + cx + '" cy="' + cy + '" r="' + R + '" fill="' + fillCol + '" stroke="' + strokeCol + '" stroke-width="1.8"/>';
      s += '<circle cx="' + cx + '" cy="' + cy + '" r="' + rIn.toFixed(1) + '" fill="' + pal.bg + '" stroke="' + strokeCol + '" stroke-width="1.4"/>';
      s += '<text x="' + (cx + R + 8) + '" y="' + (cy - 6) + '" fill="' + pal.text + '" font-size="9.8" font-weight="600">D=' + sec.D + '</text>';
      s += '<text x="' + (cx + R + 8) + '" y="' + (cy + 8) + '" fill="' + pal.muted + '" font-size="9.3">t=' + sec.t + '</text>';
    } else {
      var hRefDraw = tpS.enabled ? Math.max(sec.H, tpS.Hmax) : sec.H;
      var sc = Math.min(118 / hRefDraw, 108 / Math.max(sec.B, 1));
      var bh = Math.max(46, sec.H * sc), bw = Math.max(40, sec.B * sc);
      var twp = clamp(sec.tw * sc, 4, bw * 0.25), tfp = clamp(sec.tf * sc, 4, bh * 0.22);
      var xL = cx - bw / 2, xR = cx + bw / 2, yT = cy - bh / 2, yB = cy + bh / 2;
      if (tpS.enabled && tpS.Hmax > sec.H + 1) {
        var bhMax = Math.max(bh + 6, tpS.Hmax * sc);
        var yTM = cy - bhMax / 2;
        s += '<rect x="' + xL.toFixed(1) + '" y="' + yTM.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bhMax.toFixed(1) + '" fill="none" stroke="' + pal.dim + '" stroke-width="1" stroke-dasharray="3.5,2.5"/>';
      }

      if (sec.type === "H") {
        var ptsH = [
          [xL, yT], [xR, yT], [xR, yT + tfp], [cx + twp / 2, yT + tfp],
          [cx + twp / 2, yB - tfp], [xR, yB - tfp], [xR, yB], [xL, yB],
          [xL, yB - tfp], [cx - twp / 2, yB - tfp], [cx - twp / 2, yT + tfp], [xL, yT + tfp]
        ].map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ");
        s += '<polygon points="' + ptsH + '" fill="' + fillCol + '" stroke="' + strokeCol + '" stroke-width="1.6"/>';
      } else if (sec.type === "box") {
        s += '<rect x="' + xL + '" y="' + yT + '" width="' + bw + '" height="' + bh + '" fill="' + fillCol + '" stroke="' + strokeCol + '" stroke-width="1.7"/>';
        s += '<rect x="' + (xL + twp) + '" y="' + (yT + tfp) + '" width="' + Math.max(8, bw - 2 * twp) + '" height="' + Math.max(8, bh - 2 * tfp) + '" fill="' + pal.bg + '" stroke="' + strokeCol + '" stroke-width="1.3"/>';
      } else if (sec.type === "channel") {
        var ptsCh = [
          [xL, yT], [xR, yT], [xR, yT + tfp], [xL + twp, yT + tfp],
          [xL + twp, yB - tfp], [xR, yB - tfp], [xR, yB], [xL, yB]
        ].map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ");
        s += '<polygon points="' + ptsCh + '" fill="' + fillCol + '" stroke="' + strokeCol + '" stroke-width="1.6"/>';
        // 剪心标记 S
        var sxPos = xL - clamp(sec.x0 * sc * 0.5, 6, 20);
        s += '<circle cx="' + sxPos + '" cy="' + cy + '" r="3" fill="' + pal.rebarMain + '"/>';
        s += '<text x="' + (sxPos - 4) + '" y="' + (cy - 5) + '" text-anchor="end" fill="' + pal.rebarMain + '" font-size="9" font-weight="700">S</text>';
      } else if (sec.type === "c_cold") {
        var cp = clamp(sec.cLip * sc, 7, bh * 0.34);
        var ptsCC = [
          [xL, yT], [xR, yT], [xR, yT + cp], [xR - twp, yT + cp], [xR - twp, yT + tfp],
          [xL + twp, yT + tfp], [xL + twp, yB - tfp], [xR - twp, yB - tfp], [xR - twp, yB - cp],
          [xR, yB - cp], [xR, yB], [xL, yB]
        ].map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ");
        s += '<polygon points="' + ptsCC + '" fill="' + fillCol + '" stroke="' + strokeCol + '" stroke-width="1.5"/>';
        var sxC = xL - clamp(sec.x0 * sc * 0.45, 6, 18);
        s += '<circle cx="' + sxC + '" cy="' + cy + '" r="3" fill="' + pal.rebarMain + '"/>';
        s += '<text x="' + (sxC - 4) + '" y="' + (cy - 5) + '" text-anchor="end" fill="' + pal.rebarMain + '" font-size="9" font-weight="700">S</text>';
      } else { // z_cold
        var cpz = clamp(sec.cLip * sc, 7, bh * 0.34);
        var bHalf = Math.min(48, bw * 0.85);
        var ptsZ = [
          [cx - twp / 2, yT], [cx + bHalf, yT], [cx + bHalf, yT + cpz], [cx + bHalf - twp, yT + cpz],
          [cx + bHalf - twp, yT + tfp], [cx + twp / 2, yT + tfp], [cx + twp / 2, yB],
          [cx - bHalf, yB], [cx - bHalf, yB - cpz], [cx - bHalf + twp, yB - cpz],
          [cx - bHalf + twp, yB - tfp], [cx - twp / 2, yB - tfp]
        ].map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ");
        s += '<polygon points="' + ptsZ + '" fill="' + fillCol + '" stroke="' + strokeCol + '" stroke-width="1.5"/>';
        // 主形心轴 u-u 倾角虚线
        var rad = sec.thetaDeg * Math.PI / 180;
        var dxU = 54 * Math.cos(rad), dyU = -54 * Math.sin(rad);
        s += '<line x1="' + (cx - dxU).toFixed(1) + '" y1="' + (cy - dyU).toFixed(1) + '" x2="' + (cx + dxU).toFixed(1) + '" y2="' + (cy + dyU).toFixed(1) + '" stroke="' + pal.neutral + '" stroke-width="1" stroke-dasharray="3,2"/>';
        s += '<text x="' + (cx + dxU + 3).toFixed(1) + '" y="' + (cy + dyU).toFixed(1) + '" fill="' + pal.neutral + '" font-size="8.8">u (' + fx(sec.thetaDeg, 0) + '°)</text>';
      }
      s += '<text x="' + (xL - 8) + '" y="' + (cy + 3) + '" text-anchor="end" fill="' + pal.text + '" font-size="9.5" font-weight="600">H=' + sec.H + '</text>';
      s += '<text x="' + cx + '" y="' + (yB + 14) + '" text-anchor="middle" fill="' + pal.text + '" font-size="9.5" font-weight="600">B=' + sec.B + (sec.cLip ? ('  c=' + sec.cLip) : '') + '  t=' + (sec.tw === sec.tf ? sec.tw : (sec.tw + '/' + sec.tf)) + '</text>';
    }

    s += '<text x="10" y="196" fill="' + pal.muted + '" font-size="9.2">A=' + fx(sec.A / 100, 1) + 'cm²  Wx=' + fx(sec.Wx / 1e3, 0) + 'cm³  ix/iy=' + fx(sec.ix, 0) + '/' + fx(sec.iy, 0) + 'mm</text>';
    s += '</svg>';
    return s;
  }

  function renderSteelSVG(res, pal, viewMode) {
    var leftSvg = drawSteelElevationSVG(res, pal);
    var rightSvg = drawSteelSectionSVG(res, pal);
    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + leftSvg + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + rightSvg + '</div>'; }
    return '<div class="tbx-svg-grid">' + leftSvg + rightSvg + '</div>';
  }

  /* ==================== 6. 钢构件计算书渲染（简化版 & 详细版） ==================== */

  function badge(ok, okTxt, failTxt) {
    return ok
      ? '<span class="tbx-badge ok">✔ ' + esc(okTxt || "满足") + '</span>'
      : '<span class="tbx-badge fail">✘ ' + esc(failTxt || "不满足") + '</span>';
  }
  function barMeter(ratio, ok) {
    var pct = clamp(ratio * 100, 0, 100);
    var cls = !ok ? "fail" : (ratio > 0.85 ? "warn" : "ok");
    return '<div class="tbx-meter"><span class="tbx-meter-fill ' + cls + '" style="width:' + fx(pct, 1) + '%"></span></div>';
  }

  function eqStep(title, clause, lines) {
    return '<div class="tbx-eq-step">' +
      '<div class="tbx-eq-head"><span>' + title + '</span>' + (clause ? ('<span class="tbx-clause">' + esc(clause) + '</span>') : '') + '</div>' +
      lines.filter(Boolean).map(function (ln) { return '<div class="tbx-eq-sub">' + ln + '</div>'; }).join("") +
      '</div>';
  }
  function auditHeaderHtml(codeFull, extra) {
    return '<div class="tbx-audit-meta">' +
      '<span><b>采用规范：</b>' + esc(codeFull) + '</span>' +
      '<span><b>采用单位：</b>尺寸 mm · 长度 m · 力 kN · 弯矩/扭矩 kN·m · 应力 MPa</span>' +
      (extra ? ('<span>' + esc(extra) + '</span>') : '') +
      '</div>';
  }
  function auditSignHtml() {
    return '<div class="tbx-sign-bar"><span>计算：______________</span><span>校对：______________</span><span>审核：______________</span><span>日期：______________</span></div>';
  }

  function renderSteelCalcHtml(r, mode) {
    var s = r.sec, m = r.mat, f = r.forces, L = r.lengths;
    var st = r.strength, sb = r.stability, loc = r.local, sl = r.slender;
    var isDetail = (mode === "detail");
    var h = [];

    var tp = r.taper || { enabled: false };
    var secSizeTxt = s.type === "pipe"
      ? ("Φ" + s.D + "×" + s.t + " mm")
      : ((s.type === "c_cold" || s.type === "z_cold")
        ? (s.name + " " + s.H + "×" + s.B + "×" + s.cLip + "×" + s.t + " mm")
        : (tp.enabled
          ? ("变截面" + s.name + " (" + fx(tp.H1, 0) + "~" + fx(tp.H2, 0) + ")×" + s.B + "×" + s.tw + "×" + s.tf + " mm（验算 H=" + fx(tp.Huse, 0) + "）")
          : (s.name + " " + s.H + "×" + s.B + "×" + s.tw + "×" + s.tf + " mm")));

    h.push('<div class="tbx-doc-title"><h2>钢梁/钢构件' + (isDetail ? "详细计算书" : "简明计算书") + '</h2><span class="tbx-doc-code">' + esc(r.codeInfo.name) + ' · ' + esc(m.grade) + '</span></div>');

    if (!isDetail) {
      // === 简化版 ===
      h.push('<div class="tbx-card"><h3>1. 截面特性与设计条件</h3>');
      h.push('<div class="tbx-kv-grid">' +
        '<div><span>规范与钢材</span><b>' + esc(r.codeInfo.short) + ' · ' + esc(m.grade) + '（f=' + m.f + ', fv=' + m.fv + ', εk=' + fx(m.epsK, 2) + '）</b></div>' +
        '<div><span>截面与分类</span><b>' + esc(secSizeTxt) + ' · ' + esc(loc.secClass) + '级（' + (s.open ? "开口" : "闭口") + '）</b></div>' +
        '<div><span>毛/有效截面特性</span><b>A=' + fx(s.A / 100, 1) + 'cm²' + (loc.postBucklingUsed ? (' (Ae=' + fx(loc.Ae / 100, 1) + ')') : '') + '，Wx=' + fx(s.Wx / 1e3, 0) + 'cm³，ix/iy=' + fx(s.ix, 1) + '/' + fx(s.iy, 1) + 'mm</b></div>' +
        '<div><span>抗扭与计算长度</span><b>It=' + fx(s.It / 1e4, 2) + 'cm⁴' + (s.open ? ('，Iw=' + fx(s.Iw / 1e9, 2) + '×10³cm⁶') : '（闭口抗扭）') + ' | l0x/l0y=' + fx(L.l0x, 1) + '/' + fx(L.l0y, 1) + 'm</b></div>' +
        (tp.enabled ? ('<div><span>变截面参数</span><b>x/L=' + fx(tp.pos, 2) + ' · H(x)=' + fx(tp.Huse, 0) + 'mm · tanα=' + fx(tp.tanAlpha, 3) + ' · ΔV=' + fx(tp.deltaVy, 1) + 'kN</b></div>') : '') +
        '</div></div>');

      h.push('<div class="tbx-card" id="sec-strength"><h3>2. 强度、整体稳定、局部稳定与长细比验算汇总</h3>');
      h.push('<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th>应力比</th><th>判定</th></tr></thead><tbody>' +
        '<tr><td>正应力（含翘曲 σω）</td><td><b>' + fx(st.sigTotal, 1) + ' MPa</b>' + (st.sigW > 0.1 ? (' (σω=' + fx(st.sigW, 1) + ')') : '') + '</td><td>f = ' + m.f + ' MPa（γx=' + fx(r.plastic.gammaX, 2) + '）</td><td>' + barMeter(st.etaNormal, st.okNormal) + ' ' + fx(st.etaNormal, 2) + '</td><td>' + badge(st.okNormal) + '</td></tr>' +
        '<tr><td>剪扭合剪应力 τv+τt</td><td><b>' + fx(st.tauMax, 1) + ' MPa</b>' + (st.tauT > 0.1 ? (' (τt=' + fx(st.tauT, 1) + ')') : '') + '</td><td>fv = ' + fx(st.fvEff, 1) + ' MPa</td><td>' + barMeter(st.etaShear, st.okShear) + ' ' + fx(st.etaShear, 2) + '</td><td>' + badge(st.okShear) + '</td></tr>' +
        '<tr><td>折算应力 σeq</td><td><b>' + fx(st.sigEq, 1) + ' MPa</b></td><td>1.1f = ' + fx(st.sigEqAllow, 1) + ' MPa</td><td>' + barMeter(st.etaEq, st.okEq) + ' ' + fx(st.etaEq, 2) + '</td><td>' + badge(st.okEq) + '</td></tr>' +
        '<tr id="sec-stab"><td>面内整体稳定</td><td><b>η内 = ' + fx(sb.etaIn, 3) + '</b>（φx=' + fx(sb.phiX, 3) + '）</td><td>≤ 1.000</td><td>' + barMeter(sb.etaIn, sb.okIn) + '</td><td>' + badge(sb.okIn) + '</td></tr>' +
        '<tr><td>面外/侧扭整体稳定</td><td><b>η外 = ' + fx(sb.etaOut, 3) + '</b>（φy=' + fx(sb.phiY, 3) + ', φb=' + fx(sb.phiB, 3) + '）</td><td>≤ 1.000</td><td>' + barMeter(sb.etaOut, sb.okOut) + '</td><td>' + badge(sb.okOut) + '</td></tr>' +
        loc.items.map(function (it, idx) {
          return '<tr' + (idx === 0 ? ' id="sec-local"' : '') + '><td>局稳 · ' + esc(it.part) + '</td><td>' + fx(it.val, 1) + '（ρ=' + fx(it.rho, 2) + '）</td><td>≤ ' + fx(it.lim, 1) + '（' + esc(it.cls) + '）</td><td>' + barMeter(it.val / Math.max(it.lim, 1), it.ok) + '</td><td>' + badge(it.ok) + '</td></tr>';
        }).join("") +
        '<tr id="sec-slender"><td>长细比 λx / λy(yz)</td><td><b>' + fx(sl.lamX, 1) + ' / ' + fx(sl.lamYZ, 1) + '</b></td><td>[λ] = ' + sl.lamLim + '</td><td>' + barMeter(sl.ratio, sl.ok) + '</td><td>' + badge(sl.ok) + '</td></tr>' +
        '</tbody></table></div>');
    } else {
      // === 详细版（审核级：全公式 + 逐参代入 + 单位换算 + 规范条文） ===
      var useA = loc.Ae, useWx = loc.Wex, useWy = loc.Wey;
      h.push(auditHeaderHtml(r.codeInfo.full, "截面等级：" + loc.secClass + "级（" + (s.open ? "开口截面" : "闭口截面") + "）· 审核校对级详细计算书"));

      // 一、设计依据、钢材指标与截面几何特性推导
      var secGeomLines = [];
      if (s.type === "H") {
        secGeomLines.push('腹板净高 <code>hw = H - 2tf</code> = ' + s.H + ' - 2×' + s.tf + ' = <b>' + fx(s.hw, 1) + ' mm</b>；翼缘外伸宽 <code>b₁ = (B - tw)/2</code> = (' + s.B + '-' + s.tw + ')/2 = <b>' + fx(s.bOut, 1) + ' mm</b>');
        secGeomLines.push('毛截面面积：<code>A = 2·B·tf + hw·tw</code> = 2×' + s.B + '×' + s.tf + ' + ' + fx(s.hw, 1) + '×' + s.tw + ' = <b>' + fx(s.A, 1) + ' mm²</b>（' + fx(s.A / 100, 2) + ' cm²）');
        secGeomLines.push('惯性矩：<code>Ix = [B·H³ - (B-tw)·hw³]/12</code> = <b>' + fx(s.Ix / 1e4, 1) + ' cm⁴</b>；<code>Iy = (2·tf·B³ + hw·tw³)/12</code> = <b>' + fx(s.Iy / 1e4, 1) + ' cm⁴</b>');
        secGeomLines.push('抗扭与翘曲：<code>It = (2·B·tf³ + hw·tw³)/3</code> = <b>' + fx(s.It / 1e4, 2) + ' cm⁴</b>，<code>Wt = It/max(tw,tf)</code> = <b>' + fx(s.Wt / 1e3, 2) + ' cm³</b>；<code>Iw = Iy·(H-tf)²/4</code> = <b>' + fx(s.Iw / 1e9, 3) + '×10³ cm⁶</b>，<code>Wω</code> = ' + fx(s.Ww / 1e4, 2) + ' cm⁴');
      } else if (s.type === "box") {
        secGeomLines.push('内空尺寸：<code>hw = H - 2tf</code> = ' + fx(s.hw, 1) + ' mm，<code>b₀ = B - 2tw</code> = ' + fx(s.bOut, 1) + ' mm；闭口中线围面积 <code>A₀ = (B-tw)(H-tf)</code> = <b>' + fx(s.A0, 0) + ' mm²</b>');
        secGeomLines.push('毛截面面积：<code>A = B·H - b₀·hw</code> = ' + s.B + '×' + s.H + ' - ' + fx(s.bOut, 1) + '×' + fx(s.hw, 1) + ' = <b>' + fx(s.A, 1) + ' mm²</b>（' + fx(s.A / 100, 2) + ' cm²）');
        secGeomLines.push('惯性矩：<code>Ix = (B·H³ - b₀·hw³)/12</code> = <b>' + fx(s.Ix / 1e4, 1) + ' cm⁴</b>；<code>Iy = (H·B³ - hw·b₀³)/12</code> = <b>' + fx(s.Iy / 1e4, 1) + ' cm⁴</b>');
        secGeomLines.push('闭口 Bredt 抗扭：<code>It = 4A₀² / [2(B-tw)/tf + 2(H-tf)/tw]</code> = <b>' + fx(s.It / 1e4, 1) + ' cm⁴</b>，<code>Wt = 2·A₀·min(tw,tf)</code> = <b>' + fx(s.Wt / 1e3, 1) + ' cm³</b>（无翘曲应力）');
      } else if (s.type === "pipe") {
        var dInP = s.D - 2 * s.t;
        secGeomLines.push('外径 D = ' + s.D + ' mm，壁厚 t = ' + s.t + ' mm，内径 <code>d = D - 2t</code> = ' + fx(dInP, 1) + ' mm');
        secGeomLines.push('<code>A = π(D² - d²)/4</code> = <b>' + fx(s.A, 1) + ' mm²</b>（' + fx(s.A / 100, 2) + ' cm²）；<code>Ix = Iy = π(D⁴ - d⁴)/64</code> = <b>' + fx(s.Ix / 1e4, 1) + ' cm⁴</b>');
        secGeomLines.push('闭口圆管抗扭：<code>It = 2·Ix</code> = <b>' + fx(s.It / 1e4, 1) + ' cm⁴</b>，<code>Wt = 2·Wx</code> = <b>' + fx(s.Wt / 1e3, 1) + ' cm³</b>（无翘曲应力）');
      } else {
        secGeomLines.push('截面尺寸：' + esc(secSizeTxt) + '（hw=' + fx(s.hw, 1) + ' mm，b₁=' + fx(s.bOut, 1) + ' mm）；毛面积 <code>A</code> = <b>' + fx(s.A, 1) + ' mm²</b>（' + fx(s.A / 100, 2) + ' cm²）');
        secGeomLines.push('惯性矩与模量：<code>Ix</code> = <b>' + fx(s.Ix / 1e4, 1) + ' cm⁴</b>，<code>Iy</code> = <b>' + fx(s.Iy / 1e4, 1) + ' cm⁴</b>' + (s.type === "z_cold" ? ('，惯性积 <code>Ixy</code> = ' + fx(s.Ixy / 1e4, 1) + ' cm⁴ → 主轴倾角 <code>θ = 0.5·arctan(-2Ixy/(Ix-Iy))</code> = <b>' + fx(s.thetaDeg, 1) + '°</b>，最小主回转半径 <b>iv = ' + fx(s.iv, 1) + ' mm</b>') : ''));
        secGeomLines.push('开口抗扭与剪心：<code>It</code> = <b>' + fx(s.It / 1e4, 2) + ' cm⁴</b>，<code>Wt</code> = ' + fx(s.Wt / 1e3, 2) + ' cm³，<code>Iw</code> = <b>' + fx(s.Iw / 1e9, 3) + '×10³ cm⁶</b>，<code>Wω</code> = ' + fx(s.Ww / 1e4, 2) + ' cm⁴' + (s.x0 > 0 ? ('；形心 xc=' + fx(s.xc, 1) + 'mm，剪心距 <b>x₀ = ' + fx(s.x0, 1) + ' mm</b>，极回转半径 <code>i₀ = √(ix²+iy²+x₀²)</code> = <b>' + fx(s.i0, 1) + ' mm</b>') : ''));
      }
      secGeomLines.push('截面模量与回转半径：<code>Wx = 2Ix/H</code> = <b>' + fx(s.Wx / 1e3, 1) + ' cm³</b>，<code>Wy</code> = <b>' + fx(s.Wy / 1e3, 1) + ' cm³</b>；<code>ix = √(Ix/A)</code> = <b>' + fx(s.ix, 1) + ' mm</b>，<code>iy = √(Iy/A)</code> = <b>' + fx(s.iy, 1) + ' mm</b>；面积矩 Sx = ' + fx(s.Sx / 1e3, 1) + ' cm³，Sy = ' + fx(s.Sy / 1e3, 1) + ' cm³');

      h.push('<div class="tbx-sec"><h3>一、设计依据、钢材指标与截面几何特性</h3><div class="tbx-formula-box">' +
        eqStep("1. 钢材牌号与强度设计值", r.codeInfo.name + (r.params.code === "GB50018-2002" ? " 表4.2.1" : " 表4.4.1"), [
          '钢材 <b>' + esc(m.grade) + '</b>（最大板厚 t = ' + s.tMax + ' mm）：fy = <b>' + m.fy + ' MPa</b>，抗弯/拉/压设计值 <b>f = ' + m.f + ' MPa</b>，抗剪设计值 <b>fv = ' + m.fv + ' MPa</b>，E = ' + m.E + ' MPa，G = ' + m.G + ' MPa',
          '钢号修正系数：<code>εk = √(235 / fy)</code> = √(235 / ' + m.fy + ') = <b>' + fx(m.epsK, 4) + '</b>'
        ]) +
        (tp.enabled ? eqStep("2. 楔形变截面几何与抗剪倾角修正", "GB 51022-2015 §7.1.2 / §7.1.5", [
          '起端 <code>H₁ = ' + fx(tp.H1, 0) + ' mm</code>，末端 <code>H₂ = ' + fx(tp.H2, 0) + ' mm</code>，构件长 <code>L = ' + fx(tp.Lmem, 2) + ' m</code>，验算站位 <code>ξ = x/L = ' + fx(tp.pos, 2) + '</code>',
          '当前站位截面高：<code>H(x) = H₁ + (H₂ - H₁)·ξ</code> = ' + fx(tp.H1, 0) + ' + (' + fx(tp.H2 - tp.H1, 0) + ')×' + fx(tp.pos, 2) + ' = <b>' + fx(tp.Huse, 1) + ' mm</b>；楔率 <code>Hmax/Hmin = ' + fx(tp.ratio, 2) + '</code>；腹板坡度 <code>tanα = |H₂ - H₁|/L</code> = <b>' + fx(tp.tanAlpha, 4) + '</b>',
          '腹板倾角抗剪修正：<code>Vy,eff = |Vy + Mx/H(x)·tanα/2|</code> = |' + fx(tp.VyRaw, 1) + ' + ' + fx(f.Mx, 1) + '/' + fx(tp.Huse / 1000, 3) + '×' + fx(tp.tanAlpha, 4) + '/2| = <b>' + fx(tp.VyEff, 1) + ' kN</b>（ΔV=' + fx(tp.deltaVy, 2) + ' kN）',
          '规范原则：强度与板件宽厚比按当前站位截面 <b>H(x)=' + fx(tp.Huse, 0) + ' mm</b> 验算；长细比与整体稳定按大端截面 <b>Hmax=' + fx(tp.Hmax, 0) + ' mm</b>（Amax=' + fx(tp.secMax.A / 100, 1) + ' cm²，ix=' + fx(tp.secMax.ix, 1) + ' / iy=' + fx(tp.secMax.iy, 1) + ' mm，Wx=' + fx(tp.secMax.Wx / 1e3, 1) + ' cm³）唯一验算。'
        ]) : '') +
        eqStep(tp.enabled ? "3. 当前验算站位毛截面特性计算" : "2. 毛截面几何与抗扭/翘曲特性计算", "材料力学 / 薄壁构件理论", secGeomLines) +
        '</div></div>');

      // 二、设计内力、计算长度与塑性发展系数
      h.push('<div class="tbx-sec"><h3>二、设计内力、计算长度与塑性发展系数</h3><div class="tbx-formula-box">' +
        eqStep("1. 空间控制内力与面内/面外计算长度", "直接输入设计值", [
          '轴力 <b>N = ' + fx(f.N, 1) + ' kN</b>（' + (f.N > 0 ? "受压 +" : (f.N < 0 ? "受拉 -" : "纯弯")) + '），强轴弯矩 <b>Mx = ' + fx(f.Mx, 2) + ' kN·m</b>，弱轴弯矩 <b>My = ' + fx(f.My, 2) + ' kN·m</b>',
          '剪力 <b>Vy = ' + fx(f.Vy, 1) + ' kN</b>，<b>Vx = ' + fx(f.Vx, 1) + ' kN</b>，扭矩 <b>T = ' + fx(f.T, 2) + ' kN·m</b>；面内计算长度 <b>l₀x = ' + fx(L.l0x, 2) + ' m</b>（' + fx(L.l0xMm, 0) + ' mm），面外计算长度 <b>l₀y = ' + fx(L.l0y, 2) + ' m</b>（' + fx(L.l0yMm, 0) + ' mm）',
          '截面塑性发展系数（GB 50017 表8.1.1）：<b>γx = ' + fx(r.plastic.gammaX, 2) + '，γy = ' + fx(r.plastic.gammaY, 2) + '</b>（' + (r.plastic.allow ? ("按 " + loc.secClass + " 级截面计入塑性发展") : "因截面等级 S4/S5、冷弯规范、受扭或用户设置取 1.00") + '）'
        ]) +
        '</div></div>');

      // 三、长细比与轴心受压稳定系数（GB 50017 附录 D 完整代入）
      var px = sb.phiXInfo, py = sb.phiYInfo;
      var phiEqStr = function (info, lamName, lamVal, phiName) {
        if (info.small) {
          return '<code>λn = (' + lamName + '/π)·√(fy/E)</code> = (' + fx(lamVal, 2) + '/π)×√(' + m.fy + '/206000) = <b>' + fx(info.ln, 4) + '</b> ≤ 0.215（' + info.cls + '类：α₁=' + info.a1 + '）→ <code>' + phiName + ' = 1 - α₁·λn²</code> = <b>' + fx(info.phi, 4) + '</b>';
        }
        return '<code>λn = (' + lamName + '/π)·√(fy/E)</code> = (' + fx(lamVal, 2) + '/π)×√(' + m.fy + '/206000) = <b>' + fx(info.ln, 4) + '</b> ＞ 0.215（' + info.cls + '类：α₂=' + info.a2 + ', α₃=' + info.a3 + '）→ <code>T = α₂ + α₃·λn + λn²</code> = ' + fx(info.T, 4) + ' → <code>' + phiName + ' = [T - √(T² - 4λn²)] / (2λn²)</code> = <b>' + fx(info.phi, 4) + '</b>';
      };
      var slendLinesY = [
        '<code>λy = l₀y / iy</code> = ' + fx(L.l0yMm, 0) + ' / ' + fx(s.iy, 1) + ' = <b>' + fx(sl.lamY, 2) + '</b>'
      ];
      if (sl.lamW > 0) {
        slendLinesY.push('单轴对称开口截面扭转屈曲：<code>Ncr,ω = (π²E·Iw/l₀y² + G·It)/i₀²</code> = <b>' + fx(sl.NcrW, 1) + ' kN</b> → <code>λω = √(π²E·A/Ncr,ω)</code> = <b>' + fx(sl.lamW, 2) + '</b>，<code>β₀ = 1 - (x₀/i₀)²</code> = ' + fx(sl.beta0, 4));
        slendLinesY.push('弯扭换算长细比：<code>λyz = √{0.5·[(λy²+λω²) + √((λy²+λω²)² - 4β₀·λy²·λω²)]}</code> = <b>' + fx(sl.lamYZ, 2) + '</b>');
      }
      slendLinesY.push(phiEqStr(py, sl.lamW > 0 ? "λyz" : "λy", sl.lamYZ, "φy"));

      h.push('<div class="tbx-sec" id="sec-slender"><h3>三、长细比与轴心受压稳定系数</h3><div class="tbx-formula-box">' +
        eqStep("1. 面内长细比 λx 与稳定系数 φx", "GB 50017 附录D", [
          '<code>λx = l₀x / ix</code> = ' + fx(L.l0xMm, 0) + ' / ' + fx(s.ix, 1) + ' = <b>' + fx(sl.lamX, 2) + '</b>',
          phiEqStr(px, "λx", sl.lamX, "φx")
        ]) +
        eqStep("2. 面外长细比 λy / 弯扭换算 λyz 与稳定系数 φy", "GB 50017 §7.2.2 & 附录D", slendLinesY) +
        eqStep("3. 容许长细比判定", r.codeInfo.name, [
          '<code>λmax = max(λx, λyz)</code> = max(' + fx(sl.lamX, 1) + ', ' + fx(sl.lamYZ, 1) + ') = <b>' + fx(sl.lamMax, 2) + '</b> ' + (sl.ok ? "≤" : "＞") + ' [λ] = <b>' + sl.lamLim + '</b>（应力比 ' + fx(sl.ratio, 3) + '）' + badge(sl.ok)
        ]) +
        '</div></div>');

      // 四、板件局部稳定与有效截面计算
      var locLines = [];
      if (s.type !== "pipe") {
        locLines.push('腹板应力梯度：<code>σN = N/A</code> = ' + fx(loc.sigN, 1) + ' MPa，<code>σM = Mx/Wx</code> = ' + fx(loc.sigM, 1) + ' MPa → <code>α₀ = (σmax - σmin)/σmax</code> = <b>' + fx(loc.alpha0, 3) + '</b>（0为纯压，2.0为纯弯）');
      }
      loc.items.forEach(function (it, idx) {
        var ratioSub = it.num != null ? (' = ' + fx(it.num, 1) + ' / ' + fx(it.den, 1) + ' = ') : ' = ';
        var lamPSub = it.lamP != null ? ('；通用板件长细比 <code>λp = (b/t)/(28.4·εk·√kσ)</code> = ' + fx(it.val, 2) + '/(28.4×' + fx(m.epsK, 3) + '×√' + fx(it.kSigma, 2) + ') = <b>' + fx(it.lamP, 3) + '</b> → 有效宽度系数 <b>ρ = ' + fx(it.rho, 3) + '</b>') : '';
        locLines.push((idx + 1) + ') ' + esc(it.part) + ratioSub + '<b>' + fx(it.val, 2) + '</b> ' + (it.ok ? "≤" : "＞") + ' 限值 <b>' + fx(it.lim, 1) + '</b>（' + esc(it.cls) + '级）' + lamPSub + ' ' + badge(it.ok));
      });
      if (loc.postBucklingUsed) {
        locLines.push('有效截面折减（屈曲后强度）：翼缘失效 ΔAf=' + fx(loc.lossFl, 1) + ' mm²，腹板失效 ΔAw=' + fx(loc.lossWeb, 1) + ' mm²' + (loc.lossLip > 0 ? ('，卷边失效 ΔAc=' + fx(loc.lossLip, 1) + ' mm²') : '') + ' → <b>Ae = ' + fx(loc.Ae, 1) + ' mm²</b>（' + fx(loc.effAreaRatio * 100, 1) + '%），<b>Wex = ' + fx(loc.Wex / 1e3, 1) + ' cm³</b>（' + fx(loc.effWxRatio * 100, 1) + '%），<b>Wey = ' + fx(loc.Wey / 1e3, 1) + ' cm³</b>');
      } else {
        locLines.push('全截面有效：Ae = A = ' + fx(loc.Ae, 1) + ' mm²，Wex = Wx = ' + fx(loc.Wex / 1e3, 1) + ' cm³，Wey = Wy = ' + fx(loc.Wey / 1e3, 1) + ' cm³（截面等级 <b>' + esc(loc.secClass) + '级</b>）');
      }
      h.push('<div class="tbx-sec" id="sec-local"><h3>四、板件局部稳定与有效截面计算</h3><div class="tbx-formula-box">' +
        eqStep("1. 宽厚比分级与 Winter 有效宽度系数 ρ", r.codeInfo.name + " 局稳条款", locLines) +
        '</div></div>');

      // 五、截面强度验算（正应力、剪扭与折算应力全代入）
      var torLines = [];
      if (f.T > 1e-4) {
        if (!s.open) {
          torLines.push('闭口截面 Bredt 自由扭转：<code>τt = T·10⁶ / Wt</code> = (' + fx(f.T, 2) + '×10⁶) / ' + fx(s.Wt, 1) + ' = <b>' + fx(st.tauT, 2) + ' MPa</b>，约束翘曲正应力 <b>σω = 0.0 MPa</b>');
        } else {
          torLines.push('开口截面约束扭转特征值：<code>k = √(G·It / (E·Iw))</code> = √(79000×' + fx(s.It, 0) + '/(206000×' + fx(s.Iw, 0) + ')) = <b>' + fx(st.kTorsion, 6) + ' mm⁻¹</b>，<code>k·l₀y/2</code> = <b>' + fx(st.kl2, 3) + '</b>');
          torLines.push('自由扭转分担比 <code>1 - tanh(kl/2)/(kl/2)</code> = <b>' + fx(st.freeShare, 3) + '</b> → <code>τt = T·freeShare / Wt</code> = <b>' + fx(st.tauT, 2) + ' MPa</b>');
          torLines.push('跨中最大双力矩：<code>Bω = [T / (2k)]·tanh(kl/2)</code> = <b>' + fx(st.Bw / 1e9, 3) + ' kN·m²</b> → 翘曲正应力 <code>σω = Bω / Wω</code> = <b>' + fx(st.sigW, 2) + ' MPa</b>');
        }
      } else {
        torLines.push('无扭矩输入（T = 0）：τt = 0.0 MPa，σω = 0.0 MPa');
      }

      var shearSubVy = s.type === "pipe"
        ? ('<code>τVy = 2·Vy·10³ / A</code> = 2×' + fx(f.Vy, 1) + '×10³/' + fx(s.A, 1) + ' = <b>' + fx(st.tauVy, 2) + ' MPa</b>')
        : ('<code>τVy = Vy·Sx / (Ix·' + (s.type === "box" ? "2tw" : "tw") + ')</code> = (' + fx(f.Vy, 1) + '×10³×' + fx(s.Sx, 0) + ')/(' + fx(s.Ix, 0) + '×' + (s.type === "box" ? ("2×" + s.tw) : s.tw) + ') = <b>' + fx(st.tauVy, 2) + ' MPa</b>');

      h.push('<div class="tbx-sec" id="sec-strength"><h3>五、截面强度验算（正应力、剪扭与折算应力）</h3><div class="tbx-formula-box">' +
        eqStep("1. 扭转剪应力 τt 与翘曲正应力 σω", "约束扭转 / Bredt 理论", torLines) +
        eqStep("2. 组合正应力强度验算", "GB 50017 §6.1.1 / §8.1.1", [
          '<code>σN = |N|·10³ / Ae</code> = (' + fx(Math.abs(f.N), 1) + '×10³) / ' + fx(useA, 1) + ' = <b>' + fx(st.sigN, 2) + ' MPa</b>',
          '<code>σMx = Mx·10⁶ / (γx·Wex)</code> = (' + fx(f.Mx, 2) + '×10⁶) / (' + fx(r.plastic.gammaX, 2) + '×' + fx(useWx, 1) + ') = <b>' + fx(st.sigMx, 2) + ' MPa</b>',
          '<code>σMy = My·10⁶ / (γy·Wey)</code> = (' + fx(f.My, 2) + '×10⁶) / (' + fx(r.plastic.gammaY, 2) + '×' + fx(useWy, 1) + ') = <b>' + fx(st.sigMy, 2) + ' MPa</b>',
          '<code>σ = σN + σMx + σMy + σω</code> = ' + fx(st.sigN, 2) + ' + ' + fx(st.sigMx, 2) + ' + ' + fx(st.sigMy, 2) + ' + ' + fx(st.sigW, 2) + ' = <b>' + fx(st.sigTotal, 2) + ' MPa</b> ' + (st.okNormal ? "≤" : "＞") + ' f = ' + m.f + ' MPa（η=' + fx(st.etaNormal, 3) + '）' + badge(st.okNormal)
        ]) +
        eqStep("3. 剪力与扭转合剪应力验算", "GB 50017 §6.1.2 / GB 51022 §7.1.2", [
          shearSubVy + '；水平剪力 <code>τVx</code> = <b>' + fx(st.tauVx, 2) + ' MPa</b>',
          (st.lamNw > 0.8 ? ('门刚腹板抗剪正则化长细比 <code>λn,w = (hw/tw)/(37.4εk√5.34)</code> = <b>' + fx(st.lamNw, 3) + '</b> ＞ 0.8 → 折减系数 <b>χv = ' + fx(st.chiV, 3) + '</b>，fv,eff = χv·fv = <b>' + fx(st.fvEff, 1) + ' MPa</b>') : null),
          '<code>τmax = max(τVy, τVx) + τt</code> = max(' + fx(st.tauVy, 2) + ', ' + fx(st.tauVx, 2) + ') + ' + fx(st.tauT, 2) + ' = <b>' + fx(st.tauMax, 2) + ' MPa</b> ' + (st.okShear ? "≤" : "＞") + ' fv = ' + fx(st.fvEff, 1) + ' MPa（η=' + fx(st.etaShear, 3) + '）' + badge(st.okShear)
        ]) +
        eqStep("4. 腹板翼缘交界处折算应力验算", "GB 50017 §6.1.4", [
          '交界处正应力：<code>σj = σN + σMx·(hw/H) + σMy + 0.7σω</code> = ' + fx(st.sigN, 1) + ' + ' + fx(st.sigMx, 1) + '×(' + fx(s.hw, 0) + '/' + s.H + ') + ' + fx(st.sigMy, 1) + ' + 0.7×' + fx(st.sigW, 1) + ' = <b>' + fx(st.sigJoint, 2) + ' MPa</b>',
          '<code>σeq = √(σj² + 3·τmax²)</code> = √(' + fx(st.sigJoint, 2) + '² + 3×' + fx(st.tauMax, 2) + '²) = <b>' + fx(st.sigEq, 2) + ' MPa</b> ' + (st.okEq ? "≤" : "＞") + ' 1.1f = ' + fx(st.sigEqAllow, 1) + ' MPa（η=' + fx(st.etaEq, 3) + '）' + badge(st.okEq)
        ]) +
        '</div></div>');

      // 六、整体稳定验算（侧扭 φb + 欧拉临界力 + 面内/面外压弯三项逐一展开）
      var ltbLines = [];
      if (sb.skipPhiB) {
        ltbLines.push(s.type === "pipe"
          ? '圆管闭口截面抗扭刚度极大，按规范免验算受弯侧扭整体稳定，取 <b>φb = 1.000</b>'
          : ('箱形截面满足免验算条件（H/B = ' + fx(s.H / s.B, 2) + ' ≤ 6 且 l₀y/B = ' + fx(L.l0yMm / s.B, 1) + ' ≤ 95·(235/fy) = ' + fx(95 * 235 / m.fy, 1) + '），取 <b>φb = 1.000</b>'));
      } else {
        ltbLines.push('临界弯矩：<code>Mcr = βb·(π²E·Iy/l₀y²)·√(Iw/Iy + l₀y²·G·It/(π²E·Iy))</code> = ' + fx(sb.betaB, 2) + '×(π²×206000×' + fx(s.Iy, 0) + '/' + fx(L.l0yMm, 0) + '²)×√(' + fx(sb.termW, 0) + '+' + fx(sb.termT, 0) + ')×10⁻⁶ = <b>' + fx(sb.Mcr, 1) + ' kN·m</b>');
        ltbLines.push('弹性系数：<code>φb0 = Mcr·10⁶ / (Wx·fy)</code> = (' + fx(sb.Mcr, 1) + '×10⁶)/(' + fx(s.Wx, 0) + '×' + m.fy + ') = <b>' + fx(sb.phiBRaw, 3) + '</b>' + (sb.phiBRaw > 0.6 ? (' ＞ 0.6 → 弹塑性修正 <code>φb = min(1.0, 1.07 - 0.282/φb0)</code> = <b>' + fx(sb.phiB, 3) + '</b>') : (' ≤ 0.6 → <b>φb = ' + fx(sb.phiB, 3) + '</b>')));
      }

      var stabEqLines = [];
      if (f.isTension) {
        stabEqLines.push('拉弯构件面内（受拉不发生压屈）：<code>η内 = |N|/(Ae·f) + Mx/(γx·Wex·f)</code> = ' + fx(sb.inTerms[0], 3) + ' + ' + fx(sb.inTerms[1], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + badge(sb.okIn));
        stabEqLines.push('拉弯构件面外侧扭：<code>η外 = Mx/(φb·Wex·f) + My/(γy·Wey·f)</code> = ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + badge(sb.okOut));
      } else if (f.N <= 1e-3) {
        stabEqLines.push('纯弯钢梁面内：<code>η内 = Mx/(γx·Wex·f) + My/(γy·Wey·f)</code> = ' + fx(sb.inTerms[1], 3) + ' + ' + fx(sb.inTerms[2], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + badge(sb.okIn));
        stabEqLines.push('纯弯钢梁侧扭整体稳定（GB 50017 §6.2.2）：<code>η外 = Mx/(φb·Wex·f) + My/(γy·Wey·f)</code> = ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + badge(sb.okOut));
      } else {
        stabEqLines.push('欧拉临界力：<code>N\'Ex = π²EA / (1.1·λx²)</code> = <b>' + fx(sb.NExP, 1) + ' kN</b> → <code>1 - 0.8N/N\'Ex</code> = <b>' + fx(sb.ampX, 3) + '</b>；<code>N\'Ey = π²EA / (1.1·λyz²)</code> = <b>' + fx(sb.NEyP, 1) + ' kN</b> → <code>1 - 0.8N/N\'Ey</code> = <b>' + fx(sb.ampY, 3) + '</b>');
        stabEqLines.push('面内整体稳定（βm=' + fx(sb.betaMx, 2) + ', η=' + fx(sb.etaSec, 1) + '）：<code>η内 = N/(φx·Ae·f) + βmx·Mx/[γx·Wex·(1-0.8N/N\'Ex)·f] + η·βtx·My/(Wey·f)</code>');
        stabEqLines.push('代入三项：' + fx(sb.inTerms[0], 3) + ' + ' + fx(sb.inTerms[1], 3) + ' + ' + fx(sb.inTerms[2], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + (sb.okIn ? "≤" : "＞") + ' 1.000 ' + badge(sb.okIn));
        stabEqLines.push('面外整体稳定：<code>η外 = N/(φy·Ae·f) + η·βtx·Mx/(φb·Wex·f) + βmy·My/[γy·Wey·(1-0.8N/N\'Ey)·f]</code>');
        stabEqLines.push('代入三项：' + fx(sb.outTerms[0], 3) + ' + ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + (sb.okOut ? "≤" : "＞") + ' 1.000 ' + badge(sb.okOut));
      }

      h.push('<div class="tbx-sec" id="sec-stab"><h3>六、整体稳定验算（侧扭屈曲与双向压弯交互）</h3><div class="tbx-formula-box">' +
        eqStep("1. 梁受弯侧向扭转屈曲系数 φb", "GB 50017 §6.2 / 附录C", ltbLines) +
        eqStep("2. 面内与面外整体稳定交互方程代入", "GB 50017 §8.2.1 / §8.2.2 / §8.2.5", stabEqLines) +
        '</div></div>');
    }

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '">' +
      '<div class="tbx-con-head">' + (r.ok ? ("✔ 钢构件综合验算通过（最大应力比 η=" + fx(r.etaMax, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足（最大应力比 η=" + fx(r.etaMax, 3) + "）")) + '</div>' +
      '<div class="tbx-con-rebar">验算构件：<b>' + esc(secSizeTxt) + '</b> · ' + esc(m.grade) + ' · ' + esc(r.codeInfo.name) + '</div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    if (isDetail) { h.push(auditSignHtml()); }
    return h.join("");
  }

  /* ==================== 8. 钢柱专项模块（压弯/轴压 · 附录E计算长度 · 抗震宽厚比/γRE） ==================== */

  var COL_SEC_PRESETS = {
    H: [
      { id: "HW250x250", label: "HW 250×250×9×14",  H: 250, B: 250, tw: 9,  tf: 14 },
      { id: "HW300x300", label: "HW 300×300×10×15", H: 300, B: 300, tw: 10, tf: 15 },
      { id: "HW350x350", label: "HW 350×350×12×19", H: 350, B: 350, tw: 12, tf: 19 },
      { id: "HW400x400", label: "HW 400×400×13×21", H: 400, B: 400, tw: 13, tf: 21 },
      { id: "HM390x300", label: "HM 390×300×10×16", H: 390, B: 300, tw: 10, tf: 16 },
      { id: "WH450x350", label: "焊接 H450×350×12×20", H: 450, B: 350, tw: 12, tf: 20 }
    ],
    box: [
      { id: "BOX250x10", label: "□250×250×10", H: 250, B: 250, tw: 10, tf: 10 },
      { id: "BOX300x12", label: "□300×300×12", H: 300, B: 300, tw: 12, tf: 12 },
      { id: "BOX350x14", label: "□350×350×14", H: 350, B: 350, tw: 14, tf: 14 },
      { id: "BOX400x16", label: "□400×400×16", H: 400, B: 400, tw: 16, tf: 16 },
      { id: "BOX500x20", label: "□500×500×20", H: 500, B: 500, tw: 20, tf: 20 }
    ],
    pipe: [
      { id: "P219x8",  label: "Φ219×8",  D: 219, t: 8  },
      { id: "P299x10", label: "Φ299×10", D: 299, t: 10 },
      { id: "P351x12", label: "Φ351×12", D: 351, t: 12 },
      { id: "P402x14", label: "Φ402×14", D: 402, t: 14 },
      { id: "P508x16", label: "Φ508×16", D: 508, t: 16 }
    ],
    channel: SEC_PRESETS.channel,
    c_cold:  SEC_PRESETS.c_cold,
    z_cold:  SEC_PRESETS.z_cold
  };

  var COL_END_MODES = {
    sway_frame:    { name: "有侧移框架柱 (附录E.0.2)", mu: null, sway: true,  frame: true,  base: "fixed"  },
    nonsway_frame: { name: "无侧移框架柱 (附录E.0.1)", mu: null, sway: false, frame: true,  base: "fixed"  },
    pin_pin:       { name: "两端铰接 (μ=1.00)",         mu: 1.0,  sway: false, frame: false, base: "pinned" },
    fix_free:      { name: "下端固结上端自由 (μ=2.00)", mu: 2.0,  sway: true,  frame: false, base: "fixed"  },
    fix_pin:       { name: "下端固结上端铰接 (μ=0.70)", mu: 0.7,  sway: false, frame: false, base: "fixed"  },
    fix_fix:       { name: "两端固结无侧移 (μ=0.50)",   mu: 0.5,  sway: false, frame: false, base: "fixed"  },
    fix_slide:     { name: "下端固结上端定向 (μ=1.00)", mu: 1.0,  sway: true,  frame: false, base: "fixed"  },
    direct:        { name: "直接输入计算长度 l₀",       mu: null, sway: true,  frame: false, base: "fixed"  }
  };

  var STEEL_COL_SEIS = {
    "none": { label: "非抗震",   lamCoeff: null, defLam: 150, reqClass: null, gammaRE_ax: 1.00, gammaRE_bm: 1.00, nuWarn: 0.85 },
    "4":    { label: "四级抗震", lamCoeff: 120,  defLam: 120, reqClass: "S4", gammaRE_ax: 0.75, gammaRE_bm: 0.80, nuWarn: 0.75 },
    "3":    { label: "三级抗震", lamCoeff: 100,  defLam: 100, reqClass: "S3", gammaRE_ax: 0.75, gammaRE_bm: 0.80, nuWarn: 0.70 },
    "2":    { label: "二级抗震", lamCoeff: 80,   defLam: 80,  reqClass: "S2", gammaRE_ax: 0.75, gammaRE_bm: 0.80, nuWarn: 0.65 },
    "1":    { label: "一级抗震", lamCoeff: 60,   defLam: 60,  reqClass: "S1", gammaRE_ax: 0.75, gammaRE_bm: 0.80, nuWarn: 0.60 }
  };

  function secClassRank(cls) {
    var m = { S1: 1, S2: 2, S3: 3, S4: 4, S5: 5 };
    return m[cls] || 5;
  }

  // GB 50017-2017 附录E（表E.0.1 无侧移 / 表E.0.2 有侧移）钢框架柱计算长度系数 μ 精确超越方程求解
  function solveFrameMuAppendixE(K1, K2, sway) {
    var k1 = clamp(num(K1, 1.0), 0, 1000);
    var k2 = clamp(num(K2, 10.0), 0, 1000);
    if (sway) {
      if (k1 <= 1e-6 && k2 <= 1e-6) { return 10.0; }
      var fSway = function (x) {
        return (x * x - 36 * k1 * k2) * Math.sin(x) - 6 * (k1 + k2) * x * Math.cos(x);
      };
      var lo = 1e-5, hi = Math.PI - 1e-7, flo = fSway(lo);
      for (var i = 0; i < 64; i++) {
        var mid = 0.5 * (lo + hi);
        if (fSway(mid) * flo <= 0) { hi = mid; } else { lo = mid; flo = fSway(mid); }
      }
      return clamp(Math.PI / (0.5 * (lo + hi)), 1.0, 10.0);
    } else {
      if (k1 <= 1e-6 && k2 <= 1e-6) { return 1.0; }
      var fNoSway = function (x) {
        var s = Math.sin(x), c = Math.cos(x);
        return (x * x * x) * s + 2 * (k1 + k2) * x * (s - x * c) + 4 * k1 * k2 * (2 * (1 - c) - x * s);
      };
      var lo2 = Math.PI + 1e-7, hi2 = 2 * Math.PI - 1e-7, flo2 = fNoSway(lo2);
      for (var j = 0; j < 64; j++) {
        var mid2 = 0.5 * (lo2 + hi2);
        if (fNoSway(mid2) * flo2 <= 0) { hi2 = mid2; } else { lo2 = mid2; flo2 = fNoSway(mid2); }
      }
      return clamp(Math.PI / (0.5 * (lo2 + hi2)), 0.5, 1.0);
    }
  }

  function resolveColEffectiveLength(Hcol, modeKey, K1, K2, directVal) {
    var info = COL_END_MODES[modeKey] || COL_END_MODES.sway_frame;
    if (modeKey === "direct") {
      var l0d = clamp(num(directVal, Hcol), 0.2, 60);
      return { mode: modeKey, name: info.name, mu: l0d / Hcol, l0: l0d, sway: true, frame: false, base: info.base };
    }
    var mu = info.frame ? solveFrameMuAppendixE(K1, K2, info.sway) : info.mu;
    return { mode: modeKey, name: info.name, mu: mu, l0: mu * Hcol, sway: info.sway, frame: info.frame, base: info.base };
  }

  // 由上柱、下柱、柱顶/柱底左右梁的截面与跨度自动计算 GB 50017 附录 E 线刚度比 K1/K2、μ 与 l0
  function calcMemberMomentOfInertia(spec, axis) {
    if (!spec) { return 0; }
    var st = spec.secType || "H";
    var sec = calcSteelSection(st, {
      H: num(spec.H, 300), B: num(spec.B, 200),
      tw: num(spec.tw, 8), tf: num(spec.tf, 12),
      c: num(spec.c, 20), t: num(spec.t, 10), D: num(spec.D, 299)
    });
    return axis === "y" ? sec.Iy : sec.Ix;
  }

  // GB 50017-2017 附录E 注3：横梁远端支承条件对线刚度修正系数 αb
  function beamFarEndFactor(farEnd, sway) {
    if (farEnd === "pinned") { return sway ? 0.5 : 1.5; }
    if (farEnd === "fixed")  { return sway ? (2 / 3) : 2.0; }
    return 1.0; // farEnd === "rigid"（一般刚接框架梁）
  }

  function calcFrameKFromMembers(cfg) {
    var c = cfg || {};
    var sway = c.sway !== false;
    var axis = c.axis === "y" ? "y" : "x";
    var Hcol = clamp(num(c.Hcol, 4.5), 0.5, 40);
    var Ic = c.Ic != null ? Math.max(num(c.Ic, 1), 1) : calcMemberMomentOfInertia(c.colSec, axis);
    var ic = Ic / (Hcol * 1000); // mm^3

    // 上柱
    var iUp = 0;
    if (c.hasUpCol) {
      var Hup = clamp(num(c.Hup, Hcol), 0.5, 40);
      var Iup = c.upSameCol ? Ic : calcMemberMomentOfInertia(c.upSec, axis);
      iUp = Iup / (Hup * 1000);
    }

    // 柱顶左/右梁（绕强轴弯曲取 Ix）
    var ibTopL = 0, ibTopR = 0;
    if (c.topBeamL && c.topBeamL.enabled) {
      var IbTL = calcMemberMomentOfInertia(c.topBeamL, "x");
      var LbTL = clamp(num(c.topBeamL.L, 6.0), 0.5, 50);
      ibTopL = beamFarEndFactor(c.topBeamL.farEnd, sway) * IbTL / (LbTL * 1000);
    }
    if (c.topBeamR && c.topBeamR.enabled) {
      var IbTR = calcMemberMomentOfInertia(c.topBeamR, "x");
      var LbTR = clamp(num(c.topBeamR.L, 6.0), 0.5, 50);
      ibTopR = beamFarEndFactor(c.topBeamR.farEnd, sway) * IbTR / (LbTR * 1000);
    }
    var K1 = (ibTopL + ibTopR) / Math.max(ic + iUp, 1e-9);

    // 柱底：底层刚接(K2=10)、底层铰接(K2=0) 或 非底层(下柱+底梁)
    var baseType = c.baseType || "fixed";
    var iDn = 0, ibBotL = 0, ibBotR = 0, K2 = 10.0;
    if (baseType === "pinned") {
      K2 = 0.0;
    } else if (baseType === "fixed") {
      K2 = 10.0;
    } else {
      var Hdn = clamp(num(c.Hdn, Hcol), 0.5, 40);
      var Idn = c.dnSameCol ? Ic : calcMemberMomentOfInertia(c.dnSec, axis);
      iDn = Idn / (Hdn * 1000);
      if (c.botSameTop) {
        ibBotL = ibTopL;
        ibBotR = ibTopR;
      } else {
        if (c.botBeamL && c.botBeamL.enabled) {
          var IbBL = calcMemberMomentOfInertia(c.botBeamL, "x");
          var LbBL = clamp(num(c.botBeamL.L, 6.0), 0.5, 50);
          ibBotL = beamFarEndFactor(c.botBeamL.farEnd, sway) * IbBL / (LbBL * 1000);
        }
        if (c.botBeamR && c.botBeamR.enabled) {
          var IbBR = calcMemberMomentOfInertia(c.botBeamR, "x");
          var LbBR = clamp(num(c.botBeamR.L, 6.0), 0.5, 50);
          ibBotR = beamFarEndFactor(c.botBeamR.farEnd, sway) * IbBR / (LbBR * 1000);
        }
      }
      K2 = (ibBotL + ibBotR) / Math.max(ic + iDn, 1e-9);
    }

    var mu = solveFrameMuAppendixE(K1, K2, sway);
    return {
      sway: sway, baseType: baseType,
      Ic: Ic, ic: ic, iUp: iUp, iDn: iDn,
      ibTopL: ibTopL, ibTopR: ibTopR, ibBotL: ibBotL, ibBotR: ibBotR,
      K1: Number(K1.toFixed(3)),
      K2: Number(K2.toFixed(3)),
      mu: Number(mu.toFixed(3)),
      l0: Number((mu * Hcol).toFixed(2))
    };
  }

  function defaultSteelColParams(code) {
    var c = STEEL_CODES[code] ? code : "GB50017-2017";
    return {
      code: c,
      secType: "H",
      grade: "Q355",
      H: 300, B: 300, tw: 10, tf: 15, c: 20, t: 10, D: 299,
      isTapered: false, hEnd: 500, taperPos: 0.5,
      Hcol: 4.5,
      endModeX: "sway_frame", K1x: 1.2, K2x: 10.0, l0xDirect: 5.2,
      endModeY: "nonsway_frame", K1y: 1.0, K2y: 10.0, l0yDirect: 3.0,
      N: 1200, Mx: 120, My: 30, Vy: 80, Vx: 25, T: 0,
      seisGrade: "none",
      useSeisGammaRE: true,
      betaMode: "auto",
      psiX: -0.5, psiY: -0.5,
      betaMx: 1.0, betaMy: 1.0, betaB: 1.0,
      usePlastic: true,
      lamLim: STEEL_CODES[c].defLamLim
    };
  }

  function applyColSectionPreset(p, secType) {
    var list = COL_SEC_PRESETS[secType] || SEC_PRESETS[secType] || [];
    if (!list.length) { return p; }
    var pr = list.length > 1 ? list[1] : list[0];
    p.secType = secType;
    if (pr.H != null)  { p.H = pr.H; }
    if (pr.B != null)  { p.B = pr.B; }
    if (pr.tw != null) { p.tw = pr.tw; }
    if (pr.tf != null) { p.tf = pr.tf; }
    if (pr.c != null)  { p.c = pr.c; }
    if (pr.t != null)  { p.t = pr.t; }
    if (pr.D != null)  { p.D = pr.D; }
    return p;
  }

  function calcSteelColumn(raw) {
    var p = Object.assign(defaultSteelColParams(raw && raw.code), raw || {});
    var Hcol = clamp(num(p.Hcol, 4.5), 0.5, 40);
    var K1x = clamp(num(p.K1x, 1.2), 0, 1000), K2x = clamp(num(p.K2x, 10), 0, 1000);
    var K1y = clamp(num(p.K1y, 1.0), 0, 1000), K2y = clamp(num(p.K2y, 10), 0, 1000);
    var lxInfo = resolveColEffectiveLength(Hcol, p.endModeX, K1x, K2x, p.l0xDirect);
    var lyInfo = resolveColEffectiveLength(Hcol, p.endModeY, K1y, K2y, p.l0yDirect);

    var psiX = clamp(num(p.psiX, -0.5), -1, 1);
    var psiY = clamp(num(p.psiY, -0.5), -1, 1);
    var betaMode = p.betaMode === "manual" ? "manual" : "auto";
    var betaMx = betaMode === "auto"
      ? (lxInfo.sway ? 1.0 : Math.max(0.40, 0.65 + 0.35 * psiX))
      : clamp(num(p.betaMx, 1.0), 0.4, 1.2);
    var betaMy = betaMode === "auto"
      ? (lyInfo.sway ? 1.0 : Math.max(0.40, 0.65 + 0.35 * psiY))
      : clamp(num(p.betaMy, 1.0), 0.4, 1.2);

    var seisInfo = STEEL_COL_SEIS[p.seisGrade] || STEEL_COL_SEIS.none;
    var isSeis = p.seisGrade && p.seisGrade !== "none";
    var useGammaRE = isSeis && (p.useSeisGammaRE !== false);

    // 先按基础钢构件引擎求截面几何、宽厚比、静力应力与稳定系数（变截面自动传 Lmem=Hcol 与 hEnd/taperPos）
    var base = calcSteel({
      code: p.code, secType: p.secType, grade: p.grade,
      H: p.H, B: p.B, tw: p.tw, tf: p.tf, c: p.c, t: p.t, D: p.D,
      isTapered: !!p.isTapered, hEnd: p.hEnd, Lmem: Hcol, taperPos: p.taperPos,
      N: p.N, Mx: p.Mx, My: p.My, Vy: p.Vy, Vx: p.Vx, T: p.T,
      l0x: lxInfo.l0, l0y: lyInfo.l0,
      betaMx: betaMx, betaB: p.betaB,
      usePlastic: p.usePlastic,
      lamLim: p.lamLim
    });

    var s = base.sec, m = base.mat, f = base.forces, loc = base.local, st = base.strength, sb = base.stability, sl = base.slender;
    var pureAxial = (f.Mx <= 1e-3 && f.My <= 1e-3);
    var gammaRE = useGammaRE ? (pureAxial ? seisInfo.gammaRE_ax : seisInfo.gammaRE_bm) : 1.0;
    var fDesign = m.f / gammaRE;
    var fvDesign = m.fv / gammaRE;

    // 抗震长细比限值：GB 50011 §8.3.1 钢框架柱 [λ] = coeff * εk
    var seisLamLim = isSeis && seisInfo.lamCoeff ? Math.round(seisInfo.lamCoeff * m.epsK) : null;
    var userLamLim = clamp(num(p.lamLim, base.codeInfo.defLamLim), 40, 350);
    var effLamLim = seisLamLim != null ? Math.min(userLamLim, seisLamLim) : userLamLim;
    var slCol = Object.assign({}, sl, {
      userLamLim: userLamLim,
      seisLamLim: seisLamLim,
      lamLim: effLamLim,
      okX: sl.lamX <= effLamLim,
      okY: sl.lamYZ <= effLamLim,
      ok: sl.lamMax <= effLamLim
    });

    // 抗震板件宽厚比等级要求（GB 50017 表17.2.2-1 / GB 50011 §8.3.2）
    var reqClass = isSeis ? seisInfo.reqClass : null;
    var seisLocalOk = !reqClass || (secClassRank(loc.secClass) <= secClassRank(reqClass));
    var locCol = Object.assign({}, loc, {
      reqClass: reqClass,
      seisLocalOk: seisLocalOk,
      localOk: loc.localOk && seisLocalOk
    });

    // 抗震承载力调整系数 γRE 修正后的截面强度验算
    var sigEqAllowCol = 1.1 * fDesign;
    var etaNormalCol = st.sigTotal / fDesign;
    var fvEffCol = st.chiV * fvDesign;
    var etaShearCol = st.tauMax / fvEffCol;
    var etaEqCol = st.sigEq / sigEqAllowCol;
    var stCol = Object.assign({}, st, {
      fDesign: fDesign, fvDesign: fvDesign, fvEff: fvEffCol, sigEqAllow: sigEqAllowCol,
      etaNormal: etaNormalCol, etaShear: etaShearCol, etaEq: etaEqCol,
      okNormal: etaNormalCol <= 1.0, okShear: etaShearCol <= 1.0, okEq: etaEqCol <= 1.0,
      etaMax: Math.max(etaNormalCol, etaShearCol, etaEqCol),
      ok: etaNormalCol <= 1.0 && etaShearCol <= 1.0 && etaEqCol <= 1.0
    });

    // 轴压比 nu = N / (A * f)（GB 50011 按静力设计强度 f 评价延性）
    var nu = f.N > 0 ? (f.N * 1e3) / (s.A * m.f) : 0;
    var nuOk = nu <= seisInfo.nuWarn;

    // 双向压弯整体稳定（独立使用 betaMx 与 betaMy，并考虑 γRE；变截面按大端 sb.useA/sb.useWx/sb.useWy）
    var useA = (sb.useA != null ? sb.useA : loc.Ae), useWx = (sb.useWx != null ? sb.useWx : loc.Wex), useWy = (sb.useWy != null ? sb.useWy : loc.Wey);
    var gammaX = base.plastic.gammaX, gammaY = base.plastic.gammaY;
    var etaSec = sb.etaSec;
    var phiMin = Math.min(sb.phiX, sb.phiY);
    var etaAx = f.N > 0 ? (f.N * 1e3) / (phiMin * useA * fDesign) : 0;
    var okAx = etaAx <= 1.0;

    var inTerms = [0, 0, 0], outTerms = [0, 0, 0];
    if (f.isTension) {
      inTerms = [
        (Math.abs(f.N) * 1e3) / (useA * fDesign),
        (f.Mx * 1e6) / (gammaX * useWx * fDesign),
        (f.My * 1e6) / (gammaY * useWy * fDesign)
      ];
      outTerms = [
        0,
        (f.Mx * 1e6) / (sb.phiB * useWx * fDesign),
        (f.My * 1e6) / (gammaY * useWy * fDesign)
      ];
    } else if (f.N <= 1e-3) {
      inTerms = [0, (f.Mx * 1e6) / (gammaX * useWx * fDesign), (f.My * 1e6) / (gammaY * useWy * fDesign)];
      outTerms = [0, (f.Mx * 1e6) / (sb.phiB * useWx * fDesign), (f.My * 1e6) / (gammaY * useWy * fDesign)];
    } else {
      inTerms = [
        (f.N * 1e3) / (sb.phiX * useA * fDesign),
        (betaMx * f.Mx * 1e6) / (gammaX * useWx * sb.ampX * fDesign),
        (etaSec * betaMy * f.My * 1e6) / (useWy * fDesign)
      ];
      outTerms = [
        (f.N * 1e3) / (sb.phiY * useA * fDesign),
        (etaSec * betaMx * f.Mx * 1e6) / (sb.phiB * useWx * fDesign),
        (betaMy * f.My * 1e6) / (gammaY * useWy * sb.ampY * fDesign)
      ];
    }
    var etaIn = inTerms[0] + inTerms[1] + inTerms[2];
    var etaOut = outTerms[0] + outTerms[1] + outTerms[2];
    var etaStabMax = Math.max(etaAx, etaIn, etaOut);
    var sbCol = Object.assign({}, sb, {
      betaMx: betaMx, betaMy: betaMy,
      betaTx: betaMx, betaTy: betaMy,
      phiMin: phiMin, etaAx: etaAx, okAx: okAx,
      inTerms: inTerms, outTerms: outTerms,
      etaIn: etaIn, etaOut: etaOut,
      okIn: etaIn <= 1.0, okOut: etaOut <= 1.0,
      etaMax: etaStabMax,
      ok: okAx && etaIn <= 1.0 && etaOut <= 1.0
    });

    var checks = [
      { id: "sig",  name: "正应力组合强度",   val: fx(stCol.sigTotal, 1) + " MPa", lim: "≤ " + fx(fDesign, 1) + " MPa", ratio: stCol.etaNormal, ok: stCol.okNormal },
      { id: "tau",  name: "剪力与扭转合剪",   val: fx(stCol.tauMax, 1) + " MPa",   lim: "≤ " + fx(fvEffCol, 1) + " MPa", ratio: stCol.etaShear,  ok: stCol.okShear },
      { id: "eq",   name: "交界处折算应力",   val: fx(stCol.sigEq, 1) + " MPa",    lim: "≤ " + fx(sigEqAllowCol, 1) + " MPa", ratio: stCol.etaEq, ok: stCol.okEq },
      { id: "ax",   name: "轴心受压整体稳定", val: "η=" + fx(etaAx, 3),            lim: "≤ 1.000", ratio: etaAx, ok: okAx },
      { id: "in",   name: "强轴面内压弯稳定", val: "η=" + fx(etaIn, 3),            lim: "≤ 1.000", ratio: etaIn, ok: sbCol.okIn },
      { id: "out",  name: "弱轴面外压弯稳定", val: "η=" + fx(etaOut, 3),           lim: "≤ 1.000", ratio: etaOut, ok: sbCol.okOut },
      { id: "loc",  name: isSeis ? ("抗震局部稳定 (" + reqClass + ")") : "板件局部稳定", val: locCol.secClass + "级", lim: isSeis ? ("≤ " + reqClass + "级") : (loc.postBucklingUsed ? ("Ae/A=" + fx(loc.effAreaRatio * 100, 0) + "%") : "全截面有效"), ratio: locCol.localOk ? 0.65 : 1.15, ok: locCol.localOk },
      { id: "slam", name: "柱长细比验算",     val: "λmax=" + fx(slCol.lamMax, 1),  lim: "≤ " + effLamLim, ratio: slCol.lamMax / effLamLim, ok: slCol.ok }
    ];
    var failCount = checks.filter(function (c) { return !c.ok; }).length;
    var ok = failCount === 0;
    var etaMax = Math.max(stCol.etaMax, sbCol.etaMax, slCol.lamMax / effLamLim);

    var advices = [];
    if (!sbCol.ok) {
      if (etaOut > etaIn && etaOut > 1.0) {
        advices.push("弱轴面外稳定控制（η外=" + fx(etaOut, 3) + "，φy=" + fx(sbCol.phiY, 3) + "）：建议选用更宽翼缘 HW 截面、改用箱形/圆管柱，或增设柱间支撑减小面外计算长度 l₀y。");
      } else {
        advices.push("面内/轴压稳定不足（η内=" + fx(etaIn, 3) + "，φx=" + fx(sbCol.phiX, 3) + "）：建议增大截面高度或壁厚，或增强柱顶梁线刚度比 K₁ 以降低有侧移计算长度系数 μx=" + fx(lxInfo.mu, 2) + "。");
      }
    }
    if (!stCol.ok) {
      advices.push("截面强度超限（η强=" + fx(stCol.etaMax, 3) + "）：建议加大翼缘/腹板厚度或升级至 Q355/Q390/Q420 钢材。");
    }
    if (!slCol.ok) {
      advices.push("长细比 λmax=" + fx(slCol.lamMax, 1) + " 超过" + (isSeis ? (seisInfo.label + "限值 ") : "限值 ") + effLamLim + "：建议增大回转半径（优选箱形/圆管或宽翼缘 H 柱）或增设侧向支撑。");
    }
    if (!locCol.seisLocalOk && reqClass) {
      advices.push("当前截面等级为 " + locCol.secClass + " 级，不满足 " + seisInfo.label + " 塑性耗能区 " + reqClass + " 级板件宽厚比要求：请加厚翼缘/腹板（或改用厚壁箱形/圆管）。");
    } else if (loc.postBucklingUsed) {
      advices.push("截面存在 S5 级超限板件，已按有效宽度法折减（Ae/A=" + fx(loc.effAreaRatio * 100, 1) + "%），重要框架柱建议适当增厚板件避免局部屈曲。");
    }
    if (!nuOk) {
      advices.push("柱轴压比 n_u=" + fx(nu, 3) + " 偏高（建议 ≤" + fx(seisInfo.nuWarn, 2) + "），抗震延性储备偏低，建议适当加大柱截面面积。");
    }
    if (lxInfo.sway && lxInfo.mu > 1.8) {
      advices.push("强轴有侧移计算长度系数 μx=" + fx(lxInfo.mu, 2) + " 较大，建议核查框架整体抗侧刚度或增设柱间支撑转为无侧移体系。");
    }
    if (base.taper && base.taper.enabled) {
      if (base.taper.ratio > 4.0) {
        advices.push("楔形变截面柱高比 Hmax/Hmin=" + fx(base.taper.ratio, 2) + " > 4.0，超出常规门刚建议范围。");
      }
      advices.push("已按 GB 51022-2015 §7.1.2 / §7.1.5 验算变截面钢柱：强度与局稳按站位 x/Hc=" + fx(base.taper.pos, 2) + "（H=" + fx(base.taper.Huse, 0) + "mm，剪力修正 ΔV=" + fx(base.taper.deltaVy, 1) + "kN）；长细比与整体稳定按大端截面 Hmax=" + fx(base.taper.Hmax, 0) + "mm 验算。");
    }
    if (ok && advices.length === 0) {
      advices.push("钢柱各项静力" + (isSeis ? ("及" + seisInfo.label) : "") + "验算均满足 " + base.codeInfo.name + " 要求（综合应力比 η=" + fx(etaMax, 3) + "，轴压比 n_u=" + fx(nu, 3) + "）。");
    }

    return {
      memberType: "steel_col",
      params: p,
      codeInfo: base.codeInfo,
      sec: s, secMax: base.secMax, secMin: base.secMin, taper: base.taper, mat: m, forces: f,
      lengths: { l0x: lxInfo.l0, l0y: lyInfo.l0, l0xMm: lxInfo.l0 * 1000, l0yMm: lyInfo.l0 * 1000 },
      column: {
        Hcol: Hcol,
        endModeX: lxInfo.mode, endNameX: lxInfo.name, muX: lxInfo.mu, K1x: K1x, K2x: K2x, swayX: lxInfo.sway, frameX: lxInfo.frame,
        endModeY: lyInfo.mode, endNameY: lyInfo.name, muY: lyInfo.mu, K1y: K1y, K2y: K2y, swayY: lyInfo.sway, frameY: lyInfo.frame,
        baseFixed: lxInfo.base === "fixed",
        betaMode: betaMode, psiX: psiX, psiY: psiY, betaMx: betaMx, betaMy: betaMy,
        nu: nu, nuWarn: seisInfo.nuWarn, nuOk: nuOk,
        etaAx: etaAx, okAx: okAx
      },
      seismic: {
        grade: p.seisGrade || "none",
        isSeis: isSeis,
        label: seisInfo.label,
        useGammaRE: useGammaRE,
        gammaRE: gammaRE,
        seisLamLim: seisLamLim,
        effLamLim: effLamLim,
        reqClass: reqClass,
        seisLocalOk: seisLocalOk,
        fDesign: fDesign,
        fvDesign: fvDesign
      },
      plastic: base.plastic,
      local: locCol,
      strength: stCol,
      stability: sbCol,
      slender: slCol,
      checks: checks, advices: advices,
      ok: ok, failCount: failCount, etaMax: etaMax
    };
  }

  /* ==================== 9. 钢柱 CAD 竖向立面与截面示意图 ==================== */

  function drawSteelColElevationSVG(r, pal) {
    var W = 320, H = 205;
    var s = r.sec, f = r.forces, c = r.column, seis = r.seismic, st = r.strength, sb = r.stability, sl = r.slender, loc = r.local;
    var cx = 98, yTop = 44, yBot = 166, colH = yBot - yTop;
    var colW = 28, flW = 5.5;

    var out = ['<svg class="tbx-svg" viewBox="0 0 ' + W + ' ' + H + '" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="钢柱受力立面简图">'];
    out.push('<defs>' +
      '<pattern id="grd-sc" width="16" height="16" patternUnits="userSpaceOnUse"><path d="M 16 0 L 0 0 0 16" fill="none" stroke="' + pal.grid + '" stroke-width="0.8"/></pattern>' +
      '<marker id="arr-sc" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="' + pal.load + '"/></marker>' +
      '<marker id="arr-scm" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse"><path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="' + pal.momentStroke + '"/></marker>' +
      '<marker id="darr-sc" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 2 L 8 5 L 0 8 z" fill="' + pal.dim + '"/></marker>' +
      '</defs>');
    out.push('<rect width="100%" height="100%" fill="' + pal.bg + '"/>');
    out.push('<rect width="100%" height="100%" fill="url(#grd-sc)"/>');

    // 顶部标题与结论（与钢梁/混凝土柱简图完全统一）
    out.push('<text x="10" y="15" fill="' + pal.muted + '" font-size="9.6" font-weight="600">钢柱计算简图 · ' + esc(s.name) + ' · ' + esc(r.mat.grade) + '</text>');
    out.push('<text x="' + (W - 10) + '" y="15" text-anchor="end" fill="' + (r.ok ? pal.ok : pal.fail) + '" font-size="9.8" font-weight="700">' + (r.ok ? "✔ " : "✘ ") + 'ηmax = ' + fx(r.etaMax, 3) + '</text>');

    // 柱身（统一使用 pal.concFill / pal.concStroke；支持变截面楔形梯形柱身与验算站位标线）
    var tpC = r.taper || { enabled: false };
    if (tpC.enabled) {
      var hMaxC = Math.max(tpC.H1, tpC.H2, 1);
      var wBot = clamp((tpC.H1 / hMaxC) * 34, 14, 34);
      var wTop = clamp((tpC.H2 / hMaxC) * 34, 14, 34);
      var ptsCol = (cx - wTop / 2).toFixed(1) + ',' + yTop + ' ' +
                   (cx + wTop / 2).toFixed(1) + ',' + yTop + ' ' +
                   (cx + wBot / 2).toFixed(1) + ',' + yBot + ' ' +
                   (cx - wBot / 2).toFixed(1) + ',' + yBot;
      out.push('<polygon points="' + ptsCol + '" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.5"/>');
      if (s.type === "H" || s.type === "channel") {
        out.push('<line x1="' + (cx - wTop / 2 + 4.2).toFixed(1) + '" y1="' + yTop + '" x2="' + (cx - wBot / 2 + 4.2).toFixed(1) + '" y2="' + yBot + '" stroke="' + pal.concStroke + '" stroke-width="0.9"/>');
        out.push('<line x1="' + (cx + wTop / 2 - 4.2).toFixed(1) + '" y1="' + yTop + '" x2="' + (cx + wBot / 2 - 4.2).toFixed(1) + '" y2="' + yBot + '" stroke="' + pal.concStroke + '" stroke-width="0.9"/>');
      } else {
        out.push('<line x1="' + (cx - wTop / 2 + 4.2).toFixed(1) + '" y1="' + yTop + '" x2="' + (cx - wBot / 2 + 4.2).toFixed(1) + '" y2="' + yBot + '" stroke="' + pal.concStroke + '" stroke-width="0.85" stroke-dasharray="3.5,2.5"/>');
        out.push('<line x1="' + (cx + wTop / 2 - 4.2).toFixed(1) + '" y1="' + yTop + '" x2="' + (cx + wBot / 2 - 4.2).toFixed(1) + '" y2="' + yBot + '" stroke="' + pal.concStroke + '" stroke-width="0.85" stroke-dasharray="3.5,2.5"/>');
      }
      var ySt = yBot - (yBot - yTop) * tpC.pos;
      var wSt = wBot + (wTop - wBot) * tpC.pos;
      out.push('<line x1="' + (cx - wSt / 2 - 6).toFixed(1) + '" y1="' + ySt.toFixed(1) + '" x2="' + (cx + wSt / 2 + 6).toFixed(1) + '" y2="' + ySt.toFixed(1) + '" stroke="' + pal.accent + '" stroke-width="1.4" stroke-dasharray="3,2"/>');
      out.push('<text x="' + (cx + wSt / 2 + 8).toFixed(1) + '" y="' + (ySt + 3).toFixed(1) + '" fill="' + pal.accent + '" font-size="8.2" font-weight="700">H(x)=' + fx(tpC.Huse, 0) + '</text>');
      out.push('<text x="' + (cx + wTop / 2 + 5).toFixed(1) + '" y="' + (yTop + 8) + '" fill="' + pal.muted + '" font-size="7.8">H2=' + fx(tpC.H2, 0) + '</text>');
      out.push('<text x="' + (cx + wBot / 2 + 5).toFixed(1) + '" y="' + (yBot - 3) + '" fill="' + pal.muted + '" font-size="7.8">H1=' + fx(tpC.H1, 0) + '</text>');
    } else {
      out.push('<rect x="' + (cx - colW / 2) + '" y="' + yTop + '" width="' + colW + '" height="' + colH + '" rx="1.2" fill="' + pal.concFill + '" stroke="' + pal.concStroke + '" stroke-width="1.5"/>');
      if (s.type === "H" || s.type === "channel") {
        out.push('<line x1="' + (cx - colW / 2 + flW) + '" y1="' + yTop + '" x2="' + (cx - colW / 2 + flW) + '" y2="' + yBot + '" stroke="' + pal.concStroke + '" stroke-width="0.9"/>');
        out.push('<line x1="' + (cx + colW / 2 - flW) + '" y1="' + yTop + '" x2="' + (cx + colW / 2 - flW) + '" y2="' + yBot + '" stroke="' + pal.concStroke + '" stroke-width="0.9"/>');
      } else if (s.type === "box" || s.type === "pipe") {
        out.push('<line x1="' + (cx - colW / 2 + flW) + '" y1="' + yTop + '" x2="' + (cx - colW / 2 + flW) + '" y2="' + yBot + '" stroke="' + pal.concStroke + '" stroke-width="0.85" stroke-dasharray="3.5,2.5"/>');
        out.push('<line x1="' + (cx + colW / 2 - flW) + '" y1="' + yTop + '" x2="' + (cx + colW / 2 - flW) + '" y2="' + yBot + '" stroke="' + pal.concStroke + '" stroke-width="0.85" stroke-dasharray="3.5,2.5"/>');
      }
    }
    // 中心轴线与失稳虚线
    out.push('<line x1="' + cx + '" y1="' + (yTop - 4) + '" x2="' + cx + '" y2="' + (yBot + 6) + '" stroke="' + pal.dim + '" stroke-width="0.75" stroke-dasharray="5,3,1.5,3"/>');
    out.push('<path d="M ' + cx + ' ' + yBot + ' Q ' + (cx + (c.swayX ? 14 : 9)) + ' ' + ((yTop + yBot) / 2) + ' ' + (c.swayX ? (cx + 9) : cx) + ' ' + yTop + '" fill="none" stroke="' + pal.momentStroke + '" stroke-width="1.2" stroke-dasharray="3.5,2.5" opacity="0.85"/>');

    // 柱脚支座（刚接底板 或 铰接三角）
    if (c.baseFixed) {
      out.push('<rect x="' + (cx - 24) + '" y="' + yBot + '" width="48" height="4.5" rx="0.8" fill="' + pal.concStroke + '" opacity="0.85"/>');
      out.push('<line x1="' + (cx - 32) + '" y1="' + (yBot + 4.5) + '" x2="' + (cx + 32) + '" y2="' + (yBot + 4.5) + '" stroke="' + pal.concStroke + '" stroke-width="1.3"/>');
      for (var hx = cx - 26; hx <= cx + 26; hx += 8) {
        out.push('<line x1="' + hx + '" y1="' + (yBot + 4.5) + '" x2="' + (hx - 5) + '" y2="' + (yBot + 10.5) + '" stroke="' + pal.dim + '" stroke-width="0.9"/>');
      }
      out.push('<text x="' + cx + '" y="' + (yBot + 22) + '" text-anchor="middle" fill="' + pal.muted + '" font-size="8.6">刚接柱脚</text>');
    } else {
      out.push('<polygon points="' + cx + ',' + (yBot + 1.5) + ' ' + (cx - 10) + ',' + (yBot + 13) + ' ' + (cx + 10) + ',' + (yBot + 13) + '" fill="none" stroke="' + pal.concStroke + '" stroke-width="1.3"/>');
      out.push('<circle cx="' + cx + '" cy="' + (yBot + 1.5) + '" r="2.6" fill="' + pal.bg + '" stroke="' + pal.concStroke + '" stroke-width="1.2"/>');
      out.push('<line x1="' + (cx - 18) + '" y1="' + (yBot + 13) + '" x2="' + (cx + 18) + '" y2="' + (yBot + 13) + '" stroke="' + pal.concStroke + '" stroke-width="1.2"/>');
      out.push('<text x="' + cx + '" y="' + (yBot + 24) + '" text-anchor="middle" fill="' + pal.muted + '" font-size="8.6">铰接柱脚</text>');
    }

    // 柱顶轴力箭头 N
    if (Math.abs(f.N) > 1e-3) {
      if (f.isTension) {
        out.push('<line x1="' + cx + '" y1="' + (yTop - 3) + '" x2="' + cx + '" y2="' + (yTop - 21) + '" stroke="' + pal.ok + '" stroke-width="2" marker-end="url(#arr-sc)"/>');
      } else {
        out.push('<line x1="' + cx + '" y1="' + (yTop - 21) + '" x2="' + cx + '" y2="' + (yTop - 4) + '" stroke="' + pal.load + '" stroke-width="2" marker-end="url(#arr-sc)"/>');
      }
      out.push('<text x="' + (cx + 8) + '" y="' + (yTop - 11) + '" fill="' + (f.isTension ? pal.ok : pal.load) + '" font-size="9.4" font-weight="700">N=' + fx(f.N, 0) + 'kN</text>');
    }

    // 柱顶弯矩 Mx/My 与水平剪力 V
    if (f.Mx > 1e-3 || f.My > 1e-3) {
      out.push('<path d="M ' + (cx - 22) + ' ' + (yTop + 8) + ' A 14 12 0 0 1 ' + (cx - 8) + ' ' + (yTop - 6) + '" fill="none" stroke="' + pal.momentStroke + '" stroke-width="1.6" marker-end="url(#arr-scm)"/>');
      out.push('<text x="' + (cx - 24) + '" y="' + (yTop - 4) + '" text-anchor="end" fill="' + pal.momentStroke + '" font-size="8.8" font-weight="700">Mx=' + fx(f.Mx, 0) + '</text>');
      if (f.My > 1e-3) {
        out.push('<text x="' + (cx - 24) + '" y="' + (yTop + 6) + '" text-anchor="end" fill="' + pal.momentStroke + '" font-size="8.3">My=' + fx(f.My, 0) + '</text>');
      }
    }
    if (f.Vy > 1e-3 || f.Vx > 1e-3) {
      out.push('<line x1="' + (cx + 38) + '" y1="' + (yTop + 10) + '" x2="' + (cx + colW / 2 + 4) + '" y2="' + (yTop + 10) + '" stroke="' + pal.rebarComp + '" stroke-width="1.5" marker-end="url(#arr-sc)"/>');
      out.push('<text x="' + (cx + 40) + '" y="' + (yTop + 13) + '" fill="' + pal.rebarComp + '" font-size="8.4" font-weight="600">V=' + fx(Math.max(f.Vy, f.Vx), 0) + '</text>');
    }

    // 左侧柱高与计算长度系数标注
    var dimX = 48;
    out.push('<line x1="' + dimX + '" y1="' + yTop + '" x2="' + dimX + '" y2="' + yBot + '" stroke="' + pal.dim + '" stroke-width="1" marker-start="url(#darr-sc)" marker-end="url(#darr-sc)"/>');
    out.push('<text x="' + (dimX - 4) + '" y="' + ((yTop + yBot) / 2 - 6) + '" text-anchor="end" fill="' + pal.text + '" font-size="8.8" font-weight="700">Hc=' + fx(c.Hcol, 1) + 'm</text>');
    out.push('<text x="' + (dimX - 4) + '" y="' + ((yTop + yBot) / 2 + 6) + '" text-anchor="end" fill="' + pal.muted + '" font-size="8.2">μx=' + fx(c.muX, 2) + '</text>');
    out.push('<text x="' + (dimX - 4) + '" y="' + ((yTop + yBot) / 2 + 17) + '" text-anchor="end" fill="' + pal.muted + '" font-size="8.2">μy=' + fx(c.muY, 2) + '</text>');

    // 右侧 5 项利用率仪表条（与钢梁底部仪表条一致的通透轨道色）
    var bx = 172, bw = 136, by0 = 42, stepY = 23;
    var bars = [
      { lb: "强度",   val: st.etaMax, ok: st.ok },
      { lb: "面内稳", val: sb.etaIn,  ok: sb.okIn },
      { lb: "面外稳", val: sb.etaOut, ok: sb.okOut },
      { lb: "长细比", val: sl.lamMax / Math.max(sl.lamLim, 1), ok: sl.ok, txt: fx(sl.lamMax, 0) + "/" + sl.lamLim },
      { lb: "局稳",   val: loc.localOk ? 0.62 : 1.08, ok: loc.localOk, txt: loc.secClass + (seis.reqClass ? ("/" + seis.reqClass) : "级") }
    ];
    bars.forEach(function (b, idx) {
      var yy = by0 + idx * stepY;
      var fillW = clamp(b.val, 0, 1.15) / 1.15 * bw;
      var col = !b.ok ? pal.fail : (b.val > 0.85 ? pal.accent : pal.ok);
      out.push('<text x="' + bx + '" y="' + (yy - 2) + '" fill="' + pal.muted + '" font-size="8.6">' + b.lb + '</text>');
      out.push('<text x="' + (bx + bw) + '" y="' + (yy - 2) + '" text-anchor="end" fill="' + col + '" font-size="8.8" font-weight="700">' + (b.txt || ("η=" + fx(b.val, 2))) + (b.ok ? " ✔" : " ✘") + '</text>');
      out.push('<rect x="' + bx + '" y="' + (yy + 1.5) + '" width="' + bw + '" height="6.5" rx="3.2" fill="rgba(128,140,170,0.20)"/>');
      out.push('<rect x="' + bx + '" y="' + (yy + 1.5) + '" width="' + Math.max(3, fillW).toFixed(1) + '" height="6.5" rx="3.2" fill="' + col + '"/>');
      var xLim = bx + (1.0 / 1.15) * bw;
      out.push('<line x1="' + xLim.toFixed(1) + '" y1="' + (yy + 0.5) + '" x2="' + xLim.toFixed(1) + '" y2="' + (yy + 9) + '" stroke="' + pal.dim + '" stroke-width="0.8" stroke-dasharray="2,1"/>');
    });

    // 右下角抗震/轴压比信息摘要卡片（无深黑背景）
    out.push('<rect x="' + bx + '" y="158" width="' + bw + '" height="36" rx="4.5" fill="' + pal.momentFill + '" stroke="' + pal.dim + '" stroke-opacity="0.45" stroke-width="0.8"/>');
    out.push('<text x="' + (bx + 7) + '" y="172" fill="' + pal.text + '" font-size="8.6" font-weight="700">' + esc(seis.label) + (seis.isSeis ? (' · γRE=' + fx(seis.gammaRE, 2)) : ' · 静力组合') + '</text>');
    out.push('<text x="' + (bx + 7) + '" y="186" fill="' + (c.nuOk ? pal.muted : pal.accent) + '" font-size="8.3">轴压比 n=' + fx(c.nu, 3) + ' · l₀=' + fx(r.lengths.l0x, 1) + '/' + fx(r.lengths.l0y, 1) + 'm</text>');

    out.push('</svg>');
    return out.join("");
  }

  function renderSteelColSVG(r, pal, viewMode) {
    var leftSvg = drawSteelColElevationSVG(r, pal);
    var rightSvg = drawSteelSectionSVG(r, pal);
    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + leftSvg + '</div>'; }
    if (viewMode === "sec")  { return '<div class="tbx-svg-grid single">' + rightSvg + '</div>'; }
    return '<div class="tbx-svg-grid">' + leftSvg + rightSvg + '</div>';
  }

  /* ==================== 10. 钢柱计算书（简化版 & 详细版） ==================== */

  function renderSteelColCalcHtml(r, mode) {
    var s = r.sec, m = r.mat, f = r.forces, L = r.lengths, c = r.column, seis = r.seismic;
    var loc = r.local, st = r.strength, sb = r.stability, sl = r.slender;
    var isDetail = (mode === "detail");
    var h = [];
    var tpCr = r.taper || { enabled: false };
    var secSizeTxt = s.type === "pipe"
      ? ("Φ" + s.D + "×" + s.t)
      : ((s.type === "c_cold" || s.type === "z_cold")
        ? (s.name + " " + s.H + "×" + s.B + "×" + s.cLip + "×" + s.t)
        : (tpCr.enabled
          ? ("变截面" + s.name + " (" + fx(tpCr.H1, 0) + "~" + fx(tpCr.H2, 0) + ")×" + s.B + "×" + s.tw + "×" + s.tf + "（验算 H=" + fx(tpCr.Huse, 0) + "）")
          : (s.name + " " + s.H + "×" + s.B + "×" + s.tw + "×" + s.tf)));
    var useA = (sb.useA != null ? sb.useA : loc.Ae), useWx = (sb.useWx != null ? sb.useWx : loc.Wex), useWy = (sb.useWy != null ? sb.useWy : loc.Wey);

    h.push('<div class="tbx-report-title">钢柱构件结构计算书（' + (isDetail ? "详细版" : "简化版") + '）</div>');
    h.push(auditHeaderHtml(
      r.codeInfo.name + (seis.isSeis ? " & GB 50011-2010" : ""),
      secSizeTxt + " · " + m.grade + " · " + seis.label + (seis.isSeis ? (" (γRE=" + fx(seis.gammaRE, 2) + ")") : "")
    ));

    if (!isDetail) {
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、钢柱设计参数与计算长度</h3>' +
        '<table class="tbx-tbl"><tbody>' +
        '<tr><th>截面与钢材</th><td><b>' + esc(secSizeTxt) + '</b> · ' + esc(m.grade) + '（f=' + m.f + ' / fv=' + m.fv + ' MPa' + (seis.isSeis ? ('，抗震 f/γRE=' + fx(seis.fDesign, 1) + ' MPa') : '') + '）</td><th>截面特性</th><td>A=' + fx(s.A / 100, 1) + ' cm²，ix=' + fx(s.ix, 1) + ' / iy=' + fx(s.iy, 1) + ' mm</td></tr>' +
        '<tr><th>柱高与计算长度</th><td>Hc=' + fx(c.Hcol, 2) + ' m · <b>μx=' + fx(c.muX, 2) + '</b> (l₀x=' + fx(L.l0x, 2) + ' m) · <b>μy=' + fx(c.muY, 2) + '</b> (l₀y=' + fx(L.l0y, 2) + ' m)</td><th>抗震与轴压比</th><td>' + esc(seis.label) + ' · n_u=<b>' + fx(c.nu, 3) + '</b>（参考≤' + fx(c.nuWarn, 2) + '）</td></tr>' +
        '<tr><th>设计内力</th><td colspan="3">N=' + fx(f.N, 1) + ' kN，Mx=' + fx(f.Mx, 1) + ' kN·m，My=' + fx(f.My, 1) + ' kN·m，Vy=' + fx(f.Vy, 1) + ' kN，Vx=' + fx(f.Vx, 1) + ' kN，T=' + fx(f.T, 1) + ' kN·m' + (tpCr.enabled ? (' · <b>变截面 H₁→H₂=' + fx(tpCr.H1, 0) + '→' + fx(tpCr.H2, 0) + 'mm (tanα=' + fx(tpCr.tanAlpha, 3) + ', ΔV=' + fx(tpCr.deltaVy, 1) + 'kN)</b>') : '') + '</td></tr>' +
        '</tbody></table></div>');

      h.push('<div class="tbx-sec" id="sec-stab"><h3>二、钢柱核心验算汇总</h3>' +
        '<table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th>应力比</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") +
        '</tbody></table></div>');

      h.push('<div class="tbx-sec" id="sec-local"><h3>三、板件局部稳定与抗震宽厚比</h3>' +
        '<table class="tbx-tbl"><thead><tr><th>板件</th><th>宽厚比</th><th>限值</th><th>等级</th><th>有效系数 ρ</th><th>结论</th></tr></thead><tbody>' +
        loc.items.map(function (it) {
          return '<tr><td>' + esc(it.part) + '</td><td><b>' + fx(it.val, 2) + '</b></td><td>' + fx(it.lim, 1) + '</td><td>' + esc(it.cls) + '</td><td>' + fx(it.rho, 3) + '</td><td>' + badge(it.ok) + '</td></tr>';
        }).join("") +
        '</tbody></table>' +
        (seis.reqClass ? ('<div class="tbx-note">抗震宽厚比要求：' + esc(seis.label) + '要求截面等级 ≤ <b>' + esc(seis.reqClass) + '级</b>，当前为 <b>' + esc(loc.secClass) + '级</b> ' + badge(loc.seisLocalOk) + '</div>') : '') +
        '</div>');

      h.push('<div class="tbx-sec" id="sec-strength"><h3>四、强度与稳定关键系数</h3>' +
        '<table class="tbx-tbl"><tbody>' +
        '<tr><th>稳定系数</th><td>φx=<b>' + fx(sb.phiX, 3) + '</b>（' + s.clsX + '类），φy=<b>' + fx(sb.phiY, 3) + '</b>（' + s.clsY + '类），φb=<b>' + fx(sb.phiB, 3) + '</b></td><th>等效弯矩系数</th><td>βmx=<b>' + fx(c.betaMx, 2) + '</b>，βmy=<b>' + fx(c.betaMy, 2) + '</b></td></tr>' +
        '<tr><th>强度应力</th><td>σ=' + fx(st.sigTotal, 1) + ' MPa，τ=' + fx(st.tauMax, 1) + ' MPa，σeq=' + fx(st.sigEq, 1) + ' MPa</td><th>长细比</th><td>λx=' + fx(sl.lamX, 1) + '，λy=' + fx(sl.lamYZ, 1) + ' ≤ [' + sl.lamLim + ']</td></tr>' +
        '</tbody></table></div>');
    } else {
      // 详细版（审核校对级：全公式 + 逐参代入 + 单位换算 + 规范条文，完整支持人工复核）
      var fd = seis.fDesign, fvd = seis.fvDesign;
      var fdLbl = seis.isSeis ? "f/γRE" : "f";
      var gM = s.A * 0.00785; // 钢材密度 7850 kg/m³ → mm² × 1e-6 × 7850
      var colGeomLines = [];
      if (s.type === "H") {
        colGeomLines.push('腹板净高 <code>hw = H - 2tf</code> = ' + s.H + ' - 2×' + s.tf + ' = <b>' + fx(s.hw, 1) + ' mm</b>；翼缘外伸宽 <code>b₁ = (B - tw)/2</code> = (' + s.B + ' - ' + s.tw + ')/2 = <b>' + fx(s.bOut, 1) + ' mm</b>');
        colGeomLines.push('毛面积 <code>A = 2B·tf + hw·tw</code> = 2×' + s.B + '×' + s.tf + ' + ' + fx(s.hw, 1) + '×' + s.tw + ' = <b>' + fx(s.A, 1) + ' mm²</b>（' + fx(s.A / 100, 2) + ' cm²）；线重 <code>g = A×7850×10⁻⁶</code> = <b>' + fx(gM, 2) + ' kg/m</b>');
        colGeomLines.push('强轴惯性矩 <code>Ix = [B·H³ - (B-tw)·hw³]/12</code> = [' + s.B + '×' + s.H + '³ - ' + fx(s.B - s.tw, 1) + '×' + fx(s.hw, 1) + '³]/12 = <b>' + fx(s.Ix, 0) + ' mm⁴</b>（' + fx(s.Ix / 1e4, 1) + ' cm⁴）');
        colGeomLines.push('弱轴惯性矩 <code>Iy = (2tf·B³ + hw·tw³)/12</code> = (2×' + s.tf + '×' + s.B + '³ + ' + fx(s.hw, 1) + '×' + s.tw + '³)/12 = <b>' + fx(s.Iy, 0) + ' mm⁴</b>（' + fx(s.Iy / 1e4, 1) + ' cm⁴）');
        colGeomLines.push('抗扭与翘曲：<code>It = (2B·tf³ + hw·tw³)/3</code> = <b>' + fx(s.It, 0) + ' mm⁴</b>（' + fx(s.It / 1e4, 2) + ' cm⁴），<code>Iw = Iy·(H-tf)²/4</code> = <b>' + fx(s.Iw, 0) + ' mm⁶</b>（' + fx(s.Iw / 1e6, 1) + ' cm⁶），<code>Wt</code> = ' + fx(s.Wt, 0) + ' mm³，<code>Wω</code> = ' + fx(s.Ww, 0) + ' mm⁴');
      } else if (s.type === "box") {
        colGeomLines.push('内空尺寸 <code>hw = H - 2tf</code> = ' + fx(s.hw, 1) + ' mm，<code>b₀ = B - 2tw</code> = ' + fx(s.bOut, 1) + ' mm；中线面积 <code>A₀ = (B-tw)(H-tf)</code> = <b>' + fx(s.A0, 0) + ' mm²</b>');
        colGeomLines.push('毛面积 <code>A = B·H - b₀·hw</code> = ' + s.B + '×' + s.H + ' - ' + fx(s.bOut, 1) + '×' + fx(s.hw, 1) + ' = <b>' + fx(s.A, 1) + ' mm²</b>（' + fx(s.A / 100, 2) + ' cm²）；线重 <code>g = A×7850×10⁻⁶</code> = <b>' + fx(gM, 2) + ' kg/m</b>');
        colGeomLines.push('惯性矩 <code>Ix = (B·H³ - b₀·hw³)/12</code> = <b>' + fx(s.Ix, 0) + ' mm⁴</b>（' + fx(s.Ix / 1e4, 1) + ' cm⁴）；<code>Iy = (H·B³ - hw·b₀³)/12</code> = <b>' + fx(s.Iy, 0) + ' mm⁴</b>（' + fx(s.Iy / 1e4, 1) + ' cm⁴）');
        colGeomLines.push('闭口抗扭：<code>It = 4A₀²/[2(B-tw)/tf + 2(H-tf)/tw]</code> = <b>' + fx(s.It, 0) + ' mm⁴</b>（' + fx(s.It / 1e4, 2) + ' cm⁴），<code>Wt = 2A₀·min(tw,tf)</code> = <b>' + fx(s.Wt, 0) + ' mm³</b>（无翘曲）');
      } else if (s.type === "pipe") {
        var dInC = s.D - 2 * s.t;
        colGeomLines.push('外径 D=' + s.D + ' mm，壁厚 t=' + s.t + ' mm，内径 <code>d = D - 2t</code> = ' + fx(dInC, 1) + ' mm；线重 <code>g = A×7850×10⁻⁶</code> = <b>' + fx(gM, 2) + ' kg/m</b>');
        colGeomLines.push('<code>A = π(D² - d²)/4</code> = <b>' + fx(s.A, 1) + ' mm²</b>（' + fx(s.A / 100, 2) + ' cm²）；<code>Ix = Iy = π(D⁴ - d⁴)/64</code> = <b>' + fx(s.Ix, 0) + ' mm⁴</b>（' + fx(s.Ix / 1e4, 1) + ' cm⁴）');
        colGeomLines.push('闭口圆管抗扭：<code>It = 2Ix</code> = <b>' + fx(s.It, 0) + ' mm⁴</b>，<code>Wt = 2Wx</code> = <b>' + fx(s.Wt, 0) + ' mm³</b>（无翘曲）');
      } else {
        colGeomLines.push('截面尺寸：' + esc(secSizeTxt) + '（hw=' + fx(s.hw, 1) + ' mm，b₁=' + fx(s.bOut, 1) + ' mm）；<code>A = ' + fx(s.A, 1) + ' mm²</code>（' + fx(s.A / 100, 2) + ' cm²）；线重 <code>g = ' + fx(gM, 2) + ' kg/m</code>');
        colGeomLines.push('惯性矩：<code>Ix = ' + fx(s.Ix, 0) + ' mm⁴</code>（' + fx(s.Ix / 1e4, 1) + ' cm⁴），<code>Iy = ' + fx(s.Iy, 0) + ' mm⁴</code>（' + fx(s.Iy / 1e4, 1) + ' cm⁴）' + (s.x0 > 0 ? ('；剪心距 <code>x₀ = ' + fx(s.x0, 1) + ' mm</code>，<code>i₀ = ' + fx(s.i0, 1) + ' mm</code>') : ''));
        colGeomLines.push('抗扭参数：<code>It = ' + fx(s.It, 0) + ' mm⁴</code>，<code>Iw = ' + fx(s.Iw, 0) + ' mm⁶</code>，<code>Wt = ' + fx(s.Wt, 0) + ' mm³</code>，<code>Wω = ' + fx(s.Ww, 0) + ' mm⁴</code>');
      }
      colGeomLines.push('模量与回转半径：<code>Wx = 2Ix/H</code> = <b>' + fx(s.Wx, 0) + ' mm³</b>（' + fx(s.Wx / 1e3, 1) + ' cm³），<code>Wy</code> = <b>' + fx(s.Wy, 0) + ' mm³</b>（' + fx(s.Wy / 1e3, 1) + ' cm³）；<code>ix = √(Ix/A)</code> = <b>' + fx(s.ix, 2) + ' mm</b>，<code>iy = √(Iy/A)</code> = <b>' + fx(s.iy, 2) + ' mm</b>；面积矩 <code>Sx = ' + fx(s.Sx, 0) + ' mm³</code>，<code>Sy = ' + fx(s.Sy, 0) + ' mm³</code>');

      // 一、设计资料、抗震参数、内力与截面特性
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、钢柱设计依据、抗震参数与截面几何特性</h3><div class="tbx-formula-box">' +
        eqStep("1. 钢材强度、抗震等级与承载力调整系数 γRE", r.codeInfo.name + (seis.isSeis ? " & GB 50011 表5.4.2" : ""), [
          '钢材牌号 <b>' + esc(m.grade) + '</b>（最大板厚 t=' + fx(s.tMax, 1) + ' mm' + (m.tRule ? ('，' + esc(m.tRule)) : '') + '）：静力强度 <code>f = ' + m.f + ' MPa</code>，<code>fv = ' + m.fv + ' MPa</code>，<code>fy = ' + m.fy + ' MPa</code>，<code>E = ' + m.E + ' MPa</code>，<code>G = ' + m.G + ' MPa</code>，<code>εk = √(235/fy) = √(235/' + m.fy + ') = ' + fx(m.epsK, 4) + '</code>',
          seis.isSeis
            ? ('抗震等级：<b>' + esc(seis.label) + '</b>；承载力抗震调整系数 <code>γRE = ' + fx(seis.gammaRE, 2) + '</code> → 抗震设计强度 <code>f/γRE = ' + m.f + '/' + fx(seis.gammaRE, 2) + ' = ' + fx(fd, 1) + ' MPa</code>，<code>fv/γRE = ' + m.fv + '/' + fx(seis.gammaRE, 2) + ' = ' + fx(fvd, 1) + ' MPa</code>')
            : '非抗震静力组合设计：<code>γRE = 1.00</code>，采用静力强度设计值 <code>f = ' + m.f + ' MPa</code>，<code>fv = ' + m.fv + ' MPa</code>',
          '轴压比校核（GB 50011 按静力 f）：<code>n_u = N·10³ / (A·f)</code> = (' + fx(Math.max(0, f.N), 1) + '×10³) / (' + fx(s.A, 1) + '×' + m.f + ') = <b>' + fx(c.nu, 3) + '</b>（参考建议 ≤ ' + fx(c.nuWarn, 2) + '）' + (c.nuOk ? badge(true, "合理") : '<span class="tbx-badge warn">▲ 偏高</span>')
        ]) +
        eqStep("2. 设计内力与截面塑性发展系数", "GB 50017 表8.1.1", [
          '设计内力（压+拉-）：<code>N = ' + fx(f.N, 1) + ' kN</code>，<code>Mx = ' + fx(f.Mx, 2) + ' kN·m</code>，<code>My = ' + fx(f.My, 2) + ' kN·m</code>，<code>Vy = ' + fx(f.Vy, 1) + ' kN</code>，<code>Vx = ' + fx(f.Vx, 1) + ' kN</code>，<code>T = ' + fx(f.T, 2) + ' kN·m</code>',
          '截面塑性发展系数：<b>γx = ' + fx(r.plastic.gammaX, 2) + '，γy = ' + fx(r.plastic.gammaY, 2) + '</b>（' + (r.plastic.allow ? ('截面 ' + esc(loc.secClass) + ' 级且无扭矩，计入塑性发展') : '因截面等级 S4/S5、冷弯规范、受扭或用户设置取 1.00') + '）'
        ]) +
        (tpCr.enabled ? eqStep("3. 楔形变截面钢柱参数与抗剪修正", "GB 51022-2015 §7.1.2 / §7.1.5", [
          '柱底 <code>H₁ = ' + fx(tpCr.H1, 0) + ' mm</code>，柱顶 <code>H₂ = ' + fx(tpCr.H2, 0) + ' mm</code>，柱高 <code>Hc = ' + fx(c.Hcol, 2) + ' m</code>，验算站位 <code>ξ = x/Hc = ' + fx(tpCr.pos, 2) + '</code>',
          '当前站位高：<code>H(x) = ' + fx(tpCr.Huse, 1) + ' mm</code>；楔率 <code>Hmax/Hmin = ' + fx(tpCr.ratio, 2) + '</code>；腹板坡度 <code>tanα = ' + fx(tpCr.tanAlpha, 4) + '</code>',
          '倾角抗剪修正：<code>Vy,eff = |Vy + Mx/H(x)·tanα/2|</code> = <b>' + fx(tpCr.VyEff, 1) + ' kN</b>（ΔV=' + fx(tpCr.deltaVy, 2) + ' kN）',
          '强度与局稳按当前站位截面 <b>H(x)=' + fx(tpCr.Huse, 0) + ' mm</b> 验算；长细比与整体稳定按大端截面 <b>Hmax=' + fx(tpCr.Hmax, 0) + ' mm</b> 整柱唯一验算。'
        ]) : '') +
        eqStep(tpCr.enabled ? "4. 当前验算站位毛截面几何与抗扭/翘曲特性推导" : "3. 毛截面几何与抗扭/翘曲特性推导", esc(secSizeTxt), colGeomLines) +
        '</div></div>');

      // 二、计算长度系数 μ（附录E）、长细比与轴心受压稳定系数 φ（附录D 完整代入）
      var muXLine = c.frameX
        ? ('强轴（' + esc(c.endNameX) + '）：线刚度比 <code>K₁ = ' + fx(c.K1x, 3) + '，K₂ = ' + fx(c.K2x, 3) + '</code> → ' + (c.swayX ? '有侧移方程 (x²-36K₁K₂)sinx - 6(K₁+K₂)x·cosx = 0' : '无侧移方程 x³sinx + 2(K₁+K₂)x(sinx-x·cosx) + 4K₁K₂[2(1-cosx)-x·sinx] = 0') + ' → <b>μx = ' + fx(c.muX, 3) + '</b> → <code>l₀x = μx·Hc</code> = ' + fx(c.muX, 3) + '×' + fx(c.Hcol, 2) + ' = <b>' + fx(L.l0x, 2) + ' m</b>（' + fx(L.l0xMm, 0) + ' mm）')
        : ('强轴（' + esc(c.endNameX) + '）：<b>μx = ' + fx(c.muX, 3) + '</b> → <code>l₀x = ' + fx(L.l0x, 2) + ' m</code>（' + fx(L.l0xMm, 0) + ' mm）');
      var muYLine = c.frameY
        ? ('弱轴（' + esc(c.endNameY) + '）：线刚度比 <code>K₁ = ' + fx(c.K1y, 3) + '，K₂ = ' + fx(c.K2y, 3) + '</code> → ' + (c.swayY ? '有侧移超越方程' : '无侧移超越方程') + ' → <b>μy = ' + fx(c.muY, 3) + '</b> → <code>l₀y = μy·Hc</code> = ' + fx(c.muY, 3) + '×' + fx(c.Hcol, 2) + ' = <b>' + fx(L.l0y, 2) + ' m</b>（' + fx(L.l0yMm, 0) + ' mm）')
        : ('弱轴（' + esc(c.endNameY) + '）：<b>μy = ' + fx(c.muY, 3) + '</b> → <code>l₀y = ' + fx(L.l0y, 2) + ' m</code>（' + fx(L.l0yMm, 0) + ' mm）');

      var pxC = sb.phiXInfo, pyC = sb.phiYInfo;
      var phiColEq = function (info, lamName, lamVal, phiName) {
        var lnVal = info.ln != null ? info.ln : (lamVal / Math.PI) * Math.sqrt(m.fy / m.E);
        if (info.small) {
          return '<b>' + phiName + '（' + info.cls + '类柱子曲线，α₁=' + info.a1 + '）</b>：<code>λn = (' + lamName + '/π)·√(fy/E)</code> = (' + fx(lamVal, 2) + '/π)×√(' + m.fy + '/' + m.E + ') = <b>' + fx(lnVal, 4) + '</b> ≤ 0.215 → <code>' + phiName + ' = 1 - α₁·λn²</code> = 1 - ' + info.a1 + '×' + fx(lnVal, 4) + '² = <b>' + fx(info.phi, 4) + '</b>';
        }
        return '<b>' + phiName + '（' + info.cls + '类柱子曲线，α₂=' + info.a2 + ', α₃=' + info.a3 + '）</b>：<code>λn = (' + lamName + '/π)·√(fy/E)</code> = (' + fx(lamVal, 2) + '/π)×√(' + m.fy + '/' + m.E + ') = <b>' + fx(lnVal, 4) + '</b> ＞ 0.215 → <code>T = α₂ + α₃·λn + λn²</code> = ' + info.a2 + ' + ' + info.a3 + '×' + fx(lnVal, 4) + ' + ' + fx(lnVal, 4) + '² = <b>' + fx(info.T, 4) + '</b> → <code>' + phiName + ' = [T - √(T² - 4λn²)] / (2λn²)</code> = [' + fx(info.T, 4) + ' - √(' + fx(info.T, 4) + '² - 4×' + fx(lnVal, 4) + '²)] / (2×' + fx(lnVal, 4) + '²) = <b>' + fx(info.phi, 4) + '</b>';
      };
      var slendColLines = [
        '<code>λx = l₀x / ix</code> = ' + fx(L.l0xMm, 0) + ' / ' + fx(s.ix, 2) + ' = <b>' + fx(sl.lamX, 2) + '</b>',
        '<code>λy = l₀y / iy</code> = ' + fx(L.l0yMm, 0) + ' / ' + fx(s.iy, 2) + ' = <b>' + fx(sl.lamY, 2) + '</b>'
      ];
      if (sl.lamW > 0) {
        slendColLines.push('单轴对称开口截面扭转屈曲：<code>Ncr,ω = (π²E·Iw/l₀y² + G·It)/i₀²</code> = <b>' + fx(sl.NcrW, 1) + ' kN</b> → <code>λω = √(π²E·A/Ncr,ω)</code> = <b>' + fx(sl.lamW, 2) + '</b>，<code>β₀ = 1 - (x₀/i₀)²</code> = ' + fx(sl.beta0, 4) + ' → 换算弯扭长细比 <code>λyz = √{0.5·[(λy²+λω²) + √((λy²+λω²)² - 4β₀λy²λω²)]}</code> = <b>' + fx(sl.lamYZ, 2) + '</b>');
      }
      slendColLines.push('控制长细比 <code>λmax = max(λx, ' + (sl.lamW > 0 ? 'λyz' : 'λy') + ') = ' + fx(sl.lamMax, 2) + '</code> ' + (sl.ok ? "≤" : "＞") + ' 限值 <b>[' + sl.lamLim + ']</b>' + (seis.seisLamLim ? ('（取用户限值 ' + sl.userLamLim + ' 与' + seis.label + '限值 ' + seis.seisLamLim + ' 之较小值）') : '') + ' ' + badge(sl.ok));
      slendColLines.push(phiColEq(pxC, "λx", sl.lamX, "φx"));
      slendColLines.push(phiColEq(pyC, sl.lamW > 0 ? "λyz" : "λy", sl.lamYZ, "φy"));

      h.push('<div class="tbx-sec" id="sec-slender"><h3>二、计算长度（附录E）、长细比与轴心受压稳定系数 φ</h3><div class="tbx-formula-box">' +
        eqStep("1. 柱有效计算长度 l₀x / l₀y 推导", "GB 50017 附录E 表E.0.1 / E.0.2", [
          '柱几何高度 <code>Hc = ' + fx(c.Hcol, 2) + ' m</code>（' + fx(c.Hcol * 1000, 0) + ' mm）',
          muXLine,
          muYLine
        ]) +
        eqStep("2. 长细比验算与轴压稳定系数 φx / φy（附录D 完整代入）", "GB 50017 §7.2 / 附录D" + (seis.isSeis ? " & GB 50011 §8.3.1" : ""), slendColLines) +
        '</div></div>');

      // 三、板件局部稳定与抗震宽厚比等级（含 α0、kσ、λp、Winter ρ 全代入）
      var locLines = [];
      if (s.type !== "pipe") {
        locLines.push('腹板应力梯度：<code>σN = N·10³/A</code> = ' + fx(loc.sigN, 2) + ' MPa，<code>σM = Mx·10⁶/Wx</code> = ' + fx(loc.sigM, 2) + ' MPa → <code>α₀ = (σmax - σmin)/σmax</code> = <b>' + fx(loc.alpha0, 3) + '</b>（0纯压，2.0纯弯）');
      }
      loc.items.forEach(function (it, idx) {
        var rSub = it.num != null ? (' = ' + fx(it.num, 1) + ' / ' + fx(it.den, 1) + ' = ') : ' = ';
        var pSub = it.lamP != null ? ('；<code>λp = (b/t)/(28.4·εk·√kσ)</code> = ' + fx(it.val, 2) + '/(28.4×' + fx(m.epsK, 3) + '×√' + fx(it.kSigma, 2) + ') = <b>' + fx(it.lamP, 3) + '</b> → ρ = <b>' + fx(it.rho, 3) + '</b>') : ('；ρ = ' + fx(it.rho, 3));
        locLines.push((idx + 1) + ') ' + esc(it.part) + rSub + '<b>' + fx(it.val, 2) + '</b> ' + (it.ok ? "≤" : "＞") + ' 限值 <b>' + fx(it.lim, 1) + '</b>（' + esc(it.cls) + '级' + pSub + '）' + badge(it.ok));
      });
      if (seis.reqClass) {
        locLines.push('抗震板件宽厚比等级：' + esc(seis.label) + '要求截面等级 ≤ <b>' + esc(seis.reqClass) + '级</b>，实测为 <b>' + esc(loc.secClass) + '级</b> ' + badge(loc.seisLocalOk));
      }
      locLines.push(loc.postBucklingUsed
        ? ('有效截面折减：ΔAf=' + fx(loc.lossFl, 1) + ' mm²，ΔAw=' + fx(loc.lossWeb, 1) + ' mm²' + (loc.lossLip > 0 ? ('，ΔAc=' + fx(loc.lossLip, 1) + ' mm²') : '') + ' → <b>Ae = ' + fx(loc.Ae, 1) + ' mm²</b>（' + fx(loc.effAreaRatio * 100, 1) + '%），<b>Wex = ' + fx(loc.Wex, 0) + ' mm³</b>，<b>Wey = ' + fx(loc.Wey, 0) + ' mm³</b>')
        : ('全截面有效：<code>Ae = A = ' + fx(loc.Ae, 1) + ' mm²</code>，<code>Wex = Wx = ' + fx(loc.Wex, 0) + ' mm³</code>，<code>Wey = Wy = ' + fx(loc.Wey, 0) + ' mm³</code>'));
      h.push('<div class="tbx-sec" id="sec-local"><h3>三、板件局部稳定与抗震宽厚比等级</h3><div class="tbx-formula-box">' +
        eqStep("1. 板件宽厚比分级与有效截面计算", r.codeInfo.name + (seis.isSeis ? " & 表17.2.2-1" : ""), locLines) +
        '</div></div>');

      // 四、截面强度验算（每项分公式 + 完整代入）
      var colTorLine = f.T > 1e-4
        ? (!s.open
            ? ('闭口自由扭转：<code>τt = T·10⁶/Wt</code> = (' + fx(f.T, 2) + '×10⁶)/' + fx(s.Wt, 0) + ' = <b>' + fx(st.tauT, 2) + ' MPa</b>，<code>σω = 0.0 MPa</code>')
            : ('开口约束扭转：<code>k = √(G·It/(E·Iw))</code> = <b>' + fx(st.kTorsion, 6) + ' mm⁻¹</b>，<code>kl₀y/2 = ' + fx(st.kl2, 3) + '</code>，自由扭转占比 <b>' + fx(st.freeShare, 3) + '</b> → <code>τt = ' + fx(st.tauT, 2) + ' MPa</code>，<code>Bω = ' + fx(st.Bw / 1e9, 3) + ' kN·m²</code> → <code>σω = ' + fx(st.sigW, 2) + ' MPa</code>'))
        : '无扭矩输入（T = 0）：<code>τt = 0.0 MPa</code>，<code>σω = 0.0 MPa</code>';
      var colShearVySub = s.type === "pipe"
        ? ('<code>τVy = 2·Vy·10³/A</code> = 2×' + fx(f.Vy, 1) + '×10³/' + fx(s.A, 1) + ' = <b>' + fx(st.tauVy, 2) + ' MPa</b>')
        : ('<code>τVy = Vy·10³·Sx/(Ix·' + (s.type === "box" ? "2tw" : "tw") + ')</code> = (' + fx(f.Vy, 1) + '×10³×' + fx(s.Sx, 0) + ')/(' + fx(s.Ix, 0) + '×' + (s.type === "box" ? ('2×' + s.tw) : s.tw) + ') = <b>' + fx(st.tauVy, 2) + ' MPa</b>');
      var colShearVxSub = s.type === "pipe"
        ? ('<code>τVx = 2·Vx·10³/A</code> = 2×' + fx(f.Vx, 1) + '×10³/' + fx(s.A, 1) + ' = <b>' + fx(st.tauVx, 2) + ' MPa</b>')
        : ('<code>τVx = Vx·10³·Sy/(Iy·' + (s.type === "box" ? "2tf" : "tf") + ')</code> = (' + fx(f.Vx, 1) + '×10³×' + fx(s.Sy, 0) + ')/(' + fx(s.Iy, 0) + '×' + (s.type === "box" ? ('2×' + s.tf) : s.tf) + ') = <b>' + fx(st.tauVx, 2) + ' MPa</b>');

      h.push('<div class="tbx-sec" id="sec-strength"><h3>四、截面强度验算（正应力、剪扭与折算应力）</h3><div class="tbx-formula-box">' +
        eqStep("1. 扭转应力与翘曲正应力", "约束扭转 / Bredt 理论", [colTorLine]) +
        eqStep("2. 组合正应力强度（逐项代入）", "GB 50017 §8.1.1" + (seis.isSeis ? " (含 γRE)" : ""), [
          '<code>σN = |N|·10³/Ae</code> = (' + fx(Math.abs(f.N), 1) + '×10³) / ' + fx(loc.Ae, 1) + ' = <b>' + fx(st.sigN, 2) + ' MPa</b>',
          '<code>σMx = Mx·10⁶/(γx·Wex)</code> = (' + fx(f.Mx, 2) + '×10⁶) / (' + fx(r.plastic.gammaX, 2) + '×' + fx(loc.Wex, 0) + ') = <b>' + fx(st.sigMx, 2) + ' MPa</b>',
          '<code>σMy = My·10⁶/(γy·Wey)</code> = (' + fx(f.My, 2) + '×10⁶) / (' + fx(r.plastic.gammaY, 2) + '×' + fx(loc.Wey, 0) + ') = <b>' + fx(st.sigMy, 2) + ' MPa</b>',
          '<code>σ = σN + σMx + σMy + σω</code> = ' + fx(st.sigN, 2) + ' + ' + fx(st.sigMx, 2) + ' + ' + fx(st.sigMy, 2) + ' + ' + fx(st.sigW, 2) + ' = <b>' + fx(st.sigTotal, 2) + ' MPa</b> ' + (st.okNormal ? "≤" : "＞") + ' ' + fdLbl + ' = ' + fx(fd, 1) + ' MPa（η=' + fx(st.etaNormal, 3) + '）' + badge(st.okNormal)
        ]) +
        eqStep("3. 双向剪力与扭转合剪应力", "GB 50017 §6.1.2 / GB 51022 §7.1.2", [
          colShearVySub + '；' + colShearVxSub,
          (st.lamNw > 0.8 ? ('门刚腹板抗剪屈曲折减：<code>λn,w = (hw/tw)/(37.4εk√5.34)</code> = <b>' + fx(st.lamNw, 3) + '</b> ＞ 0.8 → <code>χv = ' + fx(st.chiV, 3) + '</code>，<code>fv,eff = χv·' + (seis.isSeis ? 'fv/γRE' : 'fv') + ' = ' + fx(st.fvEff, 1) + ' MPa</code>') : null),
          '<code>τmax = max(τVy, τVx) + τt</code> = max(' + fx(st.tauVy, 2) + ', ' + fx(st.tauVx, 2) + ') + ' + fx(st.tauT, 2) + ' = <b>' + fx(st.tauMax, 2) + ' MPa</b> ' + (st.okShear ? "≤" : "＞") + ' fv,eff = ' + fx(st.fvEff, 1) + ' MPa（η=' + fx(st.etaShear, 3) + '）' + badge(st.okShear)
        ]) +
        eqStep("4. 腹板翼缘交界处折算应力", "GB 50017 §6.1.4", [
          '交界处正应力：<code>σj = σN + σMx·(hw/H) + σMy + 0.7σω</code> = ' + fx(st.sigN, 2) + ' + ' + fx(st.sigMx, 2) + '×(' + fx(s.hw, 1) + '/' + s.H + ') + ' + fx(st.sigMy, 2) + ' + 0.7×' + fx(st.sigW, 2) + ' = <b>' + fx(st.sigJoint, 2) + ' MPa</b>',
          '<code>σeq = √(σj² + 3·τmax²)</code> = √(' + fx(st.sigJoint, 2) + '² + 3×' + fx(st.tauMax, 2) + '²) = <b>' + fx(st.sigEq, 2) + ' MPa</b> ' + (st.okEq ? "≤" : "＞") + ' 1.1' + fdLbl + ' = ' + fx(st.sigEqAllow, 1) + ' MPa（η=' + fx(st.etaEq, 3) + '）' + badge(st.okEq)
        ]) +
        '</div></div>');

      // 五、钢柱整体稳定验算（全公式 + 逐参代入 + 欧拉临界力 + φb 侧扭 + 三项分解，100%可手算复核）
      var axStepLines = [];
      if (f.isTension || f.N <= 1e-3) {
        axStepLines.push(f.isTension ? '当前轴力为拉力（N=' + fx(f.N, 1) + ' kN ＜ 0），不发生轴心受压失稳，η轴 = 0.000 ✔' : '当前无轴向压力（N=0），不控制轴心受压稳定，η轴 = 0.000 ✔');
      } else {
        axStepLines.push('控制稳定系数：<code>φmin = min(φx, φy)</code> = min(' + fx(sb.phiX, 4) + ', ' + fx(sb.phiY, 4) + ') = <b>' + fx(sb.phiMin, 4) + '</b>');
        axStepLines.push('<code>η轴 = N·10³ / (φmin·Ae·' + fdLbl + ')</code> = (' + fx(f.N, 1) + '×10³) / (' + fx(sb.phiMin, 4) + '×' + fx(useA, 1) + '×' + fx(fd, 1) + ') = ' + fx(f.N * 1e3, 0) + ' / ' + fx(sb.phiMin * useA * fd, 0) + ' = <b>' + fx(sb.etaAx, 3) + '</b> ' + (sb.okAx ? "≤" : "＞") + ' 1.000 ' + badge(sb.okAx));
      }

      var sStab = (tpCr.enabled && tpCr.secMax) ? tpCr.secMax : s;
      var colLtbLines = [];
      if (sb.skipPhiB) {
        colLtbLines.push(sStab.type === "pipe"
          ? '圆管闭口截面抗扭刚度极大，按 GB 50017 §6.2.1 免验算侧扭屈曲，取 <b>φb = 1.000</b>'
          : ('箱形截面满足免验算条件（H/B=' + fx(sStab.H / sStab.B, 2) + ' ≤ 6 且 l₀y/B=' + fx(L.l0yMm / sStab.B, 1) + ' ≤ 95×(235/' + m.fy + ')=' + fx(95 * 235 / m.fy, 1) + '），取 <b>φb = 1.000</b>'));
      } else {
        var eulerIy = (Math.PI * Math.PI * m.E * sStab.Iy) / (L.l0yMm * L.l0yMm);
        colLtbLines.push('<code>Iw/Iy</code> = ' + fx(sStab.Iw, 0) + ' / ' + fx(sStab.Iy, 0) + ' = <b>' + fx(sb.termW, 1) + ' mm²</b>；<code>l₀y²·G·It/(π²E·Iy)</code> = (' + fx(L.l0yMm, 0) + '²×' + m.G + '×' + fx(sStab.It, 0) + ')/(π²×' + m.E + '×' + fx(sStab.Iy, 0) + ') = <b>' + fx(sb.termT, 1) + ' mm²</b>');
        colLtbLines.push('临界弯矩：<code>Mcr = βb·(π²E·Iy/l₀y²)·√(Iw/Iy + l₀y²·G·It/(π²E·Iy))</code> = ' + fx(sb.betaB, 2) + '×' + fx(eulerIy, 1) + '×√(' + fx(sb.termW, 1) + ' + ' + fx(sb.termT, 1) + ')×10⁻⁶ = <b>' + fx(sb.Mcr, 1) + ' kN·m</b>');
        colLtbLines.push('弹性系数：<code>φb0 = Mcr·10⁶ / (Wx·fy)</code> = (' + fx(sb.Mcr, 1) + '×10⁶) / (' + fx(sStab.Wx, 0) + '×' + m.fy + ') = <b>' + fx(sb.phiBRaw, 4) + '</b>' + (sb.phiBRaw > 0.6 ? (' ＞ 0.6 → 弹塑性修正 <code>φb = min(1.0, 1.07 - 0.282/φb0)</code> = min(1.0, 1.07 - 0.282/' + fx(sb.phiBRaw, 4) + ') = <b>' + fx(sb.phiB, 4) + '</b>') : (' ≤ 0.6 → <b>φb = ' + fx(sb.phiB, 4) + '</b>')));
      }

      var betaDescX = c.betaMode === "auto"
        ? (c.swayX ? '有侧移框架柱 → <code>βmx = βtx = 1.000</code>' : ('无侧移（ψx=' + fx(c.psiX, 2) + '）→ <code>βmx = max(0.40, 0.65+0.35×(' + fx(c.psiX, 2) + ')) = ' + fx(c.betaMx, 3) + '</code>，<code>βtx = ' + fx(sb.betaTx, 3) + '</code>'))
        : ('手动指定 → <code>βmx = βtx = ' + fx(c.betaMx, 3) + '</code>');
      var betaDescY = c.betaMode === "auto"
        ? (c.swayY ? '有侧移框架柱 → <code>βmy = βty = 1.000</code>' : ('无侧移（ψy=' + fx(c.psiY, 2) + '）→ <code>βmy = max(0.40, 0.65+0.35×(' + fx(c.psiY, 2) + ')) = ' + fx(c.betaMy, 3) + '</code>，<code>βty = ' + fx(sb.betaTy, 3) + '</code>'))
        : ('手动指定 → <code>βmy = βty = ' + fx(c.betaMy, 3) + '</code>');
      var colParamLines = [
        '强轴等效弯矩系数：' + betaDescX,
        '弱轴等效弯矩系数：' + betaDescY,
        '截面影响系数：<code>η = ' + fx(sb.etaSec, 1) + '</code>（' + (sStab.open ? '开口截面取 1.0' : '闭口截面取 0.7') + '）；塑性发展系数 <code>γx = ' + fx(r.plastic.gammaX, 2) + '，γy = ' + fx(r.plastic.gammaY, 2) + '</code>；稳定计算截面 <code>Ae = ' + fx(useA, 1) + ' mm²，Wex = ' + fx(useWx, 0) + ' mm³，Wey = ' + fx(useWy, 0) + ' mm³</code>'
      ];
      if (!f.isTension && f.N > 1e-3) {
        var lamYEff = sl.lamW > 0 ? sl.lamYZ : sl.lamY;
        var lamYName = sl.lamW > 0 ? "λyz" : "λy";
        colParamLines.push('强轴欧拉临界力：<code>N\'Ex = π²·E·A / (1.1·λx²) × 10⁻³</code> = (π²×' + m.E + '×' + fx(sStab.A, 1) + ') / (1.1×' + fx(sl.lamX, 2) + '²) × 10⁻³ = <b>' + fx(sb.NExP, 1) + ' kN</b> → <code>1 - 0.8·N/N\'Ex</code> = 1 - 0.8×' + fx(f.N, 1) + '/' + fx(sb.NExP, 1) + ' = <b>' + fx(sb.ampX, 4) + '</b>');
        colParamLines.push('弱轴欧拉临界力：<code>N\'Ey = π²·E·A / (1.1·' + lamYName + '²) × 10⁻³</code> = (π²×' + m.E + '×' + fx(sStab.A, 1) + ') / (1.1×' + fx(lamYEff, 2) + '²) × 10⁻³ = <b>' + fx(sb.NEyP, 1) + ' kN</b> → <code>1 - 0.8·N/N\'Ey</code> = 1 - 0.8×' + fx(f.N, 1) + '/' + fx(sb.NEyP, 1) + ' = <b>' + fx(sb.ampY, 4) + '</b>');
      }

      var inLines = [], outLines = [];
      if (f.isTension) {
        inLines.push('公式（拉弯构件不发生压屈）：<code>η内 = |N|·10³/(Ae·' + fdLbl + ') + Mx·10⁶/(γx·Wex·' + fdLbl + ') + My·10⁶/(γy·Wey·' + fdLbl + ')</code>');
        inLines.push('代入 = (' + fx(Math.abs(f.N), 1) + '×10³)/(' + fx(useA, 1) + '×' + fx(fd, 1) + ') + (' + fx(f.Mx, 2) + '×10⁶)/(' + fx(r.plastic.gammaX, 2) + '×' + fx(useWx, 0) + '×' + fx(fd, 1) + ') + (' + fx(f.My, 2) + '×10⁶)/(' + fx(r.plastic.gammaY, 2) + '×' + fx(useWy, 0) + '×' + fx(fd, 1) + ')');
        inLines.push('结果 = ' + fx(sb.inTerms[0], 3) + ' + ' + fx(sb.inTerms[1], 3) + ' + ' + fx(sb.inTerms[2], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + (sb.okIn ? "≤" : "＞") + ' 1.000 ' + badge(sb.okIn));
        outLines.push('公式（拉弯侧扭稳定）：<code>η外 = Mx·10⁶/(φb·Wex·' + fdLbl + ') + My·10⁶/(γy·Wey·' + fdLbl + ')</code>');
        outLines.push('代入 = (' + fx(f.Mx, 2) + '×10⁶)/(' + fx(sb.phiB, 4) + '×' + fx(useWx, 0) + '×' + fx(fd, 1) + ') + (' + fx(f.My, 2) + '×10⁶)/(' + fx(r.plastic.gammaY, 2) + '×' + fx(useWy, 0) + '×' + fx(fd, 1) + ')');
        outLines.push('结果 = 0.000 + ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + (sb.okOut ? "≤" : "＞") + ' 1.000 ' + badge(sb.okOut));
      } else if (f.N <= 1e-3) {
        inLines.push('公式（纯弯）：<code>η内 = Mx·10⁶/(γx·Wex·' + fdLbl + ') + My·10⁶/(γy·Wey·' + fdLbl + ')</code>');
        inLines.push('代入 = (' + fx(f.Mx, 2) + '×10⁶)/(' + fx(r.plastic.gammaX, 2) + '×' + fx(useWx, 0) + '×' + fx(fd, 1) + ') + (' + fx(f.My, 2) + '×10⁶)/(' + fx(r.plastic.gammaY, 2) + '×' + fx(useWy, 0) + '×' + fx(fd, 1) + ') = ' + fx(sb.inTerms[1], 3) + ' + ' + fx(sb.inTerms[2], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + (sb.okIn ? "≤" : "＞") + ' 1.000 ' + badge(sb.okIn));
        outLines.push('公式（纯弯侧扭）：<code>η外 = Mx·10⁶/(φb·Wex·' + fdLbl + ') + My·10⁶/(γy·Wey·' + fdLbl + ')</code>');
        outLines.push('代入 = (' + fx(f.Mx, 2) + '×10⁶)/(' + fx(sb.phiB, 4) + '×' + fx(useWx, 0) + '×' + fx(fd, 1) + ') + (' + fx(f.My, 2) + '×10⁶)/(' + fx(r.plastic.gammaY, 2) + '×' + fx(useWy, 0) + '×' + fx(fd, 1) + ') = ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + (sb.okOut ? "≤" : "＞") + ' 1.000 ' + badge(sb.okOut));
      } else {
        inLines.push('公式：<code>η内 = N·10³/(φx·Ae·' + fdLbl + ') + βmx·Mx·10⁶/[γx·Wex·(1-0.8N/N\'Ex)·' + fdLbl + '] + η·βty·My·10⁶/(Wey·' + fdLbl + ')</code>');
        inLines.push('第1项（轴压）：<code>(' + fx(f.N, 1) + '×10³) / (' + fx(sb.phiX, 4) + '×' + fx(useA, 1) + '×' + fx(fd, 1) + ')</code> = ' + fx(f.N * 1e3, 0) + ' / ' + fx(sb.phiX * useA * fd, 0) + ' = <b>' + fx(sb.inTerms[0], 3) + '</b>');
        inLines.push('第2项（绕强轴主弯）：<code>(' + fx(sb.betaMx, 3) + '×' + fx(f.Mx, 2) + '×10⁶) / (' + fx(r.plastic.gammaX, 2) + '×' + fx(useWx, 0) + '×' + fx(sb.ampX, 4) + '×' + fx(fd, 1) + ')</code> = ' + fx(sb.betaMx * f.Mx * 1e6, 0) + ' / ' + fx(r.plastic.gammaX * useWx * sb.ampX * fd, 0) + ' = <b>' + fx(sb.inTerms[1], 3) + '</b>');
        inLines.push('第3项（绕弱轴附加弯）：<code>(' + fx(sb.etaSec, 1) + '×' + fx(sb.betaTy, 3) + '×' + fx(f.My, 2) + '×10⁶) / (' + fx(useWy, 0) + '×' + fx(fd, 1) + ')</code> = ' + fx(sb.etaSec * sb.betaTy * f.My * 1e6, 0) + ' / ' + fx(useWy * fd, 0) + ' = <b>' + fx(sb.inTerms[2], 3) + '</b>');
        inLines.push('合计：<code>η内</code> = ' + fx(sb.inTerms[0], 3) + ' + ' + fx(sb.inTerms[1], 3) + ' + ' + fx(sb.inTerms[2], 3) + ' = <b>' + fx(sb.etaIn, 3) + '</b> ' + (sb.okIn ? "≤" : "＞") + ' 1.000 ' + badge(sb.okIn));

        outLines.push('公式：<code>η外 = N·10³/(φy·Ae·' + fdLbl + ') + η·βtx·Mx·10⁶/(φb·Wex·' + fdLbl + ') + βmy·My·10⁶/[γy·Wey·(1-0.8N/N\'Ey)·' + fdLbl + ']</code>');
        outLines.push('第1项（轴压）：<code>(' + fx(f.N, 1) + '×10³) / (' + fx(sb.phiY, 4) + '×' + fx(useA, 1) + '×' + fx(fd, 1) + ')</code> = ' + fx(f.N * 1e3, 0) + ' / ' + fx(sb.phiY * useA * fd, 0) + ' = <b>' + fx(sb.outTerms[0], 3) + '</b>');
        outLines.push('第2项（绕强轴侧扭）：<code>(' + fx(sb.etaSec, 1) + '×' + fx(sb.betaTx, 3) + '×' + fx(f.Mx, 2) + '×10⁶) / (' + fx(sb.phiB, 4) + '×' + fx(useWx, 0) + '×' + fx(fd, 1) + ')</code> = ' + fx(sb.etaSec * sb.betaTx * f.Mx * 1e6, 0) + ' / ' + fx(sb.phiB * useWx * fd, 0) + ' = <b>' + fx(sb.outTerms[1], 3) + '</b>');
        outLines.push('第3项（绕弱轴主弯）：<code>(' + fx(sb.betaMy, 3) + '×' + fx(f.My, 2) + '×10⁶) / (' + fx(r.plastic.gammaY, 2) + '×' + fx(useWy, 0) + '×' + fx(sb.ampY, 4) + '×' + fx(fd, 1) + ')</code> = ' + fx(sb.betaMy * f.My * 1e6, 0) + ' / ' + fx(r.plastic.gammaY * useWy * sb.ampY * fd, 0) + ' = <b>' + fx(sb.outTerms[2], 3) + '</b>');
        outLines.push('合计：<code>η外</code> = ' + fx(sb.outTerms[0], 3) + ' + ' + fx(sb.outTerms[1], 3) + ' + ' + fx(sb.outTerms[2], 3) + ' = <b>' + fx(sb.etaOut, 3) + '</b> ' + (sb.okOut ? "≤" : "＞") + ' 1.000 ' + badge(sb.okOut));
      }

      h.push('<div class="tbx-sec" id="sec-stab"><h3>五、钢柱整体稳定验算（轴压与双向压弯）</h3><div class="tbx-formula-box">' +
        eqStep("1. 轴心受压整体稳定验算", "GB 50017 §7.2.1", axStepLines) +
        eqStep("2. 受弯侧向扭转屈曲系数 φb", "GB 50017 §6.2.1 / 附录C", colLtbLines) +
        eqStep("3. 等效弯矩系数、欧拉临界力与二阶放大系数", "GB 50017 §8.2.1 / §8.2.2 / §8.2.5", colParamLines) +
        eqStep("4. 强轴面内压弯稳定交互方程（逐项展开）", "GB 50017 §8.2.5-1", inLines) +
        eqStep("5. 弱轴面外压弯稳定交互方程（逐项展开）", "GB 50017 §8.2.5-2", outLines) +
        '</div></div>');
    }

    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '">' +
      '<div class="tbx-con-head">' + (r.ok ? ("✔ 钢柱综合验算通过（最大应力比 η=" + fx(r.etaMax, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足（最大应力比 η=" + fx(r.etaMax, 3) + "）")) + '</div>' +
      '<div class="tbx-con-rebar">验算钢柱：<b>' + esc(secSizeTxt) + '</b> · ' + esc(m.grade) + ' · ' + esc(seis.label) + ' · μx=' + fx(c.muX, 2) + ' / μy=' + fx(c.muY, 2) + '</div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    if (isDetail) { h.push(auditSignHtml()); }
    return h.join("");
  }

  var api = {
    STEEL_CODES: STEEL_CODES, STEEL_GRADES: STEEL_GRADES,
    SEC_TYPES: SEC_TYPES, SEC_PRESETS: SEC_PRESETS,
    COL_SEC_PRESETS: COL_SEC_PRESETS, COL_END_MODES: COL_END_MODES, STEEL_COL_SEIS: STEEL_COL_SEIS,
    steelStrength: steelStrength, calcPhi: calcPhi, solveFrameMuAppendixE: solveFrameMuAppendixE, calcFrameKFromMembers: calcFrameKFromMembers,
    calcSteelSection: calcSteelSection, evalLocalBuckling: evalLocalBuckling,
    defaultSteelParams: defaultSteelParams, applySectionPreset: applySectionPreset,
    defaultSteelColParams: defaultSteelColParams, applyColSectionPreset: applyColSectionPreset,
    calcSteel: calcSteel, calcSteelColumn: calcSteelColumn,
    renderSteelSVG: renderSteelSVG, renderSteelCalcHtml: renderSteelCalcHtml,
    renderSteelColSVG: renderSteelColSVG, renderSteelColCalcHtml: renderSteelColCalcHtml
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  global.FrameSteelToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
