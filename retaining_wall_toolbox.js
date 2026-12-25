/* FrameLab 挡土墙设计工具箱模块（采用与檩条一致的 PKPM / 理正 紧凑表格式风格）
 * 核心应用场景：
 *   1. 地下室挡墙 (basement) — 1层或2层地下室竖向变刚度连续板带（对齐理正 / PKPM / YJK）
 *   2. 水池池壁   (pool)     — 依据 GB 50069-2002 / 理正水池（满水闭水 + 空池外土 + 正常使用包络 + 抗浮参考）
 *   3. 普通挡土墙 (retaining)— 悬臂式（RC）/ 重力式（素混凝土/砌体），抗滑/抗倾/偏心/地基承载力/三截面配筋与裂缝
 * 计算书支持「简洁版」与「详细版」，详细版公式齐全、代入齐全、参数均注明规范来源，可完整人工校核。
 */
(function (global) {
  "use strict";

  /* ==================== 1. 规范材料与系数表 ==================== */

  var CONC = {
    C25: { fcu: 25, fck: 16.7, fc: 11.9, ftk: 1.78, ft: 1.27, Ec: 28000, a1: 1.00, b1: 0.80, bc: 1.00 },
    C30: { fcu: 30, fck: 20.1, fc: 14.3, ftk: 2.01, ft: 1.43, Ec: 30000, a1: 1.00, b1: 0.80, bc: 1.00 },
    C35: { fcu: 35, fck: 23.4, fc: 16.7, ftk: 2.20, ft: 1.57, Ec: 31500, a1: 1.00, b1: 0.80, bc: 1.00 },
    C40: { fcu: 40, fck: 26.8, fc: 19.1, ftk: 2.39, ft: 1.71, Ec: 32500, a1: 1.00, b1: 0.80, bc: 1.00 },
    C45: { fcu: 45, fck: 29.6, fc: 21.1, ftk: 2.51, ft: 1.80, Ec: 33500, a1: 1.00, b1: 0.80, bc: 1.00 },
    C50: { fcu: 50, fck: 32.4, fc: 23.1, ftk: 2.64, ft: 1.89, Ec: 34500, a1: 1.00, b1: 0.80, bc: 1.00 }
  };

  var REBAR = {
    HPB300: { name: "HPB300", fyk: 300, fy: 270, fyp: 270, Es: 210000, tag: "A", sym: "φ", nu: 0.7 },
    HRB400: { name: "HRB400", fyk: 400, fy: 360, fyp: 360, Es: 200000, tag: "C", sym: "Φ", nu: 1.0 },
    HRB500: { name: "HRB500", fyk: 500, fy: 435, fyp: 410, Es: 200000, tag: "B", sym: "Φ", nu: 1.0 }
  };

  var GRAVITY_MAT = {
    C15:  { label: "C15素混凝土", gamma: 24.0, fc: 7.2, ft: 0.91, src: "GB 50010 表4.1.4" },
    C20:  { label: "C20素混凝土", gamma: 24.0, fc: 9.6, ft: 1.10, src: "GB 50010 表4.1.4" },
    C25:  { label: "C25素混凝土", gamma: 24.0, fc: 11.9, ft: 1.27, src: "GB 50010 表4.1.4" },
    MU30: { label: "MU30毛石砌体(M7.5)", gamma: 23.0, fc: 3.1, ft: 0.17, src: "GB 50003 表3.2.1/3.2.2" }
  };

  var WALL_MODES = {
    basement:  "地下室挡墙",
    pool:      "水池池壁",
    retaining: "普通挡土墙"
  };

  var BC_LABELS = {
    pin:   "铰接",
    fixed: "嵌固",
    free:  "自由(悬臂)"
  };

  var EARTH_LABELS = {
    K0:     "静止土压力 (K₀)",
    Ka:     "朗肯主动土压力 (Ka)",
    custom: "自定义系数 K"
  };

  var WALL_DIAS = [10, 12, 14, 16, 18, 20, 22, 25, 28];
  var WALL_SPACINGS = [200, 180, 150, 140, 120, 100, 90, 80];

  /* ==================== 2. 通用辅助函数 ==================== */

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
  function barAreaPerM(d, s) {
    return (Math.PI * d * d / 4) * (1000 / s);
  }
  function calcXiB(cc, rb) {
    var ecu = Math.min(0.0033, 0.0033 - Math.max(0, cc.fcu - 50) * 1e-5);
    return { ecu: ecu, xiB: cc.b1 / (1 + rb.fy / (rb.Es * ecu)) };
  }
  function calcRhoMin(cc, rb, isSlabOnGrade) {
    if (isSlabOnGrade) {
      return Math.max(0.0015, 0.45 * cc.ft / rb.fy * 0.75);
    }
    return Math.max(0.0020, 0.45 * cc.ft / rb.fy);
  }

  /* ==================== 3. 默认参数（理正 / PKPM / YJK 典型值） ==================== */

  function defaultSoilLayers() {
    return [
      { name: "1层 杂填土/粉质粘土", h: 2.5, gamma: 18.0, gammaSat: 19.5, phi: 24, c: 8, K: 0.50 },
      { name: "2层 粉砂/圆砾",       h: 4.5, gamma: 19.0, gammaSat: 20.5, phi: 32, c: 0, K: 0.47 }
    ];
  }

  function defaultRetainingWallParams(codeConc) {
    var is2020 = codeConc === "GB50010-2020";
    return {
      codeConc: codeConc || "GB50010-2010",
      wallMode: "basement",      // 'basement' | 'pool' | 'retaining'
      // 通用材料与构造
      conc: "C35",
      rebar: "HRB400",
      waterGrade: "P8",
      cOut: 40,                  // 迎水面/土侧保护层厚度 mm（GB 50010 表8.2.1 二a/二b类迎水面建议≥40~50）
      cIn: 25,                   // 背水面/内侧保护层厚度 mm
      wLim: 0.20,                // 最大裂缝宽度限值 mm（地下室/水池通常 0.20mm）
      crackCombo: "quasi",       // 'quasi'（准永久组合，GB 50010） | 'std'（标准组合，地方从严）
      autoBar: true,
      satisfyCrack: true,
      minDia: 12,
      maxDia: 22,
      // 手动配筋回退值
      outD: 16, outS: 150,
      inD: 14,  inS: 150,
      // 荷载分项系数 & 准永久值系数（对齐 GB 55001 / GB 50009 / GB 50069 / PKPM / YJK）
      gammaG: is2020 ? 1.30 : 1.30,
      gammaQ: is2020 ? 1.50 : 1.50,
      gammaW_load: 1.50,         // 水压力分项系数（分算时可变荷载 1.50；水池 GB 50069 可选 1.27）
      psiSoil: 1.00,             // 土压力准永久值系数
      psiW: 1.00,                // 水压力准永久值系数（GB 50069 表4.3.3 = 1.0）
      psiQ: 0.50,                // 室外地面活载准永久值系数（消防/堆载 0.5~0.7，常见 0.5）
      momentRedist: 1.00,        // 支座弯矩调幅系数（0.85~1.00，默认 1.00 不调幅偏安全）
      // 土体与水压力参数
      earthMode: "K0",           // 'K0' | 'Ka' | 'custom'
      autoK0: true,              // 自动按 Jaky 公式 K0 = 1 - sinφ
      Kcustom: 0.50,             // 自定义侧压力系数
      waterSoilMode: "separate", // 'separate'（水土分算） | 'combined'（水土合算）
      gamma: 18.0,               // 填土天然重度 kN/m³
      gammaSat: 19.5,            // 填土饱和重度 kN/m³
      gammaW: 10.0,              // 水重度 kN/m³
      phi: 30,                   // 内摩擦角 °
      cSoil: 0,                  // 粘聚力 kPa
      dSoil: 0.0,                // 室外地坪距墙顶深度 m（>0 表示覆土顶板）
      dWater: 1.0,               // 地下水位距室外地坪深度 m
      gkSurf: 0.0,               // 室外地面永久附加荷载 kN/m²
      qkSurf: 10.0,              // 室外地面可变附加荷载 kN/m²（消防车/施工堆载）
      useMultiSoil: false,       // 启用多土层分层表（对齐理正土层表）
      soilLayers: defaultSoilLayers(),
      // === 地下室挡墙专用 ===
      nStories: 1,               // 1 | 2（1层或2层地下室）
      H1: 4.0,                   // 地下1层净高 m
      t1: 350,                   // 地下1层墙厚 mm
      H2: 3.6,                   // 地下2层净高 m
      t2: 400,                   // 地下2层墙厚 mm
      topBC: "pin",              // 'pin' | 'fixed' | 'free'
      midBC: "pin",              // 中楼板水平铰支
      botBC: "fixed",            // 'fixed' | 'pin'
      useAxial: false,           // 考虑上部竖向轴力按压弯构件配筋（对齐 PKPM/YJK）
      Nk: 200,                   // 墙顶竖向轴力标准值 kN/m（压为正）
      autoSW: false,             // 轴力中叠加墙体自重
      // === 水池池壁专用（GB 50069-2002） ===
      poolCalcType: "cantilever_1d", // 'cantilever_1d' | 'twoway_plate'
      poolLen: 6.0,              // 池格净长 L m（用于双向板长宽比与抗浮估算）
      poolWid: 4.5,              // 池格净宽 B m（用于抗浮估算）
      poolBuried: true,          // 地下/半地下水池（计入外土外水工况）
      hWaterIn: 3.8,             // 池内最高水深 m
      Ntk: 0,                    // 水平向/环向附加拉力标准值 kN/m（>0 时按偏心受拉验算）
      poolBaseT: 400,            // 池底板厚度 mm（抗浮与挑趾）
      poolToeExt: 0.30,          // 底板外挑脚趾长度 m（从池壁外皮向外挑出）
      autoPoolToe: true,         // 抗浮不满足时自动伸长脚趾长度（0.05m 步进）
      kufAllow: 1.05,            // 抗浮稳定安全系数限值（GB 50007 / GB 50069）
      // === 普通挡土墙专用（悬臂式 / 重力式） ===
      retType: "cantilever",     // 'cantilever' | 'gravity'
      earthTheory: "rankine",    // 'rankine' | 'coulomb'
      H_wall: 4.0,               // 挡土墙总高 m（基底至墙顶）
      bTop: 250,                 // 墙顶厚 mm（悬臂≥200 / 重力≥500）
      bBot: 450,                 // 墙底立板厚 mm（重力式取底宽如 1800）
      Ltoe: 0.70,                // 悬臂墙趾板外挑长度 m
      Lheel: 2.00,               // 悬臂墙踵板长度 m
      tBase: 450,                // 悬臂底板厚度 mm
      betaDeg: 0,                // 墙后填土坡角 °
      deltaDeg: 0,               // 墙背摩擦角 °（朗肯取0，库仑常用 φ/3~φ/2）
      gravityMat: "C20",         // 重力式墙体材料
      muBase: 0.40,              // 基底摩擦系数 μ（查 GB 50007 / GB 50330）
      fa: 180,                   // 修正后地基承载力特征值 fa (kPa)
      KsAllow: 1.30,             // 抗滑移稳定安全系数限值 [Ks]
      KqAllow: 1.60,             // 抗倾覆稳定安全系数限值 [Kq]
      usePassive: false,         // 是否计入墙前被动土压力
      hFrontSoil: 0.5            // 墙前埋深 m（计被动土压力用）
    };
  }

  /* ==================== 4. 土压力与水压力核心计算 ==================== */

  function calcEarthCoeff(mode, phiDeg, betaDeg, deltaDeg, autoK0, Kcustom, thetaDeg) {
    var phi = clamp(num(phiDeg, 30), 1, 60) * Math.PI / 180;
    var beta = clamp(num(betaDeg, 0), 0, Math.min(35, num(phiDeg, 30) - 0.5)) * Math.PI / 180;
    var delta = clamp(num(deltaDeg, 0), 0, num(phiDeg, 30) * 0.67) * Math.PI / 180;
    var theta = clamp(num(thetaDeg, 90), 60, 110) * Math.PI / 180;

    if (mode === "custom") {
      var kc = clamp(num(Kcustom, 0.50), 0.10, 1.00);
      return { K: kc, type: "custom", label: "自定义", formula: "K = " + fx(kc, 3), src: "人工指定（结合地勘报告）" };
    }
    if (mode === "K0") {
      var k0 = autoK0 ? (1 - Math.sin(phi)) : clamp(num(Kcustom, 1 - Math.sin(phi)), 0.15, 1.00);
      return {
        K: k0, type: "K0", label: "静止土压力系数 K₀",
        formula: autoK0 ? ("K₀ = 1 - sinφ = 1 - sin" + fx(phiDeg, 1) + "° = " + fx(k0, 4)) : ("K₀ = " + fx(k0, 4) + " (手填)"),
        src: autoK0 ? "Jaky 公式（GB 50330-2013 §6.2.2 参考）" : "地勘报告直接取值"
      };
    }
    if (mode === "coulomb") {
      var num1 = Math.pow(Math.sin(theta + phi), 2);
      var sq = Math.sin(phi + delta) * Math.sin(phi - beta) / Math.max(Math.sin(theta - delta) * Math.sin(theta + beta), 1e-6);
      var den1 = Math.pow(Math.sin(theta), 2) * Math.sin(theta - delta) * Math.pow(1 + Math.sqrt(Math.max(0, sq)), 2);
      var kaC = num1 / Math.max(den1, 1e-6);
      return {
        K: kaC, type: "coulomb", label: "库仑主动土压力系数 Ka",
        formula: "Ka = sin²(θ+φ) / [sin²θ·sin(θ-δ)·(1+√(sin(φ+δ)sin(φ-β)/(sin(θ-δ)sin(θ+β))))²] = " + fx(kaC, 4),
        src: "GB 50330-2013 §6.2.3（库仑土压力）"
      };
    }
    // 朗肯主动土压力
    var ka;
    var fml;
    if (Math.abs(betaDeg) < 1e-3) {
      var t = Math.tan(Math.PI / 4 - phi / 2);
      ka = t * t;
      fml = "Ka = tan²(45° - φ/2) = tan²(" + fx(45 - num(phiDeg, 30) / 2, 1) + "°) = " + fx(ka, 4);
    } else {
      var cb = Math.cos(beta), cp = Math.cos(phi);
      var rad = Math.sqrt(Math.max(0, cb * cb - cp * cp));
      ka = cb * (cb - rad) / Math.max(cb + rad, 1e-6);
      fml = "Ka = cosβ·(cosβ - √(cos²β-cos²φ)) / (cosβ + √(cos²β-cos²φ)) = " + fx(ka, 4);
    }
    return {
      K: ka, type: "rankine", label: "朗肯主动土压力系数 Ka",
      formula: fml,
      src: "GB 50330-2013 §6.2.4 / 土力学朗肯公式"
    };
  }

  // 计算给定深度 z（从墙顶 z=0 向下至 z=Htot）处的土、水、超载侧向压力分量（标准值 kPa）
  function buildSoilProfile(p, Htot, dSoil, dWater, earthMode, waterSoilMode, hasOuterSoil) {
    if (!hasOuterSoil) {
      return {
        layersUsed: [],
        evalAt: function () { return { sv: 0, eSoil: 0, uWater: 0, eSurfG: 0, eSurfQ: 0, K: 0, layerName: "无外土" }; },
        breakpoints: [0, Htot],
        keyPoints: [
          { z: 0, label: "墙顶", sv: 0, eSoil: 0, uWater: 0, eSurfG: 0, eSurfQ: 0, K: 0 },
          { z: Htot, label: "墙底", sv: 0, eSoil: 0, uWater: 0, eSurfG: 0, eSurfQ: 0, K: 0 }
        ]
      };
    }

    var gammaW = Math.max(9.0, num(p.gammaW, 10.0));
    var gkSurf = Math.max(0, num(p.gkSurf, 0));
    var qkSurf = Math.max(0, num(p.qkSurf, 0));
    var layers = [];

    if (p.useMultiSoil && Array.isArray(p.soilLayers) && p.soilLayers.length > 0) {
      var zAcc = 0;
      for (var i = 0; i < p.soilLayers.length; i++) {
        var ly = p.soilLayers[i];
        var hL = Math.max(0.2, num(ly.h, 2.0));
        var zBot = (i === p.soilLayers.length - 1) ? Math.max(zAcc + hL, dSoil + Htot + 1.0) : (zAcc + hL);
        var phiL = clamp(num(ly.phi, 28), 1, 60);
        var kInfo = (earthMode === "custom")
          ? { K: clamp(num(ly.K, p.Kcustom || 0.5), 0.1, 1.0) }
          : calcEarthCoeff(earthMode, phiL, 0, 0, p.autoK0 !== false, ly.K || p.Kcustom, 90);
        layers.push({
          idx: i + 1, name: ly.name || ((i + 1) + "层土"),
          z0: zAcc, z1: zBot,
          gamma: clamp(num(ly.gamma, 18.0), 10, 26),
          gammaSat: clamp(num(ly.gammaSat, 19.5), 14, 27),
          phi: phiL, c: Math.max(0, num(ly.c, 0)),
          K: kInfo.K
        });
        zAcc = zBot;
      }
    } else {
      var kSingle = calcEarthCoeff(earthMode, p.phi, 0, 0, p.autoK0 !== false, p.Kcustom, 90);
      layers.push({
        idx: 1, name: "填土层",
        z0: 0, z1: Math.max(dSoil + Htot + 1.0, 2.0),
        gamma: clamp(num(p.gamma, 18.0), 10, 26),
        gammaSat: clamp(num(p.gammaSat, Math.max(num(p.gamma, 18.0), 19.5)), 14, 27),
        phi: clamp(num(p.phi, 30), 1, 60),
        c: Math.max(0, num(p.cSoil, 0)),
        K: kSingle.K
      });
    }

    // 积分从室外地坪 zSurf=0 到任意 zSurf 的有效/总竖向应力
    function svAtSurf(zSurf) {
      var sv = 0;
      for (var i = 0; i < layers.length; i++) {
        var ly = layers[i];
        var a = Math.max(0, ly.z0);
        var b = Math.min(zSurf, ly.z1);
        if (b <= a) { continue; }
        if (waterSoilMode === "separate") {
          // 水位以上用天然重度 γ，水位以下用浮重度 γ' = γsat - γw
          if (dWater >= b) {
            sv += (b - a) * ly.gamma;
          } else if (dWater <= a) {
            sv += (b - a) * Math.max(5.0, ly.gammaSat - gammaW);
          } else {
            sv += (dWater - a) * ly.gamma + (b - dWater) * Math.max(5.0, ly.gammaSat - gammaW);
          }
        } else {
          // 水土合算：水位以上用 γ，水位以下用 γsat
          if (dWater >= b) {
            sv += (b - a) * ly.gamma;
          } else if (dWater <= a) {
            sv += (b - a) * ly.gammaSat;
          } else {
            sv += (dWater - a) * ly.gamma + (b - dWater) * ly.gammaSat;
          }
        }
      }
      return sv;
    }

    function layerAtSurf(zSurf, preferLower) {
      for (var i = 0; i < layers.length; i++) {
        var ly = layers[i];
        if (preferLower) {
          if (zSurf >= ly.z0 - 1e-7 && zSurf < ly.z1 - 1e-7) { return ly; }
        } else {
          if (zSurf >= ly.z0 - 1e-7 && zSurf <= ly.z1 + 1e-7) { return ly; }
        }
      }
      return layers[layers.length - 1];
    }

    function evalAt(zWall, preferLower) {
      var zSurf = dSoil + zWall;
      var ly = layerAtSurf(zSurf, !!preferLower);
      var sv = svAtSurf(zSurf);
      var cRed = (earthMode === "K0") ? 0 : (2 * ly.c * Math.sqrt(ly.K));
      var eSoil = Math.max(0, ly.K * sv - cRed);
      var uWater = (waterSoilMode === "separate" && zSurf > dWater) ? (gammaW * (zSurf - dWater)) : 0;
      var eSurfG = ly.K * gkSurf;
      var eSurfQ = ly.K * qkSurf;
      return {
        z: zWall, zSurf: zSurf, sv: sv, cRed: cRed,
        eSoil: eSoil, uWater: uWater, eSurfG: eSurfG, eSurfQ: eSurfQ,
        K: ly.K, layerName: ly.name, gamma: ly.gamma, gammaSat: ly.gammaSat, phi: ly.phi, c: ly.c
      };
    }

    // 收集折点（墙顶、水位、土层分界、墙底）
    var bps = [0, Htot];
    var zwWall = dWater - dSoil;
    if (zwWall > 1e-4 && zwWall < Htot - 1e-4) { bps.push(zwWall); }
    layers.forEach(function (ly) {
      var zb = ly.z1 - dSoil;
      if (zb > 1e-4 && zb < Htot - 1e-4) { bps.push(zb); }
    });
    bps.sort(function (a, b) { return a - b; });
    var uniqBps = [bps[0]];
    for (var bi = 1; bi < bps.length; bi++) {
      if (bps[bi] - uniqBps[uniqBps.length - 1] > 1e-3) { uniqBps.push(bps[bi]); }
    }

    return { layersUsed: layers, evalAt: evalAt, breakpoints: uniqBps };
  }

  /* ==================== 5. 变刚度连续梁精确矩阵位移法（分段梯形荷载） ==================== */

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
        var fac = M[r2][k] / M[k][k];
        for (var c = k; c <= n; c++) { M[r2][c] -= fac * M[k][c]; }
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

  // spans: [{ H: m, t: mm, topBC?, botBC? }], pFunc(z, preferLower) -> kPa (>0 向右/内压)
  // supBCs: 长度 = spans.length + 1，取 'free' | 'pin' | 'fixed'
  // 弯矩正负约定：M > 0 = 内侧（背水面/右）受拉；M < 0 = 外侧（迎水面/左）受拉
  function solveWallBeam(spans, supBCs, pFunc, extraBps, EcMpa) {
    var nSp = spans.length;
    var supZ = [0];
    var zTot = 0;
    spans.forEach(function (sp) { zTot += sp.H; supZ.push(zTot); });

    // 参考厚度（归一化刚度 EI_rel = (t / tRef)^3）
    var tRef = spans[0].t;
    var EIref = (EcMpa * 1e3) * (1.0 * Math.pow(tRef / 1000, 3) / 12); // kN·m² (per 1m strip)

    // 收集细分节点（支座、水位/土层折点、每跨至少 12 等分）
    var zs = [0, zTot];
    supZ.forEach(function (v) { zs.push(v); });
    (extraBps || []).forEach(function (v) { if (v > 1e-4 && v < zTot - 1e-4) { zs.push(v); } });
    for (var s = 0; s < nSp; s++) {
      var za = supZ[s], zb = supZ[s + 1], nSub = 16;
      for (var k = 1; k < nSub; k++) { zs.push(za + (zb - za) * k / nSub); }
    }
    zs.sort(function (a, b) { return a - b; });
    var nodes = [zs[0]];
    for (var ni = 1; ni < zs.length; ni++) {
      if (zs[ni] - nodes[nodes.length - 1] > 1e-4) { nodes.push(zs[ni]); }
    }

    function thickAt(zm) {
      for (var i = 0; i < nSp; i++) {
        if (zm <= supZ[i + 1] + 1e-6) { return spans[i].t; }
      }
      return spans[nSp - 1].t;
    }

    var N = nodes.length, dof = 2 * N;
    var K = Array.from({ length: dof }, function () { return new Array(dof).fill(0); });
    var F = new Array(dof).fill(0);
    var elems = [];

    for (var e = 0; e < N - 1; e++) {
      var z1 = nodes[e], z2 = nodes[e + 1], L = z2 - z1;
      var zm = 0.5 * (z1 + z2);
      var te = thickAt(zm);
      var ei = Math.pow(te / tRef, 3);
      var q1 = pFunc(z1, true);   // 单元起点右侧压力
      var q2 = pFunc(z2, false);  // 单元终点左侧压力
      var dq = q2 - q1;

      var c1 = 12 * ei / (L * L * L), c2 = 6 * ei / (L * L), c3 = 4 * ei / L, c4 = 2 * ei / L;
      var ke = [
        [ c1,  c2, -c1,  c2],
        [ c2,  c3, -c2,  c4],
        [-c1, -c2,  c1, -c2],
        [ c2,  c4, -c2,  c3]
      ];
      // 梯形荷载等效节点力（与 toolbox.js 同符号约定：q > 0 引起跨中正弯矩、固端负弯矩）
      var fe = [
        q1 * L / 2 + 3 * dq * L / 20,
        q1 * L * L / 12 + dq * L * L / 30,
        q1 * L / 2 + 7 * dq * L / 20,
        -q1 * L * L / 12 - dq * L * L / 20
      ];
      elems.push({ z1: z1, z2: z2, L: L, t: te, ei: ei, q1: q1, q2: q2, ke: ke, fe: fe });
      var map = [2 * e, 2 * e + 1, 2 * (e + 1), 2 * (e + 1) + 1];
      for (var a = 0; a < 4; a++) {
        F[map[a]] += fe[a];
        for (var b = 0; b < 4; b++) { K[map[a]][map[b]] += ke[a][b]; }
      }
    }

    // 施加支座边界条件
    var fixedDofs = {};
    for (var si = 0; si < supZ.length; si++) {
      var bc = supBCs[si] || "pin";
      if (bc === "free") { continue; }
      for (var ii = 0; ii < N; ii++) {
        if (Math.abs(nodes[ii] - supZ[si]) < 1e-4) {
          fixedDofs[2 * ii] = true;
          if (bc === "fixed") { fixedDofs[2 * ii + 1] = true; }
          break;
        }
      }
    }
    var freeIdx = [];
    for (var d = 0; d < dof; d++) { if (!fixedDofs[d]) { freeIdx.push(d); } }
    var U = new Array(dof).fill(0);
    if (freeIdx.length) {
      var Kr = freeIdx.map(function (ri) { return freeIdx.map(function (ci) { return K[ri][ci]; }); });
      var Fr = freeIdx.map(function (ri) { return F[ri]; });
      var Ur = solveLinearSys(Kr, Fr);
      for (var fi = 0; fi < freeIdx.length; fi++) { U[freeIdx[fi]] = Ur[fi] || 0; }
    }

    // 提取沿墙高内力与挠度（M > 0 = 内侧受拉，M < 0 = 外侧受拉）
    var pts = [];
    var maxPosM = 0, zPosM = 0, maxNegM = 0, zNegM = 0, maxV = 0, zMaxV = 0, maxDeflMm = 0, zMaxDefl = 0;
    for (var e2 = 0; e2 < elems.length; e2++) {
      var el = elems[e2];
      var ue = [U[2 * e2], U[2 * e2 + 1], U[2 * (e2 + 1)], U[2 * (e2 + 1) + 1]];
      var fend = [0, 0, 0, 0];
      for (var r = 0; r < 4; r++) {
        var sv = 0;
        for (var c = 0; c < 4; c++) { sv += el.ke[r][c] * ue[c]; }
        fend[r] = sv - el.fe[r];
      }
      var Ra = -fend[0], Ma = fend[1];
      var Va = Ra, Vb = Ra - 0.5 * (el.q1 + el.q2) * el.L;
      var Mb = Ma + Ra * el.L - el.q1 * el.L * el.L / 2 - (el.q2 - el.q1) * el.L * el.L / 6;
      var wA = (U[2 * e2] / EIref) * 1000;
      var wB = (U[2 * (e2 + 1)] / EIref) * 1000;

      pts.push({ z: el.z1, M: Ma, V: Va, w: wA, q: el.q1 });
      if (e2 === elems.length - 1) { pts.push({ z: el.z2, M: Mb, V: Vb, w: wB, q: el.q2 }); }

      [ [Ma, el.z1], [Mb, el.z2] ].forEach(function (pr) {
        if (pr[0] > maxPosM) { maxPosM = pr[0]; zPosM = pr[1]; }
        if (pr[0] < maxNegM) { maxNegM = pr[0]; zNegM = pr[1]; }
      });
      [ [Va, el.z1], [Vb, el.z2] ].forEach(function (pr) {
        if (Math.abs(pr[0]) > maxV) { maxV = Math.abs(pr[0]); zMaxV = pr[1]; }
      });
      [ [wA, el.z1], [wB, el.z2] ].forEach(function (pr) {
        if (Math.abs(pr[0]) > maxDeflMm) { maxDeflMm = Math.abs(pr[0]); zMaxDefl = pr[1]; }
      });
    }

    // 支座弯矩与支座反力
    var supStats = [];
    for (var si2 = 0; si2 < supZ.length; si2++) {
      var sz = supZ[si2], mAt = 0, rAt = 0;
      for (var e3 = 0; e3 < elems.length; e3++) {
        var el3 = elems[e3];
        var ue3 = [U[2 * e3], U[2 * e3 + 1], U[2 * (e3 + 1)], U[2 * (e3 + 1) + 1]];
        var fe3 = [0, 0, 0, 0];
        for (var r3 = 0; r3 < 4; r3++) {
          var s3 = 0;
          for (var c3 = 0; c3 < 4; c3++) { s3 += el3.ke[r3][c3] * ue3[c3]; }
          fe3[r3] = s3 - el3.fe[r3];
        }
        if (Math.abs(el3.z1 - sz) < 1e-4) { mAt = fe3[1]; rAt += fe3[0]; }
        if (Math.abs(el3.z2 - sz) < 1e-4) { mAt = -fe3[3]; rAt += fe3[2]; }
      }
      supStats.push({ idx: si2, z: sz, bc: supBCs[si2] || "pin", M: mAt, R: rAt });
    }

    // 每跨极值
    var spanStats = [];
    for (var spI = 0; spI < nSp; spI++) {
      var za2 = supZ[spI], zb2 = supZ[spI + 1];
      var sPos = 0, zSPos = 0.5 * (za2 + zb2), sNeg = 0, zSNeg = za2, sV = 0;
      pts.forEach(function (pt) {
        if (pt.z >= za2 - 1e-4 && pt.z <= zb2 + 1e-4) {
          if (pt.M > sPos) { sPos = pt.M; zSPos = pt.z; }
          if (pt.M < sNeg) { sNeg = pt.M; zSNeg = pt.z; }
          if (Math.abs(pt.V) > sV) { sV = Math.abs(pt.V); }
        }
      });
      spanStats.push({ no: spI + 1, H: spans[spI].H, t: spans[spI].t, z0: za2, z1: zb2, maxPosM: sPos, zPosM: zSPos, maxNegM: sNeg, zNegM: zSNeg, maxV: sV });
    }

    return {
      totalH: zTot, supZ: supZ, supBCs: supBCs, pts: pts,
      maxPosM: maxPosM, zPosM: zPosM,
      maxNegM: Math.abs(maxNegM), maxNegMSigned: maxNegM, zNegM: zNegM,
      maxV: maxV, zMaxV: zMaxV,
      maxDeflMm: maxDeflMm, zMaxDefl: zMaxDefl,
      supStats: supStats, spanStats: spanStats
    };
  }

  /* ==================== 6. 混凝土截面配筋、受剪与裂缝验算 ==================== */

  function calcRCWallSection(spec) {
    // spec: { label, tMm, cMm, Md, Msvc, Nd, Nsvc, Vd, cc, rb, wLim, alphaCr, autoBar, satisfyCrack, minDia, maxDia, manD, manS, isSlabOnGrade, useAxial, useRedist }
    var b = 1000;
    var t = Math.max(120, num(spec.tMm, 350));
    var c = clamp(num(spec.cMm, 35), 15, 70);
    var cc = spec.cc, rb = spec.rb;
    var Md = Math.max(0, num(spec.Md, 0));       // kN·m/m
    var Msvc = Math.max(0, num(spec.Msvc, 0));   // kN·m/m（裂缝计算组合：准永久或标准）
    var Nd = num(spec.Nd, 0);                    // kN/m（压为正，拉为负）
    var Nsvc = num(spec.Nsvc, 0);                // kN/m
    var Vd = Math.max(0, num(spec.Vd, 0));       // kN/m
    var wLim = Math.max(0.10, num(spec.wLim, 0.20));
    var alphaCr = num(spec.alphaCr, 1.9);

    var xiInfo = calcXiB(cc, rb);
    var xiB = xiInfo.xiB;
    var a1fc = cc.a1 * cc.fc;
    var rhoMin = calcRhoMin(cc, rb, !!spec.isSlabOnGrade);
    var asMin = rhoMin * b * t;
    var alphaSmax = xiB * (1 - 0.5 * xiB);

    function solveAsReq(dBar) {
      var asDist = c + dBar * 0.5;
      var asPDist = Math.max(25, Math.min(c, 40)) + dBar * 0.5;
      var h0 = Math.max(60, t - asDist);
      var designMode = "flexure"; // 'flexure' | 'ecc_comp' | 'ecc_tens_large' | 'ecc_tens_small'
      var asCalc = 0, alphaS = 0, xi = 0, overCap = false, e0 = 0, ea = 0, ei = 0, e = 0;

      if (Nd > 1e-3 && spec.useAxial) {
        // 偏心受压（GB 50010 §6.2.17）
        designMode = "ecc_comp";
        e0 = (Md * 1e3) / Math.max(Nd, 1e-3); // mm
        ea = Math.max(20, t / 30);
        ei = e0 + ea;
        e = ei + t * 0.5 - asDist;
        alphaS = (Nd * 1e3 * e) / (a1fc * b * h0 * h0);
        if (alphaS <= alphaSmax) {
          xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS));
          var x = xi * h0;
          var xComp = a1fc * b * x;
          if (xComp >= Nd * 1e3) {
            asCalc = (xComp - Nd * 1e3) / rb.fy;
          } else {
            asCalc = 0; // 轴力有利、纯混凝土即可平衡
          }
        } else {
          // 界限超限：按小偏压/加厚提示保守计算
          overCap = true;
          xi = xiB;
          asCalc = Math.max(0, (Nd * 1e3 * e - alphaSmax * a1fc * b * h0 * h0) / (rb.fy * Math.max(30, h0 - asPDist)) + (a1fc * b * xiB * h0 - Nd * 1e3) / rb.fy);
        }
      } else if (Nd < -1e-3) {
        // 偏心受拉（GB 50010 §6.2.23，如矩形水池水平拉力）
        var Nt = -Nd; // kN/m > 0
        e0 = (Md * 1e3) / Math.max(Nt, 1e-3);
        if (e0 <= (t * 0.5 - asDist)) {
          designMode = "ecc_tens_small";
          e = t * 0.5 - asPDist + e0;
          asCalc = (Nt * 1e3 * e) / (rb.fy * Math.max(40, h0 - asPDist));
        } else {
          designMode = "ecc_tens_large";
          e = e0 - (t * 0.5 - asDist);
          alphaS = (Nt * 1e3 * e) / (a1fc * b * h0 * h0);
          if (alphaS > alphaSmax) {
            overCap = true;
            asCalc = (Nt * 1e3 * e) / (0.78 * rb.fy * h0) + (Nt * 1e3) / rb.fy;
          } else {
            xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS));
            asCalc = (a1fc * b * xi * h0 + Nt * 1e3) / rb.fy;
          }
        }
      } else {
        // 纯受弯（GB 50010 §6.2.10）
        designMode = "flexure";
        if (Md > 1e-6) {
          alphaS = (Md * 1e6) / (a1fc * b * h0 * h0);
          if (alphaS > alphaSmax) {
            overCap = true;
            xi = xiB;
            asCalc = (Md * 1e6) / (0.78 * rb.fy * h0);
          } else {
            xi = 1 - Math.sqrt(Math.max(0, 1 - 2 * alphaS));
            asCalc = (a1fc * b * xi * h0) / rb.fy;
          }
        }
      }
      return {
        asDist: asDist, asPDist: asPDist, h0: h0, designMode: designMode,
        asCalc: Math.max(0, asCalc), asNeed: Math.max(Math.max(0, asCalc), asMin),
        alphaS: alphaS, xi: xi, overCap: overCap, e0: e0, ea: ea, ei: ei, e: e
      };
    }

    function solveCrack(dBar, AsProv) {
      var asDist = c + dBar * 0.5;
      var asPDist = Math.max(25, Math.min(c, 40)) + dBar * 0.5;
      var h0 = Math.max(60, t - asDist);
      var cs = clamp(c, 20, 65);
      var deq = dBar / Math.max(rb.nu || 1.0, 0.7);
      var Ate = 0.5 * b * t;
      var rhoTeRaw = AsProv / Ate;
      var rhoTe = Math.max(0.01, rhoTeRaw);
      var sigSk = 0, psi = 0, wMax = 0, noCrack = false, e0k = 0, zCrack = 0.87 * h0, aCrUsed = alphaCr;

      if (Msvc <= 1e-5 && Math.abs(Nsvc) <= 1e-5) {
        noCrack = true;
      } else if (Nsvc > 1e-3 && spec.useAxial) {
        e0k = (Msvc * 1e3) / Math.max(Nsvc, 1e-3);
        if (e0k <= 0.55 * h0) {
          noCrack = true;
        } else {
          aCrUsed = Math.max(alphaCr, 1.9);
          zCrack = clamp(0.87 - 0.12 * Math.pow(h0 / Math.max(e0k, 1), 2), 0.50, 0.87) * h0;
          var ekC = e0k + t * 0.5 - asDist;
          sigSk = Math.max(0, (Nsvc * 1e3 * (ekC - zCrack)) / Math.max(AsProv * zCrack, 1));
        }
      } else if (Nsvc < -1e-3) {
        var Ntk = -Nsvc;
        e0k = (Msvc * 1e3) / Math.max(Ntk, 1e-3);
        if (e0k <= (t * 0.5 - asDist)) {
          aCrUsed = (e0k < 1) ? 2.7 : 2.4;
          sigSk = (Ntk * 1e3 * (t * 0.5 - asPDist + e0k)) / Math.max(AsProv * Math.max(40, h0 - asPDist), 1);
        } else {
          aCrUsed = 2.4;
          zCrack = 0.87 * h0;
          var ekT = e0k - (t * 0.5 - asDist);
          sigSk = (Ntk * 1e3 * (ekT + zCrack)) / Math.max(AsProv * zCrack, 1);
        }
      } else {
        // 受弯构件
        sigSk = (Msvc * 1e6) / Math.max(0.87 * h0 * AsProv, 1);
      }

      if (!noCrack && sigSk > 1e-3) {
        var psiRaw = 1.1 - 0.65 * cc.ftk / Math.max(rhoTe * sigSk, 1e-3);
        psi = clamp(psiRaw, 0.2, 1.0);
        wMax = aCrUsed * psi * (sigSk / rb.Es) * (1.9 * cs + 0.08 * deq / rhoTe);
      }
      return {
        h0: h0, cs: cs, deq: deq, Ate: Ate, rhoTeRaw: rhoTeRaw, rhoTe: rhoTe,
        sigSk: sigSk, psi: psi, wMax: wMax, noCrack: noCrack, e0k: e0k, zCrack: zCrack,
        alphaCr: aCrUsed, allow: wLim, ok: wMax <= wLim + 1e-6
      };
    }

    var minD = Math.min(num(spec.minDia, 12), num(spec.maxDia, 22));
    var maxD = Math.max(num(spec.minDia, 12), num(spec.maxDia, 22));
    var dias = WALL_DIAS.filter(function (d) { return d >= minD - 1e-6 && d <= maxD + 1e-6; });
    if (!dias.length) { dias = [14, 16, 18, 20]; }

    var picked = null, reqInfo = null, crackInfo = null, crackControlled = false;
    if (spec.autoBar !== false) {
      var cands = [];
      for (var i = 0; i < dias.length; i++) {
        var d = dias[i];
        var rq = solveAsReq(d);
        for (var j = 0; j < WALL_SPACINGS.length; j++) {
          var s = WALL_SPACINGS[j];
          var area = barAreaPerM(d, s);
          if (area + 1e-6 >= rq.asNeed) {
            var cr = solveCrack(d, area);
            var pen = (s < 100 ? 1.10 : (s > 180 ? 1.02 : 1.0));
            cands.push({ d: d, s: s, area: area, rq: rq, cr: cr, score: area * pen, okCr: cr.ok });
          }
        }
      }
      cands.sort(function (a, b) { return a.score - b.score; });
      if (spec.satisfyCrack !== false) {
        var hit = cands.find(function (cd) { return cd.okCr; });
        if (hit) {
          picked = hit;
          if (cands[0] && cands[0].area < hit.area - 1) { crackControlled = true; }
        }
      }
      if (!picked && cands.length) { picked = cands[0]; }
      if (!picked) {
        var dMax = dias[dias.length - 1], sMin = WALL_SPACINGS[WALL_SPACINGS.length - 1];
        var aMax = barAreaPerM(dMax, sMin);
        picked = { d: dMax, s: sMin, area: aMax, rq: solveAsReq(dMax), cr: solveCrack(dMax, aMax) };
      }
      reqInfo = picked.rq;
      crackInfo = picked.cr;
    } else {
      var dM = clamp(num(spec.manD, 16), 8, 32);
      var sM = clamp(num(spec.manS, 150), 60, 250);
      var aM = barAreaPerM(dM, sM);
      reqInfo = solveAsReq(dM);
      crackInfo = solveCrack(dM, aM);
      picked = { d: dM, s: sM, area: aM, rq: reqInfo, cr: crackInfo };
    }

    // 斜截面受剪（GB 50010 §6.3.4 无箍筋板）
    var h0S = reqInfo.h0;
    var h0Beta = clamp(h0S, 800, 2000);
    var betaH = Math.pow(800 / h0Beta, 0.25);
    var Vc = 0.7 * betaH * cc.ft * b * h0S / 1000; // kN/m
    var Vn = (Nd > 0 && spec.useAxial) ? Math.min(0.07 * Nd, 0.3 * cc.fc * b * t / 1000 * 0.25) : 0; // 保守计入轴压有利贡献
    var Vcap = Vc + Vn;
    var shearOk = Vd <= Vcap + 1e-6;
    var rebarOk = (picked.area + 1e-3 >= reqInfo.asNeed) && !reqInfo.overCap;
    var rhoProv = picked.area / (b * t);

    return {
      label: spec.label,
      t: t, c: c, h0: reqInfo.h0, asDist: reqInfo.asDist, Es: rb.Es,
      Md: Md, Msvc: Msvc, Nd: Nd, Nsvc: Nsvc, Vd: Vd,
      xiB: xiB, ecu: xiInfo.ecu, alphaSmax: alphaSmax,
      rhoMin: rhoMin, asMin: asMin, rhoProv: rhoProv,
      req: reqInfo, crack: crackInfo,
      bar: { d: picked.d, s: picked.s, area: picked.area, text: rb.sym + picked.d + "@" + picked.s },
      crackControlled: crackControlled,
      minControlled: reqInfo.asCalc < asMin - 1e-3,
      shear: { betaH: betaH, h0Beta: h0Beta, Vc: Vc, Vn: Vn, Vcap: Vcap, ok: shearOk },
      rebarOk: rebarOk, crackOk: crackInfo.ok, shearOk: shearOk
    };
  }

  function pickDistBars(asNeedPerM, rb, maxSp) {
    var dias = [10, 12, 14, 16];
    var gaps = [200, 180, 150, 140, 120, 100].filter(function (s) { return s <= (maxSp || 200); });
    var best = null;
    for (var i = 0; i < dias.length; i++) {
      for (var j = 0; j < gaps.length; j++) {
        var ar = barAreaPerM(dias[i], gaps[j]);
        if (ar + 1e-6 >= asNeedPerM) {
          if (!best || ar < best.area) {
            best = { d: dias[i], s: gaps[j], area: ar, text: rb.sym + dias[i] + "@" + gaps[j] };
          }
        }
      }
    }
    return best || { d: 14, s: 100, area: barAreaPerM(14, 100), text: rb.sym + "14@100" };
  }

  /* ==================== 7. 矩形水池双向板系数表（GB 50069 / 静力计算手册） ==================== */

  // 比值 lam = L / H（L 为池壁水平净长，H 为水深/壁高）
  // 系数: [mVertBot, mVertMid, mHorizMid, mHorizSide] (M = coeff * qMax * H^2)
  var POOL_TWOWAY_LAMS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 3.0];
  var POOL_TWOWAY_FREE_TOP = [ // 顶自由、底固结、两竖边固结（敞口矩形水池，三角形荷载）
    [0.015, 0.005, 0.008, 0.017],
    [0.029, 0.009, 0.013, 0.029],
    [0.044, 0.013, 0.018, 0.040],
    [0.060, 0.018, 0.022, 0.048],
    [0.075, 0.023, 0.025, 0.054],
    [0.105, 0.032, 0.028, 0.060],
    [0.145, 0.046, 0.026, 0.056]
  ];
  var POOL_TWOWAY_PIN_TOP = [ // 顶铰接、底固结、两竖边固结（带顶盖矩形水池，三角形荷载）
    [0.014, 0.006, 0.007, 0.016],
    [0.026, 0.011, 0.012, 0.026],
    [0.038, 0.016, 0.016, 0.035],
    [0.050, 0.022, 0.020, 0.042],
    [0.062, 0.028, 0.023, 0.048],
    [0.080, 0.038, 0.026, 0.052],
    [0.095, 0.052, 0.024, 0.048]
  ];
  var POOL_TWOWAY_FIX_TOP = [ // 四边固结（厚顶盖矩形水池，三角形荷载）
    [0.012, 0.005, 0.006, 0.014],
    [0.022, 0.009, 0.010, 0.022],
    [0.032, 0.013, 0.014, 0.030],
    [0.042, 0.017, 0.017, 0.036],
    [0.051, 0.021, 0.019, 0.041],
    [0.065, 0.028, 0.022, 0.045],
    [0.076, 0.037, 0.020, 0.042]
  ];

  function interpPoolCoeff(topBC, lam) {
    var tab = topBC === "fixed" ? POOL_TWOWAY_FIX_TOP : (topBC === "pin" ? POOL_TWOWAY_PIN_TOP : POOL_TWOWAY_FREE_TOP);
    var L = clamp(lam, 0.5, 3.0);
    var idx = 0;
    for (var i = 0; i < POOL_TWOWAY_LAMS.length - 1; i++) {
      if (L >= POOL_TWOWAY_LAMS[i] && L <= POOL_TWOWAY_LAMS[i + 1]) { idx = i; break; }
    }
    var t = (L - POOL_TWOWAY_LAMS[idx]) / (POOL_TWOWAY_LAMS[idx + 1] - POOL_TWOWAY_LAMS[idx]);
    var a = tab[idx], b = tab[idx + 1];
    return {
      mVertBot: a[0] + (b[0] - a[0]) * t,
      mVertMid: a[1] + (b[1] - a[1]) * t,
      mHorizMid: a[2] + (b[2] - a[2]) * t,
      mHorizSide: a[3] + (b[3] - a[3]) * t
    };
  }

  /* ==================== 8. 三大计算引擎：地下室 / 水池 / 普通挡墙 ==================== */

  function calcBasementWall(p) {
    var cc = CONC[p.conc] || CONC.C35;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var nSt = p.nStories === 2 || Number(p.nStories) === 2 ? 2 : 1;
    var H1 = clamp(num(p.H1, 4.0), 2.0, 9.0);
    var t1 = clamp(num(p.t1, 350), 200, 1200);
    var H2 = nSt === 2 ? clamp(num(p.H2, 3.6), 2.0, 9.0) : 0;
    var t2 = nSt === 2 ? clamp(num(p.t2, 400), 200, 1200) : t1;
    var Htot = H1 + H2;
    var dSoil = Math.max(0, num(p.dSoil, 0));
    var dWater = Math.max(0, num(p.dWater, 1.0));
    var topBC = p.topBC || "pin";
    var botBC = p.botBC || "fixed";
    // 稳定性守卫：1层不能顶自由底铰接；2层自由顶保留中铰+底支座
    if (nSt === 1 && topBC === "free" && botBC === "pin") { botBC = "fixed"; }
    var supBCs = nSt === 2 ? [topBC, "pin", botBC] : [topBC, botBC];
    var spans = nSt === 2 ? [{ H: H1, t: t1 }, { H: H2, t: t2 }] : [{ H: H1, t: t1 }];

    var gG = num(p.gammaG, 1.30), gQ = num(p.gammaQ, 1.50), gW = num(p.gammaW_load, 1.50);
    var psiSoil = clamp(num(p.psiSoil, 1.0), 0.5, 1.0);
    var psiW = clamp(num(p.psiW, 1.0), 0.5, 1.0);
    var psiQ = clamp(num(p.psiQ, 0.5), 0.3, 1.0);
    var redist = clamp(num(p.momentRedist, 1.0), 0.85, 1.0);
    var useStdCrack = p.crackCombo === "std";

    var prof = buildSoilProfile(p, Htot, dSoil, dWater, p.earthMode, p.waterSoilMode, true);
    var kInfo = calcEarthCoeff(p.earthMode, p.phi, 0, 0, p.autoK0 !== false, p.Kcustom, 90);

    var pD = function (z, prefLow) {
      var ev = prof.evalAt(z, prefLow);
      return gG * ev.eSoil + gW * ev.uWater + gG * ev.eSurfG + gQ * ev.eSurfQ;
    };
    var pK = function (z, prefLow) {
      var ev = prof.evalAt(z, prefLow);
      return ev.eSoil + ev.uWater + ev.eSurfG + ev.eSurfQ;
    };
    var pQ = function (z, prefLow) {
      var ev = prof.evalAt(z, prefLow);
      return psiSoil * ev.eSoil + psiW * ev.uWater + ev.eSurfG + psiQ * ev.eSurfQ;
    };

    var solD = solveWallBeam(spans, supBCs, pD, prof.breakpoints, cc.Ec);
    var solK = solveWallBeam(spans, supBCs, pK, prof.breakpoints, cc.Ec);
    var solQ = solveWallBeam(spans, supBCs, pQ, prof.breakpoints, cc.Ec);
    var solCrack = useStdCrack ? solK : solQ;

    // 墙体控制截面压力明细表（顶、水位折点、层间、底）
    var keyZs = [0];
    prof.breakpoints.forEach(function (z) { if (z > 1e-4 && z < Htot - 1e-4) { keyZs.push(z); } });
    if (nSt === 2 && keyZs.every(function (z) { return Math.abs(z - H1) > 1e-3; })) { keyZs.push(H1); }
    keyZs.push(Htot);
    keyZs.sort(function (a, b) { return a - b; });
    var pressRows = keyZs.map(function (z) {
      var ev = prof.evalAt(z, z < Htot - 1e-4);
      var lbl = Math.abs(z) < 1e-3 ? "顶板处" : (Math.abs(z - Htot) < 1e-3 ? "底板处" : (nSt === 2 && Math.abs(z - H1) < 1e-3 ? "中楼板" : (Math.abs(dSoil + z - dWater) < 1e-3 ? "水位处" : "土层界")));
      return {
        z: z, zSurf: dSoil + z, label: lbl, layerName: ev.layerName, K: ev.K,
        sv: ev.sv, eSoil: ev.eSoil, uWater: ev.uWater, eSurfG: ev.eSurfG, eSurfQ: ev.eSurfQ,
        pK: ev.eSoil + ev.uWater + ev.eSurfG + ev.eSurfQ,
        pD: gG * ev.eSoil + gW * ev.uWater + gG * ev.eSurfG + gQ * ev.eSurfQ,
        pQ: psiSoil * ev.eSoil + psiW * ev.uWater + ev.eSurfG + psiQ * ev.eSurfQ
      };
    });

    // 轴力（如勾选计入上部荷载）
    var swWall = p.autoSW ? (25 * (t1 / 1000) * H1 + (nSt === 2 ? 25 * (t2 / 1000) * H2 : 0)) : 0;
    var NkBase = p.useAxial ? (Math.max(0, num(p.Nk, 0)) + swWall) : 0;
    var NdBase = p.useAxial ? (gG * Math.max(0, num(p.Nk, 0)) * 0.9 + (p.autoSW ? gG * swWall : 0)) : 0; // 有利轴压取偏保守 0.9~1.0

    // 控制墙厚（若2层不同厚，支座外侧取较不利断面）
    var tOut = (solD.zNegM > H1 + 1e-3 && nSt === 2) ? t2 : t1;
    var tIn  = (solD.zPosM > H1 + 1e-3 && nSt === 2) ? t2 : t1;
    var tShear = (solD.zMaxV > H1 + 1e-3 && nSt === 2) ? t2 : t1;

    // 外侧受拉（支座负弯矩 M < 0）→ 考虑支座弯矩调幅系数
    var MdOut = solD.maxNegM * redist;
    var MsvcOut = solCrack.maxNegM * redist;
    // 内侧受拉（跨中正弯矩 M > 0）→ 调幅后按能量守恒适当补偿 0.5*(1-redist)*Msup
    var dMcomp = solD.maxNegM * (1 - redist) * 0.5;
    var MdIn = solD.maxPosM + dMcomp;
    var MsvcIn = solCrack.maxPosM + solCrack.maxNegM * (1 - redist) * 0.5;

    var secOut = calcRCWallSection({
      label: "外侧竖向主筋（迎水面/支座负弯矩）",
      tMm: tOut, cMm: num(p.cOut, 40),
      Md: MdOut, Msvc: MsvcOut, Nd: NdBase, Nsvc: NkBase, Vd: solD.maxV,
      cc: cc, rb: rb, wLim: num(p.wLim, 0.20), alphaCr: 1.9,
      autoBar: p.autoBar, satisfyCrack: p.satisfyCrack,
      minDia: p.minDia, maxDia: p.maxDia, manD: p.outD, manS: p.outS,
      useAxial: p.useAxial
    });
    var secIn = calcRCWallSection({
      label: "内侧竖向主筋（背水面/跨中正弯矩）",
      tMm: tIn, cMm: num(p.cIn, 25),
      Md: MdIn, Msvc: MsvcIn, Nd: NdBase, Nsvc: NkBase, Vd: solD.maxV,
      cc: cc, rb: rb, wLim: num(p.wLim, 0.20), alphaCr: 1.9,
      autoBar: p.autoBar, satisfyCrack: p.satisfyCrack,
      minDia: p.minDia, maxDia: p.maxDia, manD: p.inD, manS: p.inS,
      useAxial: p.useAxial
    });

    // 若剪力控制在另一层，单独核查剪力截面
    var h0Sh = Math.max(80, tShear - num(p.cOut, 40) - 8);
    var betaHSh = Math.pow(800 / clamp(h0Sh, 800, 2000), 0.25);
    var VcapSh = 0.7 * betaHSh * cc.ft * 1000 * h0Sh / 1000 + (p.useAxial && NdBase > 0 ? Math.min(0.07 * NdBase, 0.3 * cc.fc * tShear * 0.25) : 0);
    var shearOk = solD.maxV <= VcapSh + 1e-6;

    // 水平分布筋（抗温缩裂：地下室外墙每侧 ≥ 0.25% 墙截面积，间距≤200mm；GB 50010/高规常用）
    var tMin = Math.min(t1, t2);
    var rhoHMin = 0.0020; // 每侧 0.20%（双侧合计 0.40%，满足地下室外墙防水抗裂构造要求）
    var asHNeed = rhoHMin * 1000 * Math.max(t1, t2) * 0.5; // 双侧各配
    var asHNeedSide = Math.max(0.0015 * 1000 * t1, 0.15 * Math.max(secOut.bar.area, secIn.bar.area));
    var horizBar = pickDistBars(Math.max(asHNeedSide, asHNeed * 0.75), rb, 150);

    // 构造挠度参考（Hmax / 250，非强控）
    var Hctrl = Math.max(H1, H2);
    var deflRefAllow = Hctrl * 1000 / 250;

    // 1层底固顶铰典型手算公式核对参考（当为1层单层均质土且水位≥H1或无地下水时精准一致）
    var classicRef = null;
    if (nSt === 1 && !p.useMultiSoil && topBC === "pin" && botBC === "fixed") {
      var pTopD = pressRows[0].pD, pBotD = pressRows[pressRows.length - 1].pD;
      var qU = pTopD, qT = pBotD - pTopD;
      var mBotRef = qU * H1 * H1 / 8 + qT * H1 * H1 / 15; // 结构力学手册：均布 qL²/8 + 三角形 qL²/15
      var vBotRef = 5 * qU * H1 / 8 + 2 * qT * H1 / 5;
      classicRef = { pTopD: pTopD, pBotD: pBotD, qU: qU, qT: qT, mBotRef: mBotRef, vBotRef: vBotRef, hasKink: prof.breakpoints.length > 2 };
    }

    var cOutMin = 40; // 二a/二b类迎水面地下室外墙常用最小保护层
    var thickOk = Math.min(t1, t2) >= 250;
    var checks = [
      { id: "out-M",     name: "外侧竖向配筋（支座/迎水面）", val: secOut.bar.text + " (" + fx(secOut.bar.area, 0) + ")", lim: "≥" + fx(secOut.req.asNeed, 0) + " mm²/m", ratio: secOut.req.asNeed / Math.max(secOut.bar.area, 1), ok: secOut.rebarOk },
      { id: "in-M",      name: "内侧竖向配筋（跨中/背水面）", val: secIn.bar.text + " (" + fx(secIn.bar.area, 0) + ")",  lim: "≥" + fx(secIn.req.asNeed, 0) + " mm²/m",  ratio: secIn.req.asNeed / Math.max(secIn.bar.area, 1), ok: secIn.rebarOk },
      { id: "shear",     name: "斜截面受剪 V ≤ Vc",           val: fx(solD.maxV, 1) + " kN/m",                          lim: fx(VcapSh, 1) + " kN/m",                     ratio: solD.maxV / Math.max(VcapSh, 1e-6), ok: shearOk },
      { id: "crack-out", name: "外侧最大裂缝 wmax(迎水面)",   val: fx(secOut.crack.wMax, 3) + " mm",                  lim: "≤" + fx(secOut.crack.allow, 2) + " mm",     ratio: secOut.crack.wMax / Math.max(secOut.crack.allow, 1e-6), ok: secOut.crackOk },
      { id: "crack-in",  name: "内侧最大裂缝 wmax(背水面)",   val: fx(secIn.crack.wMax, 3) + " mm",                   lim: "≤" + fx(secIn.crack.allow, 2) + " mm",      ratio: secIn.crack.wMax / Math.max(secIn.crack.allow, 1e-6), ok: secIn.crackOk },
      { id: "thick",     name: "墙厚与保护层构造",            val: "t≥" + tMin + " / c外=" + p.cOut + "mm",           lim: "t≥250 · c外≥" + cOutMin + "mm",             ratio: Math.max(250 / Math.max(tMin, 1), cOutMin / Math.max(num(p.cOut, 40), 1)), ok: thickOk && num(p.cOut, 40) >= cOutMin }
    ];
    var failCount = checks.filter(function (ck) { return !ck.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!secOut.rebarOk || !secIn.rebarOk) { advices.push("竖向受力筋不足或截面偏薄（超界限受压区），请加大墙厚或调大直径/加密间距。"); }
    if (!shearOk) { advices.push("斜截面受剪不足（Vd=" + fx(solD.maxV, 1) + " > Vc=" + fx(VcapSh, 1) + " kN/m），请加大地下室外墙厚度或提高混凝土等级。"); }
    if (!secOut.crackOk || !secIn.crackOk) { advices.push("裂缝宽度超限（>" + fx(num(p.wLim, 0.20), 2) + "mm），推荐「细筋密排」（减小间距至100~120mm）或适当加厚墙体。"); }
    if (!thickOk) { advices.push("地下室外墙厚度偏薄（" + tMin + "mm < 250mm），不利于抗渗与防水节点构造。"); }
    if (num(p.cOut, 40) < cOutMin) { advices.push("迎水面保护层 c外=" + p.cOut + "mm 偏小，GB 50010 表8.2.1 / 防水规范建议迎水面 ≥40~50mm。"); }
    if (advices.length === 0) { advices.push(nSt + "层地下室挡墙（外配 " + secOut.bar.text + "，内配 " + secIn.bar.text + "，水平筋双侧 " + horizBar.text + "）承载力、抗剪、抗裂与构造均满足规范要求。"); }

    return {
      memberType: "retaining", wallMode: "basement", params: p, cc: cc, rb: rb,
      geom: { nStories: nSt, H1: H1, t1: t1, H2: H2, t2: t2, Htot: Htot, dSoil: dSoil, dWater: dWater, topBC: topBC, botBC: botBC, supBCs: supBCs, tOut: tOut, tIn: tIn, tShear: tShear },
      earth: { kInfo: kInfo, mode: p.earthMode, waterSoilMode: p.waterSoilMode, layers: prof.layersUsed, pressRows: pressRows, classicRef: classicRef },
      loads: { gG: gG, gQ: gQ, gW: gW, psiSoil: psiSoil, psiW: psiW, psiQ: psiQ, redist: redist, swWall: swWall, NkBase: NkBase, NdBase: NdBase, useStdCrack: useStdCrack },
      solD: solD, solK: solK, solQ: solQ, solCrack: solCrack,
      secOut: secOut, secIn: secIn, horizBar: horizBar, asHNeed: asHNeed,
      shearCtrl: { Vd: solD.maxV, Vcap: VcapSh, betaH: betaHSh, h0: h0Sh, ok: shearOk },
      deflRef: { val: solK.maxDeflMm, allow: deflRefAllow, Hctrl: Hctrl },
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  function calcPoolWall(p) {
    var cc = CONC[p.conc] || CONC.C35;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var H = clamp(num(p.H1, 4.0), 1.5, 10.0);
    var t = clamp(num(p.t1, 350), 200, 1200);
    var L = Math.max(1.5, num(p.poolLen, 6.0));
    var B = Math.max(1.5, num(p.poolWid, 4.5));
    var hWIn = clamp(num(p.hWaterIn, H - 0.2), 0.5, H);
    var dSoil = p.poolBuried ? Math.max(0, num(p.dSoil, 0)) : 0;
    var dWater = Math.max(0, num(p.dWater, 0.5));
    var topBC = p.topBC || "free";
    var botBC = p.botBC || "fixed";
    if (topBC === "free" && botBC === "pin") { botBC = "fixed"; }
    var supBCs = [topBC, botBC];
    var gammaW = Math.max(9.0, num(p.gammaW, 10.0));
    // GB 50069-2002 典型默认值：水压分项系数 1.27（或用户自定 1.3/1.5）
    var gG = num(p.gammaG, 1.27), gQ = num(p.gammaQ, 1.40), gW = num(p.gammaW_load, 1.27);
    var psiSoil = clamp(num(p.psiSoil, 1.0), 0.5, 1.0);
    var psiW = clamp(num(p.psiW, 1.0), 0.8, 1.0);
    var psiQ = clamp(num(p.psiQ, 0.5), 0.3, 1.0);
    var wLim = Math.max(0.10, num(p.wLim, 0.20));
    var Ntk = Math.max(0, num(p.Ntk, 0)); // kN/m 水平拉力（选填）
    var Ntd = 1.27 * Ntk;

    // 工况A：满水闭水试验（内水向外，无外土；p < 0 向左/外）
    var pInD = function (z) { var hw = Math.max(0, z - (H - hWIn)); return -gW * gammaW * hw; };
    var pInQ = function (z) { var hw = Math.max(0, z - (H - hWIn)); return -psiW * gammaW * hw; };
    var pInK = function (z) { var hw = Math.max(0, z - (H - hWIn)); return -gammaW * hw; };

    // 工况B：空池检修（外土外水向内；p > 0 向右/内）
    var prof = buildSoilProfile(p, H, dSoil, dWater, p.earthMode, p.waterSoilMode, !!p.poolBuried);
    var kInfo = calcEarthCoeff(p.earthMode, p.phi, 0, 0, p.autoK0 !== false, p.Kcustom, 90);
    var pOutD = function (z, pl) { var ev = prof.evalAt(z, pl); return gG * ev.eSoil + gW * ev.uWater + gG * ev.eSurfG + gQ * ev.eSurfQ; };
    var pOutQ = function (z, pl) { var ev = prof.evalAt(z, pl); return psiSoil * ev.eSoil + psiW * ev.uWater + ev.eSurfG + psiQ * ev.eSurfQ; };
    var pOutK = function (z, pl) { var ev = prof.evalAt(z, pl); return ev.eSoil + ev.uWater + ev.eSurfG + ev.eSurfQ; };

    // 双向板 vs 单向板计算
    var lam = L / H;
    var isTwoWay = (p.poolCalcType === "twoway_plate" && lam < 3.0);
    var twoWayCoeff = isTwoWay ? interpPoolCoeff(topBC, lam) : null;

    var spans = [{ H: H, t: t }];
    var solA_D = solveWallBeam(spans, supBCs, pInD, [H - hWIn], cc.Ec);
    var solA_Q = solveWallBeam(spans, supBCs, pInQ, [H - hWIn], cc.Ec);
    var solA_K = solveWallBeam(spans, supBCs, pInK, [H - hWIn], cc.Ec);
    var solB_D = solveWallBeam(spans, supBCs, pOutD, prof.breakpoints, cc.Ec);
    var solB_Q = solveWallBeam(spans, supBCs, pOutQ, prof.breakpoints, cc.Ec);
    var solB_K = solveWallBeam(spans, supBCs, pOutK, prof.breakpoints, cc.Ec);

    var useStdCrack = p.crackCombo === "std";
    // 满水向外时：池底/固定端 M > 0 (内侧受拉)，跨中 M < 0 (外侧受拉)
    var qInMaxD = gW * gammaW * hWIn;
    var qInMaxS = (useStdCrack ? 1.0 : psiW) * gammaW * hWIn;
    var mA_inD, mA_outD, mA_inS, mA_outS, mHorizD = 0, mHorizS = 0, vA_D;
    if (isTwoWay && twoWayCoeff) {
      mA_inD  = twoWayCoeff.mVertBot * qInMaxD * H * H;
      mA_outD = twoWayCoeff.mVertMid * qInMaxD * H * H;
      mA_inS  = twoWayCoeff.mVertBot * qInMaxS * H * H;
      mA_outS = twoWayCoeff.mVertMid * qInMaxS * H * H;
      mHorizD = Math.max(twoWayCoeff.mHorizSide, twoWayCoeff.mHorizMid) * qInMaxD * H * H;
      mHorizS = Math.max(twoWayCoeff.mHorizSide, twoWayCoeff.mHorizMid) * qInMaxS * H * H;
      vA_D    = Math.min(solA_D.maxV, 0.45 * qInMaxD * H);
    } else {
      mA_inD  = solA_D.maxPosM;
      mA_outD = solA_D.maxNegM;
      mA_inS  = useStdCrack ? solA_K.maxPosM : solA_Q.maxPosM;
      mA_outS = useStdCrack ? solA_K.maxNegM : solA_Q.maxNegM;
      vA_D    = solA_D.maxV;
    }

    // 空池外土向内时：支座/底端 M < 0 (外侧受拉)，跨中 M > 0 (内侧受拉)
    var mB_outD = p.poolBuried ? solB_D.maxNegM : 0;
    var mB_inD  = p.poolBuried ? solB_D.maxPosM : 0;
    var mB_outS = p.poolBuried ? (useStdCrack ? solB_K.maxNegM : solB_Q.maxNegM) : 0;
    var mB_inS  = p.poolBuried ? (useStdCrack ? solB_K.maxPosM : solB_Q.maxPosM) : 0;
    var vB_D    = p.poolBuried ? solB_D.maxV : 0;

    // 双向包络控制弯矩（竖向）
    var MdIn = Math.max(mA_inD, mB_inD);
    var MsvcIn = Math.max(mA_inS, mB_inS);
    var MdOut = Math.max(mA_outD, mB_outD);
    var MsvcOut = Math.max(mA_outS, mB_outS);
    var VdMax = Math.max(vA_D, vB_D);

    // 依据 GB 50069-2002 附录A，受弯构件裂缝系数 αcr = 2.1（偏心受拉 2.4）
    var secIn = calcRCWallSection({
      label: "池内侧竖向主筋（满水根部/空池跨中）",
      tMm: t, cMm: num(p.cIn, 40),
      Md: MdIn, Msvc: MsvcIn, Nd: 0, Nsvc: 0, Vd: VdMax,
      cc: cc, rb: rb, wLim: wLim, alphaCr: 2.1,
      autoBar: p.autoBar, satisfyCrack: p.satisfyCrack,
      minDia: p.minDia, maxDia: p.maxDia, manD: p.inD, manS: p.inS
    });
    var secOut = calcRCWallSection({
      label: "池外侧竖向主筋（空池根部/满水跨中）",
      tMm: t, cMm: num(p.cOut, 40),
      Md: MdOut, Msvc: MsvcOut, Nd: 0, Nsvc: 0, Vd: VdMax,
      cc: cc, rb: rb, wLim: wLim, alphaCr: 2.1,
      autoBar: p.autoBar, satisfyCrack: p.satisfyCrack,
      minDia: p.minDia, maxDia: p.maxDia, manD: p.outD, manS: p.outS
    });

    // 水平向钢筋（考虑双向板水平弯矩 + 环向/水平拉力 + 构造抗裂 ρ≥0.20%）
    var secHoriz = null;
    if (isTwoWay || Ntk > 0) {
      secHoriz = calcRCWallSection({
        label: "水平向受力/环向筋（每侧）",
        tMm: t, cMm: Math.max(num(p.cIn, 40), num(p.cOut, 40)) + 12,
        Md: mHorizD, Msvc: mHorizS, Nd: -Ntd * 0.5, Nsvc: -Ntk * 0.5, Vd: 0,
        cc: cc, rb: rb, wLim: wLim, alphaCr: Ntk > 0 ? 2.4 : 2.1,
        autoBar: true, satisfyCrack: true,
        minDia: 10, maxDia: 20, manD: 12, manS: 150
      });
    }
    var horizBar = secHoriz ? secHoriz.bar : pickDistBars(Math.max(0.0015 * 1000 * t, 0.15 * Math.max(secIn.bar.area, secOut.bar.area)), rb, 150);

    // 整体抗浮计算（地下水池：计入底板外挑脚趾上方覆土压重，不满足时支持自动伸长脚趾）
    var antiFloat = null;
    if (p.poolBuried) {
      var tM = t / 1000;
      var tBaseM = Math.max(0.25, num(p.poolBaseT, 400) / 1000);
      var hHead = Math.max(0, dSoil + H + tBaseM - dWater);
      if (hHead > 0.01) {
        var Lout = L + 2 * tM;
        var Bout = B + 2 * tM;
        var kufAllow = clamp(num(p.kufAllow, 1.05), 1.00, 1.35);
        var toeInput = clamp(num(p.poolToeExt, 0.30), 0.0, 5.0);
        var toeMax = Math.max(toeInput, 3.0);
        var hSoilToe = dSoil + H;
        var hDryToe = Math.min(dWater, hSoilToe);
        var hWetToe = Math.max(0, hSoilToe - dWater);
        var gSoilDry = clamp(num(p.gamma, 18.0), 12, 24);
        var gSoilSat = clamp(num(p.gammaSat, Math.max(gSoilDry, 19.5)), 14, 26);
        var pSoilToe = hDryToe * gSoilDry + hWetToe * gSoilSat; // 挑趾上方每平米总土重 kPa
        var Gwall = 25 * tM * H * 2 * (L + B + 2 * tM);

        function evalAntiFloat(aToe) {
          var Ainner = Lout * Bout;
          var Abase = (Lout + 2 * aToe) * (Bout + 2 * aToe);
          var Atoe = Math.max(0, Abase - Ainner);
          var Fbuoy = gammaW * hHead * Abase;
          var Gbase = 25 * tBaseM * Abase;
          var GsoilToe = pSoilToe * Atoe;
          var Gtot = Gwall + Gbase + GsoilToe;
          var Kuf = Gtot / Math.max(Fbuoy, 1e-6);
          return { aToe: aToe, Ainner: Ainner, Abase: Abase, Atoe: Atoe, Fbuoy: Fbuoy, Gbase: Gbase, GsoilToe: GsoilToe, Gtot: Gtot, Kuf: Kuf };
        }

        var rawAf = evalAntiFloat(toeInput);
        var usedAf = rawAf;
        var autoExtended = false;
        var reachedCap = false;
        if (rawAf.Kuf < kufAllow - 1e-6 && p.autoPoolToe !== false) {
          var foundAf = null;
          var stepStart = Math.ceil((toeInput + 1e-6) / 0.05) * 0.05;
          for (var aCand = stepStart; aCand <= toeMax + 1e-6; aCand += 0.05) {
            var aRound = Number(aCand.toFixed(2));
            var evAf = evalAntiFloat(aRound);
            if (evAf.Kuf >= kufAllow - 1e-6) { foundAf = evAf; break; }
          }
          if (foundAf) {
            usedAf = foundAf;
            autoExtended = true;
          } else {
            usedAf = evalAntiFloat(toeMax);
            autoExtended = toeMax > toeInput + 1e-4;
            reachedCap = usedAf.Kuf < kufAllow - 1e-6;
          }
        }

        // 反算刚好满足 Kuf = kufAllow 所需最小理论挑趾长度（仅用于提示参考）
        var qNetMargin = (25 * tBaseM + pSoilToe) - kufAllow * gammaW * hHead;
        var toeReq = 0;
        if (rawAf.Kuf < kufAllow - 1e-6 && qNetMargin > 0.1) {
          var dNeed = kufAllow * gammaW * hHead * rawAf.Ainner - (Gwall + 25 * tBaseM * rawAf.Ainner);
          var AtoeNeed = Math.max(0, dNeed / qNetMargin);
          // (Lout+2a)(Bout+2a) - Lout*Bout = AtoeNeed => 4a^2 + 2(Lout+Bout)a - AtoeNeed = 0
          var bQuad = 2 * (Lout + Bout);
          toeReq = (-bQuad + Math.sqrt(bQuad * bQuad + 16 * AtoeNeed)) / 8;
        }
        // 挑趾悬臂根部净弯矩参考（向下土重+板自重 - 向上水浮力）
        var qToeDownK = pSoilToe + 25 * tBaseM;
        var qToeUpK = gammaW * hHead;
        var qToeNetK = qToeDownK - qToeUpK;
        var mToeRefK = Math.abs(qToeNetK) * usedAf.aToe * usedAf.aToe * 0.5;

        antiFloat = {
          hHead: hHead, tBaseM: tBaseM, Lout: Lout, Bout: Bout,
          hSoilToe: hSoilToe, hDryToe: hDryToe, hWetToe: hWetToe, gSoilDry: gSoilDry, gSoilSat: gSoilSat,
          pSoilToe: pSoilToe, qNetMargin: qNetMargin,
          toeInput: toeInput, toeUsed: usedAf.aToe, toeReq: toeReq, toeMax: toeMax,
          autoPoolToe: p.autoPoolToe !== false, autoExtended: autoExtended, reachedCap: reachedCap,
          kufAllow: kufAllow, kufRaw: rawAf.Kuf,
          Ainner: usedAf.Ainner, Abase: usedAf.Abase, Atoe: usedAf.Atoe,
          Fbuoy: usedAf.Fbuoy, Gwall: Gwall, Gbase: usedAf.Gbase, GsoilToe: usedAf.GsoilToe, Gtot: usedAf.Gtot,
          Kuf: usedAf.Kuf, qToeNetK: qToeNetK, mToeRefK: mToeRefK,
          ok: usedAf.Kuf >= kufAllow - 1e-6
        };
      }
    }

    var checks = [
      { id: "in-M",      name: "内侧竖向配筋（池内侧）",   val: secIn.bar.text + " (" + fx(secIn.bar.area, 0) + ")",   lim: "≥" + fx(secIn.req.asNeed, 0) + " mm²/m", ratio: secIn.req.asNeed / Math.max(secIn.bar.area, 1), ok: secIn.rebarOk },
      { id: "out-M",     name: "外侧竖向配筋（池外侧）",   val: secOut.bar.text + " (" + fx(secOut.bar.area, 0) + ")", lim: "≥" + fx(secOut.req.asNeed, 0) + " mm²/m", ratio: secOut.req.asNeed / Math.max(secOut.bar.area, 1), ok: secOut.rebarOk },
      { id: "shear",     name: "斜截面受剪 V ≤ Vc",        val: fx(VdMax, 1) + " kN/m",                              lim: fx(secIn.shear.Vcap, 1) + " kN/m",        ratio: VdMax / Math.max(secIn.shear.Vcap, 1e-6), ok: secIn.shearOk },
      { id: "crack-in",  name: "内侧最大裂缝 wmax(GB50069)", val: fx(secIn.crack.wMax, 3) + " mm",                   lim: "≤" + fx(wLim, 2) + " mm",                ratio: secIn.crack.wMax / Math.max(wLim, 1e-6), ok: secIn.crackOk },
      { id: "crack-out", name: "外侧最大裂缝 wmax(GB50069)", val: fx(secOut.crack.wMax, 3) + " mm",                  lim: "≤" + fx(wLim, 2) + " mm",                ratio: secOut.crack.wMax / Math.max(wLim, 1e-6), ok: secOut.crackOk }
    ];
    if (secHoriz) {
      checks.push({ id: "horiz", name: "水平/环向裂缝与配筋", val: secHoriz.bar.text + " (" + fx(secHoriz.crack.wMax, 3) + "mm)", lim: "≤" + fx(wLim, 2) + " mm", ratio: Math.max(secHoriz.req.asNeed / Math.max(secHoriz.bar.area, 1), secHoriz.crack.wMax / wLim), ok: secHoriz.rebarOk && secHoriz.crackOk });
    }
    if (antiFloat) {
      checks.push({
        id: "float",
        name: "整体抗浮 Kuf" + (antiFloat.autoExtended ? " (自动伸趾)" : ""),
        val: fx(antiFloat.Kuf, 2) + " (趾" + fx(antiFloat.toeUsed, 2) + "m)",
        lim: "≥" + fx(antiFloat.kufAllow, 2) + " (GB50007)",
        ratio: antiFloat.kufAllow / Math.max(antiFloat.Kuf, 1e-4),
        ok: antiFloat.ok
      });
    }

    var failCount = checks.filter(function (ck) { return !ck.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!secIn.rebarOk || !secOut.rebarOk) { advices.push("池壁竖向受力筋不足或截面偏薄，请增加壁厚 t 或加大钢筋规格。"); }
    if (!secIn.crackOk || !secOut.crackOk) { advices.push("池壁裂缝超过防渗限值 " + fx(wLim, 2) + "mm，建议细筋密排或加大池壁厚度。"); }
    if (antiFloat && antiFloat.autoExtended && antiFloat.ok) {
      advices.push("原挑趾 " + fx(antiFloat.toeInput, 2) + "m 时抗浮 Kuf=" + fx(antiFloat.kufRaw, 2) + " < " + fx(antiFloat.kufAllow, 2) + "，已自动伸长脚趾至 " + fx(antiFloat.toeUsed, 2) + "m（Kuf=" + fx(antiFloat.Kuf, 2) + " 满足）。");
    } else if (antiFloat && !antiFloat.ok) {
      advices.push("空池抗浮安全系数 Kuf=" + fx(antiFloat.Kuf, 2) + " < " + fx(antiFloat.kufAllow, 2) + (antiFloat.reachedCap ? ("（脚趾伸长至上限 " + fx(antiFloat.toeMax, 2) + "m 仍不足，请加厚底板/覆土或设抗拔桩）") : "，请勾选「自动伸长」或增大挑趾长度 a。"));
    }
    if (advices.length === 0) { advices.push("水池池壁在满水、空池" + (p.poolBuried ? "及外土外水" : "") + "工况下均满足 GB 50069-2002 要求。"); }

    var profKeyZs = [0];
    prof.breakpoints.forEach(function (z) { if (z > 1e-4 && z < H - 1e-4) { profKeyZs.push(z); } });
    profKeyZs.push(H);
    var pressRows = profKeyZs.map(function (z) {
      var ev = prof.evalAt(z, z < H - 1e-4);
      var hwIn = Math.max(0, z - (H - hWIn));
      return {
        z: z, pInWaterK: gammaW * hwIn, pOutSoilK: ev.eSoil, pOutWaterK: ev.uWater, pOutSurfK: ev.eSurfG + ev.eSurfQ,
        pOutTotK: ev.eSoil + ev.uWater + ev.eSurfG + ev.eSurfQ
      };
    });

    return {
      memberType: "retaining", wallMode: "pool", params: p, cc: cc, rb: rb,
      geom: { H: H, t: t, L: L, B: B, lam: lam, hWIn: hWIn, dSoil: dSoil, dWater: dWater, topBC: topBC, botBC: botBC, isTwoWay: isTwoWay, poolBuried: !!p.poolBuried },
      earth: { kInfo: kInfo, mode: p.earthMode, waterSoilMode: p.waterSoilMode, twoWayCoeff: twoWayCoeff, pressRows: pressRows },
      loads: { gG: gG, gQ: gQ, gW: gW, psiSoil: psiSoil, psiW: psiW, psiQ: psiQ, Ntk: Ntk, Ntd: Ntd, useStdCrack: useStdCrack, mA_inD: mA_inD, mA_outD: mA_outD, mB_inD: mB_inD, mB_outD: mB_outD, mHorizD: mHorizD },
      solD: solA_D, solB: solB_D, solK: solA_K,
      secIn: secIn, secOut: secOut, secHoriz: secHoriz, horizBar: horizBar,
      shearCtrl: { Vd: VdMax, Vcap: secIn.shear.Vcap, betaH: secIn.shear.betaH, h0: secIn.shear.h0Beta, ok: secIn.shearOk },
      antiFloat: antiFloat,
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  function calcOrdinaryRetainingWall(p) {
    var cc = CONC[p.conc] || CONC.C30;
    var rb = REBAR[p.rebar] || REBAR.HRB400;
    var retType = p.retType === "gravity" ? "gravity" : "cantilever";
    var isGrav = retType === "gravity";
    var gMat = GRAVITY_MAT[p.gravityMat] || GRAVITY_MAT.C20;

    var H = clamp(num(p.H_wall, 4.0), 1.2, 12.0);
    var bTop = clamp(num(p.bTop, isGrav ? 500 : 250), isGrav ? 300 : 200, 1500) / 1000;
    var bBot = clamp(num(p.bBot, isGrav ? 1800 : 450), bTop, 6000) / 1000;
    var Ltoe = isGrav ? 0 : clamp(num(p.Ltoe, 0.70), 0.1, 4.0);
    var Lheel = isGrav ? 0 : clamp(num(p.Lheel, 1.75), 0.2, 6.0);
    var tBase = isGrav ? 0 : clamp(num(p.tBase, 450), 250, 1500) / 1000;
    var B = isGrav ? bBot : (Ltoe + bBot + Lheel);
    var Hstem = H - tBase;

    var gamma = clamp(num(p.gamma, 18.0), 12, 24);
    var phi = clamp(num(p.phi, 30), 10, 50);
    var cSoil = Math.max(0, num(p.cSoil, 0));
    var betaDeg = clamp(num(p.betaDeg, 0), 0, Math.min(25, phi - 2));
    var betaRad = betaDeg * Math.PI / 180;
    var deltaDeg = p.earthTheory === "coulomb" ? clamp(num(p.deltaDeg, phi * 0.5), 0, phi * 0.67) : 0;
    var qk = Math.max(0, num(p.qkSurf, 10.0));
    var mu = clamp(num(p.muBase, 0.40), 0.15, 0.85);
    var fa = Math.max(40, num(p.fa, 180));
    var KsAllow = clamp(num(p.KsAllow, 1.30), 1.0, 2.5);
    var KqAllow = clamp(num(p.KqAllow, 1.60), 1.1, 3.0);
    var gammaC = isGrav ? gMat.gamma : 25.0;

    // 墙背总填土计算高度（悬臂式计入墙踵上方土坡至墙踵后端的垂直总高）
    var hSlopeExtra = (betaDeg > 0 && !isGrav) ? (Lheel * Math.tan(betaRad)) : 0;
    var Hback = H + hSlopeExtra;

    var kInfo = calcEarthCoeff(p.earthTheory === "coulomb" ? "coulomb" : "rankine", phi, betaDeg, deltaDeg, false, 0, 90);
    var Ka = kInfo.K;
    var cRed = 2 * cSoil * Math.sqrt(Ka);
    var pTopSoil = Math.max(0, Ka * qk - cRed);
    var pBotSoil = Math.max(0, Ka * (gamma * Hback + qk) - cRed);
    // 简化按梯形（含零压力裂隙深度 z0c 截断）
    var zCrack = (cSoil > 0) ? clamp((cRed / Ka - qk) / gamma, 0, Hback) : 0;
    var Hactive = Math.max(0, Hback - zCrack);
    var EaSoil = 0.5 * (Ka * gamma * Hactive) * Hactive; // 三角形部分
    var zEaSoil = Hactive / 3;
    var EaQ = Ka * qk * (Hback - zCrack);                // 超载矩形部分
    var zEaQ = (Hback - zCrack) / 2;
    var EaTot = EaSoil + EaQ;
    var zEa = EaTot > 1e-6 ? ((EaSoil * zEaSoil + EaQ * zEaQ) / EaTot) : Hback / 3;
    var Eax = EaTot * Math.cos(deltaDeg * Math.PI / 180);
    var Eay = EaTot * Math.sin(deltaDeg * Math.PI / 180);

    // 墙前被动土压力（一般不计，勾选才计入且折减 0.5）
    var Kp = Math.pow(Math.tan(Math.PI / 4 + (phi * Math.PI / 180) / 2), 2);
    var hFront = Math.max(0, num(p.hFrontSoil, 0.5));
    var EpFull = 0.5 * Kp * gamma * hFront * hFront + 2 * cSoil * Math.sqrt(Kp) * hFront;
    var EpUsed = p.usePassive ? (0.5 * EpFull) : 0;

    // 各竖向自重分项及其对墙趾前缘 (x=0) 的力臂
    var vItems = [];
    if (isGrav) {
      // 垂直墙背(右侧) + 倾斜墙胸(左侧)，与示意简图一致，对墙趾 x=0 取矩
      var Wrect = gammaC * bTop * H;
      var xRect = bBot - bTop * 0.5;
      var Wtri = gammaC * 0.5 * (bBot - bTop) * H;
      var xTri = (bBot - bTop) * (2 / 3);
      vItems.push({ name: "墙身矩形段自重(背侧)", W: Wrect, x: xRect, M: Wrect * xRect });
      if (Wtri > 0) { vItems.push({ name: "墙身斜坡段自重(胸侧)", W: Wtri, x: xTri, M: Wtri * xTri }); }
    } else {
      var Ws1 = gammaC * bTop * Hstem;
      var xs1 = Ltoe + bTop * 0.5;
      var Ws2 = gammaC * 0.5 * (bBot - bTop) * Hstem;
      var xs2 = Ltoe + bTop + (bBot - bTop) / 3;
      var Wbase = gammaC * B * tBase;
      var xbase = B * 0.5;
      var WsoilH = gamma * Lheel * Hstem;
      var xsoilH = Ltoe + bBot + Lheel * 0.5;
      var Wslope = 0.5 * gamma * Lheel * hSlopeExtra;
      var xslope = Ltoe + bBot + Lheel * 2 / 3;
      var Wq = qk * Lheel;
      var xq = Ltoe + bBot + Lheel * 0.5;
      vItems.push({ name: "立板矩形段自重", W: Ws1, x: xs1, M: Ws1 * xs1 });
      if (Ws2 > 0) { vItems.push({ name: "立板放坡段自重", W: Ws2, x: xs2, M: Ws2 * xs2 }); }
      vItems.push({ name: "基础底板自重", W: Wbase, x: xbase, M: Wbase * xbase });
      vItems.push({ name: "墙踵上方填土重", W: WsoilH, x: xsoilH, M: WsoilH * xsoilH });
      if (Wslope > 0) { vItems.push({ name: "放坡三角土重", W: Wslope, x: xslope, M: Wslope * xslope }); }
      if (Wq > 0) { vItems.push({ name: "墙踵地面超载", W: Wq, x: xq, M: Wq * xq }); }
    }
    if (Eay > 1e-3) {
      vItems.push({ name: "土压力竖向分量 Eay", W: Eay, x: B, M: Eay * B });
    }
    var sumV = vItems.reduce(function (s, it) { return s + it.W; }, 0);
    var sumMR = vItems.reduce(function (s, it) { return s + it.M; }, 0);
    var sumMO = Eax * zEa;
    var sumH = Eax;

    var Ks = (mu * sumV + EpUsed) / Math.max(sumH, 1e-6);
    var Kq = sumMR / Math.max(sumMO, 1e-6);
    var xRes = (sumMR - sumMO) / Math.max(sumV, 1e-6);
    var eBase = B * 0.5 - xRes;
    var eLim = B / 6;
    var uplifted = eBase > eLim;
    var pMax, pMin, pAvg = sumV / B;
    if (Math.abs(eBase) <= eLim) {
      pMax = (sumV / B) * (1 + 6 * eBase / B);
      pMin = (sumV / B) * (1 - 6 * eBase / B);
    } else if (eBase > 0) {
      var x0 = Math.max(0.05, 3 * (B * 0.5 - eBase));
      pMax = 2 * sumV / x0;
      pMin = 0;
    } else {
      pMax = (sumV / B) * (1 + 6 * Math.abs(eBase) / B);
      pMin = 0;
    }
    var ksOk = Ks >= KsAllow - 1e-6;
    var kqOk = Kq >= KqAllow - 1e-6;
    var eccOk = Math.abs(eBase) <= eLim + 1e-4;
    var pMaxOk = pMax <= 1.2 * fa + 1e-4;
    var pAvgOk = pAvg <= fa + 1e-4;

    // 构件截面验算
    var gG = num(p.gammaG, 1.30), gQ = num(p.gammaQ, 1.50);
    var secStem = null, secToe = null, secHeel = null, gravStress = null;
    if (!isGrav) {
      // 立板根部（z = Hstem）
      var eS1 = 0.5 * Ka * gamma * Hstem * Hstem;
      var eQ1 = Ka * qk * Hstem;
      var VkStem = eS1 + eQ1;
      var MkStem = eS1 * (Hstem / 3) + eQ1 * (Hstem / 2);
      var MqStem = eS1 * (Hstem / 3) + num(p.psiQ, 0.5) * eQ1 * (Hstem / 2);
      var VdStem = gG * eS1 + gQ * eQ1;
      var MdStem = gG * eS1 * (Hstem / 3) + gQ * eQ1 * (Hstem / 2);
      secStem = calcRCWallSection({
        label: "立板根部（墙背/土侧受拉）",
        tMm: bBot * 1000, cMm: num(p.cOut, 40),
        Md: MdStem, Msvc: p.crackCombo === "std" ? MkStem : MqStem, Nd: 0, Nsvc: 0, Vd: VdStem,
        cc: cc, rb: rb, wLim: num(p.wLim, 0.25), alphaCr: 1.9,
        autoBar: true, satisfyCrack: true, minDia: p.minDia, maxDia: p.maxDia
      });

      // 墙趾板根部（底板净反力上压 → 底面受拉，扣自重）
      var pAtToeRoot = pMax - (pMax - pMin) * (Ltoe / B);
      var pToeNetAvg = Math.max(0, 0.5 * (pMax + pAtToeRoot) - gammaC * tBase);
      var MkToe = pToeNetAvg * Ltoe * Ltoe * 0.5;
      var VkToe = pToeNetAvg * Ltoe;
      secToe = calcRCWallSection({
        label: "墙趾板根部（底面受拉）",
        tMm: tBase * 1000, cMm: 40,
        Md: gG * MkToe, Msvc: MkToe, Nd: 0, Nsvc: 0, Vd: gG * VkToe,
        cc: cc, rb: rb, wLim: 0.30, alphaCr: 1.9, isSlabOnGrade: true,
        autoBar: true, satisfyCrack: false, minDia: 12, maxDia: 25
      });

      // 墙踵板根部（填土+超载+自重向下，扣地基反力向上 → 顶面受拉）
      var pAtHeelRoot = pMin + (pMax - pMin) * (Lheel / B);
      var qDownHeelK = gamma * (Hstem + hSlopeExtra * 0.5) + gammaC * tBase + qk;
      var qNetHeelK = Math.max(0, qDownHeelK - 0.5 * (pMin + pAtHeelRoot));
      var MkHeel = qNetHeelK * Lheel * Lheel * 0.5;
      var VkHeel = qNetHeelK * Lheel;
      secHeel = calcRCWallSection({
        label: "墙踵板根部（顶面受拉）",
        tMm: tBase * 1000, cMm: 40,
        Md: gG * MkHeel, Msvc: MkHeel, Nd: 0, Nsvc: 0, Vd: gG * VkHeel,
        cc: cc, rb: rb, wLim: 0.30, alphaCr: 1.9, isSlabOnGrade: true,
        autoBar: true, satisfyCrack: false, minDia: 12, maxDia: 25
      });
    } else {
      var sigC = pMax / 1000; // MPa
      var sigT = Math.max(0, -(sumV / B) * (1 - 6 * eBase / B) / 1000);
      gravStress = { mat: gMat, sigC: sigC, sigT: sigT, cOk: sigC <= gMat.fc + 1e-4, tOk: sigT <= gMat.ft + 1e-4 };
    }

    var checks = [
      { id: "ks",    name: "抗滑移稳定 Ks",       val: fx(Ks, 2),          lim: "≥" + fx(KsAllow, 2),        ratio: KsAllow / Math.max(Ks, 1e-4), ok: ksOk },
      { id: "kq",    name: "抗倾覆稳定 Kq",       val: fx(Kq, 2),          lim: "≥" + fx(KqAllow, 2),        ratio: KqAllow / Math.max(Kq, 1e-4), ok: kqOk },
      { id: "ecc",   name: "基底偏心距 |e| ≤ B/6", val: fx(Math.abs(eBase), 3) + " m", lim: "≤" + fx(eLim, 3) + " m", ratio: Math.abs(eBase) / Math.max(eLim, 1e-4), ok: eccOk },
      { id: "pmax",  name: "基底最大压应力 pmax", val: fx(pMax, 1) + " kPa", lim: "≤" + fx(1.2 * fa, 0) + " kPa (1.2fa)", ratio: pMax / (1.2 * fa), ok: pMaxOk },
      { id: "pavg",  name: "基底平均压应力 pavg", val: fx(pAvg, 1) + " kPa", lim: "≤" + fx(fa, 0) + " kPa (fa)", ratio: pAvg / fa, ok: pAvgOk }
    ];
    if (!isGrav) {
      checks.push({ id: "stem",  name: "立板根部配筋/抗裂", val: secStem.bar.text + " (" + fx(secStem.crack.wMax, 3) + "mm)", lim: "≥" + fx(secStem.req.asNeed, 0) + "mm² · w≤" + fx(secStem.crack.allow, 2), ratio: Math.max(secStem.req.asNeed / secStem.bar.area, secStem.crack.wMax / secStem.crack.allow), ok: secStem.rebarOk && secStem.crackOk && secStem.shearOk });
      checks.push({ id: "base",  name: "趾/踵底板配筋/受剪", val: "趾" + secToe.bar.text + " / 踵" + secHeel.bar.text, lim: "配筋与受剪均满足", ratio: Math.max(secToe.Vd / secToe.shear.Vcap, secHeel.Vd / secHeel.shear.Vcap), ok: secToe.rebarOk && secToe.shearOk && secHeel.rebarOk && secHeel.shearOk });
    } else {
      checks.push({ id: "grav",  name: "重力式基底压/拉应力", val: "σc=" + fx(gravStress.sigC, 2) + " / σt=" + fx(gravStress.sigT, 2) + " MPa", lim: "fc=" + gMat.fc + " / ft=" + gMat.ft + " MPa", ratio: Math.max(gravStress.sigC / gMat.fc, gravStress.sigT / Math.max(gMat.ft, 1e-4)), ok: gravStress.cOk && gravStress.tOk });
    }

    var failCount = checks.filter(function (ck) { return !ck.ok; }).length;
    var ok = failCount === 0;
    var advices = [];
    if (!ksOk) { advices.push("抗滑移不足（Ks=" + fx(Ks, 2) + " < " + fx(KsAllow, 2) + "），建议加长底板/增大自重、设置基底抗滑凸榫或提高墙底摩擦处理。"); }
    if (!kqOk) { advices.push("抗倾覆不足（Kq=" + fx(Kq, 2) + " < " + fx(KqAllow, 2) + "），建议加大墙趾外挑或墙踵长度。"); }
    if (!eccOk) { advices.push("基底偏心距超限（e=" + fx(eBase, 3) + "m > B/6=" + fx(eLim, 3) + "m），建议调整墙趾/墙踵比例或加宽底板 B。"); }
    if (!pMaxOk || !pAvgOk) { advices.push("地基承载力不满足，建议加宽底板或进行地基处理。"); }
    if (!isGrav && (!secStem.crackOk || !secStem.rebarOk || !secStem.shearOk)) { advices.push("悬臂立板截面不满足承载力/抗剪/抗裂要求，建议加厚墙底截面或调大配筋。"); }
    if (advices.length === 0) { advices.push((isGrav ? "重力式" : "悬臂式") + "挡土墙抗滑移、抗倾覆、偏心距、地基承载力与墙身截面验算均满足 GB 50007 / GB 50330 要求。"); }

    return {
      memberType: "retaining", wallMode: "retaining", retType: retType, params: p, cc: cc, rb: rb, gMat: gMat,
      geom: { H: H, Hstem: Hstem, Hback: Hback, bTop: bTop, bBot: bBot, Ltoe: Ltoe, Lheel: Lheel, tBase: tBase, B: B, betaDeg: betaDeg, deltaDeg: deltaDeg, hSlopeExtra: hSlopeExtra },
      earth: { kInfo: kInfo, Ka: Ka, Kp: Kp, cRed: cRed, zCrack: zCrack, pTopSoil: pTopSoil, pBotSoil: pBotSoil, EaSoil: EaSoil, zEaSoil: zEaSoil, EaQ: EaQ, zEaQ: zEaQ, EaTot: EaTot, zEa: zEa, Eax: Eax, Eay: Eay, EpUsed: EpUsed, EpFull: EpFull, hFront: hFront },
      stability: { vItems: vItems, sumV: sumV, sumMR: sumMR, sumMO: sumMO, sumH: sumH, Ks: Ks, KsAllow: KsAllow, ksOk: ksOk, Kq: Kq, KqAllow: KqAllow, kqOk: kqOk, xRes: xRes, eBase: eBase, eLim: eLim, eccOk: eccOk, uplifted: uplifted, pMax: pMax, pMin: pMin, pAvg: pAvg, fa: fa, mu: mu, pMaxOk: pMaxOk, pAvgOk: pAvgOk },
      secStem: secStem, secToe: secToe, secHeel: secHeel, gravStress: gravStress,
      checks: checks, failCount: failCount, ok: ok, advices: advices
    };
  }

  function calcRetainingWall(raw) {
    var p = Object.assign(defaultRetainingWallParams(raw && raw.codeConc), raw || {});
    if (p.wallMode === "pool") { return calcPoolWall(p); }
    if (p.wallMode === "retaining") { return calcOrdinaryRetainingWall(p); }
    return calcBasementWall(p);
  }

  /* ==================== 9. 双视图 SVG 示意图（受力/弯矩图 + 配筋剖面详图） ==================== */

  function renderRetainingWallSVG(res, pal, viewMode) {
    var isLight = pal.bg === "#f7f9fe";
    var concF = pal.concFill || "#333b54", concS = pal.concStroke || "#9aa8cf";
    var rebarC = pal.rebarMain || "#f87171", compC = pal.rebarComp || "#34d399";
    var loadC = pal.load || "#fb923c", waterC = isLight ? "#0284c7" : "#38bdf8";

    var W1 = 420, H1 = 266;
    var W2 = 300, H2 = 266;
    var left = '<svg class="tbx-svg" viewBox="0 0 ' + W1 + ' ' + H1 + '" xmlns="http://www.w3.org/2000/svg">';
    left += '<rect width="' + W1 + '" height="' + H1 + '" fill="' + pal.bg + '"/>';
    var right = '<svg class="tbx-svg" viewBox="0 0 ' + W2 + ' ' + H2 + '" xmlns="http://www.w3.org/2000/svg">';
    right += '<rect width="' + W2 + '" height="' + H2 + '" fill="' + pal.bg + '"/>';

    if (res.wallMode === "basement" || res.wallMode === "pool") {
      var isPool = res.wallMode === "pool";
      var g = res.geom;
      var Htot = isPool ? g.H : g.Htot;
      var yTop = 44, yBot = 222, drawH = yBot - yTop;
      var mapY = function (z) { return yTop + (z / Math.max(Htot, 0.5)) * drawH; };
      var xWall = 165;

      left += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">' +
        (isPool ? ("水池池壁 (H=" + fx(Htot, 2) + "m · t=" + g.t + "mm)") : (g.nStories + "层地下室挡墙 (总高" + fx(Htot, 2) + "m)")) + ' 荷载与弯矩简图</text>';

      // 墙体 + 支座
      var t1px = isPool ? Math.max(12, Math.min(20, g.t / 28)) : Math.max(12, Math.min(20, g.t1 / 28));
      left += '<rect x="' + (xWall - t1px / 2) + '" y="' + yTop + '" width="' + t1px + '" height="' + drawH + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.3"/>';
      if (!isPool && g.nStories === 2) {
        var yMid = mapY(g.H1);
        left += '<line x1="' + (xWall - 18) + '" y1="' + yMid + '" x2="' + (xWall + 40) + '" y2="' + yMid + '" stroke="' + concS + '" stroke-width="3"/>';
        left += '<text x="' + (xWall + 44) + '" y="' + (yMid + 4) + '" fill="' + pal.dim + '" font-size="10">中楼板</text>';
      }
      // 顶支座示意
      if (g.topBC === "fixed") {
        left += '<line x1="' + (xWall - 16) + '" y1="' + yTop + '" x2="' + (xWall + 24) + '" y2="' + yTop + '" stroke="' + pal.text + '" stroke-width="3"/>';
      } else if (g.topBC === "pin") {
        left += '<polygon points="' + (xWall + t1px / 2) + ',' + yTop + ' ' + (xWall + t1px / 2 + 11) + ',' + (yTop - 5) + ' ' + (xWall + t1px / 2 + 11) + ',' + (yTop + 5) + '" fill="none" stroke="' + pal.text + '" stroke-width="1.3"/>';
      }
      // 底支座示意（地下水池同时画出外挑抗浮脚趾及上方覆土示意）
      if (isPool && res.antiFloat && res.antiFloat.toeUsed > 0.01) {
        var toePx = clamp(res.antiFloat.toeUsed * 30, 14, 62);
        left += '<rect x="' + (xWall - t1px / 2 - toePx).toFixed(1) + '" y="' + yBot + '" width="' + (toePx + t1px + 30).toFixed(1) + '" height="10" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.2"/>';
        left += '<rect x="' + (xWall - t1px / 2 - toePx).toFixed(1) + '" y="' + (yTop + 2) + '" width="' + toePx.toFixed(1) + '" height="' + (drawH - 2) + '" fill="' + loadC + '" fill-opacity="0.10" stroke="' + loadC + '" stroke-width="0.6" stroke-dasharray="3,2"/>';
        left += '<text x="' + (xWall - t1px / 2 - toePx * 0.5).toFixed(1) + '" y="' + (yBot + 22) + '" text-anchor="middle" fill="' + compC + '" font-size="10" font-weight="700">趾a=' + fx(res.antiFloat.toeUsed, 2) + 'm</text>';
      } else if (g.botBC === "fixed") {
        left += '<rect x="' + (xWall - 26) + '" y="' + yBot + '" width="56" height="9" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.2"/>';
      } else {
        left += '<polygon points="' + (xWall + t1px / 2) + ',' + yBot + ' ' + (xWall + t1px / 2 + 11) + ',' + (yBot - 5) + ' ' + (xWall + t1px / 2 + 11) + ',' + (yBot + 5) + '" fill="none" stroke="' + pal.text + '" stroke-width="1.3"/>';
      }

      // 左侧土/水压力分布图
      var solP = res.solD;
      var maxQ = 1;
      solP.pts.forEach(function (pt) { if (Math.abs(pt.q) > maxQ) { maxQ = Math.abs(pt.q); } });
      var qScale = 90 / maxQ;
      var qPath = ['M' + (xWall - t1px / 2).toFixed(1) + ',' + yTop];
      solP.pts.forEach(function (pt) {
        var qMag = Math.abs(pt.q);
        qPath.push('L' + (xWall - t1px / 2 - qMag * qScale).toFixed(1) + ',' + mapY(pt.z).toFixed(1));
      });
      qPath.push('L' + (xWall - t1px / 2).toFixed(1) + ',' + yBot + ' Z');
      left += '<path d="' + qPath.join(" ") + '" fill="' + (isPool ? waterC : loadC) + '" fill-opacity="0.22" stroke="' + (isPool ? waterC : loadC) + '" stroke-width="1.4"/>';
      // 压力箭头
      for (var ai = 1; ai <= 5; ai++) {
        var zA = Htot * ai / 5.2;
        var yA = mapY(zA);
        var ptA = solP.pts.find(function (pt) { return pt.z >= zA; }) || solP.pts[solP.pts.length - 1];
        var lenA = Math.abs(ptA.q) * qScale;
        if (lenA > 8) {
          var xS = xWall - t1px / 2 - lenA, xE = xWall - t1px / 2 - 2;
          left += '<line x1="' + xS.toFixed(1) + '" y1="' + yA.toFixed(1) + '" x2="' + xE.toFixed(1) + '" y2="' + yA.toFixed(1) + '" stroke="' + (isPool ? waterC : loadC) + '" stroke-width="1"/>';
        }
      }
      left += '<text x="58" y="' + (yBot + (isPool && res.antiFloat && res.antiFloat.toeUsed > 0.01 ? 37 : 22)) + '" text-anchor="middle" fill="' + (isPool ? waterC : loadC) + '" font-size="10" font-weight="600">' + (isPool ? ("满水设计压 " + fx(maxQ, 1) + "kPa") : ("最大设计侧压 " + fx(maxQ, 1) + "kPa")) + '</text>';

      // 水位标记线
      if (!isPool && g.dWater - g.dSoil < Htot) {
        var yW = mapY(Math.max(0, g.dWater - g.dSoil));
        left += '<line x1="18" y1="' + yW.toFixed(1) + '" x2="' + (xWall - t1px / 2) + '" y2="' + yW.toFixed(1) + '" stroke="' + waterC + '" stroke-width="1.2" stroke-dasharray="4,3"/>';
        left += '<text x="20" y="' + (yW - 4).toFixed(1) + '" fill="' + waterC + '" font-size="10" font-weight="700">▽水位 ' + fx(g.dWater, 1) + 'm</text>';
      }

      // 右侧弯矩包络图
      var mX0 = 308;
      var maxM = 1;
      solP.pts.forEach(function (pt) { if (Math.abs(pt.M) > maxM) { maxM = Math.abs(pt.M); } });
      var mScale = 72 / maxM;
      left += '<line x1="' + mX0 + '" y1="' + yTop + '" x2="' + mX0 + '" y2="' + yBot + '" stroke="' + pal.grid + '" stroke-width="1"/>';
      var mPath = ['M' + mX0 + ',' + yTop];
      solP.pts.forEach(function (pt) {
        mPath.push('L' + (mX0 + pt.M * mScale).toFixed(1) + ',' + mapY(pt.z).toFixed(1));
      });
      mPath.push('L' + mX0 + ',' + yBot + ' Z');
      left += '<path d="' + mPath.join(" ") + '" fill="' + pal.momentFill + '" stroke="' + pal.accent + '" stroke-width="1.6"/>';
      left += '<text x="' + mX0 + '" y="34" text-anchor="middle" fill="' + pal.accent + '" font-size="10" font-weight="700">弯矩图 Md (kN·m/m)</text>';
      left += '<text x="' + mX0 + '" y="' + (yBot + 22) + '" text-anchor="middle" fill="' + pal.accent + '" font-size="10" font-weight="600">外Md=' + fx(isPool ? res.secOut.Md : res.secOut.Md, 1) + ' · 内Md=' + fx(res.secIn.Md, 1) + '</text>';
      left += '<text x="' + (W1 * 0.5) + '" y="256" text-anchor="middle" fill="' + pal.dim + '" font-size="10">' + (isPool ? ("满水/空池双向包络 · Vmax=" + fx(res.shearCtrl.Vd, 1) + " kN/m") : ("Vmax=" + fx(res.shearCtrl.Vd, 1) + " kN/m · f=" + fx(res.deflRef.val, 1) + "mm · " + (res.earth.waterSoilMode === "separate" ? "水土分算" : "水土合算"))) + '</text>';

      // 右图：截面配筋详图（1m宽水平切片 / 竖向配筋剖面）
      var tShow = isPool ? g.t : g.tOut;
      right += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">墙体配筋剖面 (t=' + tShow + 'mm · ' + esc(res.params.conc) + '/' + esc(res.params.rebar) + ')</text>';
      var wx = 104, ww = 88, wy = 48, wh = 160;
      right += '<rect x="' + wx + '" y="' + wy + '" width="' + ww + '" height="' + wh + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      // 迎水/外侧主筋（红）
      right += '<line x1="' + (wx + 12) + '" y1="' + (wy + 8) + '" x2="' + (wx + 12) + '" y2="' + (wy + wh - 8) + '" stroke="' + rebarC + '" stroke-width="2.6"/>';
      // 背水/内侧主筋（绿）
      right += '<line x1="' + (wx + ww - 12) + '" y1="' + (wy + 8) + '" x2="' + (wx + ww - 12) + '" y2="' + (wy + wh - 8) + '" stroke="' + compC + '" stroke-width="2.6"/>';
      // 水平分布筋圆点
      for (var ri = 0; ri < 7; ri++) {
        var ry = wy + 20 + ri * 20;
        right += '<circle cx="' + (wx + 18) + '" cy="' + ry + '" r="2.2" fill="' + pal.accent + '"/>';
        right += '<circle cx="' + (wx + ww - 18) + '" cy="' + ry + '" r="2.2" fill="' + pal.accent + '"/>';
      }
      right += '<text x="' + (wx - 8) + '" y="94" text-anchor="end" fill="' + rebarC + '" font-size="10" font-weight="700">外侧(迎水)</text>';
      right += '<text x="' + (wx - 8) + '" y="109" text-anchor="end" fill="' + rebarC + '" font-size="10" font-weight="700">' + esc(res.secOut.bar.text) + '</text>';
      right += '<text x="' + (wx - 8) + '" y="124" text-anchor="end" fill="' + pal.dim + '" font-size="10">w=' + fx(res.secOut.crack.wMax, 3) + '</text>';
      right += '<text x="' + (wx + ww + 8) + '" y="94" text-anchor="start" fill="' + compC + '" font-size="10" font-weight="700">内侧(背水)</text>';
      right += '<text x="' + (wx + ww + 8) + '" y="109" text-anchor="start" fill="' + compC + '" font-size="10" font-weight="700">' + esc(res.secIn.bar.text) + '</text>';
      right += '<text x="' + (wx + ww + 8) + '" y="124" text-anchor="start" fill="' + pal.dim + '" font-size="10">w=' + fx(res.secIn.crack.wMax, 3) + '</text>';
      right += '<text x="' + (W2 * 0.5) + '" y="232" text-anchor="middle" fill="' + pal.text + '" font-size="10" font-weight="600">水平分布筋(双侧): ' + esc(res.horizBar.text) + '</text>';
      right += '<text x="' + (W2 * 0.5) + '" y="250" text-anchor="middle" fill="' + pal.dim + '" font-size="10">保护层 c外=' + res.secOut.c + ' / c内=' + res.secIn.c + 'mm · ' + esc(res.params.waterGrade) + '抗渗</text>';
    } else {
      // 普通挡土墙（悬臂式 / 重力式）
      var gr = res.geom, st = res.stability, ea = res.earth;
      var isGrav = res.retType === "gravity";
      left += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">' + (isGrav ? "重力式挡土墙" : "悬臂式挡土墙") + ' (H=' + fx(gr.H, 2) + 'm · B=' + fx(gr.B, 2) + 'm) 受力与基底反力</text>';

      var sc = Math.min(130 / Math.max(gr.H, 1.5), 145 / Math.max(gr.B, 1.2));
      var x0 = 112, yBase = 186;
      var wB = gr.B * sc, hT = gr.H * sc;
      // 填土示意
      left += '<rect x="' + (x0 + (isGrav ? gr.bTop * sc : (gr.Ltoe + gr.bBot) * sc)) + '" y="' + (yBase - hT) + '" width="' + (W1 - (x0 + gr.B * sc) + 12) + '" height="' + (hT - gr.tBase * sc) + '" fill="' + loadC + '" fill-opacity="0.14"/>';
      // 墙体多边形
      if (isGrav) {
        var ptsG = [
          [x0, yBase], [x0 + gr.bBot * sc, yBase], [x0 + gr.bBot * sc, yBase - hT], [x0 + (gr.bBot - gr.bTop) * sc, yBase - hT]
        ];
        left += '<polygon points="' + ptsG.map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ") + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      } else {
        var lt = gr.Ltoe * sc, bb = gr.bBot * sc, bt = gr.bTop * sc, tb = gr.tBase * sc;
        var ptsC = [
          [x0, yBase], [x0 + wB, yBase], [x0 + wB, yBase - tb],
          [x0 + lt + bb, yBase - tb], [x0 + lt + bb, yBase - hT], [x0 + lt + bb - bt, yBase - hT],
          [x0 + lt, yBase - tb], [x0, yBase - tb]
        ];
        left += '<polygon points="' + ptsC.map(function (q) { return q[0].toFixed(1) + "," + q[1].toFixed(1); }).join(" ") + '" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.5"/>';
      }
      // 土压力合力箭头
      var yEa = yBase - ea.zEa * sc;
      left += '<line x1="' + (x0 + wB + 58) + '" y1="' + yEa.toFixed(1) + '" x2="' + (x0 + wB + 3) + '" y2="' + yEa.toFixed(1) + '" stroke="' + loadC + '" stroke-width="2.2"/>';
      left += '<polygon points="' + (x0 + wB + 2) + ',' + yEa.toFixed(1) + ' ' + (x0 + wB + 11) + ',' + (yEa - 4).toFixed(1) + ' ' + (x0 + wB + 11) + ',' + (yEa + 4).toFixed(1) + '" fill="' + loadC + '"/>';
      left += '<text x="' + (x0 + wB + 10) + '" y="' + (yEa - 7).toFixed(1) + '" fill="' + loadC + '" font-size="10" font-weight="700">Ea=' + fx(ea.EaTot, 1) + 'kN/m</text>';

      // 基底压力分布图
      var pSc = 36 / Math.max(st.pMax, 1);
      var yP1 = yBase + st.pMax * pSc, yP2 = yBase + st.pMin * pSc;
      left += '<polygon points="' + x0 + ',' + yBase + ' ' + (x0 + wB).toFixed(1) + ',' + yBase + ' ' + (x0 + wB).toFixed(1) + ',' + yP2.toFixed(1) + ' ' + x0 + ',' + yP1.toFixed(1) + '" fill="' + pal.momentFill + '" stroke="' + pal.accent + '" stroke-width="1.4"/>';
      left += '<text x="' + x0 + '" y="' + (yP1 + 12).toFixed(1) + '" text-anchor="middle" fill="' + pal.accent + '" font-size="10" font-weight="600">' + fx(st.pMax, 0) + 'kPa</text>';
      left += '<text x="' + (x0 + wB).toFixed(1) + '" y="' + (yP2 + 12).toFixed(1) + '" text-anchor="middle" fill="' + pal.accent + '" font-size="10">' + fx(st.pMin, 0) + '</text>';
      left += '<text x="' + (W1 * 0.5) + '" y="256" text-anchor="middle" fill="' + pal.dim + '" font-size="10">Ks=' + fx(st.Ks, 2) + ' (≥' + fx(st.KsAllow, 2) + ') · Kq=' + fx(st.Kq, 2) + ' (≥' + fx(st.KqAllow, 2) + ') · e=' + fx(st.eBase, 3) + 'm</text>';

      // 右图：配筋或材料应力摘要图
      right += '<text x="10" y="17" fill="' + pal.dim + '" font-size="11" font-weight="700">' + (isGrav ? "重力式挡墙材料应力" : "悬臂式三截面配筋示意") + '</text>';
      if (isGrav) {
        right += '<text x="' + (W2 * 0.5) + '" y="88" text-anchor="middle" fill="' + pal.text + '" font-size="12" font-weight="700">' + esc(res.gMat.label) + '</text>';
        right += '<text x="' + (W2 * 0.5) + '" y="122" text-anchor="middle" fill="' + pal.accent + '" font-size="11">最大压应力 σc = ' + fx(res.gravStress.sigC, 2) + ' MPa (fc=' + res.gMat.fc + ')</text>';
        right += '<text x="' + (W2 * 0.5) + '" y="150" text-anchor="middle" fill="' + rebarC + '" font-size="11">最大拉应力 σt = ' + fx(res.gravStress.sigT, 2) + ' MPa (ft=' + res.gMat.ft + ')</text>';
        right += '<text x="' + (W2 * 0.5) + '" y="190" text-anchor="middle" fill="' + pal.dim + '" font-size="10">地基 fa=' + fx(st.fa, 0) + ' kPa · μ=' + fx(st.mu, 2) + '</text>';
        right += '<text x="' + (W2 * 0.5) + '" y="212" text-anchor="middle" fill="' + pal.dim + '" font-size="10">土压力系数 Ka=' + fx(ea.Ka, 3) + '</text>';
      } else {
        right += '<rect x="115" y="48" width="44" height="122" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.3"/>';
        right += '<rect x="52" y="170" width="198" height="28" fill="' + concF + '" stroke="' + concS + '" stroke-width="1.3"/>';
        right += '<line x1="152" y1="54" x2="152" y2="190" stroke="' + rebarC + '" stroke-width="2.6"/>';
        right += '<line x1="58" y1="191" x2="144" y2="191" stroke="' + compC + '" stroke-width="2.5"/>';
        right += '<line x1="144" y1="176" x2="244" y2="176" stroke="' + pal.accent + '" stroke-width="2.5"/>';
        right += '<text x="164" y="102" fill="' + rebarC + '" font-size="10" font-weight="700">立板 ' + esc(res.secStem.bar.text) + '</text>';
        right += '<text x="164" y="117" fill="' + pal.dim + '" font-size="10">w=' + fx(res.secStem.crack.wMax, 3) + 'mm</text>';
        right += '<text x="98" y="216" text-anchor="middle" fill="' + compC + '" font-size="10" font-weight="700">趾 ' + esc(res.secToe.bar.text) + '</text>';
        right += '<text x="200" y="164" text-anchor="middle" fill="' + pal.accent + '" font-size="10" font-weight="700">踵 ' + esc(res.secHeel.bar.text) + '</text>';
        right += '<text x="' + (W2 * 0.5) + '" y="246" text-anchor="middle" fill="' + pal.dim + '" font-size="10">底板厚 ' + fx(gr.tBase * 1000, 0) + 'mm · ' + esc(res.params.conc) + '/' + esc(res.params.rebar) + '</text>';
      }
    }
    left += '</svg>';
    right += '</svg>';

    if (viewMode === "elev") { return '<div class="tbx-svg-grid single">' + left + '</div>'; }
    if (viewMode === "sec") { return '<div class="tbx-svg-grid single">' + right + '</div>'; }
    return '<div class="tbx-svg-grid">' + left + right + '</div>';
  }

  /* ==================== 10. KPI 条渲染 ==================== */

  function renderRetainingWallKpi(r) {
    if (r.wallMode === "basement") {
      return [
        { sec: "sec-rebar", label: "外侧主筋(迎水面)", val: r.secOut.bar.text, sub: "Md=" + fx(r.secOut.Md, 1) + " · 算" + fx(r.secOut.req.asNeed, 0) + "mm²", ok: r.secOut.rebarOk },
        { sec: "sec-rebar", label: "内侧主筋(背水面)", val: r.secIn.bar.text,  sub: "Md=" + fx(r.secIn.Md, 1) + " · 算" + fx(r.secIn.req.asNeed, 0) + "mm²", ok: r.secIn.rebarOk },
        { sec: "sec-shear", label: "斜截面受剪 V",     val: fx(r.shearCtrl.Vd, 1) + " kN/m", sub: "限值 Vc=" + fx(r.shearCtrl.Vcap, 1) + " kN/m", ok: r.shearCtrl.ok },
        { sec: "sec-crack", label: "迎水面裂缝 w外",   val: fx(r.secOut.crack.wMax, 3) + " mm", sub: "限值 " + fx(r.secOut.crack.allow, 2) + "mm", ok: r.secOut.crackOk },
        { sec: "sec-crack", label: "背水面裂缝 w内",   val: fx(r.secIn.crack.wMax, 3) + " mm",  sub: "限值 " + fx(r.secIn.crack.allow, 2) + "mm", ok: r.secIn.crackOk }
      ];
    }
    if (r.wallMode === "pool") {
      return [
        { sec: "sec-rebar", label: "池内侧竖向筋",     val: r.secIn.bar.text,  sub: "Md=" + fx(r.secIn.Md, 1) + " kN·m/m", ok: r.secIn.rebarOk },
        { sec: "sec-rebar", label: "池外侧竖向筋",     val: r.secOut.bar.text, sub: "Md=" + fx(r.secOut.Md, 1) + " kN·m/m", ok: r.secOut.rebarOk },
        { sec: "sec-shear", label: "斜截面受剪 V",     val: fx(r.shearCtrl.Vd, 1) + " kN/m", sub: "Vc=" + fx(r.shearCtrl.Vcap, 1) + " kN/m", ok: r.shearCtrl.ok },
        { sec: "sec-crack", label: "裂缝控制(GB50069)", val: fx(Math.max(r.secIn.crack.wMax, r.secOut.crack.wMax), 3) + " mm", sub: "限值 " + fx(r.secIn.crack.allow, 2) + "mm", ok: r.secIn.crackOk && r.secOut.crackOk },
        { sec: "sec-float", label: r.antiFloat ? ("抗浮安全系数" + (r.antiFloat.autoExtended ? "(自动)" : "")) : "水平分布筋", val: r.antiFloat ? ("Kuf=" + fx(r.antiFloat.Kuf, 2)) : r.horizBar.text, sub: r.antiFloat ? ("趾a=" + fx(r.antiFloat.toeUsed, 2) + "m · ≥" + fx(r.antiFloat.kufAllow, 2)) : (r.geom.isTwoWay ? "双向板" : "单向板"), ok: r.antiFloat ? r.antiFloat.ok : true }
      ];
    }
    var st = r.stability;
    return [
      { sec: "sec-stab",  label: "抗滑移稳定 Ks", val: fx(st.Ks, 2), sub: "限值 ≥" + fx(st.KsAllow, 2), ok: st.ksOk },
      { sec: "sec-stab",  label: "抗倾覆稳定 Kq", val: fx(st.Kq, 2), sub: "限值 ≥" + fx(st.KqAllow, 2), ok: st.kqOk },
      { sec: "sec-base",  label: "偏心距 e",      val: fx(Math.abs(st.eBase), 3) + " m", sub: "限值 B/6=" + fx(st.eLim, 3) + "m", ok: st.eccOk },
      { sec: "sec-base",  label: "最大基底应力",  val: fx(st.pMax, 1) + " kPa", sub: "1.2fa=" + fx(1.2 * st.fa, 0) + " kPa", ok: st.pMaxOk },
      { sec: "sec-rebar", label: r.retType === "gravity" ? "墙底拉压应力" : "立板根部配筋", val: r.retType === "gravity" ? (fx(r.gravStress.sigC, 2) + " MPa") : r.secStem.bar.text, sub: r.retType === "gravity" ? ("ft=" + r.gMat.ft) : ("w=" + fx(r.secStem.crack.wMax, 3) + "mm"), ok: r.retType === "gravity" ? (r.gravStress.cOk && r.gravStress.tOk) : (r.secStem.rebarOk && r.secStem.crackOk) }
    ];
  }

  /* ==================== 11. 详细/简洁 双模式计算书渲染 ==================== */

  function rcSectionStepsHtml(sec, idxStr, codeLabel, alphaSrc) {
    var rq = sec.req, cr = sec.crack;
    var lines = [];
    lines.push('控制内力：<code>Md = ' + fx(sec.Md, 2) + ' kN·m/m</code>' + (Math.abs(sec.Nd) > 1e-3 ? ('，<code>Nd = ' + fx(sec.Nd, 1) + ' kN/m</code>') : '') + '，裂缝组合 <code>Msvc = ' + fx(sec.Msvc, 2) + ' kN·m/m</code>' + (Math.abs(sec.Nsvc) > 1e-3 ? ('，<code>Nsvc = ' + fx(sec.Nsvc, 1) + ' kN/m</code>') : ''));
    lines.push('有效高度：<code>h₀ = t - c - d/2</code> = ' + sec.t + ' - ' + sec.c + ' - ' + fx(sec.bar.d * 0.5, 1) + ' = <b>' + fx(sec.h0, 1) + ' mm</b>；界限受压区高度 <code>ξb = ' + fx(sec.xiB, 4) + '</code>，<code>αs,max = ' + fx(sec.alphaSmax, 4) + '</code>');
    if (rq.designMode === "ecc_comp") {
      lines.push('偏心距：<code>e₀ = Md/Nd = ' + fx(rq.e0, 1) + ' mm</code>，<code>ea = max(20, t/30) = ' + fx(rq.ea, 1) + ' mm</code>，<code>ei = ' + fx(rq.ei, 1) + ' mm</code>，<code>e = ei + t/2 - as = ' + fx(rq.e, 1) + ' mm</code>');
      lines.push('<code>αs = Nd·e / (α₁·fc·b·h₀²) = ' + fx(rq.alphaS, 4) + '</code>，<code>ξ = 1 - √(1-2αs) = ' + fx(rq.xi, 4) + '</code> → <code>As,calc = <b>' + fx(rq.asCalc, 0) + ' mm²/m</b></code>');
    } else if (rq.designMode === "ecc_tens_small" || rq.designMode === "ecc_tens_large") {
      lines.push('偏心受拉（' + (rq.designMode === "ecc_tens_small" ? "小偏拉" : "大偏拉") + '）：<code>e₀ = ' + fx(rq.e0, 1) + ' mm</code>，<code>e = ' + fx(rq.e, 1) + ' mm</code> → <code>As,calc = <b>' + fx(rq.asCalc, 0) + ' mm²/m</b></code>');
    } else {
      lines.push('<code>αs = Md·10⁶ / (α₁·fc·b·h₀²) = ' + fx(rq.alphaS, 4) + '</code>' + (rq.overCap ? ' <b>＞ αs,max（超界限，建议加厚）</b>' : (' ≤ αs,max=' + fx(sec.alphaSmax, 4))) + '；<code>ξ = 1 - √(1-2αs) = ' + fx(rq.xi, 4) + '</code>');
      lines.push('<code>As,calc = α₁·fc·b·ξ·h₀ / fy = <b>' + fx(rq.asCalc, 0) + ' mm²/m</b></code>');
    }
    lines.push('最小配筋率：<code>ρmin = ' + fx(sec.rhoMin * 100, 3) + '%</code> → <code>As,min = ρmin·b·t = <b>' + fx(sec.asMin, 0) + ' mm²/m</b></code>；需配 <code>As,need = max(As,calc, As,min) = <b>' + fx(rq.asNeed, 0) + ' mm²/m</b></code>');
    lines.push('实配钢筋：<b>' + esc(sec.bar.text) + '</b>，实配面积 <code>As = ' + fx(sec.bar.area, 0) + ' mm²/m</code>（ρ = ' + fx(sec.rhoProv * 100, 3) + '%）' + (sec.crackControlled ? ' 〔按裂缝控制加密〕' : (sec.minControlled ? ' 〔构造最小配筋控制〕' : '')) + ' ' + badge(sec.rebarOk));

    var crLines = [];
    if (cr.noCrack) {
      crLines.push('当前截面无受拉裂缝或组合内力为 0，<code>wmax = 0.000 mm</code> ' + badge(true));
    } else {
      crLines.push('受力特征系数 <code>αcr = ' + fx(cr.alphaCr, 1) + '</code>（' + alphaSrc + '）；有效受拉面积 <code>Ate = 0.5·b·t = ' + fx(cr.Ate, 0) + ' mm²/m</code>；有效配筋率 <code>ρte = max(0.01, As/Ate) = max(0.01, ' + fx(cr.rhoTeRaw, 4) + ') = <b>' + fx(cr.rhoTe, 4) + '</b></code>');
      crLines.push('钢筋应力：<code>σsk = ' + (sec.Nsvc > 1e-3 ? ("Nsvc·(ek-z)/(As·z)") : "Msvc·10⁶/(0.87·h₀·As)") + ' = <b>' + fx(cr.sigSk, 2) + ' MPa</b></code>');
      crLines.push('应变不均匀系数：<code>ψ = 1.1 - 0.65·ftk/(ρte·σsk)</code> → 限幅 [0.2, 1.0] 后取 <code>ψ = <b>' + fx(cr.psi, 3) + '</b></code>；<code>cs = clamp(c, 20, 65) = ' + cr.cs + ' mm</code>，<code>deq = d/ν = ' + fx(cr.deq, 1) + ' mm</code>');
      crLines.push('<code>wmax = αcr·ψ·(σsk/Es)·(1.9·cs + 0.08·deq/ρte)</code> = ' + fx(cr.alphaCr, 1) + '×' + fx(cr.psi, 3) + '×(' + fx(cr.sigSk, 2) + '/' + sec.Es + ')×(1.9×' + cr.cs + ' + 0.08×' + fx(cr.deq, 1) + '/' + fx(cr.rhoTe, 4) + ') = <b>' + fx(cr.wMax, 3) + ' mm</b> ' + (cr.ok ? "≤" : "＞") + ' [wmax]=' + fx(cr.allow, 2) + ' mm ' + badge(cr.ok));
    }

    return eqStep(idxStr + ". " + esc(sec.label) + " — 正截面配筋", codeLabel, lines) +
           eqStep(idxStr + "b. " + esc(sec.label) + " — 裂缝宽度验算", alphaSrc, crLines);
  }

  function renderRetainingWallCalcHtml(r, mode) {
    var isDetail = mode === "detail";
    var p = r.params, cc = r.cc, rb = r.rb;
    var maxEta = Math.max.apply(null, r.checks.map(function (ck) { return ck.ratio || 0; }));
    var modeTitle = r.wallMode === "basement" ? (r.geom.nStories + "层地下室挡墙") : (r.wallMode === "pool" ? "钢筋混凝土水池池壁" : (r.retType === "gravity" ? "重力式挡土墙" : "悬臂式挡土墙"));
    var codeStr = r.wallMode === "pool"
      ? "GB 50069-2002 · " + p.codeConc + " · GB 50007-2011"
      : (r.wallMode === "retaining" ? "GB 50330-2013 · GB 50007-2011 · " + p.codeConc : (p.codeConc + " · GB 55001-2021 · GB 50007-2011 · GB 50330-2013"));
    var h = [];

    h.push('<div class="tbx-doc-title"><h2>' + modeTitle + '设计' + (isDetail ? "详细" : "简明") + '计算书</h2>' +
      '<span class="tbx-badge ' + (r.ok ? "ok" : "fail") + '">' + (r.ok ? ("✔ 全部 " + r.checks.length + " 项满足") : ("✘ " + r.failCount + " 项不满足")) + '</span></div>');
    h.push('<div class="tbx-audit-meta"><span><b>计算依据：</b>' + esc(codeStr) + '</span><span><b>采用单位：</b>mm · m · kN/m · kN·m/m · kPa · MPa · 最大利用比 η=' + fx(maxEta, 3) + '</span></div>');

    /* ---------- 简洁版 ---------- */
    if (!isDetail) {
      if (r.wallMode === "basement") {
        var gb = r.geom, eb = r.earth;
        h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计概况</h3><table class="tbx-tbl"><tbody>' +
          '<tr><th>地下室层数/净高</th><td>' + gb.nStories + '层：' + fx(gb.H1, 2) + 'm' + (gb.nStories === 2 ? (' + ' + fx(gb.H2, 2) + 'm') : '') + '（墙厚 ' + gb.t1 + (gb.nStories === 2 ? ('/' + gb.t2) : '') + 'mm）</td><th>边界支承条件</th><td>顶' + BC_LABELS[gb.topBC] + (gb.nStories === 2 ? '/中铰支' : '') + '/底' + BC_LABELS[gb.botBC] + '</td></tr>' +
          '<tr><th>材料 / 抗渗</th><td><b>' + esc(p.conc) + ' / ' + esc(p.rebar) + '</b> · ' + esc(p.waterGrade) + ' · c外=' + p.cOut + ' / c内=' + p.cIn + 'mm</td><th>土水计算原则</th><td>' + (eb.waterSoilMode === "separate" ? "水土分算" : "水土合算") + ' · ' + esc(eb.kInfo.label) + '=' + fx(eb.kInfo.K, 3) + '</td></tr>' +
          '<tr><th>控制内力(1m宽)</th><td>外Md=' + fx(r.secOut.Md, 2) + ' · 内Md=' + fx(r.secIn.Md, 2) + ' kN·m · V=' + fx(r.shearCtrl.Vd, 1) + ' kN</td><th>实配钢筋</th><td>外 <b>' + esc(r.secOut.bar.text) + '</b> · 内 <b>' + esc(r.secIn.bar.text) + '</b> · 水平 ' + esc(r.horizBar.text) + '</td></tr>' +
          '</tbody></table></div>');
      } else if (r.wallMode === "pool") {
        var gp = r.geom;
        h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计概况</h3><table class="tbx-tbl"><tbody>' +
          '<tr><th>池壁尺寸 / 计算法</th><td>H=' + fx(gp.H, 2) + 'm · t=' + gp.t + 'mm · L=' + fx(gp.L, 2) + 'm（' + (gp.isTwoWay ? ("双向板 L/H=" + fx(gp.lam, 2)) : "单向板") + '）</td><th>边界 / 水位</th><td>顶' + BC_LABELS[gp.topBC] + '/底' + BC_LABELS[gp.botBC] + ' · 内水深 ' + fx(gp.hWIn, 2) + 'm</td></tr>' +
          '<tr><th>材料 / 抗渗</th><td><b>' + esc(p.conc) + ' / ' + esc(p.rebar) + '</b> · ' + esc(p.waterGrade) + ' · [w]=' + fx(p.wLim, 2) + 'mm</td><th>实配钢筋' + (r.antiFloat ? ' / 挑趾' : '') + '</th><td>内 <b>' + esc(r.secIn.bar.text) + '</b> · 外 <b>' + esc(r.secOut.bar.text) + '</b> · 水平 ' + esc(r.horizBar.text) + (r.antiFloat ? (' · <b>趾a=' + fx(r.antiFloat.toeUsed, 2) + 'm</b>' + (r.antiFloat.autoExtended ? '(自动)' : '')) : '') + '</td></tr>' +
          '</tbody></table></div>');
      } else {
        var gr = r.geom, st = r.stability;
        h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计概况</h3><table class="tbx-tbl"><tbody>' +
          '<tr><th>挡墙型式 / 尺寸</th><td>' + (r.retType === "gravity" ? "重力式" : "悬臂式") + ' H=' + fx(gr.H, 2) + 'm · 底宽 B=' + fx(gr.B, 2) + 'm' + (r.retType === "gravity" ? '' : (' (趾' + fx(gr.Ltoe, 2) + '/身' + fx(gr.bBot, 2) + '/踵' + fx(gr.Lheel, 2) + ')')) + '</td><th>土压理论 / 系数</th><td>' + esc(r.earth.kInfo.label) + ' Ka=' + fx(r.earth.Ka, 3) + ' · Ea=' + fx(r.earth.EaTot, 1) + ' kN/m</td></tr>' +
          '<tr><th>稳定性指标</th><td>Ks=<b>' + fx(st.Ks, 2) + '</b> (≥' + fx(st.KsAllow, 2) + ') · Kq=<b>' + fx(st.Kq, 2) + '</b> (≥' + fx(st.KqAllow, 2) + ')</td><th>基底应力</th><td>pmax=<b>' + fx(st.pMax, 1) + '</b> / pmin=' + fx(st.pMin, 1) + ' kPa (fa=' + fx(st.fa, 0) + ')</td></tr>' +
          '</tbody></table></div>');
      }
      h.push('<div class="tbx-sec" id="sec-rebar"><h3>二、全部验算项目汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
        r.checks.map(function (ck) {
          return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
        }).join("") + '</tbody></table></div>');
      h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' +
        (r.ok ? ("✔ " + modeTitle + "全部 " + r.checks.length + " 项验算通过") : ("✘ 存在 " + r.failCount + " 项不满足")) + '</div>' +
        '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
      return h.join("");
    }

    /* ---------- 详细版（审核校对级：全公式 + 全参数来源 + 完整代入） ---------- */
    var matStep = eqStep("材料力学指标查表", p.codeConc + " 表4.1.4 / 4.2.3", [
      '混凝土 <b>' + esc(p.conc) + '</b>（防水抗渗 <b>' + esc(p.waterGrade) + '</b>）：<code>fcu,k=' + cc.fcu + '</code>，<code>fc=' + cc.fc + ' MPa</code>，<code>ft=' + cc.ft + ' MPa</code>，<code>ftk=' + cc.ftk + ' MPa</code>，<code>Ec=' + cc.Ec + ' MPa</code>，<code>α₁=' + cc.a1 + '</code>，<code>β₁=' + cc.b1 + '</code>',
      '钢筋 <b>' + esc(p.rebar) + '</b>：<code>fy=' + rb.fy + ' MPa</code>，<code>Es=' + rb.Es + ' MPa</code>，相对粘结系数 <code>ν=' + rb.nu + '</code>',
      '界限相对受压区高度：<code>ξb = β₁ / [1 + fy/(Es·εcu)]</code> = ' + cc.b1 + '/[1+' + rb.fy + '/(' + rb.Es + '×0.0033)] = <b>' + fx(calcXiB(cc, rb).xiB, 4) + '</b>'
    ]);

    if (r.wallMode === "basement") {
      var gB = r.geom, eB = r.earth, lB = r.loads;
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计依据、材料指标与土层计算参数</h3><div class="tbx-formula-box">' +
        matStep +
        eqStep("土压力系数与水土计算原则", eB.kInfo.src, [
          '计算模式：<b>' + (eB.waterSoilMode === "separate" ? "水土分算（有效应力法，砂土/粉土推荐）" : "水土合算（总应力法，黏性土可选）") + '</b>',
          '侧压力系数：<code>' + esc(eB.kInfo.formula) + '</code>',
          '室外地坪埋深 <code>d覆=' + fx(gB.dSoil, 2) + ' m</code>，地下水位埋深 <code>d水=' + fx(gB.dWater, 2) + ' m</code>（水重度 <code>γw=' + num(p.gammaW, 10) + ' kN/m³</code>），地面活载 <code>qk=' + fx(num(p.qkSurf, 0), 1) + ' kN/m²</code>，永久堆载 <code>gk=' + fx(num(p.gkSurf, 0), 1) + ' kN/m²</code>'
        ]) +
        eqStep("荷载分项系数与准永久值系数来源", "GB 55001 / GB 50009 / PKPM-YJK", [
          '基本组合（承载力）：<code>γG(土/恒)=' + fx(lB.gG, 2) + '</code>，<code>γW(水压)=' + fx(lB.gW, 2) + '</code>，<code>γQ(地面活载)=' + fx(lB.gQ, 2) + '</code>',
          '正常使用裂缝组合：采用 <b>' + (lB.useStdCrack ? "标准组合" : "准永久组合") + '</b>（<code>ψ土=' + fx(lB.psiSoil, 2) + '</code>，<code>ψ水=' + fx(lB.psiW, 2) + '</code>，<code>ψ活=' + fx(lB.psiQ, 2) + '</code>）',
          '支座弯矩调幅系数：<code>' + fx(lB.redist, 2) + '</code>；' + (p.useAxial ? ('考虑上部竖向轴力偏压：<code>Nk=' + fx(lB.NkBase, 1) + ' kN/m</code>，<code>Nd=' + fx(lB.NdBase, 1) + ' kN/m</code>') : '未计入上部轴力（按纯受弯构件保守计算）')
        ]) + '</div></div>');

      // 逐深度水土压力表
      var pRowsHtml = eB.pressRows.map(function (rw) {
        return '<tr><td>' + esc(rw.label) + '</td><td>' + fx(rw.z, 2) + '</td><td>' + fx(rw.sv, 1) + '</td><td>' + fx(rw.K, 3) + '</td><td>' + fx(rw.eSoil, 2) + '</td><td>' + fx(rw.uWater, 2) + '</td><td>' + fx(rw.eSurfG + rw.eSurfQ, 2) + '</td><td><b>' + fx(rw.pD, 2) + '</b></td><td>' + fx(rw.pQ, 2) + '</td></tr>';
      }).join("");
      h.push('<div class="tbx-sec" id="sec-press"><h3>二、逐深度侧向土压力、水压力与超载明细（kPa）</h3>' +
        '<div style="overflow-x:auto"><table class="tbx-tbl"><thead><tr><th>位置</th><th>z(m)</th><th>σv(kPa)</th><th>K</th><th>土压 ek</th><th>水压 uw</th><th>超载</th><th>设计值 pD</th><th>准永久 pQ</th></tr></thead><tbody>' + pRowsHtml + '</tbody></table></div>' +
        (eB.classicRef ? ('<div class="tbx-formula-box" style="margin-top:6px">' + eqStep("手算解析公式校核参考（1层顶铰底固）", "《建筑结构静力计算手册》", [
          '梯形荷载拆分为均布 <code>q₁ = pD,顶 = ' + fx(eB.classicRef.qU, 2) + ' kPa</code> + 三角形 <code>q₂ = pD,底 - pD,顶 = ' + fx(eB.classicRef.qT, 2) + ' kPa</code>',
          '无水位折点时解析解：<code>M底 = q₁H²/8 + q₂H²/15 = ' + fx(eB.classicRef.mBotRef, 2) + ' kN·m/m</code>，<code>V底 = 5q₁H/8 + 2q₂H/5 = ' + fx(eB.classicRef.vBotRef, 2) + ' kN/m</code>' + (eB.classicRef.hasKink ? '（当前含水位/土层折点，矩阵位移法精确解更准）' : '（与矩阵位移法精确一致 ✔）')
        ]) + '</div>') : '') + '</div>');

      // 各跨与支座内力表
      var spHtml = r.solD.spanStats.map(function (ss, i) {
        var sq = r.solCrack.spanStats[i];
        return '<tr><td>地下' + ss.no + '层</td><td>' + fx(ss.H, 2) + '</td><td>' + ss.t + '</td><td><b>' + fx(ss.maxPosM, 2) + '</b> @' + fx(ss.zPosM, 2) + 'm</td><td><b>' + fx(Math.abs(ss.maxNegM), 2) + '</b> @' + fx(ss.zNegM, 2) + 'm</td><td>' + fx(sq.maxPosM, 2) + ' / ' + fx(Math.abs(sq.maxNegM), 2) + '</td><td>' + fx(ss.maxV, 2) + '</td></tr>';
      }).join("");
      var suHtml = r.solD.supStats.map(function (su, i) {
        var sq = r.solCrack.supStats[i];
        return '<tr><td>' + (i === 0 ? "顶板支座" : (i === r.solD.supStats.length - 1 ? "底板支座" : "中楼板支座")) + '</td><td>' + fx(su.z, 2) + '</td><td>' + BC_LABELS[su.bc] + '</td><td><b>' + fx(su.M, 2) + '</b></td><td>' + fx(sq.M, 2) + '</td><td>' + fx(su.R, 2) + '</td></tr>';
      }).join("");
      h.push('<div class="tbx-sec" id="sec-force"><h3>三、竖向变刚度连续板带内力计算（矩阵位移法精确解）</h3>' +
        '<div style="overflow-x:auto"><table class="tbx-tbl"><thead><tr><th>楼层</th><th>净高(m)</th><th>墙厚(mm)</th><th>跨中内侧 M+(d)</th><th>外侧最大 M-(d)</th><th>裂缝组合 M+/M-</th><th>最大剪力 Vd</th></tr></thead><tbody>' + spHtml + '</tbody></table></div>' +
        '<div style="overflow-x:auto;margin-top:6px"><table class="tbx-tbl"><thead><tr><th>支座位置</th><th>z(m)</th><th>约束</th><th>设计弯矩 Md</th><th>裂缝组合弯矩</th><th>水平反力 R(kN/m)</th></tr></thead><tbody>' + suHtml + '</tbody></table></div></div>');

      // 配筋、抗剪、裂缝
      h.push('<div class="tbx-sec" id="sec-rebar"><h3>四、正截面配筋与最大裂缝宽度逐项验算</h3><div class="tbx-formula-box" id="sec-crack">' +
        rcSectionStepsHtml(r.secOut, "1", p.codeConc + " §6.2.10/6.2.17", "GB 50010 §7.1.2 (受弯 αcr=1.9)") +
        rcSectionStepsHtml(r.secIn,  "2", p.codeConc + " §6.2.10/6.2.17", "GB 50010 §7.1.2 (受弯 αcr=1.9)") +
        '</div></div>');

      h.push('<div class="tbx-sec" id="sec-shear"><h3>五、斜截面受剪、水平分布筋与构造核查</h3><div class="tbx-formula-box">' +
        eqStep("1. 无箍筋墙板斜截面受剪", p.codeConc + " §6.3.4", [
          '截面高度影响系数：<code>βh = (800 / h₀)^0.25</code>（h₀限幅 [800, 2000] → ' + fx(r.shearCtrl.h0, 0) + 'mm）= <b>' + fx(r.shearCtrl.betaH, 3) + '</b>',
          '<code>Vc = 0.7·βh·ft·b·h₀</code> = 0.7×' + fx(r.shearCtrl.betaH, 3) + '×' + cc.ft + '×1000×' + fx(r.shearCtrl.h0, 0) + '×10⁻³ → 总抗剪 <b>' + fx(r.shearCtrl.Vcap, 2) + ' kN/m</b> ' + (r.shearCtrl.ok ? "≥" : "＜") + ' <code>Vd = ' + fx(r.shearCtrl.Vd, 2) + ' kN/m</code> ' + badge(r.shearCtrl.ok)
        ]) +
        eqStep("2. 水平分布筋与构造保护层", "GB 50010 表8.2.1 / 防水技术规范", [
          '双侧水平分布筋（抗温缩裂）：配 <b>' + esc(r.horizBar.text) + '</b>（单侧 ' + fx(r.horizBar.area, 0) + ' mm²/m，双侧配筋率 ' + fx(2 * r.horizBar.area / (1000 * gB.t1) * 100, 2) + '%）',
          '墙体水平挠度参考（非强控）：<code>fmax = ' + fx(r.deflRef.val, 2) + ' mm</code>（参考限值 H/250 = ' + fx(r.deflRef.allow, 1) + ' mm）'
        ]) + '</div></div>');

    } else if (r.wallMode === "pool") {
      var gP = r.geom, lP = r.loads;
      h.push('<div class="tbx-sec" id="sec-geom"><h3>一、设计依据、材料指标与水池荷载参数</h3><div class="tbx-formula-box">' +
        matStep +
        eqStep("GB 50069-2002 作用分项与准永久值系数", "GB 50069-2002 表4.3.2 / 4.3.3", [
          '池壁尺寸：净高 <code>H=' + fx(gP.H, 2) + ' m</code>，壁厚 <code>t=' + gP.t + ' mm</code>，净长 <code>L=' + fx(gP.L, 2) + ' m</code>，内水深 <code>hw=' + fx(gP.hWIn, 2) + ' m</code>',
          '计算模型：<b>' + (gP.isTwoWay ? ('矩形水池双向板查表插值，长高比 L/H = ' + fx(gP.lam, 2)) : '竖向单向板（矩阵位移法精确解）') + '</b>，顶' + BC_LABELS[gP.topBC] + ' / 底' + BC_LABELS[gP.botBC],
          '分项系数：<code>γG=' + fx(lP.gG, 2) + '</code>，<code>γW=' + fx(lP.gW, 2) + '</code>（GB 50069 取 1.27），<code>γQ=' + fx(lP.gQ, 2) + '</code>；准永久值系数：<code>ψW=' + fx(lP.psiW, 2) + '</code>，<code>ψ土=' + fx(lP.psiSoil, 2) + '</code>，<code>ψQ=' + fx(lP.psiQ, 2) + '</code>'
        ]) +
        eqStep("满水工况与空池外土外水工况弯矩包络", "GB 50069-2002 §5.1", [
          '工况A（满水闭水试验）：内侧底端 <code>M内,A = ' + fx(lP.mA_inD, 2) + ' kN·m/m</code>，外侧跨中 <code>M外,A = ' + fx(lP.mA_outD, 2) + ' kN·m/m</code>' + (r.earth.twoWayCoeff ? ('（双向板系数 m底=' + fx(r.earth.twoWayCoeff.mVertBot, 4) + ', m跨=' + fx(r.earth.twoWayCoeff.mVertMid, 4) + ', m水平边=' + fx(r.earth.twoWayCoeff.mHorizSide, 4) + '）') : ''),
          '工况B（空池外土外水）：' + (gP.poolBuried ? ('外侧底端 <code>M外,B = ' + fx(lP.mB_outD, 2) + ' kN·m/m</code>，内侧跨中 <code>M内,B = ' + fx(lP.mB_inD, 2) + ' kN·m/m</code>') : '地面以上水池，不计外土压力'),
          '包络控制值：内侧 <b>Md=' + fx(r.secIn.Md, 2) + '</b> kN·m/m · 外侧 <b>Md=' + fx(r.secOut.Md, 2) + '</b> kN·m/m · 水平弯矩 <b>' + fx(lP.mHorizD, 2) + '</b> kN·m/m'
        ]) + '</div></div>');

      h.push('<div class="tbx-sec" id="sec-rebar"><h3>二、池壁竖向/水平配筋与最大裂缝宽度验算</h3><div class="tbx-formula-box" id="sec-crack">' +
        rcSectionStepsHtml(r.secIn,  "1", "GB 50069-2002 / " + p.codeConc, "GB 50069 附录A (受弯 αcr=2.1)") +
        rcSectionStepsHtml(r.secOut, "2", "GB 50069-2002 / " + p.codeConc, "GB 50069 附录A (受弯 αcr=2.1)") +
        (r.secHoriz ? rcSectionStepsHtml(r.secHoriz, "3", "GB 50069-2002 §6.2", "GB 50069 附录A (偏拉 αcr=2.4 / 受弯 2.1)") : '') +
        '</div></div>');

      h.push('<div class="tbx-sec" id="sec-shear"><h3>三、受剪与整体抗浮验算参考</h3><div class="tbx-formula-box" id="sec-float">' +
        eqStep("1. 斜截面受剪", p.codeConc + " §6.3.4", [
          '<code>Vc = 0.7·βh·ft·b·h₀ = <b>' + fx(r.shearCtrl.Vcap, 2) + ' kN/m</b></code> ' + (r.shearCtrl.ok ? "≥" : "＜") + ' <code>Vd = ' + fx(r.shearCtrl.Vd, 2) + ' kN/m</code> ' + badge(r.shearCtrl.ok)
        ]) +
        (r.antiFloat ? (function (af) {
          var lines = [
            '外皮轮廓尺寸：<code>L外 = L + 2t = ' + fx(gP.L, 2) + ' + 2×' + fx(gP.t / 1000, 3) + ' = ' + fx(af.Lout, 2) + ' m</code>，<code>B外 = B + 2t = ' + fx(af.Bout, 2) + ' m</code>',
            '底板外挑脚趾长度：输入值 <code>a₀ = ' + fx(af.toeInput, 2) + ' m</code>' + (af.autoExtended ? (' → 原抗浮 <code>Kuf,0 = ' + fx(af.kufRaw, 3) + ' ＜ ' + fx(af.kufAllow, 2) + '</code>，<b>已自动伸长至 <code>a = ' + fx(af.toeUsed, 2) + ' m</code></b>（0.05m 模数步进）') : (' → 采用 <b><code>a = ' + fx(af.toeUsed, 2) + ' m</code></b>')),
            '底板总面积与挑趾环面积：<code>A底 = (L外+2a)(B外+2a) = ' + fx(af.Lout + 2 * af.toeUsed, 2) + '×' + fx(af.Bout + 2 * af.toeUsed, 2) + ' = ' + fx(af.Abase, 2) + ' m²</code>；<code>A趾 = A底 - L外·B外 = ' + fx(af.Abase, 2) + ' - ' + fx(af.Ainner, 2) + ' = ' + fx(af.Atoe, 2) + ' m²</code>',
            '挑趾上方总土重压力（水位以上天然重度、以下饱和重度）：<code>p土 = ' + fx(af.hDryToe, 2) + '×' + fx(af.gSoilDry, 1) + ' + ' + fx(af.hWetToe, 2) + '×' + fx(af.gSoilSat, 1) + ' = <b>' + fx(af.pSoilToe, 2) + ' kPa</b></code>',
            '抗浮自重分项：池壁 <code>G壁 = ' + fx(af.Gwall, 1) + ' kN</code>；底板 <code>G底 = 25×' + fx(af.tBaseM, 2) + '×' + fx(af.Abase, 2) + ' = ' + fx(af.Gbase, 1) + ' kN</code>；挑趾覆土 <code>G土 = p土·A趾 = ' + fx(af.pSoilToe, 2) + '×' + fx(af.Atoe, 2) + ' = ' + fx(af.GsoilToe, 1) + ' kN</code> → 合计 <b><code>Gk = ' + fx(af.Gtot, 1) + ' kN</code></b>',
            '底板底面总浮力：有效水头 <code>hw = d覆+H+t底-d水 = ' + fx(af.hHead, 2) + ' m</code> → <code>Fw = γw·hw·A底 = ' + fx(num(p.gammaW, 10), 1) + '×' + fx(af.hHead, 2) + '×' + fx(af.Abase, 2) + ' = <b>' + fx(af.Fbuoy, 1) + ' kN</b></code>',
            '抗浮安全系数：<code>Kuf = Gk / Fw = ' + fx(af.Gtot, 1) + ' / ' + fx(af.Fbuoy, 1) + ' = <b>' + fx(af.Kuf, 3) + '</b></code> ' + (af.ok ? "≥" : "＜") + ' ' + fx(af.kufAllow, 2) + ' ' + badge(af.ok) + (af.toeUsed > 0.01 ? ('；挑趾根部悬臂弯矩参考（净压 ' + fx(af.qToeNetK, 1) + ' kPa）：<code>M趾,k ≈ ' + fx(af.mToeRefK, 2) + ' kN·m/m</code>') : '')
          ];
          return eqStep("2. 地下水池整体抗浮验算（含外挑脚趾覆土压重）", "GB 50007-2011 / GB 50069", lines);
        })(r.antiFloat) : eqStep("2. 整体抗浮", "—", ['地下水位低于池底，无浮托力控制。'])) +
        '</div></div>');

    } else {
      var gR = r.geom, eR = r.earth, stR = r.stability;
      var vRows = stR.vItems.map(function (it) {
        return '<tr><td>' + esc(it.name) + '</td><td>' + fx(it.W, 2) + '</td><td>' + fx(it.x, 3) + '</td><td><b>' + fx(it.M, 2) + '</b></td></tr>';
      }).join("");
      h.push('<div class="tbx-sec" id="sec-stab"><h3>一、主动土压力与稳定性分项计算（对墙趾前缘 x=0）</h3><div class="tbx-formula-box">' +
        eqStep("1. 主动土压力系数与合力", eR.kInfo.src, [
          '<code>' + esc(eR.kInfo.formula) + '</code>；考虑粘聚力折减裂隙深度 <code>z0 = ' + fx(eR.zCrack, 2) + ' m</code>',
          '土压三角形合力：<code>Ea,土 = 0.5·Ka·γ·H有² = 0.5×' + fx(eR.Ka, 3) + '×' + fx(p.gamma, 1) + '×' + fx(Math.max(0, gR.Hback - eR.zCrack), 2) + '² = <b>' + fx(eR.EaSoil, 2) + ' kN/m</b></code>（作用高 ' + fx(eR.zEaSoil, 2) + ' m）',
          '地面超载合力：<code>Ea,q = Ka·qk·H有 = <b>' + fx(eR.EaQ, 2) + ' kN/m</b></code>（作用高 ' + fx(eR.zEaQ, 2) + ' m）',
          '总合力：<code>Ea = ' + fx(eR.EaTot, 2) + ' kN/m</code>，水平分力 <code>Eax = ' + fx(eR.Eax, 2) + ' kN/m</code>，竖向分力 <code>Eay = ' + fx(eR.Eay, 2) + ' kN/m</code>，合力作用高 <code>zEa = ' + fx(eR.zEa, 2) + ' m</code>'
        ]) +
        '</div><div style="overflow-x:auto;margin-top:6px"><table class="tbx-tbl"><thead><tr><th>竖向力分项</th><th>力 W (kN/m)</th><th>对墙趾臂 x (m)</th><th>抗倾覆力矩 M抗 (kN·m/m)</th></tr></thead><tbody>' + vRows +
        '<tr><th>合计</th><th>' + fx(stR.sumV, 2) + '</th><th>—</th><th>' + fx(stR.sumMR, 2) + '</th></tr></tbody></table></div>' +
        '<div class="tbx-formula-box" style="margin-top:6px">' +
        eqStep("2. 抗滑移与抗倾覆稳定验算", "GB 50330-2013 §11.2 / GB 50007", [
          '抗滑移：<code>Ks = (μ·ΣV + Ep) / ΣH</code> = (' + fx(stR.mu, 2) + '×' + fx(stR.sumV, 2) + ' + ' + fx(eR.EpUsed, 2) + ') / ' + fx(stR.sumH, 2) + ' = <b>' + fx(stR.Ks, 2) + '</b> ' + (stR.ksOk ? "≥" : "＜") + ' [Ks]=' + fx(stR.KsAllow, 2) + ' ' + badge(stR.ksOk),
          '倾覆力矩：<code>ΣM倾 = Eax·zEa</code> = ' + fx(eR.Eax, 2) + '×' + fx(eR.zEa, 2) + ' = <b>' + fx(stR.sumMO, 2) + ' kN·m/m</b>',
          '抗倾覆：<code>Kq = ΣM抗 / ΣM倾</code> = ' + fx(stR.sumMR, 2) + ' / ' + fx(stR.sumMO, 2) + ' = <b>' + fx(stR.Kq, 2) + '</b> ' + (stR.kqOk ? "≥" : "＜") + ' [Kq]=' + fx(stR.KqAllow, 2) + ' ' + badge(stR.kqOk)
        ]) + '</div></div>');

      h.push('<div class="tbx-sec" id="sec-base"><h3>二、基底偏心距与地基承载力验算</h3><div class="tbx-formula-box">' +
        eqStep("基底偏心距与边缘压应力", "GB 50007-2011 §5.2.2", [
          '合力作用点：<code>x = (ΣM抗 - ΣM倾) / ΣV = <b>' + fx(stR.xRes, 3) + ' m</b></code> → 偏心距 <code>e = B/2 - x = <b>' + fx(stR.eBase, 3) + ' m</b></code>（限值 B/6 = ' + fx(stR.eLim, 3) + ' m） ' + badge(stR.eccOk),
          '基底压应力：' + (stR.uplifted ? ('出现脱空，按三角形重分布：<code>pmax = 2ΣV / [3(B/2 - e)] = <b>' + fx(stR.pMax, 1) + ' kPa</b></code>') : ('<code>pmax/min = (ΣV/B)(1 ± 6e/B) = <b>' + fx(stR.pMax, 1) + '</b> / ' + fx(stR.pMin, 1) + ' kPa</code>')),
          '<code>pmax ≤ 1.2fa=' + fx(1.2 * stR.fa, 0) + ' kPa</code> ' + badge(stR.pMaxOk) + '；<code>pavg = ' + fx(stR.pAvg, 1) + ' ≤ fa=' + fx(stR.fa, 0) + ' kPa</code> ' + badge(stR.pAvgOk)
        ]) + '</div></div>');

      if (r.retType === "cantilever") {
        h.push('<div class="tbx-sec" id="sec-rebar"><h3>三、悬臂式三关键截面配筋与裂缝验算</h3><div class="tbx-formula-box">' +
          matStep +
          rcSectionStepsHtml(r.secStem, "1", p.codeConc + " §6.2.10", "GB 50010 §7.1.2 (αcr=1.9)") +
          rcSectionStepsHtml(r.secToe,  "2", p.codeConc + " §8.5.2 (卧置底板)", "GB 50010 §7.1.2") +
          rcSectionStepsHtml(r.secHeel, "3", p.codeConc + " §8.5.2 (卧置底板)", "GB 50010 §7.1.2") +
          '</div></div>');
      } else {
        h.push('<div class="tbx-sec" id="sec-rebar"><h3>三、重力式墙身材料应力验算</h3><div class="tbx-formula-box">' +
          eqStep(esc(r.gMat.label) + " 基底压/拉应力", r.gMat.src, [
            '最大压应力：<code>σc = pmax/1000 = <b>' + fx(r.gravStress.sigC, 2) + ' MPa</b></code> ≤ <code>fc=' + r.gMat.fc + ' MPa</code> ' + badge(r.gravStress.cOk),
            '最大拉应力：<code>σt = <b>' + fx(r.gravStress.sigT, 2) + ' MPa</b></code> ≤ <code>ft=' + r.gMat.ft + ' MPa</code> ' + badge(r.gravStress.tOk)
          ]) + '</div></div>');
      }
    }

    h.push('<div class="tbx-sec" id="sec-sum"><h3>验算结论汇总</h3><table class="tbx-tbl"><thead><tr><th>验算项目</th><th>计算值</th><th>规范限值</th><th style="width:92px">利用率</th><th>结论</th></tr></thead><tbody>' +
      r.checks.map(function (ck) {
        return '<tr><td>' + esc(ck.name) + '</td><td><b>' + esc(ck.val) + '</b></td><td>' + esc(ck.lim) + '</td><td>' + barMeter(ck.ratio, ck.ok) + '</td><td>' + badge(ck.ok) + '</td></tr>';
      }).join("") + '</tbody></table></div>');
    h.push('<div class="tbx-conclusion ' + (r.ok ? "ok" : "fail") + '"><div class="tbx-con-head">' +
      (r.ok ? ("✔ " + modeTitle + "全部 " + r.checks.length + " 项验算通过（最大利用比 η=" + fx(maxEta, 3) + "）") : ("✘ 存在 " + r.failCount + " 项不满足（最大利用比 η=" + fx(maxEta, 3) + "）")) + '</div>' +
      '<ul>' + r.advices.map(function (a) { return '<li>' + esc(a) + '</li>'; }).join("") + '</ul></div>');
    h.push(auditSignHtml());
    return h.join("");
  }

  /* ==================== 12. 导出接口 ==================== */

  var api = {
    CONC: CONC,
    REBAR: REBAR,
    GRAVITY_MAT: GRAVITY_MAT,
    WALL_MODES: WALL_MODES,
    defaultSoilLayers: defaultSoilLayers,
    defaultRetainingWallParams: defaultRetainingWallParams,
    calcEarthCoeff: calcEarthCoeff,
    solveWallBeam: solveWallBeam,
    calcRetainingWall: calcRetainingWall,
    renderRetainingWallSVG: renderRetainingWallSVG,
    renderRetainingWallKpi: renderRetainingWallKpi,
    renderRetainingWallCalcHtml: renderRetainingWallCalcHtml
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.FrameRetainingWallToolbox = api;
})(typeof window !== "undefined" ? window : globalThis);
